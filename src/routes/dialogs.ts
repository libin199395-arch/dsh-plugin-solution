/**
 * 项目与工作区组路由（从 routes.ts 搬出，纯搬运：路径、字段名、状态码、文案、执行顺序均未改）。
 *
 * 包含：/workspaces、/dialogs、/workspace/link、/build、/dialog/create、/dialog/meta、
 * /project/import-preview、/project/import-create、/dialog/delete、/projects。
 */
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import { basename as baseName, dirname, isAbsolute, join, resolve as resolvePath } from 'node:path'
import { renameSyncRetry, writeFileAtomic, writeFileSyncRetry } from '../fsretry.js'
import { archiveProjectBillingBeforeDelete } from '../billing.js'
import { deleteRemoteProject, getCloudStatus, renameRemoteProject } from '../cloudsync.js'
import { applyScenarioKnowledgeToProject } from '../knowledge.js'
import { ensureProjectDefaultCover } from '../coverlib.js'
import { isDeliverableNode, lint, type Board, type Unit } from '../schema.js'
import { appendEvent, boardFile, load, save, withLock } from '../store.js'
import { disposeAllRuntimeHandlesForProject, hasActiveImSessionForProject, isRunning, isSameOrAncestorDir, projectLiveRunStatus } from '../driver.js'
import { clearPendingConfirmsForProject } from '../host-tools/confirm-guard.js'
import { parseScenario, resolveBoardScenario, scanScenarioRoots, scenarioIdOf, type Scenario } from '../scenario.js'
import type { UpgradeContext } from '../upgrade.js'
import type { Framework } from '../framework.js'
import { buildBoard, dialogDir } from '../create.js'
import { parseDocx, parseMarkdownFile, type ParsedImport } from '../docimport.js'
import { DEFAULT_IMPORT_MAX_TREE_DEPTH, foldImportSections, normalizeImportMaxTreeDepth } from '../importfold.js'
import { resolveNodesDir } from '../libview.js'
import {
  ensureBoardPrereqNodes,
  hasBoardPrereqNodes,
  matchBoardUnitsToLibrary,
  matchSectionsToLibrary,
  suggestImportTree,
  suggestProjectName,
  syncBoardFormsFromLibrary,
  type ImportCreateItem,
} from '../projectimport.js'
import { executeImportCreateProject, resolveDefaultPrereqScenario, summarizeDefaultPrereqs } from './project-import.js'
import { readInstructionText } from '../instruction.js'
import { buildInfo as readBuildInfo } from '../buildinfo.js'
import { WorkspaceUnavailableError, type WorkspaceBridge } from '../workspaces.js'
import type { LibraryManifest, Lock } from '../lock.js'
import type { BuildInfo, WorkspaceSummary } from '../api.js'
import {
  assetRootOf, attachBindings, buildScenarioUpgradeAssets, dirKey, errText, isUncPath, locateManifest, normDir,
  readBody, readLibraryManifest, resolvePluginRootFrom, resolveScenarioByName, safeDialogName, sameOrigin, scenarioSlug,
  sendErr, sendJson, targetOf,
  type RouteDeps, type RouteHandler, type ScenarioUpgradeAssets,
} from './shared.js'
import { invalidateStateSnapshot } from './state.js'

export interface DialogsCtx {
  deps: RouteDeps
}

function projectsPath(stateDir: string): string { return join(stateDir, 'projects.json') }

const MAX_DIALOG_ENTRY_CACHE = 512
const MAX_SCENARIO_SCAN_CACHE = 32
const SCENARIO_SCAN_TTL_MS = 3000

interface CachedDialogEntry {
  boardMtimeMs: number
  boardSize: number
  wsMtimeMs: number
  wsSize: number
  rawName: string | null
  scenario: string
  scenarioId: string
  scenarioDir: string
  category: string
  starred: boolean
  starredAt?: string
  nodes: number
  tasks: number
  done: number
  blocked: number
  updatedAt: string
  storedWs: WorkspaceSummary | null
}

const dialogEntryCache = new Map<string, CachedDialogEntry>()
const scenarioScanCache = new Map<string, { at: number; result: ReturnType<typeof scanScenarioRoots> }>()

/** 清理项目元数据与场景扫描短 TTL 缓存（新建/删除/改名/场景变更后主动调用） */
export function invalidateDialogsCache(projectDir?: string): void {
  scenarioScanCache.clear()
  if (projectDir != null && projectDir.trim() !== '') {
    dialogEntryCache.delete(dirKey(projectDir))
  } else {
    dialogEntryCache.clear()
  }
}

function cachedScanScenarioRoots(roots: string[] | undefined): ReturnType<typeof scanScenarioRoots> {
  const list = roots ?? []
  const key = list.map((r) => dirKey(r)).join('\0')
  const now = Date.now()
  const hit = scenarioScanCache.get(key)
  if (hit != null && now - hit.at < SCENARIO_SCAN_TTL_MS) {
    return hit.result
  }
  const result = scanScenarioRoots(list)
  if (scenarioScanCache.has(key)) {
    scenarioScanCache.delete(key)
  } else if (scenarioScanCache.size >= MAX_SCENARIO_SCAN_CACHE) {
    const oldest = scenarioScanCache.keys().next().value
    if (oldest !== undefined) scenarioScanCache.delete(oldest)
  }
  scenarioScanCache.set(key, { at: now, result })
  return result
}

function resolveScenarioLoose(deps: RouteDeps, raw: string): Scenario | null {
  const clean = raw.trim()
  if (clean === '') return null
  const byName = resolveScenarioByName(deps, clean)
  if (byName != null) return byName
  const scanned = cachedScanScenarioRoots(deps.scenarioRoots)
  const cleanDir = normDir(clean)
  for (const s of scanned.scenarios) {
    if (scenarioIdOf(s.dir) === clean || normDir(s.dir) === cleanDir) {
      try { return parseScenario(s.dir) } catch { return null }
    }
  }
  return null
}

/** 读项目登记：**按目录判重**（两种斜杠写法合成一条，留 `at` 新的那条） */
export function readProjects(stateDir: string): Array<{ path: string; name: string; at: string }> {
  try {
    const f = projectsPath(stateDir)
    if (!existsSync(f)) return []
    const o = JSON.parse(readFileSync(f, 'utf8')) as Record<string, { name?: string; at?: string }>
    const byKey = new Map<string, { path: string; name: string; at: string }>()
    for (const [rawPath, v] of Object.entries(o)) {
      const path = normDir(rawPath)
      const entry = { path, name: v.name ?? '', at: v.at ?? '' }
      const key = dirKey(path)
      const prev = byKey.get(key)
      if (prev == null || prev.at < entry.at) byKey.set(key, entry)
    }
    return [...byKey.values()].sort((a, b) => (a.at < b.at ? 1 : -1))
  } catch { return [] }
}

/**
 * T-14（2026-11-17）：`/state` 是 2.5–5 秒一次的轮询，以前每次都 read-modify-write `projects.json` ——
 * 一个面板一天就是几万次写盘，多页签还会互相覆盖（读-改-写没有锁）。
 *
 * 现在的口径：
 *  - 进程内记一份「上次写进去的登记」，**值没变就不写**（`at` 只做粗粒度刷新，见 RECENT_TOUCH_MS）；
 *  - 真写的时候串行化（`withLock(stateDir)`），同一 stateDir 的读-改-写排队，不再丢条目；
 *  - 失败只影响"最近项目"列表，绝不影响 /state 本身（保持原来"记忆失败不影响读取"）。
 */
const remembered = new Map<string, Map<string, { name: string; writtenAt: number }>>()

/** `at` 的刷新粒度：10 分钟。再密就是拿写盘换"最近项目"排序，不值 */
const RECENT_TOUCH_MS = 10 * 60 * 1000

async function rememberProjectAsync(stateDir: string, projectRaw: string, name: string): Promise<void> {
  const project = normDir(projectRaw)
  const key = dirKey(project)
  const now = Date.now()
  let byDir = remembered.get(stateDir)
  if (byDir == null) {
    byDir = new Map()
    remembered.set(stateDir, byDir)
  }
  const prev = byDir.get(key)
  // 名字没变、且刚写过（< 10 分钟）→ 这次轮询什么都不做
  if (prev != null && prev.name === name && now - prev.writtenAt <= RECENT_TOUCH_MS) return
  byDir.set(key, { name, writtenAt: now })
  try {
    await withLock(stateDir, () => {
      mkdirSync(stateDir, { recursive: true })
      const f = projectsPath(stateDir)
      const o = existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) as Record<string, unknown> : {}
      /**
       * 写的时候顺手合并重复键（同一目录的两种斜杠写法）：否则老账会一直留着双份。
       * 只动「与本项目同一目录」的键，别的项目原样。
       */
      const clean: Record<string, unknown> = {}
      for (const [k, v] of Object.entries(o)) {
        if (dirKey(k) !== key) clean[k] = v
      }
      clean[project] = { name, at: new Date().toISOString() }
      writeFileSyncRetry(f, JSON.stringify(clean, null, 2), 'utf8')
    })
  } catch {
    // 写失败：把缓存清掉，下一次轮询还有机会重试（否则会哑火 10 分钟）
    byDir.delete(key)
  }
}

export function rememberProject(stateDir: string, projectRaw: string, name: string): void {
  void rememberProjectAsync(stateDir, projectRaw, name)
}

/** 从工作台登记里摘掉一个项目（v0.26.3 删除项目板时用；目录本身不动） */
export async function forgetProject(stateDir: string, projectRaw: string): Promise<void> {
  const project = normDir(projectRaw)
  const key = dirKey(project)
  const byDir = remembered.get(stateDir)
  if (byDir != null) for (const k of [...byDir.keys()]) if (k === key) byDir.delete(k)
  await withLock(stateDir, () => {
    try {
      const f = projectsPath(stateDir)
      if (!existsSync(f)) return
      const o = JSON.parse(readFileSync(f, 'utf8')) as Record<string, unknown>
      // 同一目录的两种写法一起摘（否则删完项目，列表里还会剩一条幽灵）
      const drop = Object.keys(o).filter((k) => dirKey(k) === key)
      if (drop.length === 0) return
      for (const k of drop) delete o[k]
      writeFileAtomic(f, JSON.stringify(o, null, 2), 'utf8')
    } catch { /* 摘不掉就下次再摘，删板子本身不依赖它 */ }
  })
}

