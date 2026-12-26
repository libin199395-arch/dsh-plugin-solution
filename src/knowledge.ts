/**
 * 全局知识库（Global Knowledge Base，project 层）：
 *  - 存储布局：`<dataRoot>/knowledge/_index.json` + `items/<id>/content.md` + `assets/` + `raw/`；
 *  - 三种录入渠道：
 *      1. 直接编写富 Markdown + 表格；
 *      2. 上传 Word (.doc/.docx) / PDF / Excel (.xlsx) / Markdown / TXT 自动解析为干净 Markdown 并归档原件；
 *      3. 从已完成项目章节/节点一键「沉淀至知识库」（自动剥离【待确认】并迁移本地引用配图）；
 *  - 三种项目消费方式与版本追踪：
 *      1. 项目级基准绑定（`<project>/_源/知识绑定.json` → 自动注入 `shared-prefix.ts` KV 公共底座）；
 *      2. 节点级 `kb:<id>` 只读引用挂载（与 `materials.ts` / `scope.ts` 并列挂载，零文件拷贝，离线回退 `_源/知识快照/`）；
 *      3. 编辑器「插入知识库片段 / AI 按本项目改写」；
 *      4. 基于 `contentlink.ts` 的 `sha1` 指纹与 `diffLines` 行级差异比对，知识条目修订后提供非破坏性更新提示。
 */
import { createHash, randomBytes } from 'node:crypto'
import {
  copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync,
} from 'node:fs'
import { basename, dirname, extname, isAbsolute, join, resolve } from 'node:path'

import type {
  KnowledgeHeadingSection,
  KnowledgeItemDetail,
  KnowledgeItemMeta,
  KnowledgeRefBinding,
  KnowledgeRefStatusView,
  KnowledgeSourceType,
  ProjectKnowledgeConfig,
  ScenarioKnowledgeBindings,
} from './api.js'
import { outputAbs } from './artifact.js'
import { diffLines, sha1OfText, type LineDiff } from './contentlink.js'
import { parseDocBuffer } from './docparse.js'
import { INFO_LIST_REL } from './form.js'
import { writeFileAtomic, writeFileSyncRetry } from './fsretry.js'
import { parsePdfBuffer } from './pdfparse.js'
import { splitPendingTips } from './pendingtips.js'
import type { Scenario } from './scenario.js'
import type { Board, Unit } from './schema.js'
import { appendEvent, load, save, withLock } from './store.js'
import { parseXlsxBuffer, renderXlsxToMarkdown } from './xlsxparse.js'

/** 节点 inputs 中的全局知识库只读引用前缀 */
export const KB_INPUT_PREFIX = 'kb:'

/** 默认推荐分类标签（空库或新建/沉淀时快捷点选，支持任意自定义扩展） */
export const DEFAULT_KNOWLEDGE_TAG_SUGGESTIONS: readonly string[] = [
  '政务云现状',
  '网络与安全',
  '业主单位概况',
  '政策法规依据',
  '应用系统现状',
  '数据资源现状',
  '运维与服务保障',
]

const SAFE_KB_ID_RE = /^[a-z0-9][a-z0-9_-]{1,62}$/
const MAX_UPLOAD_BYTES = 30 * 1024 * 1024
const ALLOWED_KNOWLEDGE_ASSET_EXTS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.bmp', '.tif', '.tiff', '.emf', '.wmf',
  '.pdf', '.doc', '.docx', '.xlsx', '.md', '.txt', '.csv',
])

export interface KnowledgeIndexFile {
  schemaVersion: 1
  updatedAt: string
  items: KnowledgeItemMeta[]
  /** 持久化的快捷分类标签；未定义时回退 DEFAULT_KNOWLEDGE_TAG_SUGGESTIONS，一旦落盘（哪怕空数组 []）严格以磁盘为准 */
  presetTags?: string[]
}

export function resolveEffectivePresetTags(idx: Pick<KnowledgeIndexFile, 'presetTags'>): string[] {
  if (Array.isArray(idx.presetTags)) {
    return normalizeKnowledgeTags(idx.presetTags)
  }
  return [...DEFAULT_KNOWLEDGE_TAG_SUGGESTIONS]
}

interface CachedKnowledgeMdEntry {
  mtimeMs: number
  size: number
  sha1: string
  chars: number
  summary: string
  firstHeading: string
  contentLower?: string
}

/** 按 dataRoot 隔离的知识库正文增量摘要缓存（key 为 content.md 绝对路径，命中 mtimeMs+size 时跳过读盘与 SHA-1 重算） */
const mdStatCacheByRoot = new Map<string, Map<string, CachedKnowledgeMdEntry>>()

function cacheMapForRoot(dataRoot: string): Map<string, CachedKnowledgeMdEntry> {
  const key = resolve(dataRoot)
  let m = mdStatCacheByRoot.get(key)
  if (m == null) {
    m = new Map<string, CachedKnowledgeMdEntry>()
    mdStatCacheByRoot.set(key, m)
  }
  return m
}

function readCachedKnowledgeMd(dataRoot: string, mdPath: string, needLower = false): CachedKnowledgeMdEntry | null {
  let st: ReturnType<typeof statSync>
  try {
    st = statSync(mdPath)
    if (!st.isFile()) return null
  } catch {
    cacheMapForRoot(dataRoot).delete(mdPath)
    return null
  }
  const cache = cacheMapForRoot(dataRoot)
  const hit = cache.get(mdPath)
  if (hit != null && hit.mtimeMs === st.mtimeMs && hit.size === st.size && (!needLower || hit.contentLower != null)) {
    return hit
  }
  const text = normalizeKnowledgeMarkdown(readFileSync(mdPath, 'utf8'))
  const entry: CachedKnowledgeMdEntry = {
    mtimeMs: st.mtimeMs,
    size: st.size,
    sha1: sha1OfText(text),
    chars: text.length,
    summary: summarizeKnowledgeContent(text),
    firstHeading: /^#+\s+(.+?)\s*$/m.exec(text)?.[1]?.trim() ?? '',
    ...(needLower ? { contentLower: text.toLowerCase() } : {}),
  }
  cache.set(mdPath, entry)
  return entry
}

function primeKnowledgeMdCache(dataRoot: string, mdPath: string, normalizedText: string, sha1: string): void {
  try {
    const st = statSync(mdPath)
    if (!st.isFile()) return
    cacheMapForRoot(dataRoot).set(mdPath, {
      mtimeMs: st.mtimeMs,
      size: st.size,
      sha1,
      chars: normalizedText.length,
      summary: summarizeKnowledgeContent(normalizedText),
      firstHeading: /^#+\s+(.+?)\s*$/m.exec(normalizedText)?.[1]?.trim() ?? '',
    })
  } catch { /* ignore */ }
}

/** 进程级活跃 dataRoot 登记（供仅接收 projectDir 的 resolveMaterials / shared-prefix 精准寻址全局知识库） */
let activeKnowledgeDataRoot = ''

export function setActiveKnowledgeDataRoot(dataRoot: string): void {
  const clean = String(dataRoot ?? '').trim()
  activeKnowledgeDataRoot = clean !== '' ? resolve(clean) : ''
}

export function resolveKnowledgeDataRootForProject(projectDir?: string, explicitDataRoot?: string): string {
  const exp = String(explicitDataRoot ?? '').trim()
  if (exp !== '') return resolve(exp)
  if (activeKnowledgeDataRoot !== '' && existsSync(activeKnowledgeDataRoot)) {
    return activeKnowledgeDataRoot
  }
  const proj = String(projectDir ?? '').trim()
  if (proj !== '') {
    const absProj = resolve(proj)
    // 标准目录结构：<dataRoot>/projects/<projectName>
    const parent1 = dirname(absProj)
    const parent2 = dirname(parent1)
    for (const cand of [parent2, parent1]) {
      if (cand && (existsSync(join(cand, 'knowledge')) || existsSync(join(cand, 'data.manifest.json')))) {
        return cand
      }
    }
  }
  if (activeKnowledgeDataRoot !== '') return activeKnowledgeDataRoot
  return ''
}

/* ---------------- 路径与安全校验 ---------------- */

export function isSafeKnowledgeId(id: string): boolean {
  return SAFE_KB_ID_RE.test(String(id ?? '').trim())
}

export function parseKbInputId(rawInput: string): string | null {
  const s = String(rawInput ?? '').trim()
  if (!s.startsWith(KB_INPUT_PREFIX)) return null
  const id = s.slice(KB_INPUT_PREFIX.length).trim()
  return isSafeKnowledgeId(id) ? id : null
}

export function formatKbInput(id: string): string {
  return KB_INPUT_PREFIX + id.trim()
}

export function knowledgeRoot(dataRoot: string): string {
  return join(resolve(dataRoot), 'knowledge')
}

export function knowledgeIndexPath(dataRoot: string): string {
  return join(knowledgeRoot(dataRoot), '_index.json')
}

export function knowledgeItemDir(dataRoot: string, id: string): string {
  const clean = String(id ?? '').trim()
  if (!isSafeKnowledgeId(clean)) throw new Error('非法的知识库条目 ID：' + clean)
  return join(knowledgeRoot(dataRoot), 'items', clean)
}

export function knowledgeContentPath(dataRoot: string, id: string): string {
  return join(knowledgeItemDir(dataRoot, id), 'content.md')
}

export function knowledgeAssetsDir(dataRoot: string, id: string): string {
  return join(knowledgeItemDir(dataRoot, id), 'assets')
}

export function knowledgeRawDir(dataRoot: string, id: string): string {
  return join(knowledgeItemDir(dataRoot, id), 'raw')
}

export function projectKnowledgeConfigPath(projectDir: string): string {
  return join(resolve(projectDir), '_源', '知识绑定.json')
}

export function projectKnowledgeSnapshotDir(projectDir: string, id: string): string {
  const clean = String(id ?? '').trim()
  if (!isSafeKnowledgeId(clean)) throw new Error('非法的知识库条目 ID：' + clean)
  return join(resolve(projectDir), '_源', '知识快照', clean)
}

