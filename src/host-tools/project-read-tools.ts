/**
 * 工作台助手项目检视与批注验算工具：项目列表、目录树快照、节点/章正文读取、节点补充记录追加与表格公式纯 TS 验算。
 */
import { existsSync } from 'node:fs'
import { basename } from 'node:path'
import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import { outputAbs } from '../artifact.js'
import { imageMediaTypeOf } from '../attach.js'
import { DEFAULT_DISPATCH_PARAMS } from '../dispatch.js'
import { allDispatchIds, driverWithRunOptions, emitImEvent, saveUnitNoteEntry } from '../driver.js'
import { externalDepStatusLabel, resolveExternalDeps, type ExternalBoardCache } from '../externaldeps.js'
import { formOutputRel, readFormDraft, readFormFullValues, stripDeprecatedCoverField } from '../form.js'
import { isProjectInfoForm } from '../formschema.js'
import { recalculateMarkdownTables } from '../formula.js'
import { readInstructionText } from '../instruction.js'
import { libraryTemplateOf, openLibraryWithFallback, templatePromptOf, type LibraryView } from '../libview.js'
import { resolveMaterials } from '../materials.js'
import { formatOrigInput, getOriginalMeta, parseOrigInputId, setActiveOriginalsDataRoot } from '../originals.js'
import { headingNumbersOf } from '../outline.js'
import { planDispatch } from '../pools.js'
import { invalidateStateSnapshot } from '../routes/state.js'
import { resolveBoardScenario } from '../scenario.js'
import { isDeliverableNode, type Board, type Unit } from '../schema.js'
import { listTemplateVars, resolveSnippetDir } from '../snippet.js'
import {
  SCRIPT_CMD_PREFIX,
  collectUnitScriptDepsSummary,
  isScriptCmd,
  readLibraryScriptText,
  readProjectScriptText,
  scriptIdOfCmd,
} from '../scriptrunner.js'
import { UNIT_SCRIPT_COMPACT_HINT } from './node-authoring-guide.js'
import { load, readAllEvents } from '../store.js'
import { agentCwdOf, allocateCharBudgets, assertNotScopedSubagent, castImageAttachmentRef, collectActiveNotesByUnit, collectModuleTasks, computeBoardStats, formatUnitCandidateLine, headingNumOf, hostAssetRootOf, type HostToolsDeps, imageAttachmentRefSchema, imageMetaSchema, inspectMarkdownFormulaDetails, listRegisteredProjects, type NormalizedImageRef, parseQueryNumAndTitle, projectCandidateSchema, type ProjectProgressStats, readUnitOutputText, resolveNodeOrModuleInBoard, resolveRegisteredProject, resolveUnitInBoard, textBlock, uiActionSchema, type UnitCandidate, unitCandidateSchema } from './shared.js'
import { buildConfirmTargetKey, checkImRequiredConfirmGuard, confirmBlockSuffix, formatConfirmPendingFooter } from './confirm-guard.js'
import { listUnsubmittedForms } from './project-form-materials.js'
import { listProjectWorkspaceFiles, readUnitOutputOrFixedTemplate } from './project-search-tools.js'

const boundOriginalRefSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    ref: { type: 'string', required: true },
    id: { type: 'string', required: true },
    title: { type: 'string', required: true },
    fileName: { type: 'string', required: true },
    kind: { type: 'string', required: true },
    bytes: { type: 'integer', required: true },
    exists: { type: 'boolean', required: true },
  },
} as const

const projectBoundOriginalSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    ref: { type: 'string', required: true },
    id: { type: 'string', required: true },
    title: { type: 'string', required: true },
    fileName: { type: 'string', required: true },
    kind: { type: 'string', required: true },
    bytes: { type: 'integer', required: true },
    exists: { type: 'boolean', required: true },
    unitIds: { type: 'array', required: true, items: { type: 'string' } },
  },
} as const

interface BoundOriginalRefView {
  ref: string
  id: string
  title: string
  fileName: string
  kind: string
  bytes: number
  exists: boolean
}

interface ProjectBoundOriginalView extends BoundOriginalRefView {
  unitIds: string[]
}

const externalDepItemSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    projectName: { type: 'string', required: true },
    unitId: { type: 'string', required: true },
    unitTitle: { type: 'string', required: true },
    status: { type: 'string', required: true },
    statusLabel: { type: 'string', required: true },
    warning: { type: 'string', required: true },
    files: {
      type: 'array',
      required: true,
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          rel: { type: 'string', required: true },
          kind: { type: 'string', required: true },
          exists: { type: 'boolean', required: true },
          bytes: { type: 'integer', required: true },
        },
      },
    },
  },
} as const

interface ExternalDepToolView {
  projectName: string
  unitId: string
  unitTitle: string
  status: string
  statusLabel: string
  warning: string
  files: Array<{ rel: string; kind: string; exists: boolean; bytes: number }>
}

function resolveUnitExternalDepsView(
  projectDir: string,
  unit: Pick<Unit, 'externalDeps'>,
  dataRoot: string,
  boardCache?: ExternalBoardCache,
): ExternalDepToolView[] {
  if (!Array.isArray(unit.externalDeps) || unit.externalDeps.length === 0) return []
  return resolveExternalDeps(projectDir, unit.externalDeps, {
    currentProject: projectDir,
    dataRoot,
    boardCache,
  }).map((r) => ({
    projectName: r.resolvedProjectName,
    unitId: r.ref.unitId,
    unitTitle: r.unitTitle,
    status: r.status,
    statusLabel: externalDepStatusLabel(r.status),
    warning: r.warning,
    files: r.files.map((f) => ({
      rel: f.rel,
      kind: f.kind,
      exists: f.exists,
      bytes: f.bytes,
    })),
  }))
}

function renderExternalDepsLines(items: readonly ExternalDepToolView[], headingPrefix = '##'): string[] {
  if (items.length === 0) return []
  const lines = [`${headingPrefix} 跨项目只读依赖（${items.length} 项）`]
  for (const item of items) {
    const warnPart = item.warning !== '' ? ` ｜ 提醒：${item.warning}` : ''
    const availFiles = item.files.filter((f) => f.exists)
    const filesPart = availFiles.length > 0
      ? availFiles.map((f) => `${f.rel}（${f.kind}，${f.bytes} B）`).join('、')
      : '（暂无可用产物文件）'
    lines.push(`- 《${item.projectName}》· ${item.unitTitle}（${item.unitId}）｜ 状态：${item.statusLabel}${warnPart} ｜ 可用产物：${filesPart}`)
  }
  return lines
}

function formatOriginalBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

