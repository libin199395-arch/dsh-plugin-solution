/**
 * 驱动：一轮派工 = 取就绪 → 占位 → 起子代理 → 判磁盘 → 回写。
 *
 * 三条硬约束（来自 dsh-loop-board 的实测，别再踩）：
 *  1. `agents.create` 必须给 `agentOptions`，否则子代理首次请求报 "prompt variable {{model}} has no value"；
 *  2. 必须给 `agentPreset`，否则继承父代理的空组装，子代理只剩 2 个工具；
 *  3. 证据只看最终态（文件），不看子代理自述。
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, statSync, unlinkSync } from 'node:fs'
import { writeFileSyncRetry } from './fsretry.js'
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomUUID, createHash } from 'node:crypto'
import { projectKey } from './artifact.js'
import { activeUnits, applyCardModes, isDeliverableNode, parseModelField, parseReasoningEffort, readyScriptedUnits, readyUnits, type Board, type Unit, type ReasoningEffort, type ReviewReason, type ReviewState } from './schema.js'
import { isGenerateType, resolveNodeType } from './nodetype.js'
import { effectiveRunner, resolveFrom } from './scenepath.js'
import type { Scenario } from './scenario.js'
import { runScriptedUnit, type ScriptedOutcome } from './scripted.js'
import { cardDirAbs, figureCardDirAbs, notesOfEvents, outputAbs, renderPacket } from './packet.js'
import { briefOf, openLibraryWithFallback, type LibraryView } from './briefkit.js'
import type { UnitBriefView } from './api.js'
import { notesSection, type RenderNote } from './render.js'
import { clearAbort, clearDialog, clearPause, clearUnitAbort, inflight, isAbortRequested, isPauseRequested, isUnitAbortRequested, requestAbort, requestUnitAbort, trackUnit, untrackUnit } from './control.js'
import { buildReadScope, clearImChatGuard, clearReadScope, setImChatGuard, setReadScope } from './readscope.js'
import {
  buildSharedPrefixForProject,
  clearSharedPrefixForChild,
  isSharedPrefixHookActive,
  setSharedPrefixForChild,
  unitUsesSharedPrefix,
} from './shared-prefix.js'
import { outputInsideProject, upstreamPathsOf } from './scope.js'
import { ensureXlsxSidecar, isParseableXlsxPath, XLSX_CACHE_DIR_REL } from './xlsxparse.js'
import { recalculateMarkdownTables } from './formula.js'
import { AUDIT_VERDICT_SCHEMA, buildAuditPrompt, parseAuditVerdict, type AuditCheck, type AuditVerdict } from './aicheck.js'
import { findForeignRefs, type CrossRefReport } from './crossref.js'
import { hostFree, hostLimitOf, reviewCapacity, waveCapacity, type PoolSlots } from './slots.js'
import { readSlotsConf } from './slotsconf.js'

import { upstreamRefsOf } from './retain.js'
import { DEFAULT_DISPATCH_PARAMS, type DispatchParams } from './dispatch.js'
import { isRegenReasons } from './gatelogic.js'
import { planDispatch, poolOfUnit, type DispatchPlan } from './pools.js'
import { blocksDownstream, fromUnit, toBoardPatch } from './statemachine.js'
import { acquireLease, reclaimIfExpired } from './lease.js'
import type { SpawnFn } from './spawn.js'
import { appendEvent, appendSession, load, readAllEvents, save, withLock, writeRun } from './store.js'
import { existingMaterials, finalMaterialsOf, LIB_INDEX_FILE, LIB_TRASH, libraryDir, resolveLibraryKey, resolveMaterials, shareLibraryInputs } from './materials.js'
import { attachMaterials, imageMediaTypeOf, type AttachBlock, type AttachCandidate, type AttachOutcome } from './attach.js'
import { currentBaselineRef } from './manifest.js'
import { archiveVersion } from './versions.js'
import {
  attachmentBaseName, extractChatMessagesFromEvents, formatLivePhase, inspectToolResultAnomaly,
  isReadscopeDenialText, isSameChatMessage, safeRelativeAttachRef, toolPhaseLabel,
  type ChatMessageItem, type DiagAlert, type DiagCategory, type SessionMetrics,
} from './session-diag.js'
import { costOf, isPeak, priceTierOf } from './usage.js'
import {
  buildCrossDeviceContinuationPrompt,
  mergeImHistoryMessages,
  mirrorHomeThreadsToShared,
  persistSessionHistorySnapshot,
  prependWorkbenchHandbook,
  projectImHistoryDir,
  readImHistorySnapshot,
  resolveImHistoryDir,
  stripContinuationPromptPrefix,
  writeImHistorySnapshot,
  type ImHistorySnapshot,
} from './imhistory.js'
import { ensureUnifiedWorkspace, UNIFIED_WORKSPACE_TITLE, workspaceBridge } from './workspaces.js'
import {
  HOME_ASSISTANT_THREAD_ID,
  HOME_ASSISTANT_THREAD_TITLE,
  HOME_IM_SCOPE,
  isGlobalImThreadId,
  isIdeaTitleAutoCandidate,
  readIdeaThreads,
  updateIdeaThread,
} from './imstore.js'
import {
  HOME_BILLING_PROJECT,
  HOME_BILLING_PROJECT_NAME,
  appendBillingRecord,
  normalizeTokenUsage,
} from './billing.js'

export interface DriverDeps {
  /** 从宿主 ctx 取名服务（agents / subagents） */
  resolve(name: string): unknown
  log(msg: string, data?: Record<string, unknown>): void
  agentPreset: string
  llmProvider: string
  model: string
  leaseMs: number
  maxUnitMs: number
  /** 节卡目录（章节内容卡/*.md）；空 = 包里不附卡路径 */
  cardDir: string
  /** 私有数据根（优先查找 `<dataRoot>/skills/<name>/...` 及兜底 `<dataRoot>/library/nodes`） */
  dataRoot?: string
  /** 插件状态目录（用于轻量直连账单 `ai-billing.jsonl` 落盘，缺省不落盘） */
  stateDir?: string
  /** 场景根目录列表（用于场景缺失时推导全局节点库 `<root>/../library/nodes` 兜底） */
  scenarioRoots?: string[]
  /** 数据根下的 shared/（派工外壳、doc、样式母版）；空 = 退回插件自带 shared/ */
  sharedRoot?: string
  /** 锚点会话的 cwd：必须是一个已注册工作区目录，工作区才会收这条会话；空 = 项目目录 */
  anchorCwd: string
  /** 场景解析器：给板子，返回场景（未绑定 / 解析失败返回 null → 退回内置文案） */
  resolveScenario?: (board: Board) => Scenario | null
  /** 模板片段目录（场景 units.snippetDir 优先；空 = 从卡目录逐级上找「模板片段」） */
  snippetDir?: string
  /** 起子进程（节点完工校验 脚本与合稿都用它）：走宿主 subprocess 服务 */
  spawn?: SpawnFn
  /** 对话根目录：跨对话取材检查用它判断"这个路径属于别的对话" */
  dialogsRoot?: string
  /** 两池：写池（生成）与审稿池（只读复核）的并发上限，外加宿主子代理名额 `host` */
  slots?: { write: number; review: number; host?: number }
  /** 是否开 LLM 初审（只给意见不拦；缺省关） */
  reviewEnabled?: boolean
  /** 审稿子代理用的 preset（缺省与写手同 preset） */
  reviewerPreset?: string
  /** F-04：是否允许脚本段执行非 snippet: 的任意 shell 命令；默认 false（仅受控测试可开） */
  allowScriptedShell?: boolean
  /** Prompt 190：显式覆写是否启用公共底座前置注入（缺省自动探测宿主 systemPrompt 与钩子状态） */
  sharedPrefixEnabled?: boolean
  /** 可选云同步写通知回调（避免 schedule 层值依赖 adapter 层） */
  cloudDaemon?: {
    notifyLocalProjectWrite?: (projectDir: string) => void
    notifyLocalAssetsWrite?: () => void
  }
  /** Prompt 268：读取已登记项目目录列表（用于 IM 助手轻护栏，避免 schedule 层值依赖 adapter 层） */
  listProtectedProjects?: () => string[]
}

export interface UnitResult {
  id: string
  ok: boolean
  status: string
  reasons: string[]
  bytes: number
  elapsedMs: number
}

/**
 * 子代理路由（v0.49.0 / Prompt 159）：provider / model / 思考深度均支持节点级覆盖，缺省回落插件配置。
 *
 * 锚点会话继续走插件默认模型 + low（`agentOptionsOf(deps, null)`），不受单节点配置污染。
 */
export function agentOptionsOf(
  deps: DriverDeps,
  unit: Unit | null,
): { provider: string; model: string; reasoningEffort: ReasoningEffort } {
  const provider = (unit == null ? null : parseModelField(unit.llmProvider)) ?? deps.llmProvider
  const model = (unit == null ? null : parseModelField(unit.model)) ?? deps.model
  const effort = (unit == null ? null : parseReasoningEffort(unit.reasoningEffort)) ?? 'low'
  return { provider, model, reasoningEffort: effort }
}

/**
 * 异步模型能力校验封装（Prompt 159）：派工前向宿主 `llm.resolveModelInfo` 核对目标模型的推理等级能力，
 * 自动防御不支持推理等级的模型（严格省略 `reasoningEffort` 键）或不兼容的档位（记录结构化日志并安全回落）。
 */
export async function resolveAgentOptionsOf(
  deps: DriverDeps,
  unit: Unit | null,
): Promise<{ provider: string; model: string; reasoningEffort?: ReasoningEffort }> {
  const base = agentOptionsOf(deps, unit)
  const rawEffort = unit == null ? null : parseReasoningEffort(unit.reasoningEffort)
  const llm = deps.resolve('llm') as {
    resolveModelInfo?: (provider: string, model: string) => Promise<unknown> | unknown
  } | undefined
  if (llm == null || typeof llm.resolveModelInfo !== 'function') return base

  let info: unknown
  try {
    info = await new Promise<unknown>((resolveP, rejectP) => {
      let done = false
      const t = setTimeout(() => {
        if (!done) { done = true; rejectP(new Error('resolveModelInfo timeout')) }
      }, 2000)
      Promise.resolve()
        .then(() => llm.resolveModelInfo!(base.provider, base.model))
        .then(
          (v) => { if (!done) { done = true; clearTimeout(t); resolveP(v) } },
          (e) => { if (!done) { done = true; clearTimeout(t); rejectP(e) } },
        )
    })
  } catch {
    return base
  }
  if (info == null || typeof info !== 'object') return base
  const rec = info as { reasoning?: { efforts?: unknown[]; defaultEffort?: unknown } | null }
  const reasoning = rec.reasoning
  const efforts: string[] = []
  if (reasoning != null && typeof reasoning === 'object' && Array.isArray(reasoning.efforts)) {
    for (const item of reasoning.efforts) {
      const id = typeof item === 'string'
        ? item.trim()
        : (item != null && typeof item === 'object' && typeof (item as { id?: unknown }).id === 'string'
          ? String((item as { id: string }).id).trim()
          : '')
      if (id !== '' && !efforts.includes(id)) efforts.push(id)
    }
  }
  // 目标模型不支持推理等级：严格不附带 reasoningEffort 键，避免宿主拒单
  if (reasoning == null || efforts.length === 0) {
    return { provider: base.provider, model: base.model }
  }
  const defEff = typeof reasoning.defaultEffort === 'string' ? parseReasoningEffort(reasoning.defaultEffort.trim()) : null
  const pickFallback = (): ReasoningEffort | null => {
    if (efforts.includes('low')) return 'low'
    if (defEff != null && efforts.includes(defEff)) return defEff
    return null
  }
  if (rawEffort != null) {
    if (efforts.includes(rawEffort)) {
      return { provider: base.provider, model: base.model, reasoningEffort: rawEffort }
    }
    const fb = pickFallback()
    deps.log('unit reasoningEffort unsupported by model, falling back', {
      unitId: unit?.id ?? '',
      provider: base.provider,
      model: base.model,
      requested: rawEffort,
      supported: efforts,
      fallback: fb ?? '',
    })
    return fb != null
      ? { provider: base.provider, model: base.model, reasoningEffort: fb }
      : { provider: base.provider, model: base.model }
  }
  const autoEff = pickFallback()
  return autoEff != null
    ? { provider: base.provider, model: base.model, reasoningEffort: autoEff }
    : { provider: base.provider, model: base.model }
}

export interface WaveResult {
  ok: boolean
  runId: string
  dispatched: string[]
  skipped: string[]
  results: UnitResult[]
  error?: string
  /** v0.45.17：本轮是不是被「暂停」停下的（跑完手头这一波就停，不是失败、也不是中止） */
  paused?: boolean
}

const OUT_SCHEMA = {
  type: 'object',
  properties: { taskId: { type: 'string' }, summary: { type: 'string' } },
  required: ['taskId', 'summary'],
  additionalProperties: false,
}

/** 全量连跑锁：同一个项目同时只允许一个全量开工循环（`!isTargeted`）在跑（键统一走 projectKey） */
const autoRunning = new Set<string>()
/** 活动波次计数：记录项目当前正在执行的 `runWave` 总数（含全量波次与单节并发波次） */
const activeWaves = new Map<string, number>()
/** 同步占位表：已挑中、尚未完成 `trackUnit` 的 unitId（防快速连点超发与同节双派） */
const reserving = new Map<string, Set<string>>()
/** 满槽待派队列：当前写池/宿主满载时暂存指定单元 id，槽位释放后自动续跑 */
const pendingUnitQueue = new Map<string, { ids: Set<string>; deps: DriverDeps }>()
/** 常驻锚点：子代理会话只在父会话在线时可写，所以跑完不能销毁父（键统一走 projectKey，同时记录建锚点时的 cwd 供复用校验） */
interface CachedAnchor {
  handle: { agent: unknown; dispose(): Promise<void> }
  cwd: string
}
const anchors = new Map<string, CachedAnchor>()
/** `ensureAnchor` 并发单飞（single-flight），避免并发波次同时 `agents.create` 创建重复锚点 */
const anchorPending = new Map<string, Promise<{ ok: true; anchorAgent: unknown } | { ok: false; error: string }>>()
/** F-13：在飞写手的 AbortController（键统一走 projectKey → unitId），中止/超时立即触发 ac.abort() */
const inflightControllers = new Map<string, Map<string, AbortController>>()

function registerController(project: string, unitId: string, ac: AbortController): void {
  const pk = projectKey(project)
  let m = inflightControllers.get(pk)
  if (m == null) {
    m = new Map<string, AbortController>()
    inflightControllers.set(pk, m)
  }
  m.set(unitId, ac)
}

function unregisterController(project: string, unitId: string): void {
  const pk = projectKey(project)
  const m = inflightControllers.get(pk)
  if (m == null) return
  m.delete(unitId)
  if (m.size === 0) inflightControllers.delete(pk)
}

function abortControllers(project: string, unitId?: string): void {
  const m = inflightControllers.get(projectKey(project))
  if (m == null) return
  if (unitId != null) {
    try { m.get(unitId)?.abort() } catch { /* 忽略 */ }
    return
  }
  for (const ac of m.values()) {
    try { ac.abort() } catch { /* 忽略 */ }
  }
}

/** 插件卸载时统一释放 */
export async function disposeAnchors(): Promise<void> {
  pendingUnitQueue.clear()
  anchorPending.clear()
  for (const [k, h] of imAgentHandles) {
    try { await h.dispose?.() } catch { /* 忽略 */ }
    imAgentHandles.delete(k)
  }
  imActiveSessions.clear()
  imAbortedSessions.clear()
  for (const [k, h] of anchors) {
    try { await h.handle.dispose() } catch { /* 忽略 */ }
    clearDialog(k)
    anchors.delete(k)
  }
}

/**
 * 从 `agents.create()` / `agents.resume()` 的返回值里取"真正的 Agent"。
 *
 * 宿主 0.2.x 返回 `{ agent, dispose }`；也有版本/包装直接返回 Agent 本身。
 * 取不到就返回 null —— 调用方必须当失败处理：把 undefined 当 parent 传下去，
 * 宿主会在 `startActivation` 里抛 `Cannot read properties of undefined (reading 'id')`
 * （2026-11-16 实机就是这句，见 P0 实施记录 §90）。
 */
export function agentOfHandle(handle: unknown): unknown | null {
  const hasId = (x: unknown): boolean =>
    x != null && typeof x === 'object'
    && typeof (x as { id?: unknown }).id === 'string'
    && (x as { id: string }).id !== ''
  if (handle == null || typeof handle !== 'object') return null
  const h = handle as { agent?: unknown }
  if (hasId(h.agent)) return h.agent
  if (hasId(handle)) return handle
  return null
}

/**
 * 给锚点会话起个名：`<项目名>（方案工作台）`。
 *
 * 为什么要它：锚点会话是程序建的、没有用户消息，宿主算不出标题，列表里只能显示「未命名」。
 * 锚点必须保持**普通根会话**（不能标 `origin:'subagent'`，宿主会把它当"被代管的子会话"拒绝派工，
 * 见下方 create 处的注释）；所以它仍会出现在会话列表里，靠这个名字让人认出它。
 * 宿主没挂 `sessionTitle` 服务 / 句柄里没有 `session`（测试假对象就是这种）→ 静默跳过，不影响派工。
 */
function nameAnchorSession(
  deps: DriverDeps,
  handle: unknown,
  project: string,
  board: Board,
): void {
  try {
    const titles = deps.resolve('sessionTitle') as { rename?: (session: unknown, title: string) => unknown } | undefined
    if (titles == null || typeof titles.rename !== 'function') return
    const agent = agentOfHandle(handle) as { session?: unknown } | null
    const session = agent?.session
    if (session == null) return
    const name = (board.plan?.name ?? '').trim() !== '' ? board.plan.name.trim() : basename(project)
    titles.rename(session, name + '（方案工作台）')
  } catch (e) {
    deps.log('anchor rename skipped', { error: e instanceof Error ? e.message : String(e) })
  }
}

export function isRunning(project: string): boolean {
  return (activeWaves.get(projectKey(project)) ?? 0) > 0
}

export function isAutoRunning(project: string): boolean {
  return autoRunning.has(projectKey(project))
}

/** 当前节点是否已在飞或已同步占位（供路由层防同节双派） */
export function isUnitBusy(project: string, unitId: string): boolean {
  if (inflight(project).some((x) => x.id === unitId)) return true
  return reserving.get(projectKey(project))?.has(unitId) === true
}

/** 去重并集计数：在飞写手 + 同步占位中的 unitId，防快速连点超发 */
function writingCountOf(project: string): number {
  const pk = projectKey(project)
  const set = new Set<string>(inflight(project).map((x) => x.id))
  const res = reserving.get(pk)
  if (res != null) for (const id of res) set.add(id)
  return set.size
}

/** 同步释放一个或多个已占位的 unitId */
function releaseReserved(project: string, ids: Iterable<string>): void {
  const pk = projectKey(project)
  const set = reserving.get(pk)
  if (set == null) return
  for (const id of ids) set.delete(id)
  if (set.size === 0) reserving.delete(pk)
}

/** 当前写手池与宿主名额是否仍有空槽可立刻并发派 */
export function hasWriteCapacity(project: string, deps: DriverDeps): boolean {
  const slots = slotsOf(project, deps)
  const conc = concurrencyOf(project, deps)
  return waveCapacity({ slots, writing: conc.writing, reviewing: conc.reviewing }) > 0
}

/** 将因满槽暂未并发起飞的指定单元记入项目级待派队列 */
export function enqueuePendingUnits(project: string, ids: string[], deps: DriverDeps): string[] {
  const pk = projectKey(project)
  const clean = ids.map((x) => String(x ?? '').trim()).filter((x) => x !== '')
  if (clean.length === 0) return []
  let entry = pendingUnitQueue.get(pk)
  if (entry == null) {
    entry = { ids: new Set<string>(), deps }
    pendingUnitQueue.set(pk, entry)
  } else {
    entry.deps = deps
  }
  for (const id of clean) entry.ids.add(id)
  return [...entry.ids]
}

/** 槽位释放后尝试从待派队列取出不超过当前可用槽位数的单元立即续跑 */
export function drainPendingUnits(project: string): void {
  const pk = projectKey(project)
  const entry = pendingUnitQueue.get(pk)
  if (entry == null || entry.ids.size === 0) {
    pendingUnitQueue.delete(pk)
    return
  }
  if (isAbortRequested(project) || isPauseRequested(project) || isAutoRunning(project)) return
  const deps = driverWithRunOptions(project, entry.deps)
  const slots = slotsOf(project, deps)
  const conc = concurrencyOf(project, deps)
  const cap = waveCapacity({ slots, writing: conc.writing, reviewing: conc.reviewing })
  if (cap <= 0) return
  const picked: string[] = []
  for (const id of entry.ids) {
    if (picked.length >= cap) break
    picked.push(id)
  }
  for (const id of picked) entry.ids.delete(id)
  if (entry.ids.size === 0) pendingUnitQueue.delete(pk)
  if (picked.length === 0) return
  void runWave(project, picked.length, deps, picked).catch((e: unknown) => {
    deps.log('drain pending units failed', { project, ids: picked, error: e instanceof Error ? e.message : String(e) })
  })
}

export interface AbortResult {
  ok: boolean
  aborted: number
  units: string[]
  error?: string
}

/**
 * 中止一轮（承诺档 1，REQ §7.3）：
 *  - 置"已请求中止"标记 → driver 在下一个检查点不再派新单元；
 *  - 对在飞子代理逐个 `interrupt`（协作式，目标可能跑到下一个边界，不回滚已写内容）；
 *  - 被中止的单元回 planned/rework 且不消耗 attempts（在 settle 分支里处理）。
 */
export async function abortWave(project: string, deps: DriverDeps): Promise<AbortResult> {
  const pk = projectKey(project)
  pendingUnitQueue.delete(pk)
  const list = inflight(project)
  if (list.length === 0 && !isRunning(project)) {
    requestAbort(project)
    return { ok: false, aborted: 0, units: [], error: '这个对话没有在跑的单元' }
  }
  requestAbort(project)
  abortControllers(project)
  const sub = deps.resolve('subagents') as { interrupt?: (id: string, authority: unknown) => void } | undefined
  const anchor = anchors.get(pk)?.handle ?? null
  // 中断要带"祖代 agent"；句柄里取不到 agent 时只停派新单元（别把 undefined 传给宿主）
  const anchorAgent = agentOfHandle(anchor)
  let n = 0
  for (const item of list) {
    if (sub?.interrupt == null || anchorAgent == null) {
      deps.log('abort: 缺少 interrupt 能力，只停派新单元', { runId: 'abort', project })
      break
    }
    try {
      sub.interrupt(item.childId, { kind: 'ancestor', agent: anchorAgent })
      n += 1
    } catch (e) {
      deps.log('abort: interrupt 失败', { id: item.id, error: e instanceof Error ? e.message : String(e) })
    }
  }
  deps.log('abort requested', { project, units: n })
  return { ok: true, aborted: n, units: list.map((x) => x.id) }
}

export interface UnitAbortResult { ok: boolean; aborted: boolean; error?: string }

/**
 * 中止**单个节点**（V1.0）：只置这个节点的标记 + interrupt 它自己的子代理。
 * 同一轮其它节点照常跑；结算时按 wasAborted 分支回 planned/rework（attempts 回退）。
 */
export async function abortUnit(project: string, id: string, deps: DriverDeps): Promise<UnitAbortResult> {
  const item = inflight(project).find((x) => x.id === id)
  if (item == null) return { ok: false, aborted: false, error: '这一节没在跑' }
  requestUnitAbort(project, id)
  abortControllers(project, id)
  const sub = deps.resolve('subagents') as { interrupt?: (id: string, authority: unknown) => void } | undefined
  const anchorAgent = agentOfHandle(anchors.get(projectKey(project))?.handle ?? null)
  if (sub?.interrupt == null || anchorAgent == null) {
    deps.log('abort unit: 缺少 interrupt 能力，只置标记', { id })
    return { ok: true, aborted: false, error: '缺少 interrupt 能力，已标记中止' }
  }
  try {
    sub.interrupt(item.childId, { kind: 'ancestor', agent: anchorAgent })
    deps.log('abort unit requested', { id })
    return { ok: true, aborted: true }
  } catch (e) {
    deps.log('abort unit: interrupt 失败', { id, error: e instanceof Error ? e.message : String(e) })
    return { ok: true, aborted: false, error: e instanceof Error ? e.message : String(e) }
  }
}

/** AI审核的输入上下文（R3）：审核清单 / 补充交代 / 兼容脚本结果 */
interface ReviewAudit {
  points: string[]
  selfCheck: string[]
  checks: AuditCheck[]
  skipped: boolean
  notes?: string[]
}

/**
 * 正在初审的单元（进程内：同一节不重复起审稿子代理）。
 *
 * **按项目分组（键统一走 projectKey）**：以前是一个全局 `Set<unitId>`，两个项目同时开工时
 * ① `reviewCapacity` 会把别的项目在审的数算进自己的额度（互相限流）；
 * ② 单元 id（s045 之类）跨项目重名，会把别人的节当成"已在审"直接跳过。
 * 审稿子代理和写手一样吃宿主名额，所以口径必须按项目算准。
 */
const reviewing = new Map<string, Set<string>>()
/** F-21：在飞审稿的子代理会话 id（projectKey → Set<rcid>），供 /unit/usage 并入 live */
const reviewSessions = new Map<string, Set<string>>()

function reviewSet(project: string): Set<string> {
  const pk = projectKey(project)
  let set = reviewing.get(pk)
  if (set == null) {
    set = new Set<string>()
    reviewing.set(pk, set)
  }
  return set
}

function addReviewSession(project: string, rcid: string): void {
  if (rcid === '') return
  const pk = projectKey(project)
  let set = reviewSessions.get(pk)
  if (set == null) {
    set = new Set<string>()
    reviewSessions.set(pk, set)
  }
  set.add(rcid)
}

function removeReviewSession(project: string, rcid: string): void {
  if (rcid === '') return
  const pk = projectKey(project)
  const set = reviewSessions.get(pk)
  if (set == null) return
  set.delete(rcid)
  if (set.size === 0) reviewSessions.delete(pk)
}

/** F-21：导出该项目当前正在运行中的审稿子代理 childId 列表 */
export function liveReviewChildIds(project: string): string[] {
  const set = reviewSessions.get(projectKey(project))
  return set == null ? [] : [...set]
}

/** 这个项目当前正在跑的审稿子代理数 */
function reviewLive(project: string): number {
  return reviewing.get(projectKey(project))?.size ?? 0
}

/**
 * 这个项目当前占着的宿主子代理名额：写手 + 审稿。
 *
 * 为什么必须自己数：宿主 `subagents` 服务没有暴露"还剩几个名额"的查询，
 * 满了只会让 `startActivation` 抛 `ACTIVATION_LIMIT_REACHED`。
 * 本插件派的子代理全挂在同一个锚点（同一棵子代理树）下，所以
 * `inflight(写手) + reviewing(审稿)` 就是本插件的占用数。
 */
export function concurrencyOf(project: string, deps: DriverDeps): { host: number; writing: number; reviewing: number; free: number } {
  const writing = writingCountOf(project)
  const rev = reviewLive(project)
  return {
    host: hostLimitOf(deps.slots),
    writing,
    reviewing: rev,
    free: hostFree({ slots: deps.slots, writing, reviewing: rev }),
  }
}

/**
 * 材料 → prompt 附件块（派工与初审共用）。
 *
 * 铁律（调研 §⑥-B）：**附件失败不能阻断派工**。这里再包一层 try/catch，
 * 任何意外都退回"只有文字路径"的老行为，并写一条 `attach` 事件留痕。
 */
async function attachFor(project: string, u: Unit, deps: DriverDeps): Promise<AttachOutcome> {
  try {
    const mats = existingMaterials(resolveMaterials(project, u))
    const out = await attachMaterials({
      materials: mats.map((m) => ({ abs: m.abs, name: m.name })),
      resolve: deps.resolve,
      onIssue: (x) => {
        appendEvent(project, { kind: 'attach', id: u.id, name: x.name, reason: x.reason, error: x.error === true })
        deps.log('attach degraded', { id: u.id, name: x.name, reason: x.reason })
      },
    })
    if (out.attached.length > 0) appendEvent(project, { kind: 'attach', id: u.id, attached: out.attached.map((a) => a.name) })
    return out
  } catch (e) {
    appendEvent(project, { kind: 'attach', id: u.id, error: e instanceof Error ? e.message : String(e) })
    deps.log('attach failed', { id: u.id, error: e instanceof Error ? e.message : String(e) })
    return { blocks: [], attached: [], degraded: [] }
  }
}

/** 文本块 + 附件块（顺序：先文字指令，再图/文件）；指令里不再追加「附件投送情况」 */
function promptOf(text: string, att: AttachOutcome): unknown[] {
  const out: unknown[] = [{ type: 'text', text }]
  for (const b of att.blocks) out.push(b)
  return out
}

/** T-25：evidence 只留最近 N 条 —— 以前无上限，长跑项目的板子会一直变胖 */
const EVIDENCE_KEEP = 20
function pushEvidence(node: Unit, item: Record<string, unknown>): void {
  node.evidence = [...(Array.isArray(node.evidence) ? node.evidence : []), item].slice(-EVIDENCE_KEEP)
}

/**
 * 读该节点的**全部**交代（按时间从早到晚）。
 *
 * 事件流是唯一真源：`node.note` 只是最后一条（前端输入框回填用），
 * 只注入它会让「我交代过 N 条」变成子代理只看到最后一条（v0.18.0 查出的真 bug）。
 * 读事件放在 driver（调用方）做，render.ts 保持纯函数。
 */
