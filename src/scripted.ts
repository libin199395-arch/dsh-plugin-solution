/**
 * 固定模板直出执行器：`mode === 'fixed'` 的节点由服务端纯模板引擎渲染落盘，**不派写手子代理、不起外部子进程**。
 *
 * 三层渲染优先级：
 *  1. 项目级固定模板覆盖文件（存在且非空）；
 *  2. `cmd` 以 `snippet:` 开头时的模板片段文件（未找到片段且 `unit.config` 非空时回退内联）；
 *  3. `mode === 'fixed'` 且 `unit.config` 非空的内联模板（支持 `{{变量}}` 与受控只读 `{{ai:...}}` 槽位）。
 *
 * 存量兼容：
 *  - 若存量节点残留非 `snippet:` 的历史 `cmd`（如旧 `skill:boq-split` 或历史命令串）且无项目固定模板覆盖，
 *    绝不抛未捕获异常、绝不起外部子进程，统一返回明确停用引导（fail-closed）。
 *
 * 边界（别越过）：
 *  1. 本模块只负责"产出 + 报告"，**不改板子**：状态回写、证据、事件都在 driver 里做；
 *  2. 一切异常一律 fail-closed：返回 `ok: false` + reasons，由 driver 判 blocked，绝不回落成 done。
 */

import { existsSync, mkdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { renameSyncRetry, writeFileSyncRetry } from './fsretry.js'
import { dirname, basename, join } from 'node:path'
import { randomBytes } from 'node:crypto'
import {
  AI_SLOT_OUTPUT_SCHEMA,
  extractAiParagraphText,
  extractAiSlotsWithContext,
  fillAiSlotsInTemplate,
  type AiSlotSpec,
} from './aislot.js'
import { outputAbs as safeOutputAbs } from './artifact.js'
import { resolveExternalDeps } from './externaldeps.js'
import { ensureXlsxSidecar, isParseableXlsxPath, parseXlsxBuffer, renderXlsxToMarkdown } from './xlsxparse.js'
import {
  SCRIPT_CMD_PREFIX,
  executeUnitScript,
  isScriptCmd,
  readLibraryScriptText,
  readProjectScriptText,
  scriptIdOfCmd,
  type BuildXlsxBufferFn,
  type ScriptMaterialInput,
} from './scriptrunner.js'

import type { SpawnFn } from './spawn.js'
import type { Board, Unit } from './schema.js'
import type { Scenario } from './scenario.js'
import {
  SnippetError,
  buildScriptVars,
  loadSnippetIndex,
  projectTemplatePath,
  readProjectTemplateText,
  renderVars,
  resolveSnippetDir,
  varsHash,
  type SnippetIndex,
  type VarTable,
} from './snippet.js'

/** cmd 前缀：`snippet:<id>` = 片段渲染（与片段库同一约定） */
export const SNIPPET_CMD_PREFIX = 'snippet:'

const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e))

/** 异常 → 理由列表：SnippetError 自带多条，其余按单条处理。 */
function reasonsOf(e: unknown): string[] {
  if (e instanceof SnippetError) return e.reasons
  return [errText(e)]
}

export interface ScriptedInput {
  /** 对话目录（= 项目根，命令的 cwd） */
  project: string
  /** 派工前的板子快照（片段变量里的板子上下文从这里取） */
  board: Board
  unit: Unit
  scenario: Scenario | null
  /** 卡目录（相对场景目录解析）：片段目录缺省时从它逐级上找「模板片段」 */
  cardDir?: string
  /** 插件级片段目录（场景 units.snippetDir 优先） */
  snippetDir?: string
  /** @deprecated 保留签名兼容，纯固定模板执行器不再起子进程 */
  spawn?: SpawnFn
  /** 私有数据根（用于跨项目只读依赖跨设备路径自愈） */
  dataRoot?: string
  /** @deprecated 保留签名兼容，已不再使用 */
  skillsRoot?: string
  /** @deprecated 保留签名兼容，已不再使用 */
  skillsRoots?: string[]
  /** @deprecated 保留签名兼容，外部 shell 命令已停用 */
  allowShellCommand?: boolean
  /** 受控只读 AI 槽位执行器（仅固定模板含 `{{ai:...}}` 时调用；纯固定模板绝不触发） */
  aiSlotRunner?: (req: {
    label: string
    prompt: string
    allowReadPaths: string[]
    readOnly: true
    outputSchema: Record<string, unknown>
    slotIndex?: number
    slotTotal?: number
    slotKey?: string
    signal?: AbortSignal
  }) => Promise<{ ok: boolean; text?: string; structured?: unknown; error?: string; childId?: string; abortedBySentinel?: boolean }>
  /** AI 槽位单次空返回或瞬时报错后的自动重试退避毫秒数（默认 300ms，上限 1000ms） */
  aiSlotRetryDelayMs?: number
  /** 协作中止检查（含 AI 槽位或脚本直出时检测） */
  isAborted?: () => boolean
  /** 可选外部中止信号（在 AI 槽位逐槽执行前后实时感知并透传至子代理） */
  signal?: AbortSignal
  /** 进入每个 AI 槽位前的实时进度回调（1-based 序号、总数与槽位名） */
  onSlotProgress?: (info: { slotIndex: number; slotTotal: number; slotKey: string }) => void
  /** 本节挂载的只读材料路径列表（由调用方解析后注入，供脚本直出 ctx.materials 读取） */
  materials?: ReadonlyArray<ScriptMaterialInput>
  /** 可选 .xlsx 生成器（由调用方注入，保持 node 层不反向依赖 docout 层） */
  buildXlsxBuffer?: BuildXlsxBufferFn
  timeoutMs?: number
  log?: (msg: string, data?: Record<string, unknown>) => void
}

