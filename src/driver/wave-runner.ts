/**
 * DAG 波次并发调度与审稿执行器（schedule 层）：自动波次推进主循环、待派队列排空、独立只读审稿生命周期与受控子代理执行。
 */
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { randomUUID, createHash } from 'node:crypto'
import { projectKey } from '../artifact.js'
import { activeUnits, applyCardModes, type Board, type Unit, type ReviewReason, type ReviewState } from '../schema.js'
import { isGenerateType, resolveNodeType } from '../nodetype.js'
import { runScriptedUnit, scriptedUnitUsesAiSlots, type ScriptedOutcome } from '../scripted.js'
import { cardDirAbs, figureCardDirAbs, outputAbs } from '../packet.js'
import { openLibraryWithFallback } from '../briefkit.js'
import { clearAbort, clearPause, clearUnitAbort, inflight, isAbortRequested, isPauseRequested, isUnitAbortRequested, trackUnit, untrackUnit } from '../control.js'
import { buildReadScope, clearReadScope, markReadScopeAborted, readScopeOf, setReadScope } from '../readscope.js'
import { registerPluginSession, unregisterPluginSession } from '../host-isolation.js'
import { buildSharedPrefixForProject, clearSharedPrefixForChild, setSharedPrefixForChild, unitUsesSharedPrefix } from '../shared-prefix.js'
import { outputInsideProject, upstreamPathsOf } from '../scope.js'
import { resolveExternalDeps } from '../externaldeps.js'
import { ensureXlsxSidecar, isParseableXlsxPath } from '../xlsxparse.js'
import { AUDIT_VERDICT_SCHEMA, buildAuditPrompt, parseAuditVerdict, type AuditCheck, type AuditRefItem, type AuditVerdict } from '../aicheck.js'
import { hostFree, hostLimitOf, reviewCapacity, waveCapacity } from '../slots.js'
import { upstreamRefsOf } from '../retain.js'
import { isRegenReasons } from '../gatelogic.js'
import { toBoardPatch } from '../statemachine.js'
import { isLeaseValid, reclaimIfExpired } from '../lease.js'
import { appendEvent, appendSession, load, save, withLock, writeRun } from '../store.js'
import { existingMaterials, resolveMaterials } from '../materials.js'
import { archiveVersion, ensureFirstVersion } from '../versions.js'
import { deleteImHistorySnapshot, persistSessionHistorySnapshot, projectImHistoryDir } from '../imhistory.js'
import { deleteImSessionSeed, persistImSessionSeed, projectImSeedsDir } from '../imseeds.js'
import { readSessionLog } from '../sessionlog.js'
import { desensitizePaths, extractTurnEndFromEvents, formatLivePhase } from '../session-diag.js'
import { abortControllers, activeChildMeta, activeWaves, addReviewSession, attachFor, autoRunning, bumpLiveStamp, clearUnitAlert, clearUnitTransientAlert, concurrencyOf, type DisposeActivationStatus, disposeActivationWithStatus, type DriverDeps, emitImEvent, ensureAnchor, getLiveSessionEvents, getUnitAlert, isAutoRunning, isRunning, liveProgressByChild, notesCacheOf, OUT_SCHEMA, pendingUnitQueue, promptOf, pushEvidence, registerController, registerLiveChild, releaseReserved, removeReviewSession, reserving, resolveAgentOptionsOf, type ReviewAudit, reviewSet, unitNotes, type UnitResult, unregisterController, unregisterLiveChild, type WaveResult, writingCountOf } from './runtime-state.js'
import { type Activation, allDispatchIds, awaitDispatched, blockBeforeDispatch, canUnblockForDispatch, claimUnit, driverWithRunOptions, interruptChildSafe, isOwnedByCurrentRun, judge, materializeSettledUnitImages, type MaterializeSettledImagesResult, packetText, planForBoard, readPromptTemplate, recalcArtifactFormulasIfNeeded, restorePrev, restorePrevMedia, settleScripted, slotsOf, stashPrev, stashPrevMedia, supportsSharedPrefix, TIMEOUT_PREFIX, unitTimeoutMsOf, withTimeout } from './judge-packet.js'
import { cancelDirectAgent, type DirectAgentActivationOptions, extractAssistantTextFromEvents, extractStructuredJsonFromText, shouldUseDirectAgent, startDirectAgentActivation } from './direct-agent.js'

export { isOwnedByCurrentRun }

const DEFERRED_DISPOSE_CLEANUP_MAX_MS = 10 * 60 * 1000
const DEFAULT_START_TIMEOUT_MS = 30_000

function startTimeoutMsOf(deps: DriverDeps, maxMs: number): number {
  const configured = typeof deps.startTimeoutMs === 'number' && Number.isFinite(deps.startTimeoutMs) && deps.startTimeoutMs > 0
    ? Math.floor(deps.startTimeoutMs)
    : DEFAULT_START_TIMEOUT_MS
  return Math.max(10, Math.min(maxMs, configured))
}

async function withStartTimeout<T>(
  p: Promise<T>,
  ms: number,
  onLateResolve?: (value: T) => void,
): Promise<T> {
  let settled = false
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => {
      if (settled) return
      settled = true
      reject(new Error(TIMEOUT_PREFIX + ms + 'ms'))
    }, ms)
    if (typeof (t as { unref?: () => void }).unref === 'function') {
      (t as { unref: () => void }).unref()
    }
    p.then(
      (v) => {
        if (settled) {
          try { onLateResolve?.(v) } catch { /* 忽略迟到清理异常 */ }
          return
        }
        settled = true
        clearTimeout(t)
        resolve(v)
      },
      (e) => {
        if (settled) return
        settled = true
        clearTimeout(t)
        reject(e)
      },
    )
  })
}

function updateLiveChildPhase(
  project: string,
  childId: string,
  threadId: string,
  unitId: string,
  phaseText: string,
): void {
  const cid = childId.trim()
  const phase = phaseText.trim()
  if (cid === '' || phase === '') return
  const lp = liveProgressByChild.get(cid)
  if (lp == null) return
  const now = Date.now()
  lp.phaseText = phase
  lp.updatedAt = now
  bumpLiveStamp(project)
  emitImEvent(project, {
    type: 'progress',
    threadId,
    unitId,
    childId: cid,
    step: lp.step,
    phaseText: phase,
    livePhase: formatLivePhase(lp.step, phase),
    updatedAt: now,
  })
}

/**
 * 销毁子代理 activation 并按 Fail-Closed 策略回收沙箱/会话登记：
 *  - 先立刻调用 `markReadScopeAborted(childId)` 封锁该子代理的全部后续工具调用；
 *  - 若 `disposed === true`：立即释放 `readScope` / `pluginSession` / `sharedPrefix` / `liveChild`；
 *  - 若 `disposed === false`（超时未完）：立即返回供上层释放项目槽位，但保留中止封锁态与 `pluginSession`，
 *    挂到 `done.finally(...)`（辅以 10 分钟 `unref()` 兜底上限）待底层真正退出后再回收。
 */
export async function disposeChildFailClosed(opts: {
  act: Pick<Activation, 'dispose'> | null | undefined
  childId: string
  timeoutMs?: number
  fallbackCleanupMs?: number
  abortReason?: string
  onTimeout?: () => void
  onCleanup?: () => void
}): Promise<DisposeActivationStatus> {
  const cid = String(opts.childId ?? '').trim()
  if (cid !== '') {
    markReadScopeAborted(cid, opts.abortReason)
  }
  const abortedScopeSnapshot = cid !== '' ? readScopeOf(cid) : null
  const status = await disposeActivationWithStatus(opts.act, opts.timeoutMs ?? 5000, opts.onTimeout)
  // 节点结算/超时放行后立即注销运行态登记（避免已结束项目滞留在 globalLiveRunSummary 与悬浮球运行灯达 10 分钟）；
  // readScope(aborted) / pluginSession 安全围栏仍按 Fail-Closed 延迟回收
  if (cid !== '') {
    unregisterLiveChild(cid)
  }
  const runCleanup = (deferred: boolean): void => {
    if (cid !== '') {
      const curScope = readScopeOf(cid)
      const sameOrGone = !deferred || curScope == null || curScope === abortedScopeSnapshot || curScope.aborted === true
      if (sameOrGone) {
        clearReadScope(cid)
        unregisterPluginSession(cid)
        clearSharedPrefixForChild(cid)
      }
    }
    try { opts.onCleanup?.() } catch { /* 忽略额外清理异常 */ }
  }
  if (status.disposed) {
    runCleanup(false)
    return status
  }
  const capMs = typeof opts.fallbackCleanupMs === 'number' && Number.isFinite(opts.fallbackCleanupMs) && opts.fallbackCleanupMs > 0
    ? Math.floor(opts.fallbackCleanupMs)
    : DEFERRED_DISPOSE_CLEANUP_MAX_MS
  let cleaned = false
  const finishOnce = (): void => {
    if (cleaned) return
    cleaned = true
    clearTimeout(fallbackTimer)
    runCleanup(true)
  }
  const fallbackTimer = setTimeout(finishOnce, capMs)
  fallbackTimer.unref?.()
  void status.done.finally(finishOnce)
  return status
}

