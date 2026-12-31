/**
 * 场景管理组路由（从 routes.ts 搬出，纯搬运：路径、字段名、状态码、文案、执行顺序均未改）。
 *
 * 包含：/scenarios、/scenario/structure、/scenario/create、/scenario/delete、
 * /scenario/update、/scenario/save、/scenario/projects、/scenario/sync。
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import { dirname, join, relative as relativePath, resolve as resolvePath, sep as pathSep } from 'node:path'
import { writeFileAtomic, writeFileSyncRetry } from '../fsretry.js'
import { BUILTIN_PROMPT_TEMPLATE } from '../render.js'
import { applyCardModes } from '../schema.js'
import { appendEvent, load, save, withLock } from '../store.js'
import { isRunning } from '../driver.js'
import {
  mergeScenarioAliases,
  normalizeScenarioKnowledge,
  parseScenario,
  pruneScenarioKnowledgeSlots,
  resolveFrom,
  scanScenarioRoots,
  scenarioIdOf,
  type Scenario,
} from '../scenario.js'
import { ensureNodeLibraryBootstrap } from '../libraryedit.js'
import { applyUpgrade, diffUpgrade, type UpgradeApplyInput, type UpgradeContext, type UpgradePlan } from '../upgrade.js'
import {
  FRAMEWORK_SCHEMA, assertFrameworkCoverage, expandFramework, frameworkSha1,
  loadFrameworkLibrary, parseFramework, stampDocFlags, type Framework, type FrameworkSlot,
} from '../framework.js'
import { parseLock, type Lock } from '../lock.js'
import {
  buildScenarioUpgradeAssets, dirKey, errText, invalidateDocHiddenCache, normDir, normPathOf, parseSyncTargets,
  readBody, sameOrigin, scenarioEditTarget, scenarioSlug, sendErr, sendJson, withinDir,
  type RouteDeps, type RouteHandler, type ScenarioUpgradeAssets,
} from './shared.js'
import { invalidateDialogsCache, listDialogs, upgradeContextOf } from './dialogs.js'
import { invalidateAllStateSnapshots, invalidateStateSnapshot } from './state.js'

export interface ScenariosCtx {
  deps: RouteDeps
}

/** 场景包复制：单文件上限 20MB，超过只记 skipped（不落盘、不中断整包复制） */
const SCENARIO_COPY_MAX_BYTES = 20 * 1024 * 1024

/**
 * 递归复制场景包（P3）：跳过隐藏项（`.` 开头）与 node_modules；
 * 单文件 >20MB 或不是普通文件 → 记进 skipped；读/写失败直接抛（调用方回滚整个新目录）。
 */
function copyScenarioTree(
  src: string,
  dst: string,
  rel: string,
  out: { copied: number; skipped: Array<{ path: string; reason: string }> },
): void {
  mkdirSync(dst, { recursive: true })
  for (const e of readdirSync(src, { withFileTypes: true })) {
    // 隐藏目录（.git / .plan-board 之类）与依赖目录不是场景包内容
    if (e.name.startsWith('.') || e.name === 'node_modules') continue
    const s = join(src, e.name)
    const d = join(dst, e.name)
    const r = rel === '' ? e.name : rel + '/' + e.name
    if (e.isDirectory()) { copyScenarioTree(s, d, r, out); continue }
    if (!e.isFile()) { out.skipped.push({ path: r, reason: '不是普通文件（符号链接等），跳过' }); continue }
    const size = statSync(s).size
    if (size > SCENARIO_COPY_MAX_BYTES) {
      out.skipped.push({ path: r, reason: '单文件超过 20MB（' + String(size) + ' 字节），跳过' })
      continue
    }
    copyFileSync(s, d)
    out.copied += 1
  }
}

/**
 * 数场景根里还剩几个场景包（口径同新建/删除：`<根>/<子目录>/scenario.json` 存在就算一个，不解析）。
 * `exclude` = 准备删掉的那个目录，按 `dirKey` 比 —— 同一个目录用不同大小写写法传进来时，
 * 不能把它自己也算成"还剩一个"（2026-11-24，老板：至少要保留一个场景不可删除）。
 */
function countOtherScenarioPackages(roots: string[], exclude: string): number {
  const skip = exclude === '' ? '' : dirKey(exclude)
  const seen = new Set<string>()
  for (const root of roots) {
    let entries
    try {
      entries = readdirSync(root, { withFileTypes: true })
    } catch {
      continue // 根不存在/不可读：这里算 0，不挡删除（越界/不存在在前面已判过）
    }
    for (const e of entries) {
      if (!e.isDirectory()) continue
      const dir = join(root, e.name)
      const key = dirKey(dir)
      if (key === skip || seen.has(key)) continue
      if (existsSync(join(dir, 'scenario.json'))) seen.add(key)
    }
  }
  return seen.size
}

/**
 * 扫描所有场景根，检查是否存在与 `name` 完全同名的其它场景（按 `dirKey` 排除自身）。
 * 用于 `/scenario/update` 与 `/scenario/save` 改名时防重名冲突（409），避免按场景名建项目出现歧义。
 */
function findDuplicateScenarioName(roots: string[], selfDir: string, name: string): boolean {
  const selfKey = dirKey(selfDir)
  const scanned = scanScenarioRoots(roots)
  return scanned.scenarios.some((other) => dirKey(other.dir) !== selfKey && other.name === name)
}

function stringListOf(v: unknown): string[] {
  if (!Array.isArray(v)) return []
  const out: string[] = []
  for (const item of v) {
    if (typeof item !== 'string') continue
    const s = item.trim()
    if (s !== '' && !out.includes(s)) out.push(s)
  }
  return out
}

/**
 * 把客户端传来的 slots 规范化成框架槽位。
 * 客户端视图里有 title/deps/missing 等展示字段，不能原样交给 parseFramework；这里只留契约字段。
 * 形状错误抛 Error（调用方转 400），语义错误交给 parseFramework / 跨引用校验。
 */
function normalizeFrameworkSlots(raw: unknown): FrameworkSlot[] {
  if (!Array.isArray(raw) || raw.length === 0) throw new Error('slots 必须是非空数组')
  const out: FrameworkSlot[] = []
  for (let i = 0; i < raw.length; i += 1) {
    const item = raw[i]
    if (typeof item !== 'object' || item === null || Array.isArray(item)) throw new Error('slots[' + String(i) + '] 必须是对象')
    const o = item as Record<string, unknown>
    const type = o.type
    const parentRaw = o.parent
    const parent = parentRaw === null || parentRaw === undefined ? null : String(parentRaw).trim()
    const hasDeps = Array.isArray(o.deps)
    const deps = stringListOf(o.deps)
    const optional = o.optional === true ? true : (o.optional === false ? false : undefined)
    const deliverable = o.deliverable === true ? true : undefined
    // 三态：没传 = 保持"没说"（不能默认 false，否则每个槽位都会被标成不进文档）；
    // 开启 deliverable 时自动强制 doc = false（独立评审材料不并入主方案合稿）。
    const doc = deliverable === true
      ? false
      : (o.doc === true ? true : (o.doc === false ? false : undefined))
    if (type === 'module') {
      const id = String(o.id ?? '').trim()
      const title = String(o.title ?? '').trim()
      if (id === '') throw new Error('slots[' + String(i) + ']：章必须有 id')
      if (title === '') throw new Error('slots[' + String(i) + ']：章「' + id + '」的标题不能为空')
      const slot: FrameworkSlot = { id, type: 'module', parent: parent === '' ? null : parent, title }
      if (hasDeps) slot.deps = deps
      if (optional !== undefined) slot.optional = optional
      if (doc !== undefined) slot.doc = doc
      if (deliverable === true) slot.deliverable = true
      out.push(slot)
      continue
    }
    if (type !== 'task') throw new Error('slots[' + String(i) + '] 的 type 只能是 module / task')
    const key = String(o.key ?? '').trim()
    if (key === '') throw new Error('slots[' + String(i) + ']：节必须有 key（节点库 key）')
    if (parent === null || parent === '') throw new Error('slots[' + String(i) + ']：节「' + key + '」必须挂在章下（parent 不能为空）')
    const slot: FrameworkSlot = { type: 'task', parent, key }
    const id = String(o.id ?? '').trim()
    if (id !== '') slot.id = id
    // F-30：显式传 deps: [] 时保留空数组，使「清空依赖」能真正落盘并同步到项目
    if (hasDeps) slot.deps = deps
    if (optional !== undefined) slot.optional = optional
    if (doc !== undefined) slot.doc = doc
    if (deliverable === true) {
      slot.deliverable = true
      const formatId = typeof o.formatId === 'string' ? o.formatId.trim() : ''
      if (formatId !== '') slot.formatId = formatId
      if (o.deliverableMode === 'ai' || o.deliverableMode === 'template') {
        slot.deliverableMode = o.deliverableMode
      }
      if (typeof o.deliverableTemplate === 'string' && o.deliverableTemplate !== '') {
        slot.deliverableTemplate = o.deliverableTemplate
      }
    }
    out.push(slot)
  }
  return out
}

