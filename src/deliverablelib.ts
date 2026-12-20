/**
 * 全局配套材料模板库（`<dataRoot>/deliverables/<id>/`）：
 *  - 统一支持 `doc`（Word 文档模板）与 `ppt`（PPT 汇报模板，支持 16:9 / 16:10 / 4:3）双形态，零硬编码业务模板，跨项目/跨场景通用；
 *  - 目录结构：
 *      - `kind: 'doc'`：`meta.json` + `template.md` + `assets/`
 *      - `kind: 'ppt'`：`meta.json` + `deck.json` + `assets/`（图片路径统一归一化为 `assets/<file>`）
 *  - 双向纯转换：
 *      - 项目配套材料 → 全局模板：复制引用图片并归一化为 `assets/<file>`，剥离项目专属实例数据（doc 剥离 AI 已生成正文与 deps；ppt 剥离 `sourceUnitIds` 与 `sourceSha`）；
 *      - 全局模板 → 实例化到项目：doc 复制 `assets/` 至 `_源/配套材料/assets/<unitId>/`；ppt 复制 `assets/` 至 `_源/配套材料/<unitId>/assets/` 并重写 `slide.image.rel` 写入初始 `deck.json`。
 */
import { randomBytes } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { basename, extname, isAbsolute, join, relative, resolve } from 'node:path'

import { safeNamePart } from './cover.js'
import {
  DELIVERABLE_SRC_REL,
  deliverableAssetsDir,
  deliverableAssetsRelPrefix,
  deliverableKindOf,
  pptDeckDir,
  readDeliverableState,
  readPptDeck,
  rewriteImportedAssetPaths,
  writeDeliverableState,
  writePptDeck,
  type DeliverableKind,
} from './deliverable.js'
import { addUnit } from './edit.js'
import { writeFileSyncRetry } from './fsretry.js'
import {
  createDefaultPptDeck,
  isPptAspectRatio,
  isPptThemeId,
  normalizePptDeck,
  validatePptDeck,
  type PptAspectRatio,
  type PptDeck,
  type PptSlide,
  type PptThemeId,
} from './pptschema.js'
import type { Board, Unit } from './schema.js'

const DELIVERABLE_LIB_DIR = 'deliverables'
const DELIVERABLE_TEMPLATE_SCHEMA = 'dsh-deliverable-library/1'

export class DeliverableLibError extends Error {
  constructor(public status: number, message: string) {
    super(message)
    this.name = 'DeliverableLibError'
  }
}

export interface DeliverableTemplateMeta {
  id: string
  name: string
  /** 模板形态：`'doc'`（Word）或 `'ppt'`（PPT 汇报）；历史无该字段自动视作 `'doc'` */
  kind?: DeliverableKind
  description?: string
  formatId?: string
  /** PPT 模板主题 ID（仅 `kind === 'ppt'`） */
  themeId?: PptThemeId
  /** PPT 模板画面比例（仅 `kind === 'ppt'`） */
  aspect?: PptAspectRatio
  /** PPT 模板页数（仅 `kind === 'ppt'`） */
  slideCount?: number
  mode: 'template'
  createdAt: string
  updatedAt: string
}

export interface DeliverableTemplateEntry extends DeliverableTemplateMeta {
  dir: string
  template: string
  /** PPT 模板完整结构（仅 `kind === 'ppt'` 时提供） */
  deck?: PptDeck
  assets: string[]
}

export interface CreateDeliverableTemplateInput {
  id?: string
  name: string
  kind?: DeliverableKind
  description?: string
  formatId?: string
  template?: string
  /** 创建 `kind === 'ppt'` 模板时的默认主题（未提供 `deck` 时生效） */
  themeId?: PptThemeId
  /** 创建 `kind === 'ppt'` 模板时的默认画面比例（未提供 `deck` 时生效） */
  aspect?: PptAspectRatio
  /** 创建 `kind === 'ppt'` 模板时的初始页面结构 */
  deck?: PptDeck
  /** 将此目录下的安全图片文件拷入 `<tpl>/assets/` */
  seedAssetsDir?: string
  /** 指定拷贝进 `<tpl>/assets/` 的文件列表 */
  assetFiles?: Array<{ name: string; srcPath: string }>
}

export interface UpdateDeliverableTemplatePatch {
  name?: string
  description?: string
  formatId?: string | null
  template?: string
  deck?: PptDeck
}

