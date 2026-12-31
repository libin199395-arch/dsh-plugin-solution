/**
 * DSH 0.4.0-rc.2 `agent/assistant-stream` 实时流式帧缓冲模块（schedule 层）。
 *
 * V4 会话日志不再落盘 `assistant/chunk` 事件，改由 `agent/assistant-stream` 实时派发
 * `AssistantStreamFrame`（`start` / `chunk` / `end`）。本模块以有界内存按 `sessionId`
 * 聚合并产出与 `LiveStreamState` 完全一致的实时预览与合成 `assistant/chunk` 遥测事件，
 * 既恢复 V4 实时流式正文/思考预览与 tok/s 测速，又完整保留旧版 `assistant/chunk` 回退路径。
 */
import { desensitizePaths, toolPhaseLabel, type LiveStreamState } from '../session-diag.js'

const MAX_STREAM_TEXT_CHARS = 256_000
const MAX_STREAM_THINKING_CHARS = 8_000
const MAX_TRACKED_SESSIONS = 128

interface LiveStreamBuffer {
  attemptId: string
  turn: number
  step: number
  textParts: string[]
  textChars: number
  reasoningParts: string[]
  reasoningChars: number
  toolCallNameByKey: Map<string, string>
  toolCallArgCharsByKey: Map<string, number>
  lastToolCallKey: string
  lastChunkKind: 'text' | 'reasoning' | 'tool-call' | ''
  updatedAt: number
}

const liveBuffersBySession = new Map<string, LiveStreamBuffer>()

function extractSessionIdFromAttemptId(attemptId: unknown): string {
  if (typeof attemptId !== 'string') return ''
  const clean = attemptId.trim()
  if (clean === '') return ''
  const sep = clean.lastIndexOf(':')
  return sep > 0 ? clean.slice(0, sep).trim() : ''
}

function resolveStreamSessionId(payload: Record<string, unknown>, frame: Record<string, unknown>): string {
  const agent = payload.agent
  if (agent != null && typeof agent === 'object') {
    const a = agent as { id?: unknown; session?: { id?: unknown } }
    if (typeof a.id === 'string' && a.id.trim() !== '') return a.id.trim()
    if (typeof a.session?.id === 'string' && a.session.id.trim() !== '') return a.session.id.trim()
  }
  if (typeof payload.sessionId === 'string' && payload.sessionId.trim() !== '') {
    return payload.sessionId.trim()
  }
  return extractSessionIdFromAttemptId(frame.attemptId)
}

function createEmptyBuffer(attemptId: string, turn: number, step: number, now: number): LiveStreamBuffer {
  return {
    attemptId,
    turn,
    step,
    textParts: [],
    textChars: 0,
    reasoningParts: [],
    reasoningChars: 0,
    toolCallNameByKey: new Map(),
    toolCallArgCharsByKey: new Map(),
    lastToolCallKey: '',
    lastChunkKind: '',
    updatedAt: now,
  }
}

function evictOldestIfNeeded(): void {
  if (liveBuffersBySession.size < MAX_TRACKED_SESSIONS) return
  let oldestSid = ''
  let oldestAt = Infinity
  for (const [sid, buf] of liveBuffersBySession.entries()) {
    if (buf.updatedAt < oldestAt) {
      oldestAt = buf.updatedAt
      oldestSid = sid
    }
  }
  if (oldestSid !== '') liveBuffersBySession.delete(oldestSid)
}

/**
 * 消费一条宿主 `agent/assistant-stream` 载荷。
 * - `start`：初始化/重置当前尝试的流式缓冲；
 * - `chunk`：累积正文/思考/工具调用增量，并返回等价的合成 `assistant/chunk` 事件供实时测速与节流 SSE 复用；
 * - `end`：按 `attemptId` 释放已落定/放弃的尝试缓冲。
 */
