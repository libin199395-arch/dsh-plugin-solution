/**
 * 意见修订中心（MVP）持久化层。
 *
 * 目录（不污染 `.plan-board/` 主看板）：
 *   <项目>/_源/意见修订/index.json                 轮次列表
 *   <项目>/_源/意见修订/<roundId>/source.<ext>     原始上传文件备份
 *   <项目>/_源/意见修订/<roundId>/raw.txt          提取后的纯文本（扫描件留空）
 *   <项目>/_源/意见修订/<roundId>/items.json       结构化意见台账 RevisionItem[]
 *
 * 约定：
 *  - 隶属 `project` 层，只依赖 `node:*` 与 `fsretry`（`core`）；
 *  - roundId 只允许安全字符（`YYYYMMDD-HHmmss-<sha8>[-N]`），防路径穿越；
 *  - 索引或单条脏数据容错跳过/归一化，不让整页历史读不出。
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { writeFileAtomic, writeFileSyncRetry } from './fsretry.js'

export const REVISION_ROOT_REL = '_源/意见修订'

export const revisionRoot = (dialog: string): string => join(dialog, '_源', '意见修订')
export const revisionIndexPath = (dialog: string): string => join(revisionRoot(dialog), 'index.json')
export const roundDir = (dialog: string, roundId: string): string => join(revisionRoot(dialog), roundId)
export const roundFile = (dialog: string, roundId: string, name: string): string => join(roundDir(dialog, roundId), name)

const ROUND_ID_RE = /^\d{8}-\d{6}-[0-9a-f]{8}(?:-\d+)?$/
const SAFE_EXT_RE = /^[a-z0-9]{1,10}$/i

export type RevisionSourceKind = 'docx' | 'docx_comments' | 'pdf' | 'text'
export type RevisionMode = 'simple_replace' | 'single_node' | 'cross_section'
export type RevisionTargetSource = 'chapter_ref' | 'ai' | 'keyword_hit' | 'manual'
export type RevisionTargetStatus = 'pending' | 'running' | 'done' | 'failed'
export type RevisionItemStatus = 'open' | 'revising' | 'reviewing' | 'closed'

export interface RevisionTarget {
  unitId: string
  source: RevisionTargetSource
  selected: boolean
  fromVer?: number
  toVer?: number
  summary?: string
  status: RevisionTargetStatus
  error?: string
}

export interface RevisionItem {
  id: string
  code: string
  category: string
  title: string
  currentState: string
  problem: string
  suggestion: string
  anchorQuote?: string
  author?: string
  commentedAt?: string
  sourceCommentId?: string
  chapterRefs: string[]
  watchKeywords: string[]
  mode: RevisionMode
  preNodeIds: string[]
  targets: RevisionTarget[]
  decision: string
  diagnosis?: string
  status: RevisionItemStatus
}

/** 与 docimport.ts 的 ImportedComment 结构兼容（避免 project 层反向依赖 docout 层） */
export interface ImportedCommentInput {
  id: string
  author: string
  date: string
  done: boolean
  text: string
  anchorText: string
}

export interface ProjectCommentItem {
  roundId: string
  roundName: string
  sourceKind: RevisionSourceKind
  itemId: string
  code: string
  category: string
  title: string
  text: string
  anchorQuote: string
  author: string
  commentedAt: string
  status: RevisionItemStatus
  unitIds: string[]
  chapterRefs: string[]
  createdAt: string
}

export interface RevisionRoundEntry {
  roundId: string
  name: string
  /** 备份文件名（如 `source.docx` / `source.pdf` / `source.txt`）或原始文件名 */
  sourceFile: string
  /** 原始上传文件名（用于展示） */
  originalName?: string
  sourceKind: RevisionSourceKind
  /** 扫描 PDF 等无法本地提取文本时为 true，拆解时由宿主子代理直接读原文件 */
  readFromFile?: boolean
  /** 后台 AI 拆解状态：parsing=拆解中 / ready=已完成 / failed=失败（老数据缺省视为 ready） */
  parseStatus?: 'parsing' | 'ready' | 'failed'
  parseError?: string
  createdAt: string
  updatedAt: string
}