export const deliverablesRoot = (dataRoot: string): string => join(dataRoot, DELIVERABLE_LIB_DIR)
const tplDirOf = (dataRoot: string, id: string): string => join(deliverablesRoot(dataRoot), id)
const metaFileOf = (dir: string): string => join(dir, 'meta.json')
const templateFileOf = (dir: string): string => join(dir, 'template.md')
const deckFileOf = (dir: string): string => join(dir, 'deck.json')

export function newDeliverableTemplateId(): string {
  return 'dtpl-' + Date.now().toString(36) + '-' + randomBytes(3).toString('hex')
}

export function isSafeTemplateId(id: string): boolean {
  const s = String(id ?? '').trim()
  return s !== '' && !s.startsWith('.') && !s.startsWith('_') && !s.includes('/') && !s.includes('\\') && !s.includes('..')
}

const isSafeAssetName = (name: string): boolean => (
  name !== '' && basename(name) === name && !name.startsWith('.') && !name.includes('..')
)

function readJson<T>(file: string): T | null {
  try {
    return JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) as T
  } catch {
    return null
  }
}

function normalizeTemplateText(md: string): string {
  const text = String(md ?? '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  return text.replace(/\s+$/, '') + '\n'
}

function listAssetsInDir(dir: string): string[] {
  const assetsDir = join(dir, 'assets')
  if (!existsSync(assetsDir)) return []
  try {
    return readdirSync(assetsDir)
      .filter((f) => isSafeAssetName(f) && statSync(join(assetsDir, f)).isFile())
      .sort((a, b) => a.localeCompare(b))
  } catch {
    return []
  }
}

function metaOfDir(dir: string): DeliverableTemplateMeta | null {
  const raw = readJson<Record<string, unknown>>(metaFileOf(dir))
  if (raw == null) return null
  const id = typeof raw.id === 'string' ? raw.id.trim() : ''
  const name = typeof raw.name === 'string' ? raw.name.trim() : ''
  if (!isSafeTemplateId(id) || name === '') return null
  const kind: DeliverableKind = raw.kind === 'ppt' || (raw.kind == null && existsSync(deckFileOf(dir)) && !existsSync(templateFileOf(dir)))
    ? 'ppt'
    : 'doc'
  const description = typeof raw.description === 'string' && raw.description.trim() !== '' ? raw.description.trim() : undefined
  const formatId = typeof raw.formatId === 'string' && raw.formatId.trim() !== '' ? raw.formatId.trim() : undefined
  const themeId = kind === 'ppt' && isPptThemeId(raw.themeId) ? raw.themeId : undefined
  const aspect = kind === 'ppt' && isPptAspectRatio(raw.aspect) ? raw.aspect : undefined
  const slideCount = kind === 'ppt' && typeof raw.slideCount === 'number' && Number.isFinite(raw.slideCount) && raw.slideCount >= 0
    ? Math.floor(raw.slideCount)
    : undefined
  return {
    id,
    name,
    kind,
    ...(description != null ? { description } : {}),
    ...(formatId != null ? { formatId } : {}),
    ...(themeId != null ? { themeId } : {}),
    ...(aspect != null ? { aspect } : {}),
    ...(slideCount != null ? { slideCount } : {}),
    mode: 'template',
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : '',
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : '',
  }
}

function normalizeGlobalPptDeckAssets(deck: PptDeck): PptDeck {
  return {
    ...deck,
    slides: deck.slides.map((s) => {
      if (s.image?.rel == null) return s
      const rel = s.image.rel.trim().replace(/\\/g, '/')
      const m = /^assets\/([^/]+)$/.exec(rel)
      if (m != null && isSafeAssetName(m[1])) {
        return { ...s, image: { ...s.image, rel: 'assets/' + m[1] } }
      }
      return s
    }),
  }
}

/** 列出全局配套材料模板库（零硬编码种子，空库返回 `[]`） */
export function listDeliverableTemplates(dataRoot: string): DeliverableTemplateMeta[] {
  if (String(dataRoot ?? '').trim() === '') return []
  const root = deliverablesRoot(dataRoot)
  if (!existsSync(root)) return []
  let names: string[] = []
  try {
    names = readdirSync(root).filter((n) => !n.startsWith('_') && !n.startsWith('.'))
  } catch {
    return []
  }
  const out: DeliverableTemplateMeta[] = []
  for (const n of names) {
    const dir = join(root, n)
    try {
      if (!statSync(dir).isDirectory()) continue
    } catch {
      continue
    }
    const meta = metaOfDir(dir)
    if (meta != null) out.push(meta)
  }
  return out.sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN'))
}

/** 按 id 或名称读取全局配套材料模板（doc 含正文、ppt 含 deck 与附件列表）；不存在返回 null */
export function readDeliverableTemplate(dataRoot: string, idOrName: string): DeliverableTemplateEntry | null {
  if (String(dataRoot ?? '').trim() === '') return null
  const want = String(idOrName ?? '').trim()
  if (want === '') return null
  const all = listDeliverableTemplates(dataRoot)
  const hit = all.find((t) => t.id === want) ?? all.find((t) => t.name === want)
  if (hit == null) return null
  const dir = tplDirOf(dataRoot, hit.id)
  const kind: DeliverableKind = hit.kind === 'ppt' ? 'ppt' : 'doc'
  if (kind === 'ppt') {
    const rawDeck = readJson<unknown>(deckFileOf(dir))
    const deck = rawDeck != null
      ? normalizePptDeck(rawDeck, hit.name)
      : createDefaultPptDeck(hit.name, { themeId: hit.themeId, aspect: hit.aspect })
    return {
      ...hit,
      kind: 'ppt',
      themeId: deck.themeId,
      aspect: deck.aspect,
      slideCount: deck.slides.length,
      dir,
      template: '',
      deck,
      assets: listAssetsInDir(dir),
    }
  }
  let template = ''
  try {
    template = readFileSync(templateFileOf(dir), 'utf8')
  } catch {
    template = ''
  }
  return {
    ...hit,
    kind: 'doc',
    dir,
    template,
    assets: listAssetsInDir(dir),
  }
}

/** 创建全局配套材料模板（支持 `doc` 与 `ppt` 双形态） */
export function createDeliverableTemplate(
  dataRoot: string,
  input: CreateDeliverableTemplateInput,
): DeliverableTemplateEntry {
  const name = String(input.name ?? '').trim()
  if (name === '') throw new DeliverableLibError(400, '需要模板名称')
  if (name.length > 80) throw new DeliverableLibError(400, '模板名称最长 80 个字')
  if (listDeliverableTemplates(dataRoot).some((t) => t.name === name)) {
    throw new DeliverableLibError(409, '已经有同名配套材料模板：' + name)
  }
  const id = input.id != null && input.id.trim() !== '' ? input.id.trim() : newDeliverableTemplateId()
  if (!isSafeTemplateId(id)) throw new DeliverableLibError(400, '模板 id 非法：' + id)
  const dir = tplDirOf(dataRoot, id)
  if (existsSync(dir)) throw new DeliverableLibError(409, '模板 id 已存在：' + id)

  const kind: DeliverableKind = input.kind === 'ppt' ? 'ppt' : 'doc'
  const description = typeof input.description === 'string' && input.description.trim() !== '' ? input.description.trim() : undefined
  const formatId = kind === 'doc' && typeof input.formatId === 'string' && input.formatId.trim() !== ''
    ? input.formatId.trim()
    : undefined
  const now = new Date().toISOString()

  let pptDeck: PptDeck | undefined
  if (kind === 'ppt') {
    const requestedAspect = isPptAspectRatio(input.aspect) ? input.aspect : undefined
    const rawDeck = input.deck != null
      ? normalizePptDeck({
        ...input.deck,
        ...(requestedAspect != null ? { aspect: requestedAspect } : {}),
        title: (input.deck.title || '').trim() || name,
      }, name)
      : createDefaultPptDeck(name, {
        themeId: isPptThemeId(input.themeId) ? input.themeId : 'gov-blue',
        aspect: requestedAspect ?? '16:9',
      })
    pptDeck = normalizeGlobalPptDeckAssets({ ...rawDeck, updatedAt: now })
    const check = validatePptDeck(pptDeck)
    if (!check.ok) {
      throw new DeliverableLibError(400, 'PPT 模板结构校验未通过：' + check.errors.join('；'))
    }
  }

  mkdirSync(join(dir, 'assets'), { recursive: true })
  if (input.seedAssetsDir != null && input.seedAssetsDir !== '' && existsSync(input.seedAssetsDir)) {
    for (const f of readdirSync(input.seedAssetsDir)) {
      if (!isSafeAssetName(f)) continue
      const src = join(input.seedAssetsDir, f)
      try {
        if (statSync(src).isFile()) copyFileSync(src, join(dir, 'assets', f))
      } catch { /* skip broken file */ }
    }
  }
  if (Array.isArray(input.assetFiles)) {
    for (const item of input.assetFiles) {
      const f = String(item.name ?? '').trim()
      if (!isSafeAssetName(f) || !item.srcPath || !existsSync(item.srcPath)) continue
      try {
        if (statSync(item.srcPath).isFile()) copyFileSync(item.srcPath, join(dir, 'assets', f))
      } catch { /* skip broken file */ }
    }
  }

  if (kind === 'ppt' && pptDeck != null) {
    writeFileSyncRetry(deckFileOf(dir), JSON.stringify(pptDeck, null, 2), 'utf8')
    writeFileSyncRetry(metaFileOf(dir), JSON.stringify({
      schema: DELIVERABLE_TEMPLATE_SCHEMA,
      id,
      name,
      kind: 'ppt',
      ...(description != null ? { description } : {}),
      themeId: pptDeck.themeId,
      aspect: pptDeck.aspect,
      slideCount: pptDeck.slides.length,
      mode: 'template',
      createdAt: now,
      updatedAt: now,
    }, null, 2), 'utf8')
  } else {
    const template = normalizeTemplateText(input.template ?? '')
    writeFileSyncRetry(templateFileOf(dir), template, 'utf8')
    writeFileSyncRetry(metaFileOf(dir), JSON.stringify({
      schema: DELIVERABLE_TEMPLATE_SCHEMA,
      id,
      name,
      kind: 'doc',
      ...(description != null ? { description } : {}),
      ...(formatId != null ? { formatId } : {}),
      mode: 'template',
      createdAt: now,
      updatedAt: now,
    }, null, 2), 'utf8')
  }

  const entry = readDeliverableTemplate(dataRoot, id)
  if (entry == null) throw new DeliverableLibError(500, '模板写入后无法读回：' + id)
  return entry
}

/** 更新全局配套材料模板（支持 doc 名称/说明/版式/正文 与 ppt 名称/说明/deck 同步更新 themeId 与 slideCount） */
export function updateDeliverableTemplate(
  dataRoot: string,
  id: string,
  patch: UpdateDeliverableTemplatePatch,
): DeliverableTemplateEntry {
  const entry = readDeliverableTemplate(dataRoot, id)
  if (entry == null) throw new DeliverableLibError(404, '配套材料模板不存在：' + id)
  const name = patch.name == null ? entry.name : patch.name.trim()
  if (name === '') throw new DeliverableLibError(400, '模板名称不能为空')
  if (name.length > 80) throw new DeliverableLibError(400, '模板名称最长 80 个字')
  if (name !== entry.name && listDeliverableTemplates(dataRoot).some((t) => t.name === name)) {
    throw new DeliverableLibError(409, '已经有同名配套材料模板：' + name)
  }

  const kind: DeliverableKind = entry.kind === 'ppt' ? 'ppt' : 'doc'
  const now = new Date().toISOString()
  const raw = readJson<Record<string, unknown>>(metaFileOf(entry.dir)) ?? {}
  const nextMeta: Record<string, unknown> = {
    ...raw,
    schema: DELIVERABLE_TEMPLATE_SCHEMA,
    id: entry.id,
    name,
    kind,
    mode: 'template',
    createdAt: entry.createdAt || now,
    updatedAt: now,
  }

  if (kind === 'ppt') {
    let nextDeck = entry.deck ?? createDefaultPptDeck(name, { themeId: entry.themeId, aspect: entry.aspect })
    if (patch.deck != null) {
      nextDeck = normalizeGlobalPptDeckAssets(normalizePptDeck({ ...patch.deck, updatedAt: now }, name))
      const check = validatePptDeck(nextDeck)
      if (!check.ok) {
        throw new DeliverableLibError(400, 'PPT 模板结构校验未通过：' + check.errors.join('；'))
      }
      writeFileSyncRetry(deckFileOf(entry.dir), JSON.stringify(nextDeck, null, 2), 'utf8')
    }
    nextMeta.themeId = nextDeck.themeId
    nextMeta.aspect = nextDeck.aspect
    nextMeta.slideCount = nextDeck.slides.length
  } else if (patch.template != null) {
    writeFileSyncRetry(templateFileOf(entry.dir), normalizeTemplateText(patch.template), 'utf8')
  }

  if (patch.description !== undefined) {
    const desc = patch.description.trim()
    if (desc === '') delete nextMeta.description
    else nextMeta.description = desc
  }
  if (kind === 'doc' && patch.formatId !== undefined) {
    const fid = patch.formatId == null ? '' : patch.formatId.trim()
    if (fid === '') delete nextMeta.formatId
    else nextMeta.formatId = fid
  }
  writeFileSyncRetry(metaFileOf(entry.dir), JSON.stringify(nextMeta, null, 2), 'utf8')
  const updated = readDeliverableTemplate(dataRoot, entry.id)
  if (updated == null) throw new DeliverableLibError(500, '模板更新后无法读回：' + entry.id)
  return updated
}

/** 删除全局配套材料模板（不影响已实例化到项目的副本） */
export function deleteDeliverableTemplate(dataRoot: string, id: string): boolean {
  const entry = readDeliverableTemplate(dataRoot, id)
  if (entry == null) return false
  rmSync(entry.dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 80 })
  return true
}

