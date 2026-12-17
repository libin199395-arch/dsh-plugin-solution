/**
 * 多端会话原生 `seed` 无损同步与离线预校验模块（project 层，Prompt 406）。
 *
 * 目录约定：
 *  - 项目级原生种子：`<project>/.plan-board/im-seeds/<safeThreadStem>.jsonl.zstd`（无 zstd 时自动回退 `.jsonl.gz`）
 *  - 首页共享原生种子：`<dataRoot>/shared/im-home/seeds/<safeThreadStem>.jsonl.zstd`（随 `ASSET_SYNC_DIRS` 的 `shared` 自动云同步）
 *  - 首页无独立 dataRoot 时的本机兜底：`<stateDir>/home-im-seeds/<safeThreadStem>.jsonl.zstd`
 *
 * 严禁修改或删除宿主 `<DSH_HOME>/sessions/` 下任何文件（仅只读读取）。
 */
import { existsSync, mkdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import * as zlib from 'node:zlib'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { writeFileAtomic } from './fsretry.js'
import { safeImHistoryFileName } from './imhistory.js'
import { HOME_IM_SCOPE } from './imstore.js'
import { findSessionLog, parseFrames } from './sessionlog.js'

/** 单个种子文件体积上限（4 MB），超出则跳过写入防极端巨型会话拖慢云同步 */
export const MAX_IM_SEED_BYTES = 4 * 1024 * 1024

/** DSH 会话日志格式版本号（协议常量 `version = 0`，零外部运行时依赖） */
export const SEED_FORMAT_VERSION = 0

/** 连续流式 delta 打包为紧凑 `*-chunks` 存储行的最小长度 */
const MIN_CHUNK_RUN = 3

/** 允许出现在标准 `SessionEvent` 外层信封上的全部键 */
const ALLOWED_EVENT_ENVELOPE_KEYS: ReadonlySet<string> = new Set([
  'type',
  'seq',
  'time',
  'data',
  'surfaceOp',
  'sourceEventSeqs',
  'ignorable',
])

export const projectImSeedsDir = (project: string): string => join(project, '.plan-board', 'im-seeds')
export const sharedHomeImSeedsDir = (dataRoot: string): string => join(dataRoot, 'shared', 'im-home', 'seeds')
export const fallbackHomeImSeedsDir = (stateDir: string): string => join(stateDir, 'home-im-seeds')

/** 按作用域解析原生会话种子落盘目录（与 `resolveImHistoryDir` 完全对称） */
export function resolveImSeedsDir(opts: {
  project: string
  isHome?: boolean
  dataRoot?: string
  stateDir?: string
}): string {
  const isHome = opts.isHome === true || opts.project === HOME_IM_SCOPE
  if (!isHome) {
    const p = String(opts.project ?? '').trim()
    return p !== '' ? projectImSeedsDir(p) : ''
  }
  const dr = String(opts.dataRoot ?? '').trim()
  if (dr !== '') return sharedHomeImSeedsDir(dr)
  const sd = String(opts.stateDir ?? '').trim()
  return sd !== '' ? fallbackHomeImSeedsDir(sd) : ''
}

/** 复用 `safeImHistoryFileName(threadId)` 的防路径穿越命名规则，去掉末尾 `.json` 后缀 */
export function safeImSeedStem(threadId: string): string {
  const name = safeImHistoryFileName(threadId)
  return name.endsWith('.json') ? name.slice(0, -'.json'.length) : name
}

export interface PersistImSeedInput {
  threadId: string
  sessionId: string
  dshHome?: string
  memoryEvents?: readonly unknown[] | null
  log?: (msg: string, data?: Record<string, unknown>) => void
}

export interface PersistImSeedResult {
  written: boolean
  path?: string
  bytes?: number
  skippedReason?: string
}

export interface LoadedImSessionSeed {
  sessionId: string
  events: SessionEvent[]
  filePath: string
  bytes: number
}

function isPlainRecord(v: unknown): v is Record<string, unknown> {
  return v != null && typeof v === 'object' && !Array.isArray(v)
}

type SeedDeltaChunkKind = 'text-delta' | 'reasoning-delta' | 'tool-call-delta'
type SeedChunkRowTag = 'text-chunks' | 'reasoning-chunks' | 'tool-call-chunks'

interface SeedTextDeltaChunk {
  type: 'text-delta' | 'reasoning-delta'
  index: number
  text: string
}

interface SeedToolCallDeltaChunk {
  type: 'tool-call-delta'
  index: number
  id: string
  name?: string
  argumentsDelta: string
}

interface SeedPackableChunkEvent {
  type: 'assistant/chunk'
  seq: number
  time: number
  data: {
    turn: number
    step: number
    chunk: SeedTextDeltaChunk | SeedToolCallDeltaChunk
  }
}

interface SeedTextChunkRow {
  type: 'text-chunks' | 'reasoning-chunks'
  seq0: number
  time0: number
  data: {
    turn: number
    step: number
    index: number
    dt: number[]
    texts: string[]
  }
}

interface SeedToolCallChunkRow {
  type: 'tool-call-chunks'
  seq0: number
  time0: number
  data: {
    turn: number
    step: number
    index: number
    id: string
    name?: string
    dt: number[]
    args: string[]
  }
}

type SeedChunkRow = SeedTextChunkRow | SeedToolCallChunkRow

function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(value).length === keys.length && keys.every((k) => Object.hasOwn(value, k))
}

