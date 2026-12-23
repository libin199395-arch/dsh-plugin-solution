/**
 * 工作台助手单轮事件增量双源独立游标与防重放纯逻辑模块（schedule 层，零 I/O，便于 Node 原生行为单测）。
 *
 * 根治问题：
 *  1. 内存事件流 `agent.session.events` 与兜底事件流 `readSessionEvents(sid)` 严格分离各自基线长度，严禁跨源混用游标；
 *  2. 无法确认回退事件流发送前水位（`prevFallbackLen == null`）且会话本就存在历史记录时，绝不执行 `slice(0)` 盲扫历史；
 *  3. 即使增量数组非空，也通过原生消息 ID、时间戳与尾部指纹校验，防止旧轮次助手正文、旧模型名与旧审批卡被复读到本轮。
 */
import {
  extractChatMessagesFromEvents,
  extractTurnEndFromEvents,
  type ChatMessageItem,
  type TurnEndInfo,
} from '../session-diag.js'

const SYNTHETIC_MSG_ID_RE = /^(?:u|a)-\d+$/
const TURN_TIME_JITTER_MS = 500

export interface ImTurnBaseline {
  /** 发送前内存 agent.session.events 长度；未挂载内存事件流时为 null */
  prevMemLen: number | null
  /** 发送前兜底事件流 readSessionEvents(sid) 长度；读取不可用或抛异常时为 null */
  prevFallbackLen: number | null
  /** 发送前已观察到的历史消息条数 */
  prevKnownMessageCount: number
  /** 本轮启动时间戳（ms） */
  turnStartedAtMs: number
  /** 发送前已知的非合成原生消息 ID 集合 */
  prevKnownMessageIds: ReadonlySet<string>
  /** 发送前已知最大轮次号 */
  prevMaxTurn: number
  /** 发送前最后一条助手消息指纹（文本 + 模型 + 审批动作） */
  prevLastAssistantFingerprint: string
  /** 发送前已知最后一条消息或事件的时间戳（ms，0 表示未知） */
  prevLastEventAtMs: number
}

export interface CaptureImTurnBaselineInput {
  memEvents: readonly unknown[] | null
  readFallbackEvents?: (() => readonly unknown[] | null) | null
  prevKnownMessages?: readonly ChatMessageItem[]
  nowMs?: number
}

export interface SliceImTurnDeltaInput {
  baseline: ImTurnBaseline
  memEvents: readonly unknown[] | null
  readFallbackEvents?: (() => readonly unknown[] | null) | null
}

export interface SliceImTurnDeltaResult {
  source: 'memory' | 'fallback' | 'none'
  deltaEvents: readonly unknown[]
  blockedBlindScan: boolean
}

export interface ExtractFreshImTurnReplyInput {
  deltaEvents: readonly unknown[]
  baseline: ImTurnBaseline
  projectDir?: string
  expectedProvider?: string
  expectedModel?: string
  expectedReasoningEffort?: string
}

export interface ExtractFreshImTurnReplyResult {
  replyText: string
  replyUiActions?: ChatMessageItem['uiActions']
  deltaMetricsModel: string
  hasNewAssistantText: boolean
  hasNewToolActivity: boolean
  turnEnd: TurnEndInfo
  rejectedStaleCount: number
}

function parseTimestampMs(raw: unknown): number {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) return raw
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (trimmed === '') return 0
    const parsed = Date.parse(trimmed)
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0
  }
  return 0
}

function isNativeMessageId(id: unknown): id is string {
  if (typeof id !== 'string') return false
  const s = id.trim()
  return s !== '' && !SYNTHETIC_MSG_ID_RE.test(s)
}

function assistantMessageFingerprint(msg: ChatMessageItem): string {
  const text = String(msg.text ?? '').trim()
  const model = String(msg.model ?? '').trim()
  const actions = Array.isArray(msg.uiActions)
    ? msg.uiActions.map((a) => `${a.kind}:${a.confirmToken ?? a.unitId ?? a.label ?? ''}`).join('|')
    : ''
  return `${model}\0${text}\0${actions}`
}

