/**
 * 直连对话驱动器（schedule 层）：
 *
 * 使用 DSH 官方 `agents.create / agents.resume` + `meta: { origin: 'subagent', delegationDepth: 1 }`
 * + `setup(agentCtx)` 封装为与既有 `Activation` 完全兼容的直连驱动通道，用于平替写手、AI 审稿、
 * 受控子代理与 AI 润色的 `subagents.startActivation`：
 *  - 零父调度锚点（`wb-shared-*`），彻底消除左侧栏孤儿锚点与宿主 `slots.host` 配额限制；
 *  - 零竞态 `setup(agentCtx)` 局部注册 `structured_output`（命中即调 `exec.concludeTurn()` 收敛轮次），
 *    并内置助手文本 JSON 解析兜底；
 *  - 中止与熔断直达活体 `agent.cancel(...)`，彻底脱离父锚点。
 */
import { randomBytes } from 'node:crypto'
import { resolve } from 'node:path'
import type { AttachBlock } from '../attach.js'
import {
  applyScopedAgentModelSelection,
  applyScopedToolRestriction,
  attachScopedHostIsolation,
  clearScopedAgentLlmTarget,
  collectToolsFromService,
  ensureScopedAgentLlmTargetInstalled,
  installScopedCleanSystemPrompt,
  markScopedBuiltinTools,
  mountAgentPresetForSession,
  registerPluginSession,
  safeGetScopedService,
  safeScopeKeyOf,
  setScopedAgentLlmTarget,
  unregisterPluginSession,
} from '../host-isolation.js'
import { installMissingBuiltinFsTools } from './builtin-fs-tools.js'
import type { ReasoningEffort } from '../schema.js'
import { extractChatMessagesFromEvents, extractTurnEndFromEvents } from '../session-diag.js'
import type { Activation } from './judge-packet.js'
import {
  activeDirectAgents,
  agentOfHandle,
  buildDshUserMessage,
  cancelDirectAgent,
  disposeAllDirectAgents,
  extractTextFromUnknown,
  isImageUnsupportedError,
  isRealDshAgent,
  recordHostSessionEvent,
  type DriverDeps,
} from './runtime-state.js'

export { cancelDirectAgent, disposeAllDirectAgents }

/** 直连驱动器通过 `setup(agentCtx)` 局部注册的原生结构化交卷工具名 */
export const STRUCTURED_OUTPUT_TOOL_NAME = 'structured_output'

interface DirectAgentsService {
  create?(options: unknown): Promise<{ agent?: unknown; dispose?: () => Promise<void> } | unknown>
  resume?(options: unknown): Promise<{ agent?: unknown; dispose?: () => Promise<void> } | unknown>
  get?(id: string): unknown
}

interface DirectAgentLike {
  id?: unknown
  session?: { events?: unknown }
  followup?: (input: unknown, options?: unknown) => Promise<unknown> | unknown
  prompt?: (input: unknown, options?: unknown) => Promise<unknown> | unknown
  send?: (...args: unknown[]) => Promise<unknown> | unknown
  whenIdle?: () => Promise<unknown>
  cancel?: (cause: unknown) => void
}

/**
 * 判定当前执行上下文是否应走直连对话驱动器：
 *  1. `deps.directAgent === true` → 宿主提供 `agents.create` 即强制走直连；
 *  2. `deps.directAgent === false` → 显式关闭直连；
 *  3. 未显式指定（兼容既有离线单测替身）→ 仅当 `agents.create` 可用且不存在 `subagents.startActivation` 时走直连。
 */
export function shouldUseDirectAgent(
  deps: Pick<DriverDeps, 'resolve' | 'directAgent'>,
): boolean {
  const agents = deps.resolve('agents') as DirectAgentsService | undefined
  const hasAgentsCreate = agents != null && typeof agents.create === 'function'
  if (deps.directAgent === true) return hasAgentsCreate
  if (deps.directAgent === false) return false
  if (!hasAgentsCreate) return false
  const sub = deps.resolve('subagents') as { startActivation?: unknown } | undefined
  return sub == null || typeof sub.startActivation !== 'function'
}

