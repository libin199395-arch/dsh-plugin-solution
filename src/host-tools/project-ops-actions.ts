/**
 * 工作台助手 P0 高频核心项目操作模块（adapter 层，从 project-action-tools.ts 独立拆出）：
 *  - 合稿与成品：`assemble_doc`、`list_assembled_files`、`export_deliverable`
 *  - 项目元数据：`update_project_meta`
 *  - 大纲与指令：`rename_unit`、`move_unit`、`set_unit_instruction`
 *  - 审定与质量流：`sign_units`、`reject_units`、`review_unit`
 *  - 跨节批量替换：`batch_replace`
 *
 * 所有业务执行 100% 同源复用 `src/routes/*` 导出的底层服务函数，写操作强制跨轮 confirmToken 审批，严禁任何删除操作。
 */
import { existsSync, readFileSync, statSync } from 'node:fs'
import { resolve as resolvePath } from 'node:path'
import { projectKey, readArtifact, withinDialog } from '../artifact.js'
import { deliverableKindOf, listDeliverables, readDeliverableState } from '../deliverable.js'
import { planDocGen, type DocProfile } from '../docgen.js'
import { emitImEvent } from '../driver.js'
import { getSameTitleMergedLeaf } from '../headingnum.js'
import { INSTRUCTION_MAX_BYTES } from '../instruction.js'
import { filterBoardForAssemble, headingNumbersOf } from '../outline.js'
import { outputAbs } from '../packet.js'
import { scenarioIdOf, type Scenario } from '../scenario.js'
import { isDeliverableNode, parseUnitImageAlign, parseUnitImageRotate, parseUnitImageWidth, type Board, type Unit, type UnitImageAlign, type UnitImageRotate } from '../schema.js'
import type { UnitPatch } from '../edit.js'
import {
  extractReferencedSvgRels,
  replaceSvgTextNodes,
  replaceTextOccurrences,
  SEARCH_MAX_BYTES,
  searchProjectCurrentContent,
} from '../search.js'
import type { ChatUiAction } from '../session-diag.js'
import { listAssembledFiles, loadAssembleContext, resolveAssemblePdfTarget, runAssembleToPdf, runProjectAssemble, type AssembleRunnerDeps } from '../routes/assemble-runner.js'
import { exportDeliverableArtifact, listDeliverableOutputFiles } from '../routes/deliverables-helpers.js'
import { updateProjectMeta } from '../routes/dialogs.js'
import { batchReplaceProjectUnits } from '../routes/search.js'
import { renameOutputFile, type AssembleState } from '../routes/shared.js'
import { invalidateStateSnapshot } from '../routes/state.js'
import { appendEvent } from '../store.js'
import { editProjectUnit, moveProjectUnit, setProjectUnitInstruction } from '../routes/units-config.js'
import { rejectProjectUnits, reviewProjectUnit, signProjectUnits } from '../routes/units-exec.js'
import { buildConfirmTargetKey, checkLibraryConfirmGuard, confirmBlockSuffix } from './confirm-guard.js'
import {
  collectModuleTasks,
  headingNumOf,
  hostAssetRootOf,
  resolveNodeOrModuleInBoard,
  resolveScenarioByQuery,
  resolveUnitInBoard,
  toUnitCandidate,
  type HostToolsDeps,
  type UnitCandidate,
} from './shared.js'

export type ProjectOpsActionName =
  | 'assemble_doc'
  | 'list_assembled_files'
  | 'rename_assembled_file'
  | 'export_deliverable'
  | 'update_project_meta'
  | 'rename_unit'
  | 'set_unit_image_layout'
  | 'move_unit'
  | 'set_unit_instruction'
  | 'sign_units'
  | 'reject_units'
  | 'review_unit'
  | 'batch_replace'

const PROJECT_OPS_ACTIONS = new Set<string>([
  'assemble_doc',
  'list_assembled_files',
  'rename_assembled_file',
  'export_deliverable',
  'update_project_meta',
  'rename_unit',
  'set_unit_image_layout',
  'move_unit',
  'set_unit_instruction',
  'sign_units',
  'reject_units',
  'review_unit',
  'batch_replace',
])

export function isProjectOpsAction(action: string): action is ProjectOpsActionName {
  return PROJECT_OPS_ACTIONS.has(action)
}

export function isProjectOpsReadOnlyAction(args: { action?: string; exportFormat?: string } | null | undefined): boolean {
  const a = String(args?.action ?? '')
  if (a === 'list_assembled_files') return true
  if (a === 'export_deliverable' && args?.exportFormat === 'list') return true
  return false
}

export interface ProjectOpsActionContext {
  deps: HostToolsDeps
  exec: unknown
  projectDir: string
  projectName: string
  board: Board
}

export interface ProjectOpsActionArgs {
  action: ProjectOpsActionName
  unit?: string
  units?: string[]
  scopeUnits?: string[]
  parent?: string | null
  beforeUnit?: string
  afterUnit?: string
  index?: number
  title?: string
  prompt?: string
  reset?: boolean
  note?: string
  reasons?: string[]
  regen?: boolean
  autoRun?: boolean
  file?: string
  newName?: string
  autoSign?: boolean
  trackChanges?: boolean
  baseline?: string
  revisionAuthor?: string
  withPdf?: boolean
  refreshToc?: boolean
  formatId?: string
  includeCover?: boolean
  includeToc?: boolean
  exportFormat?: 'docx' | 'pdf' | 'pptx' | 'list'
  deliverableId?: string
  deliverableTitle?: string
  projectName?: string
  renameDir?: boolean
  category?: string | null
  starred?: boolean
  scenario?: string
  query?: string
  replacement?: string
  caseSensitive?: boolean
  includeSvg?: boolean
  keepConfirmed?: boolean
  imageWidth?: number | null
  imageAlign?: UnitImageAlign | null
  imageRotate?: UnitImageRotate | null
  confirmed?: boolean
  confirmToken?: unknown
}

export interface OutputFileSummaryItem {
  name: string
  rel: string
  ext: string
  bytes: number
  mtime: string
}

export interface BatchReplaceDetailItem {
  id: string
  title: string
  count: number
  n: number
  svgReplacedCount?: number
}

export const outputFileSummarySchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    name: { type: 'string', required: true },
    rel: { type: 'string', required: true },
    ext: { type: 'string', required: true },
    bytes: { type: 'integer', required: true },
    mtime: { type: 'string', required: true },
  },
} as const

export const batchReplaceDetailSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    id: { type: 'string', required: true },
    title: { type: 'string', required: true },
    count: { type: 'integer', required: true },
    n: { type: 'integer', required: true },
    svgReplacedCount: { type: 'integer' },
  },
} as const

export const projectMetaSummarySchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    name: { type: 'string', required: true },
    dir: { type: 'string', required: true },
    oldDir: { type: 'string', required: true },
    renamedDir: { type: 'boolean', required: true },
    category: { type: 'string', required: true },
    starred: { type: 'boolean', required: true },
    scenario: { type: 'string', required: true },
    scenarioId: { type: 'string', required: true },
  },
} as const

const hostAssembleStates = new Map<string, AssembleState>()

