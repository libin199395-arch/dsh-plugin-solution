/**
 * 合稿格式「默认样式兜底 + 按模块可选覆写」纯函数合并模块（core 层，Node 与浏览器共用，零 Node 依赖）。
 */
import type { DocFormatRecord } from './formatlib.js'
import { normalizePageRules } from './imagepagerule.js'

export type FormatSectionKey = 'page' | 'body' | 'headings' | 'table' | 'media' | 'hf' | 'toc'

export const FORMAT_SECTION_KEYS: readonly FormatSectionKey[] = [
  'page',
  'body',
  'headings',
  'table',
  'media',
  'hf',
  'toc',
]

export const FORMAT_SECTION_LABELS: Record<FormatSectionKey, string> = {
  page: '基础与页面',
  body: '正文',
  headings: '标题',
  table: '表格',
  media: '图片与标注',
  hf: '页眉页脚',
  toc: '目录',
}

const VALID_SECTION_SET = new Set<string>(FORMAT_SECTION_KEYS)

/** 规范化 overrides 数组：undefined/null 保持 undefined（代表全量生效的旧格式或默认样式）；数组按固定顺序去重 */
export function normalizeFormatOverrides(raw: unknown): FormatSectionKey[] | undefined {
  if (raw === undefined || raw === null) return undefined
  if (!Array.isArray(raw)) return undefined
  const seen = new Set<FormatSectionKey>()
  for (const item of raw) {
    if (typeof item === 'string' && VALID_SECTION_SET.has(item)) {
      seen.add(item as FormatSectionKey)
    }
  }
  return FORMAT_SECTION_KEYS.filter((k) => seen.has(k))
}

function cloneToc(toc: DocFormatRecord['toc']): DocFormatRecord['toc'] {
  return {
    ...toc,
    ...(toc.footer != null ? { footer: { ...toc.footer } } : {}),
    ...(toc.styles != null
      ? {
        styles: {
          ...(toc.styles.heading != null ? { heading: { ...toc.styles.heading } } : {}),
          ...(Array.isArray(toc.styles.levels) ? { levels: toc.styles.levels.map((l) => ({ ...l })) } : {}),
          ...(toc.styles.figureTable != null ? { figureTable: { ...toc.styles.figureTable } } : {}),
          ...(toc.styles.pageNumber != null ? { pageNumber: { ...toc.styles.pageNumber } } : {}),
        },
      }
      : {}),
  }
}

function cloneImage(image: DocFormatRecord['image']): DocFormatRecord['image'] {
  return {
    ...image,
    ...(Array.isArray(image.pageRules) ? { pageRules: normalizePageRules(image.pageRules) } : {}),
  }
}

/**
 * 合并单套格式与全局默认样式：
 * - 当 `rec.id === defaultBase.id` 或 `rec.overrides == null` 时直接返回 `rec`（100% 兼容存量旧格式）；
 * - 否则以 `defaultBase` 为底，仅将 `rec.overrides` 声明的模块覆盖上去。
 */
export function resolveEffectiveFormat(
  rec: DocFormatRecord,
  defaultBase: DocFormatRecord,
): DocFormatRecord {
  if (rec.id === defaultBase.id || rec.overrides == null) return rec
  const set = new Set<FormatSectionKey>(rec.overrides)
  const usePage = set.has('page')
  const useBody = set.has('body')
  const useHeadings = set.has('headings')
  const useTable = set.has('table')
  const useMedia = set.has('media')
  const useHf = set.has('hf')
  const useToc = set.has('toc')

  const tocContentSrc = useToc ? rec.toc : defaultBase.toc
  const tocHfSrc = useHf ? rec.toc : defaultBase.toc
  const mergedToc = cloneToc(tocContentSrc)
  if (tocHfSrc.pageNumber !== undefined) mergedToc.pageNumber = tocHfSrc.pageNumber
  else delete mergedToc.pageNumber
  if (tocHfSrc.pageNumberStart !== undefined) mergedToc.pageNumberStart = tocHfSrc.pageNumberStart
  else delete mergedToc.pageNumberStart
  if (tocHfSrc.footer !== undefined) mergedToc.footer = { ...tocHfSrc.footer }
  else delete mergedToc.footer

  return {
    ...rec,
    page: usePage
      ? { ...rec.page, margins: { ...rec.page.margins } }
      : { ...defaultBase.page, margins: { ...defaultBase.page.margins } },
    body: useBody ? { ...rec.body } : { ...defaultBase.body },
    headings: useHeadings
      ? rec.headings.map((h) => ({ ...h }))
      : defaultBase.headings.map((h) => ({ ...h })),
    headingNumbering: useHeadings ? rec.headingNumbering : defaultBase.headingNumbering,
    table: useTable ? { ...rec.table } : { ...defaultBase.table },
    image: useMedia ? cloneImage(rec.image) : cloneImage(defaultBase.image),
    figureCaption: useMedia ? { ...rec.figureCaption } : { ...defaultBase.figureCaption },
    tableCaption: useMedia ? { ...rec.tableCaption } : { ...defaultBase.tableCaption },
    header: useHf ? { ...rec.header } : { ...defaultBase.header },
    footer: useHf ? { ...rec.footer } : { ...defaultBase.footer },
    toc: mergedToc,
  }
}

