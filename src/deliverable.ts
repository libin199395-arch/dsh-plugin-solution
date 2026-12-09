/**
 * 配套材料管理（独立出稿节点）：
 *  - 支持 `doc: false` + `deliverable: true` 的独立配套材料节点（不并入主方案合稿）；
 *  - 默认「自由排版（沿用文档自身格式）」，绝不强套项目主格式，仅在用户主动选用格式库格式时作为缺省兜底；
 *  - 统一复合模板模型：固定排版段落、导入 Word 还原块、表单单值变量 `{{key}}`、动态表格 `{{table:key}}` 与 `{{ai:槽位名|写作指引}}` 块；
 *  - 唯一真源出稿：模板经变量/动态表格/AI 槽位替换后，统一复用 `parseCoverMd` + `renderCoverLines` 转为带完整显式属性的
 *    `OoxmlCoverLineSpec[]` 交给 `ooxml.buildDocx()` 导出 Word / PDF，确保可视化编辑与出稿 100% 所见即所得。
 */
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

import { outputAbs } from './artifact.js'
import { collectProjectFormCatalog, safeNamePart } from './cover.js'
import {
  parseCoverMd,
  renderCoverLines,
  resolveCoverTextStyle,
  type CoverBodyFallback,
  type CoverMdLine,
} from './covermd.js'
import type { DocFormatRecord } from './formatlib.js'
import { writeFileAtomic, writeFileSyncRetry } from './fsretry.js'
import { buildDocx, type OoxmlBuildOptions, type OoxmlCoverLineSpec, type OoxmlDocSpec } from './ooxml.js'
import {
  createDefaultPptDeck,
  normalizePptDeck,
  type PptDeck,
  type PptThemeId,
} from './pptschema.js'
import { preRasterizeSpecSvgs } from './svgraster.js'
import { exportDocxToPdf, type ExportPdfOpts, type ExportPdfResult, type PdfEngine } from './pdfexport.js'
import { parseTableMerges } from './tablemerge.js'
import type { Board, Unit } from './schema.js'
import type { SpawnFn } from './spawn.js'

export const DELIVERABLE_OUT_REL = '成果/配套材料'
export const DELIVERABLE_SRC_REL = '_源/配套材料'

export interface DeliverableAiSlot {
  key: string
  guide: string
  deps: string[]
  raw: string
}

export type DeliverableStarterKind = 'blank' | 'full-ai'

export const AI_SLOT_OUTPUT_SCHEMA = {
  type: 'object',
  properties: {
    text: {
      type: 'string',
      description: '最终可直接放入文档的正文 Markdown，不含任何思考过程、草稿或开场白',
    },
  },
  required: ['text'],
  additionalProperties: false,
} as const

export type DeliverableAiRunner = (req: {
  label: string
  prompt: string
  allowReadPaths?: string[]
  readOnly?: boolean
  timeoutMs?: number
  outputSchema?: Record<string, unknown>
}) => Promise<{ ok: boolean; structured?: unknown; text?: string; error?: string }>

export interface DeliverableGenerateResult {
  ok: boolean
  generatedKeys: string[]
  errors: Array<{ key: string; error: string }>
  rendered: DeliverableRenderResult
  aiSlotValues: Record<string, string>
}

export type DeliverableKind = 'doc' | 'ppt'

export interface DeliverableStoredState {
  kind?: DeliverableKind
  mode?: 'ai' | 'template'
  formatId?: string
  template?: string
  aiSlots?: Record<string, string>
  updatedAt?: string
}

export interface DeliverableItemView {
  id: string
  kind: DeliverableKind
  title: string
  status: string
  output: string
  deps: string[]
  deliverableMode: 'ai' | 'template'
  formatId: string
  formatName: string
  hasArtifact: boolean
  updatedAt: string
  template: string
  aiSlots: DeliverableAiSlot[]
  aiSlotValues: Record<string, string>
  /** 仅 kind === 'ppt' 时填充 */
  slideCount?: number
  themeId?: PptThemeId
}

export interface DeliverableRenderResult {
  md: string
  missingVars: string[]
  unfilledAiSlots: string[]
  warnings: string[]
}

export interface DeliverablePreviewResult {
  id: string
  title: string
  deliverableMode: 'ai' | 'template'
  formatId: string
  format: DocFormatRecord | null
  md: string
  lines: CoverMdLine[]
  aiSlots: DeliverableAiSlot[]
  aiSlotValues: Record<string, string>
  unfilledAiSlots: string[]
  warnings: string[]
}

export interface ExportDeliverablePdfOpts {
  spawn?: SpawnFn
  hostConvert?: ExportPdfOpts['hostConvert']
  cwd?: string
  log?: (msg: string) => void
  engines?: PdfEngine[]
  timeoutMs?: number
}

const AI_SLOT_RE = /\{\{\s*ai\s*:\s*((?:\\.|[^}])+?)\s*\}\}/g
const PREFIXED_AI_SLOT_LINE_RE = /^【(?:段落|文字|正文)((?:\|[^】]+)?)】\s*\{\{\s*ai\s*:\s*((?:\\.|[^}])+?)\s*\}\}\s*$/
const TABLE_TOKEN_LINE_RE = /^\{\{\s*table\s*:\s*([A-Za-z0-9_.\-\u4e00-\u9fff]+)\s*\}\}$/
const TABLE_MARKER_LINE_RE = /^【(?:动态表格|表单表格)((?:\|[^】]*)?)】\s*([A-Za-z0-9_.\-\u4e00-\u9fff]+)\s*$/
const VAR_RE = /\{\{\s*([A-Za-z0-9_.\-\u4e00-\u9fff]+)(?:\|([^}]*))?\s*\}\}/g
const IMPORTED_ASSET_LINE_RE = /^([【〖](?:封面图片|封面背景|背景图片|封面水印|封面页眉图片|页眉图片|封面页脚图片|页脚图片)(?:[|｜][^【】〖〗]*)?[】〗]\s*)assets\//gm

/** 配套材料导出成品目录（绝对路径） */
export function deliverableOutDir(project: string): string {
  return join(project, '成果', '配套材料')
}

/** 配套材料导入图片落盘目录（绝对路径） */
export function deliverableAssetsDir(project: string, unitId: string): string {
  return join(project, '_源', '配套材料', 'assets', safeNamePart(unitId))
}

/** 配套材料导入图片在模板中的项目相对路径前缀 */
export function deliverableAssetsRelPrefix(unitId: string): string {
  return '_源/配套材料/assets/' + safeNamePart(unitId)
}