export interface RevisionIndex {
  rounds: RevisionRoundEntry[]
}

export interface RevisionRoundProgress {
  total: number
  open: number
  revising: number
  reviewing: number
  closed: number
}

const VALID_SOURCE_KINDS = new Set<string>(['docx', 'docx_comments', 'pdf', 'text'])
const VALID_MODES = new Set<string>(['simple_replace', 'single_node', 'cross_section'])
const VALID_TARGET_SOURCES = new Set<string>(['chapter_ref', 'ai', 'keyword_hit', 'manual'])
const VALID_TARGET_STATUSES = new Set<string>(['pending', 'running', 'done', 'failed'])
const VALID_ITEM_STATUSES = new Set<string>(['open', 'revising', 'reviewing', 'closed'])

export function isSafeRoundId(id: string): boolean {
  return ROUND_ID_RE.test(id)
}

/** `YYYYMMDD-HHmmss-<sha8>` */
export function makeRoundId(seed: string | Buffer, now: Date = new Date()): string {
  const sha8 = createHash('sha1').update(seed).digest('hex').slice(0, 8)
  const p = (n: number): string => String(n).padStart(2, '0')
  const stamp = String(now.getFullYear()) + p(now.getMonth() + 1) + p(now.getDate()) + '-'
    + p(now.getHours()) + p(now.getMinutes()) + p(now.getSeconds())
  return stamp + '-' + sha8
}

export function makeRoundDir(dialog: string, baseId: string): string {
  let id = baseId
  let seq = 2
  const existingIds = new Set(readRevisionIndex(dialog).rounds.map((r) => r.roundId))
  while (existsSync(roundDir(dialog, id)) || existingIds.has(id)) {
    id = baseId + '-' + String(seq)
    seq += 1
    if (seq > 50) break
  }
  mkdirSync(roundDir(dialog, id), { recursive: true })
  return id
}

function cleanStrList(raw: unknown, maxLen = 200): string[] {
  if (!Array.isArray(raw)) return []
  const out: string[] = []
  const seen = new Set<string>()
  for (const v of raw) {
    const s = String(v ?? '').trim()
    if (s === '' || seen.has(s)) continue
    seen.add(s)
    out.push(s)
    if (out.length >= maxLen) break
  }
  return out
}

