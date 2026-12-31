/**
 * 工作台助手全局资产库工具：7 类资产只读查询（solution_library_query）与节点/封面/场景框架受控写操作（solution_library_action）。
 */
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, extname, join, resolve as resolvePath } from 'node:path'
import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import { importCoverDocx } from '../coverimport.js'
import { createCover, ensureCoverLibrary, listCovers, readCover, updateCover, type CoverEntry } from '../coverlib.js'
import { parseCoverMd } from '../covermd.js'
import { createDeliverableTemplate, listDeliverableTemplates, readDeliverableTemplate, updateDeliverableTemplate, type DeliverableTemplateEntry } from '../deliverablelib.js'
import { normalizePreludeModuleTitle } from '../headingnum.js'
import { parseUnitForm } from '../formschema.js'
import { isPptAspectRatio, isPptThemeId, normalizePptDeck, type PptAspectRatio, type PptThemeId } from '../pptschema.js'
import { readScenarioNodeDetail } from '../libraryedit.js'
import { loadNodeLibrary, type NodeDef } from '../nodes.js'
import { safeDialogName, scenarioTemplateVarsOf, type RouteDeps } from '../routes/shared.js'
import { dryRunLibraryNodeScript } from '../routes/unit-script.js'
import { isScriptCmd } from '../scriptrunner.js'
import { scanScenarioRoots, type Scenario } from '../scenario.js'
import type { FrameworkSlot } from '../framework.js'
import { applySlotDepsUpdates, createBlankScenarioPack, normalizeFrameworkSlotsInput, readScenarioFrameworkStructure, saveScenarioFramework, validateNewScenarioFrameworkCandidate, validateScenarioFrameworkCandidate } from '../scenarioedit.js'
import type { ChatUiAction } from '../session-diag.js'
import { TEMPLATE_MAX_BYTES } from '../snippet.js'
import { agentCwdOf, assertNotScopedSubagent, hostAssetRootOf, type HostToolsDeps, inspectFixedTemplateSummary, listScenarioCandidates, resolveRegisteredProject, resolveScenarioByQuery, resolveSharedNodeLibraryTarget, resolveWhitelistedAttachment, scenarioCandidateSchema, scenarioDefaultInfo, scenarioLibraryPaths, textBlock, uiActionSchema } from './shared.js'
import { buildConfirmTargetKey, checkLibraryConfirmGuard, formatConfirmPendingFooter } from './confirm-guard.js'
import {
  checkLargeShrink,
  handleLibraryNodeAction,
  nodeFormOutputSchema,
  nodeFormParamCompactSchema,
  nodeFormParamSchema,
  nodeFormPatchParamCompactSchema,
  nodeFormPatchParamSchema,
  nodeTextPatchesParamCompactSchema,
  nodeTextPatchesParamSchema,
  serializeNodeFormDetail,
} from './library-node-actions.js'
import {
  formatDetailOutputSchemaProps,
  formatPatchParamSchema,
  handleLibraryFormatAction,
  isLibraryFormatAction,
  queryLibraryFormats,
} from './format-tools.js'
import {
  ASSISTANT_MANUAL_CATALOG,
  formatToolErrorManualHint,
  formatToolManualPointer,
  getAssistantManualMeta,
  getToolsForManualTopic,
  normalizeAssistantManualTopic,
  resolvePrimaryManualTopicForTool,
} from './assistant-manuals.js'
import {
  BUILTIN_NODE_AUTHORING_EXAMPLES,
  UNIT_SCRIPT_AUTHORING_SPEC,
  UNIT_SCRIPT_COMPACT_HINT,
  formatNodeAuthoringGuideText,
  sampleLibraryBenchmarkNodes,
  type BenchmarkNodeSample,
} from './node-authoring-guide.js'

const COVER_MD_MAX_BYTES = 200 * 1024
const COVER_IMPORT_MAX_BYTES = 20 * 1024 * 1024
const SAFE_COVER_IMPORT_RASTER_EXTS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.bmp', '.webp', '.emf', '.wmf'])
const DANGEROUS_SVG_RE = /<\s*script\b|\bon[a-z]+\s*=|javascript\s*:|<\s*foreignObject\b|<\s*iframe\b|<\s*object\b|<\s*embed\b/i

const LIBRARY_BATCH_IDS_MAX = 30

function clampLibraryMaxChars(raw: unknown, defaultVal = 12000, maxVal = 60000): number {
  const n = typeof raw === 'number' && Number.isFinite(raw) ? Math.floor(raw) : defaultVal
  return Math.min(maxVal, Math.max(500, n))
}

/** 按总字符预算水池法均衡分配各节点正文配额：短节点完整保留，剩余预算均分给超长节点 */
function allocateBalancedCharBudgets(lengths: readonly number[], totalBudget: number): number[] {
  const n = lengths.length
  if (n === 0) return []
  const sum = lengths.reduce((acc, x) => acc + x, 0)
  if (sum <= totalBudget) return lengths.slice()
  const order = lengths.map((len, idx) => ({ len, idx })).sort((a, b) => a.len - b.len)
  const alloc = new Array<number>(n).fill(0)
  let remaining = totalBudget
  let left = n
  for (let i = 0; i < n; i += 1) {
    const share = Math.max(100, Math.floor(remaining / left))
    if (order[i].len <= share) {
      alloc[order[i].idx] = order[i].len
      remaining = Math.max(0, remaining - order[i].len)
      left -= 1
    } else {
      for (let j = i; j < n; j += 1) {
        alloc[order[j].idx] = share
      }
      break
    }
  }
  return alloc
}

const nodeDetailItemOutputSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    id: { type: 'string', required: true },
    key: { type: 'string' },
    title: { type: 'string' },
    kind: { type: 'string' },
    mode: { type: 'string' },
    nodeKind: { type: 'string' },
    scriptId: { type: 'string' },
    scriptText: { type: 'string' },
    scriptHint: { type: 'string' },
    tags: { type: 'array', items: { type: 'string' } },
    skills: { type: 'array', items: { type: 'string' } },
    acceptance: { type: 'array', items: { type: 'string' } },
    form: nodeFormOutputSchema,
    prompt: { type: 'string' },
    totalChars: { type: 'integer', required: true },
    truncated: { type: 'boolean', required: true },
  },
} as const

function renderNodeDetailBodyLines(
  d: {
    id: string
    key?: string
    title?: string
    kind?: string
    mode?: string
    nodeKind?: string
    scriptId?: string
    scriptText?: string
    scriptHint?: string
    tags?: string[]
    skills?: string[]
    acceptance?: string[]
    form?: {
      title: string
      intro?: string
      materials?: string
      exposeVars: boolean
      role?: string
      fieldCount: number
      fields: Array<{
        key: string
        label: string
        type: string
        required?: boolean
        unit?: string
        group?: string
        options?: string[]
        columns?: Array<{
          key: string
          label: string
          type: string
          unit?: string
          options?: string[]
        }>
      }>
    }
    prompt?: string
    totalChars: number
    truncated: boolean
  },
  subHeading: '##' | '###',
  scenarioLine?: string,
  maxHint = 60000,
): string[] {
  const kindLabel = d.nodeKind === 'form'
    ? 'form（表单类）'
    : d.nodeKind === 'script'
      ? 'script（脚本直出）'
      : d.nodeKind === 'fixed'
        ? 'fixed（固定模板）'
        : (d.mode ?? 'generated')
  const lines = [
    ...(scenarioLine != null ? [scenarioLine] : []),
    `- Key：${d.key ?? '-'}`,
    `- 类型 / 形态：${d.kind ?? '-'} / ${kindLabel}`,
    ...(d.tags != null && d.tags.length > 0 ? [`- 标签：${d.tags.join('、')}`] : []),
    ...(d.skills != null && d.skills.length > 0 ? [`- 技能白名单：${d.skills.join('、')}`] : []),
    ...(d.acceptance != null && d.acceptance.length > 0
      ? ['- 验收标准：', ...d.acceptance.map((a: string) => `  - ${a}`)]
      : []),
  ]
  if (d.form != null) {
    const fm = d.form
    lines.push(
      `- 表单共享全局变量（exposeVars）：${fm.exposeVars !== false ? '是（下游可通过 {{key}} 引用）' : '否'}`,
      ...(fm.role ? [`- 表单角色：${fm.role}`] : []),
      '',
      `${subHeading} 表单结构：${fm.title}（共 ${fm.fieldCount} 个字段）`,
    )
    if (fm.intro) lines.push('', `> ${fm.intro}`)
    if (fm.materials) lines.push('', `> 材料提示：${fm.materials}`)
    lines.push('')
    for (const f of fm.fields) {
      const extras: string[] = [f.type]
      if (f.required === true) extras.push('必填')
      if (f.unit) extras.push(`单位：${f.unit}`)
      if (f.group) extras.push(`分组：${f.group}`)
      if (Array.isArray(f.options) && f.options.length > 0) extras.push(`选项：${f.options.join('/')}`)
      lines.push(`- \`{{${f.key}}}\` ${f.label}（${extras.join('｜')}）`)
      if (f.type === 'table' && Array.isArray(f.columns) && f.columns.length > 0) {
        const colText = f.columns
          .map((c) => `${c.key}:${c.label}(${c.type}${c.unit ? '/' + c.unit : ''}${Array.isArray(c.options) && c.options.length > 0 ? '[' + c.options.join('/') + ']' : ''})`)
          .join('，')
        lines.push(`  - 表格列：${colText}`)
      }
    }
    if ((d.prompt ?? '').trim() !== '') {
      lines.push('', `${subHeading} 补充说明`, '', d.prompt ?? '')
    }
  } else if (d.nodeKind === 'script') {
    if (d.scriptHint) lines.push('', `> ${d.scriptHint}`)
    lines.push(
      '',
      `${subHeading} 直出脚本源码${d.scriptId ? `（script:${d.scriptId}）` : ''}`,
      '',
      '```javascript',
      d.scriptText ?? d.prompt ?? '',
      '```',
    )
  } else {
    lines.push(
      '',
      `${subHeading} ${d.mode === 'fixed' ? '固定模板正文' : '写作提示词'}`,
      '',
      d.prompt ?? '',
    )
  }
  if (d.truncated) {
    lines.push('', `> [已截断] 共 ${d.totalChars} 字符，可调大 maxChars（上限 ${maxHint}）读取更多。`)
  }
  return lines
}

async function countLibraryNodesSafe(nodesDir: string): Promise<number> {
  if (nodesDir === '' || !existsSync(nodesDir)) return 0
  try {
    return (await loadNodeLibrary(nodesDir)).defs.length
  } catch {
    return 0
  }
}

function isSafeCoverAssetFileName(name: string): boolean {
  if (name === '' || name.startsWith('.')) return false
  if (name.includes('..') || /[\\/:*?"<>|\x00-\x1f]/.test(name)) return false
  return basename(name) === name
}

function validateCoverImagePath(rawPath: string): string | null {
  const trimmed = String(rawPath ?? '').trim()
  if (trimmed === '') return '封面图片路径不能为空'
  if (trimmed.startsWith('\\\\') || trimmed.startsWith('//')) {
    return `封面图片禁止引用 UNC 路径：${trimmed}`
  }
  if (/^[A-Za-z]:/.test(trimmed)) {
    return `封面图片禁止引用本机盘符绝对路径：${trimmed}`
  }
  if (trimmed.startsWith('/')) {
    return `封面图片禁止引用本机绝对路径：${trimmed}`
  }
  if (trimmed.includes('..')) {
    return `封面图片禁止包含路径穿越（..）：${trimmed}`
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) {
    return `封面图片仅允许引用库内 assets/<安全文件名>，禁止外部协议路径：${trimmed}`
  }
  if (trimmed.includes('\\')) {
    return `封面图片路径仅允许使用正斜杠 assets/<安全文件名>：${trimmed}`
  }
  if (!trimmed.startsWith('assets/')) {
    return `封面图片仅允许引用 assets/<安全文件名>：${trimmed}`
  }
  const fileName = trimmed.slice('assets/'.length)
  if (!isSafeCoverAssetFileName(fileName)) {
    return `封面图片文件名不安全（仅允许 assets/<安全文件名>）：${trimmed}`
  }
  return null
}

function validateCoverMarkdownSafe(md: string): string | null {
  const bytes = Buffer.byteLength(md, 'utf8')
  if (bytes > COVER_MD_MAX_BYTES) {
    return `封面 Markdown 体积超过 200 KB 上限（当前约 ${Math.ceil(bytes / 1024)} KB），请精简后再试`
  }
  const parsed = parseCoverMd(md)
  for (const line of parsed.lines) {
    if (line.kind === 'image' && line.image != null) {
      const err = validateCoverImagePath(line.image)
      if (err != null) return err
    }
  }
  for (const m of md.matchAll(/!\[[^\]]*\]\(\s*<?([^)\s>]+)>?(?:\s+["'][^"']*["'])?\s*\)/g)) {
    const err = validateCoverImagePath(m[1] ?? '')
    if (err != null) return err
  }
  for (const m of md.matchAll(/<img\b[^>]*\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi)) {
    const srcPath = m[1] ?? m[2] ?? m[3] ?? ''
    const err = validateCoverImagePath(srcPath)
    if (err != null) return err
  }
  return null
}

function filterImportedCoverAssets(assetsDir: string): { kept: string[]; rejected: string[] } {
  const kept: string[] = []
  const rejected: string[] = []
  if (!existsSync(assetsDir)) return { kept, rejected }
  for (const ent of readdirSync(assetsDir, { withFileTypes: true })) {
    const abs = join(assetsDir, ent.name)
    if (!ent.isFile() || !isSafeCoverAssetFileName(ent.name)) {
      try { rmSync(abs, { recursive: true, force: true }) } catch { /* ignore */ }
      rejected.push(ent.name)
      continue
    }
    const ext = extname(ent.name).toLowerCase()
    if (SAFE_COVER_IMPORT_RASTER_EXTS.has(ext)) {
      kept.push(ent.name)
      continue
    }
    if (ext === '.svg') {
      let svgText = ''
      try { svgText = readFileSync(abs, 'utf8') } catch { svgText = '' }
      if (svgText === '' || DANGEROUS_SVG_RE.test(svgText)) {
        try { rmSync(abs, { force: true }) } catch { /* ignore */ }
        rejected.push(ent.name)
        continue
      }
      kept.push(ent.name)
      continue
    }
    try { rmSync(abs, { force: true }) } catch { /* ignore */ }
    rejected.push(ent.name)
  }
  kept.sort((a, b) => a.localeCompare(b))
  return { kept, rejected }
}

function resolveCoverEntry(assetRoot: string, idOrName: string): CoverEntry | null {
  ensureCoverLibrary(assetRoot)
  const want = String(idOrName ?? '').trim()
  if (want === '') return null
  const exact = readCover(assetRoot, want)
  if (exact != null) return exact
  const qLower = want.toLowerCase()
  const hit = listCovers(assetRoot).find((c) => c.id.toLowerCase() === qLower || c.name.toLowerCase() === qLower)
  return hit != null ? readCover(assetRoot, hit.id) : null
}