function tryParseJsonObjectOrArray(raw: string): unknown {
  const s = raw.trim()
  if (s === '') return undefined
  try {
    const parsed: unknown = JSON.parse(s)
    if (parsed != null && typeof parsed === 'object') return parsed
  } catch { /* 非法 JSON 忽略 */ }
  return undefined
}

/**
 * 文本 JSON 结构化兜底解析：
 * 当模型未调用 `structured_output` 而直接以正文回复 JSON 时，依次尝试：
 *  1. 整段去空白后 `JSON.parse`（仅接受非 null 对象/数组）；
 *  2. 提取最后一个 ```` ```json ... ``` ```` 或 ```` ``` ... ``` ```` 代码块并 `JSON.parse`；
 *  3. 查找最外层 `{ ... }` 片段并 `JSON.parse`；
 * 解析失败安全返回 `undefined`，绝不抛错。
 */
export function extractStructuredJsonFromText(text: string): unknown {
  const trimmed = String(text ?? '').trim()
  if (trimmed === '') return undefined

  const whole = tryParseJsonObjectOrArray(trimmed)
  if (whole !== undefined) return whole

  const fenceRe = /```(?:json)?\s*\r?\n?([\s\S]*?)```/gi
  const fencedBlocks: string[] = []
  let m: RegExpExecArray | null
  while ((m = fenceRe.exec(trimmed)) !== null) {
    if (typeof m[1] === 'string' && m[1].trim() !== '') {
      fencedBlocks.push(m[1])
    }
  }
  for (let i = fencedBlocks.length - 1; i >= 0; i -= 1) {
    const parsed = tryParseJsonObjectOrArray(fencedBlocks[i])
    if (parsed !== undefined) return parsed
  }

  const firstBrace = trimmed.indexOf('{')
  const lastBrace = trimmed.lastIndexOf('}')
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    const sliced = tryParseJsonObjectOrArray(trimmed.slice(firstBrace, lastBrace + 1))
    if (sliced !== undefined) return sliced
  }
  return undefined
}

