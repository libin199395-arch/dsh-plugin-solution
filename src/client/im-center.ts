/**
 * Prompt 175：极简克制「双栏消息浮窗」（桌面/平板居中双栏、手机自动单栏，零外层冗余顶栏）。
 *
 * 对接 Prompt 174 后端能力：
 *  - GET  /im/threads?project=<dir>
 *  - GET  /im/messages?project=<dir>&threadId=<id>
 *  - POST /im/thread/create | /im/thread/delete
 *  - POST /im/send | /im/alert/clear
 *  - GET  /im/events?project=<dir>（SSE 实时推送，断连自动降级 2.5s 轻轮询）
 */
import { createElement as h, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { API, apiGet, apiPost } from './http.js'
import {
  hasDshmFileLocationBridge,
  hasDshmFilePreviewBridge,
  invokeDshmFileLocation,
  invokeDshmFilePreview,
} from './dshm-file.js'
import { ArtPreview } from './mdview.js'
import { ModelEffortPicker, useAvailableModels } from './node-config-editors.js'
import { stampName } from './unit-content.js'
import type { Node } from './ui-shared.js'

export interface ImAlertView {
  category: 'sandbox' | 'scope_config' | 'model_network'
  severity?: 'critical' | 'warning' | 'info'
  label?: string
  code: string
  summary: string
  detail?: string
  at: string
  shouldAbort?: boolean
}

export interface ImThreadView {
  id: string
  kind: 'idea' | 'unit'
  scope?: string
  title: string
  pinned: boolean
  unitId: string | null
  sessionId: string
  status: 'idle' | 'pending' | 'doing' | 'review' | 'done' | 'blocked'
  livePhase: string
  alert: ImAlertView | null
  attachmentsCount: number
  notesCount: number
  lastPreview: string
  updatedAt: string
  model: string | null
  llmProvider: string | null
  reasoningEffort: string | null
}

export interface ImToolSummaryView {
  name: string
  phase: string
  doneLabel?: string
  ok: boolean
  brief?: string
}

export interface ChatUiActionView {
  kind: 'open_project' | 'open_deliverable' | 'open_unit' | 'open_view' | 'open_manager' | 'confirm_action'
  label?: string
  project?: string
  name?: string
  unitId?: string
  deliverableId?: string
  view?: 'project' | 'deliverables' | 'versions' | 'assemble'
  manager?: 'scenarios' | 'nodes' | 'covers' | 'formats' | 'deliverables'
  scenario?: string
  nodeKey?: string
  coverId?: string
  templateId?: string
  confirmToken?: string
  confirmPreview?: string
  confirmSummary?: string
  confirmDetails?: string[]
  confirmStatus?: 'pending' | 'confirmed' | 'cancelled' | 'expired'
  confirmResult?: string
}

export interface ConfirmLocalEntry {
  status: 'confirmed' | 'cancelled' | 'expired'
  message?: string
  uiAction?: ChatUiActionView
}

export interface MessageUiActionsSummary {
  pendingConfirmTokens: string[]
  expiredIndices: Set<number>
  expiredCount: number
  shortcutCount: number
  shouldShowBatchBar: boolean
  shouldCollapseExpired: boolean
  shouldCollapseShortcuts: boolean
}

/**
 * 纯函数：对单条助手消息挂载的 `uiActions` 分类，供消息级批量确认栏与过期/超量按钮折叠共用：
 *  - 当存在 >= 2 个未过期的 pending 确认动作时显示「全部确认执行（N项）」与「全部取消」；
 *  - 当按钮总数 > 6 且含过期按钮，或存在 >= 2 个过期按钮时，默认将过期按钮折叠为单行汇总条；
 *  - 当非确认类的快捷跳转/查看按钮 > 5 个时，默认折叠为单行列表，避免平铺刷屏。
 */
export function classifyMessageUiActions(
  acts: readonly ChatUiActionView[] | undefined,
  confirmLocalMap: Readonly<Record<string, ConfirmLocalEntry | undefined>> = {},
): MessageUiActionsSummary {
  const pendingConfirmTokens: string[] = []
  const seenPending = new Set<string>()
  const expiredIndices = new Set<number>()
  let shortcutCount = 0
  const list = Array.isArray(acts) ? acts : []
  for (let i = 0; i < list.length; i += 1) {
    const act = list[i]
    if (act.kind !== 'confirm_action') {
      shortcutCount += 1
      continue
    }
    const tok = typeof act.confirmToken === 'string' ? act.confirmToken.trim() : ''
    if (tok === '') continue
    const status = confirmLocalMap[tok]?.status ?? act.confirmStatus ?? 'pending'
    if (status === 'pending') {
      if (!seenPending.has(tok)) {
        seenPending.add(tok)
        pendingConfirmTokens.push(tok)
      }
    } else if (status === 'expired') {
      expiredIndices.add(i)
    }
  }
  const expiredCount = expiredIndices.size
  return {
    pendingConfirmTokens,
    expiredIndices,
    expiredCount,
    shortcutCount,
    shouldShowBatchBar: pendingConfirmTokens.length >= 2,
    shouldCollapseExpired: expiredCount >= 2 || (list.length > 6 && expiredCount >= 1),
    shouldCollapseShortcuts: shortcutCount > 5,
  }
}

export type SerialConfirmItemOutcome = 'confirmed' | 'cancelled' | 'expired' | 'error'

export interface SerialConfirmBatchResult {
  total: number
  confirmed: number
  cancelled: number
  expired: number
  failed: number
  results: Array<{ token: string; outcome: SerialConfirmItemOutcome }>
}

/**
 * 纯函数：按顺序串行执行多个待确认动作（避免并发写冲突）；
 * 任一项失败或已过期时记录并继续处理剩余项，不阻断查看其余项结果。
 */
export async function runSerialConfirmBatch(
  tokens: readonly string[],
  decision: 'confirm' | 'cancel',
  executeOne: (token: string, decision: 'confirm' | 'cancel') => Promise<SerialConfirmItemOutcome>,
  onProgress?: (done: number, total: number, token: string, outcome: SerialConfirmItemOutcome) => void,
): Promise<SerialConfirmBatchResult> {
  const uniqueTokens: string[] = []
  const seen = new Set<string>()
  for (const raw of tokens) {
    const t = String(raw ?? '').trim()
    if (t === '' || seen.has(t)) continue
    seen.add(t)
    uniqueTokens.push(t)
  }
  const total = uniqueTokens.length
  let confirmed = 0
  let cancelled = 0
  let expired = 0
  let failed = 0
  const results: Array<{ token: string; outcome: SerialConfirmItemOutcome }> = []
  for (let i = 0; i < uniqueTokens.length; i += 1) {
    const token = uniqueTokens[i]
    let outcome: SerialConfirmItemOutcome
    try {
      outcome = await executeOne(token, decision)
    } catch {
      outcome = 'error'
    }
    if (outcome === 'confirmed') confirmed += 1
    else if (outcome === 'cancelled') cancelled += 1
    else if (outcome === 'expired') expired += 1
    else failed += 1
    results.push({ token, outcome })
    onProgress?.(i + 1, total, token, outcome)
  }
  return { total, confirmed, cancelled, expired, failed, results }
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
  tools: ImToolSummaryView[]
}

export interface ImProcessGroupView {
  key: string
  stepCount: number
  summaryText: string
  hasError: boolean
  steps: ImProcessStepView[]
}

export type ImRenderBlock =
  | { kind: 'user'; msg: ImMessageView }
  | { kind: 'assistant'; msg: ImMessageView; process?: ImProcessGroupView }
  | { kind: 'process_only'; process: ImProcessGroupView; uiActions?: ChatUiActionView[] }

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
    const hasFinalReply = last.text.trim() !== '' && !(isRunning && isLastRun && lastHasTools)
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
          processSteps.push({
            id: m.id,
            text: m.text.trim(),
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
        processSteps.push({
          id: m.id,
          text: m.text.trim(),
          tools: hasTools(m) ? [...m.tools!] : [],
        })
      }
    }

    const allTools = processSteps.flatMap((s) => s.tools)
    const stepCount = allTools.length > 0 ? allTools.length : processSteps.length
    const uniqueLabels = [...new Set(allTools.map((t) => doneLabelOfImTool(t)))]
    const labelPreview = uniqueLabels.length > 0
      ? uniqueLabels.slice(0, 5).join('、') + (uniqueLabels.length > 5 ? ' 等' : '')
      : ''
    const process: ImProcessGroupView | undefined = processSteps.length > 0
      ? {
        key: 'proc:' + run[0].id,
        stepCount,
        summaryText: `执行过程 · 共 ${stepCount} 步` + (labelPreview !== '' ? `（${labelPreview}）` : ''),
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
  summary?: string
  detail?: string
  oneLine?: string
  markdown?: string
  label?: string
}

export interface ImTranscriptInput {
  title?: string
  kind?: 'idea' | 'unit' | 'review' | string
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
  diagnosis?: ImTranscriptDiagnosisInput | null
  streamError?: string | null
  isRunning?: boolean
}

function fmtTranscriptLocalTime(iso?: string): string {
  const raw = String(iso ?? '').trim()
  if (raw === '') return ''
  const d = new Date(raw)
  if (Number.isNaN(d.getTime())) return ''
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${p(d.getHours())}:${p(d.getMinutes())}`
}

function formatProcessQuoteLines(process: ImProcessGroupView): string[] {
  const allTools = process.steps.flatMap((s) => s.tools)
  const uniqueLabels = [...new Set(allTools.map((t) => doneLabelOfImTool(t)))]
  const lines: string[] = [
    uniqueLabels.length > 0
      ? `> 执行过程 · 共 ${process.stepCount} 步：${uniqueLabels.join('、')}`
      : `> 执行过程 · 共 ${process.stepCount} 步`,
  ]
  for (const t of allTools) {
    if (t.ok === false) {
      const brief = String(t.brief ?? '').trim()
      lines.push(`> 失败步骤：✗ ${doneLabelOfImTool(t)}${brief !== '' ? `（${brief}）` : ''}`)
    }
  }
  return lines
}

/**
 * Prompt 246：将当前 IM 会话导出为干净、零 UI 杂音的完整 Markdown 记录，
 * 复用 `groupImMessagesForRender` 保证与界面展示结构一致，并完整保留附件、失败工具原因与异常诊断。
 */
export function formatImTranscriptMarkdown(input: ImTranscriptInput): string {
  const msgs = Array.isArray(input.messages) ? input.messages : []
  const errText = String(input.streamError ?? '').trim()
  const diagSummary = String(input.diagnosis?.summary ?? input.diagnosis?.oneLine ?? '').trim()
  const diagDetail = String(input.diagnosis?.detail ?? '').trim()
  const hasDiag = diagSummary !== '' || diagDetail !== ''

  if (msgs.length === 0 && errText === '' && !hasDiag) return ''

  const blocks = groupImMessagesForRender(msgs, input.isRunning === true)
  const title = String(input.title ?? '').trim() || '未命名会话'

  const metaParts: string[] = []
  const modelName = String(input.model ?? input.metrics?.model ?? '').trim()
  const effortName = String(input.reasoningEffort ?? input.metrics?.reasoningEffort ?? '').trim()
  if (modelName !== '') {
    metaParts.push(`模型：${modelName}${effortName !== '' ? `（${effortName}）` : ''}`)
  }
  const turns = typeof input.metrics?.turns === 'number' && input.metrics.turns > 0 ? input.metrics.turns : 0
  const steps = typeof input.metrics?.steps === 'number' && input.metrics.steps > 0 ? input.metrics.steps : 0
  if (turns > 0 || steps > 0) {
    metaParts.push(`轮数/步数：${turns} 轮 / ${steps} 步`)
  }
  const msgCount = blocks.length > 0 ? blocks.length : msgs.length
  if (msgCount > 0) {
    metaParts.push(`消息数：${msgCount} 条`)
  }

  const sections: string[] = []
  const headerLines = [`# 会话记录：${title}`]
  if (metaParts.length > 0) headerLines.push(metaParts.join(' · '))
  sections.push(headerLines.join('\n'))

  for (const block of blocks) {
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
        part.push(formatProcessQuoteLines(block.process).join('\n'))
      }
      const body = String(block.msg.text ?? '').trim()
      if (body !== '') part.push(body)
      sections.push(part.join('\n\n'))
      continue
    }

    // process_only（进行中或无终答的纯过程块）
    const part: string[] = ['## 助手（进行中）']
    part.push(formatProcessQuoteLines(block.process).join('\n'))
    const stepTexts = block.process.steps
      .map((s) => String(s.text ?? '').trim())
      .filter((t) => t !== '')
    if (stepTexts.length > 0) {
      part.push(stepTexts.join('\n\n'))
    }
    sections.push(part.join('\n\n'))
  }

  if (hasDiag || errText !== '') {
    const diagLines: string[] = ['## 异常诊断']
    if (diagSummary !== '') diagLines.push(`- 摘要：${diagSummary}`)
    if (diagDetail !== '' && diagDetail !== diagSummary) diagLines.push(`- 详情：${diagDetail}`)
    if (errText !== '') diagLines.push(`- 错误：${errText}`)
    sections.push(diagLines.join('\n'))
  }

  return sections.join('\n\n').trim()
}

interface ImMetricsView {
  turns: number
  steps: number
  inputTokens: number
  cachedTokens: number
  cacheWriteTokens?: number
  outputTokens: number
  totalTokens: number
  contextTokens?: number
  cost?: number
  cacheHitPct: number
  tokPerSec: number
  model?: string
  reasoningEffort?: string
}

interface ImDiagCardView extends ImAlertView {
  oneLine: string
  markdown: string
}

interface ImMessagesResp {
  ok: boolean
  threadId: string
  kind: 'idea' | 'unit' | 'review'
  scope?: string
  pinned?: boolean
  unitId?: string
  title: string
  mode: 'pending' | 'doing' | 'chat'
  sessionId: string
  reviewSessionId?: string
  reviewState?: string
  status: ImThreadView['status']
  model?: string | null
  llmProvider?: string | null
  reasoningEffort?: string | null
  messages: ImMessageView[]
  metrics: ImMetricsView | null
  livePhase?: string
  diagCard: ImDiagCardView | null
  lastError?: string | null
  materials?: Array<{ name: string; rel: string; exists: boolean; bytes: number }>
  notesCount?: number
  attachmentsCount?: number
  error?: string
}

export interface ImDockLayoutState {
  active: boolean
  width: number
}

export interface ImCenterModalProps {
  dir: string
  /** Prompt 202：是否处于首页全局态（`dialog == null` / `dir === '__home__'`） */
  isHome?: boolean
  /** Prompt 248：当前打开的项目名称（供侧栏顶部作用域标识展示） */
  projectName?: string
  nodes: Node[]
  selectedUnitId: string
  initialThreadId?: string
  openSeq?: number
  toast: (msg: string) => void
  onClose: () => void
  onFocusUnit: (unitId: string, keepOpen?: boolean) => void
  onDockLayoutChange?: (state: ImDockLayoutState) => void
  onPickFiles: (unitId: string) => void
  onRunUnit: (unitId: string) => void
  onRerunUnit: (unitId: string) => void
  onRefreshState: () => void
  /** Prompt 202：承接对话内 `uiActions` 一键跳转（项目 / 配套材料 / 场景 / 节点 / 封面 / 格式管理） */
  onUiAction?: (action: ChatUiActionView) => void
  /** Prompt 202：后台新建项目或调整资产后静默刷新首页项目列表 */
  onHomeRefresh?: () => void
  /** 可切换的项目列表（用于侧栏顶部下拉直接切换首页全局 / 任意项目） */
  projects?: Array<{ dir: string; name: string }>
  /** 侧栏顶部下拉切换作用域（传入 HOME_IM_SCOPE 切首页全局，传入项目 dir 切对应项目） */
  onSwitchScope?: (nextDir: string, nextName?: string) => void
  /** 待审批状态变化时通知顶层工作台立即刷新（悬浮窗与项目栏闪动提醒） */
  onApprovalChange?: () => void
}

export type ImTab = 'idea' | 'unit' | 'running'

/** Prompt 197 / Prompt 202 / Prompt 214：全局「工作台助手」虚拟作用域标识与历史兼容 ID */
export const HOME_IM_SCOPE = '__home__'
export const HOME_ASSISTANT_THREAD_ID = 'home:assistant'

/** Prompt 214 / Prompt 269：日常会话高上下文轻提醒阈值（有 contextTokens 时按 60k 窗口 / 400k 累计触发，旧数据回退 200k 累计） */
export const IM_HIGH_CONTEXT_TOKENS = 200_000

/** 判断当前会话是否应展示「上下文较长 · 新建会话」轻提醒按钮 */
export function shouldShowHighContextHint(
  detail: Pick<ImMessagesResp, 'kind' | 'metrics'> | null | undefined,
): boolean {
  if (detail?.kind !== 'idea' || detail.metrics == null) return false
  const ctx = typeof detail.metrics.contextTokens === 'number' && Number.isFinite(detail.metrics.contextTokens)
    ? detail.metrics.contextTokens
    : 0
  if (ctx > 0) {
    return ctx >= 60_000 || detail.metrics.totalTokens >= 400_000
  }
  return detail.metrics.totalTokens >= IM_HIGH_CONTEXT_TOKENS
}

/** 判断会话 ID 是否属于全局工作台助手域（历史 `home:assistant` 或首页新建 `home:*`） */
export function isGlobalImThreadId(tid: string): boolean {
  const id = String(tid ?? '').trim()
  return id === HOME_ASSISTANT_THREAD_ID || id.startsWith('home:')
}

/** Prompt 253：归一化比较两个项目目录路径（统一正反斜杠、去尾部斜杠、Windows 盘符路径忽略大小写） */
export function isSameProjectDir(a: string | null | undefined, b: string | null | undefined): boolean {
  const norm = (p: string | null | undefined): string => {
    const raw = String(p ?? '').trim().replace(/\\/g, '/').replace(/\/+$/, '')
    return /^[A-Za-z]:\//.test(raw) ? raw.toLowerCase() : raw
  }
  const na = norm(a)
  const nb = norm(b)
  return na !== '' && na === nb
}

/** Prompt 248：校验 threadId 是否归属于指定作用域（HOME_IM_SCOPE 仅允许 home:*，项目域仅允许非 home:*） */
export function isThreadInScope(scopeDir: string, threadId: string): boolean {
  const tid = String(threadId ?? '').trim()
  if (tid === '') return false
  return scopeDir === HOME_IM_SCOPE ? isGlobalImThreadId(tid) : !isGlobalImThreadId(tid)
}

/** Prompt 248：按作用域归一化会话分类标签（首页仅允许 idea/running；项目允许 idea/unit/running） */
export function normalizeTabForScope(scopeDir: string, rawTab?: string): ImTab {
  if (scopeDir === HOME_IM_SCOPE) {
    return rawTab === 'running' ? 'running' : 'idea'
  }
  if (rawTab === 'unit' || rawTab === 'running') return rawTab
  return 'idea'
}

/**
 * Prompt 248：在严格域隔离前提下挑选默认活跃会话：
 *  - 当位于 `idea` 分类且无显式指定 `unit:*`/`review:*` 时，仅从 `kind === 'idea'` 中挑选，
 *    若当前域无日常会话则保持空串 `''`（进入清爽空白待输入态），绝不自动兜底选中某个 `unit:*` 节点会话。
 */
export function pickDefaultActiveThreadId(opts: {
  scopeDir: string
  tab: ImTab
  currentId: string
  lastSavedId?: string
  initialThreadId?: string
  threads: readonly Pick<ImThreadView, 'id' | 'kind' | 'unitId' | 'status' | 'alert'>[]
}): string {
  const { scopeDir, tab, threads } = opts
  const existsInList = (id: string): boolean => {
    if (threads.some((t) => t.id === id)) return true
    if (scopeDir !== HOME_IM_SCOPE && id.startsWith('review:')) {
      const uid = id.slice('review:'.length)
      return uid !== '' && threads.some((t) => t.unitId === uid)
    }
    return false
  }
  const isIdeaId = (id: string): boolean => threads.some((t) => t.id === id && t.kind === 'idea')
  // Prompt 250：空壳节点已从侧栏过滤，但从工作台按需打开 unit:* / review:* 时须保留当前选中态，避免被列表刷新冲掉
  const isOnDemandUnitThread = (id: string): boolean => {
    if (scopeDir === HOME_IM_SCOPE) return false
    if (id.startsWith('unit:')) return id.slice('unit:'.length).trim() !== ''
    if (id.startsWith('review:')) return id.slice('review:'.length).trim() !== ''
    return false
  }

  const cur = String(opts.currentId ?? '').trim()
  if (cur !== '' && isThreadInScope(scopeDir, cur) && (existsInList(cur) || isOnDemandUnitThread(cur))) return cur

  const init = String(opts.initialThreadId ?? '').trim()
  if (init !== '' && isThreadInScope(scopeDir, init) && (existsInList(init) || isOnDemandUnitThread(init))) return init

  const saved = String(opts.lastSavedId ?? '').trim()
  if (saved !== '' && isThreadInScope(scopeDir, saved) && existsInList(saved)) {
    if (tab !== 'idea' || isIdeaId(saved)) return saved
  }

  if (tab === 'idea') {
    return threads.find((t) => t.kind === 'idea')?.id ?? ''
  }
  if (tab === 'unit') {
    return scopeDir === HOME_IM_SCOPE ? '' : (threads.find((t) => t.kind === 'unit')?.id ?? '')
  }
  return threads.find((t) => t.status === 'doing' || t.status === 'review' || t.alert?.shouldAbort === true)?.id ?? ''
}