function parseTarget(raw: unknown): RevisionTarget | null {
  if (raw == null || typeof raw !== 'object' || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  const unitId = typeof r.unitId === 'string' ? r.unitId.trim() : ''
  if (unitId === '') return null
  const source: RevisionTargetSource = VALID_TARGET_SOURCES.has(String(r.source ?? ''))
    ? (String(r.source) as RevisionTargetSource)
    : 'manual'
  const status: RevisionTargetStatus = VALID_TARGET_STATUSES.has(String(r.status ?? ''))
    ? (String(r.status) as RevisionTargetStatus)
    : 'pending'
  const out: RevisionTarget = {
    unitId,
    source,
    selected: r.selected === true,
    status,
  }
  const fromVer = Number(r.fromVer)
  if (Number.isInteger(fromVer) && fromVer >= 0) out.fromVer = fromVer
  const toVer = Number(r.toVer)
  if (Number.isInteger(toVer) && toVer >= 1) out.toVer = toVer
  if (typeof r.summary === 'string' && r.summary.trim() !== '') out.summary = r.summary.trim()
  if (typeof r.error === 'string' && r.error.trim() !== '') out.error = r.error.trim()
  return out
}

export function normalizeRevisionItem(raw: unknown, fallbackIndex = 0): RevisionItem | null {
  if (raw == null || typeof raw !== 'object' || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  const id = typeof r.id === 'string' && r.id.trim() !== ''
    ? r.id.trim()
    : 'rev-' + String(fallbackIndex + 1)
  const code = typeof r.code === 'string' && r.code.trim() !== ''
    ? r.code.trim()
    : '意见' + String(fallbackIndex + 1)
  const mode: RevisionMode = VALID_MODES.has(String(r.mode ?? ''))
    ? (String(r.mode) as RevisionMode)
    : 'single_node'
  const status: RevisionItemStatus = VALID_ITEM_STATUSES.has(String(r.status ?? ''))
    ? (String(r.status) as RevisionItemStatus)
    : 'open'

  const targets: RevisionTarget[] = []
  const seenUnits = new Set<string>()
  if (Array.isArray(r.targets)) {
    for (const t of r.targets) {
      const parsed = parseTarget(t)
      if (parsed == null || seenUnits.has(parsed.unitId)) continue
      seenUnits.add(parsed.unitId)
      targets.push(parsed)
    }
  }

  const out: RevisionItem = {
    id,
    code,
    category: typeof r.category === 'string' ? r.category.trim() : '',
    title: typeof r.title === 'string' ? r.title.trim() : '',
    currentState: typeof r.currentState === 'string' ? r.currentState.trim() : '',
    problem: typeof r.problem === 'string' ? r.problem.trim() : '',
    suggestion: typeof r.suggestion === 'string' ? r.suggestion.trim() : '',
    chapterRefs: cleanStrList(r.chapterRefs, 100),
    watchKeywords: cleanStrList(r.watchKeywords, 100),
    mode,
    preNodeIds: cleanStrList(r.preNodeIds, 50),
    targets,
    decision: typeof r.decision === 'string' ? r.decision : '',
    status,
  }
  if (typeof r.anchorQuote === 'string' && r.anchorQuote.trim() !== '') {
    out.anchorQuote = r.anchorQuote.trim()
  }
  if (typeof r.author === 'string' && r.author.trim() !== '') {
    out.author = r.author.trim()
  }
  if (typeof r.commentedAt === 'string' && r.commentedAt.trim() !== '') {
    out.commentedAt = r.commentedAt.trim()
  }
  if (typeof r.sourceCommentId === 'string' && r.sourceCommentId.trim() !== '') {
    out.sourceCommentId = r.sourceCommentId.trim()
  }
  if (typeof r.diagnosis === 'string' && r.diagnosis.trim() !== '') {
    out.diagnosis = r.diagnosis
  }
  return out
}

function parseRoundEntry(raw: unknown): RevisionRoundEntry | null {
  if (raw == null || typeof raw !== 'object' || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  const roundId = typeof r.roundId === 'string' ? r.roundId.trim() : ''
  if (!isSafeRoundId(roundId)) return null
  const createdAt = typeof r.createdAt === 'string' ? r.createdAt.trim() : ''
  if (createdAt === '') return null
  const sourceKind: RevisionSourceKind = VALID_SOURCE_KINDS.has(String(r.sourceKind ?? ''))
    ? (String(r.sourceKind) as RevisionSourceKind)
    : 'text'
  const out: RevisionRoundEntry = {
    roundId,
    name: typeof r.name === 'string' && r.name.trim() !== '' ? r.name.trim() : roundId,
    sourceFile: typeof r.sourceFile === 'string' ? r.sourceFile.trim() : '',
    sourceKind,
    createdAt,
    updatedAt: typeof r.updatedAt === 'string' && r.updatedAt.trim() !== '' ? r.updatedAt.trim() : createdAt,
  }
  if (typeof r.originalName === 'string' && r.originalName.trim() !== '') {
    out.originalName = r.originalName.trim()
  }
  if (r.readFromFile === true) out.readFromFile = true
  if (r.parseStatus === 'parsing' || r.parseStatus === 'ready' || r.parseStatus === 'failed') {
    out.parseStatus = r.parseStatus
  }
  if (typeof r.parseError === 'string' && r.parseError.trim() !== '') {
    out.parseError = r.parseError.trim()
  }
  return out
}

export function readRevisionIndex(dialog: string): RevisionIndex {
  const file = revisionIndexPath(dialog)
  if (!existsSync(file)) return { rounds: [] }
  let raw: unknown
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return { rounds: [] }
  }
  const list = raw != null && typeof raw === 'object' && Array.isArray((raw as { rounds?: unknown }).rounds)
    ? (raw as { rounds: unknown[] }).rounds
    : []
  const byId = new Map<string, RevisionRoundEntry>()
  for (const item of list) {
    const e = parseRoundEntry(item)
    if (e != null) byId.set(e.roundId, e)
  }
  return {
    rounds: [...byId.values()].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1)),
  }
}