function classifySeedChunkEvent(event: unknown): SeedDeltaChunkKind | undefined {
  if (!isPlainRecord(event)) return undefined
  if (event.type !== 'assistant/chunk') return undefined
  if (!hasExactKeys(event, ['type', 'seq', 'time', 'data'])) return undefined
  if (!Number.isSafeInteger(event.seq) || (event.seq as number) < 0 || !Number.isSafeInteger(event.time)) {
    return undefined
  }
  const data = event.data
  if (!isPlainRecord(data) || !hasExactKeys(data, ['turn', 'step', 'chunk'])) return undefined
  if (typeof data.turn !== 'number' || typeof data.step !== 'number') return undefined
  const chunk = data.chunk
  if (!isPlainRecord(chunk) || typeof chunk.index !== 'number') return undefined
  switch (chunk.type) {
    case 'text-delta':
    case 'reasoning-delta':
      return hasExactKeys(chunk, ['type', 'index', 'text']) && typeof chunk.text === 'string'
        ? chunk.type
        : undefined
    case 'tool-call-delta': {
      const shapeOk = hasExactKeys(chunk, ['type', 'index', 'id', 'argumentsDelta'])
        || (hasExactKeys(chunk, ['type', 'index', 'id', 'name', 'argumentsDelta']) && typeof chunk.name === 'string')
      return shapeOk && typeof chunk.id === 'string' && typeof chunk.argumentsDelta === 'string'
        ? chunk.type
        : undefined
    }
    default:
      return undefined
  }
}

function continuesSeedChunkRun(
  prev: SeedPackableChunkEvent,
  next: SeedPackableChunkEvent,
  kind: SeedDeltaChunkKind,
): boolean {
  if (next.seq !== prev.seq + 1) return false
  if (!Number.isSafeInteger(next.time - prev.time)) return false
  if (next.data.turn !== prev.data.turn || next.data.step !== prev.data.step) return false
  if (next.data.chunk.index !== prev.data.chunk.index) return false
  if (kind !== 'tool-call-delta') return true
  const a = prev.data.chunk as SeedToolCallDeltaChunk
  const b = next.data.chunk as SeedToolCallDeltaChunk
  return a.id === b.id && Object.hasOwn(a, 'name') === Object.hasOwn(b, 'name') && a.name === b.name
}

