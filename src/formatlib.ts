/**
 * 合稿格式库（`<dataRoot>/formats/<id>/format.json`）：内置格式种子、增删改查、项目级主格式覆盖
 * （`_源/格式.json`）与 `DocFormatRecord → DocProfile` 的转换。格式是「字面配置」，不含渲染。
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { join } from 'node:path'

import { writeFileSyncRetry } from './fsretry.js'
import {
  matchImagePageRule,
  matchStandalonePageRule,
  normalizePageRules,
  normalizePageRuleTarget,
  type DocFormatImagePageRule,
  type DocFormatPageRuleTarget,
} from './imagepagerule.js'
import {
  diffFormatOverrides,
  FORMAT_SECTION_KEYS,
  FORMAT_SECTION_LABELS,
  normalizeFormatOverrides,
  resolveEffectiveFormat,
  type FormatSectionKey,
} from './formatmerge.js'

export {
  diffFormatOverrides,
  FORMAT_SECTION_KEYS,
  FORMAT_SECTION_LABELS,
  matchImagePageRule,
  matchStandalonePageRule,
  normalizePageRules,
  normalizePageRuleTarget,
  normalizeFormatOverrides,
  resolveEffectiveFormat,
  type DocFormatImagePageRule,
  type DocFormatPageRuleTarget,
  type FormatSectionKey,
}
import type { DocProfile, DocHeadingStyle } from './docgen.js'
import type {
  HeadingNumberingPreset,
  OoxmlFooterConfig,
  OoxmlHeaderConfig,
  OoxmlTocConfig,
  PageNumberFormat,
  PageOrientation,
  TableStylePreset,
  TextAlign,
} from './ooxml.js'

const FORMAT_LIB_DIR = 'formats'
const PROJECT_FORMAT_REL = '_源/格式.json'

export class FormatLibError extends Error {
  constructor(public status: number, message: string) {
    super(message)
    this.name = 'FormatLibError'
  }
}

export interface DocFormatBody {
  font: string
  westFont?: string
  size: number
  lineSpacing?: number
  lineSpacingRule?: 'auto' | 'exact'
  linePt?: number
  lineRule?: 'auto' | 'exact' | 'atLeast'
  spaceBefore?: number
  spaceAfter?: number
  align?: TextAlign
  firstLineIndent?: number
}

export interface DocFormatHeading {
  level: number
  font: string
  westFont?: string
  size: number
  bold?: boolean
  align?: TextAlign
  spaceBefore?: number
  spaceAfter?: number
  lineSpacing?: number
  linePt?: number
  lineRule?: 'auto' | 'exact' | 'atLeast'
  keepNext?: boolean
  /** 该级标题前强制分页 / 章间分节（1 级标题默认 true） */
  pageBreakBefore?: boolean
}

export interface DocFormatTable {
  style: TableStylePreset
  headerBg?: string
  headerBold?: boolean
  headerAlign?: TextAlign
  font?: string
  westFont?: string
  size?: number
  lineSpacing?: number
  linePt?: number
  lineRule?: 'auto' | 'exact' | 'atLeast'
  align?: TextAlign
}

export interface DocFormatImage {
  widthPct?: number
  maxHeight?: number
  align?: 'left' | 'center' | 'right'
  /** 独立大图分页与纸张规则（按图名/图注关键词识别，内置种子默认空数组 []，零硬编码） */
  pageRules?: DocFormatImagePageRule[]
}

export interface DocFormatCaption {
  font?: string
  westFont?: string
  size?: number
  bold?: boolean
  align?: TextAlign
  spaceBefore?: number
  spaceAfter?: number
  lineSpacing?: number
}

export interface DocFormatPage {
  size: 'A4' | 'A3'
  orientation: PageOrientation
  margins: { top: number; bottom: number; left: number; right: number }
  pageNumber: PageNumberFormat
  pageNumberStart?: number
}

export interface DocFormatRecord {
  id: string
  name: string
  description?: string
  sourceName?: string
  builtin?: boolean
  /** 显式记录哪些模块由本格式自定义；缺省（undefined）或设为全局默认时视为全量模块生效 */
  overrides?: FormatSectionKey[]
  createdAt: string
  updatedAt: string
  page: DocFormatPage
  header: OoxmlHeaderConfig & { enabled?: boolean }
  footer: OoxmlFooterConfig & { enabled?: boolean }
  toc: OoxmlTocConfig
  body: DocFormatBody
  headings: DocFormatHeading[]
  headingNumbering: HeadingNumberingPreset
  table: DocFormatTable
  image: DocFormatImage
  figureCaption: DocFormatCaption
  tableCaption: DocFormatCaption
}

export interface DocFormatMeta {
  id: string
  name: string
  description?: string
  sourceName?: string
  builtin?: boolean
  isDefault?: boolean
  overrides?: FormatSectionKey[]
  overrideCount?: number
  createdAt: string
  updatedAt: string
  pageSize: string
  orientation: PageOrientation
  headingNumbering: HeadingNumberingPreset
  tableStyle: TableStylePreset
}

export const formatsRoot = (dataRoot: string): string => join(dataRoot, FORMAT_LIB_DIR)
const formatDir = (dataRoot: string, id: string): string => join(formatsRoot(dataRoot), id)
const formatFile = (dataRoot: string, id: string): string => join(formatDir(dataRoot, id), 'format.json')
const defaultMarkerFile = (dataRoot: string): string => join(formatsRoot(dataRoot), '_default.json')

function readJson<T>(file: string): T | null {
  try {
    return JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) as T
  } catch {
    return null
  }
}

function defaultHeadings(font: string, westFont: string): DocFormatHeading[] {
  const sizes = [22, 16, 15, 14, 12, 12, 12, 12, 12]
  return sizes.map((size, idx) => ({
    level: idx + 1,
    font,
    westFont,
    size,
    bold: true,
    align: idx === 0 ? 'center' : 'left',
    spaceBefore: idx === 0 ? 18 : 12,
    spaceAfter: idx === 0 ? 12 : 6,
    lineSpacing: 1.5,
    pageBreakBefore: idx === 0,
  }))
}