function resolveDeliverableTemplateEntry(assetRoot: string, idOrName: string): DeliverableTemplateEntry | null {
  const want = String(idOrName ?? '').trim()
  if (want === '') return null
  const exact = readDeliverableTemplate(assetRoot, want)
  if (exact != null) return exact
  const qLower = want.toLowerCase()
  const hit = listDeliverableTemplates(assetRoot).find((t) => t.id.toLowerCase() === qLower || t.name.toLowerCase() === qLower)
  return hit != null ? readDeliverableTemplate(assetRoot, hit.id) : null
}

function listCoverAssetFileNames(coverDir: string): string[] {
  const assetsDir = join(coverDir, 'assets')
  if (!existsSync(assetsDir)) return []
  try {
    return readdirSync(assetsDir, { withFileTypes: true })
      .filter((ent) => ent.isFile() && isSafeCoverAssetFileName(ent.name))
      .map((ent) => ent.name)
      .sort((a, b) => a.localeCompare(b))
  } catch {
    return []
  }
}

/** 预处理外部 slots 入参：为省略 key 的 task 槽位回退 id/title，统一归一化顶层前置环节模块标题，并提取每项原始 title 供按标题解析。 */
export function prepareFrameworkSlotsInput(rawSlots: unknown): { nextSlots: FrameworkSlot[]; rawTitles: string[] } {
  const rawTitles: string[] = []
  const preppedSlots = Array.isArray(rawSlots)
    ? rawSlots.map((item) => {
        if (item != null && typeof item === 'object' && !Array.isArray(item)) {
          const o = item as { [k: string]: unknown }
          const rawTitle = typeof o.title === 'string' ? o.title.trim() : ''
          rawTitles.push(rawTitle)
          if (o.type === 'task' && String(o.key ?? '').trim() === '') {
            const fallbackKey = String(o.id ?? '').trim() || rawTitle
            if (fallbackKey !== '') return { ...o, key: fallbackKey }
          }
          if (
            o.type === 'module'
            && o.doc === false
            && o.deliverable !== true
            && (o.parent == null || String(o.parent).trim() === '')
            && rawTitle !== ''
          ) {
            const normalizedTitle = normalizePreludeModuleTitle(rawTitle)
            if (normalizedTitle !== '' && normalizedTitle !== rawTitle) {
              return { ...o, title: normalizedTitle }
            }
          }
        } else {
          rawTitles.push('')
        }
        return item
      })
    : rawSlots
  return { nextSlots: normalizeFrameworkSlotsInput(preppedSlots), rawTitles }
}

/**
 * 面向任意共享 `nodesDir` + 目标场景名的通用槽位与依赖归一化：
 *  1. 第一遍解析 `task` 槽位（精确 key → 忽略大小写 key → 节点 id → 场景标签优先的唯一标题），
 *     同步归一化 `slot.id = def.id`、`slot.key = def.key`，并记录非冲突短别名映射 `alias -> def.id`；
 *  2. 第二遍重映射全部槽位（module 与 task）的 `deps`（真实 id → 短别名 → 本框架 task 的 key / 唯一标题），并保序去重。
 *  无法无歧义解析时保留原值交给框架校验统一报错。
 */
async function resolveFrameworkSlotsAndDeps(
  nodesDir: string,
  scenarioName: string,
  nextSlots: FrameworkSlot[],
  rawTitles: readonly string[] = [],
): Promise<FrameworkSlot[]> {
  if (!existsSync(nodesDir)) return nextSlots
  const lib = await loadNodeLibrary(nodesDir)
  if (lib.defs.length === 0) return nextSlots

  const byKey = new Map<string, NodeDef>()
  const byKeyLower = new Map<string, NodeDef[]>()
  const byIdLower = new Map<string, NodeDef[]>()
  const byTitleExact = new Map<string, NodeDef[]>()
  const byTitleLower = new Map<string, NodeDef[]>()

  const pushMap = (map: Map<string, NodeDef[]>, k: string, def: NodeDef): void => {
    if (k === '') return
    const list = map.get(k)
    if (list == null) map.set(k, [def])
    else list.push(def)
  }

  for (const def of lib.defs) {
    byKey.set(def.key, def)
    pushMap(byKeyLower, def.key.toLowerCase(), def)
    pushMap(byIdLower, def.id.toLowerCase(), def)
    const trimmedTitle = def.title.trim()
    pushMap(byTitleExact, trimmedTitle, def)
    pushMap(byTitleLower, trimmedTitle.toLowerCase(), def)
  }

  const scNameLower = scenarioName.trim().toLowerCase()
  const hasScenarioTag = (d: NodeDef): boolean =>
    scNameLower !== ''
    && Array.isArray(d.tags)
    && d.tags.some((t) => String(t).trim().toLowerCase() === scNameLower)

  const pickUnique = (candidates: NodeDef[] | undefined): NodeDef | null => {
    if (candidates == null || candidates.length === 0) return null
    if (candidates.length === 1) return candidates[0]
    const tagged = candidates.filter(hasScenarioTag)
    if (tagged.length === 1) return tagged[0]
    return null
  }

  const resolveTitle = (titleRaw: string): NodeDef | null => {
    const t = titleRaw.trim()
    if (t === '') return null
    return pickUnique(byTitleExact.get(t)) ?? pickUnique(byTitleLower.get(t.toLowerCase()))
  }

  const moduleIds = new Set<string>()
  for (const slot of nextSlots) {
    if (slot.type === 'module') moduleIds.add(slot.id)
  }

  const realSlotIds = new Set<string>(moduleIds)
  const aliasToRealId = new Map<string, string>()
  const conflictedAliases = new Set<string>()
  const fwKeyToRealId = new Map<string, string>()
  const fwKeyLowerToRealId = new Map<string, string>()
  const fwTitleCounts = new Map<string, number>()
  const fwTitleToRealId = new Map<string, string>()
  const fwTitleLowerCounts = new Map<string, number>()
  const fwTitleLowerToRealId = new Map<string, string>()

  // 第一遍：解析 task 槽位并统一归一化 id 与 key，同时建立别名/key/标题 → 真实 id 映射
  const firstPass = nextSlots.map((slot, idx) => {
    if (slot.type !== 'task') return slot
    const rawKey = slot.key.trim()
    const lowerKey = rawKey.toLowerCase()
    const hit = byKey.get(rawKey)
      ?? pickUnique(byKeyLower.get(lowerKey))
      ?? pickUnique(byIdLower.get(lowerKey))
      ?? resolveTitle(rawKey)
      ?? (rawTitles[idx] != null && rawTitles[idx] !== '' && rawTitles[idx] !== rawKey ? resolveTitle(rawTitles[idx]) : null)
    if (hit == null) return slot

    const origId = typeof slot.id === 'string' ? slot.id.trim() : ''
    if (origId !== '' && origId !== hit.id && !moduleIds.has(origId)) {
      if (aliasToRealId.has(origId) && aliasToRealId.get(origId) !== hit.id) {
        conflictedAliases.add(origId)
        aliasToRealId.delete(origId)
      } else if (!conflictedAliases.has(origId)) {
        aliasToRealId.set(origId, hit.id)
      }
    }

    realSlotIds.add(hit.id)
    fwKeyToRealId.set(hit.key, hit.id)
    fwKeyLowerToRealId.set(hit.key.toLowerCase(), hit.id)
    const trimmedTitle = hit.title.trim()
    if (trimmedTitle !== '') {
      fwTitleCounts.set(trimmedTitle, (fwTitleCounts.get(trimmedTitle) ?? 0) + 1)
      fwTitleToRealId.set(trimmedTitle, hit.id)
      const lowerTitle = trimmedTitle.toLowerCase()
      fwTitleLowerCounts.set(lowerTitle, (fwTitleLowerCounts.get(lowerTitle) ?? 0) + 1)
      fwTitleLowerToRealId.set(lowerTitle, hit.id)
    }

    return { ...slot, id: hit.id, key: hit.key }
  })

  // 第二遍：归一化所有槽位（module 与 task）的 deps 并保序去重
  return firstPass.map((slot) => {
    if (!Array.isArray(slot.deps) || slot.deps.length === 0) return slot
    const nextDeps: string[] = []
    const seen = new Set<string>()
    for (const rawDep of slot.deps) {
      const d = String(rawDep ?? '').trim()
      if (d === '') continue
      const dLower = d.toLowerCase()
      let mapped = d
      if (realSlotIds.has(d)) {
        mapped = d
      } else if (!conflictedAliases.has(d) && aliasToRealId.has(d)) {
        mapped = aliasToRealId.get(d)!
      } else if (fwKeyToRealId.has(d)) {
        mapped = fwKeyToRealId.get(d)!
      } else if (fwKeyLowerToRealId.has(dLower)) {
        mapped = fwKeyLowerToRealId.get(dLower)!
      } else if (fwTitleCounts.get(d) === 1 && fwTitleToRealId.has(d)) {
        mapped = fwTitleToRealId.get(d)!
      } else if (fwTitleLowerCounts.get(dLower) === 1 && fwTitleLowerToRealId.has(dLower)) {
        mapped = fwTitleLowerToRealId.get(dLower)!
      }
      if (seen.has(mapped)) continue
      seen.add(mapped)
      nextDeps.push(mapped)
    }
    return { ...slot, deps: nextDeps }
  })
}

