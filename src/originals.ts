/**
 * 全局原件管理（Global Originals Archive）核心存储引擎（project 层）：
 *  - 目录布局：`<dataRoot>/originals/_index.json` + `<dataRoot>/originals/items/<id>/<sanitizedFileName>`；
 *  - 原样二进制留存（绝不篡改原始文件字节），提供原子索引读写、类型与 MIME 识别、安全路径校验、
 *    sha1 指纹去重提示、快捷分类标签管理与只读绝对路径解析（供跨项目材料与 IM 挂载）。
 */
import { createHash, randomBytes } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readdirSync, realpathSync, rmSync, statSync } from 'node:fs'
import { basename, dirname, extname, join, resolve } from 'node:path'

import type { OriginalFileKind, OriginalItemMeta } from './api.js'
import { withinDialog } from './artifact.js'
import { readFileSyncRetry, writeFileAtomic } from './fsretry.js'

export const ORIG_INPUT_PREFIX = 'orig:'
export const MAX_ORIGINAL_BYTES = 50 * 1024 * 1024

export const KNOWLEDGE_ORIGINAL_TAG = '知识库原件'

export const DEFAULT_ORIGINAL_PRESET_TAGS: readonly string[] = [
  '资质证明',
  '政策文件',
  '拓扑架构图',
  '历史方案',
  '台账测算',
  KNOWLEDGE_ORIGINAL_TAG,
  '其他原件',
]

export const BLOCKED_ORIGINAL_EXTS = new Set([
  '.exe', '.bat', '.cmd', '.ps1', '.sh', '.dll',
  '.msi', '.com', '.scr', '.vbs', '.vbe', '.pif', '.hta', '.reg',
])

const SAFE_ORIG_ID_RE = /^[a-z0-9][a-z0-9_-]{1,62}$/

const MIME_BY_EXT: Record<string, string> = {
  '.pdf': 'application/pdf',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xls': 'application/vnd.ms-excel',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.xlsm': 'application/vnd.ms-excel.sheet.macroEnabled.12',
  '.csv': 'text/csv; charset=utf-8',
  '.tsv': 'text/tab-separated-values; charset=utf-8',
  '.ppt': 'application/vnd.ms-powerpoint',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
  '.tif': 'image/tiff',
  '.tiff': 'image/tiff',
  '.svg': 'image/svg+xml',
  '.emf': 'image/x-emf',
  '.wmf': 'image/x-wmf',
  '.md': 'text/markdown; charset=utf-8',
  '.markdown': 'text/markdown; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.yaml': 'text/yaml; charset=utf-8',
  '.yml': 'text/yaml; charset=utf-8',
  '.log': 'text/plain; charset=utf-8',
  '.ini': 'text/plain; charset=utf-8',
  '.zip': 'application/zip',
}

export interface OriginalsIndexFile {
  schema: 1
  presetTags: string[]
  items: OriginalItemMeta[]
  updatedAt?: string
}

let activeOriginalsDataRoot = ''

export function setActiveOriginalsDataRoot(dataRoot: string): void {
  const clean = String(dataRoot ?? '').trim()
  activeOriginalsDataRoot = clean !== '' ? resolve(clean) : ''
}

export function resolveOriginalsDataRootForProject(projectDir?: string, explicitDataRoot?: string): string {
  const exp = String(explicitDataRoot ?? '').trim()
  if (exp !== '') return resolve(exp)
  const proj = String(projectDir ?? '').trim()
  if (proj !== '') {
    const absProj = resolve(proj)
    const parent1 = dirname(absProj)
    const parent2 = dirname(parent1)
    for (const cand of [parent2, parent1]) {
      if (cand && (existsSync(join(cand, 'originals')) || existsSync(join(cand, 'data.manifest.json')))) {
        return cand
      }
    }
  }
  if (activeOriginalsDataRoot !== '' && existsSync(activeOriginalsDataRoot)) {
    return activeOriginalsDataRoot
  }
  return activeOriginalsDataRoot
}

/** 别名导出：与 resolveKnowledgeDataRootForProject 同口径，优先显式 dataRoot，否则按 <dataRoot>/projects/<proj> 推导 */
export function resolveOriginalDataRootForProject(projectDir: string, explicitDataRoot?: string): string {
  return resolveOriginalsDataRootForProject(projectDir, explicitDataRoot)
}

/* ---------------- 路径与安全校验 ---------------- */

