/**
 * DAG 波次并发调度与审稿执行器（schedule 层）：自动波次推进主循环、待派队列排空、独立只读审稿生命周期与受控子代理执行。
 */
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { randomUUID, createHash } from 'node:crypto'
import { projectKey } from '../artifact.js'
import { activeUnits, applyCardModes, type Board, type Unit, type ReviewReason, type ReviewState } from '../schema.js'
import { isGenerateType, resolveNodeType } from '../nodetype.js'
import { runScriptedUnit, type ScriptedOutcome } from '../scripted.js'
import { cardDirAbs, figureCardDirAbs, outputAbs } from '../packet.js'
import { openLibraryWithFallback } from '../briefkit.js'
import { clearAbort, clearPause, clearUnitAbort, inflight, isAbortRequested, isPauseRequested, isUnitAbortRequested, trackUnit, untrackUnit } from '../control.js'
import { buildReadScope, clearReadScope, markReadScopeAborted, readScopeOf, setReadScope } from '../readscope.js'
import { registerPluginSession, unregisterPluginSession } from '../host-isolation.js'
import { buildSharedPrefixForProject, clearSharedPrefixForChild, setSharedPrefixForChild, unitUsesSharedPrefix } from '../shared-prefix.js'
import { outputInsideProject, upstreamPathsOf } from '../scope.js'
import { ensureXlsxSidecar, isParseableXlsxPath } from '../xlsxparse.js'
import { AUDIT_VERDICT_SCHEMA, buildAuditPrompt, parseAuditVerdict, type AuditCheck, type AuditRefItem, type AuditVerdict } from '../aicheck.js'
import { hostFree, hostLimitOf, reviewCapacity, waveCapacity } from '../slots.js'
import { upstreamRefsOf } from '../retain.js'
import { isRegenReasons } from '../gatelogic.js'
import { toBoardPatch } from '../statemachine.js'
import { reclaimIfExpired } from '../lease.js'
import { appendEvent, appendSession, load, save, withLock, writeRun } from '../store.js'
import { existingMaterials, resolveMaterials } from '../materials.js'
import { archiveVersion, ensureFirstVersion } from '../versions.js'
import { deleteImHistorySnapshot, persistSessionHistorySnapshot, projectImHistoryDir } from '../imhistory.js'
import { deleteImSessionSeed, persistImSessionSeed, projectImSeedsDir } from '../imseeds.js'
import { activeChildMeta, activeWaves, addReviewSession, attachFor, autoRunning, bumpLiveStamp, clearUnitAlert, clearUnitTransientAlert, concurrencyOf, type DisposeActivationStatus, disposeActivationWithStatus, type DriverDeps, ensureAnchor, getLiveSessionEvents, isAutoRunning, liveProgressByChild, notesCacheOf, OUT_SCHEMA, pendingUnitQueue, promptOf, pushEvidence, registerController, registerLiveChild, releaseReserved, removeReviewSession, reserving, resolveAgentOptionsOf, type ReviewAudit, reviewSet, unitNotes, type UnitResult, unregisterController, unregisterLiveChild, type WaveResult, writingCountOf } from './runtime-state.js'
import { type Activation, allDispatchIds, awaitDispatched, blockBeforeDispatch, canUnblockForDispatch, claimUnit, driverWithRunOptions, interruptChildSafe, judge, materializeSettledUnitImages, type MaterializeSettledImagesResult, packetText, planForBoard, readPromptTemplate, recalcArtifactFormulasIfNeeded, restorePrev, restorePrevMedia, settleScripted, slotsOf, stashPrev, stashPrevMedia, supportsSharedPrefix, TIMEOUT_PREFIX, unitTimeoutMsOf, withTimeout } from './judge-packet.js'
import { cancelDirectAgent, shouldUseDirectAgent, startDirectAgentActivation } from './direct-agent.js'

const DEFERRED_DISPOSE_CLEANUP_MAX_MS = 10 * 60 * 1000

/**
 * 写手结算/波次异常回滚归属栅栏判定：
 * 要求节点仍为 `doing` 且 `owner === runId + '/' + unitId`（若存在结构化 `lease.runId` 则一并要求等于 `runId`），
 * 防止超时回收重派后的旧写手迟到结算覆写新波次产物与租约。
 */
