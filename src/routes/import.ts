/**
 * 导入方案组路由（从 routes.ts 搬出，纯搬运：路径、字段名、状态码、文案、执行顺序均未改）。
 *
 * 包含：/import/batches、/import/batch、/import/parse、/import/upload、/import/map、
 * /import/compare、/import/diff、/import/apply、/import/discard、/import/media。
 */
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { basename as baseName, dirname, isAbsolute, join, resolve as resolvePath } from 'node:path'
import { writeFileSyncRetry } from '../fsretry.js'
import { recalculateMarkdownTables } from '../formula.js'
import { isInside } from '../editmedia.js'
import { artifactPathOf, isDeliverableNode, lint, type Board, type Unit } from '../schema.js'
import { appendEvent, boardFile, load, save, withLock } from '../store.js'
import type { SpawnFn } from '../spawn.js'
import { outputAbs } from '../packet.js'
import { archiveVersion, artifactSha1 } from '../versions.js'
import { findMergeVersion, readMergeNodeSnapshot } from '../mergeversions.js'
import { parseDocx, parseMarkdownFile, type ImportedComment, type ImportedSection, type ParsedImport } from '../docimport.js'
import { EMF_PREVIEW_DIR_NAME, isEmfOrWmfExt, preRasterizeEmfFiles, rasterizeEmfToPng } from '../emfraster.js'
import { composeMappedSectionBodies, foldImportSections, normalizeImportMaxTreeDepth } from '../importfold.js'
import { autoMapping, compareImported, normTitle, parentSuggestions, resolveMappedTaskNodes } from '../impmap.js'
import {
  batchDir, batchFile, isSafeBatchId, makeBatchDir, makeBatchId, readImportIndex, readMapping,
  readParsed, readResult, removeBatch, upsertBatch, writeMapping, writeParsed, writeResult,
  type ImportBatchEntry, type ImportResult,
} from '../importstore.js'
import { importDocCommentsAsRevisionRound } from '../revisionstore.js'
import { addUnit } from '../edit.js'
import { buildBoard } from '../create.js'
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
import { ensureUnifiedWorkspace, UNIFIED_WORKSPACE_TITLE, type WorkspaceBridge } from '../workspaces.js'
import type { CloudSyncDaemon } from '../cloudsync-daemon.js'
import {
  errText, isUncPath, projectOf, readBody, sameOrigin, sendErr, sendJson, targetOf,
  type RouteDeps, type RouteHandler,
} from './shared.js'

export interface ImportCtx {
  deps: RouteDeps
}

/** 读节点产物正文（不存在/空 → 空串；基线比对用） */
function artifactTextOf(project: string, node: Unit): string {
  const abs = outputAbs(project, node.output)
  if (abs === '') return ''
  try { return readFileSync(abs, 'utf8') } catch { return '' }
}

/**
 * 比对基线：当前产物 / 某一版合稿的"各节快照"。
 * 合稿基线里没有某节点快照时退回当前产物 —— 否则会把"当年没存快照的节"误判成整节删除。
 */
function importBaseline(project: string, board: Board, baseline: number | undefined): { label: string; texts: Map<string, string> } {
  const texts = new Map<string, string>()
  if (baseline != null) {
    for (const node of board.nodes) {
      if (node.type !== 'task') continue
      const snap = readMergeNodeSnapshot(project, baseline, node.id)
      texts.set(node.id, snap.ok ? snap.bytes.toString('utf8') : artifactTextOf(project, node))
    }
    return { label: '合稿 v' + String(baseline), texts }
  }
  for (const node of board.nodes) {
    if (node.type !== 'task') continue
    texts.set(node.id, artifactTextOf(project, node))
  }
  return { label: '当前产物', texts }
}

/** 把落盘的 mapping.json 转成 compareImported 需要的 Map（只覆盖用户动过的节） */
function savedMappingOf(project: string, batchId: string): Map<number, string | null> {
  const saved = readMapping(project, batchId)
  const m = new Map<number, string | null>()
  for (const s of saved.sections) m.set(s.i, s.nodeId)
  return m
}

/** 把批次里的原件解析成 ParsedImport + 自动映射，并落 parsed.json（parse / upload 共用） */
async function parseIntoBatch(input: {
  project: string
  batchId: string
  original: string
  ext: string
  fileName: string
  board: Board
  spawn: SpawnFn
  platform?: NodeJS.Platform
  log?: (msg: string) => void
}): Promise<
  | { ok: true; parsed: ParsedImport; plan: ReturnType<typeof autoMapping> }
  | { ok: false; error: string }
> {
  const mediaDir = join(input.project, '_源', '媒体')
  const pr = input.ext === 'docx'
    ? await parseDocx({
      docxPath: input.original,
      mediaDir,
      mediaRel: '_源/媒体',
      spawn: input.spawn,
      timeoutMs: 120000,
    })
    : parseMarkdownFile(input.original)
  if (!pr.ok) return { ok: false, error: pr.error }
  // Windows 导入 docx 含 EMF/WMF 矢量图时，单进程批量预热高清 PNG 预览缓存（静默容错）
  if (input.ext === 'docx') {
    const seen = new Set<string>()
    const emfItems: Array<{ inputPath: string; cacheDir: string }> = []
    let hasBin = false
    const cacheDir = join(mediaDir, EMF_PREVIEW_DIR_NAME)
    for (const sec of pr.parsed.sections) {
      for (const img of sec.images) {
        if (img.ext === 'bin') { hasBin = true; continue }
        if (!isEmfOrWmfExt(img.ext)) continue
        const abs = join(mediaDir, baseName(img.relPath.replace(/\\/g, '/')))
        if (seen.has(abs) || !existsSync(abs)) continue
        seen.add(abs)
        emfItems.push({ inputPath: abs, cacheDir })
      }
    }
    if (emfItems.length > 0) {
      try {
        const ready = await preRasterizeEmfFiles(emfItems, {
          spawn: input.spawn,
          platform: input.platform,
          log: input.log,
        })
        if (ready >= emfItems.length && !hasBin) {
          pr.parsed.warnings = pr.parsed.warnings.filter((w) => !w.includes('EMF/WMF 矢量图'))
        }
      } catch { /* 静默容错，不阻断导入主流程 */ }
    }
  }
  // 解析器看到的是批次里的副本（原文件.docx）；展示的应是用户选的那份文件名
  pr.parsed.fileName = input.fileName
  try {
    writeParsed(input.project, input.batchId, pr.parsed)
  } catch (e) {
    return { ok: false, error: '写解析结果失败：' + errText(e) }
  }
  return { ok: true, parsed: pr.parsed, plan: autoMapping(pr.parsed, input.board) }
}