function collectUnitBoundOriginals(dataRoot: string, unit: Pick<Unit, 'inputs'>): BoundOriginalRefView[] {
  const out: BoundOriginalRefView[] = []
  const seen = new Set<string>()
  for (const raw of unit.inputs ?? []) {
    const id = parseOrigInputId(String(raw ?? ''))
    if (id == null || seen.has(id)) continue
    seen.add(id)
    const meta = getOriginalMeta(dataRoot, id)
    out.push({
      ref: formatOrigInput(id),
      id,
      title: meta?.title ?? id,
      fileName: meta?.fileName ?? id,
      kind: meta?.kind ?? 'other',
      bytes: meta?.bytes ?? 0,
      exists: meta != null,
    })
  }
  return out
}

function collectProjectBoundOriginals(dataRoot: string, nodes: readonly Unit[]): ProjectBoundOriginalView[] {
  const byId = new Map<string, { view: BoundOriginalRefView; unitIds: string[]; unitSet: Set<string> }>()
  for (const n of nodes) {
    for (const raw of n.inputs ?? []) {
      const id = parseOrigInputId(String(raw ?? ''))
      if (id == null) continue
      let entry = byId.get(id)
      if (entry == null) {
        const meta = getOriginalMeta(dataRoot, id)
        entry = {
          view: {
            ref: formatOrigInput(id),
            id,
            title: meta?.title ?? id,
            fileName: meta?.fileName ?? id,
            kind: meta?.kind ?? 'other',
            bytes: meta?.bytes ?? 0,
            exists: meta != null,
          },
          unitIds: [],
          unitSet: new Set<string>(),
        }
        byId.set(id, entry)
      }
      if (!entry.unitSet.has(n.id)) {
        entry.unitSet.add(n.id)
        entry.unitIds.push(n.id)
      }
    }
  }
  return [...byId.values()].map((e) => ({ ...e.view, unitIds: e.unitIds }))
}

