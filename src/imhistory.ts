/**
 * 轻量工作台助手会话历史快照与首页日常会话双向镜像（project 层）。
 *
 * 目录约定：
 *  - 项目级快照：`<project>/.plan-board/im-history/<safeFileName>.json`（随项目云同步自动增量同步）
 *  - 首页共享镜像：`<dataRoot>/shared/im-home/threads.json` 与 `<dataRoot>/shared/im-home/history/<safeFileName>.json`
 *    （位于已有 ASSET_SYNC_DIRS 的 `shared` 目录内，随全局资产库双向增量同步，不破坏 `<stateDir>/home-im-threads.json`）
 *  - 首页无独立 dataRoot 时的本机兜底：`<stateDir>/home-im-history/<safeFileName>.json`
 */
import { existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { readFileSyncRetry, writeFileAtomic } from './fsretry.js'
import {
  HOME_IM_SCOPE,
  homeImThreadsFile,
  readIdeaThreads,
  writeIdeaThreads,
  type ImIdeaThread,
} from './imstore.js'
import {
  attachmentBaseName,
  extractChatMessagesFromEvents,
  isSameChatMessage,
  safeRelativeAttachRef,
  stripInternalAttachmentBlock,
  type ChatMessageAttachment,
  type ChatMessageItem,
  type ChatToolSummary,
  type ChatUiAction,
  type SessionMetrics,
} from './session-diag.js'
import { readSessionLog } from './sessionlog.js'

export const MAX_IM_HISTORY_MESSAGES = 200
export const MAX_IM_HISTORY_TEXT_LEN = 32768
const MAX_IM_HISTORY_THINKING_LEN = 4000
const MAX_IM_HISTORY_TOOL_ARGS_LEN = 1500
const MAX_IM_HISTORY_TOOL_RESULT_LEN = 300
const HISTORY_TRUNCATE_SUFFIX = '…（已截断）'
const MAX_CONTINUATION_TURNS = 8
const MAX_CONTINUATION_CHARS = 4000
const MAX_CONTINUATION_ITEM_CHARS = 1000

const CONTINUATION_START_MARKER = '【跨设备续聊历史上下文（最近'
const CONTINUATION_END_MARKER = '【以上为历史记录，请直接回应用户本次最新消息】'
const CONTINUATION_PREFIX_RE = /^【跨设备续聊历史上下文（最近\s*\d+\s*条对话记录，仅供承接上下文）】[\s\S]*?【以上为历史记录，请直接回应用户本次最新消息】\s*/

export interface ImHistorySnapshot {
  version: 1
  threadId: string
  sessionId: string
  updatedAt: string
  messages: ChatMessageItem[]
  metrics?: SessionMetrics | null
  continuedFrom?: string[]
}

export interface SharedHomeThreadsFile {
  version: 1
  updatedAt: string
  threads: ImIdeaThread[]
  deletedIds?: Record<string, string>
}

export const projectImHistoryDir = (project: string): string => join(project, '.plan-board', 'im-history')
export const sharedHomeImDir = (dataRoot: string): string => join(dataRoot, 'shared', 'im-home')
export const sharedHomeImThreadsFile = (dataRoot: string): string => join(dataRoot, 'shared', 'im-home', 'threads.json')
export const sharedHomeImHistoryDir = (dataRoot: string): string => join(dataRoot, 'shared', 'im-home', 'history')
export const fallbackHomeImHistoryDir = (stateDir: string): string => join(stateDir, 'home-im-history')

/** 按作用域解析会话历史快照落盘目录 */
export function resolveImHistoryDir(opts: {
  project: string
  isHome?: boolean
  dataRoot?: string
  stateDir?: string
}): string {
  const isHome = opts.isHome === true || opts.project === HOME_IM_SCOPE
  if (!isHome) {
    const p = String(opts.project ?? '').trim()
    return p !== '' ? projectImHistoryDir(p) : ''
  }
  const dr = String(opts.dataRoot ?? '').trim()
  if (dr !== '') return sharedHomeImHistoryDir(dr)
  const sd = String(opts.stateDir ?? '').trim()
  return sd !== '' ? fallbackHomeImHistoryDir(sd) : ''
}

/**
 * 将 `idea:<id>` / `home:<id>` / `unit:<id>` / `review:<id>` 规整为安全文件名（仅保留 `[a-zA-Z0-9._-]`，
 * 把 `:` 替换为 `_`，消除 `..` 与首尾 `.` 防路径穿越），后缀 `.json`。
 */
export function safeImHistoryFileName(threadId: string): string {
  const raw = String(threadId ?? '').trim()
  const replaced = raw
    .replace(/:/g, '_')
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .replace(/\.{2,}/g, '_')
    .replace(/^\.+|\.+$/g, '')
    .slice(0, 120)
  const stem = replaced !== '' && !/^_+$/.test(replaced) ? replaced : 'thread'
  return `${stem}.json`
}

/** 剥离发给模型时拼接的跨设备续聊历史前缀，确保 UI 气泡与快照只保留纯净用户原话 */
const WORKBENCH_HANDBOOK_START_MARKER = '【方案工作台全景认知手册 · 系统前置背景】'
const WORKBENCH_HANDBOOK_END_MARKER = '【认知手册结束，以下为用户本轮消息】'
const WORKBENCH_HANDBOOK_PREFIX_RE = /^【方案工作台全景认知手册 · 系统前置背景】[\s\S]*?【认知手册结束，以下为用户本轮消息】\s*/

export const WORKBENCH_HANDBOOK_TEXT = [
  '你是「方案工作台」助手。',
  '',
  '一、模型',
  '1. 去项目特征：抽通用节点，范例标「范例：」，仅专项留专有。',
  '2. 节点四形态：form(exposeVars/{{key}})、fixed({{变量|兜底}}/#br=/{{ai:槽位}})、generated(标准五栏:表达逻辑/格式要求/内容长短/下游关键信息整理/其他要求+acceptance)、script(vm)。',
  '3. 场景/项目：章树/DAG/格式/封面、set_unit_template、全局知识库/文件管理（全局原件库）、并行生成、合稿。',
  '',
  '二、核心能力',
  '- 正文/表：MD/公式/.xlsx/回滚；表注〖表〗名〖/表〗、图注〖图〗名〖/图〗；【合并左】【合并上】【框线=】【底纹=#RRGGBB】。',
  '- 排版/出稿：封面/格式库、PPT/SVG、A4预览、.docx/.pdf、批注/.zip/云同步。',
  '',
  '三、工具与纪律',
  '- 禁用：禁 cua_run_code/bash/pwsh/shell；查文件用 solution_project_snapshot；计算用 solution_eval_calc。',
  '- PDF抽图与边界熔断：扫描件用 extract_pdf_images(unit或add_unit；有子章用module+同名子节)；禁 test_unit_script 解二进制；同类错≥3次或越界即停，禁占位图。',
  '- 搭体系：读目录(tocOnly=true)与 node_guide→batch_create_nodes/batch_update_nodes 入共享节点库→create_scenario(slots/deps)一步建成品场景；改场景先 boundOnly+includeSummary→ids[] 批读→formPatch/patches/acceptanceAdd，同轮 batch_update_nodes 与 update_scenario_framework 1次确认落盘。',
  '- 建项目：① solution_create_project(materialFiles入文件管理orig:<id>、materialUnits/attach_material/solution_originals(import_upload)绑定)→② fill_form(submit=true)→③ start_run→④ 即汇报。',
  '- 直出脚本 3 步闭环：①读结构→②test_unit_script/test_node_script 干跑ok→③set_unit_script/update_node 审批。',
  '- 跨项目引用：update_unit_deps 传 externalDeps:[{project,unit}]（只读，不阻塞派工）。',
  '- 工具：.xlsx用 solution_edit_xlsx(unit+createIfMissing=true,merge_cells)；solution_read_skill/solution_edit_svg/solution_personal_notes/solution_search_units/solution_knowledge/solution_originals；read_cover/edit_cover。',
  '- 大胆原位修订原则：改≥2节用 solution_edit_unit(batch=[...]) 单卡提交，禁重叠 batch_replace+patch。',
  '- 按需隔离：未点名改PPT/配套材料/出稿时，严禁主动调用 read_ppt/edit_ppt/read_deliverable/edit_deliverable/generate_deliverable/export_deliverable/assemble_doc。',
  '- 审批纪律：写意图直调写工具（禁反问），严禁向用户输出 lct-... 及未确认称完成；多项 confirmToken 合入审批清单；待确认只用 1～2 句说核心改动；用户点击确认按钮落盘后，系统会自动向你回传已确认的执行结果，仅原始请求含未执行下一步才续调工具，若已全部落盘则严禁再调任何工具，仅回一句 ≤15 字确认停机，禁重复调只读列表/附件核验，禁拼本地路径或 file://。',
].join('\n')

export function prependWorkbenchHandbook(prompt: string): string {
  const body = String(prompt ?? '')
  if (body.startsWith(WORKBENCH_HANDBOOK_START_MARKER)) return body
  return `${WORKBENCH_HANDBOOK_START_MARKER}\n${WORKBENCH_HANDBOOK_TEXT}\n${WORKBENCH_HANDBOOK_END_MARKER}\n\n${body}`
}

export function stripContinuationPromptPrefix(text: string): string {
  let s = String(text ?? '')
  if (s.startsWith(WORKBENCH_HANDBOOK_START_MARKER)) {
    s = s.replace(WORKBENCH_HANDBOOK_PREFIX_RE, '')
  }
  if (s.startsWith(CONTINUATION_START_MARKER)) {
    s = s.replace(CONTINUATION_PREFIX_RE, '')
  }
  return s
}

function sanitizeAttachments(raw: readonly ChatMessageAttachment[] | undefined): ChatMessageAttachment[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined
  const out: ChatMessageAttachment[] = []
  const seen = new Set<string>()
  for (const a of raw) {
    if (a == null || typeof a !== 'object') continue
    const name = attachmentBaseName(a.name ?? '')
    if (name === '') continue
    const key = name.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    const ref = typeof a.ref === 'string' ? safeRelativeAttachRef(a.ref, true) : undefined
    const bytes = typeof a.bytes === 'number' && Number.isFinite(a.bytes) && a.bytes >= 0
      ? Math.round(a.bytes)
      : undefined
    out.push({
      name,
      ...(bytes !== undefined ? { bytes } : {}),
      ...(ref !== undefined ? { ref } : {}),
    })
  }
  return out.length > 0 ? out : undefined
}

function capHistoryDetailText(raw: unknown, maxLen: number): string | undefined {
  if (typeof raw !== 'string') return undefined
  const s = raw.replace(/\r\n?/g, '\n').trim()
  if (s === '') return undefined
  if (s.length <= maxLen) return s
  return maxLen > HISTORY_TRUNCATE_SUFFIX.length
    ? s.slice(0, maxLen - HISTORY_TRUNCATE_SUFFIX.length) + HISTORY_TRUNCATE_SUFFIX
    : s.slice(0, maxLen)
}

function sanitizeHistoryTools(raw: readonly ChatToolSummary[] | undefined): ChatToolSummary[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined
  const out: ChatToolSummary[] = []
  for (const t of raw) {
    if (t == null || typeof t !== 'object') continue
    const name = typeof t.name === 'string' && t.name.trim() !== '' ? t.name.trim() : 'tool'
    const phase = typeof t.phase === 'string' ? t.phase : ''
    const argsText = capHistoryDetailText(t.argsText, MAX_IM_HISTORY_TOOL_ARGS_LEN)
    const rawResult = typeof t.resultText === 'string' ? t.resultText.replace(/\r\n?/g, '\n').trim() : ''
    let resultText: string | undefined
    let resultTruncated = t.resultTruncated === true
    let resultChars = typeof t.resultChars === 'number' && Number.isFinite(t.resultChars) && t.resultChars > 0
      ? Math.floor(t.resultChars)
      : undefined
    if (rawResult !== '') {
      if (rawResult.length > MAX_IM_HISTORY_TOOL_RESULT_LEN) {
        resultText = rawResult.slice(0, MAX_IM_HISTORY_TOOL_RESULT_LEN).trimEnd()
        resultTruncated = true
        if (resultChars == null || resultChars < rawResult.length) {
          resultChars = rawResult.length
        }
      } else {
        resultText = rawResult
      }
    }
    const durationMs = typeof t.durationMs === 'number' && Number.isFinite(t.durationMs) && t.durationMs >= 0
      ? Math.round(t.durationMs)
      : undefined
    out.push({
      ...(typeof t.callId === 'string' && t.callId.trim() !== '' ? { callId: t.callId.trim() } : {}),
      name,
      phase,
      ...(typeof t.doneLabel === 'string' && t.doneLabel.trim() !== '' ? { doneLabel: t.doneLabel.trim() } : {}),
      ...(typeof t.target === 'string' && t.target.trim() !== '' ? { target: t.target.trim() } : {}),
      ...(typeof t.step === 'number' && Number.isFinite(t.step) ? { step: Math.floor(t.step) } : {}),
      ...(typeof t.at === 'string' && t.at !== '' ? { at: t.at } : {}),
      ok: t.ok !== false,
      ...(typeof t.brief === 'string' && t.brief.trim() !== '' ? { brief: t.brief.trim() } : {}),
      ...(argsText !== undefined ? { argsText } : {}),
      ...(resultText !== undefined ? { resultText } : {}),
      ...(resultChars !== undefined ? { resultChars } : {}),
      ...(resultTruncated ? { resultTruncated: true } : {}),
      ...(durationMs !== undefined ? { durationMs } : {}),
    })
  }
  return out.length > 0 ? out : undefined
}

export function sanitizeHistoryMessage(msg: ChatMessageItem): ChatMessageItem | null {
  if (msg == null || typeof msg !== 'object') return null
  const role = msg.role === 'user' || msg.role === 'assistant' || msg.role === 'system' ? msg.role : null
  if (role == null) return null
  let text = typeof msg.text === 'string' ? msg.text : ''
  if (role === 'user') {
    text = stripContinuationPromptPrefix(text)
  }
  if (text.length > MAX_IM_HISTORY_TEXT_LEN) {
    text = text.slice(0, MAX_IM_HISTORY_TEXT_LEN)
  }
  const thinking = role === 'assistant'
    ? capHistoryDetailText(msg.thinking, MAX_IM_HISTORY_THINKING_LEN)
    : undefined
  const attachments = sanitizeAttachments(msg.attachments)
  const tools = sanitizeHistoryTools(msg.tools)
  const hasUiActions = Array.isArray(msg.uiActions) && msg.uiActions.length > 0
  if (
    text.trim() === ''
    && thinking === undefined
    && (attachments == null || attachments.length === 0)
    && (tools == null || tools.length === 0)
    && !hasUiActions
  ) {
    return null
  }
  return {
    id: typeof msg.id === 'string' ? msg.id : '',
    role,
    text,
    ...(thinking !== undefined ? { thinking } : {}),
    at: typeof msg.at === 'string' ? msg.at : '',
    ...(typeof msg.turn === 'number' && Number.isFinite(msg.turn) ? { turn: msg.turn } : {}),
    ...(typeof msg.step === 'number' && Number.isFinite(msg.step) ? { step: msg.step } : {}),
    ...(attachments != null ? { attachments } : {}),
    ...(tools != null ? { tools } : {}),
    ...(hasUiActions ? { uiActions: msg.uiActions } : {}),
    ...(typeof msg.model === 'string' && msg.model.trim() !== '' ? { model: msg.model.trim() } : {}),
    ...(msg.isNote === true ? { isNote: true } : {}),
  }
}

function confirmStatusRank(status: ChatUiAction['confirmStatus']): number {
  if (status === 'confirmed' || status === 'cancelled') return 4
  if (status === 'superseded') return 3
  if (status === 'expired') return 2
  if (status === 'pending') return 1
  return 0
}

function uiActionDedupKey(item: ChatUiAction): string {
  return JSON.stringify([
    item.kind,
    item.project ?? '',
    item.unitId ?? '',
    item.openDiff === true ? 1 : 0,
    item.fromVersion ?? 0,
    item.toVersion ?? 0,
    Array.isArray(item.changedUnits) ? item.changedUnits.map((u) => `${u.unitId}:${u.fromVersion ?? 0}-${u.toVersion ?? 0}`).join(',') : '',
    item.fileRel ?? '',
    item.deliverableId ?? '',
    item.view ?? '',
    item.manager ?? '',
    item.scenario ?? '',
    item.nodeKey ?? '',
    item.coverId ?? '',
    item.templateId ?? '',
    item.confirmToken ?? '',
  ])
}

function mergeSingleUiAction(prev: ChatUiAction, next: ChatUiAction): ChatUiAction {
  const prevRank = confirmStatusRank(prev.confirmStatus)
  const nextRank = confirmStatusRank(next.confirmStatus)
  const winner = nextRank > prevRank ? next : prev
  const other = winner === next ? prev : next
  const sameRank = prevRank === nextRank
  const pickText = (a?: string, b?: string): string | undefined => {
    const sa = typeof a === 'string' ? a.trim() : ''
    if (sa !== '') return a
    const sb = typeof b === 'string' ? b.trim() : ''
    return sb !== '' ? b : undefined
  }
  const winnerResult = typeof winner.confirmResult === 'string' && winner.confirmResult.trim() !== ''
    ? winner.confirmResult
    : undefined
  const otherResult = typeof other.confirmResult === 'string' && other.confirmResult.trim() !== ''
    ? other.confirmResult
    : undefined
  const mergedResult = winnerResult ?? ((sameRank || winner.confirmStatus == null) ? otherResult : undefined)
  const mergedLabel = pickText(winner.label, other.label)
  const mergedPreview = pickText(winner.confirmPreview, other.confirmPreview)
  const mergedSummary = pickText(winner.confirmSummary, other.confirmSummary)
  const mergedDetails = (winner.confirmDetails?.length ?? 0) >= (other.confirmDetails?.length ?? 0)
    ? (winner.confirmDetails ?? other.confirmDetails)
    : other.confirmDetails
  const mergedFollow = winner.followUiAction
    ?? ((sameRank || winner.confirmStatus == null) ? other.followUiAction : undefined)
  return {
    ...other,
    ...winner,
    ...(mergedLabel !== undefined ? { label: mergedLabel } : {}),
    ...(winner.confirmStatus !== undefined ? { confirmStatus: winner.confirmStatus } : {}),
    ...(mergedResult !== undefined ? { confirmResult: mergedResult } : {}),
    ...(mergedPreview !== undefined ? { confirmPreview: mergedPreview } : {}),
    ...(mergedSummary !== undefined ? { confirmSummary: mergedSummary } : {}),
    ...(mergedDetails != null && mergedDetails.length > 0 ? { confirmDetails: mergedDetails } : {}),
    ...(mergedFollow != null ? { followUiAction: mergedFollow } : {}),
  }
}

function mergeDuplicateMessage(existing: ChatMessageItem, incoming: ChatMessageItem): ChatMessageItem {
  const mergedAttachments = (() => {
    const a = existing.attachments ?? []
    const b = incoming.attachments ?? []
    if (a.length === 0) return b.length > 0 ? b : undefined
    if (b.length === 0) return a
    const byKey = new Map<string, ChatMessageAttachment>()
    for (const item of a) byKey.set(item.name.toLowerCase(), { ...item })
    for (const item of b) {
      const k = item.name.toLowerCase()
      const prev = byKey.get(k)
      if (prev == null) {
        byKey.set(k, { ...item })
      } else {
        if (prev.ref == null && item.ref != null) prev.ref = item.ref
        if (prev.bytes == null && item.bytes != null) prev.bytes = item.bytes
      }
    }
    return [...byKey.values()]
  })()
  const existingHasText = existing.text.trim() !== ''
  const incomingHasText = incoming.text.trim() !== ''
  return {
    ...existing,
    ...(existing.id === '' && incoming.id !== '' ? { id: incoming.id } : {}),
    ...(!existingHasText && incomingHasText ? { text: incoming.text } : {}),
    ...((existing.at === '' || (!existingHasText && incomingHasText)) && incoming.at !== '' ? { at: incoming.at } : {}),
    ...(existing.turn == null && incoming.turn != null ? { turn: incoming.turn } : {}),
    ...((existing.step == null || (!existingHasText && incomingHasText)) && incoming.step != null ? { step: incoming.step } : {}),
    ...(existing.model == null && incoming.model != null ? { model: incoming.model } : {}),
    ...((existing.thinking == null || existing.thinking === '') && incoming.thinking != null && incoming.thinking !== ''
      ? { thinking: incoming.thinking }
      : {}),
    ...((() => {
      const a = existing.tools ?? []
      const b = incoming.tools ?? []
      if (a.length === 0 && b.length === 0) return {}
      if (a.length === 0) return { tools: b }
      if (b.length === 0) return {}
      const aHasCid = a.some((t) => typeof t.callId === 'string' && t.callId.trim() !== '')
      const bHasCid = b.some((t) => typeof t.callId === 'string' && t.callId.trim() !== '')
      if (aHasCid || bHasCid) {
        const mergedTools: ChatToolSummary[] = []
        const idxByCid = new Map<string, number>()
        for (const t of a) {
          const cid = typeof t.callId === 'string' ? t.callId.trim() : ''
          if (cid !== '') {
            const prevIdx = idxByCid.get(cid)
            if (prevIdx !== undefined) {
              mergedTools[prevIdx] = mergeToolSummaryRecord(t, mergedTools[prevIdx])
            } else {
              idxByCid.set(cid, mergedTools.length)
              mergedTools.push(t)
            }
          } else {
            mergedTools.push(t)
          }
        }
        for (const t of b) {
          const cid = typeof t.callId === 'string' ? t.callId.trim() : ''
          if (cid !== '') {
            const prevIdx = idxByCid.get(cid)
            if (prevIdx !== undefined) {
              mergedTools[prevIdx] = mergeToolSummaryRecord(t, mergedTools[prevIdx])
            } else {
              idxByCid.set(cid, mergedTools.length)
              mergedTools.push(t)
            }
          } else if (!aHasCid) {
            mergedTools.push(t)
          }
        }
        return { tools: mergedTools }
      }
      const aRich = a.some((t) => t.argsText != null || t.resultText != null || t.durationMs != null)
      const bRich = b.some((t) => t.argsText != null || t.resultText != null || t.durationMs != null)
      if (!aRich && bRich && b.length >= a.length) return { tools: b }
      return {}
    })()),
    ...((() => {
      const a = existing.uiActions ?? []
      const b = incoming.uiActions ?? []
      if (a.length === 0 && b.length === 0) return {}
      if (a.length === 0) return { uiActions: b }
      if (b.length === 0) return { uiActions: a }
      const out: NonNullable<ChatMessageItem['uiActions']> = []
      const indexByKey = new Map<string, number>()
      for (const item of [...a, ...b]) {
        const k = uiActionDedupKey(item)
        const prevIdx = indexByKey.get(k)
        if (prevIdx !== undefined) {
          out[prevIdx] = mergeSingleUiAction(out[prevIdx], item)
          continue
        }
        indexByKey.set(k, out.length)
        out.push(item)
      }
      return { uiActions: out }
    })()),
    ...(mergedAttachments != null ? { attachments: mergedAttachments } : {}),
  }
}

function parseHistoryTimestampMs(at: string | undefined): number {
  if (typeof at !== 'string' || at.trim() === '') return NaN
  return Date.parse(at)
}

/** 单边清洗：仅对完全相同的非空 id 合并，绝不对同边不同轮次做按内容去重 */
function cleanHistorySide(list: readonly ChatMessageItem[]): ChatMessageItem[] {
  const out: ChatMessageItem[] = []
  const idxById = new Map<string, number>()
  for (const raw of list) {
    const clean = sanitizeHistoryMessage(raw)
    if (clean == null) continue
    if (clean.id !== '') {
      const prevIdx = idxById.get(clean.id)
      if (prevIdx !== undefined) {
        out[prevIdx] = mergeDuplicateMessage(out[prevIdx], clean)
        continue
      }
      idxById.set(clean.id, out.length)
    }
    out.push(clean)
  }
  return out
}

function mergeToolSummaryRecord(later: ChatToolSummary, earlier: ChatToolSummary): ChatToolSummary {
  const pickStr = (a?: string, b?: string): string | undefined => {
    if (typeof a === 'string' && a.trim() !== '') return a
    if (typeof b === 'string' && b.trim() !== '') return b
    return undefined
  }
  const mergedResultText = pickStr(later.resultText, earlier.resultText)
  const laterHasResult = typeof later.resultText === 'string' && later.resultText.trim() !== ''
  const resultChars = laterHasResult
    ? (later.resultChars ?? earlier.resultChars)
    : (earlier.resultChars ?? later.resultChars)
  const resultTruncated = laterHasResult
    ? (later.resultTruncated === true ? true : undefined)
    : (earlier.resultTruncated === true ? true : undefined)
  const mergedOk = later.ok === false || earlier.ok === false ? false : (later.ok ?? earlier.ok)
  const doneLabel = pickStr(later.doneLabel, earlier.doneLabel)
  const target = pickStr(later.target, earlier.target)
  const argsText = pickStr(later.argsText, earlier.argsText)
  const at = pickStr(later.at, earlier.at)
  const brief = pickStr(later.brief, earlier.brief)
  const step = later.step != null ? later.step : earlier.step
  const durationMs = later.durationMs != null ? later.durationMs : earlier.durationMs
  return {
    ...earlier,
    ...later,
    name: pickStr(later.name, earlier.name) ?? later.name,
    phase: pickStr(later.phase, earlier.phase) ?? later.phase,
    ...(doneLabel !== undefined ? { doneLabel } : {}),
    ...(target !== undefined ? { target } : {}),
    ...(argsText !== undefined ? { argsText } : {}),
    ...(mergedResultText !== undefined ? { resultText: mergedResultText } : {}),
    ...(resultChars !== undefined ? { resultChars } : {}),
    ...(resultTruncated !== undefined ? { resultTruncated } : {}),
    ...(durationMs !== undefined ? { durationMs } : {}),
    ...(step !== undefined ? { step } : {}),
    ...(at !== undefined ? { at } : {}),
    ...(brief !== undefined ? { brief } : {}),
    ok: mergedOk,
  }
}

/**
 * Prompt 510：同轮连续助手消息段（两条 user 消息之间）内按非空 `callId` 去重工具调用：
 *  - 保留归属在较后一条助手消息上的副本，并用较早副本补全缺失字段（`argsText`、`resultText`、`durationMs`、`ok` 等）；
 *  - 从较早消息移除重复 `callId`，若移除后成为空壳纯工具消息则一并剔除；
 *  - 兼顾新对话实时合并与磁盘已被旧版本污染的 `.plan-board/im-history/*.json` 自动自愈。
 */
export function dedupeTurnToolsByCallId(messages: readonly ChatMessageItem[]): ChatMessageItem[] {
  if (messages.length === 0) return []
  const result: ChatMessageItem[] = []
  let i = 0
  while (i < messages.length) {
    if (messages[i].role !== 'assistant') {
      result.push(messages[i])
      i += 1
      continue
    }
    let end = i + 1
    while (end < messages.length && messages[end].role === 'assistant') end += 1
    const seg = messages.slice(i, end)
    i = end

    // 1) 记录同一连续助手段内每个非空 callId 最后一次出现的消息下标
    const lastOwnerByCallId = new Map<string, number>()
    let hasAnyCallIdDup = false
    const seenAnyCallId = new Set<string>()
    for (let sIdx = 0; sIdx < seg.length; sIdx += 1) {
      const tools = seg[sIdx].tools
      if (!Array.isArray(tools) || tools.length === 0) continue
      for (const t of tools) {
        const cid = typeof t?.callId === 'string' ? t.callId.trim() : ''
        if (cid === '') continue
        if (seenAnyCallId.has(cid)) hasAnyCallIdDup = true
        seenAnyCallId.add(cid)
        lastOwnerByCallId.set(cid, sIdx)
      }
    }

    if (!hasAnyCallIdDup) {
      for (const m of seg) result.push(m)
      continue
    }

    // 2) 自早向晚累积被移除副本的完整字段，合并回较后归属消息
    const earlierMergedByCallId = new Map<string, ChatToolSummary>()
    for (let sIdx = 0; sIdx < seg.length; sIdx += 1) {
      const m = seg[sIdx]
      const tools = m.tools
      if (!Array.isArray(tools) || tools.length === 0) {
        result.push(m)
        continue
      }
      const keptTools: ChatToolSummary[] = []
      const keptIdxByCid = new Map<string, number>()
      let modified = false
      for (const t of tools) {
        const cid = typeof t?.callId === 'string' ? t.callId.trim() : ''
        if (cid === '') {
          keptTools.push(t)
          continue
        }
        const ownerIdx = lastOwnerByCallId.get(cid)
        if (ownerIdx !== sIdx) {
          const prevAcc = earlierMergedByCallId.get(cid)
          earlierMergedByCallId.set(cid, prevAcc != null ? mergeToolSummaryRecord(t, prevAcc) : t)
          modified = true
          continue
        }
        const earlierAcc = earlierMergedByCallId.get(cid)
        const mergedTool = earlierAcc != null ? mergeToolSummaryRecord(t, earlierAcc) : t
        const prevKeptIdx = keptIdxByCid.get(cid)
        if (prevKeptIdx !== undefined) {
          keptTools[prevKeptIdx] = mergeToolSummaryRecord(mergedTool, keptTools[prevKeptIdx])
          modified = true
        } else {
          keptIdxByCid.set(cid, keptTools.length)
          keptTools.push(mergedTool)
          if (earlierAcc != null) modified = true
        }
      }
      if (!modified) {
        result.push(m)
        continue
      }
      const hasText = typeof m.text === 'string' && m.text.trim() !== ''
      const hasThinking = typeof m.thinking === 'string' && m.thinking.trim() !== ''
      const hasAttach = Array.isArray(m.attachments) && m.attachments.length > 0
      const hasActions = Array.isArray(m.uiActions) && m.uiActions.length > 0
      if (!hasText && !hasThinking && keptTools.length === 0 && !hasAttach && !hasActions) {
        continue
      }
      if (keptTools.length > 0) {
        result.push({ ...m, tools: keptTools })
      } else {
        const copy: ChatMessageItem = { ...m }
        delete copy.tools
        result.push(copy)
      }
    }
  }
  return result
}

/**
 * 合并双来源聊天记录（如持久化快照与宿主事件流）：
 *  1. 单边内部零内容去重（仅合并精确同非空 id），完整保留同会话多轮重复短句（如连续发送「继续」「好的」）；
 *  2. 跨来源按严格单调顺序 1 对 1 对齐重叠段，晚于基线尾条或跨过异角色轮次边界的新消息一律顺序追加；
 *  3. 自动保留 `confirmStatus` 终态优先级、脱敏附件绝对路径、截断超长文本（32768 字符），最多保留最近 200 条。
 */
export function mergeImHistoryMessages(
  base: readonly ChatMessageItem[],
  incoming: readonly ChatMessageItem[],
): ChatMessageItem[] {
  const out = cleanHistorySide(base)
  const cleanIncoming = cleanHistorySide(incoming)
  const baseLen = out.length

  let cursor = 0
  const matchedOut = new Set<number>()
  let lastMatchedAtMs = NaN

  const recordMatchedTime = (at: string | undefined): void => {
    const ms = parseHistoryTimestampMs(at)
    if (Number.isFinite(ms) && (!Number.isFinite(lastMatchedAtMs) || ms > lastMatchedAtMs)) {
      lastMatchedAtMs = ms
    }
  }

  const hasLaterOppositeBeforeItem = (candIdx: number, itemRole: ChatMessageItem['role'], itemMs: number): boolean => {
    if (!Number.isFinite(itemMs)) return false
    for (let j = candIdx + 1; j < baseLen; j += 1) {
      const other = out[j]
      if (other.role === itemRole) continue
      const otherMs = parseHistoryTimestampMs(other.at)
      if (Number.isFinite(otherMs) && otherMs < itemMs - 1000) return true
    }
    return false
  }

  for (const item of cleanIncoming) {
    // 1) 精确非空 id 优先 1 对 1 合并
    if (item.id !== '') {
      let idHit = -1
      for (let i = 0; i < out.length; i += 1) {
        if (!matchedOut.has(i) && out[i].id !== '' && out[i].id === item.id) {
          idHit = i
          break
        }
      }
      if (idHit >= 0) {
        out[idHit] = mergeDuplicateMessage(out[idHit], item)
        matchedOut.add(idHit)
        if (idHit >= cursor) cursor = idHit + 1
        recordMatchedTime(out[idHit].at)
        continue
      }
    }

    // 2) 顺序重叠段单调 1 对 1 对齐（绝不回溯吞并旧轮次）
    const itemMs = parseHistoryTimestampMs(item.at)
    let hit = -1
    for (let i = cursor; i < baseLen; i += 1) {
      if (matchedOut.has(i)) continue
      const cand = out[i]
      if (!isSameChatMessage(cand, item)) continue
      const candMs = parseHistoryTimestampMs(cand.at)
      if (Number.isFinite(itemMs) && Number.isFinite(lastMatchedAtMs) && Number.isFinite(candMs) && candMs < lastMatchedAtMs - 1000) {
        continue
      }
      if (hasLaterOppositeBeforeItem(i, item.role, itemMs)) {
        continue
      }
      hit = i
      break
    }

    if (hit >= 0) {
      out[hit] = mergeDuplicateMessage(out[hit], item)
      matchedOut.add(hit)
      cursor = hit + 1
      recordMatchedTime(out[hit].at)
    } else {
      const newIdx = out.length
      out.push(item)
      matchedOut.add(newIdx)
      const nextBaseMs = cursor < baseLen ? parseHistoryTimestampMs(out[cursor].at) : NaN
      if (!(Number.isFinite(itemMs) && Number.isFinite(nextBaseMs) && itemMs < nextBaseMs)) {
        cursor = out.length
      }
      recordMatchedTime(item.at)
    }
  }

  const sorted = dedupeTurnToolsByCallId(sortMergedHistoryMessages(out))
  return sorted.length > MAX_IM_HISTORY_MESSAGES
    ? sorted.slice(sorted.length - MAX_IM_HISTORY_MESSAGES)
    : sorted
}

/**
 * 合并历史消息稳定时序排序：
 *  - 所有携带有效 `at` 时间戳的消息严格按时间戳升序稳定排列（同毫秒保持原相对顺序）；
 *  - 若混入极少数无时间戳条目（`at === ''`），将其锚定在原先紧邻的前驱消息之后（或队首），
 *    绝不因单条缺时间戳就放弃整组消息的时间排序，彻底消除旧气泡排在新确认消息之后的时间倒挂。
 */
export function sortMergedHistoryMessages(messages: readonly ChatMessageItem[]): ChatMessageItem[] {
  if (messages.length <= 1) return [...messages]
  const parsed = messages.map((m, idx) => ({
    m,
    idx,
    ts: m.at !== '' ? Date.parse(m.at) : NaN,
  }))
  const timed = parsed.filter((p) => Number.isFinite(p.ts))
  if (timed.length <= 1) return [...messages]

  const headTimeless: ChatMessageItem[] = []
  const afterAnchor = new Map<number, ChatMessageItem[]>()
  let lastTimedOrigIdx = -1
  for (const p of parsed) {
    if (Number.isFinite(p.ts)) {
      lastTimedOrigIdx = p.idx
    } else if (lastTimedOrigIdx < 0) {
      headTimeless.push(p.m)
    } else {
      const bucket = afterAnchor.get(lastTimedOrigIdx)
      if (bucket != null) bucket.push(p.m)
      else afterAnchor.set(lastTimedOrigIdx, [p.m])
    }
  }

  timed.sort((a, b) => (a.ts !== b.ts ? a.ts - b.ts : a.idx - b.idx))

  const result: ChatMessageItem[] = [...headTimeless]
  for (const p of timed) {
    result.push(p.m)
    const attached = afterAnchor.get(p.idx)
    if (attached != null) {
      for (const item of attached) result.push(item)
    }
  }
  return result
}

function hasValidMetrics(m: SessionMetrics | null | undefined): m is SessionMetrics {
  return m != null && typeof m === 'object' && ((m.steps ?? 0) > 0 || (m.totalTokens ?? 0) > 0)
}

function normalizeContinuedFrom(...lists: Array<readonly string[] | undefined>): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const list of lists) {
    if (!Array.isArray(list)) continue
    for (const item of list) {
      const s = typeof item === 'string' ? item.trim() : ''
      if (s === '' || seen.has(s)) continue
      seen.add(s)
      out.push(s)
    }
  }
  return out
}

