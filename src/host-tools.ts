/**
 * 方案工作台 DSH 原生聊天工具集（adapter 层，Prompt 188 / Prompt 196 / Prompt 197）。
 *
 * 通过 `@deepseek-ai/dsh-tools` 注册 12 个高内聚原生工具：
 *  1. `solution_list_projects`（只读）：列出已登记/历史方案项目摘要，支持 keyword 过滤；
 *  2. `solution_project_snapshot`（只读）：返回项目精简目录树进度、未确认/待补节点及项目信息表单摘要；
 *  3. `solution_read_unit`（只读）：读取指定节点已生成正文（支持 maxChars 截断）、关联素材与补充记录；
 *  4. `solution_add_unit_note`（受控写）：仅向指定节点追加补充记录，绝不覆盖正文或确认状态；
 *  5. `solution_check_table_formulas`（只读验算）：纯 TS 校验并重算 Markdown 表格公式，回报错误与精确数值；
 *  6. `solution_library_query`（只读 5 合 1）：统一查询场景库、节点库、封面库、格式库、配套材料模板库；
 *  7. `solution_create_project`（受控写，需 confirmed=true）：按场景新建方案项目、登记工作区并返回跳转动作；
 *  8. `solution_project_action`（受控项目内操作，写/调度需 confirmed=true）：预填表单、开工/单节/重生成、新建配套材料、打开视图；
 *  9. `solution_library_action`（受控全局资产库操作，写需 confirmed=true）：新建/修改节点、新建封面、新建配套材料模板、打开管理页；
 * 10. `solution_read_attachment`（只读解析附件，纯 TS）：白名单内安全读取 `.docx` / `.doc` / `.xlsx` / `.pptx` / `.pdf` / `.md` / `.txt` / `.json` / `.csv` / `.png` / `.jpg` / `.jpeg` / `.webp` / `.gif` / `.svg`；
 * 11. `solution_import_project`（受控导入已有方案建项目，需 confirmed=true）：预览/确认落盘建项目、写正文与提取图片并返回打开项目动作；
 * 12. `solution_edit_unit`（受控正文修订）：精准局部 patch / 整篇 replace / 末尾 append 编辑节点正文，自动备份基线版本、归档新版本、取消确认并重算表格公式。
 *
 * 安全边界：
 *  - 所有写操作/调度操作均强制校验 `confirmed === true`（`solution_edit_unit` 提供唯一命中校验、`allowLargeShrink` 大幅缩减防呆与自动版本回滚保护）；
 *  - 后台在飞写手/审稿受控子代理（`readScopeOf(exec.agent?.id) != null`）静默禁止调用全部 12 个工具；
 *  - 所有项目读写与附件读取仅允许访问已登记/白名单受控目录，拒绝任意路径穿越。
 */
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, readSync, realpathSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, extname, isAbsolute, join, relative, resolve as resolvePath } from 'node:path'
import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import { outputAbs, projectKey, withinDialog } from './artifact.js'
import { imageMediaTypeOf, limitsFrom, type AttachmentService, type ImageMediaType } from './attach.js'
import type { CloudSyncDaemon } from './cloudsync-daemon.js'
import { isAbortRequested } from './control.js'
import { createCover, ensureCoverLibrary, listCovers } from './coverlib.js'
import { buildBoard } from './create.js'
import {
  buildStarterTemplate,
  DELIVERABLE_SRC_REL,
  writeDeliverableState,
  writePptDeck,
} from './deliverable.js'
import { createDeliverableTemplate, listDeliverableTemplates } from './deliverablelib.js'
import { parseDocx, parseMarkdownFile, type ImportedSection, type ParsedImport } from './docimport.js'
import { parseDocFile } from './docparse.js'
import {
  allDispatchIds,
  canUnblockForDispatch,
  driverWithRunOptions,
  emitImEvent,
  isAutoRunning,
  isUnitBusy,
  runWave,
  saveUnitNoteEntry,
  type DriverDeps,
} from './driver.js'
import { addUnit } from './edit.js'
import { isInside } from './editmedia.js'
import { formDraftFile, formOutputAbs, formOutputRel, readFormDraft, readFormFullValues } from './form.js'
import { isProjectInfoForm } from './formschema.js'
import { ensureFormatLibrary, listFormats } from './formatlib.js'
import {
  colIndexToLetters,
  parseCellCoord,
  parseFormulaMapJson,
  recalculateMarkdownTables,
  recalculateTableGrid,
  type TableFormulaMap,
} from './formula.js'
import { parseFramework } from './framework.js'
import { writeFileAtomic } from './fsretry.js'
import { normTitle } from './impmap.js'
import {
  createScenarioNode,
  editScenarioNode,
  ensureNodeLibraryBootstrap,
} from './libraryedit.js'
import { resolveNodesDir } from './libview.js'
import { resolveMaterials } from './materials.js'
import { loadNodeLibrary } from './nodes.js'
import { parseImageInfo } from './ooxml.js'
import { headingNumbersOf, type HeadingNumbers } from './outline.js'
import { parsePdfFile } from './pdfparse.js'
import { extractPptxSlidesText } from './pptximport.js'
import { createDefaultPptDeck, isPptThemeId, type PptThemeId } from './pptschema.js'
import { ensureBoardPrereqNodes, hasBoardPrereqNodes, matchBoardUnitsToLibrary, suggestProjectName } from './projectimport.js'
import { readScopeOf } from './readscope.js'
import { rejectUnits } from './review.js'
import { listDialogs, rememberProject, type DialogEntry } from './routes/dialogs.js'
import { executeImportCreateProject, previewImportedProject, resolveDefaultPrereqScenario } from './routes/import.js'
import { resolvePluginRootFrom, safeDialogName, scenarioSlug } from './routes/shared.js'
import { invalidateStateSnapshot } from './routes/state.js'
import { parseScenario, resolveBoardScenario, resolveFrom, scanScenarioRoots, type Scenario } from './scenario.js'
import { isDeliverableNode, isFormUnit, type Board, type Unit } from './schema.js'
import type { ChatUiAction } from './session-diag.js'
import { appendEvent, boardFile, load, readAllEvents, save, withLock, type Event } from './store.js'
import { archiveVersion, ensureFirstVersion, isSafeVersionId, listVersions } from './versions.js'
import { ensureUnifiedWorkspace, UNIFIED_WORKSPACE_TITLE, type WorkspaceBridge } from './workspaces.js'
import { editXlsxFile, renderXlsxForEdit, XlsxEditError, type XlsxEditOp } from './xlsxedit.js'
import { ensureXlsxSidecar, parseXlsxFile, renderXlsxToMarkdown } from './xlsxparse.js'

export interface HostToolsDeps {
  stateDir: string
  dataRoot?: string
  dialogsRoot: string
  projectRoot: string
  scenarioRoots: string[]
  workspaces?: WorkspaceBridge
  driver?: DriverDeps
  cloudDaemon?: Pick<CloudSyncDaemon, 'notifyLocalProjectWrite'> & Partial<Pick<CloudSyncDaemon, 'notifyLocalAssetsWrite'>>
  resolveScenario?: (board: Board) => Scenario | null
  log?: (msg: string, data?: Record<string, unknown>) => void
}

export interface HostToolsRegistryLike {
  register?(definition: ToolDefinition): () => void
}

export const SOLUTION_HOST_TOOL_NAMES = [
  'solution_list_projects',
  'solution_project_snapshot',
  'solution_read_unit',
  'solution_add_unit_note',
  'solution_check_table_formulas',
  'solution_library_query',
  'solution_create_project',
  'solution_project_action',
  'solution_library_action',
  'solution_read_attachment',
  'solution_import_project',
  'solution_edit_unit',
  'solution_edit_xlsx',
] as const

interface ProjectCandidate {
  name: string
  project: string
  scenario: string
}

interface UnitCandidate {
  unitId: string
  title: string
  status: string
  headingNum?: string
  parentTitle?: string
  type?: string
}

interface ProjectProgressStats {
  totalNodes: number
  done: number
  doing: number
  pendingConfirm: number
  blocked: number
  pending: number
}

const FORMULA_ERR_CODES: readonly string[] = ['#REF!', '#DIV/0!', '#CYCLE!', '#NUM!', '#ERROR!', '#VALUE!', '#NAME?']

function textBlock(text: string): [{ type: 'text'; text: string }] {
  return [{ type: 'text' as const, text }]
}

function listRegisteredProjects(deps: HostToolsDeps): DialogEntry[] {
  return listDialogs(
    deps.dialogsRoot,
    deps.stateDir,
    deps.workspaces,
    deps.projectRoot,
    deps.scenarioRoots,
  )
}

function toProjectCandidate(entry: DialogEntry): ProjectCandidate {
  return {
    name: entry.name,
    project: entry.dir,
    scenario: entry.scenario,
  }
}

function hasPathTraversalToken(raw: string): boolean {
  const segs = raw.replace(/\\/g, '/').split('/')
  return segs.some((s) => s === '..')
}

function agentIdOf(exec: unknown): string {
  if (exec == null || typeof exec !== 'object') return ''
  const agent = (exec as { agent?: unknown }).agent
  if (agent == null || typeof agent !== 'object') return ''
  const id = (agent as { id?: unknown }).id
  return typeof id === 'string' ? id.trim() : ''
}

function agentCwdOf(exec: unknown): string {
  if (exec == null || typeof exec !== 'object') return ''
  const agent = (exec as { agent?: unknown }).agent
  if (agent == null || typeof agent !== 'object') return ''
  const a = agent as {
    cwd?: unknown
    meta?: { cwd?: unknown }
    session?: { cwd?: unknown; header?: { cwd?: unknown } }
  }
  for (const raw of [a.cwd, a.session?.header?.cwd, a.session?.cwd, a.meta?.cwd]) {
    if (typeof raw === 'string' && raw.trim() !== '') return raw.trim()
  }
  return ''
}

/** 静默安全隔离：禁止本插件在飞的写手/审稿受控子代理调用跨项目工作台聊天工具 */
function assertNotScopedSubagent(toolName: string, exec: unknown): void {
  const cid = agentIdOf(exec)
  if (cid !== '' && readScopeOf(cid) != null) {
    throw new Error(`受控写手/审稿子代理禁止调用跨项目工作台聊天工具（${toolName}），请仅使用派工范围内的读写工具`)
  }
}

function matchProjectByCwd(all: readonly DialogEntry[], cwdRaw?: string): DialogEntry | null {
  const cwd = String(cwdRaw ?? '').trim()
  if (cwd === '' || !isAbsolute(cwd)) return null
  const matched = all.filter((e) => withinDialog(e.dir, cwd))
  if (matched.length === 0) return null
  matched.sort((a, b) => b.dir.length - a.dir.length)
  return matched[0]
}

function resolveRegisteredProject(
  deps: HostToolsDeps,
  queryRaw: string | undefined,
  fallbackCwd?: string,
): { ok: true; entry: DialogEntry } | { ok: false; error: string; candidates: ProjectCandidate[] } {
  const q = String(queryRaw ?? '').trim()
  const all = listRegisteredProjects(deps)
  const topCandidates = all.slice(0, 10).map(toProjectCandidate)
  if (q === '') {
    const byCwd = matchProjectByCwd(all, fallbackCwd)
    if (byCwd != null) return { ok: true, entry: byCwd }
    return {
      ok: false,
      error: '当前会话未匹配到已登记的方案项目，请传入 project 参数（项目名称或路径标识）',
      candidates: topCandidates,
    }
  }

  // 1) 严格路径匹配（仅命中已登记/受控项目清单）
  const qKey = projectKey(q)
  const exactPath = all.find((e) => projectKey(e.dir) === qKey)
  if (exactPath != null) return { ok: true, entry: exactPath }

  // 路径穿越或未登记绝对路径一律拒绝
  if (hasPathTraversalToken(q) || /^[A-Za-z]:[\\/]/.test(q) || q.startsWith('/') || q.startsWith('\\\\')) {
    return {
      ok: false,
      error: `目标项目未在方案工作台登记或路径越界，已拒绝访问：${q}`,
      candidates: topCandidates,
    }
  }

  const qLower = q.toLowerCase()

  // 2) 项目名精确匹配
  const exactName = all.filter((e) => e.name.trim().toLowerCase() === qLower)
  if (exactName.length === 1) return { ok: true, entry: exactName[0] }
  if (exactName.length > 1) {
    return {
      ok: false,
      error: `存在多个同名项目「${q}」，请改用精确项目路径标识`,
      candidates: exactName.slice(0, 10).map(toProjectCandidate),
    }
  }

  // 3) 目录末段精确匹配
  const exactBase = all.filter((e) => basename(e.dir).toLowerCase() === qLower)
  if (exactBase.length === 1) return { ok: true, entry: exactBase[0] }
  if (exactBase.length > 1) {
    return {
      ok: false,
      error: `存在多个匹配目录「${q}」的项目，请改用精确项目路径标识`,
      candidates: exactBase.slice(0, 10).map(toProjectCandidate),
    }
  }

  // 4) 项目名 / 目录名模糊子串匹配
  const fuzzy = all.filter((e) =>
    e.name.toLowerCase().includes(qLower) || basename(e.dir).toLowerCase().includes(qLower),
  )
  if (fuzzy.length === 1) return { ok: true, entry: fuzzy[0] }
  if (fuzzy.length > 1) {
    return {
      ok: false,
      error: `关键字「${q}」匹配到 ${fuzzy.length} 个项目，请改用更精确的名称或项目路径标识`,
      candidates: fuzzy.slice(0, 10).map(toProjectCandidate),
    }
  }

  return {
    ok: false,
    error: `未找到与「${q}」匹配的已登记方案项目`,
    candidates: topCandidates,
  }
}

function computeBoardStats(board: Board): ProjectProgressStats {
  const tasks = board.nodes.filter((n) => n.type === 'task' && n.status !== 'canceled' && !isDeliverableNode(board.nodes, n))
  let done = 0
  let doing = 0
  let pendingConfirm = 0
  let blocked = 0
  let pending = 0
  for (const n of tasks) {
    if (n.status === 'done') {
      done += 1
      if (n.confirmed !== true) pendingConfirm += 1
    } else if (n.status === 'doing') {
      doing += 1
    } else if (n.status === 'blocked') {
      blocked += 1
    } else {
      pending += 1
    }
  }
  return {
    totalNodes: tasks.length,
    done,
    doing,
    pendingConfirm,
    blocked,
    pending,
  }
}

function headingNumOf(nums: HeadingNumbers, id: string): string {
  return nums.tree[id] ?? nums.detail[id] ?? ''
}

function parseQueryNumAndTitle(raw: string): { num: string; title: string } {
  const q = raw.trim()
  const pure = /^(\d+(?:\.\d+)*)[.．]?$/.exec(q)
  if (pure != null) return { num: pure[1], title: '' }
  const combo = /^(\d+(?:\.\d+)*)(?:[、.．]|\s)+(.+)$/.exec(q)
  if (combo != null) return { num: combo[1], title: combo[2].trim() }
  return { num: '', title: q }
}

function toUnitCandidate(
  u: Unit,
  nodeById?: ReadonlyMap<string, Unit>,
  nums?: HeadingNumbers,
): UnitCandidate {
  const hNum = nums != null ? headingNumOf(nums, u.id) : ''
  const parentTitle = u.parent != null && nodeById != null ? (nodeById.get(u.parent)?.title ?? '') : ''
  return {
    unitId: u.id,
    title: u.title,
    status: u.status,
    ...(hNum !== '' ? { headingNum: hNum } : {}),
    ...(parentTitle !== '' ? { parentTitle } : {}),
    ...(u.type === 'module' ? { type: 'module' } : {}),
  }
}

function formatUnitCandidateLine(u: UnitCandidate): string {
  const numPart = u.headingNum != null && u.headingNum !== '' ? `${u.headingNum} ` : ''
  const parentPart = u.parentTitle != null && u.parentTitle !== '' ? `（所属：${u.parentTitle}）` : ''
  const statusLabel = u.type === 'module' ? '章' : u.status
  return `- ${numPart}[${u.unitId}] ${u.title}${parentPart}（${statusLabel}）`
}

function resolveUnitInBoard(
  board: Board,
  unitQueryRaw: string,
): { ok: true; unit: Unit } | { ok: false; error: string; candidates: UnitCandidate[] } {
  const q = String(unitQueryRaw ?? '').trim()
  const nums = headingNumbersOf(board)
  const nodeById = new Map(board.nodes.map((n) => [n.id, n]))
  const taskNodes = board.nodes.filter((n) => n.type === 'task' && n.status !== 'canceled')
  const mainTasks = taskNodes.filter((n) => !isDeliverableNode(board.nodes, n))
  const pool = mainTasks.length > 0 ? mainTasks : taskNodes
  const mkCand = (u: Unit): UnitCandidate => toUnitCandidate(u, nodeById, nums)

  if (q === '') {
    return {
      ok: false,
      error: '需要提供 unit 参数（unitId、章节编号或节点标题）',
      candidates: pool.slice(0, 12).map(mkCand),
    }
  }

  const qLower = q.toLowerCase()
  const { num: qNum, title: qTitle } = parseQueryNumAndTitle(q)
  const qTitleLower = qTitle.toLowerCase()

  // 1) 精确 unitId 匹配（含配套材料节点）
  const exactId = taskNodes.find((n) => n.id.toLowerCase() === qLower)
  if (exactId != null) return { ok: true, unit: exactId }

  // 2) 精确章节编号匹配（如 "4.4.5.1" 或 "4.4.5.1 服务描述"）
  if (qNum !== '') {
    const byNum = pool.filter((n) => headingNumOf(nums, n.id) === qNum)
    if (byNum.length === 1) return { ok: true, unit: byNum[0] }
    if (byNum.length > 1 && qTitleLower !== '') {
      const byNumTitle = byNum.filter((n) => n.title.trim().toLowerCase().includes(qTitleLower))
      if (byNumTitle.length === 1) return { ok: true, unit: byNumTitle[0] }
    }
  }

  // 3) 精确标题匹配
  const exactTitle = pool.filter((n) => {
    const tl = n.title.trim().toLowerCase()
    return tl === qLower || (qTitleLower !== '' && tl === qTitleLower)
  })
  if (exactTitle.length === 1) return { ok: true, unit: exactTitle[0] }
  if (exactTitle.length > 1) {
    return {
      ok: false,
      error: `存在多个同名节点「${q}」，请改用精确 unitId 或章节编号`,
      candidates: exactTitle.slice(0, 12).map(mkCand),
    }
  }

  // 4) 模糊标题/ID/编号子串匹配
  const fuzzyKey = qTitleLower !== '' ? qTitleLower : qLower
  const fuzzy = pool.filter((n) => {
    const hNum = headingNumOf(nums, n.id).toLowerCase()
    const tl = n.title.toLowerCase()
    return tl.includes(fuzzyKey)
      || n.id.toLowerCase().includes(qLower)
      || (hNum !== '' && `${hNum} ${tl}`.includes(qLower))
  })
  if (fuzzy.length === 1) return { ok: true, unit: fuzzy[0] }
  if (fuzzy.length > 1) {
    return {
      ok: false,
      error: `关键字「${q}」匹配到 ${fuzzy.length} 个节点，请指定更精确的 unitId 或章节编号`,
      candidates: fuzzy.slice(0, 12).map(mkCand),
    }
  }

  return {
    ok: false,
    error: `未找到与「${q}」匹配的节点`,
    candidates: pool.slice(0, 12).map(mkCand),
  }
}

/**
 * 在项目板中解析单个目标（同时支持 task 节点与 module 章节目录，支持 ID / 章节编号 / 编号+标题 / 模糊标题）。
 */
function resolveNodeOrModuleInBoard(
  board: Board,
  queryRaw: string,
  nums: HeadingNumbers,
): { ok: true; node: Unit } | { ok: false; error: string; candidates: UnitCandidate[] } {
  const q = String(queryRaw ?? '').trim()
  const allActive = board.nodes.filter((n) => n.status !== 'canceled')
  const mainNodes = allActive.filter((n) => !isDeliverableNode(board.nodes, n))
  const pool = mainNodes.length > 0 ? mainNodes : allActive
  const nodeById = new Map(board.nodes.map((n) => [n.id, n]))
  const mkCand = (u: Unit): UnitCandidate => toUnitCandidate(u, nodeById, nums)

  const collapseMergedPair = (hits: readonly Unit[]): Unit | null => {
    if (hits.length !== 2) return null
    const mod = hits.find((x) => x.type === 'module')
    const task = hits.find((x) => x.type === 'task')
    if (mod != null && task != null && task.parent === mod.id) {
      const modKids = pool.filter((x) => x.parent === mod.id)
      if (modKids.length === 1 && modKids[0].id === task.id) return task
    }
    return null
  }

  if (q === '') {
    return {
      ok: false,
      error: '需要提供 unit 或 units 参数（节点 unitId、章节编号或章节/节点标题）',
      candidates: pool.slice(0, 12).map(mkCand),
    }
  }

  const qLower = q.toLowerCase()
  const { num: qNum, title: qTitle } = parseQueryNumAndTitle(q)
  const qTitleLower = qTitle.toLowerCase()

  // 1) 精确 ID 匹配（覆盖 task 与 module，含配套材料节点）
  const exactId = allActive.find((n) => n.id.toLowerCase() === qLower)
  if (exactId != null) return { ok: true, node: exactId }

  // 2) 精确章节编号匹配（如 "4.4.5" / "4.4.5.1" / "4.4.5 第三方接入服务"）
  if (qNum !== '') {
    const byNum = pool.filter((n) => headingNumOf(nums, n.id) === qNum)
    const collapsed = collapseMergedPair(byNum)
    if (collapsed != null) return { ok: true, node: collapsed }
    if (byNum.length === 1) return { ok: true, node: byNum[0] }
    if (byNum.length > 1) {
      if (qTitleLower !== '') {
        const narrowed = byNum.filter((n) => n.title.trim().toLowerCase().includes(qTitleLower))
        const narrowedCollapsed = collapseMergedPair(narrowed)
        if (narrowedCollapsed != null) return { ok: true, node: narrowedCollapsed }
        if (narrowed.length === 1) return { ok: true, node: narrowed[0] }
      }
      return {
        ok: false,
        error: `章节编号「${qNum}」匹配到多个节点，请改用精确 ID`,
        candidates: byNum.slice(0, 12).map(mkCand),
      }
    }
  }

  // 3) 精确标题匹配（同时覆盖 module 与 task；若含编号前缀则同时比对剥离编号后的标题）
  const exactTitle = pool.filter((n) => {
    const tl = n.title.trim().toLowerCase()
    return tl === qLower || (qTitleLower !== '' && tl === qTitleLower)
  })
  const exactCollapsed = collapseMergedPair(exactTitle)
  if (exactCollapsed != null) return { ok: true, node: exactCollapsed }
  if (exactTitle.length === 1) return { ok: true, node: exactTitle[0] }
  if (exactTitle.length > 1) {
    return {
      ok: false,
      error: `存在多个同名章节/节点「${q}」，请改用章节编号或精确 ID`,
      candidates: exactTitle.slice(0, 12).map(mkCand),
    }
  }

  // 4) 模糊匹配（标题 / ID / "编号 标题"）
  const fuzzyKey = qTitleLower !== '' ? qTitleLower : qLower
  const fuzzy = pool.filter((n) => {
    const hNum = headingNumOf(nums, n.id).toLowerCase()
    const tl = n.title.toLowerCase()
    return tl.includes(fuzzyKey)
      || n.id.toLowerCase().includes(qLower)
      || (hNum !== '' && `${hNum} ${tl}`.includes(qLower))
  })
  const fuzzyCollapsed = collapseMergedPair(fuzzy)
  if (fuzzyCollapsed != null) return { ok: true, node: fuzzyCollapsed }
  if (fuzzy.length === 1) return { ok: true, node: fuzzy[0] }
  if (fuzzy.length > 1) {
    return {
      ok: false,
      error: `关键字「${q}」匹配到 ${fuzzy.length} 个章节/节点，请指定更精确的章节编号或 ID`,
      candidates: fuzzy.slice(0, 12).map(mkCand),
    }
  }

  return {
    ok: false,
    error: `未找到与「${q}」匹配的章节或节点`,
    candidates: pool.slice(0, 12).map(mkCand),
  }
}

/** 按树先序递归收集某章节模块下所有非取消的正文 task 子节点 */
function collectModuleTasks(board: Board, modId: string): Unit[] {
  const childrenByParent = new Map<string, Unit[]>()
  for (const n of board.nodes) {
    if (n.status === 'canceled' || isDeliverableNode(board.nodes, n)) continue
    const pid = n.parent ?? ''
    const arr = childrenByParent.get(pid) ?? []
    arr.push(n)
    childrenByParent.set(pid, arr)
  }
  const out: Unit[] = []
  const visited = new Set<string>()
  const walk = (pid: string): void => {
    if (visited.has(pid)) return
    visited.add(pid)
    for (const child of childrenByParent.get(pid) ?? []) {
      if (child.type === 'task') out.push(child)
      else if (child.type === 'module') walk(child.id)
    }
  }
  walk(modId)
  return out
}

/** 将总字数预算 maxChars 按水桶算法公平分配给多个正文片段（短文不浪费，长文尽量多保留） */
function allocateCharBudgets(lengths: readonly number[], maxTotalChars: number): number[] {
  const n = lengths.length
  if (n === 0) return []
  const budgets = new Array<number>(n).fill(0)
  const totalNeeded = lengths.reduce((sum, len) => sum + len, 0)
  if (totalNeeded <= maxTotalChars) return [...lengths]

  const remaining = new Set<number>()
  for (let i = 0; i < n; i += 1) {
    if (lengths[i] > 0) remaining.add(i)
  }
  let pool = Math.max(0, maxTotalChars)
  while (remaining.size > 0 && pool > 0) {
    const share = Math.max(1, Math.floor(pool / remaining.size))
    let progressed = false
    for (const idx of [...remaining]) {
      const need = lengths[idx] - budgets[idx]
      if (need <= share) {
        budgets[idx] += need
        pool -= need
        remaining.delete(idx)
        progressed = true
      }
    }
    if (!progressed) {
      const remArr = [...remaining]
      const base = Math.floor(pool / remArr.length)
      let extra = pool - base * remArr.length
      for (const idx of remArr) {
        const give = base + (extra > 0 ? 1 : 0)
        if (extra > 0) extra -= 1
        budgets[idx] = Math.min(lengths[idx], budgets[idx] + give)
      }
      break
    }
  }
  return budgets
}

interface ParsedNoteEntry {
  at: string
  text: string
  attachments: string[]
}

function collectActiveNotesByUnit(events: readonly Event[]): Map<string, ParsedNoteEntry[]> {
  const killedByUnit = new Map<string, Set<string>>()
  for (const e of events) {
    if (e.kind !== 'unit_note_deleted') continue
    const id = typeof e.id === 'string' ? e.id : ''
    const at = typeof e.at === 'string' ? e.at : ''
    if (id === '' || at === '') continue
    let set = killedByUnit.get(id)
    if (set == null) {
      set = new Set()
      killedByUnit.set(id, set)
    }
    set.add(at)
  }

  const out = new Map<string, ParsedNoteEntry[]>()
  for (const e of events) {
    if (e.kind !== 'unit_note') continue
    const id = typeof e.id === 'string' ? e.id : ''
    const ts = typeof e.ts === 'string' ? e.ts : ''
    if (id === '' || killedByUnit.get(id)?.has(ts)) continue
    const text = typeof e.text === 'string' ? e.text.trim() : ''
    const rawAtt = Array.isArray(e.attachments) ? e.attachments : []
    const attachments = rawAtt
      .map((x) => (x != null && typeof x === 'object' ? String((x as { name?: unknown }).name ?? '').trim() : ''))
      .filter((s) => s !== '')
    if (text === '' && attachments.length === 0) continue
    const list = out.get(id) ?? []
    list.push({ at: ts, text, attachments })
    out.set(id, list)
  }
  return out
}

const RASTER_IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif'])
const MAX_SVG_READ_BYTES = 5 * 1024 * 1024

interface ImageMeta {
  format: string
  width: number
  height: number
  bytes: number
}

interface NormalizedImageRef {
  attachmentId: string
  mediaType: string
  bytes: number
  width: number
  height: number
  name?: string
}

const imageAttachmentRefSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    attachmentId: { type: 'string', required: true },
    mediaType: { type: 'string', required: true },
    bytes: { type: 'integer', required: true },
    width: { type: 'integer', required: true },
    height: { type: 'integer', required: true },
    name: { type: 'string' },
  },
} as const

const imageMetaSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    format: { type: 'string', required: true },
    width: { type: 'integer', required: true },
    height: { type: 'integer', required: true },
    bytes: { type: 'integer', required: true },
  },
} as const

/** 纯 TS 解析 WebP（VP8 / VP8L / VP8X）画布像素宽高 */
function parseWebpDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.length < 25) return null
  if (
    bytes[0] !== 0x52 || bytes[1] !== 0x49 || bytes[2] !== 0x46 || bytes[3] !== 0x46 ||
    bytes[8] !== 0x57 || bytes[9] !== 0x45 || bytes[10] !== 0x42 || bytes[11] !== 0x50
  ) {
    return null
  }
  const c0 = bytes[12], c1 = bytes[13], c2 = bytes[14], c3 = bytes[15]
  // 'VP8 ' (lossy)
  if (c0 === 0x56 && c1 === 0x50 && c2 === 0x38 && c3 === 0x20) {
    if (bytes.length < 30) return null
    if (bytes[23] !== 0x9d || bytes[24] !== 0x01 || bytes[25] !== 0x2a) return null
    const width = (bytes[26] | (bytes[27] << 8)) & 0x3fff
    const height = (bytes[28] | (bytes[29] << 8)) & 0x3fff
    return width > 0 && height > 0 ? { width, height } : null
  }
  // 'VP8L' (lossless)
  if (c0 === 0x56 && c1 === 0x50 && c2 === 0x38 && c3 === 0x4c) {
    if (bytes.length < 25 || bytes[20] !== 0x2f) return null
    const b = (bytes[21] | (bytes[22] << 8) | (bytes[23] << 16) | (bytes[24] << 24)) >>> 0
    const width = (b & 0x3fff) + 1
    const height = ((b >>> 14) & 0x3fff) + 1
    return width > 0 && height > 0 ? { width, height } : null
  }
  // 'VP8X' (extended)
  if (c0 === 0x56 && c1 === 0x50 && c2 === 0x38 && c3 === 0x58) {
    if (bytes.length < 30) return null
    const width = (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16)) + 1
    const height = (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16)) + 1
    return width > 0 && height > 0 ? { width, height } : null
  }
  return null
}

function readFileHeadBytes(abs: string, maxLen = 65536): Uint8Array {
  let fd: number | null = null
  try {
    fd = openSync(abs, 'r')
    const buf = Buffer.allocUnsafe(maxLen)
    const n = readSync(fd, buf, 0, maxLen, 0)
    return buf.subarray(0, Math.max(0, n))
  } finally {
    if (fd != null) {
      try { closeSync(fd) } catch { /* ignore */ }
    }
  }
}