function extractRawEventTimeMs(raw: unknown): number {
  if (raw == null || typeof raw !== 'object') return 0
  const ev = raw as { time?: unknown; timestamp?: unknown; at?: unknown }
  return parseTimestampMs(ev.time) || parseTimestampMs(ev.timestamp) || parseTimestampMs(ev.at)
}

function extractRawEventTurn(raw: unknown): number {
  if (raw == null || typeof raw !== 'object') return 0
  const data = (raw as { data?: Record<string, unknown> }).data
  if (data == null || typeof data !== 'object') return 0
  return typeof data.turn === 'number' && Number.isFinite(data.turn) ? Math.floor(data.turn) : 0
}

function isToolActivityEvent(raw: unknown): boolean {
  if (raw == null || typeof raw !== 'object') return false
  const type = (raw as { type?: unknown }).type
  return type === 'tool/call' || type === 'tool/result'
}

function isEventStrictlyBeforeBaseline(raw: unknown, baseline: ImTurnBaseline): boolean {
  const t = extractRawEventTimeMs(raw)
  return t > 0 && t < baseline.turnStartedAtMs
}

function isEventBeforeTurnWindow(raw: unknown, baseline: ImTurnBaseline): boolean {
  const t = extractRawEventTimeMs(raw)
  return t > 0 && t < baseline.turnStartedAtMs - TURN_TIME_JITTER_MS
}

function scanEventsMetadata(
  events: readonly unknown[] | null,
  knownIds: Set<string>,
  state: { maxTurn: number; lastEventAtMs: number },
): void {
  if (!Array.isArray(events) || events.length === 0) return
  for (const raw of events) {
    if (raw == null || typeof raw !== 'object') continue
    const t = extractRawEventTimeMs(raw)
    if (t > state.lastEventAtMs) state.lastEventAtMs = t
    const ev = raw as { data?: Record<string, unknown> }
    const data = ev.data
    if (data == null || typeof data !== 'object') continue
    const turnNum = typeof data.turn === 'number' && Number.isFinite(data.turn) ? Math.floor(data.turn) : 0
    if (turnNum > state.maxTurn) state.maxTurn = turnNum
    const msg = data.message as { id?: unknown } | undefined
    if (msg != null && typeof msg === 'object' && isNativeMessageId(msg.id)) {
      knownIds.add(msg.id.trim())
    }
    if (isNativeMessageId(data.id)) {
      knownIds.add(data.id.trim())
    }
  }
}

/**
 * 发送前采集双源独立基线水位与历史指纹（内存事件流与回退事件流互不混用）。
 */
export function captureImTurnBaseline(input: CaptureImTurnBaselineInput): ImTurnBaseline {
  const turnStartedAtMs = typeof input.nowMs === 'number' && Number.isFinite(input.nowMs) && input.nowMs > 0
    ? input.nowMs
    : Date.now()
  const prevMemLen = Array.isArray(input.memEvents) ? input.memEvents.length : null

  let fallbackEvents: readonly unknown[] | null = null
  if (typeof input.readFallbackEvents === 'function') {
    try {
      const raw = input.readFallbackEvents()
      if (Array.isArray(raw)) fallbackEvents = raw
    } catch {
      fallbackEvents = null
    }
  }
  const prevFallbackLen = fallbackEvents != null ? fallbackEvents.length : null

  const knownIds = new Set<string>()
  const metaState = { maxTurn: 0, lastEventAtMs: 0 }
  let prevLastAssistantFingerprint = ''

  const knownMsgs = Array.isArray(input.prevKnownMessages) ? input.prevKnownMessages : []
  for (const m of knownMsgs) {
    if (m == null) continue
    if (isNativeMessageId(m.id)) knownIds.add(m.id.trim())
    if (typeof m.turn === 'number' && Number.isFinite(m.turn) && m.turn > metaState.maxTurn) {
      metaState.maxTurn = Math.floor(m.turn)
    }
    const atMs = parseTimestampMs(m.at)
    if (atMs > metaState.lastEventAtMs) metaState.lastEventAtMs = atMs
    if (m.role === 'assistant' && (String(m.text ?? '').trim() !== '' || (m.uiActions?.length ?? 0) > 0)) {
      prevLastAssistantFingerprint = assistantMessageFingerprint(m)
    }
  }

  scanEventsMetadata(input.memEvents, knownIds, metaState)
  scanEventsMetadata(fallbackEvents, knownIds, metaState)

  return {
    prevMemLen,
    prevFallbackLen,
    prevKnownMessageCount: knownMsgs.length,
    turnStartedAtMs,
    prevKnownMessageIds: knownIds,
    prevMaxTurn: metaState.maxTurn,
    prevLastAssistantFingerprint,
    prevLastEventAtMs: metaState.lastEventAtMs,
  }
}