/** 读取指定会话的历史快照；不存在或损坏时返回 `null` */
export function readImHistorySnapshot(historyDir: string, threadId: string): ImHistorySnapshot | null {
  const dir = String(historyDir ?? '').trim()
  const tid = String(threadId ?? '').trim()
  if (dir === '' || tid === '') return null
  const file = join(dir, safeImHistoryFileName(tid))
  if (!existsSync(file)) return null
  try {
    const raw = JSON.parse(readFileSyncRetry(file, 'utf8')) as Partial<ImHistorySnapshot> | null
    if (raw == null || typeof raw !== 'object' || raw.version !== 1 || !Array.isArray(raw.messages)) {
      return null
    }
    const messages = mergeImHistoryMessages(raw.messages as ChatMessageItem[], [])
    const continuedFrom = normalizeContinuedFrom(raw.continuedFrom)
    return {
      version: 1,
      threadId: typeof raw.threadId === 'string' && raw.threadId.trim() !== '' ? raw.threadId.trim() : tid,
      sessionId: typeof raw.sessionId === 'string' ? raw.sessionId.trim() : '',
      updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : '',
      messages,
      ...(hasValidMetrics(raw.metrics) ? { metrics: raw.metrics } : {}),
      ...(continuedFrom.length > 0 ? { continuedFrom } : {}),
    }
  } catch {
    return null
  }
}