function buildSeedChunkRow(kind: SeedDeltaChunkKind, run: readonly SeedPackableChunkEvent[]): SeedChunkRow {
  const first = run[0]
  const dt = run.slice(1).map((ev, i) => ev.time - run[i].time)
  const base = {
    turn: first.data.turn,
    step: first.data.step,
    index: first.data.chunk.index,
    dt,
  }
  const envelope = { seq0: first.seq, time0: first.time }
  if (kind === 'tool-call-delta') {
    const call = first.data.chunk as SeedToolCallDeltaChunk
    return {
      type: 'tool-call-chunks',
      ...envelope,
      data: {
        ...base,
        id: call.id,
        ...(Object.hasOwn(call, 'name') ? { name: call.name } : {}),
        args: run.map((ev) => (ev.data.chunk as SeedToolCallDeltaChunk).argumentsDelta),
      },
    }
  }
  const data = {
    ...base,
    texts: run.map((ev) => (ev.data.chunk as SeedTextDeltaChunk).text),
  }
  return kind === 'text-delta'
    ? { type: 'text-chunks', ...envelope, data }
    : { type: 'reasoning-chunks', ...envelope, data }
}

/**
 * 纯 TS 协议等价实现（等价于 DSH `packChunkRuns`）：
 * 将连续至少 3 条同块 `assistant/chunk`（`text-delta` / `reasoning-delta` / `tool-call-delta`）
 * 打包为紧凑 `*-chunks` 存储行；其余事件及长度 < 3 的片段按原序透传。
 */
export function packSeedChunkRuns(events: readonly unknown[]): unknown[] {
  const out: unknown[] = []
  let kind: SeedDeltaChunkKind | undefined
  let run: SeedPackableChunkEvent[] = []
  const flush = (): void => {
    if (kind !== undefined && run.length >= MIN_CHUNK_RUN) {
      out.push(buildSeedChunkRow(kind, run))
    } else if (run.length > 0) {
      out.push(...run)
    }
    kind = undefined
    run = []
  }
  for (const event of events) {
    const k = classifySeedChunkEvent(event)
    if (k === undefined) {
      flush()
      out.push(event)
      continue
    }
    const delta = event as SeedPackableChunkEvent
    const last = run[run.length - 1]
    if (k === kind && last !== undefined && continuesSeedChunkRun(last, delta, k)) {
      run.push(delta)
      continue
    }
    flush()
    kind = k
    run = [delta]
  }
  flush()
  return out
}

function throwMalformedRow(tag: SeedChunkRowTag, why: string): never {
  throw new Error(`malformed ${tag} storage row: ${why}`)
}

function validateSeedRunData(
  tag: SeedChunkRowTag,
  data: Record<string, unknown>,
  payloadKey: 'texts' | 'args',
): string[] {
  if (typeof data.turn !== 'number' || typeof data.step !== 'number' || typeof data.index !== 'number') {
    throwMalformedRow(tag, 'turn/step/index must be numbers')
  }
  const payload = data[payloadKey]
  if (!Array.isArray(payload) || payload.length === 0 || payload.some((entry) => typeof entry !== 'string')) {
    throwMalformedRow(tag, `${payloadKey} must be a non-empty string array`)
  }
  const dt = data.dt
  if (!Array.isArray(dt) || dt.some((gap) => !Number.isSafeInteger(gap))) {
    throwMalformedRow(tag, 'dt must be an array of safe integers')
  }
  if (dt.length !== payload.length - 1) {
    throwMalformedRow(tag, `dt length ${dt.length} does not match ${payload.length} members`)
  }
  return payload as string[]
}

/**
 * 纯 TS 协议等价实现（等价于 DSH `decodeStorageRecord`）：
 * 将单条 JSONL 存储记录解包为标准事件数组；非 `*-chunks` 记录原样返回 `[value]`，
 * 畸形 `chunk-row` 立即抛错。
 */
