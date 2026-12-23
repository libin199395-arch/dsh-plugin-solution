/**
 * 生成内容版本（v0.21.0，老板拍板）。
 *
 * 语义（别改）：
 *  1. **每节点独立版本目录**：`<对话>/_源/内容源/节/.versions/<节点id>/v<N>_<sha8>.md`，文件内容 = 该版产物原文；
 *     同目录 `index.json` 记元数据。版本号 N 从 1 单调递增，**回滚也是新建一版**（绝不改写旧版）。
 *  2. 去重看**内容**：新内容 sha1 与当前版本相同 → 不新建版本，attempt/at 都不动（调用方只在事件里记"内容未变"）。
 *  3. 上限 30：超了删最旧的，但**绝不删**当前版本、`confirmedVersion` 指向的版本、
 *     或被 `lastReject.prevOutput` 引用（同内容）的版本。
 *  4. 归档成功即更新板子指针 `outputVersion`，并取消确认（`confirmed=false`、
 *     `confirmedVersion=undefined`）——重生成必须重新确认；
 *     `reconfirm='content'` 只在这一版**取代了人签过的那一版**时才写（v0.24.2），
 *     从没签过的节点写 `'none'`（它是「待确认」，不是「待重确认」）。
 *     唯一例外是「懒补 v1」：产物早就在、只是没版本链，补 v1 不该把人已确认的状态打掉。
 *
 * 纯文件 I/O，不碰路由、不落板子（板子由调用方 save），与 store/materials 的分工一致。
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { writeFileAtomic, writeFileSyncRetry } from './fsretry.js'
import { dirname, extname, join, resolve } from 'node:path'
import type { Board, Unit, UpstreamRef } from './schema.js'
import { outputAbs, withinDialog } from './artifact.js'
import { collectExistingUnitMedia, extractMarkdownImageRels } from './editmedia.js'

/** 每节点最多保留的版本数（老板拍板：30） */
export const VERSION_LIMIT = 30

/** 版本修改备注上限字数 */
export const VERSION_NOTE_MAX_LEN = 500

/** 项目「文档封面」在统一版本管理体系中的固定虚拟节点 ID */
export const COVER_VERSION_UNIT_ID = '__project_cover__'

/** 判断节点 ID 是否指向项目「文档封面」虚拟版本项 */
export function isCoverVersionUnitId(id: string): boolean {
  return String(id ?? '').trim() === COVER_VERSION_UNIT_ID
}

const COVER_VERSION_ALIAS_SET = new Set([
  COVER_VERSION_UNIT_ID,
  'cover',
  '封面',
  '文档封面',
  '项目封面',
])

/** 判断用户或助手传入的节点标识/别名是否指向项目「文档封面」 */
export function isCoverVersionAlias(query: string): boolean {
  const clean = String(query ?? '').trim().toLowerCase()
  return clean !== '' && COVER_VERSION_ALIAS_SET.has(clean)
}

export const VERSION_OUTCOMES = ['ok', 'check', 'restore', 'manual', 'ai', 'import'] as const
export type VersionOutcome = (typeof VERSION_OUTCOMES)[number]

/** 规范化版本修改备注：去首尾空白、截断上限 500 字；空串返回 undefined（不落盘字段） */
export function normalizeVersionNote(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  const trimmed = raw.trim()
  if (trimmed === '') return undefined
  const clipped = trimmed.length > VERSION_NOTE_MAX_LEN ? trimmed.slice(0, VERSION_NOTE_MAX_LEN).trim() : trimmed
  return clipped === '' ? undefined : clipped
}

/** 版本关联的轻量媒体快照（如正文中引用的 SVG/图片） */
export interface VersionMediaSnapshot {
  /** 项目内相对路径（正斜杠，如 `_源/图/demo.svg`） */
  rel: string
  /** 快照文件名（同目录，v<N>_m<idx>_<sha8>.<ext>） */
  file: string
  /** 该媒体快照 sha1（40 位小写十六进制） */
  sha1: string
}

/** 归档版本时附带的媒体变更输入 */
export interface MediaChangeInput {
  /** 项目内相对路径（正斜杠） */
  rel: string
  /** 改图前磁盘上的旧字节（补存到上一版，保证回滚时可还原） */
  prevBuf?: Buffer | null
  /** 改图后的新字节 */
  nextBuf: Buffer
}

/** 版本关联的表单结构化真值快照（.plan-board/form-values/<id>.json） */
export interface VersionFormSnapshot {
  /** 快照文件名（同目录，v<N>_form_<sha8>.json） */
  file: string
  /** 该表单 JSON 快照 sha1（40 位小写十六进制） */
  sha1: string
}

/** 归档版本时附带的表单 JSON 快照变更输入 */
export interface FormChangeInput {
  /** 提交/回滚前磁盘上的旧表单 JSON 字节（若当前版本缺 formSnapshot，补存到上一版以便回滚） */
  prevBuf?: Buffer | null
  /** 提交/回滚后的新表单 JSON 字节 */
  nextBuf: Buffer
}

/** index.json 里的一条版本记录 */
export interface VersionEntry {
  /** 版本号，从 1 单调递增 */
  n: number
  /** 该版内容 sha1（40 位小写十六进制） */
  sha1: string
  /** 字节数 */
  bytes: number
  /** 归档时刻（ISO） */
  at: string
  /** 归档时的尝试次数（取节点 attempts） */
  attempt: number
  /** ok=AI生成 / ai=AI改 / manual=人工改 / import=导入 / restore=回滚 / check=判定 */
  outcome: VersionOutcome
  /** 版本文件名（同目录，v<N>_<sha8>.md） */
  file: string
  /** R5：本次生成读到的上游版本（缺省 = 不是读上游生成 / 人工保存 / 回滚） */
  upstream?: UpstreamRef[]
  /** 版本修改备注（选填，≤500 字；缺省 = 无备注） */
  note?: string
  /** 本版关联的媒体快照（缺省 = 无媒体快照，100% 兼容旧 index.json） */
  mediaSnapshots?: VersionMediaSnapshot[]
  /** 本版关联的表单结构化真值快照（缺省 = 无表单快照，100% 兼容旧 index.json） */
  formSnapshot?: VersionFormSnapshot
}

export interface VersionIndex {
  versions: VersionEntry[]
}

export interface ArchiveResult {
  ok: boolean
  /** 新建的版本号；unchanged=true 时是当前版本号 */
  n: number
  sha1: string
  bytes: number
  at: string
  /** true = 内容与当前版本相同，没有新建版本 */
  unchanged: boolean
  /** 本次因上限 30 被删掉的版本号 */
  pruned: number[]
  error?: string
}

