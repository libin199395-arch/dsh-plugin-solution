/**
 * 封面 Markdown：显式排版属性统一模型（所改即所得 = Word 出稿）。
 *
 * 标记口径（一行一个块，标记在行首；成对写在行尾也认，见 stripClosing）：
 *  - `【段落|字体=黑体|字号=26pt|加粗|居中|段前=12pt|段后=12pt|行距=1.5】文字`：显式排版属性；未写属性统一回落项目当前生效格式库 `DocFormatRecord['body']`；
 *  - 普通无标记行：等价于 `【段落】文字`（全部回落格式库正文）；
 *  - 存量旧标记 `【封面大标题】` / `【封面副标题】` / `【封面正文】` / `【封内正文】` 仅在解析入口做一次薄映射转成对应显式属性，下游渲染与 `ooxml.ts` 不再感知任何 `AA封面*`；
 *  - `【封面空行】`：空段落（`×3` 可重复；支持 `段前/段后/行距`）；
 *  - `【封面图片】` / `【封面背景】` / `【封面页眉图片】` / `【封面页脚图片】`：图片块；
 *  - `【封面分页】` / `【页面方向】` / `【标题1..9】` / `【图注】` / `【表注】` / `【动态表格】` / Markdown 管道表。
 *
 * 变量：`{{project.name}}` / `{{doc.date}}` / `{{key|默认值}}`。
 */
import {
  isTableSeparatorCells,
  parseTableMerges,
  setCellAlign,
  setCellBorders,
  setCellFont,
  setCellFontSize,
  setCellShading,
  setCellVAlign,
  type TableCellSpec,
} from './tablemerge.js'
import { applyVarLineBreaks, parseVarKeyAndBreaks } from './varbreaks.js'
import { parseSectionDirectiveComment, type DocPaperSize } from './doc-metrics.js'

/** 一个封面块（解析后的中间形态，不依赖 DocSpec） */
export type CoverLineKind =
  | 'text'
  | 'blank'
  | 'image'
  | 'pagebreak'
  | 'table'
  | 'orientation'
  | 'heading'
  | 'figureCaption'
  | 'tableCaption'
  | 'section'
  | 'formTable'
export type CoverImageRole = 'body' | 'header' | 'footer' | 'background'
export type CoverAlign = 'left' | 'center' | 'right' | 'both'
export type CoverOrientation = 'portrait' | 'landscape'
export type CoverTableStyle = 'doubleOuter' | 'grid' | 'threeLine' | 'borderless'
export type ImageRotateDeg = 0 | 90 | 180 | 270

/** 将任意角度值（数字或带 °/度/deg 的字符串）按 90° 取整并归一到 0 | 90 | 180 | 270 */
export function normalizeImageRotate(raw: unknown): ImageRotateDeg {
  if (raw == null) return 0
  let n: number
  if (typeof raw === 'number') {
    n = raw
  } else if (typeof raw === 'string') {
    const cleaned = raw.trim().replace(/(?:°|度|deg)$/i, '').trim()
    if (cleaned === '') return 0
    n = Number(cleaned)
  } else {
    return 0
  }
  if (!Number.isFinite(n)) return 0
  const snapped = Math.round(n / 90) * 90
  const mod = ((snapped % 360) + 360) % 360
  if (mod === 90 || mod === 180 || mod === 270) return mod
  return 0
}

export interface CoverMdLine {
  kind: CoverLineKind
  /** text：行文字（变量未渲染，渲染交给 renderCoverLines） */
  text?: string
  /** text：模板样式名（AA封面标题 / AA封面副标题 / AA封面正文 / AA封内正文） */
  style?: string
  /** text / image：显式对齐覆盖（省略时按模板样式默认） */
  align?: CoverAlign
  /** text / blank：段前距（pt，0..120；省略时走模板样式默认） */
  spaceBefore?: number
  /** text / blank：段后距（pt，0..120；省略时走模板样式默认） */
  spaceAfter?: number
  /** text / blank：倍行距（如 1 / 1.25 / 1.5 / 2，范围 0.8..4；省略时走模板样式默认） */
  lineSpacing?: number
  /** image：图片路径（项目相对 / 库内 `assets/xxx` / 绝对，由调用方决定口径） */
  image?: string
  /** image：图片位置（body 正文插图 / header 页眉图 / footer 页脚图 / background 整页背景或水印） */
  role?: CoverImageRole
  /** image：宽（cm）；background 省略时表示整页铺满 */
  width?: number
  /** orientation / pagebreak：纸张方向（纵向 21×29.7cm / 横向 29.7×21cm） */
  orientation?: CoverOrientation
  /** orientation / pagebreak：纸张大小（A4 / A3；省略时沿用默认 A4） */
  paperSize?: DocPaperSize
  /** table：单元格纯文本矩阵 */
  rows?: string[][]
  /** table：单元格合并规格（由 `【合并左】`/`【合并上】` 解析而来） */
  cells?: TableCellSpec[][]
  /** table：无边框排版表（`【封面表格|无边框】`） */
  borderless?: boolean
  /** table：各列水平对齐（来自 GFM 分隔行 `:---:` / `---:` / `:---`） */
  colAligns?: Array<'left' | 'center' | 'right'>
  /** heading：标题级别 1..9 */
  level?: number
  /** 块级字体/字号/颜色/行内粗斜下划删除线/首行缩进 */
  font?: string
  westFont?: string
  size?: number
  bold?: boolean
  italic?: boolean
  underline?: boolean
  strike?: boolean
  color?: string
  firstLineIndent?: number
  /** image：高 / 宽% / 限高 / 旋转角（0/90/180/270，0 不写盘） */
  height?: number
  widthPct?: number
  maxHeight?: number
  rotate?: ImageRotateDeg
  /** section：四边页边距 (cm) */
  margins?: { top?: number; bottom?: number; left?: number; right?: number }
  /** table / formTable：表格样式预设、字号、表头底纹、列宽、行高 */
  tableStyle?: CoverTableStyle
  fontSize?: number
  headerBg?: string
  colWidths?: number[]
  rowHeights?: Array<number | null>
  rowShading?: string[]
  cellStyles?: Array<Array<{ shading?: string; align?: CoverAlign; vAlign?: 'top' | 'center' | 'bottom'; fontSize?: number }>>
  /** formTable：动态表单表格键名 */
  formTableKey?: string
}

export interface CoverMdParseResult {
  lines: CoverMdLine[]
  warnings: string[]
}

export interface CoverBodyFallback {
  font?: string
  westFont?: string
  size?: number
  bold?: boolean
  align?: 'left' | 'center' | 'right' | 'both' | 'justify'
  lineSpacing?: number
  spaceBefore?: number
  spaceAfter?: number
  firstLineIndent?: number
}

export interface ResolvedCoverTextStyle {
  font: string
  westFont: string
  size: number
  bold: boolean
  italic: boolean
  underline: boolean
  strike: boolean
  color?: string
  align: CoverAlign
  lineSpacing: number
  spaceBefore: number
  spaceAfter: number
  firstLineIndent?: number
}

/**
 * 封面文字块显式属性解析唯一真源（前后端共用）：
 * 优先取行级显式属性，未显式指定时统一回落项目当前生效格式库 `DocFormatRecord['body']`。
 */
