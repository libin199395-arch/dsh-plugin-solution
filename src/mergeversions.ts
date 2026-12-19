/**
 * 合稿内容版本（v0.29.0 B1）。
 *
 * 一版合稿 = 一次成功合稿的完整快照：
 *   合稿正文 + 排版规格 + 成品 docx + 各节正文快照 + 组成（节点版本号 + sha1）。
 *
 * 语义（与 `versions.ts` 同一套铁律）：
 *  - 版本号单调递增，**不覆盖旧版**；
 *  - 只归档"成功且 docx 非空"的合稿，失败不造空版本；
 *  - 上限 20，删最旧；**绝不删**最新一版、被导入批次当作基线引用的版本；
 *  - 归档失败不能让"合稿成功"变成失败：调用方只记日志，页面单独告警（本模块返回 ok:false）。
 *
 * 边界：只做文件 I/O 与纯计算，不碰路由、不碰板子；重出 docx 由 adapter 层调转换器。
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { basename, extname, join, resolve } from 'node:path'
import { writeFileAtomic, writeFileSyncRetry } from './fsretry.js'
import { outputAbs } from './artifact.js'
import { collectExistingUnitMedia, extractMarkdownImageRels, isInside } from './editmedia.js'
import type { Board } from './schema.js'
import { isSafeVersionId, archiveVersion, type MediaChangeInput } from './versions.js'

/** 合稿版本默认上限（老板拍板：20） */
export const MERGE_VERSION_LIMIT = 20

export const MERGE_ROOT_REL = '_源/合稿版本'

export const mergeRoot = (dialog: string): string => join(dialog, '_源', '合稿版本')
export const mergeIndexPath = (dialog: string): string => join(mergeRoot(dialog), 'index.json')
export const mergeDir = (dialog: string, n: number): string => join(mergeRoot(dialog), 'v' + String(n))
export const mergeMergedPath = (dialog: string, n: number): string => join(mergeDir(dialog, n), '合稿.md')
export const mergeSpecPath = (dialog: string, n: number): string => join(mergeDir(dialog, n), '排版规格.json')
export const mergeDocxPath = (dialog: string, n: number): string => join(mergeDir(dialog, n), '成品.docx')
export const mergeNodePath = (dialog: string, n: number, id: string): string => join(mergeDir(dialog, n), '节', id + '.md')

/** 组成：这一版合稿吃的每个节点的版本号与内容 sha1 */
export interface MergeNodeRef {
  id: string
  /** 节点当时的版本号（0 = 还没有版本链） */
  n: number
  /** 快照内容的 sha1（节点没有产物时为空串） */
  sha1: string
}

/** 合稿版本关联的内嵌图片快照 */
export interface MergeMediaSnapshot {
  /** 项目内相对路径（正斜杠，如 `_源/图/架构图.svg`） */
  rel: string
  /** 合稿版本目录内相对路径（如 `媒体/m0_12345678.svg`） */
  file: string
  /** 媒体字节 sha1（40 位小写十六进制） */
  sha1: string
}

export interface MergeVersionEntry {
  n: number
  at: string
  mergedSha1: string
  mergedBytes: number
  docxSha1: string
  docxBytes: number
  /** 成品 docx 相对项目根的路径（如 `成果/V1.0_...docx`） */
  docxName: string
  nodeCount: number
  warnings: string[]
  nodes: MergeNodeRef[]
  specSha1: string
  /** 套壳母版（场景 docBase，相对场景目录）；重出时原样带上 */
  docBase?: string
  /** 与哪一版内容相同（合稿正文 sha1 相同；缺省 = 内容有变化） */
  sameAs?: number
  /** 本版合稿引用的项目内图片快照（缺省 = 无图片或历史旧版，100% 兼容旧 meta.json） */
  mediaSnapshots?: MergeMediaSnapshot[]
}

export interface MergeIndex {
  limit: number
  versions: MergeVersionEntry[]
}

const sha1Of = (buf: Buffer): string => createHash('sha1').update(buf).digest('hex')