/**
 * 写入会话历史快照：默认先读已有快照并与 `input.messages` 去重保序合并；
 * 当 `replace === true` 时以本次清洗后的消息与指标直接覆盖落盘（并清空 `continuedFrom`），用于全新派工/重审隔离旧跑次。
 * 最终消息为空时不写空壳文件，返回 `null`。
 */
export function writeImHistorySnapshot(
  historyDir: string,
  input: {
    threadId: string
    sessionId: string
    messages: readonly ChatMessageItem[]
    metrics?: SessionMetrics | null
    replace?: boolean
    continuedFrom?: readonly string[]
  },
): ImHistorySnapshot | null {
  const dir = String(historyDir ?? '').trim()
  const tid = String(input.threadId ?? '').trim()
  if (dir === '' || tid === '') return null
  const replace = input.replace === true
  const existing = replace ? null : readImHistorySnapshot(dir, tid)
  const merged = mergeImHistoryMessages(existing?.messages ?? [], input.messages ?? [])
  if (merged.length === 0) return null
  const nextMetrics = hasValidMetrics(input.metrics)
    ? input.metrics
    : (!replace && hasValidMetrics(existing?.metrics) ? existing!.metrics : null)
  const nextContinuedFrom = replace
    ? []
    : normalizeContinuedFrom(existing?.continuedFrom, input.continuedFrom)
  const snapshot: ImHistorySnapshot = {
    version: 1,
    threadId: tid,
    sessionId: String(input.sessionId ?? '').trim() || (!replace ? (existing?.sessionId || '') : ''),
    updatedAt: new Date().toISOString(),
    messages: merged,
    ...(nextMetrics != null ? { metrics: nextMetrics } : {}),
    ...(nextContinuedFrom.length > 0 ? { continuedFrom: nextContinuedFrom } : {}),
  }
  mkdirSync(dir, { recursive: true })
  const file = join(dir, safeImHistoryFileName(tid))
  writeFileAtomic(file, JSON.stringify(snapshot, null, 2) + '\n', 'utf8')
  return snapshot
}