/** 一次脚本段执行的结果：ok=true 只代表"写出来了"，够不够格由 driver 的 judge 判。 */
export interface ScriptedOutcome {
  ok: boolean
  kind: 'snippet' | 'command'
  reasons: string[]
  /** 写盘后的字节数（没写成为 0） */
  bytes: number
  /** 产物绝对路径（没写成也给出，便于排障） */
  outputAbs: string
  /** 命令形态的退出码 */
  code?: number
  /** 模板来源：'project-override' | 'snippet:<id>' | 'inline' */
  templateSource?: string
  /** 片段形态的证据：片段 id / 文件 / 字节数 / 变量取值哈希 / 用到的键 / 模板来源 / AI 槽位 */
  snippet?: { id: string; file: string; bytes: number; varsHash: string; varsUsed: string[]; source?: string; aiSlotsUsed?: string[] }
}

/** 失败结果：所有 fail-closed 分支都从这里出，避免到处手抄同一坨空值。 */
function failed(kind: 'snippet' | 'command', reasons: string[], outputAbs: string, code?: number): ScriptedOutcome {
  const r: ScriptedOutcome = { ok: false, kind, reasons: reasons.length > 0 ? reasons : ['脚本段执行失败'], bytes: 0, outputAbs }
  if (code !== undefined) r.code = code
  return r
}

/** 单元的产物绝对路径；没有 output 或**越界**返回空串（脚本段没有落盘位置，一律判失败）。 */
export function scriptedOutputAbs(project: string, unit: Unit): string {
  // T-09 / F-02：与 artifact.outputAbs 共用规范化路径与越界判据 —— 脚本段也是写口，不许写到对话目录外面或根目录本身
  return safeOutputAbs(project, unit.output)
}

const SKIP_PROMPT_VAR_KEYS = new Set(['dialog', 'project.dir', 'scenario.dir', 'unit.config', 'unit.card', 'unit.output'])
const MAX_PROMPT_VARS = 40
const MAX_PROMPT_VAR_VALUE_CHARS = 400
const MAX_TOTAL_DEP_CHARS = 36000
const MAX_ONE_DEP_CHARS = 12000

/** 收集最多 40 条非空项目变量摘要，供固定模板 AI 槽位子代理参考。 */
function collectPromptVarSummary(vars: VarTable): string[] {
  const lines: string[] = []
  for (const [k, raw] of Object.entries(vars)) {
    if (lines.length >= MAX_PROMPT_VARS) break
    if (SKIP_PROMPT_VAR_KEYS.has(k)) continue
    if (typeof raw !== 'string' && typeof raw !== 'number' && typeof raw !== 'boolean') continue
    const text = String(raw).trim()
    if (text === '') continue
    const shown = text.length > MAX_PROMPT_VAR_VALUE_CHARS
      ? text.slice(0, MAX_PROMPT_VAR_VALUE_CHARS) + '…'
      : text
    lines.push(`- ${k}：${shown}`)
  }
  return lines
}