function sanitizeReviewError(raw: unknown): string {
  const text = (raw instanceof Error ? raw.message : String(raw ?? '')).trim()
  if (text === '') return ''
  return text
    .replace(/[A-Za-z]:(?!\/\/)[\\/][^\s"'`<>|]+/g, '<path>')
    .replace(/(^|[\s(])\/(?!\/)(?:[^\s"'`<>|()]+\/)+[^\s"'`<>|()]+/g, '$1<path>')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200)
}

function writeCapacityFor(
  slots: ReturnType<typeof slotsOf>,
  conc: ReturnType<typeof concurrencyOf>,
  direct: boolean,
): number {
  if (direct) {
    const writeMax = Number.isFinite(slots.write) ? Math.max(0, Math.floor(slots.write)) : 0
    return Math.max(0, writeMax - conc.writing)
  }
  return waveCapacity({ slots, writing: conc.writing, reviewing: conc.reviewing })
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

/** 槽位释放或上游结算后，按依赖就绪态从待派队列取出可派单元续跑，保留仍在等上游的节点并清理死锁节点 */
export function drainPendingUnits(project: string): void {
  const pk = projectKey(project)
  const entry = pendingUnitQueue.get(pk)
  if (entry == null || entry.ids.size === 0) {
    pendingUnitQueue.delete(pk)
    return
  }
  if (isAbortRequested(project) || isPauseRequested(project) || isAutoRunning(project)) return
  const deps = driverWithRunOptions(project, entry.deps)
  let board: Board
  try {
    board = load(project).board
  } catch {
    return
  }
  const scenario = deps.resolveScenario?.(board) ?? null
  const cardDir = scenario != null ? cardDirAbs(scenario) : deps.cardDir
  const figureCardDir = scenario != null ? figureCardDirAbs(scenario) : ''
  applyCardModes(board, cardDir, figureCardDir)

  const now = new Date().toISOString()
  const pools = allDispatchIds(board, deps, now)
  const readyScript = new Set(pools.script)
  const readyGen = new Set(pools.generate)
  const nodeById = new Map(board.nodes.map((n) => [n.id, n]))
  const liveIds = new Set(inflight(project).map((x) => x.id))
  const resSet = reserving.get(pk)

  const slots = slotsOf(project, deps)
  const conc = concurrencyOf(project, deps)
  const cap = writeCapacityFor(slots, conc, shouldUseDirectAgent(deps))

  const pickedScript: string[] = []
  const pickedGen: string[] = []
  const keptPlanned: string[] = []
  const toRemove: string[] = []

  for (const id of entry.ids) {
    const node = nodeById.get(id)
    if (node == null || node.type !== 'task') {
      toRemove.push(id)
      continue
    }
    if (node.status === 'done' || node.status === 'canceled' || node.status === 'blocked') {
      toRemove.push(id)
      continue
    }
    if (node.status === 'doing' || liveIds.has(id) || resSet?.has(id) === true) {
      toRemove.push(id)
      continue
    }
    if (readyScript.has(id)) {
      const usesAi = scriptedUnitUsesAiSlots({
        project,
        unit: node,
        scenario,
        cardDir,
        snippetDir: deps.snippetDir,
      })
      if (!usesAi) {
        pickedScript.push(id)
      } else if (pickedGen.length < cap) {
        pickedGen.push(id)
      } else {
        keptPlanned.push(id)
      }
      continue
    }
    if (readyGen.has(id)) {
      if (pickedGen.length < cap) {
        pickedGen.push(id)
      } else {
        keptPlanned.push(id)
      }
      continue
    }
    if (node.status === 'planned' || node.status === 'ready') {
      keptPlanned.push(id)
    } else {
      toRemove.push(id)
    }
  }

  const picked = [...pickedScript, ...pickedGen]
  for (const id of toRemove) entry.ids.delete(id)
  for (const id of picked) entry.ids.delete(id)

  const activeWaveCount = activeWaves.get(pk) ?? 0
  const liveOrRunningIds = new Set<string>([
    ...liveIds,
    ...(resSet ?? []),
    ...picked,
    ...board.nodes.filter((n) => n.type === 'task' && n.status === 'doing').map((n) => n.id),
  ])
  const remainingSet = new Set(entry.ids)
  const isResolvableUpstream = (depId: string, seen: Set<string>): boolean => {
    if (seen.has(depId)) return false
    seen.add(depId)
    const depNode = nodeById.get(depId)
    if (depNode == null) return false
    if (depNode.status === 'done') return true
    if (depNode.status === 'canceled' || depNode.status === 'blocked') return false
    if (liveOrRunningIds.has(depId)) return true
    if (remainingSet.has(depId)) {
      const subDeps = depNode.deps ?? []
      return subDeps.length === 0 || subDeps.every((d) => isResolvableUpstream(d, seen))
    }
    return false
  }

  const hasActiveProgress = activeWaveCount > 0 || picked.length > 0 || liveOrRunningIds.size > 0
  for (const id of keptPlanned) {
    if (!entry.ids.has(id)) continue
    if (readyGen.has(id) || readyScript.has(id)) continue
    const node = nodeById.get(id)
    if (node == null) { entry.ids.delete(id); continue }
    const depsList = node.deps ?? []
    const canWait = depsList.length > 0 && depsList.every((d) => isResolvableUpstream(d, new Set([id])))
    if (!canWait || (!hasActiveProgress && !depsList.some((d) => remainingSet.has(d) && (readyGen.has(d) || readyScript.has(d))))) {
      entry.ids.delete(id)
    }
  }

  if (entry.ids.size === 0) pendingUnitQueue.delete(pk)
  if (picked.length === 0) return
  void runWave(project, Math.max(1, picked.length), deps, picked).catch((e: unknown) => {
    deps.log('drain pending units failed', { project, ids: picked, error: e instanceof Error ? e.message : String(e) })
  })
}

/** 派工前幂等预热跨项目 .xlsx 侧车（落在当前项目缓存，绝不写来源项目）并记录轻量软依赖告警事件 */
function prepareExternalDepsForDispatch(project: string, u: Unit, runId: string, deps: DriverDeps): void {
  if (!Array.isArray(u.externalDeps) || u.externalDeps.length === 0) return
  try {
    const extResolved = resolveExternalDeps(project, u.externalDeps, {
      currentProject: project,
      dataRoot: deps.dataRoot,
    })
    for (const ext of extResolved) {
      for (const f of ext.files) {
        if (!f.exists || f.abs === '') continue
        if (isParseableXlsxPath(f.abs)) {
          try { ensureXlsxSidecar(project, f.abs, { log: deps.log }) } catch { /* 侧车预热失败绝不阻断派工 */ }
        }
      }
    }
    const warnings = extResolved
      .filter((e) => e.warning !== '')
      .map((e) => ({
        projectName: e.resolvedProjectName,
        unitId: e.ref.unitId,
        unitTitle: e.unitTitle,
        status: e.status,
        warning: e.warning,
      }))
    if (warnings.length > 0) {
      appendEvent(project, { kind: 'external_dep_warn', id: u.id, runId, warnings })
    }
  } catch { /* 跨项目依赖预热或日志异常绝不阻断派工 */ }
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
  sub: { startActivation(spec: unknown): Promise<Activation>; interrupt?(id: string, authority: unknown): void } | undefined,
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
  const direct = shouldUseDirectAgent(deps)
  // 旧子代理通道需要父锚点与 subagents 服务；直连通道完全不依赖锚点与宿主名额
  const reviewParent = parentAgent == null ? null : parentAgent
  if (!direct && (reviewParent == null || sub == null)) {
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
  if (!direct) {
    // 审稿和写手共用宿主名额：没余额就别起，否则会把下一波写手挤到 ACTIVATION_LIMIT_REACHED
    const liveWriting = writingCountOf(project)
    if (hostFree({ slots, writing: liveWriting, reviewing: live.size }) <= 0) {
      deps.log('review skipped: host capacity exhausted', {
        id: u.id, host: hostLimitOf(slots), writing: liveWriting, reviewing: live.size,
      })
      if (u.review == null) await saveReviewNow(project, u.id, { state: 'skipped', reason: 'host-full' })
      return
    }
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
  const reviewScenario = deps.resolveScenario?.(board) ?? null
  const mats = existingMaterials(resolveMaterials(project, u, { board, scenario: reviewScenario })).map((m) => m.abs)
  const rawUpstreams = upstreamPathsOf(project, u, board.nodes)
    .filter((x) => x.abs !== '' && existsSync(x.abs))
  const extResolvedForReview = Array.isArray(u.externalDeps) && u.externalDeps.length > 0
    ? resolveExternalDeps(project, u.externalDeps, { currentProject: project, dataRoot: deps.dataRoot })
    : []
  const extReviewFiles: Array<{ path: string; title: string }> = []
  for (const ext of extResolvedForReview) {
    for (const f of ext.files) {
      if (!f.exists || f.abs === '') continue
      extReviewFiles.push({
        path: f.abs,
        title: '跨项目参考｜《' + ext.resolvedProjectName + '》· ' + ext.unitTitle,
      })
    }
  }
  // Prompt 390：审稿前幂等预热本节素材与上游（含跨项目只读依赖）中的 .xlsx 预解析侧车（落当前项目目录，绝不阻断审稿），
  // 确保随后 buildReadScope({ readOnly: true }) 与 buildAuditPrompt 同步放行并展示侧车路径
  const sidecarByPath = new Map<string, string>()
  for (const p of [...mats, ...rawUpstreams.map((x) => x.abs), ...extReviewFiles.map((x) => x.path)]) {
    if (!isParseableXlsxPath(p)) continue
    const key = p.toLowerCase()
    if (sidecarByPath.has(key)) continue
    try {
      const sc = ensureXlsxSidecar(project, p, { log: deps.log })
      if (sc != null && sc !== '') sidecarByPath.set(key, sc)
    } catch { /* 侧车预热失败绝不阻断审稿 */ }
  }
  const materialRefs: AuditRefItem[] = mats.map((p) => {
    const sc = sidecarByPath.get(p.toLowerCase())
    return sc != null ? { path: p, sidecar: sc } : { path: p }
  })
  const nodeById = new Map(board.nodes.map((n) => [n.id, n]))
  const upstreamRefs: AuditRefItem[] = [
    ...rawUpstreams.map((x) => {
      const node = nodeById.get(x.id)
      const title = typeof node?.title === 'string' ? node.title.trim() : ''
      const sc = sidecarByPath.get(x.abs.toLowerCase())
      return {
        path: x.abs,
        ...(title !== '' ? { title } : {}),
        ...(sc != null ? { sidecar: sc } : {}),
      }
    }),
    ...extReviewFiles.map((x) => {
      const sc = sidecarByPath.get(x.path.toLowerCase())
      return {
        path: x.path,
        title: x.title,
        ...(sc != null ? { sidecar: sc } : {}),
      }
    }),
  ]
  const notes = (audit.notes ?? unitNotes(project, u.id).map((n) => n.text))
    .map((s) => String(s ?? '').trim())
    .filter((s) => s !== '')
  if (notes.length === 0 && typeof u.note === 'string' && u.note.trim() !== '') {
    notes.push(u.note.trim())
  }
  const packet = buildAuditPrompt({
    outputAbs: output,
    extraOutputs,
    materials: materialRefs,
    upstreams: upstreamRefs,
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
      // F-13：审稿只读范围（清空写范围与技能、禁写与 shell，放行上游与跨项目只读产物供核对）在 startActivation 前预构
      const reviewScope = buildReadScope({
        project,
        unit: u,
        nodes: board.nodes,
        materials: mats,
        includeUpstreams: true,
        readOnly: true,
        dataRoot: deps.dataRoot,
      })
      // 初审也带上材料（图能直接看；文件给只读副本句柄），失败同样降级留痕
      // Prompt 250：启动阶段增加 30s 超时保护，避免 attachFor / startActivation 挂死永久锁住 running
      const att = await withTimeout(attachFor(project, u, deps), 30000)
      const auditFields = {
        parent: reviewParent,
        agentPreset: deps.reviewerPreset != null && deps.reviewerPreset !== '' ? deps.reviewerPreset : deps.agentPreset,
        // Prompt 505：AI 审查与写手节点解耦，严格遵循全局 AI 模型配置中的 reviewer > 全局默认
        agentOptions: await resolveAgentOptionsOf(deps, null, 'reviewer'),
        cwd: project,
        prompt: promptOf(packet, att),
        outputSchema: AUDIT_VERDICT_SCHEMA,
      }
      act = direct
        ? await withTimeout(startDirectAgentActivation({
          deps,
          role: 'reviewer',
          sessionIdPrefix: 'wb-r-' + u.id + '-',
          cwd: project,
          agentPreset: auditFields.agentPreset,
          agentOptions: auditFields.agentOptions,
          prompt: auditFields.prompt,
          outputSchema: AUDIT_VERDICT_SCHEMA as unknown as Record<string, unknown>,
          signal: ac.signal,
          onBeforeStart: (sid) => {
            setReadScope(sid, reviewScope)
          },
          onSessionFallback: (oldSid) => {
            clearReadScope(oldSid)
            unregisterPluginSession(oldSid)
          },
        }), 30000)
        : await withTimeout(sub!.startActivation({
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
        registerPluginSession(rcid, 'reviewer')
        setReadScope(rcid, reviewScope)
        addReviewSession(project, rcid)
        registerLiveChild(rcid, {
          project,
          unitId: u.id,
          threadId: 'unit:' + u.id,
          role: 'review',
          expectedProvider: auditFields.agentOptions.provider,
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
            deleteImHistorySnapshot(projectImHistoryDir(project), 'review:' + u.id)
            deleteImSessionSeed(projectImSeedsDir(project), 'review:' + u.id)
            node.review.childId = rcid
            save(project, cur, { actor: 'solution:reviewer' })
          })
        } catch { /* 写盘失败不影响继续等待审稿结果 */ }
      }
      let structured: unknown = null
      let turnError = ''
      try {
        const r = await withTimeout(act.result, Math.min(deps.maxUnitMs, 180000))
        const rec = r as unknown as { structured?: unknown; error?: unknown }
        structured = rec.structured ?? null
        // DSH 0.4.0-rc.2：subagent 废弃 outputSchema 时 structured 可能为空，回退从返回文本中解析 JSON 裁决
        if (structured == null) {
          const fallbackText = extractSubagentText(r)
          if (fallbackText != null && fallbackText.trim() !== '') {
            const parsed = extractStructuredJsonFromText(fallbackText)
            if (parsed !== undefined) structured = parsed
          }
        }
        if (structured == null && typeof rec.error === 'string' && rec.error.trim() !== '') {
          turnError = rec.error.trim()
        }
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err ?? '')
        if (errMsg.startsWith(TIMEOUT_PREFIX)) {
          turnError = 'AI 审查超时'
        } else if (errMsg.trim() !== '') {
          turnError = errMsg.trim()
        }
        // F-13：审稿超时/异常立刻触发 ac.abort() 与 sub.interrupt 通知底层中止；仍按"回执坏"处理，不拦、不重试
        try { ac.abort() } catch { /* 忽略 */ }
        if (!cancelDirectAgent(rcid, 'user')) {
          interruptChildSafe(sub, reviewParent, rcid, (e2) => {
            deps.log('interrupt on review failed', { id: u.id, childId: rcid, error: e2 instanceof Error ? e2.message : String(e2) })
          })
        }
      }
      if (rcid !== '') {
        try { memReviewEvents = getLiveSessionEvents(rcid, deps) } catch { memReviewEvents = null }
      }
      verdict = parseAuditVerdict(structured, audit.checks)
      if (verdict.ok !== true && turnError !== '') {
        const sanitizedTurnError = sanitizeReviewError(turnError)
        if (sanitizedTurnError !== '') {
          verdict = { ...verdict, error: sanitizedTurnError }
        }
      }
    } catch (e) {
      try { ac.abort() } catch { /* 忽略 */ }
      if (!cancelDirectAgent(rcid, 'user')) {
        interruptChildSafe(sub, reviewParent, rcid, (err) => {
          deps.log('interrupt on review error failed', { id: u.id, childId: rcid, error: err instanceof Error ? err.message : String(err) })
        })
      }
      const rawErr = e instanceof Error ? e.message : String(e)
      const cleanErr = rawErr.startsWith(TIMEOUT_PREFIX) ? 'AI 审查超时' : sanitizeReviewError(rawErr)
      verdict = { ok: false, pass: false, items: [], error: cleanErr !== '' ? cleanErr : 'AI审核不可用' }
    } finally {
      // F-13 / Prompt 451：无论前面哪一步抛错，act.dispose() 都在 finally 中带超时护栏与 Fail-Closed 封锁回收
      await disposeChildFailClosed({
        act,
        childId: rcid,
        timeoutMs: deps.disposeTimeoutMs ?? 5000,
        onTimeout: () => {
          deps.log('act.dispose timeout', { id: u.id, childId: rcid, phase: 'review' })
        },
      })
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
        const persistedError = failed && verdict.error ? sanitizeReviewError(verdict.error) : ''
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
          ...(persistedError !== '' ? { error: persistedError } : {}),
        }
        save(project, cur, { actor: 'solution:reviewer' })
      })
      if (stale) {
        appendEvent(project, { kind: 'review', id: u.id, stale: true })
        deps.log('review discarded (stale)', { id: u.id })
        return
      }
      if (!failed && state === 'passed') {
        clearUnitTransientAlert(project, u.id, rcid)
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
            replace: true,
            ...(deps.dshHome != null ? { dshHome: deps.dshHome } : {}),
          })
          try {
            persistImSessionSeed(projectImSeedsDir(project), {
              threadId: 'review:' + u.id,
              sessionId: rcid,
              memoryEvents: memReviewEvents,
              log: deps.log,
              ...(deps.dshHome != null ? { dshHome: deps.dshHome } : {}),
            })
          } catch { /* 种子落盘失败不影响审稿主流程 */ }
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
        removeReviewSession(project, rcid)
        // 若前置激活失败（未进入内层 finally），兜底清理尚未标记封锁态的残留登记
        const curScope = readScopeOf(rcid)
        if (curScope == null || curScope.aborted !== true) {
          clearReadScope(rcid)
          unregisterPluginSession(rcid)
          unregisterLiveChild(rcid)
        }
      }
    }
  })()
}

const STALE_REVIEW_NO_CHILD_MS = 2 * 60 * 1000
const STALE_REVIEW_MAX_MS = 3 * 60 * 1000
const STALE_REVIEW_RECOVER_THROTTLE_MS = 15 * 1000
const STALE_DOING_NO_CHILD_MS = 2 * 60 * 1000
const STALE_DOING_LIVE_ACTIVE_MS = 3 * 60 * 1000
const staleReviewRecoverAt = new Map<string, number>()

/**
 * 统一僵尸 `doing`（非审稿阶段）判据：
 *  - 仅当 `node.status === 'doing'` 且 `node.phase !== 'review'` 时参与判定；
 *  - 若本进程 `inflight` / `reserving` / 活动波次 `isRunning` 或 `liveProgressByChild` 有近期活跃记录 → 返回 `false`；
 *  - 若 `node.lease == null` → 返回 `false`（兼容无租约的测试夹具与历史静态板）；
 *  - 否则，若租约已过期（`!isLeaseValid`），或 `childId` 为空且租约已超 2 分钟 → 返回 `true`。
 */
export function isStaleDoingUnit(
  project: string,
  node: Pick<Unit, 'id' | 'status' | 'phase' | 'lease' | 'childId'>,
  now: number = Date.now(),
): boolean {
  if (node.status !== 'doing' || node.phase === 'review') return false
  if (inflight(project).some((x) => x.id === node.id)) return false
  if (reserving.get(projectKey(project))?.has(node.id) === true) return false
  if (isRunning(project)) return false
  const cid = typeof node.childId === 'string' ? node.childId.trim() : ''
  if (cid !== '') {
    const lp = liveProgressByChild.get(cid)
    if (lp != null && Number.isFinite(lp.updatedAt) && now - lp.updatedAt < STALE_DOING_LIVE_ACTIVE_MS) {
      return false
    }
  }
  if (node.lease == null) return false
  if (!isLeaseValid(node.lease, new Date(now).toISOString())) return true
  if (cid === '') {
    const atMs = Date.parse(node.lease.at)
    if (!Number.isFinite(atMs) || now - atMs >= STALE_DOING_NO_CHILD_MS) return true
  }
  return false
}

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
  const direct = shouldUseDirectAgent(deps)
  const sub = direct
    ? undefined
    : (deps.resolve('subagents') as { startActivation(spec: unknown): Promise<Activation>; interrupt?(id: string, authority: unknown): void } | undefined)
  if (!direct && sub == null) return { ok: false, error: '缺少锚点或子代理服务' }
  if (deps.reviewEnabled !== true) return { ok: false, error: '当前未开启 AI 初审' }
  // 先检审稿池（旧模式兼检宿主名额），避免容量满时把盘上旧 review 清掉又启动不了
  const slots = slotsOf(project, deps)
  if (
    reviewCapacity({ reviewing: live.size, slots }) <= 0
    || (!direct && hostFree({ slots, writing: writingCountOf(project), reviewing: live.size }) <= 0)
  ) {
    return { ok: false, error: '审稿名额已满，请稍后再试' }
  }
  let reviewAnchorAgent: unknown = null
  if (!direct) {
    const ens = await ensureAnchor(project, board, deps, 'rv-' + randomUUID().slice(0, 8))
    if (!ens.ok) return { ok: false, error: ens.error }
    reviewAnchorAgent = ens.anchorAgent
  }
  await withLock(project, () => {
    const cur = load(project).board
    const n = cur.nodes.find((x) => x.id === id)
    if (n == null) return
    n.review = null
    save(project, cur, { actor: 'human:review-retry' })
  })
  // 清盘只改了盘上副本；startReview 的守卫看的是传入的 node 对象，不同步清掉会立刻 return（按钮空转）
  node.review = null
  await startReview(project, board, node, deps, reviewAnchorAgent, sub, {
    points,
    selfCheck,
    checks: [],
    skipped: true,
    notes: unitNotes(project, node.id).map((n) => n.text),
  })
  return { ok: true }
}

export interface RunWaveOptions {
  /**
   * R12：开工 = **跑到没有可派单元为止**（滑动窗口自动推进），不是只跑一波。
   * 并发池（slots.write）只是同时在飞的上限，不是流程闸门；确认/打回不挡派工。
   */
  autoContinue?: boolean
  /** 安全上限：每波至少 1 个单元，正常远用不到；只为防"某个 bug 导致永远有就绪集"把进程拖死 */
  maxWaves?: number
  /**
   * Prompt 320：限定本轮多波自动续跑的允许派工节点范围（与单节定点重生成的 onlyIds 严格解耦）：
   * 保持 autoRunning 锁与 autoContinue 自动逐波续跑语义不变，且绝不自动解封 blocked 节点。
   */
  scopeIds?: string[]
  /**
   * 显式指定本轮开工允许干净解封的 `blocked` 节点 ID 列表：
   * 仅当某节点满足 `canUnblockForDispatch` 时解封并纳入本轮调度，且每节本轮最多解封一次（防止重试再失败后死循环）。
   */
  unblockIds?: string[]
}

const DEFAULT_SENTINEL_ABORT_REASON = '异常监测触发自动熔断，请检查节点配置、依赖或参考素材后重试'

/** 提取哨兵熔断告警原因并脱敏本机绝对路径，供写手与 AI 槽位模板统一落盘到 blocked.lastReject */
function sentinelReasonsOf(project: string, unitId: string, childId?: string | null): string[] {
  const alert = getUnitAlert(project, unitId, childId)
  if (alert == null) return [DEFAULT_SENTINEL_ABORT_REASON]
  const reasons: string[] = []
  const summary = desensitizePaths(String(alert.summary ?? ''), project).trim()
  const code = String(alert.code ?? '').trim()
  if (summary !== '') {
    const withCode = code !== '' && !summary.includes(code) ? `[${code}] ${summary}` : summary
    reasons.push(withCode)
  } else if (code !== '') {
    reasons.push(`[${code}] ${DEFAULT_SENTINEL_ABORT_REASON}`)
  }
  const detail = desensitizePaths(String(alert.detail ?? ''), project).trim()
  if (detail !== '' && detail !== summary) {
    reasons.push(detail.length > 260 ? detail.slice(0, 259) + '…' : detail)
  }
  return reasons.length > 0 ? reasons : [DEFAULT_SENTINEL_ABORT_REASON]
}

/**
 * 统一解封指定清单中当前已满足前置依赖与合法性校验的 `blocked` 节点：
 * 抛开旧失败历史（清 `lastReject` / `childId` / IM 快照与种子 / 残留告警），写入 `regenerate` 事件并返回实际解封 ID。
 */
async function unblockReadyUnitsForRun(
  project: string,
  ids: Iterable<string>,
  runId: string,
  cardDir: string,
  figureCardDir: string,
): Promise<string[]> {
  const clean = [...new Set([...ids].map((x) => String(x).trim()).filter((x) => x !== ''))]
  if (clean.length === 0) return []
  const unblocked: string[] = []
  await withLock(project, () => {
    const cur = load(project).board
    const probeBoard: Board = { ...cur, nodes: cur.nodes.map((n) => ({ ...n })) }
    applyCardModes(probeBoard, cardDir, figureCardDir)
    let changed = false
    for (const id of clean) {
      const node = cur.nodes.find((n) => n.id === id)
      const probe = probeBoard.nodes.find((n) => n.id === id)
      if (node == null || probe == null || node.status !== 'blocked') continue
      if (!canUnblockForDispatch(probeBoard, probe)) continue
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
      const histDir = projectImHistoryDir(project)
      const seedsDir = projectImSeedsDir(project)
      for (const id of unblocked) {
        clearUnitAlert(project, id)
        deleteImHistorySnapshot(histDir, 'unit:' + id)
        deleteImHistorySnapshot(histDir, 'review:' + id)
        deleteImSessionSeed(seedsDir, 'unit:' + id)
        deleteImSessionSeed(seedsDir, 'review:' + id)
      }
    }
  })
  return unblocked
}

type DispatchedJob = { u: Unit; act: Activation; ac: AbortController; t0: number; childId: string; freshSession: boolean }

type SubagentsServiceLike = {
  startActivation(spec: unknown): Promise<Activation>
  interrupt?(id: string, authority: unknown): void
}

function buildEmptyDispatchHint(opts: {
  board: Board
  want: readonly string[]
  hasScope: boolean
  noOut: number
}): string {
  if (opts.want.length > 0) {
    return '指定单元当前不可派工：' + opts.want.join(',') + '（可能已完成 / 依赖未满足 / 人审形态 / 缺产物路径 / 不是就绪脚本段）'
  }
  if (opts.hasScope) {
    return '所选范围内暂无可派工节点（可能上游依赖尚未生成或均已完成/阻塞）'
  }
  if (opts.noOut > 0) {
    return '没有可派工的单元：' + opts.noOut + ' 个未完成单元缺产物路径，先点「补全产物路径」'
  }
  const pausedCount = opts.board.nodes.filter((n) => n.type === 'task' && n.status === 'blocked').length
  return pausedCount > 0
    ? '没有可派工的单元：' + pausedCount + ' 个节点失败暂停（阻塞），点工具条「重试阻塞 ' + pausedCount + '」重新开工'
    : '没有就绪单元（依赖未完成或都在跑）'
}

function buildCapacityFullHint(
  slots: ReturnType<typeof slotsOf>,
  conc: ReturnType<typeof concurrencyOf>,
  direct: boolean,
): string {
  return direct
    ? '写手并发名额已满（write=' + slots.write + '）：在跑写手 ' + conc.writing + '，这一波先不派工。等当前任务结束再继续'
    : '宿主子代理名额已满（host=' + conc.host + '）：在跑写手 ' + conc.writing + ' + 审稿 ' + conc.reviewing
      + '，这一波先不派工。等这批结束再点「开工」，或把宿主「设置 → 插件 → Subagent → 子智能体并行数量上限」调大'
      + '（插件配置 slots.host 要跟着改，两者必须一致）'
}

/** 快路径（纯本地 0-Token）：无 AI 槽位的固定模板与 JS 脚本直出，不占写手并发槽。 */
async function executeFastScriptedUnit(ctx: {
  project: string
  boardSnap: Board
  u: Unit
  runId: string
  deps: DriverDeps
  scenario: ReturnType<NonNullable<DriverDeps['resolveScenario']>>
  cardDir: string
  unitTimeoutMs: number
  onDispatched: (id: string) => void
}): Promise<UnitResult | null> {
  const { project, boardSnap, u, runId, deps, scenario, cardDir, unitTimeoutMs } = ctx
  if (!await claimUnit(project, u, runId, deps, unitTimeoutMs)) {
    deps.log('scripted claim refused (valid lease)', { id: u.id, runId })
    return null
  }
  ctx.onDispatched(u.id)
  appendEvent(project, { kind: 'claim', id: u.id, runId, scripted: true })
  try {
    await withLock(project, () => {
      const cur = load(project).board
      const node = cur.nodes.find((n) => n.id === u.id)
      if (node == null) return
      const first = ensureFirstVersion(project, node)
      if (first != null && first.ok) save(project, cur, { actor: 'solution:driver' })
    })
  } catch { /* 补建 v1 失败不阻断脚本执行 */ }
  const prevScriptedMedia = stashPrevMedia(project, u)
  prepareExternalDepsForDispatch(project, u, runId, deps)
  const t0 = Date.now()
  const scriptedMats = existingMaterials(resolveMaterials(project, u, { board: boardSnap, scenario }))
    .map((m) => ({ rel: m.rel, abs: m.abs, name: m.name }))
  let outcome: ScriptedOutcome
  try {
    outcome = await runScriptedUnit({
      project,
      board: boardSnap,
      unit: u,
      scenario,
      cardDir,
      snippetDir: deps.snippetDir,
      dataRoot: deps.dataRoot,
      materials: scriptedMats,
      buildXlsxBuffer: deps.buildXlsxBuffer,
      isAborted: () => isAbortRequested(project) || isUnitAbortRequested(project, u.id),
      aiSlotRunner: (req) => runScopedSubagent(project, boardSnap, deps, {
        ...req,
        readOnly: true,
        role: 'text_only',
        writeUnit: u,
      }),
      log: deps.log,
    })
  } catch (e) {
    outcome = {
      ok: false,
      kind: (u.cmd ?? '').trim().startsWith('snippet:') ? 'snippet' : 'command',
      reasons: ['脚本段异常：' + (e instanceof Error ? e.message : String(e))],
      bytes: 0,
      outputAbs: '',
    }
  }
  const scriptedRes = await settleScripted(
    project,
    u,
    runId,
    deps,
    outcome,
    Date.now() - t0,
    prevScriptedMedia,
    { requireOwnership: true },
  )
  if (scriptedRes.ok && !isAbortRequested(project)) {
    clearUnitTransientAlert(project, u.id)
  }
  if ((!scriptedRes.ok || isAbortRequested(project)) && scriptedRes.status !== 'stale') {
    restorePrevMedia(project, prevScriptedMedia)
  }
  return scriptedRes
}

/** 含 `{{ai:...}}` 槽位的固定模板节点并发执行器：纳入写手并发窗口，打通实时进度、childId 落盘与单节即时中止。 */
async function executeAiSlotScriptedUnit(ctx: {
  project: string
  boardSnap: Board
  u: Unit
  runId: string
  deps: DriverDeps
  scenario: ReturnType<NonNullable<DriverDeps['resolveScenario']>>
  cardDir: string
  unitTimeoutMs: number
  ac: AbortController
  unreserveOne: (id: string) => void
  isRunAborted: () => boolean
  onDispatched: (id: string) => void
}): Promise<UnitResult | null> {
  const { project, boardSnap, u, runId, deps, scenario, cardDir, unitTimeoutMs, ac, unreserveOne } = ctx
  if (ctx.isRunAborted() || isAbortRequested(project) || ac.signal.aborted) {
    unreserveOne(u.id)
    return null
  }
  if (!await claimUnit(project, u, runId, deps, unitTimeoutMs)) {
    unreserveOne(u.id)
    deps.log('ai-slot scripted claim refused (valid lease)', { id: u.id, runId })
    return null
  }
  ctx.onDispatched(u.id)
  appendEvent(project, { kind: 'claim', id: u.id, runId, scripted: true, aiSlots: true })
  try {
    await withLock(project, () => {
      const cur = load(project).board
      const node = cur.nodes.find((n) => n.id === u.id)
      if (node == null) return
      const first = ensureFirstVersion(project, node)
      if (first != null && first.ok) save(project, cur, { actor: 'solution:driver' })
    })
  } catch { /* 补建 v1 失败不阻断模板执行 */ }
  const prevBackup = stashPrev(project, u)
  const prevScriptedMedia = stashPrevMedia(project, u)
  try {
    deleteImHistorySnapshot(projectImHistoryDir(project), 'unit:' + u.id)
    deleteImSessionSeed(projectImSeedsDir(project), 'unit:' + u.id)
  } catch { /* 清理旧会话快照失败不阻断执行 */ }

  const threadId = 'unit:' + u.id
  const prepCid = 'tpl-' + runId + '-' + u.id
  const ensurePrepProgress = (phaseText: string): void => {
    if (!activeChildMeta.has(prepCid)) {
      registerLiveChild(prepCid, {
        project,
        unitId: u.id,
        threadId,
        role: 'write',
        deps,
        ac,
      })
    }
    updateLiveChildPhase(project, prepCid, threadId, u.id, phaseText)
  }

  registerController(project, u.id, ac)
  trackUnit(project, { id: u.id, childId: prepCid })
  unreserveOne(u.id)
  ensurePrepProgress('准备填充固定模板 AI 槽位…')
  prepareExternalDepsForDispatch(project, u, runId, deps)

  const t0 = Date.now()
  let lastSlotCid = ''
  let sentinelAborted: boolean = false
  const scriptedMats = existingMaterials(resolveMaterials(project, u, { board: boardSnap, scenario }))
    .map((m) => ({ rel: m.rel, abs: m.abs, name: m.name }))
  let outcome: ScriptedOutcome
  try {
    outcome = await runScriptedUnit({
      project,
      board: boardSnap,
      unit: u,
      scenario,
      cardDir,
      snippetDir: deps.snippetDir,
      dataRoot: deps.dataRoot,
      materials: scriptedMats,
      buildXlsxBuffer: deps.buildXlsxBuffer,
      signal: ac.signal,
      isAborted: () => ctx.isRunAborted() || isAbortRequested(project) || isUnitAbortRequested(project, u.id) || ac.signal.aborted,
      onSlotProgress: ({ slotIndex, slotTotal, slotKey }) => {
        const phase = '填充 AI 槽位 ' + String(slotIndex) + '/' + String(slotTotal) + ' · ' + slotKey
        trackUnit(project, { id: u.id, childId: prepCid })
        ensurePrepProgress(phase)
      },
      aiSlotRunner: async (req) => {
        const phase = req.slotIndex != null && req.slotTotal != null && req.slotKey != null && req.slotKey !== ''
          ? '填充 AI 槽位 ' + String(req.slotIndex) + '/' + String(req.slotTotal) + ' · ' + req.slotKey
          : '填充固定模板 AI 槽位'
        const res = await runScopedSubagent(project, boardSnap, deps, {
          ...req,
          readOnly: true,
          role: 'text_only',
          writeUnit: u,
          signal: req.signal ?? ac.signal,
          liveTrack: {
            unitId: u.id,
            threadId,
            initialPhaseText: phase,
            bindUnitChildId: true,
            runId,
          },
        })
        if (typeof res.childId === 'string' && res.childId !== '') {
          lastSlotCid = res.childId
        }
        if (res.abortedBySentinel === true) sentinelAborted = true
        return res
      },
      log: deps.log,
    })
  } catch (e) {
    outcome = {
      ok: false,
      kind: (u.cmd ?? '').trim().startsWith('snippet:') ? 'snippet' : 'command',
      reasons: ['脚本段异常：' + (e instanceof Error ? e.message : String(e))],
      bytes: 0,
      outputAbs: '',
    }
  }

  // 必须先于 unregisterLiveChild 读取哨兵熔断标记与告警，且哨兵熔断优先于用户中止（reportLiveAlert 内部会同步置位 isUnitAbortRequested）
  const isSentinelAborted = Boolean(sentinelAborted)
    || activeChildMeta.get(prepCid)?.abortedBySentinel === true
    || (lastSlotCid !== '' && activeChildMeta.get(lastSlotCid)?.abortedBySentinel === true)
  const sentinelReasons = isSentinelAborted ? sentinelReasonsOf(project, u.id, lastSlotCid || prepCid) : []
  const isUserAborted = !isSentinelAborted && (
    ctx.isRunAborted()
    || isAbortRequested(project)
    || isUnitAbortRequested(project, u.id)
    || ac.signal.aborted
  )
  unregisterLiveChild(prepCid)
  untrackUnit(project, u.id)
  unregisterController(project, u.id)
  clearUnitAbort(project, u.id)
  unreserveOne(u.id)
  if (!isPauseRequested(project)) drainPendingUnits(project)

  const elapsedMs = Date.now() - t0
  if (isSentinelAborted) {
    let staleSettle = false
    await withLock(project, () => {
      const cur = load(project).board
      const node = cur.nodes.find((n) => n.id === u.id)
      if (node == null || !isOwnedByCurrentRun(node, runId, u.id)) {
        staleSettle = true
        deps.log('stale ai-slot scripted sentinel abort settle skipped', {
          id: u.id,
          runId,
          currentStatus: node?.status ?? '',
          currentOwner: node?.owner ?? '',
        })
        return
      }
      restorePrev(project, u.id, prevBackup)
      restorePrevMedia(project, prevScriptedMedia)
      Object.assign(node, toBoardPatch('to-write', true))
      node.owner = null
      node.lease = null
      node.review = null
      const prevBytes = prevBackup != null && existsSync(prevBackup) ? statSync(prevBackup).size : undefined
      node.lastReject = {
        at: new Date().toISOString(),
        by: 'solution:sentinel',
        level: 'accept',
        reasons: sentinelReasons,
        prevOutput: prevBackup ?? undefined,
        prevBytes,
      }
      save(project, cur, { actor: 'solution:driver' })
    })
    if (staleSettle) {
      return {
        id: u.id,
        ok: false,
        status: 'stale',
        reasons: ['租约归属已变更，跳过过期模板异常熔断结算'],
        bytes: 0,
        elapsedMs,
      }
    }
    appendEvent(project, {
      kind: 'settle',
      id: u.id,
      ok: false,
      bytes: 0,
      reasons: sentinelReasons,
      runId,
      scripted: true,
      sentinelAborted: true,
    })
    deps.log('ai-slot scripted sentinel aborted', { id: u.id, elapsedMs, reasons: sentinelReasons })
    return { id: u.id, ok: false, status: 'blocked', reasons: sentinelReasons, bytes: 0, elapsedMs }
  }
  if (isUserAborted) {
    let staleSettle = false
    await withLock(project, () => {
      const cur = load(project).board
      const node = cur.nodes.find((n) => n.id === u.id)
      if (node == null || !isOwnedByCurrentRun(node, runId, u.id)) {
        staleSettle = true
        deps.log('stale ai-slot scripted abort rollback skipped', {
          id: u.id,
          runId,
          currentStatus: node?.status ?? '',
          currentOwner: node?.owner ?? '',
        })
        return
      }
      restorePrev(project, u.id, prevBackup)
      restorePrevMedia(project, prevScriptedMedia)
      const attempts = node.attempts ?? 1
      Object.assign(node, toBoardPatch('to-write'))
      node.owner = null
      node.lease = null
      node.attempts = Math.max(0, attempts - 1)
      node.review = null
      save(project, cur, { actor: 'solution:driver' })
    })
    if (staleSettle) {
      return {
        id: u.id,
        ok: false,
        status: 'stale',
        reasons: ['租约归属已变更，跳过过期模板中止回滚'],
        bytes: 0,
        elapsedMs,
      }
    }
    appendEvent(project, {
      kind: 'settle',
      id: u.id,
      ok: false,
      bytes: 0,
      reasons: ['已中止'],
      runId,
      scripted: true,
    })
    deps.log('ai-slot scripted aborted', { id: u.id, elapsedMs })
    return { id: u.id, ok: false, status: 'planned', reasons: ['已中止'], bytes: 0, elapsedMs }
  }

  const scriptedRes = await settleScripted(
    project,
    u,
    runId,
    deps,
    outcome,
    elapsedMs,
    prevScriptedMedia,
    { requireOwnership: true },
  )
  if (scriptedRes.ok && !isAbortRequested(project)) {
    clearUnitTransientAlert(project, u.id, lastSlotCid || prepCid)
  }
  if ((!scriptedRes.ok || isAbortRequested(project)) && scriptedRes.status !== 'stale') {
    restorePrevMedia(project, prevScriptedMedia)
  }
  if (!isPauseRequested(project)) drainPendingUnits(project)
  return scriptedRes
}

function sha1FileSafe(absPath: string): string | null {
  try {
    return createHash('sha1').update(readFileSync(absPath)).digest('hex')
  } catch {
    return null
  }
}

/**
 * 写手交卷 `taskId` 归属强校验（Prompt 726）：
 * 若提交了非本节 `expectedTaskId`（或显式传入 `taskId` 字段但为空串），一律拒绝并引导自纠，防止跨节点串台误验收。
 */
export function validateWriterTaskIdArg(
  expectedTaskId: string,
  rawArgs: unknown,
  targetAbs: string,
): { ok: true } | { ok: false; error: string } {
  const expected = String(expectedTaskId ?? '').trim()
  if (expected === '' || rawArgs == null || typeof rawArgs !== 'object' || Array.isArray(rawArgs)) {
    return { ok: true }
  }
  const rec = rawArgs as Record<string, unknown>
  const hasTaskIdField = Object.prototype.hasOwnProperty.call(rec, 'taskId')
  const submitted = typeof rec.taskId === 'string' ? rec.taskId.trim() : ''
  if ((submitted !== '' && submitted !== expected) || (hasTaskIdField && submitted === '')) {
    return {
      ok: false,
      error: '交卷 taskId 不匹配：当前会话任务为 "' + expected + '"（目标产物：' + targetAbs + '），但提交的 taskId 为 "' + (submitted || '（空）') + '"（疑似跨节点串台）。请确认仅写入本节目标产物后，以 structured_output_writer({ "taskId": "' + expected + '", "summary": "一句话" }) 重新交卷。',
    }
  }
  return { ok: true }
}

/** 构造直连写手产物落盘闸门与空手完结同会话续催钩子（单波模式与滑动窗口模式共用） */
function buildWriterDeliveryHooks(ctx: {
  project: string
  u: Unit
  board: Board
  scenario: ReturnType<NonNullable<DriverDeps['resolveScenario']>>
  prevBackupPath: string | null
  startT0: number
  unitTimeoutMs: number
  getChildId: () => string
  isRunAborted: () => boolean
}): Pick<DirectAgentActivationOptions, 'validateStructuredOutput' | 'onTurnCompletedWithoutDeliverable'> {
  const { project, u, board, scenario, prevBackupPath, startT0, unitTimeoutMs, getChildId, isRunAborted } = ctx
  const relOut = String(u.output ?? '').replace(/\\/g, '/')
  const targetAbs = outputAbs(project, u.output) || join(project, relOut)

  return {
    validateStructuredOutput: (rawArgs: unknown) => {
      const taskIdCheck = validateWriterTaskIdArg(String(u.id), rawArgs, targetAbs)
      if (!taskIdCheck.ok) return taskIdCheck
      const v = judge(project, u, { board, scenario })
      if (!v.ok) {
        return {
          ok: false,
          error: '目标产物尚未落盘或为空（' + v.reasons.join('；') + '），暂不能交卷。请先调用 write 工具将本节完整正文写入 ' + targetAbs + '，确认写入成功后再调用 structured_output_writer({ "taskId": "' + u.id + '", "summary": "一句话" }) 结束任务。',
        }
      }
      if (prevBackupPath != null && prevBackupPath !== '' && existsSync(prevBackupPath) && existsSync(targetAbs)) {
        try {
          const curStat = statSync(targetAbs)
          const prevStat = statSync(prevBackupPath)
          if (curStat.mtimeMs < startT0 - 50 && curStat.size === prevStat.size) {
            const curSha = sha1FileSafe(targetAbs)
            const prevSha = sha1FileSafe(prevBackupPath)
            if (curSha != null && prevSha != null && curSha === prevSha) {
              return {
                ok: false,
                error: '本轮尚未向目标文件写入新内容，请调用 write 写入本轮新正文到 ' + targetAbs + ' 后再调用 structured_output_writer({ "taskId": "' + u.id + '", "summary": "一句话" }) 交卷。',
              }
            }
          }
        } catch { /* 状态读取失败不阻断既有校验 */ }
      }
      return { ok: true }
    },
    onTurnCompletedWithoutDeliverable: () => {
      if (isRunAborted() || isAbortRequested(project) || isUnitAbortRequested(project, u.id)) {
        return null
      }
      const cid = getChildId().trim()
      if (cid !== '' && activeChildMeta.get(cid)?.abortedBySentinel === true) {
        return null
      }
      const remainingMs = unitTimeoutMs - (Date.now() - startT0)
      if (remainingMs < 25_000) {
        return null
      }
      const v = judge(project, u, { board, scenario })
      if (v.ok) return null
      const missingPaths: string[] = []
      const seen = new Set<string>()
      const addPath = (abs: string): void => {
        const clean = abs.trim()
        if (clean === '' || seen.has(clean)) return
        seen.add(clean)
        missingPaths.push(clean)
      }
      for (const reason of v.reasons) {
        const m = /^(?:产物不存在|产物为空|无法读取):\s*(.+)$/.exec(reason.trim())
        if (m != null && m[1].trim() !== '') {
          addPath(join(project, m[1].trim().replace(/\\/g, '/')))
        }
      }
      if (missingPaths.length === 0 && targetAbs !== '') {
        addPath(targetAbs)
      }
      return [
        `本轮回复已结束，但目标产物尚未落盘或校验未通过（${v.reasons.join('；')}）。`,
        `请立即调用 write 工具将完整正文写入：${missingPaths.join('、')}（若刚才已在回复中写出正文可直接将其落盘，无需重新思考分析；严禁只在回复中输出正文）。`,
        `确认写入成功后，再调用 structured_output_writer({ "taskId": "${u.id}", "summary": "一句话" }) 结束任务。`,
      ].join('\n')
    },
  }
}

/** 统一写手任务结算器：单波模式与滑动窗口模式共用同一套归属栅栏、版本归档、图片入库、会话快照与初审触发。 */
async function settleWriterJob(ctx: {
  job: DispatchedJob
  project: string
  board: Board
  runId: string
  deps: DriverDeps
  scenario: ReturnType<NonNullable<DriverDeps['resolveScenario']>>
  unitTimeoutMs: number
  anchorAgent: unknown
  sub: SubagentsServiceLike | undefined
  notesOf: ReturnType<typeof notesCacheOf>
  prevBackup: Map<string, string | null>
  prevMediaBackup: Map<string, Map<string, Buffer>>
  settledJobs: Set<string>
  isRunAborted: () => boolean
}): Promise<UnitResult> {
  const { job, project, board, runId, deps, scenario, unitTimeoutMs, anchorAgent, sub, notesOf, prevBackup, prevMediaBackup, settledJobs } = ctx
  let stopReason = 'timeout'
  let lastWords = ''
  let waitError = ''
  // 剩余额度按**派工（spawn）时刻**算，不是"轮到 await 的这一刻"（2026-11-12 修 Bug B）。
  const wait = await awaitDispatched(job.act.result, job.t0, unitTimeoutMs)
  if (wait.ok) {
    stopReason = wait.r.stopReason
    try {
      const rRec = wait.r as unknown as { output?: Array<{ type?: string; text?: string }>; text?: unknown; error?: unknown }
      if (typeof rRec.error === 'string' && rRec.error.trim() !== '') {
        waitError = desensitizePaths(rRec.error, project).replace(/\s+/g, ' ').trim().slice(0, 300)
      }
      const blocks = rRec.output ?? []
      const fromBlocks = blocks.filter((b) => b.type === 'text' && typeof b.text === 'string').map((b) => String(b.text)).join(' ')
      const rawText = fromBlocks !== '' ? fromBlocks : (typeof rRec.text === 'string' ? rRec.text : '')
      lastWords = rawText.slice(-300)
    } catch { /* 忽略 */ }
  } else {
    stopReason = wait.reason
  }
  deps.log('job await', { id: job.u.id, remainingMs: wait.remainingMs, elapsedMs: Date.now() - job.t0, timedOut: !wait.ok })
  // F-01：必须先读取单节中止与哨兵熔断标记再清除，否则无法区分哨兵熔断与用户手动中止
  // 哨兵熔断（abortedBySentinel）须先于 disposeChildFailClosed/unregisterLiveChild 读取，且严格优先于 isUnitAbortRequested
  const isSentinelAborted = activeChildMeta.get(job.childId)?.abortedBySentinel === true
  const sentinelReasons = isSentinelAborted ? sentinelReasonsOf(project, job.u.id, job.childId) : []
  const isUserAborted = !isSentinelAborted && (
    ctx.isRunAborted()
    || isAbortRequested(project)
    || isUnitAbortRequested(project, job.u.id)
  )
  const anyAborted = isSentinelAborted || isUserAborted
  // F-13：超时或中止立刻调 ac.abort() 并补调 sub.interrupt 通知底层中止
  if (!wait.ok || anyAborted) {
    try { job.ac.abort() } catch { /* 忽略 */ }
    if (!cancelDirectAgent(job.childId, 'user')) {
      interruptChildSafe(sub, anchorAgent, job.childId, (err) => {
        deps.log('interrupt on settle failed', { id: job.u.id, childId: job.childId, error: err instanceof Error ? err.message : String(err) })
      })
    }
  }
  let memJobEvents: readonly unknown[] | null = null
  if (job.childId !== '') {
    try { memJobEvents = getLiveSessionEvents(job.childId, deps) } catch { memJobEvents = null }
  }
  await disposeChildFailClosed({
    act: job.act,
    childId: job.childId,
    timeoutMs: deps.disposeTimeoutMs ?? 5000,
    onTimeout: () => {
      deps.log('act.dispose timeout', { id: job.u.id, childId: job.childId, phase: 'write' })
    },
  })
  untrackUnit(project, job.u.id)
  unregisterController(project, job.u.id)
  clearUnitAbort(project, job.u.id)
  settledJobs.add(job.u.id)
  // 写手槽位已释放：若有满槽排队的单节任务，立即续跑
  drainPendingUnits(project)

  const elapsedMs = Date.now() - job.t0
  // 锁前快速只读预判：若节点已被新波次接管，直接跳过锁前磁盘写入辅助（图片入库/公式重算），最终仍以锁内归属校验为准
  let ownedPreLock = true
  try {
    const preBoard = load(project).board
    const preNode = preBoard.nodes.find((n) => n.id === job.u.id)
    ownedPreLock = isOwnedByCurrentRun(preNode, runId, job.u.id)
  } catch { ownedPreLock = true }
  // 本轮到底有没有真的动过产物（mtime >= 派工时刻）。必须在自动入库改写正文之前读取，避免改写刷高旧产物 mtime。
  let wroteThisRound = false
  try { wroteThisRound = statSync(join(project, String(job.u.output ?? '').replace(/\\/g, '/'))).mtimeMs >= job.t0 } catch { wroteThisRound = false }
  let materializedImages: MaterializeSettledImagesResult | null = null
  if (ownedPreLock && !anyAborted && (wait.ok || wroteThisRound)) {
    try {
      materializedImages = materializeSettledUnitImages({ project, unit: job.u, board, scenario })
      if (materializedImages.copied > 0 || materializedImages.rewritten > 0) {
        deps.log('settled images materialized', {
          id: job.u.id,
          copied: materializedImages.copied,
          rewritten: materializedImages.rewritten,
        })
      }
      if (materializedImages.missing.length > 0) {
        deps.log('settled images missing', {
          id: job.u.id,
          missingImages: materializedImages.missing,
        })
      }
    } catch (err) {
      deps.log('materialize settled images failed', {
        id: job.u.id,
        error: err instanceof Error ? err.message : String(err),
      })
    }
  }
  let v: { ok: boolean; reasons: string[]; bytes: number } = isSentinelAborted
    ? { ok: false, reasons: sentinelReasons, bytes: 0 }
    : (isUserAborted || !ownedPreLock
      ? { ok: false, reasons: [isUserAborted ? '已中止' : '归属已变更'], bytes: 0 }
      : judge(project, job.u, { board, scenario }))
  if (!anyAborted && !wait.ok && v.ok) {
    if (!wroteThisRound) {
      v = { ok: false, reasons: ['超时且本轮没有写产物（旧产物不算）：' + stopReason], bytes: v.bytes }
      deps.log('stale artifact on timeout', { id: job.u.id, stopReason })
    }
  }
  const noRun = !anyAborted && !wait.ok && !wroteThisRound && stopReason.startsWith(TIMEOUT_PREFIX)
  if (ownedPreLock && !anyAborted && v.ok) {
    const nextBytes = recalcArtifactFormulasIfNeeded(project, job.u.output, deps, job.u.id)
    if (nextBytes != null) v = { ...v, bytes: nextBytes }
  }
  let staleSettle = false
  await withLock(project, () => {
    const cur = load(project).board
    const node = cur.nodes.find((n) => n.id === job.u.id)
    if (node == null || !isOwnedByCurrentRun(node, runId, job.u.id)) {
      staleSettle = true
      deps.log('stale writer settle skipped', {
        id: job.u.id,
        runId,
        currentStatus: node?.status ?? '',
        currentOwner: node?.owner ?? '',
        currentLeaseRunId: node?.lease?.runId ?? '',
      })
      return 0
    }
    if (anyAborted) {
      restorePrev(project, job.u.id, prevBackup.get(job.u.id) ?? null)
      restorePrevMedia(project, prevMediaBackup.get(job.u.id))
    }
    const attempts = node.attempts ?? 1
    if (v.ok) {
      const prevConfirmed = node.confirmed
      const prevConfirmedVersion = node.confirmedVersion
      const prevReconfirm = node.reconfirm
      Object.assign(node, toBoardPatch('to-confirm'))
      node.owner = null
      node.lease = null
      node.lastReject = null
      pushEvidence(node, {
        check: 'file', path: node.output, ok: true, at: new Date().toISOString(),
        note: 'solution.run ' + runId + ' · ' + v.bytes + 'B',
      })
      const upstream = upstreamRefsOf(cur, node.deps ?? [])
      const prevMedia = prevMediaBackup.get(job.u.id)
      const arch = archiveVersion(project, node, 'ok', attempts, {
        upstream,
        ...(prevMedia != null && prevMedia.size > 0 ? { prevMediaBuffers: prevMedia } : {}),
      })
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
    } else if (isUserAborted) {
      Object.assign(node, toBoardPatch('to-write'))
      node.owner = null
      node.lease = null
      node.attempts = Math.max(0, attempts - 1)
      node.review = null
      job.u.review = null
    } else if (isSentinelAborted) {
      Object.assign(node, toBoardPatch('to-write', true))
      node.owner = null
      node.lease = null
      const prevPath = prevBackup.get(job.u.id) ?? null
      const prevBytes = prevPath != null && existsSync(prevPath) ? statSync(prevPath).size : undefined
      node.lastReject = {
        at: new Date().toISOString(),
        by: 'solution:sentinel',
        level: 'accept',
        reasons: sentinelReasons,
        prevOutput: prevPath ?? undefined,
        prevBytes,
      }
      node.review = null
      job.u.review = null
    } else {
      const effective = noRun ? Math.max(0, attempts - 1) : attempts
      if (noRun) node.attempts = effective
      Object.assign(node, toBoardPatch('to-write', true))
      node.owner = null
      node.lease = null
      const prevPath = prevBackup.get(job.u.id) ?? null
      const prevBytes = prevPath != null && existsSync(prevPath) ? statSync(prevPath).size : undefined
      node.lastReject = {
        at: new Date().toISOString(), by: 'solution:driver', level: 'accept',
        reasons: [
          ...(waitError !== '' ? [waitError] : []),
          ...v.reasons,
          'stopReason=' + stopReason,
          lastWords === '' ? '' : '子代理最后说：' + lastWords,
        ].filter((x) => x !== ''),
        prevOutput: prevPath ?? undefined,
        prevBytes,
      }
      node.review = null
      job.u.review = null
    }
    save(project, cur, { actor: 'solution:driver' })
    return node.attempts ?? attempts
  })
  if (staleSettle) {
    return {
      id: job.u.id,
      ok: false,
      status: 'stale',
      reasons: ['租约归属已变更，跳过过期写手结算'],
      bytes: 0,
      elapsedMs,
    }
  }
  const reportedReasons = isUserAborted
    ? ['已中止']
    : (!v.ok && !isSentinelAborted && waitError !== '' ? [waitError, ...v.reasons] : v.reasons)
  const unitRes: UnitResult = {
    id: job.u.id,
    ok: v.ok,
    status: v.ok ? 'done' : (isUserAborted ? 'planned' : 'blocked'),
    reasons: reportedReasons,
    bytes: v.bytes,
    elapsedMs,
  }
  appendEvent(project, {
    kind: 'settle',
    id: job.u.id,
    ok: v.ok,
    bytes: v.bytes,
    reasons: reportedReasons,
    runId,
    ...(isSentinelAborted ? { sentinelAborted: true } : {}),
    ...(materializedImages != null && materializedImages.missing.length > 0
      ? { missingImages: materializedImages.missing }
      : {}),
  })
  if (!isPauseRequested(project)) drainPendingUnits(project)
  if (job.childId !== '') {
    try {
      persistSessionHistorySnapshot(projectImHistoryDir(project), {
        threadId: 'unit:' + job.u.id,
        sessionId: job.childId,
        projectDir: project,
        memoryEvents: memJobEvents,
        replace: job.freshSession,
        ...(deps.dshHome != null ? { dshHome: deps.dshHome } : {}),
      })
      try {
        persistImSessionSeed(projectImSeedsDir(project), {
          threadId: 'unit:' + job.u.id,
          sessionId: job.childId,
          memoryEvents: memJobEvents,
          log: deps.log,
          ...(deps.dshHome != null ? { dshHome: deps.dshHome } : {}),
        })
      } catch { /* 种子落盘失败不影响结算主流程 */ }
      deps.cloudDaemon?.notifyLocalProjectWrite?.(project)
    } catch { /* 快照落盘失败不影响结算主流程 */ }
  }
  if (v.ok && !anyAborted) {
    clearUnitTransientAlert(project, job.u.id, job.childId)
    const auditChecks: AuditCheck[] = []
    await startReview(project, board, job.u, deps, anchorAgent, sub, {
      points: [],
      selfCheck: (job.u.acceptance ?? []).map(String),
      checks: auditChecks,
      skipped: true,
      notes: notesOf(job.u.id).map((n) => n.text),
    })
  }
  deps.log('settle', { id: job.u.id, ok: v.ok, bytes: v.bytes, aborted: isUserAborted, sentinelAborted: isSentinelAborted, stopReason })
  return unitRes
}

/**
 * 事件驱动滑动窗口补位调度器（用于 `autoContinue === true && !isTargeted`）：
 * 任一在飞写手或含 AI 槽位模板节点结算完毕，立即由 `Promise.race` 唤醒重算就绪集并补位，
 * 彻底消除整波末尾 `Promise.all` 硬栅栏导致的尾延迟并发空转。
 */
async function runSlidingWindowWave(opts: {
  project: string
  count: number
  deps: DriverDeps
  runId: string
  resetAbort: boolean
  maxWaves: number
  scopeSet?: ReadonlySet<string>
  unblockSet?: ReadonlySet<string>
}): Promise<{
  ok: boolean
  dispatched: string[]
  skipped: string[]
  results: UnitResult[]
  waves: number
  error?: string
  paused: boolean
}> {
  const { project, count, deps, runId, resetAbort, maxWaves, scopeSet, unblockSet } = opts
  if (resetAbort) clearAbort(project)
  const loaded = load(project)
  if (loaded.errors.length > 0) {
    return {
      ok: false,
      dispatched: [],
      skipped: [],
      results: [],
      waves: 1,
      error: '节点表校验未通过：' + loaded.errors.slice(0, 3).join('；'),
      paused: false,
    }
  }

  const scenario = deps.resolveScenario?.(loaded.board) ?? null
  const cardDir = scenario != null ? cardDirAbs(scenario) : deps.cardDir
  const figureCardDir = scenario != null ? figureCardDirAbs(scenario) : ''
  const promptTemplateMeta: { repaired?: boolean; source?: string } = {}
  const promptTemplate = readPromptTemplate(scenario, deps.sharedRoot ?? '', promptTemplateMeta)
  if (promptTemplateMeta.repaired === true) {
    deps.log('prompt template missing placeholders, fell back to builtin 6-section shell', {
      runId,
      scenario: scenario?.name ?? '',
      source: promptTemplateMeta.source ?? '',
    })
  }
  const lib = openLibraryWithFallback(scenario, deps.scenarioRoots, deps.dataRoot)
  const unitTimeoutMs = unitTimeoutMsOf(deps.maxUnitMs, scenario)
  const startTimeoutMs = startTimeoutMsOf(deps, unitTimeoutMs)

  // 项目级前置租约回收（只收租约已失效的 generating）
  await withLock(project, () => {
    const cur = load(project).board
    const nowIso = new Date().toISOString()
    const reclaimed: string[] = []
    const kept: string[] = []
    for (const node of cur.nodes) {
      if (node.status !== 'doing') continue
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

  await withLock(project, () => {
    const cur = load(project).board
    const n = applyCardModes(cur, cardDir, figureCardDir)
    if (n > 0) {
      save(project, cur, { actor: 'solution:driver' })
      appendEvent(project, { kind: 'skip_non_writer', count: n, runId, note: 'question / fixed（无 cmd）形态转人审；脚本段不算' })
    }
  })

  const pk = projectKey(project)
  const hasScope = scopeSet != null && scopeSet.size > 0
  /** 本轮显式允许干净解封的 blocked 节点集合（每节最多解封一次，重试再失败绝不二次自动解封） */
  const pendingUnblock = new Set<string>(unblockSet ?? [])
  const dispatched: string[] = []
  const results: UnitResult[] = []
  const settledJobs = new Set<string>()
  const reservedIds = new Set<string>()
  const prevBackup = new Map<string, string | null>()
  const prevMediaBackup = new Map<string, Map<string, Buffer>>()
  const inFlight = new Map<string, Promise<{ id: string; result: UnitResult | null }>>()
  /** 本轮内被用户单节中止的节点集合：不再在本次连跑中立刻重新补派，待用户调整后下次开工再跑 */
  const abortedUnitIds = new Set<string>()
  const recordSettledSliding = (finished: { id: string; result: UnitResult | null }): void => {
    inFlight.delete(finished.id)
    if (finished.result != null) {
      results.push(finished.result)
      if (!finished.result.ok && finished.result.reasons.includes('已中止')) {
        abortedUnitIds.add(finished.id)
      }
    }
  }

  const unreserveOne = (id: string): void => {
    if (!reservedIds.delete(id)) return
    releaseReserved(project, [id])
  }

  let waves = 0
  let abortedByUser = false
  let paused = false
  let error: string | undefined
  let fatalError = false
  let hostLimitHit = false
  let hostLimitError: string | undefined
  let anchorAgent: unknown = null
  let cachedSub: SubagentsServiceLike | undefined = undefined

  const launchSlidingWriterUnit = async (
    u: Unit,
    boardSnap: Board,
    direct: boolean,
    sub: SubagentsServiceLike | undefined,
    notesOf: ReturnType<typeof notesCacheOf>,
    sharedPrefixBundle: ReturnType<typeof buildSharedPrefixForProject> | null,
  ): Promise<UnitResult | null> => {
    if (abortedByUser || isAbortRequested(project)) {
      unreserveOne(u.id)
      return null
    }
    if (!await claimUnit(project, u, runId, deps, unitTimeoutMs)) {
      unreserveOne(u.id)
      deps.log('claim refused (valid lease)', { id: u.id, runId })
      return null
    }
    dispatched.push(u.id)
    appendEvent(project, { kind: 'claim', id: u.id, runId })

    if (!outputInsideProject(project, u.output)) {
      unreserveOne(u.id)
      const why = '产物路径不在项目内：' + String(u.output ?? '')
      await blockBeforeDispatch(project, u.id, runId, why, deps.log, 'skip_bad_output')
      const idx = dispatched.lastIndexOf(u.id)
      if (idx >= 0) dispatched.splice(idx, 1)
      deps.log('output outside project, blocked before dispatch', { id: u.id, output: u.output })
      return { id: u.id, ok: false, status: 'blocked', reasons: [why], bytes: 0, elapsedMs: 0 }
    }

    try { mkdirSync(dirname(join(project, (u.output ?? '').replace(/\\/g, '/'))), { recursive: true }) } catch { /* 忽略 */ }
    try {
      await withLock(project, () => {
        const cur = load(project).board
        const node = cur.nodes.find((n) => n.id === u.id)
        if (node == null) return
        const first = ensureFirstVersion(project, node)
        if (first != null && first.ok) save(project, cur, { actor: 'solution:driver' })
      })
    } catch { /* 补建 v1 失败不阻断派工 */ }
    prevBackup.set(u.id, stashPrev(project, u))
    prevMediaBackup.set(u.id, stashPrevMedia(project, u))
    try {
      const preMats = existingMaterials(resolveMaterials(project, u, { board: boardSnap, scenario })).map((m) => m.abs)
      const preUps = upstreamPathsOf(project, u, boardSnap.nodes).map((x) => x.abs)
      for (const p of [...preMats, ...preUps]) {
        if (isParseableXlsxPath(p)) ensureXlsxSidecar(project, p, { log: deps.log })
      }
    } catch { /* 侧车预热失败绝不阻断派工 */ }
    prepareExternalDepsForDispatch(project, u, runId, deps)

    const startT0 = Date.now()
    const ac = new AbortController()
    const humanReject = u.lastReject != null && u.lastReject.by === 'human' && !isRegenReasons(u.lastReject.reasons)
    const resumeChildId = humanReject ? String(u.childId ?? '').trim() : ''
    let startedPendingSid = ''
    let stage = 'packet'

    const cleanupStartupScopes = (): void => {
      for (const sid of new Set([startedPendingSid, resumeChildId].filter((s) => s !== ''))) {
        clearReadScope(sid)
        unregisterPluginSession(sid)
        clearSharedPrefixForChild(sid)
        cancelDirectAgent(sid, 'user')
      }
    }

    const rollbackUnitStartupError = async (rawErr: unknown): Promise<UnitResult | null> => {
      const msg = rawErr instanceof Error ? rawErr.message : String(rawErr)
      try { ac.abort() } catch { /* 忽略 */ }
      cleanupStartupScopes()
      unreserveOne(u.id)
      untrackUnit(project, u.id)
      unregisterController(project, u.id)
      clearUnitAbort(project, u.id)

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
            if (node == null || !isOwnedByCurrentRun(node, runId, u.id)) return
            node.status = u.status === 'ready' ? 'ready' : 'planned'
            if (u.phase == null) delete node.phase
            else node.phase = u.phase
            node.owner = null
            node.lease = null
            node.attempts = Math.max(0, (node.attempts ?? 1) - 1)
            save(project, cur, { actor: 'solution:driver' })
          })
        } catch { /* 忽略 */ }
        hostLimitHit = true
        hostLimitError = '宿主子代理名额已满（host=' + now.host + ' · 在跑写手 ' + now.writing
          + ' + 审稿 ' + now.reviewing + '）：' + u.id + ' 没派出去，不算这节失败。'
          + '把「设置 → 插件 → Subagent → 子智能体并行数量上限」调大（插件 slots.host 同步改），或等这一批结束'
        return null
      }

      const wasAborted = abortedByUser || isAbortRequested(project) || isUnitAbortRequested(project, u.id)
      const isStartTimeout = msg.startsWith(TIMEOUT_PREFIX)
      const reason = wasAborted
        ? '已中止'
        : (isStartTimeout
          ? '派工启动超时（' + u.id + ' · ' + stage + '）：' + msg
          : '派工失败（' + u.id + ' · ' + stage + '）：' + msg)
      let staleSettle = false
      try {
        await withLock(project, () => {
          const cur = load(project).board
          const node = cur.nodes.find((n) => n.id === u.id)
          if (node == null || !isOwnedByCurrentRun(node, runId, u.id)) {
            staleSettle = true
            return
          }
          const attempts = node.attempts ?? 1
          if (wasAborted) {
            restorePrev(project, u.id, prevBackup.get(u.id) ?? null)
            restorePrevMedia(project, prevMediaBackup.get(u.id))
            Object.assign(node, toBoardPatch('to-write'))
            node.owner = null
            node.lease = null
            node.attempts = Math.max(0, attempts - 1)
            node.review = null
          } else {
            restorePrev(project, u.id, prevBackup.get(u.id) ?? null)
            restorePrevMedia(project, prevMediaBackup.get(u.id))
            Object.assign(node, toBoardPatch('to-write', true))
            node.owner = null
            node.lease = null
            if (isStartTimeout) node.attempts = Math.max(0, attempts - 1)
            const prevPath = prevBackup.get(u.id) ?? null
            const prevBytes = prevPath != null && existsSync(prevPath) ? statSync(prevPath).size : undefined
            node.lastReject = {
              at: new Date().toISOString(),
              by: 'solution:driver',
              level: 'accept',
              reasons: [reason],
              prevOutput: prevPath ?? undefined,
              prevBytes,
            }
            node.review = null
          }
          save(project, cur, { actor: 'solution:driver' })
        })
      } catch { /* 回滚异常不影响同窗健康任务 */ }
      if (staleSettle) {
        return { id: u.id, ok: false, status: 'stale', reasons: ['租约归属已变更'], bytes: 0, elapsedMs: Date.now() - startT0 }
      }
      appendEvent(project, { kind: 'settle', id: u.id, ok: false, bytes: 0, reasons: [reason], runId })
      deps.log('writer startup failed (isolated)', { id: u.id, stage, reason })
      return {
        id: u.id,
        ok: false,
        status: wasAborted ? 'planned' : 'blocked',
        reasons: [reason],
        bytes: 0,
        elapsedMs: Date.now() - startT0,
      }
    }

    let text = ''
    let att: Awaited<ReturnType<typeof attachFor>>
    const useSharedPrefix = sharedPrefixBundle != null && unitUsesSharedPrefix(u, sharedPrefixBundle)
    const sharedPrefixNodeIds = useSharedPrefix ? sharedPrefixBundle.includedNodeIds : undefined
    try {
      const out = packetText(project, boardSnap, u, scenario, promptTemplate, notesOf(u.id), lib, deps.dataRoot, sharedPrefixNodeIds)
      if (!out.ok) {
        unreserveOne(u.id)
        await blockBeforeDispatch(project, u.id, runId, out.reason, deps.log)
        const idx = dispatched.lastIndexOf(u.id)
        if (idx >= 0) dispatched.splice(idx, 1)
        deps.log('prompt missing, blocked before dispatch', { id: u.id, reason: out.reason })
        return { id: u.id, ok: false, status: 'blocked', reasons: [out.reason], bytes: 0, elapsedMs: 0 }
      }
      text = out.text
      stage = 'attach'
      att = await withStartTimeout(attachFor(project, u, deps, { board: boardSnap, scenario }), startTimeoutMs)
    } catch (e) {
      return rollbackUnitStartupError(e)
    }

    const prompt = promptOf(text, att)
    let resolvedWriterOptions: Awaited<ReturnType<typeof resolveAgentOptionsOf>>
    try {
      stage = 'resolveModel'
      resolvedWriterOptions = await withStartTimeout(resolveAgentOptionsOf(deps, u, 'writer'), startTimeoutMs)
    } catch (e) {
      return rollbackUnitStartupError(e)
    }

    const childFields = {
      parent: anchorAgent,
      agentPreset: deps.agentPreset,
      agentOptions: resolvedWriterOptions,
      cwd: project,
      prompt,
      outputSchema: OUT_SCHEMA,
    }
    stage = 'startActivation'
    const mats = existingMaterials(resolveMaterials(project, u, { board: boardSnap, scenario })).map((m) => m.abs)
    const writeScope = buildReadScope({ project, unit: u, nodes: boardSnap.nodes, materials: mats, redo: humanReject, dataRoot: deps.dataRoot })
    const sharedBinding = useSharedPrefix && sharedPrefixBundle != null
      ? {
          prefixHash: sharedPrefixBundle.prefixHash,
          text: sharedPrefixBundle.text,
          includedNodeIds: sharedPrefixBundle.includedNodeIds,
        }
      : null

    let act: Activation | null = null
    let lastErr: unknown = null
    if (direct) {
      const deliveryHooks = buildWriterDeliveryHooks({
        project,
        u,
        board: boardSnap,
        scenario,
        prevBackupPath: prevBackup.get(u.id) ?? null,
        startT0,
        unitTimeoutMs,
        getChildId: () => startedPendingSid,
        isRunAborted: () => abortedByUser,
      })
      try {
        act = await withStartTimeout(
          startDirectAgentActivation({
            deps,
            role: 'writer',
            sessionIdPrefix: 'wb-w-' + u.id + '-',
            resumeSessionId: resumeChildId !== '' ? resumeChildId : undefined,
            cwd: project,
            agentPreset: deps.agentPreset,
            agentOptions: childFields.agentOptions,
            prompt,
            outputSchema: OUT_SCHEMA,
            signal: ac.signal,
            ...deliveryHooks,
            onBeforeStart: (sid) => {
              startedPendingSid = sid
              setReadScope(sid, writeScope)
              if (sharedBinding != null) setSharedPrefixForChild(sid, sharedBinding)
            },
            onSessionFallback: (oldSid) => {
              clearReadScope(oldSid)
              clearSharedPrefixForChild(oldSid)
              unregisterPluginSession(oldSid)
            },
          }),
          startTimeoutMs,
          (lateAct) => {
            const lateCid = String((lateAct as unknown as { childId?: unknown }).childId ?? '')
            void disposeChildFailClosed({ act: lateAct, childId: lateCid, timeoutMs: deps.disposeTimeoutMs ?? 5000 })
          },
        )
      } catch (e) {
        lastErr = e
      }
    } else {
      if (resumeChildId !== '') {
        registerPluginSession(resumeChildId, 'writer')
        setReadScope(resumeChildId, writeScope)
        if (sharedBinding != null) setSharedPrefixForChild(resumeChildId, sharedBinding)
      }
      const activate = async (childId: string): Promise<Activation> => withStartTimeout(
        sub!.startActivation({
          provider: 'spawn',
          label: 'wb-' + u.id,
          delivery: 'caller',
          signal: ac.signal,
          ...(childId === '' ? {} : { childId }),
          ...childFields,
          request: childFields,
        } as unknown),
        startTimeoutMs,
        (lateAct) => {
          const lateCid = String((lateAct as unknown as { childId?: unknown }).childId ?? '')
          interruptChildSafe(sub, anchorAgent, lateCid)
          void disposeChildFailClosed({ act: lateAct, childId: lateCid, timeoutMs: deps.disposeTimeoutMs ?? 5000 })
        },
      )
      for (const cid of (resumeChildId === '' ? [''] : [resumeChildId, ''])) {
        try {
          act = await activate(cid)
          break
        } catch (e) {
          lastErr = e
          if (cid !== '') {
            clearReadScope(cid)
            unregisterPluginSession(cid)
            clearSharedPrefixForChild(cid)
            deps.log('child resume failed, spawning new', { id: u.id, childId: cid, error: e instanceof Error ? e.message : String(e) })
          }
        }
      }
    }

    if (act == null) {
      return rollbackUnitStartupError(lastErr ?? new Error('启动子代理失败'))
    }

    const cid = String((act as unknown as { childId?: unknown }).childId ?? '')
    const freshSession = resumeChildId === '' || cid !== resumeChildId
    if (resumeChildId !== '' && cid !== resumeChildId) {
      clearReadScope(resumeChildId)
      unregisterPluginSession(resumeChildId)
      clearSharedPrefixForChild(resumeChildId)
    }
    if (cid !== '') {
      registerPluginSession(cid, 'writer')
      setReadScope(cid, writeScope)
      if (sharedBinding != null) setSharedPrefixForChild(cid, sharedBinding)
      registerLiveChild(cid, {
        project,
        unitId: u.id,
        threadId: 'unit:' + u.id,
        role: 'write',
        expectedProvider: childFields.agentOptions.provider,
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
        appendSession(project, u.id, cid, 'write')
        await withLock(project, () => {
          const cur = load(project).board
          const node = cur.nodes.find((n) => n.id === u.id)
          if (node == null || !isOwnedByCurrentRun(node, runId, u.id)) return
          if (freshSession) {
            deleteImHistorySnapshot(projectImHistoryDir(project), 'unit:' + u.id)
            deleteImSessionSeed(projectImSeedsDir(project), 'unit:' + u.id)
          }
          node.childId = cid
          save(project, cur, { actor: 'solution:driver' })
        })
      } else {
        unreserveOne(u.id)
      }
    } catch {
      unreserveOne(u.id)
    }

    return settleWriterJob({
      job: { u, act, ac, t0: Date.now(), childId: cid, freshSession },
      project,
      board: boardSnap,
      runId,
      deps,
      scenario,
      unitTimeoutMs,
      anchorAgent,
      sub,
      notesOf,
      prevBackup,
      prevMediaBackup,
      settledJobs,
      isRunAborted: () => abortedByUser,
    })
  }

  try {
    for (;;) {
      if (isAbortRequested(project)) {
        abortedByUser = true
        abortControllers(project)
        for (const item of inflight(project)) {
          if (!inFlight.has(item.id)) continue
          if (!cancelDirectAgent(item.childId, 'user')) {
            interruptChildSafe(cachedSub, anchorAgent, item.childId)
          }
        }
        break
      }
      if (isPauseRequested(project)) {
        paused = true
        break
      }

      if (waves >= maxWaves) {
        if (inFlight.size === 0) {
          error = '达到单次开工的波次上限（' + maxWaves + '），先停在这里'
          break
        }
        recordSettledSliding(await Promise.race(inFlight.values()))
        continue
      }

      if (hostLimitHit) {
        if (inFlight.size === 0) {
          if (dispatched.length === 0 && hostLimitError != null) error = hostLimitError
          break
        }
        recordSettledSliding(await Promise.race(inFlight.values()))
        continue
      }

      let board = load(project).board
      applyCardModes(board, cardDir, figureCardDir)
      if (pendingUnblock.size > 0) {
        const unblocked = await unblockReadyUnitsForRun(project, pendingUnblock, runId, cardDir, figureCardDir)
        if (unblocked.length > 0) {
          for (const id of unblocked) pendingUnblock.delete(id)
          board = load(project).board
          applyCardModes(board, cardDir, figureCardDir)
        }
      }
      const slots = slotsOf(project, deps)
      const nowIso = new Date().toISOString()
      const pools0 = allDispatchIds(board, { ...deps, slots }, nowIso)

      // 1) 瞬时执行当前就绪且在范围的「纯本地 0-Token 脚本/模板节点」（不占写手槽）
      const liveNow0 = new Set(inflight(project).map((x) => x.id))
      const resSet0 = reserving.get(pk)
      const fastScripted: Unit[] = []
      for (const id of pools0.script) {
        if (hasScope && !scopeSet.has(id)) continue
        if (abortedUnitIds.has(id) || inFlight.has(id) || liveNow0.has(id) || resSet0?.has(id) === true) continue
        const node = board.nodes.find((n) => n.id === id)
        if (node == null) continue
        if (!scriptedUnitUsesAiSlots({ project, unit: node, scenario, cardDir, snippetDir: deps.snippetDir })) {
          fastScripted.push(node)
        }
      }

      let dispatchedThisTick = 0
      let localRanCount = 0
      for (const u of fastScripted) {
        if (isAbortRequested(project)) {
          abortedByUser = true
          break
        }
        if (isPauseRequested(project)) {
          paused = true
          break
        }
        const r = await executeFastScriptedUnit({
          project,
          boardSnap: board,
          u,
          runId,
          deps,
          scenario,
          cardDir,
          unitTimeoutMs,
          onDispatched: (id) => dispatched.push(id),
        })
        if (r != null) {
          results.push(r)
          dispatchedThisTick += 1
          localRanCount += 1
        }
      }
      if (abortedByUser || paused) {
        if (dispatchedThisTick > 0) waves += 1
        continue
      }

      // 纯本地脚本有产出时重读板子，立刻解锁下游 AI 槽位模板、串联阻塞与写手
      if (localRanCount > 0) {
        board = load(project).board
        applyCardModes(board, cardDir, figureCardDir)
        if (pendingUnblock.size > 0) {
          const unblocked2 = await unblockReadyUnitsForRun(project, pendingUnblock, runId, cardDir, figureCardDir)
          if (unblocked2.length > 0) {
            for (const id of unblocked2) pendingUnblock.delete(id)
            board = load(project).board
            applyCardModes(board, cardDir, figureCardDir)
          }
        }
      }

      // 2) 重算当前就绪的「含 AI 槽位模板 + 普通 AI 写手」，按实时剩余写手槽一次性拉满派发
      const pools = allDispatchIds(board, { ...deps, slots }, new Date().toISOString())
      const liveNow = new Set(inflight(project).map((x) => x.id))
      const existingResSet = reserving.get(pk)
      const readyAsync: Array<{ u: Unit; kind: 'aislot' | 'writer' }> = []
      for (const id of pools.script) {
        if (hasScope && !scopeSet.has(id)) continue
        if (abortedUnitIds.has(id) || inFlight.has(id) || liveNow.has(id) || existingResSet?.has(id) === true) continue
        const node = board.nodes.find((n) => n.id === id)
        if (node == null) continue
        if (scriptedUnitUsesAiSlots({ project, unit: node, scenario, cardDir, snippetDir: deps.snippetDir })) {
          readyAsync.push({ u: node, kind: 'aislot' })
        }
      }
      for (const id of pools.generate) {
        if (hasScope && !scopeSet.has(id)) continue
        if (abortedUnitIds.has(id) || inFlight.has(id) || liveNow.has(id) || existingResSet?.has(id) === true) continue
        const node = board.nodes.find((n) => n.id === id)
        if (node != null) readyAsync.push({ u: node, kind: 'writer' })
      }

      const direct = shouldUseDirectAgent(deps)
      const concNow = concurrencyOf(project, deps)
      const capNow = Math.min(writeCapacityFor(slots, concNow, direct), Math.max(0, Math.trunc(count) - inFlight.size))

      if (readyAsync.length > 0 && capNow > 0) {
        const agents = deps.resolve('agents') as { create(o: unknown): Promise<{ agent: unknown; dispose(): Promise<void> }> } | undefined
        const sub = direct
          ? undefined
          : (deps.resolve('subagents') as SubagentsServiceLike | undefined)
        cachedSub = sub
        if (direct) {
          if (agents == null || typeof agents.create !== 'function') {
            error = '缺少 agents 服务（宿主未提供）'
            fatalError = true
            break
          }
        } else if (agents == null || sub == null) {
          error = '缺少 agents / subagents 服务（宿主未提供）'
          fatalError = true
          break
        }

        if (!direct && anchorAgent == null) {
          const ensured = await ensureAnchor(project, board, deps, runId)
          if (!ensured.ok) {
            error = ensured.error
            fatalError = true
            break
          }
          anchorAgent = ensured.anchorAgent
        }

        // 同步占位：把本轮要拉起的所有项写入 reserving，防超发与并发双派
        const liveCheck = new Set(inflight(project).map((x) => x.id))
        const concCheck = concurrencyOf(project, deps)
        const capCheck = Math.min(writeCapacityFor(slots, concCheck, direct), Math.max(0, Math.trunc(count) - inFlight.size))
        let resSet = reserving.get(pk)
        if (resSet == null) {
          resSet = new Set<string>()
          reserving.set(pk, resSet)
        }
        const picked: Array<{ u: Unit; kind: 'aislot' | 'writer' }> = []
        for (const item of readyAsync) {
          if (inFlight.has(item.u.id) || liveCheck.has(item.u.id) || resSet.has(item.u.id)) continue
          if (picked.length < capCheck) {
            resSet.add(item.u.id)
            reservedIds.add(item.u.id)
            picked.push(item)
          }
        }
        if (resSet.size === 0) reserving.delete(pk)

        if (picked.length > 0) {
          deps.log('wave start', {
            runId,
            project,
            picked: picked.map((p) => p.u.id),
            slots,
            host: concCheck.host,
            writing: concCheck.writing,
            reviewing: concCheck.reviewing,
            width: capCheck,
            direct,
            sliding: true,
          })
          const hasWriters = picked.some((p) => p.kind === 'writer')
          const notesOf = hasWriters ? notesCacheOf(project) : notesCacheOf(project)
          const sharedPrefixBundle = hasWriters && supportsSharedPrefix(deps)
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

          for (const item of picked) {
            const uid = item.u.id
            const taskPromise: Promise<{ id: string; result: UnitResult | null }> = (item.kind === 'aislot'
              ? executeAiSlotScriptedUnit({
                project,
                boardSnap: board,
                u: item.u,
                runId,
                deps,
                scenario,
                cardDir,
                unitTimeoutMs,
                ac: new AbortController(),
                unreserveOne,
                isRunAborted: () => abortedByUser,
                onDispatched: (id) => dispatched.push(id),
              })
              : launchSlidingWriterUnit(item.u, board, direct, sub, notesOf, sharedPrefixBundle)
            )
              .then((res) => ({ id: uid, result: res }))
              .catch((err) => {
                unreserveOne(uid)
                deps.log('sliding unit unexpected error', { id: uid, error: err instanceof Error ? err.message : String(err) })
                return {
                  id: uid,
                  result: {
                    id: uid,
                    ok: false,
                    status: 'blocked',
                    reasons: ['执行异常：' + (err instanceof Error ? err.message : String(err))],
                    bytes: 0,
                    elapsedMs: 0,
                  },
                }
              })
            inFlight.set(uid, taskPromise)
            dispatchedThisTick += 1
          }
        }
      }

      if (dispatchedThisTick > 0) waves += 1

      if (inFlight.size === 0) {
        if (localRanCount > 0) {
          // 刚跑完一批本地 0-Token 脚本，可能解锁了链式本地脚本，再检查一轮
          continue
        }
        if (waves === 0) {
          waves = 1
          if (readyAsync.length > 0 && capNow === 0) {
            error = buildCapacityFullHint(slots, concNow, direct)
          } else {
            const noOut = activeUnits(board).filter((n) => isGenerateType(resolveNodeType(n)) && (n.output ?? '') === '').length
            error = buildEmptyDispatchHint({ board, want: [], hasScope, noOut })
          }
        }
        break
      }

      // 事件驱动核心：任一在飞任务最早完成，立即从 inFlight 移除并回到循环顶部补位
      recordSettledSliding(await Promise.race(inFlight.values()))
    }

    // 跳出主循环后等待所有仍在飞的任务干净结算落盘
    if (inFlight.size > 0) {
      if (abortedByUser || isAbortRequested(project)) {
        abortControllers(project)
        for (const item of inflight(project)) {
          if (!inFlight.has(item.id)) continue
          if (!cancelDirectAgent(item.childId, 'user')) {
            interruptChildSafe(cachedSub, anchorAgent, item.childId)
          }
        }
      }
      const rest = await Promise.allSettled(inFlight.values())
      inFlight.clear()
      for (const s of rest) {
        if (s.status === 'fulfilled' && s.value.result != null) {
          results.push(s.value.result)
        }
      }
    }

    if (abortedByUser || isAbortRequested(project)) {
      error = '已中止'
      appendEvent(project, { kind: 'abort', runId, units: dispatched })
    } else if (isPauseRequested(project)) {
      paused = true
    } else if (error === undefined && hostLimitHit && dispatched.length === 0 && hostLimitError != null) {
      error = hostLimitError
    }

    return {
      ok: !fatalError && (error === undefined || dispatched.length > 0),
      dispatched,
      skipped: [],
      results,
      waves,
      ...(error !== undefined ? { error } : {}),
      paused,
    }
  } finally {
    if (reservedIds.size > 0) {
      releaseReserved(project, reservedIds)
      reservedIds.clear()
    }
  }
}

/**
 * 跑一轮：最多 count 个单元，返回每个单元的结果。`onlyIds` 非空时只派这些单元（单节重生成）。
 *
 * `opts.autoContinue`（开工默认开）：采用事件驱动滑动窗口补位调度，任一任务结算即刻补位，
 * 直到没有可派单元 / 人点了暂停或中止 / 达到 `maxWaves`。单节重生成（带 onlyIds）与显式单波走精确单波语义。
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
  const cleanScopeIds = (opts.scopeIds ?? []).map((x) => String(x).trim()).filter((x) => x !== '')
  const cleanUnblockIds = [...new Set((opts.unblockIds ?? []).map((x) => String(x).trim()).filter((x) => x !== ''))]
  const unblockSet: ReadonlySet<string> | undefined = cleanUnblockIds.length > 0 ? new Set(cleanUnblockIds) : undefined
  const scopeSet: ReadonlySet<string> | undefined = cleanScopeIds.length > 0
    ? new Set([...cleanScopeIds, ...cleanUnblockIds])
    : undefined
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
    if (auto) {
      const sw = await runSlidingWindowWave({
        project,
        count,
        deps,
        runId,
        resetAbort: prevActive === 0,
        maxWaves,
        scopeSet,
        unblockSet,
      })
      waves = sw.waves
      dispatched.push(...sw.dispatched)
      skipped.push(...sw.skipped)
      results.push(...sw.results)
      error = sw.error
      paused = sw.paused
    } else {
      for (;;) {
        // 仅首个活动波次的第一波清中止标记；后续波与并发单节波**不清**
        const r = await wave(project, count, deps, runId, onlyIds, prevActive === 0 && waves === 0, scopeSet, unblockSet)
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
        break
      }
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

async function wave(
  project: string,
  count: number,
  deps: DriverDeps,
  runId: string,
  onlyIds?: string[],
  resetAbort = true,
  scopeSet?: ReadonlySet<string>,
  unblockSet?: ReadonlySet<string>,
): Promise<WaveResult> {
  if (resetAbort) clearAbort(project)
  const loaded = load(project)
  if (loaded.errors.length > 0) {
    return { ok: false, runId, dispatched: [], skipped: [], results: [], error: '节点表校验未通过：' + loaded.errors.slice(0, 3).join('；') }
  }
  // 场景：绑定过就按场景渲染派工包、按场景卡目录读形态与字数；未绑定退回内置文案。
  const scenario = deps.resolveScenario?.(loaded.board) ?? null
  const cardDir = scenario != null ? cardDirAbs(scenario) : deps.cardDir
  const figureCardDir = scenario != null ? figureCardDirAbs(scenario) : ''
  const promptTemplateMeta: { repaired?: boolean; source?: string } = {}
  const promptTemplate = readPromptTemplate(scenario, deps.sharedRoot ?? '', promptTemplateMeta)
  if (promptTemplateMeta.repaired === true) {
    deps.log('prompt template missing placeholders, fell back to builtin 6-section shell', {
      runId,
      scenario: scenario?.name ?? '',
      source: promptTemplateMeta.source ?? '',
    })
  }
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

  // R9/F-15：单节"重新生成"入口（/unit/run 带 onlyIds）或显式传入 unblockSet —— 解封 blocked 前先验类型/产物/依赖，
  // 只有真正可派的任务节点才清回 to-write；否则计划器永远不派它，也不误解封人工/未满足依赖节点。
  const toUnblock = want.length > 0 ? want : (unblockSet != null && unblockSet.size > 0 ? [...unblockSet] : [])
  if (toUnblock.length > 0) {
    await unblockReadyUnitsForRun(project, toUnblock, runId, cardDir, figureCardDir)
    before = load(project).board
    applyCardModes(before, cardDir, figureCardDir)
  }

  /**
   * 两池（契约 §6）：
   *  - 纯本地 0-Token 脚本/模板：瞬时串行跑、**不占写手槽**，产物立即解锁下游；
   *  - 含 `{{ai:...}}` 槽位的固定模板 + 普通 AI 写手：共同进入写手并发窗口并行执行。
   */
  const hasScope = scopeSet != null && scopeSet.size > 0
  const scriptedReady = planForBoard(before, deps, new Date().toISOString()).script
    .map((id) => before.nodes.find((n) => n.id === id))
    .filter((n): n is Unit => n != null)
  const scriptedWanted = want.length > 0
    ? scriptedReady.filter((n) => want.includes(n.id))
    : (hasScope ? scriptedReady.filter((n) => scopeSet.has(n.id)) : scriptedReady)
  const fastScriptedWanted = scriptedWanted.filter((u) => !scriptedUnitUsesAiSlots({
    project,
    unit: u,
    scenario,
    cardDir,
    snippetDir: deps.snippetDir,
  }))

  const dispatched: string[] = []
  const results: UnitResult[] = []
  const jobs: DispatchedJob[] = []
  const aiSlotRuns: Array<{ u: Unit; ac: AbortController; promise: Promise<UnitResult | null> }> = []
  /**
   * T-17：记下哪些 job 已经走完"dispose + untrack"的正常收尾。
   * 必须声明在 try 之前 —— 派工中断的 catch 要用它判断"还有哪些子代理没停"。
   */
  const settledJobs = new Set<string>()
  /** 人点了中止：本轮不再派新单元，已派的不计 attempts（§5.4） */
  let abortedByUser = false
  /** F-16：宿主名额满中途停派的提示（不杀已派健康任务；若 0 个已派则带回 error） */
  let hostLimitError: string | undefined

  for (const u of fastScriptedWanted) {
    if (isAbortRequested(project)) {
      abortedByUser = true
      deps.log('abort requested, stop scripted group', { runId, done: results.length, remaining: fastScriptedWanted.length - results.length })
      break
    }
    const scriptedRes = await executeFastScriptedUnit({
      project,
      boardSnap: before,
      u,
      runId,
      deps,
      scenario,
      cardDir,
      unitTimeoutMs,
      onDispatched: (id) => dispatched.push(id),
    })
    if (scriptedRes != null) results.push(scriptedRes)
  }

  if (abortedByUser) {
    appendEvent(project, { kind: 'abort', runId, units: dispatched })
    return {
      ok: true, runId, dispatched, results,
      skipped: fastScriptedWanted.filter((n) => !dispatched.includes(n.id)).map((n) => n.id),
      error: '已中止',
    }
  }

  // 纯本地脚本跑完再读盘：下游单元可能刚因脚本产物就绪。
  // 重新 load 会丢掉上一步"从卡头补的 mode"，所以这里再补一次（只改内存，用来算派工池）。
  const board = load(project).board
  applyCardModes(board, cardDir, figureCardDir)
  const slots = slotsOf(project, deps)
  const conc = concurrencyOf(project, deps)
  const nowIso = new Date().toISOString()
  // F-15 / Prompt 320：want 非空或 scopeSet 非空时先不设写池上限全量排程，再按目标集合过滤后由 picked 按写池余量截断，
  // 避免写池配额被范围外的未勾选节点提前占满导致选中节点漏派
  const allPools = allDispatchIds(board, { ...deps, slots }, nowIso)
  const genIds = want.length > 0
    ? allPools.generate
    : (hasScope
      ? planForBoard(board, { ...deps, slots: { ...slots, write: Number.MAX_SAFE_INTEGER } }, nowIso).generate
      : planForBoard(board, { ...deps, slots }, nowIso).generate)
  const allReadyWriters = genIds.map((id) => board.nodes.find((n) => n.id === id)).filter((n): n is Unit => n != null)
  const readyWriters = want.length > 0
    ? allReadyWriters.filter((n) => want.includes(n.id))
    : (hasScope ? allReadyWriters.filter((n) => scopeSet.has(n.id)) : allReadyWriters)
  const allReadyAiSlots = allPools.script
    .map((id) => board.nodes.find((n) => n.id === id))
    .filter((n): n is Unit => n != null && scriptedUnitUsesAiSlots({
      project,
      unit: n,
      scenario,
      cardDir,
      snippetDir: deps.snippetDir,
    }))
  const readyAiSlots = want.length > 0
    ? allReadyAiSlots.filter((n) => want.includes(n.id))
    : (hasScope ? allReadyAiSlots.filter((n) => scopeSet.has(n.id)) : allReadyAiSlots)
  const readyAsync: Array<{ u: Unit; kind: 'aislot' | 'writer' }> = [
    ...readyAiSlots.map((u) => ({ u, kind: 'aislot' as const })),
    ...readyWriters.map((u) => ({ u, kind: 'writer' as const })),
  ]
  // 只数「生成类 + 缺产物路径」的活跃单元：未定义/人工/脚本段不该被算成"缺产物路径"
  const noOut = activeUnits(board).filter((n) => isGenerateType(resolveNodeType(n)) && (n.output ?? '') === '').length
  if (readyAsync.length === 0) {
    if (results.length > 0) return { ok: true, runId, dispatched, skipped: [], results }
    const emptyErr = buildEmptyDispatchHint({ board, want, hasScope, noOut })
    return {
      ok: want.length === 0,
      runId,
      dispatched,
      skipped: [],
      results,
      error: emptyErr,
    }
  }

  // 直连模式仅受写手池 slots.write 控制，摆脱宿主 slots.host 限制（仅在存在就绪生成/AI槽位单元时探测宿主服务）
  const direct = shouldUseDirectAgent(deps)
  const width = Math.min(writeCapacityFor(slots, conc, direct), Math.max(0, Math.trunc(count)))
  // F-16：有就绪单元但本波 width===0（名额已满）→ 立刻明确回报名额已满
  if (width === 0) {
    if (want.length > 0 && count > 0 && !isAbortRequested(project) && !isPauseRequested(project)) {
      const liveIds = new Set(inflight(project).map((x) => x.id))
      const resSet = reserving.get(projectKey(project))
      const overflow = readyAsync.map((x) => x.u.id).filter((id) => !liveIds.has(id) && !(resSet?.has(id) === true))
      if (overflow.length > 0) enqueuePendingUnits(project, overflow, deps)
      return { ok: true, runId, dispatched, skipped: [], results }
    }
    return {
      ok: true, runId, dispatched, skipped: [], results,
      error: buildCapacityFullHint(slots, conc, direct),
    }
  }

  const agents = deps.resolve('agents') as { create(o: unknown): Promise<{ agent: unknown; dispose(): Promise<void> }> } | undefined
  const sub = direct
    ? undefined
    : (deps.resolve('subagents') as SubagentsServiceLike | undefined)
  if (direct) {
    if (agents == null || typeof agents.create !== 'function') {
      return { ok: false, runId, dispatched, skipped: [], results, error: '缺少 agents 服务（宿主未提供）' }
    }
  } else if (agents == null || sub == null) {
    return { ok: false, runId, dispatched, skipped: [], results, error: '缺少 agents / subagents 服务（宿主未提供）' }
  }

  // 同步占位：在进入任何异步步骤（ensureAnchor / claimUnit / attachFor / startActivation）前，
  // 再次同步核对可用槽位并把允许派发的 unitId 写入 reserving，严格防快速连点超发与同节双派。
  const pk = projectKey(project)
  const liveNow = new Set(inflight(project).map((x) => x.id))
  const concNow = concurrencyOf(project, deps)
  const capNow = Math.min(writeCapacityFor(slots, concNow, direct), Math.max(0, Math.trunc(count)))
  let resSet = reserving.get(pk)
  if (resSet == null) {
    resSet = new Set<string>()
    reserving.set(pk, resSet)
  }
  const picked: Array<{ u: Unit; kind: 'aislot' | 'writer' }> = []
  const reservedIds = new Set<string>()
  const overflowIds: string[] = []
  for (const item of readyAsync) {
    if (liveNow.has(item.u.id) || resSet.has(item.u.id)) continue
    if (picked.length < capNow) {
      resSet.add(item.u.id)
      reservedIds.add(item.u.id)
      picked.push(item)
    } else if (want.length > 0 && count > 0) {
      overflowIds.push(item.u.id)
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
  deps.log('wave start', { runId, project, picked: picked.map((p) => p.u.id), noOut, slots, host: concNow.host, writing: concNow.writing, reviewing: concNow.reviewing, width: capNow, direct })

  // 直连模式跳过父调度锚点；仅旧 subagents 回退分支创建常驻锚点
  let anchorAgent: unknown = null
  if (!direct) {
    const ensured = await ensureAnchor(project, loaded.board, deps, runId)
    if (!ensured.ok) {
      releaseReserved(project, reservedIds)
      reservedIds.clear()
      return { ok: false, runId, dispatched, skipped: [], results, error: ensured.error }
    }
    anchorAgent = ensured.anchorAgent
  }

  /**
   * 派工前把旧产物挪到 `.plan-board/prev/`，本轮就"从零写"。
   * 不挪的话：打回重跑时子代理没写成功，判据仍能读到上一轮的文件 → 假通过（实机踩到）。
   * 中止时再挪回来，保证"中止 = 回到中止前"。
   */
  const prevBackup = new Map<string, string | null>()
  const prevMediaBackup = new Map<string, Map<string, Buffer>>()
  const startTimeoutMs = startTimeoutMsOf(deps, unitTimeoutMs)

  // T-25：整波共用一份事件快照（派工包里的"节点交代"从这里取，不再每节全量读盘）
  const notesOf = notesCacheOf(project)
  // Prompt 190：宿主支持 system-prompt/assemble 前置注入时，全自动识别被 >=3 个活跃任务节点共同依赖的公共底座
  const sharedPrefixBundle = picked.some((p) => p.kind === 'writer') && supportsSharedPrefix(deps)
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
    // 1) 含 AI 槽位固定模板并发启动（不阻塞后续写手派发）
    for (const item of picked) {
      if (item.kind !== 'aislot') continue
      if (isAbortRequested(project)) {
        abortedByUser = true
        break
      }
      const ac = new AbortController()
      const promise = executeAiSlotScriptedUnit({
        project,
        boardSnap: board,
        u: item.u,
        runId,
        deps,
        scenario,
        cardDir,
        unitTimeoutMs,
        ac,
        unreserveOne,
        isRunAborted: () => abortedByUser,
        onDispatched: (id) => dispatched.push(id),
      })
      aiSlotRuns.push({ u: item.u, ac, promise })
    }

    // 2) 普通 AI 写手派发（保留显式单波中途抛错中断同波的回归契约，同时补齐启动阶段 30s 超时保护）
    for (const item of picked) {
      if (item.kind !== 'writer') continue
      const u = item.u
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
      // 已有产物但尚无版本链的老节点，派工前先锁定 v1（含旧图快照），避免重生成覆盖后丢失初版
      try {
        await withLock(project, () => {
          const cur = load(project).board
          const node = cur.nodes.find((n) => n.id === u.id)
          if (node == null) return
          const first = ensureFirstVersion(project, node)
          if (first != null && first.ok) save(project, cur, { actor: 'solution:driver' })
        })
      } catch { /* 补建 v1 失败不阻断派工 */ }
      // 旧产物复制进 prev/：本轮没写成功就不会被当成"写完"（否则打回重跑会假通过）；原件保留
      prevBackup.set(u.id, stashPrev(project, u))
      prevMediaBackup.set(u.id, stashPrevMedia(project, u))
      // Prompt 143：派工与写后审计基准时间之前幂等预热本节素材/上游中的 .xlsx 预解析侧车（失败静默跳过，绝不阻断派工）
      try {
        const preMats = existingMaterials(resolveMaterials(project, u, { board, scenario })).map((m) => m.abs)
        const preUps = upstreamPathsOf(project, u, board.nodes).map((x) => x.abs)
        for (const p of [...preMats, ...preUps]) {
          if (isParseableXlsxPath(p)) {
            ensureXlsxSidecar(project, p, { log: deps.log })
          }
        }
      } catch { /* 侧车预热失败绝不阻断派工 */ }
      prepareExternalDepsForDispatch(project, u, runId, deps)
      let stage = 'packet'
      let text = ''
      let att: Awaited<ReturnType<typeof attachFor>>
      const useSharedPrefix = sharedPrefixBundle != null && unitUsesSharedPrefix(u, sharedPrefixBundle)
      const sharedPrefixNodeIds = useSharedPrefix ? sharedPrefixBundle.includedNodeIds : undefined
      try {
        const out = packetText(project, board, u, scenario, promptTemplate, notesOf(u.id), lib, deps.dataRoot, sharedPrefixNodeIds)
        if (!out.ok) {
          unreserveOne(u.id)
          await blockBeforeDispatch(project, u.id, runId, out.reason, deps.log)
          dispatched.pop()
          results.push({ id: u.id, ok: false, status: 'blocked', reasons: [out.reason], bytes: 0, elapsedMs: 0 })
          deps.log('prompt missing, blocked before dispatch', { id: u.id, reason: out.reason })
          continue
        }
        text = out.text
        stage = 'attach'
        att = await withStartTimeout(attachFor(project, u, deps, { board, scenario }), startTimeoutMs)
      } catch (e) {
        unreserveOne(u.id)
        throw new Error('派工失败（' + u.id + ' · ' + stage + '）：' + (e instanceof Error ? e.message : String(e)))
      }
      const prompt = promptOf(text, att)
      let resolvedWriterOptions: Awaited<ReturnType<typeof resolveAgentOptionsOf>>
      try {
        stage = 'resolveModel'
        resolvedWriterOptions = await withStartTimeout(resolveAgentOptionsOf(deps, u, 'writer'), startTimeoutMs)
      } catch (e) {
        unreserveOne(u.id)
        throw new Error('派工失败（' + u.id + ' · ' + stage + '）：' + (e instanceof Error ? e.message : String(e)))
      }
      const childFields = {
        parent: anchorAgent,
        agentPreset: deps.agentPreset,
        agentOptions: resolvedWriterOptions,
        cwd: project,
        prompt,
        outputSchema: OUT_SCHEMA,
      }
      const ac = new AbortController()
      stage = 'startActivation'
      const humanReject = u.lastReject != null && u.lastReject.by === 'human' && !isRegenReasons(u.lastReject.reasons)
      const resumeChildId = humanReject ? String(u.childId ?? '').trim() : ''
      const mats = existingMaterials(resolveMaterials(project, u, { board, scenario })).map((m) => m.abs)
      const redo = humanReject
      const writeScope = buildReadScope({ project, unit: u, nodes: board.nodes, materials: mats, redo, dataRoot: deps.dataRoot })
      const sharedBinding = useSharedPrefix && sharedPrefixBundle != null
        ? {
            prefixHash: sharedPrefixBundle.prefixHash,
            text: sharedPrefixBundle.text,
            includedNodeIds: sharedPrefixBundle.includedNodeIds,
          }
        : null
      let act: Activation | null = null
      let lastErr: unknown = null
      let startedPendingSid = ''
      const startT0 = Date.now()
      if (direct) {
        const deliveryHooks = buildWriterDeliveryHooks({
          project,
          u,
          board,
          scenario,
          prevBackupPath: prevBackup.get(u.id) ?? null,
          startT0,
          unitTimeoutMs,
          getChildId: () => startedPendingSid,
          isRunAborted: () => abortedByUser,
        })
        try {
          act = await withStartTimeout(
            startDirectAgentActivation({
              deps,
              role: 'writer',
              sessionIdPrefix: 'wb-w-' + u.id + '-',
              resumeSessionId: resumeChildId !== '' ? resumeChildId : undefined,
              cwd: project,
              agentPreset: deps.agentPreset,
              agentOptions: childFields.agentOptions,
              prompt,
              outputSchema: OUT_SCHEMA,
              signal: ac.signal,
              ...deliveryHooks,
              onBeforeStart: (sid) => {
                startedPendingSid = sid
                setReadScope(sid, writeScope)
                if (sharedBinding != null) setSharedPrefixForChild(sid, sharedBinding)
              },
              onSessionFallback: (oldSid) => {
                clearReadScope(oldSid)
                clearSharedPrefixForChild(oldSid)
                unregisterPluginSession(oldSid)
              },
            }),
            startTimeoutMs,
            (lateAct) => {
              const lateCid = String((lateAct as unknown as { childId?: unknown }).childId ?? '')
              void disposeChildFailClosed({ act: lateAct, childId: lateCid, timeoutMs: deps.disposeTimeoutMs ?? 5000 })
            },
          )
        } catch (e) {
          lastErr = e
        }
      } else {
        if (resumeChildId !== '') {
          registerPluginSession(resumeChildId, 'writer')
          setReadScope(resumeChildId, writeScope)
          if (sharedBinding != null) setSharedPrefixForChild(resumeChildId, sharedBinding)
        }
        const activate = async (childId: string): Promise<Activation> => withStartTimeout(
          sub!.startActivation({
            provider: 'spawn',
            label: 'wb-' + u.id,
            delivery: 'caller',
            signal: ac.signal,
            ...(childId === '' ? {} : { childId }),
            ...childFields,
            request: childFields,
          } as unknown),
          startTimeoutMs,
          (lateAct) => {
            const lateCid = String((lateAct as unknown as { childId?: unknown }).childId ?? '')
            interruptChildSafe(sub, anchorAgent, lateCid)
            void disposeChildFailClosed({ act: lateAct, childId: lateCid, timeoutMs: deps.disposeTimeoutMs ?? 5000 })
          },
        )
        for (const cid of (resumeChildId === '' ? [''] : [resumeChildId, ''])) {
          try {
            act = await activate(cid)
            break
          } catch (e) {
            lastErr = e
            if (cid !== '') {
              clearReadScope(cid)
              unregisterPluginSession(cid)
              clearSharedPrefixForChild(cid)
              deps.log('child resume failed, spawning new', { id: u.id, childId: cid, error: e instanceof Error ? e.message : String(e) })
            }
          }
        }
      }
      if (act == null) {
        try { ac.abort() } catch { /* 忽略 */ }
        for (const sid of new Set([startedPendingSid, resumeChildId].filter((s) => s !== ''))) {
          clearReadScope(sid)
          unregisterPluginSession(sid)
          clearSharedPrefixForChild(sid)
          cancelDirectAgent(sid, 'user')
        }
        unreserveOne(u.id)
        const msg = lastErr instanceof Error ? lastErr.message : String(lastErr)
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
              if (node == null || !isOwnedByCurrentRun(node, runId, u.id)) return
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
      const freshSession = resumeChildId === '' || cid !== resumeChildId
      if (resumeChildId !== '' && cid !== resumeChildId) {
        clearReadScope(resumeChildId)
        unregisterPluginSession(resumeChildId)
        clearSharedPrefixForChild(resumeChildId)
      }
      if (cid !== '') {
        registerPluginSession(cid, 'writer')
        setReadScope(cid, writeScope)
        if (sharedBinding != null) setSharedPrefixForChild(cid, sharedBinding)
        registerLiveChild(cid, {
          project,
          unitId: u.id,
          threadId: 'unit:' + u.id,
          role: 'write',
          expectedProvider: childFields.agentOptions.provider,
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
          appendSession(project, u.id, cid, 'write')
          await withLock(project, () => {
            const cur = load(project).board
            const node = cur.nodes.find((n) => n.id === u.id)
            if (node == null || !isOwnedByCurrentRun(node, runId, u.id)) return
            if (freshSession) {
              deleteImHistorySnapshot(projectImHistoryDir(project), 'unit:' + u.id)
              deleteImSessionSeed(projectImSeedsDir(project), 'unit:' + u.id)
            }
            node.childId = cid
            save(project, cur, { actor: 'solution:driver' })
          })
        } else {
          unreserveOne(u.id)
        }
      } catch {
        unreserveOne(u.id)
      }
      jobs.push({ u, act, ac, t0: Date.now(), childId: cid, freshSession })
    }
    // 派工循环结束（如中途 abort/host_limit 提前 break）：把未进入 trackUnit 的剩余占位全部释放
    if (reservedIds.size > 0) {
      releaseReserved(project, reservedIds)
      reservedIds.clear()
    }

    const [aiSettled, writerSettled] = await Promise.all([
      Promise.all(aiSlotRuns.map((x) => x.promise)),
      Promise.all(jobs.map((job) => settleWriterJob({
        job,
        project,
        board,
        runId,
        deps,
        scenario,
        unitTimeoutMs,
        anchorAgent,
        sub,
        notesOf,
        prevBackup,
        prevMediaBackup,
        settledJobs,
        isRunAborted: () => abortedByUser,
      }))),
    ])
    for (const r of aiSettled) {
      if (r != null) results.push(r)
    }
    results.push(...writerSettled)
    if (abortedByUser) appendEvent(project, { kind: 'abort', runId, units: dispatched })
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    for (const item of aiSlotRuns) {
      try { item.ac.abort() } catch { /* 忽略 */ }
    }
    if (aiSlotRuns.length > 0) {
      await Promise.allSettled(aiSlotRuns.map((x) => x.promise))
    }
    // T-17（2026-11-17）：**先停子代理，再回滚状态**。
    for (const job of jobs) {
      if (settledJobs.has(job.u.id)) continue
      try { job.ac.abort() } catch { /* 忽略 */ }
      if (!cancelDirectAgent(job.childId, 'user')) {
        interruptChildSafe(sub, anchorAgent, job.childId, (err) => {
          deps.log('interrupt on wave error failed', { id: job.u.id, error: err instanceof Error ? err.message : String(err) })
        })
      }
      await disposeChildFailClosed({
        act: job.act,
        childId: job.childId,
        timeoutMs: deps.disposeTimeoutMs ?? 5000,
        onTimeout: () => {
          deps.log('act.dispose timeout', { id: job.u.id, childId: job.childId, phase: 'wave-error' })
        },
      })
      untrackUnit(project, job.u.id)
      unregisterController(project, job.u.id)
      clearUnitAbort(project, job.u.id)
      settledJobs.add(job.u.id)
    }
    try {
      await withLock(project, () => {
        const cur = load(project).board
        let changed = false
        for (const id of dispatched) {
          const node = cur.nodes.find((n) => n.id === id)
          if (node == null || !isOwnedByCurrentRun(node, runId, id)) continue
          node.status = 'planned'
          node.phase = 'rework'
          node.owner = null
          node.lease = null
          node.lastReject = { at: new Date().toISOString(), by: 'solution:driver', level: 'accept', reasons: [msg] }
          changed = true
        }
        if (changed) save(project, cur, { actor: 'solution:driver' })
      })
    } catch { /* 释放失败不掩盖原始错误 */ }
    appendEvent(project, { kind: 'dispatch_failed', runId, error: msg, ids: dispatched })
    return { ok: false, runId, dispatched, skipped: [], results, error: '派工中断：' + msg }
  } finally {
    if (reservedIds.size > 0) {
      releaseReserved(project, reservedIds)
      reservedIds.clear()
    }
  }

  return {
    ok: true,
    runId,
    dispatched,
    skipped: picked.filter((p) => !dispatched.includes(p.u.id)).map((p) => p.u.id),
    results,
    ...(hostLimitError !== undefined && dispatched.length === 0 ? { error: hostLimitError } : {}),
  }
}

export interface ScopedSubagentOptions {
  label: string
  prompt: string
  readOnly: boolean
  role?: 'reviewer' | 'text_only'
  allowReadPaths?: string[]
  writeUnit?: Unit
  outputSchema?: Record<string, unknown>
  timeoutMs?: number
  signal?: AbortSignal
  liveTrack?: {
    unitId: string
    threadId: string
    initialPhaseText?: string
    bindUnitChildId?: boolean
    runId?: string
  }
}

export interface ScopedSubagentResult {
  ok: boolean
  structured?: unknown
  text?: string
  childId?: string
  error?: string
  abortedBySentinel?: boolean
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
      const sRec = structured as Record<string, unknown>
      for (const key of ['text', 'content', 'markdown', 'body', 'output', 'result'] as const) {
        const fromStructured = extractTextBlocks(sRec[key])
        if (fromStructured !== undefined) return fromStructured
      }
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
  const isSignalAborted = (): boolean => opts.signal?.aborted === true
  if (isSignalAborted()) {
    return { ok: false, error: '已中止' }
  }
  const direct = shouldUseDirectAgent(deps)
  const sub = direct
    ? undefined
    : (deps.resolve('subagents') as { startActivation?(spec: unknown): Promise<Activation>; interrupt?(id: string, authority: unknown): void } | undefined)
  if (!direct && (sub == null || typeof sub.startActivation !== 'function')) {
    return { ok: false, error: '缺少 subagents 服务（宿主未提供）' }
  }
  let anchorAgent: unknown = null
  if (!direct) {
    const runId = 'aux-' + randomUUID().slice(0, 8)
    const ensured = await ensureAnchor(project, board, deps, runId)
    if (!ensured.ok) {
      return { ok: false, error: '建立锚点会话失败：' + ensured.error }
    }
    anchorAgent = ensured.anchorAgent
  }
  if (isSignalAborted()) {
    return { ok: false, error: '已中止' }
  }

  const readFiles = (opts.allowReadPaths ?? []).map((p) => String(p ?? '').trim()).filter((p) => p !== '')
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
    : buildReadScope({ project, unit: opts.writeUnit, nodes: board.nodes, materials: readFiles, redo: true, includeUpstreams: true, readOnly: false, dataRoot: deps.dataRoot })

  const scopedRole = opts.role ?? (opts.readOnly || opts.writeUnit == null ? 'reviewer' : 'writer')
  const preset = scopedRole === 'reviewer' && deps.reviewerPreset != null && deps.reviewerPreset !== ''
    ? deps.reviewerPreset
    : deps.agentPreset
  const timeoutMs = Math.min(Math.max(30000, opts.timeoutMs ?? deps.maxUnitMs), Math.max(deps.maxUnitMs, 240000))
  const startTimeoutMs = startTimeoutMsOf(deps, timeoutMs)

  let resolvedAgentOptions: Awaited<ReturnType<typeof resolveAgentOptionsOf>>
  try {
    resolvedAgentOptions = await withStartTimeout(
      resolveAgentOptionsOf(deps, scopedRole === 'writer' ? (opts.writeUnit ?? null) : null, scopedRole),
      startTimeoutMs,
    )
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
  if (isSignalAborted()) {
    return { ok: false, error: '已中止' }
  }

  const fields: Record<string, unknown> = {
    parent: anchorAgent,
    agentPreset: preset,
    agentOptions: resolvedAgentOptions,
    cwd: project,
    prompt: [{ type: 'text', text: opts.prompt }],
  }
  if (opts.outputSchema != null) fields.outputSchema = opts.outputSchema

  const ac = new AbortController()
  let act: Activation | null = null
  let childId = ''
  let pendingStartSid = ''
  let externalAborted = false
  let sentinelAborted = false
  let interruptSent = false
  const sendCancelOnce = (cid: string): void => {
    if (interruptSent || cid === '') return
    interruptSent = true
    if (!cancelDirectAgent(cid, 'user')) {
      interruptChildSafe(sub, anchorAgent, cid, (err) => {
        deps.log('interrupt on scoped subagent failed', { label: opts.label, childId: cid, error: err instanceof Error ? err.message : String(err) })
      })
    }
  }
  const onExternalAbort = (): void => {
    externalAborted = true
    try { ac.abort() } catch { /* 忽略 */ }
    sendCancelOnce(childId || pendingStartSid)
  }
  if (opts.signal != null) {
    if (isSignalAborted()) return { ok: false, error: '已中止' }
    opts.signal.addEventListener('abort', onExternalAbort, { once: true })
  }

  let memScopedEvents: readonly unknown[] | null = null
  let disposed = false
  const disposeOnce = async (): Promise<void> => {
    if (disposed) return
    disposed = true
    if (opts.liveTrack != null && childId !== '') {
      try { memScopedEvents = getLiveSessionEvents(childId, deps) } catch { memScopedEvents = null }
    }
    if (act == null && pendingStartSid !== '') {
      clearReadScope(pendingStartSid)
      unregisterPluginSession(pendingStartSid)
    }
    await disposeChildFailClosed({
      act,
      childId,
      timeoutMs: deps.disposeTimeoutMs ?? 5000,
      onTimeout: () => { deps.log('act.dispose timeout', { label: opts.label, childId, phase: 'scoped' }) },
    })
  }

  try {
    act = direct
      ? await withStartTimeout(
        startDirectAgentActivation({
          deps,
          role: scopedRole,
          sessionIdPrefix: 'wb-a-',
          cwd: project,
          agentPreset: preset,
          agentOptions: resolvedAgentOptions,
          prompt: [{ type: 'text', text: opts.prompt }],
          outputSchema: opts.outputSchema,
          signal: ac.signal,
          onBeforeStart: (sid) => { pendingStartSid = sid; setReadScope(sid, scope) },
          onSessionFallback: (oldSid) => { clearReadScope(oldSid); unregisterPluginSession(oldSid) },
        }),
        startTimeoutMs,
        (lateAct) => {
          const lateCid = String((lateAct as unknown as { childId?: unknown }).childId ?? '')
          void disposeChildFailClosed({ act: lateAct, childId: lateCid, timeoutMs: deps.disposeTimeoutMs ?? 5000 })
        },
      )
      : await withStartTimeout(
        sub!.startActivation!({ provider: 'spawn', label: opts.label, delivery: 'caller', signal: ac.signal, ...fields, request: fields } as unknown),
        startTimeoutMs,
        (lateAct) => {
          const lateCid = String((lateAct as unknown as { childId?: unknown }).childId ?? '')
          interruptChildSafe(sub, anchorAgent, lateCid)
          void disposeChildFailClosed({ act: lateAct, childId: lateCid, timeoutMs: deps.disposeTimeoutMs ?? 5000 })
        },
      )
    childId = String((act as unknown as { childId?: unknown }).childId ?? '')
    if (childId !== '') {
      registerPluginSession(childId, scopedRole)
      setReadScope(childId, scope)
      if (opts.writeUnit != null) {
        appendSession(project, opts.writeUnit.id, childId, opts.liveTrack != null ? 'write' : (opts.readOnly ? 'review' : 'write'))
      }
      if (opts.liveTrack != null) {
        const lt = opts.liveTrack
        registerLiveChild(childId, {
          project,
          unitId: lt.unitId,
          threadId: lt.threadId,
          role: 'write',
          expectedProvider: resolvedAgentOptions.provider,
          expectedModel: resolvedAgentOptions.model,
          expectedReasoningEffort: resolvedAgentOptions.reasoningEffort,
          deps,
          ac,
        })
        if (typeof lt.initialPhaseText === 'string' && lt.initialPhaseText.trim() !== '') {
          updateLiveChildPhase(project, childId, lt.threadId, lt.unitId, lt.initialPhaseText)
        }
        trackUnit(project, { id: lt.unitId, childId })
        if (lt.bindUnitChildId === true) {
          try {
            await withLock(project, () => {
              const cur = load(project).board
              const node = cur.nodes.find((n) => n.id === lt.unitId)
              if (node == null) return
              if (lt.runId != null && lt.runId !== '' && !isOwnedByCurrentRun(node, lt.runId, lt.unitId)) return
              node.childId = childId
              save(project, cur, { actor: 'solution:driver' })
            })
            bumpLiveStamp(project)
            emitImEvent(project, { type: 'thread_updated', threadId: lt.threadId, unitId: lt.unitId, childId })
          } catch { /* 写回 node.childId 失败不阻断槽位执行 */ }
        }
      }
    }
    if (externalAborted || ac.signal.aborted || isSignalAborted()) {
      sendCancelOnce(childId)
      return { ok: false, error: '已中止', ...(childId !== '' ? { childId } : {}) }
    }
    const raw = opts.signal != null
      ? await new Promise<unknown>((resolveP, rejectP) => {
        if (ac.signal.aborted || isSignalAborted()) { rejectP(new Error('已中止')); return }
        const onAbortWait = (): void => { rejectP(new Error('已中止')) }
        ac.signal.addEventListener('abort', onAbortWait, { once: true })
        withTimeout(act!.result, timeoutMs).then(
          (v) => { ac.signal.removeEventListener('abort', onAbortWait); resolveP(v) },
          (e) => { ac.signal.removeEventListener('abort', onAbortWait); rejectP(e) },
        )
      })
      : await withTimeout(act.result, timeoutMs)
    if (childId !== '' && activeChildMeta.get(childId)?.abortedBySentinel === true) {
      sentinelAborted = true
    }
    const rec = raw != null && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
    let structured: unknown = rec.structured ?? undefined
    const stopReason = typeof rec.stopReason === 'string' ? rec.stopReason : ''
    const rawError = typeof rec.error === 'string' ? rec.error.trim() : ''
    if (externalAborted || isSignalAborted() || sentinelAborted) {
      return { ok: false, error: '已中止', ...(childId !== '' ? { childId } : {}), ...(sentinelAborted ? { abortedBySentinel: true } : {}) }
    }
    if ((stopReason === 'error' || stopReason === 'aborted') && structured == null) {
      const errMsg = rawError !== '' ? rawError : (stopReason === 'aborted' ? '子代理执行已中止' : '子代理执行异常')
      deps.log('scoped subagent failed', { label: opts.label, stopReason, error: errMsg })
      return { ok: false, error: errMsg, ...(childId !== '' ? { childId } : {}) }
    }
    if (structured == null && rawError !== '') {
      deps.log('scoped subagent structured validation failed', { label: opts.label, stopReason, error: rawError })
      return { ok: false, error: rawError, ...(childId !== '' ? { childId } : {}) }
    }
    let text = extractSubagentText(raw)
    if (
      text == null
      && structured == null
      && childId !== ''
      && !externalAborted
      && !isSignalAborted()
      && !sentinelAborted
      && stopReason !== 'error'
      && stopReason !== 'aborted'
    ) {
      await disposeOnce()
      const explicitDshHome = typeof deps.dshHome === 'string' ? deps.dshHome.trim() : ''
      if (explicitDshHome !== '' || deps.directAgent === true) {
        const effectiveDshHome = explicitDshHome !== ''
          ? explicitDshHome
          : ((process.env.DSH_HOME ?? '').trim() || join(homedir(), '.dsh'))
        const diskEvents = readSessionLog(effectiveDshHome, childId)
        const rescuedText = extractAssistantTextFromEvents(diskEvents)
        if (rescuedText !== '') {
          text = rescuedText
          if (opts.outputSchema != null) {
            const parsedStructured = extractStructuredJsonFromText(rescuedText)
            if (parsedStructured !== undefined) {
              structured = parsedStructured
            }
          }
          deps.log('scoped subagent text rescued from disk log', {
            label: opts.label,
            childId,
            chars: rescuedText.length,
          })
          return { ok: true, structured, text: rescuedText, childId }
        }
        const diskTurnEnd = extractTurnEndFromEvents(diskEvents)
        if (diskTurnEnd.stopReason === 'error' && diskTurnEnd.errorMessage !== '') {
          const errMsg = desensitizePaths(diskTurnEnd.errorMessage, project)
          deps.log('scoped subagent disk turn/end error surfaced', {
            label: opts.label,
            childId,
            error: errMsg,
          })
          return { ok: false, error: errMsg, childId }
        }
      }
    }
    if (text == null && structured == null) {
      deps.log('scoped subagent returned no text', { label: opts.label, keys: Object.keys(rec) })
    }
    return { ok: true, structured, text, ...(childId !== '' ? { childId } : {}) }
  } catch (e) {
    if (childId !== '' && activeChildMeta.get(childId)?.abortedBySentinel === true) sentinelAborted = true
    try { ac.abort() } catch { /* 忽略 */ }
    sendCancelOnce(childId || pendingStartSid)
    const abortedNow = externalAborted || isSignalAborted() || sentinelAborted
    return {
      ok: false,
      error: abortedNow ? '已中止' : (e instanceof Error ? e.message : String(e)),
      ...(childId !== '' ? { childId } : {}),
      ...(sentinelAborted ? { abortedBySentinel: true } : {}),
    }
  } finally {
    try { opts.signal?.removeEventListener('abort', onExternalAbort) } catch { /* 忽略 */ }
    await disposeOnce()
    if (opts.liveTrack != null && childId !== '') {
      try {
        persistSessionHistorySnapshot(projectImHistoryDir(project), {
          threadId: opts.liveTrack.threadId,
          sessionId: childId,
          projectDir: project,
          memoryEvents: memScopedEvents,
          replace: false,
          ...(deps.dshHome != null ? { dshHome: deps.dshHome } : {}),
        })
        try {
          persistImSessionSeed(projectImSeedsDir(project), {
            threadId: opts.liveTrack.threadId,
            sessionId: childId,
            memoryEvents: memScopedEvents,
            log: deps.log,
            ...(deps.dshHome != null ? { dshHome: deps.dshHome } : {}),
          })
        } catch { /* 种子落盘失败不影响主流程 */ }
        deps.cloudDaemon?.notifyLocalProjectWrite?.(project)
      } catch { /* 快照落盘失败不影响主流程 */ }
    }
  }
}
