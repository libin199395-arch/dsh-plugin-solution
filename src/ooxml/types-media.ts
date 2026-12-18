/**
 * OOXML 排版规格契约、物理单位换算、PNG/JPEG/SVG 图像尺寸解析、行内富文本词法与 ZIP 打包器（docout 层）。
 */
import { deflateRawSync, deflateSync } from 'node:zlib'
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
/** Word 对黑体/宋体（SimHei/SimSun）在 w:lineRule="auto" 下的真实单倍行高比例（与 src/client/cover-render.ts 同源） */
export const COVER_WORD_LH_RATIO = 1.29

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

/* ================================ 图片尺寸解析 ================================ */

/** OOXML `<a:srcRect>` 无损裁边比例（单位：1/100000，范围 0..100000） */
export interface ImageCropRect {
  l: number
  t: number
  r: number
  b: number
}

export interface ImageInfo {
  ext: 'png' | 'jpeg' | 'gif' | 'svg' | 'emf' | 'wmf' | 'bmp'
  contentType: string
  widthPx: number
  heightPx: number
  crop?: ImageCropRect
  /** 仅当 parseImageInfo 已对 widthPx/heightPx 扣减过 crop 时记录未裁切原尺寸，供显式裁切覆写时无损重算 */
  rawWidthPx?: number
  rawHeightPx?: number
}

/** 按最终生效的 effectiveCrop 计算图片用于排版宽高比的像素尺寸（杜绝重复扣减或压扁变形） */
export function resolveCroppedImageDims(
  info: ImageInfo,
  effectiveCrop: ImageCropRect | undefined,
): { widthPx: number; heightPx: number } {
  if (effectiveCrop == null) {
    return {
      widthPx: info.rawWidthPx ?? info.widthPx,
      heightPx: info.rawHeightPx ?? info.heightPx,
    }
  }
  if (info.crop != null && effectiveCrop === info.crop) {
    return { widthPx: info.widthPx, heightPx: info.heightPx }
  }
  const baseW = info.rawWidthPx ?? info.widthPx
  const baseH = info.rawHeightPx ?? info.heightPx
  const effWFrac = (100_000 - effectiveCrop.l - effectiveCrop.r) / 100_000
  const effHFrac = (100_000 - effectiveCrop.t - effectiveCrop.b) / 100_000
  if (effWFrac <= 0 || effHFrac <= 0) return { widthPx: baseW, heightPx: baseH }
  return {
    widthPx: Math.max(1, Math.round(baseW * effWFrac)),
    heightPx: Math.max(1, Math.round(baseH * effHFrac)),
  }
}

/**
 * 纯二进制检测标准 EMF 文件的 `rclFrame` 相对真实绘制边界 `rclBounds` 是否存在显著水平非对称空白，
 * 若命中则返回安全的 OOXML `<a:srcRect>` 无损裁边参数（单位 1/100000，四边各留 1% 呼吸边距）；
 * 对非 EMF、头字段缺失、严重越界（> ±3%）、对称留白或正常填满画布的 EMF 一律返回 `undefined`（零误裁）。
 */