function sessionHasPriorHistory(baseline: ImTurnBaseline, candidateEvents: readonly unknown[]): boolean {
  if (baseline.prevKnownMessageCount > 0) return true
  if (baseline.prevKnownMessageIds.size > 0) return true
  if (baseline.prevMaxTurn > 0) return true
  if (baseline.prevLastAssistantFingerprint !== '') return true
  if (baseline.prevLastEventAtMs > 0 && baseline.prevLastEventAtMs < baseline.turnStartedAtMs) return true
  return candidateEvents.some((ev) => isEventStrictlyBeforeBaseline(ev, baseline))
}

/**
 * 在无法走常规正向游标切片（如长上下文压缩导致数组缩短、就地重写或缺少基线水位）时，
 * 逐条过滤出严格属于本轮的事件，绝不执行 `slice(0)` 盲扫历史。
 */
export function extractStrictPostBaselineEvents(
  events: readonly unknown[],
  baseline: ImTurnBaseline,
): readonly unknown[] {
  if (!Array.isArray(events) || events.length === 0) return []
  const minTime = baseline.turnStartedAtMs - TURN_TIME_JITTER_MS
  const out: unknown[] = []
  for (const raw of events) {
    if (raw == null || typeof raw !== 'object') continue
    const evTime = extractRawEventTimeMs(raw)
    const strictByTime = evTime > 0
      && evTime >= minTime
      && (baseline.prevLastEventAtMs <= 0 || evTime > baseline.prevLastEventAtMs)
    if (strictByTime) {
      out.push(raw)
      continue
    }
    if (baseline.prevMaxTurn > 0) {
      const evTurn = extractRawEventTurn(raw)
      if (evTurn > baseline.prevMaxTurn && (evTime === 0 || evTime >= minTime)) {
        out.push(raw)
      }
    }
  }
  return out
}

/**
 * 严格按各自基线游标切取本轮新增事件：
 *  - 优先按 `memEvents` 常规正向游标切片（`memEvents.length > baseline.prevMemLen`）；
 *  - 当 `memEvents` 常规切片为空（压缩/滞后/无内存基线有历史）时，先尝试对 `memEvents` 提取严格本轮新事件，
 *    若仍为空则继续读取 `readFallbackEvents`（先常规游标切片，再严格后基线过滤）；
 *  - 双源均无本轮严格新增事件时返回空数组（无基线且有历史时保持 `blockedBlindScan: true`），绝不盲扫复读旧消息。
 */