export function buildListProjectsTool(deps: HostToolsDeps): ToolDefinition {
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

export function buildProjectSnapshotTool(deps: HostToolsDeps): ToolDefinition {
  return defineTool({
    name: 'solution_project_snapshot',
    description: '读取指定或当前方案项目的精简全景快照：带章节编号的目录树进度、实时双池调度就绪摘要与未提交前置表单提醒、项目各节点已绑定的全局「文件管理（orig:<id>）」参考文件汇总、未确认/待补节点列表、项目信息表单字段值摘要、当前项目真实可用模板变量目录（templateVars），以及项目内 成果/、_源/ 等工作区文件清单（自动排除版本快照目录；传入 fileQuery 时会穿透扫描 _源/媒体/）。project 可省略（自动按当前会话所在项目目录匹配）；支持通过 query 按章节编号前缀（如 "4.4" / "4.4.5"）、章节/节点标题或 ID 精准过滤目录树，通过 fileQuery / fileLimit 按路径、文件名或扩展名（如 ".xlsx"、".svg"、"成果"、"_源/媒体"）筛选工作区文件清单。仅传 fileQuery（未传 query / includeAllOutline）时默认启用 filesOnly 精简返回。只读。',
    parameters: {
      project: { type: 'string', description: '可选：目标项目路径标识或唯一项目名称（支持模糊匹配）；省略时自动按当前会话所在项目目录匹配' },
      query: { type: 'string', description: '可选：按章节编号前缀（如 "4.4" / "4.4.5"）、节点标题、ID 或所属父章节模糊过滤目录树，自动附带祖先链与命中章节的全部子孙节点' },
      includeAllOutline: { type: 'boolean', description: '可选：总节点超过 500 时是否返回更多目录项（默认 false，仅先返回全部章节骨架以节省上下文）' },
      fileQuery: { type: 'string', description: '可选：按路径、文件名或扩展名忽略大小写子串过滤项目文件清单（如 ".xlsx"、".svg"、"素材库"、"成果"、"_源/媒体"；会穿透扫描 _源/媒体/）' },
      fileLimit: { type: 'integer', description: '可选：工作区文件清单最多返回条目数（范围 1–200，默认 40）' },
      filesOnly: { type: 'boolean', description: '可选：仅返回项目基础进度与匹配的文件清单，省略目录树、表单摘要与模板变量以节省上下文；当仅传 fileQuery 而未传 query / includeAllOutline 时默认自动启用' },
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
          fileQuery: { type: 'string' },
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
          dispatchSummary: {
            type: 'object',
            additionalProperties: false,
            properties: {
              readyTotal: { type: 'integer', required: true },
              readyGenerate: { type: 'integer', required: true },
              readyScript: { type: 'integer', required: true },
              unsubmittedFormsCount: { type: 'integer', required: true },
              unsubmittedFormTitles: { type: 'array', required: true, items: { type: 'string' } },
            },
          },
          boundOriginals: {
            type: 'array',
            items: projectBoundOriginalSchema,
          },
          externalDepsSummary: {
            type: 'object',
            additionalProperties: false,
            properties: {
              unitCount: { type: 'integer', required: true },
              refCount: { type: 'integer', required: true },
              warningCount: { type: 'integer', required: true },
              warnings: {
                type: 'array',
                required: true,
                items: {
                  type: 'object',
                  additionalProperties: false,
                  properties: {
                    unitId: { type: 'string', required: true },
                    unitTitle: { type: 'string', required: true },
                    sourceProjectName: { type: 'string', required: true },
                    sourceUnitTitle: { type: 'string', required: true },
                    status: { type: 'string', required: true },
                    warning: { type: 'string', required: true },
                  },
                },
              },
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
                status: { type: 'string', required: true },
                confirmed: { type: 'boolean', required: true },
                scalarFieldCount: { type: 'integer', required: true },
                tableFields: {
                  type: 'array',
                  required: true,
                  items: {
                    type: 'object',
                    additionalProperties: false,
                    properties: {
                      key: { type: 'string', required: true },
                      label: { type: 'string', required: true },
                      rowCount: { type: 'integer', required: true },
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
          templateVars: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                key: { type: 'string', required: true },
                label: { type: 'string', required: true },
                currentValue: { type: 'string', required: true },
              },
            },
          },
          workspaceFiles: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                rel: { type: 'string', required: true },
                bytes: { type: 'integer', required: true },
                isSummary: { type: 'boolean' },
                count: { type: 'integer' },
                label: { type: 'string' },
              },
            },
          },
          workspaceFilesTotal: { type: 'integer' },
          workspaceFilesTruncated: { type: 'boolean' },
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
        const ds = value.dispatchSummary
        const lines = [
          `# 方案项目快照：${value.name ?? ''}`,
          `- 路径标识：${value.project ?? ''}`,
          `- 场景：${value.scenario || '未指定'}`,
          `- 进度：总计 ${st.totalNodes} 节 ｜ 已完成 ${st.done}（待确认 ${st.pendingConfirm}）｜ 进行中 ${st.doing} ｜ 阻塞 ${st.blocked} ｜ 待生成 ${st.pending}`,
          ...(ds != null
            ? [
              `- 实时调度就绪：可派工 ${ds.readyTotal} 节（写手生成池 ${ds.readyGenerate} 节 / 固定模板与脚本池 ${ds.readyScript} 节）`
              + (ds.unsubmittedFormsCount > 0
                ? ` ｜ ⚠️ 未提交前置表单 ${ds.unsubmittedFormsCount} 张（${ds.unsubmittedFormTitles.slice(0, 6).join('、')}${ds.unsubmittedFormsCount > 6 ? ` 等 ${ds.unsubmittedFormsCount} 张` : ''}）`
                : ' ｜ 前置表单已全部提交'),
            ]
            : []),
          ...(value.externalDepsSummary != null
            ? [
              `- 跨项目只读依赖：${value.externalDepsSummary.unitCount} 个节点共引用 ${value.externalDepsSummary.refCount} 项`
              + (value.externalDepsSummary.warningCount > 0
                ? ` ｜ ⚠️ ${value.externalDepsSummary.warningCount} 项未就绪或缺失`
                : ' ｜ 全部就绪'),
            ]
            : []),
          ...(value.query ? [`- 目录过滤：${value.query}`] : []),
        ]

        if (value.externalDepsSummary != null && value.externalDepsSummary.warnings.length > 0) {
          lines.push('', `## 跨项目只读依赖提醒（共 ${value.externalDepsSummary.warningCount} 项，不阻塞派工）`)
          for (const w of value.externalDepsSummary.warnings) {
            lines.push(`- [${w.unitId}] ${w.unitTitle} ← 《${w.sourceProjectName}》· ${w.sourceUnitTitle}：${w.warning}`)
          }
        }

        if (value.formSummary != null && value.formSummary.length > 0) {
          lines.push('', `## 项目信息表单摘要（共 ${value.formSummary.length} 张）`)
          for (const fs of value.formSummary) {
            const stTag = `${fs.status}${fs.confirmed ? '/已确认提交' : '/未提交'}`
            lines.push(`### ${fs.unitTitle}（${fs.unitId}，状态：${stTag}，标量字段 ${fs.scalarFieldCount} 项${fs.tableFields.length > 0 ? `，动态表格 ${fs.tableFields.length} 张` : ''}）`)
            if (fs.tableFields.length > 0) {
              for (const tf of fs.tableFields) {
                const cols = tf.columns.map((c) => `${c.label}(${c.key})`).join('、')
                lines.push(`- [动态表格] ${tf.label}（\`${tf.key}\`）：当前 ${tf.rowCount} 行 ｜ 列：${cols}`)
              }
            }
            if (fs.fields.length === 0) {
              lines.push('- （尚未填写字段）')
            } else {
              for (const f of fs.fields) {
                lines.push(`- ${f.label}：${f.value}`)
              }
            }
          }
        }

        if (value.templateVars != null && value.templateVars.length > 0) {
          lines.push('', `## 可用模板变量目录（共 ${value.templateVars.length} 项）`)
          for (const v of value.templateVars) {
            lines.push(`- ${v.label}（{{${v.key}}}）：${v.currentValue !== '' ? v.currentValue : '（未填）'}`)
          }
        }

        if (value.boundOriginals != null && value.boundOriginals.length > 0) {
          lines.push('', `## 关联参考文件（文件管理，共 ${value.boundOriginals.length} 项）`)
          for (const bo of value.boundOriginals) {
            const sizeText = bo.exists ? formatOriginalBytes(bo.bytes) : '缺失'
            lines.push(`- \`${bo.ref}\` **${bo.title}**（${bo.fileName} · ${bo.kind} · ${sizeText}）｜ 绑定节点：${bo.unitIds.join('、')}`)
          }
        }

        if (value.workspaceFiles != null && value.workspaceFiles.length > 0) {
          const total = value.workspaceFilesTotal ?? value.workspaceFiles.length
          const filterTag = value.fileQuery ? `，筛选：${value.fileQuery}` : ''
          lines.push('', `## 项目文件与素材清单（展示 ${value.workspaceFiles.length}${value.workspaceFilesTruncated ? ` / 共 ${total}` : ''} 项${filterTag}）`)
          for (const wf of value.workspaceFiles) {
            if (wf.isSummary === true && wf.label) {
              lines.push(`- ${wf.label}`)
            } else {
              lines.push(`- ${wf.rel}（${wf.bytes} B）`)
            }
          }
          if (value.workspaceFilesTruncated === true) {
            lines.push(`> [文件清单已截断] 共 ${total} 项，仅展示前 ${value.workspaceFiles.length} 项；可传 \`fileQuery\` 按文件名或后缀（如 ".xlsx"、"素材库"）精准筛选，或调大 \`fileLimit\`（上限 200）。`)
          }
          lines.push('> 提示：以上 `.docx/.doc/.xlsx/.pdf/.pptx/.md/.png/.jpg` 等文件均可直接传给 `solution_read_attachment` 安全读取（图片会自动附带原图视觉块）。')
        } else if (value.fileQuery) {
          lines.push('', `## 项目文件与素材清单（筛选：${value.fileQuery}，共 0 项）`, `- 未找到与「${value.fileQuery}」匹配的工作区文件。`)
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
      const dataRoot = hostAssetRootOf(deps)
      setActiveOriginalsDataRoot(dataRoot)
      const stats = computeBoardStats(board)
      const nowIso = new Date().toISOString()
      const dispatchPools = deps.driver != null
        ? allDispatchIds(board, driverWithRunOptions(projectDir, deps.driver), nowIso)
        : (() => {
          const plan = planDispatch({
            board,
            params: { ...DEFAULT_DISPATCH_PARAMS, generate: Number.MAX_SAFE_INTEGER, audit: 0 },
            now: nowIso,
          })
          return { generate: plan.generate, script: plan.script }
        })()
      const unsubmittedForms = listUnsubmittedForms(board, projectDir)
      const dispatchSummary = {
        readyTotal: new Set([...dispatchPools.generate, ...dispatchPools.script]).size,
        readyGenerate: dispatchPools.generate.length,
        readyScript: dispatchPools.script.length,
        unsubmittedFormsCount: unsubmittedForms.length,
        unsubmittedFormTitles: unsubmittedForms.slice(0, 10).map((f) => f.title),
      }
      const mainNodes = board.nodes.filter((n) => n.status !== 'canceled' && !isDeliverableNode(board.nodes, n))
      const allBoundOriginals = collectProjectBoundOriginals(dataRoot, mainNodes)
      let externalDepsSummary:
        | {
          unitCount: number
          refCount: number
          warningCount: number
          warnings: Array<{
            unitId: string
            unitTitle: string
            sourceProjectName: string
            sourceUnitTitle: string
            status: string
            warning: string
          }>
        }
        | undefined
      const extUnits = mainNodes.filter((n) => n.type === 'task' && Array.isArray(n.externalDeps) && n.externalDeps.length > 0)
      if (extUnits.length > 0) {
        const extCache: ExternalBoardCache = new Map()
        let refCount = 0
        let warningCount = 0
        const warnings: Array<{
          unitId: string
          unitTitle: string
          sourceProjectName: string
          sourceUnitTitle: string
          status: string
          warning: string
        }> = []
        for (const u of extUnits) {
          const resolvedList = resolveExternalDeps(projectDir, u.externalDeps, {
            currentProject: projectDir,
            dataRoot,
            boardCache: extCache,
          })
          refCount += resolvedList.length
          for (const r of resolvedList) {
            if (r.warning !== '') {
              warningCount += 1
              if (warnings.length < 15) {
                warnings.push({
                  unitId: u.id,
                  unitTitle: u.title,
                  sourceProjectName: r.resolvedProjectName,
                  sourceUnitTitle: r.unitTitle,
                  status: r.status,
                  warning: r.warning,
                })
              }
            }
          }
        }
        externalDepsSummary = {
          unitCount: extUnits.length,
          refCount,
          warningCount,
          warnings,
        }
      }
      const queryStr = typeof args.query === 'string' ? args.query.trim() : ''
      const fileQueryStr = typeof args.fileQuery === 'string' ? args.fileQuery.trim() : ''
      const fileLimitNum = typeof args.fileLimit === 'number' && Number.isFinite(args.fileLimit)
        ? Math.max(1, Math.min(200, Math.floor(args.fileLimit)))
        : undefined
      const effectiveFilesOnly = args.filesOnly === true
        || (args.filesOnly !== false && fileQueryStr !== '' && queryStr === '' && args.includeAllOutline !== true)

      if (effectiveFilesOnly) {
        const wsFiles = listProjectWorkspaceFiles(projectDir, {
          ...(fileQueryStr !== '' ? { query: fileQueryStr } : {}),
          ...(fileLimitNum !== undefined ? { limit: fileLimitNum } : {}),
        })
        const fqLower = fileQueryStr.toLowerCase()
        const filteredOriginals = fqLower !== ''
          ? allBoundOriginals.filter((o) =>
            o.ref.toLowerCase().includes(fqLower)
            || o.title.toLowerCase().includes(fqLower)
            || o.fileName.toLowerCase().includes(fqLower)
            || o.kind.toLowerCase().includes(fqLower),
          )
          : allBoundOriginals
        return {
          ok: true,
          project: projectDir,
          name: resolved.entry.name,
          scenario: resolved.entry.scenario,
          ...(fileQueryStr !== '' ? { fileQuery: fileQueryStr } : {}),
          stats,
          dispatchSummary,
          ...(externalDepsSummary != null ? { externalDepsSummary } : {}),
          ...(filteredOriginals.length > 0 ? { boundOriginals: filteredOriginals } : {}),
          ...(wsFiles.files.length > 0 || fileQueryStr !== '' ? {
            workspaceFiles: wsFiles.files,
            workspaceFilesTotal: wsFiles.totalCount,
            workspaceFilesTruncated: wsFiles.truncated,
          } : {}),
        }
      }

      const notesByUnit = collectActiveNotesByUnit(readAllEvents(projectDir))
      const nums = headingNumbersOf(board)

      const nodeById = new Map(mainNodes.map((n) => [n.id, n]))
      const childrenByParent = new Map<string, Unit[]>()
      for (const n of mainNodes) {
        const pid = n.parent ?? ''
        const arr = childrenByParent.get(pid) ?? []
        arr.push(n)
        childrenByParent.set(pid, arr)
      }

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
        .slice(0, 20)

      const formSummary = formNodes.map((fn) => {
        const form = stripDeprecatedCoverField(fn.form!)
        const full = readFormFullValues(projectDir, form, fn.id, formOutputRel(fn))
        const draft = readFormDraft(projectDir, fn.id)
        const values = { ...full.values, ...(draft?.values ?? {}) }
        const tables = { ...full.tables, ...(draft?.tables ?? {}) }
        const fields: Array<{ key: string; label: string; value: string }> = []
        const tableFields: Array<{ key: string; label: string; rowCount: number; columns: Array<{ key: string; label: string }> }> = []
        let scalarFieldCount = 0
        for (const f of form.fields) {
          if (f.type === 'table') {
            const rows = tables[f.key] ?? []
            tableFields.push({
              key: f.key,
              label: f.label,
              rowCount: rows.length,
              columns: (f.columns ?? []).map((c) => ({ key: c.key, label: c.label })),
            })
            if (rows.length > 0 && fields.length < 50) {
              fields.push({ key: f.key, label: f.label, value: `共 ${rows.length} 行` })
            }
          } else {
            scalarFieldCount += 1
            const v = String(values[f.key] ?? '').trim()
            if (v !== '' && fields.length < 50) {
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
          status: fn.status,
          confirmed: fn.confirmed === true,
          scalarFieldCount,
          tableFields,
          fields,
        }
      })

      const scenario = deps.resolveScenario?.(board) ?? resolveBoardScenario(board, deps.scenarioRoots)
      const sampleUnit: Unit = mainNodes.find((n) => n.type === 'task') ?? {
        id: 'u001',
        type: 'task',
        parent: null,
        title: '示例节点',
        status: 'planned',
        deps: [],
        acceptance: [],
        scope: [],
      }
      const templateVars = listTemplateVars({ project: projectDir, board, unit: sampleUnit, scenario })
        .slice(0, 60)
        .map((v) => ({
          key: v.key,
          label: v.label,
          currentValue: v.currentValue.length > 60 ? v.currentValue.slice(0, 60) + '…' : v.currentValue,
        }))

      const wsFiles = listProjectWorkspaceFiles(projectDir, {
        ...(fileQueryStr !== '' ? { query: fileQueryStr } : {}),
        ...(fileLimitNum !== undefined ? { limit: fileLimitNum } : {}),
      })

      return {
        ok: true,
        project: projectDir,
        name: resolved.entry.name,
        scenario: resolved.entry.scenario,
        ...(queryStr !== '' ? { query: queryStr } : {}),
        ...(fileQueryStr !== '' ? { fileQuery: fileQueryStr } : {}),
        stats,
        dispatchSummary,
        ...(externalDepsSummary != null ? { externalDepsSummary } : {}),
        ...(allBoundOriginals.length > 0 ? { boundOriginals: allBoundOriginals } : {}),
        outline,
        outlineTruncated,
        pendingOrUnconfirmed,
        formSummary,
        templateVars,
        ...(wsFiles.files.length > 0 || fileQueryStr !== '' ? {
          workspaceFiles: wsFiles.files,
          workspaceFilesTotal: wsFiles.totalCount,
          workspaceFilesTruncated: wsFiles.truncated,
        } : {}),
      }
    },
  })
}

const unitSpecSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    mode: { type: 'string', required: true },
    deps: {
      type: 'array',
      required: true,
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          id: { type: 'string', required: true },
          title: { type: 'string', required: true },
          status: { type: 'string', required: true },
          confirmed: { type: 'boolean', required: true },
        },
      },
    },
    externalDeps: { type: 'array', items: externalDepItemSchema },
    output: { type: 'string', required: true },
    skills: { type: 'array', required: true, items: { type: 'string' } },
    acceptance: { type: 'array', required: true, items: { type: 'string' } },
    promptSummary: { type: 'string', required: true },
    promptTruncated: { type: 'boolean' },
  },
} as const

const formSpecSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    title: { type: 'string', required: true },
    intro: { type: 'string' },
    materials: { type: 'string' },
    fields: {
      type: 'array',
      required: true,
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          key: { type: 'string', required: true },
          label: { type: 'string', required: true },
          type: { type: 'string', required: true },
          required: { type: 'boolean', required: true },
          unit: { type: 'string' },
          options: { type: 'array', items: { type: 'string' } },
          value: { type: 'string', required: true },
          valueSource: { type: 'string', required: true },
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
          rowCount: { type: 'integer', required: true },
          valueSource: { type: 'string', required: true },
          columns: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                key: { type: 'string', required: true },
                label: { type: 'string', required: true },
                type: { type: 'string', required: true },
                required: { type: 'boolean', required: true },
                unit: { type: 'string' },
                options: { type: 'array', items: { type: 'string' } },
              },
            },
          },
        },
      },
    },
  },
} as const

interface UnitSpecView {
  mode: string
  deps: Array<{ id: string; title: string; status: string; confirmed: boolean }>
  externalDeps?: ExternalDepToolView[]
  output: string
  skills: string[]
  acceptance: string[]
  promptSummary: string
  promptTruncated?: boolean
}

interface FormSpecView {
  title: string
  intro?: string
  materials?: string
  fields: Array<{
    key: string
    label: string
    type: string
    required: boolean
    unit?: string
    options?: string[]
    value: string
    valueSource: string
  }>
  tableFields: Array<{
    key: string
    label: string
    required: boolean
    rowCount: number
    valueSource: string
    columns: Array<{
      key: string
      label: string
      type: string
      required: boolean
      unit?: string
      options?: string[]
    }>
  }>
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
    boundOriginals: { type: 'array', items: boundOriginalRefSchema },
    unitSpec: unitSpecSchema,
    formSpec: formSpecSchema,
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
    boundOriginals: { type: 'array', items: boundOriginalRefSchema },
    unitSpec: unitSpecSchema,
    formSpec: formSpecSchema,
    sections: { type: 'array', items: moduleSectionSchema },
  },
} as const