export function buildBuiltinFormats(now = new Date().toISOString()): DocFormatRecord[] {
  const techStandard: DocFormatRecord = {
    id: 'seed-tech-standard',
    name: '技术方案标准',
    description: 'A4 纵向、常规页边距、章编号 1-9 级延续、黑体标题 + 仿宋正文、外双内单表、浅蓝表头底纹',
    builtin: true,
    createdAt: now,
    updatedAt: now,
    page: {
      size: 'A4',
      orientation: 'portrait',
      margins: { top: 2.54, bottom: 2.54, left: 3.17, right: 3.17 },
      pageNumber: 'decimal',
      pageNumberStart: 1,
    },
    header: {
      enabled: true,
      text: '{{project.name}}',
      align: 'right',
      font: '宋体',
      westFont: 'Times New Roman',
      size: 9,
      underline: true,
      showOnToc: false,
    },
    footer: {
      enabled: true,
      pageNumber: true,
      text: '',
      align: 'center',
      font: '宋体',
      westFont: 'Times New Roman',
      size: 9,
    },
    toc: {
      enabled: true,
      maxLevel: 3,
      title: '目  录',
      listOfFigures: false,
      listOfTables: false,
    },
    body: {
      font: '仿宋',
      westFont: 'Times New Roman',
      size: 12,
      lineSpacing: 1.5,
      lineSpacingRule: 'auto',
      spaceBefore: 0,
      spaceAfter: 0,
      align: 'both',
      firstLineIndent: 2,
    },
    headings: defaultHeadings('黑体', 'Arial'),
    headingNumbering: 'chapter',
    table: {
      style: 'doubleOuter',
      headerBg: '#D9E2F3',
      headerBold: true,
      headerAlign: 'center',
      font: '宋体',
      westFont: 'Times New Roman',
      size: 10.5,
      lineSpacing: 1.15,
      align: 'left',
    },
    image: {
      widthPct: 85,
      maxHeight: 14,
      align: 'center',
      pageRules: [],
    },
    figureCaption: {
      font: '黑体',
      westFont: 'Times New Roman',
      size: 10.5,
      bold: false,
      align: 'center',
      spaceBefore: 4,
      spaceAfter: 8,
    },
    tableCaption: {
      font: '黑体',
      westFont: 'Times New Roman',
      size: 10.5,
      bold: true,
      align: 'center',
      spaceBefore: 8,
      spaceAfter: 4,
    },
  }

  const generalClean: DocFormatRecord = {
    id: 'seed-general-clean',
    name: '通用简洁',
    description: 'A4 纵向、全数字编号、微软雅黑标题 + 宋体正文、三线表',
    builtin: true,
    createdAt: now,
    updatedAt: now,
    page: {
      size: 'A4',
      orientation: 'portrait',
      margins: { top: 2.54, bottom: 2.54, left: 2.54, right: 2.54 },
      pageNumber: 'decimal',
      pageNumberStart: 1,
    },
    header: {
      enabled: false,
      text: '{{project.name}}',
      align: 'right',
      font: '微软雅黑',
      westFont: 'Calibri',
      size: 9,
      underline: false,
      showOnToc: false,
    },
    footer: {
      enabled: true,
      pageNumber: true,
      text: '',
      align: 'center',
      font: '宋体',
      westFont: 'Calibri',
      size: 9,
    },
    toc: {
      enabled: true,
      maxLevel: 3,
      title: '目录',
      listOfFigures: false,
      listOfTables: false,
    },
    body: {
      font: '宋体',
      westFont: 'Calibri',
      size: 11,
      lineSpacing: 1.35,
      lineSpacingRule: 'auto',
      spaceBefore: 0,
      spaceAfter: 4,
      align: 'left',
      firstLineIndent: 2,
    },
    headings: defaultHeadings('微软雅黑', 'Calibri'),
    headingNumbering: 'numeric',
    table: {
      style: 'threeLine',
      headerBg: '',
      headerBold: true,
      headerAlign: 'center',
      font: '宋体',
      westFont: 'Calibri',
      size: 10,
      lineSpacing: 1.15,
      align: 'left',
    },
    image: {
      widthPct: 80,
      maxHeight: 14,
      align: 'center',
      pageRules: [],
    },
    figureCaption: {
      font: '宋体',
      westFont: 'Calibri',
      size: 10,
      bold: false,
      align: 'center',
      spaceBefore: 4,
      spaceAfter: 8,
    },
    tableCaption: {
      font: '宋体',
      westFont: 'Calibri',
      size: 10,
      bold: true,
      align: 'center',
      spaceBefore: 8,
      spaceAfter: 4,
    },
  }

  return [techStandard, generalClean]
}

export function ensureFormatLibrary(stateDir: string): void {
  const root = formatsRoot(stateDir)
  mkdirSync(root, { recursive: true })
  const seededMarker = join(root, '_seeded')
  if (existsSync(seededMarker)) return

  const builtins = buildBuiltinFormats()
  for (const rec of builtins) {
    const dir = formatDir(stateDir, rec.id)
    mkdirSync(dir, { recursive: true })
    if (!existsSync(formatFile(stateDir, rec.id))) {
      writeFileSyncRetry(formatFile(stateDir, rec.id), JSON.stringify(rec, null, 2), 'utf8')
    }
  }
  writeFileSyncRetry(seededMarker, new Date().toISOString(), 'utf8')
}

function toMeta(rec: DocFormatRecord, defaultId: string): DocFormatMeta {
  const isDefault = rec.id === defaultId
  const overrides = isDefault ? undefined : normalizeFormatOverrides(rec.overrides)
  return {
    id: rec.id,
    name: rec.name,
    description: rec.description,
    sourceName: rec.sourceName,
    builtin: rec.builtin,
    isDefault,
    ...(overrides !== undefined ? { overrides } : {}),
    overrideCount: isDefault ? 0 : (overrides === undefined ? FORMAT_SECTION_KEYS.length : overrides.length),
    createdAt: rec.createdAt,
    updatedAt: rec.updatedAt,
    pageSize: rec.page.size,
    orientation: rec.page.orientation,
    headingNumbering: rec.headingNumbering,
    tableStyle: rec.table.style,
  }
}

const BUILTIN_FORMAT_ORDER = new Map<string, number>([
  ['seed-tech-standard', 0],
  ['seed-general-clean', 1],
])

function readAllFormatRecords(dataRoot: string): DocFormatRecord[] {
  ensureFormatLibrary(dataRoot)
  const root = formatsRoot(dataRoot)
  const out: DocFormatRecord[] = []
  for (const name of readdirSync(root)) {
    if (name.startsWith('_') || name.startsWith('.')) continue
    const rec = readJson<DocFormatRecord>(formatFile(dataRoot, name))
    if (rec && rec.id && rec.name) out.push(rec)
  }
  return out.sort((a, b) => {
    if (a.builtin !== b.builtin) return a.builtin ? -1 : 1
    if (a.builtin && b.builtin) {
      const oa = BUILTIN_FORMAT_ORDER.get(a.id) ?? 99
      const ob = BUILTIN_FORMAT_ORDER.get(b.id) ?? 99
      if (oa !== ob) return oa - ob
    }
    return a.createdAt.localeCompare(b.createdAt)
  })
}

