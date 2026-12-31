/**
 * 宿主原生 `ctx.llm.prepareCall` + `stream` 轻量直连封装（schedule 层，Prompt 189）。
 *
 * 用于 AI 润色、短文提炼等纯文本微操作：跳过子代理启动、沙箱挂载与工具装载开销，
 * 严格遵循 `@deepseek-ai/dsh-llm` 的 `prepareCall` → `prepared.stream` 契约，
 * 宿主未暴露或流式异常时返回 `{ ok: false, fallback: true, reason }` 供调用方无缝回退 `subagents`。
 */
import { buildDshUserMessage, type DriverDeps } from './driver.js'
import { resolveEffectiveAiModel } from './driver/ai-model-config.js'
import {
  appendBillingRecord,
  normalizeTokenUsage,
  type BillingCategory,
  type NormalizedTokenUsage,
} from './billing.js'

export interface QuickLlmBillingContext {
  stateDir?: string
  category: BillingCategory
  project?: string
  projectName?: string
  label?: string
}

export interface QuickLlmOptions {
  system: string
  prompt: string
  model?: string | null
  provider?: string | null
  reasoningEffort?: string | null
  maxTokens?: number
  timeoutMs?: number
  purpose?: 'compaction' | 'session-title'
  /** 可选账单归属信息：传入且成功捕获 usage 时静默追加至 `<stateDir>/ai-billing.jsonl` */
  billing?: QuickLlmBillingContext
}

export type QuickLlmResult =
  | {
    ok: true
    text: string
    channel: 'quickllm'
    model: string
    provider: string
    reasoningEffort?: string
    usage?: NormalizedTokenUsage
    durationMs: number
  }
  | {
    ok: false
    fallback: true
    reason: string
    usage?: NormalizedTokenUsage
    durationMs: number
  }

type HostLlmService = {
  resolveModelInfo?: (provider: string, model: string, signal?: AbortSignal) => Promise<unknown> | unknown
  listModels?: () => Promise<unknown> | unknown
  prepareCall?: (
    config: Record<string, unknown>,
    signal?: AbortSignal,
  ) => Promise<{
    config: Record<string, unknown>
    stream: (options: Record<string, unknown>) => AsyncIterable<unknown>
  }>
}

/**
 * DSH 0.4.0-rc.2 兜底路由解析：
 * 仅在插件未配置模型或主路由 `prepareCall` 失败时，只读探测宿主 `auxiliaryModel.previewAutomatic`
 * 或 `agentDefaultModel`，绝不覆盖用户已生效的模型配置。
 */
async function resolveHostAuxiliaryFallbackRoute(
  deps: Pick<DriverDeps, 'resolve'>,
  llm: HostLlmService,
): Promise<{ provider: string; model: string } | null> {
  try {
    const aux = deps.resolve('auxiliaryModel') as {
      previewAutomatic?: (catalog: ReadonlyMap<string, readonly { id: string }[] | null>) => unknown
    } | undefined
    if (aux != null && typeof aux.previewAutomatic === 'function' && typeof llm.listModels === 'function') {
      const listed = await llm.listModels()
      const catalog = new Map<string, Array<{ id: string }>>()
      if (Array.isArray(listed)) {
        for (const item of listed) {
          if (item == null || typeof item !== 'object') continue
          const rec = item as { provider?: unknown; id?: unknown; model?: unknown }
          const p = typeof rec.provider === 'string' ? rec.provider.trim() : ''
          const id = typeof rec.id === 'string' ? rec.id.trim() : (typeof rec.model === 'string' ? rec.model.trim() : '')
          if (p === '' || id === '') continue
          const arr = catalog.get(p) ?? []
          arr.push({ id })
          catalog.set(p, arr)
        }
      }
      if (catalog.size > 0) {
        const picked = aux.previewAutomatic(catalog)
        if (picked != null && typeof picked === 'object') {
          const pr = (picked as { provider?: unknown; model?: unknown })
          const p = typeof pr.provider === 'string' ? pr.provider.trim() : ''
          const m = typeof pr.model === 'string' ? pr.model.trim() : ''
          if (p !== '' && m !== '') return { provider: p, model: m }
        }
      }
    }
  } catch { /* 静默降级 */ }

  try {
    const defSvc = deps.resolve('agentDefaultModel') as {
      get?: () => unknown
      provider?: unknown
      model?: unknown
    } | undefined
    if (defSvc != null && typeof defSvc === 'object') {
      const raw = typeof defSvc.get === 'function' ? defSvc.get() : defSvc
      if (raw != null && typeof raw === 'object') {
        const rec = raw as { provider?: unknown; model?: unknown }
        const p = typeof rec.provider === 'string' ? rec.provider.trim() : ''
        const m = typeof rec.model === 'string' ? rec.model.trim() : ''
        if (p !== '' && m !== '') return { provider: p, model: m }
      }
    }
  } catch { /* 静默降级 */ }

  return null
}