/** 为固定模板中的单个 AI 槽位组装只读写作提示词与允许读取的上游节点路径。 */
export function buildFixedAiSlotPrompt(
  input: ScriptedInput,
  vars: VarTable,
  varSummaryLines: string[],
  slot: AiSlotSpec,
): { prompt: string; allowReadPaths: string[] } {
  const depIds = slot.deps.length > 0 ? slot.deps : (Array.isArray(input.unit.deps) ? input.unit.deps : [])
  const byId = new Map(input.board.nodes.map((n) => [n.id, n]))
  const allowReadPaths: string[] = []
  const depSections: string[] = []
  let totalDepChars = 0

  for (const depId of depIds) {
    const depUnit = byId.get(depId)
    if (depUnit == null || !depUnit.output) continue
    const abs = safeOutputAbs(input.project, depUnit.output)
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
    } catch { /* 跳过不可读依赖 */ }
  }

  // 跨项目只读上游依赖内联摘录（受同一字数总预算约束；缺失/未完成附带软依赖提醒）
  if (input.project !== '' && Array.isArray(input.unit.externalDeps) && input.unit.externalDeps.length > 0) {
    const extResolved = resolveExternalDeps(input.project, input.unit.externalDeps, {
      currentProject: input.project,
      dataRoot: input.dataRoot,
    })
    for (const ext of extResolved) {
      let addedContent = false
      for (const f of ext.files) {
        if (!f.exists || f.abs === '') continue
        allowReadPaths.push(f.abs)
        if (totalDepChars >= MAX_TOTAL_DEP_CHARS) continue
        let content = ''
        try {
          if (isParseableXlsxPath(f.abs)) {
            const wb = parseXlsxBuffer(readFileSync(f.abs))
            content = renderXlsxToMarkdown(wb, { maxRowsPerSheet: 60, maxChars: MAX_ONE_DEP_CHARS }).trim()
          } else if (/\.(?:md|markdown|txt|csv|json|ya?ml)$/i.test(f.abs)) {
            content = readFileSync(f.abs, 'utf8').replace(/^\uFEFF/, '').trim()
          }
        } catch { /* 跳过不可读跨项目文件 */ }
        if (content === '') continue
        const remain = Math.min(MAX_ONE_DEP_CHARS, MAX_TOTAL_DEP_CHARS - totalDepChars)
        const snippet = content.length > remain ? content.slice(0, remain) + '\n…（后略）' : content
        totalDepChars += snippet.length
        const isMain = ext.main != null && ext.main.abs === f.abs
        const warnLine = ext.warning !== '' ? `（提示：${ext.warning}）\n` : ''
        depSections.push(
          `### 跨项目参考：项目《${ext.resolvedProjectName}》· ${ext.unitTitle}${!isMain ? `（${basename(f.rel)}）` : ''}\n${warnLine}${snippet}`,
        )
        addedContent = true
      }
      if (!addedContent && ext.warning !== '') {
        depSections.push(
          `### 跨项目参考：项目《${ext.resolvedProjectName}》· ${ext.unitTitle}\n提示：${ext.warning}；允许继续填写，缺失数据请按实标注【待确认】，严禁编造。`,
        )
      }
    }
  }

  const projectName = typeof vars['project.name'] === 'string' && vars['project.name'].trim() !== ''
    ? vars['project.name'].trim()
    : (input.board.plan?.name ?? '').trim()

  const lines: string[] = [
    `你正在填写方案节点《${input.unit.title}》（${input.unit.id}）固定模板中的 AI 槽位「${slot.key}」。`,
    ...(projectName !== '' ? [`所属项目：${projectName}`] : []),
    '',
    '## 本槽位写作要求',
    slot.guide.trim() !== '' ? slot.guide.trim() : `请围绕「${slot.key}」撰写准确、精炼、专业的内容。`,
  ]

  if (slot.inTableCell) {
    lines.push('', '## 所在表格上下文')
    if (slot.tableHeader != null && slot.tableHeader !== '') lines.push(`- 表头行：${slot.tableHeader}`)
    if (slot.rowTemplate != null && slot.rowTemplate !== '') lines.push(`- 当前行骨架：${slot.rowTemplate}`)
  } else if (slot.surroundingTemplate != null && slot.surroundingTemplate !== '') {
    lines.push(
      '',
      '## 所在模板上下文',
      `下方 \`【此处填入：${slot.key}】\` 即为当前槽位在模板中的精确嵌入位置（相邻普通变量已在阶段 1 完成替换）：`,
      slot.surroundingTemplate,
    )
  }

  if (varSummaryLines.length > 0) {
    lines.push('', '## 项目关键变量', ...varSummaryLines)
  }

  if (depSections.length > 0) {
    lines.push('', '## 参考上游章节正文', ...depSections)
  }

  lines.push('', '## 输出规范')
  if (slot.inTableCell) {
    lines.push(
      '- 当前槽位位于 Markdown 表格单元格内，仅输出该单元格紧凑文本，不要输出表格边框 `|`、外层代码围栏或开场白；如需分点换行可直接换行，系统会自动转为 `<br>`。',
    )
  } else if (slot.inlineInText === true) {
    lines.push(
      `- 当前槽位嵌入在正文或列表行内，仅输出直接填入 \`【此处填入：${slot.key}】\` 位置的紧凑数值、短语或短句，不要重复槽位前后的模板已有文字，不要输出多余换行、表格、解释语或外层代码围栏。`,
    )
  } else {
    lines.push(
      '- 直接输出该槽位所需的标准 Markdown 正文或完整 Markdown 表格，不要包含多余开场白、解释语或外层代码围栏。',
    )
  }
  lines.push(
    '- 引用数据须与上方项目变量或参考章节保持严格一致，不得编造数据。',
    '- 所需项目变量、参考章节与模板上下文均已完整内联在上方，严禁尝试读取工作区文件或调用外部工具；若计算或填写所需的某项源数据在上方资料中明确未提供或为 0，须结合模板上下文按实填写（如按 0 / 0.00% 计或标注【待确认】），不得编造数据。',
    '- 若环境提供 `structured_output` 工具，请调用 `structured_output` 并将最终文本放入 `text` 字段；否则直接输出最终文本。',
  )

  return { prompt: lines.join('\n'), allowReadPaths }
}