export function isSafeOriginalId(id: string): boolean {
  return SAFE_ORIG_ID_RE.test(String(id ?? '').trim())
}

export function parseOrigInputId(rawInput: string): string | null {
  const s = String(rawInput ?? '').trim()
  if (!s.startsWith(ORIG_INPUT_PREFIX)) return null
  const id = s.slice(ORIG_INPUT_PREFIX.length).trim()
  return isSafeOriginalId(id) ? id : null
}

export function formatOrigInput(id: string): string {
  return ORIG_INPUT_PREFIX + id.trim()
}

export function originalsRoot(dataRoot: string): string {
  return join(resolve(dataRoot), 'originals')
}

export function originalsIndexPath(dataRoot: string): string {
  return join(originalsRoot(dataRoot), '_index.json')
}

export function originalItemDir(dataRoot: string, id: string): string {
  const clean = String(id ?? '').trim()
  if (!isSafeOriginalId(clean)) throw new Error('非法的原件条目 ID：' + clean)
  const root = originalsRoot(dataRoot)
  const dir = resolve(join(root, 'items', clean))
  if (!withinDialog(root, dir) || dir === root) {
    throw new Error('原件条目目录越界：' + clean)
  }
  return dir
}

export function sanitizeOriginalFileName(rawName: string, fallback = 'original.bin'): string {
  const base = basename(String(rawName ?? '').replace(/\\/g, '/')).trim()
  const cleaned = base
    .replace(/[<>:"/\\|?*\x00-\x1f]+/g, '_')
    .replace(/^\.+/, '')
    .replace(/\.\.+/g, '.')
    .trim()
  if (cleaned === '' || cleaned === '.' || cleaned === '..') return fallback
  if (cleaned.length <= 140) return cleaned
  const ext = extname(cleaned)
  const stem = cleaned.slice(0, Math.max(1, 140 - ext.length))
  return stem + ext
}

export function isBlockedOriginalExt(ext: string): boolean {
  const norm = normalizeExt(ext)
  return norm !== '' && BLOCKED_ORIGINAL_EXTS.has(norm)
}

function normalizeExt(raw: string): string {
  const s = String(raw ?? '').trim().toLowerCase()
  if (s === '') return ''
  return s.startsWith('.') ? s : '.' + s
}

export function classifyOriginalKind(ext: string): OriginalFileKind {
  const e = normalizeExt(ext)
  if (e === '.pdf') return 'pdf'
  if (e === '.docx' || e === '.doc') return 'doc'
  if (e === '.xlsx' || e === '.xlsm' || e === '.xls' || e === '.csv' || e === '.tsv') return 'sheet'
  if (e === '.pptx' || e === '.ppt') return 'slide'
  if (e === '.png' || e === '.jpg' || e === '.jpeg' || e === '.webp' || e === '.gif' || e === '.bmp' || e === '.tif' || e === '.tiff') {
    return 'image'
  }
  if (e === '.svg' || e === '.emf' || e === '.wmf') return 'vector'
  if (e === '.md' || e === '.markdown' || e === '.txt' || e === '.json' || e === '.xml' || e === '.yaml' || e === '.yml' || e === '.ini' || e === '.log') {
    return 'text'
  }
  return 'other'
}

export function mimeOfOriginalExt(ext: string): string {
  const e = normalizeExt(ext)
  return MIME_BY_EXT[e] ?? 'application/octet-stream'
}

export function originalFileAbs(dataRoot: string, item: Pick<OriginalItemMeta, 'id' | 'fileName'>): string {
  const dir = originalItemDir(dataRoot, item.id)
  const name = String(item.fileName ?? '').trim()
  if (name === '' || name.includes('\0') || name.includes('..') || /[\\/]/.test(name)) {
    throw new Error('非法的原件文件名：' + name)
  }
  const abs = resolve(join(dir, name))
  if (!withinDialog(dir, abs) || abs === dir || !withinDialog(originalsRoot(dataRoot), abs)) {
    throw new Error('原件路径越界：' + name)
  }
  return abs
}

export function normalizeOriginalTags(raw: unknown): string[] {
  const arr = Array.isArray(raw)
    ? raw
    : (typeof raw === 'string' ? raw.split(/[,，、;\n]+/) : [])
  const out: string[] = []
  const seen = new Set<string>()
  for (const v of arr) {
    const t = String(v ?? '').trim().slice(0, 32)
    if (t === '' || seen.has(t)) continue
    seen.add(t)
    out.push(t)
    if (out.length >= 20) break
  }
  return out
}

function sha1OfBuffer(buf: Buffer): string {
  return createHash('sha1').update(buf).digest('hex')
}

export function generateOriginalId(prefix = 'orig'): string {
  const ts = Date.now().toString(36)
  const rand = randomBytes(3).toString('hex')
  return `${prefix}-${ts}-${rand}`
}

/* ---------------- 索引读写与自愈 ---------------- */

function normalizeItemMeta(raw: unknown): OriginalItemMeta | null {
  if (raw == null || typeof raw !== 'object' || Array.isArray(raw)) return null
  const o = raw as Record<string, unknown>
  const id = typeof o.id === 'string' ? o.id.trim() : ''
  const fileName = typeof o.fileName === 'string' ? o.fileName.trim() : ''
  if (!isSafeOriginalId(id) || fileName === '' || fileName.includes('..') || /[\\/]/.test(fileName)) {
    return null
  }
  const ext = normalizeExt(typeof o.ext === 'string' && o.ext.trim() !== '' ? o.ext : extname(fileName))
  const kind: OriginalFileKind = classifyOriginalKind(ext)
  const mime = typeof o.mime === 'string' && o.mime.trim() !== '' ? o.mime.trim() : mimeOfOriginalExt(ext)
  const defaultTitle = fileName.replace(/\.[^.]+$/, '').trim() || fileName
  const title = typeof o.title === 'string' && o.title.trim() !== '' ? o.title.trim() : defaultTitle
  const bytes = typeof o.bytes === 'number' && Number.isFinite(o.bytes) && o.bytes >= 0 ? Math.trunc(o.bytes) : 0
  const sha1 = typeof o.sha1 === 'string' ? o.sha1.trim() : ''
  const tags = normalizeOriginalTags(o.tags)
  const note = typeof o.note === 'string' ? o.note : ''
  const now = new Date().toISOString()
  const createdAt = typeof o.createdAt === 'string' && o.createdAt.trim() !== '' ? o.createdAt : now
  const updatedAt = typeof o.updatedAt === 'string' && o.updatedAt.trim() !== '' ? o.updatedAt : createdAt
  const convertedKbId = typeof o.convertedKbId === 'string' && o.convertedKbId.trim() !== '' ? o.convertedKbId.trim() : undefined
  const convertedKbTitle = typeof o.convertedKbTitle === 'string' && o.convertedKbTitle.trim() !== '' ? o.convertedKbTitle.trim() : undefined
  return {
    id,
    title,
    fileName,
    ext,
    kind,
    mime,
    bytes,
    sha1,
    tags,
    note,
    ...(convertedKbId !== undefined ? { convertedKbId } : {}),
    ...(convertedKbTitle !== undefined ? { convertedKbTitle } : {}),
    createdAt,
    updatedAt,
  }
}

/** 记录曾发生解析损坏的 `_index.json` 规范路径，供下次写入覆盖前仅备份一次 */
const pendingCorruptIndexBackup = new Set<string>()
const IGNORED_OS_META_FILES = new Set(['thumbs.db', 'desktop.ini', '.ds_store'])

/** 扫描 `originals/items/<id>/` 盘面真实存活原件，用于索引损坏自愈重建与云同步增量落盘孤儿纳管 */
function scanDiskOriginalItems(dataRoot: string, existingIds: ReadonlySet<string>): OriginalItemMeta[] {
  const root = originalsRoot(dataRoot)
  const itemsRoot = join(root, 'items')
  if (!existsSync(itemsRoot)) return []
  let realRoot = ''
  try {
    realRoot = realpathSync(root)
  } catch {
    return []
  }
  let dirs: Array<{ name: string; isDirectory: () => boolean }> = []
  try {
    dirs = readdirSync(itemsRoot, { withFileTypes: true })
  } catch {
    return []
  }

  const recovered: OriginalItemMeta[] = []
  for (const ent of dirs) {
    if (!ent.isDirectory() || !isSafeOriginalId(ent.name) || existingIds.has(ent.name)) continue
    const id = ent.name
    let itemDir: string
    try {
      itemDir = originalItemDir(dataRoot, id)
    } catch {
      continue
    }
    let files: Array<{ name: string; isFile: () => boolean }> = []
    try {
      files = readdirSync(itemDir, { withFileTypes: true })
    } catch {
      continue
    }
    const candidates: Array<{ fileName: string; abs: string; mtimeMs: number; size: number }> = []
    for (const f of files) {
      if (!f.isFile()) continue
      const fileName = f.name
      if (
        fileName === ''
        || fileName.startsWith('.')
        || fileName.includes('.tmp.')
        || fileName.includes('..')
        || fileName.includes('\0')
        || /[\\/]/.test(fileName)
        || IGNORED_OS_META_FILES.has(fileName.toLowerCase())
      ) {
        continue
      }
      const ext = normalizeExt(extname(fileName))
      if (isBlockedOriginalExt(ext)) continue
      try {
        const abs = originalFileAbs(dataRoot, { id, fileName })
        const st = statSync(abs)
        if (!st.isFile()) continue
        const realAbs = realpathSync(abs)
        if (!withinDialog(realRoot, realAbs) || realAbs === realRoot) continue
        candidates.push({ fileName, abs: realAbs, mtimeMs: st.mtimeMs, size: st.size })
      } catch {
        continue
      }
    }
    if (candidates.length === 0) continue
    candidates.sort((a, b) => b.mtimeMs - a.mtimeMs || a.fileName.localeCompare(b.fileName))
    const picked = candidates[0]
    const ext = normalizeExt(extname(picked.fileName))
    let sha1 = ''
    if (picked.size <= MAX_ORIGINAL_BYTES) {
      try {
        sha1 = sha1OfBuffer(readFileSyncRetry(picked.abs))
      } catch {
        sha1 = ''
      }
    }
    const defaultTitle = picked.fileName.replace(/\.[^.]+$/, '').trim() || picked.fileName
    const iso = new Date(picked.mtimeMs).toISOString()
    recovered.push({
      id,
      title: defaultTitle.slice(0, 120),
      fileName: picked.fileName,
      ext,
      kind: classifyOriginalKind(ext),
      mime: mimeOfOriginalExt(ext),
      bytes: picked.size,
      sha1,
      tags: [],
      note: '',
      createdAt: iso,
      updatedAt: iso,
    })
  }
  return recovered
}

export function readOriginalsIndex(dataRoot: string): OriginalsIndexFile {
  const p = originalsIndexPath(dataRoot)
  const normPath = resolve(p)
  let presetTags: string[] = [...DEFAULT_ORIGINAL_PRESET_TAGS]
  const items: OriginalItemMeta[] = []
  const seen = new Set<string>()
  let updatedAt: string | undefined

  if (!existsSync(p)) {
    pendingCorruptIndexBackup.delete(normPath)
  } else {
    let corrupt = false
    try {
      const rawText = readFileSyncRetry(p, 'utf8').replace(/^\uFEFF/, '')
      const parsed = JSON.parse(rawText) as Partial<OriginalsIndexFile> | null
      if (
        parsed == null
        || typeof parsed !== 'object'
        || Array.isArray(parsed)
        || (parsed.items !== undefined && !Array.isArray(parsed.items))
      ) {
        corrupt = true
      } else {
        if (Array.isArray(parsed.presetTags)) {
          presetTags = normalizeOriginalTags(parsed.presetTags)
        }
        const rawItems = Array.isArray(parsed.items) ? parsed.items : []
        for (const r of rawItems) {
          const m = normalizeItemMeta(r)
          if (m == null || seen.has(m.id)) continue
          seen.add(m.id)
          items.push(m)
        }
        if (typeof parsed.updatedAt === 'string') {
          updatedAt = parsed.updatedAt
        }
      }
    } catch {
      corrupt = true
    }
    if (corrupt) {
      pendingCorruptIndexBackup.add(normPath)
    } else {
      pendingCorruptIndexBackup.delete(normPath)
    }
  }

  // 与 knowledge.ts 对齐：自动扫描 originals/items/<id>/ 自愈重建（涵盖索引损坏与云同步增量落盘孤儿）
  for (const adopted of scanDiskOriginalItems(dataRoot, seen)) {
    seen.add(adopted.id)
    items.push(adopted)
  }

  return {
    schema: 1,
    presetTags,
    items,
    ...(updatedAt !== undefined ? { updatedAt } : {}),
  }
}

function writeOriginalsIndex(dataRoot: string, idx: OriginalsIndexFile): void {
  const root = originalsRoot(dataRoot)
  mkdirSync(root, { recursive: true })
  const p = originalsIndexPath(dataRoot)
  const normPath = resolve(p)
  if (pendingCorruptIndexBackup.has(normPath)) {
    pendingCorruptIndexBackup.delete(normPath)
    if (existsSync(p)) {
      try {
        const ts = String(Date.now())
        let backupPath = join(root, `_index.corrupt.${ts}.json`)
        if (existsSync(backupPath)) {
          backupPath = join(root, `_index.corrupt.${ts}-${randomBytes(2).toString('hex')}.json`)
        }
        copyFileSync(p, backupPath)
      } catch { /* 损坏备份失败不阻断自愈落盘 */ }
    }
  }
  const payload: OriginalsIndexFile = {
    schema: 1,
    presetTags: normalizeOriginalTags(idx.presetTags),
    items: idx.items,
    updatedAt: new Date().toISOString(),
  }
  writeFileAtomic(p, JSON.stringify(payload, null, 2) + '\n', 'utf8')
}

function computeAllTags(items: readonly OriginalItemMeta[]): Array<{ name: string; count: number }> {
  const counts = new Map<string, number>()
  for (const it of items) {
    for (const tg of it.tags) {
      counts.set(tg, (counts.get(tg) ?? 0) + 1)
    }
  }
  return [...counts.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => (b.count - a.count) || a.name.localeCompare(b.name, 'zh-Hans-CN'))
}

function existingItemsOf(dataRoot: string, idx: OriginalsIndexFile): OriginalItemMeta[] {
  const alive: OriginalItemMeta[] = []
  for (const item of idx.items) {
    try {
      const abs = originalFileAbs(dataRoot, item)
      if (!existsSync(abs)) continue
      const st = statSync(abs)
      if (!st.isFile()) continue
      alive.push(item.bytes === st.size ? item : { ...item, bytes: st.size })
    } catch {
      /* 自愈跳过损坏或越界条目 */
    }
  }
  alive.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id))
  return alive
}