const MERGE_MEDIA_FILE_RE = /^媒体\/m\d+_[0-9a-f]{8}\.[a-z0-9]{1,10}$/i

function normalizeMergeMediaRel(raw: string): string {
  const s = raw.trim().replace(/\\/g, '/').replace(/^(?:\.\/)+/, '')
  if (s === '' || s.startsWith('/') || /^[a-zA-Z]:/.test(s) || /[\u0000-\u001f]/.test(s)) return ''
  const parts = s.split('/')
  if (parts.some((p) => p === '' || p === '.' || p === '..')) return ''
  return parts.join('/')
}

function parseMergeMediaSnapshots(raw: unknown): MergeMediaSnapshot[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const out: MergeMediaSnapshot[] = []
  for (const item of raw) {
    if (item == null || typeof item !== 'object' || Array.isArray(item)) continue
    const r = item as Record<string, unknown>
    const rel = typeof r.rel === 'string' ? normalizeMergeMediaRel(r.rel) : ''
    const file = typeof r.file === 'string' ? r.file.trim().replace(/\\/g, '/') : ''
    const sha1 = typeof r.sha1 === 'string' ? r.sha1.trim().toLowerCase() : ''
    if (rel === '' || !MERGE_MEDIA_FILE_RE.test(file) || !/^[0-9a-f]{8,40}$/.test(sha1)) continue
    out.push({ rel, file, sha1 })
  }
  return out.length > 0 ? out : undefined
}

