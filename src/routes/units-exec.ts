/**
 * 执行调度与审签迁移组路由（从 routes.ts 搬出，纯搬运：路径、字段名、状态码、文案、执行顺序均未改）。
 *
 * 包含：/unit/summary、/unit/usage、/run、/slots（GET/POST）、/pause、/unit/run、
 * /unit/retry、/abort、/unit/review、/unit/abort、/log、/runs、/chat/session、
 * /unit/chatctx、/unit/sign、/unit/reject、/unit/reclaim、/fill、/migrate、/lock/migrate。
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, statSync, unlinkSync } from 'node:fs'
import { isAbsolute, join, resolve as resolvePath } from 'node:path'
import { renameSyncRetry, writeFileAtomic, writeFileSyncRetry } from '../fsretry.js'
import {
  DEFAULT_PATTERN, activeUnits, displayStage, fillArtifacts, hasFreezeEvidence, isDeliverableNode, isFormUnit, isScriptedUnit,
  type Board, type UnitSnapshot,
} from '../schema.js'
import {
  appendEvent, boardFile, listRunIds, load, readAllEvents, readRun, readSessions, save,
  tailRuns, withLock,
} from '../store.js'
import {
  abortUnit, abortWave, allDispatchIds, canUnblockForDispatch, clearUnitAlert, driverWithRunOptions,
  enqueuePendingUnits, extractSubagentText, hasWriteCapacity, isAutoRunning, isRunning,
  isSharedAnchorSessionId, isUnitBusy, liveReviewChildIds, retryReview, runScopedSubagent,
  runWave, slotsOf,
} from '../driver.js'
import {
  POLISH_OUTPUT_SCHEMA,
  POLISH_QUICK_SYSTEM,
  buildPolishPrompt,
  buildQuickPolishPrompt,
  stripPolishFences,
} from '../polish.js'
import { runQuickLlmText } from '../quickllm.js'
import { writeSlotsConf } from '../slotsconf.js'
import { resolveFrom, type Scenario } from '../scenario.js'
import { outputAbs } from '../packet.js'
import { isRegenReasons } from '../gatelogic.js'
import { deleteImHistorySnapshot, projectImHistoryDir } from '../imhistory.js'
import { deleteImSessionSeed, projectImSeedsDir } from '../imseeds.js'
import { reclaimUnits, rejectUnits, signUnits } from '../review.js'
import {
  emptyUsage, emptyUsageCache, parseUsageCache, unitOfLabel, usageFileOf,
  type UsageCache, type UsageEntry,
} from '../usage.js'
import { projectKey } from '../artifact.js'
import { isSafeSessionId } from '../sessionlog.js'
import { buildEventLogs, buildUnitLogs, summarize, type RawEvent } from '../timeline.js'
import { inflight, isAbortRequested, requestPause } from '../control.js'
import { lockFromBoard, lockSha1, logicalManifestPath, parseLock, type Lock } from '../lock.js'
import {
  attachBindings, errText, locateManifest, loopback, projectOf, readBody, readLibraryManifest,
  recordSubagentBillingAsync, sameOrigin, scenarioForLock, sendErr, sendJson, targetOf,
  type RouteDeps, type RouteHandler, type RunState,
} from './shared.js'
import { invalidateStateSnapshot } from './state.js'
import { listDialogs } from './dialogs.js'

export interface UnitsExecCtx {
  deps: RouteDeps
  runs: Map<string, RunState>
}

/**
 * 人工打回时要一起带进重做指令的「不合格证据」（调研 §5.3-4）：
 *  1. judge / 节点完工校验 留下的理由（driver 自动重试时写在 lastReject.reasons 里）；
 *  2. LLM 初审意见（node.review.items）——人工打回时这些原本全丢；
 *  3. 最近一条证据的 note（机器记录摘要）。
 * 只取有限条数，避免把指令撑爆。
 */
function rejectEvidenceOf(n: Board['nodes'][number]): string[] {
  const out: string[] = []
  const lr = n.lastReject
  if (lr != null && lr.level !== 'human' && Array.isArray(lr.reasons)) {
    for (const x of lr.reasons) {
      const t = String(x ?? '').trim()
      if (t !== '') out.push('机器判定：' + t)
    }
  }
  // v0.45.6：初审 overall 通过时，items 里常是「自查 1：通过」这类**通过项**；
  // 把它们当「上一版为什么不合格」既误导又占篇幅，整段不注入。
  if (n.review?.pass !== true) {
    const items = Array.isArray(n.review?.items) ? n.review.items : []
    for (const it of items.slice(0, 12)) {
      const issue = String(it?.issue ?? '').trim()
      if (issue === '' || /^通过(?:[：:]|$)/.test(issue)) continue
      const where = String(it?.where ?? '').trim()
      out.push('初审意见' + (where === '' ? '' : '（' + where + '）') + '：' + issue)
    }
    const ev = Array.isArray(n.evidence) ? n.evidence : []
    const last = ev.length === 0 ? null : ev[ev.length - 1]
    if (last != null && typeof last === 'object') {
      const note = String((last as { note?: unknown }).note ?? '').trim()
      if (note !== '') out.push('最近一条证据：' + note)
    }
  }
  return out
}

/**
 * 板子绑定的板型（preset）文件绝对路径；找不到返回空串 —— lock 记空 sha + warning，不阻断迁移。
 * 显式路径优先；否则按 board.preset.name → board.scenario.preset → 场景默认板型 反查。
 */
function presetFileOf(scenario: Scenario | null, board: Board, explicit: string, project: string): string {
  if (explicit !== '') {
    if (isAbsolute(explicit)) return explicit
    const byScenario = scenario == null ? '' : resolvePath(scenario.dir, explicit)
    if (byScenario !== '' && existsSync(byScenario)) return byScenario
    return resolvePath(project, explicit)
  }
  if (scenario == null) return ''
  const preset = board.preset != null && typeof board.preset === 'object' && !Array.isArray(board.preset)
    ? board.preset as Record<string, unknown>
    : null
  const want = preset != null && typeof preset.name === 'string' ? preset.name : ''
  const name = want !== '' ? want : (board.scenario?.preset ?? '')
  const ref = name !== ''
    ? scenario.board.presets.find((p) => p.name === name)
    : (scenario.board.presets.find((p) => p.name === scenario.board.default) ?? scenario.board.presets[0])
  if (ref == null) return ''
  return resolveFrom(scenario.dir, ref.file)
}

export type SignProjectUnitsResult =
  | { ok: true; signed: string[]; skipped: Array<{ id: string; reason: string }>; retained: number }
  | { ok: false; code: number; error: string; extra?: Record<string, unknown> }

/** 批量确认定稿并写入产物留底（sha1/bytes）与 `human_sign` 事件，供路由与助手同源调用 */
export async function signProjectUnits(
  project: string,
  idsRaw: readonly string[],
  opts?: { note?: string; by?: string; actor?: string },
): Promise<SignProjectUnitsResult> {
  if (project === '') return { ok: false, code: 400, error: '需要 dialog（对话目录绝对路径）' }
  const ids = idsRaw.map((x) => String(x ?? '').trim()).filter((x) => x !== '')
  if (ids.length === 0) return { ok: false, code: 400, error: 'ids 不能为空' }
  const note = typeof opts?.note === 'string' ? opts.note : ''
  const by = typeof opts?.by === 'string' && opts.by.trim() !== '' ? opts.by.trim() : 'human'
  return await withLock(project, () => {
    const loaded = load(project)
    if (loaded.errors.length > 0) {
      return { ok: false as const, code: 409, error: '节点表校验未通过，先修这些再签：', extra: { code: 'BOARD_INVALID', errors: loaded.errors } }
    }
    const seen = loaded.board.version
    const at = new Date().toISOString()
    const retainBy: Record<string, UnitSnapshot> = {}
    for (const id of new Set(ids)) {
      const node = loaded.board.nodes.find((n) => n.id === id)
      if (node == null || node.type !== 'task' || node.status === 'doing' || node.status === 'canceled') continue
      let abs = ''
      try { abs = outputAbs(project, node.output) } catch { abs = '' }
      if (abs === '') continue
      try {
        if (!existsSync(abs) || !statSync(abs).isFile()) continue
        const buf = readFileSync(abs)
        retainBy[id] = {
          at,
          by,
          n: node.outputVersion?.n ?? 0,
          sha1: createHash('sha1').update(buf).digest('hex'),
          bytes: buf.length,
        }
      } catch {
        // 读不了/权限问题：该节点不写 retain，确认继续
      }
    }
    const r = signUnits(loaded.board, ids, { note, by, retainBy })
    if (r.changed.length > 0) {
      save(project, loaded.board, { actor: opts?.actor ?? 'human:sign', expectVersion: seen })
      invalidateStateSnapshot(project)
    }
    const retained = r.changed.filter((id) => retainBy[id] !== undefined).length
    appendEvent(project, {
      kind: 'human_sign', ids: r.changed, skipped: r.skipped, note,
      retained, retainSkipped: new Set(ids).size - retained,
    })
    return { ok: true as const, signed: r.changed, skipped: r.skipped, retained }
  })
}

