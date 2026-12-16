/**
 * 工作台助手项目内扩展动作（从 project-action-tools.ts 拆出）：
 *  - Word 配套材料读写与按块生成闭环：`read_deliverable` / `edit_deliverable` / `generate_deliverable`；
 *  - 项目内轻量结构调整：`add_unit`（指定章下新增生成类/固定模板节）与 `update_unit_deps`（防成环更新前置依赖）。
 */
import { randomBytes } from 'node:crypto'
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
import { driverWithRunOptions, runScopedSubagent } from '../driver.js'
import { addUnit, applyUnitEdit } from '../edit.js'
import { INSTRUCTION_MAX_BYTES, isSafeInstructionId, writeInstructionText } from '../instruction.js'
import { headingNumbersOf, type HeadingNumbers } from '../outline.js'
import { recordSubagentBillingAsync } from '../routes/shared.js'
import { invalidateStateSnapshot } from '../routes/state.js'
import { resolveBoardScenario } from '../scenario.js'
import { artifactPathOf, isDeliverableNode, type Board, type Unit } from '../schema.js'
import type { ChatUiAction } from '../session-diag.js'
import {
  buildScriptVars,
  extractTemplateVars,
  isSafeTemplateId,
  TEMPLATE_MAX_BYTES,
  writeProjectTemplateText,
} from '../snippet.js'
import { appendEvent, load, save, withLock } from '../store.js'
import { normalizeNodePromptMarkdown } from '../template.js'
import { checkLibraryConfirmGuard, confirmBlockSuffix } from './confirm-guard.js'
import {
  collectModuleTasks,
  headingNumOf,
  hostAssetRootOf,
  inspectFixedTemplateSummary,
  parseQueryNumAndTitle,
  resolveNodeOrModuleInBoard,
  resolveUnitInBoard,
  toUnitCandidate,
  type HostToolsDeps,
  type UnitCandidate,
} from './shared.js'

export type ProjectExtraActionName =
  | 'read_deliverable'
  | 'edit_deliverable'
  | 'generate_deliverable'
  | 'add_unit'
  | 'update_unit_deps'

