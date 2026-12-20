/**
 * IM 会话消息归并与「复制记录」纯 Markdown 导出模块（零 React/DOM 依赖）。
 *
 * 职责：
 *  1. 维护 IM 消息/工具/实时进度基础视图契约与 `groupImMessagesForRender` 渲染归并；
 *  2. 提供 `formatImTranscriptMarkdown`：完整保留用户附件、过程步骤明细、运行中实时执行轨迹
 *     （`liveProgress.recentTools` / `toolCounts` / `livePhase`）与异常诊断明细。
 */

export interface ImToolSummaryView {
  callId?: string
  name: string
  phase: string
  doneLabel?: string
  target?: string
  step?: number
  at?: string
  ok: boolean
  brief?: string
  argsText?: string
  resultText?: string
  resultChars?: number
  resultTruncated?: boolean
  durationMs?: number
}

export interface ReadableToolArgRow {
  label: string
  value: string
  isMultiline?: boolean
}

export interface ReadableToolArgsResult {
  rows: ReadableToolArgRow[]
  rawJson?: string
}

const TOOL_ARG_MODE_LABELS: Record<string, string> = {
  patch: '增量修订 (patch)',
  replace: '全文替换 (replace)',
  full: '全文读取 (full)',
  outline: '大纲目录 (outline)',
}

const TOOL_ARG_KEY_LABELS: Record<string, { label: string; isPath?: boolean; isMultiline?: boolean }> = {
  file_path: { label: '文件', isPath: true },
  path: { label: '文件', isPath: true },
  filePath: { label: '文件', isPath: true },
  file: { label: '文件', isPath: true },
  unit: { label: '章节' },
  unitId: { label: '章节' },
  project: { label: '项目', isPath: true },
  mode: { label: '方式' },
  pattern: { label: '匹配' },
  query: { label: '关键词' },
  sectionQuery: { label: '关键词' },
  note: { label: '备注' },
  action: { label: '操作' },
  command: { label: '命令' },
  cmd: { label: '命令' },
  url: { label: '网址' },
  name: { label: '名称' },
  old_string: { label: '原内容', isMultiline: true },
  new_string: { label: '替换为', isMultiline: true },
  content: { label: '写入内容', isMultiline: true },
}

function cleanReadableSlash(raw: string): string {
  return raw.replace(/\\/g, '/')
}

function isReadableNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v)
}

/**
 * 将工具入参 JSON 转为易读的中文键值对；
 * 简单平铺参数只返回干净 `rows` 不重复输出 `rawJson`，含复杂数组/嵌套对象时才附带 `rawJson` 供折叠查看；
 * 非 JSON 字符串安全降级为单行展示。
 */
