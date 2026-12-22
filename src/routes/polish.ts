/**
 * AI 润色 HTTP 路由：
 *  - `GET /polish/presets`：读取 `<dataRoot>/shared/polish.json`（首次自动初始化 4 条默认预设）；
 *  - `POST /polish/presets`：保存自定义预设到 `<dataRoot>/shared/polish.json`；
 *  - `POST /polish`：极简润色接口，仅接收 `{ selectedText, instruction }`（不读节点提示词/无关上下文），
 *    复用宿主 subagents / LLM 能力直接返回润色后纯正文。
 */
import { existsSync, readFileSync } from 'node:fs'
import { extractAiParagraphText } from '../aislot.js'
import { outputAbs } from '../artifact.js'
import { collectProjectFormCatalog } from '../cover.js'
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
import { cancelDirectAgent, driverWithRunOptions, extractSubagentText, resolveAgentOptionsOf, runScopedSubagent, shouldUseDirectAgent, startDirectAgentActivation } from '../driver.js'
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
    return { ok: false, error: '当前环境未提供 AI 对话服务，无法执行润色' }
  }
  const preset = deps.driver.reviewerPreset != null && deps.driver.reviewerPreset !== ''
    ? deps.driver.reviewerPreset
    : deps.driver.agentPreset
  const resolveDriver = (deps.driver.stateDir ?? '').trim() !== '' || (deps.stateDir ?? '').trim() === ''
    ? deps.driver
    : { ...deps.driver, stateDir: deps.stateDir }
  const polishAgentOptions = await resolveAgentOptionsOf(resolveDriver, null, 'text_only')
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
    const stopReason = typeof rec.stopReason === 'string' ? rec.stopReason : ''
    const rawError = typeof rec.error === 'string' ? rec.error.trim() : ''
    if ((stopReason === 'error' || stopReason === 'aborted') && structured == null) {
      const errMsg = rawError !== '' ? rawError : (stopReason === 'aborted' ? 'AI 执行已中止' : 'AI 执行异常')
      return { ok: false, error: errMsg, ...(childId !== '' ? { childId } : {}) }
    }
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
              role: 'text_only',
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
            r = await runDirectPolish({ ...deps, driver: effDriver }, dialog, prompt)
          }
        } else {
          r = await runDirectPolish({ ...deps, driver: effDriver }, assetRoot, prompt)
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
    {
      match: (method, sub) => method === 'POST' && sub === '/editor/ai-block-generate',
      run: async (req, res, u) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const blockName = typeof body.blockName === 'string' && body.blockName.trim() !== ''
          ? body.blockName.trim().slice(0, 80)
          : 'AI段落'
        const promptText = typeof body.prompt === 'string' ? body.prompt.trim() : ''
        if (promptText === '') return sendErr(res, 400, '写作提示词不能为空')
        if (promptText.length > 4_000) return sendErr(res, 400, '写作提示词过长（上限 4000 字）')
        const rawDocCtx = typeof body.docContext === 'string' ? body.docContext.trim() : ''
        const docContext = rawDocCtx.length > 12_000 ? rawDocCtx.slice(0, 12_000) + '\n…（后略）' : rawDocCtx
        const rawDeps = Array.isArray(body.deps)
          ? body.deps.filter((x): x is string => typeof x === 'string' && x.trim() !== '').map((x) => x.trim())
          : []

        const dialog = projectOf(u) || (typeof body.dialog === 'string' ? body.dialog.trim() : '')
        let board: ReturnType<typeof load>['board'] | null = null
        if (dialog !== '' && existsSync(dialog)) {
          try { board = load(dialog).board } catch { board = null }
        }
        const effDriver = dialog !== '' && board != null ? driverWithRunOptions(dialog, deps.driver) : deps.driver

        const promptLines: string[] = [
          `你正在撰写文档中的 AI段落「${blockName}」。`,
          board?.plan?.name ? `所属项目：${board.plan.name}` : '',
          '',
          '## 本块写作要求',
          promptText,
        ].filter((x, idx) => (idx < 2 ? x !== '' : true))

        const allowReadPaths: string[] = []
        if (dialog !== '' && board != null) {
          try {
            const catalog = collectProjectFormCatalog(dialog)
            const filledFields = catalog.fields.filter((f) => f.value.trim() !== '').slice(0, 40)
            if (filledFields.length > 0) {
              promptLines.push('', '## 项目表单关键信息')
              for (const f of filledFields) {
                promptLines.push(`- ${f.label}（${f.key}）：${f.value}`)
              }
            }
          } catch { /* ignore */ }

          if (rawDeps.length > 0) {
            const byId = new Map(board.nodes.map((n) => [n.id, n]))
            const depSections: string[] = []
            let totalDepChars = 0
            const MAX_TOTAL_DEP_CHARS = 36_000
            const MAX_ONE_DEP_CHARS = 12_000
            for (const depId of rawDeps) {
              const depUnit = byId.get(depId)
              if (depUnit == null || !depUnit.output) continue
              const abs = outputAbs(dialog, depUnit.output)
              if (abs === '' || !existsSync(abs)) continue
              allowReadPaths.push(abs)
              if (totalDepChars >= MAX_TOTAL_DEP_CHARS) continue
              try {
                const content = readFileSync(abs, 'utf8').replace(/^\uFEFF/, '').trim()
                if (content === '') continue
                const remain = Math.min(MAX_ONE_DEP_CHARS, MAX_TOTAL_DEP_CHARS - totalDepChars)
                const snippet = content.length > remain ? content.slice(0, remain) + '\n…（后略）' : content
                totalDepChars += snippet.length
                depSections.push(`### 参考章节：${depUnit.title}（${depUnit.id}）\n${snippet}`)
              } catch { /* ignore */ }
            }
            if (depSections.length > 0) {
              promptLines.push('', '## 参考依赖章节正文', ...depSections)
            }
          }
        }

        if (docContext !== '') {
          promptLines.push('', '## 当前文档上下文', docContext)
        }

        promptLines.push(
          '',
          '## 输出规范',
          '- 直接输出该块的正文 Markdown 内容，不要包含多余的开场白、解释语或外层 ```markdown 代码块。',
          '- 若引用数据，必须与上方项目表单信息、参考章节或文档上下文保持严格一致，不得编造数据。',
        )

        const fullPrompt = promptLines.join('\n')
        const t0 = Date.now()
        const billingLabel = 'AI段落：' + blockName

        // 统一优先直连 runQuickLlmText（零子代理启动与工具干扰开销），失败或返回空再回退 text_only 子代理
        const quick = await runQuickLlmText(effDriver, {
          system: '你是专业的方案文档撰写助手。严格按要求输出可直接落入文档的纯净正文 Markdown，不得输出多余寒暄或代码块围栏。',
          prompt: fullPrompt,
          maxTokens: 4096,
          timeoutMs: 60_000,
          billing: {
            stateDir: deps.stateDir,
            category: 'polish',
            project: dialog || undefined,
            projectName: board?.plan?.name || undefined,
            label: billingLabel,
          },
        })
        if (quick.ok) {
          const cleaned = extractAiParagraphText({ text: quick.text })
          if (cleaned !== '') {
            deps.log(`editor-ai-block done channel=quickllm durationMs=${quick.durationMs} model=${quick.model}`)
            return sendJson(res, 200, { ok: true, text: cleaned, channel: 'quickllm' })
          }
        }

        const quickReason = !quick.ok ? quick.reason : '直连 LLM 返回空正文'
        const fallbackPrompt = fullPrompt
          + '\n- 若环境提供 structured_output 工具，请调用 structured_output 并将最终正文放入 text 字段；否则直接输出最终正文 Markdown。'
        let r: { ok: boolean; structured?: unknown; text?: string; childId?: string; error?: string }
        let channel: 'subagent' | 'direct' = 'subagent'
        if (dialog !== '' && board != null) {
          r = await runScopedSubagent(dialog, board, effDriver, {
            label: 'editor-ai-block',
            prompt: fallbackPrompt,
            allowReadPaths,
            readOnly: true,
            role: 'text_only',
            outputSchema: POLISH_OUTPUT_SCHEMA as unknown as Record<string, unknown>,
            timeoutMs: 90_000,
          })
          recordSubagentBillingAsync(deps, {
            childId: r.childId,
            category: 'polish',
            project: dialog,
            projectName: board.plan.name || undefined,
            label: billingLabel,
          })
        } else {
          channel = 'direct'
          r = await runDirectPolish({ ...deps, driver: effDriver }, assetRoot, fallbackPrompt, 60_000)
          if (r.childId != null && r.childId !== '') {
            recordSubagentBillingAsync(deps, {
              childId: r.childId,
              category: 'polish',
              label: billingLabel,
            })
          }
        }
        const cleaned = extractAiParagraphText(r)
        if (!r.ok || cleaned === '') {
          const errDetail = (r.error != null && r.error.trim() !== '')
            ? r.error.trim()
            : (quickReason !== '' ? `AI段落未返回有效正文（${quickReason}）` : 'AI段落未返回有效正文')
          return sendErr(res, 502, errDetail)
        }
        deps.log(`editor-ai-block done channel=${channel} durationMs=${Date.now() - t0} fallback=${quickReason}`)
        return sendJson(res, 200, { ok: true, text: cleaned, channel })
      },
    },
  ]
}