export function readDefaultFormatId(dataRoot: string): string {
  ensureFormatLibrary(dataRoot)
  const marker = readJson<{ defaultId?: string }>(defaultMarkerFile(dataRoot))
  const saved = typeof marker?.defaultId === 'string' ? marker.defaultId.trim() : ''
  if (saved !== '' && readFormat(dataRoot, saved) != null) return saved
  if (readFormat(dataRoot, 'ke-yan-chu-she') != null) return 'ke-yan-chu-she'
  const all = readAllFormatRecords(dataRoot)
  return all[0]?.id ?? 'seed-tech-standard'
}

export function readDefaultFormat(dataRoot: string): DocFormatRecord {
  const id = readDefaultFormatId(dataRoot)
  const rec = readFormat(dataRoot, id)
  if (rec != null) {
    if (rec.overrides != null) {
      const { overrides: _drop, ...full } = rec
      return full
    }
    return rec
  }
  return buildBuiltinFormats()[0]
}

export function readEffectiveFormatById(dataRoot: string, id: string): DocFormatRecord | null {
  const rec = readFormat(dataRoot, id)
  if (rec == null) return null
  return resolveEffectiveFormat(rec, readDefaultFormat(dataRoot))
}

export function setDefaultFormat(dataRoot: string, id: string): DocFormatRecord {
  const existing = readFormat(dataRoot, id)
  if (!existing) throw new FormatLibError(404, `格式不存在: ${id}`)
  const prevDefault = readDefaultFormat(dataRoot)
  const resolved = resolveEffectiveFormat(existing, prevDefault)
  const { overrides: _drop, ...full } = resolved
  const next: DocFormatRecord = {
    ...full,
    updatedAt: new Date().toISOString(),
  }
  writeFileSyncRetry(formatFile(dataRoot, id), JSON.stringify(next, null, 2), 'utf8')
  writeFileSyncRetry(
    defaultMarkerFile(dataRoot),
    JSON.stringify({ defaultId: id, updatedAt: next.updatedAt }, null, 2),
    'utf8',
  )
  return next
}

export function listFormats(dataRoot: string): DocFormatMeta[] {
  const defaultId = readDefaultFormatId(dataRoot)
  const recs = readAllFormatRecords(dataRoot)
  const out = recs.map((r) => toMeta(r, defaultId))
  return out.sort((a, b) => {
    if (a.isDefault !== b.isDefault) return a.isDefault ? -1 : 1
    if (a.builtin !== b.builtin) return a.builtin ? -1 : 1
    if (a.builtin && b.builtin) {
      const oa = BUILTIN_FORMAT_ORDER.get(a.id) ?? 99
      const ob = BUILTIN_FORMAT_ORDER.get(b.id) ?? 99
      if (oa !== ob) return oa - ob
    }
    return a.createdAt.localeCompare(b.createdAt)
  })
}

function normalizeFormatImage(img: DocFormatRecord['image']): DocFormatRecord['image'] {
  return {
    ...img,
    ...(Array.isArray(img.pageRules) ? { pageRules: normalizePageRules(img.pageRules) } : {}),
  }
}

/** 将提取/草稿形态的排版参数按默认内置基线补全为完整合法的 `DocFormatRecord`（纯函数、无落盘副作用） */
export function normalizeDocFormat(
  input: Partial<DocFormatRecord> | null | undefined,
  base: DocFormatRecord = buildBuiltinFormats()[0],
): DocFormatRecord {
  const src = input ?? {}
  const updatedAt = typeof src.updatedAt === 'string' && src.updatedAt.trim() !== '' ? src.updatedAt : base.updatedAt
  const createdAt = typeof src.createdAt === 'string' && src.createdAt.trim() !== '' ? src.createdAt : updatedAt
  const id = typeof src.id === 'string' && src.id.trim() !== '' ? src.id.trim() : 'extracted-docx-format'
  const name = typeof src.name === 'string' && src.name.trim() !== '' ? src.name.trim() : base.name
  const headings: DocFormatHeading[] = Array.isArray(src.headings) && src.headings.length > 0
    ? src.headings.map((hd, idx) => ({
      ...(base.headings[idx] ?? base.headings[base.headings.length - 1]),
      ...hd,
      level: typeof hd.level === 'number' && Number.isFinite(hd.level) ? hd.level : idx + 1,
    }))
    : base.headings.map((hd) => ({ ...hd }))
  return {
    ...base,
    ...src,
    id,
    name,
    builtin: false,
    createdAt,
    updatedAt,
    page: {
      ...base.page,
      ...src.page,
      margins: { ...base.page.margins, ...src.page?.margins },
    },
    header: { ...base.header, ...src.header },
    footer: { ...base.footer, ...src.footer },
    toc: { ...base.toc, ...src.toc },
    body: { ...base.body, ...src.body },
    headings,
    headingNumbering: src.headingNumbering ?? base.headingNumbering,
    table: { ...base.table, ...src.table },
    image: normalizeFormatImage({ ...base.image, ...src.image }),
    figureCaption: { ...base.figureCaption, ...src.figureCaption },
    tableCaption: { ...base.tableCaption, ...src.tableCaption },
  }
}

export function readFormat(dataRoot: string, id: string): DocFormatRecord | null {
  ensureFormatLibrary(dataRoot)
  if (!id || id.includes('/') || id.includes('\\') || id.includes('..')) return null
  const rec = readJson<DocFormatRecord>(formatFile(dataRoot, id))
  if (rec == null) return null
  return rec.image != null ? { ...rec, image: normalizeFormatImage(rec.image) } : rec
}

function newFormatId(): string {
  return `fmt-${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`
}