export function sanitizeFileName(rawName: string, fallback = 'file.bin'): string {
  const base = basename(String(rawName ?? '').replace(/\\/g, '/')).trim()
  const cleaned = base
    .replace(/[<>:"/\\|?*\x00-\x1f]+/g, '_')
    .replace(/^\.+/, '')
    .trim()
  return cleaned !== '' ? cleaned.slice(0, 120) : fallback
}

export function generateKnowledgeId(prefix = 'kb'): string {
  const ts = Date.now().toString(36)
  const rnd = randomBytes(3).toString('hex')
  const p = prefix.replace(/[^a-z0-9]+/gi, '').toLowerCase().slice(0, 10) || 'kb'
  return `${p}-${ts}-${rnd}`
}

export function normalizeKnowledgeTags(raw: unknown): string[] {
  const list = Array.isArray(raw)
    ? raw
    : typeof raw === 'string'
      ? raw.split(/[,，;；]+/)
      : []
  const out: string[] = []
  const seen = new Set<string>()
  for (const item of list) {
    const t = String(item ?? '').trim().slice(0, 32)
    if (t === '' || seen.has(t)) continue
    seen.add(t)
    out.push(t)
    if (out.length >= 20) break
  }
  return out
}

export function normalizeKnowledgeMarkdown(raw: string): string {
  return String(raw ?? '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim()
}

export {
  rebaseKnowledgeMarkdownHeadings,
  type RebaseKnowledgeHeadingsOptions,
  type RebaseKnowledgeHeadingsResult,
} from './headingnum.js'

export function summarizeKnowledgeContent(markdown: string, explicitSummary?: string): string {
  const exp = String(explicitSummary ?? '').replace(/\s+/g, ' ').trim()
  if (exp !== '') return exp.slice(0, 160)
  const plain = normalizeKnowledgeMarkdown(markdown)
    .replace(/^#+\s+/gm, '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\|[-:\s|]+\|/g, ' ')
    .replace(/[|*`_>~]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return plain.slice(0, 140)
}

/** 将知识条目正文按 Markdown 标题拆分为可独立插入的章节片段 */
export function parseKnowledgeSections(markdown: string): KnowledgeHeadingSection[] {
  const norm = normalizeKnowledgeMarkdown(markdown)
  if (norm === '') return []
  const lines = norm.split('\n')
  const sections: KnowledgeHeadingSection[] = []
  let curTitle = '导言 / 概述'
  let curLevel = 1
  let buf: string[] = []

  const flush = (): void => {
    const md = buf.join('\n').trim()
    if (md === '') return
    sections.push({
      index: sections.length,
      level: curLevel,
      title: curTitle,
      markdown: md,
      chars: md.length,
    })
  }

  for (const line of lines) {
    const m = /^(#{1,4})\s+(.+?)\s*$/.exec(line)
    if (m != null) {
      flush()
      curLevel = m[1].length
      curTitle = m[2].replace(/#+\s*$/, '').trim() || '未命名小节'
      buf = [line]
    } else {
      buf.push(line)
    }
  }
  flush()
  return sections
}

/* ---------------- 索引读写与自愈 ---------------- */

const SAFE_SOURCE_ORIGINAL_ID_RE = /^[a-z0-9][a-z0-9_-]{1,62}$/

function sanitizeSourceOriginalId(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  const clean = raw.trim()
  return SAFE_SOURCE_ORIGINAL_ID_RE.test(clean) ? clean : ''
}

function normalizeMetaRecord(raw: unknown): KnowledgeItemMeta | null {
  if (raw == null || typeof raw !== 'object' || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  const id = typeof r.id === 'string' ? r.id.trim() : ''
  if (!isSafeKnowledgeId(id)) return null
  const title = typeof r.title === 'string' && r.title.trim() !== '' ? r.title.trim().slice(0, 160) : id
  const sourceType: KnowledgeSourceType =
    r.sourceType === 'upload' || r.sourceType === 'deposit' ? r.sourceType : 'manual'
  const sourceOriginalId = sanitizeSourceOriginalId(r.sourceOriginalId)
  const now = new Date().toISOString()
  return {
    id,
    title,
    tags: normalizeKnowledgeTags(r.tags),
    summary: typeof r.summary === 'string' ? r.summary.trim().slice(0, 200) : '',
    sourceType,
    ...(typeof r.rawFileName === 'string' && r.rawFileName.trim() !== '' ? { rawFileName: r.rawFileName.trim() } : {}),
    ...(typeof r.rawBytes === 'number' && Number.isFinite(r.rawBytes) && r.rawBytes >= 0 ? { rawBytes: Math.floor(r.rawBytes) } : {}),
    ...(sourceOriginalId !== '' ? { sourceOriginalId } : {}),
    ...(typeof r.sourceProjectName === 'string' && r.sourceProjectName.trim() !== '' ? { sourceProjectName: r.sourceProjectName.trim() } : {}),
    ...(typeof r.sourceUnitId === 'string' && r.sourceUnitId.trim() !== '' ? { sourceUnitId: r.sourceUnitId.trim() } : {}),
    ...(typeof r.sourceUnitTitle === 'string' && r.sourceUnitTitle.trim() !== '' ? { sourceUnitTitle: r.sourceUnitTitle.trim() } : {}),
    sha1: typeof r.sha1 === 'string' ? r.sha1.trim() : '',
    chars: typeof r.chars === 'number' && Number.isFinite(r.chars) ? Math.max(0, Math.floor(r.chars)) : 0,
    createdAt: typeof r.createdAt === 'string' && r.createdAt.trim() !== '' ? r.createdAt.trim() : now,
    updatedAt: typeof r.updatedAt === 'string' && r.updatedAt.trim() !== '' ? r.updatedAt.trim() : now,
  }
}

/** 读取全局知识库索引（自动校准磁盘真实文件 sha1 与云同步增量落盘条目） */
export function readKnowledgeIndex(dataRoot: string): KnowledgeIndexFile {
  const root = knowledgeRoot(dataRoot)
  const idxPath = knowledgeIndexPath(dataRoot)
  let parsedItems: KnowledgeItemMeta[] = []
  let updatedAt = ''
  let presetTags: string[] | undefined
  if (existsSync(idxPath)) {
    try {
      const raw = JSON.parse(readFileSync(idxPath, 'utf8').replace(/^\uFEFF/, '')) as Record<string, unknown>
      updatedAt = typeof raw.updatedAt === 'string' ? raw.updatedAt : ''
      if (Array.isArray(raw.items)) {
        parsedItems = raw.items.map(normalizeMetaRecord).filter((x): x is KnowledgeItemMeta => x != null)
      }
      if (Array.isArray(raw.presetTags)) {
        presetTags = normalizeKnowledgeTags(raw.presetTags)
      }
    } catch {
      parsedItems = []
    }
  }

  const byId = new Map<string, KnowledgeItemMeta>()
  for (const item of parsedItems) {
    const mdPath = knowledgeContentPath(dataRoot, item.id)
    const cached = readCachedKnowledgeMd(dataRoot, mdPath, false)
    if (cached == null) continue
    byId.set(item.id, {
      ...item,
      sha1: cached.sha1,
      chars: cached.chars,
      summary: item.summary !== '' ? item.summary : cached.summary,
    })
  }

  // 云同步拉取后若 items/<id>/content.md 存在但尚未进 _index.json，自动纳管恢复
  const itemsRoot = join(root, 'items')
  if (existsSync(itemsRoot)) {
    try {
      for (const entry of readdirSync(itemsRoot, { withFileTypes: true })) {
        if (!entry.isDirectory() || !isSafeKnowledgeId(entry.name) || byId.has(entry.name)) continue
        const mdPath = join(itemsRoot, entry.name, 'content.md')
        const cached = readCachedKnowledgeMd(dataRoot, mdPath, false)
        if (cached == null) continue
        const iso = new Date(cached.mtimeMs).toISOString()
        byId.set(entry.name, {
          id: entry.name,
          title: cached.firstHeading || entry.name,
          tags: [],
          summary: cached.summary,
          sourceType: 'manual',
          sha1: cached.sha1,
          chars: cached.chars,
          createdAt: iso,
          updatedAt: iso,
        })
      }
    } catch { /* ignore */ }
  }

  const items = [...byId.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  return {
    schemaVersion: 1,
    updatedAt: updatedAt || new Date().toISOString(),
    items,
    ...(presetTags !== undefined ? { presetTags } : {}),
  }
}

function writeKnowledgeIndex(dataRoot: string, items: KnowledgeItemMeta[], presetTags?: string[]): KnowledgeIndexFile {
  mkdirSync(knowledgeRoot(dataRoot), { recursive: true })
  const payload: KnowledgeIndexFile = {
    schemaVersion: 1,
    updatedAt: new Date().toISOString(),
    items: [...items].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    ...(presetTags !== undefined ? { presetTags: normalizeKnowledgeTags(presetTags) } : {}),
  }
  writeFileAtomic(knowledgeIndexPath(dataRoot), JSON.stringify(payload, null, 2) + '\n', 'utf8')
  return payload
}

/** 统一索引写事务：写盘前重读最新 _index.json 并原子提交，避免并发改写覆盖丢失条目 */
function withKnowledgeIndexTransaction<T>(
  dataRoot: string,
  mutate: (latest: KnowledgeIndexFile) => { nextItems?: KnowledgeItemMeta[]; nextPresetTags?: string[]; result: T },
): T {
  const latest = readKnowledgeIndex(dataRoot)
  const { nextItems, nextPresetTags, result } = mutate(latest)
  if (nextItems != null || nextPresetTags !== undefined) {
    writeKnowledgeIndex(
      dataRoot,
      nextItems ?? latest.items,
      nextPresetTags !== undefined ? nextPresetTags : latest.presetTags,
    )
  }
  return result
}

export function listKnowledgeItems(dataRoot: string, opts?: { query?: string }): {
  items: KnowledgeItemMeta[]
  tags: string[]
  tagSuggestions: string[]
  fullTextHitIds?: string[]
  updatedAt: string
} {
  const idx = readKnowledgeIndex(dataRoot)
  const tagSet = new Set<string>()
  for (const it of idx.items) {
    for (const tg of it.tags) tagSet.add(tg)
  }
  const q = String(opts?.query ?? '').trim().toLowerCase()
  let fullTextHitIds: string[] | undefined
  if (q !== '') {
    const terms = q.split(/[\s\u3000]+/).filter((t) => t !== '')
    if (terms.length > 0) {
      fullTextHitIds = []
      for (const it of idx.items) {
        try {
          const cached = readCachedKnowledgeMd(dataRoot, knowledgeContentPath(dataRoot, it.id), true)
          const md = cached?.contentLower ?? ''
          const hay = `${it.title.toLowerCase()} ${it.tags.join(' ').toLowerCase()} ${it.summary.toLowerCase()} ${md}`
          if (terms.every((tk) => hay.includes(tk))) {
            fullTextHitIds.push(it.id)
          }
        } catch { /* skip */ }
      }
    }
  }
  return {
    items: idx.items,
    tags: [...tagSet].sort((a, b) => a.localeCompare(b, 'zh-Hans-CN')),
    tagSuggestions: resolveEffectivePresetTags(idx),
    ...(fullTextHitIds != null ? { fullTextHitIds } : {}),
    updatedAt: idx.updatedAt,
  }
}

export function readKnowledgeItem(dataRoot: string, id: string): KnowledgeItemDetail | null {
  if (!isSafeKnowledgeId(id)) return null
  const idx = readKnowledgeIndex(dataRoot)
  const meta = idx.items.find((x) => x.id === id)
  const mdPath = knowledgeContentPath(dataRoot, id)
  if (meta == null || !existsSync(mdPath)) return null
  const content = normalizeKnowledgeMarkdown(readFileSync(mdPath, 'utf8'))
  const assetsDir = knowledgeAssetsDir(dataRoot, id)
  const assets: string[] = []
  if (existsSync(assetsDir)) {
    try {
      for (const f of readdirSync(assetsDir)) {
        if (!f.startsWith('.') && statSync(join(assetsDir, f)).isFile()) assets.push(f)
      }
    } catch { /* ignore */ }
  }
  const rawDir = knowledgeRawDir(dataRoot, id)
  const rawFiles: Array<{ name: string; bytes: number }> = []
  if (existsSync(rawDir)) {
    try {
      for (const f of readdirSync(rawDir)) {
        if (f.startsWith('.')) continue
        const st = statSync(join(rawDir, f))
        if (st.isFile()) rawFiles.push({ name: f, bytes: st.size })
      }
    } catch { /* ignore */ }
  }
  return {
    meta: {
      ...meta,
      sha1: sha1OfText(content),
      chars: content.length,
    },
    content,
    assets: assets.sort(),
    rawFiles,
    sections: parseKnowledgeSections(content),
  }
}

/* ---------------- 写入、删除、标签管理与三种录入渠道 ---------------- */

export interface SaveKnowledgeInput {
  id?: string
  title: string
  tags?: unknown
  summary?: string
  content: string
  sourceType?: KnowledgeSourceType
  rawFileName?: string
  rawBytes?: number
  sourceOriginalId?: string | null
  sourceProjectName?: string
  sourceUnitId?: string
  sourceUnitTitle?: string
}

export function saveKnowledgeItem(dataRoot: string, input: SaveKnowledgeInput): KnowledgeItemDetail {
  const title = String(input.title ?? '').trim().slice(0, 160)
  if (title === '') throw new Error('知识条目标题不能为空')
  const content = normalizeKnowledgeMarkdown(input.content)
  const now = new Date().toISOString()

  const reqId = typeof input.id === 'string' ? input.id.trim() : ''
  const id = reqId !== '' ? reqId : generateKnowledgeId('kb')
  if (!isSafeKnowledgeId(id)) throw new Error('非法的知识条目 ID：' + id)

  const itemDir = knowledgeItemDir(dataRoot, id)
  mkdirSync(itemDir, { recursive: true })
  const mdPath = knowledgeContentPath(dataRoot, id)
  writeFileAtomic(mdPath, content + (content.endsWith('\n') || content === '' ? '' : '\n'), 'utf8')

  const sha1 = sha1OfText(content)
  primeKnowledgeMdCache(dataRoot, mdPath, content, sha1)

  withKnowledgeIndexTransaction(dataRoot, (idx) => {
    const existing = idx.items.find((x) => x.id === id)
    const tags = input.tags !== undefined ? normalizeKnowledgeTags(input.tags) : (existing?.tags ?? [])
    const summary = summarizeKnowledgeContent(content, input.summary)
    const nextRawBytes = typeof input.rawBytes === 'number' && Number.isFinite(input.rawBytes) && input.rawBytes >= 0
      ? Math.floor(input.rawBytes)
      : existing?.rawBytes
    let nextSourceOriginalId: string | undefined
    if (input.sourceOriginalId === undefined) {
      const prev = sanitizeSourceOriginalId(existing?.sourceOriginalId)
      nextSourceOriginalId = prev !== '' ? prev : undefined
    } else if (input.sourceOriginalId === null) {
      nextSourceOriginalId = undefined
    } else {
      const cleanOrigId = sanitizeSourceOriginalId(input.sourceOriginalId)
      nextSourceOriginalId = cleanOrigId !== '' ? cleanOrigId : undefined
    }
    const nextMeta: KnowledgeItemMeta = {
      id,
      title,
      tags,
      summary,
      sourceType: input.sourceType ?? existing?.sourceType ?? 'manual',
      ...(input.rawFileName ?? existing?.rawFileName ? { rawFileName: input.rawFileName ?? existing?.rawFileName } : {}),
      ...(nextRawBytes !== undefined ? { rawBytes: nextRawBytes } : {}),
      ...(nextSourceOriginalId !== undefined ? { sourceOriginalId: nextSourceOriginalId } : {}),
      ...(input.sourceProjectName ?? existing?.sourceProjectName ? { sourceProjectName: input.sourceProjectName ?? existing?.sourceProjectName } : {}),
      ...(input.sourceUnitId ?? existing?.sourceUnitId ? { sourceUnitId: input.sourceUnitId ?? existing?.sourceUnitId } : {}),
      ...(input.sourceUnitTitle ?? existing?.sourceUnitTitle ? { sourceUnitTitle: input.sourceUnitTitle ?? existing?.sourceUnitTitle } : {}),
      sha1,
      chars: content.length,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    }
    const rest = idx.items.filter((x) => x.id !== id)
    return { nextItems: [nextMeta, ...rest], result: undefined }
  })

  const detail = readKnowledgeItem(dataRoot, id)
  if (detail == null) throw new Error('保存知识条目后回读失败')
  return detail
}

export function deleteKnowledgeItem(dataRoot: string, id: string): boolean {
  if (!isSafeKnowledgeId(id)) return false
  return withKnowledgeIndexTransaction(dataRoot, (idx) => {
    const existsInIdx = idx.items.some((x) => x.id === id)
    const dir = knowledgeItemDir(dataRoot, id)
    const existsOnDisk = existsSync(dir)
    if (!existsInIdx && !existsOnDisk) return { result: false }
    cacheMapForRoot(dataRoot).delete(knowledgeContentPath(dataRoot, id))
    if (existsOnDisk) {
      rmSync(dir, { recursive: true, force: true })
    }
    return {
      nextItems: idx.items.filter((x) => x.id !== id),
      result: true,
    }
  })
}

/** 批量重命名/合并、彻底删除或增删快捷分类标签（持久化于 _index.json 的 presetTags） */
export function manageKnowledgeTag(
  dataRoot: string,
  action: 'rename' | 'delete' | 'add-preset' | 'remove-preset',
  fromTag: string,
  toTag?: string,
): { updatedCount: number; tags: string[]; tagSuggestions: string[] } {
  const src = String(fromTag ?? '').trim().slice(0, 32)
  if (src === '') throw new Error(action === 'add-preset' || action === 'remove-preset' ? '快捷分类标签名不能为空' : '原标签名不能为空')
  const dst = action === 'rename' ? String(toTag ?? '').trim().slice(0, 32) : ''
  if (action === 'rename' && dst === '') throw new Error('新标签名不能为空')

  const updatedCount = withKnowledgeIndexTransaction(dataRoot, (idx) => {
    const curPresets = resolveEffectivePresetTags(idx)
    if (action === 'add-preset') {
      const nextPresets = normalizeKnowledgeTags([...curPresets, src])
      return {
        nextPresetTags: nextPresets,
        result: nextPresets.length > curPresets.length ? 1 : 0,
      }
    }
    if (action === 'remove-preset') {
      const nextPresets = curPresets.filter((t) => t !== src)
      return {
        nextPresetTags: nextPresets,
        result: curPresets.length - nextPresets.length,
      }
    }

    let count = 0
    const now = new Date().toISOString()
    const nextItems = idx.items.map((it) => {
      if (!it.tags.includes(src)) return it
      count += 1
      const nextTags = action === 'delete'
        ? it.tags.filter((t) => t !== src)
        : normalizeKnowledgeTags(it.tags.map((t) => (t === src ? dst : t)))
      return { ...it, tags: nextTags, updatedAt: now }
    })

    const presetHit = curPresets.includes(src)
    let nextPresetTags: string[] | undefined
    if (action === 'delete') {
      if (presetHit || idx.presetTags !== undefined) {
        nextPresetTags = curPresets.filter((t) => t !== src)
      }
    } else if (action === 'rename') {
      if (presetHit) {
        nextPresetTags = normalizeKnowledgeTags(curPresets.map((t) => (t === src ? dst : t)))
      }
    }

    return {
      nextItems: count > 0 ? nextItems : undefined,
      nextPresetTags,
      result: count,
    }
  })

  const listed = listKnowledgeItems(dataRoot)
  return {
    updatedCount,
    tags: listed.tags,
    tagSuggestions: listed.tagSuggestions,
  }
}

export function saveKnowledgeAsset(dataRoot: string, id: string, fileName: string, buf: Buffer): string {
  if (!isSafeKnowledgeId(id)) throw new Error('非法的知识条目 ID')
  if (!Buffer.isBuffer(buf) || buf.length === 0) throw new Error('上传资源文件为空')
  if (buf.length > MAX_UPLOAD_BYTES) throw new Error('资源文件超过 30MB 上限')
  const safe = sanitizeFileName(fileName, 'asset.png')
  const ext = extname(safe).toLowerCase()
  if (!ALLOWED_KNOWLEDGE_ASSET_EXTS.has(ext)) {
    throw new Error(`不支持的资源文件格式「${ext || '无扩展名'}」`)
  }
  if (ext === '.svg') {
    const svgText = buf.toString('utf8')
    if (/<script\b/i.test(svgText) || /javascript\s*:/i.test(svgText) || /\bon[a-z]+\s*=/i.test(svgText) || /<foreignObject\b/i.test(svgText)) {
      throw new Error('出于安全策略，SVG 配图禁止包含 <script>、javascript: 链接、内联事件属性或 <foreignObject> 标签')
    }
  }
  const dir = knowledgeAssetsDir(dataRoot, id)
  mkdirSync(dir, { recursive: true })
  writeFileSyncRetry(join(dir, safe), buf)
  return safe
}

/** RFC 4180 风格 CSV/TSV 解析器：支持双引号包裹逗号、"" 转义与跨行引号字段 */
function parseDelimitedRecords(rawText: string, sep: string): string[][] {
  const text = rawText.replace(/\r\n?/g, '\n')
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let inQuotes = false

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"'
          i += 1
        } else {
          inQuotes = false
        }
      } else {
        cell += ch
      }
      continue
    }
    if (ch === '"' && cell.trim() === '') {
      inQuotes = true
      continue
    }
    if (ch === sep) {
      row.push(cell)
      cell = ''
      continue
    }
    if (ch === '\n') {
      row.push(cell)
      if (row.some((c) => c.trim() !== '')) rows.push(row)
      row = []
      cell = ''
      continue
    }
    cell += ch
  }
  row.push(cell)
  if (row.some((c) => c.trim() !== '')) rows.push(row)
  return rows
}

/**
 * 渠道 2：解析非 .docx 缓冲（.doc / .pdf / .xlsx / .md / .txt / .csv）为干净 Markdown。
 * 若检测到 .docx（或伪装成 .doc 的 OOXML ZIP），返回 `needsDocxParser: true` 由 adapter 层调用 docimport.parseDocx 提取图文。
 */
export function parseKnowledgeBufferSync(fileName: string, buf: Buffer): {
  ok: true
  markdown?: string
  needsDocxParser?: boolean
  warnings: string[]
} | {
  ok: false
  error: string
} {
  if (!Buffer.isBuffer(buf) || buf.length === 0) {
    return { ok: false, error: '上传文件为空' }
  }
  if (buf.length > MAX_UPLOAD_BYTES) {
    return { ok: false, error: `上传文件超过 30MB 上限（当前 ${buf.length} 字节）` }
  }
  const ext = extname(fileName).toLowerCase()
  const isZipMagic = buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04

  if (ext === '.docx') {
    return { ok: true, needsDocxParser: true, warnings: [] }
  }
  if (ext === '.doc') {
    const res = parseDocBuffer(buf)
    if (!res.ok) return { ok: false, error: res.error }
    if (res.isDocxZip) return { ok: true, needsDocxParser: true, warnings: res.warnings }
    return { ok: true, markdown: normalizeKnowledgeMarkdown(res.text), warnings: res.warnings }
  }
  if (ext === '.pdf') {
    const res = parsePdfBuffer(buf)
    if (!res.ok) return { ok: false, error: res.error }
    return { ok: true, markdown: normalizeKnowledgeMarkdown(res.text), warnings: res.warnings }
  }
  if (ext === '.xlsx') {
    try {
      const wb = parseXlsxBuffer(buf)
      const md = renderXlsxToMarkdown(wb)
      return { ok: true, markdown: normalizeKnowledgeMarkdown(md), warnings: [] }
    } catch (e) {
      return { ok: false, error: '解析 Excel (.xlsx) 失败：' + (e instanceof Error ? e.message : String(e)) }
    }
  }
  if (ext === '.md' || ext === '.markdown' || ext === '.txt' || ext === '.csv' || ext === '.tsv') {
    if (isZipMagic) return { ok: false, error: '文本后缀文件实际为二进制压缩包，请检查文件扩展名' }
    const text = buf.toString('utf8').replace(/^\uFEFF/, '')
    if (ext === '.csv' || ext === '.tsv') {
      const sep = ext === '.tsv' ? '\t' : ','
      const parsedRows = parseDelimitedRecords(text, sep)
      if (parsedRows.length > 0) {
        const formatCell = (c: string): string => c.replace(/\r?\n/g, ' ').trim().replace(/\|/g, '\\|')
        const head = parsedRows[0].map(formatCell)
        const tableLines = [
          '| ' + head.join(' | ') + ' |',
          '| ' + head.map(() => '---').join(' | ') + ' |',
          ...parsedRows.slice(1).map((r) => {
            const cells = r.map(formatCell)
            while (cells.length < head.length) cells.push('')
            return '| ' + cells.slice(0, head.length).join(' | ') + ' |'
          }),
        ]
        return { ok: true, markdown: tableLines.join('\n'), warnings: [] }
      }
    }
    return { ok: true, markdown: normalizeKnowledgeMarkdown(text), warnings: [] }
  }
  return {
    ok: false,
    error: `暂不支持的文件格式「${ext || '未知'}」（支持 .docx / .doc / .pdf / .xlsx / .md / .txt / .csv）`,
  }
}

/** 保存导入文档解析后的 Markdown 与来源文件名到知识条目（不再向 knowledge/raw/ 重复拷贝原件副本） */
export function archiveAndSaveUploadedKnowledge(
  dataRoot: string,
  opts: {
    id?: string
    title?: string
    tags?: unknown
    summary?: string
    fileName: string
    rawBuffer?: Buffer
    rawBytes?: number
    sourceOriginalId?: string | null
    markdown: string
  },
): KnowledgeItemDetail {
  const id = opts.id && isSafeKnowledgeId(opts.id) ? opts.id : generateKnowledgeId('kb')
  const safeRawName = sanitizeFileName(opts.fileName, 'source.bin')
  const rawBytes = typeof opts.rawBytes === 'number' && Number.isFinite(opts.rawBytes) && opts.rawBytes >= 0
    ? Math.floor(opts.rawBytes)
    : (opts.rawBuffer != null ? opts.rawBuffer.length : undefined)

  const defaultTitle = safeRawName.replace(/\.[^.]+$/, '').trim() || '导入知识文档'
  return saveKnowledgeItem(dataRoot, {
    id,
    title: (opts.title ?? '').trim() !== '' ? String(opts.title).trim() : defaultTitle,
    tags: opts.tags,
    summary: opts.summary,
    content: opts.markdown,
    sourceType: 'upload',
    rawFileName: safeRawName,
    ...(rawBytes !== undefined ? { rawBytes } : {}),
    ...(opts.sourceOriginalId !== undefined ? { sourceOriginalId: opts.sourceOriginalId } : {}),
  })
}

/**
 * 渠道 3：从已完成项目章节/节点一键「沉淀至知识库」。
 * 自动提取该节点正文（可选剥离【待确认】），并将正文中引用的本地图片一并归档至 `items/<id>/assets/`。
 */
export function depositUnitToKnowledge(
  dataRoot: string,
  projectDir: string,
  opts: {
    unitId: string
    targetKbId?: string
    title?: string
    tags?: unknown
    summary?: string
    stripPending?: boolean
  },
): KnowledgeItemDetail {
  const loaded = load(projectDir)
  const board = loaded.board
  const unit = board.nodes.find((n) => n.id === opts.unitId)
  if (unit == null) throw new Error('未找到指定章节节点：' + opts.unitId)

  const relOut = unit.form != null
    ? ((unit.output ?? '').trim() !== '' ? String(unit.output).trim() : INFO_LIST_REL)
    : String(unit.output ?? '').trim()
  if (relOut === '') throw new Error('该节点尚未配置正文产物路径')
  const absOut = outputAbs(projectDir, relOut)
  if (absOut === '' || !existsSync(absOut)) throw new Error('该节点尚未生成正文文件，无法沉淀')

  let rawMd = readFileSync(absOut, 'utf8').replace(/^\uFEFF/, '')
  if (opts.stripPending !== false) {
    rawMd = splitPendingTips(rawMd).body
      .replace(/^\s*(?:[-*+>]\s*)?[（(]?[【〖]待确认[:：][^】〗\n]*[】〗][）)]?\s*$/gm, '')
  }
  let cleanMd = normalizeKnowledgeMarkdown(rawMd)
  if (cleanMd === '') throw new Error('该节点正文内容为空，无法沉淀')

  const kbId = opts.targetKbId && isSafeKnowledgeId(opts.targetKbId)
    ? opts.targetKbId
    : generateKnowledgeId('kb')
  const assetsDir = knowledgeAssetsDir(dataRoot, kbId)

  // 自动迁移 Markdown 引用的项目内本地配图到知识库条目 assets/
  const unitDir = dirname(absOut)
  cleanMd = cleanMd.replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g, (full, alt: string, rawHref: string) => {
    const href = rawHref.trim()
    if (/^(?:https?:|data:|assets\/)/i.test(href)) return full
    const cand1 = isAbsolute(href) ? href : resolve(unitDir, href)
    const cand2 = isAbsolute(href) ? href : resolve(projectDir, href.replace(/^\/+/, ''))
    const hit = [cand1, cand2].find((p) => {
      try {
        const normP = resolve(p).replace(/\\/g, '/').toLowerCase()
        const normRoot = resolve(projectDir).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
        return normP.startsWith(normRoot + '/') && existsSync(p) && statSync(p).isFile()
      } catch {
        return false
      }
    })
    if (hit == null) return full
    try {
      mkdirSync(assetsDir, { recursive: true })
      const srcBuf = readFileSync(hit)
      let safeImg = sanitizeFileName(basename(hit), 'figure.png')
      let dstPath = join(assetsDir, safeImg)
      if (existsSync(dstPath)) {
        let sameContent = false
        try { sameContent = readFileSync(dstPath).equals(srcBuf) } catch { sameContent = false }
        if (!sameContent) {
          const shortHash = createHash('sha1').update(srcBuf).digest('hex').slice(0, 6)
          const ext = extname(safeImg)
          const stem = (ext !== '' ? safeImg.slice(0, -ext.length) : safeImg).slice(0, Math.max(1, 112 - ext.length))
          safeImg = `${stem}_${shortHash}${ext}`
          dstPath = join(assetsDir, safeImg)
        }
      }
      writeFileSyncRetry(dstPath, srcBuf)
      return `![${alt}](assets/${safeImg})`
    } catch {
      return full
    }
  })

  const projName = (board.plan?.name ?? '').trim() || basename(resolve(projectDir))
  const finalTitle = (opts.title ?? '').trim() !== ''
    ? String(opts.title).trim()
    : `${projName} · ${unit.title}`

  return saveKnowledgeItem(dataRoot, {
    id: kbId,
    title: finalTitle,
    tags: opts.tags,
    summary: opts.summary,
    content: cleanMd,
    sourceType: 'deposit',
    sourceProjectName: projName,
    sourceUnitId: unit.id,
    sourceUnitTitle: unit.title,
  })
}

/* ---------------- 项目知识绑定、离线快照与版本差异追踪 ---------------- */

export function readProjectKnowledgeConfig(projectDir: string): ProjectKnowledgeConfig {
  const p = projectKnowledgeConfigPath(projectDir)
  if (!existsSync(p)) {
    return { schemaVersion: 1, baseline: [], unitRefs: {}, updatedAt: '' }
  }
  try {
    const raw = JSON.parse(readFileSync(p, 'utf8').replace(/^\uFEFF/, '')) as Record<string, unknown>
    const parseRefs = (arr: unknown): KnowledgeRefBinding[] => {
      if (!Array.isArray(arr)) return []
      const out: KnowledgeRefBinding[] = []
      const seen = new Set<string>()
      for (const item of arr) {
        if (item == null || typeof item !== 'object') continue
        const r = item as Record<string, unknown>
        const id = typeof r.id === 'string' ? r.id.trim() : ''
        if (!isSafeKnowledgeId(id) || seen.has(id)) continue
        seen.add(id)
        out.push({
          id,
          title: typeof r.title === 'string' && r.title.trim() !== '' ? r.title.trim() : id,
          boundSha1: typeof r.boundSha1 === 'string' ? r.boundSha1.trim() : '',
          boundAt: typeof r.boundAt === 'string' ? r.boundAt.trim() : '',
          ...(Array.isArray(r.tags) ? { tags: normalizeKnowledgeTags(r.tags) } : {}),
        })
      }
      return out
    }
    const baseline = parseRefs(raw.baseline)
    const unitRefs: Record<string, KnowledgeRefBinding[]> = {}
    if (raw.unitRefs != null && typeof raw.unitRefs === 'object' && !Array.isArray(raw.unitRefs)) {
      for (const [uid, list] of Object.entries(raw.unitRefs as Record<string, unknown>)) {
        const parsed = parseRefs(list)
        if (parsed.length > 0) unitRefs[uid] = parsed
      }
    }
    let chapterRefs: Record<string, KnowledgeRefBinding[]> | undefined
    if (raw.chapterRefs != null && typeof raw.chapterRefs === 'object' && !Array.isArray(raw.chapterRefs)) {
      chapterRefs = {}
      for (const [cid, list] of Object.entries(raw.chapterRefs as Record<string, unknown>)) {
        const cleanCid = String(cid ?? '').trim()
        if (cleanCid === '' || !Array.isArray(list)) continue
        // 显式保留空数组 []，以区分「项目内已主动清空本章绑定」与「尚未自定义、可回退场景绑定」
        chapterRefs[cleanCid] = parseRefs(list)
      }
    }
    return {
      schemaVersion: 1,
      baseline,
      ...(chapterRefs !== undefined ? { chapterRefs } : {}),
      unitRefs,
      updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : '',
    }
  } catch {
    return { schemaVersion: 1, baseline: [], unitRefs: {}, updatedAt: '' }
  }
}

export function writeProjectKnowledgeConfig(projectDir: string, cfg: ProjectKnowledgeConfig): ProjectKnowledgeConfig {
  const next: ProjectKnowledgeConfig = {
    schemaVersion: 1,
    baseline: cfg.baseline,
    ...(cfg.chapterRefs !== undefined ? { chapterRefs: cfg.chapterRefs } : {}),
    unitRefs: cfg.unitRefs,
    updatedAt: new Date().toISOString(),
  }
  const p = projectKnowledgeConfigPath(projectDir)
  mkdirSync(dirname(p), { recursive: true })
  writeFileAtomic(p, JSON.stringify(next, null, 2) + '\n', 'utf8')
  return next
}

function boundBaselineFileForSha1(snapDir: string, boundSha1?: string): string | null {
  const clean = String(boundSha1 ?? '').trim().toLowerCase()
  if (!/^[a-f0-9]{12,}$/.test(clean)) return null
  return join(snapDir, `bound-${clean.slice(0, 12)}.md`)
}

function collectProjectBoundSha1sForKb(cfg: ProjectKnowledgeConfig, kbId: string): string[] {
  const out = new Set<string>()
  for (const b of cfg.baseline) {
    if (b.id === kbId && b.boundSha1 !== '') out.add(b.boundSha1)
  }
  for (const list of Object.values(cfg.chapterRefs ?? {})) {
    for (const b of list) {
      if (b.id === kbId && b.boundSha1 !== '') out.add(b.boundSha1)
    }
  }
  for (const list of Object.values(cfg.unitRefs)) {
    for (const b of list) {
      if (b.id === kbId && b.boundSha1 !== '') out.add(b.boundSha1)
    }
  }
  return [...out]
}

/** 写入/刷新项目内某条知识引用的基线快照（按旧指纹归档保护未同步绑定方的 Diff 基线，同时刷新离线兜底 content.md） */
function writeProjectBoundSnapshot(
  dataRoot: string,
  projectDir: string,
  detail: KnowledgeItemDetail,
  opts?: { preserveSha1s?: readonly string[] },
): void {
  const snapDir = projectKnowledgeSnapshotDir(projectDir, detail.meta.id)
  mkdirSync(snapDir, { recursive: true })
  const normalized = detail.content + (detail.content.endsWith('\n') || detail.content === '' ? '' : '\n')

  // 若项目内仍有其它绑定方停留在旧 sha1，先将旧 bound.md 归档为 bound-<sha1前12位>.md，防止局部同步破坏其它绑定方的 Diff 基线
  const unsyncedOldSha1s = (opts?.preserveSha1s ?? []).filter((s) => s !== '' && s !== detail.meta.sha1)
  const sharedBoundPath = join(snapDir, 'bound.md')
  if (unsyncedOldSha1s.length > 0 && existsSync(sharedBoundPath)) {
    try {
      const oldRaw = readFileSync(sharedBoundPath, 'utf8')
      const oldNorm = normalizeKnowledgeMarkdown(oldRaw)
      const oldSha1 = sha1OfText(oldNorm)
      const oldToWrite = oldNorm + (oldNorm.endsWith('\n') || oldNorm === '' ? '' : '\n')
      if (oldSha1 !== detail.meta.sha1) {
        const byActual = boundBaselineFileForSha1(snapDir, oldSha1)
        if (byActual != null && !existsSync(byActual)) {
          writeFileAtomic(byActual, oldToWrite, 'utf8')
        }
      }
      for (const s of unsyncedOldSha1s) {
        const target = boundBaselineFileForSha1(snapDir, s)
        if (target != null && !existsSync(target) && (s === oldSha1 || oldSha1 !== detail.meta.sha1)) {
          writeFileAtomic(target, oldToWrite, 'utf8')
        }
      }
    } catch { /* ignore archive error */ }
  }

  // bound.md 记录本项目最新确认绑定基线；content.md 始终刷新为最新离线快照兜底
  writeFileAtomic(sharedBoundPath, normalized, 'utf8')
  writeFileAtomic(join(snapDir, 'content.md'), normalized, 'utf8')
  writeFileAtomic(join(snapDir, 'meta.json'), JSON.stringify(detail.meta, null, 2) + '\n', 'utf8')
  if (detail.assets.length > 0) {
    const srcAssets = knowledgeAssetsDir(dataRoot, detail.meta.id)
    const dstAssets = join(snapDir, 'assets')
    mkdirSync(dstAssets, { recursive: true })
    for (const f of detail.assets) {
      try { copyFileSync(join(srcAssets, f), join(dstAssets, f)) } catch { /* ignore */ }
    }
  }
}

function readOfflineSnapshotMeta(projectDir: string, id: string): { title: string; tags: string[]; content: string; sha1: string } | null {
  if (!isSafeKnowledgeId(id)) return null
  const snapDir = projectKnowledgeSnapshotDir(projectDir, id)
  const mdPath = join(snapDir, 'content.md')
  if (!existsSync(mdPath)) return null
  try {
    const content = normalizeKnowledgeMarkdown(readFileSync(mdPath, 'utf8'))
    let title = id
    let tags: string[] = []
    const metaPath = join(snapDir, 'meta.json')
    if (existsSync(metaPath)) {
      const m = JSON.parse(readFileSync(metaPath, 'utf8').replace(/^\uFEFF/, '')) as Record<string, unknown>
      if (typeof m.title === 'string' && m.title.trim() !== '') title = m.title.trim()
      tags = normalizeKnowledgeTags(m.tags)
    }
    return { title, tags, content, sha1: sha1OfText(content) }
  } catch {
    return null
  }
}

/** 模式 1：设置项目级基准知识绑定（自动注入 shared-prefix.ts KV 缓存） */
export function setProjectBaselineKnowledge(
  dataRoot: string,
  projectDir: string,
  kbIds: readonly string[],
): ProjectKnowledgeConfig {
  const cfg = readProjectKnowledgeConfig(projectDir)
  const prevById = new Map(cfg.baseline.map((b) => [b.id, b]))
  const now = new Date().toISOString()
  const nextBaseline: KnowledgeRefBinding[] = []
  const seen = new Set<string>()

  for (const rawId of kbIds) {
    const id = String(rawId ?? '').trim()
    if (!isSafeKnowledgeId(id) || seen.has(id)) continue
    seen.add(id)
    const prev = prevById.get(id)
    const detail = readKnowledgeItem(dataRoot, id)
    if (detail != null) {
      if (prev == null) {
        writeProjectBoundSnapshot(dataRoot, projectDir, detail, {
          preserveSha1s: collectProjectBoundSha1sForKb(cfg, id),
        })
        nextBaseline.push({
          id,
          title: detail.meta.title,
          boundSha1: detail.meta.sha1,
          boundAt: now,
          tags: detail.meta.tags,
        })
      } else {
        // 已绑定过的条目保持原 boundSha1 不变，避免改选其它条目时意外抹掉待确认更新提醒
        nextBaseline.push(prev)
      }
    } else if (prev != null) {
      nextBaseline.push(prev)
    } else {
      const snap = readOfflineSnapshotMeta(projectDir, id)
      if (snap != null) {
        nextBaseline.push({ id, title: snap.title, boundSha1: snap.sha1, boundAt: now, tags: snap.tags })
      }
    }
  }

  const saved = writeProjectKnowledgeConfig(projectDir, {
    ...cfg,
    baseline: nextBaseline,
  })
  appendEvent(projectDir, { kind: 'knowledge_baseline_updated', count: nextBaseline.length, ids: nextBaseline.map((x) => x.id) })
  return saved
}

/** 模式 2：设置节点级只读引用 kb:<id>（与 unit.inputs 原地集成，零文件复制） */
export async function setUnitKnowledgeRefs(
  dataRoot: string,
  projectDir: string,
  unitId: string,
  kbIds: readonly string[],
): Promise<{ version: number; inputs: string[]; refs: KnowledgeRefBinding[] }> {
  return withLock(projectDir, () => {
    const loaded = load(projectDir)
    const node = loaded.board.nodes.find((n) => n.id === unitId)
    if (node == null) throw new Error('未找到节点：' + unitId)

    const cleanIds: string[] = []
    const seen = new Set<string>()
    for (const raw of kbIds) {
      const id = String(raw ?? '').trim()
      if (!isSafeKnowledgeId(id) || seen.has(id)) continue
      seen.add(id)
      cleanIds.push(id)
    }

    const nonKbInputs = (node.inputs ?? []).filter((inp) => parseKbInputId(String(inp)) == null)
    const nextInputs = [...nonKbInputs, ...cleanIds.map(formatKbInput)]
    node.inputs = nextInputs
    node.updatedAt = new Date().toISOString()
    const savedBoard = save(projectDir, loaded.board, {
      backupFrom: loaded.from,
      actor: 'solution:knowledge',
      expectVersion: loaded.board.version,
    })

    const cfg = readProjectKnowledgeConfig(projectDir)
    const prevById = new Map((cfg.unitRefs[unitId] ?? []).map((b) => [b.id, b]))
    const now = new Date().toISOString()
    const nextRefs: KnowledgeRefBinding[] = []
    for (const id of cleanIds) {
      const prev = prevById.get(id)
      const detail = readKnowledgeItem(dataRoot, id)
      if (detail != null) {
        if (prev == null) {
          writeProjectBoundSnapshot(dataRoot, projectDir, detail, {
            preserveSha1s: collectProjectBoundSha1sForKb(cfg, id),
          })
          nextRefs.push({
            id,
            title: detail.meta.title,
            boundSha1: detail.meta.sha1,
            boundAt: now,
            tags: detail.meta.tags,
          })
        } else {
          nextRefs.push(prev)
        }
      } else if (prev != null) {
        nextRefs.push(prev)
      } else {
        const snap = readOfflineSnapshotMeta(projectDir, id)
        nextRefs.push({
          id,
          title: snap?.title ?? id,
          boundSha1: snap?.sha1 ?? '',
          boundAt: now,
          ...(snap != null ? { tags: snap.tags } : {}),
        })
      }
    }

    const nextUnitRefs = { ...cfg.unitRefs }
    if (nextRefs.length > 0) nextUnitRefs[unitId] = nextRefs
    else delete nextUnitRefs[unitId]
    writeProjectKnowledgeConfig(projectDir, { ...cfg, unitRefs: nextUnitRefs })
    appendEvent(projectDir, { kind: 'unit_knowledge_refs', id: unitId, kbIds: cleanIds })

    return { version: savedBoard.version, inputs: nextInputs, refs: nextRefs }
  })
}

/** 模式 2b：设置项目内章（module）级只读知识绑定（派工时自动向下穿透至该章全部子节） */
export async function setProjectChapterKnowledgeRefs(
  dataRoot: string,
  projectDir: string,
  chapterId: string,
  kbIds: readonly string[],
): Promise<{ chapterId: string; refs: KnowledgeRefBinding[]; config: ProjectKnowledgeConfig }> {
  const cleanChapterId = String(chapterId ?? '').trim()
  if (cleanChapterId === '') throw new Error('缺少章（module）ID')

  return withLock(projectDir, () => {
    if (existsSync(join(projectDir, '.plan-board', 'plan.board.json'))) {
      const loaded = load(projectDir)
      const mod = loaded.board.nodes.find((n) => n.id === cleanChapterId && n.type === 'module')
      if (mod == null) throw new Error('未找到指定章节点：' + cleanChapterId)
    }

    const cleanIds: string[] = []
    const seen = new Set<string>()
    for (const raw of kbIds) {
      const id = String(raw ?? '').trim()
      if (!isSafeKnowledgeId(id) || seen.has(id)) continue
      seen.add(id)
      cleanIds.push(id)
    }

    const cfg = readProjectKnowledgeConfig(projectDir)
    const prevById = new Map((cfg.chapterRefs?.[cleanChapterId] ?? []).map((b) => [b.id, b]))
    const now = new Date().toISOString()
    const nextRefs: KnowledgeRefBinding[] = []
    for (const id of cleanIds) {
      const prev = prevById.get(id)
      const detail = readKnowledgeItem(dataRoot, id)
      if (detail != null) {
        if (prev == null) {
          writeProjectBoundSnapshot(dataRoot, projectDir, detail, {
            preserveSha1s: collectProjectBoundSha1sForKb(cfg, id),
          })
          nextRefs.push({
            id,
            title: detail.meta.title,
            boundSha1: detail.meta.sha1,
            boundAt: now,
            tags: detail.meta.tags,
          })
        } else {
          nextRefs.push(prev)
        }
      } else if (prev != null) {
        nextRefs.push(prev)
      } else {
        const snap = readOfflineSnapshotMeta(projectDir, id)
        nextRefs.push({
          id,
          title: snap?.title ?? id,
          boundSha1: snap?.sha1 ?? '',
          boundAt: now,
          ...(snap != null ? { tags: snap.tags } : {}),
        })
      }
    }

    const nextChapterRefs: Record<string, KnowledgeRefBinding[]> = { ...(cfg.chapterRefs ?? {}) }
    nextChapterRefs[cleanChapterId] = nextRefs
    const saved = writeProjectKnowledgeConfig(projectDir, { ...cfg, chapterRefs: nextChapterRefs })
    appendEvent(projectDir, { kind: 'chapter_knowledge_refs', id: cleanChapterId, kbIds: cleanIds })
    return { chapterId: cleanChapterId, refs: nextRefs, config: saved }
  })
}

/**
 * 新建项目自动继承场景级 + 章/节级知识库绑定：
 *  - `scenarioKnowledge.baseline` → 写入项目基准知识与快照；
 *  - `scenarioKnowledge.slots` 中绑定在 `module`（章）→ 写入 `_源/知识绑定.json` 的 `chapterRefs[modId]` 与快照；
 *  - `scenarioKnowledge.slots` 中绑定在 `task`（节）→ 追加 `kb:<id>` 到节点 `inputs` 与 `unitRefs[unitId]` 并写快照。
 */
export function applyScenarioKnowledgeToProject(
  dataRoot: string,
  projectDir: string,
  board: Board,
  scenarioKnowledge?: ScenarioKnowledgeBindings | null,
): { baselineCount: number; chapterCount: number; unitCount: number; boardModified: boolean } {
  if (scenarioKnowledge == null) {
    return { baselineCount: 0, chapterCount: 0, unitCount: 0, boardModified: false }
  }

  const rawBaseline = Array.isArray(scenarioKnowledge.baseline) ? scenarioKnowledge.baseline : []
  const rawSlots = scenarioKnowledge.slots != null && typeof scenarioKnowledge.slots === 'object' ? scenarioKnowledge.slots : {}
  if (rawBaseline.length === 0 && Object.keys(rawSlots).length === 0) {
    return { baselineCount: 0, chapterCount: 0, unitCount: 0, boardModified: false }
  }

  const cfg = readProjectKnowledgeConfig(projectDir)
  const now = new Date().toISOString()
  let touchedConfig = false
  let boardModified = false

  const buildBindings = (ids: readonly string[], prevList: readonly KnowledgeRefBinding[]): KnowledgeRefBinding[] => {
    const prevById = new Map(prevList.map((b) => [b.id, b]))
    const out: KnowledgeRefBinding[] = []
    const seen = new Set<string>()
    for (const raw of ids) {
      const id = String(raw ?? '').trim()
      if (!isSafeKnowledgeId(id) || seen.has(id)) continue
      seen.add(id)
      const prev = prevById.get(id)
      const detail = dataRoot !== '' ? readKnowledgeItem(dataRoot, id) : null
      if (detail != null) {
        if (prev == null) {
          writeProjectBoundSnapshot(dataRoot, projectDir, detail, {
            preserveSha1s: collectProjectBoundSha1sForKb(cfg, id),
          })
          out.push({
            id,
            title: detail.meta.title,
            boundSha1: detail.meta.sha1,
            boundAt: now,
            tags: detail.meta.tags,
          })
        } else {
          out.push(prev)
        }
      } else if (prev != null) {
        out.push(prev)
      } else {
        const snap = readOfflineSnapshotMeta(projectDir, id)
        if (snap != null) {
          out.push({ id, title: snap.title, boundSha1: snap.sha1, boundAt: now, tags: snap.tags })
        } else {
          // 即使当前机器尚未拉取该条全局知识，仍保留绑定指纹供后续云同步恢复或提醒
          out.push({ id, title: id, boundSha1: '', boundAt: now })
        }
      }
    }
    return out
  }

  let nextBaseline = cfg.baseline
  if (rawBaseline.length > 0) {
    nextBaseline = buildBindings(rawBaseline, cfg.baseline)
    if (nextBaseline.length > 0) touchedConfig = true
  }

  const nextChapterRefs: Record<string, KnowledgeRefBinding[]> = { ...(cfg.chapterRefs ?? {}) }
  const nextUnitRefs: Record<string, KnowledgeRefBinding[]> = { ...cfg.unitRefs }
  let chapterCount = 0
  let unitCount = 0

  for (const [slotIdRaw, ids] of Object.entries(rawSlots)) {
    const slotId = String(slotIdRaw ?? '').trim()
    if (slotId === '' || !Array.isArray(ids) || ids.length === 0) continue
    const node = board.nodes.find((n) => n.id === slotId)
    if (node == null) continue

    if (node.type === 'module') {
      const refs = buildBindings(ids, nextChapterRefs[node.id] ?? [])
      if (refs.length > 0) {
        nextChapterRefs[node.id] = refs
        chapterCount += 1
        touchedConfig = true
      }
    } else if (node.type === 'task') {
      const refs = buildBindings(ids, nextUnitRefs[node.id] ?? [])
      if (refs.length > 0) {
        nextUnitRefs[node.id] = refs
        const curInputs = Array.isArray(node.inputs) ? [...node.inputs] : []
        const seenInputs = new Set(curInputs.map((x) => String(x).trim()))
        for (const r of refs) {
          const inp = formatKbInput(r.id)
          if (!seenInputs.has(inp)) {
            curInputs.push(inp)
            seenInputs.add(inp)
            boardModified = true
          }
        }
        if (boardModified) {
          node.inputs = curInputs
          node.updatedAt = now
        }
        unitCount += 1
        touchedConfig = true
      }
    }
  }

  if (touchedConfig) {
    writeProjectKnowledgeConfig(projectDir, {
      ...cfg,
      baseline: nextBaseline,
      ...(Object.keys(nextChapterRefs).length > 0 ? { chapterRefs: nextChapterRefs } : {}),
      unitRefs: nextUnitRefs,
    })
    appendEvent(projectDir, {
      kind: 'scenario_knowledge_inherited',
      baselineCount: nextBaseline.length,
      chapterCount,
      unitCount,
    })
  }

  if (boardModified && existsSync(join(projectDir, '.plan-board', 'plan.board.json'))) {
    save(projectDir, board, { backupFrom: 2, actor: 'solution:scenario_knowledge' })
  }

  return {
    baselineCount: nextBaseline.length,
    chapterCount,
    unitCount,
    boardModified,
  }
}

export interface InheritedChapterKnowledgeEntry {
  kbId: string
  input: string
  chapterId: string
  chapterTitle: string
  source: 'project' | 'scenario'
}

/**
 * 沿 `unit.parent` 逐级向上收集所有祖先章绑定的知识库条目（含来源章名称，供派工穿透与前端展示）：
 *  - 若项目 `_源/知识绑定.json` 的 `chapterRefs` 已包含该祖先章键（哪怕为空数组 `[]`），以项目级配置为准；
 *  - 否则兼容回退对应场景 `scenario.knowledge.slots[chapterId]`。
 */
export function resolveInheritedChapterKnowledgeEntries(
  projectDir: string,
  board: Pick<Board, 'nodes'> | null | undefined,
  unitId: string,
  scenario?: Pick<Scenario, 'knowledge'> | null,
): InheritedChapterKnowledgeEntry[] {
  const cleanUid = String(unitId ?? '').trim()
  if (cleanUid === '') return []

  const cfg = readProjectKnowledgeConfig(projectDir)
  const hasProjectChapters = cfg.chapterRefs != null && Object.keys(cfg.chapterRefs).length > 0
  const scenarioSlots = scenario?.knowledge?.slots
  const hasScenarioSlots = scenarioSlots != null && Object.keys(scenarioSlots).length > 0
  if (!hasProjectChapters && !hasScenarioSlots) return []

  let effBoard: Pick<Board, 'nodes'> | null = board ?? null
  if (effBoard == null && projectDir !== '' && existsSync(join(projectDir, '.plan-board', 'plan.board.json'))) {
    try { effBoard = load(projectDir).board } catch { effBoard = null }
  }
  if (effBoard == null || !Array.isArray(effBoard.nodes)) return []

  const byId = new Map(effBoard.nodes.map((n) => [n.id, n]))
  const start = byId.get(cleanUid)
  if (start == null) return []

  const ancestors: Unit[] = []
  const visited = new Set<string>([start.id])
  let curParent = start.parent
  while (typeof curParent === 'string' && curParent.trim() !== '' && !visited.has(curParent)) {
    visited.add(curParent)
    const p = byId.get(curParent)
    if (p == null) break
    if (p.type === 'module') ancestors.push(p)
    curParent = p.parent
  }
  if (ancestors.length === 0) return []
  ancestors.reverse()

  const out: InheritedChapterKnowledgeEntry[] = []
  const seenKb = new Set<string>()
  const projChapters = cfg.chapterRefs

  for (const mod of ancestors) {
    const hasProjOverride = projChapters != null && Object.prototype.hasOwnProperty.call(projChapters, mod.id)
    if (hasProjOverride) {
      for (const ref of projChapters[mod.id] ?? []) {
        if (!isSafeKnowledgeId(ref.id) || seenKb.has(ref.id)) continue
        seenKb.add(ref.id)
        out.push({
          kbId: ref.id,
          input: formatKbInput(ref.id),
          chapterId: mod.id,
          chapterTitle: mod.title || mod.id,
          source: 'project',
        })
      }
    } else if (scenarioSlots != null && Array.isArray(scenarioSlots[mod.id])) {
      for (const rawId of scenarioSlots[mod.id]) {
        const id = String(rawId ?? '').trim()
        if (!isSafeKnowledgeId(id) || seenKb.has(id)) continue
        seenKb.add(id)
        out.push({
          kbId: id,
          input: formatKbInput(id),
          chapterId: mod.id,
          chapterTitle: mod.title || mod.id,
          source: 'scenario',
        })
      }
    }
  }
  return out
}

/** 沿 `unit.parent` 逐级向上收集所有祖先章绑定的 `kb:<id>`（供派工与材料解析零重复配置穿透） */
export function resolveInheritedChapterKnowledgeIds(
  projectDir: string,
  board: Pick<Board, 'nodes'> | null | undefined,
  unitId: string,
  scenario?: Pick<Scenario, 'knowledge'> | null,
): string[] {
  return resolveInheritedChapterKnowledgeEntries(projectDir, board, unitId, scenario).map((e) => e.input)
}

/** 供 materials.resolveMaterials 调用：将 kb:<id> 解析为只读绝对路径（优先全局知识库，离线回退项目 _源/知识快照/） */
export function resolveKnowledgeMaterialEntry(
  projectDir: string,
  kbId: string,
  explicitDataRoot?: string,
): {
  abs: string
  rel: string
  name: string
  exists: boolean
  bytes: number
  mtime: string
} | null {
  if (!isSafeKnowledgeId(kbId)) return null
  const dataRoot = resolveKnowledgeDataRootForProject(projectDir, explicitDataRoot)
  const globalMd = dataRoot !== '' ? knowledgeContentPath(dataRoot, kbId) : ''
  const snapMd = join(projectKnowledgeSnapshotDir(projectDir, kbId), 'content.md')

  let targetAbs = globalMd !== '' ? globalMd : snapMd
  let title = kbId
  if (globalMd !== '' && existsSync(globalMd)) {
    const idx = readKnowledgeIndex(dataRoot)
    const hit = idx.items.find((x) => x.id === kbId)
    if (hit != null) title = hit.title
  } else if (existsSync(snapMd)) {
    targetAbs = snapMd
    const snap = readOfflineSnapshotMeta(projectDir, kbId)
    if (snap != null) title = snap.title
  } else {
    const cfg = readProjectKnowledgeConfig(projectDir)
    const bound = cfg.baseline.find((b) => b.id === kbId)
      ?? Object.values(cfg.chapterRefs ?? {}).flat().find((b) => b.id === kbId)
      ?? Object.values(cfg.unitRefs).flat().find((b) => b.id === kbId)
    if (bound != null && bound.title !== '') title = bound.title
  }

  let exists = false
  let bytes = 0
  let mtime = ''
  try {
    const st = statSync(targetAbs)
    exists = st.isFile()
    bytes = exists ? st.size : 0
    mtime = st.mtime.toISOString()
  } catch {
    exists = false
  }
  return {
    abs: targetAbs,
    rel: formatKbInput(kbId),
    name: `【知识库】${title}`,
    exists,
    bytes,
    mtime,
  }
}

/** 供 scope.ts / packet.ts 识别某材料路径是否来自全局知识库或离线知识快照 */
export function extractKnowledgeIdFromMaterialPath(absPath: string): string | null {
  const norm = String(absPath ?? '').replace(/\\/g, '/')
  const m1 = /\/knowledge\/items\/([a-z0-9][a-z0-9_-]{1,62})\/content\.md$/i.exec(norm)
  if (m1 != null) return m1[1]
  const m2 = /\/_源\/知识快照\/([a-z0-9][a-z0-9_-]{1,62})\/content\.md$/i.exec(norm)
  if (m2 != null) return m2[1]
  return null
}

export function knowledgeAssetsDirOfMaterialPath(absPath: string): string | null {
  if (extractKnowledgeIdFromMaterialPath(absPath) == null) return null
  const assetsDir = join(dirname(absPath), 'assets')
  return existsSync(assetsDir) ? assetsDir : null
}

/** 供 shared-prefix.ts 调用：读取当前项目绑定的全部基准知识正文（优先全局最新内容，离线回退项目快照） */
export function resolveProjectBaselineForSharedPrefix(
  projectDir: string,
  explicitDataRoot?: string,
): Array<{
  kbId: string
  nodeId: string
  title: string
  relPath: string
  absPath: string
  content: string
}> {
  const cfg = readProjectKnowledgeConfig(projectDir)
  if (cfg.baseline.length === 0) return []
  const dataRoot = resolveKnowledgeDataRootForProject(projectDir, explicitDataRoot)
  const idx = dataRoot !== '' ? readKnowledgeIndex(dataRoot) : null
  const metaById = new Map((idx?.items ?? []).map((x) => [x.id, x]))
  const out: Array<{
    kbId: string
    nodeId: string
    title: string
    relPath: string
    absPath: string
    content: string
  }> = []

  for (const ref of cfg.baseline) {
    const globalMd = dataRoot !== '' ? knowledgeContentPath(dataRoot, ref.id) : ''
    const snapMd = join(projectKnowledgeSnapshotDir(projectDir, ref.id), 'content.md')
    let absPath = ''
    let title = ref.title || ref.id
    if (globalMd !== '' && existsSync(globalMd)) {
      absPath = globalMd
      title = metaById.get(ref.id)?.title ?? title
    } else if (existsSync(snapMd)) {
      absPath = snapMd
      title = readOfflineSnapshotMeta(projectDir, ref.id)?.title ?? title
    }
    if (absPath === '') continue
    try {
      const content = normalizeKnowledgeMarkdown(readFileSync(absPath, 'utf8'))
      if (content === '') continue
      out.push({
        kbId: ref.id,
        nodeId: formatKbInput(ref.id),
        title: `【基准知识】${title}`,
        relPath: `knowledge/items/${ref.id}/content.md`,
        absPath,
        content,
      })
    } catch { /* skip broken */ }
  }
  return out
}

function readBoundBaselineText(projectDir: string, id: string, boundSha1?: string): string | null {
  const snapDir = projectKnowledgeSnapshotDir(projectDir, id)
  const candidates: string[] = []
  const bySha = boundBaselineFileForSha1(snapDir, boundSha1)
  if (bySha != null) candidates.push(bySha)
  candidates.push(join(snapDir, 'bound.md'), join(snapDir, 'content.md'))
  for (const p of candidates) {
    if (existsSync(p)) {
      try { return normalizeKnowledgeMarkdown(readFileSync(p, 'utf8')) } catch { /* ignore */ }
    }
  }
  return null
}

function buildRefStatusView(
  dataRoot: string,
  projectDir: string,
  binding: KnowledgeRefBinding,
  metaById: Map<string, KnowledgeItemMeta>,
): KnowledgeRefStatusView {
  const meta = metaById.get(binding.id)
  if (meta != null) {
    const currentMdPath = knowledgeContentPath(dataRoot, binding.id)
    const currentText = existsSync(currentMdPath)
      ? normalizeKnowledgeMarkdown(readFileSync(currentMdPath, 'utf8'))
      : ''
    const currentSha1 = sha1OfText(currentText)
    const boundSha1 = binding.boundSha1 || currentSha1
    if (boundSha1 !== currentSha1) {
      const boundText = readBoundBaselineText(projectDir, binding.id, boundSha1) ?? ''
      const diff = diffLines(boundText, currentText)
      return {
        id: binding.id,
        title: meta.title,
        tags: meta.tags,
        boundSha1,
        currentSha1,
        boundAt: binding.boundAt,
        updatedAt: meta.updatedAt,
        chars: currentText.length,
        status: 'revised',
        diffStats: {
          added: diff.stats.added,
          removed: diff.stats.removed,
          replaced: diff.stats.replaced,
          hunks: diff.stats.hunks,
        },
      }
    }
    return {
      id: binding.id,
      title: meta.title,
      tags: meta.tags,
      boundSha1,
      currentSha1,
      boundAt: binding.boundAt,
      updatedAt: meta.updatedAt,
      chars: currentText.length,
      status: 'up-to-date',
    }
  }

  const snap = readOfflineSnapshotMeta(projectDir, binding.id)
  if (snap != null) {
    return {
      id: binding.id,
      title: snap.title || binding.title,
      tags: snap.tags.length > 0 ? snap.tags : (binding.tags ?? []),
      boundSha1: binding.boundSha1 || snap.sha1,
      currentSha1: snap.sha1,
      boundAt: binding.boundAt,
      updatedAt: binding.boundAt,
      chars: snap.content.length,
      status: 'snapshot-only',
    }
  }

  return {
    id: binding.id,
    title: binding.title || binding.id,
    tags: binding.tags ?? [],
    boundSha1: binding.boundSha1,
    currentSha1: '',
    boundAt: binding.boundAt,
    updatedAt: binding.boundAt,
    chars: 0,
    status: 'missing',
  }
}

/** 检查项目内所有知识库引用（项目基准 + 章级 chapterRefs + 各节点 kb:<id>）的 sha1 版本状态与行级修订统计 */
export function inspectProjectKnowledgeStatus(
  dataRoot: string,
  projectDir: string,
  board?: Board | null,
): {
  baseline: KnowledgeRefStatusView[]
  chapterRefs: Record<string, KnowledgeRefStatusView[]>
  unitRefs: Record<string, KnowledgeRefStatusView[]>
  revisedCount: number
  baselineTotalChars: number
} {
  const cfg = readProjectKnowledgeConfig(projectDir)
  const idx = readKnowledgeIndex(dataRoot)
  const metaById = new Map(idx.items.map((x) => [x.id, x]))
  const revisedIds = new Set<string>()

  const baseline = cfg.baseline.map((b) => {
    const v = buildRefStatusView(dataRoot, projectDir, b, metaById)
    if (v.status === 'revised') revisedIds.add(v.id)
    return v
  })
  const baselineTotalChars = baseline.reduce((sum, x) => sum + x.chars, 0)

  let effBoard = board ?? null
  if (effBoard == null && existsSync(join(projectDir, '.plan-board', 'plan.board.json'))) {
    try { effBoard = load(projectDir).board } catch { effBoard = null }
  }

  const chapterRefs: Record<string, KnowledgeRefStatusView[]> = {}
  const modIdSet = effBoard != null
    ? new Set(effBoard.nodes.filter((n) => n.type === 'module').map((n) => n.id))
    : null
  for (const [cid, list] of Object.entries(cfg.chapterRefs ?? {})) {
    if (!Array.isArray(list) || list.length === 0) continue
    if (modIdSet != null && !modIdSet.has(cid)) continue
    chapterRefs[cid] = list.map((binding) => {
      const v = buildRefStatusView(dataRoot, projectDir, binding, metaById)
      if (v.status === 'revised') revisedIds.add(`chapter:${cid}:${v.id}`)
      return v
    })
  }

  const unitRefs: Record<string, KnowledgeRefStatusView[]> = {}
  const nodes: ReadonlyArray<Pick<Unit, 'id' | 'inputs'>> = effBoard?.nodes ?? []
  for (const node of nodes) {
    const kbIds = (node.inputs ?? [])
      .map((inp) => parseKbInputId(String(inp)))
      .filter((x): x is string => x != null)
    if (kbIds.length === 0) continue
    const savedList = cfg.unitRefs[node.id] ?? []
    const savedById = new Map(savedList.map((r) => [r.id, r]))
    unitRefs[node.id] = kbIds.map((id) => {
      const binding: KnowledgeRefBinding = savedById.get(id) ?? {
        id,
        title: metaById.get(id)?.title ?? id,
        boundSha1: metaById.get(id)?.sha1 ?? '',
        boundAt: '',
        tags: metaById.get(id)?.tags,
      }
      const v = buildRefStatusView(dataRoot, projectDir, binding, metaById)
      if (v.status === 'revised') revisedIds.add(`${node.id}:${v.id}`)
      return v
    })
  }

  return {
    baseline,
    chapterRefs,
    unitRefs,
    revisedCount: revisedIds.size,
    baselineTotalChars,
  }
}

/** 获取某条已修订知识库条目的非破坏性行级差异详情（复用 contentlink.diffLines） */
export function getProjectKnowledgeDiff(
  dataRoot: string,
  projectDir: string,
  kbId: string,
  unitId?: string,
): {
  id: string
  title: string
  boundSha1: string
  currentSha1: string
  boundText: string
  currentText: string
  hasSnapshotBaseline: boolean
  diff: LineDiff
} {
  if (!isSafeKnowledgeId(kbId)) throw new Error('非法的知识条目 ID')
  const detail = readKnowledgeItem(dataRoot, kbId)
  if (detail == null) throw new Error('全局知识库中未找到该条目（可能已被删除）')

  const cfg = readProjectKnowledgeConfig(projectDir)
  let binding: KnowledgeRefBinding | undefined
  if (unitId === '__baseline__') {
    binding = cfg.baseline.find((b) => b.id === kbId)
  } else if (unitId?.startsWith('chapter:')) {
    const cid = unitId.slice('chapter:'.length)
    binding = cfg.chapterRefs?.[cid]?.find((b) => b.id === kbId)
  } else if (unitId && unitId !== 'all') {
    binding = cfg.unitRefs[unitId]?.find((b) => b.id === kbId)
      ?? cfg.chapterRefs?.[unitId]?.find((b) => b.id === kbId)
  } else {
    const baseHit = cfg.baseline.find((b) => b.id === kbId)
    const chapterHits = Object.values(cfg.chapterRefs ?? {}).flat().filter((b) => b.id === kbId)
    const unitHits = Object.values(cfg.unitRefs).flat().filter((b) => b.id === kbId)
    binding = (baseHit != null && baseHit.boundSha1 !== detail.meta.sha1 ? baseHit : undefined)
      ?? chapterHits.find((b) => b.boundSha1 !== detail.meta.sha1)
      ?? unitHits.find((b) => b.boundSha1 !== detail.meta.sha1)
      ?? baseHit
      ?? chapterHits[0]
      ?? unitHits[0]
  }
  const snapText = readBoundBaselineText(projectDir, kbId, binding?.boundSha1)
  const boundText = snapText ?? ''
  const currentText = detail.content
  return {
    id: kbId,
    title: detail.meta.title,
    boundSha1: binding?.boundSha1 ?? sha1OfText(boundText),
    currentSha1: detail.meta.sha1,
    boundText,
    currentText,
    hasSnapshotBaseline: snapText != null,
    diff: diffLines(boundText, currentText),
  }
}

/** 非破坏性确认同步最新知识版本：刷新项目的 boundSha1 与 _源/知识快照/<id>/，不强行覆盖已写完章节正文 */
export function syncProjectKnowledgeRefVersion(
  dataRoot: string,
  projectDir: string,
  kbId: string,
  unitId?: string,
): ProjectKnowledgeConfig {
  if (!isSafeKnowledgeId(kbId)) throw new Error('非法的知识条目 ID')
  const detail = readKnowledgeItem(dataRoot, kbId)
  if (detail == null) throw new Error('全局知识库中未找到该条目：' + kbId)

  const cfg = readProjectKnowledgeConfig(projectDir)
  const now = new Date().toISOString()
  const freshBinding: KnowledgeRefBinding = {
    id: kbId,
    title: detail.meta.title,
    boundSha1: detail.meta.sha1,
    boundAt: now,
    tags: detail.meta.tags,
  }

  const syncAll = !unitId || unitId === 'all'
  const isChapterScope = typeof unitId === 'string' && unitId.startsWith('chapter:')
  const targetChapterId = isChapterScope ? unitId.slice('chapter:'.length) : ''
  const nextBaseline = cfg.baseline.map((b) => (b.id === kbId && (syncAll || unitId === '__baseline__') ? freshBinding : b))
  let nextChapterRefs: Record<string, KnowledgeRefBinding[]> | undefined
  if (cfg.chapterRefs !== undefined) {
    nextChapterRefs = {}
    for (const [cid, list] of Object.entries(cfg.chapterRefs)) {
      if (syncAll || (isChapterScope && cid === targetChapterId) || (!isChapterScope && unitId === cid)) {
        nextChapterRefs[cid] = list.map((b) => (b.id === kbId ? freshBinding : b))
      } else {
        nextChapterRefs[cid] = list
      }
    }
  }
  const nextUnitRefs: Record<string, KnowledgeRefBinding[]> = {}
  for (const [uid, list] of Object.entries(cfg.unitRefs)) {
    if (syncAll || (!isChapterScope && uid === unitId)) {
      nextUnitRefs[uid] = list.map((b) => (b.id === kbId ? freshBinding : b))
    } else {
      nextUnitRefs[uid] = list
    }
  }
  // 若节点 inputs 含 kb:<id> 但尚未写入 cfg.unitRefs[uid]，一并补齐最新指纹
  if (
    unitId
    && unitId !== 'all'
    && unitId !== '__baseline__'
    && !isChapterScope
    && !(cfg.chapterRefs != null && Object.prototype.hasOwnProperty.call(cfg.chapterRefs, unitId))
    && !nextUnitRefs[unitId]?.some((b) => b.id === kbId)
  ) {
    nextUnitRefs[unitId] = [...(nextUnitRefs[unitId] ?? []), freshBinding]
  }

  const nextCfg: ProjectKnowledgeConfig = {
    ...cfg,
    baseline: nextBaseline,
    ...(nextChapterRefs !== undefined ? { chapterRefs: nextChapterRefs } : {}),
    unitRefs: nextUnitRefs,
  }
  // 写入新快照前，检查该项目是否仍有未同步到最新 sha1 的绑定方；若有则归档旧 bound.md 按指纹保留基线
  const remainingOldSha1s = collectProjectBoundSha1sForKb(nextCfg, kbId).filter((s) => s !== detail.meta.sha1)
  writeProjectBoundSnapshot(dataRoot, projectDir, detail, { preserveSha1s: remainingOldSha1s })

  const saved = writeProjectKnowledgeConfig(projectDir, nextCfg)
  appendEvent(projectDir, { kind: 'knowledge_ref_synced', kbId, sha1: detail.meta.sha1, scope: unitId || 'all' })
  return saved
}

/**
 * 供 transfer.exportProjectZip 调用：
 * 将项目实际关联的全部知识条目（项目基准 + 活跃节点 kb:<id>）纯内存打包进 `project/_源/知识快照/<id>/`，
 * 确保导出的 .project.zip 跨设备离线打开时 100% 自包含且绝不污染接收方全局知识库。
 */
export function bundleProjectKnowledgeSnapshots(
  dataRoot: string,
  projectDir: string,
  activeNodes: ReadonlyArray<Pick<Unit, 'id' | 'inputs'>>,
  entryMap: Map<string, Buffer>,
): string[] {
  const cfg = readProjectKnowledgeConfig(projectDir)
  const referencedIds = new Set<string>()
  for (const b of cfg.baseline) {
    if (isSafeKnowledgeId(b.id)) referencedIds.add(b.id)
  }
  for (const list of Object.values(cfg.chapterRefs ?? {})) {
    for (const b of list) {
      if (isSafeKnowledgeId(b.id)) referencedIds.add(b.id)
    }
  }
  for (const n of activeNodes) {
    for (const inp of n.inputs ?? []) {
      const id = parseKbInputId(String(inp))
      if (id != null) referencedIds.add(id)
    }
  }
  if (referencedIds.size === 0) return []

  const bundled: string[] = []
  for (const id of [...referencedIds].sort()) {
    const detail = readKnowledgeItem(dataRoot, id)
    if (detail != null) {
      const prefix = `project/_源/知识快照/${id}/`
      const mdBuf = Buffer.from(detail.content + (detail.content.endsWith('\n') || detail.content === '' ? '' : '\n'), 'utf8')
      entryMap.set(prefix + 'content.md', mdBuf)
      if (!entryMap.has(prefix + 'bound.md')) {
        entryMap.set(prefix + 'bound.md', mdBuf)
      }
      entryMap.set(prefix + 'meta.json', Buffer.from(JSON.stringify(detail.meta, null, 2) + '\n', 'utf8'))
      const srcAssets = knowledgeAssetsDir(dataRoot, id)
      for (const f of detail.assets) {
        try {
          entryMap.set(prefix + 'assets/' + f, readFileSync(join(srcAssets, f)))
        } catch { /* skip broken asset */ }
      }
      bundled.push(id)
    } else if (entryMap.has(`project/_源/知识快照/${id}/content.md`)) {
      bundled.push(id)
    }
  }
  return bundled
}