export function writeRevisionIndex(dialog: string, index: RevisionIndex): void {
  mkdirSync(revisionRoot(dialog), { recursive: true })
  writeFileAtomic(revisionIndexPath(dialog), JSON.stringify({ rounds: index.rounds }, null, 2), 'utf8')
}

export function upsertRound(dialog: string, entry: RevisionRoundEntry): void {
  const index = readRevisionIndex(dialog)
  const list = index.rounds.filter((x) => x.roundId !== entry.roundId)
  list.push(entry)
  list.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
  writeRevisionIndex(dialog, { rounds: list })
}

export function removeRound(dialog: string, roundId: string): void {
  if (!isSafeRoundId(roundId)) return
  try {
    rmSync(roundDir(dialog, roundId), { recursive: true, force: true })
  } catch { /* 删不掉只多占空间 */ }
  const index = readRevisionIndex(dialog)
  writeRevisionIndex(dialog, { rounds: index.rounds.filter((x) => x.roundId !== roundId) })
}

export function readRoundItems(dialog: string, roundId: string): RevisionItem[] {
  if (!isSafeRoundId(roundId)) return []
  const file = roundFile(dialog, roundId, 'items.json')
  if (!existsSync(file)) return []
  let raw: unknown
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return []
  }
  if (!Array.isArray(raw)) return []
  const out: RevisionItem[] = []
  const seen = new Set<string>()
  for (let i = 0; i < raw.length; i += 1) {
    const item = normalizeRevisionItem(raw[i], i)
    if (item == null || seen.has(item.id)) continue
    seen.add(item.id)
    out.push(item)
  }
  return out
}

export function writeRoundItems(dialog: string, roundId: string, items: readonly RevisionItem[]): void {
  if (!isSafeRoundId(roundId)) throw new Error('非法轮次 ID：' + roundId)
  mkdirSync(roundDir(dialog, roundId), { recursive: true })
  writeFileAtomic(roundFile(dialog, roundId, 'items.json'), JSON.stringify(items, null, 2), 'utf8')
}

export function readRoundRawText(dialog: string, roundId: string): string {
  if (!isSafeRoundId(roundId)) return ''
  const file = roundFile(dialog, roundId, 'raw.txt')
  if (!existsSync(file)) return ''
  try {
    return readFileSync(file, 'utf8')
  } catch {
    return ''
  }
}

export function writeRoundRawText(dialog: string, roundId: string, text: string): void {
  if (!isSafeRoundId(roundId)) throw new Error('非法轮次 ID：' + roundId)
  mkdirSync(roundDir(dialog, roundId), { recursive: true })
  writeFileSyncRetry(roundFile(dialog, roundId, 'raw.txt'), text, 'utf8')
}

