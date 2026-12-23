/**
 * 项目内「文档封面」完整图文版本管理引擎（docout 层）。
 *
 * 目录布局：`<项目>/_源/.cover-versions/`（完全独立于 `_源/封面/`，避免与活跃封面孤儿图片清理冲突）
 *  - `index.json`         `{ currentVersion, versions }` 元数据索引（原子写盘）
 *  - `v<N>_<sha8>.md`     该版本完整封面 Markdown 原文
 *  - `blobs/<sha1>.<ext>` 内容寻址去重图片池（跨版本同图仅存 1 份，淘汰旧版后自动回收无引用孤儿 blob）
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { basename, dirname, extname, join, resolve } from 'node:path'

import { outputAbs, withinDialog } from './artifact.js'
import { parseCoverMd } from './covermd.js'
import { COVER_REL } from './covers.js'
import { writeFileAtomic } from './fsretry.js'
import { normalizeVersionNote } from './versions.js'

/** 每个项目最多保留的封面历史版本数 */
export const COVER_VERSION_LIMIT = 30
/** 封面版本仓库目录（相对项目根） */
export const COVER_VERSIONS_REL = '_源/.cover-versions'
const COVER_MD_REL = '_源/封面.md'
const COVER_ASSET_REL = '_源/封面'
const MD_IMG_RE = /!\[[^\]]*\]\(([^)\r\n]+)\)/g

export type CoverVersionOutcome = 'init' | 'save' | 'switch' | 'restore' | 'ai'

export interface CoverVersionAsset {
  /** 封面 MD 内原始规范化相对路径（如 `_源/封面/img1.png`） */
  rel: string
  /** 安全文件名（如 `img1.png`） */
  fileName: string
  /** 图片字节 40 位小写 sha1 */
  sha1: string
  /** blobs/ 下的去重文件名（`<sha1>.<ext>`） */
  blob: string
  /** 图片字节数 */
  bytes: number
}

export interface CoverVersionEntry {
  n: number
  sha1: string
  bytes: number
  at: string
  outcome: CoverVersionOutcome
  coverId: string
  coverName: string
  note?: string
  file: string
  assets: CoverVersionAsset[]
}

export interface CoverVersionIndex {
  currentVersion: number
  versions: CoverVersionEntry[]
}

const sha1Hex = (data: string | Buffer): string => createHash('sha1').update(data).digest('hex')

const isSafeFileName = (name: string): boolean => (
  name !== ''
  && !name.startsWith('.')
  && !name.includes('/')
  && !name.includes('\\')
  && !name.includes('..')
  && basename(name) === name
)

const safeBlobExt = (filePath: string): string => {
  const raw = extname(filePath).toLowerCase()
  return /^\.[a-z0-9]{1,8}$/.test(raw) ? raw : '.bin'
}

export const coverVersionsDir = (projectDir: string): string => join(projectDir, ...COVER_VERSIONS_REL.split('/'))
const coverBlobsDir = (projectDir: string): string => join(coverVersionsDir(projectDir), 'blobs')
const coverIndexFile = (projectDir: string): string => join(coverVersionsDir(projectDir), 'index.json')

function readCoverMetaJson(projectDir: string): { type: string; name: string } {
  try {
    const raw = JSON.parse(readFileSync(join(projectDir, ...COVER_REL.split('/')), 'utf8').replace(/^\uFEFF/, '')) as {
      type?: unknown
      name?: unknown
    }
    return {
      type: typeof raw?.type === 'string' ? raw.type.trim() : '',
      name: typeof raw?.name === 'string' ? raw.name.trim() : '',
    }
  } catch {
    return { type: '', name: '' }
  }
}

function readDiskCoverMd(projectDir: string): string | null {
  try {
    const md = readFileSync(join(projectDir, ...COVER_MD_REL.split('/')), 'utf8')
    return md.trim() === '' ? null : md
  } catch {
    return null
  }
}

function normalizeImageRel(raw: string): string {
  return raw
    .trim()
    .replace(/^<|>$/g, '')
    .replace(/\s+["'][^"']*["']\s*$/, '')
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
}

/** 提取封面 Markdown 内引用的全部项目内安全图片相对路径（去重保序） */
function extractCoverImageRels(md: string): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  const push = (raw: string): void => {
    const norm = normalizeImageRel(raw)
    if (norm === '' || /^https?:\/\//i.test(norm) || norm.startsWith('data:')) return
    if (seen.has(norm)) return
    seen.add(norm)
    out.push(norm)
  }
  for (const line of parseCoverMd(md).lines) {
    if (line.kind === 'image' && line.image != null) push(line.image)
  }
  for (const m of md.matchAll(MD_IMG_RE)) {
    if (m[1] != null) push(m[1])
  }
  return out
}