export function createFormat(
  dataRoot: string,
  input: Partial<DocFormatRecord> & { name: string },
): DocFormatRecord {
  ensureFormatLibrary(dataRoot)
  const name = (input.name ?? '').trim()
  if (!name) throw new FormatLibError(400, '格式名称不能为空')

  const base = readDefaultFormat(dataRoot)
  const now = new Date().toISOString()
  const id = input.id && !input.id.startsWith('seed-') ? input.id : newFormatId()
  const dir = formatDir(dataRoot, id)
  if (existsSync(dir)) throw new FormatLibError(409, `格式 ID 已存在: ${id}`)
  const normalizedOverrides = normalizeFormatOverrides(input.overrides)

  const rec: DocFormatRecord = {
    ...base,
    ...input,
    id,
    name,
    builtin: false,
    ...(normalizedOverrides !== undefined ? { overrides: normalizedOverrides } : {}),
    createdAt: now,
    updatedAt: now,
    page: { ...base.page, ...input.page, margins: { ...base.page.margins, ...input.page?.margins } },
    header: { ...base.header, ...input.header },
    footer: { ...base.footer, ...input.footer },
    toc: { ...base.toc, ...input.toc },
    body: { ...base.body, ...input.body },
    headings: Array.isArray(input.headings) && input.headings.length > 0 ? input.headings : base.headings,
    table: { ...base.table, ...input.table },
    image: normalizeFormatImage({ ...base.image, ...input.image }),
    figureCaption: { ...base.figureCaption, ...input.figureCaption },
    tableCaption: { ...base.tableCaption, ...input.tableCaption },
  }
  if (normalizedOverrides === undefined) delete rec.overrides

  mkdirSync(dir, { recursive: true })
  writeFileSyncRetry(formatFile(dataRoot, id), JSON.stringify(rec, null, 2), 'utf8')
  return rec
}

export function updateFormat(
  dataRoot: string,
  id: string,
  patch: Partial<DocFormatRecord>,
): DocFormatRecord {
  const existing = readFormat(dataRoot, id)
  if (!existing) throw new FormatLibError(404, `格式不存在: ${id}`)

  const isDefault = id === readDefaultFormatId(dataRoot)
  const nextOverrides = isDefault
    ? undefined
    : ('overrides' in patch ? normalizeFormatOverrides(patch.overrides) : normalizeFormatOverrides(existing.overrides))

  const updated: DocFormatRecord = {
    ...existing,
    ...patch,
    id: existing.id,
    createdAt: existing.createdAt,
    updatedAt: new Date().toISOString(),
    page: {
      ...existing.page,
      ...patch.page,
      margins: { ...existing.page.margins, ...patch.page?.margins },
    },
    header: { ...existing.header, ...patch.header },
    footer: { ...existing.footer, ...patch.footer },
    toc: { ...existing.toc, ...patch.toc },
    body: { ...existing.body, ...patch.body },
    headings: Array.isArray(patch.headings) && patch.headings.length > 0 ? patch.headings : existing.headings,
    table: { ...existing.table, ...patch.table },
    image: normalizeFormatImage({ ...existing.image, ...patch.image }),
    figureCaption: { ...existing.figureCaption, ...patch.figureCaption },
    tableCaption: { ...existing.tableCaption, ...patch.tableCaption },
  }
  if (nextOverrides !== undefined) updated.overrides = nextOverrides
  else delete updated.overrides
  if (!updated.name.trim()) throw new FormatLibError(400, '格式名称不能为空')

  writeFileSyncRetry(formatFile(dataRoot, id), JSON.stringify(updated, null, 2), 'utf8')
  return updated
}

export function deleteFormat(dataRoot: string, id: string): void {
  const existing = readFormat(dataRoot, id)
  if (!existing) throw new FormatLibError(404, `格式不存在: ${id}`)
  if (id === readDefaultFormatId(dataRoot)) throw new FormatLibError(400, '当前默认样式不可删除，请先将其他格式设为默认')
  if (readAllFormatRecords(dataRoot).length <= 1) throw new FormatLibError(400, '至少需保留一套合稿格式，无法删除最后一套')
  rmSync(formatDir(dataRoot, id), { recursive: true, force: true })
}

export function duplicateFormat(dataRoot: string, id: string, newName?: string): DocFormatRecord {
  const existing = readFormat(dataRoot, id)
  if (!existing) throw new FormatLibError(404, `格式不存在: ${id}`)
  const name = (newName ?? '').trim() || `${existing.name}（副本）`
  const { id: _oldId, builtin: _b, createdAt: _c, updatedAt: _u, ...rest } = existing
  return createFormat(dataRoot, { ...rest, name })
}

export function formatRecordToDocProfile(rec: DocFormatRecord): DocProfile {
  const heading: DocHeadingStyle[] = rec.headings.map((h) => ({
    level: h.level,
    font: h.font,
    size: h.size,
    bold: h.bold,
    spaceBefore: h.spaceBefore,
    spaceAfter: h.spaceAfter,
    ...(h.pageBreakBefore != null ? { pageBreakBefore: h.pageBreakBefore } : {}),
  }))
  return {
    page: {
      size: rec.page.size,
      margins: { ...rec.page.margins },
    },
    body: {
      font: rec.body.font,
      size: rec.body.size,
      line: rec.body.lineSpacing,
      firstLineIndent: rec.body.firstLineIndent,
    },
    heading,
    toc: {
      enabled: rec.toc.enabled,
      maxLevel: rec.toc.maxLevel,
      title: rec.toc.title,
    },
    header: rec.header.enabled ? { ...rec.header } : undefined,
    footer: {
      pageNumber: rec.footer.pageNumber ?? (rec.page.pageNumber !== 'none'),
      text: rec.footer.text ?? '',
    },
    caption: {
      font: rec.figureCaption.font ?? rec.tableCaption.font,
      size: rec.figureCaption.size ?? rec.tableCaption.size,
    },
    tableText: {
      font: rec.table.font,
      size: rec.table.size,
    },
    table: {
      threeLine: rec.table.style === 'threeLine',
      headerBold: rec.table.headerBold ?? true,
    },
  }
}

export type ProjectCustomFieldKey =
  | 'page'
  | 'toc'
  | 'body'
  | 'headings'
  | 'headingNumbering'
  | 'table'
  | 'image'
  | 'figureCaption'
  | 'tableCaption'

export const PROJECT_CUSTOM_FIELD_KEYS: readonly ProjectCustomFieldKey[] = [
  'page',
  'toc',
  'body',
  'headings',
  'headingNumbering',
  'table',
  'image',
  'figureCaption',
  'tableCaption',
]

export interface ProjectCustomFormatFields {
  page?: Partial<Omit<DocFormatPage, 'margins'>> & { margins?: Partial<DocFormatPage['margins']> }
  toc?: Partial<DocFormatRecord['toc']>
  body?: Partial<DocFormatBody>
  headings?: DocFormatHeading[]
  headingNumbering?: HeadingNumberingPreset
  table?: Partial<DocFormatTable>
  image?: Partial<DocFormatImage>
  figureCaption?: Partial<DocFormatCaption>
  tableCaption?: Partial<DocFormatCaption>
}

export type ProjectCustomFormatPatch = {
  [K in ProjectCustomFieldKey]?: ProjectCustomFormatFields[K] | null
}

