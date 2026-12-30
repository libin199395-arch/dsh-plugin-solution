/**
 * 工作台助手合稿格式读写与全局格式库受控操作（adapter 层独立模块）：
 *  1. 格式详情序列化、Markdown 渲染与补丁安全校验（复用 formatlib / imagepagerule）；
 *  2. 项目级合稿格式读写（`read_format` 只读免确认 / `edit_format` 跨轮确认落盘，与 `GET/POST /assemble/format` 1:1 对齐）；
 *  3. 全局格式库详情展开查询（`queryLibraryFormats`）与受控写操作（`create_format` / `update_format` / `set_default_format`，无删除）。
 */
import {
  resolveBaseFormat,
  resolveEffectiveFormat,
  resolveHeaderForFormat,
} from '../docgen.js'
import { emitImEvent } from '../driver.js'
import {
  createFormat,
  duplicateFormat,
  ensureFormatLibrary,
  FORMAT_SECTION_KEYS,
  FORMAT_SECTION_LABELS,
  hasEffectiveHeaderOverride,
  listFormats,
  listProjectCustomSections,
  normalizeFormatOverrides,
  normalizePageRules,
  readDefaultFormat,
  readDefaultFormatId,
  readEffectiveFormatById,
  readFormat,
  readProjectFormatId,
  readProjectFormatOverrides,
  resolveEffectiveFormat as mergeFormatWithDefault,
  sanitizeProjectFooterOverride,
  sanitizeProjectHeaderOverride,
  setDefaultFormat,
  updateFormat,
  writeProjectFormatId,
  writeProjectFormatOverrides,
  type DocFormatImagePageRule,
  type DocFormatRecord,
  type FormatSectionKey,
  type ProjectCustomFormatPatch,
} from '../formatlib.js'
import { invalidateStateSnapshot } from '../routes/state.js'
import { effectiveFormOf } from '../routes/units-form-files.js'
import { resolveBoardScenario, type Scenario } from '../scenario.js'
import type { Board } from '../schema.js'
import type { ChatUiAction } from '../session-diag.js'
import { withLock } from '../store.js'
import { buildConfirmTargetKey, checkLibraryConfirmGuard, confirmBlockSuffix } from './confirm-guard.js'
import { hostAssetRootOf, type HostToolsDeps } from './shared.js'

const FORMAT_NAME_MAX_LEN = 80
const PROJECT_FORMAT_ACTION_HINT = '排版选型：单张或少量宽表改 A4 横向请直接用 solution_edit_unit 在正文表前后插入 `<!-- orientation: landscape -->` / `<!-- orientation: portrait -->`（零副作用）；可通过 edit_format 的 formatPatch 直接调整本项目任意版式模块（page/body/headings/headingNumbering/table/image.pageRules/figureCaption/tableCaption/toc/header/footer），仅影响本项目、不改动全局格式库，传 resetOverrides=true 可一键恢复继承基准格式；如需维护跨项目复用的全局格式预设请用 solution_library_action(create_format / update_format)。'

export type ProjectFormatActionName = 'read_format' | 'edit_format'
export type LibraryFormatActionName = 'create_format' | 'update_format' | 'set_default_format'

export function isProjectFormatAction(action: string): action is ProjectFormatActionName {
  return action === 'read_format' || action === 'edit_format'
}

export function isProjectFormatReadOnlyAction(action: string): boolean {
  return action === 'read_format'
}

export function isLibraryFormatAction(action: string): action is LibraryFormatActionName {
  return action === 'create_format' || action === 'update_format' || action === 'set_default_format'
}

export interface SerializedFormatDetail {
  id: string
  name: string
  description?: string
  isDefault: boolean
  builtin: boolean
  overrides?: FormatSectionKey[]
  updatedAt: string
  page: DocFormatRecord['page']
  header: DocFormatRecord['header']
  footer: DocFormatRecord['footer']
  toc: DocFormatRecord['toc']
  body: DocFormatRecord['body']
  headings: DocFormatRecord['headings']
  headingNumbering: DocFormatRecord['headingNumbering']
  table: DocFormatRecord['table']
  image: DocFormatRecord['image'] & { pageRules: DocFormatImagePageRule[] }
  figureCaption: DocFormatRecord['figureCaption']
  tableCaption: DocFormatRecord['tableCaption']
}

export interface ProjectFormatAvailableItem {
  id: string
  name: string
  isDefault: boolean
}

export interface ProjectFormatReadView {
  projectFormatId: string | null
  scenarioFormatId: string | null
  effectiveFormatId: string
  effectiveFormatName: string
  resolvedHeaderText: string
  hasHeaderOverride: boolean
  hasFooterOverride: boolean
  hasCustomOverrides: boolean
  customSections: FormatSectionKey[]
  headerOverride?: Partial<DocFormatRecord['header']>
  footerOverride?: Partial<DocFormatRecord['footer']>
  effectiveFormat: SerializedFormatDetail
  availableFormats: ProjectFormatAvailableItem[]
  hint: string
}

export interface ProjectFormatActionArgs {
  action: ProjectFormatActionName
  formatId?: string | null
  resetFormat?: boolean
  header?: unknown
  footer?: unknown
  formatPatch?: unknown
  resetOverrides?: boolean
  confirmed?: boolean
  confirmToken?: unknown
}

export interface ProjectFormatActionContext {
  deps: HostToolsDeps
  exec: unknown
  projectDir: string
  projectName: string
  board: Board
}

export interface LibraryFormatActionArgs {
  action: LibraryFormatActionName
  formatId?: string
  duplicateFrom?: string
  title?: string
  name?: string
  description?: string
  formatPatch?: unknown
  confirmed?: boolean
  confirmToken?: unknown
}

export const projectFormatIdParamSchema = {
  oneOf: [{ type: 'string' }, { type: 'null' }],
  description: '可选：edit_format 时要绑定的全局合稿格式 ID 或精确名称；传空字符串 "" 或 null（或 resetFormat=true）表示恢复跟随场景/全局默认',
} as const

export const projectHeaderOverrideParamSchema = {
  oneOf: [{ type: 'object', additionalProperties: true }, { type: 'null' }],
  description: '可选：edit_format 时设置当前项目级页眉覆盖对象（支持 enabled/text/align/font/westFont/size/underline/showOnToc），传 null 表示清空项目级页眉覆盖',
} as const

export const projectFooterOverrideParamSchema = {
  oneOf: [{ type: 'object', additionalProperties: true }, { type: 'null' }],
  description: '可选：edit_format 时设置当前项目级页脚覆盖对象（支持 pageNumber/text/align/font/westFont/size），传 null 表示清空项目级页脚覆盖',
} as const

export const formatPatchParamSchema = {
  type: 'object',
  additionalProperties: true,
  description: '可选：edit_format（仅修改本项目 _源/格式.json，不改动全局格式库）或 create_format / update_format 时的格式补丁对象，支持 page / header / footer / toc / body / headings / headingNumbering / table / image（含 image.pageRules 数组，每项含 pattern/target("image"|"table"|"both")/size("A3"|"A4")/orientation("landscape"|"portrait")/ownPage）/ figureCaption / tableCaption / overrides',
} as const

export const projectFormatReadSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    projectFormatId: { oneOf: [{ type: 'string' }, { type: 'null' }], required: true },
    scenarioFormatId: { oneOf: [{ type: 'string' }, { type: 'null' }], required: true },
    effectiveFormatId: { type: 'string', required: true },
    effectiveFormatName: { type: 'string', required: true },
    resolvedHeaderText: { type: 'string', required: true },
    hasHeaderOverride: { type: 'boolean', required: true },
    hasFooterOverride: { type: 'boolean', required: true },
    hasCustomOverrides: { type: 'boolean', required: true },
    customSections: { type: 'array', items: { type: 'string' }, required: true },
    headerOverride: { type: 'object', additionalProperties: true },
    footerOverride: { type: 'object', additionalProperties: true },
    effectiveFormat: { type: 'object', additionalProperties: true, required: true },
    availableFormats: {
      type: 'array',
      required: true,
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          id: { type: 'string', required: true },
          name: { type: 'string', required: true },
          isDefault: { type: 'boolean', required: true },
        },
      },
    },
    hint: { type: 'string', required: true },
  },
} as const

export const formatDetailOutputSchemaProps = {
  isDefault: { type: 'boolean' },
  builtin: { type: 'boolean' },
  overrides: { type: 'array', items: { type: 'string' } },
  page: { type: 'object', additionalProperties: true },
  header: { type: 'object', additionalProperties: true },
  footer: { type: 'object', additionalProperties: true },
  toc: { type: 'object', additionalProperties: true },
  body: { type: 'object', additionalProperties: true },
  headings: { type: 'array', items: { type: 'object', additionalProperties: true } },
  headingNumbering: { type: 'string' },
  table: { type: 'object', additionalProperties: true },
  image: { type: 'object', additionalProperties: true },
  figureCaption: { type: 'object', additionalProperties: true },
  tableCaption: { type: 'object', additionalProperties: true },
} as const