/**
 * 用给定模板文本渲染变量（及可选 AI 槽位）并写盘（项目覆盖 / snippet 片段 / 内联模板共用）：
 *  1) 无 AI 槽位 → 100% 原纯本地快路径（不触发 aiSlotRunner）；
 *  2) 含 AI 槽位 → 先 fail-fast 校验普通变量（不消耗 AI 额度）→ 逐槽位调用只读轻量子代理 → 安全回填写盘。
 */
async function renderTemplateAndWrite(
  input: ScriptedInput,
  tpl: string,
  meta: { id: string; file: string; source: string },
  outputAbs: string,
): Promise<ScriptedOutcome> {
  const vars = buildScriptVars({
    project: input.project,
    board: input.board,
    unit: input.unit,
    scenario: input.scenario,
    dataRoot: input.dataRoot,
  })
  const initialSlots = extractAiSlotsWithContext(tpl)

  // 阶段 1a：无 AI 槽位 → 纯本地快路径（0 token，零回归）
  if (initialSlots.length === 0) {
    let rendered: { text: string; used: string[]; hash: string }
    try {
      const r = renderVars(tpl, vars)
      rendered = { text: r.text, used: r.used, hash: varsHash(vars, r.used) }
    } catch (e) {
      return failed('snippet', reasonsOf(e), outputAbs)
    }

    try {
      mkdirSync(dirname(outputAbs), { recursive: true })
      writeFileSyncRetry(outputAbs, rendered.text, 'utf8')
    } catch (e) {
      return failed('snippet', ['产物写入失败：' + outputAbs + '：' + errText(e)], outputAbs)
    }

    const bytes = statSync(outputAbs).size
    const out: ScriptedOutcome = {
      ok: true,
      kind: 'snippet',
      reasons: [],
      bytes,
      outputAbs,
      templateSource: meta.source,
      snippet: { id: meta.id, file: meta.file, bytes, varsHash: rendered.hash, varsUsed: rendered.used, source: meta.source },
    }
    input.log?.('scripted snippet', { id: meta.id, source: meta.source, bytes, vars: rendered.used.length })
    return out
  }

  // 阶段 1b：含 AI 槽位 → 先 fail-fast 校验并渲染普通变量（缺变量直接阻塞，不消耗 AI 额度）
  let varsRendered: { text: string; used: string[] }
  try {
    varsRendered = renderVars(tpl, vars, { preserveAiSlots: true })
  } catch (e) {
    return failed('snippet', reasonsOf(e), outputAbs)
  }

  if (input.aiSlotRunner == null) {
    return failed('snippet', ['固定模板包含 AI 槽位，但当前未提供 AI 子代理服务'], outputAbs)
  }

  // 阶段 2：在已替换普通变量的模板上提取上下文，逐个槽位调用只读轻量子代理
  const slots = extractAiSlotsWithContext(varsRendered.text)
  const effectiveSlots = slots.length > 0 ? slots : initialSlots
  const varSummaryLines = collectPromptVarSummary(vars)
  const slotValues: Record<string, string> = {}
  const aiSlotsUsed: string[] = []
  const errors: string[] = []
  const isAbortedNow = (): boolean => input.isAborted?.() === true || input.signal?.aborted === true
  const slotTotal = effectiveSlots.length
  const retryDelayMs = typeof input.aiSlotRetryDelayMs === 'number' && Number.isFinite(input.aiSlotRetryDelayMs)
    ? Math.min(1000, Math.max(0, Math.floor(input.aiSlotRetryDelayMs)))
    : 300
  const waitBeforeRetry = async (): Promise<boolean> => {
    if (isAbortedNow()) return false
    if (retryDelayMs <= 0) return !isAbortedNow()
    return await new Promise<boolean>((resolveWait) => {
      let settled = false
      const finish = (ok: boolean): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        try { input.signal?.removeEventListener('abort', onAbortWait) } catch { /* 忽略 */ }
        resolveWait(ok && !isAbortedNow())
      }
      const onAbortWait = (): void => { finish(false) }
      const timer = setTimeout(() => { finish(true) }, retryDelayMs)
      if (typeof (timer as { unref?: () => void }).unref === 'function') {
        (timer as { unref: () => void }).unref()
      }
      if (input.signal != null) {
        if (input.signal.aborted) {
          finish(false)
          return
        }
        input.signal.addEventListener('abort', onAbortWait, { once: true })
      }
    })
  }
  const AI_SLOT_RETRY_HINT = '\n\n（重试纠偏提醒：上一轮未获取到有效正文。请直接调用 structured_output({ "text": "<最终正文>" }) 提交非空正文，或直接输出纯净正文，严禁返回空内容、纯空白或无关字段。）'

  for (let i = 0; i < slotTotal; i += 1) {
    const slot = effectiveSlots[i]
    const slotIndex = i + 1
    if (isAbortedNow()) {
      return failed('snippet', ['已中止'], outputAbs)
    }
    try {
      input.onSlotProgress?.({ slotIndex, slotTotal, slotKey: slot.key })
    } catch { /* 进度回调异常不阻断槽位执行 */ }
    const built = buildFixedAiSlotPrompt(input, vars, varSummaryLines, slot)

    const runSlotOnce = async (promptText: string): Promise<
      | { kind: 'ok'; text: string }
      | { kind: 'aborted' }
      | { kind: 'sentinel'; reason: string }
      | { kind: 'retryable'; reason: string }
    > => {
      try {
        const res = await input.aiSlotRunner!({
          label: `tpl-${input.unit.id}-${slot.key}`,
          prompt: promptText,
          allowReadPaths: built.allowReadPaths,
          readOnly: true,
          outputSchema: AI_SLOT_OUTPUT_SCHEMA as unknown as Record<string, unknown>,
          slotIndex,
          slotTotal,
          slotKey: slot.key,
          ...(input.signal != null ? { signal: input.signal } : {}),
        })
        if (res.abortedBySentinel === true) {
          return { kind: 'sentinel', reason: String(res.error ?? '').trim() || '触发异常熔断' }
        }
        if (isAbortedNow() || res.error === '已中止') {
          return { kind: 'aborted' }
        }
        const cleaned = extractAiParagraphText(res)
        if (res.ok && cleaned !== '') {
          return { kind: 'ok', text: cleaned }
        }
        return { kind: 'retryable', reason: String(res.error ?? '').trim() || 'AI 未返回有效内容' }
      } catch (e) {
        if (isAbortedNow()) {
          return { kind: 'aborted' }
        }
        return { kind: 'retryable', reason: errText(e) || '执行异常' }
      }
    }

    const first = await runSlotOnce(built.prompt)
    if (first.kind === 'aborted') {
      return failed('snippet', ['已中止'], outputAbs)
    }
    if (first.kind === 'sentinel') {
      return failed('snippet', [`AI 槽位「${slot.key}」填充失败：${first.reason}`], outputAbs)
    }
    if (first.kind === 'ok') {
      slotValues[slot.key] = first.text
      aiSlotsUsed.push(slot.key)
      continue
    }

    input.log?.('scripted ai-slot retry scheduled', {
      id: input.unit.id,
      slotKey: slot.key,
      firstReason: first.reason,
      retryDelayMs,
    })
    const canRetry = await waitBeforeRetry()
    if (!canRetry) {
      return failed('snippet', ['已中止'], outputAbs)
    }
    const retry = await runSlotOnce(built.prompt + AI_SLOT_RETRY_HINT)
    if (retry.kind === 'aborted') {
      return failed('snippet', ['已中止'], outputAbs)
    }
    if (retry.kind === 'sentinel') {
      return failed('snippet', [`AI 槽位「${slot.key}」填充失败：${retry.reason}`], outputAbs)
    }
    if (retry.kind === 'ok') {
      slotValues[slot.key] = retry.text
      aiSlotsUsed.push(slot.key)
      continue
    }
    const detail = retry.reason !== '' && retry.reason !== first.reason
      ? `${retry.reason}（首次：${first.reason}）`
      : (retry.reason || first.reason || 'AI 未返回有效内容')
    errors.push(`AI 槽位「${slot.key}」填充失败（已重试 1 次）：${detail}`)
  }

  if (errors.length > 0) {
    return failed('snippet', errors, outputAbs)
  }

  // 阶段 3：安全回填 AI 槽位并写盘（普通变量已在阶段 1 完成，AI 正文中的字面 {{...}} 绝不二次解析）
  const filled = fillAiSlotsInTemplate(varsRendered.text, slotValues, { preview: false })
  if (filled.unfilled.length > 0) {
    return failed('snippet', filled.unfilled.map((k) => `AI 槽位「${k}」未成功填充`), outputAbs)
  }

  try {
    mkdirSync(dirname(outputAbs), { recursive: true })
    writeFileSyncRetry(outputAbs, filled.text, 'utf8')
  } catch (e) {
    return failed('snippet', ['产物写入失败：' + outputAbs + '：' + errText(e)], outputAbs)
  }

  const bytes = statSync(outputAbs).size
  const hash = varsHash(vars, varsRendered.used)
  const out: ScriptedOutcome = {
    ok: true,
    kind: 'snippet',
    reasons: [],
    bytes,
    outputAbs,
    templateSource: meta.source,
    snippet: {
      id: meta.id,
      file: meta.file,
      bytes,
      varsHash: hash,
      varsUsed: varsRendered.used,
      source: meta.source,
      aiSlotsUsed,
    },
  }
  input.log?.('scripted snippet', {
    id: meta.id,
    source: meta.source,
    bytes,
    vars: varsRendered.used.length,
    aiSlots: aiSlotsUsed.length,
  })
  return out
}

