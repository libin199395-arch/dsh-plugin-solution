/**
 * 表格单元格合并标记的**唯一解析口径**（v0.48.2）。
 *
 * 为什么单独一个文件：
 *  - 合稿侧的 `docgen.parseBodyMarkdown` 与面板预览 `client/index.ts` 都要"看得懂"同一套标记，
 *    放一处才不会合稿和预览各合并一套（那是最难查的错位）；
 *  - 本文件零依赖（不 import 任何 node: 模块），所以客户端能直接运行时 import（同 `gatelogic.ts`）；
 *  - `test/tablemerge.mjs` 直接单测，纯内存零外部进程。
 *  - 顺带放两处共用的**表格口径判定**（`isTableSeparatorCells` 分隔行），免得合稿和预览各写一套判断。
 *
 * 标记（写在**整格**内容里，只认这一格全是标记；方括号与方头括号都认）：
 *  - `【合并上】`（别名 `合并` / `合并↑` / `向上合并` / `纵向合并`）：这一格并入**上一行同列**的格；
 *    连续多行都写就一路合并，最上面那格照常写内容。
 *  - `【合并左】`（别名 `合并←` / `向左合并` / `横向合并`）：这一格并入**同一行左边**的格；
 *    左边那格照常写内容（跨 N 列就连续写 N-1 个 `合并左`）。
 *  - 表头行（第一行）不能向上合并；一格不能同时表达横向+纵向（一个标记只说明一个方向）。
 *
 * 输出三份：
 *  - `cells`：与输入同形的格子规格（`colspan` 只在被合并链的**首格**上；被横向并掉的格 `merged=true`；
 *    纵向首格 `vmerge='restart'`、后续格 `vmerge='continue'` 且文字清空）；
 *  - `rows`：把标记格清空后的纯文字表（兼容只认 `string[][]` 的老调用方）；
 *  - `warnings`：标记写错（左边没格、表头向上合并、上方是横向合并格…）时的中文说明，进合稿提醒。
 *
 * v0.48.3（老板：「这个合并是不是更适合让脚本做？让 AI 做会有些有、有些没有」）：
 * **自动合并同类**（默认开，`opts.auto !== false`）—— 不靠 AI 逐格写标记，规则完全确定：
 *  1. **所有列默认参与**（2026-11-25 老板：纵向默认合并）：相邻行文字完全相同 → 纵向合并；
 *     表头写 `【不合并】` 的列不动；
 *  2. `-` / `—` / `－` 当「同上」：并入上方那一组（不单独留一个破折号格）；
 *  3. 值型文字（是/否/有/无/可/宜/应/数字/日期）不自动合并；
 *  4. **只做纵向**；横向（跨列）永远要显式 `【合并左】`。
 * 显式标记仍然优先/可覆盖。
 */

/** 表格单元格标记写作规范摘要（纯常量，供对话上下文与提示词复用，与本模块解析口径一致） */
export const TABLE_WRITING_SPEC_HINT = [
  '表格单元格受支持标记（预览与 DOCX/PDF 导出均自动剥离）：',
  '- 合并：`【合并左】`（横向跨列）、`【合并上】`（纵向跨行）、`【不合并】`（关闭该列自动纵向合并）；',
  '- 底纹：`【底纹=#RRGGBB】`（如 `【底纹=#7F7F7F】`、`【底纹=#D9D9D9】`）或语义色 `浅灰`/#D9D9D9、`中灰`/#BFBFBF、`深灰`/#7F7F7F、`浅蓝`/#D9E1F2、`浅绿`/#E2EFDA、`浅黄`/#FFF2CC、`浅红`/#FCE4D6、`无`；甘特图进度格优先使用 `【底纹=#7F7F7F】`；',
  '- 框线与样式：`【框线=上:双,下:双,左:无,右:无】`、`【对齐=左|中|右】`、`【垂直=顶|中|底】`、`【字体=黑体】`、`【字号=9pt】`。',
].join('\n')

/** 单元格垂直对齐方式（默认 `'center'`，与 Word OOXML `<w:vAlign w:val="center"/>` 一致） */
export type TableCellVAlign = 'top' | 'center' | 'bottom'

/** 单元格独立水平对齐方式（缺省继承列对齐 `colAligns[c]` 或格式库默认对齐） */
export type TableCellAlign = 'left' | 'center' | 'right'

/** 单元格框线方向 */
export type CellBorderSide = 'top' | 'right' | 'bottom' | 'left'

