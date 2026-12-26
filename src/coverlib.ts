/**
 * 封面库与项目封面（v0.61.0：封面库迁至 `<dataRoot>/covers/`）。
 *
 * 两层：
 *  - **封面库**（全局，跨项目，位于 `<dataRoot>/covers/<id>/`）：
 *      cover.json   { id, name, sourceName, createdAt, updatedAt }
 *      cover.md     封面 Markdown（标记见 covermd.ts）
 *      assets/      从 Word 里导出的图片
 *      source.docx  导入原件（留底，方便重新导）
 *  - **项目封面**（每个项目一份）：`<项目>/_源/封面.md` + `_源/封面/<图片>`；
 *    选中某个库封面并保存时，把库 MD 拷一份到这里（图片也拷进项目），
 *    之后「编辑封面」改的是**这个项目**的副本，库模板不动。
 *
 * 合稿取封面的顺序（见 `resolveCoverForDoc`）：
 *  项目 `_源/封面.md` → `_源/封面.json` 指的库封面 → 场景 doc.json 的封面行。
 */
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { basename, extname, isAbsolute, join, relative, resolve } from 'node:path'

import { outputAbs } from './artifact.js'
import { writeFileSyncRetry } from './fsretry.js'
import { COVER_REL, DEFAULT_COVER_SEED } from './covers.js'
import { collectProjectFormCatalog, expandFormTablesInCoverLines } from './cover.js'
import { parseCoverMd, renderCoverLines, type CoverMdLine } from './covermd.js'
import { archiveProjectCoverVersion, ensureInitialCoverVersion, type CoverVersionOutcome } from './coverversions.js'

/** 项目封面 MD（相对项目根） */
export const COVER_MD_REL = '_源/封面.md'
/** 项目封面图片目录（相对项目根） */
export const COVER_ASSET_REL = '_源/封面'
/** 封面库目录名（相对 dataRoot） */
const COVER_LIB_DIR = 'covers'
const COVER_SCHEMA = 'dsh-cover-library/1'

export class CoverLibError extends Error {
  constructor(public status: number, message: string) {
    super(message)
    this.name = 'CoverLibError'
  }
}

export interface CoverMeta {
  id: string
  name: string
  createdAt: string
  updatedAt: string
  /** 导入来源（文件名）；手写/内置时为空 */
  sourceName?: string
  /** 行数（给人看的粗估） */
  lineCount: number
}

export interface CoverEntry extends CoverMeta {
  dir: string
  md: string
}

export interface CoverJson {
  type?: string
  name?: string
}

export const coversRoot = (dataRoot: string): string => join(dataRoot, COVER_LIB_DIR)

const metaFile = (dir: string): string => join(dir, 'cover.json')
const mdFile = (dir: string): string => join(dir, 'cover.md')

const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e))

function readJson<T>(file: string): T | null {
  try { return JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) as T } catch { return null }
}

function lineCountOf(md: string): number {
  return parseCoverMd(md).lines.length
}

function metaOf(dir: string): CoverMeta | null {
  const raw = readJson<{ schema?: string; id?: unknown; name?: unknown; sourceName?: unknown; createdAt?: unknown; updatedAt?: unknown }>(metaFile(dir))
  if (raw == null) return null
  const id = typeof raw.id === 'string' ? raw.id.trim() : ''
  const name = typeof raw.name === 'string' ? raw.name.trim() : ''
  if (id === '' || name === '') return null
  let md = ''
  try { md = readFileSync(mdFile(dir), 'utf8') } catch { md = '' }
  return {
    id,
    name,
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : '',
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : '',
    ...(typeof raw.sourceName === 'string' && raw.sourceName !== '' ? { sourceName: raw.sourceName } : {}),
    lineCount: lineCountOf(md),
  }
}

const seedDoneFile = (root: string): string => join(root, '_seeded')
/** 正在播种的 dataRoot（`createCover` 会回头调 ensure，这里防递归） */
const seeding = new Set<string>()

/**
 * 首次使用时建库并放 1 份极简通用空白占位封面 MD 种子（零真实单位/地址）。
 * 用 `_seeded` 标记：用户删掉后不再长回来。
 */
