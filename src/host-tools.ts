/**
 * 方案工作台 DSH 原生聊天工具集（adapter 层，Prompt 188 / Prompt 196 / Prompt 197）。
 *
 * 通过 `@deepseek-ai/dsh-tools` 注册 12 个高内聚原生工具：
 *  1. `solution_list_projects`（只读）：列出已登记/历史方案项目摘要，支持 keyword 过滤；
 *  2. `solution_project_snapshot`（只读）：返回项目精简目录树进度、未确认/待补节点及项目信息表单摘要；
 *  3. `solution_read_unit`（只读）：读取指定节点已生成正文（支持 maxChars 截断）、关联素材与补充记录；
 *  4. `solution_add_unit_note`（受控写）：仅向指定节点追加补充记录，绝不覆盖正文或确认状态；
 *  5. `solution_check_table_formulas`（只读验算）：纯 TS 校验并重算 Markdown 表格公式，回报错误与精确数值；
 *  6. `solution_library_query`（只读 5 合 1）：统一查询场景库、节点库、封面库、格式库、配套材料模板库（支持传 id 读取单节点/单封面完整安全详情）；
 *  7. `solution_create_project`（受控写，需 confirmed=true）：按场景新建方案项目、登记工作区并返回跳转动作；
 *  8. `solution_project_action`（受控项目内操作，写/调度需 confirmed=true）：预填表单、开工/单节/重生成、新建配套材料、打开视图；
 *  9. `solution_library_action`（受控全局资产库操作，写需 confirmed=true）：新建/修改节点、新建/修改/Word 导入封面、新建配套材料模板、打开管理页（严禁删除与高危字段写入）；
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
import { createHash, randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { basename, dirname, extname, isAbsolute, join, relative, resolve as resolvePath } from 'node:path'
import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import { outputAbs, projectKey, withinDialog } from './artifact.js'
import { imageMediaTypeOf, limitsFrom, type AttachmentService, type ImageMediaType } from './attach.js'
import type { CloudSyncDaemon } from './cloudsync-daemon.js'
import { isAbortRequested } from './control.js'
import { importCoverDocx } from './coverimport.js'
import { createCover, ensureCoverLibrary, listCovers, readCover, updateCover, type CoverEntry } from './coverlib.js'
import { parseCoverMd } from './covermd.js'
import { buildBoard } from './create.js'
import {
  buildStarterTemplate,
  DELIVERABLE_SRC_REL,
  deliverableKindOf,
  listDeliverables,
  readPptDeck,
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
  batchCreateScenarioNodes,
  createScenarioNode,
  editScenarioNode,
  ensureNodeLibraryBootstrap,
  readScenarioNodeDetail,
} from './libraryedit.js'
import { resolveNodesDir } from './libview.js'
import { resolveMaterials } from './materials.js'
import { loadNodeLibrary } from './nodes.js'
import { parseImageInfo } from './ooxml.js'
import { headingNumbersOf, type HeadingNumbers } from './outline.js'
import { parsePdfFile } from './pdfparse.js'
import { extractPptxSlidesText } from './pptximport.js'
import {
  PPT_THEMES,
  createDefaultPptDeck,
  isPptThemeId,
  normalizePptDeck,
  normalizePptSlide,
  validatePptDeck,
  type PptDeck,
  type PptThemeId,
} from './pptschema.js'
import { listCustomPptThemes } from './pptthemelib.js'
import { ensureBoardPrereqNodes, hasBoardPrereqNodes, matchBoardUnitsToLibrary, suggestProjectName } from './projectimport.js'
import { imChatGuardOf, imChatTurnOf, imThreadTurnOf, readScopeOf } from './readscope.js'
import { SKILLS_ROOT } from './scope.js'
import { rejectUnits } from './review.js'
import { listDialogs, rememberProject, type DialogEntry } from './routes/dialogs.js'
import { executeImportCreateProject, previewImportedProject, resolveDefaultPrereqScenario } from './routes/import.js'
import { resolvePluginRootFrom, safeDialogName, scenarioSlug } from './routes/shared.js'
import { invalidateStateSnapshot } from './routes/state.js'
import { parseScenario, resolveBoardScenario, resolveFrom, scanScenarioRoots, type Scenario } from './scenario.js'
import type { FrameworkSlot } from './framework.js'
import {
  applySlotDepsUpdates,
  createBlankScenarioPack,
  normalizeFrameworkSlotsInput,
  readScenarioFrameworkStructure,
  saveScenarioFramework,
  validateScenarioFrameworkCandidate,
} from './scenarioedit.js'
import { isDeliverableNode, isFormUnit, type Board, type Unit } from './schema.js'
import type { ChatUiAction } from './session-diag.js'
import { appendEvent, boardFile, load, readAllEvents, save, withLock, type Event } from './store.js'
import { parseNodeTemplate } from './template.js'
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
  'solution_edit_svg',
  'solution_read_skill',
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
    confirmToken: { type: 'string' },
    confirmPreview: { type: 'string' },
    confirmSummary: { type: 'string' },
    confirmDetails: { type: 'array', items: { type: 'string' } },
    confirmStatus: { type: 'string' },
    confirmResult: { type: 'string' },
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
    description: '仅用于向指定或当前项目节点追加补充说明/备忘（支持同时关联项目素材库中的文件）；若用户要求直接修改、替换或删改章节正文，请改用 solution_edit_unit。project 省略时自动按当前会话所在项目目录匹配。在 IM 对话中受跨轮 confirmToken 二次确认门控：首次调用返回待确认预览与 confirmToken，须先结束本轮等待用户下一轮明确同意，再携带 confirmed=true 与 confirmToken 落盘。严禁且不会修改节点正文或确认状态。',
    parameters: {
      project: { type: 'string', description: '可选：目标项目路径标识或唯一项目名称；省略时自动按当前会话所在项目目录匹配' },
      unit: { type: 'string', required: true, description: '目标节点 unitId 或节点标题（支持模糊匹配）' },
      note: { type: 'string', required: true, description: '要追加写入该节点的补充说明或讨论结论（1–4000 字）' },
      files: {
        type: 'array',
        items: { type: 'string' },
        description: '可选：同时关联的项目素材库文件名键列表',
      },
      confirmed: { type: 'boolean', description: '确认标志：IM 对话中须在用户下一轮明确同意后传 true；首次调用省略或传 false 时返回待确认预览' },
      confirmToken: { type: 'string', description: '跨轮确认令牌：由上一次待确认预览返回，确认落盘时原样回传（严禁同轮自批）' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean', required: true },
          needsConfirmation: { type: 'boolean' },
          confirmToken: { type: 'string' },
          preview: { type: 'string' },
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
          uiAction: uiActionSchema,
        },
      },
      presentationMeta: (_args, value) => (value.uiAction != null ? { uiAction: value.uiAction } : null),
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
        if (value.needsConfirmation === true) {
          const lines = [
            `【待用户确认】${value.preview ?? ''}`,
            `- 目标节点：${value.title ?? ''}（${value.unitId ?? ''}）`,
          ]
          if (value.confirmToken) {
            lines.push(`- 授权令牌（confirmToken）：${value.confirmToken}`)
            lines.push('', '系统已自动在界面弹出「确认执行 / 取消」审批按钮。请立刻结束本轮回复，简要说明以上改动并提示用户直接点击「确认执行」按钮即可落盘（无需让用户打字回复“确认”，严禁同轮自批）。')
          } else {
            lines.push('', '请先征求用户确认，同意后再传 confirmed=true 落盘。')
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

      const noteGuard = checkImRequiredConfirmGuard(
        exec,
        'solution_add_unit_note',
        { projectDir, unitId: unit.id, noteText, files },
        args.confirmed,
        args.confirmToken,
      )
      if (!noteGuard.ok) {
        const noteSnippet = noteText.length > 60 ? noteText.slice(0, 60) + '…' : noteText
        const attHint = files.length > 0 ? `，并关联 ${files.length} 个素材文件` : ''
        return {
          ok: true,
          needsConfirmation: true,
          confirmToken: noteGuard.confirmToken,
          project: projectDir,
          unitId: unit.id,
          title: unit.title,
          confirmed: unit.confirmed === true,
          note: noteText,
          attachmentsCount: files.length,
          preview: `将向节点「${unit.title}（${unit.id}）」追加补充说明（${noteText.length} 字：「${noteSnippet}」${attHint}），不修改正文与确认状态${confirmBlockSuffix(noteGuard)}`,
        }
      }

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
    description: '对传入的 Markdown 带公式表格或指定项目节点正文执行纯 TS 公式重算与验算，检查 #REF! / #DIV/0! / #CYCLE! / #NUM! / #ERROR! 错误并返回精确数值汇总。公式元数据注释须紧贴 Markdown 表格表头上一行，标准 JSON 语法示例：<!-- 表格|公式={"C4":{"f":"=SUM(C2:C3)"}} -->（列号为 A/B/C…，1-based 行号对应表头为第 1 行、数据首行为第 2 行）。重算回写自动保留单元格属性标记（【底纹=#RRGGBB】/【框线=...】/【对齐=...】/【合并左】/【合并上】等）。只读。',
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

const COVER_MD_MAX_BYTES = 200 * 1024
const COVER_IMPORT_MAX_BYTES = 20 * 1024 * 1024
const LIBRARY_SHRINK_MIN_BEFORE_CHARS = 300
const LIBRARY_SHRINK_KEEP_RATIO = 0.3
const SAFE_COVER_IMPORT_RASTER_EXTS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.bmp', '.webp', '.emf', '.wmf'])
const DANGEROUS_SVG_RE = /<\s*script\b|\bon[a-z]+\s*=|javascript\s*:|<\s*foreignObject\b|<\s*iframe\b|<\s*object\b|<\s*embed\b/i

function clampLibraryMaxChars(raw: unknown): number {
  const n = typeof raw === 'number' && Number.isFinite(raw) ? Math.floor(raw) : 12000
  return Math.min(40000, Math.max(500, n))
}

function isSafeCoverAssetFileName(name: string): boolean {
  if (name === '' || name.startsWith('.')) return false
  if (name.includes('..') || /[\\/:*?"<>|\x00-\x1f]/.test(name)) return false
  return basename(name) === name
}

function validateCoverImagePath(rawPath: string): string | null {
  const trimmed = String(rawPath ?? '').trim()
  if (trimmed === '') return '封面图片路径不能为空'
  if (trimmed.startsWith('\\\\') || trimmed.startsWith('//')) {
    return `封面图片禁止引用 UNC 路径：${trimmed}`
  }
  if (/^[A-Za-z]:/.test(trimmed)) {
    return `封面图片禁止引用本机盘符绝对路径：${trimmed}`
  }
  if (trimmed.startsWith('/')) {
    return `封面图片禁止引用本机绝对路径：${trimmed}`
  }
  if (trimmed.includes('..')) {
    return `封面图片禁止包含路径穿越（..）：${trimmed}`
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) {
    return `封面图片仅允许引用库内 assets/<安全文件名>，禁止外部协议路径：${trimmed}`
  }
  if (trimmed.includes('\\')) {
    return `封面图片路径仅允许使用正斜杠 assets/<安全文件名>：${trimmed}`
  }
  if (!trimmed.startsWith('assets/')) {
    return `封面图片仅允许引用 assets/<安全文件名>：${trimmed}`
  }
  const fileName = trimmed.slice('assets/'.length)
  if (!isSafeCoverAssetFileName(fileName)) {
    return `封面图片文件名不安全（仅允许 assets/<安全文件名>）：${trimmed}`
  }
  return null
}

function validateCoverMarkdownSafe(md: string): string | null {
  const bytes = Buffer.byteLength(md, 'utf8')
  if (bytes > COVER_MD_MAX_BYTES) {
    return `封面 Markdown 体积超过 200 KB 上限（当前约 ${Math.ceil(bytes / 1024)} KB），请精简后再试`
  }
  const parsed = parseCoverMd(md)
  for (const line of parsed.lines) {
    if (line.kind === 'image' && line.image != null) {
      const err = validateCoverImagePath(line.image)
      if (err != null) return err
    }
  }
  for (const m of md.matchAll(/!\[[^\]]*\]\(\s*<?([^)\s>]+)>?(?:\s+["'][^"']*["'])?\s*\)/g)) {
    const err = validateCoverImagePath(m[1] ?? '')
    if (err != null) return err
  }
  for (const m of md.matchAll(/<img\b[^>]*\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi)) {
    const srcPath = m[1] ?? m[2] ?? m[3] ?? ''
    const err = validateCoverImagePath(srcPath)
    if (err != null) return err
  }
  return null
}

function filterImportedCoverAssets(assetsDir: string): { kept: string[]; rejected: string[] } {
  const kept: string[] = []
  const rejected: string[] = []
  if (!existsSync(assetsDir)) return { kept, rejected }
  for (const ent of readdirSync(assetsDir, { withFileTypes: true })) {
    const abs = join(assetsDir, ent.name)
    if (!ent.isFile() || !isSafeCoverAssetFileName(ent.name)) {
      try { rmSync(abs, { recursive: true, force: true }) } catch { /* ignore */ }
      rejected.push(ent.name)
      continue
    }
    const ext = extname(ent.name).toLowerCase()
    if (SAFE_COVER_IMPORT_RASTER_EXTS.has(ext)) {
      kept.push(ent.name)
      continue
    }
    if (ext === '.svg') {
      let svgText = ''
      try { svgText = readFileSync(abs, 'utf8') } catch { svgText = '' }
      if (svgText === '' || DANGEROUS_SVG_RE.test(svgText)) {
        try { rmSync(abs, { force: true }) } catch { /* ignore */ }
        rejected.push(ent.name)
        continue
      }
      kept.push(ent.name)
      continue
    }
    try { rmSync(abs, { force: true }) } catch { /* ignore */ }
    rejected.push(ent.name)
  }
  kept.sort((a, b) => a.localeCompare(b))
  return { kept, rejected }
}

function resolveCoverEntry(assetRoot: string, idOrName: string): CoverEntry | null {
  ensureCoverLibrary(assetRoot)
  const want = String(idOrName ?? '').trim()
  if (want === '') return null
  const exact = readCover(assetRoot, want)
  if (exact != null) return exact
  const qLower = want.toLowerCase()
  const hit = listCovers(assetRoot).find((c) => c.id.toLowerCase() === qLower || c.name.toLowerCase() === qLower)
  return hit != null ? readCover(assetRoot, hit.id) : null
}

function listCoverAssetFileNames(coverDir: string): string[] {
  const assetsDir = join(coverDir, 'assets')
  if (!existsSync(assetsDir)) return []
  try {
    return readdirSync(assetsDir, { withFileTypes: true })
      .filter((ent) => ent.isFile() && isSafeCoverAssetFileName(ent.name))
      .map((ent) => ent.name)
      .sort((a, b) => a.localeCompare(b))
  } catch {
    return []
  }
}

function validateNodeSkillsArg(raw: unknown): { ok: true; value?: string[] } | { ok: false; error: string } {
  if (raw === undefined) return { ok: true, value: undefined }
  if (!Array.isArray(raw) || !raw.every((x) => typeof x === 'string')) {
    return { ok: false, error: 'skills 必须是字符串数组' }
  }
  const seen = new Set<string>()
  const out: string[] = []
  for (const s0 of raw as string[]) {
    const s = s0.trim()
    if (s === '' || s.startsWith('.') || /[\\/]/.test(s) || s.includes('..') || /[\x00-\x1f]/.test(s)) {
      return { ok: false, error: `skills 含非法技能标识（不能为空、不能包含路径分隔符或 ..）：${s0}` }
    }
    if (seen.has(s)) continue
    seen.add(s)
    out.push(s)
  }
  return { ok: true, value: out }
}

function validateNodeStringArrayArg(raw: unknown, field: string): { ok: true; value?: string[] } | { ok: false; error: string } {
  if (raw === undefined) return { ok: true, value: undefined }
  if (!Array.isArray(raw) || !raw.every((x) => typeof x === 'string')) {
    return { ok: false, error: `${field} 必须是字符串数组` }
  }
  return { ok: true, value: (raw as string[]).map((s) => s.trim()).filter((s) => s !== '') }
}

const STANDARD_NODE_PROMPT_H2 = new Set([
  '产出内容',
  '表达逻辑',
  '格式要求',
  '内容长短',
  '下游关键信息整理',
  '其他要求',
])

function validateNodePromptHeadings(prompt: string): string | null {
  if (prompt.trim() === '') return null
  const parsed = parseNodeTemplate(prompt)
  const bad: string[] = []
  for (const sec of parsed.sections) {
    const rawTitle = sec.title.trim()
    if (rawTitle === '' || rawTitle === '【正文】') continue
    const norm = rawTitle
      .replace(/[【】\[\]「」\s\u3000]+/g, '')
      .replace(/[：:]+$/, '')
    if (!STANDARD_NODE_PROMPT_H2.has(norm)) {
      bad.push(`## ${rawTitle}`)
    }
  }
  if (bad.length > 0) {
    return `节点提示词包含非标准二级标题（${bad.join('、')}），会导致节点管理页分栏错位并掉入「其他要求」。请仅使用以下 6 个标准二级标题：## 【产出内容】、## 【表达逻辑】、## 【格式要求】、## 【内容长短】、## 【下游关键信息整理】、## 【其他要求】；如需细分小节请改用三级标题（###）。`
  }
  return null
}

function checkLargeShrink(beforeText: string, afterText: string, allowLargeShrink: boolean, label: string): string | null {
  const beforeChars = beforeText.trim().length
  const afterChars = afterText.trim().length
  if (!allowLargeShrink && beforeChars > LIBRARY_SHRINK_MIN_BEFORE_CHARS && afterChars < beforeChars * LIBRARY_SHRINK_KEEP_RATIO) {
    return `本次修改将使${label}从 ${beforeChars} 字大幅缩减至 ${afterChars} 字（低于原内容 30%），疑似漏写或误洗空；请核对是否漏写，若确需大幅精简请显式传 allowLargeShrink=true`
  }
  return null
}

const LIBRARY_CONFIRM_TTL_MS = 10 * 60 * 1000
const LIBRARY_CONFIRM_MAX_ENTRIES = 200
export const BATCH_CREATE_NODES_MAX = 200

interface PendingConfirmCommitResult {
  ok: boolean
  error?: string
  preview?: string
  needsConfirmation?: boolean
  dryRun?: boolean
  uiAction?: ChatUiAction
}

interface PendingLibraryConfirm {
  sessionKey: string
  fingerprint: string
  issuedTurn: number
  issuedThreadTurn?: number
  createdAt: number
  expiresAt: number
  scopeProject?: string
  threadId?: string
  toolName?: string
  preview?: string
  running?: boolean
  commit?: () => unknown
}

export interface PendingApprovalThreadItem {
  project: string
  threadId: string
  count: number
  earliestAt: number
}

interface ResolvedConfirmRecord {
  status: 'confirmed' | 'cancelled'
  message: string
  uiAction?: ChatUiAction
  at: number
}

const RESOLVED_CONFIRM_TTL_MS = 24 * 60 * 60 * 1000
const RESOLVED_CONFIRM_MAX_ENTRIES = 500
const pendingLibraryConfirms: { [token: string]: PendingLibraryConfirm | undefined } = Object.create(null)
const resolvedConfirmRecords: { [token: string]: ResolvedConfirmRecord | undefined } = Object.create(null)

function pruneResolvedConfirmRecords(now = Date.now()): void {
  const keys = Object.keys(resolvedConfirmRecords)
  for (const k of keys) {
    const v = resolvedConfirmRecords[k]
    if (v == null || now - v.at > RESOLVED_CONFIRM_TTL_MS) delete resolvedConfirmRecords[k]
  }
  const remain = Object.keys(resolvedConfirmRecords)
  while (remain.length > RESOLVED_CONFIRM_MAX_ENTRIES) {
    const oldest = remain.shift()
    if (oldest == null) break
    delete resolvedConfirmRecords[oldest]
  }
}

function recordResolvedConfirm(token: string, status: 'confirmed' | 'cancelled', message: string, uiAction?: ChatUiAction): void {
  const now = Date.now()
  pruneResolvedConfirmRecords(now)
  resolvedConfirmRecords[token] = {
    status,
    message,
    ...(uiAction != null ? { uiAction } : {}),
    at: now,
  }
}

export function getPendingConfirmStatus(tokenRaw: string): {
  status: 'pending' | 'confirmed' | 'cancelled' | 'expired'
  message?: string
  preview?: string
  uiAction?: ChatUiAction
} {
  const token = String(tokenRaw ?? '').trim()
  if (token === '') return { status: 'expired', message: '无效确认令牌' }
  pruneResolvedConfirmRecords()
  const resolved = resolvedConfirmRecords[token]
  if (resolved != null) {
    return {
      status: resolved.status,
      message: resolved.message,
      ...(resolved.uiAction != null ? { uiAction: resolved.uiAction } : {}),
    }
  }
  pruneExpiredLibraryConfirms()
  const pending = pendingLibraryConfirms[token]
  if (pending != null && typeof pending.commit === 'function') {
    if (isPendingConfirmSuperseded(pending)) {
      return { status: 'expired', message: '已有新消息，该待确认操作已自动失效' }
    }
    return {
      status: 'pending',
      ...(pending.preview != null && pending.preview !== '' ? { preview: pending.preview } : {}),
    }
  }
  return { status: 'expired', message: '该确认操作已过期或服务已重启，请重新发起' }
}