/* ---------------- 核心 CRUD、检索与标签管理 ---------------- */

export interface ListOriginalsOptions {
  q?: string
  kind?: string
  tag?: string
}

export function listOriginals(
  dataRoot: string,
  opts: ListOriginalsOptions = {},
): {
  items: OriginalItemMeta[]
  presetTags: string[]
  allTags: Array<{ name: string; count: number }>
} {
  const idx = readOriginalsIndex(dataRoot)
  const alive = existingItemsOf(dataRoot, idx)
  const allTags = computeAllTags(alive)

  const qLower = String(opts.q ?? '').trim().toLowerCase()
  const kindFilter = String(opts.kind ?? '').trim().toLowerCase()
  const tagFilter = String(opts.tag ?? '').trim()

  const filtered = alive.filter((it) => {
    if (kindFilter !== '' && kindFilter !== 'all' && it.kind !== kindFilter) return false
    if (tagFilter !== '' && !it.tags.includes(tagFilter)) return false
    if (qLower !== '') {
      const hay = [it.title, it.fileName, it.note, ...it.tags].join(' ').toLowerCase()
      const terms = qLower.split(/\s+/).filter(Boolean)
      for (const t of terms) {
        if (!hay.includes(t)) return false
      }
    }
    return true
  })

  return {
    items: filtered,
    presetTags: idx.presetTags,
    allTags,
  }
}