export function ensureCoverLibrary(dataRoot: string): void {
  if (String(dataRoot ?? '').trim() === '') return
  const root = coversRoot(dataRoot)
  if (existsSync(seedDoneFile(root))) return
  if (seeding.has(root)) return
  seeding.add(root)
  try {
    mkdirSync(root, { recursive: true })
    if (!existsSync(seedDoneFile(root))) {
      try {
        createCover(dataRoot, {
          id: DEFAULT_COVER_SEED.id,
          name: DEFAULT_COVER_SEED.name,
          md: DEFAULT_COVER_SEED.md,
          sourceName: '内置通用种子',
        })
      } catch { /* 播种失败不阻断：库空着也能导入 */ }
      writeFileSyncRetry(seedDoneFile(root), '1', 'utf8')
    }
  } finally {
    seeding.delete(root)
  }
}

/** 库里的封面（按名称排序） */
export function listCovers(dataRoot: string): CoverMeta[] {
  if (String(dataRoot ?? '').trim() === '') return []
  ensureCoverLibrary(dataRoot)
  const root = coversRoot(dataRoot)
  let names: string[] = []
  try { names = readdirSync(root).filter((n) => !n.startsWith('_')) } catch { return [] }
  const out: CoverMeta[] = []
  for (const n of names) {
    const dir = join(root, n)
    try { if (!statSync(dir).isDirectory()) continue } catch { continue }
    const meta = metaOf(dir)
    if (meta != null) out.push(meta)
  }
  return out.sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN'))
}

/** 按 id 或名称找库封面（带 MD）；找不到返回 null */
export function readCover(dataRoot: string, idOrName: string): CoverEntry | null {
  if (String(dataRoot ?? '').trim() === '') return null
  ensureCoverLibrary(dataRoot)
  const want = String(idOrName ?? '').trim()
  if (want === '') return null
  const all = listCovers(dataRoot)
  const hit = all.find((c) => c.id === want) ?? all.find((c) => c.name === want)
  if (hit == null) return null
  const dir = join(coversRoot(dataRoot), hit.id)
  let md = ''
  try { md = readFileSync(mdFile(dir), 'utf8') } catch { md = '' }
  return { ...hit, dir, md }
}

export interface CreateCoverInput {
  name: string
  md: string
  /** 导入原件文件名（只作留底说明） */
  sourceName?: string
  /** 固定 id（内置播种/导入时预生成的目录用；不传就生成） */
  id?: string
  /** 先把这里的文件拷进 `<封面>/assets/`（导入时图片先落临时目录） */
  seedAssetsDir?: string
}

/** 生成一个库封面 id（导入时先建临时目录用） */
export function newCoverId(): string {
  return 'c-' + Date.now().toString(36) + '-' + randomBytes(3).toString('hex')
}

function normalizeMd(md: string): string {
  const text = String(md ?? '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  return text.replace(/\s+$/, '') + '\n'
}

/** 新建一个库封面。名称重复 → 409（不让两个同名封面在界面上分不清） */
export function createCover(dataRoot: string, input: CreateCoverInput): CoverMeta {
  ensureCoverLibrary(dataRoot)
  const name = String(input.name ?? '').trim()
  if (name === '') throw new CoverLibError(400, '需要封面名称')
  if (name.length > 60) throw new CoverLibError(400, '封面名称最长 60 个字')
  if (listCovers(dataRoot).some((c) => c.name === name)) throw new CoverLibError(409, '已经有同名封面：' + name)
  const md = normalizeMd(input.md)
  if (parseCoverMd(md).lines.length === 0) throw new CoverLibError(400, '封面 MD 解析不出任何块（只有空行/注释不算）')
  const id = input.id != null && input.id !== ''
    ? input.id
    : newCoverId()
  const dir = join(coversRoot(dataRoot), id)
  if (existsSync(dir)) throw new CoverLibError(409, '封面 id 已存在：' + id)
  const now = new Date().toISOString()
  mkdirSync(join(dir, 'assets'), { recursive: true })
  if (input.seedAssetsDir != null && input.seedAssetsDir !== '' && existsSync(input.seedAssetsDir)) {
    for (const f of readdirSync(input.seedAssetsDir)) {
      if (f.startsWith('.') || !assetNameSafe(f)) continue
      try { copyFileSync(join(input.seedAssetsDir, f), join(dir, 'assets', f)) } catch { /* 单张失败不阻断封面 */ }
    }
  }
  writeFileSyncRetry(mdFile(dir), md, 'utf8')
  writeFileSyncRetry(metaFile(dir), JSON.stringify({
    schema: COVER_SCHEMA,
    id,
    name,
    createdAt: now,
    updatedAt: now,
    ...(input.sourceName != null && input.sourceName !== '' ? { sourceName: input.sourceName } : {}),
  }, null, 2), 'utf8')
  const meta = metaOf(dir)
  if (meta == null) throw new CoverLibError(500, '封面登记写入后读不回来：' + id)
  return meta
}

/** 改库封面（改名 / 改 MD） */
export function updateCover(dataRoot: string, id: string, patch: { name?: string; md?: string }): CoverMeta {
  const entry = readCover(dataRoot, id)
  if (entry == null) throw new CoverLibError(404, '封面不存在：' + id)
  const name = patch.name == null ? entry.name : patch.name.trim()
  if (name === '') throw new CoverLibError(400, '封面名称不能为空')
  if (name.length > 60) throw new CoverLibError(400, '封面名称最长 60 个字')
  if (name !== entry.name && listCovers(dataRoot).some((c) => c.name === name)) {
    throw new CoverLibError(409, '已经有同名封面：' + name)
  }
  if (patch.md != null) {
    const md = normalizeMd(patch.md)
    if (parseCoverMd(md).lines.length === 0) throw new CoverLibError(400, '封面 MD 解析不出任何块')
    writeFileSyncRetry(mdFile(entry.dir), md, 'utf8')
  }
  const raw = readJson<Record<string, unknown>>(metaFile(entry.dir)) ?? {}
  writeFileSyncRetry(metaFile(entry.dir), JSON.stringify({ ...raw, id: entry.id, name, updatedAt: new Date().toISOString() }, null, 2), 'utf8')
  const meta = metaOf(entry.dir)
  if (meta == null) throw new CoverLibError(500, '封面登记读不回来：' + id)
  return meta
}

/** 删库封面（只删库，项目里已经拷走的副本不受影响） */
export function deleteCover(dataRoot: string, id: string): boolean {
  const entry = readCover(dataRoot, id)
  if (entry == null) return false
  rmSync(entry.dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 80 })
  return true
}