const VALID_PAGE_SIZES = new Set(['A4', 'A3'])
const VALID_ORIENTATIONS = new Set(['portrait', 'landscape'])
const VALID_PAGE_NUMBER_FMTS = new Set(['none', 'lowerRoman', 'upperRoman', 'decimal'])
const VALID_TABLE_STYLES = new Set(['doubleOuter', 'grid', 'threeLine', 'borderless'])
const VALID_HEADING_NUMBERINGS = new Set(['chapter', 'chapterMixed', 'chapterNumeric', 'official', 'numeric', 'none'])
const VALID_TEXT_ALIGNS = new Set(['left', 'center', 'right', 'both', 'justify'])
const VALID_HF_ALIGNS = new Set(['left', 'center', 'right'])

const PATCH_ALLOWED_KEYS = new Set([
  'page',
  'header',
  'footer',
  'toc',
  'body',
  'headings',
  'headingNumbering',
  'table',
  'image',
  'figureCaption',
  'tableCaption',
  'overrides',
])

const TABLE_STYLE_LABELS: Record<string, string> = {
  doubleOuter: '外双内单',
  grid: '全网格',
  threeLine: '三线表',
  borderless: '无边框',
}

const HEADING_NUM_LABELS: Record<string, string> = {
  chapter: '第一章 / 1.1',
  chapterMixed: '第一章 / 一、(一)',
  chapterNumeric: '第1章 / 1.1',
  official: '公文 一、(一) 1.',
  numeric: '纯数字 1 / 1.1',
  none: '无自动编号',
}

const PAGE_RULE_TARGET_LABELS: Record<string, string> = {
  image: '仅图片',
  table: '仅表格',
  both: '图片与表格',
}

function isPlainRecord(raw: unknown): raw is Record<string, unknown> {
  return raw != null && typeof raw === 'object' && !Array.isArray(raw)
}

function orientationLabel(ori?: string): string {
  return ori === 'landscape' ? '横向' : '纵向'
}

function tableStyleLabel(style?: string): string {
  return (style != null && TABLE_STYLE_LABELS[style]) || String(style ?? '-')
}

function headingNumberingLabel(preset?: string): string {
  return (preset != null && HEADING_NUM_LABELS[preset]) || String(preset ?? '-')
}

function formatRuleBrief(r: DocFormatImagePageRule): string {
  const targetLabel = PAGE_RULE_TARGET_LABELS[r.target ?? 'image'] ?? '仅图片'
  const ownLabel = r.ownPage === false ? '不独立分页' : '独立成页'
  return `关键词「${r.pattern}」→ ${targetLabel} / ${r.size} ${orientationLabel(r.orientation)} / ${ownLabel}`
}

/** 按 ID 或忽略大小写的精确名称定位全局合稿格式记录 */
export function resolveFormatRecord(assetRoot: string, idOrName: string): DocFormatRecord | null {
  ensureFormatLibrary(assetRoot)
  const want = String(idOrName ?? '').trim()
  if (want === '') return null
  const exact = readFormat(assetRoot, want)
  if (exact != null) return exact
  const qLower = want.toLowerCase()
  const hit = listFormats(assetRoot).find(
    (f) => f.id.toLowerCase() === qLower || f.name.toLowerCase() === qLower,
  )
  return hit != null ? readFormat(assetRoot, hit.id) : null
}

function buildSerializedDetailFromEffective(
  effective: DocFormatRecord,
  meta: { isDefault: boolean; builtin: boolean; overrides?: FormatSectionKey[] },
): SerializedFormatDetail {
  const pageRules = Array.isArray(effective.image?.pageRules)
    ? normalizePageRules(effective.image.pageRules)
    : []
  return {
    id: effective.id,
    name: effective.name,
    ...(effective.description ? { description: effective.description } : {}),
    isDefault: meta.isDefault,
    builtin: meta.builtin,
    ...(!meta.isDefault && meta.overrides != null ? { overrides: meta.overrides } : {}),
    updatedAt: effective.updatedAt,
    page: {
      ...effective.page,
      margins: { ...effective.page.margins },
    },
    header: { ...effective.header },
    footer: { ...effective.footer },
    toc: { ...effective.toc },
    body: { ...effective.body },
    headings: effective.headings.map((h) => ({ ...h })),
    headingNumbering: effective.headingNumbering,
    table: { ...effective.table },
    image: {
      ...effective.image,
      pageRules,
    },
    figureCaption: { ...effective.figureCaption },
    tableCaption: { ...effective.tableCaption },
  }
}

/** 将全局格式记录按默认基线展开为完整生效详情 */
export function serializeFormatDetail(assetRoot: string, record: DocFormatRecord): SerializedFormatDetail {
  ensureFormatLibrary(assetRoot)
  const defaultId = readDefaultFormatId(assetRoot)
  const defaultBase = readDefaultFormat(assetRoot)
  const effective = mergeFormatWithDefault(record, defaultBase)
  return buildSerializedDetailFromEffective(effective, {
    isDefault: record.id === defaultId,
    builtin: record.builtin === true,
    overrides: record.overrides != null ? [...record.overrides] : undefined,
  })
}

/** 将完整生效格式详情渲染为简洁易读的 Markdown 文本 */
export function renderFormatDetailMarkdown(detail: SerializedFormatDetail): string {
  const m = detail.page.margins
  const lines: string[] = [
    `# 合稿格式详情：${detail.name}（${detail.id}）`,
    '',
    `- 默认格式：${detail.isDefault ? '是' : '否'}${detail.builtin ? '（内置模板）' : '（自定义格式）'}`,
    ...(detail.description ? [`- 简介：${detail.description}`] : []),
    ...(detail.overrides != null
      ? [`- 自定义覆写模块：${detail.overrides.length > 0 ? detail.overrides.map((k) => `${FORMAT_SECTION_LABELS[k]}(${k})`).join('、') : '无（全部继承全局默认）'}`]
      : ['- 生效模式：全量独立配置']),
    `- 更新时间：${detail.updatedAt}`,
    '',
    '## 页面与页眉页脚',
    `- 纸张与方向：${detail.page.size} ${orientationLabel(detail.page.orientation)}`,
    `- 页边距（cm）：上 ${m.top} / 下 ${m.bottom} / 左 ${m.left} / 右 ${m.right}`,
    `- 页码格式：${detail.page.pageNumber}${detail.page.pageNumberStart != null ? `（起始页码 ${detail.page.pageNumberStart}）` : ''}`,
    `- 页眉：${detail.header.enabled === false ? '关闭' : `开启｜内容「${detail.header.text ?? ''}」｜对齐 ${detail.header.align ?? 'center'}｜${detail.header.font ?? '-'}${detail.header.size != null ? ` ${detail.header.size}pt` : ''}${detail.header.underline === false ? '｜无下划线' : '｜带下划线'}`}`,
    `- 页脚：${detail.footer.enabled === false ? '关闭' : `开启｜页码 ${detail.footer.pageNumber ? '开' : '关'}${detail.footer.text ? `｜文字「${detail.footer.text}」` : ''}｜对齐 ${detail.footer.align ?? 'center'}${detail.footer.font ? `｜${detail.footer.font}` : ''}${detail.footer.size != null ? ` ${detail.footer.size}pt` : ''}`}`,
    `- 目录：${detail.toc.enabled ? `开启（最多 ${detail.toc.maxLevel ?? 3} 级，标题「${detail.toc.title ?? '目  录'}」）` : '关闭'}`,
    '',
    '## 正文与标题',
    `- 正文：${detail.body.font}${detail.body.westFont ? ` / 西文 ${detail.body.westFont}` : ''}｜${detail.body.size}pt｜行距 ${detail.body.lineRule === 'exact' && detail.body.linePt != null ? `固定 ${detail.body.linePt}pt` : `${detail.body.lineSpacing ?? 1.5} 倍`}｜首行缩进 ${detail.body.firstLineIndent ?? 2} 字符｜对齐 ${detail.body.align ?? 'justify'}`,
    `- 标题编号方案：${headingNumberingLabel(detail.headingNumbering)}（${detail.headingNumbering}）`,
  ]
  for (const h of detail.headings.slice(0, 5)) {
    lines.push(
      `  - ${h.level} 级标题：${h.font} ${h.size}pt${h.bold ? ' 加粗' : ''}｜对齐 ${h.align ?? 'left'}${h.pageBreakBefore ? '｜段前分页' : ''}`,
    )
  }
  lines.push(
    '',
    '## 表格与图片/独立成页规则',
    `- 表格：框线 ${tableStyleLabel(detail.table.style)}（${detail.table.style}）｜字体 ${detail.table.font ?? detail.body.font} ${detail.table.size ?? 10.5}pt｜表头${detail.table.headerBold !== false ? '加粗' : '常规'}${detail.table.headerBg ? `｜表头底纹 #${detail.table.headerBg.replace(/^#/, '')}` : ''}｜单元格对齐 ${detail.table.align ?? 'left'}`,
    `- 图片：宽占比 ${detail.image.widthPct ?? 85}%｜最大高度 ${detail.image.maxHeight ?? 14}cm｜对齐 ${detail.image.align ?? 'center'}`,
    `- 图注 / 表注：图注 ${detail.figureCaption.font ?? '-'} ${detail.figureCaption.size ?? '-'}pt / 表注 ${detail.tableCaption.font ?? '-'} ${detail.tableCaption.size ?? '-'}pt`,
  )
  const rules = detail.image.pageRules
  if (rules.length === 0) {
    lines.push('- 独立成页规则（image.pageRules）：无（0 条）')
  } else {
    lines.push(`- 独立成页规则（image.pageRules，共 ${rules.length} 条）：`)
    for (let i = 0; i < rules.length; i += 1) {
      lines.push(`  ${i + 1}. ${formatRuleBrief(rules[i])}`)
    }
  }
  return lines.join('\n')
}