/* ---------------- 项目配套材料 ↔ 全局模板 双向转换 ---------------- */

const AI_SLOT_INLINE_RE = /\{\{\s*ai\s*:\s*((?:\\.|[^}])+?)\s*\}\}/g
const AI_COMMENT_BLOCK_RE = /(<!--\s*ai-slot\b[^>]*-->)[\s\S]*?(<!--\s*\/ai-slot\s*-->)/gi
const AI_COMMENT_DEPS_ATTR_RE = /\s+deps\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi

function splitUnescapedPipe(input: string): string[] {
  const out: string[] = []
  let buf = ''
  for (let i = 0; i < input.length; i += 1) {
    if (input[i] === '\\' && i + 1 < input.length && (input[i + 1] === '|' || input[i + 1] === '}')) {
      buf += input[i] + input[i + 1]
      i += 1
      continue
    }
    if (input[i] === '|') {
      out.push(buf)
      buf = ''
      continue
    }
    buf += input[i]
  }
  out.push(buf)
  return out
}

/**
 * 剥离模板中的项目专属实例数据：
 *  - 清空 `<!-- ai-slot ... -->...<!-- /ai-slot -->` 中已生成的项目正文，并移除 `deps=...` 属性；
 *  - 剥离 `{{ai: 块名 | 写作指引 | deps=...}}` 中的项目 `deps=...` 段，仅保留块名与写作提示词。
 */