export function sliceImTurnDeltaEvents(input: SliceImTurnDeltaInput): SliceImTurnDeltaResult {
  const { baseline, memEvents } = input
  const hasMem = Array.isArray(memEvents)
  const hasFallbackFn = typeof input.readFallbackEvents === 'function'
  let sawBlockedBlindScan = false

  if (hasMem) {
    if (baseline.prevMemLen != null) {
      if (memEvents.length > baseline.prevMemLen) {
        return {
          source: 'memory',
          deltaEvents: memEvents.slice(baseline.prevMemLen),
          blockedBlindScan: false,
        }
      }
      if (memEvents.length > 0) {
        const strictMem = extractStrictPostBaselineEvents(memEvents, baseline)
        if (strictMem.length > 0) {
          return { source: 'memory', deltaEvents: strictMem, blockedBlindScan: false }
        }
      }
    } else if (memEvents.length > 0) {
      if (!sessionHasPriorHistory(baseline, memEvents)) {
        return { source: 'memory', deltaEvents: memEvents.slice(0), blockedBlindScan: false }
      }
      const strictMem = extractStrictPostBaselineEvents(memEvents, baseline)
      if (strictMem.length > 0) {
        return { source: 'memory', deltaEvents: strictMem, blockedBlindScan: false }
      }
      sawBlockedBlindScan = true
    }
  }

  if (hasFallbackFn) {
    let fallbackEvents: readonly unknown[] | null = null
    try {
      const raw = input.readFallbackEvents!()
      if (Array.isArray(raw)) fallbackEvents = raw
    } catch {
      fallbackEvents = null
    }
    if (fallbackEvents != null && fallbackEvents.length > 0) {
      if (baseline.prevFallbackLen != null) {
        if (fallbackEvents.length > baseline.prevFallbackLen) {
          return {
            source: 'fallback',
            deltaEvents: fallbackEvents.slice(baseline.prevFallbackLen),
            blockedBlindScan: false,
          }
        }
        const strictFb = extractStrictPostBaselineEvents(fallbackEvents, baseline)
        if (strictFb.length > 0) {
          return { source: 'fallback', deltaEvents: strictFb, blockedBlindScan: false }
        }
      } else {
        if (!sessionHasPriorHistory(baseline, fallbackEvents)) {
          return { source: 'fallback', deltaEvents: fallbackEvents.slice(0), blockedBlindScan: false }
        }
        const strictFb = extractStrictPostBaselineEvents(fallbackEvents, baseline)
        if (strictFb.length > 0) {
          return { source: 'fallback', deltaEvents: strictFb, blockedBlindScan: false }
        }
        sawBlockedBlindScan = true
      }
    }
  }

  if (sawBlockedBlindScan) {
    return { source: 'none', deltaEvents: [], blockedBlindScan: true }
  }
  return {
    source: hasMem ? 'memory' : (hasFallbackFn ? 'fallback' : 'none'),
    deltaEvents: [],
    blockedBlindScan: false,
  }
}

function isFreshAssistantTurnMessage(msg: ChatMessageItem, baseline: ImTurnBaseline): boolean {
  const atMs = parseTimestampMs(msg.at)
  const minTime = baseline.turnStartedAtMs - TURN_TIME_JITTER_MS
  if (atMs > 0 && atMs < minTime) {
    return false
  }
  if (isNativeMessageId(msg.id) && baseline.prevKnownMessageIds.has(msg.id.trim())) {
    if (
      atMs === 0
      || atMs < minTime
      || (baseline.prevLastEventAtMs > 0 && atMs <= baseline.prevLastEventAtMs)
      || assistantMessageFingerprint(msg) === baseline.prevLastAssistantFingerprint
    ) {
      return false
    }
    return true
  }
  if (
    atMs === 0
    && msg.role === 'assistant'
    && baseline.prevLastAssistantFingerprint !== ''
    && baseline.prevMaxTurn > 0
    && typeof msg.turn === 'number'
    && Number.isFinite(msg.turn)
    && msg.turn > 0
    && msg.turn <= baseline.prevMaxTurn
    && assistantMessageFingerprint(msg) === baseline.prevLastAssistantFingerprint
  ) {
    return false
  }
  return true
}

/**
 * 从本轮增量事件中提取属于本轮的新增助手正文、真实响应模型、界面动作与 `turn/end` 状态，
 * 过滤任何时间戳早于本轮启动前或命中旧消息 ID/指纹的陈旧重放消息。
 */