interface CollectedCoverAsset {
  asset: CoverVersionAsset
  buf: Buffer
}

function collectDiskCoverAssets(projectDir: string, md: string): CollectedCoverAsset[] {
  const rels = extractCoverImageRels(md)
  const out: CollectedCoverAsset[] = []
  const usedNames = new Set<string>()
  for (const rel of rels) {
    const abs = outputAbs(projectDir, rel)
    if (abs === '') continue
    let st
    try { st = statSync(abs) } catch { continue }
    if (!st.isFile()) continue
    let buf: Buffer
    try { buf = readFileSync(abs) } catch { continue }
    const base = basename(rel)
    if (!isSafeFileName(base)) continue
    let fileName = base
    if (usedNames.has(fileName.toLowerCase())) {
      const ext = extname(base)
      const stem = ext !== '' ? base.slice(0, -ext.length) : base
      let idx = 2
      while (usedNames.has(`${stem}-${idx}${ext}`.toLowerCase())) idx += 1
      fileName = `${stem}-${idx}${ext}`
    }
    usedNames.add(fileName.toLowerCase())
    const hash = sha1Hex(buf)
    const blob = `${hash}${safeBlobExt(base)}`
    out.push({
      asset: { rel, fileName, sha1: hash, blob, bytes: buf.length },
      buf,
    })
  }
  return out
}

function computeCompositeSha1(
  md: string,
  coverId: string,
  coverName: string,
  assets: readonly CoverVersionAsset[],
): string {
  const sorted = [...assets]
    .sort((a, b) => a.rel.localeCompare(b.rel))
    .map((a) => `${a.rel}:${a.sha1}`)
  return sha1Hex(JSON.stringify({ md, coverId, coverName, assets: sorted }))
}

function sanitizeAssetRecord(raw: unknown): CoverVersionAsset | null {
  if (raw == null || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const rel = typeof r.rel === 'string' ? r.rel.trim() : ''
  const fileName = typeof r.fileName === 'string' ? r.fileName.trim() : ''
  const sha1 = typeof r.sha1 === 'string' ? r.sha1.trim() : ''
  const blob = typeof r.blob === 'string' ? r.blob.trim() : ''
  const bytes = typeof r.bytes === 'number' && Number.isFinite(r.bytes) && r.bytes >= 0 ? Math.floor(r.bytes) : 0
  if (rel === '' || !isSafeFileName(fileName) || !/^[a-f0-9]{40}$/i.test(sha1) || !isSafeFileName(blob)) return null
  return { rel, fileName, sha1: sha1.toLowerCase(), blob, bytes }
}

function sanitizeEntryRecord(raw: unknown): CoverVersionEntry | null {
  if (raw == null || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const n = typeof r.n === 'number' && Number.isInteger(r.n) && r.n > 0 ? r.n : 0
  const sha1 = typeof r.sha1 === 'string' ? r.sha1.trim().toLowerCase() : ''
  const bytes = typeof r.bytes === 'number' && Number.isFinite(r.bytes) && r.bytes >= 0 ? Math.floor(r.bytes) : 0
  const at = typeof r.at === 'string' ? r.at : ''
  const rawOutcome = r.outcome
  const outcome: CoverVersionOutcome = rawOutcome === 'init' || rawOutcome === 'save' || rawOutcome === 'switch' || rawOutcome === 'restore' || rawOutcome === 'ai'
    ? rawOutcome
    : 'save'
  const coverId = typeof r.coverId === 'string' ? r.coverId : ''
  const coverName = typeof r.coverName === 'string' ? r.coverName : ''
  const file = typeof r.file === 'string' ? r.file.trim() : ''
  if (n <= 0 || !/^[a-f0-9]{40}$/.test(sha1) || !isSafeFileName(file)) return null
  const note = normalizeVersionNote(r.note)
  const assets = Array.isArray(r.assets)
    ? r.assets.map(sanitizeAssetRecord).filter((x): x is CoverVersionAsset => x != null)
    : []
  return {
    n,
    sha1,
    bytes,
    at,
    outcome,
    coverId,
    coverName,
    ...(note !== undefined ? { note } : {}),
    file,
    assets,
  }
}

function readRawIndex(projectDir: string): CoverVersionIndex {
  const file = coverIndexFile(projectDir)
  if (!existsSync(file)) return { currentVersion: 0, versions: [] }
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) as {
      currentVersion?: unknown
      versions?: unknown
    }
    const versions = Array.isArray(raw?.versions)
      ? raw.versions.map(sanitizeEntryRecord).filter((x): x is CoverVersionEntry => x != null)
      : []
    versions.sort((a, b) => a.n - b.n)
    let currentVersion = typeof raw?.currentVersion === 'number' && Number.isInteger(raw.currentVersion) && raw.currentVersion > 0
      ? raw.currentVersion
      : 0
    if (versions.length > 0 && !versions.some((v) => v.n === currentVersion)) {
      currentVersion = versions[versions.length - 1].n
    }
    return { currentVersion, versions }
  } catch {
    return { currentVersion: 0, versions: [] }
  }
}