export function decodeSeedStorageRecord(value: unknown): unknown[] {
  if (!isPlainRecord(value)) return [value]
  const tag = value.type
  if (tag !== 'text-chunks' && tag !== 'reasoning-chunks' && tag !== 'tool-call-chunks') {
    return [value]
  }
  if (!hasExactKeys(value, ['type', 'seq0', 'time0', 'data'])) {
    throwMalformedRow(tag, 'envelope must be exactly {type, seq0, time0, data}')
  }
  if (!Number.isSafeInteger(value.seq0) || (value.seq0 as number) < 0) {
    throwMalformedRow(tag, 'seq0 must be a non-negative safe integer')
  }
  if (!Number.isSafeInteger(value.time0)) {
    throwMalformedRow(tag, 'time0 must be a safe integer')
  }
  const data = value.data
  if (!isPlainRecord(data)) {
    throwMalformedRow(tag, 'data must be a plain object')
  }
  let payload: string[]
  if (tag === 'tool-call-chunks') {
    const withName = hasExactKeys(data, ['turn', 'step', 'index', 'id', 'name', 'dt', 'args'])
    if (!withName && !hasExactKeys(data, ['turn', 'step', 'index', 'id', 'dt', 'args'])) {
      throwMalformedRow(tag, 'data must be exactly {turn, step, index, id, name?, dt, args}')
    }
    if (typeof data.id !== 'string' || (withName && typeof data.name !== 'string')) {
      throwMalformedRow(tag, 'id (and name when present) must be strings')
    }
    payload = validateSeedRunData(tag, data, 'args')
  } else {
    if (!hasExactKeys(data, ['turn', 'step', 'index', 'dt', 'texts'])) {
      throwMalformedRow(tag, 'data must be exactly {turn, step, index, dt, texts}')
    }
    payload = validateSeedRunData(tag, data, 'texts')
  }

  const seq0 = value.seq0 as number
  const time0 = value.time0 as number
  const dt = data.dt as number[]
  if (!Number.isSafeInteger(seq0 + (payload.length - 1))) {
    throwMalformedRow(tag, 'member seqs must stay safe integers')
  }
  let checkTime = time0
  for (const gap of dt) {
    checkTime += gap
    if (!Number.isSafeInteger(checkTime)) {
      throwMalformedRow(tag, 'member times must stay safe integers')
    }
  }

  const turn = data.turn as number
  const step = data.step as number
  const index = data.index as number
  const events: unknown[] = []
  let time = time0
  for (let k = 0; k < payload.length; k += 1) {
    if (k > 0) time += dt[k - 1]
    let chunk: SeedTextDeltaChunk | SeedToolCallDeltaChunk
    if (tag === 'text-chunks') {
      chunk = { type: 'text-delta', index, text: payload[k] }
    } else if (tag === 'reasoning-chunks') {
      chunk = { type: 'reasoning-delta', index, text: payload[k] }
    } else {
      chunk = {
        type: 'tool-call-delta',
        index,
        id: data.id as string,
        ...(Object.hasOwn(data, 'name') ? { name: data.name as string } : {}),
        argumentsDelta: payload[k],
      }
    }
    events.push({
      type: 'assistant/chunk',
      seq: seq0 + k,
      time,
      data: { turn, step, chunk },
    })
  }
  return events
}

/**
 * 离线结构不变量预校验（零外部运行时依赖，替代 `Session.create`）：
 * 校验外层信封键集合、`type`/`seq`/`time`/`data`/`ignorable`、`request/header` 必填字段与消息载荷基础形态。
 * 任何一项不满足安全返回 `false`，绝不抛错。
 */
