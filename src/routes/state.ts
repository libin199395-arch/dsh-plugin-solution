/**
 * /state 路由（从 routes.ts 搬出，纯搬运：字段、状态码、文案、副作用顺序均未改）。
 *
 * 用法：mountRoutes 里构造一次 stateCtx，然后在原位置分派：
 *   if (req.method === 'GET' && sub === '/state') return handleState(stateCtx, res, u)
 */
import { existsSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { projectKey } from '../artifact.js'
import {
  applyCardModes,
  displayStage,
  formatMissingPromptConfigWarning,
  hasInlinePromptConfig,
  isDeliverableNode,
  isScriptedUnit,
  scriptedUnits,
  type Board,
  type Unit,
} from '../schema.js'
import { eventsFile, hasProjectDiskPromptConfig, load, readSessions, sessionsFile, tailEvents } from '../store.js'
import {
  concurrencyOf, dispatchableCount, driverWithRunOptions, getProjectAnomalyCount, getUnitAlert,
  getUnitLiveProgress, isRunning, isStaleRunningReview, liveStampOf, recoverStaleReviews,
  stateDispatchIds, unitTimeoutMsOf, type DriverDeps,
} from '../driver.js'
import { formatLivePhase } from '../session-diag.js'
import { isPauseRequested } from '../control.js'
import { projectScriptPath } from '../scriptrunner.js'
import { resolveBoardScenario, type Scenario } from '../scenario.js'
import { cardDirAbs, figureCardDirAbs } from '../packet.js'
import { handlerOf } from '../gatelogic.js'
import { INSTRUCTION_DIR_REL, instructionPath } from '../instruction.js'
import { libraryTemplateOf, openLibraryWithFallback } from '../libview.js'
import { finalMaterialsOf, libraryMeta, resolveMaterials, versionOf } from '../materials.js'
import { buildInfo as readBuildInfo } from '../buildinfo.js'
import {
  resolveExternalDeps,
  toExternalDepResolvedView,
  type ExternalBoardCache,
} from '../externaldeps.js'
import { headingNumbersOf } from '../outline.js'
import { projectOf, resolveBoardFrameworkFile, sendErr, stampDocHidden, type AssembleState, type Res, type RunState } from './shared.js'

export interface StateCtx {
  stateDir: string
  scenarioRoots: string[]
  driver: DriverDeps
  runs: ReadonlyMap<string, RunState>
  assembles: ReadonlyMap<string, AssembleState>
  /** 登记「最近项目」（定义仍在 routes.ts，随 deps 一起注入，避免再搬一次写盘逻辑） */
  rememberProject: (stateDir: string, project: string, name: string) => void
}

/**
 * 「节点配置」（本节内容要求）是否比当前产物新（v0.33.2）。
 *
 * 为什么用 mtime 而不是加字段：`/unit/instruction` 有意不动板子（它不是板子数据），
 * 加 `cfgStale` 就得在保存时写 board、还要在归档时清，两处都得改；而"配置文件比产物版本新"
 * 本身就是这件事的定义，读时算一次最省事。
 *
 * 只在 done + 有产物版本时才可能为 true；文件不存在（没自定义过）恒为 false。
 */
function configNewerThanArtifact(project: string, n: Unit): boolean {
  if (n.type !== 'task' || n.status !== 'done') return false
  const at = n.outputVersion?.at ?? ''
  if (at === '') return false
  const atMs = new Date(at).getTime()
  for (const p of [instructionPath(project, n.id), projectScriptPath(project, n.id)]) {
    if (p === '') continue
    try {
      if (existsSync(p) && statSync(p).mtimeMs > atMs) return true
    } catch { /* ignore */ }
  }
  return false
}


function readAnchor(project: string): string {
  try {
    const f = join(project, '.plan-board', 'workbench.json')
    if (!existsSync(f)) return ''
    const o = JSON.parse(readFileSync(f, 'utf8')) as { anchorSessionId?: unknown }
    return typeof o.anchorSessionId === 'string' ? o.anchorSessionId : ''
  } catch { return '' }
}

/**
 * T-24（2026-11-17）：/state 响应 5 秒内存快照。
 *
 * 面板 2.5 秒轮询一次，每次都 load + migrate + lint + 素材 stat + 事件 tail；板子到 245KB 时纯属白烧 CPU。
 * 键里带**板子文件的 mtime+size** —— 任何写操作都会改它，所以"写完立刻看到新数据"不受缓存影响；
 * 运行态与最近合稿的完成时刻也进键（这些变了才有新信息）。
 * 命中且未过 TTL 时直接回缓存的 JSON 字节，连序列化都省了。
 */
const SNAPSHOT_TTL_MS = 5000
const snapshots = new Map<string, { key: string; at: number; body: string; fwFile: string | null; fwFp: string; extFps?: ReadonlyArray<readonly [string, string]> }>()

function fileFp(file: string | null): string {
  if (file == null) return 'none'
  try {
    const st = statSync(file)
    return String(st.mtimeMs) + ':' + String(st.size)
  } catch {
    return 'missing'
  }
}

/** 主动清掉某项目的 /state 内存快照（供不改 plan.board.json 的写路由调用）。 */
export function invalidateStateSnapshot(project: string): void {
  if (project.trim() === '') return
  snapshots.delete(projectKey(project))
}

/** 清掉全部项目的 /state 内存快照（供场景框架保存 POST /scenario/save 后立即生效）。 */
export function invalidateAllStateSnapshots(): void {
  snapshots.clear()
}

export function handleState(ctx: StateCtx, res: Res, u: URL): void {
  const project = projectOf(u)
  if (project === '') return sendErr(res, 400, '需要 project 查询参数（项目根绝对路径）')
  const cacheKey = projectKey(project)
  // T-24：先用一次 stat 拼缓存键（比 load 便宜两个数量级），命中就直接回
  let fp = 'missing'
  try {
    const st = statSync(join(project, '.plan-board', 'plan.board.json'))
    fp = String(st.mtimeMs) + ':' + String(st.size)
  } catch { fp = 'missing' }
  // v0.33.2：节点配置（本节内容要求）不落板子，只写 `_源/内容源/指令/`。
  // 把那个目录的 mtime 也拼进缓存键，否则保存后最多 5 秒仍是旧快照（cfgNewer 要等 TTL 才出来）。
  let instrFp = 'none'
  try {
    const st = statSync(join(project, INSTRUCTION_DIR_REL))
    instrFp = String(st.mtimeMs)
  } catch { instrFp = 'none' }
  let slotsFp = 'none'
  try {
    const st = statSync(join(project, '.plan-board', 'slots.json'))
    slotsFp = String(st.mtimeMs) + ':' + String(st.size)
  } catch { slotsFp = 'none' }
  let sessFp = 'none'
  try {
    const st = statSync(sessionsFile(project))
    sessFp = String(st.mtimeMs) + ':' + String(st.size)
  } catch { sessFp = 'none' }
  let kbFp = 'none'
  try {
    const st = statSync(join(project, '_源', '知识绑定.json'))
    kbFp = String(st.mtimeMs) + ':' + String(st.size)
  } catch { kbFp = 'none' }
  const eventsFp = fileFp(eventsFile(project))
  const runOf = ctx.runs.get(cacheKey)
  const asmOf = ctx.assembles.get(cacheKey)
  const live = concurrencyOf(project, ctx.driver)
  const snapKey = [
    cacheKey, fp, instrFp, slotsFp, sessFp, kbFp, eventsFp,
    isRunning(project) ? '1' : '0',
    isPauseRequested(project) ? '1' : '0',
    String(live.writing) + ':' + String(live.reviewing),
    String(liveStampOf(project)),
    runOf?.runId ?? '', runOf?.finishedAt ?? '',
    asmOf?.startedAt ?? '', asmOf?.finishedAt ?? '',
  ].join('|')
  const cachedSnap = snapshots.get(cacheKey)
  if (
    cachedSnap != null
    && cachedSnap.key === snapKey
    && Date.now() - cachedSnap.at < SNAPSHOT_TTL_MS
    && fileFp(cachedSnap.fwFile) === cachedSnap.fwFp
    && (cachedSnap.extFps == null || cachedSnap.extFps.every(([f, expected]) => fileFp(f) === expected))
  ) {
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
    res.end(cachedSnap.body)
    return
  }
  let loaded
  try { loaded = load(project) } catch (e) {
    const code = (e as { code?: string }).code
    return sendErr(res, code === 'BOARD_NOT_FOUND' ? 404 : 500, e instanceof Error ? e.message : String(e))
  }
  const b: Board = loaded.board
  // 展示口径：问答/模板型不参与派工（只改内存，落盘在 driver 里做）
  let stateCardDir = ctx.driver.cardDir
  let stateFigureCardDir = ''
  let stateScenario: Scenario | null = null
  const sc = resolveBoardScenario(b, ctx.scenarioRoots)
  if (sc != null) {
    stateScenario = sc
    stateCardDir = cardDirAbs(sc)
    stateFigureCardDir = figureCardDirAbs(sc)
  }
  applyCardModes(b, stateCardDir, stateFigureCardDir)
  // 统一存量项目 doc:false 读时补齐，保证 /state.headingNums 与 Word 合稿目录编号 100% 一致
  stampDocHidden(b, stateScenario)
  ctx.rememberProject(ctx.stateDir, project, b.plan.name)
  const byId = new Map(b.nodes.map((n) => [n.id, n]))
  // 素材元数据（v0.16.0）：只读索引，不算 sha1 —— /state 每次轮询都走这条路，
  // 不能让 20MB 的 docx 每次都重算一遍。版本徽标/来源靠它。
  const titles = new Map(b.nodes.map((n) => [n.id, n.title]))
  const libMeta = libraryMeta(project, titles)
  /** 每个节点的定稿材料（copy 判据与面板勾选共用） */
  const finalsByUnit = new Map(b.nodes.map((n) => [n.id, finalMaterialsOf(project, n.id)]))
  // 老数据兜底：升级前已跑过 AI 审核但板子上未落 review.childId 的节点，读时从 sessions.ndjson 派生最近一条 review 会话 id（不改盘）
  let reviewChildByUnit: Map<string, string> | null = null
  const nowMs = Date.now()
  let hasStaleReview = false
  const reviewOf = (n: Unit): Unit['review'] => {
    const rv = n.review ?? null
    if (rv == null) return null
    const stale = isStaleRunningReview(project, n, nowMs)
    const base = stale
      ? (hasStaleReview = true, { ...rv, state: 'error' as const, reason: 'stale-recovered' as const })
      : rv
    if ((base.childId != null && base.childId !== '') || base.state === 'skipped') return base
    if (reviewChildByUnit == null) {
      reviewChildByUnit = new Map()
      for (const r of readSessions(project)) {
        if (r.role === 'review' && r.childId !== '') reviewChildByUnit.set(r.id, r.childId)
      }
    }
    const cid = reviewChildByUnit.get(n.id) ?? ''
    return cid !== '' ? { ...base, childId: cid } : base
  }
  const mainNodes = b.nodes.filter((n) => !isDeliverableNode(b.nodes, n))
  const taskNodes = mainNodes.filter((n) => n.type === 'task')
  // 对现代框架节点库项目按真实运行态精确核验写作配置（库模板 / 表单 / 固定模板 / 脚本 / 项目磁盘指令任一存在即零误报）
  let stateWarnings = [...loaded.warnings]
  if (b.lock?.framework?.kind === 'framework') {
    const stateLib = openLibraryWithFallback(stateScenario, ctx.scenarioRoots)
    const missingPromptUnits = taskNodes.filter(
      (n) => n.status !== 'done'
        && n.status !== 'canceled'
        && !hasInlinePromptConfig(n)
        && !hasProjectDiskPromptConfig(project, n.id)
        && libraryTemplateOf(stateLib, n.id).template == null,
    )
    stateWarnings = stateWarnings.filter((w) => !w.includes('未配置写作要求'))
    if (missingPromptUnits.length > 0) {
      stateWarnings.push(formatMissingPromptConfigWarning(missingPromptUnits))
    }
  }
  // 先按当前有效任务节点清理陈旧/已删/已正常 done 的非熔断瞬时告警，保证 stats.anomalyCount 与面板可见 liveAlert 100% 一致
  const anomalyCount = getProjectAnomalyCount(project, taskNodes)
  const extBoardCache: ExternalBoardCache = new Map()
  let hasUnresolvedExtDep = false
  const extWatchedFiles = new Map<string, string>()
  const units = taskNodes
    .map((n) => {
      const extDeps = Array.isArray(n.externalDeps) ? n.externalDeps : []
      const extResolved = extDeps.length > 0
        ? resolveExternalDeps(project, extDeps, {
          currentProject: project,
          dataRoot: ctx.driver.dataRoot,
          boardCache: extBoardCache,
        })
        : null
      if (extResolved != null) {
        for (const item of extResolved) {
          if (item.resolvedProjectDir === '' || item.status !== 'ready') {
            hasUnresolvedExtDep = true
          } else {
            const bFile = join(item.resolvedProjectDir, '.plan-board', 'plan.board.json')
            if (!extWatchedFiles.has(bFile)) extWatchedFiles.set(bFile, fileFp(bFile))
            for (const f of item.files) {
              if (f.abs !== '' && !extWatchedFiles.has(f.abs)) extWatchedFiles.set(f.abs, fileFp(f.abs))
            }
          }
        }
      }
      return {
      id: n.id, title: n.title, status: n.status, phase: n.phase ?? null, stage: displayStage(n),
      mode: n.mode ?? null, config: n.config ?? '', answer: n.answer ?? null,
      // 表单声明原样给面板（有它才显示「填写关键信息」按钮；没有=旧行为）
      form: n.form ?? null,
      owner: n.owner ?? null, attempts: n.attempts ?? 0, output: n.output ?? '', card: n.card ?? '',
      acceptance: n.acceptance ?? [], note: n.note ?? '',
      leaseAt: n.lease?.at ?? null, childId: n.childId ?? null,
      // Prompt 174：仅在运行中/存在告警时透出轻量 livePhase / liveAlert，不破坏既有 /state 普通节点字段集合
      ...(() => {
        const reviewRunning = n.review?.state === 'running' && !isStaleRunningReview(project, n, nowMs)
        const lp = (n.status === 'doing' || reviewRunning)
          ? getUnitLiveProgress(project, n.id, n.childId)
          : null
        const rawAlert = getUnitAlert(project, n.id, n.childId)
        const alert = rawAlert != null && (n.status === 'canceled' || (n.status === 'done' && !rawAlert.shouldAbort))
          ? null
          : rawAlert
        return {
          ...(lp != null ? { livePhase: formatLivePhase(lp.step, lp.phaseText) } : {}),
          ...(alert != null ? { liveAlert: alert } : {}),
        }
      })(),
      waitsHuman: n.waitsHuman === true, confirmed: n.confirmed === true,
      // v0.33.2：节点配置（本节内容要求）比当前产物新 → 面板给「重新生成」入口。
      // 判据是文件 mtime vs 产物版本的归档时间，不改板子、不新增契约字段。
      cfgNewer: configNewerThanArtifact(project, n),
      // v0.37.0：派工带不带「对话背景」——缺省 true（老板拍板默认开）
      chatCtx: n.chatCtx !== false,
      // P0-1②：`confirmed` 之后还有一档"待重确认"，面板必须看得到，否则显示"已确认"而服务端拦合稿。
      reconfirm: n.reconfirm ?? 'none',
      // C2：处理方式由服务端判一次（唯一口径 gatelogic.handlerOf），客户端不再自己回退重算。
      handler: handlerOf(n),
      // 生成内容版本（v0.21.0）：面板「生成内容」标题行直接吃这两个字段画徽标，
      // 不用为了一个数字再发一次请求；老服务端不返回时前端按 0/null 处理。
      outputVersion: n.outputVersion ?? null,
      confirmedVersion: n.confirmedVersion ?? null,
      lastReject: n.lastReject ?? null, review: reviewOf(n), deps: n.deps ?? [],
      externalDeps: extDeps,
      ...(extResolved != null ? { externalDepsResolved: extResolved.map(toExternalDepResolvedView) } : {}),
      // P2-6：deps 里板子不存在的 id（面板据此显示「依赖不存在」并可定位）
      depsMissing: (n.deps ?? []).filter((d) => !byId.has(d)),
      // Prompt 159：节点级默认模型与供应商（null = 跟随插件默认）
      llmProvider: n.llmProvider ?? null,
      model: n.model ?? null,
      // v0.49.0：节点级思考深度（null = 没设过，派工时不传 reasoningEffort）
      reasoningEffort: n.reasoningEffort ?? null,
      // V1.0：动作与技能（配置页回填；role 由类型派生，不回传）
      action: n.action ?? 'build',
      skills: Array.isArray(n.skills) ? n.skills : [],
      // 2026-11-24：动作说明（可编辑；空 = 用默认句）
      actionText: n.actionText ?? '',
      // 2026-11-25：附加产物（一节点多产物；主产物仍是 output）
      products: Array.isArray(n.products) ? n.products : [],
      figure: n.figure === true, inputs: Array.isArray(n.inputs) ? n.inputs : [],
      scripted: isScriptedUnit(n),
      ...(typeof n.cmd === 'string' && n.cmd.trim() !== '' ? { cmd: n.cmd.trim() } : {}),
      deliverable: n.deliverable === true,
      materials: resolveMaterials(project, n, { board: b, scenario: stateScenario }).map((m) => {
        const meta = libMeta.get(m.name)
        return {
          name: m.name, rel: m.rel, exists: m.exists, bytes: m.bytes,
          version: meta?.version ?? versionOf(m.name),
          sha1: meta?.sha1 ?? '',
          sources: meta?.sources ?? [],
          /** V1.0：本节定稿材料（copy 动作只认这些） */
          final: (finalsByUnit.get(n.id) ?? []).some((p) => p.replace(/\\/g, '/').toLowerCase() === m.abs.replace(/\\/g, '/').toLowerCase()),
          ...(m.inheritedFrom != null ? { inheritedFrom: m.inheritedFrom } : {}),
        }
      }),
      // 兼容旧契约字段：上下游过期提醒已统一由 retain.ts affectedUnits(board) → /audit 承担
      baseline: n.baseline ?? null,
      stale: false,
    }})
  const count = (s: string): number => units.filter((x) => x.status === s).length
  // 并发只认三个槽（写手/审稿/宿主）；不再有项目级 perWave
  const drv = driverWithRunOptions(project, ctx.driver)
  const nowIso = new Date().toISOString()
  const statePools = stateDispatchIds(b, drv, nowIso)
  const readyIds = [...new Set([...statePools.generate, ...statePools.script])]
  // R12：开工是一次跑到底，`ready` 只是"这一波能派几个"（含写池并发上限与固定模板/脚本池）。
  // 面板要显示"还有多少能派"，所以另给一个不截断的口径。
  const dispatchable = dispatchableCount(b, drv, nowIso)
  // 脚本段统计：总数与已完成数（面板据此区分"等人处理"与"脚本产出"）
  const scriptedAll = scriptedUnits(b)
  const payload = {
    ok: true,
    project,
    scenario: b.scenario ?? null,
    // 板内 lock（v0.23.0）：板子没有就是 null，面板据此提示"可迁移"。
    // 原样回给面板，不做二次解析 —— /state 每次轮询都走这里，坏 lock 不该把面板打成 500。
    lock: b.lock ?? null,
    formatVersion: b.formatVersion,
    version: b.version,
    digest: (b.digest ?? '').slice(0, 12),
    plan: b.plan,
    needsMigration: loaded.needsMigration,
    errors: loaded.errors,
    warnings: stateWarnings,
    ready: readyIds,
    dispatchable,
    stats: {
      total: units.length, pending: count('planned'), doing: count('doing'),
      done: count('done'), blocked: count('blocked'), canceled: count('canceled'),
      scripted: scriptedAll.length, scriptedDone: scriptedAll.filter((n) => n.status === 'done').length,
      // 兼容旧契约字段：固定返回 0，上下游变更统一由 /audit（retain.ts）通用 sha1 追踪承担
      staleCount: 0,
      // Prompt 174 / 395：哨兵异常/熔断告警计数（已按当前板有效任务节点过滤并清理陈旧瞬时告警）
      anomalyCount,
    },
    units,
    // 全部主方案节点（含模块，已彻底排除独立配套材料节点及其专属模块）：面板用来还原"模块 → 节"的层级
    nodes: mainNodes.map((n) => ({
      id: n.id,
      type: n.type,
      parent: n.parent ?? null,
      title: n.title,
      status: n.status,
      phase: n.phase ?? null,
      ...(n.doc === false ? { doc: false } : {}),
    })),
    // 按合稿口径自动计算的标题层级编号（纯展示用，基于完整未筛选的 board）
    headingNums: headingNumbersOf(b),
    events: tailEvents(project, 40),
    running: isRunning(project),
    // v0.45.17：这一轮是否已被请求暂停（跑完当前这一波就停）；面板的「暂停」按钮据此显示「暂停中…」
    pausing: isPauseRequested(project),
    anchorSessionId: readAnchor(project),
    lastRun: ctx.runs.get(cacheKey) ?? null,
    lastAssemble: ctx.assembles.get(cacheKey) ?? null,
    // 运行参数（面板与排障用）：单单元等待上限、两池额度、初审是否开
    // maxUnitMs 必须是**生效值**（场景只能收紧，且不低于 60s）：老口径报插件配置的 600s 会误导排障
    limits: {
      maxUnitMs: unitTimeoutMsOf(ctx.driver.maxUnitMs, stateScenario),
      maxUnitMsConfigured: ctx.driver.maxUnitMs,
      // v0.45.15：这里给**生效值**（项目 `.plan-board/slots.json` 覆盖过就是项目值），面板「并发」显示与它一致
      slots: drv.slots ?? null,
      slotsConfigured: ctx.driver.slots ?? null,
      // 宿主子代理名额的实时占用：写手 + 审稿共用一个池，排障时一眼看出是不是被名额卡住
      live: concurrencyOf(project, drv),
      reviewEnabled: ctx.driver.reviewEnabled === true,
    },
    // 构建标记（v0.16.0）：面板顶部显示 `v<version> · <HH:mm>`，区分"没构建"与"缓存"
    build: readBuildInfo(),
  }
  // Prompt 250：读到僵尸 running 审稿时，响应已就地降级为 error，同时异步节流落盘自愈
  if (hasStaleReview) {
    void recoverStaleReviews(project)
  }
  // T-24：序列化一次、存快照、直接回（不经过 sendJson，省掉重复序列化）
  const body = JSON.stringify(payload)
  const fwFile = resolveBoardFrameworkFile(b, stateScenario)
  if (!hasStaleReview && !hasUnresolvedExtDep) {
    snapshots.set(cacheKey, {
      key: snapKey,
      at: Date.now(),
      body,
      fwFile,
      fwFp: fileFp(fwFile),
      ...(extWatchedFiles.size > 0 ? { extFps: [...extWatchedFiles.entries()] } : {}),
    })
  }
  res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  res.end(body)
}