/** 将 importCoverDocx 产出的 `assets/imgN.ext` 路径重写为项目相对路径 `_源/配套材料/assets/<id>/imgN.ext` */
export function rewriteImportedAssetPaths(md: string, unitId: string): string {
  const prefix = deliverableAssetsRelPrefix(unitId)
  return String(md ?? '').replace(IMPORTED_ASSET_LINE_RE, `$1${prefix}/`)
}

/** 解析配套材料图片路径为项目内绝对路径（支持 `_源/配套材料/assets/<id>/...` 及 `assets/...` 兜底） */
export function resolveDeliverableImageAbs(projectRoot: string, unitId: string, rawPath: string): string {
  const norm = String(rawPath ?? '').trim().replace(/\\/g, '/')
  if (norm === '') return ''
  const direct = outputAbs(projectRoot, norm)
  if (direct !== '' && existsSync(direct)) return direct
  const relCandidate = norm.startsWith('assets/')
    ? deliverableAssetsRelPrefix(unitId) + '/' + norm.slice('assets/'.length)
    : (!norm.includes('/') ? deliverableAssetsRelPrefix(unitId) + '/' + norm : '')
  if (relCandidate !== '') {
    const fallback = outputAbs(projectRoot, relCandidate)
    if (fallback !== '' && existsSync(fallback)) return fallback
  }
  return ''
}

function splitUnescapedPipe(input: string): string[] {
  const out: string[] = []
  let buf = ''
  for (let i = 0; i < input.length; i += 1) {
    if (input[i] === '\\' && i + 1 < input.length && (input[i + 1] === '|' || input[i + 1] === '}')) {
      buf += input[i + 1]
      i += 1
      continue
    }
    if (input[i] === '|') {
      out.push(buf)
      buf = ''
      continue
    }
    buf += input[i]
  }
  out.push(buf)
  return out
}

function unescapeAiField(raw: string): string {
  return raw.trim().replace(/\\n/g, '\n').replace(/\\\|/g, '|').replace(/\\\}/g, '}')
}

function escapeAiField(raw: string): string {
  return raw.replace(/\r\n?/g, '\n').trim().replace(/\|/g, '\\|').replace(/\}/g, '\\}').replace(/\n/g, '\\n')
}

function parseAiSlotBody(rawBody: string): { key: string; guide: string; deps: string[] } | null {
  const parts = splitUnescapedPipe(rawBody)
  const key = unescapeAiField(parts[0] ?? '')
  if (key === '') return null
  const deps: string[] = []
  const guideParts: string[] = []
  for (let i = 1; i < parts.length; i += 1) {
    const seg = parts[i].trim()
    const dm = /^deps\s*=\s*(.*)$/i.exec(seg)
    if (dm != null) {
      for (const item of dm[1].split(/[,，]/)) {
        const id = item.trim()
        if (id !== '' && !deps.includes(id)) deps.push(id)
      }
      continue
    }
    if (seg !== '') guideParts.push(unescapeAiField(seg))
  }
  return { key, guide: guideParts.join(' | '), deps }
}

/** 构造起步模板（空白文档 / AI 全文生成；不硬塞 `# ` 标题以免触发“第1章”编号） */
export function buildStarterTemplate(
  title: string,
  starter: DeliverableStarterKind = 'blank',
  opts: { prompt?: string; deps?: string[] } = {},
): string {
  const cleanTitle = title.trim() || '配套材料'
  if (starter === 'full-ai') {
    const prompt = (opts.prompt ?? '').trim() || `请结合项目资料与依赖章节，撰写完整的「${cleanTitle}」正文内容。`
    const deps = (opts.deps ?? []).map((d) => d.trim()).filter((d) => d !== '')
    const segs = ['全文正文', escapeAiField(prompt)]
    if (deps.length > 0) segs.push('deps=' + deps.join(','))
    return `【段落|字号=16pt|加粗|居中】{{project.name}} ${cleanTitle}\n\n{{ai: ${segs.join(' | ')}}}`
  }
  return `【段落|字号=16pt|加粗|居中】{{project.name}} ${cleanTitle}\n\n【段落】请在此编辑内容，或点击下方工具条插入表单变量、表格与 AI 块。`
}

/** 配套材料状态存储路径 */
export function deliverableStatePath(project: string, unitId: string): string {
  return join(project, '.plan-board', 'deliverables', safeNamePart(unitId) + '.json')
}

export function readDeliverableState(project: string, unitId: string): DeliverableStoredState {
  const file = deliverableStatePath(project, unitId)
  if (!existsSync(file)) return {}
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) as DeliverableStoredState
    return raw != null && typeof raw === 'object' ? raw : {}
  } catch {
    return {}
  }
}

export function writeDeliverableState(project: string, unitId: string, state: DeliverableStoredState): void {
  const file = deliverableStatePath(project, unitId)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSyncRetry(file, JSON.stringify({ ...state, updatedAt: new Date().toISOString() }, null, 2))
}

/** PPT 交付物数据目录（`<project>/_源/配套材料/<id>/`） */
export function pptDeckDir(project: string, unitId: string): string {
  return join(project, '_源', '配套材料', safeNamePart(unitId))
}

/** PPT 交付物 `deck.json` 绝对路径 */
export function pptDeckPath(project: string, unitId: string): string {
  return join(pptDeckDir(project, unitId), 'deck.json')
}

/** 判定配套材料节点的交付物类型（缺省 `'doc'`，100% 兼容既有 Word 配套材料） */
export function deliverableKindOf(
  project: string,
  unit: Pick<Unit, 'id' | 'deliverableKind'>,
  state?: DeliverableStoredState,
): DeliverableKind {
  if (state?.kind === 'ppt' || unit.deliverableKind === 'ppt') return 'ppt'
  if (existsSync(pptDeckPath(project, unit.id))) return 'ppt'
  return 'doc'
}

/** 读取并规范化 PPT `deck.json`（文件不存在或损坏时安全回落默认骨架） */
export function readPptDeck(project: string, unitId: string, fallbackTitle = '项目汇报材料'): PptDeck {
  const file = pptDeckPath(project, unitId)
  if (!existsSync(file)) return createDefaultPptDeck(fallbackTitle)
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) as unknown
    return normalizePptDeck(raw, fallbackTitle)
  } catch {
    return createDefaultPptDeck(fallbackTitle)
  }
}

/** 原子写盘 PPT `deck.json`（使用 `writeFileAtomic` 防并发/异常写坏） */
export function writePptDeck(project: string, unitId: string, deck: PptDeck): PptDeck {
  const normalized = normalizePptDeck(
    { ...deck, updatedAt: new Date().toISOString() },
    deck.title || '项目汇报材料',
  )
  const file = pptDeckPath(project, unitId)
  mkdirSync(dirname(file), { recursive: true })
  writeFileAtomic(file, JSON.stringify(normalized, null, 2), 'utf8')
  return normalized
}