/** 项目 ↔ 工作区的绑定文件：`.plan-board/workspace.json` */
export function workspaceLinkFile(project: string): string {
  return join(project, '.plan-board', 'workspace.json')
}

/**
 * 读项目的绑定工作区；没有绑定 / 文件坏了返回 null（老项目照常显示，不报错）。
 *
 * 绑定文件里的 `title` 只是**登记那一刻**的快照，老板在 DSH 里改了工作区名后它会过期，
 * 所以能给 registry 就用 id 查实时名字（2026-11-17：老板改名后列表还显示旧名）。
 */
function readStoredWorkspaceLink(project: string): WorkspaceSummary | null {
  try {
    const f = workspaceLinkFile(project)
    if (!existsSync(f)) return null
    const o = JSON.parse(readFileSync(f, 'utf8')) as { workspaceId?: unknown; path?: unknown; title?: unknown }
    const path = typeof o.path === 'string' ? o.path : ''
    if (path === '') return null
    return {
      id: typeof o.workspaceId === 'string' ? o.workspaceId : '',
      path,
      title: typeof o.title === 'string' ? o.title : '',
    }
  } catch { return null }
}

function resolveStoredWorkspaceLink(
  project: string,
  stored: WorkspaceSummary | null,
  workspaces?: WorkspaceBridge,
): WorkspaceSummary | null {
  if (stored == null) return null
  try {
    if (workspaces != null && stored.id !== '') {
      try {
        const live = workspaces.get(stored.id)
        if (live != null) {
          if (
            typeof live.path === 'string'
            && isAbsolute(live.path)
            && existsSync(live.path)
            && statSync(live.path).isDirectory()
            && isSameOrAncestorDir(live.path, project)
          ) {
            return live
          }
          return null
        }
      } catch { /* 工作区服务不可用 → 退回快照 */ }
    }
    if (
      !isAbsolute(stored.path)
      || !existsSync(stored.path)
      || !statSync(stored.path).isDirectory()
      || !isSameOrAncestorDir(stored.path, project)
    ) {
      return null
    }
    return stored
  } catch { return null }
}

export function workspaceLinkOf(project: string, workspaces?: WorkspaceBridge): WorkspaceSummary | null {
  return resolveStoredWorkspaceLink(project, readStoredWorkspaceLink(project), workspaces)
}

/** 一个项目目录的列表摘要：读板子（场景 / 节点数 / 更新时间）并带上绑定的工作区；读不到返回 null */
/** 清洗项目自定义分类名（去首尾空白与控制字符，合并多空格，最长 32 字符；空串表示未分类） */
export function normalizeProjectCategory(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  return raw.replace(/[\x00-\x1f\x7f]/g, '').trim().replace(/\s+/g, ' ').slice(0, 32)
}

export interface DialogEntry {
  name: string
  dir: string
  scenario: string
  /** 板子里记的逻辑场景 ID（v0.61.0） */
  scenarioId: string
  /** 板子里记的场景目录（旧字段兼容） */
  scenarioDir: string
  /** 传入 scenarioRoots 时，项目记录了场景但当前场景库中已找不到有效场景包 */
  scenarioMissing?: boolean
  category?: string
  starred?: boolean
  starredAt?: string
  nodes: number
  tasks: number
  done: number
  blocked: number
  running: boolean
  doing: number
  updatedAt: string
  workspace: WorkspaceSummary | null
}

function toDialogEntry(
  dir: string,
  fallbackName: string,
  cached: CachedDialogEntry,
  workspaces?: WorkspaceBridge,
): DialogEntry {
  const live = projectLiveRunStatus(dir)
  return {
    name: cached.rawName ?? fallbackName,
    dir,
    scenario: cached.scenario,
    scenarioId: cached.scenarioId,
    scenarioDir: cached.scenarioDir,
    ...(cached.category !== '' ? { category: cached.category } : {}),
    ...(cached.starred ? { starred: true, ...(cached.starredAt != null ? { starredAt: cached.starredAt } : {}) } : {}),
    nodes: cached.nodes,
    tasks: cached.tasks,
    done: cached.done,
    blocked: cached.blocked,
    running: live.running,
    doing: live.doing,
    updatedAt: cached.updatedAt,
    workspace: resolveStoredWorkspaceLink(dir, cached.storedWs, workspaces),
  }
}

export type DialogBoardSummaryResult =
  | {
    ok: true
    name: string
    total: number
    done: number
    blocked: number
    exists: true
  }
  | {
    ok: false
    name: string
    total: 0
    done: 0
    blocked: 0
    exists: boolean
    error: string
  }

function putDialogEntryCache(key: string, cached: CachedDialogEntry): void {
  if (dialogEntryCache.has(key)) {
    dialogEntryCache.delete(key)
  } else if (dialogEntryCache.size >= MAX_DIALOG_ENTRY_CACHE) {
    const oldest = dialogEntryCache.keys().next().value
    if (oldest !== undefined) dialogEntryCache.delete(oldest)
  }
  dialogEntryCache.set(key, cached)
}

function statWorkspaceFileMeta(dir: string): { wsMtimeMs: number; wsSize: number } {
  try {
    const ws = statSync(workspaceLinkFile(dir))
    return { wsMtimeMs: ws.mtimeMs, wsSize: ws.size }
  } catch {
    return { wsMtimeMs: 0, wsSize: 0 }
  }
}

function buildCachedEntryFromBoard(
  dir: string,
  boardStat: { mtimeMs: number; size: number; mtime: Date },
  wsMeta: { wsMtimeMs: number; wsSize: number },
  raw: {
    plan?: { name?: string; category?: unknown; starred?: unknown; starredAt?: unknown }
    nodes?: unknown[]
    scenario?: { id?: string; name?: string; dir?: string }
  },
): CachedDialogEntry {
  const rawNodes = Array.isArray(raw.nodes)
    ? (raw.nodes as Array<Pick<Unit, 'id' | 'parent' | 'deliverable'> & { type?: string; status?: string }>)
    : []
  const mainNodes = rawNodes.filter((n) => !isDeliverableNode(rawNodes, n))
  const taskNodes = mainNodes.filter((x) => x.type === 'task' && x.status !== 'canceled')
  const category = normalizeProjectCategory(raw.plan?.category)
  const starred = raw.plan?.starred === true
  const starredAt = typeof raw.plan?.starredAt === 'string' && raw.plan.starredAt.trim() !== ''
    ? raw.plan.starredAt.trim()
    : undefined
  return {
    boardMtimeMs: boardStat.mtimeMs,
    boardSize: boardStat.size,
    wsMtimeMs: wsMeta.wsMtimeMs,
    wsSize: wsMeta.wsSize,
    rawName: typeof raw.plan?.name === 'string' ? raw.plan.name : null,
    scenario: typeof raw.scenario?.name === 'string' ? raw.scenario.name : '',
    scenarioId: typeof raw.scenario?.id === 'string' ? raw.scenario.id : '',
    scenarioDir: typeof raw.scenario?.dir === 'string' ? raw.scenario.dir : '',
    category,
    starred,
    ...(starredAt != null ? { starredAt } : {}),
    nodes: mainNodes.length,
    tasks: taskNodes.length,
    done: taskNodes.filter((x) => x.status === 'done').length,
    blocked: taskNodes.filter((x) => x.status === 'blocked').length,
    updatedAt: boardStat.mtime.toISOString(),
    storedWs: wsMeta.wsMtimeMs > 0 ? readStoredWorkspaceLink(dir) : null,
  }
}

/**
 * 只读轻量板子摘要（供 `GET /unit/summary` 与 `GET /dialogs` 共享 `dialogEntryCache` 指纹缓存）：
 *  - v2 板直接按 `(boardMtimeMs, boardSize)` 缓存读取，免去重复 `load(dir)` 的 migrate + lint 开销；
 *  - legacy v1 板或结构异常回退 `load(dir)`；目录/板子缺失或 JSON 损坏返回结构化错误与 `exists`。
 */
export function readDialogBoardSummary(dir: string): DialogBoardSummaryResult {
  const fallbackName = dir.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? dir
  const f = boardFile(dir)
  const key = dirKey(dir)
  let boardStat: { mtimeMs: number; size: number; mtime: Date }
  try {
    const s = statSync(f)
    boardStat = { mtimeMs: s.mtimeMs, size: s.size, mtime: s.mtime }
  } catch (e) {
    dialogEntryCache.delete(key)
    return {
      ok: false,
      name: fallbackName,
      total: 0,
      done: 0,
      blocked: 0,
      exists: existsSync(f),
      error: e instanceof Error ? e.message : String(e),
    }
  }

  const hit = dialogEntryCache.get(key)
  if (hit != null && hit.boardMtimeMs === boardStat.mtimeMs && hit.boardSize === boardStat.size) {
    dialogEntryCache.delete(key)
    dialogEntryCache.set(key, hit)
    return {
      ok: true,
      name: hit.rawName != null && hit.rawName !== '' ? hit.rawName : fallbackName,
      total: hit.tasks,
      done: hit.done,
      blocked: hit.blocked,
      exists: true,
    }
  }

  try {
    const raw = JSON.parse(readFileSync(f, 'utf8')) as {
      formatVersion?: unknown
      plan?: { name?: string; category?: unknown; starred?: unknown; starredAt?: unknown }
      nodes?: unknown[]
      scenario?: { id?: string; name?: string; dir?: string }
    }
    const wsMeta = statWorkspaceFileMeta(dir)
    const isStandardV2 = raw != null
      && typeof raw === 'object'
      && !Array.isArray(raw)
      && raw.formatVersion === 2
      && raw.plan != null
      && typeof raw.plan === 'object'
      && !Array.isArray(raw.plan)
      && Array.isArray(raw.nodes)
    let cached: CachedDialogEntry
    if (isStandardV2) {
      cached = buildCachedEntryFromBoard(dir, boardStat, wsMeta, raw)
    } else {
      const b: Board = load(dir).board
      cached = buildCachedEntryFromBoard(dir, boardStat, wsMeta, b)
    }
    putDialogEntryCache(key, cached)
    return {
      ok: true,
      name: cached.rawName != null && cached.rawName !== '' ? cached.rawName : fallbackName,
      total: cached.tasks,
      done: cached.done,
      blocked: cached.blocked,
      exists: true,
    }
  } catch (e) {
    dialogEntryCache.delete(key)
    return {
      ok: false,
      name: fallbackName,
      total: 0,
      done: 0,
      blocked: 0,
      exists: existsSync(f),
      error: e instanceof Error ? e.message : String(e),
    }
  }
}

