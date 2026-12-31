/**
 * IM 极简消息对话中心路由组（adapter 层，Prompt 174 / Prompt 187）：
 *  - GET  /im/threads?project=<dir>
 *  - GET  /im/messages?project=<dir>&threadId=<id>（支持 idea:* / unit:* / review:*）
 *  - POST /im/thread/create
 *  - POST /im/thread/rename
 *  - POST /im/thread/delete
 *  - POST /im/send
 *  - POST /im/upload
 *  - POST /im/upload/discard
 *  - POST /im/attachment/open
 *  - GET  /im/attachment/file
 *  - POST /im/alert/clear
 *  - GET  /im/events?project=<dir>（SSE 实时推送 + 心跳保活 + 断连清理）
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, unlinkSync } from 'node:fs'
import { homedir } from 'node:os'
import {
  basename as baseName,
  dirname,
  extname,
  isAbsolute,
  join,
  relative as relativePath,
  resolve as resolvePath,
} from 'node:path'
import { inflight } from '../control.js'
import { clearImThreadTurnState } from '../readscope.js'
import { archiveImThreadBilling, HOME_BILLING_PROJECT, HOME_BILLING_PROJECT_NAME } from '../billing.js'
import { cancelPendingConfirmAction, clearPendingConfirmsForThread, executePendingConfirmAction, getPendingConfirmStatus, listPendingApprovals } from '../host-tools.js'
import { writeFileSyncRetry } from '../fsretry.js'
import {
  abortImSession,
  abortUnit,
  bumpLiveStamp,
  clearImSessionError,
  clearProjectNonAbortAlerts,
  clearSessionAlert,
  clearUnitAlert,
  disposeImSessionHandle,
  emitImEvent,
  getImPendingMessages,
  getImSessionError,
  getImSessionErrorMeta,
  getLiveAssistantStreamState,
  getLiveProgress,
  getLiveSessionEvents,
  getProjectAnomalyCount,
  getUnitAlert,
  getUnitLiveProgress,
  globalLiveRunSummary,
  isImSessionBusy,
  isStaleDoingUnit,
  isStaleRunningReview,
  pruneImPendingMessages,
  saveUnitNoteEntry,
  sendImSessionMessage,
  shouldSuppressContradictoryEmptyReplyError,
  steerRunningUnit,
  subscribeImEvents,
  type ImPushEvent,
  type LiveProgressAlert,
  type LiveProgressEntry,
} from '../driver.js'
import {
  createIdeaThread,
  deleteIdeaThread,
  HOME_IM_SCOPE,
  homeImThreadsFile,
  isGlobalImThreadId,
  isIdeaOrHomeThreadId,
  readIdeaThreads,
  renameIdeaThread,
  type ImIdeaThread,
} from '../imstore.js'
import {
  deleteImHistorySnapshot,
  fallbackHomeImHistoryDir,
  mirrorHomeThreadsToShared,
  patchConfirmActionInHistory,
  projectImHistoryDir,
  sharedHomeImHistoryDir,
} from '../imhistory.js'
import {
  deleteImSessionSeed,
  fallbackHomeImSeedsDir,
  projectImSeedsDir,
  sharedHomeImSeedsDir,
} from '../imseeds.js'
import { isSafeInstructionId } from '../instruction.js'
import {
  isSafeKnowledgeId,
  knowledgeItemDir,
  parseKbInputId,
  projectKnowledgeSnapshotDir,
  readKnowledgeIndex,
  readProjectKnowledgeConfig,
  resolveKnowledgeDataRootForProject,
} from '../knowledge.js'
import {
  MATERIAL_ACTION,
  MATERIAL_HOW,
  libraryDir,
  placeInLibrary,
  readIndex,
  recordImport,
  resolveMaterials,
} from '../materials.js'
import { isDeliverableNode, parseModelField, parseReasoningEffort, type Unit } from '../schema.js'
import { parseImOriginalRef, resolveImOriginalAttachment } from '../originals.js'
import {
  attachmentBaseName,
  extractChatMessagesFromEvents,
  extractFullToolCallDetail,
  extractLiveStreamStateFromEvents,
  formatDesensitizedDiagSummary,
  formatLivePhase,
  matchPendingToPersisted,
  safeRelativeAttachRef,
  stripInternalAttachmentBlock,
  type ChatMessageAttachment,
  type ChatMessageItem,
  type ChatUiAction,
  type DiagAlert,
  type LiveStreamState,
  type SessionMetrics,
} from '../session-diag.js'
import { readSessionLog } from '../sessionlog.js'
import { boardFile, load, withLock, type Event } from '../store.js'
import {
  SAFE_OPEN_EXTS,
  assetRootOf,
  isUncPath,
  normPathOf,
  openDirWithSystem,
  openFileWithSystem,
  readBody,
  safeDialogName,
  sameOrigin,
  sendErr,
  sendJson,
  resolveDshmBridgeFilePath,
  shouldUseClientBridge,
  targetOf,
  withinDir,
  type RouteDeps,
  type RouteHandler,
} from './shared.js'
import { invalidateStateSnapshot } from './state.js'
import { createImSearchHandlers } from './im-search.js'
import { normalizeCrossDeviceUiActions } from './im-uiaction-path.js'
import { readProjects } from './dialogs.js'
import {
  collectNotesByUnit,
  getProjectImThreadsBase,
  readThreadHistorySnapshot,
  readThreadSeedEvents,
  resolveDshHomeForIm,
  resolveImSessionMessagesCached,
} from './im-cache.js'
import {
  applyUnitNodeModelPatch,
  createImThreadModelHandler,
  parseOptionalModelPatch,
} from './im-thread-model.js'

function resolveImLastErrorForResponse(sid: string, isDoing: boolean, messages: readonly ChatMessageItem[]): string {
  if (sid === '') return ''
  const err = getImSessionError(sid)
  if (err === '' || isDoing) return err
  const meta = getImSessionErrorMeta(sid)
  if (shouldSuppressContradictoryEmptyReplyError({ lastError: err, errorSource: meta?.source, errorAtMs: meta?.atMs, messages })) {
    clearImSessionError(sid)
    return ''
  }
  return err
}

export interface ImRouteCtx {
  deps: RouteDeps
}

function toDiagAlert(alert: LiveProgressAlert | DiagAlert): DiagAlert {
  const label = alert.label ?? (
    alert.category === 'sandbox'
      ? '[工作台/沙箱]'
      : alert.category === 'scope_config'
        ? '[取材闸门/配置]'
        : '[模型/网络]'
  )
  const shouldAbort = alert.shouldAbort ?? alert.category === 'sandbox'
  const explicitSeverity = 'severity' in alert ? alert.severity : undefined
  const severity = explicitSeverity
    ?? (alert.category === 'sandbox'
      ? (shouldAbort ? 'critical' : 'warning')
      : alert.category === 'scope_config'
        ? 'warning'
        : 'info')
  return {
    category: alert.category,
    label,
    severity,
    shouldAbort,
    code: alert.code,
    summary: alert.summary,
    ...(alert.detail != null ? { detail: alert.detail } : {}),
    at: alert.at,
    ...(alert.toolName != null ? { toolName: alert.toolName } : {}),
    ...(alert.step != null ? { step: alert.step } : {}),
  }
}

function parseTimestampMs(v: string | number | null | undefined): number {
  if (typeof v === 'number' && Number.isFinite(v)) return v
  if (typeof v !== 'string' || v.trim() === '') return 0
  const ms = Date.parse(v)
  return Number.isFinite(ms) ? ms : 0
}

function latestIso(...vals: Array<string | number | null | undefined>): string {
  let bestMs = 0
  let bestStr = ''
  for (const v of vals) {
    const ms = parseTimestampMs(v)
    if (ms > bestMs) {
      bestMs = ms
      bestStr = typeof v === 'string' ? v : new Date(ms).toISOString()
    }
  }
  return bestStr
}

const STALE_DOING_RECOVERY_HINT = '上次生成进程已中断，请点击重新生成或开工恢复'

function unitImStatus(project: string, n: Unit, isInflight: boolean): 'pending' | 'doing' | 'review' | 'done' | 'blocked' {
  if (isInflight) return 'doing'
  if (n.status === 'doing') {
    if (isStaleDoingUnit(project, n)) return 'blocked'
    return 'doing'
  }
  if (n.review?.state === 'running' && !isStaleRunningReview(project, n)) return 'review'
  if (n.status === 'blocked') return 'blocked'
  if (n.status === 'done') return 'done'
  return 'pending'
}

/**
 * Prompt 250：「节点会话」列表准入纯判据。
 * 过滤导入已有方案、固定模板、未派工且无留言/无告警的空壳节点，避免刷屏空白对话。
 */
export function hasUnitThreadActivity(input: {
  node: Pick<Unit, 'childId' | 'status' | 'note' | 'lastReject'>
  reviewSid: string
  isInflight: boolean
  status: 'pending' | 'doing' | 'review' | 'done' | 'blocked'
  alert: LiveProgressAlert | null
  notesCount: number
}): boolean {
  const { node, reviewSid, isInflight, status, alert, notesCount } = input
  if (String(node.childId ?? '').trim() !== '') return true
  if (reviewSid.trim() !== '') return true
  if (isInflight || node.status === 'doing' || status === 'review') return true
  if (alert != null) return true
  if (notesCount > 0 || (typeof node.note === 'string' && node.note.trim() !== '') || node.lastReject != null) return true
  return false
}

function readEventsForSession(deps: RouteDeps, sessionId: string): readonly unknown[] {
  if (sessionId.trim() === '') return []
  const live = getLiveSessionEvents(sessionId, deps.driver)
  if (live != null && live.length > 0) return live
  if (typeof deps.readSessionEvents === 'function') {
    try {
      const injected = deps.readSessionEvents(sessionId)
      if (Array.isArray(injected) && injected.length > 0) return injected
    } catch { /* 静默降级 */ }
  }
  const dshHome = resolveDshHomeForIm(deps)
  const disk = readSessionLog(dshHome, sessionId)
  return disk.length > 0 ? disk : (live ?? [])
}

const INITIAL_LIVE_PHASE_TEXTS = new Set(['', '正在思考…', '正在准备执行', '正在启动审稿', '正在处理任务'])

function readActiveEventsFast(deps: RouteDeps, sessionId: string): readonly unknown[] {
  const sid = sessionId.trim()
  if (sid === '') return []
  const live = getLiveSessionEvents(sid, deps.driver)
  if (live != null && live.length > 0) return live
  if (typeof deps.readSessionEvents === 'function') {
    try {
      const injected = deps.readSessionEvents(sid)
      if (Array.isArray(injected) && injected.length > 0) return injected
    } catch { /* 静默降级 */ }
  }
  return []
}

function resolveLivePhaseText(
  lp: LiveProgressEntry | null,
  liveStreamPhase?: string,
  extractedLastPhase?: string,
): string {
  const streamText = String(liveStreamPhase ?? '').trim()
  if (streamText !== '') return streamText
  const lpText = String(lp?.phaseText ?? '').trim()
  const extText = String(extractedLastPhase ?? '').trim()
  if (INITIAL_LIVE_PHASE_TEXTS.has(lpText) && extText !== '') return extText
  return lpText
}

function resolveLiveStreamForSession(
  liveEvs: readonly unknown[],
  sessionId: string,
  opts?: { projectDir?: string },
): LiveStreamState | null {
  const fromEvents = liveEvs.length > 0 ? extractLiveStreamStateFromEvents(liveEvs, opts) : null
  const fromStream = getLiveAssistantStreamState(sessionId, opts)
  if (fromStream == null) return fromEvents
  if (fromEvents == null) return fromStream
  return {
    ...fromEvents,
    ...(fromStream.livePhaseText != null && fromStream.livePhaseText !== '' ? { livePhaseText: fromStream.livePhaseText } : {}),
    ...(fromStream.streamingText != null && fromStream.streamingText !== '' ? { streamingText: fromStream.streamingText } : {}),
    ...(fromStream.streamingThinking != null && fromStream.streamingThinking !== '' ? { streamingThinking: fromStream.streamingThinking } : {}),
  }
}

function withStreamingPreviewMessage(
  messages: ChatMessageItem[],
  liveStream: LiveStreamState | null,
  model?: string | null,
): ChatMessageItem[] {
  if (liveStream == null) return messages
  const hasText = liveStream.streamingText != null && liveStream.streamingText !== ''
  const hasThinking = liveStream.streamingThinking != null && liveStream.streamingThinking !== ''
  if (!hasText && !hasThinking) return messages
  const modelStr = typeof model === 'string' && model.trim() !== '' ? model.trim() : ''
  return [
    ...messages,
    {
      id: 'im-streaming-live',
      role: 'assistant',
      text: liveStream.streamingText ?? '',
      ...(hasThinking ? { thinking: liveStream.streamingThinking } : {}),
      at: new Date().toISOString(),
      ...(modelStr !== '' ? { model: modelStr } : {}),
    },
  ]
}

function normPendingAssistantText(text: string): string {
  return stripInternalAttachmentBlock(String(text ?? '')).text.replace(/\s+/g, ' ').trim()
}

export function mergePendingMessages(
  persisted: ChatMessageItem[],
  pending: ChatMessageItem[],
  opts?: { onDropStale?: (stale: ChatMessageItem[]) => void },
): ChatMessageItem[] {
  if (pending.length === 0) return persisted
  const matched = matchPendingToPersisted(persisted, pending)
  if (matched.size === pending.length) return persisted

  let lastUserMs = NaN
  const persistedAssistantTexts = new Set<string>()
  for (let i = 0; i < persisted.length; i += 1) {
    const m = persisted[i]
    if (m.role === 'user') {
      const ms = m.at !== '' ? Date.parse(m.at) : NaN
      if (Number.isFinite(ms) && (!Number.isFinite(lastUserMs) || ms > lastUserMs)) {
        lastUserMs = ms
      }
    } else if (m.role === 'assistant') {
      const nt = normPendingAssistantText(m.text)
      if (nt !== '') persistedAssistantTexts.add(nt)
    }
  }

  const out = [...persisted]
  const staleDropped: ChatMessageItem[] = []
  for (let i = 0; i < pending.length; i += 1) {
    if (matched.has(i)) continue
    const pm = pending[i]
    const pmMs = pm.at !== '' ? Date.parse(pm.at) : NaN
    if (
      pm.role === 'assistant'
      && Number.isFinite(pmMs)
      && Number.isFinite(lastUserMs)
      && pmMs < lastUserMs - 1000
    ) {
      const pmNormText = normPendingAssistantText(pm.text)
      if (pmNormText !== '' && persistedAssistantTexts.has(pmNormText)) {
        staleDropped.push(pm)
        continue
      }
      const pmTurn = typeof pm.turn === 'number' && Number.isFinite(pm.turn) && pm.turn > 0 ? pm.turn : 0
      let insertAt = -1
      for (let k = 0; k < out.length; k += 1) {
        const cur = out[k]
        if (cur.role !== 'user') continue
        const curTurn = typeof cur.turn === 'number' && Number.isFinite(cur.turn) && cur.turn > 0 ? cur.turn : 0
        const curMs = cur.at !== '' ? Date.parse(cur.at) : NaN
        if ((pmTurn > 0 && curTurn > 0 && curTurn > pmTurn) || (Number.isFinite(curMs) && curMs > pmMs + 1000)) {
          insertAt = k
          break
        }
      }
      if (insertAt >= 0) {
        out.splice(insertAt, 0, pm)
      } else {
        out.push(pm)
      }
      continue
    }
    out.push(pm)
  }
  if (staleDropped.length > 0) {
    try { opts?.onDropStale?.(staleDropped) } catch { /* ignore */ }
  }
  return out
}

export function mergeMetrics(base: SessionMetrics, live: LiveProgressEntry | null): SessionMetrics {
  if (live == null) return base
  const inputTokens = Math.max(base.inputTokens, live.inputTokens)
  const cachedTokens = Math.max(base.cachedTokens, live.cachedTokens)
  const cacheWriteTokens = Math.max(base.cacheWriteTokens ?? 0, live.cacheWriteTokens ?? 0)
  const outputTokens = Math.max(base.outputTokens, live.outputTokens)
  const totalTokens = Math.max(base.totalTokens, inputTokens + cachedTokens + cacheWriteTokens + outputTokens)
  const promptTotal = inputTokens + cachedTokens + cacheWriteTokens
  const cacheHitPct = promptTotal > 0 ? Math.min(100, Math.max(0, Math.round((cachedTokens / promptTotal) * 100))) : base.cacheHitPct
  const contextTokens = (live.contextTokens ?? 0) > 0
    ? live.contextTokens!
    : ((base.contextTokens ?? 0) > 0 ? base.contextTokens! : 0)
  const costRaw = Math.max(base.cost ?? 0, live.cost ?? 0)
  const cost = costRaw > 0 ? Math.round(costRaw * 10000) / 10000 : 0
  const lastTokPerSec = (live.lastTokPerSec ?? 0) > 0
    ? live.lastTokPerSec!
    : ((base.lastTokPerSec ?? 0) > 0 ? base.lastTokPerSec! : 0)
  return {
    turns: Math.max(base.turns, live.turns ?? 0),
    steps: Math.max(base.steps, live.step, live.toolCalls ?? 0),
    inputTokens,
    cachedTokens,
    ...(cacheWriteTokens > 0 ? { cacheWriteTokens } : {}),
    outputTokens,
    totalTokens,
    ...(contextTokens > 0 ? { contextTokens } : {}),
    ...(cost > 0 ? { cost } : {}),
    cacheHitPct,
    tokPerSec: live.tokPerSec > 0 ? live.tokPerSec : base.tokPerSec,
    ...(lastTokPerSec > 0 ? { lastTokPerSec } : {}),
    ...(live.model != null && live.model !== '' ? { model: live.model } : (base.model != null ? { model: base.model } : {})),
    ...(live.reasoningEffort != null && live.reasoningEffort !== ''
      ? { reasoningEffort: live.reasoningEffort }
      : (base.reasoningEffort != null ? { reasoningEffort: base.reasoningEffort } : {})),
  }
}

