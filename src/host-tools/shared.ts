/**
 * 工作台助手原生工具共享底座：依赖契约、项目/节点/场景/白名单附件解析、多模态图片元数据与表格公式核验辅助。
 */
import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, realpathSync, statSync } from 'node:fs'
import { basename, dirname, extname, isAbsolute, join, relative, resolve as resolvePath } from 'node:path'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { extractAiSlotsWithContext } from '../aislot.js'
import { outputAbs, projectKey, withinDialog } from '../artifact.js'
import { limitsFrom, type AttachmentService, type ImageMediaType } from '../attach.js'
import type { CloudSyncDaemon } from '../cloudsync-daemon.js'
import type { DriverDeps } from '../driver.js'
import type { ExportPdfOpts } from '../pdfexport.js'
import type { SpawnFn } from '../spawn.js'
import { addUnit } from '../edit.js'
import { isInside } from '../editmedia.js'
import { formOutputAbs, formOutputRel } from '../form.js'
import { colIndexToLetters, parseCellCoord, parseFormulaMapJson, recalculateTableGrid, type TableFormulaMap } from '../formula.js'
import { parseFramework } from '../framework.js'
import { parseImageInfo } from '../ooxml.js'
import { headingNumbersOf, type HeadingNumbers } from '../outline.js'
import { readScopeOf } from '../readscope.js'
import { listDialogs, type DialogEntry } from '../routes/dialogs.js'
import { safeDialogName } from '../routes/shared.js'
import { parseScenario, resolveFrom, scanScenarioRoots, type Scenario } from '../scenario.js'
import { isDeliverableNode, type Board, type Unit } from '../schema.js'
import { extractTemplateVars, previewVars, type VarTable } from '../snippet.js'
import type { Event } from '../store.js'
import type { UsageEntry } from '../usage.js'
import type { WorkspaceBridge } from '../workspaces.js'
import { renderXlsxForEdit, searchXlsxWorkbook } from '../xlsxedit.js'
import { parseXlsxFile } from '../xlsxparse.js'

export interface HostToolsDeps {
  stateDir: string
  dataRoot?: string
  sharedRoot?: string
  dialogsRoot: string
  projectRoot: string
  scenarioRoots: string[]
  workspaces?: WorkspaceBridge
  driver?: DriverDeps
  spawn?: SpawnFn
  hostConvertPdf?: ExportPdfOpts['hostConvert']
  platform?: NodeJS.Platform
  usage?: {
    read: (sessionId: string) => Promise<UsageEntry | null>
  }
  cloudDaemon?: Pick<CloudSyncDaemon, 'notifyLocalProjectWrite'>
    & Partial<Pick<CloudSyncDaemon, 'notifyLocalAssetsWrite' | 'onProjectRenamedLocally'>>
  resolveScenario?: (board: Board) => Scenario | null
  log?: (msg: string, data?: Record<string, unknown>) => void
}

export interface HostToolsRegistryLike {
  get?(name: string, scope?: unknown): unknown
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
  'solution_personal_notes',
  'solution_search_units',
  'solution_eval_calc',
  'solution_versions',
  'solution_revisions',
  'solution_knowledge',
  'solution_originals',
] as const

export type SolutionHostToolName = (typeof SOLUTION_HOST_TOOL_NAMES)[number]

export interface ProjectCandidate {
  name: string
  project: string
  scenario: string
}

export interface UnitCandidate {
  unitId: string
  title: string
  status: string
  headingNum?: string
  parentTitle?: string
  type?: string
}

export interface ProjectProgressStats {
  totalNodes: number
  done: number
  doing: number
  pendingConfirm: number
  blocked: number
  pending: number
}

const FORMULA_ERR_CODES: readonly string[] = ['#REF!', '#DIV/0!', '#CYCLE!', '#NUM!', '#ERROR!', '#VALUE!', '#NAME?']

export function textBlock(text: string): [{ type: 'text'; text: string }] {
  return [{ type: 'text' as const, text }]
}