function buildUnitSpecView(
  projectDir: string,
  board: Board,
  unit: Unit,
  deps: HostToolsDeps,
  opts: {
    promptMaxChars: number
    boardById: ReadonlyMap<string, Unit>
    libCache: { loaded: boolean; lib: LibraryView | null }
    dataRoot: string
    extBoardCache?: ExternalBoardCache
  },
): UnitSpecView {
  const mode: 'form' | 'fixed' | 'generated' = unit.form != null
    ? 'form'
    : (unit.mode === 'fixed' ? 'fixed' : 'generated')
  const depItems = (unit.deps ?? []).map((depId) => {
    const d = opts.boardById.get(depId)
    return d != null
      ? { id: d.id, title: d.title, status: d.status, confirmed: d.confirmed === true }
      : { id: depId, title: '（未找到）', status: 'missing', confirmed: false }
  })
  const externalDeps = resolveUnitExternalDepsView(projectDir, unit, opts.dataRoot, opts.extBoardCache)
  const output = (unit.output ?? '').trim() || (unit.form != null ? formOutputRel(unit) : '')
  const skills = Array.isArray(unit.skills)
    ? unit.skills.map((s) => String(s ?? '').trim()).filter((s) => s !== '')
    : []
  const acceptance = Array.isArray(unit.acceptance)
    ? unit.acceptance.map((a) => String(a ?? '').trim()).filter((a) => a !== '').slice(0, 8)
    : []

  let rawPrompt = ''
  if (unit.form == null) {
    try {
      const custom = readInstructionText(projectDir, unit.id)
      if (custom != null && custom.trim() !== '') rawPrompt = custom.trim()
    } catch { /* ignore */ }
    if (rawPrompt === '') {
      if (!opts.libCache.loaded) {
        opts.libCache.loaded = true
        try {
          const sc = deps.resolveScenario?.(board) ?? resolveBoardScenario(board, deps.scenarioRoots)
          opts.libCache.lib = openLibraryWithFallback(sc, deps.scenarioRoots, deps.dataRoot)
        } catch {
          opts.libCache.lib = null
        }
      }
      if (opts.libCache.lib != null) {
        try {
          const tpl = libraryTemplateOf(opts.libCache.lib, unit.id)
          const rendered = templatePromptOf(tpl.template).trim()
          if (rendered !== '') rawPrompt = rendered
        } catch { /* ignore */ }
      }
    }
    if (rawPrompt === '' && unit.mode !== 'fixed' && typeof unit.config === 'string' && unit.config.trim() !== '') {
      rawPrompt = unit.config.trim()
    }
  }

  const promptTruncated = rawPrompt.length > opts.promptMaxChars
  const promptSummary = promptTruncated ? rawPrompt.slice(0, opts.promptMaxChars) + '…' : rawPrompt

  return {
    mode,
    deps: depItems,
    ...(externalDeps.length > 0 ? { externalDeps } : {}),
    output,
    skills,
    acceptance,
    promptSummary,
    ...(promptTruncated ? { promptTruncated: true } : {}),
  }
}