/** Prompt 248：按当前分类与搜索词过滤会话列表，并统计另一分类的跨栏搜索命中数以便轻量引导切换 */
export function filterImThreadsForTab(
  threads: readonly ImThreadView[],
  tab: ImTab,
  search: string,
  isHomeDir: boolean,
): { items: ImThreadView[]; otherUnitHits: number; otherIdeaHits: number } {
  const q = search.trim().toLowerCase()
  const matchQ = (t: ImThreadView): boolean => {
    if (q === '') return true
    const hay = (t.title + ' ' + t.lastPreview + ' ' + (t.unitId ?? '')).toLowerCase()
    return hay.includes(q)
  }
  const items = threads.filter((t) => {
    if (tab === 'idea' && t.kind !== 'idea') return false
    if (tab === 'unit' && (isHomeDir || t.kind !== 'unit')) return false
    if (tab === 'running' && !(t.status === 'doing' || t.status === 'review' || t.alert?.shouldAbort === true)) return false
    return matchQ(t)
  })
  let otherUnitHits = 0
  let otherIdeaHits = 0
  if (!isHomeDir && q !== '' && items.length === 0) {
    if (tab === 'idea') {
      otherUnitHits = threads.filter((t) => t.kind === 'unit' && matchQ(t)).length
    } else if (tab === 'unit') {
      otherIdeaHits = threads.filter((t) => t.kind === 'idea' && matchQ(t)).length
    }
  }
  return { items, otherUnitHits, otherIdeaHits }
}

/** Prompt 202：首页全局「工作台助手」空白态 4 个大白话新手引导胶囊（零技术术语，点击直接发送） */
export const IM_HOME_STARTERS: readonly string[] = [
  '我想新建一个方案项目，带我一步步配置',
  '看看我所有项目的当前进度和待办',
  '帮我查看或调整节点库、封面和配套材料',
  '我是新手，告诉我怎么从零完成一份方案',
]

const GENERIC_NODE_ACTION_LABELS = new Set([
  '在节点库查看修改',
  '在节点库查看',
  '定位到目标节点查看修改',
  '定位到目标节点查看修改 →',
])

/** 将后台返回的 uiAction 转为统一克制中文按钮文案（通用文案自动补齐节点标识，便于辨识） */
export function uiActionLabelOf(action: ChatUiActionView): string {
  const rawLabel = typeof action.label === 'string' ? action.label.trim() : ''
  const nodeKey = typeof action.nodeKey === 'string' ? action.nodeKey.trim() : ''
  const unitId = typeof action.unitId === 'string' ? action.unitId.trim() : ''
  const nodeTag = nodeKey !== ''
    ? (nodeKey.split('/').pop() || nodeKey).replace(/\.json$/i, '')
    : unitId
  if (rawLabel !== '') {
    if (GENERIC_NODE_ACTION_LABELS.has(rawLabel) && nodeTag !== '') {
      return `${rawLabel}（${nodeTag}）`
    }
    return rawLabel
  }
  if (action.kind === 'confirm_action') return '确认执行'
  if (action.kind === 'open_project') return `进入《${action.name || '项目'}》工作台 →`
  if (action.kind === 'open_unit') return nodeTag !== '' ? `定位到节点（${nodeTag}） →` : '定位到目标节点查看修改 →'
  if (action.kind === 'open_deliverable') return '打开配套材料 →'
  if (action.kind === 'open_view') {
    const viewMap: Record<string, string> = {
      project: '进入项目工作台 →',
      deliverables: '打开配套材料 →',
      versions: '查看版本历史 →',
      assemble: '前往合稿与排版 →',
    }
    return viewMap[action.view ?? ''] ?? '进入项目工作台 →'
  }
  const mgrMap: Record<string, string> = {
    scenarios: '打开场景管理 →',
    nodes: '打开节点管理 →',
    covers: '打开封面管理 →',
    formats: '打开格式管理 →',
    deliverables: '打开配套材料库 →',
  }
  return mgrMap[action.manager ?? ''] ?? '打开工作台配置 →'
}

/** Prompt 196 / Prompt 203 / Prompt 214：日常会话空白页新手场景引导胶囊（全程大白话，零技术术语/工具名） */
export const IM_IDEA_STARTERS_FRESH: readonly string[] = [
  '刚建好项目，我下一步该怎么开始？',
  '这个项目还需要补充哪些基础信息或材料？',
  '先帮我记录并梳理一下手头的项目需求',
  '帮我规划一下各章节的写作重点和顺序',
]

export const IM_IDEA_STARTERS_ACTIVE: readonly string[] = [
  '看看当前项目还有哪些节点待确认或未完成',
  '帮我对照两章正文，检查前后口径是否一致',
  '整理一段讨论结论并存到指定节点的补充里',
  '核验当前项目表格里的公式有没有算错',
]

export function getIdeaStarterPrompts(
  nodes: ReadonlyArray<{ status?: string; stage?: string; deliverable?: boolean }>,
): readonly string[] {
  const doneCount = nodes.filter(
    (n) => n.deliverable !== true && (n.status === 'done' || n.stage === 'done'),
  ).length
  return doneCount > 0 ? IM_IDEA_STARTERS_ACTIVE : IM_IDEA_STARTERS_FRESH
}

/** 统一单色线性 SVG 图标（13–14px，stroke-width: 1.65，零 emoji） */
function imSvg(paths: string[], size = 13): unknown {
  return h('svg', {
    width: size,
    height: size,
    viewBox: '0 0 16 16',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.65,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    'aria-hidden': 'true',
    focusable: 'false',
  }, ...paths.map((d, i) => h('path', { key: i, d })))
}

