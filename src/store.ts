/**
 * 落盘层：唯一读写点。
 *
 * 规则：
 *  - 同一项目串行（withLock），不用「一般不会同时写」来赌；
 *  - 首次把 v1 板写成 v2 之前，先备份 plan.board.v1.json（只备一次）；
 *  - 写入走 tmp + rename，避免半截文件；
 *  - version 每次 +1，digest 重算 —— 与 plan-board 的口径一致（它打开时会重算 digest，不冲突）。
 */
import { appendFileSync, copyFileSync, existsSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, closeSync, statSync } from 'node:fs'
import { readFileSyncRetry, writeFileAtomic } from './fsretry.js'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { projectKey } from './artifact.js'
import { isSafeInstructionId, readInstructionText } from './instruction.js'
import { isSafeUnitScriptFileId, readProjectScriptText } from './scriptrunner.js'
import { isSafeTemplateId, readProjectTemplateText } from './snippet.js'
import {
  type Board,
  FORMAT_VERSION,
  formatMissingPromptConfigWarning,
  hasInlinePromptConfig,
  isDeliverableNode,
  lint,
  migrate,
} from './schema.js'

export interface Loaded {
  project: string
  file: string
  board: Board
  from: number
  needsMigration: boolean
  warnings: string[]
  errors: string[]
  bytes: number
}

export const boardFile = (project: string): string => join(project, '.plan-board', 'plan.board.json')
export const eventsFile = (project: string): string => join(project, '.plan-board', 'solution.events.jsonl')
export const backupFile = (project: string): string => join(project, '.plan-board', 'plan.board.v1.json')

const locks = new Map<string, Promise<unknown>>()

/** 仅单测只读观测：当前仍挂在锁表中的活跃项目键数量 */
export function activeLockCountForTest(): number {
  return locks.size
}

/** 同项目串行执行；前一个失败也继续（不把错误传染给后来者）；队列清空后自动释放键避免长期驻留。 */
export function withLock<T>(key: string, fn: () => T | Promise<T>): Promise<T> {
  // 键归一（C1）：同一目录的不同写法必须合成一把锁。`C:\A\..\A` 与 `c:/a` 在 Windows 上是同一个
  // 目录，但 Map 按字面量比较会给两把锁 → 两个写手并发、后写者静默覆盖（编辑丢失）。
  // 归一放在这里单点做，33 个调用方零改动；非 win32 保持大小写敏感（ext4 等文件系统大小写敏感）。
  const k = projectKey(key)
  const prev = locks.get(k) ?? Promise.resolve()
  const next = prev.then(fn, fn)
  let tail!: Promise<void>
  const settle = (): void => {
    if (locks.get(k) === tail) locks.delete(k)
  }
  tail = next.then(settle, settle)
  locks.set(k, tail)
  return next as Promise<T>
}

function stable(x: unknown): string {
  if (x === null || typeof x !== 'object') return JSON.stringify(x)
  if (Array.isArray(x)) return '[' + x.map(stable).join(',') + ']'
  const o = x as Record<string, unknown>
  const keys = Object.keys(o).filter((k) => k !== 'digest').sort()
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + stable(o[k])).join(',') + '}'
}

export function digestOf(board: Board): string {
  return createHash('sha256').update(stable(board)).digest('hex')
}

/** 检查项目磁盘上是否存在该节点的非空项目指令、固定模板或直出脚本覆盖文件 */
export function hasProjectDiskPromptConfig(project: string, unitId: string): boolean {
  try {
    if (isSafeInstructionId(unitId) && (readInstructionText(project, unitId) ?? '').trim() !== '') return true
  } catch { /* ignore */ }
  try {
    if (isSafeTemplateId(unitId) && (readProjectTemplateText(project, unitId) ?? '').trim() !== '') return true
  } catch { /* ignore */ }
  try {
    if (isSafeUnitScriptFileId(unitId) && (readProjectScriptText(project, unitId) ?? '').trim() !== '') return true
  } catch { /* ignore */ }
  return false
}

export function load(project: string): Loaded {
  const file = boardFile(project)
  if (!existsSync(file)) throw Object.assign(new Error('未找到 ' + file), { code: 'BOARD_NOT_FOUND' })
  const text = readFileSyncRetry(file, 'utf8')
  const raw = JSON.parse(text) as Record<string, unknown>
  const m = migrate(raw)
  const l = lint(m.board)
  let migrateWarnings = m.warnings
  if (migrateWarnings.some((w) => w.includes('未配置写作要求'))) {
    const missing = m.board.nodes.filter(
      (n) => n.type === 'task'
        && n.status !== 'done'
        && n.status !== 'canceled'
        && !hasInlinePromptConfig(n)
        && !isDeliverableNode(m.board.nodes, n)
        && !hasProjectDiskPromptConfig(project, n.id),
    )
    migrateWarnings = migrateWarnings.filter((w) => !w.includes('未配置写作要求'))
    if (missing.length > 0) {
      migrateWarnings.push(formatMissingPromptConfigWarning(missing))
    }
  }
  return {
    project,
    file,
    board: m.board,
    from: m.from,
    needsMigration: m.from < FORMAT_VERSION || m.changed,
    warnings: [...migrateWarnings, ...l.warnings],
    errors: l.errors,
    bytes: Buffer.byteLength(text, 'utf8'),
  }
}