/** 删除指定会话的历史快照文件（文件不存在时静默忽略） */
export function deleteImHistorySnapshot(historyDir: string, threadId: string): void {
  const dir = String(historyDir ?? '').trim()
  const tid = String(threadId ?? '').trim()
  if (dir === '' || tid === '') return
  const file = join(dir, safeImHistoryFileName(tid))
  try {
    if (existsSync(file)) rmSync(file, { force: true })
  } catch { /* 清理失败不阻断删除主流程 */ }
}

/**
 * 原地补丁历史快照中的 `confirm_action` 终态（`confirmed` / `cancelled` / `superseded`）并可选去重追加后续跳转按钮。
 * 优先定位 `threadId` 对应文件；未传或未命中时按最近修改时间倒序扫描 `historyDir` 内 `.json` 快照文件。
 * 仅在实际发生变更并原子落盘后返回 `true`。
 */
export function patchConfirmActionInHistory(
  historyDir: string,
  token: string,
  patch: {
    status: 'confirmed' | 'cancelled' | 'superseded'
    message?: string
    followUiAction?: ChatUiAction
  },
  threadId?: string,
): boolean {
  const dir = String(historyDir ?? '').trim()
  const tok = String(token ?? '').trim()
  if (dir === '' || tok === '' || !existsSync(dir)) return false
  const patchMsg = typeof patch.message === 'string' && patch.message.trim() !== '' ? patch.message.trim() : undefined
  const follow = patch.followUiAction != null && patch.followUiAction.kind !== 'confirm_action'
    ? patch.followUiAction
    : undefined

  const tryPatchFile = (file: string): { found: boolean; changed: boolean } => {
    if (!existsSync(file)) return { found: false, changed: false }
    let raw: Partial<ImHistorySnapshot> | null = null
    try {
      raw = JSON.parse(readFileSyncRetry(file, 'utf8')) as Partial<ImHistorySnapshot> | null
    } catch {
      return { found: false, changed: false }
    }
    if (raw == null || typeof raw !== 'object' || raw.version !== 1 || !Array.isArray(raw.messages)) {
      return { found: false, changed: false }
    }
    let found = false
    let changed = false
    const nextMessages = raw.messages.map((msg) => {
      if (msg == null || !Array.isArray(msg.uiActions) || msg.uiActions.length === 0) return msg
      let msgHit = false
      let msgChanged = false
      const nextActions = msg.uiActions.map((act) => {
        if (act.kind !== 'confirm_action' || String(act.confirmToken ?? '').trim() !== tok) return act
        msgHit = true
        found = true
        const prevRank = confirmStatusRank(act.confirmStatus)
        const patchRank = confirmStatusRank(patch.status)
        const shouldUpgrade = patchRank > prevRank
        const nextStatus = shouldUpgrade ? patch.status : act.confirmStatus
        const prevResult = typeof act.confirmResult === 'string' && act.confirmResult.trim() !== '' ? act.confirmResult : undefined
        const nextResult = shouldUpgrade
          ? (patchMsg ?? (act.confirmStatus === 'pending' || act.confirmStatus == null ? prevResult : undefined))
          : (prevResult ?? (act.confirmStatus === patch.status ? patchMsg : undefined))
        const nextFollow = nextStatus === 'confirmed'
          ? (follow ?? act.followUiAction)
          : act.followUiAction
        const followChanged = nextFollow != null
          && (act.followUiAction == null || uiActionDedupKey(act.followUiAction) !== uiActionDedupKey(nextFollow))
        if (nextStatus !== act.confirmStatus || nextResult !== act.confirmResult || followChanged) {
          msgChanged = true
          changed = true
          return {
            ...act,
            confirmStatus: nextStatus,
            ...(nextResult !== undefined ? { confirmResult: nextResult } : {}),
            ...(nextFollow != null ? { followUiAction: nextFollow } : {}),
          }
        }
        return act
      })
      if (msgHit && follow != null) {
        const followKey = uiActionDedupKey(follow)
        const exists = nextActions.some((a) => uiActionDedupKey(a) === followKey)
        if (!exists) {
          nextActions.push(follow)
          msgChanged = true
          changed = true
        }
      }
      return msgChanged ? { ...msg, uiActions: nextActions } : msg
    })
    if (!found || !changed) return { found, changed: false }
    try {
      const nextSnap: ImHistorySnapshot = {
        ...(raw as ImHistorySnapshot),
        version: 1,
        updatedAt: new Date().toISOString(),
        messages: nextMessages,
      }
      writeFileAtomic(file, JSON.stringify(nextSnap, null, 2) + '\n', 'utf8')
      return { found: true, changed: true }
    } catch {
      return { found: true, changed: false }
    }
  }

  const tid = String(threadId ?? '').trim()
  const primaryFile = tid !== '' ? join(dir, safeImHistoryFileName(tid)) : ''
  if (primaryFile !== '') {
    const first = tryPatchFile(primaryFile)
    if (first.found) return first.changed
  }

  let files: Array<{ file: string; mtimeMs: number }> = []
  try {
    for (const ent of readdirSync(dir, { withFileTypes: true })) {
      if (!ent.isFile() || !ent.name.endsWith('.json') || ent.name.includes('.tmp.')) continue
      const full = join(dir, ent.name)
      if (primaryFile !== '' && full === primaryFile) continue
      let mtimeMs = 0
      try { mtimeMs = statSync(full).mtimeMs } catch { /* ignore */ }
      files.push({ file: full, mtimeMs })
    }
  } catch {
    return false
  }
  files.sort((a, b) => b.mtimeMs - a.mtimeMs)
  for (const item of files) {
    const res = tryPatchFile(item.file)
    if (res.found) return res.changed
  }
  return false
}

