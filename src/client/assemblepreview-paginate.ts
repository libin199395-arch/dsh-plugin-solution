/**
 * 合稿全文预览纯逻辑、A4 分页引擎与富文本/仿真表格/目录树渲染辅助（从 src/client/assemblepreview.ts 纯搬运）。
 */
import { createElement as h } from 'react'
import { contentMediaUrl } from './mdview.js'
import { computeTableWidthPct } from './mdtable.js'
import type { ProjectCommentView } from './comments-shared.js'
import { stripInlineFormatMd } from './blockparse.js'
import {
  createFastYieldTurn,
  estimateParaLines,
  layoutParaLines,
  measureAndSplitParaDom,
  measureHeadingDom,
  measureParaHeightDom,
  measureTableRowsDom,
  preMeasureParaAndHeadingHeightsDom,
  preMeasureTablesDom,
  splitOversizedTableRow,
  type HeadingBatchTask,
  type ParaBatchTask,
  type ParaMeasureOpts,
  type TableRowMeasureInput,
} from './doc-layout-measure.js'
import {
  colWidthsCmToPcts,
  COMPACT_TABLE_CELL_MAR_PT,
  computeAutoTableColWidthsCm,
  normalizeDocOrientation,
  normalizeDocPaperSize,
  resolveDocImageDisplayPx,
  resolvePaperImageCssCapPx,
  resolvePaperSizeCm,
  resolvePaperSizePx,
  STANDARD_TABLE_CELL_MAR_PT,
  TABLE_ROW_CANT_SPLIT_MAX_LINES,
  TABLE_ROW_SPLIT_MIN_LINES,
  tableCellPaddingCss,
  visualTableTextWeight,
  wordAutoLineHeightCss,
  wordAutoLineHeightValue,
  type DocPageOrientation,
  type DocPaperSize,
} from '../doc-metrics.js'
import { cssFontFamily, headingPrefixOf, renderInlineRich, resolveFormatImageStyle, tableBorderStylesOf, cellBorderStylesOf } from './doc-render.js'
import { matchStandalonePageRule } from '../imagepagerule.js'
import type { DocFormatRecord } from '../formatlib.js'
import type { TableStylePreset } from '../ooxml.js'
import {
  splitCoverPages,
  type CoverPageMargins, type CoverPreviewCellLite, type CoverPreviewLineLite,
} from './cover-render.js'
import type {
  CoverLineSpec,
  DocHeadingStyle,
  DocPreviewAiPlaceholderBlock,
  DocPreviewBlock,
  DocPreviewNodeState,
  DocPreviewSpec,
  DocPreviewTocItem,
  DocStyle,
} from '../docgen.js'
import { contrastTextColorForBg, type TableCellSpec, type TableColAlign } from '../tablemerge.js'

export const A4_W = 794
export const A4_H = 1123
export const CM_PX = 37.795
export const PT_PX = 96 / 72
export const PREVIEW_IMG_CSS_MAX_H_PORTRAIT = 760
export const PREVIEW_IMG_CSS_MAX_H_LANDSCAPE = 520

/**
 * 统一解析普通正文预览图的显示上限与对齐样式（分页器与渲染器唯一真源，杜绝渲染高度反超估算高度）。
 */
export function resolvePreviewImageMaxHeightPx(
  imgCfg: DocFormatRecord['image'] | null | undefined,
  landscape: boolean,
  paperSize: DocPaperSize = 'A4',
): {
  widthPct: number
  effMaxH: number
  align: 'left' | 'center' | 'right'
  imgStyle: Record<string, string | number>
} {
  const effPaperSize = normalizeDocPaperSize(paperSize)
  const imgFmt = resolveFormatImageStyle(imgCfg, { landscape, paperSize: effPaperSize })
  const cssMaxH = resolvePaperImageCssCapPx(effPaperSize, landscape ? 'landscape' : 'portrait')
  const effMaxH = Math.min(imgFmt.maxHeightPx, cssMaxH)
  return {
    widthPct: imgFmt.widthPct,
    effMaxH,
    align: imgFmt.align,
    imgStyle: {
      ...imgFmt.imgStyle,
      maxHeight: String(effMaxH) + 'px',
    },
  }
}

/**
 * 精确估算合稿全文预览中普通图片块（与 Word `resolveImageSizeCm` 100% 同源数学模型 + `.sw-ap-fig` 紧凑 `6px 0` 外边距 + 图注）占用高度（px）。
 * 优先使用浏览器运行时自然尺寸 `measuredDims` -> 块自带 `widthPx/heightPx` -> `svgText` `viewBox` -> 横版兜底比 `0.62`。
 */
export interface PreviewCaptionStyleMetrics {
  font: string
  westFont?: string
  fontFamily: string
  sizePt: number
  bold: boolean
  align: 'left' | 'center' | 'right'
  spaceBeforePt: number
  spaceAfterPt: number
  lineSpacing: number
  lineHeightCss: string
  lineHeightPx: number
}

export interface PreviewCaptionMetrics {
  imgBeforePt: number
  imgAfterPt: number
  tblAfterPt: number
  figureCaption: PreviewCaptionStyleMetrics
  tableCaption: PreviewCaptionStyleMetrics
}

/**
 * 图块/图注（FigureCaption）与表块/表注（TableCaption）段距与排版样式单一真源：
 * 与后端 OOXML `document-builder.ts`（图前 6pt / 图后 3pt / 表后 10pt 空段）及 `styles-parts.ts`
 * （FigureCaption 缺省 before=4pt / after=8pt / line=1.0；TableCaption 缺省 before=8pt / after=4pt / line=1.0）1:1 同源对齐。
 */
export function resolvePreviewCaptionMetrics(
  spec: DocPreviewSpec,
  format?: DocFormatRecord | null,
): PreviewCaptionMetrics {
  const useFmt = spec.isTemplateShell !== true && format != null
  const effBody = effectiveBodyStyleOf(spec.styles.body, useFmt ? format : null)
  const bodyWest = effBody.westFont
  const specCap = spec.styles.caption
  const specFigCap = spec.styles.figureCaption
  const specTblCap = spec.styles.tableCaption
  const fmtFigCap = useFmt ? format.figureCaption : undefined
  const fmtTblCap = useFmt ? format.tableCaption : undefined

  const normAlign = (raw?: string): 'left' | 'center' | 'right' => {
    if (raw === 'left' || raw === 'right' || raw === 'center') return raw
    return 'center'
  }

  const buildCap = (
    fmtCap: DocFormatRecord['figureCaption'] | undefined,
    specSpecific: DocPreviewSpec['styles']['figureCaption'] | undefined,
    defaultBeforePt: number,
    defaultAfterPt: number,
  ): PreviewCaptionStyleMetrics => {
    const font = fmtCap?.font ?? specSpecific?.font ?? specCap?.font ?? '黑体'
    const westFont = fmtCap?.westFont ?? specSpecific?.westFont ?? specCap?.westFont ?? bodyWest
    const sizePt = fmtCap?.size ?? specSpecific?.size ?? specCap?.size ?? 10.5
    const bold = fmtCap?.bold ?? specSpecific?.bold ?? specCap?.bold ?? false
    const align = normAlign(fmtCap?.align ?? specSpecific?.align ?? specCap?.align)
    const spaceBeforePt = fmtCap?.spaceBefore ?? specSpecific?.spaceBefore ?? specSpecific?.before ?? specCap?.spaceBefore ?? specCap?.before ?? defaultBeforePt
    const spaceAfterPt = fmtCap?.spaceAfter ?? specSpecific?.spaceAfter ?? specSpecific?.after ?? specCap?.spaceAfter ?? specCap?.after ?? defaultAfterPt
    const lineSpacing = fmtCap?.lineSpacing ?? specSpecific?.lineSpacing ?? specSpecific?.line ?? specCap?.lineSpacing ?? specCap?.line ?? 1.0
    return {
      font,
      ...(westFont != null ? { westFont } : {}),
      fontFamily: cssFontFamily(font, westFont),
      sizePt,
      bold,
      align,
      spaceBeforePt,
      spaceAfterPt,
      lineSpacing,
      lineHeightCss: wordAutoLineHeightCss(lineSpacing, font),
      lineHeightPx: sizePt * PT_PX * wordAutoLineHeightValue(lineSpacing, font),
    }
  }

  return {
    imgBeforePt: 6,
    imgAfterPt: 3,
    tblAfterPt: 10,
    figureCaption: buildCap(fmtFigCap, specFigCap, 4, 8),
    tableCaption: buildCap(fmtTblCap, specTblCap, 8, 4),
  }
}

export function estimatePreviewImageBlockHeight(
  item: {
    width?: number
    widthPx?: number
    heightPx?: number
    svgText?: string
    rotate?: 0 | 90 | 180 | 270
    captionLabel?: string
  },
  opts: {
    contentW: number
    contentH: number
    landscape: boolean
    paperSize?: DocPaperSize
    formatImage?: DocFormatRecord['image'] | null
    measuredDims?: { widthPx: number; heightPx: number } | null
    isPageTop?: boolean
    imgBeforePt?: number
    imgAfterPt?: number
    captionFontSizePt?: number
    captionFontFamily?: string
    captionLineSpacing?: number
    captionSpaceBeforePt?: number
    captionSpaceAfterPt?: number
  },
): number {
  const { contentW, contentH, landscape, paperSize, formatImage, measuredDims, isPageTop } = opts
  const { widthPct, effMaxH } = resolvePreviewImageMaxHeightPx(formatImage, landscape, paperSize ?? 'A4')
  const display = resolveDocImageDisplayPx({
    contentW,
    effMaxH,
    widthPct,
    itemWidthCm: item.width,
    widthPx: item.widthPx,
    heightPx: item.heightPx,
    measuredDims,
    svgText: item.svgText,
    rotate: item.rotate,
  })
  const imgBeforePx = isPageTop === true ? 0 : (opts.imgBeforePt ?? 6) * PT_PX
  const imgAfterPx = (opts.imgAfterPt ?? 3) * PT_PX
  const capText = (item.captionLabel ?? '').trim()
  if (capText !== '') {
    const capPt = opts.captionFontSizePt ?? 10.5
    const capFontPx = capPt * PT_PX
    const capLineMult = wordAutoLineHeightValue(opts.captionLineSpacing ?? 1.0)
    const capLines = Math.max(
      1,
      estimateParaLines(
        capText,
        Math.max(120, contentW),
        capFontPx,
        0,
        opts.captionFontFamily != null ? { fontFamily: opts.captionFontFamily, fontSizePt: capPt } : undefined,
      ),
    )
    const capTextH = Math.ceil(capLines * capFontPx * capLineMult)
    const capBeforePx = (opts.captionSpaceBeforePt ?? 4) * PT_PX
    const capAfterPx = (opts.captionSpaceAfterPt ?? 8) * PT_PX
    const total = Math.ceil(imgBeforePx + display.heightPx + imgAfterPx + capBeforePx + capTextH + capAfterPx)
    return Math.min(contentH, total)
  }
  const total = Math.ceil(imgBeforePx + display.heightPx + imgAfterPx)
  return Math.min(contentH, total)
}

/**
 * 合稿全文预览里的标题前缀：优先按「当前生效格式」的编号预设渲染，
 * 与服务端给的 `headingNum`（纯计数器串，如 `1.1`）组合出 Word 里的真实编号样式。
 * 取不到格式 / headingNum 不是纯数字时，退回原样计数器（保证老版本服务端也能看）。
 */
export function headingPrefixFor(docFormat: DocFormatRecord | null, level: number, headingNum: string | null | undefined): string {
  const raw = (headingNum ?? '').trim()
  if (raw === '') return ''
  if (docFormat == null) return raw + ' '
  const counters = raw.split('.').map((x) => Number(x))
  if (!counters.every((n) => Number.isFinite(n) && n > 0)) return raw + ' '
  const prefix = headingPrefixOf(docFormat.headingNumbering, level, counters)
  return prefix === '' ? raw + ' ' : prefix
}

export function splitCoverPreviewPages(
  lines: CoverPreviewLineLite[],
  initialOrientation: DocPageOrientation = 'portrait',
): Array<{ lines: CoverPreviewLineLite[]; orientation: DocPageOrientation; paperSize?: DocPaperSize; margins?: CoverPageMargins }> {
  return splitCoverPages(lines, initialOrientation).filter((p) => p.lines.length > 0)
}

export function fallbackCoverLinesFromSpec(specLines: CoverLineSpec[], dir: string): CoverPreviewLineLite[] {
  const out: CoverPreviewLineLite[] = []
  for (const ln of specLines) {
    if (ln.pageBreakBefore === true) {
      out.push({
        kind: 'pagebreak',
        orientation: ln.orientation,
        ...(ln.paperSize != null ? { paperSize: ln.paperSize } : {}),
        ...(ln.margins != null ? { margins: ln.margins } : {}),
      })
    }
    if ((ln.orientation != null || ln.paperSize != null || ln.margins != null) && ln.pageBreakBefore !== true && ln.blank !== true && ln.image == null && ln.table == null && ln.text === '') {
      out.push({
        kind: ln.margins != null && ln.orientation == null && ln.paperSize == null ? 'section' : 'orientation',
        ...(ln.orientation != null ? { orientation: ln.orientation } : {}),
        ...(ln.paperSize != null ? { paperSize: ln.paperSize } : {}),
        ...(ln.margins != null ? { margins: ln.margins } : {}),
      })
      continue
    }
    if (ln.blank === true) {
      out.push({
        kind: 'blank',
        font: ln.font,
        westFont: ln.westFont,
        size: ln.size,
        spaceBefore: ln.spaceBefore,
        spaceAfter: ln.spaceAfter,
        lineSpacing: ln.lineSpacing,
      })
      continue
    }
    if (ln.image != null && ln.image !== '') {
      const roleVal = (ln as { role?: 'body' | 'header' | 'footer' | 'background'; imageRole?: 'body' | 'header' | 'footer' | 'background' }).role
        ?? (ln as { imageRole?: 'body' | 'header' | 'footer' | 'background' }).imageRole
      out.push({
        kind: 'image',
        image: ln.image,
        imageUrl: contentMediaUrl(dir, ln.image),
        role: roleVal,
        width: ln.width,
        align: ln.align,
        ...(ln.rotate != null && ln.rotate !== 0 ? { rotate: ln.rotate } : {}),
      })
      continue
    }
    if (ln.table != null) {
      out.push({
        kind: 'table',
        rows: ln.table.rows,
        cells: ln.table.cells as CoverPreviewCellLite[][] | undefined,
        colAligns: ln.table.colAligns,
        colWidths: ln.table.colWidths,
        rowHeights: ln.table.rowHeights?.map((rh) => rh ?? null),
        borderless: ln.table.borderless,
        tableStyle: ln.table.style,
        fontSize: ln.table.fontSize,
      })
      continue
    }
    if (ln.level != null) {
      out.push({
        kind: 'heading',
        level: ln.level,
        text: ln.text,
        font: ln.font,
        westFont: ln.westFont,
        size: ln.size,
        bold: ln.bold,
        italic: ln.italic,
        color: ln.color,
        align: ln.align,
        spaceBefore: ln.spaceBefore,
        spaceAfter: ln.spaceAfter,
        lineSpacing: ln.lineSpacing,
      })
      continue
    }
    if (ln.captionKind === 'figureCaption' || ln.captionKind === 'tableCaption') {
      out.push({
        kind: ln.captionKind,
        text: ln.text,
        font: ln.font,
        westFont: ln.westFont,
        size: ln.size,
        bold: ln.bold,
        italic: ln.italic,
        color: ln.color,
        align: ln.align,
        spaceBefore: ln.spaceBefore,
        spaceAfter: ln.spaceAfter,
        lineSpacing: ln.lineSpacing,
      })
      continue
    }
    out.push({
      kind: 'text',
      text: ln.text,
      font: ln.font,
      westFont: ln.westFont,
      size: ln.size,
      bold: ln.bold,
      italic: ln.italic,
      color: ln.color,
      align: ln.align,
      spaceBefore: ln.spaceBefore,
      spaceAfter: ln.spaceAfter,
      lineSpacing: ln.lineSpacing,
      ...(ln.firstLineIndent != null ? { firstLineIndent: ln.firstLineIndent } : {}),
    })
  }
  return out
}

