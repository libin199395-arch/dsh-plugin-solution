/**
 * 现代「导入已有方案建项目」共享服务（`adapter` 层）：
 *  - 供首页 `POST /project/import-preview` / `POST /project/import-create`（`routes/dialogs.ts`）
 *    与工作台助手 `solution_import_project` / `solution_project_action` 共用单源；
 *  - 覆盖：默认前置环节场景推荐、无盘预览（`previewImportedProject`）与落盘建项（`executeImportCreateProject`）。
 */
import { copyFileSync, existsSync, mkdirSync, readdirSync, statSync } from 'node:fs'
import { basename as baseName, dirname, join } from 'node:path'
import { writeFileSyncRetry } from '../fsretry.js'
import { recalculateMarkdownTables } from '../formula.js'
import { isDeliverableNode, lint, type Board, type Unit } from '../schema.js'
import { boardFile, save, withLock } from '../store.js'
import type { SpawnFn } from '../spawn.js'
import { outputAbs } from '../packet.js'
import { archiveVersion } from '../versions.js'
import type { ImportedComment, ImportedSection, ParsedImport } from '../docimport.js'
import { EMF_PREVIEW_DIR_NAME, isEmfOrWmfExt, preRasterizeEmfFiles } from '../emfraster.js'
import { composeMappedSectionBodies, foldImportSections, normTitle, normalizeImportMaxTreeDepth } from '../importfold.js'
import { importDocCommentsAsRevisionRound } from '../revisionstore.js'
import { buildBoard } from '../create.js'
import { ensureProjectDefaultCover } from '../coverlib.js'
import {
  buildDefaultPrereqNodes,
  buildImportedBoard,
  extractScenarioPrereqNodes,
  matchSectionsToLibrary,
  normLibTitle,
  suggestImportTree,
  suggestProjectName,
  type BuildImportedBoardStats,
  type ImportCreateItem,
} from '../projectimport.js'
import { parseScenario, scanScenarioRoots, type Scenario } from '../scenario.js'
import type { WorkspaceBridge } from '../workspaces.js'
import type { CloudSyncDaemon } from '../cloudsync-daemon.js'
import { errText } from './shared.js'

interface ScenarioDocNode {
  id: string
  title: string
  level: number
  kind: 'module' | 'task'
  parent: string | null
  unsupported?: string
}

interface ScenarioSectionMatch {
  i: number
  nodeId: string | null
  status: 'auto' | 'unique' | 'unmatched'
}

/** 提取板子文档序（模块 + 可承接正文的任务），用于按场景导入建项时的章节自动匹配 */
function scenarioBoardDocNodes(board: Board): ScenarioDocNode[] {
  const byParent = new Map<string | null, Unit[]>()
  const order = new Map<string, number>()
  board.nodes.forEach((n, i) => {
    order.set(n.id, i)
    const key = n.parent ?? null
    const arr = byParent.get(key) ?? []
    arr.push(n)
    byParent.set(key, arr)
  })
  for (const arr of byParent.values()) arr.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0))
  const out: ScenarioDocNode[] = []
  const walk = (parent: string | null, level: number): void => {
    for (const n of byParent.get(parent) ?? []) {
      if (n.status === 'canceled') continue
      if (n.type === 'module') {
        out.push({ id: n.id, title: n.title, level, kind: 'module', parent })
        walk(n.id, level + 1)
        continue
      }
      if (n.figure === true) continue
      if (n.form != null) continue
      const unsupported = (n.output ?? '').trim() === '' ? '没有产物路径' : undefined
      out.push({
        id: n.id,
        title: n.title,
        level,
        kind: 'task',
        parent,
        ...(unsupported != null ? { unsupported } : {}),
      })
    }
  }
  walk(null, 1)
  return out
}

/** 标题 + 层级序列 LCS：返回配对的 [导入下标, 板子下标] */
function alignScenarioTitles(imported: readonly ImportedSection[], boardItems: readonly ScenarioDocNode[]): Array<[number, number]> {
  const a = imported.map((s) => s.level + '|' + normTitle(s.title))
  const b = boardItems.map((x) => x.level + '|' + normTitle(x.title))
  const n = a.length
  const m = b.length
  if (n === 0 || m === 0 || n * m > 4_000_000) return []
  const w = m + 1
  const dp = new Uint32Array((n + 1) * w)
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      dp[i * w + j] = a[i] === b[j] ? dp[(i + 1) * w + j + 1] + 1 : Math.max(dp[(i + 1) * w + j], dp[i * w + j + 1])
    }
  }
  const pairs: Array<[number, number]> = []
  let i = 0
  let j = 0
  while (i < n && j < m) {
    if (a[i] === b[j]) { pairs.push([i, j]); i += 1; j += 1 }
    else if (dp[(i + 1) * w + j] >= dp[i * w + j + 1]) i += 1
    else j += 1
  }
  return pairs
}