/**
 * 判定读取节点/审稿会话时是否应叠加磁盘历史快照，防止重生成/重派/重审后旧跑次快照与当前会话串台。
 */
export function shouldMergeHistorySnapshotForSession(opts: {
  kind: 'unit' | 'review'
  sessionId: string
  extractedCount: number
  snapshot: ImHistorySnapshot | null
}): boolean {
  const snapshot = opts.snapshot
  if (snapshot == null || snapshot.messages.length === 0) return false
  const sessionId = String(opts.sessionId ?? '').trim()
  const snapSid = String(snapshot.sessionId ?? '').trim()
  if (opts.kind === 'review') {
    if (opts.extractedCount > 0) return false
    return sessionId === '' || snapSid === '' || snapSid === sessionId
  }
  const isContinued = sessionId.startsWith('im-unit-')
    || (sessionId !== '' && Array.isArray(snapshot.continuedFrom) && snapshot.continuedFrom.length > 0 && snapSid === sessionId)
  if (sessionId !== '' && snapSid !== '' && snapSid !== sessionId && !isContinued) {
    return false
  }
  if (opts.extractedCount > 0 && !isContinued) {
    return false
  }
  return true
}

/**
 * 从内存事件或本机宿主会话日志提取聊天消息并落盘快照（供写手/审稿结算等场景复用）。
 */