function inspectRasterImageMeta(headBytes: Uint8Array, totalBytes: number, extHint: string): ImageMeta {
  const parsed = parseImageInfo(headBytes)
  if (parsed != null && parsed.ext !== 'svg') {
    return {
      format: parsed.ext,
      width: parsed.widthPx,
      height: parsed.heightPx,
      bytes: totalBytes,
    }
  }
  const webp = parseWebpDimensions(headBytes)
  if (webp != null) {
    return {
      format: 'webp',
      width: webp.width,
      height: webp.height,
      bytes: totalBytes,
    }
  }
  const normFmt = extHint === 'jpg' ? 'jpeg' : (extHint || 'unknown')
  return {
    format: normFmt,
    width: 0,
    height: 0,
    bytes: totalBytes,
  }
}

async function castImageAttachmentRef(
  deps: HostToolsDeps,
  abs: string,
  fileName: string,
  mediaType: ImageMediaType,
  totalBytes: number,
  meta: ImageMeta,
): Promise<{ image?: NormalizedImageRef; warning?: string }> {
  let service: AttachmentService | undefined
  try {
    const raw = deps.driver?.resolve?.('attachments') as AttachmentService | undefined
    if (raw != null && typeof raw === 'object') service = raw
  } catch {
    service = undefined
  }
  if (service == null || typeof service.saveImage !== 'function') {
    return {
      warning: '当前宿主环境未提供图像附件能力（attachments.saveImage），仅返回图片元信息；如需直接看图，请确认宿主与模型支持多模态图像输入。',
    }
  }
  const limits = limitsFrom(service)
  if (totalBytes > limits.maxImageBytes) {
    const limitMb = Math.max(1, Math.round(limits.maxImageBytes / (1024 * 1024)))
    return {
      warning: `图片体积（${totalBytes} B）超过单图上限 ${limitMb} MiB，未加载原图图像块，仅返回图片元信息。`,
    }
  }
  try {
    const data = readFileSync(abs)
    const rawRef = await service.saveImage({ data, mediaType, name: fileName })
    if (rawRef == null || typeof rawRef !== 'object') {
      return { warning: '宿主 attachments.saveImage 未返回有效图像引用，仅返回图片元信息。' }
    }
    const r = rawRef as Record<string, unknown>
    const attachmentId = typeof r.attachmentId === 'string' ? r.attachmentId.trim() : ''
    if (attachmentId === '') {
      return { warning: '宿主 attachments.saveImage 缺少 attachmentId，仅返回图片元信息。' }
    }
    const refMediaType = typeof r.mediaType === 'string' && r.mediaType.trim() !== '' ? r.mediaType.trim() : mediaType
    const refBytes = typeof r.bytes === 'number' && Number.isFinite(r.bytes) && r.bytes >= 0 ? Math.round(r.bytes) : totalBytes
    const refWidth = typeof r.width === 'number' && Number.isFinite(r.width) && r.width >= 0 ? Math.round(r.width) : meta.width
    const refHeight = typeof r.height === 'number' && Number.isFinite(r.height) && r.height >= 0 ? Math.round(r.height) : meta.height
    const refName = typeof r.name === 'string' && r.name.trim() !== '' ? r.name.trim() : fileName
    return {
      image: {
        attachmentId,
        mediaType: refMediaType,
        bytes: refBytes,
        width: refWidth,
        height: refHeight,
        ...(refName !== '' ? { name: refName } : {}),
      },
    }
  } catch (e) {
    return {
      warning: `图像块铸造失败（${e instanceof Error ? e.message : String(e)}），当前环境/模型无法直接加载原图，仅返回图片元信息。`,
    }
  }
}

function decodeXmlEntities(raw: string): string {
  return raw
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex: string) => {
      const code = Number.parseInt(hex, 16)
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : ''
    })
    .replace(/&#(\d+);/g, (_m, dec: string) => {
      const code = Number.parseInt(dec, 10)
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : ''
    })
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
}

function parseSvgReadableInfo(svgText: string, totalBytes: number): {
  imageInfo: ImageMeta
  viewBox?: string
  readableText: string
  textsCount: number
} {
  const bytes = Buffer.from(svgText, 'utf8')
  const parsed = parseImageInfo(bytes)
  const width = parsed?.widthPx ?? 0
  const height = parsed?.heightPx ?? 0

  const tagMatch = /<svg\b((?:"[^"]*"|'[^']*'|[^'">])*)>/i.exec(svgText)
  const attrs = tagMatch?.[1] ?? ''
  const vbMatch = /(?:^|\s)viewBox\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attrs)
  const viewBox = (vbMatch?.[1] ?? vbMatch?.[2] ?? '').trim() || undefined

  const cleaned = svgText
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')

  const seen = new Set<string>()
  const titles: string[] = []
  const descs: string[] = []
  const textItems: string[] = []

  const pushUnique = (target: string[], raw: string): void => {
    const norm = decodeXmlEntities(raw).replace(/\s+/g, ' ').trim()
    if (norm === '') return
    const key = norm.toLowerCase()
    if (seen.has(key)) return
    seen.add(key)
    target.push(norm)
  }

  const elemRe = /<(title|desc|text)\b[^>]*>([\s\S]*?)<\/\1>/gi
  let m: RegExpExecArray | null
  while ((m = elemRe.exec(cleaned)) !== null) {
    const tag = m[1].toLowerCase()
    const inner = m[2]
    if (tag === 'title') {
      pushUnique(titles, inner.replace(/<[^>]+>/g, ' '))
    } else if (tag === 'desc') {
      pushUnique(descs, inner.replace(/<[^>]+>/g, ' '))
    } else {
      const tspanRe = /<tspan\b[^>]*>([\s\S]*?)<\/tspan>/gi
      let tm: RegExpExecArray | null
      let hasTspan = false
      const parts: string[] = []
      while ((tm = tspanRe.exec(inner)) !== null) {
        hasTspan = true
        const seg = decodeXmlEntities(tm[1].replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim()
        if (seg !== '') parts.push(seg)
      }
      if (hasTspan) {
        for (const p of parts) pushUnique(textItems, p)
        // 若 <text> 内同时有 tspan 之外的裸文本也一并补采
        const outside = inner.replace(/<tspan\b[^>]*>[\s\S]*?<\/tspan>/gi, ' ').replace(/<[^>]+>/g, ' ')
        pushUnique(textItems, outside)
      } else {
        pushUnique(textItems, inner.replace(/<[^>]+>/g, ' '))
      }
    }
  }

  const lines: string[] = [
    `[SVG 矢量图摘要]`,
    `- 画布尺寸：${width > 0 && height > 0 ? `${width} × ${height} px` : '未知'}${viewBox ? `（viewBox="${viewBox}"）` : ''}`,
    `- 体积：${totalBytes} B ｜ SVG 源码字符数：${svgText.length} 字符`,
  ]
  if (titles.length > 0) lines.push(`- 标题（<title>）：${titles.join('；')}`)
  if (descs.length > 0) lines.push(`- 说明（<desc>）：${descs.join('；')}`)
  if (textItems.length > 0) {
    lines.push('', `### 图形可读文字（共 ${textItems.length} 条）`)
    for (const t of textItems) lines.push(`- ${t}`)
  } else {
    lines.push('', '（该 SVG 矢量图未包含可读的 <text>/<tspan> 文字节点）')
  }

  return {
    imageInfo: { format: 'svg', width, height, bytes: totalBytes },
    viewBox,
    readableText: lines.join('\n'),
    textsCount: titles.length + descs.length + textItems.length,
  }
}

interface UnitOutputReadResult {
  rel: string
  abs: string
  exists: boolean
  text: string
  kind: 'text' | 'raster-image' | 'svg'
  imageInfo?: ImageMeta
}

function readUnitOutputByAbs(rel: string, abs: string): UnitOutputReadResult {
  const ext = extname(abs).replace(/^\./, '').toLowerCase()
  if (ext === 'xlsx') {
    try {
      const wb = parseXlsxFile(abs)
      const sheetLines = wb.sheets.map((sh, idx) =>
        `- [${idx + 1}] ${sh.name}（${Math.max(0, sh.maxRow + 1)} 行 × ${Math.max(0, sh.maxCol + 1)} 列${sh.merges.length > 0 ? `，合并区 ${sh.merges.length} 处` : ''}）`)
      const tableMd = renderXlsxForEdit(wb, { maxRowsPerSheet: 150, maxChars: 36000 })
      const text = [
        `[Excel 表格产物：${rel}]`,
        `工作表清单（共 ${wb.sheets.length} 张）：`,
        ...sheetLines,
        '',
        tableMd,
        '',
        '> 提示：如需原位修改本 Excel 表格（保留原样式、公式与合并区），请调用 `solution_edit_xlsx` 工具。',
      ].join('\n')
      return { rel, abs, exists: true, text, kind: 'text' }
    } catch (e) {
      return {
        rel,
        abs,
        exists: true,
        text: `[Excel 表格产物读取失败：${rel}]\n错误：${e instanceof Error ? e.message : String(e)}`,
        kind: 'text',
      }
    }
  }
  if (RASTER_IMAGE_EXTS.has(ext)) {
    const st = statSync(abs)
    const head = readFileHeadBytes(abs)
    const meta = inspectRasterImageMeta(head, st.size, ext)
    const lines = [
      '[图片产物]',
      `- 路径：${rel}`,
      `- 格式：${meta.format.toUpperCase()}`,
      `- 尺寸：${meta.width > 0 && meta.height > 0 ? `${meta.width} × ${meta.height} px` : '未知'}`,
      `- 体积：${st.size} B`,
    ]
    return { rel, abs, exists: true, text: lines.join('\n'), kind: 'raster-image', imageInfo: meta }
  }
  if (ext === 'svg') {
    const st = statSync(abs)
    if (st.size > MAX_SVG_READ_BYTES) {
      return {
        rel,
        abs,
        exists: true,
        text: `[SVG 矢量图产物]\n- 路径：${rel}\n- 体积：${st.size} B（超过 5MB 文本提取上限，已跳过源码读取）`,
        kind: 'svg',
        imageInfo: { format: 'svg', width: 0, height: 0, bytes: st.size },
      }
    }
    const raw = readFileSync(abs, 'utf8').replace(/^\uFEFF/, '')
    const parsed = parseSvgReadableInfo(raw, st.size)
    return {
      rel,
      abs,
      exists: true,
      text: parsed.readableText,
      kind: 'svg',
      imageInfo: parsed.imageInfo,
    }
  }
  return { rel, abs, exists: true, text: readFileSync(abs, 'utf8'), kind: 'text' }
}

function readUnitOutputText(projectDir: string, unit: Unit): UnitOutputReadResult {
  const rel = (unit.output ?? '').trim().replace(/\\/g, '/')
  const abs = rel !== '' ? outputAbs(projectDir, rel) : ''
  if (abs !== '' && existsSync(abs)) {
    try {
      return readUnitOutputByAbs(rel || formOutputRel(unit), abs)
    } catch { /* fall through */ }
  }
  if (unit.form != null) {
    const fAbs = formOutputAbs(projectDir, unit)
    if (existsSync(fAbs)) {
      try {
        return readUnitOutputByAbs(formOutputRel(unit), fAbs)
      } catch { /* fall through */ }
    }
  }
  return { rel, abs: '', exists: false, text: '', kind: 'text' }
}

/* ---------------- 表格公式详细解析辅助（复用 formula.ts 纯 TS 引擎） ---------------- */

function splitPipeRow(line: string): string[] {
  let s = line.trim()
  if (s.startsWith('|')) s = s.slice(1)
  if (s.endsWith('|')) {
    let slashes = 0
    for (let i = s.length - 2; i >= 0 && s.charCodeAt(i) === 92; i -= 1) slashes += 1
    if (slashes % 2 === 0) s = s.slice(0, -1)
  }
  const cells: string[] = []
  let cur = ''
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i]
    if (ch === '\\' && i + 1 < s.length && s[i + 1] === '|') {
      cur += '|'
      i += 1
      continue
    }
    if (ch === '|') {
      cells.push(cur.trim())
      cur = ''
      continue
    }
    cur += ch
  }
  cells.push(cur.trim())
  return cells
}

function isSepRow(line: string): boolean {
  const t = line.trim()
  if (t === '' || !t.includes('|')) return false
  const cells = splitPipeRow(t)
  return cells.length > 0 && cells.every((c) => /^:?-{1,}:?$/.test(c))
}

function parseMetaFormulas(line: string): TableFormulaMap | null {
  const trimmed = line.trim()
  const cm = /^<!--\s*表格\s*[|｜](.+?)\s*-->$/.exec(trimmed)
  const bm = cm == null ? /^[【〖](?:封面)?表格[|｜]([^】〗]+)[】〗]$/.exec(trimmed) : null
  const body = cm?.[1] ?? bm?.[1]
  if (body == null) return null
  for (const part of body.split(/[|｜]/)) {
    const t = part.trim()
    const fm = /^(?:公式|formulas?)\s*[=:]\s*(.+)$/i.exec(t)
    if (fm != null) {
      const parsed = parseFormulaMapJson(fm[1])
      if (parsed != null) return parsed
    }
  }
  return null
}

interface CheckedFormulaCell {
  tableIndex: number
  coord: string
  formula: string
  before: string
  after: string
  changed: boolean
  error?: string
}

function inspectMarkdownFormulaDetails(markdown: string): {
  tablesChecked: number
  cells: CheckedFormulaCell[]
  inlineErrors: Array<{ tableIndex: number; coord: string; code: string }>
} {
  const lines = markdown.split(/\r?\n/)
  let inFence = false
  let tableIndex = 0
  const cells: CheckedFormulaCell[] = []
  const inlineErrors: Array<{ tableIndex: number; coord: string; code: string }> = []

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    if (/^\s{0,3}(`{3,}|~{3,})/.test(line)) {
      inFence = !inFence
      continue
    }
    if (inFence) continue
    const formulas = parseMetaFormulas(line)
    if (formulas == null) continue
    const headIdx = i + 1
    const sepIdx = i + 2
    if (sepIdx >= lines.length) continue
    if (!lines[headIdx].includes('|') || !isSepRow(lines[sepIdx])) continue

    const rawHeader = splitPipeRow(lines[headIdx])
    const rawSep = splitPipeRow(lines[sepIdx])
    const rawBody: string[][] = []
    let j = sepIdx + 1
    while (j < lines.length) {
      const rl = lines[j]
      if (rl.trim() === '' || !rl.includes('|') || isSepRow(rl)) break
      rawBody.push(splitPipeRow(rl))
      j += 1
    }

    let colCount = Math.max(rawHeader.length, rawSep.length, 1)
    for (const r of rawBody) if (r.length > colCount) colCount = r.length
    const padRow = (r: string[]): string[] => Array.from({ length: colCount }, (_, c) => r[c] ?? '')
    const grid = [padRow(rawHeader), ...rawBody.map(padRow)]
    const recalc = recalculateTableGrid(grid, formulas)

    for (const [coord, entry] of Object.entries(formulas)) {
      const res = recalc.results[coord]
      const parsed = parseCellCoord(coord)
      const before = parsed != null ? (grid[parsed.row]?.[parsed.col] ?? '') : ''
      const after = parsed != null
        ? (recalc.rows[parsed.row]?.[parsed.col] ?? res?.formatted ?? '')
        : (res?.formatted ?? '')
      if (cells.length < 120) {
        cells.push({
          tableIndex,
          coord,
          formula: entry.f,
          before,
          after,
          changed: before.trim() !== after.trim(),
          ...(res?.error != null ? { error: res.error } : {}),
        })
      }
    }

    // 检查重算后的单元格文本中是否残留任何错误码
    for (let r = 0; r < recalc.rows.length; r += 1) {
      for (let c = 0; c < recalc.rows[r].length; c += 1) {
        const val = recalc.rows[r][c] ?? ''
        const hitCode = FORMULA_ERR_CODES.find((code) => val.includes(code))
        if (hitCode != null) {
          inlineErrors.push({ tableIndex, coord: `${colIndexToLetters(c)}${r + 1}`, code: hitCode })
        }
      }
    }

    tableIndex += 1
    i = j - 1
  }

  return { tablesChecked: tableIndex, cells, inlineErrors }
}

/* ---------------- 5 个 DSH 原生工具定义 ---------------- */

const projectCandidateSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    name: { type: 'string', required: true },
    project: { type: 'string', required: true },
    scenario: { type: 'string', required: true },
  },
} as const

const unitCandidateSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    unitId: { type: 'string', required: true },
    title: { type: 'string', required: true },
    status: { type: 'string', required: true },
    headingNum: { type: 'string' },
    parentTitle: { type: 'string' },
    type: { type: 'string' },
  },
} as const

const uiActionSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    kind: { type: 'string', required: true },
    label: { type: 'string' },
    project: { type: 'string' },
    name: { type: 'string' },
    unitId: { type: 'string' },
    deliverableId: { type: 'string' },
    view: { type: 'string' },
    manager: { type: 'string' },
    scenario: { type: 'string' },
    nodeKey: { type: 'string' },
    coverId: { type: 'string' },
    templateId: { type: 'string' },
  },
} as const

const scenarioCandidateSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    name: { type: 'string', required: true },
    description: { type: 'string', required: true },
    defaultNodes: { type: 'integer', required: true },
  },
} as const

function hostAssetRootOf(deps: HostToolsDeps): string {
  const d = typeof deps.dataRoot === 'string' ? deps.dataRoot.trim() : ''
  return d !== '' ? d : deps.stateDir
}

function hostProjectBaseOf(deps: HostToolsDeps): string {
  const p = String(deps.projectRoot ?? '').trim()
  return p !== '' ? resolvePath(p) : join(hostAssetRootOf(deps), 'projects')
}

function scenarioDefaultInfo(sc: Scenario): { defaultNodes: number; depsByKey: Map<string, string[]> } {
  const depsByKey = new Map<string, string[]>()
  const fwRef = sc.board.frameworks?.[0]
  if (fwRef != null) {
    try {
      const fwFile = resolveFrom(sc.dir, fwRef.file)
      if (existsSync(fwFile)) {
        const fw = parseFramework(JSON.parse(readFileSync(fwFile, 'utf8')), fwRef.name)
        let count = 0
        for (const slot of fw.slots) {
          if (slot.type !== 'task') continue
          if (slot.deliverable !== true) count += 1
          if (Array.isArray(slot.deps) && slot.deps.length > 0) {
            depsByKey.set(slot.key, [...slot.deps])
          }
        }
        return { defaultNodes: count, depsByKey }
      }
    } catch { /* 框架读取失败时回落节点库计数 */ }
  }
  return { defaultNodes: 0, depsByKey }
}

function listScenarioCandidates(deps: HostToolsDeps): Array<{ name: string; description: string; defaultNodes: number; dir: string }> {
  const scanned = scanScenarioRoots(deps.scenarioRoots)
  const out: Array<{ name: string; description: string; defaultNodes: number; dir: string }> = []
  for (const s of scanned.scenarios) {
    let description = ''
    let defaultNodes = 0
    try {
      const sc = parseScenario(s.dir)
      description = String(sc.description ?? '').trim()
      defaultNodes = scenarioDefaultInfo(sc).defaultNodes
    } catch { /* 单个场景解析失败跳过细节 */ }
    out.push({ name: s.name, description, defaultNodes, dir: s.dir })
  }
  return out
}

function resolveScenarioByQuery(
  deps: HostToolsDeps,
  queryRaw: string | undefined,
  allowSingleFallback = false,
): { ok: true; scenario: Scenario } | { ok: false; error: string; candidates: Array<{ name: string; description: string; defaultNodes: number }> } {
  const all = listScenarioCandidates(deps)
  const toCand = (list: typeof all) => list.slice(0, 15).map(({ name, description, defaultNodes }) => ({ name, description, defaultNodes }))
  const q = String(queryRaw ?? '').trim()
  if (q === '') {
    if (allowSingleFallback && all.length === 1) {
      try {
        return { ok: true, scenario: parseScenario(all[0].dir) }
      } catch (e) {
        return { ok: false, error: '解析默认场景失败：' + (e instanceof Error ? e.message : String(e)), candidates: toCand(all) }
      }
    }
    return {
      ok: false,
      error: all.length === 0 ? '当前尚未配置任何可用场景' : '请提供 scenario 参数指定场景名称',
      candidates: toCand(all),
    }
  }

  const qLower = q.toLowerCase()
  const exact = all.filter((s) => s.name.trim().toLowerCase() === qLower)
  if (exact.length === 1) {
    try {
      return { ok: true, scenario: parseScenario(exact[0].dir) }
    } catch (e) {
      return { ok: false, error: '解析场景失败：' + (e instanceof Error ? e.message : String(e)), candidates: toCand(all) }
    }
  }
  const fuzzy = all.filter((s) => s.name.toLowerCase().includes(qLower) || s.description.toLowerCase().includes(qLower))
  if (fuzzy.length === 1) {
    try {
      return { ok: true, scenario: parseScenario(fuzzy[0].dir) }
    } catch (e) {
      return { ok: false, error: '解析场景失败：' + (e instanceof Error ? e.message : String(e)), candidates: toCand(all) }
    }
  }
  if (fuzzy.length > 1) {
    return {
      ok: false,
      error: `关键字「${q}」匹配到 ${fuzzy.length} 个场景，请指定更精确的场景名称`,
      candidates: toCand(fuzzy),
    }
  }
  return {
    ok: false,
    error: `未找到名为「${q}」的场景`,
    candidates: toCand(all),
  }
}

function scenarioLibraryPaths(sc: Scenario): { nodesDir: string; manifestFile: string } {
  const nodesRel = String(sc.units?.nodesDir ?? '').trim() || 'nodes'
  const nodesDir = resolveFrom(sc.dir, nodesRel)
  const manifestFile = join(sc.dir, 'nodes.manifest.json')
  return { nodesDir, manifestFile }
}

const HOST_DELIVERABLE_MODULE_ID = 'm_deliverables'

function allocDeliverableId(board: Board): string {
  const used = new Set(board.nodes.map((n) => n.id))
  for (let i = 1; i < 10000; i += 1) {
    const id = 'deliv_' + String(i)
    if (!used.has(id)) return id
  }
  return 'deliv_' + Date.now().toString(36)
}

function ensureHostDeliverableModule(board: Board): string {
  const existing = board.nodes.find((n) => n.type === 'module' && (n.deliverable === true || n.id === HOST_DELIVERABLE_MODULE_ID))
  if (existing != null) {
    existing.doc = false
    existing.deliverable = true
    return existing.id
  }
  const used = new Set(board.nodes.map((n) => n.id))
  let modId = HOST_DELIVERABLE_MODULE_ID
  let idx = 2
  while (used.has(modId)) {
    modId = HOST_DELIVERABLE_MODULE_ID + '_' + String(idx)
    idx += 1
  }
  const res = addUnit(board, { id: modId, type: 'module', parent: null, title: '配套材料' })
  if (res.changed.length === 0) throw new Error(res.skipped[0]?.reason ?? '创建配套材料模块失败')
  const mod = board.nodes.find((n) => n.id === modId)
  if (mod != null) {
    mod.doc = false
    mod.deliverable = true
  }
  return modId
}

function safeDeliverableFilePart(name: string): string {
  const clean = safeDialogName(name).replace(/\s+/g, '_').slice(0, 60)
  return clean !== '' ? clean : '材料'
}

function buildListProjectsTool(deps: HostToolsDeps): ToolDefinition {
  return defineTool({
    name: 'solution_list_projects',
    description: '列出方案工作台中已登记/历史打开过的方案项目摘要（项目名、路径标识、总节点数、已完成/进行中/待确认统计与最近更新时间），支持按关键字过滤。只读。',
    parameters: {
      keyword: { type: 'string', description: '可选：按项目名、场景名或目录名模糊过滤' },
      limit: { type: 'integer', description: '可选：最多返回条数，默认 30，上限 100' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          total: { type: 'integer', required: true },
          shown: { type: 'integer', required: true },
          projects: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                name: { type: 'string', required: true },
                project: { type: 'string', required: true },
                scenario: { type: 'string', required: true },
                totalNodes: { type: 'integer', required: true },
                done: { type: 'integer', required: true },
                doing: { type: 'integer', required: true },
                pendingConfirm: { type: 'integer', required: true },
                pending: { type: 'integer', required: true },
                updatedAt: { type: 'string', required: true },
              },
            },
          },
        },
      },
      render: (_args, value) => {
        if (value.projects.length === 0) {
          return textBlock('未找到已登记的方案项目。')
        }
        const lines = [
          `共找到 ${value.total} 个方案项目（展示前 ${value.shown} 个）：`,
          '',
          '| 项目名称 | 场景 | 完成/总计 | 进行中 | 待确认 | 最近更新 | 路径标识 |',
          '| --- | --- | --- | --- | --- | --- | --- |',
          ...value.projects.map((p) =>
            `| ${p.name} | ${p.scenario || '-'} | ${p.done}/${p.totalNodes} | ${p.doing} | ${p.pendingConfirm} | ${p.updatedAt.slice(0, 16).replace('T', ' ')} | ${p.project} |`,
          ),
        ]
        return textBlock(lines.join('\n'))
      },
    },
    isConcurrencySafe: () => true,
    execute: async (args, exec) => {
      assertNotScopedSubagent('solution_list_projects', exec)
      const kw = (args.keyword ?? '').trim().toLowerCase()
      const limit = Math.max(1, Math.min(100, Math.floor(args.limit ?? 30)))
      let entries = listRegisteredProjects(deps)
      if (kw !== '') {
        entries = entries.filter((e) =>
          e.name.toLowerCase().includes(kw)
          || e.scenario.toLowerCase().includes(kw)
          || basename(e.dir).toLowerCase().includes(kw),
        )
      }
      const sliced = entries.slice(0, limit)
      const projects = sliced.map((entry) => {
        let stats: ProjectProgressStats = {
          totalNodes: entry.tasks,
          done: entry.done,
          doing: 0,
          pendingConfirm: 0,
          blocked: 0,
          pending: Math.max(0, entry.tasks - entry.done),
        }
        try {
          stats = computeBoardStats(load(entry.dir).board)
        } catch { /* 板子损坏时沿用条目粗统计 */ }
        return {
          name: entry.name,
          project: entry.dir,
          scenario: entry.scenario,
          totalNodes: stats.totalNodes,
          done: stats.done,
          doing: stats.doing,
          pendingConfirm: stats.pendingConfirm,
          pending: stats.pending + stats.blocked,
          updatedAt: entry.updatedAt,
        }
      })
      return {
        total: entries.length,
        shown: projects.length,
        projects,
      }
    },
  })
}

function buildProjectSnapshotTool(deps: HostToolsDeps): ToolDefinition {
  return defineTool({
    name: 'solution_project_snapshot',
    description: '读取指定或当前方案项目的精简全景快照：带章节编号的目录树进度、未确认/待补节点列表，以及项目信息表单字段值摘要。project 可省略（自动按当前会话所在项目目录匹配）；支持通过 query 按章节编号前缀（如 "4.4" / "4.4.5"）、章节/节点标题或 ID 精准过滤目录树。只读。',
    parameters: {
      project: { type: 'string', description: '可选：目标项目路径标识或唯一项目名称（支持模糊匹配）；省略时自动按当前会话所在项目目录匹配' },
      query: { type: 'string', description: '可选：按章节编号前缀（如 "4.4" / "4.4.5"）、节点标题、ID 或所属父章节模糊过滤目录树，自动附带祖先链与命中章节的全部子孙节点' },
      includeAllOutline: { type: 'boolean', description: '可选：总节点超过 500 时是否返回更多目录项（默认 false，仅先返回全部章节骨架以节省上下文）' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean', required: true },
          error: { type: 'string' },
          candidates: { type: 'array', items: projectCandidateSchema },
          project: { type: 'string' },
          name: { type: 'string' },
          scenario: { type: 'string' },
          query: { type: 'string' },
          stats: {
            type: 'object',
            additionalProperties: false,
            properties: {
              totalNodes: { type: 'integer', required: true },
              done: { type: 'integer', required: true },
              doing: { type: 'integer', required: true },
              pendingConfirm: { type: 'integer', required: true },
              blocked: { type: 'integer', required: true },
              pending: { type: 'integer', required: true },
            },
          },
          outline: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                id: { type: 'string', required: true },
                headingNum: { type: 'string' },
                title: { type: 'string', required: true },
                parent: { type: 'string', required: true },
                type: { type: 'string', required: true },
                status: { type: 'string', required: true },
                confirmed: { type: 'boolean', required: true },
                hasOutput: { type: 'boolean', required: true },
                notesCount: { type: 'integer', required: true },
              },
            },
          },
          outlineTruncated: { type: 'boolean' },
          pendingOrUnconfirmed: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                unitId: { type: 'string', required: true },
                title: { type: 'string', required: true },
                status: { type: 'string', required: true },
                confirmed: { type: 'boolean', required: true },
                reason: { type: 'string', required: true },
              },
            },
          },
          formSummary: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                unitId: { type: 'string', required: true },
                unitTitle: { type: 'string', required: true },
                fields: {
                  type: 'array',
                  required: true,
                  items: {
                    type: 'object',
                    additionalProperties: false,
                    properties: {
                      key: { type: 'string', required: true },
                      label: { type: 'string', required: true },
                      value: { type: 'string', required: true },
                    },
                  },
                },
              },
            },
          },
        },
      },
      render: (_args, value) => {
        if (!value.ok) {
          const lines = [`无法获取项目快照：${value.error ?? '未知错误'}`]
          if (value.candidates != null && value.candidates.length > 0) {
            lines.push('', '可选项目清单：')
            for (const c of value.candidates) {
              lines.push(`- ${c.name}（${c.scenario || '通用'}） | ${c.project}`)
            }
          }
          return textBlock(lines.join('\n'))
        }
        const st = value.stats!
        const lines = [
          `# 方案项目快照：${value.name ?? ''}`,
          `- 路径标识：${value.project ?? ''}`,
          `- 场景：${value.scenario || '未指定'}`,
          `- 进度：总计 ${st.totalNodes} 节 ｜ 已完成 ${st.done}（待确认 ${st.pendingConfirm}）｜ 进行中 ${st.doing} ｜ 阻塞 ${st.blocked} ｜ 待生成 ${st.pending}`,
          ...(value.query ? [`- 目录过滤：${value.query}`] : []),
        ]

        if (value.formSummary != null && value.formSummary.length > 0) {
          lines.push('', '## 项目信息表单摘要')
          for (const fs of value.formSummary) {
            lines.push(`### ${fs.unitTitle}（${fs.unitId}）`)
            if (fs.fields.length === 0) {
              lines.push('- （尚未填写字段）')
            } else {
              for (const f of fs.fields) {
                lines.push(`- ${f.label}：${f.value}`)
              }
            }
          }
        }

        if (value.pendingOrUnconfirmed != null && value.pendingOrUnconfirmed.length > 0) {
          lines.push('', `## 未确认/待补节点（共 ${value.pendingOrUnconfirmed.length} 项）`)
          for (const item of value.pendingOrUnconfirmed) {
            lines.push(`- [${item.unitId}] ${item.title}（${item.reason}）`)
          }
        }

        if (value.outline != null && value.outline.length > 0) {
          lines.push('', `## 目录树概览（${value.outline.length} 项${value.outlineTruncated ? '，已精简' : ''}）`)
          for (const n of value.outline) {
            const prefix = n.type === 'module' ? '▸ ' : (n.parent !== '' ? '  - ' : '- ')
            const numPart = n.headingNum != null && n.headingNum !== '' ? `${n.headingNum} ` : ''
            const tag = n.type === 'module'
              ? '[章]'
              : `[${n.status}${n.confirmed ? '/已确认' : ''}${n.notesCount > 0 ? `/补充${n.notesCount}` : ''}]`
            lines.push(`${prefix}${numPart}[${n.id}] ${n.title} ${tag}`)
          }
          if (value.outlineTruncated === true) {
            lines.push('', '> [目录提示] 项目节点较多，当前仅展示章节目录骨架或部分条目；可用 `query` 按章节编号（如 "4.4.5"）或关键词精准过滤。')
          }
        } else if (value.query) {
          lines.push('', `## 目录树概览`, `- 未找到与「${value.query}」匹配的章节或节点。`)
        }

        return textBlock(lines.join('\n'))
      },
    },
    isConcurrencySafe: () => true,
    execute: async (args, exec) => {
      assertNotScopedSubagent('solution_project_snapshot', exec)
      const resolved = resolveRegisteredProject(deps, args.project, agentCwdOf(exec))
      if (!resolved.ok) {
        return {
          ok: false,
          error: resolved.error,
          candidates: resolved.candidates,
        }
      }
      const projectDir = resolved.entry.dir
      let loaded
      try {
        loaded = load(projectDir)
      } catch (e) {
        return {
          ok: false,
          error: '读取项目板失败：' + (e instanceof Error ? e.message : String(e)),
        }
      }
      const board = loaded.board
      const stats = computeBoardStats(board)
      const notesByUnit = collectActiveNotesByUnit(readAllEvents(projectDir))
      const nums = headingNumbersOf(board)

      const mainNodes = board.nodes.filter((n) => n.status !== 'canceled' && !isDeliverableNode(board.nodes, n))
      const nodeById = new Map(mainNodes.map((n) => [n.id, n]))
      const childrenByParent = new Map<string, Unit[]>()
      for (const n of mainNodes) {
        const pid = n.parent ?? ''
        const arr = childrenByParent.get(pid) ?? []
        arr.push(n)
        childrenByParent.set(pid, arr)
      }

      const queryStr = typeof args.query === 'string' ? args.query.trim() : ''
      let selectedNodes: Unit[]
      let outlineTruncated = false

      if (queryStr !== '') {
        const qLower = queryStr.toLowerCase()
        const { num: qNum, title: qTitle } = parseQueryNumAndTitle(queryStr)
        const qTitleLower = qTitle.toLowerCase()
        const matchedIds = new Set<string>()
        for (const n of mainNodes) {
          const hNum = headingNumOf(nums, n.id)
          const parentTitle = n.parent != null ? (nodeById.get(n.parent)?.title ?? '') : ''
          const numHit = qNum !== '' && hNum !== '' && (hNum === qNum || hNum.startsWith(qNum + '.'))
          const titleHit = n.title.toLowerCase().includes(qLower)
            || (qTitleLower !== '' && n.title.toLowerCase().includes(qTitleLower))
          const idHit = n.id.toLowerCase().includes(qLower)
          const parentHit = parentTitle !== '' && parentTitle.toLowerCase().includes(qLower)
          const comboHit = hNum !== '' && `${hNum} ${n.title}`.toLowerCase().includes(qLower)
          if (numHit || titleHit || idHit || parentHit || comboHit) {
            matchedIds.add(n.id)
          }
        }
        const keepIds = new Set<string>()
        const addAncestors = (id: string): void => {
          let cur = nodeById.get(id)?.parent ?? null
          const seen = new Set<string>()
          while (cur != null && cur !== '' && !seen.has(cur)) {
            seen.add(cur)
            if (nodeById.has(cur)) keepIds.add(cur)
            cur = nodeById.get(cur)?.parent ?? null
          }
        }
        const addDescendants = (modId: string): void => {
          const stack = [modId]
          const seen = new Set<string>()
          while (stack.length > 0) {
            const pid = stack.pop()!
            if (seen.has(pid)) continue
            seen.add(pid)
            for (const kid of childrenByParent.get(pid) ?? []) {
              keepIds.add(kid.id)
              if (kid.type === 'module') stack.push(kid.id)
            }
          }
        }
        for (const id of matchedIds) {
          keepIds.add(id)
          addAncestors(id)
          const hit = nodeById.get(id)
          if (hit?.type === 'module') addDescendants(id)
        }
        const filtered = mainNodes.filter((n) => keepIds.has(n.id))
        const queryLimit = 300
        outlineTruncated = filtered.length > queryLimit
        selectedNodes = filtered.slice(0, queryLimit)
      } else if (mainNodes.length <= 500) {
        selectedNodes = mainNodes
        outlineTruncated = false
      } else if (args.includeAllOutline === true) {
        const allLimit = 800
        outlineTruncated = mainNodes.length > allLimit
        selectedNodes = mainNodes.slice(0, allLimit)
      } else {
        const modulesOnly = mainNodes.filter((n) => n.type === 'module')
        const modLimit = 500
        selectedNodes = modulesOnly.slice(0, modLimit)
        outlineTruncated = selectedNodes.length < mainNodes.length
      }

      const outline = selectedNodes.map((n) => {
        const outRel = n.type === 'task' ? (n.output ?? '').trim() : ''
        const outFile = outRel !== '' ? outputAbs(projectDir, outRel) : ''
        const hasOutput = outFile !== '' && existsSync(outFile)
        const notesCount = notesByUnit.get(n.id)?.length ?? (typeof n.note === 'string' && n.note.trim() !== '' ? 1 : 0)
        const hNum = headingNumOf(nums, n.id)
        return {
          id: n.id,
          ...(hNum !== '' ? { headingNum: hNum } : {}),
          title: n.title,
          parent: n.parent ?? '',
          type: n.type,
          status: n.status,
          confirmed: n.confirmed === true,
          hasOutput,
          notesCount,
        }
      })

      const pendingOrUnconfirmed: Array<{ unitId: string; title: string; status: string; confirmed: boolean; reason: string }> = []
      for (const n of mainNodes) {
        if (n.type !== 'task') continue
        if (pendingOrUnconfirmed.length >= 60) break
        if (n.status === 'done' && n.confirmed === true) continue
        const reason = n.status === 'done'
          ? '已完成待确认'
          : n.status === 'doing'
            ? '生成中'
            : n.status === 'blocked'
              ? '已阻塞'
              : '待生成/待补充'
        pendingOrUnconfirmed.push({
          unitId: n.id,
          title: n.title,
          status: n.status,
          confirmed: n.confirmed === true,
          reason,
        })
      }

      const formNodes = mainNodes
        .filter((n) => n.type === 'task' && n.form != null && Array.isArray(n.form.fields) && n.form.fields.length > 0)
        .sort((a, b) => Number(isProjectInfoForm(b.id, b.form)) - Number(isProjectInfoForm(a.id, a.form)))
        .slice(0, 3)

      const formSummary = formNodes.map((fn) => {
        const form = fn.form!
        const full = readFormFullValues(projectDir, form, fn.id, formOutputRel(fn))
        const draft = readFormDraft(projectDir, fn.id)
        const values = { ...full.values, ...(draft?.values ?? {}) }
        const tables = { ...full.tables, ...(draft?.tables ?? {}) }
        const fields: Array<{ key: string; label: string; value: string }> = []
        for (const f of form.fields) {
          if (fields.length >= 50) break
          if (f.type === 'table') {
            const rows = tables[f.key] ?? []
            if (rows.length > 0) {
              fields.push({ key: f.key, label: f.label, value: `共 ${rows.length} 行` })
            }
          } else {
            const v = String(values[f.key] ?? '').trim()
            if (v !== '') {
              fields.push({
                key: f.key,
                label: f.label,
                value: v.length > 200 ? v.slice(0, 200) + '…' : v,
              })
            }
          }
        }
        return {
          unitId: fn.id,
          unitTitle: fn.title,
          fields,
        }
      })

      return {
        ok: true,
        project: projectDir,
        name: resolved.entry.name,
        scenario: resolved.entry.scenario,
        ...(queryStr !== '' ? { query: queryStr } : {}),
        stats,
        outline,
        outlineTruncated,
        pendingOrUnconfirmed,
        formSummary,
      }
    },
  })
}

const moduleSectionSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    unitId: { type: 'string', required: true },
    headingNum: { type: 'string' },
    title: { type: 'string', required: true },
    status: { type: 'string', required: true },
    confirmed: { type: 'boolean', required: true },
    outputRel: { type: 'string' },
    content: { type: 'string', required: true },
    totalChars: { type: 'integer', required: true },
    truncated: { type: 'boolean', required: true },
    notesCount: { type: 'integer', required: true },
    materialsCount: { type: 'integer', required: true },
  },
} as const

const batchReadItemSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    query: { type: 'string', required: true },
    ok: { type: 'boolean', required: true },
    error: { type: 'string' },
    unitCandidates: { type: 'array', items: unitCandidateSchema },
    type: { type: 'string' },
    unitId: { type: 'string' },
    headingNum: { type: 'string' },
    title: { type: 'string' },
    status: { type: 'string' },
    confirmed: { type: 'boolean' },
    outputRel: { type: 'string' },
    content: { type: 'string' },
    totalChars: { type: 'integer' },
    truncated: { type: 'boolean' },
    notesCount: { type: 'integer' },
    materialsCount: { type: 'integer' },
    sections: { type: 'array', items: moduleSectionSchema },
  },
} as const

function buildReadUnitTool(deps: HostToolsDeps): ToolDefinition {
  return defineTool({
    name: 'solution_read_unit',
    description: '读取指定或当前方案项目的节点正文或整章内容（同时支持 task 节点与 module 章节目录，支持 unitId、章节编号如 "4.4.5" / "4.4.5.1"、编号+标题如 "4.4.5 第三方接入服务" 及标题模糊匹配）。查多节或整章时请优先传章节编号/章节名，或使用 units 数组（最多 12 项）在一次工具调用中批量读取，不要逐节串行调用。project 省略时自动按当前会话所在项目目录匹配，共享 maxChars（默认 16000，上限 40000）防上下文溢出。只读。',
    parameters: {
      project: { type: 'string', description: '可选：目标项目路径标识或唯一项目名称；省略时自动按当前会话所在项目目录匹配' },
      unit: { type: 'string', description: '可选（与 units 至少传一个）：单个目标节点/章节的 ID、章节编号（如 "4.4.5"）或标题' },
      units: {
        type: 'array',
        items: { type: 'string' },
        description: '可选（与 unit 至少传一个）：批量读取多个节点或章节（最多 12 项，每项支持 ID / 章节编号 / 编号+标题 / 模糊标题），按总字数预算共享 maxChars',
      },
      maxChars: { type: 'integer', description: '可选：正文总最大返回字符数，默认 16000，范围 200–40000' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean', required: true },
          error: { type: 'string' },
          projectCandidates: { type: 'array', items: projectCandidateSchema },
          unitCandidates: { type: 'array', items: unitCandidateSchema },
          project: { type: 'string' },
          mode: { type: 'string' },
          unitId: { type: 'string' },
          headingNum: { type: 'string' },
          title: { type: 'string' },
          status: { type: 'string' },
          confirmed: { type: 'boolean' },
          outputRel: { type: 'string' },
          content: { type: 'string' },
          totalChars: { type: 'integer' },
          truncated: { type: 'boolean' },
          image: imageAttachmentRefSchema,
          imageInfo: imageMetaSchema,
          sections: { type: 'array', items: moduleSectionSchema },
          items: { type: 'array', items: batchReadItemSchema },
          materials: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                name: { type: 'string', required: true },
                rel: { type: 'string', required: true },
                exists: { type: 'boolean', required: true },
                bytes: { type: 'integer', required: true },
              },
            },
          },
          notes: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                at: { type: 'string', required: true },
                text: { type: 'string', required: true },
                attachments: { type: 'array', required: true, items: { type: 'string' } },
              },
            },
          },
        },
      },
      render: (_args, value) => {
        if (!value.ok) {
          const lines = [`读取节点失败：${value.error ?? '未知错误'}`]
          if (value.projectCandidates != null && value.projectCandidates.length > 0) {
            lines.push('', '可选项目：')
            for (const c of value.projectCandidates) lines.push(`- ${c.name} | ${c.project}`)
          }
          if (value.unitCandidates != null && value.unitCandidates.length > 0) {
            lines.push('', '可选章节/节点：')
            for (const u of value.unitCandidates) lines.push(formatUnitCandidateLine(u))
          }
          if (value.items != null && value.items.length > 0) {
            lines.push('', '批量明细：')
            for (const it of value.items) {
              lines.push(`- 「${it.query}」：${it.error ?? '未命中'}`)
              if (it.unitCandidates != null && it.unitCandidates.length > 0) {
                for (const c of it.unitCandidates.slice(0, 5)) lines.push('  ' + formatUnitCandidateLine(c))
              }
            }
          }
          return textBlock(lines.join('\n'))
        }

        const renderSectionEntry = (sec: {
          unitId: string
          headingNum?: string
          title: string
          status: string
          confirmed: boolean
          content: string
          totalChars: number
          truncated: boolean
          notesCount: number
        }): string[] => {
          const numPart = sec.headingNum != null && sec.headingNum !== '' ? `${sec.headingNum} ` : ''
          const meta = `${sec.status}${sec.confirmed ? '/已确认' : ''}${sec.notesCount > 0 ? `/补充${sec.notesCount}` : ''}`
          const out = [`### ${numPart}${sec.title}（${sec.unitId}，${meta}）`]
          if (sec.content === '') {
            out.push('（当前暂无已生成正文）')
          } else {
            out.push(sec.content)
            if (sec.truncated) {
              out.push(`> [已截断] 显示前 ${sec.content.length} / 共 ${sec.totalChars} 字。`)
            }
          }
          return out
        }

        if (value.mode === 'module') {
          const numPart = value.headingNum != null && value.headingNum !== '' ? `${value.headingNum} ` : ''
          const secs = value.sections ?? []
          const lines = [
            `# 章节：${numPart}${value.title ?? ''}（${value.unitId ?? ''}，共 ${secs.length} 节）`,
          ]
          if (secs.length === 0) {
            lines.push('', '（该章节下暂无正文子节点）')
          } else {
            for (const sec of secs) {
              lines.push('', ...renderSectionEntry(sec))
            }
          }
          if (value.truncated === true) {
            lines.push('', `> [部分节已截断] 总正文共 ${value.totalChars ?? 0} 字，可增大 maxChars（上限 40000）或按单节 unitId 精确读取。`)
          }
          return textBlock(lines.join('\n'))
        }

        if (value.mode === 'batch') {
          const items = value.items ?? []
          const okCount = items.filter((x) => x.ok).length
          const lines = [`# 批量读取结果（命中 ${okCount} / ${items.length} 项）`]
          for (const it of items) {
            if (!it.ok) {
              lines.push('', `## ✗ 「${it.query}」：${it.error ?? '未找到'}`)
              if (it.unitCandidates != null && it.unitCandidates.length > 0) {
                for (const c of it.unitCandidates.slice(0, 6)) lines.push(formatUnitCandidateLine(c))
              }
              continue
            }
            const numPart = it.headingNum != null && it.headingNum !== '' ? `${it.headingNum} ` : ''
            if (it.type === 'module') {
              const secs = it.sections ?? []
              lines.push('', `## ▸ 章节：${numPart}${it.title ?? ''}（${it.unitId ?? ''}，共 ${secs.length} 节）`)
              if (secs.length === 0) {
                lines.push('（该章节下暂无正文子节点）')
              } else {
                for (const sec of secs) lines.push('', ...renderSectionEntry(sec))
              }
            } else {
              lines.push('', ...renderSectionEntry({
                unitId: it.unitId ?? '',
                headingNum: it.headingNum,
                title: it.title ?? '',
                status: it.status ?? '',
                confirmed: it.confirmed === true,
                content: it.content ?? '',
                totalChars: it.totalChars ?? 0,
                truncated: it.truncated === true,
                notesCount: it.notesCount ?? 0,
              }))
            }
          }
          if (value.truncated === true) {
            lines.push('', `> [部分内容已截断] 总正文共 ${value.totalChars ?? 0} 字，可增大 maxChars（上限 40000）或单节精确读取。`)
          }
          return textBlock(lines.join('\n'))
        }

        const numPart = value.headingNum != null && value.headingNum !== '' ? `${value.headingNum} ` : ''
        const lines = [
          `# 节点：${numPart}${value.title ?? ''}（${value.unitId ?? ''}）`,
          `- 状态：${value.status ?? ''}${value.confirmed ? '（已确认）' : ''}`,
          ...(value.outputRel ? [`- 产物路径：${value.outputRel}`] : []),
        ]
        const mats = value.materials ?? []
        if (mats.length > 0) {
          lines.push('', `## 关联素材（${mats.length} 项）`)
          for (const m of mats) {
            lines.push(`- ${m.name}（${m.exists ? `${m.bytes} B` : '缺失'}，${m.rel}）`)
          }
        }
        const notes = value.notes ?? []
        if (notes.length > 0) {
          lines.push('', `## 补充记录（${notes.length} 条）`)
          for (const note of notes) {
            const att = note.attachments.length > 0 ? ` [附件：${note.attachments.join('、')}]` : ''
            lines.push(`- ${note.at !== '' ? `[${note.at.slice(0, 16).replace('T', ' ')}] ` : ''}${note.text}${att}`)
          }
        }
        const body = value.content ?? ''
        lines.push('', '## 节点正文')
        if (body === '') {
          lines.push('（当前暂无已生成正文）')
        } else {
          lines.push(body)
          if (value.truncated === true) {
            lines.push('', `> [已截断] 当前仅显示前 ${body.length} / 共 ${value.totalChars ?? body.length} 字，可增大 maxChars 参数读取更多。`)
          }
        }
        if (value.image != null) {
          lines.push('', '> 已随本次读取结果附带节点原图图像块，可直接审阅图片产物。')
          return [...textBlock(lines.join('\n')), { type: 'image' as const, attachment: value.image as any }]
        }
        return textBlock(lines.join('\n'))
      },
    },
    isConcurrencySafe: () => true,
    execute: async (args, exec) => {
      assertNotScopedSubagent('solution_read_unit', exec)
      const resolvedProj = resolveRegisteredProject(deps, args.project, agentCwdOf(exec))
      if (!resolvedProj.ok) {
        return {
          ok: false,
          error: resolvedProj.error,
          projectCandidates: resolvedProj.candidates,
        }
      }
      const projectDir = resolvedProj.entry.dir
      let loaded
      try {
        loaded = load(projectDir)
      } catch (e) {
        return { ok: false, error: '读取项目板失败：' + (e instanceof Error ? e.message : String(e)) }
      }
      const board = loaded.board
      const nums = headingNumbersOf(board)
      const maxChars = Math.max(200, Math.min(40_000, Math.floor(args.maxChars ?? 16_000)))
      const notesByUnit = collectActiveNotesByUnit(readAllEvents(projectDir))
      const countNotes = (u: Unit): number => {
        const list = notesByUnit.get(u.id) ?? []
        const boardNote = typeof u.note === 'string' ? u.note.trim() : ''
        if (boardNote !== '' && !list.some((n) => n.text === boardNote)) return list.length + 1
        return list.length
      }

      const batchRaw = Array.isArray(args.units)
        ? args.units.map((x) => String(x ?? '').trim()).filter((x) => x !== '')
        : []
      const singleRaw = typeof args.unit === 'string' ? args.unit.trim() : ''
      const isBatchMode = batchRaw.length > 0

      if (!isBatchMode && singleRaw === '') {
        const fallback = resolveNodeOrModuleInBoard(board, '', nums)
        return {
          ok: false,
          error: fallback.ok ? '需要提供 unit 或 units 参数' : fallback.error,
          unitCandidates: fallback.ok ? [] : fallback.candidates,
        }
      }

      // 1) 批量读取模式（units 数组，单次最多 12 个节点或章节）
      if (isBatchMode) {
        const queries: string[] = []
        const qSeen = new Set<string>()
        for (const q of (singleRaw !== '' ? [singleRaw, ...batchRaw] : batchRaw)) {
          if (qSeen.has(q)) continue
          qSeen.add(q)
          queries.push(q)
          if (queries.length >= 12) break
        }

        interface RawTaskSlot {
          unit: Unit
          outRel: string
          text: string
          notesCount: number
          materialsCount: number
        }
        type ResolvedBatchEntry =
          | { ok: false; query: string; error: string; unitCandidates: UnitCandidate[] }
          | { ok: true; query: string; node: Unit; tasks: RawTaskSlot[] }

        const resolvedEntries: ResolvedBatchEntry[] = []
        const allTaskSlots: RawTaskSlot[] = []

        for (const q of queries) {
          const hit = resolveNodeOrModuleInBoard(board, q, nums)
          if (!hit.ok) {
            resolvedEntries.push({ ok: false, query: q, error: hit.error, unitCandidates: hit.candidates })
            continue
          }
          const targetUnits = hit.node.type === 'module' ? collectModuleTasks(board, hit.node.id) : [hit.node]
          const slots: RawTaskSlot[] = targetUnits.map((u) => {
            const out = readUnitOutputText(projectDir, u)
            return {
              unit: u,
              outRel: out.rel,
              text: out.text,
              notesCount: countNotes(u),
              materialsCount: resolveMaterials(projectDir, u).length,
            }
          })
          for (const s of slots) allTaskSlots.push(s)
          resolvedEntries.push({ ok: true, query: q, node: hit.node, tasks: slots })
        }

        const budgets = allocateCharBudgets(allTaskSlots.map((s) => s.text.length), maxChars)
        const budgetBySlot = new Map<RawTaskSlot, number>()
        allTaskSlots.forEach((slot, idx) => { budgetBySlot.set(slot, budgets[idx] ?? 0) })

        let grandTotalChars = 0
        let anyTruncated = false
        let okCount = 0

        const items = resolvedEntries.map((entry) => {
          if (!entry.ok) {
            return {
              query: entry.query,
              ok: false,
              error: entry.error,
              unitCandidates: entry.unitCandidates,
            }
          }
          okCount += 1
          const hNum = headingNumOf(nums, entry.node.id)
          if (entry.node.type === 'module') {
            let modTotal = 0
            let modTrunc = false
            const sections = entry.tasks.map((slot) => {
              const lim = budgetBySlot.get(slot) ?? 0
              const len = slot.text.length
              const trunc = len > lim
              const content = trunc ? slot.text.slice(0, lim) : slot.text
              modTotal += len
              grandTotalChars += len
              if (trunc) { modTrunc = true; anyTruncated = true }
              const shNum = headingNumOf(nums, slot.unit.id)
              return {
                unitId: slot.unit.id,
                ...(shNum !== '' ? { headingNum: shNum } : {}),
                title: slot.unit.title,
                status: slot.unit.status,
                confirmed: slot.unit.confirmed === true,
                outputRel: slot.outRel,
                content,
                totalChars: len,
                truncated: trunc,
                notesCount: slot.notesCount,
                materialsCount: slot.materialsCount,
              }
            })
            return {
              query: entry.query,
              ok: true,
              type: 'module',
              unitId: entry.node.id,
              ...(hNum !== '' ? { headingNum: hNum } : {}),
              title: entry.node.title,
              status: entry.node.status,
              totalChars: modTotal,
              truncated: modTrunc,
              sections,
            }
          }
          const slot = entry.tasks[0]
          const lim = budgetBySlot.get(slot) ?? 0
          const len = slot.text.length
          const trunc = len > lim
          const content = trunc ? slot.text.slice(0, lim) : slot.text
          grandTotalChars += len
          if (trunc) anyTruncated = true
          return {
            query: entry.query,
            ok: true,
            type: 'task',
            unitId: entry.node.id,
            ...(hNum !== '' ? { headingNum: hNum } : {}),
            title: entry.node.title,
            status: entry.node.status,
            confirmed: entry.node.confirmed === true,
            outputRel: slot.outRel,
            content,
            totalChars: len,
            truncated: trunc,
            notesCount: slot.notesCount,
            materialsCount: slot.materialsCount,
          }
        })

        if (okCount === 0) {
          return {
            ok: false,
            error: '批量读取的所有目标均未命中，请核对章节编号或 unitId',
            project: projectDir,
            mode: 'batch',
            items,
          }
        }
        return {
          ok: true,
          project: projectDir,
          mode: 'batch',
          totalChars: grandTotalChars,
          truncated: anyTruncated,
          items,
        }
      }

      // 2) 单目标读取（支持 task 节点与 module 章节整读）
      const resolvedNode = resolveNodeOrModuleInBoard(board, singleRaw, nums)
      if (!resolvedNode.ok) {
        return {
          ok: false,
          error: resolvedNode.error,
          unitCandidates: resolvedNode.candidates,
        }
      }
      const target = resolvedNode.node
      const hNum = headingNumOf(nums, target.id)

      if (target.type === 'module') {
        const modTasks = collectModuleTasks(board, target.id)
        const rawSlots = modTasks.map((u) => {
          const out = readUnitOutputText(projectDir, u)
          return {
            unit: u,
            outRel: out.rel,
            text: out.text,
            notesCount: countNotes(u),
            materialsCount: resolveMaterials(projectDir, u).length,
          }
        })
        const budgets = allocateCharBudgets(rawSlots.map((s) => s.text.length), maxChars)
        let totalChars = 0
        let anyTruncated = false
        const sections = rawSlots.map((slot, idx) => {
          const lim = budgets[idx] ?? 0
          const len = slot.text.length
          const trunc = len > lim
          const content = trunc ? slot.text.slice(0, lim) : slot.text
          totalChars += len
          if (trunc) anyTruncated = true
          const shNum = headingNumOf(nums, slot.unit.id)
          return {
            unitId: slot.unit.id,
            ...(shNum !== '' ? { headingNum: shNum } : {}),
            title: slot.unit.title,
            status: slot.unit.status,
            confirmed: slot.unit.confirmed === true,
            outputRel: slot.outRel,
            content,
            totalChars: len,
            truncated: trunc,
            notesCount: slot.notesCount,
            materialsCount: slot.materialsCount,
          }
        })
        return {
          ok: true,
          project: projectDir,
          mode: 'module',
          unitId: target.id,
          ...(hNum !== '' ? { headingNum: hNum } : {}),
          title: target.title,
          status: target.status,
          totalChars,
          truncated: anyTruncated,
          sections,
        }
      }

      const out = readUnitOutputText(projectDir, target)
      let unitImage: NormalizedImageRef | undefined
      let extraImageNotice = ''
      if (out.kind === 'raster-image' && out.exists && out.abs !== '') {
        const mediaType = imageMediaTypeOf(out.abs)
        if (mediaType != null && out.imageInfo != null) {
          const casted = await castImageAttachmentRef(
            deps,
            out.abs,
            basename(out.abs),
            mediaType,
            out.imageInfo.bytes,
            out.imageInfo,
          )
          unitImage = casted.image
          if (casted.warning != null) extraImageNotice = `\n- 图像加载提示：${casted.warning}`
        }
      }
      const fullOutText = extraImageNotice !== '' ? out.text + extraImageNotice : out.text
      const totalChars = fullOutText.length
      const truncated = totalChars > maxChars
      const content = truncated ? fullOutText.slice(0, maxChars) : fullOutText

      const materials = resolveMaterials(projectDir, target).map((m) => ({
        name: m.name,
        rel: m.rel,
        exists: m.exists,
        bytes: m.bytes,
      }))

      const notes = [...(notesByUnit.get(target.id) ?? [])]
      const boardNote = typeof target.note === 'string' ? target.note.trim() : ''
      if (boardNote !== '' && !notes.some((n) => n.text === boardNote)) {
        notes.push({ at: target.updatedAt ?? '', text: boardNote, attachments: [] })
      }

      return {
        ok: true,
        project: projectDir,
        unitId: target.id,
        ...(hNum !== '' ? { headingNum: hNum } : {}),
        title: target.title,
        status: target.status,
        confirmed: target.confirmed === true,
        outputRel: out.rel,
        content,
        totalChars,
        truncated,
        ...(unitImage != null ? { image: unitImage } : {}),
        ...(out.imageInfo != null ? { imageInfo: out.imageInfo } : {}),
        materials,
        notes: notes.slice(-30),
      }
    },
  })
}

function buildAddUnitNoteTool(deps: HostToolsDeps): ToolDefinition {
  return defineTool({
    name: 'solution_add_unit_note',
    description: '仅用于向指定或当前项目节点追加补充说明/备忘（支持同时关联项目素材库中的文件）；若用户要求直接修改、替换或删改章节正文，请改用 solution_edit_unit。project 省略时自动按当前会话所在项目目录匹配。严禁且不会修改节点正文或确认状态，仅追加补充记录并同步工作台与云端。',
    parameters: {
      project: { type: 'string', description: '可选：目标项目路径标识或唯一项目名称；省略时自动按当前会话所在项目目录匹配' },
      unit: { type: 'string', required: true, description: '目标节点 unitId 或节点标题（支持模糊匹配）' },
      note: { type: 'string', required: true, description: '要追加写入该节点的补充说明或讨论结论（1–4000 字）' },
      files: {
        type: 'array',
        items: { type: 'string' },
        description: '可选：同时关联的项目素材库文件名键列表',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean', required: true },
          error: { type: 'string' },
          projectCandidates: { type: 'array', items: projectCandidateSchema },
          unitCandidates: { type: 'array', items: unitCandidateSchema },
          project: { type: 'string' },
          unitId: { type: 'string' },
          title: { type: 'string' },
          confirmed: { type: 'boolean' },
          note: { type: 'string' },
          version: { type: 'integer' },
          attachmentsCount: { type: 'integer' },
        },
      },
      render: (_args, value) => {
        if (!value.ok) {
          const lines = [`写入节点补充失败：${value.error ?? '未知错误'}`]
          if (value.projectCandidates != null && value.projectCandidates.length > 0) {
            lines.push('', '可选项目：')
            for (const c of value.projectCandidates) lines.push(`- ${c.name} | ${c.project}`)
          }
          if (value.unitCandidates != null && value.unitCandidates.length > 0) {
            lines.push('', '可选节点：')
            for (const u of value.unitCandidates) lines.push(`- ${u.unitId}：${u.title}（${u.status}）`)
          }
          return textBlock(lines.join('\n'))
        }
        const attInfo = (value.attachmentsCount ?? 0) > 0 ? `，附带关联素材 ${value.attachmentsCount} 项` : ''
        const confirmHint = value.confirmed === true ? '（该节点已确认，正文与确认状态均保持未改动）' : '（未修改节点正文）'
        return textBlock(
          `已写入节点「${value.title ?? ''}（${value.unitId ?? ''}）」补充记录（板子版本 v${value.version ?? 0}${attInfo}）${confirmHint}。`,
        )
      },
    },
    isConcurrencySafe: () => false,
    execute: async (args, exec) => {
      assertNotScopedSubagent('solution_add_unit_note', exec)
      const noteText = String(args.note ?? '').trim()
      if (noteText === '') {
        return { ok: false, error: 'note 不能为空' }
      }
      const resolvedProj = resolveRegisteredProject(deps, args.project, agentCwdOf(exec))
      if (!resolvedProj.ok) {
        return {
          ok: false,
          error: resolvedProj.error,
          projectCandidates: resolvedProj.candidates,
        }
      }
      const projectDir = resolvedProj.entry.dir
      let loaded
      try {
        loaded = load(projectDir)
      } catch (e) {
        return { ok: false, error: '读取项目板失败：' + (e instanceof Error ? e.message : String(e)) }
      }
      const resolvedUnit = resolveUnitInBoard(loaded.board, args.unit)
      if (!resolvedUnit.ok) {
        return {
          ok: false,
          error: resolvedUnit.error,
          unitCandidates: resolvedUnit.candidates,
        }
      }
      const unit = resolvedUnit.unit
      const files = Array.isArray(args.files) ? args.files : []

      const saved = await saveUnitNoteEntry(
        projectDir,
        unit.id,
        noteText,
        files,
        { resolveScenario: deps.resolveScenario },
        'chat:tool-note',
        { source: 'host-tool' },
      )
      if (!saved.ok) {
        return { ok: false, error: saved.error }
      }

      invalidateStateSnapshot(projectDir)
      emitImEvent(projectDir, {
        type: 'thread_updated',
        threadId: 'unit:' + unit.id,
        unitId: unit.id,
      })
      try {
        deps.cloudDaemon?.notifyLocalProjectWrite(projectDir)
      } catch { /* 云同步通知失败不影响本地写入结果 */ }

      return {
        ok: true,
        project: projectDir,
        unitId: unit.id,
        title: unit.title,
        confirmed: unit.confirmed === true,
        note: saved.note,
        version: saved.version,
        attachmentsCount: saved.attachments.length,
      }
    },
  })
}

