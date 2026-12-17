/**
 * AI 润色 HTTP 路由：
 *  - `GET /polish/presets`：读取 `<dataRoot>/shared/polish.json`（首次自动初始化 4 条默认预设）；
 *  - `POST /polish/presets`：保存自定义预设到 `<dataRoot>/shared/polish.json`；
 *  - `POST /polish`：极简润色接口，仅接收 `{ selectedText, instruction }`（不读节点提示词/无关上下文），
 *    复用宿主 subagents / LLM 能力直接返回润色后纯正文。
 */
import { existsSync } from 'node:fs'
import {
  POLISH_OUTPUT_SCHEMA,
  POLISH_QUICK_SYSTEM,
  buildPolishPrompt,
  buildQuickPolishPrompt,
  polishPresetsFile,
  readPolishPresets,
  stripPolishFences,
  writePolishPresets,
} from '../polish.js'
import { cancelDirectAgent, driverWithRunOptions, extractSubagentText, runScopedSubagent, shouldUseDirectAgent, startDirectAgentActivation } from '../driver.js'
import { registerPluginSession, unregisterPluginSession } from '../host-isolation.js'
import { runQuickLlmText } from '../quickllm.js'
import { load } from '../store.js'
import {
  assetRootOf,
  errText,
  projectOf,
  readBody,
  recordSubagentBillingAsync,
  sameOrigin,
  sendErr,
  sendJson,
  type RouteDeps,
  type RouteHandler,
} from './shared.js'

interface SubagentsServiceLite {
  startActivation?(spec: unknown): Promise<{ result: Promise<unknown>; dispose(): Promise<void> }>
}

async function runDirectPolish(
  deps: RouteDeps,
  cwd: string,
  prompt: string,
  timeoutMs = 45_000,
): Promise<{ ok: boolean; structured?: unknown; text?: string; childId?: string; error?: string }> {
  const direct = shouldUseDirectAgent(deps.driver)
  const sub = direct ? undefined : (deps.driver.resolve('subagents') as SubagentsServiceLite | undefined)
  if (!direct && (sub == null || typeof sub.startActivation !== 'function')) {
    return { ok: false, error: '当前宿主未提供 AI 子代理服务，无法执行润色' }
  }
  const preset = deps.driver.reviewerPreset != null && deps.driver.reviewerPreset !== ''
    ? deps.driver.reviewerPreset
    : deps.driver.agentPreset
  const polishAgentOptions = {
    provider: deps.driver.llmProvider ?? '',
    model: deps.driver.model ?? '',
    reasoningEffort: 'low' as const,
  }
  const fields: Record<string, unknown> = {
    agentPreset: preset,
    agentOptions: polishAgentOptions,
    cwd,
    prompt: [{ type: 'text', text: prompt }],
    outputSchema: POLISH_OUTPUT_SCHEMA,
  }
  const ac = new AbortController()
  let act: { childId?: unknown; result: Promise<unknown>; dispose(): Promise<void> } | null = null
  let childId = ''
  let timer: ReturnType<typeof setTimeout> | null = null
  try {
    act = direct
      ? await startDirectAgentActivation({
        deps: deps.driver,
        role: 'text_only',
        sessionIdPrefix: 'wb-p-',
        cwd,
        agentPreset: preset,
        agentOptions: polishAgentOptions,
        prompt,
        outputSchema: POLISH_OUTPUT_SCHEMA as unknown as Record<string, unknown>,
        signal: ac.signal,
      })
      : await sub!.startActivation!({
        provider: 'spawn',
        label: 'ai-polish',
        delivery: 'caller',
        signal: ac.signal,
        ...fields,
        request: fields,
      })
    childId = String(act?.childId ?? '').trim()
    if (childId !== '') {
      registerPluginSession(childId, 'text_only')
    }
    const raw = await new Promise<unknown>((resolve, reject) => {
      timer = setTimeout(() => {
        try { ac.abort() } catch { /* ignore */ }
        if (childId !== '') cancelDirectAgent(childId, 'user')
        reject(new Error('AI 润色超时，请稍后重试'))
      }, timeoutMs)
      act!.result.then(
        (v) => { if (timer != null) clearTimeout(timer); resolve(v) },
        (e) => { if (timer != null) clearTimeout(timer); reject(e) },
      )
    })
    const rec = raw != null && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
    const structured = rec.structured ?? undefined
    const text = extractSubagentText(raw)
    if (text == null || text.trim() === '') {
      deps.log('ai-polish direct returned no text: keys=' + Object.keys(rec).join(','))
    }
    return { ok: true, structured, text, ...(childId !== '' ? { childId } : {}) }
  } catch (e) {
    try { ac.abort() } catch { /* ignore */ }
    if (childId !== '') cancelDirectAgent(childId, 'user')
    return { ok: false, error: errText(e) }
  } finally {
    if (timer != null) clearTimeout(timer)
    if (act != null) {
      try { await act.dispose() } catch { /* ignore */ }
    }
    if (childId !== '') unregisterPluginSession(childId)
  }
}

