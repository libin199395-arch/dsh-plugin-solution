/**
 * 工作台助手节点库受控写操作（create_node / batch_create_nodes / update_node / batch_update_nodes）
 * 与表单结构 Schema / 校验 / 质量体检预览助手。
 */
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { projectKey } from '../artifact.js'
import { parseUnitForm, type UnitForm } from '../formschema.js'
import { writeFileAtomic } from '../fsretry.js'
import {
  batchCreateScenarioNodes,
  type CreateNodeKind,
  createScenarioNode,
  editScenarioNode,
  ensureNodeLibraryBootstrap,
  readScenarioNodeDetail,
} from '../libraryedit.js'
import { loadNodeLibrary, type NodeDef } from '../nodes.js'
import { scenarioTemplateVarsOf } from '../routes/shared.js'
import { parseScenario, scanScenarioRoots } from '../scenario.js'
import { checkReservedFormKeys } from '../schema.js'
import { SCRIPT_MAX_BYTES, validateUnitScriptSyntax } from '../scriptrunner.js'
import type { ChatUiAction } from '../session-diag.js'
import {
  auditNodePromptQuality,
  DEFAULT_NODE_FORMAT_PROMPT,
  normalizeNodePromptMarkdown,
  parseNodeTemplate,
} from '../template.js'
import { BATCH_CREATE_NODES_MAX, checkLibraryConfirmGuard } from './confirm-guard.js'
import {
  type HostToolsDeps,
  inspectFixedTemplateSummary,
  resolveSharedNodeLibraryTarget,
  scenarioLibraryPaths,
} from './shared.js'

const LIBRARY_SHRINK_MIN_BEFORE_CHARS = 300
const LIBRARY_SHRINK_KEEP_RATIO = 0.3

const STANDARD_NODE_PROMPT_H2 = new Set([
  '表达逻辑',
  '格式要求',
  '内容长短',
  '下游关键信息整理',
  '其他要求',
])

/** 表单字段/结构入参 Schema（供 create_node / update_node / batch_create_nodes / batch_update_nodes 共用） */
export const nodeFormParamSchema = {
  type: 'object',
  additionalProperties: false,
  description: '表单类节点结构定义：含 title（表单标题）、intro（填写说明，可选）、materials（材料提示，可选）、exposeVars（是否共享为全局变量 {{key}}，建议前置表单设 true）、role（可选，仅主信息表设 "project-info"）、fields（非空字段数组，支持 text/textarea/number/select/multiselect/month/date/table；table 必须带 columns）',
  properties: {
    title: { type: 'string', required: true },
    intro: { type: 'string' },
    materials: { type: 'string' },
    exposeVars: { type: 'boolean' },
    role: { type: 'string', enum: ['project-info'] },
    fields: {
      type: 'array',
      required: true,
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          key: { type: 'string', required: true },
          label: { type: 'string', required: true },
          type: { type: 'string', required: true, enum: ['text', 'number', 'date', 'month', 'select', 'multiselect', 'textarea', 'table'] },
          required: { type: 'boolean' },
          unit: { type: 'string' },
          options: { type: 'array', items: { type: 'string' } },
          columns: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                key: { type: 'string', required: true },
                label: { type: 'string', required: true },
                type: { type: 'string', required: true, enum: ['text', 'number', 'select'] },
                options: { type: 'array', items: { type: 'string' } },
                required: { type: 'boolean' },
                unit: { type: 'string' },
              },
            },
          },
          hint: { type: 'string' },
          group: { type: 'string' },
          wide: { type: 'boolean' },
          pattern: { type: 'string' },
          default: { type: 'string' },
          system: { type: 'boolean' },
          showIf: {
            type: 'object',
            additionalProperties: false,
            properties: {
              key: { type: 'string', required: true },
              in: { type: 'array', items: { type: 'string' }, required: true },
            },
          },
        },
      },
    },
  },
} as const

/** 只读详情 detail.form 输出 Schema */
export const nodeFormOutputSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    title: { type: 'string', required: true },
    intro: { type: 'string' },
    materials: { type: 'string' },
    exposeVars: { type: 'boolean', required: true },
    role: { type: 'string' },
    fieldCount: { type: 'integer', required: true },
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
          required: { type: 'boolean' },
          unit: { type: 'string' },
          options: { type: 'array', items: { type: 'string' } },
          columns: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                key: { type: 'string', required: true },
                label: { type: 'string', required: true },
                type: { type: 'string', required: true },
                options: { type: 'array', items: { type: 'string' } },
                required: { type: 'boolean' },
                unit: { type: 'string' },
              },
            },
          },
          hint: { type: 'string' },
          group: { type: 'string' },
          wide: { type: 'boolean' },
          pattern: { type: 'string' },
          default: { type: 'string' },
          system: { type: 'boolean' },
          showIf: {
            type: 'object',
            additionalProperties: false,
            properties: {
              key: { type: 'string', required: true },
              in: { type: 'array', items: { type: 'string' }, required: true },
            },
          },
        },
      },
    },
  },
} as const

export interface SerializedNodeFormDetail {
  title: string
  intro?: string
  materials?: string
  exposeVars: boolean
  role?: 'project-info'
  fieldCount: number
  fields: UnitForm['fields']
}

/** 序列化表单节点详情供 solution_library_query 返回 */
export function serializeNodeFormDetail(rawForm: unknown): SerializedNodeFormDetail | undefined {
  if (rawForm == null) return undefined
  let form: UnitForm
  try {
    form = parseUnitForm(rawForm, 'node.form')
  } catch {
    return undefined
  }
  return {
    title: form.title,
    ...(form.intro != null && form.intro !== '' ? { intro: form.intro } : {}),
    ...(form.materials != null && form.materials !== '' ? { materials: form.materials } : {}),
    exposeVars: form.exposeVars !== false,
    ...(form.role != null ? { role: form.role } : {}),
    fieldCount: form.fields.length,
    fields: form.fields.map((f) => ({
      key: f.key,
      label: f.label,
      type: f.type,
      ...(f.required === true ? { required: true } : {}),
      ...(f.unit != null ? { unit: f.unit } : {}),
      ...(f.options != null ? { options: [...f.options] } : {}),
      ...(f.columns != null
        ? {
          columns: f.columns.map((c) => ({
            key: c.key,
            label: c.label,
            type: c.type,
            ...(c.options != null ? { options: [...c.options] } : {}),
            ...(c.required === true ? { required: true } : {}),
            ...(c.unit != null ? { unit: c.unit } : {}),
          })),
        }
        : {}),
      ...(f.hint != null ? { hint: f.hint } : {}),
      ...(f.group != null ? { group: f.group } : {}),
      ...(f.wide === true ? { wide: true } : {}),
      ...(f.pattern != null ? { pattern: f.pattern } : {}),
      ...(f.default != null ? { default: f.default } : {}),
      ...(f.system === true ? { system: true } : {}),
      ...(f.showIf != null ? { showIf: { key: f.showIf.key, in: [...f.showIf.in] } } : {}),
    })),
  }
}

export function checkLargeShrink(beforeText: string, afterText: string, allowLargeShrink: boolean, label: string): string | null {
  const beforeChars = beforeText.trim().length
  const afterChars = afterText.trim().length
  if (!allowLargeShrink && beforeChars > LIBRARY_SHRINK_MIN_BEFORE_CHARS && afterChars < beforeChars * LIBRARY_SHRINK_KEEP_RATIO) {
    return `本次修改将使${label}从 ${beforeChars} 字大幅缩减至 ${afterChars} 字（低于原内容 30%），疑似漏写或误洗空；请核对是否漏写，若确需大幅精简请显式传 allowLargeShrink=true`
  }
  return null
}