function formatBytesHuman(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

function notifyProjectMutated(deps: HostToolsDeps, projectDir: string, extraDir?: string): void {
  invalidateStateSnapshot(projectDir)
  emitImEvent(projectDir, { type: 'thread_updated', boardChanged: true })
  if (extraDir != null && extraDir !== '' && extraDir !== projectDir) {
    invalidateStateSnapshot(extraDir)
    emitImEvent(extraDir, { type: 'thread_updated', boardChanged: true })
  }
  try { deps.cloudDaemon?.notifyLocalProjectWrite(projectDir) } catch { /* ignore */ }
}

function makeAssembleRunnerDeps(deps: HostToolsDeps): AssembleRunnerDeps {
  return {
    stateDir: deps.stateDir,
    dataRoot: deps.dataRoot,
    sharedRoot: deps.sharedRoot,
    scenarioRoots: deps.scenarioRoots,
    spawn: deps.spawn,
    hostConvertPdf: deps.hostConvertPdf,
    platform: deps.platform,
    log: deps.log != null ? (msg: string) => deps.log?.(msg) : undefined,
  }
}

function findMergedParentModInBoard(board: Board, task: Unit): Unit | null {
  if (task.type !== 'task' || task.parent == null || task.parent === '') return null
  const parentMod = board.nodes.find((n) => n.id === task.parent && n.type === 'module')
  if (parentMod == null) return null
  const activeKids = board.nodes.filter((n) => n.parent === parentMod.id && n.status !== 'canceled')
  if (activeKids.length !== 1 || activeKids[0].id !== task.id) return null
  const hit = getSameTitleMergedLeaf({ ...parentMod, nodes: [task], children: [] })
  return hit != null ? parentMod : null
}

function findMergedChildTaskInBoard(board: Board, mod: Unit): Unit | null {
  if (mod.type !== 'module') return null
  const activeKids = board.nodes.filter((n) => n.parent === mod.id && n.status !== 'canceled')
  if (activeKids.length !== 1 || activeKids[0].type !== 'task') return null
  const hit = getSameTitleMergedLeaf({ ...mod, nodes: [activeKids[0]], children: [] })
  return hit != null ? activeKids[0] : null
}

function expandTargetUnits(
  board: Board,
  rawQueries: readonly string[],
  opts?: { onlyDoneWhenModule?: boolean },
): { ok: true; units: Unit[] } | { ok: false; error: string; candidates?: UnitCandidate[] } {
  const nums = headingNumbersOf(board)
  const seen = new Set<string>()
  const out: Unit[] = []
  for (const raw of rawQueries) {
    const q = String(raw ?? '').trim()
    if (q === '') continue
    const res = resolveNodeOrModuleInBoard(board, q, nums)
    if (!res.ok) {
      return { ok: false, error: res.error, candidates: res.candidates }
    }
    if (res.node.type === 'module') {
      const kids = collectModuleTasks(board, res.node.id)
      const picked = opts?.onlyDoneWhenModule === true
        ? kids.filter((k) => k.status === 'done')
        : kids
      for (const k of picked) {
        if (!seen.has(k.id)) {
          seen.add(k.id)
          out.push(k)
        }
      }
    } else if (!seen.has(res.node.id)) {
      seen.add(res.node.id)
      out.push(res.node)
    }
  }
  return { ok: true, units: out }
}

function previewBatchReplaceUnits(
  projectDir: string,
  board: Board,
  unitIds: readonly string[],
  query: string,
  replacement: string,
  caseSensitive: boolean,
  includeSvg: boolean,
): { matchedUnits: Array<{ unit: Unit; count: number; svgCount: number }>; totalMatches: number } {
  const byId = new Map(board.nodes.map((n) => [n.id, n]))
  const matchedUnits: Array<{ unit: Unit; count: number; svgCount: number }> = []
  let totalMatches = 0

  for (const id of unitIds) {
    const node = byId.get(id)
    if (node == null || node.type !== 'task' || node.status === 'canceled' || node.status === 'doing') continue
    const outRel = (node.output ?? '').trim()
    const outAbs = outputAbs(projectDir, outRel)
    if (outRel === '' || outAbs === '' || !existsSync(outAbs)) continue

    if (/\.svg$/i.test(outRel)) {
      if (!includeSvg) continue
      try {
        const st = statSync(outAbs)
        if (!st.isFile() || st.size > SEARCH_MAX_BYTES) continue
        const xml = readFileSync(outAbs, 'utf8')
        const res = replaceSvgTextNodes(xml, query, replacement, caseSensitive)
        if (res.count > 0 && res.next !== xml) {
          matchedUnits.push({ unit: node, count: res.count, svgCount: res.count })
          totalMatches += res.count
        }
      } catch { /* ignore */ }
      continue
    }

    const r = readArtifact(projectDir, outRel, { maxBytes: SEARCH_MAX_BYTES })
    if (!r.ok || r.truncated === true) continue
    const textRes = replaceTextOccurrences(r.text, query, replacement, caseSensitive)
    const textHits = textRes.count > 0 && textRes.next !== r.text ? textRes.count : 0
    let svgHits = 0
    if (includeSvg) {
      for (const svgRel of extractReferencedSvgRels(r.text, projectDir, outAbs)) {
        const svgAbs = resolvePath(projectDir, svgRel)
        if (!withinDialog(projectDir, svgAbs) || !existsSync(svgAbs)) continue
        try {
          const st = statSync(svgAbs)
          if (!st.isFile() || st.size <= 0 || st.size > SEARCH_MAX_BYTES) continue
          const xml = readFileSync(svgAbs, 'utf8')
          const svgRes = replaceSvgTextNodes(xml, query, replacement, caseSensitive)
          if (svgRes.count > 0 && svgRes.next !== xml) svgHits += svgRes.count
        } catch { /* ignore */ }
      }
    }
    const count = textHits + svgHits
    if (count > 0) {
      matchedUnits.push({ unit: node, count, svgCount: svgHits })
      totalMatches += count
    }
  }
  return { matchedUnits, totalMatches }
}

/** 渲染 `project-ops-actions` 特有输出字段（供 `project-action-tools.ts` 的 `render` 复用） */
export function renderProjectOpsExtraLines(value: Record<string, unknown>): string[] {
  const lines: string[] = []
  const outputFile = typeof value.outputFile === 'string' ? value.outputFile : ''
  const outputBytes = typeof value.outputBytes === 'number' ? value.outputBytes : undefined
  if (outputFile !== '') {
    const sizePart = outputBytes != null ? `（${formatBytesHuman(outputBytes)}）` : ''
    lines.push(`- 成品路径：${outputFile}${sizePart}`)
  }
  const revisionOutput = typeof value.revisionOutput === 'string' ? value.revisionOutput : ''
  if (revisionOutput !== '') {
    lines.push(`- 修订留痕版：${revisionOutput}`)
  }
  const pdfOutput = typeof value.pdfOutput === 'string' ? value.pdfOutput : ''
  if (pdfOutput !== '') {
    const st = typeof value.pdfStatus === 'string' ? ` [${value.pdfStatus}]` : ''
    lines.push(`- PDF 成品：${pdfOutput}${st}`)
  }
  const assembledFiles = Array.isArray(value.assembledFiles) ? (value.assembledFiles as OutputFileSummaryItem[]) : []
  if (assembledFiles.length > 0) {
    lines.push(`- 合稿成品清单（共 ${assembledFiles.length} 个）：`)
    for (const f of assembledFiles.slice(0, 20)) {
      lines.push(`  - ${f.rel}（${formatBytesHuman(f.bytes)}，更新于 ${f.mtime}）`)
    }
  }
  const deliverableFiles = Array.isArray(value.deliverableFiles) ? (value.deliverableFiles as OutputFileSummaryItem[]) : []
  if (deliverableFiles.length > 0) {
    lines.push(`- 配套材料成品清单（共 ${deliverableFiles.length} 个）：`)
    for (const f of deliverableFiles.slice(0, 20)) {
      lines.push(`  - ${f.rel}（${formatBytesHuman(f.bytes)}，更新于 ${f.mtime}）`)
    }
  }
  if (value.projectMeta != null && typeof value.projectMeta === 'object') {
    const pm = value.projectMeta as {
      name?: string
      dir?: string
      renamedDir?: boolean
      category?: string
      starred?: boolean
      scenario?: string
    }
    const parts = [
      `名称：${pm.name ?? ''}`,
      `分类：${pm.category ? pm.category : '未分类'}`,
      `星标：${pm.starred === true ? '已星标' : '未星标'}`,
      `场景：${pm.scenario ? pm.scenario : '未绑定'}`,
    ]
    if (pm.renamedDir === true && pm.dir) parts.push(`新目录：${pm.dir}`)
    lines.push(`- 项目元数据：${parts.join(' | ')}`)
  }
  const replacedCount = typeof value.replacedCount === 'number' ? value.replacedCount : undefined
  const formulaFixed = typeof value.formulaFixed === 'number' ? value.formulaFixed : undefined
  if (replacedCount != null) {
    const fPart = formulaFixed != null && formulaFixed > 0 ? `，自动重算表格公式 ${formulaFixed} 处` : ''
    lines.push(`- 批量替换统计：共替换 ${replacedCount} 处${fPart}`)
  }
  const replaceDetails = Array.isArray(value.replaceDetails) ? (value.replaceDetails as BatchReplaceDetailItem[]) : []
  if (replaceDetails.length > 0) {
    for (const d of replaceDetails.slice(0, 12)) {
      const svgPart = d.svgReplacedCount != null && d.svgReplacedCount > 0 ? `（含 SVG ${d.svgReplacedCount} 处）` : ''
      lines.push(`  - [${d.id}] ${d.title}：替换 ${d.count} 处${svgPart} → v${d.n}`)
    }
  }
  const actionName = typeof value.action === 'string' ? value.action : ''
  if (outputFile !== '' && actionName === 'assemble_doc') {
    lines.push('- 成品已落盘，请引导用户点击下方「历史成稿」按钮查看、打开或下载成品；无后续待办时请直接简明回复，切勿重复调用只读列表或附件解析工具核验，严禁在回复正文中拼接本地绝对路径或 file:// 形式的 Markdown 下载链接。')
  } else if (actionName === 'rename_assembled_file' && typeof value.newName === 'string' && value.newName !== '') {
    lines.push('- 请引导用户点击下方「历史成稿」按钮查看、打开或下载改名后的成品，严禁在回复正文中拼接本地绝对路径或 file:// 形式的 Markdown 下载链接。')
  } else if (outputFile !== '' && actionName === 'export_deliverable') {
    lines.push('- 成品已落盘且界面已提供对应跳转按钮；无后续待办时请直接简明回复，切勿重复调用只读列表或附件解析工具核验，也严禁在回复正文中拼接本地绝对路径或 file:// 形式的 Markdown 下载链接。')
  } else if (actionName === 'list_assembled_files' || assembledFiles.length > 0) {
    lines.push('- 请引导用户点击下方「历史成稿」按钮查看、打开或下载成品，严禁在回复正文中拼接本地绝对路径或 file:// 形式的 Markdown 下载链接。')
  } else if (deliverableFiles.length > 0) {
    lines.push('- 请引导用户点击下方「配套材料」按钮查看或打开成品，严禁在回复正文中拼接本地绝对路径或 file:// 形式的 Markdown 下载链接。')
  }
  return lines
}

/** 分派执行 P0 高频核心项目操作 */
export async function handleProjectOpsAction(
  ctx: ProjectOpsActionContext,
  args: ProjectOpsActionArgs,
): Promise<Record<string, unknown>> {
  const { deps, exec, projectDir, projectName, board } = ctx
  const action = args.action
  const nums = headingNumbersOf(board)
  const nodeById = new Map(board.nodes.map((n) => [n.id, n]))
  const mkCand = (u: Unit): UnitCandidate => toUnitCandidate(u, nodeById, nums)

  // 1) list_assembled_files（只读免确认）
  if (action === 'list_assembled_files') {
    const r = listAssembledFiles(projectDir)
    if (!r.ok) return { ok: false, action, error: r.error }
    const assembledFiles: OutputFileSummaryItem[] = r.files.map((f) => ({
      name: f.name,
      rel: f.rel,
      ext: f.ext,
      bytes: f.bytes,
      mtime: f.mtime,
    }))
    const uiAction: ChatUiAction = {
      kind: 'open_view',
      label: `打开「${projectName}」历史成稿`,
      project: projectDir,
      name: projectName,
      view: 'assemble_history',
    }
    return {
      ok: true,
      action,
      needsConfirmation: false,
      project: projectDir,
      name: projectName,
      assembledFiles,
      preview: assembledFiles.length > 0
        ? `当前项目共有 ${assembledFiles.length} 个合稿成品文件（最新：${assembledFiles[0].name}）`
        : '当前项目「成果/」目录下尚无已生成的合稿成品文件',
      uiAction,
    }
  }

  // 1.5) rename_assembled_file（受控重命名 成果/ 下的 .docx / .pdf / .xlsx 成稿，锁死扩展名与零覆盖）
  if (action === 'rename_assembled_file') {
    const pk = projectKey(projectDir)
    if (hostAssembleStates.has(pk) && hostAssembleStates.get(pk)?.finishedAt === undefined) {
      return { ok: false, action, error: '当前项目合稿正在进行中，请稍候完成后再重命名成稿' }
    }
    const rawFile = typeof args.file === 'string' ? args.file.trim() : ''
    const rawNewName = typeof args.newName === 'string' ? args.newName : ''
    const outDir = resolvePath(projectDir, '成果')
    const pre = renameOutputFile({
      project: projectDir,
      outDir,
      relPrefix: '成果',
      rawFile,
      newName: rawNewName,
      allowedExts: ['.docx', '.pdf', '.xlsx'],
      dryRun: true,
    })
    if (!pre.ok) {
      let errMsg = pre.error ?? '重命名校验失败'
      if (pre.status === 404) {
        const listed = listAssembledFiles(projectDir)
        if (listed.ok && listed.files.length > 0) {
          errMsg += `；当前「成果/」下可用成品：${listed.files.slice(0, 6).map((f) => f.name).join('、')}`
        }
      }
      return { ok: false, action, error: errMsg }
    }
    if (pre.unchanged === true) {
      return {
        ok: true,
        action,
        needsConfirmation: false,
        unchanged: true,
        project: projectDir,
        name: projectName,
        oldName: pre.oldName,
        newName: pre.newName,
        oldRel: pre.oldRel,
        newRel: pre.newRel,
        outputFile: pre.newRel,
        preview: `目标文件名与原文件名一致（${pre.newName}），无需修改`,
        uiAction: {
          kind: 'open_view',
          label: `打开「${projectName}」历史成稿`,
          project: projectDir,
          name: projectName,
          view: 'assemble_history',
        },
      }
    }

    const guard = checkLibraryConfirmGuard(
      exec,
      'project:rename_assembled_file',
      { projectDir, oldRel: pre.oldRel, newName: pre.newName },
      args.confirmed === true,
      args.confirmToken,
      buildConfirmTargetKey('rename_assembled_file', projectDir, pre.oldRel),
    )
    if (!guard.ok) {
      const preview = `将把项目《${projectName}》的历史成稿「${pre.oldName}」重命名为「${pre.newName}」（自动保留原扩展名，不覆盖已有文件）${confirmBlockSuffix(guard)}`
      return {
        ok: true,
        action,
        needsConfirmation: true,
        confirmToken: guard.confirmToken,
        project: projectDir,
        name: projectName,
        oldName: pre.oldName,
        newName: pre.newName,
        oldRel: pre.oldRel,
        newRel: pre.newRel,
        preview,
        uiAction: {
          kind: 'confirm_action',
          label: '确认重命名',
          confirmToken: guard.confirmToken,
          confirmSummary: `重命名历史成稿为「${pre.newName}」`.slice(0, 80),
          confirmDetails: [
            `项目：${projectName}`,
            `原文件：${pre.oldRel}`,
            `新文件：${pre.newRel}`,
          ],
          confirmPreview: preview.slice(0, 160),
          confirmStatus: 'pending',
        },
      }
    }

    const r = renameOutputFile({
      project: projectDir,
      outDir,
      relPrefix: '成果',
      rawFile,
      newName: rawNewName,
      allowedExts: ['.docx', '.pdf', '.xlsx'],
    })
    if (!r.ok) {
      return { ok: false, action, error: r.error ?? '重命名成稿失败' }
    }
    if (r.unchanged !== true) {
      appendEvent(projectDir, { kind: 'assemble_file_rename', from: r.oldName, to: r.newName })
      notifyProjectMutated(deps, projectDir)
    }
    return {
      ok: true,
      action,
      needsConfirmation: false,
      unchanged: r.unchanged === true,
      project: projectDir,
      name: projectName,
      oldName: r.oldName,
      newName: r.newName,
      oldRel: r.oldRel,
      newRel: r.newRel,
      outputFile: r.newRel,
      preview: r.unchanged === true
        ? `目标文件名与原文件名一致（${r.newName}），无需修改`
        : `已将历史成稿「${r.oldName}」重命名为「${r.newName}」（${r.newRel}），可直接点击「历史成稿」查看或打开`,
      uiAction: {
        kind: 'open_view',
        label: `打开「${projectName}」历史成稿`,
        project: projectDir,
        name: projectName,
        view: 'assemble_history',
      },
    }
  }

  // 2) assemble_doc（支持整册/局部合稿、一键确认并合稿、修订留痕版、同步转 PDF，或将已有合稿 Word 转为 PDF）
  if (action === 'assemble_doc') {
    const runnerDeps = makeAssembleRunnerDeps(deps)
    const rawFile = typeof args.file === 'string' ? args.file.trim() : ''
    if (rawFile !== '') {
      const isBareFileName = !rawFile.includes('/') && !rawFile.includes('\\') && !/^[A-Za-z]:/.test(rawFile)
      const normalizedFile = isBareFileName ? `成果/${rawFile}` : rawFile
      const target = resolveAssemblePdfTarget(projectDir, normalizedFile)
      if (!target.ok) {
        let errMsg = target.error
        if (target.code === 404) {
          const listed = listAssembledFiles(projectDir)
          if (listed.ok) {
            const docxList = listed.files.filter((f) => f.ext === '.docx').slice(0, 5)
            if (docxList.length > 0) {
              errMsg += `；当前「成果/」下可用 Word 成品：${docxList.map((f) => f.name).join('、')}`
            } else {
              errMsg += '（当前「成果/」目录下尚无 .docx 合稿成品，请先执行合稿）'
            }
          }
        }
        return { ok: false, action, error: errMsg }
      }
      const guard = checkLibraryConfirmGuard(
        exec,
        'project:assemble_to_pdf',
        { projectDir, file: target.fileRel },
        args.confirmed === true,
        args.confirmToken,
        buildConfirmTargetKey('assemble_to_pdf', projectDir, target.fileRel),
      )
      if (!guard.ok) {
        const preview = `将把项目《${projectName}》的合稿 Word 成品「${target.fileRel}」转换为同目录 PDF（${target.pdfRel}）${confirmBlockSuffix(guard)}`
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
            label: '确认转为 PDF',
            confirmToken: guard.confirmToken,
            confirmSummary: `将合稿 Word「${target.fileName}」转为 PDF`.slice(0, 80),
            confirmDetails: [
              `项目：${projectName}`,
              `源文件：${target.fileRel}`,
              `目标 PDF：${target.pdfRel}`,
            ],
            confirmPreview: preview.slice(0, 160),
            confirmStatus: 'pending',
          },
        }
      }
      const pdfRun = await runAssembleToPdf(runnerDeps, projectDir, target.fileRel)
      if (!pdfRun.ok) return { ok: false, action, error: pdfRun.error }
      if (!pdfRun.pdfRes.ok) {
        return { ok: false, action, error: pdfRun.pdfRes.error ?? 'Word 转 PDF 失败' }
      }
      let pdfBytes: number | undefined
      if (existsSync(pdfRun.pdfAbs)) {
        try { pdfBytes = statSync(pdfRun.pdfAbs).size } catch { pdfBytes = undefined }
      }
      notifyProjectMutated(deps, projectDir)
      return {
        ok: true,
        action,
        needsConfirmation: false,
        project: projectDir,
        name: projectName,
        outputFile: pdfRun.pdfRel,
        ...(pdfBytes !== undefined ? { outputBytes: pdfBytes } : {}),
        pdfOutput: pdfRun.pdfRel,
        pdfStatus: 'ok',
        warnings: pdfRun.pdfRes.docxSaveWarning ? [pdfRun.pdfRes.docxSaveWarning] : [],
        preview: `已将「${pdfRun.fileName}」转换为 PDF：${pdfRun.pdfRel}，可直接点击「历史成稿」查看或打开`,
        uiAction: {
          kind: 'open_view',
          label: `打开「${projectName}」历史成稿`,
          project: projectDir,
          name: projectName,
          view: 'assemble_history',
        },
      }
    }

    const pk = projectKey(projectDir)
    if (hostAssembleStates.has(pk) && hostAssembleStates.get(pk)?.finishedAt === undefined) {
      return { ok: false, action, error: '当前项目合稿正在进行中，请稍候完成后再试' }
    }

    const ctxRes = loadAssembleContext(runnerDeps, projectDir)
    if (!ctxRes.ok) {
      return { ok: false, action, error: ctxRes.error }
    }
    const liveBoard = ctxRes.board
    const liveNums = headingNumbersOf(liveBoard)
    const liveNodeById = new Map(liveBoard.nodes.map((n) => [n.id, n]))
    const mkLiveCand = (u: Unit): UnitCandidate => toUnitCandidate(u, liveNodeById, liveNums)

    let includeIds: string[] | undefined
    let scopeCandidates: UnitCandidate[] = []
    if (Array.isArray(args.scopeUnits) && args.scopeUnits.length > 0) {
      const expanded = expandTargetUnits(liveBoard, args.scopeUnits)
      if (!expanded.ok) {
        return { ok: false, action, error: expanded.error, ...(expanded.candidates ? { unitCandidates: expanded.candidates } : {}) }
      }
      if (expanded.units.length === 0) {
        return { ok: false, action, error: 'scopeUnits 未匹配到任何可合稿的任务节点' }
      }
      includeIds = expanded.units.map((u) => u.id)
      scopeCandidates = expanded.units.map(mkLiveCand)
    }

    const filterRes = includeIds != null && includeIds.length > 0
      ? filterBoardForAssemble(liveBoard, includeIds)
      : null
    if (filterRes != null && filterRes.selectedTaskCount === 0) {
      return { ok: false, action, error: '请至少选择一个可合稿的章节或节点' }
    }
    const isPartial = filterRes?.isPartial === true
    const targetBoard = filterRes != null ? filterRes.board : liveBoard

    if (ctxRes.effectiveScenario == null || ctxRes.effectiveScenario.doc == null) {
      const msg = ctxRes.scenario == null
        ? '该项目未绑定场景，无法合稿'
        : '这个场景没有声明 doc 排版块（无法合稿）：' + ctxRes.scenario.name
      return { ok: false, action, error: msg }
    }

    const autoSign = args.autoSign !== false
    const liveTasks = targetBoard.nodes.filter(
      (n) => n.type === 'task' && !isDeliverableNode(targetBoard.nodes, n) && n.status !== 'canceled',
    )
    const doingUnits = liveTasks.filter((n) => n.status === 'doing')
    if (doingUnits.length > 0) {
      const labels = doingUnits.slice(0, 6).map((u) => {
        const hNum = headingNumOf(liveNums, u.id)
        return `${hNum !== '' ? hNum + ' ' : ''}${u.title}（${u.id}）`
      }).join('、')
      return {
        ok: false,
        action,
        error: `还有 ${doingUnits.length} 个节点正在生成中，请等跑完后再合稿：${labels}${doingUnits.length > 6 ? ' 等' : ''}`,
        affectedCount: doingUnits.length,
        affectedUnits: doingUnits.map(mkLiveCand),
      }
    }

    const pendingSignUnits = liveTasks.filter(
      (n) => n.confirmed !== true || (n.reconfirm ?? 'none') !== 'none',
    )
    if (!autoSign && pendingSignUnits.length > 0) {
      const labels = pendingSignUnits.slice(0, 8).map((u) => {
        const hNum = headingNumOf(liveNums, u.id)
        const stTag = u.confirmed === true ? '待重确认' : '未确认'
        return `${hNum !== '' ? hNum + ' ' : ''}${u.title}（${stTag}）`
      }).join('、')
      return {
        ok: false,
        action,
        error: `还有 ${pendingSignUnits.length} 个节点未确认或待重确认，合稿前需先确认定稿（可先调用 sign_units，或省略 autoSign / 传 autoSign=true 一并确认并合稿）：${labels}${pendingSignUnits.length > 8 ? ' 等' : ''}`,
        affectedCount: pendingSignUnits.length,
        affectedUnits: pendingSignUnits.map(mkLiveCand),
      }
    }

    const opts = {
      includeIds,
      includeCover: args.includeCover !== false,
      includeToc: args.includeToc !== false,
      formatId: typeof args.formatId === 'string' && args.formatId.trim() !== '' ? args.formatId.trim() : undefined,
      withPdf: args.withPdf === true,
      refreshToc: args.refreshToc === true,
      trackChanges: args.trackChanges === true,
      baseline: typeof args.baseline === 'string' && args.baseline.trim() !== '' ? args.baseline.trim() : undefined,
      revisionAuthor: typeof args.revisionAuthor === 'string' && args.revisionAuthor.trim() !== '' ? args.revisionAuthor.trim() : undefined,
      autoSign,
    }

    const pendingSignIdSet = new Set(pendingSignUnits.map((u) => u.id))
    const simBoard: Board = pendingSignIdSet.size > 0
      ? {
        ...targetBoard,
        nodes: targetBoard.nodes.map((n) => (
          pendingSignIdSet.has(n.id)
            ? { ...n, confirmed: true, reconfirm: 'none' }
            : n
        )),
      }
      : targetBoard
    const runDoc: DocProfile = isPartial && (!opts.includeCover || !opts.includeToc)
      ? {
        ...ctxRes.effectiveScenario.doc,
        ...(opts.includeCover ? {} : { cover: { ...(ctxRes.effectiveScenario.doc.cover ?? {}), enabled: false } }),
        ...(opts.includeToc ? {} : { toc: { ...(ctxRes.effectiveScenario.doc.toc ?? {}), enabled: false } }),
      }
      : ctxRes.effectiveScenario.doc
    const runScenario: Scenario = runDoc === ctxRes.effectiveScenario.doc
      ? ctxRes.effectiveScenario
      : { ...ctxRes.effectiveScenario, doc: runDoc }
    const docPlan = planDocGen(simBoard, runScenario, projectDir)
    if (!docPlan.ok) {
      return { ok: false, action, error: docPlan.reason ?? '当前条件不满足合稿要求' }
    }

    const guard = checkLibraryConfirmGuard(
      exec,
      'project:assemble_doc',
      {
        projectDir,
        includeIds: includeIds ?? [],
        includeCover: opts.includeCover,
        includeToc: opts.includeToc,
        formatId: opts.formatId ?? '',
        withPdf: opts.withPdf,
        refreshToc: opts.refreshToc,
        trackChanges: opts.trackChanges,
        baseline: opts.baseline ?? '',
        autoSign: opts.autoSign,
      },
      args.confirmed === true,
      args.confirmToken,
      buildConfirmTargetKey('assemble_doc', projectDir),
    )
    if (!guard.ok) {
      const flags: string[] = [includeIds != null ? `局部选章合稿（${includeIds.length} 节）` : '整册全量合稿']
      if (pendingSignUnits.length > 0) flags.push(`先一并确认定稿 ${pendingSignUnits.length} 个章节`)
      if (opts.trackChanges) flags.push('附带修订留痕版')
      if (opts.withPdf) flags.push('同步导出 PDF')
      if (opts.refreshToc) flags.push('校准目录页码')
      if (opts.formatId) flags.push(`指定格式=${opts.formatId}`)
      if (!opts.includeCover) flags.push('不含封面')
      if (!opts.includeToc) flags.push('不含目录')

      const details: string[] = [
        `项目：${projectName}`,
        `合稿范围：${includeIds != null ? `局部选章（${includeIds.length} 节）` : '整册全量'}`,
        `封面与目录：${opts.includeCover ? '包含封面' : '不含封面'} / ${opts.includeToc ? '包含目录' : '不含目录'}`,
      ]
      if (opts.refreshToc) details.push('目录页码：调用排版引擎校准精确页码')
      if (opts.withPdf) details.push('同步导出 PDF：是')
      if (opts.trackChanges) details.push('修订留痕版：是')
      if (opts.formatId) details.push(`合稿格式：${opts.formatId}`)
      if (pendingSignUnits.length > 0) {
        details.push(`将一并确认定稿（${pendingSignUnits.length} 个章节）：`)
        for (const u of pendingSignUnits.slice(0, 10)) {
          const hNum = headingNumOf(liveNums, u.id)
          const stTag = u.confirmed === true ? '待重确认' : '未确认'
          details.push(`  - ${hNum !== '' ? hNum + ' ' : ''}${u.title}（${stTag}）`)
        }
        if (pendingSignUnits.length > 10) {
          details.push(`  …等共 ${pendingSignUnits.length} 个章节`)
        }
      }
      const preview = pendingSignUnits.length > 0
        ? `将为项目《${projectName}》先确认定稿 ${pendingSignUnits.length} 个待定稿章节并执行 Word 合稿（${flags.join('，')}）${confirmBlockSuffix(guard)}`
        : `将为项目《${projectName}》执行 Word 合稿（${flags.join('，')}）${confirmBlockSuffix(guard)}`
      const confirmSummary = pendingSignUnits.length > 0
        ? `确认定稿 ${pendingSignUnits.length} 节并合稿《${projectName}》`.slice(0, 80)
        : `为《${projectName}》执行${includeIds != null ? '局部' : '整册'} Word 合稿`.slice(0, 80)
      return {
        ok: true,
        action,
        needsConfirmation: true,
        confirmToken: guard.confirmToken,
        project: projectDir,
        name: projectName,
        ...(scopeCandidates.length > 0 ? { affectedCount: scopeCandidates.length, affectedUnits: scopeCandidates } : {}),
        preview,
        uiAction: {
          kind: 'confirm_action',
          label: pendingSignUnits.length > 0 ? '确认定稿并合稿' : '确认执行合稿',
          confirmToken: guard.confirmToken,
          confirmSummary,
          confirmDetails: details,
          confirmPreview: preview.slice(0, 160),
          confirmStatus: 'pending',
        },
      }
    }

    let signedCount = 0
    if (opts.autoSign !== false) {
      const freshCtx = loadAssembleContext(runnerDeps, projectDir)
      if (!freshCtx.ok) return { ok: false, action, error: freshCtx.error }
      const freshFilter = includeIds != null && includeIds.length > 0
        ? filterBoardForAssemble(freshCtx.board, includeIds)
        : null
      if (freshFilter != null && freshFilter.selectedTaskCount === 0) {
        return { ok: false, action, error: '请至少选择一个可合稿的章节或节点' }
      }
      const freshTarget = freshFilter != null ? freshFilter.board : freshCtx.board
      const freshLiveTasks = freshTarget.nodes.filter(
        (n) => n.type === 'task' && !isDeliverableNode(freshTarget.nodes, n) && n.status !== 'canceled',
      )
      const freshDoing = freshLiveTasks.filter((n) => n.status === 'doing')
      if (freshDoing.length > 0) {
        return {
          ok: false,
          action,
          error: `还有 ${freshDoing.length} 个节点正在生成中，请等跑完后再合稿：${freshDoing.slice(0, 6).map((u) => `${u.title}（${u.id}）`).join('、')}`,
        }
      }
      const freshPendingIds = freshLiveTasks
        .filter((n) => n.confirmed !== true || (n.reconfirm ?? 'none') !== 'none')
        .map((n) => n.id)
      if (freshPendingIds.length > 0) {
        const signRes = await signProjectUnits(projectDir, freshPendingIds, {
          note: '合稿前一键确认定稿',
          by: 'human',
          actor: 'chat:tool-assemble-sign',
        })
        if (!signRes.ok) return { ok: false, action, error: signRes.error }
        signedCount = signRes.signed.length
      }
    }

    const runRes = runProjectAssemble(runnerDeps, hostAssembleStates, projectDir, opts)
    if (!runRes.ok) return { ok: false, action, error: runRes.error }
    const done = await runRes.done
    if (!done.ok) {
      return {
        ok: false,
        action,
        error: done.error ?? '合稿生成失败',
        warnings: done.warnings,
      }
    }
    notifyProjectMutated(deps, projectDir)
    const extraParts: string[] = []
    if (done.revisionOutput) extraParts.push(`修订留痕版：${done.revisionOutput}`)
    if (done.pdfOutput) extraParts.push(`PDF：${done.pdfOutput}（${done.pdfStatus ?? 'unknown'}）`)
    const signedPrefix = signedCount > 0 ? `已先确认定稿 ${signedCount} 个章节；` : ''
    return {
      ok: true,
      action,
      needsConfirmation: false,
      project: projectDir,
      name: projectName,
      outputFile: done.output,
      ...(done.bytes !== undefined ? { outputBytes: done.bytes } : {}),
      ...(done.revisionOutput ? { revisionOutput: done.revisionOutput } : {}),
      ...(done.pdfOutput ? { pdfOutput: done.pdfOutput } : {}),
      ...(done.pdfStatus ? { pdfStatus: done.pdfStatus } : {}),
      warnings: done.warnings,
      ...(scopeCandidates.length > 0 ? { affectedCount: scopeCandidates.length, affectedUnits: scopeCandidates } : {}),
      preview: `${signedPrefix}合稿 Word 已生成：${done.output}${done.bytes != null ? `（${formatBytesHuman(done.bytes)}）` : ''}${extraParts.length > 0 ? '；' + extraParts.join('；') : ''}，可直接点击「历史成稿」查看或打开`,
      uiAction: {
        kind: 'open_view',
        label: `打开「${projectName}」历史成稿`,
        project: projectDir,
        name: projectName,
        view: 'assemble_history',
      },
    }
  }

  // 3) export_deliverable（list 只读免确认；docx/pdf/pptx 受控确认导出）
  if (action === 'export_deliverable') {
    const fmt = args.exportFormat ?? 'list'
    if (fmt === 'list') {
      const r = listDeliverableOutputFiles(projectDir)
      if (!r.ok) return { ok: false, action, error: r.error }
      const deliverableFiles: OutputFileSummaryItem[] = r.files.map((f) => ({
        name: f.name,
        rel: f.rel,
        ext: f.ext,
        bytes: f.bytes,
        mtime: f.mtime,
      }))
      return {
        ok: true,
        action,
        needsConfirmation: false,
        project: projectDir,
        name: projectName,
        deliverableFiles,
        preview: deliverableFiles.length > 0
          ? `当前项目共有 ${deliverableFiles.length} 个已导出的配套材料成品（最新：${deliverableFiles[0].name}）`
          : '当前项目「成果/配套材料/」目录下尚无已导出的成品文件',
        uiAction: {
          kind: 'open_view',
          label: `打开「${projectName}」配套材料`,
          project: projectDir,
          name: projectName,
          view: 'deliverables',
        },
      }
    }

    const assetRoot = hostAssetRootOf(deps)
    const allDelivs = listDeliverables(board, projectDir, assetRoot)
    const wantKind = fmt === 'pptx' ? 'ppt' : 'doc'
    const typedPool = allDelivs.filter((d) => {
      const u = nodeById.get(d.id)
      if (u == null) return false
      const st = readDeliverableState(projectDir, d.id)
      return deliverableKindOf(projectDir, u, st) === wantKind
    })
    const rawId = String(args.deliverableId ?? '').trim()
    const rawTitle = String(args.deliverableTitle ?? '').trim()
    let target = rawId !== '' ? allDelivs.find((d) => d.id.toLowerCase() === rawId.toLowerCase()) : undefined
    if (target == null && rawTitle !== '') {
      const lower = rawTitle.toLowerCase()
      const exact = typedPool.filter((d) => d.title.trim().toLowerCase() === lower)
      if (exact.length === 1) target = exact[0]
      else {
        const fuzzy = typedPool.filter((d) => d.title.toLowerCase().includes(lower))
        if (fuzzy.length === 1) target = fuzzy[0]
        else if (fuzzy.length > 1) {
          return { ok: false, action, error: `匹配到多份配套材料：${fuzzy.map((x) => `${x.id}(${x.title})`).join('、')}，请指定 deliverableId` }
        }
      }
    }
    if (target == null && rawId === '' && rawTitle === '') {
      if (typedPool.length === 1) target = typedPool[0]
      else if (typedPool.length === 0) {
        return { ok: false, action, error: `该项目尚无 ${wantKind === 'ppt' ? 'PPT 汇报' : 'Word 文档'} 类型的配套材料` }
      } else {
        return {
          ok: false,
          action,
          error: `该项目有多份同类配套材料，请明确传入 deliverableId 或 deliverableTitle：${typedPool.map((x) => `${x.id}(${x.title})`).join('、')}`,
        }
      }
    }
    if (target == null) {
      return { ok: false, action, error: `未找到指定的配套材料：${rawId || rawTitle}` }
    }

    const guard = checkLibraryConfirmGuard(
      exec,
      'project:export_deliverable',
      { projectDir, deliverableId: target.id, exportFormat: fmt },
      args.confirmed === true,
      args.confirmToken,
      buildConfirmTargetKey('export_deliverable', projectDir, target.id, fmt),
    )
    if (!guard.ok) {
      return {
        ok: true,
        action,
        needsConfirmation: true,
        confirmToken: guard.confirmToken,
        project: projectDir,
        name: projectName,
        deliverableId: target.id,
        preview: `将导出项目《${projectName}》配套材料「${target.title}（${target.id}）」为 ${fmt.toUpperCase()} 成品${confirmBlockSuffix(guard)}`,
      }
    }

    const r = await exportDeliverableArtifact(
      {
        assetRoot,
        scenarioRoots: deps.scenarioRoots,
        spawn: deps.spawn,
        hostConvertPdf: deps.hostConvertPdf,
        log: deps.log != null ? (msg: string) => deps.log?.(msg) : undefined,
      },
      projectDir,
      target.id,
      fmt,
      { actor: 'chat:tool-export-deliverable' },
    )
    if (!r.ok) return { ok: false, action, error: r.error }
    if (r.format === 'pdf' && !r.pdfOk) {
      return { ok: false, action, error: r.error ?? '配套材料导出 PDF 失败', warnings: r.warnings }
    }
    notifyProjectMutated(deps, projectDir)
    const outRel = r.format === 'pdf' ? (r.relPdf ?? '') : r.relPath
    const outBytes = r.size
    return {
      ok: true,
      action,
      needsConfirmation: false,
      project: projectDir,
      name: projectName,
      deliverableId: target.id,
      outputFile: outRel,
      ...(outBytes !== undefined ? { outputBytes: outBytes } : {}),
      ...(r.format === 'pdf' ? { pdfOutput: outRel, pdfStatus: 'ok' } : {}),
      ...(r.format !== 'pptx' && r.warnings.length > 0 ? { warnings: r.warnings } : {}),
      preview: `已导出配套材料「${target.title}」为 ${fmt.toUpperCase()}：${outRel}${outBytes != null ? `（${formatBytesHuman(outBytes)}）` : ''}，可直接点击「配套材料」查看或打开`,
      uiAction: {
        kind: 'open_view',
        label: `打开「${projectName}」配套材料`,
        project: projectDir,
        name: projectName,
        view: 'deliverables',
      },
    }
  }

  // 4) update_project_meta（改名、分类、星标、切换/解绑场景）
  if (action === 'update_project_meta') {
    const nextName = typeof args.projectName === 'string' ? args.projectName.trim() : undefined
    const hasName = nextName !== undefined && nextName !== ''
    const hasCategory = args.category !== undefined
    const hasStarred = args.starred !== undefined
    const hasScenario = args.scenario !== undefined
    if (!hasName && !hasCategory && !hasStarred && !hasScenario) {
      return { ok: false, action, error: '至少需要提供 projectName、category、starred 或 scenario 中的一项' }
    }
    let resolvedScenarioId: string | undefined
    let resolvedScenarioName = ''
    if (hasScenario) {
      const rawScn = String(args.scenario ?? '').trim()
      if (rawScn === '') {
        resolvedScenarioId = ''
      } else {
        const hit = resolveScenarioByQuery(deps, rawScn)
        if (!hit.ok) {
          return { ok: false, action, error: hit.error }
        }
        resolvedScenarioId = scenarioIdOf(hit.scenario.dir)
        resolvedScenarioName = hit.scenario.name
      }
    }

    const renameDir = args.renameDir !== false
    const guard = checkLibraryConfirmGuard(
      exec,
      'project:update_project_meta',
      {
        projectDir,
        projectName: nextName ?? null,
        renameDir,
        category: hasCategory ? (args.category ?? '') : undefined,
        starred: hasStarred ? args.starred : undefined,
        scenarioId: hasScenario ? resolvedScenarioId : undefined,
      },
      args.confirmed === true,
      args.confirmToken,
      buildConfirmTargetKey('update_project_meta', projectDir),
    )
    if (!guard.ok) {
      const changes: string[] = []
      if (hasName) changes.push(`重命名为「${nextName}」${renameDir ? '（同步改目录名）' : '（保留原目录名）'}`)
      if (hasCategory) changes.push(args.category ? `分类设为「${args.category}」` : '清空分类标签')
      if (hasStarred) changes.push(args.starred === true ? '设为星标置顶' : '取消星标')
      if (hasScenario) changes.push(resolvedScenarioId === '' ? '解绑场景' : `切换场景为「${resolvedScenarioName}」`)
      return {
        ok: true,
        action,
        needsConfirmation: true,
        confirmToken: guard.confirmToken,
        project: projectDir,
        name: projectName,
        preview: `将更新项目《${projectName}》元数据：${changes.join('，')}${confirmBlockSuffix(guard)}`,
      }
    }

    const r = await updateProjectMeta(
      {
        stateDir: deps.stateDir,
        projectRoot: deps.projectRoot,
        dialogsRoot: deps.dialogsRoot,
        scenarioRoots: deps.scenarioRoots,
        workspaces: deps.workspaces,
        cloudDaemon: deps.cloudDaemon,
        log: deps.log != null ? (msg: string) => deps.log?.(msg) : undefined,
      },
      projectDir,
      {
        ...(hasName ? { name: nextName, renameDir } : {}),
        ...(hasCategory ? { category: args.category } : {}),
        ...(hasStarred ? { starred: args.starred } : {}),
        ...(hasScenario ? { scenarioId: resolvedScenarioId } : {}),
        actor: 'chat:tool-update-project-meta',
      },
    )
    if (!r.ok) return { ok: false, action, error: r.error }
    notifyProjectMutated(deps, r.dir, r.oldDir)
    const warnings: string[] = []
    if (r.cloudRenameWarning) warnings.push(r.cloudRenameWarning)
    if (r.dirRenameSkippedReason === 'external_dir') warnings.push('外部目录未同步改名，仅更新了项目显示名称')
    return {
      ok: true,
      action,
      needsConfirmation: false,
      project: r.dir,
      name: r.name,
      projectMeta: {
        name: r.name,
        dir: r.dir,
        oldDir: r.oldDir,
        renamedDir: r.renamedDir,
        category: r.category,
        starred: r.starred,
        scenario: r.scenario,
        scenarioId: r.scenarioId,
      },
      ...(warnings.length > 0 ? { warnings } : {}),
      preview: `已更新项目《${r.name}》元数据${r.renamedDir ? '（项目目录已同步重命名）' : ''}`,
      uiAction: {
        kind: 'open_project',
        label: `查看项目「${r.name}」`,
        project: r.dir,
        name: r.name,
      },
    }
  }

  // 5) rename_unit（修改章/节标题并双向同步同名独子与安全跟随重命名产物）
  if (action === 'rename_unit') {
    const unitQuery = String(args.unit ?? '').trim()
    const nextTitle = String(args.title ?? '').trim()
    if (unitQuery === '') return { ok: false, action, error: 'rename_unit 必须提供 unit 参数（章/节 ID、编号或标题）' }
    if (nextTitle === '') return { ok: false, action, error: 'rename_unit 必须提供非空的 title 参数（新标题）' }
    const resolved = resolveNodeOrModuleInBoard(board, unitQuery, nums)
    if (!resolved.ok) return { ok: false, action, error: resolved.error, unitCandidates: resolved.candidates }
    const target = resolved.node
    if (target.title.trim() === nextTitle) {
      return { ok: false, action, error: `节点「${target.title}（${target.id}）」的标题已经是「${nextTitle}」，无需修改` }
    }
    const pairedParentMod = target.type === 'task' ? findMergedParentModInBoard(board, target) : null
    const pairedChildTask = target.type === 'module' ? findMergedChildTaskInBoard(board, target) : null

    const guard = checkLibraryConfirmGuard(
      exec,
      'project:rename_unit',
      { projectDir, unitId: target.id, title: nextTitle },
      args.confirmed === true,
      args.confirmToken,
      buildConfirmTargetKey('rename_unit', projectDir, target.id),
    )
    if (!guard.ok) {
      const pairHint = pairedParentMod != null
        ? `，并同步更新同名父章「${pairedParentMod.title}（${pairedParentMod.id}）」标题`
        : (pairedChildTask != null ? `，并同步更新同名正文节「${pairedChildTask.title}（${pairedChildTask.id}）」标题` : '')
      return {
        ok: true,
        action,
        needsConfirmation: true,
        confirmToken: guard.confirmToken,
        project: projectDir,
        name: projectName,
        unitId: target.id,
        affectedCount: 1,
        affectedUnits: [mkCand(target)],
        preview: `将${target.type === 'module' ? '章' : '节'}「${target.title}（${target.id}）」重命名为「${nextTitle}」${pairHint}（若任务节产物名由旧标题派生将同步安全重命名）${confirmBlockSuffix(guard)}`,
      }
    }

    const r = await editProjectUnit(
      projectDir,
      target.id,
      { title: nextTitle },
      { syncMergedParent: true, actor: 'chat:tool-rename-unit' },
    )
    if (!r.ok) return { ok: false, action, error: r.error }
    notifyProjectMutated(deps, projectDir)
    const updatedNode = r.node ?? { ...target, title: nextTitle }
    const syncHint = r.syncedParentId != null
      ? `，已同步更新同名父章（${r.syncedParentId}）标题`
      : (r.syncedChildId != null ? `，已同步更新同名正文节（${r.syncedChildId}）标题` : '')
    const outHint = r.diskRenamed && r.newOutput ? `，产物文件已同步重命名为 ${r.newOutput}` : ''
    return {
      ok: true,
      action,
      needsConfirmation: false,
      project: projectDir,
      name: projectName,
      unitId: target.id,
      affectedCount: 1,
      affectedUnits: [mkCand(updatedNode)],
      ...(r.newOutput ? { outputFile: r.newOutput } : {}),
      preview: `已将「${target.title}」重命名为「${nextTitle}」（${target.id}）${syncHint}${outHint}`,
      uiAction: {
        kind: 'open_project',
        label: `查看项目「${projectName}」`,
        project: projectDir,
        name: projectName,
      },
    }
  }

  // 5.5) set_unit_image_layout（为独立图节点设置/清除宽度、对齐与旋转）
  if (action === 'set_unit_image_layout') {
    const unitQuery = String(args.unit ?? '').trim()
    if (unitQuery === '') return { ok: false, action, error: 'set_unit_image_layout 必须提供 unit 参数（独立图节点 ID、编号或标题）' }
    if (args.imageWidth === undefined && args.imageAlign === undefined && args.imageRotate === undefined) {
      return { ok: false, action, error: 'set_unit_image_layout 至少需要提供 imageWidth、imageAlign 或 imageRotate 中的一项' }
    }
    const resolved = resolveNodeOrModuleInBoard(board, unitQuery, nums)
    if (!resolved.ok) return { ok: false, action, error: resolved.error, unitCandidates: resolved.candidates }
    const target = resolved.node
    const isFigureTarget = target.type === 'task' && (
      target.figure === true
      || (typeof target.output === 'string' && /\.(svg|png|jpe?g|webp|gif|bmp|emf|wmf)$/i.test(target.output))
    )
    if (!isFigureTarget) {
      return {
        ok: false,
        action,
        error: `节点「${target.title}（${target.id}）」不是独立图节点；若要调整正文章节内插图的宽度、对齐或旋转，请改用 solution_edit_unit 在图片前添加 \`<!-- fmt: width=...; align=...; rotate=... -->\``,
      }
    }

    const patch: UnitPatch = {}
    const descParts: string[] = []
    if (args.imageWidth !== undefined) {
      const pw = parseUnitImageWidth(args.imageWidth)
      if (!pw.ok) return { ok: false, action, error: pw.error }
      patch.imageWidth = pw.value
      descParts.push(pw.value == null ? '宽度恢复默认' : `宽度=${pw.value}cm`)
    }
    if (args.imageAlign !== undefined) {
      const pa = parseUnitImageAlign(args.imageAlign)
      if (!pa.ok) return { ok: false, action, error: pa.error }
      patch.imageAlign = pa.value
      const alignZh = pa.value === 'left' ? '左对齐' : (pa.value === 'right' ? '右对齐' : (pa.value === 'center' ? '居中对齐' : '默认对齐'))
      descParts.push(`对齐=${alignZh}`)
    }
    if (args.imageRotate !== undefined) {
      const pr = parseUnitImageRotate(args.imageRotate)
      if (!pr.ok) return { ok: false, action, error: pr.error }
      patch.imageRotate = pr.value
      descParts.push(pr.value == null ? '旋转恢复 0°' : `旋转=${pr.value}°`)
    }

    const guard = checkLibraryConfirmGuard(
      exec,
      'project:set_unit_image_layout',
      { projectDir, unitId: target.id, patch },
      args.confirmed === true,
      args.confirmToken,
      buildConfirmTargetKey('set_unit_image_layout', projectDir, target.id),
    )
    if (!guard.ok) {
      return {
        ok: true,
        action,
        needsConfirmation: true,
        confirmToken: guard.confirmToken,
        project: projectDir,
        name: projectName,
        unitId: target.id,
        affectedCount: 1,
        affectedUnits: [mkCand(target)],
        preview: `将调整独立图节点「${target.title}（${target.id}）」的排版参数（${descParts.join('、')}）${confirmBlockSuffix(guard)}`,
      }
    }

    const r = await editProjectUnit(projectDir, target.id, patch, { actor: 'chat:tool-set-unit-image-layout' })
    if (!r.ok) return { ok: false, action, error: r.error }
    notifyProjectMutated(deps, projectDir)
    const updatedNode = r.node ?? target
    const imageLayout: { imageWidth?: number; imageAlign?: UnitImageAlign; imageRotate?: UnitImageRotate } = {
      ...(updatedNode.imageWidth != null ? { imageWidth: updatedNode.imageWidth } : {}),
      ...(updatedNode.imageAlign != null ? { imageAlign: updatedNode.imageAlign } : {}),
      ...(updatedNode.imageRotate != null ? { imageRotate: updatedNode.imageRotate } : {}),
    }
    return {
      ok: true,
      action,
      needsConfirmation: false,
      project: projectDir,
      name: projectName,
      unitId: target.id,
      affectedCount: 1,
      affectedUnits: [mkCand(updatedNode)],
      imageLayout,
      preview: `已更新独立图节点「${updatedNode.title}（${target.id}）」排版参数：${descParts.join('、')}`,
      uiAction: {
        kind: 'open_view',
        label: `查看「${projectName}」合稿预览`,
        project: projectDir,
        name: projectName,
        view: 'assemble',
      },
    }
  }

  // 6) move_unit（调整章/节排序与父章；非显式 task.id 命中同名独子合并章时自动还原为外层 module 整体移动）
  if (action === 'move_unit') {
    const unitQuery = String(args.unit ?? '').trim()
    if (unitQuery === '') return { ok: false, action, error: 'move_unit 必须提供 unit 参数' }
    const liftMergedTaskToMod = (queryRaw: string, node: Unit): Unit => {
      if (node.type !== 'task') return node
      if (queryRaw.trim().toLowerCase() === node.id.toLowerCase()) return node
      return findMergedParentModInBoard(board, node) ?? node
    }
    const resolved = resolveNodeOrModuleInBoard(board, unitQuery, nums)
    if (!resolved.ok) return { ok: false, action, error: resolved.error, unitCandidates: resolved.candidates }
    const target = liftMergedTaskToMod(unitQuery, resolved.node)

    let beforeNode: Unit | null = null
    if (typeof args.beforeUnit === 'string' && args.beforeUnit.trim() !== '') {
      const br = resolveNodeOrModuleInBoard(board, args.beforeUnit, nums)
      if (!br.ok) return { ok: false, action, error: 'beforeUnit 解析失败：' + br.error, unitCandidates: br.candidates }
      beforeNode = liftMergedTaskToMod(args.beforeUnit, br.node)
    }
    let afterNode: Unit | null = null
    if (typeof args.afterUnit === 'string' && args.afterUnit.trim() !== '') {
      const ar = resolveNodeOrModuleInBoard(board, args.afterUnit, nums)
      if (!ar.ok) return { ok: false, action, error: 'afterUnit 解析失败：' + ar.error, unitCandidates: ar.candidates }
      afterNode = liftMergedTaskToMod(args.afterUnit, ar.node)
    }
    if (beforeNode != null && afterNode != null) {
      return { ok: false, action, error: 'beforeUnit 与 afterUnit 不能同时传入，请二选一' }
    }

    let hasParent = false
    let parentId: string | null | undefined = undefined
    let parentLabel = ''
    if (args.parent !== undefined) {
      hasParent = true
      if (args.parent === null || String(args.parent).trim() === '') {
        parentId = null
        parentLabel = '顶层'
      } else {
        const rawParent = String(args.parent)
        const pr = resolveNodeOrModuleInBoard(board, rawParent, nums)
        if (!pr.ok) return { ok: false, action, error: 'parent 解析失败：' + pr.error, unitCandidates: pr.candidates }
        const parentNode = liftMergedTaskToMod(rawParent, pr.node)
        if (parentNode.type !== 'module') return { ok: false, action, error: `parent 必须是章（module）节点，但「${parentNode.title}」是任务节` }
        parentId = parentNode.id
        parentLabel = `章「${parentNode.title}」`
      }
    }
    const indexVal = typeof args.index === 'number' && Number.isInteger(args.index) ? args.index : undefined
    if (beforeNode == null && afterNode == null && !hasParent && indexVal === undefined) {
      return { ok: false, action, error: 'move_unit 至少需要提供 parent、beforeUnit、afterUnit 或 index 中的一项' }
    }

    const guard = checkLibraryConfirmGuard(
      exec,
      'project:move_unit',
      {
        projectDir,
        unitId: target.id,
        parent: hasParent ? parentId : undefined,
        beforeId: beforeNode?.id ?? '',
        afterId: afterNode?.id ?? '',
        index: indexVal ?? null,
      },
      args.confirmed === true,
      args.confirmToken,
      buildConfirmTargetKey('move_unit', projectDir, target.id),
    )
    if (!guard.ok) {
      const descParts: string[] = []
      if (beforeNode != null) descParts.push(`移至「${beforeNode.title}（${beforeNode.id}）」之前`)
      else if (afterNode != null) descParts.push(`移至「${afterNode.title}（${afterNode.id}）」之后`)
      else {
        if (hasParent) descParts.push(`归属调整到${parentLabel}`)
        if (indexVal !== undefined) descParts.push(`同级第 ${indexVal + 1} 位（index=${indexVal}）`)
      }
      return {
        ok: true,
        action,
        needsConfirmation: true,
        confirmToken: guard.confirmToken,
        project: projectDir,
        name: projectName,
        unitId: target.id,
        affectedCount: 1,
        affectedUnits: [mkCand(target)],
        preview: `将移动节点「${target.title}（${target.id}）」：${descParts.join('，')}${confirmBlockSuffix(guard)}`,
      }
    }

    const r = await moveProjectUnit(projectDir, {
      id: target.id,
      before: beforeNode?.id,
      after: afterNode?.id,
      index: indexVal,
      parent: parentId,
      hasParent,
      actor: 'chat:tool-move-unit',
    })
    if (!r.ok) return { ok: false, action, error: r.error }
    notifyProjectMutated(deps, projectDir)
    return {
      ok: true,
      action,
      needsConfirmation: false,
      project: projectDir,
      name: projectName,
      unitId: target.id,
      affectedCount: 1,
      affectedUnits: [mkCand(target)],
      preview: `已调整节点「${target.title}（${target.id}）」的大纲位置（板子版本 v${r.version}）`,
      uiAction: {
        kind: 'open_project',
        label: `查看项目「${projectName}」`,
        project: projectDir,
        name: projectName,
      },
    }
  }

  // 7) set_unit_instruction（修改或重置单项目节点写作指令）
  if (action === 'set_unit_instruction') {
    const unitQuery = String(args.unit ?? '').trim()
    if (unitQuery === '') return { ok: false, action, error: 'set_unit_instruction 必须提供 unit 参数' }
    const resolved = resolveUnitInBoard(board, unitQuery)
    if (!resolved.ok) return { ok: false, action, error: resolved.error, unitCandidates: resolved.candidates }
    const target = resolved.unit
    const isReset = args.reset === true
    const promptText = typeof args.prompt === 'string' ? args.prompt : ''
    if (!isReset && args.prompt === undefined) {
      return { ok: false, action, error: 'set_unit_instruction 需要提供 prompt（新写作指令）或传 reset=true 恢复继承节点库指令' }
    }
    if (!isReset && Buffer.byteLength(promptText, 'utf8') > INSTRUCTION_MAX_BYTES) {
      return { ok: false, action, error: `写作指令超过 ${INSTRUCTION_MAX_BYTES} 字节（200KB）上限，请精简后再试` }
    }

    const guard = checkLibraryConfirmGuard(
      exec,
      'project:set_unit_instruction',
      { projectDir, unitId: target.id, reset: isReset, prompt: isReset ? '' : promptText },
      args.confirmed === true,
      args.confirmToken,
      buildConfirmTargetKey('set_unit_instruction', projectDir, target.id),
    )
    if (!guard.ok) {
      const hNum = headingNumOf(nums, target.id)
      const label = `${hNum ? hNum + ' ' : ''}${target.title}（${target.id}）`
      const summary = isReset || promptText.trim() === ''
        ? `将清除节点「${label}」的项目级自定义写作指令，恢复继承节点库模板指令`
        : `将更新节点「${label}」的项目级自定义写作指令（共 ${promptText.length} 字）`
      return {
        ok: true,
        action,
        needsConfirmation: true,
        confirmToken: guard.confirmToken,
        project: projectDir,
        name: projectName,
        unitId: target.id,
        affectedCount: 1,
        affectedUnits: [mkCand(target)],
        preview: `${summary}${confirmBlockSuffix(guard)}`,
      }
    }

    const r = await setProjectUnitInstruction(projectDir, target.id, {
      text: isReset ? undefined : promptText,
      reset: isReset,
    })
    if (!r.ok) return { ok: false, action, error: r.error }
    notifyProjectMutated(deps, projectDir)
    return {
      ok: true,
      action,
      needsConfirmation: false,
      project: projectDir,
      name: projectName,
      unitId: target.id,
      affectedCount: 1,
      affectedUnits: [mkCand(target)],
      preview: r.source === 'template'
        ? `已将节点「${target.title}（${target.id}）」恢复为继承节点库写作指令`
        : `已保存节点「${target.title}（${target.id}）」的项目级自定义写作指令（${r.bytes} B）`,
      uiAction: {
        kind: 'open_project',
        label: `查看项目「${projectName}」`,
        project: projectDir,
        name: projectName,
      },
    }
  }

  // 8) sign_units（批量确认定稿并留底）
  if (action === 'sign_units') {
    const rawList = Array.isArray(args.units) && args.units.length > 0
      ? args.units
      : (typeof args.unit === 'string' && args.unit.trim() !== '' ? [args.unit] : [])
    if (rawList.length === 0) {
      return { ok: false, action, error: 'sign_units 必须提供 units 数组（支持节点 ID/编号/标题或章名自动展开已完成任务节）' }
    }
    const expanded = expandTargetUnits(board, rawList, { onlyDoneWhenModule: true })
    if (!expanded.ok) {
      return { ok: false, action, error: expanded.error, ...(expanded.candidates ? { unitCandidates: expanded.candidates } : {}) }
    }
    if (expanded.units.length === 0) {
      return { ok: false, action, error: '未匹配到可确认定稿的已完成（done）任务节点' }
    }
    const targetIds = expanded.units.map((u) => u.id)
    const note = typeof args.note === 'string' ? args.note.trim() : ''
    const guard = checkLibraryConfirmGuard(
      exec,
      'project:sign_units',
      { projectDir, unitIds: targetIds, note },
      args.confirmed === true,
      args.confirmToken,
      buildConfirmTargetKey('sign_units', projectDir, [...targetIds].sort().join(',')),
    )
    if (!guard.ok) {
      return {
        ok: true,
        action,
        needsConfirmation: true,
        confirmToken: guard.confirmToken,
        project: projectDir,
        name: projectName,
        affectedCount: expanded.units.length,
        affectedUnits: expanded.units.map(mkCand),
        preview: `将为项目《${projectName}》批量确认定稿 ${expanded.units.length} 个节点并写入产物留底快照${note ? `（备注：${note}）` : ''}${confirmBlockSuffix(guard)}`,
      }
    }

    const r = await signProjectUnits(projectDir, targetIds, { note, by: 'human', actor: 'chat:tool-sign-units' })
    if (!r.ok) return { ok: false, action, error: r.error }
    notifyProjectMutated(deps, projectDir)
    const signedSet = new Set(r.signed)
    const signedCands = expanded.units.filter((u) => signedSet.has(u.id)).map(mkCand)
    const warnings = r.skipped.map((s) => `[${s.id}] 跳过：${s.reason}`)
    return {
      ok: true,
      action,
      needsConfirmation: false,
      project: projectDir,
      name: projectName,
      affectedCount: r.signed.length,
      affectedUnits: signedCands,
      ...(warnings.length > 0 ? { warnings } : {}),
      preview: `已确认定稿 ${r.signed.length} 个节点（写入产物留底 ${r.retained} 份${r.skipped.length > 0 ? `，跳过 ${r.skipped.length} 项` : ''}）`,
      uiAction: {
        kind: 'open_project',
        label: `查看项目「${projectName}」`,
        project: projectDir,
        name: projectName,
      },
    }
  }

  // 9) reject_units（退回节点附原因并触发重跑）
  if (action === 'reject_units') {
    const rawList = Array.isArray(args.units) && args.units.length > 0
      ? args.units
      : (typeof args.unit === 'string' && args.unit.trim() !== '' ? [args.unit] : [])
    const reasons = Array.isArray(args.reasons)
      ? args.reasons.map((x) => String(x ?? '').trim()).filter((x) => x !== '')
      : []
    if (rawList.length === 0) return { ok: false, action, error: 'reject_units 必须提供 units 数组（或 unit）' }
    if (reasons.length === 0) return { ok: false, action, error: 'reject_units 必须提供 reasons（至少 1 条退回修改原因）' }
    const expanded = expandTargetUnits(board, rawList)
    if (!expanded.ok) {
      return { ok: false, action, error: expanded.error, ...(expanded.candidates ? { unitCandidates: expanded.candidates } : {}) }
    }
    if (expanded.units.length === 0) return { ok: false, action, error: '未匹配到可退回的任务节点' }

    const targetIds = expanded.units.map((u) => u.id)
    const regen = args.regen === true
    const autoRun = args.autoRun !== false
    const guard = checkLibraryConfirmGuard(
      exec,
      'project:reject_units',
      { projectDir, unitIds: targetIds, reasons, regen, autoRun },
      args.confirmed === true,
      args.confirmToken,
      buildConfirmTargetKey('reject_units', projectDir, [...targetIds].sort().join(',')),
    )
    if (!guard.ok) {
      return {
        ok: true,
        action,
        needsConfirmation: true,
        confirmToken: guard.confirmToken,
        project: projectDir,
        name: projectName,
        affectedCount: expanded.units.length,
        affectedUnits: expanded.units.map(mkCand),
        warnings: reasons.map((r) => `退回意见：${r}`),
        preview: `将退回 ${expanded.units.length} 个节点${regen ? '（撤回已确认标记）' : ''}${autoRun ? '并自动触发重跑' : ''}${confirmBlockSuffix(guard)}`,
      }
    }

    const r = await rejectProjectUnits(
      { driver: deps.driver, cloudDaemon: deps.cloudDaemon },
      null,
      projectDir,
      targetIds,
      reasons,
      { regen, autoRun, actor: 'chat:tool-reject-units' },
    )
    if (!r.ok) return { ok: false, action, error: r.error }
    notifyProjectMutated(deps, projectDir)
    const rejSet = new Set(r.rejected)
    const rejCands = expanded.units.filter((u) => rejSet.has(u.id)).map(mkCand)
    const warnings = r.skipped.map((s) => `[${s.id}] 跳过：${s.reason}`)
    if (r.queued) warnings.push('当前并发写手槽位已满，已自动加入排队续跑队列')
    return {
      ok: true,
      action,
      needsConfirmation: false,
      project: projectDir,
      name: projectName,
      started: r.autoRun.length > 0,
      affectedCount: r.rejected.length,
      affectedUnits: rejCands,
      ...(warnings.length > 0 ? { warnings } : {}),
      preview: `已退回 ${r.rejected.length} 个节点${r.autoRun.length > 0 ? `并启动 ${r.autoRun.length} 节重生成` : (r.queued ? '并加入重跑队列' : '')}`,
      uiAction: {
        kind: 'open_project',
        label: `查看项目「${projectName}」`,
        project: projectDir,
        name: projectName,
      },
    }
  }

  // 10) review_unit（触发单节 AI 质量审查）
  if (action === 'review_unit') {
    const unitQuery = String(args.unit ?? '').trim()
    if (unitQuery === '') return { ok: false, action, error: 'review_unit 必须提供 unit 参数' }
    const resolved = resolveUnitInBoard(board, unitQuery)
    if (!resolved.ok) return { ok: false, action, error: resolved.error, unitCandidates: resolved.candidates }
    const target = resolved.unit
    if (target.status !== 'done') {
      return { ok: false, action, error: `节点「${target.title}（${target.id}）」当前状态为 ${target.status}，仅已完成（done）节点可触发 AI 审查` }
    }

    const guard = checkLibraryConfirmGuard(
      exec,
      'project:review_unit',
      { projectDir, unitId: target.id },
      args.confirmed === true,
      args.confirmToken,
      buildConfirmTargetKey('review_unit', projectDir, target.id),
    )
    if (!guard.ok) {
      return {
        ok: true,
        action,
        needsConfirmation: true,
        confirmToken: guard.confirmToken,
        project: projectDir,
        name: projectName,
        unitId: target.id,
        affectedCount: 1,
        affectedUnits: [mkCand(target)],
        preview: `将对已完成节点「${target.title}（${target.id}）」触发一次 AI 质量审查${confirmBlockSuffix(guard)}`,
      }
    }

    const r = await reviewProjectUnit(deps.driver, projectDir, target.id)
    if (!r.ok) return { ok: false, action, error: r.error }
    notifyProjectMutated(deps, projectDir)
    return {
      ok: true,
      action,
      needsConfirmation: false,
      project: projectDir,
      name: projectName,
      unitId: target.id,
      started: true,
      affectedCount: 1,
      affectedUnits: [mkCand(target)],
      preview: `已为节点「${target.title}（${target.id}）」启动 AI 质量审查`,
      uiAction: {
        kind: 'open_project',
        label: `查看项目「${projectName}」`,
        project: projectDir,
        name: projectName,
      },
    }
  }

  // 11) batch_replace（跨多节一次性原子查找替换 + 建版本快照 + 重算 Markdown 表格公式）
  const query = typeof args.query === 'string' ? args.query.trim() : ''
  if (query === '') return { ok: false, action, error: 'batch_replace 必须提供非空的 query（查找词）' }
  if (query.length > 200) return { ok: false, action, error: 'query 过长（最多 200 字符）' }
  if (typeof args.replacement !== 'string') return { ok: false, action, error: 'batch_replace 必须提供 replacement 字符串（允许空串）' }
  const replacement = args.replacement
  if (replacement.length > 2000) return { ok: false, action, error: 'replacement 过长（最多 2000 字符）' }
  const caseSensitive = args.caseSensitive === true
  const includeSvg = args.includeSvg === true
  const keepConfirmed = args.keepConfirmed === true
  const note = typeof args.note === 'string' ? args.note.trim() : ''

  let candidateIds: string[]
  if (Array.isArray(args.units) && args.units.length > 0) {
    const expanded = expandTargetUnits(board, args.units)
    if (!expanded.ok) {
      return { ok: false, action, error: expanded.error, ...(expanded.candidates ? { unitCandidates: expanded.candidates } : {}) }
    }
    candidateIds = expanded.units.map((u) => u.id)
  } else {
    const scanned = searchProjectCurrentContent(projectDir, board, {
      query,
      caseSensitive,
      contentOnly: true,
      includeSvg,
    })
    candidateIds = scanned.items.map((it) => it.id)
  }

  const scanPreview = previewBatchReplaceUnits(
    projectDir,
    board,
    candidateIds,
    query,
    replacement,
    caseSensitive,
    includeSvg,
  )
  if (scanPreview.matchedUnits.length === 0 || scanPreview.totalMatches === 0) {
    return {
      ok: false,
      action,
      error: `在目标范围内未命中「${query}」（或替换后内容无变化）`,
    }
  }
  const matchedIds = scanPreview.matchedUnits.map((m) => m.unit.id)
  const guard = checkLibraryConfirmGuard(
    exec,
    'project:batch_replace',
    {
      projectDir,
      query,
      replacement,
      unitIds: matchedIds,
      caseSensitive,
      includeSvg,
      keepConfirmed,
      note,
    },
    args.confirmed === true,
    args.confirmToken,
    buildConfirmTargetKey('batch_replace', projectDir),
  )
  if (!guard.ok) {
    const detailWarnings = scanPreview.matchedUnits.slice(0, 8).map((m) => {
      const hNum = headingNumOf(nums, m.unit.id)
      const svgTxt = m.svgCount > 0 ? `（含 SVG ${m.svgCount} 处）` : ''
      return `${hNum ? hNum + ' ' : ''}[${m.unit.id}] ${m.unit.title}：命中 ${m.count} 处${svgTxt}`
    })
    if (scanPreview.matchedUnits.length > 8) {
      detailWarnings.push(`……其余 ${scanPreview.matchedUnits.length - 8} 个命中节点省略`)
    }
    return {
      ok: true,
      action,
      needsConfirmation: true,
      confirmToken: guard.confirmToken,
      project: projectDir,
      name: projectName,
      affectedCount: scanPreview.matchedUnits.length,
      affectedUnits: scanPreview.matchedUnits.map((m) => mkCand(m.unit)),
      replacedCount: scanPreview.totalMatches,
      warnings: detailWarnings,
      preview: `将在项目《${projectName}》的 ${scanPreview.matchedUnits.length} 个节点中批量替换「${query}」→「${replacement}」（共 ${scanPreview.totalMatches} 处，逐节自动建版本快照并重算表格公式）${confirmBlockSuffix(guard)}`,
    }
  }

  const r = await batchReplaceProjectUnits(projectDir, {
    query,
    replacement,
    unitIds: matchedIds,
    caseSensitive,
    includeSvg,
    keepConfirmed,
    note: note || undefined,
    actor: 'chat:tool-batch-replace',
    outcome: 'ai',
    log: deps.log != null ? (msg: string) => deps.log?.(msg) : undefined,
  })
  if (!r.ok) return { ok: false, action, error: r.error }
  notifyProjectMutated(deps, projectDir)
  const replacedIdSet = new Set(r.details.map((d) => d.id))
  const affectedCands = scanPreview.matchedUnits.filter((m) => replacedIdSet.has(m.unit.id)).map((m) => mkCand(m.unit))
  const warnings = r.skipped.map((s) => `[${s.id}] 跳过：${s.reason}`)
  const changedReplaceItems = r.details.filter(
    (d) => typeof d.fromVersion === 'number' && d.fromVersion >= 1 && d.n > d.fromVersion,
  )
  const replaceChangedUnits = changedReplaceItems.slice(0, 60).map((d) => ({
    unitId: d.id,
    fromVersion: d.fromVersion!,
    toVersion: d.n,
  }))
  const replaceUiAction: ChatUiAction = replaceChangedUnits.length >= 1
    ? (() => {
      const first = replaceChangedUnits[0]
      const firstItem = changedReplaceItems[0]
      const firstTitle = firstItem.title || first.unitId
      return {
        kind: 'open_unit',
        openDiff: true,
        project: projectDir,
        name: projectName,
        unitId: first.unitId,
        fromVersion: first.fromVersion,
        toVersion: first.toVersion,
        ...(replaceChangedUnits.length >= 2 ? { changedUnits: replaceChangedUnits } : {}),
        label: replaceChangedUnits.length >= 2
          ? `查看本次 ${replaceChangedUnits.length} 节修改的版本对比 →`
          : `查看「${firstTitle}」版本对比（v${first.fromVersion} → v${first.toVersion}）→`,
      }
    })()
    : {
      kind: 'open_project',
      label: `查看项目「${projectName}」`,
      project: projectDir,
      name: projectName,
    }
  return {
    ok: true,
    action,
    needsConfirmation: false,
    project: projectDir,
    name: projectName,
    affectedCount: r.replacedNodes,
    affectedUnits: affectedCands,
    replacedCount: r.replacedCount,
    formulaFixed: r.formulaFixed,
    replaceDetails: r.details,
    ...(warnings.length > 0 ? { warnings } : {}),
    preview: `已完成跨节批量替换「${query}」→「${replacement}」：共更新 ${r.replacedNodes} 个节点、${r.replacedCount} 处${r.formulaFixed > 0 ? `，自动重算表格公式 ${r.formulaFixed} 处` : ''}`,
    uiAction: replaceUiAction,
  }
}