function stableJson(val: unknown): string {
  if (val === null || val === undefined) return 'null'
  if (typeof val !== 'object') return JSON.stringify(val)
  if (Array.isArray(val)) return '[' + val.map((x) => stableJson(x)).join(',') + ']'
  const entries = Object.entries(val as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  return '{' + entries.map(([k, v]) => JSON.stringify(k) + ':' + stableJson(v)).join(',') + '}'
}

type FormatContentFields = Pick<
  DocFormatRecord,
  'page' | 'body' | 'headings' | 'headingNumbering' | 'table' | 'image' | 'figureCaption' | 'tableCaption' | 'header' | 'footer' | 'toc'
>

function tocHfFieldsOf(toc: DocFormatRecord['toc']): Record<string, unknown> {
  return {
    pageNumber: toc.pageNumber,
    pageNumberStart: toc.pageNumberStart,
    footer: toc.footer,
  }
}

function tocContentFieldsOf(toc: DocFormatRecord['toc']): Record<string, unknown> {
  const { pageNumber: _pn, pageNumberStart: _pns, footer: _ftr, ...rest } = toc
  return rest
}

function normalizeCompareColor(raw: unknown): string {
  if (raw === undefined || raw === null) return ''
  if (typeof raw !== 'string') return String(raw).trim()
  const trimmed = raw.trim()
  if (trimmed === '') return ''
  const m3 = /^#([0-9a-fA-F]{3})$/.exec(trimmed)
  if (m3 != null) {
    const [r, g, b] = m3[1].toUpperCase()
    return `#${r}${r}${g}${g}${b}${b}`
  }
  const m6 = /^#([0-9a-fA-F]{6})$/.exec(trimmed)
  if (m6 != null) {
    return `#${m6[1].toUpperCase()}`
  }
  return trimmed
}

function normalizeTableForCompare(table: DocFormatRecord['table']): Record<string, unknown> {
  return {
    ...table,
    headerBg: normalizeCompareColor(table.headerBg),
  }
}

/** 比对目标格式与默认基线，返回存在实质差异的模块列表（供 Word 提取自动计算 overrides） */
export function diffFormatOverrides(
  candidate: FormatContentFields,
  defaultBase: FormatContentFields,
): FormatSectionKey[] {
  const out: FormatSectionKey[] = []
  if (stableJson(candidate.page) !== stableJson(defaultBase.page)) out.push('page')
  if (stableJson(candidate.body) !== stableJson(defaultBase.body)) out.push('body')
  if (
    candidate.headingNumbering !== defaultBase.headingNumbering
    || stableJson(candidate.headings) !== stableJson(defaultBase.headings)
  ) {
    out.push('headings')
  }
  if (stableJson(normalizeTableForCompare(candidate.table)) !== stableJson(normalizeTableForCompare(defaultBase.table))) {
    out.push('table')
  }
  if (
    stableJson(candidate.image) !== stableJson(defaultBase.image)
    || stableJson(candidate.figureCaption) !== stableJson(defaultBase.figureCaption)
    || stableJson(candidate.tableCaption) !== stableJson(defaultBase.tableCaption)
  ) {
    out.push('media')
  }
  if (
    stableJson(candidate.header) !== stableJson(defaultBase.header)
    || stableJson(candidate.footer) !== stableJson(defaultBase.footer)
    || stableJson(tocHfFieldsOf(candidate.toc)) !== stableJson(tocHfFieldsOf(defaultBase.toc))
  ) {
    out.push('hf')
  }
  if (stableJson(tocContentFieldsOf(candidate.toc)) !== stableJson(tocContentFieldsOf(defaultBase.toc))) {
    out.push('toc')
  }
  return out
}

export interface FormatDirtyCheckInput {
  draft: DocFormatRecord | null
  baseline: DocFormatRecord | null
  isProjectMode: boolean
  projectBaseFormat?: DocFormatRecord | null
  defaultFormat?: DocFormatRecord | null
  isEditingDefault?: boolean
}

/**
 * 判定当前格式草稿相对已加载/已保存基线是否存在实质未保存改动：
 * - 仅点击「自定义」展开查看未改值、展开后收起、同值重选、改后改回原值、颜色大小写/首尾空白等价，均返回 `false`；
 * - 项目专属模式对比当前草稿与基线叠加项目基准后的生效差异；
 * - 全局格式库模式额外识别名称变动及「原已持久化的覆写模块被取消覆写」。
 */
export function hasUnsavedFormatChanges(input: FormatDirtyCheckInput): boolean {
  const { draft, baseline, isProjectMode, projectBaseFormat, defaultFormat, isEditingDefault } = input
  if (draft == null || baseline == null) return false

  if (isProjectMode) {
    const curEff = projectBaseFormat != null
      ? resolveEffectiveFormat({ ...draft, id: '__project_draft__' }, projectBaseFormat)
      : draft
    const baseEff = projectBaseFormat != null
      ? resolveEffectiveFormat({ ...baseline, id: '__project_baseline__' }, projectBaseFormat)
      : baseline
    return diffFormatOverrides(curEff, baseEff).length > 0
  }

  if (draft.name !== baseline.name) return true
  if (isEditingDefault === true) {
    return diffFormatOverrides(draft, baseline).length > 0
  }

  const curEff = defaultFormat != null ? resolveEffectiveFormat(draft, defaultFormat) : draft
  const baseEff = defaultFormat != null ? resolveEffectiveFormat(baseline, defaultFormat) : baseline
  if (diffFormatOverrides(curEff, baseEff).length > 0) return true

  const baseOvr = baseline.overrides == null
    ? new Set<FormatSectionKey>(FORMAT_SECTION_KEYS)
    : new Set<FormatSectionKey>(baseline.overrides)
  const curOvr = draft.overrides == null
    ? new Set<FormatSectionKey>(FORMAT_SECTION_KEYS)
    : new Set<FormatSectionKey>(draft.overrides)
  for (const sec of baseOvr) {
    if (!curOvr.has(sec)) return true
  }
  return false
}