function stripDefaultNodeFormat(prompt: string): string {
  const norm = prompt.replace(/\r\n?/g, '\n')
  return norm
    .replace(DEFAULT_NODE_FORMAT_PROMPT, '')
    .replace(/\n*##\s*【格式要求】\s*(?:\n|$)(?=\s*(?:##|$))/g, '\n')
    .trim()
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

function validateNodePromptHeadings(prompt: string): string | null {
  if (prompt.trim() === '') return null
  const parseInput = /^#\s+\S/m.test(prompt) ? prompt : '# 临时节点\n\n' + prompt
  const parsed = parseNodeTemplate(parseInput)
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
    return `节点提示词包含非标准二级标题（${bad.join('、')}），会导致节点管理页分栏错位并掉入「其他要求」。请仅使用以下 5 个标准二级标题：## 【表达逻辑】、## 【格式要求】、## 【内容长短】、## 【下游关键信息整理】、## 【其他要求】（每个标题必须独占一行，正文另起一行，不要使用已废弃的 ## 【产出内容】）；如需细分小节请改用三级标题（###）。`
  }
  return null
}

function validateNodeFormArg(raw: unknown, where: string): { ok: true; form: UnitForm } | { ok: false; error: string } {
  try {
    const form = parseUnitForm(raw, where)
    return { ok: true, form }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
}

function summarizeFormFieldNames(form: UnitForm, maxNames = 5): string {
  const labels = form.fields.map((f) => f.label)
  if (labels.length <= maxNames) return labels.join('、')
  return `${labels.slice(0, maxNames).join('、')} 等`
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

function formatBatchValidationErrors(errors: readonly string[]): string {
  const shown = errors.slice(0, 20)
  const rest = errors.length - shown.length
  const tail = rest > 0 ? `\n- … 其余 ${rest} 处问题已省略` : ''
  return `共发现 ${errors.length} 处校验问题（请一并修正后重提）：\n- ${shown.join('\n- ')}${tail}`
}

function resolveTargetNodeDef(
  defs: readonly NodeDef[],
  targetRef: string,
  scenarioName: string,
  sharedFallback = false,
): { ok: true; def: NodeDef } | { ok: false; error: string } {
  const qLower = targetRef.toLowerCase()
  const byIdOrKey = defs.find((d) => d.id.toLowerCase() === qLower || d.key.toLowerCase() === qLower)
  if (byIdOrKey != null) return { ok: true, def: byIdOrKey }
  const titleHits = defs.filter((d) => d.title.trim().toLowerCase() === qLower)
  if (titleHits.length === 1) return { ok: true, def: titleHits[0] }
  if (titleHits.length > 1) {
    const scLower = scenarioName.trim().toLowerCase()
    const tagged = scLower !== ''
      ? titleHits.filter((d) => Array.isArray(d.tags) && d.tags.some((t) => String(t).trim().toLowerCase() === scLower))
      : []
    if (tagged.length === 1) return { ok: true, def: tagged[0] }
    const candidates = titleHits.slice(0, 6).map((d) => `${d.id}（${d.key}）`).join('、')
    return { ok: false, error: `节点标题「${targetRef}」存在多个同名节点，请改传精确 nodeId 或 key：${candidates}` }
  }
  const where = sharedFallback || scenarioName.trim() === '' ? '全局共享节点库' : `场景《${scenarioName}》节点库`
  return { ok: false, error: `在${where}中未找到节点：${targetRef}` }
}

function resolveCreateNodeKind(opts: {
  rawNodeKind: unknown
  rawMode: unknown
  topNodeKind?: CreateNodeKind
  topMode?: 'generated' | 'fixed' | 'script'
  hasForm: boolean
  hasContent: boolean
  hasScript?: boolean
  hasPrompt: boolean
}): { ok: true; nodeKind: CreateNodeKind } | { ok: false; error: string } {
  let explicitKind: CreateNodeKind | undefined
  if (opts.rawNodeKind !== undefined) {
    if (opts.rawNodeKind !== 'generated' && opts.rawNodeKind !== 'fixed' && opts.rawNodeKind !== 'script' && opts.rawNodeKind !== 'form') {
      return { ok: false, error: 'nodeKind 仅支持 generated、fixed、script 或 form' }
    }
    explicitKind = opts.rawNodeKind
  }
  let explicitMode: 'generated' | 'fixed' | 'script' | undefined
  if (opts.rawMode !== undefined) {
    if (opts.rawMode !== 'generated' && opts.rawMode !== 'fixed' && opts.rawMode !== 'script') {
      return { ok: false, error: 'mode 仅支持 generated、fixed 或 script' }
    }
    explicitMode = opts.rawMode
  }
  if (explicitKind === 'form' && explicitMode !== undefined) {
    return { ok: false, error: '表单类节点（nodeKind="form"）不支持同时指定 mode="generated"|"fixed"|"script"' }
  }
  if (explicitKind != null && explicitMode != null && explicitKind !== explicitMode) {
    return { ok: false, error: `nodeKind="${explicitKind}" 与 mode="${explicitMode}" 冲突，请保持一致` }
  }
  const effectiveKind: CreateNodeKind = explicitKind
    ?? (opts.hasForm ? 'form' : undefined)
    ?? explicitMode
    ?? opts.topNodeKind
    ?? opts.topMode
    ?? (opts.hasScript ? 'script' : undefined)
    ?? (opts.hasContent && !opts.hasPrompt ? 'fixed' : 'generated')
  return { ok: true, nodeKind: effectiveKind }
}

export type LibraryNodeActionName = 'create_node' | 'batch_create_nodes' | 'update_node' | 'batch_update_nodes'

export interface LibraryNodeActionArgs {
  action: LibraryNodeActionName
  scenario?: string
  nodeId?: string
  nodeKind?: string
  mode?: string
  title?: string
  group?: string
  prompt?: string
  content?: string
  scriptText?: string
  form?: unknown
  tags?: unknown
  skills?: unknown
  acceptance?: unknown
  allowLargeShrink?: boolean
  nodes?: unknown[]
  updates?: unknown[]
  confirmToken?: string
  confirmed?: boolean
}

export interface LibraryNodeActionResult {
  ok: boolean
  action: string
  needsConfirmation?: boolean
  error?: string
  preview?: string
  scenarioCandidates?: Array<{ name: string; description: string; defaultNodes: number }>
  scenario?: string
  nodeId?: string
  nodeKey?: string
  title?: string
  confirmToken?: string
  createdCount?: number
  createdNodes?: Array<{ id: string; key: string; title: string; nodeKind?: string }>
  updatedCount?: number
  updatedNodes?: Array<{ id: string; key: string; title: string; changed: string[] }>
  changed?: string[]
  qualityWarnings?: string[]
  uiAction?: ChatUiAction
}

/** 处理节点库受控写操作（单建/批建/单改/批改，全面支持 form/fixed/script/generated 四形态） */
export async function handleLibraryNodeAction(
  deps: HostToolsDeps,
  args: LibraryNodeActionArgs,
  exec: unknown,
): Promise<LibraryNodeActionResult> {
  const action = args.action
  const allowLargeShrink = args.allowLargeShrink === true
  const targetRes = resolveSharedNodeLibraryTarget(deps, args.scenario)
  if (!targetRes.ok) {
    return { ok: false, action, error: targetRes.error, scenarioCandidates: targetRes.candidates }
  }
  const { scenario: sc, nodesDir, manifestFile, sharedFallback } = targetRes
  const scenarioLabel = sharedFallback ? '全局共享节点库' : (sc?.name ?? '全局共享节点库')
  const scopeTitle = sharedFallback ? '全局共享节点库' : `全局场景《${sc!.name}》节点库`
  const inScopeTitle = sharedFallback ? '全局共享节点库' : `场景《${sc!.name}》节点库`
  const impactNote = sharedFallback
    ? '影响后续新建项目，不直接改动已有项目正文'
    : '影响后续基于该场景新建的项目，不直接改动已有项目正文'
  const summaryScope = sharedFallback ? '全局共享节点库' : `场景：${sc!.name}`
  const managerScenario = !sharedFallback && sc != null ? sc.name : undefined
  await ensureNodeLibraryBootstrap(nodesDir, manifestFile)

  const buildScenarioVarsMap = (): Record<string, string> => {
    const vars: Record<string, string> = {}
    for (const v of scenarioTemplateVarsOf(nodesDir, sc)) vars[v.key] = v.currentValue
    return vars
  }

  let topNodeKind: CreateNodeKind | undefined
  if (args.nodeKind !== undefined) {
    if (args.nodeKind !== 'generated' && args.nodeKind !== 'fixed' && args.nodeKind !== 'script' && args.nodeKind !== 'form') {
      return { ok: false, action, error: 'nodeKind 仅支持 generated、fixed、script 或 form' }
    }
    topNodeKind = args.nodeKind
  }
  const topExplicitMode = args.mode === 'fixed' || args.mode === 'generated' || args.mode === 'script'
    ? args.mode
    : undefined
  if (args.mode !== undefined && topExplicitMode === undefined) {
    return { ok: false, action, error: 'mode 仅支持 generated、fixed 或 script' }
  }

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
      nodeKind: CreateNodeKind
      form?: UnitForm
      prompt: string
      content: string
      scriptText: string
      tplSummary?: string
      tplVarCount: number
      tplAiSlotCount: number
      tplMissingVars: number
      tags?: string[]
      skills?: string[]
      acceptance?: string[]
      auditWarnings: string[]
      isGenericBoilerplate: boolean
      missingAcceptance: boolean
    }
    let cachedScVars: Record<string, string> | null = null
    const validated: ValidatedBatchNode[] = []
    const errors: string[] = []
    for (let i = 0; i < rawNodes.length; i += 1) {
      const item = rawNodes[i] as { [key: string]: unknown }
      const idxLabel = `第 ${i + 1} 项`
      const itemTitle = String(item?.title ?? '').trim()
      if (itemTitle === '') {
        errors.push(`${idxLabel}缺少非空 title`)
        continue
      }
      const itemGroup = typeof item?.group === 'string' && item.group.trim() !== ''
        ? item.group.trim()
        : (typeof args.group === 'string' && args.group.trim() !== '' ? args.group.trim() : undefined)
      const rawItemPrompt = typeof item?.prompt === 'string' ? item.prompt : ''
      const itemContent = typeof item?.content === 'string' ? item.content : ''
      const rawItemScript = typeof item?.scriptText === 'string' ? item.scriptText : ''
      const hasForm = item?.form !== undefined
      const kindRes = resolveCreateNodeKind({
        rawNodeKind: item?.nodeKind,
        rawMode: item?.mode,
        topNodeKind,
        topMode: topExplicitMode,
        hasForm,
        hasContent: itemContent.trim() !== '',
        hasScript: rawItemScript.trim() !== '',
        hasPrompt: rawItemPrompt.trim() !== '',
      })
      if (!kindRes.ok) {
        errors.push(`${idxLabel}《${itemTitle}》：${kindRes.error}`)
        continue
      }
      const itemKind = kindRes.nodeKind
      const itemScriptText = itemKind === 'script' ? (rawItemScript.trim() !== '' ? rawItemScript : itemContent) : ''

      let itemFailed = false
      const itemTags = validateNodeStringArrayArg(item?.tags !== undefined ? item.tags : args.tags, 'tags')
      if (!itemTags.ok) {
        errors.push(`${idxLabel}《${itemTitle}》：${itemTags.error}`)
        itemFailed = true
      }
      const itemSkills = validateNodeSkillsArg(item?.skills !== undefined ? item.skills : args.skills)
      if (!itemSkills.ok) {
        errors.push(`${idxLabel}《${itemTitle}》：${itemSkills.error}`)
        itemFailed = true
      }
      const itemAcc = validateNodeStringArrayArg(item?.acceptance !== undefined ? item.acceptance : args.acceptance, 'acceptance')
      if (!itemAcc.ok) {
        errors.push(`${idxLabel}《${itemTitle}》：${itemAcc.error}`)
        itemFailed = true
      }

      let parsedForm: UnitForm | undefined
      let itemPrompt = ''
      let tplSummary: string | undefined
      let tplVarCount = 0
      let tplAiSlotCount = 0
      let tplMissingVars = 0
      let auditWarnings: string[] = []
      let isGenericBoilerplate = false
      let missingAcceptance = false

      if (itemKind === 'form') {
        if (item?.form === undefined) {
          errors.push(`${idxLabel}《${itemTitle}》：表单类节点（nodeKind="form"）必须提供合法的 form 定义（含 title 与至少 1 个 fields 字段）`)
          itemFailed = true
        } else {
          const formRes = validateNodeFormArg(item.form, `${idxLabel}《${itemTitle}》的 form`)
          if (!formRes.ok) {
            errors.push(formRes.error)
            itemFailed = true
          } else {
            parsedForm = formRes.form
          }
        }
      } else if (itemKind === 'script') {
        if (itemScriptText.trim() !== '') {
          if (Buffer.byteLength(itemScriptText, 'utf8') > SCRIPT_MAX_BYTES) {
            errors.push(`${idxLabel}《${itemTitle}》直出脚本超长（上限 ${SCRIPT_MAX_BYTES} 字节）`)
            itemFailed = true
          } else {
            const syn = validateUnitScriptSyntax(itemScriptText)
            if (!syn.ok) {
              errors.push(`${idxLabel}《${itemTitle}》直出脚本语法错误：${syn.error ?? ''}`)
              itemFailed = true
            }
          }
        }
      } else if (itemKind === 'fixed') {
        if (itemContent.trim() !== '') {
          if (cachedScVars == null) cachedScVars = buildScenarioVarsMap()
          const precheck = inspectFixedTemplateSummary(itemContent, cachedScVars)
          if (!precheck.ok) {
            errors.push(`${idxLabel}《${itemTitle}》固定模板语法错误：${precheck.error}`)
            itemFailed = true
          } else {
            tplSummary = precheck.summaryText
            tplVarCount = precheck.usedVars.length
            tplAiSlotCount = precheck.aiSlotCount
            tplMissingVars = precheck.missingVars.length
          }
        }
      } else {
        itemPrompt = normalizeNodePromptMarkdown(rawItemPrompt, { ensureDefaultFormat: true })
        const headingErr = validateNodePromptHeadings(itemPrompt)
        if (headingErr != null) {
          errors.push(`${idxLabel}《${itemTitle}》：${headingErr}`)
          itemFailed = true
        } else {
          const audit = auditNodePromptQuality(itemPrompt, itemAcc.ok ? itemAcc.value : undefined)
          auditWarnings = audit.warnings
          isGenericBoilerplate = audit.isGenericBoilerplate
          missingAcceptance = audit.missingAcceptance
        }
      }

      if (itemFailed) continue

      validated.push({
        title: itemTitle,
        ...(itemGroup !== undefined ? { group: itemGroup } : {}),
        nodeKind: itemKind,
        ...(parsedForm !== undefined ? { form: parsedForm } : {}),
        prompt: itemPrompt,
        content: itemContent,
        scriptText: itemScriptText,
        ...(tplSummary !== undefined ? { tplSummary } : {}),
        tplVarCount,
        tplAiSlotCount,
        tplMissingVars,
        ...(itemTags.ok && itemTags.value !== undefined ? { tags: itemTags.value } : {}),
        ...(itemSkills.ok && itemSkills.value !== undefined ? { skills: itemSkills.value } : {}),
        ...(itemAcc.ok && itemAcc.value !== undefined ? { acceptance: itemAcc.value } : {}),
        auditWarnings,
        isGenericBoilerplate,
        missingAcceptance,
      })
    }

    if (errors.length > 0) {
      return { ok: false, action, error: formatBatchValidationErrors(errors) }
    }

    const genNodes = validated.filter((v) => v.nodeKind === 'generated')
    const missingAccNodes = genNodes.filter((v) => v.missingAcceptance)
    const genericNodes = genNodes.filter((v) => v.isGenericBoilerplate)
    const qualityWarnings: string[] = []
    if (missingAccNodes.length > 0) {
      const sample = missingAccNodes.slice(0, 5).map((v) => v.title).join('、')
      qualityWarnings.push(`有 ${missingAccNodes.length}/${genNodes.length} 个生成类节点未配置 AI 审查（acceptance 为 0 条）：${sample}${missingAccNodes.length > 5 ? ' 等' : ''}，建议补充 2–5 条可核查标准`)
    }
    if (genericNodes.length > 0) {
      const sample = genericNodes.slice(0, 5).map((v) => v.title).join('、')
      qualityWarnings.push(`有 ${genericNodes.length}/${genNodes.length} 个生成类节点【表达逻辑】偏短或疑似空泛套话：${sample}${genericNodes.length > 5 ? ' 等' : ''}，建议精读参考文档章节后补充具体要素与结构`)
    }

    const batchPayload = {
      scenario: scenarioLabel,
      nodes: validated.map((v) => ({
        title: v.title,
        group: v.group ?? '',
        nodeKind: v.nodeKind,
        form: v.form ?? null,
        promptLen: v.prompt.length,
        contentLen: v.content.length,
        scriptLen: v.scriptText.length,
        scriptSha1: v.scriptText !== '' ? createHash('sha1').update(v.scriptText, 'utf8').digest('hex').slice(0, 12) : '',
        tags: v.tags ?? null,
        skills: v.skills ?? null,
        acceptance: v.acceptance ?? null,
      })),
    }
    const guard = checkLibraryConfirmGuard(exec, action, batchPayload, args.confirmed === true, args.confirmToken)
    if (!guard.ok) {
      const sampleTitles = validated.slice(0, 8).map((v) => `${v.group ? `[${v.group}] ` : ''}${v.title}`).join('、')
      const moreText = validated.length > 8 ? ` 等共 ${validated.length} 个节点` : `（共 ${validated.length} 个节点）`
      const formCount = validated.filter((v) => v.nodeKind === 'form').length
      const fixedCount = validated.filter((v) => v.nodeKind === 'fixed').length
      const scriptCount = validated.filter((v) => v.nodeKind === 'script').length
      const kindNotes: string[] = []
      if (formCount > 0) kindNotes.push(`${formCount} 个表单`)
      if (fixedCount > 0) kindNotes.push(`${fixedCount} 个固定模板`)
      if (scriptCount > 0) kindNotes.push(`${scriptCount} 个直出脚本`)
      if (genNodes.length > 0 && (formCount > 0 || fixedCount > 0 || scriptCount > 0)) kindNotes.push(`${genNodes.length} 个生成`)
      const kindNote = kindNotes.length > 0 ? `，含 ${kindNotes.join(' / ')} 节点` : ''
      const qaParts: string[] = []
      if (missingAccNodes.length > 0) qaParts.push(`${missingAccNodes.length} 节缺AI审查`)
      if (genericNodes.length > 0) qaParts.push(`${genericNodes.length} 节疑似空泛`)
      const qaNote = qaParts.length > 0 ? `；⚠ 质量体检：${qaParts.join('、')}` : ''
      const bypassPrefix = guard.blockedBypass ? '【已拦截未授权直接落盘】' : ''
      const previewText = `${bypassPrefix}将修改${scopeTitle}（${impactNote}）：批量新建 ${sampleTitles}${moreText}${kindNote}${qaNote}`
      const confirmSummary = `共新建 ${validated.length} 个节点（${summaryScope}${kindNote}${qaNote}）`
      const confirmDetails = validated.map((v, idx) => {
        const prefix = `${idx + 1}. ${v.group ? `[${v.group}] ` : ''}${v.title}`
        if (v.nodeKind === 'form' && v.form != null) {
          const exposeTag = v.form.exposeVars !== false ? '共享变量' : '不共享变量'
          const fieldsBrief = summarizeFormFieldNames(v.form, 4)
          return `${prefix} [表单·${v.form.fields.length}字段·${exposeTag}：${fieldsBrief}]`
        }
        if (v.nodeKind === 'script') {
          if (v.scriptText.trim() !== '') {
            return `${prefix} [直出脚本·${Buffer.byteLength(v.scriptText, 'utf8')}B]`
          }
          return `${prefix} [直出脚本·默认模板]`
        }
        if (v.nodeKind === 'fixed') {
          if (v.tplSummary != null) {
            return `${prefix} [固定模板·${v.tplVarCount}变量·${v.tplAiSlotCount} AI槽位${v.tplMissingVars > 0 ? `·待填${v.tplMissingVars}` : ''}]`
          }
          return `${prefix} [固定模板]`
        }
        const accCount = v.acceptance?.length ?? 0
        const flags: string[] = []
        if (v.missingAcceptance) flags.push('缺AI审查')
        if (v.isGenericBoilerplate) flags.push('逻辑偏空泛')
        const warnPart = flags.length > 0 ? `｜⚠ ${flags.join('/')}` : ''
        return `${prefix} [生成·${v.prompt.trim().length}字·${accCount}条审查${warnPart}]`
      })
      return {
        ok: true,
        action,
        needsConfirmation: true,
        confirmToken: guard.confirmToken,
        scenario: scenarioLabel,
        createdCount: validated.length,
        preview: previewText,
        ...(qualityWarnings.length > 0 ? { qualityWarnings } : {}),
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
          ...(v.nodeKind === 'form' && v.form !== undefined ? { form: v.form } : {}),
          ...(v.nodeKind === 'generated' && v.prompt.trim() !== '' ? { prompt: v.prompt } : {}),
          ...(v.nodeKind === 'fixed' ? { templateText: v.content } : {}),
          ...(v.nodeKind === 'script' ? { scriptText: v.scriptText } : {}),
          ...(v.tags !== undefined ? { tags: v.tags } : {}),
          ...(v.nodeKind !== 'form' && v.skills !== undefined ? { skills: v.skills } : {}),
          ...(v.nodeKind !== 'form' && v.acceptance !== undefined ? { acceptance: v.acceptance } : {}),
        })),
      })
      const createdNodes = batchRes.created.map((r) => ({ id: r.id, key: r.key, title: r.title, nodeKind: r.nodeKind }))
      syncSharedNodesManifests(deps, nodesDir, manifestFile)
      try { deps.cloudDaemon?.notifyLocalAssetsWrite?.() } catch { /* ignore */ }
      deps.log?.('host tool library action', {
        action,
        scenario: scenarioLabel,
        createdCount: createdNodes.length,
        firstNodeId: createdNodes[0]?.id,
      })
      const first = createdNodes[0]
      return {
        ok: true,
        action,
        needsConfirmation: false,
        scenario: scenarioLabel,
        ...(first != null ? { nodeId: first.id, nodeKey: first.key, title: first.title } : {}),
        createdCount: createdNodes.length,
        createdNodes,
        ...(qualityWarnings.length > 0 ? { qualityWarnings } : {}),
        preview: `已在${inScopeTitle}中批量新建 ${createdNodes.length} 个节点`,
        uiAction: {
          kind: 'open_manager',
          label: first != null ? `在节点库定位「${first.title}」` : '打开节点库查看',
          manager: 'nodes',
          ...(managerScenario != null ? { scenario: managerScenario } : {}),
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
    const rawPrompt = typeof args.prompt === 'string' ? args.prompt : ''
    const content = typeof args.content === 'string' ? args.content : ''
    const rawScriptText = typeof args.scriptText === 'string' ? args.scriptText : ''
    const kindRes = resolveCreateNodeKind({
      rawNodeKind: args.nodeKind,
      rawMode: args.mode,
      hasForm: args.form !== undefined,
      hasContent: content.trim() !== '',
      hasScript: rawScriptText.trim() !== '',
      hasPrompt: rawPrompt.trim() !== '',
    })
    if (!kindRes.ok) return { ok: false, action, error: kindRes.error }
    const nodeKind = kindRes.nodeKind
    const scriptText = nodeKind === 'script' ? (rawScriptText.trim() !== '' ? rawScriptText : content) : ''
    const nodeGroup = typeof args.group === 'string' && args.group.trim() !== '' ? args.group.trim() : undefined

    let parsedForm: UnitForm | undefined
    let prompt = ''
    let tplSummaryText: string | undefined
    let tplVarCount = 0
    let tplAiSlotCount = 0
    let qualityWarnings: string[] = []

    if (nodeKind === 'form') {
      if (args.form === undefined) {
        return { ok: false, action, error: '表单类节点（nodeKind="form"）必须提供合法的 form 定义（含 title 与至少 1 个 fields 字段）' }
      }
      const formRes = validateNodeFormArg(args.form, `新建表单节点《${title}》的 form`)
      if (!formRes.ok) return { ok: false, action, error: formRes.error }
      parsedForm = formRes.form
    } else if (nodeKind === 'script') {
      if (scriptText.trim() !== '') {
        if (Buffer.byteLength(scriptText, 'utf8') > SCRIPT_MAX_BYTES) {
          return { ok: false, action, error: `直出脚本超长（上限 ${SCRIPT_MAX_BYTES} 字节）` }
        }
        const syn = validateUnitScriptSyntax(scriptText)
        if (!syn.ok) return { ok: false, action, error: syn.error ?? '直出脚本语法错误' }
      }
    } else if (nodeKind === 'fixed') {
      if (content.trim() !== '') {
        const precheck = inspectFixedTemplateSummary(content, buildScenarioVarsMap())
        if (!precheck.ok) {
          return { ok: false, action, error: `固定模板语法错误：${precheck.error}` }
        }
        tplSummaryText = precheck.summaryText
        tplVarCount = precheck.usedVars.length
        tplAiSlotCount = precheck.aiSlotCount
      }
    } else {
      prompt = normalizeNodePromptMarkdown(rawPrompt, { ensureDefaultFormat: true })
      const promptHeadingErr = validateNodePromptHeadings(prompt)
      if (promptHeadingErr != null) return { ok: false, action, error: promptHeadingErr }
      const audit = auditNodePromptQuality(prompt, acceptanceRes.value)
      qualityWarnings = audit.warnings
    }

    const createGuard = checkLibraryConfirmGuard(
      exec,
      action,
      {
        scenario: scenarioLabel,
        title,
        group: nodeGroup ?? '',
        nodeKind,
        form: parsedForm ?? null,
        prompt,
        content,
        scriptText,
        tags: tagsRes.value ?? null,
        skills: skillsRes.value ?? null,
        acceptance: acceptanceRes.value ?? null,
      },
      args.confirmed === true,
      args.confirmToken,
    )
    if (!createGuard.ok) {
      const extras: string[] = []
      const confirmDetails: string[] = []
      const kindLabel = nodeKind === 'form' ? '表单' : (nodeKind === 'script' ? '脚本直出' : (nodeKind === 'fixed' ? '固定模板' : '生成'))
      if (nodeKind === 'form' && parsedForm != null) {
        const exposeText = parsedForm.exposeVars !== false ? '共享全局变量' : '不共享全局变量'
        const fieldBrief = summarizeFormFieldNames(parsedForm, 6)
        extras.push(`${parsedForm.fields.length} 个字段`)
        extras.push(exposeText)
        extras.push(`字段：${fieldBrief}`)
        confirmDetails.push(`目标节点：${nodeGroup ? `[${nodeGroup}] ` : ''}${title} [表单·${parsedForm.fields.length}字段·${exposeText}]`)
        confirmDetails.push(`表单字段：${parsedForm.fields.map((f) => `${f.label}(${f.key}:${f.type})`).join('、')}`)
      } else if (nodeKind === 'script') {
        const badge = scriptText.trim() !== ''
          ? `[直出脚本·${Buffer.byteLength(scriptText, 'utf8')}B]`
          : '[直出脚本·默认模板]'
        confirmDetails.push(`目标节点：${nodeGroup ? `[${nodeGroup}] ` : ''}${title} ${badge}`)
      } else if (nodeKind === 'fixed') {
        const badge = tplSummaryText != null ? `[固定模板·${tplVarCount}变量·${tplAiSlotCount} AI槽位]` : '[固定模板]'
        confirmDetails.push(`目标节点：${nodeGroup ? `[${nodeGroup}] ` : ''}${title} ${badge}`)
        if (tplSummaryText !== undefined) {
          extras.push(`模板预检：${tplSummaryText}`)
          confirmDetails.push(`模板预检：${tplSummaryText}`)
        }
      } else {
        const accCount = acceptanceRes.value?.length ?? 0
        confirmDetails.push(`目标节点：${nodeGroup ? `[${nodeGroup}] ` : ''}${title} [生成·${prompt.trim().length}字·${accCount}条审查]`)
      }
      if (nodeGroup !== undefined) extras.push(`分组：${nodeGroup}`)
      if (tagsRes.value != null && tagsRes.value.length > 0) {
        extras.push(`标签：${tagsRes.value.join('、')}`)
        confirmDetails.push(`标签：${tagsRes.value.join('、')}`)
      }
      if (nodeKind !== 'form' && skillsRes.value != null && skillsRes.value.length > 0) {
        extras.push(`技能白名单：${skillsRes.value.join('、')}`)
        confirmDetails.push(`技能白名单：${skillsRes.value.join('、')}`)
      }
      if (nodeKind !== 'form' && acceptanceRes.value != null && acceptanceRes.value.length > 0) {
        extras.push(`验收标准：${acceptanceRes.value.length} 条`)
        confirmDetails.push(`验收标准：${acceptanceRes.value.length} 条`)
      }
      if (qualityWarnings.length > 0) {
        confirmDetails.push(`⚠ 质量体检：${qualityWarnings.join('；')}`)
      }
      const extraText = extras.length > 0 ? `（${extras.join('；')}）` : ''
      const bypassPrefix = createGuard.blockedBypass ? '【已拦截未授权直接落盘】' : ''
      const previewText = `${bypassPrefix}将修改${scopeTitle}（${impactNote}）：新建${kindLabel}节点《${title}》${extraText}`
      const confirmSummary = nodeKind === 'form' && parsedForm != null
        ? `新建表单节点「${title}」（${parsedForm.fields.length}字段·${parsedForm.exposeVars !== false ? '共享变量' : '不共享变量'}）`
        : `新建${kindLabel}节点「${title}」`
      return {
        ok: true,
        action,
        needsConfirmation: true,
        confirmToken: createGuard.confirmToken,
        scenario: scenarioLabel,
        title,
        preview: previewText,
        ...(qualityWarnings.length > 0 ? { qualityWarnings } : {}),
        uiAction: {
          kind: 'confirm_action',
          label: '确认新建',
          confirmToken: createGuard.confirmToken,
          confirmPreview: previewText.slice(0, 160),
          confirmSummary,
          confirmDetails,
          confirmStatus: 'pending',
        },
      }
    }

    try {
      // 仅透传安全字段，严格禁止 cmd / output / card 等结构或执行字段
      const res = await createScenarioNode({
        nodesDir,
        manifestFile,
        nodeKind,
        title,
        ...(nodeGroup !== undefined ? { group: nodeGroup } : {}),
        ...(nodeKind === 'form' && parsedForm !== undefined ? { form: parsedForm } : {}),
        ...(nodeKind === 'generated' && prompt.trim() !== '' ? { prompt } : {}),
        ...(nodeKind === 'fixed' ? { templateText: content } : {}),
        ...(nodeKind === 'script' ? { scriptText } : {}),
        ...(tagsRes.value !== undefined ? { tags: tagsRes.value } : {}),
        ...(nodeKind !== 'form' && skillsRes.value !== undefined ? { skills: skillsRes.value } : {}),
        ...(nodeKind !== 'form' && acceptanceRes.value !== undefined ? { acceptance: acceptanceRes.value } : {}),
      })
      syncSharedNodesManifests(deps, nodesDir, manifestFile)
      try { deps.cloudDaemon?.notifyLocalAssetsWrite?.() } catch { /* ignore */ }
      deps.log?.('host tool library action', {
        action,
        scenario: scenarioLabel,
        nodeId: res.id,
        nodeKey: res.key,
        nodeKind,
      })
      return {
        ok: true,
        action,
        needsConfirmation: false,
        scenario: scenarioLabel,
        nodeId: res.id,
        nodeKey: res.key,
        title: res.title,
        ...(qualityWarnings.length > 0 ? { qualityWarnings } : {}),
        preview: `已在${inScopeTitle}中新建${nodeKind === 'form' ? '表单' : (nodeKind === 'script' ? '脚本直出' : (nodeKind === 'fixed' ? '固定模板' : '生成'))}节点《${res.title}》`,
        uiAction: {
          kind: 'open_manager',
          label: `在节点库查看「${res.title}」`,
          manager: 'nodes',
          ...(managerScenario != null ? { scenario: managerScenario } : {}),
          nodeKey: res.key,
        },
      }
    } catch (e) {
      return { ok: false, action, error: e instanceof Error ? e.message : String(e) }
    }
  }

  if (action === 'batch_update_nodes') {
    const rawUpdates = Array.isArray(args.updates) ? args.updates : []
    if (rawUpdates.length === 0) {
      return { ok: false, action, error: `batch_update_nodes 需要提供非空的 updates 数组（1–${BATCH_CREATE_NODES_MAX} 个节点）` }
    }
    if (rawUpdates.length > BATCH_CREATE_NODES_MAX) {
      return { ok: false, action, error: `单次 batch_update_nodes 最多修改 ${BATCH_CREATE_NODES_MAX} 个节点（当前 ${rawUpdates.length} 个），请按章分批调用` }
    }

    const lib = await loadNodeLibrary(nodesDir)
    let cachedScVars: Record<string, string> | null = null
    const seenKeys = new Set<string>()

    interface ValidatedBatchUpdate {
      hit: NodeDef
      beforePromptChars: number
      beforeContentChars: number
      beforeMode: string
      nextTitle?: string
      nextMode?: 'generated' | 'fixed'
      nextPrompt?: string
      nextContent?: string
      nextForm?: UnitForm
      nextTags?: string[]
      nextSkills?: string[]
      nextAcceptance?: string[]
      tplSummary?: string
      willChange: string[]
      auditWarnings: string[]
      isGenericBoilerplate: boolean
      missingAcceptance: boolean
      isGeneratedAfter: boolean
    }

    const validated: ValidatedBatchUpdate[] = []
    const errors: string[] = []
    for (let i = 0; i < rawUpdates.length; i += 1) {
      const item = rawUpdates[i] as { [key: string]: unknown }
      const idxLabel = `第 ${i + 1} 项`
      const targetRef = String(item?.nodeId ?? '').trim()
      if (targetRef === '') {
        errors.push(`${idxLabel}缺少非空 nodeId`)
        continue
      }
      const hitRes = resolveTargetNodeDef(lib.defs, targetRef, sc?.name ?? '', sharedFallback)
      if (!hitRes.ok) {
        errors.push(`${idxLabel}：${hitRes.error}`)
        continue
      }
      const hit = hitRes.def
      if (seenKeys.has(hit.key)) {
        errors.push(`${idxLabel}与前面条目指向同一节点「${hit.title}（${hit.key}）」，请合并为单条更新`)
        continue
      }
      seenKeys.add(hit.key)

      let itemFailed = false
      const itemAllowShrink = item?.allowLargeShrink === true || allowLargeShrink
      const nextTitle = typeof item?.title === 'string' && item.title.trim() !== '' ? item.title.trim() : undefined
      let nextMode: 'generated' | 'fixed' | undefined
      if (item?.mode !== undefined) {
        if (item.mode !== 'generated' && item.mode !== 'fixed') {
          errors.push(`${idxLabel}「${hit.title}」：mode 仅支持 generated 或 fixed`)
          itemFailed = true
        } else {
          nextMode = item.mode
        }
      }
      const rawNextPrompt = typeof item?.prompt === 'string' ? item.prompt : undefined
      const nextContent = typeof item?.content === 'string' ? item.content : undefined

      let nextForm: UnitForm | undefined
      if (item?.form !== undefined) {
        const formRes = validateNodeFormArg(item.form, `${idxLabel}「${hit.title}」的 form`)
        if (!formRes.ok) {
          errors.push(formRes.error)
          itemFailed = true
        } else {
          nextForm = formRes.form
        }
      }

      const itemTags = validateNodeStringArrayArg(item?.tags, 'tags')
      if (!itemTags.ok) {
        errors.push(`${idxLabel}「${hit.title}」：${itemTags.error}`)
        itemFailed = true
      }
      const itemSkills = validateNodeSkillsArg(item?.skills)
      if (!itemSkills.ok) {
        errors.push(`${idxLabel}「${hit.title}」：${itemSkills.error}`)
        itemFailed = true
      }
      const itemAcc = validateNodeStringArrayArg(item?.acceptance, 'acceptance')
      if (!itemAcc.ok) {
        errors.push(`${idxLabel}「${hit.title}」：${itemAcc.error}`)
        itemFailed = true
      }

      if (
        !itemFailed
        && nextTitle === undefined
        && nextMode === undefined
        && rawNextPrompt === undefined
        && nextContent === undefined
        && nextForm === undefined
        && (itemTags.ok ? itemTags.value === undefined : true)
        && (itemSkills.ok ? itemSkills.value === undefined : true)
        && (itemAcc.ok ? itemAcc.value === undefined : true)
      ) {
        errors.push(`${idxLabel}「${hit.title}」至少需要提供 title、mode、prompt、content、form、tags、skills 或 acceptance 之一`)
        continue
      }

      const currentDetail = await readScenarioNodeDetail(nodesDir, hit.key)
      const isFormNode = currentDetail.def.form != null
      if (isFormNode && (nextMode !== undefined || nextContent !== undefined)) {
        errors.push(`${idxLabel}「${hit.title}」是表单节点，不支持切换执行模式或编辑固定模板正文`)
        itemFailed = true
      }
      if (!isFormNode && nextForm !== undefined) {
        errors.push(`${idxLabel}「${hit.title}」不是表单节点，不支持修改 form 定义`)
        itemFailed = true
      }
      if (isFormNode && nextForm !== undefined) {
        let prevForm: UnitForm | null = null
        try { prevForm = parseUnitForm(currentDetail.def.form, '旧 form') } catch { prevForm = null }
        const reservedIssues = checkReservedFormKeys(currentDetail.def.id, prevForm, nextForm)
        if (reservedIssues.length > 0) {
          errors.push(`${idxLabel}「${hit.title}」：${reservedIssues.join('；')}`)
          itemFailed = true
        }
      }

      const effectiveMode = nextMode ?? (currentDetail.def.mode ?? 'generated')
      const isGeneratedAfter = !isFormNode && effectiveMode === 'generated'

      let nextPrompt: string | undefined
      if (rawNextPrompt !== undefined) {
        nextPrompt = normalizeNodePromptMarkdown(rawNextPrompt, { ensureDefaultFormat: isGeneratedAfter })
        const headingErr = validateNodePromptHeadings(nextPrompt)
        if (headingErr != null) {
          errors.push(`${idxLabel}「${hit.title}」：${headingErr}`)
          itemFailed = true
        } else {
          const shrinkErr = checkLargeShrink(
            stripDefaultNodeFormat(currentDetail.prompt),
            stripDefaultNodeFormat(nextPrompt),
            itemAllowShrink,
            `${idxLabel}「${hit.title}」节点提示词`,
          )
          if (shrinkErr != null) {
            errors.push(shrinkErr)
            itemFailed = true
          }
        }
      }

      let tplSummary: string | undefined
      if (nextContent !== undefined) {
        if (currentDetail.templateText.trim() !== '') {
          const shrinkErr = checkLargeShrink(
            currentDetail.templateText,
            nextContent,
            itemAllowShrink,
            `${idxLabel}「${hit.title}」固定模板正文`,
          )
          if (shrinkErr != null) {
            errors.push(shrinkErr)
            itemFailed = true
          }
        }
        if (effectiveMode === 'fixed' && nextContent.trim() !== '') {
          if (cachedScVars == null) cachedScVars = buildScenarioVarsMap()
          const precheck = inspectFixedTemplateSummary(nextContent, cachedScVars)
          if (!precheck.ok) {
            errors.push(`${idxLabel}「${hit.title}」固定模板语法错误：${precheck.error}`)
            itemFailed = true
          } else {
            tplSummary = precheck.summaryText
          }
        }
      }

      if (itemFailed) continue

      let auditWarnings: string[] = []
      let isGenericBoilerplate = false
      let missingAcceptance = false
      if (isGeneratedAfter && (nextPrompt !== undefined || (itemAcc.ok && itemAcc.value !== undefined))) {
        const audit = auditNodePromptQuality(
          nextPrompt ?? currentDetail.prompt,
          (itemAcc.ok ? itemAcc.value : undefined) ?? currentDetail.def.acceptance,
        )
        auditWarnings = audit.warnings
        isGenericBoilerplate = audit.isGenericBoilerplate
        missingAcceptance = audit.missingAcceptance
      }

      const willChange = [
        ...(nextTitle !== undefined ? ['标题'] : []),
        ...(nextMode !== undefined ? ['执行模式'] : []),
        ...(nextPrompt !== undefined ? ['提示词'] : []),
        ...(nextContent !== undefined ? ['固定正文'] : []),
        ...(nextForm !== undefined ? ['表单结构'] : []),
        ...(itemTags.ok && itemTags.value !== undefined ? ['标签'] : []),
        ...(itemSkills.ok && itemSkills.value !== undefined ? ['技能白名单'] : []),
        ...(itemAcc.ok && itemAcc.value !== undefined ? ['验收标准'] : []),
      ]

      validated.push({
        hit,
        beforePromptChars: currentDetail.prompt.trim().length,
        beforeContentChars: currentDetail.templateText.trim().length,
        beforeMode: currentDetail.def.mode ?? 'generated',
        ...(nextTitle !== undefined ? { nextTitle } : {}),
        ...(nextMode !== undefined ? { nextMode } : {}),
        ...(nextPrompt !== undefined ? { nextPrompt } : {}),
        ...(nextContent !== undefined ? { nextContent } : {}),
        ...(nextForm !== undefined ? { nextForm } : {}),
        ...(itemTags.ok && itemTags.value !== undefined ? { nextTags: itemTags.value } : {}),
        ...(itemSkills.ok && itemSkills.value !== undefined ? { nextSkills: itemSkills.value } : {}),
        ...(itemAcc.ok && itemAcc.value !== undefined ? { nextAcceptance: itemAcc.value } : {}),
        ...(tplSummary !== undefined ? { tplSummary } : {}),
        willChange,
        auditWarnings,
        isGenericBoilerplate,
        missingAcceptance,
        isGeneratedAfter,
      })
    }

    if (errors.length > 0) {
      return { ok: false, action, error: formatBatchValidationErrors(errors) }
    }

    const genAudited = validated.filter((v) => v.isGeneratedAfter && (v.nextPrompt !== undefined || v.nextAcceptance !== undefined))
    const missingAccNodes = genAudited.filter((v) => v.missingAcceptance)
    const genericNodes = genAudited.filter((v) => v.isGenericBoilerplate)
    const qualityWarnings: string[] = []
    if (missingAccNodes.length > 0) {
      const sample = missingAccNodes.slice(0, 5).map((v) => v.hit.title).join('、')
      qualityWarnings.push(`有 ${missingAccNodes.length} 个生成类节点未配置 AI 审查（acceptance 为 0 条）：${sample}${missingAccNodes.length > 5 ? ' 等' : ''}`)
    }
    if (genericNodes.length > 0) {
      const sample = genericNodes.slice(0, 5).map((v) => v.hit.title).join('、')
      qualityWarnings.push(`有 ${genericNodes.length} 个生成类节点【表达逻辑】偏短或疑似空泛套话：${sample}${genericNodes.length > 5 ? ' 等' : ''}`)
    }

    const batchUpdPayload = {
      scenario: scenarioLabel,
      updates: validated.map((v) => ({
        key: v.hit.key,
        nextTitle: v.nextTitle ?? null,
        nextMode: v.nextMode ?? null,
        nextPrompt: v.nextPrompt ?? null,
        nextContent: v.nextContent ?? null,
        nextForm: v.nextForm ?? null,
        nextTags: v.nextTags ?? null,
        nextSkills: v.nextSkills ?? null,
        nextAcceptance: v.nextAcceptance ?? null,
      })),
    }
    const guard = checkLibraryConfirmGuard(exec, action, batchUpdPayload, args.confirmed === true, args.confirmToken)
    if (!guard.ok) {
      const sampleNames = validated.slice(0, 8).map((v) => v.hit.title).join('、')
      const moreText = validated.length > 8 ? ` 等共 ${validated.length} 个节点` : `（共 ${validated.length} 个节点）`
      const qaParts: string[] = []
      if (missingAccNodes.length > 0) qaParts.push(`${missingAccNodes.length} 节缺AI审查`)
      if (genericNodes.length > 0) qaParts.push(`${genericNodes.length} 节疑似空泛`)
      const qaNote = qaParts.length > 0 ? `；⚠ 质量体检：${qaParts.join('、')}` : ''
      const bypassPrefix = guard.blockedBypass ? '【已拦截未授权直接落盘】' : ''
      const previewText = `${bypassPrefix}将修改${scopeTitle}（${impactNote}）：批量修改 ${sampleNames}${moreText}${qaNote}`
      const confirmSummary = `共修改 ${validated.length} 个节点（${summaryScope}${qaNote}）`
      const confirmDetails = validated.map((v, idx) => {
        const parts: string[] = []
        if (v.nextMode !== undefined) parts.push(`模式 ${v.beforeMode}→${v.nextMode}`)
        if (v.nextPrompt !== undefined) parts.push(`提示词 ${v.beforePromptChars}→${v.nextPrompt.trim().length}字`)
        if (v.nextContent !== undefined) parts.push(`固定正文 ${v.beforeContentChars}→${v.nextContent.trim().length}字`)
        if (v.nextForm !== undefined) parts.push(`表单 ${v.nextForm.fields.length}字段`)
        if (v.nextAcceptance !== undefined) parts.push(`审查 ${v.nextAcceptance.length}条`)
        const flags: string[] = []
        if (v.missingAcceptance) flags.push('缺AI审查')
        if (v.isGenericBoilerplate) flags.push('逻辑偏空泛')
        const deltaStr = parts.length > 0 ? `（${parts.join('，')}）` : ''
        const warnStr = flags.length > 0 ? `｜⚠ ${flags.join('/')}` : ''
        return `${idx + 1}. ${v.hit.title}（${v.hit.id}）：${v.willChange.join('、')}${deltaStr}${warnStr}`
      })
      return {
        ok: true,
        action,
        needsConfirmation: true,
        confirmToken: guard.confirmToken,
        scenario: scenarioLabel,
        updatedCount: validated.length,
        preview: previewText,
        ...(qualityWarnings.length > 0 ? { qualityWarnings } : {}),
        uiAction: {
          kind: 'confirm_action',
          label: `确认修改（${validated.length}个节点）`,
          confirmToken: guard.confirmToken,
          confirmPreview: previewText.slice(0, 160),
          confirmSummary,
          confirmDetails,
          confirmStatus: 'pending',
        },
      }
    }

    try {
      const updatedNodes: Array<{ id: string; key: string; title: string; changed: string[] }> = []
      for (const v of validated) {
        const res = await editScenarioNode({
          nodesDir,
          manifestFile,
          key: v.hit.key,
          ...(v.nextTitle !== undefined ? { title: v.nextTitle } : {}),
          ...(v.nextMode !== undefined ? { mode: v.nextMode } : {}),
          ...(v.nextPrompt !== undefined ? { prompt: v.nextPrompt } : {}),
          ...(v.nextContent !== undefined ? { templateText: v.nextContent } : {}),
          ...(v.nextForm !== undefined ? { form: v.nextForm } : {}),
          ...(v.nextTags !== undefined ? { tags: v.nextTags } : {}),
          ...(v.nextSkills !== undefined ? { skills: v.nextSkills } : {}),
          ...(v.nextAcceptance !== undefined ? { acceptance: v.nextAcceptance } : {}),
        })
        updatedNodes.push({
          id: v.hit.id,
          key: v.hit.key,
          title: v.nextTitle ?? v.hit.title,
          changed: res.changed,
        })
      }
      syncSharedNodesManifests(deps, nodesDir, manifestFile)
      try { deps.cloudDaemon?.notifyLocalAssetsWrite?.() } catch { /* ignore */ }
      deps.log?.('host tool library action', {
        action,
        scenario: scenarioLabel,
        updatedCount: updatedNodes.length,
        firstNodeId: updatedNodes[0]?.id,
      })
      const first = updatedNodes[0]
      return {
        ok: true,
        action,
        needsConfirmation: false,
        scenario: scenarioLabel,
        ...(first != null ? { nodeId: first.id, nodeKey: first.key, title: first.title } : {}),
        updatedCount: updatedNodes.length,
        updatedNodes,
        ...(qualityWarnings.length > 0 ? { qualityWarnings } : {}),
        preview: `已在${inScopeTitle}中批量更新 ${updatedNodes.length} 个节点`,
        uiAction: {
          kind: 'open_manager',
          label: first != null ? `在节点库查看「${first.title}」` : '打开节点库查看',
          manager: 'nodes',
          ...(managerScenario != null ? { scenario: managerScenario } : {}),
          ...(first != null ? { nodeKey: first.key } : {}),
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
  const hitRes = resolveTargetNodeDef(lib.defs, targetRef, sc?.name ?? '', sharedFallback)
  if (!hitRes.ok) {
    return { ok: false, action, error: hitRes.error }
  }
  const hit = hitRes.def

  const nextTitle = typeof args.title === 'string' && args.title.trim() !== '' ? args.title.trim() : undefined
  const rawNextPrompt = typeof args.prompt === 'string' ? args.prompt : undefined
  const nextScriptText = typeof args.scriptText === 'string'
    ? args.scriptText
    : (topExplicitMode === 'script' || topNodeKind === 'script' ? (typeof args.content === 'string' ? args.content : undefined) : undefined)
  const nextContent = nextScriptText !== undefined ? undefined : (typeof args.content === 'string' ? args.content : undefined)
  const nextMode = topExplicitMode ?? (topNodeKind === 'script' || topNodeKind === 'fixed' || topNodeKind === 'generated' ? topNodeKind : undefined)
  let nextForm: UnitForm | undefined
  if (args.form !== undefined) {
    const formRes = validateNodeFormArg(args.form, `节点「${hit.title}」的 form`)
    if (!formRes.ok) return { ok: false, action, error: formRes.error }
    nextForm = formRes.form
  }

  if (
    nextTitle === undefined
    && rawNextPrompt === undefined
    && nextContent === undefined
    && nextScriptText === undefined
    && nextMode === undefined
    && nextForm === undefined
    && tagsRes.value === undefined
    && skillsRes.value === undefined
    && acceptanceRes.value === undefined
  ) {
    return { ok: false, action, error: 'update_node 至少需要提供 title、mode、nodeKind、prompt、content、scriptText、form、tags、skills 或 acceptance 之一' }
  }

  const currentDetail = await readScenarioNodeDetail(nodesDir, hit.key)
  const isFormNode = currentDetail.def.form != null
  if (isFormNode && (nextMode !== undefined || nextContent !== undefined || nextScriptText !== undefined)) {
    return { ok: false, action, error: '表单节点暂不支持切换执行模式或编辑固定模板/直出脚本' }
  }
  if (nextScriptText !== undefined && nextScriptText.trim() !== '') {
    if (Buffer.byteLength(nextScriptText, 'utf8') > SCRIPT_MAX_BYTES) {
      return { ok: false, action, error: `直出脚本超长（上限 ${SCRIPT_MAX_BYTES} 字节）` }
    }
    const syn = validateUnitScriptSyntax(nextScriptText)
    if (!syn.ok) return { ok: false, action, error: syn.error ?? '直出脚本语法错误' }
  }
  if (!isFormNode && nextForm !== undefined) {
    return { ok: false, action, error: '仅表单类节点支持修改 form 字段定义（如需表单请新建 nodeKind="form" 节点）' }
  }
  if (isFormNode && nextForm !== undefined) {
    let prevForm: UnitForm | null = null
    try { prevForm = parseUnitForm(currentDetail.def.form, '旧 form') } catch { prevForm = null }
    const reservedIssues = checkReservedFormKeys(currentDetail.def.id, prevForm, nextForm)
    if (reservedIssues.length > 0) {
      return { ok: false, action, error: reservedIssues.join('；') }
    }
  }

  const effectiveMode = nextMode ?? (currentDetail.def.mode ?? 'generated')
  const isGeneratedAfter = !isFormNode && effectiveMode === 'generated'

  let nextPrompt: string | undefined
  if (rawNextPrompt !== undefined) {
    nextPrompt = normalizeNodePromptMarkdown(rawNextPrompt, { ensureDefaultFormat: isGeneratedAfter })
    const promptHeadingErr = validateNodePromptHeadings(nextPrompt)
    if (promptHeadingErr != null) return { ok: false, action, error: promptHeadingErr }
    const shrinkErr = checkLargeShrink(
      stripDefaultNodeFormat(currentDetail.prompt),
      stripDefaultNodeFormat(nextPrompt),
      allowLargeShrink,
      '节点提示词',
    )
    if (shrinkErr != null) return { ok: false, action, error: shrinkErr }
  }

  let tplSummaryText: string | undefined
  if (nextContent !== undefined) {
    if (currentDetail.templateText.trim() !== '') {
      const shrinkErr = checkLargeShrink(currentDetail.templateText, nextContent, allowLargeShrink, '固定模板正文')
      if (shrinkErr != null) return { ok: false, action, error: shrinkErr }
    }
    if (effectiveMode === 'fixed' && nextContent.trim() !== '') {
      const precheck = inspectFixedTemplateSummary(nextContent, buildScenarioVarsMap())
      if (!precheck.ok) {
        return { ok: false, action, error: `固定模板语法错误：${precheck.error}` }
      }
      tplSummaryText = precheck.summaryText
    }
  }

  let qualityWarnings: string[] = []
  if (isGeneratedAfter && (nextPrompt !== undefined || acceptanceRes.value !== undefined)) {
    const audit = auditNodePromptQuality(
      nextPrompt ?? currentDetail.prompt,
      acceptanceRes.value ?? currentDetail.def.acceptance,
    )
    qualityWarnings = audit.warnings
  }

  const willChange = [
    ...(nextTitle !== undefined ? ['标题'] : []),
    ...(nextMode !== undefined ? ['执行模式'] : []),
    ...(nextPrompt !== undefined ? ['提示词'] : []),
    ...(nextContent !== undefined ? ['固定正文'] : []),
    ...(nextScriptText !== undefined ? ['直出脚本'] : []),
    ...(nextForm !== undefined ? ['表单结构'] : []),
    ...(tagsRes.value !== undefined ? ['标签'] : []),
    ...(skillsRes.value !== undefined ? ['技能白名单'] : []),
    ...(acceptanceRes.value !== undefined ? ['验收标准'] : []),
  ]

  const updGuard = checkLibraryConfirmGuard(
    exec,
    action,
    {
      scenario: scenarioLabel,
      nodeKey: hit.key,
      nextTitle: nextTitle ?? null,
      nextMode: nextMode ?? null,
      nextPrompt: nextPrompt ?? null,
      nextContent: nextContent ?? null,
      nextScriptText: nextScriptText ?? null,
      nextForm: nextForm ?? null,
      tags: tagsRes.value ?? null,
      skills: skillsRes.value ?? null,
      acceptance: acceptanceRes.value ?? null,
    },
    args.confirmed === true,
    args.confirmToken,
  )
  if (!updGuard.ok) {
    const deltas: string[] = []
    const confirmDetails: string[] = [
      `目标节点：${hit.title}（${hit.id} · ${hit.key}）`,
    ]
    if (nextTitle !== undefined) {
      confirmDetails.push(`标题：${hit.title} → ${nextTitle}`)
    }
    if (nextMode !== undefined) {
      const d = `模式 ${currentDetail.def.mode ?? 'generated'} → ${nextMode}`
      deltas.push(d)
      confirmDetails.push(`执行模式：${currentDetail.def.mode ?? 'generated'} → ${nextMode}`)
    }
    if (nextPrompt !== undefined) {
      const d = `提示词 ${currentDetail.prompt.trim().length} → ${nextPrompt.trim().length} 字`
      deltas.push(d)
      confirmDetails.push(`写作提示词：${currentDetail.prompt.trim().length} → ${nextPrompt.trim().length} 字`)
    }
    if (nextContent !== undefined) {
      const d = `固定正文 ${currentDetail.templateText.trim().length} → ${nextContent.trim().length} 字`
      deltas.push(d)
      confirmDetails.push(`固定模板正文：${currentDetail.templateText.trim().length} → ${nextContent.trim().length} 字`)
    }
    if (nextScriptText !== undefined) {
      const d = `直出脚本 ${currentDetail.scriptText.trim().length} → ${nextScriptText.trim().length} 字（已过语法校验）`
      deltas.push(d)
      confirmDetails.push(`直出脚本：${currentDetail.scriptText.trim().length} → ${nextScriptText.trim().length} 字`)
    }
    if (nextForm !== undefined) {
      const exposeText = nextForm.exposeVars !== false ? '共享全局变量' : '不共享全局变量'
      const d = `表单 ${nextForm.fields.length} 个字段（${exposeText}）`
      deltas.push(d)
      confirmDetails.push(`表单结构：${nextForm.fields.length} 个字段（${exposeText}：${summarizeFormFieldNames(nextForm, 6)}）`)
    }
    if (tplSummaryText !== undefined) {
      deltas.push(`模板预检：${tplSummaryText}`)
      confirmDetails.push(`模板预检：${tplSummaryText}`)
    }
    if (tagsRes.value !== undefined) {
      confirmDetails.push(`标签：${tagsRes.value.length > 0 ? tagsRes.value.join('、') : '清空'}`)
    }
    if (skillsRes.value !== undefined) {
      confirmDetails.push(`技能白名单：${skillsRes.value.length > 0 ? skillsRes.value.join('、') : '清空'}`)
    }
    if (acceptanceRes.value !== undefined) {
      confirmDetails.push(`验收标准：${acceptanceRes.value.length} 条`)
    }
    if (qualityWarnings.length > 0) {
      confirmDetails.push(`⚠ 质量体检：${qualityWarnings.join('；')}`)
    }
    const deltaText = deltas.length > 0 ? `（${deltas.join('；')}）` : ''
    const bypassPrefix = updGuard.blockedBypass ? '【已拦截未授权直接落盘】' : ''
    const previewText = `${bypassPrefix}将修改${scopeTitle}（${impactNote}）：修改节点「${hit.title}（${hit.id}）」的${willChange.join('、')}${deltaText}`
    const confirmSummary = `修改节点「${hit.title}」· ${willChange.join('、')}`
    return {
      ok: true,
      action,
      needsConfirmation: true,
      confirmToken: updGuard.confirmToken,
      scenario: scenarioLabel,
      nodeId: hit.id,
      nodeKey: hit.key,
      title: nextTitle ?? hit.title,
      changed: willChange,
      preview: previewText,
      ...(qualityWarnings.length > 0 ? { qualityWarnings } : {}),
      uiAction: {
        kind: 'confirm_action',
        label: '确认修改',
        confirmToken: updGuard.confirmToken,
        confirmPreview: previewText.slice(0, 160),
        confirmSummary,
        confirmDetails,
        confirmStatus: 'pending',
      },
    }
  }

  try {
    // 仅透传安全字段，严格禁止 cmd / output / card 等结构或执行字段
    const res = await editScenarioNode({
      nodesDir,
      manifestFile,
      key: hit.key,
      ...(nextTitle !== undefined ? { title: nextTitle } : {}),
      ...(nextMode !== undefined ? { mode: nextMode } : {}),
      ...(nextPrompt !== undefined ? { prompt: nextPrompt } : {}),
      ...(nextContent !== undefined ? { templateText: nextContent } : {}),
      ...(nextScriptText !== undefined ? { scriptText: nextScriptText } : {}),
      ...(nextForm !== undefined ? { form: nextForm } : {}),
      ...(tagsRes.value !== undefined ? { tags: tagsRes.value } : {}),
      ...(skillsRes.value !== undefined ? { skills: skillsRes.value } : {}),
      ...(acceptanceRes.value !== undefined ? { acceptance: acceptanceRes.value } : {}),
    })
    syncSharedNodesManifests(deps, nodesDir, manifestFile)
    try { deps.cloudDaemon?.notifyLocalAssetsWrite?.() } catch { /* ignore */ }
    deps.log?.('host tool library action', {
      action,
      scenario: scenarioLabel,
      nodeId: hit.id,
      nodeKey: hit.key,
      changed: res.changed,
    })
    return {
      ok: true,
      action,
      needsConfirmation: false,
      scenario: scenarioLabel,
      nodeId: hit.id,
      nodeKey: hit.key,
      title: nextTitle ?? hit.title,
      changed: res.changed,
      ...(qualityWarnings.length > 0 ? { qualityWarnings } : {}),
      preview: `已更新${inScopeTitle}节点「${nextTitle ?? hit.title}（${hit.id}）」`,
      uiAction: {
        kind: 'open_manager',
        label: `查看节点：${nextTitle ?? hit.title}（${hit.id}）`,
        manager: 'nodes',
        ...(managerScenario != null ? { scenario: managerScenario } : {}),
        nodeKey: hit.key,
      },
    }
  } catch (e) {
    return { ok: false, action, error: e instanceof Error ? e.message : String(e) }
  }
}