/** 宽松解析一条版本记录：坏一条不该让整页版本读不出 */
function parseEntry(raw: unknown): MergeVersionEntry | null {
  if (raw == null || typeof raw !== 'object' || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  const n = Number(r.n)
  const at = typeof r.at === 'string' ? r.at.trim() : ''
  const mergedSha1 = typeof r.mergedSha1 === 'string' ? r.mergedSha1 : ''
  const docxSha1 = typeof r.docxSha1 === 'string' ? r.docxSha1 : ''
  const docxName = typeof r.docxName === 'string' ? r.docxName : ''
  if (!Number.isInteger(n) || n < 1 || at === '') return null
  if (!/^[0-9a-f]{8,40}$/.test(mergedSha1) || !/^[0-9a-f]{8,40}$/.test(docxSha1)) return null
  if (docxName.trim() === '') return null
  const nodes: MergeNodeRef[] = []
  if (Array.isArray(r.nodes)) {
    for (const item of r.nodes) {
      if (item == null || typeof item !== 'object') continue
      const x = item as Record<string, unknown>
      const id = typeof x.id === 'string' ? x.id : ''
      const nn = Number(x.n)
      const sha = typeof x.sha1 === 'string' ? x.sha1 : ''
      if (id === '' || !Number.isInteger(nn) || nn < 0) continue
      if (sha !== '' && !/^[0-9a-f]{40}$/.test(sha)) continue
      nodes.push({ id, n: nn, sha1: sha })
    }
  }
  const entry: MergeVersionEntry = {
    n,
    at,
    mergedSha1,
    mergedBytes: Number(r.mergedBytes) || 0,
    docxSha1,
    docxBytes: Number(r.docxBytes) || 0,
    docxName,
    nodeCount: Number(r.nodeCount) || nodes.length,
    warnings: Array.isArray(r.warnings) ? r.warnings.map((x) => String(x)) : [],
    nodes,
    specSha1: typeof r.specSha1 === 'string' ? r.specSha1 : '',
  }
  if (typeof r.docBase === 'string' && r.docBase.trim() !== '') entry.docBase = r.docBase
  const sameAs = Number(r.sameAs)
  if (Number.isInteger(sameAs) && sameAs >= 1) entry.sameAs = sameAs
  const mediaSnapshots = parseMergeMediaSnapshots(r.mediaSnapshots)
  if (mediaSnapshots !== undefined) entry.mediaSnapshots = mediaSnapshots
  return entry
}

/** 读索引：文件不存在 = 空；坏条目跳过；按 n 升序 */
export function readMergeIndex(dialog: string): MergeIndex {
  const file = mergeIndexPath(dialog)
  if (!existsSync(file)) return { limit: MERGE_VERSION_LIMIT, versions: [] }
  let raw: unknown
  try { raw = JSON.parse(readFileSync(file, 'utf8')) } catch { return { limit: MERGE_VERSION_LIMIT, versions: [] } }
  const obj = raw != null && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {}
  const list = Array.isArray(obj.versions) ? obj.versions : []
  const byN = new Map<number, MergeVersionEntry>()
  for (const item of list) {
    const e = parseEntry(item)
    if (e != null) byN.set(e.n, e)
  }
  const limit = Number(obj.limit)
  return {
    limit: Number.isInteger(limit) && limit > 0 ? limit : MERGE_VERSION_LIMIT,
    versions: [...byN.values()].sort((a, b) => a.n - b.n),
  }
}

/** 严格读合稿索引（写路径用）：文件存在但解析失败时拒绝覆盖重置 n = 1 */
function readMergeIndexStrict(dialog: string): { ok: true; index: MergeIndex } | { ok: false; error: string } {
  const file = mergeIndexPath(dialog)
  if (!existsSync(file)) return { ok: true, index: { limit: MERGE_VERSION_LIMIT, versions: [] } }
  let raw: unknown
  try { raw = JSON.parse(readFileSync(file, 'utf8')) } catch (e) {
    return { ok: false, error: '合稿版本索引损坏（JSON 解析失败），拒绝覆盖重置：' + file + '（' + (e instanceof Error ? e.message : String(e)) + '）' }
  }
  if (raw == null || typeof raw !== 'object' || Array.isArray(raw) || !Array.isArray((raw as { versions?: unknown }).versions)) {
    return { ok: false, error: '合稿版本索引格式损坏（缺少 versions 数组），拒绝覆盖重置：' + file }
  }
  const obj = raw as Record<string, unknown>
  const byN = new Map<number, MergeVersionEntry>()
  for (const item of obj.versions as unknown[]) {
    const e = parseEntry(item)
    if (e != null) byN.set(e.n, e)
  }
  const limit = Number(obj.limit)
  return {
    ok: true,
    index: {
      limit: Number.isInteger(limit) && limit > 0 ? limit : MERGE_VERSION_LIMIT,
      versions: [...byN.values()].sort((a, b) => a.n - b.n),
    },
  }
}

/** 原子写索引（唯一 tmp + rename） */
export function writeMergeIndex(dialog: string, index: MergeIndex): void {
  const dir = mergeRoot(dialog)
  mkdirSync(dir, { recursive: true })
  const file = mergeIndexPath(dialog)
  writeFileAtomic(file, JSON.stringify({ limit: index.limit, versions: [...index.versions].sort((a, b) => a.n - b.n) }, null, 2), 'utf8')
}

/**
 * 被导入批次引用为基线的合稿版本：清理时绝不删
 * （导入索引在 A 批才建；文件不存在就是空集合）。
 */
function baselineRefs(dialog: string): Set<number> {
  const out = new Set<number>()
  const file = join(dialog, '_源', '导入方案', 'index.json')
  if (!existsSync(file)) return out
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as { imports?: unknown }
    const list = Array.isArray(raw.imports) ? raw.imports : []
    for (const item of list) {
      if (item == null || typeof item !== 'object') continue
      const b = Number((item as Record<string, unknown>).baseline)
      if (Number.isInteger(b) && b >= 1) out.add(b)
    }
  } catch { /* 坏索引按没有引用处理 */ }
  return out
}

/** 计算保留与淘汰列表；先不删目录，等 writeMergeIndex 落盘成功后再 rmSync 淘汰 */
function planPrune(
  dialog: string,
  versions: MergeVersionEntry[],
  limit: number,
  latest: number,
): { kept: MergeVersionEntry[]; evicted: MergeVersionEntry[] } {
  const keep = new Set<number>([latest, ...baselineRefs(dialog)])
  const kept = [...versions].sort((a, b) => a.n - b.n)
  const evicted: MergeVersionEntry[] = []
  while (kept.length > limit) {
    const oldest = kept.find((v) => !keep.has(v.n))
    if (oldest == null) break
    kept.splice(kept.indexOf(oldest), 1)
    evicted.push(oldest)
  }
  return { kept, evicted }
}