function summarizeFormatQuickMeta(assetRoot: string, id: string): string {
  const rec = readFormat(assetRoot, id)
  if (rec == null) return ''
  const detail = serializeFormatDetail(assetRoot, rec)
  const ruleCount = detail.image.pageRules.length
  const parts = [
    `${detail.page.size} ${orientationLabel(detail.page.orientation)}`,
    `正文 ${detail.body.font} ${detail.body.size}pt`,
    `表格 ${tableStyleLabel(detail.table.style)}`,
    `独立成页规则 ${ruleCount} 条`,
  ]
  return parts.join(' · ')
}

function validateHeaderPatch(
  raw: unknown,
  fieldLabel: string,
): { ok: true; value: Partial<DocFormatRecord['header']> } | { ok: false; error: string } {
  if (!isPlainRecord(raw)) {
    return { ok: false, error: `${fieldLabel} 必须是对象（或传 null 清空覆盖）` }
  }
  const out: Partial<DocFormatRecord['header']> = {}
  if ('enabled' in raw) {
    if (typeof raw.enabled !== 'boolean') return { ok: false, error: `${fieldLabel}.enabled 必须为布尔值` }
    out.enabled = raw.enabled
  }
  if ('text' in raw) {
    if (raw.text !== null && typeof raw.text !== 'string') return { ok: false, error: `${fieldLabel}.text 必须为字符串` }
    out.text = raw.text == null ? '' : raw.text
  }
  if ('align' in raw) {
    if (typeof raw.align !== 'string' || !VALID_HF_ALIGNS.has(raw.align)) {
      return { ok: false, error: `${fieldLabel}.align 仅支持 left | center | right` }
    }
    out.align = raw.align as 'left' | 'center' | 'right'
  }
  if ('font' in raw) {
    if (typeof raw.font !== 'string') return { ok: false, error: `${fieldLabel}.font 必须为字符串` }
    out.font = raw.font.trim()
  }
  if ('westFont' in raw) {
    if (typeof raw.westFont !== 'string') return { ok: false, error: `${fieldLabel}.westFont 必须为字符串` }
    out.westFont = raw.westFont.trim()
  }
  if ('size' in raw) {
    if (typeof raw.size !== 'number' || !Number.isFinite(raw.size) || raw.size < 6 || raw.size > 72) {
      return { ok: false, error: `${fieldLabel}.size 必须为 6–72 之间的数字（pt）` }
    }
    out.size = Math.round(raw.size * 10) / 10
  }
  if ('underline' in raw) {
    if (typeof raw.underline !== 'boolean') return { ok: false, error: `${fieldLabel}.underline 必须为布尔值` }
    out.underline = raw.underline
  }
  if ('showOnToc' in raw) {
    if (typeof raw.showOnToc !== 'boolean') return { ok: false, error: `${fieldLabel}.showOnToc 必须为布尔值` }
    out.showOnToc = raw.showOnToc
  }
  return { ok: true, value: out }
}

function validateFooterPatch(
  raw: unknown,
  fieldLabel: string,
): { ok: true; value: Partial<DocFormatRecord['footer']> } | { ok: false; error: string } {
  if (!isPlainRecord(raw)) {
    return { ok: false, error: `${fieldLabel} 必须是对象（或传 null 清空覆盖）` }
  }
  const out: Partial<DocFormatRecord['footer']> = {}
  if ('enabled' in raw) {
    if (typeof raw.enabled !== 'boolean') return { ok: false, error: `${fieldLabel}.enabled 必须为布尔值` }
    out.enabled = raw.enabled
  }
  if ('pageNumber' in raw) {
    if (typeof raw.pageNumber !== 'boolean') return { ok: false, error: `${fieldLabel}.pageNumber 必须为布尔值` }
    out.pageNumber = raw.pageNumber
  }
  if ('text' in raw) {
    if (raw.text !== null && typeof raw.text !== 'string') return { ok: false, error: `${fieldLabel}.text 必须为字符串` }
    out.text = raw.text == null ? '' : raw.text
  }
  if ('align' in raw) {
    if (typeof raw.align !== 'string' || !VALID_HF_ALIGNS.has(raw.align)) {
      return { ok: false, error: `${fieldLabel}.align 仅支持 left | center | right` }
    }
    out.align = raw.align as 'left' | 'center' | 'right'
  }
  if ('font' in raw) {
    if (typeof raw.font !== 'string') return { ok: false, error: `${fieldLabel}.font 必须为字符串` }
    out.font = raw.font.trim()
  }
  if ('westFont' in raw) {
    if (typeof raw.westFont !== 'string') return { ok: false, error: `${fieldLabel}.westFont 必须为字符串` }
    out.westFont = raw.westFont.trim()
  }
  if ('size' in raw) {
    if (typeof raw.size !== 'number' || !Number.isFinite(raw.size) || raw.size < 6 || raw.size > 72) {
      return { ok: false, error: `${fieldLabel}.size 必须为 6–72 之间的数字（pt）` }
    }
    out.size = Math.round(raw.size * 10) / 10
  }
  return { ok: true, value: out }
}

interface SanitizedFormatPatchResult {
  patch: Partial<DocFormatRecord>
  touchedSections: FormatSectionKey[]
  changedLabels: string[]
  hasExplicitOverrides: boolean
}