export interface ProjectExtraActionArgs {
  action: ProjectExtraActionName
  unit?: string
  parent?: string
  title?: string
  prompt?: string
  content?: string
  mode?: 'fixed' | 'generated'
  deps?: string[]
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

function allocNewUnitId(board: Board): string {
  const used = new Set(board.nodes.map((n) => n.id))
  for (let i = 0; i < 256; i += 1) {
    const cand = 'n-' + randomBytes(4).toString('hex')
    if (!used.has(cand)) return cand
  }
  return 'n-' + Date.now().toString(36)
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
        const out = await runScopedSubagent(projectDir, fresh.board, drv, {
          ...r,
          readOnly: r.readOnly ?? true,
        })
        if (deps.usage != null) {
          recordSubagentBillingAsync(
            { stateDir: deps.stateDir, usage: deps.usage },
            {
              childId: out.childId,
              category: 'deliverable',
              project: projectDir,
              projectName: fresh.board.plan?.name || projectName,
              label: (freshUnit.title || freshUnit.id) + ' · ' + r.label,
            },
          )
        }
        return out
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

  // 4) add_unit（在指定章下轻量新增一节，两阶段确认）
  if (action === 'add_unit') {
    const nums = headingNumbersOf(board)
    const modHit = resolveModuleInBoard(board, args.parent ?? '', nums)
    if (!modHit.ok) {
      return { ok: false, action, project: projectDir, name: projectName, error: modHit.error, unitCandidates: modHit.candidates }
    }
    const parentMod = modHit.module
    const title = String(args.title ?? '').trim().slice(0, 120)
    if (title === '') {
      return { ok: false, action, project: projectDir, name: projectName, error: 'add_unit 需要提供非空的节点标题（title）' }
    }
    const mode: 'generated' | 'fixed' = args.mode === 'fixed' ? 'fixed' : (args.mode === undefined || args.mode === 'generated' ? 'generated' : 'generated')
    if (args.mode !== undefined && args.mode !== 'generated' && args.mode !== 'fixed') {
      return { ok: false, action, project: projectDir, name: projectName, error: 'add_unit 的 mode 仅支持 generated 或 fixed' }
    }

    const rawPrompt = typeof args.prompt === 'string' ? args.prompt : ''
    const rawContent = typeof args.content === 'string' ? args.content : ''
    if (mode === 'fixed' && rawPrompt.trim() !== '' && rawContent.trim() === '') {
      return { ok: false, action, project: projectDir, name: projectName, error: '新增固定模板节点（mode="fixed"）时，请通过 content 传入模板正文而非 prompt' }
    }
    if (mode === 'generated' && rawContent.trim() !== '' && rawPrompt.trim() === '') {
      return { ok: false, action, project: projectDir, name: projectName, error: '新增生成类节点（mode="generated"）时，请通过 prompt 传入写作指令而非 content' }
    }

    let normalizedPrompt = ''
    if (mode === 'generated' && rawPrompt.trim() !== '') {
      if (Buffer.byteLength(rawPrompt, 'utf8') > INSTRUCTION_MAX_BYTES) {
        return { ok: false, action, project: projectDir, name: projectName, error: `写作指令超长（上限 ${INSTRUCTION_MAX_BYTES} 字节）` }
      }
      normalizedPrompt = normalizeNodePromptMarkdown(rawPrompt, { ensureDefaultFormat: true })
    }

    let tplSummaryText: string | undefined
    if (mode === 'fixed' && rawContent.trim() !== '') {
      if (Buffer.byteLength(rawContent, 'utf8') > TEMPLATE_MAX_BYTES) {
        return { ok: false, action, project: projectDir, name: projectName, error: `固定模板正文超长（上限 ${TEMPLATE_MAX_BYTES} 字节）` }
      }
      const sc = deps.resolveScenario?.(board) ?? resolveBoardScenario(board, deps.scenarioRoots)
      const dummyUnit: Unit = {
        id: 'n-preview',
        type: 'task',
        parent: parentMod.id,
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
        return { ok: false, action, project: projectDir, name: projectName, error: `固定模板语法错误：${precheck.error}` }
      }
      tplSummaryText = precheck.summaryText
    }

    let resolvedDepIds: string[] = []
    if (Array.isArray(args.deps) && args.deps.length > 0) {
      const dr = resolveUnitDepsList(board, args.deps, false)
      if (!dr.ok) {
        return { ok: false, action, project: projectDir, name: projectName, error: dr.error, unitCandidates: dr.candidates }
      }
      resolvedDepIds = dr.ids
    }

    const cleanedTags = Array.isArray(args.tags)
      ? [...new Set(args.tags.map((t) => String(t ?? '').trim()).filter((t) => t !== ''))].slice(0, 20)
      : []

    // 在板子副本上提前做结构与防成环校验
    const probeBoard = structuredClone(board)
    const probeId = allocNewUnitId(probeBoard)
    const probeRes = addUnit(probeBoard, {
      id: probeId,
      type: 'task',
      parent: parentMod.id,
      title,
      deps: resolvedDepIds,
      mode,
      ...(mode === 'fixed' ? { cmd: 'snippet:' + probeId } : {}),
      ...(cleanedTags.length > 0 ? { tags: cleanedTags } : {}),
    })
    if (probeRes.changed.length === 0) {
      return { ok: false, action, project: projectDir, name: projectName, error: probeRes.skipped[0]?.reason ?? '新增节点预检未通过' }
    }

    const guard = checkLibraryConfirmGuard(
      exec,
      'project:add_unit',
      {
        projectDir,
        parentId: parentMod.id,
        title,
        mode,
        prompt: normalizedPrompt,
        content: mode === 'fixed' ? rawContent : '',
        deps: resolvedDepIds,
        tags: cleanedTags,
      },
      args.confirmed === true,
      args.confirmToken,
    )
    if (!guard.ok) {
      const kindLabel = mode === 'fixed' ? '固定模板节点（fixed）' : '生成类节点（generated）'
      const details: string[] = [
        `项目：${projectName}`,
        `所属章节：${parentMod.title}（${parentMod.id}）`,
        `新节标题：${title}`,
        `节点形态：${kindLabel}`,
      ]
      if (mode === 'generated' && normalizedPrompt !== '') {
        details.push(`写作指令：${normalizedPrompt.length} 字（已自动补齐工作台格式协议）`)
      }
      if (mode === 'fixed' && rawContent.trim() !== '') {
        details.push(`固定模板：${rawContent.trim().length} 字${tplSummaryText ? `（${tplSummaryText}）` : ''}`)
      }
      if (resolvedDepIds.length > 0) {
        details.push(`前置依赖（${resolvedDepIds.length} 项）：${formatDepsSummary(board, resolvedDepIds)}`)
      }
      if (cleanedTags.length > 0) {
        details.push(`标签：${cleanedTags.join('、')}`)
      }
      const preview = `将在项目《${projectName}》章节「${parentMod.title}」下新增${kindLabel}「${title}」${confirmBlockSuffix(guard)}`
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
          label: '确认新增节点',
          confirmToken: guard.confirmToken,
          confirmSummary: `在「${parentMod.title}」下新增节点「${title}」`.slice(0, 80),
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
      const newId = allocNewUnitId(b)
      const sc = deps.resolveScenario?.(b) ?? resolveBoardScenario(b, deps.scenarioRoots)
      let output = artifactPathOf(newId, title, sc?.units.output)
      const usedOutputs = new Set(b.nodes.filter((n) => n.type === 'task').map((n) => (n.output ?? '').trim().replace(/\\/g, '/')))
      if (output === '' || usedOutputs.has(output)) {
        output = `_源/内容源/节/${newId}.md`
      }
      const cmd = mode === 'fixed' ? 'snippet:' + newId.replace(/[^A-Za-z0-9._-]/g, '_') : undefined
      const r = addUnit(b, {
        id: newId,
        type: 'task',
        parent: parentMod.id,
        title,
        deps: resolvedDepIds,
        output,
        mode,
        ...(cmd != null ? { cmd } : {}),
        ...(cleanedTags.length > 0 ? { tags: cleanedTags } : {}),
      })
      if (r.changed.length === 0) {
        return { ok: false as const, error: r.skipped[0]?.reason ?? '新增节点失败' }
      }
      if (mode === 'fixed' && rawContent.trim() !== '' && isSafeTemplateId(newId)) {
        const bytes = writeProjectTemplateText(projectDir, newId, rawContent)
        appendEvent(projectDir, { kind: 'unit_template', id: newId, bytes, mode: 'save' })
      }
      if (mode === 'generated' && normalizedPrompt.trim() !== '' && isSafeInstructionId(newId)) {
        const bytes = writeInstructionText(projectDir, newId, normalizedPrompt)
        appendEvent(projectDir, { kind: 'unit_instruction', id: newId, bytes, mode: 'save' })
      }
      const saved = save(projectDir, b, { actor: 'chat:tool-add-unit' })
      appendEvent(projectDir, { kind: 'board_edit', id: newId, mode: 'add', version: saved.version })
      invalidateStateSnapshot(projectDir)
      const node = b.nodes.find((n) => n.id === newId)!
      return { ok: true as const, node }
    })
    if (!created.ok) return { ok: false, action, project: projectDir, name: projectName, error: created.error }
    try { deps.cloudDaemon?.notifyLocalProjectWrite(projectDir) } catch { /* ignore */ }

    return {
      ok: true,
      action,
      needsConfirmation: false,
      project: projectDir,
      name: projectName,
      unitId: created.node.id,
      affectedCount: 1,
      affectedUnits: [toUnitCandidate(created.node)],
      preview: `已在章节「${parentMod.title}」下新增${mode === 'fixed' ? '固定模板' : '生成类'}节点「${title}」（${created.node.id}）`,
      uiAction: {
        kind: 'open_unit',
        label: `在工作台定位节点「${title}」`,
        project: projectDir,
        name: projectName,
        unitId: created.node.id,
      },
    }
  }