function buildCheckTableFormulasTool(deps: HostToolsDeps): ToolDefinition {
  return defineTool({
    name: 'solution_check_table_formulas',
    description: '对传入的 Markdown 带公式表格或指定项目节点正文执行纯 TS 公式重算与验算，检查 #REF! / #DIV/0! / #CYCLE! / #NUM! / #ERROR! 错误并返回精确数值汇总。公式元数据注释须紧贴 Markdown 表格表头上一行，标准 JSON 语法示例：<!-- 表格|公式={"C4":{"f":"=SUM(C2:C3)"}} -->（列号为 A/B/C…，1-based 行号对应表头为第 1 行、数据首行为第 2 行）。只读。',
    parameters: {
      markdown: {
        type: 'string',
        description: '可选：直接传入待验算的 Markdown 文本。公式元数据注释须紧贴 Markdown 表格表头上一行，标准 JSON 语法示例：<!-- 表格|公式={"C4":{"f":"=SUM(C2:C3)"}} -->（列号 A/B/C…，1-based 行号中表头为第 1 行、数据首行为第 2 行，可与其它表格属性用 | 分隔）',
      },
      project: { type: 'string', description: '可选：目标项目路径标识或唯一项目名称（省略时自动按当前会话所在项目目录匹配，与 unit 搭配读取节点正文）' },
      unit: { type: 'string', description: '可选：目标节点 unitId 或节点标题（用于读取指定或当前项目节点正文）' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean', required: true },
          error: { type: 'string' },
          projectCandidates: { type: 'array', items: projectCandidateSchema },
          unitCandidates: { type: 'array', items: unitCandidateSchema },
          source: { type: 'string' },
          tablesChecked: { type: 'integer', required: true },
          tablesUpdated: { type: 'integer', required: true },
          cellsFixed: { type: 'integer', required: true },
          hasErrors: { type: 'boolean', required: true },
          errors: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                tableIndex: { type: 'integer', required: true },
                coord: { type: 'string', required: true },
                code: { type: 'string', required: true },
              },
            },
          },
          formulaCells: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                tableIndex: { type: 'integer', required: true },
                coord: { type: 'string', required: true },
                formula: { type: 'string', required: true },
                before: { type: 'string', required: true },
                after: { type: 'string', required: true },
                changed: { type: 'boolean', required: true },
                error: { type: 'string' },
              },
            },
          },
        },
      },
      render: (_args, value) => {
        if (!value.ok) {
          const lines = [`表格公式验算失败：${value.error ?? '未知错误'}`]
          if (value.projectCandidates != null && value.projectCandidates.length > 0) {
            lines.push('', '可选项目：')
            for (const c of value.projectCandidates) lines.push(`- ${c.name} | ${c.project}`)
          }
          if (value.unitCandidates != null && value.unitCandidates.length > 0) {
            lines.push('', '可选节点：')
            for (const u of value.unitCandidates) lines.push(`- ${u.unitId}：${u.title}（${u.status}）`)
          }
          return textBlock(lines.join('\n'))
        }
        if (value.tablesChecked === 0) {
          return textBlock(
            `验算完成（来源：${value.source ?? 'markdown'}）：未发现带公式元数据的表格。`
            + '请将公式注释紧贴 Markdown 表格表头上一行，标准 JSON 语法示例：<!-- 表格|公式={"C4":{"f":"=SUM(C2:C3)"}} -->'
            + '（列号 A/B/C…，1-based 行号中表头为第 1 行、数据首行为第 2 行）。',
          )
        }
        const statusLine = value.hasErrors
          ? `✗ 验算发现 ${value.errors.length} 处公式错误`
          : (value.cellsFixed > 0
            ? `△ 公式无错误，但有 ${value.cellsFixed} 个单元格实值与公式重算结果不一致`
            : '✓ 全部表格公式验算通过且数值一致')
        const lines = [
          `# 表格公式验算报告（${value.source ?? 'markdown'}）`,
          `- 结论：${statusLine}`,
          `- 统计：校验 ${value.tablesChecked} 张表 ｜ 需更新 ${value.tablesUpdated} 张 ｜ 需修正 ${value.cellsFixed} 格 ｜ 错误 ${value.errors.length} 处`,
        ]
        if (value.errors.length > 0) {
          lines.push('', '## 公式错误明细')
          for (const e of value.errors) {
            lines.push(`- 表 #${e.tableIndex + 1} ${e.coord}：${e.code}`)
          }
        }
        if (value.formulaCells.length > 0) {
          lines.push('', '## 重算数值汇总', '| 表 | 坐标 | 公式 | 原值 | 精确重算值 | 状态 |', '| --- | --- | --- | --- | --- | --- |')
          for (const c of value.formulaCells) {
            const st = c.error != null ? c.error : (c.changed ? '需修正' : '一致')
            lines.push(`| #${c.tableIndex + 1} | ${c.coord} | \`${c.formula}\` | ${c.before || '-'} | ${c.after || '-'} | ${st} |`)
          }
        }
        return textBlock(lines.join('\n'))
      },
    },
    isConcurrencySafe: () => true,
    execute: async (args, exec) => {
      assertNotScopedSubagent('solution_check_table_formulas', exec)
      let markdown = typeof args.markdown === 'string' ? args.markdown : ''
      let source = 'markdown'

      if (markdown.trim() === '') {
        if ((args.unit ?? '').trim() === '') {
          return {
            ok: false,
            error: '请提供 markdown 文本，或提供 unit（可省略 project 自动匹配当前项目）指定要验算的节点',
            tablesChecked: 0,
            tablesUpdated: 0,
            cellsFixed: 0,
            hasErrors: false,
            errors: [],
            formulaCells: [],
          }
        }
        const resolvedProj = resolveRegisteredProject(deps, args.project, agentCwdOf(exec))
        if (!resolvedProj.ok) {
          return {
            ok: false,
            error: resolvedProj.error,
            projectCandidates: resolvedProj.candidates,
            tablesChecked: 0,
            tablesUpdated: 0,
            cellsFixed: 0,
            hasErrors: false,
            errors: [],
            formulaCells: [],
          }
        }
        const projectDir = resolvedProj.entry.dir
        let loaded
        try {
          loaded = load(projectDir)
        } catch (e) {
          return {
            ok: false,
            error: '读取项目板失败：' + (e instanceof Error ? e.message : String(e)),
            tablesChecked: 0,
            tablesUpdated: 0,
            cellsFixed: 0,
            hasErrors: false,
            errors: [],
            formulaCells: [],
          }
        }
        const resolvedUnit = resolveUnitInBoard(loaded.board, args.unit!)
        if (!resolvedUnit.ok) {
          return {
            ok: false,
            error: resolvedUnit.error,
            unitCandidates: resolvedUnit.candidates,
            tablesChecked: 0,
            tablesUpdated: 0,
            cellsFixed: 0,
            hasErrors: false,
            errors: [],
            formulaCells: [],
          }
        }
        const out = readUnitOutputText(projectDir, resolvedUnit.unit)
        markdown = out.text
        source = `${resolvedProj.entry.name} / ${resolvedUnit.unit.id}（${resolvedUnit.unit.title}）`
      }

      const recalc = recalculateMarkdownTables(markdown)
      const detail = inspectMarkdownFormulaDetails(markdown)

      // 合并公式引擎错误与重算后残留错误码（按 tableIndex+coord 去重）
      const errSeen = new Set<string>()
      const errors: Array<{ tableIndex: number; coord: string; code: string }> = []
      for (const e of recalc.errors) {
        const key = `${e.tableIndex}:${e.coord}:${e.error}`
        if (errSeen.has(key)) continue
        errSeen.add(key)
        errors.push({ tableIndex: e.tableIndex, coord: e.coord, code: e.error })
      }
      for (const e of detail.inlineErrors) {
        const key = `${e.tableIndex}:${e.coord}:${e.code}`
        if (errSeen.has(key)) continue
        errSeen.add(key)
        errors.push(e)
      }

      return {
        ok: true,
        source,
        tablesChecked: detail.tablesChecked,
        tablesUpdated: recalc.tablesUpdated,
        cellsFixed: recalc.cellsFixed,
        hasErrors: errors.length > 0,
        errors,
        formulaCells: detail.cells,
      }
    },
  })
}

/** Prompt 197 工具 6：只读统一资产查询（场景库 / 节点库 / 封面库 / 格式库 / 配套材料库，5 合 1） */
function buildLibraryQueryTool(deps: HostToolsDeps): ToolDefinition {
  return defineTool({
    name: 'solution_library_query',
    description: '统一只读查询方案工作台全局资产库（5 合 1）：scenarios（场景库）、nodes（指定场景节点库）、covers（封面模板库）、formats（合稿格式库）、deliverables（配套材料模板库）。支持 keyword 过滤，返回精简摘要。只读。',
    parameters: {
      kind: {
        type: 'string',
        required: true,
        enum: ['scenarios', 'nodes', 'covers', 'formats', 'deliverables'],
        description: '资产类别：scenarios | nodes | covers | formats | deliverables',
      },
      scenario: {
        type: 'string',
        description: '可选：kind="nodes" 时指定场景名称（支持模糊匹配；仅有一个场景时可省略）',
      },
      keyword: {
        type: 'string',
        description: '可选：按名称、标题、简介或标签模糊过滤',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean', required: true },
          kind: { type: 'string', required: true },
          scenario: { type: 'string' },
          error: { type: 'string' },
          scenarioCandidates: { type: 'array', items: scenarioCandidateSchema },
          total: { type: 'integer', required: true },
          shown: { type: 'integer', required: true },
          items: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                id: { type: 'string', required: true },
                name: { type: 'string', required: true },
                type: { type: 'string' },
                summary: { type: 'string' },
                deps: { type: 'array', items: { type: 'string' } },
                count: { type: 'integer' },
                isDefault: { type: 'boolean' },
                updatedAt: { type: 'string' },
              },
            },
          },
        },
      },
      render: (_args, value) => {
        if (!value.ok) {
          const lines = [`查询资产库失败（${value.kind}）：${value.error ?? '未知错误'}`]
          if (value.scenarioCandidates != null && value.scenarioCandidates.length > 0) {
            lines.push('', '可选场景清单：')
            for (const s of value.scenarioCandidates) {
              lines.push(`- ${s.name}${s.defaultNodes > 0 ? `（默认 ${s.defaultNodes} 节）` : ''}${s.description ? `：${s.description}` : ''}`)
            }
          }
          return textBlock(lines.join('\n'))
        }
        const kindLabel: Record<string, string> = {
          scenarios: '场景库',
          nodes: value.scenario ? `节点库（${value.scenario}）` : '节点库',
          covers: '封面模板库',
          formats: '合稿格式库',
          deliverables: '配套材料模板库',
        }
        if (value.items.length === 0) {
          return textBlock(`${kindLabel[value.kind] ?? value.kind}：未找到匹配条目。`)
        }
        const lines = [`# ${kindLabel[value.kind] ?? value.kind}（共 ${value.total} 项，展示前 ${value.shown} 项）`, '']
        for (const it of value.items) {
          const extra: string[] = []
          if (it.type) extra.push(it.type)
          if (it.count != null && it.count > 0) extra.push(`默认 ${it.count} 节`)
          if (it.isDefault === true) extra.push('默认')
          if (it.deps != null && it.deps.length > 0) extra.push(`依赖：${it.deps.join('、')}`)
          const tail = extra.length > 0 ? `（${extra.join('｜')}）` : ''
          const desc = it.summary ? ` — ${it.summary}` : ''
          lines.push(`- [${it.id}] ${it.name}${tail}${desc}`)
        }
        return textBlock(lines.join('\n'))
      },
    },
    isConcurrencySafe: () => true,
    execute: async (args, exec) => {
      assertNotScopedSubagent('solution_library_query', exec)
      const kind = args.kind
      const kw = String(args.keyword ?? '').trim().toLowerCase()
      const assetRoot = hostAssetRootOf(deps)

      if (kind === 'scenarios') {
        let list = listScenarioCandidates(deps)
        if (kw !== '') {
          list = list.filter((s) => s.name.toLowerCase().includes(kw) || s.description.toLowerCase().includes(kw))
        }
        const sliced = list.slice(0, 30)
        return {
          ok: true,
          kind,
          total: list.length,
          shown: sliced.length,
          items: sliced.map((s) => ({
            id: s.name,
            name: s.name,
            ...(s.description !== '' ? { summary: s.description.slice(0, 140) } : {}),
            count: s.defaultNodes,
          })),
        }
      }

      if (kind === 'nodes') {
        const scRes = resolveScenarioByQuery(deps, args.scenario, true)
        if (!scRes.ok) {
          return {
            ok: false,
            kind,
            error: scRes.error,
            scenarioCandidates: scRes.candidates,
            total: 0,
            shown: 0,
            items: [],
          }
        }
        const sc = scRes.scenario
        const { nodesDir } = scenarioLibraryPaths(sc)
        if (!existsSync(nodesDir)) {
          return {
            ok: true,
            kind,
            scenario: sc.name,
            total: 0,
            shown: 0,
            items: [],
          }
        }
        const { depsByKey } = scenarioDefaultInfo(sc)
        const lib = await loadNodeLibrary(nodesDir)
        let defs = [...lib.defs]
        if (kw !== '') {
          defs = defs.filter((d) =>
            d.id.toLowerCase().includes(kw)
            || d.title.toLowerCase().includes(kw)
            || d.key.toLowerCase().includes(kw)
            || (Array.isArray(d.tags) && d.tags.some((t) => t.toLowerCase().includes(kw))),
          )
        }
        const sliced = defs.slice(0, 60)
        return {
          ok: true,
          kind,
          scenario: sc.name,
          total: defs.length,
          shown: sliced.length,
          items: sliced.map((d) => {
            const typeLabel = d.form != null ? 'form' : (d.figure === true ? 'figure' : (d.mode ?? d.kind ?? 'generated'))
            const depsList = depsByKey.get(d.key) ?? []
            const tagsSummary = Array.isArray(d.tags) && d.tags.length > 0 ? `标签：${d.tags.join('、')}` : ''
            return {
              id: d.id,
              name: d.title,
              type: typeLabel,
              ...(tagsSummary !== '' ? { summary: tagsSummary } : {}),
              ...(depsList.length > 0 ? { deps: depsList.slice(0, 12) } : {}),
            }
          }),
        }
      }

      if (kind === 'covers') {
        ensureCoverLibrary(assetRoot)
        let covers = listCovers(assetRoot)
        if (kw !== '') {
          covers = covers.filter((c) => c.name.toLowerCase().includes(kw) || c.id.toLowerCase().includes(kw))
        }
        const sliced = covers.slice(0, 40)
        return {
          ok: true,
          kind,
          total: covers.length,
          shown: sliced.length,
          items: sliced.map((c) => ({
            id: c.id,
            name: c.name,
            summary: `${c.lineCount} 行封面块`,
            updatedAt: c.updatedAt,
          })),
        }
      }

      if (kind === 'formats') {
        ensureFormatLibrary(assetRoot)
        let formats = listFormats(assetRoot)
        if (kw !== '') {
          formats = formats.filter((f) =>
            f.name.toLowerCase().includes(kw)
            || f.id.toLowerCase().includes(kw)
            || String(f.description ?? '').toLowerCase().includes(kw),
          )
        }
        const sliced = formats.slice(0, 40)
        return {
          ok: true,
          kind,
          total: formats.length,
          shown: sliced.length,
          items: sliced.map((f) => ({
            id: f.id,
            name: f.name,
            ...(f.description ? { summary: String(f.description).slice(0, 120) } : {}),
            isDefault: f.isDefault === true,
            updatedAt: f.updatedAt,
          })),
        }
      }

      // kind === 'deliverables'
      let templates = listDeliverableTemplates(assetRoot)
      if (kw !== '') {
        templates = templates.filter((t) =>
          t.name.toLowerCase().includes(kw)
          || t.id.toLowerCase().includes(kw)
          || String(t.description ?? '').toLowerCase().includes(kw),
        )
      }
      const sliced = templates.slice(0, 40)
      return {
        ok: true,
        kind,
        total: templates.length,
        shown: sliced.length,
        items: sliced.map((t) => ({
          id: t.id,
          name: t.name,
          ...(t.description ? { summary: String(t.description).slice(0, 120) } : {}),
          updatedAt: t.updatedAt,
        })),
      }
    },
  })
}

/** Prompt 197 工具 7：受控新建方案项目（强制 confirmed===true 才落盘） */
function buildCreateProjectTool(deps: HostToolsDeps): ToolDefinition {
  return defineTool({
    name: 'solution_create_project',
    description: '按指定场景新建方案项目、自动登记工作区并通知云同步。强制二次确认：首次调用省略 confirmed（或传 false）仅校验参数并返回「待确认预览摘要」，绝不落盘；须先向用户确认项目名称与所选场景，获得明确同意后再带 confirmed=true 调用执行创建。',
    parameters: {
      name: { type: 'string', required: true, description: '新方案项目名称（1–80 字，不可与已有项目重名）' },
      scenario: { type: 'string', required: true, description: '目标场景名称（支持精确或唯一模糊匹配）' },
      confirmed: { type: 'boolean', description: '确认标志：仅当用户明确同意创建后传 true；未传或 false 时只返回待确认预览' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean', required: true },
          needsConfirmation: { type: 'boolean' },
          error: { type: 'string' },
          preview: { type: 'string' },
          scenarioCandidates: { type: 'array', items: scenarioCandidateSchema },
          project: { type: 'string' },
          name: { type: 'string' },
          scenario: { type: 'string' },
          nodesCount: { type: 'integer' },
          formUnitId: { type: 'string' },
          formFields: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                key: { type: 'string', required: true },
                label: { type: 'string', required: true },
                required: { type: 'boolean', required: true },
                type: { type: 'string', required: true },
              },
            },
          },
          uiAction: uiActionSchema,
        },
      },
      presentationMeta: (_args, value) => (value.uiAction != null ? { uiAction: value.uiAction } : null),
      render: (_args, value) => {
        if (!value.ok) {
          const lines = [`无法创建方案项目：${value.error ?? '未知错误'}`]
          if (value.scenarioCandidates != null && value.scenarioCandidates.length > 0) {
            lines.push('', '可选场景：')
            for (const s of value.scenarioCandidates) {
              lines.push(`- ${s.name}${s.defaultNodes > 0 ? `（默认 ${s.defaultNodes} 节）` : ''}`)
            }
          }
          return textBlock(lines.join('\n'))
        }
        if (value.needsConfirmation === true) {
          return textBlock(
            `【待用户确认】${value.preview ?? ''}\n- 项目名称：${value.name ?? ''}\n- 所选场景：${value.scenario ?? ''}\n\n请先向用户确认上述项目名称与场景，获明确同意后再传 confirmed=true 执行创建。`,
          )
        }
        const lines = [
          `✓ 已创建方案项目《${value.name ?? ''}》`,
          `- 所选场景：${value.scenario ?? ''}`,
          `- 路径标识：${value.project ?? ''}`,
          `- 初始节点数：${value.nodesCount ?? 0}`,
        ]
        if (value.formFields != null && value.formFields.length > 0) {
          lines.push('', `## 初始项目信息表单（${value.formUnitId ?? ''}，共 ${value.formFields.length} 项）`)
          for (const f of value.formFields.slice(0, 20)) {
            lines.push(`- ${f.label}（\`${f.key}\`）${f.required ? ' [必填]' : ''}`)
          }
        }
        return textBlock(lines.join('\n'))
      },
    },
    isConcurrencySafe: () => false,
    execute: async (args, exec) => {
      assertNotScopedSubagent('solution_create_project', exec)
      const name = safeDialogName(String(args.name ?? '')).slice(0, 80)
      if (name === '') return { ok: false, error: '项目名称不能为空或仅含非法字符' }
      const slug = scenarioSlug(name)
      if (slug === '') return { ok: false, error: '项目名称无法生成合法目录名，请改用中文或字母数字' }

      const scRes = resolveScenarioByQuery(deps, args.scenario, false)
      if (!scRes.ok) {
        return {
          ok: false,
          error: scRes.error,
          scenarioCandidates: scRes.candidates,
        }
      }
      const sc = scRes.scenario
      const baseDir = hostProjectBaseOf(deps)
      const dir = join(baseDir, slug)

      const existingProjects = listRegisteredProjects(deps)
      const nameDup = existingProjects.find((e) => e.name.trim().toLowerCase() === name.toLowerCase())
      if (nameDup != null || existsSync(boardFile(dir))) {
        return {
          ok: false,
          error: `已存在同名方案项目或目标目录已有方案：${name}（请更换项目名称或直接打开已有项目）`,
        }
      }

      const defaultInfo = scenarioDefaultInfo(sc)
      if (args.confirmed !== true) {
        return {
          ok: true,
          needsConfirmation: true,
          name,
          scenario: sc.name,
          project: dir,
          nodesCount: defaultInfo.defaultNodes,
          preview: `将按《${sc.name}》创建方案项目《${name}》${defaultInfo.defaultNodes > 0 ? `（预计初始化 ${defaultInfo.defaultNodes} 个默认节点）` : ''}`,
        }
      }

      mkdirSync(dir, { recursive: true })
      const created = await withLock(dir, () => {
        if (existsSync(boardFile(dir))) {
          return { ok: false as const, error: `目标目录已存在方案项目：${name}` }
        }
        const built = buildBoard({ dir, name, goal: '', scenario: sc })
        mkdirSync(join(dir, '.plan-board'), { recursive: true })
        save(dir, built.board, { backupFrom: 2, actor: 'chat:tool-create-project' })
        rememberProject(deps.stateDir, dir, name)
        return { ok: true as const, built }
      })
      if (!created.ok) return { ok: false, error: created.error }

      if (deps.workspaces != null) {
        try {
          await ensureUnifiedWorkspace(deps.workspaces, baseDir, UNIFIED_WORKSPACE_TITLE)
        } catch { /* 工作区注册失败不阻断建项目 */ }
      }
      try {
        deps.cloudDaemon?.notifyLocalProjectWrite(dir)
      } catch { /* 云同步通知失败不影响本地创建 */ }

      const formNode = created.built.board.nodes
        .filter((n) => n.type === 'task' && n.form != null && Array.isArray(n.form.fields) && n.form.fields.length > 0)
        .sort((a, b) => Number(isProjectInfoForm(b.id, b.form)) - Number(isProjectInfoForm(a.id, a.form)))[0]

      const formFields = formNode?.form?.fields.slice(0, 40).map((f) => ({
        key: f.key,
        label: f.label,
        required: f.required === true,
        type: f.type,
      })) ?? []

      const uiAction: ChatUiAction = {
        kind: 'open_project',
        label: `打开项目「${name}」`,
        project: dir,
        name,
      }

      return {
        ok: true,
        needsConfirmation: false,
        project: dir,
        name,
        scenario: sc.name,
        nodesCount: created.built.nodes,
        ...(formNode != null ? { formUnitId: formNode.id } : {}),
        formFields,
        uiAction,
      }
    },
  })
}