const PPT_UNIT_ALIAS_KEYWORDS = ['建设单位', '项目建设单位', '业主单位', '实施单位', '申报单位'] as const
const PPT_UNIT_ALIAS_EXCLUDE_RE = /(?:联系人|负责人|电话|手机|座机|传真|邮箱|地址|邮编|账号|税号|代码|日期|时间|简介|说明|意见)/
const PPT_PROJECT_NAME_ALIAS_KEYWORDS = ['项目名称', '工程名称', '建设项目名称', '方案名称', '项目全称'] as const
const PPT_PROJECT_NAME_EXCLUDE_RE = /(?:编号|代码|地点|地址|投资|资金|周期|工期|日期|时间|简介|说明)/

function pickAliasFormValue(
  vars: Readonly<Record<string, string>>,
  keywords: readonly string[],
  excludeRe: RegExp,
): string {
  const entries = Object.entries(vars)
    .map(([k, v]) => [k.trim(), String(v ?? '').trim()] as const)
    .filter(([k, v]) => k !== '' && v !== '')
  for (const kw of keywords) {
    const exact = entries.find(([k]) => k === kw)
    if (exact != null) return exact[1]
    const fuzzy = entries.find(([k]) => k.includes(kw) && !excludeRe.test(k))
    if (fuzzy != null) return fuzzy[1]
  }
  return ''
}

/** 为高频 PPT 封面变量补齐常见表单字段别名兜底（不覆盖已直接存在的非空目标字段） */
export function applyPptCoverVarAliases(vars: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = { ...vars }
  if ((out['建设单位'] ?? '').trim() === '') {
    const unitVal = pickAliasFormValue(out, PPT_UNIT_ALIAS_KEYWORDS, PPT_UNIT_ALIAS_EXCLUDE_RE)
    if (unitVal !== '') out['建设单位'] = unitVal
  }
  if ((out['项目名称'] ?? '').trim() === '') {
    const nameVal = pickAliasFormValue(out, PPT_PROJECT_NAME_ALIAS_KEYWORDS, PPT_PROJECT_NAME_EXCLUDE_RE)
    if (nameVal !== '') out['项目名称'] = nameVal
  }
  return out
}

/** 汇总项目表单变量（同时暴露中文标签名与字段 key，供 PPT 封面/过渡/结束页 0 Token 自动替换） */
export function collectPptFormVars(project: string, board?: Board): Record<string, string> {
  const catalog = collectProjectFormCatalog(project || undefined)
  const rawVars: Record<string, string> = {}
  for (const f of catalog.fields) {
    const val = String(f.value ?? '').trim()
    if (val === '') continue
    if (f.key.trim() !== '') rawVars[f.key.trim()] = val
    if (f.label.trim() !== '' && rawVars[f.label.trim()] == null) rawVars[f.label.trim()] = val
  }
  const vars = applyPptCoverVarAliases(rawVars)
  const planName = (board?.plan?.name ?? '').trim()
  if (planName !== '') {
    if (!vars['项目名称']) vars['项目名称'] = planName
    if (!vars['project.name']) vars['project.name'] = planName
  }
  if (!vars['编制日期']) {
    const now = new Date()
    vars['编制日期'] = `${now.getFullYear()}年${String(now.getMonth() + 1).padStart(2, '0')}月`
  }
  return vars
}

/** 提取模板中全部 `{{ai:槽位名|写作指引|deps=...}}` 槽位（去重保序） */
export function extractAiSlots(template: string): DeliverableAiSlot[] {
  const out: DeliverableAiSlot[] = []
  const seen = new Set<string>()
  const text = String(template ?? '')
  AI_SLOT_RE.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = AI_SLOT_RE.exec(text)) != null) {
    const parsed = parseAiSlotBody(m[1])
    if (parsed == null || seen.has(parsed.key)) continue
    seen.add(parsed.key)
    out.push({ key: parsed.key, guide: parsed.guide, deps: parsed.deps, raw: m[0] })
  }
  return out
}

function isMarkdownTableSepLine(line: string): boolean {
  const t = line.trim()
  if (!t.includes('|') || !t.includes('-')) return false
  const inner = t.replace(/^\|/, '').replace(/\|$/, '')
  const cells = inner.split('|').map((c) => c.trim())
  return cells.length > 0 && cells.every((c) => /^:?-{2,}:?$/.test(c))
}

/** 将 `【段落|...】` 显式排版前缀逐段继承到 AI 生成的多段普通正文（跳过标题/表格/显式标记/图片/题注/空行） */
function applyParaPrefixToAiContent(content: string, prefixMods: string): string {
  if (prefixMods === '') return content
  const lines = content.replace(/\r\n?/g, '\n').split('\n')
  const out: string[] = []
  let inTable = false
  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i]
    const t = raw.trim()
    if (t === '') {
      inTable = false
      out.push('')
      continue
    }
    if (inTable) {
      if (t.includes('|') && !t.startsWith('【')) {
        out.push(raw)
        continue
      }
      inTable = false
    }
    if (t.includes('|') && !t.startsWith('【') && i + 1 < lines.length && isMarkdownTableSepLine(lines[i + 1])) {
      inTable = true
      out.push(raw)
      continue
    }
    if (
      /^#{1,6}\s+/.test(t) ||
      /^【[^】]+】/.test(t) ||
      /^[〖【](图|表)[〗】]/.test(t) ||
      /^!\[[^\]]*\]\([^)]+\)$/.test(t) ||
      /^(?:[-*_]\s*){3,}$/.test(t)
    ) {
      out.push(raw)
      continue
    }
    out.push(`【段落${prefixMods}】${raw}`)
  }
  return out.join('\n')
}

