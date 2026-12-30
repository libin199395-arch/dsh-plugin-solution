/**
 * 全局「文件管理（orig:<id>）」入库与按需节点绑定、多前置表单智能自动路由与正式提交、未提交表单开工护栏（adapter 层）。
 */
import { existsSync, mkdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { basename, dirname } from 'node:path'
import type { OriginalItemMeta } from '../api.js'
import { outputAbs } from '../artifact.js'
import { emitImEvent } from '../driver.js'
import {
  formDraftFile,
  formOutputAbs,
  formOutputRel,
  formValuesFile,
  readFormDraft,
  readFormFullValues,
  readStoredFormData,
  renderInfoList,
  stripDeprecatedCoverField,
  summaryOf,
  validateFormValues,
  writeStoredFormData,
} from '../form.js'
import { isProjectInfoForm } from '../formschema.js'
import { writeFileAtomic, writeFileSyncRetry } from '../fsretry.js'
import { normalizeInputs } from '../materials.js'
import { formatOrigInput, saveOriginalUpload, setActiveOriginalsDataRoot } from '../originals.js'
import { headingNumbersOf } from '../outline.js'
import { extractPdfImagesToProject } from '../pdfimages.js'
import { invalidateStateSnapshot } from '../routes/state.js'
import { displayStage, isFormUnit, type Board, type Unit, type UnitForm } from '../schema.js'
import type { ChatUiAction } from '../session-diag.js'
import { appendEvent, load, save, withLock } from '../store.js'
import { archiveVersion, ensureFirstVersion, isSafeVersionId, listVersions } from '../versions.js'
import { buildConfirmTargetKey, checkLibraryConfirmGuard, confirmBlockSuffix } from './confirm-guard.js'
import {
  agentCwdOf,
  hostAssetRootOf,
  resolveNodeOrModuleInBoard,
  resolveUnitInBoard,
  resolveWhitelistedAttachment,
  type HostToolsDeps,
  type UnitCandidate,
} from './shared.js'

export interface ImportedOriginalMaterial {
  item: OriginalItemMeta
  duplicate: boolean
  origRef: string
}

export interface ResolvedMaterialCandidate {
  requested: string
  name: string
  abs: string
  bytes: number
}

export interface ProjectFormFieldDesc {
  key: string
  label: string
  required: boolean
  type: string
}

export interface ProjectFormTableFieldDesc {
  key: string
  label: string
  required: boolean
  columns: Array<{ key: string; label: string }>
}

export interface ProjectFormDescriptor {
  unitId: string
  title: string
  fields: ProjectFormFieldDesc[]
  tableFields: ProjectFormTableFieldDesc[]
}

export interface UnsubmittedFormInfo {
  unitId: string
  title: string
  status: string
  hasDraft: boolean
}

export interface FilledFormResult {
  unitId: string
  title: string
  submitted: boolean
  filledFields: string[]
  filledTables: Array<{ key: string; label: string; rowCount: number }>
  missingRequiredFields: string[]
}

function sanitizeMaterialFileName(raw: string): string {
  const base = basename(String(raw ?? '').replace(/\\/g, '/').trim())
    .replace(/[\0<>:"/\\|?*]/g, '_')
    .replace(/^\.+/, '')
    .trim()
  return base !== '' ? base.slice(0, 160) : '参考素材'
}

/** 校验并解析白名单聊天上传参考文档列表（最多 30 个，按绝对路径去重） */
export function resolveMaterialCandidates(
  deps: HostToolsDeps,
  rawFiles: unknown,
  projectDir: string | undefined,
  fallbackCwd?: string,
): { ok: true; items: ResolvedMaterialCandidate[] } | { ok: false; error: string } {
  if (!Array.isArray(rawFiles)) return { ok: true, items: [] }
  const names = rawFiles
    .map((x) => (typeof x === 'string' ? x.trim() : ''))
    .filter((x) => x !== '')
    .slice(0, 30)
  if (names.length === 0) return { ok: true, items: [] }

  const items: ResolvedMaterialCandidate[] = []
  const seenAbs = new Set<string>()
  for (const requested of names) {
    const normReq = requested.replace(/\\/g, '/')
    const explicitLibPath = normReq.startsWith('素材库/') || normReq.startsWith('_源/') || normReq.startsWith('成果/')
    let resolved = explicitLibPath
      ? resolveWhitelistedAttachment(deps, requested, projectDir, fallbackCwd)
      : (() => {
        if (projectDir != null && projectDir !== '' && !normReq.includes('/')) {
          const imSub = resolveWhitelistedAttachment(deps, '_im/' + normReq, projectDir, fallbackCwd)
          if (imSub.ok) return imSub
        }
        const chatFirst = resolveWhitelistedAttachment(deps, requested, undefined, fallbackCwd)
        if (chatFirst.ok) return chatFirst
        return resolveWhitelistedAttachment(deps, requested, projectDir, fallbackCwd)
      })()
    if (!resolved.ok) {
      return { ok: false, error: `参考附件「${requested}」无法入库：${resolved.error}` }
    }
    const key = process.platform === 'win32' ? resolved.file.abs.toLowerCase() : resolved.file.abs
    if (seenAbs.has(key)) continue
    seenAbs.add(key)
    items.push({
      requested,
      name: sanitizeMaterialFileName(resolved.file.fileName || requested),
      abs: resolved.file.abs,
      bytes: resolved.file.bytes,
    })
  }
  return { ok: true, items }
}

/**
 * 将已通过白名单校验的附件统一入库至全局「文件管理（originals）」：
 *  - 调用前同步激活 `setActiveOriginalsDataRoot(dataRoot)`；
 *  - 同内容按 SHA-1 自动去重复用已有原件（`deduplicate: true`），绝不产生冗余副本；
 *  - 落盘成功后自动通知 `deps.cloudDaemon?.notifyLocalAssetsWrite?.()`，返回 `orig:<id>` 引用。
 */
export function importMaterialsToGlobalOriginals(
  deps: HostToolsDeps,
  items: readonly ResolvedMaterialCandidate[],
  opts?: { tags?: unknown; note?: string },
): ImportedOriginalMaterial[] {
  if (items.length === 0) return []
  const dataRoot = hostAssetRootOf(deps)
  setActiveOriginalsDataRoot(dataRoot)
  const out: ImportedOriginalMaterial[] = []
  let wroteNew = false
  for (const cand of items) {
    const buffer = readFileSync(cand.abs)
    const saved = saveOriginalUpload(dataRoot, {
      fileName: cand.name,
      buffer,
      deduplicate: true,
      ...(opts?.tags !== undefined ? { tags: opts.tags } : {}),
      ...(opts?.note !== undefined ? { note: opts.note } : {}),
    })
    const duplicate = saved.duplicateOf != null
    if (!duplicate) wroteNew = true
    out.push({
      item: saved.item,
      duplicate,
      origRef: formatOrigInput(saved.item.id),
    })
  }
  if (wroteNew) {
    try { deps.cloudDaemon?.notifyLocalAssetsWrite?.() } catch { /* ignore */ }
  }
  return out
}

export function collectSubtreeTaskNodes(board: Board, moduleId: string): Unit[] {
  const childrenByParent = new Map<string, Unit[]>()
  for (const n of board.nodes) {
    if (n.status === 'canceled') continue
    const pid = n.parent ?? ''
    const list = childrenByParent.get(pid) ?? []
    list.push(n)
    childrenByParent.set(pid, list)
  }
  const out: Unit[] = []
  const visited = new Set<string>([moduleId])
  const queue: string[] = [moduleId]
  while (queue.length > 0) {
    const cur = queue.shift()!
    for (const child of childrenByParent.get(cur) ?? []) {
      if (visited.has(child.id)) continue
      visited.add(child.id)
      if (child.type === 'module') {
        queue.push(child.id)
      } else if (child.type === 'task' && child.status !== 'canceled') {
        out.push(child)
      }
    }
  }
  return out
}

/** 解析可选绑定目标（units 列表与/或 chapter 模块子树），严格校验不静默忽略 */
export function resolveAttachTargetUnits(
  board: Board,
  unitsRaw: unknown,
  chapterRaw: unknown,
): { ok: true; targetUnits: Unit[] } | { ok: false; error: string; unitCandidates?: UnitCandidate[] } {
  const rawUnits = Array.isArray(unitsRaw)
    ? unitsRaw.map((x) => (typeof x === 'string' ? x.trim() : '')).filter((x) => x !== '')
    : []
  const rawChapter = typeof chapterRaw === 'string' ? chapterRaw.trim() : ''
  const targetUnits: Unit[] = []
  const targetIdSet = new Set<string>()
  const pushTarget = (u: Unit): void => {
    if (u.type !== 'task' || u.status === 'canceled' || targetIdSet.has(u.id)) return
    targetIdSet.add(u.id)
    targetUnits.push(u)
  }

  for (const uq of rawUnits) {
    const ru = resolveUnitInBoard(board, uq)
    if (!ru.ok) {
      return {
        ok: false,
        error: `绑定目标节点「${uq}」无法匹配：${ru.error}`,
        unitCandidates: ru.candidates,
      }
    }
    if (ru.unit.status === 'canceled') {
      return { ok: false, error: `绑定目标节点「${ru.unit.title}（${ru.unit.id}）」已取消，无法挂载参考文件` }
    }
    pushTarget(ru.unit)
  }

  if (rawChapter !== '') {
    const nums = headingNumbersOf(board)
    const modHit = resolveNodeOrModuleInBoard(board, rawChapter, nums)
    if (!modHit.ok) {
      return {
        ok: false,
        error: `绑定目标章「${rawChapter}」无法匹配：${modHit.error}`,
        unitCandidates: modHit.candidates,
      }
    }
    if (modHit.node.type !== 'module' || modHit.node.status === 'canceled') {
      return {
        ok: false,
        error: `「${rawChapter}」命中了非章节点「${modHit.node.title}（${modHit.node.id}）」，绑定单节请改用 units 参数`,
      }
    }
    const subtreeTasks = collectSubtreeTaskNodes(board, modHit.node.id)
    if (subtreeTasks.length === 0) {
      return {
        ok: false,
        error: `目标章「${modHit.node.title}（${modHit.node.id}）」下没有可挂载参考文件的有效任务节点`,
      }
    }
    for (const t of subtreeTasks) pushTarget(t)
  }

  if ((rawUnits.length > 0 || rawChapter !== '') && targetUnits.length === 0) {
    return {
      ok: false,
      error: '指定的绑定目标未匹配到任何有效任务节点，请核对节点 id/标题或章标题后重试',
    }
  }
  return { ok: true, targetUnits }
}

/** 收集项目内全部有效非取消表单节点（项目基础信息表单置前，其余保持看板原顺序） */
export function listProjectFormNodes(board: Board): Unit[] {
  return board.nodes
    .filter((n) => n.type === 'task' && n.status !== 'canceled' && n.form != null && Array.isArray(n.form.fields) && n.form.fields.length > 0)
    .sort((a, b) => Number(isProjectInfoForm(b.id, b.form)) - Number(isProjectInfoForm(a.id, a.form)))
}

/** 提取项目全部前置表单的结构化描述（含每张表的标量字段与动态表格列定义） */
export function describeProjectForms(board: Board): ProjectFormDescriptor[] {
  return listProjectFormNodes(board).map((fn) => {
    const form = stripDeprecatedCoverField(fn.form!)
    const fields: ProjectFormFieldDesc[] = []
    const tableFields: ProjectFormTableFieldDesc[] = []
    for (const f of form.fields) {
      if (f.type === 'table') {
        if (tableFields.length >= 20) continue
        tableFields.push({
          key: f.key,
          label: f.label,
          required: f.required === true,
          columns: (f.columns ?? []).map((c) => ({ key: c.key, label: c.label })),
        })
      } else {
        if (fields.length >= 60) continue
        fields.push({
          key: f.key,
          label: f.label,
          required: f.required === true,
          type: f.type,
        })
      }
    }
    return {
      unitId: fn.id,
      title: fn.title,
      fields,
      tableFields,
    }
  })
}

/** 扫描项目内尚未确认提交的前置表单节点（含仅存草稿未提交者） */
export function listUnsubmittedForms(board: Board, projectDir: string): UnsubmittedFormInfo[] {
  const out: UnsubmittedFormInfo[] = []
  for (const fn of listProjectFormNodes(board)) {
    if (fn.status === 'done' && fn.confirmed === true) continue
    const hasDraft = readFormDraft(projectDir, fn.id) != null
    out.push({
      unitId: fn.id,
      title: fn.title,
      status: fn.status,
      hasDraft,
    })
  }
  return out
}

export function formatUnsubmittedFormsWarning(unsubmitted: readonly UnsubmittedFormInfo[]): string {
  if (unsubmitted.length === 0) return ''
  const names = unsubmitted
    .slice(0, 8)
    .map((f) => `${f.title}${f.hasDraft ? '（仅存草稿）' : '（未填）'}`)
    .join('、')
  const tail = unsubmitted.length > 8 ? ` 等 ${unsubmitted.length} 张` : ''
  return `⚠️ 提醒：尚有 ${unsubmitted.length} 张前置表单未确认提交（${names}${tail}），未提交的草稿不会被写手与固定模板读取，建议先填全并提交表单后再开工`
}

/**
 * 处理 `solution_project_action(action="attach_material")`：
 * 将白名单聊天附件按 SHA-1 去重统一入库至全局「文件管理（originals）」，
 * 并按需通过 `units` / `chapter` 将 `orig:<id>` 显式绑定到对应节点的取材清单 `unit.inputs`（不传则仅安静入库）。
 */
export async function handleAttachMaterialAction(ctx: {
  deps: HostToolsDeps
  board: Board
  projectDir: string
  projectName: string
  filesRaw: unknown
  unitsRaw?: unknown
  chapterRaw?: unknown
  confirmed: boolean
  confirmToken: unknown
  exec: unknown
}): Promise<Record<string, unknown>> {
  const action = 'attach_material'
  const rawList = Array.isArray(ctx.filesRaw)
    ? ctx.filesRaw.map((x) => (typeof x === 'string' ? x.trim() : '')).filter((x) => x !== '')
    : []
  if (rawList.length === 0) {
    return { ok: false, action, project: ctx.projectDir, name: ctx.projectName, error: 'attach_material 需要提供非空的 files 文件名数组' }
  }
  const resolved = resolveMaterialCandidates(ctx.deps, rawList, ctx.projectDir, agentCwdOf(ctx.exec))
  if (!resolved.ok) {
    return { ok: false, action, project: ctx.projectDir, name: ctx.projectName, error: resolved.error }
  }

  const targetRes = resolveAttachTargetUnits(ctx.board, ctx.unitsRaw, ctx.chapterRaw)
  if (!targetRes.ok) {
    return {
      ok: false,
      action,
      project: ctx.projectDir,
      name: ctx.projectName,
      error: targetRes.error,
      ...(targetRes.unitCandidates != null ? { unitCandidates: targetRes.unitCandidates } : {}),
    }
  }
  const targetUnits = targetRes.targetUnits

  const names = resolved.items.map((i) => i.name)
  const targetUnitIds = targetUnits.map((u) => u.id)
  const guard = checkLibraryConfirmGuard(
    ctx.exec,
    'project:attach_material',
    { projectDir: ctx.projectDir, files: names, targetUnitIds },
    ctx.confirmed,
    ctx.confirmToken,
    buildConfirmTargetKey(
      'attach_material',
      ctx.projectDir,
      targetUnitIds.length > 0 ? [...targetUnitIds].sort().join(',') : [...names].sort().join(','),
    ),
  )
  if (!guard.ok) {
    const targetListText = targetUnits.length > 0
      ? targetUnits.slice(0, 10).map((u) => `${u.title}(${u.id})`).join('、') + (targetUnits.length > 10 ? ` 等 ${targetUnits.length} 节` : '')
      : ''
    const bindSummary = targetUnits.length > 0
      ? `并以 orig:<id> 绑定到项目《${ctx.projectName}》的 ${targetUnits.length} 个节点（${targetListText}）`
      : '（仅入库至全局「文件管理」，暂不自动挂载到具体节点）'
    const preview = `将把 ${names.length} 份文档入库到全局「文件管理」（按内容自动去重复用：${names.join('、')}）${bindSummary}${confirmBlockSuffix(guard)}`
    const confirmDetails = [
      `项目：${ctx.projectName}`,
      '目标位置：全局「文件管理」（按内容 SHA-1 自动去重复用，节点以 orig:<id> 关联）',
      targetUnits.length > 0
        ? `同时绑定到 ${targetUnits.length} 个节点：${targetListText}`
        : '仅入库至全局「文件管理」（暂不自动挂载到具体节点，后续可按需指定节点绑定）',
      ...names.map((n, idx) => `${idx + 1}. ${n}`),
    ]
    return {
      ok: true,
      action,
      needsConfirmation: true,
      confirmToken: guard.confirmToken,
      project: ctx.projectDir,
      name: ctx.projectName,
      attachedMaterials: names,
      ...(targetUnitIds.length > 0 ? { boundUnitIds: targetUnitIds } : {}),
      preview,
      uiAction: {
        kind: 'confirm_action',
        label: targetUnitIds.length > 0 ? '确认入库并绑定文件' : '确认入库至文件管理',
        confirmToken: guard.confirmToken,
        confirmSummary: (targetUnitIds.length > 0
          ? `入库 ${names.length} 份文件至文件管理并绑定至 ${targetUnitIds.length} 节`
          : `入库 ${names.length} 份文档至全局「文件管理」`
        ).slice(0, 80),
        confirmDetails,
        confirmPreview: preview.slice(0, 160),
        confirmStatus: 'pending',
      },
    }
  }

  let imported: ImportedOriginalMaterial[]
  const boundUnitIds: string[] = []
  try {
    imported = importMaterialsToGlobalOriginals(ctx.deps, resolved.items)
    if (targetUnitIds.length > 0 && imported.length > 0) {
      const origRefs = imported.map((p) => p.origRef)
      const originalIds = imported.map((p) => p.item.id)
      await withLock(ctx.projectDir, () => {
        const loaded = load(ctx.projectDir)
        const liveById = new Map(loaded.board.nodes.map((n) => [n.id, n]))
        const at = new Date().toISOString()
        for (const uid of targetUnitIds) {
          const liveNode = liveById.get(uid)
          if (liveNode == null || liveNode.type !== 'task' || liveNode.status === 'canceled') continue
          liveNode.inputs = normalizeInputs([...(liveNode.inputs ?? []), ...origRefs])
          liveNode.updatedAt = at
          boundUnitIds.push(uid)
        }
        if (boundUnitIds.length > 0) {
          const saved = save(ctx.projectDir, loaded.board, { actor: 'solution:attach_material' })
          appendEvent(ctx.projectDir, {
            kind: 'attach_material',
            files: imported.map((p) => p.item.fileName),
            rels: origRefs,
            originalIds,
            units: boundUnitIds,
            version: saved.version,
          })
        }
      })
    }
  } catch (e) {
    return {
      ok: false,
      action,
      project: ctx.projectDir,
      name: ctx.projectName,
      error: '入库全局「文件管理」失败：' + (e instanceof Error ? e.message : String(e)),
    }
  }
  if (boundUnitIds.length > 0) {
    invalidateStateSnapshot(ctx.projectDir)
    emitImEvent(ctx.projectDir, { type: 'thread_updated', boardChanged: true })
    for (const uid of boundUnitIds) {
      emitImEvent(ctx.projectDir, { type: 'thread_updated', threadId: 'unit:' + uid, unitId: uid, boardChanged: true })
    }
    try { ctx.deps.cloudDaemon?.notifyLocalProjectWrite(ctx.projectDir) } catch { /* ignore */ }
  }

  const attachedMaterials = imported.map((x) => x.item.fileName)
  const materialRels = imported.map((x) => x.origRef)
  const originalIds = imported.map((x) => x.item.id)
  const dupCount = imported.filter((x) => x.duplicate).length
  const dupNote = dupCount > 0 ? `（其中 ${dupCount} 份内容相同已自动去重复用）` : ''
  const preview = boundUnitIds.length > 0
    ? `已将 ${attachedMaterials.length} 份文档入库至全局「文件管理」（${attachedMaterials.join('、')}，${materialRels.join('、')}）${dupNote}，并绑定到项目《${ctx.projectName}》的 ${boundUnitIds.length} 个节点（unit.inputs）`
    : `已将 ${attachedMaterials.length} 份文档入库至全局「文件管理」（${attachedMaterials.join('、')}，${materialRels.join('、')}）${dupNote}；当前仅入库未挂载到具体节点，如需供指定章节写手读取可按需绑定 units 或 chapter`

  return {
    ok: true,
    action,
    needsConfirmation: false,
    project: ctx.projectDir,
    name: ctx.projectName,
    attachedMaterials,
    materialRels,
    originalIds,
    ...(boundUnitIds.length > 0 ? { boundUnitIds } : {}),
    preview,
    uiAction: {
      kind: 'open_project',
      label: `打开项目「${ctx.projectName}」`,
      project: ctx.projectDir,
      name: ctx.projectName,
    },
  }
}

function formatFormsSchemaCatalog(allFormNodes: readonly Unit[]): string {
  const parts: string[] = []
  for (const fn of allFormNodes) {
    const form = stripDeprecatedCoverField(fn.form!)
    const scalar = form.fields.filter((f) => f.type !== 'table').map((f) => `${f.label}(${f.key})`)
    const tbls = form.fields.filter((f) => f.type === 'table').map((f) => `${f.label}(${f.key})`)
    const sub: string[] = []
    if (scalar.length > 0) sub.push(`标量：${scalar.slice(0, 12).join('、')}${scalar.length > 12 ? ' 等' : ''}`)
    if (tbls.length > 0) sub.push(`动态表格：${tbls.join('、')}`)
    parts.push(`「${fn.title}（${fn.id}）」[${sub.join('；')}]`)
  }
  return parts.join('；')
}

interface FormFillPlan {
  node: Unit
  form: UnitForm
  mergedValues: Record<string, string>
  mergedTables: Record<string, Array<Record<string, string>>>
  filledLabels: string[]
  filledTablesSummary: Array<{ key: string; label: string; rowCount: number }>
  missingRequiredFields: string[]
}

/** 预览期评估 submit=true 时的前置依赖阻塞与字段校验问题，避免确认后静默退回草稿 */
function evaluateFormSubmitPreview(
  board: Board,
  orderedPlans: readonly FormFillPlan[],
): { previewWarnings: string[]; submittableCount: number } {
  const boardById = new Map(board.nodes.map((n) => [n.id, n]))
  const willSubmitIds = new Set<string>()
  const previewWarnings: string[] = []
  for (const p of orderedPlans) {
    const blocked = (p.node.deps ?? [])
      .map((depId) => {
        if (willSubmitIds.has(depId)) return ''
        const d = boardById.get(depId)
        if (d == null) return `${depId}（依赖不存在）`
        if (d.status === 'done' || d.status === 'canceled') return ''
        return `${d.title}（${d.id}，${displayStage(d)}）`
      })
      .filter((x) => x !== '')
    const form = stripDeprecatedCoverField(p.form)
    const check = validateFormValues(form, p.mergedValues, p.mergedTables)
    if (blocked.length > 0) {
      previewWarnings.push(`表单「${p.node.title}」前置依赖未完成（${blocked.join('、')}），本次确认将先保存为草稿，待前置节点完成后再正式提交`)
    } else if (!check.ok) {
      previewWarnings.push(`表单「${p.node.title}」校验未通过（${check.issues.map((x) => x.error).join('；')}），本次确认将先保存为草稿`)
    } else {
      willSubmitIds.add(p.node.id)
    }
  }
  return { previewWarnings, submittableCount: willSubmitIds.size }
}

/**
 * 处理 `solution_project_action(action="fill_form")`：
 *  - 未传 `unit` 时按字段/动态表格定义自动路由到各自所属表单节点，1 次调用可同时填写多张表单并生成 1 张统一审批卡；
 *  - 显式传 `unit` 时严格校验字段/表格归属，若属于其它表单则明确报错指引，绝不静默写入未知垃圾键；
 *  - 支持 `submit: true`：经用户确认后复用正式表单提交逻辑产出 `_源/*.md` 并标为已完成确认态（必填未齐时自动退回草稿）。
 */
export async function handleFillFormAction(ctx: {
  deps: HostToolsDeps
  board: Board
  projectDir: string
  projectName: string
  unitArg: string
  rawFields: unknown
  rawTables: unknown
  submit: boolean
  confirmed: boolean
  confirmToken: unknown
  exec: unknown
}): Promise<Record<string, unknown>> {
  const action = 'fill_form'
  const rawFields = ctx.rawFields != null && typeof ctx.rawFields === 'object' && !Array.isArray(ctx.rawFields)
    ? (ctx.rawFields as Record<string, unknown>)
    : null
  const rawTables = ctx.rawTables != null && typeof ctx.rawTables === 'object' && !Array.isArray(ctx.rawTables)
    ? (ctx.rawTables as Record<string, unknown>)
    : null
  const rawFieldEntries = rawFields != null ? Object.entries(rawFields) : []
  const fieldEntries = rawFieldEntries.filter(([rawKey]) => rawKey.trim() !== 'cover.type')
  const ignoredDeprecatedCover = fieldEntries.length < rawFieldEntries.length
  const tableEntries = rawTables != null ? Object.entries(rawTables) : []
  if (fieldEntries.length === 0 && tableEntries.length === 0) {
    if (ignoredDeprecatedCover) {
      return {
        ok: true,
        action,
        needsConfirmation: false,
        project: ctx.projectDir,
        name: ctx.projectName,
        filledFields: [],
        missingRequiredFields: [],
        filledForms: [],
        preview: '封面已独立至目录树「文档封面」项，已静默忽略表单中的旧 cover.type 参数（如需修改封面请使用 read_cover / edit_cover）',
      }
    }
    return { ok: false, action, error: 'fill_form 需要提供非空的 fields 标量字段或 tables 动态表格数据' }
  }

  const allFormNodes = listProjectFormNodes(ctx.board)
  if (allFormNodes.length === 0) {
    return { ok: false, action, project: ctx.projectDir, name: ctx.projectName, error: '当前项目未找到可填写的表单节点' }
  }

  const strippedFormOf = (node: Unit): UnitForm => stripDeprecatedCoverField(node.form!)

  const findScalarIn = (node: Unit, kClean: string) => {
    const form = strippedFormOf(node)
    return form.fields.find((f) => f.type !== 'table' && f.key === kClean)
      ?? form.fields.find((f) => f.type !== 'table' && f.label === kClean)
  }

  const findTableIn = (node: Unit, tkClean: string) => {
    const form = strippedFormOf(node)
    return form.fields.find((f) => f.type === 'table' && f.key === tkClean)
      ?? form.fields.find((f) => f.type === 'table' && f.label === tkClean)
  }

  const assignedFields = new Map<string, Array<{ key: string; label: string; value: string }>>()
  const assignedTables = new Map<string, Array<{ field: NonNullable<Unit['form']>['fields'][number]; rawRows: unknown }>>()

  const explicitUnit = ctx.unitArg.trim()
  if (explicitUnit !== '') {
    const ru = resolveUnitInBoard(ctx.board, explicitUnit)
    if (!ru.ok) return { ok: false, action, error: ru.error, unitCandidates: ru.candidates }
    const targetNode = ru.unit
    if (targetNode.form == null || !Array.isArray(targetNode.form.fields) || targetNode.form.fields.length === 0) {
      return { ok: false, action, project: ctx.projectDir, name: ctx.projectName, error: `节点「${targetNode.title}（${targetNode.id}）」不是可填写的表单节点` }
    }

    for (const [rawKey, rawVal] of fieldEntries) {
      const kClean = rawKey.trim()
      const hit = findScalarIn(targetNode, kClean)
      if (hit == null) {
        if (findTableIn(targetNode, kClean) != null) {
          return {
            ok: false,
            action,
            project: ctx.projectDir,
            name: ctx.projectName,
            unitId: targetNode.id,
            error: `「${kClean}」是动态表格字段，请通过 tables 参数传入行数组，勿放入 fields`,
          }
        }
        const otherOwner = allFormNodes.find((n) => n.id !== targetNode.id && findScalarIn(n, kClean) != null)
        if (otherOwner != null) {
          return {
            ok: false,
            action,
            project: ctx.projectDir,
            name: ctx.projectName,
            unitId: targetNode.id,
            error: `字段「${kClean}」不属于表单「${targetNode.title}（${targetNode.id}）」，它属于表单「${otherOwner.title}（${otherOwner.id}）」；请省略 unit 由系统自动分派多张表单，或指定 unit="${otherOwner.id}"`,
          }
        }
        const otherTableOwner = allFormNodes.find((n) => n.id !== targetNode.id && findTableIn(n, kClean) != null)
        if (otherTableOwner != null) {
          return {
            ok: false,
            action,
            project: ctx.projectDir,
            name: ctx.projectName,
            unitId: targetNode.id,
            error: `「${kClean}」是表单「${otherTableOwner.title}（${otherTableOwner.id}）」的动态表格字段，请改用 tables 参数并省略 unit 或指定 unit="${otherTableOwner.id}"`,
          }
        }
        const avail = strippedFormOf(targetNode).fields.filter((f) => f.type !== 'table').map((f) => `${f.label}(${f.key})`).join('、') || '（无标量字段）'
        return {
          ok: false,
          action,
          project: ctx.projectDir,
          name: ctx.projectName,
          unitId: targetNode.id,
          error: `表单「${targetNode.title}（${targetNode.id}）」不存在标量字段「${kClean}」；可用字段：${avail}`,
        }
      }
      const list = assignedFields.get(targetNode.id) ?? []
      list.push({ key: hit.key, label: hit.label, value: String(rawVal ?? '').trim().slice(0, 20_000) })
      assignedFields.set(targetNode.id, list)
    }

    for (const [rawTableKey, rawRows] of tableEntries) {
      const tkClean = rawTableKey.trim()
      const hit = findTableIn(targetNode, tkClean)
      if (hit == null) {
        const otherOwner = allFormNodes.find((n) => n.id !== targetNode.id && findTableIn(n, tkClean) != null)
        if (otherOwner != null) {
          return {
            ok: false,
            action,
            project: ctx.projectDir,
            name: ctx.projectName,
            unitId: targetNode.id,
            error: `动态表格「${tkClean}」不属于表单「${targetNode.title}（${targetNode.id}）」，它属于表单「${otherOwner.title}（${otherOwner.id}）」；请省略 unit 由系统自动分派多张表单，或指定 unit="${otherOwner.id}"`,
          }
        }
        const avail = strippedFormOf(targetNode).fields.filter((f) => f.type === 'table').map((f) => `${f.label}(${f.key})`).join('、') || '（当前表单不含动态表格字段）'
        return {
          ok: false,
          action,
          project: ctx.projectDir,
          name: ctx.projectName,
          unitId: targetNode.id,
          error: `未找到名为「${tkClean}」的动态表格字段；可用动态表格：${avail}`,
        }
      }
      const list = assignedTables.get(targetNode.id) ?? []
      list.push({ field: hit, rawRows })
      assignedTables.set(targetNode.id, list)
    }
  } else {
    // 智能自动路由：按字段/动态表格定义精准分派至各自所属表单，拒绝任何未知键
    const unknownFields: string[] = []
    const unknownTables: string[] = []

    for (const [rawKey, rawVal] of fieldEntries) {
      const kClean = rawKey.trim()
      let owner: Unit | undefined
      let hit: NonNullable<Unit['form']>['fields'][number] | undefined
      // 优先全项目精确 key 匹配，其次按中文 label 匹配
      for (const fn of allFormNodes) {
        const f = strippedFormOf(fn).fields.find((item) => item.type !== 'table' && item.key === kClean)
        if (f != null) { owner = fn; hit = f; break }
      }
      if (owner == null) {
        for (const fn of allFormNodes) {
          const f = strippedFormOf(fn).fields.find((item) => item.type !== 'table' && item.label === kClean)
          if (f != null) { owner = fn; hit = f; break }
        }
      }
      if (owner == null || hit == null) {
        const tblOwner = allFormNodes.find((fn) => findTableIn(fn, kClean) != null)
        if (tblOwner != null) {
          return {
            ok: false,
            action,
            project: ctx.projectDir,
            name: ctx.projectName,
            error: `「${kClean}」是表单「${tblOwner.title}（${tblOwner.id}）」的动态表格字段，请通过 tables 参数传入行数组，勿放入 fields`,
          }
        }
        unknownFields.push(kClean)
        continue
      }
      const list = assignedFields.get(owner.id) ?? []
      list.push({ key: hit.key, label: hit.label, value: String(rawVal ?? '').trim().slice(0, 20_000) })
      assignedFields.set(owner.id, list)
    }

    for (const [rawTableKey, rawRows] of tableEntries) {
      const tkClean = rawTableKey.trim()
      let owner: Unit | undefined
      let hit: NonNullable<Unit['form']>['fields'][number] | undefined
      for (const fn of allFormNodes) {
        const f = fn.form!.fields.find((item) => item.type === 'table' && item.key === tkClean)
        if (f != null) { owner = fn; hit = f; break }
      }
      if (owner == null) {
        for (const fn of allFormNodes) {
          const f = fn.form!.fields.find((item) => item.type === 'table' && item.label === tkClean)
          if (f != null) { owner = fn; hit = f; break }
        }
      }
      if (owner == null || hit == null) {
        unknownTables.push(tkClean)
        continue
      }
      const list = assignedTables.get(owner.id) ?? []
      list.push({ field: hit, rawRows })
      assignedTables.set(owner.id, list)
    }

    if (unknownFields.length > 0 || unknownTables.length > 0) {
      const errs: string[] = []
      if (unknownFields.length > 0) errs.push(`未知标量字段：${unknownFields.join('、')}`)
      if (unknownTables.length > 0) errs.push(`未知动态表格：${unknownTables.join('、')}`)
      return {
        ok: false,
        action,
        project: ctx.projectDir,
        name: ctx.projectName,
        error: `${errs.join('；')}。请核对项目各前置表单可用定义：${formatFormsSchemaCatalog(allFormNodes)}`,
      }
    }
  }

  // 构建各受影响表单的合并计划并严格校验动态表格行结构
  const plans: FormFillPlan[] = []
  for (const fn of allFormNodes) {
    const fList = assignedFields.get(fn.id) ?? []
    const tList = assignedTables.get(fn.id) ?? []
    if (fList.length === 0 && tList.length === 0) continue

    const form = strippedFormOf(fn)
    const full = readFormFullValues(ctx.projectDir, form, fn.id, formOutputRel(fn))
    const draft = readFormDraft(ctx.projectDir, fn.id)
    const mergedValues: Record<string, string> = { ...full.values, ...(draft?.values ?? {}) }
    delete mergedValues['cover.type']
    const mergedTables: Record<string, Array<Record<string, string>>> = { ...full.tables, ...(draft?.tables ?? {}) }
    const filledLabels: string[] = []

    for (const item of fList) {
      mergedValues[item.key] = item.value
      filledLabels.push(item.label)
    }

    const filledTablesSummary: Array<{ key: string; label: string; rowCount: number }> = []
    for (const { field: matchedTable, rawRows } of tList) {
      const columns = Array.isArray(matchedTable.columns) ? matchedTable.columns : []
      if (columns.length === 0) {
        return {
          ok: false,
          action,
          project: ctx.projectDir,
          name: ctx.projectName,
          unitId: fn.id,
          error: `动态表格「${matchedTable.label}（${matchedTable.key}）」未定义列（columns），无法写入`,
        }
      }
      if (!Array.isArray(rawRows)) {
        return {
          ok: false,
          action,
          project: ctx.projectDir,
          name: ctx.projectName,
          unitId: fn.id,
          error: `动态表格「${matchedTable.label}」的值必须是行对象数组`,
        }
      }
      if (rawRows.length > 500) {
        return {
          ok: false,
          action,
          project: ctx.projectDir,
          name: ctx.projectName,
          unitId: fn.id,
          error: `动态表格「${matchedTable.label}」行数超过上限 500 行（当前 ${rawRows.length} 行）`,
        }
      }
      const colLookup = new Map<string, string>()
      for (const col of columns) {
        colLookup.set(col.key.trim(), col.key)
        if (col.label.trim() !== '') colLookup.set(col.label.trim(), col.key)
      }
      const cleanedRows: Array<Record<string, string>> = []
      for (let ri = 0; ri < rawRows.length; ri += 1) {
        const rawRow = rawRows[ri]
        if (rawRow == null || typeof rawRow !== 'object' || Array.isArray(rawRow)) {
          return {
            ok: false,
            action,
            project: ctx.projectDir,
            name: ctx.projectName,
            unitId: fn.id,
            error: `动态表格「${matchedTable.label}」第 ${ri + 1} 行必须是列键值对象`,
          }
        }
        const cleaned: Record<string, string> = {}
        for (const col of columns) cleaned[col.key] = ''
        for (const [rawColKey, rawColVal] of Object.entries(rawRow as Record<string, unknown>)) {
          const targetColKey = colLookup.get(rawColKey.trim())
          if (targetColKey == null) continue
          cleaned[targetColKey] = rawColVal == null ? '' : String(rawColVal).trim().slice(0, 5_000)
        }
        cleanedRows.push(cleaned)
      }
      mergedTables[matchedTable.key] = cleanedRows
      filledTablesSummary.push({
        key: matchedTable.key,
        label: matchedTable.label,
        rowCount: cleanedRows.length,
      })
    }

    const missingRequiredFields = form.fields
      .filter((f) => {
        if (f.required !== true) return false
        if (f.type === 'table') return (mergedTables[f.key]?.length ?? 0) === 0
        return String(mergedValues[f.key] ?? '').trim() === ''
      })
      .map((f) => f.label)

    plans.push({
      node: fn,
      form,
      mergedValues,
      mergedTables,
      filledLabels,
      filledTablesSummary,
      missingRequiredFields,
    })
  }

  // 按依赖顺序重排（本批内被依赖的表单先落盘，便于 submit=true 时下游表单顺利通过前置闸门）
  const orderedPlans: FormFillPlan[] = []
  const remaining = [...plans]
  const placedIds = new Set<string>()
  const batchIds = new Set(plans.map((p) => p.node.id))
  while (remaining.length > 0) {
    const idx = remaining.findIndex((p) =>
      (p.node.deps ?? []).every((depId) => !batchIds.has(depId) || placedIds.has(depId)),
    )
    const picked = remaining.splice(idx >= 0 ? idx : 0, 1)[0]
    placedIds.add(picked.node.id)
    orderedPlans.push(picked)
  }

  const allFilledLabels = orderedPlans.flatMap((p) => p.filledLabels)
  const allFilledTables = orderedPlans.flatMap((p) => p.filledTablesSummary)
  const allMissingRequired = orderedPlans.flatMap((p) =>
    orderedPlans.length > 1
      ? p.missingRequiredFields.map((label) => `${p.node.title}:${label}`)
      : p.missingRequiredFields,
  )
  const primaryUnitId = orderedPlans[0].node.id
  const wantSubmit = ctx.submit === true

  const formUnitKey = orderedPlans.map((p) => p.node.id).sort().join(',') || '*'
  const fillGuard = checkLibraryConfirmGuard(
    ctx.exec,
    'project:fill_form',
    {
      projectDir: ctx.projectDir,
      submit: wantSubmit,
      forms: orderedPlans.map((p) => ({
        unitId: p.node.id,
        mergedValues: p.mergedValues,
        mergedTables: p.mergedTables,
      })),
    },
    ctx.confirmed,
    ctx.confirmToken,
    buildConfirmTargetKey('fill_form', ctx.projectDir, formUnitKey),
  )

  const summaryParts: string[] = []
  if (allFilledLabels.length > 0) summaryParts.push(`${allFilledLabels.length} 个标量字段`)
  if (allFilledTables.length > 0) {
    summaryParts.push(allFilledTables.map((t) => `${t.label}：${t.rowCount} 行`).join('、'))
  }
  const summaryJoined = summaryParts.join(' + ')

  if (!fillGuard.ok) {
    const { previewWarnings, submittableCount } = wantSubmit
      ? evaluateFormSubmitPreview(ctx.board, orderedPlans)
      : { previewWarnings: [] as string[], submittableCount: 0 }
    const confirmDetails: string[] = [`项目：${ctx.projectName}`]
    if (orderedPlans.length === 1) {
      const p = orderedPlans[0]
      confirmDetails.push(`表单节点：${p.node.title}（${p.node.id}）`)
      if (p.filledLabels.length > 0) {
        confirmDetails.push(`标量字段（${p.filledLabels.length} 项）：${p.filledLabels.slice(0, 12).join('、')}${p.filledLabels.length > 12 ? ' 等' : ''}`)
      }
      for (const t of p.filledTablesSummary) {
        confirmDetails.push(`动态表格 · ${t.label}：${t.rowCount} 行`)
      }
      if (p.missingRequiredFields.length > 0) {
        confirmDetails.push(`剩余未填必填项：${p.missingRequiredFields.join('、')}`)
      }
    } else {
      confirmDetails.push(`涉及表单（共 ${orderedPlans.length} 张，自动分派）：`)
      for (const p of orderedPlans) {
        const sub: string[] = []
        if (p.filledLabels.length > 0) {
          sub.push(`标量 ${p.filledLabels.length} 项（${p.filledLabels.slice(0, 6).join('、')}${p.filledLabels.length > 6 ? ' 等' : ''}）`)
        }
        for (const t of p.filledTablesSummary) {
          sub.push(`动态表格 ${t.label}：${t.rowCount} 行`)
        }
        const missPart = p.missingRequiredFields.length > 0 ? `；缺必填：${p.missingRequiredFields.join('、')}` : ''
        confirmDetails.push(`【${p.node.title}（${p.node.id}）】${sub.join(' + ')}${missPart}`)
      }
    }
    for (const w of previewWarnings) {
      confirmDetails.push(`预警：${w}`)
    }
    confirmDetails.push(
      wantSubmit
        ? (previewWarnings.length > 0
          ? '说明：因存在前置依赖未完成或字段校验未通过项，对应表单本次确认将先保存为草稿，待条件满足后再正式提交'
          : '说明：确认后将写入并正式提交表单产出 _源/*.md（若某表必填项未齐或前置未完成，将自动退回保存为草稿）')
        : '说明：仅写入表单草稿，未提及的已有字段与动态表格均原样保留、不自动锁定确认',
    )

    const targetDesc = orderedPlans.length === 1
      ? `表单「${orderedPlans[0].node.title}」`
      : `${orderedPlans.length} 张前置表单（${orderedPlans.map((p) => p.node.title).join('、')}）`
    const modeDesc = wantSubmit
      ? (previewWarnings.length > 0 && submittableCount === 0
        ? '（暂不满足提交条件，本次确认将先保存为草稿）'
        : '并正式提交确认')
      : '草稿（不清空其他字段/表格、不自动锁定确认）'
    const warningTail = previewWarnings.length > 0 ? `；预警：${previewWarnings.join('；')}` : ''
    const preview = `将把 ${summaryJoined} 写入项目《${ctx.projectName}》${targetDesc}${modeDesc}${warningTail}${confirmBlockSuffix(fillGuard)}`
    const confirmSummary = orderedPlans.length === 1
      ? `${wantSubmit && submittableCount > 0 ? '写入并提交' : '写入'}表单「${orderedPlans[0].node.title}」${wantSubmit && submittableCount > 0 ? '' : '草稿'}（${summaryJoined}）`.slice(0, 80)
      : `${wantSubmit && submittableCount > 0 ? '批量填报并提交' : '批量写入'} ${orderedPlans.length} 张表单（${summaryJoined}）`.slice(0, 80)

    return {
      ok: true,
      action,
      needsConfirmation: true,
      confirmToken: fillGuard.confirmToken,
      project: ctx.projectDir,
      name: ctx.projectName,
      unitId: primaryUnitId,
      filledFields: allFilledLabels,
      ...(allFilledTables.length > 0 ? { filledTables: allFilledTables } : {}),
      missingRequiredFields: allMissingRequired,
      ...(previewWarnings.length > 0 ? { warnings: previewWarnings } : {}),
      filledForms: orderedPlans.map((p) => ({
        unitId: p.node.id,
        title: p.node.title,
        submitted: false,
        filledFields: p.filledLabels,
        filledTables: p.filledTablesSummary,
        missingRequiredFields: p.missingRequiredFields,
      })),
      preview,
      uiAction: {
        kind: 'confirm_action',
        label: wantSubmit && submittableCount > 0 ? '确认写入并提交表单' : '确认写入草稿',
        confirmToken: fillGuard.confirmToken,
        confirmSummary,
        confirmDetails,
        confirmPreview: preview.slice(0, 160),
        confirmStatus: 'pending',
      },
    }
  }

  // 确认落盘：写草稿或正式提交表单产出 `_源/*.md`
  const warnings: string[] = []
  const submittedFormUnits: string[] = []
  const changedFormDiffs: Array<{ unitId: string; title: string; fromVersion: number; toVersion: number }> = []
  const filledFormsOut: FilledFormResult[] = []

  await withLock(ctx.projectDir, () => {
    const loaded = load(ctx.projectDir)
    const liveBoard = loaded.board
    const liveById = new Map(liveBoard.nodes.map((n) => [n.id, n]))
    const at = new Date().toISOString()
    let boardDirty = false
    const submittedEventPayloads: Array<{ id: string; keys: string[]; path: string; outputVersion?: number }> = []

    const writeDraftFor = (p: FormFillPlan): void => {
      const dFile = formDraftFile(ctx.projectDir, p.node.id)
      mkdirSync(dirname(dFile), { recursive: true })
      writeFileAtomic(dFile, JSON.stringify({
        at,
        values: p.mergedValues,
        ...(Object.keys(p.mergedTables).length > 0 ? { tables: p.mergedTables } : {}),
      }, null, 2), 'utf8')
    }

    for (const p of orderedPlans) {
      const liveNode = liveById.get(p.node.id)
      let submitted = false

      if (wantSubmit && liveNode != null && liveNode.form != null) {
        // 1) 前置依赖闸门校验
        const blocked = (liveNode.deps ?? [])
          .map((depId) => {
            const d = liveById.get(depId)
            if (d == null) return `${depId}（依赖不存在）`
            if (d.status === 'done' || d.status === 'canceled') return ''
            return `${d.title}（${d.id}，${displayStage(d)}）`
          })
          .filter((x) => x !== '')

        const effectiveForm = stripDeprecatedCoverField(liveNode.form)
        const check = validateFormValues(effectiveForm, p.mergedValues, p.mergedTables)

        if (blocked.length > 0) {
          writeDraftFor(p)
          warnings.push(`表单「${liveNode.title}」前置依赖未完成（${blocked.join('、')}），无法正式提交，已自动退回保存为草稿`)
        } else if (!check.ok) {
          writeDraftFor(p)
          warnings.push(`表单「${liveNode.title}」校验未通过（${check.issues.map((x) => x.error).join('；')}），已自动退回保存为草稿`)
        } else {
          // 正式提交落盘：与 POST /unit/form 保持同一双态落盘与版本归档口径
          const outRel = formOutputRel(liveNode)
          const abs = formOutputAbs(ctx.projectDir, liveNode)
          const fvFile = formValuesFile(ctx.projectDir, liveNode.id)
          let prevFormBuf: Buffer | null = null
          try {
            if (existsSync(fvFile) && statSync(fvFile).isFile()) prevFormBuf = readFileSync(fvFile)
          } catch { prevFormBuf = null }

          const hadArtifactBefore = existsSync(abs)
          liveNode.output = outRel
          if (hadArtifactBefore && listVersions(ctx.projectDir, liveNode.id).versions.length === 0) {
            ensureFirstVersion(ctx.projectDir, liveNode)
          }
          const beforeVerList = listVersions(ctx.projectDir, liveNode.id)
          const prevVer = beforeVerList.versions.length > 0
            ? beforeVerList.versions[beforeVerList.versions.length - 1].n
            : (liveNode.outputVersion?.n ?? 0)
          const prevStored = readStoredFormData(ctx.projectDir, liveNode.id)
          writeStoredFormData(ctx.projectDir, liveNode.id, { at, values: check.values, tables: check.tables })
          mkdirSync(dirname(abs), { recursive: true })
          writeFileSyncRetry(abs, renderInfoList({
            form: effectiveForm,
            values: check.values,
            tables: check.tables,
            unitId: liveNode.id,
            unitTitle: liveNode.title,
            at,
          }), 'utf8')
          try { rmSync(formDraftFile(ctx.projectDir, liveNode.id), { force: true }) } catch { /* ignore */ }

          let nextFormBuf: Buffer | null = null
          try {
            if (existsSync(fvFile) && statSync(fvFile).isFile()) nextFormBuf = readFileSync(fvFile)
          } catch { nextFormBuf = null }

          const arch = archiveVersion(ctx.projectDir, liveNode, 'ai', 0, {
            clearConfirm: false,
            force: prevStored == null || !hadArtifactBefore || true,
            now: at,
            ...(nextFormBuf != null && nextFormBuf.length > 0 ? { formChange: { prevBuf: prevFormBuf, nextBuf: nextFormBuf } } : {}),
          })
          if (arch.ok && !arch.unchanged) {
            appendEvent(ctx.projectDir, {
              kind: 'unit_version',
              id: liveNode.id,
              n: arch.n,
              outcome: 'ai',
              via: 'host-tool',
            })
            if (prevVer >= 1 && arch.n > prevVer) {
              changedFormDiffs.push({
                unitId: liveNode.id,
                title: liveNode.title,
                fromVersion: prevVer,
                toVersion: arch.n,
              })
            }
          }

          liveNode.answer = summaryOf(effectiveForm, check.values, check.tables)
          liveNode.output = outRel
          liveNode.status = 'done'
          liveNode.confirmed = true
          if (arch.ok) liveNode.confirmedVersion = arch.n
          liveNode.reconfirm = 'none'
          liveNode.waitsHuman = false
          delete liveNode.phase
          const ev = (Array.isArray(liveNode.evidence) ? liveNode.evidence : []) as unknown[]
          liveNode.evidence = [
            ...ev.filter((x) => !(typeof x === 'object' && x !== null && (x as { check?: unknown }).check === 'form')),
            { check: 'form', path: outRel, ok: true, at },
          ]
          liveNode.updatedAt = at
          boardDirty = true
          submitted = true
          submittedFormUnits.push(liveNode.id)
          submittedEventPayloads.push({
            id: liveNode.id,
            keys: effectiveForm.fields.map((f) => f.key),
            path: outRel,
            ...(arch.ok ? { outputVersion: arch.n } : {}),
          })
        }
      } else {
        writeDraftFor(p)
      }

      filledFormsOut.push({
        unitId: p.node.id,
        title: p.node.title,
        submitted,
        filledFields: p.filledLabels,
        filledTables: p.filledTablesSummary,
        missingRequiredFields: p.missingRequiredFields,
      })
    }

    if (boardDirty) {
      const saved = save(ctx.projectDir, liveBoard, { actor: 'chat:tool-fill-form' })
      for (const ep of submittedEventPayloads) {
        appendEvent(ctx.projectDir, {
          kind: 'unit_form',
          id: ep.id,
          keys: ep.keys,
          path: ep.path,
          version: saved.version,
          ...(ep.outputVersion != null ? { outputVersion: ep.outputVersion } : {}),
        })
      }
    }
  })

  invalidateStateSnapshot(ctx.projectDir)
  for (const p of orderedPlans) {
    emitImEvent(ctx.projectDir, { type: 'thread_updated', threadId: 'unit:' + p.node.id, unitId: p.node.id })
  }
  try { ctx.deps.cloudDaemon?.notifyLocalProjectWrite(ctx.projectDir) } catch { /* ignore */ }

  const targetDesc = orderedPlans.length === 1
    ? `表单「${orderedPlans[0].node.title}」`
    : `${orderedPlans.length} 张前置表单（${orderedPlans.map((p) => p.node.title).join('、')}）`
  const warningReason = warnings.length > 0 ? `（原因：${warnings.join('；')}）` : ''
  const preview = submittedFormUnits.length === orderedPlans.length && wantSubmit
    ? `已将 ${summaryJoined} 写入并正式提交确认 ${targetDesc}（已生成 _源/*.md，下游写手与固定模板立即可读）`
    : submittedFormUnits.length > 0
      ? `已写入 ${targetDesc}（其中 ${submittedFormUnits.length} 张已正式提交确认，其余已暂存草稿）${warningReason}`
      : warnings.length > 0
        ? `已将 ${summaryJoined} 写入${targetDesc}草稿${warningReason}`
        : `已将 ${summaryJoined} 写入${targetDesc}草稿（尚未锁定确认，可继续核对修改）`

  const formUiAction: ChatUiAction = changedFormDiffs.length >= 1
    ? (() => {
      const first = changedFormDiffs[0]
      return {
        kind: 'open_unit',
        openDiff: true,
        project: ctx.projectDir,
        name: ctx.projectName,
        unitId: first.unitId,
        fromVersion: first.fromVersion,
        toVersion: first.toVersion,
        ...(changedFormDiffs.length >= 2
          ? {
            changedUnits: changedFormDiffs.slice(0, 60).map((x) => ({
              unitId: x.unitId,
              fromVersion: x.fromVersion,
              toVersion: x.toVersion,
            })),
          }
          : {}),
        label: changedFormDiffs.length >= 2
          ? `查看本次 ${changedFormDiffs.length} 节修改的版本对比 →`
          : `查看「${first.title}」版本对比（v${first.fromVersion} → v${first.toVersion}）→`,
      }
    })()
    : {
      kind: 'open_project',
      label: `查看项目「${ctx.projectName}」表单`,
      project: ctx.projectDir,
      name: ctx.projectName,
    }

  return {
    ok: true,
    action,
    needsConfirmation: false,
    project: ctx.projectDir,
    name: ctx.projectName,
    unitId: primaryUnitId,
    filledFields: allFilledLabels,
    ...(allFilledTables.length > 0 ? { filledTables: allFilledTables } : {}),
    missingRequiredFields: allMissingRequired,
    ...(submittedFormUnits.length > 0 ? { submittedFormUnits } : {}),
    filledForms: filledFormsOut,
    ...(warnings.length > 0 ? { warnings } : {}),
    preview,
    uiAction: formUiAction,
  }
}

/**
 * 处理 `solution_project_action(action="extract_pdf_images")`：
 * 将白名单扫描件 PDF 附件按页提取为标准 PNG/JPG 并确定性落盘至项目 `_源/媒体/`；
 * 可选指定 `unit` 一步写入/追加至目标节点正文并归档新版本（与工作台 `POST /unit/editor-pdf-images` 同源复用 `extractPdfImagesToProject`）。
 */
export async function handleExtractPdfImagesAction(ctx: {
  deps: HostToolsDeps
  board: Board
  projectDir: string
  projectName: string
  fileRaw: unknown
  pagesRaw?: unknown
  pageBreakRaw?: unknown
  unitRaw?: unknown
  insertModeRaw?: unknown
  noteRaw?: unknown
  confirmed: boolean
  confirmToken: unknown
  exec: unknown
}): Promise<Record<string, unknown>> {
  const action = 'extract_pdf_images'
  const requested = typeof ctx.fileRaw === 'string' ? ctx.fileRaw.trim() : ''
  if (requested === '') {
    return {
      ok: false,
      action,
      project: ctx.projectDir,
      name: ctx.projectName,
      error: 'extract_pdf_images 需要提供非空的 file 参数（PDF 附件文件名或相对路径）',
    }
  }

  const cand = resolveMaterialCandidates(ctx.deps, [requested], ctx.projectDir, agentCwdOf(ctx.exec))
  if (!cand.ok || cand.items.length === 0) {
    return {
      ok: false,
      action,
      project: ctx.projectDir,
      name: ctx.projectName,
      error: !cand.ok ? cand.error : `未找到可访问的 PDF 附件「${requested}」`,
    }
  }
  const pdfItem = cand.items[0]
  if (!/\.pdf$/i.test(pdfItem.name) && !/\.pdf$/i.test(pdfItem.abs)) {
    return {
      ok: false,
      action,
      project: ctx.projectDir,
      name: ctx.projectName,
      error: `extract_pdf_images 仅支持 .pdf 文件（当前文件：${pdfItem.name}）`,
    }
  }

  let pages: number[] | undefined
  if (Array.isArray(ctx.pagesRaw) && ctx.pagesRaw.length > 0) {
    const uniq = new Set<number>()
    for (const raw of ctx.pagesRaw) {
      const n = Math.floor(Number(raw))
      if (!Number.isFinite(n) || n < 1) {
        return {
          ok: false,
          action,
          project: ctx.projectDir,
          name: ctx.projectName,
          error: `pages 参数包含非法页码：${String(raw)}（须为 1 起始正整数）`,
        }
      }
      uniq.add(n)
    }
    pages = [...uniq].sort((a, b) => a - b)
  }

  const pageBreak = ctx.pageBreakRaw !== false
  const insertModeRaw = typeof ctx.insertModeRaw === 'string' ? ctx.insertModeRaw.trim() : ''
  if (insertModeRaw !== '' && insertModeRaw !== 'append' && insertModeRaw !== 'replace') {
    return {
      ok: false,
      action,
      project: ctx.projectDir,
      name: ctx.projectName,
      error: `insertMode 仅支持 append 或 replace（当前：${insertModeRaw}）`,
    }
  }
  const insertMode: 'append' | 'replace' = insertModeRaw === 'replace' ? 'replace' : 'append'

  const unitQuery = typeof ctx.unitRaw === 'string' ? ctx.unitRaw.trim() : ''
  let targetUnit: Unit | null = null
  if (unitQuery !== '') {
    const ru = resolveUnitInBoard(ctx.board, unitQuery)
    if (!ru.ok) {
      return {
        ok: false,
        action,
        project: ctx.projectDir,
        name: ctx.projectName,
        error: `目标节点「${unitQuery}」无法匹配：${ru.error}`,
        unitCandidates: ru.candidates,
      }
    }
    const u = ru.unit
    if (u.type !== 'task' || u.status === 'canceled') {
      return {
        ok: false,
        action,
        project: ctx.projectDir,
        name: ctx.projectName,
        error: `目标节点「${u.title}（${u.id}）」不是可编辑的任务节点`,
      }
    }
    if (isFormUnit(u)) {
      return {
        ok: false,
        action,
        project: ctx.projectDir,
        name: ctx.projectName,
        error: `目标节点「${u.title}（${u.id}）」是表单节点，不能直接嵌入图片正文`,
      }
    }
    if (u.status === 'doing') {
      return {
        ok: false,
        action,
        project: ctx.projectDir,
        name: ctx.projectName,
        error: `目标节点「${u.title}（${u.id}）」正在生成中，请待生成结束后再嵌入图片`,
      }
    }
    if (!isSafeVersionId(u.id) || outputAbs(ctx.projectDir, u.output ?? '') === '') {
      return {
        ok: false,
        action,
        project: ctx.projectDir,
        name: ctx.projectName,
        error: `目标节点「${u.title}（${u.id}）」缺少合法正文产物路径`,
      }
    }
    targetUnit = u
  }

  let pdfBuf: Buffer
  try {
    pdfBuf = readFileSync(pdfItem.abs)
  } catch (e) {
    return {
      ok: false,
      action,
      project: ctx.projectDir,
      name: ctx.projectName,
      error: `读取 PDF 附件失败：${e instanceof Error ? e.message : String(e)}`,
    }
  }

  const dryPlan = extractPdfImagesToProject({
    projectDir: ctx.projectDir,
    pdfBuffer: pdfBuf,
    sourceName: pdfItem.name,
    pages,
    pageBreakBetweenPages: pageBreak,
    dryRun: true,
  })
  if (!dryPlan.ok) {
    return {
      ok: false,
      action,
      project: ctx.projectDir,
      name: ctx.projectName,
      error: `${dryPlan.error}。请直接向用户说明限制并请用户提供 PNG/JPG 截图，严禁尝试通过 test_unit_script 或 solution_edit_svg 手动解码 PDF 二进制流。`,
    }
  }

  const plannedImages = dryPlan.saved.map((img) => ({
    page: img.page,
    relPath: img.relPath,
    ext: img.ext,
    widthPx: img.widthPx,
    heightPx: img.heightPx,
    rotate: img.rotate,
    bytes: img.bytes,
    reused: img.reused,
  }))

  const guard = checkLibraryConfirmGuard(
    ctx.exec,
    'project:extract_pdf_images',
    {
      projectDir: ctx.projectDir,
      file: pdfItem.name,
      pages: pages ?? null,
      pageBreak,
      unitId: targetUnit?.id ?? null,
      insertMode: targetUnit != null ? insertMode : null,
      relPaths: plannedImages.map((x) => x.relPath),
    },
    ctx.confirmed,
    ctx.confirmToken,
    buildConfirmTargetKey('extract_pdf_images', ctx.projectDir, pdfItem.name, targetUnit?.id ?? '*'),
  )

  if (!guard.ok) {
    const unitDesc = targetUnit != null
      ? `并${insertMode === 'replace' ? '替换写入' : '追加嵌入'}节点「${targetUnit.title}（${targetUnit.id}）」正文`
      : '（落盘后可在同轮 add_unit 或 solution_edit_unit 中直接引用返回的图片路径与 Markdown；若目标父章下已有同级子章，新建附件小节优先用 add_unit(nodeType="module", title="...", children=[{ title: "同名", content }])，或由 add_unit 自动按「标题与内容节点分离」规范补齐同名标题子章）'
    const preview = `将从 PDF「${pdfItem.name}」（共 ${dryPlan.pageCount} 页）提取 ${plannedImages.length} 张页面图片落盘至 _源/媒体/${unitDesc}${confirmBlockSuffix(guard)}`
    const confirmDetails = [
      `项目：${ctx.projectName}`,
      `来源 PDF：${pdfItem.name}（共 ${dryPlan.pageCount} 页）`,
      `提取数量：${plannedImages.length} 张标准图片（落盘至 _源/媒体/）`,
      ...(targetUnit != null ? [`同步写入节点：${targetUnit.title}（${targetUnit.id}，模式：${insertMode === 'replace' ? '整篇替换' : '末尾追加'}）`] : []),
      ...plannedImages.slice(0, 12).map((img, i) => `${i + 1}. 第 ${img.page} 页 → ${img.relPath}（${img.widthPx}×${img.heightPx} px，${Math.max(1, Math.round(img.bytes / 1024))} KB${img.reused ? '，已存在复用' : ''}）`),
      ...(plannedImages.length > 12 ? [`… 其余 ${plannedImages.length - 12} 张已省略`] : []),
    ]
    return {
      ok: true,
      action,
      needsConfirmation: true,
      confirmToken: guard.confirmToken,
      project: ctx.projectDir,
      name: ctx.projectName,
      ...(targetUnit != null ? { unitId: targetUnit.id } : {}),
      pageCount: dryPlan.pageCount,
      extractedImages: plannedImages,
      extractedMarkdown: dryPlan.markdown,
      ...(dryPlan.warnings.length > 0 ? { warnings: dryPlan.warnings } : {}),
      preview,
      uiAction: {
        kind: 'confirm_action',
        label: targetUnit != null ? '确认提取 PDF 图片并写入节点' : '确认提取 PDF 页面图片',
        confirmToken: guard.confirmToken,
        confirmSummary: (targetUnit != null
          ? `提取 ${plannedImages.length} 页 PDF 图片并写入「${targetUnit.title}」`
          : `提取 PDF「${pdfItem.name}」的 ${plannedImages.length} 张页面图片`
        ).slice(0, 80),
        confirmDetails,
        confirmPreview: preview.slice(0, 160),
        confirmStatus: 'pending',
      },
    }
  }

  const versionNote = (typeof ctx.noteRaw === 'string' && ctx.noteRaw.trim() !== ''
    ? ctx.noteRaw.trim()
    : `从 PDF 提取 ${plannedImages.length} 张页面图片`).slice(0, 120)

  const committed = await withLock(ctx.projectDir, () => {
    const execPlan = extractPdfImagesToProject({
      projectDir: ctx.projectDir,
      pdfBuffer: pdfBuf,
      sourceName: pdfItem.name,
      pages,
      pageBreakBetweenPages: pageBreak,
      dryRun: false,
    })
    if (!execPlan.ok) return execPlan

    let updatedUnit: { id: string; title: string; fromVersion: number; toVersion: number } | null = null
    if (targetUnit != null) {
      const loaded = load(ctx.projectDir)
      if (loaded.errors.length > 0) {
        return { ok: false as const, error: '项目板校验未通过，无法写入节点正文' }
      }
      const liveNode = loaded.board.nodes.find((n) => n.id === targetUnit!.id)
      if (liveNode == null || liveNode.type !== 'task' || liveNode.status === 'canceled') {
        return { ok: false as const, error: `目标节点「${targetUnit.title}（${targetUnit.id}）」已不存在或已取消` }
      }
      if (liveNode.status === 'doing') {
        return { ok: false as const, error: `目标节点「${liveNode.title}（${liveNode.id}）」正在生成中，拒绝并发写入` }
      }
      const outAbs = outputAbs(ctx.projectDir, liveNode.output ?? '')
      if (outAbs === '') {
        return { ok: false as const, error: `目标节点「${liveNode.title}」产物路径非法` }
      }
      const hadPrev = existsSync(outAbs)
      const prevText = hadPrev ? readFileSync(outAbs, 'utf8') : ''
      if (hadPrev && prevText.length > 0) {
        try { ensureFirstVersion(ctx.projectDir, liveNode) } catch { /* ignore */ }
      }
      const prevVers = listVersions(ctx.projectDir, liveNode.id).versions
      const fromVersion = prevVers.length > 0 ? prevVers[prevVers.length - 1].n : 0
      const nextText = insertMode === 'replace' || prevText.trim() === ''
        ? execPlan.markdown
        : `${prevText.trimEnd()}\n\n${execPlan.markdown}`
      mkdirSync(dirname(outAbs), { recursive: true })
      writeFileAtomic(outAbs, nextText, 'utf8')
      const arch = archiveVersion(ctx.projectDir, liveNode, 'ai', liveNode.attempts ?? 0, { note: versionNote })
      if (!arch.ok) {
        return { ok: false as const, error: '归档节点版本失败：' + String(arch.error) }
      }
      const at = new Date().toISOString()
      const wasConfirmed = liveNode.confirmed === true
      const statusChanged = liveNode.status === 'planned' || liveNode.status === 'blocked'
      if (statusChanged) {
        liveNode.status = 'done'
        liveNode.phase = undefined
        liveNode.owner = null
        liveNode.lease = null
        liveNode.lastReject = null
        liveNode.evidence = Array.isArray(liveNode.evidence) ? liveNode.evidence : []
        liveNode.evidence.push({ check: 'file', path: liveNode.output ?? '', ok: true, at, note: `ai · ${Buffer.byteLength(nextText, 'utf8')}B` })
      }
      liveNode.confirmed = false
      if (wasConfirmed) liveNode.reconfirm = 'content'
      liveNode.updatedAt = at
      save(ctx.projectDir, loaded.board, { actor: 'solution:extract_pdf_images' })
      appendEvent(ctx.projectDir, {
        kind: 'unit_version',
        id: liveNode.id,
        n: arch.n,
        outcome: 'ai',
        unchanged: arch.unchanged,
        via: 'extract_pdf_images',
      })
      updatedUnit = { id: liveNode.id, title: liveNode.title, fromVersion, toVersion: arch.n }
    }

    appendEvent(ctx.projectDir, {
      kind: 'extract_pdf_images',
      file: pdfItem.name,
      count: execPlan.saved.length,
      rels: execPlan.saved.map((x) => x.relPath),
      ...(updatedUnit != null ? { unitId: updatedUnit.id } : {}),
    })
    return { ok: true as const, plan: execPlan, updatedUnit }
  })

  if (!committed.ok) {
    return {
      ok: false,
      action,
      project: ctx.projectDir,
      name: ctx.projectName,
      error: committed.error,
    }
  }

  if (committed.updatedUnit != null) {
    invalidateStateSnapshot(ctx.projectDir)
    emitImEvent(ctx.projectDir, { type: 'thread_updated', threadId: 'unit:' + committed.updatedUnit.id, unitId: committed.updatedUnit.id })
  }
  try { ctx.deps.cloudDaemon?.notifyLocalProjectWrite(ctx.projectDir) } catch { /* ignore */ }

  const outImages = committed.plan.saved.map((img) => ({
    page: img.page,
    relPath: img.relPath,
    ext: img.ext,
    widthPx: img.widthPx,
    heightPx: img.heightPx,
    rotate: img.rotate,
    bytes: img.bytes,
    reused: img.reused,
  }))
  const preview = committed.updatedUnit != null
    ? `已从 PDF「${pdfItem.name}」提取 ${outImages.length} 张页面图片落盘至 _源/媒体/，并写入节点「${committed.updatedUnit.title}（${committed.updatedUnit.id}）」（v${committed.updatedUnit.fromVersion} → v${committed.updatedUnit.toVersion}，待确认）`
    : `已从 PDF「${pdfItem.name}」提取 ${outImages.length} 张页面图片落盘至 _源/媒体/，可直接引用返回的相对路径或 Markdown 片段嵌入节点正文（新建附件小节若目标父章下已有同级子章，优先用 add_unit(nodeType="module", title="...", children=[{ title: "同名", content }]) 或由 add_unit 自动补齐同名标题子章）`

  const uiAction: ChatUiAction = committed.updatedUnit != null
    ? {
      kind: 'open_unit',
      openDiff: true,
      project: ctx.projectDir,
      name: ctx.projectName,
      unitId: committed.updatedUnit.id,
      fromVersion: committed.updatedUnit.fromVersion,
      toVersion: committed.updatedUnit.toVersion,
      label: `查看「${committed.updatedUnit.title}」版本对比（v${committed.updatedUnit.fromVersion} → v${committed.updatedUnit.toVersion}）→`,
    }
    : {
      kind: 'open_project',
      label: `打开项目「${ctx.projectName}」`,
      project: ctx.projectDir,
      name: ctx.projectName,
    }

  return {
    ok: true,
    action,
    needsConfirmation: false,
    project: ctx.projectDir,
    name: ctx.projectName,
    ...(committed.updatedUnit != null ? { unitId: committed.updatedUnit.id } : {}),
    pageCount: committed.plan.pageCount,
    extractedImages: outImages,
    extractedMarkdown: committed.plan.markdown,
    ...(committed.plan.warnings.length > 0 ? { warnings: committed.plan.warnings } : {}),
    preview,
    uiAction,
  }
}