function sanitizeFormatPatch(
  rawPatch: unknown,
): { ok: true; data: SanitizedFormatPatchResult } | { ok: false; error: string } {
  if (rawPatch === undefined) {
    return {
      ok: true,
      data: { patch: {}, touchedSections: [], changedLabels: [], hasExplicitOverrides: false },
    }
  }
  if (!isPlainRecord(rawPatch)) {
    return { ok: false, error: 'formatPatch 必须为对象' }
  }
  const unknownKeys = Object.keys(rawPatch).filter((k) => !PATCH_ALLOWED_KEYS.has(k))
  if (unknownKeys.length > 0) {
    return {
      ok: false,
      error: `formatPatch 包含不支持或受保护的字段：${unknownKeys.join('、')}；允许字段：${[...PATCH_ALLOWED_KEYS].join(', ')}`,
    }
  }

  const patch: Partial<DocFormatRecord> = {}
  const sectionSet = new Set<FormatSectionKey>()
  const changedLabels: string[] = []
  let hasExplicitOverrides = false

  if ('page' in rawPatch && rawPatch.page !== undefined) {
    if (!isPlainRecord(rawPatch.page)) return { ok: false, error: 'formatPatch.page 必须为对象' }
    const p = rawPatch.page
    if (p.size !== undefined && (typeof p.size !== 'string' || !VALID_PAGE_SIZES.has(p.size))) {
      return { ok: false, error: 'formatPatch.page.size 仅支持 A4 | A3' }
    }
    if (p.orientation !== undefined && (typeof p.orientation !== 'string' || !VALID_ORIENTATIONS.has(p.orientation))) {
      return { ok: false, error: 'formatPatch.page.orientation 仅支持 portrait | landscape' }
    }
    if (p.pageNumber !== undefined && (typeof p.pageNumber !== 'string' || !VALID_PAGE_NUMBER_FMTS.has(p.pageNumber))) {
      return { ok: false, error: 'formatPatch.page.pageNumber 仅支持 none | lowerRoman | upperRoman | decimal' }
    }
    if (p.margins !== undefined) {
      if (!isPlainRecord(p.margins)) return { ok: false, error: 'formatPatch.page.margins 必须为对象' }
      for (const side of ['top', 'bottom', 'left', 'right'] as const) {
        const v = p.margins[side]
        if (v !== undefined && (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 15)) {
          return { ok: false, error: `formatPatch.page.margins.${side} 必须为 0–15 之间的数字（cm）` }
        }
      }
    }
    patch.page = p as unknown as DocFormatRecord['page']
    sectionSet.add('page')
    changedLabels.push('页面设置(page)')
  }

  if ('header' in rawPatch && rawPatch.header !== undefined) {
    const hv = validateHeaderPatch(rawPatch.header, 'formatPatch.header')
    if (!hv.ok) return hv
    patch.header = hv.value as DocFormatRecord['header']
    sectionSet.add('hf')
    changedLabels.push('页眉(header)')
  }

  if ('footer' in rawPatch && rawPatch.footer !== undefined) {
    const fv = validateFooterPatch(rawPatch.footer, 'formatPatch.footer')
    if (!fv.ok) return fv
    patch.footer = fv.value as DocFormatRecord['footer']
    sectionSet.add('hf')
    changedLabels.push('页脚(footer)')
  }

  if ('toc' in rawPatch && rawPatch.toc !== undefined) {
    if (!isPlainRecord(rawPatch.toc)) return { ok: false, error: 'formatPatch.toc 必须为对象' }
    patch.toc = rawPatch.toc as unknown as DocFormatRecord['toc']
    sectionSet.add('toc')
    changedLabels.push('目录(toc)')
  }

  if ('body' in rawPatch && rawPatch.body !== undefined) {
    if (!isPlainRecord(rawPatch.body)) return { ok: false, error: 'formatPatch.body 必须为对象' }
    const b = rawPatch.body
    if (b.size !== undefined && (typeof b.size !== 'number' || !Number.isFinite(b.size) || b.size < 6 || b.size > 72)) {
      return { ok: false, error: 'formatPatch.body.size 必须为 6–72 之间的数字（pt）' }
    }
    if (b.align !== undefined && (typeof b.align !== 'string' || !VALID_TEXT_ALIGNS.has(b.align))) {
      return { ok: false, error: 'formatPatch.body.align 仅支持 left | center | right | both | justify' }
    }
    patch.body = b as unknown as DocFormatRecord['body']
    sectionSet.add('body')
    changedLabels.push('正文(body)')
  }

  if ('headings' in rawPatch && rawPatch.headings !== undefined) {
    if (!Array.isArray(rawPatch.headings) || rawPatch.headings.length === 0) {
      return { ok: false, error: 'formatPatch.headings 必须为非空数组' }
    }
    for (let i = 0; i < rawPatch.headings.length; i += 1) {
      const h = rawPatch.headings[i]
      if (!isPlainRecord(h) || typeof h.level !== 'number' || typeof h.font !== 'string' || typeof h.size !== 'number') {
        return { ok: false, error: `formatPatch.headings[${i}] 须包含合法的 level、font 与 size` }
      }
    }
    patch.headings = rawPatch.headings as unknown as DocFormatRecord['headings']
    sectionSet.add('headings')
    changedLabels.push('标题样式(headings)')
  }

  if ('headingNumbering' in rawPatch && rawPatch.headingNumbering !== undefined) {
    if (typeof rawPatch.headingNumbering !== 'string' || !VALID_HEADING_NUMBERINGS.has(rawPatch.headingNumbering)) {
      return {
        ok: false,
        error: `formatPatch.headingNumbering 仅支持 ${[...VALID_HEADING_NUMBERINGS].join(' | ')}`,
      }
    }
    patch.headingNumbering = rawPatch.headingNumbering as DocFormatRecord['headingNumbering']
    sectionSet.add('headings')
    changedLabels.push('标题编号(headingNumbering)')
  }

  if ('table' in rawPatch && rawPatch.table !== undefined) {
    if (!isPlainRecord(rawPatch.table)) return { ok: false, error: 'formatPatch.table 必须为对象' }
    const t = rawPatch.table
    if (t.style !== undefined && (typeof t.style !== 'string' || !VALID_TABLE_STYLES.has(t.style))) {
      return { ok: false, error: 'formatPatch.table.style 仅支持 doubleOuter | grid | threeLine | borderless' }
    }
    if (t.size !== undefined && (typeof t.size !== 'number' || !Number.isFinite(t.size) || t.size < 6 || t.size > 72)) {
      return { ok: false, error: 'formatPatch.table.size 必须为 6–72 之间的数字（pt）' }
    }
    patch.table = t as unknown as DocFormatRecord['table']
    sectionSet.add('table')
    changedLabels.push('表格(table)')
  }

  if ('image' in rawPatch && rawPatch.image !== undefined) {
    if (!isPlainRecord(rawPatch.image)) return { ok: false, error: 'formatPatch.image 必须为对象' }
    const img = { ...rawPatch.image }
    if ('pageRules' in img && img.pageRules !== undefined) {
      if (!Array.isArray(img.pageRules)) {
        return { ok: false, error: 'formatPatch.image.pageRules 必须为数组（传 [] 表示清空规则）' }
      }
      for (let i = 0; i < img.pageRules.length; i += 1) {
        const item = img.pageRules[i]
        if (!isPlainRecord(item)) {
          return { ok: false, error: `formatPatch.image.pageRules[${i}] 必须为对象` }
        }
        const pat = typeof item.pattern === 'string' ? item.pattern.trim() : ''
        if (pat === '') {
          return { ok: false, error: `formatPatch.image.pageRules[${i}].pattern 不能为空` }
        }
        if (item.target !== undefined && item.target !== 'image' && item.target !== 'table' && item.target !== 'both') {
          return { ok: false, error: `formatPatch.image.pageRules[${i}].target 仅支持 image | table | both` }
        }
        if (item.size !== undefined && item.size !== 'A3' && item.size !== 'A4') {
          return { ok: false, error: `formatPatch.image.pageRules[${i}].size 仅支持 A3 | A4` }
        }
        if (item.orientation !== undefined && item.orientation !== 'landscape' && item.orientation !== 'portrait') {
          return { ok: false, error: `formatPatch.image.pageRules[${i}].orientation 仅支持 landscape | portrait` }
        }
      }
      img.pageRules = normalizePageRules(img.pageRules)
    }
    patch.image = img as unknown as DocFormatRecord['image']
    sectionSet.add('media')
    changedLabels.push('pageRules' in rawPatch.image ? '图片与独立成页规则(image.pageRules)' : '图片(image)')
  }

  if ('figureCaption' in rawPatch && rawPatch.figureCaption !== undefined) {
    if (!isPlainRecord(rawPatch.figureCaption)) return { ok: false, error: 'formatPatch.figureCaption 必须为对象' }
    patch.figureCaption = rawPatch.figureCaption as unknown as DocFormatRecord['figureCaption']
    sectionSet.add('media')
    changedLabels.push('图注(figureCaption)')
  }

  if ('tableCaption' in rawPatch && rawPatch.tableCaption !== undefined) {
    if (!isPlainRecord(rawPatch.tableCaption)) return { ok: false, error: 'formatPatch.tableCaption 必须为对象' }
    patch.tableCaption = rawPatch.tableCaption as unknown as DocFormatRecord['tableCaption']
    sectionSet.add('media')
    changedLabels.push('表注(tableCaption)')
  }

  if ('overrides' in rawPatch) {
    hasExplicitOverrides = true
    if (rawPatch.overrides !== null && rawPatch.overrides !== undefined && !Array.isArray(rawPatch.overrides)) {
      return { ok: false, error: 'formatPatch.overrides 必须为模块名数组或 null' }
    }
    patch.overrides = normalizeFormatOverrides(rawPatch.overrides)
    changedLabels.push('覆写范围(overrides)')
  }

  const touchedSections = FORMAT_SECTION_KEYS.filter((k) => sectionSet.has(k))
  return {
    ok: true,
    data: { patch, touchedSections, changedLabels, hasExplicitOverrides },
  }
}

