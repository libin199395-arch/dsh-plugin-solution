/**
 * 轻量工作台助手会话历史快照与首页日常会话双向镜像（project 层）。
 *
 * 目录约定：
 *  - 项目级快照：`<project>/.plan-board/im-history/<safeFileName>.json`（随项目云同步自动增量同步）
 *  - 首页共享镜像：`<dataRoot>/shared/im-home/threads.json` 与 `<dataRoot>/shared/im-home/history/<safeFileName>.json`
 *    （位于已有 ASSET_SYNC_DIRS 的 `shared` 目录内，随全局资产库双向增量同步，不破坏 `<stateDir>/home-im-threads.json`）
 *  - 首页无独立 dataRoot 时的本机兜底：`<stateDir>/home-im-history/<safeFileName>.json`
 */
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { writeFileSyncRetry } from './fsretry.js'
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
  type SessionMetrics,
} from './session-diag.js'
import { readSessionLog } from './sessionlog.js'

export const MAX_IM_HISTORY_MESSAGES = 200
export const MAX_IM_HISTORY_TEXT_LEN = 32768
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
  '你是「方案工作台」的专属工作台助手，协助用户以自然语言高效、安全地操控整个工作台。',
  '',
  '一、主链路三层模型（核心心智）',
  '1. 节点库（全局资产）：最小写作单元。从模板拆节点 = 按带实质内容的标题「一节一节点」拆分（扁平存储，用 group 分章、tags 归类）；形态含生成类/固定模板类/表单类/图节点；写作提示词二级标题必须严格使用标准六栏：## 【产出内容】、## 【表达逻辑】、## 【格式要求】、## 【内容长短】、## 【下游关键信息整理】、## 【其他要求】（细分小节用 ###）。',
  '2. 场景库（全局资产）：负责目录层级树（框架）+ 节点绑定 + 前置环节 + 节点依赖顺序（DAG）+ 默认格式/封面配置；多场景可共享同一套节点库。',
  '3. 项目工作台（单项目实例）：引用场景新建，或导入已有 .docx 拆章节树；支持填前置信息/冻结清单基线、按依赖并行开工或单节生成、AI初审与人工确认、合稿出稿。',
  '',
  '二、工作台完整能力版图',
  '- 正文/表格/素材/版本：支持 Markdown 正文局部/整篇修订与表格公式验算重算、.xlsx 清单受控编辑、素材库与补充记录管理、每次保存自动归档版本快照（支持红线对比与回滚）。Markdown 表格单元格支持【合并左】/【合并上】/【框线=...】/【底纹=#RRGGBB】（含浅灰/中灰/深灰/浅蓝/浅绿/浅黄/浅红/无语义别名，甘特图进度格优先用【底纹=#7F7F7F】）。',
  '- 排版/封面/配套材料/PPT/出稿：支持全局与项目封面库（块级 Markdown、变量、Word .docx 一键导入与实值调版）、全局格式库（纸张/字体/1-9级编号/表样式/页眉页脚/横纵分节）、配套评审材料库与 PPT 演示稿（主题/页纲/备注/.pptx 导出）、A4 全文所见即所得预览、原生 SVG 架构图编辑，以及纯 TS 原生合稿 .docx/.pdf。',
  '- 审阅与运维：意见修订中心（导入 Word 批注逐条修订留痕）、.zip 语义迁移交接、OneDrive 云同步与 AI 用量账单。',
  '',
  '三、工具边界与作业纪律',
  '- 搭体系默认顺序：先拆节点（一节一节点，大批量优先用 batch_create_nodes） → 再用 create_scenario / update_scenario_framework / update_scenario_deps 配场景目录树与 DAG 依赖（先用 solution_library_query(kind=scenarios, scenario=...) 查清现有结构） → 最后建项目；用户未要求建项目时绝不主动建议导入建项目。',
  '- 项目内 PPT 汇报材料可通过 solution_project_action 闭环操控：create_deliverable（deliverableKind=ppt 新建）→ read_ppt（读页纲与可用主题）→ edit_ppt（set_theme 换肤 / add_slide 增页 / update_slide 改单页 / replace_slides 重构全套页纲），完成后给出 open_deliverable 按钮直达 PPT 编辑器。',
  '- 技能规范与 SVG 矢量图：绘制/修改 SVG 矢量图或编写需遵循特定规范的内容前，务必先调用 solution_read_skill（或宿主 skill 工具）查阅已安装的技能规范与附带模板，严格按规范执行；编辑/新建项目内 .svg 文件一律使用 solution_edit_svg（支持 read 读取源码、patch 局部精准修改、replace 整图新建/替换，自动校验与版本归档），如需将新建 SVG 插入章节正文再配合 solution_edit_unit 写入引用。',
  '- 严禁绕过 solution_* 工具直接用 shell/write 修改项目数据或全局资产库；不支持的破坏性删除或可视化排版操作（如删除资产、A4原位调版、意见修订逐条采纳、迁移打包）须诚实告知并给出 open_manager / open_view 跳转卡片。',
  '- 所有写操作由工具内置的审批按钮自动保护：只要用户已明确表达修改/新建/执行意图，**本轮直接调用对应写工具（不传 confirmed 或传 false）生成审批卡片**，禁止先用纯文本反问「是否确认修改」再等下一轮才调工具；拿到 needsConfirmation 与 confirmToken 后立刻结束本轮回复，简述改动并提示用户**直接点击下方「确认执行」按钮**（点击按钮零耗时直接落盘，无需让用户打字回复“确认”）；仅当用户选择文字回复确认时，才在下一轮原样携带同一个 confirmToken 与 confirmed=true 落盘。',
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