export interface SaveResult {
  file: string
  bytes: number
  version: number
  digest: string
  backedUp: string | null
}

export function save(project: string, board: Board, opts: { backupFrom?: number; actor?: string; expectVersion?: number } = {}): SaveResult {
  const file = boardFile(project)
  const l = lint(board)
  if (l.errors.length > 0) {
    throw Object.assign(new Error('板子校验未通过，未写入：\n- ' + l.errors.join('\n- ')), { code: 'BOARD_INVALID', errors: l.errors })
  }
  /**
   * T-11（2026-11-17）乐观锁：`expectVersion` = 本进程 **load 时**读到的 version。
   * `withLock` 只是进程内的 Map，两个 DSH 实例（或宿主的两个 worker）对着同一目录时互相看不见；
   * 不校验就直接写 = 后写者静默覆盖前者的编辑。这里回读磁盘，不一致就抛 BOARD_CONFLICT（HTTP 层转 409）。
   */
  if (opts.expectVersion != null) {
    let onDisk = -1
    try {
      const raw = JSON.parse(readFileSyncRetry(file, 'utf8')) as { version?: unknown }
      onDisk = typeof raw.version === 'number' ? raw.version : -1
    } catch {
      onDisk = -1 // 读不出来（刚被删 / 半截写入）：当成冲突，宁可让人刷新
    }
    if (onDisk !== opts.expectVersion) {
      throw Object.assign(
        new Error('这块板子已被别人改过（磁盘 v' + String(onDisk) + '，本页基于 v' + String(opts.expectVersion) + '），刷新后再试'),
        { code: 'BOARD_CONFLICT', onDisk, expect: opts.expectVersion },
      )
    }
  }
  let backedUp: string | null = null
  const from = opts.backupFrom ?? FORMAT_VERSION
  if (from < FORMAT_VERSION && existsSync(file) && !existsSync(backupFile(project))) {
    copyFileSync(file, backupFile(project))
    backedUp = backupFile(project)
  }
  board.formatVersion = FORMAT_VERSION
  board.version = (board.version ?? 0) + 1
  board.digest = digestOf(board)
  const text = JSON.stringify(board, null, 2)
  writeFileAtomic(file, text, 'utf8')
  appendEvent(project, { kind: 'board_saved', actor: opts.actor ?? 'solution', version: board.version, bytes: Buffer.byteLength(text, 'utf8') })
  return { file, bytes: Buffer.byteLength(text, 'utf8'), version: board.version, digest: board.digest, backedUp }
}

export interface Event {
  ts?: string
  kind: string
  [k: string]: unknown
}

export function appendEvent(project: string, ev: Event): void {
  try {
    mkdirSync(join(project, '.plan-board'), { recursive: true })
    const rec: Record<string, unknown> = { ...ev, ts: new Date().toISOString() }
    appendFileSync(eventsFile(project), JSON.stringify(rec) + '\n', 'utf8')
  } catch { /* 事件失败不影响主流程 */ }
}

const TAIL_EVENTS_BYTES = 64 * 1024

export function tailEvents(project: string, n = 40): Event[] {
  let fd: number | null = null
  try {
    const f = eventsFile(project)
    if (!existsSync(f)) return []
    const size = statSync(f).size
    if (size <= 0) return []
    const readLen = Math.min(size, TAIL_EVENTS_BYTES)
    const offset = size - readLen
    fd = openSync(f, 'r')
    const buf = Buffer.allocUnsafe(readLen)
    let got = 0
    while (got < readLen) {
      const k = readSync(fd, buf, got, readLen - got, offset + got)
      if (k <= 0) break
      got += k
    }
    let text = buf.subarray(0, got).toString('utf8')
    // 从文件中间截断时丢掉首行残片（可能切在多字节 UTF-8 或 JSON 半行上）
    if (offset > 0) {
      const nl = text.indexOf('\n')
      if (nl >= 0) text = text.slice(nl + 1)
    }
    const lines = text.split('\n').filter(Boolean)
    return lines.slice(-n).map((l) => { try { return JSON.parse(l) as Event } catch { return null } }).filter((x): x is Event => x != null)
  } catch { return [] } finally {
    if (fd != null) { try { closeSync(fd) } catch { /* ignore */ } }
  }
}