/** Prompt 197 工具 8：受控项目内统一动作（填表草稿 / 开工 / 单节 / 重生成 / 新建配套材料 / 打开视图） */
function buildProjectActionTool(deps: HostToolsDeps): ToolDefinition {
  return defineTool({
    name: 'solution_project_action',
    description: '对指定或当前方案项目执行受控操作：fill_form（写入项目信息表单草稿，合并已有字段不锁定确认）、start_run（启动全量自动派工）、run_unit（派工单节）、regen_unit（重生成单节）、create_deliverable（新建 Word 或 PPT 配套材料）、match_library（按章节同名补匹配节点库写作指令、技能与验收标准，绝不改动已有正文与确认状态）、open_view（返回页面跳转动作）。project 省略时自动按当前会话目录匹配。除只读 open_view 外，所有写操作与调度操作均须先向用户确认再传 confirmed=true，未确认时只返回预览摘要。',
    parameters: {
      action: {
        type: 'string',
        required: true,
        enum: ['fill_form', 'start_run', 'run_unit', 'regen_unit', 'create_deliverable', 'open_view', 'match_library'],
        description: '项目内动作类型',
      },
      project: { type: 'string', description: '可选：目标项目路径标识或唯一项目名称；省略时自动按当前会话所在项目目录匹配' },
      unit: { type: 'string', description: '可选：目标节点 unitId 或节点标题（fill_form / run_unit / regen_unit 使用）' },
      fields: {
        type: 'object',
        additionalProperties: true,
        description: '可选：fill_form 时要预填的字段键值映射（支持字段 key 或中文 label，值为字符串）',
      },
      deliverableKind: { type: 'string', enum: ['doc', 'ppt'], description: '可选：create_deliverable 时的材料类型（默认 doc）' },
      deliverableTitle: { type: 'string', description: '可选：create_deliverable 时的配套材料标题' },
      themeId: { type: 'string', description: '可选：PPT 汇报材料的主题 ID（默认 gov-blue）' },
      view: { type: 'string', enum: ['project', 'deliverables', 'versions', 'assemble'], description: '可选：open_view 时的目标视图' },
      overwriteCustom: { type: 'boolean', description: '可选：match_library 时是否覆盖已有用户手工定制指令（默认 false，跳过已有自定义指令的节点）' },
      addPrereqs: { type: 'boolean', description: '可选：match_library 时若项目缺失前置环节，是否同步无损补齐前置环节（默认 false，不改动已有正文与确认状态）' },
      confirmed: { type: 'boolean', description: '确认标志：写操作与调度操作须获用户明确同意后传 true；未传或 false 仅返回待确认预览' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean', required: true },
          action: { type: 'string', required: true },
          needsConfirmation: { type: 'boolean' },
          error: { type: 'string' },
          preview: { type: 'string' },
          projectCandidates: { type: 'array', items: projectCandidateSchema },
          unitCandidates: { type: 'array', items: unitCandidateSchema },
          project: { type: 'string' },
          name: { type: 'string' },
          unitId: { type: 'string' },
          started: { type: 'boolean' },
          affectedCount: { type: 'integer' },
          affectedUnits: { type: 'array', items: unitCandidateSchema },
          matchedCount: { type: 'integer' },
          appliedCount: { type: 'integer' },
          skippedCustomCount: { type: 'integer' },
          missingPrereqs: { type: 'boolean' },
          prereqsAdded: { type: 'integer' },
          filledFields: { type: 'array', items: { type: 'string' } },
          missingRequiredFields: { type: 'array', items: { type: 'string' } },
          deliverableId: { type: 'string' },
          uiAction: uiActionSchema,
        },
      },
      presentationMeta: (_args, value) => (value.uiAction != null ? { uiAction: value.uiAction } : null),
      render: (_args, value) => {
        if (!value.ok) {
          const lines = [`执行项目操作失败（${value.action}）：${value.error ?? '未知错误'}`]
          if (value.projectCandidates != null && value.projectCandidates.length > 0) {
            lines.push('', '可选项目：')
            for (const c of value.projectCandidates) lines.push(`- ${c.name} | ${c.project}`)
          }
          if (value.unitCandidates != null && value.unitCandidates.length > 0) {
            lines.push('', '可选节点：')
            for (const u of value.unitCandidates) lines.push(`- ${u.unitId}：${u.title}（${u.status}）`)
          }
          return textBlock(lines.join('\n'))
        }
        if (value.needsConfirmation === true) {
          const lines = [`【待用户确认】${value.preview ?? ''}`]
          if (value.affectedUnits != null && value.affectedUnits.length > 0) {
            lines.push('', `涉及节点（共 ${value.affectedCount ?? value.affectedUnits.length} 项）：`)
            for (const u of value.affectedUnits.slice(0, 15)) {
              lines.push(`- [${u.unitId}] ${u.title}（${u.status}）`)
            }
          }
          lines.push('', '请先征求用户确认，同意后再传 confirmed=true 执行。')
          return textBlock(lines.join('\n'))
        }
        const lines = [`✓ 已完成操作（${value.action}）— 项目《${value.name ?? ''}》`]
        if (value.preview) lines.push(`- ${value.preview}`)
        if (value.filledFields != null && value.filledFields.length > 0) {
          lines.push(`- 本次已写入草稿字段：${value.filledFields.join('、')}`)
        }
        if (value.missingRequiredFields != null && value.missingRequiredFields.length > 0) {
          lines.push(`- 剩余未填必填项：${value.missingRequiredFields.join('、')}`)
        }
        if (value.deliverableId) lines.push(`- 配套材料 ID：${value.deliverableId}`)
        if (value.affectedUnits != null && value.affectedUnits.length > 0) {
          const listLabel = value.action === 'match_library' ? '已补匹配节点' : '已派工节点'
          lines.push(`- ${listLabel}（${value.affectedCount ?? value.affectedUnits.length} 项）：${value.affectedUnits.slice(0, 10).map((u) => `${u.unitId}(${u.title})`).join('、')}`)
        }
        return textBlock(lines.join('\n'))
      },
    },
    isConcurrencySafe: (args) => (args as { action?: string })?.action === 'open_view',
    execute: async (args, exec) => {
      assertNotScopedSubagent('solution_project_action', exec)
      const action = args.action
      const resolvedProj = resolveRegisteredProject(deps, args.project, agentCwdOf(exec))
      if (!resolvedProj.ok) {
        return {
          ok: false,
          action,
          error: resolvedProj.error,
          projectCandidates: resolvedProj.candidates,
        }
      }
      const projectDir = resolvedProj.entry.dir
      const projectName = resolvedProj.entry.name

      // 1) open_view（只读，免确认）
      if (action === 'open_view') {
        const view = args.view ?? 'project'
        const viewLabel: Record<string, string> = {
          project: `打开项目「${projectName}」`,
          deliverables: `打开「${projectName}」配套材料`,
          versions: `打开「${projectName}」版本管理`,
          assemble: `打开「${projectName}」合稿预览`,
        }
        const uiAction: ChatUiAction = view === 'project'
          ? { kind: 'open_project', label: viewLabel.project, project: projectDir, name: projectName }
          : { kind: 'open_view', label: viewLabel[view] ?? `打开视图`, project: projectDir, name: projectName, view }
        return {
          ok: true,
          action,
          needsConfirmation: false,
          project: projectDir,
          name: projectName,
          preview: viewLabel[view] ?? '打开项目视图',
          uiAction,
        }
      }

      let loaded
      try {
        loaded = load(projectDir)
      } catch (e) {
        return { ok: false, action, error: '读取项目板失败：' + (e instanceof Error ? e.message : String(e)) }
      }
      const board = loaded.board

      // 2) fill_form（写入表单草稿，不覆盖未提及字段、不锁定确认）
      if (action === 'fill_form') {
        const rawFields = args.fields
        if (rawFields == null || typeof rawFields !== 'object' || Object.keys(rawFields).length === 0) {
          return { ok: false, action, error: 'fill_form 需要提供非空的 fields 字段键值对' }
        }
        let formNode: Unit | undefined
        if ((args.unit ?? '').trim() !== '') {
          const ru = resolveUnitInBoard(board, args.unit!)
          if (!ru.ok) return { ok: false, action, error: ru.error, unitCandidates: ru.candidates }
          formNode = ru.unit
        } else {
          formNode = board.nodes
            .filter((n) => n.type === 'task' && n.form != null && Array.isArray(n.form.fields) && n.form.fields.length > 0)
            .sort((a, b) => Number(isProjectInfoForm(b.id, b.form)) - Number(isProjectInfoForm(a.id, a.form)))[0]
        }
        if (formNode == null || formNode.form == null) {
          return { ok: false, action, error: '当前项目未找到可填写的表单节点' }
        }
        const form = formNode.form
        const full = readFormFullValues(projectDir, form, formNode.id, formOutputRel(formNode))
        const draft = readFormDraft(projectDir, formNode.id)
        const mergedValues: Record<string, string> = { ...full.values, ...(draft?.values ?? {}) }
        const mergedTables = { ...full.tables, ...(draft?.tables ?? {}) }

        const filledLabels: string[] = []
        for (const [rawKey, rawVal] of Object.entries(rawFields)) {
          const val = String(rawVal ?? '').trim().slice(0, 20_000)
          const kClean = rawKey.trim()
          const matchedField = form.fields.find((f) => f.key === kClean || f.label === kClean)
          const targetKey = matchedField?.key ?? kClean
          mergedValues[targetKey] = val
          filledLabels.push(matchedField?.label ?? targetKey)
        }

        const missingRequiredFields = form.fields
          .filter((f) => f.required === true && f.type !== 'table' && String(mergedValues[f.key] ?? '').trim() === '')
          .map((f) => f.label)

        if (args.confirmed !== true) {
          return {
            ok: true,
            action,
            needsConfirmation: true,
            project: projectDir,
            name: projectName,
            unitId: formNode.id,
            filledFields: filledLabels,
            missingRequiredFields,
            preview: `将把 ${filledLabels.length} 个字段（${filledLabels.join('、')}）写入项目《${projectName}》表单「${formNode.title}」草稿（不清空其他字段、不自动锁定确认）`,
          }
        }

        await withLock(projectDir, () => {
          const dFile = formDraftFile(projectDir, formNode!.id)
          mkdirSync(dirname(dFile), { recursive: true })
          writeFileAtomic(dFile, JSON.stringify({
            at: new Date().toISOString(),
            values: mergedValues,
            ...(Object.keys(mergedTables).length > 0 ? { tables: mergedTables } : {}),
          }, null, 2), 'utf8')
        })
        invalidateStateSnapshot(projectDir)
        emitImEvent(projectDir, { type: 'thread_updated', threadId: 'unit:' + formNode.id, unitId: formNode.id })
        try { deps.cloudDaemon?.notifyLocalProjectWrite(projectDir) } catch { /* ignore */ }

        return {
          ok: true,
          action,
          needsConfirmation: false,
          project: projectDir,
          name: projectName,
          unitId: formNode.id,
          filledFields: filledLabels,
          missingRequiredFields,
          preview: `已将 ${filledLabels.length} 个字段写入表单「${formNode.title}」草稿（尚未锁定确认，可继续核对修改）`,
          uiAction: {
            kind: 'open_project',
            label: `查看项目「${projectName}」表单`,
            project: projectDir,
            name: projectName,
          },
        }
      }

      // 3) create_deliverable（新建 Word 或 PPT 配套材料）
      if (action === 'create_deliverable') {
        const title = String(args.deliverableTitle ?? '').trim()
        if (title === '') return { ok: false, action, error: 'create_deliverable 需要提供非空的 deliverableTitle（配套材料名称）' }
        const kind = args.deliverableKind === 'ppt' ? 'ppt' : 'doc'
        const themeId: PptThemeId = isPptThemeId(args.themeId) ? args.themeId : 'gov-blue'
        if (args.confirmed !== true) {
          return {
            ok: true,
            action,
            needsConfirmation: true,
            project: projectDir,
            name: projectName,
            preview: `将在项目《${projectName}》中新建 ${kind === 'ppt' ? 'PPT 汇报' : 'Word 文档'}配套材料《${title}》`,
          }
        }
        const created = await withLock(projectDir, () => {
          const fresh = load(projectDir)
          if (fresh.errors.length > 0) return { ok: false as const, error: '节点表校验未通过，无法新建配套材料' }
          const b = fresh.board
          const parentId = ensureHostDeliverableModule(b)
          const id = allocDeliverableId(b)
          if (kind === 'ppt') {
            const output = DELIVERABLE_SRC_REL + '/' + safeDeliverableFilePart(id) + '/deck.json'
            const r = addUnit(b, { id, type: 'task', parent: parentId, title, deps: [], output, mode: 'generated' })
            if (r.changed.length === 0) return { ok: false as const, error: r.skipped[0]?.reason ?? '新建 PPT 配套材料失败' }
            const unit = b.nodes.find((n) => n.id === id)!
            unit.doc = false
            unit.deliverable = true
            unit.deliverableKind = 'ppt'
            unit.deliverableMode = 'template'
            writeDeliverableState(projectDir, id, { kind: 'ppt', mode: 'template' })
            writePptDeck(projectDir, id, createDefaultPptDeck(title, { themeId, defaultSourceUnitIds: [] }))
            const saved = save(projectDir, b, { actor: 'chat:tool-deliverable-ppt' })
            appendEvent(projectDir, { kind: 'board_edit', id, mode: 'deliverable_create_ppt', version: saved.version })
          } else {
            const tpl = buildStarterTemplate(title, 'blank', { prompt: '', deps: [] })
            const output = DELIVERABLE_SRC_REL + '/' + safeDeliverableFilePart(title) + '_' + id + '.md'
            const r = addUnit(b, { id, type: 'task', parent: parentId, title, deps: [], output, mode: 'generated' })
            if (r.changed.length === 0) return { ok: false as const, error: r.skipped[0]?.reason ?? '新建 Word 配套材料失败' }
            const unit = b.nodes.find((n) => n.id === id)!
            unit.doc = false
            unit.deliverable = true
            unit.deliverableMode = 'template'
            unit.deliverableTemplate = tpl
            writeDeliverableState(projectDir, id, { mode: 'template', template: tpl })
            const saved = save(projectDir, b, { actor: 'chat:tool-deliverable-doc' })
            appendEvent(projectDir, { kind: 'board_edit', id, mode: 'deliverable_create', version: saved.version })
          }
          invalidateStateSnapshot(projectDir)
          return { ok: true as const, id }
        })
        if (!created.ok) return { ok: false, action, error: created.error }
        try { deps.cloudDaemon?.notifyLocalProjectWrite(projectDir) } catch { /* ignore */ }
        return {
          ok: true,
          action,
          needsConfirmation: false,
          project: projectDir,
          name: projectName,
          deliverableId: created.id,
          preview: `已新建${kind === 'ppt' ? ' PPT ' : ' Word '}配套材料《${title}》`,
          uiAction: {
            kind: 'open_deliverable',
            label: `打开配套材料「${title}」`,
            project: projectDir,
            name: projectName,
            deliverableId: created.id,
          },
        }
      }

      // 3.5) match_library（存量项目一键按同名补匹配节点库，受 confirmed 二次确认门控；可选同步补齐缺失前置环节）
      if (action === 'match_library') {
        const sc = resolveBoardScenario(board, deps.scenarioRoots)
        const nodesDir = resolveNodesDir({
          scenario: sc,
          scenarioRoots: deps.scenarioRoots,
          dataRoot: deps.dataRoot,
          pluginNodesDir: join(resolvePluginRootFrom(import.meta.url), 'library', 'nodes'),
        })
        const overwriteCustom = args.overwriteCustom === true
        const addPrereqs = args.addPrereqs === true
        const resolvePrereqSc = (targetBoard: Board): Scenario | null => (
          sc
          ?? resolveDefaultPrereqScenario({
            scenarioRoots: deps.scenarioRoots,
            sectionTitles: targetBoard.nodes.filter((n) => n.type === 'task').map((n) => n.title),
            dirForBuild: projectDir,
            name: targetBoard.plan?.name,
            nodesDir,
          }).best?.scenario
          ?? null
        )

        if (args.confirmed !== true) {
          const pre = matchBoardUnitsToLibrary({
            dir: projectDir,
            board,
            nodesDir,
            dryRun: true,
            overwriteCustom,
          })
          const missingPrereqs = !hasBoardPrereqNodes(board)
          const prereqPre = missingPrereqs
            ? ensureBoardPrereqNodes({
              dir: projectDir,
              board,
              nodesDir,
              prereqScenario: resolvePrereqSc(board),
              dryRun: true,
            })
            : null
          const willAddPrereqs = addPrereqs && missingPrereqs ? (prereqPre?.added ?? 0) : 0
          const prereqNote = willAddPrereqs > 0
            ? `，并将同步补齐前置环节 ${willAddPrereqs} 项（${(prereqPre?.titles ?? []).join('、')}，不进正文合稿）`
            : (missingPrereqs ? '（当前项目缺少前置环节，传 addPrereqs=true 可一并无损补齐）' : '')
          const unitById = new Map(board.nodes.map((n) => [n.id, n]))
          const affectedUnits = pre.items
            .filter((it) => it.willApply)
            .map((it) => unitById.get(it.unitId))
            .filter((u): u is Unit => u != null)
            .map((u) => toUnitCandidate(u))
          const preview = pre.willApply > 0 || willAddPrereqs > 0
            ? `将为项目《${projectName}》中 ${pre.willApply} 个节点补齐同名节点库写作指令、技能与验收标准（共命中 ${pre.matched} 节${pre.skippedCustom > 0 ? `，保护并跳过 ${pre.skippedCustom} 个已有自定义指令的节点` : ''}）${prereqNote}；绝不改动已有正文与确认状态`
            : `项目《${projectName}》当前没有需要补齐节点库指令的节点（扫描 ${pre.scanned} 节，命中 ${pre.matched} 节${pre.skippedCustom > 0 ? `，其中 ${pre.skippedCustom} 节已有自定义指令已跳过` : ''}）${prereqNote}`
          return {
            ok: true,
            action,
            needsConfirmation: true,
            project: projectDir,
            name: projectName,
            affectedCount: pre.willApply + willAddPrereqs,
            affectedUnits: affectedUnits.slice(0, 30),
            matchedCount: pre.matched,
            appliedCount: 0,
            skippedCustomCount: pre.skippedCustom,
            missingPrereqs,
            prereqsAdded: 0,
            preview,
          }
        }

        const matchedOut = await withLock(projectDir, () => {
          const fresh = load(projectDir)
          if (fresh.errors.length > 0) {
            return { ok: false as const, error: '节点表校验未通过：' + fresh.errors.slice(0, 3).join('；') }
          }
          const res = matchBoardUnitsToLibrary({
            dir: projectDir,
            board: fresh.board,
            nodesDir,
            dryRun: false,
            overwriteCustom,
          })
          const missingPrereqs = !hasBoardPrereqNodes(fresh.board)
          let prereqsAdded = 0
          let prereqTitles: string[] = []
          if (addPrereqs && missingPrereqs) {
            const pRes = ensureBoardPrereqNodes({
              dir: projectDir,
              board: fresh.board,
              nodesDir,
              prereqScenario: resolvePrereqSc(fresh.board),
              dryRun: false,
            })
            prereqsAdded = pRes.added
            prereqTitles = pRes.titles
          }
          const unitById = new Map(fresh.board.nodes.map((n) => [n.id, n]))
          const affectedUnits = res.items
            .filter((it) => it.willApply)
            .map((it) => unitById.get(it.unitId))
            .filter((u): u is Unit => u != null)
            .map((u) => toUnitCandidate(u))
          if (res.applied > 0 || prereqsAdded > 0) {
            const saved = save(projectDir, fresh.board, { actor: 'chat:tool-match-library' })
            appendEvent(projectDir, {
              kind: 'board_edit',
              mode: 'match_library',
              applied: res.applied,
              skippedCustom: res.skippedCustom,
              ...(prereqsAdded > 0 ? { prereqsAdded } : {}),
              version: saved.version,
            })
            invalidateStateSnapshot(projectDir)
          }
          return { ok: true as const, res, affectedUnits, missingPrereqs: !hasBoardPrereqNodes(fresh.board), prereqsAdded, prereqTitles }
        })
        if (!matchedOut.ok) return { ok: false, action, error: matchedOut.error }
        if (matchedOut.res.applied > 0 || matchedOut.prereqsAdded > 0) {
          try { deps.cloudDaemon?.notifyLocalProjectWrite(projectDir) } catch { /* ignore */ }
        }
        const prereqDoneMsg = matchedOut.prereqsAdded > 0
          ? `，并已补齐前置环节 ${matchedOut.prereqsAdded} 项（${matchedOut.prereqTitles.join('、')}，不进正文合稿）`
          : ''
        return {
          ok: true,
          action,
          needsConfirmation: false,
          project: projectDir,
          name: projectName,
          affectedCount: matchedOut.res.applied + matchedOut.prereqsAdded,
          affectedUnits: matchedOut.affectedUnits.slice(0, 30),
          matchedCount: matchedOut.res.matched,
          appliedCount: matchedOut.res.applied,
          skippedCustomCount: matchedOut.res.skippedCustom,
          missingPrereqs: matchedOut.missingPrereqs,
          prereqsAdded: matchedOut.prereqsAdded,
          preview: matchedOut.res.applied > 0 || matchedOut.prereqsAdded > 0
            ? `已为项目《${projectName}》的 ${matchedOut.res.applied} 个节点补齐同名节点库写作指令、技能与验收标准${matchedOut.res.skippedCustom > 0 ? `（跳过 ${matchedOut.res.skippedCustom} 个已有自定义指令节点）` : ''}${prereqDoneMsg}，未改动任何正文与确认状态`
            : `项目《${projectName}》没有需要补齐的节点（命中 ${matchedOut.res.matched} 节，跳过自定义指令 ${matchedOut.res.skippedCustom} 节）`,
          uiAction: {
            kind: 'open_project',
            label: `查看项目「${projectName}」`,
            project: projectDir,
            name: projectName,
          },
        }
      }

      // 4) start_run / run_unit / regen_unit（调度类操作）
      const drv = deps.driver != null ? driverWithRunOptions(projectDir, deps.driver) : null
      const nowIso = new Date().toISOString()

      if (action === 'start_run') {
        const readyIds = drv != null
          ? (() => {
            const pools = allDispatchIds(board, drv, nowIso)
            return [...new Set([...pools.generate, ...pools.script])]
          })()
          : board.nodes
            .filter((n) => n.type === 'task' && !isDeliverableNode(board.nodes, n) && !isFormUnit(n) && (n.status === 'planned' || n.status === 'ready'))
            .map((n) => n.id)
        const affectedUnits = readyIds
          .map((id) => board.nodes.find((n) => n.id === id))
          .filter((n): n is Unit => n != null)
          .map((u) => toUnitCandidate(u))

        if (args.confirmed !== true) {
          return {
            ok: true,
            action,
            needsConfirmation: true,
            project: projectDir,
            name: projectName,
            affectedCount: affectedUnits.length,
            affectedUnits: affectedUnits.slice(0, 30),
            preview: affectedUnits.length > 0
              ? `将启动项目《${projectName}》自动派工，当前就绪可派节点 ${affectedUnits.length} 个`
              : `项目《${projectName}》当前暂无就绪可派节点（可能已全部完成或存在未填前置表单）`,
          }
        }
        if (drv == null) return { ok: false, action, error: '当前运行环境未注入调度驱动（driver），无法启动派工' }
        if (isAutoRunning(projectDir)) return { ok: false, action, error: '该项目已有一轮自动派工正在运行中' }
        if (isAbortRequested(projectDir)) return { ok: false, action, error: '该项目当前正在中止中，暂不可派工' }
        void runWave(projectDir, Number.MAX_SAFE_INTEGER, drv, undefined, { autoContinue: true })
          .catch((e: unknown) => {
            deps.log?.('host tool start_run failed', { project: projectDir, error: e instanceof Error ? e.message : String(e) })
          })
        return {
          ok: true,
          action,
          needsConfirmation: false,
          project: projectDir,
          name: projectName,
          started: true,
          affectedCount: affectedUnits.length,
          affectedUnits: affectedUnits.slice(0, 30),
          preview: `已启动项目《${projectName}》自动派工（当前就绪 ${affectedUnits.length} 节）`,
          uiAction: {
            kind: 'open_project',
            label: `查看「${projectName}」实时进度`,
            project: projectDir,
            name: projectName,
          },
        }
      }

      // run_unit / regen_unit
      const resolvedUnit = resolveUnitInBoard(board, args.unit ?? '')
      if (!resolvedUnit.ok) {
        return { ok: false, action, error: resolvedUnit.error, unitCandidates: resolvedUnit.candidates }
      }
      const target = resolvedUnit.unit
      if (isFormUnit(target)) {
        return { ok: false, action, error: `节点「${target.title}（${target.id}）」是表单节点，请使用 fill_form 填写草稿并在界面确认` }
      }

      if (action === 'run_unit') {
        if (isUnitBusy(projectDir, target.id)) {
          return { ok: false, action, error: `节点「${target.title}（${target.id}）」已在生成中` }
        }
        const canRun = drv != null
          ? (() => {
            const pools = allDispatchIds(board, drv, nowIso)
            const readySet = new Set([...pools.generate, ...pools.script])
            return readySet.has(target.id) || canUnblockForDispatch(board, target)
          })()
          : (target.status === 'planned' || target.status === 'ready' || target.status === 'blocked')
        if (!canRun) {
          return { ok: false, action, error: `节点「${target.title}（${target.id}）」当前不可直接派工（状态：${target.status}；如已完成请使用 regen_unit）` }
        }
        if (args.confirmed !== true) {
          return {
            ok: true,
            action,
            needsConfirmation: true,
            project: projectDir,
            name: projectName,
            unitId: target.id,
            affectedCount: 1,
            affectedUnits: [toUnitCandidate(target)],
            preview: `将在项目《${projectName}》中立即派工生成节点「${target.title}（${target.id}）」`,
          }
        }
        if (drv == null) return { ok: false, action, error: '当前运行环境未注入调度驱动（driver），无法派工' }
        if (isAbortRequested(projectDir)) return { ok: false, action, error: '该项目当前正在中止中，暂不可派工' }
        void runWave(projectDir, 1, drv, [target.id])
          .catch((e: unknown) => {
            deps.log?.('host tool run_unit failed', { project: projectDir, unitId: target.id, error: e instanceof Error ? e.message : String(e) })
          })
        return {
          ok: true,
          action,
          needsConfirmation: false,
          project: projectDir,
          name: projectName,
          unitId: target.id,
          started: true,
          affectedCount: 1,
          affectedUnits: [toUnitCandidate(target)],
          preview: `已提交单节派工：「${target.title}（${target.id}）」`,
          uiAction: {
            kind: 'open_project',
            label: `查看项目「${projectName}」`,
            project: projectDir,
            name: projectName,
          },
        }
      }

      // action === 'regen_unit'
      if (args.confirmed !== true) {
        return {
          ok: true,
          action,
          needsConfirmation: true,
          project: projectDir,
          name: projectName,
          unitId: target.id,
          affectedCount: 1,
          affectedUnits: [toUnitCandidate(target)],
          preview: `将撤回节点「${target.title}（${target.id}）」的当前完成态${target.confirmed === true ? '（含已确认标记）' : ''}并重新生成`,
        }
      }
      if (isUnitBusy(projectDir, target.id)) {
        return { ok: false, action, error: `节点「${target.title}（${target.id}）」正在生成中，请先等待完成或中止` }
      }
      const regenRes = await withLock(projectDir, () => {
        const fresh = load(projectDir)
        const n = fresh.board.nodes.find((x) => x.id === target.id)
        if (n == null) return { ok: false as const, error: '节点不存在：' + target.id }
        const abs = outputAbs(projectDir, n.output)
        let bytes: number | undefined
        if (abs !== '' && existsSync(abs)) {
          try { bytes = statSync(abs).size } catch { bytes = undefined }
        }
        const reasons = ['重新生成：对话助手发起重生成']
        const r = rejectUnits(fresh.board, [target.id], reasons)
        if (r.changed.length > 0) {
          const updated = fresh.board.nodes.find((x) => x.id === target.id)
          if (updated != null) {
            if (updated.lastReject != null) {
              if (abs !== '') updated.lastReject.prevOutput = abs
              if (bytes != null) updated.lastReject.prevBytes = bytes
            }
            delete updated.confirmedVersion
          }
          save(projectDir, fresh.board, { actor: 'chat:tool-regen' })
          appendEvent(projectDir, { kind: 'human_reject', ids: r.changed, skipped: r.skipped, reasons, regen: true })
          invalidateStateSnapshot(projectDir)
        }
        return { ok: true as const, changed: r.changed }
      })
      if (!regenRes.ok) return { ok: false, action, error: regenRes.error }
      try { deps.cloudDaemon?.notifyLocalProjectWrite(projectDir) } catch { /* ignore */ }

      let started = false
      if (drv != null && !isAbortRequested(projectDir)) {
        started = true
        void runWave(projectDir, 1, drv, [target.id])
          .catch((e: unknown) => {
            deps.log?.('host tool regen_unit failed', { project: projectDir, unitId: target.id, error: e instanceof Error ? e.message : String(e) })
          })
      }
      return {
        ok: true,
        action,
        needsConfirmation: false,
        project: projectDir,
        name: projectName,
        unitId: target.id,
        started,
        affectedCount: 1,
        affectedUnits: [toUnitCandidate(target)],
        preview: started
          ? `已退回并启动重生成节点「${target.title}（${target.id}）」`
          : `已将节点「${target.title}（${target.id}）」退回待重生成状态`,
        uiAction: {
          kind: 'open_project',
          label: `查看项目「${projectName}」`,
          project: projectDir,
          name: projectName,
        },
      }
    },
  })
}

/** Prompt 197 工具 9：受控全局资产库统一动作（节点管理 / 封面管理 / 配套材料模板库 / 打开管理页） */
function buildLibraryActionTool(deps: HostToolsDeps): ToolDefinition {
  return defineTool({
    name: 'solution_library_action',
    description: '对方案工作台全局资产库执行受控操作：create_node（向指定场景节点库新建节点）、update_node（修改指定场景节点库节点）、create_cover（新建封面模板）、create_deliverable_template（新建全局配套材料模板）、open_manager（返回管理页跳转动作）。除只读 open_manager 外，所有写操作均须先向用户确认再传 confirmed=true，未确认时只返回预览摘要。',
    parameters: {
      action: {
        type: 'string',
        required: true,
        enum: ['create_node', 'update_node', 'create_cover', 'create_deliverable_template', 'open_manager'],
        description: '资产库动作类型',
      },
      manager: {
        type: 'string',
        enum: ['scenarios', 'nodes', 'covers', 'formats', 'deliverables'],
        description: '可选：open_manager 时的目标管理页',
      },
      scenario: { type: 'string', description: '可选：节点库操作或打开节点管理时的场景名称' },
      nodeId: { type: 'string', description: '可选：update_node 时的目标节点 id 或 key' },
      title: { type: 'string', description: '可选：节点标题 / 封面名称 / 配套材料模板名称' },
      prompt: { type: 'string', description: '可选：节点写作提示词或配套材料模板简介' },
      deps: { type: 'array', items: { type: 'string' }, description: '可选：节点参考依赖说明列表' },
      content: { type: 'string', description: '可选：封面 Markdown / 配套材料模板正文 / 固定节点正文' },
      confirmed: { type: 'boolean', description: '确认标志：所有写操作均须获用户明确同意后传 true；未传或 false 仅返回待确认预览' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean', required: true },
          action: { type: 'string', required: true },
          needsConfirmation: { type: 'boolean' },
          error: { type: 'string' },
          preview: { type: 'string' },
          scenarioCandidates: { type: 'array', items: scenarioCandidateSchema },
          scenario: { type: 'string' },
          nodeId: { type: 'string' },
          nodeKey: { type: 'string' },
          coverId: { type: 'string' },
          templateId: { type: 'string' },
          title: { type: 'string' },
          changed: { type: 'array', items: { type: 'string' } },
          uiAction: uiActionSchema,
        },
      },
      presentationMeta: (_args, value) => (value.uiAction != null ? { uiAction: value.uiAction } : null),
      render: (_args, value) => {
        if (!value.ok) {
          const lines = [`资产库操作失败（${value.action}）：${value.error ?? '未知错误'}`]
          if (value.scenarioCandidates != null && value.scenarioCandidates.length > 0) {
            lines.push('', '可选场景：')
            for (const s of value.scenarioCandidates) lines.push(`- ${s.name}`)
          }
          return textBlock(lines.join('\n'))
        }
        if (value.needsConfirmation === true) {
          return textBlock(`【待用户确认】${value.preview ?? ''}\n\n请先向用户确认变更内容，获明确同意后再传 confirmed=true 落盘。`)
        }
        const lines = [`✓ 已完成资产库操作（${value.action}）`]
        if (value.preview) lines.push(`- ${value.preview}`)
        if (value.nodeId) lines.push(`- 节点 ID：${value.nodeId}${value.nodeKey ? `（${value.nodeKey}）` : ''}`)
        if (value.coverId) lines.push(`- 封面 ID：${value.coverId}`)
        if (value.templateId) lines.push(`- 模板 ID：${value.templateId}`)
        if (value.changed != null && value.changed.length > 0) lines.push(`- 已更新字段：${value.changed.join('、')}`)
        return textBlock(lines.join('\n'))
      },
    },
    isConcurrencySafe: (args) => (args as { action?: string })?.action === 'open_manager',
    execute: async (args, exec) => {
      assertNotScopedSubagent('solution_library_action', exec)
      const action = args.action
      const assetRoot = hostAssetRootOf(deps)

      if (action === 'open_manager') {
        const manager = args.manager ?? 'scenarios'
        const mgrLabels: Record<string, string> = {
          scenarios: '打开场景管理',
          nodes: '打开节点库管理',
          covers: '打开封面库管理',
          formats: '打开格式库管理',
          deliverables: '打开配套材料库管理',
        }
        const scName = String(args.scenario ?? '').trim()
        const uiAction: ChatUiAction = {
          kind: 'open_manager',
          label: mgrLabels[manager] ?? '打开资产管理',
          manager,
          ...(scName !== '' ? { scenario: scName } : {}),
        }
        return {
          ok: true,
          action,
          needsConfirmation: false,
          ...(scName !== '' ? { scenario: scName } : {}),
          preview: mgrLabels[manager] ?? '打开资产管理',
          uiAction,
        }
      }

      if (action === 'create_node' || action === 'update_node') {
        const scRes = resolveScenarioByQuery(deps, args.scenario, true)
        if (!scRes.ok) {
          return { ok: false, action, error: scRes.error, scenarioCandidates: scRes.candidates }
        }
        const sc = scRes.scenario
        const { nodesDir, manifestFile } = scenarioLibraryPaths(sc)
        await ensureNodeLibraryBootstrap(nodesDir, manifestFile)

        if (action === 'create_node') {
          const title = String(args.title ?? '').trim()
          if (title === '') return { ok: false, action, error: 'create_node 需要提供非空的 title（节点标题）' }
          const prompt = typeof args.prompt === 'string' ? args.prompt : ''
          const content = typeof args.content === 'string' ? args.content : ''
          const nodeKind = content.trim() !== '' && prompt.trim() === '' ? 'fixed' : 'generated'
          if (args.confirmed !== true) {
            return {
              ok: true,
              action,
              needsConfirmation: true,
              scenario: sc.name,
              title,
              preview: `将在场景《${sc.name}》节点库中新建${nodeKind === 'fixed' ? '固定模板' : '生成'}节点《${title}》`,
            }
          }
          try {
            const res = await createScenarioNode({
              nodesDir,
              manifestFile,
              nodeKind,
              title,
              ...(prompt.trim() !== '' ? { prompt } : {}),
              ...(nodeKind === 'fixed' ? { templateText: content } : {}),
            })
            try { deps.cloudDaemon?.notifyLocalAssetsWrite?.() } catch { /* ignore */ }
            return {
              ok: true,
              action,
              needsConfirmation: false,
              scenario: sc.name,
              nodeId: res.id,
              nodeKey: res.key,
              title: res.title,
              preview: `已在场景《${sc.name}》节点库中新建节点《${res.title}》`,
              uiAction: {
                kind: 'open_manager',
                label: `在节点库查看「${res.title}」`,
                manager: 'nodes',
                scenario: sc.name,
                nodeKey: res.key,
              },
            }
          } catch (e) {
            return { ok: false, action, error: e instanceof Error ? e.message : String(e) }
          }
        }

        // action === 'update_node'
        const targetRef = String(args.nodeId ?? '').trim()
        if (targetRef === '') return { ok: false, action, error: 'update_node 需要提供 nodeId（目标节点 ID 或 key）' }
        const lib = await loadNodeLibrary(nodesDir)
        const qLower = targetRef.toLowerCase()
        const hit = lib.defs.find((d) => d.id.toLowerCase() === qLower || d.key.toLowerCase() === qLower)
          ?? lib.defs.find((d) => d.title.trim().toLowerCase() === qLower)
        if (hit == null) {
          return { ok: false, action, error: `在场景《${sc.name}》节点库中未找到节点：${targetRef}` }
        }
        const nextTitle = typeof args.title === 'string' && args.title.trim() !== '' ? args.title.trim() : undefined
        const nextPrompt = typeof args.prompt === 'string' ? args.prompt : undefined
        const nextContent = typeof args.content === 'string' ? args.content : undefined
        if (nextTitle === undefined && nextPrompt === undefined && nextContent === undefined) {
          return { ok: false, action, error: 'update_node 至少需要提供 title、prompt 或 content 之一' }
        }
        const willChange = [
          ...(nextTitle !== undefined ? ['标题'] : []),
          ...(nextPrompt !== undefined ? ['提示词'] : []),
          ...(nextContent !== undefined ? ['固定正文'] : []),
        ]
        if (args.confirmed !== true) {
          return {
            ok: true,
            action,
            needsConfirmation: true,
            scenario: sc.name,
            nodeId: hit.id,
            nodeKey: hit.key,
            title: nextTitle ?? hit.title,
            changed: willChange,
            preview: `将修改场景《${sc.name}》节点「${hit.title}（${hit.id}）」的：${willChange.join('、')}`,
          }
        }
        try {
          const res = await editScenarioNode({
            nodesDir,
            manifestFile,
            key: hit.key,
            ...(nextTitle !== undefined ? { title: nextTitle } : {}),
            ...(nextPrompt !== undefined ? { prompt: nextPrompt } : {}),
            ...(nextContent !== undefined ? { templateText: nextContent } : {}),
          })
          try { deps.cloudDaemon?.notifyLocalAssetsWrite?.() } catch { /* ignore */ }
          return {
            ok: true,
            action,
            needsConfirmation: false,
            scenario: sc.name,
            nodeId: hit.id,
            nodeKey: hit.key,
            title: nextTitle ?? hit.title,
            changed: res.changed,
            preview: `已更新场景《${sc.name}》节点「${nextTitle ?? hit.title}（${hit.id}）」`,
            uiAction: {
              kind: 'open_manager',
              label: '在节点库查看修改',
              manager: 'nodes',
              scenario: sc.name,
              nodeKey: hit.key,
            },
          }
        } catch (e) {
          return { ok: false, action, error: e instanceof Error ? e.message : String(e) }
        }
      }

      if (action === 'create_cover') {
        const name = String(args.title ?? '').trim()
        const md = String(args.content ?? '').trim()
        if (name === '') return { ok: false, action, error: 'create_cover 需要提供非空的 title（封面名称）' }
        if (md === '') return { ok: false, action, error: 'create_cover 需要提供非空的 content（封面 Markdown 内容）' }
        if (args.confirmed !== true) {
          return {
            ok: true,
            action,
            needsConfirmation: true,
            title: name,
            preview: `将在全局封面库中新建封面模板《${name}》（${md.split(/\r?\n/).length} 行内容）`,
          }
        }
        try {
          const meta = createCover(assetRoot, { name, md })
          try { deps.cloudDaemon?.notifyLocalAssetsWrite?.() } catch { /* ignore */ }
          return {
            ok: true,
            action,
            needsConfirmation: false,
            coverId: meta.id,
            title: meta.name,
            preview: `已在全局封面库中新建封面《${meta.name}》`,
            uiAction: {
              kind: 'open_manager',
              label: `在封面管理中精修「${meta.name}」`,
              manager: 'covers',
              coverId: meta.id,
            },
          }
        } catch (e) {
          return { ok: false, action, error: e instanceof Error ? e.message : String(e) }
        }
      }

      // action === 'create_deliverable_template'
      const name = String(args.title ?? '').trim()
      if (name === '') return { ok: false, action, error: 'create_deliverable_template 需要提供非空的 title（模板名称）' }
      const rawBody = String(args.content ?? '').trim()
      const desc = String(args.prompt ?? '').trim()
      const tplBody = rawBody !== '' ? rawBody : `# ${name}\n\n${desc !== '' ? desc + '\n' : ''}`
      if (args.confirmed !== true) {
        return {
          ok: true,
          action,
          needsConfirmation: true,
          title: name,
          preview: `将在全局配套材料库中新建模板《${name}》`,
        }
      }
      try {
        const entry = createDeliverableTemplate(assetRoot, {
          name,
          template: tplBody,
          ...(desc !== '' ? { description: desc } : {}),
        })
        try { deps.cloudDaemon?.notifyLocalAssetsWrite?.() } catch { /* ignore */ }
        return {
          ok: true,
          action,
          needsConfirmation: false,
          templateId: entry.id,
          title: entry.name,
          preview: `已在全局配套材料库中新建模板《${entry.name}》`,
          uiAction: {
            kind: 'open_manager',
            label: `在配套材料库中查看「${entry.name}」`,
            manager: 'deliverables',
            templateId: entry.id,
          },
        }
      } catch (e) {
        return { ok: false, action, error: e instanceof Error ? e.message : String(e) }
      }
    },
  })
}