export function formatToolArgsReadable(argsText?: string): ReadableToolArgsResult {
  const trimmed = String(argsText ?? '').trim()
  if (trimmed === '' || trimmed === '{}' || trimmed === '[]') {
    return { rows: [] }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch {
    return {
      rows: [{
        label: '参数',
        value: trimmed,
        ...(trimmed.includes('\n') ? { isMultiline: true } : {}),
      }],
    }
  }
  if (parsed == null) return { rows: [] }
  if (Array.isArray(parsed)) {
    if (parsed.length === 0) return { rows: [] }
    return {
      rows: [{ label: '参数列表', value: `共 ${parsed.length} 项` }],
      rawJson: JSON.stringify(parsed, null, 2),
    }
  }
  if (typeof parsed !== 'object') {
    return { rows: [{ label: '参数', value: String(parsed) }] }
  }

  const obj = parsed as Record<string, unknown>
  const entries = Object.entries(obj)
  if (entries.length === 0) return { rows: [] }

  const rows: ReadableToolArgRow[] = []
  let hasComplex = false
  const hasOffset = isReadableNum(obj.offset)
  const hasLimit = isReadableNum(obj.limit)
  let rangeEmitted = false

  for (const [key, val] of entries) {
    if (val === undefined) continue
    if (key === 'offset' || key === 'limit') {
      if (hasOffset && hasLimit) {
        if (!rangeEmitted) {
          rows.push({ label: '行范围', value: `第 ${obj.offset} 行起，最多 ${obj.limit} 行` })
          rangeEmitted = true
        }
        continue
      }
      if (key === 'offset' && hasOffset) {
        rows.push({ label: '起始行', value: `第 ${val} 行` })
        continue
      }
      if (key === 'limit' && hasLimit) {
        rows.push({ label: '行数上限', value: `${val} 行` })
        continue
      }
    }

    if (key === 'edits' && Array.isArray(val)) {
      hasComplex = true
      rows.push({ label: '修改项', value: `共 ${val.length} 处修订` })
      continue
    }

    const meta = TOOL_ARG_KEY_LABELS[key]
    const label = meta?.label ?? key

    if (key === 'content' && typeof val === 'string') {
      const normalized = val.replace(/\r\n?/g, '\n')
      const preview = normalized.length > 160
        ? normalized.slice(0, 160).trimEnd() + '...'
        : normalized
      rows.push({
        label,
        value: `共 ${normalized.length.toLocaleString('en-US')} 字\n${preview}`,
        isMultiline: true,
      })
      continue
    }

    if (key === 'mode' && typeof val === 'string') {
      const mapped = TOOL_ARG_MODE_LABELS[val.trim()]
      rows.push({ label, value: mapped ?? val })
      continue
    }

    if (Array.isArray(val)) {
      hasComplex = true
      const simpleScalars = val.length > 0 && val.length <= 5 && val.every((item) => typeof item === 'string' || typeof item === 'number')
      const text = simpleScalars
        ? val.map((item) => (meta?.isPath ? cleanReadableSlash(String(item)) : String(item))).join('、')
        : `共 ${val.length} 项`
      rows.push({ label, value: text })
      continue
    }

    if (val !== null && typeof val === 'object') {
      hasComplex = true
      const subKeys = Object.keys(val as Record<string, unknown>)
      rows.push({ label, value: `包含 ${subKeys.length} 项子配置` })
      continue
    }

    if (typeof val === 'boolean') {
      rows.push({ label, value: val ? '是' : '否' })
      continue
    }

    const strVal = val === null ? '空' : String(val)
    const finalVal = meta?.isPath ? cleanReadableSlash(strVal) : strVal
    const isMultiline = meta?.isMultiline === true || finalVal.includes('\n')
    rows.push({
      label,
      value: finalVal,
      ...(isMultiline ? { isMultiline: true } : {}),
    })
  }

  return {
    rows,
    ...(hasComplex ? { rawJson: JSON.stringify(parsed, null, 2) } : {}),
  }
}

export interface ImLiveProgressView {
  step?: number
  toolCalls?: number
  phaseText?: string
  lastTool?: string
  updatedAt?: number
  inputTokens?: number
  cachedTokens?: number
  cacheWriteTokens?: number
  outputTokens?: number
  contextTokens?: number
  cost?: number
  tokPerSec?: number
  turns?: number
  model?: string
  reasoningEffort?: string
  recentTools?: ImToolSummaryView[]
  toolCounts?: Record<string, number>
}

export interface ChatUiActionView {
  kind: 'open_project' | 'open_deliverable' | 'open_unit' | 'open_xlsx' | 'open_view' | 'open_manager' | 'confirm_action'
  label?: string
  project?: string
  name?: string
  unitId?: string
  fileRel?: string
  deliverableId?: string
  view?: 'project' | 'deliverables' | 'versions' | 'assemble' | 'assemble_history'
  manager?: 'scenarios' | 'nodes' | 'covers' | 'formats' | 'deliverables'
  scenario?: string
  nodeKey?: string
  coverId?: string
  templateId?: string
  confirmToken?: string
  confirmPreview?: string
  confirmSummary?: string
  confirmDetails?: string[]
  confirmStatus?: 'pending' | 'confirmed' | 'cancelled' | 'superseded' | 'expired'
  confirmResult?: string
  followUiAction?: ChatUiActionView
}

/**
 * 纯函数：按目标定位维度生成 `ChatUiActionView` 的统一去重键，
 * 供单条消息内联定位去重与跨确认回执去重共用。
 */
export function uiActionTargetKey(act: ChatUiActionView): string {
  return JSON.stringify([
    act.kind,
    act.project ?? '',
    act.unitId ?? '',
    act.fileRel ?? '',
    act.deliverableId ?? '',
    act.view ?? '',
    act.manager ?? '',
    act.scenario ?? '',
    act.nodeKey ?? '',
    act.coverId ?? '',
    act.templateId ?? '',
  ])
}

/**
 * 纯函数：精准识别前端 `buildConfirmReceiptMessage` 自动生成的确认回执用户消息：
 *  - `已确认执行上述操作。`
 *  - `已确认执行：<摘要>`
 *  - `已确认执行以上 N 项操作[（展示前 M 项）]：\n- ...`
 */
export function isConfirmReceiptUserText(text: string): boolean {
  const trimmed = String(text ?? '').trim()
  if (trimmed === '') return false
  if (trimmed === '已确认执行上述操作。') return true
  if (/^已确认执行[：:]\s*\S/.test(trimmed)) return true
  if (/^已确认执行以上\s*\d+\s*项操作(?:（展示前\s*\d+\s*项）)?[：:]/.test(trimmed)) return true
  return false
}

/**
 * 纯函数：解析单条审批项确认落盘后的行内定位/查看动作。
 * 仅当有效状态为 `confirmed` 时返回非 `confirm_action` 的后续动作（优先 `localState.uiAction`，回退持久化的 `act.followUiAction`）。
 */
export function resolveConfirmFollowUiAction(
  act: Pick<ChatUiActionView, 'kind' | 'confirmStatus' | 'followUiAction'>,
  localState?: { status?: string; uiAction?: ChatUiActionView } | null,
): ChatUiActionView | null {
  const status = localState?.status ?? act.confirmStatus ?? 'pending'
  if (status !== 'confirmed') return null
  const cand = localState?.uiAction ?? act.followUiAction
  if (cand == null || cand.kind === 'confirm_action') return null
  return cand
}

/** 纯函数：为审批行内定位按钮生成紧凑高辨识文案（完整标签仍保留在按钮 title 中） */
export function compactFollowActionLabel(act: ChatUiActionView): string {
  if (act.kind === 'open_unit') return '查看修改 →'
  if (act.kind === 'open_xlsx') return '打开表格 →'
  if (act.kind === 'open_deliverable') return '打开材料 →'
  if (act.kind === 'open_project') return '进入项目 →'
  if (act.kind === 'open_view') {
    const viewMap: Record<string, string> = {
      assemble: '合稿预览 →',
      assemble_history: '历史成稿 →',
      versions: '版本历史 →',
      deliverables: '配套材料 →',
      project: '进入项目 →',
    }
    return viewMap[act.view ?? ''] ?? '打开视图 →'
  }
  if (act.kind === 'open_manager') {
    const mgrMap: Record<string, string> = {
      nodes: '节点库查看 →',
      scenarios: '场景管理 →',
      covers: '封面管理 →',
      formats: '格式管理 →',
      deliverables: '材料库 →',
    }
    return mgrMap[act.manager ?? ''] ?? '打开管理 →'
  }
  const raw = typeof act.label === 'string' ? act.label.trim() : ''
  if (raw !== '' && raw.length <= 12) return raw
  return '打开视图 →'
}

export interface ImAttachmentView {
  name: string
  bytes?: number
  ref?: string
  exists?: boolean
}

export interface ImMessageView {
  id: string
  role: 'user' | 'assistant' | 'system'
  text: string
  thinking?: string
  at: string
  attachments?: ImAttachmentView[]
  tools?: ImToolSummaryView[]
  uiActions?: ChatUiActionView[]
  model?: string
  isNote?: boolean
}

export interface ImProcessStepView {
  id: string
  text: string
  thinking?: string
  tools: ImToolSummaryView[]
}

export interface ImProcessGroupView {
  key: string
  stepCount: number
  /** 工具调用总次数（当单步并行发起多个工具调用时会大于 stepCount） */
  toolCallCount?: number
  summaryText: string
  hasError: boolean
  steps: ImProcessStepView[]
}

export type ImRenderBlock =
  | { kind: 'user'; msg: ImMessageView }
  | { kind: 'assistant'; msg: ImMessageView; process?: ImProcessGroupView }
  | { kind: 'process_only'; process: ImProcessGroupView; uiActions?: ChatUiActionView[] }

/**
 * 纯函数：若当前渲染块紧跟在系统自动发出的确认回执（`isConfirmReceiptUserText`）之后，
 * 向前收集紧邻上一轮助手回复中所有已确认 `confirm_action` 的 `followUiAction` 目标去重键，
 * 供渲染层自动屏蔽与 `✓ 已确认执行` 同行按钮完全重复的独立跳转按钮。
 */
export function collectPrecedingReceiptFollowKeys(
  blocks: readonly ImRenderBlock[],
  blockIdx: number,
  confirmLocalMap?: Readonly<Record<string, { status?: string; uiAction?: ChatUiActionView } | undefined>>,
): Set<string> {
  const keys = new Set<string>()
  if (!Array.isArray(blocks) || blockIdx <= 0 || blockIdx >= blocks.length) return keys
  if (blocks[blockIdx].kind === 'user') return keys

  let uIdx = blockIdx - 1
  while (uIdx >= 0 && blocks[uIdx].kind !== 'user') {
    uIdx -= 1
  }
  if (uIdx < 0) return keys
  const userBlock = blocks[uIdx]
  if (userBlock.kind !== 'user' || !isConfirmReceiptUserText(userBlock.msg.text)) {
    return keys
  }

  for (let i = uIdx - 1; i >= 0; i -= 1) {
    const prev = blocks[i]
    if (prev.kind === 'user') break
    const acts = prev.kind === 'assistant' ? prev.msg.uiActions : prev.uiActions
    if (!Array.isArray(acts) || acts.length === 0) continue
    for (const act of acts) {
      if (act.kind !== 'confirm_action') continue
      const tok = typeof act.confirmToken === 'string' ? act.confirmToken.trim() : ''
      const localState = tok !== '' && confirmLocalMap != null ? confirmLocalMap[tok] : undefined
      const followAct = resolveConfirmFollowUiAction(act, localState)
      if (followAct != null) {
        keys.add(uiActionTargetKey(followAct))
      }
    }
  }
  return keys
}

/** 剥离 `_im/`、`<unitId>/`、`素材库/` 等相对前缀，仅保留展示用纯文件名 */
export function displayAttachFileName(raw: string): string {
  const s = String(raw ?? '').trim().replace(/\\/g, '/')
  if (s === '') return ''
  const parts = s.split('/').filter((p) => p !== '')
  return parts.length > 0 ? parts[parts.length - 1] : s
}

/** 将字节数格式化为人类可读体积（如 `248 KB`、`1.8 MB`） */
export function fmtAttachBytes(bytes?: number | null): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes <= 0) return ''
  if (bytes < 1024) return `${Math.round(bytes)} B`
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1).replace(/\.0$/, '')} MB`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1).replace(/\.0$/, '')} GB`
}