export function validateSeedEventsOffline(events: readonly unknown[]): boolean {
  if (events.length === 0) return false
  for (const raw of events) {
    if (!isPlainRecord(raw)) return false
    for (const key of Object.keys(raw)) {
      if (!ALLOWED_EVENT_ENVELOPE_KEYS.has(key)) return false
    }
    const type = raw.type
    if (typeof type !== 'string' || type.trim() === '' || type === 'request/header-delta') {
      return false
    }
    if (!Number.isSafeInteger(raw.seq) || (raw.seq as number) < 0) return false
    if (!Number.isSafeInteger(raw.time)) return false
    if (raw.data === undefined) return false
    if (raw.ignorable !== undefined && raw.ignorable !== true) return false
    if (raw.sourceEventSeqs !== undefined) {
      if (
        !Array.isArray(raw.sourceEventSeqs)
        || raw.sourceEventSeqs.some((s) => !Number.isSafeInteger(s) || (s as number) < 0)
      ) {
        return false
      }
    }

    if (type === 'request/header') {
      if (!isPlainRecord(raw.data)) return false
      if (raw.data.reason === 'fallback') return false
      const header = raw.data.header
      if (!isPlainRecord(header)) return false
      const config = header.config
      if (!isPlainRecord(config)) return false
      if (typeof config.provider !== 'string' || config.provider.trim() === '') return false
      if (typeof config.model !== 'string' || config.model.trim() === '') return false
      if (
        config.reasoningEffort !== undefined
        && (typeof config.reasoningEffort !== 'string' || config.reasoningEffort.trim() === '')
      ) {
        return false
      }
    } else if (type === 'user/message' || type === 'assistant/message' || type === 'tool/result') {
      if (!isPlainRecord(raw.data)) return false
      if (type === 'user/message') {
        if (raw.data.content === undefined) return false
      } else {
        if (!isPlainRecord(raw.data.message)) return false
      }
      if (raw.surfaceOp !== undefined) {
        const op = raw.surfaceOp
        const validOp = (typeof op === 'string' && op.trim() !== '') || isPlainRecord(op)
        if (!validOp) return false
      }
    }
  }
  return true
}

function zstdCompress(buf: Uint8Array): Buffer | null {
  const fn = (zlib as { zstdCompressSync?: (b: Uint8Array) => Uint8Array }).zstdCompressSync
  if (typeof fn !== 'function') return null
  try {
    return Buffer.from(fn(buf))
  } catch {
    return null
  }
}

function zstdDecompressSingle(buf: Uint8Array): string | null {
  const fn = (zlib as { zstdDecompressSync?: (b: Uint8Array) => Uint8Array }).zstdDecompressSync
  if (typeof fn !== 'function') return null
  try {
    return Buffer.from(fn(buf)).toString('utf8')
  } catch {
    return null
  }
}

function parseGzRecords(buf: Uint8Array): unknown[] {
  const text = zlib.gunzipSync(buf).toString('utf8')
  const out: unknown[] = []
  for (const line of text.split('\n')) {
    const trimmed = line.trim()
    if (trimmed === '') continue
    try {
      out.push(JSON.parse(trimmed))
    } catch {
      // 遇到损坏行立即终止，保留前面已解出的合法前缀
      break
    }
  }
  return out
}

function splitHeaderAndBodyJsonl(text: string): { headerSessionId: string; body: string } | null {
  const nl = text.indexOf('\n')
  if (nl < 0) return null
  const firstLine = text.slice(0, nl).trim()
  if (firstLine === '') return null
  try {
    const parsed = JSON.parse(firstLine) as unknown
    if (!isPlainRecord(parsed) || parsed.type !== 'session') return null
    const id = typeof parsed.id === 'string' ? parsed.id.trim() : ''
    return { headerSessionId: id, body: text.slice(nl + 1) }
  } catch {
    return null
  }
}

/**
 * 从原始存储记录中解包、校验 `seq` 连续性、裁剪至最后一个完全闭合的 `turn/end`（或紧随其后的 `session/end-seed`），
 * 并执行纯 TS 离线不变量预校验（`validateSeedEventsOffline`）。校验失败安全返回空数组，绝不抛错。
 */