export interface ArchiveOptions {
  clearConfirm?: boolean
  now?: string
  force?: boolean
  /** R5：本次生成读到的上游版本；不传 = 不是读上游生成（人工保存/回滚），清空 upstream */
  upstream?: UpstreamRef[]
  /** 版本修改备注（选填，≤500 字；空串不落盘） */
  note?: string
  /** 本次归档关联的媒体变更（改图归档 / 回滚还原用） */
  mediaChanges?: MediaChangeInput[]
  /** 写手/脚本覆写磁盘图片前提前拍下的旧图字节（供 current 缺少快照时自动抢救补存） */
  prevMediaBuffers?: ReadonlyMap<string, Buffer> | ReadonlyArray<{ rel: string; buf: Buffer }>
  /** 本次归档关联的表单结构化 JSON 变更（表单提交 / 回滚还原用） */
  formChange?: FormChangeInput
}

/** 版本链根目录（固定落在「内容源/节」下，与产物具体位置无关） */
export const versionsRoot = (dialog: string): string => join(dialog, '_源', '内容源', '节', '.versions')

/**
 * 节点 id 能不能直接当目录名（与 instruction.ts 的 isSafeInstructionId 同一套规则）。
 * 为什么还要判：节点 id 是手改板子能塞进去的，带 `\ / ..` 会把版本目录写到节目录之外。
 */