export function dialogEntryOf(dir: string, fallbackName: string, workspaces?: WorkspaceBridge): DialogEntry | null {
  const f = boardFile(dir)
  const key = dirKey(dir)
  let boardStat: { mtimeMs: number; size: number; mtime: Date }
  try {
    const s = statSync(f)
    boardStat = { mtimeMs: s.mtimeMs, size: s.size, mtime: s.mtime }
  } catch {
    dialogEntryCache.delete(key)
    return null
  }
  const wsMeta = statWorkspaceFileMeta(dir)

  const hit = dialogEntryCache.get(key)
  if (
    hit != null
    && hit.boardMtimeMs === boardStat.mtimeMs
    && hit.boardSize === boardStat.size
    && hit.wsMtimeMs === wsMeta.wsMtimeMs
    && hit.wsSize === wsMeta.wsSize
  ) {
    dialogEntryCache.delete(key)
    dialogEntryCache.set(key, hit)
    return toDialogEntry(dir, fallbackName, hit, workspaces)
  }

  try {
    const b = JSON.parse(readFileSync(f, 'utf8')) as {
      plan?: { name?: string; category?: unknown; starred?: unknown; starredAt?: unknown }
      nodes?: unknown[]
      scenario?: { id?: string; name?: string; dir?: string }
    }
    const cached = buildCachedEntryFromBoard(dir, boardStat, wsMeta, b)
    putDialogEntryCache(key, cached)
    return toDialogEntry(dir, fallbackName, cached, workspaces)
  } catch {
    dialogEntryCache.delete(key)
    return null /* 坏板不进列表 */
  }
}

/**
 * 项目列表（v0.61.0）：自动扫描 `projectRoot` 下一级含 `.plan-board/plan.board.json` 的目录，
 * 兼扫可选 `dialogsRoot`，并与 `<stateDir>/projects.json` 按 `dirKey()` 去重合并，按更新时间倒序。
 * 传入非空 `scenarioRoots` 时，按逻辑 `scenarioId` 或 `scenarioDir` 实时解析最新场景名，
 * 避免场景改名后项目列表仍显示板内旧快照名。
 */
export function listDialogs(
  dialogsRoot: string,
  stateDir: string,
  workspaces?: WorkspaceBridge,
  projectRoot = '',
  scenarioRoots?: string[],
): DialogEntry[] {
  const out = new Map<string, DialogEntry>()
  const scanDir = (root: string): void => {
    if (root.trim() === '') return
    let names: string[] = []
    try {
      names = readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name)
    } catch { names = [] }
    for (const n of names) {
      const dir = normDir(join(root, n))
      const key = dirKey(dir)
      if (out.has(key)) continue
      const entry = dialogEntryOf(dir, n, workspaces)
      if (entry != null) out.set(key, entry)
    }
  }
  scanDir(projectRoot)
  scanDir(dialogsRoot)
  for (const p of readProjects(stateDir)) {
    const key = dirKey(p.path)
    if (out.has(key)) continue
    const entry = dialogEntryOf(p.path, p.name, workspaces)
    if (entry != null) out.set(key, entry)
  }
  const list = [...out.values()].sort((a, b) => {
    const sa = a.starred === true ? 1 : 0
    const sb = b.starred === true ? 1 : 0
    if (sa !== sb) return sb - sa
    return a.updatedAt < b.updatedAt ? 1 : -1
  })
  if (scenarioRoots == null || scenarioRoots.length === 0) return list
  const liveById = new Map<string, string>()
  const liveByDir = new Map<string, string>()
  const liveByName = new Map<string, string>()
  const liveByAlias = new Map<string, string>()
  for (const s of cachedScanScenarioRoots(scenarioRoots).scenarios) {
    const sid = scenarioIdOf(s.dir)
    if (sid !== '' && !liveById.has(sid)) liveById.set(sid, s.name)
    const dkey = dirKey(s.dir)
    if (dkey !== '' && !liveByDir.has(dkey)) liveByDir.set(dkey, s.name)
    if (s.name !== '' && !liveByName.has(s.name)) liveByName.set(s.name, s.name)
    if (Array.isArray(s.aliases)) {
      for (const al of s.aliases) {
        if (al !== '' && !liveByAlias.has(al)) liveByAlias.set(al, s.name)
      }
    }
  }
  return list.map((entry) => {
    const hasScenario = entry.scenario !== '' || entry.scenarioId !== '' || entry.scenarioDir !== ''
    if (!hasScenario) return { ...entry, scenarioMissing: false }
    const sid = entry.scenarioId.trim()
    const sdir = entry.scenarioDir.trim()
    const legacySlug = sdir !== '' ? (sdir.replace(/\\/g, '/').replace(/\/+$/, '').split('/').pop()?.trim() ?? '') : ''
    const liveName = (sid !== '' ? liveById.get(sid) : undefined)
      ?? (sdir !== '' ? liveByDir.get(dirKey(sdir)) : undefined)
      ?? (entry.scenario !== '' ? liveByName.get(entry.scenario) : undefined)
      ?? (entry.scenario !== '' ? liveByAlias.get(entry.scenario) : undefined)
      ?? (legacySlug !== '' ? liveById.get(legacySlug) : undefined)
    if (liveName === undefined) {
      return { ...entry, scenarioMissing: true }
    }
    return liveName !== entry.scenario
      ? { ...entry, scenario: liveName, scenarioMissing: false }
      : { ...entry, scenarioMissing: false }
  })
}

/**
 * 组装「按 lock 升级」的上下文：框架目标已解析好，这里补库、清单、内容指纹、项目覆盖。
 *
 * 内容指纹用**磁盘 md**（与 B2 的 `changed` 同判据），不用清单里可能过期的 sha1；
 * 清单仍照读，用来比对版本/JSON 指纹并写回 lock（v0.23.0 的口径）。
 */
export function upgradeContextOf(
  project: string,
  board: Board,
  scenario: Scenario,
  framework: Framework,
  lock: Lock | null,
  preloaded?: ScenarioUpgradeAssets | null,
): { ctx: UpgradeContext | null; error: string; manifestFile: string } {
  let assets = preloaded ?? null
  if (assets == null) {
    const built = buildScenarioUpgradeAssets(scenario, framework)
    if (built.assets == null) return { ctx: null, error: built.error, manifestFile: '' }
    assets = built.assets
  }
  const lockManifest = (lock?.library.manifest ?? '').trim()
  let manifest: LibraryManifest | null = assets.defaultManifest
  let manifestFile = assets.defaultManifestFile
  if (lockManifest !== '') {
    const found = locateManifest(lockManifest, scenario.dir, project)
    if (found == null) {
      manifest = null
      manifestFile = ''
    } else if (dirKey(found.file) !== dirKey(assets.defaultManifestFile)) {
      manifestFile = found.file
      manifest = readLibraryManifest(found.file).manifest
      if (manifest != null) attachBindings(manifest, scenario)
    }
  }
  const overrides: Record<string, boolean> = {}
  for (const node of board.nodes) {
    if (node.type !== 'task') continue
    try {
      const text = readInstructionText(project, node.id)
      overrides[node.id] = text != null && text.trim() !== ''
    } catch {
      overrides[node.id] = false
    }
  }
  return {
    ctx: {
      board,
      lock,
      framework,
      library: assets.lib,
      manifest,
      mdSha1ByKey: assets.mdSha1ByKey,
      jsonSha1ByKey: assets.jsonSha1ByKey,
      overrides,
    },
    error: '',
    manifestFile,
  }
}

/**
 * 构建标记（v0.16.0）：版本号 + 服务端/前端产物的构建时间。
 *
 * 为什么由服务端算：`tsdown.config.ts` 不在这次允许改的文件里，没法往 client bundle 里
 * 注入常量；但 lib/client.js 的 mtime 就是前端构建时间，lib/index.js 是后端构建时间，
 * 面板拿它显示 `v0.2.0 · 18:03` 就能区分"没构建"还是"浏览器缓存"。
 *
 * 版本号来源改为 `buildinfo.ts`（2026-11-17 T-08）：优先 git describe，其次 package.json ——
 * 原来只读 package.json 的 `0.2.1`，和 tag（v0.26.1）对不上，构建标记没有意义。
 */
function buildInfo(): BuildInfo {
  return readBuildInfo()
}

export interface UpdateProjectMetaDeps {
  stateDir: string
  projectRoot: string
  dialogsRoot: string
  scenarioRoots: string[]
  workspaces?: WorkspaceBridge
  cloudFetch?: RouteDeps['cloudFetch']
  cloudDaemon?: Partial<Pick<NonNullable<RouteDeps['cloudDaemon']>, 'notifyLocalProjectWrite' | 'onProjectRenamedLocally'>>
  log?: (msg: string) => void
}

export interface UpdateProjectMetaInput {
  name?: unknown
  renameDir?: boolean
  scenarioId?: unknown
  starred?: unknown
  category?: unknown
  actor?: string
}

export type UpdateProjectMetaResult =
  | {
    ok: true
    name: string
    dir: string
    oldDir: string
    renamedDir: boolean
    cloudRenamed: boolean
    cloudRenameWarning?: string
    dirRenameSkippedReason?: 'external_dir'
    scenario: string
    scenarioId: string
    scenarioMissing: boolean
    category: string
    starred: boolean
    starredAt?: string
  }
  | { ok: false; code: number; error: string }