export function isOwnedByCurrentRun(node: Unit | null | undefined, runId: string, unitId: string): boolean {
  if (node == null || runId === '' || unitId === '') return false
  if (node.status !== 'doing') return false
  if (node.owner !== runId + '/' + unitId) return false
  if (node.lease?.runId != null && node.lease.runId !== '' && node.lease.runId !== runId) return false
  return true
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
  const runCleanup = (deferred: boolean): void => {
    if (cid !== '') {
      const curScope = readScopeOf(cid)
      const sameOrGone = !deferred || curScope == null || curScope === abortedScopeSnapshot || curScope.aborted === true
      if (sameOrGone) {
        clearReadScope(cid)
        unregisterPluginSession(cid)
        clearSharedPrefixForChild(cid)
        unregisterLiveChild(cid)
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
      pickedScript.push(id)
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
    if (readyGen.has(id)) continue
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
  // Prompt 390：审稿前幂等预热本节素材与上游中的 .xlsx 预解析侧车（异常静默兜底不阻断审稿），
  // 确保随后 buildReadScope({ readOnly: true }) 与 buildAuditPrompt 同步放行并展示侧车路径
  const sidecarByPath = new Map<string, string>()
  for (const p of [...mats, ...rawUpstreams.map((x) => x.abs)]) {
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
  const upstreamRefs: AuditRefItem[] = rawUpstreams.map((x) => {
    const node = nodeById.get(x.id)
    const title = typeof node?.title === 'string' ? node.title.trim() : ''
    const sc = sidecarByPath.get(x.abs.toLowerCase())
    return {
      path: x.abs,
      ...(title !== '' ? { title } : {}),
      ...(sc != null ? { sidecar: sc } : {}),
    }
  })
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
   * R12：开工 = **跑到没有可派单元为止**（一波接一波），不是只跑一波。
   * 并发池（slots.write）只是每波的上限，不是流程闸门；确认/打回不挡派工。
   */
  autoContinue?: boolean
  /** 安全上限：每波至少 1 个单元，正常远用不到；只为防"某个 bug 导致永远有就绪集"把进程拖死 */
  maxWaves?: number
  /**
   * Prompt 320：限定本轮多波自动续跑的允许派工节点范围（与单节定点重生成的 onlyIds 严格解耦）：
   * 保持 autoRunning 锁与 autoContinue 自动逐波续跑语义不变，且绝不自动解封 blocked 节点。
   */
  scopeIds?: string[]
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
  const cleanScopeIds = (opts.scopeIds ?? []).map((x) => String(x).trim()).filter((x) => x !== '')
  const scopeSet: ReadonlySet<string> | undefined = cleanScopeIds.length > 0 ? new Set(cleanScopeIds) : undefined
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
      const r = await wave(project, count, deps, runId, onlyIds, prevActive === 0 && waves === 0, scopeSet)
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

async function wave(
  project: string,
  count: number,
  deps: DriverDeps,
  runId: string,
  onlyIds?: string[],
  resetAbort = true,
  scopeSet?: ReadonlySet<string>,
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
    before = load(project).board
    applyCardModes(before, cardDir, figureCardDir)
  }

  /**
   * 两池（契约 §6）：
   *  - 脚本组：fixed + cmd，串行跑、**不占 agent 槽**（确定性产出，很快）；
   *  - 派工组：其余就绪单元，仍走子代理派工与并发限制。
   * 脚本段的产物可能让下游立刻就绪，所以脚本跑完再重新读盘、重算派工池。
   */
  const hasScope = scopeSet != null && scopeSet.size > 0
  const scriptedReady = planForBoard(before, deps, new Date().toISOString()).script
    .map((id) => before.nodes.find((n) => n.id === id))
    .filter((n): n is Unit => n != null)
  const scriptedWanted = want.length > 0
    ? scriptedReady.filter((n) => want.includes(n.id))
    : (hasScope ? scriptedReady.filter((n) => scopeSet.has(n.id)) : scriptedReady)

  const dispatched: string[] = []
  const results: UnitResult[] = []
  type DispatchedJob = { u: Unit; act: Activation; ac: AbortController; t0: number; childId: string; freshSession: boolean }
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
    // 已有产物但尚无版本链的老节点，派工前先锁定 v1 与旧图快照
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
    const t0 = Date.now()
    const scriptedMats = existingMaterials(resolveMaterials(project, u, { board: before, scenario }))
      .map((m) => ({ rel: m.rel, abs: m.abs, name: m.name }))
    let outcome: ScriptedOutcome
    try {
      outcome = await runScriptedUnit({
        project,
        board: before,
        unit: u,
        scenario,
        cardDir,
        snippetDir: deps.snippetDir,
        materials: scriptedMats,
        buildXlsxBuffer: deps.buildXlsxBuffer,
        isAborted: () => isAbortRequested(project),
        aiSlotRunner: (req) => runScopedSubagent(project, before, deps, {
          ...req,
          readOnly: true,
          writeUnit: u,
        }),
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
    const scriptedRes = await settleScripted(project, u, runId, deps, outcome, Date.now() - t0, prevScriptedMedia)
    if (scriptedRes.ok && !isAbortRequested(project)) {
      clearUnitTransientAlert(project, u.id)
    }
    if (!scriptedRes.ok || isAbortRequested(project)) {
      restorePrevMedia(project, prevScriptedMedia)
    }
    results.push(scriptedRes)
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
  const slots = slotsOf(project, deps)
  const conc = concurrencyOf(project, deps)
  const nowIso = new Date().toISOString()
  // F-15 / Prompt 320：want 非空或 scopeSet 非空时先不设写池上限全量排程，再按目标集合过滤后由 picked 按写池余量截断，
  // 避免写池配额被范围外的未勾选节点提前占满导致选中节点漏派
  const genIds = want.length > 0
    ? allDispatchIds(board, { ...deps, slots }, nowIso).generate
    : (hasScope
      ? planForBoard(board, { ...deps, slots: { ...slots, write: Number.MAX_SAFE_INTEGER } }, nowIso).generate
      : planForBoard(board, { ...deps, slots }, nowIso).generate)
  const allReady = genIds.map((id) => board.nodes.find((n) => n.id === id)).filter((n): n is Unit => n != null)
  const ready = want.length > 0
    ? allReady.filter((n) => want.includes(n.id))
    : (hasScope ? allReady.filter((n) => scopeSet.has(n.id)) : allReady)
  // 只数「生成类 + 缺产物路径」的活跃单元：未定义/人工/脚本段不该被算成"缺产物路径"
  const noOut = activeUnits(board).filter((n) => isGenerateType(resolveNodeType(n)) && (n.output ?? '') === '').length
  // R10：阻塞（失败暂停）按设计不自动重试，所以"开工"永远捡不到它；报错必须点名，
  // 否则人只看到"没有就绪单元（依赖未完成或都在跑）"，以为是自己点错了。
  const pausedCount = board.nodes.filter((n) => n.type === 'task' && n.status === 'blocked').length
  const pausedHint = pausedCount > 0
    ? '没有可派工的单元：' + pausedCount + ' 个节点失败暂停（阻塞），点工具条「重试阻塞 ' + pausedCount + '」重新开工'
    : '没有就绪单元（依赖未完成或都在跑）'
  if (ready.length === 0) {
    if (results.length > 0) return { ok: true, runId, dispatched, skipped: [], results }
    if (want.length > 0) {
      return {
        ok: false, runId, dispatched, skipped: [], results,
        error: '指定单元当前不可派工：' + want.join(',') + '（可能已完成 / 依赖未满足 / 人审形态 / 缺产物路径 / 不是就绪脚本段）',
      }
    }
    if (hasScope) {
      return {
        ok: true, runId, dispatched, skipped: [], results,
        error: '所选范围内暂无可派工节点（可能上游依赖尚未生成或均已完成/阻塞）',
      }
    }
    return {
      ok: true, runId, dispatched, skipped: [], results,
      error: noOut > 0 ? '没有可派工的单元：' + noOut + ' 个未完成单元缺产物路径，先点「补全产物路径」' : pausedHint,
    }
  }

  // 直连模式仅受写手池 slots.write 控制，摆脱宿主 slots.host 限制（仅在存在就绪生成单元时探测宿主服务）
  const direct = shouldUseDirectAgent(deps)
  const width = Math.min(writeCapacityFor(slots, conc, direct), Math.max(0, Math.trunc(count)))
  // F-16：有就绪单元但本波 width===0（名额已满）→ 立刻明确回报名额已满
  if (width === 0) {
    if (want.length > 0 && count > 0 && !isAbortRequested(project) && !isPauseRequested(project)) {
      const liveIds = new Set(inflight(project).map((x) => x.id))
      const resSet = reserving.get(projectKey(project))
      const overflow = ready.map((u) => u.id).filter((id) => !liveIds.has(id) && !(resSet?.has(id) === true))
      if (overflow.length > 0) enqueuePendingUnits(project, overflow, deps)
      return { ok: true, runId, dispatched, skipped: [], results }
    }
    return {
      ok: true, runId, dispatched, skipped: [], results,
      error: direct
        ? '写手并发名额已满（write=' + slots.write + '）：在跑写手 ' + conc.writing + '，这一波先不派工。等当前任务结束再继续'
        : '宿主子代理名额已满（host=' + conc.host + '）：在跑写手 ' + conc.writing + ' + 审稿 ' + conc.reviewing
          + '，这一波先不派工。等这批结束再点「开工」，或把宿主「设置 → 插件 → Subagent → 子智能体并行数量上限」调大'
          + '（插件配置 slots.host 要跟着改，两者必须一致）',
    }
  }

  const agents = deps.resolve('agents') as { create(o: unknown): Promise<{ agent: unknown; dispose(): Promise<void> }> } | undefined
  const sub = direct
    ? undefined
    : (deps.resolve('subagents') as {
      startActivation(spec: unknown): Promise<Activation>
      /** 中止用（T-17）：中断在飞的子代理，宿主没有这个能力时为 undefined */
      interrupt?(id: string, authority: unknown): void
    } | undefined)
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
  deps.log('wave start', { runId, project, picked: picked.map((p) => p.id), noOut, slots, host: concNow.host, writing: concNow.writing, reviewing: concNow.reviewing, width: capNow, direct })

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
      // 派工段逐步打点：宿主服务抛的错往往只有一句 "Cannot read properties of undefined"，
      // 不带是哪一步、哪个节点，实机排障根本看不出（§90）。这里把 stage 写进错误与事件。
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
        att = await attachFor(project, u, deps, { board, scenario })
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
        // v0.49.0 / Prompt 159 & Prompt 505：写手派工按 writer 角色解析（节点级覆盖优先）并校验推理能力
        agentOptions: await resolveAgentOptionsOf(deps, u, 'writer'),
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
      if (direct) {
        try {
          act = await startDirectAgentActivation({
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
            onBeforeStart: (sid) => {
              setReadScope(sid, writeScope)
              if (sharedBinding != null) setSharedPrefixForChild(sid, sharedBinding)
            },
            onSessionFallback: (oldSid) => {
              clearReadScope(oldSid)
              clearSharedPrefixForChild(oldSid)
              unregisterPluginSession(oldSid)
            },
          })
        } catch (e) {
          lastErr = e
        }
      } else {
        if (resumeChildId !== '') {
          registerPluginSession(resumeChildId, 'writer')
          setReadScope(resumeChildId, writeScope)
          if (sharedBinding != null) setSharedPrefixForChild(resumeChildId, sharedBinding)
        }
        const activate = async (childId: string): Promise<Activation> => sub!.startActivation({
          provider: 'spawn',
          label: 'wb-' + u.id,
          delivery: 'caller',
          signal: ac.signal,
          ...(childId === '' ? {} : { childId }),
          ...childFields,
          // 只为兼容旧宿主；新宿主把 spec.request 当普通多余字段忽略
          request: childFields,
        } as unknown)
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
        if (resumeChildId !== '') {
          clearReadScope(resumeChildId)
          unregisterPluginSession(resumeChildId)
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
          // 2026-11-24：记进会话台账 —— 重新生成/打回换会话后，token 统计仍要把旧会话算上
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

    // F-16：并行独立结算每个已派 job（Promise.all），消除队头阻塞；各自独立超时、独立落盘与启动审稿
    const settleJob = async (job: DispatchedJob): Promise<UnitResult> => {
      let stopReason = 'timeout'
      let lastWords = ''
      // 剩余额度按**派工（spawn）时刻**算，不是"轮到 await 的这一刻"（2026-11-12 修 Bug B）。
      const wait = await awaitDispatched(job.act.result, job.t0, unitTimeoutMs)
      if (wait.ok) {
        stopReason = wait.r.stopReason
        try {
          const rRec = wait.r as unknown as { output?: Array<{ type?: string; text?: string }>; text?: unknown }
          const blocks = rRec.output ?? []
          const fromBlocks = blocks.filter((b) => b.type === 'text' && typeof b.text === 'string').map((b) => String(b.text)).join(' ')
          const rawText = fromBlocks !== '' ? fromBlocks : (typeof rRec.text === 'string' ? rRec.text : '')
          lastWords = rawText.slice(-300)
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
      // F-13：超时或中止立刻调 ac.abort() 并补调 sub.interrupt 通知底层中止
      if (!wait.ok || wasAborted) {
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
      if (ownedPreLock && !wasAborted && (wait.ok || wroteThisRound)) {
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
      // 被判据卡住的原因只剩"没有东西"（缺失 / 空）；篇幅与占位词都不参与判定（2026-11-16 / 11-22 定调）。
      // 被中止的单元：不判"不合格"、也不算完成，回 planned 并把旧产物放回去（§7.3 承诺档 1）
      let v: { ok: boolean; reasons: string[]; bytes: number } = wasAborted || !ownedPreLock
        ? { ok: false, reasons: [wasAborted ? '已中止' : '归属已变更'], bytes: 0 }
        : judge(project, job.u, { board, scenario })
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
      if (ownedPreLock && !wasAborted && v.ok) {
        const nextBytes = recalcArtifactFormulasIfNeeded(project, job.u.output, deps, job.u.id)
        if (nextBytes != null) v = { ...v, bytes: nextBytes }
      }
      // 2026-11-26（配了必检、多写不拦）：取消写后审计 auditWrites 对合格节点的失败/blocked 拦截，
      // 结算只看 judge（主产物/products/figures 存在且非空）；写手允许在项目内自由落盘多图或辅助文件。
      // Prompt 451：严禁在 withLock 之外还原磁盘；进锁后核对归属栅栏，防止被回收重派后的旧写手回盖新产物与新租约。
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
        if (wasAborted) {
          restorePrev(project, job.u.id, prevBackup.get(job.u.id) ?? null)
          restorePrevMedia(project, prevMediaBackup.get(job.u.id))
        }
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
          pushEvidence(node, {
            check: 'file', path: node.output, ok: true, at: new Date().toISOString(),
            note: 'solution.run ' + runId + ' · ' + v.bytes + 'B',
          })
          // 生成内容版本（v0.21.0）：判过 = 这一版内容定稿 → 归档新版本 + 挪指针；
          // 内容与当前版本相同则只留事件（"内容未变"），不新建、不改 attempt/at。
          // R5：归档前按 node.deps 抄本次读到的上游版本（n=0/sha1='' = 上游未登记版本）。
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
            at: new Date().toISOString(), by: 'solution:driver', level: 'accept',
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
      const unitRes: UnitResult = {
        id: job.u.id,
        ok: v.ok,
        status: v.ok ? 'done' : (wasAborted ? 'planned' : 'blocked'),
        reasons: wasAborted ? ['已中止'] : v.reasons,
        bytes: v.bytes,
        elapsedMs,
      }
      appendEvent(project, {
        kind: 'settle',
        id: job.u.id,
        ok: v.ok,
        bytes: v.bytes,
        reasons: wasAborted ? ['已中止'] : v.reasons,
        runId,
        ...(materializedImages != null && materializedImages.missing.length > 0
          ? { missingImages: materializedImages.missing }
          : {}),
      })
      // 落盘结算完成后再触发一次依赖感知排空：同批等待本节产出的链式下游可立即接力启动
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
      // 正常落盘 done 时同步清理非熔断瞬时告警，避免残留幽灵红标；同时起一次只读 AI审核（不阻塞本轮：写完就返回，意见稍后落到 node.review）
      if (v.ok && !wasAborted) {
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
    // 已占位但没跑起来的单元要放回去，否则会永久卡在 doing（严格校验归属栅栏，绝不误清已被新波次接管的节点）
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
          // 2026-11-23：msg 自己已经带「派工失败（…）」前缀，别再加一层（面板会印成"派工失败：派工失败（…）"）
          node.lastReject = { at: new Date().toISOString(), by: 'solution:driver', level: 'accept', reasons: [msg] }
          changed = true
        }
        if (changed) save(project, cur, { actor: 'solution:driver' })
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
  role?: 'reviewer' | 'text_only'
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
        dataRoot: deps.dataRoot,
      })

  const preset = opts.readOnly && deps.reviewerPreset != null && deps.reviewerPreset !== ''
    ? deps.reviewerPreset
    : deps.agentPreset
  const scopedRole = opts.role ?? (opts.readOnly || opts.writeUnit == null ? 'reviewer' : 'writer')
  const resolvedAgentOptions = await resolveAgentOptionsOf(
    deps,
    scopedRole === 'writer' ? (opts.writeUnit ?? null) : null,
    scopedRole,
  )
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
  try {
    act = direct
      ? await startDirectAgentActivation({
        deps,
        role: scopedRole,
        sessionIdPrefix: 'wb-a-',
        cwd: project,
        agentPreset: preset,
        agentOptions: resolvedAgentOptions,
        prompt: [{ type: 'text', text: opts.prompt }],
        outputSchema: opts.outputSchema,
        signal: ac.signal,
        onBeforeStart: (sid) => {
          setReadScope(sid, scope)
        },
        onSessionFallback: (oldSid) => {
          clearReadScope(oldSid)
          unregisterPluginSession(oldSid)
        },
      })
      : await sub!.startActivation!({
        provider: 'spawn',
        label: opts.label,
        delivery: 'caller',
        signal: ac.signal,
        ...fields,
        request: fields,
      } as unknown)
    childId = String((act as unknown as { childId?: unknown }).childId ?? '')
    if (childId !== '') {
      registerPluginSession(childId, scopedRole)
      setReadScope(childId, scope)
      if (opts.writeUnit != null) {
        appendSession(project, opts.writeUnit.id, childId, opts.readOnly ? 'review' : 'write')
      }
    }
    const timeoutMs = Math.min(Math.max(30000, opts.timeoutMs ?? deps.maxUnitMs), Math.max(deps.maxUnitMs, 240000))
    const raw = await withTimeout(act.result, timeoutMs)
    const rec = raw != null && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
    const structured = rec.structured ?? undefined
    const stopReason = typeof rec.stopReason === 'string' ? rec.stopReason : ''
    const rawError = typeof rec.error === 'string' ? rec.error.trim() : ''
    if ((stopReason === 'error' || stopReason === 'aborted') && structured == null) {
      const errMsg = rawError !== ''
        ? rawError
        : (stopReason === 'aborted' ? '子代理执行已中止' : '子代理执行异常')
      deps.log('scoped subagent failed', {
        label: opts.label,
        stopReason,
        error: errMsg,
      })
      return { ok: false, error: errMsg, ...(childId !== '' ? { childId } : {}) }
    }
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
    if (!cancelDirectAgent(childId, 'user')) {
      interruptChildSafe(sub, anchorAgent, childId, (err) => {
        deps.log('interrupt on scoped subagent failed', { label: opts.label, childId, error: err instanceof Error ? err.message : String(err) })
      })
    }
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  } finally {
    await disposeChildFailClosed({
      act,
      childId,
      timeoutMs: deps.disposeTimeoutMs ?? 5000,
      onTimeout: () => {
        deps.log('act.dispose timeout', { label: opts.label, childId, phase: 'scoped' })
      },
    })
  }
}