export function getOriginalMeta(dataRoot: string, id: string): OriginalItemMeta | null {
  const clean = String(id ?? '').trim()
  if (!isSafeOriginalId(clean)) return null
  const idx = readOriginalsIndex(dataRoot)
  const found = idx.items.find((x) => x.id === clean)
  if (found == null) return null
  try {
    const abs = originalFileAbs(dataRoot, found)
    if (!existsSync(abs) || !statSync(abs).isFile()) return null
    return found
  } catch {
    return null
  }
}

export function resolveOriginalFilePath(dataRoot: string, id: string): string | null {
  const item = getOriginalMeta(dataRoot, id)
  if (item == null) return null
  try {
    const root = originalsRoot(dataRoot)
    const abs = originalFileAbs(dataRoot, item)
    if (!withinDialog(root, abs) || abs === root) return null
    if (!existsSync(abs) || !statSync(abs).isFile()) return null
    const realRoot = realpathSync(root)
    const realAbs = realpathSync(abs)
    if (!withinDialog(realRoot, realAbs) || realAbs === realRoot) return null
    return realAbs
  } catch {
    return null
  }
}

/** 从绝对路径识别是否属于 `<dataRoot>/originals/items/<id>/<fileName>`（供 scope.ts / readscope 标记 orig:<id>） */
export function extractOriginalIdFromMaterialPath(absPath: string): string | null {
  const norm = String(absPath ?? '').replace(/\\/g, '/')
  const m = /\/originals\/items\/([a-z0-9][a-z0-9_-]{1,62})\/[^/]+$/i.exec(norm)
  if (m == null) return null
  return isSafeOriginalId(m[1]) ? m[1] : null
}