export function extractFreshImTurnReply(input: ExtractFreshImTurnReplyInput): ExtractFreshImTurnReplyResult {
  const { deltaEvents, baseline } = input
  const turnEnd = extractTurnEndFromEvents(deltaEvents)
  if (!Array.isArray(deltaEvents) || deltaEvents.length === 0) {
    return {
      replyText: '',
      deltaMetricsModel: '',
      hasNewAssistantText: false,
      hasNewToolActivity: false,
      turnEnd,
      rejectedStaleCount: 0,
    }
  }

  const delta = extractChatMessagesFromEvents(deltaEvents, {
    projectDir: input.projectDir,
    expectedProvider: input.expectedProvider,
    expectedModel: input.expectedModel,
    expectedReasoningEffort: input.expectedReasoningEffort,
  })
  let lastUserInDelta = -1
  for (let i = delta.messages.length - 1; i >= 0; i -= 1) {
    if (delta.messages[i]?.role === 'user') {
      lastUserInDelta = i
      break
    }
  }
  const candidateMsgs = lastUserInDelta >= 0
    ? delta.messages.slice(lastUserInDelta + 1)
    : delta.messages

  const freshMsgs: ChatMessageItem[] = []
  let rejectedStaleCount = 0
  for (const m of candidateMsgs) {
    if (isFreshAssistantTurnMessage(m, baseline)) {
      freshMsgs.push(m)
    } else {
      rejectedStaleCount += 1
    }
  }

  const asstTextMsgs = freshMsgs.filter((m) => m.role === 'assistant' && m.text.trim() !== '')
  const replyText = asstTextMsgs.length > 0 ? asstTextMsgs[asstTextMsgs.length - 1].text.trim() : ''
  const hasNewAssistantText = replyText !== ''

  const collectedActions = freshMsgs.flatMap((m) => m.uiActions ?? [])
  const hasNewToolActivity = freshMsgs.some(
    (m) => (m.tools != null && m.tools.length > 0) || (m.uiActions != null && m.uiActions.length > 0),
  ) || deltaEvents.some((ev) => isToolActivityEvent(ev) && !isEventBeforeTurnWindow(ev, baseline))

  const deltaMetricsModel = hasNewAssistantText
    ? ((delta.metrics.model ?? '').trim() || (asstTextMsgs[asstTextMsgs.length - 1]?.model ?? '').trim())
    : ''

  return {
    replyText,
    ...(collectedActions.length > 0 ? { replyUiActions: collectedActions } : {}),
    deltaMetricsModel,
    hasNewAssistantText,
    hasNewToolActivity,
    turnEnd,
    rejectedStaleCount,
  }
}

/**
 * 保守判定当前会话空闲态下的 `empty_reply` 错误是否与已存在的尾部真实助手回复相矛盾。
 * 绝不抑制非 `empty_reply` 错误（401、超限、网络异常、请求失败等），也绝不抑制最后一条仍为用户消息的真无回复场景。
 */
export function shouldSuppressContradictoryEmptyReplyError(input: {
  lastError: string
  errorSource?: string
  errorAtMs?: number
  messages: readonly ChatMessageItem[]
}): boolean {
  const src = String(input.errorSource ?? '').trim()
  const errText = String(input.lastError ?? '')
  const isEmptyReplyErr = src === 'empty_reply'
    || (src === '' && errText.includes('未返回有效回复'))
  if (!isEmptyReplyErr) return false

  const msgs = Array.isArray(input.messages) ? input.messages : []
  if (msgs.length === 0) return false

  let lastUserIdx = -1
  for (let i = msgs.length - 1; i >= 0; i -= 1) {
    if (msgs[i]?.role === 'user') {
      lastUserIdx = i
      break
    }
  }
  const lastUserAtMs = lastUserIdx >= 0 ? parseTimestampMs(msgs[lastUserIdx]?.at) : 0
  const tail = lastUserIdx >= 0 ? msgs.slice(lastUserIdx + 1) : msgs
  if (tail.length === 0) return false

  const errAtMs = typeof input.errorAtMs === 'number' && Number.isFinite(input.errorAtMs) && input.errorAtMs > 0
    ? input.errorAtMs
    : 0

  for (const m of tail) {
    if (m == null || m.role !== 'assistant') continue
    const hasContent = String(m.text ?? '').trim() !== ''
      || (Array.isArray(m.uiActions) && m.uiActions.length > 0)
    if (!hasContent) continue
    const asstAtMs = parseTimestampMs(m.at)
    if (errAtMs > 0 && asstAtMs > 0) {
      const nearError = asstAtMs >= errAtMs - 10_000
      const afterLastUser = lastUserAtMs > 0 && asstAtMs > lastUserAtMs
      if (!nearError && !afterLastUser) continue
    }
    return true
  }
  return false
}