export function stripProjectInstanceData(template: string): string {
  let text = String(template ?? '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  text = text.replace(AI_COMMENT_BLOCK_RE, (_m, openTag: string, closeTag: string) => {
    const cleanOpen = openTag.replace(AI_COMMENT_DEPS_ATTR_RE, '')
    return `${cleanOpen}\n${closeTag}`
  })
  text = text.replace(AI_SLOT_INLINE_RE, (full, body: string) => {
    const parts = splitUnescapedPipe(body)
    const kept = parts.filter((seg, idx) => idx === 0 || !/^deps\s*=/i.test(seg.trim()))
    if (kept.length === parts.length) return full
    return `{{ai: ${kept.map((s) => s.trim()).filter((s) => s !== '').join(' | ')}}}`
  })
  return text
}

const MD_IMG_RE = /(!\[[^\]]*\]\()([^)\r\n]+)(\))/g
const COVER_IMG_LINE_RE = /^([【〖](?:封面图片|封面背景|背景图片|封面水印|封面页眉图片|页眉图片|封面页脚图片|页脚图片)(?:[|｜][^【】〖〗]*)?[】〗]\s*)(.+)$/gm

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function allocateUniqueTemplateName(dataRoot: string, baseName: string): string {
  const existing = new Set(listDeliverableTemplates(dataRoot).map((t) => t.name))
  if (!existing.has(baseName)) return baseName
  for (let i = 2; i <= 99; i += 1) {
    const candidate = `${baseName}（${i}）`
    if (!existing.has(candidate)) return candidate
  }
  return `${baseName}（${Date.now().toString(36)}）`
}