/** 附件白名单定位结果 */
interface ResolvedAttachment {
  abs: string
  fileName: string
  ext: string
  bytes: number
  source: 'home-im-uploads' | 'project-materials' | 'project-artifact'
  displayPath: string
}

function isStrictlyWithinDir(root: string, candidateAbs: string): boolean {
  if (!isInside(root, candidateAbs)) return false
  if (projectKey(candidateAbs) === projectKey(root)) return false
  if (existsSync(root) && existsSync(candidateAbs)) {
    try {
      const realRoot = realpathSync(root)
      const realCand = realpathSync(candidateAbs)
      if (!isInside(realRoot, realCand)) return false
      if (projectKey(realCand) === projectKey(realRoot)) return false
    } catch {
      return false
    }
  }
  return true
}

function listWhitelistSampleNames(roots: ReadonlyArray<{ dir: string; prefix: string }>): string[] {
  const names: string[] = []
  const seen = new Set<string>()
  for (const r of roots) {
    if (!existsSync(r.dir)) continue
    try {
      for (const ent of readdirSync(r.dir, { withFileTypes: true })) {
        if (ent.isFile() && !ent.name.startsWith('.') && !ent.name.startsWith('~$')) {
          const label = `${r.prefix}/${ent.name}`
          if (!seen.has(label.toLowerCase())) {
            seen.add(label.toLowerCase())
            names.push(label)
          }
        } else if (ent.isDirectory() && !ent.name.startsWith('.')) {
          try {
            for (const sub of readdirSync(join(r.dir, ent.name), { withFileTypes: true })) {
              if (!sub.isFile() || sub.name.startsWith('.') || sub.name.startsWith('~$')) continue
              const label = `${r.prefix}/${ent.name}/${sub.name}`
              if (!seen.has(label.toLowerCase())) {
                seen.add(label.toLowerCase())
                names.push(label)
              }
            }
          } catch { /* 忽略不可读子目录 */ }
        }
        if (names.length >= 12) return names
      }
    } catch { /* 忽略不可读目录 */ }
  }
  return names
}

/**
 * 严格白名单定位用户上传附件：仅允许 `<stateDir>/home-im-uploads/` 与当前/指定已登记项目 `素材库/`，
 * 严禁路径穿越、UNC 路径、符号链接逃逸与任意白名单外文件访问。
 */
function resolveWhitelistedAttachment(
  deps: HostToolsDeps,
  fileRaw: string | undefined,
  projectQuery: string | undefined,
  fallbackCwd?: string,
): { ok: true; file: ResolvedAttachment } | { ok: false; error: string } {
  const raw = String(fileRaw ?? '').trim()
  if (raw === '') return { ok: false, error: '请提供附件文件名或相对路径（file 参数不能为空）' }
  if (raw.startsWith('\\\\') || raw.startsWith('//')) {
    return { ok: false, error: '拒绝访问网络共享路径（UNC），仅允许读取已上传的受控附件' }
  }
  if (hasPathTraversalToken(raw)) {
    return { ok: false, error: '附件路径包含非法目录穿越片段（..），已拒绝访问' }
  }

  const homeUploadsRoot = resolvePath(join(deps.stateDir, 'home-im-uploads'))
  let projectDirMatched = ''
  let materialsRoot = ''
  const hasExplicitProject = String(projectQuery ?? '').trim() !== ''
  if (hasExplicitProject) {
    const pr = resolveRegisteredProject(deps, projectQuery, fallbackCwd)
    if (!pr.ok) return { ok: false, error: pr.error }
    projectDirMatched = pr.entry.dir
    materialsRoot = resolvePath(join(pr.entry.dir, '素材库'))
  } else {
    const matched = matchProjectByCwd(listRegisteredProjects(deps), fallbackCwd)
    if (matched != null) {
      projectDirMatched = matched.dir
      materialsRoot = resolvePath(join(matched.dir, '素材库'))
    }
  }

  const roots: Array<{ dir: string; source: 'home-im-uploads' | 'project-materials' | 'project-artifact'; prefix: string }> = []
  const pushProjectArtifactRoots = (): void => {
    if (projectDirMatched === '') return
    roots.push({ dir: resolvePath(join(projectDirMatched, '_源')), source: 'project-artifact', prefix: '_源' })
    roots.push({ dir: resolvePath(join(projectDirMatched, '成果')), source: 'project-artifact', prefix: '成果' })
  }
  if (hasExplicitProject && materialsRoot !== '') {
    roots.push({ dir: materialsRoot, source: 'project-materials', prefix: '素材库' })
    pushProjectArtifactRoots()
    roots.push({ dir: homeUploadsRoot, source: 'home-im-uploads', prefix: 'home-im-uploads' })
  } else {
    roots.push({ dir: homeUploadsRoot, source: 'home-im-uploads', prefix: 'home-im-uploads' })
    if (materialsRoot !== '') {
      roots.push({ dir: materialsRoot, source: 'project-materials', prefix: '素材库' })
      pushProjectArtifactRoots()
    }
  }

  const makeHit = (
    root: { dir: string; source: 'home-im-uploads' | 'project-materials' | 'project-artifact'; prefix: string },
    abs: string,
  ): { ok: true; file: ResolvedAttachment } | null => {
    if (!isStrictlyWithinDir(root.dir, abs)) return null
    if (!existsSync(abs)) return null
    let st
    try { st = statSync(abs) } catch { return null }
    if (!st.isFile()) return null
    const rel = relative(root.dir, abs).replace(/\\/g, '/')
    const fileName = basename(abs)
    const ext = extname(fileName).replace(/^\./, '').toLowerCase()
    return {
      ok: true,
      file: {
        abs,
        fileName,
        ext,
        bytes: st.size,
        source: root.source,
        displayPath: `${root.prefix}/${rel}`,
      },
    }
  }

  // 1) 绝对路径（例如工作台助手上传消息里带入的 `<stateDir>/home-im-uploads/<file>`）：严格校验必须落在白名单根内
  if (isAbsolute(raw) || /^[A-Za-z]:[\\/]/.test(raw)) {
    const abs = resolvePath(raw)
    const allowedRoot = roots.find((r) => isStrictlyWithinDir(r.dir, abs))
    if (allowedRoot == null) {
      return {
        ok: false,
        error: '目标路径不在允许的附件白名单目录内（仅限 home-im-uploads 与当前项目素材库），已拒绝访问',
      }
    }
    const hit = makeHit(allowedRoot, abs)
    if (hit != null) return hit
    return { ok: false, error: `白名单目录内未找到该附件或路径不是文件：${basename(abs)}` }
  }

  // 2) 相对路径或纯文件名：按白名单顺序安全定位
  const norm = raw.replace(/\\/g, '/').replace(/^\.\//, '')
  for (const root of roots) {
    if (!existsSync(root.dir)) continue
    let relCand = norm
    if (root.source === 'project-materials' && relCand.startsWith('素材库/')) {
      relCand = relCand.slice('素材库/'.length)
    } else if (root.source === 'home-im-uploads' && relCand.startsWith('home-im-uploads/')) {
      relCand = relCand.slice('home-im-uploads/'.length)
    } else if (root.source === 'project-artifact') {
      if (relCand.startsWith(root.prefix + '/')) {
        relCand = relCand.slice(root.prefix.length + 1)
      } else if (relCand.startsWith('_源/') || relCand.startsWith('成果/')) {
        continue
      }
    }
    if (relCand === '' || hasPathTraversalToken(relCand)) continue

    const directHit = makeHit(root, resolvePath(join(root.dir, relCand)))
    if (directHit != null) return directHit

    if (root.source === 'project-materials' && !relCand.includes('/')) {
      const imHit = makeHit(root, resolvePath(join(root.dir, '_im', relCand)))
      if (imHit != null) return imHit
      try {
        const subdirs = readdirSync(root.dir, { withFileTypes: true })
          .filter((d) => d.isDirectory() && d.name !== '_im' && !d.name.startsWith('.'))
          .sort((a, b) => a.name.localeCompare(b.name))
        for (const sub of subdirs) {
          const subHit = makeHit(root, resolvePath(join(root.dir, sub.name, relCand)))
          if (subHit != null) return subHit
        }
      } catch { /* 忽略子目录枚举失败 */ }
    }
  }

  const samples = listWhitelistSampleNames(roots)
  return {
    ok: false,
    error: samples.length > 0
      ? `未在白名单目录找到附件「${basename(norm)}」。可用附件示例：${samples.slice(0, 8).join('、')}`
      : `未在白名单目录找到附件「${basename(norm)}」（当前暂无已上传附件）`,
  }
}

/** 按章节号/标题查询匹配章节（供 solution_read_attachment 精准读取 .docx / .md） */
function matchSectionsByQuery(sections: readonly ImportedSection[], queryRaw: string): ImportedSection[] {
  const q = queryRaw.trim()
  if (q === '' || sections.length === 0) return []
  const qLower = q.toLowerCase()
  const qNorm = normTitle(q).toLowerCase()

  // 1) 标题或原标题精确匹配
  const exact = sections.filter((s) =>
    s.rawTitle.trim().toLowerCase() === qLower
    || s.title.trim().toLowerCase() === qLower
    || (qNorm !== '' && normTitle(s.title).toLowerCase() === qNorm),
  )
  if (exact.length > 0) return exact

  // 2) 章节编号前缀匹配（如 "1.2" 匹配 "1.2 建设目标" 或 "第2章" 匹配 "第2章 总体设计"）
  const numPrefix = sections.filter((s) => {
    const rt = s.rawTitle.trim().toLowerCase()
    if (rt === qLower) return true
    if (rt.startsWith(qLower)) {
      const next = rt.slice(qLower.length, qLower.length + 1)
      return next === '' || /[\s、.．:：\-—]/.test(next)
    }
    return false
  })
  if (numPrefix.length > 0) return numPrefix

  // 3) 纯整数索引匹配（0 起 section.i，或 1 起序号兜底）
  if (/^\d+$/.test(q)) {
    const idx = Number(q)
    const byI = sections.find((s) => s.i === idx)
    if (byI != null) return [byI]
    if (idx >= 1 && idx <= sections.length) return [sections[idx - 1]]
  }

  // 4) 子串模糊匹配（标题 / 原标题 / 路径）
  return sections.filter((s) =>
    s.rawTitle.toLowerCase().includes(qLower)
    || s.title.toLowerCase().includes(qLower)
    || s.path.some((p) => p.toLowerCase().includes(qLower)),
  )
}

/** 按字符偏移量分页切片正文并返回分页元数据 */
function sliceWithOffset(
  fullText: string,
  offset: number,
  maxChars: number,
): {
  content: string
  totalChars: number
  offset: number
  nextOffset?: number
  remainingChars: number
  truncated: boolean
} {
  const totalChars = fullText.length
  const safeOffset = Math.max(0, Math.min(offset, totalChars))
  const content = fullText.slice(safeOffset, safeOffset + maxChars)
  const nextPos = safeOffset + content.length
  const remainingChars = Math.max(0, totalChars - nextPos)
  const truncated = remainingChars > 0
  return {
    content,
    totalChars,
    offset: safeOffset,
    ...(truncated ? { nextOffset: nextPos } : {}),
    remainingChars,
    truncated,
  }
}

/**
 * sectionQuery 标题未命中时的全文关键词/条款号段落降级检索：
 * 提取全部命中段落及前后各 2 段上下文，合并重叠区间并去重。
 */
function searchParagraphsByKeywords(
  fullText: string,
  queryRaw: string,
): { matchedCount: number; text: string } {
  const q = queryRaw.trim()
  if (q === '' || fullText.trim() === '') return { matchedCount: 0, text: '' }
  const qLower = q.toLowerCase()

  const rawBlocks = fullText.split(/\r?\n\s*\r?\n+/).map((p) => p.trim()).filter((p) => p !== '')
  const paras: string[] = []
  for (const b of rawBlocks) {
    if (b.length > 1200 && b.includes('\n')) {
      for (const line of b.split(/\r?\n/)) {
        const t = line.trim()
        if (t !== '') paras.push(t)
      }
    } else {
      paras.push(b)
    }
  }
  if (paras.length === 0) return { matchedCount: 0, text: '' }

  // 1) 完整短语精确子串命中
  let hitIndices: number[] = []
  for (let i = 0; i < paras.length; i += 1) {
    if (paras[i].toLowerCase().includes(qLower)) hitIndices.push(i)
  }

  // 2) 分词降级匹配（先全词命中，再任一词命中）
  if (hitIndices.length === 0) {
    const tokens = qLower
      .split(/[\s,，、;；/|:：()（）【】[\]]+/)
      .map((t) => t.trim())
      .filter((t) => t.length >= 2)
    if (tokens.length > 0) {
      const allHit: number[] = []
      const anyHit: Array<{ idx: number; score: number }> = []
      for (let i = 0; i < paras.length; i += 1) {
        const low = paras[i].toLowerCase()
        let score = 0
        for (const tk of tokens) {
          if (low.includes(tk)) score += 1
        }
        if (score === tokens.length) allHit.push(i)
        else if (score > 0) anyHit.push({ idx: i, score })
      }
      if (allHit.length > 0) {
        hitIndices = allHit
      } else if (anyHit.length > 0) {
        anyHit.sort((a, b) => b.score - a.score || a.idx - b.idx)
        hitIndices = anyHit.slice(0, 30).map((x) => x.idx).sort((a, b) => a - b)
      }
    }
  }

  if (hitIndices.length === 0) return { matchedCount: 0, text: '' }

  // 合并 [idx - 2, idx + 2] 上下文窗口
  const ranges: Array<[number, number]> = []
  for (const idx of hitIndices) {
    const s = Math.max(0, idx - 2)
    const e = Math.min(paras.length - 1, idx + 2)
    const prev = ranges[ranges.length - 1]
    if (prev != null && s <= prev[1] + 1) {
      prev[1] = Math.max(prev[1], e)
    } else {
      ranges.push([s, e])
    }
  }

  const snippets = ranges.map(([s, e]) => paras.slice(s, e + 1).join('\n\n'))
  const header = `> 标题未直接命中「${q}」，已自动降级为全文关键词检索（命中 ${hitIndices.length} 处，含前后各 2 段上下文）：`
  return {
    matchedCount: hitIndices.length,
    text: `${header}\n\n${snippets.join('\n\n---\n\n')}`,
  }
}

/** 解析页号查询（如 "3"、"第3页"、"P3"、"page 3"） */
function parsePageNumberQuery(queryRaw: string): number | null {
  const q = queryRaw.trim()
  if (/^\d+$/.test(q)) return Number(q)
  const m = /^(?:第\s*(\d+)\s*页|(?:p|page|slide)\s*#?\s*(\d+))$/i.exec(q)
  if (m != null) return Number(m[1] ?? m[2])
  return null
}

/** Prompt 204 / Prompt 244 工具 10：只读解析用户上传附件（100% 纯 TS，全量无损多格式，兼容鸿蒙 DSHM） */
function buildReadAttachmentTool(deps: HostToolsDeps): ToolDefinition {
  return defineTool({
    name: 'solution_read_attachment',
    description: '只读解析用户上传的附件（100% 纯 TS、零 Python/原生二进制，兼容鸿蒙）：支持 .docx（默认 mode="full" 全量无损读取，完整保留首个标题前的前置条款/表格与文本框内容，兼容无标题纯段落文档）、.doc（支持标准 OLE2、RTF、HTML/MHTML/XML 与改后缀 .docx 全部变体）、.xlsx（工作表清单与 Markdown 表格）、.pptx（每页标题、要点、表格与演讲备注）、.pdf（文字层与中文 CMap 提取及扫描件自动识别）、.md / .txt / .json / .csv，以及图片附件 .png / .jpg / .jpeg / .webp / .gif（解析格式与像素尺寸，在宿主支持时直接回传多模态原图图像块供看图）与 .svg（解析画布尺寸与可读文字节点）。支持 offset 分页续读超长文档，以及 sectionQuery 标题/页号匹配与正文关键词智能降级检索。严格限定在 home-im-uploads 与当前项目素材库白名单内。',
    parameters: {
      file: { type: 'string', required: true, description: '附件文件名、相对路径或上传消息里的路径' },
      project: { type: 'string', description: '关联方案项目名称或路径标识（省略时自动按当前会话目录匹配）' },
      mode: {
        type: 'string',
        enum: ['full', 'outline'],
        description: "可选（仅影响 .docx）：'full'（默认，全量无损读取含文首条款/表格/文本框，兼容无标题文档）或 'outline'（沿用方案建树口径跳过封面/目录前置内容）",
      },
      sectionQuery: { type: 'string', description: '可选：按章节号/标题/页号精准读取；对 .xlsx 按工作表名或 1 起序号筛选；标题未命中时自动降级为全文关键词/条款号段落检索' },
      offset: { type: 'integer', description: '可选：分页续读起始字符偏移量（非负整数，默认 0）；当上次返回 truncated=true 时传入 nextOffset 续读后文' },
      maxChars: { type: 'integer', description: '返回正文的最大字符数（默认 12000，范围 500–40000）' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean', required: true },
          error: { type: 'string' },
          fileName: { type: 'string' },
          ext: { type: 'string' },
          source: { type: 'string' },
          displayPath: { type: 'string' },
          bytes: { type: 'integer' },
          totalChars: { type: 'integer' },
          offset: { type: 'integer' },
          nextOffset: { type: 'integer' },
          remainingChars: { type: 'integer' },
          truncated: { type: 'boolean' },
          sectionsCount: { type: 'integer' },
          matchedSections: { type: 'integer' },
          toc: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                index: { type: 'integer', required: true },
                level: { type: 'integer', required: true },
                rawTitle: { type: 'string', required: true },
                title: { type: 'string', required: true },
                bodyChars: { type: 'integer', required: true },
              },
            },
          },
          sheets: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                index: { type: 'integer', required: true },
                name: { type: 'string', required: true },
                rows: { type: 'integer', required: true },
                cols: { type: 'integer', required: true },
                merges: { type: 'integer', required: true },
              },
            },
          },
          content: { type: 'string' },
          image: imageAttachmentRefSchema,
          imageInfo: imageMetaSchema,
          warnings: { type: 'array', items: { type: 'string' } },
        },
      },
      render: (_args, value) => {
        if (!value.ok) return textBlock(`无法解析附件：${value.error ?? '未知错误'}`)
        const lines: string[] = [
          `# 附件解析：${value.fileName ?? ''}`,
          `- 类型：.${value.ext ?? ''} ｜ 体积：${value.bytes ?? 0} B ｜ 来源：${value.displayPath ?? ''}`,
        ]
        if (value.imageInfo != null) {
          const dimText = value.imageInfo.width > 0 && value.imageInfo.height > 0
            ? `${value.imageInfo.width} × ${value.imageInfo.height} px`
            : '未知'
          lines.push(`- 图片信息：格式 ${value.imageInfo.format.toUpperCase()} ｜ 尺寸 ${dimText} ｜ 体积 ${value.imageInfo.bytes} B`)
        }
        if (value.toc != null && value.toc.length > 0) {
          lines.push('', `## 章节目录（共 ${value.sectionsCount ?? value.toc.length} 节）`)
          for (const item of value.toc.slice(0, 80)) {
            const indent = '  '.repeat(Math.max(0, Math.min(4, item.level - 1)))
            lines.push(`${indent}- [${item.index}] ${item.rawTitle}（${item.bodyChars} 字）`)
          }
          if ((value.sectionsCount ?? value.toc.length) > 80) {
            lines.push(`- … 其余 ${(value.sectionsCount ?? value.toc.length) - 80} 节已省略，可传 sectionQuery 精准读取`)
          }
        }
        if (value.sheets != null && value.sheets.length > 0) {
          lines.push('', `## 工作表清单（共 ${value.sheets.length} 张）`)
          for (const sh of value.sheets) {
            lines.push(`- [${sh.index}] ${sh.name}（${sh.rows} 行 × ${sh.cols} 列${sh.merges > 0 ? `，合并区 ${sh.merges}` : ''}）`)
          }
        }
        if ((value.content ?? '') !== '') {
          lines.push('', '## 正文内容', value.content!)
        }
        if (value.truncated === true && value.nextOffset != null) {
          lines.push(
            '',
            `> 注：已按上限分页截断（当前区间 ${value.offset ?? 0}–${value.nextOffset}，原文共 ${value.totalChars ?? 0} 字符，剩余 ${value.remainingChars ?? 0} 字符）；可传 \`offset=${value.nextOffset}\` 继续读取剩余内容，或传 sectionQuery 按章节/关键词精准定位。`,
          )
        } else if (value.truncated === true) {
          lines.push('', `> 注：已按上限截断（原文共 ${value.totalChars ?? 0} 字符）；可传入 sectionQuery 精准读取指定章节或工作表。`)
        }
        if (value.warnings != null && value.warnings.length > 0) {
          lines.push('', '## 解析提示')
          for (const w of value.warnings.slice(0, 6)) lines.push(`- ${w}`)
        }
        if (value.image != null) {
          lines.push('', '> 已随本次工具结果附带原图图像块，可直接查看图片内容。')
          return [...textBlock(lines.join('\n')), { type: 'image' as const, attachment: value.image as any }]
        }
        return textBlock(lines.join('\n'))
      },
    },
    isConcurrencySafe: () => true,
    execute: async (args, exec) => {
      assertNotScopedSubagent('solution_read_attachment', exec)
      const resolved = resolveWhitelistedAttachment(deps, args.file, args.project, agentCwdOf(exec))
      if (!resolved.ok) return { ok: false, error: resolved.error }

      const { abs, fileName, ext, bytes, source, displayPath } = resolved.file
      const mode: 'full' | 'outline' = args.mode === 'outline' ? 'outline' : 'full'
      const maxCharsRaw = typeof args.maxChars === 'number' && Number.isFinite(args.maxChars)
        ? Math.floor(args.maxChars)
        : 12000
      const maxChars = Math.min(40000, Math.max(500, maxCharsRaw))
      const offsetRaw = typeof args.offset === 'number' && Number.isFinite(args.offset)
        ? Math.floor(args.offset)
        : 0
      const offset = Math.max(0, offsetRaw)
      const sectionQuery = String(args.sectionQuery ?? '').trim()

      const readAsDocx = async (extraWarnings: string[] = []) => {
        const tmpMedia = mkdtempSync(join(tmpdir(), 'dsh-read-att-'))
        try {
          const pr = await parseDocx({
            docxPath: abs,
            mediaDir: tmpMedia,
            mediaRel: '_源/媒体',
            ...(mode === 'full' ? {
              includeFrontMatter: true,
              allowNoHeadings: true,
              includeTextBoxes: true,
            } : {}),
          })
          if (!pr.ok) return { ok: false as const, error: `解析 .${ext} 失败：${pr.error}` }
          const parsed = pr.parsed
          const toc = parsed.sections.slice(0, 200).map((s) => ({
            index: s.i,
            level: s.level,
            rawTitle: s.rawTitle,
            title: s.title,
            bodyChars: s.bodyMd.length,
          }))
          const allBlocks = parsed.sections.map((s) => {
            const hashes = '#'.repeat(Math.max(1, Math.min(6, s.level)))
            const body = s.bodyMd.trim()
            return body !== '' ? `${hashes} ${s.rawTitle}\n\n${body}` : `${hashes} ${s.rawTitle}`
          })
          const allFullText = allBlocks.join('\n\n')
          const combinedWarnings = [...extraWarnings, ...parsed.warnings].slice(0, 10)

          if (sectionQuery !== '') {
            const targetSections = matchSectionsByQuery(parsed.sections, sectionQuery)
            if (targetSections.length > 0) {
              const matchedText = targetSections.map((s) => {
                const hashes = '#'.repeat(Math.max(1, Math.min(6, s.level)))
                const body = s.bodyMd.trim()
                return body !== '' ? `${hashes} ${s.rawTitle}\n\n${body}` : `${hashes} ${s.rawTitle}`
              }).join('\n\n')
              const page = sliceWithOffset(matchedText, offset, maxChars)
              return {
                ok: true as const,
                fileName,
                ext,
                source,
                displayPath,
                bytes,
                sectionsCount: parsed.sections.length,
                matchedSections: targetSections.length,
                ...page,
                toc,
                warnings: combinedWarnings,
              }
            }
            const kw = searchParagraphsByKeywords(allFullText, sectionQuery)
            if (kw.matchedCount > 0) {
              const page = sliceWithOffset(kw.text, offset, maxChars)
              return {
                ok: true as const,
                fileName,
                ext,
                source,
                displayPath,
                bytes,
                sectionsCount: parsed.sections.length,
                matchedSections: kw.matchedCount,
                ...page,
                toc,
                warnings: combinedWarnings,
              }
            }
            return {
              ok: true as const,
              fileName,
              ext,
              source,
              displayPath,
              bytes,
              sectionsCount: parsed.sections.length,
              matchedSections: 0,
              totalChars: 0,
              offset: 0,
              remainingChars: 0,
              truncated: false,
              toc,
              content: `未在目录标题或正文中找到与「${sectionQuery}」匹配的内容，请参考上方目录清单调整 sectionQuery 或省略后分页浏览全文。`,
              warnings: combinedWarnings,
            }
          }

          const page = sliceWithOffset(allFullText, offset, maxChars)
          return {
            ok: true as const,
            fileName,
            ext,
            source,
            displayPath,
            bytes,
            sectionsCount: parsed.sections.length,
            matchedSections: parsed.sections.length,
            ...page,
            toc,
            warnings: combinedWarnings,
          }
        } finally {
          try { rmSync(tmpMedia, { recursive: true, force: true }) } catch { /* 临时目录清理失败忽略 */ }
        }
      }

      // 1) Word 文档（.docx）
      if (ext === 'docx') {
        return await readAsDocx()
      }

      // 2) 传统 Word 文档（.doc：OLE2 / RTF / HTML / XML / 改后缀 ZIP）
      if (ext === 'doc') {
        const parsed = parseDocFile(abs)
        if (!parsed.ok) return { ok: false, error: `解析 .doc 失败：${parsed.error}` }
        if (parsed.isDocxZip === true) {
          return await readAsDocx(parsed.warnings)
        }
        const fullText = parsed.text
        if (sectionQuery !== '') {
          const kw = searchParagraphsByKeywords(fullText, sectionQuery)
          if (kw.matchedCount > 0) {
            const page = sliceWithOffset(kw.text, offset, maxChars)
            return {
              ok: true,
              fileName,
              ext,
              source,
              displayPath,
              bytes,
              matchedSections: kw.matchedCount,
              ...page,
              warnings: parsed.warnings.slice(0, 10),
            }
          }
          return {
            ok: true,
            fileName,
            ext,
            source,
            displayPath,
            bytes,
            matchedSections: 0,
            totalChars: 0,
            offset: 0,
            remainingChars: 0,
            truncated: false,
            content: `未在 .doc 正文中找到与「${sectionQuery}」匹配的内容，请调整关键词或省略 sectionQuery 浏览全文。`,
            warnings: parsed.warnings.slice(0, 10),
          }
        }
        const page = sliceWithOffset(fullText, offset, maxChars)
        return {
          ok: true,
          fileName,
          ext,
          source,
          displayPath,
          bytes,
          ...page,
          warnings: parsed.warnings.slice(0, 10),
        }
      }

      // 3) PowerPoint 演示文稿（.pptx）
      if (ext === 'pptx') {
        if (bytes > 30 * 1024 * 1024) {
          return { ok: false, error: 'PPTX 文件体积超过 30MB 上限' }
        }
        let buf: Buffer
        try { buf = readFileSync(abs) } catch (e) {
          return { ok: false, error: `读取 .pptx 失败：${e instanceof Error ? e.message : String(e)}` }
        }
        const pptRes = extractPptxSlidesText(buf)
        if (!pptRes.ok) return { ok: false, error: `解析 .pptx 失败：${pptRes.error}` }
        const toc = pptRes.slides.slice(0, 200).map((s) => ({
          index: s.index,
          level: 1,
          rawTitle: `第 ${s.index} 页：${s.title}`,
          title: s.title,
          bodyChars: s.bodyMd.length,
        }))
        const formatSlide = (s: { index: number; title: string; bodyMd: string }): string =>
          s.bodyMd !== '' ? `## 第 ${s.index} 页：${s.title}\n\n${s.bodyMd}` : `## 第 ${s.index} 页：${s.title}`
        const allFullText = pptRes.slides.map(formatSlide).join('\n\n')

        if (sectionQuery !== '') {
          const pageNo = parsePageNumberQuery(sectionQuery)
          const qLower = sectionQuery.toLowerCase()
          const matchedSlides = pptRes.slides.filter((s) =>
            (pageNo != null && s.index === pageNo)
            || s.title.toLowerCase().includes(qLower),
          )
          if (matchedSlides.length > 0) {
            const joined = matchedSlides.map(formatSlide).join('\n\n')
            const page = sliceWithOffset(joined, offset, maxChars)
            return {
              ok: true,
              fileName,
              ext,
              source,
              displayPath,
              bytes,
              sectionsCount: pptRes.slides.length,
              matchedSections: matchedSlides.length,
              ...page,
              toc,
              warnings: pptRes.warnings.slice(0, 10),
            }
          }
          const kw = searchParagraphsByKeywords(allFullText, sectionQuery)
          if (kw.matchedCount > 0) {
            const page = sliceWithOffset(kw.text, offset, maxChars)
            return {
              ok: true,
              fileName,
              ext,
              source,
              displayPath,
              bytes,
              sectionsCount: pptRes.slides.length,
              matchedSections: kw.matchedCount,
              ...page,
              toc,
              warnings: pptRes.warnings.slice(0, 10),
            }
          }
          return {
            ok: true,
            fileName,
            ext,
            source,
            displayPath,
            bytes,
            sectionsCount: pptRes.slides.length,
            matchedSections: 0,
            totalChars: 0,
            offset: 0,
            remainingChars: 0,
            truncated: false,
            toc,
            content: `未在幻灯片标题或正文中找到与「${sectionQuery}」匹配的内容，请参考上方页目录重试。`,
            warnings: pptRes.warnings.slice(0, 10),
          }
        }

        const page = sliceWithOffset(allFullText, offset, maxChars)
        return {
          ok: true,
          fileName,
          ext,
          source,
          displayPath,
          bytes,
          sectionsCount: pptRes.slides.length,
          matchedSections: pptRes.slides.length,
          ...page,
          toc,
          warnings: pptRes.warnings.slice(0, 10),
        }
      }

      // 4) PDF 文档（.pdf）
      if (ext === 'pdf') {
        const pdfRes = parsePdfFile(abs)
        if (!pdfRes.ok) return { ok: false, error: `解析 .pdf 失败：${pdfRes.error}` }
        const toc = pdfRes.pages.slice(0, 200).map((p) => ({
          index: p.page,
          level: 1,
          rawTitle: `第 ${p.page} 页`,
          title: `第 ${p.page} 页`,
          bodyChars: p.text.length,
        }))

        if (sectionQuery !== '') {
          const pageNo = parsePageNumberQuery(sectionQuery)
          if (pageNo != null) {
            const hit = pdfRes.pages.find((p) => p.page === pageNo)
            if (hit != null) {
              const singleText = hit.text !== '' ? `## 第 ${hit.page} 页\n\n${hit.text}` : `## 第 ${hit.page} 页\n\n（该页无可提取文本）`
              const page = sliceWithOffset(singleText, offset, maxChars)
              return {
                ok: true,
                fileName,
                ext,
                source,
                displayPath,
                bytes,
                sectionsCount: pdfRes.pageCount,
                matchedSections: 1,
                ...page,
                toc,
                warnings: pdfRes.warnings.slice(0, 10),
              }
            }
          }
          const kw = searchParagraphsByKeywords(pdfRes.text, sectionQuery)
          if (kw.matchedCount > 0) {
            const page = sliceWithOffset(kw.text, offset, maxChars)
            return {
              ok: true,
              fileName,
              ext,
              source,
              displayPath,
              bytes,
              sectionsCount: pdfRes.pageCount,
              matchedSections: kw.matchedCount,
              ...page,
              toc,
              warnings: pdfRes.warnings.slice(0, 10),
            }
          }
          return {
            ok: true,
            fileName,
            ext,
            source,
            displayPath,
            bytes,
            sectionsCount: pdfRes.pageCount,
            matchedSections: 0,
            totalChars: 0,
            offset: 0,
            remainingChars: 0,
            truncated: false,
            toc,
            content: `未在 PDF 页码或正文中找到与「${sectionQuery}」匹配的内容，请调整关键词或传页号（如 "1"）。`,
            warnings: pdfRes.warnings.slice(0, 10),
          }
        }

        const page = sliceWithOffset(pdfRes.text, offset, maxChars)
        return {
          ok: true,
          fileName,
          ext,
          source,
          displayPath,
          bytes,
          sectionsCount: pdfRes.pageCount,
          matchedSections: pdfRes.pageCount,
          ...page,
          toc,
          warnings: pdfRes.warnings.slice(0, 10),
        }
      }

      // 5) Excel 工作簿（.xlsx）
      if (ext === 'xlsx') {
        try {
          const wb = parseXlsxFile(abs)
          const sheets = wb.sheets.map((sh, idx) => ({
            index: idx + 1,
            name: sh.name,
            rows: sh.rows.length,
            cols: sh.maxCol >= 0 ? sh.maxCol + 1 : 0,
            merges: sh.merges.length,
          }))
          let selectedWb = wb
          if (sectionQuery !== '') {
            const qLower = sectionQuery.toLowerCase()
            const filtered = wb.sheets.filter((sh, idx) => {
              if (/^\d+$/.test(sectionQuery) && Number(sectionQuery) === idx + 1) return true
              return sh.name.toLowerCase() === qLower || sh.name.toLowerCase().includes(qLower)
            })
            if (filtered.length === 0) {
              return {
                ok: true,
                fileName,
                ext,
                source,
                displayPath,
                bytes,
                sheets,
                totalChars: 0,
                offset: 0,
                remainingChars: 0,
                truncated: false,
                content: `未找到匹配「${sectionQuery}」的工作表，请参考上方工作表清单重试。`,
              }
            }
            selectedWb = { ...wb, sheets: filtered }
          }
          const fullMd = renderXlsxForEdit(selectedWb, { maxChars: Math.max(offset + maxChars + 2000, 120000), maxRowsPerSheet: 200 })
          void renderXlsxToMarkdown
          const page = sliceWithOffset(fullMd, offset, maxChars)
          return {
            ok: true,
            fileName,
            ext,
            source,
            displayPath,
            bytes,
            sheets,
            ...page,
          }
        } catch (e) {
          return { ok: false, error: `解析 .xlsx 失败：${e instanceof Error ? e.message : String(e)}` }
        }
      }

      // 6) 纯文本 / Markdown / JSON / CSV
      if (ext === 'md' || ext === 'txt' || ext === 'json' || ext === 'csv') {
        if (bytes > 20 * 1024 * 1024) {
          return { ok: false, error: '文本附件体积超过 20MB 上限，请拆分后再读取' }
        }
        let rawText = ''
        try {
          rawText = readFileSync(abs, 'utf8').replace(/^\uFEFF/, '')
        } catch (e) {
          return { ok: false, error: `读取文本附件失败：${e instanceof Error ? e.message : String(e)}` }
        }

        if (ext === 'md') {
          const mdParsed = parseMarkdownFile(abs)
          if (mdParsed.ok) {
            const toc = mdParsed.parsed.sections.slice(0, 200).map((s) => ({
              index: s.i,
              level: s.level,
              rawTitle: s.rawTitle,
              title: s.title,
              bodyChars: s.bodyMd.length,
            }))
            if (sectionQuery !== '') {
              const matched = matchSectionsByQuery(mdParsed.parsed.sections, sectionQuery)
              if (matched.length > 0) {
                const joined = matched.map((s) => `${'#'.repeat(Math.max(1, Math.min(6, s.level)))} ${s.rawTitle}\n\n${s.bodyMd}`).join('\n\n')
                const page = sliceWithOffset(joined, offset, maxChars)
                return {
                  ok: true,
                  fileName,
                  ext,
                  source,
                  displayPath,
                  bytes,
                  sectionsCount: mdParsed.parsed.sections.length,
                  matchedSections: matched.length,
                  ...page,
                  toc,
                }
              }
              const kw = searchParagraphsByKeywords(rawText, sectionQuery)
              if (kw.matchedCount > 0) {
                const page = sliceWithOffset(kw.text, offset, maxChars)
                return {
                  ok: true,
                  fileName,
                  ext,
                  source,
                  displayPath,
                  bytes,
                  sectionsCount: mdParsed.parsed.sections.length,
                  matchedSections: kw.matchedCount,
                  ...page,
                  toc,
                }
              }
              return {
                ok: true,
                fileName,
                ext,
                source,
                displayPath,
                bytes,
                sectionsCount: mdParsed.parsed.sections.length,
                matchedSections: 0,
                totalChars: 0,
                offset: 0,
                remainingChars: 0,
                truncated: false,
                toc,
                content: `未在目录标题或正文中找到与「${sectionQuery}」匹配的内容，请参考上方目录清单调整 sectionQuery。`,
              }
            }
            const page = sliceWithOffset(rawText, offset, maxChars)
            return {
              ok: true,
              fileName,
              ext,
              source,
              displayPath,
              bytes,
              sectionsCount: mdParsed.parsed.sections.length,
              ...page,
              toc,
            }
          }
        }

        if (sectionQuery !== '') {
          const kw = searchParagraphsByKeywords(rawText, sectionQuery)
          if (kw.matchedCount > 0) {
            const page = sliceWithOffset(kw.text, offset, maxChars)
            return {
              ok: true,
              fileName,
              ext,
              source,
              displayPath,
              bytes,
              matchedSections: kw.matchedCount,
              ...page,
            }
          }
        }

        const page = sliceWithOffset(rawText, offset, maxChars)
        return {
          ok: true,
          fileName,
          ext,
          source,
          displayPath,
          bytes,
          ...page,
        }
      }

      // 7) 光栅图片（.png / .jpg / .jpeg / .webp / .gif）
      if (RASTER_IMAGE_EXTS.has(ext)) {
        let headBytes: Uint8Array
        try {
          headBytes = readFileHeadBytes(abs)
        } catch (e) {
          return { ok: false, error: `读取图片附件失败：${e instanceof Error ? e.message : String(e)}` }
        }
        const imageInfo = inspectRasterImageMeta(headBytes, bytes, ext)
        const mediaType = imageMediaTypeOf(fileName) ?? (ext === 'jpg' ? 'image/jpeg' : `image/${ext}` as ImageMediaType)
        const casted = await castImageAttachmentRef(deps, abs, fileName, mediaType, bytes, imageInfo)
        const warnings: string[] = []
        if (casted.warning != null) warnings.push(casted.warning)
        const dimText = imageInfo.width > 0 && imageInfo.height > 0
          ? `${imageInfo.width} × ${imageInfo.height} px`
          : '未知'
        const content = casted.image != null
          ? `图片格式：${imageInfo.format.toUpperCase()}，尺寸：${dimText}，体积：${bytes} B。原图已随工具结果附带，可直接看图分析。`
          : `图片格式：${imageInfo.format.toUpperCase()}，尺寸：${dimText}，体积：${bytes} B。${casted.warning ?? '当前环境无法直接加载原图图像块。'}`
        return {
          ok: true,
          fileName,
          ext,
          source,
          displayPath,
          bytes,
          totalChars: content.length,
          offset: 0,
          remainingChars: 0,
          truncated: false,
          imageInfo,
          ...(casted.image != null ? { image: casted.image } : {}),
          content,
          ...(warnings.length > 0 ? { warnings } : {}),
        }
      }

      // 8) SVG 矢量图（.svg）
      if (ext === 'svg') {
        if (bytes > MAX_SVG_READ_BYTES) {
          return { ok: false, error: 'SVG 文件体积超过 5MB 上限，无法按文本解析' }
        }
        let svgText = ''
        try {
          svgText = readFileSync(abs, 'utf8').replace(/^\uFEFF/, '')
        } catch (e) {
          return { ok: false, error: `读取 .svg 附件失败：${e instanceof Error ? e.message : String(e)}` }
        }
        const parsed = parseSvgReadableInfo(svgText, bytes)
        if (sectionQuery !== '') {
          const kw = searchParagraphsByKeywords(parsed.readableText, sectionQuery)
          if (kw.matchedCount > 0) {
            const page = sliceWithOffset(kw.text, offset, maxChars)
            return {
              ok: true,
              fileName,
              ext,
              source,
              displayPath,
              bytes,
              imageInfo: parsed.imageInfo,
              matchedSections: kw.matchedCount,
              ...page,
            }
          }
          return {
            ok: true,
            fileName,
            ext,
            source,
            displayPath,
            bytes,
            imageInfo: parsed.imageInfo,
            matchedSections: 0,
            totalChars: 0,
            offset: 0,
            remainingChars: 0,
            truncated: false,
            content: `未在 SVG 可读文本中找到与「${sectionQuery}」匹配的内容，请调整关键词或省略 sectionQuery 浏览全文。`,
          }
        }
        const page = sliceWithOffset(parsed.readableText, offset, maxChars)
        return {
          ok: true,
          fileName,
          ext,
          source,
          displayPath,
          bytes,
          imageInfo: parsed.imageInfo,
          ...page,
        }
      }

      return {
        ok: false,
        error: `暂不支持解析 .${ext || '未知'} 附件；当前支持 .docx / .doc / .xlsx / .pptx / .pdf / .md / .txt / .json / .csv / .png / .jpg / .jpeg / .webp / .gif / .svg`,
      }
    },
  })
}

