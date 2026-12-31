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
import type { OriginalItemMeta } from '../api.js'
import { API, apiGet, apiPost } from './http.js'
import { clearImStreamDomHighlights, collectImBlockMatches, imRenderBlockKey, splitImHighlightSegments, syncImStreamDomHighlights, type ImRemoteThreadHit } from './im-search.js'
export { collectImBlockMatches, imRenderBlockKey, splitImHighlightSegments }
import { hasActiveWorkspaceModalOverlay, setDocumentImResizing, type ImDockSide } from './im-dock-state.js'
export { hasActiveWorkspaceModalOverlay, type ImDockSide }
import { resolveCatalogProviderForModel, useAvailableModels } from './node-config-editors.js'
import { Sheet, sameProjDir, type Node } from './ui-shared.js'
import { MOBILE_BACK_PRIORITY, useMobileBackHandler } from './mobile-back-nav.js'
import { buildImCenterActionsBlock1, buildImCenterActionsBlock2, buildImCenterActionsBlock3, buildImCenterActionsBlock4, buildImCenterActionsBlock5 } from './im-center-actions.js'
import { renderImCenterModalNode } from './im-center-view.js'
import {
  collectPrecedingReceiptFollowKeys,
  compactFollowActionLabel,
  displayAttachFileName,
  doneLabelOfImTool,
  fmtAttachBytes,
  formatBatchConfirmToast,
  formatImTranscriptMarkdown,
  formatToolArgsReadable,
  groupImMessages,
  groupImMessagesForRender,
  isConfirmReceiptUserText,
  isPurePostReceiptAckBlock,
  parseConfirmSubNodeLeaves,
  resolveConfirmFollowUiAction,
  summarizeConfirmErrorMessage,
  uiActionTargetKey,
  type ChatUiActionView,
  type ConfirmSubNodeLeafView,
  type ImAttachmentView,
  type ImLiveProgressView,
  type ImMessageView,
  type ImProcessGroupView,
  type ImProcessStepView,
  type ImRenderBlock,
  type ImToolSummaryView,
  type ImTranscriptDiagnosisInput,
  type ImTranscriptInput,
  type ReadableToolArgRow,
  type ReadableToolArgsResult,
} from './im-transcript.js'
export {
  collectPrecedingReceiptFollowKeys,
  compactFollowActionLabel,
  displayAttachFileName,
  doneLabelOfImTool,
  fmtAttachBytes,
  formatBatchConfirmToast,
  formatImTranscriptMarkdown,
  formatToolArgsReadable,
  groupImMessages,
  groupImMessagesForRender,
  isConfirmReceiptUserText,
  isPurePostReceiptAckBlock,
  parseConfirmSubNodeLeaves,
  resolveConfirmFollowUiAction,
  summarizeConfirmErrorMessage,
  uiActionTargetKey,
  type ChatUiActionView,
  type ConfirmSubNodeLeafView,
  type ImAttachmentView,
  type ImLiveProgressView,
  type ImMessageView,
  type ImProcessGroupView,
  type ImProcessStepView,
  type ImRenderBlock,
  type ImToolSummaryView,
  type ImTranscriptDiagnosisInput,
  type ImTranscriptInput,
  type ReadableToolArgRow,
  type ReadableToolArgsResult,
}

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

export interface ConfirmLocalEntry {
  status: 'confirmed' | 'cancelled' | 'superseded' | 'expired' | 'error'
  message?: string
  uiAction?: ChatUiActionView
}

export interface MessageUiActionsSummary {
  pendingConfirmTokens: string[]
  errorConfirmTokens: string[]
  errorCount: number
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
 *  - 将本地执行报错（`error`）与 `expired` 严格区分收集，便于行内显式展示原因与一键重试；
 *  - 当按钮总数 > 6 且含过期按钮，或存在 >= 2 个过期按钮时，默认将过期按钮折叠为单行汇总条；
 *  - 当非确认类的快捷跳转/查看按钮 > 5 个时，默认折叠为单行列表，避免平铺刷屏。
 */
export function classifyMessageUiActions(
  acts: readonly ChatUiActionView[] | undefined,
  confirmLocalMap: Readonly<Record<string, ConfirmLocalEntry | undefined>> = {},
): MessageUiActionsSummary {
  const pendingConfirmTokens: string[] = []
  const seenPending = new Set<string>()
  const errorConfirmTokens: string[] = []
  const seenError = new Set<string>()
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
    } else if (status === 'error') {
      if (!seenError.has(tok)) {
        seenError.add(tok)
        errorConfirmTokens.push(tok)
      }
    } else if (status === 'expired') {
      expiredIndices.add(i)
    }
  }
  const expiredCount = expiredIndices.size
  return {
    pendingConfirmTokens,
    errorConfirmTokens,
    errorCount: errorConfirmTokens.length,
    expiredIndices,
    expiredCount,
    shortcutCount,
    shouldShowBatchBar: pendingConfirmTokens.length >= 2,
    shouldCollapseExpired: expiredCount >= 2 || (list.length > 6 && expiredCount >= 1),
    shouldCollapseShortcuts: shortcutCount > 5,
  }
}

/** 纯函数：提取 `confirm_action` 的简洁可读标题（confirmSummary 优先，次选清洗后的 confirmPreview，最后兜底 label） */
export function formatConfirmActionTitle(
  act: Pick<ChatUiActionView, 'confirmSummary' | 'confirmPreview' | 'label'>,
): string {
  const humanize = (input: string): string => {
    let s = input.replace(/\s+/g, ' ').trim()
    if (s === '') return ''
    s = s
      .replace(/「([^」]+?)（[a-zA-Z]{1,12}[-_]?\d{1,5}）」/g, '「$1」')
      .replace(/「_源[\\/](?:媒体|图|表格|内容源[\\/]节)[\\/]([^」]+)」/g, '「$1」')
      .replace(/（ID[：:]\s*[A-Za-z0-9_.-]+）/g, '')
      .replace(/（[a-zA-Z]{1,12}[-_]?\d{1,5}(?:[、,，\s]+[a-zA-Z]{1,12}[-_]?\d{1,5})*(?:\s*等)?）/g, '')
      .replace(/（viewBox\s+[^）]*字节）/g, '')
    const devParamRe = /(?:mode=(?:patch|replace|append)|该节点当前已确认|字数\s*\d+\s*→\s*\d+|\+0\s*字|应用\s*\d+\s*处修改)/i
    const cleanInner = (inner: string): string => inner
      .replace(/mode=(?:patch|replace|append)[，,\s]*/gi, '')
      .replace(/[；;]\s*该节点当前已确认[^）]*/g, '')
      .replace(/该节点当前已确认[^）]*/g, '')
      .replace(/字数\s*\d+\s*→\s*\d+[，,\s]*/g, '')
      .replace(/\+0\s*字[，,\s]*/g, '')
      .replace(/应用\s*(\d+)\s*处修改/g, '改 $1 处')
      .replace(/[，,；;\s]*…$/, '')
      .replace(/^[，,；;\s]+|[，,；;\s]+$/g, '')
      .replace(/[，,]{2,}/g, '，')
      .trim()
    s = s.replace(/（([^）]*)）$/, (full, inner: string) => {
      if (!devParamRe.test(inner)) return full
      const cleaned = cleanInner(inner)
      return cleaned !== '' ? `（${cleaned}）` : ''
    })
    s = s.replace(/（([^）]*)…$/, (full, inner: string) => {
      if (!devParamRe.test(inner)) return full
      const cleaned = cleanInner(inner)
      return cleaned !== '' ? `（${cleaned}）` : ''
    })
    return s.replace(/（）$/, '').trim()
  }
  const summary = typeof act.confirmSummary === 'string' ? act.confirmSummary.trim() : ''
  if (summary !== '') {
    const cleanSummary = humanize(summary)
    if (cleanSummary !== '') {
      return cleanSummary.length > 80 ? cleanSummary.slice(0, 79) + '…' : cleanSummary
    }
    return summary
  }
  let preview = typeof act.confirmPreview === 'string' ? act.confirmPreview.replace(/\s+/g, ' ').trim() : ''
  if (preview !== '') {
    preview = preview
      .replace(/^(?:【已拦截[^】]*】\s*)+/, '')
      .replace(/^将修改全局场景《[^》]*》节点库（[^）]*）[：:]\s*/, '')
      .replace(/^将修改全局场景《[^》]*》节点库[：:]\s*/, '')
      .replace(/^将在全局(?:场景库|封面库|配套材料库)中/, '')
      .replace(/^将更新全局场景/, '更新场景')
      .replace(/^将修改全局封面库封面/, '修改封面')
      .replace(/^将修改全局配套材料模板/, '修改配套材料模板')
      .replace(/^将从 Word 文件/, '从 Word 文件')
      .replace(/^将(?=(?:修改|新建|更新|创建|导入|撤回|原位修改|向|为|把|按|在))/, '')
      .replace(/[。；;]\s*注意[：:]将修改全局[^。]*。?$/, '')
      .replace(/[；;]\s*影响后续新建项目[^。；]*$/, '')
      .replace(/（已拦截(?:同轮自批|未经确认的直接落盘)[：:][^）]*）$/, '')
      .trim()
    preview = humanize(preview)
    if (preview !== '') {
      return preview.length > 80 ? preview.slice(0, 79) + '…' : preview
    }
  }
  const label = typeof act.label === 'string' ? act.label.trim() : ''
  return label !== '' ? label : '待确认操作'
}

export type SerialConfirmItemOutcome = 'confirmed' | 'cancelled' | 'superseded' | 'expired' | 'error'

export interface ConfirmAutoReceiptOption {
  enabled: boolean
  remainingPendingCount: number
  title?: string
  priorConfirmedItems?: ReadonlyArray<{ title?: string; message?: string }>
}

/**
 * 纯函数：根据本次真实落盘结果构造简洁客观的确认结果回执，附带去重截断（≤120 字/条、最多 8 条）的落盘摘要。
 * 绝不硬塞“请继续下一步”，由助手结合上下文自主决定直接进入下一步还是简明收尾。
 */
export function buildConfirmReceiptMessage(
  results: ReadonlyArray<{ title?: string; message?: string }>,
): string {
  const genericMessages = new Set(['已确认并执行完成', '已确认并完成落盘'])
  const items: string[] = []
  const seen = new Set<string>()
  let totalCount = 0
  for (const r of results) {
    const rawMsg = typeof r?.message === 'string' ? r.message.replace(/\s+/g, ' ').trim() : ''
    const rawTitle = typeof r?.title === 'string' ? r.title.replace(/\s+/g, ' ').trim() : ''
    const preferred = rawMsg !== '' && !genericMessages.has(rawMsg)
      ? rawMsg
      : (rawTitle !== '' ? rawTitle : rawMsg)
    if (preferred === '') continue
    const clipped = preferred.length > 120 ? preferred.slice(0, 119) + '…' : preferred
    if (seen.has(clipped)) continue
    seen.add(clipped)
    totalCount += 1
    if (items.length < 8) items.push(clipped)
  }
  if (totalCount === 0) return '已确认执行上述操作。'
  if (totalCount === 1) return `已确认执行：${items[0]}`
  const header = totalCount > items.length
    ? `已确认执行以上 ${totalCount} 项操作（展示前 ${items.length} 项）：`
    : `已确认执行以上 ${totalCount} 项操作：`
  return `${header}\n${items.map((line) => `- ${line}`).join('\n')}`
}

export interface ConfirmFailureFeedbackInput {
  confirmed?: ReadonlyArray<{ title?: string; message?: string }>
  failed: ReadonlyArray<{ title?: string; error?: string }>
}

/**
 * 纯函数：构造审批执行失败（或部分成功、部分失败）后一键发给助手修复的反馈消息。
 *  - 保留单条 error 最多 220 字（title 最多 60 字、confirmed 摘要最多 120 字），去重并各最多展示前 8 条；
 *  - 若同时含已确认落盘项与失败项，分段列出已落盘项（避免重复提交）与失败项完整报错；
 *  - 若清洗后无有效失败项，返回客观兜底提示。
 */