function buildProjectFormatReadView(
  deps: HostToolsDeps,
  assetRoot: string,
  projectDir: string,
  board: Board,
): ProjectFormatReadView {
  ensureFormatLibrary(assetRoot)
  let scenario: Scenario | null = null
  try {
    scenario = deps.resolveScenario?.(board) ?? resolveBoardScenario(board, deps.scenarioRoots)
  } catch { /* ignore */ }
  const scenarioFormatId = scenario?.docFormatId ?? null
  const projectFormatId = readProjectFormatId(projectDir)
  const projectOverrides = readProjectFormatOverrides(projectDir)
  const baseFormat = resolveBaseFormat(assetRoot, projectDir, scenarioFormatId ?? undefined)
  const effective = resolveEffectiveFormat(assetRoot, projectDir, scenarioFormatId ?? undefined)
  const resolvedHeader = resolveHeaderForFormat(
    effective,
    projectDir,
    board,
    undefined,
    undefined,
    scenario != null ? { resolveEffectiveForm: (_b, unit) => effectiveFormOf(scenario, unit) ?? unit.form ?? null } : undefined,
  )
  const cleanHeaderOverride = sanitizeProjectHeaderOverride(projectOverrides?.header, baseFormat.header)
  const cleanFooterOverride = sanitizeProjectFooterOverride(projectOverrides?.footer, baseFormat.footer)
  const hasHeaderOverride = hasEffectiveHeaderOverride(projectOverrides?.header, baseFormat.header)
  const hasFooterOverride = cleanFooterOverride != null && Object.keys(cleanFooterOverride).length > 0
  const customSections = listProjectCustomSections(projectOverrides, baseFormat)
  const hasCustomOverrides = customSections.length > 0
  const defaultId = readDefaultFormatId(assetRoot)
  const effectiveDetail = buildSerializedDetailFromEffective(effective, {
    isDefault: effective.id === defaultId,
    builtin: effective.builtin === true,
    overrides: effective.overrides != null ? [...effective.overrides] : undefined,
  })
  const availableFormats: ProjectFormatAvailableItem[] = listFormats(assetRoot).map((f) => ({
    id: f.id,
    name: f.name,
    isDefault: f.isDefault === true,
  }))
  return {
    projectFormatId,
    scenarioFormatId,
    effectiveFormatId: effective.id,
    effectiveFormatName: effective.name,
    resolvedHeaderText: resolvedHeader?.text ?? '',
    hasHeaderOverride,
    hasFooterOverride,
    hasCustomOverrides,
    customSections,
    ...(cleanHeaderOverride != null ? { headerOverride: cleanHeaderOverride } : {}),
    ...(cleanFooterOverride != null ? { footerOverride: cleanFooterOverride } : {}),
    effectiveFormat: effectiveDetail,
    availableFormats,
    hint: PROJECT_FORMAT_ACTION_HINT,
  }
}

/** 渲染项目级合稿格式摘要（供 `solution_project_action` render 复用） */
export function renderProjectFormatMarkdown(pf: ProjectFormatReadView): string {
  const eff = pf.effectiveFormat
  const m = eff.page.margins
  const bindSource = pf.projectFormatId != null
    ? `项目独立绑定（${pf.projectFormatId}）`
    : (pf.scenarioFormatId != null ? `跟随场景默认（${pf.scenarioFormatId}）` : '跟随全局默认')
  const customDesc = pf.hasCustomOverrides
    ? `已定制 ${pf.customSections.length} 项（${pf.customSections.map((k) => FORMAT_SECTION_LABELS[k] ?? k).join('、')}，仅影响本项目）`
    : '无（完全继承基准格式）'
  const lines: string[] = [
    `- 当前生效格式：《${pf.effectiveFormatName}》（${pf.effectiveFormatId}）｜来源：${bindSource}`,
    `- 项目专属定制：${customDesc}`,
    `- 页面设置：${eff.page.size} ${orientationLabel(eff.page.orientation)}｜边距（cm）上 ${m.top} / 下 ${m.bottom} / 左 ${m.left} / 右 ${m.right}｜页码 ${eff.page.pageNumber}`,
    `- 正文与标题：正文 ${eff.body.font} ${eff.body.size}pt（行距 ${eff.body.lineSpacing ?? 1.5} 倍）｜标题编号 ${headingNumberingLabel(eff.headingNumbering)}`,
    `- 表格样式：${tableStyleLabel(eff.table.style)}（${eff.table.style}）｜字体 ${eff.table.font ?? eff.body.font} ${eff.table.size ?? 10.5}pt`,
    `- 实际页眉：${eff.header.enabled === false ? '关闭' : (pf.resolvedHeaderText || eff.header.text || '（空）')}${pf.hasHeaderOverride ? '（已设置项目级页眉覆盖）' : ''}`,
    `- 实际页脚：${eff.footer.enabled === false ? '关闭' : `页码${eff.footer.pageNumber ? '开' : '关'}${eff.footer.text ? ` · ${eff.footer.text}` : ''}`}${pf.hasFooterOverride ? '（已设置项目级页脚覆盖）' : ''}`,
  ]
  const rules = eff.image.pageRules
  if (rules.length === 0) {
    lines.push('- 独立成页规则（image.pageRules）：无（0 条）')
  } else {
    lines.push(`- 独立成页规则（image.pageRules，共 ${rules.length} 条）：`)
    for (const r of rules.slice(0, 8)) {
      lines.push(`  - ${formatRuleBrief(r)}`)
    }
  }
  if (pf.availableFormats.length > 0) {
    lines.push(
      `- 全局可用格式（${pf.availableFormats.length} 套）：${pf.availableFormats.map((f) => `${f.id}（${f.name}${f.isDefault ? '·默认' : ''}）`).join('、')}`,
    )
  }
  if (pf.hint) {
    lines.push('', `> ${pf.hint}`)
  }
  return lines.join('\n')
}