function writeRawIndex(projectDir: string, index: CoverVersionIndex): void {
  const dir = coverVersionsDir(projectDir)
  mkdirSync(dir, { recursive: true })
  writeFileAtomic(coverIndexFile(projectDir), JSON.stringify(index, null, 2) + '\n', 'utf8')
}

function pruneExcessVersionsAndBlobs(projectDir: string, index: CoverVersionIndex): void {
  const dir = coverVersionsDir(projectDir)
  const blobsDir = coverBlobsDir(projectDir)
  let prunedAny = false
  while (index.versions.length > COVER_VERSION_LIMIT) {
    const victimIdx = index.versions.findIndex((v) => v.n !== index.currentVersion)
    if (victimIdx < 0) break
    const [victim] = index.versions.splice(victimIdx, 1)
    prunedAny = true
    const mdAbs = join(dir, victim.file)
    if (withinDialog(dir, mdAbs)) {
      try { rmSync(mdAbs, { force: true }) } catch { /* ignore */ }
    }
  }
  if (!prunedAny || !existsSync(blobsDir)) return
  const liveBlobs = new Set<string>()
  for (const v of index.versions) {
    for (const a of v.assets) liveBlobs.add(a.blob)
  }
  let blobFiles: string[]
  try { blobFiles = readdirSync(blobsDir) } catch { return }
  for (const name of blobFiles) {
    if (!isSafeFileName(name)) continue
    if (liveBlobs.has(name)) continue
    const full = join(blobsDir, name)
    if (!withinDialog(blobsDir, full)) continue
    try {
      if (statSync(full).isFile()) rmSync(full, { force: true })
    } catch { /* ignore */ }
  }
}

/**
 * 若项目已有 `_源/封面.md` 且尚无任何版本记录，先将旧封面 Markdown、`_源/封面.json` 与全部引用图片归档为 `v1`。
 * 必须在覆写活跃封面或拷贝同名新图之前调用。
 */
export function ensureInitialCoverVersion(projectDir: string): CoverVersionEntry | null {
  const idx = readRawIndex(projectDir)
  if (idx.versions.length > 0) return null
  if (readDiskCoverMd(projectDir) == null) return null
  const archived = archiveProjectCoverVersion(projectDir, {
    outcome: 'init',
    note: '初始快照',
  })
  return archived?.entry ?? null
}

/**
 * 读取项目封面版本链；若索引为空但 `_源/封面.md` 已存在，默认懒补归档为 `v1`。
 * 传入 `{ readonly: true }` 时绝不写盘，仅在内存中返回当前活跃封面的只读快照摘要。
 */
export function listCoverVersions(
  projectDir: string,
  opts?: { readonly?: boolean },
): CoverVersionIndex {
  const idx = readRawIndex(projectDir)
  if (idx.versions.length > 0) return idx
  const md = readDiskCoverMd(projectDir)
  if (md == null) return idx
  if (opts?.readonly === true) {
    const meta = readCoverMetaJson(projectDir)
    const collected = collectDiskCoverAssets(projectDir, md)
    const assets = collected.map((c) => c.asset)
    const sha1 = computeCompositeSha1(md, meta.type, meta.name, assets)
    let mtimeIso = new Date().toISOString()
    try { mtimeIso = statSync(join(projectDir, ...COVER_MD_REL.split('/'))).mtime.toISOString() } catch { /* ignore */ }
    return {
      currentVersion: 1,
      versions: [{
        n: 1,
        sha1,
        bytes: Buffer.byteLength(md, 'utf8'),
        at: mtimeIso,
        outcome: 'init',
        coverId: meta.type,
        coverName: meta.name,
        note: '初始快照',
        file: `v1_${sha1.slice(0, 8)}.md`,
        assets,
      }],
    }
  }
  ensureInitialCoverVersion(projectDir)
  return readRawIndex(projectDir)
}