function unitNotes(project: string, unitId: string): RenderNote[] {
  try { return notesOfEvents(readAllEvents(project), unitId) } catch { return [] }
}

/**
 * T-25（2026-11-17）：波内共享的事件快照。
 *
 * 以前每个单元派工时都调 `unitNotes` → 每节 readAllEvents 一次（整份 jsonl 读盘 + 逐行 parse）。
 * 20 节就是 20 次全量解析，O(N²)。现在一波只读一次，按 unitId 记忆化。
 */
function notesCacheOf(project: string): (unitId: string) => RenderNote[] {
  let events: ReturnType<typeof readAllEvents> | null = null
  const memo = new Map<string, RenderNote[]>()
  return (unitId: string): RenderNote[] => {
    const hit = memo.get(unitId)
    if (hit != null) return hit
    if (events == null) {
      try { events = readAllEvents(project) } catch { events = [] }
    }
    const notes = notesOfEvents(events, unitId)
    memo.set(unitId, notes)
    return notes
  }
}

/**
 * AI审核：只读复核，**不改 status、不拦**，结论写进单元的 review 字段。
 * 不 await：写完这一批就返回，审稿与下一轮生成并行（REQ §10-P5「两池互不阻塞」）。
 *
 * R3：prompt / 回执 schema / 裁决解析都走 `aicheck.ts`；脚本结果只作为输入，
 * AI 不重跑脚本。回执坏 / AI 不可用只记 `pass:false` + error 事件，不阻塞。
 */
/**
 * F-12：确保项目有活的锚点 agent（供 runWave 与重启后的 retryReview 共用）。
 * 优先复用内存 `anchors` 里的活句柄；没有或句柄失效时，按项目绑定工作区/配置 cwd 新建锚点并注册。
 */
async function ensureAnchor(
  project: string,
  board: Board,
  deps: DriverDeps,
  runId: string,
): Promise<{ ok: true; anchorAgent: unknown } | { ok: false; error: string }> {
  const pk = projectKey(project)
  const pending = anchorPending.get(pk)
  if (pending != null) return pending
  const task = ensureAnchorInner(project, board, deps, runId)
  anchorPending.set(pk, task)
  try {
    return await task
  } finally {
    if (anchorPending.get(pk) === task) anchorPending.delete(pk)
  }
}

function isValidExistingDir(p: string): boolean {
  if (p === '' || !isAbsolute(p)) return false
  try {
    return existsSync(p) && statSync(p).isDirectory()
  } catch {
    return false
  }
}

/**
 * 判断 `parentDir` 是否与 `childDir` 为同一目录，或为其合法祖先目录。
 * 基于 `resolve` + `projectKey` 规范化比较（Windows 下盘符/路径大小写不敏感），
 * 防止如 `C:\foo` 被前缀误判为 `C:\foobar` 的祖先。
 */
export function isSameOrAncestorDir(parentDir: string, childDir: string): boolean {
  const parent = projectKey(parentDir).replace(/\\/g, '/')
  const child = projectKey(childDir).replace(/\\/g, '/')
  if (parent === '' || child === '') return false
  if (parent === child) return true
  if (parent === '/') return child.startsWith('/')
  return child.startsWith(parent + '/')
}

async function ensureAnchorInner(
  project: string,
  board: Board,
  deps: DriverDeps,
  runId: string,
): Promise<{ ok: true; anchorAgent: unknown } | { ok: false; error: string }> {
  const pk = projectKey(project)
  const agents = deps.resolve('agents') as {
    create(o: unknown): Promise<{ agent: unknown; dispose(): Promise<void> }>
    resume?(o: unknown): Promise<{ agent: unknown; dispose(): Promise<void> }>
    get?(id: string): unknown
  } | undefined
  if (agents == null) return { ok: false, error: '缺少锚点或子代理服务' }

  const cached = anchors.get(pk) ?? null
  let anchor: { agent: unknown; dispose(): Promise<void> } | null = cached?.handle ?? null
  let forceProjectCwd = false
  try {
    if (cached != null && agentOfHandle(cached.handle) != null && isSameOrAncestorDir(cached.cwd, project)) {
      deps.log('anchor reused', { sessionId: String((agentOfHandle(cached.handle) as { id?: unknown })?.id ?? ''), cwd: cached.cwd })
    } else {
      if (cached != null) {
        const cwdOutside = agentOfHandle(cached.handle) != null && !isSameOrAncestorDir(cached.cwd, project)
        try { await cached.handle.dispose() } catch { /* 忽略 */ }
        anchors.delete(pk)
        if (cwdOutside) {
          forceProjectCwd = true
          deps.log('stale cached anchor cwd disposed', { cwd: cached.cwd, project })
          appendEvent(project, { kind: 'anchor_cwd_mismatch', cwd: cached.cwd, project, note: '缓存锚点 cwd 不覆盖当前项目，重建', runId })
        } else {
          appendEvent(project, { kind: 'anchor_unusable', note: '内存里的锚点句柄没有 agent，重建', runId })
        }
        anchor = null
      }
      const anchorStateFile = join(project, '.plan-board', 'workbench.json')
      let anchorSessionId = ''
      try {
        const st = JSON.parse(readFileSync(anchorStateFile, 'utf8')) as { anchorSessionId?: string }
        if (typeof st.anchorSessionId === 'string') anchorSessionId = st.anchorSessionId
      } catch { /* 首次运行没有这个文件 */ }

      let anchorCwd = ''
      let validDefaultAnchor = ''
      if (forceProjectCwd) {
        anchorCwd = resolve(project)
      } else {
        // Prompt 186：项目位于 deps.anchorCwd（默认 projectRoot）之内时，优先收拢到统一工作区目录
        // （即便老项目残留了指向自身子目录的旧 workspace.json，也不再散落进 DSH 左侧「未分组」）。
        if (deps.anchorCwd !== '' && isAbsolute(deps.anchorCwd) && isSameOrAncestorDir(deps.anchorCwd, project)) {
          if (!existsSync(deps.anchorCwd)) {
            try { mkdirSync(deps.anchorCwd, { recursive: true }) } catch { /* 忽略 */ }
          }
          if (isValidExistingDir(deps.anchorCwd)) {
            validDefaultAnchor = resolve(deps.anchorCwd)
          }
        }

        let boundCwd = ''
        if (validDefaultAnchor === '') {
          try {
            const link = JSON.parse(readFileSync(join(project, '.plan-board', 'workspace.json'), 'utf8')) as { path?: unknown }
            if (typeof link.path === 'string' && link.path !== '') {
              if (!isValidExistingDir(link.path)) {
                deps.log('stale workspace.json path ignored', { path: link.path, project, reason: 'invalid-or-missing' })
              } else if (!isSameOrAncestorDir(link.path, project)) {
                deps.log('stale workspace.json path ignored', { path: link.path, project, reason: 'outside-project' })
              } else {
                boundCwd = resolve(link.path)
              }
            }
          } catch { /* 老项目没有绑定文件 */ }
        }

        if (validDefaultAnchor !== '') {
          anchorCwd = validDefaultAnchor
        } else if (boundCwd !== '') {
          anchorCwd = boundCwd
        } else {
          anchorCwd = resolve(project)
        }
      }
      const ANCHOR_RESUME_ENABLED = false
      if (ANCHOR_RESUME_ENABLED && anchorSessionId !== '' && typeof agents.resume === 'function') {
        try {
          anchor = await agents.resume({ resumeSessionId: anchorSessionId, agentOptions: agentOptionsOf(deps, null) })
          if (agentOfHandle(anchor) == null) {
            appendEvent(project, { kind: 'anchor_resume_unusable', sessionId: anchorSessionId, keys: Object.keys(anchor ?? {}), runId })
            deps.log('anchor resume returned no agent, recreating', { sessionId: anchorSessionId })
            try { await (anchor as { dispose?: () => Promise<void> }).dispose?.() } catch { /* 忽略 */ }
            anchor = null
          } else {
            deps.log('anchor resumed', { sessionId: anchorSessionId })
          }
        } catch (e) {
          deps.log('anchor resume failed, recreating', { error: e instanceof Error ? e.message : String(e) })
          anchor = null
        }
      }
      if (anchor == null) {
        if (validDefaultAnchor !== '' && anchorCwd === validDefaultAnchor) {
          await ensureUnifiedWorkspace(workspaceBridge(deps.resolve), anchorCwd, UNIFIED_WORKSPACE_TITLE)
        }
        anchorSessionId = 'wb-' + runId
        anchor = await agents.create({
          sessionId: anchorSessionId,
          meta: { cwd: anchorCwd, agentPreset: deps.agentPreset },
          agentOptions: agentOptionsOf(deps, null),
        })
        if (agentOfHandle(anchor) == null) {
          const keys = Object.keys((anchor ?? {}) as object).join(',')
          appendEvent(project, { kind: 'anchor_create_unusable', sessionId: anchorSessionId, keys, runId })
          return { ok: false, error: '建锚点失败：agents.create 没返回 agent（返回键：' + keys + '）' }
        }
        nameAnchorSession(deps, anchor, project, board)
        // F-17：读-合并-写 workbench.json，保留 chatSessionId 等已有字段
        try {
          let prev: Record<string, unknown> = {}
          try {
            const raw: unknown = JSON.parse(readFileSync(anchorStateFile, 'utf8'))
            if (raw != null && typeof raw === 'object' && !Array.isArray(raw)) prev = raw as Record<string, unknown>
          } catch { /* 首次或坏文件按空对象 */ }
          writeFileSyncRetry(
            anchorStateFile,
            JSON.stringify({ ...prev, anchorSessionId, cwd: anchorCwd, updatedAt: new Date().toISOString() }, null, 2),
            'utf8',
          )
        } catch { /* 忽略 */ }
        deps.log('anchor created', { sessionId: anchorSessionId, cwd: anchorCwd })
      }
      if (anchor != null) anchors.set(pk, { handle: anchor, cwd: anchorCwd })
    }
  } catch (e) {
    return { ok: false, error: '建锚点失败：' + (e instanceof Error ? e.message : String(e)) }
  }
  let anchorAgent = agentOfHandle(anchor)
  if (anchorAgent == null) return { ok: false, error: '建锚点失败：锚点句柄里取不到 agent' }
  try {
    const aid = String((anchorAgent as { id?: unknown }).id ?? '')
    if (aid !== '' && typeof agents.get === 'function') {
      const live = agents.get(aid)
      if (live != null) anchorAgent = live
    }
  } catch { /* 没有 get 就用句柄里的 agent */ }
  return { ok: true, anchorAgent }
}

/**
 * 写一条"审稿没跑成 / 审稿开始"的状态（host 满 / 无需审核 / running）。
 * F-12：走 withLock 串行写盘，防止与主流程/并发路由同时改板子丢更新；
 * startReview await 它，确保状态在派工/重试返回前落盘。
 */
async function saveReviewNow(
  project: string,
  id: string,
  patch: { state: ReviewState; reason?: ReviewReason; startedAt?: string; ms?: number; versionSha?: string },
): Promise<void> {
  const at = new Date().toISOString()
  try {
    await withLock(project, () => {
      const cur = load(project).board
      const node = cur.nodes.find((n) => n.id === id)
      if (node == null) return
      node.review = { at, by: 'reviewer', items: [], ...patch }
      save(project, cur, { actor: 'solution:reviewer' })
    })
  } catch { /* 状态写不进去不影响主流程 */ }
}

async function startReview(
  project: string,
  board: Board,
  u: Unit,
  deps: DriverDeps,
  parentAgent: unknown,
  sub: { startActivation(spec: unknown): Promise<Activation> },
  audit: ReviewAudit,
): Promise<void> {
  if (deps.reviewEnabled !== true) return
  // F-12：入口先判 live.has，避免已在审的节被并发重复触发覆盖成 skipped/host-full
  const live = reviewSet(project)
  if (live.has(u.id)) return
  // V1.0：没有自查清单就不进审核池（"无需审核"，不是"未审核"）。
  // 2026-11-25（老板）：门槛从 points 改成 selfCheck —— points 只有节点包会声明，而库
  // 目前没有 `<key>/node.json`，points 恒空会让初审永远不跑；selfCheck 有 acceptance 兜底，
  // 只有自查清单也为空（没得逐条回复）才真的跳过。
  if (audit.selfCheck.length === 0) {
    if (u.review == null) await saveReviewNow(project, u.id, { state: 'skipped', reason: 'no-points' })
    return
  }
  // 初审子代理同样要挂在锚点下；取不到 agent 就别派（否则宿主读 parent.id 直接崩）
  const reviewParent = parentAgent == null ? null : parentAgent
  if (reviewParent == null) {
    deps.log('review skipped: anchor has no agent', { id: u.id })
    return
  }
  // 审稿与写手同源：插件配置 + 项目 `.plan-board/slots.json`（首页「池子」改，下一波生效）。
  // 2026-11-25 修：以前这里只读 deps.slots，项目把 review/host 调小后审稿仍按旧值起，会超发。
  const slots = slotsOf(project, deps)
  if (reviewCapacity({ reviewing: live.size, slots }) <= 0) {
    if (u.review == null) await saveReviewNow(project, u.id, { state: 'skipped', reason: 'host-full' })
    return
  }
  // 审稿和写手共用宿主名额：没余额就别起，否则会把下一波写手挤到 ACTIVATION_LIMIT_REACHED
  const liveWriting = writingCountOf(project)
  if (hostFree({ slots, writing: liveWriting, reviewing: live.size }) <= 0) {
    deps.log('review skipped: host capacity exhausted', {
      id: u.id, host: hostLimitOf(slots), writing: liveWriting, reviewing: live.size,
    })
    if (u.review == null) await saveReviewNow(project, u.id, { state: 'skipped', reason: 'host-full' })
    return
  }
  if (u.review != null || live.has(u.id)) return
  const output = outputAbs(project, u.output)
  if (output === '' || !existsSync(output)) return
  live.add(u.id)
  // 记下审的到底是哪一版字节：落盘前比对，晚到的结果不能覆盖新版本
  let versionSha = ''
  try { versionSha = createHash('sha256').update(readFileSync(output)).digest('hex') } catch { /* 读不到就当无版本 */ }
  const startedMs = Date.now()
  const startedAt = new Date(startedMs).toISOString()
  await saveReviewNow(project, u.id, { state: 'running', startedAt, versionSha })
  const extraOutputs = [
    ...(Array.isArray(u.products) ? u.products : []),
    ...(Array.isArray(u.figures) ? u.figures : []),
  ]
    .map((p) => String(p ?? '').trim())
    .filter((p) => p !== '')
    .map((p) => outputAbs(project, p))
    .filter((p) => p !== '')
  const mats = existingMaterials(resolveMaterials(project, u)).map((m) => m.abs)
  const upstreams = upstreamPathsOf(project, u, board.nodes)
    .map((x) => x.abs)
    .filter((abs) => abs !== '' && existsSync(abs))
  const notes = (audit.notes ?? unitNotes(project, u.id).map((n) => n.text))
    .map((s) => String(s ?? '').trim())
    .filter((s) => s !== '')
  if (notes.length === 0 && typeof u.note === 'string' && u.note.trim() !== '') {
    notes.push(u.note.trim())
  }
  const packet = buildAuditPrompt({
    outputAbs: output,
    extraOutputs,
    materials: mats,
    upstreams,
    notes,
    selfCheck: audit.selfCheck,
  })
  const checks = audit.checks.map((check) => ({ id: check.id, ok: check.ok }))
  void (async () => {
    let verdict: AuditVerdict = { ok: false, pass: false, items: [], error: 'AI审核不可用' }
    let rcid = ''
    let act: Activation | null = null
    let memReviewEvents: readonly unknown[] | null = null
    const ac = new AbortController()
    try {
      // F-13：审稿只读范围（清空写范围与技能、禁写与 shell，放行上游产物供核对）在 startActivation 前预构
      const reviewScope = buildReadScope({
        project,
        unit: u,
        nodes: board.nodes,
        materials: mats,
        includeUpstreams: true,
        readOnly: true,
      })
      // 初审也带上材料（图能直接看；文件给只读副本句柄），失败同样降级留痕
      // Prompt 250：启动阶段增加 30s 超时保护，避免 attachFor / startActivation 挂死永久锁住 running
      const att = await withTimeout(attachFor(project, u, deps), 30000)
      const auditFields = {
        parent: reviewParent,
        agentPreset: deps.reviewerPreset != null && deps.reviewerPreset !== '' ? deps.reviewerPreset : deps.agentPreset,
        agentOptions: await resolveAgentOptionsOf(deps, u),
        cwd: project,
        prompt: promptOf(packet, att),
        outputSchema: AUDIT_VERDICT_SCHEMA,
      }
      act = await withTimeout(sub.startActivation({
        provider: 'spawn',
        label: 'rv-' + u.id,
        delivery: 'caller',
        signal: ac.signal,
        ...auditFields,
        // 旧宿主兼容（新宿主忽略该键），见派工段同一处注释
        request: auditFields,
      } as unknown), 30000)
      // F-13：紧接 startActivation 立刻登记只读范围；F-21：登记在飞审稿会话 id
      rcid = String((act as unknown as { childId?: unknown }).childId ?? '')
      if (rcid !== '') {
        setReadScope(rcid, reviewScope)
        addReviewSession(project, rcid)
        registerLiveChild(rcid, {
          project,
          unitId: u.id,
          threadId: 'unit:' + u.id,
          role: 'review',
          expectedModel: auditFields.agentOptions.model,
          expectedReasoningEffort: auditFields.agentOptions.reasoningEffort,
          deps,
          ac,
        })
        // 2026-11-24：审稿也是子代理会话，同样记进台账 —— 否则审稿的 token 一分都不计
        appendSession(project, u.id, rcid, 'review')
        // 审核进行中即落盘 childId，面板可实时点开查看审稿会话
        try {
          await withLock(project, () => {
            const cur = load(project).board
            const node = cur.nodes.find((n) => n.id === u.id)
            if (node == null || node.review?.state !== 'running' || node.review.startedAt !== startedAt) return
            node.review.childId = rcid
            save(project, cur, { actor: 'solution:reviewer' })
          })
        } catch { /* 写盘失败不影响继续等待审稿结果 */ }
      }
      let structured: unknown = null
      try {
        const r = await withTimeout(act.result, Math.min(deps.maxUnitMs, 180000))
        structured = (r as unknown as { structured?: unknown }).structured ?? null
      } catch {
        // F-13：审稿超时/异常立刻触发 ac.abort() 通知底层中止；仍按"回执坏"处理，不拦、不重试
        try { ac.abort() } catch { /* 忽略 */ }
      }
      if (rcid !== '') {
        try { memReviewEvents = getLiveSessionEvents(rcid, deps) } catch { memReviewEvents = null }
      }
      verdict = parseAuditVerdict(structured, audit.checks)
    } catch (e) {
      try { ac.abort() } catch { /* 忽略 */ }
      verdict = { ok: false, pass: false, items: [], error: e instanceof Error ? e.message : String(e) }
    } finally {
      // F-13：无论前面哪一步抛错，act.dispose() 都在 finally 中保证释放
      if (act != null) {
        try { await act.dispose() } catch { /* 忽略 */ }
      }
    }

    const at = new Date().toISOString()
    const ms = Date.now() - startedMs
    const failed = verdict.error !== undefined || verdict.ok !== true
    const state: ReviewState = failed ? 'error' : (verdict.pass ? 'passed' : 'rejected')
    try {
      let stale = false
      await withLock(project, () => {
        const cur = load(project).board
        const node = cur.nodes.find((n) => n.id === u.id)
        if (node == null) { stale = true; return }
        let currentDiskSha = ''
        try {
          if (existsSync(output)) currentDiskSha = createHash('sha256').update(readFileSync(output)).digest('hex')
        } catch { currentDiskSha = '' }
        // F-12：结算严检：节点仍是 done、盘上 review 仍是本次 running（同 startedAt）且磁盘字节未变；
        // 任一不符（打回/重跑/手动上传/被新审稿接管）→ 静默丢弃，绝不覆写盘上状态
        if (
          node.status !== 'done'
          || node.review?.state !== 'running'
          || node.review.startedAt !== startedAt
          || versionSha === ''
          || currentDiskSha !== versionSha
        ) {
          stale = true
          return
        }
        node.review = {
          at,
          by: 'reviewer',
          items: verdict.items,
          pass: verdict.pass,
          checks,
          state,
          startedAt,
          ms,
          versionSha,
          ...(rcid !== '' ? { childId: rcid } : {}),
        }
        save(project, cur, { actor: 'solution:reviewer' })
      })
      if (stale) {
        appendEvent(project, { kind: 'review', id: u.id, stale: true })
        deps.log('review discarded (stale)', { id: u.id })
        return
      }
      appendEvent(project, {
        kind: 'review',
        id: u.id,
        count: verdict.items.length,
        pass: verdict.pass,
        state,
        ...(rcid !== '' ? { childId: rcid } : {}),
        ...(verdict.error !== undefined ? { error: verdict.error } : {}),
      })
      if (rcid !== '') {
        try {
          persistSessionHistorySnapshot(projectImHistoryDir(project), {
            threadId: 'review:' + u.id,
            sessionId: rcid,
            projectDir: project,
            memoryEvents: memReviewEvents,
          })
          deps.cloudDaemon?.notifyLocalProjectWrite?.(project)
        } catch { /* 快照落盘失败不影响审稿主流程 */ }
      }
      deps.log('review done', { id: u.id, items: verdict.items.length, pass: verdict.pass, state })
    } catch (e) {
      appendEvent(project, { kind: 'review', id: u.id, error: e instanceof Error ? e.message : String(e) })
      deps.log('review failed', { id: u.id, error: e instanceof Error ? e.message : String(e) })
    } finally {
      live.delete(u.id)
      if (rcid !== '') {
        clearReadScope(rcid)
        removeReviewSession(project, rcid)
        unregisterLiveChild(rcid)
      }
    }
  })()
}

const STALE_REVIEW_NO_CHILD_MS = 2 * 60 * 1000
const STALE_REVIEW_MAX_MS = 3 * 60 * 1000
const STALE_REVIEW_RECOVER_THROTTLE_MS = 15 * 1000
const staleReviewRecoverAt = new Map<string, number>()

/**
 * Prompt 250：统一僵尸 AI 审查判据。
 * 仅当 `node.review?.state === 'running'` 时参与判定：
 *  - 若本机内存活跃审稿集合含该节点，或 `review.childId` 在本机内存存在最近 3 分钟内更新过的活跃 `liveProgress`，视为真实运行中（false）；
 *  - 否则，若 `startedAt` 缺失/非法，或（`review.childId` 为空且已超过 2 分钟），或已超过 3 分钟，即判定为僵尸审查（true）。
 */
export function isStaleRunningReview(
  project: string,
  node: Pick<Unit, 'id' | 'review'>,
  now: number = Date.now(),
): boolean {
  const r = node.review
  if (r == null || r.state !== 'running') return false
  if (reviewSet(project).has(node.id)) return false
  const rcid = typeof r.childId === 'string' ? r.childId.trim() : ''
  if (rcid !== '') {
    const lp = liveProgressByChild.get(rcid)
    if (lp != null && Number.isFinite(lp.updatedAt) && now - lp.updatedAt < STALE_REVIEW_MAX_MS) {
      return false
    }
  }
  const started = typeof r.startedAt === 'string' ? Date.parse(r.startedAt) : NaN
  if (!Number.isFinite(started)) return true
  if (rcid === '' && now - started >= STALE_REVIEW_NO_CHILD_MS) return true
  if (now - started >= STALE_REVIEW_MAX_MS) return true
  return false
}

/**
 * 重启/崩溃/跨端同步恢复（Prompt 250）：按 `isStaleRunningReview` 判据将盘上僵尸 `running` 写回 `error`（`stale-recovered`），
 * 并清理对应残留实时进度；单项目 15 秒内节流防抖，避免高频 `/state` 轮询重复扫盘写锁。
 */
export async function recoverStaleReviews(project: string): Promise<void> {
  const pk = projectKey(project)
  const now = Date.now()
  const last = staleReviewRecoverAt.get(pk) ?? 0
  if (now - last < STALE_REVIEW_RECOVER_THROTTLE_MS) return
  staleReviewRecoverAt.set(pk, now)
  try {
    await withLock(project, () => {
      const loaded = load(project)
      const checkNow = Date.now()
      let changed = false
      for (const n of loaded.board.nodes) {
        if (!isStaleRunningReview(project, n, checkNow)) continue
        const r = n.review!
        const rcid = typeof r.childId === 'string' ? r.childId.trim() : ''
        if (rcid !== '') {
          liveProgressByChild.delete(rcid)
          activeChildMeta.delete(rcid)
        }
        n.review = { ...r, state: 'error', reason: 'stale-recovered', at: new Date(checkNow).toISOString() }
        changed = true
      }
      if (changed) {
        save(project, loaded.board, { actor: 'solution:review-recover' })
        bumpLiveStamp(project)
      }
    })
  } catch { /* 恢复失败不影响主流程 */ }
}

/**
 * V1.0：手动重试一次审稿（只对 skipped / error / 未审 的节点）。
 * 只重跑审稿，不动产物、不改节点状态；没有自查清单时直接拒绝（避免空跑）。
 * F-12：先检子代理/锚点/开关/容量，再清盘重跑；重启后内存无锚点时通过 ensureAnchor 自动建锚点。
 */
export async function retryReview(project: string, id: string, deps: DriverDeps): Promise<{ ok: boolean; error?: string }> {
  const board = load(project).board
  const node = board.nodes.find((n) => n.id === id)
  if (node == null) return { ok: false, error: '节点不存在：' + id }
  const out = outputAbs(project, node.output)
  if (out === '' || !existsSync(out)) return { ok: false, error: '产物不存在，不能审稿' }
  const live = reviewSet(project)
  if (live.has(id)) return { ok: false, error: '正在审稿' }
  if (node.review?.state === 'running' && !isStaleRunningReview(project, node)) {
    return { ok: false, error: '正在审稿' }
  }
  // 2026-11-25：节点包链路已删除，审稿以节点配置的「自查清单」（acceptance）为准；
  // 自查清单为空 → 没得逐条回复，不启动审稿（老板口径）。
  const points: string[] = []
  const selfCheck = (node.acceptance ?? []).map(String)
  if (selfCheck.length === 0) return { ok: false, error: '本节没有自查清单（节点配置的验收条目为空），不启动审稿' }
  const sub = deps.resolve('subagents') as { startActivation(spec: unknown): Promise<Activation> } | undefined
  if (sub == null) return { ok: false, error: '缺少锚点或子代理服务' }
  if (deps.reviewEnabled !== true) return { ok: false, error: '当前未开启 AI 初审' }
  // 先检审稿池与宿主名额，避免容量满时把盘上旧 review 清掉又启动不了
  const slots = slotsOf(project, deps)
  if (reviewCapacity({ reviewing: live.size, slots }) <= 0 || hostFree({ slots, writing: writingCountOf(project), reviewing: live.size }) <= 0) {
    return { ok: false, error: '审稿名额已满，请稍后再试' }
  }
  const ens = await ensureAnchor(project, board, deps, 'rv-' + randomUUID().slice(0, 8))
  if (!ens.ok) return { ok: false, error: ens.error }
  await withLock(project, () => {
    const cur = load(project).board
    const n = cur.nodes.find((x) => x.id === id)
    if (n == null) return
    n.review = null
    save(project, cur, { actor: 'human:review-retry' })
  })
  // 清盘只改了盘上副本；startReview 的守卫看的是传入的 node 对象，不同步清掉会立刻 return（按钮空转）
  node.review = null
  await startReview(project, board, node, deps, ens.anchorAgent, sub, {
    points,
    selfCheck,
    checks: [],
    skipped: true,
    notes: unitNotes(project, node.id).map((n) => n.text),
  })
  return { ok: true }
}

/**
 * V1.0 写后审计（§4.3）：预检挡不住 pwsh/python 的写，结算前扫一遍项目里本轮新写的文件，
 * 除了「任一节点的产物 / 它们的 .work / 素材库」之外，一律算越界。
 */