/** 解析工作台助手 IM 安全相对引用 `_orig/<id>`，非法或越界返回 null */
export function parseImOriginalRef(raw: string): string | null {
  const norm = String(raw ?? '').trim().replace(/\\/g, '/')
  if (!norm.startsWith('_orig/')) return null
  const segs = norm.split('/')
  if (segs.length !== 2) return null
  const id = segs[1].trim()
  return isSafeOriginalId(id) ? id : null
}

/** 供 materials.resolveMaterials 调用：将 `orig:<id>` 零拷贝解析为只读材料条目（严格 withinDialog + realpathSync 边界校验） */
export function resolveOriginalMaterialEntry(
  projectDir: string,
  origId: string,
  explicitDataRoot?: string,
): {
  abs: string
  rel: string
  name: string
  exists: boolean
  bytes: number
  mtime: string
} | null {
  const cleanId = String(origId ?? '').trim()
  if (!isSafeOriginalId(cleanId)) return null
  const dataRoot = resolveOriginalDataRootForProject(projectDir, explicitDataRoot)
  if (dataRoot === '') return null

  const root = originalsRoot(dataRoot)
  const idx = readOriginalsIndex(dataRoot)
  const item = idx.items.find((x) => x.id === cleanId)
  if (item == null) {
    return {
      abs: join(root, 'items', cleanId),
      rel: formatOrigInput(cleanId),
      name: cleanId,
      exists: false,
      bytes: 0,
      mtime: '',
    }
  }

  let abs: string
  try {
    abs = originalFileAbs(dataRoot, item)
  } catch {
    return null
  }
  if (!withinDialog(root, abs) || abs === root) return null

  let exists = false
  let bytes = 0
  let mtime = ''
  let finalAbs = abs
  try {
    const st = statSync(abs)
    if (st.isFile()) {
      const realRoot = realpathSync(root)
      const realAbs = realpathSync(abs)
      if (!withinDialog(realRoot, realAbs) || realAbs === realRoot) {
        return null
      }
      exists = true
      bytes = st.size
      mtime = st.mtime.toISOString()
      finalAbs = realAbs
    }
  } catch {
    exists = false
  }

  return {
    abs: finalAbs,
    rel: formatOrigInput(cleanId),
    name: item.fileName,
    exists,
    bytes,
    mtime,
  }
}