export interface ArchiveCoverVersionOptions {
  outcome?: CoverVersionOutcome
  note?: string
  coverId?: string
  coverName?: string
  /** 为 true 时即使组合指纹与当前版一致也强制新建版本（供回滚链路确保生成 vN+1） */
  forceNew?: boolean
}

/**
 * 将当前磁盘上的项目封面（`_源/封面.md` + `_源/封面.json` + 被引用图片）归档为一个版本快照。
 * 组合指纹（Markdown + coverId + coverName + 排序图片 sha1）与当前版本一致时去重不新建版本。
 */
export function archiveProjectCoverVersion(
  projectDir: string,
  opts?: ArchiveCoverVersionOptions,
): { entry: CoverVersionEntry; deduplicated: boolean } | null {
  const md = readDiskCoverMd(projectDir)
  if (md == null) return null
  const meta = readCoverMetaJson(projectDir)
  const coverId = opts?.coverId != null && opts.coverId.trim() !== '' ? opts.coverId.trim() : meta.type
  const coverName = opts?.coverName != null && opts.coverName.trim() !== '' ? opts.coverName.trim() : meta.name
  const collected = collectDiskCoverAssets(projectDir, md)
  const assets = collected.map((c) => c.asset)
  const sha1 = computeCompositeSha1(md, coverId, coverName, assets)

  const index = readRawIndex(projectDir)
  const cur = index.versions.find((v) => v.n === index.currentVersion)
  if (opts?.forceNew !== true && cur != null && cur.sha1 === sha1) {
    return { entry: cur, deduplicated: true }
  }

  const verDir = coverVersionsDir(projectDir)
  const blobsDir = coverBlobsDir(projectDir)
  mkdirSync(verDir, { recursive: true })
  if (collected.length > 0) mkdirSync(blobsDir, { recursive: true })
  for (const item of collected) {
    const blobPath = join(blobsDir, item.asset.blob)
    if (!existsSync(blobPath)) {
      writeFileAtomic(blobPath, item.buf)
    }
  }

  const maxN = index.versions.reduce((m, v) => (v.n > m ? v.n : m), 0)
  const nextN = maxN + 1
  const file = `v${nextN}_${sha1.slice(0, 8)}.md`
  const mdAbs = join(verDir, file)
  writeFileAtomic(mdAbs, md, 'utf8')

  const note = normalizeVersionNote(opts?.note)
  const entry: CoverVersionEntry = {
    n: nextN,
    sha1,
    bytes: Buffer.byteLength(md, 'utf8'),
    at: new Date().toISOString(),
    outcome: opts?.outcome ?? 'save',
    coverId,
    coverName,
    ...(note !== undefined ? { note } : {}),
    file,
    assets,
  }
  index.versions.push(entry)
  index.currentVersion = nextN
  pruneExcessVersionsAndBlobs(projectDir, index)
  writeRawIndex(projectDir, index)
  return { entry, deduplicated: false }
}

/** 读取指定历史版本的元数据与 Markdown 正文 */
export function readCoverVersion(
  projectDir: string,
  versionNum: number,
  opts?: { readonly?: boolean },
): { entry: CoverVersionEntry; md: string } | null {
  if (!Number.isInteger(versionNum) || versionNum <= 0) return null
  const idx = listCoverVersions(projectDir, opts)
  const entry = idx.versions.find((v) => v.n === versionNum)
  if (entry == null) return null
  const verDir = coverVersionsDir(projectDir)
  const mdAbs = join(verDir, entry.file)
  if (withinDialog(verDir, mdAbs) && existsSync(mdAbs)) {
    try {
      return { entry, md: readFileSync(mdAbs, 'utf8') }
    } catch {
      return null
    }
  }
  // readonly 懒合成 v1 尚未落盘时直接读当前磁盘封面
  if (opts?.readonly === true && versionNum === 1) {
    const diskMd = readDiskCoverMd(projectDir)
    if (diskMd != null) return { entry, md: diskMd }
  }
  return null
}