export type PreviewLayoutMode = 'single' | 'multi'

export type TableSliceBlock = {
  kind: 'table'
  rows: string[][]
  cells?: TableCellSpec[][]
  colAligns?: TableColAlign[]
  /** 显式列宽（cm）与最小行高（pt） */
  colWidths?: number[]
  rowHeights?: Array<number | null>
  /** 表级显式字号（pt） */
  fontSize?: number
  /** 表级显式框线样式 */
  style?: TableStylePreset
  /** 估算列宽百分比（与 <colgroup> 1:1 同步，消除估算与渲染列宽偏差） */
  colWidthPcts?: string[]
  header?: boolean
  caption?: string
  captionLabel?: string
  continued?: boolean
  sourceNodeId?: string
  sourceTitle?: string
  sourceBlockIdx?: number
  captionSourceBlockIdx?: number
  /** 跨页续表切片的数据行起始下标（0 表示首片或未拆页；>=1 表示该续片第 1 条数据行对应原表第 sliceRowOffset 行） */
  sliceRowOffset?: number
}

export interface EffectiveTableStyleDefaults {
  tblSizePt: number
  tblPreset: TableStylePreset
  tblLineMult: number
  tblFont?: string
  tblLinePt?: number
  tblLineRule?: 'auto' | 'exact' | 'atLeast'
}

export interface EffectiveTableStyleSpec {
  fontSizePt: number
  fontPx: number
  preset: TableStylePreset
  isCompact: boolean
  linePx: number
  cantSplitMaxH: number
  minSplitRowH: number
}

/** 按单表覆写优先（tbl.fontSize / tbl.style）与文档默认表样式计算该表的生效字号、框线与跨页拆行阈值 */
export function resolveEffectiveTableStyleSpec(
  tbl: { fontSize?: number; style?: TableStylePreset } | null | undefined,
  defaults: EffectiveTableStyleDefaults,
): EffectiveTableStyleSpec {
  const rawSize = tbl?.fontSize
  const fontSizePt = rawSize != null && Number.isFinite(rawSize) && rawSize > 0
    ? rawSize
    : defaults.tblSizePt
  const fontPx = fontSizePt * PT_PX
  const preset: TableStylePreset = tbl?.style ?? defaults.tblPreset
  const isCompact = preset === 'borderless'
  const mar = isCompact ? COMPACT_TABLE_CELL_MAR_PT : STANDARD_TABLE_CELL_MAR_PT
  const vertPadPx = (mar.top + mar.bottom) * PT_PX + (isCompact ? 0 : 1)
  const isFixedLine = defaults.tblLinePt != null
    && Number.isFinite(defaults.tblLinePt)
    && defaults.tblLinePt > 0
    && (defaults.tblLineRule === 'exact' || defaults.tblLineRule === 'atLeast' || defaults.tblLineRule == null)
  const linePx = isFixedLine
    ? defaults.tblLinePt! * PT_PX
    : fontPx * wordAutoLineHeightValue(defaults.tblLineMult, defaults.tblFont)
  const cantSplitMaxH = Math.ceil(TABLE_ROW_CANT_SPLIT_MAX_LINES * linePx + vertPadPx)
  const minSplitRowH = Math.ceil(TABLE_ROW_SPLIT_MIN_LINES * linePx + vertPadPx)
  return {
    fontSizePt,
    fontPx,
    preset,
    isCompact,
    linePx,
    cantSplitMaxH,
    minSplitRowH,
  }
}

export type BodyRenderItem =
  | (Extract<DocPreviewBlock, { kind: 'heading' }> & { isNodeHeading?: boolean })
  | (Extract<DocPreviewBlock, { kind: 'para' }> & { continued?: boolean; splitBottom?: boolean; paraCharOffset?: number })
  | (Extract<DocPreviewBlock, { kind: 'image' }> & { captionLabel?: string; captionSourceBlockIdx?: number })
  | TableSliceBlock
  | DocPreviewAiPlaceholderBlock
  | { kind: 'pagebreak'; sourceNodeId?: string; sourceTitle?: string; sourceBlockIdx?: number }
  | { kind: 'orientation'; orientation: 'portrait' | 'landscape'; paperSize?: DocPaperSize; sourceNodeId?: string; sourceTitle?: string; sourceBlockIdx?: number }
  | { kind: 'emptyHint'; sourceNodeId: string; sourceTitle?: string }

export interface CoverPage {
  kind: 'cover'
  pageNum: number
  paperSize?: DocPaperSize
  orientation: DocPageOrientation
  margins?: CoverPageMargins
  lines: CoverPreviewLineLite[]
}

export interface TocEntry {
  id: string
  level: number
  title: string
  headingNum: string
  pageNum: number
  targetPage?: number
}

export interface TocPage {
  kind: 'toc'
  tocKind?: 'main' | 'lof' | 'lot'
  pageNum: number
  paperSize?: DocPaperSize
  orientation?: DocPageOrientation
  /** 目录节内从 0 起的页序号（跨目录/图目录/表目录连续编号） */
  tocSecIdx: number
  title: string
  entries: TocEntry[]
  isFirst: boolean
}

export interface BodyPage {
  kind: 'body'
  pageNum: number
  bodyPageNum: number
  paperSize?: DocPaperSize
  orientation?: DocPageOrientation
  standaloneImage?: boolean
  standaloneTable?: boolean
  /** 仅当该页由同节自然流式软换页产生且首块非 pageBreakBefore 标题时为 true（真 Word 仅此时折叠页顶首块段前距） */
  softFlowTop?: boolean
  breakKind?: 'pagebreak' | 'orientation' | 'auto-chapter' | 'flow'
  breakNodeId?: string
  breakDirectiveOrdinal?: number
  items: BodyRenderItem[]
}

export type SimPage = CoverPage | TocPage | BodyPage

export interface BodyLineMetrics {
  fontSizePt: number
  fontSizePx: number
  lineHeightCss: string
  lineHeightPx: number
  beforePt: number
  afterPt: number
  beforePx: number
  afterPx: number
  firstIndentChars: number
}

/**
 * 统一正文行距与段距换算口径（渲染 .sw-ap-p 与分页估算共用，100% 一致）：
 *  - 固定行距（linePt，来自母版 w:lineRule="exact"|"atLeast"）：直接使用 `<N>pt`；
 *  - 倍行距（auto）：复用封面同款 Word 宋体/黑体在 snapToGrid=0 下的单倍行高系数 1.25（line * 1.25）；
 *  - 段前/段后距（before/after pt）：同步换算为 px 与 CSS pt。
 */
export function resolveBodyLineMetrics(body: DocStyle): BodyLineMetrics {
  const fontSizePt = body.size ?? 12
  const fontSizePx = fontSizePt * PT_PX
  const isFixed = body.linePt != null && Number.isFinite(body.linePt) && body.linePt > 0
    && (body.lineRule === 'exact' || body.lineRule === 'atLeast' || body.lineRule == null)
  const lineMult = body.line ?? 1.5
  const cssMult = wordAutoLineHeightValue(lineMult, body.font)
  const lineHeightCss = wordAutoLineHeightCss(lineMult, {
    font: body.font,
    linePt: body.linePt,
    lineRule: body.lineRule,
  })
  const lineHeightPx = isFixed ? (body.linePt! * PT_PX) : (fontSizePx * cssMult)
  const beforePt = body.before != null && Number.isFinite(body.before) ? Math.max(0, body.before) : 0
  const afterPt = body.after != null && Number.isFinite(body.after) ? Math.max(0, body.after) : 0
  const beforePx = beforePt * PT_PX
  const afterPx = afterPt * PT_PX
  const firstIndentChars = body.firstLineIndent != null && Number.isFinite(body.firstLineIndent)
    ? Math.max(0, body.firstLineIndent)
    : 0
  return {
    fontSizePt, fontSizePx, lineHeightCss, lineHeightPx,
    beforePt, afterPt, beforePx, afterPx, firstIndentChars,
  }
}

/** 合并生效格式的正文配置作为唯一真源（优先读取 docFormat.body，不以硬编码覆盖 0） */
export function effectiveBodyStyleOf(specBody: DocStyle, docFormat: DocFormatRecord | null | undefined): DocStyle {
  if (docFormat == null) return specBody
  const fmtLineRule = docFormat.body.lineRule ?? docFormat.body.lineSpacingRule
  const fmtLinePt = docFormat.body.linePt
    ?? (fmtLineRule === 'exact' && docFormat.body.lineSpacing != null && docFormat.body.lineSpacing > 0
      ? docFormat.body.lineSpacing
      : undefined)
  const hasSpecLinePt = specBody.linePt != null && specBody.linePt > 0
  return {
    ...specBody,
    font: docFormat.body.font,
    westFont: docFormat.body.westFont,
    size: docFormat.body.size,
    ...(!hasSpecLinePt
      ? (fmtLinePt != null
        ? { linePt: fmtLinePt, lineRule: fmtLineRule ?? 'exact' }
        : { line: docFormat.body.lineSpacing ?? specBody.line, ...(fmtLineRule != null ? { lineRule: fmtLineRule } : {}) })
      : {}),
    before: docFormat.body.spaceBefore ?? specBody.before ?? 0,
    after: docFormat.body.spaceAfter ?? specBody.after ?? 0,
    align: docFormat.body.align === 'both' ? 'justify' : (docFormat.body.align ?? specBody.align),
    firstLineIndent: docFormat.body.firstLineIndent ?? 0,
  }
}

/** 估算段落高度（px），对齐 `.sw-a4-paper` 阻断 margin 折叠后的真 Word `spaceAfter + spaceBefore` 段距累加口径 */
export function estimateParaHeight(
  text: string,
  contentW: number,
  metrics: BodyLineMetrics,
  firstIndentChars = metrics.firstIndentChars,
  continued = false,
  splitBottom = false,
  measureOpts?: ParaMeasureOpts,
): number {
  const totalLines = estimateParaLines(text, contentW, metrics.fontSizePx, firstIndentChars, measureOpts)
  const topPx = continued ? 0 : metrics.beforePx
  const botPx = splitBottom ? 0 : metrics.afterPx
  return Math.ceil(totalLines * metrics.lineHeightPx + topPx + botPx)
}

/** 统一正文页边距真源：非套壳母版优先读取实时 format.page.margins，其次 spec.page.margins，缺省严格对齐 OOXML DEFAULT_MARGINS（2.54 / 2.54 / 3.17 / 3.17 cm） */
export function resolveBodyMargins(
  spec: DocPreviewSpec,
  format?: DocFormatRecord | null,
): {
  topCm: number
  botCm: number
  leftCm: number
  rightCm: number
  mTop: number
  mBot: number
  mLeft: number
  mRight: number
} {
  const fmtMargins = spec.isTemplateShell !== true ? format?.page?.margins : undefined
  const specMargins = spec.page?.margins
  const topCm = fmtMargins?.top ?? specMargins?.top ?? 2.54
  const botCm = fmtMargins?.bottom ?? specMargins?.bottom ?? 2.54
  const leftCm = fmtMargins?.left ?? specMargins?.left ?? 3.17
  const rightCm = fmtMargins?.right ?? specMargins?.right ?? 3.17
  return {
    topCm,
    botCm,
    leftCm,
    rightCm,
    mTop: Math.round(topCm * CM_PX),
    mBot: Math.round(botCm * CM_PX),
    mLeft: Math.round(leftCm * CM_PX),
    mRight: Math.round(rightCm * CM_PX),
  }
}

export function visualTextWeight(raw: string): number {
  return visualTableTextWeight(raw)
}

/** 与后端 Word OOXML 共用 `computeAutoTableColWidthsCm` 同源列宽算法并换算为预览 px（支持 cells 与显式 colWidthsCm） */
export function estimateTableColWidths(
  rows: string[][],
  contentW: number,
  fontSizePx: number,
  opts?: { cells?: TableCellSpec[][]; explicitColWidthsCm?: number[]; compact?: boolean },
): number[] {
  const colCount = Math.max(
    1,
    opts?.cells?.reduce((m, r) => Math.max(m, r.length), 0) ?? 0,
    rows.reduce((m, r) => Math.max(m, r.length), 0),
  )
  if (opts?.explicitColWidthsCm != null && opts.explicitColWidthsCm.length >= colCount) {
    const raw = opts.explicitColWidthsCm.slice(0, colCount).map((w) => Math.max(0.5, Number(w) || 0.5))
    const sumCm = raw.reduce((a, b) => a + b, 0)
    if (sumCm > 0) {
      const effW = Math.min(contentW, sumCm * CM_PX)
      return raw.map((w) => (w / sumCm) * effW)
    }
  }
  const contentWidthCm = Math.max(4, contentW / CM_PX)
  const fontSizePt = fontSizePx > 0 ? fontSizePx / PT_PX : 10.5
  const widthsCm = computeAutoTableColWidthsCm(rows, contentWidthCm, {
    cells: opts?.cells,
    colCount,
    fontSizePt,
    compact: opts?.compact,
  })
  return widthsCm.map((cm) => cm * CM_PX)
}

export function toColWidthPcts(colW: number[]): string[] {
  return colWidthsCmToPcts(colW)
}

/** 估算表格单行高度（px），按同源列宽、统一单元格边距（3pt 5.4pt）与 `layoutParaLines` 精确折行计算 */
export function estimateTableRowHeight(
  row: string[],
  colWidths: number[],
  fontSizePx: number,
  cells?: TableCellSpec[][],
  rowIdx?: number,
  lineMult = 1.15,
): number {
  const cols = Math.max(1, colWidths.length)
  const cellRow = cells != null && rowIdx != null ? cells[rowIdx] : undefined
  const horizPadPx = (STANDARD_TABLE_CELL_MAR_PT.left + STANDARD_TABLE_CELL_MAR_PT.right) * PT_PX
  const vertPadPx = (STANDARD_TABLE_CELL_MAR_PT.top + STANDARD_TABLE_CELL_MAR_PT.bottom) * PT_PX + 1
  const baseFontPt = fontSizePx > 0 ? fontSizePx / PT_PX : 10.5
  const effLineMult = wordAutoLineHeightValue(lineMult)
  let maxRowContentH = fontSizePx * effLineMult
  for (let ci = 0; ci < cols; ci += 1) {
    const specCell = cellRow?.[ci]
    if (specCell?.merged === true || specCell?.vmerge === 'continue') continue
    const span = Math.max(1, Number(specCell?.colspan) || 1)
    let spanW = 0
    for (let k = 0; k < span && ci + k < cols; k += 1) spanW += colWidths[ci + k]
    const innerW = Math.max(18, spanW - horizPadPx)
    const cellFontPt = specCell?.fontSize != null && Number.isFinite(specCell.fontSize) && specCell.fontSize > 0
      ? specCell.fontSize
      : baseFontPt
    const cellFontPx = cellFontPt * PT_PX
    const rawTxt = String(specCell?.text ?? row[ci] ?? '')
    let lines = rawTxt === ''
      ? 1
      : layoutParaLines(rawTxt, innerW, cellFontPx, 0, { fontSizePt: cellFontPt }).length
    if (specCell?.vmerge === 'restart' && cells != null && rowIdx != null) {
      let rowSpan = 1
      while (cells[rowIdx + rowSpan]?.[ci]?.vmerge === 'continue') rowSpan += 1
      if (rowSpan > 1) lines = Math.max(1, Math.ceil(lines / rowSpan))
    }
    const contentH = lines * (cellFontPx * effLineMult)
    if (contentH > maxRowContentH) maxRowContentH = contentH
  }
  return Math.ceil(maxRowContentH + vertPadPx)
}

/** 切分跨页表格时修正续页首行的纵向合并标记（把孤立 continue 提升为 restart） */
export function sliceTableCells(
  cells: TableCellSpec[][] | undefined,
  rows: string[][],
  startIdx: number,
  endIdx: number,
): { rows: string[][]; cells?: TableCellSpec[][] } {
  const headRow = rows[0] ?? []
  const slicedRows = [headRow, ...rows.slice(startIdx, endIdx)]
  if (cells == null || cells.length === 0) return { rows: slicedRows }
  const headCells = cells[0].map((c) => ({ ...c }))
  const bodyCells = cells.slice(startIdx, endIdx).map((r) => r.map((c) => ({ ...c })))
  // 若续页第一条数据行存在 vmerge === 'continue'，向上溯源找到最近 restart 的文字并提升为 restart
  if (bodyCells.length > 0 && startIdx > 1) {
    const first = bodyCells[0]
    for (let c = 0; c < first.length; c += 1) {
      if (first[c]?.vmerge === 'continue') {
        let topText = ''
        for (let r = startIdx - 1; r >= 1; r -= 1) {
          const prev = cells[r]?.[c]
          if (prev != null && prev.vmerge !== 'continue' && prev.text !== '') {
            topText = prev.text
            break
          }
        }
        first[c] = { ...first[c], vmerge: 'restart', text: topText }
      }
    }
  }
  return { rows: slicedRows, cells: [headCells, ...bodyCells] }
}

