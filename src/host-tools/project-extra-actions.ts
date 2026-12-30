/**
 * 工作台助手项目内扩展动作（从 project-action-tools.ts 拆出）：
 *  - Word 配套材料读写与按块生成闭环：`read_deliverable` / `edit_deliverable` / `generate_deliverable`；
 *  - 项目内轻量结构调整：`add_unit`（指定章下新增生成类/固定模板节）与 `update_unit_deps`（防成环更新前置依赖）。
 */
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, rmSync } from 'node:fs'
import { dirname } from 'node:path'
import { extractAiParagraphText } from '../aislot.js'
import { outputAbs } from '../artifact.js'
import {
  extractAiSlots,
  generateDeliverableAiSlots,
  isDeliverableUnit,
  listDeliverables,
  readDeliverableState,
  renderDeliverableTemplate,
  writeDeliverableState,
  type DeliverableAiRunner,
  type DeliverableItemView,
} from '../deliverable.js'
import { driverWithRunOptions, emitImEvent, runScopedSubagent } from '../driver.js'
import { runQuickLlmText } from '../quickllm.js'
import { addUnit, applyUnitEdit, type UnitPatch } from '../edit.js'
import {
  externalDepStatusLabel,
  normalizeExternalDeps,
  readExternalProjectBoard,
  resolveExternalDeps,
  type ResolvedExternalDep,
} from '../externaldeps.js'
import { writeFileAtomic } from '../fsretry.js'
import { isPreludeHeadingItem } from '../headingnum.js'
import { INSTRUCTION_MAX_BYTES, isSafeInstructionId, removeInstructionText, writeInstructionText } from '../instruction.js'
import { allocUniqueNodeOutput } from '../libraryedit.js'
import { headingNumbersOf, type HeadingNumbers } from '../outline.js'
import { dirKey, recordSubagentBillingAsync } from '../routes/shared.js'
import { invalidateStateSnapshot } from '../routes/state.js'
import { resolveBoardScenario } from '../scenario.js'
import { artifactPathOf, isDeliverableNode, type Board, type ExternalDepRef, type Unit } from '../schema.js'
import type { ChatUiAction } from '../session-diag.js'
import {
  buildScriptVars,
  extractTemplateVars,
  isSafeTemplateId,
  removeProjectTemplateText,
  TEMPLATE_MAX_BYTES,
  writeProjectTemplateText,
} from '../snippet.js'
import { appendEvent, load, save, withLock } from '../store.js'
import { normalizeNodePromptMarkdown } from '../template.js'
import { archiveVersion } from '../versions.js'
import { buildConfirmTargetKey, checkLibraryConfirmGuard, confirmBlockSuffix } from './confirm-guard.js'
import {
  collectModuleTasks,
  headingNumOf,
  hostAssetRootOf,
  inspectFixedTemplateSummary,
  parseQueryNumAndTitle,
  resolveNodeOrModuleInBoard,
  resolveRegisteredProject,
  resolveUnitInBoard,
  toUnitCandidate,
  type HostToolsDeps,
  type ProjectCandidate,
  type UnitCandidate,
} from './shared.js'

export type ProjectExtraActionName =
  | 'read_deliverable'
  | 'edit_deliverable'
  | 'generate_deliverable'
  | 'add_unit'
  | 'update_unit_deps'

export interface ExternalDepToolInput {
  project: string
  unit: string
}

export interface AddUnitChildInput {
  title: string
  mode?: 'fixed' | 'generated'
  prompt?: string
  content?: string
  deps?: string[]
  externalDeps?: ExternalDepToolInput[]
  tags?: string[]
}

export interface ProjectExtraActionArgs {
  action: ProjectExtraActionName
  unit?: string
  nodeType?: 'task' | 'module'
  parent?: string | null
  beforeUnit?: string
  afterUnit?: string
  insertPosition?: 'start' | 'end'
  doc?: boolean
  prepend?: boolean
  children?: AddUnitChildInput[]
  title?: string
  prompt?: string
  content?: string
  mode?: 'fixed' | 'generated'
  deps?: string[]
  externalDeps?: ExternalDepToolInput[]
  tags?: string[]
  deliverableId?: string
  deliverableTitle?: string
  slotKey?: string
  maxChars?: number
  confirmed?: boolean
  confirmToken?: string
}

export interface ProjectExtraActionContext {
  deps: HostToolsDeps
  exec: unknown
  projectDir: string
  projectName: string
  board: Board
}

export interface DeliverableReadView {
  id: string
  title: string
  status: string
  output: string
  deps: string[]
  deliverableMode: string
  hasArtifact: boolean
  updatedAt: string
  template: string
  templateTotalChars: number
  templateTruncated: boolean
  aiSlots: Array<{
    key: string
    guide: string
    deps: string[]
    filled: boolean
    value: string
    valueChars: number
  }>
}

export interface ProjectExtraActionResult {
  ok: boolean
  action: string
  needsConfirmation?: boolean
  error?: string
  preview?: string
  projectCandidates?: ProjectCandidate[]
  unitCandidates?: UnitCandidate[]
  project?: string
  name?: string
  unitId?: string
  affectedCount?: number
  affectedUnits?: UnitCandidate[]
  deliverableId?: string
  confirmToken?: string
  deliverable?: DeliverableReadView
  generatedSlots?: string[]
  warnings?: string[]
  uiAction?: ChatUiAction
}

export function isProjectExtraAction(action: string): action is ProjectExtraActionName {
  return action === 'read_deliverable'
    || action === 'edit_deliverable'
    || action === 'generate_deliverable'
    || action === 'add_unit'
    || action === 'update_unit_deps'
}

function resolveTargetDocDeliverable(
  board: Board,
  projectDir: string,
  assetRoot: string,
  deliverableIdRaw: unknown,
  deliverableTitleRaw: unknown,
): { ok: true; unit: Unit; item: DeliverableItemView } | { ok: false; error: string } {
  const allItems = listDeliverables(board, projectDir, assetRoot)
  const docItems = allItems.filter((d) => d.kind === 'doc')
  const wantId = String(deliverableIdRaw ?? '').trim()
  const wantTitle = String(deliverableTitleRaw ?? '').trim().toLowerCase()

  if (wantId !== '') {
    const hit = docItems.find((d) => d.id === wantId)
    if (hit == null) {
      const other = allItems.find((d) => d.id === wantId)
      if (other != null && other.kind === 'ppt') {
        return { ok: false, error: `配套材料「${other.title}（${wantId}）」是 PPT 类型，请改用 read_ppt / edit_ppt` }
      }
      if (docItems.length === 0) {
        return { ok: false, error: `未找到 ID 为「${wantId}」的 Word 配套材料（当前项目尚无 Word 配套材料，可先用 create_deliverable 新建）` }
      }
      return { ok: false, error: `未找到 ID 为「${wantId}」的 Word 配套材料；现有：${docItems.map((d) => `${d.id}(${d.title})`).join('、')}` }
    }
    const u = board.nodes.find((n) => n.id === hit.id)
    if (u == null) return { ok: false, error: `节点表中未找到配套材料节点：${hit.id}` }
    return { ok: true, unit: u, item: hit }
  }

  if (docItems.length === 0) {
    return { ok: false, error: '该项目尚无 Word 配套材料，请先用 create_deliverable（deliverableKind="doc"）新建' }
  }

  if (wantTitle !== '') {
    const exact = docItems.filter((d) => d.title.trim().toLowerCase() === wantTitle)
    const fuzzy = exact.length > 0 ? exact : docItems.filter((d) => d.title.toLowerCase().includes(wantTitle))
    if (fuzzy.length === 1) {
      const u = board.nodes.find((n) => n.id === fuzzy[0].id)
      if (u != null) return { ok: true, unit: u, item: fuzzy[0] }
    }
    if (fuzzy.length > 1) {
      return { ok: false, error: `匹配到多份 Word 配套材料，请指定 deliverableId：${fuzzy.map((d) => `${d.id}(${d.title})`).join('、')}` }
    }
    return { ok: false, error: `未找到标题包含「${String(deliverableTitleRaw ?? '').trim()}」的 Word 配套材料；现有：${docItems.map((d) => `${d.id}(${d.title})`).join('、')}` }
  }

  if (docItems.length === 1) {
    const u = board.nodes.find((n) => n.id === docItems[0].id)
    if (u != null) return { ok: true, unit: u, item: docItems[0] }
  }
  return { ok: false, error: `该项目有多份 Word 配套材料，请明确传入 deliverableId 或 deliverableTitle：${docItems.map((d) => `${d.id}(${d.title})`).join('、')}` }
}

function resolveModuleInBoard(
  board: Board,
  queryRaw: string,
  nums: HeadingNumbers,
): { ok: true; module: Unit } | { ok: false; error: string; candidates: UnitCandidate[] } {
  const q = String(queryRaw ?? '').trim()
  const nodeById = new Map(board.nodes.map((n) => [n.id, n]))
  const modules = board.nodes.filter(
    (n) => n.type === 'module' && n.status !== 'canceled' && !isDeliverableNode(board.nodes, n),
  )
  const mkCand = (u: Unit): UnitCandidate => toUnitCandidate(u, nodeById, nums)

  if (q === '') {
    return {
      ok: false,
      error: '需要提供 parent 参数指定目标父章（章 ID、章节编号或章标题）',
      candidates: modules.slice(0, 12).map(mkCand),
    }
  }

  const qLower = q.toLowerCase()
  const { num: qNum, title: qTitle } = parseQueryNumAndTitle(q)
  const qTitleLower = qTitle.toLowerCase()

  const exactId = modules.find((m) => m.id.toLowerCase() === qLower)
  if (exactId != null) return { ok: true, module: exactId }

  if (qNum !== '') {
    const byNum = modules.filter((m) => headingNumOf(nums, m.id) === qNum)
    if (byNum.length === 1) return { ok: true, module: byNum[0] }
    if (byNum.length > 1 && qTitleLower !== '') {
      const narrowed = byNum.filter((m) => m.title.trim().toLowerCase().includes(qTitleLower))
      if (narrowed.length === 1) return { ok: true, module: narrowed[0] }
    }
  }

  const exactTitle = modules.filter((m) => {
    const tl = m.title.trim().toLowerCase()
    return tl === qLower || (qTitleLower !== '' && tl === qTitleLower)
  })
  if (exactTitle.length === 1) return { ok: true, module: exactTitle[0] }
  if (exactTitle.length > 1) {
    return {
      ok: false,
      error: `存在多个同名章「${q}」，请改用精确章 ID 或章节编号`,
      candidates: exactTitle.slice(0, 12).map(mkCand),
    }
  }

  const fuzzyKey = qTitleLower !== '' ? qTitleLower : qLower
  const fuzzy = modules.filter((m) => {
    const hNum = headingNumOf(nums, m.id).toLowerCase()
    const tl = m.title.toLowerCase()
    return tl.includes(fuzzyKey)
      || m.id.toLowerCase().includes(qLower)
      || (hNum !== '' && `${hNum} ${tl}`.includes(qLower))
  })
  if (fuzzy.length === 1) return { ok: true, module: fuzzy[0] }
  if (fuzzy.length > 1) {
    return {
      ok: false,
      error: `关键字「${q}」匹配到 ${fuzzy.length} 个章节，请指定更精确的章 ID 或章标题`,
      candidates: fuzzy.slice(0, 12).map(mkCand),
    }
  }

  return {
    ok: false,
    error: `未找到与「${q}」匹配的章节模块`,
    candidates: modules.slice(0, 12).map(mkCand),
  }
}