/** 单元格框线样式 */
export type CellBorderValue = 'single' | 'double' | 'none'

/** 单元格按边覆盖的框线配置（仅包含被显式覆盖的边） */
export type TableCellBorders = Partial<Record<CellBorderSide, CellBorderValue>>

/** 一格：文字 + 合并信息（`merged=true` = 这一格已被左边的格并掉，排版时应删掉） */
export interface TableCellSpec {
  text: string
  /** 横向跨列数；只有合并链首格带 >1 的值 */
  colspan?: number
  /** 纵向合并：首格 restart / 被并进来的后续格 continue */
  vmerge?: 'restart' | 'continue'
  /** 被横向合并吃掉、排版时整格删掉 */
  merged?: boolean
  /** 单元格底纹色（6 位 hex，不含 `#`，如 `F3F4F6`；或 `'none'` 表示显式无底纹） */
  shading?: string
  /** 单元格垂直对齐（缺省为 `'center'` 垂直居中） */
  vAlign?: TableCellVAlign
  /** 单元格独立水平对齐（优先于列对齐 `colAligns[c]` 与表头/表体默认对齐） */
  align?: TableCellAlign
  /** 单元格独立字体（如 `黑体`/`仿宋`/`Times New Roman`；缺省继承表格默认字体） */
  font?: string
  /** 单元格独立字号（pt，合法范围 6..72，保留 1 位小数；优先于整表字号与格式库默认字号） */
  fontSize?: number
  /** 单元格按边覆盖的框线样式（缺省继承整表框线预设） */
  borders?: TableCellBorders
}

const CELL_SHADING_RE = /[【〖]\s*(?:底纹|背景|bg)\s*[=:：＝]\s*#?([0-9a-fA-F]{6}|浅灰|中灰|深灰|浅蓝|浅绿|浅黄|浅红|无|none|transparent)\s*[】〗]/i
const CELL_SHADING_RE_G = /[【〖]\s*(?:底纹|背景|bg)\s*[=:：＝]\s*#?([0-9a-fA-F]{6}|浅灰|中灰|深灰|浅蓝|浅绿|浅黄|浅红|无|none|transparent)\s*[】〗]/gi
export const SHADING_PRESET_MAP: Readonly<Record<string, string>> = {
  浅灰: 'D9D9D9',
  中灰: 'BFBFBF',
  深灰: '7F7F7F',
  浅蓝: 'D9E1F2',
  浅绿: 'E2EFDA',
  浅黄: 'FFF2CC',
  浅红: 'FCE4D6',
}

/** 从单元格原始文本提取底纹色并返回去除标记后的正文 */
export function extractCellShading(raw: string): { shading?: string; text: string } {
  const s = String(raw ?? '')
  const m = CELL_SHADING_RE.exec(s)
  if (m == null) return { text: s }
  const tok = m[1]
  const low = tok.toLowerCase()
  const hex = (low === '无' || low === 'none' || low === 'transparent')
    ? 'none'
    : (SHADING_PRESET_MAP[tok] ?? tok.toUpperCase())
  const cleaned = s.replace(CELL_SHADING_RE_G, '')
  return { shading: hex, text: cleaned }
}