export interface ResolvedImOriginalAttachment {
  abs: string
  root: string
  name: string
  title: string
  ref: string
  bytes: number
  mime: string
}

/** 供 src/routes/im.ts 与 driver/im-session.ts 直接调用：校验并解析全局原件库只读附件（`_orig/<id>`） */
export function resolveImOriginalAttachment(opts: {
  dataRoot?: string
  projectDir?: string
  origId: string
}): ResolvedImOriginalAttachment | null {
  const cleanId = String(opts.origId ?? '').trim()
  if (!isSafeOriginalId(cleanId)) return null
  const dataRoot = resolveOriginalsDataRootForProject(opts.projectDir, opts.dataRoot)
  if (dataRoot === '') return null
  const item = getOriginalMeta(dataRoot, cleanId)
  if (item == null) return null

  let abs: string
  const root = originalsRoot(dataRoot)
  try {
    abs = originalFileAbs(dataRoot, item)
  } catch {
    return null
  }
  if (!withinDialog(root, abs) || abs === root) return null
  try {
    const st = statSync(abs)
    if (!st.isFile()) return null
    const realRoot = realpathSync(root)
    const realAbs = realpathSync(abs)
    if (!withinDialog(realRoot, realAbs) || realAbs === realRoot) return null
    return {
      abs: realAbs,
      root: realRoot,
      name: item.fileName,
      title: item.title,
      ref: `_orig/${item.id}`,
      bytes: st.size,
      mime: item.mime || mimeOfOriginalExt(item.ext),
    }
  } catch {
    return null
  }
}