export function computeEmfAsymmetricCrop(bytes: Uint8Array): ImageCropRect | undefined {
  if (
    bytes.length < 88 ||
    bytes[40] !== 0x20 || bytes[41] !== 0x45 || bytes[42] !== 0x4d || bytes[43] !== 0x46
  ) {
    return undefined
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (dv.getUint32(0, true) !== 1) return undefined

  const cbSize = dv.getUint32(4, true)
  const bLeft = dv.getInt32(8, true)
  const bTop = dv.getInt32(12, true)
  const bRight = dv.getInt32(16, true)
  const bBottom = dv.getInt32(20, true)
  const fLeft = dv.getInt32(24, true)
  const fTop = dv.getInt32(28, true)
  const fRight = dv.getInt32(32, true)
  const fBottom = dv.getInt32(36, true)
  const devCx = dv.getInt32(72, true)
  const devCy = dv.getInt32(76, true)
  const mmCx = dv.getInt32(80, true)
  const mmCy = dv.getInt32(84, true)

  const frameW = fRight - fLeft
  const frameH = fBottom - fTop
  const boundsW = bRight - bLeft
  const boundsH = bBottom - bTop
  if (frameW <= 0 || frameH <= 0 || boundsW <= 0 || boundsH <= 0) return undefined
  if (devCx <= 0 || devCy <= 0) return undefined

  // 优先读取 EMF v2+ 的 szlMicrometers（偏移 100..107，微米）降低整数毫米舍入误差，否则回退 szlMillimeters
  let scaleX = 0
  let scaleY = 0
  if (bytes.length >= 108 && cbSize >= 108) {
    const umCx = dv.getInt32(100, true)
    const umCy = dv.getInt32(104, true)
    if (umCx > 0 && umCy > 0) {
      scaleX = (umCx / 10) / devCx
      scaleY = (umCy / 10) / devCy
    }
  }
  if (scaleX <= 0 || scaleY <= 0) {
    if (mmCx <= 0 || mmCy <= 0) return undefined
    scaleX = (mmCx * 100) / devCx
    scaleY = (mmCy * 100) / devCy
  }

  const bLeftMm100 = bLeft * scaleX
  const bRightMm100 = bRight * scaleX
  const bTopMm100 = bTop * scaleY
  const bBottomMm100 = bBottom * scaleY

  if (bRightMm100 <= bLeftMm100 || bBottomMm100 <= bTopMm100) return undefined
  // 允许 ±3% 整数毫米舍入与 rclBounds 闭区间 +1px 误差，严重越界则判定异常坐标系放弃裁切
  const tolX = frameW * 0.03
  const tolY = frameH * 0.03
  if (
    bLeftMm100 < fLeft - tolX ||
    bRightMm100 > fRight + tolX ||
    bTopMm100 < fTop - tolY ||
    bBottomMm100 > fBottom + tolY
  ) {
    return undefined
  }

  const clampedLeft = Math.max(fLeft, Math.min(fRight, bLeftMm100))
  const clampedRight = Math.max(fLeft, Math.min(fRight, bRightMm100))
  const clampedTop = Math.max(fTop, Math.min(fBottom, bTopMm100))
  const clampedBottom = Math.max(fTop, Math.min(fBottom, bBottomMm100))
  if (clampedRight <= clampedLeft || clampedBottom <= clampedTop) return undefined

  const leftMarginRatio = (clampedLeft - fLeft) / frameW
  const rightMarginRatio = (fRight - clampedRight) / frameW
  const topMarginRatio = (clampedTop - fTop) / frameH
  const bottomMarginRatio = (fBottom - clampedBottom) / frameH

  if (
    leftMarginRatio + rightMarginRatio >= 0.95 ||
    topMarginRatio + bottomMarginRatio >= 0.95
  ) {
    return undefined
  }
  if (
    Math.abs(leftMarginRatio - rightMarginRatio) < 0.08 ||
    Math.max(leftMarginRatio, rightMarginRatio) < 0.12
  ) {
    return undefined
  }

  const l = Math.round(Math.max(0, leftMarginRatio - 0.01) * 100_000)
  const t = Math.round(Math.max(0, topMarginRatio - 0.01) * 100_000)
  const r = Math.round(Math.max(0, rightMarginRatio - 0.01) * 100_000)
  const b = Math.round(Math.max(0, bottomMarginRatio - 0.01) * 100_000)

  if (l + r >= 95_000 || t + b >= 95_000) return undefined
  if (l <= 0 && t <= 0 && r <= 0 && b <= 0) return undefined
  return { l, t, r, b }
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
      const rawWidthPx = widthPx
      const rawHeightPx = heightPx
      const crop = computeEmfAsymmetricCrop(bytes)
      if (crop != null) {
        const effWFrac = (100_000 - crop.l - crop.r) / 100_000
        const effHFrac = (100_000 - crop.t - crop.b) / 100_000
        if (effWFrac > 0 && effHFrac > 0) {
          widthPx = Math.max(1, Math.round(rawWidthPx * effWFrac))
          heightPx = Math.max(1, Math.round(rawHeightPx * effHFrac))
        }
      }
      return {
        ext: 'emf',
        contentType: 'image/x-emf',
        widthPx,
        heightPx,
        ...(crop != null ? { crop, rawWidthPx, rawHeightPx } : {}),
      }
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

export const UTF8_ENC = new TextEncoder()

export interface ZipInputEntry {
  name: string
  data: Uint8Array
}

export function defaultCompress(data: Uint8Array): Uint8Array {
  const buf = deflateRawSync(data)
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)
}

export function packZip(entries: ZipInputEntry[], compress: (data: Uint8Array) => Uint8Array): Uint8Array {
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