export function resolveCoverTextStyle(
  line: Pick<CoverMdLine, 'font' | 'westFont' | 'size' | 'bold' | 'italic' | 'underline' | 'strike' | 'color' | 'align' | 'lineSpacing' | 'spaceBefore' | 'spaceAfter' | 'firstLineIndent'>,
  bodyFallback?: CoverBodyFallback | null,
): ResolvedCoverTextStyle {
  const fbAlign = bodyFallback?.align === 'both' || bodyFallback?.align === 'justify' ? 'left' : bodyFallback?.align
  const effAlign = line.align ?? fbAlign ?? 'left'
  const effIndent = line.firstLineIndent !== undefined
    ? line.firstLineIndent
    : (effAlign !== 'center' && effAlign !== 'right' ? bodyFallback?.firstLineIndent : undefined)
  return {
    font: line.font ?? bodyFallback?.font ?? '仿宋',
    westFont: line.westFont ?? bodyFallback?.westFont ?? 'Times New Roman',
    size: line.size ?? bodyFallback?.size ?? 12,
    bold: line.bold ?? bodyFallback?.bold ?? false,
    italic: line.italic ?? false,
    underline: line.underline ?? false,
    strike: line.strike ?? false,
    ...(line.color != null && line.color !== '' ? { color: line.color } : {}),
    align: effAlign,
    lineSpacing: line.lineSpacing ?? bodyFallback?.lineSpacing ?? 1.5,
    spaceBefore: line.spaceBefore ?? bodyFallback?.spaceBefore ?? 0,
    spaceAfter: line.spaceAfter ?? bodyFallback?.spaceAfter ?? 0,
    ...(effIndent != null ? { firstLineIndent: effIndent } : {}),
  }
}

/**
 * 存量旧标记一次性薄映射表（仅在 parseCoverMd 入口转为标准显式属性，下游不感知任何 AA封面* 名称）。
 */
export const LEGACY_COVER_MARKER_PROPS: Record<string, {
  font: string
  size: number
  bold: boolean
  align: CoverAlign
  lineSpacing: number
}> = {
  封面大标题: { font: '黑体', size: 26, bold: true, align: 'center', lineSpacing: 1 },
  封面副标题: { font: '黑体', size: 20, bold: true, align: 'center', lineSpacing: 1.5 },
  封面正文: { font: '黑体', size: 20, bold: true, align: 'center', lineSpacing: 1 },
  封内正文: { font: '黑体', size: 16, bold: false, align: 'left', lineSpacing: 1.5 },
}

const LEGACY_ALIGN_ONLY_MARKERS: Record<string, CoverAlign> = {
  居中正文: 'center',
  右对齐: 'right',
}

/** 遇到空内容时静默转空行或忽略的普通段落标记（绝不向用户暴露内部方括号语法警告） */
const SILENT_EMPTY_PARA_MARKERS = new Set([
  '段落',
  '文字',
  '正文',
  '封内正文',
  '封面正文',
  '居中正文',
  '右对齐',
])

/** 标记 → 块类型 */
export const COVER_MARKERS: Record<string, { kind: CoverLineKind; role?: CoverImageRole }> = {
  段落: { kind: 'text' },
  文字: { kind: 'text' },
  正文: { kind: 'text' },
  封面大标题: { kind: 'text' },
  封面副标题: { kind: 'text' },
  封面正文: { kind: 'text' },
  封内正文: { kind: 'text' },
  居中正文: { kind: 'text' },
  右对齐: { kind: 'text' },
  封面空行: { kind: 'blank' },
  封面图片: { kind: 'image', role: 'body' },
  封面背景: { kind: 'image', role: 'background' },
  背景图片: { kind: 'image', role: 'background' },
  封面水印: { kind: 'image', role: 'background' },
  封面页眉图片: { kind: 'image', role: 'header' },
  页眉图片: { kind: 'image', role: 'header' },
  封面页脚图片: { kind: 'image', role: 'footer' },
  页脚图片: { kind: 'image', role: 'footer' },
  封面分页: { kind: 'pagebreak' },
  封面表格: { kind: 'table' },
  页面方向: { kind: 'orientation' },
  封面方向: { kind: 'orientation' },
  页边距: { kind: 'section' },
  页面边距: { kind: 'section' },
  动态表格: { kind: 'formTable' },
  表单表格: { kind: 'formTable' },
  图注: { kind: 'figureCaption' },
  表注: { kind: 'tableCaption' },
}

const HEADING_MARKER_RE = /^标题([1-9])$/
const FORM_TABLE_TOKEN_RE = /^\{\{\s*table\s*:\s*([A-Za-z0-9_.\-\u4e00-\u9fff]+)\s*\}\}$/

function parseTableStyleMod(mods: string[], body: string): CoverTableStyle | undefined {
  const all = [...mods, body.trim()]
  for (const raw of all) {
    const x = raw.trim().replace(/^(?:框线|边框|样式|style|tableStyle)\s*[=:：]\s*/i, '').trim()
    if (x === '') continue
    if (/^(?:无边框|无框线|无框|borderless|noborder)$/i.test(x)) return 'borderless'
    if (/^(?:三线表|三线|threeLine)$/i.test(x)) return 'threeLine'
    if (/^(?:外双内单|doubleOuter)$/i.test(x)) return 'doubleOuter'
    if (/^(?:全网格|网格|有边框|grid)$/i.test(x)) return 'grid'
  }
  return undefined
}

export function alignLabel(align: CoverAlign): string {
  if (align === 'center') return '居中'
  if (align === 'right') return '右对齐'
  if (align === 'both') return '两端对齐'
  return '左对齐'
}

function parseAlignToken(raw: string): CoverAlign | null {
  const t = raw.trim().toLowerCase()
  if (t === '居中' || t === '中' || t === 'center' || t === 'centre') return 'center'
  if (t === '左对齐' || t === '居左' || t === '左' || t === 'left') return 'left'
  if (t === '右对齐' || t === '居右' || t === '右' || t === 'right') return 'right'
  if (t === '两端对齐' || t === '两端' || t === '齐' || t === 'both' || t === 'justify') return 'both'
  return null
}

function parseOrientationToken(raw: string): CoverOrientation | null {
  const t = raw.trim().toLowerCase()
  if (t === '横向' || t === '横' || t === '横版' || t === 'landscape') return 'landscape'
  if (t === '纵向' || t === '纵' || t === '竖向' || t === '竖' || t === '竖版' || t === 'portrait') return 'portrait'
  return null
}

function parsePaperSizeToken(raw: string): DocPaperSize | null {
  const t = raw.trim().replace(/^(?:纸张|幅面|size|paperSize)\s*[=:：]\s*/i, '').trim().toUpperCase()
  if (t === 'A3') return 'A3'
  if (t === 'A4') return 'A4'
  return null
}

function parseOrientAndSizeTokens(tokens: string[]): { orientation?: CoverOrientation; paperSize?: DocPaperSize } {
  let orientation: CoverOrientation | undefined
  let paperSize: DocPaperSize | undefined
  for (const raw of tokens) {
    for (const part of raw.trim().split(/[\s|｜,，;；]+/).filter((s) => s !== '')) {
      const o = parseOrientationToken(part)
      if (o != null) { orientation = o; continue }
      const ps = parsePaperSizeToken(part)
      if (ps != null) { paperSize = ps; continue }
    }
  }
  return {
    ...(orientation != null ? { orientation } : {}),
    ...(paperSize != null ? { paperSize } : {}),
  }
}

const round1 = (n: number): number => Math.round(n * 10) / 10
const round2 = (n: number): number => Math.round(n * 100) / 100

function parseMarginsMods(
  mods: string[],
  body: string,
): { top?: number; bottom?: number; left?: number; right?: number } | null {
  const extra = body.trim() !== ''
    ? body.split(/[|｜]/).map((s) => s.trim()).filter((s) => s !== '')
    : []
  const out: { top?: number; bottom?: number; left?: number; right?: number } = {}
  let hit = false
  for (const tok of [...mods, ...extra]) {
    const m = /^(上|下|左|右|top|bottom|left|right)\s*[=:：]\s*([0-9]+(?:\.[0-9]+)?)\s*(?:cm)?$/i.exec(tok.trim())
    if (m == null) continue
    const raw = Number(m[2])
    if (!Number.isFinite(raw)) continue
    const val = round2(Math.max(0.5, Math.min(8, raw)))
    const key = m[1].toLowerCase()
    if (key === '上' || key === 'top') out.top = val
    else if (key === '下' || key === 'bottom') out.bottom = val
    else if (key === '左' || key === 'left') out.left = val
    else if (key === '右' || key === 'right') out.right = val
    hit = true
  }
  return hit ? out : null
}