const MAX_INITIAL_CONTENT_BYTES = 8 * 1024 * 1024
const MAX_ADD_UNIT_CHILDREN = 20

function allocNewUnitId(board: Board, prefix: 'n' | 'm' = 'n'): string {
  const used = new Set(board.nodes.map((n) => n.id))
  for (let i = 0; i < 256; i += 1) {
    const cand = `${prefix}-${randomBytes(4).toString('hex')}`
    if (!used.has(cand)) return cand
  }
  return `${prefix}-${Date.now().toString(36)}`
}

interface PreparedAddUnitTaskSpec {
  title: string
  mode: 'generated' | 'fixed'
  normalizedPrompt: string
  rawContent: string
  tplSummaryText?: string
  depIds: string[]
  externalDeps: ExternalDepRef[]
  externalDepsResolved: ResolvedExternalDep[]
  tags: string[]
}

function resolveExternalDepToolInputs(
  deps: HostToolsDeps,
  currentProjectDir: string,
  rawItems: unknown,
): {
  ok: true
  refs: ExternalDepRef[]
  resolved: ResolvedExternalDep[]
} | {
  ok: false
  error: string
  projectCandidates?: ProjectCandidate[]
  unitCandidates?: UnitCandidate[]
} {
  if (!Array.isArray(rawItems)) {
    return { ok: false, error: 'externalDeps 必须是 { project, unit } 对象数组' }
  }
  const curKey = dirKey(currentProjectDir)
  const rawRefs: ExternalDepRef[] = []
  for (let i = 0; i < rawItems.length; i += 1) {
    const item = rawItems[i]
    if (item == null || typeof item !== 'object' || Array.isArray(item)) {
      return { ok: false, error: `externalDeps[${i}] 必须是 { project, unit } 对象` }
    }
    const rec = item as { project?: unknown; unit?: unknown }
    const projQuery = typeof rec.project === 'string' ? rec.project.trim() : ''
    const unitQuery = typeof rec.unit === 'string' ? rec.unit.trim() : ''
    if (projQuery === '') {
      return { ok: false, error: `externalDeps[${i}] 缺少来源项目名称或路径（project）` }
    }
    if (unitQuery === '') {
      return { ok: false, error: `externalDeps[${i}] 缺少来源节点 ID、章节编号或标题（unit）` }
    }
    const projRes = resolveRegisteredProject(deps, projQuery)
    if (!projRes.ok) {
      return {
        ok: false,
        error: `跨项目依赖来源项目「${projQuery}」匹配失败：${projRes.error}`,
        projectCandidates: projRes.candidates,
      }
    }
    if (dirKey(projRes.entry.dir) === curKey) {
      return {
        ok: false,
        error: `不能将当前项目《${projRes.entry.name}》自身配置为跨项目依赖（同项目依赖请使用 deps）`,
      }
    }
    const extBoardEntry = readExternalProjectBoard(projRes.entry.dir)
    if (extBoardEntry == null) {
      return {
        ok: false,
        error: `来源项目《${projRes.entry.name}》的项目板无法读取`,
      }
    }
    const unitRes = resolveUnitInBoard(extBoardEntry.board, unitQuery)
    if (!unitRes.ok) {
      return {
        ok: false,
        error: `来源项目《${projRes.entry.name}》中无法匹配节点「${unitQuery}」：${unitRes.error}`,
        unitCandidates: unitRes.candidates,
      }
    }
    rawRefs.push({
      ...(extBoardEntry.planId !== '' ? { projectId: extBoardEntry.planId } : {}),
      projectName: extBoardEntry.planName !== '' ? extBoardEntry.planName : projRes.entry.name,
      projectDir: extBoardEntry.dir,
      unitId: unitRes.unit.id,
      unitTitle: unitRes.unit.title,
    })
  }
  let normalized: ExternalDepRef[]
  try {
    normalized = normalizeExternalDeps(rawRefs, currentProjectDir)
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
  const resolved = resolveExternalDeps(currentProjectDir, normalized, {
    currentProject: currentProjectDir,
    dataRoot: hostAssetRootOf(deps),
  })
  return { ok: true, refs: normalized, resolved }
}

function formatExternalDepsSummary(resolved: readonly ResolvedExternalDep[]): string {
  if (resolved.length === 0) return '（无跨项目依赖）'
  return resolved
    .slice(0, 10)
    .map((r) => `《${r.resolvedProjectName}》· ${r.unitTitle}（${r.ref.unitId}，${externalDepStatusLabel(r.status)}）`)
    .join('、') + (resolved.length > 10 ? ` 等 ${resolved.length} 项` : '')
}

function formatExternalDepsDetailLines(resolved: readonly ResolvedExternalDep[]): string[] {
  if (resolved.length === 0) return ['跨项目只读依赖：清空（无）']
  const lines = [`跨项目只读依赖（${resolved.length} 项，仅只读不阻塞派工）：`]
  for (let i = 0; i < Math.min(resolved.length, 12); i += 1) {
    const r = resolved[i]
    const st = externalDepStatusLabel(r.status)
    const warnPart = r.warning !== '' ? ` ｜ 提醒：${r.warning}` : ''
    lines.push(`  ${i + 1}. 《${r.resolvedProjectName}》· ${r.unitTitle}（${r.ref.unitId}）｜ 状态：${st}${warnPart}`)
  }
  if (resolved.length > 12) lines.push(`  …等共 ${resolved.length} 项`)
  return lines
}

function cleanAddUnitTags(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  return [...new Set(raw.map((t) => String(t ?? '').trim()).filter((t) => t !== ''))].slice(0, 20)
}

function normHeadingTitle(s: string): string {
  return String(s ?? '').replace(/\s+/g, '').trim()
}

function isBodySubModule(board: Board, u: Unit): boolean {
  return u.type === 'module'
    && u.status !== 'canceled'
    && u.doc !== false
    && !isPreludeHeadingItem(u)
    && !isDeliverableNode(board.nodes, u)
}

/**
 * 判定在目标父章下新增 `task` 节点时，是否应按同级「标题与节点分离」规范自动包裹为
 * 「同名标题子章 `module` + 同名 `lead: true` 内容节点 `task`」：
 *  - 父章必须为有效正文模块（非前置章、非配套材料）；
 *  - 新建标题归一化后不等于父章标题（同名视为给父章补充导语正文节，直挂父章并标 `lead: true`，绝不套娃）；
 *  - 目标父章下已存在至少 1 个有效正文子模块，或参考锚点 `anchorNode` 本身就是正文子模块。
 */
export function shouldWrapTaskInSiblingModule(
  board: Board,
  parentMod: Unit | null | undefined,
  title: string,
  anchorNode?: Unit | null,
): boolean {
  if (parentMod == null || parentMod.type !== 'module') return false
  if (parentMod.doc === false || isPreludeHeadingItem(parentMod) || isDeliverableNode(board.nodes, parentMod)) {
    return false
  }
  const normNew = normHeadingTitle(title)
  const normParent = normHeadingTitle(parentMod.title)
  if (normNew === '' || normNew === normParent) return false
  if (anchorNode != null && isBodySubModule(board, anchorNode)) return true
  return board.nodes.some((n) => n.parent === parentMod.id && isBodySubModule(board, n))
}

function shouldMarkDirectTaskLead(board: Board, parentMod: Unit | null | undefined, title: string): boolean {
  if (parentMod == null || parentMod.type !== 'module') return false
  if (parentMod.doc === false || isPreludeHeadingItem(parentMod) || isDeliverableNode(board.nodes, parentMod)) {
    return false
  }
  const normParent = normHeadingTitle(parentMod.title)
  if (normParent === '' || normHeadingTitle(title) !== normParent) return false
  return !board.nodes.some((n) => (
    n.parent === parentMod.id
    && n.type === 'task'
    && n.status !== 'canceled'
    && (n.lead === true || normHeadingTitle(n.title) === normParent)
  ))
}

function resolveAddUnitAnchor(
  board: Board,
  queryRaw: string,
  nums: HeadingNumbers,
  nodeType: 'task' | 'module',
  hasExplicitParent: boolean,
  explicitParentId: string | null,
): { ok: true; node: Unit } | { ok: false; error: string; candidates: UnitCandidate[] } {
  const hit = resolveNodeOrModuleInBoard(board, queryRaw, nums)
  if (!hit.ok) return hit
  let anchor = hit.node
  // 若按编号/标题命中「同名独子合并章」下的唯一任务节，按父层上下文还原为父章模块，避免把插在 1.1 后误判为插到 1.1 内部
  if (anchor.type === 'task' && anchor.parent != null && anchor.id.toLowerCase() !== queryRaw.trim().toLowerCase()) {
    const pMod = board.nodes.find((n) => n.id === anchor.parent && n.type === 'module')
    if (pMod != null && headingNumOf(nums, pMod.id) !== '' && headingNumOf(nums, pMod.id) === headingNumOf(nums, anchor.id)) {
      const activeKids = board.nodes.filter((n) => n.parent === pMod.id && n.status !== 'canceled')
      if (activeKids.length === 1 && activeKids[0].id === anchor.id) {
        const parentMatchesMod = hasExplicitParent
          && (pMod.parent ?? null) === explicitParentId
          && (anchor.parent ?? null) !== explicitParentId
        const implicitModAnchor = !hasExplicitParent && nodeType === 'module'
        const grandMod = pMod.parent != null
          ? board.nodes.find((n) => n.id === pMod.parent && n.type === 'module')
          : undefined
        const implicitSiblingTaskAnchor = !hasExplicitParent
          && nodeType === 'task'
          && grandMod != null
          && grandMod.doc !== false
          && !isPreludeHeadingItem(grandMod)
          && !isDeliverableNode(board.nodes, grandMod)
          && board.nodes.some((n) => n.parent === grandMod.id && isBodySubModule(board, n))
        if (parentMatchesMod || implicitModAnchor || implicitSiblingTaskAnchor) {
          anchor = pMod
        }
      }
    }
  }
  return { ok: true, node: anchor }
}

function prepareAddUnitTaskSpec(params: {
  deps: HostToolsDeps
  projectDir: string
  board: Board
  parentPreviewId: string
  input: {
    title?: unknown
    mode?: unknown
    prompt?: unknown
    content?: unknown
    deps?: unknown
    externalDeps?: unknown
    tags?: unknown
  }
  labelPrefix?: string
}): { ok: true; spec: PreparedAddUnitTaskSpec } | { ok: false; error: string; projectCandidates?: ProjectCandidate[]; candidates?: UnitCandidate[] } {
  const { deps, projectDir, board, parentPreviewId, input, labelPrefix = '' } = params
  const title = String(input.title ?? '').trim().slice(0, 120)
  if (title === '') {
    return { ok: false, error: `${labelPrefix}需要提供非空的节点标题（title）` }
  }
  if (input.mode !== undefined && input.mode !== 'generated' && input.mode !== 'fixed') {
    return { ok: false, error: `${labelPrefix}的 mode 仅支持 generated 或 fixed` }
  }
  const mode: 'generated' | 'fixed' = input.mode === 'fixed' ? 'fixed' : 'generated'
  const rawPrompt = typeof input.prompt === 'string' ? input.prompt : ''
  const rawContent = typeof input.content === 'string' ? input.content : ''

  if (mode === 'fixed' && rawPrompt.trim() !== '' && rawContent.trim() === '') {
    return { ok: false, error: `${labelPrefix}新增固定模板节点（mode="fixed"）时，请通过 content 传入模板正文而非 prompt` }
  }

  let normalizedPrompt = ''
  if (mode === 'generated' && rawPrompt.trim() !== '') {
    if (Buffer.byteLength(rawPrompt, 'utf8') > INSTRUCTION_MAX_BYTES) {
      return { ok: false, error: `${labelPrefix}写作指令超长（上限 ${INSTRUCTION_MAX_BYTES} 字节）` }
    }
    normalizedPrompt = normalizeNodePromptMarkdown(rawPrompt, { ensureDefaultFormat: true })
  }

  if (mode === 'generated' && rawContent.trim() !== '') {
    if (Buffer.byteLength(rawContent, 'utf8') > MAX_INITIAL_CONTENT_BYTES) {
      return { ok: false, error: `${labelPrefix}初始正文超长（上限 ${MAX_INITIAL_CONTENT_BYTES} 字节）` }
    }
  }

  let tplSummaryText: string | undefined
  if (mode === 'fixed' && rawContent.trim() !== '') {
    if (Buffer.byteLength(rawContent, 'utf8') > TEMPLATE_MAX_BYTES) {
      return { ok: false, error: `${labelPrefix}固定模板正文超长（上限 ${TEMPLATE_MAX_BYTES} 字节）` }
    }
    const sc = deps.resolveScenario?.(board) ?? resolveBoardScenario(board, deps.scenarioRoots)
    const dummyUnit: Unit = {
      id: 'n-preview',
      type: 'task',
      parent: parentPreviewId,
      title,
      status: 'planned',
      mode: 'fixed',
      deps: [],
      acceptance: [],
      scope: [],
    }
    const scriptVars = buildScriptVars({ project: projectDir, board, unit: dummyUnit, scenario: sc })
    const precheck = inspectFixedTemplateSummary(rawContent, scriptVars)
    if (!precheck.ok) {
      return { ok: false, error: `${labelPrefix}固定模板语法错误：${precheck.error}` }
    }
    tplSummaryText = precheck.summaryText
  }

  let depIds: string[] = []
  if (input.deps !== undefined) {
    if (!Array.isArray(input.deps)) {
      return { ok: false, error: `${labelPrefix}的 deps 必须是字符串数组` }
    }
    if (input.deps.length > 0) {
      const dr = resolveUnitDepsList(board, input.deps.map((x) => String(x ?? '')), false)
      if (!dr.ok) {
        return { ok: false, error: `${labelPrefix}${dr.error}`, candidates: dr.candidates }
      }
      depIds = dr.ids
    }
  }

  let externalDeps: ExternalDepRef[] = []
  let externalDepsResolved: ResolvedExternalDep[] = []
  if (input.externalDeps !== undefined) {
    const extRes = resolveExternalDepToolInputs(deps, projectDir, input.externalDeps)
    if (!extRes.ok) {
      return {
        ok: false,
        error: `${labelPrefix}${extRes.error}`,
        projectCandidates: extRes.projectCandidates,
        candidates: extRes.unitCandidates,
      }
    }
    externalDeps = extRes.refs
    externalDepsResolved = extRes.resolved
  }

  return {
    ok: true,
    spec: {
      title,
      mode,
      normalizedPrompt,
      rawContent,
      tplSummaryText,
      depIds,
      externalDeps,
      externalDepsResolved,
      tags: cleanAddUnitTags(input.tags),
    },
  }
}

function formatAnchorBrief(u: Unit, nums: HeadingNumbers): string {
  const hNum = headingNumOf(nums, u.id)
  return hNum !== '' ? `${hNum} ${u.title}` : u.title
}

function resolveUnitDepsList(
  board: Board,
  rawDeps: readonly string[],
  allowModuleExpand = false,
  excludeId?: string,
): { ok: true; ids: string[]; labels: string[] } | { ok: false; error: string; candidates: UnitCandidate[] } {
  const nums = headingNumbersOf(board)
  const seen = new Set<string>()
  const ids: string[] = []
  const labels: string[] = []
  for (const raw of rawDeps) {
    const q = String(raw ?? '').trim()
    if (q === '') continue
    if (allowModuleExpand) {
      const hit = resolveNodeOrModuleInBoard(board, q, nums)
      if (!hit.ok) {
        return { ok: false, error: `依赖项「${q}」无法匹配：${hit.error}`, candidates: hit.candidates }
      }
      const expanded = hit.node.type === 'module' ? collectModuleTasks(board, hit.node.id) : [hit.node]
      for (const u of expanded) {
        if (excludeId != null && u.id === excludeId) continue
        if (seen.has(u.id)) continue
        seen.add(u.id)
        ids.push(u.id)
        labels.push(`${u.id}(${u.title})`)
      }
    } else {
      const hit = resolveUnitInBoard(board, q)
      if (!hit.ok) {
        return { ok: false, error: `前置依赖「${q}」无法匹配：${hit.error}`, candidates: hit.candidates }
      }
      if (!seen.has(hit.unit.id)) {
        seen.add(hit.unit.id)
        ids.push(hit.unit.id)
        labels.push(`${hit.unit.id}(${hit.unit.title})`)
      }
    }
  }
  return { ok: true, ids, labels }
}

function formatDepsSummary(board: Board, depIds: readonly string[]): string {
  if (depIds.length === 0) return '（无前置依赖）'
  const byId = new Map(board.nodes.map((n) => [n.id, n]))
  return depIds
    .slice(0, 12)
    .map((id) => {
      const u = byId.get(id)
      return u != null ? `${id}(${u.title})` : id
    })
    .join('、') + (depIds.length > 12 ? ` 等 ${depIds.length} 项` : '')
}

export async function handleProjectExtraAction(
  ctx: ProjectExtraActionContext,
  args: ProjectExtraActionArgs,
): Promise<ProjectExtraActionResult> {
  const { deps, exec, projectDir, projectName, board } = ctx
  const action = args.action
  const assetRoot = hostAssetRootOf(deps)

  // 1) read_deliverable（只读，免确认）
  if (action === 'read_deliverable') {
    const target = resolveTargetDocDeliverable(
      board,
      projectDir,
      assetRoot,
      args.deliverableId,
      args.deliverableTitle ?? args.title,
    )
    if (!target.ok) {
      return { ok: false, action, project: projectDir, name: projectName, error: target.error }
    }
    const { unit, item } = target
    const st = readDeliverableState(projectDir, unit.id)
    const template = st.template ?? unit.deliverableTemplate ?? ''
    const aiSlots = extractAiSlots(template)
    const aiSlotValues = st.aiSlots ?? {}
    const maxChars = Math.max(200, Math.min(40_000, Math.floor(args.maxChars ?? 20_000)))
    const templateTotalChars = template.length
    const templateTruncated = templateTotalChars > maxChars
    const templateText = templateTruncated ? template.slice(0, maxChars) : template

    const slotsView = aiSlots.map((s) => {
      const val = String(aiSlotValues[s.key] ?? '')
      return {
        key: s.key,
        guide: s.guide,
        deps: [...s.deps],
        filled: val.trim() !== '',
        value: val.length > 4000 ? val.slice(0, 4000) + '…' : val,
        valueChars: val.length,
      }
    })
    const filledCount = slotsView.filter((s) => s.filled).length

    return {
      ok: true,
      action,
      needsConfirmation: false,
      project: projectDir,
      name: projectName,
      deliverableId: unit.id,
      deliverable: {
        id: unit.id,
        title: unit.title,
        status: unit.status,
        output: unit.output ?? '',
        deps: Array.isArray(unit.deps) ? [...unit.deps] : [],
        deliverableMode: item.deliverableMode,
        hasArtifact: item.hasArtifact,
        updatedAt: item.updatedAt,
        template: templateText,
        templateTotalChars,
        templateTruncated,
        aiSlots: slotsView,
      },
      preview: `已读取 Word 配套材料《${unit.title}》（${unit.id}，模板 ${templateTotalChars} 字，AI 槽位 ${filledCount}/${aiSlots.length} 已生成）`,
      uiAction: {
        kind: 'open_deliverable',
        label: `在工作台打开配套材料「${unit.title}」`,
        project: projectDir,
        name: projectName,
        deliverableId: unit.id,
      },
    }
  }

  // 2) edit_deliverable（两阶段确认）
  if (action === 'edit_deliverable') {
    const target = resolveTargetDocDeliverable(
      board,
      projectDir,
      assetRoot,
      args.deliverableId,
      args.deliverableTitle,
    )
    if (!target.ok) {
      return { ok: false, action, project: projectDir, name: projectName, error: target.error }
    }
    const unit = target.unit
    const hasContent = typeof args.content === 'string'
    const hasTitle = typeof args.title === 'string'
    const hasDeps = Array.isArray(args.deps)
    if (!hasContent && !hasTitle && !hasDeps) {
      return { ok: false, action, project: projectDir, name: projectName, error: 'edit_deliverable 至少需要提供 content、title 或 deps 之一' }
    }

    const nextTitle = hasTitle ? args.title!.trim().slice(0, 120) : unit.title
    if (hasTitle && nextTitle === '') {
      return { ok: false, action, project: projectDir, name: projectName, error: '配套材料标题（title）不能为空' }
    }
    const nextContent = hasContent ? args.content! : undefined
    if (nextContent !== undefined && Buffer.byteLength(nextContent, 'utf8') > TEMPLATE_MAX_BYTES) {
      return {
        ok: false,
        action,
        project: projectDir,
        name: projectName,
        error: `配套材料模板正文超长（上限 ${TEMPLATE_MAX_BYTES} 字节）`,
      }
    }

    let resolvedDepIds: string[] | undefined
    if (hasDeps) {
      const dr = resolveUnitDepsList(board, args.deps!, true, unit.id)
      if (!dr.ok) {
        return { ok: false, action, project: projectDir, name: projectName, error: dr.error, unitCandidates: dr.candidates }
      }
      resolvedDepIds = dr.ids
    }

    const st = readDeliverableState(projectDir, unit.id)
    const curTemplate = st.template ?? unit.deliverableTemplate ?? ''
    const effectiveTemplate = nextContent !== undefined ? nextContent : curTemplate
    const aiSlotValues = st.aiSlots ?? {}
    const rendered = renderDeliverableTemplate(projectDir, effectiveTemplate, aiSlotValues, { preview: true })
    const slots = extractAiSlots(effectiveTemplate)
    const usedVars = extractTemplateVars(effectiveTemplate)

    const guard = checkLibraryConfirmGuard(
      exec,
      'project:edit_deliverable',
      {
        projectDir,
        deliverableId: unit.id,
        title: hasTitle ? nextTitle : null,
        content: nextContent ?? null,
        deps: resolvedDepIds ?? null,
      },
      args.confirmed === true,
      args.confirmToken,
      buildConfirmTargetKey('edit_deliverable', projectDir, unit.id),
    )
    if (!guard.ok) {
      const ops: string[] = []
      const details: string[] = [
        `项目：${projectName}`,
        `配套材料：${unit.title}（${unit.id}）`,
      ]
      if (hasTitle && nextTitle !== unit.title) {
        ops.push(`标题改为「${nextTitle}」`)
        details.push(`标题变更：${unit.title} → ${nextTitle}`)
      }
      if (hasContent) {
        ops.push(`更新模板正文（${curTemplate.length} → ${effectiveTemplate.length} 字）`)
        details.push(`模板字数：${curTemplate.length} → ${effectiveTemplate.length} 字`)
      }
      details.push(
        `静态预检：变量 ${usedVars.length} 个${rendered.missingVars.length > 0 ? `（未填 ${rendered.missingVars.length} 个：${rendered.missingVars.slice(0, 6).join('、')}）` : ''}，AI 槽位 ${slots.length} 个${rendered.unfilledAiSlots.length > 0 ? `（待生成 ${rendered.unfilledAiSlots.length} 个）` : ''}`,
      )
      if (resolvedDepIds !== undefined) {
        ops.push(`更新依赖章节（${resolvedDepIds.length} 项）`)
        details.push(`依赖章节：${formatDepsSummary(board, resolvedDepIds)}`)
      }
      const opsText = ops.length > 0 ? ops.join('，') : '刷新配套材料配置'
      const preview = `将修改项目《${projectName}》Word 配套材料《${unit.title}》（${unit.id}）：${opsText}${confirmBlockSuffix(guard)}`
      return {
        ok: true,
        action,
        needsConfirmation: true,
        confirmToken: guard.confirmToken,
        project: projectDir,
        name: projectName,
        deliverableId: unit.id,
        warnings: rendered.warnings,
        preview,
        uiAction: {
          kind: 'confirm_action',
          label: '确认修改配套材料',
          confirmToken: guard.confirmToken,
          confirmSummary: `修改 Word 配套材料「${unit.title}」· ${opsText}`.slice(0, 80),
          confirmDetails: details,
          confirmPreview: preview.slice(0, 160),
          confirmStatus: 'pending',
        },
      }
    }

    const updated = await withLock(projectDir, () => {
      const fresh = load(projectDir)
      if (fresh.errors.length > 0) return { ok: false as const, error: '节点表校验未通过，无法修改配套材料' }
      const node = fresh.board.nodes.find((n) => n.id === unit.id)
      if (node == null || !isDeliverableUnit(fresh.board, node)) {
        return { ok: false as const, error: `配套材料节点不存在：${unit.id}` }
      }
      if (hasTitle) node.title = nextTitle
      if (resolvedDepIds !== undefined) node.deps = [...resolvedDepIds]
      const prev = readDeliverableState(projectDir, unit.id)
      const nextState = {
        ...prev,
        kind: 'doc' as const,
        mode: 'template' as const,
        ...(nextContent !== undefined ? { template: nextContent } : {}),
      }
      if (nextContent !== undefined) node.deliverableTemplate = nextContent
      node.deliverable = true
      node.deliverableKind = 'doc'
      node.deliverableMode = 'template'
      node.doc = false
      node.updatedAt = new Date().toISOString()

      writeDeliverableState(projectDir, unit.id, nextState)
      const saved = save(projectDir, fresh.board, { actor: 'chat:tool-deliverable-edit' })
      appendEvent(projectDir, { kind: 'board_edit', id: unit.id, mode: 'deliverable_update', version: saved.version })
      invalidateStateSnapshot(projectDir)
      return { ok: true as const, title: node.title }
    })
    if (!updated.ok) return { ok: false, action, project: projectDir, name: projectName, error: updated.error }
    try { deps.cloudDaemon?.notifyLocalProjectWrite(projectDir) } catch { /* ignore */ }

    return {
      ok: true,
      action,
      needsConfirmation: false,
      project: projectDir,
      name: projectName,
      deliverableId: unit.id,
      warnings: rendered.warnings,
      preview: `已更新 Word 配套材料《${updated.title}》（${unit.id}；模板 ${effectiveTemplate.length} 字，变量 ${usedVars.length} 个，AI 槽位 ${slots.length} 个）`,
      uiAction: {
        kind: 'open_deliverable',
        label: `在工作台打开配套材料「${updated.title}」`,
        project: projectDir,
        name: projectName,
        deliverableId: unit.id,
      },
    }
  }

  // 3) generate_deliverable（两阶段确认）
  if (action === 'generate_deliverable') {
    const target = resolveTargetDocDeliverable(
      board,
      projectDir,
      assetRoot,
      args.deliverableId,
      args.deliverableTitle ?? args.title,
    )
    if (!target.ok) {
      return { ok: false, action, project: projectDir, name: projectName, error: target.error }
    }
    const unit = target.unit
    const st = readDeliverableState(projectDir, unit.id)
    const template = st.template ?? unit.deliverableTemplate ?? ''
    const allSlots = extractAiSlots(template)
    if (allSlots.length === 0) {
      return {
        ok: false,
        action,
        project: projectDir,
        name: projectName,
        deliverableId: unit.id,
        error: `Word 配套材料《${unit.title}》模板中不含 {{ai:...}} 槽位，无需触发 AI 生成`,
      }
    }
    const slotKey = String(args.slotKey ?? '').trim()
    if (slotKey !== '' && !allSlots.some((s) => s.key === slotKey)) {
      return {
        ok: false,
        action,
        project: projectDir,
        name: projectName,
        deliverableId: unit.id,
        error: `未找到名为「${slotKey}」的 AI 槽位；可用槽位：${allSlots.map((s) => s.key).join('、')}`,
      }
    }
    const targetSlots = slotKey !== '' ? allSlots.filter((s) => s.key === slotKey) : allSlots

    const guard = checkLibraryConfirmGuard(
      exec,
      'project:generate_deliverable',
      { projectDir, deliverableId: unit.id, slotKey },
      args.confirmed === true,
      args.confirmToken,
      buildConfirmTargetKey('generate_deliverable', projectDir, unit.id, slotKey || '*'),
    )
    if (!guard.ok) {
      const scopeDesc = slotKey !== ''
        ? `重跑单个 AI 槽位「${slotKey}」`
        : `生成全部 ${targetSlots.length} 个 AI 槽位（${targetSlots.slice(0, 6).map((s) => s.key).join('、')}${targetSlots.length > 6 ? ' 等' : ''}）`
      const preview = `将为项目《${projectName}》Word 配套材料《${unit.title}》（${unit.id}）${scopeDesc}${confirmBlockSuffix(guard)}`
      return {
        ok: true,
        action,
        needsConfirmation: true,
        confirmToken: guard.confirmToken,
        project: projectDir,
        name: projectName,
        deliverableId: unit.id,
        preview,
        uiAction: {
          kind: 'confirm_action',
          label: '确认生成 AI 槽位',
          confirmToken: guard.confirmToken,
          confirmSummary: `生成配套材料「${unit.title}」AI 槽位（${targetSlots.length} 个）`.slice(0, 80),
          confirmDetails: [
            `项目：${projectName}`,
            `配套材料：${unit.title}（${unit.id}）`,
            `目标槽位（${targetSlots.length} 个）：${targetSlots.map((s) => s.key).join('、')}`,
          ],
          confirmPreview: preview.slice(0, 160),
          confirmStatus: 'pending',
        },
      }
    }

    if (deps.driver == null) {
      return { ok: false, action, project: projectDir, name: projectName, deliverableId: unit.id, error: '当前运行环境未注入调度驱动（driver），无法触发 AI 槽位生成' }
    }

    const genRes = await withLock(projectDir, async () => {
      const fresh = load(projectDir)
      if (fresh.errors.length > 0) return { ok: false as const, error: '节点表校验未通过，无法生成配套材料' }
      const freshUnit = fresh.board.nodes.find((n) => n.id === unit.id)
      if (freshUnit == null || !isDeliverableUnit(fresh.board, freshUnit)) {
        return { ok: false as const, error: `配套材料节点不存在：${unit.id}` }
      }
      const drv = driverWithRunOptions(projectDir, deps.driver!)
      const runner: DeliverableAiRunner = async (r) => {
        const billingLabel = (freshUnit.title || freshUnit.id) + ' · ' + r.label
        const quick = await runQuickLlmText(drv, {
          system: '你是专业的方案文档撰写助手。严格按要求输出可直接落入文档的纯净正文 Markdown，不得输出多余寒暄或代码块围栏。',
          prompt: r.prompt,
          maxTokens: 4096,
          timeoutMs: 60_000,
          billing: {
            stateDir: deps.stateDir,
            category: 'deliverable',
            project: projectDir,
            projectName: fresh.board.plan?.name || projectName,
            label: billingLabel,
          },
        })
        if (quick.ok) {
          const cleaned = extractAiParagraphText({ text: quick.text })
          if (cleaned !== '') {
            return { ok: true, text: cleaned }
          }
        }
        const quickReason = !quick.ok ? quick.reason : '直连 LLM 返回空正文'
        const fallbackPrompt = r.prompt
          + '\n- 若环境提供 structured_output 工具，请调用 structured_output 并将最终正文放入 text 字段；否则直接输出最终正文 Markdown。'
        const out = await runScopedSubagent(projectDir, fresh.board, drv, {
          ...r,
          prompt: fallbackPrompt,
          readOnly: r.readOnly ?? true,
          role: 'text_only',
        })
        if (deps.usage != null) {
          recordSubagentBillingAsync(
            { stateDir: deps.stateDir, usage: deps.usage },
            {
              childId: out.childId,
              category: 'deliverable',
              project: projectDir,
              projectName: fresh.board.plan?.name || projectName,
              label: billingLabel,
            },
          )
        }
        if (!out.ok) {
          return { ...out, error: out.error || quickReason }
        }
        const cleaned = extractAiParagraphText(out)
        if (cleaned === '') {
          return { ...out, ok: false, error: out.error || `AI 未返回有效正文（${quickReason}）` }
        }
        return { ...out, text: cleaned }
      }
      const gen = await generateDeliverableAiSlots(fresh.board, projectDir, freshUnit, runner, {
        ...(slotKey !== '' ? { slotKey } : {}),
      })
      freshUnit.updatedAt = new Date().toISOString()
      save(projectDir, fresh.board, { actor: 'chat:tool-deliverable-generate' })
      invalidateStateSnapshot(projectDir)
      return { ok: true as const, gen, title: freshUnit.title }
    })

    if (!genRes.ok) {
      return { ok: false, action, project: projectDir, name: projectName, deliverableId: unit.id, error: genRes.error }
    }
    try { deps.cloudDaemon?.notifyLocalProjectWrite(projectDir) } catch { /* ignore */ }

    const { gen, title: freshTitle } = genRes
    const warnings = [
      ...gen.rendered.warnings,
      ...gen.errors.map((e) => `槽位「${e.key}」生成失败：${e.error}`),
    ]
    if (gen.errors.length > 0 && gen.generatedKeys.length === 0) {
      return {
        ok: false,
        action,
        project: projectDir,
        name: projectName,
        deliverableId: unit.id,
        error: gen.errors.map((e) => `${e.key}：${e.error}`).join('；'),
        warnings,
      }
    }

    return {
      ok: true,
      action,
      needsConfirmation: false,
      project: projectDir,
      name: projectName,
      deliverableId: unit.id,
      generatedSlots: gen.generatedKeys,
      warnings,
      preview: `已为 Word 配套材料《${freshTitle}》生成 ${gen.generatedKeys.length} 个 AI 槽位（${gen.generatedKeys.join('、')}）${warnings.length > 0 ? `，另有 ${warnings.length} 条提示` : ''}`,
      uiAction: {
        kind: 'open_deliverable',
        label: `在工作台查看配套材料「${freshTitle}」`,
        project: projectDir,
        name: projectName,
        deliverableId: unit.id,
      },
    }
  }

  // 4) add_unit（新增章/子章或任务节，支持定序、一步带初始子节与初始正文落盘，两阶段确认）
  if (action === 'add_unit') {
    const nums = headingNumbersOf(board)
    if (args.nodeType !== undefined && args.nodeType !== 'task' && args.nodeType !== 'module') {
      return { ok: false, action, project: projectDir, name: projectName, error: 'add_unit 的 nodeType 仅支持 task 或 module' }
    }
    const nodeType: 'task' | 'module' = args.nodeType ?? 'task'
    const title = String(args.title ?? '').trim().slice(0, 120)
    if (title === '') {
      return {
        ok: false,
        action,
        project: projectDir,
        name: projectName,
        error: nodeType === 'module' ? 'add_unit 新建章/子章需要提供非空的标题（title）' : 'add_unit 需要提供非空的节点标题（title）',
      }
    }

    if (nodeType === 'task' && args.children !== undefined) {
      return { ok: false, action, project: projectDir, name: projectName, error: '仅新建章/子章（nodeType="module"）时支持传入 children 初始子节清单' }
    }
    if (nodeType === 'module') {
      if ((typeof args.prompt === 'string' && args.prompt.trim() !== '') || (typeof args.content === 'string' && args.content.trim() !== '')) {
        return { ok: false, action, project: projectDir, name: projectName, error: '新建章/子章（nodeType="module"）不支持直接写 prompt 或 content，请通过 children 数组传入各子节的写作指令或初始正文' }
      }
      if (Array.isArray(args.deps) && args.deps.length > 0) {
        return { ok: false, action, project: projectDir, name: projectName, error: '章/子章（nodeType="module"）不支持设置前置依赖 deps，请在各子节 children[].deps 中配置' }
      }
      if (Array.isArray(args.externalDeps) && args.externalDeps.length > 0) {
        return { ok: false, action, project: projectDir, name: projectName, error: '章/子章（nodeType="module"）不支持设置跨项目依赖 externalDeps，请在各子节 children[].externalDeps 中配置' }
      }
    }

    const beforeRaw = typeof args.beforeUnit === 'string' ? args.beforeUnit.trim() : ''
    const afterRaw = typeof args.afterUnit === 'string' ? args.afterUnit.trim() : ''
    if (beforeRaw !== '' && afterRaw !== '') {
      return { ok: false, action, project: projectDir, name: projectName, error: 'beforeUnit 与 afterUnit 不能同时指定，请二选一' }
    }

    const posRaw = typeof args.insertPosition === 'string' ? args.insertPosition.trim() : ''
    if (posRaw !== '' && posRaw !== 'start' && posRaw !== 'end') {
      return { ok: false, action, project: projectDir, name: projectName, error: 'insertPosition 仅支持 start 或 end' }
    }

    // 解析显式 parent
    const hasExplicitParent = args.parent !== undefined
    let explicitParentId: string | null = null
    let explicitParentMod: Unit | null = null
    if (hasExplicitParent) {
      if (args.parent === null || String(args.parent).trim() === '') {
        if (nodeType === 'task') {
          return {
            ok: false,
            action,
            project: projectDir,
            name: projectName,
            error: '新建任务节点（nodeType="task"）必须挂在已有章下，不能设为顶层；请指定 parent 父章，或先用 nodeType="module" 新建章',
          }
        }
        explicitParentId = null
        explicitParentMod = null
      } else {
        const modHit = resolveModuleInBoard(board, String(args.parent), nums)
        if (!modHit.ok) {
          return { ok: false, action, project: projectDir, name: projectName, error: modHit.error, unitCandidates: modHit.candidates }
        }
        explicitParentMod = modHit.module
        explicitParentId = modHit.module.id
      }
    }

    // 解析 beforeUnit / afterUnit 参考节点
    let beforeNode: Unit | null = null
    let afterNode: Unit | null = null
    if (beforeRaw !== '') {
      const br = resolveAddUnitAnchor(board, beforeRaw, nums, nodeType, hasExplicitParent, explicitParentId)
      if (!br.ok) {
        return { ok: false, action, project: projectDir, name: projectName, error: 'beforeUnit 解析失败：' + br.error, unitCandidates: br.candidates }
      }
      beforeNode = br.node
    }
    if (afterRaw !== '') {
      const ar = resolveAddUnitAnchor(board, afterRaw, nums, nodeType, hasExplicitParent, explicitParentId)
      if (!ar.ok) {
        return { ok: false, action, project: projectDir, name: projectName, error: 'afterUnit 解析失败：' + ar.error, unitCandidates: ar.candidates }
      }
      afterNode = ar.node
    }
    const anchorNode = beforeNode ?? afterNode

    // 合并 parent 与参考节点层级校验 / 自动继承
    let parentId: string | null = null
    let parentMod: Unit | null = null
    if (hasExplicitParent) {
      parentId = explicitParentId
      parentMod = explicitParentMod
      if (anchorNode != null && (anchorNode.parent ?? null) !== parentId) {
        const anchorParent = anchorNode.parent != null ? board.nodes.find((n) => n.id === anchorNode.parent) : null
        const anchorLevelDesc = anchorParent != null ? `章「${anchorParent.title}（${anchorParent.id}）」下` : '顶层'
        const targetLevelDesc = parentMod != null ? `章「${parentMod.title}（${parentMod.id}）」下` : '顶层'
        return {
          ok: false,
          action,
          project: projectDir,
          name: projectName,
          error: `指定的 parent（${targetLevelDesc}）与参考节点「${anchorNode.title}（${anchorNode.id}）」所在层级（${anchorLevelDesc}）不一致，无法插入`,
        }
      }
    } else if (anchorNode != null) {
      parentId = anchorNode.parent ?? null
      if (nodeType === 'task' && parentId == null) {
        return {
          ok: false,
          action,
          project: projectDir,
          name: projectName,
          error: `参考节点「${anchorNode.title}（${anchorNode.id}）」位于顶层，任务节点（nodeType="task"）不能直接建在顶层；请先用 nodeType="module" 新建章，或显式指定 parent 父章`,
        }
      }
      if (parentId != null) {
        parentMod = board.nodes.find((n) => n.id === parentId && n.type === 'module') ?? null
        if (parentMod == null) {
          return { ok: false, action, project: projectDir, name: projectName, error: `参考节点的父章（${parentId}）不存在` }
        }
      }
    } else if (nodeType === 'task') {
      const modHit = resolveModuleInBoard(board, '', nums)
      if (!modHit.ok) {
        return { ok: false, action, project: projectDir, name: projectName, error: modHit.error, unitCandidates: modHit.candidates }
      }
      parentMod = modHit.module
      parentId = modHit.module.id
    }

    // 校验顶层前置章选项 doc / prepend
    const isDocFalse = args.doc === false
    const isPrepend = args.prepend === true
    if (isDocFalse && (nodeType !== 'module' || parentId != null)) {
      return { ok: false, action, project: projectDir, name: projectName, error: 'doc=false 仅用于新建顶层前置章（nodeType="module" 且 parent 为空或 null）' }
    }
    if (isPrepend && (nodeType !== 'module' || parentId != null)) {
      return { ok: false, action, project: projectDir, name: projectName, error: 'prepend=true 仅用于新建顶层章（nodeType="module" 且 parent 为空或 null）' }
    }
    if (isPrepend && anchorNode != null) {
      return { ok: false, action, project: projectDir, name: projectName, error: 'prepend=true 与 beforeUnit/afterUnit 不能同时指定' }
    }

    const effectiveInsertPosition = !isPrepend && anchorNode == null && posRaw !== '' ? posRaw : ''
    const cleanedTags = cleanAddUnitTags(args.tags)

    // 校验任务节点正文/模板/指令 或 模块附带 children[]
    let singleTaskSpec: PreparedAddUnitTaskSpec | null = null
    const preparedChildren: PreparedAddUnitTaskSpec[] = []

    if (nodeType === 'task') {
      const prep = prepareAddUnitTaskSpec({
        deps,
        projectDir,
        board,
        parentPreviewId: parentId ?? 'm-preview',
        input: {
          title,
          mode: args.mode,
          prompt: args.prompt,
          content: args.content,
          deps: args.deps,
          externalDeps: args.externalDeps,
          tags: args.tags,
        },
        labelPrefix: 'add_unit ',
      })
      if (!prep.ok) {
        return { ok: false, action, project: projectDir, name: projectName, error: prep.error, projectCandidates: prep.projectCandidates, unitCandidates: prep.candidates }
      }
      singleTaskSpec = prep.spec
    } else if (args.children !== undefined) {
      if (!Array.isArray(args.children) || args.children.length === 0 || args.children.length > MAX_ADD_UNIT_CHILDREN) {
        return {
          ok: false,
          action,
          project: projectDir,
          name: projectName,
          error: `children 必须是包含 1–${MAX_ADD_UNIT_CHILDREN} 项的子节数组`,
        }
      }
      for (let i = 0; i < args.children.length; i += 1) {
        const rawChild = args.children[i]
        if (rawChild == null || typeof rawChild !== 'object' || Array.isArray(rawChild)) {
          return { ok: false, action, project: projectDir, name: projectName, error: `第 ${i + 1} 个子节格式非法，必须为对象` }
        }
        const prep = prepareAddUnitTaskSpec({
          deps,
          projectDir,
          board,
          parentPreviewId: 'm-preview',
          input: rawChild,
          labelPrefix: `第 ${i + 1} 个子节`,
        })
        if (!prep.ok) {
          return { ok: false, action, project: projectDir, name: projectName, error: prep.error, projectCandidates: prep.projectCandidates, unitCandidates: prep.candidates }
        }
        preparedChildren.push(prep.spec)
      }
    }

    const wrapInSiblingModule = nodeType === 'task'
      && singleTaskSpec != null
      && shouldWrapTaskInSiblingModule(board, parentMod, singleTaskSpec.title, anchorNode)
    const directTaskLead = nodeType === 'task'
      && singleTaskSpec != null
      && !wrapInSiblingModule
      && shouldMarkDirectTaskLead(board, parentMod, singleTaskSpec.title)

    // 在板子副本上完整演练章 + 全部初始子节的结构、排序与防成环校验
    const probeBoard = structuredClone(board)
    if (nodeType === 'task' && singleTaskSpec != null && wrapInSiblingModule) {
      const probeModId = allocNewUnitId(probeBoard, 'm')
      const probeModRes = addUnit(probeBoard, {
        id: probeModId,
        type: 'module',
        parent: parentId,
        title: singleTaskSpec.title,
        ...(beforeNode != null ? { insertBefore: beforeNode.id } : {}),
        ...(afterNode != null ? { insertAfter: afterNode.id } : {}),
        ...(effectiveInsertPosition !== '' ? { insertPosition: effectiveInsertPosition } : {}),
      })
      if (probeModRes.changed.length === 0) {
        return { ok: false, action, project: projectDir, name: projectName, error: probeModRes.skipped[0]?.reason ?? '新增同名标题子章预检未通过' }
      }
      const probeTaskId = allocNewUnitId(probeBoard, 'n')
      const probeTaskRes = addUnit(probeBoard, {
        id: probeTaskId,
        type: 'task',
        parent: probeModId,
        title: singleTaskSpec.title,
        lead: true,
        deps: singleTaskSpec.depIds,
        ...(singleTaskSpec.externalDeps.length > 0 ? { externalDeps: singleTaskSpec.externalDeps } : {}),
        mode: singleTaskSpec.mode,
        ...(singleTaskSpec.mode === 'fixed' ? { cmd: 'snippet:' + probeTaskId } : {}),
        ...(singleTaskSpec.tags.length > 0 ? { tags: singleTaskSpec.tags } : {}),
        insertPosition: 'start',
      }, undefined, { currentProject: projectDir })
      if (probeTaskRes.changed.length === 0) {
        return { ok: false, action, project: projectDir, name: projectName, error: probeTaskRes.skipped[0]?.reason ?? '新增同名内容节点预检未通过' }
      }
    } else if (nodeType === 'task' && singleTaskSpec != null) {
      const probeId = allocNewUnitId(probeBoard, 'n')
      const probeRes = addUnit(probeBoard, {
        id: probeId,
        type: 'task',
        parent: parentId,
        title: singleTaskSpec.title,
        ...(directTaskLead ? { lead: true } : {}),
        deps: singleTaskSpec.depIds,
        ...(singleTaskSpec.externalDeps.length > 0 ? { externalDeps: singleTaskSpec.externalDeps } : {}),
        mode: singleTaskSpec.mode,
        ...(singleTaskSpec.mode === 'fixed' ? { cmd: 'snippet:' + probeId } : {}),
        ...(singleTaskSpec.tags.length > 0 ? { tags: singleTaskSpec.tags } : {}),
        ...(beforeNode != null ? { insertBefore: beforeNode.id } : {}),
        ...(afterNode != null ? { insertAfter: afterNode.id } : {}),
        ...(effectiveInsertPosition !== '' ? { insertPosition: effectiveInsertPosition } : {}),
      }, undefined, { currentProject: projectDir })
      if (probeRes.changed.length === 0) {
        return { ok: false, action, project: projectDir, name: projectName, error: probeRes.skipped[0]?.reason ?? '新增节点预检未通过' }
      }
    } else {
      const probeModId = allocNewUnitId(probeBoard, 'm')
      const probeModRes = addUnit(probeBoard, {
        id: probeModId,
        type: 'module',
        parent: parentId,
        title,
        ...(isDocFalse ? { doc: false } : {}),
        ...(isPrepend ? { prepend: true } : {}),
        ...(cleanedTags.length > 0 ? { tags: cleanedTags } : {}),
        ...(beforeNode != null ? { insertBefore: beforeNode.id } : {}),
        ...(afterNode != null ? { insertAfter: afterNode.id } : {}),
        ...(effectiveInsertPosition !== '' ? { insertPosition: effectiveInsertPosition } : {}),
      })
      if (probeModRes.changed.length === 0) {
        return { ok: false, action, project: projectDir, name: projectName, error: probeModRes.skipped[0]?.reason ?? '新增章节预检未通过' }
      }
      let prevProbeChildId = ''
      for (let i = 0; i < preparedChildren.length; i += 1) {
        const c = preparedChildren[i]
        const childLead = i === 0 && !isDocFalse && normHeadingTitle(c.title) !== '' && normHeadingTitle(c.title) === normHeadingTitle(title)
        const probeChildId = allocNewUnitId(probeBoard, 'n')
        const probeChildRes = addUnit(probeBoard, {
          id: probeChildId,
          type: 'task',
          parent: probeModId,
          title: c.title,
          ...(childLead ? { lead: true } : {}),
          deps: c.depIds,
          ...(c.externalDeps.length > 0 ? { externalDeps: c.externalDeps } : {}),
          mode: c.mode,
          ...(c.mode === 'fixed' ? { cmd: 'snippet:' + probeChildId } : {}),
          ...(c.tags.length > 0 ? { tags: c.tags } : {}),
          ...(i === 0 ? { insertPosition: 'start' } : { insertAfter: prevProbeChildId }),
        }, undefined, { currentProject: projectDir })
        if (probeChildRes.changed.length === 0) {
          return {
            ok: false,
            action,
            project: projectDir,
            name: projectName,
            error: `第 ${i + 1} 个子节「${c.title}」预检未通过：${probeChildRes.skipped[0]?.reason ?? '未知错误'}`,
          }
        }
        prevProbeChildId = probeChildId
      }
    }

    const guard = checkLibraryConfirmGuard(
      exec,
      'project:add_unit',
      {
        projectDir,
        nodeType,
        wrapInSiblingModule,
        parentId: parentId ?? null,
        beforeId: beforeNode?.id ?? '',
        afterId: afterNode?.id ?? '',
        insertPosition: effectiveInsertPosition,
        doc: isDocFalse ? false : true,
        prepend: isPrepend,
        title,
        mode: singleTaskSpec != null ? singleTaskSpec.mode : 'module',
        prompt: singleTaskSpec?.normalizedPrompt ?? '',
        content: singleTaskSpec?.rawContent ?? '',
        deps: singleTaskSpec?.depIds ?? [],
        externalDeps: singleTaskSpec?.externalDeps ?? [],
        tags: singleTaskSpec?.tags ?? cleanedTags,
        children: preparedChildren.map((c) => ({
          title: c.title,
          mode: c.mode,
          prompt: c.normalizedPrompt,
          content: c.rawContent,
          deps: c.depIds,
          externalDeps: c.externalDeps,
          tags: c.tags,
        })),
      },
      args.confirmed === true,
      args.confirmToken,
      buildConfirmTargetKey('add_unit', projectDir, parentId ?? 'root', title),
    )

    const positionLabel = isPrepend
      ? '置顶（最前面）'
      : beforeNode != null
        ? `紧邻 ${formatAnchorBrief(beforeNode, nums)} 之前`
        : afterNode != null
          ? `紧随 ${formatAnchorBrief(afterNode, nums)} 之后`
          : effectiveInsertPosition === 'start'
            ? '目标层级开头'
            : '目标层级末尾'
    const parentDesc = parentMod != null
      ? `${formatAnchorBrief(parentMod, nums)}（${parentMod.id}）`
      : '顶层（一级章）'

    if (!guard.ok) {
      const kindLabel = nodeType === 'module'
        ? (parentId == null ? (isDocFalse ? '顶层前置章' : '顶层一级章') : '子章')
        : wrapInSiblingModule
          ? `同名标题子章（module）+ 同名内容节点（${singleTaskSpec!.mode === 'fixed' ? '固定模板' : '生成类'}）`
          : (singleTaskSpec!.mode === 'fixed' ? '固定模板节点（fixed）' : '生成类节点（generated）')
      const details: string[] = [
        `项目：${projectName}`,
        `新建类型：${kindLabel}`,
        ...(wrapInSiblingModule
          ? ['结构对齐：目标父章已存在同级子章，将按「标题与节点分离」规范同步创建同名标题子章与内容节点（lead）']
          : []),
        `目标父章：${parentDesc}`,
        `插入位置：${positionLabel}`,
        `${nodeType === 'module' ? '章节标题' : (wrapInSiblingModule ? '子章与节点标题' : '新节标题')}：${title}`,
      ]
      if (singleTaskSpec != null) {
        if (singleTaskSpec.mode === 'generated' && singleTaskSpec.normalizedPrompt !== '') {
          details.push(`写作指令：${singleTaskSpec.normalizedPrompt.length} 字（已自动补齐工作台格式协议）`)
        }
        if (singleTaskSpec.mode === 'generated' && singleTaskSpec.rawContent.trim() !== '') {
          details.push(`初始正文：${singleTaskSpec.rawContent.trim().length} 字（落盘后自动归档 v1 并标为已完成待确认态）`)
        }
        if (singleTaskSpec.mode === 'fixed' && singleTaskSpec.rawContent.trim() !== '') {
          details.push(`固定模板：${singleTaskSpec.rawContent.trim().length} 字${singleTaskSpec.tplSummaryText ? `（${singleTaskSpec.tplSummaryText}）` : ''}`)
        }
        if (singleTaskSpec.depIds.length > 0) {
          details.push(`前置依赖（${singleTaskSpec.depIds.length} 项）：${formatDepsSummary(board, singleTaskSpec.depIds)}`)
        }
        if (singleTaskSpec.externalDepsResolved.length > 0) {
          details.push(...formatExternalDepsDetailLines(singleTaskSpec.externalDepsResolved))
        }
        if (singleTaskSpec.tags.length > 0) {
          details.push(`标签：${singleTaskSpec.tags.join('、')}`)
        }
      } else {
        if (cleanedTags.length > 0) {
          details.push(`标签：${cleanedTags.join('、')}`)
        }
        if (preparedChildren.length > 0) {
          details.push(`附带初始子节（${preparedChildren.length} 个）：`)
          for (let i = 0; i < Math.min(preparedChildren.length, 10); i += 1) {
            const c = preparedChildren[i]
            const cMeta: string[] = [c.mode === 'fixed' ? '固定模板' : '生成类']
            if (c.mode === 'generated' && c.rawContent.trim() !== '') {
              cMeta.push(`初始正文 ${c.rawContent.trim().length} 字`)
            } else if (c.mode === 'fixed' && c.rawContent.trim() !== '') {
              cMeta.push(`模板 ${c.rawContent.trim().length} 字${c.tplSummaryText ? `·${c.tplSummaryText}` : ''}`)
            }
            if (c.mode === 'generated' && c.normalizedPrompt !== '') {
              cMeta.push(`指令 ${c.normalizedPrompt.length} 字`)
            }
            details.push(`  ${i + 1}. ${c.title}（${cMeta.join('，')}）`)
          }
          if (preparedChildren.length > 10) {
            details.push(`  …等共 ${preparedChildren.length} 个子节`)
          }
        }
      }
      const preview = nodeType === 'module'
        ? `将在项目《${projectName}》${parentMod != null ? `章节「${parentMod.title}」下` : '顶层'}新建${kindLabel}「${title}」（${positionLabel}${preparedChildren.length > 0 ? `，含 ${preparedChildren.length} 个初始子节` : ''}）${confirmBlockSuffix(guard)}`
        : wrapInSiblingModule
          ? `将在项目《${projectName}》章节「${parentMod!.title}」下按同级「标题与节点分离」规范同步创建同名标题子章与内容节点「${title}」（${positionLabel}${singleTaskSpec!.mode === 'generated' && singleTaskSpec!.rawContent.trim() !== '' ? `，写入初始正文 ${singleTaskSpec!.rawContent.trim().length} 字` : ''}）${confirmBlockSuffix(guard)}`
          : `将在项目《${projectName}》章节「${parentMod!.title}」下新增${kindLabel}「${title}」（${positionLabel}${singleTaskSpec!.mode === 'generated' && singleTaskSpec!.rawContent.trim() !== '' ? `，写入初始正文 ${singleTaskSpec!.rawContent.trim().length} 字` : ''}）${confirmBlockSuffix(guard)}`
      const confirmSummary = nodeType === 'module'
        ? `新建${kindLabel}「${title}」${preparedChildren.length > 0 ? `（含 ${preparedChildren.length} 个初始子节）` : ''}`.slice(0, 80)
        : wrapInSiblingModule
          ? `在「${parentMod!.title}」下新建子章与节点「${title}」`.slice(0, 80)
          : `在「${parentMod!.title}」下新增节点「${title}」`.slice(0, 80)
      return {
        ok: true,
        action,
        needsConfirmation: true,
        confirmToken: guard.confirmToken,
        project: projectDir,
        name: projectName,
        preview,
        uiAction: {
          kind: 'confirm_action',
          label: nodeType === 'module' ? '确认新增章节' : (wrapInSiblingModule ? '确认新增子章与节点' : '确认新增节点'),
          confirmToken: guard.confirmToken,
          confirmSummary,
          confirmDetails: details,
          confirmPreview: preview.slice(0, 160),
          confirmStatus: 'pending',
        },
      }
    }

    const created = await withLock(projectDir, () => {
      const fresh = load(projectDir)
      if (fresh.errors.length > 0) {
        return { ok: false as const, error: '节点表校验未通过，无法新增节点' }
      }
      const b = fresh.board
      if (parentId != null && !b.nodes.some((n) => n.id === parentId && n.type === 'module')) {
        return { ok: false as const, error: `目标父章（${parentId}）已不存在，请刷新后重试` }
      }
      if (beforeNode != null && !b.nodes.some((n) => n.id === beforeNode!.id)) {
        return { ok: false as const, error: `参考节点（${beforeNode.id}）已不存在，请刷新后重试` }
      }
      if (afterNode != null && !b.nodes.some((n) => n.id === afterNode!.id)) {
        return { ok: false as const, error: `参考节点（${afterNode.id}）已不存在，请刷新后重试` }
      }

      const sc = deps.resolveScenario?.(b) ?? resolveBoardScenario(b, deps.scenarioRoots)
      const usedOutputs = new Set<string>()
      for (const n of b.nodes) {
        if (n.type !== 'task') continue
        const mainOut = (n.output ?? '').trim().replace(/\\/g, '/').toLowerCase()
        if (mainOut !== '') usedOutputs.add(mainOut)
        for (const p of n.products ?? []) {
          const pOut = String(p ?? '').trim().replace(/\\/g, '/').toLowerCase()
          if (pOut !== '') usedOutputs.add(pOut)
        }
      }
      const rawOutTpl = (sc?.units.output ?? '').trim()
      const isDefaultIdTpl = rawOutTpl === '' || /\{(?:id|seq)\}/i.test(rawOutTpl)
      const allocOutput = (uid: string, uTitle: string): string => {
        const isRandomShortId = /^(?:n|u)-/i.test(uid)
        if (isDefaultIdTpl && isRandomShortId) {
          const safeTitle = String(uTitle ?? '')
            .trim()
            .replace(/[\\/:*?"<>|\r\n\t]+/g, '_')
            .replace(/\.{2,}/g, '_')
            .replace(/\s+/g, ' ')
            .replace(/^[._\s]+|[._\s]+$/g, '')
            .slice(0, 80)
            .trim()
          if (safeTitle !== '') {
            return allocUniqueNodeOutput(usedOutputs, safeTitle, '_源/内容源/节/', '.md')
          }
          const fallback = `_源/内容源/节/${uid}.md`
          usedOutputs.add(fallback.toLowerCase())
          return fallback
        }
        let out = artifactPathOf(uid, uTitle, sc?.units.output).trim().replace(/\\/g, '/')
        if (out === '' || usedOutputs.has(out.toLowerCase())) {
          out = `_源/内容源/节/${uid}.md`
        }
        usedOutputs.add(out.toLowerCase())
        return out
      }

      const writtenOutputFiles: string[] = []
      const writtenTemplateIds: string[] = []
      const writtenInstructionIds: string[] = []
      const pendingEvents: Array<{ kind: string; [k: string]: unknown }> = []
      const at = new Date().toISOString()

      const rollbackWritten = (): void => {
        for (const f of writtenOutputFiles) {
          try { if (existsSync(f)) rmSync(f, { force: true }) } catch { /* ignore */ }
        }
        for (const tid of writtenTemplateIds) {
          try { removeProjectTemplateText(projectDir, tid) } catch { /* ignore */ }
        }
        for (const iid of writtenInstructionIds) {
          try { removeInstructionText(projectDir, iid) } catch { /* ignore */ }
        }
      }

      const applyTaskSideEffects = (taskNode: Unit, spec: PreparedAddUnitTaskSpec): { ok: true } | { ok: false; error: string } => {
        if (spec.mode === 'fixed' && spec.rawContent.trim() !== '' && isSafeTemplateId(taskNode.id)) {
          const bytes = writeProjectTemplateText(projectDir, taskNode.id, spec.rawContent)
          writtenTemplateIds.push(taskNode.id)
          pendingEvents.push({ kind: 'unit_template', id: taskNode.id, bytes, mode: 'save' })
        }
        if (spec.mode === 'generated' && spec.normalizedPrompt.trim() !== '' && isSafeInstructionId(taskNode.id)) {
          const bytes = writeInstructionText(projectDir, taskNode.id, spec.normalizedPrompt)
          writtenInstructionIds.push(taskNode.id)
          pendingEvents.push({ kind: 'unit_instruction', id: taskNode.id, bytes, mode: 'save' })
        }
        if (spec.mode === 'generated' && spec.rawContent.trim() !== '') {
          const outAbs = outputAbs(projectDir, taskNode.output ?? '')
          if (outAbs == null) {
            return { ok: false, error: `节点「${taskNode.title}」产物路径非法，无法写入初始正文` }
          }
          try {
            mkdirSync(dirname(outAbs), { recursive: true })
            writeFileAtomic(outAbs, spec.rawContent, 'utf8')
            writtenOutputFiles.push(outAbs)
          } catch (e) {
            return { ok: false, error: `写入节点「${taskNode.title}」初始正文失败：${e instanceof Error ? e.message : String(e)}` }
          }
          const arch = archiveVersion(projectDir, taskNode, 'ai', 0, { note: '新建节点初始正文' })
          if (!arch.ok) {
            return { ok: false, error: `归档节点「${taskNode.title}」初始正文版本失败：${String(arch.error)}` }
          }
          const bytes = Buffer.byteLength(spec.rawContent, 'utf8')
          taskNode.status = 'done'
          taskNode.confirmed = false
          taskNode.phase = undefined
          taskNode.owner = null
          taskNode.lease = null
          taskNode.lastReject = null
          taskNode.updatedAt = at
          taskNode.evidence = Array.isArray(taskNode.evidence) ? taskNode.evidence : []
          taskNode.evidence.push({ check: 'file', path: taskNode.output ?? '', ok: true, at, note: 'ai · ' + String(bytes) + 'B' })
          pendingEvents.push({
            kind: 'unit_version',
            id: taskNode.id,
            n: arch.n,
            outcome: 'ai',
            unchanged: arch.unchanged,
            via: 'create-node',
          })
        }
        return { ok: true }
      }

      const createdNodes: Unit[] = []
      let firstCreatedTask: Unit | null = null

      try {
        if (nodeType === 'task' && singleTaskSpec != null && wrapInSiblingModule) {
          const modId = allocNewUnitId(b, 'm')
          const modRes = addUnit(b, {
            id: modId,
            type: 'module',
            parent: parentId,
            title: singleTaskSpec.title,
            ...(beforeNode != null ? { insertBefore: beforeNode.id } : {}),
            ...(afterNode != null ? { insertAfter: afterNode.id } : {}),
            ...(effectiveInsertPosition !== '' ? { insertPosition: effectiveInsertPosition } : {}),
          }, at)
          if (modRes.changed.length === 0) {
            return { ok: false as const, error: modRes.skipped[0]?.reason ?? '新增同名标题子章失败' }
          }
          const modNode = b.nodes.find((n) => n.id === modId)!
          createdNodes.push(modNode)

          const newId = allocNewUnitId(b, 'n')
          const output = allocOutput(newId, singleTaskSpec.title)
          const cmd = singleTaskSpec.mode === 'fixed' ? 'snippet:' + newId.replace(/[^A-Za-z0-9._-]/g, '_') : undefined
          const r = addUnit(b, {
            id: newId,
            type: 'task',
            parent: modId,
            title: singleTaskSpec.title,
            lead: true,
            deps: singleTaskSpec.depIds,
            ...(singleTaskSpec.externalDeps.length > 0 ? { externalDeps: singleTaskSpec.externalDeps } : {}),
            output,
            mode: singleTaskSpec.mode,
            ...(cmd != null ? { cmd } : {}),
            ...(singleTaskSpec.tags.length > 0 ? { tags: singleTaskSpec.tags } : {}),
            insertPosition: 'start',
          }, at, { currentProject: projectDir })
          if (r.changed.length === 0) {
            rollbackWritten()
            return { ok: false as const, error: r.skipped[0]?.reason ?? '新增同名内容节点失败' }
          }
          const node = b.nodes.find((n) => n.id === newId)!
          const side = applyTaskSideEffects(node, singleTaskSpec)
          if (!side.ok) {
            rollbackWritten()
            return { ok: false as const, error: side.error }
          }
          createdNodes.push(node)
          firstCreatedTask = node
        } else if (nodeType === 'task' && singleTaskSpec != null) {
          const newId = allocNewUnitId(b, 'n')
          const output = allocOutput(newId, singleTaskSpec.title)
          const cmd = singleTaskSpec.mode === 'fixed' ? 'snippet:' + newId.replace(/[^A-Za-z0-9._-]/g, '_') : undefined
          const freshParentMod = parentId != null ? b.nodes.find((n) => n.id === parentId && n.type === 'module') : null
          const markLead = shouldMarkDirectTaskLead(b, freshParentMod, singleTaskSpec.title)
          const r = addUnit(b, {
            id: newId,
            type: 'task',
            parent: parentId,
            title: singleTaskSpec.title,
            ...(markLead ? { lead: true } : {}),
            deps: singleTaskSpec.depIds,
            ...(singleTaskSpec.externalDeps.length > 0 ? { externalDeps: singleTaskSpec.externalDeps } : {}),
            output,
            mode: singleTaskSpec.mode,
            ...(cmd != null ? { cmd } : {}),
            ...(singleTaskSpec.tags.length > 0 ? { tags: singleTaskSpec.tags } : {}),
            ...(beforeNode != null ? { insertBefore: beforeNode.id } : {}),
            ...(afterNode != null ? { insertAfter: afterNode.id } : {}),
            ...(effectiveInsertPosition !== '' ? { insertPosition: effectiveInsertPosition } : {}),
          }, at, { currentProject: projectDir })
          if (r.changed.length === 0) {
            return { ok: false as const, error: r.skipped[0]?.reason ?? '新增节点失败' }
          }
          const node = b.nodes.find((n) => n.id === newId)!
          const side = applyTaskSideEffects(node, singleTaskSpec)
          if (!side.ok) {
            rollbackWritten()
            return { ok: false as const, error: side.error }
          }
          createdNodes.push(node)
          firstCreatedTask = node
        } else {
          const modId = allocNewUnitId(b, 'm')
          const modRes = addUnit(b, {
            id: modId,
            type: 'module',
            parent: parentId,
            title,
            ...(isDocFalse ? { doc: false } : {}),
            ...(isPrepend ? { prepend: true } : {}),
            ...(cleanedTags.length > 0 ? { tags: cleanedTags } : {}),
            ...(beforeNode != null ? { insertBefore: beforeNode.id } : {}),
            ...(afterNode != null ? { insertAfter: afterNode.id } : {}),
            ...(effectiveInsertPosition !== '' ? { insertPosition: effectiveInsertPosition } : {}),
          }, at)
          if (modRes.changed.length === 0) {
            return { ok: false as const, error: modRes.skipped[0]?.reason ?? '新增章节失败' }
          }
          const modNode = b.nodes.find((n) => n.id === modId)!
          createdNodes.push(modNode)

          let prevChildId = ''
          for (let i = 0; i < preparedChildren.length; i += 1) {
            const c = preparedChildren[i]
            const childLead = i === 0 && !isDocFalse && normHeadingTitle(c.title) !== '' && normHeadingTitle(c.title) === normHeadingTitle(title)
            const childId = allocNewUnitId(b, 'n')
            const output = allocOutput(childId, c.title)
            const cmd = c.mode === 'fixed' ? 'snippet:' + childId.replace(/[^A-Za-z0-9._-]/g, '_') : undefined
            const cRes = addUnit(b, {
              id: childId,
              type: 'task',
              parent: modId,
              title: c.title,
              ...(childLead ? { lead: true } : {}),
              deps: c.depIds,
              ...(c.externalDeps.length > 0 ? { externalDeps: c.externalDeps } : {}),
              output,
              mode: c.mode,
              ...(cmd != null ? { cmd } : {}),
              ...(c.tags.length > 0 ? { tags: c.tags } : {}),
              ...(i === 0 ? { insertPosition: 'start' } : { insertAfter: prevChildId }),
            }, at, { currentProject: projectDir })
            if (cRes.changed.length === 0) {
              rollbackWritten()
              return { ok: false as const, error: `新增第 ${i + 1} 个子节「${c.title}」失败：${cRes.skipped[0]?.reason ?? '未知错误'}` }
            }
            const childNode = b.nodes.find((n) => n.id === childId)!
            const side = applyTaskSideEffects(childNode, c)
            if (!side.ok) {
              rollbackWritten()
              return { ok: false as const, error: side.error }
            }
            createdNodes.push(childNode)
            if (firstCreatedTask == null) firstCreatedTask = childNode
            prevChildId = childId
          }
        }

        const saved = save(projectDir, b, { actor: 'chat:tool-add-unit' })
        for (const ev of pendingEvents) {
          appendEvent(projectDir, ev)
        }
        for (const cn of createdNodes) {
          appendEvent(projectDir, { kind: 'board_edit', id: cn.id, mode: 'add', version: saved.version })
        }
        invalidateStateSnapshot(projectDir)
        const afterNums = headingNumbersOf(b)
        const nodeById = new Map(b.nodes.map((n) => [n.id, n]))
        return {
          ok: true as const,
          mainNode: createdNodes[0],
          createdNodes,
          firstCreatedTask,
          afterNums,
          nodeById,
        }
      } catch (e) {
        rollbackWritten()
        return { ok: false as const, error: '新增节点落盘失败：' + (e instanceof Error ? e.message : String(e)) }
      }
    })
    if (!created.ok) return { ok: false, action, project: projectDir, name: projectName, error: created.error }
    emitImEvent(projectDir, { type: 'thread_updated', boardChanged: true })
    try { deps.cloudDaemon?.notifyLocalProjectWrite(projectDir) } catch { /* ignore */ }

    const mainNum = headingNumOf(created.afterNums, created.mainNode.id)
    const mainLabel = `${mainNum !== '' ? mainNum + ' ' : ''}${title}（${created.mainNode.id}）`
    const donePreview = nodeType === 'module'
      ? `已在${parentMod != null ? `章节「${parentMod.title}」下` : '顶层'}新增${parentId == null ? (isDocFalse ? '前置章' : '一级章') : '子章'}「${mainLabel}」${preparedChildren.length > 0 ? `并同步创建 ${preparedChildren.length} 个初始子节` : ''}`
      : wrapInSiblingModule
        ? `已在章节「${parentMod!.title}」下按「标题与节点分离」规范同步创建子章「${mainLabel}」及同名${singleTaskSpec!.mode === 'fixed' ? '固定模板' : '生成类'}内容节点（${created.firstCreatedTask!.id}）${singleTaskSpec!.mode === 'generated' && singleTaskSpec!.rawContent.trim() !== '' ? '并落盘初始正文（v1，待确认）' : ''}`
        : `已在章节「${parentMod!.title}」下新增${singleTaskSpec!.mode === 'fixed' ? '固定模板' : '生成类'}节点「${mainLabel}」${singleTaskSpec!.mode === 'generated' && singleTaskSpec!.rawContent.trim() !== '' ? '并落盘初始正文（v1，待确认）' : ''}`

    const uiAction: ChatUiAction = created.firstCreatedTask != null
      ? {
        kind: 'open_unit',
        label: `在工作台定位节点「${created.firstCreatedTask.title}」`,
        project: projectDir,
        name: projectName,
        unitId: created.firstCreatedTask.id,
      }
      : {
        kind: 'open_project',
        label: `在工作台查看项目「${projectName}」`,
        project: projectDir,
        name: projectName,
      }

    return {
      ok: true,
      action,
      needsConfirmation: false,
      project: projectDir,
      name: projectName,
      unitId: created.mainNode.id,
      affectedCount: created.createdNodes.length,
      affectedUnits: created.createdNodes.map((n) => toUnitCandidate(n, created.nodeById, created.afterNums)),
      preview: donePreview,
      uiAction,
    }
  }

  // 5) update_unit_deps（防成环更新节前置依赖与/或跨项目只读上游依赖，两阶段确认）
  const resolvedUnit = resolveUnitInBoard(board, args.unit ?? '')
  if (!resolvedUnit.ok) {
    return { ok: false, action, project: projectDir, name: projectName, error: resolvedUnit.error, unitCandidates: resolvedUnit.candidates }
  }
  const target = resolvedUnit.unit
  const hasDeps = Array.isArray(args.deps)
  const hasExtDeps = Array.isArray(args.externalDeps)
  if (!hasDeps && !hasExtDeps) {
    return {
      ok: false,
      action,
      project: projectDir,
      name: projectName,
      unitId: target.id,
      error: 'update_unit_deps 需要提供 deps 或 externalDeps 数组（传空数组 [] 表示清空）',
    }
  }

  let resolvedIds: string[] | undefined
  if (hasDeps) {
    const depRes = resolveUnitDepsList(board, args.deps!, false)
    if (!depRes.ok) {
      return { ok: false, action, project: projectDir, name: projectName, unitId: target.id, error: depRes.error, unitCandidates: depRes.candidates }
    }
    resolvedIds = depRes.ids
  }

  let resolvedExtRefs: ExternalDepRef[] | undefined
  let resolvedExtViews: ResolvedExternalDep[] | undefined
  if (hasExtDeps) {
    const extRes = resolveExternalDepToolInputs(deps, projectDir, args.externalDeps!)
    if (!extRes.ok) {
      return {
        ok: false,
        action,
        project: projectDir,
        name: projectName,
        unitId: target.id,
        error: extRes.error,
        projectCandidates: extRes.projectCandidates,
        unitCandidates: extRes.unitCandidates,
      }
    }
    resolvedExtRefs = extRes.refs
    resolvedExtViews = extRes.resolved
  }

  const patch: UnitPatch = {
    ...(resolvedIds !== undefined ? { deps: resolvedIds } : {}),
    ...(resolvedExtRefs !== undefined ? { externalDeps: resolvedExtRefs } : {}),
  }

  // 确认前在板子副本上运行 applyUnitEdit 做完整防成环与合法性校验
  const clone = structuredClone(board)
  const preEdit = applyUnitEdit(clone, target.id, patch, undefined, { currentProject: projectDir })
  if (preEdit.changed.length === 0) {
    return {
      ok: false,
      action,
      project: projectDir,
      name: projectName,
      unitId: target.id,
      error: preEdit.skipped[0]?.reason ?? '更新前置依赖校验未通过',
    }
  }

  const guard = checkLibraryConfirmGuard(
    exec,
    'project:update_unit_deps',
    {
      projectDir,
      unitId: target.id,
      ...(resolvedIds !== undefined ? { deps: resolvedIds } : {}),
      ...(resolvedExtRefs !== undefined ? { externalDeps: resolvedExtRefs } : {}),
    },
    args.confirmed === true,
    args.confirmToken,
    buildConfirmTargetKey('update_unit_deps', projectDir, target.id),
  )
  if (!guard.ok) {
    const oldDeps = Array.isArray(target.deps) ? target.deps : []
    const oldExt = Array.isArray(target.externalDeps) ? target.externalDeps : []
    const confirmDetails: string[] = [
      `项目：${projectName}`,
      `目标节点：${target.title}（${target.id}）`,
    ]
    const summaryParts: string[] = []
    if (resolvedIds !== undefined) {
      const oldDesc = formatDepsSummary(board, oldDeps)
      const newDesc = formatDepsSummary(board, resolvedIds)
      confirmDetails.push(`原项目内前置依赖：${oldDesc}`)
      confirmDetails.push(`新项目内前置依赖：${newDesc}`)
      summaryParts.push(`项目内依赖 ${oldDeps.length} → ${resolvedIds.length} 项`)
    }
    if (resolvedExtViews !== undefined) {
      confirmDetails.push(...formatExternalDepsDetailLines(resolvedExtViews))
      summaryParts.push(`跨项目只读依赖 ${oldExt.length} → ${resolvedExtViews.length} 项`)
    }
    const previewParts: string[] = []
    if (resolvedIds !== undefined) {
      previewParts.push(`项目内前置依赖：${formatDepsSummary(board, oldDeps)} → ${formatDepsSummary(board, resolvedIds)}`)
    }
    if (resolvedExtViews !== undefined) {
      const warnCount = resolvedExtViews.filter((r) => r.warning !== '').length
      previewParts.push(
        `跨项目只读依赖：${formatExternalDepsSummary(resolvedExtViews)}${warnCount > 0 ? `（含 ${warnCount} 项未就绪/缺失提醒，不阻塞派工）` : ''}`,
      )
    }
    const preview = `将更新项目《${projectName}》节点「${target.title}（${target.id}）」的依赖配置（${previewParts.join('；')}）${confirmBlockSuffix(guard)}`
    return {
      ok: true,
      action,
      needsConfirmation: true,
      confirmToken: guard.confirmToken,
      project: projectDir,
      name: projectName,
      unitId: target.id,
      affectedCount: 1,
      affectedUnits: [toUnitCandidate(target)],
      preview,
      uiAction: {
        kind: 'confirm_action',
        label: '确认更新前置依赖',
        confirmToken: guard.confirmToken,
        confirmSummary: `调整「${target.title}」${summaryParts.join('、')}`.slice(0, 80),
        confirmDetails,
        confirmPreview: preview.slice(0, 160),
        confirmStatus: 'pending',
      },
    }
  }

  const applied = await withLock(projectDir, () => {
    const fresh = load(projectDir)
    if (fresh.errors.length > 0) {
      return { ok: false as const, error: '节点表校验未通过，无法更新前置依赖' }
    }
    const r = applyUnitEdit(fresh.board, target.id, patch, undefined, { currentProject: projectDir })
    if (r.changed.length === 0) {
      return { ok: false as const, error: r.skipped[0]?.reason ?? '更新前置依赖失败' }
    }
    const saved = save(projectDir, fresh.board, { actor: 'chat:tool-update-unit-deps' })
    appendEvent(projectDir, { kind: 'board_edit', id: target.id, mode: 'edit', fields: Object.keys(patch), version: saved.version })
    invalidateStateSnapshot(projectDir)
    const node = fresh.board.nodes.find((n) => n.id === target.id)!
    return { ok: true as const, node }
  })
  if (!applied.ok) return { ok: false, action, project: projectDir, name: projectName, unitId: target.id, error: applied.error }
  emitImEvent(projectDir, { type: 'thread_updated', boardChanged: true })
  try { deps.cloudDaemon?.notifyLocalProjectWrite(projectDir) } catch { /* ignore */ }

  const doneParts: string[] = []
  if (resolvedIds !== undefined) doneParts.push(`项目内前置依赖：${formatDepsSummary(board, resolvedIds)}`)
  if (resolvedExtViews !== undefined) doneParts.push(`跨项目只读依赖：${formatExternalDepsSummary(resolvedExtViews)}`)

  return {
    ok: true,
    action,
    needsConfirmation: false,
    project: projectDir,
    name: projectName,
    unitId: target.id,
    affectedCount: 1,
    affectedUnits: [toUnitCandidate(applied.node)],
    preview: `已更新节点「${target.title}（${target.id}）」的依赖配置（${doneParts.join('；')}）`,
    uiAction: {
      kind: 'open_unit',
      label: `在工作台定位节点「${target.title}」`,
      project: projectDir,
      name: projectName,
      unitId: target.id,
    },
  }
}