function parseUnitIdFromThreadId(threadId: string, nodes: readonly Unit[]): Unit | null {
  const raw = threadId.startsWith('unit:')
    ? threadId.slice('unit:'.length)
    : threadId.startsWith('review:')
      ? threadId.slice('review:'.length)
      : threadId
  if (raw === '') return null
  return nodes.find((n) => n.type === 'task' && n.id === raw) ?? null
}

function parseStagedFiles(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  return [...new Set(raw.map((x) => String(x ?? '').trim()).filter((x) => x !== ''))].slice(0, 30)
}

/** 解析 IM 作用域：允许首页全局助手 `__home__` 或本机绝对项目目录路径 */
function imScopeFromUrl(url: URL): string {
  const raw = (url.searchParams.get('dialog') ?? url.searchParams.get('project') ?? '').trim()
  if (raw === HOME_IM_SCOPE) return HOME_IM_SCOPE
  return raw !== '' && !isUncPath(raw) && isAbsolute(raw) ? raw : ''
}

function imScopeFromBody(body: Record<string, unknown>): string {
  const a = typeof body.dialog === 'string' ? body.dialog.trim() : ''
  const b = typeof body.project === 'string' ? body.project.trim() : ''
  const raw = a !== '' ? a : b
  if (raw === HOME_IM_SCOPE) return HOME_IM_SCOPE
  return raw !== '' && !isUncPath(raw) && isAbsolute(raw) ? raw : ''
}

export function mergeMetricsWithSnapshot(
  base: SessionMetrics,
  live: LiveProgressEntry | null,
  snapMetrics: SessionMetrics | null | undefined,
): SessionMetrics {
  const merged = mergeMetrics(base, live)
  if (snapMetrics == null) return merged
  if (merged.steps === 0 && merged.totalTokens === 0) return snapMetrics
  const contextTokens = (merged.contextTokens ?? 0) > 0
    ? merged.contextTokens!
    : ((snapMetrics.contextTokens ?? 0) > 0 ? snapMetrics.contextTokens! : 0)
  const cacheWriteTokens = Math.max(merged.cacheWriteTokens ?? 0, snapMetrics.cacheWriteTokens ?? 0)
  const costRaw = Math.max(merged.cost ?? 0, snapMetrics.cost ?? 0)
  const cost = costRaw > 0 ? Math.round(costRaw * 10000) / 10000 : 0
  const lastTokPerSec = (merged.lastTokPerSec ?? 0) > 0
    ? merged.lastTokPerSec!
    : ((snapMetrics.lastTokPerSec ?? 0) > 0 ? snapMetrics.lastTokPerSec! : 0)
  return {
    ...merged,
    ...(cacheWriteTokens > 0 ? { cacheWriteTokens } : {}),
    ...(contextTokens > 0 ? { contextTokens } : {}),
    ...(cost > 0 ? { cost } : {}),
    ...(lastTokPerSec > 0 ? { lastTokPerSec } : {}),
  }
}

function homeScopeMeta(deps: RouteDeps): { threadsFile: string; uploadsDir: string; agentCwd: string } {
  const threadsFile = homeImThreadsFile(deps.stateDir)
  const uploadsDir = join(deps.stateDir, 'home-im-uploads')
  const projRoot = typeof deps.projectRoot === 'string' ? deps.projectRoot.trim() : ''
  const agentCwd = projRoot !== '' ? resolvePath(projRoot) : join(assetRootOf(deps), 'projects')
  return { threadsFile, uploadsDir, agentCwd }
}

function saveHomeUploadFile(uploadsDir: string, rawName: string, buf: Buffer): { name: string; bytes: number; sha1: string; duplicate: boolean } {
  mkdirSync(uploadsDir, { recursive: true })
  const sha1 = createHash('sha1').update(buf).digest('hex')
  const safeBase = safeDialogName(baseName(rawName)) || '附件.bin'
  const ext = extname(safeBase)
  const stem = ext !== '' ? safeBase.slice(0, -ext.length) : safeBase
  let candidate = safeBase
  let seq = 1
  while (existsSync(join(uploadsDir, candidate))) {
    try {
      const existing = readFileSync(join(uploadsDir, candidate))
      if (createHash('sha1').update(existing).digest('hex') === sha1) {
        return { name: candidate, bytes: buf.length, sha1, duplicate: true }
      }
    } catch { /* 读已有文件失败则换名写入 */ }
    seq += 1
    candidate = `${stem}_${seq}${ext}`
  }
  writeFileSyncRetry(join(uploadsDir, candidate), buf)
  return { name: candidate, bytes: buf.length, sha1, duplicate: false }
}

/**
 * Prompt 248：严格校验 `project` 与 `threadId` 的作用域归属，彻底禁止首页全局会话（`home:*`）
 * 与项目会话（`idea:*` / `unit:*` / `review:*`）跨界互访。
 */
function checkStrictScopeMismatch(project: string, threadId: string): string | null {
  const tid = threadId.trim()
  if (tid === '') return null
  const isHomeProject = project === HOME_IM_SCOPE
  const isHomeThread = isGlobalImThreadId(tid)
  if (isHomeProject && !isHomeThread) {
    return '首页会话域仅支持首页日常会话'
  }
  if (!isHomeProject && isHomeThread) {
    return '首页会话与项目会话已隔离，请返回首页查看'
  }
  return null
}

/** Prompt 248：作用域仅由 `project === '__home__'` 严格决定，绝不因 `threadId` 跨界改写 */
function resolveEffectiveScope(project: string): {
  scopeProject: string
  isHome: boolean
} {
  const isHome = project === HOME_IM_SCOPE
  return {
    scopeProject: isHome ? HOME_IM_SCOPE : project,
    isHome,
  }
}

export interface ResolveImAttachmentInput {
  project: string
  threadId?: string
  name?: string
  ref?: string
  stateDir?: string
  dataRoot?: string
}

export interface ResolvedImAttachment {
  /** 服务端内部绝对路径（已通过 withinDir + realpathSync 校验，绝不透出给前端） */
  abs: string
  /** 白名单根目录绝对路径 */
  root: string
  /** 纯文件名 */
  name: string
  /** 安全相对标识（项目态相对 素材库/ 或 `_kb/<kbId>`；全局态为纯 basename） */
  ref: string
  /** 文件真实字节大小 */
  bytes: number
  /** 是否属于全局工作台助手作用域 */
  isHome: boolean
}

const IM_ATTACH_MIME: Record<string, string> = {
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.doc': 'application/msword',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.ppt': 'application/vnd.ms-powerpoint',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.xls': 'application/vnd.ms-excel',
  '.pdf': 'application/pdf',
  '.md': 'text/markdown; charset=utf-8',
  '.markdown': 'text/markdown; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.rtf': 'application/rtf',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.tif': 'image/tiff',
  '.tiff': 'image/tiff',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.yaml': 'text/yaml; charset=utf-8',
  '.yml': 'text/yaml; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.zip': 'application/zip',
}

const IM_INLINE_IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.svg'])

/** 剥离可选 `素材库/` 前缀并校验路径段是否包含越界/隐藏目录/非法字符 */
function parseSafeAttachRelSegments(raw: string): string[] | null {
  const trimmed = String(raw ?? '').trim()
  if (trimmed === '' || trimmed.includes('\0')) return null
  const norm = trimmed.replace(/\\/g, '/')
  if (isAbsolute(trimmed) || isUncPath(trimmed) || norm.startsWith('/') || /^[A-Za-z]:/.test(norm)) {
    return null
  }
  const stripped = norm.startsWith('素材库/') ? norm.slice('素材库/'.length) : norm
  if (stripped === '' || stripped.startsWith('/') || stripped.endsWith('/')) return null
  const segs = stripped.split('/')
  if (segs.length === 0) return null
  for (const seg of segs) {
    if (seg === '' || seg === '.' || seg === '..' || seg.startsWith('.') || seg.includes(':')) {
      return null
    }
  }
  return segs
}

function hasUnsafeImAttachInput(raw: string): boolean {
  const trimmed = String(raw ?? '').trim()
  if (trimmed === '') return false
  return parseSafeAttachRelSegments(trimmed) == null
}

/** 校验暂存子目录是否允许清理/补记索引（仅限 `_im` 或当前项目板内存在的合法节点 id） */
function isAllowedImStageSubdir(project: string, subdir: string, unitIdHint = ''): boolean {
  if (subdir === '' || subdir.startsWith('.') || !isSafeInstructionId(subdir)) return false
  if (subdir === '_im') return true
  if (unitIdHint !== '' && subdir === unitIdHint) return true
  try {
    const loaded = load(project)
    return loaded.board.nodes.some((n) => n.id === subdir)
  } catch {
    return false
  }
}

/**
 * Prompt 242：仅在 `POST /im/send` 正式发送成功后，为实际落于 `<素材库>/_im/` 或 `<素材库>/<unitId>/`
 * 的项目暂存附件补记 `recordImport`（沿用 `readIndex` 去重，避免未发送/取消的幽灵文件污染 `索引.md`）。
 */
async function recordSentStagedAttachments(
  project: string,
  stagedFiles: readonly string[],
  unitIdHint = '',
): Promise<void> {
  if (stagedFiles.length === 0) return
  if (isUncPath(project) || !isAbsolute(project) || !existsSync(boardFile(project))) return
  const libRoot = resolvePath(libraryDir(project))
  if (!existsSync(libRoot)) return
  let realLibRoot: string
  try { realLibRoot = realpathSync(libRoot) } catch { return }

  await withLock(project, () => {
    const knownFiles = new Set<string>(
      readIndex(project).flow
        .filter((r) => r.action === MATERIAL_ACTION.import || r.action === MATERIAL_ACTION.duplicate)
        .map((r) => r.file),
    )
    const seen = new Set<string>()
    for (const raw of stagedFiles) {
      const segs = parseSafeAttachRelSegments(raw)
      if (segs == null || segs.length !== 2) continue
      const [subdir, fileBase] = segs
      if (!isAllowedImStageSubdir(project, subdir, unitIdHint)) continue
      const relKey = subdir + '/' + fileBase
      if (seen.has(relKey) || knownFiles.has(relKey)) continue
      seen.add(relKey)

      const subRoot = resolvePath(libRoot, subdir)
      const abs = resolvePath(subRoot, fileBase)
      if (!withinDir(abs, libRoot) || normPathOf(dirname(abs)) !== normPathOf(subRoot)) continue
      let st: ReturnType<typeof statSync>
      try { st = statSync(abs) } catch { continue }
      if (!st.isFile()) continue
      let realAbs: string
      try { realAbs = realpathSync(abs) } catch { continue }
      if (!withinDir(realAbs, realLibRoot) || normPathOf(realAbs) === normPathOf(realLibRoot)) continue
      const realRel = relativePath(realLibRoot, realAbs).replace(/\\/g, '/')
      if (realRel.split('/').some((seg) => seg === '' || seg === '.' || seg === '..' || seg.startsWith('.'))) {
        continue
      }
      let buf: Buffer
      try { buf = readFileSync(realAbs) } catch { continue }
      const sha1 = createHash('sha1').update(buf).digest('hex')
      recordImport(project, {
        file: relKey,
        sha1,
        bytes: st.size,
        nodeId: subdir,
        how: MATERIAL_HOW.clipFile,
        originPath: '（消息中心上传：' + fileBase + '）',
        duplicate: false,
      })
      knownFiles.add(relKey)
    }
  })
}

const KB_ATTACH_PREFIX = '【知识库】'

function readKbSnapshotMetaTitle(realSnapDir: string): string {
  const metaPath = resolvePath(realSnapDir, 'meta.json')
  if (!withinDir(metaPath, realSnapDir) || normPathOf(dirname(metaPath)) !== normPathOf(realSnapDir)) {
    return ''
  }
  if (!existsSync(metaPath)) return ''
  try {
    const realMeta = realpathSync(metaPath)
    if (!withinDir(realMeta, realSnapDir) || normPathOf(dirname(realMeta)) !== normPathOf(realSnapDir)) {
      return ''
    }
    const raw = JSON.parse(readFileSync(realMeta, 'utf8').replace(/^\uFEFF/, '')) as Record<string, unknown>
    return typeof raw.title === 'string' ? raw.title.trim() : ''
  } catch {
    return ''
  }
}

function tryKbContentInDir(
  itemDir: string,
  parentRoot: string,
): { abs: string; root: string; bytes: number } | null {
  const resolvedParent = resolvePath(parentRoot)
  const resolvedDir = resolvePath(itemDir)
  if (!withinDir(resolvedDir, resolvedParent) || normPathOf(resolvedDir) === normPathOf(resolvedParent)) {
    return null
  }
  if (!existsSync(resolvedDir)) return null
  let realParent: string
  let realRootDir: string
  try {
    realParent = realpathSync(resolvedParent)
    realRootDir = realpathSync(resolvedDir)
  } catch {
    return null
  }
  if (!withinDir(realRootDir, realParent) || normPathOf(realRootDir) === normPathOf(realParent)) {
    return null
  }
  const abs = resolvePath(resolvedDir, 'content.md')
  if (!withinDir(abs, resolvedDir) || normPathOf(dirname(abs)) !== normPathOf(resolvedDir)) {
    return null
  }
  let st: ReturnType<typeof statSync>
  try {
    st = statSync(abs)
  } catch {
    return null
  }
  if (!st.isFile()) return null
  let realAbs: string
  try {
    realAbs = realpathSync(abs)
  } catch {
    return null
  }
  if (!withinDir(realAbs, realRootDir) || normPathOf(realAbs) === normPathOf(realRootDir)) {
    return null
  }
  if (normPathOf(dirname(realAbs)) !== normPathOf(realRootDir)) {
    return null
  }
  return { abs: realAbs, root: realRootDir, bytes: st.size }
}

interface ImKbResolveMemo {
  effDataRoot: string
  globalParent: string
  snapParent: string
  boundTitleById: Map<string, string>
  kbIndexItems: ReturnType<typeof readKnowledgeIndex>['items']
  indexById: Map<string, ReturnType<typeof readKnowledgeIndex>['items'][number]>
  globalHitById: Map<string, { abs: string; root: string; bytes: number } | null>
  snapHitById: Map<string, { abs: string; root: string; bytes: number } | null>
  snapTitleById: Map<string, string>
}

interface ImLibRootMemo {
  libRoot: string
  realLibRoot: string
  subdirs: string[] | null
}

/** 单次请求级附件解析只读上下文：在 enrichMessageAttachments 循环内共享，消除重复 load(project) 与重复扫目录 */
export interface ImAttachmentResolveContext {
  scopeProject: string
  isHome: boolean
  stateDir: string
  dataRoot?: string
  homeRootLoaded: boolean
  homeRoot: { root: string; realRoot: string } | null
  boardExists?: boolean
  libRootLoaded: boolean
  libRootInfo: ImLibRootMemo | null
  kbInfo?: ImKbResolveMemo
  resolvedCache: Map<string, ResolvedImAttachment | null>
}

function createImAttachmentResolveContext(opts: {
  project: string
  stateDir?: string
  dataRoot?: string
}): ImAttachmentResolveContext {
  const { scopeProject, isHome } = resolveEffectiveScope(opts.project)
  return {
    scopeProject,
    isHome,
    stateDir: String(opts.stateDir ?? '').trim(),
    dataRoot: opts.dataRoot,
    homeRootLoaded: false,
    homeRoot: null,
    libRootLoaded: false,
    libRootInfo: null,
    resolvedCache: new Map(),
  }
}

function buildImKbResolveMemo(scopeProject: string, dataRoot?: string): ImKbResolveMemo {
  const effDataRoot = resolveKnowledgeDataRootForProject(scopeProject, dataRoot)
  const boundTitleById = new Map<string, string>()
  const addBound = (id: string, title: string): void => {
    if (!isSafeKnowledgeId(id)) return
    const cleanTitle = title.trim()
    const prev = boundTitleById.get(id)
    if (prev == null || (prev === '' && cleanTitle !== '') || (prev === id && cleanTitle !== '' && cleanTitle !== id)) {
      boundTitleById.set(id, cleanTitle)
    }
  }

  try {
    const cfg = readProjectKnowledgeConfig(scopeProject)
    for (const b of cfg.baseline) addBound(b.id, b.title)
    for (const list of Object.values(cfg.chapterRefs ?? {})) {
      for (const b of list) addBound(b.id, b.title)
    }
    for (const list of Object.values(cfg.unitRefs)) {
      for (const b of list) addBound(b.id, b.title)
    }
  } catch { /* ignore */ }

  try {
    const loaded = load(scopeProject)
    for (const node of loaded.board.nodes) {
      for (const inp of node.inputs ?? []) {
        const id = parseKbInputId(String(inp))
        if (id != null) addBound(id, '')
      }
    }
  } catch { /* ignore */ }

  const kbIndexItems = effDataRoot !== '' ? readKnowledgeIndex(effDataRoot).items : []
  const indexById = new Map(kbIndexItems.map((it) => [it.id, it]))
  return {
    effDataRoot,
    globalParent: effDataRoot !== '' ? resolvePath(effDataRoot, 'knowledge', 'items') : '',
    snapParent: resolvePath(scopeProject, '_源', '知识快照'),
    boundTitleById,
    kbIndexItems,
    indexById,
    globalHitById: new Map(),
    snapHitById: new Map(),
    snapTitleById: new Map(),
  }
}