function buildFormSpecView(projectDir: string, unit: Unit): FormSpecView | undefined {
  if (unit.form == null || !Array.isArray(unit.form.fields) || unit.form.fields.length === 0) return undefined
  const form = stripDeprecatedCoverField(unit.form)
  const full = readFormFullValues(projectDir, form, unit.id, formOutputRel(unit))
  const draft = readFormDraft(projectDir, unit.id)

  const fields: FormSpecView['fields'] = []
  const tableFields: FormSpecView['tableFields'] = []
  for (const f of form.fields) {
    if (f.type === 'table') {
      const subRows = full.tables[f.key] ?? []
      const hasDraftTable = draft?.tables != null && Object.prototype.hasOwnProperty.call(draft.tables, f.key)
      const draftRows = hasDraftTable ? (draft!.tables![f.key] ?? []) : []
      const effectiveRows = hasDraftTable ? draftRows : subRows
      const valueSource: '已提交' | '草稿' | '未填' = effectiveRows.length === 0
        ? '未填'
        : (hasDraftTable ? '草稿' : '已提交')
      tableFields.push({
        key: f.key,
        label: f.label,
        required: f.required === true,
        rowCount: effectiveRows.length,
        valueSource,
        columns: (f.columns ?? []).map((c) => ({
          key: c.key,
          label: c.label,
          type: c.type,
          required: c.required === true,
          ...(c.unit ? { unit: c.unit } : {}),
          ...(Array.isArray(c.options) && c.options.length > 0 ? { options: c.options } : {}),
        })),
      })
    } else {
      const subVal = String(full.values[f.key] ?? '').trim()
      const hasDraftKey = draft?.values != null && Object.prototype.hasOwnProperty.call(draft.values, f.key)
      const draftVal = hasDraftKey ? String(draft!.values[f.key] ?? '').trim() : ''
      const effectiveVal = hasDraftKey ? draftVal : subVal
      const valueSource: '已提交' | '草稿' | '未填' = effectiveVal === ''
        ? '未填'
        : (hasDraftKey && (draftVal !== subVal || subVal === '') ? '草稿' : '已提交')
      fields.push({
        key: f.key,
        label: f.label,
        type: f.type,
        required: f.required === true,
        ...(f.unit ? { unit: f.unit } : {}),
        ...(Array.isArray(f.options) && f.options.length > 0 ? { options: f.options } : {}),
        value: effectiveVal,
        valueSource,
      })
    }
  }
  return {
    title: form.title,
    ...(form.intro ? { intro: form.intro } : {}),
    ...(form.materials ? { materials: form.materials } : {}),
    fields,
    tableFields,
  }
}

function renderUnitSpecLines(spec: UnitSpecView, headingPrefix = '##'): string[] {
  const modeLabel = spec.mode === 'form' ? '表单（form）' : (spec.mode === 'fixed' ? '固定模板（fixed）' : 'AI 生成（generated）')
  const depsText = spec.deps.length > 0
    ? spec.deps.map((d) => `${d.id}（${d.title}，${d.status}${d.confirmed ? '/已确认' : ''}）`).join('、')
    : '无'
  const lines = [
    `${headingPrefix} 节点规格`,
    `- 执行模式：${modeLabel}`,
    `- 前置依赖：${depsText}`,
    ...(spec.output !== '' ? [`- 产物路径：${spec.output}`] : []),
    ...(spec.skills.length > 0 ? [`- 绑定技能：${spec.skills.join('、')}`] : []),
  ]
  if (spec.acceptance.length > 0) {
    lines.push('- 验收标准：')
    for (const a of spec.acceptance) lines.push(`  - ${a}`)
  }
  if (spec.promptSummary !== '') {
    lines.push(`- 写作提示词摘要${spec.promptTruncated ? '（已截断）' : ''}：`, spec.promptSummary)
  }
  if (spec.externalDeps != null && spec.externalDeps.length > 0) {
    lines.push('', ...renderExternalDepsLines(spec.externalDeps, headingPrefix))
  }
  return lines
}

function renderFormSpecLines(fs: FormSpecView, headingPrefix = '##'): string[] {
  const lines = [`${headingPrefix} 表单结构与当前值（${fs.title}）`]
  if (fs.intro) lines.push(`- 说明：${fs.intro}`)
  if (fs.materials) lines.push(`- 配套材料提示：${fs.materials}`)
  if (fs.fields.length > 0) {
    lines.push(`- 标量字段（${fs.fields.length} 项）：`)
    for (const f of fs.fields) {
      const reqTag = f.required ? '必填' : '选填'
      const unitTag = f.unit ? `，单位：${f.unit}` : ''
      const optsTag = f.options != null && f.options.length > 0 ? `，选项：${f.options.join(' / ')}` : ''
      const valText = f.value !== '' ? `${f.value}（${f.valueSource}）` : '（未填）'
      lines.push(`  - ${f.label}（\`${f.key}\`，${f.type}，${reqTag}${unitTag}${optsTag}）：${valText}`)
    }
  }
  if (fs.tableFields.length > 0) {
    lines.push(`- 动态表格字段（${fs.tableFields.length} 张）：`)
    for (const tf of fs.tableFields) {
      const reqTag = tf.required ? '必填' : '选填'
      const cols = tf.columns.map((c) => `${c.label}(${c.key}${c.type !== 'text' ? `:${c.type}` : ''}${c.required ? '*' : ''})`).join('、')
      lines.push(`  - ${tf.label}（\`${tf.key}\`，${reqTag}，当前 ${tf.rowCount} 行/${tf.valueSource}）｜ 列：${cols}`)
    }
  }
  return lines
}