export function extractClosedSeedEvents(rawRecords: readonly unknown[]): {
  headerSessionId: string
  events: SessionEvent[]
} {
  let headerSessionId = ''
  const decoded: SessionEvent[] = []

  for (const row of rawRecords) {
    if (isPlainRecord(row) && row.type === 'session') {
      if (typeof row.id === 'string' && row.id.trim() !== '') {
        headerSessionId = row.id.trim()
      }
      continue
    }
    try {
      const expanded = decodeSeedStorageRecord(row)
      for (const ev of expanded) decoded.push(ev as SessionEvent)
    } catch {
      // 单行解包异常即终止，保留前面已解出的合法前缀
      break
    }
  }

  // 验证 seq 从 0 开始严格连续，遇断层立即截断
  let contiguousLen = 0
  for (let i = 0; i < decoded.length; i += 1) {
    const ev = decoded[i] as unknown
    if (!isPlainRecord(ev) || ev.seq !== i) break
    contiguousLen = i + 1
  }
  if (contiguousLen === 0) return { headerSessionId, events: [] }
  const contiguous = decoded.slice(0, contiguousLen)

  // 寻找最后一个完全闭合的安全边界（无未闭合 turn/step）
  let openTurns = 0
  let openSteps = 0
  let lastSafeLen = 0
  let afterClosedTurn = false

  for (let i = 0; i < contiguous.length; i += 1) {
    const ev = contiguous[i]
    const type = ev.type
    if (type === 'turn/start') {
      openTurns += 1
      afterClosedTurn = false
    } else if (type === 'step/start') {
      openSteps += 1
      afterClosedTurn = false
    } else if (type === 'step/end') {
      if (openSteps <= 0) break
      openSteps -= 1
      afterClosedTurn = false
    } else if (type === 'turn/end') {
      if (openTurns <= 0 || openSteps !== 0) break
      openTurns -= 1
      if (openTurns === 0 && openSteps === 0) {
        lastSafeLen = i + 1
        afterClosedTurn = true
      }
    } else if (type === 'session/end-seed') {
      if (openTurns === 0 && openSteps === 0 && afterClosedTurn) {
        lastSafeLen = i + 1
      }
    } else if (openTurns === 0 && openSteps === 0) {
      afterClosedTurn = false
    }
  }

  if (lastSafeLen === 0) return { headerSessionId, events: [] }
  const closedEvents = contiguous.slice(0, lastSafeLen)

  // 离线预校验 DSH Session 结构不变量（envelope、request/header、消息与 surfaceOp 形态）
  if (!validateSeedEventsOffline(closedEvents)) {
    return { headerSessionId, events: [] }
  }

  return { headerSessionId, events: closedEvents }
}

function writePackedSeed(
  seedsDir: string,
  stem: string,
  threadId: string,
  sessionId: string,
  closedEvents: readonly SessionEvent[],
  log?: (msg: string, data?: Record<string, unknown>) => void,
): PersistImSeedResult {
  const packed = packSeedChunkRuns(closedEvents)
  const bodyJsonl = packed.map((rec) => JSON.stringify(rec)).join('\n') + '\n'
  const headerLine = JSON.stringify({
    type: 'session',
    version: SEED_FORMAT_VERSION,
    id: sessionId,
    seedExportedAt: Date.now(),
  })
  const rawBuf = Buffer.from(`${headerLine}\n${bodyJsonl}`, 'utf8')

  const zstdBuf = zstdCompress(rawBuf)
  const ext: '.jsonl.zstd' | '.jsonl.gz' = zstdBuf != null ? '.jsonl.zstd' : '.jsonl.gz'
  const otherExt: '.jsonl.zstd' | '.jsonl.gz' = ext === '.jsonl.zstd' ? '.jsonl.gz' : '.jsonl.zstd'
  const compressed = zstdBuf ?? zlib.gzipSync(rawBuf)

  if (compressed.length > MAX_IM_SEED_BYTES) {
    log?.('im session seed skipped: exceeds max size', {
      threadId,
      sessionId,
      bytes: compressed.length,
      maxBytes: MAX_IM_SEED_BYTES,
    })
    return { written: false, bytes: compressed.length, skippedReason: 'too-large' }
  }

  const targetPath = join(seedsDir, `${stem}${ext}`)
  const otherPath = join(seedsDir, `${stem}${otherExt}`)

  if (existsSync(targetPath)) {
    try {
      const existingBuf = readFileSync(targetPath)
      if (existingBuf.equals(compressed)) {
        try { if (existsSync(otherPath)) rmSync(otherPath, { force: true }) } catch { /* ignore */ }
        return { written: false, path: targetPath, bytes: existingBuf.length, skippedReason: 'unchanged' }
      }
      const existingText = ext === '.jsonl.zstd'
        ? zstdDecompressSingle(existingBuf)
        : zlib.gunzipSync(existingBuf).toString('utf8')
      if (existingText != null) {
        const split = splitHeaderAndBodyJsonl(existingText)
        if (split != null && split.headerSessionId === sessionId && split.body === bodyJsonl) {
          try { if (existsSync(otherPath)) rmSync(otherPath, { force: true }) } catch { /* ignore */ }
          return { written: false, path: targetPath, bytes: existingBuf.length, skippedReason: 'unchanged' }
        }
      }
    } catch { /* 旧文件损坏或读取失败时直接覆写 */ }
  }

  mkdirSync(seedsDir, { recursive: true })
  writeFileAtomic(targetPath, compressed)
  try { if (existsSync(otherPath)) rmSync(otherPath, { force: true }) } catch { /* ignore */ }
  return { written: true, path: targetPath, bytes: compressed.length }
}