/** 便捷包装：从 `_orig/<id>` 安全相对引用直接解析原件附件信息 */
export function resolveImOriginalFromRef(
  rawRef: string,
  opts: { dataRoot?: string; projectDir?: string } = {},
): ResolvedImOriginalAttachment | null {
  const origId = parseImOriginalRef(rawRef)
  if (origId == null) return null
  return resolveImOriginalAttachment({ ...opts, origId })
}

export interface SaveOriginalUploadInput {
  fileName: string
  buffer: Buffer
  title?: string
  tags?: unknown
  note?: string
  deduplicate?: boolean
}

export function saveOriginalUpload(
  dataRoot: string,
  input: SaveOriginalUploadInput,
): { item: OriginalItemMeta; duplicateOf?: OriginalItemMeta } {
  if (!Buffer.isBuffer(input.buffer) || input.buffer.length === 0) {
    throw new Error('上传的原件内容为空')
  }
  if (input.buffer.length > MAX_ORIGINAL_BYTES) {
    throw new Error(`原件文件超过 50MB 上限（当前 ${input.buffer.length} 字节）`)
  }
  const safeName = sanitizeOriginalFileName(input.fileName, 'original.bin')
  const ext = normalizeExt(extname(safeName))
  if (isBlockedOriginalExt(ext)) {
    throw new Error(`出于安全考虑，不允许上传危险可执行或脚本后缀文件（${ext}）`)
  }

  const sha1 = sha1OfBuffer(input.buffer)
  const idx = readOriginalsIndex(dataRoot)
  const alive = existingItemsOf(dataRoot, idx)
  const duplicateOf = alive.find((x) => x.sha1 === sha1)

  if (input.deduplicate === true && duplicateOf != null) {
    return { item: duplicateOf, duplicateOf }
  }

  const id = generateOriginalId('orig')
  const itemDir = originalItemDir(dataRoot, id)
  const targetAbs = originalFileAbs(dataRoot, { id, fileName: safeName })
  mkdirSync(itemDir, { recursive: true })
  writeFileAtomic(targetAbs, input.buffer)

  const now = new Date().toISOString()
  const rawTitle = typeof input.title === 'string' ? input.title.trim() : ''
  const defaultTitle = safeName.replace(/\.[^.]+$/, '').trim() || safeName
  const item: OriginalItemMeta = {
    id,
    title: rawTitle !== '' ? rawTitle.slice(0, 120) : defaultTitle.slice(0, 120),
    fileName: safeName,
    ext,
    kind: classifyOriginalKind(ext),
    mime: mimeOfOriginalExt(ext),
    bytes: input.buffer.length,
    sha1,
    tags: normalizeOriginalTags(input.tags),
    note: typeof input.note === 'string' ? input.note.trim().slice(0, 1000) : '',
    createdAt: now,
    updatedAt: now,
  }

  idx.items = [item, ...idx.items.filter((x) => x.id !== id)]
  writeOriginalsIndex(dataRoot, idx)
  return {
    item,
    ...(duplicateOf != null ? { duplicateOf } : {}),
  }
}

export interface UpdateOriginalMetaPatch {
  title?: string
  tags?: unknown
  note?: string
  convertedKbId?: string | null
  convertedKbTitle?: string | null
}

export function updateOriginalMeta(
  dataRoot: string,
  id: string,
  patch: UpdateOriginalMetaPatch,
): OriginalItemMeta | null {
  const clean = String(id ?? '').trim()
  if (!isSafeOriginalId(clean)) return null
  const idx = readOriginalsIndex(dataRoot)
  const pos = idx.items.findIndex((x) => x.id === clean)
  if (pos < 0) return null

  const cur = idx.items[pos]
  const next: OriginalItemMeta = { ...cur }
  if (typeof patch.title === 'string' && patch.title.trim() !== '') {
    next.title = patch.title.trim().slice(0, 120)
  }
  if (patch.tags !== undefined) {
    next.tags = normalizeOriginalTags(patch.tags)
  }
  if (typeof patch.note === 'string') {
    next.note = patch.note.trim().slice(0, 1000)
  }
  if (patch.convertedKbId !== undefined) {
    const kbId = typeof patch.convertedKbId === 'string' ? patch.convertedKbId.trim() : ''
    if (kbId !== '') next.convertedKbId = kbId
    else delete next.convertedKbId
  }
  if (patch.convertedKbTitle !== undefined) {
    const kbTitle = typeof patch.convertedKbTitle === 'string' ? patch.convertedKbTitle.trim() : ''
    if (kbTitle !== '') next.convertedKbTitle = kbTitle
    else delete next.convertedKbTitle
  }
  next.updatedAt = new Date().toISOString()

  idx.items[pos] = next
  writeOriginalsIndex(dataRoot, idx)
  return next
}