/**
 * 项目作用域内解析「【知识库】」只读附件（Prompt 298）：
 * - 统一使用无冒号安全相对 `ref` 格式 `_kb/<kbId>`；
 * - 优先命中当前项目已绑定知识条目（baseline / chapterRefs / unitRefs / 节点 inputs），按需结合全局知识库索引精确匹配标题；
 * - 优先定位 `<dataRoot>/knowledge/items/<kbId>/content.md`，离线或缺失时回退 `<project>/_源/知识快照/<kbId>/content.md`；
 * - 严格执行 `withinDir` + `statSync().isFile()` + `realpathSync` 边界校验。
 */
function resolveProjectKnowledgeAttachment(opts: {
  scopeProject: string
  rawName: string
  kbIdFromRef: string | null
  kbTitleFromName: string
  dataRoot?: string
  memoCtx?: ImAttachmentResolveContext
}): ResolvedImAttachment | null {
  const { scopeProject, kbIdFromRef, kbTitleFromName, memoCtx } = opts
  if (kbIdFromRef == null && kbTitleFromName === '') return null

  const kbInfo = memoCtx != null
    ? (memoCtx.kbInfo ??= buildImKbResolveMemo(scopeProject, opts.dataRoot))
    : buildImKbResolveMemo(scopeProject, opts.dataRoot)
  const { effDataRoot, globalParent, snapParent, boundTitleById, kbIndexItems, indexById } = kbInfo

  const getSnapHit = (id: string): { abs: string; root: string; bytes: number } | null => {
    if (kbInfo.snapHitById.has(id)) return kbInfo.snapHitById.get(id) ?? null
    const hit = tryKbContentInDir(projectKnowledgeSnapshotDir(scopeProject, id), snapParent)
    kbInfo.snapHitById.set(id, hit)
    return hit
  }
  const getSnapTitle = (id: string, realRoot: string): string => {
    const cached = kbInfo.snapTitleById.get(id)
    if (cached !== undefined) return cached
    const title = readKbSnapshotMetaTitle(realRoot)
    kbInfo.snapTitleById.set(id, title)
    return title
  }
  const getGlobalHit = (id: string): { abs: string; root: string; bytes: number } | null => {
    if (effDataRoot === '') return null
    if (kbInfo.globalHitById.has(id)) return kbInfo.globalHitById.get(id) ?? null
    const hit = tryKbContentInDir(knowledgeItemDir(effDataRoot, id), globalParent)
    kbInfo.globalHitById.set(id, hit)
    return hit
  }

  let kbId = ''
  if (kbIdFromRef != null) {
    if (boundTitleById.has(kbIdFromRef) || indexById.has(kbIdFromRef)) {
      kbId = kbIdFromRef
    }
  } else if (kbTitleFromName !== '') {
    // 1) 优先匹配当前项目已绑定条目的绑定标题
    for (const [id, boundTitle] of boundTitleById.entries()) {
      if (boundTitle !== '' && boundTitle === kbTitleFromName) {
        kbId = id
        break
      }
    }
    // 2) 已绑定条目在全局知识库中改名，或仅在节点 inputs 中登记 kb:<id>
    if (kbId === '') {
      for (const id of boundTitleById.keys()) {
        if (indexById.get(id)?.title === kbTitleFromName) {
          kbId = id
          break
        }
      }
    }
    // 3) 离线项目：检查已绑定条目的离线快照 meta.json 标题
    if (kbId === '') {
      for (const id of boundTitleById.keys()) {
        const hit = getSnapHit(id)
        if (hit != null && getSnapTitle(id, hit.root) === kbTitleFromName) {
          kbId = id
          break
        }
      }
    }
    // 4) 回退全局知识库索引精确标题匹配（兼容场景穿透继承或历史派工后解绑的知识条目）
    if (kbId === '') {
      const idxHit = kbIndexItems.find((it) => isSafeKnowledgeId(it.id) && it.title === kbTitleFromName)
      if (idxHit != null) kbId = idxHit.id
    }
  }

  if (kbId === '' || !isSafeKnowledgeId(kbId)) return null

  const globalHit = getGlobalHit(kbId)
  if (globalHit != null) {
    const resolvedTitle = indexById.get(kbId)?.title
      || boundTitleById.get(kbId)
      || kbTitleFromName
      || kbId
    return {
      abs: globalHit.abs,
      root: globalHit.root,
      name: `${KB_ATTACH_PREFIX}${resolvedTitle}`,
      ref: `_kb/${kbId}`,
      bytes: globalHit.bytes,
      isHome: false,
    }
  }

  const snapHit = getSnapHit(kbId)
  if (snapHit != null) {
    const resolvedTitle = getSnapTitle(kbId, snapHit.root)
      || boundTitleById.get(kbId)
      || indexById.get(kbId)?.title
      || kbTitleFromName
      || kbId
    return {
      abs: snapHit.abs,
      root: snapHit.root,
      name: `${KB_ATTACH_PREFIX}${resolvedTitle}`,
      ref: `_kb/${kbId}`,
      bytes: snapHit.bytes,
      isHome: false,
    }
  }

  return null
}

/**
 * 纯安全附件路径解析（Prompt 241 / Prompt 298）：
 * - 严格隔离全局助手（`<stateDir>/home-im-uploads/`）与项目作用域（`<project>/素材库/` + 项目知识库/离线快照）；
 * - 拒绝绝对路径、`..`、`\0`、`.trash` / `.plan-board` 及任意以 `.` 开头的隐藏目录；
 * - 所有命中均经过 `withinDir(abs, root)` + `statSync().isFile()` + `withinDir(realpathSync(abs), realpathSync(root))` 三重校验；
 * - 返回的 `abs` 仅供服务端内部打开/读取，绝不向外暴露。
 */
export function resolveImAttachmentPath(
  input: ResolveImAttachmentInput,
  memoCtx?: ImAttachmentResolveContext,
): ResolvedImAttachment | null {
  const rawProject = String(input.project ?? '').trim()
  const threadId = String(input.threadId ?? '').trim()
  const rawName = String(input.name ?? '').trim()
  const rawRef = String(input.ref ?? '').trim()
  if (rawProject === '' || (rawName === '' && rawRef === '')) return null
  if (hasUnsafeImAttachInput(rawName) || hasUnsafeImAttachInput(rawRef)) return null

  if (checkStrictScopeMismatch(rawProject, threadId) != null) return null
  const { scopeProject, isHome } = resolveEffectiveScope(rawProject)
  const stateDir = String(input.stateDir ?? '').trim()
  const activeMemo = memoCtx != null
    && memoCtx.scopeProject === scopeProject
    && memoCtx.isHome === isHome
    && memoCtx.stateDir === stateDir
    && memoCtx.dataRoot === input.dataRoot
    ? memoCtx
    : undefined
  const memoKey = activeMemo != null ? `${threadId}\0${rawRef}\0${rawName}` : ''
  if (activeMemo != null && activeMemo.resolvedCache.has(memoKey)) {
    const cached = activeMemo.resolvedCache.get(memoKey) ?? null
    return cached != null ? { ...cached } : null
  }
  const finish = (res: ResolvedImAttachment | null): ResolvedImAttachment | null => {
    if (activeMemo != null) {
      activeMemo.resolvedCache.set(memoKey, res != null ? { ...res } : null)
    }
    return res
  }

  if (rawRef.replace(/\\/g, '/').startsWith('_orig/')) {
    const origId = parseImOriginalRef(rawRef)
    if (origId == null) return finish(null)
    const orig = resolveImOriginalAttachment({ dataRoot: input.dataRoot, projectDir: isHome ? undefined : scopeProject, origId })
    return finish(orig != null ? { abs: orig.abs, root: orig.root, name: orig.name, ref: orig.ref, bytes: orig.bytes, isHome } : null)
  }

  if (isHome) {
    if (stateDir === '') return finish(null)
    let homeRootInfo: { root: string; realRoot: string } | null
    if (activeMemo != null && activeMemo.homeRootLoaded) {
      homeRootInfo = activeMemo.homeRoot
    } else {
      const root = resolvePath(join(stateDir, 'home-im-uploads'))
      if (!existsSync(root)) {
        homeRootInfo = null
      } else {
        try {
          homeRootInfo = { root, realRoot: realpathSync(root) }
        } catch {
          homeRootInfo = null
        }
      }
      if (activeMemo != null) {
        activeMemo.homeRootLoaded = true
        activeMemo.homeRoot = homeRootInfo
      }
    }
    if (homeRootInfo == null) return finish(null)
    const { root, realRoot } = homeRootInfo

    const refSegs = rawRef !== '' ? parseSafeAttachRelSegments(rawRef) : null
    const nameSegs = rawName !== '' ? parseSafeAttachRelSegments(rawName) : null
    const base = (refSegs != null ? refSegs[refSegs.length - 1] : '')
      || (nameSegs != null ? nameSegs[nameSegs.length - 1] : '')
    if (base === '' || base === '.' || base === '..' || base.startsWith('.')) return finish(null)

    const abs = resolvePath(root, base)
    if (!withinDir(abs, root) || normPathOf(abs) === normPathOf(root)) return finish(null)
    if (normPathOf(dirname(abs)) !== normPathOf(root)) return finish(null)
    let st: ReturnType<typeof statSync>
    try { st = statSync(abs) } catch { return finish(null) }
    if (!st.isFile()) return finish(null)
    let realAbs: string
    try { realAbs = realpathSync(abs) } catch { return finish(null) }
    if (!withinDir(realAbs, realRoot) || normPathOf(realAbs) === normPathOf(realRoot)) return finish(null)
    const realRel = relativePath(realRoot, realAbs).replace(/\\/g, '/')
    if (realRel === '' || realRel.startsWith('..') || isAbsolute(realRel)) return finish(null)
    if (realRel.split('/').some((seg) => seg === '' || seg === '.' || seg === '..' || seg.startsWith('.'))) return finish(null)
    const cleanName = baseName(abs)
    return finish({
      abs: realAbs,
      root: realRoot,
      name: cleanName,
      ref: cleanName,
      bytes: st.size,
      isHome: true,
    })
  }

  if (isUncPath(scopeProject) || !isAbsolute(scopeProject)) return finish(null)
  const boardExists = activeMemo != null
    ? (activeMemo.boardExists ??= existsSync(boardFile(scopeProject)))
    : existsSync(boardFile(scopeProject))
  if (!boardExists) return finish(null)

  const refSegs = rawRef !== '' ? parseSafeAttachRelSegments(rawRef) : null
  const isKbRefAttempt = refSegs != null && refSegs[0] === '_kb'
  const kbIdFromRef = isKbRefAttempt && refSegs.length === 2 && isSafeKnowledgeId(refSegs[1])
    ? refSegs[1]
    : null
  const kbTitleFromName = rawName.startsWith(KB_ATTACH_PREFIX)
    ? rawName.slice(KB_ATTACH_PREFIX.length).trim()
    : ''
  if (isKbRefAttempt) {
    if (kbIdFromRef == null) return finish(null)
    return finish(resolveProjectKnowledgeAttachment({
      scopeProject,
      rawName,
      kbIdFromRef,
      kbTitleFromName,
      dataRoot: input.dataRoot,
      memoCtx: activeMemo,
    }))
  }
  if (kbTitleFromName !== '') {
    const kbHit = resolveProjectKnowledgeAttachment({
      scopeProject,
      rawName,
      kbIdFromRef: null,
      kbTitleFromName,
      dataRoot: input.dataRoot,
      memoCtx: activeMemo,
    })
    if (kbHit != null) return finish(kbHit)
  }

  let libInfo: ImLibRootMemo | null
  if (activeMemo != null && activeMemo.libRootLoaded) {
    libInfo = activeMemo.libRootInfo
  } else {
    const libRoot = resolvePath(libraryDir(scopeProject))
    if (!existsSync(libRoot)) {
      libInfo = null
    } else {
      try {
        libInfo = { libRoot, realLibRoot: realpathSync(libRoot), subdirs: null }
      } catch {
        libInfo = null
      }
    }
    if (activeMemo != null) {
      activeMemo.libRootLoaded = true
      activeMemo.libRootInfo = libInfo
    }
  }
  if (libInfo == null) return finish(null)
  const { libRoot, realLibRoot } = libInfo

  const tryCandidate = (segs: readonly string[]): ResolvedImAttachment | null => {
    if (segs.length === 0) return null
    for (const seg of segs) {
      if (seg === '' || seg === '.' || seg === '..' || seg.startsWith('.') || seg.includes(':') || seg.includes('\0')) {
        return null
      }
    }
    const abs = resolvePath(libRoot, ...segs)
    if (!withinDir(abs, libRoot) || normPathOf(abs) === normPathOf(libRoot)) return null
    let st: ReturnType<typeof statSync>
    try { st = statSync(abs) } catch { return null }
    if (!st.isFile()) return null
    let realAbs: string
    try { realAbs = realpathSync(abs) } catch { return null }
    if (!withinDir(realAbs, realLibRoot) || normPathOf(realAbs) === normPathOf(realLibRoot)) return null
    const realRel = relativePath(realLibRoot, realAbs).replace(/\\/g, '/')
    if (realRel === '' || realRel.startsWith('..') || isAbsolute(realRel)) return null
    if (realRel.split('/').some((seg) => seg === '' || seg === '.' || seg === '..' || seg.startsWith('.'))) return null
    const refRel = relativePath(libRoot, abs).replace(/\\/g, '/')
    if (refRel.split('/').some((seg) => seg === '' || seg === '.' || seg === '..' || seg.startsWith('.'))) return null
    return {
      abs: realAbs,
      root: realLibRoot,
      name: baseName(abs),
      ref: refRel,
      bytes: st.size,
      isHome: false,
    }
  }

  // 1) 若传入安全相对 ref：直接匹配 <素材库>/<ref>
  if (refSegs != null) {
    const hit = tryCandidate(refSegs)
    if (hit != null) return finish(hit)
  }

  // 2) 若 name 本身含合法一级子目录（如待发送区的 `_im/xxx.docx` 或 `<unitId>/xxx.docx`）：匹配 <素材库>/<name>
  const nameSegs = rawName !== '' ? parseSafeAttachRelSegments(rawName) : null
  if (nameSegs != null && nameSegs.length === 2) {
    const hit = tryCandidate(nameSegs)
    if (hit != null) return finish(hit)
  }

  // 3) 按纯 basename 依次回退匹配
  const base = (nameSegs != null ? nameSegs[nameSegs.length - 1] : '')
    || (refSegs != null ? refSegs[refSegs.length - 1] : '')
  if (base === '' || base === '.' || base === '..' || base.startsWith('.')) return finish(null)

  const triedDirs = new Set<string>()
  if (threadId.startsWith('unit:')) {
    const unitId = threadId.slice('unit:'.length).trim()
    if (unitId !== '' && !unitId.startsWith('.') && isSafeInstructionId(unitId)) {
      triedDirs.add(unitId)
      const hit = tryCandidate([unitId, base])
      if (hit != null) return finish(hit)
    }
  }

  triedDirs.add('_im')
  const imHit = tryCandidate(['_im', base])
  if (imHit != null) return finish(imHit)

  const rootHit = tryCandidate([base])
  if (rootHit != null) return finish(rootHit)

  // 遍历 <素材库>/ 下一级非隐藏子目录中匹配 <base> 的文件（兼容历史旧消息与从素材库关联的附件）
  let subdirs = libInfo.subdirs
  if (subdirs == null) {
    try {
      subdirs = readdirSync(libRoot, { withFileTypes: true })
        .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
        .map((d) => d.name)
        .sort((a, b) => a.localeCompare(b))
    } catch {
      subdirs = []
    }
    libInfo.subdirs = subdirs
  }
  for (const subName of subdirs) {
    if (triedDirs.has(subName)) continue
    const hit = tryCandidate([subName, base])
    if (hit != null) return finish(hit)
  }

  return finish(null)
}

export interface HealedConfirmPatch {
  token: string
  status: 'confirmed' | 'cancelled' | 'superseded'
  message?: string
  followUiAction?: ChatUiAction
}