export function auditWrites(project: string, board: Board, startMs: number, unit: Unit): string[] {
  // F-16：win32 下统一小写 resolve，避免盘符/目录大小写差异导致误报越界
  const norm = (p: string): string => {
    const r = resolve(p)
    return process.platform === 'win32' ? r.toLowerCase() : r
  }
  const normRel = (r: string): string => {
    const s = r.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
    return process.platform === 'win32' ? s.toLowerCase() : s
  }
  const allowed: string[] = []
  for (const n of board.nodes) {
    const rel = (n.output ?? '').trim()
    if (rel === '') continue
    const abs = norm(join(project, rel.replace(/\\/g, '/')))
    allowed.push(abs, norm(join(dirname(abs), '.work')))
    // 附属产物（图等）：与 output 一样算本节产物，不判越界
    for (const f of n.figures ?? []) {
      const fr = String(f ?? '').trim()
      if (fr !== '') allowed.push(norm(join(project, fr.replace(/\\/g, '/'))))
    }
    // 附加产物（2026-11-25）：与 output/figures 同权，写这些路径不算越界
    for (const p of n.products ?? []) {
      const pr = String(p ?? '').trim()
      if (pr !== '') allowed.push(norm(join(project, pr.replace(/\\/g, '/'))))
    }
  }
  const isAllowed = (abs: string): boolean => {
    const nAbs = norm(abs)
    return allowed.some((a) => nAbs === a || nAbs.startsWith(a + sep))
  }
  const skip = (name: string): boolean => name === '.plan-board' || name === '素材库' || name === '.git' || name === 'node_modules' || name === '90_临时' || name === '_已删除' || name === '.versions' || name === '成果'
  // F-16：插件自管目录/文件在并发请求下可能同时落盘，写后审计必须豁免
  const skipRelPrefixes = [
    '素材库',
    '_源/材料快照',
    XLSX_CACHE_DIR_REL,
    '_源/内容源/指令',
    '_源/建设内容',
    '_源/导入',
    '_源/媒体',
    '_源/封面',
    '成果',
  ].map(normRel)
  const skipRelFiles = ['_源/封面.md', '_源/封面.json'].map(normRel)
  const isSkippedRel = (rel: string): boolean => {
    const nr = normRel(rel)
    if (skipRelFiles.includes(nr)) return true
    return skipRelPrefixes.some((p) => nr === p || nr.startsWith(p + '/'))
  }
  const unitOutNorm = normRel(unit.output ?? '')
  const out: string[] = []
  let seen = 0
  const walk = (dir: string): void => {
    if (seen > 5000) return
    let names: string[] = []
    try { names = readdirSync(dir) } catch { return }
    for (const name of names) {
      if (seen > 5000) return
      if (skip(name)) continue
      const abs = join(dir, name)
      const rel = relative(project, abs).replace(/\\/g, '/')
      if (isSkippedRel(rel)) continue
      let st
      try { st = statSync(abs) } catch { continue }
      seen += 1
      if (st.isDirectory()) { walk(abs); continue }
      if (!st.isFile()) continue
      if (st.mtimeMs < startMs) continue
      if (isAllowed(abs)) continue
      if (unitOutNorm !== '' && normRel(rel) === unitOutNorm) continue
      out.push(rel)
    }
  }
  walk(project)
  return out
}

/**
 * 文本类产物扩展名：按 UTF-8 读出后检查 `trim() !== ''`；
 * 其余扩展名（如 `.png`/`.jpg`/`.webp`/`.pdf`/`.xlsx`/`.docx` 等二进制文件）只检查 `size > 0`。
 */
const TEXT_ARTIFACT_EXTS = new Set([
  '.md', '.markdown', '.txt', '.svg', '.json', '.jsonl', '.yml', '.yaml',
  '.csv', '.tsv', '.xml', '.html', '.htm', '.css', '.js', '.mjs', '.cjs',
  '.ts', '.py', '.sh', '.ps1', '.bat', '.mmd', '.dot', '.tex', '.rst',
  '.ini', '.conf', '.log',
])

function isTextArtifact(rel: string): boolean {
  const ext = extname(rel).toLowerCase()
  return ext === '' || TEXT_ARTIFACT_EXTS.has(ext)
}

/**
 * 产物判据（2026-11-22 老板定调：**只判「存在 + 非空」**；2026-11-26 对齐「配了必检、多写不拦」）。
 *
 * 判质量的事一律不在这里做 —— 方案编制例外多，代码判质量必然假阳性，维护成本还随项目数涨。
 * 所以这里只回答两个机械问题：
 *  - 主产物 `output` 及已配置的 `products`、`figures` 逐项存在；
 *  - 均非空文件（文本/svg 检查 `trim() !== ''`，二进制检查 `size > 0`）。
 * 篇幅/字节下限不参与判定（2026-11-25 老板：只看产物有没有，`minBytes` 已取消）；
 * 占位词（待填 / TODO / XXX）也不判了（2026-11-22）——
 * 内容对不对交给技能流程、人审与合稿，代码不替它们做判断。
 */
export function judge(project: string, u: Unit): { ok: boolean; reasons: string[]; bytes: number } {
  const rel = (u.output ?? '').replace(/\\/g, '/')
  const abs = join(project, rel)
  if (!existsSync(abs)) return { ok: false, reasons: ['产物不存在: ' + rel], bytes: 0 }
  const bytes = statSync(abs).size
  const reasons: string[] = []
  try {
    if (isTextArtifact(rel)) {
      const text = readFileSync(abs, 'utf8')
      if (text.trim() === '') reasons.push('产物为空')
    } else if (bytes <= 0) {
      reasons.push('产物为空')
    }
  } catch (e) {
    reasons.push('无法读取: ' + (e instanceof Error ? e.message : String(e)))
  }
  /**
   * 2026-11-25 / 2026-11-26（配了必检、多写不拦）：
   * 附加产物 `products` 与附属图产物 `figures` 同样逐项查「存在 + 非空」
   * （文本/svg 检查 trim 非空，二进制检查 size > 0），去重避免同一路径重复报错。
   */
  const seenExtra = new Set<string>([rel.trim().toLowerCase()])
  const extras = [
    ...(Array.isArray(u.products) ? u.products : []),
    ...(Array.isArray(u.figures) ? u.figures : []),
  ]
  for (const raw of extras) {
    const extraRel = String(raw ?? '').trim().replace(/\\/g, '/')
    if (extraRel === '') continue
    const key = extraRel.toLowerCase()
    if (seenExtra.has(key)) continue
    seenExtra.add(key)
    const p = join(project, extraRel)
    if (!existsSync(p)) { reasons.push('产物不存在: ' + extraRel); continue }
    try {
      const st = statSync(p)
      if (!st.isFile()) { reasons.push('产物不存在: ' + extraRel); continue }
      if (st.size <= 0) { reasons.push('产物为空: ' + extraRel); continue }
      if (isTextArtifact(extraRel) && readFileSync(p, 'utf8').trim() === '') {
        reasons.push('产物为空: ' + extraRel)
      }
    } catch { reasons.push('无法读取: ' + extraRel) }
  }
  const sha = (p: string): string => createHash('sha1').update(readFileSync(p)).digest('hex')
  // V1.0 动作判据（§5）：copy 必须与唯一一份定稿材料逐字节一致；transform 必须真的加工过。
  if (u.action === 'copy') {
    const finals = finalMaterialsOf(project, u.id)
    if (finals.length === 0) reasons.push('copy 动作需要一份定稿材料，但本节还没标记定稿')
    else if (finals.length > 1) reasons.push('copy 动作只能指定一份定稿材料（现有 ' + String(finals.length) + ' 份）')
    else {
      try {
        if (sha(abs) !== sha(finals[0])) reasons.push('产物与定稿材料不一致（copy 只做原样复制）')
      } catch { reasons.push('无法读取定稿材料') }
    }
  }
  if (u.action === 'transform' && u.outputVersion != null) {
    try {
      const now = sha(abs)
      if (now === String(u.outputVersion.sha1 ?? '')) reasons.push('产物未变化：transform 要求在现有产物上真正加工')
    } catch { /* 读不到已在上面记过 */ }
  }
  return { ok: reasons.length === 0, reasons, bytes }
}

/**
 * 单单元等待上限的**生效值**：环境值与环境/场景取 min（场景只能收紧），最少 60 秒。
 * /state 的 limits 也用它 —— 面板不能再报插件配置里的 600s（场景可能已经压到 120s）。
 */
export function unitTimeoutMsOf(maxUnitMs: number, scenario: Scenario | null): number {
  return Math.max(60_000, scenario != null ? effectiveRunner({ maxUnitMs }, scenario).maxUnitMs : maxUnitMs)
}

function dispatchParamsOf(deps: DriverDeps, unitTimeoutMs: number): DispatchParams {
  return {
    ...DEFAULT_DISPATCH_PARAMS,
    generate: Math.max(1, Math.trunc(deps.slots?.write ?? DEFAULT_DISPATCH_PARAMS.generate)),
    audit: Math.max(0, Math.trunc(deps.slots?.review ?? DEFAULT_DISPATCH_PARAMS.audit)),
    unitTimeoutMs,
    autoRetry: false, // R9：失败只提醒，不自动重试
  }
}

/** 四池计划（只读）。V1.0：生成池容量只由 slots.write 与宿主余额决定。 */
export function planForBoard(board: Board, deps: DriverDeps, now: string): DispatchPlan {
  return planDispatch({
    board,
    params: dispatchParamsOf(deps, deps.maxUnitMs),
    now,
  })
}

/** 并发 = 插件配置 + 项目 `.plan-board/slots.json`（首页「池子」可改，下一波生效）。 */
export function slotsOf(project: string, deps: DriverDeps): PoolSlots {
  const base = deps.slots ?? { write: 8, review: 2, host: 16 }
  return { ...base, ...readSlotsConf(project) }
}

/** 兼容旧调用名：并发只认 deps.slots（不再读 run.json）。 */
export function driverWithRunOptions(_project: string, deps: DriverDeps): DriverDeps {
  return { ...deps, slots: slotsOf(_project, deps) }
}

/**
 * R9：/state 的 ready 口径（字段名不变）。
 * pools = planDispatch().generate；script 一并返回，供 /unit/run 的派工探针使用。
 */
export function stateDispatchIds(board: Board, deps: DriverDeps, now: string): { generate: string[]; script: string[] } {
  const plan = planForBoard(board, deps, now)
  return { generate: plan.generate, script: plan.script }
}

/**
 * F-15：全量可派池（不按 slots.write 截断；供 want 指定单元过滤与 /unit/run、autoRun 使用）。
 */
export function allDispatchIds(board: Board, deps: DriverDeps, now: string): { generate: string[]; script: string[] } {
  const plan = planDispatch({
    board,
    params: { ...dispatchParamsOf(deps, deps.maxUnitMs), generate: Number.MAX_SAFE_INTEGER, audit: 0 },
    now,
  })
  return { generate: plan.generate, script: plan.script }
}

/**
 * F-15：判断一个 blocked 节点是否允许被指定派工解封（/unit/run 或 wave(onlyIds)）。
 * 必须同时满足：任务节点、当前为 blocked、有非空 output、属于生成池或脚本池、全部前置依赖已了结。
 */
export function canUnblockForDispatch(board: Board, node: Unit): boolean {
  if (node.type !== 'task' || node.status !== 'blocked') return false
  if (isDeliverableNode(board.nodes, node)) return false
  if ((node.output ?? '').trim() === '') return false
  const pool = poolOfUnit(node, resolveNodeType(node))
  if (pool !== 'generate' && pool !== 'script') return false
  const byId = new Map(board.nodes.map((n) => [n.id, n]))
  for (const dep of node.deps ?? []) {
    const target = byId.get(dep)
    if (target == null || blocksDownstream(fromUnit(target))) return false
  }
  return true
}

/**
 * R12：可派工总数（不按波次、也不按写池并发截断）。
 *
 * `stateDispatchIds` 的 generate 是"这一波能派几个"（受 slots.write 限制），
 * 面板要说"还有多少节能派"就得用这个：只看依赖/暂停/租约/产物路径，不看并发。
 */
export function dispatchableCount(board: Board, deps: DriverDeps, now: string): number {
  return allDispatchIds(board, deps, now).generate.length
}

/** 占位（短临界区）：脚本段与派工组共用，保证"doing + owner + 租约 + attempts"只有一套写法。 */
async function claimUnit(project: string, u: Unit, runId: string, deps: DriverDeps, unitTimeoutMs = deps.maxUnitMs): Promise<boolean> {
  let claimed = false
  await withLock(project, () => {
    const cur = load(project).board
    const node = cur.nodes.find((n) => n.id === u.id)
    if (node == null) return
    // F-16：锁内二次校验状态，防止派工前被取消/确认/人工修改后的节点被重新占位
    if (node.status !== 'planned' && node.status !== 'ready') return
    const leaseMs = Math.max(deps.leaseMs, Math.max(60_000, unitTimeoutMs) + 60_000)
    // to-write --start--> generating；租约只走 lease.acquireLease（已有有效租约拒绝）
    const got = acquireLease(node, runId + '/' + u.id, new Date().toISOString(), leaseMs)
    if (!got.ok) return
    // 认领只改运行态；confirmed/reconfirm 留到结算按"内容是否变了"决定（同字节重跑要保留确认）。
    const prevConfirmed = node.confirmed
    const prevConfirmedVersion = node.confirmedVersion
    const prevReconfirm = node.reconfirm
    Object.assign(node, toBoardPatch('generating'))
    node.confirmed = prevConfirmed
    node.confirmedVersion = prevConfirmedVersion
    node.reconfirm = prevReconfirm
    node.attempts = (node.attempts ?? 0) + 1
    claimed = true
    save(project, cur, { actor: 'solution:driver' })
  })
  return claimed
}

/**
 * 结算成功时把「吃的是哪一版清单」抄到节点上（v0.13.0，方案 §5.5）。
 * 两处 settle（脚本段 / 主流程）共用这一个出口；项目还没有基线就不写 ——
 * 保持「未登记基线」语义，/state 不会把历史节点误判成 stale。
 */
export function copyBaseline(project: string, node: Unit): void {
  const fp = currentBaselineRef(project)
  if (fp != null) node.baseline = fp
}

/**
 * 脚本段结算（REQ §11 / 契约 §7）：
 *  - 写完且过 judge → done + `confirmed=true`（脚本是确定性的，不需要人再签一次）+ `reconfirm='none'`；
 *  - 任何一步不达标 → **B2：还有重试额度就回 planned + phase='rework'（保留 lastReject 理由），
 *    attempts 用尽才 blocked** —— 旧实现"一次失败永久 blocked"，模板里 6 个片段节失败一次就再也跑不了；
 *  - evidence 记片段 id / 字节数 / 变量取值哈希，事后能回答"这一节是谁按哪份片段生成的"。
 * 判据只看内容（存在 / 非空），**不看字节数、不判占位词**（2026-11-16 / 2026-11-22 定调）。
 *
 * 导出给测试：`test/freeze.mjs` 用它验"结算成功要抄基线指纹"（不起子代理也能测这一段）。
 */
/** 结算归档前对含公式注释的 Markdown 产物自动执行全表公式重算，根治 AI 算术误差 */
function recalcArtifactFormulasIfNeeded(
  project: string,
  outputRel: string | undefined,
  deps: DriverDeps,
  unitId: string,
): number | null {
  if (outputRel == null || !outputRel.toLowerCase().endsWith('.md')) return null
  const abs = outputAbs(project, outputRel)
  if (abs === '' || !existsSync(abs)) return null
  try {
    const raw = readFileSync(abs, 'utf8')
    if (!raw.includes('公式=') && !/formulas?\s*[=:]/i.test(raw)) return null
    const recalc = recalculateMarkdownTables(raw)
    if (recalc.cellsFixed > 0) {
      writeFileSyncRetry(abs, recalc.text, 'utf8')
      deps.log('formula recalc applied', {
        id: unitId,
        output: outputRel,
        tablesUpdated: recalc.tablesUpdated,
        cellsFixed: recalc.cellsFixed,
        errors: recalc.errors.length,
      })
      return Buffer.byteLength(recalc.text, 'utf8')
    }
  } catch { /* 容错：重算异常不阻断结算 */ }
  return null
}

export async function settleScripted(
  project: string,
  u: Unit,
  runId: string,
  deps: DriverDeps,
  outcome: ScriptedOutcome,
  elapsedMs: number,
): Promise<UnitResult> {
  if (outcome.ok) recalcArtifactFormulasIfNeeded(project, u.output, deps, u.id)
  const judged = outcome.ok
    ? judge(project, u)
    : { ok: false, reasons: outcome.reasons, bytes: outcome.bytes }
  const ok = outcome.ok && judged.ok
  const reasons = judged.ok ? [] : (judged.reasons.length > 0 ? judged.reasons : ['脚本段未产出合格产物'])
  const bytes = judged.bytes
  const at = new Date().toISOString()
  /** 结算后的状态：ok=done；失败要看 attempts 是否用尽（planned / blocked） */
  let settled: string = ok ? 'done' : 'blocked'
  await withLock(project, () => {
    const cur = load(project).board
    const node = cur.nodes.find((n) => n.id === u.id)
    if (node == null) return
    node.owner = null
    node.lease = null
    if (ok) {
      // R9：脚本段成功仍是"结算即确认"（确定性产出，不需要人再签）；状态用状态机补丁落板。
      Object.assign(node, toBoardPatch('confirmed'))
      node.lastReject = null
      // 生成内容版本（v0.21.0）：脚本段也是"生成出来的内容"，结算成功即归档；
      // R5：归档前按 node.deps 抄下游这次读到的上游版本（上游没登记就记 n=0/sha1=''）。
      // 脚本是确定性的，保持原语义「结算即确认」——归档后把确认锁到这一版（而不是当成人待确认）。
      const upstream = upstreamRefsOf(cur, node.deps ?? [])
      const arch = archiveVersion(project, node, 'ok', node.attempts ?? 1, upstream)
      if (!arch.ok) deps.log('scripted version archive failed', { id: node.id, error: arch.error })
      node.confirmed = true
      node.confirmedVersion = node.outputVersion?.n
      node.reconfirm = 'none'
      // 基线指纹（v0.13.0）：结算成功那一刻把「吃的是哪一版清单」抄到自己身上（方案 §5.5）。
      copyBaseline(project, node)
      pushEvidence(node, {
        check: 'file', path: node.output, ok: true, at,
        note: 'solution.scripted ' + runId + ' · ' + (outcome.snippet != null ? 'snippet:' + outcome.snippet.id : (outcome.templateSource ?? 'cmd')) + ' · ' + bytes + 'B' + (outcome.reasons.length > 0 ? ' · ' + outcome.reasons.join('；') : ''),
        bytes,
        scripted: true,
        snippet: outcome.snippet?.id ?? null,
        varsHash: outcome.snippet?.varsHash ?? null,
      })
      if (arch.ok) {
        appendEvent(project, {
          kind: 'unit_version', id: node.id, n: arch.n, outcome: 'ok', unchanged: arch.unchanged,
          scripted: true, ...(arch.unchanged ? { reason: '内容未变' } : {}),
        })
      }
    } else {
      // 脚本段失败 = fail --> to-write + paused（板子 blocked），不按 attempts 自动重试。
      Object.assign(node, toBoardPatch('to-write', true))
      settled = 'blocked'
      node.lastReject = { at, by: 'solution:scripted', level: 'accept', reasons }
    }
    save(project, cur, { actor: 'solution:scripted' })
  })
  appendEvent(project, {
    kind: 'settle', id: u.id, ok, bytes, reasons, runId,
    scripted: true, snippet: outcome.snippet?.id, varsHash: outcome.snippet?.varsHash,
  })
  deps.log('scripted settle', { id: u.id, ok, bytes, status: settled, reasons: reasons.slice(0, 2) })
  return { id: u.id, ok, status: settled, reasons, bytes, elapsedMs }
}

/**
 * 派工文本：绑定了场景 → 用场景的 prompt.md 渲染（提示词只来自节点库 md / 项目覆盖）。
 * 渲染失败（未知占位符 / 读不到模板）不进静默降级：抛出去由 wave 记成派工失败，
 * 免得子代理拿到半截指令还以为自己领了活。
 *
 * v0.23.0（B1b2）：prompt 里的 `{{brief}}` 就是 `briefkit.briefOf` 那一份字节
 * （与面板 `/unit/brief` 同一口径）。
 * 2026-11-23（老板：不要再兜底）：给出 `reason` 而不是退回"旧文案 + 节卡"——
 * 缺提示词的节点由调用方标阻塞并说明原因，不再让写手照一份旧卡去写。
 * 没绑场景的历史板仍用内置文案（它本来就没有节点库），但那一段里也不再附节卡。
 */
type PacketOutcome = { ok: true; text: string } | { ok: false; reason: string }

function supportsSharedPrefix(deps: DriverDeps): boolean {
  if (deps.sharedPrefixEnabled === false) return false
  if (deps.sharedPrefixEnabled === true) return true
  return isSharedPrefixHookActive() && deps.resolve('systemPrompt') != null
}

function packetText(
  project: string,
  board: Board,
  u: Unit,
  scenario: Scenario | null,
  promptTemplate: string,
  notes: readonly RenderNote[],
  lib: LibraryView | null,
  dataRoot?: string,
  sharedPrefixNodeIds?: ReadonlySet<string>,
): PacketOutcome {
  // 2026-11-26：停用派工包自动追加「## 对话背景」（避免把无关的 DSH 主聊天记录串台塞进写手提示词）
  if (promptTemplate === '') {
    return { ok: true, text: packet(project, board, u, notes) }
  }
  const b = briefOf({ project, board, unit: u, scenario, lib })
  if (scenario == null) {
    // 无场景项目：有自定义指令时走内置 shared/prompt.md 渲染；否则（历史无场景板）退回内置文案
    if (promptMissingReason(b, lib) === '') {
      return { ok: true, text: renderPacket({ dialog: project, board, unit: u, scenario: null, promptTemplate, notes, instruction: '', brief: b, dataRoot, sharedPrefixNodeIds }) }
    }
    return { ok: true, text: packet(project, board, u, notes) }
  }
  const reason = promptMissingReason(b, lib)
  if (reason !== '') return { ok: false, reason }
  // instruction 传空串：项目覆盖已经并进总 MD 的「二、提示词」，单独追加会重复一遍
  return { ok: true, text: renderPacket({ dialog: project, board, unit: u, scenario, promptTemplate, notes, instruction: '', brief: b, dataRoot, sharedPrefixNodeIds }) }
}

/**
 * 这一节能不能派：能用返回空串，不能用返回**原因**（写进节点阻塞理由与 `skip_no_prompt` 事件）。
 *
 * 「缺提示词」五种：没配节点库目录、库索引读不到（bindings=null）、节点没绑定 key、
 * 绑定到的 md 读不到/没有正文、总 MD 为空。
 * 2026-11-23 起这几种都**不再退回旧文案/节卡**：直接标阻塞，让"哪里出错"看得见。
 */
export function promptMissingReason(b: UnitBriefView, lib: LibraryView | null): string {
  // 项目级自定义指令非空且总 MD 非空时直接放行，不强制要求绑场景与节点库 bindings
  if (b.content?.source === 'custom' && b.content.text.trim() !== '' && (b.brief ?? '').trim() !== '') {
    return ''
  }
  // F-09：自定义节点写了项目覆盖（custom 且非空）优先放行，不受场景节点库绑定缺失阻拦
  if (b.promptSource === 'custom' && (b.content?.text ?? b.prompt ?? '').trim() !== '') {
    if ((b.brief ?? '').trim() === '') return '缺提示词：这一节的总 MD 是空的'
    return ''
  }
  if (lib == null) return '缺提示词：场景没有配置节点库目录（units.nodesDir），这一节没有可用的写作要求'
  if ((b.brief ?? '').trim() === '') return '缺提示词：这一节的总 MD 是空的'
  const err = (b.templateError ?? '').trim()
  if (b.key == null || b.key === '') {
    return '缺提示词：节点库里没有这个节点的定义（_index.json 的 bindings 找不到它）'
      + (err !== '' ? '（' + err + '）' : '')
  }
  if (b.template == null) return '缺提示词：节点库那条定义的 md 是空的或读不到（' + (err !== '' ? err : b.key) + '）'
  if ((b.content?.text ?? '').trim() === '') {
    return '缺提示词：节点库那条定义的 md 只有标题没有正文（' + (err !== '' ? err : b.key) + '）'
  }
  return ''
}

/** 插件内置 6 段派工外壳兜底（当 dataRoot/shared/prompt.md 与仓库 shared/prompt.md 均不存在时使用） */
export const BUILTIN_PROMPT_TEMPLATE = [
  '{{header}}',
  '{{rejectBlock}}',
  '【产物】',
  '{{products}}',
  '',
  '【过程文件】',
  '存储路径：{{workDir}}',
  '',
  '【可用技能】',
  '{{skillsBlock}}',
  '',
  '【具体要求】',
  '{{promptSections}}',
  '',
  '【素材】',
  '{{materialsBlock}}',
  '',
  '【用户补充交代】（不改变产物及产物路径）',
  '{{exceptions}}',
  '',
].join('\n')

/** 读场景的派工模板；无场景时降级读「数据根/shared/prompt.md」，再退回插件自带 shared/prompt.md，最终退回内置骨架 */
export function readPromptTemplate(scenario: Scenario | null, sharedRoot = ''): string {
  if (scenario == null) {
    const candidates = [
      sharedRoot !== '' ? join(sharedRoot, 'prompt.md') : '',
      join(resolve(dirname(fileURLToPath(import.meta.url)), '..'), 'shared', 'prompt.md'),
    ].filter((p) => p !== '')
    for (const p of candidates) {
      try {
        return readFileSync(p, 'utf8')
      } catch { /* 试下一个 */ }
    }
    return BUILTIN_PROMPT_TEMPLATE
  }
  try {
    return readFileSync(resolveFrom(scenario.dir, scenario.dispatch.prompt), 'utf8')
  } catch {
    return ''
  }
}

/**
 * 把旧产物**复制**进 `.plan-board/prev/`，返回副本路径（没有旧产物返回 null）。
 *
 * 为什么是复制不是改名（调研 §⑨-4）：以前用 rename，打回重做一旦失败，原产物已经不在原位，
 * 而 `node.output` 指向空文件 → 判据报「产物不存在」、面板上看不到上一版，再打回一次就真丢了。
 * 现在原件留着，副本只用来「本轮没写成功就不算通过」的判据与"上一版"引用。
 */
export function stashPrev(project: string, u: Unit): string | null {
  const abs = outputAbs(project, u.output)
  if (abs === '' || !existsSync(abs)) return null
  try {
    const dir = join(project, '.plan-board', 'prev')
    mkdirSync(dir, { recursive: true })
    // T-25（2026-11-17）：`prev/` 每节恒为**有界**：清理时只留 1 份旧备份（+ `lastReject.prevOutput` 指向的那份），
    // 紧接着才写入本轮的新备份 —— 稳态下每节 2 份（引用份还在时最多 3 份），不再随轮次增长。
    // 以前每轮派工都复制一份、从不清理 → 文件数随轮次线性增长（40 节 × 每轮 = 几百个文件）。
    // 为什么留 2 份而不是 1 份：上一次打回的备份可能正是人要对照的那份（`driver-prev.mjs` 也锁了这条语义）。
    const keepRef = u.lastReject?.prevOutput != null && u.lastReject.prevOutput !== ''
      ? basename(u.lastReject.prevOutput)
      : ''
    try {
      const mine = readdirSync(dir).filter((f) => f.startsWith(u.id + '.'))
      // 文件名里带 Date.now()：按名字倒序即"新 → 旧"
      const keep = new Set([...mine.sort().reverse().slice(0, 1), ...(keepRef === '' ? [] : [keepRef])])
      for (const f of mine) {
        if (keep.has(f)) continue
        try { unlinkSync(join(dir, f)) } catch { /* 删不掉不影响本轮 */ }
      }
    } catch { /* 列不出来就不清，不影响派工 */ }
    const dest = join(dir, u.id + '.' + Date.now() + '.md')
    copyFileSync(abs, dest)
    return dest
  } catch {
    return null
  }
}

/** 跨对话取材检查：产物里引用了别的对话的路径就拦（所有对话同在一个工作区，靠路径前缀区分） */
function crossRefOf(dialog: string, u: Unit, deps: DriverDeps): CrossRefReport {
  const abs = outputAbs(dialog, u.output)
  if (abs === '' || deps.dialogsRoot == null || deps.dialogsRoot === '') return { ok: true, refs: [], reasons: [] }
  let text = ''
  try { text = readFileSync(abs, 'utf8') } catch { return { ok: true, refs: [], reasons: [] } }
  let others: string[] = []
  try {
    others = readdirSync(deps.dialogsRoot, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name)
  } catch { others = [] }
  return findForeignRefs({ text, dialog, dialogsRoot: deps.dialogsRoot, otherDialogNames: others })
}

/**
 * 派工前就确定跑不了（缺提示词）：不派子代理、不算失败次数，直接把节点标「阻塞」并写清原因。
 *
 * 为什么标阻塞而不是静默跳过：面板上「阻塞」带原因、运行日志有 `skip_no_prompt` 事件，
 * 人才知道是"这一节没有库定义/提示词为空"，而不是"跑了一轮什么都没发生"。
 */
async function blockBeforeDispatch(project: string, id: string, runId: string, reason: string, log: DriverDeps['log'], kind = 'skip_no_prompt'): Promise<void> {
  const at = new Date().toISOString()
  try {
    await withLock(project, () => {
      const cur = load(project).board
      const node = cur.nodes.find((n) => n.id === id)
      if (node == null) return
      node.status = 'blocked'
      // F-17：派工前拦截不算一次失败尝试，必须回退 claimUnit 加的 attempts 并清 phase
      delete node.phase
      node.owner = null
      node.lease = null
      node.attempts = Math.max(0, (node.attempts ?? 1) - 1)
      node.lastReject = { at, by: 'solution:precheck', level: 'accept', reasons: [reason] }
      node.updatedAt = at
      save(project, cur, { actor: 'solution:precheck' })
    })
  } catch (e) {
    log('block-before-dispatch failed', { id, error: e instanceof Error ? e.message : String(e) })
  }
  appendEvent(project, { kind, id, runId, reason })
}

/** 中止：把备份**复制**回原路径（备份留作凭据）；本来没有产物就把半成品删掉（"中止 = 回到中止前"） */
function restorePrev(project: string, unitId: string, backup: string | null): void {
  try {
    const cur = load(project).board
    const node = cur.nodes.find((n) => n.id === unitId)
    const abs = outputAbs(project, node?.output)
    if (abs === '') return
    if (backup == null || !existsSync(backup)) {
      if (existsSync(abs)) unlinkSync(abs)
      return
    }
    mkdirSync(dirname(abs), { recursive: true })
    copyFileSync(backup, abs)
  } catch { /* 放不回去也不该让这一轮崩 */ }
}