/**
 * 紧凑写入/增量更新指定会话的原生 `seed` 文件：
 *  1. 优先从内存活体 `memoryEvents`（零刷盘延迟）获取，否则从本机 `<DSH_HOME>/sessions/` 只读获取；
 *  2. 严格裁剪至闭合 `turn/end` 并离线预校验，`packChunkRuns` 封包后使用 zstd（无 zstd 回退 gzip）原子落盘；
 *  3. 内容未变更时跳过写盘（零无谓云同步推送）；超过 4 MB 上限时跳过并记日志。
 */
export function persistImSessionSeed(
  seedsDir: string,
  input: PersistImSeedInput,
): PersistImSeedResult {
  const dir = String(seedsDir ?? '').trim()
  const tid = String(input.threadId ?? '').trim()
  const sid = String(input.sessionId ?? '').trim()
  if (dir === '' || tid === '' || sid === '') {
    return { written: false, skippedReason: 'invalid-input' }
  }
  const stem = safeImSeedStem(tid)

  // 1. 优先使用内存活体事件流
  if (Array.isArray(input.memoryEvents) && input.memoryEvents.length > 0) {
    const { events: closedEvents } = extractClosedSeedEvents(input.memoryEvents)
    if (closedEvents.length === 0) {
      return { written: false, skippedReason: 'no-closed-events' }
    }
    return writePackedSeed(dir, stem, tid, sid, closedEvents, input.log)
  }

  // 2. 回退本机只读磁盘会话日志
  const home = String(input.dshHome ?? '').trim() || (process.env.DSH_HOME ?? join(homedir(), '.dsh'))
  const diskFile = findSessionLog(home, sid)
  if (diskFile == null) {
    return { written: false, skippedReason: 'not-found' }
  }
  let diskSize = 0
  try {
    diskSize = statSync(diskFile).size
  } catch {
    return { written: false, skippedReason: 'stat-failed' }
  }
  if (diskSize === 0) {
    return { written: false, skippedReason: 'empty' }
  }
  if (diskSize > MAX_IM_SEED_BYTES) {
    input.log?.('im session seed skipped: exceeds max size', {
      threadId: tid,
      sessionId: sid,
      bytes: diskSize,
      maxBytes: MAX_IM_SEED_BYTES,
    })
    return { written: false, bytes: diskSize, skippedReason: 'too-large' }
  }

  let rawDiskBuf: Buffer
  try {
    rawDiskBuf = readFileSync(diskFile)
  } catch {
    return { written: false, skippedReason: 'read-failed' }
  }
  if (rawDiskBuf.length === 0) {
    return { written: false, skippedReason: 'empty' }
  }
  if (rawDiskBuf.length > MAX_IM_SEED_BYTES) {
    input.log?.('im session seed skipped: exceeds max size', {
      threadId: tid,
      sessionId: sid,
      bytes: rawDiskBuf.length,
      maxBytes: MAX_IM_SEED_BYTES,
    })
    return { written: false, bytes: rawDiskBuf.length, skippedReason: 'too-large' }
  }

  const rawRecords = parseFrames(rawDiskBuf)
  const { headerSessionId, events: closedEvents } = extractClosedSeedEvents(rawRecords)
  if (closedEvents.length === 0) {
    return { written: false, skippedReason: 'no-closed-events' }
  }

  // 本机日志已是合法 .jsonl.zstd 且元头匹配 sessionId 且 <= 4MB：直接无损复用，字节一致则零写盘
  if (diskFile.endsWith('.jsonl.zstd') && headerSessionId === sid) {
    const zstdPath = join(dir, `${stem}.jsonl.zstd`)
    const gzPath = join(dir, `${stem}.jsonl.gz`)
    if (existsSync(zstdPath)) {
      try {
        const existingBuf = readFileSync(zstdPath)
        if (existingBuf.length === rawDiskBuf.length && existingBuf.equals(rawDiskBuf)) {
          try { if (existsSync(gzPath)) rmSync(gzPath, { force: true }) } catch { /* ignore */ }
          return { written: false, path: zstdPath, bytes: existingBuf.length, skippedReason: 'unchanged' }
        }
      } catch { /* 旧文件读取失败时直接覆写 */ }
    }
    mkdirSync(dir, { recursive: true })
    writeFileAtomic(zstdPath, rawDiskBuf)
    try { if (existsSync(gzPath)) rmSync(gzPath, { force: true }) } catch { /* ignore */ }
    return { written: true, path: zstdPath, bytes: rawDiskBuf.length }
  }

  return writePackedSeed(dir, stem, tid, sid, closedEvents, input.log)
}