/** Prompt 204 工具 11：受控导入已有方案建项目（强制 confirmed===true 才落盘） */
function buildImportProjectTool(deps: HostToolsDeps): ToolDefinition {
  return defineTool({
    name: 'solution_import_project',
    description: '基于用户上传的已有方案文档（.docx / .md / .txt）导入并创建新的方案项目。支持 scenario（默认，按所选场景匹配章节并将已匹配章节直接标为已完成）与 original（按原文档目录直接建树）两种模式。强制二次确认：首次调用省略 confirmed（或传 false）仅解析文档并返回导入预览摘要，绝不写盘；须先向用户展示建议项目名、识别章节数、自动匹配直标完成节点数、待生成节点数与未匹配摘要，获得明确同意后再传 confirmed=true 执行导入并返回打开项目动作。',
    parameters: {
      file: { type: 'string', required: true, description: '待导入的方案文档（.docx / .md / .txt，位于 home-im-uploads 或当前项目素材库）' },
      scenario: { type: 'string', description: '目标场景名称（mode=scenario 时必填，支持精确或唯一模糊匹配；mode=original 时可省略）' },
      name: { type: 'string', description: '新方案项目名称（省略时根据原文件名自动推导建议项目名）' },
      mode: { type: 'string', enum: ['scenario', 'original'], description: '导入模式：scenario（默认，按场景匹配）或 original（按原文档目录直接建树）' },
      includePrereqs: { type: 'boolean', description: '可选（mode=original 时生效，默认开启）：优先带入指定或自动匹配的场景前置环节，无场景时自动带入内置通用前置环节（不进正文合稿）；传 false 可关闭' },
      maxTreeDepth: { type: 'integer', description: '可选（mode=original 时生效）：目录树最大拆分深度（1–9，默认 4；传 9 表示全部层级展开）；超出深度的 5–9 级子标题自动无损折入对应上级节点正文' },
      confirmed: { type: 'boolean', description: '确认标志：仅当用户明确同意后传 true；未传或 false 时只返回待确认预览' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean', required: true },
          needsConfirmation: { type: 'boolean' },
          error: { type: 'string' },
          preview: { type: 'string' },
          scenarioCandidates: { type: 'array', items: scenarioCandidateSchema },
          mode: { type: 'string' },
          fileName: { type: 'string' },
          project: { type: 'string' },
          name: { type: 'string' },
          suggestedName: { type: 'string' },
          scenario: { type: 'string' },
          sectionsCount: { type: 'integer' },
          maxTreeDepth: { type: 'integer' },
          foldedSubheadingsCount: { type: 'integer' },
          matchedDoneNodes: { type: 'integer' },
          pendingNodes: { type: 'integer' },
          libMatchedSections: { type: 'integer' },
          prereqNodesCount: { type: 'integer' },
          prereqSource: { type: 'string' },
          unmatchedWithBodyCount: { type: 'integer' },
          unmatchedTitles: { type: 'array', items: { type: 'string' } },
          unmatchedSummary: { type: 'string' },
          totalNodes: { type: 'integer' },
          imagesCount: { type: 'integer' },
          commentsCount: { type: 'integer' },
          uiAction: uiActionSchema,
        },
      },
      presentationMeta: (_args, value) => (value.uiAction != null ? { uiAction: value.uiAction } : null),
      render: (_args, value) => {
        if (!value.ok) {
          const lines = [`无法导入方案建项目：${value.error ?? '未知错误'}`]
          if (value.scenarioCandidates != null && value.scenarioCandidates.length > 0) {
            lines.push('', '可选场景：')
            for (const s of value.scenarioCandidates) {
              lines.push(`- ${s.name}${s.defaultNodes > 0 ? `（默认 ${s.defaultNodes} 节）` : ''}`)
            }
          }
          return textBlock(lines.join('\n'))
        }
        if (value.needsConfirmation === true) {
          const lines = [
            `【待用户确认】${value.preview ?? ''}`,
            `- 来源文档：${value.fileName ?? ''}`,
            `- 建议项目名：${value.name ?? ''}`,
            `- 导入模式：${value.mode === 'original' ? `按原文档目录直接建树（目录拆至第 ${value.maxTreeDepth ?? 4} 级${(value.foldedSubheadingsCount ?? 0) > 0 ? `，已无损折入 ${value.foldedSubheadingsCount} 个深层子标题到上级正文` : ''}）` : `按场景匹配（${value.scenario ?? ''}）`}`,
            `- 识别章节数：${value.sectionsCount ?? 0}`,
            `- 自动匹配将直接标为已完成节点数：${value.matchedDoneNodes ?? 0}`,
            `- 待生成节点数：${value.pendingNodes ?? 0}`,
            ...(value.libMatchedSections != null ? [`- 命中同名节点库提示词章节数：${value.libMatchedSections}`] : []),
            ...((value.prereqNodesCount ?? 0) > 0 ? [`- 将带入前置环节节点数：${value.prereqNodesCount}${value.prereqSource ? `（来源：${value.prereqSource}）` : ''}`] : []),
            `- 未匹配章节处理：${value.unmatchedSummary ?? '无'}`,
            '',
            '请先向用户确认上述导入方案信息，获明确同意后再传 confirmed=true 执行建项目。',
          ]
          return textBlock(lines.join('\n'))
        }
        const lines = [
          `✓ 已导入方案并创建项目《${value.name ?? ''}》`,
          `- 导入模式：${value.mode === 'original' ? '按原文档目录直接建树' : `按场景匹配（${value.scenario ?? ''}）`}`,
          `- 识别章节数：${value.sectionsCount ?? 0}`,
          `- 已写入并标为完成节点：${value.matchedDoneNodes ?? 0} ｜ 待生成节点：${value.pendingNodes ?? 0}`,
          ...(value.mode === 'original' && (value.libMatchedSections ?? 0) > 0 ? [`- 已自动套用同名节点库提示词与元数据：${value.libMatchedSections} 节`] : []),
          ...((value.prereqNodesCount ?? 0) > 0 ? [`- 已带入前置环节节点：${value.prereqNodesCount} 项${value.prereqSource ? `（来源：${value.prereqSource}，不进正文合稿）` : '（不进正文合稿）'}`] : []),
          `- 项目总节点数：${value.totalNodes ?? 0}${value.imagesCount ? ` ｜ 提取图片：${value.imagesCount}` : ''}${value.commentsCount ? ` ｜ 导入批注：${value.commentsCount}` : ''}`,
        ]
        return textBlock(lines.join('\n'))
      },
    },
    isConcurrencySafe: () => false,
    execute: async (args, exec) => {
      assertNotScopedSubagent('solution_import_project', exec)
      const mode: 'scenario' | 'original' = args.mode === 'original' ? 'original' : 'scenario'

      const resolved = resolveWhitelistedAttachment(deps, args.file, undefined, agentCwdOf(exec))
      if (!resolved.ok) return { ok: false, error: resolved.error }
      const { abs, fileName, ext } = resolved.file
      if (ext !== 'docx' && ext !== 'md' && ext !== 'txt') {
        return {
          ok: false,
          error: `导入已有方案仅支持 .docx / .md / .txt（当前为 .${ext || '未知'}），.doc/.pdf 请先另存为 .docx`,
        }
      }

      let sc: Scenario | null = null
      if (mode === 'scenario') {
        const scRes = resolveScenarioByQuery(deps, args.scenario, false)
        if (!scRes.ok) {
          return {
            ok: false,
            error: scRes.error,
            scenarioCandidates: scRes.candidates,
          }
        }
        sc = scRes.scenario
      } else if (String(args.scenario ?? '').trim() !== '') {
        const scRes = resolveScenarioByQuery(deps, args.scenario, false)
        if (scRes.ok) sc = scRes.scenario
      }

      const includePrereqs = mode === 'original' && args.includePrereqs !== false
      const nodesDir = resolveNodesDir({
        scenario: sc,
        scenarioRoots: deps.scenarioRoots,
        dataRoot: deps.dataRoot,
        pluginNodesDir: join(resolvePluginRootFrom(import.meta.url), 'library', 'nodes'),
      })

      const rawName = String(args.name ?? '').trim() || suggestProjectName(fileName)
      const name = safeDialogName(rawName).slice(0, 80)
      if (name === '') return { ok: false, error: '项目名称不能为空或仅含非法字符' }
      const slug = scenarioSlug(name)
      if (slug === '') return { ok: false, error: '项目名称无法生成合法目录名，请改用中文或字母数字' }

      const baseDir = hostProjectBaseOf(deps)
      const dir = join(baseDir, slug)
      const existingProjects = listRegisteredProjects(deps)
      const nameDup = existingProjects.find((e) => e.name.trim().toLowerCase() === name.toLowerCase())
      if (nameDup != null || existsSync(boardFile(dir))) {
        return {
          ok: false,
          error: `已存在同名方案项目或目标目录已有方案：${name}（请更换项目名称 name 或直接打开已有项目）`,
        }
      }

      const tmpMedia = mkdtempSync(join(tmpdir(), 'dsh-import-proj-'))
      try {
        const parsedRes = ext === 'docx'
          ? await parseDocx({
            docxPath: abs,
            mediaDir: tmpMedia,
            mediaRel: '_源/媒体',
          })
          : parseMarkdownFile(abs)
        if (!parsedRes.ok) {
          return { ok: false, error: `解析方案文档失败：${parsedRes.error}` }
        }
        const parsed: ParsedImport = { ...parsedRes.parsed, fileName }
        if (parsed.sections.length === 0) {
          return { ok: false, error: '文档未识别到可导入的正文章节，请检查标题层级后重试' }
        }

        const effectivePrereqSc = includePrereqs
          ? (sc ?? resolveDefaultPrereqScenario({
            scenarioRoots: deps.scenarioRoots,
            sectionTitles: parsed.sections.map((s) => s.title),
            dirForBuild: dir,
            name,
            nodesDir,
          }).best?.scenario ?? null)
          : null
        const prereqSourceLabel = includePrereqs
          ? (effectivePrereqSc != null ? `场景「${effectivePrereqSc.name}」` : '内置通用前置环节')
          : ''

        if (args.confirmed !== true) {
          const summary = previewImportedProject({
            parsed,
            name,
            mode,
            scenario: sc,
            includePrereqs,
            prereqScenario: effectivePrereqSc,
            ...(mode === 'original' && args.maxTreeDepth !== undefined ? { maxTreeDepth: args.maxTreeDepth } : {}),
            dirForBuild: dir,
            nodesDir,
          })
          const depthPrefix = args.maxTreeDepth === undefined
            ? `目录默认拆至第 ${summary.maxTreeDepth ?? 4} 级`
            : `目录拆至第 ${summary.maxTreeDepth ?? 4} 级`
          const foldHint = mode === 'original' && (summary.foldedSubheadingsCount ?? 0) > 0
            ? `；${depthPrefix}，共有 ${summary.foldedSubheadingsCount} 个深层子标题已完整识别并无损折入对应上级节点正文（导出 Word 仍保留原层级）`
            : ''
          const libHint = mode === 'original'
            ? `，命中 ${summary.libMatchedSections} 节同名节点库提示词`
            : ''
          const prereqHint = (summary.prereqNodesCount ?? 0) > 0
            ? `，并带入前置环节 ${summary.prereqNodesCount} 项（${prereqSourceLabel}）`
            : ''
          const preview = mode === 'original'
            ? `将按原文档目录直接导入《${fileName}》并创建项目《${summary.name}》（共识别 ${summary.sectionsCount} 节，直接标为已完成 ${summary.matchedDoneNodes} 节，待生成 ${summary.pendingNodes} 节${libHint}${prereqHint}${foldHint}）`
            : `将按场景《${summary.scenario}》导入《${fileName}》并创建项目《${summary.name}》（识别 ${summary.sectionsCount} 节，自动匹配直标已完成 ${summary.matchedDoneNodes} 节，待生成 ${summary.pendingNodes} 节）`
          return {
            ok: true,
            needsConfirmation: true,
            mode,
            fileName,
            project: dir,
            name: summary.name,
            suggestedName: summary.suggestedName,
            scenario: summary.scenario,
            sectionsCount: summary.sectionsCount,
            ...(summary.maxTreeDepth != null ? { maxTreeDepth: summary.maxTreeDepth } : {}),
            ...(summary.foldedSubheadingsCount != null ? { foldedSubheadingsCount: summary.foldedSubheadingsCount } : {}),
            matchedDoneNodes: summary.matchedDoneNodes,
            pendingNodes: summary.pendingNodes,
            libMatchedSections: summary.libMatchedSections,
            ...(summary.prereqNodesCount != null && summary.prereqNodesCount > 0 ? { prereqNodesCount: summary.prereqNodesCount, prereqSource: prereqSourceLabel } : {}),
            unmatchedWithBodyCount: summary.unmatchedWithBodyCount,
            unmatchedTitles: summary.unmatchedTitles,
            unmatchedSummary: summary.unmatchedSummary,
            preview,
          }
        }

        const created = await executeImportCreateProject({
          dir,
          baseDir,
          name,
          parsed,
          mode,
          scenario: sc,
          includePrereqs,
          prereqScenario: effectivePrereqSc,
          ...(mode === 'original' && args.maxTreeDepth !== undefined ? { maxTreeDepth: args.maxTreeDepth } : {}),
          nodesDir,
          mediaSourceDir: ext === 'docx' ? tmpMedia : undefined,
          originalFilePath: abs,
          originalFileName: fileName,
          importComments: true,
          actor: 'chat:tool-import-project',
          rememberProject: (d, n) => rememberProject(deps.stateDir, d, n),
          workspaces: deps.workspaces,
          cloudDaemon: deps.cloudDaemon,
        })
        if (!created.ok) {
          return { ok: false, error: created.error }
        }

        const uiAction: ChatUiAction = {
          kind: 'open_project',
          label: `打开项目「${name}」`,
          project: dir,
          name,
        }
        return {
          ok: true,
          needsConfirmation: false,
          mode,
          fileName,
          project: dir,
          name,
          scenario: created.scenario,
          sectionsCount: parsed.sections.length,
          matchedDoneNodes: created.stats.doneTasks,
          pendingNodes: created.stats.plannedTasks,
          libMatchedSections: created.stats.libMatchedTasks,
          ...(created.stats.prereqNodes > 0 ? { prereqNodesCount: created.stats.prereqNodes, prereqSource: prereqSourceLabel } : {}),
          unmatchedWithBodyCount: created.unmatchedWithBody,
          totalNodes: created.totalNodes,
          imagesCount: created.stats.images,
          commentsCount: created.stats.commentsCount,
          uiAction,
        }
      } finally {
        try { rmSync(tmpMedia, { recursive: true, force: true }) } catch { /* 临时目录清理失败忽略 */ }
      }
    },
  })
}

const MAX_EDIT_UNIT_BYTES = 8 * 1024 * 1024

interface PatchEditSpec {
  target: string
  replacement: string
  replaceAll?: boolean
}

function findMatchIndices(haystack: string, needle: string, cap = 5): { count: number; indices: number[] } {
  if (needle === '') return { count: 0, indices: [] }
  let count = 0
  const indices: number[] = []
  let pos = 0
  while (pos <= haystack.length) {
    const idx = haystack.indexOf(needle, pos)
    if (idx < 0) break
    count += 1
    if (indices.length < cap) indices.push(idx)
    pos = idx + needle.length
  }
  return { count, indices }
}

function formatSnippet(text: string, maxLen = 40): string {
  const oneLine = text.replace(/\r?\n/g, '↵')
  return oneLine.length > maxLen ? oneLine.slice(0, maxLen) + '…' : oneLine
}

function formatMatchContextHints(text: string, indices: readonly number[], needleLen: number): string {
  const parts: string[] = []
  for (let i = 0; i < Math.min(indices.length, 3); i += 1) {
    const idx = indices[i]
    const start = Math.max(0, idx - 18)
    const end = Math.min(text.length, idx + needleLen + 18)
    const prefix = start > 0 ? '…' : ''
    const suffix = end < text.length ? '…' : ''
    parts.push(`#${i + 1}「${prefix}${text.slice(start, end).replace(/\r?\n/g, '↵')}${suffix}」`)
  }
  return parts.join('；')
}