function packet(project: string, board: Board, u: Unit, notes: readonly RenderNote[] = []): string {
  const facts = join(project, '_源', '项目信息清单.md')
  const lines: string[] = [
    '你是初设文档某一节的写手。只做一件事：把这一节的正文写进指定文件，然后停。',
    '',
    '【项目】' + (board.plan.name || '（未命名）'),
    board.plan.goal === '' ? '' : '【项目目标】' + board.plan.goal,
    '【本节】' + u.id + ' ' + u.title,
    '',
  ]
  // 2026-11-23：旧文案里也不再送节卡（卡路径/卡名都不进指令）。
  if (existsSync(facts)) lines.push('【事实来源】只能引用它里面的数字与文件名：', facts, '')
  lines.push('【输出文件】' + join(project, (u.output ?? '').replace(/\\/g, '/')), '')
  const redo = u.lastReject != null && u.lastReject.by === 'human' && !isRegenReasons(u.lastReject.reasons)
  if (redo && u.lastReject != null && u.lastReject.reasons.length > 0) {
    lines.push('【上次被打回的原因，逐条解决】')
    for (const r of u.lastReject.reasons) lines.push('- ' + r)
    lines.push('')
  }
  // 打回重做必带上一版（旧文案路径也要带，否则"没有场景包"的对话仍然是闭眼重写）
  if (redo && u.lastReject?.prevOutput != null && u.lastReject.prevOutput !== '') {
    lines.push('【上一版产物（先读它，再动手改；没被点到的段落不要整篇重写）】', u.lastReject.prevOutput, '')
  }
  const prevEvidence = redo ? (u.lastReject?.prevEvidence ?? []).filter((x) => String(x ?? '').trim() !== '') : []
  if (prevEvidence.length > 0) {
    lines.push('【上一版为什么不合格，逐条解决】')
    for (const r of prevEvidence) lines.push('- ' + r)
    lines.push('')
  }
  // 没有场景包的旧板子也要把全部交代带上（与场景模板同一段标题与口径）
  const notesBlock = notesSection(notes).trim()
  if (notesBlock !== '') lines.push(notesBlock, '')
  lines.push(
    '【硬要求】',
    '1. 只写上面这一个文件，不创建、不修改任何其它文件；',
    '2. 文件里只有正文，不要说明性开场白，不要 YAML 头；',
    '3. 不得出现：待填 / TODO / XXX；',
    '4. 数字与文件名只能来自事实来源，找不到就留空说明，不要编造。',
    '',
    '完成后调用 structured_output：{ "taskId": "' + u.id + '", "summary": "一句话" }',
  )
  return lines.join('\n')
}

interface Activation {
  childId: unknown
  result: Promise<{ stopReason: string; structured?: unknown }>
  dispose(): Promise<void>
}

async function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('TIMEOUT ' + ms + 'ms')), ms)
    p.then((v) => { clearTimeout(t); resolve(v) }, (e) => { clearTimeout(t); reject(e) })
  })
}

/** 超时原因的统一前缀（`test/timeline.mjs` 按 `TIMEOUT ` 前缀认超时，别改） */
const TIMEOUT_PREFIX = 'TIMEOUT '

/**
 * 等一个**已经派出**的子代理结果：额度以派工时刻 `t0` 为起算点（2026-11-12 修 Bug B）。
 *
 * 旧写法 `await withTimeout(job.act.result, unitTimeoutMs)` 的定时器要等到"轮到 await 这一刻"
 * 才启动，所以第 k 个 job 实际拿到「等前 k-1 个的时间 + unitTimeoutMs」，整轮能拖到 N 倍。
 * 现在剩余额度 = unitTimeoutMs - (now - t0)；≤ 0 说明排队就把额度吃光了 —— **不 await**、
 * 不给那个 promise 挂定时器（否则它会一直挂到子代理结束），直接按超时返回，由调用方走
 * 原有超时结算（dispose + 判据 + `stopReason=` 证据）。
 */
export async function awaitDispatched<T>(
  result: Promise<T>,
  t0: number,
  unitTimeoutMs: number,
): Promise<{ ok: true; r: T; remainingMs: number } | { ok: false; reason: string; remainingMs: number }> {
  const elapsedMs = Date.now() - t0
  const remainingMs = unitTimeoutMs - elapsedMs
  if (remainingMs <= 0) {
    return {
      ok: false,
      remainingMs,
      reason: TIMEOUT_PREFIX + unitTimeoutMs + 'ms（排队超时：派工后 ' + elapsedMs + 'ms 才轮到结算，剩余 ' + remainingMs + 'ms）',
    }
  }
  try {
    const r = await withTimeout(result, remainingMs)
    return { ok: true, r, remainingMs }
  } catch (e) {
    return { ok: false, remainingMs, reason: e instanceof Error ? e.message : String(e) }
  }
}

export interface RunWaveOptions {
  /**
   * R12：开工 = **跑到没有可派单元为止**（一波接一波），不是只跑一波。
   * 并发池（slots.write）只是每波的上限，不是流程闸门；确认/打回不挡派工。
   */
  autoContinue?: boolean
  /** 安全上限：每波至少 1 个单元，正常远用不到；只为防"某个 bug 导致永远有就绪集"把进程拖死 */
  maxWaves?: number
}

/**
 * 跑一轮：最多 count 个单元，返回每个单元的结果。`onlyIds` 非空时只派这些单元（单节重生成）。
 *
 * `opts.autoContinue`（开工默认开）：一波结算完再重新算就绪集，接着派下一波，
 * 直到没有可派单元 / 人点了中止 / 达到 `maxWaves`。单节重生成（带 onlyIds）永远只跑一波。
 */
export async function runWave(project: string, count: number, deps: DriverDeps, onlyIds?: string[], opts: RunWaveOptions = {}): Promise<WaveResult> {
  const runId = 'run-' + Date.now().toString(36) + '-' + randomUUID().slice(0, 4)
  const pk = projectKey(project)
  const wantIds = (onlyIds ?? []).filter((x) => x !== '')
  const isTargeted = wantIds.length > 0
  if (!isTargeted) {
    if (autoRunning.has(pk)) return { ok: false, runId, dispatched: [], skipped: [], results: [], error: '这个项目已有一轮在跑' }
    autoRunning.add(pk)
  } else if (isAbortRequested(project)) {
    return { ok: false, runId, dispatched: [], skipped: [], results: [], error: '当前正在中止，暂不派工' }
  }
  const prevActive = activeWaves.get(pk) ?? 0
  activeWaves.set(pk, prevActive + 1)
  const startedAt = new Date().toISOString()
  const auto = opts.autoContinue === true && !isTargeted
  const maxWaves = Math.max(1, Math.trunc(opts.maxWaves ?? 500))
  const dispatched: string[] = []
  const skipped: string[] = []
  const results: UnitResult[] = []
  let waves = 0
  let error: string | undefined
  /** v0.45.17：被人点了「暂停」而停下（不是失败、不是中止；未跑完的留在待生成里，点开工继续） */
  let paused = false
  try {
    // 仅首个活动波次清暂停/中止标记与恢复过期审稿；并发进来的单节波次严禁误清在跑波次的暂停/中止标记
    if (prevActive === 0) {
      clearPause(project)
      clearAbort(project)
      // 重启后把「盘上 running、内存无协程」的审稿恢复成 error，面板才能重试
      await recoverStaleReviews(project)
    }
    for (;;) {
      // 仅首个活动波次的第一波清中止标记；后续波与并发单节波**不清**
      const r = await wave(project, count, deps, runId, onlyIds, prevActive === 0 && waves === 0)
      waves += 1
      dispatched.push(...r.dispatched)
      skipped.push(...r.skipped)
      results.push(...r.results)
      if (r.ok === false) { error = r.error; break }
      // 中止：wave 已经停下（没再派新单元），连跑也到此为止，别把"已中止"吞成一次正常跑完
      if (r.error === '已中止' || isAbortRequested(project)) { error = '已中止'; break }
      // 暂停（v0.45.17）：这一波已结算完，不再派下一波；**不打断**任何在飞单元
      if (isPauseRequested(project)) { paused = true; break }
      if (r.dispatched.length === 0) {
        // 没有可派单元 = 正常收尾（第一波就空时把原因带出去：阻塞/缺产物路径/全在跑）
        if (waves === 1) error = r.error
        break
      }
      if (!auto) break
      if (isAbortRequested(project)) break
      if (waves >= maxWaves) { error = '达到单次开工的波次上限（' + maxWaves + '），先停在这里'; break }
    }
    // 一整次开工一份运行记录（REQ §6）：事后能回答"那次跑哪几节失败、为什么"
    try {
      const attempts = new Map<string, number>()
      try { for (const n of load(project).board.nodes) attempts.set(n.id, n.attempts ?? 0) } catch { /* 读不到就记 0 */ }
      const units = results.map((x) => ({
        id: x.id,
        attempt: attempts.get(x.id) ?? 0,
        ms: x.elapsedMs,
        outcome: x.ok ? 'done' : (x.reasons.includes('已中止') ? 'aborted' : (x.status === 'blocked' ? 'blocked' : 'rework')),
        reasons: x.reasons,
        bytes: x.bytes,
      }))
      const stats = { done: 0, rework: 0, blocked: 0, aborted: 0 }
      for (const u of units) stats[u.outcome as keyof typeof stats] += 1
      writeRun(project, {
        runId, dialog: project, startedAt, endedAt: new Date().toISOString(),
        aborted: units.some((u) => u.outcome === 'aborted'), units, stats, waves,
      })
    } catch { /* 记录失败不影响派工 */ }
    appendEvent(project, {
      kind: 'run_done', runId, dispatched: dispatched.length, ok: error === undefined, waves,
      ...(paused ? { paused: true } : {}),
    })
    return {
      ok: error === undefined || dispatched.length > 0,
      runId, dispatched, skipped, results,
      ...(error !== undefined ? { error } : {}),
      ...(paused ? { paused: true } : {}),
    }
  } finally {
    const wasPaused = isPauseRequested(project)
    if (!isTargeted) autoRunning.delete(pk)
    const nextActive = Math.max(0, (activeWaves.get(pk) ?? 1) - 1)
    if (nextActive === 0) {
      activeWaves.delete(pk)
      autoRunning.delete(pk)
      // v0.45.17：所有活动波次都结束时才把暂停标记收掉，不误清并发波次的暂停标记
      clearPause(project)
    } else {
      activeWaves.set(pk, nextActive)
    }
    if (!wasPaused) drainPendingUnits(project)
  }
}