/** 解析字体修饰：`字体=黑体` / `font=SimHei` */
function parseFontToken(raw: string): string | null {
  const m = /^(?:字体|font)\s*[=:]\s*(.+)$/i.exec(raw.trim())
  if (m == null) return null
  const v = m[1].trim()
  return v !== '' ? v : null
}

/** 解析西文字体修饰：`西文字体=Times New Roman` / `westFont=...` */
function parseWestFontToken(raw: string): string | null {
  const m = /^(?:西文字体|westFont)\s*[=:]\s*(.+)$/i.exec(raw.trim())
  if (m == null) return null
  const v = m[1].trim()
  return v !== '' ? v : null
}

/** 解析字号修饰：`字号=26pt` / `字号=26` / `size=16pt` / `fontSize=10.5pt`（范围 5..120pt） */
function parseSizeToken(raw: string): number | null {
  const m = /^(?:字号|fontSize|size)\s*[=:：]\s*([\d.]+)\s*(pt|磅)?$/i.exec(raw.trim())
  if (m == null) return null
  const n = Number(m[1])
  if (!Number.isFinite(n) || n <= 0) return null
  return round1(Math.min(120, Math.max(5, n)))
}

/** 解析加粗修饰：`加粗`/`粗体`/`bold` → true；`常规`/`不加粗`/`normal`/`bold=false` → false */
function parseBoldToken(raw: string): boolean | null {
  const t = raw.trim().toLowerCase()
  if (t === '加粗' || t === '粗体' || t === 'bold' || t === '加粗=true' || t === '加粗=1' || t === 'bold=true' || t === 'bold=1') return true
  if (t === '常规' || t === '不加粗' || t === 'normal' || t === '加粗=false' || t === '加粗=0' || t === 'bold=false' || t === 'bold=0') return false
  return null
}

/** 解析斜体修饰：`斜体` / `italic` */
function parseItalicToken(raw: string): boolean | null {
  const t = raw.trim().toLowerCase()
  if (t === '斜体' || t === 'italic' || t === 'italic=true') return true
  if (t === '不斜体' || t === 'italic=false') return false
  return null
}

/** 解析下划线修饰：`下划线` / `underline` */
function parseUnderlineToken(raw: string): boolean | null {
  const t = raw.trim().toLowerCase()
  if (t === '下划线' || t === 'underline' || t === 'underline=true' || t === 'u') return true
  if (t === '无下划线' || t === '不下划线' || t === 'no-underline' || t === 'underline=false') return false
  return null
}

/** 解析删除线修饰：`删除线` / `strike` / `strikethrough` */
function parseStrikeToken(raw: string): boolean | null {
  const t = raw.trim().toLowerCase()
  if (t === '删除线' || t === 'strike' || t === 'strikethrough' || t === 'strike=true' || t === 's') return true
  if (t === '无删除线' || t === '不删除线' || t === 'no-strike' || t === 'strike=false') return false
  return null
}