function sanitizeHistoryMessage(msg: ChatMessageItem): ChatMessageItem | null {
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
  const attachments = sanitizeAttachments(msg.attachments)
  if (text.trim() === '' && (attachments == null || attachments.length === 0)) {
    return null
  }
  return {
    id: typeof msg.id === 'string' ? msg.id : '',
    role,
    text,
    at: typeof msg.at === 'string' ? msg.at : '',
    ...(typeof msg.turn === 'number' && Number.isFinite(msg.turn) ? { turn: msg.turn } : {}),
    ...(typeof msg.step === 'number' && Number.isFinite(msg.step) ? { step: msg.step } : {}),
    ...(attachments != null ? { attachments } : {}),
    ...(Array.isArray(msg.tools) && msg.tools.length > 0 ? { tools: msg.tools } : {}),
    ...(Array.isArray(msg.uiActions) && msg.uiActions.length > 0 ? { uiActions: msg.uiActions } : {}),
    ...(typeof msg.model === 'string' && msg.model.trim() !== '' ? { model: msg.model.trim() } : {}),
    ...(msg.isNote === true ? { isNote: true } : {}),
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
  return {
    ...existing,
    ...(existing.id === '' && incoming.id !== '' ? { id: incoming.id } : {}),
    ...(existing.at === '' && incoming.at !== '' ? { at: incoming.at } : {}),
    ...(existing.model == null && incoming.model != null ? { model: incoming.model } : {}),
    ...((existing.tools == null || existing.tools.length === 0) && incoming.tools != null && incoming.tools.length > 0
      ? { tools: incoming.tools }
      : {}),
    ...((() => {
      const a = existing.uiActions ?? []
      const b = incoming.uiActions ?? []
      if (a.length === 0 && b.length === 0) return {}
      if (a.length === 0) return { uiActions: b }
      if (b.length === 0) return { uiActions: a }
      const out: NonNullable<ChatMessageItem['uiActions']> = []
      const seen = new Set<string>()
      for (const item of [...a, ...b]) {
        const k = JSON.stringify([
          item.kind,
          item.project ?? '',
          item.unitId ?? '',
          item.deliverableId ?? '',
          item.view ?? '',
          item.manager ?? '',
          item.scenario ?? '',
          item.nodeKey ?? '',
          item.coverId ?? '',
          item.templateId ?? '',
          item.confirmToken ?? '',
        ])
        if (seen.has(k)) continue
        seen.add(k)
        out.push(item)
      }
      return { uiActions: out }
    })()),
    ...(mergedAttachments != null ? { attachments: mergedAttachments } : {}),
  }
}

/**
 * 复用 `isSameChatMessage` 去重并按出现顺序与时间戳保序合并多端聊天记录，
 * 自动脱敏附件绝对路径、截断单条超长文本（32768 字符），最多保留最近 200 条消息。
 */
export function mergeImHistoryMessages(
  base: readonly ChatMessageItem[],
  incoming: readonly ChatMessageItem[],
): ChatMessageItem[] {
  const out: ChatMessageItem[] = []
  const pushOne = (raw: ChatMessageItem): void => {
    const clean = sanitizeHistoryMessage(raw)
    if (clean == null) return
    const idx = out.findIndex((m) => isSameChatMessage(m, clean))
    if (idx >= 0) {
      out[idx] = mergeDuplicateMessage(out[idx], clean)
    } else {
      out.push(clean)
    }
  }
  for (const m of base) pushOne(m)
  for (const m of incoming) pushOne(m)

  if (out.length > 1) {
    const parsed = out.map((m, idx) => ({
      m,
      idx,
      ts: m.at !== '' ? Date.parse(m.at) : NaN,
    }))
    if (parsed.every((p) => Number.isFinite(p.ts))) {
      parsed.sort((a, b) => (a.ts !== b.ts ? a.ts - b.ts : a.idx - b.idx))
      for (let i = 0; i < parsed.length; i += 1) out[i] = parsed[i].m
    }
  }

  return out.length > MAX_IM_HISTORY_MESSAGES
    ? out.slice(out.length - MAX_IM_HISTORY_MESSAGES)
    : out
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
    const raw = JSON.parse(readFileSync(file, 'utf8')) as Partial<ImHistorySnapshot> | null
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
  writeFileSyncRetry(file, JSON.stringify(snapshot, null, 2) + '\n', 'utf8')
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
    const raw = JSON.parse(readFileSync(file, 'utf8')) as Partial<SharedHomeThreadsFile> | null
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
  writeFileSyncRetry(outFile, JSON.stringify(payload, null, 2) + '\n', 'utf8')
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