export interface RejectProjectUnitsDeps {
  driver?: RouteDeps['driver']
  cloudDaemon?: Partial<Pick<NonNullable<RouteDeps['cloudDaemon']>, 'notifyLocalProjectWrite'>>
}

export type RejectProjectUnitsResult =
  | {
    ok: true
    rejected: string[]
    skipped: Array<{ id: string; reason: string }>
    carried: string[]
    autoRun: string[]
    queued: boolean
  }
  | { ok: false; code: number; error: string; extra?: Record<string, unknown> }

/** 批量退回节点附修改意见，支持 regen 撤回确认与自动触发重跑，供路由与助手同源调用 */
export async function rejectProjectUnits(
  deps: RejectProjectUnitsDeps,
  runs: Map<string, RunState> | null,
  project: string,
  idsRaw: readonly string[],
  reasonsRaw: readonly string[],
  opts?: { regen?: boolean; autoRun?: boolean; actor?: string },
): Promise<RejectProjectUnitsResult> {
  if (project === '') return { ok: false, code: 400, error: '需要 dialog（对话目录绝对路径）' }
  const ids = idsRaw.map((x) => String(x ?? '').trim()).filter((x) => x !== '')
  const reasons = reasonsRaw.map((x) => String(x ?? '').trim()).filter((x) => x !== '')
  if (ids.length === 0) return { ok: false, code: 400, error: 'ids 不能为空' }
  if (reasons.length === 0) return { ok: false, code: 400, error: 'reasons 不能为空' }
  return await withLock(project, () => {
    const loaded = load(project)
    if (loaded.errors.length > 0) {
      return { ok: false as const, code: 409, error: '节点表校验未通过，先修这些再打回：', extra: { errors: loaded.errors } }
    }
    const before = new Map<string, { prevOutput: string; prevBytes?: number; evidence: string[] }>()
    for (const n of loaded.board.nodes) {
      if (!ids.includes(n.id)) continue
      const abs = outputAbs(project, n.output)
      let bytes: number | undefined
      if (abs !== '' && existsSync(abs)) {
        try { bytes = statSync(abs).size } catch { bytes = undefined }
      }
      before.set(n.id, { prevOutput: abs, prevBytes: bytes, evidence: rejectEvidenceOf(n) })
    }
    const r = rejectUnits(loaded.board, ids, reasons)
    for (const id of r.changed) {
      const n = loaded.board.nodes.find((x) => x.id === id)
      const keep = before.get(id)
      if (n == null || n.lastReject == null || keep == null) continue
      if (keep.prevOutput !== '') n.lastReject.prevOutput = keep.prevOutput
      if (keep.prevBytes != null) n.lastReject.prevBytes = keep.prevBytes
      if (keep.evidence.length > 0) n.lastReject.prevEvidence = keep.evidence.slice(0, 30)
    }
    const regen = opts?.regen === true || isRegenReasons(reasons)
    if (regen) {
      const histDir = projectImHistoryDir(project)
      const seedsDir = projectImSeedsDir(project)
      for (const id of r.changed) {
        const n = loaded.board.nodes.find((x) => x.id === id)
        if (n != null) delete n.confirmedVersion
        deleteImHistorySnapshot(histDir, 'unit:' + id)
        deleteImHistorySnapshot(histDir, 'review:' + id)
        deleteImSessionSeed(seedsDir, 'unit:' + id)
        deleteImSessionSeed(seedsDir, 'review:' + id)
      }
    }
    if (r.changed.length > 0) {
      save(project, loaded.board, { actor: opts?.actor ?? 'human:reject' })
      invalidateStateSnapshot(project)
      for (const id of r.changed) clearUnitAlert(project, id)
    }
    if (regen && r.changed.length > 0) {
      deps.cloudDaemon?.notifyLocalProjectWrite?.(project)
    }
    appendEvent(project, {
      kind: 'human_reject',
      ids: r.changed,
      skipped: r.skipped,
      reasons,
      regen,
      prev: [...before].map(([k, v]) => ({ id: k, prevOutput: v.prevOutput, evidence: v.evidence.length })),
    })
    let autoRun: string[] = []
    let queued = false
    if (opts?.autoRun === true && r.changed.length > 0 && deps.driver != null && !isAbortRequested(project)) {
      const now = new Date().toISOString()
      const drv = driverWithRunOptions(project, deps.driver)
      const pools = allDispatchIds(loaded.board, drv, now)
      const wanted = new Set(r.changed)
      const scriptSet = new Set(pools.script)
      autoRun = [...pools.generate, ...pools.script].filter((id) => wanted.has(id))
      if (autoRun.length > 0) {
        const hasScript = autoRun.some((id) => scriptSet.has(id))
        if (hasScript || hasWriteCapacity(project, drv)) {
          const pk = projectKey(project)
          runs?.set(pk, { startedAt: now })
          void runWave(project, Math.max(1, autoRun.length), drv, autoRun)
            .then((x) => {
              if (runs == null) return
              const cur = runs.get(pk) ?? { startedAt: now }
              runs.set(pk, { ...cur, runId: x.runId, finishedAt: new Date().toISOString(), result: x, error: x.error })
            })
            .catch((e: unknown) => {
              if (runs == null) return
              const cur = runs.get(pk) ?? { startedAt: now }
              runs.set(pk, { ...cur, finishedAt: new Date().toISOString(), error: e instanceof Error ? e.message : String(e) })
            })
        } else {
          queued = true
          if (!isAutoRunning(project)) enqueuePendingUnits(project, autoRun, drv)
        }
      }
    }
    return {
      ok: true as const,
      rejected: r.changed,
      skipped: r.skipped,
      carried: [...before].filter(([, v]) => v.prevOutput !== '').map(([k]) => k),
      autoRun,
      queued,
    }
  })
}

/** 触发单节 AI 质量复核，供路由与助手同源调用 */
export async function reviewProjectUnit(
  driver: RouteDeps['driver'] | undefined,
  project: string,
  id: string,
): Promise<{ ok: true; id: string } | { ok: false; code: number; error: string }> {
  if (project === '') return { ok: false, code: 400, error: '需要 dialog（对话目录绝对路径）' }
  const cleanId = id.trim()
  if (cleanId === '') return { ok: false, code: 400, error: '需要 id（要重试审稿的节点）' }
  if (driver == null) return { ok: false, code: 409, error: '当前运行环境未启用 AI 审查执行引擎' }
  const r = await retryReview(project, cleanId, driver)
  if (!r.ok) return { ok: false, code: 409, error: r.error ?? '无法重试审稿' }
  appendEvent(project, { kind: 'review_retry', id: cleanId })
  invalidateStateSnapshot(project)
  return { ok: true, id: cleanId }
}

