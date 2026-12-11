/**
 * 纯 TypeScript 零母版 OOXML (.docx) 出稿引擎（PoC）。
 *
 * 特点与边界：
 *  - 零 `node:fs`、零 `node:child_process`、零第三方 npm 依赖；
 *  - 只接受结构化 `OoxmlDocSpec`（向后兼容 `docgen.ts` 的 `DocSpec`）+ `loadImage` 回调，
 *    输出标准 `.docx` 的 `Uint8Array`；
 *  - ZIP 压缩默认使用 `node:zlib` 的 `deflateRawSync`，允许通过 `options.compress` 注入自定义压缩函数，
 *    可在 PC Node 与鸿蒙 DSH 宿主进程内直接秒级运行。
 */
import { deflateRawSync, deflateSync } from 'node:zlib'
import { stripLeadingHeadingNumber } from './headingnum.js'
import { matchStandalonePageRule, type DocFormatImagePageRule } from './imagepagerule.js'
import type {
  CoverLineSpec,
  DocBlock,
  DocCaptionStyle,
  DocHeaderStyle,
  DocHeadingStyle,
  DocSpec,
  DocStyle,
  DocTableTextStyle,
} from './docgen.js'
import type { CellBorderSide, TableCellBorders, TableCellSpec, TableColAlign } from './tablemerge.js'

/* ================================ 公开类型 ================================ */

export type PageOrientation = 'portrait' | 'landscape'
export type PageNumberFormat = 'none' | 'lowerRoman' | 'upperRoman' | 'decimal'
export type TocTabLeader = 'dot' | 'hyphen' | 'underscore' | 'none'
export type HeadingNumberingPreset = 'chapter' | 'chapterMixed' | 'chapterNumeric' | 'official' | 'numeric' | 'none'
export type TableStylePreset = 'doubleOuter' | 'grid' | 'threeLine' | 'borderless'
export type TextAlign = 'left' | 'center' | 'right' | 'both' | 'justify'

export interface OoxmlHeaderConfig extends DocHeaderStyle {
  font?: string
  westFont?: string
  size?: number
  /** 页眉底部分隔线（默认 true） */
  underline?: boolean
  /** 目录节是否显示页眉（默认 false） */
  showOnToc?: boolean
}

export interface OoxmlFooterConfig {
  pageNumber: boolean
  text: string
  font?: string
  westFont?: string
  size?: number
  align?: 'left' | 'center' | 'right'
}

export interface OoxmlTocHeadingStyle {
  font?: string
  westFont?: string
  size?: number
  bold?: boolean
  align?: TextAlign
  spaceBefore?: number
  spaceAfter?: number
  lineSpacing?: number
  linePt?: number
  lineRule?: 'auto' | 'exact' | 'atLeast'
}

export interface OoxmlTocLevelStyle {
  /** 目录级别（1–9）；省略时按数组下标 + 1 */
  level?: number
  font?: string
  westFont?: string
  size?: number
  bold?: boolean
  lineSpacing?: number
  linePt?: number
  lineRule?: 'auto' | 'exact' | 'atLeast'
  spaceBefore?: number
  spaceAfter?: number
  /** 左侧缩进（cm） */
  leftIndentCm?: number
}

export interface OoxmlTableOfFiguresStyle {
  font?: string
  westFont?: string
  size?: number
  bold?: boolean
  lineSpacing?: number
  linePt?: number
  lineRule?: 'auto' | 'exact' | 'atLeast'
  spaceBefore?: number
  spaceAfter?: number
  leftIndentCm?: number
}

export interface OoxmlTocPageNumberStyle {
  font?: string
  westFont?: string
  size?: number
  bold?: boolean
}

export interface OoxmlTocFooterStyle {
  font?: string
  westFont?: string
  size?: number
  align?: 'left' | 'center' | 'right'
}

export interface OoxmlTocStyles {
  heading?: OoxmlTocHeadingStyle
  levels?: OoxmlTocLevelStyle[]
  figureTable?: OoxmlTableOfFiguresStyle
  /** 目录条目右侧页码独立样式（缺省跟随对应级别条目字体字号） */
  pageNumber?: OoxmlTocPageNumberStyle
}

export interface ImageSizeSpec {
  /** 指定宽度（cm） */
  width?: number
  /** 指定高度（cm） */
  height?: number
  /** 相对当前节版心宽度的百分比（如 50 / 100） */
  widthPct?: number
  /** 最大高度限制（cm），防止竖图/高图超页 */
  maxHeight?: number
  /** 是否保持宽高比（默认 true） */
  keepAspect?: boolean
  /** 顺时针旋转角度（0/90/180/270；0 或缺省不写 rot） */
  rotate?: 0 | 90 | 180 | 270
}

export interface PageMarginsCm {
  top: number
  bottom: number
  left: number
  right: number
}

export interface OoxmlPageConfig {
  size?: 'A4' | 'A3' | 'Letter' | string
  orientation?: PageOrientation
  margins?: Partial<PageMarginsCm>
  pageNumber?: PageNumberFormat
  /** 起始页码；省略表示延续上一节页码 */
  pageNumberStart?: number
}

export interface OoxmlSectionBlock {
  kind: 'section'
  size?: 'A4' | 'A3' | 'Letter' | string
  orientation?: PageOrientation
  margins?: Partial<PageMarginsCm>
  pageNumber?: PageNumberFormat
  /** 起始页码；省略表示延续上一节页码 */
  pageNumberStart?: number
  /** 本节是否显示正文页眉（缺省沿用全局 header） */
  header?: boolean | OoxmlHeaderConfig
  /** 本节是否显示页脚页码（缺省按 pageNumber !== 'none'） */
  footer?: boolean
}

export interface OoxmlRevisionSegment {
  kind: 'same' | 'ins' | 'del'
  text: string
}

export interface OoxmlRevisionMeta {
  author?: string
  date?: string
}

export interface OoxmlParaBlock {
  kind: 'para'
  text: string
  revisions?: OoxmlRevisionSegment[]
  font?: string
  westFont?: string
  size?: number
  bold?: boolean
  italic?: boolean
  color?: string
  align?: TextAlign
  spaceBefore?: number
  spaceAfter?: number
  lineSpacing?: number
  linePt?: number
  lineRule?: 'auto' | 'exact' | 'atLeast'
  firstLineIndent?: number
  snapToGrid?: boolean
  pageBreakBefore?: boolean
}

export interface OoxmlTableCellSpec extends TableCellSpec {
  /** 单格底纹色（6 位十六进制 RGB，支持带 `#`） */
  shading?: string
  /** 单格独立水平对齐（覆盖列对齐与表头/表体默认对齐） */
  align?: 'left' | 'center' | 'right'
  vAlign?: 'top' | 'center' | 'bottom'
  /** 单格独立字体（覆盖表格默认字体；纯拉丁字体同时作用于 westFont） */
  font?: string
  /** 单格独立字号（pt，覆盖整表字号与格式库默认字号） */
  fontSize?: number
  /** 单格按边覆盖的框线样式 */
  borders?: TableCellBorders
  bold?: boolean
  color?: string
  /** 修订留痕片段（Track Changes 模式） */
  revisions?: OoxmlRevisionSegment[]
}

export interface OoxmlTableBlock {
  kind: 'table'
  rows: string[][]
  cells?: OoxmlTableCellSpec[][]
  colAligns?: TableColAlign[]
  /** 显式列宽（cm）；省略时按当前节版心等分 */
  colWidths?: number[]
  /** 显式最小行高（pt，null/<=0 表示自动） */
  rowHeights?: Array<number | null | undefined>
  header?: boolean
  caption?: string
  style?: TableStylePreset
  /** 显式表格字号（pt，缺省沿用格式库默认值） */
  fontSize?: number
  /** 表头底纹色（6 位十六进制 RGB，支持带 `#`） */
  headerBg?: string
  /** 表头是否加粗（默认 true） */
  headerBold?: boolean
  /** 表头默认水平对齐（默认 center） */
  headerAlign?: TextAlign
  /** 表体默认水平对齐（默认 left） */
  align?: TextAlign
  /** 整行底纹色（按行索引对应，如合计行 `'#E8F1FA'`） */
  rowShading?: Array<string | null | undefined>
}

export interface OoxmlImageBlock extends ImageSizeSpec {
  kind: 'image'
  path: string
  caption?: string
  align?: 'left' | 'center' | 'right'
  /** 来源章节节点 ID（用于合稿插图跳过时精确定位） */
  sourceNodeId?: string
  /** 来源章节标题（含编号时如 `2.1 建设内容`；封面插图为 `'封面'`） */
  sourceTitle?: string
}

export interface OoxmlHeadingBlock {
  kind: 'heading'
  level: number
  text: string
  revisions?: OoxmlRevisionSegment[]
  font?: string
  size?: number
  color?: string
  lineSpacing?: number
  align?: TextAlign
}

export interface OoxmlPageBreakBlock {
  kind: 'pagebreak'
}

export interface OoxmlOrientationBlock {
  kind: 'orientation'
  orientation: PageOrientation
}

export type OoxmlBlock =
  | OoxmlHeadingBlock
  | OoxmlParaBlock
  | OoxmlTableBlock
  | OoxmlImageBlock
  | OoxmlSectionBlock
  | OoxmlPageBreakBlock
  | OoxmlOrientationBlock

export interface OoxmlCoverLineSpec extends CoverLineSpec, ImageSizeSpec {
  font?: string
  westFont?: string
  color?: string
  firstLineIndent?: number
  linePt?: number
  lineRule?: 'auto' | 'exact' | 'atLeast'
  margins?: Partial<PageMarginsCm>
  table?: {
    rows: string[][]
    cells?: OoxmlTableCellSpec[][]
    borderless?: boolean
    style?: TableStylePreset
    fontSize?: number
    colAligns?: Array<'left' | 'center' | 'right'>
    colWidths?: number[]
    rowHeights?: Array<number | null | undefined>
    rowShading?: Array<string | null | undefined>
    header?: boolean
    headerBg?: string
    headerBold?: boolean
    headerAlign?: TextAlign
    align?: TextAlign
  }
}

export interface OoxmlTocConfig {
  enabled: boolean
  maxLevel?: number
  title?: string
  /** 是否在目录节内附带图目录（`TOC \c "图"`） */
  listOfFigures?: boolean
  listOfFiguresTitle?: string
  /** 是否在目录节内附带表目录（`TOC \c "表"`） */
  listOfTables?: boolean
  listOfTablesTitle?: string
  /** 目录条目是否显示正文页码（默认 true） */
  showPageNumbers?: boolean
  /** 目录条目与页码间前导符样式（默认 'dot'） */
  tabLeader?: TocTabLeader
  /** 目录节自身页脚页码格式（默认 'lowerRoman'；'none' 表示目录页不显示页码） */
  pageNumber?: PageNumberFormat
  /** 目录节起始页码（默认 1） */
  pageNumberStart?: number
  /** 目录节页脚独立样式（缺省跟随正文页脚） */
  footer?: OoxmlTocFooterStyle
  /** 目录标题 / TOC1–TOC9 / TableofFigures / 条目页码 样式配置 */
  styles?: OoxmlTocStyles
}

export interface OoxmlDocSpec extends Omit<DocSpec, 'blocks' | 'cover' | 'toc' | 'header' | 'footer'> {
  cover: {
    enabled: boolean
    lines: OoxmlCoverLineSpec[]
    margins?: Partial<PageMarginsCm>
    size?: string
    orientation?: PageOrientation
    /** 是否在无自定义封面页眉/页脚图时回落正文页眉/页脚与页码（配套材料主动选用格式库格式时启用） */
    useDocHeaderFooter?: boolean
  }
  toc: OoxmlTocConfig
  header?: OoxmlHeaderConfig
  footer: OoxmlFooterConfig
  blocks: Array<OoxmlBlock | DocBlock>
  /** 1–9 级标题自动编号预设（默认 `'chapter'`，1–9 级全数字延续） */
  headingNumbering?: HeadingNumberingPreset
  /** 表格默认样式预设（默认按 `table.threeLine` 推导，否则 `'doubleOuter'`） */
  tableStyle?: TableStylePreset
  /** 是否开启 Word 审阅修订模式（settings.xml 写入 <w:trackRevisions/>） */
  trackRevisions?: boolean
  /** 修订元数据（作者与 ISO 时间戳） */
  revisionMeta?: OoxmlRevisionMeta
  /** 独立大图分页与纸张规则（按图名/图注关键词匹配，自动前后拆节切换 A3/A4 与横/纵向） */
  imagePageRules?: DocFormatImagePageRule[]
}

export interface OoxmlImageSkippedMeta {
  sourceNodeId?: string
  sourceTitle?: string
}

export interface OoxmlBuildOptions {
  /** 按路径读取图片二进制（PNG / JPEG / GIF / SVG / EMF / WMF / BMP）；返回 null/undefined 时跳过插图 */
  loadImage?: (src: string) => Uint8Array | null | undefined
  /** 自定义 raw DEFLATE 压缩函数（默认 `node:zlib` 的 `deflateRawSync`） */
  compress?: (data: Uint8Array) => Uint8Array
  /** 可选同步回调：将 SVG 光栅化为高清 PNG 兜底字节；未提供或返回 null 时回退为最小 1×1 PNG */
  rasterizeSvg?: (svgBytes: Uint8Array, widthPx: number, heightPx: number, key: string) => Uint8Array | null
  /** 可选回调：当图片缺失、无法解析或跳过时通知调用方（不再静默吞掉丢图） */
  onImageSkipped?: (path: string, reason: string, meta?: OoxmlImageSkippedMeta) => void
}

/* ================================ 常量与换算 ================================ */

const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
const R_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const WP_NS = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing'
const A_NS = 'http://schemas.openxmlformats.org/drawingml/2006/main'
const PIC_NS = 'http://schemas.openxmlformats.org/drawingml/2006/picture'
const REL_NS = 'http://schemas.openxmlformats.org/package/2006/relationships'
const CT_NS = 'http://schemas.openxmlformats.org/package/2006/content-types'

const DEFAULT_WEST_FONT = 'Times New Roman'
const DEFAULT_BODY_FONT = '宋体'
const DEFAULT_HEADING_FONT = '黑体'
const DEFAULT_MARGINS: PageMarginsCm = { top: 2.54, bottom: 2.54, left: 3.17, right: 3.17 }
/** Word 对黑体/宋体（SimHei/SimSun）在 w:lineRule="auto" 下的真实单倍行高比例（与 src/client/cover-render.ts 同源） */
export const COVER_WORD_LH_RATIO = 1.29

const HEADING_FALLBACKS: DocHeadingStyle[] = [
  { level: 1, font: '黑体', westFont: DEFAULT_WEST_FONT, size: 16, bold: true, align: 'center', before: 12, after: 12, line: 1.5, keepNext: true },
  { level: 2, font: '黑体', westFont: DEFAULT_WEST_FONT, size: 14, bold: true, align: 'left', before: 10, after: 6, line: 1.5, keepNext: true },
  { level: 3, font: '黑体', westFont: DEFAULT_WEST_FONT, size: 13, bold: true, align: 'left', before: 8, after: 4, line: 1.5, keepNext: true },
  { level: 4, font: '黑体', westFont: DEFAULT_WEST_FONT, size: 12, bold: true, align: 'left', before: 6, after: 3, line: 1.5, keepNext: true },
  { level: 5, font: '黑体', westFont: DEFAULT_WEST_FONT, size: 11.5, bold: true, align: 'left', before: 5, after: 2, line: 1.35, keepNext: true },
  { level: 6, font: '黑体', westFont: DEFAULT_WEST_FONT, size: 11, bold: true, align: 'left', before: 4, after: 2, line: 1.35, keepNext: true },
  { level: 7, font: '黑体', westFont: DEFAULT_WEST_FONT, size: 10.5, bold: true, align: 'left', before: 3, after: 2, line: 1.25, keepNext: true },
  { level: 8, font: '黑体', westFont: DEFAULT_WEST_FONT, size: 10, bold: true, align: 'left', before: 3, after: 1, line: 1.25, keepNext: true },
  { level: 9, font: '黑体', westFont: DEFAULT_WEST_FONT, size: 10, bold: true, align: 'left', before: 2, after: 1, line: 1.25, keepNext: true },
]

function cmToTwips(cm: number): number {
  return Math.round((cm * 1440) / 2.54)
}

function cmToEmu(cm: number): number {
  return Math.round(cm * 360_000)
}

function ptToTwips(pt: number): number {
  return Math.round(pt * 20)
}

function ptToHalfPt(pt: number): number {
  return Math.round(pt * 2)
}

function paperSizeCm(sizeName: string | undefined, orientation: PageOrientation): { w: number; h: number } {
  const key = String(sizeName ?? 'A4').trim().toUpperCase()
  let w = 21.0
  let h = 29.7
  if (key === 'A3') { w = 29.7; h = 42.0 }
  else if (key === 'LETTER') { w = 21.59; h = 27.94 }
  return orientation === 'landscape' ? { w: h, h: w } : { w, h }
}

function normalizeHexColor(c: string | undefined | null): string | null {
  if (c == null) return null
  const hex = String(c).trim().replace(/^#/, '').toUpperCase()
  if (/^[0-9A-F]{6}$/.test(hex)) return hex
  if (/^[0-9A-F]{3}$/.test(hex)) return hex[0] + hex[0] + hex[1] + hex[1] + hex[2] + hex[2]
  return null
}

function mapAlign(a: TextAlign | undefined | null): string | null {
  if (a == null) return null
  if (a === 'justify' || a === 'both') return 'both'
  if (a === 'left' || a === 'center' || a === 'right') return a
  return null
}

function escXml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

/* ================================ 图片尺寸解析 ================================ */

export interface ImageInfo {
  ext: 'png' | 'jpeg' | 'gif' | 'svg' | 'emf' | 'wmf' | 'bmp'
  contentType: string
  widthPx: number
  heightPx: number
}

const UTF8_DEC = new TextDecoder('utf-8', { fatal: false })

function parseSvgLengthPx(raw: string | undefined): number | null {
  if (raw == null) return null
  const s = raw.trim()
  if (s === '' || s.endsWith('%')) return null
  const m = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)\s*(px|pt|cm|mm|in|pc)?$/i.exec(s)
  if (m == null) return null
  const v = Number(m[1])
  if (!Number.isFinite(v) || v <= 0) return null
  const unit = (m[2] ?? 'px').toLowerCase()
  switch (unit) {
    case 'pt': return v * (96 / 72)
    case 'cm': return v * (96 / 2.54)
    case 'mm': return v * (96 / 25.4)
    case 'in': return v * 96
    case 'pc': return v * 16
    default: return v
  }
}

function parseSvgImageInfo(bytes: Uint8Array): ImageInfo | null {
  const probeLen = Math.min(bytes.length, 2048)
  const probe = UTF8_DEC.decode(bytes.subarray(0, probeLen)).replace(/^\uFEFF/, '').trimStart()
  if (!probe.startsWith('<')) return null
  if (!/<svg(?=[\s>/])/i.test(probe)) return null
  const headText = bytes.length > probeLen
    ? UTF8_DEC.decode(bytes.subarray(0, Math.min(bytes.length, 8192))).replace(/^\uFEFF/, '')
    : probe
  const tagMatch = /<svg\b((?:"[^"]*"|'[^']*'|[^'">])*)>/i.exec(headText)
  if (tagMatch == null) return null
  const attrs = tagMatch[1] ?? ''

  const wMatch = /(?:^|\s)width\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attrs)
  const hMatch = /(?:^|\s)height\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attrs)
  const vbMatch = /(?:^|\s)viewBox\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attrs)

  const attrW = parseSvgLengthPx(wMatch?.[1] ?? wMatch?.[2])
  const attrH = parseSvgLengthPx(hMatch?.[1] ?? hMatch?.[2])

  let vbW: number | null = null
  let vbH: number | null = null
  const vbRaw = (vbMatch?.[1] ?? vbMatch?.[2] ?? '').trim()
  if (vbRaw !== '') {
    const nums = vbRaw.split(/[\s,]+/).map(Number)
    if (nums.length >= 4 && Number.isFinite(nums[2]) && Number.isFinite(nums[3]) && nums[2] > 0 && nums[3] > 0) {
      vbW = nums[2]
      vbH = nums[3]
    }
  }

  let widthPx: number
  let heightPx: number
  if (attrW != null && attrH != null) {
    widthPx = attrW
    heightPx = attrH
  } else if (attrW != null) {
    widthPx = attrW
    heightPx = vbW != null && vbH != null ? attrW * (vbH / vbW) : (vbH ?? 800)
  } else if (attrH != null) {
    heightPx = attrH
    widthPx = vbW != null && vbH != null ? attrH * (vbW / vbH) : (vbW ?? 1200)
  } else if (vbW != null && vbH != null) {
    widthPx = vbW
    heightPx = vbH
  } else {
    widthPx = 1200
    heightPx = 800
  }

  return {
    ext: 'svg',
    contentType: 'image/svg+xml',
    widthPx: Math.max(1, Math.round(widthPx)),
    heightPx: Math.max(1, Math.round(heightPx)),
  }
}