export interface ProjectFormatOverrides {
  formatId?: string
  header?: Partial<DocFormatRecord['header']>
  footer?: Partial<DocFormatRecord['footer']>
  /** 项目专属全模块定制（除 header/footer 外全部格式模块，仅影响当前项目，绝不污染全局格式库） */
  custom?: ProjectCustomFormatFields
  /** 项目级完整版式快照（用于跨机交接时本机格式库缺对应 formatId 时的零污染兜底） */
  snapshot?: DocFormatRecord
  updatedAt?: string
}

const VALID_HEADING_NUMBERING_SET = new Set<string>([
  'chapter',
  'chapterMixed',
  'chapterNumeric',
  'official',
  'numeric',
  'none',
])

function isPlainObj(v: unknown): v is Record<string, unknown> {
  return v != null && typeof v === 'object' && !Array.isArray(v)
}

function stableCanon(val: unknown): string {
  if (val === null || val === undefined) return 'null'
  if (typeof val !== 'object') return JSON.stringify(val)
  if (Array.isArray(val)) return '[' + val.map((x) => stableCanon(x)).join(',') + ']'
  const entries = Object.entries(val as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  return '{' + entries.map(([k, v]) => JSON.stringify(k) + ':' + stableCanon(v)).join(',') + '}'
}

function mergePageField(
  base: DocFormatPage,
  patch: ProjectCustomFormatFields['page'],
): DocFormatPage {
  if (!patch) return { ...base, margins: { ...base.margins } }
  return {
    ...base,
    ...patch,
    margins: {
      ...base.margins,
      ...(patch.margins ?? {}),
    },
  }
}

function mergeTocField(
  base: DocFormatRecord['toc'],
  patch: ProjectCustomFormatFields['toc'],
): DocFormatRecord['toc'] {
  if (!patch) return { ...base }
  const next: DocFormatRecord['toc'] = {
    ...base,
    ...patch,
  }
  if (patch.footer !== undefined) {
    next.footer = { ...(base.footer ?? {}), ...patch.footer }
  } else if (base.footer !== undefined) {
    next.footer = { ...base.footer }
  }
  if (patch.styles !== undefined) {
    next.styles = {
      ...(base.styles ?? {}),
      ...patch.styles,
      ...(patch.styles.heading !== undefined
        ? { heading: { ...(base.styles?.heading ?? {}), ...patch.styles.heading } }
        : (base.styles?.heading !== undefined ? { heading: { ...base.styles.heading } } : {})),
      ...(Array.isArray(patch.styles.levels)
        ? { levels: patch.styles.levels.map((l) => ({ ...l })) }
        : (Array.isArray(base.styles?.levels) ? { levels: base.styles.levels.map((l) => ({ ...l })) } : {})),
      ...(patch.styles.figureTable !== undefined
        ? { figureTable: { ...(base.styles?.figureTable ?? {}), ...patch.styles.figureTable } }
        : (base.styles?.figureTable !== undefined ? { figureTable: { ...base.styles.figureTable } } : {})),
      ...(patch.styles.pageNumber !== undefined
        ? { pageNumber: { ...(base.styles?.pageNumber ?? {}), ...patch.styles.pageNumber } }
        : (base.styles?.pageNumber !== undefined ? { pageNumber: { ...base.styles.pageNumber } } : {})),
    }
  }
  return next
}

function mergeImageField(
  base: DocFormatImage,
  patch: ProjectCustomFormatFields['image'],
): DocFormatImage {
  if (!patch) {
    return {
      ...base,
      ...(Array.isArray(base.pageRules) ? { pageRules: normalizePageRules(base.pageRules) } : {}),
    }
  }
  const merged: DocFormatImage = {
    ...base,
    ...patch,
  }
  if (Array.isArray(patch.pageRules)) {
    const norm = normalizePageRules(patch.pageRules)
    if (norm.length > 0 || Array.isArray(base.pageRules)) merged.pageRules = norm
    else delete merged.pageRules
  } else if (Array.isArray(base.pageRules)) {
    merged.pageRules = normalizePageRules(base.pageRules)
  }
  return merged
}

function normalizeImageForCompare(img: DocFormatImage): Record<string, unknown> {
  return {
    ...img,
    pageRules: normalizePageRules(img.pageRules),
  }
}

/** 清洗并校验项目专属 `custom` 全模块覆写对象；传入 `baseFormat` 时自动剔除与基准完全一致的冗余模块 */
export function sanitizeProjectCustomOverrides(
  raw?: unknown,
  baseFormat?: DocFormatRecord | null,
): ProjectCustomFormatFields | undefined {
  if (!isPlainObj(raw)) return undefined
  const clean: ProjectCustomFormatFields = {}

  if (isPlainObj(raw.page)) {
    const p = raw.page
    const nextPage: NonNullable<ProjectCustomFormatFields['page']> = {}
    if (p.size === 'A4' || p.size === 'A3') nextPage.size = p.size
    if (p.orientation === 'portrait' || p.orientation === 'landscape') nextPage.orientation = p.orientation
    if (p.pageNumber === 'none' || p.pageNumber === 'lowerRoman' || p.pageNumber === 'upperRoman' || p.pageNumber === 'decimal') {
      nextPage.pageNumber = p.pageNumber
    }
    if (typeof p.pageNumberStart === 'number' && Number.isFinite(p.pageNumberStart) && p.pageNumberStart >= 1) {
      nextPage.pageNumberStart = Math.round(p.pageNumberStart)
    }
    if (isPlainObj(p.margins)) {
      const m: Partial<DocFormatPage['margins']> = {}
      for (const side of ['top', 'bottom', 'left', 'right'] as const) {
        const v = p.margins[side]
        if (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 15) m[side] = v
      }
      if (Object.keys(m).length > 0) nextPage.margins = m
    }
    if (Object.keys(nextPage).length > 0) clean.page = nextPage
  }

  if (isPlainObj(raw.toc)) {
    const t = { ...(raw.toc as Partial<DocFormatRecord['toc']>) }
    if (isPlainObj(t.footer)) t.footer = { ...t.footer }
    if (isPlainObj(t.styles)) {
      t.styles = {
        ...t.styles,
        ...(isPlainObj(t.styles.heading) ? { heading: { ...t.styles.heading } } : {}),
        ...(Array.isArray(t.styles.levels) ? { levels: t.styles.levels.filter(isPlainObj).map((l) => ({ ...l })) } : {}),
        ...(isPlainObj(t.styles.figureTable) ? { figureTable: { ...t.styles.figureTable } } : {}),
        ...(isPlainObj(t.styles.pageNumber) ? { pageNumber: { ...t.styles.pageNumber } } : {}),
      }
    }
    if (Object.keys(t).length > 0) clean.toc = t
  }

  if (isPlainObj(raw.body) && Object.keys(raw.body).length > 0) {
    clean.body = { ...(raw.body as Partial<DocFormatBody>) }
  }

  if (Array.isArray(raw.headings)) {
    const valid = raw.headings
      .filter((h): h is DocFormatHeading => isPlainObj(h) && typeof h.level === 'number' && typeof h.font === 'string' && typeof h.size === 'number')
      .map((h) => ({ ...h }))
    if (valid.length > 0) clean.headings = valid
  }

  if (typeof raw.headingNumbering === 'string' && VALID_HEADING_NUMBERING_SET.has(raw.headingNumbering)) {
    clean.headingNumbering = raw.headingNumbering as HeadingNumberingPreset
  }

  if (isPlainObj(raw.table) && Object.keys(raw.table).length > 0) {
    clean.table = { ...(raw.table as Partial<DocFormatTable>) }
  }

  if (isPlainObj(raw.image)) {
    const img: Partial<DocFormatImage> = {}
    const src = raw.image
    if (typeof src.widthPct === 'number' && Number.isFinite(src.widthPct) && src.widthPct > 0) img.widthPct = src.widthPct
    if (typeof src.maxHeight === 'number' && Number.isFinite(src.maxHeight) && src.maxHeight > 0) img.maxHeight = src.maxHeight
    if (src.align === 'left' || src.align === 'center' || src.align === 'right') img.align = src.align
    if ('pageRules' in src && src.pageRules !== undefined) {
      img.pageRules = normalizePageRules(src.pageRules)
    }
    if (Object.keys(img).length > 0) clean.image = img
  }

  if (isPlainObj(raw.figureCaption) && Object.keys(raw.figureCaption).length > 0) {
    clean.figureCaption = { ...(raw.figureCaption as Partial<DocFormatCaption>) }
  }

  if (isPlainObj(raw.tableCaption) && Object.keys(raw.tableCaption).length > 0) {
    clean.tableCaption = { ...(raw.tableCaption as Partial<DocFormatCaption>) }
  }

  if (baseFormat != null) {
    if (clean.page != null && stableCanon(mergePageField(baseFormat.page, clean.page)) === stableCanon(baseFormat.page)) {
      delete clean.page
    }
    if (clean.toc != null && stableCanon(mergeTocField(baseFormat.toc, clean.toc)) === stableCanon(baseFormat.toc)) {
      delete clean.toc
    }
    if (clean.body != null && stableCanon({ ...baseFormat.body, ...clean.body }) === stableCanon(baseFormat.body)) {
      delete clean.body
    }
    if (clean.headings != null && stableCanon(clean.headings) === stableCanon(baseFormat.headings)) {
      delete clean.headings
    }
    if (clean.headingNumbering != null && clean.headingNumbering === baseFormat.headingNumbering) {
      delete clean.headingNumbering
    }
    if (clean.table != null && stableCanon({ ...baseFormat.table, ...clean.table }) === stableCanon(baseFormat.table)) {
      delete clean.table
    }
    if (clean.image != null && stableCanon(normalizeImageForCompare(mergeImageField(baseFormat.image, clean.image))) === stableCanon(normalizeImageForCompare(baseFormat.image))) {
      delete clean.image
    }
    if (clean.figureCaption != null && stableCanon({ ...baseFormat.figureCaption, ...clean.figureCaption }) === stableCanon(baseFormat.figureCaption)) {
      delete clean.figureCaption
    }
    if (clean.tableCaption != null && stableCanon({ ...baseFormat.tableCaption, ...clean.tableCaption }) === stableCanon(baseFormat.tableCaption)) {
      delete clean.tableCaption
    }
  }

  return Object.keys(clean).length > 0 ? clean : undefined
}

/** 将项目专属覆写（`custom` + `header` + `footer`）叠加到基准格式上，仅返回新对象、绝不修改全局格式 */
export function applyProjectOverridesToFormat(
  base: DocFormatRecord,
  overrides?: ProjectFormatOverrides | null,
): DocFormatRecord {
  if (overrides == null) return base
  const custom = sanitizeProjectCustomOverrides(overrides.custom)
  const cleanHeader = sanitizeProjectHeaderOverride(overrides.header, base.header)
  const cleanFooter = sanitizeProjectFooterOverride(overrides.footer, base.footer)
  if (custom == null && cleanHeader == null && cleanFooter == null) return base
  return {
    ...base,
    page: custom?.page != null ? mergePageField(base.page, custom.page) : { ...base.page, margins: { ...base.page.margins } },
    toc: custom?.toc != null ? mergeTocField(base.toc, custom.toc) : { ...base.toc },
    body: custom?.body != null ? { ...base.body, ...custom.body } : { ...base.body },
    headings: custom?.headings != null ? custom.headings.map((h) => ({ ...h })) : base.headings.map((h) => ({ ...h })),
    headingNumbering: custom?.headingNumbering ?? base.headingNumbering,
    table: custom?.table != null ? { ...base.table, ...custom.table } : { ...base.table },
    image: custom?.image != null ? mergeImageField(base.image, custom.image) : mergeImageField(base.image, undefined),
    figureCaption: custom?.figureCaption != null ? { ...base.figureCaption, ...custom.figureCaption } : { ...base.figureCaption },
    tableCaption: custom?.tableCaption != null ? { ...base.tableCaption, ...custom.tableCaption } : { ...base.tableCaption },
    header: cleanHeader != null ? { ...base.header, ...cleanHeader } : { ...base.header },
    footer: cleanFooter != null ? { ...base.footer, ...cleanFooter } : { ...base.footer },
  }
}

/** 汇总当前项目相对基准格式实际存在差异的定制模块列表（含 header/footer 与 custom 全模块） */
export function listProjectCustomSections(
  overrides: ProjectFormatOverrides | null | undefined,
  baseFormat: DocFormatRecord,
): FormatSectionKey[] {
  if (overrides == null) return []
  const eff = applyProjectOverridesToFormat(baseFormat, overrides)
  const normBase: DocFormatRecord = {
    ...baseFormat,
    image: { ...baseFormat.image, pageRules: normalizePageRules(baseFormat.image.pageRules) },
  }
  const normEff: DocFormatRecord = {
    ...eff,
    image: { ...eff.image, pageRules: normalizePageRules(eff.image.pageRules) },
  }
  return diffFormatOverrides(normEff, normBase)
}

export function isValidFormatSnapshot(raw: unknown): raw is DocFormatRecord {
  if (raw == null || typeof raw !== 'object' || Array.isArray(raw)) return false
  const r = raw as Record<string, unknown>
  return (
    typeof r.id === 'string' && r.id.trim() !== ''
    && typeof r.name === 'string' && r.name.trim() !== ''
    && r.page != null && typeof r.page === 'object'
    && r.body != null && typeof r.body === 'object'
    && Array.isArray(r.headings)
  )
}

export function readProjectFormatOverrides(project: string): ProjectFormatOverrides | null {
  const file = join(project, PROJECT_FORMAT_REL)
  const data = readJson<Record<string, unknown>>(file)
  if (data == null || typeof data !== 'object') return null
  const out: ProjectFormatOverrides = {}
  if (typeof data.formatId === 'string' && data.formatId.trim() !== '') out.formatId = data.formatId.trim()
  if (data.header != null && typeof data.header === 'object') out.header = data.header as Partial<DocFormatRecord['header']>
  if (data.footer != null && typeof data.footer === 'object') out.footer = data.footer as Partial<DocFormatRecord['footer']>
  const custom = sanitizeProjectCustomOverrides(data.custom)
  if (custom != null) out.custom = custom
  if (isValidFormatSnapshot(data.snapshot)) out.snapshot = data.snapshot
  if (typeof data.updatedAt === 'string') out.updatedAt = data.updatedAt
  return out
}

/**
 * 清洗项目级页眉覆写对象：
 *  - 丢弃 `text`/`font`/`westFont` 等空字符串或空白值（关闭页眉的唯一语义是 `enabled: false`，绝不允许 `text: ""` 吞掉全局页眉模板）；
 *  - 若传入基准格式的 `baseHeader`，自动剔除与基准格式完全一致的冗余字段；
 *  - 清洗后为空对象时返回 `undefined`。
 */
export function sanitizeProjectHeaderOverride(
  raw?: Partial<DocFormatRecord['header']> | null,
  baseHeader?: DocFormatRecord['header'],
): Partial<DocFormatRecord['header']> | undefined {
  if (raw == null || typeof raw !== 'object') return undefined
  const clean: Partial<DocFormatRecord['header']> = {}
  if (typeof raw.enabled === 'boolean') clean.enabled = raw.enabled
  if (typeof raw.text === 'string' && raw.text.trim() !== '') clean.text = raw.text
  if (raw.align === 'left' || raw.align === 'center' || raw.align === 'right') clean.align = raw.align
  if (typeof raw.font === 'string' && raw.font.trim() !== '') clean.font = raw.font.trim()
  if (typeof raw.westFont === 'string' && raw.westFont.trim() !== '') clean.westFont = raw.westFont.trim()
  if (typeof raw.size === 'number' && Number.isFinite(raw.size) && raw.size > 0) clean.size = raw.size
  if (typeof raw.underline === 'boolean') clean.underline = raw.underline
  if (typeof raw.showOnToc === 'boolean') clean.showOnToc = raw.showOnToc

  if (baseHeader != null) {
    if (clean.enabled !== undefined && clean.enabled === (baseHeader.enabled ?? true)) delete clean.enabled
    if (clean.text !== undefined && clean.text.trim() === String(baseHeader.text ?? '').trim()) delete clean.text
    if (clean.align !== undefined && clean.align === (baseHeader.align ?? 'center')) delete clean.align
    if (clean.font !== undefined && clean.font === (baseHeader.font ?? '')) delete clean.font
    if (clean.westFont !== undefined && clean.westFont === (baseHeader.westFont ?? '')) delete clean.westFont
    if (clean.size !== undefined && clean.size === baseHeader.size) delete clean.size
    if (clean.underline !== undefined && clean.underline === (baseHeader.underline ?? true)) delete clean.underline
    if (clean.showOnToc !== undefined && clean.showOnToc === (baseHeader.showOnToc ?? false)) delete clean.showOnToc
  }
  return Object.keys(clean).length > 0 ? clean : undefined
}

/**
 * 清洗项目级页脚覆写对象：丢弃空字符串字段，避免未填写项误覆盖全局格式非空配置。
 */
export function sanitizeProjectFooterOverride(
  raw?: Partial<DocFormatRecord['footer']> | null,
  baseFooter?: DocFormatRecord['footer'],
): Partial<DocFormatRecord['footer']> | undefined {
  if (raw == null || typeof raw !== 'object') return undefined
  const clean: Partial<DocFormatRecord['footer']> = {}
  if (typeof raw.pageNumber === 'boolean') clean.pageNumber = raw.pageNumber
  if (typeof raw.text === 'string' && raw.text.trim() !== '') clean.text = raw.text
  if (typeof raw.font === 'string' && raw.font.trim() !== '') clean.font = raw.font.trim()
  if (typeof raw.westFont === 'string' && raw.westFont.trim() !== '') clean.westFont = raw.westFont.trim()
  if (typeof raw.size === 'number' && Number.isFinite(raw.size) && raw.size > 0) clean.size = raw.size
  if (raw.align === 'left' || raw.align === 'center' || raw.align === 'right') clean.align = raw.align

  if (baseFooter != null) {
    if (clean.pageNumber !== undefined && clean.pageNumber === baseFooter.pageNumber) delete clean.pageNumber
    if (clean.text !== undefined && clean.text.trim() === String(baseFooter.text ?? '').trim()) delete clean.text
    if (clean.font !== undefined && clean.font === (baseFooter.font ?? '')) delete clean.font
    if (clean.westFont !== undefined && clean.westFont === (baseFooter.westFont ?? '')) delete clean.westFont
    if (clean.size !== undefined && clean.size === baseFooter.size) delete clean.size
    if (clean.align !== undefined && clean.align === (baseFooter.align ?? 'center')) delete clean.align
  }
  return Object.keys(clean).length > 0 ? clean : undefined
}

/** 判定项目级页眉覆写是否真正包含有效差异（非空 text、显式 enabled:false 或其它异于基准格式的自定义项） */
export function hasEffectiveHeaderOverride(
  override?: Partial<DocFormatRecord['header']> | null,
  baseHeader?: DocFormatRecord['header'],
): boolean {
  const clean = sanitizeProjectHeaderOverride(override, baseHeader)
  return clean != null && Object.keys(clean).length > 0
}

export function writeProjectFormatOverrides(
  project: string,
  patch: {
    header?: Partial<DocFormatRecord['header']> | null
    footer?: Partial<DocFormatRecord['footer']> | null
    custom?: ProjectCustomFormatPatch | null
    resetAll?: boolean
    snapshot?: DocFormatRecord | null
  },
  baseFormat?: DocFormatRecord | null,
): ProjectFormatOverrides {
  const file = join(project, PROJECT_FORMAT_REL)
  const cur = readProjectFormatOverrides(project) ?? {}
  const nextSnapshot = patch.snapshot === null
    ? undefined
    : patch.snapshot !== undefined
      ? patch.snapshot
      : cur.snapshot

  let nextHeader: Partial<DocFormatRecord['header']> | undefined
  let nextFooter: Partial<DocFormatRecord['footer']> | undefined
  let nextCustom: ProjectCustomFormatFields | undefined

  if (patch.resetAll === true) {
    nextHeader = undefined
    nextFooter = undefined
    nextCustom = undefined
  } else {
    if (patch.header === null) {
      nextHeader = undefined
    } else if (patch.header != null) {
      const merged: Partial<DocFormatRecord['header']> = { ...(cur.header ?? {}), ...patch.header }
      if ('text' in patch.header && (patch.header.text == null || String(patch.header.text).trim() === '')) {
        delete merged.text
      }
      nextHeader = sanitizeProjectHeaderOverride(merged, baseFormat?.header)
    } else if (cur.header != null) {
      nextHeader = sanitizeProjectHeaderOverride(cur.header, baseFormat?.header)
    }

    if (patch.footer === null) {
      nextFooter = undefined
    } else if (patch.footer != null) {
      const merged: Partial<DocFormatRecord['footer']> = { ...(cur.footer ?? {}), ...patch.footer }
      if ('text' in patch.footer && (patch.footer.text == null || String(patch.footer.text).trim() === '')) {
        delete merged.text
      }
      nextFooter = sanitizeProjectFooterOverride(merged, baseFormat?.footer)
    } else if (cur.footer != null) {
      nextFooter = sanitizeProjectFooterOverride(cur.footer, baseFormat?.footer)
    }

    if (patch.custom === null) {
      nextCustom = undefined
    } else if (patch.custom != null) {
      const mergedCustom: ProjectCustomFormatFields = { ...(cur.custom ?? {}) }
      const p = patch.custom
      if ('page' in p) {
        if (p.page === null) delete mergedCustom.page
        else if (p.page != null) {
          mergedCustom.page = {
            ...(mergedCustom.page ?? {}),
            ...p.page,
            ...(p.page.margins != null || mergedCustom.page?.margins != null
              ? { margins: { ...(mergedCustom.page?.margins ?? {}), ...(p.page.margins ?? {}) } }
              : {}),
          }
        }
      }
      if ('toc' in p) {
        if (p.toc === null) delete mergedCustom.toc
        else if (p.toc != null) {
          mergedCustom.toc = {
            ...(mergedCustom.toc ?? {}),
            ...p.toc,
            ...(p.toc.footer != null ? { footer: { ...(mergedCustom.toc?.footer ?? {}), ...p.toc.footer } } : {}),
            ...(p.toc.styles != null ? { styles: { ...(mergedCustom.toc?.styles ?? {}), ...p.toc.styles } } : {}),
          }
        }
      }
      if ('body' in p) {
        if (p.body === null) delete mergedCustom.body
        else if (p.body != null) mergedCustom.body = { ...(mergedCustom.body ?? {}), ...p.body }
      }
      if ('headings' in p) {
        if (p.headings === null) delete mergedCustom.headings
        else if (p.headings != null) mergedCustom.headings = p.headings.map((h) => ({ ...h }))
      }
      if ('headingNumbering' in p) {
        if (p.headingNumbering === null) delete mergedCustom.headingNumbering
        else if (p.headingNumbering != null) mergedCustom.headingNumbering = p.headingNumbering
      }
      if ('table' in p) {
        if (p.table === null) delete mergedCustom.table
        else if (p.table != null) mergedCustom.table = { ...(mergedCustom.table ?? {}), ...p.table }
      }
      if ('image' in p) {
        if (p.image === null) delete mergedCustom.image
        else if (p.image != null) mergedCustom.image = { ...(mergedCustom.image ?? {}), ...p.image }
      }
      if ('figureCaption' in p) {
        if (p.figureCaption === null) delete mergedCustom.figureCaption
        else if (p.figureCaption != null) mergedCustom.figureCaption = { ...(mergedCustom.figureCaption ?? {}), ...p.figureCaption }
      }
      if ('tableCaption' in p) {
        if (p.tableCaption === null) delete mergedCustom.tableCaption
        else if (p.tableCaption != null) mergedCustom.tableCaption = { ...(mergedCustom.tableCaption ?? {}), ...p.tableCaption }
      }
      nextCustom = sanitizeProjectCustomOverrides(mergedCustom, baseFormat)
    } else if (cur.custom != null) {
      nextCustom = sanitizeProjectCustomOverrides(cur.custom, baseFormat)
    }
  }

  if (!cur.formatId && nextHeader == null && nextFooter == null && nextCustom == null && nextSnapshot == null) {
    rmSync(file, { force: true })
    return {}
  }

  const next: ProjectFormatOverrides = {
    ...(cur.formatId ? { formatId: cur.formatId } : {}),
    ...(nextHeader != null ? { header: nextHeader } : {}),
    ...(nextFooter != null ? { footer: nextFooter } : {}),
    ...(nextCustom != null ? { custom: nextCustom } : {}),
    ...(nextSnapshot != null ? { snapshot: nextSnapshot } : {}),
    updatedAt: new Date().toISOString(),
  }
  mkdirSync(join(project, '_源'), { recursive: true })
  writeFileSyncRetry(file, JSON.stringify(next, null, 2), 'utf8')
  return next
}

export function readProjectFormatId(project: string): string | null {
  return readProjectFormatOverrides(project)?.formatId ?? null
}

export function writeProjectFormatId(
  project: string,
  formatId: string | null,
  snapshot?: DocFormatRecord | null,
): void {
  const file = join(project, PROJECT_FORMAT_REL)
  const cur = readProjectFormatOverrides(project)
  const nextSnapshot = snapshot === null
    ? undefined
    : snapshot !== undefined
      ? snapshot
      : (formatId ? cur?.snapshot : undefined)
  if (!formatId && cur?.header == null && cur?.footer == null && cur?.custom == null && nextSnapshot == null) {
    rmSync(file, { force: true })
    return
  }
  const next: ProjectFormatOverrides = {
    ...(formatId ? { formatId } : {}),
    ...(cur?.header != null ? { header: cur.header } : {}),
    ...(cur?.footer != null ? { footer: cur.footer } : {}),
    ...(cur?.custom != null ? { custom: cur.custom } : {}),
    ...(nextSnapshot != null ? { snapshot: nextSnapshot } : {}),
    updatedAt: new Date().toISOString(),
  }
  mkdirSync(join(project, '_源'), { recursive: true })
  writeFileSyncRetry(file, JSON.stringify(next, null, 2), 'utf8')
}