/** 设置或清除单元格文本中的底纹标记（`hex` 为 `'none'`/`'transparent'`/`'无'` 时写入显式无底纹；为空/null 时清除；支持语义色别名） */
export function setCellShading(raw: string, hex: string | null | undefined): string {
  const cleaned = String(raw ?? '').replace(CELL_SHADING_RE_G, '')
  const trimmed = String(hex ?? '').trim()
  const low = trimmed.toLowerCase()
  if (low === 'none' || low === 'transparent' || low === '无') {
    return '【底纹=无】' + cleaned
  }
  const preset = SHADING_PRESET_MAP[trimmed]
  if (preset != null) {
    return '【底纹=#' + preset + '】' + cleaned
  }
  const norm = trimmed.replace(/^#/, '').toUpperCase()
  if (!/^[0-9A-F]{6}$/.test(norm)) return cleaned
  return '【底纹=#' + norm + '】' + cleaned
}

/** 根据 6 位背景色 hex 计算高对比度前景色（深底白字、浅底深字，确保浅色/深色主题下文字可读） */
export function contrastTextColorForBg(bg: string | null | undefined): '#111827' | '#FFFFFF' | undefined {
  if (bg == null) return undefined
  const norm = String(bg).trim().replace(/^#/, '')
  if (!/^[0-9a-fA-F]{6}$/.test(norm)) return undefined
  const r = parseInt(norm.slice(0, 2), 16)
  const g = parseInt(norm.slice(2, 4), 16)
  const b = parseInt(norm.slice(4, 6), 16)
  const yiq = (r * 299 + g * 587 + b * 114) / 1000
  return yiq < 145 ? '#FFFFFF' : '#111827'
}

const CELL_VALIGN_RE = /[【〖](?:垂直|纵对齐|valign)\s*[=:]\s*(顶|上|中|居中|底|下|top|middle|center|bottom)[】〗]/i

/** 从单元格原始文本提取垂直对齐方式并返回去除标记后的正文（与底纹标记正交） */
export function extractCellVAlign(raw: string): { vAlign?: TableCellVAlign; text: string } {
  const s = String(raw ?? '')
  const m = CELL_VALIGN_RE.exec(s)
  if (m == null) return { text: s }
  const low = m[1].toLowerCase()
  let vAlign: TableCellVAlign = 'center'
  if (low === '顶' || low === '上' || low === 'top') vAlign = 'top'
  else if (low === '底' || low === '下' || low === 'bottom') vAlign = 'bottom'
  const cleaned = s.replace(CELL_VALIGN_RE, '')
  return { vAlign, text: cleaned }
}

/** 设置或清除单元格文本中的垂直对齐标记（默认 `'center'` 或 `null` 时清除标记，与底纹标记正交） */
export function setCellVAlign(raw: string, vAlign: TableCellVAlign | null | undefined): string {
  const cleaned = String(raw ?? '').replace(CELL_VALIGN_RE, '')
  if (vAlign === 'top') return '【垂直=顶】' + cleaned
  if (vAlign === 'bottom') return '【垂直=底】' + cleaned
  return cleaned
}

const CELL_ALIGN_RE = /[【〖](?:对齐|水平|横对齐|align)\s*[=:]\s*(左|中|居中|右|left|center|right)[】〗]/i
const CELL_ALIGN_RE_G = /[【〖](?:对齐|水平|横对齐|align)\s*[=:]\s*(左|中|居中|右|left|center|right)[】〗]/gi

/** 从单元格原始文本提取水平对齐方式并返回去除标记后的正文（与底纹、垂直对齐、框线标记正交） */
export function extractCellAlign(raw: string): { align?: TableCellAlign; text: string } {
  const s = String(raw ?? '')
  const m = CELL_ALIGN_RE.exec(s)
  if (m == null) return { text: s }
  const low = m[1].toLowerCase()
  let align: TableCellAlign = 'left'
  if (low === '中' || low === '居中' || low === 'center') align = 'center'
  else if (low === '右' || low === 'right') align = 'right'
  const cleaned = s.replace(CELL_ALIGN_RE_G, '')
  return { align, text: cleaned }
}

/** 设置或清除单元格文本中的水平对齐标记（`null`/`undefined` 时清除标记，与底纹/垂直对齐/框线正交） */
export function setCellAlign(raw: string, align: TableCellAlign | null | undefined): string {
  const cleaned = String(raw ?? '').replace(CELL_ALIGN_RE_G, '')
  if (align === 'left') return '【对齐=左】' + cleaned
  if (align === 'center') return '【对齐=中】' + cleaned
  if (align === 'right') return '【对齐=右】' + cleaned
  return cleaned
}

const CELL_FONT_RE = /[【〖](?:字体|font)\s*[=:]\s*([^】〗|]+)[】〗]/i
const CELL_FONT_RE_G = /[【〖](?:字体|font)\s*[=:]\s*([^】〗|]+)[】〗]/gi

function normalizeCellFont(raw: string | null | undefined): string | null {
  if (raw == null) return null
  const s = String(raw).trim()
  if (s.length < 1 || s.length > 40) return null
  if (/[【】〖〗|]/.test(s)) return null
  return s
}

/** 从单元格原始文本提取独立字体并返回去除标记后的正文（与字号/底纹/对齐/框线正交） */
export function extractCellFont(raw: string): { font?: string; text: string } {
  const s = String(raw ?? '')
  const m = CELL_FONT_RE.exec(s)
  if (m == null) return { text: s }
  const font = normalizeCellFont(m[1])
  if (font == null) return { text: s }
  const cleaned = s.replace(CELL_FONT_RE_G, '')
  return { font, text: cleaned }
}

/** 设置或清除单元格文本中的字体标记（`null`/`undefined`/空串或非法字符时清除标记，与字号/底纹/对齐/框线正交） */
export function setCellFont(raw: string, font: string | null | undefined): string {
  const cleaned = String(raw ?? '').replace(CELL_FONT_RE_G, '')
  const norm = normalizeCellFont(font)
  if (norm == null) return cleaned
  return '【字体=' + norm + '】' + cleaned
}

const CELL_FONT_SIZE_RE = /[【〖](?:字号|size)\s*[=:]\s*([\d.]+)\s*(?:pt|磅)?[】〗]/i
const CELL_FONT_SIZE_RE_G = /[【〖](?:字号|size)\s*[=:]\s*([\d.]+)\s*(?:pt|磅)?[】〗]/gi

function normalizeCellFontSize(raw: number | null | undefined): number | null {
  if (raw == null || !Number.isFinite(raw)) return null
  if (raw < 6 || raw > 72) return null
  return Math.round(raw * 10) / 10
}

/** 从单元格原始文本提取独立字号（pt，范围 6..72，保留 1 位小数）并返回去除标记后的正文（与底纹/对齐/框线正交） */
export function extractCellFontSize(raw: string): { fontSize?: number; text: string } {
  const s = String(raw ?? '')
  const m = CELL_FONT_SIZE_RE.exec(s)
  if (m == null) return { text: s }
  const fontSize = normalizeCellFontSize(Number(m[1]))
  if (fontSize == null) return { text: s }
  const cleaned = s.replace(CELL_FONT_SIZE_RE_G, '')
  return { fontSize, text: cleaned }
}

/** 设置或清除单元格文本中的字号标记（`null`/`undefined` 或越界时清除标记，与底纹/对齐/框线正交） */
export function setCellFontSize(raw: string, fontSize: number | null | undefined): string {
  const cleaned = String(raw ?? '').replace(CELL_FONT_SIZE_RE_G, '')
  const norm = normalizeCellFontSize(fontSize)
  if (norm == null) return cleaned
  return '【字号=' + String(norm) + 'pt】' + cleaned
}

const CELL_BORDERS_RE = /[【〖](?:框线|边框|borders?)\s*[=:]\s*([^】〗]+)[】〗]/i
const CELL_BORDERS_RE_G = /[【〖](?:框线|边框|borders?)\s*[=:]\s*([^】〗]+)[】〗]/gi
const BORDER_SERIALIZE_ORDER: ReadonlyArray<[CellBorderSide, string]> = [
  ['top', '上'],
  ['bottom', '下'],
  ['left', '左'],
  ['right', '右'],
]

function parseBorderValue(tok: string): CellBorderValue | null {
  const low = tok.trim().toLowerCase()
  if (low === '无' || low === 'none') return 'none'
  if (low === '双' || low === '双线' || low === 'double') return 'double'
  if (low === '单' || low === '实' || low === '实线' || low === 'single') return 'single'
  return null
}

function serializeBorderValue(val: CellBorderValue): string {
  if (val === 'none') return '无'
  if (val === 'double') return '双'
  return '单'
}

/** 从单元格原始文本提取按边框线覆盖并返回去除标记后的正文（与底纹、垂直对齐标记正交） */
export function extractCellBorders(raw: string): { borders?: TableCellBorders; text: string } {
  const s = String(raw ?? '')
  const m = CELL_BORDERS_RE.exec(s)
  if (m == null) return { text: s }
  const body = m[1]
  const parsed: TableCellBorders = {}
  let count = 0
  for (const part of body.split(/[,，;；]/)) {
    const seg = part.trim()
    if (seg === '') continue
    const sep = seg.search(/[:：=]/)
    if (sep < 0) continue
    const k = seg.slice(0, sep).trim().toLowerCase()
    const v = parseBorderValue(seg.slice(sep + 1))
    if (v == null) continue
    if (k === '全' || k === '四边' || k === 'all') {
      parsed.top = v
      parsed.right = v
      parsed.bottom = v
      parsed.left = v
      count += 4
    } else if (k === '上' || k === 'top') {
      parsed.top = v
      count += 1
    } else if (k === '右' || k === 'right') {
      parsed.right = v
      count += 1
    } else if (k === '下' || k === 'bottom') {
      parsed.bottom = v
      count += 1
    } else if (k === '左' || k === 'left') {
      parsed.left = v
      count += 1
    }
  }
  if (count === 0) return { text: s }
  const cleaned = s.replace(CELL_BORDERS_RE_G, '')
  return { borders: parsed, text: cleaned }
}

/** 设置或清除单元格文本中的按边框线标记（仅序列化被覆盖的边；空对象或 `null` 时清除标记） */
export function setCellBorders(raw: string, borders: TableCellBorders | null | undefined): string {
  const cleaned = String(raw ?? '').replace(CELL_BORDERS_RE_G, '')
  if (borders == null) return cleaned
  const entries: string[] = []
  for (const [side, cn] of BORDER_SERIALIZE_ORDER) {
    const v = borders[side]
    if (v === 'single' || v === 'double' || v === 'none') {
      entries.push(cn + ':' + serializeBorderValue(v))
    }
  }
  if (entries.length === 0) return cleaned
  return '【框线=' + entries.join(',') + '】' + cleaned
}

/**
 * **管道表分隔行判定**（合稿 `docgen.isTableStart` 与面板预览 `artTableAt` 共用口径）。
 *
 * 规则就是 GFM 的 `:?-+:?`：每格至少 **1 个**短横，可带对齐冒号 —— `|-|-|`、`|--:|`、`|---:|---|`、
 * `|:---:|` 全算分隔行。
 *
 * 2026-11-24 实机（某市全域数字化底座 · s125 分项投资概算）：写手把 25 张 6 列表的分隔行写成
 * `|--:|---|---|---|---|--:|`，旧口径要求 3 个以上短横（`-{3,}`）→ `isTableStart` 判否 →
 * **整张表退化成正文段落**，管道符原样印进 Word（第 2461 页起）。放宽到 GFM 规则即可。
 *
 * 放宽后的风险：表头下一行恰好整行都是 `-`（同上符）会被当成分隔行、丢掉那一行数据。
 * 这种"全行破折号"的数据行极少见，且 MD 渲染器本来就这么认；「只有表头没有数据行」
 * 这类真错仍由 `docgen.readTable` 的 degrade 兜住（会进合稿提醒）。
 */
export type TableColAlign = 'left' | 'center' | 'right' | null

export function isTableSeparatorCells(cells: string[]): boolean {
  return cells.length > 0 && cells.every((c) => /^:?-+:?$/.test(c.trim()))
}

/**
 * 解析管道表分隔行的列对齐语法（合稿 `docgen.readTable` 与面板预览 `mdview` 共用口径）：
 *  - `^:-+:$` → `'center'`
 *  - `^:-+$` → `'left'`
 *  - `^-+:$` → `'right'`
 *  - 纯 `---`（无冒号）→ `null`（不覆盖母版原有默认对齐，兼容存量普通表格）
 * 至少有一列显式声明对齐时返回长度等于 `cols` 的数组，否则返回 `undefined`。
 */
export function parseTableColAligns(cells: string[], cols: number): TableColAlign[] | undefined {
  const out: TableColAlign[] = []
  let hasExplicit = false
  for (let i = 0; i < cols; i += 1) {
    const raw = (cells[i] ?? '').trim()
    let a: TableColAlign = null
    if (/^:-+:$/.test(raw)) a = 'center'
    else if (/^:-+$/.test(raw)) a = 'left'
    else if (/^-+:$/.test(raw)) a = 'right'
    if (a != null) hasExplicit = true
    out.push(a)
  }
  return hasExplicit ? out : undefined
}

export interface TableMergeOptions {
  /**
   * 自动纵向合并相邻同值（默认 **开**，所有列；`【不合并】` 可关单列）。
   * 关掉只认显式标记（单测/特殊场景用）。
   */
  auto?: boolean
}

export interface TableMergeResult {
  rows: string[][]
  cells: TableCellSpec[][]
  warnings: string[]
}

/** `【合并上】` 一族（方括号与方头括号都认） */
const MERGE_UP = /^[【〖](?:合并|合并上|合并↑|向上合并|纵向合并)[】〗]$/
/** `【合并左】` 一族 */
const MERGE_LEFT = /^[【〖](?:合并左|合并←|向左合并|横向合并)[】〗]$/
/** 表头里的按列开关：`【不合并】` = 这一列不自动合并（`【合并列】` 仍认，兼容旧提示词） */
const COL_MERGE_OFF = /[【〖]不合并[】〗]/
/** 值型文字（这些格子即使同值也不自动合并：是/否、可/宜/应、数字、日期） */
const VALUE_LIKE = /^(?:是|否|有|无|可|宜|应|不适用|\d+(?:\.\d+)?%?|\d{4}\s*年(?:\d{1,2}\s*月)?)$/
/** 「同上」占位：纵向并入上方那一组 */
const DASH_LIKE = /^(?:—|－|-|–)$/
/** 汇总行精确标签（去空白与粗体标记后匹配） */
const SUMMARY_ROW_EXACT = /^(?:小计|合计|总计|汇总|分项小计|分项合计)$/
/** 汇总行包含标签（仅限短标签，避免误判长段功能描述） */
const SUMMARY_ROW_CONTAINS = /(?:小计|合计|总计)/

function isUp(text: string): boolean {
  return MERGE_UP.test(text.trim())
}

function isLeft(text: string): boolean {
  return MERGE_LEFT.test(text.trim())
}

function isSummaryLabelText(raw: string): boolean {
  const compact = String(raw ?? '').replace(/\*\*|__/g, '').replace(/\s+/g, '')
  if (compact === '') return false
  if (SUMMARY_ROW_EXACT.test(compact)) return true
  return compact.length <= 10 && SUMMARY_ROW_CONTAINS.test(compact)
}

/**
 * 判定该行是否为「小计 / 合计 / 总计 / 汇总」汇总行。
 * 检查前两列及左侧首个非空非占位标签格；命中时自动纵向合并必须立即断链并跳过该行，
 * 避免汇总行被上方数据行纵向吞并或向下误合并。
 */
export function isSummaryRow(row: readonly TableCellSpec[]): boolean {
  if (row == null || row.length === 0) return false
  const limit = Math.min(2, row.length)
  for (let c = 0; c < limit; c += 1) {
    if (isSummaryLabelText(row[c]?.text ?? '')) return true
  }
  for (let c = 0; c < row.length; c += 1) {
    const t = String(row[c]?.text ?? '').trim()
    if (t === '' || DASH_LIKE.test(t) || isLeft(t) || isUp(t)) continue
    return isSummaryLabelText(t)
  }
  return false
}

/**
 * 自动纵向合并（2026-11-25：默认所有列；`-` 当同上）。
 * 直接改 `cells`（首格 restart、后续 continue 并清空文字），不动表头行与汇总行。
 */
function autoMergeColumns(cells: TableCellSpec[][]): void {
  const width = cells.reduce((m, r) => Math.max(m, r.length), 0)
  const header = cells[0] ?? []
  const summaryRows = cells.map((row, idx) => idx > 0 && isSummaryRow(row))
  for (let c = 0; c < width; c += 1) {
    const headCell = header[c]
    if (headCell == null) continue
    const raw = String(headCell.text ?? '')
    const optOut = COL_MERGE_OFF.test(raw)
    // 开关标记本身不该印进 Word（【合并列】已不是必需，但仍去掉）
    headCell.text = raw
      .replace(/[【〖]合并列[】〗]/g, '')
      .replace(/[【〖]不合并[】〗]/g, '')
    if (optOut) continue
    let runTop = -1
    let runText = ''
    for (let r = 1; r < cells.length; r += 1) {
      if (summaryRows[r]) {
        runTop = -1
        runText = ''
        continue
      }
      const cell = cells[r]?.[c]
      if (cell == null) { runTop = -1; runText = ''; continue }
      const text = String(cell.text ?? '').trim()
      if (isLeft(text) || isUp(text)) {
        runTop = -1
        runText = ''
        continue
      }
      const dash = DASH_LIKE.test(text)
      const shadingDiffers = runTop >= 0 && cell.shading !== cells[runTop][c].shading
      const same = runTop >= 0 && !shadingDiffers && text !== '' && text.length <= 30 && (
        dash
          // 同上：上方那一组是正常文字（不是数字/是/否这类值）才并
          ? runText !== '' && !VALUE_LIKE.test(runText)
          : text === runText && !VALUE_LIKE.test(text)
      )
      if (!same) { runTop = r; runText = text; continue }
      cells[runTop][c].vmerge = 'restart'
      cell.vmerge = 'continue'
      cell.text = ''
    }
  }
}

/**
 * 把一张字符串表格解析成"带合并规格的表格"。
 * 纯函数：不读盘、不抛错，写错只进 `warnings` 并忽略该标记（宁可少合并，不要排版崩）。
 */
export function parseTableMerges(
  rows: readonly (readonly string[])[],
  opts: TableMergeOptions = {},
): TableMergeResult {
  const cells: TableCellSpec[][] = rows.map((r) => r.map((raw) => {
    const { shading, text: afterShading } = extractCellShading(String(raw ?? ''))
    const { vAlign, text: afterVAlign } = extractCellVAlign(afterShading)
    const { align, text: afterAlign } = extractCellAlign(afterVAlign)
    const { font, text: afterFont } = extractCellFont(afterAlign)
    const { fontSize, text: afterFontSize } = extractCellFontSize(afterFont)
    const { borders, text } = extractCellBorders(afterFontSize)
    const cell: TableCellSpec = { text }
    if (shading != null) cell.shading = shading
    if (vAlign != null) cell.vAlign = vAlign
    if (align != null) cell.align = align
    if (font != null) cell.font = font
    if (fontSize != null) cell.fontSize = fontSize
    if (borders != null) cell.borders = borders
    return cell
  }))
  const warnings: string[] = []
  const width = cells.reduce((m, r) => Math.max(m, r.length), 0)

  // ⓪ 自动纵向合并（默认开，确定性，不依赖 AI 写标记）
  if (opts.auto !== false) autoMergeColumns(cells)

  // ① 表头行向上合并：没有上一行，直接忽略（清掉标记，别把标记印进 Word）
  for (let c = 0; c < (cells[0]?.length ?? 0); c += 1) {
    if (!isUp(cells[0][c].text)) continue
    cells[0][c].text = ''
    warnings.push(`表第 1 行第 ${c + 1} 列的【合并上】没有上一行，已忽略`)
  }

  // ② 横向：从左往右扫，`合并左` 一路归到**最近一个不是合并左的格**；首格累计 colspan
  for (let r = 0; r < cells.length; r += 1) {
    let lead = -1
    for (let c = 0; c < cells[r].length; c += 1) {
      const cell = cells[r][c]
      if (!isLeft(cell.text)) {
        lead = c
        continue
      }
      cell.text = ''
      if (lead < 0) {
        warnings.push(`表第 ${r + 1} 行第 ${c + 1} 列的【合并左】左边没有可合并的格，已忽略`)
        continue
      }
      const head = cells[r][lead]
      head.colspan = (head.colspan ?? 1) + 1
      cell.merged = true
    }
  }

  // ③ 纵向：`合并上` → 上方同列那格 restart、这一格 continue；顺着 continue 链找顶格
  for (let c = 0; c < width; c += 1) {
    for (let r = 1; r < cells.length; r += 1) {
      const cell = cells[r]?.[c]
      if (cell == null || !isUp(cell.text)) continue
      cell.text = ''
      if (cell.merged === true) {
        // 理论上到不了（横向被并掉的格文字是空串），留一道防线
        warnings.push(`表第 ${r + 1} 行第 ${c + 1} 列的【合并上】所在格已被横向合并，已忽略`)
        continue
      }
      const above = cells[r - 1]?.[c]
      if (above == null || above.merged === true) {
        warnings.push(`表第 ${r + 1} 行第 ${c + 1} 列的【合并上】：上方那格已被横向合并，不能纵向合并，已忽略`)
        continue
      }
      let top = r - 1
      while (top > 0 && cells[top][c]?.vmerge === 'continue') top -= 1
      const topCell = cells[top]?.[c]
      if (topCell == null || topCell.merged === true) {
        warnings.push(`表第 ${r + 1} 行第 ${c + 1} 列的【合并上】：找不到可合并的顶格，已忽略`)
        continue
      }
      const curSpan = cell.colspan ?? 1
      const topSpan = topCell.colspan ?? 1
      if (curSpan !== topSpan) {
        warnings.push(`表第 ${r + 1} 行第 ${c + 1} 列的【合并上】：横向合并跨列数（${curSpan}）与顶格（${topSpan}）不一致，已忽略`)
        continue
      }
      topCell.vmerge = 'restart'
      for (let k = top + 1; k <= r; k += 1) {
        const cc = cells[k]?.[c]
        if (cc == null || cc.merged === true) continue
        cc.vmerge = 'continue'
        cc.text = ''
      }
    }
  }

  return {
    rows: cells.map((r) => r.map((c) => c.text)),
    cells,
    warnings,
  }
}