export function buildReadUnitTool(deps: HostToolsDeps): ToolDefinition {
  return defineTool({
    name: 'solution_read_unit',
    description: '读取指定或当前方案项目的节点正文或整章内容（同时支持 task 节点与 module 章节目录，支持 unitId、章节编号如 "4.4.5" / "4.4.5.1"、编号+标题如 "4.4.5 第三方接入服务" 及标题模糊匹配）。返回该节点的完整原始 Markdown 正文（原样包含所有 `<!-- orientation:... -->` / `<!-- fmt:... -->` / `<!-- 表格|... -->` 排版与公式注释，不做隐藏或剥离），已读取的节点无需再调用 `read` 复读磁盘文件。查多节或整章时请优先传章节编号/章节名，或使用 units 数组（最多 12 项）在一次工具调用中批量读取，不要逐节串行调用。project 省略时自动按当前会话所在项目目录匹配，共享 maxChars（默认 16000，上限 40000）防上下文溢出。只读。',
    parameters: {
      project: { type: 'string', description: '可选：目标项目路径标识或唯一项目名称；省略时自动按当前会话所在项目目录匹配' },
      unit: { type: 'string', description: '可选（与 units 至少传一个）：单个目标节点/章节的 ID、章节编号（如 "4.4.5"）或标题' },
      units: {
        type: 'array',
        items: { type: 'string' },
        description: '可选（与 unit 至少传一个）：批量读取多个节点或章节（最多 12 项，每项支持 ID / 章节编号 / 编号+标题 / 模糊标题），按总字数预算共享 maxChars',
      },
      maxChars: { type: 'integer', description: '可选：正文总最大返回字符数，默认 16000，范围 200–40000' },
      includeSpec: { type: 'boolean', description: '可选：是否附带节点规格（模式、前置依赖状态、产物路径、绑定技能、验收标准与提示词摘录）；默认 false，但目标为表单节点或尚无已生成正文时会自动开启' },
      sheet: { type: 'string', description: '可选（仅单节读取 .xlsx 产物时生效）：按工作表名模糊匹配或 1 起序号筛选单张工作表' },
      rowStart: { type: 'integer', description: '可选（仅单节读取 .xlsx 产物时生效）：1 起 Excel 行号，读取大表指定行区间' },
      maxRows: { type: 'integer', description: '可选（仅单节读取 .xlsx 产物时生效）：单表最大返回行数，默认 150，范围 10–500' },
      tailRows: { type: 'integer', description: '可选（仅单节读取 .xlsx 产物时生效）：直读每张匹配工作表的首行表头与末尾 N 个非空行，便于查看总计/合计行与公式' },
      search: { type: 'string', description: '可选（仅单节读取 .xlsx 产物时生效）：跨该 .xlsx 全部工作表按关键词搜索单元格文本与公式并带行号坐标返回' },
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
          templateSource: { type: 'string' },
          scriptSource: { type: 'string' },
          scriptText: { type: 'string' },
          scriptHint: { type: 'string' },
          scriptDeps: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                id: { type: 'string', required: true },
                title: { type: 'string', required: true },
                external: { type: 'boolean' },
                projectName: { type: 'string' },
                status: { type: 'string' },
                warning: { type: 'string' },
                files: {
                  type: 'array',
                  required: true,
                  items: {
                    type: 'object',
                    additionalProperties: false,
                    properties: {
                      rel: { type: 'string', required: true },
                      name: { type: 'string', required: true },
                      ext: { type: 'string', required: true },
                      exists: { type: 'boolean', required: true },
                      bytes: { type: 'integer', required: true },
                      isMain: { type: 'boolean', required: true },
                    },
                  },
                },
              },
            },
          },
          content: { type: 'string' },
          totalChars: { type: 'integer' },
          truncated: { type: 'boolean' },
          unitSpec: unitSpecSchema,
          formSpec: formSpecSchema,
          externalDeps: { type: 'array', items: externalDepItemSchema },
          image: imageAttachmentRefSchema,
          imageInfo: imageMetaSchema,
          sections: { type: 'array', items: moduleSectionSchema },
          items: { type: 'array', items: batchReadItemSchema },
          boundOriginals: { type: 'array', items: boundOriginalRefSchema },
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
          boundOriginals?: BoundOriginalRefView[]
          unitSpec?: UnitSpecView
          formSpec?: FormSpecView
        }): string[] => {
          const numPart = sec.headingNum != null && sec.headingNum !== '' ? `${sec.headingNum} ` : ''
          const meta = `${sec.status}${sec.confirmed ? '/已确认' : ''}${sec.notesCount > 0 ? `/补充${sec.notesCount}` : ''}`
          const out = [`### ${numPart}${sec.title}（${sec.unitId}，${meta}）`]
          if (sec.unitSpec != null) {
            out.push(...renderUnitSpecLines(sec.unitSpec, '####'))
          }
          if (sec.formSpec != null) {
            out.push(...renderFormSpecLines(sec.formSpec, '####'))
          }
          if (sec.boundOriginals != null && sec.boundOriginals.length > 0) {
            out.push(`#### 关联参考文件（文件管理）（${sec.boundOriginals.length} 项）`)
            for (const bo of sec.boundOriginals) {
              out.push(`- \`${bo.ref}\` **${bo.title}**（${bo.fileName} · ${bo.kind} · ${bo.exists ? formatOriginalBytes(bo.bytes) : '缺失'}）`)
            }
          }
          if (sec.content === '') {
            out.push(sec.formSpec != null ? '（表单尚未正式提交，暂无已生成正文）' : '（当前暂无已生成正文）')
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
                boundOriginals: it.boundOriginals as BoundOriginalRefView[] | undefined,
                unitSpec: it.unitSpec as UnitSpecView | undefined,
                formSpec: it.formSpec as FormSpecView | undefined,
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
        if (value.unitSpec != null) {
          lines.push('', ...renderUnitSpecLines(value.unitSpec as UnitSpecView, '##'))
        } else if (value.externalDeps != null && value.externalDeps.length > 0) {
          lines.push('', ...renderExternalDepsLines(value.externalDeps as ExternalDepToolView[], '##'))
        }
        if (value.formSpec != null) {
          lines.push('', ...renderFormSpecLines(value.formSpec as FormSpecView, '##'))
        }
        const boundOrigs = value.boundOriginals ?? []
        if (boundOrigs.length > 0) {
          lines.push('', `## 关联参考文件（文件管理）（${boundOrigs.length} 项）`)
          for (const bo of boundOrigs) {
            lines.push(`- \`${bo.ref}\` **${bo.title}**（${bo.fileName} · ${bo.kind} · ${bo.exists ? formatOriginalBytes(bo.bytes) : '缺失'}）`)
          }
        }
        const mats = value.materials ?? []
        if (mats.length > 0) {
          lines.push('', `## 关联素材（${mats.length} 项）`)
          for (const m of mats) {
            lines.push(`- ${m.name}（${m.exists ? `${m.bytes} B` : '缺失'}，${m.rel}）`)
          }
        }
        if (value.scriptSource != null || value.scriptText != null) {
          lines.push('', `## 脚本直出配置（来源：${value.scriptSource ?? 'none'}）`)
          if (Array.isArray(value.scriptDeps) && value.scriptDeps.length > 0) {
            lines.push('### 前置依赖可读文件清单（ctx.deps）')
            for (const dep of value.scriptDeps) {
              const fDesc = dep.files.length > 0
                ? dep.files.map((f) => `${f.rel}（${f.exists ? `${f.bytes}B` : '未就绪'}${f.isMain ? '·主' : '·附'}）`).join('、')
                : '无声明文件'
              const extTag = dep.external === true ? `[跨项目·《${dep.projectName ?? ''}》] ` : ''
              lines.push(`- ${extTag}${dep.title}（${dep.id}）：${fDesc}`)
            }
          }
          if (value.scriptHint) lines.push('', `> ${value.scriptHint}`)
          if (value.scriptText) {
            lines.push('', '```javascript', value.scriptText, '```')
          } else {
            lines.push('', '（当前尚未编写直出脚本源码）')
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
      const dataRoot = hostAssetRootOf(deps)
      setActiveOriginalsDataRoot(dataRoot)
      const nums = headingNumbersOf(board)
      const boardById = new Map(board.nodes.map((n) => [n.id, n]))
      const libCache: { loaded: boolean; lib: LibraryView | null } = { loaded: false, lib: null }
      const extBoardCache: ExternalBoardCache = new Map()
      const wantSpecExplicit = args.includeSpec === true
      const maxChars = Math.max(200, Math.min(40_000, Math.floor(args.maxChars ?? 16_000)))
      const notesByUnit = collectActiveNotesByUnit(readAllEvents(projectDir))
      const countNotes = (u: Unit): number => {
        const list = notesByUnit.get(u.id) ?? []
        const boardNote = typeof u.note === 'string' ? u.note.trim() : ''
        if (boardNote !== '' && !list.some((n) => n.text === boardNote)) return list.length + 1
        return list.length
      }
      const resolveSpecsFor = (u: Unit, bodyText: string, promptMaxChars: number): { unitSpec?: UnitSpecView; formSpec?: FormSpecView } => {
        const formSpec = buildFormSpecView(projectDir, u)
        const needSpec = wantSpecExplicit || formSpec != null || bodyText.trim() === ''
        const unitSpec = needSpec
          ? buildUnitSpecView(projectDir, board, u, deps, { promptMaxChars, boardById, libCache, dataRoot, extBoardCache })
          : undefined
        return {
          ...(unitSpec != null ? { unitSpec } : {}),
          ...(formSpec != null ? { formSpec } : {}),
        }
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
            const { out } = readUnitOutputOrFixedTemplate(projectDir, board, u, deps)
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
              const specs = resolveSpecsFor(slot.unit, slot.text, 400)
              const secBoundOrigs = collectUnitBoundOriginals(dataRoot, slot.unit)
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
                ...(secBoundOrigs.length > 0 ? { boundOriginals: secBoundOrigs } : {}),
                ...specs,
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
          const specs = resolveSpecsFor(entry.node, slot.text, 400)
          const itemBoundOrigs = collectUnitBoundOriginals(dataRoot, entry.node)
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
            ...(itemBoundOrigs.length > 0 ? { boundOriginals: itemBoundOrigs } : {}),
            ...specs,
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
          const { out } = readUnitOutputOrFixedTemplate(projectDir, board, u, deps)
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
          const specs = resolveSpecsFor(slot.unit, slot.text, 400)
          const modBoundOrigs = collectUnitBoundOriginals(dataRoot, slot.unit)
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
            ...(modBoundOrigs.length > 0 ? { boundOriginals: modBoundOrigs } : {}),
            ...specs,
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

      const xlsxOpts = {
        ...(typeof args.sheet === 'string' && args.sheet.trim() !== '' ? { sheet: args.sheet.trim() } : {}),
        ...(typeof args.rowStart === 'number' && Number.isFinite(args.rowStart) ? { rowStart: args.rowStart } : {}),
        ...(typeof args.maxRows === 'number' && Number.isFinite(args.maxRows) ? { maxRows: args.maxRows } : {}),
        ...(typeof args.tailRows === 'number' && Number.isFinite(args.tailRows) ? { tailRows: args.tailRows } : {}),
        ...(typeof args.search === 'string' && args.search.trim() !== '' ? { search: args.search.trim() } : {}),
      }
      const { out, templateSource } = readUnitOutputOrFixedTemplate(projectDir, board, target, deps, xlsxOpts)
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

      const boundOriginals = collectUnitBoundOriginals(dataRoot, target)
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

      const specs = resolveSpecsFor(target, fullOutText, 1200)
      const externalDeps = resolveUnitExternalDepsView(projectDir, target, dataRoot, extBoardCache)

      // 若为脚本直出节点（或显式 includeSpec），返回生效脚本源码、来源、前置依赖文件清单与 ctx 速查
      let scriptSource: string | undefined
      let scriptText: string | undefined
      let scriptDeps: ReturnType<typeof collectUnitScriptDepsSummary> | undefined
      let scriptHint: string | undefined
      if (target.type === 'task' && target.form == null) {
        const projJs = readProjectScriptText(projectDir, target.id)
        const hasProjJs = projJs != null && projJs.trim() !== ''
        const isJsNode = target.mode === 'fixed' && (isScriptCmd(target.cmd) || hasProjJs)
        if (isJsNode || wantSpecExplicit) {
          if (isJsNode) {
            if (hasProjJs) {
              scriptSource = 'project-override'
              scriptText = projJs as string
            } else {
              const sid = scriptIdOfCmd(target.cmd)
              const scForScript = deps.resolveScenario?.(board) ?? resolveBoardScenario(board, deps.scenarioRoots)
              const loc = resolveSnippetDir({ scenario: scForScript, cardDir: deps.driver?.cardDir ?? '', configured: deps.driver?.snippetDir })
              const libJs = sid !== '' && loc.dir !== '' ? readLibraryScriptText(loc.dir, sid) : null
              scriptSource = sid !== '' ? SCRIPT_CMD_PREFIX + sid : 'none'
              scriptText = libJs ?? ''
            }
            scriptDeps = collectUnitScriptDepsSummary(projectDir, board, target, { dataRoot })
            scriptHint = UNIT_SCRIPT_COMPACT_HINT
          } else if (wantSpecExplicit && ((Array.isArray(target.deps) && target.deps.length > 0) || (Array.isArray(target.externalDeps) && target.externalDeps.length > 0))) {
            scriptDeps = collectUnitScriptDepsSummary(projectDir, board, target, { dataRoot })
          }
        }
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
        ...(templateSource != null ? { templateSource } : {}),
        ...(scriptSource != null ? { scriptSource } : {}),
        ...(scriptText != null ? { scriptText } : {}),
        ...(scriptHint != null ? { scriptHint } : {}),
        ...(scriptDeps != null ? { scriptDeps } : {}),
        content,
        totalChars,
        truncated,
        ...specs,
        ...(externalDeps.length > 0 ? { externalDeps } : {}),
        ...(unitImage != null ? { image: unitImage } : {}),
        ...(out.imageInfo != null ? { imageInfo: out.imageInfo } : {}),
        boundOriginals,
        materials,
        notes: notes.slice(-30),
      }
    },
  })
}

export function buildAddUnitNoteTool(deps: HostToolsDeps): ToolDefinition {
  return defineTool({
    name: 'solution_add_unit_note',
    description: '仅用于向指定或当前项目节点追加补充说明/备忘（支持同时关联全局「文件管理」的 orig:<id> 参考文件，并兼容已有文件名）；若用户要求直接修改、替换或删改章节正文，请改用 solution_edit_unit。project 省略时自动按当前会话所在项目目录匹配。在 IM 对话中受跨轮 confirmToken 二次确认门控：首次调用返回待确认预览与 confirmToken，须先结束本轮等待用户下一轮明确同意，再携带 confirmed=true 与 confirmToken 落盘。严禁且不会修改节点正文或确认状态。',
    parameters: {
      project: { type: 'string', description: '可选：目标项目路径标识或唯一项目名称；省略时自动按当前会话所在项目目录匹配' },
      unit: { type: 'string', required: true, description: '目标节点 unitId 或节点标题（支持模糊匹配）' },
      note: { type: 'string', required: true, description: '要追加写入该节点的补充说明或讨论结论（1–4000 字）' },
      files: {
        type: 'array',
        items: { type: 'string' },
        description: '可选：同时关联的全局「文件管理」文件引用（orig:<id>）或已有文件名列表',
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
            '',
            formatConfirmPendingFooter(value.confirmToken),
          ]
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
        buildConfirmTargetKey('solution_add_unit_note', projectDir, unit.id),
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

      setActiveOriginalsDataRoot(hostAssetRootOf(deps))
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

export function buildCheckTableFormulasTool(deps: HostToolsDeps): ToolDefinition {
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