export function persistSessionHistorySnapshot(
  historyDir: string,
  opts: {
    threadId: string
    sessionId: string
    projectDir?: string
    memoryEvents?: readonly unknown[] | null
    dshHome?: string
    replace?: boolean
    continuedFrom?: readonly string[]
  },
): ImHistorySnapshot | null {
  const sid = String(opts.sessionId ?? '').trim()
  if (sid === '') return null
  const evs = (opts.memoryEvents != null && opts.memoryEvents.length > 0)
    ? opts.memoryEvents
    : readSessionLog((opts.dshHome ?? '').trim() || (process.env.DSH_HOME ?? join(homedir(), '.dsh')), sid)
  if (evs.length === 0) return null
  const extracted = extractChatMessagesFromEvents(evs, opts.projectDir != null ? { projectDir: opts.projectDir } : {})
  if (extracted.messages.length === 0) return null
  return writeImHistorySnapshot(historyDir, {
    threadId: opts.threadId,
    sessionId: sid,
    messages: extracted.messages,
    metrics: extracted.metrics,
    ...(opts.replace !== undefined ? { replace: opts.replace } : {}),
    ...(opts.continuedFrom != null ? { continuedFrom: opts.continuedFrom } : {}),
  })
}

/**
 * 跨设备续聊上下文注入：当本机无旧宿主会话需新建会话承接时，从快照末尾提取最近最多 8 条（总字符 <= 4000）
 * 用户/助手正文拼成简洁历史上下文前缀附于发给模型的 `prompt` 前（绝不污染 UI 气泡与快照用户原文）。
 */