function buildEditUnitTool(deps: HostToolsDeps): ToolDefinition {
  return defineTool({
    name: 'solution_edit_unit',
    description: '直接精准编辑或更新指定方案节点的正文并自动建立版本快照。当用户明确要求修改、替换、删改、清理某节点正文时，先调用 solution_read_unit 读取原文，再直接调用本工具落盘修改（优先使用 mode="patch" 局部精准替换以保留既有表格与未改动段落），不要再把修改稿塞进 solution_add_unit_note 让用户手工粘贴；仅当记录待讨论备忘或背景资料、不改正文时才使用 solution_add_unit_note。落盘前自动备份改前基线版本并归档新版本、把已确认节点转为待确认，同时自动重算 Markdown 表格公式并通知工作台实时刷新与云端同步。',
    parameters: {
      project: { type: 'string', description: '可选：目标项目路径标识或唯一项目名称；省略时自动按当前会话所在项目目录匹配' },
      unit: { type: 'string', required: true, description: '目标节点 unitId、章节编号（如 "4.4.3"）或节点标题' },
      mode: {
        type: 'string',
        enum: ['patch', 'replace', 'append'],
        description: "可选：编辑模式，默认 'patch'（按 edits 精准局部替换，推荐）；'replace' 为整篇替换；'append' 为空行拼接追加到正文末尾",
      },
      edits: {
        type: 'array',
        description: "mode='patch' 时必填：1–30 条顺序执行的精准局部替换；replaceAll 不为 true 时要求 target 在当前正文中精确唯一命中 1 次",
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            target: { type: 'string', required: true, description: '要查找替换的原文本片段（非空，精确匹配）' },
            replacement: { type: 'string', required: true, description: '替换后的新文本片段（允许空字符串表示删除）' },
            replaceAll: { type: 'boolean', description: '可选：为 true 时替换全部命中项（仍要求至少命中 1 次）；默认 false' },
          },
        },
      },
      content: { type: 'string', description: "mode='replace' 或 mode='append' 时必填的新正文内容（非空，<= 8MB）" },
      note: { type: 'string', description: "可选：本次修改说明，写入版本历史备注（默认 'AI 对话修订'，自动截断到 120 字）" },
      dryRun: { type: 'boolean', description: '可选：为 true 时仅执行校验、公式重算预览与增删字数统计，不落盘、不改板子（默认 false）' },
      allowLargeShrink: {
        type: 'boolean',
        description: '可选：安全防呆开关；原正文 > 500 字且新正文低于原正文 30% 时默认拦截，确需整篇精简时显式传 true（默认 false）',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean', required: true },
          error: { type: 'string' },
          projectCandidates: { type: 'array', items: projectCandidateSchema },
          unitCandidates: { type: 'array', items: unitCandidateSchema },
          dryRun: { type: 'boolean' },
          unchanged: { type: 'boolean' },
          project: { type: 'string' },
          name: { type: 'string' },
          unitId: { type: 'string' },
          headingNum: { type: 'string' },
          title: { type: 'string' },
          fromVersion: { type: 'integer' },
          toVersion: { type: 'integer' },
          beforeChars: { type: 'integer' },
          afterChars: { type: 'integer' },
          deltaChars: { type: 'integer' },
          appliedEdits: { type: 'integer' },
          wasConfirmed: { type: 'boolean' },
          confirmed: { type: 'boolean' },
          formulaFixed: { type: 'integer' },
          uiAction: uiActionSchema,
        },
      },
      presentationMeta: (_args, value) => (value.uiAction != null ? { uiAction: value.uiAction } : null),
      render: (_args, value) => {
        if (!value.ok) {
          const lines = [`修订节点正文失败：${value.error ?? '未知错误'}`]
          if (value.projectCandidates != null && value.projectCandidates.length > 0) {
            lines.push('', '可选项目：')
            for (const c of value.projectCandidates) lines.push(`- ${c.name} | ${c.project}`)
          }
          if (value.unitCandidates != null && value.unitCandidates.length > 0) {
            lines.push('', '可选节点：')
            for (const u of value.unitCandidates) lines.push(formatUnitCandidateLine(u))
          }
          return textBlock(lines.join('\n'))
        }
        const label = `${value.headingNum != null && value.headingNum !== '' ? value.headingNum + ' ' : ''}${value.title ?? ''}（${value.unitId ?? ''}）`
        const delta = value.deltaChars ?? 0
        const deltaTxt = delta >= 0 ? `+${delta}` : String(delta)
        const formulaTxt = (value.formulaFixed ?? 0) > 0 ? `，自动重算表格公式 ${value.formulaFixed} 处` : ''
        if (value.dryRun === true) {
          return textBlock(
            `[预演未落盘] 节点「${label}」校验通过：预计 v${value.fromVersion ?? 0} → v${value.toVersion ?? 0}，`
            + `字数 ${value.beforeChars ?? 0} → ${value.afterChars ?? 0}（${deltaTxt} 字，应用 ${value.appliedEdits ?? 0} 处修改${formulaTxt}）`
            + `${value.unchanged === true ? '（内容无变化）' : ''}。`,
          )
        }
        if (value.unchanged === true) {
          return textBlock(
            `节点「${label}」正文内容未发生变化（保持 v${value.toVersion ?? 0}，${value.afterChars ?? 0} 字）。`,
          )
        }
        const confirmTxt = value.wasConfirmed === true ? '，已由「已确认」转为「待确认」供红线对比审阅' : '（当前状态：待确认）'
        return textBlock(
          `已修订节点「${label}」正文：v${value.fromVersion ?? 0} → v${value.toVersion ?? 0}，`
          + `字数 ${value.beforeChars ?? 0} → ${value.afterChars ?? 0}（${deltaTxt} 字，应用 ${value.appliedEdits ?? 0} 处修改${formulaTxt}）${confirmTxt}。`,
        )
      },
    },
    isConcurrencySafe: () => false,
    execute: async (args, exec) => {
      assertNotScopedSubagent('solution_edit_unit', exec)

      const modeRaw = args.mode == null ? 'patch' : String(args.mode).trim()
      if (modeRaw !== 'patch' && modeRaw !== 'replace' && modeRaw !== 'append') {
        return { ok: false, error: `不支持的 mode 参数：${modeRaw}（仅支持 patch / replace / append）` }
      }
      const mode: 'patch' | 'replace' | 'append' = modeRaw
      const dryRun = args.dryRun === true
      const allowLargeShrink = args.allowLargeShrink === true
      const noteRaw = typeof args.note === 'string' ? args.note.trim() : ''
      const versionNote = (noteRaw !== '' ? noteRaw : 'AI 对话修订').slice(0, 120)

      let patchEdits: PatchEditSpec[] = []
      let inputContent = ''
      if (mode === 'patch') {
        if (!Array.isArray(args.edits) || args.edits.length === 0) {
          return { ok: false, error: "mode='patch' 时必须提供 1–30 条 edits 局部替换规则" }
        }
        if (args.edits.length > 30) {
          return { ok: false, error: `edits 条数超限：当前 ${args.edits.length} 条，单次最多支持 30 条` }
        }
        for (let i = 0; i < args.edits.length; i += 1) {
          const rawItem = args.edits[i] as Record<string, unknown> | null | undefined
          if (rawItem == null || typeof rawItem !== 'object' || Array.isArray(rawItem)) {
            return { ok: false, error: `edits[${i}]（第 ${i + 1} 条）不是合法对象` }
          }
          if (typeof rawItem.target !== 'string' || rawItem.target.length === 0) {
            return { ok: false, error: `edits[${i}]（第 ${i + 1} 条）的 target 不能为空` }
          }
          if (typeof rawItem.replacement !== 'string') {
            return { ok: false, error: `edits[${i}]（第 ${i + 1} 条）的 replacement 必须为字符串` }
          }
          patchEdits.push({
            target: rawItem.target,
            replacement: rawItem.replacement,
            replaceAll: rawItem.replaceAll === true,
          })
        }
      } else {
        if (typeof args.content !== 'string' || args.content.trim() === '') {
          return { ok: false, error: `mode='${mode}' 时必须提供非空的 content 正文` }
        }
        const contentBytes = Buffer.byteLength(args.content, 'utf8')
        if (contentBytes > MAX_EDIT_UNIT_BYTES) {
          return { ok: false, error: `正文超长：${contentBytes} 字节，上限 8MB` }
        }
        inputContent = args.content
      }

      const resolvedProj = resolveRegisteredProject(deps, args.project, agentCwdOf(exec))
      if (!resolvedProj.ok) {
        return {
          ok: false,
          error: resolvedProj.error,
          projectCandidates: resolvedProj.candidates,
        }
      }
      const projectDir = resolvedProj.entry.dir
      const projectName = resolvedProj.entry.name

      const lockedRes = await withLock(projectDir, () => {
        let loaded
        try {
          loaded = load(projectDir)
        } catch (e) {
          return { ok: false as const, error: '读取项目板失败：' + (e instanceof Error ? e.message : String(e)) }
        }
        if (loaded.errors.length > 0) {
          return { ok: false as const, error: '项目板校验未通过，无法写入：' + loaded.errors.slice(0, 3).join('；') }
        }

        const unitQuery = String(args.unit ?? '').trim()
        const resolvedUnit = resolveUnitInBoard(loaded.board, unitQuery)
        if (!resolvedUnit.ok) {
          const matchedModule = loaded.board.nodes.find((n) =>
            n.type !== 'task' && (n.id.toLowerCase() === unitQuery.toLowerCase() || n.title.trim().toLowerCase() === unitQuery.toLowerCase()),
          )
          if (matchedModule != null) {
            return {
              ok: false as const,
              error: `「${matchedModule.title}（${matchedModule.id}）」是章节目录（module），没有独立正文文件，请指定具体子节点`,
              unitCandidates: resolvedUnit.candidates,
            }
          }
          return {
            ok: false as const,
            error: resolvedUnit.error,
            unitCandidates: resolvedUnit.candidates,
          }
        }

        const node = resolvedUnit.unit
        if (node.type !== 'task') {
          return { ok: false as const, error: `模块没有正文版本，无法编辑：${node.id}` }
        }
        if (isFormUnit(node)) {
          return {
            ok: false as const,
            error: `节点「${node.title}（${node.id}）」是表单节点，不能用 solution_edit_unit 修改正文，请改用 solution_project_action(action='fill_form')`,
          }
        }
        if (node.status === 'doing') {
          return {
            ok: false as const,
            error: `节点「${node.title}（${node.id}）」正在生成中，拒绝并发写入，请等生成结算后再修改`,
          }
        }
        if (!isSafeVersionId(node.id)) {
          return { ok: false as const, error: '节点 id 含路径分隔符或非法字符，不能建立版本：' + node.id }
        }
        const outAbs = outputAbs(projectDir, node.output)
        if (outAbs === '') {
          return { ok: false as const, error: '节点未声明合法产物路径（output）或路径越界，无处保存' }
        }

        const hadPrev = existsSync(outAbs)
        let prevBuf: Buffer | null = null
        if (hadPrev) {
          try {
            prevBuf = readFileSync(outAbs)
          } catch (e) {
            return { ok: false as const, error: '读取原节点正文失败：' + (e instanceof Error ? e.message : String(e)) }
          }
        }
        const beforeText = prevBuf != null ? prevBuf.toString('utf8') : ''
        const beforeChars = beforeText.length

        let nextRaw = beforeText
        let appliedEdits = 0
        if (mode === 'patch') {
          for (let i = 0; i < patchEdits.length; i += 1) {
            const ed = patchEdits[i]
            const found = findMatchIndices(nextRaw, ed.target)
            if (found.count === 0) {
              const hint = beforeText.trim() === ''
                ? '当前节点尚无正文，请改用 mode="replace" 首次写入正文。'
                : '请先调用 solution_read_unit 核对原文精确字符与换行后再试。'
              return {
                ok: false as const,
                error: `edits[${i}]（第 ${i + 1} 条）未命中目标片段（命中 0 次），已中止且未写盘。target=「${formatSnippet(ed.target)}」。${hint}`,
              }
            }
            if (ed.replaceAll !== true && found.count > 1) {
              const ctx = formatMatchContextHints(nextRaw, found.indices, ed.target.length)
              return {
                ok: false as const,
                error: `edits[${i}]（第 ${i + 1} 条）命中 ${found.count} 次（默认要求唯一命中 1 次），已中止且未写盘。请补充前后上下文以唯一限定，或显式传 replaceAll=true。命中位置：${ctx}`,
              }
            }
            if (ed.replaceAll === true) {
              nextRaw = nextRaw.split(ed.target).join(ed.replacement)
              appliedEdits += found.count
            } else {
              const idx = found.indices[0]
              nextRaw = nextRaw.slice(0, idx) + ed.replacement + nextRaw.slice(idx + ed.target.length)
              appliedEdits += 1
            }
          }
        } else if (mode === 'replace') {
          nextRaw = inputContent
          appliedEdits = 1
        } else {
          nextRaw = beforeText.trim() === ''
            ? inputContent
            : `${beforeText.replace(/\r?\n+$/, '')}\n\n${inputContent.replace(/^\r?\n+/, '')}`
          appliedEdits = 1
        }

        const recalc = recalculateMarkdownTables(nextRaw)
        const nextText = recalc.text
        const formulaFixed = recalc.cellsFixed
        if (nextText.trim() === '') {
          return { ok: false as const, error: '修改后的正文为空，拒绝保存' }
        }
        const nextBytes = Buffer.byteLength(nextText, 'utf8')
        if (nextBytes > MAX_EDIT_UNIT_BYTES) {
          return { ok: false as const, error: `修改后的正文超长：${nextBytes} 字节，上限 8MB` }
        }

        const afterChars = nextText.length
        const deltaChars = afterChars - beforeChars
        if (!allowLargeShrink && beforeChars > 500 && afterChars < beforeChars * 0.3) {
          return {
            ok: false as const,
            error: '本次改动将使正文大幅缩减超过 70%，疑似漏写或误删；若确需整篇精简，请先核对后传 allowLargeShrink=true 或改用 mode=patch 局部修改',
          }
        }

        const nums = headingNumbersOf(loaded.board)
        const hNum = headingNumOf(nums, node.id)
        const wasConfirmed = node.confirmed === true
        const existingVer = listVersions(projectDir, node.id).current

        if (dryRun) {
          const unchanged = hadPrev && nextText === beforeText
          const fromVersion = existingVer > 0 ? existingVer : (hadPrev ? 1 : 0)
          const toVersion = unchanged ? fromVersion : fromVersion + 1
          return {
            ok: true as const,
            dryRun: true,
            unchanged,
            project: projectDir,
            name: projectName,
            unitId: node.id,
            ...(hNum !== '' ? { headingNum: hNum } : {}),
            title: node.title,
            fromVersion,
            toVersion,
            beforeChars,
            afterChars,
            deltaChars,
            appliedEdits,
            wasConfirmed,
            confirmed: wasConfirmed,
            formulaFixed,
          }
        }

        const rollbackArtifact = (): void => {
          try {
            if (hadPrev && prevBuf != null) writeFileAtomic(outAbs, prevBuf)
            else if (!hadPrev && existsSync(outAbs)) rmSync(outAbs, { force: true })
          } catch { /* 尽力回滚 */ }
        }

        let first = null
        if (hadPrev) {
          first = ensureFirstVersion(projectDir, node)
          if (first != null && !first.ok) {
            return { ok: false as const, error: '备份改前基线版本失败：' + String(first.error) }
          }
        }
        const fromVersion = first?.ok ? first.n : (existingVer > 0 ? existingVer : (node.outputVersion?.n ?? 0))

        try {
          mkdirSync(dirname(outAbs), { recursive: true })
          writeFileAtomic(outAbs, nextText, 'utf8')
        } catch (e) {
          rollbackArtifact()
          return { ok: false as const, error: '写入节点正文失败：' + (e instanceof Error ? e.message : String(e)) }
        }

        const arch = archiveVersion(projectDir, node, 'manual', node.attempts ?? 0, { note: versionNote })
        if (!arch.ok) {
          rollbackArtifact()
          return { ok: false as const, error: '归档新版本失败，已回滚原文件：' + String(arch.error) }
        }

        const at = new Date().toISOString()
        const statusTransitioned = node.status === 'planned' || node.status === 'blocked'
        if (statusTransitioned) {
          node.status = 'done'
          node.phase = undefined
          node.owner = null
          node.lease = null
          node.lastReject = null
          node.evidence = Array.isArray(node.evidence) ? node.evidence : []
          node.evidence.push({ check: 'file', path: node.output ?? '', ok: true, at, note: 'manual · ' + String(nextBytes) + 'B' })
        }

        if (!arch.unchanged || statusTransitioned || first?.ok === true) {
          node.updatedAt = at
          try {
            save(projectDir, loaded.board, { actor: 'chat:tool-edit' })
          } catch (e) {
            rollbackArtifact()
            return { ok: false as const, error: '保存项目板失败，已回滚原文件：' + (e instanceof Error ? e.message : String(e)) }
          }
        }

        appendEvent(projectDir, {
          kind: 'unit_version',
          id: node.id,
          n: arch.n,
          outcome: 'manual',
          unchanged: arch.unchanged,
          via: 'host-tool',
        })

        const uiAction: ChatUiAction = {
          kind: 'open_unit',
          label: '定位到 ' + (hNum !== '' ? hNum + ' ' : '') + node.title + ' 查看修改 →',
          project: projectDir,
          name: projectName,
          unitId: node.id,
        }

        return {
          ok: true as const,
          dryRun: false,
          unchanged: arch.unchanged,
          project: projectDir,
          name: projectName,
          unitId: node.id,
          ...(hNum !== '' ? { headingNum: hNum } : {}),
          title: node.title,
          fromVersion,
          toVersion: arch.n,
          beforeChars,
          afterChars,
          deltaChars,
          appliedEdits,
          wasConfirmed,
          confirmed: node.confirmed === true,
          formulaFixed,
          uiAction,
        }
      })

      if (!lockedRes.ok || lockedRes.dryRun) {
        return lockedRes
      }

      invalidateStateSnapshot(projectDir)
      emitImEvent(projectDir, {
        type: 'thread_updated',
        threadId: 'unit:' + lockedRes.unitId,
        unitId: lockedRes.unitId,
        boardChanged: true,
      })
      try {
        deps.cloudDaemon?.notifyLocalProjectWrite(projectDir)
      } catch { /* 云同步通知失败不影响本地写入结果 */ }

      return lockedRes
    },
  })
}

/** Prompt 266 工具 13：纯 TS 外科式原位保真编辑 .xlsx 表格（支持 dryRun、跨表公式重算、版本备份归档与云同步） */
function buildEditXlsxTool(deps: HostToolsDeps): ToolDefinition {
  const xlsxOpSchema = {
    type: 'object',
    additionalProperties: true,
    properties: {
      op: {
        type: 'string',
        required: true,
        enum: ['set_cell', 'set_range', 'insert_rows', 'delete_rows', 'rename_sheet', 'add_sheet'],
      },
      sheet: { type: 'string' },
      cell: { type: 'string' },
      value: { type: 'json' },
      formula: { type: 'string' },
      preserveStyle: { type: 'boolean' },
      startCell: { type: 'string' },
      values: { type: 'array', items: { type: 'array', items: { type: 'json' } } },
      atRow: { type: 'integer' },
      startRow: { type: 'integer' },
      count: { type: 'integer' },
      rows: { type: 'array', items: { type: 'array', items: { type: 'json' } } },
      copyStyleFromRow: { type: 'integer' },
      newName: { type: 'string' },
      name: { type: 'string' },
    },
  } as const

  return defineTool({
    name: 'solution_edit_xlsx',
    description: '纯 TS 外科式原位保真编辑方案项目中的 .xlsx 表格（100% 纯 TS，无损保留原样式/主题/图表/列宽/行高/合并区，自动重算同表与跨表公式并写入 fullCalcOnLoad="1"）。支持 set_cell / set_range / insert_rows / delete_rows / rename_sheet / add_sheet 六种原子操作；支持 dryRun=true 先预览逐格变更再落盘；若目标为项目板节点产物，落盘前自动备份基线版本、归档新版本、取消已确认、刷新预解析侧车并触发云同步。',
    parameters: {
      project: { type: 'string', description: '可选：目标方案项目名称或路径标识（省略时按当前会话目录自动匹配）' },
      unit: { type: 'string', description: '可选（与 file 二选一）：目标 .xlsx 节点的 unitId、章节编号或标题' },
      file: { type: 'string', description: '可选（与 unit 二选一）：项目内 _源/... 或 成果/... 相对路径（仅限 .xlsx，严禁越界）' },
      operations: {
        type: 'array',
        required: true,
        items: xlsxOpSchema,
        description: '必填：原子编辑操作数组（1–500 条），每项含 op 字段（set_cell / set_range / insert_rows / delete_rows / rename_sheet / add_sheet）',
      },
      dryRun: { type: 'boolean', description: '可选：默认 false；为 true 时仅校验与重算公式并返回逐格前后值 diff，绝不落盘' },
      note: { type: 'string', description: '可选：版本历史备注，默认 "AI 修订 Excel"' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean', required: true },
          error: { type: 'string' },
          projectCandidates: { type: 'array', items: projectCandidateSchema },
          unitCandidates: { type: 'array', items: unitCandidateSchema },
          project: { type: 'string' },
          unitId: { type: 'string' },
          title: { type: 'string' },
          fileRel: { type: 'string' },
          dryRun: { type: 'boolean' },
          modifiedSheets: { type: 'array', items: { type: 'string' } },
          changedCells: { type: 'integer' },
          recalculatedFormulas: { type: 'integer' },
          version: { type: 'integer' },
          previousVersion: { type: 'integer' },
          diffs: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                sheet: { type: 'string', required: true },
                cell: { type: 'string', required: true },
                before: { type: 'string', required: true },
                after: { type: 'string', required: true },
                beforeFormula: { type: 'string' },
                afterFormula: { type: 'string' },
              },
            },
          },
          warnings: { type: 'array', items: { type: 'string' } },
          uiAction: uiActionSchema,
        },
      },
      render: (_args, value) => {
        if (!value.ok) {
          const lines = [`编辑 Excel 失败：${value.error ?? '未知错误'}`]
          if (value.projectCandidates != null && value.projectCandidates.length > 0) {
            lines.push('', '可选项目：')
            for (const c of value.projectCandidates) lines.push(`- ${c.name} | ${c.project}`)
          }
          if (value.unitCandidates != null && value.unitCandidates.length > 0) {
            lines.push('', '可选节点：')
            for (const u of value.unitCandidates) lines.push(formatUnitCandidateLine(u))
          }
          return textBlock(lines.join('\n'))
        }
        const tag = value.dryRun === true ? '（预演 dryRun，未落盘）' : '（已原位落盘）'
        const lines: string[] = [
          `# Excel 编辑完成${tag}`,
          `- 文件：${value.fileRel ?? ''}${value.unitId ? `（节点 ${value.unitId}${value.title ? ` · ${value.title}` : ''}）` : ''}`,
          `- 涉及工作表：${(value.modifiedSheets ?? []).join('、') || '无'} ｜ 变更单元格：${value.changedCells ?? 0} 处 ｜ 重算公式：${value.recalculatedFormulas ?? 0} 个`,
        ]
        if (value.version != null && value.version > 0) {
          lines.push(`- 版本归档：v${value.previousVersion ?? 0} → v${value.version}`)
        }
        const diffs = value.diffs ?? []
        if (diffs.length > 0) {
          lines.push('', `## 逐格变更对比（前 ${Math.min(diffs.length, 40)} 条）`)
          for (const d of diffs.slice(0, 40)) {
            const bPart = d.beforeFormula ? `${d.before} [=${d.beforeFormula}]` : (d.before || '（空）')
            const aPart = d.afterFormula ? `${d.after} [=${d.afterFormula}]` : (d.after || '（空）')
            lines.push(`- ${d.sheet}!${d.cell}：${bPart} → ${aPart}`)
          }
          if (diffs.length > 40) lines.push(`- … 其余 ${diffs.length - 40} 条已省略`)
        }
        const warns = value.warnings ?? []
        if (warns.length > 0) {
          lines.push('', '## 提示')
          for (const w of warns.slice(0, 8)) lines.push(`- ${w}`)
        }
        return textBlock(lines.join('\n'))
      },
    },
    isConcurrencySafe: () => false,
    execute: async (args, exec) => {
      assertNotScopedSubagent('solution_edit_xlsx', exec)
      const resolvedProj = resolveRegisteredProject(deps, args.project, agentCwdOf(exec))
      if (!resolvedProj.ok) {
        return {
          ok: false,
          error: resolvedProj.error,
          projectCandidates: resolvedProj.candidates,
        }
      }
      const projectDir = resolvedProj.entry.dir
      const unitQuery = String(args.unit ?? '').trim()
      const fileQuery = String(args.file ?? '').trim()
      if (unitQuery === '' && fileQuery === '') {
        return { ok: false, error: '请提供 unit（目标 .xlsx 节点）或 file（项目内 _源/... 或 成果/... 相对路径）' }
      }
      if (!Array.isArray(args.operations) || args.operations.length === 0) {
        return { ok: false, error: 'operations 必须为非空数组（1–500 条操作）' }
      }
      const ops = args.operations as unknown as XlsxEditOp[]
      const dryRun = args.dryRun === true
      const note = String(args.note ?? '').trim() || 'AI 修订 Excel'

      let loaded
      try {
        loaded = load(projectDir)
      } catch (e) {
        return { ok: false, error: '读取项目板失败：' + (e instanceof Error ? e.message : String(e)) }
      }
      const board = loaded.board
      const nums = headingNumbersOf(board)

      let targetNode: Unit | null = null
      let targetAbs = ''
      let targetRel = ''

      if (unitQuery !== '') {
        const hit = resolveNodeOrModuleInBoard(board, unitQuery, nums)
        if (!hit.ok) {
          return { ok: false, error: hit.error, unitCandidates: hit.candidates }
        }
        if (hit.node.type === 'module') {
          return { ok: false, error: `「${hit.node.title}」是章节目录而非 .xlsx 任务节点，请指定具体的表格节点` }
        }
        targetNode = hit.node
        const rel = String(hit.node.output ?? '').trim().replace(/\\/g, '/')
        if (rel === '' || !rel.toLowerCase().endsWith('.xlsx')) {
          return { ok: false, error: `节点「${hit.node.title}（${hit.node.id}）」的产物（${rel || '空'}）不是 .xlsx 文件` }
        }
        const abs = outputAbs(projectDir, rel)
        if (abs === '' || !existsSync(abs)) {
          return { ok: false, error: `节点产物文件不存在：${rel}` }
        }
        if (!isStrictlyWithinDir(projectDir, abs)) {
          return { ok: false, error: '节点产物路径越界，已拒绝编辑' }
        }
        targetAbs = abs
        targetRel = rel
      } else {
        if (fileQuery.startsWith('\\\\') || fileQuery.startsWith('//') || hasPathTraversalToken(fileQuery)) {
          return { ok: false, error: '文件路径包含非法穿越或 UNC 前缀，已拒绝访问' }
        }
        if (isAbsolute(fileQuery) || /^[A-Za-z]:[\\/]/.test(fileQuery)) {
          return { ok: false, error: 'file 参数仅支持项目内 _源/... 或 成果/... 相对路径' }
        }
        const normRel = fileQuery.replace(/\\/g, '/').replace(/^\.\//, '')
        if (!normRel.toLowerCase().endsWith('.xlsx')) {
          return { ok: false, error: `solution_edit_xlsx 仅支持编辑 .xlsx 文件：${normRel}` }
        }
        const topSeg = normRel.split('/')[0] ?? ''
        if (topSeg !== '_源' && topSeg !== '成果') {
          return { ok: false, error: 'file 参数仅允许编辑项目内 _源/ 或 成果/ 目录下的 .xlsx 文件' }
        }
        const allowedRoot = resolvePath(join(projectDir, topSeg))
        const abs = resolvePath(join(projectDir, normRel))
        if (!isStrictlyWithinDir(allowedRoot, abs) || !existsSync(abs)) {
          return { ok: false, error: `目标 .xlsx 文件不存在或不在允许目录内：${normRel}` }
        }
        targetAbs = abs
        targetRel = normRel
        // 若该文件正好是项目板某个节点的产物，一并关联以执行版本归档
        const normKey = normRel.toLowerCase()
        targetNode = board.nodes.find((n) => String(n.output ?? '').trim().replace(/\\/g, '/').toLowerCase() === normKey) ?? null
      }

      if (dryRun) {
        try {
          const res = editXlsxFile(targetAbs, ops, { dryRun: true })
          return {
            ok: true,
            project: projectDir,
            ...(targetNode != null ? { unitId: targetNode.id, title: targetNode.title } : {}),
            fileRel: targetRel,
            dryRun: true,
            modifiedSheets: res.modifiedSheets,
            changedCells: res.changedCells,
            recalculatedFormulas: res.recalculatedFormulas,
            diffs: res.diffs,
            warnings: res.warnings,
          }
        } catch (e) {
          const msg = e instanceof XlsxEditError || e instanceof Error ? e.message : String(e)
          return { ok: false, error: msg }
        }
      }

      try {
        const execResult = await withLock(projectDir, () => {
          const curBoard = load(projectDir).board
          const liveNode = targetNode != null
            ? (curBoard.nodes.find((n) => n.id === targetNode!.id) ?? null)
            : null
          let prevVer = 0
          if (liveNode != null) {
            const first = ensureFirstVersion(projectDir, liveNode)
            const curList = listVersions(projectDir, liveNode.id)
            prevVer = curList.versions.length > 0 ? curList.versions[curList.versions.length - 1].n : (first?.n ?? 0)
          }

          const edited = editXlsxFile(targetAbs, ops, { dryRun: false })
          let nextVer = prevVer
          if (liveNode != null) {
            const arch = archiveVersion(projectDir, liveNode, 'manual', liveNode.attempts ?? 0, { force: true, note })
            if (arch != null) nextVer = arch.n
            if (liveNode.confirmed === true) {
              liveNode.confirmed = false
              liveNode.updatedAt = new Date().toISOString()
              save(projectDir, curBoard, { actor: 'solution:edit-xlsx' })
            }
          }
          try {
            ensureXlsxSidecar(projectDir, targetAbs)
          } catch { /* 侧车刷新失败不阻断主流程 */ }
          return { edited, prevVer, nextVer, liveNode }
        })

        invalidateStateSnapshot(projectDir)
        deps.cloudDaemon?.notifyLocalProjectWrite(projectDir)

        const { edited, prevVer, nextVer, liveNode } = execResult
        return {
          ok: true,
          project: projectDir,
          ...(liveNode != null ? { unitId: liveNode.id, title: liveNode.title } : {}),
          fileRel: targetRel,
          dryRun: false,
          modifiedSheets: edited.modifiedSheets,
          changedCells: edited.changedCells,
          recalculatedFormulas: edited.recalculatedFormulas,
          ...(nextVer > 0 ? { version: nextVer, previousVersion: prevVer } : {}),
          diffs: edited.diffs,
          warnings: edited.warnings,
          ...(liveNode != null ? {
            uiAction: {
              kind: 'open_unit' as const,
              project: projectDir,
              unitId: liveNode.id,
              label: `打开节点「${liveNode.title}」`,
            },
          } : {}),
        }
      } catch (e) {
        const msg = e instanceof XlsxEditError || e instanceof Error ? e.message : String(e)
        return { ok: false, error: msg }
      }
    },
  })
}

/** 构造方案工作台全部 13 个 DSH 原生工具定义 */
export function createSolutionHostTools(deps: HostToolsDeps): ToolDefinition[] {
  return [
    buildListProjectsTool(deps),
    buildProjectSnapshotTool(deps),
    buildReadUnitTool(deps),
    buildAddUnitNoteTool(deps),
    buildCheckTableFormulasTool(deps),
    buildLibraryQueryTool(deps),
    buildCreateProjectTool(deps),
    buildProjectActionTool(deps),
    buildLibraryActionTool(deps),
    buildReadAttachmentTool(deps),
    buildImportProjectTool(deps),
    buildEditUnitTool(deps),
    buildEditXlsxTool(deps),
  ]
}

/**
 * 向宿主 `tools` 服务注册全部 5 个原生工具，并返回幂等卸载函数。
 * 旧宿主未提供 `tools.register` 时静默降级，不阻塞插件加载。
 */
export function registerSolutionHostTools(
  tools: HostToolsRegistryLike | null | undefined,
  deps: HostToolsDeps,
): () => void {
  if (tools == null || typeof tools.register !== 'function') {
    deps.log?.('tools 服务未暴露 register()：跳过方案工作台原生聊天工具注册（静默降级）')
    return () => {}
  }

  const defs = createSolutionHostTools(deps)
  const disposers: Array<() => void> = []
  for (const def of defs) {
    try {
      const off = tools.register(def)
      if (typeof off === 'function') disposers.push(off)
    } catch (e) {
      deps.log?.('方案工作台原生聊天工具注册失败', {
        tool: def.name,
        error: e instanceof Error ? e.message : String(e),
      })
    }
  }
  deps.log?.('solution host chat tools registered', {
    count: disposers.length,
    tools: defs.map((d) => d.name),
  })

  let disposed = false
  return () => {
    if (disposed) return
    disposed = true
    for (let i = disposers.length - 1; i >= 0; i -= 1) {
      try { disposers[i]() } catch { /* 卸载幂等 */ }
    }
  }
}