/** Prompt 197 / Prompt 279 / Prompt 354 工具 6：只读统一资产查询（支持列表、单条安全详情读取与四形态节点黄金示范/本库标杆） */
export function buildLibraryQueryTool(deps: HostToolsDeps): ToolDefinition {
  return defineTool({
    name: 'solution_library_query',
    description: `只读查询全局资产库（7 类）：scenarios（场景）、nodes（共享/场景节点；传 scenario+boundOnly=true+includeSummary=true 一次摸清实绑结构）、node_detail（按 id 或 ids[] 批量读 1–30 节详情）、covers（封面）、formats（合稿格式）、deliverables（配套模板）、node_guide（六分册说明书与四形态示范/本库标杆，支持传 topic 或 tool 精准选册）。支持 keyword/tag 过滤与 limit/offset 分页；传 id 返回完整详情。${formatToolManualPointer('solution_library_query')}`,
    parameters: {
      kind: {
        type: 'string',
        required: true,
        enum: ['scenarios', 'nodes', 'node_detail', 'covers', 'formats', 'deliverables', 'node_guide'],
        description: '资产类别：scenarios|nodes|node_detail|covers|formats|deliverables|node_guide',
      },
      topic: {
        type: 'string',
        enum: ['all', 'index', 'node', 'scenario', 'script', 'project', 'content', 'publishing'],
        description: '可选（node_guide，默认 all）：按需读分册（index|node|scenario|script|project|content|publishing|all）',
      },
      tool: {
        type: 'string',
        description: '可选（kind="node_guide" 且未传 topic 时）：按工具名或 "工具名:动作名" 自动定位对应分册',
      },
      scenario: {
        type: 'string',
        description: '可选（nodes/node_guide）：优先场景名（模糊匹配，共享库或 0 场景可省略）',
      },
      keyword: {
        type: 'string',
        description: '可选：名称/标题/简介/标签模糊过滤',
      },
      tag: {
        type: 'string',
        description: '可选（nodes）：按标签精确过滤（忽略大小写）',
      },
      boundOnly: {
        type: 'boolean',
        description: '可选（nodes+scenario）：true 仅按默认框架实绑槽位顺序返回并附分组与依赖',
      },
      includeSummary: {
        type: 'boolean',
        description: '可选（nodes 列表）：true 附带各形态紧凑结构摘要',
      },
      limit: {
        type: 'integer',
        description: '可选：返回上限（nodes 默认 80/上限 400；其余 40/200）',
      },
      offset: {
        type: 'integer',
        description: '可选：分页偏移（默认 0）',
      },
      id: {
        type: 'string',
        description: '可选：单条详情目标（节点 id/key/标题，封面/格式/模板 id/名称）',
      },
      ids: {
        type: 'array',
        items: { type: 'string' },
        description: '可选（node_detail/nodes）：批量读 1–30 节详情，按 maxChars 均衡截断',
      },
      maxChars: {
        type: 'integer',
        description: '可选：最大返回字符数（单条默认 12000，批量 24000，范围 500–60000）',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean', required: true },
          kind: { type: 'string', required: true },
          topic: { type: 'string' },
          relatedTools: { type: 'array', items: { type: 'string' } },
          scenario: { type: 'string' },
          error: { type: 'string' },
          scenarioCandidates: { type: 'array', items: scenarioCandidateSchema },
          total: { type: 'integer', required: true },
          shown: { type: 'integer', required: true },
          offset: { type: 'integer' },
          boundOnly: { type: 'boolean' },
          includeSummary: { type: 'boolean' },
          libraryNodeCount: { type: 'integer' },
          missingIds: { type: 'array', items: { type: 'string' } },
          templateVars: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                key: { type: 'string', required: true },
                label: { type: 'string', required: true },
                sample: { type: 'string', required: true },
              },
            },
          },
          items: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                id: { type: 'string', required: true },
                key: { type: 'string' },
                name: { type: 'string', required: true },
                type: { type: 'string' },
                group: { type: 'string' },
                tags: { type: 'array', items: { type: 'string' } },
                summary: { type: 'string' },
                deps: { type: 'array', items: { type: 'string' } },
                count: { type: 'integer' },
                moduleCount: { type: 'integer' },
                isDefault: { type: 'boolean' },
                updatedAt: { type: 'string' },
              },
            },
          },
          details: {
            type: 'array',
            items: nodeDetailItemOutputSchema,
          },
          detail: {
            type: 'object',
            additionalProperties: false,
            properties: {
              id: { type: 'string', required: true },
              key: { type: 'string' },
              title: { type: 'string' },
              name: { type: 'string' },
              kind: { type: 'string' },
              mode: { type: 'string' },
              nodeKind: { type: 'string' },
              scriptId: { type: 'string' },
              scriptText: { type: 'string' },
              scriptHint: { type: 'string' },
              description: { type: 'string' },
              tags: { type: 'array', items: { type: 'string' } },
              skills: { type: 'array', items: { type: 'string' } },
              acceptance: { type: 'array', items: { type: 'string' } },
              form: nodeFormOutputSchema,
              prompt: { type: 'string' },
              sourceName: { type: 'string' },
              lineCount: { type: 'integer' },
              updatedAt: { type: 'string' },
              content: { type: 'string' },
              assets: { type: 'array', items: { type: 'string' } },
              frameworkName: { type: 'string' },
              moduleCount: { type: 'integer' },
              taskCount: { type: 'integer' },
              depEdgeCount: { type: 'integer' },
              libraryNodeCount: { type: 'integer' },
              slots: {
                type: 'array',
                items: {
                  type: 'object',
                  additionalProperties: false,
                  properties: {
                    id: { type: 'string', required: true },
                    type: { type: 'string', required: true },
                    parent: { type: 'string' },
                    title: { type: 'string', required: true },
                    key: { type: 'string' },
                    deps: { type: 'array', items: { type: 'string' } },
                    optional: { type: 'boolean' },
                    doc: { type: 'boolean' },
                    deliverable: { type: 'boolean' },
                  },
                },
              },
              ...formatDetailOutputSchemaProps,
              totalChars: { type: 'integer', required: true },
              truncated: { type: 'boolean', required: true },
            },
          },
          guideText: { type: 'string' },
          benchmarks: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                nodeKind: { type: 'string', required: true },
                scenario: { type: 'string', required: true },
                id: { type: 'string', required: true },
                key: { type: 'string', required: true },
                title: { type: 'string', required: true },
                summary: { type: 'string', required: true },
                truncated: { type: 'boolean' },
              },
            },
          },
        },
      },
      render: (_args, value) => {
        if (!value.ok) {
          const lines = [`查询资产库失败（${value.kind}）：${value.error ?? '未知错误'}`]
          if (value.scenarioCandidates != null && value.scenarioCandidates.length > 0) {
            lines.push('', '可选场景清单：')
            for (const s of value.scenarioCandidates) {
              lines.push(`- ${s.name}${s.defaultNodes > 0 ? `（默认 ${s.defaultNodes} 节）` : ''}${s.description ? `：${s.description}` : ''}`)
            }
          }
          return textBlock(lines.join('\n'))
        }
        if (value.kind === 'node_guide' && typeof value.guideText === 'string') {
          return textBlock(value.guideText)
        }
        if (Array.isArray(value.details) && value.details.length > 0) {
          const missing = Array.isArray(value.missingIds) ? value.missingIds : []
          const lines = [
            `# 批量节点详情（共命中 ${value.details.length} 节${missing.length > 0 ? `，未命中 ${missing.length} 项` : ''}）`,
            '',
            `- 场景：${value.scenario ?? '-'}`,
            ...(missing.length > 0 ? [`- 未命中节点（missingIds）：${missing.join('、')}`] : []),
          ]
          value.details.forEach((d, idx) => {
            lines.push(
              '',
              `## ${idx + 1}. ${d.title ?? d.id}（${d.id}）`,
              '',
              ...renderNodeDetailBodyLines(d, '###'),
            )
          })
          if (Array.isArray(value.templateVars) && value.templateVars.length > 0) {
            lines.push('', `## 当前场景可用模板变量（共 ${value.templateVars.length} 项）`)
            for (const v of value.templateVars) {
              lines.push(`- ${v.label}（{{${v.key}}}）：${v.sample}`)
            }
          }
          return textBlock(lines.join('\n'))
        }
        if (value.detail != null) {
          const d = value.detail
          if (value.kind === 'nodes' || value.kind === 'node_detail') {
            const lines = [
              `# 节点详情：${d.title ?? d.id}（${d.id}）`,
              '',
              ...renderNodeDetailBodyLines(d, '##', `- 场景：${value.scenario ?? '-'}`),
            ]
            if (Array.isArray(value.templateVars) && value.templateVars.length > 0) {
              lines.push('', `## 当前场景可用模板变量（共 ${value.templateVars.length} 项）`)
              for (const v of value.templateVars) {
                lines.push(`- ${v.label}（{{${v.key}}}）：${v.sample}`)
              }
            }
            return textBlock(lines.join('\n'))
          }
          if (value.kind === 'scenarios') {
            const modCnt = d.moduleCount ?? 0
            const taskCnt = d.taskCount ?? 0
            const lines = [
              `# 场景框架结构：${d.name ?? d.id}`,
              '',
              `- 框架：${d.frameworkName ?? '默认框架'}`,
              `- 默认框架实绑：${modCnt} 章 / ${taskCnt} 节（${d.depEdgeCount ?? 0} 条依赖边）`,
              ...(typeof d.libraryNodeCount === 'number' ? [`- 共享节点库总节点数：${d.libraryNodeCount} 个（多场景共享，实际建项目仅按框架实绑节数初始化）`] : []),
              ...(taskCnt === 0 ? ['- ⚠️ 空壳框架：尚未配置章节与节点绑定，暂不可直接新建项目（请先调用 solution_library_action(update_scenario_framework) 配置章节树与节点绑定）'] : []),
              '',
              '## 目录与依赖树',
              '',
            ]
            const slotList = Array.isArray(d.slots) ? d.slots : []
            for (const s of slotList) {
              const tag = s.type === 'module' ? '章' : '节'
              const parentPart = s.parent ? ` ← parent:${s.parent}` : '（顶层）'
              const keyPart = s.key ? ` | key:${s.key}` : ''
              const depsPart = Array.isArray(s.deps) && s.deps.length > 0 ? ` | 依赖:[${s.deps.join(', ')}]` : ''
              const flags: string[] = []
              if (s.doc === false) flags.push('前置/不进文档')
              if (s.optional === true) flags.push('可选')
              if (s.deliverable === true) flags.push('独立评审材料')
              const flagPart = flags.length > 0 ? ` | ${flags.join('/')}` : ''
              lines.push(`- [${tag} ${s.id}] ${s.title}${parentPart}${keyPart}${depsPart}${flagPart}`)
            }
            if (d.truncated) {
              lines.push('', `> [已截断] 共 ${d.totalChars} 项/字符。`)
            }
            return textBlock(lines.join('\n'))
          }
          if (value.kind === 'covers') {
            const lines = [
              `# 封面详情：${d.name ?? d.id}（${d.id}）`,
              '',
              `- 块行数：${d.lineCount ?? 0}`,
              ...(d.sourceName ? [`- 来源文件：${d.sourceName}`] : []),
              ...(d.updatedAt ? [`- 更新时间：${d.updatedAt}`] : []),
              `- 已有图片资源（assets/）：${d.assets != null && d.assets.length > 0 ? d.assets.join('、') : '无'}`,
              '',
              '## 封面 Markdown 原文',
              '',
              d.content ?? '',
            ]
            if (d.truncated) {
              lines.push('', `> [已截断] 共 ${d.totalChars} 字符，可调大 maxChars（上限 40000）读取更多。`)
            }
            return textBlock(lines.join('\n'))
          }
          if (value.kind === 'formats') {
            const lines = [d.content ?? '']
            if (d.truncated) {
              lines.push('', `> [已截断] 共 ${d.totalChars} 字符，可调大 maxChars（上限 40000）读取更多。`)
            }
            return textBlock(lines.join('\n'))
          }
          if (value.kind === 'deliverables') {
            const lines = [
              `# 配套材料模板详情：${d.title ?? d.name ?? d.id}（${d.id}）`,
              '',
              `- 类型：${d.kind ?? 'doc'}`,
              ...(d.description ? [`- 简介：${d.description}`] : []),
              ...(d.updatedAt ? [`- 更新时间：${d.updatedAt}`] : []),
              `- 已有图片资源（assets/）：${d.assets != null && d.assets.length > 0 ? d.assets.join('、') : '无'}`,
              '',
              '## 模板正文',
              '',
              d.content ?? '',
            ]
            if (d.truncated) {
              lines.push('', `> [已截断] 共 ${d.totalChars} 字符，可调大 maxChars（上限 40000）读取更多。`)
            }
            return textBlock(lines.join('\n'))
          }
        }
        const kindLabel: Record<string, string> = {
          scenarios: '场景库',
          nodes: value.scenario ? `节点库（${value.scenario}）` : '节点库',
          covers: '封面模板库',
          formats: '合稿格式库',
          deliverables: '配套材料模板库',
        }
        const appendTemplateVars = (lines: string[]): void => {
          if (Array.isArray(value.templateVars) && value.templateVars.length > 0) {
            lines.push('', `## 当前场景可用模板变量（共 ${value.templateVars.length} 项）`)
            for (const v of value.templateVars) {
              lines.push(`- ${v.label}（{{${v.key}}}）：${v.sample}`)
            }
          }
        }
        if (value.items.length === 0) {
          const emptyLines = [`${kindLabel[value.kind] ?? value.kind}：未找到匹配条目。`]
          appendTemplateVars(emptyLines)
          return textBlock(emptyLines.join('\n'))
        }
        const offsetNum = typeof value.offset === 'number' && value.offset > 0 ? value.offset : 0
        const rangeLabel = offsetNum > 0
          ? `展示第 ${offsetNum + 1}–${offsetNum + value.shown} 项`
          : `展示前 ${value.shown} 项`
        const lines = [`# ${kindLabel[value.kind] ?? value.kind}（共 ${value.total} 项，${rangeLabel}）`, '']
        if (value.kind === 'scenarios' && typeof value.libraryNodeCount === 'number') {
          lines.push(`> 共享节点库总节点数：${value.libraryNodeCount} 个（多场景共享；下方每项标注各场景「默认框架实绑」章/节数）`, '')
        }
        if (value.kind === 'nodes') {
          if (value.boundOnly === true) {
            lines.push('> 已按当前场景默认框架实绑槽位顺序过滤（仅含实绑节点，已附章节分组与依赖）', '')
          }
          for (const it of value.items) {
            const typePart = it.type ? `（${it.type}）` : ''
            const grpPart = it.group ? `[${it.group}] ` : ''
            const depsPart = value.boundOnly === true && Array.isArray(it.deps) && it.deps.length > 0
              ? ` | 依赖:[${it.deps.join(', ')}]`
              : ''
            const sumPart = value.includeSummary === true && it.summary ? ` — ${it.summary}` : ''
            lines.push(`- ${it.id} | key=${it.key ?? '-'} | ${grpPart}${it.name}${typePart}${depsPart}${sumPart}`)
          }
        } else if (value.kind === 'scenarios') {
          for (const it of value.items) {
            const modCnt = it.moduleCount ?? 0
            const taskCnt = it.count ?? 0
            const extra: string[] = [`默认框架实绑 ${modCnt} 章 / ${taskCnt} 节`]
            if (taskCnt === 0) extra.push('⚠️ 空壳框架：尚未配置章节与节点绑定，暂不可直接新建项目')
            const tail = `（${extra.join('｜')}）`
            const desc = it.summary ? ` — ${it.summary}` : ''
            lines.push(`- [${it.id}] ${it.name}${tail}${desc}`)
          }
        } else {
          for (const it of value.items) {
            const extra: string[] = []
            if (it.type) extra.push(it.type)
            if (it.count != null && it.count > 0) extra.push(`默认 ${it.count} 节`)
            if (it.isDefault === true) extra.push('默认')
            if (it.deps != null && it.deps.length > 0) extra.push(`依赖：${it.deps.join('、')}`)
            const tail = extra.length > 0 ? `（${extra.join('｜')}）` : ''
            const desc = it.summary ? ` — ${it.summary}` : ''
            lines.push(`- [${it.id}] ${it.name}${tail}${desc}`)
          }
        }
        const remaining = value.total - (offsetNum + value.shown)
        if (remaining > 0) {
          lines.push(
            '',
            `（还有 ${remaining} 条，可传 offset=${offsetNum + value.shown} 或 tag=... 一次性取全，禁止逐条按关键词查询）`,
          )
        }
        if (value.kind === 'formats') {
          lines.push(
            '',
            '> 提示：传 `id`（格式 ID 或精确名称）可展开查看该格式的完整生效参数（含页面边距、正文/标题/表格样式与 `image.pageRules` 独立成页规则）。',
          )
        }
        appendTemplateVars(lines)
        return textBlock(lines.join('\n'))
      },
    },
    isConcurrencySafe: () => true,
    execute: async (args, exec) => {
      assertNotScopedSubagent('solution_library_query', exec)
      const kind = args.kind
      const kw = String(args.keyword ?? '').trim().toLowerCase()
      const tagFilter = String(args.tag ?? '').trim().toLowerCase()
      const targetId = String(args.id ?? '').trim()
      const maxChars = clampLibraryMaxChars(args.maxChars)
      const rawOffset = typeof args.offset === 'number' && Number.isFinite(args.offset) ? Math.floor(args.offset) : 0
      const offset = Math.max(0, rawOffset)
      const defaultLimit = kind === 'nodes' ? 80 : 40
      const maxLimit = kind === 'nodes' ? 400 : 200
      const rawLimit = typeof args.limit === 'number' && Number.isFinite(args.limit) ? Math.floor(args.limit) : defaultLimit
      const limit = Math.min(maxLimit, Math.max(1, rawLimit))
      const assetRoot = hostAssetRootOf(deps)

      if (kind === 'node_guide') {
        const rawTopic = typeof args.topic === 'string' ? args.topic.trim() : ''
        const rawTool = typeof args.tool === 'string' ? args.tool.trim() : ''
        const topic = rawTopic !== ''
          ? normalizeAssistantManualTopic(rawTopic)
          : (rawTool !== '' ? resolvePrimaryManualTopicForTool(rawTool) : 'all')
        const needsBenchmarks = topic === 'all' || topic === 'node'
        let preferredScenarioDir: string | undefined
        let preferredScenarioName: string | undefined
        let benchmarks: BenchmarkNodeSample[] = []
        if (needsBenchmarks) {
          let scenarioDirs: string[] = []
          try {
            scenarioDirs = scanScenarioRoots(deps.scenarioRoots).scenarios.map((s) => s.dir)
          } catch {
            scenarioDirs = []
          }
          const wantScenario = String(args.scenario ?? '').trim()
          if (wantScenario !== '') {
            const scRes = resolveScenarioByQuery(deps, wantScenario, false)
            if (scRes.ok) {
              preferredScenarioDir = scRes.scenario.dir
              preferredScenarioName = scRes.scenario.name
            }
          }
          benchmarks = await sampleLibraryBenchmarkNodes(scenarioDirs, preferredScenarioDir)
        }
        const guideMaxChars = args.maxChars !== undefined ? Math.min(14000, Math.max(1000, maxChars)) : 10000
        const guideText = formatNodeAuthoringGuideText({
          ...(preferredScenarioName !== undefined ? { scenario: preferredScenarioName } : {}),
          topic,
          benchmarks,
          maxChars: guideMaxChars,
        })
        if (topic === 'all') {
          const ex = BUILTIN_NODE_AUTHORING_EXAMPLES
          const items = [
            { id: 'builtin-form', name: ex.form.title, type: 'form', summary: ex.form.note },
            { id: 'builtin-fixed', name: ex.fixed.title, type: 'fixed', summary: ex.fixed.note },
            { id: 'builtin-generated', name: ex.generated.title, type: 'generated', summary: ex.generated.note },
            { id: 'builtin-script-md', name: ex.script[0].title, type: 'script', summary: ex.script[0].note },
            { id: 'builtin-script-xlsx', name: ex.script[1].title, type: 'script', summary: ex.script[1].note },
            ...benchmarks.map((b) => ({
              id: b.id,
              key: b.key,
              name: b.title,
              type: b.nodeKind,
              summary: `[本库标杆·${b.scenario}] ${b.summary}`,
            })),
          ]
          return {
            ok: true,
            kind,
            topic,
            ...(preferredScenarioName !== undefined ? { scenario: preferredScenarioName } : {}),
            total: items.length,
            shown: items.length,
            items,
            benchmarks: benchmarks.map((b) => ({
              nodeKind: b.nodeKind,
              scenario: b.scenario,
              id: b.id,
              key: b.key,
              title: b.title,
              summary: b.summary,
              ...(b.truncated === true ? { truncated: true } : {}),
            })),
            guideText: guideText.includes('脚本直出') ? guideText : `${guideText}\n\n${UNIT_SCRIPT_AUTHORING_SPEC}`,
          }
        }

        const meta = getAssistantManualMeta(topic)
        const items = topic === 'index'
          ? ASSISTANT_MANUAL_CATALOG.filter((m) => m.topic !== 'index').map((m) => ({
            id: m.id,
            key: m.topic,
            name: m.title,
            type: m.topic,
            summary: m.summary,
          }))
          : [
            { id: meta.id, key: meta.topic, name: meta.title, type: meta.topic, summary: meta.summary },
            ...benchmarks.map((b) => ({
              id: b.id,
              key: b.key,
              name: b.title,
              type: b.nodeKind,
              summary: `[本库标杆·${b.scenario}] ${b.summary}`,
            })),
          ]
        const relatedTools = topic !== 'index'
          ? Array.from(new Set(getToolsForManualTopic(topic).map((it) => it.tool)))
          : undefined
        return {
          ok: true,
          kind,
          topic,
          ...(relatedTools != null ? { relatedTools } : {}),
          ...(preferredScenarioName !== undefined ? { scenario: preferredScenarioName } : {}),
          total: items.length,
          shown: items.length,
          items,
          ...(needsBenchmarks
            ? {
              benchmarks: benchmarks.map((b) => ({
                nodeKind: b.nodeKind,
                scenario: b.scenario,
                id: b.id,
                key: b.key,
                title: b.title,
                summary: b.summary,
                ...(b.truncated === true ? { truncated: true } : {}),
              })),
            }
            : {}),
          guideText,
        }
      }

      if (kind === 'scenarios') {
        const wantScenario = String(args.scenario ?? '').trim() || targetId
        if (wantScenario !== '') {
          const scRes = resolveScenarioByQuery(deps, wantScenario, false)
          if (!scRes.ok) {
            return {
              ok: false,
              kind,
              error: scRes.error,
              scenarioCandidates: scRes.candidates,
              total: 0,
              shown: 0,
              items: [],
            }
          }
          const struct = readScenarioFrameworkStructure(scRes.scenario)
          if (!struct.ok) {
            return {
              ok: false,
              kind,
              scenario: scRes.scenario.name,
              error: struct.error,
              total: 0,
              shown: 0,
              items: [],
            }
          }
          const maxSlots = 200
          const slicedSlots = struct.slots.slice(0, maxSlots).map((s) => ({
            id: s.id,
            type: s.type,
            ...(s.parent != null && s.parent !== '' ? { parent: s.parent } : {}),
            title: s.title,
            ...(s.key != null ? { key: s.key } : {}),
            deps: s.deps,
            ...(s.optional !== undefined ? { optional: s.optional } : {}),
            ...(s.doc !== undefined ? { doc: s.doc } : {}),
            ...(s.deliverable === true ? { deliverable: true } : {}),
          }))
          const libNodeCount = await countLibraryNodesSafe(scenarioLibraryPaths(scRes.scenario).nodesDir)
          return {
            ok: true,
            kind,
            scenario: struct.scenario,
            total: struct.slots.length,
            shown: slicedSlots.length,
            items: [],
            detail: {
              id: struct.scenario,
              name: struct.scenario,
              frameworkName: struct.frameworkName,
              moduleCount: struct.moduleCount,
              taskCount: struct.taskCount,
              depEdgeCount: struct.depEdgeCount,
              libraryNodeCount: libNodeCount,
              slots: slicedSlots,
              totalChars: struct.slots.length,
              truncated: struct.slots.length > maxSlots,
            },
          }
        }
        let list = listScenarioCandidates(deps)
        if (kw !== '') {
          list = list.filter((s) => s.name.toLowerCase().includes(kw) || s.description.toLowerCase().includes(kw))
        }
        const sliced = list.slice(offset, offset + limit)
        const sharedLibNodesDir = join(assetRoot, 'library', 'nodes')
        const sharedLibCount = existsSync(sharedLibNodesDir)
          ? await countLibraryNodesSafe(sharedLibNodesDir)
          : (list.length > 0 ? await countLibraryNodesSafe(join(list[0].dir, 'nodes')) : 0)
        return {
          ok: true,
          kind,
          total: list.length,
          shown: sliced.length,
          offset,
          libraryNodeCount: sharedLibCount,
          items: sliced.map((s) => ({
            id: s.name,
            name: s.name,
            ...(s.description !== '' ? { summary: s.description.slice(0, 140) } : {}),
            count: s.taskCount,
            moduleCount: s.moduleCount,
          })),
        }
      }

      if (kind === 'nodes' || kind === 'node_detail') {
        const targetRes = resolveSharedNodeLibraryTarget(deps, args.scenario)
        if (!targetRes.ok) {
          return {
            ok: false,
            kind,
            error: targetRes.error,
            scenarioCandidates: targetRes.candidates,
            total: 0,
            shown: 0,
            items: [],
          }
        }
        const { scenario: sc, nodesDir, sharedFallback } = targetRes
        const scenarioLabel = sharedFallback ? '全局共享节点库' : (sc?.name ?? '全局共享节点库')
        const whereLabel = sharedFallback ? '全局共享节点库' : `场景《${sc!.name}》节点库`
        const templateVars = scenarioTemplateVarsOf(nodesDir, sc).slice(0, 60).map((v) => ({
          key: v.key,
          label: v.label,
          sample: v.currentValue.length > 60 ? v.currentValue.slice(0, 60) + '…' : v.currentValue,
        }))
        const boundOnly = args.boundOnly === true
        const includeSummary = args.includeSummary === true
        const hasIdsArg = args.ids !== undefined
        if (hasIdsArg) {
          if (targetId !== '') {
            return {
              ok: false,
              kind,
              scenario: scenarioLabel,
              error: 'id 与 ids 请二选一传入；批量读取多个节点详情请仅传 ids',
              total: 0,
              shown: 0,
              items: [],
            }
          }
          if (!Array.isArray(args.ids) || !args.ids.every((x) => typeof x === 'string')) {
            return {
              ok: false,
              kind,
              scenario: scenarioLabel,
              error: 'ids 必须是字符串数组（1–30 个节点 id、key 或精确标题）',
              total: 0,
              shown: 0,
              items: [],
            }
          }
          const seenRefs = new Set<string>()
          const cleanIds: string[] = []
          for (const rawRef of args.ids as string[]) {
            const trimmed = rawRef.trim()
            if (trimmed === '') continue
            const low = trimmed.toLowerCase()
            if (seenRefs.has(low)) continue
            seenRefs.add(low)
            cleanIds.push(trimmed)
          }
          if (cleanIds.length === 0) {
            return {
              ok: false,
              kind,
              scenario: scenarioLabel,
              error: `ids 不能为空数组（请提供 1–${LIBRARY_BATCH_IDS_MAX} 个节点 ID、key 或精确标题）`,
              total: 0,
              shown: 0,
              items: [],
            }
          }
          if (cleanIds.length > LIBRARY_BATCH_IDS_MAX) {
            return {
              ok: false,
              kind,
              scenario: scenarioLabel,
              error: `单次 ids 最多批量查询 ${LIBRARY_BATCH_IDS_MAX} 个节点（当前 ${cleanIds.length} 个），请分批传入`,
              total: 0,
              shown: 0,
              items: [],
            }
          }
          if (!existsSync(nodesDir)) {
            return {
              ok: false,
              kind,
              scenario: scenarioLabel,
              error: `${whereLabel}目录不存在，无法批量读取节点`,
              missingIds: cleanIds,
              total: 0,
              shown: 0,
              items: [],
              details: [],
            }
          }
          const lib = await loadNodeLibrary(nodesDir)
          const scLower = (!sharedFallback && sc != null ? sc.name : '').trim().toLowerCase()
          const matchedHits: NodeDef[] = []
          const matchedKeys = new Set<string>()
          const missingIds: string[] = []
          for (const ref of cleanIds) {
            const qLower = ref.toLowerCase()
            let hit = lib.defs.find((d) => d.id.toLowerCase() === qLower || d.key.toLowerCase() === qLower)
            if (hit == null) {
              const titleHits = lib.defs.filter((d) => d.title.trim().toLowerCase() === qLower)
              if (titleHits.length === 1) {
                hit = titleHits[0]
              } else if (titleHits.length > 1) {
                const tagged = scLower !== ''
                  ? titleHits.filter((d) => Array.isArray(d.tags) && d.tags.some((t) => String(t).trim().toLowerCase() === scLower))
                  : []
                hit = tagged.length === 1 ? tagged[0] : titleHits[0]
              }
            }
            if (hit == null) {
              missingIds.push(ref)
              continue
            }
            if (!matchedKeys.has(hit.key)) {
              matchedKeys.add(hit.key)
              matchedHits.push(hit)
            }
          }
          if (matchedHits.length === 0) {
            const sample = lib.defs.slice(0, 12).map((d) => `${d.id}（${d.title}）`).join('、')
            return {
              ok: false,
              kind,
              scenario: scenarioLabel,
              error: `在${whereLabel}中未找到任何匹配节点：${missingIds.join('、')}${sample !== '' ? `；可选节点参考：${sample}` : ''}`,
              missingIds,
              total: 0,
              shown: 0,
              items: [],
              details: [],
            }
          }
          const batchMaxChars = clampLibraryMaxChars(args.maxChars, 24000, 60000)
          const fullList = await Promise.all(matchedHits.map((h) => readScenarioNodeDetail(nodesDir, h.key)))
          const rawBodies = fullList.map((full) => (
            full.nodeKind === 'script'
              ? full.scriptText
              : (full.def.mode === 'fixed' ? full.templateText : full.prompt)
          ))
          const budgets = allocateBalancedCharBudgets(rawBodies.map((b) => b.length), batchMaxChars)
          const items = fullList.map((full, i) => {
            const hit = matchedHits[i]
            const typeLabel = full.nodeKind === 'form'
              ? 'form'
              : (full.nodeKind === 'script' ? 'script' : (hit.figure === true ? 'figure' : (hit.mode ?? hit.kind ?? 'generated')))
            return {
              id: full.def.id,
              key: full.def.key,
              name: full.def.title,
              type: typeLabel,
              ...(Array.isArray(full.def.tags) && full.def.tags.length > 0 ? { tags: full.def.tags } : {}),
            }
          })
          const details = fullList.map((full, i) => {
            const rawBody = rawBodies[i]
            const cap = budgets[i]
            const truncated = rawBody.length > cap
            const shownBody = truncated ? rawBody.slice(0, cap) : rawBody
            const serializedForm = serializeNodeFormDetail(full.def.form)
            return {
              id: full.def.id,
              key: full.def.key,
              title: full.def.title,
              kind: full.def.kind,
              mode: full.def.mode ?? 'generated',
              nodeKind: full.nodeKind,
              ...(full.scriptId !== '' ? { scriptId: full.scriptId } : {}),
              ...(full.nodeKind === 'script' || full.scriptText !== ''
                ? { scriptText: full.nodeKind === 'script' ? shownBody : full.scriptText }
                : {}),
              ...(full.nodeKind === 'script' ? { scriptHint: UNIT_SCRIPT_COMPACT_HINT } : {}),
              tags: full.def.tags,
              skills: full.def.skills,
              acceptance: full.def.acceptance,
              ...(serializedForm != null ? { form: serializedForm } : {}),
              prompt: shownBody,
              totalChars: rawBody.length,
              truncated,
            }
          })
          return {
            ok: true,
            kind,
            scenario: scenarioLabel,
            total: details.length,
            shown: details.length,
            missingIds,
            templateVars,
            items,
            details,
          }
        }
        if (!existsSync(nodesDir)) {
          if (targetId !== '') {
            return {
              ok: false,
              kind,
              scenario: scenarioLabel,
              error: `${whereLabel}目录不存在，无法读取节点：${targetId}`,
              total: 0,
              shown: 0,
              items: [],
            }
          }
          return {
            ok: true,
            kind,
            scenario: scenarioLabel,
            total: 0,
            shown: 0,
            templateVars,
            items: [],
          }
        }
        const depsByKey = sc != null && !sharedFallback ? scenarioDefaultInfo(sc).depsByKey : new Map<string, string[]>()
        const lib = await loadNodeLibrary(nodesDir)
        if (targetId !== '') {
          const qLower = targetId.toLowerCase()
          const hit = lib.defs.find((d) => d.id.toLowerCase() === qLower || d.key.toLowerCase() === qLower)
            ?? lib.defs.find((d) => d.title.trim().toLowerCase() === qLower)
          if (hit == null) {
            const sample = lib.defs.slice(0, 12).map((d) => `${d.id}（${d.title}）`).join('、')
            return {
              ok: false,
              kind,
              scenario: scenarioLabel,
              error: `在${whereLabel}中未找到节点「${targetId}」${sample !== '' ? `；可选节点参考：${sample}` : ''}`,
              total: 0,
              shown: 0,
              items: [],
            }
          }
          const full = await readScenarioNodeDetail(nodesDir, hit.key)
          const rawBody = full.nodeKind === 'script'
            ? full.scriptText
            : (full.def.mode === 'fixed' ? full.templateText : full.prompt)
          const truncated = rawBody.length > maxChars
          const shownBody = truncated ? rawBody.slice(0, maxChars) : rawBody
          const typeLabel = full.nodeKind === 'form'
            ? 'form'
            : (full.nodeKind === 'script' ? 'script' : (hit.figure === true ? 'figure' : (hit.mode ?? hit.kind ?? 'generated')))
          const serializedForm = serializeNodeFormDetail(full.def.form)
          return {
            ok: true,
            kind,
            scenario: scenarioLabel,
            total: 1,
            shown: 1,
            templateVars,
            items: [{
              id: full.def.id,
              key: full.def.key,
              name: full.def.title,
              type: typeLabel,
              ...(Array.isArray(full.def.tags) && full.def.tags.length > 0 ? { tags: full.def.tags } : {}),
            }],
            detail: {
              id: full.def.id,
              key: full.def.key,
              title: full.def.title,
              kind: full.def.kind,
              mode: full.def.mode ?? 'generated',
              nodeKind: full.nodeKind,
              ...(full.scriptId !== '' ? { scriptId: full.scriptId } : {}),
              ...(full.nodeKind === 'script' || full.scriptText !== '' ? { scriptText: full.scriptText } : {}),
              ...(full.nodeKind === 'script' ? { scriptHint: UNIT_SCRIPT_COMPACT_HINT } : {}),
              tags: full.def.tags,
              skills: full.def.skills,
              acceptance: full.def.acceptance,
              ...(serializedForm != null ? { form: serializedForm } : {}),
              prompt: shownBody,
              totalChars: rawBody.length,
              truncated,
            },
          }
        }
        interface NodeListRow {
          def: NodeDef
          group?: string
          deps: string[]
        }
        let rows: NodeListRow[]
        if (boundOnly) {
          if (sc == null || sharedFallback) {
            return {
              ok: false,
              kind,
              scenario: scenarioLabel,
              error: 'boundOnly=true 必须指定有效的 scenario 名称以按该场景默认框架实绑槽位过滤',
              total: 0,
              shown: 0,
              items: [],
            }
          }
          const struct = readScenarioFrameworkStructure(sc)
          if (!struct.ok) {
            return {
              ok: false,
              kind,
              scenario: scenarioLabel,
              error: struct.error,
              total: 0,
              shown: 0,
              items: [],
            }
          }
          const modById = new Map(struct.slots.filter((s) => s.type === 'module').map((s) => [s.id, s]))
          const groupTitleOf = (parentId: string | null | undefined): string | undefined => {
            const chain: string[] = []
            const seen = new Set<string>()
            let cur = typeof parentId === 'string' ? parentId.trim() : ''
            while (cur !== '' && !seen.has(cur) && chain.length < 4) {
              seen.add(cur)
              const m = modById.get(cur)
              if (m == null) break
              if (m.title.trim() !== '') chain.unshift(m.title.trim())
              cur = typeof m.parent === 'string' ? m.parent.trim() : ''
            }
            return chain.length > 0 ? chain.join(' / ') : undefined
          }
          const defByKey = new Map(lib.defs.map((d) => [d.key, d]))
          const defById = new Map(lib.defs.map((d) => [d.id, d]))
          const boundKeys = new Set<string>()
          rows = []
          for (const slot of struct.slots) {
            if (slot.type !== 'task') continue
            const def = (slot.key != null ? defByKey.get(slot.key) : undefined) ?? defById.get(slot.id)
            if (def == null || boundKeys.has(def.key)) continue
            boundKeys.add(def.key)
            rows.push({
              def,
              group: groupTitleOf(slot.parent),
              deps: Array.isArray(slot.deps) && slot.deps.length > 0
                ? [...slot.deps]
                : (depsByKey.get(def.key) ?? []),
            })
          }
        } else {
          rows = lib.defs.map((def) => ({
            def,
            deps: depsByKey.get(def.key) ?? [],
          }))
        }
        if (tagFilter !== '') {
          rows = rows.filter((r) =>
            Array.isArray(r.def.tags) && r.def.tags.some((t) => String(t).trim().toLowerCase() === tagFilter),
          )
        }
        if (kw !== '') {
          rows = rows.filter((r) =>
            r.def.id.toLowerCase().includes(kw)
            || r.def.title.toLowerCase().includes(kw)
            || r.def.key.toLowerCase().includes(kw)
            || (r.group != null && r.group.toLowerCase().includes(kw))
            || (Array.isArray(r.def.tags) && r.def.tags.some((t) => t.toLowerCase().includes(kw))),
          )
        }
        const sliced = rows.slice(offset, offset + limit)
        let cachedScVarsMap: Record<string, string> | null = null
        const getScVarsMap = (): Record<string, string> => {
          if (cachedScVarsMap == null) {
            cachedScVarsMap = {}
            for (const v of scenarioTemplateVarsOf(nodesDir, sc)) cachedScVarsMap[v.key] = v.currentValue
          }
          return cachedScVarsMap
        }
        const builtItems = await Promise.all(sliced.map(async (r) => {
          const d = r.def
          const typeLabel = d.form != null
            ? 'form'
            : (d.mode === 'fixed' && isScriptCmd(d.cmd) ? 'script' : (d.figure === true ? 'figure' : (d.mode ?? d.kind ?? 'generated')))
          const itemTags = Array.isArray(d.tags) ? d.tags.map((t) => String(t).trim()).filter((t) => t !== '') : []
          let summary = itemTags.length > 0 ? `标签：${itemTags.join('、')}` : ''
          if (includeSummary) {
            if (d.form != null) {
              try {
                const parsedForm = parseUnitForm(d.form, 'node.form')
                const scalarCount = parsedForm.fields.filter((f) => f.type !== 'table').length
                const tables = parsedForm.fields.filter((f) => f.type === 'table')
                const tblText = tables.length > 0
                  ? ` + ${tables.length} 动态表[${tables.map((t) => `${t.label}(${t.key})`).join('、')}]`
                  : ''
                summary = `表单：${scalarCount} 标量字段${tblText}`
              } catch {
                summary = '表单：结构待检查'
              }
            } else {
              try {
                const full = await readScenarioNodeDetail(nodesDir, d.key)
                if (full.nodeKind === 'script') {
                  summary = `直出脚本：${Buffer.byteLength(full.scriptText, 'utf8')} 字节`
                } else if (full.nodeKind === 'fixed') {
                  const chars = full.templateText.trim().length
                  const pre = inspectFixedTemplateSummary(full.templateText, getScVarsMap())
                  summary = pre.ok
                    ? `固定模板：${chars} 字，${pre.usedVars.length} 变量 / ${pre.aiSlotCount} AI 槽位`
                    : `固定模板：${chars} 字（待查模板语法）`
                } else {
                  const chars = full.prompt.trim().length
                  const accCount = Array.isArray(full.def.acceptance) ? full.def.acceptance.length : 0
                  summary = `生成类：提示词 ${chars} 字，验收 ${accCount} 条`
                }
              } catch {
                summary = `${typeLabel}：读取摘要失败`
              }
            }
          }
          return {
            id: d.id,
            key: d.key,
            name: d.title,
            type: typeLabel,
            ...(r.group != null ? { group: r.group } : {}),
            ...(itemTags.length > 0 ? { tags: itemTags } : {}),
            ...(summary !== '' ? { summary } : {}),
            ...(r.deps.length > 0 ? { deps: r.deps.slice(0, 12) } : {}),
          }
        }))
        return {
          ok: true,
          kind,
          scenario: scenarioLabel,
          total: rows.length,
          shown: builtItems.length,
          offset,
          ...(boundOnly ? { boundOnly: true } : {}),
          ...(includeSummary ? { includeSummary: true } : {}),
          templateVars,
          items: builtItems,
        }
      }

      if (kind === 'covers') {
        ensureCoverLibrary(assetRoot)
        if (targetId !== '') {
          const entry = resolveCoverEntry(assetRoot, targetId)
          if (entry == null) {
            const sample = listCovers(assetRoot).slice(0, 12).map((c) => `${c.id}（${c.name}）`).join('、')
            return {
              ok: false,
              kind,
              error: `全局封面库中未找到封面「${targetId}」${sample !== '' ? `；可选封面参考：${sample}` : ''}`,
              total: 0,
              shown: 0,
              items: [],
            }
          }
          const rawMd = entry.md
          const truncated = rawMd.length > maxChars
          const shownMd = truncated ? rawMd.slice(0, maxChars) : rawMd
          const assets = listCoverAssetFileNames(entry.dir)
          return {
            ok: true,
            kind,
            total: 1,
            shown: 1,
            items: [{
              id: entry.id,
              name: entry.name,
              summary: `${entry.lineCount} 行封面块`,
              updatedAt: entry.updatedAt,
            }],
            detail: {
              id: entry.id,
              name: entry.name,
              ...(entry.sourceName != null && entry.sourceName !== '' ? { sourceName: entry.sourceName } : {}),
              lineCount: entry.lineCount,
              updatedAt: entry.updatedAt,
              content: shownMd,
              assets,
              totalChars: rawMd.length,
              truncated,
            },
          }
        }
        let covers = listCovers(assetRoot)
        if (kw !== '') {
          covers = covers.filter((c) => c.name.toLowerCase().includes(kw) || c.id.toLowerCase().includes(kw))
        }
        const sliced = covers.slice(offset, offset + limit)
        return {
          ok: true,
          kind,
          total: covers.length,
          shown: sliced.length,
          offset,
          items: sliced.map((c) => ({
            id: c.id,
            name: c.name,
            summary: `${c.lineCount} 行封面块`,
            updatedAt: c.updatedAt,
          })),
        }
      }

      if (kind === 'formats') {
        return queryLibraryFormats(assetRoot, {
          id: targetId,
          keyword: kw,
          offset,
          limit,
          maxChars,
        }) as never
      }

      // kind === 'deliverables'
      if (targetId !== '') {
        const entry = resolveDeliverableTemplateEntry(assetRoot, targetId)
        if (entry == null) {
          const sample = listDeliverableTemplates(assetRoot).slice(0, 12).map((t) => `${t.id}（${t.name}）`).join('、')
          return {
            ok: false,
            kind,
            error: `全局配套材料库中未找到模板「${targetId}」${sample !== '' ? `；可选模板参考：${sample}` : ''}`,
            total: 0,
            shown: 0,
            items: [],
          }
        }
        const rawBody = entry.kind === 'ppt' && entry.deck != null
          ? JSON.stringify(entry.deck, null, 2)
          : entry.template
        const truncated = rawBody.length > maxChars
        const shownBody = truncated ? rawBody.slice(0, maxChars) : rawBody
        return {
          ok: true,
          kind,
          total: 1,
          shown: 1,
          items: [{
            id: entry.id,
            name: entry.name,
            type: entry.kind ?? 'doc',
            ...(entry.description ? { summary: entry.description.slice(0, 120) } : {}),
            updatedAt: entry.updatedAt,
          }],
          detail: {
            id: entry.id,
            name: entry.name,
            title: entry.name,
            kind: entry.kind ?? 'doc',
            ...(entry.description ? { description: entry.description } : {}),
            updatedAt: entry.updatedAt,
            content: shownBody,
            assets: entry.assets,
            totalChars: rawBody.length,
            truncated,
          },
        }
      }
      let templates = listDeliverableTemplates(assetRoot)
      if (kw !== '') {
        templates = templates.filter((t) =>
          t.name.toLowerCase().includes(kw)
          || t.id.toLowerCase().includes(kw)
          || String(t.description ?? '').toLowerCase().includes(kw),
        )
      }
      const sliced = templates.slice(offset, offset + limit)
      return {
        ok: true,
        kind,
        total: templates.length,
        shown: sliced.length,
        offset,
        items: sliced.map((t) => ({
          id: t.id,
          name: t.name,
          ...(t.description ? { summary: String(t.description).slice(0, 120) } : {}),
          updatedAt: t.updatedAt,
        })),
      }
    },
  })
}