/** 渲染复合模板：展开动态表格、填充 `{{ai:...}}` 槽位、替换单值表单变量 */
export function renderDeliverableTemplate(
  project: string,
  template: string,
  aiSlotValues: Record<string, string> = {},
  opts: { preview?: boolean } = {},
): DeliverableRenderResult {
  const preview = opts.preview === true
  const catalog = collectProjectFormCatalog(project || undefined)
  const varMap = new Map<string, string>()
  for (const f of catalog.fields) {
    if (f.value !== '') varMap.set(f.key, f.value)
  }
  const missingVars: string[] = []
  const unfilledAiSlots: string[] = []
  const warnings: string[] = []

  // 1. 展开独立行的动态表格占位（保留【动态表格|样式】修饰到【封面表格|样式】）
  const rawLines = String(template ?? '').replace(/\r\n?/g, '\n').split('\n')
  const expandedLines: string[] = []
  for (const line of rawLines) {
    const trimmed = line.trim()
    const m1 = TABLE_TOKEN_LINE_RE.exec(trimmed)
    const m2 = m1 == null ? TABLE_MARKER_LINE_RE.exec(trimmed) : null
    const tblKey = m1?.[1] ?? m2?.[2]
    const tblMods = m2?.[1] ?? ''
    if (tblKey != null) {
      const tbl = catalog.tables.find((t) => t.key === tblKey)
      if (tbl == null || tbl.columns.length === 0) {
        if (preview) {
          if (tblMods !== '') expandedLines.push(`【封面表格${tblMods}】`)
          expandedLines.push(`| ${tblKey} | 状态 |`)
          expandedLines.push('| :-- | :-- |')
          expandedLines.push('| （暂无表单表格数据） | 请先在对应表单节点填写 |')
        } else {
          warnings.push(`动态表单表格 {{table:${tblKey}}} 暂无数据，已跳过`)
        }
      } else {
        if (tblMods !== '') expandedLines.push(`【封面表格${tblMods}】`)
        const hdr = '| ' + tbl.columns.map((c) => c.label.replace(/\|/g, '\\|')).join(' | ') + ' |'
        const sep = '| ' + tbl.columns.map(() => ':--').join(' | ') + ' |'
        expandedLines.push(hdr, sep)
        if (tbl.rows.length === 0) {
          expandedLines.push('| ' + tbl.columns.map((_, i) => (i === 0 ? '（暂无行数据）' : '')).join(' | ') + ' |')
        } else {
          for (const row of tbl.rows) {
            const cells = tbl.columns.map((c) => String(row[c.key] ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, '<br>'))
            expandedLines.push('| ' + cells.join(' | ') + ' |')
          }
        }
      }
      continue
    }
    expandedLines.push(line)
  }

  // 2a. 替换带显式排版前缀的独立 AI 生成块行 `【段落|...】{{ai:...}}`（多段正文逐段继承显式属性）
  const aiExpandedLines: string[] = []
  for (const line of expandedLines) {
    const pm = PREFIXED_AI_SLOT_LINE_RE.exec(line.trim())
    if (pm != null) {
      const prefixMods = pm[1] ?? ''
      const parsed = parseAiSlotBody(pm[2])
      if (parsed != null) {
        const { key, guide } = parsed
        const val = (aiSlotValues[key] ?? '').trim()
        if (val !== '') {
          aiExpandedLines.push(applyParaPrefixToAiContent(val, prefixMods))
        } else {
          if (!unfilledAiSlots.includes(key)) unfilledAiSlots.push(key)
          if (preview) {
            aiExpandedLines.push(`【段落${prefixMods}】〔待填充 AI 槽位：${key}${guide !== '' ? ' · ' + guide : ''}〕`)
          } else {
            warnings.push(`AI 槽位 {{ai:${key}}} 尚未生成内容`)
          }
        }
        continue
      }
    }
    aiExpandedLines.push(line)
  }

  let md = aiExpandedLines.join('\n')

  // 2b. 替换无前缀或行内 {{ai:slot|guide|deps=...}} 槽位
  AI_SLOT_RE.lastIndex = 0
  md = md.replace(AI_SLOT_RE, (full, rawBody: string) => {
    const parsed = parseAiSlotBody(rawBody)
    if (parsed == null) return full
    const { key, guide } = parsed
    const val = (aiSlotValues[key] ?? '').trim()
    if (val !== '') return val
    if (!unfilledAiSlots.includes(key)) unfilledAiSlots.push(key)
    if (preview) {
      return `〔待填充 AI 槽位：${key}${guide !== '' ? ' · ' + guide : ''}〕`
    }
    warnings.push(`AI 槽位 {{ai:${key}}} 尚未生成内容`)
    return ''
  })

  // 3. 替换单值表单变量 {{key}} / {{key|fallback}}
  VAR_RE.lastIndex = 0
  md = md.replace(VAR_RE, (_full, rawKey: string, fallback?: string) => {
    const key = rawKey.trim()
    if (key.startsWith('ai:') || key.startsWith('table:')) return _full
    const hit = varMap.get(key)
    if (hit != null && hit.trim() !== '') return hit
    if (fallback != null && fallback.trim() !== '') return fallback.trim()
    if (!missingVars.includes(key)) missingVars.push(key)
    return preview ? `〔未填：${key}〕` : ''
  })

  return { md, missingVars, unfilledAiSlots, warnings }
}

/** 判断节点是否为独立配套材料（自身或任一祖先模块标了 deliverable: true） */
export function isDeliverableUnit(board: Board, unit: Unit): boolean {
  if (unit.type !== 'task') return false
  if (unit.deliverable === true) return true
  const byId = new Map(board.nodes.map((n) => [n.id, n]))
  let cur = unit.parent ?? null
  const seen = new Set<string>()
  while (cur != null && !seen.has(cur)) {
    seen.add(cur)
    const p = byId.get(cur)
    if (p == null) break
    if (p.deliverable === true) return true
    cur = p.parent ?? null
  }
  return false
}

/**
 * 配套材料固定走纯自由排版（与主方案 `docFormat` 彻底解耦）：
 * 始终返回 `null`，旧项目数据若残留 `formatId` 静默兼容忽略，不报错。
 */
export function resolveDeliverableFormat(_assetRoot: string, _formatId?: string): DocFormatRecord | null {
  return null
}

/** 读取节点当前有效 Markdown 文本（统一复合模板优先渲染；无模板时兼容读取已有产物文件） */
export function readDeliverableMarkdown(project: string, unit: Unit, opts: { preview?: boolean } = {}): {
  md: string
  mode: 'ai' | 'template'
  template: string
  aiSlots: DeliverableAiSlot[]
  aiSlotValues: Record<string, string>
  unfilledAiSlots: string[]
  warnings: string[]
} {
  const st = readDeliverableState(project, unit.id)
  const template = st.template ?? unit.deliverableTemplate ?? ''
  const mode: 'ai' | 'template' = template.trim() !== '' ? 'template' : (st.mode ?? unit.deliverableMode ?? 'template')
  const aiSlotValues = st.aiSlots ?? {}
  const aiSlots = extractAiSlots(template)
  if (template.trim() !== '') {
    const rendered = renderDeliverableTemplate(project, template, aiSlotValues, opts)
    return {
      md: rendered.md,
      mode: 'template',
      template,
      aiSlots,
      aiSlotValues,
      unfilledAiSlots: rendered.unfilledAiSlots,
      warnings: rendered.warnings,
    }
  }
  const abs = unit.output != null && unit.output !== '' ? outputAbs(project, unit.output) : ''
  const md = abs !== '' && existsSync(abs) ? readFileSync(abs, 'utf8').replace(/^\uFEFF/, '') : ''
  return { md, mode, template, aiSlots, aiSlotValues, unfilledAiSlots: [], warnings: [] }
}