/** 全部事件（运行日志要翻完整历史，不能只给尾巴） */
export function readAllEvents(project: string): Event[] {
  try {
    const f = eventsFile(project)
    if (!existsSync(f)) return []
    const text = readFileSync(f, 'utf8')
    const out: Event[] = []
    for (const line of text.split('\n')) {
      if (line.trim() === '') continue
      try { out.push(JSON.parse(line) as Event) } catch { /* 坏行跳过 */ }
    }
    return out
  } catch { return [] }
}

/**
 * 会话台账（2026-11-24，老板：token 消耗只算到最后一轮，重新生成/打回都没计进去）。
 *
 * 一个节点每次派工/审稿都会**新开一个子代理会话**（重新生成必换、打回续用原会话），
 * 而板子上只留最后一个 `childId` —— 按它统计就会丢掉旧会话的用量。这里追加式记下
 * 每个节点用过的会话 id（`.plan-board/sessions.ndjson`，一行一条，不重写文件）。
 *
 * 2026-11-25 补强：台账只是"线索"之一。真正的账本是 `usage.json` 的 `owner`
 * （会话 → 节点一次认定就永久记账），历史会话还能按运行锚点的 `subagent/catalog` 反推。
 * 台账漏行的老项目、台账建立之前的会话，都不会再在重新生成时被抹掉。
 */
export interface SessionRecord {
  /** 节点 id */
  id: string
  /** 子代理会话 id */
  childId: string
  /** write = 写手（派工），review = 审稿 */
  role: 'write' | 'review'
  at: string
}

export const sessionsFile = (project: string): string => join(project, '.plan-board', 'sessions.ndjson')

export function appendSession(project: string, id: string, childId: string, role: SessionRecord['role']): void {
  if (id === '' || childId === '') return
  try {
    mkdirSync(join(project, '.plan-board'), { recursive: true })
    appendFileSync(sessionsFile(project), JSON.stringify({ id, childId, role, at: new Date().toISOString() }) + '\n', 'utf8')
  } catch { /* 台账失败不影响派工 */ }
}

export function readSessions(project: string): SessionRecord[] {
  try {
    const f = sessionsFile(project)
    if (!existsSync(f)) return []
    const out: SessionRecord[] = []
    for (const line of readFileSync(f, 'utf8').split('\n')) {
      if (line.trim() === '') continue
      try {
        const o = JSON.parse(line) as { id?: unknown; childId?: unknown; role?: unknown; at?: unknown }
        const id = typeof o.id === 'string' ? o.id : ''
        const childId = typeof o.childId === 'string' ? o.childId : ''
        if (id === '' || childId === '') continue
        out.push({ id, childId, role: o.role === 'review' ? 'review' : 'write', at: String(o.at ?? '') })
      } catch { /* 坏行跳过 */ }
    }
    return out
  } catch { return [] }
}

export const runsDir = (project: string): string => join(project, '.plan-board', 'runs')

/**
 * 跑过的 runId 列表（只看文件名，不读内容 —— 用量补账按它找锚点 `wb-<runId>`）。
 * 没跑完的轮次也会列出来，是否收口由调用方看 `readRun().endedAt` 决定。
 */
export function listRunIds(project: string): string[] {
  try {
    const dir = runsDir(project)
    if (!existsSync(dir)) return []
    return readdirSync(dir)
      .filter((f) => f.toLowerCase().endsWith('.json'))
      .map((f) => f.slice(0, -'.json'.length))
      .filter((id) => id !== '')
  } catch { return [] }
}

/** 单条运行记录（坏文件/不存在 → null） */
export function readRun(project: string, runId: string): Record<string, unknown> | null {
  if (runId === '') return null
  try {
    const file = join(runsDir(project), runId + '.json')
    if (!existsSync(file)) return null
    return JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>
  } catch { return null }
}

/** 每轮一份运行记录：`.plan-board/runs/<runId>.json`（REQ §6） */
export function writeRun(project: string, record: Record<string, unknown>): string | null {
  try {
    const dir = runsDir(project)
    mkdirSync(dir, { recursive: true })
    const runId = String(record.runId ?? '')
    if (runId === '') return null
    const file = join(dir, runId + '.json')
    writeFileAtomic(file, JSON.stringify(record, null, 2), 'utf8')
    return file
  } catch {
    return null
  }
}

/** 最近的运行记录（按文件 mtime 倒序），坏文件跳过 */
export function tailRuns(project: string, limit = 50): Array<Record<string, unknown>> {
  try {
    const dir = runsDir(project)
    if (!existsSync(dir)) return []
    const files = readdirSync(dir)
      .filter((f) => f.toLowerCase().endsWith('.json'))
      .map((f) => ({ f, at: statSync(join(dir, f)).mtimeMs }))
      .sort((a, b) => b.at - a.at)
      .slice(0, Math.max(1, limit))
    const out: Array<Record<string, unknown>> = []
    for (const { f } of files) {
      try { out.push(JSON.parse(readFileSync(join(dir, f), 'utf8')) as Record<string, unknown>) } catch { /* 坏记录跳过 */ }
    }
    return out
  } catch { return [] }
}