export function buildConfirmFailureFeedbackMessage(
  input: ConfirmFailureFeedbackInput,
): string {
  const genericConfirmed = new Set(['已确认并执行完成', '已确认并完成落盘'])
  const confirmedItems: string[] = []
  const seenConfirmed = new Set<string>()
  let confirmedTotal = 0
  for (const r of input?.confirmed ?? []) {
    const rawMsg = typeof r?.message === 'string' ? r.message.replace(/\s+/g, ' ').trim() : ''
    const rawTitle = typeof r?.title === 'string' ? r.title.replace(/\s+/g, ' ').trim() : ''
    const preferred = rawMsg !== '' && !genericConfirmed.has(rawMsg)
      ? rawMsg
      : (rawTitle !== '' ? rawTitle : rawMsg)
    if (preferred === '') continue
    const clipped = preferred.length > 120 ? preferred.slice(0, 119) + '…' : preferred
    if (seenConfirmed.has(clipped)) continue
    seenConfirmed.add(clipped)
    confirmedTotal += 1
    if (confirmedItems.length < 8) confirmedItems.push(clipped)
  }

  const failedItems: Array<{ title: string; error: string }> = []
  const seenFailed = new Set<string>()
  let failedTotal = 0
  for (const f of input?.failed ?? []) {
    const rawTitle = typeof f?.title === 'string' ? f.title.replace(/\s+/g, ' ').trim() : ''
    const rawErr = typeof f?.error === 'string' ? f.error.replace(/\s+/g, ' ').trim() : ''
    if (rawTitle === '' && rawErr === '') continue
    const title = rawTitle.length > 60 ? rawTitle.slice(0, 59) + '…' : rawTitle
    const errText = rawErr !== '' ? rawErr : '执行失败'
    const error = errText.length > 220 ? errText.slice(0, 219) + '…' : errText
    const dedupeKey = `${title}\0${error}`
    if (seenFailed.has(dedupeKey)) continue
    seenFailed.add(dedupeKey)
    failedTotal += 1
    if (failedItems.length < 8) failedItems.push({ title, error })
  }

  if (failedTotal === 0) {
    return '确认执行失败，请检查报错并重新提交。'
  }

  const formatFailedBullet = (f: { title: string; error: string }): string => (
    f.title !== '' ? `- ${f.title}：${f.error}` : `- ${f.error}`
  )

  if (confirmedTotal === 0) {
    if (failedTotal === 1) {
      const only = failedItems[0]
      const errWithStop = /[。！？.!?]$/.test(only.error) ? only.error : `${only.error}。`
      return only.title !== ''
        ? `确认执行失败（${only.title}）：${errWithStop}请根据报错修正后重新提交。`
        : `确认执行失败：${errWithStop}请根据报错修正后重新提交。`
    }
    const header = failedTotal > failedItems.length
      ? `以下 ${failedTotal} 项确认执行失败（展示前 ${failedItems.length} 项），请根据报错修正后重新提交：`
      : `以下 ${failedTotal} 项确认执行失败，请根据报错修正后重新提交：`
    return `${header}\n${failedItems.map(formatFailedBullet).join('\n')}`
  }

  const confirmedHeader = confirmedTotal > confirmedItems.length
    ? `已确认落盘 ${confirmedTotal} 项（展示前 ${confirmedItems.length} 项，请勿重复提交）：`
    : `已确认落盘 ${confirmedTotal} 项（请勿重复提交）：`
  const confirmedSection = `${confirmedHeader}\n${confirmedItems.map((line) => `- ${line}`).join('\n')}`
  const failedHeader = failedTotal > failedItems.length
    ? `以下 ${failedTotal} 项执行失败（展示前 ${failedItems.length} 项），请仅针对失败项修正后重新提交：`
    : `以下 ${failedTotal} 项执行失败，请仅针对失败项修正后重新提交：`
  const failedSection = `${failedHeader}\n${failedItems.map(formatFailedBullet).join('\n')}`
  return `${confirmedSection}\n\n${failedSection}`
}

export interface PendingConfirmReceiptEntry {
  dir: string
  threadId: string
  items: Array<{ title?: string; message?: string }>
}

/**
 * 纯函数：将确认回执项合入延迟发送队列；
 *  - 同 `(dir, threadId)` 内按 `(title, message)` 合并追加并去重；
 *  - 切换会话或项目时直接以最新条目覆盖，绝不跨会话串发。
 */
export function enqueuePendingConfirmReceipt(
  current: PendingConfirmReceiptEntry | null,
  next: PendingConfirmReceiptEntry,
): PendingConfirmReceiptEntry {
  const normalize = (it: { title?: string; message?: string }): { title?: string; message?: string } => {
    const title = typeof it?.title === 'string' ? it.title.replace(/\s+/g, ' ').trim() : ''
    const message = typeof it?.message === 'string' ? it.message.replace(/\s+/g, ' ').trim() : ''
    return {
      ...(title !== '' ? { title } : {}),
      ...(message !== '' ? { message } : {}),
    }
  }
  const dedupe = (
    list: ReadonlyArray<{ title?: string; message?: string }>,
  ): Array<{ title?: string; message?: string }> => {
    const out: Array<{ title?: string; message?: string }> = []
    const seen = new Set<string>()
    for (const raw of list) {
      const it = normalize(raw)
      const key = `${it.title ?? ''}\0${it.message ?? ''}`
      if (seen.has(key)) continue
      seen.add(key)
      out.push(it)
    }
    return out
  }
  const sameScope = current != null
    && current.dir === next.dir
    && current.threadId === next.threadId
  const items = sameScope
    ? dedupe([...current.items, ...next.items])
    : dedupe(next.items)
  return {
    dir: next.dir,
    threadId: next.threadId,
    items,
  }
}

/**
 * 纯函数：尝试从延迟回执队列中出队发送；
 *  - 队列为空或已切换项目/会话时清空过期队列并返回 `itemsToSend: null`；
 *  - 当前仍处于思考/发送/回执占用态时保持原队列等待不丢失；
 *  - 一旦恢复空闲且匹配当前会话，一次性取出全部合并项并置空队列。
 */
export function takePendingConfirmReceipt(
  current: PendingConfirmReceiptEntry | null,
  scope: { dir: string; threadId: string; isThinking: boolean; sending: boolean; receiptBusy: boolean },
): { next: PendingConfirmReceiptEntry | null; itemsToSend: Array<{ title?: string; message?: string }> | null } {
  if (current == null) {
    return { next: null, itemsToSend: null }
  }
  if (current.dir !== scope.dir || current.threadId !== scope.threadId || scope.threadId === '') {
    return { next: null, itemsToSend: null }
  }
  if (scope.isThinking || scope.sending || scope.receiptBusy) {
    return { next: current, itemsToSend: null }
  }
  return {
    next: null,
    itemsToSend: current.items.map((it) => ({ ...it })),
  }
}

export interface SerialConfirmBatchResult {
  total: number
  confirmed: number
  cancelled: number
  superseded: number
  expired: number
  failed: number
  results: Array<{ token: string; outcome: SerialConfirmItemOutcome }>
}