/** 将单条工具调用转为已完成态中文短语（去掉历史消息中不合时宜的「正在」前缀） */
export function doneLabelOfImTool(tool: ImToolSummaryView): string {
  if (typeof tool.doneLabel === 'string' && tool.doneLabel.trim() !== '') {
    return tool.doneLabel.trim()
  }
  const p = String(tool.phase ?? '').trim()
  if (p.startsWith('正在')) return p.slice(2)
  return p || String(tool.name ?? '').trim() || '调用工具'
}

/**
 * Prompt 193 / Prompt 209 / Prompt 239：将同一轮相邻连续 `role === 'assistant'` 消息中的中间工具步与过渡短句
 * 归并收拢为一条轻量可折叠的「执行过程」条，仅保留该轮最终回复正文承载底部操作栏。
 * 已完成轮次若末条附带前置 tools，将 `last.tools` 纳入上方执行过程，正文完整渲染在下方；
 * 运行中最后一轮若末条仍带 tools（尚未产出终答），留在 processSteps 中避免过渡句倒置。
 */
export function groupImMessagesForRender(messages: readonly ImMessageView[], isRunning = false): ImRenderBlock[] {
  const out: ImRenderBlock[] = []
  const hasTools = (m: ImMessageView): boolean => Array.isArray(m.tools) && m.tools.length > 0

  let i = 0
  while (i < messages.length) {
    const cur = messages[i]
    if (cur.role !== 'assistant') {
      out.push({ kind: 'user', msg: cur })
      i += 1
      continue
    }

    let end = i + 1
    while (end < messages.length && messages[end].role === 'assistant') end += 1
    const run = messages.slice(i, end)
    i = end

    if (!run.some(hasTools)) {
      for (const m of run) out.push({ kind: 'assistant', msg: m })
      continue
    }

    const isLastRun = i === messages.length
    const last = run[run.length - 1]
    const lastHasTools = hasTools(last)
    const isLiveStreamingLast = last.id === 'im-streaming-live'
      && (last.text.trim() !== '' || (typeof last.thinking === 'string' && last.thinking.trim() !== ''))
    const hasFinalReply = (last.text.trim() !== '' && !(isRunning && isLastRun && lastHasTools)) || isLiveStreamingLast
    const hasToolsFrom: boolean[] = new Array(run.length).fill(false)
    for (let j = run.length - 1; j >= 0; j -= 1) {
      hasToolsFrom[j] = hasTools(run[j]) || (j + 1 < run.length && hasToolsFrom[j + 1])
    }

    const processSteps: ImProcessStepView[] = []
    const extraReplies: ImMessageView[] = []

    if (hasFinalReply) {
      for (let j = 0; j < run.length - 1; j += 1) {
        const m = run[j]
        if (hasTools(m) || (j + 1 < run.length && hasToolsFrom[j + 1])) {
          const stepThinking = typeof m.thinking === 'string' && m.thinking.trim() !== '' ? m.thinking.trim() : undefined
          processSteps.push({
            id: m.id,
            text: m.text.trim(),
            ...(stepThinking !== undefined ? { thinking: stepThinking } : {}),
            tools: hasTools(m) ? [...m.tools!] : [],
          })
        } else {
          extraReplies.push(m)
        }
      }
      if (lastHasTools) {
        processSteps.push({
          id: last.id + ':tools',
          text: '',
          tools: [...last.tools!],
        })
      }
    } else {
      for (const m of run) {
        const stepThinking = typeof m.thinking === 'string' && m.thinking.trim() !== '' ? m.thinking.trim() : undefined
        processSteps.push({
          id: m.id,
          text: m.text.trim(),
          ...(stepThinking !== undefined ? { thinking: stepThinking } : {}),
          tools: hasTools(m) ? [...m.tools!] : [],
        })
      }
    }

    const allTools = processSteps.flatMap((s) => s.tools)
    const distinctSteps = new Set<number>()
    let toolsWithoutStep = 0
    for (const t of allTools) {
      if (typeof t.step === 'number' && Number.isFinite(t.step) && t.step > 0) {
        distinctSteps.add(Math.floor(t.step))
      } else {
        toolsWithoutStep += 1
      }
    }
    const toolCallCount = allTools.length
    const stepCount = allTools.length > 0
      ? (distinctSteps.size > 0 ? distinctSteps.size + toolsWithoutStep : allTools.length)
      : processSteps.length
    const uniqueLabels = [...new Set(allTools.map((t) => doneLabelOfImTool(t)))]
    const labelPreview = uniqueLabels.length > 0
      ? uniqueLabels.slice(0, 5).join('、') + (uniqueLabels.length > 5 ? ' 等' : '')
      : ''
    const hasParallelCalls = toolCallCount > stepCount
    const summaryBase = hasParallelCalls
      ? `执行过程 · 共 ${stepCount} 步（${toolCallCount} 次工具调用）`
      : `执行过程 · 共 ${stepCount} 步`
    const process: ImProcessGroupView | undefined = processSteps.length > 0
      ? {
        key: 'proc:' + run[0].id,
        stepCount,
        toolCallCount,
        summaryText: labelPreview !== ''
          ? (hasParallelCalls ? `${summaryBase}：${labelPreview}` : `${summaryBase}（${labelPreview}）`)
          : summaryBase,
        hasError: allTools.some((t) => t.ok === false),
        steps: processSteps,
      }
      : undefined

    const runActions: ChatUiActionView[] = []
    const actSeen = new Set<string>()
    for (const m of run) {
      if (!Array.isArray(m.uiActions)) continue
      for (const a of m.uiActions) {
        const k = JSON.stringify([
          a.kind,
          a.project ?? '',
          a.unitId ?? '',
          a.deliverableId ?? '',
          a.view ?? '',
          a.manager ?? '',
          a.scenario ?? '',
          a.nodeKey ?? '',
          a.coverId ?? '',
          a.templateId ?? '',
          a.confirmToken ?? '',
        ])
        if (actSeen.has(k)) continue
        actSeen.add(k)
        runActions.push(a)
      }
    }

    if (hasFinalReply) {
      const mergedLast = runActions.length > 0 ? { ...last, uiActions: runActions } : last
      if (extraReplies.length > 0) {
        if (process != null) out.push({ kind: 'process_only', process })
        for (const em of extraReplies) out.push({ kind: 'assistant', msg: em })
        out.push({ kind: 'assistant', msg: mergedLast })
      } else {
        out.push({ kind: 'assistant', msg: mergedLast, ...(process != null ? { process } : {}) })
      }
    } else if (process != null) {
      out.push({ kind: 'process_only', process, ...(runActions.length > 0 ? { uiActions: runActions } : {}) })
    }
  }

  return out
}