export interface ArchiveMergeInput {
  /** `_源/内容源/00_合稿.md` 的绝对路径 */
  mergedPath: string
  /** `_源/内容源/00_排版规格.json` 的绝对路径 */
  specPath: string
  /** 成品 docx 的绝对路径 */
  docxPath: string
  /** 成品 docx 相对项目根的路径（写进索引，供重出定位） */
  docxName: string
  board: Board
  warnings?: string[]
  docBase?: string
  now?: string
  limit?: number
}

export interface ArchiveMergeResult {
  ok: boolean
  n: number
  entry?: MergeVersionEntry
  error?: string
}

const fail = (error: string): ArchiveMergeResult => ({ ok: false, n: 0, error })

/**
 * 归档一版合稿（调用方在合稿成功回调里调；本身不抛）。
 *
 * 必需：合稿 md 存在且非空、spec 存在、docx 存在且 > 0 字节；缺一个就 ok:false。
 * 各节快照：只存"有产物、非图节点、非表单节点、未取消"的 task；缺产物的跳过（回退时也不写它）。
 */
export function archiveMergeVersion(dialog: string, input: ArchiveMergeInput): ArchiveMergeResult {
  let mergedBuf: Buffer
  let specBuf: Buffer
  let docxBuf: Buffer
  try {
    if (!existsSync(input.mergedPath)) return fail('合稿正文不存在：' + input.mergedPath)
    if (!existsSync(input.specPath)) return fail('排版规格不存在：' + input.specPath)
    if (!existsSync(input.docxPath)) return fail('成品 docx 不存在：' + input.docxPath)
    const docxStat = statSync(input.docxPath)
    if (!docxStat.isFile() || docxStat.size <= 0) return fail('成品 docx 是空文件：' + input.docxPath)
    mergedBuf = readFileSync(input.mergedPath)
    if (mergedBuf.toString('utf8').trim() === '') return fail('合稿正文是空的，不归档')
    specBuf = readFileSync(input.specPath)
    docxBuf = readFileSync(input.docxPath)
  } catch (e) {
    return fail('读合稿产物失败：' + (e instanceof Error ? e.message : String(e)))
  }

  const loadedIndex = readMergeIndexStrict(dialog)
  if (!loadedIndex.ok) return fail(loadedIndex.error)
  const index = loadedIndex.index
  const limit = Number.isInteger(input.limit) && (input.limit ?? 0) > 0 ? input.limit as number : index.limit
  const n = index.versions.reduce((m, v) => (v.n > m ? v.n : m), 0) + 1
  const at = input.now ?? new Date().toISOString()

  // 组成 + 各节快照 + 正文引用的项目内图片快照
  const nodes: MergeNodeRef[] = []
  const snapshots: Array<{ id: string; bytes: Buffer }> = []
  const seenMedia = new Set<string>()
  const mediaPlans: Array<{ rel: string; file: string; sha1: string; buf: Buffer }> = []
  const collectMediaFrom = (mdText: string, extraOutputs?: readonly string[]): void => {
    for (const item of collectExistingUnitMedia(dialog, mdText, extraOutputs)) {
      const rel = normalizeMergeMediaRel(item.rel)
      if (rel === '') continue
      const key = rel.toLowerCase()
      if (seenMedia.has(key)) continue
      try {
        const mBuf = readFileSync(item.abs)
        if (mBuf.length === 0) continue
        seenMedia.add(key)
        const mSha1 = sha1Of(mBuf)
        const rawExt = extname(rel).toLowerCase()
        const mExt = /^\.[a-z0-9]{1,10}$/.test(rawExt) ? rawExt : '.bin'
        const file = '媒体/m' + String(mediaPlans.length) + '_' + mSha1.slice(0, 8) + mExt
        mediaPlans.push({ rel, file, sha1: mSha1, buf: mBuf })
      } catch { /* 单张图读失败不挡整册归档 */ }
    }
  }
  for (const node of input.board.nodes) {
    if (node.type !== 'task') continue
    if (node.figure === true || node.form != null) continue
    if (node.status === 'canceled') continue
    const rel = (node.output ?? '').trim()
    if (rel === '') continue
    if (!isSafeVersionId(node.id)) continue
    const abs = outputAbs(dialog, rel)
    if (abs === '' || !existsSync(abs)) continue
    try {
      if (!statSync(abs).isFile()) continue
      const bytes = readFileSync(abs)
      if (bytes.toString('utf8').trim() === '') continue
      nodes.push({ id: node.id, n: node.outputVersion?.n ?? 0, sha1: sha1Of(bytes) })
      snapshots.push({ id: node.id, bytes })
      const extraOutputs = [
        ...(Array.isArray(node.figures) ? node.figures : []),
        ...(Array.isArray(node.products) ? node.products : []),
      ]
      collectMediaFrom(bytes.toString('utf8'), extraOutputs)
    } catch { /* 单节读失败不挡整册归档 */ }
  }
  collectMediaFrom(mergedBuf.toString('utf8'))

  const mergedSha1 = sha1Of(mergedBuf)
  const previous = [...index.versions].reverse().find((v) => v.mergedSha1 === mergedSha1)
  const entry: MergeVersionEntry = {
    n,
    at,
    mergedSha1,
    mergedBytes: mergedBuf.length,
    docxSha1: sha1Of(docxBuf),
    docxBytes: docxBuf.length,
    docxName: input.docxName,
    nodeCount: nodes.length,
    warnings: [...(input.warnings ?? [])],
    nodes,
    specSha1: sha1Of(specBuf),
  }
  if (input.docBase != null && input.docBase.trim() !== '') entry.docBase = input.docBase
  if (previous != null) entry.sameAs = previous.n
  if (mediaPlans.length > 0) {
    entry.mediaSnapshots = mediaPlans.map(({ rel, file, sha1 }) => ({ rel, file, sha1 }))
  }

  const dir = mergeDir(dialog, n)
  try {
    mkdirSync(join(dir, '节'), { recursive: true })
    writeFileSyncRetry(join(dir, '合稿.md'), mergedBuf)
    writeFileSyncRetry(join(dir, '排版规格.json'), specBuf)
    writeFileSyncRetry(join(dir, '成品.docx'), docxBuf)
    for (const s of snapshots) writeFileSyncRetry(mergeNodePath(dialog, n, s.id), s.bytes)
    if (mediaPlans.length > 0) {
      mkdirSync(join(dir, '媒体'), { recursive: true })
      for (const m of mediaPlans) writeFileSyncRetry(join(dir, m.file), m.buf)
    }
    writeFileSyncRetry(join(dir, 'meta.json'), JSON.stringify(entry, null, 2), 'utf8')
  } catch (e) {
    return fail('写合稿版本文件失败：' + (e instanceof Error ? e.message : String(e)))
  }

  const { kept, evicted } = planPrune(dialog, [...index.versions, entry], limit, n)
  try {
    writeMergeIndex(dialog, { limit, versions: kept })
  } catch (e) {
    return fail('写合稿版本索引失败：' + (e instanceof Error ? e.message : String(e)))
  }
  // F-29：先写索引成功再淘汰旧目录，避免索引写入失败却已删掉旧版本
  for (const old of evicted) {
    try { rmSync(mergeDir(dialog, old.n), { recursive: true, force: true }) } catch { /* 删不掉最多多占空间 */ }
  }
  return { ok: true, n, entry }
}