export function buildCrossDeviceContinuationPrompt(
  snapshot: ImHistorySnapshot | null,
  userPrompt: string,
): { prompt: string; injectedTurns: number } {
  if (snapshot == null || !Array.isArray(snapshot.messages) || snapshot.messages.length === 0) {
    return { prompt: userPrompt, injectedTurns: 0 }
  }
  const candidates: Array<{ roleLabel: string; text: string }> = []
  for (const m of snapshot.messages) {
    if (m.role !== 'user' && m.role !== 'assistant') continue
    const clean = stripInternalAttachmentBlock(
      m.role === 'user' ? stripContinuationPromptPrefix(m.text ?? '') : (m.text ?? ''),
    ).text.trim()
    if (clean === '') continue
    const clipped = clean.length > MAX_CONTINUATION_ITEM_CHARS
      ? clean.slice(0, MAX_CONTINUATION_ITEM_CHARS) + '…'
      : clean
    candidates.push({
      roleLabel: m.role === 'user' ? '用户' : '助手',
      text: clipped,
    })
  }
  if (candidates.length === 0) {
    return { prompt: userPrompt, injectedTurns: 0 }
  }
  const recent = candidates.slice(-MAX_CONTINUATION_TURNS)
  const picked: string[] = []
  let totalChars = 0
  for (let i = recent.length - 1; i >= 0; i -= 1) {
    const line = `${recent[i].roleLabel}：${recent[i].text}`
    if (picked.length > 0 && totalChars + line.length > MAX_CONTINUATION_CHARS) break
    picked.unshift(line)
    totalChars += line.length + 1
  }
  if (picked.length === 0) {
    return { prompt: userPrompt, injectedTurns: 0 }
  }
  const prefix = [
    `${CONTINUATION_START_MARKER} ${picked.length} 条对话记录，仅供承接上下文）】`,
    ...picked,
    CONTINUATION_END_MARKER,
  ].join('\n')
  return {
    prompt: `${prefix}\n\n${userPrompt}`,
    injectedTurns: picked.length,
  }
}