/**
 * 读取、解包、闭合裁剪并离线预校验指定线程的原生会话种子。
 * 按 `.jsonl.zstd` → `.jsonl.gz` 依次查找；缺失、损坏、未通过预校验或 `expectedSessionId` 不匹配时静默返回 `null`。
 */
export function readImSessionSeed(
  seedsDir: string,
  threadId: string,
  expectedSessionId?: string,
): LoadedImSessionSeed | null {
  const dir = String(seedsDir ?? '').trim()
  const tid = String(threadId ?? '').trim()
  if (dir === '' || tid === '') return null

  const stem = safeImSeedStem(tid)
  const exp = String(expectedSessionId ?? '').trim()
  const candidates: Array<{ filePath: string; kind: 'zstd' | 'gz' }> = [
    { filePath: join(dir, `${stem}.jsonl.zstd`), kind: 'zstd' },
    { filePath: join(dir, `${stem}.jsonl.gz`), kind: 'gz' },
  ]

  for (const { filePath, kind } of candidates) {
    if (!existsSync(filePath)) continue
    try {
      const buf = readFileSync(filePath)
      if (buf.length === 0) continue
      const rawRecords = kind === 'zstd' ? parseFrames(buf) : parseGzRecords(buf)
      if (rawRecords.length === 0) continue
      const { headerSessionId, events } = extractClosedSeedEvents(rawRecords)
      if (exp !== '' && headerSessionId !== '' && headerSessionId !== exp) {
        continue
      }
      if (events.length === 0) continue
      return {
        sessionId: headerSessionId || exp,
        events,
        filePath,
        bytes: buf.length,
      }
    } catch {
      // 文件损坏或解压失败静默跳过，尝试下一候选或回退历史快照
    }
  }

  return null
}

/** 同时删除指定线程对应的 `.jsonl.zstd` 与 `.jsonl.gz` 种子文件（不存在静默忽略） */
export function deleteImSessionSeed(seedsDir: string, threadId: string): void {
  const dir = String(seedsDir ?? '').trim()
  const tid = String(threadId ?? '').trim()
  if (dir === '' || tid === '') return
  const stem = safeImSeedStem(tid)
  for (const ext of ['.jsonl.zstd', '.jsonl.gz'] as const) {
    const filePath = join(dir, `${stem}${ext}`)
    try {
      if (existsSync(filePath)) rmSync(filePath, { force: true })
    } catch { /* 清理失败不阻断删除主流程 */ }
  }
}