/** 更新项目元数据（名称与可选目录同步重命名、分类标签、星标、绑定/解绑场景），供路由与助手同源调用 */
export async function updateProjectMeta(
  deps: UpdateProjectMetaDeps,
  rawDialog: string,
  input: UpdateProjectMetaInput,
): Promise<UpdateProjectMetaResult> {
  if (rawDialog === '') return { ok: false, code: 400, error: '需要 dialog（项目目录绝对路径）' }
  const dialog = normDir(rawDialog)
  if (!existsSync(dialog)) return { ok: false, code: 404, error: '项目目录不存在：' + dialog }
  const hasNameArg = input.name !== undefined
  const nextName = typeof input.name === 'string' ? input.name.trim() : ''
  const hasScenarioArg = input.scenarioId !== undefined
  const hasStarredArg = input.starred !== undefined
  const hasCategoryArg = input.category !== undefined
  if (hasNameArg && nextName === '' && !hasScenarioArg && !hasStarredArg && !hasCategoryArg) {
    return { ok: false, code: 400, error: '项目名称不能为空' }
  }
  if (hasScenarioArg && typeof input.scenarioId !== 'string') {
    return { ok: false, code: 400, error: 'scenarioId 必须是字符串' }
  }
  if (hasStarredArg && typeof input.starred !== 'boolean') {
    return { ok: false, code: 400, error: 'starred 必须是布尔值' }
  }
  if (hasCategoryArg && input.category !== null && typeof input.category !== 'string') {
    return { ok: false, code: 400, error: 'category 必须是字符串或 null' }
  }
  if (nextName === '' && !hasScenarioArg && !hasStarredArg && !hasCategoryArg) {
    return { ok: false, code: 400, error: '需要传入 name、scenarioId、starred 或 category' }
  }
  return await withLock(dialog, async () => {
    if (!existsSync(boardFile(dialog))) return { ok: false as const, code: 404, error: '这个目录里没有项目板：' + dialog }
    let loaded
    try { loaded = load(dialog) } catch (e) {
      const code = (e as { code?: string }).code
      return { ok: false as const, code: code === 'BOARD_NOT_FOUND' ? 404 : 500, error: errText(e) }
    }
    const board = loaded.board

    let nextScenario: Board['scenario'] | undefined | null = null
    if (hasScenarioArg) {
      const rawSid = String(input.scenarioId ?? '').trim()
      if (rawSid === '') {
        nextScenario = undefined
      } else {
        const scanned = scanScenarioRoots(deps.scenarioRoots).scenarios
        const hit = scanned.find((s) => scenarioIdOf(s.dir) === rawSid)
        if (hit == null) return { ok: false as const, code: 404, error: '找不到目标场景：' + rawSid }
        let defaultPreset = hit.presets[0]?.name ?? ''
        try {
          const parsed = parseScenario(hit.dir)
          if (parsed.board.default !== '') defaultPreset = parsed.board.default
        } catch { /* 回退第一个预设 */ }
        nextScenario = {
          id: scenarioIdOf(hit.dir),
          name: hit.name,
          version: hit.version,
          preset: board.scenario?.preset ?? defaultPreset,
        }
      }
    }

    let effectiveDir = dialog
    let renamedDir = false
    let dirRenameSkippedReason: 'external_dir' | undefined
    const oldFolderName = baseName(dialog)
    let targetFolderName = oldFolderName

    if (nextName !== '' && input.renameDir !== false) {
      if (isRunning(dialog)) {
        return { ok: false as const, code: 409, error: '项目正在生成中，请先中止任务后再重命名' }
      }
      targetFolderName = safeDialogName(nextName).replace(/^[.\s]+|[.\s]+$/g, '')
      const parentDir = normDir(dirname(dialog))
      const parentKey = dirKey(parentDir)
      const isManaged = (typeof deps.projectRoot === 'string' && deps.projectRoot.trim() !== '' && parentKey === dirKey(deps.projectRoot))
        || (typeof deps.dialogsRoot === 'string' && deps.dialogsRoot.trim() !== '' && parentKey === dirKey(deps.dialogsRoot))
      if (!isManaged) {
        dirRenameSkippedReason = 'external_dir'
      } else if (targetFolderName !== '' && targetFolderName !== oldFolderName) {
        if (hasActiveImSessionForProject(dialog)) {
          return { ok: false as const, code: 409, error: '工作台助手正在该项目中对话或执行操作，请等待当前回复结束或停止后再重命名项目' }
        }
        const targetDir = normDir(join(parentDir, targetFolderName))
        const sameKeyCaseRename = dirKey(targetDir) === dirKey(dialog)
        if (existsSync(targetDir) && !sameKeyCaseRename) {
          return { ok: false as const, code: 409, error: '工作区中已存在同名目录「' + targetFolderName + '」，请换一个项目名称' }
        }
        try {
          await disposeAllRuntimeHandlesForProject(dialog)
        } catch { /* 句柄释放异常不阻断重命名 */ }
        clearPendingConfirmsForProject(dialog, '项目已重命名，请在新项目路径下重新发起操作')
        try {
          if (sameKeyCaseRename) {
            const tmpDir = normDir(join(parentDir, targetFolderName + '.__renaming_' + randomBytes(4).toString('hex')))
            renameSyncRetry(dialog, tmpDir)
            try {
              renameSyncRetry(tmpDir, targetDir)
            } catch (e2) {
              try { renameSyncRetry(tmpDir, dialog) } catch { /* 尽力回滚 */ }
              throw e2
            }
          } else {
            renameSyncRetry(dialog, targetDir)
          }
          effectiveDir = targetDir
          renamedDir = true
        } catch (e) {
          const code = (e as { code?: string }).code
          if (code === 'EBUSY' || code === 'EPERM' || code === 'EACCES') {
            return { ok: false as const, code: 409, error: '项目目录正被其他程序占用（如 Word、WPS 或资源管理器），请关闭占用窗口后重试' }
          }
          return { ok: false as const, code: 500, error: '重命名项目目录失败：' + errText(e) }
        }
      }
    }

    if (nextName !== '') {
      board.plan = { ...board.plan, name: nextName }
    }
    if (hasCategoryArg) {
      const normCat = normalizeProjectCategory(input.category)
      const nextPlan = { ...board.plan }
      if (normCat !== '') nextPlan.category = normCat
      else delete nextPlan.category
      board.plan = nextPlan
    }
    if (hasStarredArg) {
      const nextPlan = { ...board.plan }
      if (input.starred === true) {
        nextPlan.starred = true
        nextPlan.starredAt = new Date().toISOString()
      } else {
        delete nextPlan.starred
        delete nextPlan.starredAt
      }
      board.plan = nextPlan
    }
    if (nextScenario !== null) {
      if (nextScenario === undefined) delete board.scenario
      else board.scenario = nextScenario
    }
    const isLightMetaOnly = nextName === '' && nextScenario === null && (hasStarredArg || hasCategoryArg)
    let prevMtime: Date | null = null
    if (isLightMetaOnly) {
      try { prevMtime = statSync(boardFile(effectiveDir)).mtime } catch { prevMtime = null }
    }
    save(effectiveDir, board, { actor: input.actor ?? 'solution:dialog_meta' })
    if (prevMtime != null) {
      try {
        const { utimesSync } = await import('node:fs')
        utimesSync(boardFile(effectiveDir), prevMtime, prevMtime)
      } catch { /* ignore */ }
    }

    if (renamedDir) {
      await forgetProject(deps.stateDir, dialog)
      await rememberProjectAsync(deps.stateDir, effectiveDir, nextName || board.plan.name)
      const wsFile = workspaceLinkFile(effectiveDir)
      if (existsSync(wsFile)) {
        try {
          const rawWs = JSON.parse(readFileSync(wsFile, 'utf8')) as {
            workspaceId?: unknown
            path?: unknown
            title?: unknown
            linkedAt?: unknown
          }
          const wsPath = typeof rawWs.path === 'string' ? rawWs.path : ''
          if (wsPath !== '' && dirKey(wsPath) === dirKey(dialog)) {
            let wsId = typeof rawWs.workspaceId === 'string' ? rawWs.workspaceId : ''
            try {
              const synced = await deps.workspaces?.create(effectiveDir, nextName)
              if (synced?.id) wsId = synced.id
            } catch { /* 失败静默不阻断 */ }
            writeFileSyncRetry(wsFile, JSON.stringify({
              workspaceId: wsId,
              path: effectiveDir,
              title: nextName,
              linkedAt: typeof rawWs.linkedAt === 'string' && rawWs.linkedAt !== ''
                ? rawWs.linkedAt
                : new Date().toISOString(),
            }, null, 2) + '\n', 'utf8')
          }
        } catch { /* 绑定文件异常不阻断重命名 */ }
      }
      invalidateStateSnapshot(dialog)
      invalidateStateSnapshot(effectiveDir)
      invalidateDialogsCache(dialog)
      invalidateDialogsCache(effectiveDir)
    } else {
      if (nextName !== '') {
        await rememberProjectAsync(deps.stateDir, effectiveDir, nextName)
        if (dirRenameSkippedReason === 'external_dir') {
          const wsFile = workspaceLinkFile(effectiveDir)
          if (existsSync(wsFile)) {
            try {
              const rawWs = JSON.parse(readFileSync(wsFile, 'utf8')) as {
                workspaceId?: unknown
                path?: unknown
                title?: unknown
                linkedAt?: unknown
              }
              const wsPath = typeof rawWs.path === 'string' ? rawWs.path : ''
              if (wsPath !== '' && dirKey(wsPath) === dirKey(effectiveDir)) {
                writeFileSyncRetry(wsFile, JSON.stringify({
                  workspaceId: typeof rawWs.workspaceId === 'string' ? rawWs.workspaceId : '',
                  path: wsPath,
                  title: nextName,
                  linkedAt: typeof rawWs.linkedAt === 'string' && rawWs.linkedAt !== ''
                    ? rawWs.linkedAt
                    : new Date().toISOString(),
                }, null, 2) + '\n', 'utf8')
              }
            } catch { /* 外部工作区绑定文件异常不阻断 */ }
          }
        }
      }
      invalidateStateSnapshot(effectiveDir)
      invalidateDialogsCache(effectiveDir)
    }

    let cloudRenamed = false
    let cloudRenameWarning: string | undefined
    if (renamedDir && targetFolderName !== '' && targetFolderName !== oldFolderName) {
      const cloudRes = await renameRemoteProject({
        stateDir: deps.stateDir,
        oldProjectName: oldFolderName,
        newProjectName: targetFolderName,
        projectDir: effectiveDir,
        fetchFn: deps.cloudFetch,
      })
      if (cloudRes.ok && cloudRes.renamed === true) {
        cloudRenamed = true
      } else if (!cloudRes.ok) {
        cloudRenameWarning = cloudRes.error || '云盘目录重命名失败，将在下次云同步时自动重试'
      }
      deps.cloudDaemon?.onProjectRenamedLocally?.(dialog, oldFolderName, effectiveDir, targetFolderName)
    } else {
      try { deps.cloudDaemon?.notifyLocalProjectWrite?.(effectiveDir) } catch { /* ignore */ }
    }

    deps.log?.('dialog meta ' + effectiveDir
      + (renamedDir ? ' (from ' + dialog + ')' : '')
      + ' name=' + board.plan.name
      + ' scenario=' + (board.scenario?.id ?? '')
      + (cloudRenamed ? ' cloudRenamed=true' : '')
      + (cloudRenameWarning ? ' cloudWarn=' + cloudRenameWarning : ''))
    return {
      ok: true as const,
      name: board.plan.name,
      dir: effectiveDir,
      oldDir: dialog,
      renamedDir,
      cloudRenamed,
      ...(cloudRenameWarning ? { cloudRenameWarning } : {}),
      ...(dirRenameSkippedReason ? { dirRenameSkippedReason } : {}),
      scenario: board.scenario?.name ?? '',
      scenarioId: board.scenario?.id ?? '',
      scenarioMissing: false,
      category: normalizeProjectCategory(board.plan.category),
      starred: board.plan.starred === true,
      ...(board.plan.starred === true && typeof board.plan.starredAt === 'string' ? { starredAt: board.plan.starredAt } : {}),
    }
  })
}