/** 统一补齐审批按钮状态（严守单调终态原则：confirmed/cancelled 不降级，superseded 不被 pending/expired 降级但可升级至 confirmed/cancelled） */
export function enrichConfirmUiActions(
  acts: readonly ChatUiAction[] | undefined,
  _superseded = false,
  onHealedTerminal?: (patch: HealedConfirmPatch) => void,
): ChatUiAction[] | undefined {
  if (!Array.isArray(acts) || acts.length === 0) return undefined
  let changed = false
  const out: ChatUiAction[] = []
  const followUps: ChatUiAction[] = []
  for (const act of acts) {
    if (act.kind === 'confirm_action' && typeof act.confirmToken === 'string' && act.confirmToken.trim() !== '') {
      const token = act.confirmToken.trim()
      const live = getPendingConfirmStatus(token)
      const isPersistedTerminal = act.confirmStatus === 'confirmed' || act.confirmStatus === 'cancelled'
      if (isPersistedTerminal) {
        if (live.status === 'expired' || live.status === 'pending' || live.status === 'superseded') {
          out.push(act)
        } else {
          const sameTerminal = live.status === act.confirmStatus
          const curRes = typeof act.confirmResult === 'string' ? act.confirmResult.trim() : ''
          const liveMsg = typeof live.message === 'string' ? live.message.trim() : ''
          const richerMsg = sameTerminal && liveMsg !== '' && (curRes === '' || liveMsg.length > curRes.length)
            ? live.message
            : undefined
          const liveFollow = sameTerminal && live.status === 'confirmed' && live.uiAction != null && live.uiAction.kind !== 'confirm_action'
            ? live.uiAction
            : undefined
          const needFollow = liveFollow != null && act.followUiAction == null
          if ((richerMsg !== undefined && richerMsg !== act.confirmResult) || needFollow) {
            changed = true
            out.push({
              ...act,
              ...(richerMsg !== undefined ? { confirmResult: richerMsg } : {}),
              ...(needFollow ? { followUiAction: liveFollow } : {}),
            })
          } else {
            out.push(act)
          }
          if (liveFollow != null) {
            followUps.push(liveFollow)
          }
        }
      } else if (act.confirmStatus === 'superseded') {
        if (live.status === 'pending' || live.status === 'expired') {
          out.push(act)
        } else if (live.status === 'superseded') {
          const curRes = typeof act.confirmResult === 'string' ? act.confirmResult.trim() : ''
          const liveMsg = typeof live.message === 'string' ? live.message.trim() : ''
          const richerMsg = liveMsg !== '' && (curRes === '' || liveMsg.length > curRes.length)
            ? live.message
            : undefined
          if (richerMsg !== undefined && richerMsg !== act.confirmResult) {
            changed = true
            out.push({ ...act, confirmResult: richerMsg })
          } else {
            out.push(act)
          }
        } else {
          changed = true
          const followAct = live.status === 'confirmed' && live.uiAction != null && live.uiAction.kind !== 'confirm_action'
            ? live.uiAction
            : undefined
          out.push({
            ...act,
            confirmStatus: live.status,
            ...(live.message != null ? { confirmResult: live.message } : {}),
            ...(followAct != null ? { followUiAction: followAct } : {}),
          })
          if (followAct != null) {
            followUps.push(followAct)
          }
          onHealedTerminal?.({
            token,
            status: live.status,
            ...(live.message != null && live.message.trim() !== '' ? { message: live.message } : {}),
            ...(followAct != null ? { followUiAction: followAct } : {}),
          })
        }
      } else {
        // Prompt 361：严格以 getPendingConfirmStatus(token) 真实状态为准，不再因差 1 句追问强行将有效待确认按钮标灰
        const effectiveStatus = live.status
        const effectiveMessage = live.message
        const followAct = live.status === 'confirmed' && live.uiAction != null && live.uiAction.kind !== 'confirm_action'
          ? live.uiAction
          : undefined
        const needFollow = followAct != null && act.followUiAction == null
        if (effectiveStatus !== act.confirmStatus || (effectiveMessage != null && effectiveMessage !== act.confirmResult) || needFollow) {
          changed = true
        }
        out.push({
          ...act,
          confirmStatus: effectiveStatus,
          ...(effectiveMessage != null ? { confirmResult: effectiveMessage } : {}),
          ...(followAct != null ? { followUiAction: followAct } : {}),
        })
        if (followAct != null) {
          followUps.push(followAct)
        }
        if (live.status === 'confirmed' || live.status === 'cancelled' || live.status === 'superseded') {
          onHealedTerminal?.({
            token,
            status: live.status,
            ...(live.message != null && live.message.trim() !== '' ? { message: live.message } : {}),
            ...(followAct != null ? { followUiAction: followAct } : {}),
          })
        }
      }
    } else {
      out.push(act)
    }
  }
  if (followUps.length === 0) return changed ? out : undefined
  const seen = new Set(
    out.map((a) => JSON.stringify([
      a.kind,
      a.project ?? '',
      a.unitId ?? '',
      a.fileRel ?? '',
      a.deliverableId ?? '',
      a.view ?? '',
      a.manager ?? '',
      a.scenario ?? '',
      a.nodeKey ?? '',
      a.coverId ?? '',
      a.templateId ?? '',
      a.confirmToken ?? '',
    ])),
  )
  const merged = [...out]
  let addedFollowUp = false
  for (const f of followUps) {
    const k = JSON.stringify([
      f.kind,
      f.project ?? '',
      f.unitId ?? '',
      f.fileRel ?? '',
      f.deliverableId ?? '',
      f.view ?? '',
      f.manager ?? '',
      f.scenario ?? '',
      f.nodeKey ?? '',
      f.coverId ?? '',
      f.templateId ?? '',
      f.confirmToken ?? '',
    ])
    if (seen.has(k)) continue
    seen.add(k)
    merged.push(f)
    addedFollowUp = true
  }
  return changed || addedFollowUp ? merged : undefined
}

export function enrichMessageAttachments(
  messages: readonly ChatMessageItem[],
  opts: { project: string; threadId?: string; stateDir?: string; dataRoot?: string },
): ChatMessageItem[] {
  const { scopeProject, isHome } = resolveEffectiveScope(opts.project)
  let lastUserIdx = -1
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i]?.role === 'user') {
      lastUserIdx = i
      break
    }
  }
  const healedPatches: HealedConfirmPatch[] = []
  const attachMemoCtx = createImAttachmentResolveContext({
    project: opts.project,
    stateDir: opts.stateDir,
    dataRoot: opts.dataRoot,
  })
  let cachedRegistryProjects: Array<{ path: string; name: string; at: string }> | null = null
  const getRegistryProjects = (): Array<{ path: string; name: string; at: string }> => {
    if (cachedRegistryProjects != null) return cachedRegistryProjects
    const sd = typeof opts.stateDir === 'string' ? opts.stateDir.trim() : ''
    cachedRegistryProjects = sd !== '' ? readProjects(sd) : []
    return cachedRegistryProjects
  }
  const result = messages.map((m, idx) => {
    const superseded = lastUserIdx >= 0 && idx < lastUserIdx
    let baseActions = m.uiActions
    // 兜底补卡：若最新一轮助手回复正文里提到了后端仍处于 pending 的 lct- 令牌，但事件提取漏掉了 confirm_action，自动补回审批按钮
    if (!superseded && m.role === 'assistant' && typeof m.text === 'string' && m.text.includes('lct-')) {
      const mentioned = m.text.match(/\blct-[0-9a-f]{12}\b/g)
      if (mentioned != null && mentioned.length > 0) {
        const existingTokens = new Set(
          (baseActions ?? [])
            .filter((a) => a.kind === 'confirm_action' && typeof a.confirmToken === 'string')
            .map((a) => a.confirmToken!.trim()),
        )
        const extras: ChatUiAction[] = []
        const seenMention = new Set<string>()
        for (const tok of mentioned) {
          if (seenMention.has(tok) || existingTokens.has(tok)) continue
          seenMention.add(tok)
          const live = getPendingConfirmStatus(tok)
          if (live.status === 'pending') {
            extras.push({
              kind: 'confirm_action',
              label: '确认执行',
              confirmToken: tok,
              ...(live.preview != null && live.preview !== '' ? { confirmPreview: live.preview.slice(0, 160) } : {}),
              confirmStatus: 'pending',
            })
          }
        }
        if (extras.length > 0) {
          baseActions = [...(baseActions ?? []), ...extras]
        }
      }
    }
    const enrichedActions = enrichConfirmUiActions(baseActions, superseded, (p) => healedPatches.push(p))
    const actionsBeforePathNorm = enrichedActions ?? baseActions
    const normalizedPathActions = normalizeCrossDeviceUiActions(actionsBeforePathNorm, {
      scopeProject,
      isHome,
      stateDir: opts.stateDir,
      dataRoot: opts.dataRoot,
      getProjects: getRegistryProjects,
    })
    const nextUiActions = normalizedPathActions ?? enrichedActions ?? (baseActions !== m.uiActions ? baseActions : undefined)
    if (!Array.isArray(m.attachments) || m.attachments.length === 0) {
      return nextUiActions != null ? { ...m, uiActions: nextUiActions } : m
    }
    const enriched: ChatMessageAttachment[] = m.attachments.map((att) => {
      const lookupName = hasUnsafeImAttachInput(att.name) ? attachmentBaseName(att.name) : att.name
      const lookupRef = hasUnsafeImAttachInput(att.ref ?? '') ? undefined : att.ref
      const resolved = resolveImAttachmentPath({
        project: opts.project,
        threadId: opts.threadId,
        name: lookupName,
        ref: lookupRef,
        stateDir: opts.stateDir,
        dataRoot: opts.dataRoot,
      }, attachMemoCtx)
      if (resolved != null) {
        return {
          name: resolved.name,
          bytes: resolved.bytes,
          ref: resolved.ref,
          exists: true,
        }
      }
      const cleanName = attachmentBaseName(att.name) || att.name
      const safeRef = isHome
        ? (parseImOriginalRef(att.ref ?? '') != null ? att.ref : undefined)
        : (safeRelativeAttachRef(att.ref ?? '', true) ?? safeRelativeAttachRef(att.name ?? '', false))
      return {
        name: cleanName,
        ...(typeof att.bytes === 'number' && Number.isFinite(att.bytes) && att.bytes > 0 ? { bytes: att.bytes } : {}),
        ...(safeRef != null ? { ref: safeRef } : {}),
        exists: false,
      }
    })
    return { ...m, attachments: enriched, ...(nextUiActions != null ? { uiActions: nextUiActions } : {}) }
  })

  // 自愈闭环：若历史快照里的 pending/expired 按钮已在持久化账本中落为终态，顺带回写固化到磁盘快照
  if (healedPatches.length > 0 && scopeProject !== '') {
    const dirs: string[] = isHome
      ? [
        ...(typeof opts.dataRoot === 'string' && opts.dataRoot.trim() !== '' ? [sharedHomeImHistoryDir(opts.dataRoot.trim())] : []),
        ...(typeof opts.stateDir === 'string' && opts.stateDir.trim() !== '' ? [fallbackHomeImHistoryDir(opts.stateDir.trim())] : []),
      ]
      : [projectImHistoryDir(scopeProject)]
    const dedup = new Map<string, HealedConfirmPatch>()
    for (const p of healedPatches) dedup.set(p.token, p)
    for (const dir of dirs) {
      for (const p of dedup.values()) {
        try {
          patchConfirmActionInHistory(
            dir,
            p.token,
            { status: p.status, message: p.message, followUiAction: p.followUiAction },
            opts.threadId,
          )
        } catch { /* 自愈写回失败不阻断历史读取 */ }
      }
    }
  }
  return result
}