/** Prompt 197 / Prompt 279 / Prompt 353 / Prompt 354 工具 9：受控全局资产库统一动作（四形态节点管理与批改 / 封面管理与 Word 导入 / 配套材料模板库 / 打开管理页） */
export function buildLibraryActionTool(deps: HostToolsDeps): ToolDefinition {
  return defineTool({
    name: 'solution_library_action',
    description: [
      '全局资产库受控操作（17 动作，严禁删除及改 cmd/output/card）：',
      '【节点 node】create_node（单建四形态 form/fixed/script/generated）、batch_create_nodes（原子批建 1–200 节入共享库并打标签，建议按章 10–25 节精写）、update_node（单改，优先 formPatch/patches/acceptanceAdd）、batch_update_nodes（1–200 节单卡批改）。',
      '【脚本 script】test_node_script（只读内存干跑节点库直出脚本，支持 sampleDialog；写/改脚本须先干跑 ok=true 再保存）。',
      '【场景 scenario】create_scenario（先批建节点再传 slots/deps 一步建成品，省 slots 建空壳）、update_scenario_framework（编辑章树/绑定/DAG 依赖，防成环）、update_scenario_deps（增量改依赖）。',
      '【交付 publishing】create_cover / update_cover / import_cover；create_format / update_format / set_default_format；create_deliverable_template / update_deliverable_template。',
      '【导航 index】open_manager（只读）。首配场景/批改节点前先查 solution_library_query(kind="node_guide", topic="node"|"scenario")。除只读 open_manager/test_node_script 外须跨轮 confirmToken+confirmed=true。',
      formatToolManualPointer('solution_library_action', { fullQueryCall: true }),
    ].join('\n'),
    parameters: {
      action: {
        type: 'string',
        required: true,
        enum: [
          'create_node',
          'batch_create_nodes',
          'update_node',
          'test_node_script',
          'batch_update_nodes',
          'create_scenario',
          'update_scenario_framework',
          'update_scenario_deps',
          'create_cover',
          'update_cover',
          'import_cover',
          'create_format',
          'update_format',
          'set_default_format',
          'create_deliverable_template',
          'update_deliverable_template',
          'open_manager',
        ],
        description: '资产库动作（无删除动作）',
      },
      manager: {
        type: 'string',
        enum: ['scenarios', 'nodes', 'covers', 'formats', 'deliverables'],
        description: '可选（open_manager）：目标管理页',
      },
      scenario: { type: 'string', description: '可选：目标场景名（共享库/0 场景可省略）' },
      nodeId: { type: 'string', description: '可选（update_node/test_node_script）：节点 id/key/标题' },
      nodeKind: {
        type: 'string',
        enum: ['generated', 'fixed', 'script', 'form'],
        description: '可选：节点形态（传 form 自动推断为 form）',
      },
      mode: {
        type: 'string',
        enum: ['generated', 'fixed', 'script'],
        description: '可选：节点执行模式',
      },
      scriptText: { type: 'string', description: '可选：直出 JS 脚本源码（<=200KB）' },
      sampleDialog: { type: 'string', description: '可选（test_node_script）：样本项目路径或名' },
      form: nodeFormParamSchema,
      formPatch: nodeFormPatchParamSchema,
      patches: nodeTextPatchesParamSchema,
      coverId: { type: 'string', description: '可选（update_cover）：封面 ID/名称' },
      formatId: { type: 'string', description: '可选（update_format/set_default_format）：格式 ID/名称' },
      duplicateFrom: { type: 'string', description: '可选（create_format）：基线格式 ID/名称（默认全局默认）' },
      formatPatch: formatPatchParamSchema,
      templateId: { type: 'string', description: '可选（update_deliverable_template）：模板 ID/名称' },
      deliverableKind: { type: 'string', enum: ['doc', 'ppt'], description: '可选（create_deliverable_template）：doc（默认）或 ppt' },
      themeId: { type: 'string', description: '可选（PPT 模板）：主题 ID' },
      aspect: { type: 'string', enum: ['16:9', '16:10', '4:3'], description: '可选（PPT 模板）：画面比例（默认 16:9）' },
      file: { type: 'string', description: '可选（import_cover）：白名单 .docx 附件路径' },
      title: { type: 'string', description: '可选：节点/封面/格式/模板名称' },
      name: { type: 'string', description: '可选：格式名称别名（同 title）' },
      prompt: { type: 'string', description: '可选：节点写作提示词或模板简介；生成类须用标准 5 栏：## 【表达逻辑】/## 【格式要求】/## 【内容长短】/## 【下游关键信息整理】/## 【其他要求】' },
      deps: { type: 'array', items: { type: 'string' }, description: '可选：节点参考依赖说明' },
      tags: { type: 'array', items: { type: 'string' }, description: '可选：自定义标签' },
      skills: { type: 'array', items: { type: 'string' }, description: '可选：技能白名单' },
      acceptance: { type: 'array', items: { type: 'string' }, description: '可选：AI 审查标准（生成类建议 2–5 条）' },
      acceptanceAdd: { type: 'array', items: { type: 'string' }, description: '可选（update_node）：增量追加审查标准（与 acceptance 互斥）' },
      acceptanceRemove: { type: 'array', items: { type: 'string' }, description: '可选（update_node）：增量移除审查标准（与 acceptance 互斥）' },
      content: { type: 'string', description: '可选：封面/配套模板/固定节点正文（固定节点用标准 MD，禁【段落|...】）' },
      allowLargeShrink: { type: 'boolean', description: '可选：正文缩至原长 <30%（锐减 >70%）防呆放行（默认 false）' },
      cleanOutputIdPrefix: { type: 'boolean', description: '可选（update_node）：true 由服务端安全去主产物随机 <id>_ 前缀' },
      group: { type: 'string', description: '可选（create_node）：分组目录名' },
      nodes: {
        type: 'array',
        description: '可选（batch_create_nodes）：1–200 个四形态混合节点数组（建议按章 10–25 节精写，骨架示例见 node 分册）',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            title: { type: 'string', required: true },
            group: { type: 'string' },
            nodeKind: { type: 'string', enum: ['generated', 'fixed', 'script', 'form'] },
            mode: { type: 'string', enum: ['generated', 'fixed', 'script'] },
            form: nodeFormParamCompactSchema,
            prompt: { type: 'string' },
            content: { type: 'string' },
            scriptText: { type: 'string' },
            tags: { type: 'array', items: { type: 'string' } },
            skills: { type: 'array', items: { type: 'string' } },
            acceptance: { type: 'array', items: { type: 'string' } },
          },
        },
      },
      updates: {
        type: 'array',
        description: '可选（batch_update_nodes）：1–200 个待改节点数组，每项必填 nodeId，优先用 patches/formPatch/acceptanceAdd 精简载荷',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            nodeId: { type: 'string', required: true },
            title: { type: 'string' },
            mode: { type: 'string', enum: ['generated', 'fixed', 'script'] },
            prompt: { type: 'string' },
            content: { type: 'string' },
            scriptText: { type: 'string' },
            patches: nodeTextPatchesParamCompactSchema,
            form: nodeFormParamCompactSchema,
            formPatch: nodeFormPatchParamCompactSchema,
            tags: { type: 'array', items: { type: 'string' } },
            skills: { type: 'array', items: { type: 'string' } },
            acceptance: { type: 'array', items: { type: 'string' } },
            acceptanceAdd: { type: 'array', items: { type: 'string' } },
            acceptanceRemove: { type: 'array', items: { type: 'string' } },
            allowLargeShrink: { type: 'boolean' },
            cleanOutputIdPrefix: { type: 'boolean' },
          },
        },
      },
      description: { type: 'string', description: '可选：场景或合稿格式简介' },
      docFormatId: { type: 'string', description: '可选：场景默认合稿格式 ID' },
      framework: { type: 'string', description: '可选：目标框架名（缺省默认框架）' },
      slots: {
        type: 'array',
        description: '可选（create_scenario/update_scenario_framework）：章(module)与节(task)槽位及 deps；key 支持 key/id/标题，task 可省 id 或用短别名自动归一化并校验无环',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            id: { type: 'string' },
            type: { type: 'string', enum: ['module', 'task'], required: true },
            parent: { type: 'string' },
            title: { type: 'string' },
            key: { type: 'string' },
            deps: { type: 'array', items: { type: 'string' } },
            optional: { type: 'boolean' },
            doc: { type: 'boolean' },
            deliverable: { type: 'boolean' },
            formatId: { type: 'string' },
            deliverableMode: { type: 'string', enum: ['ai', 'template'] },
          },
        },
      },
      slotDeps: {
        type: 'array',
        description: '可选（update_scenario_deps）：增量依赖数组 [{ slotId, deps }]（[] 清空）',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            slotId: { type: 'string', required: true },
            deps: { type: 'array', items: { type: 'string' }, required: true },
          },
        },
      },
      confirmToken: { type: 'string', description: '跨轮确认令牌（原样回传上次预览返回值）' },
      confirmed: { type: 'boolean', description: '确认标志：用户明确同意后传 true 落盘' },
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
          scenarioCandidates: { type: 'array', items: scenarioCandidateSchema },
          scenario: { type: 'string' },
          nodeId: { type: 'string' },
          nodeKey: { type: 'string' },
          coverId: { type: 'string' },
          formatId: { type: 'string' },
          templateId: { type: 'string' },
          title: { type: 'string' },
          confirmToken: { type: 'string' },
          createdCount: { type: 'integer' },
          createdNodes: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                id: { type: 'string', required: true },
                key: { type: 'string', required: true },
                title: { type: 'string', required: true },
                nodeKind: { type: 'string' },
              },
            },
          },
          updatedCount: { type: 'integer' },
          updatedNodes: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                id: { type: 'string', required: true },
                key: { type: 'string', required: true },
                title: { type: 'string', required: true },
                changed: { type: 'array', items: { type: 'string' }, required: true },
              },
            },
          },
          changed: { type: 'array', items: { type: 'string' } },
          qualityWarnings: { type: 'array', items: { type: 'string' } },
          scriptTest: {
            type: 'object',
            additionalProperties: false,
            properties: {
              ok: { type: 'boolean', required: true },
              elapsedMs: { type: 'integer', required: true },
              logs: { type: 'array', required: true, items: { type: 'string' } },
              sampleUsed: { type: 'string' },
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
          uiAction: uiActionSchema,
        },
      },
      presentationMeta: (_args, value) => (value.uiAction != null ? { uiAction: value.uiAction } : null),
      render: (_args, value) => {
        if (!value.ok) {
          const errText = value.error ?? '未知错误'
          const lines = [`资产库操作失败（${value.action}）：${errText}`]
          if (value.scenarioCandidates != null && value.scenarioCandidates.length > 0) {
            lines.push('', '可选场景：')
            for (const s of value.scenarioCandidates) lines.push(`- ${s.name}`)
          }
          if (!errText.includes('node_guide')) {
            lines.push(formatToolErrorManualHint('solution_library_action', value.action))
          }
          return textBlock(lines.join('\n'))
        }
        if (value.needsConfirmation === true) {
          const qaHint = Array.isArray(value.qualityWarnings) && value.qualityWarnings.length > 0
            ? `\n\n【质量体检提醒（非阻断，建议一并告知用户或在修订时完善）】\n${value.qualityWarnings.map((w: string) => `- ${w}`).join('\n')}`
            : ''
          return textBlock(`【待用户确认】${value.preview ?? ''}${qaHint}\n\n${formatConfirmPendingFooter(value.confirmToken)}`)
        }
        const lines = [`✓ 已完成资产库操作（${value.action}）`]
        if (value.preview) lines.push(`- ${value.preview}`)
        if (Array.isArray(value.createdNodes) && value.createdNodes.length > 0) {
          lines.push(`- 本批新建节点（共 ${value.createdNodes.length} 个，以下 id | key | title 可直接用于 create_scenario(slots) 或 update_scenario_framework 绑定）：`)
          for (const n of value.createdNodes) {
            lines.push(`  - ${n.id} | ${n.key} | ${n.title}${n.nodeKind ? ` [${n.nodeKind}]` : ''}`)
          }
        } else if (Array.isArray(value.updatedNodes) && value.updatedNodes.length > 0) {
          lines.push(`- 本批更新节点（共 ${value.updatedNodes.length} 个）：`)
          for (const n of value.updatedNodes) {
            lines.push(`  - ${n.id} | ${n.key} | ${n.title}（已改：${n.changed.length > 0 ? n.changed.join('、') : '无变更'}）`)
          }
        } else if (value.nodeId) {
          lines.push(`- 节点 ID：${value.nodeId}${value.nodeKey ? `（${value.nodeKey}）` : ''}`)
        }
        if (value.coverId) lines.push(`- 封面 ID：${value.coverId}`)
        if (value.formatId) lines.push(`- 格式 ID：${value.formatId}`)
        if (value.templateId) lines.push(`- 模板 ID：${value.templateId}`)
        if (value.changed != null && value.changed.length > 0) lines.push(`- 已更新字段：${value.changed.join('、')}`)
        if (Array.isArray(value.qualityWarnings) && value.qualityWarnings.length > 0) {
          lines.push('- ⚠ 质量体检提示：')
          for (const w of value.qualityWarnings) lines.push(`  - ${w}`)
        }
        if (value.scriptTest != null) {
          const st = value.scriptTest
          lines.push(`- 试运行结果：${st.ok ? '通过' : '失败'}（耗时 ${st.elapsedMs} ms${st.sampleUsed ? `，样本项目：${st.sampleUsed}` : '，无样本项目干跑'}）`)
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
          lines.push(`- 可点击下方「${value.uiAction.label}」按钮直接跳转定位查看。`)
        }
        return textBlock(lines.join('\n'))
      },
    },
    isConcurrencySafe: (args) => {
      const a = (args as { action?: string })?.action
      return a === 'open_manager' || a === 'test_node_script'
    },
    execute: async (args, exec) => {
      assertNotScopedSubagent('solution_library_action', exec)
      const action = args.action
      const assetRoot = hostAssetRootOf(deps)
      const allowLargeShrink = args.allowLargeShrink === true

      if (action === 'open_manager') {
        const manager = args.manager ?? 'scenarios'
        const mgrLabels: Record<string, string> = {
          scenarios: '打开场景管理',
          nodes: '打开节点库管理',
          covers: '打开封面库管理',
          formats: '打开格式库管理',
          deliverables: '打开配套材料库管理',
        }
        const scName = String(args.scenario ?? '').trim()
        const uiAction: ChatUiAction = {
          kind: 'open_manager',
          label: mgrLabels[manager] ?? '打开资产管理',
          manager,
          ...(scName !== '' ? { scenario: scName } : {}),
        }
        return {
          ok: true,
          action,
          needsConfirmation: false,
          ...(scName !== '' ? { scenario: scName } : {}),
          preview: mgrLabels[manager] ?? '打开资产管理',
          uiAction,
        }
      }

      if (action === 'test_node_script') {
        const targetRes = resolveSharedNodeLibraryTarget(deps, args.scenario)
        if (!targetRes.ok) {
          return { ok: false, action, error: targetRes.error, scenarioCandidates: targetRes.candidates }
        }
        if (targetRes.scenario == null) {
          return { ok: false, action, error: '当前尚无可用场景，请先建场景或指定 scenario 后再调用 test_node_script' }
        }
        const sc = targetRes.scenario
        const { nodesDir } = targetRes
        const targetRef = String(args.nodeId ?? '').trim()
        if (targetRef === '') return { ok: false, action, error: 'test_node_script 需要提供 nodeId（目标节点 id、key 或精确标题）' }
        const lib = await loadNodeLibrary(nodesDir)
        const qLower = targetRef.toLowerCase()
        const hit = lib.defs.find((d) => d.id.toLowerCase() === qLower || d.key.toLowerCase() === qLower)
          ?? lib.defs.find((d) => d.title.trim().toLowerCase() === qLower)
        if (hit == null) {
          return { ok: false, action, scenario: sc.name, error: `在场景《${sc.name}》节点库中未找到节点：${targetRef}` }
        }
        let sampleDialog = typeof args.sampleDialog === 'string' ? args.sampleDialog.trim() : ''
        if (sampleDialog !== '' && !existsSync(sampleDialog)) {
          const resolvedProj = resolveRegisteredProject(deps, sampleDialog, agentCwdOf(exec))
          if (resolvedProj.ok) sampleDialog = resolvedProj.entry.dir
        }
        const rawCode = typeof args.scriptText === 'string'
          ? args.scriptText
          : (typeof args.content === 'string' ? args.content : undefined)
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
        const runRes = await dryRunLibraryNodeScript(scriptDeps, {
          dir: sc.dir,
          key: hit.key,
          code: rawCode,
          ...(sampleDialog !== '' ? { sampleDialog } : {}),
        })
        if ('code' in runRes) {
          return { ok: false, action, scenario: sc.name, nodeId: hit.id, nodeKey: hit.key, error: runRes.error }
        }
        return {
          ok: runRes.ok,
          action,
          needsConfirmation: false,
          scenario: sc.name,
          nodeId: hit.id,
          nodeKey: hit.key,
          title: hit.title,
          ...(runRes.error != null ? { error: runRes.error } : {}),
          scriptTest: {
            ok: runRes.ok,
            elapsedMs: runRes.elapsedMs,
            logs: runRes.logs,
            ...(runRes.sampleUsed != null ? { sampleUsed: runRes.sampleUsed } : {}),
            ...(runRes.mainOutput != null ? { mainOutput: runRes.mainOutput } : {}),
            products: runRes.products,
            ...(runRes.error != null ? { error: runRes.error } : {}),
            ...(runRes.line != null ? { line: runRes.line } : {}),
            ...(runRes.column != null ? { column: runRes.column } : {}),
          },
          preview: runRes.ok
            ? `节点库脚本试运行通过（${runRes.elapsedMs}ms，主产物 ${runRes.mainOutput?.bytes ?? 0}B，附加产物 ${runRes.products.length} 个）；如结果符合预期，可继续调用 update_node / create_node 正式保存。`
            : `节点库脚本试运行失败：${runRes.error ?? '脚本执行异常'}`,
        }
      }

      if (
        action === 'create_node'
        || action === 'batch_create_nodes'
        || action === 'update_node'
        || action === 'batch_update_nodes'
      ) {
        return handleLibraryNodeAction(deps, { ...args, action }, exec)
      }

      if (isLibraryFormatAction(action)) {
        return await handleLibraryFormatAction(
          deps,
          {
            action,
            formatId: args.formatId,
            duplicateFrom: args.duplicateFrom,
            title: args.title,
            name: args.name,
            description: args.description,
            formatPatch: args.formatPatch,
            confirmed: args.confirmed === true,
            confirmToken: args.confirmToken,
          },
          exec,
        ) as never
      }

      if (action === 'create_scenario') {
        const scName = String(args.title ?? args.scenario ?? '').trim()
        if (scName === '') return { ok: false, action, error: 'create_scenario 必须提供 title（新场景名称）' }
        const desc = typeof args.description === 'string' ? args.description.trim() : ''
        const docFormatId = typeof args.docFormatId === 'string' ? args.docFormatId.trim() : ''
        let initialSlots: FrameworkSlot[] | undefined
        let validatedSummary: { moduleCount: number; taskCount: number; depEdgeCount: number } | null = null
        if (args.slots !== undefined) {
          let prepped: { nextSlots: FrameworkSlot[]; rawTitles: string[] }
          try {
            prepped = prepareFrameworkSlotsInput(args.slots)
          } catch (e) {
            return { ok: false, action, error: '初始框架 slots 不合法：' + (e instanceof Error ? e.message : String(e)) }
          }
          const roots = deps.scenarioRoots.map((r) => resolvePath(r))
          const dataRoot = (typeof deps.dataRoot === 'string' && deps.dataRoot.trim() !== '')
            ? resolvePath(deps.dataRoot.trim())
            : (roots.length > 0 ? dirname(roots[0]) : assetRoot)
          const targetNodesDir = join(dataRoot, 'library', 'nodes')
          initialSlots = await resolveFrameworkSlotsAndDeps(targetNodesDir, scName, prepped.nextSlots, prepped.rawTitles)
          const validated = validateNewScenarioFrameworkCandidate(targetNodesDir, initialSlots)
          if (!validated.ok) {
            return { ok: false, action, scenario: scName, error: validated.error }
          }
          validatedSummary = {
            moduleCount: validated.moduleCount,
            taskCount: validated.taskCount,
            depEdgeCount: validated.depEdgeCount,
          }
        }
        const guard = checkLibraryConfirmGuard(
          exec,
          action,
          { scName, desc, docFormatId, initialSlots: initialSlots ?? null },
          args.confirmed === true,
          args.confirmToken,
          buildConfirmTargetKey('library_scenario_create', null, scName),
        )
        if (!guard.ok) {
          const bypassPrefix = guard.blockedBypass ? '【已拦截未授权直接落盘】' : ''
          const previewText = validatedSummary != null
            ? `${bypassPrefix}将新建全局场景《${scName}》并配置初始框架（校验通过：${validatedSummary.moduleCount} 章 / ${validatedSummary.taskCount} 节 / ${validatedSummary.depEdgeCount} 条依赖边，无成环）`
            : `${bypassPrefix}将在全局场景库中新建空白场景《${scName}》（默认含 1 个起始章「第1章 概述」）`
          return {
            ok: true,
            action,
            needsConfirmation: true,
            scenario: scName,
            title: scName,
            confirmToken: guard.confirmToken,
            preview: previewText,
          }
        }
        const created = await createBlankScenarioPack({
          scenarioRoots: deps.scenarioRoots,
          dataRoot: deps.dataRoot,
          name: scName,
          description: desc,
          docFormatId,
          initialSlots,
        })
        if (!created.ok) return { ok: false, action, error: created.error }
        try { deps.cloudDaemon?.notifyLocalAssetsWrite?.() } catch { /* ignore */ }
        deps.log?.('host tool library action', { action, scenario: created.name, dir: created.dir })
        return {
          ok: true,
          action,
          needsConfirmation: false,
          scenario: created.name,
          title: created.name,
          preview: `已新建全局场景《${created.name}》（${created.moduleCount} 章 / ${created.taskCount} 节）`,
          uiAction: {
            kind: 'open_manager',
            label: `在场景管理查看「${created.name}」`,
            manager: 'scenarios',
            scenario: created.name,
          },
        }
      }

      if (action === 'update_scenario_framework') {
        const scRes = resolveScenarioByQuery(deps, args.scenario, false)
        if (!scRes.ok) {
          return { ok: false, action, error: scRes.error, scenarioCandidates: scRes.candidates }
        }
        const sc = scRes.scenario
        let nextSlots: FrameworkSlot[]
        let rawSlotTitles: string[] = []
        try {
          const prepped = prepareFrameworkSlotsInput(args.slots)
          nextSlots = prepped.nextSlots
          rawSlotTitles = prepped.rawTitles
        } catch (e) {
          return { ok: false, action, error: 'slots 不合法：' + (e instanceof Error ? e.message : String(e)) }
        }
        const { nodesDir } = scenarioLibraryPaths(sc)
        nextSlots = await resolveFrameworkSlotsAndDeps(nodesDir, sc.name, nextSlots, rawSlotTitles)
        const fwName = typeof args.framework === 'string' ? args.framework.trim() : ''
        const validated = validateScenarioFrameworkCandidate(sc, nextSlots, fwName)
        if (!validated.ok) return { ok: false, action, scenario: sc.name, error: validated.error }

        const hasDescription = args.description !== undefined
        const hasDocFormatId = args.docFormatId !== undefined
        const desc = hasDescription ? String(args.description ?? '') : undefined
        const docFormatId = hasDocFormatId ? String(args.docFormatId ?? '').trim() : undefined

        const guard = checkLibraryConfirmGuard(
          exec,
          action,
          { scenario: sc.name, fwName: validated.refName, slots: nextSlots, hasDescription, desc, hasDocFormatId, docFormatId },
          args.confirmed === true,
          args.confirmToken,
          buildConfirmTargetKey('library_scenario_framework', null, sc.name, validated.refName),
        )
        if (!guard.ok) {
          const bypassPrefix = guard.blockedBypass ? '【已拦截未授权直接落盘】' : ''
          return {
            ok: true,
            action,
            needsConfirmation: true,
            scenario: sc.name,
            confirmToken: guard.confirmToken,
            preview: `${bypassPrefix}将更新全局场景《${sc.name}》框架「${validated.refName}」（校验通过：${validated.moduleCount} 章 / ${validated.taskCount} 节 / ${validated.depEdgeCount} 条依赖边，无成环）；影响后续新建项目，不直接改动已有项目正文`,
          }
        }
        const saved = await saveScenarioFramework({
          scenario: sc,
          frameworkName: validated.refName,
          slots: nextSlots,
          hasDescription,
          description: desc,
          hasDocFormatId,
          docFormatId,
        })
        if (!saved.ok) return { ok: false, action, scenario: sc.name, error: saved.error }
        try { deps.cloudDaemon?.notifyLocalAssetsWrite?.() } catch { /* ignore */ }
        deps.log?.('host tool library action', { action, scenario: sc.name, framework: saved.frameworkName, modules: saved.moduleCount, tasks: saved.taskCount })
        return {
          ok: true,
          action,
          needsConfirmation: false,
          scenario: sc.name,
          changed: ['framework', ...(hasDescription ? ['description'] : []), ...(hasDocFormatId ? ['docFormatId'] : [])],
          preview: `已保存场景《${sc.name}》框架「${saved.frameworkName}」（${saved.moduleCount} 章 / ${saved.taskCount} 节 / ${saved.depEdgeCount} 条依赖边）`,
          uiAction: {
            kind: 'open_manager',
            label: `在场景管理查看「${sc.name}」`,
            manager: 'scenarios',
            scenario: sc.name,
          },
        }
      }

      if (action === 'update_scenario_deps') {
        const scRes = resolveScenarioByQuery(deps, args.scenario, false)
        if (!scRes.ok) {
          return { ok: false, action, error: scRes.error, scenarioCandidates: scRes.candidates }
        }
        const sc = scRes.scenario
        const rawDeps = args.slotDeps
        if (!Array.isArray(rawDeps) || rawDeps.length === 0) {
          return { ok: false, action, scenario: sc.name, error: 'update_scenario_deps 必须提供非空的 slotDeps 数组' }
        }
        const fwName = typeof args.framework === 'string' ? args.framework.trim() : ''
        const updates = rawDeps.map((item) => {
          const o = item as { slotId?: unknown; deps?: unknown }
          return {
            slotId: String(o.slotId ?? '').trim(),
            deps: Array.isArray(o.deps) ? o.deps.map((d) => String(d ?? '').trim()).filter((d) => d !== '') : [],
          }
        })
        const applied = applySlotDepsUpdates(sc, updates, fwName)
        if (!applied.ok) return { ok: false, action, scenario: sc.name, error: applied.error }

        const validated = validateScenarioFrameworkCandidate(sc, applied.nextSlots, fwName)
        if (!validated.ok) return { ok: false, action, scenario: sc.name, error: validated.error }

        const guard = checkLibraryConfirmGuard(
          exec,
          action,
          { scenario: sc.name, fwName: validated.refName, updates },
          args.confirmed === true,
          args.confirmToken,
          undefined,
          updates.map((u) => buildConfirmTargetKey('library_scenario_deps', null, sc.name, validated.refName, u.slotId)),
        )
        if (!guard.ok) {
          const bypassPrefix = guard.blockedBypass ? '【已拦截未授权直接落盘】' : ''
          return {
            ok: true,
            action,
            needsConfirmation: true,
            scenario: sc.name,
            confirmToken: guard.confirmToken,
            preview: `${bypassPrefix}将更新全局场景《${sc.name}》框架「${validated.refName}」的节点依赖（已通过 DAG 防成环校验）：${applied.changedSummary.join('；')}`,
          }
        }
        const saved = await saveScenarioFramework({
          scenario: sc,
          frameworkName: validated.refName,
          slots: applied.nextSlots,
        })
        if (!saved.ok) return { ok: false, action, scenario: sc.name, error: saved.error }
        try { deps.cloudDaemon?.notifyLocalAssetsWrite?.() } catch { /* ignore */ }
        deps.log?.('host tool library action', { action, scenario: sc.name, framework: saved.frameworkName, updatedDeps: updates.length })
        return {
          ok: true,
          action,
          needsConfirmation: false,
          scenario: sc.name,
          changed: ['deps'],
          preview: `已更新场景《${sc.name}》框架「${saved.frameworkName}」的 ${updates.length} 项节点依赖（当前共 ${saved.depEdgeCount} 条依赖边）`,
          uiAction: {
            kind: 'open_manager',
            label: `在场景管理查看「${sc.name}」`,
            manager: 'scenarios',
            scenario: sc.name,
          },
        }
      }

      if (action === 'create_cover') {
        const name = String(args.title ?? '').trim()
        const md = String(args.content ?? '').trim()
        if (name === '') return { ok: false, action, error: 'create_cover 需要提供非空的 title（封面名称）' }
        if (md === '') return { ok: false, action, error: 'create_cover 需要提供非空的 content（封面 Markdown 内容）' }
        const safeErr = validateCoverMarkdownSafe(md)
        if (safeErr != null) return { ok: false, action, error: safeErr }
        if (parseCoverMd(md).lines.length === 0) {
          return { ok: false, action, error: '封面 Markdown 解析不出任何有效块（只有空行或注释不算）' }
        }
        const ccGuard = checkLibraryConfirmGuard(
          exec,
          action,
          { name, md },
          args.confirmed === true,
          args.confirmToken,
          buildConfirmTargetKey('library_cover_create', assetRoot, name),
        )
        if (!ccGuard.ok) {
          const bypassPrefix = ccGuard.blockedBypass ? '【已拦截未授权直接落盘】' : ''
          return {
            ok: true,
            action,
            needsConfirmation: true,
            confirmToken: ccGuard.confirmToken,
            title: name,
            preview: `${bypassPrefix}将在全局封面库中新建封面模板《${name}》（${md.split(/\r?\n/).length} 行内容，影响后续选用该封面的项目）`,
          }
        }
        try {
          const meta = createCover(assetRoot, { name, md })
          try { deps.cloudDaemon?.notifyLocalAssetsWrite?.() } catch { /* ignore */ }
          deps.log?.('host tool library action', { action, coverId: meta.id, title: meta.name })
          return {
            ok: true,
            action,
            needsConfirmation: false,
            coverId: meta.id,
            title: meta.name,
            preview: `已在全局封面库中新建封面《${meta.name}》`,
            uiAction: {
              kind: 'open_manager',
              label: `在封面管理中精修「${meta.name}」`,
              manager: 'covers',
              coverId: meta.id,
            },
          }
        } catch (e) {
          return { ok: false, action, error: e instanceof Error ? e.message : String(e) }
        }
      }

      if (action === 'update_cover') {
        const ref = String(args.coverId ?? args.title ?? '').trim()
        if (ref === '') return { ok: false, action, error: 'update_cover 需要提供 coverId（目标封面 ID 或名称）' }
        const hit = resolveCoverEntry(assetRoot, ref)
        if (hit == null) return { ok: false, action, error: `全局封面库中未找到封面：${ref}` }

        const hasExplicitCoverId = String(args.coverId ?? '').trim() !== ''
        const rawTitle = typeof args.title === 'string' && args.title.trim() !== '' ? args.title.trim() : undefined
        const nextTitle = rawTitle !== undefined && (hasExplicitCoverId || rawTitle !== hit.name) ? rawTitle : undefined
        const nextContent = typeof args.content === 'string' ? args.content : undefined

        if (nextTitle === undefined && nextContent === undefined) {
          return { ok: false, action, error: 'update_cover 至少需要提供 title（改名）或 content（封面 Markdown）之一' }
        }
        if (nextTitle !== undefined) {
          if (nextTitle.length > 60) return { ok: false, action, error: '封面名称最长 60 个字' }
          if (nextTitle !== hit.name && listCovers(assetRoot).some((c) => c.name === nextTitle)) {
            return { ok: false, action, error: `全局封面库已存在同名封面：${nextTitle}` }
          }
        }
        let nextLineCount = hit.lineCount
        if (nextContent !== undefined) {
          if (nextContent.trim() === '') {
            return { ok: false, action, error: '封面 Markdown 内容不能为空' }
          }
          const safeErr = validateCoverMarkdownSafe(nextContent)
          if (safeErr != null) return { ok: false, action, error: safeErr }
          const parsedNext = parseCoverMd(nextContent)
          if (parsedNext.lines.length === 0) {
            return { ok: false, action, error: '封面 Markdown 解析不出任何有效块（只有空行或注释不算）' }
          }
          nextLineCount = parsedNext.lines.length
          const shrinkErr = checkLargeShrink(hit.md, nextContent, allowLargeShrink, '封面正文')
          if (shrinkErr != null) return { ok: false, action, error: shrinkErr }
        }

        const willChange = [
          ...(nextTitle !== undefined ? ['名称'] : []),
          ...(nextContent !== undefined ? ['封面 Markdown'] : []),
        ]
        const beforeChars = hit.md.trim().length
        const afterChars = nextContent !== undefined ? nextContent.trim().length : beforeChars

        const ucGuard = checkLibraryConfirmGuard(
          exec,
          action,
          { coverId: hit.id, nextTitle: nextTitle ?? null, nextContent: nextContent ?? null },
          args.confirmed === true,
          args.confirmToken,
          buildConfirmTargetKey('library_cover', assetRoot, hit.id),
        )
        if (!ucGuard.ok) {
          const statsPart = nextContent !== undefined
            ? `（${hit.lineCount} 行 → ${nextLineCount} 行，${beforeChars} 字 → ${afterChars} 字）`
            : `（名称：${hit.name} → ${nextTitle}）`
          const bypassPrefix = ucGuard.blockedBypass ? '【已拦截未授权直接落盘】' : ''
          return {
            ok: true,
            action,
            needsConfirmation: true,
            confirmToken: ucGuard.confirmToken,
            coverId: hit.id,
            title: nextTitle ?? hit.name,
            changed: willChange,
            preview: `${bypassPrefix}将修改全局封面库封面《${hit.name}》（${hit.id}）的${willChange.join('、')}${statsPart}。注意：将修改全局封面库，影响后续使用该封面的项目。`,
          }
        }

        try {
          const meta = updateCover(assetRoot, hit.id, {
            ...(nextTitle !== undefined ? { name: nextTitle } : {}),
            ...(nextContent !== undefined ? { md: nextContent } : {}),
          })
          try { deps.cloudDaemon?.notifyLocalAssetsWrite?.() } catch { /* ignore */ }
          deps.log?.('host tool library action', {
            action,
            coverId: meta.id,
            title: meta.name,
            changed: willChange,
          })
          return {
            ok: true,
            action,
            needsConfirmation: false,
            coverId: meta.id,
            title: meta.name,
            changed: willChange,
            preview: `已更新全局封面库封面《${meta.name}》（${hit.lineCount} 行 → ${meta.lineCount} 行）`,
            uiAction: {
              kind: 'open_manager',
              label: `在封面管理中查看「${meta.name}」`,
              manager: 'covers',
              coverId: meta.id,
            },
          }
        } catch (e) {
          return { ok: false, action, error: e instanceof Error ? e.message : String(e) }
        }
      }

      if (action === 'import_cover') {
        const resolved = resolveWhitelistedAttachment(deps, args.file, undefined, agentCwdOf(exec))
        if (!resolved.ok) return { ok: false, action, error: resolved.error }
        if (resolved.file.ext.toLowerCase().replace(/^\./, '') !== 'docx') {
          return { ok: false, action, error: `import_cover 仅支持 .docx Word 封面模板，当前文件为：${resolved.file.fileName}` }
        }
        if (resolved.file.bytes > COVER_IMPORT_MAX_BYTES) {
          return {
            ok: false,
            action,
            error: `Word 封面文件超过 20 MB 上限（当前 ${(resolved.file.bytes / (1024 * 1024)).toFixed(1)} MB）`,
          }
        }

        const rawTitle = typeof args.title === 'string' && args.title.trim() !== ''
          ? args.title.trim()
          : basename(resolved.file.fileName, extname(resolved.file.fileName))
        const name = safeDialogName(rawTitle).slice(0, 60).trim()
        if (name === '') return { ok: false, action, error: '无法推导有效的封面名称，请通过 title 参数指定' }

        ensureCoverLibrary(assetRoot)
        if (listCovers(assetRoot).some((c) => c.name === name)) {
          return { ok: false, action, error: `全局封面库已存在同名封面「${name}」，为避免覆盖请通过 title 参数更换名称` }
        }

        const tmpAssetsDir = mkdtempSync(join(tmpdir(), 'dsh-cover-import-'))
        try {
          const imported = await importCoverDocx({
            docxPath: resolved.file.abs,
            assetsDir: tmpAssetsDir,
          })
          const assetFilter = filterImportedCoverAssets(tmpAssetsDir)
          const allWarnings = [
            ...imported.warnings,
            ...assetFilter.rejected.map((f) => `已过滤不安全或不支持的图片资源：${f}`),
          ]
          const safeErr = validateCoverMarkdownSafe(imported.md)
          if (safeErr != null) return { ok: false, action, error: safeErr }
          if (parseCoverMd(imported.md).lines.length === 0) {
            return { ok: false, action, error: 'Word 封面未解析出任何有效封面块，请确认文件内容不为空' }
          }

          const summary = `识别段落 ${imported.stats.paragraphs}、空行 ${imported.stats.blanks}、表格 ${imported.stats.tables}、图片 ${assetFilter.kept.length}、分页 ${imported.stats.pagebreaks}、告警 ${allWarnings.length} 条`
          const icGuard = checkLibraryConfirmGuard(
            exec,
            action,
            { file: resolved.file.fileName, bytes: resolved.file.bytes, name },
            args.confirmed === true,
            args.confirmToken,
            buildConfirmTargetKey('library_cover_import', assetRoot, name),
          )
          if (!icGuard.ok) {
            const bypassPrefix = icGuard.blockedBypass ? '【已拦截未授权直接落盘】' : ''
            return {
              ok: true,
              action,
              needsConfirmation: true,
              confirmToken: icGuard.confirmToken,
              title: name,
              preview: `${bypassPrefix}将从 Word 文件「${resolved.file.fileName}」导入全局封面《${name}》（${summary}）。注意：将写入全局封面库，供后续所有项目选用。`,
            }
          }

          const meta = createCover(assetRoot, {
            name,
            md: imported.md,
            sourceName: resolved.file.fileName,
            seedAssetsDir: tmpAssetsDir,
          })
          try { deps.cloudDaemon?.notifyLocalAssetsWrite?.() } catch { /* ignore */ }
          deps.log?.('host tool library action', {
            action,
            coverId: meta.id,
            title: meta.name,
            sourceName: resolved.file.fileName,
            stats: imported.stats,
            keptAssets: assetFilter.kept.length,
            rejectedAssets: assetFilter.rejected.length,
          })
          return {
            ok: true,
            action,
            needsConfirmation: false,
            coverId: meta.id,
            title: meta.name,
            preview: `已从「${resolved.file.fileName}」导入全局封面《${meta.name}》（${summary}）`,
            uiAction: {
              kind: 'open_manager',
              label: `在封面管理中查看「${meta.name}」`,
              manager: 'covers',
              coverId: meta.id,
            },
          }
        } catch (e) {
          return { ok: false, action, error: e instanceof Error ? e.message : String(e) }
        } finally {
          try { rmSync(tmpAssetsDir, { recursive: true, force: true }) } catch { /* ignore */ }
        }
      }

      if (action === 'update_deliverable_template') {
        const ref = String(args.templateId ?? args.title ?? '').trim()
        if (ref === '') {
          return { ok: false, action, error: 'update_deliverable_template 需要提供 templateId（目标配套材料模板 ID 或精确名称）' }
        }
        const hit = resolveDeliverableTemplateEntry(assetRoot, ref)
        if (hit == null) {
          return { ok: false, action, error: `全局配套材料库中未找到模板：${ref}` }
        }
        const hasExplicitId = String(args.templateId ?? '').trim() !== ''
        const rawTitle = typeof args.title === 'string' && args.title.trim() !== '' ? args.title.trim() : undefined
        const nextTitle = rawTitle !== undefined && (hasExplicitId || rawTitle !== hit.name) ? rawTitle : undefined
        const nextPrompt = typeof args.prompt === 'string' ? args.prompt : undefined
        const nextContent = typeof args.content === 'string' ? args.content : undefined
        const nextAspect: PptAspectRatio | undefined = args.aspect !== undefined
          ? (isPptAspectRatio(args.aspect) ? args.aspect : undefined)
          : undefined
        if (args.aspect !== undefined && nextAspect === undefined) {
          return { ok: false, action, error: 'aspect 必须为 16:9、16:10 或 4:3' }
        }
        const nextThemeId: PptThemeId | undefined = args.themeId !== undefined
          ? (isPptThemeId(args.themeId) ? args.themeId : undefined)
          : undefined
        if (args.themeId !== undefined && nextThemeId === undefined) {
          return { ok: false, action, error: 'themeId 非法：' + String(args.themeId ?? '') }
        }
        if ((nextAspect !== undefined || nextThemeId !== undefined) && hit.kind !== 'ppt') {
          return { ok: false, action, error: '目标模板是 Word 文档模板，不支持修改 PPT 画面比例或主题' }
        }
        if (nextTitle === undefined && nextPrompt === undefined && nextContent === undefined && nextAspect === undefined && nextThemeId === undefined) {
          return { ok: false, action, error: 'update_deliverable_template 至少需要提供 title（改名）、prompt（简介）、content（模板正文）或 PPT 的 aspect/themeId 之一' }
        }
        if (nextTitle !== undefined) {
          if (nextTitle.length > 80) return { ok: false, action, error: '配套材料模板名称最长 80 个字' }
          if (nextTitle !== hit.name && listDeliverableTemplates(assetRoot).some((t) => t.id !== hit.id && t.name === nextTitle)) {
            return { ok: false, action, error: `全局配套材料库已存在同名模板：${nextTitle}` }
          }
        }
        if (nextContent !== undefined) {
          if (hit.kind === 'ppt') {
            return { ok: false, action, error: '目标模板是 PPT 配套材料模板，暂不支持通过 content 修改 Markdown 正文' }
          }
          if (nextContent.trim() === '') {
            return { ok: false, action, error: '配套材料模板正文不能为空' }
          }
          const bytes = Buffer.byteLength(nextContent, 'utf8')
          if (bytes > TEMPLATE_MAX_BYTES) {
            return { ok: false, action, error: `配套材料模板正文超长（${bytes} 字节，上限 ${TEMPLATE_MAX_BYTES} 字节）` }
          }
          const shrinkErr = checkLargeShrink(hit.template, nextContent, allowLargeShrink, '配套材料模板正文')
          if (shrinkErr != null) return { ok: false, action, error: shrinkErr }
          const precheck = inspectFixedTemplateSummary(nextContent, {})
          if (!precheck.ok) {
            return { ok: false, action, error: `配套材料模板语法错误：${precheck.error}` }
          }
        }
        const willChange = [
          ...(nextTitle !== undefined ? ['名称'] : []),
          ...(nextPrompt !== undefined ? ['简介'] : []),
          ...(nextContent !== undefined ? ['模板正文'] : []),
          ...(nextAspect !== undefined ? ['画面比例'] : []),
          ...(nextThemeId !== undefined ? ['主题'] : []),
        ]
        const udGuard = checkLibraryConfirmGuard(
          exec,
          action,
          { templateId: hit.id, nextTitle: nextTitle ?? null, nextPrompt: nextPrompt ?? null, nextContent: nextContent ?? null, nextAspect: nextAspect ?? null, nextThemeId: nextThemeId ?? null },
          args.confirmed === true,
          args.confirmToken,
          buildConfirmTargetKey('library_deliverable', assetRoot, hit.id),
        )
        if (!udGuard.ok) {
          const deltas: string[] = []
          if (nextTitle !== undefined && nextTitle !== hit.name) deltas.push(`名称 ${hit.name} → ${nextTitle}`)
          if (nextPrompt !== undefined) deltas.push('简介已更新')
          if (nextContent !== undefined) {
            deltas.push(`正文 ${hit.template.trim().length} → ${nextContent.trim().length} 字`)
          }
          if (nextAspect !== undefined) deltas.push(`比例 ${hit.deck?.aspect ?? hit.aspect ?? '16:9'} → ${nextAspect}`)
          if (nextThemeId !== undefined) deltas.push(`主题 ${hit.deck?.themeId ?? hit.themeId ?? 'gov-blue'} → ${nextThemeId}`)
          const deltaText = deltas.length > 0 ? `（${deltas.join('；')}）` : ''
          const bypassPrefix = udGuard.blockedBypass ? '【已拦截未授权直接落盘】' : ''
          return {
            ok: true,
            action,
            needsConfirmation: true,
            confirmToken: udGuard.confirmToken,
            templateId: hit.id,
            title: nextTitle ?? hit.name,
            changed: willChange,
            preview: `${bypassPrefix}将修改全局配套材料模板《${hit.name}》（${hit.id}）的${willChange.join('、')}${deltaText}。注意：将修改全局模板库，影响后续选用该模板的项目。`,
          }
        }
        try {
          const nextDeck = hit.kind === 'ppt' && (nextAspect !== undefined || nextThemeId !== undefined) && hit.deck != null
            ? normalizePptDeck({
              ...hit.deck,
              ...(nextAspect !== undefined ? { aspect: nextAspect } : {}),
              ...(nextThemeId !== undefined ? { themeId: nextThemeId } : {}),
            }, nextTitle ?? hit.name)
            : undefined
          const updated = updateDeliverableTemplate(assetRoot, hit.id, {
            ...(nextTitle !== undefined ? { name: nextTitle } : {}),
            ...(nextPrompt !== undefined ? { description: nextPrompt } : {}),
            ...(nextContent !== undefined ? { template: nextContent } : {}),
            ...(nextDeck !== undefined ? { deck: nextDeck } : {}),
          })
          try { deps.cloudDaemon?.notifyLocalAssetsWrite?.() } catch { /* ignore */ }
          deps.log?.('host tool library action', {
            action,
            templateId: updated.id,
            title: updated.name,
            changed: willChange,
          })
          return {
            ok: true,
            action,
            needsConfirmation: false,
            templateId: updated.id,
            title: updated.name,
            changed: willChange,
            preview: `已更新全局配套材料模板《${updated.name}》（${willChange.join('、')}）`,
            uiAction: {
              kind: 'open_manager',
              label: `在配套材料库中查看「${updated.name}」`,
              manager: 'deliverables',
              templateId: updated.id,
            },
          }
        } catch (e) {
          return { ok: false, action, error: e instanceof Error ? e.message : String(e) }
        }
      }

      // action === 'create_deliverable_template'
      const name = String(args.title ?? '').trim()
      if (name === '') return { ok: false, action, error: 'create_deliverable_template 需要提供非空的 title（模板名称）' }
      const tplKind = args.deliverableKind === 'ppt' ? 'ppt' : 'doc'
      const themeId: PptThemeId = isPptThemeId(args.themeId) ? args.themeId : 'gov-blue'
      const aspect: PptAspectRatio = isPptAspectRatio(args.aspect) ? args.aspect : '16:9'
      if (args.aspect !== undefined && !isPptAspectRatio(args.aspect)) {
        return { ok: false, action, error: 'aspect 必须为 16:9、16:10 或 4:3' }
      }
      const rawBody = String(args.content ?? '').trim()
      const desc = String(args.prompt ?? '').trim()
      const tplBody = rawBody !== '' ? rawBody : `# ${name}\n\n${desc !== '' ? desc + '\n' : ''}`
      const cdGuard = checkLibraryConfirmGuard(
        exec,
        action,
        tplKind === 'ppt' ? { name, kind: 'ppt', themeId, aspect, desc } : { name, kind: 'doc', tplBody, desc },
        args.confirmed === true,
        args.confirmToken,
        buildConfirmTargetKey('library_deliverable_create', assetRoot, name),
      )
      if (!cdGuard.ok) {
        const bypassPrefix = cdGuard.blockedBypass ? '【已拦截未授权直接落盘】' : ''
        return {
          ok: true,
          action,
          needsConfirmation: true,
          confirmToken: cdGuard.confirmToken,
          title: name,
          preview: tplKind === 'ppt'
            ? `${bypassPrefix}将在全局配套材料库中新建 PPT 汇报模板《${name}》（${aspect}，主题：${themeId}）`
            : `${bypassPrefix}将在全局配套材料库中新建模板《${name}》`,
        }
      }
      try {
        const entry = createDeliverableTemplate(assetRoot, tplKind === 'ppt'
          ? {
            kind: 'ppt',
            name,
            themeId,
            aspect,
            ...(desc !== '' ? { description: desc } : {}),
          }
          : {
            kind: 'doc',
            name,
            template: tplBody,
            ...(desc !== '' ? { description: desc } : {}),
          })
        try { deps.cloudDaemon?.notifyLocalAssetsWrite?.() } catch { /* ignore */ }
        deps.log?.('host tool library action', { action, templateId: entry.id, title: entry.name })
        return {
          ok: true,
          action,
          needsConfirmation: false,
          templateId: entry.id,
          title: entry.name,
          preview: `已在全局配套材料库中新建模板《${entry.name}》`,
          uiAction: {
            kind: 'open_manager',
            label: `在配套材料库中查看「${entry.name}」`,
            manager: 'deliverables',
            templateId: entry.id,
          },
        }
      } catch (e) {
        return { ok: false, action, error: e instanceof Error ? e.message : String(e) }
      }
    },
  })
}