export async function executePendingConfirmAction(tokenRaw: string): Promise<{
  ok: boolean
  status: 'confirmed' | 'cancelled' | 'expired' | 'error'
  message: string
  uiAction?: ChatUiAction
}> {
  const token = String(tokenRaw ?? '').trim()
  if (token === '') return { ok: false, status: 'expired', message: '缺少确认令牌' }
  pruneResolvedConfirmRecords()
  const resolved = resolvedConfirmRecords[token]
  if (resolved != null) {
    return {
      ok: resolved.status === 'confirmed',
      status: resolved.status,
      message: resolved.message,
      ...(resolved.uiAction != null ? { uiAction: resolved.uiAction } : {}),
    }
  }
  pruneExpiredLibraryConfirms()
  const entry = pendingLibraryConfirms[token]
  if (entry == null || typeof entry.commit !== 'function') {
    return { ok: false, status: 'expired', message: '该确认操作已过期或已失效，请重新让助手生成预览' }
  }
  if (isPendingConfirmSuperseded(entry)) {
    if (entry.running !== true) delete pendingLibraryConfirms[token]
    return { ok: false, status: 'expired', message: '已有新消息，该待确认操作已自动失效，请按最新回复重新确认' }
  }
  if (entry.running === true) {
    return { ok: false, status: 'error', message: '该操作正在执行中，请稍候' }
  }
  entry.running = true
  try {
    const res = (await entry.commit()) as PendingConfirmCommitResult | null | undefined
    if (res == null || res.ok !== true || res.needsConfirmation === true || res.dryRun === true) {
      entry.running = false
      const errMsg = typeof res?.error === 'string' && res.error.trim() !== ''
        ? res.error.trim()
        : (res?.needsConfirmation === true
          ? '确认校验未通过，未能实际写入，请重新发起确认'
          : (res?.dryRun === true ? '本次调用为预演模式未实际写入，请重新发起' : '执行失败'))
      return { ok: false, status: 'error', message: errMsg }
    }
    const followUiAction = res.uiAction != null && res.uiAction.kind !== 'confirm_action' ? res.uiAction : undefined
    const msg = typeof res.preview === 'string' && res.preview.trim() !== ''
      ? res.preview.trim()
      : '已确认并完成落盘'
    delete pendingLibraryConfirms[token]
    // 顺带清理同一线程下残留的旧轮次/旧会话未运行令牌，避免悬浮球角标卡住
    if (entry.scopeProject != null && entry.scopeProject !== '' && entry.threadId != null && entry.threadId !== '') {
      const targetProjNorm = normConfirmScopeProject(entry.scopeProject)
      const targetTid = entry.threadId.trim()
      for (const otherKey of Object.keys(pendingLibraryConfirms)) {
        const other = pendingLibraryConfirms[otherKey]
        if (other == null || other.running === true) continue
        if (normConfirmScopeProject(other.scopeProject) !== targetProjNorm || String(other.threadId ?? '').trim() !== targetTid) continue
        const olderSession = other.sessionKey !== entry.sessionKey
        const olderTurn = (entry.issuedThreadTurn ?? 0) > 0 && (other.issuedThreadTurn ?? 0) > 0 && (other.issuedThreadTurn ?? 0) < (entry.issuedThreadTurn ?? 0)
        const samePayload = other.fingerprint === entry.fingerprint
        if (olderSession || olderTurn || samePayload) {
          delete pendingLibraryConfirms[otherKey]
        }
      }
    }
    recordResolvedConfirm(token, 'confirmed', msg, followUiAction)
    return {
      ok: true,
      status: 'confirmed',
      message: msg,
      ...(followUiAction != null ? { uiAction: followUiAction } : {}),
    }
  } catch (e) {
    entry.running = false
    return { ok: false, status: 'error', message: e instanceof Error ? e.message : String(e) }
  }
}

export function cancelPendingConfirmAction(tokenRaw: string): {
  ok: boolean
  status: 'cancelled' | 'confirmed' | 'expired'
  message: string
} {
  const token = String(tokenRaw ?? '').trim()
  if (token === '') return { ok: false, status: 'expired', message: '缺少确认令牌' }
  pruneResolvedConfirmRecords()
  const resolved = resolvedConfirmRecords[token]
  if (resolved != null) {
    return {
      ok: resolved.status === 'cancelled',
      status: resolved.status,
      message: resolved.message,
    }
  }
  pruneExpiredLibraryConfirms()
  const entry = pendingLibraryConfirms[token]
  if (entry == null) {
    return { ok: false, status: 'expired', message: '该确认操作已过期或不存在' }
  }
  if (isPendingConfirmSuperseded(entry)) {
    if (entry.running !== true) delete pendingLibraryConfirms[token]
    return { ok: false, status: 'expired', message: '已有新消息，该待确认操作已自动失效' }
  }
  if (entry.running === true) {
    return { ok: false, status: 'expired', message: '该操作已在执行中，无法取消' }
  }
  delete pendingLibraryConfirms[token]
  recordResolvedConfirm(token, 'cancelled', '已取消本次操作')
  return { ok: true, status: 'cancelled', message: '已取消本次操作' }
}

function execSessionIdOf(exec: unknown): string {
  const raw = (exec as { agent?: { id?: unknown }; sessionId?: unknown } | null | undefined)
  const id = typeof raw?.agent?.id === 'string'
    ? raw.agent.id.trim()
    : (typeof raw?.sessionId === 'string' ? raw.sessionId.trim() : '')
  return id
}

function normConfirmScopeProject(p: string | undefined | null): string {
  const raw = String(p ?? '').trim().replace(/\\/g, '/').replace(/\/+$/, '')
  if (raw === '' || raw === '__home__') return raw
  return /^[A-Za-z]:\//.test(raw) ? raw.toLowerCase() : raw
}

function isPendingConfirmSuperseded(v: PendingLibraryConfirm): boolean {
  const curTurn = v.sessionKey !== '__global__' ? imChatTurnOf(v.sessionKey) : 0
  if (curTurn > 0 && v.issuedTurn > 0 && v.issuedTurn < curTurn) return true
  if (v.scopeProject != null && v.scopeProject !== '' && v.threadId != null && v.threadId !== '') {
    const curThreadTurn = imThreadTurnOf(v.scopeProject, v.threadId)
    if (curThreadTurn > 0 && (v.issuedThreadTurn ?? 0) > 0 && (v.issuedThreadTurn ?? 0) < curThreadTurn) return true
  }
  return false
}

/** 删除指定 IM 线程名下全部未运行待确认令牌（删会话时立即清角标） */
export function clearPendingConfirmsForThread(scopeProject: string, threadId: string): number {
  const targetProj = normConfirmScopeProject(scopeProject)
  const targetTid = String(threadId ?? '').trim()
  if (targetProj === '' || targetTid === '') return 0
  let removed = 0
  for (const k of Object.keys(pendingLibraryConfirms)) {
    const v = pendingLibraryConfirms[k]
    if (v == null || v.running === true) continue
    if (normConfirmScopeProject(v.scopeProject) === targetProj && String(v.threadId ?? '').trim() === targetTid) {
      delete pendingLibraryConfirms[k]
      removed += 1
    }
  }
  return removed
}

function pruneExpiredLibraryConfirms(now = Date.now()): void {
  const keys = Object.keys(pendingLibraryConfirms)
  for (const k of keys) {
    const v = pendingLibraryConfirms[k]
    if (v == null || v.expiresAt <= now) {
      delete pendingLibraryConfirms[k]
      continue
    }
    const curTurn = v.sessionKey !== '__global__' ? imChatTurnOf(v.sessionKey) : 0
    if (v.running !== true && curTurn > 0 && v.issuedTurn > 0 && curTurn > v.issuedTurn + 1) {
      delete pendingLibraryConfirms[k]
      continue
    }
    if (v.running !== true && v.scopeProject != null && v.scopeProject !== '' && v.threadId != null && v.threadId !== '') {
      const curThreadTurn = imThreadTurnOf(v.scopeProject, v.threadId)
      if (curThreadTurn > 0 && (v.issuedThreadTurn ?? 0) > 0 && curThreadTurn > (v.issuedThreadTurn ?? 0) + 1) {
        delete pendingLibraryConfirms[k]
      }
    }
  }
  const remain = Object.keys(pendingLibraryConfirms)
  while (remain.length > LIBRARY_CONFIRM_MAX_ENTRIES) {
    const oldest = remain.shift()
    if (oldest == null) break
    delete pendingLibraryConfirms[oldest]
  }
}

function libraryPayloadFingerprint(action: string, payload: unknown): string {
  return createHash('sha256')
    .update(action + '\n' + JSON.stringify(payload))
    .digest('hex')
    .slice(0, 24)
}

function issueLibraryConfirmToken(sessionKey: string, fingerprint: string, issuedTurn: number): string {
  const now = Date.now()
  pruneExpiredLibraryConfirms(now)
  const guard = sessionKey !== '__global__' ? imChatGuardOf(sessionKey) : null
  const issuedThreadTurn = guard?.scopeProject != null && guard.scopeProject !== '' && guard?.threadId != null && guard.threadId !== ''
    ? imThreadTurnOf(guard.scopeProject, guard.threadId)
    : 0
  // 同一会话内重复生成相同载荷的待确认令牌时，替换旧令牌，避免残留幽灵角标
  for (const k of Object.keys(pendingLibraryConfirms)) {
    const prev = pendingLibraryConfirms[k]
    if (prev != null && prev.running !== true && prev.sessionKey === sessionKey && prev.fingerprint === fingerprint) {
      delete pendingLibraryConfirms[k]
    }
  }
  const token = 'lct-' + randomBytes(6).toString('hex')
  pendingLibraryConfirms[token] = {
    sessionKey,
    fingerprint,
    issuedTurn,
    ...(issuedThreadTurn > 0 ? { issuedThreadTurn } : {}),
    createdAt: now,
    expiresAt: now + LIBRARY_CONFIRM_TTL_MS,
    ...(guard?.scopeProject != null && guard.scopeProject !== '' ? { scopeProject: guard.scopeProject } : {}),
    ...(guard?.threadId != null && guard.threadId !== '' ? { threadId: guard.threadId } : {}),
  }
  return token
}

/** 汇总所有尚未过期且未被人新消息顶掉的待审批对话，严格按最早产生时间（earliestAt）升序排列 */
export function listPendingApprovals(): PendingApprovalThreadItem[] {
  pruneExpiredLibraryConfirms()
  const byKey = new Map<string, PendingApprovalThreadItem>()
  for (const k of Object.keys(pendingLibraryConfirms)) {
    const v = pendingLibraryConfirms[k]
    if (v == null || typeof v.commit !== 'function' || v.running === true) continue
    if (isPendingConfirmSuperseded(v)) continue
    const project = String(v.scopeProject ?? '').trim()
    const threadId = String(v.threadId ?? '').trim()
    if (project === '' || threadId === '') continue
    const mapKey = project + '\n' + threadId
    const prev = byKey.get(mapKey)
    const at = typeof v.createdAt === 'number' && v.createdAt > 0 ? v.createdAt : (v.expiresAt - LIBRARY_CONFIRM_TTL_MS)
    if (prev == null) {
      byKey.set(mapKey, { project, threadId, count: 1, earliestAt: at })
    } else {
      prev.count += 1
      if (at < prev.earliestAt) prev.earliestAt = at
    }
  }
  return [...byKey.values()].sort((a, b) => a.earliestAt - b.earliestAt)
}

function checkLibraryConfirmGuard(
  exec: unknown,
  action: string,
  payload: unknown,
  confirmed: boolean,
  tokenRaw: unknown,
): { ok: true } | { ok: false; confirmToken: string; blockedBypass: boolean; sameTurnBlocked?: boolean } {
  const sessionId = execSessionIdOf(exec)
  const sessionKey = sessionId !== '' ? sessionId : '__global__'
  const currentTurn = sessionId !== '' ? imChatTurnOf(sessionId) : 0
  const fingerprint = libraryPayloadFingerprint(action, payload)
  const token = typeof tokenRaw === 'string' ? tokenRaw.trim() : ''

  if (!confirmed) {
    return { ok: false, confirmToken: issueLibraryConfirmToken(sessionKey, fingerprint, currentTurn), blockedBypass: false }
  }

  const inImGuard = sessionId !== '' && imChatGuardOf(sessionId) != null
  const requiresStrictToken = inImGuard || token !== ''
  if (!requiresStrictToken) {
    return { ok: true }
  }

  pruneExpiredLibraryConfirms()
  const entry = token !== '' ? pendingLibraryConfirms[token] : undefined
  if (entry == null || entry.sessionKey !== sessionKey || entry.fingerprint !== fingerprint) {
    return { ok: false, confirmToken: issueLibraryConfirmToken(sessionKey, fingerprint, currentTurn), blockedBypass: true }
  }
  const isDirectUserConfirm = (exec as { __directUserConfirm?: boolean } | null | undefined)?.__directUserConfirm === true
  // 严格跨轮授权：IM 会话内同一轮刚生成的 confirmToken 禁止当轮自批（仅用户点击前端确认按钮触发的 __directUserConfirm 例外）
  if (!isDirectUserConfirm && inImGuard && currentTurn > 0 && entry.issuedTurn >= currentTurn) {
    return { ok: false, confirmToken: token, blockedBypass: true, sameTurnBlocked: true }
  }
  delete pendingLibraryConfirms[token]
  if (!isDirectUserConfirm) {
    recordResolvedConfirm(token, 'confirmed', '已通过对话确认执行')
  }
  return { ok: true }
}

function checkImRequiredConfirmGuard(
  exec: unknown,
  action: string,
  payload: unknown,
  confirmedRaw: unknown,
  tokenRaw: unknown,
): { ok: true } | { ok: false; confirmToken: string; blockedBypass: boolean; sameTurnBlocked?: boolean } {
  const sessionId = execSessionIdOf(exec)
  const inImGuard = sessionId !== '' && imChatGuardOf(sessionId) != null
  const token = typeof tokenRaw === 'string' ? tokenRaw.trim() : ''
  // 兼容旧的非 IM 自动化/单测调用：未进入 IM 守卫且未显式传 confirmed=false/confirmToken 时直接放行
  if (!inImGuard && confirmedRaw !== false && token === '') {
    return { ok: true }
  }
  return checkLibraryConfirmGuard(exec, action, payload, confirmedRaw === true, tokenRaw)
}

function confirmBlockSuffix(guard: { blockedBypass: boolean; sameTurnBlocked?: boolean }): string {
  if (guard.sameTurnBlocked) {
    return '（已拦截同轮自批：禁止在生成 confirmToken 的同一轮内直接确认执行，请先结束本轮由用户下一轮明确同意后再调用）'
  }
  if (guard.blockedBypass) {
    return '（已拦截未经确认的直接落盘：请先展示以上预览并等待用户下一轮明确同意，再携带 confirmToken 与 confirmed=true 调用）'
  }
  return ''
}

function syncSharedNodesManifests(deps: HostToolsDeps, nodesDir: string, sourceManifestFile: string): void {
  if (!existsSync(sourceManifestFile)) return
  let content = ''
  try { content = readFileSync(sourceManifestFile, 'utf8') } catch { return }
  const targetDirKey = projectKey(nodesDir)
  const sourceManifestKey = projectKey(sourceManifestFile)
  try {
    const scanned = scanScenarioRoots(deps.scenarioRoots)
    for (const item of scanned.scenarios) {
      try {
        const sc = parseScenario(item.dir)
        const paths = scenarioLibraryPaths(sc)
        if (projectKey(paths.nodesDir) !== targetDirKey) continue
        if (projectKey(paths.manifestFile) === sourceManifestKey) continue
        if (!existsSync(paths.manifestFile)) continue
        writeFileAtomic(paths.manifestFile, content)
      } catch { /* 单个场景解析失败不影响主写入 */ }
    }
  } catch { /* 忽略扫描异常 */ }
}