/**
 * 只读预判：给定固定模板/脚本节点在当前配置下是否包含 `{{ai:...}}` 槽位。
 * 严格复用 `runScriptedUnit` 的优先级解析模板文本：
 *  0. 若为 `script:` 或存在非空项目脚本覆盖 → `false`（纯本地脚本直出）；
 *  1. 项目级固定模板覆盖文件；
 *  2. `cmd: 'snippet:<id>'` 对应片段文件（未找到或索引异常且有非空内联模板时回退内联）；
 *  3. `mode === 'fixed'` 且无 `cmd` 时的非空 `unit.config` 内联模板。
 * 任意读取异常均安全返回 `false`（交由 `runScriptedUnit` 正常 fail-closed 报错）。
 */
export function scriptedUnitUsesAiSlots(
  input: Pick<ScriptedInput, 'project' | 'unit' | 'scenario' | 'cardDir' | 'snippetDir'>,
): boolean {
  try {
    const cmd = (input.unit.cmd ?? '').trim()
    const isFixed = input.unit.mode === 'fixed'
    const isSnippetCmd = cmd.startsWith(SNIPPET_CMD_PREFIX)
    const isScript = isScriptCmd(cmd)

    if (isFixed) {
      try {
        const projectScriptText = readProjectScriptText(input.project, input.unit.id)
        if (projectScriptText != null && projectScriptText.trim() !== '') return false
      } catch {
        return false
      }
    }
    if (isScript) return false

    if (isFixed) {
      let overrideText: string | null = null
      try {
        overrideText = readProjectTemplateText(input.project, input.unit.id)
      } catch {
        return false
      }
      if (overrideText != null && overrideText.trim() !== '') {
        return extractAiSlotsWithContext(overrideText).length > 0
      }
    }

    const inlineText = isFixed ? (input.unit.config ?? '') : ''
    const hasInline = inlineText.trim() !== ''

    if (isSnippetCmd) {
      const id = cmd.slice(SNIPPET_CMD_PREFIX.length).trim()
      if (id === '') return false
      const loc = resolveSnippetDir({ scenario: input.scenario, cardDir: input.cardDir ?? '', configured: input.snippetDir })
      if (loc.dir === '') {
        return hasInline ? extractAiSlotsWithContext(inlineText).length > 0 : false
      }
      let index: SnippetIndex
      try {
        index = loadSnippetIndex(loc.dir)
      } catch {
        return hasInline ? extractAiSlotsWithContext(inlineText).length > 0 : false
      }
      const entry = index.byId.get(id)
      if (entry == null) {
        return hasInline ? extractAiSlotsWithContext(inlineText).length > 0 : false
      }
      let tpl: string
      try {
        tpl = readFileSync(entry.file, 'utf8')
      } catch {
        return false
      }
      return extractAiSlotsWithContext(tpl).length > 0
    }

    if (isFixed && cmd === '' && hasInline) {
      return extractAiSlotsWithContext(inlineText).length > 0
    }
    return false
  } catch {
    return false
  }
}