async function wave(project: string, count: number, deps: DriverDeps, runId: string, onlyIds?: string[], resetAbort = true): Promise<WaveResult> {
  if (resetAbort) clearAbort(project)
  const loaded = load(project)
  if (loaded.errors.length > 0) {
    return { ok: false, runId, dispatched: [], skipped: [], results: [], error: '节点表校验未通过：' + loaded.errors.slice(0, 3).join('；') }
  }
  // 场景：绑定过就按场景渲染派工包、按场景卡目录读形态与字数；未绑定退回内置文案。
  const scenario = deps.resolveScenario?.(loaded.board) ?? null
  const cardDir = scenario != null ? cardDirAbs(scenario) : deps.cardDir
  const figureCardDir = scenario != null ? figureCardDirAbs(scenario) : ''
  /** 按单元选卡目录：图节点用图卡目录，其余用正文节卡目录（与 packet.ts 同一口径） */
  const cardDirOf = (u: Unit): string => (u.figure === true && figureCardDir !== '' ? figureCardDir : cardDir)
  const promptTemplate = readPromptTemplate(scenario, deps.sharedRoot ?? '')
  // 节点库：**每波一次**（sync，按 `_index.json` 的 mtime 缓存），不进单元循环
  // （148 json + 146 md 的读盘不能按单元重复做；设计 §7「性能」；场景缺失时自动回落全局节点库）
  const lib = openLibraryWithFallback(scenario, deps.scenarioRoots, deps.dataRoot)
  // 单单元等待上限：环境值与环境/场景取 min（场景只能收紧），最少 60 秒，避免 0 变成"永不超时"
  const unitTimeoutMs = unitTimeoutMsOf(deps.maxUnitMs, scenario)
  // 起始回收：只回收**租约已失效**的 doing（2026-11-12 修 Bug A）。
  // 以前是无条件把本轮开始时的所有 doing 打回 planned：如果上一轮其实还在跑（或另一个 wave
  // 刚起来），这一打会让 readyUnits 下一轮再选中它 → 同一产物被两个子代理同时写。
  // 现在：lease == null（无法追踪）或 at + ms 已过期才回收；租约仍有效的一律不动
  // （不重排、不清 owner/lease、不计入 count），只在事件与日志里记一笔 kept。
  await withLock(project, () => {
    const cur = load(project).board
    const nowIso = new Date().toISOString()
    const reclaimed: string[] = []
    const kept: string[] = []
    for (const node of cur.nodes) {
      if (node.status !== 'doing') continue
      // 只回收 generating 且租约无效的；to-review（doing+review）不动。
      const r = reclaimIfExpired(node, nowIso)
      if (r.reclaimed) reclaimed.push(node.id)
      else kept.push(node.id)
    }
    if (reclaimed.length > 0) save(project, cur, { actor: 'solution:reclaim' })
    if (reclaimed.length > 0 || kept.length > 0) {
      appendEvent(project, { kind: 'lease_reclaim', count: reclaimed.length, kept: kept.length, ids: reclaimed, keptIds: kept, runId })
      deps.log('lease reclaim', { runId, count: reclaimed.length, kept: kept.length, ids: reclaimed, keptIds: kept })
    }
  })
  // ⚠️ 必须重新读：上面回收改的是磁盘，loaded.board 是回收前的内存副本，
  // 用它算就绪集会把刚回收的单元又当成 doing（踩过）。
  // 同时把"补完形态"的内存板子留出来：mode 可能刚从卡头补齐（脚本段只写 cmd、没写 mode 的情况），
  // 重新 load() 会把这份补全丢掉，导致脚本段被当成写手派出去。
  let modeBoard: Board = loaded.board
  await withLock(project, () => {
    const cur = load(project).board
    const n = applyCardModes(cur, cardDir, figureCardDir)
    modeBoard = cur
    if (n > 0) {
      save(project, cur, { actor: 'solution:driver' })
      appendEvent(project, { kind: 'skip_non_writer', count: n, runId, note: 'question / fixed（无 cmd）形态转人审；脚本段不算' })
    }
  })
  // 单节重生成：只跑点名的这些单元；点名的如果没有一个可跑，最后统一说清楚原因
  const want = (onlyIds ?? []).filter((x) => x !== '')
  let before = modeBoard

  // R9/F-15：单节"重新生成"入口（/unit/run 带 onlyIds）—— 解封 blocked 前先验类型/产物/依赖，
  // 只有真正可派的任务节点才清回 to-write；否则计划器永远不派它，也不误解封人工/未满足依赖节点。
  if (want.length > 0) {
    await withLock(project, () => {
      const cur = load(project).board
      const probeBoard: Board = { ...cur, nodes: cur.nodes.map((n) => ({ ...n })) }
      applyCardModes(probeBoard, cardDir, figureCardDir)
      let changed = false
      const unblocked: string[] = []
      for (const id of want) {
        const node = cur.nodes.find((n) => n.id === id)
        const probe = probeBoard.nodes.find((n) => n.id === id)
        if (node == null || probe == null || !canUnblockForDispatch(probeBoard, probe)) continue
        Object.assign(node, toBoardPatch('to-write'))
        // 阻塞节点重试 = 抛开失败历史、新开干净对话重新生成：同步清理残留的失败 lastReject 与旧 childId
        node.lastReject = null
        delete node.childId
        unblocked.push(id)
        changed = true
      }
      if (changed) {
        save(project, cur, { actor: 'solution:regenerate' })
        appendEvent(project, { kind: 'regenerate', ids: unblocked, runId })
      }
    })
    before = load(project).board
    applyCardModes(before, cardDir, figureCardDir)
  }

  /**
   * 两池（契约 §6）：
   *  - 脚本组：fixed + cmd，串行跑、**不占 agent 槽**（确定性产出，很快）；
   *  - 派工组：其余就绪单元，仍走子代理派工与并发限制。
   * 脚本段的产物可能让下游立刻就绪，所以脚本跑完再重新读盘、重算派工池。
   */
  const scriptedReady = planForBoard(before, deps, new Date().toISOString()).script
    .map((id) => before.nodes.find((n) => n.id === id))
    .filter((n): n is Unit => n != null)
  const scriptedWanted = want.length > 0 ? scriptedReady.filter((n) => want.includes(n.id)) : scriptedReady

  const dispatched: string[] = []
  const results: UnitResult[] = []
  type DispatchedJob = { u: Unit; act: Activation; ac: AbortController; t0: number; childId: string }
  const jobs: DispatchedJob[] = []
  /**
   * T-17：记下哪些 job 已经走完"dispose + untrack"的正常收尾。
   * 必须声明在 try 之前 —— 派工中断的 catch 要用它判断"还有哪些子代理没停"。
   */
  const settledJobs = new Set<string>()
  /** 人点了中止：本轮不再派新单元，已派的不计 attempts（§5.4） */
  let abortedByUser = false
  /** F-16：宿主名额满中途停派的提示（不杀已派健康任务；若 0 个已派则带回 error） */
  let hostLimitError: string | undefined

  for (const u of scriptedWanted) {
    if (isAbortRequested(project)) {
      abortedByUser = true
      deps.log('abort requested, stop scripted group', { runId, done: results.length, remaining: scriptedWanted.length - results.length })
      break
    }
    if (!await claimUnit(project, u, runId, deps, unitTimeoutMs)) {
      deps.log('scripted claim refused (valid lease)', { id: u.id, runId })
      continue
    }
    dispatched.push(u.id)
    appendEvent(project, { kind: 'claim', id: u.id, runId, scripted: true })
    const t0 = Date.now()
    let outcome: ScriptedOutcome
    try {
      outcome = await runScriptedUnit({
        project,
        board: before,
        unit: u,
        scenario,
        cardDir,
        dataRoot: deps.dataRoot,
        snippetDir: deps.snippetDir,
        spawn: deps.spawn,
        allowShellCommand: deps.allowScriptedShell === true,
        log: deps.log,
      })
    } catch (e) {
      // 执行器承诺不抛；真抛了也落成失败结算，绝不把节点留在 doing
      outcome = {
        ok: false,
        kind: (u.cmd ?? '').trim().startsWith('snippet:') ? 'snippet' : 'command',
        reasons: ['脚本段异常：' + (e instanceof Error ? e.message : String(e))],
        bytes: 0,
        outputAbs: '',
      }
    }
    results.push(await settleScripted(project, u, runId, deps, outcome, Date.now() - t0))
  }

  if (abortedByUser) {
    appendEvent(project, { kind: 'abort', runId, units: dispatched })
    return {
      ok: true, runId, dispatched, results,
      skipped: scriptedWanted.filter((n) => !dispatched.includes(n.id)).map((n) => n.id),
      error: '已中止',
    }
  }

  // 脚本跑完再读盘：下游单元可能刚因脚本产物就绪。
  // 重新 load 会丢掉上一步"从卡头补的 mode"，所以这里再补一次（只改内存，用来算派工池）。
  const board = load(project).board
  applyCardModes(board, cardDir, figureCardDir)
  // 并发只认三个槽：写手/审稿/宿主
  const slots = slotsOf(project, deps)
  const conc = concurrencyOf(project, deps)
  const width = Math.min(waveCapacity({ slots, writing: conc.writing, reviewing: conc.reviewing }), Math.max(0, Math.trunc(count)))
  const nowIso = new Date().toISOString()
  // F-15：want 非空时先全量排程，再按 want 过滤后由 picked 截 width，避免被 slots.write 提前截掉指定节点
  const genIds = want.length > 0
    ? allDispatchIds(board, { ...deps, slots }, nowIso).generate
    : planForBoard(board, { ...deps, slots }, nowIso).generate
  const allReady = genIds.map((id) => board.nodes.find((n) => n.id === id)).filter((n): n is Unit => n != null)
  const ready = want.length > 0 ? allReady.filter((n) => want.includes(n.id)) : allReady
  // 只数「生成类 + 缺产物路径」的活跃单元：未定义/人工/脚本段不该被算成"缺产物路径"
  const noOut = activeUnits(board).filter((n) => isGenerateType(resolveNodeType(n)) && (n.output ?? '') === '').length
  // R10：阻塞（失败暂停）按设计不自动重试，所以"开工"永远捡不到它；报错必须点名，
  // 否则人只看到"没有就绪单元（依赖未完成或都在跑）"，以为是自己点错了。
  const pausedCount = board.nodes.filter((n) => n.type === 'task' && n.status === 'blocked').length
  const pausedHint = pausedCount > 0
    ? '没有可派工的单元：' + pausedCount + ' 个节点失败暂停（阻塞），点工具条「重试阻塞 ' + pausedCount + '」重新开工'
    : '没有就绪单元（依赖未完成或都在跑）'
  // F-16：有就绪单元但本波 width===0（宿主名额已满）→ 立刻明确回报名额已满
  if (width === 0 && ready.length > 0) {
    if (want.length > 0 && count > 0 && !isAbortRequested(project) && !isPauseRequested(project)) {
      const liveIds = new Set(inflight(project).map((x) => x.id))
      const resSet = reserving.get(projectKey(project))
      const overflow = ready.map((u) => u.id).filter((id) => !liveIds.has(id) && !(resSet?.has(id) === true))
      if (overflow.length > 0) enqueuePendingUnits(project, overflow, deps)
      return { ok: true, runId, dispatched, skipped: [], results }
    }
    return {
      ok: true, runId, dispatched, skipped: [], results,
      error: '宿主子代理名额已满（host=' + conc.host + '）：在跑写手 ' + conc.writing + ' + 审稿 ' + conc.reviewing
        + '，这一波先不派工。等这批结束再点「开工」，或把宿主「设置 → 插件 → Subagent → 子智能体并行数量上限」调大'
        + '（插件配置 slots.host 要跟着改，两者必须一致）',
    }
  }
  if (ready.length === 0) {
    if (results.length > 0) return { ok: true, runId, dispatched, skipped: [], results }
    if (want.length > 0) {
      return {
        ok: false, runId, dispatched, skipped: [], results,
        error: '指定单元当前不可派工：' + want.join(',') + '（可能已完成 / 依赖未满足 / 人审形态 / 缺产物路径 / 不是就绪脚本段）',
      }
    }
    return {
      ok: true, runId, dispatched, skipped: [], results,
      error: noOut > 0 ? '没有可派工的单元：' + noOut + ' 个未完成单元缺产物路径，先点「补全产物路径」' : pausedHint,
    }
  }

  const agents = deps.resolve('agents') as { create(o: unknown): Promise<{ agent: unknown; dispose(): Promise<void> }> } | undefined
  const sub = deps.resolve('subagents') as {
    startActivation(spec: unknown): Promise<Activation>
    /** 中止用（T-17）：中断在飞的子代理，宿主没有这个能力时为 undefined */
    interrupt?(id: string, authority: unknown): void
  } | undefined
  if (agents == null || sub == null) {
    return { ok: false, runId, dispatched, skipped: [], results, error: '缺少 agents / subagents 服务（宿主未提供）' }
  }

  // 同步占位：在进入任何异步步骤（ensureAnchor / claimUnit / attachFor / startActivation）前，
  // 再次同步核对可用槽位并把允许派发的 unitId 写入 reserving，严格防快速连点超发与同节双派。
  const pk = projectKey(project)
  const liveNow = new Set(inflight(project).map((x) => x.id))
  const concNow = concurrencyOf(project, deps)
  const capNow = Math.min(waveCapacity({ slots, writing: concNow.writing, reviewing: concNow.reviewing }), Math.max(0, Math.trunc(count)))
  let resSet = reserving.get(pk)
  if (resSet == null) {
    resSet = new Set<string>()
    reserving.set(pk, resSet)
  }
  const picked: Unit[] = []
  const reservedIds = new Set<string>()
  const overflowIds: string[] = []
  for (const u of ready) {
    if (liveNow.has(u.id) || resSet.has(u.id)) continue
    if (picked.length < capNow) {
      resSet.add(u.id)
      reservedIds.add(u.id)
      picked.push(u)
    } else if (want.length > 0 && count > 0) {
      overflowIds.push(u.id)
    }
  }
  if (resSet.size === 0) reserving.delete(pk)
  if (overflowIds.length > 0 && !isAbortRequested(project) && !isPauseRequested(project)) {
    enqueuePendingUnits(project, overflowIds, deps)
  }
  if (picked.length === 0) {
    return { ok: true, runId, dispatched, skipped: [], results }
  }
  const unreserveOne = (id: string): void => {
    if (!reservedIds.delete(id)) return
    releaseReserved(project, [id])
  }
  deps.log('wave start', { runId, project, picked: picked.map((p) => p.id), noOut, slots, host: concNow.host, writing: concNow.writing, reviewing: concNow.reviewing, width: capNow })

  // 锚点会话：子代理的父（常驻，跑完不销毁，否则子代理会话变成只读）；与 retryReview 共用 ensureAnchor（F-12）
  const ensured = await ensureAnchor(project, loaded.board, deps, runId)
  if (!ensured.ok) {
    releaseReserved(project, reservedIds)
    reservedIds.clear()
    return { ok: false, runId, dispatched, skipped: [], results, error: ensured.error }
  }
  const anchorAgent = ensured.anchorAgent

  /**
   * 派工前把旧产物挪到 `.plan-board/prev/`，本轮就"从零写"。
   * 不挪的话：打回重跑时子代理没写成功，判据仍能读到上一轮的文件 → 假通过（实机踩到）。
   * 中止时再挪回来，保证"中止 = 回到中止前"。
   */
  const prevBackup = new Map<string, string | null>()

  // T-25：整波共用一份事件快照（派工包里的"节点交代"从这里取，不再每节全量读盘）
  const notesOf = notesCacheOf(project)
  // Prompt 190：宿主支持 system-prompt/assemble 前置注入时，全自动识别被 >=3 个活跃任务节点共同依赖的公共底座
  const sharedPrefixBundle = supportsSharedPrefix(deps)
    ? buildSharedPrefixForProject(project, board)
    : null
  if (sharedPrefixBundle != null) {
    deps.log('shared prefix ready', {
      runId,
      prefixHash: sharedPrefixBundle.prefixHash,
      files: sharedPrefixBundle.items.length,
      totalChars: sharedPrefixBundle.totalChars,
    })
  }

  try {
    for (const u of picked) {
      // 人到按钮后，下一个检查点就不再派新单元（已派的交给 interrupt 收尾）
      if (isAbortRequested(project)) {
        abortedByUser = true
        deps.log('abort requested, stop dispatching', { runId, remaining: picked.length - dispatched.length })
        break
      }
      // 占位（短临界区）：与脚本段共用一套写法；pools 模式下有效租约会被拒绝
      if (!await claimUnit(project, u, runId, deps, unitTimeoutMs)) {
        unreserveOne(u.id)
        deps.log('claim refused (valid lease)', { id: u.id, runId })
        continue
      }
      dispatched.push(u.id)
      appendEvent(project, { kind: 'claim', id: u.id, runId })

      // V1.0：产物必须在项目内（绝对路径也不行）——不然后面的 mkdir 会直接写到项目外
      if (!outputInsideProject(project, u.output)) {
        unreserveOne(u.id)
        const why = '产物路径不在项目内：' + String(u.output ?? '')
        await blockBeforeDispatch(project, u.id, runId, why, deps.log, 'skip_bad_output')
        dispatched.pop()
        results.push({ id: u.id, ok: false, status: 'blocked', reasons: [why], bytes: 0, elapsedMs: 0 })
        deps.log('output outside project, blocked before dispatch', { id: u.id, output: u.output })
        continue
      }

      // 产物目录必须先建好：否则子代理写文件会失败，却仍可能报 completed（踩过）
      try { mkdirSync(dirname(join(project, (u.output ?? '').replace(/\\/g, '/'))), { recursive: true }) } catch { /* 忽略 */ }
      // 旧产物复制进 prev/：本轮没写成功就不会被当成"写完"（否则打回重跑会假通过）；原件保留
      prevBackup.set(u.id, stashPrev(project, u))
      // 派工段逐步打点：宿主服务抛的错往往只有一句 "Cannot read properties of undefined"，
      // 不带是哪一步、哪个节点，实机排障根本看不出（§90）。这里把 stage 写进错误与事件。
      // Prompt 143：派工与写后审计基准时间之前幂等预热本节素材/上游中的 .xlsx 预解析侧车（失败静默跳过，绝不阻断派工）
      try {
        const preMats = existingMaterials(resolveMaterials(project, u)).map((m) => m.abs)
        const preUps = upstreamPathsOf(project, u, board.nodes).map((x) => x.abs)
        for (const p of [...preMats, ...preUps]) {
          if (isParseableXlsxPath(p)) {
            ensureXlsxSidecar(project, p, { log: deps.log })
          }
        }
      } catch { /* 侧车预热失败绝不阻断派工 */ }
      let stage = 'packet'
      let text = ''
      let att: Awaited<ReturnType<typeof attachFor>>
      const useSharedPrefix = sharedPrefixBundle != null && unitUsesSharedPrefix(u, sharedPrefixBundle)
      const sharedPrefixNodeIds = useSharedPrefix ? sharedPrefixBundle.includedNodeIds : undefined
      try {
        const out = packetText(project, board, u, scenario, promptTemplate, notesOf(u.id), lib, deps.dataRoot, sharedPrefixNodeIds)
        if (!out.ok) {
          unreserveOne(u.id)
          // 2026-11-23（老板：不要再兜底）：缺提示词就不派，标阻塞把原因写清楚；
          // 以前这里会退回"内置文案 + 节卡"，写手照旧卡写完，人还以为配置生效了。
          await blockBeforeDispatch(project, u.id, runId, out.reason, deps.log)
          dispatched.pop()
          results.push({ id: u.id, ok: false, status: 'blocked', reasons: [out.reason], bytes: 0, elapsedMs: 0 })
          deps.log('prompt missing, blocked before dispatch', { id: u.id, reason: out.reason })
          continue
        }
        text = out.text
        stage = 'attach'
        // 材料 → 附件块：图片进 image 块（模型直接看），其它进 file 块（不可变只读副本 + 路径）
        att = await attachFor(project, u, deps)
      } catch (e) {
        throw new Error('派工失败（' + u.id + ' · ' + stage + '）：' + (e instanceof Error ? e.message : String(e)))
      }
      // 契约（按宿主 0.2.2-rc.3 实测/文档）：**扁平** spec
      //   startActivation({ provider, label, name?, prompt, parent, signal, delivery,
      //                     cwd?, agentPreset?, agentOptions?, outputSchema? })
      // 旧宿主（0.2.x 早期）从 spec.request 里取同一批字段 —— 于是同时带一份 request，
      // 新宿主忽略这个多余键，老宿主照旧能跑（§91：新宿主 spec.parent 为 undefined 就是那句 reading 'id'）。
      const prompt = promptOf(text, att)
      const childFields = {
        parent: anchorAgent,
        agentPreset: deps.agentPreset,
        // v0.49.0 / Prompt 159：模型与思考深度按**这一节**的节点配置路由，并自动校验目标模型推理能力
        agentOptions: await resolveAgentOptionsOf(deps, u),
        cwd: project,
        prompt,
        outputSchema: OUT_SCHEMA,
      }
      const ac = new AbortController()
      stage = 'startActivation'
      /**
       * 只有人工打回（lastReject.by === 'human' 且非 regen）才在原派工对话里继续（复用 unit.childId）；
       * 系统失败（solution:driver / precheck / scripted）或重新生成 → 抛开历史新开干净对话（不带 childId），与 prompt 口径一致。
       */
      const humanReject = u.lastReject != null && u.lastReject.by === 'human' && !isRegenReasons(u.lastReject.reasons)
      const resumeChildId = humanReject ? String(u.childId ?? '').trim() : ''
      // F-13：在 startActivation 前预构 scope；续聊已知 childId 时提前登记，消除启动空窗
      const mats = existingMaterials(resolveMaterials(project, u)).map((m) => m.abs)
      const redo = humanReject
      const writeScope = buildReadScope({ project, unit: u, nodes: board.nodes, materials: mats, redo })
      const sharedBinding = useSharedPrefix && sharedPrefixBundle != null
        ? {
            prefixHash: sharedPrefixBundle.prefixHash,
            text: sharedPrefixBundle.text,
            includedNodeIds: sharedPrefixBundle.includedNodeIds,
          }
        : null
      if (resumeChildId !== '') {
        setReadScope(resumeChildId, writeScope)
        if (sharedBinding != null) setSharedPrefixForChild(resumeChildId, sharedBinding)
      }
      const activate = async (childId: string): Promise<Activation> => sub.startActivation({
        provider: 'spawn',
        label: 'wb-' + u.id,
        delivery: 'caller',
        signal: ac.signal,
        ...(childId === '' ? {} : { childId }),
        ...childFields,
        // 只为兼容旧宿主；新宿主把 spec.request 当普通多余字段忽略
        request: childFields,
      } as unknown)
      let act: Activation | null = null
      let lastErr: unknown = null
      for (const cid of (resumeChildId === '' ? [''] : [resumeChildId, ''])) {
        try {
          act = await activate(cid)
          break
        } catch (e) {
          lastErr = e
          if (cid !== '') {
            clearReadScope(cid)
            clearSharedPrefixForChild(cid)
            deps.log('child resume failed, spawning new', { id: u.id, childId: cid, error: e instanceof Error ? e.message : String(e) })
          }
        }
      }
      if (act == null) {
        if (resumeChildId !== '') {
          clearReadScope(resumeChildId)
          clearSharedPrefixForChild(resumeChildId)
        }
        const msg = lastErr instanceof Error ? lastErr.message : String(lastErr)
        // F-16：宿主名额满 ≠ 派工中断、更 ≠ 这节失败：
        // 只释放当前单元（回退 attempts、不写 lastReject）并 break，已派出的健康任务照常跑完结算。
        if (/ACTIVATION_LIMIT_REACHED|active child limit/i.test(msg)) {
          const now = concurrencyOf(project, deps)
          appendEvent(project, {
            kind: 'host_limit', id: u.id, runId,
            host: now.host, writing: now.writing, reviewing: now.reviewing,
          })
          deps.log('host capacity exhausted', { id: u.id, host: now.host, writing: now.writing, reviewing: now.reviewing })
          const idx = dispatched.lastIndexOf(u.id)
          if (idx >= 0) dispatched.splice(idx, 1)
          try {
            await withLock(project, () => {
              const cur = load(project).board
              const node = cur.nodes.find((n) => n.id === u.id)
              if (node == null || node.status !== 'doing') return
              node.status = u.status === 'ready' ? 'ready' : 'planned'
              if (u.phase == null) delete node.phase
              else node.phase = u.phase
              node.owner = null
              node.lease = null
              node.attempts = Math.max(0, (node.attempts ?? 1) - 1)
              save(project, cur, { actor: 'solution:driver' })
            })
          } catch { /* 释放失败不影响已派健康任务收尾 */ }
          hostLimitError = '宿主子代理名额已满（host=' + now.host + ' · 在跑写手 ' + now.writing
            + ' + 审稿 ' + now.reviewing + '）：' + u.id + ' 没派出去，不算这节失败。'
            + '把「设置 → 插件 → Subagent → 子智能体并行数量上限」调大（插件 slots.host 同步改），或等这一批结束'
          break
        }
        throw new Error('派工失败（' + u.id + ' · ' + stage + '）：' + msg
          + ' [parent=' + (anchorAgent == null ? 'null' : typeof anchorAgent) + ']')
      }
      // F-13：紧接 startActivation 立刻登记范围（同步，无 await 间隙），再落盘 childId
      const cid = String((act as unknown as { childId?: unknown }).childId ?? '')
      if (resumeChildId !== '' && cid !== resumeChildId) {
        clearReadScope(resumeChildId)
        clearSharedPrefixForChild(resumeChildId)
      }
      if (cid !== '') {
        setReadScope(cid, writeScope)
        if (sharedBinding != null) setSharedPrefixForChild(cid, sharedBinding)
        registerLiveChild(cid, {
          project,
          unitId: u.id,
          threadId: 'unit:' + u.id,
          role: 'write',
          expectedModel: childFields.agentOptions.model,
          expectedReasoningEffort: childFields.agentOptions.reasoningEffort,
          deps,
          ac,
        })
      }
      registerController(project, u.id, ac)
      try {
        if (cid !== '') {
          trackUnit(project, { id: u.id, childId: cid })
          unreserveOne(u.id)
          // 2026-11-24：记进会话台账 —— 重新生成/打回换会话后，token 统计仍要把旧会话算上
          appendSession(project, u.id, cid, 'write')
          await withLock(project, () => {
            const cur = load(project).board
            const node = cur.nodes.find((n) => n.id === u.id)
            if (node == null) return
            node.childId = cid
            save(project, cur, { actor: 'solution:driver' })
          })
        } else {
          unreserveOne(u.id)
        }
      } catch {
        unreserveOne(u.id)
      }
      jobs.push({ u, act, ac, t0: Date.now(), childId: cid })
    }
    // 派工循环结束（如中途 abort/host_limit 提前 break）：把未进入 trackUnit 的剩余占位全部释放
    if (reservedIds.size > 0) {
      releaseReserved(project, reservedIds)
      reservedIds.clear()
    }

    // F-16：并行独立结算每个已派 job（Promise.all），消除队头阻塞；各自独立超时、独立落盘与启动审稿
    const settleJob = async (job: DispatchedJob): Promise<UnitResult> => {
      let stopReason = 'timeout'
      let lastWords = ''
      // 剩余额度按**派工（spawn）时刻**算，不是"轮到 await 的这一刻"（2026-11-12 修 Bug B）。
      const wait = await awaitDispatched(job.act.result, job.t0, unitTimeoutMs)
      if (wait.ok) {
        stopReason = wait.r.stopReason
        try {
          const blocks = (wait.r as unknown as { output?: Array<{ type?: string; text?: string }> }).output ?? []
          lastWords = blocks.filter((b) => b.type === 'text' && typeof b.text === 'string').map((b) => String(b.text)).join(' ').slice(-300)
        } catch { /* 忽略 */ }
      } else {
        stopReason = wait.reason
      }
      deps.log('job await', { id: job.u.id, remainingMs: wait.remainingMs, elapsedMs: Date.now() - job.t0, timedOut: !wait.ok })
      // F-01：必须先读取单节中止标记再清除，否则 wasAborted 永远拿不到 isUnitAbortRequested=true
      // Prompt 250：同步检查 activeChildMeta.abortedBySentinel（须在 unregisterLiveChild 前读取），避免哨兵异步中止与写手返回竞态导致误结算为 done
      const wasAborted = abortedByUser
        || isAbortRequested(project)
        || isUnitAbortRequested(project, job.u.id)
        || activeChildMeta.get(job.childId)?.abortedBySentinel === true
      // F-13：超时或中止立刻调 ac.abort() 通知底层中止
      if (!wait.ok || wasAborted) {
        try { job.ac.abort() } catch { /* 忽略 */ }
      }
      let memJobEvents: readonly unknown[] | null = null
      if (job.childId !== '') {
        try { memJobEvents = getLiveSessionEvents(job.childId, deps) } catch { memJobEvents = null }
      }
      try { await job.act.dispose() } catch { /* 忽略 */ }
      untrackUnit(project, job.u.id)
      clearReadScope(job.childId)
      clearSharedPrefixForChild(job.childId)
      unregisterLiveChild(job.childId)
      unregisterController(project, job.u.id)
      clearUnitAbort(project, job.u.id)
      settledJobs.add(job.u.id)
      // 写手槽位已释放：若有满槽排队的单节任务，立即续跑
      drainPendingUnits(project)

      const elapsedMs = Date.now() - job.t0
      // 被判据卡住的原因只剩"没有东西"（缺失 / 空）；篇幅与占位词都不参与判定（2026-11-16 / 11-22 定调）。
      // 被中止的单元：不判"不合格"、也不算完成，回 planned 并把旧产物放回去（§7.3 承诺档 1）
      let v: { ok: boolean; reasons: string[]; bytes: number } = wasAborted
        ? { ok: false, reasons: ['已中止'], bytes: 0 }
        : judge(project, job.u)
      let checkFailed = false
      // 本轮到底有没有真的动过产物（mtime >= 派工时刻）。B6 用它判"没跑过"：
      // 排队超时 / 超时且一个字没写，不算单元自己的失败次数（否则一次排队就把重试预算吃掉）。
      let wroteThisRound = false
      try { wroteThisRound = statSync(join(project, String(job.u.output ?? '').replace(/\\/g, '/'))).mtimeMs >= job.t0 } catch { wroteThisRound = false }
      // 超时（含排队超时）时不能拿"旧产物"判过（v0.20.1 验收补）：返工节点的原路径上往往还留着上一版，
      // 若本轮一个字都没写（mtime 早于派工时刻），判过就是拿旧内容冒充新内容。这种情况按超时失败结算。
      if (!wait.ok && v.ok) {
        if (!wroteThisRound) {
          v = { ok: false, reasons: ['超时且本轮没有写产物（旧产物不算）：' + stopReason], bytes: v.bytes }
          deps.log('stale artifact on timeout', { id: job.u.id, stopReason })
        }
      }
      /** B6：超时且本轮没跑起来（没写产物）→ 这次不算单元自己的 attempts */
      const noRun = !wait.ok && !wroteThisRound && stopReason.startsWith(TIMEOUT_PREFIX)
      // 跨对话取材：产物里引用别的对话的路径 → 判不合格（便宜，先于完工校验）
      if (!wasAborted && v.ok) {
        const nextBytes = recalcArtifactFormulasIfNeeded(project, job.u.output, deps, job.u.id)
        if (nextBytes != null) v = { ...v, bytes: nextBytes }
        const x = crossRefOf(project, job.u, deps)
        if (!x.ok) {
          v = { ok: false, reasons: x.reasons.length > 0 ? x.reasons : ['引用了别的对话的材料'], bytes: v.bytes }
          checkFailed = true
          deps.log('cross-dialog ref blocked', { id: job.u.id, refs: x.refs.length })
        }
      }
      // 2026-11-26（配了必检、多写不拦）：取消写后审计 auditWrites 对合格节点的失败/blocked 拦截，
      // 结算只看 judge（主产物/products/figures 存在且非空）与跨对话引用检查；写手允许在项目内自由落盘多图或辅助文件。
      if (wasAborted) restorePrev(project, job.u.id, prevBackup.get(job.u.id) ?? null)
      await withLock(project, () => {
        const cur = load(project).board
        const node = cur.nodes.find((n) => n.id === job.u.id)
        if (node == null) return 0
        const attempts = node.attempts ?? 1
        if (v.ok) {
          // R9：同字节重跑要保留原确认（R2-P1-4）；先记住旧值，归档后再按 unchanged 决定。
          const prevConfirmed = node.confirmed
          const prevConfirmedVersion = node.confirmedVersion
          const prevReconfirm = node.reconfirm
          // generating --generated--> to-check --check-pass--> to-review --review-pass--> to-confirm
          // （AI审核是异步只读意见，不阻塞状态）；落板统一用 toBoardPatch。
          Object.assign(node, toBoardPatch('to-confirm'))
          node.owner = null
          node.lease = null
          node.lastReject = null
          // 基线指纹（v0.13.0）：与 settleScripted 同一口径 —— 结算成功即抄当前基线（方案 §5.5）
          copyBaseline(project, node)
          pushEvidence(node, {
            check: 'file', path: node.output, ok: true, at: new Date().toISOString(),
            note: 'solution.run ' + runId + ' · ' + v.bytes + 'B',
          })
          // 生成内容版本（v0.21.0）：判过 = 这一版内容定稿 → 归档新版本 + 挪指针；
          // 内容与当前版本相同则只留事件（"内容未变"），不新建、不改 attempt/at。
          // R5：归档前按 node.deps 抄本次读到的上游版本（n=0/sha1='' = 上游未登记版本）。
          const upstream = upstreamRefsOf(cur, node.deps ?? [])
          const arch = archiveVersion(project, node, 'ok', attempts, upstream)
          if (!arch.ok) deps.log('version archive failed', { id: node.id, error: arch.error })
          if (arch.ok) {
            appendEvent(project, {
              kind: 'unit_version', id: node.id, n: arch.n, outcome: 'ok', unchanged: arch.unchanged,
              runId, ...(arch.unchanged ? { reason: '内容未变' } : {}),
            })
          }
          const wasConfirmed = prevConfirmed === true
          if (!arch.ok || !arch.unchanged) {
            node.review = null
            job.u.review = null
          }
          if (!arch.ok) {
            node.confirmed = false
            node.reconfirm = wasConfirmed ? 'content' : 'none'
          } else if (!arch.unchanged) {
            node.confirmed = false
            node.confirmedVersion = undefined
            node.reconfirm = wasConfirmed ? 'content' : 'none'
          }
          if (arch.ok && arch.unchanged) {
            node.confirmed = prevConfirmed
            node.confirmedVersion = prevConfirmedVersion
            node.reconfirm = prevReconfirm
          } else {
            node.confirmed = false
            node.reconfirm = wasConfirmed ? 'content' : 'none'
          }
        } else if (wasAborted) {
          Object.assign(node, toBoardPatch('to-write'))
          node.owner = null
          node.lease = null
          node.attempts = Math.max(0, attempts - 1)
          // F-17：中止保留原有 lastReject（人打回理由与 prevOutput 不丢）
          // T-13：中止也可能已经写了一部分正文 → 旧意见不再代表盘上的内容
          node.review = null
          job.u.review = null
        } else {
          // B6：排队/超时但本轮实际没跑（没写产物）→ 这次不算 attempts；状态按扣后的 attempts 判。
          const effective = noRun ? Math.max(0, attempts - 1) : attempts
          if (noRun) node.attempts = effective
          // check-fail / fail --> to-write + paused（板子 blocked）；不按 attempts 自动重试。
          Object.assign(node, toBoardPatch('to-write', true))
          node.owner = null
          node.lease = null
          // 上一版产物：指向本轮派工前复制的那份副本（原件还在原位，不会被悄悄藏走）
          const prevPath = prevBackup.get(job.u.id) ?? null
          const prevBytes = prevPath != null && existsSync(prevPath) ? statSync(prevPath).size : undefined
          node.lastReject = {
            at: new Date().toISOString(), by: 'solution:driver', level: checkFailed ? 'check' : 'accept',
            reasons: [...v.reasons, 'stopReason=' + stopReason, lastWords === '' ? '' : '子代理最后说：' + lastWords].filter((x) => x !== ''),
            prevOutput: prevPath ?? undefined,
            prevBytes,
          }
          // T-13：失败轮写了一半的正文不能留着上一版的审稿结论
          node.review = null
          job.u.review = null
        }
        save(project, cur, { actor: 'solution:driver' })
        return node.attempts ?? attempts
      })
      const unitRes: UnitResult = {
        id: job.u.id,
        ok: v.ok,
        status: v.ok ? 'done' : (wasAborted ? 'planned' : 'blocked'),
        reasons: wasAborted ? ['已中止'] : v.reasons,
        bytes: v.bytes,
        elapsedMs,
      }
      appendEvent(project, { kind: 'settle', id: job.u.id, ok: v.ok, bytes: v.bytes, reasons: wasAborted ? ['已中止'] : v.reasons, runId })
      if (job.childId !== '') {
        try {
          persistSessionHistorySnapshot(projectImHistoryDir(project), {
            threadId: 'unit:' + job.u.id,
            sessionId: job.childId,
            projectDir: project,
            memoryEvents: memJobEvents,
          })
          deps.cloudDaemon?.notifyLocalProjectWrite?.(project)
        } catch { /* 快照落盘失败不影响结算主流程 */ }
      }
      // 判过就起一次只读 AI审核（不阻塞本轮：写完就返回，意见稍后落到 node.review）
      if (v.ok && !wasAborted) {
        const auditChecks: AuditCheck[] = []
        await startReview(project, board, job.u, deps, anchorAgent, sub, {
          points: [],
          selfCheck: (job.u.acceptance ?? []).map(String),
          checks: auditChecks,
          skipped: true,
          notes: notesOf(job.u.id).map((n) => n.text),
        })
      }
      deps.log('settle', { id: job.u.id, ok: v.ok, bytes: v.bytes, aborted: wasAborted, stopReason })
      return unitRes
    }
    const settled = await Promise.all(jobs.map(settleJob))
    results.push(...settled)
    if (abortedByUser) appendEvent(project, { kind: 'abort', runId, units: dispatched })
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    // T-17（2026-11-17）：**先停子代理，再回滚状态**。
    // 以前这里只把节点重置回 planned：已经起来的子代理还在写产物（孤儿写手），
    // control.ts 的 inflight 也没清 → writing 计数虚高，此后整个项目派不出工。
    // 口径对照正常收尾（上面的 dispose + untrackUnit），只多补一记 interrupt 让它别接着写。
    for (const job of jobs) {
      if (settledJobs.has(job.u.id)) continue
      try { job.ac.abort() } catch { /* 忽略 */ }
      try {
        if (sub?.interrupt != null && anchorAgent != null && job.childId !== '') {
          sub.interrupt(job.childId, { kind: 'ancestor', agent: anchorAgent })
        }
      } catch (err) {
        deps.log('interrupt on wave error failed', { id: job.u.id, error: err instanceof Error ? err.message : String(err) })
      }
      try { await job.act.dispose() } catch { /* 忽略 */ }
      untrackUnit(project, job.u.id)
      clearReadScope(job.childId)
      clearSharedPrefixForChild(job.childId)
      unregisterLiveChild(job.childId)
      unregisterController(project, job.u.id)
      clearUnitAbort(project, job.u.id)
      settledJobs.add(job.u.id)
    }
    // 已占位但没跑起来的单元要放回去，否则会永久卡在 doing
    try {
      await withLock(project, () => {
        const cur = load(project).board
        for (const id of dispatched) {
          const node = cur.nodes.find((n) => n.id === id)
          if (node == null || node.status !== 'doing') continue
          node.status = 'planned'
          node.phase = 'rework'
          node.owner = null
          node.lease = null
          // 2026-11-23：msg 自己已经带「派工失败（…）」前缀，别再加一层（面板会印成"派工失败：派工失败（…）"）
          node.lastReject = { at: new Date().toISOString(), by: 'solution:driver', level: 'accept', reasons: [msg] }
        }
        save(project, cur, { actor: 'solution:driver' })
      })
    } catch { /* 释放失败不掩盖原始错误 */ }
    appendEvent(project, { kind: 'dispatch_failed', runId, error: msg, ids: dispatched })
    return { ok: false, runId, dispatched, skipped: [], results, error: '派工中断：' + msg }
  } finally {
    // 任何异常/提前退出路径都要清理残留的同步占位，避免槽位泄漏
    if (reservedIds.size > 0) {
      releaseReserved(project, reservedIds)
      reservedIds.clear()
    }
    // 保留锚点：子代理会话靠父会话在线才可写
  }

  return {
    ok: true,
    runId,
    dispatched,
    skipped: picked.filter((p) => !dispatched.includes(p.id)).map((p) => p.id),
    results,
    ...(hostLimitError !== undefined && dispatched.length === 0 ? { error: hostLimitError } : {}),
  }
}

export interface ScopedSubagentOptions {
  label: string
  prompt: string
  readOnly: boolean
  allowReadPaths?: string[]
  writeUnit?: Unit
  outputSchema?: Record<string, unknown>
  timeoutMs?: number
}

export interface ScopedSubagentResult {
  ok: boolean
  structured?: unknown
  text?: string
  childId?: string
  error?: string
}

const IGNORED_CONTENT_BLOCK_TYPES = new Set(['thinking', 'reasoning', 'thought', 'tool_use', 'tool_result'])

function extractTextBlocks(value: unknown): string | undefined {
  if (typeof value === 'string') {
    return value.trim() !== '' ? value : undefined
  }
  if (!Array.isArray(value)) return undefined
  const parts: string[] = []
  for (const item of value) {
    if (typeof item === 'string') {
      if (item !== '') parts.push(item)
      continue
    }
    if (item == null || typeof item !== 'object') continue
    const block = item as Record<string, unknown>
    const bType = typeof block.type === 'string' ? block.type.trim().toLowerCase() : ''
    if (bType !== '' && (IGNORED_CONTENT_BLOCK_TYPES.has(bType) || bType !== 'text')) continue
    if (typeof block.text === 'string' && block.text !== '') {
      parts.push(block.text)
    } else if (typeof block.content === 'string' && block.content !== '') {
      parts.push(block.content)
    }
  }
  const joined = parts.join('\n')
  return joined.trim() !== '' ? joined : undefined
}

/**
 * 从子代理返回值（`act.result` 或 `ScopedSubagentResult`）中提取有效文本：
 * 依次兼容 `structured.text`、`string` 原始值、`text` / `output` / `finalText` / `reply` / `summary` / `content`（含 `ContentBlock[]` 拼接）。
 */
export function extractSubagentText(raw: unknown): string | undefined {
  if (raw == null) return undefined
  if (typeof raw === 'string') return raw.trim() !== '' ? raw : undefined
  if (Array.isArray(raw)) return extractTextBlocks(raw)
  if (typeof raw !== 'object') return undefined
  const rec = raw as Record<string, unknown>
  const structured = rec.structured
  if (structured != null) {
    if (typeof structured === 'string' && structured.trim() !== '') return structured
    if (typeof structured === 'object' && !Array.isArray(structured)) {
      const fromStructured = extractTextBlocks((structured as Record<string, unknown>).text)
      if (fromStructured !== undefined) return fromStructured
    }
  }
  for (const key of ['text', 'output', 'finalText', 'reply', 'summary', 'content'] as const) {
    const extracted = extractTextBlocks(rec[key])
    if (extracted !== undefined) return extracted
  }
  return undefined
}

/**
 * 受控辅助子代理通道（供意见修订中心拆解 / 现状诊断 / 定向最小改动修订复用）。
 * 严格复用 ensureAnchor、subagents.startActivation、setReadScope/clearReadScope、超时中止与 dispose。
 */
export async function runScopedSubagent(
  project: string,
  board: Board,
  deps: DriverDeps,
  opts: ScopedSubagentOptions,
): Promise<ScopedSubagentResult> {
  const sub = deps.resolve('subagents') as { startActivation?(spec: unknown): Promise<Activation> } | undefined
  if (sub == null || typeof sub.startActivation !== 'function') {
    return { ok: false, error: '缺少 subagents 服务（宿主未提供）' }
  }
  const runId = 'aux-' + randomUUID().slice(0, 8)
  const ensured = await ensureAnchor(project, board, deps, runId)
  if (!ensured.ok) {
    return { ok: false, error: '建立锚点会话失败：' + ensured.error }
  }

  const readFiles = (opts.allowReadPaths ?? [])
    .map((p) => String(p ?? '').trim())
    .filter((p) => p !== '')
  const scope = opts.readOnly || opts.writeUnit == null
    ? {
        project,
        unitId: opts.label,
        spec: {
          must: { materials: [], upstreams: [] },
          readRoots: [],
          readFiles,
          writeRoots: [],
          writeFiles: [],
          writeDenyRoots: [],
          skills: [],
          readOnly: true,
          denyText: '只读模式仅允许读取指定的意见原件或关联节点产物',
        },
      }
    : buildReadScope({
        project,
        unit: opts.writeUnit,
        nodes: board.nodes,
        materials: readFiles,
        redo: true,
        includeUpstreams: true,
        readOnly: false,
      })

  const preset = opts.readOnly && deps.reviewerPreset != null && deps.reviewerPreset !== ''
    ? deps.reviewerPreset
    : deps.agentPreset
  const fields: Record<string, unknown> = {
    parent: ensured.anchorAgent,
    agentPreset: preset,
    agentOptions: await resolveAgentOptionsOf(deps, opts.writeUnit ?? null),
    cwd: project,
    prompt: [{ type: 'text', text: opts.prompt }],
  }
  if (opts.outputSchema != null) fields.outputSchema = opts.outputSchema

  const ac = new AbortController()
  let act: Activation | null = null
  let childId = ''
  try {
    act = await sub.startActivation({
      provider: 'spawn',
      label: opts.label,
      delivery: 'caller',
      signal: ac.signal,
      ...fields,
      request: fields,
    } as unknown)
    childId = String((act as unknown as { childId?: unknown }).childId ?? '')
    if (childId !== '') {
      setReadScope(childId, scope)
      if (opts.writeUnit != null) {
        appendSession(project, opts.writeUnit.id, childId, opts.readOnly ? 'review' : 'write')
      }
    }
    const timeoutMs = Math.min(Math.max(30000, opts.timeoutMs ?? deps.maxUnitMs), Math.max(deps.maxUnitMs, 240000))
    const raw = await withTimeout(act.result, timeoutMs)
    const rec = raw != null && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
    const structured = rec.structured ?? undefined
    const text = extractSubagentText(raw)
    if (text == null && structured == null) {
      deps.log('scoped subagent returned no text', {
        label: opts.label,
        keys: Object.keys(rec),
      })
    }
    return { ok: true, structured, text, ...(childId !== '' ? { childId } : {}) }
  } catch (e) {
    try { ac.abort() } catch { /* 忽略 */ }
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  } finally {
    if (childId !== '') clearReadScope(childId)
    if (act != null) {
      try { await act.dispose() } catch { /* 忽略 */ }
    }
  }
}

/* ============================================================================
 * Prompt 174：实时运行态追踪、熔断哨兵、steer 实时纠偏与 IM 会话桥接
 * ============================================================================ */

export interface LiveProgressAlert {
  category: DiagCategory
  label?: '[工作台/沙箱]' | '[取材闸门/配置]' | '[模型/网络]'
  code: string
  summary: string
  detail?: string
  at: string
  shouldAbort?: boolean
  toolName?: string
  step?: number
}

export interface LiveProgressEntry {
  step: number
  toolCalls?: number
  phaseText: string
  lastTool: string
  updatedAt: number
  inputTokens: number
  cachedTokens: number
  cacheWriteTokens?: number
  outputTokens: number
  contextTokens?: number
  cost?: number
  tokPerSec: number
  turns?: number
  model?: string
  reasoningEffort?: string
  alert?: LiveProgressAlert
}

/** 纯内存实时运行态表（零磁盘轮询）：childId → 当前步数 / 阶段提示 / 用量 / 熔断告警 */
export const liveProgressByChild = new Map<string, LiveProgressEntry>()

interface ActiveChildMeta {
  project: string
  unitId?: string
  threadId: string
  role: 'write' | 'review' | 'idea'
  expectedModel?: string
  expectedReasoningEffort?: string
  deps: DriverDeps
  ac?: AbortController
  readscopeDenials: number
  consecutiveToolErrors: number
  lastErrorTool: string
  lastStepStartMs: number
  totalGenMs: number
  totalGenOut: number
  abortedBySentinel?: boolean
}

