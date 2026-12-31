/**
 * 调度内核运行态底座（schedule 层）：依赖契约、工作区锚点会话缓存、并发状态表、中止控制器与实时遥测/SSE 事件总线。
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, statSync } from 'node:fs'
import { writeFileSyncRetry } from '../fsretry.js'
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { AiModelRoleId } from '../api.js'
import { projectKey } from '../artifact.js'
import { clearAllLiveAssistantStreams, clearLiveAssistantStream, getLiveAssistantStreamState, ingestAssistantStreamFrame } from './assistant-stream.js'
import { resolveEffectiveAiModel } from './ai-model-config.js'
import { parseModelField, parseReasoningEffort, type Board, type Unit, type ReasoningEffort } from '../schema.js'
import type { Scenario } from '../scenario.js'
import { notesOfEvents } from '../packet.js'
import type { RenderNote } from '../render.js'
import { clearDialog, inflight, inflightProjectKeys, requestAbort, requestUnitAbort } from '../control.js'
import { clearAllPluginSessions, clearScopedAgentLlmTarget, getScopedAgentLlmTarget, pluginSessionRoleOf, registerPluginSession, unregisterPluginSession, type ScopedAgentLlmTargetRef } from '../host-isolation.js'
import { clearImChatGuard, clearReadScope, imChatGuardOf, readScopeOf } from '../readscope.js'
import { HOME_IM_SCOPE } from '../imstore.js'
import type { AuditCheck } from '../aicheck.js'
import type { BuildXlsxBufferFn } from '../scriptrunner.js'
import { hostFree, hostLimitOf } from '../slots.js'
import type { SpawnFn } from '../spawn.js'
import { appendEvent, readAllEvents } from '../store.js'
import { existingMaterials, libraryDir, resolveMaterials } from '../materials.js'
import { attachMaterials, imageMediaTypeOf, type AttachBlock, type AttachOutcome } from '../attach.js'
import { desensitizePaths, extractChatMessagesFromEvents, formatLivePhase, inspectToolResultAnomaly, isHostIsolationDenialText, isReadscopeDenialText, isStructuredOutputToolName, matchPendingToPersisted, summarizeToolArgs, toolDoneLabel, toolPhaseLabel, type ChatMessageItem, type ChatToolSummary, type DiagAlert, type DiagCategory, type ImModelErrorSource } from '../session-diag.js'
import { estimateCallCost, normalizeModelRoute } from '../usage.js'
import { normalizeWorkspacePath } from '../workspaces.js'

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
  /** Prompt 190：显式覆写是否启用公共底座前置注入（缺省自动探测宿主 systemPrompt 与钩子状态） */
  sharedPrefixEnabled?: boolean
  /** 可选云同步写通知回调（避免 schedule 层值依赖 adapter 层） */
  cloudDaemon?: {
    notifyLocalProjectWrite?: (projectDir: string) => void
    notifyLocalAssetsWrite?: () => void
  }
  /** Prompt 268：读取已登记项目目录列表（用于 IM 助手轻护栏，避免 schedule 层值依赖 adapter 层） */
  listProtectedProjects?: () => string[]
  /** Prompt 398：是否强制启用直连对话驱动器（真实宿主设为 true；未传时按能力探测平滑兼容旧离线单测替身） */
  directAgent?: boolean
  /** Prompt 404：仅用于工作台 IM 助手（im 角色）在 setup(agentCtx) 中局部注册 22 个 solution_* 工具（由 bootstrap 层注入，保持 schedule 不依赖 adapter） */
  registerImSessionTools?: (agentCtx: unknown) => void
  /** Prompt 460：可选真公式 .xlsx 生成器（由 bootstrap 层注入，供脚本直出沙箱 ctx.kit.buildXlsxBuffer 使用，避免 schedule 反向依赖 docout） */
  buildXlsxBuffer?: BuildXlsxBufferFn
  /** 可选：单次子代理 dispose 兜底超时毫秒数（默认 5000，便于单测缩短等待） */
  disposeTimeoutMs?: number
  /** 可选：写手与受控子代理启动阶段超时毫秒数（默认 30000，便于单测注入短超时验证） */
  startTimeoutMs?: number
  /** 可选：覆盖 DSH 会话日志根目录（缺省回退 DSH_HOME / ~/.dsh，便于单测隔离不扫描本机真实会话目录） */
  dshHome?: string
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
 * 子代理路由（v0.49.0 / Prompt 159 & Prompt 505）：
 * 统一经 `resolveEffectiveAiModel(deps, role, unit)` 按四级优先级解析：
 * `unit` 显式覆盖 > 插件配置角色模型 > 插件配置全局默认 > 启动静态基线。
 *
 * 锚点会话继续走插件生效默认模型 + low（`agentOptionsOf(deps, null)`），不受单节点配置污染。
 */
export function agentOptionsOf(
  deps: DriverDeps,
  unit: Unit | null,
  role: AiModelRoleId = 'writer',
): { provider: string; model: string; reasoningEffort: ReasoningEffort } {
  const resolved = resolveEffectiveAiModel(deps, role, unit)
  return {
    provider: resolved.provider,
    model: resolved.model,
    reasoningEffort: resolved.effectiveReasoningEffort,
  }
}

interface HostLlmCatalogServiceLike {
  listProviders?: () => Promise<Array<{ id?: unknown } | string>> | Array<{ id?: unknown } | string>
  listModels?: (providerId: string) => Promise<Array<{ id?: unknown } | string>> | Array<{ id?: unknown } | string>
  resolveModelInfo?: (provider: string, model: string) => Promise<unknown> | unknown
}

interface LlmCatalogCacheEntry {
  at: number
  /** modelIdLower -> 宿主原始 providerId 列表 */
  providersByModelLower: Map<string, string[]>
  /** providerIdLower -> 该渠道下所有 modelIdLower 集合 */
  modelsByProviderLower: Map<string, Set<string>>
}

const LLM_CATALOG_CACHE_TTL_MS = 30_000
const llmCatalogCache = new WeakMap<object, LlmCatalogCacheEntry>()

function withLlmTimeout<T>(work: () => Promise<T> | T, timeoutMs = 2000): Promise<T> {
  return new Promise<T>((resolveP, rejectP) => {
    let done = false
    const t = setTimeout(() => {
      if (!done) { done = true; rejectP(new Error('llm service timeout')) }
    }, timeoutMs)
    if (typeof (t as { unref?: () => void }).unref === 'function') {
      (t as { unref: () => void }).unref()
    }
    Promise.resolve()
      .then(work)
      .then(
        (v) => { if (!done) { done = true; clearTimeout(t); resolveP(v) } },
        (e) => { if (!done) { done = true; clearTimeout(t); rejectP(e) } },
      )
  })
}

async function getHostLlmCatalogIndex(llm: HostLlmCatalogServiceLike): Promise<LlmCatalogCacheEntry | null> {
  if (typeof llm.listProviders !== 'function' || typeof llm.listModels !== 'function') return null
  const now = Date.now()
  const cached = llmCatalogCache.get(llm)
  if (cached != null && now - cached.at < LLM_CATALOG_CACHE_TTL_MS) {
    return cached
  }
  let rawProviders: unknown
  try {
    rawProviders = await withLlmTimeout(() => llm.listProviders!())
  } catch {
    return null
  }
  if (!Array.isArray(rawProviders) || rawProviders.length === 0) return null

  const providerIds: string[] = []
  const seenProv = new Set<string>()
  for (const item of rawProviders) {
    const pid = typeof item === 'string'
      ? item.trim()
      : (item != null && typeof item === 'object' && typeof (item as { id?: unknown }).id === 'string'
        ? String((item as { id: string }).id).trim()
        : '')
    if (pid === '' || seenProv.has(pid.toLowerCase())) continue
    seenProv.add(pid.toLowerCase())
    providerIds.push(pid)
  }
  if (providerIds.length === 0) return null

  const settled = await Promise.allSettled(
    providerIds.map(async (pid) => {
      const list = await withLlmTimeout(() => llm.listModels!(pid))
      return { pid, list: Array.isArray(list) ? list : [] }
    }),
  )
  const providersByModelLower = new Map<string, string[]>()
  const modelsByProviderLower = new Map<string, Set<string>>()
  for (const res of settled) {
    if (res.status !== 'fulfilled') continue
    const { pid, list } = res.value
    const pLower = pid.toLowerCase()
    let mSet = modelsByProviderLower.get(pLower)
    if (mSet == null) {
      mSet = new Set<string>()
      modelsByProviderLower.set(pLower, mSet)
    }
    for (const m of list) {
      const mid = typeof m === 'string'
        ? m.trim()
        : (m != null && typeof m === 'object' && typeof (m as { id?: unknown }).id === 'string'
          ? String((m as { id: string }).id).trim()
          : '')
      if (mid === '') continue
      const mLower = mid.toLowerCase()
      mSet.add(mLower)
      let owners = providersByModelLower.get(mLower)
      if (owners == null) {
        owners = []
        providersByModelLower.set(mLower, owners)
      }
      if (!owners.includes(pid)) owners.push(pid)
    }
  }
  const entry: LlmCatalogCacheEntry = { at: Date.now(), providersByModelLower, modelsByProviderLower }
  llmCatalogCache.set(llm, entry)
  return entry
}

async function resolveModelInfoSafe(
  llm: HostLlmCatalogServiceLike,
  provider: string,
  model: string,
): Promise<unknown | null> {
  if (typeof llm.resolveModelInfo !== 'function') return null
  try {
    const info = await withLlmTimeout(() => llm.resolveModelInfo!(provider, model))
    return info != null && typeof info === 'object' ? info : null
  } catch {
    return null
  }
}

/**
 * 异步模型能力校验封装（Prompt 159 / Prompt 505 / Prompt 513）：
 * 1. 按四级优先级（`unit > roles[role] > defaultModel > startupDefault`）解析生效模型；
 * 2. 结合宿主 `llm` 模型目录（30s TTL 进程内缓存）自动反查修正错配或缺失的 `provider`；
 * 3. 基于修正后的 `(provider, model)` 调 `llm.resolveModelInfo` 校验 `reasoning.efforts`，防御不兼容档位。
 */