export const groupImMessages = groupImMessagesForRender

export interface ImTranscriptDiagnosisInput {
  code?: string
  summary?: string
  detail?: string
  oneLine?: string
  markdown?: string
  label?: string
}

export interface ImTranscriptInput {
  title?: string
  kind?: 'idea' | 'unit' | 'review' | string
  status?: string
  model?: string | null
  reasoningEffort?: string | null
  messages: readonly ImMessageView[]
  metrics?: {
    turns?: number
    steps?: number
    totalTokens?: number
    model?: string
    reasoningEffort?: string
  } | null
  livePhase?: string
  liveProgress?: ImLiveProgressView | null
  diagnosis?: ImTranscriptDiagnosisInput | null
  streamError?: string | null
  isRunning?: boolean
  /** 是否在导出记录中展开输出思考过程与工具入参/返回明细（默认 true） */
  includeProcessDetails?: boolean
}

function fmtTranscriptLocalTime(iso?: string): string {
  const raw = String(iso ?? '').trim()
  if (raw === '') return ''
  const d = new Date(raw)
  if (Number.isNaN(d.getTime())) return ''
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${p(d.getHours())}:${p(d.getMinutes())}`
}

function fmtCompactTokens(n: number): string {
  if (n < 1000) return String(Math.round(n))
  if (n < 1_000_000) return `${(n / 1000).toFixed(1).replace(/\.0$/, '')}k`
  return `${(n / 1_000_000).toFixed(2).replace(/\.?0+$/, '')}M`
}

function collectToolCountEntries(
  toolCounts: Readonly<Record<string, number>> | undefined,
  tools: readonly ImToolSummaryView[],
): Array<[string, number]> {
  const map = new Map<string, number>()
  if (toolCounts != null && typeof toolCounts === 'object') {
    for (const [rawName, rawVal] of Object.entries(toolCounts)) {
      const name = rawName.trim()
      if (name !== '' && typeof rawVal === 'number' && Number.isFinite(rawVal) && rawVal > 0) {
        map.set(name, Math.floor(rawVal))
      }
    }
  }
  if (map.size === 0 && tools.length > 0) {
    for (const t of tools) {
      const name = String(t?.name ?? '').trim() || doneLabelOfImTool(t)
      map.set(name, (map.get(name) ?? 0) + 1)
    }
  }
  return [...map.entries()]
    .sort((a, b) => (b[1] !== a[1] ? b[1] - a[1] : a[0].localeCompare(b[0])))
    .slice(0, 8)
}

const TRANSCRIPT_DETAIL_TRUNCATE_SUFFIX = '…（已截断）'
const TRANSCRIPT_MAX_TOOL_DETAIL_CHARS = 2000

function formatToolDurationTag(durationMs?: number): string {
  if (typeof durationMs !== 'number' || !Number.isFinite(durationMs) || durationMs < 0) return ''
  const ms = Math.round(durationMs)
  if (ms < 1000) return ` (${ms}ms)`
  return ` (${(ms / 1000).toFixed(ms < 10000 ? 1 : 0).replace(/\.0$/, '')}s)`
}

function sanitizeMarkdownQuoteBody(rawText: string, maxChars: number): string {
  let s = String(rawText ?? '').replace(/\r\n?/g, '\n').trim()
  if (s === '') return ''
  // 防止内容中的三反引号破坏外部 Markdown 块结构
  s = s.replace(/```/g, '`\u200b``')
  if (s.length > maxChars) {
    s = maxChars > TRANSCRIPT_DETAIL_TRUNCATE_SUFFIX.length
      ? s.slice(0, maxChars - TRANSCRIPT_DETAIL_TRUNCATE_SUFFIX.length) + TRANSCRIPT_DETAIL_TRUNCATE_SUFFIX
      : s.slice(0, maxChars)
  }
  return s
}