/** 安全读取指定历史版本快照中的图片字节（严格校验文件名并命中该版本 assets 清单） */
export function readCoverVersionAsset(
  projectDir: string,
  versionNum: number,
  fileName: string,
): { buf: Buffer; asset: CoverVersionAsset; ext: string } | null {
  if (!Number.isInteger(versionNum) || versionNum <= 0) return null
  const cleanName = String(fileName ?? '').trim()
  if (!isSafeFileName(cleanName)) return null
  const idx = listCoverVersions(projectDir)
  const entry = idx.versions.find((v) => v.n === versionNum)
  if (entry == null) return null
  const asset = entry.assets.find((a) => a.fileName === cleanName)
  if (asset == null) return null
  const blobsDir = coverBlobsDir(projectDir)
  const blobAbs = join(blobsDir, asset.blob)
  if (!withinDialog(blobsDir, blobAbs)) return null
  try {
    const st = statSync(blobAbs)
    if (!st.isFile()) return null
    return {
      buf: readFileSync(blobAbs),
      asset,
      ext: extname(asset.blob).toLowerCase(),
    }
  } catch {
    return null
  }
}

function pruneUnusedProjectCoverDir(projectDir: string, keptFiles: ReadonlySet<string>): void {
  const dir = join(projectDir, ...COVER_ASSET_REL.split('/'))
  if (!existsSync(dir)) return
  let names: string[]
  try { names = readdirSync(dir) } catch { return }
  const keptLower = process.platform === 'win32'
    ? new Set(Array.from(keptFiles, (f) => f.toLowerCase()))
    : null
  for (const name of names) {
    if (!isSafeFileName(name)) continue
    const keep = keptLower != null ? keptLower.has(name.toLowerCase()) : keptFiles.has(name)
    if (keep) continue
    const full = join(dir, name)
    try {
      if (statSync(full).isFile()) rmSync(full, { force: true })
    } catch { /* ignore */ }
  }
}

export interface RestoreCoverVersionResult {
  restoredFrom: number
  entry: CoverVersionEntry
  md: string
  coverId: string
  coverName: string
  restoredAssets: string[]
}

/**
 * 将项目封面回滚至指定历史版本 `versionNum`：
 *  - 先确保旧封面已归档（防未建链的存量封面丢失）；
 *  - 将目标版本的封面 Markdown、`_源/封面.json` 与全部历史图片从 `blobs/` 还原到项目活跃目录；
 *  - 清理 `_源/封面/` 中不再被引用的旧图；
 *  - 归档新建 `vN+1`（`outcome: 'restore'`），绝不改写历史版本。
 */