/**
 * 执行一个固定模板节点（纯固定文本模板渲染器，不派写手子代理、不起外部子进程）。
 * 当 `unit.mode === 'fixed'` 时，三层渲染优先级：
 *  1. 项目级固定模板覆盖文件（存在且非空）；
 *  2. `cmd: 'snippet:<id>'` 对应片段文件（未找到片段且有非空 `unit.config` 时回退内联）；
 *  3. `mode === 'fixed'` 且非空 `unit.config` 内联模板（含 `{{变量}}` 与受控只读 `{{ai:...}}` 槽位）。
 * 存量老节点残留非 `snippet:` 的历史 `cmd` 且无项目固定模板覆盖时，返回停用引导文案（fail-closed）。
 * 本函数不抛异常：一切问题都落成 `ok:false` + reasons。
 */
export async function runScriptedUnit(input: ScriptedInput): Promise<ScriptedOutcome> {
  const cmd = (input.unit.cmd ?? '').trim()
  const isFixed = input.unit.mode === 'fixed'
  const isSnippetCmd = cmd.startsWith(SNIPPET_CMD_PREFIX)
  const isScript = isScriptCmd(cmd)
  const outputAbs = scriptedOutputAbs(input.project, input.unit)

  // 0) 「脚本直出」：项目存在非空脚本覆盖 `_源/内容源/脚本/<unitId>.js`，或 cmd 为 `script:<id>`
  let projectScriptText: string | null = null
  if (isFixed) {
    try {
      projectScriptText = readProjectScriptText(input.project, input.unit.id)
    } catch (e) {
      return failed('command', ['读取项目脚本覆盖文件失败：' + errText(e)], outputAbs)
    }
  }
  const hasProjectScript = projectScriptText != null && projectScriptText.trim() !== ''
  if (isFixed && (hasProjectScript || isScript)) {
    return runJsScriptUnit(input, cmd, hasProjectScript ? (projectScriptText as string) : null, outputAbs)
  }

  // 1) 项目级固定模板覆盖文件（存在且非空）：最高优先级
  let overrideText: string | null = null
  if (isFixed) {
    try {
      overrideText = readProjectTemplateText(input.project, input.unit.id)
    } catch (e) {
      return failed('snippet', ['读取项目模板覆盖文件失败：' + errText(e)], outputAbs)
    }
  }
  const hasOverride = overrideText != null && overrideText.trim() !== ''
  const inlineText = isFixed ? (input.unit.config ?? '') : ''
  const hasInline = inlineText.trim() !== ''

  const kind: 'snippet' | 'command' = (hasOverride || isSnippetCmd || (cmd === '' && hasInline)) ? 'snippet' : 'command'
  if (outputAbs === '') return failed(kind, ['脚本段没有产物路径（output），无法判定'], '')

  if (hasOverride) {
    const snippetId = isSnippetCmd ? cmd.slice(SNIPPET_CMD_PREFIX.length).trim() : ''
    const file = projectTemplatePath(input.project, input.unit.id)
    return renderTemplateAndWrite(
      input,
      overrideText as string,
      { id: snippetId || input.unit.id, file, source: 'project-override' },
      outputAbs,
    )
  }

  // 2) cmd: 'snippet:<id>' 对应片段文件（未找到片段且有非空 unit.config 时回退内联兜底）
  if (isSnippetCmd) {
    return runSnippet(input, cmd.slice(SNIPPET_CMD_PREFIX.length).trim(), outputAbs, hasInline ? inlineText : null)
  }

  // 3) mode === 'fixed' 且无 cmd 时，若 unit.config 非空则作为内联固定模板直出
  if (isFixed && cmd === '') {
    if (hasInline) {
      return renderTemplateAndWrite(input, inlineText, { id: input.unit.id, file: '(inline)', source: 'inline' }, outputAbs)
    }
    return failed('snippet', ['固定模板节点未配置模板内容（无项目覆盖、无 snippet 片段、无内联模板）'], outputAbs)
  }

  // 4) 存量老节点残留非 snippet:* 的历史 cmd（如 skill:boq-split 或旧命令串）：平滑降级引导，不起子进程
  if (cmd !== '') {
    return failed(
      'command',
      ['历史脚本命令「' + cmd + '」已停用，请将该节点切换为「生成类」并挂载对应外部技能，或配置固定文本模板'],
      outputAbs,
    )
  }

  return failed('command', ['固定模板节点未配置模板内容或片段命令'], outputAbs)
}