/* ---------------- 项目侧 ---------------- */

export function readCoverJson(project: string): CoverJson | null {
  return readJson<CoverJson>(join(project, ...COVER_REL.split('/')))
}

export function readProjectCoverMd(project: string): string | null {
  try {
    const md = readFileSync(join(project, ...COVER_MD_REL.split('/')), 'utf8')
    return md.trim() === '' ? null : md
  } catch { return null }
}

const assetNameSafe = (name: string): boolean => name !== '' && basename(name) === name && !name.startsWith('.')

const COVER_IMG_LINE_RE = /^([【〖](?:封面图片|封面背景|背景图片|封面水印|封面页眉图片|页眉图片|封面页脚图片|页脚图片)(?:[|｜][^【】〖〗]*)?[】〗]\s*)([^|｜\r\n]+)(.*)$/gm
const MD_IMG_RE = /(!\[[^\]]*\]\()([^)\r\n]+)(\))/g

function extractScopedAssetFile(rawPath: string, prefix: string): string | null {
  const norm = rawPath.trim().replace(/^<|>$/g, '').replace(/\\/g, '/').replace(/^\.\//, '')
  const scope = prefix.replace(/\\/g, '/').replace(/\/+$/, '') + '/'
  if (!norm.startsWith(scope)) return null
  const file = norm.slice(scope.length)
  if (file.includes('/') || !assetNameSafe(file)) return null
  return file
}

function collectReferencedCoverAssets(md: string, prefix: string): Set<string> {
  const referenced = new Set<string>()
  for (const line of parseCoverMd(md).lines) {
    if (line.kind !== 'image' || line.image == null) continue
    const file = extractScopedAssetFile(line.image, prefix)
    if (file != null) referenced.add(file)
  }
  for (const m of md.matchAll(MD_IMG_RE)) {
    const raw = (m[2] ?? '').trim().replace(/\s+["'][^"']*["']\s*$/, '')
    const file = extractScopedAssetFile(raw, prefix)
    if (file != null) referenced.add(file)
  }
  return referenced
}

function pruneUnusedAssetsDir(assetsDir: string, referencedFiles: ReadonlySet<string>): void {
  if (!existsSync(assetsDir)) return
  let entries: string[]
  try { entries = readdirSync(assetsDir) } catch { return }
  const referencedLower = process.platform === 'win32'
    ? new Set(Array.from(referencedFiles, (f) => f.toLowerCase()))
    : null
  for (const name of entries) {
    if (!assetNameSafe(name)) continue
    const kept = referencedLower != null
      ? referencedLower.has(name.toLowerCase())
      : referencedFiles.has(name)
    if (kept) continue
    const full = join(assetsDir, name)
    try {
      const st = statSync(full)
      if (!st.isFile()) continue
      rmSync(full, { force: true })
    } catch { /* 清理失败不阻断保存 */ }
  }
}

function allocateUniqueCoverName(dataRoot: string, baseName: string): string {
  const existing = new Set(listCovers(dataRoot).map((c) => c.name))
  if (!existing.has(baseName)) return baseName
  for (let i = 2; i <= 99; i += 1) {
    const suffix = `（${i}）`
    const head = baseName.length + suffix.length <= 60 ? baseName : baseName.slice(0, Math.max(1, 60 - suffix.length))
    const candidate = head + suffix
    if (!existing.has(candidate)) return candidate
  }
  const suffix = `（${Date.now().toString(36)}）`
  const head = baseName.length + suffix.length <= 60 ? baseName : baseName.slice(0, Math.max(1, 60 - suffix.length))
  return head + suffix
}

export interface SaveCoverFromProjectInput {
  name: string
  md: string
  /** 命中全局封面库现有模板 id 时覆盖更新该模板（保留原 id）；省略或未命中则新建模板 */
  overwriteId?: string
}

export interface SaveCoverFromProjectResult {
  cover: CoverMeta
  covers: CoverMeta[]
  copiedAssets: string[]
  overwritten: boolean
}

/**
 * 将项目内编辑打磨好的封面回传存入全局封面库：
 *  - 校验 name（非空，上限 60 字）与 md（非空，上限 200KB）；
 *  - 若传入 overwriteId 且命中全局封面库现有模板：覆盖更新其 md 与 name（保留原 id）；
 *    否则在 `<assetRoot>/covers/` 创建新模板（自动生成唯一 id，避免同名冲突）；
 *  - 扫描 md 引用的项目封面图片（`_源/封面/`、`_源/封面_assets/`、`_源/assets/` 等），
 *    自动拷贝至目标 `<assetRoot>/covers/<id>/assets/` 并将引用归一化为 `assets/<file>`；
 *  - 完整保留 `{{project.name}}` 等模板变量占位符。
 */
export function saveCoverFromProject(
  projectDir: string,
  assetRoot: string,
  input: SaveCoverFromProjectInput,
): SaveCoverFromProjectResult {
  const rawName = String(input.name ?? '').trim()
  if (rawName === '') throw new CoverLibError(400, '需要封面名称')
  if (rawName.length > 60) throw new CoverLibError(400, '封面名称最长 60 个字')
  const rawMd = String(input.md ?? '')
  if (rawMd.trim() === '') throw new CoverLibError(400, '封面 MD 不能为空')
  if (rawMd.length > 200_000) throw new CoverLibError(413, '封面 MD 太长（上限 200KB）')
  const normalizedInput = normalizeMd(rawMd)
  if (parseCoverMd(normalizedInput).lines.length === 0) {
    throw new CoverLibError(400, '封面 MD 解析不出任何块（只有空行/注释不算）')
  }

  ensureCoverLibrary(assetRoot)
  const wantOverwriteId = String(input.overwriteId ?? '').trim()
  const existing = wantOverwriteId !== ''
    ? (() => {
      const hit = readCover(assetRoot, wantOverwriteId)
      return hit != null && hit.id === wantOverwriteId ? hit : null
    })()
    : null
  if (existing != null && rawName !== existing.name && listCovers(assetRoot).some((c) => c.id !== existing.id && c.name === rawName)) {
    throw new CoverLibError(409, '已经有同名封面：' + rawName)
  }

  const projectRoot = resolve(projectDir)
  const projCoverJson = readCoverJson(projectDir)
  const srcLibKey = String(projCoverJson?.type ?? '').trim() || String(projCoverJson?.name ?? '').trim()
  const srcLibEntry = srcLibKey !== '' ? readCover(assetRoot, srcLibKey) : null

  const isRegularFile = (p: string): boolean => {
    try { return p !== '' && existsSync(p) && statSync(p).isFile() } catch { return false }
  }

  const resolveProjectAsset = (rawPath: string): string | null => {
    const norm = rawPath.trim().replace(/\\/g, '/')
    if (norm === '' || /^https?:\/\//i.test(norm) || norm.startsWith('data:')) return null
    const projAbs = outputAbs(projectRoot, norm)
    if (isRegularFile(projAbs)) return projAbs

    let fileName = ''
    const mAssets = /^assets\/([^/]+)$/.exec(norm)
    if (mAssets != null) fileName = mAssets[1]
    else if (!norm.includes('/') && assetNameSafe(norm)) fileName = norm
    if (fileName === '' || !assetNameSafe(fileName)) return null

    const candidates = [
      join(projectRoot, '_源', '封面', fileName),
      join(projectRoot, '_源', '封面_assets', fileName),
      join(projectRoot, '_源', 'assets', fileName),
      ...(existing != null ? [join(existing.dir, 'assets', fileName)] : []),
      ...(srcLibEntry != null ? [join(srcLibEntry.dir, 'assets', fileName)] : []),
    ]
    for (const c of candidates) {
      if (isRegularFile(c)) return c
    }
    return null
  }

  const srcToDestName = new Map<string, string>()
  const usedDestNames = new Set<string>()
  const copyQueue: Array<{ srcPath: string; destName: string }> = []

  const registerAsset = (rawPath: string): string => {
    const srcPath = resolveProjectAsset(rawPath)
    if (srcPath == null) return rawPath
    const absSrc = resolve(srcPath)
    const already = srcToDestName.get(absSrc)
    if (already != null) return 'assets/' + already
    const base = basename(absSrc)
    if (!assetNameSafe(base)) return rawPath
    let destName = base
    if (usedDestNames.has(destName)) {
      const ext = extname(base)
      const stem = ext !== '' ? base.slice(0, -ext.length) : base
      let idx = 2
      while (usedDestNames.has(`${stem}-${idx}${ext}`)) idx += 1
      destName = `${stem}-${idx}${ext}`
    }
    usedDestNames.add(destName)
    srcToDestName.set(absSrc, destName)
    copyQueue.push({ srcPath: absSrc, destName })
    return 'assets/' + destName
  }

  let rewrittenMd = normalizedInput.replace(COVER_IMG_LINE_RE, (_m, head: string, pathPart: string, tail: string) => (
    head + registerAsset(pathPart.trim()) + tail
  ))
  rewrittenMd = rewrittenMd.replace(MD_IMG_RE, (_m, pre: string, pathPart: string, post: string) => (
    pre + registerAsset(pathPart.trim()) + post
  ))

  if (existing != null) {
    const assetsDir = join(existing.dir, 'assets')
    if (copyQueue.length > 0) mkdirSync(assetsDir, { recursive: true })
    for (const item of copyQueue) {
      const dst = join(assetsDir, item.destName)
      if (resolve(item.srcPath) !== resolve(dst)) {
        copyFileSync(item.srcPath, dst)
      }
    }
    const cover = updateCover(assetRoot, existing.id, { name: rawName, md: rewrittenMd })
    pruneUnusedAssetsDir(assetsDir, collectReferencedCoverAssets(rewrittenMd, 'assets'))
    return {
      cover,
      covers: listCovers(assetRoot),
      copiedAssets: copyQueue.map((x) => x.destName),
      overwritten: true,
    }
  }

  const finalName = allocateUniqueCoverName(assetRoot, rawName)
  let id = newCoverId()
  while (existsSync(join(coversRoot(assetRoot), id))) id = newCoverId()
  const cover = createCover(assetRoot, {
    id,
    name: finalName,
    md: rewrittenMd,
    sourceName: '来自项目封面',
  })
  if (copyQueue.length > 0) {
    const assetsDir = join(coversRoot(assetRoot), cover.id, 'assets')
    mkdirSync(assetsDir, { recursive: true })
    for (const item of copyQueue) {
      copyFileSync(item.srcPath, join(assetsDir, item.destName))
    }
  }
  return {
    cover,
    covers: listCovers(assetRoot),
    copiedAssets: copyQueue.map((x) => x.destName),
    overwritten: false,
  }
}

/**
 * 把库封面存成**这个项目**的封面：
 *  - MD 里 `assets/xxx` 的图片拷到 `_源/封面/xxx`，并把引用改写成项目路径；
 *  - 写 `_源/封面.md` 与 `_源/封面.json { type, name }`。
 *
 * 注意：只写项目副本，库模板一个字节不动。
 */
export function saveProjectCover(
  project: string,
  dataRoot: string,
  type: string,
  md: string,
  opts?: { outcome?: CoverVersionOutcome; note?: string },
): { id: string; name: string; md: string; version?: number } {
  const rawType = String(type ?? '').trim()
  const prevJson = readCoverJson(project)
  const prevType = String(prevJson?.type ?? '').trim()
  const prevName = String(prevJson?.name ?? '').trim()
  let entry = rawType !== '' ? readCover(dataRoot, rawType) : null
  if (rawType === '' && entry == null) {
    entry = (prevType !== '' ? readCover(dataRoot, prevType) : null)
      ?? (prevName !== '' ? readCover(dataRoot, prevName) : null)
  }
  let text = normalizeMd(md)
  if (parseCoverMd(text).lines.length === 0) throw new CoverLibError(400, '封面 MD 解析不出任何块（只有空行/注释不算）')
  // 任何覆写或拷贝新图片前，先把磁盘已有旧封面拍成 v1，确保首次切换也能完整回退
  ensureInitialCoverVersion(project)
  if (entry != null) {
    const dir = join(project, ...COVER_ASSET_REL.split('/'))
    const assets = new Set<string>()
    for (const line of parseCoverMd(text).lines) {
      if (line.kind !== 'image' || line.image == null) continue
      const p = line.image.replace(/\\/g, '/')
      const m = /^assets\/([^/]+)$/.exec(p)
      if (m == null) continue
      const file = m[1]
      if (!assetNameSafe(file)) continue
      assets.add(file)
    }
    if (assets.size > 0) mkdirSync(dir, { recursive: true })
    for (const file of assets) {
      const src = join(entry.dir, 'assets', file)
      if (!existsSync(src)) continue
      copyFileSync(src, join(dir, file))
      const rel = COVER_ASSET_REL + '/' + file
      text = text.split('assets/' + file).join(rel)
      // 手写/导入可能用反斜杠：两种分隔符都改掉，否则合稿找不到图
      text = text.split('assets\\' + file).join(rel)
    }
  }
  const file = join(project, ...COVER_MD_REL.split('/'))
  mkdirSync(join(project, '_源'), { recursive: true })
  writeFileSyncRetry(file, text, 'utf8')
  let savedId: string
  let savedName: string
  if (entry != null) {
    savedId = entry.id
    savedName = entry.name
  } else if (rawType === '') {
    savedId = prevType
    savedName = prevName
  } else {
    savedId = rawType
    savedName = prevType === rawType && prevName !== '' ? prevName : ''
  }
  writeFileSyncRetry(join(project, ...COVER_REL.split('/')), JSON.stringify({
    type: savedId,
    ...(savedName !== '' ? { name: savedName } : {}),
  }, null, 2), 'utf8')
  pruneUnusedAssetsDir(
    join(project, ...COVER_ASSET_REL.split('/')),
    collectReferencedCoverAssets(text, COVER_ASSET_REL),
  )
  const isSwitch = opts?.outcome === 'switch'
    || (opts?.outcome == null && entry != null && prevType !== '' && entry.id !== prevType)
  const outcome: CoverVersionOutcome = opts?.outcome ?? (isSwitch ? 'switch' : 'save')
  const defaultNote = outcome === 'switch' && savedName !== '' ? `切换封面模板：${savedName}` : undefined
  const archived = archiveProjectCoverVersion(project, {
    outcome,
    note: opts?.note ?? defaultNote,
    coverId: savedId,
    coverName: savedName,
  })
  return {
    id: savedId,
    name: savedName,
    md: text,
    ...(archived != null ? { version: archived.entry.n } : {}),
  }
}

/**
 * 为新建或导入项目自动初始化一份默认项目级「文档封面」（严格幂等，已有封面绝不覆写）：
 *  - 若磁盘已存在 `_源/封面.md` 或 `_源/封面.json`，直接返回 `{ initialized: false, ... }`；
 *  - 优先从全局封面库选取 `DEFAULT_COVER_SEED.id`（若已被删改则回退库首项；库空或无 dataRoot 时回退内置种子）；
 *  - 调用 `saveProjectCover` 落盘 `_源/封面.md`、`_源/封面.json`、配套资源及初始 `v1` 版本。
 */
export function ensureProjectDefaultCover(
  project: string,
  dataRoot: string,
): { initialized: boolean; id: string; name: string } | null {
  if (String(project ?? '').trim() === '') return null
  const existingMd = readProjectCoverMd(project)
  const existingJson = readCoverJson(project)
  if (existingMd != null || existingJson != null) {
    return {
      initialized: false,
      id: String(existingJson?.type ?? ''),
      name: String(existingJson?.name ?? ''),
    }
  }
  const cleanRoot = String(dataRoot ?? '').trim()
  let seedEntry: CoverEntry | null = null
  if (cleanRoot !== '') {
    ensureCoverLibrary(cleanRoot)
    seedEntry = readCover(cleanRoot, DEFAULT_COVER_SEED.id)
    if (seedEntry == null) {
      const first = listCovers(cleanRoot)[0]
      if (first != null) seedEntry = readCover(cleanRoot, first.id)
    }
  }
  const seedId = seedEntry?.id ?? DEFAULT_COVER_SEED.id
  const seedName = seedEntry?.name ?? DEFAULT_COVER_SEED.name
  const seedMd = seedEntry != null && seedEntry.md.trim() !== '' ? seedEntry.md : DEFAULT_COVER_SEED.md
  const saved = saveProjectCover(project, cleanRoot, seedId, seedMd, {
    outcome: 'save',
    note: '初始化默认文档封面',
  })
  const finalId = saved.id !== '' ? saved.id : seedId
  const finalName = saved.name !== '' ? saved.name : seedName
  if (saved.name === '' && finalName !== '') {
    writeFileSyncRetry(join(project, ...COVER_REL.split('/')), JSON.stringify({
      type: finalId,
      name: finalName,
    }, null, 2), 'utf8')
  }
  return {
    initialized: true,
    id: finalId,
    name: finalName,
  }
}

export interface ResolvedCoverLines {
  source: 'project' | 'library' | 'none'
  id?: string
  name?: string
  /**
   * 已渲染变量、已去首尾空行的封面块。
   * 图片路径口径：项目封面 = 项目相对（`_源/封面/x.png`）；库封面 = **绝对路径**（合稿转换器能直接读）。
   */
  lines: CoverMdLine[]
  warnings: string[]
}

/** `resolveCoverForDoc` 返回类型别名（供合稿规格构建器与路由层复用封面解析结果） */
export type ResolvedCoverForDoc = ResolvedCoverLines

function trimBlank(lines: CoverMdLine[]): CoverMdLine[] {
  let start = 0
  let end = lines.length
  while (start < end && lines[start].kind === 'blank') start += 1
  while (end > start && lines[end - 1].kind === 'blank') end -= 1
  return lines.slice(start, end)
}

function mergeFormVars(project: string, vars: Record<string, unknown>): {
  catalog: ReturnType<typeof collectProjectFormCatalog>
  mergedVars: Record<string, unknown>
} {
  const catalog = collectProjectFormCatalog(project || undefined)
  const mergedVars: Record<string, unknown> = { ...vars }
  for (const f of catalog.fields) {
    if (f.value !== '' && (mergedVars[f.key] == null || String(mergedVars[f.key]).trim() === '')) {
      mergedVars[f.key] = f.value
    }
  }
  return { catalog, mergedVars }
}

/**
 * 合稿取封面（契约见文件头）。返回的 `lines` 已渲染变量、图片路径已按合稿口径处理；
 * 调用方（docgen）只负责映射成 DocSpec 行。
 */
export function resolveCoverForDoc(project: string, dataRoot: string, vars: Record<string, unknown>): ResolvedCoverLines {
  const warnings: string[] = []
  const { catalog, mergedVars } = mergeFormVars(project, vars)
  const projectMd = readProjectCoverMd(project)
  if (projectMd != null) {
    const parsed = parseCoverMd(projectMd)
    warnings.push(...parsed.warnings)
    const expanded = expandFormTablesInCoverLines(trimBlank(parsed.lines), catalog, 'assemble', warnings)
    const rendered = renderCoverLines(expanded, { vars: mergedVars })
    warnings.push(...rendered.warnings)
    const root = resolve(project)
    const lines: ResolvedCoverLines['lines'] = []
    for (const l of rendered.lines) {
      if (l.kind === 'image' && l.image != null) {
        const abs = outputAbs(root, l.image)
        if (abs === '') {
          warnings.push('封面图片路径越界，已忽略：' + l.image)
          continue
        }
        const rel = relative(root, abs).replace(/\\/g, '/')
        if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) {
          warnings.push('封面图片路径越界，已忽略：' + l.image)
          continue
        }
        lines.push({ ...l, image: rel })
      } else {
        lines.push({ ...l })
      }
    }
    return { source: 'project', lines, warnings }
  }
  const json = readCoverJson(project)
  const key = String(json?.name ?? '').trim() !== '' ? String(json!.name) : (String(json?.type ?? '').trim() !== '' ? String(json!.type) : String(vars['cover.type'] ?? '').trim())
  if (key !== '') {
    const entry = readCover(dataRoot, key)
    if (entry != null) {
      const parsed = parseCoverMd(entry.md)
      warnings.push(...parsed.warnings)
      const expanded = expandFormTablesInCoverLines(trimBlank(parsed.lines), catalog, 'assemble', warnings)
      const rendered = renderCoverLines(expanded, { vars: mergedVars })
      warnings.push(...rendered.warnings)
      const assetsRoot = resolve(entry.dir, 'assets')
      const lines: ResolvedCoverLines['lines'] = []
      for (const l of rendered.lines) {
        if (l.kind !== 'image' || l.image == null) { lines.push(l); continue }
        const p = l.image.replace(/\\/g, '/').trim()
        const m = /^assets\/([^/]+)$/.exec(p)
        if (m == null || m[1] === '.' || m[1] === '..' || m[1].includes('..')) {
          warnings.push('封面库图片路径越界，已忽略：' + l.image)
          continue
        }
        const abs = resolve(assetsRoot, m[1])
        const rel = relative(assetsRoot, abs)
        if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) {
          warnings.push('封面库图片路径越界，已忽略：' + l.image)
          continue
        }
        lines.push({ ...l, image: abs })
      }
      return { source: 'library', id: entry.id, name: entry.name, lines, warnings }
    }
  }
  return { source: 'none', lines: [], warnings }
}