export function isSafeVersionId(id: string): boolean {
  if (id === '' || id === '.' || id === '..') return false
  if (/[\\/:*?"<>|\u0000-\u001f]/.test(id)) return false
  // Windows 不允许文件名以点或空格结尾（`s001.` / `s001 ` 会变成另一个名字）
  return !/[. ]$/.test(id)
}

export function versionsDir(dialog: string, id: string): string {
  return join(versionsRoot(dialog), id)
}

export function versionsIndexPath(dialog: string, id: string): string {
  return join(versionsDir(dialog, id), 'index.json')
}

export function versionFilePath(dialog: string, id: string, entry: Pick<VersionEntry, 'file'>): string {
  return join(versionsDir(dialog, id), entry.file)
}

/** 判断产物是否为文件类节点（非 .md/.markdown/.txt），口径与前端 outIsPlainText 保持一致 */
export function isFileArtifactOutput(output: string | undefined): boolean {
  const s = (output ?? '').trim()
  return s !== '' && !/\.(md|markdown|txt)$/i.test(s)
}

/** 版本文件名是否是我们自己写的形状（读索引时挡越界与手写脏值；兼容老 .md 与新真实扩展名） */
const FILE_RE = /^v\d+_[0-9a-f]{8}\.[a-z0-9]{1,10}$/i

/** 媒体快照文件名白名单（防越界与手写脏值：v<N>_m<idx>_<sha8>.<ext>） */
const MEDIA_FILE_RE = /^v\d+_m\d+_[0-9a-f]{8}\.[a-z0-9]{1,10}$/i

/** 表单真值快照文件名白名单（防越界与手写脏值：v<N>_form_<sha8>.json） */
const FORM_FILE_RE = /^v\d+_form_[0-9a-f]{8}\.json$/i

const sha1Of = (buf: Buffer): string => createHash('sha1').update(buf).digest('hex')

/** 表单节点结构化真值 JSON 路径（与 form.ts formValuesFile 同口径） */
function formValuesAbs(dialog: string, id: string): string {
  return join(dialog, '.plan-board', 'form-values', id + '.json')
}

/** 规范化媒体项目内相对路径；含越界段或绝对路径返回空串 */
function normalizeMediaRel(raw: string): string {
  const s = raw.trim().replace(/\\/g, '/').replace(/^\.\//, '')
  if (s === '' || s.startsWith('/') || /^[a-zA-Z]:/.test(s) || /[\u0000-\u001f]/.test(s)) return ''
  const parts = s.split('/')
  if (parts.some((p) => p === '' || p === '.' || p === '..')) return ''
  return parts.join('/')
}

function mediaExtOf(rel: string): string {
  const rawExt = extname(rel).toLowerCase()
  return /^\.[a-z0-9]{1,10}$/.test(rawExt) ? rawExt : '.bin'
}

function unitExtraOutputs(node: Pick<Unit, 'figures' | 'products'>): string[] {
  return [
    ...(Array.isArray(node.figures) ? node.figures : []),
    ...(Array.isArray(node.products) ? node.products : []),
  ]
}

function normalizePrevMediaBuffers(
  raw?: ArchiveOptions['prevMediaBuffers'],
): Map<string, { rel: string; buf: Buffer }> {
  const out = new Map<string, { rel: string; buf: Buffer }>()
  if (raw == null) return out
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (item == null || item.buf == null || item.buf.length === 0) continue
      const rel = normalizeMediaRel(item.rel)
      if (rel === '') continue
      out.set(rel.toLowerCase(), { rel, buf: item.buf })
    }
    return out
  }
  const mapLike = raw as ReadonlyMap<string, Buffer>
  for (const [rawRel, buf] of mapLike.entries()) {
    if (buf == null || buf.length === 0) continue
    const rel = normalizeMediaRel(rawRel)
    if (rel === '') continue
    out.set(rel.toLowerCase(), { rel, buf })
  }
  return out
}

function findMediaSnapByRel(
  snaps: VersionMediaSnapshot[] | undefined,
  rel: string,
): VersionMediaSnapshot | undefined {
  if (snaps == null || snaps.length === 0) return undefined
  const key = normalizeMediaRel(rel).toLowerCase()
  if (key === '') return undefined
  return snaps.find((s) => normalizeMediaRel(s.rel).toLowerCase() === key)
}

/** 媒体快照安全解析：仅保留合法条目，100% 向后兼容旧 index.json */
function parseMediaSnapshots(raw: unknown): VersionMediaSnapshot[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const out: VersionMediaSnapshot[] = []
  for (const item of raw) {
    if (item == null || typeof item !== 'object' || Array.isArray(item)) continue
    const r = item as Record<string, unknown>
    const rel = typeof r.rel === 'string' ? normalizeMediaRel(r.rel) : ''
    const file = typeof r.file === 'string' ? r.file.trim() : ''
    const sha1 = typeof r.sha1 === 'string' ? r.sha1.trim().toLowerCase() : ''
    if (rel === '' || !MEDIA_FILE_RE.test(file) || !/^[0-9a-f]{8,40}$/.test(sha1)) continue
    out.push({ rel, file, sha1 })
  }
  return out.length > 0 ? out : undefined
}

/** 表单真值快照安全解析：文件名不合规或 sha1 非法直接忽略，100% 向后兼容旧 index.json */
function parseFormSnapshot(raw: unknown): VersionFormSnapshot | undefined {
  if (raw == null || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const r = raw as Record<string, unknown>
  const file = typeof r.file === 'string' ? r.file.trim() : ''
  const sha1 = typeof r.sha1 === 'string' ? r.sha1.trim().toLowerCase() : ''
  if (!FORM_FILE_RE.test(file) || !/^[0-9a-f]{8,40}$/.test(sha1)) return undefined
  return { file, sha1 }
}

/** 上游指纹的严格解析：id 非空、n ≥0 整数、sha1 40hex 或空串；任何一条坏了整段丢弃 */
function parseUpstream(raw: unknown): UpstreamRef[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const out: UpstreamRef[] = []
  for (const item of raw) {
    if (item == null || typeof item !== 'object' || Array.isArray(item)) return undefined
    const r = item as Record<string, unknown>
    const id = typeof r.id === 'string' ? r.id : ''
    if (id.trim() === '') return undefined
    const n = Number(r.n)
    if (!Number.isInteger(n) || n < 0) return undefined
    const sha1 = typeof r.sha1 === 'string' ? r.sha1 : ''
    if (sha1 !== '' && !/^[0-9a-f]{40}$/.test(sha1)) return undefined
    out.push({ id, n, sha1 })
  }
  return out
}

/** 版号/时间/字节的宽松解析：索引是我们写的，坏一条不该让整个面板读不出历史 */
function parseEntry(raw: unknown): VersionEntry | null {
  if (raw == null || typeof raw !== 'object' || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  const n = Number(r.n)
  const sha1 = typeof r.sha1 === 'string' ? r.sha1.trim().toLowerCase() : ''
  const bytes = Number(r.bytes)
  const at = typeof r.at === 'string' ? r.at.trim() : ''
  const attempt = Number(r.attempt)
  const outcome = typeof r.outcome === 'string' ? r.outcome : ''
  const file = typeof r.file === 'string' ? r.file : ''
  if (!Number.isInteger(n) || n < 1) return null
  if (!/^[0-9a-f]{8,40}$/.test(sha1)) return null
  if (!Number.isInteger(bytes) || bytes < 0) return null
  if (at === '') return null
  if (!Number.isInteger(attempt) || attempt < 0) return null
  if (!(VERSION_OUTCOMES as readonly string[]).includes(outcome)) return null
  if (!FILE_RE.test(file)) return null
  const entry: VersionEntry = { n, sha1, bytes, at, attempt, outcome: outcome as VersionOutcome, file }
  const upstream = parseUpstream(r.upstream)
  if (upstream !== undefined) entry.upstream = upstream
  const note = normalizeVersionNote(r.note)
  if (note !== undefined) entry.note = note
  const mediaSnapshots = parseMediaSnapshots(r.mediaSnapshots)
  if (mediaSnapshots !== undefined) entry.mediaSnapshots = mediaSnapshots
  const formSnapshot = parseFormSnapshot(r.formSnapshot)
  if (formSnapshot !== undefined) entry.formSnapshot = formSnapshot
  return entry
}

/**
 * 读版本索引：文件不存在 = 空链；坏条目跳过（版本链是磁盘真值，不能因为一行坏 JSON 就整个读不出）。
 * 按 n 升序返回，重复的 n 只留后写的那个。
 */
export function readVersionIndex(dialog: string, id: string): VersionIndex {
  const file = versionsIndexPath(dialog, id)
  if (!existsSync(file)) return { versions: [] }
  let raw: unknown
  try { raw = JSON.parse(readFileSync(file, 'utf8')) } catch { return { versions: [] } }
  const list = raw != null && typeof raw === 'object' && Array.isArray((raw as { versions?: unknown[] }).versions)
    ? (raw as { versions: unknown[] }).versions
    : []
  const byN = new Map<number, VersionEntry>()
  for (const item of list) {
    const e = parseEntry(item)
    // 文件真不在了的条目：保留（历史记录不该凭空消失），读正文时再报 404
    if (e != null) byN.set(e.n, e)
  }
  return { versions: [...byN.values()].sort((a, b) => a.n - b.n) }
}

/** 严格读索引（写路径用）：文件存在但解析失败时拒绝覆盖重置 n = 1 */
function readVersionIndexStrict(dialog: string, id: string): { ok: true; index: VersionIndex } | { ok: false; error: string } {
  const file = versionsIndexPath(dialog, id)
  if (!existsSync(file)) return { ok: true, index: { versions: [] } }
  let raw: unknown
  try { raw = JSON.parse(readFileSync(file, 'utf8')) } catch (e) {
    return { ok: false, error: '版本索引损坏（JSON 解析失败），拒绝覆盖重置：' + file + '（' + (e instanceof Error ? e.message : String(e)) + '）' }
  }
  if (raw == null || typeof raw !== 'object' || Array.isArray(raw) || !Array.isArray((raw as { versions?: unknown }).versions)) {
    return { ok: false, error: '版本索引格式损坏（缺少 versions 数组），拒绝覆盖重置：' + file }
  }
  const byN = new Map<number, VersionEntry>()
  for (const item of (raw as { versions: unknown[] }).versions) {
    const e = parseEntry(item)
    if (e != null) byN.set(e.n, e)
  }
  return { ok: true, index: { versions: [...byN.values()].sort((a, b) => a.n - b.n) } }
}

/** 原子写索引（唯一 tmp + rename），避免半截 JSON 让历史整段读不出 */
export function writeVersionIndex(dialog: string, id: string, index: VersionIndex): void {
  const dir = versionsDir(dialog, id)
  mkdirSync(dir, { recursive: true })
  const file = versionsIndexPath(dialog, id)
  const body = JSON.stringify({ versions: [...index.versions].sort((a, b) => a.n - b.n) }, null, 2)
  writeFileAtomic(file, body, 'utf8')
}

/** 当前版本号：指针优先，指针不在链上就退回链上最大值（自愈，不编数） */
function currentOf(node: Unit, versions: VersionEntry[]): number {
  const n = node.outputVersion?.n
  if (typeof n === 'number' && versions.some((v) => v.n === n)) return n
  return versions.reduce((m, v) => (v.n > m ? v.n : m), 0)
}

/**
 * 上限 30 的保留集合：
 *  - 当前版本（本次新写的）；
 *  - 已确认版本（确认时锁定的那版）；
 *  - `lastReject.prevOutput` 引用的版本 —— 路径相同，或内容 sha1 相同（prev/ 里是副本，路径不一样）。
 */
function protectedNs(dialog: string, id: string, versions: VersionEntry[], currentN: number, node: Unit): Set<number> {
  const keep = new Set<number>()
  if (currentN > 0) keep.add(currentN)
  const confirmed = node.confirmedVersion
  if (typeof confirmed === 'number' && Number.isInteger(confirmed) && confirmed > 0) keep.add(confirmed)

  const prev = String(node.lastReject?.prevOutput ?? '')
  if (prev !== '') {
    const norm = (p: string): string => (process.platform === 'win32' ? p.toLowerCase() : p).replace(/\\/g, '/')
    let prevSha = ''
    try { if (existsSync(prev) && statSync(prev).isFile()) prevSha = sha1Of(readFileSync(prev)) } catch { prevSha = '' }
    for (const v of versions) {
      if (norm(versionFilePath(dialog, id, v)) === norm(prev)) { keep.add(v.n); continue }
      if (prevSha !== '' && v.sha1 === prevSha) keep.add(v.n)
    }
  }
  return keep
}

/** 从最旧的开始删，直到 ≤ 上限；protected 里的一个都不动（极端情况下允许超过上限） */
function pruneToLimit(versions: VersionEntry[], keep: Set<number>): { kept: VersionEntry[]; pruned: VersionEntry[] } {
  const kept = [...versions].sort((a, b) => a.n - b.n)
  const pruned: VersionEntry[] = []
  while (kept.length > VERSION_LIMIT) {
    const oldest = kept.find((v) => !keep.has(v.n))
    if (oldest == null) break // 全是被保护的版本：宁可超上限，也不删
    kept.splice(kept.indexOf(oldest), 1)
    pruned.push(oldest)
  }
  return { kept, pruned }
}

/** 板子上的产物绝对路径（空串 = 没声明） */
function artifactOf(dialog: string, node: Unit): string {
  return outputAbs(dialog, node.output)
}

/**
 * 把节点当前产物归档成一个新版本，并更新 `node.outputVersion`。
 *
 * - 内容与当前版本相同 → `unchanged:true`，不新建、不动指针的 attempt/at；
 *   `force:true` 时跳过这条去重（**只给回滚用**：产物先前被外部改过、回滚成"当前版本的内容"，
 *   这是一次人明确要求的内容变更，必须留下新版本，不能因为和当前版本同 sha 就不记）；
 * - 产物不存在 / 节点 id 非法 → `ok:false`（调用方决定报错口径，这里不抛）；
 * - `clearConfirm !== false`（默认）→ 顺带取消确认：内容变了，确认状态必须失效。
 *
 * 注意：本函数只改内存里的 node；落盘（save）由调用方在同一把项目锁里完成。
 */
export function archiveVersion(
  dialog: string,
  node: Unit,
  outcome: VersionOutcome,
  attempt: number,
  upstream?: UpstreamRef[],
): ArchiveResult
export function archiveVersion(
  dialog: string,
  node: Unit,
  outcome: VersionOutcome,
  attempt: number,
  opts?: ArchiveOptions,
  upstream?: UpstreamRef[],
): ArchiveResult
export function archiveVersion(
  dialog: string,
  node: Unit,
  outcome: VersionOutcome,
  attempt: number,
  fifth: ArchiveOptions | UpstreamRef[] = {},
  sixth?: UpstreamRef[],
): ArchiveResult {
  // 第 5 参两种用法都认：上游数组（R5 口径）或旧的 opts 对象（兼容既有调用方）
  const opts: ArchiveOptions = Array.isArray(fifth) ? {} : fifth
  const upstream = Array.isArray(fifth) ? fifth : (sixth ?? opts.upstream)
  const cloneRefs = (refs: UpstreamRef[] | undefined): UpstreamRef[] | undefined =>
    refs === undefined ? undefined : refs.map((ref) => ({ id: ref.id, n: ref.n, sha1: ref.sha1 }))
  const fail = (error: string): ArchiveResult => ({ ok: false, n: 0, sha1: '', bytes: 0, at: '', unchanged: false, pruned: [], error })

  if (!isSafeVersionId(node.id)) return fail('节点 id 含路径分隔符或非法字符，不能当版本目录名：' + node.id)
  const abs = artifactOf(dialog, node)
  if (abs === '') return fail('节点没有声明产物路径（output），不能归档版本')
  if (!existsSync(abs)) return fail('产物不存在，不能归档版本：' + abs)
  let buf: Buffer
  try {
    if (!statSync(abs).isFile()) return fail('产物路径不是文件：' + abs)
    buf = readFileSync(abs)
  } catch (e) {
    return fail('读产物失败：' + (e instanceof Error ? e.message : String(e)))
  }
  const sha1 = sha1Of(buf)
  const loadedIndex = readVersionIndexStrict(dialog, node.id)
  if (!loadedIndex.ok) return fail(loadedIndex.error)
  const index = loadedIndex.index
  const currentN = currentOf(node, index.versions)
  const current = index.versions.find((v) => v.n === currentN)

  const prevMediaMap = normalizePrevMediaBuffers(opts.prevMediaBuffers)
  const mergedMediaByKey = new Map<string, MediaChangeInput>()
  const mergedMediaOrder: string[] = []
  const putMergedMedia = (mc: MediaChangeInput): void => {
    const rel = normalizeMediaRel(mc.rel)
    if (rel === '' || mc.nextBuf == null || mc.nextBuf.length === 0) return
    const key = rel.toLowerCase()
    const prevHit = prevMediaMap.get(key)
    const prevBuf = mc.prevBuf != null && mc.prevBuf.length > 0 ? mc.prevBuf : prevHit?.buf
    if (!mergedMediaByKey.has(key)) mergedMediaOrder.push(key)
    mergedMediaByKey.set(key, { rel, prevBuf, nextBuf: mc.nextBuf })
  }

  // 文本类产物自动抓取正文中引用的项目内图片（与节点附属产物），保证重生成覆写同名图时每版独立留存快照
  if (!isFileArtifactOutput(node.output)) {
    const autoMedia = collectExistingUnitMedia(dialog, buf.toString('utf8'), unitExtraOutputs(node))
    for (const item of autoMedia) {
      try {
        const nextBuf = readFileSync(item.abs)
        if (nextBuf.length > 0) putMergedMedia({ rel: item.rel, nextBuf })
      } catch { /* 读不到单张图不阻断主产物归档 */ }
    }
  }
  // 显式传入的 mediaChanges 优先级高于自动抓取（且保留本次改动但新正文已不引用的旧图）
  for (const mc of opts.mediaChanges ?? []) putMergedMedia(mc)
  const mergedMedia: MediaChangeInput[] = mergedMediaOrder
    .map((k) => mergedMediaByKey.get(k))
    .filter((x): x is MediaChangeInput => x != null)

  const dir = versionsDir(dialog, node.id)
  if (opts.force !== true && current != null && current.sha1 === sha1) {
    // 检查本版合并后的全部引用媒体是否与 current.mediaSnapshots 完全一致；
    // 若重画了同名图（即使 .md 文本一字未改），必须新建版本记录新旧图快照，不得走 unchanged 早退。
    let mediaChanged = false
    const backfillUnchanged: Array<{ rel: string; buf: Buffer }> = []
    for (const mc of mergedMedia) {
      const nextSha = sha1Of(mc.nextBuf)
      const curSnap = findMediaSnapByRel(current.mediaSnapshots, mc.rel)
      if (curSnap != null) {
        if (curSnap.sha1 !== nextSha) {
          mediaChanged = true
          break
        }
      } else if (mc.prevBuf != null && mc.prevBuf.length > 0 && sha1Of(mc.prevBuf) === nextSha) {
        backfillUnchanged.push({ rel: mc.rel, buf: mc.nextBuf })
      } else {
        mediaChanged = true
        break
      }
    }

    if (!mediaChanged) {
      // 内容与全部引用媒体指纹均未变：不新建版本，attempt/at 也不改（老板拍板：只在事件里记"内容未变"）
      // 但若传入了新的 upstream，必须刷新指针与索引里的 upstream，否则下游永久卡在「依赖发生变化」。
      const upstreamCopy = cloneRefs(upstream)
      if (node.outputVersion == null) {
        node.outputVersion = {
          n: current.n,
          sha1: current.sha1,
          at: current.at,
          attempt: current.attempt,
          bytes: current.bytes,
          ...(current.upstream !== undefined ? { upstream: cloneRefs(current.upstream) } : {}),
        }
      }
      let indexDirty = false
      if (backfillUnchanged.length > 0) {
        try {
          mkdirSync(dir, { recursive: true })
          for (const bf of backfillUnchanged) {
            const prevSnaps = current.mediaSnapshots ?? []
            if (findMediaSnapByRel(prevSnaps, bf.rel) != null) continue
            const bfSha = sha1Of(bf.buf)
            const bfFile = 'v' + String(current.n) + '_m' + String(prevSnaps.length) + '_' + bfSha.slice(0, 8) + mediaExtOf(bf.rel)
            writeFileSyncRetry(join(dir, bfFile), bf.buf)
            current.mediaSnapshots = [...prevSnaps, { rel: bf.rel, file: bfFile, sha1: bfSha }]
            indexDirty = true
          }
        } catch (e) {
          return fail('写版本媒体快照失败：' + (e instanceof Error ? e.message : String(e)))
        }
      }
      if (upstreamCopy !== undefined) {
        node.outputVersion.upstream = cloneRefs(upstreamCopy)
        current.upstream = upstreamCopy
        indexDirty = true
      }
      if (indexDirty) {
        try {
          writeVersionIndex(dialog, node.id, { versions: index.versions })
        } catch (e) {
          return fail('写版本索引失败：' + (e instanceof Error ? e.message : String(e)))
        }
      }
      return { ok: true, n: current.n, sha1, bytes: current.bytes, at: current.at, unchanged: true, pruned: [] }
    }
  }

  const n = index.versions.reduce((m, v) => (v.n > m ? v.n : m), 0) + 1
  const at = opts.now ?? new Date().toISOString()
  const rawExt = extname(node.output ?? '').toLowerCase()
  const ext = /^\.[a-z0-9]{1,10}$/.test(rawExt) ? rawExt : '.md'
  const entry: VersionEntry = {
    n,
    sha1,
    bytes: buf.length,
    at,
    attempt: Number.isFinite(attempt) ? Math.max(0, Math.trunc(attempt)) : 0,
    outcome,
    file: 'v' + String(n) + '_' + sha1.slice(0, 8) + ext,
  }
  const upstreamCopy = cloneRefs(upstream)
  if (upstreamCopy !== undefined) entry.upstream = upstreamCopy
  const note = normalizeVersionNote(opts.note)
  if (note !== undefined) entry.note = note
  try {
    mkdirSync(dir, { recursive: true })
    writeFileSyncRetry(join(dir, entry.file), buf)
    const ensureCurrentMediaBackfill = (rel: string, prevBuf: Buffer | null | undefined): void => {
      if (current == null || prevBuf == null || prevBuf.length === 0) return
      const prevSnaps = current.mediaSnapshots ?? []
      if (findMediaSnapByRel(prevSnaps, rel) != null) return
      const prevSha = sha1Of(prevBuf)
      const prevFile = 'v' + String(current.n) + '_m' + String(prevSnaps.length) + '_' + prevSha.slice(0, 8) + mediaExtOf(rel)
      writeFileSyncRetry(join(dir, prevFile), prevBuf)
      current.mediaSnapshots = [...prevSnaps, { rel, file: prevFile, sha1: prevSha }]
    }
    if (mergedMedia.length > 0) {
      const nextSnaps: VersionMediaSnapshot[] = []
      for (const mc of mergedMedia) {
        const rel = normalizeMediaRel(mc.rel)
        if (rel === '') continue
        const mExt = mediaExtOf(rel)
        // 若改图前已有当前版本且该版尚未留存该 rel 的快照，补存 prevBuf 以便回滚还原旧图
        ensureCurrentMediaBackfill(rel, mc.prevBuf)
        const nextSha = sha1Of(mc.nextBuf)
        const nextFile = 'v' + String(n) + '_m' + String(nextSnaps.length) + '_' + nextSha.slice(0, 8) + mExt
        writeFileSyncRetry(join(dir, nextFile), mc.nextBuf)
        nextSnaps.push({ rel, file: nextFile, sha1: nextSha })
      }
      if (nextSnaps.length > 0) entry.mediaSnapshots = nextSnaps
    }
    // 若旧版 current 正文中引用过某图（且改前 prevMediaBuffers 里留有旧字节），即使新版正文不再引用该图，也补存进 current 以便无损回滚
    if (current != null && prevMediaMap.size > 0 && !isFileArtifactOutput(node.output)) {
      const curFileAbs = versionFilePath(dialog, node.id, current)
      let curMd = ''
      try {
        if (existsSync(curFileAbs) && statSync(curFileAbs).isFile()) curMd = readFileSync(curFileAbs, 'utf8')
      } catch { curMd = '' }
      const curReferenced = [...extractMarkdownImageRels(curMd), ...unitExtraOutputs(node)]
      for (const rawOldRel of curReferenced) {
        const oldRel = normalizeMediaRel(rawOldRel)
        if (oldRel === '') continue
        const prevHit = prevMediaMap.get(oldRel.toLowerCase())
        if (prevHit != null) ensureCurrentMediaBackfill(oldRel, prevHit.buf)
      }
    }
    if (opts.formChange != null && opts.formChange.nextBuf.length > 0) {
      // 若提交/回滚前已有当前版本且该版尚未留存 formSnapshot，补存 prevBuf 以便存量 v1 无损回滚
      if (current != null && current.formSnapshot == null && opts.formChange.prevBuf != null && opts.formChange.prevBuf.length > 0) {
        const prevSha = sha1Of(opts.formChange.prevBuf)
        const prevFile = 'v' + String(current.n) + '_form_' + prevSha.slice(0, 8) + '.json'
        writeFileSyncRetry(join(dir, prevFile), opts.formChange.prevBuf)
        current.formSnapshot = { file: prevFile, sha1: prevSha }
      }
      const nextSha = sha1Of(opts.formChange.nextBuf)
      const nextFile = 'v' + String(n) + '_form_' + nextSha.slice(0, 8) + '.json'
      writeFileSyncRetry(join(dir, nextFile), opts.formChange.nextBuf)
      entry.formSnapshot = { file: nextFile, sha1: nextSha }
    }
  } catch (e) {
    return fail('写版本文件失败：' + (e instanceof Error ? e.message : String(e)))
  }

  const versions = [...index.versions, entry].sort((a, b) => a.n - b.n)
  const keep = protectedNs(dialog, node.id, versions, n, node)
  const { kept, pruned } = pruneToLimit(versions, keep)
  try {
    writeVersionIndex(dialog, node.id, { versions: kept })
  } catch (e) {
    return fail('写版本索引失败：' + (e instanceof Error ? e.message : String(e)))
  }
  for (const p of pruned) {
    try { rmSync(versionFilePath(dialog, node.id, p), { force: true }) } catch { /* 删不掉最多多占一版，不影响主流程 */ }
    if (p.mediaSnapshots != null) {
      for (const ms of p.mediaSnapshots) {
        try { rmSync(join(dir, ms.file), { force: true }) } catch { /* 删不掉最多多占一张快照，不影响主流程 */ }
      }
    }
    if (p.formSnapshot != null) {
      try { rmSync(join(dir, p.formSnapshot.file), { force: true }) } catch { /* 删不掉最多多占一份快照，不影响主流程 */ }
    }
  }

  if (opts.clearConfirm !== false) {
    // v0.24.2：**只有真的签过**，才存在"确认失效"这回事。
    // 从没签过的节点（首次生成 / 打回后重做）是「待确认」，不是「待重确认」——
    // 一律写 content 会让面板把每个新生成的节都标成「待重确认 / 重新确认」，
    // 既说错话，也把真正"签过的版本被替换"的那一个淹没掉。
    const wasConfirmed = node.confirmed === true
    node.confirmed = false
    node.confirmedVersion = undefined
    node.reconfirm = wasConfirmed ? 'content' : 'none'
  }
  // 不传 upstream = 本次不是"读上游生成"（人工保存/回滚）→ 指针上的 upstream 清空；
  // 传了（含空数组）= 生成类结算，记下本次读到的上游（空数组 = 生成时没有上游）。
  node.outputVersion = {
    n,
    sha1,
    at,
    attempt: entry.attempt,
    bytes: entry.bytes,
    ...(upstreamCopy !== undefined ? { upstream: cloneRefs(upstreamCopy) } : {}),
  }
  return { ok: true, n, sha1, bytes: entry.bytes, at, unchanged: false, pruned: pruned.map((p) => p.n) }
}

/**
 * 懒补 v1：链是空的、但产物文件已经在（历史对话/手写产物）→ 归档为 v1 并写指针。
 * 已经有序（哪怕只有 0 条）或产物不在 → 返回 null（0 条 + 无产物 = 空链，不造空版本）。
 * **不动确认状态**：这不是"内容变了"，只是把早就存在的那份内容登记进版本链。
 */
export function ensureFirstVersion(
  dialog: string,
  node: Unit,
  opts?: { mediaChanges?: MediaChangeInput[] },
): ArchiveResult | null {
  if (!isSafeVersionId(node.id)) return null
  if (readVersionIndex(dialog, node.id).versions.length > 0) return null
  const abs = artifactOf(dialog, node)
  if (abs === '' || !existsSync(abs)) return null
  let formChange: FormChangeInput | undefined
  if (node.form != null) {
    const fvAbs = formValuesAbs(dialog, node.id)
    try {
      if (existsSync(fvAbs) && statSync(fvAbs).isFile()) {
        const nextBuf = readFileSync(fvAbs)
        if (nextBuf.length > 0) formChange = { nextBuf }
      }
    } catch { /* 读不到表单 JSON 仍正常补建 Markdown v1 */ }
  }
  return archiveVersion(dialog, node, 'ok', node.attempts ?? 0, {
    clearConfirm: false,
    ...(opts?.mediaChanges != null && opts.mediaChanges.length > 0 ? { mediaChanges: opts.mediaChanges } : {}),
    ...(formChange != null ? { formChange } : {}),
  })
}

export interface VersionList {
  /** 链上最大版本号（0 = 还没有版本） */
  current: number
  versions: VersionEntry[]
}

/** 只读版本链；不补 v1、不落盘（补 v1 由 ensureFirstVersion 显式触发） */
export function listVersions(dialog: string, id: string): VersionList {
  const index = readVersionIndex(dialog, id)
  return { current: index.versions.reduce((m, v) => (v.n > m ? v.n : m), 0), versions: index.versions }
}

export interface VersionText {
  ok: true
  entry: VersionEntry
  text: string
}
export interface VersionFailure {
  ok: false
  error: string
}

/** 读某一版正文；版本不在链上 / 文件丢了都给可展示的原因 */
export function readVersion(dialog: string, id: string, n: number): VersionText | VersionFailure {
  const index = readVersionIndex(dialog, id)
  const entry = index.versions.find((v) => v.n === n)
  if (entry == null) {
    const have = index.versions.map((v) => 'v' + String(v.n))
    return { ok: false, error: '版本 v' + String(n) + ' 不存在' + (have.length > 0 ? '（这个节点现有 ' + have.join('、') + '）' : '（这个节点还没有版本）') }
  }
  const abs = versionFilePath(dialog, id, entry)
  if (!existsSync(abs)) return { ok: false, error: '版本 v' + String(n) + ' 的文件不在了：' + abs }
  try {
    return { ok: true, entry, text: readFileSync(abs, 'utf8') }
  } catch (e) {
    return { ok: false, error: '读版本 v' + String(n) + ' 失败：' + (e instanceof Error ? e.message : String(e)) }
  }
}

/** 读某一版原始字节（回滚要逐字节写回，不能走文本解码） */
export function readVersionBytes(dialog: string, id: string, n: number): { ok: true; entry: VersionEntry; bytes: Buffer } | VersionFailure {
  const index = readVersionIndex(dialog, id)
  const entry = index.versions.find((v) => v.n === n)
  if (entry == null) {
    const have = index.versions.map((v) => 'v' + String(v.n))
    return { ok: false, error: '版本 v' + String(n) + ' 不存在' + (have.length > 0 ? '（这个节点现有 ' + have.join('、') + '）' : '（这个节点还没有版本）') }
  }
  const abs = versionFilePath(dialog, id, entry)
  if (!existsSync(abs)) return { ok: false, error: '版本 v' + String(n) + ' 的文件不在了：' + abs }
  try {
    return { ok: true, entry, bytes: readFileSync(abs) }
  } catch (e) {
    return { ok: false, error: '读版本 v' + String(n) + ' 失败：' + (e instanceof Error ? e.message : String(e)) }
  }
}

export interface UpdateVersionNoteResult {
  ok: true
  n: number
  note: string
  entry: VersionEntry
}

/**
 * 原子更新指定节点指定版本号 n 的修改备注（空串则删除 note 字段），写回 index.json。
 */
export function updateVersionNote(
  dialog: string,
  id: string,
  n: number,
  note: string,
): UpdateVersionNoteResult | VersionFailure {
  if (!isSafeVersionId(id)) return { ok: false, error: '节点 id 含路径分隔符或非法字符，不能当版本目录名：' + id }
  if (!Number.isInteger(n) || n < 1) return { ok: false, error: '需要 n（版本号，从 1 开始）' }
  const loadedIndex = readVersionIndexStrict(dialog, id)
  if (!loadedIndex.ok) return { ok: false, error: loadedIndex.error }
  const index = loadedIndex.index
  const entry = index.versions.find((v) => v.n === n)
  if (entry == null) {
    const have = index.versions.map((v) => 'v' + String(v.n))
    return {
      ok: false,
      error: '版本 v' + String(n) + ' 不存在' + (have.length > 0 ? '（这个节点现有 ' + have.join('、') + '）' : '（这个节点还没有版本）'),
    }
  }
  const normalized = normalizeVersionNote(note)
  if (normalized !== undefined) entry.note = normalized
  else delete entry.note
  try {
    writeVersionIndex(dialog, id, index)
  } catch (e) {
    return { ok: false, error: '写版本索引失败：' + (e instanceof Error ? e.message : String(e)) }
  }
  return { ok: true, n: entry.n, note: entry.note ?? '', entry }
}

/** 产物当前内容的 sha1（不存在返回空串）：回滚前判"与当前相同"用 */
export function artifactSha1(dialog: string, node: Unit): string {
  const abs = artifactOf(dialog, node)
  if (abs === '' || !existsSync(abs)) return ''
  try {
    if (!statSync(abs).isFile()) return ''
    return sha1Of(readFileSync(abs))
  } catch { return '' }
}

export interface RollbackResult {
  ok: boolean
  unchanged: boolean
  from: number
  to: number
  n?: number
  sha1?: string
  bytes?: number
  pruned?: number[]
  restoredMedia?: string[]
  /** true = 本次回滚同步还原了目标版本的 formSnapshot（无损表单 JSON） */
  restoredFormSnapshot?: boolean
  error?: string
  status?: number
}

/**
 * 将节点回滚到历史版本 n：写回主产物并同步还原该版关联的 `mediaSnapshots`，
 * 再新建一版 `outcome='restore'` 归档（含还原后的媒体快照）。
 * 若主产物与所有关联媒体字节均与目标版一致，返回 `unchanged: true`，不新建版本。
 */
export function rollbackVersion(
  dialog: string,
  node: Unit,
  n: number,
  opts: { note?: string } = {},
): RollbackResult {
  if (!isSafeVersionId(node.id)) {
    return { ok: false, unchanged: false, from: n, to: 0, status: 400, error: '节点 id 含路径分隔符或非法字符，不能当版本目录名：' + node.id }
  }
  if (!Number.isInteger(n) || n < 1) {
    return { ok: false, unchanged: false, from: n, to: 0, status: 400, error: '需要 n（要回滚到的版本号，从 1 开始）' }
  }
  const outAbs = artifactOf(dialog, node)
  if (outAbs === '') {
    return { ok: false, unchanged: false, from: n, to: 0, status: 400, error: '节点没有声明产物路径（output）或路径越界，无处回写' }
  }
  const src = readVersionBytes(dialog, node.id, n)
  if (!src.ok) {
    return { ok: false, unchanged: false, from: n, to: 0, status: 404, error: src.error }
  }

  const dir = versionsDir(dialog, node.id)
  const snapPlans: Array<{ rel: string; mediaAbs: string; snapBuf: Buffer; prevBuf: Buffer | null; changed: boolean }> = []
  for (const ms of src.entry.mediaSnapshots ?? []) {
    const mediaAbs = resolve(dialog, ms.rel)
    if (!withinDialog(dialog, mediaAbs)) {
      return { ok: false, unchanged: false, from: n, to: 0, status: 403, error: '媒体快照路径越界：' + ms.rel }
    }
    const snapAbs = join(dir, ms.file)
    if (!existsSync(snapAbs)) {
      return { ok: false, unchanged: false, from: n, to: 0, status: 404, error: '版本 v' + String(n) + ' 的媒体快照文件不在了：' + ms.file }
    }
    let snapBuf: Buffer
    try {
      snapBuf = readFileSync(snapAbs)
    } catch (e) {
      return { ok: false, unchanged: false, from: n, to: 0, status: 500, error: '读媒体快照失败：' + (e instanceof Error ? e.message : String(e)) }
    }
    let prevBuf: Buffer | null = null
    try {
      if (existsSync(mediaAbs) && statSync(mediaAbs).isFile()) prevBuf = readFileSync(mediaAbs)
    } catch { prevBuf = null }
    const changed = prevBuf == null || sha1Of(prevBuf) !== sha1Of(snapBuf)
    snapPlans.push({ rel: ms.rel, mediaAbs, snapBuf, prevBuf, changed })
  }

  let formPlan: { formAbs: string; snapBuf: Buffer; prevBuf: Buffer | null; changed: boolean } | null = null
  if (src.entry.formSnapshot != null) {
    const formAbs = resolve(formValuesAbs(dialog, node.id))
    if (!withinDialog(dialog, formAbs)) {
      return { ok: false, unchanged: false, from: n, to: 0, status: 403, error: '表单快照落盘路径越界：' + node.id }
    }
    const formSnapAbs = join(dir, src.entry.formSnapshot.file)
    if (!existsSync(formSnapAbs)) {
      return { ok: false, unchanged: false, from: n, to: 0, status: 404, error: '版本 v' + String(n) + ' 的表单快照文件不在了：' + src.entry.formSnapshot.file }
    }
    let formSnapBuf: Buffer
    try {
      formSnapBuf = readFileSync(formSnapAbs)
    } catch (e) {
      return { ok: false, unchanged: false, from: n, to: 0, status: 500, error: '读表单快照失败：' + (e instanceof Error ? e.message : String(e)) }
    }
    let prevFormBuf: Buffer | null = null
    try {
      if (existsSync(formAbs) && statSync(formAbs).isFile()) prevFormBuf = readFileSync(formAbs)
    } catch { prevFormBuf = null }
    const formChanged = prevFormBuf == null || sha1Of(prevFormBuf) !== sha1Of(formSnapBuf)
    formPlan = { formAbs, snapBuf: formSnapBuf, prevBuf: prevFormBuf, changed: formChanged }
  }

  const artifactSame = artifactSha1(dialog, node) === src.entry.sha1
  const mediaChanged = snapPlans.some((p) => p.changed)
  const formChanged = formPlan != null ? formPlan.changed : false
  if (artifactSame && !mediaChanged && !formChanged) {
    return { ok: true, unchanged: true, from: n, to: node.outputVersion?.n ?? src.entry.n }
  }

  let before: Buffer | null = null
  try { before = readFileSync(outAbs) } catch { before = null }
  const writtenMedia: Array<{ mediaAbs: string; prevBuf: Buffer | null }> = []
  let wroteForm = false
  const revertAll = (): void => {
    try {
      if (before != null) writeFileAtomic(outAbs, before)
      else rmSync(outAbs, { force: true })
    } catch { /* 尽力还原 */ }
    for (const wm of writtenMedia) {
      try {
        if (wm.prevBuf != null) writeFileAtomic(wm.mediaAbs, wm.prevBuf)
        else rmSync(wm.mediaAbs, { force: true })
      } catch { /* 尽力还原 */ }
    }
    if (wroteForm && formPlan != null) {
      try {
        if (formPlan.prevBuf != null) writeFileAtomic(formPlan.formAbs, formPlan.prevBuf)
        else rmSync(formPlan.formAbs, { force: true })
      } catch { /* 尽力还原 */ }
    }
  }

  try {
    mkdirSync(dirname(outAbs), { recursive: true })
    writeFileAtomic(outAbs, src.bytes)
    for (const plan of snapPlans) {
      mkdirSync(dirname(plan.mediaAbs), { recursive: true })
      writeFileAtomic(plan.mediaAbs, plan.snapBuf)
      writtenMedia.push({ mediaAbs: plan.mediaAbs, prevBuf: plan.prevBuf })
    }
    if (formPlan != null) {
      mkdirSync(dirname(formPlan.formAbs), { recursive: true })
      writeFileAtomic(formPlan.formAbs, formPlan.snapBuf)
      wroteForm = true
    }
  } catch (e) {
    revertAll()
    return { ok: false, unchanged: false, from: n, to: 0, status: 500, error: '写回产物或快照失败：' + (e instanceof Error ? e.message : String(e)) }
  }

  const rawNote = typeof opts.note === 'string' ? opts.note.trim() : ''
  const restoreNote = rawNote !== '' ? rawNote : ('回滚自 v' + String(n))
  const mediaChanges: MediaChangeInput[] = snapPlans.map((p) => ({ rel: p.rel, prevBuf: p.prevBuf, nextBuf: p.snapBuf }))
  const arch = archiveVersion(dialog, node, 'restore', node.attempts ?? 0, {
    force: true,
    note: restoreNote,
    ...(mediaChanges.length > 0 ? { mediaChanges } : {}),
    ...(formPlan != null ? { formChange: { prevBuf: formPlan.prevBuf, nextBuf: formPlan.snapBuf } } : {}),
  })
  if (!arch.ok) {
    revertAll()
    return { ok: false, unchanged: false, from: n, to: 0, status: 500, error: '回滚已写回产物但归档新版本失败，已尽力还原：' + String(arch.error) }
  }
  return {
    ok: true,
    unchanged: false,
    from: n,
    to: arch.n,
    n: arch.n,
    sha1: arch.sha1,
    bytes: arch.bytes,
    pruned: arch.pruned,
    ...(snapPlans.length > 0 ? { restoredMedia: snapPlans.map((p) => p.rel) } : {}),
    ...(formPlan != null ? { restoredFormSnapshot: true } : {}),
  }
}

/* ---------------- 全项目版本总览（v0.29.0 B0，版本中心用） ---------------- */

/** 一个节点在版本中心列表里的摘要（count=0 也返回，界面要显示"还没有版本"） */
export interface NodeVersionStat {
  id: string
  title: string
  parent: string | null
  /** 父模块标题（顶层节点为空串）；界面分组用，省得再拉一次树 */
  parentTitle: string
  status: string
  confirmed: boolean
  /** 是否有产物路径（没有路径的节点不会有版本，界面给原因） */
  hasOutput: boolean
  /** 图节点（导入映射要排除） */
  figure: boolean
  /** 表单节点（导入映射要排除） */
  form: boolean
  /** 版本链最大值（0 = 还没有版本） */
  current: number
  /** 人签过的那一版（缺省 null） */
  confirmedVersion: number | null
  count: number
  /** 该节点所有版本文件字节数之和 */
  bytes: number
  /** 最新一版的时间（没有版本 = 空串） */
  lastAt: string
  /** 最新一版的来源（ok/check/restore/manual；没有版本 = 空串） */
  lastOutcome: string
  /** 最新一版的备注（缺省 = 无备注） */
  lastNote?: string
  /** 该节点全部历史版本中的非空备注（去重，供版本管理按备注搜索） */
  notes?: string[]
}

export interface VersionsOverview {
  nodes: NodeVersionStat[]
  totalVersions: number
  totalBytes: number
}

/**
 * 全项目节点版本总览：只读、不补 v1、不落盘。
 *
 * - 只统计 `type=task`（模块没有产物版本）；
 * - 按板子顺序返回，界面按 parent 分组就是文档顺序；
 * - 坏索引由 `listVersions` 容错（坏条目跳过），这里不抛。
 */
export function versionsOverview(dialog: string, board: Board): VersionsOverview {
  const titles = new Map<string, string>()
  for (const n of board.nodes) titles.set(n.id, n.title)
  const nodes: NodeVersionStat[] = []
  let totalVersions = 0
  let totalBytes = 0
  for (const n of board.nodes) {
    if (n.type !== 'task') continue
    const list = listVersions(dialog, n.id)
    let bytes = 0
    let lastAt = ''
    let lastOutcome = ''
    let lastNote = ''
    const noteSet = new Set<string>()
    for (const v of list.versions) {
      bytes += v.bytes
      if (v.note !== undefined && v.note !== '') noteSet.add(v.note)
      if (lastAt === '' || v.at > lastAt) {
        lastAt = v.at
        lastOutcome = v.outcome
        lastNote = v.note ?? ''
      }
    }
    const notes = [...noteSet]
    totalVersions += list.versions.length
    totalBytes += bytes
    const parent = n.parent ?? null
    nodes.push({
      id: n.id,
      title: n.title,
      parent,
      parentTitle: parent == null ? '' : (titles.get(parent) ?? ''),
      status: n.status,
      confirmed: n.confirmed === true,
      hasOutput: (n.output ?? '').trim() !== '',
      figure: n.figure === true,
      form: n.form != null,
      current: list.current,
      confirmedVersion: typeof n.confirmedVersion === 'number' ? n.confirmedVersion : null,
      count: list.versions.length,
      bytes,
      lastAt,
      lastOutcome,
      ...(lastNote !== '' ? { lastNote } : {}),
      ...(notes.length > 0 ? { notes } : {}),
    })
  }
  return { nodes, totalVersions, totalBytes }
}