export function writeRoundSourceFile(
  dialog: string,
  roundId: string,
  ext: string,
  content: Buffer | string,
): { fileName: string; absPath: string } {
  if (!isSafeRoundId(roundId)) throw new Error('非法轮次 ID：' + roundId)
  const cleanExt = ext.replace(/^\.+/, '').toLowerCase()
  const safeExt = SAFE_EXT_RE.test(cleanExt) ? cleanExt : 'txt'
  const fileName = 'source.' + safeExt
  mkdirSync(roundDir(dialog, roundId), { recursive: true })
  const absPath = roundFile(dialog, roundId, fileName)
  writeFileSyncRetry(absPath, content)
  return { fileName, absPath }
}

export function roundProgress(items: readonly RevisionItem[]): RevisionRoundProgress {
  let open = 0
  let revising = 0
  let reviewing = 0
  let closed = 0
  for (const it of items) {
    if (it.status === 'closed') closed += 1
    else if (it.status === 'reviewing') reviewing += 1
    else if (it.status === 'revising') revising += 1
    else open += 1
  }
  return { total: items.length, open, revising, reviewing, closed }
}

const MAX_IMPORTED_COMMENTS_PER_BATCH = 1000

/**
 * 将导入 Word 文档提取的批注写入独立意见修订轮次（`sourceKind: 'docx_comments'`），
 * 彻底与节点补充信息（`unit_note`）解耦。总批注数为 0 时返回 null，不创建空轮次。
 */
export function importDocCommentsAsRevisionRound(
  dialog: string,
  opts: {
    fileName: string
    batchId?: string
    entries: ReadonlyArray<{ unitId: string; sectionTitle: string; comments: readonly ImportedCommentInput[] }>
  },
): { roundId: string; count: number } | null {
  const cleanFileName = String(opts.fileName ?? '').trim() || '导入文档.docx'
  const items: RevisionItem[] = []
  const rawLines: string[] = [
    '# 导入批注：' + cleanFileName + (opts.batchId != null && opts.batchId.trim() !== '' ? '（' + opts.batchId.trim() + '）' : ''),
    '',
  ]

  let seq = 0
  for (const entry of opts.entries) {
    const unitId = String(entry.unitId ?? '').trim()
    if (unitId === '') continue
    const sectionTitle = String(entry.sectionTitle ?? '').trim()
    for (const c of entry.comments ?? []) {
      if (items.length >= MAX_IMPORTED_COMMENTS_PER_BATCH) break
      const text = String(c.text ?? '').trim()
      if (text === '') continue
      seq += 1
      const code = 'C-' + String(seq).padStart(3, '0')
      const author = String(c.author ?? '').trim() || '匿名'
      const commentedAt = String(c.date ?? '').trim()
      const anchorText = String(c.anchorText ?? '').trim()
      const sourceCommentId = String(c.id ?? '').trim()
      const done = c.done === true
      const shortText = text.length > 36 ? text.slice(0, 36) + '…' : text
      const title = sectionTitle !== '' ? (sectionTitle + '：' + shortText) : shortText

      const item: RevisionItem = {
        id: 'icmt-' + String(seq),
        code,
        category: '导入批注',
        title,
        currentState: anchorText,
        ...(anchorText !== '' ? { anchorQuote: anchorText } : {}),
        problem: text,
        suggestion: text,
        author,
        ...(commentedAt !== '' ? { commentedAt } : {}),
        ...(sourceCommentId !== '' ? { sourceCommentId } : {}),
        chapterRefs: sectionTitle !== '' ? [sectionTitle] : [],
        watchKeywords: [],
        mode: 'single_node',
        preNodeIds: [],
        targets: [{
          unitId,
          source: 'manual',
          selected: true,
          status: done ? 'done' : 'pending',
        }],
        decision: text,
        status: done ? 'closed' : 'open',
      }
      items.push(item)

      rawLines.push(
        `[${code}] ${sectionTitle || unitId} | ${author}${commentedAt !== '' ? ' · ' + commentedAt : ''}${done ? '（已解决）' : ''}`,
      )
      if (anchorText !== '') rawLines.push(`  引用：「${anchorText}」`)
      rawLines.push(`  批注：${text}`)
      rawLines.push('')
    }
    if (items.length >= MAX_IMPORTED_COMMENTS_PER_BATCH) break
  }

  if (items.length === 0) return null

  const now = new Date()
  const nowIso = now.toISOString()
  const seed = 'docx-comments:' + cleanFileName + ':' + (opts.batchId ?? '') + ':' + nowIso + ':' + String(items.length)
  const roundId = makeRoundDir(dialog, makeRoundId(seed, now))
  const roundName = ('导入批注：' + cleanFileName).slice(0, 80)

  writeRoundRawText(dialog, roundId, rawLines.join('\n'))
  writeRoundItems(dialog, roundId, items)
  upsertRound(dialog, {
    roundId,
    name: roundName,
    sourceFile: 'imported-comments.txt',
    originalName: cleanFileName,
    sourceKind: 'docx_comments',
    parseStatus: 'ready',
    createdAt: nowIso,
    updatedAt: nowIso,
  })
  return { roundId, count: items.length }
}