/** 依赖必须是本框架里存在的节 id（不能指向章/自己，不能悬空，不能成环）。 */
function validateFrameworkDeps(fw: Framework, lib: ReturnType<typeof loadFrameworkLibrary>): string[] {
  const issues: string[] = []
  const taskIds = new Map<string, string>() // 有效 id → key
  const depsById = new Map<string, string[]>()
  for (const slot of fw.slots) {
    if (slot.type !== 'task') continue
    const id = slot.id ?? lib.defs.get(slot.key)?.id ?? slot.key
    taskIds.set(id, slot.key)
    depsById.set(id, [...(slot.deps ?? [])])
  }
  for (const slot of fw.slots) {
    if (slot.type !== 'task') continue
    const id = slot.id ?? lib.defs.get(slot.key)?.id ?? slot.key
    for (const dep of slot.deps ?? []) {
      if (dep === id) {
        issues.push('节「' + id + '」不能依赖自己')
      } else if (!taskIds.has(dep)) {
        issues.push('节「' + id + '」的依赖「' + dep + '」不是本框架里的节')
      }
    }
  }
  // F-30：3 色 DFS 检测依赖成环
  const color = new Map<string, 0 | 1 | 2>()
  const stack: string[] = []
  let cycle: string[] = []
  const dfs = (id: string): boolean => {
    const c = color.get(id) ?? 0
    if (c === 1) {
      cycle = [...stack.slice(stack.indexOf(id)), id]
      return true
    }
    if (c === 2) return false
    color.set(id, 1)
    stack.push(id)
    for (const dep of depsById.get(id) ?? []) {
      if (dep !== id && taskIds.has(dep) && dfs(dep)) return true
    }
    stack.pop()
    color.set(id, 2)
    return false
  }
  for (const id of taskIds.keys()) {
    if ((color.get(id) ?? 0) === 0 && dfs(id)) break
  }
  if (cycle.length > 0) {
    issues.push('框架依赖存在循环：' + cycle.join(' → '))
  }
  return issues
}

/**
 * 场景结构「同步到项目」（2026-11-24，老板：增加同步到项目的功能，用户可以选择同步到哪个项目，弹窗实现）。
 *
 * 边界与「场景结构编辑」一致：只把**框架关系层**的差异搬到已有项目 ——
 * 新增/取消/换父/改标题；产物、版本记录、确认状态一律保留（取消只标 canceled，不删产物）。
 * 不搬节点库正文/排版/检查脚本，也不动场景包本身。
 *
 * 为什么复用 `diffUpgrade` / `applyUpgrade`：项目板是按 lock 对账的，这套逻辑已经覆盖
 * 「新增按框架顺序插入、删除保留运行记录、换父/改标题」，再写一套必然与「采纳库变更」打架。
 */
interface ScenarioFrameworkTarget {
  ok: true
  fw: Framework
  ref: { name: string; file: string }
  file: string
}

/** 读场景里一个框架（磁盘）；框架文件必须在场景目录内 —— 与结构编辑同一道越界校验。 */
function scenarioFrameworkTarget(scenario: Scenario, wantRaw: string):
  | ScenarioFrameworkTarget
  | { ok: false; code: number; error: string } {
  const refs = scenario.board.frameworks
  if (refs.length === 0) return { ok: false, code: 400, error: '这个场景没有 board.frameworks（旧场景包不支持结构编辑/同步）' }
  const want = wantRaw.trim()
  const ref = want === '' ? refs[0] : refs.find((x) => x.name === want)
  if (ref == null) {
    return { ok: false, code: 404, error: '场景「' + scenario.name + '」里没有框架「' + want + '」；现有：' + refs.map((x) => x.name).join('、') }
  }
  const file = resolveFrom(scenario.dir, ref.file)
  if (!withinDir(file, scenario.dir)) return { ok: false, code: 403, error: '框架文件不在场景目录内，编辑器不处理：' + file }
  if (!existsSync(file)) return { ok: false, code: 404, error: '框架文件不存在：' + file }
  try {
    const fw = parseFramework(JSON.parse(readFileSync(file, 'utf8')), '框架文件 ' + file)
    return { ok: true, fw, ref, file }
  } catch (e) {
    return { ok: false, code: 400, error: '框架文件解析失败：' + errText(e) }
  }
}

/** 一个项目和当前场景框架的结构差异（GET 列表与 POST 同步共用；只读，不改板子）。 */
interface ProjectStructureProbe {
  error: string
  running: boolean
  /** 结构差异；error 非空时为 null */
  plan: UpgradePlan | null
  ctx: UpgradeContext | null
  /** 板内 lock 的框架版本（面板展示用） */
  boardVersion: string
  /** 项目当前节点表版本（展示用；读不到为 0） */
  version: number
  name: string
  /** 当前节点数（展示用） */
  nodes: number
  manifestFile: string
}

function probeProjectStructure(
  project: string,
  scenario: Scenario,
  fw: Framework,
  preloaded?: ScenarioUpgradeAssets | null,
): ProjectStructureProbe {
  const empty = (error: string): ProjectStructureProbe => ({
    error, running: false, plan: null, ctx: null, boardVersion: '', version: 0, name: '', nodes: 0, manifestFile: '',
  })
  let loaded
  try {
    loaded = load(project)
  } catch (e) {
    return empty('读项目节点表失败：' + errText(e))
  }
  const board = loaded.board
  const ref = board.scenario
  const targetId = scenarioIdOf(scenario.dir)
  const sameId = ref != null && typeof ref.id === 'string' && ref.id.trim() === targetId
  const sameName = ref != null && ref.name === scenario.name
  const sameDir = ref != null && typeof ref.dir === 'string' && ref.dir !== '' && dirKey(ref.dir) === dirKey(scenario.dir)
  if (!sameId && !sameName && !sameDir) {
    return empty('这个项目绑定的不是场景「' + scenario.name + '」（板内记的是「' + (ref?.name ?? '未绑定') + '」）')
  }
  // 多框架场景：项目绑的是哪个框架就按哪个框架比；和编辑器当前框架不同则明确拒绝，不猜测
  const boardFwName = board.lock != null && board.lock.framework.kind === 'framework'
    ? board.lock.framework.name
    : (ref?.preset ?? '')
  if (boardFwName !== '' && boardFwName !== fw.name) {
    return empty('项目用的是框架「' + boardFwName + '」，不是当前编辑的「' + fw.name + '」')
  }
  let lock: Lock | null = null
  if (board.lock != null) {
    try {
      lock = parseLock(board.lock, '板子的 lock')
    } catch (e) {
      return empty('板内 lock 解析失败（先跑 /lock/migrate）：' + errText(e))
    }
  }
  const built = upgradeContextOf(project, board, scenario, fw, lock, preloaded)
  if (built.ctx == null) return empty(built.error)
  let plan: UpgradePlan
  try {
    plan = diffUpgrade(built.ctx)
  } catch (e) {
    return empty('计算结构差异失败：' + errText(e))
  }
  return {
    error: '',
    running: isRunning(project),
    plan,
    ctx: built.ctx,
    boardVersion: lock?.framework.version ?? '',
    version: board.version,
    name: board.plan.name,
    nodes: board.nodes.length,
    manifestFile: built.manifestFile,
  }
}