/** 构造安全的直连会话 ID：仅保留 `[a-zA-Z0-9_-]`，附加 8 位随机 hex，且绝不以 `im-unit-` 开头 */
function buildDirectSessionId(rawPrefix: string): string {
  let clean = String(rawPrefix ?? '')
    .replace(/[^a-zA-Z0-9_-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
  if (clean === '') clean = 'wb-d'
  if (clean.toLowerCase().startsWith('im-unit')) {
    clean = 'wb-w' + clean.slice('im-unit'.length)
  }
  if (clean.length > 36) {
    clean = clean.slice(0, 36).replace(/-+$/g, '')
  }
  return `${clean}-${randomBytes(4).toString('hex')}`
}

function normalizeDirectPrompt(
  prompt: string | readonly unknown[],
): { text: string; extraBlocks: AttachBlock[] } {
  if (typeof prompt === 'string') {
    return { text: prompt, extraBlocks: [] }
  }
  if (!Array.isArray(prompt)) {
    return { text: '', extraBlocks: [] }
  }
  const texts: string[] = []
  const extraBlocks: AttachBlock[] = []
  for (const item of prompt) {
    if (typeof item === 'string') {
      if (item !== '') texts.push(item)
      continue
    }
    if (item == null || typeof item !== 'object') continue
    const rec = item as { type?: unknown; text?: unknown }
    if (rec.type === 'text' && typeof rec.text === 'string') {
      texts.push(rec.text)
    } else if (rec.type === 'image' || rec.type === 'file') {
      extraBlocks.push(item as AttachBlock)
    }
  }
  return { text: texts.join('\n'), extraBlocks }
}

function extractAssistantTextFromEvents(events: readonly unknown[]): string {
  if (events.length === 0) return ''
  try {
    const parsed = extractChatMessagesFromEvents(events)
    const assts = parsed.messages.filter((m) => m.role === 'assistant' && m.text.trim() !== '')
    if (assts.length > 0) return assts[assts.length - 1].text.trim()
  } catch { /* 退回直扫事件 */ }

  let last = ''
  for (const raw of events) {
    if (raw == null || typeof raw !== 'object') continue
    const ev = raw as { type?: unknown; data?: unknown }
    if (ev.type !== 'assistant/message') continue
    const data = ev.data != null && typeof ev.data === 'object'
      ? (ev.data as { message?: { content?: unknown }; content?: unknown })
      : null
    const content = data?.message?.content ?? data?.content
    if (typeof content === 'string' && content.trim() !== '') {
      last = content.trim()
      continue
    }
    if (Array.isArray(content)) {
      const joined = content
        .map((b) => (b != null && typeof b === 'object' && (b as { type?: unknown }).type === 'text' && typeof (b as { text?: unknown }).text === 'string'
          ? String((b as { text: string }).text)
          : ''))
        .join('')
        .trim()
      if (joined !== '') last = joined
    }
  }
  return last
}

export interface DirectAgentActivationOptions {
  deps: Pick<DriverDeps, 'resolve' | 'log'>
  role: 'writer' | 'reviewer' | 'text_only'
  /** 会话 ID 前缀，如 'wb-w-u1-' / 'wb-r-u1-' / 'wb-a-' / 'wb-p-' */
  sessionIdPrefix: string
  /** 可选续聊旧会话 ID（写手打回重做时先 resume，失败自动新建） */
  resumeSessionId?: string
  cwd: string
  agentPreset: string
  agentOptions: { provider: string; model: string; reasoningEffort?: ReasoningEffort }
  /** 支持纯文本或 promptOf(text, att) 返回的多模态块数组 */
  prompt: string | readonly unknown[]
  outputSchema?: Record<string, unknown>
  signal?: AbortSignal
  /** 零竞态预装配回调：在 agents.create / agents.resume 调用前触发（如预挂 readScope / sharedPrefix） */
  onBeforeStart?: (sessionId: string) => void
  /** 若 resume 失败自动新建或回滚时，清理旧预登记 */
  onSessionFallback?: (failedSessionId: string, nextSessionId: string) => void
}

export type DirectAgentResult = {
  stopReason: string
  structured?: unknown
  text?: string
  error?: string
}

function countExistingCtxTools(agentCtx: unknown): number {
  const tools = safeGetScopedService(agentCtx, 'tools')
  if (tools == null) return 0
  const scopeKey = safeScopeKeyOf(agentCtx)
  return collectToolsFromService(tools, scopeKey).length
}

export async function startDirectAgentActivation(
  opts: DirectAgentActivationOptions,
): Promise<Activation & { childId: string; result: Promise<DirectAgentResult>; text?: string }> {
  const agents = opts.deps.resolve('agents') as DirectAgentsService | undefined
  if (agents == null || typeof agents.create !== 'function') {
    throw new Error('宿主未提供 agents.create 服务，无法直连启动会话')
  }

  let capturedStructured: unknown = undefined
  let capturedAgentCtx: unknown = undefined
  const resolvedCwd = resolve(opts.cwd)
  const buildSetup = (targetSessionId: string, sessionIdRef?: { current: string }) => async (agentCtx: unknown): Promise<void> => {
    capturedAgentCtx = agentCtx
    const boundSidRef = sessionIdRef ?? { current: targetSessionId }
    try {
      const scopedBus = agentCtx as {
        on?: (event: string, listener: (...args: unknown[]) => void) => (() => void) | void
      } | null
      if (scopedBus != null && typeof scopedBus.on === 'function') {
        scopedBus.on('session/event', (...args: unknown[]) => {
          try {
            recordHostSessionEvent(args[0], args[1], boundSidRef.current || targetSessionId)
          } catch { /* 静默降级 */ }
        })
      }
    } catch { /* 局部事件订阅不可用时静默降级 */ }
    try {
      await mountAgentPresetForSession({
        agentCtx,
        presetId: opts.agentPreset,
        role: opts.role,
        resolveService: opts.deps.resolve,
        sessionId: targetSessionId,
        log: opts.deps.log,
      })
    } catch (err) {
      opts.deps.log('direct-agent setup mountAgentPresetForSession failed', {
        sessionId: targetSessionId,
        role: opts.role,
        error: err instanceof Error ? err.message : String(err),
      })
    }

    try {
      ensureScopedAgentLlmTargetInstalled(agentCtx, () => boundSidRef.current || targetSessionId, opts.deps.log)
    } catch (err) {
      opts.deps.log('direct-agent setup ensureScopedAgentLlmTargetInstalled failed', {
        sessionId: targetSessionId,
        role: opts.role,
        error: err instanceof Error ? err.message : String(err),
      })
    }

    let hostToolCount = 0
    try {
      hostToolCount = countExistingCtxTools(agentCtx)
    } catch (err) {
      opts.deps.log('direct-agent setup countExistingCtxTools failed', {
        sessionId: targetSessionId,
        error: err instanceof Error ? err.message : String(err),
      })
    }

    try {
      attachScopedHostIsolation(agentCtx, targetSessionId, opts.role, opts.deps.log, { deferRestrict: true })
    } catch (err) {
      opts.deps.log('direct-agent setup attachScopedHostIsolation failed', {
        sessionId: targetSessionId,
        role: opts.role,
        error: err instanceof Error ? err.message : String(err),
      })
    }

    try {
      installScopedCleanSystemPrompt(agentCtx, targetSessionId, opts.role, opts.deps.log)
    } catch (err) {
      opts.deps.log('direct-agent setup installScopedCleanSystemPrompt failed', {
        sessionId: targetSessionId,
        role: opts.role,
        error: err instanceof Error ? err.message : String(err),
      })
    }

    let installedTools: string[] = []
    try {
      installedTools = installMissingBuiltinFsTools({
        agentCtx,
        cwd: resolvedCwd,
        role: opts.role,
        sessionId: targetSessionId,
        log: opts.deps.log,
        preferPluginOverride: opts.role === 'writer' || opts.role === 'reviewer',
      })
      if (installedTools.length > 0 && agentCtx != null && typeof agentCtx === 'object') {
        markScopedBuiltinTools(agentCtx, installedTools, targetSessionId)
      }
    } catch (err) {
      opts.deps.log('direct-agent setup installMissingBuiltinFsTools failed', {
        sessionId: targetSessionId,
        role: opts.role,
        error: err instanceof Error ? err.message : String(err),
      })
    }

    if (opts.outputSchema != null) {
      try {
        const tools = safeGetScopedService<{ register?: (def: unknown) => unknown }>(agentCtx, 'tools')
        if (tools != null && typeof tools.register === 'function') {
          tools.register({
            name: STRUCTURED_OUTPUT_TOOL_NAME,
            description: '完成任务后调用此工具提交结构化回执并结束当前轮次',
            parameters: opts.outputSchema,
            output: {
              schema: {
                type: 'object',
                properties: { ok: { type: 'boolean' } },
                required: ['ok'],
                additionalProperties: false,
              },
              render: () => [{ type: 'text', text: '已接收结构化结果，任务结束。' }],
            },
            execute: async (args: unknown, exec?: { concludeTurn?: () => void }) => {
              capturedStructured = args
              try { exec?.concludeTurn?.() } catch { /* 兼容旧宿主 */ }
              return { ok: true }
            },
          })
        }
      } catch (err) {
        opts.deps.log('direct-agent setup structured_output register failed, fallback to text json', {
          prefix: opts.sessionIdPrefix,
          error: err instanceof Error ? err.message : String(err),
        })
      }
    }
    opts.deps.log('direct-agent setup ready', {
      sessionId: targetSessionId,
      role: opts.role,
      installedTools,
      hostToolCount,
      hasOutputSchema: opts.outputSchema != null,
    })
  }

  let sid = ''
  let handle: unknown = null
  let agent: DirectAgentLike | null = null
  let pendingFreshId = ''

  const resumeId = String(opts.resumeSessionId ?? '').trim()
  if (resumeId !== '') {
    registerPluginSession(resumeId, opts.role)
    setScopedAgentLlmTarget(resumeId, opts.agentOptions)
    opts.onBeforeStart?.(resumeId)
    if (typeof agents.resume === 'function') {
      try {
        capturedAgentCtx = undefined
        const resumeSidRef = { current: resumeId }
        handle = await agents.resume({
          resumeSessionId: resumeId,
          agentOptions: opts.agentOptions,
          setup: buildSetup(resumeId, resumeSidRef),
        })
        const extracted = agentOfHandle(handle)
        if (extracted != null) {
          agent = extracted as DirectAgentLike
          const actualId = String(agent.id ?? resumeId).trim() || resumeId
          resumeSidRef.current = actualId
          if (actualId !== resumeId) {
            unregisterPluginSession(resumeId)
            opts.onSessionFallback?.(resumeId, actualId)
            registerPluginSession(actualId, opts.role)
            setScopedAgentLlmTarget(actualId, opts.agentOptions)
            opts.onBeforeStart?.(actualId)
          }
          sid = actualId
        } else {
          pendingFreshId = buildDirectSessionId(opts.sessionIdPrefix)
          opts.deps.log('direct-agent resume returned no agent, spawning new', {
            resumeSessionId: resumeId,
            nextSessionId: pendingFreshId,
          })
          unregisterPluginSession(resumeId)
          opts.onSessionFallback?.(resumeId, pendingFreshId)
        }
      } catch (err) {
        pendingFreshId = buildDirectSessionId(opts.sessionIdPrefix)
        opts.deps.log('direct-agent resume failed, spawning new', {
          resumeSessionId: resumeId,
          nextSessionId: pendingFreshId,
          error: err instanceof Error ? err.message : String(err),
        })
        unregisterPluginSession(resumeId)
        opts.onSessionFallback?.(resumeId, pendingFreshId)
      }
    } else {
      pendingFreshId = buildDirectSessionId(opts.sessionIdPrefix)
      unregisterPluginSession(resumeId)
      opts.onSessionFallback?.(resumeId, pendingFreshId)
    }
  }

  if (agent == null) {
    const createId = pendingFreshId !== '' ? pendingFreshId : buildDirectSessionId(opts.sessionIdPrefix)
    registerPluginSession(createId, opts.role)
    setScopedAgentLlmTarget(createId, opts.agentOptions)
    opts.onBeforeStart?.(createId)
    const createSidRef = { current: createId }
    try {
      capturedAgentCtx = undefined
      handle = await agents.create({
        sessionId: createId,
        meta: {
          cwd: resolvedCwd,
          agentPreset: opts.agentPreset,
          origin: 'subagent',
          delegationDepth: 1,
        },
        agentOptions: opts.agentOptions,
        setup: buildSetup(createId, createSidRef),
      })
    } catch (createErr) {
      unregisterPluginSession(createId)
      opts.onSessionFallback?.(createId, '')
      throw createErr
    }
    const extracted = agentOfHandle(handle)
    if (extracted == null) {
      unregisterPluginSession(createId)
      opts.onSessionFallback?.(createId, '')
      throw new Error('直连启动失败：agents.create 未返回有效 agent')
    }
    agent = extracted as DirectAgentLike
    const actualId = String(agent.id ?? createId).trim() || createId
    createSidRef.current = actualId
    if (actualId !== createId) {
      unregisterPluginSession(createId)
      opts.onSessionFallback?.(createId, actualId)
      registerPluginSession(actualId, opts.role)
      setScopedAgentLlmTarget(actualId, opts.agentOptions)
      opts.onBeforeStart?.(actualId)
    }
    sid = actualId
  }

  const liveAgent = agent
  let disposed = false
  const cancelAgent = (cause: unknown): void => {
    try {
      if (typeof liveAgent.cancel === 'function') liveAgent.cancel(cause)
    } catch { /* 忽略取消异常 */ }
  }
  const onAbort = (): void => {
    cancelAgent({ kind: 'user' })
  }
  const dispose = async (): Promise<void> => {
    if (disposed) return
    disposed = true
    try { opts.signal?.removeEventListener('abort', onAbort) } catch { /* 忽略 */ }
    cancelAgent({ kind: 'disposed' })
    activeDirectAgents.delete(sid)
    clearScopedAgentLlmTarget(sid)
    const h = handle as { dispose?: () => Promise<void> } | null
    if (typeof h?.dispose === 'function') {
      try { await h.dispose() } catch { /* 卸载幂等 */ }
    }
  }

  activeDirectAgents.set(sid, { cancel: cancelAgent, dispose, agent: liveAgent })

  if (opts.signal?.aborted === true) {
    await dispose()
    return {
      childId: sid,
      result: Promise.resolve({ stopReason: 'aborted' }),
      dispose,
    }
  }
  opts.signal?.addEventListener('abort', onAbort, { once: true })

  // Prompt 410 / Prompt 515 / Prompt 529：在 agents.create() / agents.resume() 返回之后、followup() 发送之前统一执行白名单裁剪与新版 agent.model.select() 模型对齐
  setScopedAgentLlmTarget(sid, opts.agentOptions)
  try {
    const readyCtx = capturedAgentCtx ?? (liveAgent as { ctx?: unknown }).ctx
    ensureScopedAgentLlmTargetInstalled(readyCtx, () => sid, opts.deps.log)
    await applyScopedAgentModelSelection(liveAgent, opts.agentOptions, opts.deps.log)
    applyScopedToolRestriction(readyCtx, sid, opts.role, opts.deps.log)
  } catch (err) {
    opts.deps.log('direct-agent post-create applyScopedToolRestriction failed', {
      sessionId: sid,
      role: opts.role,
      error: err instanceof Error ? err.message : String(err),
    })
  }

  const { text: baseText, extraBlocks } = normalizeDirectPrompt(opts.prompt)
  const prevEventLen = Array.isArray(liveAgent.session?.events) ? liveAgent.session.events.length : 0

  const result: Promise<DirectAgentResult> = (async (): Promise<DirectAgentResult> => {
    try {
      const dshAgent = isRealDshAgent(liveAgent)
      const callFn = typeof liveAgent.followup === 'function'
        ? liveAgent.followup
        : (typeof liveAgent.prompt === 'function'
            ? liveAgent.prompt
            : (typeof liveAgent.send === 'function' ? liveAgent.send : null))
      if (callFn == null) {
        return { stopReason: 'error', error: '直连会话对象不支持 followup / prompt / send 调用' }
      }

      const invokeTurn = async (textToSend: string, blocksToSend: readonly AttachBlock[]): Promise<unknown> => {
        await applyScopedAgentModelSelection(liveAgent, opts.agentOptions, opts.deps.log)
        const payload = dshAgent ? buildDshUserMessage(textToSend, 'user', blocksToSend) : textToSend
        if (dshAgent && callFn === liveAgent.send) {
          return await callFn.call(liveAgent, payload, 'next-turn', true)
        }
        if (dshAgent && callFn === liveAgent.followup) {
          return await callFn.call(liveAgent, payload)
        }
        return await callFn.call(liveAgent, payload, { agentOptions: opts.agentOptions })
      }

      const hasImages = extraBlocks.some((b) => b.type === 'image')
      let retriedWithoutImages = false
      const runTextOnlyFallback = async (reasonErr: unknown): Promise<unknown> => {
        retriedWithoutImages = true
        opts.deps.log('direct-agent image blocks rejected by model, retrying text-only', {
          sessionId: sid,
          model: opts.agentOptions.model,
          error: reasonErr instanceof Error ? reasonErr.message : String(reasonErr),
        })
        const nonImageBlocks = extraBlocks.filter((b) => b.type !== 'image')
        const fallbackText = baseText
          + '\n\n（系统提示：当前模型不支持图像输入，已自动剥离图片附件并以纯文本重试。）'
        const raw = await invokeTurn(fallbackText, nonImageBlocks)
        if (typeof liveAgent.whenIdle === 'function') {
          await liveAgent.whenIdle()
        }
        return raw
      }

      let replyRaw: unknown
      let turnSliceStart = prevEventLen
      try {
        replyRaw = await invokeTurn(baseText, extraBlocks)
        if (typeof liveAgent.whenIdle === 'function') {
          await liveAgent.whenIdle()
        }
      } catch (sendErr) {
        if (hasImages && !retriedWithoutImages && isImageUnsupportedError(sendErr)) {
          turnSliceStart = Array.isArray(liveAgent.session?.events) ? liveAgent.session.events.length : prevEventLen
          replyRaw = await runTextOnlyFallback(sendErr)
        } else {
          throw sendErr
        }
      }

      let allEvents = Array.isArray(liveAgent.session?.events) ? liveAgent.session.events : []
      let turnEvents = allEvents.slice(turnSliceStart)
      let turnEnd = extractTurnEndFromEvents(turnEvents)
      if (
        hasImages
        && !retriedWithoutImages
        && turnEnd.stopReason === 'error'
        && capturedStructured === undefined
        && turnEnd.errorMessage !== ''
        && isImageUnsupportedError(new Error(turnEnd.errorMessage))
      ) {
        turnSliceStart = allEvents.length
        replyRaw = await runTextOnlyFallback(new Error(turnEnd.errorMessage))
        allEvents = Array.isArray(liveAgent.session?.events) ? liveAgent.session.events : []
        turnEvents = allEvents.slice(turnSliceStart)
        turnEnd = extractTurnEndFromEvents(turnEvents)
      }

      const { stopReason: rawStopReason, errorMessage } = turnEnd
      const stopReason = opts.signal?.aborted === true ? 'aborted' : rawStopReason

      let text = extractAssistantTextFromEvents(turnEvents)
      if (text === '' && replyRaw !== undefined) {
        text = extractTextFromUnknown(replyRaw).trim()
      }

      let structured = capturedStructured
      if (structured === undefined && opts.outputSchema != null && text !== '') {
        structured = extractStructuredJsonFromText(text)
      }

      return {
        stopReason,
        ...(structured !== undefined ? { structured } : {}),
        ...(text !== '' ? { text } : {}),
        ...(stopReason === 'error' && structured === undefined && errorMessage !== ''
          ? { error: errorMessage }
          : {}),
      }
    } catch (err) {
      if (opts.signal?.aborted === true) {
        return { stopReason: 'aborted' }
      }
      const errMsg = err instanceof Error ? err.message : String(err)
      opts.deps.log('direct-agent turn failed', { sessionId: sid, role: opts.role, error: errMsg })
      return {
        stopReason: 'error',
        error: errMsg,
      }
    }
  })()

  // 兜底吸收任何意外异常，确保永不产生 unhandledRejection
  result.catch(() => { /* 已在内部完整收敛 */ })

  return {
    childId: sid,
    result,
    dispose,
  }
}