export async function resolveAgentOptionsOf(
  deps: DriverDeps,
  unit: Unit | null,
  role: AiModelRoleId = 'writer',
): Promise<{ provider: string; model: string; reasoningEffort?: ReasoningEffort }> {
  const resolved = resolveEffectiveAiModel(deps, role, unit)
  const base = {
    provider: resolved.provider,
    model: resolved.model,
    reasoningEffort: resolved.effectiveReasoningEffort,
  }
  const rawEffort = resolved.explicitReasoningEffort
  const llm = deps.resolve('llm') as HostLlmCatalogServiceLike | undefined
  if (llm == null) return base

  let info: unknown | null = null
  if (base.model !== '') {
    const catalog = await getHostLlmCatalogIndex(llm)
    const modelLower = base.model.trim().toLowerCase()
    const provLower = base.provider.trim().toLowerCase()
    const catalogOwners = catalog?.providersByModelLower.get(modelLower) ?? []
    const catalogCurOwns = provLower !== '' && catalog?.modelsByProviderLower.get(provLower)?.has(modelLower) === true

    if (catalog != null && !catalogCurOwns && catalogOwners.length > 0) {
      const fromProvider = base.provider
      const toProvider = catalogOwners[0]
      if (toProvider !== '' && toProvider.toLowerCase() !== provLower) {
        base.provider = toProvider
        deps.log('auto-healed model provider from host llm catalog', {
          model: base.model,
          fromProvider,
          toProvider,
        })
      }
      info = await resolveModelInfoSafe(llm, base.provider, base.model)
    } else {
      info = await resolveModelInfoSafe(llm, base.provider, base.model)
      if (info == null && catalogOwners.length > 0) {
        const alt = catalogOwners.find((p) => p.toLowerCase() !== provLower)
        if (alt != null && alt !== '') {
          const fromProvider = base.provider
          base.provider = alt
          deps.log('auto-healed model provider from host llm catalog', {
            model: base.model,
            fromProvider,
            toProvider: alt,
          })
          info = await resolveModelInfoSafe(llm, base.provider, base.model)
        }
      }
    }
  } else {
    info = await resolveModelInfoSafe(llm, base.provider, base.model)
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

export const OUT_SCHEMA = {
  type: 'object',
  properties: { taskId: { type: 'string' }, summary: { type: 'string' } },
  required: ['taskId', 'summary'],
  additionalProperties: false,
}

/** 全量连跑锁：同一个项目同时只允许一个全量开工循环（`!isTargeted`）在跑（键统一走 projectKey） */
export const autoRunning = new Set<string>()
/** 活动波次计数：记录项目当前正在执行的 `runWave` 总数（含全量波次与单节并发波次） */
export const activeWaves = new Map<string, number>()
/** 同步占位表：已挑中、尚未完成 `trackUnit` 的 unitId（防快速连点超发与同节双派） */
export const reserving = new Map<string, Set<string>>()
/** 满槽待派队列：当前写池/宿主满载时暂存指定单元 id，槽位释放后自动续跑 */
export const pendingUnitQueue = new Map<string, { ids: Set<string>; deps: DriverDeps }>()
/** Prompt 301：全工作台共享单一调度锚点前缀与统一标题 */
export const SHARED_ANCHOR_PREFIX = 'wb-shared-'
export const SHARED_ANCHOR_TITLE = '方案工作台（调度锚点）'
const SHARED_ANCHOR_STATE_FILE = 'shared-anchor.json'

/** 判断会话 ID 是否为全工作台共享调度锚点（`wb-shared-*`） */
export function isSharedAnchorSessionId(id: string): boolean {
  return String(id ?? '').trim().startsWith(SHARED_ANCHOR_PREFIX)
}

/** 常驻锚点：子代理会话只在父会话在线时可写，所以跑完不能销毁父（键统一走 projectKey，同时记录建锚点时的 cwd 供复用校验） */
export interface CachedAnchor {
  handle: { agent: unknown; dispose(): Promise<void> }
  cwd: string
  sessionId?: string
}
export const anchors = new Map<string, CachedAnchor>()
/** Prompt 301：进程级共享调度锚点缓存（按 `projectKey(validDefaultAnchor)` 索引） */
export const sharedAnchors = new Map<string, CachedAnchor>()
/** `ensureAnchor` 并发单飞（single-flight），避免并发波次同时 `agents.create` 创建重复锚点 */
const anchorPending = new Map<string, Promise<{ ok: true; anchorAgent: unknown } | { ok: false; error: string }>>()
/** F-13：在飞写手的 AbortController（键统一走 projectKey → unitId），中止/超时立即触发 ac.abort() */
const inflightControllers = new Map<string, Map<string, AbortController>>()

export function registerController(project: string, unitId: string, ac: AbortController): void {
  const pk = projectKey(project)
  let m = inflightControllers.get(pk)
  if (m == null) {
    m = new Map<string, AbortController>()
    inflightControllers.set(pk, m)
  }
  m.set(unitId, ac)
}

export function unregisterController(project: string, unitId: string): void {
  const pk = projectKey(project)
  const m = inflightControllers.get(pk)
  if (m == null) return
  m.delete(unitId)
  if (m.size === 0) inflightControllers.delete(pk)
}

export function abortControllers(project: string, unitId?: string): void {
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

export interface DirectAgentControl {
  cancel: (cause: unknown) => void
  dispose: () => Promise<void>
  agent?: unknown
}

/** 进程内活体直连对话代理取消/释放表（childId → cancel/dispose），彻底脱离父调度锚点 */
export const activeDirectAgents = new Map<string, DirectAgentControl>()

/** 取消在飞直连代理；命中返回 true，未命中返回 false（交由旧 subagents.interrupt 兜底） */
export function cancelDirectAgent(
  childId: string,
  kind: 'user' | 'hook' | 'parent' = 'user',
  reason?: string,
): boolean {
  const id = String(childId ?? '').trim()
  if (id === '') return false
  const entry = activeDirectAgents.get(id)
  if (entry == null) return false
  try {
    entry.cancel(kind === 'hook' ? { kind: 'hook', reason: reason ?? 'sentinel' } : { kind })
  } catch { /* 忽略取消异常 */ }
  return true
}

export interface DisposeActivationStatus {
  /** true = 在 timeoutMs 内完成 dispose；false = 超时未完，需按 Fail-Closed 延迟回收 */
  disposed: boolean
  /** 底层 act.dispose() 的最终 settle Promise（已吞掉异常，防 unhandledRejection） */
  done: Promise<void>
}

/**
 * 带超时状态与最终 settle 句柄的 activation 销毁辅助：
 *  - 在 `timeoutMs`（默认 5000ms）内 settle：清定时器并返回 `{ disposed: true, done }`；
 *  - 超时未完：触发可选 `onTimeout()` 并返回 `{ disposed: false, done }`，调用方可基于 `done.finally(...)`
 *    延迟回收沙箱/会话登记，确保尚未真正退出的僵尸子代理保持 Fail-Closed 封锁态。
 */
export async function disposeActivationWithStatus(
  act: { dispose?: () => Promise<void> | void } | null | undefined,
  timeoutMs = 5000,
  onTimeout?: () => void,
): Promise<DisposeActivationStatus> {
  if (act == null || typeof act.dispose !== 'function') {
    return { disposed: true, done: Promise.resolve() }
  }
  const ms = typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) && timeoutMs > 0
    ? Math.floor(timeoutMs)
    : 5000

  const done: Promise<void> = Promise.resolve()
    .then(() => act.dispose!())
    .then(
      () => undefined,
      () => undefined,
    )

  return await new Promise<DisposeActivationStatus>((resolveP) => {
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      try { onTimeout?.() } catch { /* 忽略超时回调异常 */ }
      resolveP({ disposed: false, done })
    }, ms)
    done.then(() => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolveP({ disposed: true, done })
    })
  })
}

/** 卸载兜底：取消并释放全部残留活体直连对话代理 */
export async function disposeAllDirectAgents(): Promise<void> {
  const snapshot = [...activeDirectAgents.entries()]
  activeDirectAgents.clear()
  for (const [, entry] of snapshot) {
    try { entry.cancel({ kind: 'disposed' }) } catch { /* 忽略 */ }
    try { await entry.dispose() } catch { /* 忽略 */ }
  }
}

/**
 * DSH 0.4.0-rc.2 `workspace/session-stop` 协调释放：
 * 按宿主请求的 `sessionIds` 列表取消并释放命中的活体直连代理、IM 句柄与锚点句柄，
 * 避免归档（`stopActivity: true`）或永久删除会话时写锁被插件句柄阻塞。
 */
export async function disposeLiveSessions(
  sessionIds: readonly string[],
  timeoutMs = 5000,
): Promise<number> {
  const targets = new Set<string>()
  for (const raw of sessionIds) {
    const sid = String(raw ?? '').trim()
    if (sid !== '') targets.add(sid)
  }
  if (targets.size === 0) return 0

  let released = 0
  const tasks: Array<Promise<void>> = []

  for (const sid of targets) {
    const direct = activeDirectAgents.get(sid)
    if (direct != null) {
      activeDirectAgents.delete(sid)
      released += 1
      tasks.push((async () => {
        try { direct.cancel({ kind: 'disposed' }) } catch { /* 忽略取消异常 */ }
        await disposeActivationWithStatus({ dispose: direct.dispose }, timeoutMs)
      })())
    }
    tasks.push((async () => {
      const hit = await disposeImSessionHandle(sid, timeoutMs)
      if (hit) released += 1
    })())
  }

  const anchorSidOf = (entry: CachedAnchor): string => {
    const direct = String(entry.sessionId ?? '').trim()
    if (direct !== '') return direct
    const ag = entry.handle?.agent as { id?: unknown; session?: { id?: unknown } } | undefined
    if (typeof ag?.id === 'string' && ag.id.trim() !== '') return ag.id.trim()
    if (typeof ag?.session?.id === 'string' && ag.session.id.trim() !== '') return ag.session.id.trim()
    return ''
  }
  const disposedAnchors = new Set<unknown>()
  for (const [k, entry] of [...anchors.entries()]) {
    if (!targets.has(anchorSidOf(entry))) continue
    anchors.delete(k)
    clearDialog(k)
    if (!disposedAnchors.has(entry.handle)) {
      disposedAnchors.add(entry.handle)
      released += 1
      tasks.push(disposeActivationWithStatus(entry.handle, timeoutMs).then(() => undefined))
    }
  }
  for (const [ck, entry] of [...sharedAnchors.entries()]) {
    if (!targets.has(anchorSidOf(entry))) continue
    sharedAnchors.delete(ck)
    if (!disposedAnchors.has(entry.handle)) {
      disposedAnchors.add(entry.handle)
      released += 1
      tasks.push(disposeActivationWithStatus(entry.handle, timeoutMs).then(() => undefined))
    }
  }

  if (tasks.length > 0) {
    await Promise.allSettled(tasks)
  }
  return released
}

