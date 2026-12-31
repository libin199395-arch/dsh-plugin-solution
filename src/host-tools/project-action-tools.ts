/**
 * 工作台助手项目创建与项目内调度动作工具：按场景建项目（solution_create_project）及表单/派工/PPT 配套材料编排（solution_project_action）。
 */
import { existsSync, mkdirSync, statSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import { outputAbs } from '../artifact.js'
import { inflight, isAbortRequested } from '../control.js'
import { ensureProjectDefaultCover } from '../coverlib.js'
import { buildBoard } from '../create.js'
import { buildStarterTemplate, DELIVERABLE_SRC_REL, deliverableKindOf, listDeliverables, readPptDeck, writeDeliverableState, writePptDeck } from '../deliverable.js'
import { DEFAULT_DISPATCH_PARAMS } from '../dispatch.js'
import { allDispatchIds, canUnblockForDispatch, clearUnitAlert, driverWithRunOptions, emitImEvent, isAutoRunning, isRunning, isUnitBusy, runWave } from '../driver.js'
import { addUnit } from '../edit.js'
import { resolveNodesDir } from '../libview.js'
import { normalizeInputs } from '../materials.js'
import { headingNumbersOf } from '../outline.js'
import { planDispatch } from '../pools.js'
import { PPT_THEMES, createDefaultPptDeck, isPptAspectRatio, isPptThemeId, normalizePptDeck, normalizePptSlide, validatePptDeck, type PptAspectRatio, type PptDeck, type PptThemeId } from '../pptschema.js'
import { listCustomPptThemes } from '../pptthemelib.js'
import { ensureBoardPrereqNodes, hasBoardPrereqNodes, matchBoardUnitsToLibrary, syncBoardFormsFromLibrary } from '../projectimport.js'
import { reclaimUnits, rejectUnits } from '../review.js'
import { rememberProject } from '../routes/dialogs.js'
import { resolveDefaultPrereqScenario } from '../routes/project-import.js'
import { resolvePluginRootFrom, safeDialogName, scenarioSlug } from '../routes/shared.js'
import { invalidateStateSnapshot } from '../routes/state.js'
import { resolveBoardScenario, type Scenario } from '../scenario.js'
import { isDeliverableNode, isFormUnit, type Board, type Unit } from '../schema.js'
import type { ChatUiAction } from '../session-diag.js'
import { buildScriptVars, isSafeTemplateId, removeProjectTemplateText, TEMPLATE_MAX_BYTES, writeProjectTemplateText } from '../snippet.js'
import { blocksDownstream, fromUnit } from '../statemachine.js'
import { SCRIPT_MAX_BYTES, isSafeUnitScriptFileId, validateUnitScriptSyntax } from '../scriptrunner.js'
import {
  dryRunProjectUnitScript,
  readProjectUnitLibraryPreset,
  resetProjectUnitToLibrary,
  saveProjectUnitScript,
} from '../routes/unit-script.js'
import type { RouteDeps } from '../routes/shared.js'
import { appendEvent, boardFile, load, save, withLock } from '../store.js'
import { agentCwdOf, allocDeliverableId, assertNotScopedSubagent, collectModuleTasks, ensureHostDeliverableModule, hostAssetRootOf, hostProjectBaseOf, type HostToolsDeps, inspectFixedTemplateSummary, listRegisteredProjects, projectCandidateSchema, resolveNodeOrModuleInBoard, resolveRegisteredProject, resolveScenarioByQuery, resolveUnitInBoard, safeDeliverableFilePart, scenarioCandidateSchema, scenarioDefaultInfo, textBlock, toUnitCandidate, uiActionSchema, unitCandidateSchema } from './shared.js'
import { buildConfirmTargetKey, checkLibraryConfirmGuard, confirmBlockSuffix, formatConfirmPendingFooter } from './confirm-guard.js'
import { formatToolErrorManualHint, formatToolManualPointer } from './assistant-manuals.js'
import {
  handleProjectCoverAction,
  isProjectCoverAction,
  isProjectCoverReadOnlyAction,
  projectCoverEditItemSchema,
  projectCoverReadSchema,
} from './project-cover-actions.js'
import {
  formatPatchParamSchema,
  handleProjectFormatAction,
  isProjectFormatAction,
  isProjectFormatReadOnlyAction,
  projectFooterOverrideParamSchema,
  projectFormatIdParamSchema,
  projectFormatReadSchema,
  projectHeaderOverrideParamSchema,
  renderProjectFormatMarkdown,
  type ProjectFormatReadView,
} from './format-tools.js'
import { handleProjectExtraAction, isProjectExtraAction } from './project-extra-actions.js'
import {
  batchReplaceDetailSchema,
  handleProjectOpsAction,
  isProjectOpsAction,
  isProjectOpsReadOnlyAction,
  outputFileSummarySchema,
  projectMetaSummarySchema,
  renderProjectOpsExtraLines,
} from './project-ops-actions.js'
import {
  describeProjectForms,
  formatUnsubmittedFormsWarning,
  handleAttachMaterialAction,
  handleExtractPdfImagesAction,
  handleFillFormAction,
  importMaterialsToGlobalOriginals,
  listUnsubmittedForms,
  resolveMaterialCandidates,
} from './project-form-materials.js'

/** Prompt 197 工具 7：受控新建方案项目（强制 confirmed===true 才落盘） */
export function buildCreateProjectTool(deps: HostToolsDeps): ToolDefinition {
  return defineTool({
    name: 'solution_create_project',
    description: `按场景新建方案项目并登记工作区与云同步。须跨轮 confirmToken 二次确认（首次仅返回预览不落盘）。${formatToolManualPointer('solution_create_project')}`,
    parameters: {
      name: { type: 'string', required: true, description: '新项目名（1–80 字，不可重名）' },
      scenario: { type: 'string', required: true, description: '目标场景名（精确或唯一模糊匹配）' },
      materialFiles: { type: 'array', items: { type: 'string' }, description: '可选：随建项去重入库全局「文件管理」的白名单上传文件名列表' },
      materialUnits: { type: 'array', items: { type: 'string' }, description: '可选：将 materialFiles 以 orig:<id> 绑定到指定节点 id/标题；省略仅入库' },
      confirmed: { type: 'boolean', description: '确认标志：用户明确同意后传 true；否则仅预览' },
      confirmToken: { type: 'string', description: '跨轮确认令牌（原样回传上次预览值）' },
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
          forms: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                unitId: { type: 'string', required: true },
                title: { type: 'string', required: true },
                fields: {
                  type: 'array',
                  required: true,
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
                tableFields: {
                  type: 'array',
                  required: true,
                  items: {
                    type: 'object',
                    additionalProperties: false,
                    properties: {
                      key: { type: 'string', required: true },
                      label: { type: 'string', required: true },
                      required: { type: 'boolean', required: true },
                      columns: {
                        type: 'array',
                        required: true,
                        items: {
                          type: 'object',
                          additionalProperties: false,
                          properties: {
                            key: { type: 'string', required: true },
                            label: { type: 'string', required: true },
                          },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
          attachedMaterials: { type: 'array', items: { type: 'string' } },
          materialRels: { type: 'array', items: { type: 'string' } },
          originalIds: { type: 'array', items: { type: 'string' } },
          pageCount: { type: 'integer' },
          extractedImages: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                page: { type: 'integer', required: true },
                relPath: { type: 'string', required: true },
                ext: { type: 'string', required: true },
                widthPx: { type: 'integer', required: true },
                heightPx: { type: 'integer', required: true },
                rotate: { type: 'integer', required: true },
                bytes: { type: 'integer', required: true },
                reused: { type: 'boolean', required: true },
              },
            },
          },
          extractedMarkdown: { type: 'string' },
          boundUnitIds: { type: 'array', items: { type: 'string' } },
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
            ...(value.attachedMaterials != null && value.attachedMaterials.length > 0
              ? [`- 将同步入库全局「文件管理」（按内容自动去重复用）：${value.attachedMaterials.join('、')}`]
              : []),
            '',
            formatConfirmPendingFooter(value.confirmToken),
          ]
          return textBlock(lines.join('\n'))
        }
        const lines = [
          `✓ 已创建方案项目《${value.name ?? ''}》`,
          `- 所选场景：${value.scenario ?? ''}`,
          `- 路径标识：${value.project ?? ''}`,
          `- 初始节点数：${value.nodesCount ?? 0}`,
        ]
        if (value.attachedMaterials != null && value.attachedMaterials.length > 0) {
          const refsPart = value.materialRels != null && value.materialRels.length > 0
            ? `（${value.materialRels.join('、')}）`
            : ''
          const bindPart = value.boundUnitIds != null && value.boundUnitIds.length > 0
            ? `，已同时绑定到节点：${value.boundUnitIds.join('、')}`
            : '（仅入库至全局「文件管理」，如需供特定节点写手读取可再用 attach_material 或 solution_originals 指定 units/chapter 绑定）'
          lines.push(`- 已入库全局「文件管理」：${value.attachedMaterials.join('、')}${refsPart}${bindPart}`)
        }
        if (value.forms != null && value.forms.length > 0) {
          lines.push('', `## 全部前置表单清单（共 ${value.forms.length} 张；fill_form 省略 unit 时将自动分派到各自表单）`)
          for (const fm of value.forms) {
            lines.push(`### ${fm.title}（unitId: ${fm.unitId}）`)
            for (const f of fm.fields.slice(0, 25)) {
              lines.push(`- ${f.label}（\`${f.key}\`）${f.required ? ' [必填]' : ''}`)
            }
            for (const tf of fm.tableFields) {
              const cols = tf.columns.map((c) => `${c.label}(${c.key})`).join('、')
              lines.push(`- [动态表格] ${tf.label}（\`${tf.key}\`）${tf.required ? ' [必填]' : ''} — 列：${cols}`)
            }
          }
        } else if (value.formFields != null && value.formFields.length > 0) {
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
      if (defaultInfo.taskCount === 0) {
        return {
          ok: false,
          error: `场景《${sc.name}》的默认框架目前仅含空占位章（0 个任务节），请先通过 solution_library_action(update_scenario_framework) 配置章节树与节点绑定，再基于该场景新建项目。`,
        }
      }
      const materialCheck = resolveMaterialCandidates(deps, args.materialFiles, undefined, agentCwdOf(exec))
      if (!materialCheck.ok) {
        return { ok: false, error: materialCheck.error }
      }
      const materialItems = materialCheck.items
      const materialNames = materialItems.map((m) => m.name)
      const materialUnitQueries = Array.isArray(args.materialUnits)
        ? args.materialUnits.map((x) => (typeof x === 'string' ? x.trim() : '')).filter((x) => x !== '')
        : []

      const createGuard = checkLibraryConfirmGuard(
        exec,
        'solution_create_project',
        {
          name,
          scenario: sc.name,
          dir,
          ...(materialNames.length > 0 ? { materialFiles: materialNames } : {}),
          ...(materialUnitQueries.length > 0 ? { materialUnits: materialUnitQueries } : {}),
        },
        args.confirmed === true,
        args.confirmToken,
        buildConfirmTargetKey('solution_create_project', dir),
      )
      if (!createGuard.ok) {
        const bindNote = materialUnitQueries.length > 0
          ? `并以 orig:<id> 绑定到 ${materialUnitQueries.join('、')}`
          : '（暂不自动挂载到具体节点）'
        const matPart = materialNames.length > 0
          ? `，并同步入库 ${materialNames.length} 份文档至全局「文件管理」（按内容自动去重复用：${materialNames.join('、')}）${bindNote}`
          : ''
        const summaryBase = name.length > 74
          ? `创建项目「${name.slice(0, 73)}…」`
          : `创建项目「${name}」`
        const summaryWithSc = `${summaryBase}（场景：${sc.name}）`
        const confirmSummary = name.length <= 74 && summaryWithSc.length <= 80 ? summaryWithSc : summaryBase
        const confirmDetails: string[] = [
          `项目名称：${name}`,
          `所属场景：${sc.name}`,
          ...(defaultInfo.defaultNodes > 0 ? [`默认节点数：${defaultInfo.defaultNodes} 个`] : []),
          ...(materialNames.length > 0
            ? [`随建入库文件：${materialNames.join('、')}${materialUnitQueries.length > 0 ? `（入全局「文件管理」按内容自动去重复用，并以 orig:<id> 绑定到：${materialUnitQueries.join('、')}）` : '（仅入库至全局「文件管理」，按内容自动去重复用）'}`]
            : []),
        ]
        const preview = `将创建方案项目《${name}》（按场景《${sc.name}》${defaultInfo.defaultNodes > 0 ? `，预计初始化 ${defaultInfo.defaultNodes} 个默认节点` : ''}）${matPart}`
        return {
          ok: true,
          needsConfirmation: true,
          confirmToken: createGuard.confirmToken,
          name,
          scenario: sc.name,
          project: dir,
          nodesCount: defaultInfo.defaultNodes,
          ...(materialNames.length > 0 ? { attachedMaterials: materialNames } : {}),
          preview: preview + confirmBlockSuffix(createGuard),
          uiAction: {
            kind: 'confirm_action',
            label: '确认执行',
            confirmToken: createGuard.confirmToken,
            confirmSummary,
            confirmPreview: preview.slice(0, 160),
            confirmDetails,
            confirmStatus: 'pending',
          },
        }
      }

      const importedMaterials = importMaterialsToGlobalOriginals(deps, materialItems)
      mkdirSync(dir, { recursive: true })
      const created = await withLock(dir, () => {
        if (existsSync(boardFile(dir))) {
          return { ok: false as const, error: `目标目录已存在方案项目：${name}` }
        }
        const built = buildBoard({ dir, name, goal: '', scenario: sc })
        mkdirSync(join(dir, '.plan-board'), { recursive: true })
        const boundUnitIds: string[] = []
        if (importedMaterials.length > 0 && materialUnitQueries.length > 0) {
          const origRefs = importedMaterials.map((m) => m.origRef)
          const seenIds = new Set<string>()
          const at = new Date().toISOString()
          for (const uq of materialUnitQueries) {
            const ru = resolveUnitInBoard(built.board, uq)
            if (!ru.ok || ru.unit.status === 'canceled' || seenIds.has(ru.unit.id)) continue
            seenIds.add(ru.unit.id)
            ru.unit.inputs = normalizeInputs([...(ru.unit.inputs ?? []), ...origRefs])
            ru.unit.updatedAt = at
            boundUnitIds.push(ru.unit.id)
          }
        }
        save(dir, built.board, { backupFrom: 2, actor: 'chat:tool-create-project' })
        try {
          ensureProjectDefaultCover(dir, hostAssetRootOf(deps))
        } catch { /* 初始化默认封面失败不阻断建项 */ }
        rememberProject(deps.stateDir, dir, name)
        return { ok: true as const, built, importedMaterials, boundUnitIds }
      })
      if (!created.ok) return { ok: false, error: created.error }

      try {
        deps.cloudDaemon?.notifyLocalProjectWrite(dir)
      } catch { /* 云同步通知失败不影响本地创建 */ }

      const forms = describeProjectForms(created.built.board)
      const primaryForm = forms[0]
      const formFields = primaryForm?.fields.slice(0, 40) ?? []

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
        ...(primaryForm != null ? { formUnitId: primaryForm.unitId } : {}),
        formFields,
        ...(forms.length > 0 ? { forms } : {}),
        ...(created.importedMaterials.length > 0
          ? {
            attachedMaterials: created.importedMaterials.map((m) => m.item.fileName),
            materialRels: created.importedMaterials.map((m) => m.origRef),
            originalIds: created.importedMaterials.map((m) => m.item.id),
          }
          : {}),
        ...(created.boundUnitIds.length > 0 ? { boundUnitIds: created.boundUnitIds } : {}),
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
  aspect: PptAspectRatio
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
    aspect: deck.aspect,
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

const externalDepInputItemSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    project: { type: 'string', required: true, description: '来源项目名/路径' },
    unit: { type: 'string', required: true, description: '来源节点 ID/编号/标题' },
  },
} as const

const addUnitChildItemSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    title: { type: 'string', required: true, description: '子节标题' },
    mode: { type: 'string', enum: ['generated', 'fixed'], description: '默认 generated' },
    prompt: { type: 'string', description: '写作指令' },
    content: { type: 'string', description: '固定正文或初始正文' },
    deps: { type: 'array', items: { type: 'string' }, description: '前置依赖' },
    externalDeps: { type: 'array', items: externalDepInputItemSchema, description: '跨项目软依赖' },
    tags: { type: 'array', items: { type: 'string' }, description: '标签' },
  },
} as const

export function buildProjectActionTool(deps: HostToolsDeps): ToolDefinition {
  return defineTool({
    name: 'solution_project_action',
    description: [
      '方案项目内受控操作（37 动作，project 省按会话目录匹配）：',
      '【project】fill_form（填前置表，省 unit 多表路由，submit=true 提交）、attach_material（入文件管理并可选挂 orig:<id>）、extract_pdf_images（扫描 PDF 抽图至 _源/媒体/）、update_project_meta、add_unit（增章/节，支持 children）、rename_unit / move_unit / set_unit_instruction / set_unit_template（禁【段落|...】）/ reset_unit_library / update_unit_deps（deps/externalDeps）/ match_library（无损补匹配与同步新字段）、sign_units / reject_units / review_unit、start_run / run_unit / regen_unit、open_view。',
      '【script】test_unit_script（只读干跑，禁作通用解码器，连错 ≥3 次停机）、set_unit_script（须先干跑 ok=true）。',
      '【content】batch_replace（跨节原子替换并重算公式）、set_unit_image_layout（独立图宽/对齐/旋转）。',
      '【publishing（仅明确点名调用）】read_cover / edit_cover、read_format / edit_format、assemble_doc、list_assembled_files / rename_assembled_file、create_deliverable / read_deliverable / edit_deliverable / generate_deliverable / read_ppt / edit_ppt / export_deliverable。',
      '只读豁免：open_view / read_cover / read_format / read_ppt / read_deliverable / list_assembled_files / test_unit_script / export_deliverable(list)；其余须跨轮 confirmToken+confirmed=true。',
      formatToolManualPointer('solution_project_action'),
    ].join('\n'),
    parameters: {
      action: {
        type: 'string',
        required: true,
        enum: [
          'fill_form',
          'attach_material',
          'extract_pdf_images',
          'read_cover',
          'edit_cover',
          'read_format',
          'edit_format',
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
          'set_unit_template',
          'test_unit_script',
          'set_unit_script',
          'reset_unit_library',
          'start_run',
          'run_unit',
          'regen_unit',
          'add_unit',
          'update_unit_deps',
          'create_deliverable',
          'read_deliverable',
          'edit_deliverable',
          'generate_deliverable',
          'read_ppt',
          'edit_ppt',
          'open_view',
          'match_library',
        ],
        description: '动作类型',
      },
      project: { type: 'string', description: '项目路径/名（省按会话目录）' },
      unit: { type: 'string', description: '目标节点 ID/编号/标题（fill_form 省自动分派）' },
      files: { type: 'array', items: { type: 'string' }, description: 'attach_material 上传文件名列表' },
      units: { type: 'array', items: { type: 'string' }, description: '目标节点或章名列表（attach/sign/reject/batch_replace）' },
      chapter: { type: 'string', description: 'attach_material 绑定至指定章下全部节' },
      submit: { type: 'boolean', description: 'fill_form：true 正式提交（默认 false 草稿）' },
      nodeType: { type: 'string', enum: ['task', 'module'], description: 'add_unit：默认 task' },
      parent: { oneOf: [{ type: 'string' }, { type: 'null' }], description: 'add_unit/move_unit 父章（null/"" 顶层）' },
      beforeUnit: { type: 'string', description: '插到目标前（与 afterUnit 互斥）' },
      afterUnit: { type: 'string', description: '插到目标后（与 beforeUnit 互斥）' },
      insertPosition: { type: 'string', enum: ['start', 'end'], description: 'add_unit 无锚点位置（默认 end）' },
      doc: { type: 'boolean', description: 'add_unit 前置章：false 不进目录合稿' },
      prepend: { type: 'boolean', description: 'add_unit 前置章：true 置顶' },
      children: {
        type: 'array',
        items: addUnitChildItemSchema,
        description: 'add_unit module 初始子节（1–20）',
      },
      index: { type: 'integer', description: 'move_unit 0 起序号' },
      title: { type: 'string', description: '新标题（add/rename/edit_deliverable）' },
      prompt: { type: 'string', description: '写作指令（add_unit/set_unit_instruction）' },
      content: { type: 'string', description: '正文/模板/脚本/封面 MD（<=200KB）' },
      code: { type: 'string', description: 'JS 脚本源码（<=200KB）' },
      scriptText: { type: 'string', description: 'JS 脚本别名（同 code）' },
      edits: {
        type: 'array',
        items: projectCoverEditItemSchema,
        description: 'edit_cover 局部替换（与 content 互斥）',
      },
      coverType: { type: 'string', description: '基准全局封面 ID/名' },
      formatId: projectFormatIdParamSchema,
      resetFormat: { type: 'boolean', description: 'edit_format：清除项目绑定恢复默认' },
      formatPatch: formatPatchParamSchema,
      resetOverrides: { type: 'boolean', description: 'edit_format：清空专属覆盖恢复继承' },
      header: projectHeaderOverrideParamSchema,
      footer: projectFooterOverrideParamSchema,
      mode: { type: 'string', enum: ['fixed', 'generated', 'script'], description: '执行模式（set_unit_*/add_unit）' },
      deps: { type: 'array', items: { type: 'string' }, description: '前置依赖（[] 清空）' },
      externalDeps: { type: 'array', items: externalDepInputItemSchema, description: '跨项目只读软依赖（[] 清空）' },
      tags: { type: 'array', items: { type: 'string' }, description: 'add_unit 标签' },
      reset: { type: 'boolean', description: '恢复继承节点库（set_unit_*）' },
      fields: {
        type: 'object',
        additionalProperties: true,
        description: 'fill_form 标量字段映射（key/label）',
      },
      tables: {
        type: 'object',
        additionalProperties: true,
        description: 'fill_form 动态表行数据映射',
      },
      scopeUnits: {
        type: 'array',
        items: { type: 'string' },
        description: 'start_run/assemble_doc 局部章/节范围',
      },
      includeBlocked: {
        type: 'boolean',
        description: 'start_run 解封阻塞重试（默认 false）',
      },
      reclaimStale: {
        type: 'boolean',
        description: 'start_run 回收卡死节点（默认 false）',
      },
      deliverableKind: { type: 'string', enum: ['doc', 'ppt'], description: 'create_deliverable 类型（默认 doc）' },
      deliverableTitle: { type: 'string', description: '配套/PPT 标题（新建或定位）' },
      deliverableId: { type: 'string', description: '配套/PPT ID（仅 1 份可省）' },
      slotKey: { type: 'string', description: 'generate_deliverable 单槽位名' },
      maxChars: { type: 'integer', description: 'read_deliverable/cover 上限（默认 20000，200–40000）' },
      themeId: { type: 'string', description: 'PPT 主题 ID' },
      aspect: { type: 'string', enum: ['16:9', '16:10', '4:3'], description: 'PPT 比例（默认 16:9）' },
      pptOp: { type: 'string', enum: ['set_theme', 'set_aspect', 'add_slide', 'update_slide', 'replace_slides'], description: 'edit_ppt 操作' },
      slideId: { type: 'string', description: 'update_slide 页 id' },
      slideIndex: { type: 'integer', description: 'update_slide 1 起页码' },
      insertAt: { type: 'integer', description: 'add_slide 0 起插入位' },
      slide: pptSlideParamSchema,
      slides: { type: 'array', items: pptSlideParamSchema, description: 'PPT 页纲数组（1–40 页）' },
      allowLargeShrink: { type: 'boolean', description: 'edit_cover/replace_slides 锐减 >70% 放行' },
      confirmToken: { type: 'string', description: '跨轮确认令牌' },
      view: { type: 'string', enum: ['project', 'deliverables', 'versions', 'assemble', 'assemble_history'], description: 'open_view 视图' },
      overwriteCustom: { type: 'boolean', description: 'match_library 覆盖自定义指令（默认 false）' },
      addPrereqs: { type: 'boolean', description: 'match_library 补前置环节（默认 false）' },
      syncForms: { type: 'boolean', description: 'match_library 同步表单新字段（默认 true）' },
      note: { type: 'string', description: '确认/版本备注' },
      reasons: { type: 'array', items: { type: 'string' }, description: 'reject_units 退回原因（>=1 条）' },
      regen: { type: 'boolean', description: 'reject_units 清确认与历史（默认 false）' },
      autoRun: { type: 'boolean', description: 'reject_units 自动重跑（默认 true）' },
      file: { type: 'string', description: '文件路径（extract_pdf_images/assemble 转 PDF/rename）' },
      pages: { type: 'array', items: { type: 'integer' }, description: 'extract_pdf_images 1 起页码（<=50 页）' },
      pageBreak: { type: 'boolean', description: 'extract_pdf_images 页间插分页符（默认 true）' },
      insertMode: { type: 'string', enum: ['append', 'replace'], description: 'extract_pdf_images 写入模式（默认 append）' },
      newName: { type: 'string', description: 'rename_assembled_file 新文件名（锁扩展名）' },
      autoSign: { type: 'boolean', description: 'assemble_doc 自动确认待定稿（默认 true）' },
      trackChanges: { type: 'boolean', description: 'assemble_doc 修订留痕版（默认 false）' },
      baseline: { type: 'string', description: '留痕基准（last_merge/node_prev/merge:<N>）' },
      revisionAuthor: { type: 'string', description: '留痕作者（默认 方案工作台）' },
      withPdf: { type: 'boolean', description: 'assemble_doc 同步转 PDF（默认 false）' },
      refreshToc: { type: 'boolean', description: 'assemble_doc 校准目录页码（默认 false）' },
      includeCover: { type: 'boolean', description: '局部合稿含封面（默认 true）' },
      includeToc: { type: 'boolean', description: '局部合稿含目录（默认 true）' },
      exportFormat: { type: 'string', enum: ['docx', 'pdf', 'pptx', 'list'], description: 'export_deliverable 格式（list 只读）' },
      projectName: { type: 'string', description: 'update_project_meta 新项目名' },
      renameDir: { type: 'boolean', description: '改名同步重命名目录（默认 true）' },
      category: { oneOf: [{ type: 'string' }, { type: 'null' }], description: '项目分类（null/"" 清空）' },
      starred: { type: 'boolean', description: '星标置顶' },
      scenario: { type: 'string', description: '切换绑定场景（"" 解绑）' },
      query: { type: 'string', description: 'batch_replace 查找词（1–200 字）' },
      replacement: { type: 'string', description: 'batch_replace 替换文本（<=2000 字）' },
      caseSensitive: { type: 'boolean', description: '区分大小写（默认 false）' },
      includeSvg: { type: 'boolean', description: '同步替换 SVG 文字（默认 false）' },
      keepConfirmed: { type: 'boolean', description: '保留原确认态（默认 false）' },
      imageWidth: { oneOf: [{ type: 'number' }, { type: 'null' }], description: '图宽 cm（1..40，0/null 清除）' },
      imageAlign: { oneOf: [{ type: 'string', enum: ['left', 'center', 'right'] }, { type: 'null' }], description: '图对齐（null 清除）' },
      imageRotate: { oneOf: [{ type: 'integer', enum: [0, 90, 180, 270] }, { type: 'null' }], description: '图旋转度（0/null 清除）' },
      confirmed: { type: 'boolean', description: '用户同意后传 true 落盘' },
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
          formsScanned: { type: 'integer' },
          formsUpdated: { type: 'integer' },
          fieldsAdded: { type: 'integer' },
          updatedFormTitles: { type: 'array', items: { type: 'string' } },
          filledFields: { type: 'array', items: { type: 'string' } },
          filledTables: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                key: { type: 'string', required: true },
                label: { type: 'string', required: true },
                rowCount: { type: 'integer', required: true },
              },
            },
          },
          missingRequiredFields: { type: 'array', items: { type: 'string' } },
          attachedMaterials: { type: 'array', items: { type: 'string' } },
          materialRels: { type: 'array', items: { type: 'string' } },
          originalIds: { type: 'array', items: { type: 'string' } },
          pageCount: { type: 'integer' },
          extractedImages: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                page: { type: 'integer', required: true },
                relPath: { type: 'string', required: true },
                ext: { type: 'string', required: true },
                widthPx: { type: 'integer', required: true },
                heightPx: { type: 'integer', required: true },
                rotate: { type: 'integer', required: true },
                bytes: { type: 'integer', required: true },
                reused: { type: 'boolean', required: true },
              },
            },
          },
          extractedMarkdown: { type: 'string' },
          boundUnitIds: { type: 'array', items: { type: 'string' } },
          submittedFormUnits: { type: 'array', items: { type: 'string' } },
          filledForms: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                unitId: { type: 'string', required: true },
                title: { type: 'string', required: true },
                submitted: { type: 'boolean', required: true },
                filledFields: { type: 'array', required: true, items: { type: 'string' } },
                filledTables: {
                  type: 'array',
                  required: true,
                  items: {
                    type: 'object',
                    additionalProperties: false,
                    properties: {
                      key: { type: 'string', required: true },
                      label: { type: 'string', required: true },
                      rowCount: { type: 'integer', required: true },
                    },
                  },
                },
                missingRequiredFields: { type: 'array', required: true, items: { type: 'string' } },
              },
            },
          },
          deliverableId: { type: 'string' },
          outputFile: { type: 'string' },
          outputBytes: { type: 'integer' },
          oldName: { type: 'string' },
          newName: { type: 'string' },
          oldRel: { type: 'string' },
          newRel: { type: 'string' },
          unchanged: { type: 'boolean' },
          revisionOutput: { type: 'string' },
          pdfOutput: { type: 'string' },
          pdfStatus: { type: 'string' },
          assembledFiles: { type: 'array', items: outputFileSummarySchema },
          deliverableFiles: { type: 'array', items: outputFileSummarySchema },
          projectMeta: projectMetaSummarySchema,
          imageLayout: {
            type: 'object',
            additionalProperties: false,
            properties: {
              imageWidth: { type: 'number' },
              imageAlign: { type: 'string' },
              imageRotate: { type: 'integer' },
            },
          },
          replacedCount: { type: 'integer' },
          formulaFixed: { type: 'integer' },
          replaceDetails: { type: 'array', items: batchReplaceDetailSchema },
          projectCover: projectCoverReadSchema,
          projectFormat: projectFormatReadSchema,
          deliverable: {
            type: 'object',
            additionalProperties: false,
            properties: {
              id: { type: 'string', required: true },
              title: { type: 'string', required: true },
              status: { type: 'string', required: true },
              output: { type: 'string', required: true },
              deps: { type: 'array', required: true, items: { type: 'string' } },
              deliverableMode: { type: 'string', required: true },
              hasArtifact: { type: 'boolean', required: true },
              updatedAt: { type: 'string', required: true },
              template: { type: 'string', required: true },
              templateTotalChars: { type: 'integer', required: true },
              templateTruncated: { type: 'boolean', required: true },
              aiSlots: {
                type: 'array',
                required: true,
                items: {
                  type: 'object',
                  additionalProperties: false,
                  properties: {
                    key: { type: 'string', required: true },
                    guide: { type: 'string', required: true },
                    deps: { type: 'array', required: true, items: { type: 'string' } },
                    filled: { type: 'boolean', required: true },
                    value: { type: 'string', required: true },
                    valueChars: { type: 'integer', required: true },
                  },
                },
              },
            },
          },
          generatedSlots: { type: 'array', items: { type: 'string' } },
          warnings: { type: 'array', items: { type: 'string' } },
          scriptTest: {
            type: 'object',
            additionalProperties: false,
            properties: {
              ok: { type: 'boolean', required: true },
              elapsedMs: { type: 'integer', required: true },
              logs: { type: 'array', required: true, items: { type: 'string' } },
              mainOutput: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  rel: { type: 'string', required: true },
                  bytes: { type: 'integer', required: true },
                  preview: { type: 'string', required: true },
                  truncated: { type: 'boolean', required: true },
                },
              },
              products: {
                type: 'array',
                required: true,
                items: {
                  type: 'object',
                  additionalProperties: false,
                  properties: {
                    rel: { type: 'string', required: true },
                    bytes: { type: 'integer', required: true },
                    preview: { type: 'string', required: true },
                    truncated: { type: 'boolean', required: true },
                  },
                },
              },
              error: { type: 'string' },
              line: { type: 'integer' },
              column: { type: 'integer' },
            },
          },
          confirmToken: { type: 'string' },
          pptDeck: {
            type: 'object',
            additionalProperties: false,
            properties: {
              deliverableId: { type: 'string', required: true },
              title: { type: 'string', required: true },
              themeId: { type: 'string', required: true },
              aspect: { type: 'string' },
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
          const errText = value.error ?? '未知错误'
          const lines = [`执行项目操作失败（${value.action}）：${errText}`]
          if (value.projectCandidates != null && value.projectCandidates.length > 0) {
            lines.push('', '可选项目：')
            for (const c of value.projectCandidates) lines.push(`- ${c.name} | ${c.project}`)
          }
          if (value.unitCandidates != null && value.unitCandidates.length > 0) {
            lines.push('', '可选节点：')
            for (const u of value.unitCandidates) lines.push(`- ${u.unitId}：${u.title}（${u.status}）`)
          }
          if (!errText.includes('node_guide')) {
            lines.push(formatToolErrorManualHint('solution_project_action', value.action))
          }
          return textBlock(lines.join('\n'))
        }
        if (value.needsConfirmation === true) {
          const lines = [`【待用户确认】${value.preview ?? ''}`]
          if (Array.isArray(value.extractedImages) && value.extractedImages.length > 0) {
          lines.push(`- 提取图片清单（共 ${value.extractedImages.length} 张 / PDF 共 ${value.pageCount ?? value.extractedImages.length} 页）：`)
          for (const img of value.extractedImages.slice(0, 30)) {
            const rotNote = img.rotate !== 0 ? `，旋转 ${img.rotate}°` : ''
            const reuseNote = img.reused ? '，已复用' : ''
            lines.push(`  - 第 ${img.page} 页：\`${img.relPath}\`（${img.widthPx}×${img.heightPx} px，${img.ext.toUpperCase()}，${img.bytes} B${rotNote}${reuseNote}）`)
          }
          if (typeof value.extractedMarkdown === 'string' && value.extractedMarkdown.trim() !== '') {
            lines.push('', '### 可直接嵌入节点正文的 Markdown', '```markdown', value.extractedMarkdown, '```')
          }
        }
        if (value.warnings != null && value.warnings.length > 0) {
            for (const w of value.warnings.slice(0, 8)) lines.push(`- ${w}`)
          }
          if (value.affectedUnits != null && value.affectedUnits.length > 0) {
            lines.push('', `涉及节点（共 ${value.affectedCount ?? value.affectedUnits.length} 项）：`)
            for (const u of value.affectedUnits.slice(0, 15)) {
              lines.push(`- [${u.unitId}] ${u.title}（${u.status}）`)
            }
          }
          lines.push('', formatConfirmPendingFooter(value.confirmToken))
          return textBlock(lines.join('\n'))
        }
        const lines = [`✓ 已完成操作（${value.action}）— 项目《${value.name ?? ''}》`]
        if (value.preview) lines.push(`- ${value.preview}`)
        if (value.attachedMaterials != null && value.attachedMaterials.length > 0) {
          const refsPart = value.materialRels != null && value.materialRels.length > 0
            ? `（${value.materialRels.join('、')}）`
            : ''
          const bindPart = value.boundUnitIds != null && value.boundUnitIds.length > 0
            ? `，已绑定到节点：${value.boundUnitIds.join('、')}`
            : '（仅入库至全局「文件管理」，未自动挂载到具体节点）'
          lines.push(`- 已入库全局「文件管理」：${value.attachedMaterials.join('、')}${refsPart}${bindPart}`)
        }
        if (value.filledForms != null && value.filledForms.length > 1) {
          for (const fm of value.filledForms) {
            const parts: string[] = []
            if (fm.filledFields.length > 0) parts.push(`标量 ${fm.filledFields.length} 项`)
            if (fm.filledTables.length > 0) parts.push(fm.filledTables.map((t) => `${t.label}（${t.rowCount} 行）`).join('、'))
            lines.push(`- 表单「${fm.title}（${fm.unitId}）」[${fm.submitted ? '已正式提交' : '草稿'}]：${parts.join(' + ')}`)
          }
        } else {
          if (value.filledFields != null && value.filledFields.length > 0) {
            lines.push(`- 本次已写入${value.submittedFormUnits && value.submittedFormUnits.length > 0 ? '并提交' : '草稿'}字段：${value.filledFields.join('、')}`)
          }
          if (value.filledTables != null && value.filledTables.length > 0) {
            lines.push(`- 本次已写入动态表格：${value.filledTables.map((t) => `${t.label}（${t.rowCount} 行）`).join('、')}`)
          }
        }
        if (value.missingRequiredFields != null && value.missingRequiredFields.length > 0) {
          lines.push(`- 剩余未填必填项：${value.missingRequiredFields.join('、')}`)
        }
        if (value.deliverableId) lines.push(`- 配套材料 ID：${value.deliverableId}`)
        if (value.projectCover != null) {
          const pc = value.projectCover
          lines.push(`- 封面来源：${pc.sourceLabel}（source=${pc.source}${pc.name ? `，名称：${pc.name}` : ''}${pc.id ? `，ID：${pc.id}` : ''}）`)
          if (pc.assets.length > 0) {
            lines.push(`- 可用封面图片（${pc.assets.length} 项）：${pc.assets.join('、')}`)
          }
          if (pc.warnings.length > 0) {
            lines.push(`- 封面解析提示：${pc.warnings.slice(0, 6).join('；')}`)
          }
          if (pc.renderedSummary) {
            lines.push('', '## 渲染后关键文本摘要', pc.renderedSummary)
          }
          lines.push('', '## 封面 Markdown 原文', pc.md || '（当前无封面 Markdown 原文）')
          if (pc.truncated) {
            lines.push('', `> [已截断] 当前显示前 ${pc.md.length} / 共 ${pc.totalChars} 字，可增大 maxChars 读取更多。`)
          }
          if (pc.hint) {
            lines.push('', `> ${pc.hint}`)
          }
        }
        if (value.projectFormat != null) {
          lines.push(renderProjectFormatMarkdown(value.projectFormat as unknown as ProjectFormatReadView))
        }
        lines.push(...renderProjectOpsExtraLines(value as unknown as Record<string, unknown>))
        if (value.deliverable != null) {
          const d = value.deliverable
          lines.push(`- Word 配套材料：《${d.title}》（${d.id}，状态：${d.status}，依赖：${d.deps.length > 0 ? d.deps.join('、') : '无'}）`)
          if (d.aiSlots.length > 0) {
            lines.push(`- AI 槽位（${d.aiSlots.length} 个）：`)
            for (const s of d.aiSlots) {
              const stLabel = s.filled ? `已生成 ${s.valueChars} 字` : '未生成'
              const guidePart = s.guide ? `（指引：${s.guide.slice(0, 60)}）` : ''
              lines.push(`  - ${s.key} [${stLabel}]${guidePart}`)
              if (s.filled && s.value) {
                lines.push(`    > ${s.value.replace(/\r?\n/g, ' ').slice(0, 160)}${s.value.length > 160 ? '…' : ''}`)
              }
            }
          }
          lines.push('', '## 当前模板正文', d.template || '（模板为空）')
          if (d.templateTruncated) {
            lines.push('', `> [已截断] 当前显示前 ${d.template.length} / 共 ${d.templateTotalChars} 字，可增大 maxChars 读取更多。`)
          }
        }
        if (value.generatedSlots != null && value.generatedSlots.length > 0) {
          lines.push(`- 已生成 AI 槽位：${value.generatedSlots.join('、')}`)
        }
        if (Array.isArray(value.extractedImages) && value.extractedImages.length > 0) {
          lines.push(`- 提取图片清单（共 ${value.extractedImages.length} 张 / PDF 共 ${value.pageCount ?? value.extractedImages.length} 页）：`)
          for (const img of value.extractedImages.slice(0, 30)) {
            const rotNote = img.rotate !== 0 ? `，旋转 ${img.rotate}°` : ''
            const reuseNote = img.reused ? '，已复用' : ''
            lines.push(`  - 第 ${img.page} 页：\`${img.relPath}\`（${img.widthPx}×${img.heightPx} px，${img.ext.toUpperCase()}，${img.bytes} B${rotNote}${reuseNote}）`)
          }
          if (typeof value.extractedMarkdown === 'string' && value.extractedMarkdown.trim() !== '') {
            lines.push('', '### 可直接嵌入节点正文的 Markdown', '```markdown', value.extractedMarkdown, '```')
          }
        }
        if (value.warnings != null && value.warnings.length > 0) {
          lines.push(`- 提示信息：${value.warnings.slice(0, 8).join('；')}`)
        }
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
        if (value.scriptTest != null) {
          const st = value.scriptTest
          lines.push(`- 试运行结果：${st.ok ? '通过' : '失败'}（耗时 ${st.elapsedMs} ms）`)
          if (st.error) {
            lines.push(`- 报错：${st.error}${st.line != null ? `（第 ${st.line} 行${st.column != null ? `第 ${st.column} 列` : ''}）` : ''}`)
          }
          if (st.logs.length > 0) {
            lines.push('', '### 调试日志（ctx.log）', ...st.logs.slice(0, 30).map((l: string) => `- ${l}`))
          }
          if (st.mainOutput != null) {
            lines.push('', `### 主产物预览（${st.mainOutput.rel}，${st.mainOutput.bytes} 字节）`, '', st.mainOutput.preview)
          }
          if (st.products.length > 0) {
            lines.push('', '### 附加产物预览')
            for (const p of st.products) {
              lines.push(`- ${p.rel}（${p.bytes} 字节）`, '', p.preview.slice(0, 2000))
            }
          }
        }
        if (value.uiAction != null && value.uiAction.label) {
          lines.push(`- 可点击下方「${value.uiAction.label}」按钮直接跳转查看。`)
        }
        if (value.affectedUnits != null && value.affectedUnits.length > 0) {
          const listLabel = value.action === 'match_library'
            ? '已补匹配节点'
            : value.action === 'set_unit_template'
              ? '已配置模板节点'
              : value.action === 'set_unit_script'
                ? '已配置直出脚本节点'
                : value.action === 'reset_unit_library'
                  ? '已按节点库重置节点'
                  : value.action === 'add_unit'
                ? '已新增节点'
                : value.action === 'update_unit_deps'
                  ? '已调整依赖节点'
                  : value.action === 'sign_units'
                    ? '已确认定稿节点'
                    : value.action === 'reject_units'
                      ? '已退回节点'
                      : value.action === 'review_unit'
                        ? '已触发审查节点'
                        : value.action === 'rename_unit'
                          ? '已重命名节点'
                          : value.action === 'set_unit_image_layout'
                            ? '已调整图节点排版'
                            : value.action === 'move_unit'
                            ? '已调整位置节点'
                            : value.action === 'set_unit_instruction'
                              ? '已更新指令节点'
                              : value.action === 'batch_replace'
                                ? '已批量替换节点'
                                : value.action === 'assemble_doc'
                                  ? '已合稿节点'
                                  : '已派工节点'
          lines.push(`- ${listLabel}（${value.affectedCount ?? value.affectedUnits.length} 项）：${value.affectedUnits.slice(0, 10).map((u) => `${u.unitId}(${u.title})`).join('、')}`)
        }
        if (value.action === 'start_run' && value.started === true) {
          lines.push('', '后台自动派工已在运行，请直接向用户汇报当前启动进度并结束本轮，切勿在后台生成中途继续修改前置表单或重复发起开工。')
        }
        return textBlock(lines.join('\n'))
      },
    },
    isConcurrencySafe: (args) => {
      const a = (args as { action?: string })?.action
      return (
        a === 'open_view'
        || a === 'read_ppt'
        || a === 'read_deliverable'
        || a === 'test_unit_script'
        || isProjectCoverReadOnlyAction(String(a ?? ''))
        || isProjectFormatReadOnlyAction(String(a ?? ''))
        || isProjectOpsReadOnlyAction(args as { action?: string; exportFormat?: string })
      )
    },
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
          assemble_history: `打开「${projectName}」历史成稿`,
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

      // 1.2) 项目级封面读写（read_cover 只读 / edit_cover 受控写副本，绝不改动全局封面库）
      if (isProjectCoverAction(action)) {
        return await handleProjectCoverAction(
          { deps, exec, projectDir, projectName, board },
          {
            action,
            coverType: args.coverType,
            content: args.content,
            edits: args.edits,
            note: args.note,
            maxChars: args.maxChars,
            allowLargeShrink: args.allowLargeShrink,
            confirmed: args.confirmed === true,
            confirmToken: args.confirmToken,
          },
        ) as never
      }

      // 1.3) 项目级合稿格式读写（read_format 只读 / edit_format 受控写 _源/格式.json，绝不改动全局格式库）
      if (isProjectFormatAction(action)) {
        return await handleProjectFormatAction(
          { deps, exec, projectDir, projectName, board },
          {
            action,
            formatId: args.formatId,
            resetFormat: args.resetFormat,
            header: args.header,
            footer: args.footer,
            formatPatch: args.formatPatch,
            resetOverrides: args.resetOverrides === true,
            confirmed: args.confirmed === true,
            confirmToken: args.confirmToken,
          },
        ) as never
      }

      // 1.5) 扩展项目动作（Word 配套材料读写生成 / 项目内建章加节与调依赖）
      if (isProjectExtraAction(action)) {
        return handleProjectExtraAction(
          { deps, exec, projectDir, projectName, board },
          {
            action,
            unit: args.unit,
            nodeType: args.nodeType,
            parent: args.parent,
            beforeUnit: args.beforeUnit,
            afterUnit: args.afterUnit,
            insertPosition: args.insertPosition,
            doc: args.doc,
            prepend: args.prepend,
            children: args.children,
            title: args.title,
            prompt: args.prompt,
            content: args.content,
            mode: args.mode === 'fixed' || args.mode === 'generated' ? args.mode : undefined,
            deps: args.deps,
            externalDeps: args.externalDeps,
            tags: args.tags,
            deliverableId: args.deliverableId,
            deliverableTitle: args.deliverableTitle,
            slotKey: args.slotKey,
            maxChars: args.maxChars,
            confirmed: args.confirmed,
            confirmToken: args.confirmToken,
          },
        )
      }

      // 1.6) P0 高频核心项目操作（合稿与成品 / 元数据 / 大纲与指令 / 审定与质量流 / 跨节批量替换）
      if (isProjectOpsAction(action)) {
        return await handleProjectOpsAction(
          { deps, exec, projectDir, projectName, board },
          {
            action,
            unit: args.unit,
            units: args.units,
            scopeUnits: args.scopeUnits,
            parent: args.parent,
            beforeUnit: args.beforeUnit,
            afterUnit: args.afterUnit,
            index: args.index,
            title: args.title,
            prompt: args.prompt,
            reset: args.reset,
            note: args.note,
            reasons: args.reasons,
            regen: args.regen,
            autoRun: args.autoRun,
            file: args.file,
            newName: args.newName,
            autoSign: args.autoSign,
            trackChanges: args.trackChanges,
            baseline: args.baseline,
            revisionAuthor: args.revisionAuthor,
            withPdf: args.withPdf,
            refreshToc: args.refreshToc,
            formatId: typeof args.formatId === 'string' ? args.formatId : undefined,
            includeCover: args.includeCover,
            includeToc: args.includeToc,
            exportFormat: args.exportFormat,
            deliverableId: args.deliverableId,
            deliverableTitle: args.deliverableTitle,
            projectName: args.projectName,
            renameDir: args.renameDir,
            category: args.category,
            starred: args.starred,
            scenario: args.scenario,
            query: args.query,
            replacement: args.replacement,
            caseSensitive: args.caseSensitive,
            includeSvg: args.includeSvg,
            keepConfirmed: args.keepConfirmed,
            imageWidth: args.imageWidth as number | null | undefined,
            imageAlign: args.imageAlign as 'left' | 'center' | 'right' | null | undefined,
            imageRotate: args.imageRotate as 0 | 90 | 180 | 270 | null | undefined,
            confirmed: args.confirmed === true,
            confirmToken: args.confirmToken,
          },
        ) as never
      }

      // 2) attach_material（将白名单聊天附件正规入库至项目 素材库/ 并可选绑定到节点或章的 inputs）
      if (action === 'attach_material') {
        return await handleAttachMaterialAction({
          deps,
          board,
          projectDir,
          projectName,
          filesRaw: args.files,
          unitsRaw: args.units,
          chapterRaw: args.chapter,
          confirmed: args.confirmed === true,
          confirmToken: args.confirmToken,
          exec,
        }) as never
      }

      // 2.2) extract_pdf_images（将白名单扫描件 PDF 按页提取为标准 PNG/JPG 落盘至 _源/媒体/，可选同步写入目标节点正文）
      if (action === 'extract_pdf_images') {
        return await handleExtractPdfImagesAction({
          deps,
          board,
          projectDir,
          projectName,
          fileRaw: args.file,
          pagesRaw: args.pages,
          pageBreakRaw: args.pageBreak,
          unitRaw: args.unit,
          insertModeRaw: args.insertMode,
          noteRaw: args.note,
          confirmed: args.confirmed === true,
          confirmToken: args.confirmToken,
          exec,
        }) as never
      }

      // 2.5) fill_form（多表单智能路由 + 严格字段校验 + 可选 submit=true 正式提交）
      if (action === 'fill_form') {
        return await handleFillFormAction({
          deps,
          board,
          projectDir,
          projectName,
          unitArg: String(args.unit ?? ''),
          rawFields: args.fields,
          rawTables: args.tables,
          submit: args.submit === true,
          confirmed: args.confirmed === true,
          confirmToken: args.confirmToken,
          exec,
        }) as never
      }

      // 3) create_deliverable（新建 Word 或 PPT 配套材料）
      if (action === 'create_deliverable') {
        const title = String(args.deliverableTitle ?? '').trim()
        if (title === '') return { ok: false, action, error: 'create_deliverable 需要提供非空的 deliverableTitle（配套材料名称）' }
        const kind = args.deliverableKind === 'ppt' ? 'ppt' : 'doc'
        const themeId: PptThemeId = isPptThemeId(args.themeId) ? args.themeId : 'gov-blue'
        const aspect: PptAspectRatio = isPptAspectRatio(args.aspect) ? args.aspect : '16:9'
        let initialPptDeck: PptDeck | null = null
        if (kind === 'ppt' && Array.isArray(args.slides) && args.slides.length > 0) {
          if (args.slides.length > 40) {
            return { ok: false, action, project: projectDir, name: projectName, error: `create_deliverable 单次最多支持 40 页 PPT（当前传入 ${args.slides.length} 页）` }
          }
          const builtDeck = normalizePptDeck({
            schemaVersion: 1,
            title,
            themeId,
            aspect,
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
          { projectDir, title, kind, themeId, aspect, ...(initialPptDeck != null ? { initialPptDeck } : {}) },
          args.confirmed === true,
          args.confirmToken,
          buildConfirmTargetKey('create_deliverable', projectDir, kind, title),
        )
        if (!cdGuard.ok) {
          const bypassPrefix = cdGuard.blockedBypass ? '【已拦截未授权直接落盘】' : ''
          const previewText = initialPptDeck != null
            ? `${bypassPrefix}将在项目《${projectName}》中新建 PPT 汇报配套材料《${title}》（${aspect}，共 ${initialPptDeck.slides.length} 页，主题：${themeId}，确认后直接写入全部内容）`
            : `${bypassPrefix}将在项目《${projectName}》中新建 ${kind === 'ppt' ? `PPT 汇报（${aspect}）` : 'Word 文档'}配套材料《${title}》`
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
            const deckToWrite = initialPptDeck ?? createDefaultPptDeck(title, { themeId, aspect, defaultSourceUnitIds: [] })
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
        if (pptOp !== 'set_theme' && pptOp !== 'set_aspect' && pptOp !== 'add_slide' && pptOp !== 'update_slide' && pptOp !== 'replace_slides') {
          return { ok: false, action, project: projectDir, name: projectName, error: 'edit_ppt 必须指定 pptOp（set_theme / set_aspect / add_slide / update_slide / replace_slides）' }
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
        } else if (pptOp === 'set_aspect') {
          if (!isPptAspectRatio(args.aspect)) {
            return { ok: false, action, project: projectDir, name: projectName, error: 'set_aspect 需要合法的 aspect（16:9 / 16:10 / 4:3）' }
          }
          nextDeck = normalizePptDeck({ ...currentDeck, aspect: args.aspect }, unit.title)
          opSummary = `将 PPT《${currentDeck.title}》画面比例从「${currentDeck.aspect}」切换为「${args.aspect}」（不改动任何页面内容）`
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
          const nextAspect: PptAspectRatio = isPptAspectRatio(args.aspect) ? args.aspect : currentDeck.aspect
          const nextTitle = typeof args.deliverableTitle === 'string' && args.deliverableTitle.trim() !== ''
            ? args.deliverableTitle.trim()
            : currentDeck.title
          nextDeck = normalizePptDeck({
            schemaVersion: 1,
            title: nextTitle,
            themeId: nextTheme,
            aspect: nextAspect,
            slides: args.slides,
          }, nextTitle)
          opSummary = `重构 PPT《${nextDeck.title}》全套页纲（${currentDeck.slides.length} 页 → ${nextDeck.slides.length} 页，比例：${nextDeck.aspect}，主题：${nextDeck.themeId}）`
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
          buildConfirmTargetKey('edit_ppt', projectDir, unit.id),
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
        const syncForms = args.syncForms !== false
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
          { projectDir, overwriteCustom, addPrereqs, syncForms },
          args.confirmed === true,
          args.confirmToken,
          buildConfirmTargetKey('match_library', projectDir),
        )
        if (!matchGuard.ok) {
          const pre = matchBoardUnitsToLibrary({
            dir: projectDir,
            board,
            nodesDir,
            dryRun: true,
            overwriteCustom,
          })
          const formPre = syncForms
            ? syncBoardFormsFromLibrary({ board, nodesDir, dryRun: true })
            : { dryRun: true, nodesDir, formsScanned: 0, formsUpdated: 0, fieldsAdded: 0, updatedFormTitles: [], updatedUnitIds: [] }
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
          const formSyncNote = formPre.formsUpdated > 0
            ? (formPre.fieldsAdded > 0
              ? `，并同步补齐 ${formPre.formsUpdated} 张表单共 ${formPre.fieldsAdded} 个新增字段/表格（${formPre.updatedFormTitles.join('、')}），已填数据零改动`
              : `，并同步补齐 ${formPre.formsUpdated} 张表单的字段选项/表格列定义（${formPre.updatedFormTitles.join('、')}），已填数据零改动`)
            : ''
          const unitById = new Map(board.nodes.map((n) => [n.id, n]))
          const affectedIdSet = new Set<string>()
          const affectedUnits: Array<ReturnType<typeof toUnitCandidate>> = []
          for (const it of pre.items) {
            if (!it.willApply || affectedIdSet.has(it.unitId)) continue
            const u = unitById.get(it.unitId)
            if (u != null) {
              affectedIdSet.add(it.unitId)
              affectedUnits.push(toUnitCandidate(u))
            }
          }
          for (const fid of formPre.updatedUnitIds) {
            if (affectedIdSet.has(fid)) continue
            const u = unitById.get(fid)
            if (u != null) {
              affectedIdSet.add(fid)
              affectedUnits.push(toUnitCandidate(u))
            }
          }
          const hasAnyChange = pre.willApply > 0 || willAddPrereqs > 0 || formPre.formsUpdated > 0
          const preview = (hasAnyChange
            ? (pre.willApply > 0 || willAddPrereqs > 0
              ? `将为项目《${projectName}》中 ${pre.willApply} 个节点补齐同名节点库写作指令、技能与验收标准（共命中 ${pre.matched} 节${pre.skippedCustom > 0 ? `，保护并跳过 ${pre.skippedCustom} 个已有自定义指令的节点` : ''}）${prereqNote}${formSyncNote}；绝不改动已有正文与确认状态`
              : `将为项目《${projectName}》${formSyncNote.replace(/^，并/, '')}；绝不改动已有正文与确认状态`)
            : `项目《${projectName}》当前没有需要补齐节点库指令或表单字段的节点（扫描正文 ${pre.scanned} 节、命中 ${pre.matched} 节${pre.skippedCustom > 0 ? `，其中 ${pre.skippedCustom} 节已有自定义指令已跳过` : ''}${syncForms ? `；检查表单 ${formPre.formsScanned} 张，均已最新` : ''}）${prereqNote}`)
            + confirmBlockSuffix(matchGuard)
          return {
            ok: true,
            action,
            needsConfirmation: true,
            confirmToken: matchGuard.confirmToken,
            project: projectDir,
            name: projectName,
            affectedCount: pre.willApply + willAddPrereqs + formPre.formsUpdated,
            affectedUnits: affectedUnits.slice(0, 30),
            matchedCount: pre.matched,
            appliedCount: 0,
            skippedCustomCount: pre.skippedCustom,
            missingPrereqs,
            prereqsAdded: 0,
            formsScanned: formPre.formsScanned,
            formsUpdated: 0,
            fieldsAdded: 0,
            updatedFormTitles: formPre.updatedFormTitles,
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
          const formRes = syncForms
            ? syncBoardFormsFromLibrary({ board: fresh.board, nodesDir, dryRun: false })
            : { dryRun: false, nodesDir, formsScanned: 0, formsUpdated: 0, fieldsAdded: 0, updatedFormTitles: [], updatedUnitIds: [] }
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
          const affectedIdSet = new Set<string>()
          const affectedUnits: Array<ReturnType<typeof toUnitCandidate>> = []
          for (const it of res.items) {
            if (!it.willApply || affectedIdSet.has(it.unitId)) continue
            const u = unitById.get(it.unitId)
            if (u != null) {
              affectedIdSet.add(it.unitId)
              affectedUnits.push(toUnitCandidate(u))
            }
          }
          for (const fid of formRes.updatedUnitIds) {
            if (affectedIdSet.has(fid)) continue
            const u = unitById.get(fid)
            if (u != null) {
              affectedIdSet.add(fid)
              affectedUnits.push(toUnitCandidate(u))
            }
          }
          if (res.applied > 0 || prereqsAdded > 0 || formRes.formsUpdated > 0) {
            const saved = save(projectDir, fresh.board, { actor: 'chat:tool-match-library' })
            appendEvent(projectDir, {
              kind: 'board_edit',
              mode: 'match_library',
              applied: res.applied,
              skippedCustom: res.skippedCustom,
              ...(prereqsAdded > 0 ? { prereqsAdded } : {}),
              ...(formRes.formsUpdated > 0 ? { formsUpdated: formRes.formsUpdated, fieldsAdded: formRes.fieldsAdded } : {}),
              version: saved.version,
            })
            invalidateStateSnapshot(projectDir)
          }
          return { ok: true as const, res, formRes, affectedUnits, missingPrereqs: !hasBoardPrereqNodes(fresh.board), prereqsAdded, prereqTitles }
        })
        if (!matchedOut.ok) return { ok: false, action, error: matchedOut.error }
        if (matchedOut.res.applied > 0 || matchedOut.prereqsAdded > 0 || matchedOut.formRes.formsUpdated > 0) {
          try { deps.cloudDaemon?.notifyLocalProjectWrite(projectDir) } catch { /* ignore */ }
        }
        const prereqDoneMsg = matchedOut.prereqsAdded > 0
          ? `，并已补齐前置环节 ${matchedOut.prereqsAdded} 项（${matchedOut.prereqTitles.join('、')}，不进正文合稿）`
          : ''
        const formDoneMsg = matchedOut.formRes.formsUpdated > 0
          ? (matchedOut.formRes.fieldsAdded > 0
            ? `，同步补齐 ${matchedOut.formRes.formsUpdated} 张表单共 ${matchedOut.formRes.fieldsAdded} 个新增字段/表格（${matchedOut.formRes.updatedFormTitles.join('、')}），已填数据零改动`
            : `，同步补齐 ${matchedOut.formRes.formsUpdated} 张表单的字段选项/表格列定义（${matchedOut.formRes.updatedFormTitles.join('、')}），已填数据零改动`)
          : ''
        const anyApplied = matchedOut.res.applied > 0 || matchedOut.prereqsAdded > 0 || matchedOut.formRes.formsUpdated > 0
        return {
          ok: true,
          action,
          needsConfirmation: false,
          project: projectDir,
          name: projectName,
          affectedCount: matchedOut.res.applied + matchedOut.prereqsAdded + matchedOut.formRes.formsUpdated,
          affectedUnits: matchedOut.affectedUnits.slice(0, 30),
          matchedCount: matchedOut.res.matched,
          appliedCount: matchedOut.res.applied,
          skippedCustomCount: matchedOut.res.skippedCustom,
          missingPrereqs: matchedOut.missingPrereqs,
          prereqsAdded: matchedOut.prereqsAdded,
          formsScanned: matchedOut.formRes.formsScanned,
          formsUpdated: matchedOut.formRes.formsUpdated,
          fieldsAdded: matchedOut.formRes.fieldsAdded,
          updatedFormTitles: matchedOut.formRes.updatedFormTitles,
          preview: anyApplied
            ? (matchedOut.res.applied > 0 || matchedOut.prereqsAdded > 0
              ? `已为项目《${projectName}》的 ${matchedOut.res.applied} 个节点补齐同名节点库写作指令、技能与验收标准${matchedOut.res.skippedCustom > 0 ? `（跳过 ${matchedOut.res.skippedCustom} 个已有自定义指令节点）` : ''}${prereqDoneMsg}${formDoneMsg}，未改动任何正文与确认状态`
              : `已为项目《${projectName}》${formDoneMsg.replace(/^，/, '')}，未改动任何正文与确认状态`)
            : `项目《${projectName}》没有需要补齐的节点或表单字段（命中 ${matchedOut.res.matched} 节，跳过自定义指令 ${matchedOut.res.skippedCustom} 节${syncForms ? `，检查表单 ${matchedOut.formRes.formsScanned} 张` : ''}）`,
          uiAction: {
            kind: 'open_project',
            label: `查看项目「${projectName}」`,
            project: projectDir,
            name: projectName,
          },
        }
      }

      // 3.6) set_unit_template（项目级固定模板写入 / 切形态 / 恢复继承节点库模板）
      if (action === 'set_unit_template') {
        const resolvedUnit = resolveUnitInBoard(board, args.unit ?? '')
        if (!resolvedUnit.ok) {
          return { ok: false, action, error: resolvedUnit.error, unitCandidates: resolvedUnit.candidates }
        }
        const target = resolvedUnit.unit
        if (target.type !== 'task') {
          return { ok: false, action, project: projectDir, name: projectName, error: `模块节点不能配置固定模板：${target.title}（${target.id}）` }
        }
        if (isFormUnit(target)) {
          return { ok: false, action, project: projectDir, name: projectName, error: `节点「${target.title}（${target.id}）」是表单节点，不支持配置固定模板` }
        }
        if (!isSafeTemplateId(target.id)) {
          return { ok: false, action, project: projectDir, name: projectName, error: `节点 ID 非法，不能写入模板覆盖文件：${target.id}` }
        }

        const hasContent = typeof args.content === 'string'
        const content: string = typeof args.content === 'string' ? args.content : ''
        const reset = args.reset === true
        const modeReq = args.mode === 'fixed' || args.mode === 'generated' ? args.mode : undefined
        if (args.mode !== undefined && modeReq === undefined) {
          return { ok: false, action, project: projectDir, name: projectName, error: 'mode 仅支持 fixed 或 generated' }
        }
        if (!hasContent && !reset && modeReq === undefined) {
          return { ok: false, action, project: projectDir, name: projectName, error: 'set_unit_template 至少需要提供 content、mode 或 reset=true 之一' }
        }
        if (reset && hasContent && content.trim() !== '') {
          return { ok: false, action, project: projectDir, name: projectName, error: 'reset=true 与非空 content 不能同时传入' }
        }
        if (hasContent) {
          const bytes = Buffer.byteLength(content, 'utf8')
          if (bytes > TEMPLATE_MAX_BYTES) {
            return { ok: false, action, project: projectDir, name: projectName, error: `固定模板正文超长（${bytes} 字节，上限 ${TEMPLATE_MAX_BYTES} 字节）` }
          }
        }
        if ((isUnitBusy(projectDir, target.id) || target.status === 'doing') && modeReq !== undefined) {
          return { ok: false, action, project: projectDir, name: projectName, error: `节点「${target.title}（${target.id}）」正在生成中，请先等待完成或中止后再切换模式` }
        }

        let tplSummaryText: string | undefined
        let missingVars: string[] = []
        let tplWarnings: string[] = []
        if (hasContent && content.trim() !== '') {
          const sc = deps.resolveScenario?.(board) ?? resolveBoardScenario(board, deps.scenarioRoots)
          const scriptVars = buildScriptVars({ project: projectDir, board, unit: target, scenario: sc })
          const precheck = inspectFixedTemplateSummary(content, scriptVars)
          if (!precheck.ok) {
            return { ok: false, action, project: projectDir, name: projectName, unitId: target.id, error: `固定模板语法错误：${precheck.error}` }
          }
          tplSummaryText = precheck.summaryText
          missingVars = precheck.missingVars
          tplWarnings = precheck.warnings
        }

        const willReset = reset || (hasContent && content.trim() === '')
        const tplGuard = checkLibraryConfirmGuard(
          exec,
          'project:set_unit_template',
          { projectDir, unitId: target.id, hasContent, content: hasContent ? content : null, mode: modeReq ?? null, reset: willReset },
          args.confirmed === true,
          args.confirmToken,
          buildConfirmTargetKey('set_unit_template', projectDir, target.id),
        )
        if (!tplGuard.ok) {
          const ops: string[] = []
          let tplBaseSummary = tplSummaryText ?? ''
          if (tplSummaryText != null && tplWarnings.length > 0) {
            const hintIdx = tplSummaryText.indexOf('；提示：')
            tplBaseSummary = hintIdx >= 0 ? tplSummaryText.slice(0, hintIdx) : tplSummaryText
          }
          if (willReset) {
            ops.push('清除项目级固定模板覆盖并恢复继承节点库模板')
          } else if (hasContent) {
            ops.push(`写入项目级固定模板覆盖（${content.trim().length} 字；${tplBaseSummary}）`)
          }
          if (modeReq !== undefined) {
            ops.push(`切换执行方式为 ${modeReq === 'fixed' ? '固定模板（fixed）' : '生成类（generated）'}`)
          }
          const missingTip = missingVars.length > 0
            ? '。【提示】存在未填变量，派工前请先在项目信息表单补齐或改用 {{变量|兜底值}}'
            : ''
          const aiWarnTip = tplWarnings.length > 0
            ? `。【优化提示】${tplWarnings.join('；')}`
            : ''
          return {
            ok: true,
            action,
            needsConfirmation: true,
            confirmToken: tplGuard.confirmToken,
            project: projectDir,
            name: projectName,
            unitId: target.id,
            affectedCount: 1,
            affectedUnits: [toUnitCandidate(target)],
            preview: `将为项目《${projectName}》节点「${target.title}（${target.id}）」${ops.join('，')}${missingTip}${aiWarnTip}${confirmBlockSuffix(tplGuard)}`,
          }
        }

        const tplWriteRes = await withLock(projectDir, () => {
          const fresh = load(projectDir)
          const node = fresh.board.nodes.find((n) => n.id === target.id)
          if (node == null) return { ok: false as const, error: '节点不存在：' + target.id }
          if (node.type !== 'task') return { ok: false as const, error: '模块节点不能配置固定模板：' + target.id }
          if (isFormUnit(node)) return { ok: false as const, error: '表单节点不支持配置固定模板：' + target.id }
          const freshCmd = (node.cmd ?? '').trim()
          const now = new Date().toISOString()
          if (modeReq === 'fixed') {
            const safeCmd = freshCmd !== '' ? freshCmd : ('snippet:' + node.id.replace(/[^A-Za-z0-9._-]/g, '_'))
            node.mode = 'fixed'
            node.cmd = safeCmd
            node.waitsHuman = false
          } else if (modeReq === 'generated') {
            node.mode = 'generated'
            delete node.cmd
            node.waitsHuman = false
          } else if (hasContent && content.trim() !== '' && node.mode === 'fixed' && freshCmd === '') {
            node.cmd = 'snippet:' + node.id.replace(/[^A-Za-z0-9._-]/g, '_')
          }
          node.updatedAt = now

          let bytes = 0
          let removed = false
          if (willReset) {
            removed = removeProjectTemplateText(projectDir, node.id)
            appendEvent(projectDir, { kind: 'unit_template', id: node.id, bytes: 0, mode: 'reset' })
          } else if (hasContent) {
            bytes = writeProjectTemplateText(projectDir, node.id, content)
            appendEvent(projectDir, { kind: 'unit_template', id: node.id, bytes, mode: 'save' })
          } else if (modeReq !== undefined) {
            appendEvent(projectDir, { kind: 'unit_template', id: node.id, mode: node.mode ?? 'generated', action: 'switch' })
          }

          save(projectDir, fresh.board, { actor: 'im:set-unit-template' })
          invalidateStateSnapshot(projectDir)
          return { ok: true as const, node, bytes, removed }
        })
        if (!tplWriteRes.ok) return { ok: false, action, project: projectDir, name: projectName, error: tplWriteRes.error }
        try { deps.cloudDaemon?.notifyLocalProjectWrite(projectDir) } catch { /* ignore */ }
        deps.log?.('host tool set_unit_template', {
          project: projectDir,
          unitId: target.id,
          mode: tplWriteRes.node.mode ?? 'generated',
          reset: willReset,
          bytes: tplWriteRes.bytes,
        })
        const doneParts: string[] = []
        if (willReset) {
          doneParts.push(tplWriteRes.removed ? '已清除项目级固定模板覆盖并恢复继承节点库模板' : '已确认恢复继承节点库模板（原本无独立覆盖文件）')
        } else if (hasContent) {
          doneParts.push(`已保存项目级固定模板覆盖（${tplWriteRes.bytes} 字节${tplSummaryText ? `；${tplSummaryText}` : ''}）`)
        }
        if (modeReq !== undefined) {
          doneParts.push(`执行方式已设为 ${modeReq === 'fixed' ? '固定模板（fixed）' : '生成类（generated）'}`)
        }
        return {
          ok: true,
          action,
          needsConfirmation: false,
          project: projectDir,
          name: projectName,
          unitId: target.id,
          affectedCount: 1,
          affectedUnits: [toUnitCandidate(tplWriteRes.node)],
          preview: `节点「${target.title}（${target.id}）」${doneParts.join('，')}`,
          uiAction: {
            kind: 'open_unit',
            label: `在工作台定位节点「${target.title}」`,
            project: projectDir,
            name: projectName,
            unitId: target.id,
          },
        }
      }

      // 3.6b) test_unit_script（纯只读内存干跑直出脚本，不写盘、不改板子、无需二次确认）
      if (action === 'test_unit_script') {
        const resolvedUnit = resolveUnitInBoard(board, args.unit ?? '')
        if (!resolvedUnit.ok) {
          return { ok: false, action, error: resolvedUnit.error, unitCandidates: resolvedUnit.candidates }
        }
        const target = resolvedUnit.unit
        const rawCode = typeof args.code === 'string'
          ? args.code
          : (typeof args.scriptText === 'string' ? args.scriptText : (typeof args.content === 'string' ? args.content : undefined))
        const scriptDeps = {
          stateDir: deps.stateDir,
          dataRoot: deps.dataRoot,
          sharedRoot: deps.sharedRoot,
          dialogsRoot: deps.dialogsRoot,
          projectRoot: deps.projectRoot,
          scenarioRoots: deps.scenarioRoots,
          driver: deps.driver,
          cloudDaemon: deps.cloudDaemon,
          log: deps.log ?? (() => {}),
        } as unknown as RouteDeps
        const runRes = await dryRunProjectUnitScript(scriptDeps, {
          project: projectDir,
          id: target.id,
          code: rawCode,
        })
        if ('code' in runRes) {
          return { ok: false, action, project: projectDir, name: projectName, unitId: target.id, error: runRes.error }
        }
        return {
          ok: runRes.ok,
          action,
          needsConfirmation: false,
          project: projectDir,
          name: projectName,
          unitId: target.id,
          ...(runRes.error != null ? { error: runRes.error } : {}),
          scriptTest: {
            ok: runRes.ok,
            elapsedMs: runRes.elapsedMs,
            logs: runRes.logs,
            ...(runRes.mainOutput != null ? { mainOutput: runRes.mainOutput } : {}),
            products: runRes.products,
            ...(runRes.error != null ? { error: runRes.error } : {}),
            ...(runRes.line != null ? { line: runRes.line } : {}),
            ...(runRes.column != null ? { column: runRes.column } : {}),
          },
          preview: runRes.ok
            ? `试运行通过（${runRes.elapsedMs}ms，主产物 ${runRes.mainOutput?.bytes ?? 0}B，附加产物 ${runRes.products.length} 个）；如结果符合预期，可继续调用 set_unit_script 正式写入节点。`
            : `试运行失败：${runRes.error ?? '脚本执行异常'}`,
        }
      }

      // 3.6c) set_unit_script（项目级直出脚本写入 / 切为脚本直出 / 恢复继承节点库脚本）
      if (action === 'set_unit_script') {
        const resolvedUnit = resolveUnitInBoard(board, args.unit ?? '')
        if (!resolvedUnit.ok) {
          return { ok: false, action, error: resolvedUnit.error, unitCandidates: resolvedUnit.candidates }
        }
        const target = resolvedUnit.unit
        if (target.type !== 'task') {
          return { ok: false, action, project: projectDir, name: projectName, error: `模块节点不能配置直出脚本：${target.title}（${target.id}）` }
        }
        if (isFormUnit(target)) {
          return { ok: false, action, project: projectDir, name: projectName, error: `节点「${target.title}（${target.id}）」是表单节点，不支持切换为脚本直出` }
        }
        if (!isSafeUnitScriptFileId(target.id)) {
          return { ok: false, action, project: projectDir, name: projectName, error: `节点 ID 非法，不能写入脚本覆盖文件：${target.id}` }
        }
        const rawCode = typeof args.code === 'string'
          ? args.code
          : (typeof args.scriptText === 'string' ? args.scriptText : (typeof args.content === 'string' ? args.content : undefined))
        const hasCode = rawCode !== undefined
        const codeStr = rawCode ?? ''
        const reset = args.reset === true
        const modeReq = args.mode === 'script' || args.mode === 'fixed' || args.mode === 'generated'
          ? args.mode
          : undefined
        if (args.mode !== undefined && modeReq === undefined) {
          return { ok: false, action, project: projectDir, name: projectName, error: 'mode 仅支持 script / fixed / generated' }
        }
        if (!hasCode && !reset && modeReq === undefined) {
          return { ok: false, action, project: projectDir, name: projectName, error: 'set_unit_script 至少需要提供 code / scriptText、mode 或 reset=true 之一' }
        }
        if (hasCode && !reset && codeStr.trim() !== '') {
          const bytes = Buffer.byteLength(codeStr, 'utf8')
          if (bytes > SCRIPT_MAX_BYTES) {
            return { ok: false, action, project: projectDir, name: projectName, error: `直出脚本超长（${bytes} 字节，上限 ${SCRIPT_MAX_BYTES} 字节）` }
          }
          const syn = validateUnitScriptSyntax(codeStr)
          if (!syn.ok) {
            return { ok: false, action, project: projectDir, name: projectName, unitId: target.id, error: syn.error ?? '直出脚本语法错误' }
          }
        }
        if ((isUnitBusy(projectDir, target.id) || target.status === 'doing') && modeReq !== undefined) {
          return { ok: false, action, project: projectDir, name: projectName, error: `节点「${target.title}（${target.id}）」正在运行中，请先中止后再切换类型` }
        }
        const willReset = reset || (hasCode && codeStr.trim() === '')
        const scriptGuard = checkLibraryConfirmGuard(
          exec,
          'project:set_unit_script',
          { projectDir, unitId: target.id, hasCode, code: hasCode ? codeStr : null, mode: modeReq ?? null, reset: willReset },
          args.confirmed === true,
          args.confirmToken,
          buildConfirmTargetKey('set_unit_script', projectDir, target.id),
        )
        if (!scriptGuard.ok) {
          const ops: string[] = []
          if (willReset) ops.push('清除项目级直出脚本覆盖并恢复继承节点库脚本')
          else if (hasCode) ops.push(`写入项目级直出脚本（${codeStr.split(/\r?\n/).length} 行，${Buffer.byteLength(codeStr, 'utf8')} 字节，已通过语法校验）`)
          if (modeReq !== undefined) {
            ops.push(`切换执行方式为 ${modeReq === 'script' ? '脚本直出（script）' : modeReq === 'fixed' ? '固定模板（fixed）' : '生成类（generated）'}`)
          }
          return {
            ok: true,
            action,
            needsConfirmation: true,
            confirmToken: scriptGuard.confirmToken,
            project: projectDir,
            name: projectName,
            unitId: target.id,
            affectedCount: 1,
            affectedUnits: [toUnitCandidate(target)],
            preview: `将为项目《${projectName}》节点「${target.title}（${target.id}）」${ops.join('，')}${confirmBlockSuffix(scriptGuard)}`,
          }
        }
        const scriptDeps = {
          stateDir: deps.stateDir,
          dataRoot: deps.dataRoot,
          sharedRoot: deps.sharedRoot,
          dialogsRoot: deps.dialogsRoot,
          projectRoot: deps.projectRoot,
          scenarioRoots: deps.scenarioRoots,
          driver: deps.driver,
          cloudDaemon: deps.cloudDaemon,
          log: deps.log ?? (() => {}),
        } as unknown as RouteDeps
        const saveRes = await saveProjectUnitScript(scriptDeps, {
          project: projectDir,
          id: target.id,
          code: hasCode ? codeStr : undefined,
          reset: willReset,
          mode: modeReq,
          actor: 'im:set-unit-script',
        })
        if (!saveRes.ok) {
          return { ok: false, action, project: projectDir, name: projectName, unitId: target.id, error: saveRes.error }
        }
        return {
          ok: true,
          action,
          needsConfirmation: false,
          project: projectDir,
          name: projectName,
          unitId: target.id,
          affectedCount: 1,
          affectedUnits: [toUnitCandidate(target)],
          preview: willReset
            ? `已恢复项目《${projectName}》节点「${target.title}（${target.id}）」继承节点库脚本。`
            : `已保存项目《${projectName}》节点「${target.title}（${target.id}）」的直出脚本（${saveRes.bytes} 字节，cmd=${saveRes.cmd}）。`,
          uiAction: {
            kind: 'open_unit',
            label: `在工作台定位节点「${target.title}」`,
            project: projectDir,
            name: projectName,
            unitId: target.id,
          },
        }
      }

      // 3.6d) reset_unit_library（全类型节点按节点库整节重置：清覆盖文件并还原库定义形态，保留表单已填数据）
      if (action === 'reset_unit_library') {
        const resolvedUnit = resolveUnitInBoard(board, args.unit ?? '')
        if (!resolvedUnit.ok) {
          return { ok: false, action, error: resolvedUnit.error, unitCandidates: resolvedUnit.candidates }
        }
        const target = resolvedUnit.unit
        if (target.type !== 'task') {
          return { ok: false, action, project: projectDir, name: projectName, error: `模块节点不能按节点库重置：${target.title}（${target.id}）` }
        }
        if (isUnitBusy(projectDir, target.id) || target.status === 'doing') {
          return { ok: false, action, project: projectDir, name: projectName, error: `节点「${target.title}（${target.id}）」正在运行中，请先中止后再按节点库重置` }
        }
        const resetDeps = {
          stateDir: deps.stateDir,
          dataRoot: deps.dataRoot,
          sharedRoot: deps.sharedRoot,
          dialogsRoot: deps.dialogsRoot,
          projectRoot: deps.projectRoot,
          scenarioRoots: deps.scenarioRoots,
          driver: deps.driver,
          cloudDaemon: deps.cloudDaemon,
          log: deps.log ?? (() => {}),
        } as unknown as RouteDeps
        const presetRes = await readProjectUnitLibraryPreset(resetDeps, projectDir, target.id)
        if (!presetRes.ok) {
          return { ok: false, action, project: projectDir, name: projectName, unitId: target.id, error: presetRes.error }
        }
        if (!presetRes.hasLibraryDef) {
          return {
            ok: false,
            action,
            project: projectDir,
            name: projectName,
            unitId: target.id,
            error: '该节点在节点库中没有对应预设定义，无法按节点库重置',
          }
        }
        const kindLabelMap: Record<string, string> = {
          generated: '生成类',
          fixed: '固定模板',
          script: '脚本直出',
          form: '表单',
        }
        const libKindText = kindLabelMap[presetRes.libraryKind ?? ''] ?? String(presetRes.libraryKind ?? '默认')
        const resetGuard = checkLibraryConfirmGuard(
          exec,
          'project:reset_unit_library',
          { projectDir, unitId: target.id, libraryKey: presetRes.libraryKey, libraryKind: presetRes.libraryKind },
          args.confirmed === true,
          args.confirmToken,
          buildConfirmTargetKey('reset_unit_library', projectDir, target.id),
        )
        if (!resetGuard.ok) {
          return {
            ok: true,
            action,
            needsConfirmation: true,
            confirmToken: resetGuard.confirmToken,
            project: projectDir,
            name: projectName,
            unitId: target.id,
            affectedCount: 1,
            affectedUnits: [toUnitCandidate(target)],
            preview: `将清除项目《${projectName}》节点「${target.title}（${target.id}）」的本地指令/模板/脚本覆盖并恢复为节点库预设（${libKindText}，${presetRes.libraryKey ?? ''}）${confirmBlockSuffix(resetGuard)}`,
          }
        }
        const resetRes = await resetProjectUnitToLibrary(resetDeps, {
          project: projectDir,
          id: target.id,
          actor: 'im:library-reset',
        })
        if (!resetRes.ok) {
          return { ok: false, action, project: projectDir, name: projectName, unitId: target.id, error: resetRes.error }
        }
        return {
          ok: true,
          action,
          needsConfirmation: false,
          project: projectDir,
          name: projectName,
          unitId: target.id,
          affectedCount: 1,
          affectedUnits: [toUnitCandidate(target)],
          preview: `已将项目《${projectName}》节点「${target.title}（${target.id}）」按节点库重置为「${libKindText}」（${resetRes.libraryKey}）。`,
          uiAction: {
            kind: 'open_unit',
            label: `在工作台定位节点「${target.title}」`,
            project: projectDir,
            name: projectName,
            unitId: target.id,
          },
        }
      }

      // 4) start_run / run_unit / regen_unit（调度类操作）
      const drv = deps.driver != null ? driverWithRunOptions(projectDir, deps.driver) : null
      const nowIso = new Date().toISOString()

      if (action === 'start_run') {
        const unsubmittedForms = listUnsubmittedForms(board, projectDir)
        const unsubmittedFormWarning = formatUnsubmittedFormsWarning(unsubmittedForms)
        const rawScopeUnits = Array.isArray(args.scopeUnits)
          ? args.scopeUnits.map((x) => String(x ?? '').trim()).filter((x) => x !== '')
          : []
        const includeBlocked = args.includeBlocked === true
        const reclaimStale = args.reclaimStale === true
        const isExecutableTask = (u: Unit): boolean =>
          u.type === 'task'
          && u.status !== 'canceled'
          && !isDeliverableNode(board.nodes, u)
          && !isFormUnit(u)
          && u.waitsHuman !== true
        const liveIdSet = new Set(inflight(projectDir).map((x) => x.id))
        const projectRunning = isRunning(projectDir)

        const reclaimStaleIdsForStartRun = async (reclaimIds: string[]): Promise<number> => {
          if (reclaimIds.length === 0 || isRunning(projectDir)) return 0
          let reclaimedCount = 0
          await withLock(projectDir, () => {
            const loaded = load(projectDir)
            if (loaded.errors.length > 0) return
            const liveIds = inflight(projectDir).map((x) => x.id)
            const r = reclaimUnits(loaded.board, { liveIds, ids: reclaimIds, ignoreLease: true })
            reclaimedCount = r.changed.length
            if (r.changed.length > 0) {
              save(projectDir, loaded.board, { actor: 'human:reclaim' })
              invalidateStateSnapshot(projectDir)
              for (const id of r.changed) clearUnitAlert(projectDir, id)
            }
            appendEvent(projectDir, { kind: 'lease_reclaim', ids: r.changed, skipped: r.skipped, by: 'assistant', via: 'start_run' })
          })
          return reclaimedCount
        }

        // 局部开工模式（按章/节展开范围并自动补齐未完成的必要上游可执行前置）
        if (rawScopeUnits.length > 0) {
          const nums = headingNumbersOf(board)
          const nodeById = new Map(board.nodes.map((n) => [n.id, n]))

          const selectedTasks: Unit[] = []
          const selectedIdSet = new Set<string>()
          const coveredChapterIds = new Set<string>()
          for (const q of rawScopeUnits) {
            const hit = resolveNodeOrModuleInBoard(board, q, nums)
            if (!hit.ok) {
              return {
                ok: false,
                action,
                project: projectDir,
                name: projectName,
                error: `局部开工范围项「${q}」无法匹配：${hit.error}`,
                unitCandidates: hit.candidates,
              }
            }
            if (hit.node.type === 'module') {
              coveredChapterIds.add(hit.node.id)
              const tasks = collectModuleTasks(board, hit.node.id).filter(isExecutableTask)
              for (const t of tasks) {
                if (!selectedIdSet.has(t.id)) {
                  selectedIdSet.add(t.id)
                  selectedTasks.push(t)
                }
              }
            } else {
              if (isFormUnit(hit.node)) {
                return { ok: false, action, project: projectDir, name: projectName, error: `节点「${hit.node.title}（${hit.node.id}）」是表单节点，不能直接局部开工，请先用 fill_form 填写草稿` }
              }
              if (hit.node.waitsHuman === true) {
                return { ok: false, action, project: projectDir, name: projectName, error: `节点「${hit.node.title}（${hit.node.id}）」是人工节点，不能自动派工` }
              }
              if (isDeliverableNode(board.nodes, hit.node)) {
                return { ok: false, action, project: projectDir, name: projectName, error: `节点「${hit.node.title}（${hit.node.id}）」是配套材料节点，请改用 generate_deliverable` }
              }
              if (!selectedIdSet.has(hit.node.id)) {
                selectedIdSet.add(hit.node.id)
                selectedTasks.push(hit.node)
              }
              if (hit.node.parent) coveredChapterIds.add(hit.node.parent)
            }
          }

          if (selectedTasks.length === 0) {
            return { ok: false, action, project: projectDir, name: projectName, error: '所选局部开工范围内没有可执行任务节（已自动排除表单、人工节点与配套材料）' }
          }

          // 递归补齐选中范围所依赖的未完成可执行前置节点（已完成节点不重复拉入）
          const extraPrereqTasks: Unit[] = []
          const extraIdSet = new Set<string>()
          const visitedDeps = new Set<string>()
          const walkPrereqs = (u: Unit): void => {
            for (const depId of u.deps ?? []) {
              if (visitedDeps.has(depId)) continue
              visitedDeps.add(depId)
              const dep = nodeById.get(depId)
              if (dep == null || dep.status === 'done' || dep.status === 'canceled') continue
              if (isExecutableTask(dep) && !selectedIdSet.has(dep.id) && !extraIdSet.has(dep.id)) {
                extraIdSet.add(dep.id)
                extraPrereqTasks.push(dep)
              }
              walkPrereqs(dep)
            }
          }
          for (const t of selectedTasks) walkPrereqs(t)

          const allScopeTasks = [...selectedTasks, ...extraPrereqTasks]
          const scopeUnitIds = allScopeTasks.map((u) => u.id)
          const scopedUnblockIds = allScopeTasks.filter((u) => u.status === 'blocked').map((u) => u.id)
          const scopedStaleDoingIds = !projectRunning
            ? allScopeTasks.filter((u) => u.status === 'doing' && !liveIdSet.has(u.id)).map((u) => u.id)
            : []
          const scopedReclaimIds = reclaimStale ? scopedStaleDoingIds : []
          const chapterCount = Math.max(1, coveredChapterIds.size)
          const affectedUnits = allScopeTasks.map((u) => toUnitCandidate(u, nodeById, nums))

          const scopeKeySuffix = (scopedUnblockIds.length > 0 ? ':unblock' : '') + (scopedReclaimIds.length > 0 ? ':reclaim' : '')
          const startGuard = checkLibraryConfirmGuard(
            exec,
            'project:start_run',
            { projectDir, scopeUnitIds, ...(scopedUnblockIds.length > 0 ? { unblockIds: scopedUnblockIds } : {}), ...(scopedReclaimIds.length > 0 ? { reclaimIds: scopedReclaimIds } : {}) },
            args.confirmed === true,
            args.confirmToken,
            buildConfirmTargetKey('start_run', projectDir, [...scopeUnitIds].sort().join(',') + scopeKeySuffix),
          )
          const unitListPreview = selectedTasks.slice(0, 8).map((u) => `${u.id}(${u.title})`).join('、')
            + (selectedTasks.length > 8 ? ` 等 ${selectedTasks.length} 节` : '')
          const prereqNote = extraPrereqTasks.length > 0
            ? `（另含 ${extraPrereqTasks.length} 节未完成必要前置：${extraPrereqTasks.slice(0, 5).map((u) => `${u.id}(${u.title})`).join('、')}）`
            : ''
          const recoveryBits: string[] = []
          if (scopedUnblockIds.length > 0) recoveryBits.push(`含 ${scopedUnblockIds.length} 节阻塞重试`)
          if (scopedReclaimIds.length > 0) recoveryBits.push(`含 ${scopedReclaimIds.length} 节卡死恢复`)
          const recoveryNote = recoveryBits.length > 0 ? `（${recoveryBits.join('、')}）` : ''
          const scopedWarnings: string[] = []
          if (unsubmittedFormWarning !== '') scopedWarnings.push(unsubmittedFormWarning)
          if (scopedStaleDoingIds.length > 0 && !reclaimStale) {
            scopedWarnings.push(`所选范围内有 ${scopedStaleDoingIds.length} 个中断卡在「生成中」的节点，如需免等租约立即恢复并开跑，请传 reclaimStale=true。`)
          }
          if (!startGuard.ok) {
            const warnSuffix = scopedWarnings.length > 0 ? `\n${scopedWarnings.join('\n')}` : ''
            const preview = `将启动项目《${projectName}》局部开工（共 ${scopeUnitIds.length} 节，覆盖 ${chapterCount} 章）${recoveryNote}：${unitListPreview}${prereqNote}${warnSuffix}${confirmBlockSuffix(startGuard)}`
            const confirmDetails: string[] = [
              `项目：${projectName}`,
              `局部开工范围：覆盖 ${chapterCount} 章，共 ${scopeUnitIds.length} 节（选中 ${selectedTasks.length} 节${extraPrereqTasks.length > 0 ? ` + 必要前置 ${extraPrereqTasks.length} 节` : ''}${recoveryBits.length > 0 ? `；${recoveryBits.join('、')}` : ''}）`,
              `目标节清单：${unitListPreview}`,
            ]
            if (extraPrereqTasks.length > 0) {
              confirmDetails.push(`自动补齐前置：${extraPrereqTasks.slice(0, 8).map((u) => `${u.id}(${u.title})`).join('、')}`)
            }
            for (const w of scopedWarnings) confirmDetails.push(w)
            return {
              ok: true,
              action,
              needsConfirmation: true,
              confirmToken: startGuard.confirmToken,
              project: projectDir,
              name: projectName,
              affectedCount: affectedUnits.length,
              affectedUnits: affectedUnits.slice(0, 30),
              ...(scopedWarnings.length > 0 ? { warnings: scopedWarnings } : {}),
              preview,
              uiAction: {
                kind: 'confirm_action',
                label: '确认局部开工',
                confirmToken: startGuard.confirmToken,
                confirmSummary: `局部开工（共 ${scopeUnitIds.length} 节，覆盖 ${chapterCount} 章${recoveryBits.length > 0 ? ` · ${recoveryBits.join('、')}` : ''}）`,
                confirmDetails,
                confirmPreview: preview.slice(0, 160),
                confirmStatus: 'pending',
              },
            }
          }
          if (drv == null) return { ok: false, action, error: '当前运行环境未注入调度驱动（driver），无法启动派工' }
          if (isAutoRunning(projectDir)) return { ok: false, action, error: '该项目已有一轮自动派工正在运行中' }
          if (isAbortRequested(projectDir)) return { ok: false, action, error: '该项目当前正在中止中，暂不可派工' }
          await reclaimStaleIdsForStartRun(scopedReclaimIds)
          const notifyRunRefresh = (): void => {
            try { invalidateStateSnapshot(projectDir) } catch { /* ignore */ }
            try { emitImEvent(projectDir, { type: 'thread_updated', boardChanged: true }) } catch { /* ignore */ }
          }
          notifyRunRefresh()
          void runWave(projectDir, Number.MAX_SAFE_INTEGER, drv, undefined, {
            autoContinue: true,
            scopeIds: scopeUnitIds,
            ...(scopedUnblockIds.length > 0 ? { unblockIds: scopedUnblockIds } : {}),
          })
            .then(() => {
              notifyRunRefresh()
            })
            .catch((e: unknown) => {
              deps.log?.('host tool start_run (scoped) failed', { project: projectDir, scopeCount: scopeUnitIds.length, error: e instanceof Error ? e.message : String(e) })
              notifyRunRefresh()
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
            preview: `已启动项目《${projectName}》局部开工（共 ${scopeUnitIds.length} 节，覆盖 ${chapterCount} 章）${recoveryNote}：${unitListPreview}${prereqNote}`,
            uiAction: {
              kind: 'open_project',
              label: `查看「${projectName}」实时进度`,
              project: projectDir,
              name: projectName,
            },
          }
        }

        const readyIds = drv != null
          ? (() => {
            const pools = allDispatchIds(board, drv, nowIso)
            return [...new Set([...pools.generate, ...pools.script])]
          })()
          : board.nodes
            .filter((n) => n.type === 'task' && !isDeliverableNode(board.nodes, n) && !isFormUnit(n) && (n.status === 'planned' || n.status === 'ready'))
            .map((n) => n.id)
        const allBlockedTasks = board.nodes.filter((u) => isExecutableTask(u) && u.status === 'blocked')
        const allStaleDoingTasks = !projectRunning
          ? board.nodes.filter((u) => isExecutableTask(u) && u.status === 'doing' && !liveIdSet.has(u.id))
          : []
        const fullUnblockIds = includeBlocked ? allBlockedTasks.map((u) => u.id) : []
        const fullReclaimIds = reclaimStale ? allStaleDoingTasks.map((u) => u.id) : []
        const affectedIdList = [...new Set([...readyIds, ...fullUnblockIds, ...fullReclaimIds])]
        const affectedUnits = affectedIdList
          .map((id) => board.nodes.find((n) => n.id === id))
          .filter((n): n is Unit => n != null)
          .map((u) => toUnitCandidate(u))

        const fullWarnings: string[] = []
        if (unsubmittedFormWarning !== '') fullWarnings.push(unsubmittedFormWarning)
        if (allBlockedTasks.length > 0 && !includeBlocked) {
          fullWarnings.push(`当前有 ${allBlockedTasks.length} 个阻塞（失败暂停）节点，常规开工不会自动重试；如需一并干净重试并续跑下游，请传 includeBlocked=true。`)
        }
        if (allStaleDoingTasks.length > 0 && !reclaimStale) {
          fullWarnings.push(`当前有 ${allStaleDoingTasks.length} 个因上次中断卡在「生成中」的节点；如需立即免等租约恢复并续跑，请传 reclaimStale=true。`)
        }
        const fullRecoveryBits: string[] = []
        if (fullUnblockIds.length > 0) fullRecoveryBits.push(`含 ${fullUnblockIds.length} 节阻塞重试`)
        if (fullReclaimIds.length > 0) fullRecoveryBits.push(`含 ${fullReclaimIds.length} 节卡死恢复`)
        const fullRecoveryNote = fullRecoveryBits.length > 0 ? `（${fullRecoveryBits.join('、')}）` : ''
        const fullKeySuffix = (includeBlocked ? ':unblock' : '') + (reclaimStale ? ':reclaim' : '')

        const startGuard = checkLibraryConfirmGuard(
          exec,
          'project:start_run',
          { projectDir, ...(includeBlocked ? { includeBlocked: true } : {}), ...(reclaimStale ? { reclaimStale: true } : {}) },
          args.confirmed === true,
          args.confirmToken,
          buildConfirmTargetKey('start_run', projectDir, '*' + fullKeySuffix),
        )
        if (!startGuard.ok) {
          const warnSuffix = fullWarnings.length > 0 ? `\n${fullWarnings.join('\n')}` : ''
          const preview = (affectedUnits.length > 0
            ? `将启动项目《${projectName}》自动派工，当前就绪/待恢复节点 ${affectedUnits.length} 个${fullRecoveryNote}`
            : `项目《${projectName}》当前暂无就绪可派节点（可能已全部完成或存在未填前置表单/阻塞节点）`)
            + warnSuffix
            + confirmBlockSuffix(startGuard)
          return {
            ok: true,
            action,
            needsConfirmation: true,
            confirmToken: startGuard.confirmToken,
            project: projectDir,
            name: projectName,
            affectedCount: affectedUnits.length,
            affectedUnits: affectedUnits.slice(0, 30),
            ...(fullWarnings.length > 0 ? { warnings: fullWarnings } : {}),
            preview,
          }
        }
        if (drv == null) return { ok: false, action, error: '当前运行环境未注入调度驱动（driver），无法启动派工' }
        if (isAutoRunning(projectDir)) return { ok: false, action, error: '该项目已有一轮自动派工正在运行中' }
        if (isAbortRequested(projectDir)) return { ok: false, action, error: '该项目当前正在中止中，暂不可派工' }
        await reclaimStaleIdsForStartRun(fullReclaimIds)
        const notifyFullRunRefresh = (): void => {
          try { invalidateStateSnapshot(projectDir) } catch { /* ignore */ }
          try { emitImEvent(projectDir, { type: 'thread_updated', boardChanged: true }) } catch { /* ignore */ }
        }
        notifyFullRunRefresh()
        void runWave(projectDir, Number.MAX_SAFE_INTEGER, drv, undefined, {
          autoContinue: true,
          ...(fullUnblockIds.length > 0 ? { unblockIds: fullUnblockIds } : {}),
        })
          .then(() => {
            notifyFullRunRefresh()
          })
          .catch((e: unknown) => {
            deps.log?.('host tool start_run failed', { project: projectDir, error: e instanceof Error ? e.message : String(e) })
            notifyFullRunRefresh()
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
          preview: `已启动项目《${projectName}》自动派工（当前就绪/待恢复 ${affectedUnits.length} 节）${fullRecoveryNote}`,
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
          : (() => {
            const plan = planDispatch({
              board,
              params: { ...DEFAULT_DISPATCH_PARAMS, generate: Number.MAX_SAFE_INTEGER, audit: 0 },
              now: nowIso,
            })
            const readySet = new Set([...plan.generate, ...plan.script])
            return readySet.has(target.id) || canUnblockForDispatch(board, target)
          })()
        if (!canRun) {
          let reason = '当前节点类型不支持直接派工'
          if (target.status === 'done') {
            reason = '已完成，如需重跑请使用 regen_unit'
          } else if (target.status === 'canceled') {
            reason = '节点已取消'
          } else if ((target.output ?? '').trim() === '') {
            reason = '缺少产物路径 output'
          } else {
            const byId = new Map(board.nodes.map((n) => [n.id, n]))
            const unmetLabels: string[] = []
            for (const depId of new Set(target.deps ?? [])) {
              const dep = byId.get(depId)
              if (dep == null || blocksDownstream(fromUnit(dep))) {
                const label = dep != null && (dep.title ?? '').trim() !== '' ? dep.title.trim() : depId
                unmetLabels.push(label)
              }
            }
            if (unmetLabels.length > 0) {
              const head = unmetLabels.slice(0, 3).join('、')
              reason = '前置依赖未完成：' + head + (unmetLabels.length > 3 ? ` 等 ${unmetLabels.length} 项` : '')
            }
          }
          return { ok: false, action, error: `节点「${target.title}（${target.id}）」当前不可直接派工（${reason}）` }
        }
        const runGuard = checkLibraryConfirmGuard(
          exec,
          'project:run_unit',
          { projectDir, unitId: target.id },
          args.confirmed === true,
          args.confirmToken,
          buildConfirmTargetKey('run_unit', projectDir, target.id),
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
        const notifyUnitRunRefresh = (): void => {
          try { invalidateStateSnapshot(projectDir) } catch { /* ignore */ }
          try { emitImEvent(projectDir, { type: 'thread_updated', unitId: target.id, boardChanged: true }) } catch { /* ignore */ }
        }
        notifyUnitRunRefresh()
        void runWave(projectDir, 1, drv, [target.id])
          .then(() => {
            notifyUnitRunRefresh()
          })
          .catch((e: unknown) => {
            deps.log?.('host tool run_unit failed', { project: projectDir, unitId: target.id, error: e instanceof Error ? e.message : String(e) })
            notifyUnitRunRefresh()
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
        buildConfirmTargetKey('regen_unit', projectDir, target.id),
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
        const notifyRegenRefresh = (): void => {
          try { invalidateStateSnapshot(projectDir) } catch { /* ignore */ }
          try { emitImEvent(projectDir, { type: 'thread_updated', unitId: target.id, boardChanged: true }) } catch { /* ignore */ }
        }
        notifyRegenRefresh()
        void runWave(projectDir, 1, drv, [target.id])
          .then(() => {
            notifyRegenRefresh()
          })
          .catch((e: unknown) => {
            deps.log?.('host tool regen_unit failed', { project: projectDir, unitId: target.id, error: e instanceof Error ? e.message : String(e) })
            notifyRegenRefresh()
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