export function ingestAssistantStreamFrame(
  payload: unknown,
): { sessionId: string; chunkEvent?: Record<string, unknown> } | null {
  if (payload == null || typeof payload !== 'object') return null
  const outer = payload as Record<string, unknown>
  const frame = (outer.frame != null && typeof outer.frame === 'object' ? outer.frame : outer) as Record<string, unknown>
  const frameType = typeof frame.type === 'string' ? frame.type : ''
  if (frameType !== 'start' && frameType !== 'chunk' && frameType !== 'end') return null

  const sid = resolveStreamSessionId(outer, frame)
  if (sid === '') return null

  const attemptId = typeof frame.attemptId === 'string' ? frame.attemptId.trim() : ''
  const now = typeof frame.time === 'number' && Number.isFinite(frame.time) && frame.time > 0
    ? frame.time
    : Date.now()

  if (frameType === 'start') {
    const turn = typeof frame.turn === 'number' && Number.isFinite(frame.turn) ? Math.floor(frame.turn) : 0
    const step = typeof frame.step === 'number' && Number.isFinite(frame.step) ? Math.floor(frame.step) : 0
    evictOldestIfNeeded()
    liveBuffersBySession.set(sid, createEmptyBuffer(attemptId, turn, step, now))
    return { sessionId: sid }
  }

  if (frameType === 'end') {
    const cur = liveBuffersBySession.get(sid)
    if (cur != null && (attemptId === '' || cur.attemptId === '' || cur.attemptId === attemptId)) {
      liveBuffersBySession.delete(sid)
    }
    return { sessionId: sid }
  }

  // frameType === 'chunk'
  const rawChunk = frame.chunk
  if (rawChunk == null || typeof rawChunk !== 'object') return { sessionId: sid }
  const chunk = rawChunk as Record<string, unknown>
  let buf = liveBuffersBySession.get(sid)
  if (buf == null || (attemptId !== '' && buf.attemptId !== '' && buf.attemptId !== attemptId)) {
    evictOldestIfNeeded()
    buf = createEmptyBuffer(attemptId, 0, 0, now)
    liveBuffersBySession.set(sid, buf)
  }
  buf.updatedAt = now

  const chunkType = typeof chunk.type === 'string' ? chunk.type : ''
  if (chunkType === 'reasoning-delta') {
    const delta = typeof chunk.text === 'string'
      ? chunk.text
      : (typeof chunk.delta === 'string'
        ? chunk.delta
        : (typeof chunk.reasoning === 'string' ? chunk.reasoning : ''))
    if (delta !== '') {
      if (buf.reasoningChars < MAX_STREAM_TEXT_CHARS) {
        buf.reasoningParts.push(delta)
      }
      buf.reasoningChars += delta.length
    }
    buf.lastChunkKind = 'reasoning'
  } else if (chunkType === 'text-delta') {
    const delta = typeof chunk.text === 'string'
      ? chunk.text
      : (typeof chunk.delta === 'string' ? chunk.delta : '')
    if (delta !== '') {
      if (buf.textChars < MAX_STREAM_TEXT_CHARS) {
        buf.textParts.push(delta)
      }
      buf.textChars += delta.length
    }
    buf.lastChunkKind = 'text'
  } else if (chunkType === 'tool-call-delta') {
    const key = chunk.index != null
      ? `idx:${String(chunk.index)}`
      : (typeof chunk.id === 'string' && chunk.id.trim() !== '' ? `id:${chunk.id.trim()}` : 'idx:0')
    const rawName = typeof chunk.name === 'string' ? chunk.name.trim() : ''
    if (rawName !== '') buf.toolCallNameByKey.set(key, rawName)
    const argDelta = typeof chunk.argumentsDelta === 'string'
      ? chunk.argumentsDelta
      : (typeof chunk.delta === 'string' ? chunk.delta : '')
    if (argDelta !== '') {
      buf.toolCallArgCharsByKey.set(key, (buf.toolCallArgCharsByKey.get(key) ?? 0) + argDelta.length)
    }
    buf.lastToolCallKey = key
    buf.lastChunkKind = 'tool-call'
  }

  return {
    sessionId: sid,
    chunkEvent: {
      type: 'assistant/chunk',
      time: now,
      data: {
        turn: buf.turn,
        step: buf.step,
        chunk,
      },
    },
  }
}

/** 读取指定会话当前活跃的 V4 流式预览（与 `extractLiveStreamStateFromEvents` 形状一致） */
export function getLiveAssistantStreamState(
  sessionId: string | null | undefined,
  opts?: { projectDir?: string },
): LiveStreamState | null {
  const sid = String(sessionId ?? '').trim()
  if (sid === '') return null
  const buf = liveBuffersBySession.get(sid)
  if (buf == null) return null

  let livePhaseText = ''
  if (buf.lastChunkKind === 'tool-call') {
    const toolName = buf.toolCallNameByKey.get(buf.lastToolCallKey) ?? ''
    const argChars = buf.toolCallArgCharsByKey.get(buf.lastToolCallKey) ?? 0
    const baseLabel = toolPhaseLabel(toolName)
    livePhaseText = argChars >= 80
      ? `${baseLabel}（已生成参数 ${argChars} 字）…`
      : baseLabel
  } else if (buf.lastChunkKind === 'text') {
    livePhaseText = buf.textChars >= 20 ? `正在生成回复（${buf.textChars} 字）…` : '正在生成回复…'
  } else if (buf.lastChunkKind === 'reasoning') {
    livePhaseText = buf.reasoningChars >= 20 ? `正在思考（已推演 ${buf.reasoningChars} 字）…` : '正在思考…'
  }

  const rawText = buf.textParts.length > 0 ? buf.textParts.join('') : ''
  const streamingText = rawText.trim() !== '' ? rawText : undefined
  const rawThinking = buf.reasoningParts.length > 0 ? buf.reasoningParts.join('').trim() : ''
  let streamingThinking: string | undefined
  if (rawThinking !== '') {
    const clean = desensitizePaths(rawThinking, opts?.projectDir).trim()
    streamingThinking = clean.length > MAX_STREAM_THINKING_CHARS
      ? clean.slice(0, MAX_STREAM_THINKING_CHARS) + '…'
      : clean
  }

  if (livePhaseText === '' && streamingText === undefined && streamingThinking === undefined) {
    return null
  }
  return {
    ...(livePhaseText !== '' ? { livePhaseText } : {}),
    ...(streamingText !== undefined ? { streamingText } : {}),
    ...(streamingThinking !== undefined ? { streamingThinking } : {}),
  }
}

/** 清理单会话活跃流式缓冲 */
export function clearLiveAssistantStream(sessionId: string | null | undefined): void {
  const sid = String(sessionId ?? '').trim()
  if (sid !== '') liveBuffersBySession.delete(sid)
}

/** 清空全部流式缓冲（卸载/测试重置） */
export function clearAllLiveAssistantStreams(): void {
  liveBuffersBySession.clear()
}