export function createDialogsHandlers(ctx: DialogsCtx): RouteHandler[] {
  const { deps } = ctx
  return [
    /**
     * GET /workspaces（v0.26.0）：新建项目时可关联的工作区 + 新建工作区的父目录。
     * 宿主没装配工作区服务时回 503 —— 前端据此如实提示，而不是假装能关联。
     */
    {
      match: (method, sub) => method === 'GET' && sub === '/workspaces',
      run: async (req, res, u) => {
        try {
          return sendJson(res, 200, { ok: true, workspaces: deps.workspaces.list(), projectRoot: deps.projectRoot })
        } catch (e) {
          return sendErr(res, e instanceof WorkspaceUnavailableError ? 503 : 500, '读工作区列表失败：' + errText(e))
        }
      },
    },
    {
      match: (method, sub) => method === 'GET' && sub === '/dialogs',
      run: async (req, res, u) => {
        return sendJson(res, 200, { ok: true, dialogs: listDialogs(deps.dialogsRoot, deps.stateDir, deps.workspaces, deps.projectRoot, deps.scenarioRoots) })
      },
    },
    /**
     * POST /workspace/link（2026-11-24，老板：项目跟工作区对不上，能不能手动挂）。
     *
     * 给**已有项目**补绑 / 改绑工作区（`.plan-board/workspace.json`）：
     *  - `{ dialog, workspaceId }`：挂到现成工作区；
     *  - `{ dialog, create: true }`：用这个项目目录现有建/取一个工作区（宿主 create 幂等）。
     * 项目与工作区一对一，所以只写绑定文件，不动板子内容。
     */
    {
      match: (method, sub) => method === 'POST' && sub === '/workspace/link',
      run: async (req, res, u) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const rawDialog = String(body.dialog ?? '').trim()
        if (rawDialog === '') return sendErr(res, 400, '需要 dialog（项目目录绝对路径）')
        const project = normDir(rawDialog)
        if (!existsSync(boardFile(project))) return sendErr(res, 404, '这个目录里没有项目板')
        let ws: WorkspaceSummary | null = null
        try {
          if (body.create === true) {
            ws = await deps.workspaces.create(project)
          } else {
            const id = String(body.workspaceId ?? '').trim()
            if (id === '') return sendErr(res, 400, '需要 workspaceId（或 create:true 用项目目录建一个）')
            ws = deps.workspaces.get(id) ?? null
            if (ws == null) return sendErr(res, 404, '找不到工作区：' + id + '（侧栏里删掉了？）')
          }
        } catch (e) {
          return sendErr(res, e instanceof WorkspaceUnavailableError ? 503 : 500, '工作区服务不可用：' + errText(e))
        }
        try {
          mkdirSync(join(project, '.plan-board'), { recursive: true })
          writeFileSyncRetry(workspaceLinkFile(project), JSON.stringify({
            workspaceId: ws.id, path: ws.path, title: ws.title, linkedAt: new Date().toISOString(),
          }, null, 2), 'utf8')
          appendEvent(project, { kind: 'board_edit', mode: 'workspace_link', workspaceId: ws.id, path: ws.path })
          invalidateDialogsCache(project)
        } catch (e) {
          return sendErr(res, 500, '写工作区绑定失败：' + errText(e))
        }
        return sendJson(res, 200, { ok: true, workspace: ws })
      },
    },
    // v0.17.1：构建标记给入口屏用（入口屏没有 project，拿不到 /state）。
    // 只回版本与两个文件的 mtime，不碰任何对话目录，鉴权走上面的 loopback 判定。
    {
      match: (method, sub) => method === 'GET' && sub === '/build',
      run: async (req, res, u) => {
        return sendJson(res, 200, { ok: true, build: buildInfo() })
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/dialog/create',
      run: async (req, res, u) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        let name = safeDialogName(String(body.name ?? ''))
        const scenarioName = String(body.scenario ?? '')
        const scenario = resolveScenarioByName(deps, scenarioName)
        if (scenario == null) {
          return sendErr(res, 400, '找不到场景：' + (scenarioName === '' ? '（未指定）' : scenarioName) + '；检查 scenarioRoots')
        }
        // v0.25.0：板型（preset）概念下线 —— 建板只走“场景框架 + 节点库”，body.preset 忽略
        // v0.26.0：项目与工作区一对一 —— 先定目录/工作区，再建板
        const mode = body.workspaceMode === 'existing' ? 'existing' : (body.workspaceMode === 'new' ? 'new' : '')
        let dir = ''
        let workspace: WorkspaceSummary | null = null
        if (mode === 'existing') {
          const id = String(body.workspaceId ?? '').trim()
          if (id === '') return sendErr(res, 400, '关联已有工作区需要 workspaceId')
          try {
            workspace = deps.workspaces.get(id) ?? null
          } catch (e) {
            return sendErr(res, e instanceof WorkspaceUnavailableError ? 503 : 500, '读工作区失败：' + errText(e))
          }
          if (workspace == null) return sendErr(res, 404, '找不到工作区：' + id + '（侧栏里删掉了？）')
          // 关联模式：名字留空 = 用工作区标题（标题不可用再用目录名）。
          // 工作区本身就是这个项目，没必要让老板把名字再手打一遍。
          if (name === '') name = safeDialogName(workspace.title)
          if (name === '') name = safeDialogName(baseName(workspace.path))
          if (name === '') return sendErr(res, 400, '这个工作区没有可用名字，请手动填一个项目名')
          dir = workspace.path
        } else if (mode === 'new') {
          if (name === '') return sendErr(res, 400, '需要项目名（新建工作区时目录名取项目名）')
          const slug = scenarioSlug(name)
          if (slug === '') return sendErr(res, 400, '项目名不能全是非法字符')
          const base = (deps.projectRoot ?? '') !== '' ? resolvePath(deps.projectRoot) : join(assetRootOf(deps), 'projects')
          dir = join(base, slug)
          try {
            mkdirSync(dir, { recursive: true })
          } catch (e) {
            return sendErr(res, 500, '建项目目录失败：' + dir + ' — ' + errText(e))
          }
          /**
           * 2026-11-24（老板：放弃每项目一个工作区）：新建项目只建目录 + 建板，
           * **不再**调 `workspaces.create` 注册工作区，也不写 `.plan-board/workspace.json`。
           * 侧栏分组统一交给「方案工作台会话」那一个工作区（见 scripts/fix-workspace-sessions.mjs）。
           */
        } else {
          // 旧口径（老调用方 / 老项目重建）：不绑工作区，建在对话根目录
          if (name === '') return sendErr(res, 400, '需要 name（对话名）')
          if (typeof body.dir === 'string' && body.dir.trim() !== '') {
            if (isUncPath(body.dir) || !isAbsolute(body.dir)) {
              return sendErr(res, 400, 'dir 必须是本机绝对路径（不允许网络共享路径）')
            }
            dir = resolvePath(body.dir)
          } else {
            const fallbackRoot = (deps.dialogsRoot ?? '') !== ''
              ? deps.dialogsRoot
              : ((deps.projectRoot ?? '') !== '' ? deps.projectRoot : join(assetRootOf(deps), 'projects'))
            dir = dialogDir(fallbackRoot, name)
          }
        }
        return await withLock(dir, () => {
          if (existsSync(boardFile(dir))) return sendErr(res, 409, '这个对话已经有节点表了，直接打开即可')
          let built
          try {
            built = buildBoard({ dir, name, goal: String(body.goal ?? ''), scenario })
          } catch (e) {
            return sendErr(res, 400, e instanceof Error ? e.message : String(e))
          }
          try { mkdirSync(join(dir, '.plan-board'), { recursive: true }) } catch { /* 已存在 */ }
          const initCat = normalizeProjectCategory(body.category)
          if (initCat !== '') {
            built.board.plan = { ...built.board.plan, category: initCat }
          }
          let finalVersion = save(dir, built.board, { backupFrom: 2, actor: 'solution:dialog_create' }).version
          try {
            ensureProjectDefaultCover(dir, assetRootOf(deps))
          } catch (e) {
            deps.log('init default project cover skipped: ' + errText(e))
          }
          if (scenario.knowledge != null) {
            try {
              const applied = applyScenarioKnowledgeToProject(assetRootOf(deps), dir, built.board, scenario.knowledge)
              if (applied.boardModified) finalVersion = built.board.version
            } catch (e) {
              deps.log('apply scenario knowledge skipped: ' + errText(e))
            }
          }
          rememberProject(deps.stateDir, dir, name)
          invalidateDialogsCache(dir)
          if (workspace != null) {
            // 绑定文件独立于 board：老板不用迁移，读不到也只是不归类
            try {
              writeFileSyncRetry(workspaceLinkFile(dir), JSON.stringify({
                workspaceId: workspace.id, path: workspace.path, title: workspace.title, linkedAt: new Date().toISOString(),
              }, null, 2) + '\n', 'utf8')
            } catch { /* 绑定写失败不挡建板 */ }
          }
          deps.log('dialog create ' + dir + ' scenario=' + scenario.name + ' preset=' + built.presetName + ' nodes=' + built.nodes
            + (workspace == null ? '' : ' workspace=' + workspace.title))
          return sendJson(res, 200, {
            ok: true, dir, scenario: scenario.name, preset: built.presetName,
            nodes: built.nodes, filled: built.filled.filled, cards: built.filled.cards, human: built.filled.human, version: finalVersion,
            workspace,
          })
        })
      },
    },
    /**
     * 首页「导入已有方案」第 1 步：上传文件 → 写入暂存目录 → 解析目录/正文/表格/图片/批注
     * + 软匹配节点库提示词 + 生成树预览默认值。
     */
    {
      match: (method, sub) => method === 'POST' && sub === '/project/import-preview',
      run: async (req, res, u) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req, 300 * 1024 * 1024)
        if (body == null) return sendErr(res, 400, 'JSON 体非法或超过 300MB 上限')
        const fileName = (typeof body.name === 'string' ? body.name : '').trim()
        const rawData = typeof body.data === 'string' ? body.data : ''
        if (fileName === '') return sendErr(res, 400, '需要 name（文件名）')
        if (!/\.(docx|md|txt)$/i.test(fileName)) {
          return sendErr(res, 400, '只支持 .docx / .md / .txt（.doc / .wps 请先在 Word 中另存为 .docx）：' + fileName)
        }
        if (rawData === '') return sendErr(res, 400, '需要 data（base64 或 data URL）')
        const ext = (/\.(docx|md|txt)$/i.exec(fileName)?.[1] ?? '').toLowerCase()
        const b64 = /^data:[^,]*,/.test(rawData) ? rawData.slice(rawData.indexOf(',') + 1) : rawData
        let buf: Buffer
        try { buf = Buffer.from(b64, 'base64') } catch (e) {
          return sendErr(res, 400, 'base64 解码失败：' + errText(e))
        }
        if (buf.length === 0) return sendErr(res, 400, '文件内容为空')
        if (buf.length > 200 * 1024 * 1024) return sendErr(res, 413, '文件超过 200MB 上限：' + String(buf.length) + ' 字节')

        const stagingRoot = join(deps.stateDir, 'import-staging')
        try {
          mkdirSync(stagingRoot, { recursive: true })
          // 清理超过 24 小时的过期暂存目录
          const cutoff = Date.now() - 24 * 3600 * 1000
          for (const entry of readdirSync(stagingRoot)) {
            const p = join(stagingRoot, entry)
            try {
              const st = statSync(p)
              if (st.mtimeMs < cutoff) rmSync(p, { recursive: true, force: true })
            } catch { /* 单个清理失败忽略 */ }
          }
        } catch { /* 暂存根目录创建在下面处理 */ }

        const stagingId = Date.now().toString(36) + '-' + randomBytes(6).toString('hex')
        const stagingDir = join(stagingRoot, stagingId)
        const original = join(stagingDir, '原文件.' + ext)
        try {
          mkdirSync(stagingDir, { recursive: true })
          writeFileSyncRetry(original, buf)
        } catch (e) {
          try { rmSync(stagingDir, { recursive: true, force: true }) } catch { /* ignore */ }
          return sendErr(res, 500, '写暂存文件失败：' + errText(e))
        }

        const parsedRes = ext === 'docx'
          ? await parseDocx({
            docxPath: original,
            mediaDir: join(stagingDir, 'media'),
            mediaRel: '_源/媒体',
            spawn: deps.spawn,
          })
          : parseMarkdownFile(original)

        if (!parsedRes.ok) {
          try { rmSync(stagingDir, { recursive: true, force: true }) } catch { /* ignore */ }
          return sendErr(res, 422, '解析失败：' + parsedRes.error)
        }

        const parsed: ParsedImport = { ...parsedRes.parsed, fileName }
        try {
          writeFileSyncRetry(join(stagingDir, 'parsed.json'), JSON.stringify(parsed, null, 2), 'utf8')
          writeFileSyncRetry(join(stagingDir, 'meta.json'), JSON.stringify({ fileName, ext, createdAt: new Date().toISOString() }, null, 2), 'utf8')
        } catch (e) {
          try { rmSync(stagingDir, { recursive: true, force: true }) } catch { /* ignore */ }
          return sendErr(res, 500, '保存解析暂存失败：' + errText(e))
        }

        const rawSc = typeof body.prereqScenario === 'string'
          ? body.prereqScenario.trim()
          : (typeof body.scenario === 'string' ? body.scenario.trim() : '')
        const optScenario = rawSc !== '' ? resolveScenarioLoose(deps, rawSc) : null
        const pluginRoot = resolvePluginRootFrom(import.meta.url)
        const nodesDir = resolveNodesDir({
          scenario: optScenario,
          scenarioRoots: deps.scenarioRoots,
          dataRoot: deps.dataRoot,
          pluginNodesDir: join(pluginRoot, 'library', 'nodes'),
        })
        const libMatches = matchSectionsToLibrary(parsed.sections, nodesDir)
        const defaultMaxTreeDepth = DEFAULT_IMPORT_MAX_TREE_DEPTH
        const folded = foldImportSections(parsed.sections, defaultMaxTreeDepth)
        const treeDefaults = suggestImportTree(folded.sections)
        const suggestedName = suggestProjectName(fileName)
        const prereqDefaults = summarizeDefaultPrereqs({
          scenarioRoots: deps.scenarioRoots,
          sectionTitles: parsed.sections.map((s) => s.title),
          dirForBuild: stagingDir,
          name: suggestedName,
          nodesDir,
        })
        return sendJson(res, 200, {
          ok: true,
          stagingId,
          suggestedName,
          parsed,
          defaultMaxTreeDepth,
          treeDefaults,
          libMatches,
          ...prereqDefaults,
        })
      },
    },
    /**
     * 首页「导入已有方案」第 2 步：按确认后的目录树直接建无场景项目板子、拷媒体与原件、落盘正文/v1/指令/批注。
     */
    {
      match: (method, sub) => method === 'POST' && sub === '/project/import-create',
      run: async (req, res, u) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const stagingId = typeof body.stagingId === 'string' ? body.stagingId.trim() : ''
        if (!/^[a-zA-Z0-9_-]{8,64}$/.test(stagingId)) {
          return sendErr(res, 400, 'stagingId 非法')
        }
        const stagingDir = join(deps.stateDir, 'import-staging', stagingId)
        const parsedPath = join(stagingDir, 'parsed.json')
        if (!existsSync(parsedPath)) {
          return sendErr(res, 404, '暂存解析结果不存在或已过期，请重新上传文件')
        }
        let parsed: ParsedImport
        let meta: { fileName: string; ext: string } = { fileName: '原文件.docx', ext: 'docx' }
        try {
          parsed = JSON.parse(readFileSync(parsedPath, 'utf8')) as ParsedImport
          const metaPath = join(stagingDir, 'meta.json')
          if (existsSync(metaPath)) {
            const m = JSON.parse(readFileSync(metaPath, 'utf8')) as { fileName?: string; ext?: string }
            meta = {
              fileName: typeof m.fileName === 'string' && m.fileName.trim() !== '' ? m.fileName.trim() : parsed.fileName,
              ext: typeof m.ext === 'string' && m.ext.trim() !== '' ? m.ext.trim() : 'docx',
            }
          }
        } catch (e) {
          return sendErr(res, 500, '读取暂存解析结果失败：' + errText(e))
        }

        const name = safeDialogName(String(body.name ?? ''))
        if (name === '') return sendErr(res, 400, '需要合法的项目名')
        const slug = scenarioSlug(name)
        if (slug === '') return sendErr(res, 400, '项目名不能全是非法字符')

        const rawItems = Array.isArray(body.items) ? (body.items as unknown[]) : []
        const items: ImportCreateItem[] = []
        for (const raw of rawItems) {
          if (raw == null || typeof raw !== 'object') continue
          const o = raw as Record<string, unknown>
          const i = Number(o.i)
          if (!Number.isInteger(i) || i < 0) continue
          items.push({
            i,
            include: o.include === true,
            ...(o.role === 'module' || o.role === 'task' ? { role: o.role } : {}),
            ...(typeof o.title === 'string' ? { title: o.title } : {}),
            ...(o.useLibPrompt === true ? { useLibPrompt: true } : {}),
            ...(typeof o.libKey === 'string' ? { libKey: o.libKey } : {}),
          })
        }
        if (!items.some((x) => x.include)) {
          return sendErr(res, 400, '请至少勾选一个章节进行导入')
        }
        const importComments = body.importComments !== undefined
          ? body.importComments !== false
          : (body.importCommentsAsNotes !== undefined ? body.importCommentsAsNotes === true : true)
        const maxTreeDepth = body.maxTreeDepth !== undefined
          ? normalizeImportMaxTreeDepth(Number(body.maxTreeDepth))
          : DEFAULT_IMPORT_MAX_TREE_DEPTH

        const pluginRoot = resolvePluginRootFrom(import.meta.url)
        const baseNodesDir = resolveNodesDir({
          scenario: null,
          scenarioRoots: deps.scenarioRoots,
          dataRoot: deps.dataRoot,
          pluginNodesDir: join(pluginRoot, 'library', 'nodes'),
        })

        const includePrereqs = body.includePrereqs !== false
        const prereqMode = typeof body.prereqMode === 'string' ? body.prereqMode.trim() : ''
        const rawPrereqSc = typeof body.prereqScenario === 'string'
          ? body.prereqScenario.trim()
          : (typeof body.scenario === 'string' ? body.scenario.trim() : '')
        let prereqScenario: Scenario | null = null
        if (includePrereqs && prereqMode !== 'default') {
          if (rawPrereqSc !== '') {
            prereqScenario = resolveScenarioLoose(deps, rawPrereqSc)
            if (prereqScenario == null) {
              return sendErr(res, 404, '找不到前置环节来源场景：' + rawPrereqSc)
            }
          } else {
            prereqScenario = resolveDefaultPrereqScenario({
              scenarioRoots: deps.scenarioRoots,
              sectionTitles: parsed.sections.map((s) => s.title),
              dirForBuild: stagingDir,
              name,
              nodesDir: baseNodesDir,
            }).best?.scenario ?? null
          }
        }

        const base = (deps.projectRoot ?? '') !== '' ? resolvePath(deps.projectRoot) : join(assetRootOf(deps), 'projects')
        const dir = join(base, slug)
        const nodesDir = prereqScenario != null
          ? resolveNodesDir({
            scenario: prereqScenario,
            scenarioRoots: deps.scenarioRoots,
            dataRoot: deps.dataRoot,
            pluginNodesDir: join(pluginRoot, 'library', 'nodes'),
          })
          : baseNodesDir
        const created = await executeImportCreateProject({
          dir,
          baseDir: base,
          name,
          parsed,
          mode: 'original',
          items,
          maxTreeDepth,
          nodesDir,
          assetRoot: assetRootOf(deps),
          includePrereqs,
          prereqScenario,
          mediaSourceDir: join(stagingDir, 'media'),
          originalFilePath: join(stagingDir, '原文件.' + meta.ext),
          originalFileName: meta.fileName,
          importComments,
          actor: 'solution:import_create',
          rememberProject: (d, n) => rememberProject(deps.stateDir, d, n),
          workspaces: deps.workspaces,
          cloudDaemon: deps.cloudDaemon,
          spawn: deps.spawn,
          platform: deps.platform,
          log: deps.log,
        })
        if (!created.ok) {
          const status = created.code === 'CONFLICT' ? 409 : created.code === 'INVALID' ? 400 : 500
          return sendErr(res, status, created.error)
        }
        invalidateDialogsCache(dir)
        try { rmSync(stagingDir, { recursive: true, force: true }) } catch { /* 清理失败不影响已建项目 */ }
        deps.log('project import-create ' + dir + ' modules=' + String(created.stats.modules)
          + ' done=' + String(created.stats.doneTasks) + ' planned=' + String(created.stats.plannedTasks)
          + ' libMatched=' + String(created.stats.libMatchedTasks)
          + (created.stats.prereqNodes > 0 ? ' prereqs=' + String(created.stats.prereqNodes) : ''))
        return sendJson(res, 200, { ok: true, dir, name, stats: created.stats })
      },
    },
    /**
     * 存量项目一键按同名补匹配节点库（0 Token 本地操作）：
     *  - `dryRun: true` 仅返回命中清单与跳过统计，绝不写盘；
     *  - `dryRun !== true` 落盘写入指令文件与缺失的 skills/acceptance/role/action，绝不改动正文与确认状态。
     */
    {
      match: (method, sub) => method === 'POST' && sub === '/project/match-library',
      run: async (req, res, u) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const rawDialog = targetOf(body)
        if (rawDialog === '') return sendErr(res, 400, '需要 dialog（项目目录绝对路径）')
        const dialog = normDir(rawDialog)
        if (!existsSync(dialog) || !existsSync(boardFile(dialog))) {
          return sendErr(res, 404, '项目或节点表不存在：' + dialog)
        }
        const dryRun = body.dryRun === true
        const overwriteCustom = body.overwriteCustom === true
        const addPrereqs = body.addPrereqs === true
        const syncForms = body.syncForms !== false
        const rawPrereqSc = typeof body.prereqScenario === 'string' ? body.prereqScenario.trim() : ''
        const explicitPrereqSc = rawPrereqSc !== '' ? resolveScenarioLoose(deps, rawPrereqSc) : null
        if (rawPrereqSc !== '' && explicitPrereqSc == null) {
          return sendErr(res, 404, '找不到前置环节来源场景：' + rawPrereqSc)
        }
        const pluginNodesDir = join(resolvePluginRootFrom(import.meta.url), 'library', 'nodes')

        const out = await withLock(dialog, () => {
          let loaded
          try {
            loaded = load(dialog)
          } catch (e) {
            return { ok: false as const, status: 500, error: '读取项目节点表失败：' + errText(e) }
          }
          if (loaded.errors.length > 0) {
            return { ok: false as const, status: 400, error: '节点表校验未通过：' + loaded.errors.slice(0, 3).join('；') }
          }
          const sc = resolveBoardScenario(loaded.board, deps.scenarioRoots)
          const nodesDir = resolveNodesDir({
            scenario: sc,
            scenarioRoots: deps.scenarioRoots,
            dataRoot: deps.dataRoot,
            pluginNodesDir,
          })
          const result = matchBoardUnitsToLibrary({
            dir: dialog,
            board: loaded.board,
            nodesDir,
            dryRun,
            overwriteCustom,
          })
          const formResult = syncForms
            ? syncBoardFormsFromLibrary({ board: loaded.board, nodesDir, dryRun })
            : { dryRun, nodesDir, formsScanned: 0, formsUpdated: 0, fieldsAdded: 0, updatedFormTitles: [], updatedUnitIds: [] }
          const missingPrereqs = !hasBoardPrereqNodes(loaded.board)
          const prereqSc = missingPrereqs
            ? (explicitPrereqSc
              ?? sc
              ?? resolveDefaultPrereqScenario({
                scenarioRoots: deps.scenarioRoots,
                sectionTitles: loaded.board.nodes.filter((n) => n.type === 'task').map((n) => n.title),
                dirForBuild: dialog,
                name: loaded.board.plan?.name,
                nodesDir,
              }).best?.scenario
              ?? null)
            : null
          const prereqDry = ensureBoardPrereqNodes({
            dir: dialog,
            board: loaded.board,
            nodesDir,
            prereqScenario: prereqSc,
            dryRun: true,
          })
          const prereqPreview = {
            willAdd: missingPrereqs ? prereqDry.added : 0,
            source: (prereqDry.source === 'scenario' ? 'scenario' : 'default') as 'scenario' | 'default',
            ...(prereqDry.scenarioName != null ? { scenarioName: prereqDry.scenarioName } : {}),
            titles: prereqDry.titles,
          }
          let prereqsAdded = 0
          if (!dryRun && addPrereqs && missingPrereqs) {
            const appliedPrereq = ensureBoardPrereqNodes({
              dir: dialog,
              board: loaded.board,
              nodesDir,
              prereqScenario: prereqSc,
              dryRun: false,
            })
            prereqsAdded = appliedPrereq.added
          }
          if (!dryRun && (result.applied > 0 || prereqsAdded > 0 || formResult.formsUpdated > 0)) {
            const saved = save(dialog, loaded.board, { actor: 'solution:match_library' })
            appendEvent(dialog, {
              kind: 'board_edit',
              mode: 'match_library',
              applied: result.applied,
              skippedCustom: result.skippedCustom,
              ...(prereqsAdded > 0 ? { prereqsAdded } : {}),
              ...(formResult.formsUpdated > 0 ? { formsUpdated: formResult.formsUpdated, fieldsAdded: formResult.fieldsAdded } : {}),
              version: saved.version,
            })
            invalidateStateSnapshot(dialog)
          }
          return { ok: true as const, result, formResult, missingPrereqs, prereqPreview, prereqsAdded }
        })
        if (!out.ok) return sendErr(res, out.status, out.error)
        if (!dryRun && (out.result.applied > 0 || out.prereqsAdded > 0 || out.formResult.formsUpdated > 0)) {
          try { deps.cloudDaemon?.notifyLocalProjectWrite(dialog) } catch { /* ignore */ }
          deps.log('project match-library ' + dialog + ' applied=' + String(out.result.applied)
            + ' skippedCustom=' + String(out.result.skippedCustom)
            + (out.prereqsAdded > 0 ? ' prereqsAdded=' + String(out.prereqsAdded) : '')
            + (out.formResult.formsUpdated > 0 ? ' formsUpdated=' + String(out.formResult.formsUpdated) + ' fieldsAdded=' + String(out.formResult.fieldsAdded) : ''))
        }
        return sendJson(res, 200, {
          ok: true,
          ...out.result,
          missingPrereqs: out.missingPrereqs,
          prereqPreview: out.prereqPreview,
          prereqsAdded: out.prereqsAdded,
          formsScanned: out.formResult.formsScanned,
          formsUpdated: out.formResult.formsUpdated,
          fieldsAdded: out.formResult.fieldsAdded,
          updatedFormTitles: out.formResult.updatedFormTitles,
        })
      },
    },
    /**
     * Prompt 260：只读查询项目前置环节预设（是否已有前置环节、推荐场景与可选前置场景套件列表）。
     */
    {
      match: (method, sub) => method === 'GET' && sub === '/project/prereq-presets',
      run: async (_req, res, u) => {
        const rawDialog = (u.searchParams.get('dialog') ?? u.searchParams.get('project') ?? '').trim()
        if (rawDialog === '') return sendErr(res, 400, '需要 dialog（项目目录绝对路径）')
        const dialog = normDir(rawDialog)
        if (!existsSync(dialog) || !existsSync(boardFile(dialog))) {
          return sendErr(res, 404, '项目或节点表不存在：' + dialog)
        }
        let loaded
        try {
          loaded = load(dialog)
        } catch (e) {
          return sendErr(res, 500, '读取项目节点表失败：' + errText(e))
        }
        if (loaded.errors.length > 0) {
          return sendErr(res, 400, '节点表校验未通过：' + loaded.errors.slice(0, 3).join('；'))
        }
        const sc = resolveBoardScenario(loaded.board, deps.scenarioRoots)
        const pluginNodesDir = join(resolvePluginRootFrom(import.meta.url), 'library', 'nodes')
        const nodesDir = resolveNodesDir({
          scenario: sc,
          scenarioRoots: deps.scenarioRoots,
          dataRoot: deps.dataRoot,
          pluginNodesDir,
        })
        const summary = summarizeDefaultPrereqs({
          scenarioRoots: deps.scenarioRoots,
          sectionTitles: loaded.board.nodes.filter((n) => n.type === 'task').map((n) => n.title),
          dirForBuild: dialog,
          name: loaded.board.plan?.name,
          nodesDir,
        })
        return sendJson(res, 200, {
          ok: true,
          hasPrereqs: hasBoardPrereqNodes(loaded.board),
          ...summary,
        })
      },
    },
    /**
     * Prompt 260：一键为存量/导入项目无损引入整套前置环节（前置章 + 子节点 + 依赖链 + 写作指令，自动置顶并触发云同步）。
     */
    {
      match: (method, sub) => method === 'POST' && sub === '/project/add-prereqs',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const rawDialog = targetOf(body)
        if (rawDialog === '') return sendErr(res, 400, '需要 dialog（项目目录绝对路径）')
        const dialog = normDir(rawDialog)
        if (!existsSync(dialog) || !existsSync(boardFile(dialog))) {
          return sendErr(res, 404, '项目或节点表不存在：' + dialog)
        }
        const prereqMode = typeof body.prereqMode === 'string' ? body.prereqMode.trim() : ''
        const rawPrereqSc = typeof body.prereqScenario === 'string' ? body.prereqScenario.trim() : ''
        const explicitPrereqSc = prereqMode !== 'default' && rawPrereqSc !== ''
          ? resolveScenarioLoose(deps, rawPrereqSc)
          : null
        if (prereqMode !== 'default' && rawPrereqSc !== '' && explicitPrereqSc == null) {
          return sendErr(res, 404, '找不到前置环节来源场景：' + rawPrereqSc)
        }
        const pluginNodesDir = join(resolvePluginRootFrom(import.meta.url), 'library', 'nodes')

        const out = await withLock(dialog, () => {
          let loaded
          try {
            loaded = load(dialog)
          } catch (e) {
            return { ok: false as const, status: 500, error: '读取项目节点表失败：' + errText(e) }
          }
          if (loaded.errors.length > 0) {
            return { ok: false as const, status: 400, error: '节点表校验未通过：' + loaded.errors.slice(0, 3).join('；') }
          }
          if (hasBoardPrereqNodes(loaded.board)) {
            return {
              ok: false as const,
              status: 409,
              error: '当前项目已包含前置环节，可在该章下继续添加节点或先删除后重新引入',
            }
          }
          const sc = resolveBoardScenario(loaded.board, deps.scenarioRoots)
          const baseNodesDir = resolveNodesDir({
            scenario: sc,
            scenarioRoots: deps.scenarioRoots,
            dataRoot: deps.dataRoot,
            pluginNodesDir,
          })
          const prereqSc = prereqMode === 'default'
            ? null
            : (explicitPrereqSc
              ?? sc
              ?? resolveDefaultPrereqScenario({
                scenarioRoots: deps.scenarioRoots,
                sectionTitles: loaded.board.nodes.filter((n) => n.type === 'task').map((n) => n.title),
                dirForBuild: dialog,
                name: loaded.board.plan?.name,
                nodesDir: baseNodesDir,
              }).best?.scenario
              ?? null)
          const nodesDir = prereqSc != null
            ? resolveNodesDir({
              scenario: prereqSc,
              scenarioRoots: deps.scenarioRoots,
              dataRoot: deps.dataRoot,
              pluginNodesDir,
            })
            : baseNodesDir
          const applied = ensureBoardPrereqNodes({
            dir: dialog,
            board: loaded.board,
            nodesDir,
            prereqScenario: prereqSc,
            dryRun: false,
          })
          if (applied.added <= 0) {
            return {
              ok: false as const,
              status: 409,
              error: '当前项目已包含前置环节，或未找到可引入的新前置节点',
            }
          }
          const check = lint(loaded.board)
          if (check.errors.length > 0) {
            return {
              ok: false as const,
              status: 400,
              error: '引入前置环节后节点表校验未通过：' + check.errors.slice(0, 3).join('；'),
            }
          }
          const saved = save(dialog, loaded.board, { actor: 'human:add_prereqs' })
          appendEvent(dialog, {
            kind: 'board_edit',
            mode: 'add_prereqs',
            added: applied.added,
            source: applied.source,
            ...(applied.scenarioName != null ? { scenarioName: applied.scenarioName } : {}),
            version: saved.version,
          })
          invalidateStateSnapshot(dialog)
          invalidateDialogsCache(dialog)
          return { ok: true as const, applied }
        })
        if (!out.ok) return sendErr(res, out.status, out.error)
        try { deps.cloudDaemon?.notifyLocalProjectWrite(dialog) } catch { /* ignore */ }
        deps.log('project add-prereqs ' + dialog + ' added=' + String(out.applied.added)
          + ' source=' + out.applied.source
          + (out.applied.scenarioName != null ? ' scenario=' + out.applied.scenarioName : ''))
        return sendJson(res, 200, {
          ok: true,
          added: out.applied.added,
          source: out.applied.source,
          ...(out.applied.scenarioName != null ? { scenarioName: out.applied.scenarioName } : {}),
          titles: out.applied.titles,
        })
      },
    },
    /**
     * POST /dialog/meta（Prompt 121-6）：项目元数据轻量更新（重命名 / 切换场景 / 解除场景绑定）。
     * 只更新 plan.board.json 的 plan.name 与 scenario 元数据，严禁改动 board.nodes 与任何已生成产物文件。
     */
    {
      match: (method, sub) => method === 'POST' && sub === '/dialog/meta',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const rawDialog = targetOf(body)
        const r = await updateProjectMeta(deps, rawDialog, {
          name: body.name,
          renameDir: body.renameDir !== false,
          scenarioId: body.scenarioId,
          starred: body.starred,
          category: body.category,
        })
        if (!r.ok) return sendErr(res, r.code, r.error)
        return sendJson(res, 200, r)
      },
    },
    /**
     * POST /dialog/delete（v0.26.3）：删项目板 —— 只删 `<项目>/.plan-board`（节点表、运行记录、工作区绑定），
     * 并把项目从工作台登记里摘掉；**目录与目录里的交付件/素材、侧栏工作区都保留**。
     * 正在跑的项目拒绝（先中止再删），避免删到一半还有子代理在写。
     */
    {
      match: (method, sub) => method === 'POST' && sub === '/dialog/delete',
      run: async (req, res, u) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const project = targetOf(body)
        if (project === '') return sendErr(res, 400, '需要 dialog（项目目录绝对路径）')
        if (!existsSync(project)) return sendErr(res, 404, '项目目录不存在：' + project)
        return await withLock(project, async () => {
          if (!existsSync(boardFile(project))) return sendErr(res, 404, '这个目录里没有项目板：' + project)
          if (isRunning(project)) return sendErr(res, 409, '这个项目正在跑，先「中止」再删除')
          if (hasActiveImSessionForProject(project)) {
            return sendErr(res, 409, '工作台助手正在该项目中对话或执行操作，请先停止对话后再删除项目')
          }
          const deleteFolder = body.deleteFolder === true
          if (deleteFolder) {
            const parentDir = normDir(dirname(project))
            const parentKey = dirKey(parentDir)
            const isManaged = (typeof deps.projectRoot === 'string' && deps.projectRoot.trim() !== '' && parentKey === dirKey(deps.projectRoot))
              || (typeof deps.dialogsRoot === 'string' && deps.dialogsRoot.trim() !== '' && parentKey === dirKey(deps.dialogsRoot))
            if (!isManaged) {
              return sendErr(res, 400, '外部目录不支持一并删除本地文件夹，仅支持移出工作台')
            }
          }
          let archivedBilling = 0
          try {
            archivedBilling = archiveProjectBillingBeforeDelete({
              stateDir: deps.stateDir,
              dataRoot: assetRootOf(deps),
              projectDir: project,
              dshHome: deps.dshHome,
              readSessionEvents: deps.readSessionEvents,
            }).archived
          } catch { /* 账单归档异常不阻断项目删除 */ }
          const boardDir = join(project, '.plan-board')
          try {
            await disposeAllRuntimeHandlesForProject(project)
          } catch { /* 句柄释放异常不阻断删除 */ }
          clearPendingConfirmsForProject(project, '项目已删除')
          let removed = false
          let deletedFolder = false
          if (deleteFolder) {
            try {
              rmSync(project, { recursive: true, force: true })
              removed = true
              deletedFolder = true
            } catch (e) {
              const code = (e as { code?: string }).code
              if (code === 'EBUSY' || code === 'EPERM' || code === 'EACCES') {
                return sendErr(res, 409, '项目文件夹正被其他程序占用（如 Word、WPS 或资源管理器），请关闭占用窗口后重试')
              }
              return sendErr(res, 500, '删除本地项目文件夹失败：' + errText(e))
            }
          } else if (existsSync(boardDir)) {
            try {
              rmSync(boardDir, { recursive: true, force: true })
              removed = true
            } catch (e) {
              return sendErr(res, 500, '删项目板失败：' + errText(e))
            }
          }
          const folderName = baseName(normDir(project))
          const deleteCloud = body.deleteCloud === true
          await forgetProject(deps.stateDir, project)
          invalidateStateSnapshot(project)
          invalidateDialogsCache(project)
          deps.cloudDaemon?.markProjectDeletedLocally(folderName)
          if (archivedBilling > 0) {
            try { deps.cloudDaemon?.notifyLocalAssetsWrite() } catch { /* ignore */ }
          }
          let deletedCloud = false
          let cloudDeleteWarning: string | undefined
          if (deleteCloud) {
            const cloudSt = getCloudStatus(deps.stateDir)
            const cloudProviderName = cloudSt.provider === 'huawei-obs'
              ? '华为云 OBS'
              : (cloudSt.provider === 'huawei-drive' ? '华为云空间' : 'OneDrive')
            try {
              if (cloudSt.connected) {
                deps.cloudDaemon?.beginManualSync()
                try {
                  const cloudRes = await deleteRemoteProject({
                    stateDir: deps.stateDir,
                    projectName: folderName,
                    fetchFn: deps.cloudFetch,
                  })
                  deletedCloud = cloudRes.deleted
                  deps.cloudDaemon?.onManualSyncResult({
                    scope: 'project',
                    action: 'delete_remote',
                    name: cloudRes.projectName,
                    projectDir: project,
                  })
                } finally {
                  deps.cloudDaemon?.endManualSync()
                }
              }
            } catch (e) {
              cloudDeleteWarning = `本地已删除，但清理 ${cloudProviderName} 云端备份失败（可稍后在「云同步」中手动删除）：` + errText(e)
            }
          }
          deps.log('dialog delete ' + project + ' board=' + String(removed) + ' folder=' + String(deletedFolder)
            + (deleteCloud ? ' cloud=' + String(deletedCloud) : ''))
          return sendJson(res, 200, {
            ok: true,
            dir: project,
            removed,
            deletedFolder,
            ...(deleteCloud ? { deletedCloud } : {}),
            ...(cloudDeleteWarning ? { cloudDeleteWarning } : {}),
          })
        })
      },
    },
    {
      match: (method, sub) => method === 'GET' && sub === '/projects',
      run: async (req, res, u) => {
        return sendJson(res, 200, { ok: true, projects: readProjects(deps.stateDir) })
      },
    },
  ]
}