/** 低延迟推理档位优先级：优先极速/低思考档，绝不传模型不支持的值 */
const LOW_LATENCY_EFFORT_ORDER = ['off', 'minimal', 'low'] as const

async function resolveFastReasoningEffort(
  llm: HostLlmService,
  provider: string,
  model: string,
  requested: string | null | undefined,
  signal: AbortSignal,
): Promise<string | undefined> {
  const req = String(requested ?? '').trim()
  if (typeof llm.resolveModelInfo !== 'function') {
    return req !== '' ? req : undefined
  }
  let info: unknown
  try {
    info = await new Promise<unknown>((resolveP, rejectP) => {
      let settled = false
      const timer = setTimeout(() => {
        if (!settled) { settled = true; rejectP(new Error('resolveModelInfo timeout')) }
      }, 2000)
      if (typeof (timer as { unref?: () => void }).unref === 'function') {
        (timer as { unref: () => void }).unref()
      }
      Promise.resolve()
        .then(() => llm.resolveModelInfo!(provider, model, signal))
        .then(
          (v) => { if (!settled) { settled = true; clearTimeout(timer); resolveP(v) } },
          (e) => { if (!settled) { settled = true; clearTimeout(timer); rejectP(e) } },
        )
    })
  } catch {
    return req !== '' ? req : undefined
  }
  if (info == null || typeof info !== 'object') return req !== '' ? req : undefined
  const reasoning = (info as { reasoning?: { efforts?: unknown[] } | null }).reasoning
  if (reasoning == null || typeof reasoning !== 'object' || !Array.isArray(reasoning.efforts)) {
    return undefined
  }
  const supported: string[] = []
  for (const item of reasoning.efforts) {
    const id = typeof item === 'string'
      ? item.trim()
      : (item != null && typeof item === 'object' && typeof (item as { id?: unknown }).id === 'string'
        ? String((item as { id: string }).id).trim()
        : '')
    if (id !== '' && !supported.includes(id)) supported.push(id)
  }
  if (supported.length === 0) return undefined
  if (req !== '' && supported.includes(req)) return req
  for (const fast of LOW_LATENCY_EFFORT_ORDER) {
    if (supported.includes(fast)) return fast
  }
  return undefined
}

/**
 * 通过宿主 `llm.prepareCall` + `prepared.stream` 执行一次轻量纯文本 LLM 调用。
 * 失败或不可用时绝不抛错，统一返回 `{ ok: false, fallback: true, reason }`。
 */