let cachedFallback1x1Png: Uint8Array | null = null

/** 纯 Node deflateSync 生成最小合法 1×1 白色 PNG（含完整 CRC32），用于 SVG 无光栅兜底时的合法回退 */
export function getFallback1x1Png(): Uint8Array {
  if (cachedFallback1x1Png != null) return cachedFallback1x1Png
  const makeChunk = (type: string, data: Uint8Array): Uint8Array => {
    const out = new Uint8Array(12 + data.length)
    const dv = new DataView(out.buffer)
    dv.setUint32(0, data.length, false)
    for (let i = 0; i < 4; i += 1) out[4 + i] = type.charCodeAt(i)
    out.set(data, 8)
    dv.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)), false)
    return out
  }
  const ihdr = new Uint8Array(13)
  const ihdrDv = new DataView(ihdr.buffer)
  ihdrDv.setUint32(0, 1, false)
  ihdrDv.setUint32(4, 1, false)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 2 // RGB
  const rawScanline = new Uint8Array([0, 255, 255, 255]) // filter=0, white pixel
  const idatData = deflateSync(rawScanline)
  const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const cIhdr = makeChunk('IHDR', ihdr)
  const cIdat = makeChunk('IDAT', new Uint8Array(idatData.buffer, idatData.byteOffset, idatData.byteLength))
  const cIend = makeChunk('IEND', new Uint8Array(0))
  const total = new Uint8Array(sig.length + cIhdr.length + cIdat.length + cIend.length)
  let off = 0
  total.set(sig, off); off += sig.length
  total.set(cIhdr, off); off += cIhdr.length
  total.set(cIdat, off); off += cIdat.length
  total.set(cIend, off)
  cachedFallback1x1Png = total
  return total
}

/** 纯字节解析 PNG / JPEG / GIF / BMP / EMF / WMF / SVG 原始像素宽高 */
export function parseImageInfo(bytes: Uint8Array): ImageInfo | null {
  if (bytes.length < 10) return null
  // PNG: 89 50 4E 47 0D 0A 1A 0A, IHDR width@16, height@20 (BE)
  if (
    bytes.length >= 24 &&
    bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 &&
    bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a
  ) {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    const widthPx = dv.getUint32(16, false)
    const heightPx = dv.getUint32(20, false)
    if (widthPx > 0 && heightPx > 0) {
      return { ext: 'png', contentType: 'image/png', widthPx, heightPx }
    }
    return null
  }
  // GIF: GIF87a / GIF89a, width@6, height@8 (LE)
  if (
    bytes.length >= 10 &&
    bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) && bytes[5] === 0x61
  ) {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    const widthPx = dv.getUint16(6, true)
    const heightPx = dv.getUint16(8, true)
    if (widthPx > 0 && heightPx > 0) {
      return { ext: 'gif', contentType: 'image/gif', widthPx, heightPx }
    }
    return null
  }
  // BMP: 'BM' (42 4D), width@18 (int32 LE), height@22 (int32 LE, 可负表示 top-down)
  if (bytes.length >= 26 && bytes[0] === 0x42 && bytes[1] === 0x4d) {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    const widthPx = dv.getInt32(18, true)
    const heightPx = Math.abs(dv.getInt32(22, true))
    if (widthPx > 0 && heightPx > 0) {
      return { ext: 'bmp', contentType: 'image/bmp', widthPx, heightPx }
    }
    return null
  }
  // EMF (Enhanced Metafile): length>=88, EMR_HEADER(1)@0..3 (uint32 LE), ' EMF'@40..43
  if (
    bytes.length >= 88 &&
    bytes[40] === 0x20 && bytes[41] === 0x45 && bytes[42] === 0x4d && bytes[43] === 0x46
  ) {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    if (dv.getUint32(0, true) === 1) {
      // 优先读取 rclFrame (offset 24..39, 0.01 mm 单位) 按 96 DPI 换算
      const frameW = dv.getInt32(32, true) - dv.getInt32(24, true)
      const frameH = dv.getInt32(36, true) - dv.getInt32(28, true)
      let widthPx = 0
      let heightPx = 0
      if (frameW > 0 && frameH > 0) {
        widthPx = Math.max(1, Math.round(((frameW / 100) / 25.4) * 96))
        heightPx = Math.max(1, Math.round(((frameH / 100) / 25.4) * 96))
      } else {
        // 回退读取 rclBounds (offset 8..23, 像素坐标)
        const boundsW = dv.getInt32(16, true) - dv.getInt32(8, true)
        const boundsH = dv.getInt32(20, true) - dv.getInt32(12, true)
        if (boundsW > 0 && boundsH > 0) {
          widthPx = boundsW
          heightPx = boundsH
        } else {
          widthPx = 800
          heightPx = 600
        }
      }
      return { ext: 'emf', contentType: 'image/x-emf', widthPx, heightPx }
    }
  }
  // WMF (Aldus Placeable Metafile): length>=22, key=0x9AC6CDD7@0..3 (uint32 LE)
  if (bytes.length >= 22) {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    if (dv.getUint32(0, true) === 0x9ac6cdd7) {
      const left = dv.getInt16(6, true)
      const top = dv.getInt16(8, true)
      const right = dv.getInt16(10, true)
      const bottom = dv.getInt16(12, true)
      const rawInch = dv.getUint16(14, true)
      const inch = rawInch > 0 ? rawInch : 1440
      const wUnits = Math.abs(right - left)
      const hUnits = Math.abs(bottom - top)
      const widthPx = wUnits > 0 && hUnits > 0 ? Math.max(1, Math.round((wUnits / inch) * 96)) : 800
      const heightPx = wUnits > 0 && hUnits > 0 ? Math.max(1, Math.round((hUnits / inch) * 96)) : 600
      return { ext: 'wmf', contentType: 'image/x-wmf', widthPx, heightPx }
    }
  }
  // JPEG: FF D8 ... SOF0..SOF15 (except C4, C8, CC)
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    let offset = 2
    while (offset + 4 < bytes.length) {
      if (bytes[offset] !== 0xff) { offset += 1; continue }
      while (offset < bytes.length && bytes[offset] === 0xff) offset += 1
      if (offset >= bytes.length) break
      const marker = bytes[offset]
      offset += 1
      if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) continue
      if (offset + 2 > bytes.length) break
      const segLen = (bytes[offset] << 8) | bytes[offset + 1]
      if (segLen < 2 || offset + segLen > bytes.length) break
      const isSof =
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf)
      if (isSof && segLen >= 7) {
        const heightPx = (bytes[offset + 3] << 8) | bytes[offset + 4]
        const widthPx = (bytes[offset + 5] << 8) | bytes[offset + 6]
        if (widthPx > 0 && heightPx > 0) {
          return { ext: 'jpeg', contentType: 'image/jpeg', widthPx, heightPx }
        }
        return null
      }
      offset += segLen
    }
  }
  return parseSvgImageInfo(bytes)
}

/**
 * 精确计算图片落盘尺寸（cm）：支持 `width`、`height`、`widthPct`、`maxHeight`、`keepAspect`（默认 true），
 * 并自动按当前节实际版心宽度（`contentWidthCm`）做上限收敛。
 */
export function resolveImageSizeCm(
  spec: ImageSizeSpec,
  info: { widthPx: number; heightPx: number },
  contentWidthCm: number,
  defaultWidthCm = 12,
): { widthCm: number; heightCm: number } {
  const isQuarter = spec.rotate === 90 || spec.rotate === 270
  const effInfo = isQuarter ? { widthPx: info.heightPx, heightPx: info.widthPx } : info
  const aspect = effInfo.widthPx > 0 && effInfo.heightPx > 0 ? effInfo.heightPx / effInfo.widthPx : 0.75
  const keep = spec.keepAspect !== false
  const reqW = spec.widthPct != null && spec.widthPct > 0
    ? contentWidthCm * (spec.widthPct / 100)
    : (spec.width != null && spec.width > 0 ? spec.width : undefined)
  const reqH = spec.height != null && spec.height > 0 ? spec.height : undefined

  let w: number
  let h: number
  if (reqW != null && reqH != null) {
    if (!keep) {
      w = reqW
      h = reqH
    } else {
      const scale = Math.min(reqW, reqH / aspect)
      w = scale
      h = scale * aspect
    }
  } else if (reqW != null) {
    w = reqW
    h = w * aspect
  } else if (reqH != null) {
    h = reqH
    w = h / aspect
  } else {
    w = defaultWidthCm
    h = w * aspect
  }

  // 按当前节版心宽度收敛上限
  if (w > contentWidthCm) {
    if (keep) {
      const ratio = contentWidthCm / w
      w = contentWidthCm
      h = h * ratio
    } else {
      w = contentWidthCm
    }
  }

  // 按 maxHeight 限高（防止竖图/高图超页）
  if (spec.maxHeight != null && spec.maxHeight > 0 && h > spec.maxHeight) {
    if (keep) {
      const ratio = spec.maxHeight / h
      h = spec.maxHeight
      w = w * ratio
    } else {
      h = spec.maxHeight
    }
  }

  return { widthCm: w, heightCm: h }
}

/* ================================ 行内富文本解析 ================================ */

export interface InlineRun {
  text: string
  bold?: boolean
  italic?: boolean
  underline?: boolean
  strike?: boolean
  color?: string
}

interface InlineState {
  bold: boolean
  italic: boolean
  underline: boolean
  strike: boolean
  color?: string
}

function normalizeInlineHexColor(raw: string | undefined): string | null {
  if (raw == null) return null
  const s = raw.trim()
  if (s === '') return null
  const hex3 = /^#?([0-9a-fA-F]{3})$/.exec(s)
  if (hex3 != null) {
    const h = hex3[1]
    return '#' + (h[0] + h[0] + h[1] + h[1] + h[2] + h[2]).toUpperCase()
  }
  const hex6 = /^#?([0-9a-fA-F]{6})$/.exec(s)
  if (hex6 != null) return '#' + hex6[1].toUpperCase()
  const rgb = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})(?:\s*,\s*[\d.]+)?\s*\)$/i.exec(s)
  if (rgb != null) {
    const toHex = (n: string): string => Math.max(0, Math.min(255, Number(n) || 0)).toString(16).padStart(2, '0').toUpperCase()
    return '#' + toHex(rgb[1]) + toHex(rgb[2]) + toHex(rgb[3])
  }
  return null
}

function findClosingColorMark(src: string, from: number): number {
  let depth = 1
  let i = from
  while (i < src.length) {
    const rest = src.slice(i)
    if (/^[〖【]色[:：]\s*[^〗】]+[〗】]/.test(rest)) {
      const m = /^[〖【]色[:：]\s*[^〗】]+[〗】]/.exec(rest)!
      depth += 1
      i += m[0].length
      continue
    }
    if (/^[〖【][\/／]色[〗】]/.test(rest)) {
      depth -= 1
      if (depth === 0) return i
      i += 4
      continue
    }
    i += 1
  }
  return -1
}

function findClosingSpan(src: string, from: number): number {
  let depth = 1
  let i = from
  while (i < src.length) {
    const rest = src.slice(i)
    if (/^<span\b[^>]*>/i.test(rest)) {
      const m = /^<span\b[^>]*>/i.exec(rest)!
      depth += 1
      i += m[0].length
      continue
    }
    if (/^<\/span>/i.test(rest)) {
      depth -= 1
      if (depth === 0) return i
      i += 7
      continue
    }
    i += 1
  }
  return -1
}

function findClosingU(src: string, from: number): number {
  let depth = 1
  let i = from
  while (i < src.length) {
    const rest = src.slice(i)
    if (/^<u>/i.test(rest)) { depth += 1; i += 3; continue }
    if (/^<\/u>/i.test(rest)) {
      depth -= 1
      if (depth === 0) return i
      i += 4
      continue
    }
    i += 1
  }
  return -1
}

function findClosingToken(src: string, from: number, token: string): number {
  let i = from
  while (i < src.length) {
    if (src[i] === '\\' && i + 1 < src.length) { i += 2; continue }
    if (src.startsWith(token, i)) {
      // 单星号 * 不能把 ** 当作结束符（除非紧跟着第三个 *，即 ***粗斜*** 场景）
      if (token === '*' && src[i + 1] === '*' && src[i + 2] !== '*') {
        i += 2
        continue
      }
      if (i > from) return i
    }
    i += 1
  }
  return -1
}

function parseInlineRec(src: string, st: InlineState, out: InlineRun[]): void {
  let buf = ''
  const flush = (): void => {
    if (buf === '') return
    const prev = out[out.length - 1]
    if (
      prev != null &&
      Boolean(prev.bold) === st.bold &&
      Boolean(prev.italic) === st.italic &&
      Boolean(prev.underline) === st.underline &&
      Boolean(prev.strike) === st.strike &&
      (prev.color ?? '') === (st.color ?? '')
    ) {
      prev.text += buf
    } else {
      out.push({
        text: buf,
        ...(st.bold ? { bold: true } : {}),
        ...(st.italic ? { italic: true } : {}),
        ...(st.underline ? { underline: true } : {}),
        ...(st.strike ? { strike: true } : {}),
        ...(st.color != null && st.color !== '' ? { color: st.color } : {}),
      })
    }
    buf = ''
  }

  let i = 0
  while (i < src.length) {
    // 反斜杠转义（\* \_ \~ \\）
    if (src[i] === '\\' && i + 1 < src.length && '*_~\\<>'.includes(src[i + 1])) {
      buf += src[i + 1]
      i += 2
      continue
    }
    // 〖色:#RRGGBB〗...〖/色〗 或 【色:#RRGGBB】...【/色】
    if (src[i] === '〖' || src[i] === '【') {
      const cm = /^[〖【]色[:：]\s*([^〗】]+)[〗】]/.exec(src.slice(i))
      if (cm != null) {
        const hex = normalizeInlineHexColor(cm[1])
        const close = findClosingColorMark(src, i + cm[0].length)
        if (hex != null && close >= i + cm[0].length) {
          flush()
          parseInlineRec(src.slice(i + cm[0].length, close), { ...st, color: hex }, out)
          i = close + 4
          continue
        }
      }
    }
    // <span style="color:...">...</span>
    if (src[i] === '<' && /^<span\b/i.test(src.slice(i, i + 6))) {
      const sm = /^<span\b([^>]*)>/i.exec(src.slice(i))
      if (sm != null) {
        const styleAttr = /\bstyle\s*=\s*["']([^"']*)["']/i.exec(sm[1])?.[1] ?? ''
        const colorVal = /(?:^|;)\s*color\s*:\s*([^;]+)/i.exec(styleAttr)?.[1]
        const hex = normalizeInlineHexColor(colorVal)
        const close = findClosingSpan(src, i + sm[0].length)
        if (hex != null && close >= i + sm[0].length) {
          flush()
          parseInlineRec(src.slice(i + sm[0].length, close), { ...st, color: hex }, out)
          i = close + 7
          continue
        }
      }
    }
    // <u>...</u>
    if ((src[i] === '<') && /^<u>/i.test(src.slice(i, i + 3))) {
      const close = findClosingU(src, i + 3)
      if (close > i + 3) {
        flush()
        parseInlineRec(src.slice(i + 3, close), { ...st, underline: true }, out)
        i = close + 4
        continue
      }
    }
    // **bold**
    if (src.startsWith('**', i)) {
      const close = findClosingToken(src, i + 2, '**')
      if (close > i + 2) {
        flush()
        parseInlineRec(src.slice(i + 2, close), { ...st, bold: true }, out)
        i = close + 2
        continue
      }
    }
    // __underline__
    if (src.startsWith('__', i)) {
      const close = findClosingToken(src, i + 2, '__')
      if (close > i + 2) {
        flush()
        parseInlineRec(src.slice(i + 2, close), { ...st, underline: true }, out)
        i = close + 2
        continue
      }
    }
    // ~~strike~~
    if (src.startsWith('~~', i)) {
      const close = findClosingToken(src, i + 2, '~~')
      if (close > i + 2) {
        flush()
        parseInlineRec(src.slice(i + 2, close), { ...st, strike: true }, out)
        i = close + 2
        continue
      }
    }
    // *italic*
    if (src[i] === '*' && src[i + 1] !== '*') {
      const close = findClosingToken(src, i + 1, '*')
      if (close > i + 1) {
        flush()
        parseInlineRec(src.slice(i + 1, close), { ...st, italic: true }, out)
        i = close + 1
        continue
      }
    }
    buf += src[i]
    i += 1
  }
  flush()
}

/**
 * 统一行内富文本解析器（正文段落、表格单元格、封面行共用）。
 * 支持任意嵌套组合：`**加粗**`、`*倾斜*`、`__下划线__` / `<u>下划线</u>`、`~~横杆~~`。
 */
export function parseInlineRichText(text: string): InlineRun[] {
  const out: InlineRun[] = []
  parseInlineRec(String(text ?? ''), { bold: false, italic: false, underline: false, strike: false }, out)
  return out
}

/* ================================ 纯内存 ZIP 打包器 ================================ */

const CRC32_TABLE = (() => {
  const t = new Uint32Array(256)
  for (let i = 0; i < 256; i += 1) {
    let c = i
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1)
    }
    t[i] = c >>> 0
  }
  return t
})()

function crc32(data: Uint8Array): number {
  let c = 0xffffffff
  for (let i = 0; i < data.length; i += 1) {
    c = CRC32_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8)
  }
  return (c ^ 0xffffffff) >>> 0
}

const UTF8_ENC = new TextEncoder()

export interface ZipInputEntry {
  name: string
  data: Uint8Array
}

function defaultCompress(data: Uint8Array): Uint8Array {
  const buf = deflateRawSync(data)
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)
}

function packZip(entries: ZipInputEntry[], compress: (data: Uint8Array) => Uint8Array): Uint8Array {
  const localParts: Uint8Array[] = []
  const cdParts: Uint8Array[] = []
  let offset = 0

  // 固定 DOS 时间戳（确定性输出）
  const modTime = 0x0000
  const modDate = 0x5821 // 2024-01-01

  for (const e of entries) {
    const nameBytes = UTF8_ENC.encode(e.name)
    const uncomp = e.data
    const crc = crc32(uncomp)
    const comp = uncomp.length > 0 ? compress(uncomp) : uncomp
    const useDeflate = comp.length < uncomp.length
    const method = useDeflate ? 8 : 0
    const payload = useDeflate ? comp : uncomp
    const flags = 0x0800 // UTF-8 filename

    const lfh = new Uint8Array(30)
    const lv = new DataView(lfh.buffer)
    lv.setUint32(0, 0x04034b50, true)
    lv.setUint16(4, 20, true)
    lv.setUint16(6, flags, true)
    lv.setUint16(8, method, true)
    lv.setUint16(10, modTime, true)
    lv.setUint16(12, modDate, true)
    lv.setUint32(14, crc, true)
    lv.setUint32(18, payload.length, true)
    lv.setUint32(22, uncomp.length, true)
    lv.setUint16(26, nameBytes.length, true)
    lv.setUint16(28, 0, true)
    localParts.push(lfh, nameBytes, payload)

    const cdh = new Uint8Array(46)
    const cv = new DataView(cdh.buffer)
    cv.setUint32(0, 0x02014b50, true)
    cv.setUint16(4, 20, true)
    cv.setUint16(6, 20, true)
    cv.setUint16(8, flags, true)
    cv.setUint16(10, method, true)
    cv.setUint16(12, modTime, true)
    cv.setUint16(14, modDate, true)
    cv.setUint32(16, crc, true)
    cv.setUint32(20, payload.length, true)
    cv.setUint32(24, uncomp.length, true)
    cv.setUint16(28, nameBytes.length, true)
    cv.setUint16(30, 0, true)
    cv.setUint16(32, 0, true)
    cv.setUint16(34, 0, true)
    cv.setUint16(36, 0, true)
    cv.setUint32(38, 0, true)
    cv.setUint32(42, offset, true)
    cdParts.push(cdh, nameBytes)

    offset += 30 + nameBytes.length + payload.length
  }

  let cdSize = 0
  for (const p of cdParts) cdSize += p.length

  const eocd = new Uint8Array(22)
  const ev = new DataView(eocd.buffer)
  ev.setUint32(0, 0x06054b50, true)
  ev.setUint16(4, 0, true)
  ev.setUint16(6, 0, true)
  ev.setUint16(8, entries.length, true)
  ev.setUint16(10, entries.length, true)
  ev.setUint32(12, cdSize, true)
  ev.setUint32(16, offset, true)
  ev.setUint16(20, 0, true)

  const totalLen = offset + cdSize + 22
  const out = new Uint8Array(totalLen)
  let pos = 0
  for (const p of localParts) { out.set(p, pos); pos += p.length }
  for (const p of cdParts) { out.set(p, pos); pos += p.length }
  out.set(eocd, pos)
  return out
}