export interface MergeList {
  limit: number
  versions: MergeVersionEntry[]
}

/** 版本列表（新→旧），只读 */
export function listMergeVersions(dialog: string): MergeList {
  const index = readMergeIndex(dialog)
  return {
    limit: index.limit,
    versions: [...index.versions].sort((a, b) => b.n - a.n),
  }
}

export function findMergeVersion(dialog: string, n: number): MergeVersionEntry | null {
  return readMergeIndex(dialog).versions.find((v) => v.n === n) ?? null
}

export interface MergeVersionText {
  ok: true
  entry: MergeVersionEntry
  text: string
}
export interface MergeVersionFailure { ok: false; error: string }

/** 读某一版合稿正文 */
export function readMergeVersion(dialog: string, n: number): MergeVersionText | MergeVersionFailure {
  const entry = findMergeVersion(dialog, n)
  if (entry == null) return { ok: false, error: '合稿版本 v' + String(n) + ' 不存在' }
  const file = mergeMergedPath(dialog, n)
  if (!existsSync(file)) return { ok: false, error: '版本 v' + String(n) + ' 的合稿正文不在了：' + file }
  try {
    return { ok: true, entry, text: readFileSync(file, 'utf8') }
  } catch (e) {
    return { ok: false, error: '读版本 v' + String(n) + ' 失败：' + (e instanceof Error ? e.message : String(e)) }
  }
}