/** 构造章节父索引与祖先拆节去重提取器（`/import/apply` 与新建导入项目共用） */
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
 * Prompt 252：遍历工作台场景根，筛选含 `doc === false` 非 deliverable 前置环节的场景；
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

/** Prompt 252：汇总默认前置环节预览元数据（场景优先，无则回落内置通用 p0+q20） */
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
    const { plan, mappedTaskNodeByIndex } = resolveMappedTaskNodes(opts.parsed, built.board)
    const composed = composeMappedSectionBodies({
      sections: opts.parsed.sections,
      mappedTaskNodeByIndex,
    })
    const nodeById = new Map(built.board.nodes.map((n) => [n.id, n]))
    const matchedNodeIds = new Set<string>()
    const matchedPairs: ProjectImportPreviewSummary['matchedPairs'] = []
    const unmatchedTitles: string[] = []

    for (const row of plan.sections) {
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
      : `共 ${unmatchedWithBodyCount} 个带正文章节未匹配到场景预设节点（如：${unmatchedTitles.slice(0, 5).join('、')}），原文档将保留在项目 _源/导入原件/ 供后续按需导入或补充`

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
 *  - 校验板子、落盘 `plan.board.json`、登记项目、按需注册统一工作区并通知云同步。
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
      const { plan, mappedTaskNodeByIndex } = resolveMappedTaskNodes(parsed, board)
      const composed = composeMappedSectionBodies({
        sections: parsed.sections,
        mappedTaskNodeByIndex,
      })
      const byNode = new Map<string, number>()
      let unmatchedWithBody = 0
      for (const row of plan.sections) {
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
        const arch = archiveVersion(dir, node, 'manual', 0, { note: '导入方案：' + parsed.fileName })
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

  if (opts.workspaces != null && (opts.baseDir ?? '').trim() !== '') {
    try {
      await ensureUnifiedWorkspace(opts.workspaces, opts.baseDir!, UNIFIED_WORKSPACE_TITLE)
    } catch { /* 工作区注册失败不阻断建项目 */ }
  }
  if (opts.cloudDaemon != null) {
    try {
      opts.cloudDaemon.notifyLocalProjectWrite(dir)
    } catch { /* 云同步通知失败不影响本地创建 */ }
  }

  return locked
}

export function createImportHandlers(ctx: ImportCtx): RouteHandler[] {
  const { deps } = ctx
  return [
    {
      match: (method, sub) => method === 'GET' && sub === '/import/batches',
      run: async (req, res, u) => {
        const project = projectOf(u)
        if (project === '') return sendErr(res, 400, '需要 dialog 查询参数（对话目录绝对路径）')
        if (!existsSync(project)) return sendErr(res, 404, '项目目录不存在：' + project)
        return sendJson(res, 200, { ok: true, imports: readImportIndex(project).imports })
      },
    },
    /** 打开一个历史批次（不重新解析）：返回批次元数据 + parsed.json 是否还在 */
    {
      match: (method, sub) => method === 'GET' && sub === '/import/batch',
      run: async (req, res, u) => {
        const project = projectOf(u)
        const batchId = u.searchParams.get('batchId') ?? ''
        if (project === '' || !existsSync(project)) return sendErr(res, 400, '需要有效的 dialog')
        if (!isSafeBatchId(batchId)) return sendErr(res, 400, '需要合法的 batchId')
        const entry = readImportIndex(project).imports.find((x) => x.batchId === batchId) ?? null
        if (entry == null) return sendErr(res, 404, '导入批次不存在：' + batchId)
        return sendJson(res, 200, {
          ok: true,
          batch: entry,
          hasParsed: existsSync(batchFile(project, batchId, 'parsed.json')),
          result: readResult(project, batchId),
        })
      },
    },
    /**
     * 导入 docx：复制原件 → 解析（文字/表格/图片/批注/修订）→ 自动映射 → 落批次。
     * 同一 sha1 且已有 parsed.json 的批次直接复用，避免大文档重复解析。
     */
    {
      match: (method, sub) => method === 'POST' && sub === '/import/parse',
      run: async (req, res, u) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const project = targetOf(body)
        const raw = typeof body.path === 'string' ? body.path.trim() : ''
        const reparseId = typeof body.reparse === 'string' ? body.reparse.trim() : ''
        if (project === '' || !existsSync(project)) return sendErr(res, 400, '需要有效的 dialog（对话目录绝对路径）')
        /**
         * 重新解析已存在的批次（2026-11-19 加）：解析器升级后（如"目 录"识别、映射改口径），
         * 旧批次的 parsed.json 不会自己变。这里用批次里的原文件重跑一遍，
         * **并清空人工映射** —— 章节序号会因为"目录不再进树"整体前移，留着会错位。
         */
        if (raw === '' && reparseId !== '') {
          if (!isSafeBatchId(reparseId)) return sendErr(res, 400, 'batchId 非法')
          let loadedRe
          try { loadedRe = load(project) } catch (e) {
            const code = (e as { code?: string }).code
            return sendErr(res, code === 'BOARD_NOT_FOUND' ? 404 : 500, e instanceof Error ? e.message : String(e))
          }
          const entry = readImportIndex(project).imports.find((x) => x.batchId === reparseId)
          if (entry == null) return sendErr(res, 404, '批次不存在：' + reparseId)
          let original = ''
          let reExt = ''
          for (const t of ['docx', 'md', 'txt']) {
            const p = batchFile(project, reparseId, '原文件.' + t)
            if (existsSync(p)) { original = p; reExt = t; break }
          }
          if (original === '') return sendErr(res, 404, '这个批次里没有原文件（可能被清理过），请重新上传')
          const re = await parseIntoBatch({
            project, batchId: reparseId, original, ext: reExt,
            fileName: entry.fileName, board: loadedRe.board, spawn: deps.spawn,
            platform: deps.platform, log: deps.log,
          })
          if (!re.ok) return sendErr(res, 422, '重新解析失败：' + re.error)
          try {
            writeMapping(project, reparseId, { updatedAt: new Date().toISOString(), sections: [] })
          } catch { /* 映射清不掉不阻断：compare 会按 i 找不到就忽略 */ }
          upsertBatch(project, {
            ...entry,
            sections: re.parsed.sections.length,
            mapped: re.plan.sections.filter((s) => s.nodeId != null).length,
          })
          return sendJson(res, 200, {
            ok: true, reparsed: true, batchId: reparseId, parsed: re.parsed, plan: re.plan, mappingCleared: true,
          })
        }
        if (raw === '') return sendErr(res, 400, '需要 path（docx / md / txt 的绝对路径，或项目内相对路径）')
        if (isUncPath(raw)) return sendErr(res, 400, 'path 不允许使用网络共享路径')
        if (!existsSync(boardFile(project))) return sendErr(res, 404, '这个目录里没有项目板')
        if (!/\.(docx|md|txt)$/i.test(raw)) return sendErr(res, 400, '只支持 .docx / .md / .txt（.doc/.pdf 请先另存为 .docx）：' + raw)
        const src = isAbsolute(raw) ? resolvePath(raw) : resolvePath(join(project, raw))
        if (!isAbsolute(raw) && !isInside(resolvePath(project), src)) {
          return sendErr(res, 403, '相对路径越界：只能读取项目目录内的文件')
        }
        const ext = (/\.(docx|md|txt)$/i.exec(raw)?.[1] ?? '').toLowerCase()
        try {
          if (!existsSync(src) || !statSync(src).isFile()) return sendErr(res, 400, '文件不存在或不是文件：' + src)
        } catch (e) {
          return sendErr(res, 400, '读不到文件：' + errText(e))
        }
        let loaded
        try { loaded = load(project) } catch (e) {
          const code = (e as { code?: string }).code
          return sendErr(res, code === 'BOARD_NOT_FOUND' ? 404 : 500, e instanceof Error ? e.message : String(e))
        }
        let sha1 = ''
        try { sha1 = createHash('sha1').update(readFileSync(src)).digest('hex') } catch (e) {
          return sendErr(res, 400, '读原文件失败：' + errText(e))
        }
        const index = readImportIndex(project)
        const reuse = index.imports.find((x) => x.sha1 === sha1 && readParsed(project, x.batchId) != null)
        if (reuse != null) {
          const parsed = readParsed(project, reuse.batchId)
          if (parsed != null) {
            const plan = autoMapping(parsed, loaded.board)
            return sendJson(res, 200, { ok: true, reused: true, batchId: reuse.batchId, parsed, plan })
          }
        }
        const baseId = makeBatchId(sha1)
        const batchId = makeBatchDir(project, baseId)
        const original = batchFile(project, batchId, '原文件.' + ext)
        try {
          copyFileSync(src, original)
          // 微信/邮件来的 docx 常带只读属性：解析只读不影响，但留着也读得到；这里不改属性
        } catch (e) {
          try { rmSync(batchDir(project, batchId), { recursive: true, force: true }) } catch { /* ignore */ }
          return sendErr(res, 500, '复制原文件失败：' + errText(e))
        }
        const parsed = await parseIntoBatch({
          project, batchId, original, ext,
          fileName: src.replace(/\\/g, '/').split('/').pop() ?? ('原文件.' + ext),
          board: loaded.board,
          spawn: deps.spawn,
          platform: deps.platform,
          log: deps.log,
        })
        if (!parsed.ok) {
          try { rmSync(batchDir(project, batchId), { recursive: true, force: true }) } catch { /* ignore */ }
          return sendErr(res, 422, '解析失败：' + parsed.error)
        }
        const pr = parsed
        const plan = parsed.plan
        const entry: ImportBatchEntry = {
          batchId,
          file: src,
          fileName: pr.parsed.fileName,
          sha1,
          bytes: pr.parsed.bytes,
          at: new Date().toISOString(),
          sections: pr.parsed.sections.length,
          mapped: plan.sections.filter((s) => s.nodeId != null).length,
        }
        try { upsertBatch(project, entry) } catch (e) {
          deps.log('import index write failed: ' + errText(e))
        }
        appendEvent(project, { kind: 'import_parsed', batchId, file: pr.parsed.fileName, sections: entry.sections, mapped: entry.mapped })
        return sendJson(res, 200, { ok: true, reused: false, batchId, parsed: pr.parsed, plan })
      },
    },
    /**
     * 直接上传文件（v0.31.1）：浏览器不好拿到绝对路径，`<input type=file>` 读成 base64 发过来。
     * 与 `/import/parse` 走同一条解析/映射/落批次通路，只是原件的来源不同。
     */
    {
      match: (method, sub) => method === 'POST' && sub === '/import/upload',
      run: async (req, res, u) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req, 300 * 1024 * 1024)
        if (body == null) return sendErr(res, 400, 'JSON 体非法或超过 300MB 上限')
        const project = targetOf(body)
        const name = (typeof body.name === 'string' ? body.name : '').trim()
        const rawData = typeof body.data === 'string' ? body.data : ''
        if (project === '' || !existsSync(project)) return sendErr(res, 400, '需要有效的 dialog（对话目录绝对路径）')
        if (name === '') return sendErr(res, 400, '需要 name（文件名）')
        if (!/\.(docx|md|txt)$/i.test(name)) return sendErr(res, 400, '只支持 .docx / .md / .txt（.doc/.pdf 请先另存为 .docx）：' + name)
        if (rawData === '') return sendErr(res, 400, '需要 data（base64 或 data URL）')
        const ext = (/\.(docx|md|txt)$/i.exec(name)?.[1] ?? '').toLowerCase()
        const b64 = /^data:[^,]*,/.test(rawData) ? rawData.slice(rawData.indexOf(',') + 1) : rawData
        let buf: Buffer
        try { buf = Buffer.from(b64, 'base64') } catch (e) {
          return sendErr(res, 400, 'base64 解码失败：' + errText(e))
        }
        if (buf.length === 0) return sendErr(res, 400, '文件内容为空')
        if (buf.length > 200 * 1024 * 1024) return sendErr(res, 413, '文件超过 200MB 上限：' + String(buf.length) + ' 字节')
        let loaded
        try { loaded = load(project) } catch (e) {
          const code = (e as { code?: string }).code
          return sendErr(res, code === 'BOARD_NOT_FOUND' ? 404 : 500, e instanceof Error ? e.message : String(e))
        }
        const sha1 = createHash('sha1').update(buf).digest('hex')
        const index = readImportIndex(project)
        const reuse = index.imports.find((x) => x.sha1 === sha1 && readParsed(project, x.batchId) != null)
        if (reuse != null) {
          const parsed = readParsed(project, reuse.batchId)
          if (parsed != null) {
            const plan = autoMapping(parsed, loaded.board)
            return sendJson(res, 200, { ok: true, reused: true, batchId: reuse.batchId, parsed, plan })
          }
        }
        const batchId = makeBatchDir(project, makeBatchId(sha1))
        const original = batchFile(project, batchId, '原文件.' + ext)
        try {
          writeFileSyncRetry(original, buf)
        } catch (e) {
          try { rmSync(batchDir(project, batchId), { recursive: true, force: true }) } catch { /* ignore */ }
          return sendErr(res, 500, '写原文件失败：' + errText(e))
        }
        const parsed = await parseIntoBatch({
          project, batchId, original, ext, fileName: name, board: loaded.board, spawn: deps.spawn,
          platform: deps.platform, log: deps.log,
        })
        if (!parsed.ok) {
          try { rmSync(batchDir(project, batchId), { recursive: true, force: true }) } catch { /* ignore */ }
          return sendErr(res, 422, '解析失败：' + parsed.error)
        }
        const plan = parsed.plan
        const entry: ImportBatchEntry = {
          batchId,
          file: name,
          fileName: parsed.parsed.fileName,
          sha1,
          bytes: parsed.parsed.bytes,
          at: new Date().toISOString(),
          sections: parsed.parsed.sections.length,
          mapped: plan.sections.filter((s) => s.nodeId != null).length,
        }
        try { upsertBatch(project, entry) } catch (e) {
          deps.log('import index write failed: ' + errText(e))
        }
        appendEvent(project, { kind: 'import_parsed', batchId, file: parsed.parsed.fileName, sections: entry.sections, mapped: entry.mapped, via: 'upload' })
        return sendJson(res, 200, { ok: true, reused: false, batchId, parsed: parsed.parsed, plan })
      },
    },
    /** 保存人工映射（只存覆盖；约定见 importstore.SavedMapping） */
    {
      match: (method, sub) => method === 'POST' && sub === '/import/map',
      run: async (req, res, u) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const project = targetOf(body)
        const batchId = typeof body.batchId === 'string' ? body.batchId : ''
        if (project === '' || !isSafeBatchId(batchId)) return sendErr(res, 400, '需要 dialog 与合法的 batchId')
        const parsed = readParsed(project, batchId)
        if (parsed == null) return sendErr(res, 404, '批次不存在或解析结果缺失：' + batchId)
        let loaded
        try { loaded = load(project) } catch (e) {
          const code = (e as { code?: string }).code
          return sendErr(res, code === 'BOARD_NOT_FOUND' ? 404 : 500, e instanceof Error ? e.message : String(e))
        }
        const rows = Array.isArray(body.sections) ? body.sections as unknown[] : []
        const sections: Array<{ i: number; nodeId: string | null }> = []
        const used = new Map<string, number>()
        for (const raw of rows) {
          if (raw == null || typeof raw !== 'object') continue
          const r = raw as Record<string, unknown>
          const i = Number(r.i)
          if (!Number.isInteger(i) || i < 0 || i >= parsed.sections.length) return sendErr(res, 400, '导入节序号越界：' + String(r.i))
          const nodeId = r.nodeId == null ? null : String(r.nodeId)
          if (nodeId != null) {
            const node = loaded.board.nodes.find((n) => n.id === nodeId)
            if (node == null) return sendErr(res, 400, '节点不存在：' + nodeId)
            if (node.type !== 'task' || node.figure === true || node.form != null) {
              return sendErr(res, 400, '这个节点不支持导入（图/表单/模块）：' + nodeId)
            }
            if (used.has(nodeId)) {
              return sendErr(res, 409, '两个导入章节挂到了同一个节点，先改掉再保存：' + nodeId + '（第 ' + String(used.get(nodeId)) + ' 与 ' + String(i) + ' 节）')
            }
            used.set(nodeId, i)
          }
          sections.push({ i, nodeId })
        }
        sections.sort((a, b) => a.i - b.i)
        const baseline = Number(body.baseline)
        const saved = {
          updatedAt: new Date().toISOString(),
          sections,
          ...(Number.isInteger(baseline) && baseline >= 1 ? { baseline } : {}),
        }
        // F-22：加锁并先校验有效映射重复（409），确认无冲突后再 writeMapping + upsertBatch
        return await withLock(project, () => {
          const plan = autoMapping(parsed, loaded.board)
          const overrides = new Map<number, string | null>()
          for (const s of sections) overrides.set(s.i, s.nodeId)
          // 保存前按"自动 + 覆盖"重算一遍有效映射：重复挂同一个节点必须当场挡（否则采纳时只能取一个，静默丢另一节）
          const effective = new Map<string, number>()
          for (const s of plan.sections) {
            const nodeId = overrides.has(s.i) ? overrides.get(s.i) : s.nodeId
            if (nodeId == null) continue
            if (effective.has(nodeId)) {
              return sendErr(res, 409, '两个导入章节挂到了同一个节点，先改掉再保存：' + nodeId +
                '（第 ' + String(effective.get(nodeId)) + ' 与 ' + String(s.i) + ' 节）')
            }
            effective.set(nodeId, s.i)
          }
          try { writeMapping(project, batchId, saved) } catch (e) {
            return sendErr(res, 500, '保存映射失败：' + errText(e))
          }
          const mapped = effective.size
          const index = readImportIndex(project)
          const entry = index.imports.find((x) => x.batchId === batchId)
          if (entry != null) {
            upsertBatch(project, {
              ...entry, mapped,
              ...(saved.baseline != null ? { baseline: saved.baseline } : {}),
            })
          }
          return sendJson(res, 200, { ok: true, mapped, saved })
        })
      },
    },
    /**
     * 逐节比对：返回状态统计 + 每节摘要（正文懒加载，`/import/diff` 单节取）。
     * baseline：不传 = 当前产物；数字 = 某版合稿快照。
     */
    {
      match: (method, sub) => method === 'POST' && sub === '/import/compare',
      run: async (req, res, u) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const project = targetOf(body)
        const batchId = typeof body.batchId === 'string' ? body.batchId : ''
        if (project === '' || !isSafeBatchId(batchId)) return sendErr(res, 400, '需要 dialog 与合法的 batchId')
        const parsed = readParsed(project, batchId)
        if (parsed == null) return sendErr(res, 404, '批次不存在或解析结果缺失：' + batchId)
        let loaded
        try { loaded = load(project) } catch (e) {
          const code = (e as { code?: string }).code
          return sendErr(res, code === 'BOARD_NOT_FOUND' ? 404 : 500, e instanceof Error ? e.message : String(e))
        }
        const saved = readMapping(project, batchId)
        const hasExplicitBaseline = Object.prototype.hasOwnProperty.call(body, 'baseline')
        const baselineRaw = hasExplicitBaseline
          ? (body.baseline == null || body.baseline === '' ? NaN : Number(body.baseline))
          : (saved.baseline ?? NaN)
        const baseline = Number.isInteger(baselineRaw) && baselineRaw >= 1 ? baselineRaw : undefined
        if (baseline != null) {
          const entry = findMergeVersion(project, baseline)
          if (entry == null) return sendErr(res, 409, '合稿版本 v' + String(baseline) + ' 不存在，先重新选择基线')
        }
        const base = importBaseline(project, loaded.board, baseline)
        const overrides = savedMappingOf(project, batchId)
        const cmp = compareImported({ parsed, board: loaded.board, mapping: overrides, baseline: base.texts })
        const { plan: planForSuggest, mappedTaskNodeByIndex } = resolveMappedTaskNodes(parsed, loaded.board, overrides)
        const composed = composeMappedSectionBodies({
          sections: parsed.sections,
          mappedTaskNodeByIndex,
        })
        // v0.33.0：未映射节给"父模块建议"（导入侧上级标题对上的模块），并带上模块清单供手选
        const parents = parentSuggestions(parsed, loaded.board, planForSuggest)
        const modules = loaded.board.nodes
          .filter((n) => n.type === 'module' && n.status !== 'canceled')
          .map((n) => ({
            id: n.id,
            title: n.title,
            parentTitle: (n.parent == null ? '' : loaded.board.nodes.find((x) => x.id === n.parent)?.title) ?? '',
          }))
        /**
         * 每节带上"对比时**当前产物**的 sha1"：采纳时用它挡"对比之后产物被改过"。
         *
         * v0.34.9 修：以前算的是**基线正文**的 sha1 ——
         *  - 节点还没有产物（only-import）时基线是空串，发出去是 sha1('') = da39…，
         *    而采纳时 artifactSha1 对"文件不存在"返回 ''，两者永远不等 → 新节/带图的新节
         *    一定被判"对比之后产物被改过"，采纳被跳过；
         *  - 基线选的是合稿某版时，基线正文也不是当前产物。
         * 现在按 artifacts 的实际读取口径算；读不到就是 ''（客户端据此不发 guard）。
         */
        const nodeById = new Map(loaded.board.nodes.map((n) => [n.id, n]))
        const cmpSections = cmp.sections.map((r) => {
          const n = r.nodeId == null ? null : nodeById.get(r.nodeId) ?? null
          return {
            ...r,
            baseSha1: n == null ? '' : artifactSha1(project, n),
            // v0.34.9：nested 也给父模块建议（界面"拆出来单独采纳"要用）
            ...(r.nodeId == null ? { suggestParent: parents.get(r.i) ?? null } : {}),
          }
        })
        // 三列弹窗中间列要直接渲染修订模式：把映射上的每一节左右正文一次带回。
        // v0.33.0 起**未映射的节也带 right**（left 为空）：界面要预览"新建节点会写进什么"。
        // v0.34.9：nested 也带正文 —— 界面"拆出来单独采纳"时要预览会写进什么叫什么
        // Prompt 267：已映射节点与未映射 <=4 级祖先返回归拢后的有效正文；nested 子节保留自身独立子树正文
        const bodies = cmp.sections
          .filter((r) => r.status !== 'unsupported')
          .map((r) => ({
            i: r.i,
            left: r.nodeId == null ? '' : (base.texts.get(r.nodeId) ?? ''),
            right: composed.effectiveByIndex.get(r.i)?.bodyMd ?? parsed.sections[r.i]?.bodyMd ?? '',
          }))
        return sendJson(res, 200, {
          ok: true,
          batchId,
          baseline: baseline ?? null,
          baselineLabel: base.label,
          meta: { fileName: parsed.fileName, sha1: parsed.sha1, bytes: parsed.bytes, parsedAt: parsed.parsedAt, warnings: parsed.warnings, stats: parsed.stats },
          sections: parsed.sections.map((s) => {
            const eff = composed.effectiveByIndex.get(s.i) ?? s
            return {
              i: s.i, level: s.level, rawTitle: s.rawTitle, title: s.title, path: s.path,
              startLine: s.startLine, endLine: s.endLine,
              images: eff.images.map((x) => ({ sha8: x.sha8, relPath: x.relPath, alt: x.alt, width: x.width, height: x.height })),
              comments: eff.comments, revisions: eff.revisions, warnings: eff.warnings,
            }
          }),
          bodies,
          /** 可选的父模块（导入新建节点用；已排除取消的模块） */
          modules,
          compare: { ...cmp, sections: cmpSections },
        })
      },
    },
    /** 单节正文对比：left = 基线，right = 导入（客户端按段落/逐字渲染红字） */
    {
      match: (method, sub) => method === 'GET' && sub === '/import/diff',
      run: async (req, res, u) => {
        const project = projectOf(u)
        const batchId = u.searchParams.get('batchId') ?? ''
        const i = Number(u.searchParams.get('i') ?? '')
        if (project === '' || !isSafeBatchId(batchId)) return sendErr(res, 400, '需要 dialog 与合法的 batchId')
        if (!Number.isInteger(i) || i < 0) return sendErr(res, 400, '需要 i（导入节序号）')
        const parsed = readParsed(project, batchId)
        if (parsed == null) return sendErr(res, 404, '批次不存在或解析结果缺失：' + batchId)
        const section = parsed.sections[i]
        if (section == null) return sendErr(res, 404, '导入节不存在：' + String(i))
        let loaded
        try { loaded = load(project) } catch (e) {
          const code = (e as { code?: string }).code
          return sendErr(res, code === 'BOARD_NOT_FOUND' ? 404 : 500, e instanceof Error ? e.message : String(e))
        }
        const saved = readMapping(project, batchId)
        const baselineRaw = u.searchParams.get('baseline')
        const baseline = baselineRaw != null && baselineRaw !== '' ? Number(baselineRaw) : saved.baseline
        const base = importBaseline(project, loaded.board, Number.isInteger(baseline) && baseline! >= 1 ? baseline : undefined)
        const overrides = savedMappingOf(project, batchId)
        const cmp = compareImported({ parsed, board: loaded.board, mapping: overrides, baseline: base.texts })
        const { mappedTaskNodeByIndex } = resolveMappedTaskNodes(parsed, loaded.board, overrides)
        const composed = composeMappedSectionBodies({
          sections: parsed.sections,
          mappedTaskNodeByIndex,
        })
        const eff = composed.effectiveByIndex.get(i) ?? section
        const row = cmp.sections.find((x) => x.i === i) ?? null
        const left = row?.nodeId != null ? (base.texts.get(row.nodeId) ?? '') : ''
        return sendJson(res, 200, {
          ok: true, i, nodeId: row?.nodeId ?? null, status: row?.status ?? 'unmapped',
          titleChanged: row?.titleChanged ?? false,
          sectionTitle: section.title, nodeTitle: row?.nodeTitle ?? '',
          left, right: eff.bodyMd,
          images: eff.images, comments: eff.comments, revisions: eff.revisions,
          warnings: eff.warnings,
          ...(row?.foldedCount != null ? { foldedCount: row.foldedCount, foldedTitles: row.foldedTitles } : {}),
        })
      },
    },
    /**
     * 采纳：按节点勾选（只写正文；可选同时改标题；批注默认转节点交代）。
     * 每个节点都走"写产物 + 归档 manual 版本 + 取消确认"，与 `/unit/artifact` 同一语义。
     */
    {
      match: (method, sub) => method === 'POST' && sub === '/import/apply',
      run: async (req, res, u) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const project = targetOf(body)
        const batchId = typeof body.batchId === 'string' ? body.batchId : ''
        if (project === '' || !isSafeBatchId(batchId)) return sendErr(res, 400, '需要 dialog 与合法的 batchId')
        const ids = Array.isArray(body.ids) ? [...new Set((body.ids as unknown[]).map((x) => String(x ?? '').trim()).filter((x) => x !== ''))] : []
        /**
         * v0.33.0：未映射节可以"采纳时新建节点"。
         * creates: [{ i: 导入节序号, parent: 父模块 id, title?: 覆盖标题 }]
         * 只建 task（不自动包"节模块"，也不自动建章）—— 口径见交接 §11。
         */
        const creates: Array<{ i: number; parent: string; title: string }> = []
        for (const raw of Array.isArray(body.creates) ? (body.creates as unknown[]) : []) {
          if (raw == null || typeof raw !== 'object') continue
          const c = raw as Record<string, unknown>
          const ci = Number(c.i)
          const parent = typeof c.parent === 'string' ? c.parent.trim() : ''
          const ct = typeof c.title === 'string' ? c.title.trim() : ''
          if (!Number.isInteger(ci) || ci < 0 || parent === '') continue
          creates.push({ i: ci, parent, title: ct.slice(0, 200) })
        }
        if (ids.length === 0 && creates.length === 0) return sendErr(res, 400, '需要 ids 或 creates（至少一项）')
        const title = body.title === true
        const importComments = body.importComments !== false && body.commentsToNote !== false
        const guards = new Map<string, string>()
        if (Array.isArray(body.guards)) {
          for (const raw of body.guards as unknown[]) {
            if (raw == null || typeof raw !== 'object') continue
            const g = raw as Record<string, unknown>
            const id = typeof g.id === 'string' ? g.id : ''
            const sha = typeof g.baseSha1 === 'string' ? g.baseSha1 : ''
            if (id !== '' && /^[0-9a-f]{40}$/.test(sha)) guards.set(id, sha)
          }
        }
        const parsed = readParsed(project, batchId)
        if (parsed == null) return sendErr(res, 404, '批次不存在或解析结果缺失：' + batchId)
        return await withLock(project, () => {
          let loaded
          try { loaded = load(project) } catch (e) {
            const code = (e as { code?: string }).code
            return sendErr(res, code === 'BOARD_NOT_FOUND' ? 404 : 500, e instanceof Error ? e.message : String(e))
          }
          if (loaded.errors.length > 0) return sendErr(res, 409, '节点表校验未通过，先修这些再采纳：', { errors: loaded.errors })
          const overrides = savedMappingOf(project, batchId)
          const { plan, nodeIdBySection, mappedTaskNodeByIndex } = resolveMappedTaskNodes(parsed, loaded.board, overrides)
          const byNode = new Map<string, number>()
          plan.sections.forEach((s) => {
            const nodeId = nodeIdBySection.get(s.i) ?? null
            if (nodeId != null && !byNode.has(nodeId)) byNode.set(nodeId, s.i)
          })
          // 预筛本次显式要求拆出新建独立节点的有效节序号，传入归拢函数避免父节点重复写入
          const excludeIndices = new Set<number>()
          for (const c of creates) {
            const sec = parsed.sections[c.i]
            if (sec == null) continue
            const already = nodeIdBySection.get(c.i) ?? null
            if (already != null) continue
            const parent = loaded.board.nodes.find((n) => n.id === c.parent)
            if (parent == null || parent.type !== 'module' || parent.status === 'canceled') continue
            const newTitle = (c.title !== '' ? c.title : sec.title).trim().slice(0, 200)
            if (newTitle === '') continue
            excludeIndices.add(c.i)
          }
          const composed = composeMappedSectionBodies({
            sections: parsed.sections,
            mappedTaskNodeByIndex,
            excludeIndices,
          })
          const items: ImportResult['items'] = []
          const skipped: Array<{ id: string; reason: string }> = []
          const commentEntries: Array<{ unitId: string; sectionTitle: string; comments: readonly ImportedComment[] }> = []
          const created: Array<{ id: string; i: number; title: string; n: number }> = []

          /** 下一个可用节 id：s###（取现有最大号 +1；已被占用的跳过） */
          const nextSectionId = (): string => {
            let max = 0
            for (const n of loaded.board.nodes) {
              const m = /^s(\d+)$/.exec(n.id)
              if (m != null) max = Math.max(max, Number(m[1]))
            }
            let v = max + 1
            const used = new Set(loaded.board.nodes.map((n) => n.id))
            for (;;) {
              const id = 's' + String(v).padStart(3, '0')
              if (!used.has(id)) return id
              v += 1
            }
          }

          /**
           * 新建节点按文档顺序落位：插到"后面第一个、同父模块且已映射的节"之前；
           * 没有后继就放到父模块最后一个直接子节点之后。不这么做，新节会永远排在章末。
           */
          const placeByDocumentOrder = (node: Unit, parentId: string, sectionI: number): void => {
            const rest = loaded.board.nodes.filter((n) => n.id !== node.id)
            let insertAt = -1
            for (let j = sectionI + 1; j < parsed.sections.length && insertAt < 0; j += 1) {
              const ps = plan.sections[j]
              if (ps == null || ps.nodeId == null) continue
              const target = rest.find((n) => n.id === ps.nodeId)
              if (target == null || target.parent !== parentId) continue
              insertAt = rest.indexOf(target)
            }
            if (insertAt < 0) {
              let last = rest.findIndex((n) => n.id === parentId)
              rest.forEach((n, k) => { if (n.parent === parentId) last = Math.max(last, k) })
              insertAt = last + 1
            }
            // V1.0：不再有「第几批」——插到父模块末尾即可
            loaded.board.nodes = rest
            loaded.board.nodes.splice(insertAt, 0, node)
          }

          const secs = parsed.sections
          const { writtenSections, textForSection } = createSectionTextExtractor(secs, composed.effectiveByIndex)
          /** 深层先写：祖先写的时候，被单独采纳的子节已经在盘上、可以剪 */
          const levelOf = (i: number): number => secs[i]?.level ?? 0
          const createsSorted = [...creates].sort((a, b) => levelOf(b.i) - levelOf(a.i))
          const idsSorted = [...ids].sort((a, b) => {
            const ia = byNode.get(a)
            const ib = byNode.get(b)
            return (ib == null ? 0 : levelOf(ib)) - (ia == null ? 0 : levelOf(ia))
          })

          // ---- 先处理"未映射 → 新建节点"（同一把锁里建节点 + 写正文 + 归档 v1）----
          const createdByI = new Set<number>()
          for (const c of createsSorted) {
            const tag = 'create:i' + String(c.i)
            const section = parsed.sections[c.i]
            if (section == null) { skipped.push({ id: tag, reason: '导入节不存在' }); continue }
            if (createdByI.has(c.i)) { skipped.push({ id: tag, reason: '同一节重复新建' }); continue }
            const auto = plan.sections[c.i]
            const already = overrides.has(c.i) ? overrides.get(c.i) : auto?.nodeId ?? null
            if (already != null) { skipped.push({ id: tag, reason: '这一节已经映射到节点，不用新建' }); continue }
            const parent = loaded.board.nodes.find((n) => n.id === c.parent)
            if (parent == null || parent.type !== 'module') { skipped.push({ id: tag, reason: '父模块不存在：' + c.parent }); continue }
            if (parent.status === 'canceled') { skipped.push({ id: tag, reason: '父模块已取消：' + parent.id }); continue }
            const newTitle = (c.title !== '' ? c.title : section.title).trim().slice(0, 200)
            if (newTitle === '') { skipped.push({ id: tag, reason: '标题为空，不能新建' }); continue }
            const eff = composed.effectiveByIndex.get(c.i) ?? section
            if (eff.bodyMd.trim() === '') { skipped.push({ id: tag, reason: '这一节是空的（只有标题，没有正文；子节各自独立采纳）' }); continue }
            const text = textForSection(c.i)
            const newId = nextSectionId()
            const added = addUnit(loaded.board, { id: newId, type: 'task', parent: parent.id, title: newTitle, mode: 'generated' })
            if (added.changed.length === 0) {
              skipped.push({ id: tag, reason: added.skipped[0]?.reason ?? '新建节点失败' })
              continue
            }
            // 2026-11-25：addUnit 已经 push 进 board.nodes；后面任何一步失败都要把它摘掉，
            // 否则同批 save 会把「有标题、有产物路径、没文件」的幽灵节点写进板子。
            const dropAdded = (): void => {
              loaded.board.nodes = loaded.board.nodes.filter((n) => n.id !== newId)
            }
            const node = loaded.board.nodes.find((n) => n.id === newId)
            if (node == null) { skipped.push({ id: tag, reason: '新建后找不到节点' }); continue }
            node.output = artifactPathOf(newId, newTitle)
            node.card = newTitle
            const outAbs = outputAbs(project, node.output)
            if (outAbs === '') { skipped.push({ id: tag, reason: '产物路径越界：' + node.output }); dropAdded(); continue }
            try {
              mkdirSync(dirname(outAbs), { recursive: true })
              writeFileSyncRetry(outAbs, recalculateMarkdownTables(text).text, 'utf8')
            } catch (e) {
              skipped.push({ id: tag, reason: '新建后写产物失败：' + errText(e) })
              dropAdded()
              continue
            }
            const importNote = '导入方案：' + (parsed.fileName || batchId)
            const arch = archiveVersion(project, node, 'manual', 0, { note: importNote })
            if (!arch.ok) {
              skipped.push({ id: tag, reason: '新建后归档版本失败：' + String(arch.error) })
              dropAdded()
              continue
            }
            // done 必须有证据（schema 校验硬拦）：写一条"产物文件在"的证据，note 标明是导入建的
            node.evidence = [
              ...(Array.isArray(node.evidence) ? node.evidence : []),
              { check: 'file', path: node.output, ok: true, at: new Date().toISOString(), note: 'import:new ' + batchId },
            ]
            node.status = 'done'
            node.updatedAt = new Date().toISOString()
            placeByDocumentOrder(node, parent.id, c.i)
            createdByI.add(c.i)
            writtenSections.add(c.i)
            if (importComments && eff.comments.length > 0) {
              commentEntries.push({ unitId: newId, sectionTitle: newTitle, comments: eff.comments })
            }
            created.push({ id: newId, i: c.i, title: newTitle, n: arch.n })
            appendEvent(project, { kind: 'unit_version', id: newId, n: arch.n, outcome: 'manual', via: 'import-new', batchId })
          }
          if (created.length > 0) {
            try { save(project, loaded.board, { actor: 'human:import' }) } catch (e) {
              return sendErr(res, 500, '已新建 ' + String(created.length) + ' 个节点，但板子保存失败：' + errText(e), { created })
            }
            for (const c of created) appendEvent(project, { kind: 'board_edit', id: c.id, mode: 'add', version: loaded.board.version })
          }
          for (const id of idsSorted) {
            const node = loaded.board.nodes.find((n) => n.id === id)
            if (node == null) { skipped.push({ id, reason: '节点不存在' }); continue }
            if (node.type !== 'task') { skipped.push({ id, reason: '模块没有正文，不能采纳' }); continue }
            if (node.figure === true || node.form != null) { skipped.push({ id, reason: '图/表单节点不支持采纳' }); continue }
            if (node.status === 'doing') { skipped.push({ id, reason: '正在生成中，等结算后再改' }); continue }
            const si = byNode.get(id)
            if (si == null) { skipped.push({ id, reason: '这个节点没有映射到导入章节' }); continue }
            const section = parsed.sections[si]
            const eff = composed.effectiveByIndex.get(si) ?? section
            if (eff.bodyMd.trim() === '') { skipped.push({ id, reason: '这一节是空的（只有标题，没有正文；子节各自独立采纳）' }); continue }
            const text = textForSection(si)
            const outAbs = outputAbs(project, node.output)
            if (outAbs === '') { skipped.push({ id, reason: '节点没有声明产物路径（output）或路径越界' }); continue }
            const guard = guards.get(id)
            if (guard != null && artifactSha1(project, node) !== guard) {
              skipped.push({ id, reason: '对比之后产物被改过，请重新比对再采纳' })
              continue
            }
            try {
              mkdirSync(dirname(outAbs), { recursive: true })
              writeFileSyncRetry(outAbs, recalculateMarkdownTables(text).text, 'utf8')
            } catch (e) {
              skipped.push({ id, reason: '写产物失败：' + errText(e) })
              continue
            }
            const importNote = '导入方案：' + (parsed.fileName || batchId)
            const arch = archiveVersion(project, node, 'manual', node.attempts ?? 0, { note: importNote })
            if (!arch.ok) { skipped.push({ id, reason: '产物已写入但归档版本失败：' + String(arch.error) }); continue }
            let titleChanged = false
            if (title && section.title.trim() !== '' && normTitle(section.title) !== normTitle(node.title)) {
              node.title = section.title.trim().slice(0, 200)
              titleChanged = true
            }
            const nowIso = new Date().toISOString()
            if (node.status !== 'done') {
              node.status = 'done'
              delete node.phase
              node.lastReject = null
              node.evidence = [
                ...(Array.isArray(node.evidence) ? node.evidence : []),
                { check: 'file', path: node.output, ok: true, at: nowIso, note: 'import:apply ' + batchId },
              ]
            }
            node.updatedAt = nowIso
            if (importComments && eff.comments.length > 0) {
              commentEntries.push({ unitId: id, sectionTitle: node.title, comments: eff.comments })
            }
            items.push({ id, i: si, n: arch.n, bytes: arch.bytes, titleChanged })
            writtenSections.add(si)
            appendEvent(project, { kind: 'unit_version', id, n: arch.n, outcome: 'manual', via: 'import', batchId })
          }
          if (items.length > 0) {
            try { save(project, loaded.board, { actor: 'human:import' }) } catch (e) {
              return sendErr(res, 500, '已写回 ' + String(items.length) + ' 个节点，但板子保存失败：' + errText(e), { items })
            }
          }
          const commentRes = commentEntries.length > 0
            ? importDocCommentsAsRevisionRound(project, {
              fileName: parsed.fileName || batchId,
              batchId,
              entries: commentEntries,
            })
            : null
          appendEvent(project, {
            kind: 'import_apply', batchId, ids,
            applied: items.map((x) => x.id), skipped: skipped.map((x) => x.id),
            ...(created.length > 0 ? { created: created.map((x) => x.id) } : {}),
            ...(commentRes != null ? { importedComments: commentRes.count, commentRoundId: commentRes.roundId } : {}),
          })
          const result: ImportResult = { appliedAt: new Date().toISOString(), items, skipped }
          try { writeResult(project, batchId, result) } catch (e) { deps.log('import result write failed: ' + errText(e)) }
          const index = readImportIndex(project)
          const entry = index.imports.find((x) => x.batchId === batchId)
          if (entry != null) {
            const applied = [...new Set([...(entry.applied ?? []), ...items.map((x) => x.id), ...created.map((x) => x.id)])]
            upsertBatch(project, { ...entry, appliedAt: result.appliedAt, applied })
          }
          return sendJson(res, 200, {
            ok: true,
            items,
            skipped,
            notes: [],
            created,
            importedComments: commentRes?.count ?? 0,
            ...(commentRes != null ? { commentRoundId: commentRes.roundId } : {}),
          })
        })
      },
    },
    /** 删批次（只删批次目录；已采纳的媒体文件保留） */
    {
      match: (method, sub) => method === 'POST' && sub === '/import/discard',
      run: async (req, res, u) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const project = targetOf(body)
        const batchId = typeof body.batchId === 'string' ? body.batchId : ''
        if (project === '' || !isSafeBatchId(batchId)) return sendErr(res, 400, '需要 dialog 与合法的 batchId')
        removeBatch(project, batchId)
        return sendJson(res, 200, { ok: true })
      },
    },
    /** 导入图片预览：只读 `_源/媒体/<sha8>.<ext>`，sha 形状不对直接 400 */
    {
      match: (method, sub) => method === 'GET' && sub === '/import/media',
      run: async (req, res, u) => {
        const project = projectOf(u)
        const sha = (u.searchParams.get('sha') ?? '').trim().toLowerCase()
        if (project === '' || !existsSync(project)) return sendErr(res, 400, '需要有效的 dialog')
        if (!/^[0-9a-f]{8}$/.test(sha)) return sendErr(res, 400, '需要 sha（8 位十六进制）')
        const dir = join(project, '_源', '媒体')
        let name = ''
        try {
          name = readdirSync(dir).find((f) => f.toLowerCase().startsWith(sha + '.')) ?? ''
        } catch { name = '' }
        if (name === '') return sendErr(res, 404, '图片不存在：' + sha)
        const mime = /\.png$/i.test(name) ? 'image/png'
          : /\.jpe?g$/i.test(name) ? 'image/jpeg'
            : /\.gif$/i.test(name) ? 'image/gif'
              : /\.webp$/i.test(name) ? 'image/webp'
                : /\.bmp$/i.test(name) ? 'image/bmp'
                  : /\.tiff?$/i.test(name) ? 'image/tiff'
                    : /\.emf$/i.test(name) ? 'image/x-emf'
                      : /\.wmf$/i.test(name) ? 'image/x-wmf'
                        : 'application/octet-stream'
        try {
          const abs = join(dir, name)
          const buf = readFileSync(abs)
          const wantRaw = u.searchParams.get('raw') === '1'
          if (!wantRaw && isEmfOrWmfExt(name)) {
            const raster = await rasterizeEmfToPng({
              inputPath: abs,
              bytes: buf,
              cacheDir: join(dir, EMF_PREVIEW_DIR_NAME),
              spawn: deps.spawn,
              platform: deps.platform,
              log: deps.log,
            })
            if (raster.ok) {
              if (!raster.cached) {
                try { deps.cloudDaemon?.notifyLocalProjectWrite(project) } catch { /* ignore */ }
              }
              res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'private, max-age=3600', 'x-content-type-options': 'nosniff' })
              res.end(raster.png)
              return
            }
          }
          res.writeHead(200, { 'content-type': mime, 'cache-control': 'private, max-age=3600', 'x-content-type-options': 'nosniff' })
          res.end(buf)
        } catch (e) {
          return sendErr(res, 500, '读图片失败：' + errText(e))
        }
        return
      },
    },
  ]
}