/* ================================ XML 片段构建 ================================ */

interface RunStyleOpts {
  font?: string
  westFont?: string
  size?: number
  bold?: boolean
  italic?: boolean
  underline?: boolean
  strike?: boolean
  color?: string
}

function buildRFontsXml(eastAsia: string, westFont: string): string {
  const ea = escXml(eastAsia)
  const w = escXml(westFont)
  return `<w:rFonts w:ascii="${w}" w:hAnsi="${w}" w:eastAsia="${ea}" w:cs="${w}"/>`
}

function buildRPrXml(opts: RunStyleOpts): string {
  const parts: string[] = []
  if (opts.font != null || opts.westFont != null) {
    parts.push(buildRFontsXml(opts.font ?? DEFAULT_BODY_FONT, opts.westFont ?? DEFAULT_WEST_FONT))
  }
  if (opts.bold === true) parts.push('<w:b/><w:bCs/>')
  if (opts.italic === true) parts.push('<w:i/><w:iCs/>')
  if (opts.strike === true) parts.push('<w:strike/>')
  const col = normalizeHexColor(opts.color)
  if (col != null) parts.push(`<w:color w:val="${col}"/>`)
  if (opts.size != null && opts.size > 0) {
    const hpt = ptToHalfPt(opts.size)
    parts.push(`<w:sz w:val="${hpt}"/><w:szCs w:val="${hpt}"/>`)
  }
  if (opts.underline === true) parts.push('<w:u w:val="single"/>')
  return parts.length > 0 ? `<w:rPr>${parts.join('')}</w:rPr>` : ''
}

function buildSpacingXml(opts: {
  before?: number
  after?: number
  lineSpacing?: number
  linePt?: number
  lineRule?: 'auto' | 'exact' | 'atLeast'
}): string {
  const attrs: string[] = []
  if (opts.before != null) attrs.push(`w:before="${ptToTwips(opts.before)}"`)
  if (opts.after != null) attrs.push(`w:after="${ptToTwips(opts.after)}"`)
  if (opts.linePt != null && opts.linePt > 0) {
    const rule = opts.lineRule === 'atLeast' ? 'atLeast' : 'exact'
    attrs.push(`w:line="${ptToTwips(opts.linePt)}"`)
    attrs.push(`w:lineRule="${rule}"`)
  } else if (opts.lineSpacing != null && opts.lineSpacing > 0) {
    attrs.push(`w:line="${Math.round(opts.lineSpacing * 240)}"`)
    attrs.push('w:lineRule="auto"')
  }
  return attrs.length > 0 ? `<w:spacing ${attrs.join(' ')}/>` : ''
}

function buildTextRunsXml(text: string, base: RunStyleOpts, asDel = false): string {
  const runs = parseInlineRichText(text)
  if (runs.length === 0) return ''
  const tagName = asDel ? 'w:delText' : 'w:t'
  return runs
    .map((r) => {
      const rPr = buildRPrXml({
        font: base.font,
        westFont: base.westFont,
        size: base.size,
        color: r.color ?? base.color,
        bold: base.bold === true || r.bold === true,
        italic: base.italic === true || r.italic === true,
        underline: base.underline === true || r.underline === true,
        strike: base.strike === true || r.strike === true,
      })
      const parts = r.text.replace(/<br\s*\/?>/gi, '\n').replace(/\r\n?/g, '\n').split('\n')
      if (parts.length === 1) {
        return `<w:r>${rPr}<${tagName} xml:space="preserve">${escXml(parts[0])}</${tagName}></w:r>`
      }
      const chunks: string[] = []
      for (let pi = 0; pi < parts.length; pi += 1) {
        if (pi > 0) chunks.push('<w:br/>')
        if (parts[pi] !== '') {
          chunks.push(`<${tagName} xml:space="preserve">${escXml(parts[pi])}</${tagName}>`)
        }
      }
      return `<w:r>${rPr}${chunks.join('')}</w:r>`
    })
    .join('')
}

function buildRevisionRunsXml(
  segments: OoxmlRevisionSegment[],
  base: RunStyleOpts,
  revCounter: { n: number },
  meta?: OoxmlRevisionMeta,
): string {
  const author = escXml((meta?.author ?? '').trim() || '方案工作台')
  const date = escXml((meta?.date ?? '').trim() || new Date().toISOString().replace(/\.\d+Z$/, 'Z'))
  let out = ''
  for (const seg of segments) {
    if (seg.text === '') continue
    if (seg.kind === 'same') {
      out += buildTextRunsXml(seg.text, base, false)
    } else if (seg.kind === 'ins') {
      const id = revCounter.n++
      out += `<w:ins w:id="${id}" w:author="${author}" w:date="${date}">${buildTextRunsXml(seg.text, base, false)}</w:ins>`
    } else {
      const id = revCounter.n++
      out += `<w:del w:id="${id}" w:author="${author}" w:date="${date}">${buildTextRunsXml(seg.text, base, true)}</w:del>`
    }
  }
  return out
}

function buildFieldXml(instr: string, displayValue: string, rPr: string): string {
  return (
    `<w:r>${rPr}<w:fldChar w:fldCharType="begin"/></w:r>` +
    `<w:r>${rPr}<w:instrText xml:space="preserve"> ${escXml(instr)} </w:instrText></w:r>` +
    `<w:r>${rPr}<w:fldChar w:fldCharType="separate"/></w:r>` +
    `<w:r>${rPr}<w:t xml:space="preserve">${escXml(displayValue)}</w:t></w:r>` +
    `<w:r>${rPr}<w:fldChar w:fldCharType="end"/></w:r>`
  )
}

/* ================================ 样式与编号 ================================ */

function resolveHeadingStyles(given: DocHeadingStyle[] | undefined): DocHeadingStyle[] {
  const map = new Map<number, DocHeadingStyle>()
  for (const h of given ?? []) {
    if (h.level >= 1 && h.level <= 9) map.set(h.level, h)
  }
  return HEADING_FALLBACKS.map((fb) => {
    const g = map.get(fb.level)
    if (g == null) return { ...fb }
    const gExt = g as DocHeadingStyle & { spaceBefore?: number; spaceAfter?: number; lineSpacing?: number }
    return {
      ...fb,
      ...g,
      level: fb.level,
      font: g.font ?? fb.font,
      westFont: g.westFont ?? fb.westFont ?? DEFAULT_WEST_FONT,
      size: g.size ?? fb.size,
      before: g.before ?? gExt.spaceBefore ?? fb.before,
      after: g.after ?? gExt.spaceAfter ?? fb.after,
      line: g.line ?? gExt.lineSpacing ?? fb.line,
    }
  })
}

function tableStyleIdFor(preset: TableStylePreset): string {
  switch (preset) {
    case 'doubleOuter': return 'TableDoubleOuter'
    case 'grid': return 'TableGridCustom'
    case 'threeLine': return 'TableThreeLine'
    case 'borderless': return 'TableBorderless'
  }
}

function buildTableStylesXml(tableText: DocTableTextStyle | undefined, defaultWest: string): string {
  const tFont = tableText?.font ?? DEFAULT_BODY_FONT
  const tWest = tableText?.westFont ?? defaultWest
  const tSize = tableText?.size ?? 10.5
  const tLine = tableText?.line ?? 1.15
  const headerFill = normalizeHexColor(tableText?.headerBg) ?? 'F2F2F2'
  const cellRPr = buildRPrXml({ font: tFont, westFont: tWest, size: tSize })
  const cellPPr = `<w:pPr><w:snapToGrid w:val="0"/>${buildSpacingXml({
    before: 0,
    after: 0,
    lineSpacing: tableText?.linePt != null ? undefined : tLine,
    linePt: tableText?.linePt,
    lineRule: tableText?.lineRule,
  })}</w:pPr>`
  const stdMar = '<w:tblCellMar><w:top w:w="60" w:type="dxa"/><w:left w:w="108" w:type="dxa"/><w:bottom w:w="60" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar>'

  // 1. 外双内单表（doubleOuter）
  const doubleOuter =
    `<w:style w:type="table" w:styleId="TableDoubleOuter">` +
    `<w:name w:val="Table Double Outer"/>` +
    `<w:uiPriority w:val="50"/>` +
    cellPPr +
    cellRPr +
    `<w:tblPr>` +
    `<w:tblBorders>` +
    `<w:top w:val="double" w:sz="6" w:space="0" w:color="000000"/>` +
    `<w:left w:val="double" w:sz="6" w:space="0" w:color="000000"/>` +
    `<w:bottom w:val="double" w:sz="6" w:space="0" w:color="000000"/>` +
    `<w:right w:val="double" w:sz="6" w:space="0" w:color="000000"/>` +
    `<w:insideH w:val="single" w:sz="4" w:space="0" w:color="000000"/>` +
    `<w:insideV w:val="single" w:sz="4" w:space="0" w:color="000000"/>` +
    `</w:tblBorders>` +
    stdMar +
    `</w:tblPr>` +
    `<w:tcPr><w:vAlign w:val="center"/></w:tcPr>` +
    `<w:tblStylePr w:type="firstRow">` +
    `<w:rPr><w:b/><w:bCs/></w:rPr>` +
    `<w:tcPr><w:shd w:val="clear" w:color="auto" w:fill="${headerFill}"/><w:vAlign w:val="center"/></w:tcPr>` +
    `</w:tblStylePr>` +
    `</w:style>`

  // 2. 标准网格表（grid）
  const grid =
    `<w:style w:type="table" w:styleId="TableGridCustom">` +
    `<w:name w:val="Table Grid Custom"/>` +
    `<w:uiPriority w:val="51"/>` +
    cellPPr +
    cellRPr +
    `<w:tblPr>` +
    `<w:tblBorders>` +
    `<w:top w:val="single" w:sz="4" w:space="0" w:color="000000"/>` +
    `<w:left w:val="single" w:sz="4" w:space="0" w:color="000000"/>` +
    `<w:bottom w:val="single" w:sz="4" w:space="0" w:color="000000"/>` +
    `<w:right w:val="single" w:sz="4" w:space="0" w:color="000000"/>` +
    `<w:insideH w:val="single" w:sz="4" w:space="0" w:color="000000"/>` +
    `<w:insideV w:val="single" w:sz="4" w:space="0" w:color="000000"/>` +
    `</w:tblBorders>` +
    stdMar +
    `</w:tblPr>` +
    `<w:tcPr><w:vAlign w:val="center"/></w:tcPr>` +
    `<w:tblStylePr w:type="firstRow">` +
    `<w:rPr><w:b/><w:bCs/></w:rPr>` +
    `<w:tcPr><w:shd w:val="clear" w:color="auto" w:fill="${headerFill}"/><w:vAlign w:val="center"/></w:tcPr>` +
    `</w:tblStylePr>` +
    `</w:style>`

  // 3. 三线表（threeLine）
  const threeLine =
    `<w:style w:type="table" w:styleId="TableThreeLine">` +
    `<w:name w:val="Table Three Line"/>` +
    `<w:uiPriority w:val="52"/>` +
    cellPPr +
    cellRPr +
    `<w:tblPr>` +
    `<w:tblBorders>` +
    `<w:top w:val="single" w:sz="12" w:space="0" w:color="000000"/>` +
    `<w:left w:val="none" w:sz="0" w:space="0" w:color="auto"/>` +
    `<w:bottom w:val="single" w:sz="12" w:space="0" w:color="000000"/>` +
    `<w:right w:val="none" w:sz="0" w:space="0" w:color="auto"/>` +
    `<w:insideH w:val="none" w:sz="0" w:space="0" w:color="auto"/>` +
    `<w:insideV w:val="none" w:sz="0" w:space="0" w:color="auto"/>` +
    `</w:tblBorders>` +
    stdMar +
    `</w:tblPr>` +
    `<w:tcPr><w:vAlign w:val="center"/></w:tcPr>` +
    `<w:tblStylePr w:type="firstRow">` +
    `<w:rPr><w:b/><w:bCs/></w:rPr>` +
    `<w:tcPr>` +
    `<w:tcBorders><w:bottom w:val="single" w:sz="6" w:space="0" w:color="000000"/></w:tcBorders>` +
    `<w:vAlign w:val="center"/>` +
    `</w:tcPr>` +
    `</w:tblStylePr>` +
    `</w:style>`

  // 4. 无边框排版表（borderless）
  const borderless =
    `<w:style w:type="table" w:styleId="TableBorderless">` +
    `<w:name w:val="Table Borderless"/>` +
    `<w:uiPriority w:val="53"/>` +
    cellPPr +
    cellRPr +
    `<w:tblPr>` +
    `<w:tblBorders>` +
    `<w:top w:val="none" w:sz="0" w:space="0" w:color="auto"/>` +
    `<w:left w:val="none" w:sz="0" w:space="0" w:color="auto"/>` +
    `<w:bottom w:val="none" w:sz="0" w:space="0" w:color="auto"/>` +
    `<w:right w:val="none" w:sz="0" w:space="0" w:color="auto"/>` +
    `<w:insideH w:val="none" w:sz="0" w:space="0" w:color="auto"/>` +
    `<w:insideV w:val="none" w:sz="0" w:space="0" w:color="auto"/>` +
    `</w:tblBorders>` +
    `<w:tblCellMar><w:top w:w="40" w:type="dxa"/><w:left w:w="80" w:type="dxa"/><w:bottom w:w="40" w:type="dxa"/><w:right w:w="80" w:type="dxa"/></w:tblCellMar>` +
    `</w:tblPr>` +
    `<w:tcPr><w:vAlign w:val="center"/></w:tcPr>` +
    `</w:style>`

  return doubleOuter + grid + threeLine + borderless
}