/** 读某一版里某一节的快照（整册回退用） */
export function readMergeNodeSnapshot(dialog: string, n: number, id: string): { ok: true; bytes: Buffer } | MergeVersionFailure {
  if (!isSafeVersionId(id)) return { ok: false, error: '节点 id 含非法字符：' + id }
  const file = mergeNodePath(dialog, n, id)
  if (!existsSync(file)) return { ok: false, error: '版本 v' + String(n) + ' 里没有节点 ' + id + ' 的快照' }
  try { return { ok: true, bytes: readFileSync(file) } } catch (e) {
    return { ok: false, error: '读快照失败：' + (e instanceof Error ? e.message : String(e)) }
  }
}

/** 成品 docx 在磁盘上的位置（相对路径 → 绝对；越界返回空串） */
export function mergeDocxAbs(dialog: string, entry: MergeVersionEntry): string {
  return outputAbs(dialog, entry.docxName)
}

/** 展示用：只取文件名 */
export const mergeDocxBaseName = (entry: MergeVersionEntry): string => basename(entry.docxName.replace(/\\/g, '/'))

/* ---------------- 整册回退（B2） ---------------- */

export interface MergeRestoreItem {
  id: string
  title: string
  action: 'write' | 'unchanged' | 'skip'
  reason?: string
}

export interface MergeRestoreResult {
  ok: boolean
  dryRun: boolean
  n: number
  items: MergeRestoreItem[]
  error?: string
}

/**
 * 把某一版合稿的各节快照写回节点（整册回退）。
 *
 * - `dryRun:true` 只算"会写哪些节、哪些没变/跳过"，不写盘、不建版本；
 * - 真跑：写产物 → `archiveVersion(..., 'restore')`（新建版本 + 取消确认）；
 * - 正在生成（doing）的节点跳过，不跟写手抢文件；
 * - 节点已被删/快照缺失/产物路径越界 → 逐项 skip 并给原因，不静默。
 *
 * 只改内存里的 node（archiveVersion 会写 outputVersion/confirmed）；落盘由调用方 save。
 */