function stripMarkdownCodeFence(raw: string): string {
  const withoutThink = raw.replace(/<think>[\s\S]*?<\/think>/gi, '').trim()
  const m = /^```(?:[a-zA-Z0-9_-]+)?\s*\r?\n([\s\S]*?)\r?\n```\s*$/i.exec(withoutThink)
  return m != null ? m[1].trim() : withoutThink
}

/** 为单个 AI 生成块组装写作提示词与可读取路径（融合项目表单字段 + 块级/节点级依赖章节正文） */
export function buildAiSlotPrompt(
  board: Board,
  project: string,
  unit: Unit,
  slot: DeliverableAiSlot,
): { prompt: string; allowReadPaths: string[] } {
  const catalog = collectProjectFormCatalog(project || undefined)
  const filledFields = catalog.fields.filter((f) => f.value.trim() !== '').slice(0, 40)
  const depIds = slot.deps.length > 0 ? slot.deps : (Array.isArray(unit.deps) ? unit.deps : [])
  const byId = new Map(board.nodes.map((n) => [n.id, n]))
  const allowReadPaths: string[] = []
  const depSections: string[] = []
  let totalDepChars = 0
  const MAX_TOTAL_DEP_CHARS = 36000
  const MAX_ONE_DEP_CHARS = 12000

  for (const depId of depIds) {
    const depUnit = byId.get(depId)
    if (depUnit == null || !depUnit.output) continue
    const abs = outputAbs(project, depUnit.output)
    if (abs === '' || !existsSync(abs)) continue
    allowReadPaths.push(abs)
    if (totalDepChars >= MAX_TOTAL_DEP_CHARS) continue
    try {
      const content = readFileSync(abs, 'utf8').replace(/^\uFEFF/, '').trim()
      if (content === '') continue
      const remain = Math.min(MAX_ONE_DEP_CHARS, MAX_TOTAL_DEP_CHARS - totalDepChars)
      const snippet = content.length > remain ? content.slice(0, remain) + '\n…（后略）' : content
      totalDepChars += snippet.length
      depSections.push(`### 参考章节：${depUnit.title}（${depUnit.id}）\n${snippet}`)
    } catch { /* ignore */ }
  }

  const lines: string[] = [
    `你正在撰写配套材料《${unit.title}》中的 AI 生成块「${slot.key}」。`,
    board.plan?.name ? `所属项目：${board.plan.name}` : '',
    '',
    '## 本块写作要求',
    slot.guide.trim() !== '' ? slot.guide.trim() : `请围绕「${slot.key}」撰写专业、精炼、数据准确的配套材料正文。`,
  ].filter((x, idx) => idx < 2 ? x !== '' : true)

  if (filledFields.length > 0) {
    lines.push('', '## 项目表单关键信息')
    for (const f of filledFields) {
      lines.push(`- ${f.label}（${f.key}）：${f.value}`)
    }
  }

  if (depSections.length > 0) {
    lines.push('', '## 参考依赖章节正文', ...depSections)
  }

  lines.push(
    '',
    '## 输出规范',
    '- 直接输出该块的正文 Markdown 内容，不要包含多余的开场白、解释语或外层 ```markdown 代码块。',
    '- 若引用数据，必须与上方项目表单信息或参考章节保持严格一致，不得编造数据。',
  )

  return { prompt: lines.join('\n'), allowReadPaths }
}

/** 按块执行复合模板混合出稿：固定内容原样保留、表单字段/表格实时取数、AI 生成块自动生成并回填落盘 */
export async function generateDeliverableAiSlots(
  board: Board,
  project: string,
  unit: Unit,
  runner: DeliverableAiRunner,
  opts: { slotKey?: string } = {},
): Promise<DeliverableGenerateResult> {
  const st = readDeliverableState(project, unit.id)
  const template = st.template ?? unit.deliverableTemplate ?? ''
  const allSlots = extractAiSlots(template)
  const targetKey = (opts.slotKey ?? '').trim()
  const targetSlots = targetKey !== ''
    ? allSlots.filter((s) => s.key === targetKey)
    : allSlots

  const nextAiSlots: Record<string, string> = { ...(st.aiSlots ?? {}) }
  const generatedKeys: string[] = []
  const errors: Array<{ key: string; error: string }> = []

  for (const slot of targetSlots) {
    const built = buildAiSlotPrompt(board, project, unit, slot)
    try {
      const res = await runner({
        label: `deliv-${unit.id}-${slot.key}`,
        prompt: built.prompt,
        allowReadPaths: built.allowReadPaths,
        readOnly: true,
        outputSchema: AI_SLOT_OUTPUT_SCHEMA as unknown as Record<string, unknown>,
      })
      const structuredText = res.structured != null
        && typeof res.structured === 'object'
        && !Array.isArray(res.structured)
        && typeof (res.structured as Record<string, unknown>).text === 'string'
        ? String((res.structured as Record<string, unknown>).text)
        : ''
      const rawOutput = structuredText.trim() !== '' ? structuredText : (typeof res.text === 'string' ? res.text : '')
      const cleaned = stripMarkdownCodeFence(rawOutput)
      if (res.ok && cleaned !== '') {
        nextAiSlots[slot.key] = cleaned
        generatedKeys.push(slot.key)
      } else {
        errors.push({ key: slot.key, error: res.error || 'AI 未返回有效正文' })
      }
    } catch (e) {
      errors.push({ key: slot.key, error: e instanceof Error ? e.message : String(e) })
    }
  }

  writeDeliverableState(project, unit.id, {
    ...st,
    mode: 'template',
    template,
    aiSlots: nextAiSlots,
  })

  const rendered = renderDeliverableTemplate(project, template, nextAiSlots, { preview: false })
  if (unit.output != null && unit.output !== '') {
    const abs = outputAbs(project, unit.output)
    if (abs !== '') {
      mkdirSync(dirname(abs), { recursive: true })
      writeFileSyncRetry(abs, rendered.md)
    }
  }

  return {
    ok: errors.length === 0,
    generatedKeys,
    errors,
    rendered,
    aiSlotValues: nextAiSlots,
  }
}