function formatThinkingQuoteLines(thinking: string): string[] {
  const clean = sanitizeMarkdownQuoteBody(thinking, 8000)
  if (clean === '') return []
  const rawLines = clean.split('\n')
  if (rawLines.length === 1) {
    return [`> 思考过程：${rawLines[0]}`]
  }
  return ['> 思考过程：', ...rawLines.map((l) => (l === '' ? '>' : `> ${l}`))]
}

function appendQuotedToolDetail(lines: string[], label: string, rawText: string, maxChars: number): void {
  const clean = sanitizeMarkdownQuoteBody(rawText, maxChars)
  if (clean === '') return
  const bodyLines = clean.split('\n')
  if (bodyLines.length === 1 && bodyLines[0].length <= 120) {
    lines.push(`>   ${label}：${bodyLines[0]}`)
    return
  }
  lines.push(`>   ${label}：`)
  for (const line of bodyLines) {
    lines.push(line === '' ? '>' : `>     ${line}`)
  }
}

function formatToolStepDetailLine(t: ImToolSummaryView, fallbackStep: number): string {
  const stepTag = typeof t.step === 'number' && Number.isFinite(t.step) && t.step > 0
    ? `#${Math.floor(t.step)}`
    : `#${fallbackStep}`
  const name = String(t.name ?? '').trim() || doneLabelOfImTool(t)
  const target = String(t.target ?? '').trim()
  const call = target !== '' ? `${name}(${target})` : name
  const mark = t.ok === false ? '✗' : '✓'
  const dur = formatToolDurationTag(t.durationMs)
  const brief = String(t.brief ?? '').trim()
  return `${stepTag} ${call} ${mark}${dur}${brief !== '' ? ` ${brief}` : ''}`
}