/** 处理 `solution_project_action` 的项目合稿格式读写动作（`read_format` / `edit_format`） */
export async function handleProjectFormatAction(
  ctx: ProjectFormatActionContext,
  args: ProjectFormatActionArgs,
): Promise<Record<string, unknown>> {
  const { deps, exec, projectDir, projectName, board } = ctx
  const action = args.action
  const assetRoot = hostAssetRootOf(deps)
  ensureFormatLibrary(assetRoot)

  if (action === 'read_format') {
    const projectFormat = buildProjectFormatReadView(deps, assetRoot, projectDir, board)
    const preview = `已读取项目《${projectName}》当前生效合稿格式：《${projectFormat.effectiveFormatName}》（${projectFormat.effectiveFormatId}）`
    return {
      ok: true,
      action,
      needsConfirmation: false,
      project: projectDir,
      name: projectName,
      projectFormat,
      preview,
    }
  }

  // action === 'edit_format'
  const hasFormatChange = args.resetFormat === true || args.formatId !== undefined
  const hasResetOverrides = args.resetOverrides === true
  const hasRawHeaderChange = args.header !== undefined
  const hasRawFooterChange = args.footer !== undefined
  const hasFormatPatch = args.formatPatch !== undefined
  if (!hasFormatChange && !hasRawHeaderChange && !hasRawFooterChange && !hasFormatPatch && !hasResetOverrides) {
    return {
      ok: false,
      action,
      project: projectDir,
      name: projectName,
      error: 'edit_format 至少需要传入 formatId、resetFormat、formatPatch、resetOverrides、header 或 footer 之一',
    }
  }

  let targetFormatId: string | null | undefined
  let targetFormatName = ''
  if (hasFormatChange) {
    const rawId = args.resetFormat === true
      ? ''
      : (args.formatId === null ? '' : String(args.formatId ?? '').trim())
    if (rawId === '') {
      targetFormatId = null
      targetFormatName = '跟随场景/全局默认'
    } else {
      const hit = resolveFormatRecord(assetRoot, rawId)
      if (hit == null) {
        const avail = listFormats(assetRoot).map((f) => `${f.id}（${f.name}）`).slice(0, 12).join('、')
        return {
          ok: false,
          action,
          project: projectDir,
          name: projectName,
          error: `全局格式库中未找到合稿格式「${rawId}」${avail !== '' ? `；可用格式：${avail}` : ''}`,
        }
      }
      targetFormatId = hit.id
      targetFormatName = `${hit.name}（${hit.id}）`
    }
  }

  let customPatch: ProjectCustomFormatPatch | undefined
  let patchHeader: Partial<DocFormatRecord['header']> | undefined
  let patchFooter: Partial<DocFormatRecord['footer']> | undefined
  let patchChangedLabels: string[] = []
  if (hasFormatPatch) {
    const pv = sanitizeFormatPatch(args.formatPatch)
    if (!pv.ok) {
      return { ok: false, action, project: projectDir, name: projectName, error: pv.error }
    }
    const p = pv.data.patch
    const nextCustom: ProjectCustomFormatPatch = {}
    if (p.page !== undefined) nextCustom.page = p.page
    if (p.toc !== undefined) nextCustom.toc = p.toc
    if (p.body !== undefined) nextCustom.body = p.body
    if (p.headings !== undefined) nextCustom.headings = p.headings
    if (p.headingNumbering !== undefined) nextCustom.headingNumbering = p.headingNumbering
    if (p.table !== undefined) nextCustom.table = p.table
    if (p.image !== undefined) nextCustom.image = p.image
    if (p.figureCaption !== undefined) nextCustom.figureCaption = p.figureCaption
    if (p.tableCaption !== undefined) nextCustom.tableCaption = p.tableCaption
    if (p.header !== undefined) patchHeader = p.header
    if (p.footer !== undefined) patchFooter = p.footer
    if (Object.keys(nextCustom).length > 0) customPatch = nextCustom
    patchChangedLabels = pv.data.changedLabels
    if (customPatch == null && patchHeader == null && patchFooter == null) {
      return {
        ok: false,
        action,
        project: projectDir,
        name: projectName,
        error: 'formatPatch 未包含可写入的项目版式模块（支持 page/toc/body/headings/headingNumbering/table/image/figureCaption/tableCaption/header/footer）',
      }
    }
  }

  let validatedHeader: Partial<DocFormatRecord['header']> | null | undefined = patchHeader
  if (hasRawHeaderChange) {
    if (args.header === null) {
      validatedHeader = null
    } else {
      const hv = validateHeaderPatch(args.header, 'header')
      if (!hv.ok) {
        return { ok: false, action, project: projectDir, name: projectName, error: hv.error }
      }
      validatedHeader = patchHeader != null ? { ...patchHeader, ...hv.value } : hv.value
    }
  }

  let validatedFooter: Partial<DocFormatRecord['footer']> | null | undefined = patchFooter
  if (hasRawFooterChange) {
    if (args.footer === null) {
      validatedFooter = null
    } else {
      const fv = validateFooterPatch(args.footer, 'footer')
      if (!fv.ok) {
        return { ok: false, action, project: projectDir, name: projectName, error: fv.error }
      }
      validatedFooter = patchFooter != null ? { ...patchFooter, ...fv.value } : fv.value
    }
  }

  const hasHeaderChange = validatedHeader !== undefined
  const hasFooterChange = validatedFooter !== undefined
  const hasCustomChange = customPatch != null

  const beforeView = buildProjectFormatReadView(deps, assetRoot, projectDir, board)
  const autoClearOldOverrides = hasFormatChange && !hasHeaderChange && !hasFooterChange && !hasCustomChange && beforeView.hasCustomOverrides

  const guard = checkLibraryConfirmGuard(
    exec,
    'project:edit_format',
    {
      projectDir,
      hasFormatChange,
      targetFormatId: targetFormatId ?? null,
      hasResetOverrides,
      hasHeaderChange,
      header: validatedHeader ?? null,
      hasFooterChange,
      footer: validatedFooter ?? null,
      hasCustomChange,
      custom: customPatch ?? null,
    },
    args.confirmed === true,
    args.confirmToken,
    buildConfirmTargetKey('edit_format', projectDir),
  )

  const changeParts: string[] = []
  const confirmDetails: string[] = [`项目：${projectName}`]
  if (hasResetOverrides) {
    changeParts.push('清空本项目全部专属格式定制（恢复继承基准格式）')
    confirmDetails.push('重置定制：清空本项目全部专属格式定制（header/footer/custom），恢复完全继承基准格式')
  }
  if (hasFormatChange) {
    const beforeBind = beforeView.projectFormatId != null
      ? `${beforeView.effectiveFormatName}（${beforeView.projectFormatId}）`
      : `跟随默认（当前：${beforeView.effectiveFormatName}）`
    changeParts.push(`绑定格式：${beforeBind} → ${targetFormatName}`)
    confirmDetails.push(`绑定格式：${beforeBind} → ${targetFormatName}`)
    if (autoClearOldOverrides) {
      confirmDetails.push('覆写联动：切换格式时自动清除旧项目专属定制，避免锁死新格式模板')
    }
  }
  if (hasCustomChange && !hasResetOverrides) {
    const desc = `项目专属版式定制（${patchChangedLabels.join('、')}）`
    changeParts.push(desc)
    confirmDetails.push(`专属模块：${patchChangedLabels.join('、')}`)
  }
  if (hasHeaderChange && !hasResetOverrides) {
    const desc = validatedHeader === null
      ? '清空项目级页眉覆盖（恢复跟随绑定格式）'
      : `设置项目级页眉覆盖（${JSON.stringify(validatedHeader)}）`
    changeParts.push(desc)
    confirmDetails.push(`页眉：${desc}`)
  }
  if (hasFooterChange && !hasResetOverrides) {
    const desc = validatedFooter === null
      ? '清空项目级页脚覆盖（恢复跟随绑定格式）'
      : `设置项目级页脚覆盖（${JSON.stringify(validatedFooter)}）`
    changeParts.push(desc)
    confirmDetails.push(`页脚：${desc}`)
  }
  confirmDetails.push('隔离说明：仅影响当前项目（_源/格式.json），不会修改全局格式库')

  if (!guard.ok) {
    const confirmSummary = `修改项目「${projectName}」合稿格式配置`.slice(0, 80)
    const preview = `将修改项目《${projectName}》合稿格式（${changeParts.join('；')}；仅影响本项目，不修改全局格式库）${confirmBlockSuffix(guard)}`
    const uiAction: ChatUiAction = {
      kind: 'confirm_action',
      label: '确认修改项目合稿格式',
      confirmToken: guard.confirmToken,
      confirmSummary,
      confirmDetails,
      confirmPreview: preview.slice(0, 160),
      confirmStatus: 'pending',
    }
    return {
      ok: true,
      action,
      needsConfirmation: true,
      confirmToken: guard.confirmToken,
      project: projectDir,
      name: projectName,
      preview,
      uiAction,
    }
  }

  let scenarioFormatId: string | undefined
  try {
    const scenario = deps.resolveScenario?.(board) ?? resolveBoardScenario(board, deps.scenarioRoots)
    scenarioFormatId = scenario?.docFormatId
  } catch { /* ignore */ }

  try {
    await withLock(projectDir, () => {
      if (hasResetOverrides) {
        writeProjectFormatOverrides(projectDir, { resetAll: true })
      }
      if (hasFormatChange) {
        // 与 POST /assemble/format 保持一致：切换格式且未显式传入覆写时自动清除旧项目专属覆写
        if (!hasHeaderChange && !hasFooterChange && !hasCustomChange) {
          writeProjectFormatOverrides(projectDir, { resetAll: true })
        } else {
          if (!hasHeaderChange) writeProjectFormatOverrides(projectDir, { header: null })
          if (!hasCustomChange) writeProjectFormatOverrides(projectDir, { custom: null })
        }
        const nextId = targetFormatId ?? null
        const snapshot = nextId != null ? readEffectiveFormatById(assetRoot, nextId) : null
        writeProjectFormatId(projectDir, nextId, snapshot)
      }
      if (!hasResetOverrides && (hasHeaderChange || hasFooterChange || hasCustomChange)) {
        const baseForWrite = resolveBaseFormat(assetRoot, projectDir, scenarioFormatId)
        writeProjectFormatOverrides(
          projectDir,
          {
            ...(hasHeaderChange ? { header: validatedHeader } : {}),
            ...(hasFooterChange ? { footer: validatedFooter } : {}),
            ...(hasCustomChange ? { custom: customPatch } : {}),
          },
          baseForWrite,
        )
      }
    })
  } catch (e) {
    return {
      ok: false,
      action,
      project: projectDir,
      name: projectName,
      error: '保存项目合稿格式失败：' + (e instanceof Error ? e.message : String(e)),
    }
  }

  invalidateStateSnapshot(projectDir)
  emitImEvent(projectDir, { type: 'thread_updated', boardChanged: true })
  try { deps.cloudDaemon?.notifyLocalProjectWrite(projectDir) } catch { /* ignore */ }

  const afterView = buildProjectFormatReadView(deps, assetRoot, projectDir, board)
  const preview = `已更新项目《${projectName}》合稿格式（当前生效：《${afterView.effectiveFormatName}》；${changeParts.join('；')}）`
  const uiAction: ChatUiAction = {
    kind: 'open_view',
    view: 'assemble',
    label: `打开「${projectName}」合稿预览`,
    project: projectDir,
    name: projectName,
  }
  return {
    ok: true,
    action,
    needsConfirmation: false,
    project: projectDir,
    name: projectName,
    projectFormat: afterView,
    preview,
    uiAction,
  }
}