/** 按场景建项时的自动章节匹配：LCS 优先（同名模块下沉唯一同名任务），未命中时按唯一同名或父标题消歧兜底 */
function resolveScenarioTaskMatches(
  parsed: ParsedImport,
  board: Board,
): {
  sections: ScenarioSectionMatch[]
  mappedTaskNodeByIndex: Map<number, string>
} {
  const sections = parsed.sections
  const items = scenarioBoardDocNodes(board)
  const pairs = alignScenarioTitles(sections, items)
  const itemById = new Map(items.map((x) => [x.id, x]))
  const childItems = new Map<string, ScenarioDocNode[]>()
  for (const it of items) {
    if (it.parent == null) continue
    const arr = childItems.get(it.parent) ?? []
    arr.push(it)
    childItems.set(it.parent, arr)
  }
  const descendantTask = (moduleId: string, key: string, used: ReadonlySet<string>): ScenarioDocNode | null => {
    const hits: ScenarioDocNode[] = []
    const walk = (id: string): void => {
      for (const k of childItems.get(id) ?? []) {
        if (k.kind === 'module') { walk(k.id); continue }
        if (k.unsupported == null && !used.has(k.id) && normTitle(k.title) === key) hits.push(k)
      }
    }
    walk(moduleId)
    return hits.length === 1 ? hits[0] : null
  }

  const nodeOfSection = new Map<number, string>()
  const usedNodes = new Set<string>()
  for (const [si, bi] of pairs) {
    const item = items[bi]
    const key = normTitle(sections[si].title)
    if (item.kind === 'module') {
      const hit = descendantTask(item.id, key, usedNodes)
      if (hit != null) {
        nodeOfSection.set(si, hit.id)
        usedNodes.add(hit.id)
      }
      continue
    }
    if (item.unsupported != null || usedNodes.has(item.id)) continue
    nodeOfSection.set(si, item.id)
    usedNodes.add(item.id)
  }

  const byTitle = new Map<string, ScenarioDocNode[]>()
  for (const it of items) {
    if (it.kind !== 'task' || it.unsupported != null) continue
    const k = normTitle(it.title)
    const arr = byTitle.get(k) ?? []
    arr.push(it)
    byTitle.set(k, arr)
  }
  const parentTitleOf = (it: ScenarioDocNode): string => {
    const p = it.parent == null ? null : itemById.get(it.parent)
    return p == null ? '' : normTitle(p.title)
  }
  const parentTitleOfSection = (i: number): string => {
    for (let j = i - 1; j >= 0; j -= 1) {
      if (sections[j].level < sections[i].level) return normTitle(sections[j].title)
    }
    return ''
  }

  const matches: ScenarioSectionMatch[] = []
  const mappedTaskNodeByIndex = new Map<number, string>()
  const nodeById = new Map(board.nodes.map((n) => [n.id, n]))
  const usedTaskNodes = new Set<string>()

  sections.forEach((s, i) => {
    let nodeId: string | null = nodeOfSection.get(i) ?? null
    let status: ScenarioSectionMatch['status'] = nodeId != null ? 'auto' : 'unmatched'
    if (nodeId == null) {
      const key = normTitle(s.title)
      const free = (byTitle.get(key) ?? []).filter((x) => !usedNodes.has(x.id))
      let pick: ScenarioDocNode | null = free.length === 1 ? free[0] : null
      if (pick == null && free.length > 1) {
        const up = parentTitleOfSection(i)
        const byParent = up === '' ? [] : free.filter((x) => parentTitleOf(x) === up)
        if (byParent.length === 1) pick = byParent[0]
      }
      if (pick != null) {
        usedNodes.add(pick.id)
        nodeId = pick.id
        status = 'unique'
      }
    }
    matches.push({ i, nodeId, status })
    if (nodeId != null) {
      const node = nodeById.get(nodeId)
      if (
        node != null
        && node.type === 'task'
        && node.figure !== true
        && node.form == null
        && node.status !== 'canceled'
        && !usedTaskNodes.has(node.id)
      ) {
        mappedTaskNodeByIndex.set(s.i, node.id)
        usedTaskNodes.add(node.id)
      }
    }
  })

  return { sections: matches, mappedTaskNodeByIndex }
}