const activeChildMeta = new Map<string, ActiveChildMeta>()
const unitAlertByKey = new Map<string, LiveProgressAlert>()
const liveProgressStamp = new Map<string, number>()

export interface ImPushEvent {
  type: 'progress' | 'alert' | 'message' | 'thread_updated' | 'done'
  project: string
  threadId?: string
  unitId?: string
  childId?: string
  sessionId?: string
  aborted?: boolean
  step?: number
  phaseText?: string
  livePhase?: string
  alert?: LiveProgressAlert
  status?: 'sending' | 'delta' | 'done' | 'error'
  boardChanged?: boolean
  message?: ChatMessageItem
  error?: string
  updatedAt: number
}

const imListeners = new Map<string, Set<(ev: ImPushEvent) => void>>()
const imPendingMessages = new Map<string, ChatMessageItem[]>()
const imAgentHandles = new Map<string, { agent: unknown; dispose?: () => Promise<void> }>()
const imActiveSessions = new Set<string>()
const imAbortedSessions = new Set<string>()
const imSessionErrors = new Map<string, string>()

/** 供 `/im/messages` 读取会话最近一次异步调用失败原因（下次重新发送时自动清空） */
export function getImSessionError(sessionId: string): string {
  const sid = sessionId.trim()
  return sid === '' ? '' : (imSessionErrors.get(sid) ?? '')
}

/** 清空会话最近一次内存错误记录 */
export function clearImSessionError(sessionId: string): void {
  const sid = sessionId.trim()
  if (sid !== '') imSessionErrors.delete(sid)
}

/**
 * Prompt 183：优先从内存活跃 Agent 的 `session.events` 读取实时事件流（零磁盘刷盘延迟）：
 * 依次检查 `imAgentHandles` 与宿主 `agents.get(sid)`。
 */
export function getLiveSessionEvents(
  sessionId: string,
  deps?: Pick<DriverDeps, 'resolve'>,
): readonly unknown[] | null {
  const sid = sessionId.trim()
  if (sid === '') return null
  const readEventsFromAgent = (raw: unknown): readonly unknown[] | null => {
    if (raw == null || typeof raw !== 'object') return null
    const ag = (agentOfHandle(raw) ?? raw) as { session?: { events?: unknown } }
    const evs = ag?.session?.events
    return Array.isArray(evs) ? evs : null
  }
  const handle = imAgentHandles.get(sid)
  if (handle != null) {
    const evs = readEventsFromAgent(handle.agent)
    if (evs != null) return evs
  }
  if (deps != null && typeof deps.resolve === 'function') {
    try {
      const agents = deps.resolve('agents') as { get?(id: string): unknown } | undefined
      if (agents != null && typeof agents.get === 'function') {
        const evs = readEventsFromAgent(agents.get(sid))
        if (evs != null) return evs
      }
    } catch { /* 静默降级 */ }
  }
  return null
}

export type DshUserContentBlock =
  | Readonly<{ type: 'text'; text: string }>
  | Readonly<{ type: 'image' | 'file'; attachment: unknown }>

/** 构造符合 DSH `@deepseek-ai/dsh-llm` 契约的不可变标准 `UserMessage` 对象（支持可选多模态附件块） */
export function buildDshUserMessage(
  text: string,
  kind: 'user' | 'plugin' = 'user',
  extraBlocks?: readonly AttachBlock[],
): Readonly<{
  id: string
  role: 'user'
  content: readonly DshUserContentBlock[]
  source: Readonly<{ kind: 'user' }> | Readonly<{ kind: 'plugin'; plugin: 'dsh-plugin-solution' }>
}> {
  const blocks: DshUserContentBlock[] = [Object.freeze({ type: 'text' as const, text })]
  if (extraBlocks != null && extraBlocks.length > 0) {
    for (const b of extraBlocks) {
      if (b != null && (b.type === 'image' || b.type === 'file')) {
        blocks.push(Object.freeze({ type: b.type, attachment: b.attachment }))
      }
    }
  }
  return Object.freeze({
    id: randomUUID(),
    role: 'user' as const,
    content: Object.freeze(blocks),
    source: kind === 'plugin'
      ? Object.freeze({ kind: 'plugin' as const, plugin: 'dsh-plugin-solution' as const })
      : Object.freeze({ kind: 'user' as const }),
  })
}

function hasPathTraversalSegment(raw: string): boolean {
  if (raw.includes('\0')) return true
  return raw.split(/[\\/]/).some((seg) => seg === '..')
}

function isStrictlyWithinRoot(rootDir: string, targetAbs: string): boolean {
  const rootNorm = resolve(rootDir)
  const targetNorm = resolve(targetAbs)
  const rel = relative(rootNorm, targetNorm)
  if (rel === '' || rel === '.' || rel === '..' || rel.startsWith('..' + sep) || rel.startsWith('../') || rel.startsWith('..\\') || isAbsolute(rel)) {
    return false
  }
  try {
    const realRoot = realpathSync(rootNorm)
    const realTarget = realpathSync(targetNorm)
    const realRel = relative(realRoot, realTarget)
    if (realRel === '' || realRel === '.' || realRel === '..' || realRel.startsWith('..' + sep) || realRel.startsWith('../') || realRel.startsWith('..\\') || isAbsolute(realRel)) {
      return false
    }
  } catch {
    return false
  }
  return true
}

