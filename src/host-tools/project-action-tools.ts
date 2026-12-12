/**
 * 工作台助手项目创建与项目内调度动作工具：按场景建项目（solution_create_project）及表单/派工/PPT 配套材料编排（solution_project_action）。
 */
import { existsSync, mkdirSync, statSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { dirname, join } from 'node:path'
import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import { outputAbs } from '../artifact.js'
import { isAbortRequested } from '../control.js'
import { buildBoard } from '../create.js'
import { buildStarterTemplate, DELIVERABLE_SRC_REL, deliverableKindOf, listDeliverables, readPptDeck, writeDeliverableState, writePptDeck } from '../deliverable.js'
import { allDispatchIds, canUnblockForDispatch, driverWithRunOptions, emitImEvent, isAutoRunning, isUnitBusy, runWave } from '../driver.js'
import { addUnit } from '../edit.js'
import { formDraftFile, formOutputRel, readFormDraft, readFormFullValues } from '../form.js'
import { isProjectInfoForm } from '../formschema.js'
import { writeFileAtomic } from '../fsretry.js'
import { resolveNodesDir } from '../libview.js'
import { PPT_THEMES, createDefaultPptDeck, isPptThemeId, normalizePptDeck, normalizePptSlide, validatePptDeck, type PptDeck, type PptThemeId } from '../pptschema.js'
import { listCustomPptThemes } from '../pptthemelib.js'
import { ensureBoardPrereqNodes, hasBoardPrereqNodes, matchBoardUnitsToLibrary } from '../projectimport.js'
import { rejectUnits } from '../review.js'
import { rememberProject } from '../routes/dialogs.js'
import { resolveDefaultPrereqScenario } from '../routes/import.js'
import { resolvePluginRootFrom, safeDialogName, scenarioSlug } from '../routes/shared.js'
import { invalidateStateSnapshot } from '../routes/state.js'
import { resolveBoardScenario, type Scenario } from '../scenario.js'
import { isDeliverableNode, isFormUnit, type Board, type Unit } from '../schema.js'
import type { ChatUiAction } from '../session-diag.js'
import { appendEvent, boardFile, load, save, withLock } from '../store.js'
import { ensureUnifiedWorkspace, UNIFIED_WORKSPACE_TITLE } from '../workspaces.js'
import { agentCwdOf, allocDeliverableId, assertNotScopedSubagent, ensureHostDeliverableModule, hostAssetRootOf, hostProjectBaseOf, type HostToolsDeps, listRegisteredProjects, projectCandidateSchema, resolveRegisteredProject, resolveScenarioByQuery, resolveUnitInBoard, safeDeliverableFilePart, scenarioCandidateSchema, scenarioDefaultInfo, textBlock, toUnitCandidate, uiActionSchema, unitCandidateSchema } from './shared.js'
import { checkLibraryConfirmGuard, confirmBlockSuffix } from './confirm-guard.js'

/** Prompt 197 工具 7：受控新建方案项目（强制 confirmed===true 才落盘） */
export function buildCreateProjectTool(deps: HostToolsDeps): ToolDefinition {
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

export function buildProjectActionTool(deps: HostToolsDeps): ToolDefinition {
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