function formatProcessQuoteLines(process: ImProcessGroupView, includeDetails: boolean): string[] {
  const allTools = process.steps.flatMap((s) => s.tools)
  const uniqueLabels = [...new Set(allTools.map((t) => doneLabelOfImTool(t)))]
  const toolCallCount = typeof process.toolCallCount === 'number' && Number.isFinite(process.toolCallCount) && process.toolCallCount > 0
    ? Math.floor(process.toolCallCount)
    : allTools.length
  const stepHeading = toolCallCount > process.stepCount
    ? `执行过程 · 共 ${process.stepCount} 步（${toolCallCount} 次工具调用）`
    : `执行过程 · 共 ${process.stepCount} 步`
  const lines: string[] = [
    uniqueLabels.length > 0
      ? `> ${stepHeading}：${uniqueLabels.join('、')}`
      : `> ${stepHeading}`,
  ]
  for (const t of allTools) {
    if (t.ok === false) {
      const brief = String(t.brief ?? '').trim()
      lines.push(`> 失败步骤：✗ ${doneLabelOfImTool(t)}${brief !== '' ? `（${brief}）` : ''}`)
    }
  }
  const hasTarget = allTools.some((t) => typeof t.target === 'string' && t.target.trim() !== '')
  const hasToolDetails = includeDetails && allTools.some(
    (t) => (typeof t.argsText === 'string' && t.argsText.trim() !== '')
      || (typeof t.resultText === 'string' && t.resultText.trim() !== ''),
  )
  const hasThinking = includeDetails && process.steps.some(
    (s) => typeof s.thinking === 'string' && s.thinking.trim() !== '',
  )
  if (allTools.length > 0 && (hasTarget || hasToolDetails || process.stepCount >= 4 || toolCallCount >= 4)) {
    const countEntries = collectToolCountEntries(undefined, allTools)
    if (countEntries.some(([, n]) => n >= 2)) {
      lines.push(`> 工具频次：${countEntries.map(([k, v]) => `${k} ×${v}`).join('、')}`)
    }
    lines.push('> 最近步骤明细：')
    let toolIdx = 0
    for (const step of process.steps) {
      if (includeDetails && typeof step.thinking === 'string' && step.thinking.trim() !== '') {
        lines.push(...formatThinkingQuoteLines(step.thinking))
      }
      for (const t of step.tools) {
        toolIdx += 1
        lines.push(`> ${formatToolStepDetailLine(t, toolIdx)}`)
        if (includeDetails) {
          if (typeof t.argsText === 'string' && t.argsText.trim() !== '') {
            appendQuotedToolDetail(lines, '入参', t.argsText, TRANSCRIPT_MAX_TOOL_DETAIL_CHARS)
          }
          if (typeof t.resultText === 'string' && t.resultText.trim() !== '') {
            appendQuotedToolDetail(lines, '返回', t.resultText, TRANSCRIPT_MAX_TOOL_DETAIL_CHARS)
          }
        }
      }
    }
  } else if (hasThinking) {
    for (const step of process.steps) {
      if (typeof step.thinking === 'string' && step.thinking.trim() !== '') {
        lines.push(...formatThinkingQuoteLines(step.thinking))
      }
    }
  }
  return lines
}