function buildStylesXml(
  body: DocStyle,
  headings: DocHeadingStyle[],
  caption: DocCaptionStyle | undefined,
  tableText: DocTableTextStyle | undefined,
  numberingPreset: HeadingNumberingPreset,
  header: OoxmlHeaderConfig | undefined,
  footer: OoxmlFooterConfig | undefined,
  tocStylesCfg: OoxmlTocStyles | undefined,
  figureCaption?: DocCaptionStyle,
  tableCaption?: DocCaptionStyle,
): string {
  const bodyFont = body.font || DEFAULT_BODY_FONT
  const bodyWest = body.westFont || DEFAULT_WEST_FONT
  const bodySize = body.size || 12
  const bodyRPr = buildRPrXml({ font: bodyFont, westFont: bodyWest, size: bodySize })
  const bodyExt = body as DocStyle & { spaceBefore?: number; spaceAfter?: number; lineSpacing?: number }
  const bodyBefore = body.before ?? bodyExt.spaceBefore ?? 0
  const bodyAfter = body.after ?? bodyExt.spaceAfter ?? 0
  const bodyLine = body.line ?? bodyExt.lineSpacing ?? 1.5
  const bodySpacing = buildSpacingXml({
    before: bodyBefore,
    after: bodyAfter,
    lineSpacing: body.linePt != null ? undefined : bodyLine,
    linePt: body.linePt,
    lineRule: body.lineRule,
  })
  // Normal 保持 before="0" after="0"，避免正文段前/段后污染表格单元格、页眉页脚、目录与空行占位
  const normalSpacing = buildSpacingXml({
    before: 0,
    after: 0,
    lineSpacing: body.linePt != null ? undefined : bodyLine,
    linePt: body.linePt,
    lineRule: body.lineRule,
  })
  const bodyJc = mapAlign(body.align ?? 'justify')
  const firstIndent = body.firstLineIndent != null && body.firstLineIndent > 0
    ? `<w:ind w:firstLine="${Math.round(body.firstLineIndent * bodySize * 20)}" w:firstLineChars="${Math.round(body.firstLineIndent * 100)}"/>`
    : '<w:ind w:firstLine="0" w:firstLineChars="0"/>'

  const headingXml = headings
    .map((h) => {
      const id = `Heading${h.level}`
      const hFont = h.font || DEFAULT_HEADING_FONT
      const hWest = h.westFont || bodyWest
      const hSize = h.size || 12
      const hRPr = buildRPrXml({ font: hFont, westFont: hWest, size: hSize, bold: h.bold !== false })
      const hExt = h as DocHeadingStyle & { spaceBefore?: number; spaceAfter?: number; lineSpacing?: number }
      const hSpacing = buildSpacingXml({
        before: h.before ?? hExt.spaceBefore ?? 6,
        after: h.after ?? hExt.spaceAfter ?? 3,
        lineSpacing: h.linePt != null ? undefined : (h.line ?? hExt.lineSpacing ?? 1.5),
        linePt: h.linePt,
        lineRule: h.lineRule,
      })
      const hJc = mapAlign(h.align ?? (h.level === 1 ? 'center' : 'left'))
      const pPrParts: string[] = []
      if (h.keepNext !== false) pPrParts.push('<w:keepNext/>')
      pPrParts.push('<w:keepLines/>')
      if (h.pageBreakBefore === true) pPrParts.push('<w:pageBreakBefore/>')
      if (numberingPreset !== 'none') {
        pPrParts.push(`<w:numPr><w:ilvl w:val="${h.level - 1}"/><w:numId w:val="1"/></w:numPr>`)
      }
      pPrParts.push('<w:snapToGrid w:val="0"/>')
      if (hSpacing !== '') pPrParts.push(hSpacing)
      if (hJc != null) pPrParts.push(`<w:jc w:val="${hJc}"/>`)
      pPrParts.push(`<w:outlineLvl w:val="${h.level - 1}"/>`)
      return (
        `<w:style w:type="paragraph" w:styleId="${id}">` +
        `<w:name w:val="heading ${h.level}"/>` +
        `<w:basedOn w:val="Normal"/>` +
        `<w:next w:val="Normal"/>` +
        `<w:uiPriority w:val="9"/>` +
        `<w:qFormat/>` +
        `<w:pPr>${pPrParts.join('')}</w:pPr>` +
        hRPr +
        `</w:style>`
      )
    })
    .join('')

  const capFont = caption?.font ?? '黑体'
  const capWest = caption?.westFont ?? bodyWest
  const capSize = caption?.size ?? 10.5
  const capAlign = mapAlign(caption?.align ?? 'center') ?? 'center'
  const captionStyle =
    `<w:style w:type="paragraph" w:styleId="Caption">` +
    `<w:name w:val="caption"/>` +
    `<w:basedOn w:val="Normal"/>` +
    `<w:next w:val="Normal"/>` +
    `<w:uiPriority w:val="35"/>` +
    `<w:qFormat/>` +
    `<w:pPr><w:keepNext/><w:snapToGrid w:val="0"/><w:spacing w:before="80" w:after="80" w:line="240" w:lineRule="auto"/><w:ind w:firstLine="0"/><w:jc w:val="${capAlign}"/></w:pPr>` +
    buildRPrXml({ font: capFont, westFont: capWest, size: capSize, bold: caption?.bold }) +
    `</w:style>`

  const figFont = figureCaption?.font ?? capFont
  const figWest = figureCaption?.westFont ?? capWest
  const figSize = figureCaption?.size ?? capSize
  const figBold = figureCaption?.bold ?? caption?.bold
  const figAlign = mapAlign(figureCaption?.align ?? caption?.align ?? 'center') ?? 'center'
  const figSpacing = buildSpacingXml({
    before: figureCaption?.spaceBefore ?? figureCaption?.before ?? caption?.spaceBefore ?? caption?.before ?? 4,
    after: figureCaption?.spaceAfter ?? figureCaption?.after ?? caption?.spaceAfter ?? caption?.after ?? 8,
    lineSpacing: figureCaption?.lineSpacing ?? figureCaption?.line ?? caption?.lineSpacing ?? caption?.line ?? 1.0,
  })
  const figureCaptionStyle =
    `<w:style w:type="paragraph" w:styleId="FigureCaption">` +
    `<w:name w:val="Figure Caption"/>` +
    `<w:basedOn w:val="Caption"/>` +
    `<w:next w:val="Normal"/>` +
    `<w:qFormat/>` +
    `<w:pPr><w:snapToGrid w:val="0"/>${figSpacing}<w:ind w:firstLine="0"/><w:jc w:val="${figAlign}"/></w:pPr>` +
    buildRPrXml({ font: figFont, westFont: figWest, size: figSize, bold: figBold }) +
    `</w:style>`

  const tblCapFont = tableCaption?.font ?? capFont
  const tblCapWest = tableCaption?.westFont ?? capWest
  const tblCapSize = tableCaption?.size ?? capSize
  const tblCapBold = tableCaption?.bold ?? caption?.bold
  const tblCapAlign = mapAlign(tableCaption?.align ?? caption?.align ?? 'center') ?? 'center'
  const tblCapSpacing = buildSpacingXml({
    before: tableCaption?.spaceBefore ?? tableCaption?.before ?? caption?.spaceBefore ?? caption?.before ?? 8,
    after: tableCaption?.spaceAfter ?? tableCaption?.after ?? caption?.spaceAfter ?? caption?.after ?? 4,
    lineSpacing: tableCaption?.lineSpacing ?? tableCaption?.line ?? caption?.lineSpacing ?? caption?.line ?? 1.0,
  })
  const tableCaptionStyle =
    `<w:style w:type="paragraph" w:styleId="TableCaption">` +
    `<w:name w:val="Table Caption"/>` +
    `<w:basedOn w:val="Caption"/>` +
    `<w:next w:val="Normal"/>` +
    `<w:qFormat/>` +
    `<w:pPr><w:keepNext/><w:snapToGrid w:val="0"/>${tblCapSpacing}<w:ind w:firstLine="0"/><w:jc w:val="${tblCapAlign}"/></w:pPr>` +
    buildRPrXml({ font: tblCapFont, westFont: tblCapWest, size: tblCapSize, bold: tblCapBold }) +
    `</w:style>`

  const hdrFont = header?.font ?? '宋体'
  const hdrWest = header?.westFont ?? bodyWest
  const hdrSize = header?.size ?? 9
  const hdrJc = mapAlign(header?.align ?? 'center') ?? 'center'
  const hdrBdr = header?.underline !== false
    ? '<w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="000000"/></w:pBdr>'
    : ''

  const ftrFont = footer?.font ?? '宋体'
  const ftrWest = footer?.westFont ?? bodyWest
  const ftrSize = footer?.size ?? 9
  const ftrJc = mapAlign(footer?.align ?? 'center') ?? 'center'

  const headerFooterStyles =
    `<w:style w:type="paragraph" w:styleId="Header">` +
    `<w:name w:val="header"/>` +
    `<w:basedOn w:val="Normal"/>` +
    `<w:uiPriority w:val="99"/>` +
    `<w:pPr>${hdrBdr}<w:snapToGrid w:val="0"/><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/><w:ind w:firstLine="0"/><w:jc w:val="${hdrJc}"/></w:pPr>` +
    buildRPrXml({ font: hdrFont, westFont: hdrWest, size: hdrSize }) +
    `</w:style>` +
    `<w:style w:type="paragraph" w:styleId="Footer">` +
    `<w:name w:val="footer"/>` +
    `<w:basedOn w:val="Normal"/>` +
    `<w:uiPriority w:val="99"/>` +
    `<w:pPr><w:snapToGrid w:val="0"/><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/><w:ind w:firstLine="0"/><w:jc w:val="${ftrJc}"/></w:pPr>` +
    buildRPrXml({ font: ftrFont, westFont: ftrWest, size: ftrSize }) +
    `</w:style>`

  // 目录标题样式 TOCHeading
  const thCfg = tocStylesCfg?.heading
  const thSpacing = buildSpacingXml({
    before: thCfg?.spaceBefore ?? 12,
    after: thCfg?.spaceAfter ?? 12,
    lineSpacing: thCfg?.linePt != null ? undefined : (thCfg?.lineSpacing ?? 1.5),
    linePt: thCfg?.linePt,
    lineRule: thCfg?.lineRule,
  })
  const thJc = mapAlign(thCfg?.align ?? 'center') ?? 'center'
  const tocHeadingStyle =
    `<w:style w:type="paragraph" w:styleId="TOCHeading">` +
    `<w:name w:val="TOC Heading"/>` +
    `<w:basedOn w:val="Normal"/>` +
    `<w:next w:val="Normal"/>` +
    `<w:uiPriority w:val="39"/>` +
    `<w:qFormat/>` +
    `<w:pPr><w:keepNext/><w:snapToGrid w:val="0"/>${thSpacing}<w:ind w:firstLine="0"/><w:jc w:val="${thJc}"/></w:pPr>` +
    buildRPrXml({
      font: thCfg?.font ?? '黑体',
      westFont: thCfg?.westFont ?? bodyWest,
      size: thCfg?.size ?? 16,
      bold: thCfg?.bold !== false,
    }) +
    `</w:style>`

  // TOC1–TOC9 全级样式
  const tocLevelMap = new Map<number, OoxmlTocLevelStyle>()
  ;(tocStylesCfg?.levels ?? []).forEach((item, idx) => {
    const lv = item.level ?? (idx + 1)
    if (lv >= 1 && lv <= 9) tocLevelMap.set(lv, item)
  })
  const tocStyles = Array.from({ length: 9 }, (_, i) => i + 1)
    .map((lv) => {
      const cfg = tocLevelMap.get(lv)
      const sp = buildSpacingXml({
        before: cfg?.spaceBefore ?? 0,
        after: cfg?.spaceAfter ?? 3,
        lineSpacing: cfg?.linePt != null ? undefined : (cfg?.lineSpacing ?? 1.25),
        linePt: cfg?.linePt,
        lineRule: cfg?.lineRule,
      })
      const leftTwips = cfg?.leftIndentCm != null ? cmToTwips(cfg.leftIndentCm) : (lv - 1) * 240
      const font = cfg?.font ?? (lv === 1 ? '黑体' : '宋体')
      const west = cfg?.westFont ?? bodyWest
      const size = cfg?.size ?? (lv === 1 ? 12 : 11)
      const bold = cfg?.bold === true
      return (
        `<w:style w:type="paragraph" w:styleId="TOC${lv}">` +
        `<w:name w:val="toc ${lv}"/>` +
        `<w:basedOn w:val="Normal"/>` +
        `<w:next w:val="Normal"/>` +
        `<w:uiPriority w:val="39"/>` +
        `<w:pPr><w:snapToGrid w:val="0"/>${sp}<w:ind w:left="${leftTwips}" w:firstLine="0" w:firstLineChars="0"/><w:jc w:val="left"/></w:pPr>` +
        buildRPrXml({ font, westFont: west, size, bold }) +
        `</w:style>`
      )
    })
    .join('')

  // 图目录 / 表目录样式 TableofFigures（Word 更新 TOC \c "图" / "表" 时自动套用）
  const ftCfg = tocStylesCfg?.figureTable
  const ftSpacing = buildSpacingXml({
    before: ftCfg?.spaceBefore ?? 0,
    after: ftCfg?.spaceAfter ?? 3,
    lineSpacing: ftCfg?.linePt != null ? undefined : (ftCfg?.lineSpacing ?? 1.25),
    linePt: ftCfg?.linePt,
    lineRule: ftCfg?.lineRule,
  })
  const ftLeft = ftCfg?.leftIndentCm != null ? cmToTwips(ftCfg.leftIndentCm) : 0
  const tableOfFiguresStyle =
    `<w:style w:type="paragraph" w:styleId="TableofFigures">` +
    `<w:name w:val="table of figures"/>` +
    `<w:basedOn w:val="Normal"/>` +
    `<w:next w:val="Normal"/>` +
    `<w:uiPriority w:val="39"/>` +
    `<w:pPr><w:snapToGrid w:val="0"/>${ftSpacing}<w:ind w:left="${ftLeft}" w:firstLine="0" w:firstLineChars="0"/><w:jc w:val="left"/></w:pPr>` +
    buildRPrXml({
      font: ftCfg?.font ?? '宋体',
      westFont: ftCfg?.westFont ?? bodyWest,
      size: ftCfg?.size ?? 10.5,
      bold: ftCfg?.bold === true,
    }) +
    `</w:style>`

  const bodyTextStyle =
    `<w:style w:type="paragraph" w:styleId="BodyTextCustom">` +
    `<w:name w:val="Body Text Custom"/>` +
    `<w:basedOn w:val="Normal"/>` +
    `<w:qFormat/>` +
    `<w:pPr><w:snapToGrid w:val="0"/>${bodySpacing}${firstIndent}${bodyJc != null ? `<w:jc w:val="${bodyJc}"/>` : ''}</w:pPr>` +
    bodyRPr +
    `</w:style>`

  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<w:styles xmlns:w="${W_NS}">` +
    `<w:docDefaults>` +
    `<w:rPrDefault>${bodyRPr}</w:rPrDefault>` +
    `<w:pPrDefault><w:pPr><w:snapToGrid w:val="0"/><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/></w:pPr></w:pPrDefault>` +
    `</w:docDefaults>` +
    `<w:style w:type="paragraph" w:default="1" w:styleId="Normal">` +
    `<w:name w:val="Normal"/>` +
    `<w:qFormat/>` +
    `<w:pPr><w:widowControl w:val="0"/><w:snapToGrid w:val="0"/>${normalSpacing}${bodyJc != null ? `<w:jc w:val="${bodyJc}"/>` : ''}</w:pPr>` +
    bodyRPr +
    `</w:style>` +
    bodyTextStyle +
    headingXml +
    captionStyle +
    figureCaptionStyle +
    tableCaptionStyle +
    headerFooterStyles +
    tocHeadingStyle +
    tocStyles +
    tableOfFiguresStyle +
    buildTableStylesXml(tableText, bodyWest) +
    `</w:styles>`
  )
}

interface NumberingLevelDef {
  ilvl: number
  numFmt: string
  lvlText: string
  isLgl?: boolean
}

function getNumberingLevels(preset: HeadingNumberingPreset): NumberingLevelDef[] {
  if (preset === 'official') {
    return [
      { ilvl: 0, numFmt: 'chineseCountingThousand', lvlText: '%1、' },
      { ilvl: 1, numFmt: 'chineseCountingThousand', lvlText: '（%2）' },
      { ilvl: 2, numFmt: 'decimal', lvlText: '%3.' },
      { ilvl: 3, numFmt: 'decimal', lvlText: '（%4）' },
      { ilvl: 4, numFmt: 'decimal', lvlText: '%5)' },
      { ilvl: 5, numFmt: 'decimalEnclosedCircle', lvlText: '%6' },
      { ilvl: 6, numFmt: 'lowerLetter', lvlText: '%7.' },
      { ilvl: 7, numFmt: 'lowerLetter', lvlText: '(%8)' },
      { ilvl: 8, numFmt: 'lowerRoman', lvlText: '%9.' },
    ]
  }
  if (preset === 'numeric') {
    return Array.from({ length: 9 }, (_, i) => ({
      ilvl: i,
      numFmt: 'decimal',
      lvlText: Array.from({ length: i + 1 }, (__, k) => `%${k + 1}`).join('.'),
    }))
  }
  if (preset === 'chapterMixed') {
    return [
      { ilvl: 0, numFmt: 'decimal', lvlText: '第%1章' },
      { ilvl: 1, numFmt: 'decimal', lvlText: '%1.%2' },
      { ilvl: 2, numFmt: 'decimal', lvlText: '%1.%2.%3' },
      { ilvl: 3, numFmt: 'decimal', lvlText: '%1.%2.%3.%4' },
      { ilvl: 4, numFmt: 'decimal', lvlText: '（%5）' },
      { ilvl: 5, numFmt: 'decimal', lvlText: '%6)' },
      { ilvl: 6, numFmt: 'decimalEnclosedCircle', lvlText: '%7' },
      { ilvl: 7, numFmt: 'lowerLetter', lvlText: '%8.' },
      { ilvl: 8, numFmt: 'lowerRoman', lvlText: '%9.' },
    ]
  }
  // 默认 chapter（及兼容别名 chapterNumeric）：第%1章 → 1–9 级全数字延续
  return Array.from({ length: 9 }, (_, i) => ({
    ilvl: i,
    numFmt: 'decimal',
    lvlText: i === 0 ? '第%1章' : Array.from({ length: i + 1 }, (__, k) => `%${k + 1}`).join('.'),
  }))
}

function toChineseCountingNum(n: number): string {
  const digits = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九']
  const v = Math.max(1, Math.floor(n))
  if (v < 10) return digits[v]
  if (v < 20) return '十' + (v % 10 === 0 ? '' : digits[v % 10])
  if (v < 100) return digits[Math.floor(v / 10)] + '十' + (v % 10 === 0 ? '' : digits[v % 10])
  if (v < 1000) {
    const h = Math.floor(v / 100)
    const rem = v % 100
    if (rem === 0) return digits[h] + '百'
    if (rem < 10) return digits[h] + '百零' + digits[rem]
    const t = Math.floor(rem / 10)
    const u = rem % 10
    return digits[h] + '百' + digits[t] + '十' + (u === 0 ? '' : digits[u])
  }
  return String(v)
}

function toEnclosedCircleNum(n: number): string {
  const v = Math.max(1, Math.floor(n))
  return v <= 20 ? String.fromCodePoint(0x2460 + v - 1) : String(v)
}

function toLowerLetterNum(n: number): string {
  const v = Math.max(1, Math.floor(n))
  return String.fromCharCode(97 + ((v - 1) % 26))
}

function toLowerRomanNum(n: number): string {
  let v = Math.max(1, Math.floor(n))
  const pairs: Array<[number, string]> = [
    [1000, 'm'], [900, 'cm'], [500, 'd'], [400, 'cd'],
    [100, 'c'], [90, 'xc'], [50, 'l'], [40, 'xl'],
    [10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i'],
  ]
  let out = ''
  for (const [val, sym] of pairs) {
    while (v >= val) { out += sym; v -= val }
  }
  return out
}

/** 与 getNumberingLevels(preset) 1:1 对齐的纯函数标题编号前缀（用于预填目录项） */
export function formatHeadingNumPrefix(
  preset: HeadingNumberingPreset,
  counters: readonly number[],
  level: number,
): string {
  if (preset === 'none') return ''
  const lv = Math.max(1, Math.min(9, Math.round(level)))
  const c = (idx1: number): number => Math.max(1, Math.floor(counters[idx1 - 1] ?? 1))
  if (preset === 'official') {
    if (lv === 1) return `${toChineseCountingNum(c(1))}、`
    if (lv === 2) return `（${toChineseCountingNum(c(2))}）`
    if (lv === 3) return `${c(3)}.`
    if (lv === 4) return `（${c(4)}）`
    if (lv === 5) return `${c(5)})`
    if (lv === 6) return toEnclosedCircleNum(c(6))
    if (lv === 7) return `${toLowerLetterNum(c(7))}.`
    if (lv === 8) return `(${toLowerLetterNum(c(8))})`
    return `${toLowerRomanNum(c(9))}.`
  }
  if (preset === 'numeric') {
    return Array.from({ length: lv }, (_, i) => String(c(i + 1))).join('.')
  }
  if (preset === 'chapterMixed') {
    if (lv === 1) return `第${c(1)}章`
    if (lv <= 4) return Array.from({ length: lv }, (_, i) => String(c(i + 1))).join('.')
    if (lv === 5) return `（${c(5)}）`
    if (lv === 6) return `${c(6)})`
    if (lv === 7) return toEnclosedCircleNum(c(7))
    if (lv === 8) return `${toLowerLetterNum(c(8))}.`
    return `${toLowerRomanNum(c(9))}.`
  }
  // chapter / chapterNumeric
  if (lv === 1) return `第${c(1)}章`
  return Array.from({ length: lv }, (_, i) => String(c(i + 1))).join('.')
}

function buildNumberingXml(preset: HeadingNumberingPreset): string {
  if (preset === 'none') {
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:numbering xmlns:w="${W_NS}"/>`
  }
  const levels = getNumberingLevels(preset)
  const lvlsXml = levels
    .map(
      (lv) =>
        `<w:lvl w:ilvl="${lv.ilvl}">` +
        `<w:start w:val="1"/>` +
        `<w:numFmt w:val="${lv.numFmt}"/>` +
        `<w:pStyle w:val="Heading${lv.ilvl + 1}"/>` +
        (lv.isLgl === true ? '<w:isLgl/>' : '') +
        `<w:suff w:val="space"/>` +
        `<w:lvlText w:val="${escXml(lv.lvlText)}"/>` +
        `<w:lvlJc w:val="left"/>` +
        `</w:lvl>`,
    )
    .join('')
  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<w:numbering xmlns:w="${W_NS}">` +
    `<w:abstractNum w:abstractNumId="1">` +
    `<w:multiLevelType w:val="multilevel"/>` +
    lvlsXml +
    `</w:abstractNum>` +
    `<w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num>` +
    `</w:numbering>`
  )
}

function buildSettingsXml(trackRevisions = false): string {
  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<w:settings xmlns:w="${W_NS}">` +
    (trackRevisions ? `<w:trackRevisions/>` : '') +
    `<w:defaultTabStop w:val="420"/>` +
    `<w:characterSpacingControl w:val="compressPunctuation"/>` +
    `<w:updateFields w:val="true"/>` +
    `<w:compat><w:doNotExpandShiftReturn/></w:compat>` +
    `</w:settings>`
  )
}

/* ================================ 绘图（Inline & Background Anchor） ================================ */

function buildBlipXml(rId: string, svgRId?: string): string {
  if (svgRId == null || svgRId === '') {
    return `<a:blip r:embed="${rId}"/>`
  }
  return (
    `<a:blip r:embed="${rId}">` +
    `<a:extLst>` +
    `<a:ext uri="{96DAC541-7B7A-43D3-8B79-37D633B846F1}">` +
    `<asvg:svgBlip xmlns:asvg="http://schemas.microsoft.com/office/drawing/2016/SVG/main" r:embed="${svgRId}"/>` +
    `</a:ext>` +
    `</a:extLst>` +
    `</a:blip>`
  )
}

function buildInlineDrawingXml(
  docPrId: number,
  rId: string,
  cxEmu: number,
  cyEmu: number,
  name: string,
  svgRId?: string,
  rotateDeg?: 0 | 90 | 180 | 270,
): string {
  const safeName = escXml(name)
  const rot = rotateDeg === 90 || rotateDeg === 180 || rotateDeg === 270 ? rotateDeg : 0
  const isQuarter = rot === 90 || rot === 270
  const extCx = isQuarter ? cyEmu : cxEmu
  const extCy = isQuarter ? cxEmu : cyEmu
  const padX = isQuarter ? Math.max(0, Math.round((cxEmu - extCx) / 2)) : 0
  const padY = isQuarter ? Math.max(0, Math.round((cyEmu - extCy) / 2)) : 0
  const xfrmOpen = rot !== 0 ? `<a:xfrm rot="${rot * 60_000}">` : `<a:xfrm>`
  return (
    `<w:drawing>` +
    `<wp:inline distT="0" distB="0" distL="0" distR="0" xmlns:wp="${WP_NS}" xmlns:a="${A_NS}" xmlns:pic="${PIC_NS}">` +
    `<wp:extent cx="${extCx}" cy="${extCy}"/>` +
    `<wp:effectExtent l="${padX}" t="${padY}" r="${padX}" b="${padY}"/>` +
    `<wp:docPr id="${docPrId}" name="${safeName}"/>` +
    `<wp:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect="1"/></wp:cNvGraphicFramePr>` +
    `<a:graphic>` +
    `<a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">` +
    `<pic:pic>` +
    `<pic:nvPicPr><pic:cNvPr id="${docPrId}" name="${safeName}"/><pic:cNvPicPr/></pic:nvPicPr>` +
    `<pic:blipFill>${buildBlipXml(rId, svgRId)}<a:stretch><a:fillRect/></a:stretch></pic:blipFill>` +
    `<pic:spPr>` +
    `${xfrmOpen}<a:off x="0" y="0"/><a:ext cx="${extCx}" cy="${extCy}"/></a:xfrm>` +
    `<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>` +
    `</pic:spPr>` +
    `</pic:pic>` +
    `</a:graphicData>` +
    `</a:graphic>` +
    `</wp:inline>` +
    `</w:drawing>`
  )
}

function buildBackgroundAnchorXml(docPrId: number, rId: string, pageWEmu: number, pageHEmu: number, name: string, svgRId?: string): string {
  const safeName = escXml(name)
  return (
    `<w:drawing>` +
    `<wp:anchor distT="0" distB="0" distL="0" distR="0" simplePos="0" relativeHeight="251658240" behindDoc="1" locked="0" layoutInCell="1" allowOverlap="1" xmlns:wp="${WP_NS}" xmlns:a="${A_NS}" xmlns:pic="${PIC_NS}">` +
    `<wp:simplePos x="0" y="0"/>` +
    `<wp:positionH relativeFrom="page"><wp:posOffset>0</wp:posOffset></wp:positionH>` +
    `<wp:positionV relativeFrom="page"><wp:posOffset>0</wp:posOffset></wp:positionV>` +
    `<wp:extent cx="${pageWEmu}" cy="${pageHEmu}"/>` +
    `<wp:effectExtent l="0" t="0" r="0" b="0"/>` +
    `<wp:wrapNone/>` +
    `<wp:docPr id="${docPrId}" name="${safeName}"/>` +
    `<wp:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect="1"/></wp:cNvGraphicFramePr>` +
    `<a:graphic>` +
    `<a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">` +
    `<pic:pic>` +
    `<pic:nvPicPr><pic:cNvPr id="${docPrId}" name="${safeName}"/><pic:cNvPicPr/></pic:nvPicPr>` +
    `<pic:blipFill>${buildBlipXml(rId, svgRId)}<a:stretch><a:fillRect/></a:stretch></pic:blipFill>` +
    `<pic:spPr>` +
    `<a:xfrm><a:off x="0" y="0"/><a:ext cx="${pageWEmu}" cy="${pageHEmu}"/></a:xfrm>` +
    `<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>` +
    `</pic:spPr>` +
    `</pic:pic>` +
    `</a:graphicData>` +
    `</a:graphic>` +
    `</wp:anchor>` +
    `</w:drawing>`
  )
}