function fmtShortTime(iso: string): string {
  if (iso === '') return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const now = new Date()
  const p = (n: number): string => String(n).padStart(2, '0')
  if (d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate()) {
    return `${p(d.getHours())}:${p(d.getMinutes())}`
  }
  return `${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

function fmtCompactTok(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0'
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(1).replace(/\.0$/, '') + 'M'
  if (n >= 1_000) return String(Math.round(n / 1_000)) + 'K'
  return String(Math.round(n))
}

function fmtImMetricCost(cost: number): string {
  if (!Number.isFinite(cost) || cost <= 0) return ''
  if (cost >= 0.01) return `约 ¥${cost.toFixed(2)}`
  return '< ¥0.01'
}

function formatImTokenMetricLabel(m: ImMetricsView): string {
  const ctx = typeof m.contextTokens === 'number' && Number.isFinite(m.contextTokens) && m.contextTokens > 0
    ? m.contextTokens
    : 0
  const base = ctx > 0
    ? `上下文 ${fmtCompactTok(ctx)} · 累计 ${fmtCompactTok(m.totalTokens)}` + (m.cacheHitPct > 0 ? `（命中 ${m.cacheHitPct}%）` : '')
    : `${fmtCompactTok(m.totalTokens)} tok` + (m.cacheHitPct > 0 ? ` · 缓存命中 ${m.cacheHitPct}%` : '')
  const costText = typeof m.cost === 'number' && Number.isFinite(m.cost) && m.cost > 0
    ? fmtImMetricCost(m.cost)
    : ''
  return costText !== '' ? `${base} · ${costText}` : base
}

function formatImTokenMetricTitle(m: ImMetricsView): string {
  const fmtInt = (v: number): string => Math.max(0, Math.round(Number.isFinite(v) ? v : 0)).toLocaleString('zh-CN')
  const lines: string[] = []
  const ctx = typeof m.contextTokens === 'number' && Number.isFinite(m.contextTokens) && m.contextTokens > 0
    ? m.contextTokens
    : 0
  if (ctx > 0) {
    lines.push(`当前上下文（最近一步窗口）：${fmtInt(ctx)} tok`)
  }
  lines.push(
    `累计消耗（各步合计）：${fmtInt(m.totalTokens)} tok` + (m.cacheHitPct > 0 ? `（缓存命中 ${m.cacheHitPct}%）` : ''),
  )
  lines.push(
    `拆解：新输入 ${fmtInt(m.inputTokens)} / 缓存命中 ${fmtInt(m.cachedTokens)} / 缓存写入 ${fmtInt(m.cacheWriteTokens ?? 0)} / 输出 ${fmtInt(m.outputTokens)}`,
  )
  if (typeof m.cost === 'number' && Number.isFinite(m.cost) && m.cost > 0) {
    lines.push(`折算金额：¥${m.cost.toFixed(4)}（按官方价与峰谷时段折算，仅供参考）`)
  }
  return lines.join('\n')
}

export interface ImAttachFileBadge {
  label: string
  tone: 'blue' | 'green' | 'red' | 'cyan' | 'neutral'
  cls: string
}

const PREVIEWABLE_IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.svg'])

/** 剥离 `_im/`、`<unitId>/`、`素材库/` 等相对前缀，仅保留展示用纯文件名 */
export function displayAttachFileName(raw: string): string {
  const s = String(raw ?? '').trim().replace(/\\/g, '/')
  if (s === '') return ''
  const parts = s.split('/').filter((p) => p !== '')
  return parts.length > 0 ? parts[parts.length - 1] : s
}

function attachExtOf(nameOrPath: string): string {
  const base = displayAttachFileName(nameOrPath)
  const dot = base.lastIndexOf('.')
  if (dot <= 0 || dot === base.length - 1) return ''
  return base.slice(dot).toLowerCase()
}

/** 判断附件扩展名是否支持在内置灯箱直接预览图片 */
export function isPreviewableImageExt(nameOrPath: string): boolean {
  return PREVIEWABLE_IMAGE_EXTS.has(attachExtOf(nameOrPath))
}

/** 将字节数格式化为人类可读体积（如 `248 KB`、`1.8 MB`） */
export function fmtAttachBytes(bytes?: number | null): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes <= 0) return ''
  if (bytes < 1024) return `${Math.round(bytes)} B`
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1).replace(/\.0$/, '')} MB`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1).replace(/\.0$/, '')} GB`
}

/** 按扩展名输出极简克制的附件类型徽章与柔和色类 */
export function getAttachFileBadge(nameOrPath: string): ImAttachFileBadge {
  const ext = attachExtOf(nameOrPath)
  if (ext === '.docx') return { label: 'DOCX', tone: 'blue', cls: 'is-blue' }
  if (ext === '.doc') return { label: 'DOC', tone: 'blue', cls: 'is-blue' }
  if (ext === '.rtf') return { label: 'RTF', tone: 'blue', cls: 'is-blue' }
  if (ext === '.pptx') return { label: 'PPTX', tone: 'blue', cls: 'is-blue' }
  if (ext === '.ppt') return { label: 'PPT', tone: 'blue', cls: 'is-blue' }
  if (ext === '.xlsx') return { label: 'XLSX', tone: 'green', cls: 'is-green' }
  if (ext === '.xls') return { label: 'XLS', tone: 'green', cls: 'is-green' }
  if (ext === '.csv') return { label: 'CSV', tone: 'green', cls: 'is-green' }
  if (ext === '.pdf') return { label: 'PDF', tone: 'red', cls: 'is-red' }
  if (PREVIEWABLE_IMAGE_EXTS.has(ext) || ext === '.tif' || ext === '.tiff') {
    return { label: 'IMG', tone: 'cyan', cls: 'is-cyan' }
  }
  if (ext === '.md' || ext === '.markdown') return { label: 'MD', tone: 'neutral', cls: 'is-neutral' }
  if (ext === '.txt') return { label: 'TXT', tone: 'neutral', cls: 'is-neutral' }
  if (ext === '.json') return { label: 'JSON', tone: 'neutral', cls: 'is-neutral' }
  if (ext === '.yaml' || ext === '.yml') return { label: 'YAML', tone: 'neutral', cls: 'is-neutral' }
  if (ext === '.xml') return { label: 'XML', tone: 'neutral', cls: 'is-neutral' }
  if (ext === '.zip') return { label: 'ZIP', tone: 'neutral', cls: 'is-neutral' }
  return { label: 'FILE', tone: 'neutral', cls: 'is-neutral' }
}

const ANON_CLIPBOARD_IMG_NAME_RE = /^image\.(png|jpe?g|bmp|webp|gif)$/

export interface ClipboardLikeDataTransfer {
  items?: ArrayLike<{ kind?: string; getAsFile?: () => File | null }> | null
  files?: ArrayLike<File> | null
  getData?: (format: string) => string
}

/** 判定剪贴板文件是否为系统/办公软件附带的匿名合成图（如 Word/WPS/Excel/微信复制时的匿名 `image.png`） */
export function isAnonymousClipboardImage(file: { name?: string; type?: string } | null | undefined): boolean {
  if (file == null) return false
  const mime = String(file.type ?? '').trim().toLowerCase()
  if (!mime.startsWith('image/')) return false
  const name = String(file.name ?? '').trim().toLowerCase()
  return name === '' || ANON_CLIPBOARD_IMG_NAME_RE.test(name)
}

function clipboardImageExtOf(file: { name?: string; type?: string }): string {
  const ext = attachExtOf(file.name ?? '')
  if (ext !== '' && PREVIEWABLE_IMAGE_EXTS.has(ext)) return ext
  const mime = String(file.type ?? '').trim().toLowerCase()
  if (mime === 'image/jpeg') return '.jpg'
  if (mime === 'image/webp') return '.webp'
  if (mime === 'image/gif') return '.gif'
  if (mime === 'image/bmp') return '.bmp'
  return '.png'
}

/**
 * Prompt 242：智能提取剪贴板中真正需要上传的文件（避免误吞富文本或伴生幽灵 `image.png`）：
 * - 规则 A（有真实具名文件）：存在非匿名合成图时自动过滤附带匿名合成图，仅保留真实文件；
 * - 规则 B（富文本伴生图防误吞）：全部为匿名合成图且 `text/plain` 非空时返回 `[]`，交由浏览器正常粘贴文字；
 * - 规则 C（纯截图粘贴）：仅当 `text/plain` 为空且存在图片时返回上传列表。
 */
export function extractClipboardUploadFiles(dt: ClipboardLikeDataTransfer | null | undefined): File[] {
  if (dt == null) return []
  const rawFiles: File[] = []
  if (dt.items != null) {
    for (let i = 0; i < dt.items.length; i += 1) {
      const it = dt.items[i]
      if (it?.kind === 'file' && typeof it.getAsFile === 'function') {
        const f = it.getAsFile()
        if (f != null) rawFiles.push(f)
      }
    }
  }
  if (rawFiles.length === 0 && dt.files != null) {
    for (let i = 0; i < dt.files.length; i += 1) {
      const f = dt.files[i]
      if (f != null) rawFiles.push(f)
    }
  }
  if (rawFiles.length === 0) return []

  const deduped: File[] = []
  const seen = new Set<string>()
  for (const f of rawFiles) {
    const key = `${String(f.name ?? '')}\0${String(f.size ?? -1)}\0${String(f.type ?? '')}`
    if (seen.has(key)) continue
    seen.add(key)
    deduped.push(f)
  }

  const realFiles = deduped.filter((f) => !isAnonymousClipboardImage(f))
  if (realFiles.length > 0) return realFiles

  let plainText = ''
  if (typeof dt.getData === 'function') {
    try { plainText = String(dt.getData('text/plain') ?? '') } catch { plainText = '' }
  }
  if (plainText.trim() !== '') return []
  return deduped
}

function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '')
    reader.onerror = () => reject(new Error('读取文件失败'))
    reader.readAsDataURL(file)
  })
}

async function copyPlainText(text: string): Promise<boolean> {
  try {
    if (navigator?.clipboard?.writeText != null) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch { /* 退回 textarea 复制 */ }
  try {
    const ta = document.createElement('textarea')
    ta.value = text
    ta.style.position = 'fixed'
    ta.style.opacity = '0'
    document.body.appendChild(ta)
    ta.select()
    const ok = document.execCommand('copy')
    ta.remove()
    return ok
  } catch {
    return false
  }
}

// Prompt 181 / Prompt 185 / Prompt 194：桌面/平板消息浮窗自由拖拽缩放、顶部标题栏安全区避让、置顶穿透、尺寸记忆与最小化草稿缓存
const IM_MODAL_SIZE_KEY = 'sw-im-modal-size'
const IM_MODAL_PINNED_KEY = 'sw-im-modal-pinned'
const IM_MODAL_MIN_W = 640
const IM_MODAL_MIN_H = 420
export const IM_MODAL_MARGIN = 12
export const IM_MODAL_TOP_SAFE = 48
const IM_MODAL_NARROW_W = 780
const IM_MOBILE_BP = 768

// 模块级会话与草稿缓存：最小化/重开之间保留当前选中会话与未发送草稿
const imLastThreadByDir = new Map<string, string>()
const imLastTabByDir = new Map<string, ImTab>()
const imDraftByThread = new Map<string, string>()
const imStagedByThread = new Map<string, string[]>()
// Prompt 242：仅记录本次在输入框中通过 stageUploadFiles 新上传且非重复的未发送附件，供点击 × 时安全丢弃磁盘暂存文件
const imFreshUploadsByThread = new Map<string, Set<string>>()

function imThreadCacheKey(dir: string, tid: string): string {
  const scope = isGlobalImThreadId(tid) ? HOME_IM_SCOPE : dir
  return scope + '::' + tid
}

export function readSavedModalPinned(): boolean {
  try {
    if (typeof localStorage === 'undefined') return true
    return localStorage.getItem(IM_MODAL_PINNED_KEY) !== '0'
  } catch {
    return true
  }
}

function saveModalPinned(v: boolean): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(IM_MODAL_PINNED_KEY, v ? '1' : '0')
  } catch { /* 存储不可用时静默降级 */ }
}

type ImResizeDir = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw'
const IM_RESIZE_DIRS: ImResizeDir[] = ['n', 's', 'e', 'w', 'nw', 'ne', 'sw', 'se']

function getImViewport(): { w: number; h: number } {
  if (typeof window === 'undefined') return { w: 1440, h: 900 }
  return { w: window.innerWidth || 1440, h: window.innerHeight || 900 }
}

export function clampImModalSize(
  size: { w: number; h: number },
  vw: number,
  vh: number,
  minWOverride = IM_MODAL_MIN_W,
): { w: number; h: number } {
  const maxW = Math.max(320, vw - IM_MODAL_MARGIN * 2)
  const availH = Math.max(280, vh - IM_MODAL_TOP_SAFE - IM_MODAL_MARGIN)
  const minW = Math.min(minWOverride, maxW)
  const minH = Math.min(IM_MODAL_MIN_H, availH)
  return {
    w: Math.round(Math.min(maxW, Math.max(minW, size.w))),
    h: Math.round(Math.min(availH, Math.max(minH, size.h))),
  }
}

export function clampImModalOffset(
  offset: { x: number; y: number },
  w: number,
  h: number,
  vw: number,
  vh: number,
): { x: number; y: number } {
  const maxX = Math.max(0, (vw - w) / 2 - IM_MODAL_MARGIN)
  const availH = Math.max(280, vh - IM_MODAL_TOP_SAFE - IM_MODAL_MARGIN)
  const maxY = Math.max(0, (availH - h) / 2)
  return {
    x: Math.round(Math.min(maxX, Math.max(-maxX, offset.x))),
    y: Math.round(Math.min(maxY, Math.max(-maxY, offset.y))),
  }
}

/** 计算桌面端右侧并排定位时的浮窗几何与工作台避让宽度（自动避开顶部 48px 标题栏安全区） */
export function computeImDockBox(
  vp: { w: number; h: number },
  keepWidth?: number,
): { w: number; h: number; offsetX: number; offsetY: number; workbenchReserveW: number } {
  const availH = Math.max(280, vp.h - IM_MODAL_TOP_SAFE - IM_MODAL_MARGIN)
  const maxDockW = Math.max(400, Math.min(Math.round(vp.w * 0.62), vp.w - IM_MODAL_MARGIN * 2))
  const defaultDockW = Math.max(400, Math.min(520, Math.round(vp.w * 0.40)))
  const w = typeof keepWidth === 'number' && Number.isFinite(keepWidth) && keepWidth >= 380
    ? Math.round(Math.min(maxDockW, Math.max(380, keepWidth)))
    : Math.round(Math.min(maxDockW, defaultDockW))
  const h = Math.round(availH)
  const offsetX = Math.max(0, Math.round((vp.w - w) / 2 - IM_MODAL_MARGIN))
  return {
    w,
    h,
    offsetX,
    offsetY: 0,
    workbenchReserveW: w + 16,
  }
}

function readSavedModalSize(): { w: number; h: number } | null {
  try {
    if (typeof localStorage === 'undefined') return null
    const raw = localStorage.getItem(IM_MODAL_SIZE_KEY)
    if (raw == null || raw === '') return null
    const parsed = JSON.parse(raw) as { w?: unknown; h?: unknown } | null
    if (parsed == null || typeof parsed !== 'object') return null
    const w = typeof parsed.w === 'number' && Number.isFinite(parsed.w) ? parsed.w : 0
    const h = typeof parsed.h === 'number' && Number.isFinite(parsed.h) ? parsed.h : 0
    if (w < 320 || h < 280) return null
    return { w: Math.round(w), h: Math.round(h) }
  } catch {
    return null
  }
}

function saveModalSize(size: { w: number; h: number }): void {
  try {
    if (typeof localStorage === 'undefined') return
    localStorage.setItem(IM_MODAL_SIZE_KEY, JSON.stringify({ w: Math.round(size.w), h: Math.round(size.h) }))
  } catch { /* 存储不可用时静默降级 */ }
}

export function ImCenterModal(props: ImCenterModalProps): unknown {
  const isHomeDir = props.isHome === true || props.dir === HOME_IM_SCOPE
  const scopeDir = isHomeDir ? HOME_IM_SCOPE : props.dir
  const scopeDirRef = useRef(scopeDir)
  scopeDirRef.current = scopeDir
  const prevDirRef = useRef(scopeDir)

  const rawInitTid = (props.initialThreadId != null && props.initialThreadId !== '')
    ? props.initialThreadId
    : (imLastThreadByDir.get(scopeDir) ?? '')
  const initialTid = isThreadInScope(scopeDir, rawInitTid) ? rawInitTid : ''
  const [tab, setTab] = useState<ImTab>(() => {
    if (!isHomeDir && (initialTid.startsWith('unit:') || initialTid.startsWith('review:'))) return 'unit'
    return normalizeTabForScope(scopeDir, imLastTabByDir.get(scopeDir))
  })
  const tabRef = useRef<ImTab>(tab)
  tabRef.current = tab
  const [search, setSearch] = useState('')
  const [scopeMenuOpen, setScopeMenuOpen] = useState(false)
  const [scopeFilter, setScopeFilter] = useState('')
  const scopeWrapRef = useRef<HTMLDivElement | null>(null)
  const [threads, setThreads] = useState<ImThreadView[]>([])
  const [counts, setCounts] = useState({ total: 0, ideas: 0, units: 0, running: 0, alerts: 0 })
  const [activeId, setActiveId] = useState<string>(() => initialTid)
  const [mobileView, setMobileView] = useState<'list' | 'chat'>(() => (
    (props.initialThreadId != null && props.initialThreadId !== '') || isHomeDir ? 'chat' : 'list'
  ))
  const [maximized, setMaximized] = useState(false)
  const [pinnedWindow, setPinnedWindow] = useState<boolean>(() => readSavedModalPinned())
  const [dockedRight, setDockedRight] = useState(false)
  const [dockedUnitId, setDockedUnitId] = useState('')
  const [vp, setVp] = useState<{ w: number; h: number }>(() => getImViewport())
  const [customSize, setCustomSize] = useState<{ w: number; h: number } | null>(() => readSavedModalSize())
  const [offset, setOffset] = useState<{ x: number; y: number }>({ x: 0, y: 0 })
  const [interacting, setInteracting] = useState(false)
  const [confirmDeleteId, setConfirmDeleteId] = useState('')
  const [deletingThreadId, setDeletingThreadId] = useState('')
  const preDockModalSnapRef = useRef<{
    customSize: { w: number; h: number } | null
    offset: { x: number; y: number }
    pinnedWindow: boolean
    maximized: boolean
  } | null>(null)
  /** Prompt 253：跨项目/从首页点击 open_unit 触发桌面端右贴边分栏时，保留切域后的贴边状态与留白宽度 */
  const preserveDockOnNextScopeRef = useRef<{ unitId: string; width: number } | null>(null)
  const onDockLayoutChangeRef = useRef(props.onDockLayoutChange)
  onDockLayoutChangeRef.current = props.onDockLayoutChange
  const onHomeRefreshRef = useRef(props.onHomeRefresh)
  onHomeRefreshRef.current = props.onHomeRefresh
  const onRefreshStateRef = useRef(props.onRefreshState)
  onRefreshStateRef.current = props.onRefreshState
  const isHomeDirRef = useRef(isHomeDir)
  isHomeDirRef.current = isHomeDir
  const handleModalCloseRef = useRef<() => void>(() => props.onClose())
  const confirmDelRef = useRef<HTMLDivElement | null>(null)

  const [detail, setDetail] = useState<ImMessagesResp | null>(null)
  const [loadingMsgs, setLoadingMsgs] = useState(false)
  const [streamError, setStreamError] = useState('')
  const [diagExpanded, setDiagExpanded] = useState(false)
  const [expandedProcKeys, setExpandedProcKeys] = useState<Record<string, boolean>>({})
  const [editingTitle, setEditingTitle] = useState(false)
  const [titleDraft, setTitleDraft] = useState('')
  const [renamingTitle, setRenamingTitle] = useState(false)
  const [draft, setDraft] = useState<string>(() => (
    initialTid !== '' ? (imDraftByThread.get(imThreadCacheKey(scopeDir, initialTid)) ?? '') : ''
  ))
  const [sending, setSending] = useState(false)
  const [aborting, setAborting] = useState(false)
  const [confirmBusyMap, setConfirmBusyMap] = useState(() => ({} as { [token: string]: boolean }))
  const [confirmLocalMap, setConfirmLocalMap] = useState(() => ({} as {
    [token: string]: ConfirmLocalEntry | undefined
  }))
  const [batchConfirmState, setBatchConfirmState] = useState(() => ({} as {
    [msgKey: string]: { decision: 'confirm' | 'cancel'; done: number; total: number } | undefined
  }))
  const [expandedExpiredMap, setExpandedExpiredMap] = useState<Record<string, boolean>>({})
  const [expandedShortcutMap, setExpandedShortcutMap] = useState<Record<string, boolean>>({})
  const [expandedConfirmDetailMap, setExpandedConfirmDetailMap] = useState<Record<string, boolean>>({})
  const [stagedFiles, setStagedFiles] = useState<string[]>(() => (
    initialTid !== '' ? [...(imStagedByThread.get(imThreadCacheKey(scopeDir, initialTid)) ?? [])] : []
  ))
  const stagedBytesRef = useRef<Map<string, number>>(new Map())
  const [previewImg, setPreviewImg] = useState<{
    name: string
    ref?: string
    bytes?: number
    url: string
  } | null>(null)
  const [previewImgErr, setPreviewImgErr] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [dragOver, setDragOver] = useState(false)

  // 模型与推理等级（复用 ModelEffortPicker）
  const { catalog: modelCatalog, loading: modelCatalogLoading } = useAvailableModels(true)
  const [selProvider, setSelProvider] = useState('')
  const [selModel, setSelModel] = useState('')
  const [selEffort, setSelEffort] = useState('')

  // + 号 Portal 菜单 & 项目附件快选浮层
  const [plusOpen, setPlusOpen] = useState(false)
  const [plusPos, setPlusPos] = useState<{ bottom: number; left: number } | null>(null)
  const [libPopOpen, setLibPopOpen] = useState(false)
  const [libFiles, setLibFiles] = useState<Array<{ name: string; bytes: number }>>([])
  const [libLoading, setLibLoading] = useState(false)
  const [libSearch, setLibSearch] = useState('')

  // 「存入节点补充」目标节点选择状态
  const [saveTargetMsgId, setSaveTargetMsgId] = useState('')
  const [saveTargetUnitId, setSaveTargetUnitId] = useState(() => props.selectedUnitId || (props.nodes[0]?.id ?? ''))
  const [savingNote, setSavingNote] = useState(false)

  // Prompt 246：顶栏「复制记录」短暂已复制态与定时器清理
  const [copiedTranscript, setCopiedTranscript] = useState(false)
  const copiedTranscriptTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => {
    setCopiedTranscript(false)
    if (copiedTranscriptTimerRef.current != null) {
      clearTimeout(copiedTranscriptTimerRef.current)
      copiedTranscriptTimerRef.current = null
    }
  }, [activeId, scopeDir])
  useEffect(() => () => {
    if (copiedTranscriptTimerRef.current != null) {
      clearTimeout(copiedTranscriptTimerRef.current)
      copiedTranscriptTimerRef.current = null
    }
  }, [])

  const maskDownRef = useRef(false)
  const modalRef = useRef<HTMLDivElement | null>(null)
  const resizeStateRef = useRef<{
    dir: ImResizeDir
    pointerId: number
    startX: number
    startY: number
    startW: number
    startH: number
    startOx: number
    startOy: number
    curW: number
    curH: number
    changed: boolean
  } | null>(null)
  const moveStateRef = useRef<{
    pointerId: number
    startX: number
    startY: number
    startOx: number
    startOy: number
    curW: number
    curH: number
    moved: boolean
  } | null>(null)
  const streamRef = useRef<HTMLDivElement | null>(null)
  const taRef = useRef<HTMLTextAreaElement | null>(null)
  const plusBtnRef = useRef<HTMLButtonElement | null>(null)
  const plusMenuRef = useRef<HTMLDivElement | null>(null)
  const libPopRef = useRef<HTMLDivElement | null>(null)
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const activeIdRef = useRef(activeId)
  activeIdRef.current = activeId

  const loadThreads = async (dirOverride?: string): Promise<ImThreadView[]> => {
    const reqDir = dirOverride ?? scopeDirRef.current
    try {
      const j = await apiGet<{
        ok?: boolean
        threads?: ImThreadView[]
        counts?: { total: number; ideas: number; units?: number; running: number; alerts: number }
      }>(API + '/im/threads?project=' + encodeURIComponent(reqDir))
      if (scopeDirRef.current !== reqDir) return []
      if (j.ok === true && Array.isArray(j.threads)) {
        setThreads(j.threads)
        if (j.counts != null) {
          setCounts({
            total: j.counts.total,
            ideas: j.counts.ideas,
            units: j.counts.units ?? j.threads.filter((t) => t.kind === 'unit').length,
            running: j.counts.running,
            alerts: j.counts.alerts,
          })
        }
        setActiveId((cur) => pickDefaultActiveThreadId({
          scopeDir: reqDir,
          tab: tabRef.current,
          currentId: cur,
          lastSavedId: imLastThreadByDir.get(reqDir) ?? '',
          initialThreadId: props.initialThreadId ?? '',
          threads: j.threads!,
        }))
        return j.threads
      }
    } catch { /* 静默容错，下次轮询重试 */ }
    return []
  }

  const loadMessages = async (tid: string, quiet = false, dirOverride?: string): Promise<void> => {
    const reqDir = dirOverride ?? scopeDirRef.current
    if (tid === '') {
      setDetail(null)
      return
    }
    if (!quiet) setLoadingMsgs(true)
    try {
      const j = await apiGet<ImMessagesResp>(
        API + '/im/messages?project=' + encodeURIComponent(reqDir) + '&threadId=' + encodeURIComponent(tid),
      )
      if (scopeDirRef.current === reqDir && activeIdRef.current === tid && j.ok === true) {
        setDetail(j)
        if (typeof j.lastError === 'string' && j.lastError !== '') {
          setStreamError(j.lastError)
        } else if (j.status !== 'doing') {
          setStreamError('')
        }
      }
    } catch { /* 静默降级 */ } finally {
      if (!quiet) setLoadingMsgs(false)
    }
  }

  // Prompt 248：严格按 scopeDir 无条件切域（首页 ↔ 项目 / 项目 A ↔ 项目 B），清空上一域展示态，彻底消除串线
  useEffect(() => {
    const prev = prevDirRef.current
    prevDirRef.current = scopeDir
    if (prev === scopeDir) return
    const keepDock = preserveDockOnNextScopeRef.current
    preserveDockOnNextScopeRef.current = null
    if (keepDock != null && scopeDir !== HOME_IM_SCOPE) {
      setDockedRight(true)
      setDockedUnitId(keepDock.unitId)
      onDockLayoutChangeRef.current?.({ active: true, width: keepDock.width })
    } else {
      preDockModalSnapRef.current = null
      setDockedRight(false)
      setDockedUnitId('')
      onDockLayoutChangeRef.current?.({ active: false, width: 0 })
    }
    setScopeMenuOpen(false)
    setScopeFilter('')
    setThreads([])
    setCounts({ total: 0, ideas: 0, units: 0, running: 0, alerts: 0 })
    setDetail(null)
    setStreamError('')
    setConfirmDeleteId('')
    setEditingTitle(false)
    setTitleDraft('')
    setDraft('')
    setStagedFiles([])
    setSearch('')
    const nextTab = normalizeTabForScope(scopeDir, imLastTabByDir.get(scopeDir))
    const savedTid = imLastThreadByDir.get(scopeDir) ?? ''
    const nextTid = isThreadInScope(scopeDir, savedTid) ? savedTid : ''
    tabRef.current = nextTab
    activeIdRef.current = nextTid
    setTab(nextTab)
    setActiveId(nextTid)
  }, [scopeDir])

  // 初始加载 + SSE 实时联动（失败自动降级 2.5s 轻轮询）
  useEffect(() => {
    let alive = true
    let pollTimer: ReturnType<typeof setInterval> | null = null
    let debounceTimer: ReturnType<typeof setTimeout> | null = null
    let es: EventSource | null = null
    const reqDir = scopeDir

    void loadThreads(reqDir)

    const scheduleRefresh = (): void => {
      if (!alive || debounceTimer != null) return
      debounceTimer = setTimeout(() => {
        debounceTimer = null
        if (!alive) return
        void loadThreads(reqDir)
        const cur = activeIdRef.current
        if (cur !== '') void loadMessages(cur, true, reqDir)
      }, 220)
    }

    const startPolling = (): void => {
      if (pollTimer != null || !alive) return
      pollTimer = setInterval(() => {
        if (!alive) return
        void loadThreads(reqDir)
        const cur = activeIdRef.current
        if (cur !== '') void loadMessages(cur, true, reqDir)
      }, 2500)
    }

    if (typeof EventSource !== 'undefined') {
      try {
        es = new EventSource(API + '/im/events?project=' + encodeURIComponent(reqDir))
        const onEv = (): void => scheduleRefresh()
        const onMsgEv = (rawEv: Event): void => {
          try {
            const payload = JSON.parse((rawEv as MessageEvent).data as string) as {
              threadId?: string
              status?: string
              error?: string
            }
            if (payload.threadId === activeIdRef.current) {
              if (payload.status === 'error' && typeof payload.error === 'string' && payload.error !== '') {
                setStreamError(payload.error)
              } else if (payload.status === 'sending' || payload.status === 'done') {
                setStreamError('')
              }
            }
            if (payload.status === 'done') {
              onHomeRefreshRef.current?.()
              if (!isHomeDirRef.current) onRefreshStateRef.current?.()
            }
          } catch { /* ignore */ }
          scheduleRefresh()
        }
        const onThreadUpdatedEv = (rawEv: Event): void => {
          try {
            const payload = JSON.parse((rawEv as MessageEvent).data as string) as {
              boardChanged?: boolean
            }
            if (payload.boardChanged === true && !isHomeDirRef.current) {
              onRefreshStateRef.current?.()
            }
          } catch { /* ignore */ }
          scheduleRefresh()
        }
        es.addEventListener('progress', onEv)
        es.addEventListener('alert', onEv)
        es.addEventListener('message', onMsgEv)
        es.addEventListener('thread_updated', onThreadUpdatedEv)
        es.addEventListener('done', onEv)
        es.onerror = () => {
          startPolling()
        }
      } catch {
        startPolling()
      }
    } else {
      startPolling()
    }

    return () => {
      alive = false
      if (debounceTimer != null) clearTimeout(debounceTimer)
      if (pollTimer != null) clearInterval(pollTimer)
      try { es?.close() } catch { /* ignore */ }
    }
  }, [scopeDir])

  // 外部入口在已打开态（如置顶态）再次调用 openIm(nextThreadId) 时，通过 openSeq 同步切换会话与分类
  useEffect(() => {
    if (props.openSeq == null || props.openSeq <= 0) return
    const nextTid = (props.initialThreadId ?? '').trim()
    if (nextTid === '' || !isThreadInScope(scopeDir, nextTid)) return
    setActiveId(nextTid)
    if (nextTid.startsWith('unit:') || nextTid.startsWith('review:')) setTab('unit')
    else if (nextTid.startsWith('idea:') || nextTid.startsWith('home:')) setTab('idea')
    setMobileView('chat')
    setStreamError('')
  }, [props.openSeq, props.initialThreadId, scopeDir])

  // 切换会话时加载消息、同步模型/推理默认态，并恢复该会话的未发送草稿与暂存附件
  useEffect(() => {
    imLastTabByDir.set(scopeDir, normalizeTabForScope(scopeDir, tab))
  }, [scopeDir, tab])

  useEffect(() => {
    if (activeId === '') {
      setDetail(null)
      setSaveTargetMsgId('')
      setDiagExpanded(false)
      setExpandedProcKeys({})
      setEditingTitle(false)
      setTitleDraft('')
      setPlusOpen(false)
      setLibPopOpen(false)
      setAborting(false)
      return
    }
    if (!isThreadInScope(scopeDir, activeId)) {
      setActiveId('')
      return
    }
    imLastThreadByDir.set(scopeDir, activeId)
    const ck = imThreadCacheKey(scopeDir, activeId)
    setDraft(imDraftByThread.get(ck) ?? '')
    setStagedFiles([...(imStagedByThread.get(ck) ?? [])])
    if (taRef.current != null) taRef.current.style.height = ''
    setSaveTargetMsgId('')
    setDiagExpanded(false)
    setExpandedProcKeys({})
    setEditingTitle(false)
    setTitleDraft('')
    setPlusOpen(false)
    setLibPopOpen(false)
    setAborting(false)
    void loadMessages(activeId, false, scopeDir)
  }, [activeId, scopeDir])

  // 实时缓存未发送草稿与暂存附件，供最小化/切会话后秒恢复
  useEffect(() => {
    if (activeId === '') return
    const ck = imThreadCacheKey(scopeDir, activeId)
    if (draft !== '') imDraftByThread.set(ck, draft)
    else imDraftByThread.delete(ck)
  }, [scopeDir, activeId, draft])

  useEffect(() => {
    if (activeId === '') return
    const ck = imThreadCacheKey(scopeDir, activeId)
    if (stagedFiles.length > 0) imStagedByThread.set(ck, [...stagedFiles])
    else imStagedByThread.delete(ck)
  }, [scopeDir, activeId, stagedFiles])

  // 当 detail 加载完当前会话的模型设置时，同步选择器初始态
  useEffect(() => {
    if (detail == null) return
    setSelProvider(detail.llmProvider ?? '')
    setSelModel(detail.model ?? '')
    setSelEffort(detail.reasoningEffort ?? '')
  }, [detail?.threadId])

  // 消息流自动滚到底部
  useEffect(() => {
    const el = streamRef.current
    if (el == null) return
    el.scrollTop = el.scrollHeight
  }, [detail?.threadId, detail?.messages.length, detail?.diagCard?.code])

  // 卸载时无条件通知工作台退出并排定位并恢复原布局
  useEffect(() => () => {
    preDockModalSnapRef.current = null
    onDockLayoutChangeRef.current?.({ active: false, width: 0 })
  }, [])

  // 切换会话 / 切换 Tab / 切换域时自动退出删除二次确认态
  useEffect(() => {
    setConfirmDeleteId('')
  }, [activeId, tab, scopeDir])

  // 点击删除确认条外部自动取消确认态
  useEffect(() => {
    if (confirmDeleteId === '') return
    const onDown = (e: MouseEvent): void => {
      if (deletingThreadId !== '') return
      const target = e.target as globalThis.Node | null
      if (target != null && confirmDelRef.current?.contains(target)) return
      setConfirmDeleteId('')
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [confirmDeleteId, deletingThreadId])

  // 侧栏顶部项目切换下拉：点击外部自动收起
  useEffect(() => {
    if (!scopeMenuOpen || typeof document === 'undefined') return
    const onDown = (e: Event): void => {
      const target = e.target as globalThis.Node | null
      if (scopeWrapRef.current != null && target != null && scopeWrapRef.current.contains(target)) return
      setScopeMenuOpen(false)
    }
    document.addEventListener('pointerdown', onDown, true)
    document.addEventListener('mousedown', onDown, true)
    return () => {
      document.removeEventListener('pointerdown', onDown, true)
      document.removeEventListener('mousedown', onDown, true)
    }
  }, [scopeMenuOpen])

  // Esc 关闭浮窗（优先关闭项目切换下拉、图片灯箱、删除确认态与子浮层；置顶态仅当焦点位于浮窗内才响应 Esc，避免误关）
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      if (scopeMenuOpen) {
        e.stopPropagation()
        setScopeMenuOpen(false)
        return
      }
      if (previewImg != null) {
        e.stopPropagation()
        setPreviewImg(null)
        return
      }
      if (confirmDeleteId !== '') {
        e.stopPropagation()
        if (deletingThreadId === '') setConfirmDeleteId('')
        return
      }
      if (libPopOpen) { e.stopPropagation(); setLibPopOpen(false); return }
      if (plusOpen) { e.stopPropagation(); setPlusOpen(false); return }
      if (pinnedWindow && vp.w > IM_MOBILE_BP) {
        const activeEl = typeof document !== 'undefined' ? document.activeElement : null
        if (activeEl == null || modalRef.current == null || !modalRef.current.contains(activeEl)) return
      }
      handleModalCloseRef.current()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [scopeMenuOpen, previewImg, confirmDeleteId, deletingThreadId, plusOpen, libPopOpen, pinnedWindow, vp.w])

  // 点击外部关闭 + 号浮层 / 附件快选浮层
  useEffect(() => {
    if (!plusOpen && !libPopOpen) return
    const onDown = (e: MouseEvent): void => {
      const target = e.target as globalThis.Node | null
      if (target == null) return
      if (plusBtnRef.current?.contains(target)) return
      if (plusMenuRef.current?.contains(target)) return
      if (libPopRef.current?.contains(target)) return
      setPlusOpen(false)
      setLibPopOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [plusOpen, libPopOpen])

  const activeThread = useMemo(
    () => threads.find((t) => t.id === activeId) ?? null,
    [threads, activeId],
  )

  const filteredResult = useMemo(
    () => filterImThreadsForTab(threads, tab, search, isHomeDir),
    [threads, tab, search, isHomeDir],
  )
  const filteredThreads = filteredResult.items

  const hasCriticalAlert = useMemo(
    () => threads.some((t) => t.alert?.shouldAbort === true),
    [threads],
  )

  const createNewIdea = async (successToast?: string): Promise<void> => {
    const reqDir = scopeDirRef.current
    try {
      const j = await apiPost<{ ok?: boolean; thread?: ImThreadView; error?: string }>(
        API + '/im/thread/create',
        { project: reqDir },
      )
      if (j.ok !== true || j.thread == null) {
        props.toast(j.error ?? '新建日常会话失败')
        return
      }
      setTab('idea')
      await loadThreads(reqDir)
      setActiveId(j.thread.id)
      setMobileView('chat')
      if (typeof successToast === 'string' && successToast !== '') {
        props.toast(successToast)
      }
    } catch (e) {
      props.toast(e instanceof Error ? e.message : '新建日常会话失败')
    }
  }

  const startRenameIdea = (): void => {
    if (detail?.kind !== 'idea') return
    setTitleDraft(detail.title)
    setEditingTitle(true)
  }

  const commitRenameIdea = async (): Promise<void> => {
    if (!editingTitle || renamingTitle) return
    const nextTitle = titleDraft.trim()
    setEditingTitle(false)
    if (detail?.kind !== 'idea' || nextTitle === '' || nextTitle === detail.title) return
    const reqDir = scopeDirRef.current
    setRenamingTitle(true)
    try {
      const j = await apiPost<{ ok?: boolean; thread?: { title?: string }; error?: string }>(
        API + '/im/thread/rename',
        { project: reqDir, threadId: detail.threadId, title: nextTitle },
      )
      if (j.ok !== true) {
        props.toast(j.error ?? '重命名失败')
        return
      }
      const applied = j.thread?.title ?? nextTitle
      setDetail((cur) => (cur != null && cur.threadId === detail.threadId ? { ...cur, title: applied } : cur))
      void loadThreads(reqDir)
    } catch (e) {
      props.toast(e instanceof Error ? e.message : '重命名失败')
    } finally {
      setRenamingTitle(false)
    }
  }

  const deleteIdea = async (t: ImThreadView): Promise<void> => {
    if (t.kind !== 'idea' || deletingThreadId !== '') return
    const reqDir = scopeDirRef.current
    setDeletingThreadId(t.id)
    try {
      const j = await apiPost<{ ok?: boolean; error?: string }>(
        API + '/im/thread/delete',
        { project: reqDir, threadId: t.id },
      )
      if (j.ok !== true) {
        props.toast(j.error ?? '删除失败')
        return
      }
      setConfirmDeleteId('')
      props.toast('已删除日常会话')
      imDraftByThread.delete(imThreadCacheKey(reqDir, t.id))
      imStagedByThread.delete(imThreadCacheKey(reqDir, t.id))
      imFreshUploadsByThread.delete(imThreadCacheKey(reqDir, t.id))
      if (imLastThreadByDir.get(reqDir) === t.id) imLastThreadByDir.delete(reqDir)
      props.onApprovalChange?.()
      const next = await loadThreads(reqDir)
      if (activeId === t.id) {
        const nextId = next.find((x) => x.kind === 'idea')?.id ?? ''
        setActiveId(nextId)
        if (nextId === '') {
          setDraft('')
          setStagedFiles([])
          if (taRef.current != null) taRef.current.style.height = ''
        }
      }
    } catch (e) {
      props.toast(e instanceof Error ? e.message : '删除失败')
    } finally {
      setDeletingThreadId('')
    }
  }

  const stageUploadFiles = async (files: File[]): Promise<void> => {
    if (files.length === 0) return
    const reqDir = scopeDirRef.current
    const curTid = activeIdRef.current
    const targetUnitId = detail?.kind === 'unit' && detail.unitId != null ? detail.unitId : ''
    setUploading(true)
    const added: string[] = []
    try {
      const ck = imThreadCacheKey(reqDir, curTid)
      for (const f of files) {
        const dataUrl = await readAsDataUrl(f)
        const baseName = f.name && !isAnonymousClipboardImage(f)
          ? f.name
          : `剪贴板-${stampName()}${clipboardImageExtOf(f)}`
        const r = await apiPost<{ ok?: boolean; name?: string; bytes?: number; duplicate?: boolean; error?: string }>(
          API + '/im/upload',
          {
            project: reqDir,
            ...(curTid !== '' ? { threadId: curTid } : {}),
            name: baseName,
            data: dataUrl,
            ...(targetUnitId !== '' ? { unitId: targetUnitId } : {}),
          },
        )
        if (r.ok === true && typeof r.name === 'string' && r.name !== '') {
          if (typeof r.bytes === 'number' && Number.isFinite(r.bytes) && r.bytes > 0) {
            stagedBytesRef.current.set(r.name, r.bytes)
          }
          if (r.duplicate !== true) {
            let freshSet = imFreshUploadsByThread.get(ck)
            if (freshSet == null) {
              freshSet = new Set<string>()
              imFreshUploadsByThread.set(ck, freshSet)
            }
            freshSet.add(r.name)
          }
          added.push(r.name)
        } else {
          props.toast(r.error ?? ('上传失败：' + baseName))
        }
      }
      if (added.length > 0) {
        setStagedFiles((prev) => [...new Set([...prev, ...added])])
      }
    } catch (e) {
      props.toast(e instanceof Error ? e.message : '上传文件失败')
    } finally {
      setUploading(false)
    }
  }

  const buildImAttachmentFileUrl = (
    att: { name: string; ref?: string },
    download = false,
  ): string => {
    const reqDir = scopeDirRef.current
    const curTid = detail?.threadId || activeIdRef.current
    const qs = new URLSearchParams()
    qs.set('project', reqDir)
    if (curTid !== '') qs.set('threadId', curTid)
    qs.set('name', displayAttachFileName(att.name) || att.name)
    if (att.ref != null && att.ref !== '') qs.set('ref', att.ref)
    if (download) qs.set('download', '1')
    return API + '/im/attachment/file?' + qs.toString()
  }

  const triggerImAttachmentDownload = (att: { name: string; ref?: string }): void => {
    if (typeof document === 'undefined' || document.body == null) return
    const url = buildImAttachmentFileUrl(att, true)
    const fileName = displayAttachFileName(att.name) || 'attachment'
    const a = document.createElement('a')
    a.href = url
    a.download = fileName
    a.style.display = 'none'
    document.body.appendChild(a)
    a.click()
    a.remove()
  }

  const openOrLocateImAttachment = async (
    att: { name: string; ref?: string; bytes?: number },
    action: 'open' | 'locate',
  ): Promise<void> => {
    const reqDir = scopeDirRef.current
    const curTid = detail?.threadId || activeIdRef.current
    const cleanName = displayAttachFileName(att.name) || att.name
    const clientBridge = action === 'locate' ? hasDshmFileLocationBridge() : hasDshmFilePreviewBridge()
    try {
      const resp = await fetch(API + '/im/attachment/open', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          project: reqDir,
          ...(curTid !== '' ? { threadId: curTid } : {}),
          name: cleanName,
          ...(att.ref != null && att.ref !== '' ? { ref: att.ref } : {}),
          action,
          clientBridge,
        }),
      })
      let data: { ok?: boolean; error?: string; via?: string; path?: string } = {}
      try {
        data = (await resp.json()) as { ok?: boolean; error?: string; via?: string; path?: string }
      } catch {
        data = { ok: false, error: 'HTTP ' + String(resp.status) }
      }
      if (resp.ok && data.ok === true) {
        if (data.via === 'dshm-bridge') {
          const bridgePath = typeof data.path === 'string' ? data.path : ''
          if (action === 'open') {
            const r = invokeDshmFilePreview(bridgePath)
            if (r.ok) {
              props.toast('正在打开系统预览：' + cleanName)
            } else {
              props.toast(r.error + '，已自动开始下载：' + cleanName)
              triggerImAttachmentDownload(att)
            }
            return
          }
          const r = invokeDshmFileLocation(bridgePath)
          if (r.ok) {
            props.toast('已在系统文件管理中定位：' + cleanName)
          } else {
            props.toast(r.error)
          }
          return
        }
        props.toast(
          action === 'locate'
            ? '已在文件夹中定位：' + cleanName
            : '正在用系统程序打开：' + cleanName,
        )
        return
      }
      if (action === 'open' && resp.status === 501) {
        props.toast('当前设备不支持系统程序打开，已开始下载：' + cleanName)
        triggerImAttachmentDownload(att)
        return
      }
      props.toast(data.error ?? (action === 'locate' ? '定位附件失败' : '打开附件失败'))
    } catch (e) {
      props.toast(e instanceof Error ? e.message : (action === 'locate' ? '定位附件失败' : '打开附件失败'))
    }
  }

  const handleAttachmentPrimaryClick = (att: ImAttachmentView): void => {
    if (att.exists === false) return
    const cleanName = displayAttachFileName(att.name) || att.name
    if (isPreviewableImageExt(cleanName)) {
      setPreviewImgErr(false)
      setPreviewImg({
        name: cleanName,
        ...(att.ref != null && att.ref !== '' ? { ref: att.ref } : {}),
        ...(typeof att.bytes === 'number' && Number.isFinite(att.bytes) && att.bytes > 0 ? { bytes: att.bytes } : {}),
        url: buildImAttachmentFileUrl(att, false),
      })
      return
    }
    void openOrLocateImAttachment(att, 'open')
  }

  const removeStagedFile = (fname: string): void => {
    const reqDir = scopeDirRef.current
    const curTid = activeIdRef.current
    const ck = imThreadCacheKey(reqDir, curTid)
    setStagedFiles((prev) => prev.filter((x) => x !== fname))
    setPreviewImg((cur) => (cur != null && (cur.ref === fname || cur.name === fname) ? null : cur))
    const freshSet = imFreshUploadsByThread.get(ck)
    if (freshSet != null && freshSet.has(fname)) {
      freshSet.delete(fname)
      if (freshSet.size === 0) imFreshUploadsByThread.delete(ck)
      void apiPost<{ ok?: boolean; removed?: boolean }>(API + '/im/upload/discard', {
        project: reqDir,
        ...(curTid !== '' ? { threadId: curTid } : {}),
        name: fname,
      }).catch(() => { /* 静默清理失败不打扰编辑 */ })
    }
  }

  const handlePaste = (e: { clipboardData?: DataTransfer | null; preventDefault?: () => void }): void => {
    if (detail?.kind === 'review') return
    const pastedFiles = extractClipboardUploadFiles(e.clipboardData)
    if (pastedFiles.length > 0) {
      e.preventDefault?.()
      void stageUploadFiles(pastedFiles)
    }
  }

  const handleCompDragOver = (e: { dataTransfer?: DataTransfer | null; preventDefault?: () => void; stopPropagation?: () => void }): void => {
    const types = e.dataTransfer?.types
    const hasFiles = types != null && Array.from(types).includes('Files')
    if (!hasFiles) return
    e.preventDefault?.()
    e.stopPropagation?.()
    if (!dragOver) setDragOver(true)
  }

  const handleCompDragLeave = (e: { currentTarget?: HTMLElement | null; relatedTarget?: unknown }): void => {
    const cur = e.currentTarget
    const rel = e.relatedTarget as globalThis.Node | null
    if (cur != null && rel != null && cur.contains(rel)) return
    setDragOver(false)
  }

  const handleCompDrop = (e: { dataTransfer?: DataTransfer | null; preventDefault?: () => void; stopPropagation?: () => void }): void => {
    e.preventDefault?.()
    e.stopPropagation?.()
    setDragOver(false)
    const files = e.dataTransfer?.files != null ? Array.from(e.dataTransfer.files) : []
    if (files.length > 0) void stageUploadFiles(files)
  }

  const openLibraryQuickPicker = async (): Promise<void> => {
    if (plusPos == null && plusBtnRef.current != null && typeof window !== 'undefined') {
      const r = plusBtnRef.current.getBoundingClientRect()
      setPlusPos({
        bottom: Math.max(12, window.innerHeight - r.top + 8),
        left: Math.max(8, Math.min(r.left, window.innerWidth - 350)),
      })
    }
    setPlusOpen(false)
    setLibSearch('')
    setLibPopOpen(true)
    setLibLoading(true)
    try {
      const j = await apiGet<{
        ok?: boolean
        items?: Array<{ name: string; bytes?: number }>
        files?: Array<{ name: string; bytes?: number }>
      }>(
        API + '/unit/materials?dialog=' + encodeURIComponent(props.dir),
      )
      const rawList = Array.isArray(j.items) ? j.items : (Array.isArray(j.files) ? j.files : [])
      setLibFiles(rawList.map((f) => ({ name: String(f.name ?? ''), bytes: Number(f.bytes ?? 0) || 0 })).filter((f) => f.name !== ''))
    } catch {
      setLibFiles([])
    } finally {
      setLibLoading(false)
    }
  }

  // Prompt 183：AI 思考/运行态启用 1.2s 短轮询兜底，即使 SSE 暂断也能稳稳刷出回复与报错
  const isThinking = detail?.status === 'doing' || detail?.status === 'review'
  useEffect(() => {
    if (!isThinking || activeId === '') return
    const timer = setInterval(() => {
      const cur = activeIdRef.current
      if (cur !== '') {
        void loadMessages(cur, true)
        void loadThreads()
      }
    }, 1200)
    return () => clearInterval(timer)
  }, [isThinking, activeId])

  const handleSend = async (overrideText?: string): Promise<void> => {
    if (sending) return
    const text = (typeof overrideText === 'string' ? overrideText : draft).trim()
    const filesToSend = [...stagedFiles]
    if (text === '' && filesToSend.length === 0) return
    const reqDir = scopeDirRef.current
    let tid = activeIdRef.current
    setSending(true)
    setStreamError('')
    try {
      if (tid === '') {
        const created = await apiPost<{ ok?: boolean; thread?: ImThreadView; error?: string }>(
          API + '/im/thread/create',
          {
            project: reqDir,
            ...(selProvider !== '' ? { llmProvider: selProvider } : {}),
            ...(selModel !== '' ? { model: selModel } : {}),
            ...(selEffort !== '' ? { reasoningEffort: selEffort } : {}),
          },
        )
        if (created.ok !== true || created.thread == null) {
          const msg = created.error ?? '新建日常会话失败'
          setStreamError(msg)
          props.toast(msg)
          return
        }
        tid = created.thread.id
        const ck = imThreadCacheKey(reqDir, tid)
        if (typeof overrideText !== 'string' && draft !== '') imDraftByThread.set(ck, draft)
        if (filesToSend.length > 0) imStagedByThread.set(ck, filesToSend)
        activeIdRef.current = tid
        setTab('idea')
        setActiveId(tid)
        setMobileView('chat')
      }
      const j = await apiPost<{
        ok?: boolean
        mode?: 'note' | 'steer' | 'chat'
        steered?: boolean
        reason?: string
        error?: string
      }>(API + '/im/send', {
        project: reqDir,
        threadId: tid,
        text,
        stagedFiles: filesToSend,
        ...(selProvider !== '' ? { llmProvider: selProvider } : {}),
        ...(selModel !== '' ? { model: selModel } : {}),
        ...(selEffort !== '' ? { reasoningEffort: selEffort } : {}),
      })
      if (j.ok !== true) {
        const msg = j.error ?? '发送失败'
        setStreamError(msg)
        props.toast(msg)
        return
      }
      if (typeof overrideText !== 'string') {
        setDraft('')
        imDraftByThread.delete(imThreadCacheKey(reqDir, tid))
        if (taRef.current != null) taRef.current.style.height = ''
      }
      setStagedFiles([])
      imStagedByThread.delete(imThreadCacheKey(reqDir, tid))
      imFreshUploadsByThread.delete(imThreadCacheKey(reqDir, tid))
      imFreshUploadsByThread.delete(imThreadCacheKey(reqDir, ''))
      if (j.mode === 'note') {
        props.toast('已存入本节补充材料')
        props.onRefreshState()
      } else if (j.mode === 'steer') {
        props.toast(j.steered === true ? '已实时纠偏并同步记录到本节补充' : (j.reason ?? '已保存为本节补充说明'))
        props.onRefreshState()
      }
      props.onApprovalChange?.()
      await loadMessages(tid, true, reqDir)
      await loadThreads(reqDir)
      if (j.mode === 'chat') {
        setTimeout(() => {
          if (scopeDirRef.current === reqDir && activeIdRef.current === tid) {
            void loadMessages(tid, true, reqDir)
            void loadThreads(reqDir)
          }
        }, 450)
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : '发送失败'
      setStreamError(msg)
      props.toast(msg)
    } finally {
      setSending(false)
    }
  }

  const handleAbort = async (): Promise<void> => {
    if (aborting) return
    const reqDir = scopeDirRef.current
    const tid = activeIdRef.current
    if (tid === '') return
    setAborting(true)
    try {
      const j = await apiPost<{ ok?: boolean; error?: string }>(API + '/im/abort', {
        project: reqDir,
        threadId: tid,
      })
      if (j.ok !== true) {
        props.toast(j.error ?? '停止生成失败')
        return
      }
      setStreamError('')
      props.toast('已停止本次生成')
      await loadMessages(tid, true, reqDir)
      await loadThreads(reqDir)
    } catch (e) {
      props.toast(e instanceof Error ? e.message : '停止生成失败')
    } finally {
      setAborting(false)
    }
  }

  const saveReplyToUnitNote = async (targetUnitId: string, text: string): Promise<void> => {
    if (targetUnitId === '' || text.trim() === '' || savingNote) return
    setSavingNote(true)
    try {
      const j = await apiPost<{ ok?: boolean; error?: string }>(API + '/unit/note', {
        dialog: props.dir,
        id: targetUnitId,
        note: text.trim().slice(0, 4000),
      })
      if (j.ok !== true) {
        props.toast(j.error ?? '存入节点补充失败')
        return
      }
      const targetTitle = props.nodes.find((n) => n.id === targetUnitId)?.title ?? targetUnitId
      props.toast('已存入「' + targetTitle + '」节点补充')
      setSaveTargetMsgId('')
      props.onRefreshState()
      void loadThreads()
    } catch (e) {
      props.toast(e instanceof Error ? e.message : '存入节点补充失败')
    } finally {
      setSavingNote(false)
    }
  }

  const handleConfirmUiAction = async (
    token: string,
    decision: 'confirm' | 'cancel',
    opts?: { silentToast?: boolean; skipReload?: boolean },
  ): Promise<SerialConfirmItemOutcome> => {
    const cleanToken = token.trim()
    if (cleanToken === '' || confirmBusyMap[cleanToken]) return 'error'
    setConfirmBusyMap((prev) => ({ ...prev, [cleanToken]: true }))
    try {
      const resp = await apiPost(API + '/im/confirm-action', {
        token: cleanToken,
        decision,
        project: scopeDirRef.current,
        threadId: activeIdRef.current,
      }) as {
        ok?: boolean
        status?: 'confirmed' | 'cancelled' | 'expired' | 'error'
        message?: string
        uiAction?: ChatUiActionView
      }
      if (resp.status === 'confirmed' || resp.status === 'cancelled' || resp.status === 'expired') {
        const finalStatus = resp.status
        setConfirmLocalMap((prev) => ({
          ...prev,
          [cleanToken]: {
            status: finalStatus,
            ...(typeof resp.message === 'string' ? { message: resp.message } : {}),
            ...(resp.uiAction != null ? { uiAction: resp.uiAction } : {}),
          },
        }))
        if (!opts?.silentToast) {
          if (finalStatus === 'confirmed') {
            props.toast(resp.message || '已确认并执行完成')
          } else if (finalStatus === 'cancelled') {
            props.toast('已取消本次操作')
          } else {
            props.toast(resp.message || '该确认操作已过期，请重新发起')
          }
        }
        if (finalStatus === 'confirmed' && !opts?.skipReload) {
          props.onRefreshState()
          void loadThreads()
        }
        return finalStatus
      }
      if (!opts?.silentToast) props.toast(resp.message || '执行失败，请重试')
      return 'error'
    } catch (e) {
      if (!opts?.silentToast) props.toast('确认请求失败：' + (e instanceof Error ? e.message : String(e)))
      return 'error'
    } finally {
      setConfirmBusyMap((prev) => {
        const next = { ...prev }
        delete next[cleanToken]
        return next
      })
    }
  }

  const handleBatchConfirmUiActions = async (
    msgKey: string,
    tokens: readonly string[],
    decision: 'confirm' | 'cancel',
  ): Promise<void> => {
    if (tokens.length === 0 || batchConfirmState[msgKey] != null) return
    setBatchConfirmState((prev) => ({ ...prev, [msgKey]: { decision, done: 0, total: tokens.length } }))
    try {
      const summary = await runSerialConfirmBatch(
        tokens,
        decision,
        (tok, dec) => handleConfirmUiAction(tok, dec, { silentToast: true, skipReload: true }),
        (done, total) => {
          setBatchConfirmState((prev) => ({ ...prev, [msgKey]: { decision, done, total } }))
        },
      )
      if (decision === 'confirm') {
        if (summary.confirmed > 0) {
          props.onRefreshState()
          void loadThreads()
        }
        const failCount = summary.failed + summary.expired
        if (failCount === 0) {
          props.toast(`全部确认执行完成（共 ${summary.confirmed} 项）`)
        } else {
          props.toast(`批量确认完成：成功 ${summary.confirmed} 项，失败/已过期 ${failCount} 项，请查看各项状态`)
        }
      } else {
        const failCount = summary.failed + summary.expired
        if (failCount === 0) {
          props.toast(`已全部取消（共 ${summary.cancelled} 项）`)
        } else {
          props.toast(`批量取消完成：已取消 ${summary.cancelled} 项，其余 ${failCount} 项已过期或失败`)
        }
      }
    } finally {
      setBatchConfirmState((prev) => {
        const next = { ...prev }
        delete next[msgKey]
        return next
      })
    }
  }

  const clearAlertAndRerun = async (unitId: string): Promise<void> => {
    try {
      await apiPost(API + '/im/alert/clear', { project: props.dir, unitId })
    } catch { /* 清理失败仍允许触发重跑 */ }
    props.onRerunUnit(unitId)
    props.toast('已清理告警并提交重跑')
    void loadThreads()
    if (activeId !== '') void loadMessages(activeId, true)
  }

  const togglePlusMenu = (): void => {
    if (plusOpen) {
      setPlusOpen(false)
      return
    }
    const btn = plusBtnRef.current
    if (btn != null && typeof window !== 'undefined') {
      const r = btn.getBoundingClientRect()
      setPlusPos({
        bottom: Math.max(12, window.innerHeight - r.top + 8),
        left: Math.max(8, Math.min(r.left, window.innerWidth - 200)),
      })
    }
    setLibPopOpen(false)
    setPlusOpen(true)
  }

  const statusText = useMemo(() => {
    const st = detail?.status ?? activeThread?.status ?? 'idle'
    const alert = detail?.diagCard ?? activeThread?.alert ?? null
    if (alert != null && alert.shouldAbort === true) return { text: '哨兵止损', cls: 'is-alert' }
    if (st === 'doing') return { text: '生成中', cls: 'is-run' }
    if (st === 'review') return { text: 'AI审查中', cls: 'is-run' }
    if (alert != null) return { text: '异常提示', cls: '' }
    if (st === 'pending') return { text: '待生成', cls: '' }
    return { text: '', cls: '' }
  }, [detail, activeThread])

  // Prompt 181 / Prompt 194：监听窗口尺寸变化，实时重新钳制自定义尺寸与偏移，保证绝不侵入顶部 48px 安全区或超出可视区
  useEffect(() => {
    if (typeof window === 'undefined') return
    const onWinResize = (): void => {
      const nextVp = getImViewport()
      setVp(nextVp)
      if (dockedRight) {
        if (nextVp.w <= IM_MOBILE_BP) {
          preDockModalSnapRef.current = null
          setDockedRight(false)
          setDockedUnitId('')
          onDockLayoutChangeRef.current?.({ active: false, width: 0 })
          return
        }
        const box = computeImDockBox(nextVp, customSize?.w)
        setCustomSize({ w: box.w, h: box.h })
        setOffset({ x: box.offsetX, y: box.offsetY })
        onDockLayoutChangeRef.current?.({ active: true, width: box.workbenchReserveW })
        return
      }
      setOffset((cur) => {
        if (cur.x === 0 && cur.y === 0) return cur
        const availH = Math.max(280, nextVp.h - IM_MODAL_TOP_SAFE - IM_MODAL_MARGIN)
        const w = customSize != null
          ? clampImModalSize(customSize, nextVp.w, nextVp.h, IM_MODAL_MIN_W).w
          : Math.min(1220, Math.round(nextVp.w * 0.92))
        const h = customSize != null
          ? clampImModalSize(customSize, nextVp.w, nextVp.h, IM_MODAL_MIN_W).h
          : Math.min(840, availH, Math.round(nextVp.h * 0.88))
        return clampImModalOffset(cur, w, h, nextVp.w, nextVp.h)
      })
    }
    window.addEventListener('resize', onWinResize)
    window.addEventListener('orientationchange', onWinResize)
    return () => {
      window.removeEventListener('resize', onWinResize)
      window.removeEventListener('orientationchange', onWinResize)
    }
  }, [customSize, dockedRight])

  const isDesktop = vp.w > IM_MOBILE_BP
  const isPinnedActive = isDesktop && pinnedWindow
  const exitDockMode = (opts?: { restoreModal?: boolean }): void => {
    const wasDocked = dockedRight || dockedUnitId !== ''
    const snap = preDockModalSnapRef.current
    preDockModalSnapRef.current = null
    setDockedRight(false)
    setDockedUnitId('')
    if (opts?.restoreModal !== false && snap != null) {
      setCustomSize(snap.customSize)
      setOffset(snap.offset)
      setPinnedWindow(snap.pinnedWindow)
      setMaximized(snap.maximized)
    }
    if (wasDocked || snap != null) {
      onDockLayoutChangeRef.current?.({ active: false, width: 0 })
    }
  }
  const handleModalClose = (): void => {
    exitDockMode({ restoreModal: false })
    props.onClose()
  }
  handleModalCloseRef.current = handleModalClose
  const togglePinnedWindow = (): void => {
    const next = !pinnedWindow
    if (!next && dockedRight) {
      exitDockMode({ restoreModal: true })
      setPinnedWindow(false)
      saveModalPinned(false)
      return
    }
    setPinnedWindow(next)
    saveModalPinned(next)
  }
  const toggleMaximized = (): void => {
    const next = !maximized
    if (next && dockedRight) {
      exitDockMode({ restoreModal: false })
    }
    setMaximized(next)
  }
  const activeMinW = dockedRight ? 380 : IM_MODAL_MIN_W
  const availH = Math.max(280, vp.h - IM_MODAL_TOP_SAFE - IM_MODAL_MARGIN)
  const clampedCustom = customSize != null ? clampImModalSize(customSize, vp.w, vp.h, activeMinW) : null
  const effectiveW = maximized
    ? Math.min(1560, Math.round(vp.w * 0.96))
    : (clampedCustom?.w ?? Math.min(1220, Math.round(vp.w * 0.92)))
  const effectiveH = maximized
    ? availH
    : (clampedCustom?.h ?? Math.min(840, availH, Math.round(vp.h * 0.88)))
  const clampedOffset = (!isDesktop || maximized)
    ? { x: 0, y: 0 }
    : clampImModalOffset(offset, effectiveW, effectiveH, vp.w, vp.h)
  const isCompactDock = isDesktop && !maximized && effectiveW < 620
  const isNarrowModal = isDesktop && !maximized && effectiveW < IM_MODAL_NARROW_W
  const canDesktopResize = isDesktop && !maximized

  const focusAndDockUnit = (uid: string): void => {
    if (!isDesktop) {
      props.onFocusUnit(uid, false)
      return
    }
    if (!dockedRight && preDockModalSnapRef.current == null) {
      preDockModalSnapRef.current = {
        customSize: customSize != null ? { ...customSize } : null,
        offset: { ...offset },
        pinnedWindow,
        maximized,
      }
    }
    props.onFocusUnit(uid, true)
    const box = computeImDockBox(vp, dockedRight ? effectiveW : undefined)
    setPinnedWindow(true)
    setMaximized(false)
    setDockedRight(true)
    setDockedUnitId(uid)
    setCustomSize({ w: box.w, h: box.h })
    setOffset({ x: box.offsetX, y: box.offsetY })
    setMobileView('chat')
    onDockLayoutChangeRef.current?.({ active: true, width: box.workbenchReserveW })
  }

  /**
   * Prompt 253：统一分发消息气泡内 uiActions 按钮点击：
   *  - 同项目 open_unit：先刷新正文/版本，再复用 focusAndDockUnit（桌面右贴边分栏，移动自动收起）；
   *  - 跨项目/首页 open_unit：先切项目并传 startUnitId，移动端自动收起，桌面端进入右贴边分栏并同步右侧留白；
   *  - open_project / open_deliverable / open_view / open_manager：执行跳转，移动端或未钉住模态态自动收起防遮挡。
   */
  const triggerUiAction = (act: ChatUiActionView): void => {
    if (act.kind === 'open_unit' && (act.unitId ?? '').trim() !== '') {
      const uid = act.unitId!.trim()
      const actProj = (act.project ?? '').trim()
      const sameProject = !props.isHome && (actProj === '' || isSameProjectDir(actProj, props.dir))
      if (sameProject) {
        props.onRefreshState()
        focusAndDockUnit(uid)
        return
      }
      props.onUiAction?.(act)
      if (!isDesktop) {
        props.onClose()
        return
      }
      if (!dockedRight && preDockModalSnapRef.current == null) {
        preDockModalSnapRef.current = {
          customSize: customSize != null ? { ...customSize } : null,
          offset: { ...offset },
          pinnedWindow,
          maximized,
        }
      }
      const box = computeImDockBox(vp, dockedRight ? effectiveW : undefined)
      preserveDockOnNextScopeRef.current = { unitId: uid, width: box.workbenchReserveW }
      setPinnedWindow(true)
      setMaximized(false)
      setDockedRight(true)
      setDockedUnitId(uid)
      setCustomSize({ w: box.w, h: box.h })
      setOffset({ x: box.offsetX, y: box.offsetY })
      setMobileView('chat')
      onDockLayoutChangeRef.current?.({ active: true, width: box.workbenchReserveW })
      return
    }
    props.onUiAction?.(act)
    if (
      act.kind === 'open_project'
      || act.kind === 'open_deliverable'
      || act.kind === 'open_view'
      || act.kind === 'open_manager'
    ) {
      if (!isDesktop || !pinnedWindow) {
        props.onClose()
      }
    }
  }

  const onResizePointerDown = (dir: ImResizeDir) => (e: {
    pointerId: number
    pointerType?: string
    button?: number
    clientX: number
    clientY: number
    currentTarget: HTMLElement
    preventDefault(): void
    stopPropagation(): void
  }): void => {
    if (!canDesktopResize) return
    if (e.pointerType === 'mouse' && e.button !== 0) return
    e.preventDefault()
    e.stopPropagation()
    maskDownRef.current = false
    const rect = modalRef.current?.getBoundingClientRect()
    const startW = Math.round(rect?.width ?? effectiveW)
    const startH = Math.round(rect?.height ?? effectiveH)
    try { e.currentTarget.setPointerCapture?.(e.pointerId) } catch { /* 静默兼容 */ }
    resizeStateRef.current = {
      dir,
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      startW,
      startH,
      startOx: clampedOffset.x,
      startOy: clampedOffset.y,
      curW: startW,
      curH: startH,
      changed: false,
    }
    setInteracting(true)
  }

  const onResizePointerMove = (e: { pointerId: number; clientX: number; clientY: number }): void => {
    const st = resizeStateRef.current
    if (st == null || st.pointerId !== e.pointerId) return
    const curVp = getImViewport()
    const maxW = Math.max(320, curVp.w - IM_MODAL_MARGIN * 2)
    const dockMaxW = dockedRight ? Math.max(400, Math.min(maxW, Math.round(curVp.w * 0.65))) : maxW
    const maxH = Math.max(280, curVp.h - IM_MODAL_TOP_SAFE - IM_MODAL_MARGIN)
    const minW = Math.min(dockedRight ? 380 : IM_MODAL_MIN_W, dockMaxW)
    const minH = Math.min(IM_MODAL_MIN_H, maxH)
    const dx = e.clientX - st.startX
    const dy = e.clientY - st.startY

    const centerY = IM_MODAL_TOP_SAFE + maxH / 2
    const startLeft = curVp.w / 2 + st.startOx - st.startW / 2
    const startRight = curVp.w / 2 + st.startOx + st.startW / 2
    const startTop = centerY + st.startOy - st.startH / 2
    const startBottom = centerY + st.startOy + st.startH / 2

    let nextW = st.startW
    let nextH = st.startH
    let nextOx = st.startOx
    let nextOy = st.startOy

    if (st.dir.includes('e')) {
      const limW = Math.min(dockMaxW, Math.max(minW, curVp.w - IM_MODAL_MARGIN - startLeft))
      nextW = Math.round(Math.min(limW, Math.max(minW, st.startW + dx)))
      nextOx = st.startOx + (nextW - st.startW) / 2
    } else if (st.dir.includes('w')) {
      const limW = Math.min(dockMaxW, Math.max(minW, startRight - IM_MODAL_MARGIN))
      nextW = Math.round(Math.min(limW, Math.max(minW, st.startW - dx)))
      nextOx = st.startOx - (nextW - st.startW) / 2
    }

    if (st.dir.includes('s')) {
      const limH = Math.min(maxH, Math.max(minH, curVp.h - IM_MODAL_MARGIN - startTop))
      nextH = Math.round(Math.min(limH, Math.max(minH, st.startH + dy)))
      nextOy = st.startOy + (nextH - st.startH) / 2
    } else if (st.dir.includes('n')) {
      const limH = Math.min(maxH, Math.max(minH, startBottom - IM_MODAL_TOP_SAFE))
      nextH = Math.round(Math.min(limH, Math.max(minH, st.startH - dy)))
      nextOy = st.startOy - (nextH - st.startH) / 2
    }

    st.curW = nextW
    st.curH = nextH
    if (nextW !== st.startW || nextH !== st.startH) st.changed = true
    setCustomSize({ w: nextW, h: nextH })
    setOffset(clampImModalOffset({ x: nextOx, y: nextOy }, nextW, nextH, curVp.w, curVp.h))
    if (dockedRight && curVp.w > IM_MOBILE_BP) {
      onDockLayoutChangeRef.current?.({ active: true, width: nextW + 16 })
    }
  }

  const onResizePointerUp = (e: { pointerId: number; currentTarget: HTMLElement }): void => {
    const st = resizeStateRef.current
    if (st == null || st.pointerId !== e.pointerId) return
    resizeStateRef.current = null
    try { e.currentTarget.releasePointerCapture?.(e.pointerId) } catch { /* 静默兼容 */ }
    setInteracting(false)
    maskDownRef.current = false
    if (st.changed && !dockedRight) saveModalSize({ w: st.curW, h: st.curH })
  }

  const onHeaderPointerDown = (e: {
    pointerId: number
    pointerType?: string
    button?: number
    clientX: number
    clientY: number
    target: unknown
    currentTarget: HTMLElement
  }): void => {
    if (!canDesktopResize) return
    if (e.pointerType === 'mouse' && e.button !== 0) return
    const tgt = e.target as HTMLElement | null
    if (tgt != null && typeof tgt.closest === 'function' && tgt.closest('button,a,input,select,textarea') != null) return
    maskDownRef.current = false
    const rect = modalRef.current?.getBoundingClientRect()
    try { e.currentTarget.setPointerCapture?.(e.pointerId) } catch { /* 静默兼容 */ }
    moveStateRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      startOx: clampedOffset.x,
      startOy: clampedOffset.y,
      curW: Math.round(rect?.width ?? effectiveW),
      curH: Math.round(rect?.height ?? effectiveH),
      moved: false,
    }
  }

  const onHeaderPointerMove = (e: { pointerId: number; clientX: number; clientY: number }): void => {
    const st = moveStateRef.current
    if (st == null || st.pointerId !== e.pointerId) return
    const dx = e.clientX - st.startX
    const dy = e.clientY - st.startY
    if (!st.moved) {
      if (Math.hypot(dx, dy) < 3) return
      st.moved = true
      setInteracting(true)
    }
    const curVp = getImViewport()
    setOffset(clampImModalOffset({ x: st.startOx + dx, y: st.startOy + dy }, st.curW, st.curH, curVp.w, curVp.h))
  }

  const onHeaderPointerUp = (e: { pointerId: number; currentTarget: HTMLElement }): void => {
    const st = moveStateRef.current
    if (st == null || st.pointerId !== e.pointerId) return
    moveStateRef.current = null
    try { e.currentTarget.releasePointerCapture?.(e.pointerId) } catch { /* 静默兼容 */ }
    if (st.moved) setInteracting(false)
    maskDownRef.current = false
  }

  const onHeaderDoubleClick = (e: { target: unknown }): void => {
    if (!isDesktop) return
    const tgt = e.target as HTMLElement | null
    if (tgt != null && typeof tgt.closest === 'function' && tgt.closest('button,a,input,select,textarea') != null) return
    toggleMaximized()
  }

  const isReviewView = detail?.kind === 'review'
  const isGlobalActive = isGlobalImThreadId(activeId) || detail?.scope === HOME_IM_SCOPE || activeThread?.scope === HOME_IM_SCOPE
  const canRenameActive = detail?.kind === 'idea'
  const sendActionLabel = detail?.mode === 'doing'
    ? '实时纠偏'
    : detail?.mode === 'pending'
      ? '存入补充'
      : '发送'
  const showStopBtn = !isReviewView
    && detail != null
    && detail.status === 'doing'
    && (detail.kind === 'idea' || detail.mode === 'chat')
  const canSend = !showStopBtn && !isReviewView && !sending && !uploading && (draft.trim() !== '' || stagedFiles.length > 0)

  // 底部极简单行指标栏（无数据时完全不渲染）
  const metrics = detail?.metrics ?? null
  const showTurnStep = metrics != null && (metrics.turns > 0 || metrics.steps > 0)
  const showTokens = metrics != null && metrics.totalTokens > 0
  const showHighContextHint = shouldShowHighContextHint(detail)
  const showUnitMat = detail?.kind === 'unit' && ((detail.attachmentsCount ?? 0) > 0 || (detail.notesCount ?? 0) > 0)
  const hasAnyMetric = showTurnStep || showTokens || showUnitMat

  const plusPortal = plusOpen && plusPos != null && typeof document !== 'undefined' && document.body != null
    ? createPortal(
      h('div', {
        ref: plusMenuRef,
        className: 'sw-im-portal',
        role: 'menu',
        style: { bottom: String(plusPos.bottom) + 'px', left: String(plusPos.left) + 'px' },
      },
        h('button', {
          type: 'button',
          role: 'menuitem',
          className: 'sw-im-portal-item',
          onClick: () => { void openLibraryQuickPicker() },
        },
          imSvg(['M13 7.5L7.3 13.2a3.2 3.2 0 0 1-4.5-4.5l6.2-6.2a2.1 2.1 0 0 1 3 3L6.2 11.3a1.1 1.1 0 0 1-1.5-1.5l5.4-5.4'], 14),
          '关联项目附件',
        ),
        h('button', {
          type: 'button',
          role: 'menuitem',
          className: 'sw-im-portal-item',
          onClick: () => {
            setPlusOpen(false)
            fileInputRef.current?.click()
          },
        },
          imSvg(['M8 11V3.5', 'M5 6.5L8 3.5l3 3', 'M3 12.5h10'], 14),
          '上传图片或文件',
        ),
        detail?.kind === 'unit' && detail.mode === 'pending' && detail.unitId != null
          ? h('button', {
            type: 'button',
            role: 'menuitem',
            className: 'sw-im-portal-item',
            onClick: () => {
              const uid = detail.unitId!
              setPlusOpen(false)
              props.onRunUnit(uid)
              props.toast('已提交生成本节')
            },
          },
            imSvg(['M5 3.5l8 4.5-8 4.5z'], 14),
            '立即生成本节',
          )
          : null,
      ),
      document.body,
    )
    : null

  const filteredLibFiles = useMemo(() => {
    const q = libSearch.trim().toLowerCase()
    if (q === '') return libFiles
    return libFiles.filter((f) => f.name.toLowerCase().includes(q))
  }, [libFiles, libSearch])

  const libPortal = libPopOpen && plusPos != null && typeof document !== 'undefined' && document.body != null
    ? createPortal(
      h('div', {
        ref: libPopRef,
        className: 'sw-im-libpop',
        style: { bottom: String(plusPos.bottom) + 'px', left: String(plusPos.left) + 'px' },
      },
        h('div', { className: 'sw-im-libpop-hd' },
          h('span', null, '关联项目附件'),
          h('button', {
            type: 'button',
            className: 'sw-im-hd-x',
            onClick: () => setLibPopOpen(false),
            'aria-label': '关闭',
          }, '×'),
        ),
        h('div', { className: 'sw-im-libpop-srch' },
          h('input', {
            type: 'text',
            value: libSearch,
            placeholder: '搜索项目素材…',
            'aria-label': '搜索项目素材',
            onInput: (e: { target: { value: string } }) => setLibSearch(e.target.value),
          }),
        ),
        h('div', { className: 'sw-im-libpop-list' },
          libLoading
            ? h('div', { className: 'sw-im-empty' }, '正在加载素材库…')
            : filteredLibFiles.length === 0
              ? h('div', { className: 'sw-im-empty' }, libFiles.length === 0 ? '素材库暂无文件' : '未找到匹配素材')
              : filteredLibFiles.map((f) => {
                const checked = stagedFiles.includes(f.name)
                return h('label', { key: f.name, className: 'sw-im-libpop-row' },
                  h('input', {
                    type: 'checkbox',
                    checked,
                    onChange: () => {
                      if (f.bytes > 0) stagedBytesRef.current.set(f.name, f.bytes)
                      setStagedFiles((prev) => (
                        prev.includes(f.name) ? prev.filter((x) => x !== f.name) : [...prev, f.name]
                      ))
                    },
                  }),
                  h('span', { title: f.name }, f.name),
                )
              }),
        ),
      ),
      document.body,
    )
    : null

  const imgLightboxPortal = previewImg != null && typeof document !== 'undefined' && document.body != null
    ? createPortal(
      h('div', {
        className: 'sw-im-imgbox',
        role: 'dialog',
        'aria-modal': 'true',
        'aria-label': '图片预览：' + previewImg.name,
        onClick: (e: { target: unknown; currentTarget: unknown }) => {
          if (e.target === e.currentTarget) setPreviewImg(null)
        },
      },
        h('div', {
          className: 'sw-im-imgbox-bar',
          onClick: (e: { stopPropagation?: () => void }) => e.stopPropagation?.(),
        },
          h('div', { className: 'sw-im-imgbox-meta' },
            h('span', { className: 'sw-im-imgbox-name', title: previewImg.name }, previewImg.name),
            fmtAttachBytes(previewImg.bytes) !== ''
              ? h('span', { className: 'sw-im-imgbox-size' }, fmtAttachBytes(previewImg.bytes))
              : null,
          ),
          h('div', { className: 'sw-im-imgbox-acts' },
            h('button', {
              type: 'button',
              className: 'sw-im-imgbox-btn',
              onClick: () => { void openOrLocateImAttachment(previewImg, 'open') },
            }, '系统打开'),
            h('button', {
              type: 'button',
              className: 'sw-im-imgbox-btn',
              onClick: () => { void openOrLocateImAttachment(previewImg, 'locate') },
            }, '定位'),
            h('button', {
              type: 'button',
              className: 'sw-im-imgbox-btn',
              onClick: () => { triggerImAttachmentDownload(previewImg) },
            }, '下载'),
            h('button', {
              type: 'button',
              className: 'sw-im-imgbox-btn is-close',
              onClick: () => setPreviewImg(null),
            }, '关闭'),
          ),
        ),
        h('div', {
          className: 'sw-im-imgbox-stage',
          onClick: (e: { target: unknown; currentTarget: unknown }) => {
            if (e.target === e.currentTarget) setPreviewImg(null)
          },
        },
          previewImgErr
            ? h('div', {
              className: 'sw-im-imgbox-err',
              onClick: (e: { stopPropagation?: () => void }) => e.stopPropagation?.(),
            }, '图片预览加载失败，可点击上方「系统打开」或「下载」查看')
            : h('img', {
              className: 'sw-im-imgbox-img',
              src: previewImg.url,
              alt: previewImg.name,
              onClick: (e: { stopPropagation?: () => void }) => e.stopPropagation?.(),
              onError: () => setPreviewImgErr(true),
            }),
        ),
      ),
      document.body,
    )
    : null

  const modalInlineStyle = useMemo((): Record<string, string> | undefined => {
    if (!isDesktop || maximized) return undefined
    const s: Record<string, string> = {}
    if (clampedCustom != null) {
      s.width = `${clampedCustom.w}px`
      s.height = `${clampedCustom.h}px`
    }
    if (clampedOffset.x !== 0 || clampedOffset.y !== 0) {
      s.transform = `translate3d(${clampedOffset.x}px, ${clampedOffset.y}px, 0)`
    }
    return Object.keys(s).length > 0 ? s : undefined
  }, [isDesktop, maximized, clampedCustom, clampedOffset])

  const modalNode = h('div', {
    className: 'sw-im-mask' + (isPinnedActive ? ' is-pinned' : ''),
    onMouseDown: (e: { target: unknown; currentTarget: unknown }) => {
      maskDownRef.current = !isPinnedActive && !interacting && e.target === e.currentTarget
    },
    onClick: (e: { target: unknown; currentTarget: unknown }) => {
      const hit = !isPinnedActive && !interacting && maskDownRef.current && e.target === e.currentTarget
      maskDownRef.current = false
      if (hit) handleModalClose()
    },
  },
    h('div', {
      ref: modalRef,
      className: 'sw-im-modal'
        + (maximized ? ' is-max' : '')
        + (interacting ? ' is-interacting' : '')
        + (isNarrowModal ? ' is-narrow' : '')
        + (isCompactDock ? ' is-compact-dock' : '')
        + (mobileView === 'chat' ? ' is-chat' : ''),
      style: modalInlineStyle,
      role: 'dialog',
      'aria-modal': !isPinnedActive,
      'aria-label': '工作台助手',
      onClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
    },
      /* 桌面/平板非最大化态 8 向隐形缩放热区 */
      canDesktopResize
        ? IM_RESIZE_DIRS.map((dir) => h('div', {
          key: 'rz-' + dir,
          className: 'sw-im-rz sw-im-rz-' + dir,
          'aria-hidden': 'true',
          onPointerDown: onResizePointerDown(dir),
          onPointerMove: onResizePointerMove,
          onPointerUp: onResizePointerUp,
          onPointerCancel: onResizePointerUp,
        }))
        : null,
      /* 左侧对话栏（272px，#f8fafc） */
      h('aside', { className: 'sw-im-side' },
        /* Prompt 248 + 项目下拉切换：侧栏顶部作用域标识（支持直接下拉切换首页全局或任意项目） */
        (() => {
          const fallbackProj = props.dir.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || '当前项目'
          const curProjName = (props.projectName ?? '').trim() || fallbackProj
          const label = isHomeDir
            ? '首页 · 全局日常会话'
            : `项目 · ${curProjName}`
          const canSwitch = typeof props.onSwitchScope === 'function'
          if (!canSwitch) {
            return h('div', {
              className: 'sw-im-ctxbar' + (isHomeDir ? ' is-home' : ' is-proj'),
              title: label,
            },
              h('span', { className: 'sw-im-ctxbar-txt' }, label),
            )
          }
          const rawList = Array.isArray(props.projects) ? props.projects : []
          const seen = new Set<string>()
          const projList: Array<{ dir: string; name: string }> = []
          for (const item of rawList) {
            if (!item || typeof item.dir !== 'string' || item.dir === '' || seen.has(item.dir)) continue
            seen.add(item.dir)
            projList.push({ dir: item.dir, name: (item.name || '').trim() || item.dir.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || item.dir })
          }
          if (!isHomeDir && props.dir !== '' && !seen.has(props.dir)) {
            projList.unshift({ dir: props.dir, name: curProjName })
          }
          const q = scopeFilter.trim().toLowerCase()
          const filteredProjs = q === '' ? projList : projList.filter((item) => item.name.toLowerCase().includes(q) || item.dir.toLowerCase().includes(q))
          const pickScope = (nextDir: string, nextName?: string): void => {
            setScopeMenuOpen(false)
            setScopeFilter('')
            if (nextDir === scopeDir) return
            props.onSwitchScope?.(nextDir, nextName)
          }
          return h('div', { className: 'sw-im-ctxwrap', ref: scopeWrapRef },
            h('button', {
              type: 'button',
              className: 'sw-im-ctxbar is-switchable' + (isHomeDir ? ' is-home' : ' is-proj') + (scopeMenuOpen ? ' is-open' : ''),
              title: label + '（点击切换项目或首页会话）',
              'aria-haspopup': 'listbox',
              'aria-expanded': scopeMenuOpen,
              onClick: () => {
                setScopeMenuOpen((v) => {
                  const next = !v
                  if (next) setScopeFilter('')
                  return next
                })
              },
            },
              h('span', { className: 'sw-im-ctxbar-txt' }, label),
              h('span', { className: 'sw-im-ctxbar-caret', 'aria-hidden': 'true' }, '▾'),
            ),
            scopeMenuOpen
              ? h('div', { className: 'sw-im-ctxmenu', role: 'listbox', 'aria-label': '切换项目会话' },
                projList.length >= 6
                  ? h('div', { className: 'sw-im-ctxsearch-wrap' },
                    h('input', {
                      type: 'text',
                      className: 'sw-im-ctxsearch',
                      placeholder: '筛选项目名称…',
                      value: scopeFilter,
                      autoFocus: true,
                      onInput: (e: { target: { value: string } }) => setScopeFilter(e.target.value),
                    }),
                  )
                  : null,
                h('div', { className: 'sw-im-ctxlist' },
                  q === '' || '首页全局日常会话'.includes(q)
                    ? h('button', {
                      type: 'button',
                      role: 'option',
                      'aria-selected': isHomeDir,
                      className: 'sw-im-ctxopt is-home' + (isHomeDir ? ' on' : ''),
                      onClick: () => pickScope(HOME_IM_SCOPE),
                    },
                      h('span', { className: 'sw-im-ctxopt-name' }, '首页 · 全局日常会话'),
                      isHomeDir ? h('span', { className: 'sw-im-ctxopt-chk', 'aria-hidden': 'true' }, '✓') : null,
                    )
                    : null,
                  projList.length > 0
                    ? h('div', { className: 'sw-im-ctxsep' }, `项目（${filteredProjs.length}）`)
                    : null,
                  filteredProjs.length === 0 && projList.length > 0
                    ? h('div', { className: 'sw-im-ctxempty' }, '无匹配项目')
                    : filteredProjs.map((proj) => {
                      const active = !isHomeDir && proj.dir === scopeDir
                      return h('button', {
                        key: proj.dir,
                        type: 'button',
                        role: 'option',
                        'aria-selected': active,
                        className: 'sw-im-ctxopt is-proj' + (active ? ' on' : ''),
                        title: proj.name,
                        onClick: () => pickScope(proj.dir, proj.name),
                      },
                        h('span', { className: 'sw-im-ctxopt-name' }, proj.name),
                        active ? h('span', { className: 'sw-im-ctxopt-chk', 'aria-hidden': 'true' }, '✓') : null,
                      )
                    }),
                ),
              )
              : null,
          )
        })(),
        h('div', { className: 'sw-im-side-top' },
          h('div', { className: 'sw-im-search-wrap' },
            h('span', { className: 'sw-im-search-ico' },
              imSvg(['M7.2 12a4.8 4.8 0 1 1 0-9.6 4.8 4.8 0 0 1 0 9.6z', 'M13.5 13.5l-2.9-2.9'], 13),
            ),
            h('input', {
              className: 'sw-im-search',
              value: search,
              placeholder: isHomeDir ? '搜索日常会话' : (tab === 'unit' ? '搜索节点会话' : '搜索日常会话'),
              'aria-label': isHomeDir ? '搜索日常会话' : '搜索当前分类会话',
              onInput: (e: { target: { value: string } }) => setSearch(e.target.value),
            }),
          ),
          h('button', {
            type: 'button',
            className: 'sw-im-newbtn',
            title: '新建日常会话',
            'aria-label': '新建日常会话',
            onClick: () => { void createNewIdea() },
          }, '+'),
        ),
        h('div', { className: 'sw-im-seg-wrap' },
          h('div', {
            className: 'sw-im-seg' + (isHomeDir ? ' is-two' : ''),
            role: 'tablist',
            'aria-label': '会话分类',
          },
            h('button', {
              type: 'button',
              role: 'tab',
              'aria-selected': tab === 'idea',
              className: tab === 'idea' ? 'on' : '',
              onClick: () => setTab('idea'),
            }, '日常会话'),
            !isHomeDir
              ? h('button', {
                type: 'button',
                role: 'tab',
                'aria-selected': tab === 'unit',
                className: tab === 'unit' ? 'on' : '',
                onClick: () => setTab('unit'),
              }, '节点会话')
              : null,
            h('button', {
              type: 'button',
              role: 'tab',
              'aria-selected': tab === 'running',
              className: tab === 'running' ? 'on' : '',
              onClick: () => setTab('running'),
            },
              '运行中',
              counts.running > 0
                ? h('span', { className: 'sw-im-seg-cnt' + (hasCriticalAlert ? ' is-alert' : '') }, String(counts.running))
                : null,
            ),
          ),
        ),
        h('div', { className: 'sw-im-list', role: 'listbox', 'aria-label': '会话列表' },
          filteredThreads.length === 0
            ? h('div', { className: 'sw-im-empty' },
              tab === 'idea' && search.trim() === ''
                ? [
                  h('span', { key: 't' }, '暂无日常会话'),
                  h('button', {
                    key: 'b',
                    type: 'button',
                    className: 'sw-im-empty-btn',
                    onClick: () => { void createNewIdea() },
                  }, '+ 新建日常会话'),
                ]
                : filteredResult.otherUnitHits > 0
                  ? [
                    h('span', { key: 't' }, '当前分类无匹配结果'),
                    h('button', {
                      key: 'sw-u',
                      type: 'button',
                      className: 'sw-im-empty-btn',
                      onClick: () => setTab('unit'),
                    }, `节点会话中有 ${filteredResult.otherUnitHits} 条匹配，点击切换查看`),
                  ]
                  : filteredResult.otherIdeaHits > 0
                    ? [
                      h('span', { key: 't' }, '当前分类无匹配结果'),
                      h('button', {
                        key: 'sw-i',
                        type: 'button',
                        className: 'sw-im-empty-btn',
                        onClick: () => setTab('idea'),
                      }, `日常会话中有 ${filteredResult.otherIdeaHits} 条匹配，点击切换查看`),
                    ]
                    : (tab === 'running'
                      ? (isHomeDir ? '当前没有运行中的日常会话' : '当前没有运行中或告警会话')
                      : (tab === 'unit'
                        ? (search.trim() === '' ? '暂无节点会话（派工生成或从工作台节点打开会话后显示）' : '暂无匹配节点会话')
                        : '暂无匹配会话')),
            )
            : filteredThreads.map((t) => {
              if (t.kind === 'idea' && confirmDeleteId === t.id) {
                const isDeleting = deletingThreadId === t.id
                return h('div', {
                  key: t.id,
                  ref: confirmDelRef,
                  role: 'alertdialog',
                  'aria-label': '确认删除此对话',
                  className: 'sw-im-item is-confirm-del',
                  onClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
                },
                  h('span', { className: 'sw-im-delconf-txt' }, '删除此对话？'),
                  h('div', { className: 'sw-im-delconf-acts' },
                    h('button', {
                      type: 'button',
                      className: 'sw-im-delconf-cancel',
                      disabled: isDeleting,
                      onClick: (e: { stopPropagation(): void }) => {
                        e.stopPropagation()
                        setConfirmDeleteId('')
                      },
                    }, '取消'),
                    h('button', {
                      type: 'button',
                      className: 'sw-im-delconf-ok',
                      disabled: isDeleting,
                      onClick: (e: { stopPropagation(): void }) => {
                        e.stopPropagation()
                        void deleteIdea(t)
                      },
                    }, isDeleting ? '删除中…' : '确认删除'),
                  ),
                )
              }
              const isSelected = activeId === t.id || (t.unitId != null && activeId === 'review:' + t.unitId)
              const dotCls = t.alert != null && t.alert.shouldAbort === true
                ? 'is-alert'
                : (t.status === 'doing' || t.status === 'review')
                  ? 'is-run'
                  : (t.notesCount > 0 || t.lastPreview !== '')
                    ? 'is-unread'
                    : 'is-idle'
              const subText = t.alert != null && t.alert.shouldAbort === true
                ? t.alert.summary
                : (t.livePhase !== ''
                  ? t.livePhase
                  : (t.lastPreview !== ''
                    ? t.lastPreview
                    : (t.kind === 'idea' ? '点击开始日常会话' : (t.status === 'pending' ? '待生成 · 可提前补充要求' : '点击查看会话'))))
              return h('div', {
                key: t.id,
                role: 'option',
                tabIndex: 0,
                'aria-selected': isSelected,
                className: 'sw-im-item' + (isSelected ? ' on' : ''),
                onClick: () => {
                  setConfirmDeleteId('')
                  setActiveId(t.id)
                  setStreamError('')
                  setMobileView('chat')
                },
                onKeyDown: (e: { key: string; preventDefault(): void }) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault()
                    setConfirmDeleteId('')
                    setActiveId(t.id)
                    setStreamError('')
                    setMobileView('chat')
                  }
                },
              },
                h('span', { className: 'sw-im-dot ' + dotCls, 'aria-hidden': 'true' }),
                h('div', { className: 'sw-im-item-body' },
                  h('div', { className: 'sw-im-item-r1' },
                    h('span', { className: 'sw-im-item-t', title: t.title }, t.title),
                    t.updatedAt !== '' ? h('span', { className: 'sw-im-item-time' }, fmtShortTime(t.updatedAt)) : null,
                  ),
                  h('div', { className: 'sw-im-item-sub' + (t.alert?.shouldAbort === true ? ' is-alert' : ''), title: subText },
                    tab === 'running' && !isHomeDir
                      ? h('span', { className: 'sw-im-kindtag' }, t.kind === 'idea' ? '日常' : '节点')
                      : null,
                    subText,
                  ),
                ),
                t.kind === 'idea'
                  ? h('button', {
                    type: 'button',
                    className: 'sw-im-item-del',
                    title: '删除这条日常会话',
                    'aria-label': '删除这条日常会话',
                    onClick: (e: { stopPropagation(): void }) => {
                      e.stopPropagation()
                      setConfirmDeleteId(t.id)
                    },
                  }, '×')
                  : null,
              )
            }),
        ),
      ),

      /* 右侧聊天区（纯白 #fff） */
      h('section', { className: 'sw-im-main' },
        /* 超精简 40px 顶栏（桌面空白区支持拖拽移动，双击切换放大/还原） */
        h('header', {
          className: 'sw-im-hd',
          onPointerDown: onHeaderPointerDown,
          onPointerMove: onHeaderPointerMove,
          onPointerUp: onHeaderPointerUp,
          onPointerCancel: onHeaderPointerUp,
          onDoubleClick: onHeaderDoubleClick,
        },
          h('button', {
            type: 'button',
            className: 'sw-im-back',
            onClick: () => setMobileView('list'),
          }, '‹ 返回'),
          editingTitle && canRenameActive
            ? h('input', {
              className: 'sw-im-hd-edit',
              value: titleDraft,
              autoFocus: true,
              maxLength: 120,
              'aria-label': '重命名日常会话标题',
              onInput: (e: { target: { value: string } }) => setTitleDraft(e.target.value),
              onBlur: () => { void commitRenameIdea() },
              onKeyDown: (e: { key: string; preventDefault(): void; stopPropagation(): void }) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  e.stopPropagation()
                  void commitRenameIdea()
                } else if (e.key === 'Escape') {
                  e.preventDefault()
                  e.stopPropagation()
                  setEditingTitle(false)
                }
              },
            })
            : [
              h('span', {
                key: 'hd-t',
                className: 'sw-im-hd-t' + (canRenameActive ? ' is-editable' : ''),
                title: canRenameActive ? `${detail!.title}（双击重命名）` : (detail?.title ?? activeThread?.title ?? ''),
                onDoubleClick: canRenameActive
                  ? (e: { stopPropagation(): void }) => { e.stopPropagation(); startRenameIdea() }
                  : undefined,
              }, detail?.title ?? activeThread?.title ?? '工作台助手'),
              canRenameActive
                ? h('button', {
                  key: 'hd-ren',
                  type: 'button',
                  className: 'sw-im-hd-renbtn',
                  title: '重命名主题',
                  'aria-label': '重命名主题',
                  onClick: (e: { stopPropagation(): void }) => { e.stopPropagation(); startRenameIdea() },
                }, imSvg(['M11.3 2.7l2 2-7.8 7.8-2.6.6.6-2.6 7.8-7.8z'], 12))
                : null,
            ],
          statusText.text !== ''
            ? h('span', { className: 'sw-im-hd-st ' + statusText.cls }, statusText.text)
            : null,
          h('span', { className: 'sw-im-hd-grow' }),
          !isHomeDir && (detail?.kind === 'unit' || detail?.kind === 'review') && detail.unitId != null && (detail.reviewSessionId != null && detail.reviewSessionId !== '')
            ? h('div', { className: 'sw-im-mode-sw', role: 'group', 'aria-label': '切换写作与审查会话' },
              h('button', {
                type: 'button',
                className: detail.kind === 'unit' ? 'on' : '',
                onClick: () => setActiveId('unit:' + detail.unitId!),
              }, '写作'),
              h('button', {
                type: 'button',
                className: detail.kind === 'review' ? 'on' : '',
                onClick: () => setActiveId('review:' + detail.unitId!),
              }, '审查'),
            )
            : null,
          (() => {
            const items: unknown[] = []
            if (!isHomeDir) {
              const isUnitThread = (detail?.kind === 'unit' || detail?.kind === 'review') && detail.unitId != null
              const curUnitId = isUnitThread ? detail.unitId! : ''
              if (isDesktop && dockedRight) {
                const isSameUnit = isUnitThread && (curUnitId === dockedUnitId || (dockedUnitId === '' && curUnitId === props.selectedUnitId))
                if (isUnitThread && !isSameUnit) {
                  items.push(h('button', {
                    key: 'dock-switch',
                    type: 'button',
                    className: 'sw-im-hd-link',
                    title: '切换左侧工作台到当前章节正文',
                    onClick: () => focusAndDockUnit(curUnitId),
                  }, '定位此节'))
                }
                items.push(h('button', {
                  key: 'dock-exit',
                  type: 'button',
                  className: 'sw-im-hd-link is-active',
                  'aria-pressed': true,
                  title: '退出并排对照，恢复浮窗原尺寸与工作台原布局',
                  onClick: () => exitDockMode({ restoreModal: true }),
                }, '退出定位'))
              } else if (isUnitThread) {
                items.push(h('button', {
                  key: 'dock-enter',
                  type: 'button',
                  className: 'sw-im-hd-link',
                  title: '定位工作台主界面至本节正文，并在桌面端自动开启右侧并排对照',
                  onClick: () => focusAndDockUnit(curUnitId),
                }, '定位节点'))
              }
            }
            const canCopyTranscript = detail != null && (detail.messages.length > 0 || streamError !== '')
            if (canCopyTranscript) {
              items.push(h('button', {
                key: 'hd-copy-transcript',
                type: 'button',
                className: 'sw-im-hd-link sw-im-hd-copy' + (copiedTranscript ? ' is-copied' : ''),
                title: copiedTranscript ? '已复制完整会话记录' : '复制整段会话记录（Markdown）',
                'aria-label': '复制整段会话记录',
                onDoubleClick: (e: { stopPropagation(): void }) => { e.stopPropagation() },
                onClick: (e: { stopPropagation(): void }) => {
                  e.stopPropagation()
                  const runningNow = sending || detail.status === 'doing' || detail.status === 'review'
                  const md = formatImTranscriptMarkdown({
                    title: detail.title || activeThread?.title || '工作台助手',
                    kind: detail.kind,
                    model: detail.model ?? activeThread?.model ?? selModel,
                    reasoningEffort: detail.reasoningEffort ?? selEffort,
                    messages: detail.messages,
                    metrics: detail.metrics,
                    diagnosis: detail.diagCard,
                    streamError: streamError || detail.lastError || '',
                    isRunning: runningNow,
                  })
                  if (md === '') return
                  const visibleCount = groupImMessagesForRender(detail.messages, runningNow).length
                  const count = visibleCount > 0 ? visibleCount : detail.messages.length
                  void copyPlainText(md).then((ok) => {
                    if (!ok) {
                      props.toast('复制失败')
                      return
                    }
                    props.toast(`已复制完整会话记录（共 ${count} 条）`)
                    setCopiedTranscript(true)
                    if (copiedTranscriptTimerRef.current != null) clearTimeout(copiedTranscriptTimerRef.current)
                    copiedTranscriptTimerRef.current = setTimeout(() => {
                      copiedTranscriptTimerRef.current = null
                      setCopiedTranscript(false)
                    }, 1600)
                  })
                },
              },
                copiedTranscript
                  ? h('span', { className: 'sw-im-hd-copy-chk', 'aria-hidden': 'true' }, '✓')
                  : imSvg([
                    'M5.5 5.5h7a1 1 0 0 1 1 1v7a1 1 0 0 1-1 1h-7a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1z',
                    'M3.5 10.5h-1a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1h7a1 1 0 0 1 1 1v1',
                  ], 12),
                h('span', { className: 'sw-im-hd-copy-lbl' }, copiedTranscript ? '已复制' : '复制记录'),
              ))
            }
            if (items.length === 0) return null
            items.push(h('span', { key: 'dock-sep', className: 'sw-im-hd-sep', 'aria-hidden': 'true' }))
            return items
          })(),
          /* Prompt 185：微信桌面端同款 4 键无字线性窗口控制（置顶 / 最小化 / 最大化 / 关闭） */
          h('div', { className: 'sw-im-winctls', role: 'group', 'aria-label': '窗口控制' },
            h('button', {
              type: 'button',
              className: 'sw-im-winctl sw-im-winctl-desk sw-im-winctl-pin' + (pinnedWindow ? ' is-on' : ''),
              title: pinnedWindow ? '取消置顶（恢复普通弹窗）' : '置顶浮窗（悬浮上方，可直接操作底层正文与目录树）',
              'aria-label': pinnedWindow ? '取消置顶' : '置顶浮窗',
              'aria-pressed': pinnedWindow,
              onClick: togglePinnedWindow,
            }, imSvg(['M9.5 2.2L13.8 6.5', 'M10.4 3.1L6.6 6.9', 'M12.9 5.6L9.1 9.4', 'M5.2 6.6L9.4 10.8', 'M7.3 8.7L2.5 13.5'], 13)),
            h('button', {
              type: 'button',
              className: 'sw-im-winctl sw-im-winctl-desk sw-im-winctl-min',
              title: '最小化到工作台助手胶囊（保留当前会话与草稿）',
              'aria-label': '最小化',
              onClick: handleModalClose,
            }, imSvg(['M3 8h10'], 13)),
            h('button', {
              type: 'button',
              className: 'sw-im-winctl sw-im-winctl-desk sw-im-winctl-max',
              title: maximized ? '还原窗口尺寸' : '最大化窗口',
              'aria-label': maximized ? '还原窗口' : '最大化窗口',
              onClick: toggleMaximized,
            }, maximized
              ? imSvg(['M5.2 5.2h7.6v7.6H5.2z', 'M3.2 10.8V3.2h7.6'], 13)
              : imSvg(['M3.2 3.2h9.6v9.6H3.2z'], 13)),
            h('button', {
              type: 'button',
              className: 'sw-im-winctl sw-im-winctl-close',
              title: '关闭（Esc）',
              'aria-label': '关闭工作台助手',
              onClick: handleModalClose,
            }, imSvg(['M3.8 3.8l8.4 8.4', 'M12.2 3.8l-8.4 8.4'], 13)),
          ),
        ),

        /* 纯净消息流（零顶部多余横条、零中插横幅） */
        h('div', { className: 'sw-im-stream', ref: streamRef },
          loadingMsgs && detail == null
            ? h('div', { className: 'sw-im-stream-empty' }, '正在加载会话…')
            : detail == null
              ? (() => {
                const useHomeStarters = isHomeDir || isGlobalActive
                const starters = useHomeStarters ? IM_HOME_STARTERS : getIdeaStarterPrompts(props.nodes)
                return [
                  h('div', { key: 'blank-welcome', className: 'sw-im-stream-empty' },
                    h('div', { key: 'hint' }, useHomeStarters
                      ? '你好，我是工作台助手。可以直接用大白话让我帮你新建项目、查全项目进度，或管理节点、封面、格式与配套材料库。'
                      : '可随时与 AI 讨论方案、梳理要点或核对进度，直接发送即可自动新建日常会话。'),
                    h('div', { key: 'starters', className: 'sw-im-starters', role: 'group', 'aria-label': '快速开始提问' },
                      ...starters.map((promptText, idx) => h('button', {
                        key: 'st-' + String(idx),
                        type: 'button',
                        className: 'sw-im-starter',
                        disabled: sending,
                        onClick: () => { void handleSend(promptText) },
                      }, promptText)),
                    ),
                  ),
                  streamError !== ''
                    ? h('div', { key: 'im-err-empty', className: 'sw-im-err', role: 'alert' }, '回复失败：' + streamError)
                    : null,
                ]
              })()
              : detail.messages.length === 0 && detail.diagCard == null && detail.status !== 'doing' && detail.status !== 'review' && ((detail.lastError ?? '') === '' && streamError === '')
                ? h('div', { className: 'sw-im-stream-empty' },
                  detail.kind === 'review'
                    ? '暂无 AI 审查对话记录'
                    : detail.mode === 'pending'
                      ? '本节尚未生成。可在此提前补充要求或关联附件，开工时自动带入。'
                      : detail.kind === 'unit' && String(detail.sessionId ?? '').trim() !== ''
                        ? '本机暂无该节点的历史会话记录（可能由其他设备生成），可直接输入消息继续追问或修订'
                        : detail.kind === 'idea'
                        ? [
                          h('div', { key: 'hint' }, isHomeDir || isGlobalActive
                            ? '你好，我是工作台助手。可以直接用大白话让我帮你新建项目、查全项目进度，或管理节点、封面、格式与配套材料库。'
                            : '可随时与 AI 讨论方案、梳理要点或核对进度，有用结论可一键存入节点补充。'),
                          h('div', { key: 'starters', className: 'sw-im-starters', role: 'group', 'aria-label': '快速开始提问' },
                            ...(isHomeDir || isGlobalActive ? IM_HOME_STARTERS : getIdeaStarterPrompts(props.nodes)).map((promptText, idx) => h('button', {
                              key: 'st-' + String(idx),
                              type: 'button',
                              className: 'sw-im-starter',
                              disabled: sending,
                              onClick: () => { void handleSend(promptText) },
                            }, promptText)),
                          ),
                        ]
                        : '暂无消息记录',
                )
                : [
                  ...groupImMessagesForRender(detail.messages, detail.status === 'doing' || detail.status === 'review').map((block) => {
                    if (block.kind === 'user') {
                      const m = block.msg
                      return h('div', { key: m.id, className: 'sw-im-msg is-user' },
                        h('div', { className: 'sw-im-ububble' },
                          m.text !== '' ? h('div', null, m.text) : null,
                          Array.isArray(m.attachments) && m.attachments.length > 0
                            ? h('div', { className: 'sw-im-ufiles' },
                              ...m.attachments.map((a, idx) => {
                                const displayName = displayAttachFileName(a.name) || a.name
                                const badge = getAttachFileBadge(displayName)
                                const isImg = isPreviewableImageExt(displayName)
                                const isMissing = a.exists === false
                                const sizeStr = fmtAttachBytes(a.bytes)
                                const metaText = isMissing
                                  ? '原文件已不在目录'
                                  : isImg
                                    ? (sizeStr !== '' ? `${sizeStr} · 点击预览` : '点击预览')
                                    : (sizeStr !== '' ? `${sizeStr} · 点击打开` : '点击打开')
                                const cardTitle = `${displayName}${sizeStr !== '' ? `（${sizeStr}）` : ''} · ${metaText}`
                                return h('div', {
                                  key: (a.ref ?? a.name) + '-' + String(idx),
                                  className: 'sw-im-ufile' + (isMissing ? ' is-missing' : ''),
                                  title: cardTitle,
                                },
                                  h('button', {
                                    type: 'button',
                                    className: 'sw-im-ufile-main',
                                    disabled: isMissing,
                                    title: cardTitle,
                                    onClick: () => handleAttachmentPrimaryClick(a),
                                  },
                                    h('span', { className: 'sw-im-fbadge ' + badge.cls, 'aria-hidden': 'true' }, badge.label),
                                    h('span', { className: 'sw-im-ufile-info' },
                                      h('span', { className: 'sw-im-ufile-name' }, displayName),
                                      h('span', { className: 'sw-im-ufile-meta' }, metaText),
                                    ),
                                  ),
                                  !isMissing
                                    ? h('button', {
                                      type: 'button',
                                      className: 'sw-im-ufile-loc',
                                      title: '在文件夹中定位',
                                      'aria-label': '在文件夹中定位 ' + displayName,
                                      onClick: (e: { stopPropagation?: () => void }) => {
                                        e.stopPropagation?.()
                                        void openOrLocateImAttachment(a, 'locate')
                                      },
                                    }, imSvg(['M2 4.5A1.5 1.5 0 0 1 3.5 3h2.8l1.4 1.5h4.8A1.5 1.5 0 0 1 14 6v5.5a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 11.5z'], 13))
                                    : null,
                                )
                              }),
                            )
                            : null,
                        ),
                      )
                    }
                    const renderProcessBar = (proc: ImProcessGroupView): unknown => {
                      const expanded = expandedProcKeys[proc.key] === true
                      return h('div', { key: proc.key, className: 'sw-im-proc' },
                        h('button', {
                          type: 'button',
                          className: 'sw-im-proc-hd',
                          'aria-expanded': expanded,
                          onClick: () => setExpandedProcKeys((prev) => ({ ...prev, [proc.key]: !prev[proc.key] })),
                        },
                          h('span', { className: 'sw-im-proc-dot' + (proc.hasError ? ' is-err' : ''), 'aria-hidden': 'true' }),
                          h('span', { className: 'sw-im-proc-sum', title: proc.summaryText }, proc.summaryText),
                          h('span', { className: 'sw-im-proc-tog' }, expanded ? '收起 ▴' : '展开 ▾'),
                        ),
                        expanded
                          ? h('div', { className: 'sw-im-proc-body' },
                            ...proc.steps.map((st, sIdx) => h('div', { key: st.id + '-' + String(sIdx), className: 'sw-im-proc-step' },
                              st.text !== ''
                                ? h('div', { className: 'sw-im-proc-txt' }, st.text)
                                : null,
                              st.tools.length > 0
                                ? h('div', { className: 'sw-im-proc-tools' },
                                  ...st.tools.map((t, tIdx) => {
                                    const lbl = doneLabelOfImTool(t)
                                    const isErr = t.ok === false
                                    return h('span', {
                                      key: (t.name || 'tool') + '-' + String(tIdx),
                                      className: 'sw-im-proc-tool' + (isErr ? ' is-err' : ''),
                                      title: isErr && t.brief ? `${lbl}（失败：${t.brief}）` : `${lbl}（${isErr ? '失败' : '成功'}）`,
                                    },
                                      h('span', { className: 'sw-im-proc-mark', 'aria-hidden': 'true' }, isErr ? '✗' : '✓'),
                                      h('span', null, lbl),
                                      isErr && t.brief ? h('span', { className: 'sw-im-proc-brief' }, t.brief) : null,
                                    )
                                  }),
                                )
                                : null,
                            )),
                          )
                          : null,
                      )
                    }
                    const renderUiActions = (acts?: ChatUiActionView[], msgKey = 'msg'): unknown => {
                      if (!Array.isArray(acts) || acts.length === 0) return null
                      const actionKeyOf = (a: ChatUiActionView): string => JSON.stringify([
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
                      ])
                      const existingActionKeys = new Set(
                        acts.filter((a) => a.kind !== 'confirm_action').map((a) => actionKeyOf(a)),
                      )
                      const cls = classifyMessageUiActions(acts, confirmLocalMap)
                      const batchProg = batchConfirmState[msgKey]
                      const batchRunning = batchProg != null
                      const expiredExpanded = expandedExpiredMap[msgKey] === true
                      const shortcutsExpanded = expandedShortcutMap[msgKey] === true
                      const els: unknown[] = []
                      const shortcutEls: unknown[] = []
                      const expiredEls: unknown[] = []

                      if (cls.shouldShowBatchBar) {
                        const batchOkLabel = batchRunning && batchProg.decision === 'confirm'
                          ? `正在顺序执行（${batchProg.done}/${batchProg.total}）…`
                          : `全部确认执行（${cls.pendingConfirmTokens.length}项）`
                        const batchCancelLabel = batchRunning && batchProg.decision === 'cancel'
                          ? `正在取消（${batchProg.done}/${batchProg.total}）…`
                          : '全部取消'
                        els.push(
                          h('div', { key: 'batch-bar-' + msgKey, className: 'sw-im-batch-bar' },
                            h('button', {
                              type: 'button',
                              disabled: batchRunning,
                              className: 'sw-im-uiact is-pri',
                              onClick: () => { void handleBatchConfirmUiActions(msgKey, cls.pendingConfirmTokens, 'confirm') },
                            }, batchOkLabel),
                            h('button', {
                              type: 'button',
                              disabled: batchRunning,
                              className: 'sw-im-uiact is-cancel',
                              onClick: () => { void handleBatchConfirmUiActions(msgKey, cls.pendingConfirmTokens, 'cancel') },
                            }, batchCancelLabel),
                          ),
                        )
                      }

                      acts.forEach((act, aIdx) => {
                        if (act.kind === 'confirm_action' && typeof act.confirmToken === 'string' && act.confirmToken.trim() !== '') {
                          const tok = act.confirmToken.trim()
                          const localState = confirmLocalMap[tok]
                          const status = localState?.status ?? act.confirmStatus ?? 'pending'
                          const busy = confirmBusyMap[tok] === true || batchRunning
                          const details = Array.isArray(act.confirmDetails) ? act.confirmDetails : []
                          const summaryText = typeof act.confirmSummary === 'string' ? act.confirmSummary.trim() : ''
                          const hasDetailCard = summaryText !== '' || details.length > 0
                          if (status === 'pending') {
                            const okBtn = h('button', {
                              key: 'confirm-ok-' + tok + '-' + String(aIdx),
                              type: 'button',
                              disabled: busy,
                              className: 'sw-im-uiact is-pri',
                              title: act.confirmPreview ?? '',
                              onClick: () => { void handleConfirmUiAction(tok, 'confirm') },
                            }, confirmBusyMap[tok] === true ? '执行中…' : (act.label || '确认执行'))
                            const cancelBtn = h('button', {
                              key: 'confirm-cancel-' + tok + '-' + String(aIdx),
                              type: 'button',
                              disabled: busy,
                              className: 'sw-im-uiact is-cancel',
                              onClick: () => { void handleConfirmUiAction(tok, 'cancel') },
                            }, '取消')
                            if (hasDetailCard) {
                              const detailKey = msgKey + ':' + tok
                              const detailOpen = expandedConfirmDetailMap[detailKey] === true
                              els.push(
                                h('div', { key: 'confirm-card-' + tok + '-' + String(aIdx), className: 'sw-im-confirm-card' },
                                  h('div', { className: 'sw-im-confirm-card-head' },
                                    h('span', { className: 'sw-im-confirm-card-title' }, summaryText || act.confirmPreview || '待确认提案'),
                                    details.length > 0
                                      ? h('button', {
                                        type: 'button',
                                        className: 'sw-im-confirm-card-toggle',
                                        onClick: () => setExpandedConfirmDetailMap((prev) => ({ ...prev, [detailKey]: !detailOpen })),
                                      }, detailOpen ? `收起明细（${details.length}项）` : `查看明细（${details.length}项）`)
                                      : null,
                                  ),
                                  detailOpen && details.length > 0
                                    ? h('div', { className: 'sw-im-confirm-card-list' },
                                      details.map((line, di) => h('div', { key: 'd-' + String(di), className: 'sw-im-confirm-card-item' }, line)),
                                    )
                                    : null,
                                  h('div', { className: 'sw-im-confirm-card-btns' }, okBtn, cancelBtn),
                                ),
                              )
                            } else {
                              els.push(okBtn, cancelBtn)
                            }
                          } else {
                            const badgeText = status === 'confirmed'
                              ? '✓ 已确认执行'
                              : (status === 'cancelled' ? '已取消' : '已过期，请重新发起')
                            const badgeEl = h('span', {
                              key: 'confirm-badge-' + tok + '-' + String(aIdx),
                              className: 'sw-im-confirm-badge is-' + status,
                              title: localState?.message ?? act.confirmResult ?? act.confirmPreview ?? '',
                            }, badgeText)
                            if (status === 'expired' && cls.shouldCollapseExpired) {
                              expiredEls.push(badgeEl)
                            } else {
                              els.push(badgeEl)
                            }
                            const followAct = localState?.uiAction
                            if (
                              status === 'confirmed'
                              && followAct != null
                              && followAct.kind !== 'confirm_action'
                              && !existingActionKeys.has(actionKeyOf(followAct))
                            ) {
                              existingActionKeys.add(actionKeyOf(followAct))
                              shortcutEls.push(
                                h('button', {
                                  key: 'confirm-follow-' + tok + '-' + String(aIdx),
                                  type: 'button',
                                  className: 'sw-im-uiact' + (followAct.kind === 'open_project' || followAct.kind === 'open_unit' ? ' is-pri' : ''),
                                  onClick: () => { triggerUiAction(followAct) },
                                }, uiActionLabelOf(followAct)),
                              )
                            }
                          }
                          return
                        }
                        shortcutEls.push(
                          h('button', {
                            key: act.kind + '-' + String(aIdx),
                            type: 'button',
                            className: 'sw-im-uiact' + (act.kind === 'open_project' || act.kind === 'open_unit' ? ' is-pri' : ''),
                            onClick: () => { triggerUiAction(act) },
                          }, uiActionLabelOf(act)),
                        )
                      })

                      if (shortcutEls.length > 5) {
                        els.push(
                          h('div', { key: 'shortcut-wrap-' + msgKey, className: 'sw-im-expired-wrap' },
                            h('button', {
                              type: 'button',
                              className: 'sw-im-expired-toggle',
                              onClick: () => setExpandedShortcutMap((prev) => ({ ...prev, [msgKey]: !shortcutsExpanded })),
                            }, shortcutsExpanded
                              ? `快捷查看列表（${shortcutEls.length}项）· 点击收起`
                              : `快捷查看列表（${shortcutEls.length}项）· 点击展开`),
                            shortcutsExpanded
                              ? h('div', { className: 'sw-im-shortcut-list' }, ...shortcutEls)
                              : null,
                          ),
                        )
                      } else if (shortcutEls.length > 0) {
                        els.push(...shortcutEls)
                      }

                      if (cls.shouldCollapseExpired && expiredEls.length > 0) {
                        els.push(
                          h('div', { key: 'expired-wrap-' + msgKey, className: 'sw-im-expired-wrap' },
                            h('button', {
                              type: 'button',
                              className: 'sw-im-expired-toggle',
                              onClick: () => setExpandedExpiredMap((prev) => ({ ...prev, [msgKey]: !expiredExpanded })),
                            }, expiredExpanded
                              ? `已过期动作（${expiredEls.length}项）· 点击收起`
                              : `已过期动作（${expiredEls.length}项）· 点击展开`),
                            expiredExpanded
                              ? h('div', { className: 'sw-im-expired-list' }, ...expiredEls)
                              : null,
                          ),
                        )
                      }
                      return h('div', { className: 'sw-im-uiacts', role: 'group', 'aria-label': '快捷操作' }, ...els)
                    }
                    if (block.kind === 'process_only') {
                      return h('div', { key: block.process.key, className: 'sw-im-msg is-ai' },
                        renderProcessBar(block.process),
                        renderUiActions(block.uiActions, block.process.key),
                      )
                    }
                    const m = block.msg
                    const showSavePicker = !isHomeDir && saveTargetMsgId === m.id
                    return h('div', { key: m.id, className: 'sw-im-msg is-ai' },
                      block.process != null ? renderProcessBar(block.process) : null,
                      m.text !== ''
                        ? h('div', { className: 'sw-im-aibody' },
                          h(ArtPreview, { text: m.text, dir: isGlobalActive ? '' : props.dir }),
                        )
                        : null,
                      renderUiActions(m.uiActions, m.id),
                      m.text !== ''
                        ? h('div', { className: 'sw-im-ai-acts' },
                          h('button', {
                            type: 'button',
                            className: 'sw-im-ai-act',
                            onClick: () => {
                              void copyPlainText(m.text).then((ok) => props.toast(ok ? '已复制回复' : '复制失败'))
                            },
                          }, '复制'),
                          !isHomeDir && props.nodes.length > 0
                            ? h('button', {
                              type: 'button',
                              className: 'sw-im-ai-act',
                              onClick: () => {
                                if (detail.kind === 'unit' && detail.unitId != null) {
                                  void saveReplyToUnitNote(detail.unitId, m.text)
                                } else {
                                  setSaveTargetUnitId((cur) => cur || props.selectedUnitId || (props.nodes[0]?.id ?? ''))
                                  setSaveTargetMsgId((cur) => (cur === m.id ? '' : m.id))
                                }
                              },
                            }, '存入节点补充')
                            : null,
                        )
                        : null,
                      showSavePicker
                        ? h('div', { className: 'sw-im-savepop' },
                          h('span', null, '目标节点'),
                          h('select', {
                            value: saveTargetUnitId,
                            onChange: (e: { target: { value: string } }) => setSaveTargetUnitId(e.target.value),
                          }, ...props.nodes.map((node) => h('option', { key: node.id, value: node.id }, node.title))),
                          h('button', {
                            type: 'button',
                            className: 'sw-im-savepop-btn',
                            disabled: savingNote || saveTargetUnitId === '',
                            onClick: () => { void saveReplyToUnitNote(saveTargetUnitId, m.text) },
                          }, savingNote ? '写入中…' : '确认存入'),
                          h('button', {
                            type: 'button',
                            className: 'sw-im-savepop-cancel',
                            onClick: () => setSaveTargetMsgId(''),
                          }, '取消'),
                        )
                        : null,
                    )
                  }),
                  detail.diagCard != null
                    ? (() => {
                      const dc = detail.diagCard!
                      const isCrit = dc.severity === 'critical' || dc.shouldAbort === true || dc.category === 'sandbox'
                      const isWarn = !isCrit && (dc.severity === 'warning' || dc.category === 'scope_config')
                      const toneCls = isCrit ? ' is-crit' : (isWarn ? ' is-warn' : ' is-info')
                      const showRerun = detail.kind === 'unit' && detail.unitId != null && (isCrit || detail.status === 'blocked')
                      return h('div', { key: 'diag-' + dc.code, className: 'sw-im-alertbar' + toneCls },
                        h('div', { className: 'sw-im-alert-hd' },
                          h('span', { className: 'sw-im-alert-dot', 'aria-hidden': 'true' }),
                          h('span', { className: 'sw-im-alert-sum', title: dc.oneLine || dc.summary }, dc.summary || dc.oneLine),
                          h('div', { className: 'sw-im-alert-acts' },
                            h('button', {
                              type: 'button',
                              className: 'sw-im-alert-btn',
                              'aria-expanded': diagExpanded,
                              onClick: () => setDiagExpanded((v) => !v),
                            }, diagExpanded ? '收起 ▴' : '详情 ▾'),
                            h('button', {
                              type: 'button',
                              className: 'sw-im-alert-btn',
                              onClick: () => {
                                void copyPlainText(dc.markdown).then((ok) => props.toast(ok ? '已复制脱敏诊断摘要' : '复制失败'))
                              },
                            }, '复制'),
                            showRerun
                              ? h('button', {
                                type: 'button',
                                className: 'sw-im-alert-btn is-danger',
                                onClick: () => { void clearAlertAndRerun(detail.unitId!) },
                              }, '重跑')
                              : null,
                          ),
                        ),
                        diagExpanded
                          ? h('div', { className: 'sw-im-alert-body' },
                            h('div', { className: 'sw-im-aibody' },
                              h(ArtPreview, { text: dc.markdown, dir: props.dir }),
                            ),
                          )
                          : null,
                      )
                    })()
                    : null,
                  (detail.status === 'doing' || detail.status === 'review')
                    ? h('div', { key: 'im-thinking', className: 'sw-im-thinking', role: 'status', 'aria-live': 'polite' },
                      h('span', { className: 'sw-im-thinking-dot', 'aria-hidden': 'true' }),
                      h('span', null, detail.livePhase != null && detail.livePhase !== ''
                        ? detail.livePhase
                        : (detail.status === 'review' ? '正在执行 AI 审查…' : '正在思考…')),
                    )
                    : null,
                  ((detail.lastError != null && detail.lastError !== '') || streamError !== '')
                    ? h('div', { key: 'im-err', className: 'sw-im-err', role: 'alert' },
                      '回复失败：' + (detail.lastError != null && detail.lastError !== '' ? detail.lastError : streamError),
                    )
                    : null,
                ],
        ),

        /* DSH 原生同款一体化圆角输入区 */
        h('div', { className: 'sw-im-comp-wrap' },
          h('div', {
            className: 'sw-im-comp' + (dragOver ? ' is-dragover' : ''),
            onDragOver: isReviewView ? undefined : handleCompDragOver,
            onDragLeave: isReviewView ? undefined : handleCompDragLeave,
            onDrop: isReviewView ? undefined : handleCompDrop,
          },
            stagedFiles.length > 0
              ? h('div', { className: 'sw-im-staged' },
                ...stagedFiles.map((fname) => {
                  const cleanName = displayAttachFileName(fname) || fname
                  const badge = getAttachFileBadge(cleanName)
                  const isImg = isPreviewableImageExt(cleanName)
                  const bytes = stagedBytesRef.current.get(fname)
                  const sizeStr = fmtAttachBytes(bytes)
                  const pillTitle = `${cleanName}${sizeStr !== '' ? `（${sizeStr}）` : ''} · ${isImg ? '点击预览图片' : '点击打开核对'}`
                  return h('span', { key: fname, className: 'sw-im-pill', title: pillTitle },
                    h('button', {
                      type: 'button',
                      className: 'sw-im-pill-body',
                      title: pillTitle,
                      onClick: () => handleAttachmentPrimaryClick({
                        name: cleanName,
                        ...(isHomeDir || isGlobalActive ? {} : { ref: fname }),
                        ...(bytes != null && bytes > 0 ? { bytes } : {}),
                      }),
                    },
                      h('span', { className: 'sw-im-fbadge is-mini ' + badge.cls, 'aria-hidden': 'true' }, badge.label),
                      h('span', { className: 'sw-im-pill-n' }, cleanName),
                    ),
                    h('button', {
                      type: 'button',
                      className: 'sw-im-pill-x',
                      title: '移除附件',
                      'aria-label': '移除附件 ' + cleanName,
                      onClick: (e: { stopPropagation?: () => void }) => {
                        e.stopPropagation?.()
                        removeStagedFile(fname)
                      },
                    }, '×'),
                  )
                }),
              )
              : null,
            h('textarea', {
              ref: taRef,
              className: 'sw-im-ta',
              rows: 1,
              value: draft,
              disabled: isReviewView || sending,
              placeholder: isReviewView
                ? '当前正在查看 AI 审查记录，点击右上角「写作」可切换至本节对话'
                : (isHomeDir || isGlobalActive)
                  ? '输入想法或指令，例如「帮我新建一个方案项目」（Enter 发送，Shift+Enter 换行）'
                  : detail?.mode === 'doing'
                    ? '输入实时纠偏指令（Enter 发送，Shift+Enter 换行，支持粘贴或拖拽附件）'
                    : detail?.mode === 'pending'
                      ? '输入本节补充要求或粘贴/拖拽附件（仅存补充，不自动开工）'
                      : '输入消息（Enter 发送，Shift+Enter 换行，支持粘贴或拖拽附件）',
              onPaste: handlePaste,
              onInput: (e: { target: { value: string; style: { height: string }; scrollHeight?: number } }) => {
                setDraft(e.target.value)
                const el = e.target
                el.style.height = 'auto'
                el.style.height = String(Math.min(el.scrollHeight ?? 24, 140)) + 'px'
              },
              onKeyDown: (e: { key: string; shiftKey?: boolean; isComposing?: boolean; preventDefault?: () => void }) => {
                if (e.key === 'Enter' && !e.shiftKey && e.isComposing !== true) {
                  e.preventDefault?.()
                  if (!showStopBtn) void handleSend()
                }
              },
            }),
            h('div', { className: 'sw-im-comp-bar' },
              h('div', { className: 'sw-im-comp-l' },
                !isHomeDir && !isGlobalActive
                  ? h('button', {
                    ref: plusBtnRef,
                    type: 'button',
                    className: 'sw-im-plus',
                    title: '更多操作（关联项目附件 / 上传文件）',
                    'aria-label': '更多输入操作',
                    'aria-haspopup': 'menu',
                    'aria-expanded': plusOpen,
                    disabled: isReviewView || uploading,
                    onClick: togglePlusMenu,
                  }, '+')
                  : null,
                h('button', {
                  type: 'button',
                  className: 'sw-im-attach',
                  title: '上传本地附件',
                  'aria-label': '上传本地附件',
                  disabled: isReviewView || uploading,
                  onClick: () => fileInputRef.current?.click(),
                }, imSvg(['M13 7.5L7.3 13.2a3.2 3.2 0 0 1-4.5-4.5l6.2-6.2a2.1 2.1 0 0 1 3 3L6.2 11.3a1.1 1.1 0 0 1-1.5-1.5l5.4-5.4'], 13)),
                h('input', {
                  ref: fileInputRef,
                  type: 'file',
                  multiple: true,
                  style: { display: 'none' },
                  onChange: (e: { target: { files?: FileList | null; value: string } }) => {
                    const list = e.target.files != null ? Array.from(e.target.files) : []
                    e.target.value = ''
                    if (list.length > 0) void stageUploadFiles(list)
                  },
                }),
                h(ModelEffortPicker, {
                  provider: selProvider,
                  model: selModel,
                  effort: selEffort,
                  catalog: modelCatalog,
                  loading: modelCatalogLoading,
                  borderless: true,
                  disabled: isReviewView || sending,
                  ariaLabel: '会话模型与推理等级',
                  onChange: (next) => {
                    setSelProvider(next.provider)
                    setSelModel(next.model)
                    setSelEffort(next.effort)
                  },
                }),
              ),
              showStopBtn
                ? h('button', {
                  type: 'button',
                  className: 'sw-im-stop',
                  disabled: aborting,
                  title: aborting ? '正在停止…' : '停止生成',
                  'aria-label': '停止生成',
                  onClick: () => { void handleAbort() },
                }, '■')
                : h('button', {
                  type: 'button',
                  className: 'sw-im-send',
                  disabled: !canSend,
                  title: sending ? '发送中…' : `${sendActionLabel}（Enter）`,
                  'aria-label': sendActionLabel,
                  onClick: () => { void handleSend() },
                }, '↑'),
            ),
          ),
        ),

        /* 输入框正下方极简居中单行状态栏（无数据时自动隐藏不占位） */
        hasAnyMetric
          ? h('div', { className: 'sw-im-metrics' },
            showTurnStep
              ? h('span', { className: 'sw-im-metric' },
                imSvg(['M2.5 8h2.5l1.8-4.5 2.4 9 1.8-4.5h2.5'], 13),
                `${metrics!.turns} 轮 ${metrics!.steps} 步` + (metrics!.tokPerSec > 0 ? ` · ${metrics!.tokPerSec} tok/s` : ''),
              )
              : null,
            showTokens
              ? h('span', {
                className: 'sw-im-metric sw-im-metric-tok',
                title: formatImTokenMetricTitle(metrics!),
              },
                imSvg(['M8 2.5a5.5 5.5 0 1 0 5.5 5.5', 'M8 2.5V8h5.5'], 13),
                formatImTokenMetricLabel(metrics!),
              )
              : null,
            showHighContextHint
              ? h('button', {
                type: 'button',
                className: 'sw-im-ctx-btn',
                title: '当前对话上下文较长，点击新建一条干净会话',
                onClick: () => { void createNewIdea('已新建干净会话') },
              }, '上下文较长 · 新建会话')
              : null,
            showUnitMat && detail?.unitId != null
              ? h('button', {
                type: 'button',
                className: 'sw-im-metric-btn',
                title: '点击关联项目素材',
                onClick: () => { void openLibraryQuickPicker() },
              },
                imSvg(['M13 7.5L7.3 13.2a3.2 3.2 0 0 1-4.5-4.5l6.2-6.2a2.1 2.1 0 0 1 3 3L6.2 11.3a1.1 1.1 0 0 1-1.5-1.5l5.4-5.4'], 13),
                `素材 ${detail.attachmentsCount ?? 0} · 补充 ${detail.notesCount ?? 0}`,
              )
              : null,
          )
          : null,
      ),
    ),
    plusPortal,
    libPortal,
    imgLightboxPortal,
  )

  return typeof document !== 'undefined' && document.body != null
    ? createPortal(modalNode, document.body)
    : modalNode
}

/* ============================================================================
 * Prompt 178 / Prompt 182 / Prompt 202 / Prompt 216：蓝底白字全视口自由拖动「工作台助手」悬浮胶囊
 * ============================================================================ */

export const IM_FAB_STORAGE_KEY = 'sw-im-fab-pos'
const IM_FAB_FALLBACK_W = 104
const IM_FAB_FALLBACK_H = 40
const IM_FAB_MARGIN = 12
const IM_FAB_DRAG_THRESHOLD = 5

export interface ImFabSavedPos {
  xRatio: number
  yRatio: number
}

interface ImFabBox {
  w: number
  h: number
}

export interface ImFloatingBallProps {
  /** 哨兵异常数（>0 时右上角显示紧凑红底数字角标） */
  anomalyCount: number
  /** 运行中节点数（无异常且 >0 时显示呼吸亮绿状态圆点） */
  runningCount: number
  /** 全工作台待审批动作数（>0 时悬浮球闪动提醒，点击直达最早待审批对话） */
  pendingApprovalCount?: number
  /** 全工作台待审批会话数 */
  pendingApprovalThreads?: number
  /** 消息浮窗打开时隐藏，关闭后优雅显现 */
  hidden?: boolean
  onClick: () => void
}

function clampNum(v: number, min: number, max: number): number {
  if (max < min) return min
  return Math.min(max, Math.max(min, v))
}

function measureFabBox(el: HTMLElement | null): ImFabBox {
  const w = el != null && el.offsetWidth > 0 ? el.offsetWidth : IM_FAB_FALLBACK_W
  const h = el != null && el.offsetHeight > 0 ? el.offsetHeight : IM_FAB_FALLBACK_H
  return { w, h }
}

export function readSavedFabPos(): ImFabSavedPos | null {
  try {
    if (typeof localStorage === 'undefined') return null
    const raw = localStorage.getItem(IM_FAB_STORAGE_KEY)
    if (raw == null || raw === '') return null
    const o = JSON.parse(raw) as { xRatio?: unknown; side?: unknown; yRatio?: unknown } | null
    if (o == null || typeof o !== 'object') return null
    if (typeof o.yRatio !== 'number' || !Number.isFinite(o.yRatio)) return null
    const yRatio = clampNum(o.yRatio, 0, 1)
    if (typeof o.xRatio === 'number' && Number.isFinite(o.xRatio)) {
      return { xRatio: clampNum(o.xRatio, 0, 1), yRatio }
    }
    // 向后兼容旧版 { side: 'left' | 'right', yRatio } 数据
    if (o.side === 'left' || o.side === 'right') {
      return { xRatio: o.side === 'left' ? 0 : 1, yRatio }
    }
    return null
  } catch {
    return null
  }
}

function writeSavedFabPos(pos: ImFabSavedPos): void {
  try {
    if (typeof localStorage === 'undefined') return
    localStorage.setItem(IM_FAB_STORAGE_KEY, JSON.stringify({
      xRatio: Number(clampNum(pos.xRatio, 0, 1).toFixed(4)),
      yRatio: Number(clampNum(pos.yRatio, 0, 1).toFixed(4)),
    }))
  } catch { /* 隐私模式或存储受限时静默降级 */ }
}

export function resolveFabCoords(
  saved: ImFabSavedPos,
  box: ImFabBox,
  vp?: { w: number; h: number },
): { left: number; top: number } {
  const vw = vp != null ? vp.w : (typeof window !== 'undefined' ? window.innerWidth : 1280)
  const vh = vp != null ? vp.h : (typeof window !== 'undefined' ? window.innerHeight : 800)
  const minLeft = IM_FAB_MARGIN
  const maxLeft = Math.max(minLeft, vw - box.w - IM_FAB_MARGIN)
  const minTop = IM_MODAL_TOP_SAFE
  const maxTop = Math.max(minTop, vh - box.h - IM_FAB_MARGIN)
  const usableW = Math.max(0, maxLeft - minLeft)
  const usableH = Math.max(0, maxTop - minTop)
  return {
    left: Math.round(clampNum(minLeft + clampNum(saved.xRatio, 0, 1) * usableW, minLeft, maxLeft)),
    top: Math.round(clampNum(minTop + clampNum(saved.yRatio, 0, 1) * usableH, minTop, maxTop)),
  }
}

export function ImFloatingBall(props: ImFloatingBallProps): unknown {
  const fabRef = useRef<HTMLButtonElement | null>(null)
  const savedRef = useRef<ImFabSavedPos | null>(null)
  const [coords, setCoords] = useState<{ left: number; top: number } | null>(() => {
    const saved = readSavedFabPos()
    savedRef.current = saved
    return saved != null ? resolveFabCoords(saved, { w: IM_FAB_FALLBACK_W, h: IM_FAB_FALLBACK_H }) : null
  })
  const [dragging, setDragging] = useState(false)

  const dragRef = useRef<{
    pointerId: number
    startX: number
    startY: number
    origLeft: number
    origTop: number
    curLeft: number
    curTop: number
    boxW: number
    boxH: number
    moved: boolean
  } | null>(null)
  const suppressClickRef = useRef(false)

  const anomaly = Math.max(0, Math.floor(props.anomalyCount || 0))
  const running = Math.max(0, Math.floor(props.runningCount || 0))
  const hasRunningDot = anomaly === 0 && running > 0

  // 挂载后及视口缩放/横竖屏/运行态宽度变化时，按真实宽高与相对比例重新钳制位置，避免越界或裁切
  useEffect(() => {
    if (typeof window === 'undefined') return
    const syncPos = (): void => {
      if (savedRef.current != null) {
        setCoords(resolveFabCoords(savedRef.current, measureFabBox(fabRef.current)))
      }
    }
    syncPos()
    window.addEventListener('resize', syncPos)
    window.addEventListener('orientationchange', syncPos)
    return () => {
      window.removeEventListener('resize', syncPos)
      window.removeEventListener('orientationchange', syncPos)
    }
  }, [hasRunningDot])

  const onPointerDown = (e: {
    pointerId: number
    pointerType?: string
    button?: number
    clientX: number
    clientY: number
    currentTarget: HTMLElement
  }): void => {
    if (props.hidden === true) return
    if (e.pointerType === 'mouse' && e.button !== 0) return
    const rect = e.currentTarget.getBoundingClientRect()
    const box = measureFabBox(fabRef.current ?? e.currentTarget)
    try { e.currentTarget.setPointerCapture?.(e.pointerId) } catch { /* 兼容不支持 capture 的环境 */ }
    dragRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      origLeft: rect.left,
      origTop: rect.top,
      curLeft: rect.left,
      curTop: rect.top,
      boxW: box.w,
      boxH: box.h,
      moved: false,
    }
  }

  const onPointerMove = (e: { pointerId: number; clientX: number; clientY: number }): void => {
    const d = dragRef.current
    if (d == null || d.pointerId !== e.pointerId) return
    const dx = e.clientX - d.startX
    const dy = e.clientY - d.startY
    if (!d.moved) {
      if (Math.hypot(dx, dy) < IM_FAB_DRAG_THRESHOLD) return
      d.moved = true
      setDragging(true)
    }
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1280
    const vh = typeof window !== 'undefined' ? window.innerHeight : 800
    const maxLeft = Math.max(IM_FAB_MARGIN, vw - d.boxW - IM_FAB_MARGIN)
    const maxTop = Math.max(IM_MODAL_TOP_SAFE, vh - d.boxH - IM_FAB_MARGIN)
    const nextLeft = clampNum(d.origLeft + dx, IM_FAB_MARGIN, maxLeft)
    const nextTop = clampNum(d.origTop + dy, IM_MODAL_TOP_SAFE, maxTop)
    d.curLeft = nextLeft
    d.curTop = nextTop
    setCoords({ left: Math.round(nextLeft), top: Math.round(nextTop) })
  }

  const finishDrag = (e: { pointerId: number; currentTarget: HTMLElement }): void => {
    const d = dragRef.current
    if (d == null || d.pointerId !== e.pointerId) return
    dragRef.current = null
    try { e.currentTarget.releasePointerCapture?.(e.pointerId) } catch { /* ignore */ }
    if (!d.moved) return

    suppressClickRef.current = true
    setTimeout(() => { suppressClickRef.current = false }, 0)

    const vw = typeof window !== 'undefined' ? window.innerWidth : 1280
    const vh = typeof window !== 'undefined' ? window.innerHeight : 800
    const box = measureFabBox(fabRef.current ?? e.currentTarget)
    const maxLeft = Math.max(IM_FAB_MARGIN, vw - box.w - IM_FAB_MARGIN)
    const maxTop = Math.max(IM_MODAL_TOP_SAFE, vh - box.h - IM_FAB_MARGIN)
    const clampedLeft = clampNum(d.curLeft, IM_FAB_MARGIN, maxLeft)
    const clampedTop = clampNum(d.curTop, IM_MODAL_TOP_SAFE, maxTop)
    const usableW = maxLeft - IM_FAB_MARGIN
    const usableH = maxTop - IM_MODAL_TOP_SAFE
    const xRatio = usableW > 0 ? clampNum((clampedLeft - IM_FAB_MARGIN) / usableW, 0, 1) : 0
    const yRatio = usableH > 0 ? clampNum((clampedTop - IM_MODAL_TOP_SAFE) / usableH, 0, 1) : 0
    const nextSaved: ImFabSavedPos = { xRatio, yRatio }
    savedRef.current = nextSaved
    writeSavedFabPos(nextSaved)
    setDragging(false)
    setCoords({ left: Math.round(clampedLeft), top: Math.round(clampedTop) })
  }

  const approval = Math.max(0, Math.floor(props.pendingApprovalCount || 0))
  const approvalThreads = Math.max(0, Math.floor(props.pendingApprovalThreads || 0))
  const ariaLabel = approval > 0
    ? `工作台助手（${approval} 项待审批，点击直达最早待审批对话）`
    : anomaly > 0
      ? `工作台助手（${anomaly} 项哨兵异常）`
      : running > 0
        ? `工作台助手（${running} 个节点运行中）`
        : '工作台助手（可自由拖动）'
  const titleText = approval > 0
    ? `工作台助手 · ${approval} 项待审批${approvalThreads > 1 ? `（${approvalThreads} 个会话，点击直达最早一条）` : '（点击直达审批对话）'}`
    : anomaly > 0
      ? `工作台助手 · ${anomaly} 项哨兵异常（点击打开，可自由拖动）`
      : running > 0
        ? `工作台助手 · ${running} 个节点运行中（点击打开，可自由拖动）`
        : '工作台助手（日常会话 / 节点实时进度与纠偏，可自由拖动）'

  const fabStyle = coords != null
    ? { left: String(coords.left) + 'px', top: String(coords.top) + 'px', right: 'auto', bottom: 'auto' }
    : undefined

  const ball = h('button', {
    ref: fabRef,
    type: 'button',
    className: 'sw-im-fab' + (dragging ? ' is-dragging' : '') + (approval > 0 ? ' is-approval-pulse' : '') + (props.hidden === true ? ' is-hidden' : ''),
    style: fabStyle,
    title: titleText,
    'aria-label': ariaLabel,
    'aria-hidden': props.hidden === true,
    tabIndex: props.hidden === true ? -1 : 0,
    onPointerDown,
    onPointerMove,
    onPointerUp: finishDrag,
    onPointerCancel: finishDrag,
    onClick: () => {
      if (suppressClickRef.current || props.hidden === true) return
      props.onClick()
    },
  },
    h('svg', {
      width: 15,
      height: 15,
      viewBox: '0 0 20 20',
      fill: 'none',
      stroke: 'currentColor',
      strokeWidth: 1.8,
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
      'aria-hidden': 'true',
      focusable: 'false',
    },
      h('path', { d: 'M3.5 4.5h13a1.5 1.5 0 0 1 1.5 1.5v7.2a1.5 1.5 0 0 1-1.5 1.5H8.2L4.2 17.5v-2.8H3.5A1.5 1.5 0 0 1 2 13.2V6a1.5 1.5 0 0 1 1.5-1.5z' }),
      h('path', { d: 'M6.8 8.7h6.4' }),
      h('path', { d: 'M6.8 11.4h4' }),
    ),
    h('span', { className: 'sw-im-fab-lbl' }, '工作台助手'),
    approval > 0
      ? h('span', {
        className: 'sw-im-fab-badge is-approval',
        'aria-label': `${approval} 项待审批`,
      }, approval > 99 ? '99+' : String(approval))
      : anomaly > 0
        ? h('span', {
          className: 'sw-im-fab-badge',
          'aria-label': `${anomaly} 项哨兵异常`,
        }, anomaly > 99 ? '99+' : String(anomaly))
        : (running > 0
          ? h('span', { className: 'sw-im-fab-dot', 'aria-hidden': 'true' })
          : null),
  )

  return typeof document !== 'undefined' && document.body != null
    ? createPortal(ball, document.body)
    : ball
}