export function restoreMergeVersion(
  dialog: string,
  n: number,
  board: Board,
  opts: { dryRun?: boolean; onlyUnitIds?: readonly string[] } = {},
): MergeRestoreResult {
  const dryRun = opts.dryRun === true
  const entry = findMergeVersion(dialog, n)
  if (entry == null) return { ok: false, dryRun, n, items: [], error: '合稿版本 v' + String(n) + ' 不存在' }

  const onlySet = Array.isArray(opts.onlyUnitIds) && opts.onlyUnitIds.length > 0
    ? new Set(opts.onlyUnitIds.map((x) => String(x ?? '').trim()).filter((x) => x !== ''))
    : null
  const targetRefs = onlySet != null
    ? entry.nodes.filter((ref) => onlySet.has(ref.id))
    : entry.nodes

  // 若指定了子集节点，仅提取子集节点正文及附图涉及的媒体路径，避免覆写未选节点的媒体
  let allowedMediaKeys: Set<string> | null = null
  if (onlySet != null) {
    allowedMediaKeys = new Set<string>()
    for (const ref of targetRefs) {
      const node = board.nodes.find((x) => x.id === ref.id)
      if (node == null || node.type !== 'task' || node.figure === true || node.form != null || node.status === 'doing') continue
      const snap = readMergeNodeSnapshot(dialog, n, ref.id)
      if (!snap.ok) continue
      const rawRels = [
        ...extractMarkdownImageRels(snap.bytes.toString('utf8')),
        ...(Array.isArray(node.figures) ? node.figures : []),
        ...(Array.isArray(node.products) ? node.products : []),
      ]
      for (const rawRel of rawRels) {
        const normRel = normalizeMergeMediaRel(rawRel)
        if (normRel !== '') allowedMediaKeys.add(normRel.toLowerCase())
      }
    }
  }

  // 预读本版合稿关联的媒体快照（先核验路径边界与快照文件，再记录改前 prevBuf 供失败回滚与节点 archiveVersion 补存）
  interface MergeMediaPlan {
    rel: string
    mediaAbs: string
    snapBuf: Buffer
    prevBuf: Buffer | null
    changed: boolean
  }
  const vDir = mergeDir(dialog, n)
  const dialogRoot = resolve(dialog)
  const mediaPlans: MergeMediaPlan[] = []
  const mediaByKey = new Map<string, MergeMediaPlan>()
  for (const ms of entry.mediaSnapshots ?? []) {
    const rel = normalizeMergeMediaRel(ms.rel)
    if (rel === '') continue
    if (allowedMediaKeys != null && !allowedMediaKeys.has(rel.toLowerCase())) continue
    const mediaAbs = resolve(dialogRoot, rel)
    if (!isInside(dialogRoot, mediaAbs) || mediaAbs === dialogRoot) continue
    const snapAbs = resolve(vDir, ms.file)
    if (!isInside(vDir, snapAbs) || !existsSync(snapAbs)) continue
    let snapBuf: Buffer
    try {
      if (!statSync(snapAbs).isFile()) continue
      snapBuf = readFileSync(snapAbs)
      if (snapBuf.length === 0) continue
    } catch { continue }
    let prevBuf: Buffer | null = null
    try {
      if (existsSync(mediaAbs) && statSync(mediaAbs).isFile()) prevBuf = readFileSync(mediaAbs)
    } catch { prevBuf = null }
    const changed = prevBuf == null || sha1Of(prevBuf) !== sha1Of(snapBuf)
    const plan: MergeMediaPlan = { rel, mediaAbs, snapBuf, prevBuf, changed }
    mediaPlans.push(plan)
    mediaByKey.set(rel.toLowerCase(), plan)
  }

  // 非预演：先将合稿版本关联的历史插图原子写回磁盘；任一写入失败即全量回滚已写媒体
  const prevMediaBuffers = new Map<string, Buffer>()
  if (!dryRun && mediaPlans.length > 0) {
    const writtenMedia: Array<{ mediaAbs: string; prevBuf: Buffer | null }> = []
    try {
      for (const mp of mediaPlans) {
        if (mp.prevBuf != null && mp.prevBuf.length > 0) prevMediaBuffers.set(mp.rel, mp.prevBuf)
        if (!mp.changed) continue
        mkdirSync(dirnameOf(mp.mediaAbs), { recursive: true })
        writeFileAtomic(mp.mediaAbs, mp.snapBuf)
        writtenMedia.push({ mediaAbs: mp.mediaAbs, prevBuf: mp.prevBuf })
      }
    } catch (e) {
      for (const wm of writtenMedia) {
        try {
          if (wm.prevBuf != null) writeFileAtomic(wm.mediaAbs, wm.prevBuf)
          else rmSync(wm.mediaAbs, { force: true })
        } catch { /* 尽力还原 */ }
      }
      return { ok: false, dryRun, n, items: [], error: '还原合稿版本媒体快照失败：' + (e instanceof Error ? e.message : String(e)) }
    }
  }

  const items: MergeRestoreItem[] = []
  for (const ref of targetRefs) {
    const node = board.nodes.find((x) => x.id === ref.id)
    if (node == null) { items.push({ id: ref.id, title: '', action: 'skip', reason: '节点已不存在' }); continue }
    const base = { id: node.id, title: node.title }
    if (node.type !== 'task') { items.push({ ...base, action: 'skip', reason: '模块没有正文' }); continue }
    if (node.figure === true || node.form != null) { items.push({ ...base, action: 'skip', reason: '图/表单节点不回退' }); continue }
    if (node.status === 'doing') { items.push({ ...base, action: 'skip', reason: '正在生成中，等结算后再回退' }); continue }
    const snap = readMergeNodeSnapshot(dialog, n, ref.id)
    if (!snap.ok) { items.push({ ...base, action: 'skip', reason: snap.error }); continue }
    const abs = outputAbs(dialog, node.output)
    if (abs === '') { items.push({ ...base, action: 'skip', reason: '产物路径为空或越界' }); continue }
    let current: Buffer | null = null
    try { if (existsSync(abs)) current = readFileSync(abs) } catch { current = null }

    const nodeMediaPlans: MergeMediaPlan[] = []
    if (mediaByKey.size > 0) {
      const seenNodeMedia = new Set<string>()
      const rawRels = [
        ...extractMarkdownImageRels(snap.bytes.toString('utf8')),
        ...(Array.isArray(node.figures) ? node.figures : []),
        ...(Array.isArray(node.products) ? node.products : []),
      ]
      for (const rawRel of rawRels) {
        const normRel = normalizeMergeMediaRel(rawRel)
        if (normRel === '') continue
        const key = normRel.toLowerCase()
        if (seenNodeMedia.has(key)) continue
        const hit = mediaByKey.get(key)
        if (hit != null) {
          seenNodeMedia.add(key)
          nodeMediaPlans.push(hit)
        }
      }
    }
    const mdChanged = current == null || sha1Of(current) !== sha1Of(snap.bytes)
    const mediaChanged = nodeMediaPlans.some((mp) => mp.changed)
    if (!mdChanged && !mediaChanged) {
      items.push({ ...base, action: 'unchanged' })
      continue
    }
    if (dryRun) { items.push({ ...base, action: 'write' }); continue }
    try {
      mkdirSync(dirnameOf(abs), { recursive: true })
      writeFileAtomic(abs, snap.bytes)
    } catch (e) {
      items.push({ ...base, action: 'skip', reason: '写产物失败：' + (e instanceof Error ? e.message : String(e)) })
      continue
    }
    const mediaChanges: MediaChangeInput[] = nodeMediaPlans.map((mp) => ({
      rel: mp.rel,
      prevBuf: mp.prevBuf,
      nextBuf: mp.snapBuf,
    }))
    const arch = archiveVersion(dialog, node, 'restore', node.attempts ?? 0, {
      force: true,
      ...(mediaChanges.length > 0 ? { mediaChanges } : {}),
      ...(prevMediaBuffers.size > 0 ? { prevMediaBuffers } : {}),
    })
    if (!arch.ok) {
      try {
        if (current != null) writeFileAtomic(abs, current)
        else rmSync(abs, { force: true })
      } catch { /* 尽力还原 */ }
      items.push({ ...base, action: 'skip', reason: '已写回但归档版本失败：' + String(arch.error) })
      continue
    }
    node.updatedAt = new Date().toISOString()
    items.push({ ...base, action: 'write' })
  }
  return { ok: true, dryRun, n, items }
}

/** 目录名（避免为了 dirname 再引一个 node:path 名字，保持本文件依赖清晰） */
function dirnameOf(file: string): string {
  const i = Math.max(file.lastIndexOf('/'), file.lastIndexOf('\\'))
  return i <= 0 ? '.' : file.slice(0, i)
}