/* ================================ 关系与媒体管理 ================================ */

interface RelEntry {
  id: string
  type: string
  target: string
}

interface HeaderFooterPart {
  kind: 'header' | 'footer'
  fileName: string // e.g. header1.xml
  docRId: string
  xml: string
  rels: RelEntry[]
}

interface MediaAsset {
  fileName: string // e.g. media/image1.png
  ext: ImageInfo['ext']
  contentType: string
  bytes: Uint8Array
  info: ImageInfo
  /** 当原图为 SVG 时，指向原生矢量资产（主资产为 PNG 兜底，svgAsset 为原 SVG） */
  svgAsset?: MediaAsset
}

class PackageBuilder {
  private nextDocPrId = 1
  private nextMediaId = 1
  private nextHeaderId = 1
  private nextFooterId = 1
  private nextDocRelId = 4 // rId1=styles, rId2=numbering, rId3=settings

  readonly docRels: RelEntry[] = [
    { id: 'rId1', type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles', target: 'styles.xml' },
    { id: 'rId2', type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering', target: 'numbering.xml' },
    { id: 'rId3', type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings', target: 'settings.xml' },
  ]
  readonly media: MediaAsset[] = []
  readonly headersFooters: HeaderFooterPart[] = []
  private readonly mediaByKey = new Map<string, MediaAsset>()
  private readonly docImgRIdByMedia = new Map<string, string>()

  allocDocPrId(): number {
    const id = this.nextDocPrId
    this.nextDocPrId += 1
    return id
  }

  registerImage(
    key: string,
    bytes: Uint8Array,
    rasterizeSvg?: (svgBytes: Uint8Array, widthPx: number, heightPx: number, key: string) => Uint8Array | null,
  ): MediaAsset | null {
    const cached = this.mediaByKey.get(key)
    if (cached != null) return cached
    const info = parseImageInfo(bytes)
    if (info == null) return null
    if (info.ext === 'svg') {
      const svgFileName = `media/image${this.nextMediaId}.svg`
      this.nextMediaId += 1
      const svgAsset: MediaAsset = {
        fileName: svgFileName,
        ext: 'svg',
        contentType: 'image/svg+xml',
        bytes,
        info,
      }
      this.media.push(svgAsset)

      let fallbackPng: Uint8Array | null = null
      if (rasterizeSvg != null) {
        try {
          const rendered = rasterizeSvg(bytes, info.widthPx, info.heightPx, key)
          if (rendered != null && parseImageInfo(rendered)?.ext === 'png') {
            fallbackPng = rendered
          }
        } catch {
          fallbackPng = null
        }
      }
      const pngBytes = fallbackPng ?? getFallback1x1Png()
      const pngFileName = `media/image${this.nextMediaId}.png`
      this.nextMediaId += 1
      const pngAsset: MediaAsset = {
        fileName: pngFileName,
        ext: 'png',
        contentType: 'image/png',
        bytes: pngBytes,
        info,
        svgAsset,
      }
      this.media.push(pngAsset)
      this.mediaByKey.set(key, pngAsset)
      return pngAsset
    }
    const fileName = `media/image${this.nextMediaId}.${info.ext}`
    this.nextMediaId += 1
    const asset: MediaAsset = { fileName, ext: info.ext, contentType: info.contentType, bytes, info }
    this.media.push(asset)
    this.mediaByKey.set(key, asset)
    return asset
  }

  ensureDocImageRel(asset: MediaAsset): string {
    const existing = this.docImgRIdByMedia.get(asset.fileName)
    if (existing != null) return existing
    const id = `rId${this.nextDocRelId}`
    this.nextDocRelId += 1
    this.docRels.push({
      id,
      type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/image',
      target: asset.fileName,
    })
    this.docImgRIdByMedia.set(asset.fileName, id)
    return id
  }

  addHeader(innerXml: string, rels: RelEntry[] = []): string {
    const fileName = `header${this.nextHeaderId}.xml`
    this.nextHeaderId += 1
    const docRId = `rId${this.nextDocRelId}`
    this.nextDocRelId += 1
    this.docRels.push({
      id: docRId,
      type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/header',
      target: fileName,
    })
    const xml =
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<w:hdr xmlns:w="${W_NS}" xmlns:r="${R_NS}">${innerXml}</w:hdr>`
    this.headersFooters.push({ kind: 'header', fileName, docRId, xml, rels })
    return docRId
  }

  addFooter(innerXml: string, rels: RelEntry[] = []): string {
    const fileName = `footer${this.nextFooterId}.xml`
    this.nextFooterId += 1
    const docRId = `rId${this.nextDocRelId}`
    this.nextDocRelId += 1
    this.docRels.push({
      id: docRId,
      type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer',
      target: fileName,
    })
    const xml =
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<w:ftr xmlns:w="${W_NS}" xmlns:r="${R_NS}">${innerXml}</w:ftr>`
    this.headersFooters.push({ kind: 'footer', fileName, docRId, xml, rels })
    return docRId
  }

  buildRelsXml(rels: RelEntry[]): string {
    const body = rels
      .map((r) => `<Relationship Id="${r.id}" Type="${r.type}" Target="${escXml(r.target)}"/>`)
      .join('')
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="${REL_NS}">${body}</Relationships>`
  }

  buildContentTypesXml(): string {
    const defaults: string[] = [
      `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>`,
      `<Default Extension="xml" ContentType="application/xml"/>`,
    ]
    const seenExt = new Set<string>()
    for (const m of this.media) {
      if (seenExt.has(m.ext)) continue
      seenExt.add(m.ext)
      defaults.push(`<Default Extension="${m.ext}" ContentType="${m.contentType}"/>`)
    }
    const overrides: string[] = [
      `<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>`,
      `<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>`,
      `<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>`,
      `<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>`,
    ]
    for (const hf of this.headersFooters) {
      const ct = hf.kind === 'header'
        ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml'
        : 'application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml'
      overrides.push(`<Override PartName="/word/${hf.fileName}" ContentType="${ct}"/>`)
    }
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="${CT_NS}">${defaults.join('')}${overrides.join('')}</Types>`
  }
}

/* ================================ 分节模型 ================================ */

interface SectionProps {
  size: string
  orientation: PageOrientation
  margins: PageMarginsCm
  headerRId?: string
  footerRId?: string
  pageNumber?: PageNumberFormat
  pageNumberStart?: number
}

interface SectionChunk {
  props: SectionProps
  elements: string[]
}

function contentWidthCmOf(sec: SectionProps): number {
  const dim = paperSizeCm(sec.size, sec.orientation)
  return Math.max(4, dim.w - sec.margins.left - sec.margins.right)
}

function contentHeightCmOf(sec: SectionProps): number {
  const dim = paperSizeCm(sec.size, sec.orientation)
  return Math.max(8, dim.h - sec.margins.top - sec.margins.bottom)
}

function buildSectPrXml(sec: SectionProps): string {
  const parts: string[] = []
  if (sec.headerRId != null) {
    parts.push(`<w:headerReference w:type="default" r:id="${sec.headerRId}"/>`)
  }
  if (sec.footerRId != null) {
    parts.push(`<w:footerReference w:type="default" r:id="${sec.footerRId}"/>`)
  }
  parts.push('<w:type w:val="nextPage"/>')
  const dim = paperSizeCm(sec.size, sec.orientation)
  const orientAttr = sec.orientation === 'landscape' ? ' w:orient="landscape"' : ''
  parts.push(`<w:pgSz w:w="${cmToTwips(dim.w)}" w:h="${cmToTwips(dim.h)}"${orientAttr}/>`)
  parts.push(
    `<w:pgMar w:top="${cmToTwips(sec.margins.top)}" w:right="${cmToTwips(sec.margins.right)}" ` +
    `w:bottom="${cmToTwips(sec.margins.bottom)}" w:left="${cmToTwips(sec.margins.left)}" ` +
    `w:header="851" w:footer="992" w:gutter="0"/>`,
  )
  if (sec.pageNumber != null && sec.pageNumber !== 'none') {
    const startAttr = sec.pageNumberStart != null ? ` w:start="${sec.pageNumberStart}"` : ''
    parts.push(`<w:pgNumType w:fmt="${sec.pageNumber}"${startAttr}/>`)
  }
  parts.push('<w:docGrid w:type="lines" w:linePitch="312"/>')
  return `<w:sectPr>${parts.join('')}</w:sectPr>`
}

function attachSectPrToSection(elements: string[], sectPrXml: string): string {
  // 始终追加极小零影响空段落承载 <w:sectPr>，不写入末段正文 <w:pPr>，彻底避免两端对齐（both）末行字间距被拉散
  const carrier =
    `<w:p><w:pPr>` +
    `<w:spacing w:before="0" w:after="0" w:line="20" w:lineRule="exact"/>` +
    `<w:ind w:firstLine="0"/>` +
    `<w:jc w:val="left"/>` +
    `${sectPrXml}` +
    `</w:pPr></w:p>`
  if (elements.length === 0) return carrier
  return elements.join('') + carrier
}

/* ================================ 段落、表格、题注、目录构建 ================================ */

function buildParaXml(
  text: string,
  opts: {
    styleId?: string
    font?: string
    westFont?: string
    size?: number
    bold?: boolean
    italic?: boolean
    color?: string
    align?: TextAlign
    spaceBefore?: number
    spaceAfter?: number
    lineSpacing?: number
    linePt?: number
    lineRule?: 'auto' | 'exact' | 'atLeast'
    firstLineIndent?: number
    snapToGrid?: boolean
    pageBreakBefore?: boolean
    keepNext?: boolean
    defaultSizeForIndent?: number
    revisions?: OoxmlRevisionSegment[]
    revCounter?: { n: number }
    revMeta?: OoxmlRevisionMeta
  },
): string {
  const pPrParts: string[] = []
  if (opts.styleId != null) pPrParts.push(`<w:pStyle w:val="${opts.styleId}"/>`)
  if (opts.keepNext === true) pPrParts.push('<w:keepNext/>')
  if (opts.pageBreakBefore === true) pPrParts.push('<w:pageBreakBefore/>')
  if (opts.snapToGrid === false) pPrParts.push('<w:snapToGrid w:val="0"/>')
  else if (opts.snapToGrid === true) pPrParts.push('<w:snapToGrid w:val="1"/>')
  const sp = buildSpacingXml({
    before: opts.spaceBefore,
    after: opts.spaceAfter,
    lineSpacing: opts.lineSpacing,
    linePt: opts.linePt,
    lineRule: opts.lineRule,
  })
  if (sp !== '') pPrParts.push(sp)
  if (opts.firstLineIndent != null) {
    if (opts.firstLineIndent <= 0) {
      pPrParts.push('<w:ind w:firstLine="0" w:firstLineChars="0"/>')
    } else {
      const sz = opts.size ?? opts.defaultSizeForIndent ?? 12
      pPrParts.push(
        `<w:ind w:firstLine="${Math.round(opts.firstLineIndent * sz * 20)}" w:firstLineChars="${Math.round(opts.firstLineIndent * 100)}"/>`,
      )
    }
  }
  const jc = mapAlign(opts.align)
  if (jc != null) pPrParts.push(`<w:jc w:val="${jc}"/>`)

  const runStyle: RunStyleOpts = {
    font: opts.font,
    westFont: opts.westFont,
    size: opts.size,
    bold: opts.bold,
    italic: opts.italic,
    color: opts.color,
  }
  const runs = opts.revisions != null && opts.revisions.length > 0 && opts.revCounter != null
    ? buildRevisionRunsXml(opts.revisions, runStyle, opts.revCounter, opts.revMeta)
    : buildTextRunsXml(text, runStyle)
  if (runs === '') {
    const emptyRPr = buildRPrXml(runStyle)
    if (emptyRPr !== '') pPrParts.push(emptyRPr)
  }

  const pPr = pPrParts.length > 0 ? `<w:pPr>${pPrParts.join('')}</w:pPr>` : ''
  return `<w:p>${pPr}${runs}</w:p>`
}

function buildCaptionXml(
  label: '图' | '表',
  captionText: string,
  chapterNum: number,
  seqNum: number,
  numberingMode: 'seq' | 'chapter' | 'field',
  captionStyle: DocCaptionStyle | undefined,
  westFont: string,
): string {
  const font = captionStyle?.font ?? '黑体'
  const capWest = captionStyle?.westFont ?? westFont
  const size = captionStyle?.size ?? 10.5
  const rPr = buildRPrXml({ font, westFont: capWest, size, bold: captionStyle?.bold })
  const styleId = label === '图' ? 'FigureCaption' : 'TableCaption'
  const keepNext = label === '表' ? '<w:keepNext/>' : ''
  const pPr = `<w:pPr><w:pStyle w:val="${styleId}"/>${keepNext}<w:ind w:firstLine="0" w:firstLineChars="0"/></w:pPr>`

  if (numberingMode === 'field') {
    const styleRef = buildFieldXml('STYLEREF 1 \\s', String(Math.max(1, chapterNum)), rPr)
    const seqField = buildFieldXml(`SEQ ${label} \\* ARABIC \\s 1`, String(seqNum), rPr)
    return (
      `<w:p>${pPr}` +
      `<w:r>${rPr}<w:t xml:space="preserve">${label} </w:t></w:r>` +
      styleRef +
      `<w:r>${rPr}<w:t>-</w:t></w:r>` +
      seqField +
      `<w:r>${rPr}<w:t xml:space="preserve"> ${escXml(captionText)}</w:t></w:r>` +
      `</w:p>`
    )
  }
  if (numberingMode === 'seq') {
    return (
      `<w:p>${pPr}` +
      `<w:r>${rPr}<w:t xml:space="preserve">${label} ${seqNum} ${escXml(captionText)}</w:t></w:r>` +
      `</w:p>`
    )
  }
  // chapter：纯文本章节序号（可选兼容模式；默认使用上方 field 原生 STYLEREF+SEQ 域）
  return (
    `<w:p>${pPr}` +
    `<w:r>${rPr}<w:t xml:space="preserve">${label} ${Math.max(1, chapterNum)}-${seqNum} ${escXml(captionText)}</w:t></w:r>` +
    `</w:p>`
  )
}

function visualTextWeight(s: string): number {
  const clean = s.replace(/\*\*|〖\/?粗〗|【\/?粗】/g, '')
  let maxSeg = 0
  for (const part of clean.split(/\n|<br\s*\/?>/i)) {
    let w = 0
    for (let i = 0; i < part.length; i += 1) w += part.charCodeAt(i) > 255 ? 1 : 0.52
    if (w > maxSeg) maxSeg = w
  }
  return maxSeg
}

/**
 * 与前端 `estimateTableColWidths` 同口径的智能列宽权重估算（单位：twips）：
 * - 按每列单元格视觉宽度 90 分位计算弹性权重，短列（序号/是否在用）自动收窄、长文本列（备注/建设内容）自动加宽；
 * - 为最窄列保留合理最小宽度（至少容纳 2 字表头 + 单元格边距，避免竖排换行）。
 */
function estimateAutoColTwips(
  rows: string[][],
  cells: OoxmlTableCellSpec[][] | undefined,
  colCount: number,
  totalTwips: number,
  fontSizePt: number,
): number[] {
  const rowCount = cells != null ? cells.length : rows.length
  const minW: number[] = []
  const score: number[] = []
  const charTwips = Math.max(160, fontSizePt * 20)
  for (let c = 0; c < colCount; c += 1) {
    const weights: number[] = []
    for (let r = 0; r < rowCount; r += 1) {
      if (cells != null) {
        const cell = cells[r]?.[c]
        if (cell == null || cell.merged === true || cell.vmerge === 'continue') continue
        const txt = String(cell.text ?? '')
        if (txt === '【合并左】' || txt === '【合并上】') continue
        weights.push(visualTextWeight(txt))
      } else {
        const txt = String(rows[r]?.[c] ?? '')
        if (txt === '【合并左】' || txt === '【合并上】') continue
        weights.push(visualTextWeight(txt))
      }
    }
    weights.sort((a, b) => a - b)
    const p90 = weights.length > 0 ? weights[Math.min(weights.length - 1, Math.floor(weights.length * 0.9))] : 2
    const headTxt = cells != null ? String(cells[0]?.[c]?.text ?? '') : String(rows[0]?.[c] ?? '')
    const headW = visualTextWeight(headTxt)
    // 最小列宽：至少容纳 2 字表头 + 左右边距（~260 twips），上限 3 字表头宽
    const baseMin = Math.max(680, Math.min(1080, Math.ceil(Math.min(Math.max(headW, 2), 3) * charTwips) + 260))
    minW.push(baseMin)
    score.push(Math.pow(Math.max(1.2, p90), 0.95))
  }
  const sumMin = minW.reduce((s, x) => s + x, 0)
  const raw: number[] = []
  if (sumMin >= totalTwips) {
    const scale = totalTwips / Math.max(1, sumMin)
    for (let c = 0; c < colCount; c += 1) raw.push(Math.max(360, Math.round(minW[c] * scale)))
  } else {
    const extra = totalTwips - sumMin
    const sumScore = score.reduce((s, x) => s + x, 0) || colCount
    for (let c = 0; c < colCount; c += 1) raw.push(Math.round(minW[c] + extra * (score[c] / sumScore)))
  }
  let used = 0
  const out: number[] = []
  for (let c = 0; c < colCount; c += 1) {
    const w = c === colCount - 1 ? Math.max(360, totalTwips - used) : raw[c]
    out.push(w)
    used += w
  }
  return out
}

function buildTableXml(
  tbl: {
    rows: string[][]
    cells?: OoxmlTableCellSpec[][]
    colAligns?: TableColAlign[]
    colWidths?: number[]
    autoWeightCols?: boolean
    rowHeights?: Array<number | null | undefined>
    header?: boolean
    style: TableStylePreset
    fontSize?: number
    headerBg?: string
    headerBold?: boolean
    headerAlign?: TextAlign
    align?: TextAlign
    rowShading?: Array<string | null | undefined>
  },
  contentWidthCm: number,
  tableText: DocTableTextStyle | undefined,
  westFont: string,
  revCounter?: { n: number },
  revMeta?: OoxmlRevisionMeta,
): string {
  const rowCount = tbl.cells != null ? tbl.cells.length : tbl.rows.length
  if (rowCount === 0) return ''
  let colCount = 0
  if (tbl.cells != null) {
    for (const r of tbl.cells) colCount = Math.max(colCount, r.length)
  } else {
    for (const r of tbl.rows) colCount = Math.max(colCount, r.length)
  }
  if (colCount === 0) return ''

  const tFont = tableText?.font ?? DEFAULT_BODY_FONT
  const tSize = (tbl.fontSize != null && Number.isFinite(tbl.fontSize) && tbl.fontSize > 0)
    ? tbl.fontSize
    : (tableText?.size ?? 10.5)
  const tLine = tableText?.line ?? 1.15

  const totalTwips = cmToTwips(contentWidthCm)
  const colTwips: number[] = []
  if (tbl.colWidths != null && tbl.colWidths.length >= colCount) {
    const raw = tbl.colWidths.slice(0, colCount).map((w) => Math.max(0.5, w))
    const sum = raw.reduce((a, b) => a + b, 0)
    const scale = sum > contentWidthCm ? contentWidthCm / sum : 1
    for (const w of raw) colTwips.push(cmToTwips(w * scale))
  } else if (tbl.autoWeightCols !== false && colCount > 1) {
    colTwips.push(...estimateAutoColTwips(tbl.rows, tbl.cells, colCount, totalTwips, tSize))
  } else {
    const each = Math.floor(totalTwips / colCount)
    for (let c = 0; c < colCount; c += 1) {
      colTwips.push(c === colCount - 1 ? totalTwips - each * (colCount - 1) : each)
    }
  }
  const actualTblW = colTwips.reduce((a, b) => a + b, 0)

  const hasHeader = tbl.header !== false
  const styleId = tableStyleIdFor(tbl.style)
  const tblLook = hasHeader
    ? '<w:tblLook w:val="04A0" w:firstRow="1" w:lastRow="0" w:firstColumn="0" w:lastColumn="0" w:noHBand="0" w:noVBand="1"/>'
    : '<w:tblLook w:val="0000" w:firstRow="0" w:lastRow="0" w:firstColumn="0" w:lastColumn="0" w:noHBand="1" w:noVBand="1"/>'

  const tblPr =
    `<w:tblPr>` +
    `<w:tblStyle w:val="${styleId}"/>` +
    `<w:tblW w:w="${actualTblW}" w:type="dxa"/>` +
    `<w:jc w:val="center"/>` +
    `<w:tblLayout w:type="fixed"/>` +
    tblLook +
    `</w:tblPr>`

  const tblGrid = `<w:tblGrid>${colTwips.map((w) => `<w:gridCol w:w="${w}"/>`).join('')}</w:tblGrid>`

  const rowsXml: string[] = []
  for (let r = 0; r < rowCount; r += 1) {
    const isHeaderRow = hasHeader && r === 0
    const rowCells: OoxmlTableCellSpec[] = tbl.cells != null
      ? (tbl.cells[r] ?? [])
      : (tbl.rows[r] ?? []).map((text) => ({ text }))
    const rowFill = normalizeHexColor(tbl.rowShading?.[r])

    // 仅对表头行与短行（估算折行 ≤ 8 行）加 <w:cantSplit/>；
    // 超长参数说明行允许自然跨页断行，避免整行被踢到下一页导致上一页下半张大片留白断层。
    let maxEstLines = 1
    if (!isHeaderRow) {
      for (let c = 0; c < colCount; c += 1) {
        const cellSpec = rowCells[c]
        if (cellSpec == null || cellSpec.merged === true) continue
        const rawText = String(cellSpec.text ?? '')
        if (rawText === '') continue
        const span = cellSpec.colspan != null && cellSpec.colspan > 1 ? Math.min(cellSpec.colspan, colCount - c) : 1
        let cwTwips = 0
        for (let k = 0; k < span; k += 1) cwTwips += colTwips[c + k] ?? 0
        const innerPt = Math.max(24, cwTwips / 20 - 12)
        const cjkPerLine = Math.max(4, innerPt / Math.max(7, tSize * 0.95))
        let lines = 0
        for (const seg of rawText.split(/\r?\n/)) {
          let units = 0
          for (let si = 0; si < seg.length; si += 1) {
            units += seg.charCodeAt(si) > 0x7f ? 1 : 0.55
          }
          lines += Math.max(1, Math.ceil(units / cjkPerLine))
        }
        if (lines > maxEstLines) maxEstLines = lines
      }
    }
    const trPrParts: string[] = []
    if (isHeaderRow || maxEstLines <= 8) trPrParts.push('<w:cantSplit/>')
    if (isHeaderRow) trPrParts.push('<w:tblHeader/>')
    const rowH = tbl.rowHeights?.[r]
    if (rowH != null && Number.isFinite(rowH) && rowH > 0) {
      // rowHeights 语义为「整行物理总高（pt，含单元格上下内边距与框线）」；
      // Word / LibreOffice 对 <w:trHeight> 解释为单元格内容区高度并在外侧额外叠加 tblCellMar + border，
      // 写出前扣除对应表格样式的垂直开销（有框线表 3+3+0.5=6.5pt，无边框表 2+2=4pt），下限 6pt。
      const cellVertOverheadPt = tbl.style === 'borderless' ? 4 : 6.5
      const innerTrH = Math.max(6, rowH - cellVertOverheadPt)
      trPrParts.push(`<w:trHeight w:val="${ptToTwips(innerTrH)}" w:hRule="atLeast"/>`)
    }
    const trPr = `<w:trPr>${trPrParts.join('')}</w:trPr>`

    const tcs: string[] = []
    for (let c = 0; c < colCount; c += 1) {
      const cell: OoxmlTableCellSpec = rowCells[c] ?? { text: '' }
      if (cell.merged === true) continue

      const span = cell.colspan != null && cell.colspan > 1 ? Math.min(cell.colspan, colCount - c) : 1
      let cellW = 0
      for (let k = 0; k < span; k += 1) cellW += colTwips[c + k] ?? 0

      const tcPrParts: string[] = [`<w:tcW w:w="${cellW}" w:type="dxa"/>`]
      if (span > 1) tcPrParts.push(`<w:gridSpan w:val="${span}"/>`)
      if (cell.vmerge === 'restart') tcPrParts.push('<w:vMerge w:val="restart"/>')
      else if (cell.vmerge === 'continue') tcPrParts.push('<w:vMerge/>')

      let effBorders = cell.borders
      if (cell.vmerge === 'continue' && tbl.cells != null) {
        let headR = r - 1
        while (headR > 0 && tbl.cells[headR]?.[c]?.vmerge === 'continue') headR -= 1
        const headBorders = tbl.cells[headR]?.[c]?.borders
        if (headBorders != null) {
          const isLastMergedRow = tbl.cells[r + 1]?.[c]?.vmerge !== 'continue'
          const inherited: TableCellBorders = {
            ...(headBorders.left != null ? { left: headBorders.left } : {}),
            ...(headBorders.right != null ? { right: headBorders.right } : {}),
            ...(isLastMergedRow && headBorders.bottom != null ? { bottom: headBorders.bottom } : {}),
            ...(effBorders ?? {}),
          }
          if (Object.keys(inherited).length > 0) effBorders = inherited
        }
      }

      if (effBorders != null) {
        const tcBorderSides: string[] = []
        const sideOrder: readonly CellBorderSide[] = ['top', 'left', 'bottom', 'right']
        for (const side of sideOrder) {
          const bv = effBorders[side]
          if (bv === 'none') {
            tcBorderSides.push(`<w:${side} w:val="none" w:sz="0" w:space="0" w:color="auto"/>`)
          } else if (bv === 'single') {
            tcBorderSides.push(`<w:${side} w:val="single" w:sz="4" w:space="0" w:color="000000"/>`)
          } else if (bv === 'double') {
            tcBorderSides.push(`<w:${side} w:val="double" w:sz="4" w:space="0" w:color="000000"/>`)
          }
        }
        if (tcBorderSides.length > 0) {
          tcPrParts.push(`<w:tcBorders>${tcBorderSides.join('')}</w:tcBorders>`)
        }
      }

      let effShading = cell.shading
      if (effShading == null && cell.vmerge === 'continue' && tbl.cells != null) {
        let headR = r - 1
        while (headR > 0 && tbl.cells[headR]?.[c]?.vmerge === 'continue') headR -= 1
        effShading = tbl.cells[headR]?.[c]?.shading
      }
      const isExplicitNoFill = String(effShading ?? '').trim().toLowerCase() === 'none'
      if (isExplicitNoFill) {
        tcPrParts.push('<w:shd w:val="clear" w:color="auto" w:fill="auto"/>')
      } else {
        const cellFill = normalizeHexColor(effShading) ?? rowFill ?? (isHeaderRow ? normalizeHexColor(tbl.headerBg) : null)
        if (cellFill != null) {
          tcPrParts.push(`<w:shd w:val="clear" w:color="auto" w:fill="${cellFill}"/>`)
        }
      }
      tcPrParts.push(`<w:vAlign w:val="${cell.vAlign ?? 'center'}"/>`)

      const colAlign = tbl.colAligns?.[c] ?? null
      const effAlign: TextAlign = cell.align
        ?? (isHeaderRow
          ? (tbl.headerAlign ?? colAlign ?? 'center')
          : (colAlign ?? tbl.align ?? 'left'))
      const rawCellFont = cell.font != null ? cell.font.trim() : ''
      const cellFont = rawCellFont !== '' ? rawCellFont : tFont
      const tWestFont = tableText?.westFont ?? westFont
      const cellWestFont = rawCellFont !== '' && /^[A-Za-z0-9 _-]+$/.test(rawCellFont) ? rawCellFont : tWestFont
      const cellSize = cell.fontSize != null && Number.isFinite(cell.fontSize) && cell.fontSize >= 6 && cell.fontSize <= 72
        ? cell.fontSize
        : tSize
      const pXml = buildParaXml(cell.vmerge === 'continue' ? '' : (cell.text ?? ''), {
        font: cellFont,
        westFont: cellWestFont,
        size: cellSize,
        bold: cell.bold === true || (isHeaderRow && tbl.headerBold !== false),
        color: cell.color,
        align: effAlign,
        spaceBefore: 0,
        spaceAfter: 0,
        lineSpacing: tableText?.linePt != null ? undefined : tLine,
        linePt: tableText?.linePt,
        lineRule: tableText?.lineRule,
        firstLineIndent: 0,
        snapToGrid: false,
        revisions: cell.vmerge === 'continue' ? undefined : cell.revisions,
        revCounter,
        revMeta,
      })
      tcs.push(`<w:tc><w:tcPr>${tcPrParts.join('')}</w:tcPr>${pXml}</w:tc>`)
    }
    rowsXml.push(`<w:tr>${trPr}${tcs.join('')}</w:tr>`)
  }

  return `<w:tbl>${tblPr}${tblGrid}${rowsXml.join('')}</w:tbl>`
}

interface TocEntryItem {
  bookmark: string
  level: number
  text: string
  estPage: number
}

function wrapParaWithBookmark(paraXml: string, bmId: number, bmName: string): string {
  const startTag = `<w:bookmarkStart w:id="${bmId}" w:name="${bmName}"/>`
  const endTag = `<w:bookmarkEnd w:id="${bmId}"/>`
  const pPrEnd = paraXml.indexOf('</w:pPr>')
  const pEnd = paraXml.lastIndexOf('</w:p>')
  if (pEnd < 0) return paraXml
  const insertPos = pPrEnd >= 0 ? pPrEnd + '</w:pPr>'.length : (paraXml.indexOf('>') + 1)
  return paraXml.slice(0, insertPos) + startTag + paraXml.slice(insertPos, pEnd) + endTag + paraXml.slice(pEnd)
}

function buildTocBlockXml(
  title: string,
  instr: string,
  placeholder: string,
  westFont: string,
  tocStylesCfg: OoxmlTocStyles | undefined,
  isFigureOrTable = false,
  pageBreakBefore = false,
  entries: TocEntryItem[] = [],
  contentWidthTwips = 8306,
  tocOpts?: { showPageNumbers?: boolean; tabLeader?: TocTabLeader },
): string[] {
  const showPageNumbers = tocOpts?.showPageNumbers !== false
  const tabLeader: TocTabLeader = tocOpts?.tabLeader === 'hyphen' || tocOpts?.tabLeader === 'underscore' || tocOpts?.tabLeader === 'none'
    ? tocOpts.tabLeader
    : 'dot'
  const effectiveInstr = !showPageNumbers && !/(?:^|\s)\\n(?:\s|$)/.test(instr)
    ? `${instr} \\n`
    : instr
  const th = tocStylesCfg?.heading
  const titleP = buildParaXml(title, {
    styleId: 'TOCHeading',
    font: th?.font ?? '黑体',
    westFont: th?.westFont ?? westFont,
    size: th?.size ?? 16,
    bold: th?.bold !== false,
    align: th?.align ?? 'center',
    spaceBefore: th?.spaceBefore ?? 12,
    spaceAfter: th?.spaceAfter ?? 12,
    lineSpacing: th?.linePt != null ? undefined : (th?.lineSpacing ?? 1.5),
    linePt: th?.linePt,
    lineRule: th?.lineRule,
    firstLineIndent: 0,
    snapToGrid: false,
    ...(pageBreakBefore ? { pageBreakBefore: true } : {}),
  })

  if (entries.length === 0) {
    const fieldStyleId = isFigureOrTable ? 'TableofFigures' : 'TOC1'
    const fieldRPr = buildRPrXml({ font: '宋体', westFont, size: 11 })
    const fieldP =
      `<w:p><w:pPr><w:pStyle w:val="${fieldStyleId}"/><w:snapToGrid w:val="0"/><w:ind w:firstLine="0" w:firstLineChars="0"/><w:jc w:val="left"/></w:pPr>` +
      buildFieldXml(effectiveInstr, placeholder, fieldRPr) +
      `</w:p>`
    return [titleP, fieldP]
  }

  const out: string[] = [titleP]
  const tabPos = Math.max(2000, Math.round(contentWidthTwips))
  const pnCfg = tocStylesCfg?.pageNumber

  for (let idx = 0; idx < entries.length; idx += 1) {
    const entry = entries[idx]
    const lv = Math.max(1, Math.min(9, entry.level))
    const styleId = isFigureOrTable ? 'TableofFigures' : `TOC${lv}`
    const lvCfg = !isFigureOrTable
      ? tocStylesCfg?.levels?.find((x) => x.level === lv)
      : tocStylesCfg?.figureTable
    const entryFont = lvCfg?.font ?? (isFigureOrTable ? '宋体' : (lv === 1 ? '黑体' : '宋体'))
    const entryWest = lvCfg?.westFont ?? westFont
    const entrySize = lvCfg?.size ?? (isFigureOrTable ? 10.5 : (lv === 1 ? 12 : 11))
    const entryBold = (lvCfg as { bold?: boolean } | undefined)?.bold === true
    const entryRPr = buildRPrXml({ font: entryFont, westFont: entryWest, size: entrySize, bold: entryBold })
    const pageRPr = buildRPrXml({
      font: pnCfg?.font ?? entryFont,
      westFont: pnCfg?.westFont ?? entryWest,
      size: pnCfg?.size ?? entrySize,
      bold: pnCfg?.bold !== undefined ? pnCfg.bold : entryBold,
    })
    const indentTwips = isFigureOrTable
      ? (lvCfg?.leftIndentCm != null ? cmToTwips(lvCfg.leftIndentCm) : 0)
      : (lvCfg?.leftIndentCm != null ? cmToTwips(lvCfg.leftIndentCm) : (lv - 1) * 240)
    const indXml = `<w:ind w:left="${indentTwips}" w:firstLine="0" w:firstLineChars="0"/>`

    const prefix = idx === 0
      ? `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> ${escXml(effectiveInstr)} </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>`
      : ''
    const suffix = idx === entries.length - 1
      ? '<w:r><w:fldChar w:fldCharType="end"/></w:r>'
      : ''
    const pageTail = showPageNumbers
      ? `<w:r>${pageRPr}<w:tab/></w:r>` + buildFieldXml(`PAGEREF ${entry.bookmark} \\h`, String(entry.estPage), pageRPr)
      : ''
    const linkXml =
      `<w:hyperlink w:anchor="${entry.bookmark}" w:history="1">` +
      `<w:r>${entryRPr}<w:t xml:space="preserve">${escXml(entry.text)}</w:t></w:r>` +
      pageTail +
      `</w:hyperlink>`
    const tabsXml = showPageNumbers
      ? `<w:tabs><w:tab w:val="right" w:leader="${tabLeader}" w:pos="${tabPos}"/></w:tabs>`
      : ''

    out.push(
      `<w:p><w:pPr><w:pStyle w:val="${styleId}"/>${tabsXml}<w:snapToGrid w:val="0"/>${indXml}</w:pPr>` +
      prefix +
      linkXml +
      suffix +
      `</w:p>`,
    )
  }
  return out
}

/* ================================ 页眉页脚构造 ================================ */

function buildBodyHeaderInnerXml(header: OoxmlHeaderConfig, westFont: string): string {
  const jc = mapAlign(header.align ?? 'center') ?? 'center'
  const font = header.font ?? '宋体'
  const west = header.westFont ?? westFont
  const size = header.size ?? 9
  const rPr = buildRPrXml({ font, westFont: west, size })
  const pBdr = header.underline === false
    ? '<w:pBdr><w:bottom w:val="none" w:sz="0" w:space="0" w:color="auto"/></w:pBdr>'
    : '<w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="000000"/></w:pBdr>'
  return (
    `<w:p>` +
    `<w:pPr><w:pStyle w:val="Header"/>${pBdr}<w:jc w:val="${jc}"/></w:pPr>` +
    `<w:r>${rPr}<w:t xml:space="preserve">${escXml(header.text)}</w:t></w:r>` +
    `</w:p>`
  )
}

function buildPageNumFooterInnerXml(footer: OoxmlFooterConfig | undefined, westFont: string, prefixText?: string): string {
  const font = footer?.font ?? '宋体'
  const west = footer?.westFont ?? westFont
  const size = footer?.size ?? 9
  const jc = mapAlign(footer?.align ?? 'center') ?? 'center'
  const rPr = buildRPrXml({ font, westFont: west, size })
  const text = prefixText ?? footer?.text
  const prefix = text != null && text !== ''
    ? `<w:r>${rPr}<w:t xml:space="preserve">${escXml(text)} </w:t></w:r>`
    : ''
  return (
    `<w:p>` +
    `<w:pPr><w:pStyle w:val="Footer"/><w:jc w:val="${jc}"/></w:pPr>` +
    prefix +
    buildFieldXml('PAGE', '1', rPr) +
    `</w:p>`
  )
}

function buildEmptyHeaderFooterInnerXml(): string {
  return '<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/></w:pPr></w:p>'
}

/* ================================ 主入口：buildDocx ================================ */

/**
 * 纯内存生成标准 `.docx` 二进制（`Uint8Array`）。
 * 零 `node:fs`、零子进程、零母版依赖。
 */
export function buildDocx(spec: OoxmlDocSpec | DocSpec, options: OoxmlBuildOptions = {}): Uint8Array {
  const pkg = new PackageBuilder()
  const loadImage = options.loadImage
  const rasterizeSvg = options.rasterizeSvg
  const onImageSkipped = options.onImageSkipped
  const compress = options.compress ?? defaultCompress

  const ooxmlSpec = spec as OoxmlDocSpec
  const bodyStyle: DocStyle = {
    font: spec.styles?.body?.font || DEFAULT_BODY_FONT,
    westFont: spec.styles?.body?.westFont || DEFAULT_WEST_FONT,
    size: spec.styles?.body?.size || 12,
    line: spec.styles?.body?.line ?? 1.5,
    linePt: spec.styles?.body?.linePt,
    lineRule: spec.styles?.body?.lineRule,
    firstLineIndent: spec.styles?.body?.firstLineIndent ?? 0,
    align: spec.styles?.body?.align ?? 'justify',
    before: spec.styles?.body?.before ?? 0,
    after: spec.styles?.body?.after ?? 0,
  }
  const westFont = bodyStyle.westFont || DEFAULT_WEST_FONT
  const headings = resolveHeadingStyles(spec.styles?.heading)
  const numberingPreset: HeadingNumberingPreset = ooxmlSpec.headingNumbering ?? 'chapter'
  const defaultTablePreset: TableStylePreset =
    ooxmlSpec.tableStyle ?? (spec.table?.threeLine === true ? 'threeLine' : 'doubleOuter')
  const captionNumbering = spec.captionNumbering ?? 'field'

  const baseSize = spec.page?.size ?? 'A4'
  const baseMargins: PageMarginsCm = {
    top: spec.page?.margins?.top ?? DEFAULT_MARGINS.top,
    bottom: spec.page?.margins?.bottom ?? DEFAULT_MARGINS.bottom,
    left: spec.page?.margins?.left ?? DEFAULT_MARGINS.left,
    right: spec.page?.margins?.right ?? DEFAULT_MARGINS.right,
  }

  // 共享空页眉/页脚（用于显式断开节继承）
  const emptyHeaderRId = pkg.addHeader(buildEmptyHeaderFooterInnerXml())
  const emptyFooterRId = pkg.addFooter(buildEmptyHeaderFooterInnerXml())

  const headerCfg: OoxmlHeaderConfig | undefined = ooxmlSpec.header
  const footerCfg: OoxmlFooterConfig | undefined = ooxmlSpec.footer

  // 正文默认页眉与页脚
  const bodyHeaderRId = headerCfg != null && headerCfg.text.trim() !== ''
    ? pkg.addHeader(buildBodyHeaderInnerXml(headerCfg, westFont))
    : emptyHeaderRId
  const bodyFooterRId = footerCfg?.pageNumber !== false
    ? pkg.addFooter(buildPageNumFooterInnerXml(footerCfg, westFont))
    : emptyFooterRId

  const revCounter = { n: 1 }
  const revMeta: OoxmlRevisionMeta = {
    author: ooxmlSpec.revisionMeta?.author ?? '方案工作台',
    date: ooxmlSpec.revisionMeta?.date ?? new Date().toISOString().replace(/\.\d+Z$/, 'Z'),
  }
  const sections: SectionChunk[] = []

  /* ---- 1. 封面 / 自由排版节（支持单块显式属性、多节横竖页切换、独立分页与页眉/页脚/背景图） ---- */
  if (ooxmlSpec.cover?.enabled === true && (ooxmlSpec.cover.lines?.length ?? 0) > 0) {
    const coverSize = ooxmlSpec.cover.size ?? baseSize
    let curCoverOrient: PageOrientation = ooxmlSpec.cover.orientation ?? 'portrait'
    const useDocHF = ooxmlSpec.cover.useDocHeaderFooter === true
    // 封面自包含隔离：未显式指定边距时使用固定标准 A4 边距（2.54/2.54/3.17/3.17cm），不随全局样式预设漂移
    const COVER_STD_MARGINS: PageMarginsCm = { top: 2.54, bottom: 2.54, left: 3.17, right: 3.17 }
    const coverMargins: PageMarginsCm = {
      top: ooxmlSpec.cover.margins?.top ?? (useDocHF ? baseMargins.top : COVER_STD_MARGINS.top),
      bottom: ooxmlSpec.cover.margins?.bottom ?? (useDocHF ? baseMargins.bottom : COVER_STD_MARGINS.bottom),
      left: ooxmlSpec.cover.margins?.left ?? (useDocHF ? baseMargins.left : COVER_STD_MARGINS.left),
      right: ooxmlSpec.cover.margins?.right ?? (useDocHF ? baseMargins.right : COVER_STD_MARGINS.right),
    }
    const coverDefaultFont = useDocHF ? bodyStyle.font : '仿宋'
    const coverDefaultWest = useDocHF ? westFont : DEFAULT_WEST_FONT
    const coverDefaultSize = useDocHF ? bodyStyle.size : 12
    const coverDefaultLine = useDocHF ? (bodyStyle.line ?? 1.5) : 1.5
    const coverDefaultTableText: DocTableTextStyle = useDocHF
      ? (spec.styles?.tableText ?? { font: '仿宋', size: 10.5, line: 1.15 })
      : { font: '仿宋', size: 10.5, line: 1.15 }
    let curCoverMargins: PageMarginsCm = { ...coverMargins }
    let coverDim = paperSizeCm(coverSize, curCoverOrient)
    let coverContentW = Math.max(4, coverDim.w - curCoverMargins.left - curCoverMargins.right)

    let coverHeaderParas: string[] = []
    let coverHeaderRels: RelEntry[] = []
    let coverFooterParas: string[] = []
    let coverFooterRels: RelEntry[] = []
    let coverElements: string[] = []
    let coverSectionIndex = 0

    const flushCoverSection = (): void => {
      const coverHeaderRId = coverHeaderParas.length > 0
        ? pkg.addHeader(coverHeaderParas.join(''), coverHeaderRels)
        : (useDocHF ? bodyHeaderRId : emptyHeaderRId)
      const coverFooterRId = coverFooterParas.length > 0
        ? pkg.addFooter(coverFooterParas.join(''), coverFooterRels)
        : (useDocHF ? bodyFooterRId : emptyFooterRId)
      const useDecimal = useDocHF && coverFooterParas.length === 0 && spec.footer?.pageNumber !== false
      sections.push({
        props: {
          size: coverSize,
          orientation: curCoverOrient,
          margins: { ...curCoverMargins },
          headerRId: coverHeaderRId,
          footerRId: coverFooterRId,
          pageNumber: useDecimal ? 'decimal' : 'none',
          ...(useDecimal && coverSectionIndex === 0 ? { pageNumberStart: 1 } : {}),
        },
        elements: coverElements,
      })
      coverSectionIndex += 1
      coverHeaderParas = []
      coverHeaderRels = []
      coverFooterParas = []
      coverFooterRels = []
      coverElements = []
    }

    const addPartImageRel = (rels: RelEntry[], asset: MediaAsset): string => {
      const id = `rId${rels.length + 1}`
      rels.push({
        id,
        type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/image',
        target: asset.fileName,
      })
      return id
    }

    const resolveCoverSpacing = (
      line: OoxmlCoverLineSpec,
      effSize: number,
      effLine: number,
      isBlank: boolean,
    ): { lineSpacing?: number; linePt?: number; lineRule?: 'auto' | 'exact' | 'atLeast' } => {
      if (line.linePt != null || line.lineRule != null) {
        return {
          lineSpacing: line.linePt != null ? undefined : effLine,
          linePt: line.linePt,
          lineRule: line.lineRule,
        }
      }
      if ((isBlank || effLine >= 1.2) && effSize > 0 && effLine > 0) {
        return {
          linePt: Number((effSize * effLine * COVER_WORD_LH_RATIO).toFixed(1)),
          lineRule: 'atLeast',
        }
      }
      return { lineSpacing: effLine }
    }

    for (const rawLine of ooxmlSpec.cover.lines) {
      const line = rawLine as OoxmlCoverLineSpec
      const isPureControl = (line.text ?? '') === '' && line.image == null && line.table == null && line.blank !== true

      // 页面方向 / 页边距切换（含【页边距|...】、【页面方向】或带方向的【封面分页|横向/纵向】）：按节更新纸张方向与页边距，空节就地更新不产生空白首页
      if (isPureControl && (line.orientation != null || line.margins != null)) {
        const nextOrient = line.orientation ?? curCoverOrient
        const nextMargins: PageMarginsCm = line.margins != null
          ? {
            top: line.margins.top ?? curCoverMargins.top,
            bottom: line.margins.bottom ?? curCoverMargins.bottom,
            left: line.margins.left ?? curCoverMargins.left,
            right: line.margins.right ?? curCoverMargins.right,
          }
          : curCoverMargins
        const orientChanged = nextOrient !== curCoverOrient
        const marginsChanged = nextMargins.top !== curCoverMargins.top
          || nextMargins.bottom !== curCoverMargins.bottom
          || nextMargins.left !== curCoverMargins.left
          || nextMargins.right !== curCoverMargins.right
        if (coverElements.length === 0 && coverHeaderParas.length === 0 && coverFooterParas.length === 0) {
          curCoverOrient = nextOrient
          curCoverMargins = nextMargins
          coverDim = paperSizeCm(coverSize, curCoverOrient)
          coverContentW = Math.max(4, coverDim.w - curCoverMargins.left - curCoverMargins.right)
        } else if (orientChanged || marginsChanged || line.pageBreakBefore === true) {
          flushCoverSection()
          curCoverOrient = nextOrient
          curCoverMargins = nextMargins
          coverDim = paperSizeCm(coverSize, curCoverOrient)
          coverContentW = Math.max(4, coverDim.w - curCoverMargins.left - curCoverMargins.right)
        }
        continue
      }

      // 独立分页标记（【封面分页】）：按页拆为独立封面节（独立 headerRId/footerRId），彻底杜绝第 1 页背景水印污染后续页
      if (isPureControl && line.pageBreakBefore === true) {
        flushCoverSection()
        continue
      }

      // 背景图 / 页眉图 / 页脚图
      if (line.image != null && line.image.trim() !== '') {
        if (loadImage == null) {
          onImageSkipped?.(line.image, '未提供图片加载器', { sourceTitle: '封面' })
        } else {
          const imgBytes = loadImage(line.image)
          if (imgBytes == null) {
            onImageSkipped?.(line.image, '图片文件不存在或读取失败', { sourceTitle: '封面' })
          } else {
            const asset = pkg.registerImage(line.image, imgBytes, rasterizeSvg)
            if (asset == null) {
              onImageSkipped?.(line.image, '图片格式不受支持或字节损坏', { sourceTitle: '封面' })
            } else {
              const role = line.imageRole ?? 'body'
              if (role === 'background') {
                const rId = addPartImageRel(coverHeaderRels, asset)
                const svgRId = asset.svgAsset != null ? addPartImageRel(coverHeaderRels, asset.svgAsset) : undefined
                const drawing = buildBackgroundAnchorXml(
                  pkg.allocDocPrId(),
                  rId,
                  cmToEmu(coverDim.w),
                  cmToEmu(coverDim.h),
                  'CoverBackground',
                  svgRId,
                )
                coverHeaderParas.push(`<w:p><w:r>${drawing}</w:r></w:p>`)
                continue
              }
              const { widthCm: reqW, heightCm: reqH } = resolveImageSizeCm(line, asset.info, coverContentW, 4)
              const jc = mapAlign(line.align ?? 'center') ?? 'center'
              if (role === 'header') {
                const rId = addPartImageRel(coverHeaderRels, asset)
                const svgRId = asset.svgAsset != null ? addPartImageRel(coverHeaderRels, asset.svgAsset) : undefined
                const drawing = buildInlineDrawingXml(pkg.allocDocPrId(), rId, cmToEmu(reqW), cmToEmu(reqH), 'CoverHeaderImg', svgRId, line.rotate)
                coverHeaderParas.push(`<w:p><w:pPr><w:jc w:val="${jc}"/></w:pPr><w:r>${drawing}</w:r></w:p>`)
                continue
              }
              if (role === 'footer') {
                const rId = addPartImageRel(coverFooterRels, asset)
                const svgRId = asset.svgAsset != null ? addPartImageRel(coverFooterRels, asset.svgAsset) : undefined
                const drawing = buildInlineDrawingXml(pkg.allocDocPrId(), rId, cmToEmu(reqW), cmToEmu(reqH), 'CoverFooterImg', svgRId, line.rotate)
                coverFooterParas.push(`<w:p><w:pPr><w:jc w:val="${jc}"/></w:pPr><w:r>${drawing}</w:r></w:p>`)
                continue
              }
              // body 封面插图
              const rId = pkg.ensureDocImageRel(asset)
              const svgRId = asset.svgAsset != null ? pkg.ensureDocImageRel(asset.svgAsset) : undefined
              const drawing = buildInlineDrawingXml(pkg.allocDocPrId(), rId, cmToEmu(reqW), cmToEmu(reqH), 'CoverImg', svgRId, line.rotate)
              coverElements.push(`<w:p><w:pPr><w:ind w:firstLine="0" w:firstLineChars="0"/><w:jc w:val="${jc}"/></w:pPr><w:r>${drawing}</w:r></w:p>`)
              continue
            }
          }
        }
      }
      // 封面表格（自包含隔离：不继承正文格式库的表头底纹/加粗/框线，缺省列宽按文本视觉宽度加权估算）
      if (line.table != null && line.table.rows.length > 0) {
        const style: TableStylePreset = line.table.style ?? (line.table.borderless === true ? 'borderless' : 'grid')
        coverElements.push(
          buildTableXml(
            {
              rows: line.table.rows,
              cells: line.table.cells,
              colAligns: line.table.colAligns,
              colWidths: line.table.colWidths,
              autoWeightCols: line.table.colWidths == null,
              rowHeights: line.table.rowHeights,
              header: line.table.header ?? false,
              style,
              fontSize: line.table.fontSize,
              headerBg: line.table.headerBg,
              headerBold: line.table.headerBold ?? false,
              headerAlign: line.table.headerAlign,
              align: line.table.align,
              rowShading: line.table.rowShading,
            },
            coverContentW,
            coverDefaultTableText,
            coverDefaultWest,
          ),
        )
        continue
      }
      // 封面空行（自包含隔离：使用固定中性空行基准，不随全局格式库漂移；默认 atLeast 跨平台对齐物理行高）
      if (line.blank === true) {
        const effSize = line.size ?? coverDefaultSize
        const effLine = line.lineSpacing ?? coverDefaultLine
        const spacing = resolveCoverSpacing(line, effSize, effLine, true)
        coverElements.push(
          buildParaXml('', {
            font: line.font ?? coverDefaultFont,
            westFont: line.westFont ?? coverDefaultWest,
            size: effSize,
            spaceBefore: line.spaceBefore ?? 0,
            spaceAfter: line.spaceAfter ?? 0,
            lineSpacing: spacing.lineSpacing,
            linePt: spacing.linePt,
            lineRule: spacing.lineRule,
            firstLineIndent: 0,
            snapToGrid: false,
            pageBreakBefore: line.pageBreakBefore,
          }),
        )
        continue
      }
      // 封面文字行（自包含隔离：未显式指定时使用中性缺省样式，绝不随全局样式预设漂移）
      const defaultCoverAlign = useDocHF ? (bodyStyle.align === 'justify' ? 'left' : (bodyStyle.align ?? 'left')) : 'left'
      const effSize = line.size ?? coverDefaultSize
      const effLine = line.lineSpacing ?? coverDefaultLine
      const spacing = resolveCoverSpacing(line, effSize, effLine, false)
      coverElements.push(
        buildParaXml(line.text ?? '', {
          font: line.font ?? coverDefaultFont,
          westFont: line.westFont ?? coverDefaultWest,
          size: effSize,
          bold: line.bold ?? false,
          italic: line.italic,
          color: line.color,
          align: line.align ?? defaultCoverAlign,
          spaceBefore: line.spaceBefore ?? 0,
          spaceAfter: line.spaceAfter ?? 0,
          lineSpacing: spacing.lineSpacing,
          linePt: spacing.linePt,
          lineRule: spacing.lineRule,
          firstLineIndent: line.firstLineIndent ?? 0,
          snapToGrid: false,
          pageBreakBefore: line.pageBreakBefore,
        }),
      )
    }

    if (coverElements.length > 0 || coverHeaderParas.length > 0 || coverFooterParas.length > 0 || coverSectionIndex === 0) {
      flushCoverSection()
    }
  }

  /* ---- 2. 目录占位索引（正文构建完成后收集书签与估算页码，再插回封面与正文之间） ---- */
  const tocInsertIdx = sections.length
  const tocEnabled = ooxmlSpec.toc?.enabled === true
  const tocMaxLv = Math.max(1, Math.min(9, ooxmlSpec.toc?.maxLevel ?? 3))
  const tocEntries: TocEntryItem[] = []
  const lofEntries: TocEntryItem[] = []
  const lotEntries: TocEntryItem[] = []
  let bookmarkIdCounter = 1
  const allocBookmark = (prefix: '_Toc' | '_Lof' | '_Lot'): { id: number; name: string } => {
    const id = bookmarkIdCounter
    bookmarkIdCounter += 1
    return { id, name: `${prefix}${id}` }
  }
  const formatCaptionLabelText = (label: '图' | '表', text: string, chNum: number, seqNum: number): string => (
    captionNumbering === 'seq'
      ? `${label} ${seqNum} ${text}`
      : `${label} ${Math.max(1, chNum)}-${seqNum} ${text}`
  )

  /* ---- 3. 正文分节（首节阿拉伯页码从 1 起，后续节默认连续页码；纯封面/配套材料无正文块时不补空节） ---- */
  const rawBodyBlocks = ooxmlSpec.blocks ?? []
  if (rawBodyBlocks.length > 0 || sections.length === 0) {
    let currentSec: SectionChunk = {
      props: {
        size: baseSize,
        orientation: 'portrait',
        margins: baseMargins,
        headerRId: bodyHeaderRId,
        footerRId: bodyFooterRId,
        pageNumber: spec.footer?.pageNumber === false ? 'none' : 'decimal',
        pageNumberStart: spec.footer?.pageNumber === false ? undefined : 1,
      },
      elements: [],
    }
    sections.push(currentSec)

    let chapterCounter = 0
    let figCounter = 0
    let tblCounter = 0
    const headingCounters = [0, 0, 0, 0, 0, 0, 0, 0, 0]

    // 轻量确定性正文页码估算器（从 1 起算）
    let estPage = 1
    let estUsedPt = 0
    const availHeightPtOf = (props: SectionProps): number => {
      const sz = props.size === 'A3' ? { w: 29.7, h: 42.0 } : { w: 21.0, h: 29.7 }
      const hCm = props.orientation === 'landscape' ? sz.w : sz.h
      return Math.max(200, (hCm - props.margins.top - props.margins.bottom) * 28.346)
    }
    const startEstNewPage = (): void => {
      estPage += 1
      estUsedPt = 0
    }
    const ensureSpaceOrFlip = (needPt: number): void => {
      const avail = availHeightPtOf(currentSec.props)
      if (estUsedPt > 0 && estUsedPt + needPt > avail) {
        estPage += 1
        estUsedPt = 0
      }
    }
    const consumeEstHeight = (hPt: number): void => {
      const avail = availHeightPtOf(currentSec.props)
      estUsedPt += Math.max(0, hPt)
      while (estUsedPt > avail) {
        estPage += 1
        estUsedPt -= avail
      }
    }

    for (let bi = 0; bi < rawBodyBlocks.length; bi += 1) {
    const rawBlock = rawBodyBlocks[bi]
    const block = rawBlock as OoxmlBlock
    if (block.kind === 'section') {
      const nextMargins: PageMarginsCm = {
        top: block.margins?.top ?? baseMargins.top,
        bottom: block.margins?.bottom ?? baseMargins.bottom,
        left: block.margins?.left ?? baseMargins.left,
        right: block.margins?.right ?? baseMargins.right,
      }
      let nextHeaderRId = bodyHeaderRId
      if (block.header === false) nextHeaderRId = emptyHeaderRId
      else if (typeof block.header === 'object' && block.header != null) {
        nextHeaderRId = pkg.addHeader(buildBodyHeaderInnerXml(block.header, westFont))
      }
      const nextPageNum: PageNumberFormat = block.pageNumber ?? (spec.footer?.pageNumber === false ? 'none' : 'decimal')
      const nextFooterRId = block.footer === false || nextPageNum === 'none' ? emptyFooterRId : bodyFooterRId

      if (currentSec.elements.length > 0) startEstNewPage()
      currentSec = {
        props: {
          size: block.size ?? baseSize,
          orientation: block.orientation ?? 'portrait',
          margins: nextMargins,
          headerRId: nextHeaderRId,
          footerRId: nextFooterRId,
          pageNumber: nextPageNum,
          pageNumberStart: block.pageNumberStart,
        },
        elements: [],
      }
      sections.push(currentSec)
      continue
    }

    if (block.kind === 'pagebreak') {
      currentSec.elements.push('<w:p><w:r><w:br w:type="page"/></w:r></w:p>')
      startEstNewPage()
      continue
    }

    if (block.kind === 'orientation') {
      if (currentSec.elements.length === 0) {
        currentSec.props.orientation = block.orientation
      } else {
        startEstNewPage()
        currentSec = {
          props: {
            ...currentSec.props,
            orientation: block.orientation,
            pageNumberStart: undefined,
          },
          elements: [],
        }
        sections.push(currentSec)
      }
      continue
    }

    if (block.kind === 'heading') {
      const lv = Math.max(1, Math.min(9, Math.round(block.level)))
      const hStyle = headings[lv - 1]
      if (lv === 1) {
        // 第 1 章之后遇到 1 级章标题：若开启章前分页/章间分节（默认开启），自动拆分独立节并延续页码
        if (chapterCounter >= 1 && hStyle.pageBreakBefore !== false && currentSec.elements.length > 0) {
          startEstNewPage()
          currentSec = {
            props: {
              ...currentSec.props,
              pageNumberStart: undefined,
            },
            elements: [],
          }
          sections.push(currentSec)
        }
        chapterCounter += 1
        if (captionNumbering !== 'seq') {
          figCounter = 0
          tblCounter = 0
        }
      }
      const hSize = block.size ?? hStyle.size
      const hHeightPt = hSize * (block.lineSpacing ?? 1.4) + 16
      ensureSpaceOrFlip(hHeightPt)
      headingCounters[lv - 1] += 1
      for (let k = lv; k < headingCounters.length; k += 1) headingCounters[k] = 0
      const numPrefix = formatHeadingNumPrefix(numberingPreset, headingCounters, lv)
      const headingText = numberingPreset !== 'none'
        ? stripLeadingHeadingNumber(block.text)
        : block.text
      let headingXml = buildParaXml(headingText, {
        styleId: `Heading${lv}`,
        font: block.font ?? hStyle.font,
        westFont: hStyle.westFont ?? westFont,
        size: hSize,
        bold: hStyle.bold !== false,
        ...(block.color != null ? { color: block.color } : {}),
        ...(block.lineSpacing != null ? { lineSpacing: block.lineSpacing } : {}),
        ...(block.align != null ? { align: block.align } : {}),
        revisions: (block as OoxmlHeadingBlock).revisions,
        revCounter,
        revMeta,
      })
      if (tocEnabled && lv <= tocMaxLv) {
        const bm = allocBookmark('_Toc')
        headingXml = wrapParaWithBookmark(headingXml, bm.id, bm.name)
        const trimmedTitle = headingText.trim()
        tocEntries.push({
          bookmark: bm.name,
          level: lv,
          text: numPrefix !== '' ? `${numPrefix} ${trimmedTitle}` : trimmedTitle,
          estPage,
        })
      }
      currentSec.elements.push(headingXml)
      consumeEstHeight(hHeightPt)
      continue
    }

    if (block.kind === 'para') {
      const bodyExt = bodyStyle as DocStyle & { spaceBefore?: number; spaceAfter?: number; lineSpacing?: number }
      const bodyBefore = bodyStyle.before ?? bodyExt.spaceBefore ?? 0
      const bodyAfter = bodyStyle.after ?? bodyExt.spaceAfter ?? 0
      const hasCustomLine = block.linePt != null || block.lineSpacing != null || block.lineRule != null
      const hasCustomSpacing = hasCustomLine || block.spaceBefore != null || block.spaceAfter != null
      const paraRevisions = (block as OoxmlParaBlock).revisions
      const paraLines = paraRevisions == null && /[\r\n]/.test(block.text)
        ? block.text.split(/\r?\n/).map((s) => s.trim()).filter((s) => s !== '')
        : [block.text]
      const pSize = block.size ?? bodyStyle.size
      const pLine = block.lineSpacing ?? bodyStyle.line ?? bodyExt.lineSpacing ?? 1.5
      const charsPerLine = Math.max(12, Math.floor((contentWidthCmOf(currentSec.props) * 28.346) / Math.max(8, pSize)))
      for (let pi = 0; pi < paraLines.length; pi += 1) {
        if (pi === 0 && block.pageBreakBefore === true) startEstNewPage()
        currentSec.elements.push(
          buildParaXml(paraLines[pi], {
            styleId: 'BodyTextCustom',
            font: block.font ?? bodyStyle.font,
            westFont: block.westFont ?? westFont,
            size: pSize,
            bold: block.bold,
            italic: block.italic,
            color: block.color,
            align: block.align,
            spaceBefore: hasCustomSpacing ? (block.spaceBefore ?? bodyBefore) : undefined,
            spaceAfter: hasCustomSpacing ? (block.spaceAfter ?? bodyAfter) : undefined,
            lineSpacing: hasCustomSpacing
              ? (hasCustomLine ? block.lineSpacing : (bodyStyle.linePt != null ? undefined : (bodyStyle.line ?? bodyExt.lineSpacing ?? 1.5)))
              : undefined,
            linePt: hasCustomSpacing
              ? (hasCustomLine ? block.linePt : bodyStyle.linePt)
              : undefined,
            lineRule: hasCustomSpacing
              ? (hasCustomLine ? block.lineRule : bodyStyle.lineRule)
              : undefined,
            firstLineIndent: block.firstLineIndent,
            snapToGrid: block.snapToGrid ?? false,
            pageBreakBefore: pi === 0 ? block.pageBreakBefore : undefined,
            defaultSizeForIndent: bodyStyle.size,
            revisions: paraRevisions,
            revCounter,
            revMeta,
          }),
        )
        const vLen = visualTextWeight(paraLines[pi]) + 2
        const lineCount = Math.max(1, Math.ceil(vLen / charsPerLine))
        const effLinePt = block.linePt ?? (block.lineSpacing != null ? pSize * block.lineSpacing : (bodyStyle.linePt ?? pSize * pLine))
        consumeEstHeight(lineCount * effLinePt + (block.spaceBefore ?? bodyBefore) + (block.spaceAfter ?? bodyAfter))
      }
      continue
    }

    if (block.kind === 'image') {
      const skipMeta: OoxmlImageSkippedMeta | undefined =
        block.sourceNodeId != null || block.sourceTitle != null
          ? {
            ...(block.sourceNodeId != null ? { sourceNodeId: block.sourceNodeId } : {}),
            ...(block.sourceTitle != null ? { sourceTitle: block.sourceTitle } : {}),
          }
          : undefined
      if (loadImage == null) {
        onImageSkipped?.(block.path, '未提供图片加载器', skipMeta)
        continue
      }
      const imgBytes = loadImage(block.path)
      if (imgBytes == null) {
        onImageSkipped?.(block.path, '图片文件不存在或读取失败', skipMeta)
        continue
      }
      const asset = pkg.registerImage(block.path, imgBytes, rasterizeSvg)
      if (asset == null) {
        onImageSkipped?.(block.path, '图片格式不受支持或字节损坏', skipMeta)
        continue
      }
      const rId = pkg.ensureDocImageRel(asset)
      const svgRId = asset.svgAsset != null ? pkg.ensureDocImageRel(asset.svgAsset) : undefined
      const hasCap = block.caption != null && block.caption.trim() !== ''
      const matchedRule = matchStandalonePageRule('image', block.caption, block.path, ooxmlSpec.imagePageRules)

      if (matchedRule != null && matchedRule.ownPage !== false) {
        const ruleSize = matchedRule.size
        const ruleOrient = matchedRule.orientation
        const ruleMargins: PageMarginsCm = {
          top: Math.min(baseMargins.top, 2.0),
          bottom: Math.min(baseMargins.bottom, 2.0),
          left: Math.min(baseMargins.left, 1.8),
          right: Math.min(baseMargins.right, 1.8),
        }
        const imgSecProps: SectionProps = {
          size: ruleSize,
          orientation: ruleOrient,
          margins: ruleMargins,
          headerRId: bodyHeaderRId,
          footerRId: bodyFooterRId,
          pageNumber: spec.footer?.pageNumber === false ? 'none' : 'decimal',
          ...(currentSec.elements.length === 0 && currentSec.props.pageNumberStart != null
            ? { pageNumberStart: currentSec.props.pageNumberStart }
            : {}),
        }
        let targetSec: SectionChunk
        if (currentSec.elements.length === 0) {
          currentSec.props = imgSecProps
          targetSec = currentSec
        } else {
          startEstNewPage()
          targetSec = { props: imgSecProps, elements: [] }
          sections.push(targetSec)
        }
        const paperBaseW = ruleSize === 'A3' ? 29.7 : 21.0
        const paperBaseH = ruleSize === 'A3' ? 42.0 : 29.7
        const paperW = ruleOrient === 'landscape' ? paperBaseH : paperBaseW
        const paperH = ruleOrient === 'landscape' ? paperBaseW : paperBaseH
        const availW = Math.max(8, paperW - ruleMargins.left - ruleMargins.right)
        const availH = Math.max(8, paperH - ruleMargins.top - ruleMargins.bottom - (hasCap ? 2.2 : 1.0))
        const isQuarterRule = block.rotate === 90 || block.rotate === 270
        const effRuleW = isQuarterRule ? asset.info.heightPx : asset.info.widthPx
        const effRuleH = isQuarterRule ? asset.info.widthPx : asset.info.heightPx
        const ratio = effRuleH > 0 ? effRuleW / effRuleH : 4 / 3
        let reqW = availW
        let reqH = reqW / Math.max(0.1, ratio)
        if (reqH > availH) {
          reqH = availH
          reqW = reqH * Math.max(0.1, ratio)
        }
        const drawing = buildInlineDrawingXml(
          pkg.allocDocPrId(),
          rId,
          cmToEmu(reqW),
          cmToEmu(reqH),
          `Figure_${pkg.media.length}`,
          svgRId,
          block.rotate,
        )
        const topSpacePt = Math.max(0, Math.round(((availH - reqH) / 2) * 28.346))
        targetSec.elements.push(
          `<w:p><w:pPr>${hasCap ? '<w:keepNext/>' : ''}<w:spacing w:before="${Math.round(topSpacePt * 20)}" w:after="80" w:line="240" w:lineRule="auto"/><w:ind w:firstLine="0"/><w:jc w:val="center"/></w:pPr><w:r>${drawing}</w:r></w:p>`,
        )
        if (hasCap) {
          figCounter += 1
          const capText = block.caption!.trim()
          let capXml = buildCaptionXml('图', capText, chapterCounter, figCounter, captionNumbering, spec.styles?.figureCaption ?? spec.styles?.caption, westFont)
          if (tocEnabled && ooxmlSpec.toc?.listOfFigures === true) {
            const bm = allocBookmark('_Lof')
            capXml = wrapParaWithBookmark(capXml, bm.id, bm.name)
            lofEntries.push({
              bookmark: bm.name,
              level: 1,
              text: formatCaptionLabelText('图', capText, chapterCounter, figCounter),
              estPage,
            })
          }
          targetSec.elements.push(capXml)
        }
        if (bi + 1 < rawBodyBlocks.length) {
          startEstNewPage()
          currentSec = {
            props: {
              size: baseSize,
              orientation: 'portrait',
              margins: baseMargins,
              headerRId: bodyHeaderRId,
              footerRId: bodyFooterRId,
              pageNumber: spec.footer?.pageNumber === false ? 'none' : 'decimal',
            },
            elements: [],
          }
          sections.push(currentSec)
        }
        continue
      }

      const maxW = contentWidthCmOf(currentSec.props)
      const maxH = Math.max(8, contentHeightCmOf(currentSec.props) - 2.2)
      const imgSizeSpec: ImageSizeSpec =
        block.maxHeight == null && block.height == null
          ? { ...block, maxHeight: maxH }
          : block
      const { widthCm: reqW, heightCm: reqH } = resolveImageSizeCm(
        imgSizeSpec,
        asset.info,
        maxW,
        maxW,
      )
      const imgBlockPt = reqH * 28.346 + (hasCap ? 26 : 12)
      ensureSpaceOrFlip(imgBlockPt)
      const jc = mapAlign(block.align ?? 'center') ?? 'center'
      const drawing = buildInlineDrawingXml(
        pkg.allocDocPrId(),
        rId,
        cmToEmu(reqW),
        cmToEmu(reqH),
        `Figure_${pkg.media.length}`,
        svgRId,
        block.rotate,
      )
      currentSec.elements.push(
        `<w:p><w:pPr>${hasCap ? '<w:keepNext/>' : ''}<w:spacing w:before="120" w:after="60" w:line="240" w:lineRule="auto"/><w:ind w:firstLine="0"/><w:jc w:val="${jc}"/></w:pPr><w:r>${drawing}</w:r></w:p>`,
      )
      if (hasCap) {
        figCounter += 1
        const capText = block.caption!.trim()
        let capXml = buildCaptionXml('图', capText, chapterCounter, figCounter, captionNumbering, spec.styles?.figureCaption ?? spec.styles?.caption, westFont)
        if (tocEnabled && ooxmlSpec.toc?.listOfFigures === true) {
          const bm = allocBookmark('_Lof')
          capXml = wrapParaWithBookmark(capXml, bm.id, bm.name)
          lofEntries.push({
            bookmark: bm.name,
            level: 1,
            text: formatCaptionLabelText('图', capText, chapterCounter, figCounter),
            estPage,
          })
        }
        currentSec.elements.push(capXml)
      }
      consumeEstHeight(imgBlockPt)
      continue
    }

    if (block.kind === 'table') {
      const hasCap = block.caption != null && block.caption.trim() !== ''
      const matchedRule = matchStandalonePageRule('table', block.caption, undefined, ooxmlSpec.imagePageRules)
      if (matchedRule != null && matchedRule.ownPage !== false) {
        const ruleSize = matchedRule.size
        const ruleOrient = matchedRule.orientation
        const ruleMargins: PageMarginsCm = {
          top: Math.min(baseMargins.top, 2.0),
          bottom: Math.min(baseMargins.bottom, 2.0),
          left: Math.min(baseMargins.left, 1.8),
          right: Math.min(baseMargins.right, 1.8),
        }
        const tblSecProps: SectionProps = {
          size: ruleSize,
          orientation: ruleOrient,
          margins: ruleMargins,
          headerRId: bodyHeaderRId,
          footerRId: bodyFooterRId,
          pageNumber: spec.footer?.pageNumber === false ? 'none' : 'decimal',
          ...(currentSec.elements.length === 0 && currentSec.props.pageNumberStart != null
            ? { pageNumberStart: currentSec.props.pageNumberStart }
            : {}),
        }
        let targetSec: SectionChunk
        if (currentSec.elements.length === 0) {
          currentSec.props = tblSecProps
          targetSec = currentSec
        } else {
          startEstNewPage()
          targetSec = { props: tblSecProps, elements: [] }
          sections.push(targetSec)
        }
        if (hasCap) {
          tblCounter += 1
          const capText = block.caption!.trim()
          let capXml = buildCaptionXml('表', capText, chapterCounter, tblCounter, captionNumbering, spec.styles?.tableCaption ?? spec.styles?.caption, westFont)
          if (tocEnabled && ooxmlSpec.toc?.listOfTables === true) {
            const bm = allocBookmark('_Lot')
            capXml = wrapParaWithBookmark(capXml, bm.id, bm.name)
            lotEntries.push({
              bookmark: bm.name,
              level: 1,
              text: formatCaptionLabelText('表', capText, chapterCounter, tblCounter),
              estPage,
            })
          }
          targetSec.elements.push(capXml)
        }
        const tblXml = buildTableXml(
          {
            rows: block.rows,
            cells: block.cells,
            colAligns: block.colAligns,
            colWidths: block.colWidths,
            rowHeights: block.rowHeights,
            header: block.header,
            style: block.style ?? defaultTablePreset,
            fontSize: block.fontSize,
            headerBg: block.headerBg,
            headerBold: block.headerBold ?? spec.table?.headerBold,
            headerAlign: block.headerAlign,
            align: block.align,
            rowShading: block.rowShading,
          },
          contentWidthCmOf(targetSec.props),
          spec.styles?.tableText,
          westFont,
          revCounter,
          revMeta,
        )
        if (tblXml !== '') {
          targetSec.elements.push(tblXml)
          targetSec.elements.push('<w:p><w:pPr><w:spacing w:before="0" w:after="80" w:line="120" w:lineRule="exact"/></w:pPr></w:p>')
          const estRowCount = block.cells != null ? block.cells.length : block.rows.length
          consumeEstHeight(estRowCount * 24 + (hasCap ? 26 : 10))
        }
        if (bi + 1 < rawBodyBlocks.length) {
          startEstNewPage()
          currentSec = {
            props: {
              size: baseSize,
              orientation: 'portrait',
              margins: baseMargins,
              headerRId: bodyHeaderRId,
              footerRId: bodyFooterRId,
              pageNumber: spec.footer?.pageNumber === false ? 'none' : 'decimal',
            },
            elements: [],
          }
          sections.push(currentSec)
        }
        continue
      }
      if (hasCap) {
        ensureSpaceOrFlip(56)
        tblCounter += 1
        const capText = block.caption!.trim()
        let capXml = buildCaptionXml('表', capText, chapterCounter, tblCounter, captionNumbering, spec.styles?.tableCaption ?? spec.styles?.caption, westFont)
        if (tocEnabled && ooxmlSpec.toc?.listOfTables === true) {
          const bm = allocBookmark('_Lot')
          capXml = wrapParaWithBookmark(capXml, bm.id, bm.name)
          lotEntries.push({
            bookmark: bm.name,
            level: 1,
            text: formatCaptionLabelText('表', capText, chapterCounter, tblCounter),
            estPage,
          })
        }
        currentSec.elements.push(capXml)
      }
      const tblXml = buildTableXml(
        {
          rows: block.rows,
          cells: block.cells,
          colAligns: block.colAligns,
          colWidths: block.colWidths,
          rowHeights: block.rowHeights,
          header: block.header,
          style: block.style ?? defaultTablePreset,
          fontSize: block.fontSize,
          headerBg: block.headerBg,
          headerBold: block.headerBold ?? spec.table?.headerBold,
          headerAlign: block.headerAlign,
          align: block.align,
          rowShading: block.rowShading,
        },
        contentWidthCmOf(currentSec.props),
        spec.styles?.tableText,
        westFont,
        revCounter,
        revMeta,
      )
      if (tblXml !== '') {
        currentSec.elements.push(tblXml)
        // 表格后补一小段间距，避免紧贴下一段或相邻表格黏连
        currentSec.elements.push('<w:p><w:pPr><w:spacing w:before="0" w:after="80" w:line="120" w:lineRule="exact"/></w:pPr></w:p>')
        const estRowCount = block.cells != null ? block.cells.length : block.rows.length
        consumeEstHeight(estRowCount * 24 + (hasCap ? 26 : 10))
      }
    }
  }
  }

  /* ---- 2b. 构建目录节（按 toc.pageNumber / toc.footer 输出页脚页码，基于正文收集到的标题/图题/表题原生预填）并插回封面与正文之间 ---- */
  if (tocEnabled) {
    const tocPageNum: PageNumberFormat = ooxmlSpec.toc?.pageNumber ?? 'lowerRoman'
    const tocPageNumStart = ooxmlSpec.toc?.pageNumberStart ?? 1
    const tocFtrOverride = ooxmlSpec.toc?.footer
    const tocFooterCfg: OoxmlFooterConfig | undefined = tocFtrOverride != null
      ? {
        pageNumber: true,
        text: '',
        font: tocFtrOverride.font ?? footerCfg?.font,
        westFont: tocFtrOverride.westFont ?? footerCfg?.westFont,
        size: tocFtrOverride.size ?? footerCfg?.size,
        align: tocFtrOverride.align ?? footerCfg?.align,
      }
      : footerCfg
    const tocProps: SectionProps = {
      size: baseSize,
      orientation: 'portrait',
      margins: baseMargins,
      headerRId: headerCfg?.showOnToc === true ? bodyHeaderRId : emptyHeaderRId,
      footerRId: tocPageNum === 'none'
        ? emptyFooterRId
        : pkg.addFooter(buildPageNumFooterInnerXml(tocFooterCfg, westFont, '')),
      pageNumber: tocPageNum,
      ...(tocPageNum === 'none' ? {} : { pageNumberStart: tocPageNumStart }),
    }
    const tocContentTwips = cmToTwips(contentWidthCmOf(tocProps))
    const tocRenderOpts = {
      showPageNumbers: ooxmlSpec.toc?.showPageNumbers,
      tabLeader: ooxmlSpec.toc?.tabLeader,
    }
    const tocElements: string[] = []
    tocElements.push(
      ...buildTocBlockXml(
        ooxmlSpec.toc?.title ?? '目　录',
        `TOC \\o "1-${tocMaxLv}" \\h \\z \\u`,
        '请在 Word 中右键更新目录（已启用打开自动更新域）',
        westFont,
        ooxmlSpec.toc?.styles,
        false,
        false,
        tocEntries,
        tocContentTwips,
        tocRenderOpts,
      ),
    )
    if (ooxmlSpec.toc?.listOfFigures === true) {
      tocElements.push(
        ...buildTocBlockXml(
          ooxmlSpec.toc.listOfFiguresTitle ?? '图目录',
          'TOC \\h \\z \\c "图"',
          '请在 Word 中右键更新图目录',
          westFont,
          ooxmlSpec.toc.styles,
          true,
          true,
          lofEntries,
          tocContentTwips,
          tocRenderOpts,
        ),
      )
    }
    if (ooxmlSpec.toc?.listOfTables === true) {
      tocElements.push(
        ...buildTocBlockXml(
          ooxmlSpec.toc.listOfTablesTitle ?? '表目录',
          'TOC \\h \\z \\c "表"',
          '请在 Word 中右键更新表目录',
          westFont,
          ooxmlSpec.toc.styles,
          true,
          true,
          lotEntries,
          tocContentTwips,
          tocRenderOpts,
        ),
      )
    }
    sections.splice(tocInsertIdx, 0, {
      props: tocProps,
      elements: tocElements,
    })
  }

  /* ---- 4. 拼装 word/document.xml ---- */
  const bodyParts: string[] = []
  for (let i = 0; i < sections.length; i += 1) {
    const sec = sections[i]
    const sectPr = buildSectPrXml(sec.props)
    if (i < sections.length - 1) {
      bodyParts.push(attachSectPrToSection(sec.elements, sectPr))
    } else {
      bodyParts.push(sec.elements.join('') + sectPr)
    }
  }
  const documentXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<w:document xmlns:w="${W_NS}" xmlns:r="${R_NS}">` +
    `<w:body>${bodyParts.join('')}</w:body>` +
    `</w:document>`

  const stylesXml = buildStylesXml(
    bodyStyle,
    headings,
    spec.styles?.caption,
    spec.styles?.tableText,
    numberingPreset,
    headerCfg,
    footerCfg,
    ooxmlSpec.toc?.styles,
    spec.styles?.figureCaption,
    spec.styles?.tableCaption,
  )
  const numberingXml = buildNumberingXml(numberingPreset)
  const settingsXml = buildSettingsXml(ooxmlSpec.trackRevisions === true || revCounter.n > 1)
  const rootRelsXml = pkg.buildRelsXml([
    {
      id: 'rId1',
      type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument',
      target: 'word/document.xml',
    },
  ])

  const zipEntries: ZipInputEntry[] = [
    { name: '[Content_Types].xml', data: UTF8_ENC.encode(pkg.buildContentTypesXml()) },
    { name: '_rels/.rels', data: UTF8_ENC.encode(rootRelsXml) },
    { name: 'word/document.xml', data: UTF8_ENC.encode(documentXml) },
    { name: 'word/styles.xml', data: UTF8_ENC.encode(stylesXml) },
    { name: 'word/numbering.xml', data: UTF8_ENC.encode(numberingXml) },
    { name: 'word/settings.xml', data: UTF8_ENC.encode(settingsXml) },
    { name: 'word/_rels/document.xml.rels', data: UTF8_ENC.encode(pkg.buildRelsXml(pkg.docRels)) },
  ]

  for (const hf of pkg.headersFooters) {
    zipEntries.push({ name: `word/${hf.fileName}`, data: UTF8_ENC.encode(hf.xml) })
    if (hf.rels.length > 0) {
      zipEntries.push({
        name: `word/_rels/${hf.fileName}.rels`,
        data: UTF8_ENC.encode(pkg.buildRelsXml(hf.rels)),
      })
    }
  }
  for (const m of pkg.media) {
    zipEntries.push({ name: `word/${m.fileName}`, data: m.bytes })
  }

  return packZip(zipEntries, compress)
}