/**
 * 根据鼠标点击视口坐标计算目标静态文本容器内的精确字符偏移（切换为 contentEditable 前同步调用）。
 * 兼容 Chromium/WebKit `caretRangeFromPoint` 与 Firefox `caretPositionFromPoint`。
 */
export function computeCaretOffsetFromPoint(containerEl: HTMLElement, clientX: number, clientY: number): number | null {
  if (typeof document === 'undefined') return null
  try {
    let range: Range | null = null
    const docAny = document as Document & {
      caretRangeFromPoint?: (x: number, y: number) => Range | null
      caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null
    }
    if (typeof docAny.caretRangeFromPoint === 'function') {
      range = docAny.caretRangeFromPoint(clientX, clientY)
    } else if (typeof docAny.caretPositionFromPoint === 'function') {
      const pos = docAny.caretPositionFromPoint(clientX, clientY)
      if (pos != null && pos.offsetNode != null) {
        range = document.createRange()
        range.setStart(pos.offsetNode, pos.offset)
        range.collapse(true)
      }
    }
    if (range == null || !containerEl.contains(range.startContainer)) return null
    const pre = document.createRange()
    pre.setStart(containerEl, 0)
    pre.setEnd(range.startContainer, range.startOffset)
    return pre.toString().length
  } catch {
    return null
  }
}

export interface DocPreviewPaginateOpts {
  stopAfterBodyPageCount?: number
  /** 首屏先行分页时基于全量 `flatItems` 锁定前置图/表目录页数，确保封面/目录/图目录/表目录与前 N 页正文绝对页号零漂移 */
  preserveFrontMatterPageCount?: boolean
  preMeasureLimits?: {
    paraBatchSize?: number
    tableBatchSize?: number
    maxTableCellsPerBatch?: number
  }
  collectPreMeasureOnly?: {
    paras: ParaBatchTask[]
    headings: HeadingBatchTask[]
    tables: TableRowMeasureInput[]
  }
  /** 跳过步骤 2.5 同步批量预热（供 `paginateDocPreviewAsync` 使用，前置已由 `preMeasureDocLayoutAsync` 分帧预热） */
  skipSyncPreMeasure?: boolean
  /** 跨阶段复用的表格列宽入参缓存（供 `collectPreviewPreMeasureTasks` → `paginateDocPreviewAsync` 免重复计算列宽） */
  sharedTableInputCache?: WeakMap<object, Map<string, unknown>>
}

export interface DocPreviewAsyncPaginateOpts {
  stopAfterBodyPageCount?: number
  preserveFrontMatterPageCount?: boolean
  frameBudgetMs?: number
  isCancelled?: () => boolean
  onProgress?: (progress: { done: number; total: number; percent: number }) => void
  yieldTurn?: () => Promise<void>
  sharedTableInputCache?: WeakMap<object, Map<string, unknown>>
}

export interface DocPreviewPaginatorProgress {
  done: number
  total: number
  doneWeight: number
  totalWeight: number
}

export interface DocPreviewPaginator {
  /** 推进正文装箱主循环 1 项（跨页大表每次仅推进 1 个页面分片，连续多级标题链整串推进），返回 true 表示已推进，false 表示全部完成或达截断上限 */
  stepNextBlock: () => boolean
  getProgress: () => DocPreviewPaginatorProgress
  finalize: () => { pages: SimPage[]; pageByNodeId: Map<string, number> }
}

/**
 * 合稿全文预览分页核心状态机（`paginateDocPreview` 与 `paginateDocPreviewAsync` 100% 同源）：
 *  - 初始化步骤 1～2（封面拆分、正文块规范化与版式指标准备，按需执行步骤 2.5 批量预测）；
 *  - 暴露 `stepNextBlock()` 逐块推进步骤 3 装箱、`getProgress()` 读取进度与 `finalize()` 组装封面/目录/图表目录与页码映射。
 */