/** 构造章节父索引与祖先拆节去重提取器 */
function createSectionTextExtractor(
  secs: readonly ImportedSection[],
  effectiveByIndex?: ReadonlyMap<number, ImportedSection>,
): {
  writtenSections: Set<number>
  textForSection: (i: number) => string
} {
  const secParent: number[] = []
  for (let i = 0; i < secs.length; i += 1) {
    let p = -1
    for (let j = i - 1; j >= 0; j -= 1) {
      if (secs[j].level < secs[i].level) { p = j; break }
    }
    secParent.push(p)
  }
  const isDescendantOf = (anc: number, i: number): boolean => {
    let p = secParent[i] ?? -1
    while (p >= 0) {
      if (p === anc) return true
      p = secParent[p] ?? -1
    }
    return false
  }
  const writtenSections = new Set<number>()
  const textForSection = (i: number): string => {
    const sec = effectiveByIndex?.get(i) ?? secs[i]
    if (sec == null) return ''
    const full = sec.bodyMd.trim()
    const desc = [...writtenSections].filter((j) => j !== i && isDescendantOf(i, j))
    if (desc.length === 0) return full
    const paras = full.split('\n\n')
    const drop = new Set<number>()
    for (const j of desc) {
      const child = secs[j]
      if (child == null) continue
      const depth = Math.max(2, Math.min(9, child.level - sec.level + 1))
      const marker = '#'.repeat(depth) + ' ' + child.rawTitle
      const start = paras.findIndex((p) => p.trim() === marker)
      if (start < 0) continue
      let end = paras.length
      for (let k = start + 1; k < paras.length; k += 1) {
        const m = /^(#{1,9})\s/.exec(paras[k].trim())
        if (m != null && m[1].length <= depth) { end = k; break }
      }
      for (let k = start; k < end; k += 1) drop.add(k)
    }
    if (drop.size === 0) return full
    return paras.filter((_, k) => !drop.has(k)).join('\n\n').trim() || full
  }
  return { writtenSections, textForSection }
}

export interface ProjectImportPreviewSummary {
  mode: 'scenario' | 'original'
  name: string
  suggestedName: string
  scenario: string
  sectionsCount: number
  maxTreeDepth?: number
  foldedSubheadingsCount?: number
  matchedDoneNodes: number
  pendingNodes: number
  libMatchedSections: number
  prereqNodesCount?: number
  unmatchedWithBodyCount: number
  unmatchedTitles: string[]
  unmatchedSummary: string
  matchedPairs: Array<{ sectionIndex: number; sectionTitle: string; nodeId: string; nodeTitle: string }>
}

export interface PrereqScenarioSummary {
  name: string
  count: number
  titles: string[]
}

export interface DefaultPrereqResolution {
  best: { scenario: Scenario; name: string; count: number; titles: string[] } | null
  candidates: PrereqScenarioSummary[]
}

/**
 * 遍历工作台场景根，筛选含 `doc === false` 非 deliverable 前置环节的场景；
 * 若存在多个，优先选章节标题与当前导入文档同名命中数最高者（平局取首个）；无则返回 `best: null`（触发内置通用前置兜底）。
 */
export function resolveDefaultPrereqScenario(opts: {
  scenarioRoots: string[]
  sectionTitles?: readonly string[]
  dirForBuild?: string
  name?: string
  nodesDir?: string
}): DefaultPrereqResolution {
  const scanned = scanScenarioRoots(opts.scenarioRoots ?? [])
  const sectionSet = new Set(
    (opts.sectionTitles ?? [])
      .map((t) => normLibTitle(String(t ?? '')))
      .filter((t) => t !== ''),
  )
  const dirForBuild = opts.dirForBuild ?? '.'
  const list: Array<{ scenario: Scenario; name: string; count: number; titles: string[]; hits: number }> = []

  for (const s of scanned.scenarios) {
    let sc: Scenario
    try {
      sc = parseScenario(s.dir)
    } catch {
      continue
    }
    try {
      const extracted = extractScenarioPrereqNodes({
        dir: dirForBuild,
        name: opts.name || sc.name,
        scenario: sc,
        fallbackNodesDir: opts.nodesDir,
      })
      if (extracted.nodes.length === 0) continue
      const taskTitles = extracted.nodes.filter((n) => n.type === 'task').map((n) => n.title)
      const titles = taskTitles.length > 0 ? taskTitles : extracted.nodes.map((n) => n.title)
      const prereqIds = new Set(extracted.nodes.map((n) => n.id))
      let hits = 0
      if (sectionSet.size > 0) {
        try {
          const built = buildBoard({ dir: dirForBuild, name: opts.name || sc.name, goal: '', scenario: sc })
          const seenNorm = new Set<string>()
          for (const n of built.board.nodes) {
            if (n.type !== 'task' || n.status === 'canceled' || n.doc === false || prereqIds.has(n.id) || isDeliverableNode(built.board.nodes, n)) continue
            const nt = normLibTitle(n.title)
            if (nt !== '' && !seenNorm.has(nt) && sectionSet.has(nt)) {
              seenNorm.add(nt)
              hits += 1
            }
          }
        } catch { /* 单场景建板失败不影响前置候选 */ }
      }
      list.push({
        scenario: sc,
        name: sc.name,
        count: extracted.nodes.length,
        titles,
        hits,
      })
    } catch { /* 忽略无法提取前置环节的场景 */ }
  }

  let best: (typeof list)[number] | null = null
  for (const item of list) {
    if (best == null || item.hits > best.hits) best = item
  }
  return {
    best: best != null ? { scenario: best.scenario, name: best.name, count: best.count, titles: best.titles } : null,
    candidates: list.map(({ name, count, titles }) => ({ name, count, titles })),
  }
}

/** 汇总默认前置环节预览元数据（场景优先，无则回落内置通用 p0+q20） */
export function summarizeDefaultPrereqs(opts: {
  scenarioRoots: string[]
  sectionTitles?: readonly string[]
  dirForBuild?: string
  name?: string
  nodesDir?: string
}): {
  defaultPrereqScenario: string
  defaultPrereqNodes: number
  defaultPrereqTitles: string[]
  prereqScenarios: PrereqScenarioSummary[]
} {
  const res = resolveDefaultPrereqScenario(opts)
  if (res.best != null) {
    return {
      defaultPrereqScenario: res.best.name,
      defaultPrereqNodes: res.best.count,
      defaultPrereqTitles: res.best.titles,
      prereqScenarios: res.candidates,
    }
  }
  const fallback = buildDefaultPrereqNodes({ name: opts.name })
  const taskTitles = fallback.filter((n) => n.type === 'task').map((n) => n.title)
  return {
    defaultPrereqScenario: '',
    defaultPrereqNodes: fallback.length,
    defaultPrereqTitles: taskTitles.length > 0 ? taskTitles : fallback.map((n) => n.title),
    prereqScenarios: res.candidates,
  }
}

/** 纯 TS 导入建项目预览：绝不写盘，汇总识别章节、自动匹配直标完成节点、待生成节点与未匹配摘要 */
export function previewImportedProject(opts: {
  parsed: ParsedImport
  name?: string
  mode: 'scenario' | 'original'
  scenario?: Scenario | null
  includePrereqs?: boolean
  prereqScenario?: Scenario | null
  maxTreeDepth?: number
  dirForBuild: string
  nodesDir: string
}): ProjectImportPreviewSummary {
  const suggestedName = suggestProjectName(opts.parsed.fileName)
  const name = (opts.name ?? '').trim() || suggestedName
  const libMatches = matchSectionsToLibrary(opts.parsed.sections, opts.nodesDir)
  const libMatchedSections = libMatches.filter((m) => m != null).length

  if (opts.mode === 'scenario' && opts.scenario != null) {
    const built = buildBoard({ dir: opts.dirForBuild, name, goal: '', scenario: opts.scenario })
    const { sections: matchRows, mappedTaskNodeByIndex } = resolveScenarioTaskMatches(opts.parsed, built.board)
    const composed = composeMappedSectionBodies({
      sections: opts.parsed.sections,
      mappedTaskNodeByIndex,
    })
    const nodeById = new Map(built.board.nodes.map((n) => [n.id, n]))
    const matchedNodeIds = new Set<string>()
    const matchedPairs: ProjectImportPreviewSummary['matchedPairs'] = []
    const unmatchedTitles: string[] = []

    for (const row of matchRows) {
      const sec = opts.parsed.sections[row.i]
      if (sec == null) continue
      const eff = composed.effectiveByIndex.get(sec.i) ?? sec
      const hasBody = eff.bodyMd.trim() !== ''
      if (row.nodeId != null) {
        const node = nodeById.get(row.nodeId)
        if (
          node != null
          && node.type === 'task'
          && node.status !== 'canceled'
          && node.figure !== true
          && node.form == null
          && (node.output ?? '').trim() !== ''
          && hasBody
          && !matchedNodeIds.has(node.id)
        ) {
          matchedNodeIds.add(node.id)
          matchedPairs.push({
            sectionIndex: sec.i,
            sectionTitle: sec.title,
            nodeId: node.id,
            nodeTitle: node.title,
          })
        }
      } else if (!composed.absorbedBy.has(sec.i) && row.status === 'unmatched' && hasBody) {
        unmatchedTitles.push(sec.title)
      }
    }

    const docTasks = built.board.nodes.filter(
      (n) => n.type === 'task' && n.status !== 'canceled' && !isDeliverableNode(built.board.nodes, n),
    )
    const matchedDoneNodes = matchedNodeIds.size
    const pendingNodes = Math.max(0, docTasks.length - matchedDoneNodes)
    const unmatchedWithBodyCount = unmatchedTitles.length
    const unmatchedSummary = unmatchedWithBodyCount === 0
      ? '文档中有正文的章节均已匹配或归入上级章节'
      : `共 ${unmatchedWithBodyCount} 个带正文章节未匹配到场景预设节点（如：${unmatchedTitles.slice(0, 5).join('、')}），原文档将保留在项目 _源/导入原件/ 供后续按需参考或补充`

    return {
      mode: 'scenario',
      name,
      suggestedName,
      scenario: opts.scenario.name,
      sectionsCount: opts.parsed.sections.length,
      matchedDoneNodes,
      pendingNodes,
      libMatchedSections,
      unmatchedWithBodyCount,
      unmatchedTitles: unmatchedTitles.slice(0, 12),
      unmatchedSummary,
      matchedPairs: matchedPairs.slice(0, 40),
    }
  }

  const effectiveDepth = normalizeImportMaxTreeDepth(opts.maxTreeDepth)
  const folded = foldImportSections(opts.parsed.sections, effectiveDepth)
  const foldedByOrigIdx = new Map(folded.sections.map((s) => [s.i, s]))
  const treeDefaults = suggestImportTree(folded.sections)
  let matchedDoneNodes = 0
  let pendingNodes = 0
  for (const item of treeDefaults) {
    if (!item.include) continue
    const sec = foldedByOrigIdx.get(item.i)
    if (sec == null) continue
    if (item.role === 'module') {
      if (item.hasLeadBody) matchedDoneNodes += 1
      else if (item.hasPlannedLead === true) pendingNodes += 1
    } else if (sec.bodyMd.trim() !== '') {
      matchedDoneNodes += 1
    } else {
      pendingNodes += 1
    }
  }
  let prereqNodesCount = 0
  let prereqFromScenario = false
  const wantPrereqs = opts.includePrereqs !== false
  const prereqSc = wantPrereqs ? (opts.prereqScenario ?? opts.scenario ?? null) : null
  if (wantPrereqs) {
    let prereqNodes: Unit[] = []
    if (prereqSc != null) {
      try {
        const extracted = extractScenarioPrereqNodes({
          dir: opts.dirForBuild,
          name,
          scenario: prereqSc,
          fallbackNodesDir: opts.nodesDir,
        })
        prereqNodes = extracted.nodes
        if (prereqNodes.length > 0) prereqFromScenario = true
      } catch { /* 前置环节预览提取失败时回退内置通用前置 */ }
    }
    if (prereqNodes.length === 0) {
      prereqNodes = buildDefaultPrereqNodes({ name })
    }
    prereqNodesCount = prereqNodes.length
    pendingNodes += prereqNodes.filter((n) => n.type === 'task').length
  }
  const prereqHint = prereqNodesCount > 0
    ? (prereqFromScenario
      ? `，另带入场景前置环节 ${prereqNodesCount} 项（不进正文合稿）`
      : `，另带入通用前置环节 ${prereqNodesCount} 项（不进正文合稿）`)
    : ''
  const unmatchedSummary = folded.foldedTotal > 0
    ? `按原文档目录直接建树（共识别 ${opts.parsed.sections.length} 个标题，按第 ${effectiveDepth} 级拆分得到 ${folded.sections.length} 个目录节点，其余 ${folded.foldedTotal} 个深层子标题已完整识别并折入对应上级节点正文不会丢失，其中 ${libMatchedSections} 节匹配到节点库写作提示词${prereqHint}）`
    : `按原文档目录直接建树（保留全部 ${folded.sections.length} 个章节，其中 ${libMatchedSections} 节匹配到节点库写作提示词${prereqHint}）`
  return {
    mode: 'original',
    name,
    suggestedName,
    scenario: prereqSc?.name ?? opts.scenario?.name ?? '',
    sectionsCount: opts.parsed.sections.length,
    maxTreeDepth: effectiveDepth,
    foldedSubheadingsCount: folded.foldedTotal,
    matchedDoneNodes,
    pendingNodes,
    libMatchedSections,
    ...(prereqNodesCount > 0 ? { prereqNodesCount } : {}),
    unmatchedWithBodyCount: 0,
    unmatchedTitles: [],
    unmatchedSummary,
    matchedPairs: [],
  }
}

export interface ExecuteImportCreateProjectOpts {
  dir: string
  baseDir?: string
  name: string
  parsed: ParsedImport
  mode: 'scenario' | 'original'
  scenario?: Scenario | null
  /** mode=original 时可选引入前置环节（doc === false && deliverable !== true） */
  includePrereqs?: boolean
  /** mode=original 时前置环节来源场景 */
  prereqScenario?: Scenario | null
  items?: readonly ImportCreateItem[]
  /** mode=original 时目录树最大拆分深度（默认 4，9 表示全部展开） */
  maxTreeDepth?: number
  nodesDir: string
  /** 资产根目录（用于读取全局封面库以初始化默认项目封面） */
  assetRoot?: string
  mediaSourceDir?: string
  originalFilePath?: string
  originalFileName?: string
  importComments?: boolean
  actor?: string
  rememberProject?: (dir: string, name: string) => void
  workspaces?: WorkspaceBridge
  cloudDaemon?: Pick<CloudSyncDaemon, 'notifyLocalProjectWrite'>
  spawn?: SpawnFn
  platform?: NodeJS.Platform
  log?: (msg: string) => void
}

export type ExecuteImportCreateProjectResult =
  | {
    ok: true
    dir: string
    name: string
    mode: 'scenario' | 'original'
    scenario: string
    board: Board
    stats: BuildImportedBoardStats
    totalNodes: number
    unmatchedWithBody: number
  }
  | {
    ok: false
    code: 'CONFLICT' | 'INVALID' | 'IO_ERROR'
    error: string
  }

/**
 * 导入已有方案建项目的共用纯 TS 落盘执行函数（首页 `/project/import-create` 与原生工具 `solution_import_project` 共用）：
 *  - 创建项目目录并在项目写锁内防重；
 *  - 复制提取媒体到 `_源/媒体/`、保留原件到 `_源/导入原件/`；
 *  - `mode === 'original'`：调用 `buildImportedBoard` 按原文档目录直接建树落盘；
 *  - `mode === 'scenario'`：按所选场景建板，自动匹配章节写入正文与 v1 归档并标为 `done`；
 *  - 校验板子、落盘 `plan.board.json`、登记项目并通知云同步。
 */
export async function executeImportCreateProject(
  opts: ExecuteImportCreateProjectOpts,
): Promise<ExecuteImportCreateProjectResult> {
  const { dir, name, parsed, mode, nodesDir } = opts
  const importComments = opts.importComments !== false
  const actor = opts.actor ?? 'solution:import_create'

  if (mode === 'scenario' && opts.scenario == null) {
    return { ok: false, code: 'INVALID', error: '按场景导入模式必须提供有效场景对象' }
  }
  if (existsSync(boardFile(dir))) {
    return { ok: false, code: 'CONFLICT', error: '这个项目目录已经有节点表了，请换一个项目名' }
  }
  try {
    mkdirSync(dir, { recursive: true })
  } catch (e) {
    return { ok: false, code: 'IO_ERROR', error: '建项目目录失败：' + dir + ' — ' + errText(e) }
  }

  const locked = await withLock(dir, (): ExecuteImportCreateProjectResult => {
    if (existsSync(boardFile(dir))) {
      return { ok: false, code: 'CONFLICT', error: '这个项目目录已经有节点表了，请换一个项目名' }
    }
    try {
      // 1) 复制已提取的媒体文件到 <dir>/_源/媒体/
      const mediaSrc = opts.mediaSourceDir ?? ''
      if (mediaSrc !== '' && existsSync(mediaSrc)) {
        const destMedia = join(dir, '_源', '媒体')
        mkdirSync(destMedia, { recursive: true })
        for (const fname of readdirSync(mediaSrc)) {
          if (fname.startsWith('.tmp-')) continue
          const src = join(mediaSrc, fname)
          if (!statSync(src).isFile()) continue
          const dst = join(destMedia, fname)
          if (!existsSync(dst)) copyFileSync(src, dst)
        }
      }

      // 2) 保留原文件到 <dir>/_源/导入原件/<fileName>
      const origSrc = opts.originalFilePath ?? ''
      if (origSrc !== '' && existsSync(origSrc)) {
        const origDir = join(dir, '_源', '导入原件')
        mkdirSync(origDir, { recursive: true })
        const rawName = opts.originalFileName || parsed.fileName || baseName(origSrc)
        const safeOrigName = baseName(rawName).replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').trim() || '原文件.docx'
        copyFileSync(origSrc, join(origDir, safeOrigName))
      }

      if (mode === 'original') {
        const effectiveDepth = normalizeImportMaxTreeDepth(opts.maxTreeDepth)
        const items: readonly ImportCreateItem[] = opts.items != null && opts.items.length > 0
          ? opts.items
          : (() => {
            const folded = foldImportSections(parsed.sections, effectiveDepth)
            const tree = suggestImportTree(folded.sections)
            const libMatches = matchSectionsToLibrary(parsed.sections, nodesDir)
            return tree.map((t) => {
              const m = libMatches[t.i]
              return {
                i: t.i,
                include: t.include,
                role: t.role,
                ...(m != null ? { useLibPrompt: true, libKey: m.key } : {}),
              }
            })
          })()

        const wantPrereqs = opts.includePrereqs !== false
        const prereqScenario = wantPrereqs
          ? (opts.prereqScenario ?? opts.scenario ?? null)
          : null
        const built = buildImportedBoard({
          dir,
          name,
          parsed,
          items,
          nodesDir,
          maxTreeDepth: effectiveDepth,
          importComments,
          includePrereqs: wantPrereqs,
          prereqScenario,
        })
        const { errors } = lint(built.board)
        if (errors.length > 0) {
          return { ok: false, code: 'INVALID', error: '生成节点表校验未通过：' + errors.slice(0, 3).join('；') }
        }
        mkdirSync(join(dir, '.plan-board'), { recursive: true })
        save(dir, built.board, { backupFrom: 2, actor })
        try {
          ensureProjectDefaultCover(dir, opts.assetRoot ?? '')
        } catch (e) {
          opts.log?.('init default project cover skipped: ' + errText(e))
        }
        opts.rememberProject?.(dir, name)
        return {
          ok: true,
          dir,
          name,
          mode: 'original',
          scenario: '',
          board: built.board,
          stats: built.stats,
          totalNodes: built.board.nodes.length,
          unmatchedWithBody: 0,
        }
      }

      // mode === 'scenario'：按所选场景建板并写入已匹配章节正文与提取图片
      const sc = opts.scenario!
      const builtScenario = buildBoard({ dir, name, goal: '', scenario: sc })
      const board = builtScenario.board
      const { sections: matchRows, mappedTaskNodeByIndex } = resolveScenarioTaskMatches(parsed, board)
      const composed = composeMappedSectionBodies({
        sections: parsed.sections,
        mappedTaskNodeByIndex,
      })
      const byNode = new Map<string, number>()
      let unmatchedWithBody = 0
      for (const row of matchRows) {
        const sec = parsed.sections[row.i]
        if (sec == null) continue
        const eff = composed.effectiveByIndex.get(sec.i) ?? sec
        if (row.nodeId != null && !byNode.has(row.nodeId)) {
          byNode.set(row.nodeId, row.i)
        } else if (
          row.nodeId == null
          && !composed.absorbedBy.has(sec.i)
          && row.status === 'unmatched'
          && eff.bodyMd.trim() !== ''
        ) {
          unmatchedWithBody += 1
        }
      }

      const { writtenSections, textForSection } = createSectionTextExtractor(parsed.sections, composed.effectiveByIndex)
      const matchedIds = [...byNode.keys()].sort((a, b) => {
        const ia = byNode.get(a)
        const ib = byNode.get(b)
        const la = ia != null ? (parsed.sections[ia]?.level ?? 0) : 0
        const lb = ib != null ? (parsed.sections[ib]?.level ?? 0) : 0
        return lb - la
      })

      const nowIso = new Date().toISOString()
      let doneTasks = 0
      const imageKeys = new Set<string>()
      const commentEntries: Array<{ unitId: string; sectionTitle: string; comments: readonly ImportedComment[] }> = []

      for (const id of matchedIds) {
        const node = board.nodes.find((n) => n.id === id)
        if (node == null || node.type !== 'task' || node.status === 'canceled') continue
        if (node.figure === true || node.form != null) continue
        const si = byNode.get(id)
        if (si == null) continue
        const section = composed.effectiveByIndex.get(si) ?? parsed.sections[si]
        if (section == null || section.bodyMd.trim() === '') continue
        const outAbs = outputAbs(dir, node.output)
        if (outAbs === '') continue
        const text = textForSection(si)
        mkdirSync(dirname(outAbs), { recursive: true })
        writeFileSyncRetry(outAbs, recalculateMarkdownTables(text).text, 'utf8')
        const arch = archiveVersion(dir, node, 'import', 0, { note: '导入方案：' + parsed.fileName })
        if (!arch.ok) {
          return { ok: false, code: 'IO_ERROR', error: '归档初始版本失败（' + id + '）：' + String(arch.error) }
        }
        node.status = 'done'
        node.confirmed = false
        node.evidence = [
          ...(Array.isArray(node.evidence) ? node.evidence : []),
          { check: 'file', path: node.output, ok: true, at: nowIso, note: 'import:project' },
        ]
        node.updatedAt = nowIso
        writtenSections.add(si)
        doneTasks += 1
        for (const img of section.images) {
          imageKeys.add(img.sha1 !== '' ? img.sha1 : img.relPath)
        }
        if (importComments && section.comments.length > 0) {
          commentEntries.push({ unitId: id, sectionTitle: node.title, comments: section.comments })
        }
      }

      const { errors } = lint(board)
      if (errors.length > 0) {
        return { ok: false, code: 'INVALID', error: '生成节点表校验未通过：' + errors.slice(0, 3).join('；') }
      }
      mkdirSync(join(dir, '.plan-board'), { recursive: true })
      save(dir, board, { backupFrom: 2, actor })
      try {
        ensureProjectDefaultCover(dir, opts.assetRoot ?? '')
      } catch (e) {
        opts.log?.('init default project cover skipped: ' + errText(e))
      }
      opts.rememberProject?.(dir, name)

      const commentRes = commentEntries.length > 0
        ? importDocCommentsAsRevisionRound(dir, { fileName: parsed.fileName, entries: commentEntries })
        : null
      const docTasks = board.nodes.filter(
        (n) => n.type === 'task' && n.status !== 'canceled' && !isDeliverableNode(board.nodes, n),
      )
      const modules = board.nodes.filter((n) => n.type === 'module' && n.status !== 'canceled').length
      const plannedTasks = Math.max(0, docTasks.length - doneTasks)

      return {
        ok: true,
        dir,
        name,
        mode: 'scenario',
        scenario: sc.name,
        board,
        stats: {
          modules,
          doneTasks,
          plannedTasks,
          libMatchedTasks: 0,
          prereqNodes: 0,
          images: imageKeys.size,
          notes: 0,
          commentsCount: commentRes?.count ?? 0,
          ...(commentRes != null ? { commentRoundId: commentRes.roundId } : {}),
        },
        totalNodes: board.nodes.length,
        unmatchedWithBody,
      }
    } catch (e) {
      return { ok: false, code: 'IO_ERROR', error: '创建导入项目失败：' + errText(e) }
    }
  })

  if (!locked.ok) return locked

  // 导入建项目后，若 _源/媒体 中含 EMF/WMF 矢量图，单进程批量预热高清 PNG 预览缓存（静默容错）
  try {
    const destMedia = join(dir, '_源', '媒体')
    if (existsSync(destMedia)) {
      const cacheDir = join(destMedia, EMF_PREVIEW_DIR_NAME)
      const emfItems = readdirSync(destMedia)
        .filter((f) => isEmfOrWmfExt(f))
        .map((f) => join(destMedia, f))
        .filter((p) => { try { return statSync(p).isFile() } catch { return false } })
        .map((inputPath) => ({ inputPath, cacheDir }))
      if (emfItems.length > 0) {
        await preRasterizeEmfFiles(emfItems, {
          spawn: opts.spawn,
          platform: opts.platform,
          log: opts.log,
        })
      }
    }
  } catch { /* 静默容错，不阻断导入建项目主流程 */ }

  if (opts.cloudDaemon != null) {
    try {
      opts.cloudDaemon.notifyLocalProjectWrite(dir)
    } catch { /* 云同步通知失败不影响本地创建 */ }
  }

  return locked
}