export async function runQuickLlmText(
  deps: Pick<DriverDeps, 'resolve' | 'log' | 'llmProvider' | 'model' | 'stateDir'>,
  opts: QuickLlmOptions,
): Promise<QuickLlmResult> {
  const t0 = Date.now()
  const llm = deps.resolve('llm') as HostLlmService | undefined
  if (llm == null || typeof llm.prepareCall !== 'function') {
    return {
      ok: false,
      fallback: true,
      reason: '宿主未提供 llm.prepareCall 服务',
      durationMs: Date.now() - t0,
    }
  }

  const resolvedModel = resolveEffectiveAiModel(deps, 'text_only', {
    llmProvider: opts.provider,
    model: opts.model,
    reasoningEffort: opts.reasoningEffort,
  })
  let provider = resolvedModel.provider
  let model = resolvedModel.model
  if (provider === '' || model === '') {
    const auxRoute = await resolveHostAuxiliaryFallbackRoute(deps, llm)
    if (auxRoute != null) {
      provider = auxRoute.provider
      model = auxRoute.model
    }
  }
  if (provider === '' || model === '') {
    return {
      ok: false,
      fallback: true,
      reason: '缺少有效的 llmProvider 或 model 配置',
      durationMs: Date.now() - t0,
    }
  }

  const timeoutMs = Math.max(500, Math.floor(opts.timeoutMs ?? 30_000))
  const ac = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    try { ac.abort() } catch { /* ignore */ }
  }, timeoutMs)
  if (typeof (timer as { unref?: () => void }).unref === 'function') {
    (timer as { unref: () => void }).unref()
  }

  try {
    const requestedEffort = resolvedModel.explicitReasoningEffort ?? opts.reasoningEffort
    let effort = await resolveFastReasoningEffort(llm, provider, model, requestedEffort, ac.signal)
    if (ac.signal.aborted) {
      return {
        ok: false,
        fallback: true,
        reason: timedOut ? `quickllm 超时（${timeoutMs}ms）` : 'quickllm 已取消',
        durationMs: Date.now() - t0,
      }
    }

    const buildCallConfig = (p: string, m: string, eff: string | undefined): Record<string, unknown> => ({
      provider: p,
      model: m,
      ...(typeof opts.maxTokens === 'number' && Number.isFinite(opts.maxTokens) && opts.maxTokens > 0
        ? { maxTokens: Math.floor(opts.maxTokens) }
        : {}),
      ...(eff != null ? { reasoningEffort: eff } : {}),
    })
    let prepared: Awaited<ReturnType<NonNullable<HostLlmService['prepareCall']>>>
    try {
      prepared = await llm.prepareCall(buildCallConfig(provider, model, effort), ac.signal)
    } catch (primaryErr) {
      if (ac.signal.aborted) throw primaryErr
      const auxRoute = await resolveHostAuxiliaryFallbackRoute(deps, llm)
      if (auxRoute == null || (auxRoute.provider === provider && auxRoute.model === model)) {
        throw primaryErr
      }
      provider = auxRoute.provider
      model = auxRoute.model
      effort = await resolveFastReasoningEffort(llm, provider, model, undefined, ac.signal)
      prepared = await llm.prepareCall(buildCallConfig(provider, model, effort), ac.signal)
    }
    if (prepared == null || typeof prepared.stream !== 'function') {
      return {
        ok: false,
        fallback: true,
        reason: 'llm.prepareCall 未返回有效 stream 函数',
        durationMs: Date.now() - t0,
      }
    }

    const stream = prepared.stream({
      ...prepared.config,
      system: opts.system,
      messages: [buildDshUserMessage(opts.prompt, 'user')],
      signal: ac.signal,
      ...(opts.purpose != null ? { purpose: opts.purpose } : {}),
    })

    let collected = ''
    let blockFallback = ''
    let usageIn = 0
    let usageCacheRead = 0
    let usageCacheWrite = 0
    let usageOut = 0
    let sawUsage = false

    const accumulateUsage = (rawUsage: unknown): void => {
      const u = normalizeTokenUsage(rawUsage)
      if (u == null) return
      usageIn += u.in
      usageCacheRead += u.cacheRead
      usageCacheWrite += u.cacheWrite
      usageOut += u.out
      sawUsage = true
    }

    const currentUsage = (): NormalizedTokenUsage | undefined => {
      if (!sawUsage) return undefined
      const total = usageIn + usageCacheRead + usageCacheWrite + usageOut
      if (total <= 0) return undefined
      return { in: usageIn, cacheRead: usageCacheRead, cacheWrite: usageCacheWrite, out: usageOut, total }
    }

    const recordBillingIfNeeded = (usage: NormalizedTokenUsage | undefined): void => {
      if (usage == null || opts.billing == null) return
      const stateDir = String(opts.billing.stateDir ?? '').trim() || String(deps.stateDir ?? '').trim()
      if (stateDir === '') return
      try {
        appendBillingRecord(stateDir, {
          category: opts.billing.category,
          project: opts.billing.project,
          projectName: opts.billing.projectName,
          label: opts.billing.label,
          provider,
          model,
          in: usage.in,
          cacheRead: usage.cacheRead,
          cacheWrite: usage.cacheWrite,
          out: usage.out,
          total: usage.total,
        })
      } catch { /* 账单写入失败静默降级，绝不阻断主业务 */ }
    }

    for await (const rawChunk of stream) {
      if (ac.signal.aborted) {
        const usage = currentUsage()
        recordBillingIfNeeded(usage)
        return {
          ok: false,
          fallback: true,
          reason: timedOut ? `quickllm 超时（${timeoutMs}ms）` : 'quickllm 已取消',
          ...(usage != null ? { usage } : {}),
          durationMs: Date.now() - t0,
        }
      }
      if (rawChunk == null || typeof rawChunk !== 'object') continue
      const c = rawChunk as {
        type?: unknown
        text?: unknown
        usage?: unknown
        block?: { type?: unknown; text?: unknown }
        reason?: { kind?: unknown; failure?: { message?: unknown } }
      }
      if (c.type === 'usage') {
        accumulateUsage(c.usage)
      } else if (c.type === 'text-delta' && typeof c.text === 'string') {
        collected += c.text
      } else if (c.type === 'block-end' && c.block?.type === 'text' && typeof c.block.text === 'string') {
        blockFallback += c.block.text
      } else if (c.type === 'finish') {
        if (!sawUsage && c.usage != null) accumulateUsage(c.usage)
        if (c.reason?.kind === 'error' || c.reason?.kind === 'aborted') {
          const usage = currentUsage()
          recordBillingIfNeeded(usage)
          const msg = typeof c.reason.failure?.message === 'string' && c.reason.failure.message.trim() !== ''
            ? c.reason.failure.message.trim()
            : `LLM 流式结束状态：${String(c.reason.kind)}`
          return {
            ok: false,
            fallback: true,
            reason: msg,
            ...(usage != null ? { usage } : {}),
            durationMs: Date.now() - t0,
          }
        }
      }
    }

    const usage = currentUsage()
    recordBillingIfNeeded(usage)

    const finalText = (collected.trim() !== '' ? collected : blockFallback).trim()
    if (finalText === '') {
      return {
        ok: false,
        fallback: true,
        reason: 'quickllm 返回空内容',
        ...(usage != null ? { usage } : {}),
        durationMs: Date.now() - t0,
      }
    }

    return {
      ok: true,
      text: finalText,
      channel: 'quickllm',
      model,
      provider,
      ...(effort != null ? { reasoningEffort: effort } : {}),
      ...(usage != null ? { usage } : {}),
      durationMs: Date.now() - t0,
    }
  } catch (e) {
    const reason = timedOut
      ? `quickllm 超时（${timeoutMs}ms）`
      : (e instanceof Error ? e.message : String(e))
    deps.log?.('quickllm call failed, falling back', { provider, model, reason })
    return {
      ok: false,
      fallback: true,
      reason,
      durationMs: Date.now() - t0,
    }
  } finally {
    clearTimeout(timer)
  }
}