export function createPolishHandlers(deps: RouteDeps): RouteHandler[] {
  const assetRoot = assetRootOf(deps)
  return [
    {
      match: (method, sub) => method === 'GET' && sub === '/polish/presets',
      run: async (_req, res) => {
        try {
          const presets = readPolishPresets(assetRoot)
          sendJson(res, 200, { ok: true, presets, file: polishPresetsFile(assetRoot) })
        } catch (e) {
          sendErr(res, 500, '读取润色预设失败：' + errText(e))
        }
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/polish/presets',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        try {
          const presets = writePolishPresets(assetRoot, body.presets)
          sendJson(res, 200, { ok: true, presets, file: polishPresetsFile(assetRoot) })
        } catch (e) {
          sendErr(res, 400, '保存润色预设失败：' + errText(e))
        }
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/polish',
      run: async (req, res, u) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const selectedText = typeof body.selectedText === 'string' ? body.selectedText.trim() : ''
        const instruction = typeof body.instruction === 'string' ? body.instruction.trim() : ''
        if (selectedText === '') return sendErr(res, 400, '待润色原文不能为空')
        if (selectedText.length > 12_000) return sendErr(res, 400, '单次润色原文过长（上限 12000 字）')
        if (instruction === '') return sendErr(res, 400, '润色指令不能为空')
        if (instruction.length > 1_000) return sendErr(res, 400, '润色指令过长（上限 1000 字）')

        const t0 = Date.now()
        const dialog = projectOf(u) || (typeof body.dialog === 'string' ? body.dialog.trim() : '')
        let board: ReturnType<typeof load>['board'] | null = null
        if (dialog !== '' && existsSync(dialog)) {
          try { board = load(dialog).board } catch { board = null }
        }
        const effDriver = dialog !== '' && board != null ? driverWithRunOptions(dialog, deps.driver) : deps.driver

        // Prompt 189：优先走宿主 ctx.llm.prepareCall/stream 极速直连（零子代理与沙箱开销）
        const quick = await runQuickLlmText(effDriver, {
          system: POLISH_QUICK_SYSTEM,
          prompt: buildQuickPolishPrompt(selectedText, instruction),
          maxTokens: Math.min(8192, Math.max(1024, selectedText.length * 2)),
          timeoutMs: 30_000,
          billing: {
            stateDir: deps.stateDir,
            category: 'polish',
            project: dialog || undefined,
            projectName: board?.plan.name || undefined,
            label: 'AI 润色',
          },
        })
        if (quick.ok) {
          deps.log(`ai-polish done channel=quickllm durationMs=${quick.durationMs} model=${quick.model}`)
          deps.driver.log?.('ai-polish done', { channel: 'quickllm', durationMs: quick.durationMs, model: quick.model })
          return sendJson(res, 200, { ok: true, text: stripPolishFences(quick.text), channel: 'quickllm' })
        }

        // 回退既有 subagents 通道，保证 100% 向后兼容；直连模式统一走 text_only 的 wb-p-* 极简会话
        const prompt = buildPolishPrompt(selectedText, instruction)
        let r: { ok: boolean; structured?: unknown; text?: string; childId?: string; error?: string }
        if (shouldUseDirectAgent(effDriver)) {
          const polishCwd = dialog !== '' && existsSync(dialog) ? dialog : assetRoot
          r = await runDirectPolish({ ...deps, driver: effDriver }, polishCwd, prompt)
          if (r.childId != null && r.childId !== '') {
            recordSubagentBillingAsync(deps, {
              childId: r.childId,
              category: 'polish',
              project: dialog || undefined,
              projectName: board?.plan.name || undefined,
              label: 'AI 润色',
            })
          }
        } else if (dialog !== '' && existsSync(dialog)) {
          if (board != null) {
            r = await runScopedSubagent(dialog, board, effDriver, {
              label: 'ai-polish',
              prompt,
              readOnly: true,
              outputSchema: POLISH_OUTPUT_SCHEMA as unknown as Record<string, unknown>,
              timeoutMs: 45_000,
            })
            recordSubagentBillingAsync(deps, {
              childId: r.childId,
              category: 'polish',
              project: dialog,
              projectName: board.plan.name || undefined,
              label: 'AI 润色',
            })
          } else {
            r = await runDirectPolish(deps, dialog, prompt)
          }
        } else {
          r = await runDirectPolish(deps, assetRoot, prompt)
        }
        const structuredText = r.structured != null && typeof r.structured === 'object' && !Array.isArray(r.structured)
          && typeof (r.structured as Record<string, unknown>).text === 'string'
          ? String((r.structured as Record<string, unknown>).text)
          : ''
        const rawText = structuredText.trim() !== '' ? structuredText : (extractSubagentText(r) ?? '')
        if (!r.ok || rawText.trim() === '') {
          if (r.ok) {
            const rec = r as unknown as Record<string, unknown>
            deps.log('ai-polish empty result: keys=' + Object.keys(rec).join(','))
          }
          return sendErr(res, 502, r.error ?? 'AI 润色未返回有效内容')
        }
        const durationMs = Date.now() - t0
        deps.log(`ai-polish done channel=subagent durationMs=${durationMs} fallback=${quick.reason}`)
        deps.driver.log?.('ai-polish done', { channel: 'subagent', durationMs, fallbackReason: quick.reason })
        sendJson(res, 200, { ok: true, text: stripPolishFences(rawText), channel: 'subagent' })
      },
    },
  ]
}