export interface SaveProjectDeliverableAsTemplateInput {
  dataRoot: string
  project: string
  unit: Unit
  name?: string
  description?: string
  template?: string
  deck?: PptDeck
  formatId?: string
  /** 同名时是否自动追加序号（默认 false：抛出 409） */
  autoRename?: boolean
}

function resolveSafeProjectAssetFile(project: string, rawRel: string): string | null {
  const clean = rawRel.trim().replace(/\\/g, '/').replace(/^\/+/, '')
  if (clean === '' || /^[A-Za-z]:/.test(clean)) return null
  const root = resolve(project)
  const abs = resolve(root, clean)
  const rel = relative(root, abs)
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) return null
  try {
    if (!existsSync(abs) || !statSync(abs).isFile()) return null
    return abs
  } catch {
    return null
  }
}

/**
 * 项目配套材料 → 全局模板（统一支持 `doc` 与 `ppt`）：
 *  - `doc`：复制 `_源/配套材料/assets/<unitId>/` 中引用的图片并归一化为 `assets/<file>`，剥离 AI 已生成正文与 `deps`；
 *  - `ppt`：读取项目 `deck.json`，复制各页引用的本地图片至 `<tplDir>/assets/` 并归一化 `slide.image.rel` 为 `assets/<file>`，剥离项目专属 `sourceUnitIds` 与 `sourceSha`。
 */
