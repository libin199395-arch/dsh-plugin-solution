/**
 * 工作台助手项目检视与批注验算工具：项目列表、目录树快照、节点/章正文读取、节点补充记录追加与表格公式纯 TS 验算。
 */
import { existsSync, readFileSync } from 'node:fs'
import { basename, join, resolve as resolvePath } from 'node:path'
import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import { outputAbs } from '../artifact.js'
import { imageMediaTypeOf } from '../attach.js'
import { emitImEvent, saveUnitNoteEntry } from '../driver.js'
import { formOutputRel, readFormDraft, readFormFullValues } from '../form.js'
import { isProjectInfoForm } from '../formschema.js'
import { recalculateMarkdownTables } from '../formula.js'
import { resolveNodesDir } from '../libview.js'
import { resolveMaterials } from '../materials.js'
import { headingNumbersOf } from '../outline.js'
import { cardDirAbs } from '../packet.js'
import { resolvePluginRootFrom } from '../routes/shared.js'
import { invalidateStateSnapshot } from '../routes/state.js'
import { resolveBoardScenario } from '../scenario.js'
import { isDeliverableNode, type Board, type Unit } from '../schema.js'
import {
  listTemplateVars,
  loadSnippetIndex,
  readProjectTemplateText,
  resolveSnippetDir,
  SNIPPET_DIR_NAME,
} from '../snippet.js'
import { load, readAllEvents } from '../store.js'
import { agentCwdOf, allocateCharBudgets, assertNotScopedSubagent, castImageAttachmentRef, collectActiveNotesByUnit, collectModuleTasks, computeBoardStats, formatUnitCandidateLine, headingNumOf, type HostToolsDeps, imageAttachmentRefSchema, imageMetaSchema, inspectMarkdownFormulaDetails, listRegisteredProjects, type NormalizedImageRef, parseQueryNumAndTitle, projectCandidateSchema, type ProjectProgressStats, readUnitOutputText, resolveNodeOrModuleInBoard, resolveRegisteredProject, resolveUnitInBoard, textBlock, uiActionSchema, type UnitCandidate, unitCandidateSchema, type UnitOutputReadResult } from './shared.js'
import { checkImRequiredConfirmGuard, confirmBlockSuffix, formatConfirmPendingFooter } from './confirm-guard.js'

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
    description: '读取指定或当前方案项目的精简全景快照：带章节编号的目录树进度、未确认/待补节点列表、项目信息表单字段值摘要，以及当前项目真实可用模板变量目录（templateVars）。project 可省略（自动按当前会话所在项目目录匹配）；支持通过 query 按章节编号前缀（如 "4.4" / "4.4.5"）、章节/节点标题或 ID 精准过滤目录树。只读。',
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
        .slice(0, 20)

      const formSummary = formNodes.map((fn) => {
        const form = fn.form!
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
        templateVars,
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

function resolveFixedUnitTemplateFallback(
  projectDir: string,
  board: Board,
  unit: Unit,
  deps: HostToolsDeps,
): { source: '项目覆盖' | '节点库片段' | '内联模板'; text: string } | null {
  if (unit.mode !== 'fixed') return null

  // 1) 优先项目级固定模板覆盖文件
  try {
    const overrideText = readProjectTemplateText(projectDir, unit.id)
    if (overrideText != null && overrideText.trim() !== '') {
      return { source: '项目覆盖', text: overrideText }
    }
  } catch { /* 读取失败继续回落 */ }

  // 2) 其次按 cmd: snippet:<id> 读取节点库/模板片段目录
  const cmd = (unit.cmd ?? '').trim()
  if (cmd.startsWith('snippet:')) {
    const snippetId = cmd.slice('snippet:'.length).trim()
    if (snippetId !== '') {
      const sc = deps.resolveScenario?.(board) ?? resolveBoardScenario(board, deps.scenarioRoots)
      const cardDir = sc != null ? cardDirAbs(sc) : (deps.driver?.cardDir ?? '')
      let sDir = resolveSnippetDir({
        scenario: sc,
        cardDir,
        configured: deps.driver?.snippetDir,
      }).dir
      if (sDir === '') {
        try {
          const nodesDir = resolveNodesDir({
            scenario: sc,
            scenarioRoots: deps.scenarioRoots,
            dataRoot: deps.dataRoot,
            pluginNodesDir: join(resolvePluginRootFrom(import.meta.url), 'library', 'nodes'),
          })
          if (nodesDir !== '') {
            const sib = resolvePath(nodesDir, '..', SNIPPET_DIR_NAME)
            if (existsSync(sib)) sDir = sib
          }
        } catch { /* ignore */ }
      }
      if (sDir !== '') {
        try {
          const idx = loadSnippetIndex(sDir)
          const ent = idx.byId.get(snippetId)
          if (ent != null) {
            const libText = readFileSync(ent.file, 'utf8').replace(/^\uFEFF/, '')
            if (libText.trim() !== '') {
              return { source: '节点库片段', text: libText }
            }
          }
        } catch { /* 片段索引或文件不可读时继续兜底 unit.config */ }
      }
    }
  }

  // 3) 兜底内联模板 unit.config
  if (typeof unit.config === 'string' && unit.config.trim() !== '') {
    return { source: '内联模板', text: unit.config }
  }
  return null
}

function readUnitOutputOrFixedTemplate(
  projectDir: string,
  board: Board,
  unit: Unit,
  deps: HostToolsDeps,
): { out: UnitOutputReadResult; templateSource?: string } {
  const out = readUnitOutputText(projectDir, unit)
  if (out.exists && out.text.trim() !== '') return { out }
  const tpl = resolveFixedUnitTemplateFallback(projectDir, board, unit, deps)
  if (tpl == null) return { out }
  return {
    out: {
      ...out,
      text: `尚未生成成品，以下为当前生效固定模板正文（来源：${tpl.source}）：\n\n${tpl.text}`,
    },
    templateSource: tpl.source,
  }
}

export function buildReadUnitTool(deps: HostToolsDeps): ToolDefinition {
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
          templateSource: { type: 'string' },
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

      const { out, templateSource } = readUnitOutputOrFixedTemplate(projectDir, board, target, deps)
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
        ...(templateSource != null ? { templateSource } : {}),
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

export function buildAddUnitNoteTool(deps: HostToolsDeps): ToolDefinition {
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