export function createUnitsExecHandlers(ctx: UnitsExecCtx): RouteHandler[] {
  const { deps, runs } = ctx
  return [
    /**
     * 多项目概览（页签条用，R15）：一次问多个 dialog 的「在跑 / 完成数」。
     *
     * 只解析板子做计数（不扫卡、不算指纹、不读素材），页签条 5 秒一轮也不会拖慢宿主。
     * ?dialog=<绝对路径> 可重复；单个项目坏掉只在该项里带 error，不影响其它页签。
     */
    {
      match: (method, sub) => method === 'GET' && sub === '/unit/summary',
      run: async (req, res, u) => {
        if (!loopback(req)) return sendErr(res, 403, '只接受本机请求')
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const dirs = u.searchParams.getAll('dialog').filter((d) => d !== '' && isAbsolute(d))
        const baseName = (dir: string): string => dir.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? dir
        const items = dirs.map((dir) => {
          try {
            const b: Board = load(dir).board
            // 与首页 dialogEntryOf() 及工作台大纲树统一口径：只统计主方案有效任务节点（排除配套材料与已取消节点）
            const tasks = b.nodes.filter((n) => n.type === 'task' && n.status !== 'canceled' && !isDeliverableNode(b.nodes, n))
            return {
              dir,
              name: b.plan.name !== '' ? b.plan.name : baseName(dir),
              running: isRunning(dir),
              total: tasks.length,
              done: tasks.filter((n) => n.status === 'done').length,
              blocked: tasks.filter((n) => n.status === 'blocked').length,
              exists: true,
            }
          } catch (e) {
            return {
              dir, name: baseName(dir), running: false, total: 0, done: 0, blocked: 0,
              exists: existsSync(boardFile(dir)),
              error: e instanceof Error ? e.message : String(e),
            }
          }
        })
        return sendJson(res, 200, { ok: true, items })
      },
    },
    /**
     * 逐节 token 消耗（只读，R14）。
     *
     * 三路归口，缺一路就会"重新生成之后数字变小"：
     *  ① `usage.json` 的 `owner`（**账本**）：会话 → 节点一次认定就永久记账，
     *     重新生成换 childId、台账丢行、host 重启都抹不掉（2026-11-25 加，
     *     老板实测 100.3M 一 regen 掉回来就是这个原因）；
     *  ② 会话台账 `sessions.ndjson`（driver 派工/审稿时追加）；
     *  ③ 板子上当前的 `childId`（还没进台账的新会话）。
     * 历史补账：台账是 2026-11-24 才有的，之前的会话靠**运行锚点**（`wb-run-<runId>`）
     * 日志里的 `subagent/catalog` 事件反推「子会话 → `wb-/rv-<节点>`」，每个锚点只扫一次。
     *
     * 用量按**会话 id** 缓存在 `<对话>/.plan-board/usage.json`。正在生成（status=doing）的
     * 会话每轮重读（还长着），读完标 `partial`；节点收工后再补读一次，补上最后一轮输出。
     * 每次最多补读 24 个会话 + 2 个锚点（直读日志 ~10ms/个），读不完返回 pending>0，前端再问。
     */
    {
      match: (method, sub) => method === 'GET' && sub === '/unit/usage',
      run: async (req, res, u) => {
        if (!loopback(req)) return sendErr(res, 403, '只接受本机请求')
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const project = projectOf(u)
        if (project === '') return sendErr(res, 400, '需要 dialog 查询参数（项目根绝对路径）')
        let loaded
        try { loaded = load(project) } catch (e) {
          const code = (e as { code?: string }).code
          return sendErr(res, code === 'BOARD_NOT_FOUND' ? 404 : 500, e instanceof Error ? e.message : String(e))
        }
        const b: Board = loaded.board
        const file = usageFileOf(project)
        // F-21：usage.json 读写包进 withLock(file)，落盘走临时文件原子 rename
        const payload = await withLock(file, async () => {
          let cache: UsageCache = emptyUsageCache()
          try { if (existsSync(file)) cache = parseUsageCache(readFileSync(file, 'utf8')) } catch { /* 缓存坏了当空，不影响主流程 */ }
          const read = deps.usage?.read
          const catalog = deps.usage?.catalog
          const anchorSize = deps.usage?.anchorSize
          let dirty = false
          /** 正在生成的会话 + 在飞审稿会话：还在长，不能缓存（每轮重读），也不能因一次读不到就钉成 0 */
          const live = new Set<string>([
            ...b.nodes
              .filter((n) => n.type === 'task' && n.status === 'doing' && typeof n.childId === 'string' && n.childId !== '')
              .map((n) => String(n.childId)),
            ...liveReviewChildIds(project),
          ])
          /**
           * 历史补账 + 驻留锚点重扫（F-21）：
           *  - 驻留锚点（workbench.json 的 anchorSessionId）会被多轮复用，结合日志字节数或新结束 run 重扫；
           *  - 其它已结束历史 run 的锚点只扫一次并记为 1。
           */
          let anchorBudget = 2
          if (catalog != null) {
            const runIds = listRunIds(project)
            let residentAnchorId = ''
            try {
              const wb = JSON.parse(readFileSync(join(project, '.plan-board', 'workbench.json'), 'utf8')) as { anchorSessionId?: unknown }
              if (typeof wb.anchorSessionId === 'string') residentAnchorId = wb.anchorSessionId.trim()
            } catch { /* 无 workbench.json */ }
            const endedRuns: Array<{ runId: string; endedAt: string }> = []
            for (const runId of runIds) {
              const rec = readRun(project, runId)
              if (rec != null && typeof rec.endedAt === 'string' && rec.endedAt !== '') {
                endedRuns.push({ runId, endedAt: rec.endedAt })
              }
            }
            // Prompt 301：共享调度锚点（wb-shared-*）服务多个项目，严禁盲扫其 subagent/catalog 防跨项目用量串账；
            // 新派工与审稿均已在各自项目的 .plan-board/sessions.ndjson 完整记账，旧单项目锚点（wb-run-* / wb-rv-*）保留历史补账。
            if (residentAnchorId !== '' && !isSharedAnchorSessionId(residentAnchorId) && anchorBudget > 0) {
              const sz = typeof anchorSize === 'function' ? anchorSize(residentAnchorId) : -1
              const latestEnded = endedRuns.map((x) => x.endedAt).sort().at(-1) ?? ''
              const sig = 's:' + String(sz) + '|r:' + String(endedRuns.length) + ':' + latestEnded
              if ((sz > 0 || endedRuns.length > 0) && cache.anchors[residentAnchorId] !== sig) {
                anchorBudget -= 1
                let scannedOk = true
                try {
                  for (const ref of await catalog(residentAnchorId)) {
                    const unit = unitOfLabel(ref.label)
                    if (unit !== '' && cache.owner[ref.childId] == null) {
                      cache.owner[ref.childId] = unit
                      dirty = true
                    }
                  }
                } catch { scannedOk = false }
                if (scannedOk) {
                  cache.anchors[residentAnchorId] = sig
                  dirty = true
                }
              }
            }
            for (const { runId } of endedRuns) {
              if (anchorBudget <= 0) break
              const anchorId = 'wb-' + runId
              if (anchorId === residentAnchorId) continue
              if (isSharedAnchorSessionId(anchorId)) continue
              if (cache.anchors[anchorId] === 1) continue
              anchorBudget -= 1
              try {
                for (const ref of await catalog(anchorId)) {
                  const unit = unitOfLabel(ref.label)
                  if (unit !== '' && cache.owner[ref.childId] == null) {
                    cache.owner[ref.childId] = unit
                    dirty = true
                  }
                }
              } catch { /* 锚点读不到：下轮再试，别把这一轮标成扫过 */ continue }
              cache.anchors[anchorId] = 1
              dirty = true
            }
          }
          /**
           * 归属：① owner（永久账本）→ ② 台账 → ③ 当前 childId。
           * owner 放最前面，保证"已经算过的钱"排在最前、不会被后来的同 id 会话挤掉。
           */
          const byNode: Record<string, string[]> = {}
          const addSess = (unitId: string, sid: string): void => {
            if (unitId === '' || sid === '') return
            const arr = byNode[unitId] ?? (byNode[unitId] = [])
            if (!arr.includes(sid)) arr.push(sid)
          }
          for (const [sid, unitId] of Object.entries(cache.owner)) addSess(unitId, sid)
          for (const r of readSessions(project)) addSess(r.id, r.childId)
          for (const n of b.nodes) {
            if (n.type !== 'task') continue
            addSess(n.id, typeof n.childId === 'string' ? n.childId : '')
          }
          /**
           * 老缓存（v3 时代读过的会话没有归属表）补记：只要这一轮还能按台账/childId 认出它属于哪节，
           * 就先把归属钉死 —— 不然后面一次重新生成换了 childId，这节就再也认不回这笔钱了。
           */
          for (const [unitId, ids] of Object.entries(byNode)) {
            for (const key of ids) {
              if (cache.sessions[key] == null || cache.owner[key] != null) continue
              cache.owner[key] = unitId
              dirty = true
            }
          }
          let budget = 24
          if (read != null) {
            for (const [unitId, ids] of Object.entries(byNode)) {
              for (const key of ids) {
                if (budget <= 0) break
                const living = live.has(key)
                const cached = cache.sessions[key]
                // 已缓存且已收工、也不是跑一半读到的 → 跳过；在跑 / partial / 没缓存 → 读
                if (cached != null && !living && cache.partial[key] !== 1) continue
                // 两次读不到的坏会话不再反复读；但**在跑的**会话要一直试（日志可能还没落盘）
                if (cached == null && !living && (cache.tried[key] ?? 0) >= 2) continue
                budget -= 1
                const before = cache.tried[key] ?? 0
                try {
                  const got = await read(key)
                  if (got == null) {
                    cache.tried[key] = before + 1
                    // 连续两次读不到（会话被清/格式不认）就记 0，别再反复读坏会话。
                    // 但**正在生成的会话不记 0**：日志可能还没落盘，钉成 0 就等于这一节白干。
                    if (!living && cache.sessions[key] == null && (cache.tried[key] ?? 0) >= 2) {
                      cache.sessions[key] = emptyUsage(Date.now())
                      delete cache.partial[key]
                      dirty = true
                    }
                  } else {
                    cache.sessions[key] = got
                    cache.tried[key] = 0
                    if (living) cache.partial[key] = 1
                    else {
                      delete cache.partial[key]
                      dirty = true
                    }
                    // 认定归属：这笔钱从此记在这节名下，换会话也不会掉
                    if (cache.owner[key] == null) {
                      cache.owner[key] = unitId
                      dirty = true
                    }
                  }
                } catch {
                  cache.tried[key] = before + 1
                }
                // 收工的会话每读一次就落一次盘（含失败计数）；在跑的不落，免得写半截数字
                if (!living) dirty = true
              }
              if (budget <= 0) break
            }
          }
          if (dirty) {
            const tmp = file + '.tmp.' + String(process.pid) + '.' + String(Date.now())
            try {
              mkdirSync(join(project, '.plan-board'), { recursive: true })
              writeFileSyncRetry(tmp, JSON.stringify(cache, null, 2), 'utf8')
              renameSyncRetry(tmp, file)
            } catch {
              try { if (existsSync(tmp)) unlinkSync(tmp) } catch { /* 忽略 */ }
            }
          }
          const units: Record<string, UsageEntry> = {}
          // F-21：按单会话统计 pending（同一节已有缓存旧会话、但新会话尚未读到/待补尾巴时仍计入 pending）
          const pendingKeys = new Set<string>()
          for (const [unitId, ids] of Object.entries(byNode)) {
            const acc = emptyUsage(0)
            let any = false
            for (const key of ids) {
              const e = cache.sessions[key]
              const living = live.has(key)
              if (read != null) {
                if (e == null && (living || (cache.tried[key] ?? 0) < 2)) pendingKeys.add(key)
                else if (e != null && !living && cache.partial[key] === 1) pendingKeys.add(key)
              }
              if (e == null) continue
              any = true
              acc.in += e.in; acc.cacheRead += e.cacheRead; acc.cacheWrite += e.cacheWrite; acc.out += e.out
              acc.total += e.total; acc.cost += e.cost
              acc.searches += e.searches; acc.fetches += e.fetches; acc.toolCost += e.toolCost
              for (const m of e.models) if (!acc.models.includes(m)) acc.models.push(m)
              acc.at = Math.max(acc.at, e.at)
            }
            if (any) units[unitId] = acc
          }
          const pending = pendingKeys.size
          const total = Object.values(units).reduce((s, e) => s + e.total, 0)
          // 折算金额（元）也一起给：面板上不自己乘单价，单价只活在 usage.ts 一处
          const cost = Object.values(units).reduce((s, e) => s + e.cost, 0)
          // 按次计费的工具费（搜索/抓取）：单次价也只活在 usage.ts，路由只求和
          const searches = Object.values(units).reduce((s, e) => s + e.searches, 0)
          const fetches = Object.values(units).reduce((s, e) => s + e.fetches, 0)
          const toolCost = Object.values(units).reduce((s, e) => s + e.toolCost, 0)
          return { ok: true, units, pending, total, cost, searches, fetches, toolCost }
        })
        return sendJson(res, 200, payload)
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/run',
      run: async (req, res, u) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const project = targetOf(body)
        if (project === '') return sendErr(res, 400, '需要 project（项目根绝对路径）')
        /**
         * 每波并发上限（v0.34.8）：以前写死 `min(4, …)`，把写池从 4 抬到 8 也不生效 ——
         * 4 只是历史遗留的硬顶。现在按**写池** cap，真正的上限在 driver：
         * `min(请求, 写池余量, 宿主余额)`。
         *
         * v0.45.14（老板：怎么一次只有两个在生成）：缺省值是 `2`，而面板点「开工」时传的是
         * **点下去那一刻的就绪数**。项目开头只有 q11/s045 两节就绪 → count=2 → 整轮自动续跑
         * （autoContinue）都被冻在 2，后面 q20 完成、8 节就绪了，还是一波只派 2 个。
         * 现在缺省不再传具体数字：每波由 driver 按**当前生效并发**（插件配置 slots.write）现算，
         * 所以中途调大/调小，下一波就生效。
         * 显式传 count（批处理 / 脚本）仍然是"这一轮最多派几个"的硬上限。
         */
        const drv = driverWithRunOptions(project, deps.driver)
        const writeSlots = Math.max(1, Number(drv.slots?.write ?? 4) || 4)
        const asked = Math.trunc(Number(body.count))
        const explicit = Number.isFinite(asked) && asked > 0
        // 自动模式给一个足够大的上限，真正每波派几个由 driver 现算（写池余量、宿主余额）
        const count = explicit ? Math.max(1, Math.min(writeSlots, asked)) : Number.MAX_SAFE_INTEGER
        const rawScopeIds = Array.isArray(body.ids)
          ? body.ids
          : (Array.isArray(body.scopeIds) ? body.scopeIds : [])
        const scopeIds = [...new Set(
          rawScopeIds
            .map((x) => (typeof x === 'string' ? x.trim() : ''))
            .filter((x) => x !== ''),
        )]
        const scoped = scopeIds.length > 0
        if (isAutoRunning(project)) return sendErr(res, 409, '这个项目已有一轮在跑', { running: true })
        const pk = projectKey(project)
        runs.set(pk, { startedAt: new Date().toISOString() })
        // 立即返回，前端轮询 /state 看进度（子代理可能跑几分钟，不能挂住 HTTP）
        // R12 / Prompt 320：开工 = 跑到没有可派单元为止；传入 scopeIds 时仅在所选范围内逐波推进
        void runWave(project, count, drv, undefined, {
          autoContinue: true,
          ...(scoped ? { scopeIds } : {}),
        })
          .then((r) => {
            const cur = runs.get(pk) ?? { startedAt: new Date().toISOString() }
            runs.set(pk, { ...cur, runId: r.runId, finishedAt: new Date().toISOString(), result: r, error: r.error })
            deps.log('run done ' + r.runId + ' dispatched=' + r.dispatched.length + ' ok=' + r.results.filter((x) => x.ok).length)
          })
          .catch((e: unknown) => {
            const cur = runs.get(pk) ?? { startedAt: new Date().toISOString() }
            runs.set(pk, { ...cur, finishedAt: new Date().toISOString(), error: e instanceof Error ? e.message : String(e) })
            deps.log('run crashed: ' + (e instanceof Error ? e.message : String(e)))
          })
        // count = 面板要显示的"每波最多几个"（生效并发）；explicit 时就是调用方给的硬上限
        return sendJson(res, 200, {
          ok: true,
          started: true,
          count: explicit ? count : writeSlots,
          auto: !explicit,
          ...(scoped ? { scoped: true, scopeCount: scopeIds.length } : {}),
        })
      },
    },
    /**
     * 暂停派工（v0.45.17，老板：开工时能不能有暂停）：**跑完手头这一波就停**，不打断在飞子代理。
     *
     * 与「中止」的分工（别合并成一颗按钮）：
     *  - 中止 `/abort`：向在飞子代理发 interrupt，本轮立刻结束，没跑完的退回待生成；
     *  - 暂停 `/pause`：只置标记，driver 在波与波之间看到就不再派下一波；已派出去的照常跑完、正常结算。
     * 恢复 = 再点「开工」（runWave 开头会清掉这颗标记）。
     */
    /**
     * GET /slots（2026-11-24，老板：池子配置挪到首页）：一次给出**所有项目**的三槽 + 插件默认值。
     *
     * 数据仍是项目级（`<项目>/.plan-board/slots.json`）；首页「池子」弹窗拿它预填，
     * 保存仍逐项目走 `POST /slots`。返回的是**生效值**（插件默认 + 项目覆盖）。
     */
    {
      match: (method, sub) => method === 'GET' && sub === '/slots',
      run: async (req, res, u) => {
        const base = deps.driver.slots ?? { write: 8, review: 2, host: 16 }
        const defaults = { write: base.write, review: base.review, host: base.host ?? 16 }
        const projects = listDialogs(deps.dialogsRoot, deps.stateDir, deps.workspaces)
          .map((d) => ({ dir: d.dir, name: d.name, slots: slotsOf(d.dir, deps.driver) }))
        return sendJson(res, 200, { ok: true, defaults, projects })
      },
    },
    /** V1.0：首页「池子」配置（三槽）；null = 回到插件配置。 */
    {
      match: (method, sub) => method === 'POST' && sub === '/slots',
      run: async (req, res, u) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const project = targetOf(body)
        if (project === '') return sendErr(res, 400, '需要 dialog（对话目录绝对路径）')
        if (!existsSync(join(project, '.plan-board'))) return sendErr(res, 404, '这个目录不是项目（没有 .plan-board）')
        const raw = body.slots
        if (raw == null || typeof raw !== 'object') return sendErr(res, 400, '需要 slots（write/review/host）')
        const patch: Partial<Record<'write' | 'review' | 'host', number | null>> = {}
        for (const key of ['write', 'review', 'host'] as const) {
          if (!(key in (raw as Record<string, unknown>))) continue
          const v = (raw as Record<string, unknown>)[key]
          if (v == null || v === '') { patch[key] = null; continue }
          const n = Number(v)
          if (!Number.isFinite(n) || n < 1 || n > 64) return sendErr(res, 400, key + ' 必须是 1–64 的整数')
          patch[key] = Math.trunc(n)
        }
        if (Object.keys(patch).length === 0) return sendErr(res, 400, '没有可改的槽位')
        try {
          writeSlotsConf(project, patch)
        } catch (e) {
          return sendErr(res, 400, e instanceof Error ? e.message : String(e))
        }
        const eff = slotsOf(project, deps.driver)
        appendEvent(project, { kind: 'slots_update', slots: eff })
        invalidateStateSnapshot(project)
        return sendJson(res, 200, { ok: true, slots: eff })
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/pause',
      run: async (req, res, u) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const project = targetOf(body)
        if (project === '') return sendErr(res, 400, '需要 project（项目根绝对路径）')
        if (!isRunning(project)) return sendErr(res, 409, '当前没有在跑的一轮')
        if (requestPause(project)) {
          appendEvent(project, { kind: 'pause_requested', note: '跑完当前这一波就停' })
        }
        invalidateStateSnapshot(project)
        return sendJson(res, 200, { ok: true, pausing: true })
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/unit/run',
      run: async (req, res, u) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const project = targetOf(body)
        if (project === '') return sendErr(res, 400, '需要 dialog（对话目录绝对路径）')
        const id = typeof body.id === 'string' ? body.id : ''
        // R10：支持 ids 批量（工具条「重试阻塞 N」一次把多个阻塞节点清回待写并派工）；
        // id 单节口径原样保留（详情栏主按钮 / 旧测试都用它）。
        const idsBody = Array.isArray(body.ids) ? body.ids.map((x) => String(x ?? '').trim()) : []
        const wanted = [...new Set([...(id !== '' ? [id] : []), ...idsBody])].filter((x) => x !== '')
        if (wanted.length === 0) return sendErr(res, 400, '需要 id 或 ids（单元 id）')
        if (isAbortRequested(project)) return sendErr(res, 409, '当前正在中止，暂不派工')
        const drv = driverWithRunOptions(project, deps.driver)
        // 同步判定"这些节现在能不能派"：不要把错误拖到异步轮询里（前端点了没反应最难受）
        const skipped: Array<{ id: string; reason: string }> = []
        const eligible: string[] = []
        let hasScript = false
        try {
          const probe = load(project).board
          // F-15：全量排程（不按 slots.write 截断）且不再要求 card 非空；解封 blocked 前验类型与依赖
          const stateIds = allDispatchIds(probe, drv, new Date().toISOString())
          const scriptSet = new Set(stateIds.script)
          const readySet = new Set([...stateIds.generate, ...stateIds.script])
          for (const want of wanted) {
            const target = probe.nodes.find((n) => n.id === want)
            if (target == null) {
              skipped.push({ id: want, reason: '节点不存在' })
              continue
            }
            if (isUnitBusy(project, want)) {
              skipped.push({ id: want, reason: '已在生成中' })
              continue
            }
            // R2-P1-1：form + fixed+cmd 双写节点 —— 表单优先，脚本池不接它。
            // 不早退的话它会掉进 409"当前不可派工"，人看不出该走表单。
            if (isFormUnit(target)) {
              if (wanted.length === 1) return sendErr(res, 400, '表单节点请走表单填写（/unit/form）：' + want)
              skipped.push({ id: want, reason: '表单节点请走表单填写（/unit/form）' })
              continue
            }
            // R9/F-15：ready 或可解封的 blocked（验任务类型/可派池/产物路径/依赖已了结）才放行
            if (readySet.has(want) || canUnblockForDispatch(probe, target)) {
              eligible.push(want)
              if (scriptSet.has(want) || isScriptedUnit(target)) hasScript = true
            } else {
              skipped.push({ id: want, reason: '已完成 / 依赖未满足 / 人审形态 / 缺产物路径' })
            }
          }
          if (eligible.length === 0) {
            return sendErr(res, 409,
              '指定单元当前不可派工：' + skipped.map((s) => s.id + '（' + s.reason + '）').join('；'),
              { skipped })
          }
        } catch (e) {
          const code = (e as { code?: string }).code
          return sendErr(res, code === 'BOARD_NOT_FOUND' ? 404 : 500, e instanceof Error ? e.message : String(e))
        }
        const pk = projectKey(project)
        // 空槽并发派：脚本节点不占写手槽，或当前写手池/宿主有空槽时立即并发启动；满槽则自动排队续跑
        if (hasScript || hasWriteCapacity(project, drv)) {
          runs.set(pk, { startedAt: new Date().toISOString() })
          // 立即返回，前端轮询 /state；count 至少给到批量个数，否则生成池容量会把后面的截掉
          void runWave(project, Math.max(1, eligible.length), drv, eligible)
            .then((r) => {
              const cur = runs.get(pk) ?? { startedAt: new Date().toISOString() }
              runs.set(pk, { ...cur, runId: r.runId, finishedAt: new Date().toISOString(), result: r, error: r.error })
              deps.log('unit run done ' + r.runId + ' ids=' + eligible.join(',') + ' ok=' + (r.results[0]?.ok ?? false))
            })
            .catch((e: unknown) => {
              const cur = runs.get(pk) ?? { startedAt: new Date().toISOString() }
              runs.set(pk, { ...cur, finishedAt: new Date().toISOString(), error: e instanceof Error ? e.message : String(e) })
              deps.log('unit run crashed ids=' + eligible.join(',') + ': ' + (e instanceof Error ? e.message : String(e)))
            })
          return sendJson(res, 200, { ok: true, started: true, queued: false, id: eligible[0], ids: eligible, units: eligible, skipped })
        }
        enqueuePendingUnits(project, eligible, drv)
        return sendJson(res, 200, { ok: true, started: true, queued: true, id: eligible[0], ids: eligible, units: eligible, skipped })
      },
    },
    /**
     * B2：重试一个 blocked 单元（`blocked` → `planned`，attempts **保持**）。
     * 脚本段 attempts 用尽后是 blocked；人想再给一次机会时不用手改板子。
     * 只动 blocked：doing 请用中止、done 请用重生成，其它状态返回 409 说清原因。
     */
    {
      match: (method, sub) => method === 'POST' && sub === '/unit/retry',
      run: async (req, res, u) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const project = targetOf(body)
        if (project === '') return sendErr(res, 400, '需要 dialog（对话目录绝对路径）')
        const id = typeof body.id === 'string' ? body.id : ''
        if (id === '') return sendErr(res, 400, '需要 id（单元 id）')
        return await withLock(project, () => {
          let loaded
          try { loaded = load(project) } catch (e) {
            const code = (e as { code?: string }).code
            return sendErr(res, code === 'BOARD_NOT_FOUND' ? 404 : 500, e instanceof Error ? e.message : String(e))
          }
          if (loaded.errors.length > 0) return sendErr(res, 409, '节点表校验未通过，先修这些再重试：', { errors: loaded.errors })
          const node = loaded.board.nodes.find((n) => n.id === id)
          if (node == null) return sendErr(res, 404, '节点不存在：' + id)
          if (node.type !== 'task') return sendErr(res, 400, '模块不是可派工单元：' + id)
          if (node.status !== 'blocked') return sendErr(res, 409, '只有阻塞（blocked）的单元能重试，' + id + ' 当前是 ' + node.status)
          node.status = 'planned'
          node.phase = 'rework'
          node.owner = null
          node.lease = null
          if (!hasFreezeEvidence(node)) delete node.baseline
          node.updatedAt = new Date().toISOString()
          const saved = save(project, loaded.board, { actor: 'human:retry' })
          clearUnitAlert(project, id)
          appendEvent(project, { kind: 'board_edit', id, fields: ['status'], note: '重试（blocked → planned）', version: saved.version })
          return sendJson(res, 200, { ok: true, id, status: node.status, attempts: node.attempts ?? 0 })
        })
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/abort',
      run: async (req, res, u) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const project = targetOf(body)
        if (project === '') return sendErr(res, 400, '需要 dialog（对话目录绝对路径）')
        const r = await abortWave(project, deps.driver)
        if (!r.ok) return sendErr(res, 409, r.error ?? '没有可中止的一轮')
        appendEvent(project, { kind: 'abort', units: r.units })
        return sendJson(res, 200, { ok: true, aborted: r.aborted, units: r.units })
      },
    },
    /** V1.0：手动重试一次审稿（skipped / error 的节点）。 */
    {
      match: (method, sub) => method === 'POST' && sub === '/unit/review',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const project = targetOf(body)
        const id = typeof body.id === 'string' ? body.id.trim() : ''
        const r = await reviewProjectUnit(deps.driver, project, id)
        if (!r.ok) return sendErr(res, r.code, r.error)
        return sendJson(res, 200, { ok: true, id: r.id })
      },
    },
    /** V1.0：只中止单个节点（写手 + 它的审稿），同一轮其它节点照跑。 */
    {
      match: (method, sub) => method === 'POST' && sub === '/unit/abort',
      run: async (req, res, u) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const project = targetOf(body)
        if (project === '') return sendErr(res, 400, '需要 dialog（对话目录绝对路径）')
        const id = typeof body.id === 'string' ? body.id.trim() : ''
        if (id === '') return sendErr(res, 400, '需要 id（要中止的节点）')
        const r = await abortUnit(project, id, deps.driver)
        if (!r.ok) return sendErr(res, 409, r.error ?? '这一节没在跑')
        appendEvent(project, { kind: 'abort_unit', id })
        return sendJson(res, 200, { ok: true, id, aborted: r.aborted, ...(r.error != null ? { warning: r.error } : {}) })
      },
    },
    {
      match: (method, sub) => method === 'GET' && sub === '/log',
      run: async (req, res, u) => {
        const project = projectOf(u)
        if (project === '') return sendErr(res, 400, '需要 dialog 查询参数（对话目录绝对路径）')
        const view = u.searchParams.get('view') === 'events' ? 'events' : 'units'
        const offset = Math.max(0, Number(u.searchParams.get('offset') ?? 0) || 0)
        // v0.17.9：面板不再分页，允许一次取回（上限 5000 条；offset/limit 仍保留给老客户端）
        const limit = Math.max(1, Math.min(5000, Number(u.searchParams.get('limit') ?? 20) || 20))
        const includeNoise = u.searchParams.get('noise') === '1'
        let loaded
        try {
          loaded = load(project)
        } catch (e) {
          const code = (e as { code?: string }).code
          return sendErr(res, code === 'BOARD_NOT_FOUND' ? 404 : 500, e instanceof Error ? e.message : String(e))
        }
        if (loaded.errors.length > 0) return sendErr(res, 409, '节点表校验未通过：', { errors: loaded.errors })
        const events = readAllEvents(project) as RawEvent[]
        const byId = new Map(loaded.board.nodes.map((n) => [n.id, n]))
        const isDeliverable = (n: { id: string; parent?: string | null; deliverable?: boolean }): boolean => {
          const seen = new Set<string>()
          let cur: { id: string; parent?: string | null; deliverable?: boolean } | undefined = n
          while (cur != null && !seen.has(cur.id)) {
            if (cur.deliverable === true || cur.id === 'm_deliverables') return true
            seen.add(cur.id)
            cur = cur.parent != null && cur.parent !== '' ? byId.get(cur.parent) : undefined
          }
          return false
        }
        const logNodes = loaded.board.nodes.filter((n) => !isDeliverable(n))
        const units = buildUnitLogs(logNodes as never, events, { stageOf: (n) => displayStage(n as never) })
        const summary = summarize(units)
        const titleOf = (id: string): string => loaded.board.nodes.find((n) => n.id === id)?.title ?? ''
        if (view === 'units') {
          return sendJson(res, 200, { ok: true, view, total: units.length, offset, limit, summary, units: units.slice(offset, offset + limit) })
        }
        const logs = buildEventLogs(events, { includeNoise, titleOf })
        return sendJson(res, 200, { ok: true, view, total: logs.length, offset, limit, summary, events: logs.slice(offset, offset + limit) })
      },
    },
    {
      match: (method, sub) => method === 'GET' && sub === '/runs',
      run: async (req, res, u) => {
        const project = projectOf(u)
        if (project === '') return sendErr(res, 400, '需要 dialog 查询参数（对话目录绝对路径）')
        const limit = Math.max(1, Math.min(200, Number(u.searchParams.get('limit') ?? 50) || 50))
        return sendJson(res, 200, { ok: true, runs: tailRuns(project, limit) })
      },
    },
    /*
     * v0.37.0（P2 对话背景）：
     *  - POST /chat/session：面板把"当前这轮对话的 sessionId"记到 `.plan-board/workbench.json`，
     *    派工时据此读聊天记录摘「对话背景」。只记最近一次，不累积。
     *  - POST /unit/chatctx：节点级开关（缺省开；显式 false 才不带）。
     */
    {
      match: (method, sub) => method === 'POST' && sub === '/chat/session',
      run: async (req, res, u) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const project = targetOf(body)
        const sessionId = typeof body.sessionId === 'string' ? body.sessionId.trim() : ''
        if (project === '') return sendErr(res, 400, '需要 dialog（对话目录绝对路径）')
        if (sessionId === '') return sendErr(res, 400, '需要 sessionId')
        if (!isSafeSessionId(sessionId)) return sendErr(res, 400, 'sessionId 含非法路径字符：' + sessionId)
        if (!existsSync(project)) return sendErr(res, 404, '项目目录不存在：' + project)
        const dir = join(project, '.plan-board')
        const file = join(dir, 'workbench.json')
        let cur: Record<string, unknown> = {}
        try {
          const raw: unknown = JSON.parse(readFileSync(file, 'utf8'))
          if (raw != null && typeof raw === 'object' && !Array.isArray(raw)) cur = raw as Record<string, unknown>
        } catch { /* 还没有这个文件（没开过工）或内容坏了：重建一份 */ }
        if (cur.chatSessionId === sessionId) return sendJson(res, 200, { ok: true, unchanged: true })
        cur.chatSessionId = sessionId
        try {
          mkdirSync(dir, { recursive: true })
          writeFileAtomic(file, JSON.stringify(cur, null, 2), 'utf8')
        } catch (e) {
          return sendErr(res, 500, '写 workbench.json 失败：' + errText(e))
        }
        return sendJson(res, 200, { ok: true })
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/unit/chatctx',
      run: async (req, res, u) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const project = targetOf(body)
        const id = typeof body.id === 'string' ? body.id : ''
        const on = body.on !== false
        if (project === '') return sendErr(res, 400, '需要 dialog（对话目录绝对路径）')
        if (id === '') return sendErr(res, 400, '需要 id（节点 id）')
        return await withLock(project, () => {
          const loaded = load(project)
          if (loaded.errors.length > 0) return sendErr(res, 409, '节点表校验未通过，先修这些再改：', { errors: loaded.errors })
          const node = loaded.board.nodes.find((x) => x.id === id)
          if (node == null) return sendErr(res, 404, '节点不存在：' + id)
          if (node.type !== 'task') return sendErr(res, 400, '模块没有派工开关：' + id)
          if ((node.chatCtx !== false) === on) return sendJson(res, 200, { ok: true, unchanged: true })
          node.chatCtx = on
          node.updatedAt = new Date().toISOString()
          try {
            save(project, loaded.board, { actor: 'human:chatctx' })
          } catch (e) {
            return sendErr(res, 500, '板子保存失败：' + errText(e))
          }
          appendEvent(project, { kind: 'unit_chatctx', id, on })
          return sendJson(res, 200, { ok: true })
        })
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/unit/sign',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const project = targetOf(body)
        const ids = Array.isArray(body.ids) ? (body.ids as unknown[]).map(String).filter((x) => x !== '') : []
        const note = typeof body.note === 'string' ? body.note : ''
        const by = typeof body.by === 'string' && body.by.trim() !== '' ? body.by.trim() : 'human'
        const r = await signProjectUnits(project, ids, { note, by })
        if (!r.ok) return sendErr(res, r.code, r.error, r.extra)
        return sendJson(res, 200, { ok: true, signed: r.signed, skipped: r.skipped })
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/unit/reject',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const project = targetOf(body)
        const ids = Array.isArray(body.ids) ? (body.ids as unknown[]).map(String).filter((x) => x !== '') : []
        const reasons = Array.isArray(body.reasons) ? (body.reasons as unknown[]).map(String).filter((x) => x.trim() !== '') : []
        const r = await rejectProjectUnits(deps, runs, project, ids, reasons, {
          regen: body.regen === true,
          autoRun: body.autoRun === true,
        })
        if (!r.ok) return sendErr(res, r.code, r.error, r.extra)
        return sendJson(res, 200, {
          ok: true,
          rejected: r.rejected,
          skipped: r.skipped,
          carried: r.carried,
          autoRun: r.autoRun,
          queued: r.queued,
        })
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/unit/reclaim',
      run: async (req, res, u) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const project = targetOf(body)
        if (project === '') return sendErr(res, 400, '需要 dialog（对话目录绝对路径）')
        return await withLock(project, () => {
          const loaded = load(project)
          if (loaded.errors.length > 0) return sendErr(res, 409, '节点表校验未通过，先修这些再回收：', { errors: loaded.errors })
          // 正在跑的不碰：回收只清"没人管"的占用，要停下来用 /abort
          const liveIds = inflight(project).map((x) => x.id)
          const r = reclaimUnits(loaded.board, { liveIds })
          if (r.changed.length > 0) {
            save(project, loaded.board, { actor: 'human:reclaim' })
            for (const id of r.changed) clearUnitAlert(project, id)
          }
          appendEvent(project, { kind: 'lease_reclaim', ids: r.changed, skipped: r.skipped, by: 'human' })
          return sendJson(res, 200, { ok: true, reclaimed: r.changed, skipped: r.skipped })
        })
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/fill',
      run: async (req, res, u) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const project = targetOf(body)
        if (project === '') return sendErr(res, 400, '需要 project（项目根绝对路径）')
        const pattern = typeof body.pattern === 'string' && body.pattern.trim() !== '' ? body.pattern.trim() : DEFAULT_PATTERN
        const apply = body.apply === true
        return await withLock(project, () => {
          const loaded = load(project)
          if (loaded.errors.length > 0) return sendErr(res, 409, '当前节点表校验未通过，先修这些再补：', { errors: loaded.errors })
          // v0.45.2：卡只对正文节（s###）是必需的；q12 这类生成的工序节点没有节卡，
          // 不能算“待补全”（补也补不出卡，还会把它误标人审）。
          const todo = activeUnits(loaded.board).filter((n) => (n.output ?? '') === ''
            || ((n.card ?? '') === '' && /^s\d+$/.test(n.id)))
          const preview = todo.slice(0, 8).map((n) => ({
            id: n.id,
            title: n.title,
            output: (n.output ?? '') !== '' ? n.output : pattern.split('{id}').join(n.id).split('{title}').join(n.title).split('{seq}').join(/^s(\d+)$/.exec(n.id)?.[1] ?? ''),
            card: (n.card ?? '') !== '' ? n.card : (/^s\d+$/.test(n.id) ? n.title : ''),
          }))
          if (!apply) {
            return sendJson(res, 200, { ok: true, applied: false, pattern, needFill: todo.length, preview })
          }
          const r = fillArtifacts(loaded.board, pattern)
          const saved = save(project, loaded.board, { actor: 'solution:fill' })
          deps.log('fill ' + project + ' → output+' + r.filled + ' card+' + r.cards + ' v' + saved.version)
          return sendJson(res, 200, {
            ok: true, applied: true, pattern, filled: r.filled, cards: r.cards, human: r.human,
            skipped: r.skipped, version: saved.version, preview,
          })
        })
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/migrate',
      run: async (req, res, u) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const project = targetOf(body)
        if (project === '') return sendErr(res, 400, '需要 project（项目根绝对路径）')
        const apply = body.apply === true
        return await withLock(project, () => {
          const loaded = load(project)
          if (loaded.errors.length > 0) {
            return sendErr(res, 409, '迁移前校验未通过，已中止', { errors: loaded.errors })
          }
          if (!apply) {
            return sendJson(res, 200, {
              ok: true, project, applied: false, from: loaded.from, to: 2,
              needsMigration: loaded.needsMigration, warnings: loaded.warnings,
              stats: { nodes: loaded.board.nodes.length },
            })
          }
          const r = save(project, loaded.board, { backupFrom: loaded.from, actor: 'solution:migrate' })
          deps.log('migrated ' + project + ' → v' + r.version + (r.backedUp == null ? '' : ' (backup: ' + r.backedUp + ')'))
          return sendJson(res, 200, {
            ok: true, project, applied: true, version: r.version, digest: r.digest.slice(0, 12),
            backedUp: r.backedUp, warnings: loaded.warnings, bytes: r.bytes,
          })
        })
      },
    },
    /**
     * lock 迁移（v0.23.0 C 批，设计 §2.3）：给旧板补 `lock`，并在**同一次 save** 里退役
     * `preset.baseNodes`（98,548 B，全仓 0 读方）。
     *
     * 不自动跑：只做 API/脚本，批量/离线由 `scripts/lock-migrate.mjs` 点名调用。
     * 幂等：已有 lock 且内容指纹相同 → `unchanged:true`，0 写入、不升 version。
     */
    {
      match: (method, sub) => method === 'POST' && sub === '/unit/polish',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨源请求被拒绝')
        if (deps.driver == null) return sendErr(res, 501, '当前环境未启用 AI 子代理驱动，无法执行润色')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const project = targetOf(body)
        if (project === '') return sendErr(res, 400, '缺少项目路径 dialog')
        const text = typeof body.text === 'string' ? body.text.trim() : ''
        if (text === '') return sendErr(res, 400, '待润色文本不能为空')
        if (text.length > 12_000) return sendErr(res, 400, '单次润色文本过长（上限 12000 字）')
        const mode = body.mode === 'concise' || body.mode === 'formal' ? body.mode : 'polish'
        const modeHint = mode === 'concise'
          ? '请在保留全部关键数据、技术指标与核心结论的前提下精简压缩表达，去除冗余重复。'
          : mode === 'formal'
            ? '请将文字改写为更加严谨、规范的工程设计/可研初设书面语，逻辑清晰、用词准确。'
            : '请对文字进行流畅度、逻辑与专业表达润色，修正语病与生硬措辞，不改变原有技术数据与核心口径。'
        const t0 = Date.now()
        const board = load(project).board
        const drv = driverWithRunOptions(project, deps.driver)

        // Prompt 189：优先走宿主 ctx.llm.prepareCall/stream 极速直连
        const quick = await runQuickLlmText(drv, {
          system: POLISH_QUICK_SYSTEM,
          prompt: buildQuickPolishPrompt(text, modeHint),
          maxTokens: Math.min(8192, Math.max(1024, text.length * 2)),
          timeoutMs: 30_000,
          billing: {
            stateDir: deps.stateDir,
            category: 'polish',
            project,
            projectName: board.plan.name || undefined,
            label: '选段润色（' + mode + '）',
          },
        })
        if (quick.ok) {
          deps.log(`unit/polish done channel=quickllm durationMs=${quick.durationMs} mode=${mode}`)
          deps.driver.log?.('unit/polish done', { channel: 'quickllm', durationMs: quick.durationMs, mode, model: quick.model })
          return sendJson(res, 200, { ok: true, text: stripPolishFences(quick.text), channel: 'quickllm' })
        }

        const r = await runScopedSubagent(project, board, drv, {
          label: 'ai-polish',
          readOnly: true,
          prompt: buildPolishPrompt(text, modeHint),
          outputSchema: POLISH_OUTPUT_SCHEMA as unknown as Record<string, unknown>,
          timeoutMs: 45_000,
        })
        recordSubagentBillingAsync(deps, {
          childId: r.childId,
          category: 'polish',
          project,
          projectName: board.plan.name || undefined,
          label: '选段润色（' + mode + '）',
        })
        const structuredText = r.structured != null && typeof r.structured === 'object' && !Array.isArray(r.structured)
          && typeof (r.structured as Record<string, unknown>).text === 'string'
          ? String((r.structured as Record<string, unknown>).text)
          : ''
        const rawText = structuredText.trim() !== '' ? structuredText : (extractSubagentText(r) ?? '')
        if (!r.ok || rawText.trim() === '') {
          if (r.ok) {
            deps.log('unit/polish empty result: keys=' + Object.keys(r as unknown as Record<string, unknown>).join(','))
          }
          return sendErr(res, 502, r.error ?? 'AI 润色未返回有效内容')
        }
        const durationMs = Date.now() - t0
        deps.log(`unit/polish done channel=subagent durationMs=${durationMs} mode=${mode} fallback=${quick.reason}`)
        deps.driver.log?.('unit/polish done', { channel: 'subagent', durationMs, mode, fallbackReason: quick.reason })
        return sendJson(res, 200, { ok: true, text: stripPolishFences(rawText), channel: 'subagent' })
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/lock/migrate',
      run: async (req, res, u) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const project = targetOf(body)
        if (project === '') return sendErr(res, 400, '需要 dialog（对话目录绝对路径）')
        const dryRun = body.dryRun === true
        const manifestArg = typeof body.manifestPath === 'string' ? body.manifestPath.trim() : ''
        const presetArg = typeof body.presetPath === 'string' ? body.presetPath.trim() : ''
        const scenarioArg = typeof body.scenario === 'string' ? body.scenario.trim() : ''
        return await withLock(project, () => {
          let loaded
          try { loaded = load(project) } catch (e) {
            const code = (e as { code?: string }).code
            return sendErr(res, code === 'BOARD_NOT_FOUND' ? 404 : 500, e instanceof Error ? e.message : String(e))
          }
          if (loaded.errors.length > 0) {
            return sendErr(res, 409, '节点表校验未通过，先修这些再迁移 lock：', { errors: loaded.errors })
          }
          const board = loaded.board
          const { scenario, why } = scenarioForLock(deps, board, scenarioArg)
          // 没有场景也能迁：显式给 manifestPath 就够（历史板可能连 scenario 都没有）
          if (scenario == null && manifestArg === '') {
            return sendErr(res, 400, '找不到板子绑定的场景：' + why + '；可用 body.scenario 指定场景，或直接给 manifestPath')
          }
          const found = locateManifest(manifestArg, scenario?.dir ?? '', project)
          if (found == null) {
            const want = manifestArg !== '' ? manifestArg : join(scenario?.dir ?? '', 'nodes.manifest.json')
            return sendErr(res, 400, '找不到节点库清单（nodes.manifest.json）：' + want + '；可用 body.manifestPath 显式指定')
          }
          const read = readLibraryManifest(found.file)
          if (read.manifest == null) {
            return sendErr(res, 400, '节点库清单读不出来：' + found.file + '：' + read.error)
          }
          attachBindings(read.manifest, scenario)
          const manifestPath = logicalManifestPath(found.file, scenario?.dir ?? '')
          let existing: Lock | null = null
          if (board.lock != null) {
            try { existing = parseLock(board.lock, '板子的 lock') } catch (e) {
              return sendErr(res, 409, '板子已有 lock 但形状不合法，先人工处理再迁移：' + errText(e))
            }
            // 已经有框架级 lock 的板不再按 preset 迁移：那是"更新预设"（D 批）的事，
            // 覆盖会把它降回 preset 级，D 之后按 derivedFrom 映射就找不到锚点了。
            if (existing.framework.kind !== 'preset') {
              return sendErr(res, 409, '板子的 lock 已是「' + existing.framework.kind + '」级（'
                + existing.framework.name + '@' + existing.framework.version + '），不再按 preset 迁移')
            }
          }
          const presetFile = presetFileOf(scenario, board, presetArg, project)
          const built = lockFromBoard(board, read.manifest, {
            presetPath: presetFile,
            manifestPath,
            writtenBy: 'solution:lock_migrate',
          })
          // 幂等：lock 内容指纹相同（writtenAt/writtenBy 已排除）→ 0 写入、不升 version
          if (existing != null && lockSha1(existing) === lockSha1(built.lock)) {
            return sendJson(res, 200, {
              ok: true, unchanged: true, dryRun, lock: existing,
              warnings: built.warnings, version: board.version,
              manifest: manifestPath, preset: presetFile,
            })
          }
          if (dryRun) {
            return sendJson(res, 200, {
              ok: true, unchanged: false, dryRun: true, lock: built.lock,
              warnings: built.warnings, version: board.version,
              manifest: manifestPath, preset: presetFile,
            })
          }
          board.lock = built.lock
          // 退役 baseNodes：只删这一个键，preset 的 name/version/appliedAt 不动
          let removedBaseNodes = false
          const presetRaw = board.preset
          if (presetRaw != null && typeof presetRaw === 'object' && !Array.isArray(presetRaw) && 'baseNodes' in presetRaw) {
            delete (presetRaw as Record<string, unknown>).baseNodes
            removedBaseNodes = true
          }
          let saved
          try { saved = save(project, board, { actor: 'human:lock_migrate' }) } catch (e) {
            const errs = (e as { errors?: unknown }).errors
            return sendErr(res, 409, '写入 lock 后节点表校验未通过，未写入：' + errText(e),
              Array.isArray(errs) ? { errors: errs } : {})
          }
          appendEvent(project, {
            kind: 'board_edit', mode: 'lock-migrate', version: saved.version,
            lock: lockSha1(built.lock), nodes: Object.keys(built.lock.nodes).length,
            canceled: built.lock.canceled, removedBaseNodes, warnings: built.warnings.length,
          })
          deps.log('lock migrate ' + project + ' → v' + String(saved.version)
            + ' nodes=' + String(Object.keys(built.lock.nodes).length)
            + ' canceled=' + String(built.lock.canceled.length)
            + (removedBaseNodes ? ' baseNodes-removed' : ''))
          return sendJson(res, 200, {
            ok: true, unchanged: false, dryRun: false, lock: built.lock,
            warnings: built.warnings, version: saved.version,
            digest: saved.digest.slice(0, 12), bytes: saved.bytes,
            manifest: manifestPath, preset: presetFile, removedBaseNodes,
          })
        })
      },
    },
  ]
}