export function saveProjectDeliverableAsTemplate(
  input: SaveProjectDeliverableAsTemplateInput,
): { entry: DeliverableTemplateEntry; copiedAssets: string[] } {
  const { dataRoot, project, unit } = input
  const state = readDeliverableState(project, unit.id)
  const rawName = (input.name ?? unit.title ?? '').trim()
  if (rawName === '') throw new DeliverableLibError(400, '需要模板名称')
  const finalName = input.autoRename === true ? allocateUniqueTemplateName(dataRoot, rawName) : rawName

  const kind = deliverableKindOf(project, unit, state)
  if (kind === 'ppt') {
    const srcDeck = input.deck != null
      ? normalizePptDeck(input.deck, finalName)
      : readPptDeck(project, unit.id, rawName)
    const assetFiles: Array<{ name: string; srcPath: string }> = []
    const srcPathToAssetName = new Map<string, string>()
    const usedNames = new Set<string>()

    const allocateAssetFile = (srcAbs: string): string => {
      const cached = srcPathToAssetName.get(srcAbs)
      if (cached != null) return cached
      const ext = extname(srcAbs).toLowerCase()
      const rawBase = basename(srcAbs, extname(srcAbs))
      const stem = safeNamePart(rawBase) || 'img'
      let fileName = stem + ext
      let suffix = 2
      while (usedNames.has(fileName) || !isSafeAssetName(fileName)) {
        fileName = `${stem}-${suffix}${ext}`
        suffix += 1
      }
      usedNames.add(fileName)
      srcPathToAssetName.set(srcAbs, fileName)
      assetFiles.push({ name: fileName, srcPath: srcAbs })
      return fileName
    }

    const cleanedSlides: PptSlide[] = srcDeck.slides.map((s) => {
      const next: PptSlide = { ...s }
      // 剥离项目专属章节绑定与源指纹
      if (next.kind === 'content') {
        next.sourceUnitIds = []
      } else {
        delete next.sourceUnitIds
      }
      delete next.sourceSha
      if (next.image?.rel != null && next.image.rel.trim() !== '') {
        const srcAbs = resolveSafeProjectAssetFile(project, next.image.rel)
        if (srcAbs != null) {
          const assetFile = allocateAssetFile(srcAbs)
          next.image = { ...next.image, rel: 'assets/' + assetFile }
        }
      }
      return next
    })

    const entry = createDeliverableTemplate(dataRoot, {
      kind: 'ppt',
      name: finalName,
      description: input.description,
      deck: {
        ...srcDeck,
        title: finalName,
        slides: cleanedSlides,
      },
      assetFiles,
    })
    return { entry, copiedAssets: [...usedNames] }
  }

  const rawTemplate = input.template ?? state.template ?? unit.deliverableTemplate ?? ''
  const formatId = input.formatId !== undefined
    ? input.formatId.trim()
    : (state.formatId ?? unit.formatId ?? '').trim()

  const assetsPrefix = deliverableAssetsRelPrefix(unit.id)
  const assetsDir = resolve(deliverableAssetsDir(project, unit.id))
  const prefixRe = new RegExp('^' + escapeRegExp(assetsPrefix) + '/([^/]+)$')
  const assetFiles: Array<{ name: string; srcPath: string }> = []
  const seenAssets = new Set<string>()

  const collectAndNormalizePath = (rawPath: string): string => {
    const norm = rawPath.trim().replace(/\\/g, '/')
    let fileName = ''
    const mPref = prefixRe.exec(norm)
    if (mPref != null) {
      fileName = mPref[1]
    } else if (/^assets\/([^/]+)$/.test(norm)) {
      fileName = norm.slice('assets/'.length)
    }
    if (fileName === '' || !isSafeAssetName(fileName)) return rawPath
    const src = join(assetsDir, fileName)
    if (existsSync(src) && statSync(src).isFile()) {
      if (!seenAssets.has(fileName)) {
        seenAssets.add(fileName)
        assetFiles.push({ name: fileName, srcPath: src })
      }
      return 'assets/' + fileName
    }
    return rawPath
  }

  let normalized = stripProjectInstanceData(rawTemplate)
  normalized = normalized.replace(COVER_IMG_LINE_RE, (_m, head: string, pathPart: string) => (
    head + collectAndNormalizePath(pathPart)
  ))
  normalized = normalized.replace(MD_IMG_RE, (_m, pre: string, pathPart: string, post: string) => (
    pre + collectAndNormalizePath(pathPart) + post
  ))

  const entry = createDeliverableTemplate(dataRoot, {
    kind: 'doc',
    name: finalName,
    description: input.description,
    formatId: formatId || undefined,
    template: normalized,
    assetFiles,
  })
  return { entry, copiedAssets: [...seenAssets] }
}