/**
 * Prompt 246 / Prompt 297：将当前 IM 会话导出为干净、零 UI 杂音的完整 Markdown 记录，
 * 复用 `groupImMessagesForRender` 保证与界面展示结构一致，并完整保留附件、
 * 实时执行轨迹、工具频次与步骤明细、失败工具原因及异常诊断。
 */
export function formatImTranscriptMarkdown(input: ImTranscriptInput): string {
  const msgs = Array.isArray(input.messages) ? input.messages : []
  const errText = String(input.streamError ?? '').trim()
  const diagCode = String(input.diagnosis?.code ?? '').trim()
  const diagSummary = String(input.diagnosis?.summary ?? input.diagnosis?.oneLine ?? '').trim()
  const diagDetail = String(input.diagnosis?.detail ?? '').trim()
  const hasDiag = diagCode !== '' || diagSummary !== '' || diagDetail !== ''

  const lp = input.liveProgress ?? null
  const liveRecentTools = Array.isArray(lp?.recentTools) ? lp.recentTools : []
  const liveCountEntries = collectToolCountEntries(lp?.toolCounts, liveRecentTools)
  const liveLastTool = String(lp?.lastTool ?? '').trim()
  const rawLivePhase = String(input.livePhase ?? '').trim()
  const lpPhaseText = String(lp?.phaseText ?? '').trim()
  const lpStep = typeof lp?.step === 'number' && Number.isFinite(lp.step) && lp.step > 0 ? Math.floor(lp.step) : 0
  const lpToolCalls = typeof lp?.toolCalls === 'number' && Number.isFinite(lp.toolCalls) && lp.toolCalls > 0 ? Math.floor(lp.toolCalls) : 0
  const liveDisplayStep = Math.max(lpStep, lpToolCalls)
  const livePhaseStr = rawLivePhase !== ''
    ? rawLivePhase
    : (lpPhaseText !== '' ? (liveDisplayStep > 0 ? `第 ${liveDisplayStep} 步 · ${lpPhaseText}` : lpPhaseText) : '')
  const hasLiveTrace = liveRecentTools.length > 0 || liveCountEntries.length > 0 || liveLastTool !== '' || livePhaseStr !== ''

  if (msgs.length === 0 && errText === '' && !hasDiag && !hasLiveTrace) return ''

  const includeDetails = input.includeProcessDetails !== false
  const blocks = groupImMessagesForRender(msgs, input.isRunning === true)
  const title = String(input.title ?? '').trim() || '未命名会话'

  const metaParts: string[] = []
  const modelName = String(input.model ?? input.metrics?.model ?? lp?.model ?? '').trim()
  const effortName = String(input.reasoningEffort ?? input.metrics?.reasoningEffort ?? lp?.reasoningEffort ?? '').trim()
  if (modelName !== '') {
    metaParts.push(`模型：${modelName}${effortName !== '' ? `（${effortName}）` : ''}`)
  }
  const turns = typeof input.metrics?.turns === 'number' && input.metrics.turns > 0
    ? input.metrics.turns
    : (typeof lp?.turns === 'number' && lp.turns > 0 ? lp.turns : 0)
  const metricsSteps = typeof input.metrics?.steps === 'number' && input.metrics.steps > 0 ? input.metrics.steps : 0
  const steps = Math.max(metricsSteps, liveDisplayStep)
  if (turns > 0 || steps > 0) {
    metaParts.push(`轮数/步数：${turns} 轮 / ${steps} 步`)
  }
  const totalTokens = typeof input.metrics?.totalTokens === 'number' && Number.isFinite(input.metrics.totalTokens) && input.metrics.totalTokens > 0
    ? Math.round(input.metrics.totalTokens)
    : 0
  if (totalTokens > 0) {
    metaParts.push(`Token：${fmtCompactTokens(totalTokens)}`)
  }
  const msgCount = blocks.length > 0 ? blocks.length : msgs.length
  if (msgCount > 0) {
    metaParts.push(`消息数：${msgCount} 条`)
  }

  const sections: string[] = []
  const headerLines = [`# 会话记录：${title}`]
  if (metaParts.length > 0) headerLines.push(metaParts.join(' · '))
  sections.push(headerLines.join('\n'))

  for (let blockIdx = 0; blockIdx < blocks.length; blockIdx += 1) {
    const block = blocks[blockIdx]
    if (block.kind === 'user') {
      const tm = fmtTranscriptLocalTime(block.msg.at)
      const part: string[] = [`## 用户${tm !== '' ? `（${tm}）` : ''}`]
      if (Array.isArray(block.msg.attachments) && block.msg.attachments.length > 0) {
        const attItems = block.msg.attachments
          .map((att) => {
            const name = displayAttachFileName(att.name) || String(att.name ?? '').trim()
            if (name === '') return ''
            const sz = fmtAttachBytes(att.bytes)
            return sz !== '' ? `${name}（${sz}）` : name
          })
          .filter((x) => x !== '')
        if (attItems.length > 0) part.push(`> 附件：${attItems.join('、')}`)
      }
      const body = String(block.msg.text ?? '').trim()
      if (body !== '') part.push(body)
      sections.push(part.join('\n\n'))
      continue
    }

    if (block.kind === 'assistant') {
      const tm = fmtTranscriptLocalTime(block.msg.at)
      const part: string[] = [`## 助手${tm !== '' ? `（${tm}）` : ''}`]
      if (block.process != null) {
        part.push(formatProcessQuoteLines(block.process, includeDetails).join('\n'))
      }
      if (includeDetails && typeof block.msg.thinking === 'string' && block.msg.thinking.trim() !== '') {
        part.push(formatThinkingQuoteLines(block.msg.thinking).join('\n'))
      }
      const body = String(block.msg.text ?? '').trim()
      if (body !== '') part.push(body)
      sections.push(part.join('\n\n'))
      continue
    }

    // process_only（进行中或无终答的纯过程块；仅运行中末尾块标「进行中」，已完工写手会话标「执行过程」）
    const isActiveTailProcess = input.isRunning === true && blockIdx === blocks.length - 1
    const part: string[] = [isActiveTailProcess ? '## 助手（进行中）' : '## 助手（执行过程）']
    part.push(formatProcessQuoteLines(block.process, includeDetails).join('\n'))
    const stepTexts = block.process.steps
      .map((s) => String(s.text ?? '').trim())
      .filter((t) => t !== '')
    if (stepTexts.length > 0) {
      part.push(stepTexts.join('\n\n'))
    }
    sections.push(part.join('\n\n'))
  }

  // 运行中或最新一轮尚无助手正文/过程块落盘时，补充实时内存执行轨迹，避免复制记录仅剩首条用户消息
  const lastBlock = blocks[blocks.length - 1]
  const hasAssistantTail = lastBlock != null && (lastBlock.kind === 'assistant' || lastBlock.kind === 'process_only')
  if (!hasAssistantTail && hasLiveTrace) {
    const part: string[] = ['## 助手（实时执行轨迹）']
    const traceLines: string[] = []
    if (livePhaseStr !== '') traceLines.push(`> 当前阶段：${livePhaseStr}`)
    if (liveLastTool !== '' && liveRecentTools.length === 0) traceLines.push(`> 最近工具：${liveLastTool}`)
    if (liveCountEntries.length > 0) {
      traceLines.push(`> 工具频次：${liveCountEntries.map(([k, v]) => `${k} ×${v}`).join('、')}`)
    }
    if (liveRecentTools.length > 0) {
      const offset = Math.max(liveRecentTools.length, liveDisplayStep) - liveRecentTools.length
      traceLines.push(`> 最近步骤明细（共 ${liveRecentTools.length} 条）：`)
      for (let i = 0; i < liveRecentTools.length; i += 1) {
        const t = liveRecentTools[i]
        traceLines.push(`> ${formatToolStepDetailLine(t, offset + i + 1)}`)
        if (includeDetails) {
          if (typeof t.argsText === 'string' && t.argsText.trim() !== '') {
            appendQuotedToolDetail(traceLines, '入参', t.argsText, TRANSCRIPT_MAX_TOOL_DETAIL_CHARS)
          }
          if (typeof t.resultText === 'string' && t.resultText.trim() !== '') {
            appendQuotedToolDetail(traceLines, '返回', t.resultText, TRANSCRIPT_MAX_TOOL_DETAIL_CHARS)
          }
        }
      }
    }
    if (traceLines.length > 0) part.push(traceLines.join('\n'))
    sections.push(part.join('\n\n'))
  }

  if (hasDiag || errText !== '') {
    const diagLines: string[] = ['## 异常诊断']
    if (diagCode !== '') diagLines.push(`- 异常代码：${diagCode}`)
    if (diagSummary !== '') diagLines.push(`- 摘要：${diagSummary}`)
    if (diagDetail !== '' && diagDetail !== diagSummary) {
      if (diagDetail.includes('\n')) {
        diagLines.push('- 详情：')
        for (const line of diagDetail.split(/\r?\n/)) {
          diagLines.push(`  ${line}`)
        }
      } else {
        diagLines.push(`- 详情：${diagDetail}`)
      }
    }
    if (errText !== '') diagLines.push(`- 错误：${errText}`)
    sections.push(diagLines.join('\n'))
  }

  return sections.join('\n\n').trim()
}