  // 5) update_unit_deps（防成环更新节前置依赖，两阶段确认）
  const resolvedUnit = resolveUnitInBoard(board, args.unit ?? '')
  if (!resolvedUnit.ok) {
    return { ok: false, action, project: projectDir, name: projectName, error: resolvedUnit.error, unitCandidates: resolvedUnit.candidates }
  }
  const target = resolvedUnit.unit
  if (!Array.isArray(args.deps)) {
    return { ok: false, action, project: projectDir, name: projectName, unitId: target.id, error: 'update_unit_deps 需要提供 deps 数组（空数组 [] 表示清空依赖）' }
  }
  const depRes = resolveUnitDepsList(board, args.deps, false)
  if (!depRes.ok) {
    return { ok: false, action, project: projectDir, name: projectName, unitId: target.id, error: depRes.error, unitCandidates: depRes.candidates }
  }
  const resolvedIds = depRes.ids

  // 确认前在板子副本上运行 applyUnitEdit 做完整防成环与合法性校验
  const clone = structuredClone(board)
  const preEdit = applyUnitEdit(clone, target.id, { deps: resolvedIds })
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
    { projectDir, unitId: target.id, deps: resolvedIds },
    args.confirmed === true,
    args.confirmToken,
  )
  if (!guard.ok) {
    const oldDeps = Array.isArray(target.deps) ? target.deps : []
    const oldDesc = formatDepsSummary(board, oldDeps)
    const newDesc = formatDepsSummary(board, resolvedIds)
    const preview = `将更新项目《${projectName}》节点「${target.title}（${target.id}）」的前置依赖：${oldDesc} → ${newDesc}${confirmBlockSuffix(guard)}`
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
        confirmSummary: `调整「${target.title}」前置依赖（${oldDeps.length} → ${resolvedIds.length} 项）`.slice(0, 80),
        confirmDetails: [
          `项目：${projectName}`,
          `目标节点：${target.title}（${target.id}）`,
          `原前置依赖：${oldDesc}`,
          `新前置依赖：${newDesc}`,
        ],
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
    const r = applyUnitEdit(fresh.board, target.id, { deps: resolvedIds })
    if (r.changed.length === 0) {
      return { ok: false as const, error: r.skipped[0]?.reason ?? '更新前置依赖失败' }
    }
    const saved = save(projectDir, fresh.board, { actor: 'chat:tool-update-unit-deps' })
    appendEvent(projectDir, { kind: 'board_edit', id: target.id, mode: 'edit', fields: ['deps'], version: saved.version })
    invalidateStateSnapshot(projectDir)
    const node = fresh.board.nodes.find((n) => n.id === target.id)!
    return { ok: true as const, node }
  })
  if (!applied.ok) return { ok: false, action, project: projectDir, name: projectName, unitId: target.id, error: applied.error }
  try { deps.cloudDaemon?.notifyLocalProjectWrite(projectDir) } catch { /* ignore */ }

  return {
    ok: true,
    action,
    needsConfirmation: false,
    project: projectDir,
    name: projectName,
    unitId: target.id,
    affectedCount: 1,
    affectedUnits: [toUnitCandidate(applied.node)],
    preview: `已更新节点「${target.title}（${target.id}）」的前置依赖：${formatDepsSummary(board, resolvedIds)}`,
    uiAction: {
      kind: 'open_unit',
      label: `在工作台定位节点「${target.title}」`,
      project: projectDir,
      name: projectName,
      unitId: target.id,
    },
  }
}