function readSharedHomeThreadsFile(dataRoot: string): SharedHomeThreadsFile | null {
  const file = sharedHomeImThreadsFile(dataRoot)
  if (!existsSync(file)) return null
  try {
    const raw = JSON.parse(readFileSyncRetry(file, 'utf8')) as Partial<SharedHomeThreadsFile> | null
    if (raw == null || typeof raw !== 'object') return null
    const threads = Array.isArray(raw.threads) ? (raw.threads as ImIdeaThread[]) : []
    const deletedIds: Record<string, string> = {}
    if (raw.deletedIds != null && typeof raw.deletedIds === 'object') {
      for (const [k, v] of Object.entries(raw.deletedIds)) {
        if (typeof k === 'string' && k.trim() !== '' && typeof v === 'string' && v.trim() !== '') {
          deletedIds[k.trim()] = v.trim()
        }
      }
    }
    return {
      version: 1,
      updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : '',
      threads,
      ...(Object.keys(deletedIds).length > 0 ? { deletedIds } : {}),
    }
  } catch {
    return null
  }
}

function tsMs(iso: string | undefined): number {
  if (typeof iso !== 'string' || iso.trim() === '') return 0
  const n = Date.parse(iso)
  return Number.isFinite(n) ? n : 0
}

function isDeletedByTombstone(thread: Pick<ImIdeaThread, 'id' | 'updatedAt'>, deletedIds: Record<string, string>): boolean {
  const delAt = deletedIds[thread.id]
  if (delAt == null || delAt === '') return false
  const dMs = tsMs(delAt)
  const uMs = tsMs(thread.updatedAt)
  return dMs === 0 || uMs === 0 || dMs >= uMs
}

function pickNewerThread(local: ImIdeaThread | undefined, remote: ImIdeaThread | undefined): ImIdeaThread {
  if (local == null) return remote!
  if (remote == null) return local
  const lMs = tsMs(local.updatedAt)
  const rMs = tsMs(remote.updatedAt)
  if (rMs > lMs) return remote
  if (lMs > rMs) return local
  // 同时间戳优先保留已有 sessionId 或本地版本
  if (local.sessionId === '' && remote.sessionId !== '') return remote
  return local
}

/**
 * 将本地 `<stateDir>/home-im-threads.json` 镜像合并写入 `<dataRoot>/shared/im-home/threads.json`
 * （删除时写入 `deletedIds[id] = isoNow` 墓碑，防止旧设备同步拉回复活）。
 */
export function mirrorHomeThreadsToShared(stateDir: string, dataRoot: string, deletedId?: string): void {
  const sd = String(stateDir ?? '').trim()
  const dr = String(dataRoot ?? '').trim()
  if (sd === '' || dr === '') return
  const localFile = homeImThreadsFile(sd)
  const localThreads = readIdeaThreads(HOME_IM_SCOPE, localFile)
  const existingShared = readSharedHomeThreadsFile(dr)
  const deletedIds: Record<string, string> = { ...(existingShared?.deletedIds ?? {}) }
  const now = new Date().toISOString()
  const delKey = typeof deletedId === 'string' ? deletedId.trim() : ''
  if (delKey !== '') {
    deletedIds[delKey] = now
  }

  // 若本地和共享均为空且无删除墓碑，不创建多余空文件
  if (localThreads.length === 0 && existingShared == null && Object.keys(deletedIds).length === 0) {
    return
  }

  const localMap = new Map<string, ImIdeaThread>()
  for (const t of localThreads) localMap.set(t.id, t)
  const remoteMap = new Map<string, ImIdeaThread>()
  for (const t of existingShared?.threads ?? []) {
    if (t != null && typeof t.id === 'string' && t.id.trim() !== '') {
      remoteMap.set(t.id.trim(), t)
    }
  }

  const allIds = new Set<string>([...localMap.keys(), ...remoteMap.keys()])
  const merged: ImIdeaThread[] = []
  for (const id of allIds) {
    if (id === delKey) continue
    const chosen = pickNewerThread(localMap.get(id), remoteMap.get(id))
    if (isDeletedByTombstone(chosen, deletedIds)) continue
    merged.push(chosen)
  }
  merged.sort((a, b) => tsMs(b.updatedAt) - tsMs(a.updatedAt))

  const outFile = sharedHomeImThreadsFile(dr)
  mkdirSync(dirname(outFile), { recursive: true })
  const payload: SharedHomeThreadsFile = {
    version: 1,
    updatedAt: now,
    threads: merged,
    ...(Object.keys(deletedIds).length > 0 ? { deletedIds } : {}),
  }
  writeFileAtomic(outFile, JSON.stringify(payload, null, 2) + '\n', 'utf8')
}

/**
 * 拉取全局资产库后，将 `<dataRoot>/shared/im-home/threads.json` 与本地 `<stateDir>/home-im-threads.json`
 * 按 `id` + `updatedAt` + `deletedIds` 幂等合并回本地，保证两端首页日常会话列表一致且已删除项不复活。
 */
export function syncHomeThreadsFromShared(stateDir: string, dataRoot: string): { merged: number } {
  const sd = String(stateDir ?? '').trim()
  const dr = String(dataRoot ?? '').trim()
  if (sd === '' || dr === '') return { merged: 0 }
  const shared = readSharedHomeThreadsFile(dr)
  if (shared == null) return { merged: 0 }

  const localFile = homeImThreadsFile(sd)
  const localThreads = readIdeaThreads(HOME_IM_SCOPE, localFile)
  const deletedIds = shared.deletedIds ?? {}

  const localMap = new Map<string, ImIdeaThread>()
  for (const t of localThreads) localMap.set(t.id, t)
  const remoteMap = new Map<string, ImIdeaThread>()
  for (const t of shared.threads) {
    if (t != null && typeof t.id === 'string' && t.id.trim() !== '') {
      remoteMap.set(t.id.trim(), t)
    }
  }

  const allIds = new Set<string>([...localMap.keys(), ...remoteMap.keys()])
  const next: ImIdeaThread[] = []
  let mergedCount = 0
  let changed = false

  for (const id of allIds) {
    const loc = localMap.get(id)
    const rem = remoteMap.get(id)
    const chosen = pickNewerThread(loc, rem)
    if (isDeletedByTombstone(chosen, deletedIds)) {
      if (loc != null) changed = true
      continue
    }
    next.push(chosen)
    if (loc == null && rem != null) {
      mergedCount += 1
      changed = true
    } else if (loc != null && rem != null && chosen === rem && JSON.stringify(loc) !== JSON.stringify(rem)) {
      mergedCount += 1
      changed = true
    }
  }

  next.sort((a, b) => tsMs(b.updatedAt) - tsMs(a.updatedAt))
  if (changed || (next.length !== localThreads.length)) {
    writeIdeaThreads(HOME_IM_SCOPE, next, localFile)
  }
  return { merged: mergedCount }
}