/** 全局格式库查询（支持列表速览与按 id/名称展开完整详情） */
export function queryLibraryFormats(
  assetRoot: string,
  opts: { id?: string; keyword?: string; offset: number; limit: number; maxChars: number },
): Record<string, unknown> {
  ensureFormatLibrary(assetRoot)
  const targetId = String(opts.id ?? '').trim()
  if (targetId !== '') {
    const rec = resolveFormatRecord(assetRoot, targetId)
    if (rec == null) {
      const sample = listFormats(assetRoot).slice(0, 12).map((f) => `${f.id}（${f.name}）`).join('、')
      return {
        ok: false,
        kind: 'formats',
        error: `全局合稿格式库中未找到格式「${targetId}」${sample !== '' ? `；可选格式参考：${sample}` : ''}`,
        total: 0,
        shown: 0,
        items: [],
      }
    }
    const detailObj = serializeFormatDetail(assetRoot, rec)
    const rendered = renderFormatDetailMarkdown(detailObj)
    const truncated = rendered.length > opts.maxChars
    const shownContent = truncated ? rendered.slice(0, opts.maxChars) : rendered
    const quickMeta = summarizeFormatQuickMeta(assetRoot, rec.id)
    return {
      ok: true,
      kind: 'formats',
      total: 1,
      shown: 1,
      items: [{
        id: detailObj.id,
        name: detailObj.name,
        summary: [detailObj.description, quickMeta].filter((s) => Boolean(s)).join('｜').slice(0, 180),
        isDefault: detailObj.isDefault,
        updatedAt: detailObj.updatedAt,
      }],
      detail: {
        ...detailObj,
        content: shownContent,
        totalChars: rendered.length,
        truncated,
      },
    }
  }

  const kw = String(opts.keyword ?? '').trim().toLowerCase()
  let formats = listFormats(assetRoot)
  if (kw !== '') {
    formats = formats.filter((f) =>
      f.name.toLowerCase().includes(kw)
      || f.id.toLowerCase().includes(kw)
      || String(f.description ?? '').toLowerCase().includes(kw),
    )
  }
  const sliced = formats.slice(opts.offset, opts.offset + opts.limit)
  return {
    ok: true,
    kind: 'formats',
    total: formats.length,
    shown: sliced.length,
    offset: opts.offset,
    items: sliced.map((f) => {
      const quickMeta = summarizeFormatQuickMeta(assetRoot, f.id)
      const summary = [String(f.description ?? '').trim(), quickMeta].filter((s) => s !== '').join('｜')
      return {
        id: f.id,
        name: f.name,
        ...(summary !== '' ? { summary: summary.slice(0, 200) } : {}),
        isDefault: f.isDefault === true,
        updatedAt: f.updatedAt,
      }
    }),
  }
}