/**
 * 聚合读取项目内全部批注/意见条目（可选按 unitId 过滤）。
 * 排序规则：未处理（非 closed）优先，其次按轮次最新批注/创建时间倒序，同轮内严格保持原有 code 顺序。
 */
export function listProjectComments(
  dialog: string,
  unitId?: string,
): { total: number; openCount: number; closedCount: number; comments: ProjectCommentItem[] } {
  const filterUnit = (unitId ?? '').trim()
  const index = readRevisionIndex(dialog)
  interface RankedComment {
    item: ProjectCommentItem
    roundSortKey: string
    roundIdx: number
    itemIdx: number
  }
  const ranked: RankedComment[] = []

  for (let ri = 0; ri < index.rounds.length; ri += 1) {
    const r = index.rounds[ri]
    const roundItems = readRoundItems(dialog, r.roundId)
    let roundSortKey = r.createdAt
    const local: Array<{ item: ProjectCommentItem; itemIdx: number }> = []
    for (let ii = 0; ii < roundItems.length; ii += 1) {
      const it = roundItems[ii]
      const unitIds = it.targets.map((t) => t.unitId)
      if (filterUnit !== '' && !unitIds.includes(filterUnit)) continue
      const commentedAt = it.commentedAt ?? ''
      const ts = commentedAt !== '' ? commentedAt : r.createdAt
      if (ts > roundSortKey) roundSortKey = ts
      local.push({
        itemIdx: ii,
        item: {
          roundId: r.roundId,
          roundName: r.name,
          sourceKind: r.sourceKind,
          itemId: it.id,
          code: it.code,
          category: it.category,
          title: it.title,
          text: it.problem || it.suggestion || it.title,
          anchorQuote: it.anchorQuote ?? '',
          author: it.author ?? '',
          commentedAt,
          status: it.status,
          unitIds,
          chapterRefs: it.chapterRefs,
          createdAt: r.createdAt,
        },
      })
    }
    for (const row of local) {
      ranked.push({ item: row.item, roundSortKey, roundIdx: ri, itemIdx: row.itemIdx })
    }
  }

  ranked.sort((a, b) => {
    const ac = a.item.status === 'closed' ? 1 : 0
    const bc = b.item.status === 'closed' ? 1 : 0
    if (ac !== bc) return ac - bc
    if (a.roundSortKey !== b.roundSortKey) return a.roundSortKey < b.roundSortKey ? 1 : -1
    if (a.roundIdx !== b.roundIdx) return a.roundIdx - b.roundIdx
    return a.itemIdx - b.itemIdx
  })

  const comments = ranked.map((x) => x.item)
  let closedCount = 0
  for (const c of comments) if (c.status === 'closed') closedCount += 1
  return {
    total: comments.length,
    openCount: comments.length - closedCount,
    closedCount,
    comments,
  }
}