/** 列出项目全部配套材料（独立出稿节点） */
export function listDeliverables(board: Board, project: string, _assetRoot: string): DeliverableItemView[] {
  const out: DeliverableItemView[] = []
  for (const unit of board.nodes) {
    if (!isDeliverableUnit(board, unit)) continue
    const st = readDeliverableState(project, unit.id)
    const kind = deliverableKindOf(project, unit, st)
    if (kind === 'ppt') {
      const deckFile = pptDeckPath(project, unit.id)
      const hasDeck = existsSync(deckFile)
      const deck = hasDeck ? readPptDeck(project, unit.id, unit.title) : null
      let updatedAt = deck?.updatedAt ?? st.updatedAt ?? ''
      if (updatedAt === '' && hasDeck) {
        try { updatedAt = statSync(deckFile).mtime.toISOString() } catch { /* ignore */ }
      }
      out.push({
        id: unit.id,
        kind: 'ppt',
        title: unit.title,
        status: unit.status,
        output: unit.output ?? (DELIVERABLE_SRC_REL + '/' + safeNamePart(unit.id) + '/deck.json'),
        deps: Array.isArray(unit.deps) ? [...unit.deps] : [],
        deliverableMode: 'template',
        formatId: '',
        formatName: '16:9 演示文稿',
        hasArtifact: hasDeck,
        updatedAt,
        template: '',
        aiSlots: [],
        aiSlotValues: {},
        slideCount: deck?.slides.length ?? 0,
        themeId: deck?.themeId ?? 'gov-blue',
      })
      continue
    }
    const template = st.template ?? unit.deliverableTemplate ?? ''
    const mode: 'ai' | 'template' = template.trim() !== '' ? 'template' : (st.mode ?? unit.deliverableMode ?? 'template')
    const abs = unit.output != null && unit.output !== '' ? outputAbs(project, unit.output) : ''
    const hasFile = abs !== '' && existsSync(abs)
    const hasArtifact = template.trim() !== '' || hasFile
    let updatedAt = st.updatedAt ?? ''
    if (updatedAt === '' && hasFile) {
      try { updatedAt = statSync(abs).mtime.toISOString() } catch { /* ignore */ }
    }
    out.push({
      id: unit.id,
      kind: 'doc',
      title: unit.title,
      status: unit.status,
      output: unit.output ?? '',
      deps: Array.isArray(unit.deps) ? [...unit.deps] : [],
      deliverableMode: mode,
      formatId: '',
      formatName: '自由排版',
      hasArtifact,
      updatedAt,
      template,
      aiSlots: extractAiSlots(template),
      aiSlotValues: st.aiSlots ?? {},
    })
  }
  return out
}

/**
 * 将配套材料已替换变量的 Markdown 经唯一真源 `parseCoverMd` + `renderCoverLines` 解析为带完整显式属性的块列表：
 * 完整保留 `【段落|字体=...|字号=...|加粗|居中|段前=...|段后=...|行距=...】`、`【封面空行】`、`【封面分页】`、
 * `【页面方向】`、`【封面表格|无边框】`、合并单元格、图片、标题与图表注。
 */
export function parseDeliverableLines(
  md: string,
  opts: { vars?: Record<string, unknown>; preview?: boolean } = {},
): { lines: CoverMdLine[]; warnings: string[] } {
  const normalized = String(md ?? '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => {
      const t = line.trim()
      const im = /^!\[([^\]]*)\]\(([^)]+)\)$/.exec(t)
      if (im != null) return '【封面图片】' + im[2].trim()
      const cm = /^[〖【](图|表)[〗】](.+?)(?:[〖【]\/\1[〗】])?$/.exec(t)
      if (cm != null) return (cm[1] === '图' ? '【图注】' : '【表注】') + cm[2].trim()
      return line
    })
    .join('\n')

  const parsed = parseCoverMd(normalized)
  const rendered = renderCoverLines(parsed.lines, {
    vars: opts.vars ?? {},
    preview: opts.preview === true,
  })
  return {
    lines: rendered.lines,
    warnings: [...parsed.warnings, ...rendered.warnings],
  }
}

function projectVarsMap(project: string): Record<string, unknown> {
  const catalog = collectProjectFormCatalog(project || undefined)
  const vars: Record<string, unknown> = {}
  for (const f of catalog.fields) {
    if (f.value !== '') vars[f.key] = f.value
  }
  return vars
}

/** 生成独立配套材料预览数据（带完整显式属性块与可选兜底格式） */
export function buildDeliverablePreview(board: Board, project: string, _assetRoot: string, unitId: string): DeliverablePreviewResult {
  const unit = board.nodes.find((n) => n.id === unitId)
  if (unit == null) throw new Error('找不到节点：' + unitId)
  const loaded = readDeliverableMarkdown(project, unit, { preview: true })
  const parsed = parseDeliverableLines(loaded.md, { vars: projectVarsMap(project), preview: true })
  return {
    id: unit.id,
    title: unit.title,
    deliverableMode: loaded.mode,
    formatId: '',
    format: null,
    md: loaded.md,
    lines: parsed.lines,
    aiSlots: loaded.aiSlots,
    aiSlotValues: loaded.aiSlotValues,
    unfilledAiSlots: loaded.unfilledAiSlots,
    warnings: [...loaded.warnings, ...parsed.warnings],
  }
}

function toCoverAlignFallback(a: string | undefined): CoverBodyFallback['align'] {
  if (a === 'both' || a === 'justify') return 'left'
  if (a === 'center' || a === 'right' || a === 'left') return a
  return undefined
}