/**
 * 2026-11-24（老板：同步功能要改为可选的，不能一同步什么都同步到项目里）：
 * 结构组可以**逐项勾选**要同步哪几类 —— 不传 = 全同步（老客户端兼容）。
 * 未知项直接 400（不猜、不静默忽略）。
 */
const SYNC_GROUPS = ['added', 'canceled', 'moved', 'retitled', 'deps'] as const

type SyncGroup = (typeof SYNC_GROUPS)[number]

function parseSyncGroups(raw: unknown): Set<SyncGroup> {
  if (raw === undefined) return new Set<SyncGroup>(SYNC_GROUPS)
  if (!Array.isArray(raw)) throw new Error('structure 必须是字符串数组（要同步哪几类：added/canceled/moved/retitled/deps）')
  const out = new Set<SyncGroup>()
  for (const item of raw) {
    const s = String(item ?? '')
    if (!(SYNC_GROUPS as readonly string[]).includes(s)) throw new Error('未知的同步项：' + s)
    out.add(s as SyncGroup)
  }
  if (out.size === 0) throw new Error('至少勾选一项要同步的内容')
  return out
}

interface CachedScenarioSummary {
  id: string
  dir: string
  name: string
  aliases?: string[]
  version: string
  description: string
  presets: Array<{ name: string; file: string; nodes: number }>
  nodes: number
}

interface CachedScenariosListEntry {
  at: number
  rootsFp: string
  filesFp: string
  watchedFiles: string[]
  scenarios: CachedScenarioSummary[]
  errors: Array<{ dir: string; error: string }>
}

const SCENARIOS_LIST_CACHE_TTL_MS = 4000
const MAX_SCENARIOS_LIST_CACHE = 32
const scenariosListCache = new Map<string, CachedScenariosListEntry>()

/** 主动清理 `GET /scenarios` 短 TTL / 指纹缓存（场景增删改、结构保存、同步或云拉取全局资产后调用） */
export function invalidateScenariosCache(): void {
  scenariosListCache.clear()
}

function statRootsFingerprint(roots: readonly string[] | undefined): string {
  const list = roots ?? []
  return list.map((r) => {
    try { return String(statSync(r).mtimeMs) } catch { return '0' }
  }).join('|')
}

function statWatchedFilesFingerprint(files: readonly string[]): string {
  return files.map((f) => {
    try {
      const st = statSync(f)
      return `${st.mtimeMs}:${st.size}`
    } catch {
      return '0:0'
    }
  }).join('|')
}