export interface InstantiateTemplateToProjectInput {
  dataRoot: string
  project: string
  board: Board
  templateId: string
  unitId: string
  parentId: string
  title?: string
  deps?: string[]
}

/**
 * 全局模板 → 实例化到项目（统一支持 `doc` 与 `ppt`）：
 *  - `doc`：复制模板 `assets/` 至 `_源/配套材料/assets/<unitId>/` 并重写 `template.md` 图片路径，创建节点与初始状态（保留 `formatId`）；
 *  - `ppt`：创建 `deliverableKind: 'ppt'` 节点，复制模板 `assets/` 至 `_源/配套材料/<unitId>/assets/` 并重写 `slide.image.rel`，写入初始 `deck.json`。
 */
export function instantiateTemplateToProject(
  input: InstantiateTemplateToProjectInput,
): { unit: Unit; kind: DeliverableKind; template: string; deck?: PptDeck; copiedAssets: string[]; templateMeta: DeliverableTemplateMeta } {
  const { dataRoot, project, board, templateId, unitId, parentId } = input
  const tpl = readDeliverableTemplate(dataRoot, templateId)
  if (tpl == null) throw new DeliverableLibError(404, '找不到全局配套材料模板：' + templateId)

  const title = (input.title ?? '').trim() || tpl.name
  const kind: DeliverableKind = tpl.kind === 'ppt' ? 'ppt' : 'doc'
  const templateMeta: DeliverableTemplateMeta = {
    id: tpl.id,
    name: tpl.name,
    kind,
    ...(tpl.description != null ? { description: tpl.description } : {}),
    ...(tpl.formatId != null ? { formatId: tpl.formatId } : {}),
    ...(tpl.themeId != null ? { themeId: tpl.themeId } : {}),
    ...(tpl.slideCount != null ? { slideCount: tpl.slideCount } : {}),
    mode: 'template',
    createdAt: tpl.createdAt,
    updatedAt: tpl.updatedAt,
  }

  if (kind === 'ppt') {
    const safeId = safeNamePart(unitId)
    const dstAssetsDir = join(pptDeckDir(project, unitId), 'assets')
    const relPrefix = `${DELIVERABLE_SRC_REL}/${safeId}/assets`
    const copiedAssets: string[] = []

    if (tpl.assets.length > 0) {
      mkdirSync(dstAssetsDir, { recursive: true })
      for (const file of tpl.assets) {
        if (!isSafeAssetName(file)) continue
        const src = join(tpl.dir, 'assets', file)
        if (!existsSync(src)) continue
        try {
          copyFileSync(src, join(dstAssetsDir, file))
          copiedAssets.push(file)
        } catch { /* skip broken asset */ }
      }
    }

    const baseDeck = tpl.deck ?? createDefaultPptDeck(title, { themeId: tpl.themeId })
    const rewrittenSlides: PptSlide[] = baseDeck.slides.map((s) => {
      const next: PptSlide = { ...s }
      if (next.image?.rel != null) {
        const norm = next.image.rel.trim().replace(/\\/g, '/')
        const m = /^assets\/([^/]+)$/.exec(norm)
        if (m != null && isSafeAssetName(m[1])) {
          next.image = { ...next.image, rel: `${relPrefix}/${m[1]}` }
        }
      }
      if (next.kind === 'content' && Array.isArray(input.deps) && input.deps.length > 0 && (!next.sourceUnitIds || next.sourceUnitIds.length === 0)) {
        next.sourceUnitIds = [...input.deps]
      }
      return next
    })

    const output = `${DELIVERABLE_SRC_REL}/${safeId}/deck.json`
    const r = addUnit(board, {
      id: unitId,
      type: 'task',
      parent: parentId,
      title,
      deps: input.deps ?? [],
      output,
      mode: 'generated',
    })
    if (r.changed.length === 0) {
      throw new DeliverableLibError(400, r.skipped[0]?.reason ?? '从 PPT 模板创建配套材料节点失败')
    }
    const unit = board.nodes.find((n) => n.id === unitId)
    if (unit == null) throw new DeliverableLibError(500, '新建节点后未找到节点：' + unitId)

    unit.doc = false
    unit.deliverable = true
    unit.deliverableKind = 'ppt'
    unit.deliverableMode = 'template'

    writeDeliverableState(project, unitId, {
      kind: 'ppt',
      mode: 'template',
    })
    const deck = writePptDeck(project, unitId, {
      ...baseDeck,
      title,
      slides: rewrittenSlides,
    })

    return { unit, kind: 'ppt', template: '', deck, copiedAssets, templateMeta }
  }

  const prefix = deliverableAssetsRelPrefix(unitId)
  const dstAssetsDir = deliverableAssetsDir(project, unitId)
  const copiedAssets: string[] = []

  if (tpl.assets.length > 0) {
    mkdirSync(dstAssetsDir, { recursive: true })
    for (const file of tpl.assets) {
      if (!isSafeAssetName(file)) continue
      const src = join(tpl.dir, 'assets', file)
      if (!existsSync(src)) continue
      try {
        copyFileSync(src, join(dstAssetsDir, file))
        copiedAssets.push(file)
      } catch { /* skip broken asset */ }
    }
  }

  let rewritten = rewriteImportedAssetPaths(tpl.template, unitId)
  rewritten = rewritten.replace(MD_IMG_RE, (_m, pre: string, pathPart: string, post: string) => {
    const norm = pathPart.trim().replace(/\\/g, '/')
    if (/^assets\/([^/]+)$/.test(norm)) {
      const f = norm.slice('assets/'.length)
      if (isSafeAssetName(f)) return `${pre}${prefix}/${f}${post}`
    }
    return `${pre}${pathPart}${post}`
  })

  const output = DELIVERABLE_SRC_REL + '/' + safeNamePart(title) + '_' + unitId + '.md'
  const r = addUnit(board, {
    id: unitId,
    type: 'task',
    parent: parentId,
    title,
    deps: input.deps ?? [],
    output,
    mode: 'generated',
  })
  if (r.changed.length === 0) {
    throw new DeliverableLibError(400, r.skipped[0]?.reason ?? '从模板创建配套材料节点失败')
  }
  const unit = board.nodes.find((n) => n.id === unitId)
  if (unit == null) throw new DeliverableLibError(500, '新建节点后未找到节点：' + unitId)

  unit.doc = false
  unit.deliverable = true
  unit.deliverableKind = 'doc'
  unit.deliverableMode = 'template'
  if (tpl.formatId != null && tpl.formatId !== '') unit.formatId = tpl.formatId
  unit.deliverableTemplate = rewritten

  writeDeliverableState(project, unitId, {
    kind: 'doc',
    mode: 'template',
    ...(tpl.formatId != null && tpl.formatId !== '' ? { formatId: tpl.formatId } : {}),
    template: rewritten,
  })

  return { unit, kind: 'doc', template: rewritten, copiedAssets, templateMeta }
}