export function restoreProjectCoverVersion(
  projectDir: string,
  versionNum: number,
  opts?: { note?: string },
): RestoreCoverVersionResult {
  ensureInitialCoverVersion(projectDir)
  const target = readCoverVersion(projectDir, versionNum)
  if (target == null) {
    throw new Error(`封面历史版本不存在：v${String(versionNum)}`)
  }
  const blobsDir = coverBlobsDir(projectDir)
  const coverAssetsDir = join(projectDir, ...COVER_ASSET_REL.split('/'))
  const keptCoverFiles = new Set<string>()
  const restoredAssets: string[] = []

  // 先预校验所有必需 blob 可读，避免写到一半缺失资产
  const restoreQueue: Array<{ dst: string; buf: Buffer; rel: string; inCoverDirName?: string }> = []
  for (const asset of target.entry.assets) {
    const blobAbs = join(blobsDir, asset.blob)
    if (!withinDialog(blobsDir, blobAbs) || !existsSync(blobAbs)) {
      throw new Error(`历史版本 v${String(versionNum)} 缺失图片快照：${asset.fileName}`)
    }
    const buf = readFileSync(blobAbs)
    const normRel = asset.rel.replace(/\\/g, '/').replace(/^\.\//, '')
    if (normRel.startsWith(COVER_ASSET_REL + '/')) {
      const targetName = basename(normRel)
      if (!isSafeFileName(targetName)) continue
      const dst = join(coverAssetsDir, targetName)
      restoreQueue.push({ dst, buf, rel: normRel, inCoverDirName: targetName })
    } else {
      const resolvedDst = outputAbs(projectDir, normRel)
      if (resolvedDst !== '') {
        restoreQueue.push({ dst: resolvedDst, buf, rel: normRel })
      } else if (isSafeFileName(asset.fileName)) {
        const dst = join(coverAssetsDir, asset.fileName)
        restoreQueue.push({ dst, buf, rel: `${COVER_ASSET_REL}/${asset.fileName}`, inCoverDirName: asset.fileName })
      }
    }
  }

  for (const item of restoreQueue) {
    mkdirSync(dirname(item.dst), { recursive: true })
    writeFileAtomic(item.dst, item.buf)
    if (item.inCoverDirName != null) keptCoverFiles.add(item.inCoverDirName)
    restoredAssets.push(item.rel)
  }

  // 同时保留目标 MD 中引用的所有 `_源/封面/<file>` 名称（兜底防御）
  for (const rel of extractCoverImageRels(target.md)) {
    if (rel.startsWith(COVER_ASSET_REL + '/')) {
      const f = rel.slice(COVER_ASSET_REL.length + 1)
      if (isSafeFileName(f)) keptCoverFiles.add(f)
    }
  }

  mkdirSync(join(projectDir, '_源'), { recursive: true })
  writeFileAtomic(join(projectDir, ...COVER_MD_REL.split('/')), target.md, 'utf8')
  writeFileAtomic(
    join(projectDir, ...COVER_REL.split('/')),
    JSON.stringify({
      type: target.entry.coverId,
      ...(target.entry.coverName !== '' ? { name: target.entry.coverName } : {}),
    }, null, 2),
    'utf8',
  )
  pruneUnusedProjectCoverDir(projectDir, keptCoverFiles)

  const restoreNote = normalizeVersionNote(opts?.note) ?? `从 v${String(versionNum)} 回滚`
  const archived = archiveProjectCoverVersion(projectDir, {
    outcome: 'restore',
    note: restoreNote,
    coverId: target.entry.coverId,
    coverName: target.entry.coverName,
    forceNew: true,
  })
  if (archived == null) {
    throw new Error('回滚后归档新封面版本失败')
  }
  return {
    restoredFrom: versionNum,
    entry: archived.entry,
    md: target.md,
    coverId: target.entry.coverId,
    coverName: target.entry.coverName,
    restoredAssets,
  }
}

/** 补写或修改指定封面历史版本的备注（空串表示清空备注），原子更新 index.json */
export function updateCoverVersionNote(
  projectDir: string,
  versionNum: number,
  rawNote: string,
): { ok: true; n: number; note: string } | { ok: false; error: string } {
  if (!Number.isInteger(versionNum) || versionNum <= 0) {
    return { ok: false, error: '版本号必须为正整数' }
  }
  ensureInitialCoverVersion(projectDir)
  const index = readRawIndex(projectDir)
  const entry = index.versions.find((v) => v.n === versionNum)
  if (entry == null) {
    return { ok: false, error: `封面历史版本不存在：v${String(versionNum)}` }
  }
  const normalized = normalizeVersionNote(rawNote)
  if (normalized === undefined) delete entry.note
  else entry.note = normalized
  writeRawIndex(projectDir, index)
  return { ok: true, n: versionNum, note: normalized ?? '' }
}

export interface CoverVersionOverviewStat {
  current: number
  count: number
  bytes: number
  lastAt: string
  lastOutcome: string
  lastNote?: string
  notes: string[]
}

/** 只读汇总项目封面历史版本统计（绝不写盘、不建目录，供 /versions/overview 汇总计入全项目总览） */
export function coverVersionOverviewStat(projectDir: string): CoverVersionOverviewStat {
  const idx = listCoverVersions(projectDir, { readonly: true })
  const blobSizes = new Map<string, number>()
  let mdBytes = 0
  const notesSet = new Set<string>()
  for (const v of idx.versions) {
    mdBytes += v.bytes
    if (v.note != null && v.note !== '') notesSet.add(v.note)
    for (const a of v.assets) {
      if (!blobSizes.has(a.blob)) blobSizes.set(a.blob, a.bytes)
    }
  }
  let blobBytes = 0
  for (const sz of blobSizes.values()) blobBytes += sz
  const last = idx.versions[idx.versions.length - 1] ?? null
  return {
    current: idx.currentVersion,
    count: idx.versions.length,
    bytes: mdBytes + blobBytes,
    lastAt: last?.at ?? '',
    lastOutcome: last?.outcome ?? '',
    ...(last?.note != null && last.note !== '' ? { lastNote: last.note } : {}),
    notes: Array.from(notesSet),
  }
}

/** 校验绝对路径是否仍位于项目根内（测试/调试辅助） */
export const isPathInsideProject = (projectDir: string, abs: string): boolean => withinDialog(resolve(projectDir), resolve(abs))