export function createScenariosHandlers(ctx: ScenariosCtx): RouteHandler[] {
  const { deps } = ctx
  return [
    {
      match: (method, sub) => method === 'GET' && sub === '/scenarios',
      run: async (_req, res) => {
        const roots = deps.scenarioRoots ?? []
        const rootsKey = roots.map((r) => dirKey(r)).join('\0')
        const now = Date.now()
        const rootsFp = statRootsFingerprint(roots)
        const hit = scenariosListCache.get(rootsKey)
        if (
          hit != null
          && now - hit.at < SCENARIOS_LIST_CACHE_TTL_MS
          && hit.rootsFp === rootsFp
          && statWatchedFilesFingerprint(hit.watchedFiles) === hit.filesFp
        ) {
          scenariosListCache.delete(rootsKey)
          scenariosListCache.set(rootsKey, hit)
          return sendJson(res, 200, { ok: true, roots: deps.scenarioRoots, scenarios: hit.scenarios, errors: hit.errors })
        }

        const scanned = scanScenarioRoots(deps.scenarioRoots)
        const watchedFiles: string[] = []
        const scenarios: CachedScenarioSummary[] = scanned.scenarios.map((s) => {
          watchedFiles.push(join(s.dir, 'scenario.json'))
          const presets = s.presets.map((p) => {
            const pFile = resolveFrom(s.dir, p.file)
            watchedFiles.push(pFile)
            let nodes = 0
            try {
              const j = JSON.parse(readFileSync(pFile, 'utf8')) as { nodes?: unknown[] }
              nodes = Array.isArray(j.nodes) ? j.nodes.length : 0
            } catch { nodes = 0 }
            return { name: p.name, file: p.file, nodes }
          })
          return {
            id: scenarioIdOf(s.dir),
            dir: s.dir,
            name: s.name,
            ...(s.aliases != null && s.aliases.length > 0 ? { aliases: s.aliases } : {}),
            version: s.version,
            description: s.description,
            presets,
            nodes: s.nodes,
          }
        })
        const entry: CachedScenariosListEntry = {
          at: now,
          rootsFp,
          filesFp: statWatchedFilesFingerprint(watchedFiles),
          watchedFiles,
          scenarios,
          errors: scanned.errors,
        }
        if (scenariosListCache.has(rootsKey)) {
          scenariosListCache.delete(rootsKey)
        } else if (scenariosListCache.size >= MAX_SCENARIOS_LIST_CACHE) {
          const oldest = scenariosListCache.keys().next().value
          if (oldest !== undefined) scenariosListCache.delete(oldest)
        }
        scenariosListCache.set(rootsKey, entry)
        return sendJson(res, 200, { ok: true, roots: deps.scenarioRoots, scenarios, errors: scanned.errors })
      },
    },
    /**
     * GET /scenario/structure（v0.45.0）：场景结构编辑器的读接口。
     *
     * 只读：返回场景基本信息 + 一个框架的槽位 + 节点库可选节点。
     * 框架文件必须在场景目录内（编辑器只改场景包自己的关系层；外部框架不碰）。
     */
    {
      match: (method, sub) => method === 'GET' && sub === '/scenario/structure',
      run: async (req, res, u) => {
        const target = scenarioEditTarget(String(u.searchParams.get('dir') ?? '').trim(), deps.scenarioRoots)
        if (!target.ok) return sendErr(res, target.code, target.error)
        const scenario = target.scenario
        const refs = scenario.board.frameworks
        if (refs.length === 0) return sendErr(res, 400, '这个场景没有 board.frameworks（旧场景包不支持结构编辑）')
        const want = String(u.searchParams.get('framework') ?? '').trim()
        const ref = want === '' ? refs[0] : refs.find((x) => x.name === want)
        if (ref == null) {
          return sendErr(res, 404, '场景「' + scenario.name + '」里没有框架「' + want + '」；现有：' + refs.map((x) => x.name).join('、'))
        }
        const file = resolveFrom(scenario.dir, ref.file)
        if (!withinDir(file, scenario.dir)) return sendErr(res, 403, '框架文件不在场景目录内，编辑器不处理：' + file)
        if (!existsSync(file)) return sendErr(res, 404, '框架文件不存在：' + file)
        let fw: Framework
        try {
          fw = parseFramework(JSON.parse(readFileSync(file, 'utf8')), '框架文件 ' + file)
        } catch (e) {
          return sendErr(res, 400, '框架文件解析失败：' + errText(e))
        }
        const nodesDirRaw = scenario.units.nodesDir.trim()
        const nodesDir = nodesDirRaw === '' ? '' : resolveFrom(scenario.dir, nodesDirRaw)
        const lib = nodesDir === '' ? null : loadFrameworkLibrary(nodesDir)
        const defs = lib?.defs ?? new Map()
        const slots = fw.slots.map((slot) => {
          // doc 只在框架里显式写了才回传：编辑器原样带回保存，不能把"没说"变成 false
          const doc = slot.doc === undefined ? {} : { doc: slot.doc }
          const deliverable = slot.deliverable === true ? { deliverable: true } : {}
          if (slot.type === 'module') {
            return {
              type: 'module' as const,
              id: slot.id,
              title: slot.title,
              parent: slot.parent,
              deps: [...(slot.deps ?? [])],
              optional: slot.optional === true,
              ...doc,
              ...deliverable,
            }
          }
          const def = defs.get(slot.key)
          return {
            type: 'task' as const,
            id: slot.id ?? def?.id ?? slot.key,
            title: def?.title ?? '',
            parent: slot.parent,
            key: slot.key,
            deps: [...(slot.deps ?? [])],
            optional: slot.optional === true,
            ...doc,
            ...deliverable,
            ...(slot.formatId != null && slot.formatId !== '' ? { formatId: slot.formatId } : {}),
            ...(slot.deliverableMode !== undefined ? { deliverableMode: slot.deliverableMode } : {}),
            ...(slot.deliverableTemplate !== undefined ? { deliverableTemplate: slot.deliverableTemplate } : {}),
            ...(def === undefined ? { missing: true } : {}),
          }
        })
        const nodes = Array.from(defs.values())
          .map((def) => ({
            key: def.key,
            id: def.id,
            title: def.title,
            tags: Array.isArray(def.tags) ? [...def.tags] : [],
            kind: def.kind,
            figure: def.figure === true,
          }))
          .sort((a, b) => a.key.localeCompare(b.key))
        const warnings: string[] = []
        if (nodesDir === '') warnings.push('场景没有配置节点库目录（units.nodesDir）：只能看结构，不能保存（保存要校验 key）')
        else if (lib != null) warnings.push(...lib.issues)
        return sendJson(res, 200, {
          ok: true,
          dir: scenario.dir,
          name: scenario.name,
          version: scenario.version,
          description: scenario.description,
          docFormatId: scenario.docFormatId ?? '',
          ...(scenario.knowledge != null ? { knowledge: scenario.knowledge } : {}),
          framework: { name: fw.name, version: fw.version, file: ref.file, sha1: frameworkSha1(fw) },
          frameworks: refs.map((x) => ({ name: x.name, file: x.file })),
          slots,
          nodes,
          library: { dir: nodesDir, count: defs.size, issues: lib?.issues ?? [] },
          warnings,
        })
      },
    },
    /**
     * P3：新建场景（复制一个现有场景包）。
     * from 必须是 scenarioRoots 下**已存在**的场景目录（resolve 后前缀校验，防越界）；
     * 新目录 = from 的父目录（父目录不在根内就退回第一个场景根）下的 slug。
     */
    {
      match: (method, sub) => method === 'POST' && sub === '/scenario/create',
      run: async (req, res, u) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const name = String(body.name ?? '').trim()
        const slug = scenarioSlug(name)
        if (name === '' || slug === '') {
          return sendErr(res, 400, '需要 name（场景名）：去掉非法字符后不能为空')
        }
        const roots = deps.scenarioRoots.map((r) => resolvePath(r))
        if (roots.length === 0) {
          return sendErr(res, 400, '插件没有配置场景根目录（scenarioRoots 为空），新建的场景无处可放')
        }
        const fromRaw = String(body.from ?? '').trim()
        const isBlank = body.mode === 'blank' || fromRaw === ''
        if (isBlank) {
          const targetRoot = roots[0]
          mkdirSync(targetRoot, { recursive: true })
          const dir = join(targetRoot, slug)
          if (existsSync(dir)) return sendErr(res, 409, '场景目录已存在：' + dir + '；换一个场景名')
          if (findDuplicateScenarioName(deps.scenarioRoots, dir, name)) {
            return sendErr(res, 409, '已有同名场景「' + name + '」，换一个场景名')
          }
          const dataRoot = (typeof deps.dataRoot === 'string' && deps.dataRoot.trim() !== '')
            ? resolvePath(deps.dataRoot.trim())
            : dirname(targetRoot)
          const nodesDir = join(dataRoot, 'library', 'nodes')
          const sharedPromptPath = join(dataRoot, 'shared', 'prompt.md')
          const sharedDocPath = join(dataRoot, 'shared', 'doc', 'doc.json')
          const description = typeof body.description === 'string' ? body.description.trim() : ''
          const docFormatId = typeof body.docFormatId === 'string' ? body.docFormatId.trim() : ''
          const relToDir = (abs: string): string => relativePath(dir, abs).replace(/\\/g, '/')

          return await withLock(dir, async () => {
            const rollback = (): void => { try { rmSync(dir, { recursive: true, force: true }) } catch { /* 回滚尽力而为 */ } }
            try {
              // 自动补齐通用基础目录与默认文件（已存在绝不覆盖，不含任何私有业务内容）
              mkdirSync(nodesDir, { recursive: true })
              if (!existsSync(sharedPromptPath)) {
                mkdirSync(dirname(sharedPromptPath), { recursive: true })
                writeFileSyncRetry(sharedPromptPath, BUILTIN_PROMPT_TEMPLATE, 'utf8')
              }
              if (!existsSync(sharedDocPath)) {
                mkdirSync(dirname(sharedDocPath), { recursive: true })
                const defaultSharedDoc = {
                  page: { size: 'A4', margins: { top: 2.54, bottom: 2.54, left: 3.17, right: 3.17 } },
                  body: { font: '宋体', westFont: 'Times New Roman', size: 12, line: 1.5, firstLineIndent: 2, align: 'justify', before: 6, after: 6 },
                  heading: [
                    { level: 1, font: '黑体', size: 16, bold: true, align: 'center', before: 12, after: 12, pageBreakBefore: true, keepNext: true },
                    { level: 2, font: '黑体', size: 14, bold: true, align: 'left', before: 10, after: 6, keepNext: true },
                    { level: 3, font: '黑体', size: 12, bold: true, align: 'left', before: 8, after: 4, keepNext: true },
                    { level: 4, font: '黑体', size: 12, bold: true, align: 'left', before: 6, after: 3, keepNext: true },
                  ],
                  caption: { font: '宋体', size: 10.5, align: 'center' },
                  captionNumbering: 'field',
                  tableText: { font: '宋体', size: 10.5, line: 1 },
                  cover: { enabled: true, lines: [] },
                  toc: { enabled: true, maxLevel: 3, title: '目　录' },
                  footer: { pageNumber: true },
                }
                writeFileSyncRetry(sharedDocPath, JSON.stringify(defaultSharedDoc, null, 2) + '\n', 'utf8')
              }

              const fwDir = join(dir, 'frameworks')
              mkdirSync(fwDir, { recursive: true })
              const mainFw: Framework = {
                schema: FRAMEWORK_SCHEMA,
                name: '默认框架',
                version: '1.0.0',
                slots: [
                  { id: 'm1', type: 'module', parent: null, title: '第1章 概述' },
                ],
              }
              writeFileSyncRetry(join(fwDir, 'main.json'), JSON.stringify(mainFw, null, 2) + '\n', 'utf8')

              const scJson: Record<string, unknown> = {
                name,
                version: '1.0.0',
                description,
                board: {
                  frameworks: [{ name: '默认框架', file: 'frameworks/main.json' }],
                  default: '默认框架',
                },
                units: {
                  output: '_源/内容源/节/{id}_{title}.md',
                  nodesDir: relToDir(nodesDir),
                },
                dispatch: {
                  prompt: relToDir(sharedPromptPath),
                  skills: [],
                  images: [],
                  outputSchema: null,
                },
                runner: { maxUnitMs: 1800000 },
                doc: relToDir(sharedDocPath),
                ...(docFormatId !== '' ? { docFormatId } : {}),
              }
              writeFileSyncRetry(join(dir, 'scenario.json'), JSON.stringify(scJson, null, 2) + '\n', 'utf8')
              await ensureNodeLibraryBootstrap(nodesDir, join(dir, 'nodes.manifest.json'))
              parseScenario(dir)
            } catch (e) {
              rollback()
              return sendErr(res, 500, '空白场景初始化或校验失败，已回滚：' + errText(e))
            }
            invalidateDialogsCache()
            invalidateScenariosCache()
            deps.log('scenario create (blank) ' + dir)
            return sendJson(res, 200, { ok: true, dir, name, copied: 0, skipped: [] })
          })
        }
        const fromDir = resolvePath(fromRaw)
        const within = (p: string, root: string): boolean => p === root || p.startsWith(root + pathSep)
        if (!roots.some((r) => within(fromDir, r))) {
          return sendErr(res, 403, 'from 必须位于场景根目录内：' + fromDir + '；允许的根：' + roots.join('、'))
        }
        if (!existsSync(fromDir) || !statSync(fromDir).isDirectory()) {
          return sendErr(res, 404, '要复制的场景目录不存在：' + fromDir)
        }
        const srcFile = join(fromDir, 'scenario.json')
        if (!existsSync(srcFile)) return sendErr(res, 404, '不是场景包（目录里没有 scenario.json）：' + fromDir)
        let srcRaw: unknown
        try { srcRaw = JSON.parse(readFileSync(srcFile, 'utf8')) } catch (e) {
          return sendErr(res, 400, '来源场景的 scenario.json 解析失败：' + srcFile + ' — ' + errText(e))
        }
        if (typeof srcRaw !== 'object' || srcRaw == null || Array.isArray(srcRaw)) {
          return sendErr(res, 400, '来源场景的 scenario.json 顶层必须是对象：' + srcFile)
        }
        let targetRoot = dirname(fromDir)
        if (!roots.some((r) => within(targetRoot, r))) targetRoot = roots[0]
        const dir = join(targetRoot, slug)
        if (existsSync(dir)) return sendErr(res, 409, '场景目录已存在：' + dir + '；换一个场景名')
        return await withLock(dir, () => {
          const out = { copied: 0, skipped: [] as Array<{ path: string; reason: string }> }
          const rollback = (): void => { try { rmSync(dir, { recursive: true, force: true }) } catch { /* 回滚尽力而为 */ } }
          try {
            copyScenarioTree(fromDir, dir, '', out)
          } catch (e) {
            rollback()
            return sendErr(res, 500, '复制场景失败，已回滚：' + errText(e))
          }
          try {
            const j = JSON.parse(readFileSync(join(dir, 'scenario.json'), 'utf8')) as Record<string, unknown>
            j.name = name
            writeFileSyncRetry(join(dir, 'scenario.json'), JSON.stringify(j, null, 2) + '\n', 'utf8')
          } catch (e) {
            rollback()
            return sendErr(res, 500, '复制完成但改写新场景名失败，已回滚：' + errText(e))
          }
          invalidateDialogsCache()
          invalidateScenariosCache()
          deps.log('scenario create ' + dir + ' from=' + fromDir + ' copied=' + String(out.copied) + ' skipped=' + String(out.skipped.length))
          return sendJson(res, 200, { ok: true, dir, name, copied: out.copied, skipped: out.skipped })
        })
      },
    },
    /**
     * v0.25.0：删除场景包（整目录删除，不可恢复）。
     * 只允许删场景根目录**里面**的、且真的是场景包（有 scenario.json）的目录；
     * 根目录本身、根外的路径一律拒绝。
     */
    {
      match: (method, sub) => method === 'POST' && sub === '/scenario/delete',
      run: async (req, res, u) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const raw = String(body.dir ?? '').trim()
        if (raw === '') return sendErr(res, 400, '需要 dir（场景目录绝对路径）')
        const roots = deps.scenarioRoots.map((r) => resolvePath(r))
        if (roots.length === 0) return sendErr(res, 400, '插件没有配置场景根目录（scenarioRoots 为空）')
        const dir = resolvePath(raw)
        if (!roots.some((r) => withinDir(dir, r))) {
          return sendErr(res, 403, '只能删除场景根目录内的场景包：' + dir + '；允许的根：' + roots.join('、'))
        }
        if (roots.some((r) => normPathOf(r) === normPathOf(dir))) return sendErr(res, 403, '不能删除场景根目录本身：' + dir)
        return await withLock(dir, () => {
          if (!existsSync(dir) || !statSync(dir).isDirectory()) return sendErr(res, 404, '场景目录不存在：' + dir)
          if (!existsSync(join(dir, 'scenario.json'))) return sendErr(res, 404, '不是场景包（目录里没有 scenario.json）：' + dir)
          // 2026-11-24（老板：至少要保留一个场景不可删除）：删之前先数其它根里还有几个场景包，
          // 一个都不剩就拒绝 —— 否则场景全删光，新建项目/新建场景都无处可去。
          if (countOtherScenarioPackages(roots, dir) === 0) {
            return sendErr(res, 409, '至少要保留一个场景：这是最后一个场景包，删除后工作台就没有可用场景了')
          }
          // Prompt 121-6：场景删除防呆 —— 只要仍有项目绑定此场景，严禁删除并返回占用项目清单
          const sid = scenarioIdOf(dir)
          const targetDirKey = dirKey(dir)
          let targetName = sid
          let targetAliases: string[] = []
          try {
            const rawScn = JSON.parse(readFileSync(join(dir, 'scenario.json'), 'utf8')) as { name?: unknown; aliases?: unknown }
            if (typeof rawScn.name === 'string' && rawScn.name.trim() !== '') targetName = rawScn.name.trim()
            if (Array.isArray(rawScn.aliases)) {
              targetAliases = rawScn.aliases.filter((x): x is string => typeof x === 'string' && x.trim() !== '').map((x) => x.trim())
            }
          } catch { /* scenario.json 损坏时退回 sid，仍按 sid / dirKey 兜底 */ }
          const allDialogs = listDialogs(deps.dialogsRoot, deps.stateDir, undefined, deps.projectRoot, deps.scenarioRoots)
          const boundProjects = allDialogs
            .filter((entry) => {
              if (sid !== '' && entry.scenarioId.trim() === sid) return true
              if (entry.scenarioDir.trim() !== '' && dirKey(entry.scenarioDir) === targetDirKey) return true
              if (targetName !== '' && entry.scenario === targetName) return true
              if (entry.scenario !== '' && targetAliases.includes(entry.scenario)) return true
              return false
            })
            .map((entry) => ({ name: entry.name, dir: entry.dir }))
          if (boundProjects.length > 0) {
            const namesText = boundProjects.map((p) => p.name).join('、')
            return sendErr(
              res,
              409,
              '无法删除场景「' + targetName + '」：仍有 ' + String(boundProjects.length) + ' 个项目绑定此场景（' + namesText + '），请先在首页将这些项目解绑或删除后再删除场景',
              { boundProjects },
            )
          }
          try {
            rmSync(dir, { recursive: true, force: true })
          } catch (e) {
            return sendErr(res, 500, '删除场景失败：' + errText(e))
          }
          invalidateDialogsCache()
          invalidateScenariosCache()
          deps.log('scenario delete ' + dir)
          return sendJson(res, 200, { ok: true, dir })
        })
      },
    },
    /**
     * POST /scenario/update（v0.26.10）：改场景包的 name / description / docFormatId。
     * 只改 `<场景>/scenario.json` 传入的字段，未传的字段（如未传 description 时保留原描述）与其它字段原样保留；
     * 写入前校验 `scenarioRoots` 下无其它同名场景（409）。不修改目录名与逻辑 scenarioId。
     */
    {
      match: (method, sub) => method === 'POST' && sub === '/scenario/update',
      run: async (req, res, u) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const raw = String(body.dir ?? '').trim()
        if (raw === '') return sendErr(res, 400, '需要 dir（场景目录绝对路径）')
        const roots = deps.scenarioRoots.map((r) => resolvePath(r))
        if (roots.length === 0) return sendErr(res, 400, '插件没有配置场景根目录（scenarioRoots 为空）')
        const dir = resolvePath(raw)
        if (!roots.some((r) => withinDir(dir, r))) {
          return sendErr(res, 403, '只能修改场景根目录内的场景包：' + dir + '；允许的根：' + roots.join('、'))
        }
        const name = String(body.name ?? '').trim()
        if (name === '') return sendErr(res, 400, '场景名不能为空')
        const hasDescription = body.description !== undefined
        const descriptionInput = hasDescription ? String(body.description ?? '') : ''
        return await withLock(dir, () => {
          if (!existsSync(dir) || !statSync(dir).isDirectory()) return sendErr(res, 404, '场景目录不存在：' + dir)
          const file = join(dir, 'scenario.json')
          if (!existsSync(file)) return sendErr(res, 404, '不是场景包（目录里没有 scenario.json）：' + dir)
          let j: unknown
          try {
            j = JSON.parse(readFileSync(file, 'utf8'))
          } catch (e) {
            return sendErr(res, 400, 'scenario.json 解析失败：' + errText(e))
          }
          if (typeof j !== 'object' || j == null || Array.isArray(j)) return sendErr(res, 400, 'scenario.json 顶层必须是对象')
          if (findDuplicateScenarioName(deps.scenarioRoots, dir, name)) {
            return sendErr(res, 409, '已存在同名场景「' + name + '」，请换一个名称')
          }
          const obj = j as Record<string, unknown>
          const prevName = typeof obj.name === 'string' ? obj.name.trim() : ''
          if (prevName !== name || Array.isArray(obj.aliases)) {
            const nextAliases = mergeScenarioAliases(obj.aliases, prevName, name)
            if (nextAliases.length > 0) obj.aliases = nextAliases
            else delete obj.aliases
          }
          obj.name = name
          if (hasDescription) obj.description = descriptionInput
          if (body.docFormatId !== undefined) {
            const fid = String(body.docFormatId ?? '').trim()
            if (fid !== '') obj.docFormatId = fid
            else delete obj.docFormatId
          }
          try {
            writeFileAtomic(file, JSON.stringify(obj, null, 2) + '\n', 'utf8')
          } catch (e) {
            return sendErr(res, 500, '写 scenario.json 失败：' + errText(e))
          }
          invalidateDialogsCache()
          invalidateScenariosCache()
          deps.log('scenario update ' + dir + ' name=' + name)
          return sendJson(res, 200, {
            ok: true,
            dir,
            name,
            description: typeof obj.description === 'string' ? obj.description : '',
            docFormatId: typeof obj.docFormatId === 'string' ? obj.docFormatId : '',
          })
        })
      },
    },
    /**
     * POST /scenario/save（v0.45.0）：保存场景结构（关系层）。
     *
     * 只写两份文件：框架 JSON 的 `slots`（+ version）和 `scenario.json` 的 name/description/version。
     * 保存前全量校验（parseFramework → assertFrameworkCoverage → expandFramework → 依赖引用），
     * 任何一条不过都 409 且不落盘；写失败回滚两份文件。
     * baseSha1 不一致 = 打开编辑器后框架被别人改过 → 409，不静默覆盖（F-30：校验在锁内做）。
     */
    {
      match: (method, sub) => method === 'POST' && sub === '/scenario/save',
      run: async (req, res, u) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const target = scenarioEditTarget(String(body.dir ?? '').trim(), deps.scenarioRoots)
        if (!target.ok) return sendErr(res, target.code, target.error)
        const scenario = target.scenario
        const refs = scenario.board.frameworks
        if (refs.length === 0) return sendErr(res, 400, '这个场景没有 board.frameworks（旧场景包不支持结构编辑）')
        const want = String(body.framework ?? '').trim()
        const ref = want === '' ? refs[0] : refs.find((x) => x.name === want)
        if (ref == null) {
          return sendErr(res, 404, '场景「' + scenario.name + '」里没有框架「' + want + '」；现有：' + refs.map((x) => x.name).join('、'))
        }
        const file = resolveFrom(scenario.dir, ref.file)
        if (!withinDir(file, scenario.dir)) return sendErr(res, 403, '框架文件不在场景目录内，编辑器不处理：' + file)
        let slots: FrameworkSlot[]
        try {
          slots = normalizeFrameworkSlots(body.slots)
        } catch (e) {
          return sendErr(res, 400, '槽位不合法：' + errText(e))
        }
        const name = body.name === undefined ? scenario.name : String(body.name).trim()
        if (name === '') return sendErr(res, 400, '场景名不能为空')
        const description = body.description === undefined ? scenario.description : String(body.description)
        const version = body.version === undefined ? scenario.version : String(body.version).trim()
        if (version === '') return sendErr(res, 400, '场景版本不能为空')
        const hasDocFormatId = body.docFormatId !== undefined
        const docFormatId = hasDocFormatId ? String(body.docFormatId ?? '').trim() : (scenario.docFormatId ?? '')
        const nodesDirRaw = scenario.units.nodesDir.trim()
        if (nodesDirRaw === '') {
          return sendErr(res, 400, '场景没有配置节点库目录（units.nodesDir），无法校验节点 key，不能保存')
        }
        const base = String(body.baseSha1 ?? '').trim()
        const scFile = join(scenario.dir, 'scenario.json')
        const savedAt = new Date().toISOString()
        return await withLock(scenario.dir, () => {
          if (!existsSync(file)) return sendErr(res, 404, '框架文件不存在：' + file)
          let oldFwText = ''
          let oldScText = ''
          try {
            oldFwText = readFileSync(file, 'utf8')
            oldScText = readFileSync(scFile, 'utf8')
          } catch (e) {
            return sendErr(res, 500, '读原文件失败，未保存：' + errText(e))
          }
          let oldFw: Framework
          try {
            oldFw = parseFramework(JSON.parse(oldFwText), '框架文件 ' + file)
          } catch (e) {
            return sendErr(res, 400, '框架文件解析失败：' + errText(e))
          }
          if (base !== '' && base !== frameworkSha1(oldFw)) {
            return sendErr(res, 409, '框架已被别处改过（sha1 不一致），请返回重新打开再改')
          }
          if (body.name !== undefined && findDuplicateScenarioName(deps.scenarioRoots, scenario.dir, name)) {
            return sendErr(res, 409, '已存在同名场景「' + name + '」，请换一个名称')
          }
          const fwVersion = body.frameworkVersion === undefined ? oldFw.version : String(body.frameworkVersion).trim()
          if (fwVersion === '') return sendErr(res, 400, '框架版本不能为空')
          const lib = loadFrameworkLibrary(resolveFrom(scenario.dir, nodesDirRaw))
          let next: Framework
          try {
            next = parseFramework({
              schema: FRAMEWORK_SCHEMA,
              name: oldFw.name,
              version: fwVersion,
              ...(oldFw.derivedFrom !== undefined ? { derivedFrom: oldFw.derivedFrom } : {}),
              ...(oldFw.library !== undefined ? { library: oldFw.library } : {}),
              slots,
            }, '框架文件 ' + file)
          } catch (e) {
            return sendErr(res, 400, '框架校验失败：' + errText(e))
          }
          const issues = [
            ...lib.issues,
            ...assertFrameworkCoverage(next, lib),
            ...expandFramework(next, lib).issues,
            ...validateFrameworkDeps(next, lib),
          ]
          if (issues.length > 0) {
            return sendErr(res, 409, '框架校验没通过，未保存：\n- ' + issues.join('\n- '))
          }
          try {
            const scRaw = JSON.parse(oldScText) as Record<string, unknown>
            if (typeof scRaw !== 'object' || scRaw == null || Array.isArray(scRaw)) {
              throw new Error('scenario.json 顶层必须是对象')
            }
            const prevName = typeof scRaw.name === 'string' ? scRaw.name.trim() : scenario.name
            if (prevName !== name || Array.isArray(scRaw.aliases)) {
              const nextAliases = mergeScenarioAliases(scRaw.aliases, prevName, name)
              if (nextAliases.length > 0) scRaw.aliases = nextAliases
              else delete scRaw.aliases
            }
            scRaw.name = name
            scRaw.description = description
            scRaw.version = version
            if (hasDocFormatId) {
              if (docFormatId !== '') scRaw.docFormatId = docFormatId
              else delete scRaw.docFormatId
            }
            const validSlotIds = new Set<string>()
            for (const s of next.slots) {
              if (s.type === 'module') validSlotIds.add(s.id)
              else {
                const rid = s.id ?? lib.defs.get(s.key)?.id ?? s.key
                validSlotIds.add(rid)
              }
            }
            const hasKnowledge = body.knowledge !== undefined
            const rawKnowledge = hasKnowledge
              ? normalizeScenarioKnowledge(body.knowledge)
              : normalizeScenarioKnowledge(scRaw.knowledge)
            const savedKnowledge = pruneScenarioKnowledgeSlots(rawKnowledge, validSlotIds)
            if (savedKnowledge != null) scRaw.knowledge = savedKnowledge
            else delete scRaw.knowledge

            writeFileAtomic(file, JSON.stringify({ ...next }, null, 2) + '\n', 'utf8')
            writeFileAtomic(scFile, JSON.stringify(scRaw, null, 2) + '\n', 'utf8')
            // 自检：两份文件写完后场景仍可解析（失败走回滚）
            parseScenario(scenario.dir)
            invalidateDocHiddenCache(file)
            invalidateAllStateSnapshots()
            invalidateScenariosCache()
            deps.log('scenario save ' + scenario.dir + ' framework=' + ref.name + ' slots=' + String(next.slots.length))
            return sendJson(res, 200, {
              ok: true,
              dir: scenario.dir,
              name,
              version,
              description,
              docFormatId,
              ...(savedKnowledge != null ? { knowledge: savedKnowledge } : {}),
              framework: { name: next.name, version: next.version, file: ref.file, sha1: frameworkSha1(next) },
              savedAt,
            })
          } catch (e) {
            try {
              writeFileAtomic(file, oldFwText, 'utf8')
              writeFileAtomic(scFile, oldScText, 'utf8')
            } catch { /* 回滚尽力而为：原文件内容已在内存里，下一次请求还能看出来 */ }
            return sendErr(res, 500, '保存失败，已回滚：' + errText(e))
          }
        })
      },
    },
    /**
     * 轻量更新场景级与章/节级知识库绑定（POST /scenario/knowledge）：
     * 仅更新 scenario.json 的 knowledge 字段并自动清理不在当前框架中的悬空槽位键。
     */
    {
      match: (method, sub) => method === 'POST' && sub === '/scenario/knowledge',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const target = scenarioEditTarget(String(body.dir ?? '').trim(), deps.scenarioRoots)
        if (!target.ok) return sendErr(res, target.code, target.error)
        const scenario = target.scenario
        const scFile = join(scenario.dir, 'scenario.json')
        return await withLock(scenario.dir, () => {
          let oldScText = ''
          try {
            oldScText = readFileSync(scFile, 'utf8')
          } catch (e) {
            return sendErr(res, 500, '读取 scenario.json 失败：' + errText(e))
          }
          try {
            const scRaw = JSON.parse(oldScText) as Record<string, unknown>
            if (typeof scRaw !== 'object' || scRaw == null || Array.isArray(scRaw)) {
              throw new Error('scenario.json 顶层必须是对象')
            }
            const normalized = normalizeScenarioKnowledge(body.knowledge)
            let finalKnowledge = normalized
            // 若场景配置了框架，按框架全部槽位 ID 过滤悬空键
            if (normalized != null && scenario.board.frameworks.length > 0) {
              const validSlotIds = new Set<string>()
              const nodesDirRaw = scenario.units.nodesDir.trim()
              const lib = nodesDirRaw !== '' ? loadFrameworkLibrary(resolveFrom(scenario.dir, nodesDirRaw)) : null
              for (const fwRef of scenario.board.frameworks) {
                const fwFile = resolveFrom(scenario.dir, fwRef.file)
                if (!withinDir(fwFile, scenario.dir) || !existsSync(fwFile)) continue
                try {
                  const fw = parseFramework(JSON.parse(readFileSync(fwFile, 'utf8')), '框架文件 ' + fwFile)
                  for (const s of fw.slots) {
                    if (s.type === 'module') validSlotIds.add(s.id)
                    else validSlotIds.add(s.id ?? lib?.defs.get(s.key)?.id ?? s.key)
                  }
                } catch { /* ignore broken fw */ }
              }
              if (validSlotIds.size > 0) {
                finalKnowledge = pruneScenarioKnowledgeSlots(normalized, validSlotIds)
              }
            }
            if (finalKnowledge != null) scRaw.knowledge = finalKnowledge
            else delete scRaw.knowledge
            writeFileAtomic(scFile, JSON.stringify(scRaw, null, 2) + '\n', 'utf8')
            parseScenario(scenario.dir)
            invalidateAllStateSnapshots()
            invalidateScenariosCache()
            deps.log('scenario knowledge ' + scenario.dir)
            return sendJson(res, 200, {
              ok: true,
              dir: scenario.dir,
              ...(finalKnowledge != null ? { knowledge: finalKnowledge } : {}),
            })
          } catch (e) {
            try { writeFileAtomic(scFile, oldScText, 'utf8') } catch { /* ignore */ }
            return sendErr(res, 500, '保存场景知识库绑定失败，已回滚：' + errText(e))
          }
        })
      },
    },
    /**
     * GET /scenario/projects（2026-11-24）：场景结构「同步到项目」的候选项目 + 结构差异。
     *
     * 只列**绑定了这个场景**的项目（board.scenario 的 name 或 dir 对得上）；
     * 差异只算结构组（新增/取消/换父/改标题），节点版本与正文差异仍归项目里的「库维护」。
     */
    {
      match: (method, sub) => method === 'GET' && sub === '/scenario/projects',
      run: async (req, res, u) => {
        const target = scenarioEditTarget(String(u.searchParams.get('dir') ?? '').trim(), deps.scenarioRoots)
        if (!target.ok) return sendErr(res, target.code, target.error)
        const scenario = target.scenario
        const fwt = scenarioFrameworkTarget(scenario, String(u.searchParams.get('framework') ?? ''))
        if (!fwt.ok) return sendErr(res, fwt.code, fwt.error)
        // F-25：场景级框架库 + sha1 提升到项目循环外，一次请求只扫库一次
        const preloaded = buildScenarioUpgradeAssets(scenario, fwt.fw).assets
        const optionalIds = new Set<string>()
        for (const slot of fwt.fw.slots) {
          if (slot.optional === true && slot.id !== undefined) optionalIds.add(slot.id)
        }
        const targetId = scenarioIdOf(scenario.dir)
        const scenes = listDialogs(deps.dialogsRoot, deps.stateDir, deps.workspaces, deps.projectRoot, deps.scenarioRoots)
          .filter((d) => (d.scenarioId !== '' && d.scenarioId === targetId)
            || d.scenario === scenario.name
            || (Array.isArray(scenario.aliases) && scenario.aliases.includes(d.scenario))
            || (d.scenarioDir !== '' && dirKey(d.scenarioDir) === dirKey(scenario.dir)))
        const projects = scenes.map((d) => {
          const probe = probeProjectStructure(d.dir, scenario, fwt.fw, preloaded)
          const p = probe.plan
          return {
            dir: d.dir,
            name: probe.name !== '' ? probe.name : d.name,
            scenario: d.scenario,
            scenarioDir: d.scenarioDir,
            running: probe.running,
            version: probe.version,
            nodes: probe.nodes,
            boardVersion: probe.boardVersion,
            error: probe.error,
            structure: p == null ? null : {
              added: p.structure.added.map((x) => ({ ...x, optional: optionalIds.has(x.id) })),
              canceled: p.structure.canceled,
              moved: p.structure.moved,
              retitled: p.structure.retitled,
              deps: p.structure.deps,
              count: p.structure.count,
            },
          }
        })
        return sendJson(res, 200, {
          ok: true,
          dir: scenario.dir,
          name: scenario.name,
          framework: { name: fwt.fw.name, version: fwt.fw.version, file: fwt.ref.file },
          projects,
        })
      },
    },
    /**
     * POST /scenario/sync（2026-11-24）：把当前场景框架的结构差异同步到选中的项目。
     *
     * - 只同步**结构组**：产物、版本记录、确认状态都保留（取消只标 canceled，不删产物）；
     * - 可选（optional）章/节默认**不生成**（新项目也不默认生成），勾 `includeOptional` 才一起建；
     * - 一个项目失败不影响其它项目；写盘走项目级 `withLock`，锁内重读再算一次差异。
     */
    {
      match: (method, sub) => method === 'POST' && sub === '/scenario/sync',
      run: async (req, res, u) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const target = scenarioEditTarget(String(body.dir ?? '').trim(), deps.scenarioRoots)
        if (!target.ok) return sendErr(res, target.code, target.error)
        const scenario = target.scenario
        const fwt = scenarioFrameworkTarget(scenario, String(body.framework ?? ''))
        if (!fwt.ok) return sendErr(res, fwt.code, fwt.error)
        let rawProjects: string[]
        try {
          rawProjects = parseSyncTargets(body.projects)
        } catch (e) {
          return sendErr(res, 400, errText(e))
        }
        let wantGroups: Set<SyncGroup>
        try {
          wantGroups = parseSyncGroups(body.structure)
        } catch (e) {
          return sendErr(res, 400, errText(e))
        }
        // F-25：场景级框架库 + sha1 提升到项目循环外，一次同步请求只扫库一次
        const preloaded = buildScenarioUpgradeAssets(scenario, fwt.fw).assets
        const allStructureGroups = SYNC_GROUPS.every((g) => wantGroups.has(g))
        const includeOptional = body.includeOptional === true
        const optionalIds = new Set<string>()
        for (const slot of fwt.fw.slots) {
          if (slot.optional === true && slot.id !== undefined) optionalIds.add(slot.id)
        }
        const results: Array<Record<string, unknown>> = []
        for (const rawDir of rawProjects) {
          const project = normDir(rawDir)
          const probe = probeProjectStructure(project, scenario, fwt.fw, preloaded)
          if (probe.error !== '') {
            results.push({ dir: project, ok: false, error: probe.error })
            continue
          }
          if (probe.running) {
            results.push({ dir: project, ok: false, error: '这个项目正在跑，先「中止」再同步' })
            continue
          }
          const outcome = await withLock(project, () => {
            // 锁内重读：从进函数到拿锁之间项目可能又变过
            const again = probeProjectStructure(project, scenario, fwt.fw, preloaded)
            if (again.error !== '') return { dir: project, ok: false, error: again.error }
            if (again.running) return { dir: project, ok: false, error: '这个项目正在跑，先「中止」再同步' }
            const plan = again.plan
            const ctx = again.ctx
            if (plan == null || ctx == null) return { dir: project, ok: false, error: '没有可用的结构计划' }
            const prevFrameworkLock = ctx.lock != null ? { ...ctx.lock.framework } : null
            // 可选节点默认不生成：先摘掉（连它的子树），并记进 lock.slots（下次不再报"结构新增"）
            const skippedOptional = includeOptional
              ? []
              : plan.structure.added.filter((x) => optionalIds.has(x.id)).map((x) => x.id)
            if (skippedOptional.length > 0) {
              // 可选章被跳过时，它下面新加的普通节也不能单独建（父章不存在 → 保存必失败）
              const skippedRoots = new Set(skippedOptional)
              const moduleParent = new Map<string, string | null>()
              for (const slot of fwt.fw.slots) if (slot.type === 'module') moduleParent.set(slot.id, slot.parent)
              const underSkipped = (parent: string | null): boolean => {
                let cur = parent
                while (cur != null) {
                  if (skippedRoots.has(cur)) return true
                  cur = moduleParent.get(cur) ?? null
                }
                return false
              }
              plan.structure.added = plan.structure.added.filter((x) => !skippedRoots.has(x.id) && !underSkipped(x.parent))
              plan.structure.count = plan.structure.added.length + plan.structure.canceled.length
                + plan.structure.moved.length + plan.structure.retitled.length + plan.structure.deps.length
            }
            let out
            try {
              /**
               * 可选章/节：新建项目默认关（lock.slots 记 false），diffUpgrade 不会把它们算进「结构新增」。
               * 勾了 includeOptional 时用**开关组**把它们打开 —— applyUpgrade 会按框架补建缺失节点，
               * 这才是"同步时连可选章/节一起生成"。
               */
              const optionalOn: Record<string, boolean> = {}
              if (includeOptional && ctx.lock != null) {
                for (const slot of fwt.fw.slots) {
                  if (slot.optional !== true || slot.id === undefined) continue
                  if (ctx.lock.slots[slot.id]?.enabled === false) optionalOn[slot.id] = true
                }
              }
              const apply: UpgradeApplyInput = Object.keys(optionalOn).length > 0
                ? { structure: true, slots: optionalOn }
                : { structure: true }
              /**
               * 2026-11-24（老板：同步要可选）：只把勾选的那几类交给 applyUpgrade ——
               * 没勾的组直接从计划里摘掉，"一同步什么都进项目"就不会再发生。
               */
              if (!wantGroups.has('added')) plan.structure.added = []
              if (!wantGroups.has('canceled')) plan.structure.canceled = []
              if (!wantGroups.has('moved')) plan.structure.moved = []
              if (!wantGroups.has('retitled')) plan.structure.retitled = []
              if (!wantGroups.has('deps')) plan.structure.deps = []
              plan.structure.count = plan.structure.added.length + plan.structure.canceled.length
                + plan.structure.moved.length + plan.structure.retitled.length + plan.structure.deps.length
              out = applyUpgrade(ctx, plan, apply, {
                manifestPath: again.manifestFile,
                manifestBaseDir: scenario.dir,
                writtenBy: 'solution:scenario_sync',
              })
            } catch (e) {
              return { dir: project, ok: false, error: '同步失败（未写盘）：' + errText(e) }
            }
            // F-30：部分结构组同步时不推进 lock.framework，避免误把未勾选的结构差异标成「已最新」
            if (!allStructureGroups && out.lock != null && prevFrameworkLock != null) {
              out.lock.framework = prevFrameworkLock
            }
            let changed = out.changed
            if (skippedOptional.length > 0 && out.lock != null) {
              for (const id of skippedOptional) out.lock.slots[id] = { enabled: false }
              changed = true
            }
            // 顺带补齐框架里显式声明 doc:false 且旧板子缺失的标记（幂等，只补 false）
            const stampedDoc = stampDocFlags(ctx.board.nodes, fwt.fw)
            if (stampedDoc.length > 0) changed = true
            if (!changed) {
              return {
                dir: project, ok: true, changed: false, name: again.name, version: again.version,
                added: 0, canceled: 0, moved: 0, retitled: 0, skippedOptional: skippedOptional.length,
                note: '结构已是最新',
              }
            }
            // F-30：新增或复活节点补 applyCardModes，确保 waitsHuman / mode 口径一致
            const addedOrRevived = out.structure.added.length > 0 || out.slots.some((s) => s.revived.length > 0)
            if (addedOrRevived) {
              const cDir = scenario.units.cardDir.trim() === '' ? '' : resolveFrom(scenario.dir, scenario.units.cardDir)
              const fDir = scenario.units.figureCardDir.trim() === '' ? '' : resolveFrom(scenario.dir, scenario.units.figureCardDir)
              applyCardModes(ctx.board, cDir, fDir)
            }
            if (out.lock != null) ctx.board.lock = out.lock
            if (ctx.board.scenario != null) ctx.board.scenario.version = scenario.version
            let saved
            try {
              saved = save(project, ctx.board, { actor: 'solution:scenario_sync' })
            } catch (e) {
              return { dir: project, ok: false, error: '同步后的节点表校验未通过，未写入：' + errText(e) }
            }
            invalidateStateSnapshot(project)
            appendEvent(project, {
              kind: 'board_edit', mode: 'scenario_sync', version: saved.version,
              scenario: scenario.name,
              framework: fwt.fw.name + '@' + fwt.fw.version,
              structure: out.structure,
              skippedOptional,
            })
            deps.log('scenario sync ' + project + ' framework=' + fwt.fw.name + '@' + fwt.fw.version
              + ' added=' + String(out.structure.added.length)
              + ' canceled=' + String(out.structure.canceled.length)
              + ' moved=' + String(out.structure.moved.length)
              + ' retitled=' + String(out.structure.retitled.length)
              + ' deps=' + String(out.structure.deps.length)
              + ' skippedOptional=' + String(skippedOptional.length)
              + ' → v' + String(saved.version))
            return {
              dir: project, ok: true, changed: true, name: again.name, version: saved.version,
              added: out.structure.added.length, canceled: out.structure.canceled.length,
              moved: out.structure.moved.length, retitled: out.structure.retitled.length,
              deps: out.structure.deps.length,
              skippedOptional: skippedOptional.length, note: '',
            }
          })
          results.push(outcome)
        }
        const okCount = results.filter((x) => x.ok === true).length
        if (okCount > 0) invalidateScenariosCache()
        return sendJson(res, 200, { ok: true, synced: okCount, failed: results.length - okCount, results })
      },
    },
  ]
}