export function deleteOriginal(dataRoot: string, id: string): boolean {
  const clean = String(id ?? '').trim()
  if (!isSafeOriginalId(clean)) return false
  const idx = readOriginalsIndex(dataRoot)
  const beforeLen = idx.items.length
  const itemDir = originalItemDir(dataRoot, clean)
  const dirExisted = existsSync(itemDir)
  idx.items = idx.items.filter((x) => x.id !== clean)
  if (idx.items.length === beforeLen && !dirExisted) return false
  if (dirExisted) {
    rmSync(itemDir, { recursive: true, force: true })
  }
  writeOriginalsIndex(dataRoot, idx)
  return true
}

export type ManageOriginalTagAction =
  | { action: 'add-preset'; tag: string }
  | { action: 'remove-preset'; tag: string }
  | { action: 'rename'; fromTag: string; toTag: string }
  | { action: 'delete'; tag?: string; fromTag?: string }

export function manageOriginalTags(
  dataRoot: string,
  req: ManageOriginalTagAction,
): {
  presetTags: string[]
  allTags: Array<{ name: string; count: number }>
  affected: number
} {
  const idx = readOriginalsIndex(dataRoot)
  const now = new Date().toISOString()
  let affected = 0

  if (req.action === 'add-preset') {
    const tag = String(req.tag ?? '').trim().slice(0, 32)
    if (tag === '') throw new Error('快捷分类标签不能为空')
    if (!idx.presetTags.includes(tag)) {
      idx.presetTags = normalizeOriginalTags([...idx.presetTags, tag])
      affected = 1
    }
    writeOriginalsIndex(dataRoot, idx)
    return { presetTags: idx.presetTags, allTags: computeAllTags(existingItemsOf(dataRoot, idx)), affected }
  }

  if (req.action === 'remove-preset') {
    const tag = String(req.tag ?? '').trim()
    if (tag === '') throw new Error('请指定要移除的快捷分类标签')
    const nextPresets = idx.presetTags.filter((t) => t !== tag)
    if (nextPresets.length !== idx.presetTags.length) affected = 1
    idx.presetTags = nextPresets
    writeOriginalsIndex(dataRoot, idx)
    return { presetTags: idx.presetTags, allTags: computeAllTags(existingItemsOf(dataRoot, idx)), affected }
  }

  if (req.action === 'rename') {
    const fromTag = String(req.fromTag ?? '').trim()
    const toTag = String(req.toTag ?? '').trim().slice(0, 32)
    if (fromTag === '' || toTag === '') throw new Error('原标签与新标签名称均不能为空')
    if (fromTag !== toTag) {
      idx.presetTags = normalizeOriginalTags(idx.presetTags.map((t) => (t === fromTag ? toTag : t)))
      for (const item of idx.items) {
        if (!item.tags.includes(fromTag)) continue
        item.tags = normalizeOriginalTags(item.tags.map((t) => (t === fromTag ? toTag : t)))
        item.updatedAt = now
        affected += 1
      }
      writeOriginalsIndex(dataRoot, idx)
    }
    return { presetTags: idx.presetTags, allTags: computeAllTags(existingItemsOf(dataRoot, idx)), affected }
  }

  if (req.action === 'delete') {
    const target = String(req.fromTag ?? req.tag ?? '').trim()
    if (target === '') throw new Error('请指定要删除的标签名称')
    idx.presetTags = idx.presetTags.filter((t) => t !== target)
    for (const item of idx.items) {
      if (!item.tags.includes(target)) continue
      item.tags = item.tags.filter((t) => t !== target)
      item.updatedAt = now
      affected += 1
    }
    writeOriginalsIndex(dataRoot, idx)
    return { presetTags: idx.presetTags, allTags: computeAllTags(existingItemsOf(dataRoot, idx)), affected }
  }

  throw new Error('不支持的原件标签操作类型')
}