export function createDocPreviewPaginator(
  spec: DocPreviewSpec,
  tocItems: DocPreviewTocItem[],
  nodeStates: Record<string, DocPreviewNodeState>,
  coverPreviewLines: CoverPreviewLineLite[],
  dir: string,
  format?: DocFormatRecord | null,
  measuredImgDims?: Readonly<Record<string, { widthPx: number; heightPx: number }>> | null,
  opts?: DocPreviewPaginateOpts | null,
): DocPreviewPaginator {
  const collectOnly = opts?.collectPreMeasureOnly ?? null
  const stopBodyLimit = opts?.stopAfterBodyPageCount != null
    && Number.isFinite(opts.stopAfterBodyPageCount)
    && opts.stopAfterBodyPageCount > 0
    ? Math.floor(opts.stopAfterBodyPageCount)
    : null
  const preserveFrontMatter = opts?.preserveFrontMatterPageCount === true
  const { leftCm, rightCm, mTop, mBot, mLeft, mRight } = resolveBodyMargins(spec, format)
  const effPageCfg = spec.isTemplateShell !== true && format?.page != null ? format.page : spec.page
  const basePaperSize: DocPaperSize = normalizeDocPaperSize(effPageCfg?.size ?? spec.page?.size)
  const baseOrientation: DocPageOrientation = normalizeDocOrientation(effPageCfg?.orientation ?? spec.page?.orientation)
  let curPaperSize: DocPaperSize = basePaperSize
  let curOrientation: DocPageOrientation = baseOrientation
  const getRefWidthCm = (
    ori: DocPageOrientation = curOrientation,
    paperSize: DocPaperSize = curPaperSize,
  ): number => {
    const { widthCm: paperWCm } = resolvePaperSizeCm(paperSize, ori)
    return Math.max(4, Number((paperWCm - leftCm - rightCm).toFixed(2)))
  }
  const getContentW = (): number => Math.max(320, resolvePaperSizePx(curPaperSize, curOrientation).widthPx - mLeft - mRight)
  // .sw-ap-hdr / .sw-ap-ftr 均为 position:absolute，.sw-ap-body 真实净高即 paperH - mTop - mBot（保留 2px 亚像素防裁切容差）
  const getContentH = (): number => Math.max(480, resolvePaperSizePx(curPaperSize, curOrientation).heightPx - mTop - mBot - 2)
  let contentW = getContentW()
  let contentH = getContentH()

  const effectiveBodyStyle = effectiveBodyStyleOf(spec.styles.body, format)
  const bodyMetrics = resolveBodyLineMetrics(effectiveBodyStyle)
  const bodyFontCss = cssFontFamily(effectiveBodyStyle.font, effectiveBodyStyle.westFont)
  const effTblFmt = spec.isTemplateShell === true ? null : (format?.table ?? null)
  const tblSizePt = effTblFmt?.size ?? spec.styles.tableText?.size ?? 10.5
  const tblLineMult = effTblFmt?.lineSpacing ?? spec.styles.tableText?.line ?? 1.15
  const tblWestFont = effTblFmt?.westFont ?? spec.styles.tableText?.westFont ?? effectiveBodyStyle.westFont
  const tblFontName = effTblFmt?.font ?? spec.styles.tableText?.font
  const tblFontCss = cssFontFamily(tblFontName, tblWestFont)
  const tblLinePt = effTblFmt?.linePt ?? spec.styles.tableText?.linePt
  const tblLineRule = effTblFmt?.lineRule ?? spec.styles.tableText?.lineRule
  const tblLineHeightCss = wordAutoLineHeightCss(tblLineMult, {
    font: tblFontName,
    linePt: tblLinePt,
    lineRule: tblLineRule,
  })
  const tblPreset: TableStylePreset = effTblFmt?.style ?? (spec.table?.threeLine === true && spec.isTemplateShell !== true ? 'threeLine' : 'doubleOuter')
  const tblDefaults: EffectiveTableStyleDefaults = {
    tblSizePt,
    tblPreset,
    tblLineMult,
    tblFont: tblFontName,
    tblLinePt,
    tblLineRule,
  }
  const tblHeaderBold = effTblFmt?.headerBold ?? spec.table?.headerBold ?? true
  const capMetrics = resolvePreviewCaptionMetrics(spec, format)
  const figCap = capMetrics.figureCaption
  const tblCap = capMetrics.tableCaption
  const tblAfterPx = Math.ceil(capMetrics.tblAfterPt * PT_PX)
  const tblCapBeforePx = Math.ceil(tblCap.spaceBeforePt * PT_PX)
  const tblCapAfterPx = tblCap.spaceAfterPt * PT_PX
  const headingStyleByLv = new Map<number, DocHeadingStyle>()
  for (const hs of spec.styles.heading) headingStyleByLv.set(hs.level, hs)
  if (spec.isTemplateShell !== true && format?.headings != null && format.headings.length > 0) {
    for (const fh of format.headings) {
      const prev = headingStyleByLv.get(fh.level)
      const isFixedLine = fh.linePt != null && fh.linePt > 0 && (fh.lineRule === 'exact' || fh.lineRule === 'atLeast')
      headingStyleByLv.set(fh.level, {
        ...(prev ?? { level: fh.level, font: fh.font, size: fh.size }),
        level: fh.level,
        font: fh.font ?? prev?.font ?? '黑体',
        westFont: fh.westFont ?? prev?.westFont,
        size: fh.size ?? prev?.size ?? 12,
        ...(fh.bold != null ? { bold: fh.bold } : {}),
        ...(fh.align != null ? { align: fh.align } : {}),
        ...(fh.spaceBefore != null ? { before: fh.spaceBefore } : {}),
        ...(fh.spaceAfter != null ? { after: fh.spaceAfter } : {}),
        ...(isFixedLine
          ? { line: undefined, linePt: fh.linePt, lineRule: fh.lineRule }
          : (fh.lineSpacing != null ? { line: fh.lineSpacing, linePt: undefined, lineRule: 'auto' } : {})),
        ...(fh.keepNext != null ? { keepNext: fh.keepNext } : {}),
        ...(fh.pageBreakBefore != null ? { pageBreakBefore: fh.pageBreakBefore } : {}),
      })
    }
  }

  // 1. 封面页（与封面管理 CoverPageCard 100% 同一套分页与方向拆分口径）
  const coverPages: CoverPage[] = []
  if (collectOnly == null && spec.cover.enabled) {
    const rawCover = coverPreviewLines.length > 0
      ? coverPreviewLines
      : fallbackCoverLinesFromSpec(spec.cover.lines, dir)
    if (rawCover.length > 0) {
      for (const cp of splitCoverPreviewPages(rawCover, baseOrientation)) {
        coverPages.push({
          kind: 'cover',
          pageNum: 0,
          paperSize: cp.paperSize ?? basePaperSize,
          orientation: cp.orientation,
          ...(cp.margins != null ? { margins: cp.margins } : {}),
          lines: cp.lines,
        })
      }
    }
  }

  // 2. 预处理正文块（加图表编号 + 空节提示）
  const flatItems: BodyRenderItem[] = []
  let totalTableBlocks = 0
  let chapterIdx = 0
  let tblSeq = 0
  let figSeq = 0
  let tblChapSeq = 0
  let figChapSeq = 0
  const byChapter = spec.captionNumbering !== 'seq'
  const seenNodeHeading = new Set<string>()

  const collectScanCap = collectOnly != null && stopBodyLimit != null ? stopBodyLimit * 22 : null
  for (let i = 0; i < spec.blocks.length; i += 1) {
    if (collectScanCap != null && flatItems.length >= collectScanCap + 8) break
    const b = spec.blocks[i]
    if (b.kind === 'heading') {
      if (b.level === 1) {
        chapterIdx += 1
        tblChapSeq = 0
        figChapSeq = 0
      }
      const isNodeHeading = b.sourceNodeId != null && b.anchorId == null && !seenNodeHeading.has(b.sourceNodeId)
      if (isNodeHeading && b.sourceNodeId != null) seenNodeHeading.add(b.sourceNodeId)
      flatItems.push({ ...b, isNodeHeading })
      // 若该节是任务节点且当前无可见正文块（含原本有产物但被草稿删空或仅剩纯空白段），紧随标题后显示可点击空节占位行
      if (isNodeHeading && b.sourceNodeId != null) {
        const st = nodeStates[b.sourceNodeId]
        let hasProjectedBody = false
        for (let j = i + 1; j < spec.blocks.length; j += 1) {
          const nextBlk = spec.blocks[j]
          if (nextBlk.sourceNodeId !== b.sourceNodeId) break
          if (nextBlk.kind === 'aiPlaceholder') {
            hasProjectedBody = true
            break
          }
          if (nextBlk.kind === 'para' && nextBlk.text.trim() === '') continue
          if (nextBlk.kind === 'pagebreak' || nextBlk.kind === 'orientation') continue
          if (nextBlk.kind === 'heading' && nextBlk.text.trim() === '' && (nextBlk.headingNum == null || nextBlk.headingNum === '')) continue
          if (nextBlk.kind === 'table' && nextBlk.rows.length === 0) continue
          hasProjectedBody = true
          break
        }
        if (st != null && st.kind === 'task' && (st.isText !== false || !st.hasOutput) && !hasProjectedBody) {
          flatItems.push({ kind: 'emptyHint', sourceNodeId: b.sourceNodeId, sourceTitle: b.sourceTitle })
        }
      }
      continue
    }
    if (b.kind === 'table') {
      if (b.rows.length > 0) totalTableBlocks += 1
      const capText = b.caption != null ? b.caption.trim() : ''
      let captionLabel: string | undefined
      if (capText !== '') {
        tblSeq += 1
        tblChapSeq += 1
        const numLabel = byChapter
          ? '表 ' + String(Math.max(1, chapterIdx)) + '-' + String(tblChapSeq)
          : '表 ' + String(tblSeq)
        captionLabel = numLabel + ' ' + capText
      }
      const capIdx = (b as { captionSourceBlockIdx?: number }).captionSourceBlockIdx
      flatItems.push({
        kind: 'table',
        rows: b.rows,
        cells: b.cells,
        colAligns: b.colAligns,
        ...(b.colWidths != null ? { colWidths: b.colWidths } : {}),
        ...(b.rowHeights != null ? { rowHeights: b.rowHeights } : {}),
        ...(b.fontSize != null ? { fontSize: b.fontSize } : {}),
        ...(b.style != null ? { style: b.style } : {}),
        header: b.header,
        caption: b.caption,
        captionLabel,
        sourceNodeId: b.sourceNodeId,
        sourceTitle: b.sourceTitle,
        ...(b.sourceBlockIdx != null ? { sourceBlockIdx: b.sourceBlockIdx } : {}),
        ...(capIdx != null ? { captionSourceBlockIdx: capIdx } : {}),
        sliceRowOffset: 0,
      })
      continue
    }
    if (b.kind === 'image') {
      const capText = b.caption != null ? b.caption.trim() : ''
      let captionLabel: string | undefined
      if (capText !== '') {
        figSeq += 1
        figChapSeq += 1
        const numLabel = byChapter
          ? '图 ' + String(Math.max(1, chapterIdx)) + '-' + String(figChapSeq)
          : '图 ' + String(figSeq)
        captionLabel = numLabel + ' ' + capText
      }
      flatItems.push({ ...b, captionLabel })
      continue
    }
    if (b.kind === 'pagebreak' || b.kind === 'orientation') {
      // 与 docgen.ts 同源：若前导分页/分节指令紧邻纯容器模块父标题链之后（层级严格递减、中间无正文），
      // 将其提升至该连续模块父标题链之前，保持 sourceNodeId 与指令序数不变
      const ctrlNodeId = b.sourceNodeId ?? ''
      const ctrlState = ctrlNodeId !== '' ? nodeStates[ctrlNodeId] : undefined
      let targetLevel: number | null = ctrlState?.level != null ? ctrlState.level : null
      const isLeadNode = ctrlState?.isLead === true
      if (targetLevel == null) {
        for (let j = i + 1; j < spec.blocks.length; j += 1) {
          const nb = spec.blocks[j]
          if (nb.kind === 'pagebreak' || nb.kind === 'orientation') continue
          if (nb.kind === 'heading') targetLevel = nb.level
          break
        }
      }
      let insertAt = flatItems.length
      let curMinLevel = isLeadNode ? Infinity : (targetLevel ?? Infinity)
      while (insertAt > 0) {
        const prev = flatItems[insertAt - 1]
        if (
          prev.kind === 'heading'
          && prev.isNodeHeading === true
          && prev.sourceNodeId != null
          && nodeStates[prev.sourceNodeId]?.kind === 'module'
          && prev.level < curMinLevel
        ) {
          curMinLevel = prev.level
          insertAt -= 1
        } else {
          break
        }
      }
      flatItems.splice(insertAt, 0, b)
      continue
    }
    flatItems.push(b)
  }

  /** 步骤 2.5 批量预测与步骤 3 装箱测量共用的表格入参构造器（单次分页内按表对象引用+宽度缓存，避免重复估算列宽） */
  type BuiltTableMeasure = {
    input: TableRowMeasureInput
    colWidthPcts: string[]
    measureBase: {
      contentW: number
      colWidthPcts: string[]
      colWidthsPx: number[]
      explicitColWidthsCm: number[] | undefined
      tableWidthPct: number | null
      preset: TableStylePreset
      fontFamily: string
      fontSizePt: number
      lineHeightCss: string
      lineMult: number
      headerBold: boolean
      borderless: boolean
      colAligns: TableColAlign[] | undefined
      westFont: string | undefined
      resolveFontFamily: typeof cssFontFamily
    }
    effStyle: EffectiveTableStyleSpec
  }
  const tableMeasureInputCache = (opts?.sharedTableInputCache ?? new WeakMap<object, Map<string, BuiltTableMeasure>>()) as WeakMap<object, Map<string, BuiltTableMeasure>>
  const buildTableMeasureInput = (
    tbl: {
      rows: string[][]
      cells?: TableCellSpec[][]
      colAligns?: TableColAlign[]
      colWidths?: number[]
      rowHeights?: Array<number | null>
      fontSize?: number
      style?: TableStylePreset
    },
    targetContentW: number,
    refWidthCm: number,
  ): BuiltTableMeasure => {
    const cacheObj = tbl.rows
    const widthKey = `${targetContentW}|${refWidthCm}|${tbl.style ?? ''}|${tbl.fontSize ?? ''}|${tbl.colWidths != null ? tbl.colWidths.join(',') : ''}`
    let perTableMap = tableMeasureInputCache.get(cacheObj)
    const cached = perTableMap?.get(widthKey)
    if (cached != null) return cached
    const effStyle = resolveEffectiveTableStyleSpec(tbl, tblDefaults)
    const colW = estimateTableColWidths(tbl.rows, targetContentW, effStyle.fontPx, {
      cells: tbl.cells,
      explicitColWidthsCm: tbl.colWidths,
      compact: effStyle.isCompact,
    })
    const colWidthPcts = toColWidthPcts(colW)
    const tableWidthPct = computeTableWidthPct(tbl.colWidths, refWidthCm)
    const measureBase = {
      contentW: targetContentW,
      colWidthPcts,
      colWidthsPx: colW,
      explicitColWidthsCm: tbl.colWidths,
      tableWidthPct,
      preset: effStyle.preset,
      fontFamily: tblFontCss,
      fontSizePt: effStyle.fontSizePt,
      lineHeightCss: tblLineHeightCss,
      lineMult: tblLineMult,
      headerBold: tblHeaderBold,
      borderless: effStyle.isCompact,
      colAligns: tbl.colAligns,
      westFont: tblWestFont,
      resolveFontFamily: cssFontFamily,
    }
    const input: TableRowMeasureInput = {
      ...measureBase,
      rows: tbl.rows,
      cells: tbl.cells,
      rowHeights: tbl.rowHeights,
    }
    const built: BuiltTableMeasure = { input, colWidthPcts, measureBase, effStyle }
    if (perTableMap == null) {
      perTableMap = new Map()
      tableMeasureInputCache.set(cacheObj, perTableMap)
    }
    perTableMap.set(widthKey, built)
    return built
  }

  // 2.5 浏览器离屏 DOM 批量预热（仅 >60 项或含 >=4 张表且浏览器 DOM 可用时执行；collectPreMeasureOnly 模式下始终只收集任务不触 DOM）
  if (
    collectOnly != null
    || (opts?.skipSyncPreMeasure !== true && (flatItems.length > 60 || totalTableBlocks >= 4) && typeof document !== 'undefined' && document.body != null)
  ) {
    const scanLimit = stopBodyLimit != null
      ? Math.min(flatItems.length, collectOnly != null ? stopBodyLimit * 22 : stopBodyLimit * 45)
      : flatItems.length
    let scanPaperSize: DocPaperSize = basePaperSize
    let scanOrientation: DocPageOrientation = baseOrientation
    let scanContentW = Math.max(320, resolvePaperSizePx(scanPaperSize, scanOrientation).widthPx - mLeft - mRight)
    let scanRefWidthCm = getRefWidthCm(scanOrientation, scanPaperSize)
    const batchParas: ParaBatchTask[] = collectOnly != null ? collectOnly.paras : []
    const batchHeadings: HeadingBatchTask[] = collectOnly != null ? collectOnly.headings : []
    const batchTables: TableRowMeasureInput[] = collectOnly != null ? collectOnly.tables : []
    for (let k = 0; k < scanLimit; k += 1) {
      const it = flatItems[k]
      if (it.kind === 'orientation') {
        scanOrientation = it.orientation
        scanPaperSize = normalizeDocPaperSize(it.paperSize ?? basePaperSize)
        scanContentW = Math.max(320, resolvePaperSizePx(scanPaperSize, scanOrientation).widthPx - mLeft - mRight)
        scanRefWidthCm = getRefWidthCm(scanOrientation, scanPaperSize)
        continue
      }
      if (it.kind === 'table' && it.rows.length > 0) {
        const matchedRule = matchStandalonePageRule('table', it.caption, undefined, format?.image?.pageRules)
        if (matchedRule != null && matchedRule.ownPage !== false) {
          const { widthPx: rulePgW } = resolvePaperSizePx(matchedRule.size, matchedRule.orientation)
          const tblContentW = Math.max(320, rulePgW - mLeft - mRight)
          const ruleRefWidthCm = getRefWidthCm(matchedRule.orientation, matchedRule.size)
          batchTables.push(buildTableMeasureInput(it, tblContentW, ruleRefWidthCm).input)
        } else {
          batchTables.push(buildTableMeasureInput(it, scanContentW, scanRefWidthCm).input)
        }
        continue
      }
      if (it.kind === 'heading') {
        const hs = headingStyleByLv.get(it.level)
        const sizePt = it.size ?? hs?.size ?? 12
        const prefix = it.headingNum != null && it.headingNum !== '' ? it.headingNum + ' ' : ''
        const hFont = cssFontFamily(it.font ?? hs?.font, hs?.westFont)
        const lineHeightCss = it.lineSpacing != null
          ? wordAutoLineHeightCss(it.lineSpacing, it.font ?? hs?.font)
          : wordAutoLineHeightCss(hs?.line ?? 1.35, {
            font: hs?.font,
            linePt: hs?.linePt,
            lineRule: hs?.lineRule,
          })
        batchHeadings.push({
          text: it.text,
          prefix,
          contentW: scanContentW,
          fontFamily: hFont,
          fontSizePt: sizePt,
          bold: hs?.bold !== false,
          lineHeightCss,
        })
        continue
      }
      if (it.kind === 'para') {
        const fontSizePt = it.size ?? bodyMetrics.fontSizePt
        const lineHeightCss = it.lineSpacing != null
          ? wordAutoLineHeightCss(it.lineSpacing, it.font ?? effectiveBodyStyle.font)
          : bodyMetrics.lineHeightCss
        const firstIndentChars = it.firstLineIndent != null
          ? Math.max(0, it.firstLineIndent)
          : bodyMetrics.firstIndentChars
        const paraFontCss = it.font != null && it.font !== ''
          ? cssFontFamily(it.font, effectiveBodyStyle.westFont)
          : bodyFontCss
        const paraAlign = it.align ?? effectiveBodyStyle.align ?? 'justify'
        let hasCtrlAfter = false
        let afterIdx = k + 1
        while (
          afterIdx < flatItems.length
          && (flatItems[afterIdx].kind === 'orientation' || flatItems[afterIdx].kind === 'pagebreak')
        ) {
          hasCtrlAfter = true
          afterIdx += 1
        }
        const afterIt = hasCtrlAfter && afterIdx < flatItems.length ? flatItems[afterIdx] : undefined
        const isSplitBeforeCtrl = afterIt?.kind === 'para'
          && (
            (afterIt.firstLineIndent === 0 && it.firstLineIndent !== 0)
            || !/[。！？.!?;；]$/.test(
              stripInlineFormatMd(it.text)
                .replace(/〖\/?(?:粗|色(?::#[0-9a-fA-F]{3,6})?)〗|【\/?粗】/g, '')
                .trimEnd(),
            )
          )
        batchParas.push({
          text: it.text,
          contentW: scanContentW,
          fontFamily: paraFontCss,
          fontSizePt,
          lineHeightCss,
          firstIndentChars,
          align: paraAlign,
          splitBottom: isSplitBeforeCtrl,
        })
      }
    }
    if (collectOnly != null) {
      return {
        stepNextBlock: () => false,
        getProgress: () => ({ done: 0, total: 0, doneWeight: 0, totalWeight: 0 }),
        finalize: () => ({ pages: [], pageByNodeId: new Map() }),
      }
    }
    if (batchParas.length > 0 || batchHeadings.length > 0) {
      preMeasureParaAndHeadingHeightsDom(
        { paras: batchParas, headings: batchHeadings },
        opts?.preMeasureLimits?.paraBatchSize,
      )
    }
    if (batchTables.length > 0) {
      preMeasureTablesDom(
        batchTables,
        opts?.preMeasureLimits?.tableBatchSize,
        opts?.preMeasureLimits?.maxTableCellsPerBatch,
      )
    }
  }

  // 预计算每项装箱算力权重（普通块 1，非空表格按行列规模加权），避免尾部巨表导致进度长期滞留 98%
  const itemWeights = new Array<number>(flatItems.length)
  const prefixWeights = new Array<number>(flatItems.length + 1)
  prefixWeights[0] = 0
  for (let wi = 0; wi < flatItems.length; wi += 1) {
    const it = flatItems[wi]
    let w = 1
    if (it.kind === 'table' && it.rows.length > 0) {
      const rowCount = it.rows.length
      const colCount = Math.max(1, it.rows[0]?.length ?? 1)
      w = Math.max(6, Math.ceil((rowCount * colCount) / 10))
    }
    itemWeights[wi] = w
    prefixWeights[wi + 1] = prefixWeights[wi] + w
  }
  const totalWeight = Math.max(1, prefixWeights[flatItems.length])

  // 3. 正文装箱分页（含强制换页、杜绝孤儿标题 keepNext 与超长表自动拆页重复表头）
  const bodyPages: BodyPage[] = []
  let curItems: BodyRenderItem[] = []
  let curY = 0
  const directiveOrdinalByNode = new Map<string, number>()
  let pendingBreak: {
    kind: 'pagebreak' | 'orientation' | 'auto-chapter' | 'flow'
    nodeId?: string
    ordinal?: number
  } | null = null
  const hasVisibleBodyContent = (items: BodyRenderItem[]): boolean => items.some((it) => {
    if (it.kind === 'para') return true
    if (it.kind === 'heading') return it.text.trim() !== '' || (it.headingNum != null && it.headingNum !== '')
    if (it.kind === 'table') return it.rows.length > 0
    if (it.kind === 'aiPlaceholder') return true
    return true
  })

  const h1PageBreakDefault = format?.headings?.[0]?.pageBreakBefore ?? headingStyleByLv.get(1)?.pageBreakBefore ?? true

  const flushBodyPage = (): void => {
    if (curItems.length === 0 || !hasVisibleBodyContent(curItems)) {
      curItems = []
      curY = 0
      return
    }
    const firstIt = curItems[0]
    const firstHs = firstIt?.kind === 'heading' ? headingStyleByLv.get(firstIt.level) : undefined
    const isFirstPbHeading = firstIt?.kind === 'heading'
      && (firstHs?.pageBreakBefore === true || (firstIt.level === 1 && h1PageBreakDefault))
    const softFlowTop = pendingBreak?.kind === 'flow' && !isFirstPbHeading
    bodyPages.push({
      kind: 'body',
      pageNum: 0,
      bodyPageNum: bodyPages.length + 1,
      paperSize: curPaperSize,
      orientation: curOrientation,
      softFlowTop,
      ...(pendingBreak != null
        ? {
          breakKind: pendingBreak.kind,
          ...(pendingBreak.nodeId != null && pendingBreak.nodeId !== '' ? { breakNodeId: pendingBreak.nodeId } : {}),
          ...(pendingBreak.ordinal != null ? { breakDirectiveOrdinal: pendingBreak.ordinal } : {}),
        }
        : {}),
      items: curItems,
    })
    pendingBreak = { kind: 'flow' }
    curItems = []
    curY = 0
  }

  const estimateTblCapH = (label: string | undefined, targetW: number): number => {
    const t = (label ?? '').trim()
    if (t === '') return 0
    const px = tblCap.sizePt * PT_PX
    const lines = Math.max(1, estimateParaLines(t, Math.max(120, targetW), px, 0, {
      fontFamily: tblCap.fontFamily,
      fontSizePt: tblCap.sizePt,
    }))
    return Math.ceil(lines * tblCap.lineHeightPx + tblCapAfterPx)
  }

  const tblTopPxOf = (label: string | undefined, isPageTop: boolean): number => {
    if (isPageTop) return 0
    return (label ?? '').trim() !== '' ? tblCapBeforePx : 0
  }

  const measureTableLayout = (
    tbl: {
      rows: string[][]
      cells?: TableCellSpec[][]
      colAligns?: TableColAlign[]
      colWidths?: number[]
      rowHeights?: Array<number | null>
      fontSize?: number
      style?: TableStylePreset
    },
    targetContentW: number,
    refWidthCm: number,
  ) => {
    const { input, colWidthPcts, measureBase, effStyle } = buildTableMeasureInput(tbl, targetContentW, refWidthCm)
    const measured = measureTableRowsDom(input)
    return { colWidthPcts, rowHeights: measured.rowHeights, tableChromeH: measured.tableChromeH, measureBase, effStyle }
  }

  /** 首条数据行起排最小高度：常规短行（<= 8 行）保持整行不拆；超长行（> 8 行）仅需容纳至少 2 行即可同页起排 */
  const minFirstDataRowStartH = (
    firstDataRowH: number,
    explicitRowHeightPt: number | null | undefined,
    effStyle: Pick<EffectiveTableStyleSpec, 'cantSplitMaxH' | 'minSplitRowH'>,
  ): number => {
    if (firstDataRowH <= effStyle.cantSplitMaxH) return firstDataRowH
    if (
      explicitRowHeightPt != null
      && Number.isFinite(explicitRowHeightPt)
      && explicitRowHeightPt > 0
      && explicitRowHeightPt * PT_PX > effStyle.minSplitRowH
    ) {
      return Math.min(firstDataRowH, Math.ceil(explicitRowHeightPt * PT_PX))
    }
    return effStyle.minSplitRowH
  }

  type TableRowQueueEntry = {
    origRowIdx: number
    row: string[]
    cells?: TableCellSpec[]
    height: number
    explicitRh: number | null
    isSplitCont?: boolean
  }

  const buildTableRowQueue = (item: TableSliceBlock, dataHeights: readonly number[]): TableRowQueueEntry[] => {
    const q: TableRowQueueEntry[] = []
    for (let r = 1; r < item.rows.length; r += 1) {
      q.push({
        origRowIdx: r,
        row: item.rows[r],
        ...(item.cells?.[r] != null ? { cells: item.cells[r].map((c) => ({ ...c })) } : {}),
        height: dataHeights[r - 1] ?? 24,
        explicitRh: item.rowHeights?.[r] ?? null,
      })
    }
    return q
  }

  const buildTableChunkFromEntries = (
    item: TableSliceBlock,
    pageEntries: readonly TableRowQueueEntry[],
    colWidthPcts: string[],
    isFirstChunk: boolean,
    chunkCapLabel: string | undefined,
  ): TableSliceBlock => {
    const headRow = item.rows[0] ?? []
    const chunkRows = [headRow, ...pageEntries.map((e) => e.row)]
    let chunkCells: TableCellSpec[][] | undefined
    if (item.cells != null && item.cells.length > 0) {
      const headCells: TableCellSpec[] = item.cells[0].map((c) => ({ ...c }))
      const bodyCells: TableCellSpec[][] = pageEntries.map((e): TableCellSpec[] => (
        e.cells != null ? e.cells.map((c) => ({ ...c })) : e.row.map((text): TableCellSpec => ({ text }))
      ))
      const firstEntry = pageEntries[0]
      if (
        bodyCells.length > 0
        && !isFirstChunk
        && firstEntry != null
        && firstEntry.isSplitCont !== true
        && firstEntry.origRowIdx > 1
      ) {
        const first = bodyCells[0]
        for (let c = 0; c < first.length; c += 1) {
          if (first[c]?.vmerge === 'continue') {
            let topText = ''
            for (let r = firstEntry.origRowIdx - 1; r >= 1; r -= 1) {
              const prev = item.cells[r]?.[c]
              if (prev != null && prev.vmerge !== 'continue' && prev.text !== '') {
                topText = prev.text
                break
              }
            }
            first[c] = { ...first[c], vmerge: 'restart', text: topText }
          }
        }
      }
      chunkCells = [headCells, ...bodyCells]
    }
    const slicedRowHeights = item.rowHeights != null
      ? [item.rowHeights[0] ?? null, ...pageEntries.map((e) => e.explicitRh)]
      : undefined
    const firstOrigIdx = pageEntries[0]?.origRowIdx ?? 1
    return {
      kind: 'table',
      rows: chunkRows,
      cells: chunkCells,
      colAligns: item.colAligns,
      ...(item.colWidths != null ? { colWidths: item.colWidths } : {}),
      ...(slicedRowHeights != null ? { rowHeights: slicedRowHeights } : {}),
      ...(item.fontSize != null ? { fontSize: item.fontSize } : {}),
      ...(item.style != null ? { style: item.style } : {}),
      colWidthPcts,
      header: item.header,
      caption: isFirstChunk ? item.caption : undefined,
      captionLabel: chunkCapLabel,
      continued: !isFirstChunk,
      sourceNodeId: item.sourceNodeId,
      sourceTitle: item.sourceTitle,
      ...(item.sourceBlockIdx != null ? { sourceBlockIdx: item.sourceBlockIdx } : {}),
      ...(isFirstChunk && item.captionSourceBlockIdx != null ? { captionSourceBlockIdx: item.captionSourceBlockIdx } : {}),
      sliceRowOffset: isFirstChunk ? 0 : firstOrigIdx,
    }
  }

  const estimateHeadingH = (item: Extract<BodyRenderItem, { kind: 'heading' }>, isPageTop = false): number => {
    const hs = headingStyleByLv.get(item.level)
    const sizePt = item.size ?? hs?.size ?? 12
    const sizePx = sizePt * PT_PX
    const beforePx = (hs?.before ?? 8) * PT_PX
    const afterPx = (hs?.after ?? 4) * PT_PX
    const prefix = item.headingNum != null && item.headingNum !== '' ? item.headingNum + ' ' : ''
    const hFont = cssFontFamily(item.font ?? hs?.font, hs?.westFont)
    const lineHeightCss = item.lineSpacing != null
      ? wordAutoLineHeightCss(item.lineSpacing, item.font ?? hs?.font)
      : wordAutoLineHeightCss(hs?.line ?? 1.35, {
        font: hs?.font,
        linePt: hs?.linePt,
        lineRule: hs?.lineRule,
      })
    const lineHeightPx = item.lineSpacing != null
      ? sizePx * wordAutoLineHeightValue(item.lineSpacing, item.font ?? hs?.font)
      : (hs?.linePt != null && hs.linePt > 0 && (hs.lineRule === 'exact' || hs.lineRule === 'atLeast' || hs.lineRule == null)
        ? hs.linePt * PT_PX
        : sizePx * wordAutoLineHeightValue(hs?.line ?? 1.35, hs?.font))
    return measureHeadingDom({
      text: item.text,
      prefix,
      contentW,
      fontFamily: hFont,
      fontSizePt: sizePt,
      bold: hs?.bold !== false,
      lineHeightCss,
      lineHeightPx,
      beforePx,
      afterPx,
      isPageTop,
    })
  }

  const estimateImageH = (item: Extract<BodyRenderItem, { kind: 'image' }>, isPageTop = false): number => estimatePreviewImageBlockHeight(item, {
    contentW,
    contentH,
    landscape: curOrientation === 'landscape',
    paperSize: curPaperSize,
    formatImage: spec.isTemplateShell === true ? null : format?.image,
    measuredDims: measuredImgDims?.[item.path] ?? null,
    isPageTop,
    imgBeforePt: capMetrics.imgBeforePt,
    imgAfterPt: capMetrics.imgAfterPt,
    captionFontSizePt: figCap.sizePt,
    captionFontFamily: figCap.fontFamily,
    captionLineSpacing: figCap.lineSpacing,
    captionSpaceBeforePt: figCap.spaceBeforePt,
    captionSpaceAfterPt: figCap.spaceAfterPt,
  })

  /** 计算紧随整串连续标题后的首个内容块“最小起页高度”（至少 1 行正文，对齐 Word `<w:keepNext/>` + `<w:widowControl w:val="0"/>`，或图 + 图注、或表注 + 表头 + 第 1 行数据） */
  const estimateFirstContentMinH = (nxt: BodyRenderItem | undefined): number => {
    if (nxt == null) return 0
    if (nxt.kind === 'heading') return 0
    if (nxt.kind === 'emptyHint') return 28
    if (nxt.kind === 'aiPlaceholder') return Math.ceil(44 + bodyMetrics.beforePx + bodyMetrics.afterPx)
    if (nxt.kind === 'para') {
      const fullH = measureParaHeightDom({
        text: nxt.text,
        contentW,
        fontFamily: nxt.font != null && nxt.font !== '' ? cssFontFamily(nxt.font, effectiveBodyStyle.westFont) : bodyFontCss,
        fontSizePt: nxt.size ?? bodyMetrics.fontSizePt,
        fontSizePx: (nxt.size ?? bodyMetrics.fontSizePt) * PT_PX,
        lineHeightCss: nxt.lineSpacing != null ? wordAutoLineHeightCss(nxt.lineSpacing, nxt.font ?? effectiveBodyStyle.font) : bodyMetrics.lineHeightCss,
        lineHeightPx: bodyMetrics.lineHeightPx,
        firstIndentChars: nxt.firstLineIndent ?? bodyMetrics.firstIndentChars,
        align: nxt.align ?? effectiveBodyStyle.align ?? 'justify',
        beforePx: bodyMetrics.beforePx,
        afterPx: bodyMetrics.afterPx,
      })
      const oneLineH = Math.ceil(bodyMetrics.beforePx + bodyMetrics.lineHeightPx)
      return Math.min(fullH, oneLineH)
    }
    if (nxt.kind === 'image') return estimateImageH(nxt, false)
    if (nxt.kind === 'table') {
      const capH = estimateTblCapH(nxt.captionLabel, contentW)
      const topM = tblTopPxOf(nxt.captionLabel, false)
      const refWidthCm = getRefWidthCm(curOrientation)
      const { rowHeights, tableChromeH, effStyle } = measureTableLayout(nxt, contentW, refWidthCm)
      const hH = rowHeights[0] ?? 24
      const r1 = nxt.rows.length > 1
        ? minFirstDataRowStartH(rowHeights[1] ?? 24, nxt.rowHeights?.[1], effStyle)
        : 0
      return topM + capH + tableChromeH + hH + r1
    }
    return 0
  }

  interface ActiveTableCursor {
    mode: 'standalone' | 'flow'
    item: TableSliceBlock
    colWidthPcts: string[]
    tableChromeH: number
    headerH: number
    capH: number
    measureBase: BuiltTableMeasure['measureBase']
    effStyle: EffectiveTableStyleSpec
    queue: TableRowQueueEntry[]
    totalDataRows: number
    isFirstChunk: boolean
    chunkCount: number
    maxChunks: number
    ruleSize?: DocPaperSize
    ruleOrientation?: DocPageOrientation
    tblContentW?: number
    tblContentH?: number
  }

  let activeTable: ActiveTableCursor | null = null
  let seenChapterCount = 0
  let idx = 0
  let flushedFinal = false

  /** 推进在途跨页表格 1 个页面分片（保证巨表逐页可中断让出，并带硬上限防无限拆行循环） */
  const stepActiveTable = (state: ActiveTableCursor): boolean => {
    const item = state.item
    const allowSplit = state.chunkCount < state.maxChunks
    if (state.mode === 'standalone') {
      if (state.queue.length === 0) {
        activeTable = null
        pendingBreak = { kind: 'flow' }
        idx += 1
        return true
      }
      const tblContentW = state.tblContentW!
      const tblContentH = state.tblContentH!
      const chunkCapLabel = state.isFirstChunk
        ? item.captionLabel
        : (item.captionLabel != null ? item.captionLabel + '（续）' : undefined)
      const chunkCapH = state.isFirstChunk ? state.capH : estimateTblCapH(chunkCapLabel, tblContentW)
      const chunkTopM = tblTopPxOf(chunkCapLabel, false)
      const avail = Math.max(60, tblContentH - chunkTopM - chunkCapH - state.tableChromeH - state.headerH)
      let used = 0
      const pageEntries: TableRowQueueEntry[] = []
      while (state.queue.length > 0) {
        const entry = state.queue[0]
        if (used + entry.height <= avail) {
          state.queue.shift()
          pageEntries.push(entry)
          used += entry.height
          continue
        }
        const remAvail = avail - used
        const isExtremeOnBlank = pageEntries.length === 0 && entry.height > avail
        if (allowSplit && (entry.height > state.effStyle.cantSplitMaxH || isExtremeOnBlank) && remAvail >= state.effStyle.minSplitRowH) {
          const split = splitOversizedTableRow({
            rowText: entry.row,
            rowCells: entry.cells,
            availHeightPx: remAvail,
            measureBase: {
              ...state.measureBase,
              headerRow: item.rows[0] ?? [],
              headerCells: item.cells?.[0],
              explicitRowHeightPt: entry.explicitRh,
            },
          })
          if (split != null) {
            pageEntries.push({
              origRowIdx: entry.origRowIdx,
              row: split.firstRow,
              cells: split.firstCells,
              height: split.firstRowH,
              explicitRh: null,
              isSplitCont: entry.isSplitCont,
            })
            used += split.firstRowH
            state.queue[0] = {
              origRowIdx: entry.origRowIdx,
              row: split.restRow,
              cells: split.restCells,
              height: split.restRowH,
              explicitRh: null,
              isSplitCont: true,
            }
            break
          }
        }
        break
      }
      if (pageEntries.length === 0 && state.queue.length > 0) {
        const forced = state.queue.shift()!
        pageEntries.push(forced)
        used += forced.height
      }
      bodyPages.push({
        kind: 'body',
        pageNum: 0,
        bodyPageNum: bodyPages.length + 1,
        paperSize: state.ruleSize!,
        orientation: state.ruleOrientation!,
        standaloneTable: true,
        softFlowTop: false,
        items: [buildTableChunkFromEntries(item, pageEntries, state.colWidthPcts, state.isFirstChunk, chunkCapLabel)],
      })
      state.isFirstChunk = false
      state.chunkCount += 1
      if (state.queue.length === 0) {
        activeTable = null
        pendingBreak = { kind: 'flow' }
        idx += 1
      } else if (stopBodyLimit != null && bodyPages.length >= stopBodyLimit) {
        activeTable = null
        pendingBreak = { kind: 'flow' }
        idx += 1
        return false
      }
      return true
    }

    // 常规流式跨页表格：每次仅切出并推入当前页 1 个分片
    const chunkCapLabel = state.isFirstChunk
      ? item.captionLabel
      : (item.captionLabel != null ? item.captionLabel + '（续）' : undefined)
    const chunkTopM = tblTopPxOf(chunkCapLabel, curItems.length === 0 && pendingBreak?.kind === 'flow')
    const chunkCapH = state.isFirstChunk ? state.capH : estimateTblCapH(chunkCapLabel, contentW)
    const avail = contentH - curY - chunkTopM - chunkCapH - state.tableChromeH - state.headerH
    let used = 0
    const pageEntries: TableRowQueueEntry[] = []
    while (state.queue.length > 0) {
      const entry = state.queue[0]
      if (used + entry.height <= avail) {
        state.queue.shift()
        pageEntries.push(entry)
        used += entry.height
        continue
      }
      const remAvail = avail - used
      const isExtremeOnBlank = pageEntries.length === 0 && curItems.length === 0 && entry.height > avail
      if (allowSplit && (entry.height > state.effStyle.cantSplitMaxH || isExtremeOnBlank) && remAvail >= state.effStyle.minSplitRowH) {
        const split = splitOversizedTableRow({
          rowText: entry.row,
          rowCells: entry.cells,
          availHeightPx: remAvail,
          measureBase: {
            ...state.measureBase,
            headerRow: item.rows[0] ?? [],
            headerCells: item.cells?.[0],
            explicitRowHeightPt: entry.explicitRh,
          },
        })
        if (split != null) {
          pageEntries.push({
            origRowIdx: entry.origRowIdx,
            row: split.firstRow,
            cells: split.firstCells,
            height: split.firstRowH,
            explicitRh: null,
            isSplitCont: entry.isSplitCont,
          })
          used += split.firstRowH
          state.queue[0] = {
            origRowIdx: entry.origRowIdx,
            row: split.restRow,
            cells: split.restCells,
            height: split.restRowH,
            explicitRh: null,
            isSplitCont: true,
          }
          break
        }
      }
      break
    }
    if (pageEntries.length === 0 && state.queue.length > 0) {
      if (curItems.length > 0) {
        flushBodyPage()
        if (stopBodyLimit != null && bodyPages.length >= stopBodyLimit) {
          activeTable = null
          idx += 1
          return false
        }
        return true
      }
      const forced = state.queue.shift()!
      pageEntries.push(forced)
      used += forced.height
    }
    const chunk = buildTableChunkFromEntries(item, pageEntries, state.colWidthPcts, state.isFirstChunk, chunkCapLabel)
    curItems.push(chunk)
    curY += chunkTopM + chunkCapH + state.tableChromeH + state.headerH + used + tblAfterPx
    state.isFirstChunk = false
    state.chunkCount += 1
    if (state.queue.length > 0) {
      flushBodyPage()
      if (stopBodyLimit != null && bodyPages.length >= stopBodyLimit) {
        activeTable = null
        idx += 1
        return false
      }
      return true
    }
    activeTable = null
    idx += 1
    return true
  }

  const stepNextBlock = (): boolean => {
    if (stopBodyLimit != null && bodyPages.length >= stopBodyLimit) return false
    if (activeTable != null) {
      return stepActiveTable(activeTable)
    }
    if (idx >= flatItems.length) return false
    const item = flatItems[idx]
    if (item.kind === 'pagebreak') {
      const nid = item.sourceNodeId ?? ''
      const ord = nid !== '' ? (directiveOrdinalByNode.get(nid) ?? 0) : undefined
      if (nid !== '' && ord != null) directiveOrdinalByNode.set(nid, ord + 1)
      flushBodyPage()
      pendingBreak = { kind: 'pagebreak', ...(nid !== '' ? { nodeId: nid, ordinal: ord } : {}) }
      idx += 1
      return true
    }
    if (item.kind === 'orientation') {
      const nid = item.sourceNodeId ?? ''
      const ord = nid !== '' ? (directiveOrdinalByNode.get(nid) ?? 0) : undefined
      if (nid !== '' && ord != null) directiveOrdinalByNode.set(nid, ord + 1)
      flushBodyPage()
      curOrientation = item.orientation
      curPaperSize = normalizeDocPaperSize(item.paperSize ?? basePaperSize)
      contentW = getContentW()
      contentH = getContentH()
      pendingBreak = { kind: 'orientation', ...(nid !== '' ? { nodeId: nid, ordinal: ord } : {}) }
      idx += 1
      return true
    }
    if (item.kind === 'heading') {
      // 链式标题 keepNext：循环合并整串连续多级标题 + 首个内容块最小起页高度，放不下则整串一起推入下一页
      const firstHs = headingStyleByLv.get(item.level)
      const isFirstPb = firstHs?.pageBreakBefore === true || (item.level === 1 && h1PageBreakDefault)
      const suppressChainTop = curItems.length === 0 && pendingBreak?.kind === 'flow' && !isFirstPb
      let chainEnd = idx
      let chainH = estimateHeadingH(item, suppressChainTop)
      while (chainEnd + 1 < flatItems.length) {
        const nextIt = flatItems[chainEnd + 1]
        if (nextIt.kind !== 'heading') break
        const nextHs = headingStyleByLv.get(nextIt.level)
        if (nextHs?.pageBreakBefore === true || (nextIt.level === 1 && h1PageBreakDefault)) break
        chainEnd += 1
        chainH += estimateHeadingH(nextIt, false)
      }
      const isChapterBreak = item.level === 1 && seenChapterCount >= 1 && h1PageBreakDefault
      const forceBreak = (firstHs?.pageBreakBefore === true || isChapterBreak) && curItems.length > 0
      const followNeed = estimateFirstContentMinH(flatItems[chainEnd + 1])
      const keepNextBreak = curItems.length > 0 && curY + chainH + followNeed > contentH
      if (forceBreak || keepNextBreak) {
        flushBodyPage()
        if (isChapterBreak) pendingBreak = { kind: 'auto-chapter' }
      }
      for (let k = idx; k <= chainEnd; k += 1) {
        const hIt = flatItems[k] as Extract<BodyRenderItem, { kind: 'heading' }>
        if (hIt.level === 1) seenChapterCount += 1
        const hStyle = headingStyleByLv.get(hIt.level)
        const hIsPb = hStyle?.pageBreakBefore === true || (hIt.level === 1 && h1PageBreakDefault)
        const suppressTop = curItems.length === 0 && pendingBreak?.kind === 'flow' && !hIsPb
        const hEst = estimateHeadingH(hIt, suppressTop)
        curItems.push(hIt)
        curY += hEst
      }
      idx = chainEnd + 1
      return true
    }
    if (item.kind === 'emptyHint') {
      const hEst = 28
      if (curItems.length > 0 && curY + hEst > contentH) flushBodyPage()
      curItems.push(item)
      curY += hEst
      idx += 1
      return true
    }
    if (item.kind === 'aiPlaceholder') {
      const topGap = (curItems.length === 0 && pendingBreak?.kind === 'flow') ? 0 : bodyMetrics.beforePx
      const hEst = Math.ceil(44 + topGap + bodyMetrics.afterPx)
      if (curItems.length > 0 && curY + hEst > contentH) flushBodyPage()
      const effTop = (curItems.length === 0 && pendingBreak?.kind === 'flow') ? 0 : bodyMetrics.beforePx
      curItems.push(item)
      curY += Math.ceil(44 + effTop + bodyMetrics.afterPx)
      idx += 1
      return true
    }
    if (item.kind === 'para') {
      const paraMetrics: BodyLineMetrics = (item.size != null || item.lineSpacing != null || item.firstLineIndent != null)
        ? {
          ...bodyMetrics,
          ...(item.size != null ? { fontSizePt: item.size, fontSizePx: item.size * PT_PX } : {}),
          ...(item.lineSpacing != null
            ? {
              lineHeightCss: wordAutoLineHeightCss(item.lineSpacing, item.font ?? effectiveBodyStyle.font),
              lineHeightPx: (item.size ?? bodyMetrics.fontSizePt) * PT_PX * wordAutoLineHeightValue(item.lineSpacing, item.font ?? effectiveBodyStyle.font),
            }
            : (item.size != null && effectiveBodyStyle.linePt == null
              ? { lineHeightPx: item.size * PT_PX * wordAutoLineHeightValue(effectiveBodyStyle.line ?? 1.5, item.font ?? effectiveBodyStyle.font) }
              : {})),
          ...(item.firstLineIndent != null ? { firstIndentChars: Math.max(0, item.firstLineIndent) } : {}),
        }
        : bodyMetrics
      const paraFontCss = item.font != null && item.font !== '' ? cssFontFamily(item.font, effectiveBodyStyle.westFont) : bodyFontCss
      const paraAlign = item.align ?? effectiveBodyStyle.align ?? 'justify'
      const paraMeasureOpts: ParaMeasureOpts = {
        fontFamily: paraFontCss,
        fontSizePt: paraMetrics.fontSizePt,
      }
      // 显式空段 / 纯空格段：保底占 1 行正文高度（与 doc-layout-measure 和 Word 空 <w:p> 对齐），绝不丢弃
      if (item.text.trim() === '') {
        const suppressTopBefore = curItems.length === 0 && pendingBreak?.kind === 'flow'
        const hBlank = measureParaHeightDom({
          text: item.text,
          contentW,
          fontFamily: paraFontCss,
          fontSizePt: paraMetrics.fontSizePt,
          fontSizePx: paraMetrics.fontSizePx,
          lineHeightCss: paraMetrics.lineHeightCss,
          lineHeightPx: paraMetrics.lineHeightPx,
          firstIndentChars: paraMetrics.firstIndentChars,
          align: paraAlign,
          beforePx: paraMetrics.beforePx,
          afterPx: paraMetrics.afterPx,
          isPageTop: suppressTopBefore,
          continued: false,
          splitBottom: false,
          measureOpts: paraMeasureOpts,
        })
        const hBlankFit = Math.max(0, hBlank - paraMetrics.afterPx)
        if (curItems.length > 0 && curY + hBlankFit > contentH) {
          flushBodyPage()
          if (stopBodyLimit != null && bodyPages.length >= stopBodyLimit) return false
        }
        curItems.push({ ...item, paraCharOffset: 0 })
        curY += Math.min(hBlank, contentH)
        idx += 1
        return true
      }
      // 若本段紧随 1 条及以上 orientation/pagebreak 控制块后紧接无首行缩进续段（firstLineIndent === 0 且本段未显式设 0，
      // 或本段未以句末终结标点收尾），则视为跨页分节从自然段中间截断的前半段，末片标记 splitBottom: true 以保持末行两端对齐
      let hasCtrlAfter = false
      let afterCtrlIdx = idx + 1
      while (
        afterCtrlIdx < flatItems.length
        && (flatItems[afterCtrlIdx].kind === 'orientation' || flatItems[afterCtrlIdx].kind === 'pagebreak')
      ) {
        hasCtrlAfter = true
        afterCtrlIdx += 1
      }
      const afterCtrlItem = hasCtrlAfter && afterCtrlIdx < flatItems.length ? flatItems[afterCtrlIdx] : undefined
      const isSplitBeforeCtrl = afterCtrlItem?.kind === 'para'
        && (
          (afterCtrlItem.firstLineIndent === 0 && item.firstLineIndent !== 0)
          || !/[。！？.!?;；]$/.test(
            stripInlineFormatMd(item.text)
              .replace(/〖\/?(?:粗|色(?::#[0-9a-fA-F]{3,6})?)〗|【\/?粗】/g, '')
              .trimEnd(),
          )
        )
      // 长段落跨页自然折断（对齐 OOXML <w:widowControl w:val="0"/>：允许本页底端留 1 行、次页续段留 1 行；富文本标签页尾闭合+下页续开）
      let remText = item.text
      let isContinued = false
      let charOffsetAcc = 0
      let guard = 0
      while (remText.trim() !== '' && guard < 30) {
        if (stopBodyLimit != null && bodyPages.length >= stopBodyLimit) break
        guard += 1
        const suppressTopBefore = curItems.length === 0 && pendingBreak?.kind === 'flow'
        const curIndent = isContinued ? 0 : paraMetrics.firstIndentChars
        const hEstFull = measureParaHeightDom({
          text: remText,
          contentW,
          fontFamily: paraFontCss,
          fontSizePt: paraMetrics.fontSizePt,
          fontSizePx: paraMetrics.fontSizePx,
          lineHeightCss: paraMetrics.lineHeightCss,
          lineHeightPx: paraMetrics.lineHeightPx,
          firstIndentChars: curIndent,
          align: paraAlign,
          beforePx: paraMetrics.beforePx,
          afterPx: paraMetrics.afterPx,
          isPageTop: suppressTopBefore,
          continued: isContinued,
          splitBottom: isSplitBeforeCtrl,
          measureOpts: paraMeasureOpts,
        })
        const hEstFit = Math.max(0, hEstFull - (isSplitBeforeCtrl ? 0 : paraMetrics.afterPx))
        if (curY + hEstFit <= contentH) {
          curItems.push({
            ...item,
            text: remText,
            ...(isContinued ? { continued: true, paraCharOffset: charOffsetAcc } : { paraCharOffset: 0 }),
            ...(isSplitBeforeCtrl ? { splitBottom: true } : {}),
          })
          curY += hEstFull
          break
        }
        const topGap = (isContinued || suppressTopBefore) ? 0 : paraMetrics.beforePx
        const availForLines = contentH - curY - topGap
        const maxLines = Math.floor(availForLines / paraMetrics.lineHeightPx)
        if (maxLines >= 1) {
          const split = measureAndSplitParaDom({
            text: remText,
            maxLines,
            contentW,
            fontFamily: paraFontCss,
            fontSizePt: paraMetrics.fontSizePt,
            fontSizePx: paraMetrics.fontSizePx,
            lineHeightCss: paraMetrics.lineHeightCss,
            lineHeightPx: paraMetrics.lineHeightPx,
            firstIndentChars: curIndent,
            align: paraAlign,
            minFirstLines: 1,
            minRestLines: 1,
            measureOpts: paraMeasureOpts,
          })
          if (split != null) {
            const firstH = split.firstHeightPx != null
              ? split.firstHeightPx + topGap
              : measureParaHeightDom({
                text: split.first,
                contentW,
                fontFamily: paraFontCss,
                fontSizePt: paraMetrics.fontSizePt,
                fontSizePx: paraMetrics.fontSizePx,
                lineHeightCss: paraMetrics.lineHeightCss,
                lineHeightPx: paraMetrics.lineHeightPx,
                firstIndentChars: curIndent,
                align: paraAlign,
                beforePx: paraMetrics.beforePx,
                afterPx: paraMetrics.afterPx,
                isPageTop: suppressTopBefore,
                continued: isContinued,
                splitBottom: true,
                measureOpts: paraMeasureOpts,
              })
            curItems.push({
              ...item,
              text: split.first,
              ...(isContinued ? { continued: true } : {}),
              paraCharOffset: charOffsetAcc,
              splitBottom: true,
            })
            curY += firstH
            flushBodyPage()
            if (stopBodyLimit != null && bodyPages.length >= stopBodyLimit) break
            charOffsetAcc += split.plainAdvance
            remText = split.rest
            isContinued = true
            continue
          }
        }
        if (curItems.length > 0) {
          flushBodyPage()
          if (stopBodyLimit != null && bodyPages.length >= stopBodyLimit) break
          continue
        }
        curItems.push({
          ...item,
          text: remText,
          ...(isContinued ? { continued: true, paraCharOffset: charOffsetAcc } : { paraCharOffset: 0 }),
          ...(isSplitBeforeCtrl ? { splitBottom: true } : {}),
        })
        curY += Math.min(hEstFull, contentH)
        break
      }
      idx += 1
      return true
    }
    if (item.kind === 'image') {
      const matchedRule = matchStandalonePageRule('image', item.caption, item.path, format?.image?.pageRules)
      if (matchedRule != null && matchedRule.ownPage !== false) {
        flushBodyPage()
        if (stopBodyLimit != null && bodyPages.length >= stopBodyLimit) return false
        bodyPages.push({
          kind: 'body',
          pageNum: 0,
          bodyPageNum: bodyPages.length + 1,
          paperSize: matchedRule.size,
          orientation: matchedRule.orientation,
          standaloneImage: true,
          softFlowTop: false,
          items: [item],
        })
        pendingBreak = { kind: 'flow' }
        idx += 1
        return true
      }
      const hEst = estimateImageH(item, curItems.length === 0 && pendingBreak?.kind === 'flow')
      if (curItems.length > 0 && curY + hEst > contentH) flushBodyPage()
      const finalEst = estimateImageH(item, curItems.length === 0 && pendingBreak?.kind === 'flow')
      curItems.push(item)
      curY += finalEst
      idx += 1
      return true
    }
    if (item.kind === 'table') {
      if (item.rows.length === 0) {
        idx += 1
        return true
      }
      const matchedRule = matchStandalonePageRule('table', item.caption, undefined, format?.image?.pageRules)
      if (matchedRule != null && matchedRule.ownPage !== false) {
        flushBodyPage()
        if (stopBodyLimit != null && bodyPages.length >= stopBodyLimit) return false
        const { widthPx: rulePgW, heightPx: rulePgH } = resolvePaperSizePx(matchedRule.size, matchedRule.orientation)
        const tblContentW = Math.max(320, rulePgW - mLeft - mRight)
        const tblContentH = Math.max(480, rulePgH - mTop - mBot - 2)
        const capH = estimateTblCapH(item.captionLabel, tblContentW)
        const standaloneTopM = tblTopPxOf(item.captionLabel, false)
        const ruleRefWidthCm = getRefWidthCm(matchedRule.orientation, matchedRule.size)
        const { colWidthPcts, rowHeights: allRowHeights, tableChromeH, measureBase, effStyle } = measureTableLayout(item, tblContentW, ruleRefWidthCm)
        const headerH = allRowHeights[0] ?? 24
        const dataHeights = allRowHeights.slice(1)
        const totalH = standaloneTopM + capH + tableChromeH + headerH + dataHeights.reduce((s, x) => s + x, 0)
        const pushStandaloneTablePage = (tblChunk: TableSliceBlock): void => {
          bodyPages.push({
            kind: 'body',
            pageNum: 0,
            bodyPageNum: bodyPages.length + 1,
            paperSize: matchedRule.size,
            orientation: matchedRule.orientation,
            standaloneTable: true,
            softFlowTop: false,
            items: [tblChunk],
          })
        }
        if (totalH <= tblContentH || item.rows.length <= 1) {
          pushStandaloneTablePage({ ...item, colWidthPcts })
          pendingBreak = { kind: 'flow' }
          idx += 1
          return true
        }
        const queue = buildTableRowQueue(item, dataHeights)
        activeTable = {
          mode: 'standalone',
          item,
          colWidthPcts,
          tableChromeH,
          headerH,
          capH,
          measureBase,
          effStyle,
          queue,
          totalDataRows: Math.max(1, queue.length),
          isFirstChunk: true,
          chunkCount: 0,
          maxChunks: Math.max(64, item.rows.length * 8),
          ruleSize: matchedRule.size,
          ruleOrientation: matchedRule.orientation,
          tblContentW,
          tblContentH,
        }
        return stepActiveTable(activeTable)
      }
      const capH = estimateTblCapH(item.captionLabel, contentW)
      const refWidthCm = getRefWidthCm(curOrientation)
      const { colWidthPcts, rowHeights: allRowHeights, tableChromeH, measureBase, effStyle } = measureTableLayout(item, contentW, refWidthCm)
      const headerH = allRowHeights[0] ?? 24
      const dataHeights = allRowHeights.slice(1)
      const dataSum = dataHeights.reduce((s, x) => s + x, 0)
      const tblTopM = tblTopPxOf(item.captionLabel, curItems.length === 0 && pendingBreak?.kind === 'flow')
      const tblBotM = tblAfterPx
      const bodyCoreH = capH + tableChromeH + headerH + dataSum
      const sizedItem: TableSliceBlock = { ...item, colWidthPcts }

      if (curY + tblTopM + bodyCoreH <= contentH) {
        curItems.push(sizedItem)
        curY += tblTopM + bodyCoreH + tblBotM
        idx += 1
        return true
      }
      // 真 Word OOXML 口径：只要当前页剩余空间放得下「表注 + 表头 + 首行最小起排高度（短行整行 / >8 行超长行 >=2 行）+ 上边距」，即在本页起排并跨页续排
      const firstRowStartH = item.rows.length > 1
        ? minFirstDataRowStartH(dataHeights[0] ?? 24, item.rowHeights?.[1], effStyle)
        : 0
      const minStartNeed = tblTopM + capH + tableChromeH + headerH + firstRowStartH
      if (curItems.length > 0 && curY + minStartNeed > contentH) {
        flushBodyPage()
        if (stopBodyLimit != null && bodyPages.length >= stopBodyLimit) return false
      }
      // 若换页后整表已经能一页放下，直接整表放入
      const nextTopM = tblTopPxOf(item.captionLabel, curItems.length === 0 && pendingBreak?.kind === 'flow')
      if (curY + nextTopM + bodyCoreH <= contentH) {
        curItems.push(sizedItem)
        curY += nextTopM + bodyCoreH + tblBotM
        idx += 1
        return true
      }
      const queue = buildTableRowQueue(item, dataHeights)
      activeTable = {
        mode: 'flow',
        item,
        colWidthPcts,
        tableChromeH,
        headerH,
        capH,
        measureBase,
        effStyle,
        queue,
        totalDataRows: Math.max(1, queue.length),
        isFirstChunk: true,
        chunkCount: 0,
        maxChunks: Math.max(64, item.rows.length * 8),
      }
      return stepActiveTable(activeTable)
    }
    idx += 1
    return true
  }

  const getProgress = (): DocPreviewPaginatorProgress => {
    const clampedIdx = Math.min(idx, flatItems.length)
    let doneWeight = prefixWeights[clampedIdx] ?? 0
    if (activeTable != null && clampedIdx < flatItems.length) {
      const curW = itemWeights[clampedIdx] ?? 1
      const totalData = Math.max(1, activeTable.totalDataRows)
      const remaining = Math.min(totalData, activeTable.queue.length)
      const ratio = Math.max(0, Math.min(0.99, (totalData - remaining) / totalData))
      doneWeight += curW * ratio
    }
    return {
      done: clampedIdx,
      total: flatItems.length,
      doneWeight: Math.min(totalWeight, doneWeight),
      totalWeight,
    }
  }

  const finalize = (): { pages: SimPage[]; pageByNodeId: Map<string, number> } => {
    if (!flushedFinal) {
      flushedFinal = true
      if (stopBodyLimit == null || bodyPages.length < stopBodyLimit) flushBodyPage()
    }

  // 4. 目录页 + 图目录页 + 表目录页（先估算页数再回填精确正文页码）
  const effTocEnabled = format?.toc?.enabled ?? spec.toc.enabled
  const effTocMaxLevel = format?.toc?.maxLevel ?? spec.toc.maxLevel ?? 3
  const effTocTitle = (format?.toc?.title != null && format.toc.title.trim() !== '') ? format.toc.title : (spec.toc.title || '目　录')
  const effLofTitle = (format?.toc?.listOfFiguresTitle != null && format.toc.listOfFiguresTitle.trim() !== '') ? format.toc.listOfFiguresTitle : '图目录'
  const effLotTitle = (format?.toc?.listOfTablesTitle != null && format.toc.listOfTablesTitle.trim() !== '') ? format.toc.listOfTablesTitle : '表目录'
  const tocCandidates = effTocEnabled
    ? tocItems.filter((t) => !t.isFigure && t.level <= effTocMaxLevel)
    : []
  const tocContentH = resolvePaperSizePx(basePaperSize, baseOrientation).heightPx - mTop - mBot
  const tocPerPage = Math.max(12, Math.floor((tocContentH - 56) / 33))
  const tocPageCount = tocCandidates.length > 0 ? Math.ceil(tocCandidates.length / tocPerPage) : 0

  const figEntriesRaw: Array<{ id: string; title: string; bodyPageNum: number }> = []
  const tblEntriesRaw: Array<{ id: string; title: string; bodyPageNum: number }> = []
  if (stopBodyLimit == null) {
    for (const bp of bodyPages) {
      for (let bi = 0; bi < bp.items.length; bi += 1) {
        const it = bp.items[bi]
        if (it.kind === 'image' && it.captionLabel != null && it.captionLabel.trim() !== '') {
          figEntriesRaw.push({ id: 'fig-' + String(bp.bodyPageNum) + '-' + String(bi), title: it.captionLabel.trim(), bodyPageNum: bp.bodyPageNum })
        } else if (it.kind === 'table' && it.continued !== true && it.captionLabel != null && it.captionLabel.trim() !== '') {
          tblEntriesRaw.push({ id: 'tbl-' + String(bp.bodyPageNum) + '-' + String(bi), title: it.captionLabel.trim(), bodyPageNum: bp.bodyPageNum })
        }
      }
    }
  } else if (preserveFrontMatter) {
    const knownFigPages: number[] = []
    const knownTblPages: number[] = []
    for (const bp of bodyPages) {
      for (let bi = 0; bi < bp.items.length; bi += 1) {
        const it = bp.items[bi]
        if (it.kind === 'image' && it.captionLabel != null && it.captionLabel.trim() !== '') {
          knownFigPages.push(bp.bodyPageNum)
        } else if (it.kind === 'table' && it.continued !== true && it.captionLabel != null && it.captionLabel.trim() !== '') {
          knownTblPages.push(bp.bodyPageNum)
        }
      }
    }
    let figIdx = 0
    let tblIdx = 0
    for (let fi = 0; fi < flatItems.length; fi += 1) {
      const it = flatItems[fi]
      if (it.kind === 'image' && it.captionLabel != null && it.captionLabel.trim() !== '') {
        const bpNum = figIdx < knownFigPages.length ? knownFigPages[figIdx] : 0
        figEntriesRaw.push({ id: 'fig-full-' + String(figIdx), title: it.captionLabel.trim(), bodyPageNum: bpNum })
        figIdx += 1
      } else if (it.kind === 'table' && it.rows.length > 0 && it.captionLabel != null && it.captionLabel.trim() !== '') {
        const bpNum = tblIdx < knownTblPages.length ? knownTblPages[tblIdx] : 0
        tblEntriesRaw.push({ id: 'tbl-full-' + String(tblIdx), title: it.captionLabel.trim(), bodyPageNum: bpNum })
        tblIdx += 1
      }
    }
  }
  const wantLof = format?.toc?.listOfFigures === true && figEntriesRaw.length > 0
  const wantLot = format?.toc?.listOfTables === true && tblEntriesRaw.length > 0
  const lofPageCount = wantLof ? Math.ceil(figEntriesRaw.length / tocPerPage) : 0
  const lotPageCount = wantLot ? Math.ceil(tblEntriesRaw.length / tocPerPage) : 0

  const pages: SimPage[] = []
  for (const cp of coverPages) {
    cp.pageNum = pages.length + 1
    pages.push(cp)
  }

  let tocSecCursor = 0
  const tocStartIdx = pages.length
  for (let p = 0; p < tocPageCount; p += 1) {
    pages.push({
      kind: 'toc',
      tocKind: 'main',
      pageNum: pages.length + 1,
      paperSize: basePaperSize,
      orientation: baseOrientation,
      tocSecIdx: tocSecCursor++,
      title: effTocTitle,
      entries: [],
      isFirst: p === 0,
    })
  }
  const lofStartIdx = pages.length
  for (let p = 0; p < lofPageCount; p += 1) {
    pages.push({
      kind: 'toc',
      tocKind: 'lof',
      pageNum: pages.length + 1,
      paperSize: basePaperSize,
      orientation: baseOrientation,
      tocSecIdx: tocSecCursor++,
      title: effLofTitle,
      entries: [],
      isFirst: p === 0,
    })
  }
  const lotStartIdx = pages.length
  for (let p = 0; p < lotPageCount; p += 1) {
    pages.push({
      kind: 'toc',
      tocKind: 'lot',
      pageNum: pages.length + 1,
      paperSize: basePaperSize,
      orientation: baseOrientation,
      tocSecIdx: tocSecCursor++,
      title: effLotTitle,
      entries: [],
      isFirst: p === 0,
    })
  }

  const pageByNodeId = new Map<string, number>()
  for (const bp of bodyPages) {
    bp.pageNum = pages.length + 1
    pages.push(bp)
    for (const it of bp.items) {
      if (it.kind === 'heading' && it.anchorId != null && !pageByNodeId.has(it.anchorId)) {
        pageByNodeId.set(it.anchorId, bp.pageNum)
      }
      if (it.sourceNodeId != null && !pageByNodeId.has(it.sourceNodeId)) {
        pageByNodeId.set(it.sourceNodeId, bp.pageNum)
      }
    }
  }

  // 回填目录页、图目录页、表目录页条目与页码（提前截断重排模式跳过冗余全书目录回填；首屏先行模式按全量结构回填）
  const bodyOffset = coverPages.length + tocPageCount + lofPageCount + lotPageCount
  if ((stopBodyLimit == null || preserveFrontMatter) && tocPageCount > 0) {
    for (let p = 0; p < tocPageCount; p += 1) {
      const slice = tocCandidates.slice(p * tocPerPage, (p + 1) * tocPerPage)
      const tocPage = pages[tocStartIdx + p] as TocPage
      tocPage.entries = slice.map((t) => {
        const rawAbsP = pageByNodeId.get(t.id)
        const pageNum = rawAbsP != null
          ? Math.max(1, rawAbsP - bodyOffset)
          : (stopBodyLimit == null ? 1 : 0)
        return {
          id: t.id,
          level: t.level,
          title: t.title,
          headingNum: t.headingNum,
          pageNum,
        }
      })
    }
  }
  if (lofPageCount > 0) {
    for (let p = 0; p < lofPageCount; p += 1) {
      const slice = figEntriesRaw.slice(p * tocPerPage, (p + 1) * tocPerPage)
      const lofPage = pages[lofStartIdx + p] as TocPage
      lofPage.entries = slice.map((f) => ({
        id: f.id,
        level: 1,
        title: f.title,
        headingNum: '',
        pageNum: f.bodyPageNum,
        ...(f.bodyPageNum > 0 ? { targetPage: bodyOffset + f.bodyPageNum } : {}),
      }))
    }
  }
  if (lotPageCount > 0) {
    for (let p = 0; p < lotPageCount; p += 1) {
      const slice = tblEntriesRaw.slice(p * tocPerPage, (p + 1) * tocPerPage)
      const lotPage = pages[lotStartIdx + p] as TocPage
      lotPage.entries = slice.map((t) => ({
        id: t.id,
        level: 1,
        title: t.title,
        headingNum: '',
        pageNum: t.bodyPageNum,
        ...(t.bodyPageNum > 0 ? { targetPage: bodyOffset + t.bodyPageNum } : {}),
      }))
    }
  }

  return { pages, pageByNodeId }
  }

  return { stepNextBlock, getProgress, finalize }
}

/** 将预览 DocSpec 切分为仿真 A4 纸页（封面页 / 目录页 / 正文页，支持杜绝孤儿标题 keepNext 与超长表跨页重复表头） */
export function paginateDocPreview(
  spec: DocPreviewSpec,
  tocItems: DocPreviewTocItem[],
  nodeStates: Record<string, DocPreviewNodeState>,
  coverPreviewLines: CoverPreviewLineLite[],
  dir: string,
  format?: DocFormatRecord | null,
  measuredImgDims?: Readonly<Record<string, { widthPx: number; heightPx: number }>> | null,
  opts?: DocPreviewPaginateOpts | null,
): { pages: SimPage[]; pageByNodeId: Map<string, number> } {
  const paginator = createDocPreviewPaginator(
    spec,
    tocItems,
    nodeStates,
    coverPreviewLines,
    dir,
    format,
    measuredImgDims,
    opts,
  )
  while (paginator.stepNextBlock()) {
    // 同步推进全部正文块装箱
  }
  return paginator.finalize()
}

/**
 * 时间片分帧异步分页驱动（与 `paginateDocPreview` 共享 `createDocPreviewPaginator` 100% 逐页逐项等价）：
 *  - 跳过步骤 2.5 同步批量预热（默认由前置 `preMeasureDocLayoutAsync` 分帧预热，未预热场景仍安全按需测量）；
 *  - 每推进一块检查单帧预算 `frameBudgetMs`（默认 16ms），超预算即让出事件循环并汇报单调进度，
 *    确保大文档分页期间主线程始终可及时绘制进度帧并响应关闭/返回手势。
 */
export async function paginateDocPreviewAsync(
  spec: DocPreviewSpec,
  tocItems: DocPreviewTocItem[],
  nodeStates: Record<string, DocPreviewNodeState>,
  coverPreviewLines: CoverPreviewLineLite[],
  dir: string,
  format?: DocFormatRecord | null,
  measuredImgDims?: Readonly<Record<string, { widthPx: number; heightPx: number }>> | null,
  opts?: DocPreviewAsyncPaginateOpts | null,
): Promise<{
  pages: SimPage[]
  pageByNodeId: Map<string, number>
  cancelled: boolean
  yieldCount: number
}> {
  if (opts?.isCancelled?.() === true) {
    return { pages: [], pageByNodeId: new Map(), cancelled: true, yieldCount: 0 }
  }
  const paginator = createDocPreviewPaginator(
    spec,
    tocItems,
    nodeStates,
    coverPreviewLines,
    dir,
    format,
    measuredImgDims,
    {
      ...(opts?.stopAfterBodyPageCount != null ? { stopAfterBodyPageCount: opts.stopAfterBodyPageCount } : {}),
      ...(opts?.preserveFrontMatterPageCount === true ? { preserveFrontMatterPageCount: true } : {}),
      ...(opts?.sharedTableInputCache != null ? { sharedTableInputCache: opts.sharedTableInputCache } : {}),
      skipSyncPreMeasure: true,
    },
  )
  const frameBudgetMs = Math.max(0, Number.isFinite(opts?.frameBudgetMs) ? Number(opts?.frameBudgetMs) : 16)
  const yieldTurn = opts?.yieldTurn ?? createFastYieldTurn()
  const nowMs = (): number => (
    typeof performance !== 'undefined' && typeof performance.now === 'function'
      ? performance.now()
      : Date.now()
  )

  let yieldCount = 0
  let lastPercent = 0
  let sliceStart = nowMs()

  while (paginator.stepNextBlock()) {
    if (opts?.isCancelled?.() === true) {
      return { pages: [], pageByNodeId: new Map(), cancelled: true, yieldCount }
    }
    const prog = paginator.getProgress()
    if ((prog.done < prog.total || prog.doneWeight < prog.totalWeight) && nowMs() - sliceStart >= frameBudgetMs) {
      const rawPct = prog.totalWeight > 0
        ? Math.min(99, Math.max(0, Math.floor((prog.doneWeight / prog.totalWeight) * 100)))
        : (prog.total > 0 ? Math.min(99, Math.max(0, Math.floor((prog.done / prog.total) * 100))) : 99)
      const percent = Math.max(lastPercent, rawPct)
      lastPercent = percent
      opts?.onProgress?.({ done: prog.done, total: prog.total, percent })
      yieldCount += 1
      await yieldTurn()
      if (opts?.isCancelled?.() === true) {
        return { pages: [], pageByNodeId: new Map(), cancelled: true, yieldCount }
      }
      sliceStart = nowMs()
    }
  }

  if (opts?.isCancelled?.() === true) {
    return { pages: [], pageByNodeId: new Map(), cancelled: true, yieldCount }
  }
  if (nowMs() - sliceStart >= frameBudgetMs && yieldCount > 0) {
    const preFinProg = paginator.getProgress()
    const preFinPct = Math.max(lastPercent, 99)
    lastPercent = preFinPct
    opts?.onProgress?.({ done: preFinProg.done, total: preFinProg.total, percent: preFinPct })
    yieldCount += 1
    await yieldTurn()
    if (opts?.isCancelled?.() === true) {
      return { pages: [], pageByNodeId: new Map(), cancelled: true, yieldCount }
    }
  }
  const result = paginator.finalize()
  const finalProg = paginator.getProgress()
  opts?.onProgress?.({ done: finalProg.total, total: finalProg.total, percent: 100 })
  return { ...result, cancelled: false, yieldCount }
}

/**
 * 与 `paginateDocPreview` 步骤 2.5 100% 同源的离屏测高任务收集器：
 *  - 覆盖普通段落、标题、常规表与命中独立横版/A3 分页规则的宽表；
 *  - 不触发任何同步 DOM 测量或分页装箱，供移动端时间片分帧异步预热与单元测试直接复用。
 */
export function collectPreviewPreMeasureTasks(
  spec: DocPreviewSpec,
  tocItems: DocPreviewTocItem[],
  nodeStates: Record<string, DocPreviewNodeState>,
  dir: string,
  format?: DocFormatRecord | null,
  opts?: {
    sharedTableInputCache?: WeakMap<object, Map<string, unknown>>
    stopAfterBodyPageCount?: number
  } | null,
): {
  paras: ParaBatchTask[]
  headings: HeadingBatchTask[]
  tables: TableRowMeasureInput[]
} {
  const bundle: {
    paras: ParaBatchTask[]
    headings: HeadingBatchTask[]
    tables: TableRowMeasureInput[]
  } = {
    paras: [],
    headings: [],
    tables: [],
  }
  paginateDocPreview(spec, tocItems, nodeStates, [], dir, format, null, {
    collectPreMeasureOnly: bundle,
    ...(opts?.stopAfterBodyPageCount != null ? { stopAfterBodyPageCount: opts.stopAfterBodyPageCount } : {}),
    ...(opts?.sharedTableInputCache != null ? { sharedTableInputCache: opts.sharedTableInputCache } : {}),
  })
  return bundle
}

/**
 * 渲染合并单元格表格（正文表）。
 *
 * 2026-12-03（方案 A）：边框/表头底纹/对齐/行距统一走 `doc-render.ts` 的 `tableBorderStylesOf`，
 * 与「格式管理 A4 预览」「节点正文预览」同一口径；传入 `tblFormat`（当前生效格式的 table 配置）时，
 * 表头底纹、表头加粗/对齐、表体对齐、表内字体/字号/行距都按格式渲染，否则退回 spec.styles.tableText。
 */
export function renderRichWithFindMarks(
  text: string,
  query: string,
  caseSensitive: boolean,
  activeOccIdx: number | null,
  keyPrefix: string,
): unknown {
  if (query === '' || text === '') return renderInlineRich(text)
  const hay = caseSensitive ? text : text.toLowerCase()
  const needle = caseSensitive ? query : query.toLowerCase()
  let first = hay.indexOf(needle)
  if (first < 0) return renderInlineRich(text)
  const nodes: unknown[] = []
  let pos = 0
  let occ = 0
  while (first >= 0) {
    if (first > pos) {
      nodes.push(h('span', { key: keyPrefix + '-t' + String(occ) }, renderInlineRich(text.slice(pos, first))))
    }
    const matched = text.slice(first, first + needle.length)
    nodes.push(h('mark', {
      key: keyPrefix + '-m' + String(occ),
      className: 'sw-ap-mark' + (activeOccIdx === occ ? ' cur' : ''),
    }, matched))
    occ += 1
    pos = first + needle.length
    first = hay.indexOf(needle, pos)
  }
  if (pos < text.length) {
    nodes.push(h('span', { key: keyPrefix + '-tail' }, renderInlineRich(text.slice(pos))))
  }
  return nodes
}

export function findPolishMatchRange(rawMd: string, needle: string): [number, number] | null {
  const cleanNeedle = needle.trim()
  if (cleanNeedle === '' || rawMd === '') return null
  const direct = rawMd.indexOf(cleanNeedle)
  if (direct >= 0) return [direct, direct + cleanNeedle.length]
  let clean = ''
  const map: number[] = []
  let i = 0
  while (i < rawMd.length) {
    if (rawMd.startsWith('〖粗〗', i) || rawMd.startsWith('【粗】', i)) { i += 3; continue }
    if (rawMd.startsWith('〖/粗〗', i) || rawMd.startsWith('【/粗】', i)) { i += 4; continue }
    if (rawMd.startsWith('**', i) || rawMd.startsWith('~~', i) || rawMd.startsWith('__', i)) { i += 2; continue }
    if (rawMd.startsWith('<u>', i)) { i += 3; continue }
    if (rawMd.startsWith('</u>', i)) { i += 4; continue }
    if (rawMd[i] === '*') { i += 1; continue }
    clean += rawMd[i]
    map.push(i)
    i += 1
  }
  const hit = clean.indexOf(cleanNeedle)
  if (hit < 0 || hit + cleanNeedle.length - 1 >= map.length) return null
  return [map[hit], map[hit + cleanNeedle.length - 1] + 1]
}

export function renderRichWithPolishLock(
  text: string,
  polishSelected: string,
  busy: boolean,
  keyPrefix: string,
  fallback: (t: string) => unknown,
): unknown {
  const range = findPolishMatchRange(text, polishSelected)
  if (range == null) return fallback(text)
  const [s, e] = range
  const nodes: unknown[] = []
  if (s > 0) nodes.push(h('span', { key: keyPrefix + '-ppre' }, fallback(text.slice(0, s))))
  nodes.push(
    h('mark', {
      key: keyPrefix + '-plock',
      className: 'sw-polish-lock' + (busy ? ' is-busy' : ''),
    },
      renderInlineRich(text.slice(s, e)),
      busy ? h('span', { className: 'sw-polish-lock-tag' }, h('span', { className: 'sw-spin' }), '润色中') : null,
    ),
  )
  if (e < text.length) nodes.push(h('span', { key: keyPrefix + '-ppost' }, fallback(text.slice(e))))
  return nodes
}

/** 只读预览态下为含 anchorQuote（>=4字）的未处理批注注入温和下划线高亮 <mark>（编辑态绝不调用） */
export function renderRichWithCommentAnchors(
  text: string,
  nodeId: string,
  comments: readonly ProjectCommentView[],
  pulseKey: string,
  keyPrefix: string,
  onClickAnchor: (nodeId: string, commentKey: string) => void,
): unknown {
  if (text === '' || comments.length === 0) return renderInlineRich(text)
  const spans: Array<{ start: number; end: number; key: string; title: string }> = []
  for (const c of comments) {
    const q = c.anchorQuote.trim()
    if (q.length < 4) continue
    const range = findPolishMatchRange(text, q)
    if (range == null) continue
    const [start, end] = range
    if (end <= start) continue
    if (spans.some((s) => !(end <= s.start || start >= s.end))) continue
    const cmtKey = c.roundId + ':' + c.itemId
    const prefix = c.author !== '' ? c.author + '：' : ''
    spans.push({ start, end, key: cmtKey, title: prefix + c.text })
  }
  if (spans.length === 0) return renderInlineRich(text)
  spans.sort((a, b) => a.start - b.start)
  const nodes: unknown[] = []
  let cur = 0
  for (let i = 0; i < spans.length; i += 1) {
    const sp = spans[i]
    if (sp.start > cur) {
      nodes.push(h('span', { key: keyPrefix + '-t-' + String(i) }, renderInlineRich(text.slice(cur, sp.start))))
    }
    const isPulse = pulseKey === sp.key
    nodes.push(h('mark', {
      key: keyPrefix + '-cm-' + String(i),
      className: 'sw-ap-cmt-anchor' + (isPulse ? ' pulse' : ''),
      'data-cmt-id': sp.key,
      title: sp.title,
      onClick: (e: { stopPropagation(): void }) => {
        e.stopPropagation()
        onClickAnchor(nodeId, sp.key)
      },
    }, renderInlineRich(text.slice(sp.start, sp.end))))
    cur = sp.end
  }
  if (cur < text.length) {
    nodes.push(h('span', { key: keyPrefix + '-tail' }, renderInlineRich(text.slice(cur))))
  }
  return nodes
}

export interface PreviewFindHit {
  pageNum: number
  nodeId: string
  blockIdx: number
  occInBlock: number
  cellKey?: string
  /** 节点主标题（非正文草稿内） */
  isNodeHeading?: boolean
  /** SVG 图内文字或非正文内容 */
  isSvgText?: boolean
  /** 所在块/单元格的可见文本（用于单处替换上下文定位） */
  blockText?: string
  /** 该命中在所属节点正文中的 0-based 顺序号（不含节点主标题） */
  occInNode?: number
  /** 该命中是否由草稿池实时文本计算得出 */
  fromDraft?: boolean
}

export function renderSimTable(
  rows: string[][],
  cells: TableCellSpec[][] | undefined,
  colAligns: TableColAlign[] | undefined,
  borderless: boolean,
  keyPrefix: string,
  threeLine = false,
  tableStyle?: Record<string, string | number>,
  colWidthPcts?: string[],
  tblFormat?: DocFormatRecord['table'] | null,
  rowHeights?: Array<number | null>,
  findHl?: { query: string; caseSensitive: boolean; activeCellKey: string | null; activeOcc: number | null } | null,
  tableWidthPct?: number | null,
  tableOverrides?: { fontSize?: number; style?: TableStylePreset } | null,
): unknown {
  const grid: TableCellSpec[][] = cells ?? rows.map((r) => r.map((text) => ({ text })))
  const rowSpanOf = (r: number, c: number): number => {
    if (grid[r]?.[c]?.vmerge !== 'restart') return 1
    let n = 1
    while (grid[r + n]?.[c]?.vmerge === 'continue') n += 1
    return n
  }
  const hasCols = colWidthPcts != null && colWidthPcts.length > 0
  const preset: TableStylePreset = borderless
    ? 'borderless'
    : (tableOverrides?.style ?? tblFormat?.style ?? (threeLine ? 'threeLine' : 'doubleOuter'))
  const effectiveBorderless = preset === 'borderless'
  const borders = tableBorderStylesOf(preset)
  const fmtFont = tblFormat != null ? cssFontFamily(tblFormat.font, tblFormat.westFont) : undefined
  const effTableFontSize = (
    tableOverrides?.fontSize != null
    && Number.isFinite(tableOverrides.fontSize)
    && tableOverrides.fontSize > 0
  )
    ? String(tableOverrides.fontSize) + 'pt'
    : (tblFormat?.size != null ? String(tblFormat.size) + 'pt' : undefined)
  const fmtLine = tblFormat != null
    ? wordAutoLineHeightCss(tblFormat.lineSpacing ?? 1.15, {
      font: tblFormat.font,
      linePt: tblFormat.linePt,
      lineRule: tblFormat.lineRule,
    })
    : undefined
  const cellPad = tableCellPaddingCss(effectiveBorderless)
  const headerBold = tblFormat?.headerBold !== false
  const headerAlign = (tblFormat?.headerAlign ?? 'center') as 'left' | 'center' | 'right'
  const bodyAlign = tblFormat?.align === 'both' ? 'justify' : (tblFormat?.align ?? 'left') as 'left' | 'center' | 'right' | 'justify'
  /** 表头底纹：格式显式给了就用；没给时外双内单/全网格按 Word 表样式默认浅灰，三线/无边框透明 */
  const headerBg = tblFormat == null
    ? undefined
    : (tblFormat.headerBg != null && tblFormat.headerBg.trim() !== ''
      ? tblFormat.headerBg
      : (preset === 'doubleOuter' || preset === 'grid' ? '#F2F2F2' : 'transparent'))
  const mergedStyle: Record<string, string | number> = {
    ...(hasCols ? { tableLayout: 'fixed' } : {}),
    ...(tableStyle ?? {}),
    ...(fmtFont != null ? { fontFamily: fmtFont } : {}),
    ...(effTableFontSize != null ? { fontSize: effTableFontSize } : {}),
    ...(fmtLine != null ? { lineHeight: fmtLine } : {}),
    ...borders.table,
    ...(tableWidthPct != null && tableWidthPct < 100
      ? { width: String(tableWidthPct) + '%', marginLeft: 'auto', marginRight: 'auto' }
      : {}),
  }
  const cls = 'sw-ap-tbl' + (effectiveBorderless ? ' borderless' : (preset === 'threeLine' ? ' threeline' : ''))
  return h('table', { className: cls, style: mergedStyle },
    hasCols
      ? h('colgroup', null, colWidthPcts!.map((pct, ci) => h('col', {
        key: keyPrefix + '-col-' + String(ci),
        style: { width: pct },
      })))
      : null,
    h('tbody', null, grid.map((row, ri) => {
      const rh = rowHeights?.[ri]
      return h('tr', { key: keyPrefix + '-r' + String(ri), ...(rh != null && rh > 0 ? { style: { height: String(rh) + 'pt' } } : {}) },
      row.map((cell, ci) => {
        if (cell.merged === true || cell.vmerge === 'continue') return null
        const span = rowSpanOf(ri, ci)
        const colSpan = Math.max(1, Number(cell.colspan) || 1)
        const isHeader = ri === 0 && !effectiveBorderless
        const tag = isHeader ? 'th' : 'td'
        const attrs: Record<string, unknown> = { key: keyPrefix + '-c' + String(ci) }
        if (span > 1) attrs.rowSpan = span
        if (colSpan > 1) attrs.colSpan = colSpan
        const colAlign = colAligns?.[ci]
        const align = cell.align ?? (isHeader ? headerAlign : (colAlign ?? bodyAlign))
        const cellBg = cell.shading === 'none'
          ? 'transparent'
          : (cell.shading != null && cell.shading !== ''
            ? (cell.shading.startsWith('#') ? cell.shading : '#' + cell.shading)
            : (isHeader ? headerBg : undefined))
        const cellFg = cellBg != null && cellBg !== 'transparent' ? contrastTextColorForBg(cellBg) : undefined
        const vAlignCss = cell.vAlign === 'top' ? 'top' : cell.vAlign === 'bottom' ? 'bottom' : 'middle'
        const cellFontCss: Record<string, string> = {
          ...(cell.font != null && cell.font !== '' ? { fontFamily: cssFontFamily(cell.font, tblFormat?.westFont) } : {}),
          ...(cell.fontSize != null ? { fontSize: String(cell.fontSize) + 'pt' } : {}),
        }
        const cellStyle: Record<string, string | number> = isHeader
          ? {
            ...borders.th,
            ...cellBorderStylesOf(cell.borders),
            padding: cellPad,
            verticalAlign: vAlignCss,
            textAlign: align,
            ...cellFontCss,
            fontWeight: headerBold ? 700 : 400,
            ...(cellBg != null ? { backgroundColor: cellBg } : {}),
            ...(cellFg != null ? { color: cellFg } : {}),
          }
          : {
            ...borders.td,
            ...cellBorderStylesOf(cell.borders),
            padding: cellPad,
            verticalAlign: vAlignCss,
            textAlign: align,
            ...cellFontCss,
            ...(cellBg != null ? { backgroundColor: cellBg } : {}),
            ...(cellFg != null ? { color: cellFg } : {}),
          }
        attrs.style = cellStyle
        const cellKey = String(ri) + ':' + String(ci)
        const cellActiveOcc = findHl != null && findHl.activeCellKey === cellKey ? findHl.activeOcc : null
        const rawCellText = cell.text ?? ''
        const displayCellText = rawCellText.endsWith('\n') ? rawCellText + '\u00a0' : rawCellText
        return h(
          tag,
          attrs,
          rawCellText === ''
            ? '\u00a0'
            : (findHl != null && findHl.query !== ''
              ? renderRichWithFindMarks(displayCellText, findHl.query, findHl.caseSensitive, cellActiveOcc, keyPrefix + '-c' + cellKey)
              : renderInlineRich(displayCellText)),
        )
      }),
    )
    })),
  )
}

export interface TocTreeMeta {
  parentById: Map<string, string | null>
  hasChildrenSet: Set<string>
}

/** 按顺序与 level 推导目录项的直接父级与是否有子级 */
export function buildTocTreeMeta(items: DocPreviewTocItem[]): TocTreeMeta {
  const parentById = new Map<string, string | null>()
  const hasChildrenSet = new Set<string>()
  const stack: Array<{ id: string; level: number }> = []
  for (const it of items) {
    while (stack.length > 0 && stack[stack.length - 1].level >= it.level) {
      stack.pop()
    }
    const parentId = stack.length > 0 ? stack[stack.length - 1].id : null
    parentById.set(it.id, parentId)
    if (parentId != null) hasChildrenSet.add(parentId)
    stack.push({ id: it.id, level: it.level })
  }
  return { parentById, hasChildrenSet }
}