/** 解析颜色修饰：`颜色=#333333` / `color=#333333` */
function parseColorToken(raw: string): string | null {
  const m = /^(?:颜色|color)\s*[=:]\s*(#?[0-9a-fA-F]{3,8})$/i.exec(raw.trim())
  if (m == null) return null
  return m[1].startsWith('#') ? m[1] : '#' + m[1]
}

/** 解析首行缩进修饰：`首行缩进=2` / `首行缩进=0` / `缩进=2` / `indent=2` */
function parseFirstLineIndentToken(raw: string): number | null {
  const m = /^(?:首行缩进|缩进|indent)\s*[=:]\s*([\d.]+)\s*(?:字符|字|ch|em)?$/i.exec(raw.trim())
  if (m == null) return null
  const n = Number(m[1])
  if (!Number.isFinite(n) || n < 0 || n > 12) return null
  return Math.round(n * 100) / 100
}

/** 解析表格列宽修饰：`列宽=3.5,6.0,4.5`（单位 cm） */
function parseTableColWidthsMod(mods: string[]): number[] | undefined {
  for (const mod of mods) {
    const m = /^(?:列宽|colWidths?)\s*[=:：]\s*([0-9.,\s]+)$/i.exec(mod.trim())
    if (m == null) continue
    const arr = m[1].split(',').map((s) => Number(s.trim())).filter((n) => Number.isFinite(n) && n > 0)
    if (arr.length > 0) return arr.map((n) => Math.round(n * 100) / 100)
  }
  return undefined
}

/** 解析表格行高修饰：`行高=28,0,36`（单位 pt，0 表示自动） */
function parseTableRowHeightsMod(mods: string[]): Array<number | null> | undefined {
  for (const mod of mods) {
    const m = /^(?:行高|rowHeights?)\s*[=:：]\s*([0-9.,\s-]+)$/i.exec(mod.trim())
    if (m == null) continue
    const arr = m[1].split(',').map((s) => {
      const t = s.trim()
      if (t === '' || t === '-' || t === '0') return null
      const n = Number(t)
      return Number.isFinite(n) && n > 0 ? Math.round(n * 10) / 10 : null
    })
    if (arr.some((x) => x != null)) return arr
  }
  return undefined
}

/** 解析段前/段后距修饰：`段前=12pt` / `段前=12` / `before=12pt` / `段前=0.5行`（范围 0..120pt） */
function parseSpaceToken(raw: string, kind: 'before' | 'after', baseFontPt: number): number | null {
  const re = kind === 'before'
    ? /^(?:段前|before)\s*[=:]\s*([\d.]+)\s*(pt|磅|行|lines?)?$/i
    : /^(?:段后|after)\s*[=:]\s*([\d.]+)\s*(pt|磅|行|lines?)?$/i
  const m = re.exec(raw.trim())
  if (m == null) return null
  const n = Number(m[1])
  if (!Number.isFinite(n) || n < 0) return null
  const unit = (m[2] ?? '').toLowerCase()
  const ptVal = unit === '行' || unit === 'line' || unit === 'lines' ? n * baseFontPt : n
  return round1(Math.min(120, Math.max(0, ptVal)))
}

/** 解析倍行距修饰：`行距=1.5` / `行距=1.5倍` / `line=1.5`（范围 0.8..4） */
function parseLineSpacingToken(raw: string): number | null {
  const m = /^(?:行距|line)\s*[=:]\s*([\d.]+)\s*(倍|x)?$/i.exec(raw.trim())
  if (m == null) return null
  const n = Number(m[1])
  if (!Number.isFinite(n) || n <= 0) return null
  return round2(Math.min(4, Math.max(0.8, n)))
}

/** 手写/导入的标记两侧可能混用【】〖〗；行首标记（可带 `|居中|段前=12pt|行距=1.5` 等修饰） + 可选行尾同标记 */
const MARK_RE = /^[【〖]([^【】〖〗]{1,4096})[】〗](.*)$/
/** 变量：`{{key}}` / `{{key#br=10,18}}` / `{{key|默认值}}`；支持中文键名与折行修饰，避免把正文花括号当变量 */
const VAR_RE = /\{\{\s*([A-Za-z0-9_.\-\u4e00-\u9fff]+(?:#br=[0-9,\s]+)?)\s*(?:\|\s*([^}]*))?\}\}/gi
/** 兼容老口径：`{{project}}` / `{{date}}` */
const VAR_ALIAS: Record<string, string> = { project: 'project.name', date: 'doc.date' }

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

function decodeCoverSoftBreaks(raw: string): string {
  return raw.replace(/<br\s*\/?>/gi, '\n')
}

function encodeCoverSoftBreaks(text: string): string {
  return text.replace(/\r\n?/g, '\n').replace(/\n/g, '<br>')
}

/** 把行尾的 `【/标记】`（或老板习惯的 `【标记】`）剥掉：行首模板已经定过类型 */
function stripClosing(body: string, marker: string): string {
  const m = escapeRe(marker)
  const re = new RegExp('\\s*[【〖]\\/?' + m + '(?:[|｜][^【】〖〗]*)?[】〗]\\s*$')
  return body.replace(re, '')
}

/** 空行标记后面的次数：`×3` / `x3` / `3` / `3行`；认不出就 1 次 */
function blankRepeat(body: string): number {
  const t = body.trim().replace(/^[×xX*]\s*/, '').replace(/\s*行$/, '')
  if (t === '') return 1
  const n = Number(t)
  if (!Number.isInteger(n) || n < 1) return 1
  return Math.min(n, 30)
}

/** 图片宽：`宽=4cm` / `width=4.5` / 裸 `4cm`；未写宽时按 defaultWidth 返回（background 为 undefined = 整页铺满） */
function parseImageWidth(raw: string, defaultWidth: number | undefined): number | undefined {
  const m = /(?:宽|width)\s*[=:]\s*([\d.]+)\s*(cm)?/i.exec(raw) ?? /(?:^|[|｜])\s*([\d.]+)\s*cm\s*(?:$|[|｜])/i.exec(raw)
  if (m == null) return defaultWidth
  const n = Number(m[1])
  return Number.isFinite(n) && n > 0 ? Math.min(n, 40) : defaultWidth
}

/** 图片旋转角：`旋转=90` / `旋转=90°` / `rotate=90` / `rot=90` */
function parseImageRotateToken(raw: string): ImageRotateDeg | undefined {
  const m = /^(?:旋转|rotate|rot)\s*[=:]\s*([+-]?\d+(?:\.\d+)?)\s*(?:°|度|deg)?$/i.exec(raw.trim())
  if (m == null) return undefined
  return normalizeImageRotate(Number(m[1]))
}

/** 图片行：`路径 | 宽=4cm | 左对齐 | 旋转=90`；路径里允许有空格（中文文件名常见） */
function parseImageBody(body: string, defaultWidth: number | undefined): { path: string; width?: number; align?: CoverAlign; rotate?: ImageRotateDeg } | null {
  const t = body.trim()
  if (t === '') return null
  const bar = t.search(/[|｜]/)
  const path = (bar < 0 ? t : t.slice(0, bar)).trim().replace(/^["'“”]|["'“”]$/g, '')
  if (path === '') return null
  const rest = bar < 0 ? '' : t.slice(bar + 1)
  let align: CoverAlign | undefined
  let rotate: ImageRotateDeg | undefined
  for (const part of rest.split(/[|｜]/)) {
    const a = parseAlignToken(part)
    if (a != null) align = a
    const r = parseImageRotateToken(part)
    if (r != null) rotate = r
  }
  const width = parseImageWidth(rest, defaultWidth)
  return {
    path,
    ...(width != null ? { width } : {}),
    ...(align != null ? { align } : {}),
    ...(rotate != null && rotate !== 0 ? { rotate } : {}),
  }
}

/** 剥离 Markdown 管道语法紧邻的至多 1 个前导空格与至多 1 个尾随空格（保留其余用户显式空格） */
function stripPipePadding(raw: string): string {
  let s = raw
  if (s.startsWith(' ')) s = s.slice(1)
  if (s.endsWith(' ')) s = s.slice(0, -1)
  return s
}

/** 拆一行 GFM 管道表（处理 `\|` 转义；无损保留单元格内空格、`&nbsp;` 与 `<br>` 换行；空单元格保留） */
function splitPipeRow(line: string): string[] {
  let s = line.trim()
  if (s.startsWith('|')) s = s.slice(1)
  if (s.endsWith('|')) {
    let slashes = 0
    for (let i = s.length - 2; i >= 0 && s.charCodeAt(i) === 92; i -= 1) slashes += 1
    if (slashes % 2 === 0) s = s.slice(0, -1)
  }
  const out: string[] = []
  let buf = ''
  for (let i = 0; i < s.length; i += 1) {
    if (s[i] === '\\' && s[i + 1] === '|') { buf += '|'; i += 1; continue }
    if (s[i] === '|') {
      out.push(stripPipePadding(buf).replace(/&nbsp;/gi, ' ').replace(/<br\s*\/?>/gi, '\n'))
      buf = ''
      continue
    }
    buf += s[i]
  }
  out.push(stripPipePadding(buf).replace(/&nbsp;/gi, ' ').replace(/<br\s*\/?>/gi, '\n'))
  return out
}

function isPipeCandidate(line: string): boolean {
  const t = line.trim()
  if (t === '' || !t.includes('|')) return false
  if (t.startsWith('|')) return true
  return !t.startsWith('【') && !t.startsWith('〖')
}

function parseColAligns(sepCells: string[]): Array<'left' | 'center' | 'right'> {
  return sepCells.map((c) => {
    const t = c.trim()
    const l = t.startsWith(':')
    const r = t.endsWith(':')
    if (l && r) return 'center'
    if (r) return 'right'
    return 'left'
  })
}

/**
 * 解析封面 MD。**纯函数**：不读盘、不渲染变量。
 *
 * 行序 = 封面块序；解析不出任何块时 `lines` 为空（调用方据此报"封面 MD 是空的"）。
 */
export function parseCoverMd(md: string): CoverMdParseResult {
  const lines: CoverMdLine[] = []
  const warnings: string[] = []
  const text = String(md ?? '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  const rawLines = text.split('\n')
  let pendingTableBorderless = false
  let pendingTableStyle: CoverTableStyle | undefined
  let pendingTableFontSize: number | undefined
  let pendingTableColWidths: number[] | undefined
  let pendingTableRowHeights: Array<number | null> | undefined

  for (let i = 0; i < rawLines.length; i += 1) {
    const line = rawLines[i].trim()
    if (line === '') continue // 普通空行只是分隔，不留白（要留白写【封面空行】）

    // 动态表单表格独立占位行 `{{table:key}}`
    const ftTok = FORM_TABLE_TOKEN_RE.exec(line)
    if (ftTok != null) {
      lines.push({
        kind: 'formTable',
        formTableKey: ftTok[1],
        ...(pendingTableBorderless ? { borderless: true } : {}),
        ...(pendingTableStyle != null ? { tableStyle: pendingTableStyle } : {}),
        ...(pendingTableFontSize != null ? { fontSize: pendingTableFontSize } : {}),
      })
      pendingTableBorderless = false
      pendingTableStyle = undefined
      pendingTableFontSize = undefined
      continue
    }

    // Markdown 标题 `# ` .. `###### `
    const mdH = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line)
    if (mdH != null) {
      pendingTableBorderless = false
      pendingTableStyle = undefined
      lines.push({ kind: 'heading', level: mdH[1].length, text: mdH[2].trim() })
      continue
    }

    // Markdown 管道表：当前行与下一行构成「表头 + GFM 分隔行」
    if (isPipeCandidate(line) && i + 1 < rawLines.length) {
      const nextLine = rawLines[i + 1].trim()
      if (isPipeCandidate(nextLine)) {
        const sepCells = splitPipeRow(nextLine)
        if (isTableSeparatorCells(sepCells)) {
          const headCells = splitPipeRow(line)
          const rawRows: string[][] = [headCells]
          const colAligns = parseColAligns(sepCells)
          let j = i + 2
          while (j < rawLines.length) {
            const rl = rawLines[j].trim()
            if (!isPipeCandidate(rl)) break
            rawRows.push(splitPipeRow(rl))
            j += 1
          }
          const cols = Math.max(colAligns.length, ...rawRows.map((r) => r.length))
          const normRows = rawRows.map((r) => (r.length >= cols ? r.slice(0, cols) : [...r, ...new Array<string>(cols - r.length).fill('')]))
          const normAligns: Array<'left' | 'center' | 'right'> = new Array<'left' | 'center' | 'right'>(cols).fill('left').map((d, c) => colAligns[c] ?? d)
          const merged = parseTableMerges(normRows, { auto: false })
          for (const w of merged.warnings) warnings.push('封面表格：' + w)
          lines.push({
            kind: 'table',
            rows: merged.rows,
            cells: merged.cells,
            ...(pendingTableBorderless ? { borderless: true } : {}),
            ...(pendingTableStyle != null ? { tableStyle: pendingTableStyle } : {}),
            ...(pendingTableFontSize != null ? { fontSize: pendingTableFontSize } : {}),
            ...(pendingTableColWidths != null ? { colWidths: pendingTableColWidths } : {}),
            ...(pendingTableRowHeights != null ? { rowHeights: pendingTableRowHeights } : {}),
            ...(normAligns.some((a) => a !== 'left') ? { colAligns: normAligns } : {}),
          })
          pendingTableBorderless = false
          pendingTableStyle = undefined
          pendingTableFontSize = undefined
          pendingTableColWidths = undefined
          pendingTableRowHeights = undefined
          i = j - 1
          continue
        }
      }
    }

    // 兼容标准表格元数据注释行 `<!-- 表格|框线=无边框|字号=9pt|列宽=...|行高=... -->`（及旧 `【表格|...】`）
    const tblMetaComment = /^<!--\s*表格\s*[|｜](.+?)\s*-->$/.exec(line)
      ?? /^[【〖]表格[|｜]([^】〗]+)[】〗]$/.exec(line)
    if (tblMetaComment != null) {
      const metaMods = tblMetaComment[1].split(/[|｜]/).map((s) => s.trim()).filter((s) => s !== '')
      const ts = parseTableStyleMod(metaMods, '')
      pendingTableStyle = ts
      pendingTableBorderless = ts === 'borderless'
      pendingTableFontSize = undefined
      for (const mod of metaMods) {
        const sz = parseSizeToken(mod)
        if (sz != null) { pendingTableFontSize = sz; break }
      }
      pendingTableColWidths = parseTableColWidthsMod(metaMods)
      pendingTableRowHeights = parseTableRowHeightsMod(metaMods)
      continue
    }

    // 兼容 HTML 分节指令注释（`<!-- orientation: landscape; size: A3 -->`）
    const htmlDir = parseSectionDirectiveComment(line)
    if (htmlDir != null) {
      pendingTableBorderless = false
      lines.push({
        kind: 'orientation',
        orientation: htmlDir.orientation,
        ...(htmlDir.paperSize != null ? { paperSize: htmlDir.paperSize } : {}),
      })
      continue
    }

    // 手写内容以【开头时用 \【 转义
    if (line.startsWith('\\【') || line.startsWith('\\〖')) {
      pendingTableBorderless = false
      lines.push({ kind: 'text', text: decodeCoverSoftBreaks(line.slice(1)) })
      continue
    }
    const m = MARK_RE.exec(line)
    if (m == null) {
      pendingTableBorderless = false
      lines.push({ kind: 'text', text: decodeCoverSoftBreaks(line) })
      continue
    }
    const rawHead = m[1].trim()
    const headParts = rawHead.split(/[|｜]/).map((s) => s.trim()).filter((s) => s !== '')
    const marker = (headParts[0] ?? '').replace(/[：:]$/, '')
    const mods = headParts.slice(1)
    const body = m[2]
    const hMarker = HEADING_MARKER_RE.exec(marker)
    const spec: { kind: CoverLineKind; role?: CoverImageRole; level?: number } | undefined = hMarker != null
      ? { kind: 'heading', level: Number(hMarker[1]) }
      : COVER_MARKERS[marker]
    if (spec == null) {
      pendingTableBorderless = false
      pendingTableStyle = undefined
      // 不认识的标记：不猜，整行按普通段落印出来（并提醒），避免内容凭空消失
      warnings.push('不认识的封面标记【' + rawHead + '】，这一行按普通段落处理：' + line.slice(0, 40))
      lines.push({ kind: 'text', text: decodeCoverSoftBreaks(line) })
      continue
    }

    if (spec.kind === 'table') {
      const ts = parseTableStyleMod(mods, body)
      pendingTableStyle = ts
      pendingTableBorderless = ts === 'borderless'
      pendingTableFontSize = undefined
      for (const mod of mods) {
        const sz = parseSizeToken(mod)
        if (sz != null) { pendingTableFontSize = sz; break }
      }
      pendingTableColWidths = parseTableColWidthsMod(mods)
      pendingTableRowHeights = parseTableRowHeightsMod(mods)
      continue
    }
    pendingTableBorderless = false
    pendingTableStyle = undefined
    pendingTableFontSize = undefined
    pendingTableColWidths = undefined
    pendingTableRowHeights = undefined

    if (spec.kind === 'formTable') {
      const key = stripClosing(body, marker).trim().replace(/^\{\{\s*table\s*:\s*|\s*\}\}$/g, '').trim()
      if (key === '') {
        warnings.push('动态表格缺少绑定键名，已跳过')
        continue
      }
      const ts = parseTableStyleMod(mods, '')
      lines.push({
        kind: 'formTable',
        formTableKey: key,
        ...(ts === 'borderless' ? { borderless: true } : {}),
        ...(ts != null ? { tableStyle: ts } : {}),
      })
      continue
    }

    const parseInlineBlockStyleMods = (modList: string[], defaultPt: number) => {
      let font: string | undefined
      let westFont: string | undefined
      let size: number | undefined
      let bold: boolean | undefined
      let italic: boolean | undefined
      let underline: boolean | undefined
      let strike: boolean | undefined
      let color: string | undefined
      let align: CoverAlign | undefined
      let spaceBefore: number | undefined
      let spaceAfter: number | undefined
      let lineSpacing: number | undefined
      let firstLineIndent: number | undefined
      for (const mod of modList) {
        const sz = parseSizeToken(mod)
        if (sz != null) size = sz
      }
      const refPt = size ?? defaultPt
      for (const mod of modList) {
        const fn = parseFontToken(mod)
        if (fn != null) { font = fn; continue }
        const wf = parseWestFontToken(mod)
        if (wf != null) { westFont = wf; continue }
        if (parseSizeToken(mod) != null) continue
        const bd = parseBoldToken(mod)
        if (bd != null) { bold = bd; continue }
        const it = parseItalicToken(mod)
        if (it != null) { italic = it; continue }
        const ul = parseUnderlineToken(mod)
        if (ul != null) { underline = ul; continue }
        const st = parseStrikeToken(mod)
        if (st != null) { strike = st; continue }
        const cl = parseColorToken(mod)
        if (cl != null) { color = cl; continue }
        const a = parseAlignToken(mod)
        if (a != null) { align = a; continue }
        const sb = parseSpaceToken(mod, 'before', refPt)
        if (sb != null) { spaceBefore = sb; continue }
        const sa = parseSpaceToken(mod, 'after', refPt)
        if (sa != null) { spaceAfter = sa; continue }
        const ls = parseLineSpacingToken(mod)
        if (ls != null) { lineSpacing = ls; continue }
        const ind = parseFirstLineIndentToken(mod)
        if (ind != null) { firstLineIndent = ind; continue }
      }
      return {
        ...(font != null ? { font } : {}),
        ...(westFont != null ? { westFont } : {}),
        ...(size != null ? { size } : {}),
        ...(bold != null ? { bold } : {}),
        ...(italic != null ? { italic } : {}),
        ...(underline != null ? { underline } : {}),
        ...(strike != null ? { strike } : {}),
        ...(color != null ? { color } : {}),
        ...(align != null ? { align } : {}),
        ...(spaceBefore != null ? { spaceBefore } : {}),
        ...(spaceAfter != null ? { spaceAfter } : {}),
        ...(lineSpacing != null ? { lineSpacing } : {}),
        ...(firstLineIndent != null ? { firstLineIndent } : {}),
      }
    }

    if (spec.kind === 'heading') {
      const value = decodeCoverSoftBreaks(stripClosing(body, marker).trim())
      if (value === '') {
        continue
      }
      const lv = ('level' in spec && typeof spec.level === 'number') ? spec.level : 1
      lines.push({
        kind: 'heading',
        level: lv,
        text: value,
        ...parseInlineBlockStyleMods(mods, 16),
      })
      continue
    }

    if (spec.kind === 'figureCaption' || spec.kind === 'tableCaption') {
      const value = decodeCoverSoftBreaks(stripClosing(body, marker).trim())
      if (value === '') continue
      lines.push({
        kind: spec.kind,
        text: value,
        ...parseInlineBlockStyleMods(mods, 10.5),
      })
      continue
    }

    const legacyProps = LEGACY_COVER_MARKER_PROPS[marker]
    let modFont: string | undefined
    let modWestFont: string | undefined
    let modSize: number | undefined
    let modBold: boolean | undefined
    let modItalic: boolean | undefined
    let modUnderline: boolean | undefined
    let modStrike: boolean | undefined
    let modColor: string | undefined
    let modAlign: CoverAlign | undefined
    let modOrient: CoverOrientation | undefined
    let modPaperSize: DocPaperSize | undefined
    let modSpaceBefore: number | undefined
    let modSpaceAfter: number | undefined
    let modLineSpacing: number | undefined
    let modFirstLineIndent: number | undefined
    let modRotate: ImageRotateDeg | undefined
    // 先预扫字号，确保 `段前=0.5行` 等行单位按当前行字号折算
    for (const mod of mods) {
      const sz = parseSizeToken(mod)
      if (sz != null) modSize = sz
    }
    const baseFontPt = modSize ?? legacyProps?.size ?? 12
    for (const mod of mods) {
      const fn = parseFontToken(mod)
      if (fn != null) { modFont = fn; continue }
      const wf = parseWestFontToken(mod)
      if (wf != null) { modWestFont = wf; continue }
      if (parseSizeToken(mod) != null) continue
      const bd = parseBoldToken(mod)
      if (bd != null) { modBold = bd; continue }
      const it = parseItalicToken(mod)
      if (it != null) { modItalic = it; continue }
      const ul = parseUnderlineToken(mod)
      if (ul != null) { modUnderline = ul; continue }
      const st = parseStrikeToken(mod)
      if (st != null) { modStrike = st; continue }
      const cl = parseColorToken(mod)
      if (cl != null) { modColor = cl; continue }
      const a = parseAlignToken(mod)
      if (a != null) { modAlign = a; continue }
      const o = parseOrientationToken(mod)
      if (o != null) { modOrient = o; continue }
      const ps = parsePaperSizeToken(mod)
      if (ps != null) { modPaperSize = ps; continue }
      const sb = parseSpaceToken(mod, 'before', baseFontPt)
      if (sb != null) { modSpaceBefore = sb; continue }
      const sa = parseSpaceToken(mod, 'after', baseFontPt)
      if (sa != null) { modSpaceAfter = sa; continue }
      const ls = parseLineSpacingToken(mod)
      if (ls != null) { modLineSpacing = ls; continue }
      const ind = parseFirstLineIndentToken(mod)
      if (ind != null) { modFirstLineIndent = ind; continue }
      const rot = parseImageRotateToken(mod)
      if (rot != null) { modRotate = rot; continue }
    }

    if (spec.kind === 'orientation') {
      const bodyParsed = parseOrientAndSizeTokens([stripClosing(body, marker)])
      const orient = modOrient ?? bodyParsed.orientation
      const paperSize = modPaperSize ?? bodyParsed.paperSize
      if (orient == null) {
        warnings.push('页面方向设置无效（请设为横向或纵向）')
        continue
      }
      lines.push({ kind: 'orientation', orientation: orient, ...(paperSize != null ? { paperSize } : {}) })
      continue
    }
    if (spec.kind === 'section') {
      const margins = parseMarginsMods(mods, stripClosing(body, marker))
      if (margins == null) {
        warnings.push('页边距设置缺少有效数值，已跳过')
        continue
      }
      lines.push({ kind: 'section', margins })
      continue
    }
    if (spec.kind === 'blank') {
      const spacingProps = {
        ...(modSpaceBefore != null ? { spaceBefore: modSpaceBefore } : {}),
        ...(modSpaceAfter != null ? { spaceAfter: modSpaceAfter } : {}),
        ...(modLineSpacing != null ? { lineSpacing: modLineSpacing } : {}),
      }
      for (let k = 0; k < blankRepeat(body); k += 1) lines.push({ kind: 'blank', ...spacingProps })
      continue
    }
    if (spec.kind === 'pagebreak') {
      const bodyTrim = stripClosing(body, marker).trim()
      const bodyParsed = bodyTrim !== '' ? parseOrientAndSizeTokens([bodyTrim]) : {}
      const orient = modOrient ?? bodyParsed.orientation
      const paperSize = modPaperSize ?? bodyParsed.paperSize
      if (bodyTrim !== '' && bodyParsed.orientation == null && bodyParsed.paperSize == null) {
        warnings.push('分页符后的多余文字已忽略：' + bodyTrim.slice(0, 40))
      }
      lines.push({
        kind: 'pagebreak',
        ...(orient != null ? { orientation: orient } : {}),
        ...(paperSize != null ? { paperSize } : {}),
      })
      continue
    }
    if (spec.kind === 'image') {
      const role = spec.role ?? 'body'
      const img = parseImageBody(body, role === 'background' ? undefined : 4)
      if (img == null) {
        warnings.push('图片块缺少图片路径，已跳过')
        continue
      }
      const align = modAlign ?? img.align
      const rotate = img.rotate ?? modRotate
      lines.push({
        kind: 'image',
        image: img.path,
        ...(role !== 'body' ? { role } : {}),
        ...(img.width != null ? { width: img.width } : {}),
        ...(align != null ? { align } : {}),
        ...(rotate != null && rotate !== 0 ? { rotate } : {}),
      })
      continue
    }
    const value = decodeCoverSoftBreaks(stripClosing(body, marker).trim())
    if (value === '') {
      if (SILENT_EMPTY_PARA_MARKERS.has(marker)) {
        if (mods.length > 0 || lines.length > 0) {
          lines.push({
            kind: 'blank',
            ...(modSpaceBefore != null ? { spaceBefore: modSpaceBefore } : {}),
            ...(modSpaceAfter != null ? { spaceAfter: modSpaceAfter } : {}),
            ...(modLineSpacing != null ? { lineSpacing: modLineSpacing } : {}),
          })
        }
        continue
      }
      warnings.push('封面标题内容为空，已跳过')
      continue
    }
    const effFont = modFont ?? legacyProps?.font
    const effSize = modSize ?? legacyProps?.size
    const effBold = modBold ?? legacyProps?.bold
    const effAlign = modAlign ?? legacyProps?.align ?? LEGACY_ALIGN_ONLY_MARKERS[marker]
    const effLineSpacing = modLineSpacing ?? legacyProps?.lineSpacing
    lines.push({
      kind: 'text',
      text: value,
      ...(effFont != null ? { font: effFont } : {}),
      ...(modWestFont != null ? { westFont: modWestFont } : {}),
      ...(effSize != null ? { size: effSize } : {}),
      ...(effBold != null ? { bold: effBold } : {}),
      ...(modItalic != null ? { italic: modItalic } : {}),
      ...(modUnderline != null ? { underline: modUnderline } : {}),
      ...(modStrike != null ? { strike: modStrike } : {}),
      ...(modColor != null ? { color: modColor } : {}),
      ...(effAlign != null ? { align: effAlign } : {}),
      ...(modSpaceBefore != null ? { spaceBefore: modSpaceBefore } : {}),
      ...(modSpaceAfter != null ? { spaceAfter: modSpaceAfter } : {}),
      ...(effLineSpacing != null ? { lineSpacing: effLineSpacing } : {}),
      ...(modFirstLineIndent != null ? { firstLineIndent: modFirstLineIndent } : {}),
    })
  }
  return { lines, warnings }
}

export interface CoverRenderOptions {
  /** 变量表（`project.name` / `doc.date` …）；键就是《项目信息清单》的点号键 */
  vars?: Record<string, unknown>
  /** 预览模式：缺值用 `〔未填：key〕` 占位，方便在界面上看出还差什么 */
  preview?: boolean
  /** 隐藏「变量 xxx 没有值」提醒（全局模板库无项目上下文时使用；语法/格式类提醒仍保留） */
  suppressMissingVarWarnings?: boolean
}

export interface CoverRenderResult {
  lines: CoverMdLine[]
  warnings: string[]
}

function renderVarsInString(
  raw: string,
  vars: Record<string, unknown>,
  preview: boolean,
  warnings: string[],
  seenMissing: Set<string>,
  suppressMissingVarWarnings: boolean,
): string {
  const missing: string[] = []
  const rendered = raw.replace(VAR_RE, (_all, rawKey: string, fallback: string | undefined) => {
    const { key: parsedKey, breaks } = parseVarKeyAndBreaks(rawKey)
    const key = VAR_ALIAS[parsedKey] ?? parsedKey
    const value = vars[key]
    const text = typeof value === 'string' ? value.trim() : (value == null ? '' : String(value).trim())
    if (text !== '') return applyVarLineBreaks(text, breaks)
    if (fallback != null && fallback.trim() !== '') return applyVarLineBreaks(fallback.trim(), breaks)
    missing.push(key)
    return preview ? '〔未填：' + key + '〕' : ''
  })
  if (!suppressMissingVarWarnings) {
    for (const key of missing) {
      if (seenMissing.has(key)) continue
      seenMissing.add(key)
      warnings.push('封面：变量 ' + key + ' 没有值' + (preview ? '（预览用〔未填〕占位）' : '，这一处留空'))
    }
  }
  return rendered
}

/**
 * 渲染行文字里的变量。**缺值不印占位符**：
 *  - 有 `{{key|默认值}}` → 用默认值；
 *  - 没有默认值 → 空串，并记 warning；
 *  - 整行只剩空串 → 这一行不出现（与封面预设"取不到值就跳过这一行"同口径）。
 * 预览模式例外：缺值显示 `〔未填：key〕`，行不删（人要知道还差哪一项）。
 */
export function renderCoverLines(lines: CoverMdLine[], opts: CoverRenderOptions = {}): CoverRenderResult {
  const vars = opts.vars ?? {}
  const preview = opts.preview === true
  const suppressMissing = opts.suppressMissingVarWarnings === true
  const out: CoverMdLine[] = []
  const warnings: string[] = []
  const seenMissing = new Set<string>()
  for (const line of lines) {
    if (line.kind === 'table' && Array.isArray(line.rows)) {
      const nextRows = line.rows.map((r) => r.map((cell) => renderVarsInString(cell, vars, preview, warnings, seenMissing, suppressMissing)))
      const nextCells = line.cells == null
        ? undefined
        : line.cells.map((r, ri) => r.map((c, ci) => (
          c.merged === true || c.vmerge === 'continue'
            ? { ...c }
            : { ...c, text: nextRows[ri]?.[ci] ?? renderVarsInString(c.text, vars, preview, warnings, seenMissing, suppressMissing) }
        )))
      out.push({ ...line, rows: nextRows, ...(nextCells != null ? { cells: nextCells } : {}) })
      continue
    }
    if (line.kind === 'heading' || line.kind === 'figureCaption' || line.kind === 'tableCaption') {
      const rendered = line.text != null ? renderVarsInString(line.text, vars, preview, warnings, seenMissing, suppressMissing) : ''
      out.push({ ...line, text: rendered })
      continue
    }
    if (line.kind !== 'text' || line.text == null) {
      out.push(line)
      continue
    }
    const rendered = renderVarsInString(line.text, vars, preview, warnings, seenMissing, suppressMissing)
    if (!preview && rendered.trim() === '') {
      warnings.push('封面：这一行取不到值，已跳过（' + line.text.slice(0, 40) + '）')
      continue
    }
    out.push({ ...line, text: rendered })
  }
  return { lines: out, warnings }
}

/** 一行的可读文字（预览/日志用） */
export function coverLineText(line: CoverMdLine): string {
  if (line.kind === 'blank') return '（空行）'
  if (line.kind === 'pagebreak') {
    const parts: string[] = []
    if (line.paperSize != null) parts.push(line.paperSize)
    if (line.orientation === 'landscape') parts.push('横向')
    else if (line.orientation === 'portrait') parts.push('纵向')
    return parts.length > 0 ? '（分页·' + parts.join(' ') + '）' : '（分页）'
  }
  if (line.kind === 'orientation') {
    const oriTxt = line.orientation === 'landscape' ? '横向' : '纵向'
    return '（页面方向：' + (line.paperSize != null ? line.paperSize + ' ' : '') + oriTxt + '）'
  }
  if (line.kind === 'section') {
    const m = line.margins
    if (m != null) {
      const parts: string[] = []
      if (m.top != null) parts.push('上=' + String(round2(m.top)))
      if (m.bottom != null) parts.push('下=' + String(round2(m.bottom)))
      if (m.left != null) parts.push('左=' + String(round2(m.left)))
      if (m.right != null) parts.push('右=' + String(round2(m.right)))
      if (parts.length > 0) return '（页边距：' + parts.join(' / ') + ' cm）'
    }
    return '（分节）'
  }
  if (line.kind === 'table') return '[表格 ' + String(line.rows?.length ?? 0) + ' 行]'
  if (line.kind === 'formTable') return '[动态表格 {{table:' + String(line.formTableKey ?? '') + '}}]'
  if (line.kind === 'heading') return '[标题' + String(line.level ?? 1) + '] ' + String(line.text ?? '')
  if (line.kind === 'image') {
    const tag = line.role === 'background' ? '[背景图] ' : line.role === 'header' ? '[页眉图] ' : line.role === 'footer' ? '[页脚图] ' : '[图片] '
    return tag + String(line.image ?? '')
  }
  return String(line.text ?? '')
}

function escapePipeCell(s: string): string {
  const norm = String(s ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/\u00a0/g, ' ')
    .replace(/\|/g, '\\|')
    .replace(/\n/g, '<br>')
  return norm
    .replace(/^ +/, (m) => '&nbsp;'.repeat(m.length))
    .replace(/ +$/, (m) => '&nbsp;'.repeat(m.length))
}

function sepCellForAlign(a: CoverAlign | undefined): string {
  if (a === 'center') return ':---:'
  if (a === 'right') return '---:'
  return '---'
}

function formatSpacingMods(l: Pick<CoverMdLine, 'spaceBefore' | 'spaceAfter' | 'lineSpacing'>): string {
  let s = ''
  if (l.spaceBefore != null && Number.isFinite(l.spaceBefore)) s += '|段前=' + String(round1(l.spaceBefore)) + 'pt'
  if (l.spaceAfter != null && Number.isFinite(l.spaceAfter)) s += '|段后=' + String(round1(l.spaceAfter)) + 'pt'
  if (l.lineSpacing != null && Number.isFinite(l.lineSpacing)) s += '|行距=' + String(round2(l.lineSpacing))
  return s
}

/**
 * 把解析后的封面块**写回 MD**（老预设转成可编辑 MD 时用）。
 * 与 `parseCoverMd` 互逆：空行/图片/分页/方向/表格写成显式标记，文字写成对应样式标记。
 */
export function serializeCoverMd(lines: CoverMdLine[]): string {
  const out: string[] = []
  for (const l of lines) {
    if (l.kind === 'blank') { out.push('【封面空行' + formatSpacingMods(l) + '】'); continue }
    if (l.kind === 'orientation') {
      out.push('【页面方向】' + (l.orientation === 'landscape' ? '横向' : '纵向') + (l.paperSize != null ? ' ' + l.paperSize : ''))
      continue
    }
    if (l.kind === 'section') {
      const m = l.margins
      if (m != null) {
        const parts: string[] = []
        const fmt = (v: number): string => String(round2(Math.max(0.5, Math.min(8, v))))
        if (m.top != null && Number.isFinite(m.top)) parts.push('上=' + fmt(m.top))
        if (m.bottom != null && Number.isFinite(m.bottom)) parts.push('下=' + fmt(m.bottom))
        if (m.left != null && Number.isFinite(m.left)) parts.push('左=' + fmt(m.left))
        if (m.right != null && Number.isFinite(m.right)) parts.push('右=' + fmt(m.right))
        if (parts.length > 0) out.push('【页边距|' + parts.join('|') + '】')
      }
      continue
    }
    if (l.kind === 'pagebreak') {
      const o = l.orientation === 'landscape' ? '|横向' : l.orientation === 'portrait' ? '|纵向' : ''
      const ps = l.paperSize != null ? '|' + l.paperSize : ''
      out.push('【封面分页' + o + ps + '】')
      continue
    }
    if (l.kind === 'formTable' && l.formTableKey != null && l.formTableKey !== '') {
      const tsMod = l.tableStyle === 'borderless' || l.borderless ? '|无边框'
        : l.tableStyle === 'threeLine' ? '|三线表'
          : l.tableStyle === 'doubleOuter' ? '|外双内单'
            : l.tableStyle === 'grid' ? '|全网格' : ''
      out.push('【动态表格' + tsMod + '】' + l.formTableKey)
      continue
    }
    const formatLineStyleMods = (line: CoverMdLine): string[] => {
      const mods: string[] = []
      if (line.font != null && line.font.trim() !== '') mods.push('字体=' + line.font.trim())
      if (line.westFont != null && line.westFont.trim() !== '') mods.push('西文字体=' + line.westFont.trim())
      if (line.size != null && Number.isFinite(line.size) && line.size > 0) mods.push('字号=' + String(round1(line.size)) + 'pt')
      if (line.bold === true) mods.push('加粗')
      else if (line.bold === false) mods.push('常规')
      if (line.italic === true) mods.push('斜体')
      if (line.underline === true) mods.push('下划线')
      if (line.strike === true) mods.push('删除线')
      if (line.color != null && line.color.trim() !== '') mods.push('颜色=' + line.color.trim())
      if (line.align != null) mods.push(alignLabel(line.align))
      if (line.spaceBefore != null && Number.isFinite(line.spaceBefore)) mods.push('段前=' + String(round1(line.spaceBefore)) + 'pt')
      if (line.spaceAfter != null && Number.isFinite(line.spaceAfter)) mods.push('段后=' + String(round1(line.spaceAfter)) + 'pt')
      if (line.lineSpacing != null && Number.isFinite(line.lineSpacing)) mods.push('行距=' + String(round2(line.lineSpacing)))
      if (line.firstLineIndent != null && Number.isFinite(line.firstLineIndent)) mods.push('首行缩进=' + String(line.firstLineIndent))
      return mods
    }
    if (l.kind === 'heading') {
      const lv = Math.max(1, Math.min(9, l.level ?? 1))
      const mods = formatLineStyleMods(l)
      out.push('【标题' + String(lv) + (mods.length > 0 ? '|' + mods.join('|') : '') + '】' + encodeCoverSoftBreaks(String(l.text ?? '')))
      continue
    }
    if (l.kind === 'figureCaption' || l.kind === 'tableCaption') {
      const mods = formatLineStyleMods(l)
      out.push('【' + (l.kind === 'figureCaption' ? '图注' : '表注') + (mods.length > 0 ? '|' + mods.join('|') : '') + '】' + encodeCoverSoftBreaks(String(l.text ?? '')))
      continue
    }
    if (l.kind === 'table') {
      const rows = l.rows ?? []
      if (rows.length === 0) continue
      const cols = rows.reduce((m, r) => Math.max(m, r.length), 0)
      if (cols === 0) continue
      const tblMods: string[] = []
      if (l.tableStyle === 'borderless' || l.borderless === true) tblMods.push('无边框')
      else if (l.tableStyle === 'threeLine') tblMods.push('三线表')
      else if (l.tableStyle === 'doubleOuter') tblMods.push('外双内单')
      else if (l.tableStyle === 'grid') tblMods.push('全网格')
      if (l.fontSize != null && Number.isFinite(l.fontSize) && l.fontSize >= 6 && l.fontSize <= 72) {
        tblMods.push('字号=' + String(Math.round(l.fontSize * 10) / 10) + 'pt')
      }
      if (l.colWidths != null && l.colWidths.length > 0) {
        tblMods.push('列宽=' + l.colWidths.map((w) => String(Math.round(w * 100) / 100)).join(','))
      }
      if (l.rowHeights != null && l.rowHeights.some((h) => h != null && h > 0)) {
        tblMods.push('行高=' + l.rowHeights.map((h) => (h != null && h > 0 ? String(Math.round(h * 10) / 10) : '0')).join(','))
      }
      if (tblMods.length > 0) out.push('【封面表格|' + tblMods.join('|') + '】')
      const mdRows = rows.map((row, ri) => {
        const padded: string[] = []
        for (let ci = 0; ci < cols; ci += 1) {
          const spec = l.cells?.[ri]?.[ci]
          if (spec?.merged === true) { padded.push('【合并左】'); continue }
          if (spec?.vmerge === 'continue') { padded.push('【合并上】'); continue }
          let cellRaw = spec?.text ?? row[ci] ?? ''
          if (spec?.shading != null) cellRaw = setCellShading(cellRaw, spec.shading)
          if (spec?.vAlign != null) cellRaw = setCellVAlign(cellRaw, spec.vAlign)
          if (spec?.align != null) cellRaw = setCellAlign(cellRaw, spec.align)
          if (spec?.font != null) cellRaw = setCellFont(cellRaw, spec.font)
          if (spec?.fontSize != null) cellRaw = setCellFontSize(cellRaw, spec.fontSize)
          if (spec?.borders != null) cellRaw = setCellBorders(cellRaw, spec.borders)
          padded.push(escapePipeCell(cellRaw))
        }
        return '| ' + padded.join(' | ') + ' |'
      })
      const sep = '| ' + new Array<number>(cols).fill(0).map((_, ci) => sepCellForAlign(l.colAligns?.[ci])).join(' | ') + ' |'
      out.push(mdRows[0], sep, ...mdRows.slice(1))
      continue
    }
    if (l.kind === 'image') {
      const p = String(l.image ?? '').trim()
      if (p === '') continue
      const roleMarker = l.role === 'background' ? '封面背景' : l.role === 'header' ? '封面页眉图片' : l.role === 'footer' ? '封面页脚图片' : '封面图片'
      const alignMod = l.role !== 'background' && l.align != null && l.align !== 'center' ? '|' + alignLabel(l.align) : ''
      const w = l.width != null && Number.isFinite(l.width) && l.width > 0 ? '|宽=' + String(l.width) + 'cm' : ''
      const rot = normalizeImageRotate(l.rotate)
      const rotMod = rot !== 0 ? '|旋转=' + String(rot) : ''
      out.push('【' + roleMarker + alignMod + '】' + p + w + rotMod)
      continue
    }
    if (String(l.text ?? '').trim() === '') {
      out.push('【封面空行' + formatSpacingMods(l) + '】')
      continue
    }
    const mods: string[] = []
    if (l.font != null && l.font.trim() !== '') mods.push('字体=' + l.font.trim())
    if (l.westFont != null && l.westFont.trim() !== '') mods.push('西文字体=' + l.westFont.trim())
    if (l.size != null && Number.isFinite(l.size) && l.size > 0) mods.push('字号=' + String(round1(l.size)) + 'pt')
    if (l.bold === true) mods.push('加粗')
    else if (l.bold === false) mods.push('常规')
    if (l.italic === true) mods.push('斜体')
    if (l.underline === true) mods.push('下划线')
    if (l.strike === true) mods.push('删除线')
    if (l.color != null && l.color.trim() !== '') mods.push('颜色=' + l.color.trim())
    if (l.align != null) mods.push(alignLabel(l.align))
    if (l.spaceBefore != null && Number.isFinite(l.spaceBefore)) mods.push('段前=' + String(round1(l.spaceBefore)) + 'pt')
    if (l.spaceAfter != null && Number.isFinite(l.spaceAfter)) mods.push('段后=' + String(round1(l.spaceAfter)) + 'pt')
    if (l.lineSpacing != null && Number.isFinite(l.lineSpacing)) mods.push('行距=' + String(round2(l.lineSpacing)))
    if (l.firstLineIndent != null && Number.isFinite(l.firstLineIndent)) mods.push('首行缩进=' + String(l.firstLineIndent))
    out.push('【段落' + (mods.length > 0 ? '|' + mods.join('|') : '') + '】' + encodeCoverSoftBreaks(String(l.text ?? '')))
  }
  return out.join('\n') + (out.length > 0 ? '\n' : '')
}
