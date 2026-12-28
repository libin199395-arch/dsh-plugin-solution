/**
 * OOXML 排版规格契约、物理单位换算、PNG/JPEG/SVG 图像尺寸解析、行内富文本词法与 ZIP 打包器（docout 层）。
 */
import { deflateRawSync, deflateSync } from 'node:zlib'
import { WORD_AUTO_LINE_HEIGHT_RATIO } from '../doc-metrics.js'
import { buildZip, crc32 } from '../zip.js'
import {
  computeEmfAsymmetricCrop,
  computePngAsymmetricCrop,
  parseImageInfo,
  resolveCroppedImageDims,
  type ImageCropRect,
  type ImageInfo,
} from '../imgmeta.js'
export {
  computeEmfAsymmetricCrop,
  computePngAsymmetricCrop,
  parseImageInfo,
  resolveCroppedImageDims,
  type ImageCropRect,
  type ImageInfo,
} from '../imgmeta.js'
import type { DocFormatImagePageRule } from '../imagepagerule.js'
import type { CoverLineSpec, DocBlock, DocHeaderStyle, DocHeadingStyle, DocSpec } from '../docgen.js'
import type { TableCellBorders, TableCellSpec, TableColAlign } from '../tablemerge.js'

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
  /** 显式 OOXML `<a:srcRect>` 无损裁切比例（0..100000；最高优先级，来自原 Word 导入或显式指令） */
  crop?: ImageCropRect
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
  paperSize?: 'A4' | 'A3'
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
  /** 封面插图显式 `<a:srcRect>` 无损裁切比例（0..100000） */
  crop?: ImageCropRect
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

export interface OoxmlTocHeadingHint {
  level: number
  text: string
  page: number
}

export interface OoxmlTocCaptionHint {
  text: string
  page: number
}

export interface OoxmlTocPageHints {
  headings?: OoxmlTocHeadingHint[]
  figures?: OoxmlTocCaptionHint[]
  tables?: OoxmlTocCaptionHint[]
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
  /** 可选回调：为无显式裁切的图片补充像素级非对称白边裁切（优先级：block.crop > resolveImageCrop > parsed.crop） */
  resolveImageCrop?: (imgPath: string, bytes: Uint8Array, parsed: ImageInfo) => ImageCropRect | undefined
  /** 可选前端全书预览实测页码提示（经 1:1 标题/题注校验命中后直写目录 PAGEREF，不命中自动静默回落服务端离散估算器） */
  tocPageHints?: OoxmlTocPageHints
}

/* ================================ 常量与换算 ================================ */

export const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
export const R_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
export const WP_NS = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing'
export const A_NS = 'http://schemas.openxmlformats.org/drawingml/2006/main'
export const PIC_NS = 'http://schemas.openxmlformats.org/drawingml/2006/picture'
export const REL_NS = 'http://schemas.openxmlformats.org/package/2006/relationships'
export const CT_NS = 'http://schemas.openxmlformats.org/package/2006/content-types'

export const DEFAULT_WEST_FONT = 'Times New Roman'
export const DEFAULT_BODY_FONT = '宋体'
export const DEFAULT_HEADING_FONT = '黑体'
export const DEFAULT_MARGINS: PageMarginsCm = { top: 2.54, bottom: 2.54, left: 3.17, right: 3.17 }
/** Word 对黑体/宋体（SimHei/SimSun）在 w:lineRule="auto" 下的真实单倍行高比例（与 src/doc-metrics.ts 同源） */
export const COVER_WORD_LH_RATIO = WORD_AUTO_LINE_HEIGHT_RATIO

export const HEADING_FALLBACKS: DocHeadingStyle[] = [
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

export function cmToTwips(cm: number): number {
  return Math.round((cm * 1440) / 2.54)
}

export function cmToEmu(cm: number): number {
  return Math.round(cm * 360_000)
}

export function ptToTwips(pt: number): number {
  return Math.round(pt * 20)
}

function ptToHalfPt(pt: number): number {
  return Math.round(pt * 2)
}

export function paperSizeCm(sizeName: string | undefined, orientation: PageOrientation): { w: number; h: number } {
  const key = String(sizeName ?? 'A4').trim().toUpperCase()
  let w = 21.0
  let h = 29.7
  if (key === 'A3') { w = 29.7; h = 42.0 }
  else if (key === 'LETTER') { w = 21.59; h = 27.94 }
  return orientation === 'landscape' ? { w: h, h: w } : { w, h }
}

export function normalizeHexColor(c: string | undefined | null): string | null {
  if (c == null) return null
  const hex = String(c).trim().replace(/^#/, '').toUpperCase()
  if (/^[0-9A-F]{6}$/.test(hex)) return hex
  if (/^[0-9A-F]{3}$/.test(hex)) return hex[0] + hex[0] + hex[1] + hex[1] + hex[2] + hex[2]
  return null
}

export function mapAlign(a: TextAlign | undefined | null): string | null {
  if (a == null) return null
  if (a === 'justify' || a === 'both') return 'both'
  if (a === 'left' || a === 'center' || a === 'right') return a
  return null
}

export function escXml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

/* ================================ 图片兜底与尺寸计算 ================================ */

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
  const reqW = spec.width != null && spec.width > 0
    ? spec.width
    : (spec.widthPct != null && spec.widthPct > 0 ? contentWidthCm * (spec.widthPct / 100) : undefined)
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

export interface InlineState {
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

/* ================================ 纯内存 ZIP 打包器（收归 src/zip.ts） ================================ */

export const UTF8_ENC = new TextEncoder()

export interface ZipInputEntry {
  name: string
  data: Uint8Array
}

export function defaultCompress(data: Uint8Array): Uint8Array {
  const buf = deflateRawSync(data)
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)
}

const DETERMINISTIC_ZIP_MTIME = new Date(2024, 0, 1, 0, 0, 0)

export function packZip(
  entries: readonly ZipInputEntry[],
  compress: (data: Uint8Array) => Uint8Array = defaultCompress,
): Uint8Array {
  const buf = buildZip(entries, { compress, defaultMtime: DETERMINISTIC_ZIP_MTIME })
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)
}

/* ================================ XML 片段构建 ================================ */

export interface RunStyleOpts {
  font?: string
  westFont?: string
  size?: number
  bold?: boolean
  italic?: boolean
  underline?: boolean
  strike?: boolean
  color?: string
  lang?: { val: string; eastAsia: string }
}

function buildRFontsXml(eastAsia: string, westFont: string): string {
  const ea = escXml(eastAsia)
  const w = escXml(westFont)
  return `<w:rFonts w:ascii="${w}" w:hAnsi="${w}" w:eastAsia="${ea}" w:cs="${w}"/>`
}

export function buildRPrXml(opts: RunStyleOpts): string {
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
  if (opts.lang != null) {
    parts.push(`<w:lang w:val="${escXml(opts.lang.val)}" w:eastAsia="${escXml(opts.lang.eastAsia)}"/>`)
  }
  return parts.length > 0 ? `<w:rPr>${parts.join('')}</w:rPr>` : ''
}

export function buildSpacingXml(opts: {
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