/** 处理 `solution_library_action` 的全局格式库写操作（`create_format` / `update_format` / `set_default_format`，无删除） */
export async function handleLibraryFormatAction(
  deps: HostToolsDeps,
  args: LibraryFormatActionArgs,
  exec: unknown,
): Promise<Record<string, unknown>> {
  const action = args.action
  const assetRoot = hostAssetRootOf(deps)
  ensureFormatLibrary(assetRoot)

  if (action === 'create_format') {
    const name = String(args.title ?? args.name ?? '').trim()
    if (name === '') {
      return { ok: false, action, error: 'create_format 需要提供非空的 title（新格式名称）' }
    }
    if (name.length > FORMAT_NAME_MAX_LEN) {
      return { ok: false, action, error: `格式名称最长 ${FORMAT_NAME_MAX_LEN} 个字` }
    }

    const dupRef = String(args.duplicateFrom ?? '').trim()
    let baseRec: DocFormatRecord | null = null
    if (dupRef !== '') {
      baseRec = resolveFormatRecord(assetRoot, dupRef)
      if (baseRec == null) {
        const sample = listFormats(assetRoot).slice(0, 12).map((f) => `${f.id}（${f.name}）`).join('、')
        return {
          ok: false,
          action,
          error: `基线格式 duplicateFrom「${dupRef}」不存在${sample !== '' ? `；可选格式：${sample}` : ''}`,
        }
      }
    }

    const sanitized = sanitizeFormatPatch(args.formatPatch)
    if (!sanitized.ok) {
      return { ok: false, action, error: sanitized.error }
    }
    const desc = typeof args.description === 'string' ? args.description.trim() : undefined

    const guard = checkLibraryConfirmGuard(
      exec,
      action,
      {
        name,
        description: desc ?? null,
        duplicateFrom: baseRec?.id ?? null,
        formatPatch: sanitized.data.patch,
      },
      args.confirmed === true,
      args.confirmToken,
      buildConfirmTargetKey('library_format_create', assetRoot, name),
    )

    const baseLabel = baseRec != null ? `复制自《${baseRec.name}》（${baseRec.id}）` : `基于当前全局默认格式《${readDefaultFormat(assetRoot).name}》`
    const customSummary = sanitized.data.changedLabels.length > 0
      ? `自定义模块：${sanitized.data.changedLabels.join('、')}`
      : '使用基线默认全部参数'
    const pageRulesPreview = Array.isArray(sanitized.data.patch.image?.pageRules)
      ? `（含 ${sanitized.data.patch.image.pageRules.length} 条独立成页规则）`
      : ''

    if (!guard.ok) {
      const confirmDetails: string[] = [
        `新建格式名称：${name}`,
        `基线模板：${baseLabel}`,
        ...(desc ? [`简介：${desc}`] : []),
        `${customSummary}${pageRulesPreview}`,
      ]
      if (Array.isArray(sanitized.data.patch.image?.pageRules) && sanitized.data.patch.image.pageRules.length > 0) {
        for (const r of sanitized.data.patch.image.pageRules.slice(0, 5)) {
          confirmDetails.push(`规则：${formatRuleBrief(r)}`)
        }
      }
      const preview = `将在全局合稿格式库中新建格式《${name}》（${baseLabel}；${customSummary}${pageRulesPreview}）${confirmBlockSuffix(guard)}`
      const uiAction: ChatUiAction = {
        kind: 'confirm_action',
        label: '确认新建全局合稿格式',
        confirmToken: guard.confirmToken,
        confirmSummary: `新建全局合稿格式「${name}」`.slice(0, 80),
        confirmDetails,
        confirmPreview: preview.slice(0, 160),
        confirmStatus: 'pending',
      }
      return {
        ok: true,
        action,
        needsConfirmation: true,
        confirmToken: guard.confirmToken,
        title: name,
        changed: sanitized.data.changedLabels,
        preview,
        uiAction,
      }
    }

    try {
      let item: DocFormatRecord
      if (baseRec != null) {
        const cloned = duplicateFormat(assetRoot, baseRec.id, name)
        const patchToApply: Partial<DocFormatRecord> = {
          ...(desc !== undefined ? { description: desc } : {}),
          ...sanitized.data.patch,
        }
        // 若复制自按模块覆写格式且新改了其他模块，把新增模块并入 overrides 以确保生效
        if (
          !sanitized.data.hasExplicitOverrides
          && cloned.overrides != null
          && sanitized.data.touchedSections.length > 0
        ) {
          patchToApply.overrides = normalizeFormatOverrides([
            ...cloned.overrides,
            ...sanitized.data.touchedSections,
          ])
        }
        item = Object.keys(patchToApply).length > 0
          ? updateFormat(assetRoot, cloned.id, patchToApply)
          : cloned
      } else {
        item = createFormat(assetRoot, {
          ...sanitized.data.patch,
          name,
          ...(desc !== undefined ? { description: desc } : {}),
        })
      }
      try { deps.cloudDaemon?.notifyLocalAssetsWrite?.() } catch { /* ignore */ }
      deps.log?.('host tool library action', { action, formatId: item.id, title: item.name })
      return {
        ok: true,
        action,
        needsConfirmation: false,
        formatId: item.id,
        title: item.name,
        changed: sanitized.data.changedLabels,
        preview: `已在全局合稿格式库中新建格式《${item.name}》（${item.id}）`,
        uiAction: {
          kind: 'open_manager',
          label: `在格式管理中查看「${item.name}」`,
          manager: 'formats',
        },
      }
    } catch (e) {
      return { ok: false, action, error: e instanceof Error ? e.message : String(e) }
    }
  }

  if (action === 'update_format') {
    const ref = String(args.formatId ?? '').trim()
    if (ref === '') {
      return { ok: false, action, error: 'update_format 需要提供 formatId（目标全局格式 ID 或精确名称）' }
    }
    const hit = resolveFormatRecord(assetRoot, ref)
    if (hit == null) {
      const sample = listFormats(assetRoot).slice(0, 12).map((f) => `${f.id}（${f.name}）`).join('、')
      return {
        ok: false,
        action,
        error: `全局合稿格式库中未找到格式「${ref}」${sample !== '' ? `；可选格式：${sample}` : ''}`,
      }
    }

    const rawName = typeof args.title === 'string' ? args.title : (typeof args.name === 'string' ? args.name : undefined)
    const nextName = rawName !== undefined ? rawName.trim() : undefined
    if (nextName !== undefined) {
      if (nextName === '') return { ok: false, action, error: '格式名称不能为空' }
      if (nextName.length > FORMAT_NAME_MAX_LEN) {
        return { ok: false, action, error: `格式名称最长 ${FORMAT_NAME_MAX_LEN} 个字` }
      }
    }
    const nextDesc = typeof args.description === 'string' ? args.description.trim() : undefined
    const sanitized = sanitizeFormatPatch(args.formatPatch)
    if (!sanitized.ok) {
      return { ok: false, action, error: sanitized.error }
    }

    const hasPatchFields = Object.keys(sanitized.data.patch).length > 0
    if (nextName === undefined && nextDesc === undefined && !hasPatchFields) {
      return {
        ok: false,
        action,
        error: 'update_format 至少需要提供 title、description 或 formatPatch 之一',
      }
    }

    const willChange: string[] = [
      ...(nextName !== undefined && nextName !== hit.name ? ['名称'] : []),
      ...(nextDesc !== undefined && nextDesc !== (hit.description ?? '') ? ['简介'] : []),
      ...sanitized.data.changedLabels,
    ]
    if (willChange.length === 0) willChange.push('格式参数')

    const beforeDetail = serializeFormatDetail(assetRoot, hit)
    const finalPatch: Partial<DocFormatRecord> = {
      ...(nextName !== undefined ? { name: nextName } : {}),
      ...(nextDesc !== undefined ? { description: nextDesc } : {}),
      ...sanitized.data.patch,
    }
    if (
      !beforeDetail.isDefault
      && !sanitized.data.hasExplicitOverrides
      && hit.overrides != null
      && sanitized.data.touchedSections.length > 0
    ) {
      finalPatch.overrides = normalizeFormatOverrides([
        ...hit.overrides,
        ...sanitized.data.touchedSections,
      ])
    }

    const guard = checkLibraryConfirmGuard(
      exec,
      action,
      { formatId: hit.id, patch: finalPatch },
      args.confirmed === true,
      args.confirmToken,
      buildConfirmTargetKey('library_format', assetRoot, hit.id),
    )

    if (!guard.ok) {
      const diffSummary: string[] = [
        `目标格式：《${hit.name}》（${hit.id}${beforeDetail.isDefault ? '，当前全局默认' : ''}）`,
        `变更模块：${willChange.join('、')}`,
      ]
      if (nextName !== undefined && nextName !== hit.name) {
        diffSummary.push(`名称：${hit.name} → ${nextName}`)
      }
      if (sanitized.data.patch.page != null) {
        const nextSize = sanitized.data.patch.page.size ?? beforeDetail.page.size
        const nextOri = sanitized.data.patch.page.orientation ?? beforeDetail.page.orientation
        diffSummary.push(`页面：${beforeDetail.page.size} ${orientationLabel(beforeDetail.page.orientation)} → ${nextSize} ${orientationLabel(nextOri)}`)
      }
      if (sanitized.data.patch.table != null) {
        const nextStyle = sanitized.data.patch.table.style ?? beforeDetail.table.style
        const nextSize = sanitized.data.patch.table.size ?? beforeDetail.table.size
        diffSummary.push(`表格：${tableStyleLabel(beforeDetail.table.style)} ${beforeDetail.table.size ?? '-'}pt → ${tableStyleLabel(nextStyle)} ${nextSize ?? '-'}pt`)
      }
      if (sanitized.data.patch.image?.pageRules != null) {
        const beforeCount = beforeDetail.image.pageRules.length
        const afterRules = sanitized.data.patch.image.pageRules
        diffSummary.push(`独立成页规则：${beforeCount} 条 → ${afterRules.length} 条`)
        for (const r of afterRules.slice(0, 5)) {
          diffSummary.push(`  - ${formatRuleBrief(r)}`)
        }
      }
      diffSummary.push('影响提示：修改全局格式会影响所有绑定该格式且未覆盖的项目')

      const preview = `将修改全局合稿格式《${hit.name}》（${hit.id}）的${willChange.join('、')}。注意：修改全局格式会影响所有绑定该格式且未覆盖的项目。${confirmBlockSuffix(guard)}`
      const uiAction: ChatUiAction = {
        kind: 'confirm_action',
        label: '确认修改全局合稿格式',
        confirmToken: guard.confirmToken,
        confirmSummary: `修改全局合稿格式「${hit.name}」`.slice(0, 80),
        confirmDetails: diffSummary,
        confirmPreview: preview.slice(0, 160),
        confirmStatus: 'pending',
      }
      return {
        ok: true,
        action,
        needsConfirmation: true,
        confirmToken: guard.confirmToken,
        formatId: hit.id,
        title: nextName ?? hit.name,
        changed: willChange,
        preview,
        uiAction,
      }
    }

    try {
      const updated = updateFormat(assetRoot, hit.id, finalPatch)
      try { deps.cloudDaemon?.notifyLocalAssetsWrite?.() } catch { /* ignore */ }
      deps.log?.('host tool library action', {
        action,
        formatId: updated.id,
        title: updated.name,
        changed: willChange,
      })
      return {
        ok: true,
        action,
        needsConfirmation: false,
        formatId: updated.id,
        title: updated.name,
        changed: willChange,
        preview: `已更新全局合稿格式《${updated.name}》（${updated.id}；已改：${willChange.join('、')}）`,
        uiAction: {
          kind: 'open_manager',
          label: `在格式管理中查看「${updated.name}」`,
          manager: 'formats',
        },
      }
    } catch (e) {
      return { ok: false, action, error: e instanceof Error ? e.message : String(e) }
    }
  }

  // action === 'set_default_format'
  const ref = String(args.formatId ?? '').trim()
  if (ref === '') {
    return { ok: false, action, error: 'set_default_format 需要提供 formatId（目标全局格式 ID 或精确名称）' }
  }
  const hit = resolveFormatRecord(assetRoot, ref)
  if (hit == null) {
    const sample = listFormats(assetRoot).slice(0, 12).map((f) => `${f.id}（${f.name}）`).join('、')
    return {
      ok: false,
      action,
      error: `全局合稿格式库中未找到格式「${ref}」${sample !== '' ? `；可选格式：${sample}` : ''}`,
    }
  }
  const prevDefault = readDefaultFormat(assetRoot)
  const guard = checkLibraryConfirmGuard(
    exec,
    action,
    { formatId: hit.id },
    args.confirmed === true,
    args.confirmToken,
    buildConfirmTargetKey('library_format_default', assetRoot),
  )
  if (!guard.ok) {
    const confirmDetails: string[] = [
      `当前全局默认：${prevDefault.name}（${prevDefault.id}）`,
      `目标全局默认：${hit.name}（${hit.id}）`,
      '影响提示：将影响所有未单独绑定格式的项目以及按模块继承默认样式的其他格式',
    ]
    const preview = `将把全局默认合稿格式从《${prevDefault.name}》切换为《${hit.name}》（${hit.id}）。注意：将影响所有未单独绑定格式的项目。${confirmBlockSuffix(guard)}`
    const uiAction: ChatUiAction = {
      kind: 'confirm_action',
      label: '确认切换全局默认格式',
      confirmToken: guard.confirmToken,
      confirmSummary: `切换全局默认格式为「${hit.name}」`.slice(0, 80),
      confirmDetails,
      confirmPreview: preview.slice(0, 160),
      confirmStatus: 'pending',
    }
    return {
      ok: true,
      action,
      needsConfirmation: true,
      confirmToken: guard.confirmToken,
      formatId: hit.id,
      title: hit.name,
      preview,
      uiAction,
    }
  }

  try {
    const updated = setDefaultFormat(assetRoot, hit.id)
    try { deps.cloudDaemon?.notifyLocalAssetsWrite?.() } catch { /* ignore */ }
    deps.log?.('host tool library action', { action, formatId: updated.id, title: updated.name })
    return {
      ok: true,
      action,
      needsConfirmation: false,
      formatId: updated.id,
      title: updated.name,
      preview: `已将全局默认合稿格式设为《${updated.name}》（${updated.id}）`,
      uiAction: {
        kind: 'open_manager',
        label: `在格式管理中查看「${updated.name}」`,
        manager: 'formats',
      },
    }
  } catch (e) {
    return { ok: false, action, error: e instanceof Error ? e.message : String(e) }
  }
}