/** 片段形态：定位目录 → 加载索引 → 渲染（含可选 AI 槽位）→ 写 output。 */
async function runSnippet(input: ScriptedInput, id: string, outputAbs: string, inlineFallback: string | null): Promise<ScriptedOutcome> {
  if (id === '') return failed('snippet', ['cmd 写的是 snippet: 但没给片段 id'], outputAbs)

  const loc = resolveSnippetDir({ scenario: input.scenario, cardDir: input.cardDir ?? '', configured: input.snippetDir })
  if (loc.dir === '') {
    if (inlineFallback != null) {
      return renderTemplateAndWrite(input, inlineFallback, { id, file: '(inline)', source: 'inline' }, outputAbs)
    }
    return failed('snippet', ['片段目录未找到：场景 units.snippetDir / 插件 snippetDir / 技能目录下的「模板片段」都没有配置'], outputAbs)
  }

  let index: SnippetIndex
  try {
    index = loadSnippetIndex(loc.dir)
  } catch (e) {
    if (inlineFallback != null) {
      return renderTemplateAndWrite(input, inlineFallback, { id, file: '(inline)', source: 'inline' }, outputAbs)
    }
    return failed('snippet', reasonsOf(e), outputAbs)
  }
  const entry = index.byId.get(id)
  if (entry == null) {
    if (inlineFallback != null) {
      return renderTemplateAndWrite(input, inlineFallback, { id, file: '(inline)', source: 'inline' }, outputAbs)
    }
    return failed('snippet', ['片段索引里没有 id「' + id + '」（索引：' + index.file + '）'], outputAbs)
  }

  let tpl: string
  try {
    tpl = readFileSync(entry.file, 'utf8')
  } catch (e) {
    return failed('snippet', ['片段读取失败：' + entry.file + '：' + errText(e)], outputAbs)
  }
  return renderTemplateAndWrite(
    input,
    tpl,
    { id: entry.id, file: entry.file, source: SNIPPET_CMD_PREFIX + entry.id },
    outputAbs,
  )
}