/** 将 `CoverMdLine[]` 转为带完整显式属性的 `OoxmlCoverLineSpec[]` 供 `ooxml.buildDocx()` 唯一真源出稿 */
export function coverLinesToOoxml(
  lines: CoverMdLine[],
  format: DocFormatRecord | null,
  projectRoot: string,
  unitId: string,
): OoxmlCoverLineSpec[] {
  const bodyFb: CoverBodyFallback = format != null
    ? {
      font: format.body.font,
      westFont: format.body.westFont,
      size: format.body.size,
      align: toCoverAlignFallback(format.body.align),
      lineSpacing: format.body.lineSpacing ?? 1.5,
      spaceBefore: format.body.spaceBefore ?? 0,
      spaceAfter: format.body.spaceAfter ?? 0,
      firstLineIndent: format.body.firstLineIndent ?? 0,
    }
    : {
      font: '仿宋',
      westFont: 'Times New Roman',
      size: 12,
      align: 'left',
      lineSpacing: 1.5,
      spaceBefore: 0,
      spaceAfter: 0,
      firstLineIndent: 0,
    }

  const out: OoxmlCoverLineSpec[] = []
  for (const line of lines) {
    if (line.kind === 'blank') {
      out.push({
        text: '',
        blank: true,
        font: line.font ?? bodyFb.font,
        westFont: line.westFont ?? bodyFb.westFont,
        size: line.size ?? bodyFb.size,
        ...(line.spaceBefore != null ? { spaceBefore: line.spaceBefore } : {}),
        ...(line.spaceAfter != null ? { spaceAfter: line.spaceAfter } : {}),
        lineSpacing: line.lineSpacing ?? bodyFb.lineSpacing ?? 1.5,
      })
      continue
    }

    if (line.kind === 'orientation') {
      if (line.orientation != null) out.push({ text: '', orientation: line.orientation })
      continue
    }

    if (line.kind === 'section') {
      if (line.margins != null) out.push({ text: '', margins: line.margins })
      continue
    }

    if (line.kind === 'pagebreak') {
      out.push({
        text: '',
        pageBreakBefore: true,
        ...(line.orientation != null ? { orientation: line.orientation } : {}),
      })
      continue
    }

    if (line.kind === 'image') {
      if (line.image == null || line.image.trim() === '') continue
      const resolvedImg = resolveDeliverableImageAbs(projectRoot, unitId, line.image) || line.image.trim()
      out.push({
        text: '',
        image: resolvedImg,
        ...(line.role != null && line.role !== 'body' ? { imageRole: line.role } : {}),
        ...(line.width != null ? { width: line.width } : {}),
        ...(line.height != null ? { height: line.height } : {}),
        ...(line.widthPct != null ? { widthPct: line.widthPct } : {}),
        ...(line.maxHeight != null ? { maxHeight: line.maxHeight } : {}),
        ...(line.align != null ? { align: line.align } : {}),
        ...(line.rotate != null && line.rotate !== 0 ? { rotate: line.rotate } : {}),
      })
      continue
    }

    if (line.kind === 'table') {
      if (line.rows == null || line.rows.length === 0) continue
      const isBorderless = line.borderless === true || line.tableStyle === 'borderless'
      const tblStyle = line.tableStyle ?? (isBorderless ? 'borderless' : (format?.table.style ?? 'grid'))
      const resolvedCells = line.cells ?? parseTableMerges(line.rows, { auto: false }).cells
      out.push({
        text: '',
        table: {
          rows: line.rows,
          cells: resolvedCells,
          borderless: isBorderless,
          style: tblStyle,
          ...(line.fontSize != null ? { fontSize: line.fontSize } : {}),
          ...(line.colAligns != null ? { colAligns: line.colAligns } : {}),
          ...(line.colWidths != null ? { colWidths: line.colWidths } : {}),
          ...(line.rowHeights != null ? { rowHeights: line.rowHeights } : {}),
          ...(line.rowShading != null ? { rowShading: line.rowShading } : {}),
          header: !isBorderless && format != null,
          ...(!isBorderless && format != null ? {
            headerBg: format.table.headerBg,
            headerBold: format.table.headerBold ?? true,
            headerAlign: format.table.headerAlign,
            align: format.table.align,
          } : {
            headerBold: false,
          }),
        },
      })
      continue
    }

    if (line.kind === 'heading') {
      const lv = Math.max(1, Math.min(9, line.level ?? 1))
      const hs = format?.headings[lv]
      const eff = resolveCoverTextStyle(line, {
        font: hs?.font ?? '黑体',
        westFont: hs?.westFont ?? bodyFb.westFont,
        size: hs?.size ?? Math.max(12, 20 - lv * 2),
        bold: hs?.bold ?? true,
        align: toCoverAlignFallback(hs?.align) ?? 'left',
        lineSpacing: hs?.lineSpacing ?? 1.35,
        spaceBefore: hs?.spaceBefore ?? 10,
        spaceAfter: hs?.spaceAfter ?? 6,
      })
      out.push({
        text: line.text ?? '',
        font: eff.font,
        westFont: eff.westFont,
        size: eff.size,
        bold: eff.bold,
        italic: eff.italic,
        ...(eff.color != null ? { color: eff.color } : {}),
        align: eff.align,
        spaceBefore: eff.spaceBefore,
        spaceAfter: eff.spaceAfter,
        lineSpacing: eff.lineSpacing,
      })
      continue
    }

    if (line.kind === 'figureCaption' || line.kind === 'tableCaption') {
      const cap = line.kind === 'figureCaption' ? format?.figureCaption : format?.tableCaption
      const eff = resolveCoverTextStyle(line, {
        font: cap?.font ?? '黑体',
        westFont: bodyFb.westFont,
        size: cap?.size ?? 10.5,
        bold: cap?.bold ?? false,
        align: toCoverAlignFallback(cap?.align) ?? 'center',
        lineSpacing: 1.15,
        spaceBefore: 4,
        spaceAfter: 6,
      })
      out.push({
        text: line.text ?? '',
        font: eff.font,
        westFont: eff.westFont,
        size: eff.size,
        bold: eff.bold,
        italic: eff.italic,
        ...(eff.color != null ? { color: eff.color } : {}),
        align: eff.align,
        spaceBefore: eff.spaceBefore,
        spaceAfter: eff.spaceAfter,
        lineSpacing: eff.lineSpacing,
      })
      continue
    }

    // 普通文字 / 显式属性段落
    const eff = resolveCoverTextStyle(line, bodyFb)
    out.push({
      text: line.text ?? '',
      font: eff.font,
      westFont: eff.westFont,
      size: eff.size,
      bold: eff.bold,
      italic: eff.italic,
      ...(eff.color != null ? { color: eff.color } : {}),
      align: eff.align,
      spaceBefore: eff.spaceBefore,
      spaceAfter: eff.spaceAfter,
      lineSpacing: eff.lineSpacing,
      ...(eff.firstLineIndent != null ? { firstLineIndent: eff.firstLineIndent } : {}),
    })
  }
  return out
}

/** 内部唯一真源：构建配套材料 `OoxmlDocSpec` 与图片加载器 */
function prepareDeliverableSpec(
  board: Board,
  project: string,
  assetRoot: string,
  unitId: string,
): {
  stem: string
  spec: OoxmlDocSpec
  warnings: string[]
  loadImage: (p: string) => Uint8Array | null
} {
  const unit = board.nodes.find((n) => n.id === unitId)
  if (unit == null) throw new Error('找不到节点：' + unitId)
  // 配套材料固定走纯自由排版：标准 A4 边距，不套主方案 docFormat / 页眉页脚 / 表头灰底（残留 formatId 静默忽略）
  const format: DocFormatRecord | null = null
  const loaded = readDeliverableMarkdown(project, unit, { preview: false })
  const parsed = parseDeliverableLines(loaded.md, { vars: projectVarsMap(project), preview: false })
  const projectRoot = resolve(project)
  const coverLines = coverLinesToOoxml(parsed.lines, format, projectRoot, unit.id)
  const warnings = [...loaded.warnings, ...parsed.warnings]

  const margins = { top: 2.54, bottom: 2.54, left: 3.17, right: 3.17 }
  const spec: OoxmlDocSpec = {
    page: {
      size: 'A4',
      margins: { ...margins },
    },
    styles: {
      body: {
        font: '仿宋',
        westFont: 'Times New Roman',
        size: 12,
        line: 1.5,
        before: 0,
        after: 0,
        align: 'left',
      },
      heading: [],
      caption: {
        font: '黑体',
        size: 10.5,
      },
      tableText: {
        font: '宋体',
        size: 10.5,
        line: 1.15,
      },
    },
    cover: {
      enabled: coverLines.length > 0,
      lines: coverLines,
      size: 'A4',
      margins: { ...margins },
      useDocHeaderFooter: false,
    },
    toc: { enabled: false, maxLevel: 3, title: '目录' },
    header: undefined,
    footer: { pageNumber: false, text: '' },
    headingNumbering: 'none',
    tableStyle: 'grid',
    table: {
      threeLine: false,
      headerBold: false,
    },
    blocks: [],
    warnings,
  }

  const loadImage = (p: string): Uint8Array | null => {
    if (existsSync(p)) return readFileSync(p)
    const resolved = resolveDeliverableImageAbs(projectRoot, unit.id, p)
    return resolved !== '' && existsSync(resolved) ? readFileSync(resolved) : null
  }

  return {
    stem: safeNamePart(unit.title || unit.id),
    spec,
    warnings,
    loadImage,
  }
}