/** Prompt 197 / Prompt 279 工具 6：只读统一资产查询（支持列表与单条节点/封面安全详情读取） */
function buildLibraryQueryTool(deps: HostToolsDeps): ToolDefinition {
  return defineTool({
    name: 'solution_library_query',
    description: '统一只读查询方案工作台全局资产库（5 合 1）：scenarios（场景库）、nodes（指定场景节点库）、covers（封面模板库）、formats（合稿格式库）、deliverables（配套材料模板库）。支持 keyword 过滤；当 kind="nodes" 或 kind="covers" 且传入 id 时，返回单条完整安全详情（节点提示词/验收标准/技能/标签，或封面 Markdown 原文与图片文件名列表）。只读。',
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
      id: {
        type: 'string',
        description: '可选：单条详情读取时的目标标识（kind="nodes" 时支持节点 ID / key / 精确标题；kind="covers" 时支持封面 ID / 名称）',
      },
      maxChars: {
        type: 'integer',
        description: '可选：单条详情读取时的最大返回字符数（默认 12000，范围 500–40000）',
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
          detail: {
            type: 'object',
            additionalProperties: false,
            properties: {
              id: { type: 'string', required: true },
              key: { type: 'string' },
              title: { type: 'string' },
              name: { type: 'string' },
              kind: { type: 'string' },
              mode: { type: 'string' },
              tags: { type: 'array', items: { type: 'string' } },
              skills: { type: 'array', items: { type: 'string' } },
              acceptance: { type: 'array', items: { type: 'string' } },
              prompt: { type: 'string' },
              sourceName: { type: 'string' },
              lineCount: { type: 'integer' },
              updatedAt: { type: 'string' },
              content: { type: 'string' },
              assets: { type: 'array', items: { type: 'string' } },
              frameworkName: { type: 'string' },
              moduleCount: { type: 'integer' },
              taskCount: { type: 'integer' },
              depEdgeCount: { type: 'integer' },
              slots: {
                type: 'array',
                items: {
                  type: 'object',
                  additionalProperties: false,
                  properties: {
                    id: { type: 'string', required: true },
                    type: { type: 'string', required: true },
                    parent: { type: 'string' },
                    title: { type: 'string', required: true },
                    key: { type: 'string' },
                    deps: { type: 'array', items: { type: 'string' } },
                    optional: { type: 'boolean' },
                    doc: { type: 'boolean' },
                    deliverable: { type: 'boolean' },
                  },
                },
              },
              totalChars: { type: 'integer', required: true },
              truncated: { type: 'boolean', required: true },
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
        if (value.detail != null) {
          const d = value.detail
          if (value.kind === 'nodes') {
            const lines = [
              `# 节点详情：${d.title ?? d.id}（${d.id}）`,
              '',
              `- 场景：${value.scenario ?? '-'}`,
              `- Key：${d.key ?? '-'}`,
              `- 类型 / 模式：${d.kind ?? '-'} / ${d.mode ?? '-'}`,
              ...(d.tags != null && d.tags.length > 0 ? [`- 标签：${d.tags.join('、')}`] : []),
              ...(d.skills != null && d.skills.length > 0 ? [`- 技能白名单：${d.skills.join('、')}`] : []),
              ...(d.acceptance != null && d.acceptance.length > 0
                ? ['- 验收标准：', ...d.acceptance.map((a: string) => `  - ${a}`)]
                : []),
              '',
              `## ${d.mode === 'fixed' ? '固定模板正文' : '写作提示词'}`,
              '',
              d.prompt ?? '',
            ]
            if (d.truncated) {
              lines.push('', `> [已截断] 共 ${d.totalChars} 字符，可调大 maxChars（上限 40000）读取更多。`)
            }
            return textBlock(lines.join('\n'))
          }
          if (value.kind === 'scenarios') {
            const lines = [
              `# 场景框架结构：${d.name ?? d.id}`,
              '',
              `- 框架：${d.frameworkName ?? '默认框架'}`,
              `- 统计：${d.moduleCount ?? 0} 个章/模块，${d.taskCount ?? 0} 个节/任务，${d.depEdgeCount ?? 0} 条依赖边`,
              '',
              '## 目录与依赖树',
              '',
            ]
            const slotList = Array.isArray(d.slots) ? d.slots : []
            for (const s of slotList) {
              const tag = s.type === 'module' ? '章' : '节'
              const parentPart = s.parent ? ` ← parent:${s.parent}` : '（顶层）'
              const keyPart = s.key ? ` | key:${s.key}` : ''
              const depsPart = Array.isArray(s.deps) && s.deps.length > 0 ? ` | 依赖:[${s.deps.join(', ')}]` : ''
              const flags: string[] = []
              if (s.doc === false) flags.push('前置/不进文档')
              if (s.optional === true) flags.push('可选')
              if (s.deliverable === true) flags.push('独立评审材料')
              const flagPart = flags.length > 0 ? ` | ${flags.join('/')}` : ''
              lines.push(`- [${tag} ${s.id}] ${s.title}${parentPart}${keyPart}${depsPart}${flagPart}`)
            }
            if (d.truncated) {
              lines.push('', `> [已截断] 共 ${d.totalChars} 项/字符。`)
            }
            return textBlock(lines.join('\n'))
          }
          if (value.kind === 'covers') {
            const lines = [
              `# 封面详情：${d.name ?? d.id}（${d.id}）`,
              '',
              `- 块行数：${d.lineCount ?? 0}`,
              ...(d.sourceName ? [`- 来源文件：${d.sourceName}`] : []),
              ...(d.updatedAt ? [`- 更新时间：${d.updatedAt}`] : []),
              `- 已有图片资源（assets/）：${d.assets != null && d.assets.length > 0 ? d.assets.join('、') : '无'}`,
              '',
              '## 封面 Markdown 原文',
              '',
              d.content ?? '',
            ]
            if (d.truncated) {
              lines.push('', `> [已截断] 共 ${d.totalChars} 字符，可调大 maxChars（上限 40000）读取更多。`)
            }
            return textBlock(lines.join('\n'))
          }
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
      const targetId = String(args.id ?? '').trim()
      const maxChars = clampLibraryMaxChars(args.maxChars)
      const assetRoot = hostAssetRootOf(deps)

      if (kind === 'scenarios') {
        const wantScenario = String(args.scenario ?? '').trim() || targetId
        if (wantScenario !== '') {
          const scRes = resolveScenarioByQuery(deps, wantScenario, false)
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
          const struct = readScenarioFrameworkStructure(scRes.scenario)
          if (!struct.ok) {
            return {
              ok: false,
              kind,
              scenario: scRes.scenario.name,
              error: struct.error,
              total: 0,
              shown: 0,
              items: [],
            }
          }
          const maxSlots = 200
          const slicedSlots = struct.slots.slice(0, maxSlots).map((s) => ({
            id: s.id,
            type: s.type,
            ...(s.parent != null && s.parent !== '' ? { parent: s.parent } : {}),
            title: s.title,
            ...(s.key != null ? { key: s.key } : {}),
            deps: s.deps,
            ...(s.optional !== undefined ? { optional: s.optional } : {}),
            ...(s.doc !== undefined ? { doc: s.doc } : {}),
            ...(s.deliverable === true ? { deliverable: true } : {}),
          }))
          return {
            ok: true,
            kind,
            scenario: struct.scenario,
            total: struct.slots.length,
            shown: slicedSlots.length,
            items: [],
            detail: {
              id: struct.scenario,
              name: struct.scenario,
              frameworkName: struct.frameworkName,
              moduleCount: struct.moduleCount,
              taskCount: struct.taskCount,
              depEdgeCount: struct.depEdgeCount,
              slots: slicedSlots,
              totalChars: struct.slots.length,
              truncated: struct.slots.length > maxSlots,
            },
          }
        }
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
          if (targetId !== '') {
            return {
              ok: false,
              kind,
              scenario: sc.name,
              error: `场景《${sc.name}》节点库目录不存在，无法读取节点：${targetId}`,
              total: 0,
              shown: 0,
              items: [],
            }
          }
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
        if (targetId !== '') {
          const qLower = targetId.toLowerCase()
          const hit = lib.defs.find((d) => d.id.toLowerCase() === qLower || d.key.toLowerCase() === qLower)
            ?? lib.defs.find((d) => d.title.trim().toLowerCase() === qLower)
          if (hit == null) {
            const sample = lib.defs.slice(0, 12).map((d) => `${d.id}（${d.title}）`).join('、')
            return {
              ok: false,
              kind,
              scenario: sc.name,
              error: `在场景《${sc.name}》节点库中未找到节点「${targetId}」${sample !== '' ? `；可选节点参考：${sample}` : ''}`,
              total: 0,
              shown: 0,
              items: [],
            }
          }
          const full = await readScenarioNodeDetail(nodesDir, hit.key)
          const rawBody = full.def.mode === 'fixed' && full.prompt.trim() === ''
            ? full.templateText
            : full.prompt
          const truncated = rawBody.length > maxChars
          const shownBody = truncated ? rawBody.slice(0, maxChars) : rawBody
          const typeLabel = hit.form != null ? 'form' : (hit.figure === true ? 'figure' : (hit.mode ?? hit.kind ?? 'generated'))
          return {
            ok: true,
            kind,
            scenario: sc.name,
            total: 1,
            shown: 1,
            items: [{ id: full.def.id, name: full.def.title, type: typeLabel }],
            detail: {
              id: full.def.id,
              key: full.def.key,
              title: full.def.title,
              kind: full.def.kind,
              mode: full.def.mode ?? 'generated',
              tags: full.def.tags,
              skills: full.def.skills,
              acceptance: full.def.acceptance,
              prompt: shownBody,
              totalChars: rawBody.length,
              truncated,
            },
          }
        }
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
        if (targetId !== '') {
          const entry = resolveCoverEntry(assetRoot, targetId)
          if (entry == null) {
            const sample = listCovers(assetRoot).slice(0, 12).map((c) => `${c.id}（${c.name}）`).join('、')
            return {
              ok: false,
              kind,
              error: `全局封面库中未找到封面「${targetId}」${sample !== '' ? `；可选封面参考：${sample}` : ''}`,
              total: 0,
              shown: 0,
              items: [],
            }
          }
          const rawMd = entry.md
          const truncated = rawMd.length > maxChars
          const shownMd = truncated ? rawMd.slice(0, maxChars) : rawMd
          const assets = listCoverAssetFileNames(entry.dir)
          return {
            ok: true,
            kind,
            total: 1,
            shown: 1,
            items: [{
              id: entry.id,
              name: entry.name,
              summary: `${entry.lineCount} 行封面块`,
              updatedAt: entry.updatedAt,
            }],
            detail: {
              id: entry.id,
              name: entry.name,
              ...(entry.sourceName != null && entry.sourceName !== '' ? { sourceName: entry.sourceName } : {}),
              lineCount: entry.lineCount,
              updatedAt: entry.updatedAt,
              content: shownMd,
              assets,
              totalChars: rawMd.length,
              truncated,
            },
          }
        }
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
    description: '按指定场景新建方案项目、自动登记工作区并通知云同步。强制跨轮二次确认：首次调用省略 confirmed（或传 false）仅校验参数并返回「待确认预览摘要」与 confirmToken，绝不落盘；须先结束本轮等待用户下一轮明确同意，再带 confirmed=true 与 confirmToken 调用执行创建。',
    parameters: {
      name: { type: 'string', required: true, description: '新方案项目名称（1–80 字，不可与已有项目重名）' },
      scenario: { type: 'string', required: true, description: '目标场景名称（支持精确或唯一模糊匹配）' },
      confirmed: { type: 'boolean', description: '确认标志：仅当用户明确同意创建后传 true；未传或 false 时只返回待确认预览' },
      confirmToken: { type: 'string', description: '跨轮确认令牌：由上一次待确认预览返回，确认创建时原样回传（严禁同轮自批）' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean', required: true },
          needsConfirmation: { type: 'boolean' },
          confirmToken: { type: 'string' },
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
          const lines = [
            `【待用户确认】${value.preview ?? ''}`,
            `- 项目名称：${value.name ?? ''}`,
            `- 所选场景：${value.scenario ?? ''}`,
          ]
          if (value.confirmToken) {
            lines.push(`- 授权令牌（confirmToken）：${value.confirmToken}`)
            lines.push('', '请立刻结束本轮回复，向用户确认上述项目名称与场景，待用户下一轮明确同意后再携带此 confirmToken 与 confirmed=true 执行创建（严禁同轮自批）。')
          } else {
            lines.push('', '请先向用户确认上述项目名称与场景，获明确同意后再传 confirmed=true 执行创建。')
          }
          return textBlock(lines.join('\n'))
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
      const createGuard = checkLibraryConfirmGuard(
        exec,
        'solution_create_project',
        { name, scenario: sc.name, dir },
        args.confirmed === true,
        args.confirmToken,
      )
      if (!createGuard.ok) {
        return {
          ok: true,
          needsConfirmation: true,
          confirmToken: createGuard.confirmToken,
          name,
          scenario: sc.name,
          project: dir,
          nodesCount: defaultInfo.defaultNodes,
          preview: `将按《${sc.name}》创建方案项目《${name}》${defaultInfo.defaultNodes > 0 ? `（预计初始化 ${defaultInfo.defaultNodes} 个默认节点）` : ''}${confirmBlockSuffix(createGuard)}`,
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
const pptSlideItemParamSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    title: { type: 'string', required: true },
    detail: { type: 'string' },
    metric: { type: 'string' },
    tag: { type: 'string' },
    bullets: { type: 'array', items: { type: 'string' } },
  },
} as const

const pptSlideTableParamSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    headers: { type: 'array', items: { type: 'string' }, required: true },
    rows: { type: 'array', items: { type: 'array', items: { type: 'string' } }, required: true },
  },
} as const

const pptSlideParamSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    id: { type: 'string' },
    kind: { type: 'string', enum: ['cover', 'toc', 'section', 'content', 'ending'] },
    sectionTitle: { type: 'string' },
    title: { type: 'string' },
    subtitle: { type: 'string' },
    metaLine: { type: 'string' },
    takeaway: { type: 'string' },
    layout: {
      type: 'string',
      enum: [
        'cards', 'kpi', 'process', 'layers', 'compare', 'matrix', 'timeline',
        'table', 'pillars', 'hub-spoke', 'chart-bar', 'visual-right', 'visual-left', 'visual-full',
      ],
    },
    items: { type: 'array', items: pptSlideItemParamSchema },
    table: pptSlideTableParamSchema,
    speakerNotes: { type: 'string' },
    aiPrompt: { type: 'string' },
    sourceUnitIds: { type: 'array', items: { type: 'string' } },
  },
} as const

function listAvailablePptThemes(assetRoot: string): { id: string; name: string; desc: string; custom: boolean }[] {
  const out: { id: string; name: string; desc: string; custom: boolean }[] = []
  const builtInKeys = Object.keys(PPT_THEMES) as (keyof typeof PPT_THEMES)[]
  for (const k of builtInKeys) {
    const t = PPT_THEMES[k]
    out.push({ id: t.id, name: t.name, desc: t.desc, custom: false })
  }
  try {
    for (const ct of listCustomPptThemes(assetRoot)) {
      out.push({ id: ct.id, name: ct.name, desc: ct.desc, custom: true })
    }
  } catch { /* 自定义主题目录不存在时静默忽略 */ }
  return out
}

function summarizePptDeck(deliverableId: string, deck: PptDeck): {
  deliverableId: string
  title: string
  themeId: string
  slideCount: number
  slides: {
    index: number
    id: string
    kind: string
    sectionTitle?: string
    title: string
    layout?: string
    takeaway?: string
    itemCount: number
    hasTable: boolean
    hasNotes: boolean
  }[]
} {
  return {
    deliverableId,
    title: deck.title,
    themeId: deck.themeId,
    slideCount: deck.slides.length,
    slides: deck.slides.map((s, i) => ({
      index: i + 1,
      id: s.id,
      kind: s.kind,
      ...(s.sectionTitle ? { sectionTitle: s.sectionTitle } : {}),
      title: s.title,
      ...(s.layout ? { layout: s.layout } : {}),
      ...(s.takeaway ? { takeaway: s.takeaway } : {}),
      itemCount: Array.isArray(s.items) ? s.items.length : 0,
      hasTable: s.table != null && s.table.headers.length > 0,
      hasNotes: typeof s.speakerNotes === 'string' && s.speakerNotes.trim() !== '',
    })),
  }
}

function resolveTargetPptDeliverable(
  board: Board,
  projectDir: string,
  assetRoot: string,
  deliverableIdRaw: unknown,
  deliverableTitleRaw: unknown,
): { ok: true; unit: Unit } | { ok: false; error: string } {
  const all = listDeliverables(board, projectDir, assetRoot).filter((d) => d.kind === 'ppt')
  if (all.length === 0) {
    return { ok: false, error: '该项目尚无 PPT 汇报材料，请先用 create_deliverable（deliverableKind=ppt）新建' }
  }
  const wantId = String(deliverableIdRaw ?? '').trim()
  const wantTitle = String(deliverableTitleRaw ?? '').trim().toLowerCase()
  if (wantId !== '') {
    const hit = all.find((d) => d.id === wantId)
    if (hit == null) {
      return { ok: false, error: '未找到 ID 为「' + wantId + '」的 PPT 配套材料；现有：' + all.map((d) => d.id + '(' + d.title + ')').join('、') }
    }
    const u = board.nodes.find((n) => n.id === hit.id)
    if (u == null) return { ok: false, error: '节点表中未找到 PPT 节点：' + hit.id }
    return { ok: true, unit: u }
  }
  if (wantTitle !== '') {
    const exact = all.filter((d) => d.title.trim().toLowerCase() === wantTitle)
    const fuzzy = exact.length > 0 ? exact : all.filter((d) => d.title.toLowerCase().includes(wantTitle))
    if (fuzzy.length === 1) {
      const u = board.nodes.find((n) => n.id === fuzzy[0].id)
      if (u != null) return { ok: true, unit: u }
    }
    if (fuzzy.length > 1) {
      return { ok: false, error: '匹配到多份 PPT，请指定 deliverableId：' + fuzzy.map((d) => d.id + '(' + d.title + ')').join('、') }
    }
    return { ok: false, error: '未找到标题包含「' + wantTitle + '」的 PPT；现有：' + all.map((d) => d.id + '(' + d.title + ')').join('、') }
  }
  if (all.length === 1) {
    const u = board.nodes.find((n) => n.id === all[0].id)
    if (u != null) return { ok: true, unit: u }
  }
  return { ok: false, error: '该项目有多份 PPT 汇报材料，请明确传入 deliverableId 或 deliverableTitle：' + all.map((d) => d.id + '(' + d.title + ')').join('、') }
}

function buildProjectActionTool(deps: HostToolsDeps): ToolDefinition {
  return defineTool({
    name: 'solution_project_action',
    description: '对指定或当前方案项目执行受控操作：fill_form（写入项目信息表单草稿，合并已有字段不锁定确认）、start_run（启动全量自动派工）、run_unit（派工单节）、regen_unit（重生成单节）、create_deliverable（新建 Word 或 PPT 配套材料；新建 PPT 时强烈建议直接传入完整 slides 数组（1–40 页）一步成稿，避免用户点「确认执行」后只建出默认 10 页空白骨架）、read_ppt（只读查看项目 PPT 汇报材料的页纲、版式、内容与可用主题）、edit_ppt（受控编辑 PPT：set_theme 换肤 / add_slide 增页 / update_slide 改单页 / replace_slides 重构全套页纲）、match_library（按章节同名补匹配节点库写作指令、技能与验收标准，绝不改动已有正文与确认状态）、open_view（返回页面跳转动作）。project 省略时自动按当前会话目录匹配。除只读 open_view 与 read_ppt 外，所有写操作与调度操作均须先预览确认再落盘（IM 会话内须跨轮携带 confirmToken 与 confirmed=true）。',
    parameters: {
      action: {
        type: 'string',
        required: true,
        enum: ['fill_form', 'start_run', 'run_unit', 'regen_unit', 'create_deliverable', 'read_ppt', 'edit_ppt', 'open_view', 'match_library'],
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
      deliverableId: { type: 'string', description: '可选：read_ppt / edit_ppt 的目标 PPT 配套材料 ID（项目仅 1 份 PPT 时可省略）' },
      themeId: { type: 'string', description: '可选：PPT 汇报材料的主题 ID（内置 gov-blue/tech-slate/biz-emerald/party-red/light-crimson 或自定义主题 ID）' },
      pptOp: { type: 'string', enum: ['set_theme', 'add_slide', 'update_slide', 'replace_slides'], description: '可选：edit_ppt 的操作类型（set_theme 换肤 / add_slide 增页 / update_slide 改单页 / replace_slides 重构全套 1–40 页）' },
      slideId: { type: 'string', description: '可选：update_slide 时的目标页 id（也可传 1 起始 slideIndex）' },
      slideIndex: { type: 'integer', description: '可选：update_slide 时的 1 起始页码（如 1 表示第 1 页）' },
      insertAt: { type: 'integer', description: '可选：add_slide 时的 0 起始插入位置（省略则追加到末尾）' },
      slide: pptSlideParamSchema,
      slides: { type: 'array', items: pptSlideParamSchema, description: '可选：create_deliverable（deliverableKind="ppt"）一步成稿或 edit_ppt（replace_slides）时的完整幻灯片数组（1–40 页）' },
      allowLargeShrink: { type: 'boolean', description: '可选：replace_slides 时若页数锐减超过 70%（原页数 > 5）需显式传 true 放行' },
      confirmToken: { type: 'string', description: '可选：两阶段硬授权令牌（IM 会话内须原样传回上轮预览返回的 confirmToken）' },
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
          confirmToken: { type: 'string' },
          pptDeck: {
            type: 'object',
            additionalProperties: false,
            properties: {
              deliverableId: { type: 'string', required: true },
              title: { type: 'string', required: true },
              themeId: { type: 'string', required: true },
              slideCount: { type: 'integer', required: true },
              slides: {
                type: 'array',
                items: {
                  type: 'object',
                  additionalProperties: false,
                  properties: {
                    index: { type: 'integer', required: true },
                    id: { type: 'string', required: true },
                    kind: { type: 'string', required: true },
                    sectionTitle: { type: 'string' },
                    title: { type: 'string', required: true },
                    layout: { type: 'string' },
                    takeaway: { type: 'string' },
                    itemCount: { type: 'integer', required: true },
                    hasTable: { type: 'boolean', required: true },
                    hasNotes: { type: 'boolean', required: true },
                  },
                },
              },
            },
          },
          pptThemes: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                id: { type: 'string', required: true },
                name: { type: 'string', required: true },
                desc: { type: 'string', required: true },
                custom: { type: 'boolean', required: true },
              },
            },
          },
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
          if (value.confirmToken) {
            lines.push(`- 授权令牌（confirmToken）：${value.confirmToken}`)
            lines.push('', '系统已自动在界面弹出「确认执行 / 取消」审批按钮。请立刻结束本轮回复，简要说明以上改动并提示用户直接点击「确认执行」按钮即可落盘（无需让用户打字回复“确认”，严禁同轮自批）。')
          } else {
            lines.push('', '请先征求用户确认，同意后再传 confirmed=true 执行。')
          }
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
        if (value.pptDeck != null) {
          lines.push(`- PPT：《${value.pptDeck.title}》（主题：${value.pptDeck.themeId}，共 ${value.pptDeck.slideCount} 页）`)
          for (const s of (value.pptDeck.slides ?? []).slice(0, 40)) {
            const parts = [s.kind]
            if (s.layout) parts.push(s.layout)
            if (s.itemCount > 0) parts.push(`${s.itemCount}项`)
            if (s.hasTable) parts.push('含表')
            if (s.hasNotes) parts.push('含备注')
            const sec = s.sectionTitle ? `[${s.sectionTitle}] ` : ''
            const tk = s.takeaway ? ` — ${s.takeaway}` : ''
            lines.push(`  ${s.index}. [${s.id}] ${sec}${s.title}（${parts.join('/')}）${tk}`)
          }
        }
        if (Array.isArray(value.pptThemes) && value.pptThemes.length > 0) {
          lines.push(`- 可用主题（${value.pptThemes.length} 套）：${value.pptThemes.map((t: { id: string; name: string }) => `${t.id}(${t.name})`).join('、')}`)
        }
        if (value.uiAction != null && value.uiAction.label) {
          lines.push(`- 可点击下方「${value.uiAction.label}」按钮直接跳转查看。`)
        }
        if (value.affectedUnits != null && value.affectedUnits.length > 0) {
          const listLabel = value.action === 'match_library' ? '已补匹配节点' : '已派工节点'
          lines.push(`- ${listLabel}（${value.affectedCount ?? value.affectedUnits.length} 项）：${value.affectedUnits.slice(0, 10).map((u) => `${u.unitId}(${u.title})`).join('、')}`)
        }
        return textBlock(lines.join('\n'))
      },
    },
    isConcurrencySafe: (args) => { const a = (args as { action?: string })?.action; return a === 'open_view' || a === 'read_ppt' },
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

        const fillGuard = checkLibraryConfirmGuard(
          exec,
          'project:fill_form',
          { projectDir, unitId: formNode.id, mergedValues },
          args.confirmed === true,
          args.confirmToken,
        )
        if (!fillGuard.ok) {
          return {
            ok: true,
            action,
            needsConfirmation: true,
            confirmToken: fillGuard.confirmToken,
            project: projectDir,
            name: projectName,
            unitId: formNode.id,
            filledFields: filledLabels,
            missingRequiredFields,
            preview: `将把 ${filledLabels.length} 个字段（${filledLabels.join('、')}）写入项目《${projectName}》表单「${formNode.title}」草稿（不清空其他字段、不自动锁定确认）${confirmBlockSuffix(fillGuard)}`,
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
        let initialPptDeck: PptDeck | null = null
        if (kind === 'ppt' && Array.isArray(args.slides) && args.slides.length > 0) {
          if (args.slides.length > 40) {
            return { ok: false, action, project: projectDir, name: projectName, error: `create_deliverable 单次最多支持 40 页 PPT（当前传入 ${args.slides.length} 页）` }
          }
          const builtDeck = normalizePptDeck({
            schemaVersion: 1,
            title,
            themeId,
            aspect: '16:9',
            slides: args.slides,
          }, title)
          const validation = validatePptDeck(builtDeck)
          if (!validation.ok) {
            return { ok: false, action, project: projectDir, name: projectName, error: 'PPT 结构校验未通过：' + validation.errors.join('；') }
          }
          initialPptDeck = builtDeck
        }
        const cdGuard = checkLibraryConfirmGuard(
          exec,
          'project:' + action,
          { projectDir, title, kind, themeId, ...(initialPptDeck != null ? { initialPptDeck } : {}) },
          args.confirmed === true,
          args.confirmToken,
        )
        if (!cdGuard.ok) {
          const bypassPrefix = cdGuard.blockedBypass ? '【已拦截未授权直接落盘】' : ''
          const previewText = initialPptDeck != null
            ? `${bypassPrefix}将在项目《${projectName}》中新建 PPT 汇报配套材料《${title}》（共 ${initialPptDeck.slides.length} 页，主题：${themeId}，确认后直接写入全部内容）`
            : `${bypassPrefix}将在项目《${projectName}》中新建 ${kind === 'ppt' ? 'PPT 汇报' : 'Word 文档'}配套材料《${title}》`
          return {
            ok: true,
            action,
            needsConfirmation: true,
            project: projectDir,
            name: projectName,
            confirmToken: cdGuard.confirmToken,
            ...(initialPptDeck != null ? { pptDeck: summarizePptDeck('(待创建)', initialPptDeck) } : {}),
            preview: previewText,
          }
        }
        const created = await withLock(projectDir, () => {
          const fresh = load(projectDir)
          if (fresh.errors.length > 0) return { ok: false as const, error: '节点表校验未通过，无法新建配套材料' }
          const b = fresh.board
          const parentId = ensureHostDeliverableModule(b)
          const id = allocDeliverableId(b)
          let writtenPptDeck: PptDeck | null = null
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
            const deckToWrite = initialPptDeck ?? createDefaultPptDeck(title, { themeId, defaultSourceUnitIds: [] })
            writtenPptDeck = writePptDeck(projectDir, id, deckToWrite)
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
          return { ok: true as const, id, pptDeck: writtenPptDeck }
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
          ...(created.pptDeck != null ? { pptDeck: summarizePptDeck(created.id, created.pptDeck) } : {}),
          preview: created.pptDeck != null
            ? `已新建 PPT 配套材料《${title}》（共 ${created.pptDeck.slides.length} 页，主题：${created.pptDeck.themeId}）`
            : `已新建${kind === 'ppt' ? ' PPT ' : ' Word '}配套材料《${title}》`,
          uiAction: {
            kind: 'open_deliverable',
            label: `打开配套材料「${title}」`,
            project: projectDir,
            name: projectName,
            deliverableId: created.id,
          },
        }
      }

      // 3.2) read_ppt（只读读取项目 PPT 汇报材料的页纲、版式与可用主题列表）
      if (action === 'read_ppt') {
        const assetRoot = hostAssetRootOf(deps)
        const target = resolveTargetPptDeliverable(board, projectDir, assetRoot, args.deliverableId, args.deliverableTitle)
        if (!target.ok) return { ok: false, action, project: projectDir, name: projectName, error: target.error }
        const unit = target.unit
        const deck = readPptDeck(projectDir, unit.id, unit.title)
        const themes = listAvailablePptThemes(assetRoot)
        return {
          ok: true,
          action,
          needsConfirmation: false,
          project: projectDir,
          name: projectName,
          deliverableId: unit.id,
          pptDeck: summarizePptDeck(unit.id, deck),
          pptThemes: themes,
          preview: `已读取 PPT《${deck.title}》（主题：${deck.themeId}，共 ${deck.slides.length} 页）`,
          uiAction: {
            kind: 'open_deliverable',
            label: `在工作台打开 PPT「${deck.title}」`,
            project: projectDir,
            name: projectName,
            deliverableId: unit.id,
          },
        }
      }

      // 3.3) edit_ppt（受控编辑 PPT：set_theme / add_slide / update_slide / replace_slides，强制跨轮硬授权）
      if (action === 'edit_ppt') {
        const assetRoot = hostAssetRootOf(deps)
        const target = resolveTargetPptDeliverable(board, projectDir, assetRoot, args.deliverableId, args.deliverableTitle)
        if (!target.ok) return { ok: false, action, project: projectDir, name: projectName, error: target.error }
        const unit = target.unit
        if (deliverableKindOf(projectDir, unit) !== 'ppt') {
          return { ok: false, action, project: projectDir, name: projectName, error: `配套材料「${unit.title}」不是 PPT 类型` }
        }
        const pptOp = args.pptOp
        if (pptOp !== 'set_theme' && pptOp !== 'add_slide' && pptOp !== 'update_slide' && pptOp !== 'replace_slides') {
          return { ok: false, action, project: projectDir, name: projectName, error: 'edit_ppt 必须指定 pptOp（set_theme / add_slide / update_slide / replace_slides）' }
        }

        const currentDeck = readPptDeck(projectDir, unit.id, unit.title)
        let nextDeck: PptDeck = currentDeck
        let opSummary = ''

        if (pptOp === 'set_theme') {
          const nextTheme = String(args.themeId ?? '').trim()
          if (nextTheme === '' || !isPptThemeId(nextTheme)) {
            return { ok: false, action, project: projectDir, name: projectName, error: 'set_theme 需要合法的 themeId' }
          }
          const avail = listAvailablePptThemes(assetRoot)
          if (!avail.some((t) => t.id === nextTheme)) {
            return { ok: false, action, project: projectDir, name: projectName, error: `未知主题「${nextTheme}」；可用：${avail.map((t) => t.id).join('、')}` }
          }
          nextDeck = normalizePptDeck({ ...currentDeck, themeId: nextTheme }, unit.title)
          opSummary = `将 PPT《${currentDeck.title}》主题从「${currentDeck.themeId}」切换为「${nextTheme}」（不改动任何页面内容）`
        } else if (pptOp === 'add_slide') {
          if (args.slide == null || typeof args.slide !== 'object') {
            return { ok: false, action, project: projectDir, name: projectName, error: 'add_slide 必须提供 slide 对象' }
          }
          if (currentDeck.slides.length >= 40) {
            return { ok: false, action, project: projectDir, name: projectName, error: '单份 PPT 最多支持 40 页，当前已达上限' }
          }
          const fallbackId = 's-' + randomBytes(4).toString('hex')
          const normalized = normalizePptSlide(args.slide, fallbackId)
          if (normalized == null) {
            return { ok: false, action, project: projectDir, name: projectName, error: 'add_slide 的 slide 参数不合法' }
          }
          const usedIds: { [id: string]: true | undefined } = Object.create(null)
          for (const s of currentDeck.slides) usedIds[s.id] = true
          if (usedIds[normalized.id]) normalized.id = fallbackId
          const nextSlides = [...currentDeck.slides]
          const rawPos = typeof args.insertAt === 'number' && Number.isFinite(args.insertAt)
            ? Math.max(0, Math.min(nextSlides.length, Math.trunc(args.insertAt)))
            : nextSlides.length
          nextSlides.splice(rawPos, 0, normalized)
          nextDeck = normalizePptDeck({ ...currentDeck, slides: nextSlides }, unit.title)
          opSummary = `在 PPT《${currentDeck.title}》第 ${rawPos + 1} 页位置新增幻灯片「${normalized.title}」（${normalized.kind}${normalized.layout ? '/' + normalized.layout : ''}）`
        } else if (pptOp === 'update_slide') {
          if (args.slide == null || typeof args.slide !== 'object') {
            return { ok: false, action, project: projectDir, name: projectName, error: 'update_slide 必须提供要修改的 slide 字段对象' }
          }
          const wantSlideId = String(args.slideId ?? '').trim()
          const wantIdx = typeof args.slideIndex === 'number' && Number.isFinite(args.slideIndex) ? Math.trunc(args.slideIndex) - 1 : -1
          const targetIdx = wantSlideId !== ''
            ? currentDeck.slides.findIndex((s) => s.id === wantSlideId)
            : (wantIdx >= 0 && wantIdx < currentDeck.slides.length ? wantIdx : -1)
          if (targetIdx < 0) {
            return { ok: false, action, project: projectDir, name: projectName, error: '未找到目标幻灯片，请传入正确的 slideId 或 1 起始的 slideIndex' }
          }
          const prevSlide = currentDeck.slides[targetIdx]
          const patchObj = args.slide as { [k: string]: unknown }
          const mergedRaw: { [k: string]: unknown } = { ...prevSlide }
          for (const k of Object.keys(patchObj)) {
            if (patchObj[k] !== undefined) mergedRaw[k] = patchObj[k]
          }
          mergedRaw.id = prevSlide.id
          const updatedSlide = normalizePptSlide(mergedRaw, prevSlide.id)
          if (updatedSlide == null) {
            return { ok: false, action, project: projectDir, name: projectName, error: 'update_slide 合并后的幻灯片结构不合法' }
          }
          const nextSlides = [...currentDeck.slides]
          nextSlides[targetIdx] = updatedSlide
          nextDeck = normalizePptDeck({ ...currentDeck, slides: nextSlides }, unit.title)
          opSummary = `更新 PPT《${currentDeck.title}》第 ${targetIdx + 1} 页「${updatedSlide.title}」（ID：${prevSlide.id}）`
        } else {
          // replace_slides
          if (!Array.isArray(args.slides) || args.slides.length === 0) {
            return { ok: false, action, project: projectDir, name: projectName, error: 'replace_slides 必须提供非空的 slides 数组（1–40 页）' }
          }
          if (args.slides.length > 40) {
            return { ok: false, action, project: projectDir, name: projectName, error: `replace_slides 单次最多支持 40 页（当前传入 ${args.slides.length} 页）` }
          }
          if (currentDeck.slides.length > 5 && args.slides.length < Math.ceil(currentDeck.slides.length * 0.3) && args.allowLargeShrink !== true) {
            return {
              ok: false,
              action,
              project: projectDir,
              name: projectName,
              error: `防误删拦截：原 PPT 有 ${currentDeck.slides.length} 页，新大纲仅 ${args.slides.length} 页（缩减超过 70%）；若确需精简请传 allowLargeShrink=true`,
            }
          }
          const nextTheme: PptThemeId = isPptThemeId(args.themeId) ? args.themeId : currentDeck.themeId
          const nextTitle = typeof args.deliverableTitle === 'string' && args.deliverableTitle.trim() !== ''
            ? args.deliverableTitle.trim()
            : currentDeck.title
          nextDeck = normalizePptDeck({
            schemaVersion: 1,
            title: nextTitle,
            themeId: nextTheme,
            aspect: '16:9',
            slides: args.slides,
          }, nextTitle)
          opSummary = `重构 PPT《${nextDeck.title}》全套页纲（${currentDeck.slides.length} 页 → ${nextDeck.slides.length} 页，主题：${nextDeck.themeId}）`
        }

        const validation = validatePptDeck(nextDeck)
        if (!validation.ok) {
          return { ok: false, action, project: projectDir, name: projectName, error: 'PPT 结构校验未通过：' + validation.errors.join('；') }
        }

        const guard = checkLibraryConfirmGuard(
          exec,
          'project:edit_ppt:' + pptOp,
          { projectDir, deliverableId: unit.id, nextDeck },
          args.confirmed === true,
          args.confirmToken,
        )
        if (!guard.ok) {
          const bypassPrefix = guard.blockedBypass ? '【已拦截未授权直接落盘】' : ''
          return {
            ok: true,
            action,
            needsConfirmation: true,
            project: projectDir,
            name: projectName,
            deliverableId: unit.id,
            confirmToken: guard.confirmToken,
            pptDeck: summarizePptDeck(unit.id, nextDeck),
            preview: `${bypassPrefix}${opSummary}`,
          }
        }

        const savedDeck = await withLock(projectDir, () => {
          const written = writePptDeck(projectDir, unit.id, nextDeck)
          invalidateStateSnapshot(projectDir)
          return written
        })
        try { deps.cloudDaemon?.notifyLocalProjectWrite(projectDir) } catch { /* ignore */ }
        deps.log?.('host tool ppt edit', { project: projectDir, deliverableId: unit.id, pptOp, slides: savedDeck.slides.length })
        return {
          ok: true,
          action,
          needsConfirmation: false,
          project: projectDir,
          name: projectName,
          deliverableId: unit.id,
          pptDeck: summarizePptDeck(unit.id, savedDeck),
          preview: `已完成：${opSummary}`,
          uiAction: {
            kind: 'open_deliverable',
            label: `在工作台打开 PPT「${savedDeck.title}」`,
            project: projectDir,
            name: projectName,
            deliverableId: unit.id,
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

        const matchGuard = checkLibraryConfirmGuard(
          exec,
          'project:match_library',
          { projectDir, overwriteCustom, addPrereqs },
          args.confirmed === true,
          args.confirmToken,
        )
        if (!matchGuard.ok) {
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
          const preview = (pre.willApply > 0 || willAddPrereqs > 0
            ? `将为项目《${projectName}》中 ${pre.willApply} 个节点补齐同名节点库写作指令、技能与验收标准（共命中 ${pre.matched} 节${pre.skippedCustom > 0 ? `，保护并跳过 ${pre.skippedCustom} 个已有自定义指令的节点` : ''}）${prereqNote}；绝不改动已有正文与确认状态`
            : `项目《${projectName}》当前没有需要补齐节点库指令的节点（扫描 ${pre.scanned} 节，命中 ${pre.matched} 节${pre.skippedCustom > 0 ? `，其中 ${pre.skippedCustom} 节已有自定义指令已跳过` : ''}）${prereqNote}`)
            + confirmBlockSuffix(matchGuard)
          return {
            ok: true,
            action,
            needsConfirmation: true,
            confirmToken: matchGuard.confirmToken,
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

        const startGuard = checkLibraryConfirmGuard(
          exec,
          'project:start_run',
          { projectDir },
          args.confirmed === true,
          args.confirmToken,
        )
        if (!startGuard.ok) {
          return {
            ok: true,
            action,
            needsConfirmation: true,
            confirmToken: startGuard.confirmToken,
            project: projectDir,
            name: projectName,
            affectedCount: affectedUnits.length,
            affectedUnits: affectedUnits.slice(0, 30),
            preview: (affectedUnits.length > 0
              ? `将启动项目《${projectName}》自动派工，当前就绪可派节点 ${affectedUnits.length} 个`
              : `项目《${projectName}》当前暂无就绪可派节点（可能已全部完成或存在未填前置表单）`)
              + confirmBlockSuffix(startGuard),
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
        const runGuard = checkLibraryConfirmGuard(
          exec,
          'project:run_unit',
          { projectDir, unitId: target.id },
          args.confirmed === true,
          args.confirmToken,
        )
        if (!runGuard.ok) {
          return {
            ok: true,
            action,
            needsConfirmation: true,
            confirmToken: runGuard.confirmToken,
            project: projectDir,
            name: projectName,
            unitId: target.id,
            affectedCount: 1,
            affectedUnits: [toUnitCandidate(target)],
            preview: `将在项目《${projectName}》中立即派工生成节点「${target.title}（${target.id}）」${confirmBlockSuffix(runGuard)}`,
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
      const regenGuard = checkLibraryConfirmGuard(
        exec,
        'project:regen_unit',
        { projectDir, unitId: target.id },
        args.confirmed === true,
        args.confirmToken,
      )
      if (!regenGuard.ok) {
        return {
          ok: true,
          action,
          needsConfirmation: true,
          confirmToken: regenGuard.confirmToken,
          project: projectDir,
          name: projectName,
          unitId: target.id,
          affectedCount: 1,
          affectedUnits: [toUnitCandidate(target)],
          preview: `将撤回节点「${target.title}（${target.id}）」的当前完成态${target.confirmed === true ? '（含已确认标记）' : ''}并重新生成${confirmBlockSuffix(regenGuard)}`,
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

/** Prompt 197 / Prompt 279 工具 9：受控全局资产库统一动作（节点管理 / 封面管理与 Word 导入 / 配套材料模板库 / 打开管理页） */
function buildLibraryActionTool(deps: HostToolsDeps): ToolDefinition {
  return defineTool({
    name: 'solution_library_action',
    description: '对方案工作台全局资产库执行受控操作：create_node（新建单个节点）、batch_create_nodes（单次原子批量新建 1–200 个节点，按模板拆节点时务必合并为单次调用以生成单个确认提案，禁止拆成多次 create_node）、update_node（修改节点）、create_scenario（新建空白场景包，可附初始目录框架）、update_scenario_framework（编辑场景目录层级树与节点绑定，自动做完整覆盖与 DAG 防成环校验）、update_scenario_deps（增量配置/清空场景中指定节的 DAG 依赖关系，自动防成环）、create_cover（新建封面）、update_cover（修改封面）、import_cover（从白名单上传 .docx 导入封面）、create_deliverable_template（新建配套材料模板）、open_manager（返回管理页跳转动作）。严禁任何删除操作与高危脚本字段修改；所有写操作实行跨轮两阶段硬授权：先预览获取 confirmToken 并结束本轮，待用户下一轮明确同意后携带同一 confirmToken 与 confirmed=true 落盘。',
    parameters: {
      action: {
        type: 'string',
        required: true,
        enum: [
          'create_node',
          'batch_create_nodes',
          'update_node',
          'create_scenario',
          'update_scenario_framework',
          'update_scenario_deps',
          'create_cover',
          'update_cover',
          'import_cover',
          'create_deliverable_template',
          'open_manager',
        ],
        description: '资产库动作类型（不包含任何删除动作）',
      },
      manager: {
        type: 'string',
        enum: ['scenarios', 'nodes', 'covers', 'formats', 'deliverables'],
        description: '可选：open_manager 时的目标管理页',
      },
      scenario: { type: 'string', description: '可选：节点库操作或打开节点管理时的场景名称' },
      nodeId: { type: 'string', description: '可选：update_node 时的目标节点 id、key 或精确标题' },
      coverId: { type: 'string', description: '可选：update_cover 时的目标封面 ID 或名称' },
      file: { type: 'string', description: '可选：import_cover 时的白名单上传 .docx 附件文件名或相对路径' },
      title: { type: 'string', description: '可选：节点标题 / 封面名称 / 配套材料模板名称' },
      prompt: { type: 'string', description: '可选：节点写作提示词或配套材料模板简介。编写节点提示词时，二级标题（##）必须严格使用工作台标准六栏：## 【产出内容】、## 【表达逻辑】、## 【格式要求】、## 【内容长短】、## 【下游关键信息整理】、## 【其他要求】（细分小节用 ###，严禁自创非标准 ## 标题）' },
      deps: { type: 'array', items: { type: 'string' }, description: '可选：节点参考依赖说明列表' },
      tags: { type: 'array', items: { type: 'string' }, description: '可选：create_node / update_node 的自定义标签列表' },
      skills: { type: 'array', items: { type: 'string' }, description: '可选：create_node / update_node 的技能白名单列表' },
      acceptance: { type: 'array', items: { type: 'string' }, description: '可选：create_node / update_node 的验收标准条目列表' },
      content: { type: 'string', description: '可选：封面 Markdown / 配套材料模板正文 / 固定节点正文' },
      allowLargeShrink: { type: 'boolean', description: '可选：修改已有节点提示词/正文或已有封面 Markdown 时，新内容低于原内容 30% 的防误删放行开关（默认 false）' },
      group: { type: 'string', description: '可选：create_node 的节点分组目录名（如「第1章-概述」），缺省落入「00-自定义节点」' },
      nodes: {
        type: 'array',
        description: '可选：batch_create_nodes 时的待建节点数组（1–200 个），每项含 title（必填）、group、prompt、content、tags、skills、acceptance',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            title: { type: 'string', required: true },
            group: { type: 'string' },
            prompt: { type: 'string' },
            content: { type: 'string' },
            tags: { type: 'array', items: { type: 'string' } },
            skills: { type: 'array', items: { type: 'string' } },
            acceptance: { type: 'array', items: { type: 'string' } },
          },
        },
      },
      description: { type: 'string', description: '可选：create_scenario / update_scenario_framework 的场景描述' },
      docFormatId: { type: 'string', description: '可选：create_scenario / update_scenario_framework 绑定的默认合稿格式 ID' },
      framework: { type: 'string', description: '可选：update_scenario_framework / update_scenario_deps 的框架名称（缺省为默认框架）' },
      slots: {
        type: 'array',
        description: '可选：create_scenario / update_scenario_framework 的框架槽位数组（章 module 与节 task）',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            id: { type: 'string' },
            type: { type: 'string', enum: ['module', 'task'], required: true },
            parent: { type: 'string' },
            title: { type: 'string' },
            key: { type: 'string' },
            deps: { type: 'array', items: { type: 'string' } },
            optional: { type: 'boolean' },
            doc: { type: 'boolean' },
            deliverable: { type: 'boolean' },
            formatId: { type: 'string' },
            deliverableMode: { type: 'string', enum: ['ai', 'template'] },
          },
        },
      },
      slotDeps: {
        type: 'array',
        description: '可选：update_scenario_deps 的增量依赖更新数组，每项含 slotId（节 id 或节点库 key）与 deps（目标前置节 id 或 key 数组，空数组表示清空依赖）',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            slotId: { type: 'string', required: true },
            deps: { type: 'array', items: { type: 'string' }, required: true },
          },
        },
      },
      confirmToken: { type: 'string', description: '两阶段硬授权令牌：必须原样传回上一次预览返回的 confirmToken 才能执行 confirmed=true 落盘' },
      confirmed: { type: 'boolean', description: '确认标志：所有写操作均须先预览、获用户明确同意后携带 confirmToken 与 confirmed=true 落盘' },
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
          confirmToken: { type: 'string' },
          createdCount: { type: 'integer' },
          createdNodes: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                id: { type: 'string', required: true },
                key: { type: 'string', required: true },
                title: { type: 'string', required: true },
              },
            },
          },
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
          const tokenHint = value.confirmToken ? `\n- 授权令牌（confirmToken）：${value.confirmToken}` : ''
          return textBlock(`【待用户确认】${value.preview ?? ''}${tokenHint}\n\n请立刻结束本轮回复，向用户展示以上预览摘要并等待用户明确回复同意；严禁在同一轮内自行调用 confirmed=true（后端会拦截同轮自批）。待用户下一轮确认后，再携带此 confirmToken 与 confirmed=true 落盘。`)
        }
        const lines = [`✓ 已完成资产库操作（${value.action}）`]
        if (value.preview) lines.push(`- ${value.preview}`)
        if (Array.isArray(value.createdNodes) && value.createdNodes.length > 0) {
          lines.push(`- 本批新建节点（共 ${value.createdNodes.length} 个）：`)
          for (const n of value.createdNodes) {
            lines.push(`  · ${n.title} | ID：${n.id}（${n.key}）`)
          }
        } else if (value.nodeId) {
          lines.push(`- 节点 ID：${value.nodeId}${value.nodeKey ? `（${value.nodeKey}）` : ''}`)
        }
        if (value.coverId) lines.push(`- 封面 ID：${value.coverId}`)
        if (value.templateId) lines.push(`- 模板 ID：${value.templateId}`)
        if (value.changed != null && value.changed.length > 0) lines.push(`- 已更新字段：${value.changed.join('、')}`)
        if (value.uiAction != null && value.uiAction.label) {
          lines.push(`- 可点击下方「${value.uiAction.label}」按钮直接跳转定位查看。`)
        }
        return textBlock(lines.join('\n'))
      },
    },
    isConcurrencySafe: (args) => (args as { action?: string })?.action === 'open_manager',
    execute: async (args, exec) => {
      assertNotScopedSubagent('solution_library_action', exec)
      const action = args.action
      const assetRoot = hostAssetRootOf(deps)
      const allowLargeShrink = args.allowLargeShrink === true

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

      if (action === 'create_node' || action === 'batch_create_nodes' || action === 'update_node') {
        const scRes = resolveScenarioByQuery(deps, args.scenario, true)
        if (!scRes.ok) {
          return { ok: false, action, error: scRes.error, scenarioCandidates: scRes.candidates }
        }
        const sc = scRes.scenario
        const { nodesDir, manifestFile } = scenarioLibraryPaths(sc)
        await ensureNodeLibraryBootstrap(nodesDir, manifestFile)

        const tagsRes = validateNodeStringArrayArg(args.tags, 'tags')
        if (!tagsRes.ok) return { ok: false, action, error: tagsRes.error }
        const skillsRes = validateNodeSkillsArg(args.skills)
        if (!skillsRes.ok) return { ok: false, action, error: skillsRes.error }
        const acceptanceRes = validateNodeStringArrayArg(args.acceptance, 'acceptance')
        if (!acceptanceRes.ok) return { ok: false, action, error: acceptanceRes.error }

        if (action === 'batch_create_nodes') {
          const rawNodes = Array.isArray(args.nodes) ? args.nodes : []
          if (rawNodes.length === 0) {
            return { ok: false, action, error: `batch_create_nodes 需要提供非空的 nodes 数组（1–${BATCH_CREATE_NODES_MAX} 个节点）` }
          }
          if (rawNodes.length > BATCH_CREATE_NODES_MAX) {
            return { ok: false, action, error: `单次 batch_create_nodes 最多创建 ${BATCH_CREATE_NODES_MAX} 个节点（当前 ${rawNodes.length} 个），请按章分批调用` }
          }
          interface ValidatedBatchNode {
            title: string
            group?: string
            nodeKind: 'generated' | 'fixed'
            prompt: string
            content: string
            tags?: string[]
            skills?: string[]
            acceptance?: string[]
          }
          const validated: ValidatedBatchNode[] = []
          for (let i = 0; i < rawNodes.length; i += 1) {
            const item = rawNodes[i] as { [key: string]: unknown }
            const idxLabel = `第 ${i + 1} 项`
            const itemTitle = String(item?.title ?? '').trim()
            if (itemTitle === '') return { ok: false, action, error: `batch_create_nodes ${idxLabel}缺少非空 title` }
            const itemGroup = typeof item?.group === 'string' && item.group.trim() !== ''
              ? item.group.trim()
              : (typeof args.group === 'string' && args.group.trim() !== '' ? args.group.trim() : undefined)
            const itemPrompt = typeof item?.prompt === 'string' ? item.prompt : ''
            const itemContent = typeof item?.content === 'string' ? item.content : ''
            const headingErr = validateNodePromptHeadings(itemPrompt)
            if (headingErr != null) return { ok: false, action, error: `${idxLabel}《${itemTitle}》：${headingErr}` }
            const itemTags = validateNodeStringArrayArg(item?.tags !== undefined ? item.tags : args.tags, 'tags')
            if (!itemTags.ok) return { ok: false, action, error: `${idxLabel}《${itemTitle}》：${itemTags.error}` }
            const itemSkills = validateNodeSkillsArg(item?.skills !== undefined ? item.skills : args.skills)
            if (!itemSkills.ok) return { ok: false, action, error: `${idxLabel}《${itemTitle}》：${itemSkills.error}` }
            const itemAcc = validateNodeStringArrayArg(item?.acceptance !== undefined ? item.acceptance : args.acceptance, 'acceptance')
            if (!itemAcc.ok) return { ok: false, action, error: `${idxLabel}《${itemTitle}》：${itemAcc.error}` }
            const itemKind = itemContent.trim() !== '' && itemPrompt.trim() === '' ? 'fixed' : 'generated'
            validated.push({
              title: itemTitle,
              ...(itemGroup !== undefined ? { group: itemGroup } : {}),
              nodeKind: itemKind,
              prompt: itemPrompt,
              content: itemContent,
              ...(itemTags.value !== undefined ? { tags: itemTags.value } : {}),
              ...(itemSkills.value !== undefined ? { skills: itemSkills.value } : {}),
              ...(itemAcc.value !== undefined ? { acceptance: itemAcc.value } : {}),
            })
          }

          const batchPayload = {
            scenario: sc.name,
            nodes: validated.map((v) => ({ title: v.title, group: v.group ?? '', nodeKind: v.nodeKind, promptLen: v.prompt.length, contentLen: v.content.length })),
          }
          const guard = checkLibraryConfirmGuard(exec, action, batchPayload, args.confirmed === true, args.confirmToken)
          if (!guard.ok) {
            const sampleTitles = validated.slice(0, 8).map((v) => `${v.group ? `[${v.group}] ` : ''}${v.title}`).join('、')
            const moreText = validated.length > 8 ? ` 等共 ${validated.length} 个节点` : `（共 ${validated.length} 个节点）`
            const bypassPrefix = guard.blockedBypass ? '【已拦截未授权直接落盘】' : ''
            const previewText = `${bypassPrefix}将修改全局场景《${sc.name}》节点库（影响后续基于该场景新建的项目，不直接改动已有项目正文）：批量新建 ${sampleTitles}${moreText}`
            const confirmSummary = `共新建 ${validated.length} 个节点（场景：${sc.name}）`
            const confirmDetails = validated.map((v, idx) => `${idx + 1}. ${v.group ? `[${v.group}] ` : ''}${v.title}`)
            return {
              ok: true,
              action,
              needsConfirmation: true,
              confirmToken: guard.confirmToken,
              scenario: sc.name,
              createdCount: validated.length,
              preview: previewText,
              uiAction: {
                kind: 'confirm_action',
                label: `确认新建（${validated.length}个节点）`,
                confirmToken: guard.confirmToken,
                confirmPreview: previewText.slice(0, 160),
                confirmSummary,
                confirmDetails,
                confirmStatus: 'pending',
              },
            }
          }

          try {
            const batchRes = await batchCreateScenarioNodes({
              nodesDir,
              manifestFile,
              items: validated.map((v) => ({
                nodeKind: v.nodeKind,
                title: v.title,
                ...(v.group !== undefined ? { group: v.group } : {}),
                ...(v.prompt.trim() !== '' ? { prompt: v.prompt } : {}),
                ...(v.nodeKind === 'fixed' ? { templateText: v.content } : {}),
                ...(v.tags !== undefined ? { tags: v.tags } : {}),
                ...(v.skills !== undefined ? { skills: v.skills } : {}),
                ...(v.acceptance !== undefined ? { acceptance: v.acceptance } : {}),
              })),
            })
            const createdNodes = batchRes.created.map((r) => ({ id: r.id, key: r.key, title: r.title }))
            syncSharedNodesManifests(deps, nodesDir, manifestFile)
            try { deps.cloudDaemon?.notifyLocalAssetsWrite?.() } catch { /* ignore */ }
            deps.log?.('host tool library action', {
              action,
              scenario: sc.name,
              createdCount: createdNodes.length,
              firstNodeId: createdNodes[0]?.id,
            })
            const first = createdNodes[0]
            return {
              ok: true,
              action,
              needsConfirmation: false,
              scenario: sc.name,
              ...(first != null ? { nodeId: first.id, nodeKey: first.key, title: first.title } : {}),
              createdCount: createdNodes.length,
              createdNodes,
              preview: `已在场景《${sc.name}》节点库中批量新建 ${createdNodes.length} 个节点`,
              uiAction: {
                kind: 'open_manager',
                label: first != null ? `在节点库定位「${first.title}」` : '打开节点库查看',
                manager: 'nodes',
                scenario: sc.name,
                ...(first != null ? { nodeKey: first.key } : {}),
              },
            }
          } catch (e) {
            return { ok: false, action, error: e instanceof Error ? e.message : String(e) }
          }
        }

        if (action === 'create_node') {
          const title = String(args.title ?? '').trim()
          if (title === '') return { ok: false, action, error: 'create_node 需要提供非空的 title（节点标题）' }
          const prompt = typeof args.prompt === 'string' ? args.prompt : ''
          const promptHeadingErr = validateNodePromptHeadings(prompt)
          if (promptHeadingErr != null) return { ok: false, action, error: promptHeadingErr }
          const content = typeof args.content === 'string' ? args.content : ''
          const nodeKind = content.trim() !== '' && prompt.trim() === '' ? 'fixed' : 'generated'
          const nodeGroup = typeof args.group === 'string' && args.group.trim() !== '' ? args.group.trim() : undefined
          const createGuard = checkLibraryConfirmGuard(
            exec,
            action,
            { scenario: sc.name, title, group: nodeGroup ?? '', nodeKind, prompt, content, tags: tagsRes.value ?? null, skills: skillsRes.value ?? null, acceptance: acceptanceRes.value ?? null },
            args.confirmed === true,
            args.confirmToken,
          )
          if (!createGuard.ok) {
            const extras: string[] = []
            if (nodeGroup !== undefined) extras.push(`分组：${nodeGroup}`)
            if (tagsRes.value != null && tagsRes.value.length > 0) extras.push(`标签：${tagsRes.value.join('、')}`)
            if (skillsRes.value != null && skillsRes.value.length > 0) extras.push(`技能白名单：${skillsRes.value.join('、')}`)
            if (acceptanceRes.value != null && acceptanceRes.value.length > 0) extras.push(`验收标准：${acceptanceRes.value.length} 条`)
            const extraText = extras.length > 0 ? `（${extras.join('；')}）` : ''
            const bypassPrefix = createGuard.blockedBypass ? '【已拦截未授权直接落盘】' : ''
            return {
              ok: true,
              action,
              needsConfirmation: true,
              confirmToken: createGuard.confirmToken,
              scenario: sc.name,
              title,
              preview: `${bypassPrefix}将修改全局场景《${sc.name}》节点库（影响后续基于该场景新建的项目，不直接改动已有项目正文）：新建${nodeKind === 'fixed' ? '固定模板' : '生成'}节点《${title}》${extraText}`,
            }
          }
          try {
            // 仅透传安全字段，严格禁止 cmd / output / card / form 等结构或执行字段
            const res = await createScenarioNode({
              nodesDir,
              manifestFile,
              nodeKind,
              title,
              ...(nodeGroup !== undefined ? { group: nodeGroup } : {}),
              ...(prompt.trim() !== '' ? { prompt } : {}),
              ...(nodeKind === 'fixed' ? { templateText: content } : {}),
              ...(tagsRes.value !== undefined ? { tags: tagsRes.value } : {}),
              ...(skillsRes.value !== undefined ? { skills: skillsRes.value } : {}),
              ...(acceptanceRes.value !== undefined ? { acceptance: acceptanceRes.value } : {}),
            })
            syncSharedNodesManifests(deps, nodesDir, manifestFile)
            try { deps.cloudDaemon?.notifyLocalAssetsWrite?.() } catch { /* ignore */ }
            deps.log?.('host tool library action', {
              action,
              scenario: sc.name,
              nodeId: res.id,
              nodeKey: res.key,
              nodeKind,
            })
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
        if (
          nextTitle === undefined
          && nextPrompt === undefined
          && nextContent === undefined
          && tagsRes.value === undefined
          && skillsRes.value === undefined
          && acceptanceRes.value === undefined
        ) {
          return { ok: false, action, error: 'update_node 至少需要提供 title、prompt、content、tags、skills 或 acceptance 之一' }
        }

        if (nextPrompt !== undefined) {
          const promptHeadingErr = validateNodePromptHeadings(nextPrompt)
          if (promptHeadingErr != null) return { ok: false, action, error: promptHeadingErr }
        }
        const currentDetail = await readScenarioNodeDetail(nodesDir, hit.key)
        if (nextPrompt !== undefined) {
          const shrinkErr = checkLargeShrink(currentDetail.prompt, nextPrompt, allowLargeShrink, '节点提示词')
          if (shrinkErr != null) return { ok: false, action, error: shrinkErr }
        }
        if (nextContent !== undefined) {
          const shrinkErr = checkLargeShrink(currentDetail.templateText, nextContent, allowLargeShrink, '固定模板正文')
          if (shrinkErr != null) return { ok: false, action, error: shrinkErr }
        }

        const willChange = [
          ...(nextTitle !== undefined ? ['标题'] : []),
          ...(nextPrompt !== undefined ? ['提示词'] : []),
          ...(nextContent !== undefined ? ['固定正文'] : []),
          ...(tagsRes.value !== undefined ? ['标签'] : []),
          ...(skillsRes.value !== undefined ? ['技能白名单'] : []),
          ...(acceptanceRes.value !== undefined ? ['验收标准'] : []),
        ]
        const updGuard = checkLibraryConfirmGuard(
          exec,
          action,
          { scenario: sc.name, nodeKey: hit.key, nextTitle: nextTitle ?? null, nextPrompt: nextPrompt ?? null, nextContent: nextContent ?? null, tags: tagsRes.value ?? null, skills: skillsRes.value ?? null, acceptance: acceptanceRes.value ?? null },
          args.confirmed === true,
          args.confirmToken,
        )
        if (!updGuard.ok) {
          const deltas: string[] = []
          if (nextPrompt !== undefined) {
            deltas.push(`提示词 ${currentDetail.prompt.trim().length} → ${nextPrompt.trim().length} 字`)
          }
          if (nextContent !== undefined) {
            deltas.push(`固定正文 ${currentDetail.templateText.trim().length} → ${nextContent.trim().length} 字`)
          }
          const deltaText = deltas.length > 0 ? `（${deltas.join('；')}）` : ''
          const bypassPrefix = updGuard.blockedBypass ? '【已拦截未授权直接落盘】' : ''
          return {
            ok: true,
            action,
            needsConfirmation: true,
            confirmToken: updGuard.confirmToken,
            scenario: sc.name,
            nodeId: hit.id,
            nodeKey: hit.key,
            title: nextTitle ?? hit.title,
            changed: willChange,
            preview: `${bypassPrefix}将修改全局场景《${sc.name}》节点库（影响后续基于该场景新建的项目，不直接改动已有项目正文）：修改节点「${hit.title}（${hit.id}）」的${willChange.join('、')}${deltaText}`,
          }
        }
        try {
          // 仅透传安全字段，严格禁止 cmd / output / card / form 等结构或执行字段
          const res = await editScenarioNode({
            nodesDir,
            manifestFile,
            key: hit.key,
            ...(nextTitle !== undefined ? { title: nextTitle } : {}),
            ...(nextPrompt !== undefined ? { prompt: nextPrompt } : {}),
            ...(nextContent !== undefined ? { templateText: nextContent } : {}),
            ...(tagsRes.value !== undefined ? { tags: tagsRes.value } : {}),
            ...(skillsRes.value !== undefined ? { skills: skillsRes.value } : {}),
            ...(acceptanceRes.value !== undefined ? { acceptance: acceptanceRes.value } : {}),
          })
          syncSharedNodesManifests(deps, nodesDir, manifestFile)
          try { deps.cloudDaemon?.notifyLocalAssetsWrite?.() } catch { /* ignore */ }
          deps.log?.('host tool library action', {
            action,
            scenario: sc.name,
            nodeId: hit.id,
            nodeKey: hit.key,
            changed: res.changed,
          })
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
              label: `查看节点：${nextTitle ?? hit.title}（${hit.id}）`,
              manager: 'nodes',
              scenario: sc.name,
              nodeKey: hit.key,
            },
          }
        } catch (e) {
          return { ok: false, action, error: e instanceof Error ? e.message : String(e) }
        }
      }

      if (action === 'create_scenario') {
        const scName = String(args.title ?? args.scenario ?? '').trim()
        if (scName === '') return { ok: false, action, error: 'create_scenario 必须提供 title（新场景名称）' }
        const desc = typeof args.description === 'string' ? args.description.trim() : ''
        const docFormatId = typeof args.docFormatId === 'string' ? args.docFormatId.trim() : ''
        let initialSlots: FrameworkSlot[] | undefined
        if (args.slots !== undefined) {
          try {
            initialSlots = normalizeFrameworkSlotsInput(args.slots)
          } catch (e) {
            return { ok: false, action, error: '初始框架 slots 不合法：' + (e instanceof Error ? e.message : String(e)) }
          }
        }
        const guard = checkLibraryConfirmGuard(
          exec,
          action,
          { scName, desc, docFormatId, initialSlots: initialSlots ?? null },
          args.confirmed === true,
          args.confirmToken,
        )
        if (!guard.ok) {
          const bypassPrefix = guard.blockedBypass ? '【已拦截未授权直接落盘】' : ''
          const slotNote = initialSlots != null ? `，并初始化 ${initialSlots.length} 个框架槽位` : '（默认含 1 个起始章「第1章 概述」）'
          return {
            ok: true,
            action,
            needsConfirmation: true,
            scenario: scName,
            title: scName,
            confirmToken: guard.confirmToken,
            preview: `${bypassPrefix}将在全局场景库中新建空白场景《${scName}》${slotNote}`,
          }
        }
        const created = await createBlankScenarioPack({
          scenarioRoots: deps.scenarioRoots,
          dataRoot: deps.dataRoot,
          name: scName,
          description: desc,
          docFormatId,
          initialSlots,
        })
        if (!created.ok) return { ok: false, action, error: created.error }
        try { deps.cloudDaemon?.notifyLocalAssetsWrite?.() } catch { /* ignore */ }
        deps.log?.('host tool library action', { action, scenario: created.name, dir: created.dir })
        return {
          ok: true,
          action,
          needsConfirmation: false,
          scenario: created.name,
          title: created.name,
          preview: `已新建全局场景《${created.name}》（${created.moduleCount} 章 / ${created.taskCount} 节）`,
          uiAction: {
            kind: 'open_manager',
            label: `在场景管理查看「${created.name}」`,
            manager: 'scenarios',
            scenario: created.name,
          },
        }
      }

      if (action === 'update_scenario_framework') {
        const scRes = resolveScenarioByQuery(deps, args.scenario, false)
        if (!scRes.ok) {
          return { ok: false, action, error: scRes.error, scenarioCandidates: scRes.candidates }
        }
        const sc = scRes.scenario
        let nextSlots: FrameworkSlot[]
        try {
          nextSlots = normalizeFrameworkSlotsInput(args.slots)
        } catch (e) {
          return { ok: false, action, error: 'slots 不合法：' + (e instanceof Error ? e.message : String(e)) }
        }
        const fwName = typeof args.framework === 'string' ? args.framework.trim() : ''
        const validated = validateScenarioFrameworkCandidate(sc, nextSlots, fwName)
        if (!validated.ok) return { ok: false, action, scenario: sc.name, error: validated.error }

        const hasDescription = args.description !== undefined
        const hasDocFormatId = args.docFormatId !== undefined
        const desc = hasDescription ? String(args.description ?? '') : undefined
        const docFormatId = hasDocFormatId ? String(args.docFormatId ?? '').trim() : undefined

        const guard = checkLibraryConfirmGuard(
          exec,
          action,
          { scenario: sc.name, fwName: validated.refName, slots: nextSlots, hasDescription, desc, hasDocFormatId, docFormatId },
          args.confirmed === true,
          args.confirmToken,
        )
        if (!guard.ok) {
          const bypassPrefix = guard.blockedBypass ? '【已拦截未授权直接落盘】' : ''
          return {
            ok: true,
            action,
            needsConfirmation: true,
            scenario: sc.name,
            confirmToken: guard.confirmToken,
            preview: `${bypassPrefix}将更新全局场景《${sc.name}》框架「${validated.refName}」（校验通过：${validated.moduleCount} 章 / ${validated.taskCount} 节 / ${validated.depEdgeCount} 条依赖边，无成环）；影响后续新建项目，不直接改动已有项目正文`,
          }
        }
        const saved = await saveScenarioFramework({
          scenario: sc,
          frameworkName: validated.refName,
          slots: nextSlots,
          hasDescription,
          description: desc,
          hasDocFormatId,
          docFormatId,
        })
        if (!saved.ok) return { ok: false, action, scenario: sc.name, error: saved.error }
        try { deps.cloudDaemon?.notifyLocalAssetsWrite?.() } catch { /* ignore */ }
        deps.log?.('host tool library action', { action, scenario: sc.name, framework: saved.frameworkName, modules: saved.moduleCount, tasks: saved.taskCount })
        return {
          ok: true,
          action,
          needsConfirmation: false,
          scenario: sc.name,
          changed: ['framework', ...(hasDescription ? ['description'] : []), ...(hasDocFormatId ? ['docFormatId'] : [])],
          preview: `已保存场景《${sc.name}》框架「${saved.frameworkName}」（${saved.moduleCount} 章 / ${saved.taskCount} 节 / ${saved.depEdgeCount} 条依赖边）`,
          uiAction: {
            kind: 'open_manager',
            label: `在场景管理查看「${sc.name}」`,
            manager: 'scenarios',
            scenario: sc.name,
          },
        }
      }

      if (action === 'update_scenario_deps') {
        const scRes = resolveScenarioByQuery(deps, args.scenario, false)
        if (!scRes.ok) {
          return { ok: false, action, error: scRes.error, scenarioCandidates: scRes.candidates }
        }
        const sc = scRes.scenario
        const rawDeps = args.slotDeps
        if (!Array.isArray(rawDeps) || rawDeps.length === 0) {
          return { ok: false, action, scenario: sc.name, error: 'update_scenario_deps 必须提供非空的 slotDeps 数组' }
        }
        const fwName = typeof args.framework === 'string' ? args.framework.trim() : ''
        const updates = rawDeps.map((item) => {
          const o = item as { slotId?: unknown; deps?: unknown }
          return {
            slotId: String(o.slotId ?? '').trim(),
            deps: Array.isArray(o.deps) ? o.deps.map((d) => String(d ?? '').trim()).filter((d) => d !== '') : [],
          }
        })
        const applied = applySlotDepsUpdates(sc, updates, fwName)
        if (!applied.ok) return { ok: false, action, scenario: sc.name, error: applied.error }

        const validated = validateScenarioFrameworkCandidate(sc, applied.nextSlots, fwName)
        if (!validated.ok) return { ok: false, action, scenario: sc.name, error: validated.error }

        const guard = checkLibraryConfirmGuard(
          exec,
          action,
          { scenario: sc.name, fwName: validated.refName, updates },
          args.confirmed === true,
          args.confirmToken,
        )
        if (!guard.ok) {
          const bypassPrefix = guard.blockedBypass ? '【已拦截未授权直接落盘】' : ''
          return {
            ok: true,
            action,
            needsConfirmation: true,
            scenario: sc.name,
            confirmToken: guard.confirmToken,
            preview: `${bypassPrefix}将更新全局场景《${sc.name}》框架「${validated.refName}」的节点依赖（已通过 DAG 防成环校验）：${applied.changedSummary.join('；')}`,
          }
        }
        const saved = await saveScenarioFramework({
          scenario: sc,
          frameworkName: validated.refName,
          slots: applied.nextSlots,
        })
        if (!saved.ok) return { ok: false, action, scenario: sc.name, error: saved.error }
        try { deps.cloudDaemon?.notifyLocalAssetsWrite?.() } catch { /* ignore */ }
        deps.log?.('host tool library action', { action, scenario: sc.name, framework: saved.frameworkName, updatedDeps: updates.length })
        return {
          ok: true,
          action,
          needsConfirmation: false,
          scenario: sc.name,
          changed: ['deps'],
          preview: `已更新场景《${sc.name}》框架「${saved.frameworkName}」的 ${updates.length} 项节点依赖（当前共 ${saved.depEdgeCount} 条依赖边）`,
          uiAction: {
            kind: 'open_manager',
            label: `在场景管理查看「${sc.name}」`,
            manager: 'scenarios',
            scenario: sc.name,
          },
        }
      }

      if (action === 'create_cover') {
        const name = String(args.title ?? '').trim()
        const md = String(args.content ?? '').trim()
        if (name === '') return { ok: false, action, error: 'create_cover 需要提供非空的 title（封面名称）' }
        if (md === '') return { ok: false, action, error: 'create_cover 需要提供非空的 content（封面 Markdown 内容）' }
        const safeErr = validateCoverMarkdownSafe(md)
        if (safeErr != null) return { ok: false, action, error: safeErr }
        if (parseCoverMd(md).lines.length === 0) {
          return { ok: false, action, error: '封面 Markdown 解析不出任何有效块（只有空行或注释不算）' }
        }
        const ccGuard = checkLibraryConfirmGuard(exec, action, { name, md }, args.confirmed === true, args.confirmToken)
        if (!ccGuard.ok) {
          const bypassPrefix = ccGuard.blockedBypass ? '【已拦截未授权直接落盘】' : ''
          return {
            ok: true,
            action,
            needsConfirmation: true,
            confirmToken: ccGuard.confirmToken,
            title: name,
            preview: `${bypassPrefix}将在全局封面库中新建封面模板《${name}》（${md.split(/\r?\n/).length} 行内容，影响后续选用该封面的项目）`,
          }
        }
        try {
          const meta = createCover(assetRoot, { name, md })
          try { deps.cloudDaemon?.notifyLocalAssetsWrite?.() } catch { /* ignore */ }
          deps.log?.('host tool library action', { action, coverId: meta.id, title: meta.name })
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

      if (action === 'update_cover') {
        const ref = String(args.coverId ?? args.title ?? '').trim()
        if (ref === '') return { ok: false, action, error: 'update_cover 需要提供 coverId（目标封面 ID 或名称）' }
        const hit = resolveCoverEntry(assetRoot, ref)
        if (hit == null) return { ok: false, action, error: `全局封面库中未找到封面：${ref}` }

        const hasExplicitCoverId = String(args.coverId ?? '').trim() !== ''
        const rawTitle = typeof args.title === 'string' && args.title.trim() !== '' ? args.title.trim() : undefined
        const nextTitle = rawTitle !== undefined && (hasExplicitCoverId || rawTitle !== hit.name) ? rawTitle : undefined
        const nextContent = typeof args.content === 'string' ? args.content : undefined

        if (nextTitle === undefined && nextContent === undefined) {
          return { ok: false, action, error: 'update_cover 至少需要提供 title（改名）或 content（封面 Markdown）之一' }
        }
        if (nextTitle !== undefined) {
          if (nextTitle.length > 60) return { ok: false, action, error: '封面名称最长 60 个字' }
          if (nextTitle !== hit.name && listCovers(assetRoot).some((c) => c.name === nextTitle)) {
            return { ok: false, action, error: `全局封面库已存在同名封面：${nextTitle}` }
          }
        }
        let nextLineCount = hit.lineCount
        if (nextContent !== undefined) {
          if (nextContent.trim() === '') {
            return { ok: false, action, error: '封面 Markdown 内容不能为空' }
          }
          const safeErr = validateCoverMarkdownSafe(nextContent)
          if (safeErr != null) return { ok: false, action, error: safeErr }
          const parsedNext = parseCoverMd(nextContent)
          if (parsedNext.lines.length === 0) {
            return { ok: false, action, error: '封面 Markdown 解析不出任何有效块（只有空行或注释不算）' }
          }
          nextLineCount = parsedNext.lines.length
          const shrinkErr = checkLargeShrink(hit.md, nextContent, allowLargeShrink, '封面正文')
          if (shrinkErr != null) return { ok: false, action, error: shrinkErr }
        }

        const willChange = [
          ...(nextTitle !== undefined ? ['名称'] : []),
          ...(nextContent !== undefined ? ['封面 Markdown'] : []),
        ]
        const beforeChars = hit.md.trim().length
        const afterChars = nextContent !== undefined ? nextContent.trim().length : beforeChars

        const ucGuard = checkLibraryConfirmGuard(exec, action, { coverId: hit.id, nextTitle: nextTitle ?? null, nextContent: nextContent ?? null }, args.confirmed === true, args.confirmToken)
        if (!ucGuard.ok) {
          const statsPart = nextContent !== undefined
            ? `（${hit.lineCount} 行 → ${nextLineCount} 行，${beforeChars} 字 → ${afterChars} 字）`
            : `（名称：${hit.name} → ${nextTitle}）`
          const bypassPrefix = ucGuard.blockedBypass ? '【已拦截未授权直接落盘】' : ''
          return {
            ok: true,
            action,
            needsConfirmation: true,
            confirmToken: ucGuard.confirmToken,
            coverId: hit.id,
            title: nextTitle ?? hit.name,
            changed: willChange,
            preview: `${bypassPrefix}将修改全局封面库封面《${hit.name}》（${hit.id}）的${willChange.join('、')}${statsPart}。注意：将修改全局封面库，影响后续使用该封面的项目。`,
          }
        }

        try {
          const meta = updateCover(assetRoot, hit.id, {
            ...(nextTitle !== undefined ? { name: nextTitle } : {}),
            ...(nextContent !== undefined ? { md: nextContent } : {}),
          })
          try { deps.cloudDaemon?.notifyLocalAssetsWrite?.() } catch { /* ignore */ }
          deps.log?.('host tool library action', {
            action,
            coverId: meta.id,
            title: meta.name,
            changed: willChange,
          })
          return {
            ok: true,
            action,
            needsConfirmation: false,
            coverId: meta.id,
            title: meta.name,
            changed: willChange,
            preview: `已更新全局封面库封面《${meta.name}》（${hit.lineCount} 行 → ${meta.lineCount} 行）`,
            uiAction: {
              kind: 'open_manager',
              label: `在封面管理中查看「${meta.name}」`,
              manager: 'covers',
              coverId: meta.id,
            },
          }
        } catch (e) {
          return { ok: false, action, error: e instanceof Error ? e.message : String(e) }
        }
      }

      if (action === 'import_cover') {
        const resolved = resolveWhitelistedAttachment(deps, args.file, undefined, agentCwdOf(exec))
        if (!resolved.ok) return { ok: false, action, error: resolved.error }
        if (resolved.file.ext.toLowerCase().replace(/^\./, '') !== 'docx') {
          return { ok: false, action, error: `import_cover 仅支持 .docx Word 封面模板，当前文件为：${resolved.file.fileName}` }
        }
        if (resolved.file.bytes > COVER_IMPORT_MAX_BYTES) {
          return {
            ok: false,
            action,
            error: `Word 封面文件超过 20 MB 上限（当前 ${(resolved.file.bytes / (1024 * 1024)).toFixed(1)} MB）`,
          }
        }

        const rawTitle = typeof args.title === 'string' && args.title.trim() !== ''
          ? args.title.trim()
          : basename(resolved.file.fileName, extname(resolved.file.fileName))
        const name = safeDialogName(rawTitle).slice(0, 60).trim()
        if (name === '') return { ok: false, action, error: '无法推导有效的封面名称，请通过 title 参数指定' }

        ensureCoverLibrary(assetRoot)
        if (listCovers(assetRoot).some((c) => c.name === name)) {
          return { ok: false, action, error: `全局封面库已存在同名封面「${name}」，为避免覆盖请通过 title 参数更换名称` }
        }

        const tmpAssetsDir = mkdtempSync(join(tmpdir(), 'dsh-cover-import-'))
        try {
          const imported = await importCoverDocx({
            docxPath: resolved.file.abs,
            assetsDir: tmpAssetsDir,
          })
          const assetFilter = filterImportedCoverAssets(tmpAssetsDir)
          const allWarnings = [
            ...imported.warnings,
            ...assetFilter.rejected.map((f) => `已过滤不安全或不支持的图片资源：${f}`),
          ]
          const safeErr = validateCoverMarkdownSafe(imported.md)
          if (safeErr != null) return { ok: false, action, error: safeErr }
          if (parseCoverMd(imported.md).lines.length === 0) {
            return { ok: false, action, error: 'Word 封面未解析出任何有效封面块，请确认文件内容不为空' }
          }

          const summary = `识别段落 ${imported.stats.paragraphs}、空行 ${imported.stats.blanks}、表格 ${imported.stats.tables}、图片 ${assetFilter.kept.length}、分页 ${imported.stats.pagebreaks}、告警 ${allWarnings.length} 条`
          const icGuard = checkLibraryConfirmGuard(exec, action, { file: resolved.file.fileName, bytes: resolved.file.bytes, name }, args.confirmed === true, args.confirmToken)
          if (!icGuard.ok) {
            const bypassPrefix = icGuard.blockedBypass ? '【已拦截未授权直接落盘】' : ''
            return {
              ok: true,
              action,
              needsConfirmation: true,
              confirmToken: icGuard.confirmToken,
              title: name,
              preview: `${bypassPrefix}将从 Word 文件「${resolved.file.fileName}」导入全局封面《${name}》（${summary}）。注意：将写入全局封面库，供后续所有项目选用。`,
            }
          }

          const meta = createCover(assetRoot, {
            name,
            md: imported.md,
            sourceName: resolved.file.fileName,
            seedAssetsDir: tmpAssetsDir,
          })
          try { deps.cloudDaemon?.notifyLocalAssetsWrite?.() } catch { /* ignore */ }
          deps.log?.('host tool library action', {
            action,
            coverId: meta.id,
            title: meta.name,
            sourceName: resolved.file.fileName,
            stats: imported.stats,
            keptAssets: assetFilter.kept.length,
            rejectedAssets: assetFilter.rejected.length,
          })
          return {
            ok: true,
            action,
            needsConfirmation: false,
            coverId: meta.id,
            title: meta.name,
            preview: `已从「${resolved.file.fileName}」导入全局封面《${meta.name}》（${summary}）`,
            uiAction: {
              kind: 'open_manager',
              label: `在封面管理中查看「${meta.name}」`,
              manager: 'covers',
              coverId: meta.id,
            },
          }
        } catch (e) {
          return { ok: false, action, error: e instanceof Error ? e.message : String(e) }
        } finally {
          try { rmSync(tmpAssetsDir, { recursive: true, force: true }) } catch { /* ignore */ }
        }
      }

      // action === 'create_deliverable_template'
      const name = String(args.title ?? '').trim()
      if (name === '') return { ok: false, action, error: 'create_deliverable_template 需要提供非空的 title（模板名称）' }
      const rawBody = String(args.content ?? '').trim()
      const desc = String(args.prompt ?? '').trim()
      const tplBody = rawBody !== '' ? rawBody : `# ${name}\n\n${desc !== '' ? desc + '\n' : ''}`
      const cdGuard = checkLibraryConfirmGuard(exec, action, { name, tplBody, desc }, args.confirmed === true, args.confirmToken)
      if (!cdGuard.ok) {
        const bypassPrefix = cdGuard.blockedBypass ? '【已拦截未授权直接落盘】' : ''
        return {
          ok: true,
          action,
          needsConfirmation: true,
          confirmToken: cdGuard.confirmToken,
          title: name,
          preview: `${bypassPrefix}将在全局配套材料库中新建模板《${name}》`,
        }
      }
      try {
        const entry = createDeliverableTemplate(assetRoot, {
          name,
          template: tplBody,
          ...(desc !== '' ? { description: desc } : {}),
        })
        try { deps.cloudDaemon?.notifyLocalAssetsWrite?.() } catch { /* ignore */ }
        deps.log?.('host tool library action', { action, templateId: entry.id, title: entry.name })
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
      confirmToken: { type: 'string', description: '跨轮确认令牌：由上一次待确认预览返回，确认导入时原样回传（严禁同轮自批）' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean', required: true },
          needsConfirmation: { type: 'boolean' },
          confirmToken: { type: 'string' },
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
            ...(value.confirmToken
              ? [
                `- 授权令牌（confirmToken）：${value.confirmToken}`,
                '',
                '请立刻结束本轮回复，向用户确认上述导入方案信息，待用户下一轮明确同意后再携带此 confirmToken 与 confirmed=true 执行建项目（严禁同轮自批）。',
              ]
              : [
                '',
                '请先向用户确认上述导入方案信息，获明确同意后再传 confirmed=true 执行建项目。',
              ]),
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

        const importGuard = checkLibraryConfirmGuard(
          exec,
          'solution_import_project',
          {
            abs,
            mode,
            name,
            scenario: sc?.name ?? '',
            includePrereqs,
            maxTreeDepth: args.maxTreeDepth ?? null,
          },
          args.confirmed === true,
          args.confirmToken,
        )
        if (!importGuard.ok) {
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
            confirmToken: importGuard.confirmToken,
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
            preview: preview + confirmBlockSuffix(importGuard),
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

const EDIT_UNIT_IMAGE_EXTS = new Set([
  'png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'tif', 'tiff', 'svg', 'emf', 'wmf',
])

interface PlannedImageCopy {
  srcAbs: string
  destAbs: string
  destRel: string
}

interface PlanEditUnitImagesResult {
  ok: true
  text: string
  copyOps: PlannedImageCopy[]
  rewrittenCount: number
}

function safeDecodeImageUri(raw: string): string {
  try {
    return decodeURIComponent(raw)
  } catch {
    return raw
  }
}

function splitMarkdownImageInner(innerRaw: string): { rawPath: string; titleSuffix: string; wrapped: boolean } {
  const s = innerRaw.trim()
  if (s.startsWith('<')) {
    const close = s.indexOf('>')
    if (close > 1) {
      return {
        rawPath: s.slice(1, close).trim(),
        titleSuffix: s.slice(close + 1),
        wrapped: true,
      }
    }
  }
  const titleMatch = /(\s+(?:"[^"]*"|'[^']*'))$/.exec(s)
  if (titleMatch != null) {
    return {
      rawPath: s.slice(0, titleMatch.index).trim(),
      titleSuffix: titleMatch[1],
      wrapped: false,
    }
  }
  return { rawPath: s, titleSuffix: '', wrapped: false }
}

function isRemoteOrDataImageTarget(target: string): boolean {
  return /^(?:https?:|data:|mailto:|#)/i.test(target.trim())
}

function imageExtOfPath(p: string): string {
  const clean = p.replace(/[?#].*$/, '')
  const m = /\.([a-z0-9]+)$/i.exec(clean)
  return m != null ? m[1].toLowerCase() : ''
}

function sanitizeMediaFileName(nameRaw: string, fallbackExt: string): string {
  const base = basename(nameRaw.replace(/\\/g, '/')).trim()
  const cleaned = base
    .replace(/\s+/g, '_')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .replace(/^\.+/, '')
  if (cleaned === '') return `img.${fallbackExt}`
  if (imageExtOfPath(cleaned) === '') return `${cleaned}.${fallbackExt}`
  return cleaned
}

function sha1OfFile(abs: string): string {
  return createHash('sha1').update(readFileSync(abs)).digest('hex')
}

function collectMarkdownImageTargetKeys(md: string): Set<string> {
  const set = new Set<string>()
  let inFence = false
  let fenceChar = ''
  for (const line of md.split(/\r?\n/)) {
    const fm = /^\s*(`{3,}|~{3,})/.exec(line)
    if (fm != null) {
      const ch = fm[1][0]
      if (!inFence) { inFence = true; fenceChar = ch }
      else if (ch === fenceChar) { inFence = false; fenceChar = '' }
      continue
    }
    if (inFence) continue
    const re = /!\[([^\]\r\n]*)\]\(([^)\r\n]+)\)/g
    let m: RegExpExecArray | null
    while ((m = re.exec(line)) != null) {
      const { rawPath } = splitMarkdownImageInner(m[2])
      if (rawPath === '' || isRemoteOrDataImageTarget(rawPath)) continue
      set.add(rawPath)
      set.add(safeDecodeImageUri(rawPath).replace(/\\/g, '/').replace(/^\.\//, ''))
    }
  }
  return set
}

function listAvailableImageSamples(deps: HostToolsDeps, projectDir: string): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  const scanDir = (dir: string, prefix: string): void => {
    if (!existsSync(dir)) return
    try {
      const ents = readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))
      for (const e of ents) {
        if (e.isFile() && EDIT_UNIT_IMAGE_EXTS.has(imageExtOfPath(e.name))) {
          const label = `${prefix}/${e.name}`
          if (!seen.has(label)) {
            seen.add(label)
            out.push(label)
          }
        }
      }
    } catch { /* ignore */ }
  }
  scanDir(join(projectDir, '素材库', '_im'), '素材库/_im')
  scanDir(join(projectDir, '素材库'), '素材库')
  scanDir(join(projectDir, '_源', '媒体'), '_源/媒体')
  scanDir(join(projectDir, '_源', '图'), '_源/图')
  scanDir(join(deps.stateDir, 'home-im-uploads'), 'home-im-uploads')
  return out.slice(0, 12)
}

/**
 * 在 solution_edit_unit 校验/落盘阶段自动解析正文里的 Markdown 本地图片引用：
 *  - 自动从项目素材库（含 素材库/_im/、素材库/<unitId>/）、_源/媒体/、_源/图/ 与 home-im-uploads/ 定位图片；
 *  - 需要入库的图片规划复制到 `_源/媒体/`（或显式指定的 `_源/图/`），并把正文路径统一规范为无空格相对路径；
 *  - 若新引入的图片在白名单与项目内均找不到，直接拦截报错并列出可用图片名，避免写出「图未找到」断链。
 */
function planEditUnitImages(
  deps: HostToolsDeps,
  projectDir: string,
  beforeText: string,
  nextText: string,
  fallbackCwd?: string,
): PlanEditUnitImagesResult | { ok: false; error: string } {
  const beforeTargets = collectMarkdownImageTargetKeys(beforeText)
  const sourceRoot = resolvePath(join(projectDir, '_源'))
  const projRoot = resolvePath(projectDir)
  const copyMap = new Map<string, PlannedImageCopy>()
  const plannedDestSha = new Map<string, string>()
  const missing: string[] = []
  let rewrittenCount = 0

  const resolveExistingImageFile = (abs: string, withinRoot: string): string | null => {
    if (!isStrictlyWithinDir(withinRoot, abs) || !existsSync(abs)) return null
    try {
      const st = statSync(abs)
      if (!st.isFile()) return null
    } catch {
      return null
    }
    return EDIT_UNIT_IMAGE_EXTS.has(imageExtOfPath(abs)) ? abs : null
  }

  const planCopyToProjectMedia = (srcAbs: string, preferredSubdir: '_源/媒体' | '_源/图'): string => {
    const ext = imageExtOfPath(srcAbs)
    const safeName = sanitizeMediaFileName(basename(srcAbs), ext || 'png')
    const srcSha1 = sha1OfFile(srcAbs)
    const targetDir = resolvePath(join(projectDir, preferredSubdir))
    let candidateName = safeName
    let destAbs = resolvePath(join(targetDir, candidateName))

    const existingSha = (): string | null => {
      const planned = plannedDestSha.get(destAbs)
      if (planned != null) return planned
      if (existsSync(destAbs)) {
        try {
          if (statSync(destAbs).isFile()) return sha1OfFile(destAbs)
        } catch { /* ignore */ }
      }
      return null
    }

    const curSha = existingSha()
    if (curSha != null && curSha !== srcSha1) {
      const dot = safeName.lastIndexOf('.')
      const stem = dot > 0 ? safeName.slice(0, dot) : safeName
      const extPart = dot > 0 ? safeName.slice(dot) : (ext !== '' ? `.${ext}` : '')
      candidateName = `${stem}-${srcSha1.slice(0, 8)}${extPart}`
      destAbs = resolvePath(join(targetDir, candidateName))
    }

    const destRel = `${preferredSubdir}/${candidateName}`
    const finalExistingSha = existingSha()
    if (finalExistingSha !== srcSha1) {
      plannedDestSha.set(destAbs, srcSha1)
      copyMap.set(destAbs, { srcAbs, destAbs, destRel })
    }
    return destRel
  }

  const lines = nextText.split('\n')
  let inFence = false
  let fenceChar = ''
  const outLines = lines.map((line) => {
    const fm = /^\s*(`{3,}|~{3,})/.exec(line)
    if (fm != null) {
      const ch = fm[1][0]
      if (!inFence) { inFence = true; fenceChar = ch }
      else if (ch === fenceChar) { inFence = false; fenceChar = '' }
      return line
    }
    if (inFence) return line

    return line.replace(/!\[([^\]\r\n]*)\]\(([^)\r\n]+)\)/g, (full, alt: string, inner: string) => {
      const { rawPath, titleSuffix } = splitMarkdownImageInner(inner)
      if (rawPath === '' || isRemoteOrDataImageTarget(rawPath)) return full

      const decoded = safeDecodeImageUri(rawPath).replace(/\\/g, '/').replace(/^\.\//, '')
      const ext = imageExtOfPath(decoded)
      if (!EDIT_UNIT_IMAGE_EXTS.has(ext)) return full

      const preferredSubdir: '_源/媒体' | '_源/图' = decoded.startsWith('_源/图/') ? '_源/图' : '_源/媒体'

      // 1) 目标路径本身已在项目 _源/ 下存在：直接使用并规范化分隔符与空格
      if (!isAbsolute(decoded) && !/^[A-Za-z]:\//.test(decoded) && !hasPathTraversalToken(decoded)) {
        const directAbs = resolvePath(join(projectDir, decoded))
        const hitInSource = resolveExistingImageFile(directAbs, sourceRoot)
        if (hitInSource != null) {
          const relNorm = relative(projRoot, hitInSource).replace(/\\/g, '/')
          const finalTarget = /\s/.test(relNorm)
            ? planCopyToProjectMedia(hitInSource, preferredSubdir)
            : relNorm
          if (finalTarget !== rawPath) rewrittenCount += 1
          return `![${alt}](${finalTarget}${titleSuffix})`
        }
        // 目标路径已在项目内（如 素材库/_im/...）存在：自动入库到 _源/媒体/
        const hitInProj = resolveExistingImageFile(directAbs, projRoot)
        if (hitInProj != null) {
          const destRel = planCopyToProjectMedia(hitInProj, preferredSubdir)
          if (destRel !== rawPath) rewrittenCount += 1
          return `![${alt}](${destRel}${titleSuffix})`
        }
      }

      // 2) 通过白名单定位（支持 home-im-uploads/、绝对路径、素材库/、_源/）
      const wlDirect = resolveWhitelistedAttachment(deps, decoded, projectDir, fallbackCwd)
      if (wlDirect.ok && EDIT_UNIT_IMAGE_EXTS.has(wlDirect.file.ext)) {
        const destRel = isStrictlyWithinDir(sourceRoot, wlDirect.file.abs) && !/\s/.test(relative(projRoot, wlDirect.file.abs))
          ? relative(projRoot, wlDirect.file.abs).replace(/\\/g, '/')
          : planCopyToProjectMedia(wlDirect.file.abs, preferredSubdir)
        if (destRel !== rawPath) rewrittenCount += 1
        return `![${alt}](${destRel}${titleSuffix})`
      }

      // 3) 按纯文件名在 _源/媒体、_源/图、素材库/_im、素材库/*、home-im-uploads 中兜底定位
      const base = basename(decoded)
      if (base !== '' && !hasPathTraversalToken(base)) {
        const inMedia = resolveExistingImageFile(resolvePath(join(projectDir, '_源', '媒体', base)), sourceRoot)
        if (inMedia != null) {
          const relNorm = relative(projRoot, inMedia).replace(/\\/g, '/')
          const finalTarget = /\s/.test(relNorm) ? planCopyToProjectMedia(inMedia, '_源/媒体') : relNorm
          if (finalTarget !== rawPath) rewrittenCount += 1
          return `![${alt}](${finalTarget}${titleSuffix})`
        }
        const inFig = resolveExistingImageFile(resolvePath(join(projectDir, '_源', '图', base)), sourceRoot)
        if (inFig != null) {
          const relNorm = relative(projRoot, inFig).replace(/\\/g, '/')
          const finalTarget = /\s/.test(relNorm) ? planCopyToProjectMedia(inFig, '_源/图') : relNorm
          if (finalTarget !== rawPath) rewrittenCount += 1
          return `![${alt}](${finalTarget}${titleSuffix})`
        }
        const wlBase = resolveWhitelistedAttachment(deps, base, projectDir, fallbackCwd)
        if (wlBase.ok && EDIT_UNIT_IMAGE_EXTS.has(wlBase.file.ext)) {
          const destRel = planCopyToProjectMedia(wlBase.file.abs, preferredSubdir)
          if (destRel !== rawPath) rewrittenCount += 1
          return `![${alt}](${destRel}${titleSuffix})`
        }
      }

      // 4) 找不到：若是原正文里本就存在的旧断链则放行；若是本次新引入的图片引用则拦截报错
      if (beforeTargets.has(rawPath) || beforeTargets.has(decoded)) {
        return full
      }
      missing.push(rawPath)
      return full
    })
  })

  if (missing.length > 0) {
    const samples = listAvailableImageSamples(deps, projectDir)
    const sampleHint = samples.length > 0
      ? `；当前可用图片：${samples.join('、')}`
      : '（请先在会话中上传/粘贴图片，或确认图片已放入项目素材库 / _源/媒体）'
    return {
      ok: false,
      error: `正文中新引用的图片未找到：${missing.join('、')}${sampleHint}`,
    }
  }

  return {
    ok: true,
    text: outLines.join('\n'),
    copyOps: [...copyMap.values()],
    rewrittenCount,
  }
}

function buildEditUnitTool(deps: HostToolsDeps): ToolDefinition {
  return defineTool({
    name: 'solution_edit_unit',
    description: '精准编辑或更新指定方案节点的正文并自动建立版本快照。修改前应先调用 solution_read_unit 读取原文（优先使用 mode="patch" 局部精准替换以保留既有表格与未改动段落）。Markdown 表格支持的单元格属性标记（渲染与导出时自动剥离不残留）：【合并左】（横向跨列）、【合并上】（纵向跨行）、【不合并】（表头关闭该列自动纵向合并）、【底纹=#RRGGBB】（6位十六进制，支持语义色别名：浅灰/#D9D9D9、中灰/#BFBFBF、深灰/#7F7F7F、浅蓝/#D9E1F2、浅绿/#E2EFDA、浅黄/#FFF2CC、浅红/#FCE4D6、无；甘特图进度格优先用【底纹=#7F7F7F】，如 `| 阶段一 | 【底纹=#7F7F7F】 |  |`）、【框线=上:双,下:双,左:无,右:无】、【对齐=左|中|右】、【垂直=顶|中|底】、【字体=黑体】、【字号=9pt】。在 IM 对话中强制跨轮 confirmToken 二次确认：首次调用省略 confirmed（或传 false，且不要传 dryRun=true）仅校验并返回改动预览、字数变化、confirmToken 与前端确认按钮，绝不落盘；须先结束本轮等待用户下一轮明确同意，再携带 confirmed=true 与 confirmToken 落盘（严禁同轮自批）。落盘前自动备份改前基线版本并归档新版本、把已确认节点转为待确认，同时自动重算 Markdown 表格公式并通知工作台实时刷新与云端同步。',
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
      confirmed: {
        type: 'boolean',
        description: '确认标志：IM 对话中须在用户下一轮明确同意后传 true；首次调用省略或传 false 时仅返回改动预览与 confirmToken',
      },
      confirmToken: {
        type: 'string',
        description: '跨轮确认令牌：由上一次待确认预览返回，确认落盘时原样回传（严禁同轮自批）',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean', required: true },
          needsConfirmation: { type: 'boolean' },
          confirmToken: { type: 'string' },
          preview: { type: 'string' },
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
        if (value.needsConfirmation === true) {
          const lines = [
            `【待用户确认】${value.preview ?? ''}`,
            `- 目标节点：${label}`,
            `- 预计变更：v${value.fromVersion ?? 0} → v${value.toVersion ?? 0}，字数 ${value.beforeChars ?? 0} → ${value.afterChars ?? 0}（${deltaTxt} 字，应用 ${value.appliedEdits ?? 0} 处修改${formulaTxt}）`,
          ]
          if (value.confirmToken) {
            lines.push(`- 授权令牌（confirmToken）：${value.confirmToken}`)
            lines.push('', '请立刻结束本轮回复，向用户展示以上改动预览并等待用户下一轮明确同意，再携带此 confirmToken 与 confirmed=true 落盘（严禁同轮自批）。')
          } else {
            lines.push('', '请先征求用户确认，同意后再传 confirmed=true 落盘。')
          }
          return textBlock(lines.join('\n'))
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

        const imgPlan = planEditUnitImages(deps, projectDir, beforeText, nextRaw, agentCwdOf(exec))
        if (!imgPlan.ok) {
          return { ok: false as const, error: imgPlan.error }
        }
        const recalc = recalculateMarkdownTables(imgPlan.text)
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

        const editGuard = checkImRequiredConfirmGuard(
          exec,
          'solution_edit_unit',
          {
            projectDir,
            unitId: node.id,
            mode,
            edits: mode === 'patch' ? patchEdits : undefined,
            content: mode !== 'patch' ? inputContent : undefined,
            allowLargeShrink,
          },
          args.confirmed,
          args.confirmToken,
        )
        if (!editGuard.ok) {
          const unchanged = hadPrev && nextText === beforeText
          const fromVersion = existingVer > 0 ? existingVer : (hadPrev ? 1 : 0)
          const toVersion = unchanged ? fromVersion : fromVersion + 1
          const deltaTxt = deltaChars >= 0 ? `+${deltaChars}` : String(deltaChars)
          return {
            ok: true as const,
            dryRun: false,
            needsConfirmation: true,
            confirmToken: editGuard.confirmToken,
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
            preview: `将修改节点「${hNum !== '' ? hNum + ' ' : ''}${node.title}（${node.id}）」正文（mode=${mode}，字数 ${beforeChars} → ${afterChars}，${deltaTxt} 字，应用 ${appliedEdits} 处修改${imgPlan.copyOps.length > 0 ? `，自动入库图片 ${imgPlan.copyOps.length} 张` : ''}${formulaFixed > 0 ? `，自动重算表格公式 ${formulaFixed} 处` : ''}${wasConfirmed ? '；该节点当前已确认，落盘后将转为待确认供红线对比' : ''}）${confirmBlockSuffix(editGuard)}`,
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
          for (const cp of imgPlan.copyOps) {
            mkdirSync(dirname(cp.destAbs), { recursive: true })
            writeFileAtomic(cp.destAbs, readFileSync(cp.srcAbs))
          }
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

      if (!lockedRes.ok || lockedRes.dryRun || ('needsConfirmation' in lockedRes && lockedRes.needsConfirmation === true)) {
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
    description: '纯 TS 外科式原位保真编辑方案项目中的 .xlsx 表格（100% 纯 TS，无损保留原样式/主题/图表/列宽/行高/合并区，自动重算同表与跨表公式并写入 fullCalcOnLoad="1"）。支持 set_cell / set_range / insert_rows / delete_rows / rename_sheet / add_sheet 六种原子操作；在 IM 对话中强制跨轮 confirmToken 二次确认：首次调用省略 confirmed（或传 false）仅返回逐格前后值预览与 confirmToken，绝不落盘，须先结束本轮等待用户下一轮明确同意，再携带 confirmed=true 与 confirmToken 落盘（严禁同轮自批）。若目标为项目板节点产物，落盘前自动备份基线版本、归档新版本、取消已确认、刷新预解析侧车并触发云同步。',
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
      confirmed: { type: 'boolean', description: '确认标志：IM 对话中须在用户下一轮明确同意后传 true；首次调用省略或传 false 时仅返回逐格变更预览与 confirmToken' },
      confirmToken: { type: 'string', description: '跨轮确认令牌：由上一次待确认预览返回，确认落盘时原样回传（严禁同轮自批）' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean', required: true },
          needsConfirmation: { type: 'boolean' },
          confirmToken: { type: 'string' },
          preview: { type: 'string' },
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
      presentationMeta: (_args, value) => (value.uiAction != null ? { uiAction: value.uiAction } : null),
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
        const tag = value.needsConfirmation === true
          ? '（待用户确认，未落盘）'
          : (value.dryRun === true ? '（预演 dryRun，未落盘）' : '（已原位落盘）')
        const lines: string[] = [
          value.needsConfirmation === true ? `【待用户确认】${value.preview ?? ''}` : `# Excel 编辑完成${tag}`,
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
        if (value.needsConfirmation === true) {
          if (value.confirmToken) {
            lines.push('', `- 授权令牌（confirmToken）：${value.confirmToken}`)
            lines.push('请立刻结束本轮回复，向用户展示以上逐格变更预览并等待用户下一轮明确同意，再携带此 confirmToken 与 confirmed=true 落盘（严禁同轮自批）。')
          } else {
            lines.push('', '请先征求用户确认，同意后再传 confirmed=true 落盘。')
          }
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

      const xlsxGuard = checkImRequiredConfirmGuard(
        exec,
        'solution_edit_xlsx',
        { projectDir, fileRel: targetRel, operations: ops },
        args.confirmed,
        args.confirmToken,
      )
      if (!xlsxGuard.ok) {
        try {
          const pre = editXlsxFile(targetAbs, ops, { dryRun: true })
          return {
            ok: true,
            needsConfirmation: true,
            confirmToken: xlsxGuard.confirmToken,
            project: projectDir,
            ...(targetNode != null ? { unitId: targetNode.id, title: targetNode.title } : {}),
            fileRel: targetRel,
            dryRun: false,
            modifiedSheets: pre.modifiedSheets,
            changedCells: pre.changedCells,
            recalculatedFormulas: pre.recalculatedFormulas,
            diffs: pre.diffs,
            warnings: pre.warnings,
            preview: `将原位修改表格「${targetRel}」（涉及工作表 ${pre.modifiedSheets.join('、') || '无'}，变更 ${pre.changedCells} 处单元格，重算 ${pre.recalculatedFormulas} 个公式）${confirmBlockSuffix(xlsxGuard)}`,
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

interface InstalledSkillEntry {
  name: string
  description: string
  source: 'workbench' | 'dsh'
  dir: string
  mdPath: string
}

function parseSkillSummaryFromMd(mdText: string): string {
  const clean = mdText.replace(/^\uFEFF/, '')
  const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(clean)
  if (fm != null) {
    const descLine = /^description\s*:\s*(.+)$/m.exec(fm[1])
    if (descLine != null) {
      return descLine[1].trim().replace(/^['"]|['"]$/g, '').slice(0, 260)
    }
  }
  for (const rawLine of clean.split(/\r?\n/)) {
    const t = rawLine.trim()
    if (t === '' || t === '---') continue
    if (t.startsWith('#')) return t.replace(/^#+\s*/, '').trim().slice(0, 200)
    return t.slice(0, 200)
  }
  return ''
}

function collectInstalledSkills(dataRoot: string | undefined): InstalledSkillEntry[] {
  const out: InstalledSkillEntry[] = []
  const seen = new Set<string>()
  const scanRoot = (rootDir: string, source: 'workbench' | 'dsh'): void => {
    const r = rootDir.trim()
    if (r === '' || !existsSync(r)) return
    let entries: Array<{ name: string; isDirectory(): boolean; isFile(): boolean }>
    try {
      entries = readdirSync(r, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of entries) {
      if (!e.isDirectory()) continue
      const name = String(e.name ?? '').trim()
      if (name === '' || name.startsWith('.') || seen.has(name.toLowerCase())) continue
      const dir = join(r, name)
      const mdPath = join(dir, 'SKILL.md')
      if (!existsSync(mdPath)) continue
      seen.add(name.toLowerCase())
      let description = ''
      try {
        const head = readFileSync(mdPath, 'utf8').slice(0, 4096)
        description = parseSkillSummaryFromMd(head)
      } catch { /* ignore */ }
      out.push({ name, description, source, dir, mdPath })
    }
  }
  if (dataRoot != null && dataRoot.trim() !== '') {
    scanRoot(join(dataRoot.trim(), 'skills'), 'workbench')
  }
  scanRoot(SKILLS_ROOT, 'dsh')
  out.sort((a, b) => a.name.localeCompare(b.name))
  return out
}

function listSkillBundleFiles(skillDir: string, limit = 60): string[] {
  const out: string[] = []
  const skip = new Set(['node_modules', '.git', '__pycache__', '.DS_Store'])
  const walk = (cur: string): void => {
    if (out.length >= limit) return
    let entries: Array<{ name: string; isDirectory(): boolean; isFile(): boolean }>
    try {
      entries = readdirSync(cur, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of entries) {
      if (out.length >= limit) return
      const n = String(e.name ?? '')
      if (n === '' || n.startsWith('.') || skip.has(n)) continue
      const abs = join(cur, n)
      if (e.isDirectory()) {
        walk(abs)
      } else if (e.isFile()) {
        const rel = relative(skillDir, abs).replace(/\\/g, '/')
        if (rel !== 'SKILL.md') out.push(rel)
      }
    }
  }
  walk(skillDir)
  return out
}

function buildReadSkillTool(deps: HostToolsDeps): ToolDefinition {
  const skillItemSchema = {
    type: 'object',
    additionalProperties: false,
    properties: {
      name: { type: 'string', required: true },
      description: { type: 'string', required: true },
      source: { type: 'string', required: true },
      resourceCount: { type: 'integer', required: true },
    },
  } as const

  return defineTool({
    name: 'solution_read_skill',
    description: '列出或读取工作台已安装的技能规范（兼容工作台私有 skills 与 ~/.dsh/skills 宿主技能）。在绘制/修改 SVG 矢量图、编写专业章节或执行特定规范任务前，应先调用本工具查阅对应技能的 SKILL.md 及附带参考/模板文件，严格按技能规范执行。省略 name 时列出全部可用技能；传入 name 读取该技能完整 SKILL.md 与附带文件清单；同时传入 name 与 file 读取技能目录内的具体参考/模板文件。',
    parameters: {
      name: { type: 'string', description: '可选：技能名称（省略时列出全部可用技能）' },
      query: { type: 'string', description: '可选：列出技能时的关键词过滤（如 "svg" / "拓扑" / "架构"）' },
      file: { type: 'string', description: '可选：技能目录内的附带文件相对路径（如 "references/style.md"），仅在传入 name 时有效' },
      offset: { type: 'integer', description: '可选：读取长文件时的字符偏移，默认 0' },
      maxChars: { type: 'integer', description: '可选：单次最大返回字符数，默认 24000，上限 60000' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean', required: true },
          error: { type: 'string' },
          mode: { type: 'string' },
          skills: { type: 'array', items: skillItemSchema },
          name: { type: 'string' },
          source: { type: 'string' },
          file: { type: 'string' },
          content: { type: 'string' },
          totalChars: { type: 'integer' },
          offset: { type: 'integer' },
          truncated: { type: 'boolean' },
          nextOffset: { type: 'integer' },
          resources: { type: 'array', items: { type: 'string' } },
        },
      },
      render: (_args, value) => {
        if (!value.ok) return textBlock(`读取技能失败：${value.error ?? '未知错误'}`)
        if (value.mode === 'list') {
          const list = value.skills ?? []
          if (list.length === 0) return textBlock('当前未找到匹配的已安装技能。')
          const lines = [`# 可用技能列表（共 ${list.length} 个）`]
          for (const s of list) {
            lines.push(`- **${s.name}**（${s.source === 'workbench' ? '工作台技能' : 'DSH 技能'}${s.resourceCount > 0 ? ` · 含 ${s.resourceCount} 个附带文件` : ''}）：${s.description || '无简介'}`)
          }
          lines.push('', '提示：传入 `name` 调用 `solution_read_skill` 读取完整 SKILL.md 规范。')
          return textBlock(lines.join('\n'))
        }
        const lines = [
          `# 技能规范：${value.name ?? ''} / ${value.file ?? 'SKILL.md'}`,
          `（总字符 ${value.totalChars ?? 0}，偏移 ${value.offset ?? 0}${value.truncated ? `，已截断，可传 offset=${value.nextOffset ?? 0} 续读` : ''}）`,
          '',
          value.content ?? '',
        ]
        if (value.resources != null && value.resources.length > 0) {
          lines.push('', `## 附带参考/模板文件（共 ${value.resources.length} 个，可传 file 参数读取）`)
          for (const r of value.resources) lines.push(`- ${r}`)
        }
        return textBlock(lines.join('\n'))
      },
    },
    isConcurrencySafe: () => true,
    execute: async (args, exec) => {
      assertNotScopedSubagent('solution_read_skill', exec)
      const allSkills = collectInstalledSkills(deps.dataRoot)
      const nameQ = String(args.name ?? '').trim()
      const query = String(args.query ?? '').trim().toLowerCase()
      const fileQ = String(args.file ?? '').trim()
      const offset = Math.max(0, Math.floor(Number(args.offset ?? 0) || 0))
      const maxChars = Math.min(60000, Math.max(500, Math.floor(Number(args.maxChars ?? 24000) || 24000)))

      if (nameQ === '') {
        const filtered = query === ''
          ? allSkills
          : allSkills.filter((s) => s.name.toLowerCase().includes(query) || s.description.toLowerCase().includes(query))
        return {
          ok: true,
          mode: 'list',
          skills: filtered.map((s) => ({
            name: s.name,
            description: s.description,
            source: s.source,
            resourceCount: listSkillBundleFiles(s.dir, 60).length,
          })),
        }
      }

      const lower = nameQ.toLowerCase()
      const hit = allSkills.find((s) => s.name.toLowerCase() === lower)
        ?? allSkills.find((s) => s.name.toLowerCase().includes(lower))
      if (hit == null) {
        return {
          ok: false,
          error: `未找到技能「${nameQ}」。当前可用技能：${allSkills.map((s) => s.name).join('、') || '（无）'}`,
        }
      }

      let targetAbs = hit.mdPath
      let targetRel = 'SKILL.md'
      if (fileQ !== '') {
        if (fileQ.startsWith('\\\\') || fileQ.startsWith('//') || hasPathTraversalToken(fileQ) || isAbsolute(fileQ) || /^[A-Za-z]:[\\/]/.test(fileQ)) {
          return { ok: false, error: 'file 参数必须为技能目录内的相对路径，禁止路径穿越' }
        }
        const normRel = fileQ.replace(/\\/g, '/').replace(/^\.\//, '')
        const resolved = resolvePath(join(hit.dir, normRel))
        if (!isStrictlyWithinDir(hit.dir, resolved) || !existsSync(resolved)) {
          return { ok: false, error: `技能「${hit.name}」内不存在文件：${normRel}` }
        }
        targetAbs = resolved
        targetRel = normRel
      }

      try {
        const st = statSync(targetAbs)
        if (!st.isFile()) return { ok: false, error: `目标不是文件：${targetRel}` }
        if (st.size > 512 * 1024) return { ok: false, error: `文件过大（${Math.round(st.size / 1024)} KB），超出单次读取上限 512 KB` }
        const raw = readFileSync(targetAbs, 'utf8')
        const slice = raw.slice(offset, offset + maxChars)
        const truncated = offset + slice.length < raw.length
        const resources = fileQ === '' ? listSkillBundleFiles(hit.dir, 60) : undefined
        return {
          ok: true,
          mode: 'read',
          name: hit.name,
          source: hit.source,
          file: targetRel,
          content: slice,
          totalChars: raw.length,
          offset,
          truncated,
          ...(truncated ? { nextOffset: offset + slice.length } : {}),
          ...(resources != null ? { resources } : {}),
        }
      } catch (e) {
        return { ok: false, error: `读取技能文件失败：${e instanceof Error ? e.message : String(e)}` }
      }
    },
  })
}

function inspectSvgMeta(xml: string): { viewBox: string; width: string; height: string; textCount: number; elemCount: number } {
  const openTag = /<svg\b([^>]*)>/i.exec(xml)?.[1] ?? ''
  const attr = (k: string): string => {
    const m = new RegExp(`\\b${k}\\s*=\\s*["']([^"']+)["']`, 'i').exec(openTag)
    return m?.[1]?.trim() ?? ''
  }
  const textCount = (xml.match(/<text\b/gi) ?? []).length
  const elemCount = (xml.match(/<(?:rect|circle|ellipse|line|polyline|polygon|path|text|g|image)\b/gi) ?? []).length
  return {
    viewBox: attr('viewBox'),
    width: attr('width'),
    height: attr('height'),
    textCount,
    elemCount,
  }
}

function validateSvgContent(xml: string): string | null {
  const trimmed = xml.trim()
  if (trimmed === '') return 'SVG 内容不能为空'
  if (!/<svg(?:\s|>)/i.test(trimmed) || !/<\/svg\s*>/i.test(trimmed)) {
    return 'SVG 内容必须包含完整的 <svg ...> 与 </svg> 根标签'
  }
  if (/<script\b/i.test(trimmed) || /javascript\s*:/i.test(trimmed)) {
    return '出于安全策略，SVG 内容禁止包含 <script> 标签或 javascript: 链接'
  }
  if (Buffer.byteLength(trimmed, 'utf8') > 4 * 1024 * 1024) {
    return 'SVG 文件体积超过 4 MB 上限'
  }
  return null
}

function extractSvgRefsFromMarkdown(md: string): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  const re = /!\[[^\]]*\]\(\s*([^)\s]+\.svg)(?:\s+"[^"]*")?\s*\)/gi
  let m: RegExpExecArray | null
  while ((m = re.exec(md)) != null) {
    const rel = String(m[1] ?? '').trim().replace(/\\/g, '/').replace(/^\.\//, '')
    if (rel === '' || /^https?:/i.test(rel) || seen.has(rel.toLowerCase())) continue
    seen.add(rel.toLowerCase())
    out.push(rel)
  }
  return out
}

function buildEditSvgTool(deps: HostToolsDeps): ToolDefinition {
  const svgPatchEditSchema = {
    type: 'object',
    additionalProperties: false,
    properties: {
      oldText: { type: 'string', required: true, description: '待替换的原始 SVG 片段（须精确匹配）' },
      newText: { type: 'string', required: true, description: '替换后的新 SVG 片段' },
      replaceAll: { type: 'boolean', description: '可选：默认 false（要求唯一命中）；为 true 时替换全部命中' },
    },
  } as const

  return defineTool({
    name: 'solution_edit_svg',
    description: '安全读取、局部 patch 修改或整图创建/替换方案项目中的 .svg 矢量图（支持独立图节点与章节正文内嵌的 _源/图/*.svg、_源/媒体/*.svg）。绘制或大改 SVG 前，应先调用 solution_read_skill 查阅已安装的绘图技能规范（严格按技能规范画图）。mode="read" 读取完整 SVG 源码；mode="patch" 对已有 SVG 做精准局部替换；mode="replace" 整图新建或覆盖 SVG。在 IM 对话中，patch/replace 强制跨轮 confirmToken 二次确认：首次调用省略 confirmed 仅校验并返回预览、confirmToken 与前端确认按钮，等待用户同意后再落盘。若关联项目板节点，落盘自动备份基线版本、归档新版本、取消已确认并触发工作台实时刷新与云同步。',
    parameters: {
      project: { type: 'string', description: '可选：目标方案项目名称或路径标识（省略时按当前会话目录自动匹配）' },
      unit: { type: 'string', description: '可选（与 file 二选一或合用）：目标图节点或引用该 SVG 的章节节点 unitId / 章节号 / 标题' },
      file: { type: 'string', description: '可选（与 unit 二选一或合用）：项目内 _源/... 或 素材库/... 相对路径（仅限 .svg，如 "_源/图/网络拓扑图.svg"）' },
      mode: { type: 'string', required: true, enum: ['read', 'patch', 'replace'], description: '必填：read=读取 SVG 源码；patch=局部精准替换；replace=整图新建或覆盖' },
      edits: { type: 'array', items: svgPatchEditSchema, description: 'mode="patch" 时必填：局部替换数组（1–100 条）' },
      content: { type: 'string', description: 'mode="replace" 时必填：完整合法的 <svg ...>...</svg> 源码' },
      offset: { type: 'integer', description: 'mode="read" 时可选：字符偏移，默认 0' },
      maxChars: { type: 'integer', description: 'mode="read" 时可选：单次最大返回字符数，默认 24000，上限 60000' },
      dryRun: { type: 'boolean', description: '可选：默认 false；为 true 时仅校验并返回变更摘要，绝不落盘' },
      note: { type: 'string', description: '可选：版本历史备注，默认 "AI 修订 SVG"' },
      confirmed: { type: 'boolean', description: '确认标志：IM 对话中须在用户下一轮明确同意后传 true' },
      confirmToken: { type: 'string', description: '跨轮确认令牌：由上一次待确认预览返回，确认落盘时原样回传（严禁同轮自批）' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean', required: true },
          needsConfirmation: { type: 'boolean' },
          confirmToken: { type: 'string' },
          preview: { type: 'string' },
          error: { type: 'string' },
          projectCandidates: { type: 'array', items: projectCandidateSchema },
          unitCandidates: { type: 'array', items: unitCandidateSchema },
          project: { type: 'string' },
          unitId: { type: 'string' },
          title: { type: 'string' },
          fileRel: { type: 'string' },
          mode: { type: 'string' },
          created: { type: 'boolean' },
          dryRun: { type: 'boolean' },
          content: { type: 'string' },
          totalChars: { type: 'integer' },
          offset: { type: 'integer' },
          truncated: { type: 'boolean' },
          nextOffset: { type: 'integer' },
          viewBox: { type: 'string' },
          sizeBefore: { type: 'integer' },
          sizeAfter: { type: 'integer' },
          appliedEdits: { type: 'integer' },
          textCount: { type: 'integer' },
          elemCount: { type: 'integer' },
          version: { type: 'integer' },
          previousVersion: { type: 'integer' },
          uiAction: uiActionSchema,
        },
      },
      presentationMeta: (_args, value) => (value.uiAction != null ? { uiAction: value.uiAction } : null),
      render: (_args, value) => {
        if (!value.ok) {
          const lines = [`SVG 操作失败：${value.error ?? '未知错误'}`]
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
        if (value.mode === 'read') {
          const lines = [
            `# SVG 源码：${value.fileRel ?? ''}${value.unitId ? `（节点 ${value.unitId}${value.title ? ` · ${value.title}` : ''}）` : ''}`,
            `- viewBox：${value.viewBox || '未声明'} ｜ 文本节点：${value.textCount ?? 0} ｜ 图形元素：${value.elemCount ?? 0} ｜ 总字符：${value.totalChars ?? 0}${value.truncated ? `（已截断，可传 offset=${value.nextOffset ?? 0} 续读）` : ''}`,
            '',
            '```xml',
            value.content ?? '',
            '```',
          ]
          return textBlock(lines.join('\n'))
        }
        const tag = value.needsConfirmation === true
          ? '（待用户确认，未落盘）'
          : (value.dryRun === true ? '（预演 dryRun，未落盘）' : '（已落盘）')
        const lines = [
          value.needsConfirmation === true ? `【待用户确认】${value.preview ?? ''}` : `# SVG ${value.created ? '创建' : '修订'}完成${tag}`,
          `- 文件：${value.fileRel ?? ''}${value.unitId ? `（节点 ${value.unitId}${value.title ? ` · ${value.title}` : ''}）` : ''}`,
          `- 画布 viewBox：${value.viewBox || '未声明'} ｜ 文本节点：${value.textCount ?? 0} ｜ 图形元素：${value.elemCount ?? 0} ｜ 体积：${value.sizeBefore ?? 0} → ${value.sizeAfter ?? 0} 字节`,
        ]
        if (value.appliedEdits != null && value.appliedEdits > 0) {
          lines.push(`- 局部替换：命中并应用 ${value.appliedEdits} 处`)
        }
        if (value.version != null && value.version > 0) {
          lines.push(`- 版本归档：v${value.previousVersion ?? 0} → v${value.version}`)
        }
        if (value.needsConfirmation === true) {
          if (value.confirmToken) {
            lines.push('', `- 授权令牌（confirmToken）：${value.confirmToken}`)
            lines.push('请立刻结束本轮回复，向用户展示以上 SVG 改动摘要并等待用户下一轮明确同意，再携带此 confirmToken 与 confirmed=true 落盘（严禁同轮自批）。')
          } else {
            lines.push('', '请先征求用户确认，同意后再传 confirmed=true 落盘。')
          }
        }
        return textBlock(lines.join('\n'))
      },
    },
    isConcurrencySafe: (args) => String((args as { mode?: unknown })?.mode ?? '') === 'read',
    execute: async (args, exec) => {
      assertNotScopedSubagent('solution_edit_svg', exec)
      const resolvedProj = resolveRegisteredProject(deps, args.project, agentCwdOf(exec))
      if (!resolvedProj.ok) {
        return { ok: false, error: resolvedProj.error, projectCandidates: resolvedProj.candidates }
      }
      const projectDir = resolvedProj.entry.dir
      const mode = String(args.mode ?? '').trim() as 'read' | 'patch' | 'replace'
      if (mode !== 'read' && mode !== 'patch' && mode !== 'replace') {
        return { ok: false, error: 'mode 必须为 read / patch / replace 之一' }
      }
      const unitQuery = String(args.unit ?? '').trim()
      const fileQuery = String(args.file ?? '').trim()
      if (unitQuery === '' && fileQuery === '') {
        return { ok: false, error: '请提供 unit（图节点或引用该图的章节节点）或 file（项目内 _源/... 或 素材库/... 的 .svg 相对路径）' }
      }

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

      const resolveRelSvg = (rawRel: string): { ok: true; abs: string; rel: string } | { ok: false; error: string } => {
        if (rawRel.startsWith('\\\\') || rawRel.startsWith('//') || hasPathTraversalToken(rawRel)) {
          return { ok: false, error: '文件路径包含非法穿越或 UNC 前缀，已拒绝访问' }
        }
        if (isAbsolute(rawRel) || /^[A-Za-z]:[\\/]/.test(rawRel)) {
          return { ok: false, error: 'file 参数仅支持项目内 _源/... 或 素材库/... 相对路径' }
        }
        const normRel = rawRel.replace(/\\/g, '/').replace(/^\.\//, '')
        if (!normRel.toLowerCase().endsWith('.svg')) {
          return { ok: false, error: `solution_edit_svg 仅支持 .svg 文件：${normRel}` }
        }
        const topSeg = normRel.split('/')[0] ?? ''
        if (topSeg !== '_源' && topSeg !== '素材库') {
          return { ok: false, error: 'file 参数仅允许访问项目内 _源/ 或 素材库/ 目录下的 .svg 文件' }
        }
        const allowedRoot = resolvePath(join(projectDir, topSeg))
        const abs = resolvePath(join(projectDir, normRel))
        if (!isStrictlyWithinDir(allowedRoot, abs)) {
          return { ok: false, error: `目标 .svg 路径越界：${normRel}` }
        }
        return { ok: true, abs, rel: normRel }
      }

      if (unitQuery !== '') {
        const hit = resolveNodeOrModuleInBoard(board, unitQuery, nums)
        if (!hit.ok) {
          return { ok: false, error: hit.error, unitCandidates: hit.candidates }
        }
        if (hit.node.type === 'module') {
          return { ok: false, error: `「${hit.node.title}」是章节目录而非具体节点，请指定具体图节点或章节节点` }
        }
        targetNode = hit.node
        const nodeOutRel = String(hit.node.output ?? '').trim().replace(/\\/g, '/')
        if (fileQuery !== '') {
          const rf = resolveRelSvg(fileQuery)
          if (!rf.ok) return { ok: false, error: rf.error }
          targetAbs = rf.abs
          targetRel = rf.rel
        } else if (nodeOutRel.toLowerCase().endsWith('.svg')) {
          const abs = outputAbs(projectDir, nodeOutRel)
          if (abs === '' || !isStrictlyWithinDir(projectDir, abs)) {
            return { ok: false, error: `节点 SVG 路径无效或越界：${nodeOutRel}` }
          }
          targetAbs = abs
          targetRel = nodeOutRel
        } else {
          // 节点正文是 .md：尝试自动识别其内嵌引用的 .svg
          const mdAbs = outputAbs(projectDir, nodeOutRel)
          if (mdAbs === '' || !existsSync(mdAbs)) {
            return { ok: false, error: `节点「${hit.node.title}」不是独立 .svg 图节点且正文尚未生成，请同时传 file 指定要创建/编辑的 _源/图/xxx.svg 路径` }
          }
          const mdText = readFileSync(mdAbs, 'utf8')
          const refs = extractSvgRefsFromMarkdown(mdText)
          if (refs.length === 0) {
            return { ok: false, error: `节点「${hit.node.title}」正文中未引用 .svg 图片；如需新建 SVG 图并插入正文，请传 file="_源/图/xxx.svg" 创建后再用 solution_edit_unit 插入` }
          }
          if (refs.length > 1) {
            return { ok: false, error: `节点「${hit.node.title}」引用了多张 SVG，请通过 file 参数明确指定其中一张：${refs.join('、')}` }
          }
          const rf = resolveRelSvg(refs[0])
          if (!rf.ok) return { ok: false, error: rf.error }
          targetAbs = rf.abs
          targetRel = rf.rel
        }
      } else {
        const rf = resolveRelSvg(fileQuery)
        if (!rf.ok) return { ok: false, error: rf.error }
        targetAbs = rf.abs
        targetRel = rf.rel
        const normKey = targetRel.toLowerCase()
        targetNode = board.nodes.find((n) => String(n.output ?? '').trim().replace(/\\/g, '/').toLowerCase() === normKey) ?? null
      }

      if (mode === 'read') {
        if (!existsSync(targetAbs)) {
          return { ok: false, error: `SVG 文件不存在：${targetRel}` }
        }
        try {
          const raw = readFileSync(targetAbs, 'utf8')
          const meta = inspectSvgMeta(raw)
          const offset = Math.max(0, Math.floor(Number(args.offset ?? 0) || 0))
          const maxChars = Math.min(60000, Math.max(500, Math.floor(Number(args.maxChars ?? 24000) || 24000)))
          const slice = raw.slice(offset, offset + maxChars)
          const truncated = offset + slice.length < raw.length
          return {
            ok: true,
            mode: 'read',
            project: projectDir,
            ...(targetNode != null ? { unitId: targetNode.id, title: targetNode.title } : {}),
            fileRel: targetRel,
            content: slice,
            totalChars: raw.length,
            offset,
            truncated,
            ...(truncated ? { nextOffset: offset + slice.length } : {}),
            viewBox: meta.viewBox,
            textCount: meta.textCount,
            elemCount: meta.elemCount,
          }
        } catch (e) {
          return { ok: false, error: `读取 SVG 失败：${e instanceof Error ? e.message : String(e)}` }
        }
      }

      const existed = existsSync(targetAbs)
      const prevText = existed ? readFileSync(targetAbs, 'utf8') : ''
      const sizeBefore = Buffer.byteLength(prevText, 'utf8')
      let nextText = ''
      let appliedEdits = 0

      if (mode === 'patch') {
        if (!existed) {
          return { ok: false, error: `SVG 文件不存在，无法 patch：${targetRel}（新建请改用 mode="replace"）` }
        }
        const edits = Array.isArray(args.edits) ? (args.edits as Array<{ oldText?: unknown; newText?: unknown; replaceAll?: unknown }>) : []
        if (edits.length === 0 || edits.length > 100) {
          return { ok: false, error: 'mode="patch" 时 edits 必须为 1–100 条非空数组' }
        }
        let cur = prevText
        for (let i = 0; i < edits.length; i += 1) {
          const oldText = String(edits[i]?.oldText ?? '')
          const newText = String(edits[i]?.newText ?? '')
          const replaceAll = edits[i]?.replaceAll === true
          if (oldText === '') return { ok: false, error: `edits[${i}].oldText 不能为空` }
          const firstIdx = cur.indexOf(oldText)
          if (firstIdx < 0) {
            return { ok: false, error: `edits[${i}] 未在 ${targetRel} 中找到匹配片段（请先调用 solution_edit_svg(mode="read") 核对精确 XML 字符）` }
          }
          if (replaceAll) {
            const parts = cur.split(oldText)
            appliedEdits += parts.length - 1
            cur = parts.join(newText)
          } else {
            const secondIdx = cur.indexOf(oldText, firstIdx + oldText.length)
            if (secondIdx >= 0) {
              return { ok: false, error: `edits[${i}] 在 ${targetRel} 中命中多处，请补充更多上下文使其唯一，或传 replaceAll=true` }
            }
            cur = cur.slice(0, firstIdx) + newText + cur.slice(firstIdx + oldText.length)
            appliedEdits += 1
          }
        }
        nextText = cur
      } else {
        const rawContent = String(args.content ?? '').trim()
        if (rawContent === '') {
          return { ok: false, error: 'mode="replace" 时 content 不能为空' }
        }
        nextText = rawContent + '\n'
      }

      const validErr = validateSvgContent(nextText)
      if (validErr != null) {
        return { ok: false, error: validErr }
      }
      if (existed && nextText === prevText) {
        return { ok: false, error: '修改后的 SVG 内容与原文件完全一致，无需写入' }
      }

      const meta = inspectSvgMeta(nextText)
      const sizeAfter = Buffer.byteLength(nextText, 'utf8')
      const dryRun = args.dryRun === true
      const note = String(args.note ?? '').trim() || 'AI 修订 SVG'

      if (dryRun) {
        return {
          ok: true,
          mode,
          project: projectDir,
          ...(targetNode != null ? { unitId: targetNode.id, title: targetNode.title } : {}),
          fileRel: targetRel,
          created: !existed,
          dryRun: true,
          viewBox: meta.viewBox,
          sizeBefore,
          sizeAfter,
          ...(appliedEdits > 0 ? { appliedEdits } : {}),
          textCount: meta.textCount,
          elemCount: meta.elemCount,
        }
      }

      const svgGuard = checkImRequiredConfirmGuard(
        exec,
        'solution_edit_svg',
        { projectDir, fileRel: targetRel, mode, sizeAfter, hash: createHash('sha256').update(nextText).digest('hex').slice(0, 16) },
        args.confirmed,
        args.confirmToken,
      )
      if (!svgGuard.ok) {
        return {
          ok: true,
          needsConfirmation: true,
          confirmToken: svgGuard.confirmToken,
          mode,
          project: projectDir,
          ...(targetNode != null ? { unitId: targetNode.id, title: targetNode.title } : {}),
          fileRel: targetRel,
          created: !existed,
          dryRun: false,
          viewBox: meta.viewBox,
          sizeBefore,
          sizeAfter,
          ...(appliedEdits > 0 ? { appliedEdits } : {}),
          textCount: meta.textCount,
          elemCount: meta.elemCount,
          preview: `将${existed ? '修改' : '新建'} SVG 矢量图「${targetRel}」（${meta.viewBox ? `viewBox ${meta.viewBox}，` : ''}${meta.elemCount} 个图形元素，${sizeBefore} → ${sizeAfter} 字节）${confirmBlockSuffix(svgGuard)}`,
        }
      }

      try {
        const execResult = await withLock(projectDir, () => {
          const curBoard = load(projectDir).board
          const liveNode = targetNode != null
            ? (curBoard.nodes.find((n) => n.id === targetNode!.id) ?? null)
            : null
          const isDirectSvgNode = liveNode != null
            && String(liveNode.output ?? '').trim().replace(/\\/g, '/').toLowerCase() === targetRel.toLowerCase()
          let prevVer = 0
          if (isDirectSvgNode && liveNode != null && existed) {
            const first = ensureFirstVersion(projectDir, liveNode)
            const curList = listVersions(projectDir, liveNode.id)
            prevVer = curList.versions.length > 0 ? curList.versions[curList.versions.length - 1].n : (first?.n ?? 0)
          }

          mkdirSync(dirname(targetAbs), { recursive: true })
          writeFileAtomic(targetAbs, nextText, 'utf8')

          let nextVer = prevVer
          if (isDirectSvgNode && liveNode != null) {
            const arch = archiveVersion(projectDir, liveNode, 'manual', liveNode.attempts ?? 0, { force: true, note })
            if (arch != null) nextVer = arch.n
            if (liveNode.confirmed === true) {
              liveNode.confirmed = false
              liveNode.updatedAt = new Date().toISOString()
              save(projectDir, curBoard, { actor: 'solution:edit-svg' })
            }
          }
          return { prevVer, nextVer, liveNode }
        })

        invalidateStateSnapshot(projectDir)
        deps.cloudDaemon?.notifyLocalProjectWrite(projectDir)

        const { prevVer, nextVer, liveNode } = execResult
        return {
          ok: true,
          mode,
          project: projectDir,
          ...(liveNode != null ? { unitId: liveNode.id, title: liveNode.title } : {}),
          fileRel: targetRel,
          created: !existed,
          dryRun: false,
          viewBox: meta.viewBox,
          sizeBefore,
          sizeAfter,
          ...(appliedEdits > 0 ? { appliedEdits } : {}),
          textCount: meta.textCount,
          elemCount: meta.elemCount,
          ...(nextVer > 0 ? { version: nextVer, previousVersion: prevVer } : {}),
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
        return { ok: false, error: `写入 SVG 失败：${e instanceof Error ? e.message : String(e)}` }
      }
    },
  })
}

/** 为支持二次确认的写工具统一挂接前端「确认执行 / 取消」直调落盘动作 */
function wrapConfirmableTool(tool: ToolDefinition): ToolDefinition {
  const rawExec = tool.execute
  return {
    ...tool,
    execute: async (args: unknown, exec?: unknown) => {
      const res = await rawExec(args as never, exec as never)
      if (res != null && typeof res === 'object') {
        const obj = res as {
          ok?: unknown
          needsConfirmation?: unknown
          confirmToken?: unknown
          preview?: unknown
          uiAction?: ChatUiAction
        }
        const token = typeof obj.confirmToken === 'string' ? obj.confirmToken.trim() : ''
        if (obj.ok === true && obj.needsConfirmation === true && token !== '') {
          const entry = pendingLibraryConfirms[token]
          const previewText = typeof obj.preview === 'string' ? obj.preview.trim() : ''
          if (entry != null) {
            entry.toolName = tool.name
            entry.preview = previewText
            entry.commit = async () => {
              const argsObj = args != null && typeof args === 'object' ? (args as { [k: string]: unknown }) : {}
              const execObj = exec != null && typeof exec === 'object' ? (exec as { [k: string]: unknown }) : {}
              const commitRes = await rawExec(
                {
                  ...argsObj,
                  ...(argsObj.dryRun === true ? { dryRun: false } : {}),
                  confirmed: true,
                  confirmToken: token,
                } as never,
                { ...execObj, __directUserConfirm: true } as never,
              )
              return commitRes as PendingConfirmCommitResult
            }
          }
          if (obj.uiAction == null) {
            const confirmUiAction: ChatUiAction = {
              kind: 'confirm_action',
              label: '确认执行',
              confirmToken: token,
              ...(previewText !== '' ? { confirmPreview: previewText.slice(0, 160) } : {}),
              confirmStatus: 'pending',
            }
            return { ...obj, uiAction: confirmUiAction }
          }
        }
      }
      return res
    },
  }
}

/** 构造方案工作台全部 13 个 DSH 原生工具定义 */
export function createSolutionHostTools(deps: HostToolsDeps): ToolDefinition[] {
  return [
    buildListProjectsTool(deps),
    buildProjectSnapshotTool(deps),
    buildReadUnitTool(deps),
    wrapConfirmableTool(buildAddUnitNoteTool(deps)),
    buildCheckTableFormulasTool(deps),
    buildLibraryQueryTool(deps),
    wrapConfirmableTool(buildCreateProjectTool(deps)),
    wrapConfirmableTool(buildProjectActionTool(deps)),
    wrapConfirmableTool(buildLibraryActionTool(deps)),
    buildReadAttachmentTool(deps),
    wrapConfirmableTool(buildImportProjectTool(deps)),
    wrapConfirmableTool(buildEditUnitTool(deps)),
    wrapConfirmableTool(buildEditXlsxTool(deps)),
    wrapConfirmableTool(buildEditSvgTool(deps)),
    buildReadSkillTool(deps),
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