function writeAtomicBuffer(abs: string, buf: Buffer): void {
  const dir = dirname(abs)
  mkdirSync(dir, { recursive: true })
  const tmp = join(dir, `.sw-script-${process.pid}-${Date.now()}-${randomBytes(4).toString('hex')}.tmp`)
  try {
    writeFileSyncRetry(tmp, buf)
    renameSyncRetry(tmp, abs)
  } catch (e) {
    try { rmSync(tmp, { force: true }) } catch { /* ignore */ }
    throw e
  }
}

/** 「脚本直出」执行器：在受控 node:vm 沙箱中运行 JS，0 Token 直出主产物与附加产物。 */
async function runJsScriptUnit(
  input: ScriptedInput,
  cmd: string,
  projectScriptOverride: string | null,
  outputAbs: string,
): Promise<ScriptedOutcome> {
  if (outputAbs === '') return failed('command', ['脚本直出节点没有产物路径（output），无法落盘'], '')

  let code = ''
  let source = 'project-script'
  if (projectScriptOverride != null && projectScriptOverride.trim() !== '') {
    code = projectScriptOverride
    source = 'project-script'
  } else {
    const scriptId = scriptIdOfCmd(cmd)
    if (scriptId === '') {
      return failed('command', ['脚本直出命令格式非法（需要 script:<id>）：' + cmd], outputAbs)
    }
    const loc = resolveSnippetDir({ scenario: input.scenario, cardDir: input.cardDir ?? '', configured: input.snippetDir })
    if (loc.dir === '') {
      return failed('command', ['节点库脚本目录未找到（未配置片段/脚本库目录）：' + cmd], outputAbs)
    }
    let libCode: string | null = null
    try {
      libCode = readLibraryScriptText(loc.dir, scriptId)
    } catch (e) {
      return failed('command', ['读取节点库脚本失败（' + cmd + '）：' + errText(e)], outputAbs)
    }
    if (libCode == null || libCode.trim() === '') {
      return failed('command', ['节点库脚本不存在或内容为空：' + SCRIPT_CMD_PREFIX + scriptId], outputAbs)
    }
    code = libCode
    source = SCRIPT_CMD_PREFIX + scriptId
  }

  const execRes = await executeUnitScript(code, {
    project: input.project,
    board: input.board,
    unit: input.unit,
    scenario: input.scenario,
    dataRoot: input.dataRoot,
    materials: input.materials,
    buildXlsxBuffer: input.buildXlsxBuffer,
    isAborted: () => input.isAborted?.() === true || input.signal?.aborted === true,
  })
  if (!execRes.ok) {
    const reason = execRes.error || '脚本直出执行失败'
    return failed('command', [reason], outputAbs)
  }
  if (execRes.mainOutput == null || execRes.mainOutput.length === 0) {
    return failed('command', ['脚本执行未产出主产物内容（请 return 文本/Buffer 或调用 ctx.writeOutput）'], outputAbs)
  }

  // 先校验全部附加产物目标路径，再统一原子落盘
  const writePlan: Array<{ rel: string; abs: string; buf: Buffer }> = [
    { rel: input.unit.output ?? '', abs: outputAbs, buf: execRes.mainOutput },
  ]
  for (const prod of execRes.products) {
    const abs = safeOutputAbs(input.project, prod.rel)
    if (abs === '') {
      return failed('command', ['附加产物路径越界或非法：' + prod.rel], outputAbs)
    }
    writePlan.push({ rel: prod.rel, abs, buf: prod.buf })
  }

  try {
    for (const item of writePlan) {
      writeAtomicBuffer(item.abs, item.buf)
      if (isParseableXlsxPath(item.abs)) {
        try { ensureXlsxSidecar(input.project, item.abs) } catch { /* 侧车刷新失败不阻断 */ }
      }
    }
  } catch (e) {
    return failed('command', ['脚本直出产物写入失败：' + errText(e)], outputAbs)
  }

  const bytes = statSync(outputAbs).size
  input.log?.('scripted js', {
    id: input.unit.id,
    source,
    bytes,
    products: execRes.products.length,
    elapsedMs: execRes.elapsedMs,
  })
  return {
    ok: true,
    kind: 'command',
    reasons: [],
    bytes,
    outputAbs,
    templateSource: source,
  }
}