export interface CoverPreviewData {
  source: 'project' | 'library' | 'none'
  id?: string
  name?: string
  md: string
  /** 预览行：变量用 `〔未填：key〕` 占位；图片路径保持原样（路由据此拼 URL） */
  lines: CoverMdLine[]
  warnings: string[]
}

/**
 * 界面预览：`type` = 当前表单选的封面名；项目已有副本时优先看副本，
 * 换了库封面（还没保存）就看库模板 —— 保存前不落盘。
 */
export function resolveCoverPreview(project: string, dataRoot: string, type: string, vars: Record<string, unknown>): CoverPreviewData {
  const json = readCoverJson(project)
  const projectMd = readProjectCoverMd(project)
  const want = String(type ?? '').trim()
  const projectKey = String(json?.name ?? '').trim() !== '' ? String(json!.name) : String(json?.type ?? '').trim()
  const sameAsProject = projectMd != null && (want === '' || projectKey === '' || want === projectKey || want === json?.type || want === json?.name)
  const { catalog, mergedVars } = mergeFormVars(project, vars)
  const expandAndRender = (md: string): { lines: CoverMdLine[]; warnings: string[] } => {
    const parsed = parseCoverMd(md)
    const expandWarnings: string[] = []
    const expanded = expandFormTablesInCoverLines(parsed.lines, catalog, 'preview', expandWarnings)
    const rendered = renderCoverLines(expanded, { vars: mergedVars, preview: true })
    return { lines: rendered.lines, warnings: [...parsed.warnings, ...expandWarnings, ...rendered.warnings] }
  }
  if (sameAsProject) {
    const { lines, warnings } = expandAndRender(projectMd)
    return {
      source: 'project',
      md: projectMd,
      lines,
      warnings,
      ...(json?.name != null && json.name !== '' ? { name: json.name } : {}),
      ...(json?.type != null && json.type !== '' ? { id: json.type } : {}),
    }
  }
  const lookupKey = want !== ''
    ? want
    : (projectMd == null
      ? (projectKey !== '' ? projectKey : (json == null ? String(mergedVars['cover.type'] ?? '').trim() : ''))
      : '')
  if (lookupKey !== '') {
    const entry = readCover(dataRoot, lookupKey)
    if (entry != null) {
      const { lines, warnings } = expandAndRender(entry.md)
      return { source: 'library', id: entry.id, name: entry.name, md: entry.md, lines, warnings }
    }
  }
  if (projectMd != null) {
    const { lines, warnings } = expandAndRender(projectMd)
    return { source: 'project', md: projectMd, lines, warnings }
  }
  return { source: 'none', md: '', lines: [], warnings: [] }
}

/** 给日志/接口用：封面来源的中文说明 */
export const coverSourceText = (source: ResolvedCoverLines['source']): string => {
  if (source === 'project') return '项目封面副本'
  if (source === 'library') return '封面库'
  return '场景 doc.json'
}

export const errTextOf = errText