/** 插件卸载时统一释放（对共享锚点句柄做去重，避免多次 dispose） */
export async function disposeAnchors(): Promise<void> {
  pendingUnitQueue.clear()
  anchorPending.clear()
  await disposeAllDirectAgents()
  for (const k of [...imAgentHandles.keys()]) {
    await disposeImSessionHandle(k)
  }
  imActiveSessions.clear()
  imAbortedSessions.clear()
  const disposed = new Set<unknown>()
  for (const [k, h] of anchors) {
    if (!disposed.has(h.handle)) {
      disposed.add(h.handle)
      try { await h.handle.dispose() } catch { /* 忽略 */ }
    }
    clearDialog(k)
    anchors.delete(k)
  }
  for (const [ck, h] of sharedAnchors) {
    if (!disposed.has(h.handle)) {
      disposed.add(h.handle)
      try { await h.handle.dispose() } catch { /* 忽略 */ }
    }
    sharedAnchors.delete(ck)
  }
  clearAllPluginSessions()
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
  explicitTitle?: string,
): void {
  try {
    const titles = deps.resolve('sessionTitle') as { rename?: (session: unknown, title: string) => unknown } | undefined
    if (titles == null || typeof titles.rename !== 'function') return
    const agent = agentOfHandle(handle) as { session?: unknown } | null
    const session = agent?.session
    if (session == null) return
    const title = (explicitTitle ?? '').trim() !== ''
      ? explicitTitle!.trim()
      : (((board.plan?.name ?? '').trim() !== '' ? board.plan.name.trim() : basename(project)) + '（方案工作台）')
    titles.rename(session, title)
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
export function writingCountOf(project: string): number {
  const pk = projectKey(project)
  const set = new Set<string>(inflight(project).map((x) => x.id))
  const res = reserving.get(pk)
  if (res != null) for (const id of res) set.add(id)
  return set.size
}

/** 同步释放一个或多个已占位的 unitId */
export function releaseReserved(project: string, ids: Iterable<string>): void {
  const pk = projectKey(project)
  const set = reserving.get(pk)
  if (set == null) return
  for (const id of ids) set.delete(id)
  if (set.size === 0) reserving.delete(pk)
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
  let missingFallbackLogged = false
  for (const item of list) {
    if (cancelDirectAgent(item.childId, 'user')) {
      n += 1
      continue
    }
    if (sub?.interrupt == null || anchorAgent == null) {
      if (!missingFallbackLogged) {
        missingFallbackLogged = true
        deps.log('abort: 缺少 interrupt 能力，只停派新单元', { runId: 'abort', project })
      }
      continue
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
 * 中止**单个节点**（V1.0）：只置这个节点的标记 + 中断它自己的子代理。
 * 同一轮其它节点照常跑；结算时按 wasAborted 分支回 planned/rework（attempts 回退）。
 */
export async function abortUnit(project: string, id: string, deps: DriverDeps): Promise<UnitAbortResult> {
  const item = inflight(project).find((x) => x.id === id)
  if (item == null) return { ok: false, aborted: false, error: '这一节没在跑' }
  requestUnitAbort(project, id)
  abortControllers(project, id)
  if (cancelDirectAgent(item.childId, 'user')) {
    deps.log('abort unit requested (direct)', { id, childId: item.childId })
    return { ok: true, aborted: true }
  }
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
export interface ReviewAudit {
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
export const reviewing = new Map<string, Set<string>>()
/** F-21：在飞审稿的子代理会话 id（projectKey → Set<rcid>），供 /unit/usage 并入 live */
const reviewSessions = new Map<string, Set<string>>()

export function reviewSet(project: string): Set<string> {
  const pk = projectKey(project)
  let set = reviewing.get(pk)
  if (set == null) {
    set = new Set<string>()
    reviewing.set(pk, set)
  }
  return set
}

export function addReviewSession(project: string, rcid: string): void {
  if (rcid === '') return
  const pk = projectKey(project)
  let set = reviewSessions.get(pk)
  if (set == null) {
    set = new Set<string>()
    reviewSessions.set(pk, set)
  }
  set.add(rcid)
}

export function removeReviewSession(project: string, rcid: string): void {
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
export async function attachFor(
  project: string,
  u: Unit,
  deps: DriverDeps,
  opts?: { board?: Board | null; scenario?: Scenario | null },
): Promise<AttachOutcome> {
  try {
    const mats = existingMaterials(resolveMaterials(project, u, opts))
    // Prompt 405：直连模式下内置 read 已支持纯 TS 直读 .docx/.doc/.xlsx/.pdf/.pptx，
    // 仅将图片素材提交给 attachMaterials 挂载多模态图像块，避免文档类生成 <home>/.dsh/attachments 影子路径诱发越界试探。
    const targetMats = deps.directAgent === true
      ? mats.filter((m) => imageMediaTypeOf(m.name) != null)
      : mats
    if (deps.directAgent === true && targetMats.length === 0) {
      return { blocks: [], attached: [], degraded: [] }
    }
    const out = await attachMaterials({
      materials: targetMats.map((m) => ({ abs: m.abs, name: m.name })),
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
export function promptOf(text: string, att: AttachOutcome): unknown[] {
  const out: unknown[] = [{ type: 'text', text }]
  for (const b of att.blocks) out.push(b)
  return out
}

/** T-25：evidence 只留最近 N 条 —— 以前无上限，长跑项目的板子会一直变胖 */
const EVIDENCE_KEEP = 20
export function pushEvidence(node: Unit, item: Record<string, unknown>): void {
  node.evidence = [...(Array.isArray(node.evidence) ? node.evidence : []), item].slice(-EVIDENCE_KEEP)
}

/**
 * 读该节点的**全部**交代（按时间从早到晚）。
 *
 * 事件流是唯一真源：`node.note` 只是最后一条（前端输入框回填用），
 * 只注入它会让「我交代过 N 条」变成子代理只看到最后一条（v0.18.0 查出的真 bug）。
 * 读事件放在 driver（调用方）做，render.ts 保持纯函数。
 */
export function unitNotes(project: string, unitId: string): RenderNote[] {
  try { return notesOfEvents(readAllEvents(project), unitId) } catch { return [] }
}

/**
 * T-25（2026-11-17）：波内共享的事件快照。
 *
 * 以前每个单元派工时都调 `unitNotes` → 每节 readAllEvents 一次（整份 jsonl 读盘 + 逐行 parse）。
 * 20 节就是 20 次全量解析，O(N²)。现在一波只读一次，按 unitId 记忆化。
 */
export function notesCacheOf(project: string): (unitId: string) => RenderNote[] {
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
interface SharedAnchorRecord {
  sessionId: string
  cwd: string
  updatedAt: string
}

/** Prompt 399：静默清理插件自有 `<stateDir>/shared-anchor.json` 历史索引（绝不触碰宿主 `<DSH_HOME>/sessions/`） */
export function cleanupLegacySharedAnchorState(stateDir: string): boolean {
  const dir = String(stateDir ?? '').trim()
  if (dir === '') return false
  const file = join(dir, SHARED_ANCHOR_STATE_FILE)
  try {
    if (!existsSync(file)) return false
    rmSync(file, { force: true })
    return true
  } catch {
    return false
  }
}

function readSharedAnchorState(stateDir?: string): SharedAnchorRecord | null {
  const dir = String(stateDir ?? '').trim()
  if (dir === '') return null
  try {
    const raw: unknown = JSON.parse(readFileSync(join(dir, SHARED_ANCHOR_STATE_FILE), 'utf8'))
    if (raw == null || typeof raw !== 'object' || Array.isArray(raw)) return null
    const rec = raw as { sessionId?: unknown; cwd?: unknown; updatedAt?: unknown }
    if (typeof rec.sessionId !== 'string' || typeof rec.cwd !== 'string') return null
    const sessionId = rec.sessionId.trim()
    const cwd = rec.cwd.trim()
    if (sessionId === '' || cwd === '') return null
    return {
      sessionId,
      cwd,
      updatedAt: typeof rec.updatedAt === 'string' ? rec.updatedAt : '',
    }
  } catch {
    return null
  }
}

function writeSharedAnchorState(stateDir: string | undefined, sessionId: string, cwd: string): void {
  const dir = String(stateDir ?? '').trim()
  if (dir === '' || sessionId === '' || cwd === '') return
  try {
    mkdirSync(dir, { recursive: true })
    const payload: SharedAnchorRecord = { sessionId, cwd, updatedAt: new Date().toISOString() }
    writeFileSyncRetry(join(dir, SHARED_ANCHOR_STATE_FILE), JSON.stringify(payload, null, 2), 'utf8')
  } catch { /* 忽略状态落盘异常，不阻断派工 */ }
}

/** F-17：读-合并-写项目 `.plan-board/workbench.json`，保留 `chatSessionId` 等已有字段 */
function writeProjectWorkbenchAnchor(project: string, anchorSessionId: string, anchorCwd: string): void {
  if (anchorSessionId === '' || anchorCwd === '') return
  const anchorStateFile = join(project, '.plan-board', 'workbench.json')
  try {
    let prev: Record<string, unknown> = {}
    try {
      const raw: unknown = JSON.parse(readFileSync(anchorStateFile, 'utf8'))
      if (raw != null && typeof raw === 'object' && !Array.isArray(raw)) prev = raw as Record<string, unknown>
    } catch { /* 首次或坏文件按空对象 */ }
    if (prev.anchorSessionId === anchorSessionId && prev.cwd === anchorCwd) return
    mkdirSync(join(project, '.plan-board'), { recursive: true })
    writeFileSyncRetry(
      anchorStateFile,
      JSON.stringify({ ...prev, anchorSessionId, cwd: anchorCwd, updatedAt: new Date().toISOString() }, null, 2),
      'utf8',
    )
  } catch { /* 忽略 */ }
}

function resolveAnchorSessionId(entry: CachedAnchor): string {
  if (typeof entry.sessionId === 'string' && entry.sessionId.trim() !== '') return entry.sessionId.trim()
  const ag = agentOfHandle(entry.handle) as { id?: unknown } | null
  return typeof ag?.id === 'string' ? ag.id.trim() : ''
}

function extractExposedAnchorCwd(handle: unknown, agent: unknown): string {
  const candidates: unknown[] = [
    (handle as { cwd?: unknown } | null)?.cwd,
    (agent as { cwd?: unknown } | null)?.cwd,
    (agent as { session?: { cwd?: unknown } } | null)?.session?.cwd,
  ]
  for (const c of candidates) {
    if (typeof c === 'string' && c.trim() !== '') return c.trim()
  }
  return ''
}

function isHandleStillShared(handle: unknown, excludePk: string): boolean {
  for (const entry of sharedAnchors.values()) {
    if (entry.handle === handle) return true
  }
  for (const [k, entry] of anchors) {
    if (k !== excludePk && entry.handle === handle) return true
  }
  return false
}

function resolveLiveAgent(
  agents: { get?(id: string): unknown },
  handle: unknown,
): unknown | null {
  let anchorAgent = agentOfHandle(handle)
  if (anchorAgent == null) return null
  try {
    const aid = String((anchorAgent as { id?: unknown }).id ?? '')
    if (aid !== '' && typeof agents.get === 'function') {
      const live = agents.get(aid)
      if (live != null) anchorAgent = live
    }
  } catch { /* 没有 get 就用句柄里的 agent */ }
  return anchorAgent
}

function resolveValidDefaultAnchor(project: string, deps: DriverDeps): string {
  const raw = String(deps.anchorCwd ?? '').trim()
  if (raw === '' || !isAbsolute(raw) || !isSameOrAncestorDir(raw, project)) return ''
  if (!existsSync(raw)) {
    try { mkdirSync(raw, { recursive: true }) } catch { /* 忽略 */ }
  }
  return isValidExistingDir(raw) ? resolve(raw) : ''
}

/**
 * F-12 / Prompt 301：确保项目有活的锚点 agent（供 runWave、retryReview、runScopedSubagent 共用）。
 *  - 受管项目（位于 `deps.anchorCwd` 内）：统一共享同 1 条常驻调度锚点（`wb-shared-*`），支持跨重启安全 `resume` 与单飞并发锁；
 *  - 外部独立项目：保持原按项目独立建锚点行为不变。
 */
export async function ensureAnchor(
  project: string,
  board: Board,
  deps: DriverDeps,
  runId: string,
): Promise<{ ok: true; anchorAgent: unknown } | { ok: false; error: string }> {
  const pk = projectKey(project)
  const cached = anchors.get(pk) ?? null
  const cachedCwdOutside = cached != null && agentOfHandle(cached.handle) != null && !isSameOrAncestorDir(cached.cwd, project)
  const validDefault = cachedCwdOutside ? '' : resolveValidDefaultAnchor(project, deps)
  const lockKey = validDefault !== '' ? 'shared:' + projectKey(validDefault) : pk
  const pending = anchorPending.get(lockKey)
  if (pending != null) {
    const res = await pending
    if (res.ok && validDefault !== '') {
      const shared = sharedAnchors.get(projectKey(validDefault))
      if (shared != null) {
        anchors.set(pk, shared)
        const sid = resolveAnchorSessionId(shared)
        if (sid !== '') writeProjectWorkbenchAnchor(project, sid, shared.cwd)
      }
    }
    return res
  }
  const task = ensureAnchorInner(project, board, deps, runId, validDefault)
  anchorPending.set(lockKey, task)
  try {
    return await task
  } finally {
    if (anchorPending.get(lockKey) === task) anchorPending.delete(lockKey)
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
  preResolvedDefaultAnchor: string,
): Promise<{ ok: true; anchorAgent: unknown } | { ok: false; error: string }> {
  const pk = projectKey(project)
  const agents = deps.resolve('agents') as {
    create(o: unknown): Promise<{ agent: unknown; dispose(): Promise<void> }>
    resume?(o: unknown): Promise<{ agent: unknown; dispose(): Promise<void> }>
    get?(id: string): unknown
  } | undefined
  if (agents == null) return { ok: false, error: '缺少锚点或子代理服务' }

  const cached = anchors.get(pk) ?? null
  let forceProjectCwd = false
  try {
    if (cached != null && agentOfHandle(cached.handle) != null && isSameOrAncestorDir(cached.cwd, project)) {
      const liveAgent = resolveLiveAgent(agents, cached.handle)
      if (liveAgent != null) {
        deps.log('anchor reused', { sessionId: resolveAnchorSessionId(cached), cwd: cached.cwd })
        return { ok: true, anchorAgent: liveAgent }
      }
    }
    if (cached != null) {
      const cwdOutside = agentOfHandle(cached.handle) != null && !isSameOrAncestorDir(cached.cwd, project)
      anchors.delete(pk)
      if (cwdOutside) {
        // 单项目故障隔离：若该句柄仍被共享锚点或其它受管项目引用，仅解除本项目映射，严禁销毁共享句柄
        if (!isHandleStillShared(cached.handle, pk)) {
          try { await cached.handle.dispose() } catch { /* 忽略 */ }
        }
        forceProjectCwd = true
        deps.log('stale cached anchor cwd disposed', { cwd: cached.cwd, project })
        appendEvent(project, { kind: 'anchor_cwd_mismatch', cwd: cached.cwd, project, note: '缓存锚点 cwd 不覆盖当前项目，重建', runId })
      } else {
        for (const [ck, entry] of sharedAnchors) {
          if (entry.handle === cached.handle) sharedAnchors.delete(ck)
        }
        if (!isHandleStillShared(cached.handle, pk)) {
          try { await cached.handle.dispose() } catch { /* 忽略 */ }
        }
        appendEvent(project, { kind: 'anchor_unusable', note: '内存里的锚点句柄没有 agent，重建', runId })
      }
    }

    const validDefaultAnchor = forceProjectCwd ? '' : preResolvedDefaultAnchor

    // Prompt 301：受管项目（位于 deps.anchorCwd 内）统一共享单一调度锚点，跨重启安全 resume 复用
    if (validDefaultAnchor !== '') {
      const ck = projectKey(validDefaultAnchor)
      const cachedShared = sharedAnchors.get(ck) ?? null
      if (cachedShared != null) {
        const sharedAgent = resolveLiveAgent(agents, cachedShared.handle)
        if (sharedAgent != null) {
          anchors.set(pk, cachedShared)
          const sid = resolveAnchorSessionId(cachedShared)
          if (sid !== '') {
            registerPluginSession(sid, 'anchor')
            writeProjectWorkbenchAnchor(project, sid, cachedShared.cwd)
          }
          deps.log('shared anchor reused', { sessionId: sid, cwd: cachedShared.cwd })
          return { ok: true, anchorAgent: sharedAgent }
        }
        try { await cachedShared.handle.dispose() } catch { /* 忽略 */ }
        sharedAnchors.delete(ck)
      }

      const saved = readSharedAnchorState(deps.stateDir)
      if (
        saved != null
        && isSharedAnchorSessionId(saved.sessionId)
        && normalizeWorkspacePath(saved.cwd) === normalizeWorkspacePath(validDefaultAnchor)
        && typeof agents.resume === 'function'
      ) {
        registerPluginSession(saved.sessionId, 'anchor')
        try {
          const resumed = await agents.resume({
            resumeSessionId: saved.sessionId,
            agentOptions: agentOptionsOf(deps, null),
          })
          const resumedAgent = resolveLiveAgent(agents, resumed)
          const exposedCwd = extractExposedAnchorCwd(resumed, resumedAgent)
          const cwdMatches = exposedCwd === '' || normalizeWorkspacePath(exposedCwd) === normalizeWorkspacePath(validDefaultAnchor)
          if (resumedAgent != null && cwdMatches) {
            const resumedSid = String((resumedAgent as { id?: unknown }).id ?? '').trim()
            if (resumedSid !== '' && resumedSid !== saved.sessionId) {
              registerPluginSession(resumedSid, 'anchor')
            }
            nameAnchorSession(deps, resumed, project, board, SHARED_ANCHOR_TITLE)
            const entry: CachedAnchor = { handle: resumed, cwd: validDefaultAnchor, sessionId: saved.sessionId }
            sharedAnchors.set(ck, entry)
            anchors.set(pk, entry)
            writeProjectWorkbenchAnchor(project, saved.sessionId, validDefaultAnchor)
            deps.log('shared anchor resumed', { sessionId: saved.sessionId, cwd: validDefaultAnchor })
            return { ok: true, anchorAgent: resumedAgent }
          }
          unregisterPluginSession(saved.sessionId)
          try { await (resumed as { dispose?: () => Promise<void> })?.dispose?.() } catch { /* 忽略 */ }
          deps.log('shared_anchor_resume_fallback', {
            sessionId: saved.sessionId,
            reason: resumedAgent == null ? 'no-agent' : 'cwd-mismatch',
          })
        } catch (e) {
          unregisterPluginSession(saved.sessionId)
          deps.log('shared_anchor_resume_fallback', {
            sessionId: saved.sessionId,
            error: e instanceof Error ? e.message : String(e),
          })
        }
      }

      const anchorSessionId = SHARED_ANCHOR_PREFIX + runId
      registerPluginSession(anchorSessionId, 'anchor')
      let created: { agent: unknown; dispose(): Promise<void> }
      try {
        created = await agents.create({
          sessionId: anchorSessionId,
          meta: { cwd: validDefaultAnchor, agentPreset: deps.agentPreset },
          agentOptions: agentOptionsOf(deps, null),
        })
      } catch (createErr) {
        unregisterPluginSession(anchorSessionId)
        throw createErr
      }
      const createdAgent = resolveLiveAgent(agents, created)
      if (createdAgent == null) {
        unregisterPluginSession(anchorSessionId)
        const keys = Object.keys((created ?? {}) as object).join(',')
        appendEvent(project, { kind: 'anchor_create_unusable', sessionId: anchorSessionId, keys, runId })
        return { ok: false, error: '建锚点失败：agents.create 没返回 agent（返回键：' + keys + '）' }
      }
      const createdSid = String((createdAgent as { id?: unknown }).id ?? '').trim()
      if (createdSid !== '' && createdSid !== anchorSessionId) {
        registerPluginSession(createdSid, 'anchor')
      }
      nameAnchorSession(deps, created, project, board, SHARED_ANCHOR_TITLE)
      writeSharedAnchorState(deps.stateDir, anchorSessionId, validDefaultAnchor)
      writeProjectWorkbenchAnchor(project, anchorSessionId, validDefaultAnchor)
      const entry: CachedAnchor = { handle: created, cwd: validDefaultAnchor, sessionId: anchorSessionId }
      sharedAnchors.set(ck, entry)
      anchors.set(pk, entry)
      deps.log('shared anchor created', { sessionId: anchorSessionId, cwd: validDefaultAnchor })
      return { ok: true, anchorAgent: createdAgent }
    }

    // 外部独立项目：保持原独立锚点行为不变
    let anchorCwd = ''
    if (forceProjectCwd) {
      anchorCwd = resolve(project)
    } else {
      let boundCwd = ''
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
      anchorCwd = boundCwd !== '' ? boundCwd : resolve(project)
    }

    const anchorSessionId = 'wb-' + runId
    registerPluginSession(anchorSessionId, 'anchor')
    let anchor: { agent: unknown; dispose(): Promise<void> }
    try {
      anchor = await agents.create({
        sessionId: anchorSessionId,
        meta: { cwd: anchorCwd, agentPreset: deps.agentPreset },
        agentOptions: agentOptionsOf(deps, null),
      })
    } catch (createErr) {
      unregisterPluginSession(anchorSessionId)
      throw createErr
    }
    const anchorAgent = resolveLiveAgent(agents, anchor)
    if (anchorAgent == null) {
      unregisterPluginSession(anchorSessionId)
      const keys = Object.keys((anchor ?? {}) as object).join(',')
      appendEvent(project, { kind: 'anchor_create_unusable', sessionId: anchorSessionId, keys, runId })
      return { ok: false, error: '建锚点失败：agents.create 没返回 agent（返回键：' + keys + '）' }
    }
    const actualAnchorSid = String((anchorAgent as { id?: unknown }).id ?? '').trim()
    if (actualAnchorSid !== '' && actualAnchorSid !== anchorSessionId) {
      registerPluginSession(actualAnchorSid, 'anchor')
    }
    nameAnchorSession(deps, anchor, project, board)
    writeProjectWorkbenchAnchor(project, anchorSessionId, anchorCwd)
    deps.log('anchor created', { sessionId: anchorSessionId, cwd: anchorCwd })
    anchors.set(pk, { handle: anchor, cwd: anchorCwd, sessionId: anchorSessionId })
    return { ok: true, anchorAgent }
  } catch (e) {
    return { ok: false, error: '建锚点失败：' + (e instanceof Error ? e.message : String(e)) }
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
  lastTokPerSec?: number
  turns?: number
  provider?: string
  model?: string
  reasoningEffort?: string
  alert?: LiveProgressAlert
  /** 环形保留最近 30 条实时工具调用轨迹 */
  recentTools?: ChatToolSummary[]
  /** 累计各工具调用次数 */
  toolCounts?: Record<string, number>
}

/** 纯内存实时运行态表（零磁盘轮询）：childId → 当前步数 / 阶段提示 / 用量 / 熔断告警 */
export const liveProgressByChild = new Map<string, LiveProgressEntry>()

export interface ActiveChildMeta {
  project: string
  unitId?: string
  threadId: string
  role: 'write' | 'review' | 'idea'
  expectedProvider?: string
  expectedModel?: string
  expectedReasoningEffort?: string
  deps: DriverDeps
  ac?: AbortController
  readscopeDenials: number
  hostIsolationDenials: number
  consecutiveToolErrors: number
  lastErrorTool: string
  lastStepStartMs: number
  stepFirstChunkMs?: number
  stepLastChunkMs?: number
  stepChunkCount?: number
  totalGenMs: number
  totalGenOut: number
  abortedBySentinel?: boolean
  /** 是否已收到宿主真实 step/start 事件（收到后禁止用并行 toolCalls 虚增 step） */
  hasStepEvents?: boolean
  /** 当前轮次内的步数（turn/start 重置为 0，用于单轮空转检测，避免跨轮累计误报） */
  turnSteps?: number
  /** 当前轮次内工具回报步数（无 step/start 兜底，turn/start 重置为 0） */
  turnToolSteps?: number
  /** 当前步流式 tool-call-delta 按块键缓存的工具名（后续 delta 可能省略 name） */
  streamingToolNames?: Record<string, string>
  /** 上次 assistant/chunk 推送 SSE 的时间戳（用于 400ms 节流） */
  lastChunkEmitMs?: number
}

export const activeChildMeta = new Map<string, ActiveChildMeta>()
const unitAlertByKey = new Map<string, LiveProgressAlert>()
/** 记录每个 childId 归属的 (projectKey, unitId)，保证 unregisterLiveChild 后清理告警仍能命中残留 liveProgressByChild 条目 */
const liveChildOwner = new Map<string, { projectKey: string; unitId?: string }>()
const liveProgressStamp = new Map<string, number>()

export interface ImPushEvent {
  type: 'progress' | 'alert' | 'message' | 'thread_updated' | 'done' | 'error'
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

export interface ImAgentOptionsSnapshot {
  provider: string
  model: string
  reasoningEffort?: ReasoningEffort
}

export interface ImAgentHandleEntry {
  agent: unknown
  dispose?: () => Promise<void>
  projectKey?: string
  threadId?: string
  lastUsedAt?: number
  agentOptions?: ImAgentOptionsSnapshot
  llmTargetRef?: ScopedAgentLlmTargetRef
}

export const DEFAULT_MAX_IM_HANDLES = 10
export const DEFAULT_IM_HANDLE_IDLE_MS = 30 * 60 * 1000

const imListeners = new Map<string, Set<(ev: ImPushEvent) => void>>()
const imPendingMessages = new Map<string, ChatMessageItem[]>()
export const imAgentHandles = new Map<string, ImAgentHandleEntry>()
export const imActiveSessions = new Set<string>()
export const imAbortedSessions = new Set<string>()
export interface ImSessionErrorMeta {
  atMs: number
  source?: ImModelErrorSource
}

export const imSessionErrors = new Map<string, string>()
export const imSessionErrorMeta = new Map<string, ImSessionErrorMeta>()

function normalizeImScopeProjectKey(project?: string): string | undefined {
  const raw = String(project ?? '').trim()
  if (raw === '') return undefined
  if (raw === HOME_IM_SCOPE) return HOME_IM_SCOPE
  return projectKey(raw)
}

function matchesProjectKeyOrSub(targetPk: string, candidateRaw: string | undefined | null): boolean {
  const raw = String(candidateRaw ?? '').trim()
  if (raw === '' || raw === HOME_IM_SCOPE) return false
  const t = targetPk.replace(/\\/g, '/').replace(/\/+$/, '')
  const c = projectKey(raw).replace(/\\/g, '/').replace(/\/+$/, '')
  if (t === '' || c === '') return false
  return c === t || c.startsWith(t + '/')
}

function sessionBelongsToProject(sid: string, targetPk: string): boolean {
  const handle = imAgentHandles.get(sid)
  if (handle?.projectKey != null && handle.projectKey !== HOME_IM_SCOPE && matchesProjectKeyOrSub(targetPk, handle.projectKey)) {
    return true
  }
  const guard = imChatGuardOf(sid)
  if (guard != null) {
    if (guard.scopeProject != null && guard.scopeProject !== HOME_IM_SCOPE && matchesProjectKeyOrSub(targetPk, guard.scopeProject)) {
      return true
    }
    if (guard.scopeProject !== HOME_IM_SCOPE && guard.sessionCwd != null && matchesProjectKeyOrSub(targetPk, guard.sessionCwd)) {
      return true
    }
  }
  const rs = readScopeOf(sid)
  if (rs != null && matchesProjectKeyOrSub(targetPk, rs.project)) {
    return true
  }
  const meta = activeChildMeta.get(sid)
  if (meta != null && meta.project !== HOME_IM_SCOPE && matchesProjectKeyOrSub(targetPk, meta.project)) {
    return true
  }
  const owner = liveChildOwner.get(sid)
  if (owner != null && owner.projectKey !== HOME_IM_SCOPE && matchesProjectKeyOrSub(targetPk, owner.projectKey)) {
    return true
  }
  return false
}

function resolveLiveProjectKey(raw: string | undefined | null): string | null {
  const s = String(raw ?? '').trim()
  if (s === '' || s === HOME_IM_SCOPE) return null
  const pk = projectKey(s)
  return pk === '' || pk === HOME_IM_SCOPE ? null : pk
}

function projectKeyOfImSession(sid: string): string | null {
  const handle = imAgentHandles.get(sid)
  if (handle?.projectKey === HOME_IM_SCOPE) return null
  const fromHandle = resolveLiveProjectKey(handle?.projectKey)
  if (fromHandle != null) return fromHandle

  const guard = imChatGuardOf(sid)
  if (guard != null) {
    if (guard.scopeProject === HOME_IM_SCOPE) return null
    const fromScope = resolveLiveProjectKey(guard.scopeProject)
    if (fromScope != null) return fromScope
    const fromCwd = resolveLiveProjectKey(guard.sessionCwd)
    if (fromCwd != null) return fromCwd
  }

  const rs = readScopeOf(sid)
  const fromRs = resolveLiveProjectKey(rs?.project)
  if (fromRs != null) return fromRs

  const meta = activeChildMeta.get(sid)
  if (meta != null) {
    if (meta.project === HOME_IM_SCOPE) return null
    const fromMeta = resolveLiveProjectKey(meta.project)
    if (fromMeta != null) return fromMeta
  }

  const owner = liveChildOwner.get(sid)
  if (owner != null) {
    if (owner.projectKey === HOME_IM_SCOPE) return null
    const fromOwner = resolveLiveProjectKey(owner.projectKey)
    if (fromOwner != null) return fromOwner
  }
  return null
}

/** 检查是否存在归属指定项目（路径规范化匹配或子路径）的在飞 IM 会话轮次 */
export function hasActiveImSessionForProject(projectDir: string): boolean {
  const raw = String(projectDir ?? '').trim()
  if (raw === '' || raw === HOME_IM_SCOPE) return false
  const targetPk = projectKey(raw)
  if (targetPk === '') return false
  for (const sid of imActiveSessions) {
    if (sessionBelongsToProject(sid, targetPk)) return true
  }
  return false
}

export interface ProjectLiveRunStatus {
  running: boolean
  doing: number
}

/** 纯内存零磁盘 I/O：聚合单项目当前实时运行态与在跑节点数（含写手、占位、审稿与项目级助手会话） */
export function projectLiveRunStatus(projectDir: string): ProjectLiveRunStatus {
  const pk = resolveLiveProjectKey(projectDir)
  if (pk == null) return { running: false, doing: 0 }
  const doing = writingCountOf(pk) + (reviewing.get(pk)?.size ?? 0)
  const running = isRunning(pk) || doing > 0 || hasActiveImSessionForProject(pk)
  return { running, doing }
}

export interface GlobalLiveRunSummary {
  runningProjects: number
  runningUnits: number
  runningProjectKeys: string[]
}

/** 纯内存零磁盘 I/O：汇总全工作台当前实时在跑项目与节点计数（按 projectKey 去重，排除非项目作用域） */
export function globalLiveRunSummary(): GlobalLiveRunSummary {
  const keys = new Set<string>()
  const addKey = (raw: string | undefined | null): void => {
    const pk = resolveLiveProjectKey(raw)
    if (pk != null) keys.add(pk)
  }

  for (const [pk, cnt] of activeWaves.entries()) {
    if (cnt > 0) addKey(pk)
  }
  for (const pk of inflightProjectKeys()) {
    addKey(pk)
  }
  for (const [pk, set] of reserving.entries()) {
    if (set.size > 0) addKey(pk)
  }
  for (const [pk, set] of reviewing.entries()) {
    if (set.size > 0) addKey(pk)
  }
  for (const meta of activeChildMeta.values()) {
    addKey(meta.project)
  }
  for (const sid of imActiveSessions) {
    addKey(projectKeyOfImSession(sid))
  }

  const runningProjectKeys = [...keys]
  let runningUnits = 0
  for (const pk of runningProjectKeys) {
    runningUnits += writingCountOf(pk) + (reviewing.get(pk)?.size ?? 0)
  }
  return {
    runningProjects: runningProjectKeys.length,
    runningUnits,
    runningProjectKeys,
  }
}

/** 登记或刷新交互型 IM / 节点追问内存会话句柄及其活跃时间、模型配置与归属作用域 */
export function touchImAgentHandle(
  sessionId: string,
  entry: {
    agent: unknown
    dispose?: () => Promise<void>
    project?: string
    threadId?: string
    now?: number
    agentOptions?: ImAgentOptionsSnapshot
    llmTargetRef?: ScopedAgentLlmTargetRef
  },
): void {
  const sid = String(sessionId ?? '').trim()
  if (sid === '') return
  const prev = imAgentHandles.get(sid)
  const normalizedProject = normalizeImScopeProjectKey(entry.project) ?? prev?.projectKey
  const threadId = String(entry.threadId ?? '').trim() || prev?.threadId
  const dispose = entry.dispose ?? prev?.dispose
  const agentOptions = entry.agentOptions ?? prev?.agentOptions
  const llmTargetRef = entry.llmTargetRef ?? prev?.llmTargetRef
  const lastUsedAt = typeof entry.now === 'number' && Number.isFinite(entry.now) ? entry.now : Date.now()
  imAgentHandles.set(sid, {
    agent: entry.agent,
    ...(dispose != null ? { dispose } : {}),
    ...(normalizedProject != null ? { projectKey: normalizedProject } : {}),
    ...(threadId != null ? { threadId } : {}),
    ...(agentOptions != null ? { agentOptions } : {}),
    ...(llmTargetRef != null ? { llmTargetRef } : {}),
    lastUsedAt,
  })
}

/** 释放单条 IM / 节点追问内存句柄并清理全部关联运行态（带超时护栏，永不抛错） */
export async function disposeImSessionHandle(sessionId: string, timeoutMs = 5000): Promise<boolean> {
  const sid = String(sessionId ?? '').trim()
  if (sid === '') return false
  const entry = imAgentHandles.get(sid)
  const hasState = entry != null
    || imActiveSessions.has(sid)
    || imAbortedSessions.has(sid)
    || imSessionErrors.has(sid)
    || imSessionErrorMeta.has(sid)
    || imPendingMessages.has(sid)
    || activeChildMeta.has(sid)
    || liveProgressByChild.has(sid)
    || imChatGuardOf(sid) != null
    || readScopeOf(sid) != null
    || pluginSessionRoleOf(sid) != null
    || getScopedAgentLlmTarget(sid) != null
  if (!hasState) return false

  imAgentHandles.delete(sid)
  imAbortedSessions.add(sid)

  if (entry?.agent != null && typeof entry.agent === 'object') {
    const ag = entry.agent as { cancel?: (cause: unknown) => unknown }
    if (typeof ag.cancel === 'function') {
      try { ag.cancel({ kind: 'disposed' }) } catch { /* 忽略取消异常 */ }
    }
  }

  if (typeof entry?.dispose === 'function') {
    const disposePromise = Promise.resolve().then(() => entry.dispose!())
    disposePromise.catch(() => { /* 超时后异步拒绝静默吞掉 */ })
    try {
      if (timeoutMs > 0 && Number.isFinite(timeoutMs)) {
        let timer: ReturnType<typeof setTimeout> | undefined
        try {
          await Promise.race([
            disposePromise,
            new Promise<void>((resolveP) => {
              timer = setTimeout(resolveP, timeoutMs)
              timer.unref?.()
            }),
          ])
        } finally {
          if (timer != null) clearTimeout(timer)
        }
      } else {
        await disposePromise
      }
    } catch { /* 捕获 dispose 异常不抛 */ }
  }

  imActiveSessions.delete(sid)
  imAbortedSessions.delete(sid)
  imSessionErrors.delete(sid)
  imSessionErrorMeta.delete(sid)
  imPendingMessages.delete(sid)
  clearImChatGuard(sid)
  clearReadScope(sid)
  clearScopedAgentLlmTarget(sid)
  clearLiveAssistantStream(sid)
  unregisterPluginSession(sid)
  unregisterLiveChild(sid)
  return true
}

/** 按项目批量释放全部归属于该项目的 IM / 节点追问内存句柄（绝不误伤首页 __home__ 与其他项目） */
export async function disposeImHandlesForProject(project: string): Promise<number> {
  const raw = String(project ?? '').trim()
  if (raw === '' || raw === HOME_IM_SCOPE) return 0
  const targetPk = projectKey(raw)
  if (targetPk === '') return 0
  const targetSids = new Set<string>()
  for (const [sid, entry] of imAgentHandles.entries()) {
    if (entry.projectKey === HOME_IM_SCOPE) continue
    if (matchesProjectKeyOrSub(targetPk, entry.projectKey)) targetSids.add(sid)
  }
  for (const sid of imActiveSessions) {
    if (sessionBelongsToProject(sid, targetPk)) targetSids.add(sid)
  }
  for (const sid of imSessionErrors.keys()) {
    if (sessionBelongsToProject(sid, targetPk)) targetSids.add(sid)
  }
  for (const sid of imSessionErrorMeta.keys()) {
    if (sessionBelongsToProject(sid, targetPk)) targetSids.add(sid)
  }
  for (const sid of imPendingMessages.keys()) {
    if (sessionBelongsToProject(sid, targetPk)) targetSids.add(sid)
  }
  if (targetSids.size === 0) return 0
  const settled = await Promise.all([...targetSids].map((sid) => disposeImSessionHandle(sid)))
  return settled.filter(Boolean).length
}

/**
 * 彻底释放归属指定项目的全部运行态内存句柄与监听器：
 *  1. 释放全部归属该项目的 IM / 节点追问内存句柄及关联状态（imAgentHandles / imPendingMessages / imSessionErrors）；
 *  2. 清理该项目对应的 IM SSE 监听器（imListeners）与待派队列（pendingUnitQueue）；
 *  3. 释放并删除 anchors 中该项目对应的独立项目锚点句柄（严格跳过 sharedAnchors 全局共享锚点，绝不误关共享锚点）。
 */
export async function disposeAllRuntimeHandlesForProject(projectDir: string): Promise<number> {
  const raw = String(projectDir ?? '').trim()
  if (raw === '' || raw === HOME_IM_SCOPE) return 0
  const targetPk = projectKey(raw)
  if (targetPk === '') return 0

  let disposedCount = await disposeImHandlesForProject(raw)

  for (const k of [...imListeners.keys()]) {
    if (k === HOME_IM_SCOPE) continue
    if (matchesProjectKeyOrSub(targetPk, k)) imListeners.delete(k)
  }
  for (const k of [...pendingUnitQueue.keys()]) {
    if (matchesProjectKeyOrSub(targetPk, k)) pendingUnitQueue.delete(k)
  }
  for (const k of [...anchorPending.keys()]) {
    if (matchesProjectKeyOrSub(targetPk, k)) anchorPending.delete(k)
  }

  const sharedHandleSet = new Set<unknown>()
  for (const sh of sharedAnchors.values()) {
    sharedHandleSet.add(sh.handle)
  }
  const disposedAnchors = new Set<unknown>()
  for (const [k, entry] of [...anchors.entries()]) {
    if (!matchesProjectKeyOrSub(targetPk, k)) continue
    anchors.delete(k)
    clearDialog(k)
    const isShared = sharedHandleSet.has(entry.handle) || isSharedAnchorSessionId(resolveAnchorSessionId(entry))
    if (!isShared && !disposedAnchors.has(entry.handle)) {
      disposedAnchors.add(entry.handle)
      try {
        await entry.handle.dispose()
      } catch { /* 忽略锚点释放异常 */ }
      disposedCount += 1
    }
  }
  clearDialog(raw)
  return disposedCount
}

/** 按空闲超时与 LRU 上限自动驱逐空闲 IM 句柄（铁律：绝不驱逐运行中会话或受保护会话） */
export async function evictIdleImHandles(opts?: {
  maxKeep?: number
  idleMs?: number
  now?: number
  protectSessionIds?: ReadonlySet<string>
}): Promise<string[]> {
  if (imAgentHandles.size === 0) return []
  const now = opts?.now ?? Date.now()
  const maxKeep = Math.max(1, opts?.maxKeep ?? DEFAULT_MAX_IM_HANDLES)
  const idleMs = Math.max(0, opts?.idleMs ?? DEFAULT_IM_HANDLE_IDLE_MS)
  const protect = opts?.protectSessionIds
  const isProtected = (sid: string): boolean => (
    imActiveSessions.has(sid) || (protect != null && protect.has(sid))
  )

  const candidates = new Set<string>()
  const remainingEvictable: Array<{ sid: string; lastUsedAt: number }> = []

  // 第一轮：收集所有达到空闲超时阈值的可驱逐会话
  for (const [sid, entry] of imAgentHandles.entries()) {
    if (isProtected(sid)) continue
    const lastUsed = typeof entry.lastUsedAt === 'number' && Number.isFinite(entry.lastUsedAt) ? entry.lastUsedAt : 0
    if (idleMs > 0 && now - lastUsed >= idleMs) {
      candidates.add(sid)
    } else {
      remainingEvictable.push({ sid, lastUsedAt: lastUsed })
    }
  }

  // 第二轮：剔除首轮候选后若仍超出 maxKeep，按最久未用优先继续驱逐
  if (imAgentHandles.size - candidates.size > maxKeep && remainingEvictable.length > 0) {
    remainingEvictable.sort((a, b) => a.lastUsedAt - b.lastUsedAt)
    const needEvict = imAgentHandles.size - candidates.size - maxKeep
    for (let i = 0; i < needEvict && i < remainingEvictable.length; i += 1) {
      candidates.add(remainingEvictable[i].sid)
    }
  }

  if (candidates.size === 0) return []
  const evicted: string[] = []
  for (const sid of candidates) {
    if (isProtected(sid)) continue
    const disposed = await disposeImSessionHandle(sid)
    if (disposed) evicted.push(sid)
  }
  return evicted
}

/** 写入会话最近一次内存错误及轻量元数据（用于识别并自愈矛盾的 empty_reply） */
export function setImSessionError(
  sessionId: string,
  message: string,
  meta?: { atMs?: number; source?: ImModelErrorSource },
): void {
  const sid = sessionId.trim()
  if (sid === '') return
  if (message === '') {
    imSessionErrors.delete(sid)
    imSessionErrorMeta.delete(sid)
    return
  }
  imSessionErrors.set(sid, message)
  const atMs = typeof meta?.atMs === 'number' && Number.isFinite(meta.atMs) && meta.atMs > 0
    ? meta.atMs
    : Date.now()
  imSessionErrorMeta.set(sid, {
    atMs,
    ...(meta?.source != null ? { source: meta.source } : {}),
  })
}

/** 供 `/im/messages` 读取会话最近一次异步调用失败原因（下次重新发送时自动清空） */
export function getImSessionError(sessionId: string): string {
  const sid = sessionId.trim()
  return sid === '' ? '' : (imSessionErrors.get(sid) ?? '')
}

/** 读取会话最近一次内存错误伴随元数据 */
export function getImSessionErrorMeta(sessionId: string): ImSessionErrorMeta | null {
  const sid = sessionId.trim()
  return sid === '' ? null : (imSessionErrorMeta.get(sid) ?? null)
}

/** 清空会话最近一次内存错误记录及伴随元数据 */
export function clearImSessionError(sessionId: string): void {
  const sid = sessionId.trim()
  if (sid !== '') {
    imSessionErrors.delete(sid)
    imSessionErrorMeta.delete(sid)
  }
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
  const direct = activeDirectAgents.get(sid)
  if (direct?.agent != null) {
    const evs = readEventsFromAgent(direct.agent)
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

export function isStrictlyWithinRoot(rootDir: string, targetAbs: string): boolean {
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
export function resolveStagedImImageAbs(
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
export async function probeModelSupportsImage(deps: DriverDeps, provider: string, model: string): Promise<boolean> {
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
export function isImageUnsupportedError(err: unknown): boolean {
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
export function isRealDshAgent(agent: unknown): boolean {
  if (agent == null || typeof agent !== 'object') return false
  const a = agent as Record<string, unknown>
  return (a.session != null && typeof a.session === 'object')
    || typeof a.whenIdle === 'function'
    || typeof a.inject === 'function'
}

const unitAlertKey = (project: string, unitId: string): string => projectKey(project) + '::' + unitId

export function bumpLiveStamp(project: string): void {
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

export function registerLiveChild(
  childId: string,
  meta: Omit<ActiveChildMeta, 'readscopeDenials' | 'hostIsolationDenials' | 'consecutiveToolErrors' | 'lastErrorTool' | 'lastStepStartMs' | 'totalGenMs' | 'totalGenOut'>,
): void {
  const cid = childId.trim()
  if (cid === '') return
  activeChildMeta.set(cid, {
    ...meta,
    readscopeDenials: 0,
    hostIsolationDenials: 0,
    consecutiveToolErrors: 0,
    lastErrorTool: '',
    lastStepStartMs: Date.now(),
    stepFirstChunkMs: 0,
    stepLastChunkMs: 0,
    stepChunkCount: 0,
    totalGenMs: 0,
    totalGenOut: 0,
    hasStepEvents: false,
    turnSteps: 0,
    turnToolSteps: 0,
  })
  if (meta.unitId != null && meta.unitId !== '' && meta.role === 'write') {
    unitAlertByKey.delete(unitAlertKey(meta.project, meta.unitId))
  }
  const now = Date.now()
  liveChildOwner.set(cid, {
    projectKey: projectKey(meta.project),
    ...(meta.unitId != null && meta.unitId !== '' ? { unitId: meta.unitId } : {}),
  })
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
    ...(meta.expectedProvider != null && meta.expectedProvider !== '' ? { provider: meta.expectedProvider } : {}),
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

export function unregisterLiveChild(childId: string): void {
  const cid = childId.trim()
  if (cid === '') return
  clearLiveAssistantStream(cid)
  const meta = activeChildMeta.get(cid)
  activeChildMeta.delete(cid)
  const entry = liveProgressByChild.get(cid)
  // 无熔断告警时清掉运行态，避免已结束节点继续展示旧步骤；有告警时保留供界面诊断查看
  if (entry == null || entry.alert == null) {
    liveProgressByChild.delete(cid)
    liveChildOwner.delete(cid)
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

function clearLiveProgressAlertsForUnit(
  pk: string,
  unitId: string,
  onlyNonAbort: boolean,
  extraChildId?: string | null,
): boolean {
  let cleared = false
  const tryClearChild = (cid: string): void => {
    const entry = liveProgressByChild.get(cid)
    if (entry?.alert == null) return
    if (onlyNonAbort && entry.alert.shouldAbort === true) return
    delete entry.alert
    cleared = true
    if (!activeChildMeta.has(cid)) {
      liveProgressByChild.delete(cid)
      liveChildOwner.delete(cid)
    }
  }
  const extraCid = String(extraChildId ?? '').trim()
  if (extraCid !== '') tryClearChild(extraCid)
  for (const [cid, entry] of [...liveProgressByChild.entries()]) {
    if (entry.alert == null) continue
    const meta = activeChildMeta.get(cid)
    const owner = liveChildOwner.get(cid)
    const matchedMeta = meta != null && projectKey(meta.project) === pk && meta.unitId === unitId
    const matchedOwner = owner != null && owner.projectKey === pk && owner.unitId === unitId
    if (matchedMeta || matchedOwner) {
      tryClearChild(cid)
    }
  }
  return cleared
}

/** 按 sessionId 清除实时内存态中的会话告警（非活跃会话无残留告警时一并回收条目） */
export function clearSessionAlert(sessionId: string, opts?: { onlyNonAbort?: boolean }): boolean {
  const cid = String(sessionId ?? '').trim()
  if (cid === '') return false
  const entry = liveProgressByChild.get(cid)
  if (entry == null || entry.alert == null) return false
  if (opts?.onlyNonAbort === true && entry.alert.shouldAbort) return false
  delete entry.alert
  if (!activeChildMeta.has(cid)) {
    liveProgressByChild.delete(cid)
    liveChildOwner.delete(cid)
  } else {
    liveProgressByChild.set(cid, entry)
  }
  return true
}

export function clearUnitAlert(project: string, unitId: string): void {
  unitAlertByKey.delete(unitAlertKey(project, unitId))
  clearLiveProgressAlertsForUnit(projectKey(project), unitId, false)
  bumpLiveStamp(project)
  emitImEvent(project, { type: 'thread_updated', threadId: 'unit:' + unitId, unitId })
}

/** 节点正常结算/审稿通过时清理非熔断（!shouldAbort）瞬时告警，避免角标残留 */
export function clearUnitTransientAlert(project: string, unitId: string, childId?: string | null): boolean {
  const uKey = unitAlertKey(project, unitId)
  const stored = unitAlertByKey.get(uKey)
  let cleared = false
  if (stored != null && !stored.shouldAbort) {
    unitAlertByKey.delete(uKey)
    cleared = true
  }
  if (clearLiveProgressAlertsForUnit(projectKey(project), unitId, true, childId)) {
    cleared = true
  }
  if (cleared) {
    bumpLiveStamp(project)
    emitImEvent(project, { type: 'thread_updated', threadId: 'unit:' + unitId, unitId })
  }
  return cleared
}

/** 批量清理指定项目下全部非熔断（shouldAbort !== true）告警（不误删高危哨兵止损告警），返回清理条数 */
export function clearProjectNonAbortAlerts(project: string): number {
  const raw = String(project ?? '').trim()
  if (raw === '' || raw === HOME_IM_SCOPE) return 0
  const pk = projectKey(raw)
  if (pk === '') return 0
  const prefix = pk + '::'
  const clearedUnits = new Set<string>()
  let cleared = 0
  for (const [k, alert] of [...unitAlertByKey.entries()]) {
    if (!k.startsWith(prefix)) continue
    if (alert.shouldAbort === true) continue
    unitAlertByKey.delete(k)
    const unitId = k.slice(prefix.length)
    if (unitId !== '') clearedUnits.add(unitId)
    cleared += 1
  }
  for (const [cid, entry] of [...liveProgressByChild.entries()]) {
    if (entry.alert == null || entry.alert.shouldAbort === true) continue
    const meta = activeChildMeta.get(cid)
    const owner = liveChildOwner.get(cid)
    const matchedMeta = meta != null && projectKey(meta.project) === pk
    const matchedOwner = owner != null && owner.projectKey === pk
    if (!matchedMeta && !matchedOwner && !sessionBelongsToProject(cid, pk)) continue
    const uid = meta?.unitId ?? owner?.unitId ?? ''
    delete entry.alert
    if (!activeChildMeta.has(cid)) {
      liveProgressByChild.delete(cid)
      liveChildOwner.delete(cid)
    }
    if (uid === '' || !clearedUnits.has(uid)) {
      if (uid !== '') clearedUnits.add(uid)
      cleared += 1
    }
  }
  if (cleared > 0) {
    bumpLiveStamp(raw)
  }
  return cleared
}

export function getProjectAnomalyCount(
  project: string,
  activeUnits?: ReadonlyArray<{ id: string; status?: string | null; childId?: string | null }>,
): number {
  const pk = projectKey(project)
  const prefix = pk + '::'
  if (activeUnits == null) {
    let count = 0
    for (const k of unitAlertByKey.keys()) {
      if (k.startsWith(prefix)) count += 1
    }
    return count
  }
  const byId = new Map<string, { id: string; status?: string | null; childId?: string | null }>()
  for (const u of activeUnits) {
    if (u != null && typeof u.id === 'string' && u.id !== '') byId.set(u.id, u)
  }
  let count = 0
  for (const [k, alert] of [...unitAlertByKey.entries()]) {
    if (!k.startsWith(prefix)) continue
    const unitId = k.slice(prefix.length)
    const unit = byId.get(unitId)
    // 自动清理已从板子移除、已取消、或已正常 done 且非熔断级（!shouldAbort）的陈旧瞬时告警
    if (unit == null || unit.status === 'canceled') {
      unitAlertByKey.delete(k)
      clearLiveProgressAlertsForUnit(pk, unitId, false, unit?.childId)
      continue
    }
    if (unit.status === 'done' && !alert.shouldAbort) {
      unitAlertByKey.delete(k)
      clearLiveProgressAlertsForUnit(pk, unitId, true, unit.childId)
      continue
    }
    count += 1
  }
  for (const unit of byId.values()) {
    if (unit.status === 'canceled') {
      clearLiveProgressAlertsForUnit(pk, unit.id, false, unit.childId)
    } else if (unit.status === 'done') {
      clearLiveProgressAlertsForUnit(pk, unit.id, true, unit.childId)
    }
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

export function pushImPendingMessage(key: string, msg: ChatMessageItem): void {
  if (key === '') return
  const list = imPendingMessages.get(key) ?? []
  list.push(msg)
  if (list.length > 60) list.splice(0, list.length - 60)
  imPendingMessages.set(key, list)
}

/** 清理已在持久化会话事件流中落盘的 pending 条目（时间/轮次锚定 1 对 1 替换，绝不拿旧轮吞新轮） */
export function pruneImPendingMessages(key: string, persistedMessages: readonly ChatMessageItem[]): void {
  if (key === '' || persistedMessages.length === 0) return
  const list = imPendingMessages.get(key)
  if (list == null || list.length === 0) return
  const matched = matchPendingToPersisted(persistedMessages, list)
  if (matched.size === 0) return
  const next = list.filter((_, idx) => !matched.has(idx))
  if (next.length === 0) imPendingMessages.delete(key)
  else imPendingMessages.set(key, next)
}

const IDLE_PENDING_USER_ORPHAN_TTL_MS = 30 * 60 * 1000

/**
 * Prompt 510 / Prompt 548：在会话空闲、开启新回合之前清理陈旧 pending 残留：
 *  - 旧回合 `im-a-*` 兜底助手幽灵消息照旧清理，防止带入新一轮；
 *  - `role === 'user'` 的未落盘用户消息绝不在 5 秒后误删，仅在 `pruneImPendingMessages` 匹配确认落盘后移除，
 *    或超过极长孤儿上限（30 分钟）才兜底清理；
 *  - 其他非用户残留项仍按 5 秒阈值清理。
 */
export function pruneStaleIdleImPendingMessages(key: string, nowMs = Date.now()): void {
  if (key === '') return
  const list = imPendingMessages.get(key)
  if (list == null || list.length === 0) return
  const next = list.filter((m) => {
    if (m.role === 'assistant' && m.id.startsWith('im-a-')) return false
    const ms = m.at !== '' ? Date.parse(m.at) : NaN
    if (m.role === 'user') {
      if (Number.isFinite(ms) && nowMs - ms >= IDLE_PENDING_USER_ORPHAN_TTL_MS) return false
      return true
    }
    if (Number.isFinite(ms) && nowMs - ms > 5000) return false
    return true
  })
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
      cancelDirectAgent(cid, 'hook', alert.code || 'sentinel')
      void abortUnit(meta.project, meta.unitId, meta.deps).catch(() => { /* 静默兜底 */ })
    } else {
      try { meta.ac?.abort() } catch { /* ignore */ }
      if (!cancelDirectAgent(cid, 'hook', alert.code || 'sentinel')) {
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
}

export function extractTextFromUnknown(raw: unknown): string {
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

function resolveCarrierSessionId(raw: unknown): string {
  if (typeof raw === 'string') return raw.trim()
  if (raw == null || typeof raw !== 'object') return ''
  const obj = raw as Record<string, unknown>
  const known = resolveChildIdFromHostEvent(obj)
  if (known !== '') return known
  if (typeof obj.id === 'string' && obj.id.trim() !== '') return obj.id.trim()
  return ''
}

/** 对全局总线 / sessions 服务 / agentCtx 局部订阅收到的同一事件对象做严格去重，防止双计 */
const processedHostSessionEvents = new WeakSet<object>()
const processedHostToolResults = new WeakSet<object>()

/** Prompt 720：直连子代理双总线实时事件捕获白名单（排除流式 chunk 防止冲掉关键事件） */
const DIRECT_CAPTURE_EVENT_TYPES = new Set([
  'assistant/message',
  'turn/end',
  'turn/start',
  'user/message',
  'tool/call',
  'tool/result',
])
const DIRECT_CAPTURE_MAX_EVENTS = 200

interface DirectSessionEventBuffer {
  events: unknown[]
  seen: WeakSet<object>
}

const directSessionEventBuffers = new Map<string, DirectSessionEventBuffer>()

function appendDirectSessionCapturedEvent(cid: string, inner: Record<string, unknown>): void {
  const buf = directSessionEventBuffers.get(cid)
  if (buf == null) return
  const type = typeof inner.type === 'string' ? inner.type : ''
  if (!DIRECT_CAPTURE_EVENT_TYPES.has(type)) return
  if (buf.seen.has(inner)) return
  buf.seen.add(inner)
  if (buf.events.length >= DIRECT_CAPTURE_MAX_EVENTS) {
    let evictIdx = buf.events.findIndex((ev) => {
      const t = ev != null && typeof ev === 'object' ? (ev as { type?: unknown }).type : ''
      return t !== 'turn/end' && t !== 'assistant/message'
    })
    if (evictIdx < 0) {
      evictIdx = buf.events.findIndex((ev) => {
        const t = ev != null && typeof ev === 'object' ? (ev as { type?: unknown }).type : ''
        return t !== 'turn/end'
      })
    }
    if (evictIdx >= 0) {
      buf.events.splice(evictIdx, 1)
    } else {
      buf.events.shift()
    }
  }
  buf.events.push(inner)
}

/** 启动指定直连会话的轻量关键事件捕获缓冲（防 `liveAgent.session.events` 未落入时漏采正文与终态） */
export function beginDirectSessionEventCapture(sessionId: string): void {
  const sid = String(sessionId ?? '').trim()
  if (sid === '') return
  if (!directSessionEventBuffers.has(sid)) {
    directSessionEventBuffers.set(sid, { events: [], seen: new WeakSet<object>() })
  }
}

/** 兼容 `agents.create` / `agents.resume` 返回 `actualId !== createId` 时的事件缓冲平滑迁移 */
export function migrateDirectSessionEventCapture(oldSessionId: string, nextSessionId: string): void {
  const oldSid = String(oldSessionId ?? '').trim()
  const nextSid = String(nextSessionId ?? '').trim()
  if (oldSid === nextSid) {
    if (nextSid !== '') beginDirectSessionEventCapture(nextSid)
    return
  }
  const oldBuf = oldSid !== '' ? directSessionEventBuffers.get(oldSid) : undefined
  if (oldSid !== '') directSessionEventBuffers.delete(oldSid)
  if (nextSid === '') return
  const existingNext = directSessionEventBuffers.get(nextSid)
  if (oldBuf == null) {
    if (existingNext == null) {
      directSessionEventBuffers.set(nextSid, { events: [], seen: new WeakSet<object>() })
    }
    return
  }
  if (existingNext == null) {
    directSessionEventBuffers.set(nextSid, oldBuf)
    return
  }
  for (const ev of oldBuf.events) {
    if (ev != null && typeof ev === 'object') {
      appendDirectSessionCapturedEvent(nextSid, ev as Record<string, unknown>)
    }
  }
}

/** 读取指定直连会话当前捕获到的关键事件快照（按到达顺序） */
export function getDirectSessionCapturedEvents(sessionId: string): readonly unknown[] {
  const sid = String(sessionId ?? '').trim()
  if (sid === '') return []
  const buf = directSessionEventBuffers.get(sid)
  return buf != null ? buf.events.slice() : []
}

/** 结束并回收指定直连会话的实时事件捕获缓冲 */
export function endDirectSessionEventCapture(sessionId: string): void {
  const sid = String(sessionId ?? '').trim()
  if (sid === '') return
  directSessionEventBuffers.delete(sid)
}

const LIVE_RECENT_TOOLS_LIMIT = 30
/** 标记已在实时轨迹中回填结果的条目（WeakSet 避免污染 JSON 序列化字段） */
const settledLiveTools = new WeakSet<ChatToolSummary>()
/** recordReadscopeDenial 与随后宿主 tools/result 去重窗口（毫秒） */
const READSCOPE_DENIAL_DEDUPE_WINDOW_MS = 10_000
/** 标记由 recordReadscopeDenial 写入的拒单条目，供随后的 tools/result 复用并去重 */
const readscopeDenialRecords = new WeakMap<ChatToolSummary, {
  atMs: number
  toolName: string
  kind: 'host_isolation' | 'readscope'
  matchedHostResult: boolean
}>()

function effectiveDisplayStep(meta: ActiveChildMeta, entry: LiveProgressEntry): number {
  return meta.hasStepEvents ? entry.step : Math.max(entry.step, entry.toolCalls ?? 0)
}

function firstLineBriefForLive(raw: string, projectDir?: string, maxLen = 160): string {
  const s = String(raw ?? '').trim()
  if (s === '') return ''
  const first = s.split(/\r?\n/).find((l) => l.trim() !== '') ?? s.split(/\r?\n/)[0] ?? ''
  const clean = desensitizePaths(first.trim(), projectDir).replace(/\s+/g, ' ').trim()
  if (clean.length <= maxLen) return clean
  return clean.slice(0, maxLen - 1) + '…'
}

function pushRecentLiveTool(entry: LiveProgressEntry, item: ChatToolSummary, countTool: boolean, settled = false): void {
  const list = entry.recentTools ?? []
  list.push(item)
  if (list.length > LIVE_RECENT_TOOLS_LIMIT) {
    list.splice(0, list.length - LIVE_RECENT_TOOLS_LIMIT)
  }
  entry.recentTools = list
  if (settled) settledLiveTools.add(item)
  if (countTool) {
    const key = item.name.trim() || 'tool'
    const counts = entry.toolCounts ?? {}
    counts[key] = (counts[key] ?? 0) + 1
    entry.toolCounts = counts
  }
}

function settleOrPushLiveTool(
  entry: LiveProgressEntry,
  opts: {
    callId: string
    name: string
    target: string
    step?: number
    at: string
    isError: boolean
    brief: string
  },
): void {
  const list = entry.recentTools
  let matched: ChatToolSummary | undefined
  if (list != null && list.length > 0) {
    if (opts.callId !== '') {
      for (let i = list.length - 1; i >= 0; i -= 1) {
        if (list[i].callId === opts.callId) {
          matched = list[i]
          break
        }
      }
    }
    if (matched == null && opts.name !== '') {
      for (let i = list.length - 1; i >= 0; i -= 1) {
        if (!settledLiveTools.has(list[i]) && list[i].name === opts.name) {
          matched = list[i]
          break
        }
      }
    }
  }
  if (matched != null) {
    matched.ok = !opts.isError
    if (opts.isError && opts.brief !== '') matched.brief = opts.brief
    if (matched.target == null && opts.target !== '') matched.target = opts.target
    if (matched.step == null && opts.step != null && opts.step > 0) matched.step = opts.step
    settledLiveTools.add(matched)
    return
  }
  const name = opts.name || 'tool'
  pushRecentLiveTool(entry, {
    ...(opts.callId !== '' ? { callId: opts.callId } : {}),
    name,
    phase: toolPhaseLabel(name),
    doneLabel: toolDoneLabel(name),
    ...(opts.target !== '' ? { target: opts.target } : {}),
    ...(opts.step != null && opts.step > 0 ? { step: opts.step } : {}),
    at: opts.at,
    ok: !opts.isError,
    ...(opts.isError && opts.brief !== '' ? { brief: opts.brief } : {}),
  }, true, true)
}

/** 供 index.ts `tools.guard` 在取材闸门或角色工具隔离拦截时即时累计拒单次数 */
export function recordReadscopeDenial(childId: string, toolName: string, reason: string, rawArgs?: unknown): void {
  const cid = childId.trim()
  if (cid === '') return
  const meta = activeChildMeta.get(cid)
  if (meta == null) return
  const isHostIso = isHostIsolationDenialText(reason)
  if (isHostIso) {
    meta.hostIsolationDenials += 1
  } else {
    meta.readscopeDenials += 1
  }
  const now = Date.now()
  const entry = liveProgressByChild.get(cid) ?? {
    step: 0, phaseText: toolPhaseLabel(toolName), lastTool: toolName, updatedAt: now,
    inputTokens: 0, cachedTokens: 0, outputTokens: 0, tokPerSec: 0,
  }
  const cleanName = toolName.trim() || 'tool'
  const target = rawArgs !== undefined ? summarizeToolArgs(cleanName, rawArgs, meta.project) : ''
  const brief = firstLineBriefForLive(reason, meta.project, 160)
  entry.lastTool = cleanName
  entry.updatedAt = now
  const list = entry.recentTools
  let denialItem: ChatToolSummary | undefined
  if (list != null && list.length > 0) {
    for (let i = list.length - 1; i >= 0; i -= 1) {
      if (!settledLiveTools.has(list[i]) && list[i].name.toLowerCase() === cleanName.toLowerCase()) {
        denialItem = list[i]
        break
      }
    }
  }
  if (denialItem != null) {
    denialItem.ok = false
    if (brief !== '') denialItem.brief = brief
    if (denialItem.target == null && target !== '') denialItem.target = target
    if (denialItem.step == null && entry.step > 0) denialItem.step = entry.step
    settledLiveTools.add(denialItem)
  } else {
    denialItem = {
      name: cleanName,
      phase: toolPhaseLabel(cleanName),
      doneLabel: toolDoneLabel(cleanName),
      ...(target !== '' ? { target } : {}),
      ...(entry.step > 0 ? { step: entry.step } : {}),
      at: new Date(now).toISOString(),
      ok: false,
      ...(brief !== '' ? { brief } : {}),
    }
    pushRecentLiveTool(entry, denialItem, true, true)
  }
  readscopeDenialRecords.set(denialItem, {
    atMs: now,
    toolName: cleanName.toLowerCase(),
    kind: isHostIso ? 'host_isolation' : 'readscope',
    matchedHostResult: false,
  })
  liveProgressByChild.set(cid, entry)
  const alert = inspectToolResultAnomaly({
    toolName: cleanName,
    resultText: reason,
    isError: true,
    step: entry.step || undefined,
    projectDir: meta.project,
    readscopeDenials: meta.readscopeDenials,
    hostIsolationDenials: meta.hostIsolationDenials,
    recentTools: entry.recentTools,
    toolCounts: entry.toolCounts,
    at: now,
  })
  if (alert != null) applyAlertToChild(cid, meta, entry, alert)
}

/** 供 index.ts 订阅宿主 `tools/result` 事件时更新实时状态并执行熔断哨兵检查（兼容单参/双参与显式 sessionId） */
export function recordHostToolResult(raw: unknown, extraEvent?: unknown, explicitSessionId?: string): void {
  const hasExtraObj = extraEvent != null && typeof extraEvent === 'object'
  const ev = hasExtraObj
    ? (extraEvent as Record<string, unknown>)
    : (raw != null && typeof raw === 'object' ? (raw as Record<string, unknown>) : null)
  if (ev == null) return
  if (processedHostToolResults.has(ev)) return
  const explicitCid = typeof explicitSessionId === 'string' ? explicitSessionId.trim() : ''
  const cid = hasExtraObj
    ? (resolveChildIdFromHostEvent(ev) || resolveCarrierSessionId(raw) || explicitCid)
    : (resolveChildIdFromHostEvent(ev) || explicitCid)
  if (cid === '') return
  const meta = activeChildMeta.get(cid)
  if (meta == null) return
  processedHostToolResults.add(ev)

  const toolName = String(ev.name ?? ev.toolName ?? (ev.tool as { name?: unknown } | undefined)?.name ?? '').trim()
  const msgObj = ev.message != null && typeof ev.message === 'object' ? ev.message as Record<string, unknown> : undefined
  const resObj = ev.result != null && typeof ev.result === 'object' ? ev.result as Record<string, unknown> : undefined
  const callId = String(ev.callId ?? ev.toolCallId ?? msgObj?.toolCallId ?? msgObj?.callId ?? resObj?.toolCallId ?? '').trim()
  const rawArgs = ev.args ?? ev.arguments ?? ev.input ?? (ev.tool as { args?: unknown; arguments?: unknown; input?: unknown } | undefined)?.args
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
  if (!meta.hasStepEvents && entry.step < entry.toolCalls) entry.step = entry.toolCalls
  const displayStep = effectiveDisplayStep(meta, entry)
  entry.updatedAt = now
  const target = rawArgs !== undefined ? summarizeToolArgs(toolName, rawArgs, meta.project) : ''
  const brief = isError ? firstLineBriefForLive(resultText || errorCode, meta.project, 160) : ''
  const isHostIsolationDenial = isError && isHostIsolationDenialText(resultText)
  const isReadscopeDenial = isError && !isHostIsolationDenial && isReadscopeDenialText(resultText)
  const denialKind: 'host_isolation' | 'readscope' | null = isHostIsolationDenial
    ? 'host_isolation'
    : (isReadscopeDenial ? 'readscope' : null)
  const resolvedName = toolName || entry.lastTool || 'tool'
  const resolvedNameLower = resolvedName.toLowerCase()
  let dedupedGuardDenial = false
  if (denialKind != null && entry.recentTools != null && entry.recentTools.length > 0) {
    for (let i = entry.recentTools.length - 1; i >= 0; i -= 1) {
      const cand = entry.recentTools[i]
      const rec = readscopeDenialRecords.get(cand)
      if (rec == null || rec.matchedHostResult) continue
      if (rec.kind !== denialKind) continue
      if (rec.toolName !== resolvedNameLower) continue
      if (now - rec.atMs > READSCOPE_DENIAL_DEDUPE_WINDOW_MS) continue
      if (cand.callId != null && cand.callId !== '' && callId !== '' && cand.callId !== callId) continue
      rec.matchedHostResult = true
      if (callId !== '' && (cand.callId == null || cand.callId === '')) cand.callId = callId
      if (brief !== '') cand.brief = brief
      if (cand.target == null && target !== '') cand.target = target
      if (cand.step == null && entry.step > 0) cand.step = entry.step
      dedupedGuardDenial = true
      break
    }
  }
  if (!dedupedGuardDenial) {
    settleOrPushLiveTool(entry, {
      callId,
      name: resolvedName,
      target,
      step: entry.step || undefined,
      at: new Date(now).toISOString(),
      isError,
      brief,
    })
  }
  liveProgressByChild.set(cid, entry)

  if (isHostIsolationDenial) {
    if (!dedupedGuardDenial) meta.hostIsolationDenials += 1
  } else if (isReadscopeDenial) {
    if (!dedupedGuardDenial) meta.readscopeDenials += 1
  } else if (!isError) {
    meta.readscopeDenials = 0
    meta.hostIsolationDenials = 0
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

  // 受控子代理通过结构化交卷工具正常交卷时，自动清除非熔断瞬时告警（含 entry.alert 与 unitAlertByKey）且不再触发新告警检测
  if (isStructuredOutputToolName(toolName) && !isError && errorCode === '') {
    if (entry.alert != null && !entry.alert.shouldAbort) {
      delete entry.alert
    }
    if (meta.unitId != null && meta.unitId !== '') {
      const uKey = unitAlertKey(meta.project, meta.unitId)
      const curUnitAlert = unitAlertByKey.get(uKey)
      if (curUnitAlert != null && !curUnitAlert.shouldAbort) {
        unitAlertByKey.delete(uKey)
      }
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
    return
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

  meta.turnToolSteps = (meta.turnToolSteps ?? 0) + 1
  const spinCheckStep = meta.hasStepEvents === true
    ? (meta.turnSteps ?? 0)
    : (meta.turnToolSteps ?? entry.step)
  const alert = inspectToolResultAnomaly({
    toolName,
    resultText,
    isError,
    errorCode,
    step: spinCheckStep > 0 ? spinCheckStep : undefined,
    cwd: cwd || undefined,
    projectDir: meta.project,
    readscopeDenials: meta.readscopeDenials,
    hostIsolationDenials: meta.hostIsolationDenials,
    consecutiveToolErrors: meta.consecutiveToolErrors,
    recentTools: entry.recentTools,
    toolCounts: entry.toolCounts,
    at: now,
  })
  if (alert != null) applyAlertToChild(cid, meta, entry, alert)
}

/** 供 index.ts / agentCtx 订阅宿主 `session/event` 事件时更新实时步数、阶段、用量与配置哨兵（兼容单参/双参与显式 sessionId） */
export function recordHostSessionEvent(raw: unknown, extraEvent?: unknown, explicitSessionId?: string): void {
  const explicitCid = typeof explicitSessionId === 'string' ? explicitSessionId.trim() : ''
  const isTwoArg = extraEvent != null
    && typeof extraEvent === 'object'
    && typeof (extraEvent as { type?: unknown }).type === 'string'

  let inner: Record<string, unknown> | null = null
  let cid = ''
  if (isTwoArg) {
    inner = extraEvent as Record<string, unknown>
    cid = resolveCarrierSessionId(raw) || resolveChildIdFromHostEvent(inner) || explicitCid
  } else {
    if (raw == null || typeof raw !== 'object') return
    const outer = raw as Record<string, unknown>
    inner = (outer.event != null && typeof outer.event === 'object' ? outer.event : outer) as Record<string, unknown>
    cid = resolveChildIdFromHostEvent(outer) || resolveChildIdFromHostEvent(inner) || explicitCid
  }
  if (inner == null || cid === '') return
  if (directSessionEventBuffers.has(cid)) {
    appendDirectSessionCapturedEvent(cid, inner)
  }
  if (processedHostSessionEvents.has(inner)) return
  const meta = activeChildMeta.get(cid)
  if (meta == null) return
  processedHostSessionEvents.add(inner)

  const type = typeof inner.type === 'string' ? inner.type : ''
  const data = (inner.data != null && typeof inner.data === 'object' ? inner.data : {}) as Record<string, unknown>
  const now = Date.now()
  const hasExplicitEvTime = typeof inner.time === 'number' && Number.isFinite(inner.time) && inner.time > 0
  const evTimeOrNow = hasExplicitEvTime ? (inner.time as number) : now
  const entry = liveProgressByChild.get(cid) ?? {
    step: 0, phaseText: '正在处理任务', lastTool: '', updatedAt: now,
    inputTokens: 0, cachedTokens: 0, outputTokens: 0, tokPerSec: 0,
  }

  let changed = false

  if (type === 'turn/start') {
    const t = typeof data.turn === 'number' && Number.isFinite(data.turn) ? Math.floor(data.turn) : ((entry.turns ?? 0) + 1)
    entry.turns = t
    meta.turnSteps = 0
    meta.turnToolSteps = 0
    meta.readscopeDenials = 0
    meta.hostIsolationDenials = 0
    meta.consecutiveToolErrors = 0
    meta.lastErrorTool = ''
    meta.stepFirstChunkMs = 0
    meta.stepLastChunkMs = 0
    meta.stepChunkCount = 0
    meta.lastStepStartMs = 0
    meta.streamingToolNames = undefined
    if (entry.alert != null && !entry.alert.shouldAbort) {
      delete entry.alert
    }
    entry.updatedAt = now
    changed = true
  } else if (type === 'step/start') {
    clearLiveAssistantStream(cid)
    meta.hasStepEvents = true
    meta.turnSteps = (meta.turnSteps ?? 0) + 1
    meta.streamingToolNames = undefined
    const s = typeof data.step === 'number' && Number.isFinite(data.step) ? Math.floor(data.step) : (entry.step + 1)
    entry.step = Math.max(entry.step + 1, s)
    meta.stepFirstChunkMs = 0
    meta.stepLastChunkMs = 0
    meta.stepChunkCount = 0
    meta.lastStepStartMs = evTimeOrNow
    entry.updatedAt = now
    changed = true
    const spinAlert = inspectToolResultAnomaly({
      step: meta.turnSteps,
      projectDir: meta.project,
      recentTools: entry.recentTools,
      toolCounts: entry.toolCounts,
      at: now,
    })
    if (spinAlert != null) applyAlertToChild(cid, meta, entry, spinAlert)
  } else if (type === 'step/end' || type === 'turn/end') {
    clearLiveAssistantStream(cid)
    meta.stepFirstChunkMs = 0
    meta.stepLastChunkMs = 0
    meta.stepChunkCount = 0
    meta.lastStepStartMs = 0
    meta.streamingToolNames = undefined
    return
  } else if (type === 'tool/call') {
    const name = typeof data.name === 'string' ? data.name.trim() : ''
    if (name !== '') {
      const callId = typeof data.callId === 'string' ? data.callId.trim() : ''
      const target = summarizeToolArgs(name, data.args ?? data.arguments ?? data.input, meta.project)
      const stepNum = typeof data.step === 'number' && Number.isFinite(data.step) && data.step > 0
        ? Math.floor(data.step)
        : (entry.step > 0 ? entry.step : undefined)
      entry.lastTool = name
      entry.phaseText = toolPhaseLabel(name)
      entry.updatedAt = now
      pushRecentLiveTool(entry, {
        ...(callId !== '' ? { callId } : {}),
        name,
        phase: toolPhaseLabel(name),
        doneLabel: toolDoneLabel(name),
        ...(target !== '' ? { target } : {}),
        ...(stepNum != null ? { step: stepNum } : {}),
        at: new Date(now).toISOString(),
        ok: true,
      }, true, false)
      changed = true
    }
  } else if (type === 'tool/result') {
    const msg = (data.message != null && typeof data.message === 'object' ? data.message : data) as Record<string, unknown>
    recordHostToolResult({
      sessionId: cid,
      callId: msg.toolCallId ?? data.callId,
      name: data.name ?? entry.lastTool,
      isError: msg.isError === true || data.isError === true || msg.ok === false || data.ok === false,
      errorCode: msg.errorCode ?? data.errorCode,
      result: msg.content ?? data.text ?? data.error,
      cwd: (data.meta as { cwd?: unknown } | undefined)?.cwd,
    })
    return
  } else if (type === 'subagent/descriptor') {
    const p = typeof data.agentProvider === 'string'
      ? data.agentProvider.trim()
      : (typeof data.provider === 'string' ? data.provider.trim() : '')
    const m = typeof data.agentModel === 'string'
      ? data.agentModel.trim()
      : (typeof data.model === 'string' ? data.model.trim() : '')
    if (p !== '') entry.provider = p
    if (m !== '') entry.model = m
    liveProgressByChild.set(cid, entry)
    return
  } else if (type === 'request/context') {
    const p = typeof data.provider === 'string' ? data.provider.trim() : ''
    const m = typeof data.model === 'string' ? data.model.trim() : ''
    if (p !== '') entry.provider = p
    if (m !== '') entry.model = m
    liveProgressByChild.set(cid, entry)
    return
  } else if (type === 'request/header') {
    const cfg = (data.header as { config?: { provider?: unknown; model?: unknown; reasoningEffort?: unknown } } | undefined)?.config
    const actProvider = typeof cfg?.provider === 'string' ? cfg.provider.trim() : (typeof data.provider === 'string' ? data.provider.trim() : '')
    const actModel = typeof cfg?.model === 'string' ? cfg.model.trim() : ''
    const actEffort = typeof cfg?.reasoningEffort === 'string' ? cfg.reasoningEffort.trim() : ''
    if (actProvider !== '') entry.provider = actProvider
    if (actModel !== '') entry.model = actModel
    if (actEffort !== '') entry.reasoningEffort = actEffort
    if (meta.role !== 'idea') {
      const mismatch = inspectToolResultAnomaly({
        expectedModel: meta.expectedModel,
        actualModel: actModel || undefined,
        expectedReasoningEffort: meta.expectedReasoningEffort,
        actualReasoningEffort: actEffort || undefined,
        step: entry.step || undefined,
        at: now,
      })
      if (mismatch != null) applyAlertToChild(cid, meta, entry, mismatch)
    }
    entry.updatedAt = now
    changed = true
  } else if (type === 'assistant/chunk') {
    const chunkTs = evTimeOrNow
    if ((meta.stepFirstChunkMs ?? 0) === 0 || chunkTs < meta.stepFirstChunkMs!) {
      meta.stepFirstChunkMs = chunkTs
    }
    if (chunkTs > (meta.stepLastChunkMs ?? 0)) {
      meta.stepLastChunkMs = chunkTs
    }
    meta.stepChunkCount = (meta.stepChunkCount ?? 0) + 1
    const chunk = (data.chunk != null && typeof data.chunk === 'object' ? data.chunk : data) as Record<string, unknown>
    const chunkType = typeof chunk.type === 'string' ? chunk.type : ''
    let nextPhase = ''
    if (chunkType === 'tool-call-delta') {
      const key = chunk.index != null
        ? `idx:${String(chunk.index)}`
        : (typeof chunk.id === 'string' && chunk.id.trim() !== '' ? `id:${chunk.id.trim()}` : 'idx:0')
      const rawName = typeof chunk.name === 'string' ? chunk.name.trim() : ''
      if (rawName !== '') {
        if (meta.streamingToolNames == null) meta.streamingToolNames = {}
        meta.streamingToolNames[key] = rawName
        entry.lastTool = rawName
      }
      const resolvedTool = meta.streamingToolNames?.[key] ?? entry.lastTool ?? ''
      nextPhase = resolvedTool !== '' ? toolPhaseLabel(resolvedTool) : '正在调用工具'
    } else if (chunkType === 'text-delta') {
      nextPhase = '正在生成回复…'
    } else if (chunkType === 'reasoning-delta') {
      nextPhase = '正在思考…'
    } else if (entry.lastTool === '') {
      nextPhase = '正在生成回复…'
    }
    const phaseChanged = nextPhase !== '' && nextPhase !== entry.phaseText
    if (nextPhase !== '') entry.phaseText = nextPhase
    const lastEmit = meta.lastChunkEmitMs ?? 0
    if (phaseChanged || now - lastEmit >= 400 || now - entry.updatedAt >= 400) {
      entry.updatedAt = now
      meta.lastChunkEmitMs = now
      const displayStep = effectiveDisplayStep(meta, entry)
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
    } else {
      liveProgressByChild.set(cid, entry)
    }
    return
  } else if (type === 'llm/retry-started' || type === 'llm/retry') {
    meta.stepFirstChunkMs = 0
    meta.stepLastChunkMs = 0
    meta.stepChunkCount = 0
    meta.lastStepStartMs = evTimeOrNow
    const attempt = typeof data.attempt === 'number' && Number.isFinite(data.attempt) && data.attempt > 0
      ? Math.floor(data.attempt)
      : (typeof data.retryCount === 'number' && Number.isFinite(data.retryCount) && data.retryCount > 0
        ? Math.floor(data.retryCount)
        : 0)
    entry.phaseText = attempt > 0
      ? `模型响应较慢，正在自动重试（第 ${attempt} 次）…`
      : '模型响应较慢，正在自动重试…'
    entry.updatedAt = now
    changed = true
  } else if (type === 'user/message') {
    try {
      const ext = extractChatMessagesFromEvents([inner])
      if (ext.messages.length > 0) pruneImPendingMessages(cid, ext.messages)
    } catch { /* 静默降级 */ }
    return
  } else if (type === 'assistant/message') {
    clearLiveAssistantStream(cid)
    meta.streamingToolNames = undefined
    try {
      const ext = extractChatMessagesFromEvents([inner])
      if (ext.messages.length > 0) pruneImPendingMessages(cid, ext.messages)
    } catch { /* 静默降级 */ }
    const msgObj = (data.message != null && typeof data.message === 'object' ? data.message : data) as Record<string, unknown>
    const msgSource = msgObj.source as { provider?: unknown; model?: unknown } | undefined
    const srcProvider = typeof msgSource?.provider === 'string' ? msgSource.provider.trim() : ''
    const srcModel = typeof msgSource?.model === 'string' ? msgSource.model.trim() : ''
    if (srcProvider !== '') entry.provider = srcProvider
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
      const stepProvider = srcProvider || entry.provider || meta.expectedProvider || ''
      const stepModel = srcModel || entry.model || meta.expectedModel || ''
      const stepInp = (inp + cr + cw + out === 0 && tot > 0) ? tot : inp
      const effStepProvider = stepProvider !== ''
        ? stepProvider
        : (normalizeModelRoute('', stepModel).providerKey === 'unknown' ? 'deepseek' : '')
      const stepCost = estimateCallCost(
        { input: stepInp, cacheRead: cr, cacheWrite: cw, output: out },
        { provider: effStepProvider, model: stepModel },
        evTime,
      ).cost
      if (stepCost > 0) {
        entry.cost = Math.round(((entry.cost ?? 0) + stepCost) * 10000) / 10000
      }
      const firstChunk = meta.stepFirstChunkMs ?? 0
      const lastChunk = meta.stepLastChunkMs ?? 0
      const chunkCount = meta.stepChunkCount ?? 0
      let dur = 0
      if (firstChunk > 0 && lastChunk > firstChunk) {
        dur = lastChunk - firstChunk
      } else if (firstChunk > 0 && chunkCount === 1) {
        if (evTime > firstChunk) {
          dur = evTime - firstChunk
        } else if (!hasExplicitEvTime || (now > firstChunk && now - firstChunk <= 30 * 60_000)) {
          dur = Math.max(0, now - firstChunk)
        }
      } else if (firstChunk === 0 && meta.lastStepStartMs > 0) {
        dur = Math.max(0, evTime - meta.lastStepStartMs)
      }
      if (out > 0 && dur >= 50) {
        const isFirstValidStep = meta.totalGenMs === 0
        meta.totalGenOut += out
        meta.totalGenMs += dur
        entry.tokPerSec = Math.round((meta.totalGenOut * 1000) / meta.totalGenMs)
        if (dur >= 200 || isFirstValidStep) {
          entry.lastTokPerSec = Math.round((out * 1000) / dur)
        }
      }
    }
    meta.stepFirstChunkMs = 0
    meta.stepLastChunkMs = 0
    meta.stepChunkCount = 0
    meta.lastStepStartMs = 0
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
    const displayStep = effectiveDisplayStep(meta, entry)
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

/**
 * DSH 0.4.0-rc.2 `agent/assistant-stream` 宿主事件入口：
 * 消费实时流式帧，维护按会话分区的流式预览缓冲，并将 `chunk` 帧桥接至既有 `recordHostSessionEvent`
 * 以驱动 tok/s 测速、实时阶段标签与 400ms 节流 SSE 推送。
 */
export function recordHostAssistantStream(payload: unknown): void {
  const ingested = ingestAssistantStreamFrame(payload)
  if (ingested?.chunkEvent != null) {
    recordHostSessionEvent(ingested.chunkEvent, undefined, ingested.sessionId)
  }
}

export { clearAllLiveAssistantStreams, clearLiveAssistantStream, getLiveAssistantStreamState }