/** 内部唯一真源：同步将配套材料渲染为 `.docx` 字节流（不落盘） */
function renderDeliverableDocxBytes(
  board: Board,
  project: string,
  assetRoot: string,
  unitId: string,
  opts?: { rasterizeSvg?: OoxmlBuildOptions['rasterizeSvg'] },
): { stem: string; bytes: Uint8Array; warnings: string[] } {
  const { stem, spec, warnings, loadImage } = prepareDeliverableSpec(board, project, assetRoot, unitId)
  const bytes = buildDocx(spec, {
    loadImage,
    rasterizeSvg: opts?.rasterizeSvg,
    onImageSkipped: (p, reason) => {
      warnings.push(`插图跳过（${p}）：${reason}`)
    },
  })
  return { stem, bytes, warnings }
}

/** 内部唯一真源：异步预光栅化 SVG 后将配套材料渲染为 `.docx` 字节流 */
async function renderDeliverableDocxBytesAsync(
  board: Board,
  project: string,
  assetRoot: string,
  unitId: string,
  opts?: { log?: (msg: string) => void },
): Promise<{ stem: string; bytes: Uint8Array; warnings: string[] }> {
  const { stem, spec, warnings, loadImage } = prepareDeliverableSpec(board, project, assetRoot, unitId)
  const svgPngMap = await preRasterizeSpecSvgs(spec, loadImage, {
    cacheDir: join(project, '.plan-board', 'svg-cache'),
    log: opts?.log,
  })
  const bytes = buildDocx(spec, {
    loadImage,
    rasterizeSvg: (_b, _w, _h, key) => svgPngMap.get(key) ?? null,
    onImageSkipped: (p, reason) => {
      warnings.push(`插图跳过（${p}）：${reason}`)
    },
  })
  return { stem, bytes, warnings }
}

/** 将独立配套材料导出为标准 Word (.docx)，落盘至 `成果/配套材料/`（同步版，内置 SVG 双轨嵌入） */
export function buildDeliverableDocx(
  board: Board,
  project: string,
  assetRoot: string,
  unitId: string,
): { docxPath: string; relPath: string; bytes: Uint8Array; warnings: string[] } {
  const { stem, bytes, warnings } = renderDeliverableDocxBytes(board, project, assetRoot, unitId)
  const fileName = stem + '.docx'
  const outDir = deliverableOutDir(project)
  mkdirSync(outDir, { recursive: true })
  const docxPath = join(outDir, fileName)
  writeFileSyncRetry(docxPath, bytes)
  return {
    docxPath,
    relPath: DELIVERABLE_OUT_REL + '/' + fileName,
    bytes,
    warnings,
  }
}

/** 将独立配套材料导出为标准 Word (.docx)，含 SVG 2× 高清 PNG 预光栅化与缓存 */
export async function buildDeliverableDocxAsync(
  board: Board,
  project: string,
  assetRoot: string,
  unitId: string,
  opts?: { log?: (msg: string) => void },
): Promise<{ docxPath: string; relPath: string; bytes: Uint8Array; warnings: string[] }> {
  const { stem, bytes, warnings } = await renderDeliverableDocxBytesAsync(board, project, assetRoot, unitId, opts)
  const fileName = stem + '.docx'
  const outDir = deliverableOutDir(project)
  mkdirSync(outDir, { recursive: true })
  const docxPath = join(outDir, fileName)
  writeFileSyncRetry(docxPath, bytes)
  return {
    docxPath,
    relPath: DELIVERABLE_OUT_REL + '/' + fileName,
    bytes,
    warnings,
  }
}

/**
 * 独立配套材料导出 PDF：
 * 先将中间 `.docx` 写入 `成果/配套材料/` 下点号开头的隐藏临时文件，调用 `exportDocxToPdf` 转成目标 `.pdf`，
 * 并在 `finally` 中删除临时 `.docx` —— 成品目录中只保留目标 `.pdf`，绝不连带留存 Word。
 */
export async function exportDeliverablePdf(
  board: Board,
  project: string,
  assetRoot: string,
  unitId: string,
  opts: ExportDeliverablePdfOpts = {},
): Promise<{ pdfPath: string; relPdf: string; pdf: ExportPdfResult; warnings: string[] }> {
  const { stem, bytes, warnings } = await renderDeliverableDocxBytesAsync(board, project, assetRoot, unitId, { log: opts.log })
  const outDir = deliverableOutDir(project)
  mkdirSync(outDir, { recursive: true })
  const targetPdf = join(outDir, stem + '.pdf')
  const relPdf = DELIVERABLE_OUT_REL + '/' + stem + '.pdf'
  const tmpDocx = join(outDir, '.deliv.' + stem + '.tmp.' + randomBytes(4).toString('hex') + '.docx')
  try {
    writeFileSyncRetry(tmpDocx, bytes)
    const pdf = await exportDocxToPdf(tmpDocx, targetPdf, {
      spawn: opts.spawn,
      ...(opts.hostConvert != null ? { hostConvert: opts.hostConvert } : {}),
      cwd: opts.cwd ?? project,
      log: opts.log,
      ...(opts.engines != null ? { engines: opts.engines } : {}),
      ...(opts.timeoutMs != null ? { timeoutMs: opts.timeoutMs } : {}),
    })
    return {
      pdfPath: pdf.ok ? (pdf.pdfPath ?? targetPdf) : '',
      relPdf: pdf.ok ? relPdf : '',
      pdf,
      warnings,
    }
  } finally {
    try { if (existsSync(tmpDocx)) rmSync(tmpDocx, { force: true }) } catch { /* ignore */ }
  }
}