export function listRegisteredProjects(deps: HostToolsDeps): DialogEntry[] {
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

export function hasPathTraversalToken(raw: string): boolean {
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

export function agentCwdOf(exec: unknown): string {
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
export function assertNotScopedSubagent(toolName: string, exec: unknown): void {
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

export function resolveRegisteredProject(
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

export function computeBoardStats(board: Board): ProjectProgressStats {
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

export function headingNumOf(nums: HeadingNumbers, id: string): string {
  return nums.tree[id] ?? nums.detail[id] ?? ''
}

export function parseQueryNumAndTitle(raw: string): { num: string; title: string } {
  const q = raw.trim()
  const pure = /^(\d+(?:\.\d+)*)[.．]?$/.exec(q)
  if (pure != null) return { num: pure[1], title: '' }
  const combo = /^(\d+(?:\.\d+)*)(?:[、.．]|\s)+(.+)$/.exec(q)
  if (combo != null) return { num: combo[1], title: combo[2].trim() }
  return { num: '', title: q }
}

export function toUnitCandidate(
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

export function formatUnitCandidateLine(u: UnitCandidate): string {
  const numPart = u.headingNum != null && u.headingNum !== '' ? `${u.headingNum} ` : ''
  const parentPart = u.parentTitle != null && u.parentTitle !== '' ? `（所属：${u.parentTitle}）` : ''
  const statusLabel = u.type === 'module' ? '章' : u.status
  return `- ${numPart}[${u.unitId}] ${u.title}${parentPart}（${statusLabel}）`
}

export function resolveUnitInBoard(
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
export function resolveNodeOrModuleInBoard(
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
export function collectModuleTasks(board: Board, modId: string): Unit[] {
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
export function allocateCharBudgets(lengths: readonly number[], maxTotalChars: number): number[] {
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

export interface ParsedNoteEntry {
  at: string
  text: string
  attachments: string[]
}

export function collectActiveNotesByUnit(events: readonly Event[]): Map<string, ParsedNoteEntry[]> {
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

export const RASTER_IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif'])
export const MAX_SVG_READ_BYTES = 5 * 1024 * 1024

export interface ImageMeta {
  format: string
  width: number
  height: number
  bytes: number
}

export interface NormalizedImageRef {
  attachmentId: string
  mediaType: string
  bytes: number
  width: number
  height: number
  name?: string
}

export const imageAttachmentRefSchema = {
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

export const imageMetaSchema = {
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

export function readFileHeadBytes(abs: string, maxLen = 65536): Uint8Array {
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

export function inspectRasterImageMeta(headBytes: Uint8Array, totalBytes: number, extHint: string): ImageMeta {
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

export async function castImageAttachmentRef(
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
      warning: '当前运行环境未提供图像附件能力（attachments.saveImage），仅返回图片元信息；如需直接看图，请确认运行环境与模型支持多模态图像输入。',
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
      return { warning: '运行环境 attachments.saveImage 未返回有效图像引用，仅返回图片元信息。' }
    }
    const r = rawRef as Record<string, unknown>
    const attachmentId = typeof r.attachmentId === 'string' ? r.attachmentId.trim() : ''
    if (attachmentId === '') {
      return { warning: '运行环境 attachments.saveImage 缺少 attachmentId，仅返回图片元信息。' }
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

export function parseSvgReadableInfo(svgText: string, totalBytes: number): {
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

export interface UnitOutputReadResult {
  rel: string
  abs: string
  exists: boolean
  text: string
  kind: 'text' | 'raster-image' | 'svg'
  imageInfo?: ImageMeta
}

export interface ReadUnitXlsxOptions {
  sheet?: string
  rowStart?: number
  maxRows?: number
  tailRows?: number
  search?: string
}

function readUnitOutputByAbs(rel: string, abs: string, xlsxOpts?: ReadUnitXlsxOptions): UnitOutputReadResult {
  const ext = extname(abs).replace(/^\./, '').toLowerCase()
  if (ext === 'xlsx') {
    try {
      const wb = parseXlsxFile(abs)
      const sheetLines = wb.sheets.map((sh, idx) =>
        `- [${idx + 1}] ${sh.name}（${Math.max(0, sh.maxRow + 1)} 行 × ${Math.max(0, sh.maxCol + 1)} 列${sh.merges.length > 0 ? `，合并区 ${sh.merges.length} 处` : ''}）`)
      const searchKw = String(xlsxOpts?.search ?? '').trim()
      const maxRowsPerSheet = typeof xlsxOpts?.maxRows === 'number' && Number.isFinite(xlsxOpts.maxRows)
        ? Math.max(10, Math.min(500, Math.floor(xlsxOpts.maxRows)))
        : 150
      const startRow = typeof xlsxOpts?.rowStart === 'number' && Number.isFinite(xlsxOpts.rowStart)
        ? Math.max(1, Math.floor(xlsxOpts.rowStart))
        : undefined
      const tailRows = typeof xlsxOpts?.tailRows === 'number' && Number.isFinite(xlsxOpts.tailRows) && xlsxOpts.tailRows > 0
        ? Math.min(500, Math.floor(xlsxOpts.tailRows))
        : undefined
      const sheetFilter = typeof xlsxOpts?.sheet === 'string' && xlsxOpts.sheet.trim() !== ''
        ? xlsxOpts.sheet.trim()
        : undefined

      const tableMd = searchKw !== ''
        ? searchXlsxWorkbook(wb, searchKw, { maxMatches: 80, maxChars: 36000 }).markdown
        : renderXlsxForEdit(wb, {
          maxRowsPerSheet,
          maxChars: 36000,
          ...(sheetFilter != null ? { sheetFilter } : {}),
          ...(startRow != null ? { startRow } : {}),
          ...(tailRows != null ? { tailRows } : {}),
        })
      const text = [
        `[Excel 表格产物：${rel}]`,
        `工作表清单（共 ${wb.sheets.length} 张）：`,
        ...sheetLines,
        '',
        tableMd,
        '',
        '> 提示：大表可用 sheet / rowStart / maxRows / tailRows / search 精读或检索；如需原位修改（保留原样式、公式与合并区），请调用 `solution_edit_xlsx` 工具。',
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

export function readUnitOutputText(projectDir: string, unit: Unit, xlsxOpts?: ReadUnitXlsxOptions): UnitOutputReadResult {
  const rel = (unit.output ?? '').trim().replace(/\\/g, '/')
  const abs = rel !== '' ? outputAbs(projectDir, rel) : ''
  if (abs !== '' && existsSync(abs)) {
    try {
      return readUnitOutputByAbs(rel || formOutputRel(unit), abs, xlsxOpts)
    } catch { /* fall through */ }
  }
  if (unit.form != null) {
    const fAbs = formOutputAbs(projectDir, unit)
    if (existsSync(fAbs)) {
      try {
        return readUnitOutputByAbs(formOutputRel(unit), fAbs, xlsxOpts)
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

export interface CheckedFormulaCell {
  tableIndex: number
  coord: string
  formula: string
  before: string
  after: string
  changed: boolean
  error?: string
}

export function inspectMarkdownFormulaDetails(markdown: string): {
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

/* ---------------- DSH 原生工具共享 Schema 与辅助 ---------------- */

export const projectCandidateSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    name: { type: 'string', required: true },
    project: { type: 'string', required: true },
    scenario: { type: 'string', required: true },
  },
} as const

export const unitCandidateSchema = {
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

export const uiActionSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    kind: { type: 'string', required: true },
    label: { type: 'string' },
    project: { type: 'string' },
    name: { type: 'string' },
    unitId: { type: 'string' },
    openDiff: { type: 'boolean' },
    fromVersion: { type: 'integer' },
    toVersion: { type: 'integer' },
    changedUnits: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          unitId: { type: 'string', required: true },
          fromVersion: { type: 'integer' },
          toVersion: { type: 'integer' },
        },
      },
    },
    fileRel: { type: 'string' },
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

export const scenarioCandidateSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    name: { type: 'string', required: true },
    description: { type: 'string', required: true },
    defaultNodes: { type: 'integer', required: true },
  },
} as const

export function hostAssetRootOf(deps: HostToolsDeps): string {
  const d = typeof deps.dataRoot === 'string' ? deps.dataRoot.trim() : ''
  return d !== '' ? d : deps.stateDir
}

export function hostProjectBaseOf(deps: HostToolsDeps): string {
  const p = String(deps.projectRoot ?? '').trim()
  return p !== '' ? resolvePath(p) : join(hostAssetRootOf(deps), 'projects')
}

export function scenarioDefaultInfo(sc: Scenario): {
  defaultNodes: number
  moduleCount: number
  taskCount: number
  depsByKey: Map<string, string[]>
} {
  const depsByKey = new Map<string, string[]>()
  const fwRef = sc.board.frameworks?.[0]
  if (fwRef != null) {
    try {
      const fwFile = resolveFrom(sc.dir, fwRef.file)
      if (existsSync(fwFile)) {
        const fw = parseFramework(JSON.parse(readFileSync(fwFile, 'utf8')), fwRef.name)
        let count = 0
        let moduleCount = 0
        let taskCount = 0
        for (const slot of fw.slots) {
          if (slot.type === 'module') {
            moduleCount += 1
            continue
          }
          if (slot.type !== 'task') continue
          taskCount += 1
          if (slot.deliverable !== true) count += 1
          if (Array.isArray(slot.deps) && slot.deps.length > 0) {
            depsByKey.set(slot.key, [...slot.deps])
          }
        }
        return { defaultNodes: count, moduleCount, taskCount, depsByKey }
      }
    } catch { /* 框架读取失败时回落节点库计数 */ }
  }
  return { defaultNodes: 0, moduleCount: 0, taskCount: 0, depsByKey }
}

export function listScenarioCandidates(deps: HostToolsDeps): Array<{
  name: string
  description: string
  defaultNodes: number
  moduleCount: number
  taskCount: number
  dir: string
}> {
  const scanned = scanScenarioRoots(deps.scenarioRoots)
  const out: Array<{ name: string; description: string; defaultNodes: number; moduleCount: number; taskCount: number; dir: string }> = []
  for (const s of scanned.scenarios) {
    let description = ''
    let defaultNodes = 0
    let moduleCount = 0
    let taskCount = 0
    try {
      const sc = parseScenario(s.dir)
      description = String(sc.description ?? '').trim()
      const info = scenarioDefaultInfo(sc)
      defaultNodes = info.defaultNodes
      moduleCount = info.moduleCount
      taskCount = info.taskCount
    } catch { /* 单个场景解析失败跳过细节 */ }
    out.push({ name: s.name, description, defaultNodes, moduleCount, taskCount, dir: s.dir })
  }
  return out
}

export function resolveScenarioByQuery(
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

export function scenarioLibraryPaths(sc: Scenario): { nodesDir: string; manifestFile: string } {
  const nodesRel = String(sc.units?.nodesDir ?? '').trim() || 'nodes'
  const nodesDir = resolveFrom(sc.dir, nodesRel)
  const manifestFile = join(sc.dir, 'nodes.manifest.json')
  return { nodesDir, manifestFile }
}

export type ResolvedSharedNodeLibraryTarget =
  | {
    ok: true
    scenario: Scenario | null
    nodesDir: string
    manifestFile: string
    sharedFallback: boolean
  }
  | {
    ok: false
    error: string
    candidates: Array<{ name: string; description: string; defaultNodes: number }>
  }

/**
 * 解析节点库读写目标：
 *  - 传入非空 scenario 时沿用精确/模糊场景解析；
 *  - 省略 scenario 时：
 *    1) 若全部可用场景指向同一物理共享 nodesDir（uniqueDirs.size === 1），自动命中该共享节点库；
 *    2) 若当前尚无场景但配置了 dataRoot 或 scenarioRoots[0]，自动落到默认共享目录 <dataRoot>/library/nodes；
 *    3) 仅存在 2 个及以上不同物理 nodesDir 时报错要求指定 scenario。
 */
export function resolveSharedNodeLibraryTarget(
  deps: HostToolsDeps,
  queryRaw: string | undefined,
): ResolvedSharedNodeLibraryTarget {
  const q = String(queryRaw ?? '').trim()
  if (q !== '') {
    const res = resolveScenarioByQuery(deps, q, false)
    if (!res.ok) return res
    const { nodesDir, manifestFile } = scenarioLibraryPaths(res.scenario)
    return { ok: true, scenario: res.scenario, nodesDir, manifestFile, sharedFallback: false }
  }

  const all = listScenarioCandidates(deps)
  const toCand = (list: typeof all) => list.slice(0, 15).map(({ name, description, defaultNodes }) => ({ name, description, defaultNodes }))

  if (all.length === 0) {
    const dataRootRaw = typeof deps.dataRoot === 'string' ? deps.dataRoot.trim() : ''
    const firstScRoot = Array.isArray(deps.scenarioRoots) ? String(deps.scenarioRoots[0] ?? '').trim() : ''
    const baseRoot = dataRootRaw !== ''
      ? resolvePath(dataRootRaw)
      : (firstScRoot !== '' ? dirname(resolvePath(firstScRoot)) : '')
    if (baseRoot !== '') {
      return {
        ok: true,
        scenario: null,
        nodesDir: join(baseRoot, 'library', 'nodes'),
        manifestFile: join(baseRoot, 'library', 'nodes.manifest.json'),
        sharedFallback: true,
      }
    }
    return {
      ok: false,
      error: '当前尚未配置任何可用场景',
      candidates: [],
    }
  }

  const uniqueDirs = new Map<string, { scenario: Scenario; nodesDir: string; manifestFile: string }>()
  for (const item of all) {
    try {
      const sc = parseScenario(item.dir)
      const { nodesDir, manifestFile } = scenarioLibraryPaths(sc)
      const key = projectKey(nodesDir)
      if (!uniqueDirs.has(key)) {
        uniqueDirs.set(key, { scenario: sc, nodesDir, manifestFile })
      }
    } catch { /* 跳过损坏场景 */ }
  }

  if (uniqueDirs.size === 1) {
    const only = [...uniqueDirs.values()][0]
    return {
      ok: true,
      scenario: only.scenario,
      nodesDir: only.nodesDir,
      manifestFile: only.manifestFile,
      sharedFallback: true,
    }
  }

  if (uniqueDirs.size > 1) {
    return {
      ok: false,
      error: `当前存在 ${uniqueDirs.size} 个不同节点库目录的场景，请提供 scenario 参数指定目标节点库`,
      candidates: toCand(all),
    }
  }

  return {
    ok: false,
    error: '解析可用场景失败，请提供 scenario 参数指定有效场景名称',
    candidates: toCand(all),
  }
}

const HOST_DELIVERABLE_MODULE_ID = 'm_deliverables'

export function allocDeliverableId(board: Board): string {
  const used = new Set(board.nodes.map((n) => n.id))
  for (let i = 1; i < 10000; i += 1) {
    const id = 'deliv_' + String(i)
    if (!used.has(id)) return id
  }
  return 'deliv_' + Date.now().toString(36)
}

export function ensureHostDeliverableModule(board: Board): string {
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

export function safeDeliverableFilePart(name: string): string {
  const clean = safeDialogName(name).replace(/\s+/g, '_').slice(0, 60)
  return clean !== '' ? clean : '材料'
}

/** 附件白名单定位结果 */
export interface ResolvedAttachment {
  abs: string
  fileName: string
  ext: string
  bytes: number
  source: 'home-im-uploads' | 'project-materials' | 'project-artifact'
  displayPath: string
}

export function isStrictlyWithinDir(root: string, candidateAbs: string): boolean {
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
export function resolveWhitelistedAttachment(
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
    } else if (root.source === 'project-artifact' && !relCand.includes('/') && relCand.toLowerCase().endsWith('.xlsx')) {
      try {
        const subdirs = readdirSync(root.dir, { withFileTypes: true })
          .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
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

export type FixedTemplateSummary =
  | { ok: false; error: string }
  | {
    ok: true
    usedVars: string[]
    missingVars: string[]
    aiSlotCount: number
    tableAiSlotCount: number
    warnings: string[]
    summaryText: string
  }

const EXPLICIT_SCALAR_OR_CALC_SLOT_RE = /(?:仅输出|只输出|只填|仅填|直接填|填一个).{0,6}(?:数字|数值|金额|年份|日期|百分比|占比|人数|数量)|(?:求和|相加|相减|乘以|除以|四则运算|算数|算术|加总|累加)/
const SCALAR_METRIC_SLOT_RE = /(?:单一数值|数值|金额|投资额|总投资|造价|费用|占比|比例|百分比|合计|总计|小计|数量|总数|个数|台套数|年份|日期|时间|工期|周期|面积|长度|人数|单价|税率|利率|增长率|计算|求和|乘以|除以|仅输出数字|只填数值)/
const PROSE_INTENT_SLOT_RE = /(?:分析|概述|概括|综述|简述|阐述|论述|论证|剖析|评价|评估|总结|提炼|说明|介绍|描述|建议|措施|对策|策略|方案|亮点|优势|风险|机制|理由|依据|背景|要点|思路|成效|效益)/

function collectFixedTemplateWarnings(slots: ReturnType<typeof extractAiSlotsWithContext>): string[] {
  const warnings: string[] = []
  if (slots.length >= 4) {
    warnings.push(
      `含 ${slots.length} 个 AI 槽位（运行时将串行逐个调用模型），建议合并为 1–2 个语义完整的块级槽位，或将确定性数据改为前置表单变量 / 表格公式 / 脚本直出`,
    )
  }
  const fragmentedNames: string[] = []
  const seenFrag = new Set<string>()
  for (const s of slots) {
    if (s.inTableCell !== true && s.inlineInText !== true) continue
    const combined = `${s.key.trim()} ${s.guide.trim()}`
    const isExplicitScalarOrCalc = EXPLICIT_SCALAR_OR_CALC_SLOT_RE.test(combined)
    const isPureScalarMetric = SCALAR_METRIC_SLOT_RE.test(combined) && !PROSE_INTENT_SLOT_RE.test(combined)
    if (!isExplicitScalarOrCalc && !isPureScalarMetric) continue
    const name = s.key.trim()
    if (name !== '' && !seenFrag.has(name)) {
      seenFrag.add(name)
      fragmentedNames.push(name)
    }
  }
  if (fragmentedNames.length > 0) {
    const shown = fragmentedNames.slice(0, 6).join('、')
    const suffix = fragmentedNames.length > 6 ? ` 等 ${fragmentedNames.length} 项` : ''
    warnings.push(
      `疑似单值/算术类碎片 AI 槽位（${shown}${suffix}），建议优先改为前置表单 \`{{key}}\`、Markdown 表格公式或 \`script\` 脚本直出`,
    )
  }
  return warnings
}

/** 固定模板静态预检：校验占位符闭合语法，统计变量/缺失变量/AI 槽位，并对过多或疑似单值/算术碎片 AI 槽位给出温和预警。 */
export function inspectFixedTemplateSummary(tpl: string, vars: VarTable): FixedTemplateSummary {
  const pv = previewVars(tpl, vars)
  if (pv.error != null && pv.error !== '') {
    return { ok: false, error: pv.error }
  }
  const usedVars = extractTemplateVars(tpl)
  const missingVars = [...pv.missing]
  const slots = extractAiSlotsWithContext(tpl)
  const aiSlotCount = slots.length
  const tableAiSlotCount = slots.filter((s) => s.inTableCell).length
  const warnings = collectFixedTemplateWarnings(slots)
  const aiPart = tableAiSlotCount > 0
    ? `AI 槽位 ${aiSlotCount} 个（其中 ${tableAiSlotCount} 个在表格单元格内）`
    : `AI 槽位 ${aiSlotCount} 个`
  const missingPart = missingVars.length > 0
    ? `；当前未填变量：${missingVars.slice(0, 12).join('、')}${missingVars.length > 12 ? ` 等 ${missingVars.length} 项` : ''}`
    : ''
  const baseSummary = `变量 ${usedVars.length} 个，${aiPart}${missingPart}`
  const summaryText = warnings.length > 0
    ? `${baseSummary}；提示：${warnings.join('；')}`
    : baseSummary
  return {
    ok: true,
    usedVars,
    missingVars,
    aiSlotCount,
    tableAiSlotCount,
    warnings,
    summaryText,
  }
}