/**
 * 纯函数：按顺序串行执行多个待确认动作（避免并发写冲突）；
 * 任一项失败、已替代或已过期时记录并继续处理剩余项，不阻断查看其余项结果。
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
  let superseded = 0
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
    else if (outcome === 'superseded') superseded += 1
    else if (outcome === 'expired') expired += 1
    else failed += 1
    results.push({ token, outcome })
    onProgress?.(i + 1, total, token, outcome)
  }
  return { total, confirmed, cancelled, superseded, expired, failed, results }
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
  lastTokPerSec?: number
  model?: string
  reasoningEffort?: string
}

interface ImDiagCardView extends ImAlertView {
  oneLine: string
  markdown: string
}

export interface ImMessagesResp {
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
  liveProgress?: ImLiveProgressView | null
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
  side?: ImDockSide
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
  /** Prompt 283 / Prompt 467：语音便签「发给助手」或脚本「AI 生成代码」预填草稿请求（按 seq 递增单次消费） */
  initialDraftReq?: { seq: number; text: string; createNewThread?: boolean; threadTitle?: string } | null
  toast: (msg: string) => void
  onClose: () => void
  onFocusUnit: (unitId: string, keepOpen?: boolean) => void
  onDockLayoutChange?: (state: ImDockLayoutState) => void
  onPickFiles?: (unitId: string) => void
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
  return sameProjDir(a, b)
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
  contentHits?: Readonly<Record<string, { hitCount: number; snippet?: string }>>,
): { items: ImThreadView[]; otherUnitHits: number; otherIdeaHits: number } {
  const q = search.trim().toLowerCase()
  const matchQ = (t: ImThreadView): boolean => {
    if (q === '') return true
    const hay = (t.title + ' ' + t.lastPreview + ' ' + (t.unitId ?? '')).toLowerCase()
    if (hay.includes(q)) return true
    const hit = contentHits?.[t.id]
    return hit != null && hit.hitCount > 0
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
  if (action.kind === 'open_unit') {
    if (action.openDiff === true) {
      if (Array.isArray(action.changedUnits) && action.changedUnits.length >= 2) {
        return `查看本次 ${action.changedUnits.length} 节修改的版本对比 →`
      }
      if (
        typeof action.fromVersion === 'number' && Number.isInteger(action.fromVersion) && action.fromVersion >= 1
        && typeof action.toVersion === 'number' && Number.isInteger(action.toVersion) && action.toVersion >= 1
      ) {
        return `对比 v${action.fromVersion}→v${action.toVersion} →`
      }
      return '查看版本对比 →'
    }
    return nodeTag !== '' ? `定位到节点（${nodeTag}） →` : '定位节点 →'
  }
  if (action.kind === 'open_xlsx') {
    const rel = typeof action.fileRel === 'string' ? action.fileRel.trim().replace(/\\/g, '/') : ''
    const fileName = rel !== '' ? (rel.split('/').pop() || rel) : ''
    return fileName !== '' ? `在线查看/编辑「${fileName}」` : '在线查看/编辑 Excel →'
  }
  if (action.kind === 'open_deliverable') return '打开配套材料 →'
  if (action.kind === 'open_view') {
    const viewMap: Record<string, string> = {
      project: '进入项目工作台 →',
      deliverables: '打开配套材料 →',
      versions: '查看版本历史 →',
      assemble: '前往合稿与排版 →',
      assemble_history: '查看历史成稿 →',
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
export const IM_DOCK_SIDE_KEY = 'sw-im-dock-side'
const IM_MODAL_MIN_W = 640
const IM_MODAL_MIN_H = 420
export const IM_MODAL_MARGIN = 12
export const IM_MODAL_TOP_SAFE = 48
const IM_MODAL_NARROW_W = 780
const IM_MOBILE_BP = 768
/** 右侧并排停靠所需的最小视口宽度（折叠屏内屏/窄平板 <960px 时点击定位改为自动收起助手，留全宽给主工作台） */
export const IM_DOCK_MIN_VP_W = 960
const IM_DETAIL_CACHE_MAX = 20
const IM_THREADS_SCOPE_CACHE_MAX = 24
const IM_DEFAULT_VISIBLE_BLOCKS = 16

export interface ImThreadsScopeCacheEntry {
  threads: ImThreadView[]
  counts: { total: number; ideas: number; units: number; running: number; alerts: number }
}

// 模块级会话与草稿缓存：关闭/卸载/重开之间保留选中会话、会话列表、消息详情与未发送草稿（0ms 瞬显）
const imLastThreadByDir = new Map<string, string>()
const imLastTabByDir = new Map<string, ImTab>()
const imDraftByThread = new Map<string, string>()
const imOrigNameByRef = new Map<string, string>()
const imStagedByThread = new Map<string, string[]>()
const imDetailCacheStore = new Map<string, ImMessagesResp>()
const imThreadsCacheByScope = new Map<string, ImThreadsScopeCacheEntry>()

function getCachedImThreadsForScope(scope: string): ImThreadsScopeCacheEntry | undefined {
  const hit = imThreadsCacheByScope.get(scope)
  if (hit !== undefined) {
    imThreadsCacheByScope.delete(scope)
    imThreadsCacheByScope.set(scope, hit)
  }
  return hit
}

function putCachedImThreadsForScope(scope: string, entry: ImThreadsScopeCacheEntry): void {
  if (imThreadsCacheByScope.has(scope)) {
    imThreadsCacheByScope.delete(scope)
  } else if (imThreadsCacheByScope.size >= IM_THREADS_SCOPE_CACHE_MAX) {
    const oldest = imThreadsCacheByScope.keys().next().value
    if (oldest !== undefined) imThreadsCacheByScope.delete(oldest)
  }
  imThreadsCacheByScope.set(scope, entry)
}

/** 仅单测使用：清空工作台助手客户端模块级会话与消息缓存 */
export function clearImClientCacheForTest(): void {
  imDetailCacheStore.clear()
  imThreadsCacheByScope.clear()
  imLastThreadByDir.clear()
  imLastTabByDir.clear()
  imDraftByThread.clear()
  imStagedByThread.clear()
}
// Prompt 242：仅记录本次在输入框中通过 stageUploadFiles 新上传且非重复的未发送附件，供点击 × 时安全丢弃磁盘暂存文件
const imFreshUploadsByThread = new Map<string, Set<string>>()
// Prompt 467：模块级已消费预填请求序号，防止弹窗关闭后重开或严格模式重复消费同一序号
let imConsumedDraftReqSeq = 0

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

/** 读取上次记忆的停靠方向（首次默认 'right'，安全兜底） */
export function readSavedDockSide(storage?: Pick<Storage, 'getItem'> | null): ImDockSide {
  try {
    const store = storage === undefined ? (typeof localStorage !== 'undefined' ? localStorage : null) : storage
    return store?.getItem(IM_DOCK_SIDE_KEY) === 'left' ? 'left' : 'right'
  } catch {
    return 'right'
  }
}

/** 保存用户选择的停靠方向偏好 */
export function saveDockSide(side: ImDockSide, storage?: Pick<Storage, 'setItem'> | null): void {
  try {
    const store = storage === undefined ? (typeof localStorage !== 'undefined' ? localStorage : null) : storage
    store?.setItem(IM_DOCK_SIDE_KEY, side === 'left' ? 'left' : 'right')
  } catch { /* 存储不可用时静默降级 */ }
}

/** 停靠方向左右互切（'right' <-> 'left'） */
export function toggleDockSide(cur: ImDockSide): ImDockSide {
  return cur === 'left' ? 'right' : 'left'
}

export type ImResizeDir = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw'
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

/** 计算桌面端左/右侧并排定位时的浮窗几何与工作台避让宽度（自动避开顶部 48px 标题栏安全区） */
export function computeImDockBox(
  vp: { w: number; h: number },
  keepWidth?: number,
  side: ImDockSide = 'right',
): { w: number; h: number; offsetX: number; offsetY: number; workbenchReserveW: number; side: ImDockSide } {
  const availH = Math.max(280, vp.h - IM_MODAL_TOP_SAFE - IM_MODAL_MARGIN)
  const maxDockW = Math.max(400, Math.min(Math.round(vp.w * 0.62), vp.w - IM_MODAL_MARGIN * 2))
  const defaultDockW = Math.max(400, Math.min(520, Math.round(vp.w * 0.40)))
  const w = typeof keepWidth === 'number' && Number.isFinite(keepWidth) && keepWidth >= 380
    ? Math.round(Math.min(maxDockW, Math.max(380, keepWidth)))
    : Math.round(Math.min(maxDockW, defaultDockW))
  const h = Math.round(availH)
  const resolvedSide: ImDockSide = side === 'left' ? 'left' : 'right'
  const absOffsetX = Math.max(0, Math.round((vp.w - w) / 2 - IM_MODAL_MARGIN))
  const offsetX = resolvedSide === 'left' ? -absOffsetX : absOffsetX
  return {
    w,
    h,
    offsetX,
    offsetY: 0,
    workbenchReserveW: w + 16,
    side: resolvedSide,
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

const IM_DISMISSED_DIAG_KEY = 'sw-im-dismissed-diag'

function diagDismissKeyOf(threadId: string, diag: { code?: string; at?: string } | null | undefined): string {
  return `${threadId}::${diag?.code ?? ''}::${diag?.at ?? ''}`
}

function readDismissedDiagMap(): Record<string, 1> {
  try {
    if (typeof sessionStorage === 'undefined') return {}
    const raw = sessionStorage.getItem(IM_DISMISSED_DIAG_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as unknown
    if (parsed == null || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const out: Record<string, 1> = {}
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (k !== '' && (v === 1 || v === true)) out[k] = 1
    }
    return out
  } catch {
    return {}
  }
}

function writeDismissedDiagMap(map: Record<string, 1>): void {
  try {
    if (typeof sessionStorage === 'undefined') return
    const keys = Object.keys(map)
    const trimmed = keys.length > 80
      ? Object.fromEntries(keys.slice(-80).map((k) => [k, 1]))
      : map
    sessionStorage.setItem(IM_DISMISSED_DIAG_KEY, JSON.stringify(trimmed))
  } catch { /* ignore */ }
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
  const cachedScopeInit = getCachedImThreadsForScope(scopeDir)
  const [threads, setThreads] = useState<ImThreadView[]>(() => cachedScopeInit?.threads ?? [])
  const [counts, setCounts] = useState(() => cachedScopeInit?.counts ?? { total: 0, ideas: 0, units: 0, running: 0, alerts: 0 })
  const [activeId, setActiveId] = useState<string>(() => initialTid)
  const [mobileView, setMobileView] = useState<'list' | 'chat'>(() => (
    (props.initialThreadId != null && props.initialThreadId !== '') || isHomeDir ? 'chat' : 'list'
  ))
  const [maximized, setMaximized] = useState(false)
  const [pinnedWindow, setPinnedWindow] = useState<boolean>(() => readSavedModalPinned())
  const [dockSide, setDockSide] = useState<ImDockSide | null>(null)
  const [preferredDockSide, setPreferredDockSide] = useState<ImDockSide>(() => readSavedDockSide())
  const dockedRight = dockSide != null
  const [dockedUnitId, setDockedUnitId] = useState('')
  const [vp, setVp] = useState<{ w: number; h: number }>(() => getImViewport())
  const [customSize, setCustomSize] = useState<{ w: number; h: number } | null>(() => readSavedModalSize())
  const [offset, setOffset] = useState<{ x: number; y: number }>({ x: 0, y: 0 })
  const [interacting, setInteracting] = useState(false)
  const [confirmDeleteId, setConfirmDeleteId] = useState('')
  const [deletingThreadId, setDeletingThreadId] = useState('')
  const [dismissedDiagMap, setDismissedDiagMap] = useState<Record<string, 1>>(() => readDismissedDiagMap())
  const preDockModalSnapRef = useRef<{
    customSize: { w: number; h: number } | null
    offset: { x: number; y: number }
    pinnedWindow: boolean
    maximized: boolean
  } | null>(null)
  /** Prompt 253：跨项目/从首页点击 open_unit 触发桌面端贴边分栏时，保留切域后的贴边状态、方向与留白宽度 */
  const preserveDockOnNextScopeRef = useRef<{ unitId: string; width: number; side: ImDockSide } | null>(null)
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

  const [detail, setDetail] = useState<ImMessagesResp | null>(() => {
    if (initialTid === '') return null
    const hit = imDetailCacheStore.get(imThreadCacheKey(scopeDir, initialTid))
    return hit != null && hit.threadId === initialTid ? hit : null
  })
  const [loadingMsgs, setLoadingMsgs] = useState(false)
  const [visibleBlockLimit, setVisibleBlockLimit] = useState<number>(IM_DEFAULT_VISIBLE_BLOCKS)
  const imDetailCacheRef = useRef<Map<string, ImMessagesResp>>(imDetailCacheStore)
  const loadMsgsSeqRef = useRef<Map<string, number>>(new Map())
  const [streamError, setStreamError] = useState('')
  const [diagExpanded, setDiagExpanded] = useState(false)
  const [clearingAlerts, setClearingAlerts] = useState(false)
  const autoExpandedDiagKeyRef = useRef<Set<string>>(new Set())
  const [expandedProcKeys, setExpandedProcKeys] = useState<Record<string, boolean>>({})
  const [editingTitle, setEditingTitle] = useState(false)
  const [titleDraft, setTitleDraft] = useState('')
  const [renamingTitle, setRenamingTitle] = useState(false)
  const [draft, setDraft] = useState<string>(() => (
    initialTid !== '' ? (imDraftByThread.get(imThreadCacheKey(scopeDir, initialTid)) ?? '') : ''
  ))
  const lastDraftReqSeqRef = useRef(imConsumedDraftReqSeq)
  const draftReqInFlightSeqRef = useRef(0)
  const [sending, setSending] = useState(false)
  const sendingRef = useRef(false)
  sendingRef.current = sending
  const isThinkingRef = useRef(false)
  const confirmReceiptBusyRef = useRef(false)
  const pendingConfirmReceiptRef = useRef<PendingConfirmReceiptEntry | null>(null)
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
  const [expandedConfirmGroupMap, setExpandedConfirmGroupMap] = useState<Record<string, boolean>>({})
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

  // 模型与推理等级（复用 ModelEffortPicker；按当前会话角色对齐最新全局/角色默认模型回显）
  const { catalog: rawModelCatalog, loading: modelCatalogLoading } = useAvailableModels(true)
  const activeThreadKind = useMemo(
    () => threads.find((t) => t.id === activeId)?.kind,
    [threads, activeId],
  )
  const modelCatalog = useMemo(() => {
    if (rawModelCatalog == null) return null
    const isUnitRole = activeThreadKind === 'unit' || (activeThreadKind == null && tab === 'unit')
    const roleEff = isUnitRole ? rawModelCatalog.roleDefaults?.writer : rawModelCatalog.roleDefaults?.im
    if (roleEff == null || roleEff.model === '') return rawModelCatalog
    return {
      ...rawModelCatalog,
      defaultProvider: roleEff.provider || rawModelCatalog.defaultProvider,
      defaultModel: roleEff.model,
      defaultReasoningEffort: roleEff.reasoningEffort,
    }
  }, [rawModelCatalog, activeThreadKind, tab])
  const [selProvider, setSelProvider] = useState('')
  const [selModel, setSelModel] = useState('')
  const [selEffort, setSelEffort] = useState('')
  const effectiveSelProvider = useMemo(
    () => resolveCatalogProviderForModel(modelCatalog, selProvider, selModel),
    [modelCatalog, selProvider, selModel],
  )
  useEffect(() => {
    if (selModel !== '' && effectiveSelProvider !== '' && effectiveSelProvider !== selProvider) {
      setSelProvider(effectiveSelProvider)
    }
  }, [selModel, selProvider, effectiveSelProvider])
  const selModelSpecRef = useRef({ provider: '', model: '', effort: '' })
  selModelSpecRef.current = { provider: effectiveSelProvider, model: selModel, effort: selEffort }
  const modelPickSeqRef = useRef(0)
  const userPickedModelThreadRef = useRef<{
    key: string
    provider: string
    model: string
    effort: string
    seq: number
  } | null>(null)

  // + 号 Portal 菜单 & 全局文件管理快选浮层
  const [plusOpen, setPlusOpen] = useState(false)
  const [plusPos, setPlusPos] = useState<{ bottom: number; left: number } | null>(null)
  const [origPopOpen, setOrigPopOpen] = useState(false)
  const [origItems, setOrigItems] = useState<OriginalItemMeta[]>([])
  const [origLoading, setOrigLoading] = useState(false)
  const [origSearch, setOrigSearch] = useState('')

  // 「存入节点补充」目标节点选择状态
  const [saveTargetMsgId, setSaveTargetMsgId] = useState('')
  const [saveTargetUnitId, setSaveTargetUnitId] = useState(() => props.selectedUnitId || (props.nodes[0]?.id ?? ''))
  const [savingNote, setSavingNote] = useState(false)

  // Prompt 246：顶栏「复制记录」短暂已复制态与定时器清理
  // 双层搜索状态：左栏跨会话全文命中表 + 右栏当前对话内查找
  const [remoteSearchHits, setRemoteSearchHits] = useState<Record<string, ImRemoteThreadHit>>({})
  const [remoteSearching, setRemoteSearching] = useState(false)
  const [chatSearchOpen, setChatSearchOpen] = useState(false)
  const [chatSearchQ, setChatSearchQ] = useState('')
  const [chatSearchIdx, setChatSearchIdx] = useState(0)
  const chatSearchInputRef = useRef<HTMLInputElement | null>(null)
  const chatSearchScrollSeqRef = useRef(0)

  const [copiedTranscript, setCopiedTranscript] = useState(false)
  const copiedTranscriptTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [toolOutputModal, setToolOutputModal] = useState<{
    tool: ImToolSummaryView
    loading: boolean
    error: string
    detail: {
      callId?: string
      name: string
      ok: boolean
      durationMs?: number
      argsText: string
      resultText: string
      resultChars: number
      resultLines: number
    } | null
    copied: boolean
  } | null>(null)
  const toolOutputReqSeqRef = useRef(0)
  const toolOutputCopyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => {
    setCopiedTranscript(false)
    if (copiedTranscriptTimerRef.current != null) {
      clearTimeout(copiedTranscriptTimerRef.current)
      copiedTranscriptTimerRef.current = null
    }
    toolOutputReqSeqRef.current += 1
    setToolOutputModal(null)
    if (toolOutputCopyTimerRef.current != null) {
      clearTimeout(toolOutputCopyTimerRef.current)
      toolOutputCopyTimerRef.current = null
    }
  }, [activeId, scopeDir])
  useEffect(() => () => {
    if (copiedTranscriptTimerRef.current != null) {
      clearTimeout(copiedTranscriptTimerRef.current)
      copiedTranscriptTimerRef.current = null
    }
    if (toolOutputCopyTimerRef.current != null) {
      clearTimeout(toolOutputCopyTimerRef.current)
      toolOutputCopyTimerRef.current = null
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
    curOx: number
    curOy: number
    vp: { w: number; h: number }
    pendingClientX: number
    pendingClientY: number
    rafId: number | null
    changed: boolean
  } | null>(null)
  useEffect(() => () => {
    const st = resizeStateRef.current
    if (st != null) {
      if (st.rafId != null && typeof cancelAnimationFrame === 'function') {
        try { cancelAnimationFrame(st.rafId) } catch { /* ignore */ }
      }
      resizeStateRef.current = null
    }
    setDocumentImResizing(false)
  }, [])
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
  const origPopRef = useRef<HTMLDivElement | null>(null)
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const activeIdRef = useRef(activeId)
  const { loadMessages, loadThreads } = buildImCenterActionsBlock1({ activeId, activeIdRef, imDetailCacheRef, imLastThreadByDir, imThreadCacheKey, loadMsgsSeqRef, modelPickSeqRef, pickDefaultActiveThreadId, props, putCachedImThreadsForScope, scopeDirRef, setActiveId, setCounts, setDetail, setLoadingMsgs, setStreamError, setThreads, tabRef, userPickedModelThreadRef })

  // Prompt 283 / Prompt 467：消费预填草稿请求；createNewThread=true 时自动新建 0 上下文日常会话并切入写入草稿
  useEffect(() => {
    const req = props.initialDraftReq
    if (req == null || req.seq <= Math.max(imConsumedDraftReqSeq, lastDraftReqSeqRef.current)) return
    if (draftReqInFlightSeqRef.current === req.seq) return
    imConsumedDraftReqSeq = req.seq
    lastDraftReqSeqRef.current = req.seq
    const txt = req.text.trim()
    if (txt === '') return

    const focusComposerEnd = (): void => {
      setTimeout(() => {
        const ta = taRef.current ?? modalRef.current?.querySelector('textarea')
        if (ta instanceof HTMLTextAreaElement) {
          ta.focus()
          const len = ta.value.length
          try { ta.setSelectionRange(len, len) } catch { /* ignore */ }
        }
      }, 60)
    }

    if (req.createNewThread !== true) {
      setDraft((prev) => (prev.trim() === '' ? txt : `${prev.trim()}\n${txt}`))
      focusComposerEnd()
      return
    }

    draftReqInFlightSeqRef.current = req.seq
    const reqDir = scopeDirRef.current
    const reqTitle = typeof req.threadTitle === 'string' && req.threadTitle.trim() !== ''
      ? req.threadTitle.trim()
      : undefined
    let alive = true
    void (async () => {
      try {
        const curModelSpec = selModelSpecRef.current
        const j = await apiPost<{ ok?: boolean; thread?: ImThreadView; error?: string }>(
          API + '/im/thread/create',
          {
            project: reqDir,
            ...(reqTitle != null ? { title: reqTitle } : {}),
            llmProvider: curModelSpec.provider || null,
            model: curModelSpec.model || null,
            reasoningEffort: curModelSpec.effort || null,
          },
        )
        if (!alive || scopeDirRef.current !== reqDir) return
        if (j.ok !== true || j.thread == null) {
          props.toast(j.error ?? '新建日常会话失败')
          setDraft((prev) => (prev.trim() === '' ? txt : `${prev.trim()}\n${txt}`))
          focusComposerEnd()
          return
        }
        const newTid = j.thread.id
        imDraftByThread.set(imThreadCacheKey(reqDir, newTid), txt)
        imLastThreadByDir.set(reqDir, newTid)
        tabRef.current = 'idea'
        activeIdRef.current = newTid
        setTab('idea')
        await loadThreads(reqDir)
        if (!alive || scopeDirRef.current !== reqDir) return
        setActiveId(newTid)
        setMobileView('chat')
        setDraft(txt)
        focusComposerEnd()
      } catch (e) {
        if (!alive) return
        props.toast(e instanceof Error ? e.message : '新建日常会话失败')
        setDraft((prev) => (prev.trim() === '' ? txt : `${prev.trim()}\n${txt}`))
        focusComposerEnd()
      } finally {
        if (draftReqInFlightSeqRef.current === req.seq) draftReqInFlightSeqRef.current = 0
      }
    })()
    return () => { alive = false }
  }, [props.initialDraftReq?.seq])

  // Prompt 248：严格按 scopeDir 无条件切域（首页 ↔ 项目 / 项目 A ↔ 项目 B），清空上一域展示态，彻底消除串线
  useEffect(() => {
    const prev = prevDirRef.current
    prevDirRef.current = scopeDir
    if (prev === scopeDir) return
    const keepDock = preserveDockOnNextScopeRef.current
    preserveDockOnNextScopeRef.current = null
    if (keepDock != null && vp.w >= IM_DOCK_MIN_VP_W && vp.h >= 500) {
      setDockSide(keepDock.side)
      setDockedUnitId(scopeDir !== HOME_IM_SCOPE ? keepDock.unitId : '')
      onDockLayoutChangeRef.current?.({ active: true, width: keepDock.width, side: keepDock.side })
    } else if (dockSide != null && vp.w >= IM_DOCK_MIN_VP_W && vp.h >= 500) {
      const box = computeImDockBox(vp, customSize?.w, dockSide)
      setDockedUnitId('')
      onDockLayoutChangeRef.current?.({ active: true, width: box.workbenchReserveW, side: dockSide })
    } else {
      preDockModalSnapRef.current = null
      setDockSide(null)
      setDockedUnitId('')
      onDockLayoutChangeRef.current?.({ active: false, width: 0 })
    }
    const cachedNextScope = getCachedImThreadsForScope(scopeDir)
    const nextTab = normalizeTabForScope(scopeDir, imLastTabByDir.get(scopeDir))
    const savedTid = imLastThreadByDir.get(scopeDir) ?? ''
    const nextTid = isThreadInScope(scopeDir, savedTid) ? savedTid : ''
    const nextCachedDetail = nextTid !== ''
      ? imDetailCacheStore.get(imThreadCacheKey(scopeDir, nextTid))
      : undefined
    setScopeMenuOpen(false)
    setScopeFilter('')
    setThreads(cachedNextScope?.threads ?? [])
    setCounts(cachedNextScope?.counts ?? { total: 0, ideas: 0, units: 0, running: 0, alerts: 0 })
    setDetail(nextCachedDetail != null && nextCachedDetail.threadId === nextTid ? nextCachedDetail : null)
    setStreamError('')
    setConfirmDeleteId('')
    setEditingTitle(false)
    setTitleDraft('')
    setDraft('')
    setStagedFiles([])
    setSearch('')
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

    const stopPolling = (): void => {
      if (pollTimer != null) {
        clearInterval(pollTimer)
        pollTimer = null
      }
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
              if (isHomeDirRef.current) onHomeRefreshRef.current?.()
              else onRefreshStateRef.current?.()
            }
          } catch { /* ignore */ }
          scheduleRefresh()
        }
        const onThreadUpdatedEv = (rawEv: Event): void => {
          try {
            const payload = JSON.parse((rawEv as MessageEvent).data as string) as {
              boardChanged?: boolean
              unitId?: string
              threadId?: string
            }
            if (payload.boardChanged === true && !isHomeDirRef.current) {
              onRefreshStateRef.current?.()
              if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
                const uid = typeof payload.unitId === 'string' && payload.unitId.trim() !== ''
                  ? payload.unitId.trim()
                  : (typeof payload.threadId === 'string' && payload.threadId.startsWith('unit:') ? payload.threadId.slice(5).trim() : '')
                if (uid !== '') {
                  window.dispatchEvent(new CustomEvent('solution:im-unit-updated', {
                    detail: { project: reqDir, unitId: uid },
                  }))
                }
              }
            }
          } catch { /* ignore */ }
          scheduleRefresh()
        }
        es.addEventListener('progress', onEv)
        es.addEventListener('alert', onEv)
        es.addEventListener('message', onMsgEv)
        es.addEventListener('thread_updated', onThreadUpdatedEv)
        es.addEventListener('done', onEv)
        es.onopen = () => {
          stopPolling()
        }
        es.onerror = (rawEv: Event) => {
          const rawData = (rawEv as MessageEvent).data
          if (typeof rawData === 'string' && rawData !== '') {
            try {
              const payload = JSON.parse(rawData) as { threadId?: string; error?: string }
              if (payload.threadId === activeIdRef.current && typeof payload.error === 'string' && payload.error !== '') {
                setStreamError(payload.error)
              }
            } catch { /* ignore */ }
            scheduleRefresh()
            return
          }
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
    setVisibleBlockLimit(IM_DEFAULT_VISIBLE_BLOCKS)
    if (activeId === '') {
      setDetail(null)
      setLoadingMsgs(false)
      setSaveTargetMsgId('')
      setDiagExpanded(false)
      setExpandedProcKeys({})
      setEditingTitle(false)
      setTitleDraft('')
      setPlusOpen(false)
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
    setAborting(false)
    const cacheMap = imDetailCacheRef.current
    const cached = cacheMap.get(ck)
    if (cached != null && cached.threadId === activeId) {
      cacheMap.delete(ck)
      cacheMap.set(ck, cached)
      setDetail(cached)
      setLoadingMsgs(false)
      void loadMessages(activeId, true, scopeDir)
    } else {
      setDetail((prev) => (prev?.threadId === activeId ? prev : null))
      setLoadingMsgs(true)
      void loadMessages(activeId, false, scopeDir)
    }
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

  // 统一派生当前 activeId 对应的展示详情，避免切会话首帧滞留旧 detail 导致派生状态分裂
  const cachedDisplayDetail = activeId !== ''
    ? imDetailCacheRef.current.get(imThreadCacheKey(scopeDir, activeId))
    : undefined
  const displayDetail = activeId === ''
    ? null
    : (detail != null && detail.threadId === activeId
      ? detail
      : (cachedDisplayDetail != null && cachedDisplayDetail.threadId === activeId ? cachedDisplayDetail : null))
  const displayLoadingMsgs = loadingMsgs || (activeId !== '' && displayDetail == null && detail != null && detail.threadId !== activeId)

  const effectiveDiagCard = useMemo((): ImDiagCardView | null => {
    const dc = displayDetail?.diagCard ?? null
    if (dc == null || displayDetail == null) return null
    if (dc.shouldAbort === true) return dc
    const k = diagDismissKeyOf(displayDetail.threadId, dc)
    return dismissedDiagMap[k] === 1 ? null : dc
  }, [displayDetail, dismissedDiagMap])

  const effectiveDisplayDetail = useMemo((): ImMessagesResp | null => {
    if (displayDetail == null) return null
    if (displayDetail.diagCard === effectiveDiagCard) return displayDetail
    return { ...displayDetail, diagCard: effectiveDiagCard }
  }, [displayDetail, effectiveDiagCard])

  // 首次切入或打开带有高危哨兵止损诊断卡的会话时自动展开一次，用户手动收起后同一告警不再被轮询强制展开
  useEffect(() => {
    if (activeId === '' || displayDetail == null || displayDetail.threadId !== activeId) return
    if (effectiveDiagCard == null || effectiveDiagCard.shouldAbort !== true) return
    const diagKey = `${scopeDir}::${diagDismissKeyOf(displayDetail.threadId, effectiveDiagCard)}`
    if (autoExpandedDiagKeyRef.current.has(diagKey)) return
    autoExpandedDiagKeyRef.current.add(diagKey)
    setDiagExpanded(true)
  }, [scopeDir, activeId, displayDetail?.threadId, effectiveDiagCard?.shouldAbort, effectiveDiagCard?.code, effectiveDiagCard?.at])

  // 当 displayDetail 加载完当前会话的模型设置时，同步选择器初始态（若用户在加载中已手动切换则以用户选择为准）
  useEffect(() => {
    if (displayDetail == null) return
    const ck = imThreadCacheKey(scopeDir, displayDetail.threadId)
    const picked = userPickedModelThreadRef.current
    if (picked != null && picked.key === ck) {
      setSelProvider(picked.provider)
      setSelModel(picked.model)
      setSelEffort(picked.effort)
      return
    }
    setSelProvider(displayDetail.llmProvider ?? '')
    setSelModel(displayDetail.model ?? '')
    setSelEffort(displayDetail.reasoningEffort ?? '')
  }, [displayDetail?.threadId])

  const handleModelPickerChange = (next: { provider: string; model: string; effort: string }): void => {
    setSelProvider(next.provider)
    setSelModel(next.model)
    setSelEffort(next.effort)
    const tid = activeIdRef.current
    const reqDir = scopeDirRef.current
    if (tid === '') return
    const ck = imThreadCacheKey(reqDir, tid)
    const seq = modelPickSeqRef.current + 1
    modelPickSeqRef.current = seq
    userPickedModelThreadRef.current = {
      key: ck,
      provider: next.provider,
      model: next.model,
      effort: next.effort,
      seq,
    }
    const nextProvVal = next.provider || null
    const nextModelVal = next.model || null
    const nextEffVal = next.effort || null
    const cached = imDetailCacheRef.current.get(ck)
    if (cached != null) {
      imDetailCacheRef.current.set(ck, {
        ...cached,
        llmProvider: nextProvVal,
        model: nextModelVal,
        reasoningEffort: nextEffVal,
      })
    }
    setDetail((cur) => (cur != null && cur.threadId === tid
      ? { ...cur, llmProvider: nextProvVal, model: nextModelVal, reasoningEffort: nextEffVal }
      : cur))
    setThreads((prev) => prev.map((t) => (t.id === tid
      ? { ...t, llmProvider: nextProvVal, model: nextModelVal, reasoningEffort: nextEffVal }
      : t)))
    void apiPost<{
      ok?: boolean
      llmProvider?: string | null
      model?: string | null
      reasoningEffort?: string | null
    }>(API + '/im/thread/model', {
      project: reqDir,
      threadId: tid,
      llmProvider: nextProvVal,
      model: nextModelVal,
      reasoningEffort: nextEffVal,
    }).then((j) => {
      if (j?.ok !== true || modelPickSeqRef.current !== seq) return
      const finalProv = j.llmProvider ?? ''
      const finalModel = j.model ?? ''
      const finalEff = j.reasoningEffort ?? ''
      if (userPickedModelThreadRef.current?.seq === seq) {
        userPickedModelThreadRef.current = {
          key: ck,
          provider: finalProv,
          model: finalModel,
          effort: finalEff,
          seq,
        }
      }
      const c2 = imDetailCacheRef.current.get(ck)
      if (c2 != null) {
        imDetailCacheRef.current.set(ck, {
          ...c2,
          llmProvider: finalProv || null,
          model: finalModel || null,
          reasoningEffort: finalEff || null,
        })
      }
      if (scopeDirRef.current === reqDir && activeIdRef.current === tid) {
        setSelProvider(finalProv)
        setSelModel(finalModel)
        setSelEffort(finalEff)
        setDetail((cur) => (cur != null && cur.threadId === tid
          ? { ...cur, llmProvider: finalProv || null, model: finalModel || null, reasoningEffort: finalEff || null }
          : cur))
      }
      setThreads((prev) => prev.map((t) => (t.id === tid
        ? { ...t, llmProvider: finalProv || null, model: finalModel || null, reasoningEffort: finalEff || null }
        : t)))
      if (tid.startsWith('unit:') && !isHomeDirRef.current) {
        onRefreshStateRef.current?.()
      }
    }).catch(() => { /* 网络抖动不阻断本地选择，下次发送仍会显式携带并持久化 */ })
  }

  // 消息流自动滚到底部（会话内查找开启且有关键词时不抢夺滚动条）
  useEffect(() => {
    if (chatSearchOpen && chatSearchQ.trim() !== '') return
    const el = streamRef.current
    if (el == null) return
    el.scrollTop = el.scrollHeight
  }, [displayDetail?.threadId, displayDetail?.messages.length, displayDetail?.diagCard?.code])

  // 桌面端若在管理弹窗/预览窗已打开时呼出工作台助手，自动沿用上次停靠方向进入并排分屏，杜绝遮挡下层工作台
  useEffect(() => {
    const curVp = getImViewport()
    if (curVp.w < IM_DOCK_MIN_VP_W || curVp.h < 500) return
    if (dockSide != null || !hasActiveWorkspaceModalOverlay()) return
    if (preDockModalSnapRef.current == null) {
      preDockModalSnapRef.current = {
        customSize: customSize != null ? { ...customSize } : null,
        offset: { ...offset },
        pinnedWindow,
        maximized,
      }
    }
    const targetSide = preferredDockSide
    const box = computeImDockBox(curVp, undefined, targetSide)
    setPinnedWindow(true)
    setMaximized(false)
    setDockSide(targetSide)
    setDockedUnitId('')
    setCustomSize({ w: box.w, h: box.h })
    setOffset({ x: box.offsetX, y: box.offsetY })
    setMobileView('chat')
    onDockLayoutChangeRef.current?.({ active: true, width: box.workbenchReserveW, side: targetSide })
  }, [props.openSeq, props.initialDraftReq?.seq])

  // 卸载时无条件清理搜索高亮并通知工作台退出并排定位
  useEffect(() => () => {
    clearImStreamDomHighlights()
    preDockModalSnapRef.current = null
    onDockLayoutChangeRef.current?.({ active: false, width: 0 })
  }, [])

  // 左栏跨会话全文检索（160ms 防抖请求 GET /im/search）
  useEffect(() => {
    const q = search.trim()
    if (q === '') {
      setRemoteSearchHits({})
      setRemoteSearching(false)
      return
    }
    let alive = true
    setRemoteSearching(true)
    const timer = setTimeout(() => {
      void apiGet<{ ok?: boolean; query?: string; hits?: ImRemoteThreadHit[] }>(
        API + '/im/search?project=' + encodeURIComponent(scopeDir) + '&q=' + encodeURIComponent(q),
      ).then((j) => {
        if (!alive) return
        if (j.ok === true && Array.isArray(j.hits)) {
          const nextMap: Record<string, ImRemoteThreadHit> = {}
          for (const hItem of j.hits) {
            if (hItem != null && typeof hItem.threadId === 'string' && hItem.hitCount > 0) {
              nextMap[hItem.threadId] = hItem
            }
          }
          setRemoteSearchHits(nextMap)
        }
      }).catch(() => { /* 离线或网络抖动退回标题/摘要匹配 */ }).finally(() => {
        if (alive) setRemoteSearching(false)
      })
    }, 160)
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [scopeDir, search])

  // Ctrl+F / Cmd+F 呼出当前会话内查找
  useEffect(() => {
    if (typeof window === 'undefined') return
    const onFindShortcut = (e: KeyboardEvent): void => {
      if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey) return
      if (e.key.toLowerCase() !== 'f') return
      const target = (e.target as globalThis.Node | null) ?? (typeof document !== 'undefined' ? document.activeElement : null)
      const insideModal = target != null && modalRef.current != null && modalRef.current.contains(target)
      if (!insideModal && pinnedWindow && vp.w > IM_MOBILE_BP) return
      e.preventDefault()
      e.stopPropagation()
      setMobileView('chat')
      setChatSearchOpen(true)
      setTimeout(() => {
        chatSearchInputRef.current?.focus()
        chatSearchInputRef.current?.select()
      }, 0)
    }
    window.addEventListener('keydown', onFindShortcut, true)
    return () => window.removeEventListener('keydown', onFindShortcut, true)
  }, [pinnedWindow, vp.w])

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
      if (toolOutputModal != null) {
        e.stopPropagation()
        toolOutputReqSeqRef.current += 1
        setToolOutputModal(null)
        return
      }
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
      if (origPopOpen) { e.stopPropagation(); setOrigPopOpen(false); return }
      if (plusOpen) { e.stopPropagation(); setPlusOpen(false); return }
      if (chatSearchOpen) {
        const activeEl = typeof document !== 'undefined' ? document.activeElement : null
        if (!pinnedWindow || vp.w <= IM_MOBILE_BP || (activeEl != null && modalRef.current?.contains(activeEl))) {
          e.stopPropagation()
          setChatSearchOpen(false)
          clearImStreamDomHighlights()
          return
        }
      }
      if (pinnedWindow && vp.w > IM_MOBILE_BP) {
        const activeEl = typeof document !== 'undefined' ? document.activeElement : null
        if (activeEl == null || modalRef.current == null || !modalRef.current.contains(activeEl)) return
      }
      handleModalCloseRef.current()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [toolOutputModal, scopeMenuOpen, previewImg, confirmDeleteId, deletingThreadId, plusOpen, origPopOpen, pinnedWindow, vp.w])

  // 点击外部关闭 + 号浮层 / 文件库快选浮层
  useEffect(() => {
    if (!plusOpen && !origPopOpen) return
    const onDown = (e: MouseEvent): void => {
      const target = e.target as globalThis.Node | null
      if (target == null) return
      if (plusBtnRef.current?.contains(target)) return
      if (plusMenuRef.current?.contains(target)) return
      if (origPopRef.current?.contains(target)) return
      setPlusOpen(false)
      setOrigPopOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [plusOpen, origPopOpen])

  const activeThread = useMemo(
    () => threads.find((t) => t.id === activeId) ?? null,
    [threads, activeId],
  )

  const filteredResult = useMemo(
    () => filterImThreadsForTab(threads, tab, search, isHomeDir, remoteSearchHits),
    [threads, tab, search, isHomeDir, remoteSearchHits],
  )

  const activeRenderBlocks = useMemo(
    () => (displayDetail != null ? groupImMessagesForRender(displayDetail.messages, displayDetail.status === 'doing' || displayDetail.status === 'review') : []),
    [displayDetail?.messages, displayDetail?.status],
  )
  const activeTailProcKey = useMemo(() => {
    for (let idx = activeRenderBlocks.length - 1; idx >= 0; idx -= 1) {
      const blk = activeRenderBlocks[idx]
      if (blk == null) continue
      if (blk.kind === 'user') break
      if (blk.kind === 'process_only' && blk.process != null) return blk.process.key
      if (blk.process != null) return blk.process.key
    }
    return ''
  }, [activeRenderBlocks])

  // 运行中首条工具步骤从内存 liveProgress 落盘成为正式执行过程条时，无缝迁移 __live__ 展开态避免瞬间弹回折叠
  useEffect(() => {
    if (activeTailProcKey !== '' && expandedProcKeys.__live__ === true) {
      setExpandedProcKeys((prev) => {
        if (prev.__live__ !== true) return prev
        const next: Record<string, boolean> = { ...prev, [activeTailProcKey]: true }
        delete next.__live__
        return next
      })
    } else if (
      displayDetail != null
      && displayDetail.status !== 'doing'
      && displayDetail.status !== 'review'
      && expandedProcKeys.__live__ === true
    ) {
      setExpandedProcKeys((prev) => {
        if (prev.__live__ !== true) return prev
        const next: Record<string, boolean> = { ...prev }
        delete next.__live__
        return next
      })
    }
  }, [activeTailProcKey, displayDetail?.status, expandedProcKeys.__live__])
  const chatSearchResult = useMemo(
    () => (chatSearchOpen && chatSearchQ.trim() !== ''
      ? collectImBlockMatches(activeRenderBlocks, chatSearchQ, { displayAttachFileName, doneLabelOfImTool })
      : { occurrences: [], blockHitCounts: {}, procHitKeys: {} }),
    [activeRenderBlocks, chatSearchOpen, chatSearchQ],
  )
  const totalChatMatches = chatSearchResult.occurrences.length
  const safeChatMatchIdx = totalChatMatches > 0
    ? ((chatSearchIdx % totalChatMatches) + totalChatMatches) % totalChatMatches
    : 0
  const activeChatOccurrence = totalChatMatches > 0 ? chatSearchResult.occurrences[safeChatMatchIdx] : null

  // 跳到位于折叠「执行过程」内的命中项时，自动展开该过程条以便直接看到高亮文本
  useEffect(() => {
    const pk = activeChatOccurrence?.procKey
    if (pk != null && pk !== '' && expandedProcKeys[pk] !== true) {
      setExpandedProcKeys((prev) => ({ ...prev, [pk]: true }))
    }
  }, [activeChatOccurrence?.procKey])

  const prevScrollKeyRef = useRef('')
  useEffect(() => {
    if (!chatSearchOpen || chatSearchQ.trim() === '') {
      prevScrollKeyRef.current = ''
      clearImStreamDomHighlights()
      return
    }
    const scrollKey = `${displayDetail?.threadId ?? ''}::${chatSearchQ.trim()}::${safeChatMatchIdx}::${chatSearchScrollSeqRef.current}`
    const shouldScroll = scrollKey !== prevScrollKeyRef.current
    prevScrollKeyRef.current = scrollKey
    const raf = typeof requestAnimationFrame === 'function'
      ? requestAnimationFrame(() => {
        syncImStreamDomHighlights(
          streamRef.current,
          chatSearchQ,
          safeChatMatchIdx,
          activeChatOccurrence?.blockKey,
          shouldScroll,
        )
      })
      : setTimeout(() => {
        syncImStreamDomHighlights(
          streamRef.current,
          chatSearchQ,
          safeChatMatchIdx,
          activeChatOccurrence?.blockKey,
          shouldScroll,
        )
      }, 0)
    return () => {
      if (typeof cancelAnimationFrame === 'function' && typeof raf === 'number') cancelAnimationFrame(raf)
      else clearTimeout(raf as ReturnType<typeof setTimeout>)
    }
  }, [chatSearchOpen, chatSearchQ, safeChatMatchIdx, activeChatOccurrence?.blockKey, displayDetail?.threadId, displayDetail?.messages.length, expandedProcKeys])

  const imSearch = {
    remoteSearchHits,
    remoteSearching,
    chatSearchOpen,
    chatSearchQ,
    totalChatMatches,
    safeChatMatchIdx,
    activeBlockKey: activeChatOccurrence?.blockKey ?? '',
    blockHitCounts: chatSearchResult.blockHitCounts,
    chatSearchInputRef,
    toggleChatSearch: () => {
      setChatSearchOpen((prev) => {
        const next = !prev
        if (next) {
          if (chatSearchQ.trim() === '' && search.trim() !== '') {
            setChatSearchQ(search.trim())
            setChatSearchIdx(0)
          }
          setTimeout(() => {
            chatSearchInputRef.current?.focus()
            chatSearchInputRef.current?.select()
          }, 0)
        } else {
          clearImStreamDomHighlights()
        }
        return next
      })
    },
    closeChatSearch: () => {
      setChatSearchOpen(false)
      clearImStreamDomHighlights()
    },
    onChangeChatSearchQ: (val: string) => {
      chatSearchScrollSeqRef.current += 1
      setChatSearchQ(val)
      setChatSearchIdx(0)
    },
    stepChatSearch: (delta: number) => {
      if (totalChatMatches <= 0) return
      chatSearchScrollSeqRef.current += 1
      setChatSearchIdx((cur) => ((cur + delta) % totalChatMatches + totalChatMatches) % totalChatMatches)
    },
    openThreadFromSearch: (tid: string) => {
      const q = search.trim()
      if (q !== '') {
        const hit = remoteSearchHits[tid]
        const targetTid = hit?.matchedIn === 'review' && tid.startsWith('unit:')
          ? 'review:' + tid.slice('unit:'.length)
          : tid
        setActiveId(targetTid)
        chatSearchScrollSeqRef.current += 1
        setChatSearchQ(q)
        setChatSearchIdx(0)
        setChatSearchOpen(true)
      } else {
        setActiveId(tid)
      }
    },
  }
  const filteredThreads = filteredResult.items

  const hasCriticalAlert = useMemo(
    () => threads.some((t) => t.alert?.shouldAbort === true),
    [threads],
  )

  const { commitRenameIdea, createNewIdea, deleteIdea, handleAttachmentPrimaryClick, handleCompDragLeave, handleCompDragOver, handleCompDrop, handlePaste, isThinking, openOriginalsQuickPicker, openOrLocateImAttachment, removeStagedFile, stageUploadFiles, startRenameIdea, triggerImAttachmentDownload } = buildImCenterActionsBlock2({ activeId, activeIdRef, clipboardImageExtOf, deletingThreadId, detail: displayDetail, displayAttachFileName, dragOver, editingTitle, extractClipboardUploadFiles, imDetailCacheRef, imDraftByThread, imFreshUploadsByThread, imLastThreadByDir, imStagedByThread, imThreadCacheKey, imThreadsCacheByScope, isAnonymousClipboardImage, isPreviewableImageExt, loadThreads, plusBtnRef, plusPos, props, putCachedImThreadsForScope, readAsDataUrl, renamingTitle, scopeDirRef, selModelSpecRef, setActiveId, setConfirmDeleteId, setDeletingThreadId, setDetail, setDraft, setDragOver, setEditingTitle, setMobileView, setOrigItems, setOrigLoading, setOrigPopOpen, setOrigSearch, setPlusOpen, setPlusPos, setPreviewImg, setPreviewImgErr, setRenamingTitle, setStagedFiles, setTab, setTitleDraft, setUploading, stagedBytesRef, taRef, titleDraft })
  isThinkingRef.current = isThinking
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

  const { clearAlertAndRerun, clearAllNonAbortAlerts, dismissDiagAlert, handleAbort, handleBatchConfirmUiActions, handleConfirmUiAction, handleSend, saveReplyToUnitNote, togglePlusMenu } = buildImCenterActionsBlock3({ aborting, activeId, activeIdRef, batchConfirmState, buildConfirmReceiptMessage, clearingAlerts, confirmBusyMap, confirmReceiptBusyRef, detail: effectiveDisplayDetail, diagDismissKeyOf, draft, enqueuePendingConfirmReceipt, imDraftByThread, imFreshUploadsByThread, imStagedByThread, imThreadCacheKey, isThinkingRef, loadMessages, loadThreads, pendingConfirmReceiptRef, plusBtnRef, plusOpen, props, runSerialConfirmBatch, savingNote, scopeDirRef, selEffort, selModel, selProvider: effectiveSelProvider, sending, sendingRef, setAborting, setActiveId, setBatchConfirmState, setClearingAlerts, setConfirmBusyMap, setConfirmLocalMap, setDiagExpanded, setDismissedDiagMap, setDraft, setMobileView, setOrigPopOpen, setPlusOpen, setPlusPos, setSaveTargetMsgId, setSavingNote, setSending, setStagedFiles, setStreamError, setTab, stagedFiles, taRef, threads, writeDismissedDiagMap })

  // 流式思考或发送态下入队的确认回执：待恢复空闲且仍停留在原会话时自动补发，杜绝吞失
  useEffect(() => {
    const taken = takePendingConfirmReceipt(pendingConfirmReceiptRef.current, {
      dir: scopeDirRef.current,
      threadId: activeIdRef.current || activeId,
      isThinking,
      sending,
      receiptBusy: confirmReceiptBusyRef.current,
    })
    pendingConfirmReceiptRef.current = taken.next
    if (taken.itemsToSend == null) return
    const receiptMsg = buildConfirmReceiptMessage(taken.itemsToSend)
    confirmReceiptBusyRef.current = true
    void handleSend(receiptMsg, { ignoreStaged: true, fromAutoReceipt: true })
      .finally(() => {
        confirmReceiptBusyRef.current = false
      })
  }, [isThinking, sending, activeId, props.dir, scopeDir])

  const jumpToDiagAlert = (): void => {
    setDiagExpanded(true)
    const scrollNow = (): void => {
      const stream = streamRef.current
      if (stream == null) return
      const bar = stream.querySelector('.sw-im-alertbar') as HTMLElement | null
      if (bar != null && typeof bar.scrollIntoView === 'function') {
        bar.scrollIntoView({ behavior: 'smooth', block: 'end' })
      } else {
        stream.scrollTop = stream.scrollHeight
      }
    }
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(scrollNow)
    else setTimeout(scrollNow, 0)
  }

  const statusText = useMemo(() => {
    const st = displayDetail?.status ?? activeThread?.status ?? 'idle'
    const fallbackAlert = activeThread?.alert?.shouldAbort === true ? activeThread.alert : null
    const alert = effectiveDiagCard ?? fallbackAlert
    const title = alert != null ? (alert.summary || ('oneLine' in alert ? alert.oneLine : '') || '') : ''
    if (alert != null && alert.shouldAbort === true) return { text: '哨兵止损', cls: 'is-alert', title, clickable: true }
    if (st === 'doing') return { text: '生成中', cls: 'is-run', title: '', clickable: false }
    if (st === 'review') return { text: 'AI审查中', cls: 'is-run', title: '', clickable: false }
    if (alert != null) return { text: '异常提示', cls: 'is-warn', title, clickable: true }
    if (st === 'pending') return { text: '待生成', cls: '', title: '', clickable: false }
    return { text: '', cls: '', title: '', clickable: false }
  }, [displayDetail?.status, activeThread, effectiveDiagCard])

  // Prompt 181 / Prompt 194：监听窗口尺寸变化，实时重新钳制自定义尺寸与偏移，保证绝不侵入顶部 48px 安全区或超出可视区
  useEffect(() => {
    if (typeof window === 'undefined') return
    const onWinResize = (): void => {
      const nextVp = getImViewport()
      setVp(nextVp)
      if (dockSide != null) {
        if (nextVp.w < IM_DOCK_MIN_VP_W || nextVp.h < 500) {
          preDockModalSnapRef.current = null
          setDockSide(null)
          setDockedUnitId('')
          onDockLayoutChangeRef.current?.({ active: false, width: 0 })
          return
        }
        const box = computeImDockBox(nextVp, customSize?.w, dockSide)
        setCustomSize({ w: box.w, h: box.h })
        setOffset({ x: box.offsetX, y: box.offsetY })
        onDockLayoutChangeRef.current?.({ active: true, width: box.workbenchReserveW, side: dockSide })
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
  }, [customSize, dockSide])

  const { canDesktopResize, canDockRight, canRenameActive, canSend, clampedCustom, clampedOffset, enterDock, enterRightDock, exitDockMode, focusAndDockUnit, handleModalClose, hasAnyMetric, isCompactDock, isDesktop, isGlobalActive, isNarrowModal, isPinnedActive, isReviewView, metrics, onHeaderDoubleClick, onHeaderPointerDown, onHeaderPointerMove, onHeaderPointerUp, onResizePointerDown, onResizePointerMove, onResizePointerUp, plusPortal, sendActionLabel, showHighContextHint, showStopBtn, showTokens, showTurnStep, showUnitMat, switchDockSide, toggleMaximized, togglePinnedWindow, triggerUiAction } = buildImCenterActionsBlock4({ HOME_IM_SCOPE, IM_DOCK_MIN_VP_W, IM_MOBILE_BP, IM_MODAL_MARGIN, IM_MODAL_MIN_H, IM_MODAL_MIN_W, IM_MODAL_NARROW_W, IM_MODAL_TOP_SAFE, activeId, activeThread, clampImModalOffset, clampImModalSize, computeImDockBox, customSize, detail: displayDetail, dockSide, dockedRight, dockedUnitId, draft, fileInputRef, getImViewport, handleModalCloseRef, imSvg, isGlobalImThreadId, isHomeDir, isSameProjectDir, maskDownRef, maximized, modalRef, moveStateRef, offset, onDockLayoutChangeRef, openOriginalsQuickPicker, pinnedWindow, plusMenuRef, plusOpen, plusPos, preDockModalSnapRef, preferredDockSide, preserveDockOnNextScopeRef, props, resizeStateRef, saveDockSide, saveModalPinned, saveModalSize, sending, setCustomSize, setDockSide, setDockedUnitId, setInteracting, setMaximized, setMobileView, setOffset, setPinnedWindow, setPlusOpen, setPreferredDockSide, shouldShowHighContextHint, stagedFiles, toggleDockSide, uploading, vp })

  const filteredOrigItems = useMemo(() => {
    const q = origSearch.trim().toLowerCase()
    if (q === '') return origItems
    return origItems.filter((it) => {
      const hay = [it.title, it.fileName, it.note, ...(it.tags ?? [])].join(' ').toLowerCase()
      return q.split(/\s+/).filter(Boolean).every((t) => hay.includes(t))
    })
  }, [origItems, origSearch])

  const { imgLightboxPortal, origPortal } = buildImCenterActionsBlock5({ filteredOrigItems, fmtAttachBytes, imOrigNameByRef, openOrLocateImAttachment, origItems, origLoading, origPopOpen, origPopRef, origSearch, plusPos, previewImg, previewImgErr, setOrigPopOpen, setOrigSearch, setPreviewImg, setPreviewImgErr, setStagedFiles, stagedBytesRef, stagedFiles, triggerImAttachmentDownload })

  const closeToolOutputModal = (): void => {
    toolOutputReqSeqRef.current += 1
    setToolOutputModal(null)
    if (toolOutputCopyTimerRef.current != null) {
      clearTimeout(toolOutputCopyTimerRef.current)
      toolOutputCopyTimerRef.current = null
    }
  }

  const openToolOutputModal = (tool: ImToolSummaryView): void => {
    const tid = activeIdRef.current || activeId
    const reqDir = scopeDirRef.current || scopeDir
    const seq = ++toolOutputReqSeqRef.current
    setToolOutputModal({ tool, loading: true, error: '', detail: null, copied: false })
    const qs = new URLSearchParams({ project: reqDir, threadId: tid })
    if (typeof tool.callId === 'string' && tool.callId.trim() !== '') qs.set('callId', tool.callId.trim())
    if (typeof tool.name === 'string' && tool.name.trim() !== '') qs.set('name', tool.name.trim())
    if (typeof tool.step === 'number' && Number.isFinite(tool.step) && tool.step > 0) qs.set('step', String(Math.floor(tool.step)))
    void apiGet<{
      ok: boolean
      detail?: {
        callId?: string
        name: string
        ok: boolean
        durationMs?: number
        argsText: string
        resultText: string
        resultChars: number
        resultLines: number
      }
      error?: string
    }>(API + '/im/tool-output?' + qs.toString())
      .then((res) => {
        if (toolOutputReqSeqRef.current !== seq) return
        if (res != null && res.ok === true && res.detail != null) {
          setToolOutputModal((prev) => (prev != null ? { ...prev, loading: false, error: '', detail: res.detail! } : null))
        } else {
          setToolOutputModal((prev) => (prev != null ? {
            ...prev,
            loading: false,
            error: (typeof res?.error === 'string' && res.error.trim() !== '') ? res.error : '该条历史记录未保留原始完整返回（仅含预览摘要）',
          } : null))
        }
      })
      .catch((err) => {
        if (toolOutputReqSeqRef.current !== seq) return
        const msg = err instanceof Error && err.message.trim() !== ''
          ? err.message
          : '加载完整输出失败，请稍后重试'
        setToolOutputModal((prev) => (prev != null ? { ...prev, loading: false, error: msg } : null))
      })
  }

  const copyToolOutputFull = (): void => {
    const fullText = toolOutputModal?.detail?.resultText ?? toolOutputModal?.tool.resultText ?? ''
    if (fullText === '') return
    void copyPlainText(fullText).then((ok) => {
      if (!ok) return
      setToolOutputModal((prev) => (prev != null ? { ...prev, copied: true } : null))
      if (toolOutputCopyTimerRef.current != null) clearTimeout(toolOutputCopyTimerRef.current)
      toolOutputCopyTimerRef.current = setTimeout(() => {
        toolOutputCopyTimerRef.current = null
        setToolOutputModal((prev) => (prev != null ? { ...prev, copied: false } : null))
      }, 1800)
    })
  }

  const toolOutputPortal = (() => {
    if (toolOutputModal == null) return null
    const { tool, loading, error, detail: fullDetail, copied } = toolOutputModal
    const toolLabel = doneLabelOfImTool(tool)
    const toolRawName = (fullDetail?.name ?? tool.name ?? 'tool').trim() || 'tool'
    const isErr = (fullDetail?.ok ?? tool.ok) === false
    const durMs = fullDetail?.durationMs ?? tool.durationMs
    const durText = typeof durMs === 'number' && Number.isFinite(durMs) && durMs >= 0
      ? (durMs < 1000 ? `${Math.round(durMs)}ms` : `${(durMs / 1000).toFixed(1).replace(/\.0$/, '')}s`)
      : ''
    const totalChars = fullDetail?.resultChars ?? tool.resultChars ?? (tool.resultText?.length ?? 0)
    const totalLines = fullDetail?.resultLines ?? 0
    const parsedArgs = formatToolArgsReadable(fullDetail?.argsText ?? tool.argsText)
    const canCopy = !loading && ((fullDetail?.resultText ?? '') !== '' || (tool.resultText ?? '') !== '')
    const sheetEl = h(Sheet, {
      title: `${toolLabel} · ${toolRawName}`,
      wide: true,
      wrapClassName: 'sw-sheetwrap-over sw-im-tool-sheetwrap',
      wrapStyle: { zIndex: 12100 },
      className: 'sw-im-tool-sheet',
      onClose: closeToolOutputModal,
      footer: h('div', { className: 'sw-im-tool-modal-foot' },
        h('button', {
          type: 'button',
          className: 'sw-btn sw-btn-pri',
          disabled: !canCopy,
          onClick: copyToolOutputFull,
        }, copied ? '已复制全文 ✓' : '复制全文'),
        h('button', {
          type: 'button',
          className: 'sw-btn',
          onClick: closeToolOutputModal,
        }, '关闭'),
      ),
    },
      h('div', { className: 'sw-im-tool-modal-meta' },
        h('span', { className: 'sw-im-tool-stat' + (isErr ? ' is-err' : ' is-ok') }, isErr ? '失败' : '成功'),
        durText !== '' ? h('span', { className: 'sw-im-tool-modal-pill' }, `耗时 ${durText}`) : null,
        totalChars > 0
          ? h('span', { className: 'sw-im-tool-modal-pill' },
            `共 ${totalChars.toLocaleString('en-US')} 字` + (totalLines > 0 ? ` · ${totalLines.toLocaleString('en-US')} 行` : ''),
          )
          : null,
      ),
      parsedArgs.rows.length > 0
        ? h('details', { className: 'sw-im-tool-modal-args' },
          h('summary', { className: 'sw-im-tool-modal-args-sum' }, `调用入参（${parsedArgs.rows.length} 项）`),
          h('div', { className: 'sw-im-arg-list is-modal' },
            ...parsedArgs.rows.map((row, idx) => h('div', { key: String(idx), className: 'sw-im-arg-row' + (row.isMultiline ? ' is-multi' : '') },
              h('span', { className: 'sw-im-arg-k' }, row.label),
              h('span', { className: 'sw-im-arg-v' + (row.isMultiline ? ' is-multi' : '') }, row.value),
            )),
            parsedArgs.rawJson != null
              ? h('details', { className: 'sw-im-arg-raw' },
                h('summary', { className: 'sw-im-arg-raw-sum' }, '查看原始参数'),
                h('pre', { className: 'sw-im-tool-code' }, parsedArgs.rawJson),
              )
              : null,
          ),
        )
        : null,
      h('div', { className: 'sw-im-tool-modal-body' },
        loading
          ? h('div', { className: 'sw-im-tool-modal-state' }, '正在读取完整返回内容…')
          : error !== ''
            ? h('div', { className: 'sw-im-tool-modal-errwrap' },
              h('div', { className: 'sw-im-tool-modal-err' }, error),
              (tool.resultText ?? '').trim() !== ''
                ? h('pre', { className: 'sw-im-tool-modal-pre' }, tool.resultText)
                : null,
            )
            : (fullDetail?.resultText ?? '') !== ''
              ? h('pre', { className: 'sw-im-tool-modal-pre' }, fullDetail!.resultText)
              : h('div', { className: 'sw-im-tool-modal-state' }, '（该调用无返回正文）'),
      ),
    )
    return typeof document !== 'undefined' && document.body != null
      ? createPortal(sheetEl as unknown as Parameters<typeof createPortal>[0], document.body)
      : sheetEl
  })()

  const modalInlineStyle = useMemo((): Record<string, string> | undefined => {
    if (!isDesktop || maximized) return undefined
    if (dockedRight) {
      const dockPaneW = clampedCustom != null ? clampedCustom.w + 16 : 536
      return { width: `${dockPaneW}px` }
    }
    const s: Record<string, string> = {}
    if (clampedCustom != null) {
      s.width = `${clampedCustom.w}px`
      s.height = `${clampedCustom.h}px`
    }
    if (clampedOffset.x !== 0 || clampedOffset.y !== 0) {
      s.transform = `translate3d(${clampedOffset.x}px, ${clampedOffset.y}px, 0)`
    }
    return Object.keys(s).length > 0 ? s : undefined
  }, [isDesktop, maximized, dockedRight, clampedCustom, clampedOffset])
  useMobileBackHandler(!isDesktop && mobileView === 'chat', () => setMobileView('list'), '返回会话列表', MOBILE_BACK_PRIORITY.MODAL_PANE)

  const modalNode = renderImCenterModalNode({ HOME_IM_SCOPE, IM_HOME_STARTERS, IM_RESIZE_DIRS, aborting, activeId, activeRenderBlocks, activeThread, batchConfirmState, buildConfirmFailureFeedbackMessage, canDesktopResize, canDockRight, canRenameActive, canSend, classifyMessageUiActions, clearAlertAndRerun, clearAllAlerts: clearAllNonAbortAlerts, clearingAlerts, commitRenameIdea, confirmBusyMap, confirmDelRef, confirmDeleteId, confirmLocalMap, copiedTranscript, imOrigNameByRef, imSearch, copiedTranscriptTimerRef, copyPlainText, counts, createNewIdea, deleteIdea, deletingThreadId, detail: effectiveDisplayDetail, diagExpanded, dismissDiagAlert, displayAttachFileName, dockSide, dockedRight, dockedUnitId, doneLabelOfImTool, draft, dragOver, editingTitle, enterDock, enterRightDock, exitDockMode, expandedConfirmDetailMap, expandedConfirmGroupMap, expandedExpiredMap, expandedProcKeys, expandedShortcutMap, fileInputRef, filteredResult, filteredThreads, fmtAttachBytes, fmtShortTime, focusAndDockUnit, formatConfirmActionTitle, formatImTokenMetricLabel, formatImTokenMetricTitle, formatImTranscriptMarkdown, formatToolArgsReadable, getAttachFileBadge, getIdeaStarterPrompts, handleAbort, handleAttachmentPrimaryClick, handleBatchConfirmUiActions, handleCompDragLeave, handleCompDragOver, handleCompDrop, handleConfirmUiAction, handleModalClose, handleModelPickerChange, handlePaste, handleSend, hasAnyMetric, hasCriticalAlert, imSvg, imgLightboxPortal, interacting, isCompactDock, isDesktop, isGlobalActive, isNarrowModal, isHomeDir, isPinnedActive, isPreviewableImageExt, isReviewView, isThinking, jumpToDiagAlert, loadingMsgs: displayLoadingMsgs, maskDownRef, maximized, metrics, mobileView, modalInlineStyle, modalRef, modelCatalog, modelCatalogLoading, onHeaderDoubleClick, onHeaderPointerDown, onHeaderPointerMove, onHeaderPointerUp, onResizePointerDown, onResizePointerMove, onResizePointerUp, openOriginalsQuickPicker, openOrLocateImAttachment, openToolOutputModal, origPortal, pinnedWindow, plusBtnRef, plusOpen, plusPortal, props, removeStagedFile, saveReplyToUnitNote, saveTargetMsgId, saveTargetUnitId, savingNote, scopeDir, scopeFilter, scopeMenuOpen, scopeWrapRef, search, selEffort, selModel, selProvider: effectiveSelProvider, sendActionLabel, sending, setActiveId, setConfirmDeleteId, setCopiedTranscript, setDiagExpanded, setDraft, setEditingTitle, setExpandedConfirmDetailMap, setExpandedConfirmGroupMap, setExpandedExpiredMap, setExpandedProcKeys, setExpandedShortcutMap, setMobileView, setSaveTargetMsgId, setSaveTargetUnitId, setScopeFilter, setScopeMenuOpen, setSearch, setSelEffort, setSelModel, setSelProvider, setStreamError, setTab, setTitleDraft, setVisibleBlockLimit, showHighContextHint, showStopBtn, showTokens, showTurnStep, showUnitMat, stageUploadFiles, stagedBytesRef, stagedFiles, startRenameIdea, statusText, streamError, streamRef, switchDockSide, taRef, tab, threads, titleDraft, toggleMaximized, togglePinnedWindow, togglePlusMenu, toolOutputPortal, triggerUiAction, uiActionLabelOf, uploading, visibleBlockLimit })

  return typeof document !== 'undefined' && document.body != null
    ? createPortal(modalNode, document.body)
    : modalNode
}

export const IM_FAB_STORAGE_KEY = 'sw-im-fab-pos'

const IM_FAB_FALLBACK_W = 152

const IM_FAB_FALLBACK_H = 48

const IM_FAB_MARGIN = 12

const IM_FAB_DRAG_THRESHOLD = 5
const IM_FAB_LONG_PRESS_MOVE_PX = Math.max(IM_FAB_DRAG_THRESHOLD, 6)
const IM_FAB_LONG_PRESS_MS = 380
const IM_FAB_SLIDE_CANCEL_PX = 48

export interface ImFabSavedPos {
  xRatio: number
  yRatio: number
}

interface ImFabBox {
  w: number
  h: number
}

export interface ImFloatingBallProps {
  /** 高危哨兵止损数（shouldAbort === true，>0 时右上角显示紧凑红底数字角标） */
  anomalyCount: number
  /** 运行中节点/活跃计数（无异常且 >0 时显示呼吸亮绿状态圆点与柔和光晕） */
  runningCount: number
  /** 全工作台正在生成的项目数（可选，用于提示文案区分项目级与节点级运行态） */
  runningProjectCount?: number
  /** 全工作台待审批动作数（>0 时悬浮球闪动提醒，点击直达最早待审批对话） */
  pendingApprovalCount?: number
  /** 全工作台待审批会话数 */
  pendingApprovalThreads?: number
  /** 消息浮窗打开时隐藏，关闭后优雅显现 */
  hidden?: boolean
  /** 是否正处于长按语音录音态 */
  voiceRecording?: boolean
  /** 原地长按 >=380ms 启动语音记录 */
  onVoicePressStart?: () => void
  /** 长按期间上滑超过 48px 切换取消态 */
  onVoiceSlideCancelChange?: (cancel: boolean) => void
  /** 长按松手/中断结束语音记录 */
  onVoicePressEnd?: (cancelled: boolean) => void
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
    longPressed: boolean
    slideCancel: boolean
  } | null>(null)
  const longPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const suppressClickRef = useRef(false)

  const clearLongPressTimer = (): void => {
    if (longPressTimerRef.current != null) {
      clearTimeout(longPressTimerRef.current)
      longPressTimerRef.current = null
    }
  }

  useEffect(() => () => clearLongPressTimer(), [])

  const anomaly = Math.max(0, Math.floor(props.anomalyCount || 0))
  const running = Math.max(0, Math.floor(props.runningCount || 0))
  const runningProjects = Math.max(0, Math.floor(props.runningProjectCount || 0))
  const hasRunning = running > 0 || runningProjects > 0
  const hasRunningDot = anomaly === 0 && hasRunning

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
    clearLongPressTimer()
    const rect = e.currentTarget.getBoundingClientRect()
    const box = measureFabBox(fabRef.current ?? e.currentTarget)
    try { e.currentTarget.setPointerCapture?.(e.pointerId) } catch { /* 兼容不支持 capture 的环境 */ }
    const state = {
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
      longPressed: false,
      slideCancel: false,
    }
    dragRef.current = state
    if (props.onVoicePressStart != null) {
      longPressTimerRef.current = setTimeout(() => {
        longPressTimerRef.current = null
        const cur = dragRef.current
        if (cur == null || cur.pointerId !== state.pointerId || cur.moved) return
        cur.longPressed = true
        try {
          if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
            navigator.vibrate(18)
          }
        } catch { /* ignore */ }
        props.onVoicePressStart?.()
      }, IM_FAB_LONG_PRESS_MS)
    }
  }

  const onPointerMove = (e: { pointerId: number; clientX: number; clientY: number }): void => {
    const d = dragRef.current
    if (d == null || d.pointerId !== e.pointerId) return
    const dx = e.clientX - d.startX
    const dy = e.clientY - d.startY
    // 长按录音态与拖动严格互斥：进入语音态后仅监听上滑取消，绝不拖动胶囊
    if (d.longPressed) {
      const nextCancel = dy < -IM_FAB_SLIDE_CANCEL_PX
      if (nextCancel !== d.slideCancel) {
        d.slideCancel = nextCancel
        props.onVoiceSlideCancelChange?.(nextCancel)
      }
      return
    }
    if (!d.moved) {
      if (Math.hypot(dx, dy) < IM_FAB_LONG_PRESS_MOVE_PX) return
      clearLongPressTimer()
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

  const finishDrag = (e: { pointerId: number; currentTarget: HTMLElement }, isCancel = false): void => {
    clearLongPressTimer()
    const d = dragRef.current
    if (d == null || d.pointerId !== e.pointerId) return
    dragRef.current = null
    try { e.currentTarget.releasePointerCapture?.(e.pointerId) } catch { /* ignore */ }
    if (d.longPressed) {
      suppressClickRef.current = true
      setTimeout(() => { suppressClickRef.current = false }, 0)
      props.onVoicePressEnd?.(isCancel || d.slideCancel)
      return
    }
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
  const isRunningPulse = approval === 0 && anomaly === 0 && hasRunning
  const runHint = runningProjects > 0
    ? (running > runningProjects ? `${runningProjects} 个项目生成中（${running} 个节点运行中）` : `${runningProjects} 个项目生成中`)
    : `${running} 个节点运行中`
  const ariaLabel = approval > 0
    ? `工作台助手 · ${approval} 项待确认（点击直达）`
    : anomaly > 0
      ? `工作台助手 · ${anomaly} 项哨兵止损（点击直达异常会话）`
      : hasRunning
        ? `工作台助手（${runHint}）`
        : '工作台助手（可自由拖动）'
  const titleText = approval > 0
    ? `工作台助手 · ${approval} 项待确认（点击直达）${approvalThreads > 1 ? ` · 共 ${approvalThreads} 个会话` : ''}`
    : anomaly > 0
      ? `工作台助手 · ${anomaly} 项哨兵止损（点击直达异常会话）`
      : hasRunning
        ? `工作台助手 · ${runHint}（点击打开，可自由拖动）`
        : '工作台助手（日常会话 / 节点实时进度与纠偏，可自由拖动）'

  const fabStyle = coords != null
    ? { left: String(coords.left) + 'px', top: String(coords.top) + 'px', right: 'auto', bottom: 'auto' }
    : undefined

  const ball = h('button', {
    ref: fabRef,
    type: 'button',
    className: 'sw-im-fab'
      + (dragging ? ' is-dragging' : '')
      + (props.voiceRecording === true ? ' is-voice-recording' : '')
      + (approval > 0 ? ' is-approval-pulse' : (isRunningPulse ? ' is-running-pulse' : ''))
      + (props.hidden === true ? ' is-hidden' : ''),
    style: fabStyle,
    title: titleText + ' · 长按可语音记录便签',
    'aria-label': ariaLabel,
    'aria-hidden': props.hidden === true,
    tabIndex: props.hidden === true ? -1 : 0,
    onPointerDown,
    onPointerMove,
    onPointerUp: (e: { pointerId: number; currentTarget: HTMLElement }) => finishDrag(e, false),
    onPointerCancel: (e: { pointerId: number; currentTarget: HTMLElement }) => finishDrag(e, true),
    onContextMenu: (e: { preventDefault(): void }) => {
      if (props.onVoicePressStart != null) e.preventDefault()
    },
    onClick: () => {
      if (suppressClickRef.current || props.hidden === true) return
      props.onClick()
    },
  },
    h('svg', {
      width: 18,
      height: 18,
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
        'aria-label': `${approval} 项待确认`,
      }, approval > 99 ? '99+' : String(approval))
      : anomaly > 0
        ? h('span', {
          className: 'sw-im-fab-badge',
          'aria-label': `${anomaly} 项哨兵止损`,
        }, anomaly > 99 ? '99+' : String(anomaly))
        : (hasRunning
          ? h('span', { className: 'sw-im-fab-dot', 'aria-hidden': 'true' })
          : null),
  )

  return typeof document !== 'undefined' && document.body != null
    ? createPortal(ball, document.body)
    : ball
}