/** 按 IM 作用域安全定位已上传图片附件的真实绝对路径（严格限定在白名单根目录内，防路径穿越与符号链接逃逸） */
function resolveStagedImImageAbs(
  raw: string,
  scope: { isHome: boolean; project: string; uploadsDir?: string },
): string | null {
  const trimmed = String(raw ?? '').trim()
  if (trimmed === '' || trimmed.startsWith('\\\\') || trimmed.startsWith('//') || hasPathTraversalSegment(trimmed)) {
    return null
  }
  const checkFile = (rootDir: string, abs: string): string | null => {
    if (!existsSync(abs)) return null
    if (!isStrictlyWithinRoot(rootDir, abs)) return null
    try {
      return statSync(abs).isFile() ? abs : null
    } catch {
      return null
    }
  }
  if (scope.isHome) {
    const uploadsRoot = String(scope.uploadsDir ?? '').trim()
    if (uploadsRoot === '' || !existsSync(uploadsRoot)) return null
    const rootDir = resolve(uploadsRoot)
    if (isAbsolute(trimmed) || /^[A-Za-z]:[\\/]/.test(trimmed)) {
      return checkFile(rootDir, resolve(trimmed))
    }
    let rel = trimmed.replace(/\\/g, '/').replace(/^\.\//, '')
    if (rel.startsWith('home-im-uploads/')) rel = rel.slice('home-im-uploads/'.length)
    if (rel === '' || hasPathTraversalSegment(rel)) return null
    return checkFile(rootDir, resolve(rootDir, rel))
  }
  const matRoot = resolve(libraryDir(scope.project))
  if (!existsSync(matRoot)) return null
  if (isAbsolute(trimmed) || /^[A-Za-z]:[\\/]/.test(trimmed)) {
    return checkFile(matRoot, resolve(trimmed))
  }
  let rel = trimmed.replace(/\\/g, '/').replace(/^\.\//, '')
  if (rel.startsWith('素材库/')) rel = rel.slice('素材库/'.length)
  if (rel === '' || hasPathTraversalSegment(rel)) return null
  const direct = checkFile(matRoot, resolve(matRoot, rel))
  if (direct != null) return direct
  if (!rel.includes('/')) {
    const imHit = checkFile(matRoot, resolve(matRoot, '_im', rel))
    if (imHit != null) return imHit
    try {
      const subdirs = readdirSync(matRoot, { withFileTypes: true })
        .filter((d) => d.isDirectory() && d.name !== '_im' && !d.name.startsWith('.'))
        .sort((a, b) => a.name.localeCompare(b.name))
      for (const sub of subdirs) {
        const subHit = checkFile(matRoot, resolve(matRoot, sub.name, rel))
        if (subHit != null) return subHit
      }
    } catch { /* 忽略子目录枚举失败 */ }
  }
  return null
}

/**
 * 安全探测目标模型是否显式声明不支持图像输入（通过 `llm.resolveModelInfo`）：
 * 仅当模型元数据显式列出 `inputModalities` 且不含 `'image'`（或 `supportsImages === false` / `vision === false`）时返回 false；
 * 探测不到、超时、报错或字段缺失时默认返回 true（尝试附带原图）。
 */
async function probeModelSupportsImage(deps: DriverDeps, provider: string, model: string): Promise<boolean> {
  const llm = deps.resolve('llm') as {
    resolveModelInfo?: (provider: string, model: string) => Promise<unknown> | unknown
  } | undefined
  if (llm == null || typeof llm.resolveModelInfo !== 'function') return true
  let info: unknown
  try {
    info = await new Promise<unknown>((resolveP, rejectP) => {
      let done = false
      const t = setTimeout(() => {
        if (!done) { done = true; rejectP(new Error('resolveModelInfo timeout')) }
      }, 2000)
      Promise.resolve()
        .then(() => llm.resolveModelInfo!(provider, model))
        .then(
          (v) => { if (!done) { done = true; clearTimeout(t); resolveP(v) } },
          (e) => { if (!done) { done = true; clearTimeout(t); rejectP(e) } },
        )
    })
  } catch {
    return true
  }
  if (info == null || typeof info !== 'object') return true
  const rec = info as { inputModalities?: unknown; supportsImages?: unknown; vision?: unknown }
  if (rec.supportsImages === false || rec.vision === false) return false
  if (Array.isArray(rec.inputModalities)) {
    return rec.inputModalities.some((m) => typeof m === 'string' && m.trim().toLowerCase() === 'image')
  }
  return true
}

/** 识别宿主或模型接口因不支持多模态图像块而抛出的错误 */
function isImageUnsupportedError(err: unknown): boolean {
  const parts: string[] = []
  let cur: unknown = err
  for (let depth = 0; depth < 3 && cur != null; depth += 1) {
    if (typeof cur === 'string') {
      parts.push(cur)
      break
    }
    if (typeof cur === 'object') {
      const rec = cur as { code?: unknown; message?: unknown; cause?: unknown }
      if (typeof rec.code === 'string') parts.push(rec.code)
      if (typeof rec.message === 'string') parts.push(rec.message)
      cur = rec.cause
    } else {
      break
    }
  }
  const combined = parts.join(' ').toLowerCase()
  if (combined === '') return false
  const mentionsImage = /\b(image|images|vision|multimodal|modalit(?:y|ies)|image_url|input_image)\b/.test(combined)
    || /图像|图片|视觉|多模态/.test(combined)
  if (!mentionsImage) return false
  return /\b(unsupport|not\s+support|does\s+not\s+support|cannot|invalid|reject|disallow|forbid|not\s+allow|only\s+text|text[- ]only)\b/.test(combined)
    || /不支持|不允许|拒绝|仅支持文本|无法处理/.test(combined)
}

/** 识别真实 DSH Agent（具备 `session` / `whenIdle` / `inject` 特征），仅对无这些特征的极简单测 stub 回退裸字符串 */
function isRealDshAgent(agent: unknown): boolean {
  if (agent == null || typeof agent !== 'object') return false
  const a = agent as Record<string, unknown>
  return (a.session != null && typeof a.session === 'object')
    || typeof a.whenIdle === 'function'
    || typeof a.inject === 'function'
}

const unitAlertKey = (project: string, unitId: string): string => projectKey(project) + '::' + unitId

function bumpLiveStamp(project: string): void {
  const pk = projectKey(project)
  liveProgressStamp.set(pk, (liveProgressStamp.get(pk) ?? 0) + 1)
}

/** 供 /state 缓存键读取某项目的实时进展版本号（无进展变化为 0） */
export function liveStampOf(project: string): number {
  return liveProgressStamp.get(projectKey(project)) ?? 0
}

/** 订阅某项目的 IM 轻量推送事件（SSE 端点使用）；返回取消订阅函数 */
export function subscribeImEvents(project: string, listener: (ev: ImPushEvent) => void): () => void {
  const pk = projectKey(project)
  let set = imListeners.get(pk)
  if (set == null) {
    set = new Set()
    imListeners.set(pk, set)
  }
  set.add(listener)
  return () => {
    const cur = imListeners.get(pk)
    if (cur == null) return
    cur.delete(listener)
    if (cur.size === 0) imListeners.delete(pk)
  }
}

/** 向当前项目的所有 IM SSE 订阅者广播轻量事件 */
export function emitImEvent(project: string, ev: Omit<ImPushEvent, 'project' | 'updatedAt'> & { updatedAt?: number }): void {
  const pk = projectKey(project)
  const set = imListeners.get(pk)
  if (set == null || set.size === 0) return
  const payload: ImPushEvent = { ...ev, project, updatedAt: ev.updatedAt ?? Date.now() }
  for (const fn of [...set]) {
    try { fn(payload) } catch { /* 单订阅者异常不影响其他连接 */ }
  }
}

function registerLiveChild(
  childId: string,
  meta: Omit<ActiveChildMeta, 'readscopeDenials' | 'consecutiveToolErrors' | 'lastErrorTool' | 'lastStepStartMs' | 'totalGenMs' | 'totalGenOut'>,
): void {
  const cid = childId.trim()
  if (cid === '') return
  activeChildMeta.set(cid, {
    ...meta,
    readscopeDenials: 0,
    consecutiveToolErrors: 0,
    lastErrorTool: '',
    lastStepStartMs: Date.now(),
    totalGenMs: 0,
    totalGenOut: 0,
  })
  if (meta.unitId != null && meta.unitId !== '' && meta.role === 'write') {
    unitAlertByKey.delete(unitAlertKey(meta.project, meta.unitId))
  }
  const now = Date.now()
  liveProgressByChild.set(cid, {
    step: 0,
    toolCalls: 0,
    phaseText: meta.role === 'review' ? '正在启动审稿' : meta.role === 'idea' ? '正在思考…' : '正在准备执行',
    lastTool: '',
    updatedAt: now,
    inputTokens: 0,
    cachedTokens: 0,
    outputTokens: 0,
    tokPerSec: 0,
    turns: 1,
    ...(meta.expectedModel != null && meta.expectedModel !== '' ? { model: meta.expectedModel } : {}),
    ...(meta.expectedReasoningEffort != null && meta.expectedReasoningEffort !== '' ? { reasoningEffort: meta.expectedReasoningEffort } : {}),
  })
  bumpLiveStamp(meta.project)
  emitImEvent(meta.project, {
    type: 'progress',
    threadId: meta.threadId,
    ...(meta.unitId != null ? { unitId: meta.unitId } : {}),
    childId: cid,
    step: 0,
    phaseText: meta.role === 'review' ? '正在启动审稿' : '正在准备执行',
    livePhase: meta.role === 'review' ? '正在启动审稿' : '正在准备执行',
    updatedAt: now,
  })
}

function unregisterLiveChild(childId: string): void {
  const cid = childId.trim()
  if (cid === '') return
  const meta = activeChildMeta.get(cid)
  activeChildMeta.delete(cid)
  const entry = liveProgressByChild.get(cid)
  // 无熔断告警时清掉运行态，避免已结束节点继续展示旧步骤；有告警时保留供界面诊断查看
  if (entry != null && entry.alert == null) {
    liveProgressByChild.delete(cid)
  }
  if (meta != null) {
    bumpLiveStamp(meta.project)
    emitImEvent(meta.project, {
      type: 'thread_updated',
      threadId: meta.threadId,
      ...(meta.unitId != null ? { unitId: meta.unitId } : {}),
      childId: cid,
    })
  }
}

export function getLiveProgress(childId: string | null | undefined): LiveProgressEntry | null {
  const cid = String(childId ?? '').trim()
  if (cid === '') return null
  return liveProgressByChild.get(cid) ?? null
}

export function getUnitLiveProgress(project: string, unitId: string, childId?: string | null): LiveProgressEntry | null {
  const live = inflight(project).find((x) => x.id === unitId)
  if (live != null) {
    const e = liveProgressByChild.get(live.childId)
    if (e != null) return e
  }
  const cid = String(childId ?? '').trim()
  if (cid !== '') {
    const e = liveProgressByChild.get(cid)
    if (e != null && (activeChildMeta.has(cid) || e.alert != null)) return e
  }
  return null
}

export function getUnitAlert(project: string, unitId: string, childId?: string | null): LiveProgressAlert | null {
  const stored = unitAlertByKey.get(unitAlertKey(project, unitId))
  if (stored != null) return stored
  const cid = String(childId ?? '').trim()
  if (cid !== '') {
    const e = liveProgressByChild.get(cid)
    if (e?.alert != null) return e.alert
  }
  return null
}

export function clearUnitAlert(project: string, unitId: string): void {
  unitAlertByKey.delete(unitAlertKey(project, unitId))
  const pk = projectKey(project)
  for (const [cid, entry] of liveProgressByChild) {
    if (entry.alert == null) continue
    const meta = activeChildMeta.get(cid)
    if (meta != null && projectKey(meta.project) === pk && meta.unitId === unitId) {
      delete entry.alert
    }
  }
  bumpLiveStamp(project)
  emitImEvent(project, { type: 'thread_updated', threadId: 'unit:' + unitId, unitId })
}

export function getProjectAnomalyCount(project: string): number {
  const prefix = projectKey(project) + '::'
  let count = 0
  for (const k of unitAlertByKey.keys()) {
    if (k.startsWith(prefix)) count += 1
  }
  return count
}

export function isImSessionBusy(sessionId: string): boolean {
  return sessionId !== '' && imActiveSessions.has(sessionId)
}

export function getImPendingMessages(sessionOrThreadKey: string): ChatMessageItem[] {
  const list = imPendingMessages.get(sessionOrThreadKey)
  return list == null ? [] : list.map((m) => ({ ...m }))
}

function pushImPendingMessage(key: string, msg: ChatMessageItem): void {
  if (key === '') return
  const list = imPendingMessages.get(key) ?? []
  list.push(msg)
  if (list.length > 60) list.splice(0, list.length - 60)
  imPendingMessages.set(key, list)
}

/** 清理已在持久化会话事件流中落盘的 pending 条目，避免消息在顶部/底部重复出现 */
function pruneImPendingMessages(key: string, persistedMessages: readonly ChatMessageItem[]): void {
  if (key === '' || persistedMessages.length === 0) return
  const list = imPendingMessages.get(key)
  if (list == null || list.length === 0) return
  const next = list.filter((pm) => !persistedMessages.some((m) => isSameChatMessage(m, pm)))
  if (next.length === 0) imPendingMessages.delete(key)
  else imPendingMessages.set(key, next)
}

function applyAlertToChild(cid: string, meta: ActiveChildMeta, entry: LiveProgressEntry, alert: DiagAlert): void {
  const la: LiveProgressAlert = {
    category: alert.category,
    label: alert.label,
    code: alert.code,
    summary: alert.summary,
    ...(alert.detail != null ? { detail: alert.detail } : {}),
    at: alert.at,
    shouldAbort: alert.shouldAbort,
    ...(alert.toolName != null ? { toolName: alert.toolName } : {}),
    ...(alert.step != null ? { step: alert.step } : {}),
  }
  // 已有高危熔断告警时，不被低优先级提示覆盖
  if (entry.alert == null || !entry.alert.shouldAbort || la.shouldAbort) {
    entry.alert = la
  }
  if (meta.unitId != null && meta.unitId !== '') {
    const prev = unitAlertByKey.get(unitAlertKey(meta.project, meta.unitId))
    if (prev == null || !prev.shouldAbort || la.shouldAbort) {
      unitAlertByKey.set(unitAlertKey(meta.project, meta.unitId), la)
    }
  }
  bumpLiveStamp(meta.project)
  emitImEvent(meta.project, {
    type: 'alert',
    threadId: meta.threadId,
    ...(meta.unitId != null ? { unitId: meta.unitId } : {}),
    childId: cid,
    alert: la,
  })

  // [工作台/沙箱] 高危异常：立即调用既有中止逻辑打断子代理，避免继续空转烧 Token
  if (alert.shouldAbort && !meta.abortedBySentinel) {
    meta.abortedBySentinel = true
    appendEvent(meta.project, {
      kind: 'sentinel_abort',
      id: meta.unitId ?? '',
      childId: cid,
      category: alert.category,
      code: alert.code,
      summary: alert.summary,
    })
    meta.deps.log('sentinel circuit-breaker aborted child', {
      childId: cid,
      unitId: meta.unitId ?? '',
      code: alert.code,
      category: alert.category,
    })
    if (meta.role === 'write' && meta.unitId != null && meta.unitId !== '') {
      void abortUnit(meta.project, meta.unitId, meta.deps).catch(() => { /* 静默兜底 */ })
    } else {
      try { meta.ac?.abort() } catch { /* ignore */ }
      try {
        const sub = meta.deps.resolve('subagents') as { interrupt?: (id: string, authority: unknown) => void } | undefined
        const anchorAgent = agentOfHandle(anchors.get(projectKey(meta.project))?.handle ?? null)
        if (sub?.interrupt != null && anchorAgent != null) {
          sub.interrupt(cid, { kind: 'ancestor', agent: anchorAgent })
        }
      } catch { /* ignore */ }
    }
  }
}

function extractTextFromUnknown(raw: unknown): string {
  if (typeof raw === 'string') return raw
  if (raw == null || typeof raw !== 'object') return ''
  if (Array.isArray(raw)) {
    return raw
      .map((item) => {
        if (typeof item === 'string') return item
        if (item != null && typeof item === 'object' && typeof (item as { text?: unknown }).text === 'string') {
          return String((item as { text: string }).text)
        }
        return ''
      })
      .filter(Boolean)
      .join('\n')
  }
  const o = raw as Record<string, unknown>
  if (typeof o.text === 'string') return o.text
  if (typeof o.error === 'string') return o.error
  if (o.content != null) return extractTextFromUnknown(o.content)
  if (o.message != null) return extractTextFromUnknown(o.message)
  if (o.result != null) return extractTextFromUnknown(o.result)
  return ''
}

function resolveChildIdFromHostEvent(ev: Record<string, unknown>): string {
  const candidates = [
    ev.sessionId,
    ev.childId,
    ev.agentId,
    (ev.agent as { id?: unknown } | undefined)?.id,
    (ev.session as { id?: unknown } | undefined)?.id,
    (ev.context as { sessionId?: unknown; agentId?: unknown } | undefined)?.sessionId,
    (ev.context as { sessionId?: unknown; agentId?: unknown } | undefined)?.agentId,
  ]
  for (const c of candidates) {
    if (typeof c === 'string' && c.trim() !== '') return c.trim()
  }
  return ''
}

/** 供 index.ts `tools.guard` 在取材闸门拦截时即时累计 readscope 拦截次数 */
export function recordReadscopeDenial(childId: string, toolName: string, reason: string): void {
  const cid = childId.trim()
  if (cid === '') return
  const meta = activeChildMeta.get(cid)
  if (meta == null) return
  meta.readscopeDenials += 1
  const now = Date.now()
  const entry = liveProgressByChild.get(cid) ?? {
    step: 0, phaseText: toolPhaseLabel(toolName), lastTool: toolName, updatedAt: now,
    inputTokens: 0, cachedTokens: 0, outputTokens: 0, tokPerSec: 0,
  }
  entry.lastTool = toolName
  entry.updatedAt = now
  liveProgressByChild.set(cid, entry)
  const alert = inspectToolResultAnomaly({
    toolName,
    resultText: reason,
    isError: true,
    step: entry.step || undefined,
    projectDir: meta.project,
    readscopeDenials: meta.readscopeDenials,
    at: now,
  })
  if (alert != null) applyAlertToChild(cid, meta, entry, alert)
}

/** 供 index.ts 订阅宿主 `tools/result` 事件时更新实时状态并执行熔断哨兵检查 */
export function recordHostToolResult(raw: unknown): void {
  if (raw == null || typeof raw !== 'object') return
  const ev = raw as Record<string, unknown>
  const cid = resolveChildIdFromHostEvent(ev)
  if (cid === '') return
  const meta = activeChildMeta.get(cid)
  if (meta == null) return

  const toolName = String(ev.name ?? ev.toolName ?? (ev.tool as { name?: unknown } | undefined)?.name ?? '').trim()
  const msgObj = ev.message != null && typeof ev.message === 'object' ? ev.message as Record<string, unknown> : undefined
  const resObj = ev.result != null && typeof ev.result === 'object' ? ev.result as Record<string, unknown> : undefined
  const isError = ev.isError === true
    || ev.ok === false
    || msgObj?.isError === true
    || msgObj?.ok === false
    || resObj?.isError === true
    || resObj?.ok === false
  const rawCode = ev.errorCode ?? msgObj?.errorCode ?? resObj?.errorCode ?? (isError ? (ev.code ?? resObj?.code) : undefined)
  const rawCodeStr = typeof rawCode === 'string' ? rawCode.trim() : ''
  const errorCode = rawCodeStr !== '' && rawCodeStr !== '0' && rawCodeStr.toUpperCase() !== 'OK' ? rawCodeStr : ''
  const resultText = extractTextFromUnknown(ev.result ?? ev.message ?? ev.output ?? ev.content ?? ev.error)
  const cwd = String(
    ev.cwd
    ?? (ev.meta as { cwd?: unknown } | undefined)?.cwd
    ?? (ev.agent as { cwd?: unknown } | undefined)?.cwd
    ?? '',
  ).trim()

  const now = Date.now()
  const entry = liveProgressByChild.get(cid) ?? {
    step: 0, toolCalls: 0, phaseText: '正在处理任务', lastTool: '', updatedAt: now,
    inputTokens: 0, cachedTokens: 0, outputTokens: 0, tokPerSec: 0,
  }
  if (toolName !== '') {
    entry.lastTool = toolName
    entry.phaseText = toolPhaseLabel(toolName)
  }
  entry.toolCalls = (entry.toolCalls ?? 0) + 1
  if (entry.step < entry.toolCalls) entry.step = entry.toolCalls
  const displayStep = Math.max(entry.step, entry.toolCalls)
  entry.updatedAt = now
  liveProgressByChild.set(cid, entry)

  if (isError && isReadscopeDenialText(resultText)) {
    meta.readscopeDenials += 1
  } else if (!isError) {
    meta.readscopeDenials = 0
  }

  if (isError) {
    if (toolName !== '' && toolName === meta.lastErrorTool) meta.consecutiveToolErrors += 1
    else {
      meta.lastErrorTool = toolName
      meta.consecutiveToolErrors = 1
    }
  } else {
    meta.consecutiveToolErrors = 0
    meta.lastErrorTool = ''
  }

  bumpLiveStamp(meta.project)
  emitImEvent(meta.project, {
    type: 'progress',
    threadId: meta.threadId,
    ...(meta.unitId != null ? { unitId: meta.unitId } : {}),
    childId: cid,
    step: displayStep,
    phaseText: entry.phaseText,
    livePhase: formatLivePhase(displayStep, entry.phaseText),
    updatedAt: now,
  })

  const alert = inspectToolResultAnomaly({
    toolName,
    resultText,
    isError,
    errorCode,
    step: entry.step,
    cwd: cwd || undefined,
    projectDir: meta.project,
    readscopeDenials: meta.readscopeDenials,
    consecutiveToolErrors: meta.consecutiveToolErrors,
    at: now,
  })
  if (alert != null) applyAlertToChild(cid, meta, entry, alert)
}

/** 供 index.ts 订阅宿主 `session/event` 事件时更新实时步数、阶段、用量与配置哨兵 */
export function recordHostSessionEvent(raw: unknown): void {
  if (raw == null || typeof raw !== 'object') return
  const outer = raw as Record<string, unknown>
  const inner = (outer.event != null && typeof outer.event === 'object' ? outer.event : outer) as Record<string, unknown>
  const cid = resolveChildIdFromHostEvent(outer) || resolveChildIdFromHostEvent(inner)
  if (cid === '') return
  const meta = activeChildMeta.get(cid)
  if (meta == null) return

  const type = typeof inner.type === 'string' ? inner.type : ''
  const data = (inner.data != null && typeof inner.data === 'object' ? inner.data : {}) as Record<string, unknown>
  const now = Date.now()
  const entry = liveProgressByChild.get(cid) ?? {
    step: 0, phaseText: '正在处理任务', lastTool: '', updatedAt: now,
    inputTokens: 0, cachedTokens: 0, outputTokens: 0, tokPerSec: 0,
  }

  let changed = false

  if (type === 'turn/start') {
    const t = typeof data.turn === 'number' && Number.isFinite(data.turn) ? Math.floor(data.turn) : ((entry.turns ?? 0) + 1)
    entry.turns = t
    entry.updatedAt = now
    changed = true
  } else if (type === 'step/start') {
    const s = typeof data.step === 'number' && Number.isFinite(data.step) ? Math.floor(data.step) : (entry.step + 1)
    entry.step = Math.max(entry.step + 1, s)
    meta.lastStepStartMs = now
    entry.updatedAt = now
    changed = true
    const spinAlert = inspectToolResultAnomaly({ step: entry.step, projectDir: meta.project, at: now })
    if (spinAlert != null) applyAlertToChild(cid, meta, entry, spinAlert)
  } else if (type === 'tool/call') {
    const name = typeof data.name === 'string' ? data.name.trim() : ''
    if (name !== '') {
      entry.lastTool = name
      entry.phaseText = toolPhaseLabel(name)
      entry.updatedAt = now
      changed = true
    }
  } else if (type === 'tool/result') {
    const msg = (data.message != null && typeof data.message === 'object' ? data.message : data) as Record<string, unknown>
    recordHostToolResult({
      sessionId: cid,
      name: data.name ?? entry.lastTool,
      isError: msg.isError === true || data.isError === true || msg.ok === false || data.ok === false,
      errorCode: msg.errorCode ?? data.errorCode,
      result: msg.content ?? data.text ?? data.error,
      cwd: (data.meta as { cwd?: unknown } | undefined)?.cwd,
    })
    return
  } else if (type === 'request/header') {
    const cfg = (data.header as { config?: { model?: unknown; reasoningEffort?: unknown } } | undefined)?.config
    const actModel = typeof cfg?.model === 'string' ? cfg.model.trim() : ''
    const actEffort = typeof cfg?.reasoningEffort === 'string' ? cfg.reasoningEffort.trim() : ''
    if (actModel !== '') entry.model = actModel
    if (actEffort !== '') entry.reasoningEffort = actEffort
    const mismatch = inspectToolResultAnomaly({
      expectedModel: meta.expectedModel,
      actualModel: actModel || undefined,
      expectedReasoningEffort: meta.expectedReasoningEffort,
      actualReasoningEffort: actEffort || undefined,
      step: entry.step || undefined,
      at: now,
    })
    if (mismatch != null) applyAlertToChild(cid, meta, entry, mismatch)
    entry.updatedAt = now
    changed = true
  } else if (type === 'assistant/chunk') {
    if (now - entry.updatedAt >= 400) {
      if (entry.lastTool === '') entry.phaseText = '正在生成回复'
      entry.updatedAt = now
      const displayStep = Math.max(entry.step, entry.toolCalls ?? 0)
      liveProgressByChild.set(cid, entry)
      emitImEvent(meta.project, {
        type: 'progress',
        threadId: meta.threadId,
        ...(meta.unitId != null ? { unitId: meta.unitId } : {}),
        childId: cid,
        sessionId: cid,
        step: displayStep,
        phaseText: entry.phaseText,
        livePhase: formatLivePhase(displayStep, entry.phaseText),
        status: 'delta',
      })
    }
    return
  } else if (type === 'user/message') {
    try {
      const ext = extractChatMessagesFromEvents([inner])
      if (ext.messages.length > 0) pruneImPendingMessages(cid, ext.messages)
    } catch { /* 静默降级 */ }
    return
  } else if (type === 'assistant/message') {
    try {
      const ext = extractChatMessagesFromEvents([inner])
      if (ext.messages.length > 0) pruneImPendingMessages(cid, ext.messages)
    } catch { /* 静默降级 */ }
    const msgObj = (data.message != null && typeof data.message === 'object' ? data.message : data) as Record<string, unknown>
    const srcModel = typeof (msgObj.source as { model?: unknown } | undefined)?.model === 'string'
      ? String((msgObj.source as { model: string }).model).trim()
      : ''
    if (srcModel !== '') entry.model = srcModel
    const u = data.usage as Record<string, unknown> | undefined
    if (u != null && typeof u === 'object') {
      const inp = typeof u.inputTokens === 'number' && Number.isFinite(u.inputTokens) && u.inputTokens > 0 ? Math.round(u.inputTokens) : 0
      const cr = typeof u.cacheReadTokens === 'number' && Number.isFinite(u.cacheReadTokens) && u.cacheReadTokens > 0 ? Math.round(u.cacheReadTokens) : 0
      const cw = typeof u.cacheWriteTokens === 'number' && Number.isFinite(u.cacheWriteTokens) && u.cacheWriteTokens > 0 ? Math.round(u.cacheWriteTokens) : 0
      const out = typeof u.outputTokens === 'number' && Number.isFinite(u.outputTokens) && u.outputTokens > 0 ? Math.round(u.outputTokens) : 0
      const tot = typeof u.totalTokens === 'number' && Number.isFinite(u.totalTokens) && u.totalTokens > 0 ? Math.round(u.totalTokens) : 0
      entry.inputTokens += inp
      entry.cachedTokens += cr
      if (cw > 0) entry.cacheWriteTokens = (entry.cacheWriteTokens ?? 0) + cw
      entry.outputTokens += out
      if (inp + cr + cw + out === 0 && tot > 0) entry.inputTokens += tot
      const stepCtx = inp + cr + cw
      if (stepCtx > 0) entry.contextTokens = stepCtx
      else if (tot > 0) entry.contextTokens = tot
      const evTime = typeof inner.time === 'number' && Number.isFinite(inner.time) && inner.time > 0 ? inner.time : now
      const stepModel = srcModel || entry.model || meta.expectedModel || ''
      const stepInp = (inp + cr + cw + out === 0 && tot > 0) ? tot : inp
      const stepCost = costOf(
        { input: stepInp, cacheRead: cr, cacheWrite: cw, output: out },
        priceTierOf(stepModel),
        isPeak(evTime),
      )
      if (stepCost > 0) {
        entry.cost = Math.round(((entry.cost ?? 0) + stepCost) * 10000) / 10000
      }
      const dur = Math.max(0, now - meta.lastStepStartMs)
      if (out > 0 && dur >= 50) {
        meta.totalGenOut += out
        meta.totalGenMs += dur
        entry.tokPerSec = Math.round((meta.totalGenOut * 1000) / meta.totalGenMs)
      }
    }
    const asstText = extractTextFromUnknown(msgObj.content ?? data.text).trim()
    if (asstText !== '' && entry.alert != null && !entry.alert.shouldAbort && entry.alert.category === 'model_network') {
      delete entry.alert
      if (meta.unitId != null && meta.unitId !== '') {
        const curAlert = unitAlertByKey.get(unitAlertKey(meta.project, meta.unitId))
        if (curAlert != null && !curAlert.shouldAbort && curAlert.category === 'model_network') {
          unitAlertByKey.delete(unitAlertKey(meta.project, meta.unitId))
        }
      }
    }
    entry.updatedAt = now
    changed = true
    emitImEvent(meta.project, {
      type: 'message',
      threadId: meta.threadId,
      ...(meta.unitId != null ? { unitId: meta.unitId } : {}),
      childId: cid,
      sessionId: cid,
      status: 'delta',
    })
  }

  if (changed) {
    const displayStep = Math.max(entry.step, entry.toolCalls ?? 0)
    liveProgressByChild.set(cid, entry)
    bumpLiveStamp(meta.project)
    emitImEvent(meta.project, {
      type: 'progress',
      threadId: meta.threadId,
      ...(meta.unitId != null ? { unitId: meta.unitId } : {}),
      childId: cid,
      step: displayStep,
      phaseText: entry.phaseText,
      livePhase: formatLivePhase(displayStep, entry.phaseText),
      updatedAt: now,
    })
  }
}

export interface SaveUnitNoteResult {
  ok: true
  note: string
  version: number
  attachments: Array<{ name: string; bytes: number; sha1: string }>
  shared: string[]
  inputs: string[]
}

/** 在项目写锁内保存节点补充说明与关联附件（供 `steerRunningUnit` 与 `/im/send` 复用） */
export async function saveUnitNoteEntry(
  project: string,
  unitId: string,
  text: string,
  files: readonly string[],
  deps: Pick<DriverDeps, 'resolveScenario'>,
  actor = 'human:note',
  extraEvent: Record<string, unknown> = {},
): Promise<SaveUnitNoteResult | { ok: false; code: 'BOARD_INVALID' | 'NOT_FOUND' | 'INVALID'; error: string; missing?: string[] }> {
  const cleanFiles = [...new Set(files.map((x) => String(x ?? '').trim()).filter((x) => x !== ''))].slice(0, 30)
  return await withLock(project, () => {
    const loaded = load(project)
    if (loaded.errors.length > 0) {
      return { ok: false as const, code: 'BOARD_INVALID' as const, error: '节点表校验未通过：' + loaded.errors.join('；') }
    }
    const node = loaded.board.nodes.find((n) => n.id === unitId)
    if (node == null) return { ok: false as const, code: 'NOT_FOUND' as const, error: '节点不存在：' + unitId }

    const attachments: Array<{ name: string; bytes: number; sha1: string }> = []
    const missing: string[] = []
    for (const raw of cleanFiles) {
      const name = resolveLibraryKey(project, raw)
      if (name == null) { missing.push(raw + '（不是素材库里的文件名）'); continue }
      if (name === LIB_INDEX_FILE || name === LIB_TRASH) { missing.push(name + '（不是素材）'); continue }
      const abs = join(libraryDir(project), name)
      let exists = false
      let bytes = 0
      try { const st = statSync(abs); exists = st.isFile(); bytes = st.size } catch { exists = false }
      if (!exists) { missing.push(name + '（素材库里没有这个文件）'); continue }
      let sha1 = ''
      try { sha1 = createHash('sha1').update(readFileSync(abs)).digest('hex') } catch { sha1 = '' }
      attachments.push({ name, bytes, sha1 })
    }
    if (missing.length > 0) {
      return { ok: false as const, code: 'INVALID' as const, error: '这些附件没法挂上：' + missing.join('；'), missing }
    }

    for (const a of attachments) {
      const rel = join('素材库', a.name)
      const inputs = Array.isArray(node.inputs) ? node.inputs : []
      if (!inputs.includes(rel)) node.inputs = [...inputs, rel]
    }
    const now = new Date().toISOString()
    const sc = deps.resolveScenario?.(loaded.board) ?? null
    const rule = sc?.materials
    const shared = rule != null && rule.from === unitId
      ? shareLibraryInputs(loaded.board, unitId, rule.to, now)
      : []

    const trimmed = text.trim()
    if (trimmed !== '') node.note = trimmed.slice(0, 4000)
    node.updatedAt = now
    const saved = save(project, loaded.board, { actor })
    appendEvent(project, {
      kind: 'unit_note',
      id: unitId,
      text: trimmed !== '' ? trimmed.slice(0, 4000) : '',
      attachments,
      shared,
      version: saved.version,
      ...extraEvent,
    })
    return {
      ok: true as const,
      note: node.note ?? '',
      version: saved.version,
      attachments,
      shared,
      inputs: Array.isArray(node.inputs) ? node.inputs : [],
    }
  })
}

export interface SteerUnitResult {
  ok: boolean
  steered: boolean
  savedAsNote: boolean
  childId?: string
  note?: string
  attachments?: Array<{ name: string; bytes: number; sha1: string }>
  reason?: string
}

/**
 * 对运行中的写手子代理发送实时纠偏（`agent.steer`），同时照常落盘节点补充记录以保证重跑继承。
 * 若子代理恰好已结束或宿主不支持 `steer`，优雅降级为普通补充记录，绝不报错崩断。
 */
export async function steerRunningUnit(
  project: string,
  unitId: string,
  text: string,
  deps: DriverDeps,
  opts?: { files?: readonly string[] },
): Promise<SteerUnitResult> {
  const files = opts?.files ?? []
  const saved = await saveUnitNoteEntry(project, unitId, text, files, deps, 'human:steer')
  if (!saved.ok) {
    return { ok: false, steered: false, savedAsNote: false, reason: saved.error }
  }

  const item = inflight(project).find((x) => x.id === unitId)
  if (item == null || item.childId === '') {
    return {
      ok: true,
      steered: false,
      savedAsNote: true,
      note: saved.note,
      attachments: saved.attachments,
      reason: '该节点已结束或未处于实时运行态，已保存为补充记录',
    }
  }

  const agents = deps.resolve('agents') as { get?(id: string): unknown } | undefined
  let liveAgent: { steer?: (msg: unknown) => Promise<unknown> | unknown } | null = null
  try {
    const raw = agents?.get?.(item.childId)
    const unwrapped = raw != null && typeof raw === 'object' ? (agentOfHandle(raw) ?? raw) : null
    if (unwrapped != null && typeof unwrapped === 'object') {
      liveAgent = unwrapped as { steer?: (msg: unknown) => Promise<unknown> | unknown }
    }
  } catch {
    liveAgent = null
  }

  if (liveAgent == null || typeof liveAgent.steer !== 'function') {
    return {
      ok: true,
      steered: false,
      savedAsNote: true,
      childId: item.childId,
      note: saved.note,
      attachments: saved.attachments,
      reason: '当前宿主未提供 steer 实时纠偏能力，已保存为补充记录',
    }
  }

  const steerText = text.trim() !== ''
    ? text.trim()
    : (saved.attachments.length > 0 ? '新增参考附件：' + saved.attachments.map((a) => a.name).join('、') : '')

  const dshSteerAgent = isRealDshAgent(liveAgent)
  let steerImageBlocks: AttachBlock[] = []
  let steerPayloadText = steerText
  if (dshSteerAgent && saved.attachments.length > 0) {
    const matRoot = resolve(libraryDir(project))
    const imgCandidates: AttachCandidate[] = []
    for (const att of saved.attachments) {
      if (imageMediaTypeOf(att.name) == null) continue
      const abs = resolve(join(matRoot, att.name))
      if (!isStrictlyWithinRoot(matRoot, abs)) continue
      imgCandidates.push({ abs, name: basename(att.name) || att.name })
    }
    if (imgCandidates.length > 0) {
      try {
        const out = await attachMaterials({
          materials: imgCandidates,
          resolve: deps.resolve,
          onIssue: (info) => {
            deps.log('steer image attachment degraded', {
              unitId,
              childId: item.childId,
              name: info.name,
              reason: info.reason,
              error: info.error === true,
            })
          },
        })
        steerImageBlocks = out.blocks.filter((b) => b.type === 'image')
        if (out.degraded.length > 0) {
          const notes = out.degraded.map((d) => `${d.name}（未附带原图：${d.reason}）`).join('；')
          steerPayloadText = `${steerText}\n（附注：${notes}）`
        }
      } catch (e) {
        deps.log('steer image attachment failed, falling back to text', {
          unitId,
          childId: item.childId,
          error: e instanceof Error ? e.message : String(e),
        })
      }
    }
  }

  try {
    const steerPayload = dshSteerAgent ? buildDshUserMessage(steerPayloadText, 'user', steerImageBlocks) : steerText
    try {
      await liveAgent.steer(steerPayload)
    } catch (steerErr) {
      if (dshSteerAgent && steerImageBlocks.length > 0 && isImageUnsupportedError(steerErr)) {
        deps.log('steer image blocks rejected by model, retrying text-only', {
          unitId,
          childId: item.childId,
          imageCount: steerImageBlocks.length,
          error: steerErr instanceof Error ? steerErr.message : String(steerErr),
        })
        const fallbackText = steerPayloadText + '\n（系统提示：当前模型不支持图像输入，已自动剥离原图并以纯文本纠偏；如需看图请切换支持视觉能力的模型。）'
        await liveAgent.steer(buildDshUserMessage(fallbackText, 'user'))
      } else {
        throw steerErr
      }
    }
    pushImPendingMessage(item.childId, {
      id: 'steer-' + Date.now().toString(36),
      role: 'user',
      text: steerText,
      at: new Date().toISOString(),
      ...(saved.attachments.length > 0 ? { attachments: saved.attachments.map((a) => ({ name: a.name, bytes: a.bytes })) } : {}),
    })
    emitImEvent(project, {
      type: 'message',
      threadId: 'unit:' + unitId,
      unitId,
      childId: item.childId,
      sessionId: item.childId,
      status: 'done',
    })
    deps.log('steer delivered to running unit', { unitId, childId: item.childId })
    return {
      ok: true,
      steered: true,
      savedAsNote: true,
      childId: item.childId,
      note: saved.note,
      attachments: saved.attachments,
    }
  } catch (e) {
    const reason = '实时纠偏投递失败，已降级保存为补充记录：' + (e instanceof Error ? e.message : String(e))
    deps.log('steer fallback to note', { unitId, childId: item.childId, error: reason })
    return {
      ok: true,
      steered: false,
      savedAsNote: true,
      childId: item.childId,
      note: saved.note,
      attachments: saved.attachments,
      reason,
    }
  }
}

export interface SendImSessionOptions {
  project: string
  threadId: string
  kind: 'idea' | 'unit'
  text: string
  sessionId?: string
  title?: string
  unitId?: string
  stagedFiles?: readonly string[]
  llmProvider?: string | null
  model?: string | null
  reasoningEffort?: ReasoningEffort | null
  /** Prompt 197：首页全局助手（__home__）专用自定义清单文件路径、工作目录与上传目录 */
  isHome?: boolean
  threadsFile?: string
  agentCwd?: string
  uploadsDir?: string
  /** 可选由路由层注入的会话事件兜底读取器（仅在内存 agent.session.events 不可用时回退） */
  readSessionEvents?: (sessionId: string) => readonly unknown[]
  /** 可选自定义历史快照目录（缺省自动按项目/首页域推导） */
  historyDir?: string
  /** 可选全局数据根目录（首页域用于写入 `<dataRoot>/shared/im-home/history/` 与镜像清单） */
  dataRoot?: string
  /** 可选落盘后回调（用于触发防抖自动云同步） */
  onAfterPersist?: (info: { isHome: boolean; project: string; threadId: string; sessionId: string }) => void
}

export interface SendImSessionResult {
  ok: boolean
  mode: 'chat'
  sessionId: string
  error?: string
}

/** 读取项目当前父锚点会话 ID（优先内存中活跃锚点，其次 `.plan-board/workbench.json`） */
function readProjectAnchorId(project: string): string {
  const mem = agentOfHandle(anchors.get(projectKey(project))?.handle ?? null) as { id?: unknown } | null
  if (typeof mem?.id === 'string' && mem.id.trim() !== '') return mem.id.trim()
  try {
    const wbFile = join(project, '.plan-board', 'workbench.json')
    const st = JSON.parse(readFileSync(wbFile, 'utf8')) as { anchorSessionId?: unknown }
    if (typeof st?.anchorSessionId === 'string' && st.anchorSessionId.trim() !== '') {
      return st.anchorSessionId.trim()
    }
  } catch { /* 尚无 workbench.json 或坏文件时静默忽略 */ }
  return ''
}

/** 给日常会话/工作台助手子会话写入可读标题，确保宿主会话视图不会显示「未命名」（失败静默跳过） */
function nameIdeaSession(deps: DriverDeps, handle: unknown, title?: string, isHome = false): void {
  try {
    const titles = deps.resolve('sessionTitle') as { rename?: (session: unknown, title: string) => unknown } | undefined
    if (titles == null || typeof titles.rename !== 'function') return
    const ag = (agentOfHandle(handle) ?? handle) as { session?: unknown } | null
    const session = ag?.session
    if (session == null) return
    const fallback = isHome ? '主对话' : '新日常会话'
    const prefix = isHome ? '工作台助手 · ' : '日常会话 · '
    const raw = (title ?? '').trim()
    const cleanTitle = raw !== '' && !(isHome && raw === HOME_ASSISTANT_THREAD_TITLE) ? raw : fallback
    titles.rename(session, prefix + cleanTitle)
  } catch (e) {
    deps.log('idea session rename skipped', { error: e instanceof Error ? e.message : String(e) })
  }
}

const IDEA_PREFIX_RE = /^(?:(?:你好|您好|嗨|哈喽)[，,、!！\s]*|请帮我|麻烦帮我|麻烦你帮我|麻烦你|麻烦|帮我|请帮忙|帮忙|请问一下|请问|请|能否帮我|能不能帮我|可以帮我|想让你帮我|我想让你|我想|我需要|想要|给我|帮咱)+/
const IDEA_EDGE_PUNCT_RE = /^[，,。.！!？?：:；;、“”"'‘’（）()【】\[\]《》<>—\-·•*#`~\s]+|[，,。.！!？?：:；;、“”"'‘’（）()【】\[\]《》<>—\-·•*#`~\s]+$/g

/** 阶段 1（0ms 兜底）：从首条用户输入或首附件提炼 4–16 字可读主题 */
export function deriveFallbackIdeaTitle(text: string, stagedFiles?: readonly string[]): string {
  const stripMd = (raw: string): string => raw
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}(?:#{1,6}\s+|>\s+|[-*+]\s+|\d+\.\s+)/gm, '')
    .replace(/[*_~]+/g, '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

  const base = stripMd(String(text ?? ''))
  if (base !== '') {
    let cleaned = base.replace(IDEA_EDGE_PUNCT_RE, '')
    const withoutPrefix = cleaned.replace(IDEA_PREFIX_RE, '').replace(IDEA_EDGE_PUNCT_RE, '')
    if (withoutPrefix.length >= 2) cleaned = withoutPrefix
    if (cleaned.length > 16) {
      cleaned = cleaned.slice(0, 16).replace(IDEA_EDGE_PUNCT_RE, '')
    }
    if (cleaned !== '') return cleaned
  }

  if (Array.isArray(stagedFiles) && stagedFiles.length > 0) {
    const first = String(stagedFiles[0] ?? '').replace(/\\/g, '/').trim()
    const fileBase = first.split('/').pop() ?? ''
    const dot = fileBase.lastIndexOf('.')
    const stem = (dot > 0 ? fileBase.slice(0, dot) : fileBase).replace(IDEA_EDGE_PUNCT_RE, '').trim()
    if (stem !== '') return stem.slice(0, 16)
  }
  return ''
}

/** 清洗阶段 2 LLM 生成的主题标题（2–24 字，去引号/前缀/末尾标点） */
export function cleanGeneratedIdeaTitle(raw: string): string {
  const firstLine = String(raw ?? '')
    .split(/\r?\n/)
    .map((s) => s.trim())
    .find((s) => s !== '') ?? ''
  if (firstLine === '') return ''
  let s = firstLine
    .replace(/^(?:主题|标题|题目|摘要)\s*[：:]\s*/, '')
    .replace(/[。.！!？?：:；;,，]+$/g, '')
    .replace(/^[「『《【"'“‘(\[\s]+|[」』》】"'”’)\]\s]+$/g, '')
    .replace(/[。.！!？?：:；;,，]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (s.length > 24) s = s.slice(0, 24).trim()
  return s.length >= 2 ? s : ''
}

/** 阶段 2（非阻塞异步精炼）：首轮回复完成后通过宿主原生 llm.prepareCall + stream 生成 6–14 字中文主题 */
async function refineIdeaTitleWithLlm(params: {
  project: string
  threadId: string
  threadsFile?: string
  isHome?: boolean
  userText: string
  replyText: string
  stagedFiles: readonly string[]
  agent: unknown
  agentOptions: { provider: string; model: string; reasoningEffort?: ReasoningEffort }
  deps: DriverDeps
}): Promise<void> {
  const { project, threadId, threadsFile, isHome, userText, replyText, stagedFiles, agent, agentOptions, deps } = params
  const llm = deps.resolve('llm') as {
    prepareCall?: (
      config: { provider: string; model: string; maxTokens: number; reasoningEffort?: string },
      signal?: AbortSignal,
    ) => Promise<{
      config: Record<string, unknown>
      stream: (options: Record<string, unknown>) => AsyncIterable<unknown>
    }>
  } | undefined
  if (llm == null || typeof llm.prepareCall !== 'function') return

  const ac = new AbortController()
  const timer = setTimeout(() => { try { ac.abort() } catch { /* ignore */ } }, 10_000)
  if (typeof (timer as { unref?: () => void }).unref === 'function') {
    (timer as { unref: () => void }).unref()
  }

  try {
    const effort = agentOptions.reasoningEffort
    const prepared = await llm.prepareCall(
      {
        provider: agentOptions.provider,
        model: agentOptions.model,
        maxTokens: 48,
        ...(effort != null ? { reasoningEffort: effort } : {}),
      },
      ac.signal,
    )
    if (prepared == null || typeof prepared.stream !== 'function') return

    const system = '你是对话主题总结助手。请根据用户首条消息和助手首轮回复，总结一个 6-14 字的中文简洁主题标题。要求：仅输出标题文本本身，不要引号、书名号、句号、序号或任何前缀说明。'
    const fileNote = stagedFiles.length > 0 ? `\n关联附件：${stagedFiles.slice(0, 5).join('、')}` : ''
    const promptBody = `用户消息：${userText.slice(0, 400) || '（仅发送附件）'}${fileNote}\n\n助手回复：${replyText.slice(0, 600)}`
    const messages = [buildDshUserMessage(promptBody, 'user')]

    let collected = ''
    let blockFallback = ''
    let usageIn = 0
    let usageCacheRead = 0
    let usageCacheWrite = 0
    let usageOut = 0
    let sawUsage = false
    const accTitleUsage = (raw: unknown): void => {
      const u = normalizeTokenUsage(raw)
      if (u == null) return
      usageIn += u.in
      usageCacheRead += u.cacheRead
      usageCacheWrite += u.cacheWrite
      usageOut += u.out
      sawUsage = true
    }
    const stream = prepared.stream({
      ...prepared.config,
      system,
      messages,
      purpose: 'session-title',
      signal: ac.signal,
    })
    for await (const rawChunk of stream) {
      if (ac.signal.aborted) break
      if (rawChunk == null || typeof rawChunk !== 'object') continue
      const c = rawChunk as { type?: unknown; text?: unknown; usage?: unknown; block?: { type?: unknown; text?: unknown } }
      if (c.type === 'usage') {
        accTitleUsage(c.usage)
      } else if (c.type === 'finish' && !sawUsage && c.usage != null) {
        accTitleUsage(c.usage)
      } else if (c.type === 'text-delta' && typeof c.text === 'string') {
        collected += c.text
      } else if (c.type === 'block-end' && c.block?.type === 'text' && typeof c.block.text === 'string') {
        blockFallback += c.block.text
      }
    }

    if (sawUsage) {
      const effStateDir = String(deps.stateDir ?? '').trim() || (isHome && threadsFile != null && threadsFile !== '' ? dirname(threadsFile) : '')
      if (effStateDir !== '') {
        let projName = isHome === true ? HOME_BILLING_PROJECT_NAME : ''
        if (!isHome && project !== '' && project !== HOME_IM_SCOPE) {
          try { projName = load(project).board.plan.name || basename(project) } catch { projName = basename(project) }
        }
        appendBillingRecord(effStateDir, {
          category: 'title',
          project: isHome === true ? HOME_BILLING_PROJECT : project,
          projectName: projName,
          label: '自动总结对话主题',
          model: agentOptions.model,
          in: usageIn,
          cacheRead: usageCacheRead,
          cacheWrite: usageCacheWrite,
          out: usageOut,
        })
      }
    }

    const refined = cleanGeneratedIdeaTitle(collected.trim() !== '' ? collected : blockFallback)
    if (refined === '') return

    let applied = false
    const lockKey = threadsFile != null && threadsFile !== '' ? threadsFile : project
    await withLock(lockKey, () => {
      const cur = readIdeaThreads(project, threadsFile).find((t) => t.id === threadId)
      if (cur == null || cur.id === HOME_ASSISTANT_THREAD_ID || cur.titleLocked === true) return
      updateIdeaThread(project, threadId, { title: refined, titleAuto: false }, threadsFile)
      applied = true
    })
    if (applied) {
      nameIdeaSession(deps, agent, refined, isHome === true)
      emitImEvent(project, { type: 'thread_updated', threadId })
    }
  } catch (e) {
    deps.log('idea title llm refine skipped', { threadId, error: e instanceof Error ? e.message : String(e) })
  } finally {
    clearTimeout(timer)
  }
}

/**
 * IM 对话发送桥接：
 *  - 「项目会话」：首次发送懒创建项目级子 Agent（`origin: 'subagent'` 不污染左侧未分组、不强行注入背景，100% 纯净自然对话），已有 sessionId 则 get/resume（失败兜底新建）+ followup；
 *  - 「已完成节点追问」：通过 agents.get / agents.resume 恢复节点会话并发起 followup，支持按次切换模型与推理等级。
 */
export async function sendImSessionMessage(
  opts: SendImSessionOptions,
  deps: DriverDeps,
): Promise<SendImSessionResult> {
  const agents = deps.resolve('agents') as {
    create?(o: unknown): Promise<{ agent?: unknown; dispose?: () => Promise<void> } | unknown>
    resume?(o: unknown): Promise<{ agent?: unknown; dispose?: () => Promise<void> } | unknown>
    get?(id: string): unknown
  } | undefined
  if (agents == null) {
    return { ok: false, mode: 'chat', sessionId: opts.sessionId ?? '', error: '宿主未提供 agents 服务，无法发起对话' }
  }

  const isHome = opts.isHome === true || opts.project === HOME_IM_SCOPE || isGlobalImThreadId(opts.threadId)
  const storeProject = isHome ? HOME_IM_SCOPE : opts.project
  const threadsFile = opts.threadsFile
  const lockKey = threadsFile != null && threadsFile !== '' ? threadsFile : storeProject
  const staged = (opts.stagedFiles ?? []).map((s) => String(s ?? '').trim()).filter(Boolean)
  const userVisibleText = opts.text.trim()
  const existingIdea = opts.kind === 'idea'
    ? (readIdeaThreads(storeProject, threadsFile).find((t) => t.id === opts.threadId) ?? null)
    : null
  const shouldAutoTitle = existingIdea != null
    && opts.threadId !== HOME_ASSISTANT_THREAD_ID
    && isIdeaTitleAutoCandidate(existingIdea)
  const stage1Title = shouldAutoTitle ? deriveFallbackIdeaTitle(userVisibleText, staged) : ''
  const effectiveTitle = stage1Title !== '' ? stage1Title : (opts.title ?? existingIdea?.title ?? '')

  const fakeUnitForOpts: Unit | null = (opts.llmProvider != null || opts.model != null || opts.reasoningEffort != null)
    ? {
      id: opts.unitId ?? opts.threadId,
      type: 'task',
      parent: null,
      title: effectiveTitle,
      status: 'planned',
      deps: [],
      acceptance: [],
      scope: [],
      ...(opts.llmProvider != null ? { llmProvider: opts.llmProvider } : {}),
      ...(opts.model != null ? { model: opts.model } : {}),
      ...(opts.reasoningEffort != null ? { reasoningEffort: opts.reasoningEffort } : {}),
    }
    : null
  const agentOptions = await resolveAgentOptionsOf(deps, fakeUnitForOpts)

  const effDataRoot = String(opts.dataRoot ?? deps.dataRoot ?? '').trim()
  const effStateDir = String(deps.stateDir ?? '').trim()
    || (isHome && threadsFile != null && threadsFile !== '' ? dirname(threadsFile) : '')
  const historyDir = String(opts.historyDir ?? '').trim() || resolveImHistoryDir({
    project: opts.project,
    isHome,
    dataRoot: effDataRoot,
    stateDir: effStateDir,
  })

  let sid = String(opts.sessionId ?? '').trim()
  let agent: Record<string, unknown> | null = null
  let needsContinuationContext = false
  let continuationSnapshot: ImHistorySnapshot | null = null

  const canRecreateUnitSession = (): boolean => {
    if (opts.kind !== 'unit' || typeof agents.create !== 'function') return false
    const snap = readImHistorySnapshot(historyDir, opts.threadId)
    if (snap != null && snap.messages.length > 0) {
      continuationSnapshot = snap
      return true
    }
    try {
      const targetId = (opts.unitId ?? '').trim()
      if (targetId !== '') {
        const cur = load(opts.project).board
        const node = cur.nodes.find((n) => n.id === targetId)
        if (node != null) {
          if (node.status === 'done') return true
          const outRel = String(node.output ?? '').trim().replace(/\\/g, '/')
          if (outRel !== '' && existsSync(join(opts.project, outRel))) return true
        }
      }
    } catch { /* 读取板子失败时按无产物处理 */ }
    return false
  }

  try {
    if (sid !== '') {
      const live = typeof agents.get === 'function' ? agents.get(sid) : null
      if (live != null && typeof live === 'object') {
        agent = (agentOfHandle(live) ?? live) as Record<string, unknown>
      } else if (imAgentHandles.has(sid)) {
        agent = imAgentHandles.get(sid)!.agent as Record<string, unknown>
      } else if (typeof agents.resume === 'function') {
        try {
          const handle = await agents.resume({ resumeSessionId: sid, agentOptions })
          const extracted = agentOfHandle(handle)
          if (extracted != null) {
            agent = extracted as Record<string, unknown>
            const dispose = (handle as { dispose?: () => Promise<void> } | null)?.dispose
            imAgentHandles.set(sid, { agent, dispose })
          } else if (opts.kind === 'idea') {
            deps.log('idea session resume returned no agent, recreating', { sessionId: sid })
            continuationSnapshot = readImHistorySnapshot(historyDir, opts.threadId)
            needsContinuationContext = true
            sid = ''
          } else if (canRecreateUnitSession()) {
            deps.log('unit session resume returned no agent, recreating for cross-device continuation', { sessionId: sid, unitId: opts.unitId })
            needsContinuationContext = true
            sid = ''
          }
        } catch (e) {
          if (opts.kind === 'idea') {
            deps.log('idea session resume failed, recreating', {
              sessionId: sid,
              error: e instanceof Error ? e.message : String(e),
            })
            continuationSnapshot = readImHistorySnapshot(historyDir, opts.threadId)
            needsContinuationContext = true
            sid = ''
          } else if (canRecreateUnitSession()) {
            deps.log('unit session resume failed, recreating for cross-device continuation', {
              sessionId: sid,
              unitId: opts.unitId,
              error: e instanceof Error ? e.message : String(e),
            })
            needsContinuationContext = true
            sid = ''
          } else {
            throw e
          }
        }
      } else if (opts.kind === 'idea') {
        continuationSnapshot = readImHistorySnapshot(historyDir, opts.threadId)
        needsContinuationContext = true
        sid = ''
      } else if (canRecreateUnitSession()) {
        needsContinuationContext = true
        sid = ''
      }
    } else if (opts.kind === 'unit' && canRecreateUnitSession()) {
      needsContinuationContext = true
    }

    if (agent == null && (opts.kind === 'idea' || (opts.kind === 'unit' && needsContinuationContext))) {
      if (typeof agents.create !== 'function') {
        return { ok: false, mode: 'chat', sessionId: sid, error: '宿主未提供 agents.create 能力' }
      }
      const parentAnchorId = isHome ? '' : readProjectAnchorId(opts.project)
      const idPrefix = opts.kind === 'unit' ? 'im-unit-' : (isHome ? 'im-home-' : 'im-idea-')
      const proposedId = sid !== '' ? sid : (idPrefix + randomUUID().slice(0, 12))
      const sessionCwd = isHome
        ? resolve(
          (opts.agentCwd ?? '').trim() !== ''
            ? opts.agentCwd!.trim()
            : (deps.anchorCwd || deps.dataRoot || process.cwd()),
        )
        : resolve(opts.project)
      const handle = await agents.create({
        sessionId: proposedId,
        meta: {
          cwd: sessionCwd,
          agentPreset: deps.agentPreset,
          origin: 'subagent',
          delegationDepth: 1,
          ...(parentAnchorId !== '' ? { parentSession: parentAnchorId } : {}),
        },
        agentOptions,
      })
      const extracted = agentOfHandle(handle)
      if (extracted == null) {
        return { ok: false, mode: 'chat', sessionId: '', error: '创建项目会话失败：宿主未返回有效 agent' }
      }
      agent = extracted as Record<string, unknown>
      sid = String(agent.id ?? proposedId)
      const dispose = (handle as { dispose?: () => Promise<void> } | null)?.dispose
      imAgentHandles.set(sid, { agent, dispose })
      if (opts.kind === 'idea') {
        nameIdeaSession(deps, handle, effectiveTitle, isHome)
        try {
          await withLock(lockKey, () => {
            updateIdeaThread(storeProject, opts.threadId, {
              sessionId: sid,
              lastPreview: userVisibleText.slice(0, 120),
              ...(stage1Title !== '' ? { title: stage1Title, titleAuto: true } : {}),
              model: agentOptions.model,
              llmProvider: agentOptions.provider,
              ...(agentOptions.reasoningEffort != null ? { reasoningEffort: agentOptions.reasoningEffort } : {}),
            }, threadsFile)
          })
        } catch { /* 元数据写失败不阻断对话 */ }
      } else if (opts.kind === 'unit' && (opts.unitId ?? '').trim() !== '') {
        try {
          await withLock(opts.project, () => {
            const cur = load(opts.project).board
            const node = cur.nodes.find((n) => n.id === opts.unitId)
            if (node != null) {
              node.childId = sid
              save(opts.project, cur, { actor: 'solution:im-continue' })
            }
          })
        } catch { /* 节点 childId 回写失败不阻断追问 */ }
      }
    }
  } catch (e) {
    return {
      ok: false,
      mode: 'chat',
      sessionId: sid,
      error: '准备对话会话失败：' + (e instanceof Error ? e.message : String(e)),
    }
  }

  if (agent == null) {
    return {
      ok: false,
      mode: 'chat',
      sessionId: sid,
      error: '无法恢复历史节点会话（会话不在内存且宿主未提供 resume）',
    }
  }

  const dshAgent = isRealDshAgent(agent)
  let imageBlocks: AttachBlock[] = []
  const attachedImgKeys = new Set<string>()
  const degradedImgReasons = new Map<string, string>()

  if (dshAgent && staged.length > 0) {
    const imgEntries: Array<{ raw: string; key: string; name: string; abs: string | null }> = []
    for (const raw of staged) {
      const baseName = attachmentBaseName(raw) || raw
      if (imageMediaTypeOf(baseName) == null) continue
      const key = raw
      const abs = resolveStagedImImageAbs(raw, { isHome, project: opts.project, uploadsDir: opts.uploadsDir })
      imgEntries.push({ raw, key, name: baseName, abs })
    }
    if (imgEntries.length > 0) {
      const supportsImage = await probeModelSupportsImage(deps, agentOptions.provider, agentOptions.model)
      if (!supportsImage) {
        const reason = `当前模型（${agentOptions.model}）不支持图片输入，建议切换支持视觉的模型`
        for (const entry of imgEntries) degradedImgReasons.set(entry.key, reason)
        deps.log('im send skipped image blocks: model does not support image input', {
          sessionId: sid,
          provider: agentOptions.provider,
          model: agentOptions.model,
          count: imgEntries.length,
        })
      } else {
        const validCandidates: Array<{ entry: typeof imgEntries[number]; candidate: AttachCandidate }> = []
        for (const entry of imgEntries) {
          if (entry.abs == null) {
            const reason = '图片文件不存在或不在允许的附件目录内'
            degradedImgReasons.set(entry.key, reason)
            deps.log('im send image attachment degraded', { sessionId: sid, name: entry.name, reason })
          } else {
            validCandidates.push({ entry, candidate: { abs: entry.abs, name: entry.name } })
          }
        }
        if (validCandidates.length > 0) {
          try {
            const out = await attachMaterials({
              materials: validCandidates.map((v) => v.candidate),
              resolve: deps.resolve,
              onIssue: (info) => {
                deps.log('im send image attachment degraded', {
                  sessionId: sid,
                  name: info.name,
                  reason: info.reason,
                  error: info.error === true,
                })
              },
            })
            imageBlocks = out.blocks.filter((b) => b.type === 'image')
            const attachedNames = new Set(out.attached.filter((a) => a.kind === 'image').map((a) => a.name.toLowerCase()))
            const degradedByAbs = new Map<string, string>()
            for (const d of out.degraded) degradedByAbs.set(d.abs, d.reason)
            for (const vc of validCandidates) {
              const degReason = degradedByAbs.get(vc.candidate.abs)
              if (degReason != null) {
                degradedImgReasons.set(vc.entry.key, degReason)
              } else if (attachedNames.has(vc.entry.name.toLowerCase())) {
                attachedImgKeys.add(vc.entry.key)
              }
            }
          } catch (e) {
            const reason = '附件铸造异常：' + (e instanceof Error ? e.message : String(e))
            for (const vc of validCandidates) degradedImgReasons.set(vc.entry.key, reason)
            deps.log('im send image attachment failed, falling back to text', {
              sessionId: sid,
              error: reason,
            })
          }
        }
      }
    }
  }

  const attachSuffix = staged.length > 0
    ? '\n\n【关联附件】\n' + staged.map((f) => {
      const display = isHome && opts.uploadsDir ? join(opts.uploadsDir, f) : `素材库/${f}`
      if (attachedImgKeys.has(f)) return `- ${display}（已随本条消息附带原图，可直接查看）`
      const deg = degradedImgReasons.get(f)
      if (deg != null) return `- ${display}（未附带原图：${deg}）`
      return `- ${display}`
    }).join('\n')
    : ''
  const baseUserPrompt = `${userVisibleText}${attachSuffix}`
  const continuationBuilt = needsContinuationContext && continuationSnapshot != null
    ? buildCrossDeviceContinuationPrompt(continuationSnapshot, baseUserPrompt)
    : { prompt: baseUserPrompt, injectedTurns: 0 }
  const existingAgentEvents = (agent as { session?: { events?: unknown } })?.session?.events
  const isFirstAssistantTurn = !Array.isArray(existingAgentEvents) || existingAgentEvents.length === 0
  const modelPrompt = isFirstAssistantTurn && (isHome || opts.kind === 'idea')
    ? prependWorkbenchHandbook(continuationBuilt.prompt)
    : continuationBuilt.prompt

  imSessionErrors.delete(sid)

  const cleanPendingAttachments = (() => {
    const out: Array<{ name: string; ref?: string }> = []
    const seen = new Set<string>()
    for (const rawName of staged) {
      const base = attachmentBaseName(rawName) || rawName
      const k = base.toLowerCase()
      if (seen.has(k)) continue
      seen.add(k)
      if (isHome) {
        out.push({ name: base })
      } else {
        const relRef = safeRelativeAttachRef(rawName, true)
        out.push(relRef != null ? { name: base, ref: relRef } : { name: base })
      }
    }
    return out
  })()

  const userMsg: ChatMessageItem = {
    id: 'im-u-' + Date.now().toString(36),
    role: 'user',
    text: userVisibleText,
    at: new Date().toISOString(),
    ...(cleanPendingAttachments.length > 0 ? { attachments: cleanPendingAttachments } : {}),
  }
  pushImPendingMessage(sid, userMsg)
  emitImEvent(storeProject, {
    type: 'message',
    threadId: opts.threadId,
    ...(opts.unitId != null ? { unitId: opts.unitId } : {}),
    sessionId: sid,
    status: 'sending',
    message: userMsg,
  })

  if (opts.kind === 'idea') {
    try {
      await withLock(lockKey, () => {
        updateIdeaThread(storeProject, opts.threadId, {
          sessionId: sid,
          lastPreview: userVisibleText.slice(0, 120),
          ...(stage1Title !== '' ? { title: stage1Title, titleAuto: true } : {}),
          ...(opts.model !== undefined ? { model: opts.model } : {}),
          ...(opts.llmProvider !== undefined ? { llmProvider: opts.llmProvider } : {}),
          ...(opts.reasoningEffort !== undefined ? { reasoningEffort: opts.reasoningEffort } : {}),
        }, threadsFile)
      })
    } catch { /* ignore */ }
    if (stage1Title !== '') {
      nameIdeaSession(deps, agent, stage1Title, isHome)
      emitImEvent(storeProject, { type: 'thread_updated', threadId: opts.threadId })
    }
  }

  const callFn = (
    typeof agent.followup === 'function' ? agent.followup
      : typeof agent.prompt === 'function' ? agent.prompt
        : typeof agent.send === 'function' ? agent.send
          : typeof agent.run === 'function' ? agent.run
            : null
  ) as ((input: unknown, options?: unknown) => Promise<unknown> | unknown) | null

  if (callFn == null) {
    return { ok: false, mode: 'chat', sessionId: sid, error: '当前宿主会话对象不支持 followup / prompt 调用' }
  }

  const readAgentEvents = (): readonly unknown[] | null => {
    const evs = (agent as { session?: { events?: unknown } })?.session?.events
    return Array.isArray(evs) ? evs : null
  }
  const collectPersistedChat = (): { messages: ChatMessageItem[]; metrics: SessionMetrics | null } => {
    const cleanMsgs = (msgs: ChatMessageItem[]): ChatMessageItem[] => msgs.map((m) => (
      m.role === 'user' ? { ...m, text: stripContinuationPromptPrefix(m.text) } : m
    ))
    const evs = readAgentEvents()
    if (evs != null && evs.length > 0) {
      const ex = extractChatMessagesFromEvents(evs, {
        projectDir: isHome ? undefined : opts.project,
        expectedModel: agentOptions.model,
        expectedReasoningEffort: agentOptions.reasoningEffort,
      })
      return {
        messages: cleanMsgs(ex.messages),
        metrics: (ex.metrics.steps > 0 || ex.metrics.totalTokens > 0) ? ex.metrics : null,
      }
    }
    if (typeof opts.readSessionEvents === 'function') {
      try {
        const fallback = opts.readSessionEvents(sid)
        if (Array.isArray(fallback) && fallback.length > 0) {
          const ex = extractChatMessagesFromEvents(fallback, {
            projectDir: isHome ? undefined : opts.project,
            expectedModel: agentOptions.model,
            expectedReasoningEffort: agentOptions.reasoningEffort,
          })
          return {
            messages: cleanMsgs(ex.messages),
            metrics: (ex.metrics.steps > 0 || ex.metrics.totalTokens > 0) ? ex.metrics : null,
          }
        }
      } catch { /* 回退读取失败静默忽略 */ }
    }
    return { messages: [], metrics: null }
  }
  const collectPersistedChatMessages = (): ChatMessageItem[] => collectPersistedChat().messages
  const prevLen = readAgentEvents()?.length ?? 0

  imAbortedSessions.delete(sid)
  imActiveSessions.add(sid)
  // Prompt 268：为工作台助手（IM）会话登记轻量安全护栏，防止绕过工作台工具直改项目数据与资产库
  {
    const projectSet = new Map<string, string>()
    const addProjectRoot = (raw: string | undefined): void => {
      const p = String(raw ?? '').trim()
      if (p === '' || p === HOME_IM_SCOPE) return
      projectSet.set(projectKey(p), p)
    }
    if (typeof deps.listProtectedProjects === 'function') {
      try {
        for (const p of deps.listProtectedProjects()) addProjectRoot(p)
      } catch { /* 读取已登记项目失败不阻断对话 */ }
    }
    if (!isHome) addProjectRoot(opts.project)

    const assetRoots: string[] = []
    if (effDataRoot !== '') {
      for (const sub of [
        'scenarios',
        'nodes',
        join('library', 'nodes'),
        'covers',
        'formats',
        'deliverables',
        'ppt-themes',
        'im-history',
        join('shared', 'im-history'),
      ]) {
        assetRoots.push(join(effDataRoot, sub))
      }
    }
    const sessionCwd = !isHome
      ? opts.project
      : (String(deps.anchorCwd ?? '').trim() || effDataRoot || undefined)
    setImChatGuard(sid, {
      protectedProjectRoots: [...projectSet.values()],
      protectedAssetRoots: assetRoots,
      ...(sessionCwd != null && sessionCwd !== '' ? { sessionCwd } : {}),
      scopeProject: storeProject,
      threadId: opts.threadId,
    })
  }
  registerLiveChild(sid, {
    project: storeProject,
    ...(opts.unitId != null ? { unitId: opts.unitId } : {}),
    threadId: opts.threadId,
    role: opts.kind === 'idea' ? 'idea' : 'write',
    expectedModel: agentOptions.model,
    expectedReasoningEffort: agentOptions.reasoningEffort,
    deps,
  })

  // Prompt 183 / Prompt 184：对齐 DSH 真实 UserMessage + whenIdle 契约，原样发送纯净用户消息并从内存 session.events 提取 AI 回复
  void Promise.resolve()
    .then(async () => {
      const invokeAgent = async (p: unknown): Promise<unknown> => (
        (dshAgent && callFn === agent.followup)
          ? await callFn.call(agent, p)
          : await callFn.call(agent, p, { agentOptions })
      )
      const payload = dshAgent ? buildDshUserMessage(modelPrompt, 'user', imageBlocks) : modelPrompt
      let replyRaw: unknown
      try {
        replyRaw = await invokeAgent(payload)
      } catch (sendErr) {
        if (dshAgent && imageBlocks.length > 0 && isImageUnsupportedError(sendErr)) {
          deps.log('im send image blocks rejected by model, retrying text-only', {
            sessionId: sid,
            model: agentOptions.model,
            imageCount: imageBlocks.length,
            error: sendErr instanceof Error ? sendErr.message : String(sendErr),
          })
          const fallbackPrompt = modelPrompt
            + '\n\n（系统提示：当前模型不支持图像输入，已自动剥离原图并以纯文本重试；请在回复中提醒用户切换支持视觉能力的模型。）'
          replyRaw = await invokeAgent(buildDshUserMessage(fallbackPrompt, 'user'))
        } else {
          throw sendErr
        }
      }
      if (typeof agent.whenIdle === 'function') {
        await (agent.whenIdle as () => Promise<unknown>).call(agent)
      }
      if (imAbortedSessions.has(sid)) return

      // 优先从内存 agent.session.events 新增区间提取 AI 回复与 uiActions（零磁盘刷盘延迟）
      let replyText = ''
      let replyUiActions: ChatMessageItem['uiActions']
      const curEvents = readAgentEvents()
      if (curEvents != null && curEvents.length > prevLen) {
        const delta = extractChatMessagesFromEvents(curEvents.slice(prevLen), {
          projectDir: isHome ? undefined : opts.project,
          expectedModel: agentOptions.model,
          expectedReasoningEffort: agentOptions.reasoningEffort,
        })
        const lastUserInDelta = (() => {
          for (let i = delta.messages.length - 1; i >= 0; i -= 1) {
            if (delta.messages[i]?.role === 'user') return i
          }
          return -1
        })()
        const turnDeltaMsgs = lastUserInDelta >= 0 ? delta.messages.slice(lastUserInDelta + 1) : delta.messages
        const asstMsgs = turnDeltaMsgs.filter((m) => m.role === 'assistant' && m.text.trim() !== '')
        if (asstMsgs.length > 0) replyText = asstMsgs[asstMsgs.length - 1].text.trim()
        const collectedActions = turnDeltaMsgs.flatMap((m) => m.uiActions ?? [])
        if (collectedActions.length > 0) replyUiActions = collectedActions
      }
      if (replyText === '' && replyRaw !== undefined) {
        replyText = (extractSubagentText(replyRaw) ?? extractTextFromUnknown(replyRaw)).trim()
      }
      if (replyText === '' && curEvents == null && typeof opts.readSessionEvents === 'function') {
        try {
          const fallbackEvents = opts.readSessionEvents(sid)
          if (fallbackEvents.length > prevLen) {
            const delta = extractChatMessagesFromEvents(fallbackEvents.slice(prevLen), { projectDir: isHome ? undefined : opts.project })
            const lastUserInDelta = (() => {
              for (let i = delta.messages.length - 1; i >= 0; i -= 1) {
                if (delta.messages[i]?.role === 'user') return i
              }
              return -1
            })()
            const turnDeltaMsgs = lastUserInDelta >= 0 ? delta.messages.slice(lastUserInDelta + 1) : delta.messages
            const asstMsgs = turnDeltaMsgs.filter((m) => m.role === 'assistant' && m.text.trim() !== '')
            if (asstMsgs.length > 0) replyText = asstMsgs[asstMsgs.length - 1].text.trim()
            const collectedActions = turnDeltaMsgs.flatMap((m) => m.uiActions ?? [])
            if (collectedActions.length > 0) replyUiActions = collectedActions
          }
        } catch { /* 回退读取失败静默忽略 */ }
      }

      const persistedChatAfterTurn = collectPersistedChat()
      const persistedAfterTurn = persistedChatAfterTurn.messages
      if (persistedAfterTurn.length > 0) {
        pruneImPendingMessages(sid, persistedAfterTurn)
      }

      let assistantMsg: ChatMessageItem | null = null
      if (replyText !== '') {
        assistantMsg = {
          id: 'im-a-' + Date.now().toString(36),
          role: 'assistant',
          text: replyText,
          at: new Date().toISOString(),
          model: agentOptions.model,
          ...(replyUiActions != null && replyUiActions.length > 0 ? { uiActions: replyUiActions } : {}),
        }
        if (!persistedAfterTurn.some((m) => isSameChatMessage(m, assistantMsg!))) {
          pushImPendingMessage(sid, assistantMsg)
        }
        if (opts.kind === 'idea') {
          try {
            await withLock(lockKey, () => {
              updateIdeaThread(storeProject, opts.threadId, {
                sessionId: sid,
                lastPreview: replyText.replace(/\s+/g, ' ').slice(0, 120),
              }, threadsFile)
            })
          } catch { /* ignore */ }
        }
        emitImEvent(storeProject, {
          type: 'message',
          threadId: opts.threadId,
          ...(opts.unitId != null ? { unitId: opts.unitId } : {}),
          sessionId: sid,
          status: 'done',
          message: assistantMsg,
        })
        if (opts.kind === 'idea' && shouldAutoTitle) {
          void refineIdeaTitleWithLlm({
            project: storeProject,
            threadId: opts.threadId,
            threadsFile,
            isHome,
            userText: userVisibleText,
            replyText,
            stagedFiles: staged,
            agent,
            agentOptions,
            deps,
          })
        }
      } else {
        emitImEvent(storeProject, {
          type: 'message',
          threadId: opts.threadId,
          ...(opts.unitId != null ? { unitId: opts.unitId } : {}),
          sessionId: sid,
          status: 'done',
        })
      }

      // Prompt 256：将本轮完整对话落盘至跨设备同步快照，并触发防抖云同步
      try {
        const turnExtras: ChatMessageItem[] = assistantMsg != null ? [userMsg, assistantMsg] : [userMsg]
        const snapshotMessages = mergeImHistoryMessages(persistedAfterTurn, turnExtras)
        if (historyDir !== '' && snapshotMessages.length > 0) {
          writeImHistorySnapshot(historyDir, {
            threadId: opts.threadId,
            sessionId: sid,
            messages: snapshotMessages,
            metrics: persistedChatAfterTurn.metrics,
          })
        }
        if (isHome && effStateDir !== '' && effDataRoot !== '') {
          mirrorHomeThreadsToShared(effStateDir, effDataRoot)
        }
        if (typeof opts.onAfterPersist === 'function') {
          opts.onAfterPersist({ isHome, project: opts.project, threadId: opts.threadId, sessionId: sid })
        } else if (isHome) {
          deps.cloudDaemon?.notifyLocalAssetsWrite?.()
        } else {
          deps.cloudDaemon?.notifyLocalProjectWrite?.(opts.project)
        }
      } catch { /* 快照落盘或云同步通知失败不阻断对话 */ }
    })
    .catch((e) => {
      if (imAbortedSessions.has(sid)) {
        deps.log('im session followup aborted by user', { threadId: opts.threadId, sessionId: sid })
        return
      }
      const errMsg = e instanceof Error ? e.message : String(e)
      imSessionErrors.set(sid, errMsg)
      deps.log('im session followup failed', { threadId: opts.threadId, sessionId: sid, error: errMsg })
      emitImEvent(storeProject, {
        type: 'message',
        threadId: opts.threadId,
        ...(opts.unitId != null ? { unitId: opts.unitId } : {}),
        sessionId: sid,
        status: 'error',
        error: errMsg,
      })
    })
    .finally(() => {
      try {
        const finalPersisted = collectPersistedChatMessages()
        if (finalPersisted.length > 0) {
          pruneImPendingMessages(sid, finalPersisted)
        }
      } catch { /* 清理 pending 失败不影响收尾 */ }
      imActiveSessions.delete(sid)
      imAbortedSessions.delete(sid)
      clearImChatGuard(sid)
      unregisterLiveChild(sid)
    })

  return { ok: true, mode: 'chat', sessionId: sid }
}

export interface ImAbortResult {
  ok: boolean
  aborted: boolean
  wasBusy: boolean
  sessionId: string
  error?: string
}

/**
 * 协作式中止 IM 日常会话 / 节点追问会话（Prompt 209）：
 *  - 依次尝试 subagents.interrupt 与内存/宿主代理上的 interrupt / abort / cancel（捕获异常不抛错）；
 *  - 立即移出 imActiveSessions、清理 liveProgressByChild 与 activeChildMeta，并推送 done(aborted:true) 事件。
 */
export async function abortImSession(
  opts: { project: string; threadId: string; sessionId: string },
  deps: DriverDeps,
): Promise<ImAbortResult> {
  const storeProject = opts.project.trim()
  const threadId = opts.threadId.trim()
  const sid = opts.sessionId.trim()
  if (sid === '') {
    return { ok: false, aborted: false, wasBusy: false, sessionId: '', error: '当前会话尚未建立有效 sessionId' }
  }
  const wasBusy = imActiveSessions.has(sid) || activeChildMeta.has(sid) || liveProgressByChild.has(sid)
  imAbortedSessions.add(sid)
  imSessionErrors.delete(sid)

  let signaled = false
  try {
    const sub = deps.resolve('subagents') as { interrupt?: (id: string, authority?: unknown) => unknown } | undefined
    if (typeof sub?.interrupt === 'function') {
      const anchorAgent = agentOfHandle(anchors.get(projectKey(storeProject))?.handle ?? null)
      if (anchorAgent != null) {
        await Promise.resolve(sub.interrupt(sid, { kind: 'ancestor', agent: anchorAgent }))
      } else {
        await Promise.resolve(sub.interrupt(sid))
      }
      signaled = true
    }
  } catch (e) {
    deps.log('abort im session: subagents.interrupt failed', {
      threadId, sessionId: sid, error: e instanceof Error ? e.message : String(e),
    })
  }

  const trySignalAgent = async (ag: unknown): Promise<void> => {
    if (ag == null || typeof ag !== 'object') return
    const obj = ag as Record<string, unknown>
    for (const fnName of ['interrupt', 'abort', 'cancel'] as const) {
      if (typeof obj[fnName] !== 'function') continue
      try {
        await Promise.resolve((obj[fnName] as () => unknown).call(obj))
        signaled = true
        return
      } catch (e) {
        deps.log(`abort im session: agent.${fnName} failed`, {
          threadId, sessionId: sid, error: e instanceof Error ? e.message : String(e),
        })
      }
    }
  }

  const handle = imAgentHandles.get(sid)
  if (handle?.agent != null) {
    await trySignalAgent(handle.agent)
  }
  if (!signaled) {
    try {
      const agents = deps.resolve('agents') as { get?: (id: string) => unknown } | undefined
      if (typeof agents?.get === 'function') {
        const liveAgent = await Promise.resolve(agents.get(sid))
        await trySignalAgent(liveAgent)
      }
    } catch (e) {
      deps.log('abort im session: agents.get failed', {
        threadId, sessionId: sid, error: e instanceof Error ? e.message : String(e),
      })
    }
  }

  const meta = activeChildMeta.get(sid)
  imActiveSessions.delete(sid)
  activeChildMeta.delete(sid)
  liveProgressByChild.delete(sid)
  bumpLiveStamp(storeProject)
  emitImEvent(storeProject, {
    type: 'done',
    threadId,
    ...(meta?.unitId != null ? { unitId: meta.unitId } : {}),
    sessionId: sid,
    status: 'done',
    aborted: true,
  })
  emitImEvent(storeProject, {
    type: 'thread_updated',
    threadId,
    ...(meta?.unitId != null ? { unitId: meta.unitId } : {}),
    sessionId: sid,
  })
  deps.log('abort im session completed', { threadId, sessionId: sid, wasBusy, signaled })
  return { ok: true, aborted: true, wasBusy, sessionId: sid }
}