export function createImHandlers(ctx: ImRouteCtx): RouteHandler[] {
  const { deps } = ctx

  const resolveScopeWithMeta = (project: string): {
    scopeProject: string
    isHome: boolean
    homeMeta: ReturnType<typeof homeScopeMeta> | null
  } => {
    const base = resolveEffectiveScope(project)
    return {
      ...base,
      homeMeta: base.isHome ? homeScopeMeta(deps) : null,
    }
  }

  return [
    ...createImSearchHandlers({ deps, readEventsForSession, readThreadHistorySnapshot, collectNotesByUnit }),
    /* 1. GET /im/threads?project=<dir|__home__> */
    {
      match: (method, sub) => method === 'GET' && sub === '/im/threads',
      run: async (_req, res, u) => {
        const project = imScopeFromUrl(u)
        if (project === '') return sendErr(res, 400, '需要 project 查询参数（项目根绝对路径或 __home__）')
        const isHome = project === HOME_IM_SCOPE
        const homeMeta = homeScopeMeta(deps)
        const homeThreads = isHome ? readIdeaThreads(HOME_IM_SCOPE, homeMeta.threadsFile) : []
        let projectBase = null as ReturnType<typeof getProjectImThreadsBase> | null
        if (!isHome) {
          try { projectBase = getProjectImThreadsBase(project) } catch (e) {
            const code = (e as { code?: string }).code
            return sendErr(res, code === 'BOARD_NOT_FOUND' ? 404 : 500, e instanceof Error ? e.message : String(e))
          }
        }
        const projectIdeas = projectBase?.projectIdeas ?? []
        const notesByUnit = projectBase?.notesByUnit ?? new Map()
        const attachmentsCountByUnit = projectBase?.attachmentsCountByUnit ?? new Map<string, number>()
        const inflightIds = isHome ? new Set<string>() : new Set(inflight(project).map((x) => x.id))

        type ThreadItem = {
          id: string
          kind: 'idea' | 'unit'
          scope?: string
          title: string
          pinned: boolean
          unitId: string | null
          sessionId: string
          status: 'idle' | 'pending' | 'doing' | 'review' | 'done' | 'blocked'
          liveProgress: LiveProgressEntry | null
          livePhase: string
          alert: LiveProgressAlert | null
          attachmentsCount: number
          notesCount: number
          lastPreview: string
          updatedAt: string
          createdAt: string
          model: string | null
          llmProvider: string | null
          reasoningEffort: string | null
          _order: number
        }

        const list: ThreadItem[] = []
        let order = 0

        const pushIdeaItem = (idea: ImIdeaThread, scope?: string): void => {
          const lp = idea.sessionId !== '' ? getLiveProgress(idea.sessionId) : null
          const busy = isImSessionBusy(idea.sessionId)
          const alert = lp?.alert ?? null
          const displayStep = lp != null ? Math.max(lp.step, lp.toolCalls ?? 0) : 0
          const activeEvs = busy && idea.sessionId !== '' ? readActiveEventsFast(deps, idea.sessionId) : []
          const liveStream = busy && idea.sessionId !== ''
            ? resolveLiveStreamForSession(activeEvs, idea.sessionId, isHome ? undefined : { projectDir: project })
            : null
          const phaseText = busy ? resolveLivePhaseText(lp, liveStream?.livePhaseText) : ''
          const livePhase = busy && (lp != null || phaseText !== '')
            ? formatLivePhase(displayStep, phaseText || '正在思考…')
            : ''
          list.push({
            id: idea.id,
            kind: 'idea',
            ...(scope != null ? { scope } : {}),
            title: idea.title,
            pinned: idea.pinned === true,
            unitId: null,
            sessionId: idea.sessionId,
            status: busy ? 'doing' : 'idle',
            liveProgress: busy ? lp : null,
            livePhase,
            alert,
            attachmentsCount: 0,
            notesCount: 0,
            lastPreview: alert?.summary ?? (livePhase !== '' ? livePhase : idea.lastPreview),
            updatedAt: latestIso(lp?.updatedAt, alert?.at, idea.updatedAt, idea.createdAt),
            createdAt: idea.createdAt,
            model: idea.model,
            llmProvider: idea.llmProvider,
            reasoningEffort: idea.reasoningEffort,
            _order: order++,
          })
        }

        if (isHome) {
          for (const idea of homeThreads) {
            pushIdeaItem(idea, HOME_IM_SCOPE)
          }
        } else {
          // Prompt 248：项目域严格只返回本项目的日常会话（idea:*），绝不混入首页 home:* 会话
          for (const idea of projectIdeas) {
            pushIdeaItem(idea)
          }
        }

        const taskNodes = projectBase?.taskNodes ?? []
        if (!isHome && taskNodes.length > 0) {
          getProjectAnomalyCount(project, taskNodes)
        }
        for (const n of taskNodes) {
          const isInf = inflightIds.has(n.id)
          const status = unitImStatus(project, n, isInf)
          const reviewSid = typeof n.review?.childId === 'string' ? n.review.childId.trim() : ''
          const alert = getUnitAlert(project, n.id, status === 'review' && reviewSid !== '' ? reviewSid : n.childId)
          const notes = notesByUnit.get(n.id) ?? []
          if (!hasUnitThreadActivity({ node: n, reviewSid, isInflight: isInf, status, alert, notesCount: notes.length })) {
            continue
          }
          const lp = status === 'review' && reviewSid !== ''
            ? (getLiveProgress(reviewSid) ?? getUnitLiveProgress(project, n.id, reviewSid))
            : getUnitLiveProgress(project, n.id, n.childId)
          const displayStep = lp != null ? Math.max(lp.step, lp.toolCalls ?? 0) : 0
          const activeSid = status === 'review' && reviewSid !== '' ? reviewSid : String(n.childId ?? '').trim()
          const activeEvs = (status === 'doing' || status === 'review') && activeSid !== ''
            ? readActiveEventsFast(deps, activeSid)
            : []
          const liveStream = (status === 'doing' || status === 'review') && activeSid !== ''
            ? resolveLiveStreamForSession(activeEvs, activeSid, { projectDir: project })
            : null
          const phaseText = (status === 'doing' || status === 'review')
            ? resolveLivePhaseText(lp, liveStream?.livePhaseText)
            : ''
          const livePhase = (status === 'doing' || status === 'review') && (lp != null || phaseText !== '')
            ? formatLivePhase(displayStep, phaseText || (status === 'review' ? '正在启动审稿' : '正在准备执行'))
            : ''
          const staleDoing = !isInf && n.status === 'doing' && isStaleDoingUnit(project, n)
          const existingSessionErr = String(n.childId ?? '').trim() !== ''
            ? getImSessionError(String(n.childId ?? '').trim())
            : ''
          const lastNote = notes.length > 0 ? notes[notes.length - 1] : null
          const attachmentsCount = attachmentsCountByUnit.get(n.id) ?? 0
          const preview = alert?.summary
            ?? (livePhase !== '' ? livePhase
              : (staleDoing && existingSessionErr === ''
                ? STALE_DOING_RECOVERY_HINT
                : (lastNote?.text.trim() !== '' && lastNote != null
                  ? lastNote.text.trim().replace(/\s+/g, ' ').slice(0, 120)
                  : (typeof n.note === 'string' && n.note.trim() !== ''
                    ? n.note.trim().replace(/\s+/g, ' ').slice(0, 120)
                    : (n.lastReject?.reasons?.[0] ?? '')))))
          list.push({
            id: 'unit:' + n.id,
            kind: 'unit',
            title: n.title,
            pinned: false,
            unitId: n.id,
            sessionId: String(n.childId ?? ''),
            status,
            liveProgress: (status === 'doing' || status === 'review') ? lp : null,
            livePhase,
            alert,
            attachmentsCount,
            notesCount: notes.length,
            lastPreview: preview,
            updatedAt: latestIso(lp?.updatedAt, alert?.at, lastNote?.at, n.outputVersion?.at, n.updatedAt, n.lease?.at),
            createdAt: n.updatedAt ?? '',
            model: n.model ?? null,
            llmProvider: n.llmProvider ?? null,
            reasoningEffort: n.reasoningEffort ?? null,
            _order: order++,
          })
        }

        // 日常会话统一按「熔断告警 > 运行中 > 轻告警 > 最近活跃时间倒序」排序（兼容其他历史 pinned: true 条目）
        const rankOf = (t: ThreadItem): number => {
          if (t.pinned) return 0
          if (t.alert?.shouldAbort === true) return 1
          if (t.status === 'doing' || t.status === 'review') return 2
          if (t.alert != null) return 3
          return 4
        }
        list.sort((a, b) => {
          const ra = rankOf(a)
          const rb = rankOf(b)
          if (ra !== rb) return ra - rb
          const ta = parseTimestampMs(a.updatedAt)
          const tb = parseTimestampMs(b.updatedAt)
          if (ta !== tb) return tb - ta
          return a._order - b._order
        })

        const threads = list.map(({ _order: _unused, ...rest }) => rest)
        const counts = {
          total: threads.length,
          ideas: threads.filter((t) => t.kind === 'idea').length,
          units: threads.filter((t) => t.kind === 'unit').length,
          running: threads.filter((t) => t.status === 'doing' || t.status === 'review' || t.alert?.shouldAbort === true).length,
          alerts: threads.filter((t) => t.alert != null).length,
        }
        return sendJson(res, 200, { ok: true, threads, counts })
      },
    },

    /* 2b. GET /im/tool-output?project=<dir|__home__>&threadId=<id>&callId=<cid>&name=<name>&step=<n> */
    {
      match: (method, sub) => method === 'GET' && sub === '/im/tool-output',
      run: async (_req, res, u) => {
        const project = imScopeFromUrl(u)
        const threadId = (u.searchParams.get('threadId') ?? u.searchParams.get('id') ?? '').trim()
        const callId = (u.searchParams.get('callId') ?? '').trim()
        const name = (u.searchParams.get('name') ?? '').trim()
        const stepRaw = (u.searchParams.get('step') ?? '').trim()
        if (project === '' || threadId === '') {
          return sendErr(res, 400, '需要 project 与 threadId 查询参数')
        }
        if (callId === '' && name === '') {
          return sendErr(res, 400, '需要 callId 或 name 查询参数')
        }
        const scopeErr = checkStrictScopeMismatch(project, threadId)
        if (scopeErr != null) return sendErr(res, 400, scopeErr)

        const { scopeProject, isHome, homeMeta } = resolveScopeWithMeta(project)
        let targetSid = ''
        if (isIdeaOrHomeThreadId(threadId)) {
          const idea = readIdeaThreads(scopeProject, homeMeta?.threadsFile).find((t) => t.id === threadId)
          if (idea == null) return sendErr(res, 404, '该条历史记录未保留原始完整返回（仅含预览摘要）')
          targetSid = idea.sessionId
        } else if (isHome) {
          return sendErr(res, 404, '该条历史记录未保留原始完整返回（仅含预览摘要）')
        } else {
          let loaded
          try { loaded = load(project) } catch (e) {
            const code = (e as { code?: string }).code
            return sendErr(res, code === 'BOARD_NOT_FOUND' ? 404 : 500, e instanceof Error ? e.message : String(e))
          }
          const node = parseUnitIdFromThreadId(threadId, loaded.board.nodes)
          if (node == null) return sendErr(res, 404, '该条历史记录未保留原始完整返回（仅含预览摘要）')
          targetSid = threadId.startsWith('review:')
            ? String(node.review?.childId ?? '').trim()
            : String(node.childId ?? '').trim()
        }

        let rawEvents: readonly unknown[] = targetSid !== '' ? readEventsForSession(deps, targetSid) : []
        if (rawEvents.length === 0) {
          rawEvents = readThreadSeedEvents(deps, scopeProject, isHome, threadId, targetSid || undefined)
        }
        if (rawEvents.length === 0) {
          return sendErr(res, 404, '该条历史记录未保留原始完整返回（仅含预览摘要）')
        }
        const stepParsed = stepRaw !== '' ? Number(stepRaw) : NaN
        const step = Number.isFinite(stepParsed) && stepParsed > 0 ? Math.floor(stepParsed) : undefined
        const detail = extractFullToolCallDetail(rawEvents, {
          ...(callId !== '' ? { callId } : {}),
          ...(name !== '' ? { name } : {}),
          ...(step !== undefined ? { step } : {}),
          ...(isHome ? {} : { projectDir: scopeProject }),
        })
        if (detail == null) {
          return sendErr(res, 404, '该条历史记录未保留原始完整返回（仅含预览摘要）')
        }
        return sendJson(res, 200, { ok: true, detail })
      },
    },

    /* 2. GET /im/messages?project=<dir|__home__>&threadId=<id> */
    {
      match: (method, sub) => method === 'GET' && sub === '/im/messages',
      run: async (_req, res, u) => {
        const project = imScopeFromUrl(u)
        const threadId = (u.searchParams.get('threadId') ?? u.searchParams.get('id') ?? '').trim()
        if (project === '' || threadId === '') {
          return sendErr(res, 400, '需要 project 与 threadId 查询参数')
        }
        const scopeErr = checkStrictScopeMismatch(project, threadId)
        if (scopeErr != null) return sendErr(res, 400, scopeErr)
        const { scopeProject, isHome, homeMeta } = resolveScopeWithMeta(project)

        // 日常会话（全局 home:* / 项目内 idea:*）
        if (isIdeaOrHomeThreadId(threadId)) {
          const idea = readIdeaThreads(scopeProject, homeMeta?.threadsFile).find((t) => t.id === threadId)
          if (idea == null) return sendErr(res, 404, '日常会话不存在：' + threadId)
          const busy = isImSessionBusy(idea.sessionId)
          const pending = idea.sessionId !== '' ? getImPendingMessages(idea.sessionId) : []
          const { extracted, snapshot, mergedBase } = resolveImSessionMessagesCached({
            deps,
            scopeProject,
            isHome,
            threadId: idea.id,
            kind: 'idea',
            sessionId: idea.sessionId,
            busy,
            hasActiveError: idea.sessionId !== '' && getImSessionError(idea.sessionId) !== '',
            hasPending: pending.length > 0,
            extractOpts: {
              ...(isHome ? {} : { projectDir: scopeProject }),
              expectedProvider: idea.llmProvider ?? undefined,
              expectedModel: idea.model ?? undefined,
              expectedReasoningEffort: idea.reasoningEffort ?? undefined,
              checkConfigMismatch: false,
            },
            readSnapshot: () => readThreadHistorySnapshot(deps, scopeProject, isHome, idea.id),
            readSeedEvents: () => readThreadSeedEvents(deps, scopeProject, isHome, idea.id, idea.sessionId || undefined),
          })
          const messages = enrichMessageAttachments(
            mergePendingMessages(mergedBase, pending, {
              onDropStale: idea.sessionId !== ''
                ? (stale) => { pruneImPendingMessages(idea.sessionId, stale) }
                : undefined,
            }),
            { project: scopeProject, threadId: idea.id, stateDir: deps.stateDir, dataRoot: assetRootOf(deps) },
          )
          const lp = idea.sessionId !== '' ? getLiveProgress(idea.sessionId) : null
          const metrics = mergeMetricsWithSnapshot(extracted.metrics, lp, snapshot?.metrics)
          const liveEvs = busy && idea.sessionId !== '' ? readEventsForSession(deps, idea.sessionId) : []
          const liveStream = busy && idea.sessionId !== ''
            ? resolveLiveStreamForSession(liveEvs, idea.sessionId, isHome ? undefined : { projectDir: scopeProject })
            : null
          const phaseText = busy ? resolveLivePhaseText(lp, liveStream?.livePhaseText, extracted.lastPhase) : ''
          const livePhase = busy && (lp != null || phaseText !== '')
            ? formatLivePhase(Math.max(lp?.step ?? 0, metrics.steps, lp?.toolCalls ?? 0), phaseText || '正在思考…')
            : ''
          const responseMessages = busy
            ? withStreamingPreviewMessage(messages, liveStream, metrics.model ?? idea.model)
            : messages
          const lastError = resolveImLastErrorForResponse(idea.sessionId, busy, responseMessages)
          const rawAlert = lp?.alert ?? extracted.detectedAlert
          const diagObj = rawAlert != null ? toDiagAlert(rawAlert) : null
          const diagCard = rawAlert != null && diagObj != null
            ? {
              ...rawAlert,
              severity: diagObj.severity,
              ...formatDesensitizedDiagSummary(diagObj, isHome ? {} : { projectDir: scopeProject }),
            }
            : null
          return sendJson(res, 200, {
            ok: true,
            threadId: idea.id,
            kind: 'idea',
            ...(isHome ? { scope: HOME_IM_SCOPE } : {}),
            mode: 'chat',
            title: idea.title,
            pinned: idea.pinned === true,
            sessionId: idea.sessionId,
            status: busy ? 'doing' : 'idle',
            model: idea.model,
            llmProvider: idea.llmProvider,
            reasoningEffort: idea.reasoningEffort,
            messages: responseMessages,
            metrics: (metrics.steps > 0 || metrics.totalTokens > 0) ? metrics : null,
            liveProgress: busy ? lp : null,
            livePhase,
            diagCard,
            ...(lastError !== '' ? { lastError } : {}),
          })
        }

        if (isHome) {
          return sendErr(res, 404, '工作台助手仅支持日常会话（home:* / idea:*）：' + threadId)
        }

        // 节点 / AI审查会话：优先复用项目级 IM 线程底座缓存（避免重复 load(project) 与全量 readAllEvents）
        let projectBase: ReturnType<typeof getProjectImThreadsBase>
        try { projectBase = getProjectImThreadsBase(project) } catch (e) {
          const code = (e as { code?: string }).code
          return sendErr(res, code === 'BOARD_NOT_FOUND' ? 404 : 500, e instanceof Error ? e.message : String(e))
        }
        let node = parseUnitIdFromThreadId(threadId, projectBase.taskNodes)
        if (node == null) {
          try {
            const loaded = load(project)
            node = parseUnitIdFromThreadId(threadId, loaded.board.nodes)
          } catch (e) {
            const code = (e as { code?: string }).code
            return sendErr(res, code === 'BOARD_NOT_FOUND' ? 404 : 500, e instanceof Error ? e.message : String(e))
          }
        }
        if (node == null) return sendErr(res, 404, '会话不存在：' + threadId)

        // AI审查会话：review:<unitId>
        if (threadId.startsWith('review:')) {
          const reviewSid = String(node.review?.childId ?? '').trim()
          const staleReview = isStaleRunningReview(project, node)
          const reviewState = staleReview ? 'error' : String(node.review?.state ?? '')
          const status = reviewState === 'running' ? 'review' : 'done'
          const { extracted, snapshot, useSnapshot, mergedBase: mergedMessages } = resolveImSessionMessagesCached({
            deps,
            scopeProject: project,
            isHome: false,
            threadId: 'review:' + node.id,
            kind: 'review',
            sessionId: reviewSid,
            busy: status === 'review',
            hasActiveError: reviewSid !== '' && getImSessionError(reviewSid) !== '',
            hasPending: reviewSid !== '' && getImPendingMessages(reviewSid).length > 0,
            extractOpts: { projectDir: project },
            readSnapshot: () => readThreadHistorySnapshot(deps, project, false, 'review:' + node.id),
            readSeedEvents: () => readThreadSeedEvents(deps, project, false, 'review:' + node.id, reviewSid || undefined),
          })
          const lp = reviewSid !== '' ? getLiveProgress(reviewSid) : null
          const metrics = useSnapshot
            ? mergeMetricsWithSnapshot(extracted.metrics, lp, snapshot?.metrics)
            : mergeMetrics(extracted.metrics, lp)
          const rawAlert = lp?.alert ?? extracted.detectedAlert
          const diagObj = rawAlert != null ? toDiagAlert(rawAlert) : null
          const diagCard = rawAlert != null && diagObj != null
            ? {
              ...rawAlert,
              severity: diagObj.severity,
              ...formatDesensitizedDiagSummary(diagObj, {
                projectDir: project,
                unitId: node.id,
                unitTitle: node.title + ' · AI审查',
              }),
            }
            : null
          const liveEvs = status === 'review' && reviewSid !== '' ? readEventsForSession(deps, reviewSid) : []
          const liveStream = status === 'review' && reviewSid !== ''
            ? resolveLiveStreamForSession(liveEvs, reviewSid, { projectDir: project })
            : null
          const phaseText = status === 'review'
            ? resolveLivePhaseText(lp, liveStream?.livePhaseText, extracted.lastPhase)
            : ''
          const livePhase = status === 'review' && (lp != null || phaseText !== '')
            ? formatLivePhase(Math.max(lp?.step ?? 0, metrics.steps, lp?.toolCalls ?? 0), phaseText || '正在启动审稿')
            : ''
          const enrichedReviewMessages = enrichMessageAttachments(mergedMessages, {
            project,
            threadId: 'review:' + node.id,
            stateDir: deps.stateDir,
            dataRoot: assetRootOf(deps),
          })
          const responseReviewMessages = status === 'review'
            ? withStreamingPreviewMessage(enrichedReviewMessages, liveStream, metrics.model)
            : enrichedReviewMessages
          return sendJson(res, 200, {
            ok: true,
            threadId: 'review:' + node.id,
            kind: 'review',
            unitId: node.id,
            title: node.title + ' · AI审查',
            mode: 'chat',
            sessionId: reviewSid,
            reviewSessionId: reviewSid,
            reviewState,
            status,
            model: metrics.model ?? null,
            llmProvider: null,
            reasoningEffort: metrics.reasoningEffort ?? null,
            messages: responseReviewMessages,
            metrics: (metrics.steps > 0 || metrics.totalTokens > 0) ? metrics : null,
            liveProgress: status === 'review' ? lp : null,
            livePhase,
            diagCard,
          })
        }

        const fullThreadId = 'unit:' + node.id
        const isInf = inflight(project).some((x) => x.id === node.id)
        const status = unitImStatus(project, node, isInf)
        const reviewSid = String(node.review?.childId ?? '').trim()
        const staleReview = isStaleRunningReview(project, node)
        const reviewState = staleReview ? 'error' : String(node.review?.state ?? '')
        const lp = status === 'review' && reviewSid !== ''
          ? (getLiveProgress(reviewSid) ?? getUnitLiveProgress(project, node.id, reviewSid))
          : getUnitLiveProgress(project, node.id, node.childId)
        const memAlert = getUnitAlert(project, node.id, status === 'review' && reviewSid !== '' ? reviewSid : node.childId)
        const unitNotes = projectBase.notesByUnit.get(node.id) ?? []
        const materials = resolveMaterials(project, node).map((m) => ({
          name: m.name,
          rel: m.rel,
          exists: m.exists,
          bytes: m.bytes,
        }))

        const sid = String(node.childId ?? '').trim()
        const isPendingMode = status === 'pending' && sid === ''

        if (isPendingMode) {
          const rawNoteMsgs: ChatMessageItem[] = unitNotes.map((note, idx) => ({
            id: `note-${idx + 1}-${note.at}`,
            role: 'user',
            text: note.text,
            at: note.at,
            isNote: true,
            ...(note.attachments.length > 0
              ? { attachments: note.attachments.map((a) => ({ name: a.name, bytes: a.bytes, ...(a.ref != null ? { ref: a.ref } : {}) })) }
              : {}),
          }))
          const messages = enrichMessageAttachments(rawNoteMsgs, {
            project,
            threadId: fullThreadId,
            stateDir: deps.stateDir,
            dataRoot: assetRootOf(deps),
          })
          const memDiag = memAlert != null ? toDiagAlert(memAlert) : null
          const diagCard = memAlert != null && memDiag != null
            ? {
              ...memAlert,
              severity: memDiag.severity,
              ...formatDesensitizedDiagSummary(memDiag, {
                projectDir: project,
                unitId: node.id,
                unitTitle: node.title,
              }),
            }
            : null
          return sendJson(res, 200, {
            ok: true,
            threadId: fullThreadId,
            kind: 'unit',
            unitId: node.id,
            title: node.title,
            mode: 'pending',
            sessionId: '',
            reviewSessionId: reviewSid,
            reviewState,
            status,
            model: node.model ?? null,
            llmProvider: node.llmProvider ?? null,
            reasoningEffort: node.reasoningEffort ?? null,
            messages,
            metrics: null,
            liveProgress: null,
            livePhase: '',
            diagCard,
            materials,
            notesCount: unitNotes.length,
            attachmentsCount: materials.length,
          })
        }

        const imBusy = sid !== '' && isImSessionBusy(sid)
        const pending = sid !== '' ? getImPendingMessages(sid) : []
        const { extracted, snapshot, useSnapshot, mergedBase } = resolveImSessionMessagesCached({
          deps,
          scopeProject: project,
          isHome: false,
          threadId: fullThreadId,
          kind: 'unit',
          sessionId: sid,
          busy: imBusy || status === 'doing' || status === 'review',
          hasActiveError: sid !== '' && getImSessionError(sid) !== '',
          hasPending: pending.length > 0,
          extractOpts: {
            projectDir: project,
            expectedProvider: node.llmProvider ?? undefined,
            expectedModel: node.model ?? undefined,
            expectedReasoningEffort: node.reasoningEffort ?? undefined,
            checkConfigMismatch: status === 'doing' || status === 'blocked',
          },
          readSnapshot: () => readThreadHistorySnapshot(deps, project, false, fullThreadId),
          readSeedEvents: () => readThreadSeedEvents(deps, project, false, fullThreadId, sid || undefined),
        })
        const messages = enrichMessageAttachments(
          mergePendingMessages(mergedBase, pending, {
            onDropStale: sid !== ''
              ? (stale) => { pruneImPendingMessages(sid, stale) }
              : undefined,
          }),
          { project, threadId: fullThreadId, stateDir: deps.stateDir, dataRoot: assetRootOf(deps) },
        )
        const effectiveStatus = imBusy ? 'doing' : status
        const metrics = useSnapshot
          ? mergeMetricsWithSnapshot(extracted.metrics, lp, snapshot?.metrics)
          : mergeMetrics(extracted.metrics, lp)
        // Prompt 250：已完成/在审查节点离线回放历史日志时，将高危熔断告警降级为历史提示，避免矛盾红标
        const downgradedDetectedAlert = memAlert == null
          && (effectiveStatus === 'done' || effectiveStatus === 'review')
          && extracted.detectedAlert?.shouldAbort === true
          ? { ...extracted.detectedAlert, shouldAbort: false, severity: 'warning' as const }
          : extracted.detectedAlert
        const staleDoing = !isInf && node.status === 'doing' && isStaleDoingUnit(project, node)
        const isUnitActive = effectiveStatus === 'doing' || effectiveStatus === 'review'
        const activeUnitSid = effectiveStatus === 'review' && reviewSid !== '' ? reviewSid : sid
        const liveEvs = isUnitActive && activeUnitSid !== '' ? readEventsForSession(deps, activeUnitSid) : []
        const liveStream = isUnitActive && activeUnitSid !== ''
          ? resolveLiveStreamForSession(liveEvs, activeUnitSid, { projectDir: project })
          : null
        const phaseText = isUnitActive
          ? resolveLivePhaseText(lp, liveStream?.livePhaseText, extracted.lastPhase)
          : ''
        const livePhase = isUnitActive && (lp != null || phaseText !== '')
          ? formatLivePhase(
            Math.max(lp?.step ?? 0, metrics.steps, lp?.toolCalls ?? 0),
            phaseText || (effectiveStatus === 'review' ? '正在启动审稿' : '正在准备执行'),
          )
          : ''
        const responseMessages = isUnitActive
          ? withStreamingPreviewMessage(messages, liveStream, metrics.model ?? node.model)
          : messages
        const lastError = resolveImLastErrorForResponse(sid, effectiveStatus === 'doing', responseMessages)
        const rawAlert = memAlert ?? downgradedDetectedAlert
        const diagObj = rawAlert != null ? toDiagAlert(rawAlert) : null
        const staleDoingFallbackDiag = staleDoing && rawAlert == null && lastError === ''
          ? toDiagAlert({
            category: 'model_network',
            label: '[模型/网络]' as const,
            severity: 'warning' as const,
            shouldAbort: false,
            code: 'STALE_DOING_INTERRUPTED',
            summary: STALE_DOING_RECOVERY_HINT,
            detail: '该节点上次生成记录已失效且当前无活跃生成进程，可点击「重跑」或工具栏「开工」恢复。',
            at: typeof node.lease?.at === 'string' && node.lease.at !== '' ? node.lease.at : new Date().toISOString(),
          })
          : null
        const effectiveDiag = diagObj ?? staleDoingFallbackDiag
        const diagCard = effectiveDiag != null
          ? {
            ...(rawAlert ?? {
              category: effectiveDiag.category,
              label: effectiveDiag.label,
              code: effectiveDiag.code,
              summary: effectiveDiag.summary,
              detail: effectiveDiag.detail,
              at: effectiveDiag.at,
              shouldAbort: false,
            }),
            severity: effectiveDiag.severity,
            ...formatDesensitizedDiagSummary(effectiveDiag, {
              projectDir: project,
              unitId: node.id,
              unitTitle: node.title,
            }),
          }
          : null

        return sendJson(res, 200, {
          ok: true,
          threadId: fullThreadId,
          kind: 'unit',
          unitId: node.id,
          title: node.title,
          mode: status === 'doing' ? 'doing' : 'chat',
          sessionId: sid,
          reviewSessionId: reviewSid,
          reviewState,
          status: effectiveStatus,
          model: node.model ?? null,
          llmProvider: node.llmProvider ?? null,
          reasoningEffort: node.reasoningEffort ?? null,
          messages: responseMessages,
          metrics: (metrics.steps > 0 || metrics.totalTokens > 0) ? metrics : null,
          liveProgress: isUnitActive ? lp : null,
          livePhase,
          diagCard,
          ...(lastError !== '' ? { lastError } : {}),
          materials,
          notesCount: unitNotes.length,
          attachmentsCount: materials.length,
        })
      },
    },

    /* 3. POST /im/thread/create */
    {
      match: (method, sub) => method === 'POST' && sub === '/im/thread/create',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const project = imScopeFromBody(body)
        if (project === '') return sendErr(res, 400, '需要 project 参数（项目根绝对路径或 __home__）')
        const isHome = project === HOME_IM_SCOPE
        const threadsFile = isHome ? homeScopeMeta(deps).threadsFile : undefined
        const lockKey = threadsFile ?? project
        const title = typeof body.title === 'string' ? body.title : ''
        const model = parseModelField(body.model)
        const llmProvider = parseModelField(body.llmProvider)
        const reasoningEffort = parseReasoningEffort(body.reasoningEffort)
        const thread = await withLock(lockKey, () => createIdeaThread(project, {
          title,
          model,
          llmProvider,
          reasoningEffort,
        }, threadsFile))
        if (isHome) {
          try { mirrorHomeThreadsToShared(deps.stateDir, assetRootOf(deps)) } catch { /* ignore */ }
          try { deps.cloudDaemon?.notifyLocalAssetsWrite() } catch { /* ignore */ }
        } else {
          try { deps.cloudDaemon?.notifyLocalProjectWrite(project) } catch { /* ignore */ }
        }
        emitImEvent(project, { type: 'thread_updated', threadId: thread.id })
        return sendJson(res, 200, { ok: true, thread })
      },
    },

    /* 4. POST /im/thread/rename */
    {
      match: (method, sub) => method === 'POST' && sub === '/im/thread/rename',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const project = imScopeFromBody(body)
        const threadId = String(body.threadId ?? body.id ?? '').trim()
        const title = typeof body.title === 'string' ? body.title.trim() : ''
        if (project === '' || threadId === '' || title === '') {
          return sendErr(res, 400, '需要 project、threadId 与非空 title')
        }
        const scopeErr = checkStrictScopeMismatch(project, threadId)
        if (scopeErr != null) return sendErr(res, 400, scopeErr)
        if (!isIdeaOrHomeThreadId(threadId)) {
          return sendErr(res, 400, '节点会话标题随目录节点同步，不可在此重命名')
        }
        const { scopeProject, isHome, homeMeta } = resolveScopeWithMeta(project)
        const threadsFile = homeMeta?.threadsFile
        const lockKey = threadsFile ?? scopeProject
        const thread = await withLock(lockKey, () => renameIdeaThread(scopeProject, threadId, title, threadsFile))
        if (thread == null) return sendErr(res, 404, '日常会话不存在：' + threadId)
        if (isHome) {
          try { mirrorHomeThreadsToShared(deps.stateDir, assetRootOf(deps)) } catch { /* ignore */ }
          try { deps.cloudDaemon?.notifyLocalAssetsWrite() } catch { /* ignore */ }
        } else {
          try { deps.cloudDaemon?.notifyLocalProjectWrite(scopeProject) } catch { /* ignore */ }
        }
        emitImEvent(scopeProject, { type: 'thread_updated', threadId: thread.id })
        return sendJson(res, 200, { ok: true, thread })
      },
    },

    /* 5. POST /im/thread/delete */
    {
      match: (method, sub) => method === 'POST' && sub === '/im/thread/delete',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const project = imScopeFromBody(body)
        const threadId = String(body.threadId ?? body.id ?? '').trim()
        if (project === '' || threadId === '') {
          return sendErr(res, 400, '需要 project 与 threadId')
        }
        const scopeErr = checkStrictScopeMismatch(project, threadId)
        if (scopeErr != null) return sendErr(res, 400, scopeErr)
        if (!isIdeaOrHomeThreadId(threadId)) {
          return sendErr(res, 403, '节点会话不可删除')
        }
        const { scopeProject, isHome, homeMeta } = resolveScopeWithMeta(project)
        const threadsFile = homeMeta?.threadsFile
        const lockKey = threadsFile ?? scopeProject
        const delOutcome = await withLock(lockKey, () => {
          const existing = readIdeaThreads(scopeProject, threadsFile).find((t) => t.id === threadId)
          const deletedSessionId = String(existing?.sessionId ?? '').trim()
          let archivedBilling = 0
          if (existing != null) {
            try {
              archivedBilling = archiveImThreadBilling({
                stateDir: deps.stateDir,
                dataRoot: assetRootOf(deps),
                thread: existing,
                project: isHome ? HOME_BILLING_PROJECT : scopeProject,
                projectName: isHome ? HOME_BILLING_PROJECT_NAME : baseName(scopeProject),
                isHome,
                dshHome: deps.dshHome,
                readSessionEvents: deps.readSessionEvents,
              }).archived
            } catch { /* 账单归档异常不阻断对话删除 */ }
          }
          const r = deleteIdeaThread(scopeProject, threadId, threadsFile)
          return { r, deletedSessionId, archivedBilling }
        })
        if (!delOutcome.r.ok) {
          return sendErr(res, delOutcome.r.code === 'FORBIDDEN' ? 403 : 404, delOutcome.r.error)
        }
        clearPendingConfirmsForThread(scopeProject, threadId)
        clearImThreadTurnState(scopeProject, threadId, delOutcome.deletedSessionId || undefined)
        if (isHome) {
          try {
            mirrorHomeThreadsToShared(deps.stateDir, assetRootOf(deps), threadId)
            deleteImHistorySnapshot(sharedHomeImHistoryDir(assetRootOf(deps)), threadId)
            deleteImHistorySnapshot(fallbackHomeImHistoryDir(deps.stateDir), threadId)
            deleteImSessionSeed(sharedHomeImSeedsDir(assetRootOf(deps)), threadId)
            deleteImSessionSeed(fallbackHomeImSeedsDir(deps.stateDir), threadId)
          } catch { /* ignore */ }
          try { deps.cloudDaemon?.notifyLocalAssetsWrite() } catch { /* ignore */ }
        } else {
          try { deleteImHistorySnapshot(projectImHistoryDir(scopeProject), threadId) } catch { /* ignore */ }
          try { deleteImSessionSeed(projectImSeedsDir(scopeProject), threadId) } catch { /* ignore */ }
          try { deps.cloudDaemon?.notifyLocalProjectWrite(scopeProject) } catch { /* ignore */ }
          if (delOutcome.archivedBilling > 0) {
            try { deps.cloudDaemon?.notifyLocalAssetsWrite() } catch { /* ignore */ }
          }
        }
        if (delOutcome.deletedSessionId !== '') {
          try {
            await disposeImSessionHandle(delOutcome.deletedSessionId)
          } catch { /* 句柄释放异常不阻断删除响应 */ }
        }
        emitImEvent(scopeProject, { type: 'thread_updated', threadId })
        return sendJson(res, 200, { ok: true, threadId })
      },
    },

    /* 5.5. POST /im/thread/model（即时持久化会话模型/推理等级并预热内存目标） */
    createImThreadModelHandler(deps, {
      imScopeFromBody,
      checkStrictScopeMismatch,
      resolveScopeWithMeta,
      parseUnitIdFromThreadId,
    }),

    /* 6. POST /im/send */
    {
      match: (method, sub) => method === 'POST' && sub === '/im/send',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const project = imScopeFromBody(body)
        const threadId = String(body.threadId ?? body.id ?? '').trim()
        const text = typeof body.text === 'string' ? body.text : ''
        const stagedFiles = parseStagedFiles(body.stagedFiles ?? body.files)
        if (project === '' || threadId === '') {
          return sendErr(res, 400, '需要 project 与 threadId')
        }
        const scopeErr = checkStrictScopeMismatch(project, threadId)
        if (scopeErr != null) return sendErr(res, 400, scopeErr)
        if (threadId.startsWith('review:')) {
          return sendErr(res, 400, 'AI审查会话仅支持查看，请切换至写作会话沟通')
        }
        if (text.trim() === '' && stagedFiles.length === 0) {
          return sendErr(res, 400, '发送内容与附件不能同时为空')
        }

        const { scopeProject, isHome, homeMeta } = resolveScopeWithMeta(project)
        const parsedModel = parseOptionalModelPatch(body)
        const model = parsedModel.model
        const llmProvider = parsedModel.llmProvider
        const reasoningEffort = parsedModel.reasoningEffort

        // 日常会话（全局 home:* / 项目内 idea:*）
        if (isIdeaOrHomeThreadId(threadId)) {
          const idea = readIdeaThreads(scopeProject, homeMeta?.threadsFile).find((t) => t.id === threadId)
          if (idea == null) return sendErr(res, 404, '日常会话不存在：' + threadId)
          const ideaDrv = deps.driver.stateDir != null && deps.driver.stateDir !== ''
            ? deps.driver
            : { ...deps.driver, stateDir: deps.stateDir }
          const r = await sendImSessionMessage({
            project: scopeProject,
            isHome,
            threadsFile: homeMeta?.threadsFile,
            agentCwd: homeMeta?.agentCwd,
            uploadsDir: homeMeta?.uploadsDir,
            threadId: idea.id,
            kind: 'idea',
            text,
            sessionId: idea.sessionId,
            title: idea.title,
            stagedFiles,
            model: model !== undefined ? model : idea.model,
            llmProvider: llmProvider !== undefined ? llmProvider : idea.llmProvider,
            reasoningEffort: reasoningEffort !== undefined ? reasoningEffort : idea.reasoningEffort,
            readSessionEvents: (s) => readEventsForSession(deps, s),
            dataRoot: assetRootOf(deps),
            dshHome: resolveDshHomeForIm(deps),
            onAfterPersist: ({ isHome: h, project: p }) => {
              if (h) deps.cloudDaemon?.notifyLocalAssetsWrite()
              else deps.cloudDaemon?.notifyLocalProjectWrite(p)
            },
          }, ideaDrv)
          if (!r.ok) return sendErr(res, 503, r.error ?? '发起日常会话对话失败')
          if (!isHome && stagedFiles.length > 0) {
            try { await recordSentStagedAttachments(scopeProject, stagedFiles) } catch { /* ignore */ }
          }
          return sendJson(res, 200, { ok: true, mode: 'chat', threadId: idea.id, sessionId: r.sessionId })
        }

        if (isHome) {
          return sendErr(res, 400, '工作台助手仅支持日常会话（home:* / idea:*）')
        }

        // 节点会话
        let loaded
        try { loaded = load(project) } catch (e) {
          const code = (e as { code?: string }).code
          return sendErr(res, code === 'BOARD_NOT_FOUND' ? 404 : 500, e instanceof Error ? e.message : String(e))
        }
        const node = parseUnitIdFromThreadId(threadId, loaded.board.nodes)
        if (node == null) return sendErr(res, 404, '节点会话不存在：' + threadId)

        const fullThreadId = 'unit:' + node.id
        const isInflight = inflight(project).some((x) => x.id === node.id)
        const isDoing = isInflight || node.status === 'doing'

        // doing 运行中节点 → steer 实时纠偏（并同步落补充记录，不支持时优雅降级）
        if (isDoing) {
          const r = await steerRunningUnit(project, node.id, text, deps.driver, { files: stagedFiles })
          if (!r.ok) return sendErr(res, 400, r.reason ?? '实时纠偏失败')
          if (stagedFiles.length > 0) {
            try { await recordSentStagedAttachments(project, stagedFiles, node.id) } catch { /* ignore */ }
          }
          invalidateStateSnapshot(project)
          emitImEvent(project, { type: 'thread_updated', threadId: fullThreadId, unitId: node.id })
          return sendJson(res, 200, {
            ok: true,
            mode: 'steer',
            threadId: fullThreadId,
            unitId: node.id,
            steered: r.steered,
            savedAsNote: r.savedAsNote,
            ...(r.reason != null ? { reason: r.reason } : {}),
            ...(r.note != null ? { note: r.note } : {}),
            ...(r.attachments != null ? { attachments: r.attachments } : {}),
          })
        }

        // pending 未生成节点 → 落节点补充说明 & 关联附件，不强行触发生成
        const sid = String(node.childId ?? '').trim()
        if (sid === '' && node.status !== 'done') {
          const saved = await saveUnitNoteEntry(project, node.id, text, stagedFiles, deps.driver, 'human:note')
          if (!saved.ok) {
            const statusCode = saved.code === 'NOT_FOUND' ? 404 : saved.code === 'BOARD_INVALID' ? 409 : 400
            return sendErr(res, statusCode, saved.error, saved.missing != null ? { missing: saved.missing } : {})
          }
          if (stagedFiles.length > 0) {
            try { await recordSentStagedAttachments(project, stagedFiles, node.id) } catch { /* ignore */ }
          }
          invalidateStateSnapshot(project)
          emitImEvent(project, { type: 'thread_updated', threadId: fullThreadId, unitId: node.id })
          return sendJson(res, 200, {
            ok: true,
            mode: 'note',
            threadId: fullThreadId,
            unitId: node.id,
            note: saved.note,
            attachments: saved.attachments,
            inputs: saved.inputs,
          })
        }

        // 已生成节点追问 → 同步持久化显式模型切换，再走 agents.get / agents.resume + followup
        const nextUnitModel = model !== undefined ? model : (node.model ?? null)
        const nextUnitProvider = llmProvider !== undefined ? llmProvider : (node.llmProvider ?? null)
        const nextUnitEffort = reasoningEffort !== undefined ? reasoningEffort : (node.reasoningEffort ?? null)
        if (parsedModel.hasAny) {
          await applyUnitNodeModelPatch(project, node.id, {
            ...(parsedModel.hasProvider ? { llmProvider } : {}),
            ...(parsedModel.hasModel ? { model } : {}),
            ...(parsedModel.hasEffort ? { reasoningEffort } : {}),
          }, deps)
        }
        const r = await sendImSessionMessage({
          project,
          threadId: fullThreadId,
          kind: 'unit',
          unitId: node.id,
          title: node.title,
          text,
          sessionId: sid,
          stagedFiles,
          model: nextUnitModel,
          llmProvider: nextUnitProvider,
          reasoningEffort: nextUnitEffort,
          readSessionEvents: (s) => readEventsForSession(deps, s),
          dataRoot: assetRootOf(deps),
          dshHome: resolveDshHomeForIm(deps),
          onAfterPersist: ({ project: p }) => {
            deps.cloudDaemon?.notifyLocalProjectWrite(p)
          },
        }, deps.driver)
        if (!r.ok) return sendErr(res, 503, r.error ?? '发起节点会话追问失败')
        if (stagedFiles.length > 0) {
          try { await recordSentStagedAttachments(project, stagedFiles, node.id) } catch { /* ignore */ }
        }
        return sendJson(res, 200, {
          ok: true,
          mode: 'chat',
          threadId: fullThreadId,
          unitId: node.id,
          sessionId: r.sessionId,
        })
      },
    },

    /* 6.5. POST /im/abort（中止日常会话 / 节点追问或运行中的写作节点） */
    {
      match: (method, sub) => method === 'POST' && sub === '/im/abort',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const project = imScopeFromBody(body)
        const threadId = String(body.threadId ?? body.id ?? '').trim()
        if (project === '' || threadId === '') {
          return sendErr(res, 400, '需要 project 与 threadId')
        }
        const scopeErr = checkStrictScopeMismatch(project, threadId)
        if (scopeErr != null) return sendErr(res, 400, scopeErr)
        const { scopeProject, isHome, homeMeta } = resolveScopeWithMeta(project)
        const drv = deps.driver.stateDir != null && deps.driver.stateDir !== ''
          ? deps.driver
          : { ...deps.driver, stateDir: deps.stateDir }

        if (isIdeaOrHomeThreadId(threadId)) {
          const idea = readIdeaThreads(scopeProject, homeMeta?.threadsFile).find((t) => t.id === threadId)
          if (idea == null) return sendErr(res, 404, '日常会话不存在：' + threadId)
          if (idea.sessionId === '') {
            return sendJson(res, 200, { ok: true, mode: 'chat', threadId: idea.id, sessionId: '', aborted: false, wasBusy: false })
          }
          const r = await abortImSession({ project: scopeProject, threadId: idea.id, sessionId: idea.sessionId }, drv)
          return sendJson(res, 200, {
            ok: true,
            mode: 'chat',
            threadId: idea.id,
            sessionId: idea.sessionId,
            aborted: r.aborted,
            wasBusy: r.wasBusy,
          })
        }

        if (isHome) {
          return sendErr(res, 400, '工作台助手仅支持日常会话（home:* / idea:*）')
        }

        let loaded
        try { loaded = load(project) } catch (e) {
          const code = (e as { code?: string }).code
          return sendErr(res, code === 'BOARD_NOT_FOUND' ? 404 : 500, e instanceof Error ? e.message : String(e))
        }
        const node = parseUnitIdFromThreadId(threadId, loaded.board.nodes)
        if (node == null) return sendErr(res, 404, '节点会话不存在：' + threadId)

        const fullThreadId = 'unit:' + node.id
        const isInflight = inflight(project).some((x) => x.id === node.id)
        const sid = String(node.childId ?? '').trim()

        // 正在正式生成的节点写作会话 → 复用 abortUnit
        if (isInflight || node.status === 'doing') {
          const r = await abortUnit(project, node.id, drv)
          invalidateStateSnapshot(project)
          emitImEvent(project, {
            type: 'done',
            threadId: fullThreadId,
            unitId: node.id,
            sessionId: sid,
            status: 'done',
            aborted: true,
          })
          emitImEvent(project, { type: 'thread_updated', threadId: fullThreadId, unitId: node.id })
          return sendJson(res, 200, {
            ok: true,
            mode: 'unit',
            threadId: fullThreadId,
            unitId: node.id,
            aborted: r.aborted,
            ...(r.error != null ? { error: r.error } : {}),
          })
        }

        // 仅处于 followup 追问态的节点会话 → 调用 abortImSession
        if (sid !== '' && isImSessionBusy(sid)) {
          const r = await abortImSession({ project, threadId: fullThreadId, sessionId: sid }, drv)
          return sendJson(res, 200, {
            ok: true,
            mode: 'chat',
            threadId: fullThreadId,
            unitId: node.id,
            sessionId: sid,
            aborted: r.aborted,
            wasBusy: r.wasBusy,
          })
        }

        return sendJson(res, 200, {
          ok: true,
          mode: 'chat',
          threadId: fullThreadId,
          unitId: node.id,
          sessionId: sid,
          aborted: false,
          wasBusy: false,
        })
      },
    },

    /* 7. POST /im/upload（消息中心附件暂存上传：首页助手落 <stateDir>/home-im-uploads/，项目会话落 素材库/_im/，节点落 素材库/<unitId>/，绝不修改 node.inputs） */
    {
      match: (method, sub) => method === 'POST' && sub === '/im/upload',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req, 300 * 1024 * 1024)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const project = imScopeFromBody(body)
        const rawName = typeof body.name === 'string' ? body.name : ''
        const dataUrl = typeof body.data === 'string' ? body.data : ''
        const rawUnitId = typeof body.unitId === 'string' ? body.unitId.trim() : ''
        const threadId = String(body.threadId ?? body.id ?? '').trim()
        if (project === '') return sendErr(res, 400, '需要 project 参数（项目根绝对路径或 __home__）')
        const scopeErr = checkStrictScopeMismatch(project, threadId)
        if (scopeErr != null) return sendErr(res, 400, scopeErr)
        if (dataUrl === '') return sendErr(res, 400, '需要 data（base64 或 data URL）')
        if (rawUnitId !== '' && !isSafeInstructionId(rawUnitId)) {
          return sendErr(res, 400, '节点 id 含路径分隔符或非法字符：' + rawUnitId)
        }
        const clean = baseName(rawName) || '附件.bin'
        const b64 = dataUrl.includes(',') ? dataUrl.slice(dataUrl.indexOf(',') + 1) : dataUrl
        let buf: Buffer
        try { buf = Buffer.from(b64, 'base64') } catch { return sendErr(res, 400, 'base64 解码失败') }
        if (buf.length === 0) return sendErr(res, 400, '文件是空的')
        if (buf.length > 200 * 1024 * 1024) {
          return sendErr(res, 413, '单个文件超过 200MB 上限，请压缩或拆分后再上传')
        }
        const { isHome } = resolveScopeWithMeta(project)
        if (isHome) {
          const { uploadsDir } = homeScopeMeta(deps)
          return await withLock(uploadsDir, () => {
            const saved = saveHomeUploadFile(uploadsDir, clean, buf)
            return sendJson(res, 200, {
              ok: true,
              name: saved.name,
              bytes: saved.bytes,
              sha1: saved.sha1,
              duplicate: saved.duplicate,
              staged: true,
            })
          })
        }
        const subdir = rawUnitId !== '' ? rawUnitId : '_im'
        return await withLock(project, () => {
          const placed = placeInLibrary(project, clean, buf, subdir)
          return sendJson(res, 200, {
            ok: true,
            name: placed.name,
            bytes: placed.bytes,
            sha1: placed.sha1,
            duplicate: placed.duplicate,
            staged: true,
          })
        })
      },
    },

    /* 7.1. POST /im/upload/discard（安全清理发送前取消的新上传暂存附件，严格限定暂存子目录） */
    {
      match: (method, sub) => method === 'POST' && sub === '/im/upload/discard',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const project = imScopeFromBody(body)
        const threadId = String(body.threadId ?? body.id ?? '').trim()
        const rawName = typeof body.name === 'string' ? body.name.trim() : ''
        if (project === '') return sendErr(res, 400, '需要 project 参数（项目根绝对路径或 __home__）')
        const scopeErr = checkStrictScopeMismatch(project, threadId)
        if (scopeErr != null) return sendErr(res, 400, scopeErr)
        if (rawName === '') return sendErr(res, 400, '需要附件名称 name')
        if (hasUnsafeImAttachInput(rawName)) {
          return sendErr(res, 403, '路径越界：仅支持清理当前会话暂存目录内的附件')
        }

        const { scopeProject, isHome, homeMeta } = resolveScopeWithMeta(project)
        if (isHome) {
          const segs = parseSafeAttachRelSegments(rawName)
          if (segs == null || segs.length !== 1) {
            return sendErr(res, 403, '路径越界：全局助手仅允许清理 home-im-uploads 下的暂存文件')
          }
          const root = resolvePath(homeMeta!.uploadsDir)
          if (!existsSync(root)) return sendJson(res, 200, { ok: true, removed: false })
          let realRoot: string
          try { realRoot = realpathSync(root) } catch { return sendJson(res, 200, { ok: true, removed: false }) }
          const abs = resolvePath(root, segs[0])
          if (!withinDir(abs, root) || normPathOf(abs) === normPathOf(root) || normPathOf(dirname(abs)) !== normPathOf(root)) {
            return sendErr(res, 403, '路径越界：仅允许清理 home-im-uploads 下的暂存文件')
          }
          return await withLock(root, () => {
            if (!existsSync(abs)) return sendJson(res, 200, { ok: true, removed: false })
            let st: ReturnType<typeof statSync>
            try { st = statSync(abs) } catch { return sendJson(res, 200, { ok: true, removed: false }) }
            if (!st.isFile()) return sendErr(res, 403, '仅允许删除普通暂存文件')
            let realAbs: string
            try { realAbs = realpathSync(abs) } catch { return sendJson(res, 200, { ok: true, removed: false }) }
            if (!withinDir(realAbs, realRoot) || normPathOf(realAbs) === normPathOf(realRoot)) {
              return sendErr(res, 403, '路径越界：禁止通过符号链接删除目录外的文件')
            }
            const realRel = relativePath(realRoot, realAbs).replace(/\\/g, '/')
            if (realRel.split('/').some((seg) => seg === '' || seg === '.' || seg === '..' || seg.startsWith('.'))) {
              return sendErr(res, 403, '路径越界：禁止删除隐藏目录或越界路径文件')
            }
            unlinkSync(abs)
            return sendJson(res, 200, { ok: true, removed: true })
          })
        }

        if (!existsSync(boardFile(scopeProject))) {
          return sendErr(res, 404, '这个目录里没有项目板')
        }
        const segs = parseSafeAttachRelSegments(rawName)
        if (segs == null || segs.length !== 2) {
          return sendErr(res, 403, '仅允许清理消息中心暂存子目录（_im/ 或节点子目录）内的未发送附件，禁止删除素材库根目录文件')
        }
        const [subdir, fileBase] = segs
        const unitIdHint = threadId.startsWith('unit:') ? threadId.slice('unit:'.length).trim() : ''
        if (!isAllowedImStageSubdir(scopeProject, subdir, unitIdHint)) {
          return sendErr(res, 403, '仅允许清理 _im/ 或合法节点子目录下的未发送附件：' + subdir)
        }
        const libRoot = resolvePath(libraryDir(scopeProject))
        const subRoot = resolvePath(libRoot, subdir)
        if (!existsSync(libRoot) || !existsSync(subRoot)) {
          return sendJson(res, 200, { ok: true, removed: false })
        }
        const abs = resolvePath(subRoot, fileBase)
        if (
          !withinDir(subRoot, libRoot)
          || !withinDir(abs, subRoot)
          || !withinDir(abs, libRoot)
          || normPathOf(dirname(abs)) !== normPathOf(subRoot)
        ) {
          return sendErr(res, 403, '路径越界：仅支持清理素材库暂存子目录内的文件')
        }
        return await withLock(scopeProject, () => {
          if (!existsSync(abs)) return sendJson(res, 200, { ok: true, removed: false })
          let st: ReturnType<typeof statSync>
          try { st = statSync(abs) } catch { return sendJson(res, 200, { ok: true, removed: false }) }
          if (!st.isFile()) return sendErr(res, 403, '仅允许删除普通暂存文件')
          let realLibRoot: string
          let realSubRoot: string
          let realAbs: string
          try {
            realLibRoot = realpathSync(libRoot)
            realSubRoot = realpathSync(subRoot)
            realAbs = realpathSync(abs)
          } catch {
            return sendJson(res, 200, { ok: true, removed: false })
          }
          if (
            !withinDir(realSubRoot, realLibRoot)
            || !withinDir(realAbs, realSubRoot)
            || !withinDir(realAbs, realLibRoot)
            || normPathOf(realAbs) === normPathOf(realSubRoot)
          ) {
            return sendErr(res, 403, '路径越界：禁止通过符号链接删除暂存子目录外的文件')
          }
          const realRel = relativePath(realLibRoot, realAbs).replace(/\\/g, '/')
          if (realRel.split('/').some((seg) => seg === '' || seg === '.' || seg === '..' || seg.startsWith('.'))) {
            return sendErr(res, 403, '路径越界：禁止删除隐藏目录内的文件')
          }
          unlinkSync(abs)
          return sendJson(res, 200, { ok: true, removed: true })
        })
      },
    },

    /* 7.5. POST /im/attachment/open（系统默认程序打开附件 / 系统文件管理器定位高亮附件） */
    {
      match: (method, sub) => method === 'POST' && sub === '/im/attachment/open',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const project = imScopeFromBody(body)
        const threadId = String(body.threadId ?? body.id ?? '').trim()
        const name = typeof body.name === 'string' ? body.name.trim() : ''
        const ref = typeof body.ref === 'string' ? body.ref.trim() : ''
        const rawAction = body.action == null || body.action === '' ? 'open' : String(body.action).trim()
        if (project === '') return sendErr(res, 400, '需要 project 参数（项目根绝对路径或 __home__）')
        const scopeErr = checkStrictScopeMismatch(project, threadId)
        if (scopeErr != null) return sendErr(res, 400, scopeErr)
        if (name === '' && ref === '') return sendErr(res, 400, '需要附件名称 name 或 ref')
        if (rawAction !== 'open' && rawAction !== 'locate' && rawAction !== 'share') {
          return sendErr(res, 400, '不支持的操作类型：' + rawAction)
        }
        if (hasUnsafeImAttachInput(name) || hasUnsafeImAttachInput(ref)) {
          return sendErr(res, 403, '路径越界：仅支持访问当前会话允许目录内的附件')
        }
        const resolved = resolveImAttachmentPath({
          project,
          threadId,
          name,
          ref,
          stateDir: deps.stateDir,
          dataRoot: assetRootOf(deps),
        })
        if (resolved == null) {
          return sendErr(res, 404, '未找到该附件原文件（可能已被移动或删除）')
        }
        const platform = deps.platform ?? process.platform
        if (rawAction === 'locate') {
          if (shouldUseClientBridge(body, platform)) {
            deps.log('im-attach-locate (dshm-bridge) ' + resolved.abs)
            return sendJson(res, 200, {
              ok: true,
              via: 'dshm-bridge',
              path: resolved.abs,
              action: 'locate',
              name: resolved.name,
              ref: resolved.ref,
              bytes: resolved.bytes,
            })
          }
          const opened = await openDirWithSystem(resolved.abs, resolved.root, 'select', deps, undefined, platform)
          if (!opened.ok) return sendErr(res, opened.code, opened.error)
          return sendJson(res, 200, {
            ok: true,
            path: resolved.abs,
            action: 'locate',
            name: resolved.name,
            ref: resolved.ref,
            bytes: resolved.bytes,
          })
        }
        const ext = extname(resolved.abs).toLowerCase()
        if (!SAFE_OPEN_EXTS.has(ext)) {
          return sendErr(
            res,
            400,
            '不支持用系统默认程序直接打开该类型文件（' + (ext === '' ? '无扩展名' : ext) + '），请通过「定位」或「下载」查看',
          )
        }
        const forShare = rawAction === 'share'
        if (shouldUseClientBridge(body, platform)) {
          const staged = resolveDshmBridgeFilePath(resolved.abs, { forShare, log: deps.log })
          deps.log((forShare ? 'im-attach-share' : 'im-attach-open') + ' (dshm-bridge) ' + staged.path)
          return sendJson(res, 200, {
            ok: true,
            via: 'dshm-bridge',
            path: staged.path,
            action: forShare ? 'share' : 'open',
            ...(forShare ? { published: staged.published } : {}),
            name: resolved.name,
            ref: resolved.ref,
            bytes: resolved.bytes,
          })
        }
        const launched = openFileWithSystem(resolved.abs, resolved.root, deps, 'im-attach-open', platform)
        if (!launched.ok) return sendErr(res, launched.code, launched.error)
        return sendJson(res, 200, {
          ok: true,
          path: resolved.abs,
          action: 'open',
          name: resolved.name,
          ref: resolved.ref,
          bytes: resolved.bytes,
        })
      },
    },

    /* 7.6. GET /im/attachment/file（预览图片或下载附件，带准确 MIME、nosniff、SVG sandbox 与 RFC 5987 中文文件名） */
    {
      match: (method, sub) => method === 'GET' && (sub === '/im/attachment/file' || sub === '/im/attachment'),
      run: async (_req, res, u) => {
        const project = imScopeFromUrl(u)
        const threadId = (u.searchParams.get('threadId') ?? u.searchParams.get('id') ?? '').trim()
        const name = (u.searchParams.get('name') ?? '').trim()
        const ref = (u.searchParams.get('ref') ?? '').trim()
        const download = u.searchParams.get('download') === '1'
        if (project === '') return sendErr(res, 400, '需要 project 查询参数（项目根绝对路径或 __home__）')
        const scopeErr = checkStrictScopeMismatch(project, threadId)
        if (scopeErr != null) return sendErr(res, 400, scopeErr)
        if (name === '' && ref === '') return sendErr(res, 400, '需要附件名称 name 或 ref')
        if (hasUnsafeImAttachInput(name) || hasUnsafeImAttachInput(ref)) {
          return sendErr(res, 403, '路径越界：仅支持访问当前会话允许目录内的附件')
        }
        const resolved = resolveImAttachmentPath({
          project,
          threadId,
          name,
          ref,
          stateDir: deps.stateDir,
          dataRoot: assetRootOf(deps),
        })
        if (resolved == null) {
          return sendErr(res, 404, '未找到该附件原文件（可能已被移动或删除）')
        }
        let buf: Buffer
        try {
          buf = readFileSync(resolved.abs)
        } catch {
          return sendErr(res, 404, '未找到该附件原文件（可能已被移动或删除）')
        }
        const ext = extname(resolved.abs).toLowerCase()
        const mime = IM_ATTACH_MIME[ext] ?? 'application/octet-stream'
        const headers: Record<string, string> = {
          'Content-Type': mime,
          'Content-Length': String(buf.length),
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        }
        if (ext === '.svg' && !download) {
          headers['Content-Security-Policy'] = "default-src 'none'; sandbox"
        }
        if (download || !IM_INLINE_IMAGE_EXTS.has(ext)) {
          let fileName = resolved.name
          if (resolved.ref.startsWith('_kb/') && !/\.[a-z][a-z0-9]{0,7}$/i.test(fileName)) {
            fileName += '.md'
          }
          const asciiFallback = fileName.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_') || ('download' + ext)
          headers['Content-Disposition'] = `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(fileName)}`
        }
        res.writeHead(200, headers)
        res.end(buf)
        return
      },
    },

    /* 7.75. GET /im/pending-approvals（全工作台待审批会话汇总，按最早待审批时间升序，自动剔除并清理已不存在的孤儿会话） */
    {
      match: (method, sub) => method === 'GET' && sub === '/im/pending-approvals',
      run: async (_req, res) => {
        const rawItems = listPendingApprovals()
        const homeThreadsFile = homeScopeMeta(deps).threadsFile
        let homeThreadIds: Set<string> | null = null
        const projectIdeaIdsCache = new Map<string, Set<string>>()
        const projectUnitIdsCache = new Map<string, Set<string> | null>()

        const isThreadAlive = (project: string, threadId: string): boolean => {
          const tid = String(threadId ?? '').trim()
          if (tid === '') return false
          if (project === HOME_IM_SCOPE) {
            if (homeThreadIds == null) {
              homeThreadIds = new Set(readIdeaThreads(HOME_IM_SCOPE, homeThreadsFile).map((t) => t.id))
            }
            return homeThreadIds.has(tid)
          }
          if (!existsSync(project)) return false
          if (tid.startsWith('idea:')) {
            let set = projectIdeaIdsCache.get(project)
            if (set == null) {
              set = new Set(readIdeaThreads(project).map((t) => t.id))
              projectIdeaIdsCache.set(project, set)
            }
            return set.has(tid)
          }
          if (tid.startsWith('unit:') || tid.startsWith('review:')) {
            const unitId = tid.startsWith('unit:') ? tid.slice('unit:'.length) : tid.slice('review:'.length)
            if (unitId === '') return false
            let unitSet = projectUnitIdsCache.get(project)
            if (unitSet === undefined) {
              try {
                const board = load(project).board
                unitSet = new Set(
                  board.nodes
                    .filter((n) => n.type === 'task' && n.status !== 'canceled')
                    .map((n) => n.id),
                )
              } catch {
                unitSet = null
              }
              projectUnitIdsCache.set(project, unitSet)
            }
            return unitSet != null && unitSet.has(unitId)
          }
          return false
        }

        const items: typeof rawItems = []
        for (const it of rawItems) {
          if (!isThreadAlive(it.project, it.threadId)) {
            clearPendingConfirmsForThread(it.project, it.threadId)
            continue
          }
          items.push(it)
        }
        let totalActions = 0
        for (const it of items) totalActions += it.count
        const liveRun = globalLiveRunSummary()
        res.writeHead(200, {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store',
        })
        res.end(JSON.stringify({
          ok: true,
          totalActions,
          totalThreads: items.length,
          items,
          runningProjects: liveRun.runningProjects,
          runningUnits: liveRun.runningUnits,
          runningProjectKeys: liveRun.runningProjectKeys,
        }))
      },
    },

    /* 7.8. POST /im/confirm-action（前端按钮直调执行或取消待确认写操作，零二次 LLM 耗时） */
    {
      match: (method, sub) => method === 'POST' && sub === '/im/confirm-action',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const token = String(body.token ?? body.confirmToken ?? '').trim()
        if (token === '') return sendErr(res, 400, '需要 token')
        const decision = String(body.decision ?? 'confirm').trim().toLowerCase()
        const rawProject = String(body.project ?? '').trim()
        const threadId = String(body.threadId ?? '').trim()

        const persistConfirmDecisionToHistory = (
          patch: { status: 'confirmed' | 'cancelled' | 'superseded'; message?: string; followUiAction?: ChatUiAction },
        ): void => {
          if (rawProject === '') return
          const { scopeProject, isHome } = resolveEffectiveScope(rawProject)
          const dirs = isHome
            ? [sharedHomeImHistoryDir(assetRootOf(deps)), fallbackHomeImHistoryDir(deps.stateDir)]
            : [projectImHistoryDir(scopeProject)]
          let patchedAny = false
          for (const dir of dirs) {
            if (!dir) continue
            try {
              if (patchConfirmActionInHistory(dir, token, patch, threadId || undefined)) {
                patchedAny = true
              }
            } catch { /* 回写快照失败不阻断审批响应 */ }
          }
          if (patchedAny) {
            try {
              if (isHome) deps.cloudDaemon?.notifyLocalAssetsWrite?.()
              else deps.cloudDaemon?.notifyLocalProjectWrite?.(scopeProject)
            } catch { /* ignore */ }
          }
        }

        if (decision === 'cancel') {
          const canceled = cancelPendingConfirmAction(token)
          if (canceled.status === 'cancelled' || canceled.status === 'superseded') {
            persistConfirmDecisionToHistory({ status: canceled.status, message: canceled.message })
          }
          if (rawProject !== '') {
            const { scopeProject } = resolveEffectiveScope(rawProject)
            emitImEvent(scopeProject, {
              type: 'thread_updated',
              ...(threadId !== '' ? { threadId } : {}),
            })
          }
          return sendJson(res, 200, canceled)
        }

        const result = await executePendingConfirmAction(token)
        if (result.status === 'confirmed') {
          persistConfirmDecisionToHistory({
            status: 'confirmed',
            message: result.message,
            ...(result.uiAction != null ? { followUiAction: result.uiAction } : {}),
          })
        } else if (result.status === 'superseded') {
          persistConfirmDecisionToHistory({
            status: 'superseded',
            message: result.message,
          })
        }
        if (result.ok && rawProject !== '') {
          const { scopeProject, isHome } = resolveEffectiveScope(rawProject)
          if (!isHome) invalidateStateSnapshot(scopeProject)
          emitImEvent(scopeProject, {
            type: 'thread_updated',
            ...(threadId !== '' ? { threadId } : {}),
            boardChanged: true,
          })
        } else if (result.status === 'superseded' && rawProject !== '') {
          const { scopeProject } = resolveEffectiveScope(rawProject)
          emitImEvent(scopeProject, {
            type: 'thread_updated',
            ...(threadId !== '' ? { threadId } : {}),
          })
        }
        return sendJson(res, 200, result)
      },
    },

    /* 8. POST /im/alert/clear（清理哨兵/会话异常提示，支持 unit:* / review:* / idea:* / home:*） */
    {
      match: (method, sub) => method === 'POST' && sub === '/im/alert/clear',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const rawScope = imScopeFromBody(body) || targetOf(body)
        if (body.clearAll === true) {
          if (rawScope === '') return sendErr(res, 400, '需要 project')
          if (rawScope === HOME_IM_SCOPE) {
            const { scopeProject, homeMeta } = resolveScopeWithMeta(HOME_IM_SCOPE)
            const homeThreads = readIdeaThreads(HOME_IM_SCOPE, homeMeta?.threadsFile)
            let cleared = 0
            for (const idea of homeThreads) {
              const sid = String(idea.sessionId ?? '').trim()
              if (sid !== '' && clearSessionAlert(sid, { onlyNonAbort: true })) cleared += 1
            }
            emitImEvent(scopeProject, { type: 'thread_updated', threadId: '' })
            return sendJson(res, 200, { ok: true, cleared })
          }
          let cleared = clearProjectNonAbortAlerts(rawScope)
          const seenSids = new Set<string>()
          const tryClearSid = (sidRaw: string | null | undefined): void => {
            const sid = String(sidRaw ?? '').trim()
            if (sid === '' || seenSids.has(sid)) return
            seenSids.add(sid)
            if (clearSessionAlert(sid, { onlyNonAbort: true })) cleared += 1
          }
          try {
            const ideas = readIdeaThreads(rawScope)
            for (const idea of ideas) tryClearSid(idea.sessionId)
          } catch { /* 忽略日常会话读取异常 */ }
          try {
            const { board } = load(rawScope)
            for (const node of board.nodes) {
              if (node.childId) tryClearSid(node.childId)
              if (node.review?.childId) tryClearSid(node.review.childId)
            }
          } catch { /* 忽略板子读取异常 */ }
          if (cleared > 0) bumpLiveStamp(rawScope)
          invalidateStateSnapshot(rawScope)
          emitImEvent(rawScope, { type: 'thread_updated', threadId: '' })
          return sendJson(res, 200, { ok: true, cleared })
        }
        const rawThreadId = String(body.threadId ?? '').trim()
        const rawUnitId = String(body.unitId ?? body.id ?? '').trim()
        const explicitSid = String(body.sessionId ?? '').trim()
        if (rawScope === '' || (rawThreadId === '' && rawUnitId === '')) {
          return sendErr(res, 400, '需要 project 与 unitId 或 threadId')
        }
        const threadId = rawThreadId || (rawUnitId.includes(':') ? rawUnitId : '')
        if (threadId !== '' && isIdeaOrHomeThreadId(threadId)) {
          const scopeErr = checkStrictScopeMismatch(rawScope, threadId)
          if (scopeErr != null) return sendErr(res, 400, scopeErr)
          const { scopeProject, homeMeta } = resolveScopeWithMeta(rawScope)
          const idea = readIdeaThreads(scopeProject, homeMeta?.threadsFile).find((t) => t.id === threadId)
          const sids = new Set<string>()
          if (idea?.sessionId && idea.sessionId.trim() !== '') sids.add(idea.sessionId.trim())
          if (explicitSid !== '') sids.add(explicitSid)
          for (const s of sids) clearSessionAlert(s)
          emitImEvent(scopeProject, { type: 'thread_updated', threadId })
          return sendJson(res, 200, { ok: true, threadId })
        }
        if (rawScope === HOME_IM_SCOPE) return sendErr(res, 400, '首页全局助手仅支持清理 home:* / idea:* 会话提示')
        const rawTarget = rawUnitId !== '' ? rawUnitId : rawThreadId
        const unitId = rawTarget.startsWith('unit:')
          ? rawTarget.slice('unit:'.length)
          : (rawTarget.startsWith('review:') ? rawTarget.slice('review:'.length) : rawTarget)
        if (unitId === '') return sendErr(res, 400, '需要 project 与 unitId')
        clearUnitAlert(rawScope, unitId)
        try {
          const node = load(rawScope).board.nodes.find((n) => n.id === unitId)
          if (node?.childId) clearSessionAlert(node.childId)
          if (node?.review?.childId) clearSessionAlert(node.review.childId)
        } catch { /* 忽略板子读取异常 */ }
        if (explicitSid !== '') clearSessionAlert(explicitSid)
        invalidateStateSnapshot(rawScope)
        return sendJson(res, 200, { ok: true, unitId, ...(threadId !== '' ? { threadId } : {}) })
      },
    },

    /* 8. GET /im/events?project=<dir|__home__>（SSE 实时推送） */
    {
      match: (method, sub) => method === 'GET' && sub === '/im/events',
      run: (req, res, u) => {
        const project = imScopeFromUrl(u)
        if (project === '') return sendErr(res, 400, '需要 project 查询参数（项目根绝对路径或 __home__）')

        res.writeHead(200, {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-cache, no-transform',
          connection: 'keep-alive',
          'x-accel-buffering': 'no',
        })
        try { res.flushHeaders?.() } catch { /* ignore */ }

        const readyFrame = `event: ready\ndata: ${JSON.stringify({ ok: true, project, at: Date.now() })}\n\n`
        if (typeof res.write !== 'function') {
          res.end(readyFrame)
          return
        }

        let closed = false
        let heartbeat: ReturnType<typeof setInterval> | null = null
        let off: (() => void) | null = null

        const cleanup = (): void => {
          if (closed) return
          closed = true
          if (heartbeat != null) {
            clearInterval(heartbeat)
            heartbeat = null
          }
          if (off != null) {
            try { off() } catch { /* ignore */ }
            off = null
          }
        }

        const safeWrite = (chunk: string): void => {
          if (closed) return
          try {
            res.write!(chunk)
          } catch {
            cleanup()
          }
        }

        safeWrite(readyFrame)
        const onPush = (ev: ImPushEvent): void => {
          safeWrite(`event: ${ev.type}\ndata: ${JSON.stringify(ev)}\n\n`)
        }
        // Prompt 248：SSE 严格域隔离，首页只推 __home__，项目只推本项目
        off = subscribeImEvents(project, onPush)

        heartbeat = setInterval(() => {
          safeWrite(': ping\n\n')
        }, 20000)
        if (typeof (heartbeat as { unref?: () => void }).unref === 'function') {
          (heartbeat as { unref: () => void }).unref()
        }

        req.on?.('close', cleanup)
        req.on?.('aborted', cleanup)
        res.on?.('close', cleanup)
      },
    },
  ]
}
