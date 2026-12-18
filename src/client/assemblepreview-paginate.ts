/**
 * 合稿全文预览纯逻辑、A4 分页引擎与富文本/仿真表格/目录树渲染辅助（从 src/client/assemblepreview.ts 纯搬运）。
 */
import { createElement as h } from 'react'
import { contentMediaUrl } from './mdview.js'
import type { ProjectCommentView } from './comments-shared.js'
import { estimateParaLines, splitParaAtLines, stripInlineFormatMd } from './blockparse.js'
import { cssFontFamily, headingPrefixOf, renderInlineRich, resolveFormatImageStyle, tableBorderStylesOf, cellBorderStylesOf } from './doc-render.js'
import { matchStandalonePageRule } from '../imagepagerule.js'
import type { DocFormatRecord } from '../formatlib.js'
import {
  coverWordLineHeight, splitCoverPages,
  type CoverPageMargins, type CoverPreviewCellLite, type CoverPreviewLineLite,
} from './cover-render.js'
import type {
  CoverLineSpec,
  DocHeadingStyle,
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
): {
  widthPct: number
  effMaxH: number
  align: 'left' | 'center' | 'right'
  imgStyle: Record<string, string | number>
} {
  const imgFmt = resolveFormatImageStyle(imgCfg, { landscape })
  const cssMaxH = landscape ? PREVIEW_IMG_CSS_MAX_H_LANDSCAPE : PREVIEW_IMG_CSS_MAX_H_PORTRAIT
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
 * 精确估算合稿全文预览中普通图片块（含 2px 边框、图注多行高度、figure 上下 margin 与安全余量）占用高度（px）。
 * 保证估算值不低于浏览器实际渲染高度，彻底杜绝高竖图/方图跨页处后续标题或正文被 overflow:hidden 裁切消失。
 */
export function estimatePreviewImageBlockHeight(
  item: {
    widthPx?: number
    heightPx?: number
    rotate?: 0 | 90 | 180 | 270
    captionLabel?: string
  },
  opts: {
    contentW: number
    contentH: number
    landscape: boolean
    formatImage?: DocFormatRecord['image'] | null
  },
): number {
  const { contentW, contentH, landscape, formatImage } = opts
  const { widthPct, effMaxH } = resolvePreviewImageMaxHeightPx(formatImage, landscape)
  const figW = Math.round(contentW * (widthPct / 100))
  const isQuarter = item.rotate === 90 || item.rotate === 270
  let ratio: number
  if (
    typeof item.widthPx === 'number' && Number.isFinite(item.widthPx) && item.widthPx > 0
    && typeof item.heightPx === 'number' && Number.isFinite(item.heightPx) && item.heightPx > 0
  ) {
    const effW = isQuarter ? item.heightPx : item.widthPx
    const effH = isQuarter ? item.widthPx : item.heightPx
    ratio = effH / effW
  } else {
    ratio = isQuarter ? (1 / 0.85) : 0.85
  }
  const imgH = Math.min(effMaxH, Math.ceil(figW * ratio)) + 2
  let capH = 0
  const capText = (item.captionLabel ?? '').trim()
  if (capText !== '') {
    const capFontPx = 10.5 * PT_PX
    const capLines = Math.max(1, Math.ceil((visualTextWeight(capText) * capFontPx) / Math.max(120, contentW)))
    capH = Math.ceil(capLines * capFontPx * 1.45) + 8
  }
  const total = imgH + capH + 20 + 8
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
): Array<{ lines: CoverPreviewLineLite[]; orientation: 'portrait' | 'landscape'; margins?: CoverPageMargins }> {
  return splitCoverPages(lines).filter((p) => p.lines.length > 0)
}

export function fallbackCoverLinesFromSpec(specLines: CoverLineSpec[], dir: string): CoverPreviewLineLite[] {
  const out: CoverPreviewLineLite[] = []
  for (const ln of specLines) {
    if (ln.pageBreakBefore === true) {
      out.push({
        kind: 'pagebreak',
        orientation: ln.orientation,
        ...(ln.margins != null ? { margins: ln.margins } : {}),
      })
    }
    if ((ln.orientation != null || ln.margins != null) && ln.pageBreakBefore !== true && ln.blank !== true && ln.image == null && ln.table == null && ln.text === '') {
      out.push({
        kind: ln.margins != null && ln.orientation == null ? 'section' : 'orientation',
        ...(ln.orientation != null ? { orientation: ln.orientation } : {}),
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

export type BodyRenderItem =
  | (Extract<DocPreviewBlock, { kind: 'heading' }> & { isNodeHeading?: boolean })
  | (Extract<DocPreviewBlock, { kind: 'para' }> & { continued?: boolean; splitBottom?: boolean; paraCharOffset?: number })
  | (Extract<DocPreviewBlock, { kind: 'image' }> & { captionLabel?: string; captionSourceBlockIdx?: number })
  | TableSliceBlock
  | { kind: 'pagebreak'; sourceNodeId?: string; sourceTitle?: string; sourceBlockIdx?: number }
  | { kind: 'orientation'; orientation: 'portrait' | 'landscape'; sourceNodeId?: string; sourceTitle?: string; sourceBlockIdx?: number }
  | { kind: 'emptyHint'; sourceNodeId: string; sourceTitle?: string }

export interface CoverPage {
  kind: 'cover'
  pageNum: number
  orientation: 'portrait' | 'landscape'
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
  paperSize?: 'A3' | 'A4'
  orientation?: 'portrait' | 'landscape'
  standaloneImage?: boolean
  standaloneTable?: boolean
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
 *  - 倍行距（auto）：复用封面同款 Word 宋体/黑体单倍行高系数 1.29（line * 1.29）；
 *  - 段前/段后距（before/after pt）：同步换算为 px 与 CSS pt。
 */
export function resolveBodyLineMetrics(body: DocStyle): BodyLineMetrics {
  const fontSizePt = body.size ?? 12
  const fontSizePx = fontSizePt * PT_PX
  const isFixed = body.linePt != null && Number.isFinite(body.linePt) && body.linePt > 0
    && (body.lineRule === 'exact' || body.lineRule === 'atLeast' || body.lineRule == null)
  const lineMult = body.line ?? 1.5
  const cssMult = coverWordLineHeight(lineMult)
  const lineHeightCss = isFixed ? String(body.linePt) + 'pt' : String(cssMult)
  const lineHeightPx = isFixed ? (body.linePt! * PT_PX) : (fontSizePx * cssMult)
  const beforePt = body.before != null && Number.isFinite(body.before) ? Math.max(0, body.before) : 0
  const afterPt = body.after != null && Number.isFinite(body.after) ? Math.max(0, body.after) : 4.5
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
  return {
    ...specBody,
    font: docFormat.body.font,
    westFont: docFormat.body.westFont,
    size: docFormat.body.size,
    ...(specBody.linePt == null ? { line: docFormat.body.lineSpacing ?? specBody.line } : {}),
    before: docFormat.body.spaceBefore ?? specBody.before,
    after: docFormat.body.spaceAfter ?? specBody.after,
    align: docFormat.body.align === 'both' ? 'justify' : (docFormat.body.align ?? specBody.align),
    firstLineIndent: docFormat.body.firstLineIndent ?? 0,
  }
}

/** 估算段落高度（px），与实际 CSS 行高、段前/段后距（考虑垂直 margin 折叠）完全一致 */
export function estimateParaHeight(
  text: string,
  contentW: number,
  metrics: BodyLineMetrics,
  firstIndentChars = metrics.firstIndentChars,
  continued = false,
  splitBottom = false,
): number {
  const totalLines = estimateParaLines(text, contentW, metrics.fontSizePx, firstIndentChars)
  const topPx = continued ? 0 : metrics.beforePx
  const botPx = splitBottom ? 0 : metrics.afterPx
  const verticalGap = Math.max(topPx, botPx)
  return Math.ceil(totalLines * metrics.lineHeightPx + verticalGap)
}

/** 统一正文页边距（套壳母版或带封面且仍为旧默认 3.17cm 时对齐 2.50cm 左右边距） */
export function resolveBodyMargins(spec: DocPreviewSpec): { mTop: number; mBot: number; mLeft: number; mRight: number } {
  const topCm = spec.page.margins.top ?? 2.54
  const botCm = spec.page.margins.bottom ?? 2.54
  let leftCm = spec.page.margins.left ?? 2.5
  let rightCm = spec.page.margins.right ?? 2.5
  const isLegacyDefaultLR = Math.abs(leftCm - 3.17) < 0.05 && Math.abs(rightCm - 3.17) < 0.05
  if (isLegacyDefaultLR && (spec.isTemplateShell === true || spec.cover.enabled)) {
    leftCm = 2.5
    rightCm = 2.5
  }
  return {
    mTop: Math.round(topCm * CM_PX),
    mBot: Math.round(botCm * CM_PX),
    mLeft: Math.round(leftCm * CM_PX),
    mRight: Math.round(rightCm * CM_PX),
  }
}

export function visualTextWeight(raw: string): number {
  const clean = String(raw ?? '').replace(/\*\*|〖\/?粗〗|【\/?粗】/g, '')
  let maxSeg = 0
  for (const part of clean.split('\n')) {
    let w = 0
    for (let i = 0; i < part.length; i += 1) w += part.charCodeAt(i) > 255 ? 1 : 0.52
    if (w > maxSeg) maxSeg = w
  }
  return maxSeg
}

/** 按整张表各列文本 90 分位宽度动态分配列宽（px），短列紧凑、长描述列自然获得 ~45%–52% 宽度 */
export function estimateTableColWidths(rows: string[][], contentW: number, fontSizePx: number): number[] {
  const cols = Math.max(1, rows.reduce((m, r) => Math.max(m, r.length), 0))
  const minW: number[] = []
  const score: number[] = []
  for (let c = 0; c < cols; c += 1) {
    const weights: number[] = []
    for (let r = 0; r < rows.length; r += 1) {
      const cell = rows[r]?.[c] ?? ''
      if (cell === '【合并左】' || cell === '【合并上】') continue
      weights.push(visualTextWeight(cell))
    }
    weights.sort((a, b) => a - b)
    const p90 = weights.length > 0 ? weights[Math.min(weights.length - 1, Math.floor(weights.length * 0.9))] : 2
    const headW = visualTextWeight(rows[0]?.[c] ?? '')
    const baseMin = Math.max(28, Math.min(44, Math.ceil(Math.min(headW, 3) * fontSizePx) + 10))
    minW.push(baseMin)
    score.push(Math.pow(Math.max(1.2, p90), 0.95))
  }
  const sumMin = minW.reduce((s, x) => s + x, 0)
  if (sumMin >= contentW) {
    const scale = contentW / sumMin
    return minW.map((w) => Math.max(24, w * scale))
  }
  const extra = contentW - sumMin
  const sumScore = score.reduce((s, x) => s + x, 0)
  return minW.map((w, i) => w + extra * (score[i] / sumScore))
}

export function toColWidthPcts(colW: number[]): string[] {
  const total = colW.reduce((s, x) => s + x, 0)
  if (total <= 0) return colW.map(() => (100 / Math.max(1, colW.length)).toFixed(2) + '%')
  return colW.map((w) => ((w / total) * 100).toFixed(2) + '%')
}

/** 估算表格单行高度（px），按动态列宽与 CSS font-size:10pt / line-height:1.32 / padding:3px 5px 对齐，并将纵向合并单元格高度按跨行数分摊 */
export function estimateTableRowHeight(
  row: string[],
  colWidths: number[],
  fontSizePx: number,
  cells?: TableCellSpec[][],
  rowIdx?: number,
): number {
  const cols = Math.max(1, colWidths.length)
  const cellRow = cells != null && rowIdx != null ? cells[rowIdx] : undefined
  let maxLines = 1
  for (let ci = 0; ci < cols; ci += 1) {
    const specCell = cellRow?.[ci]
    if (specCell?.merged === true || specCell?.vmerge === 'continue') continue
    const span = Math.max(1, Number(specCell?.colspan) || 1)
    let spanW = 0
    for (let k = 0; k < span && ci + k < cols; k += 1) spanW += colWidths[ci + k]
    const innerW = Math.max(20, spanW - 11)
    const charsPerLine = Math.max(2, Math.floor(innerW / (fontSizePx * 0.96)))
    const clean = String(specCell?.text ?? row[ci] ?? '').replace(/\*\*|〖\/?粗〗|【\/?粗】/g, '')
    let lines = 0
    for (const part of clean.split('\n')) {
      let w = 0
      for (let i = 0; i < part.length; i += 1) w += part.charCodeAt(i) > 255 ? 1 : 0.52
      lines += Math.max(1, Math.ceil(w / charsPerLine))
    }
    if (specCell?.vmerge === 'restart' && cells != null && rowIdx != null) {
      let rowSpan = 1
      while (cells[rowIdx + rowSpan]?.[ci]?.vmerge === 'continue') rowSpan += 1
      if (rowSpan > 1) lines = Math.ceil(lines / rowSpan)
    }
    if (lines > maxLines) maxLines = lines
  }
  return Math.ceil(maxLines * (fontSizePx * 1.32)) + 7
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

/** 将预览 DocSpec 切分为仿真 A4 纸页（封面页 / 目录页 / 正文页，支持杜绝孤儿标题 keepNext 与超长表跨页重复表头） */
export function paginateDocPreview(
  spec: DocPreviewSpec,
  tocItems: DocPreviewTocItem[],
  nodeStates: Record<string, DocPreviewNodeState>,
  coverPreviewLines: CoverPreviewLineLite[],
  dir: string,
  format?: DocFormatRecord | null,
): { pages: SimPage[]; pageByNodeId: Map<string, number> } {
  const { mTop, mBot, mLeft, mRight } = resolveBodyMargins(spec)
  let curOrientation: 'portrait' | 'landscape' = 'portrait'
  const getContentW = (): number => Math.max(320, (curOrientation === 'landscape' ? A4_H : A4_W) - mLeft - mRight)
  const getContentH = (): number => Math.max(480, (curOrientation === 'landscape' ? A4_W : A4_H) - mTop - mBot - 16)
  let contentW = getContentW()
  let contentH = getContentH()

  const bodyMetrics = resolveBodyLineMetrics(effectiveBodyStyleOf(spec.styles.body, format))
  const tblFontPx = (spec.styles.tableText?.size ?? 10) * PT_PX
  const headingStyleByLv = new Map<number, DocHeadingStyle>()
  for (const hs of spec.styles.heading) headingStyleByLv.set(hs.level, hs)

  // 1. 封面页（与封面管理 CoverPageCard 100% 同一套分页与方向拆分口径）
  const coverPages: CoverPage[] = []
  if (spec.cover.enabled) {
    const rawCover = coverPreviewLines.length > 0
      ? coverPreviewLines
      : fallbackCoverLinesFromSpec(spec.cover.lines, dir)
    if (rawCover.length > 0) {
      for (const cp of splitCoverPreviewPages(rawCover)) {
        coverPages.push({
          kind: 'cover',
          pageNum: 0,
          orientation: cp.orientation,
          ...(cp.margins != null ? { margins: cp.margins } : {}),
          lines: cp.lines,
        })
      }
    }
  }

  // 2. 预处理正文块（加图表编号 + 空节提示）
  const flatItems: BodyRenderItem[] = []
  let chapterIdx = 0
  let tblSeq = 0
  let figSeq = 0
  let tblChapSeq = 0
  let figChapSeq = 0
  const byChapter = spec.captionNumbering !== 'seq'
  const seenNodeHeading = new Set<string>()

  for (let i = 0; i < spec.blocks.length; i += 1) {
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
    flatItems.push(b)
  }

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
    if (it.kind === 'para') return it.text.trim() !== ''
    if (it.kind === 'heading') return it.text.trim() !== '' || (it.headingNum != null && it.headingNum !== '')
    if (it.kind === 'table') return it.rows.length > 0
    return true
  })

  const flushBodyPage = (): void => {
    if (curItems.length === 0 || !hasVisibleBodyContent(curItems)) {
      curItems = []
      curY = 0
      return
    }
    bodyPages.push({
      kind: 'body',
      pageNum: 0,
      bodyPageNum: bodyPages.length + 1,
      orientation: curOrientation,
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

  const estimateHeadingH = (item: Extract<BodyRenderItem, { kind: 'heading' }>): number => {
    const hs = headingStyleByLv.get(item.level)
    const sizePx = (hs?.size ?? 12) * PT_PX
    const beforePx = (hs?.before ?? 8) * PT_PX
    const afterPx = (hs?.after ?? 4) * PT_PX
    const fullText = (item.headingNum != null && item.headingNum !== '' ? item.headingNum + ' ' : '') + item.text
    const lines = Math.max(1, Math.ceil((fullText.length * sizePx * 0.96) / contentW))
    return Math.ceil(lines * sizePx * 1.45 + beforePx + afterPx)
  }

  const estimateImageH = (item: Extract<BodyRenderItem, { kind: 'image' }>): number => estimatePreviewImageBlockHeight(item, {
    contentW,
    contentH,
    landscape: curOrientation === 'landscape',
    formatImage: format?.image,
  })

  /** 计算紧随整串连续标题后的首个内容块“最小起页高度”（至少 2 行正文，或表头 + 2 行数据） */
  const estimateFirstContentMinH = (nxt: BodyRenderItem | undefined): number => {
    if (nxt == null) return 0
    if (nxt.kind === 'heading') return 0
    if (nxt.kind === 'emptyHint') return 28
    if (nxt.kind === 'para') {
      const fullH = estimateParaHeight(nxt.text, contentW, bodyMetrics, bodyMetrics.firstIndentChars, false, false)
      const twoLineH = Math.ceil(bodyMetrics.beforePx + bodyMetrics.lineHeightPx * 2)
      return Math.min(fullH, twoLineH)
    }
    if (nxt.kind === 'image') return estimateImageH(nxt)
    if (nxt.kind === 'table') {
      const capH = nxt.captionLabel != null ? 22 : 0
      const colW = estimateTableColWidths(nxt.rows, contentW, tblFontPx)
      const hH = estimateTableRowHeight(nxt.rows[0] ?? [], colW, tblFontPx, nxt.cells, 0)
      const r1 = nxt.rows[1] != null ? estimateTableRowHeight(nxt.rows[1], colW, tblFontPx, nxt.cells, 1) : 0
      const r2 = nxt.rows[2] != null ? estimateTableRowHeight(nxt.rows[2], colW, tblFontPx, nxt.cells, 2) : 0
      return capH + hH + r1 + r2 + 16
    }
    return 0
  }

  let seenChapterCount = 0
  const h1PageBreakDefault = format?.headings?.[0]?.pageBreakBefore ?? headingStyleByLv.get(1)?.pageBreakBefore ?? true

  for (let idx = 0; idx < flatItems.length; idx += 1) {
    const item = flatItems[idx]
    if (item.kind === 'pagebreak') {
      const nid = item.sourceNodeId ?? ''
      const ord = nid !== '' ? (directiveOrdinalByNode.get(nid) ?? 0) : undefined
      if (nid !== '' && ord != null) directiveOrdinalByNode.set(nid, ord + 1)
      flushBodyPage()
      pendingBreak = { kind: 'pagebreak', ...(nid !== '' ? { nodeId: nid, ordinal: ord } : {}) }
      continue
    }
    if (item.kind === 'orientation') {
      const nid = item.sourceNodeId ?? ''
      const ord = nid !== '' ? (directiveOrdinalByNode.get(nid) ?? 0) : undefined
      if (nid !== '' && ord != null) directiveOrdinalByNode.set(nid, ord + 1)
      flushBodyPage()
      curOrientation = item.orientation
      contentW = getContentW()
      contentH = getContentH()
      pendingBreak = { kind: 'orientation', ...(nid !== '' ? { nodeId: nid, ordinal: ord } : {}) }
      continue
    }
    if (item.kind === 'heading') {
      // 链式标题 keepNext：循环合并整串连续多级标题 + 首个内容块最小起页高度，放不下则整串一起推入下一页
      let chainEnd = idx
      let chainH = estimateHeadingH(item)
      while (chainEnd + 1 < flatItems.length) {
        const nextIt = flatItems[chainEnd + 1]
        if (nextIt.kind !== 'heading') break
        const nextHs = headingStyleByLv.get(nextIt.level)
        if (nextHs?.pageBreakBefore === true || (nextIt.level === 1 && h1PageBreakDefault)) break
        chainEnd += 1
        chainH += estimateHeadingH(nextIt)
      }
      const firstHs = headingStyleByLv.get(item.level)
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
        curItems.push(hIt)
        curY += estimateHeadingH(hIt)
      }
      idx = chainEnd
      continue
    }
    if (item.kind === 'emptyHint') {
      const hEst = 28
      if (curItems.length > 0 && curY + hEst > contentH) flushBodyPage()
      curItems.push(item)
      curY += hEst
      continue
    }
    if (item.kind === 'para') {
      if (item.text.trim() === '') continue
      // 长段落跨页自然折断（孤行控制：本页剩余 >= 2 行且续段 >= 2 行，绝不截断成对加粗标记）
      let remText = item.text
      let isContinued = false
      let charOffsetAcc = 0
      let guard = 0
      while (remText.trim() !== '' && guard < 30) {
        guard += 1
        const curIndent = isContinued ? 0 : bodyMetrics.firstIndentChars
        const hEst = estimateParaHeight(remText, contentW, bodyMetrics, curIndent, isContinued, false)
        if (curY + hEst <= contentH) {
          curItems.push({ ...item, text: remText, ...(isContinued ? { continued: true, paraCharOffset: charOffsetAcc } : { paraCharOffset: 0 }) })
          curY += hEst
          break
        }
        const topGap = isContinued ? 0 : bodyMetrics.beforePx
        const availForLines = contentH - curY - topGap
        const maxLines = Math.floor(availForLines / bodyMetrics.lineHeightPx)
        if (maxLines >= 2) {
          const split = splitParaAtLines(remText, maxLines, contentW, bodyMetrics.fontSizePx, curIndent)
          if (split != null) {
            const firstH = estimateParaHeight(split.first, contentW, bodyMetrics, curIndent, isContinued, true)
            curItems.push({
              ...item,
              text: split.first,
              ...(isContinued ? { continued: true } : {}),
              paraCharOffset: charOffsetAcc,
              splitBottom: true,
            })
            curY += firstH
            flushBodyPage()
            charOffsetAcc += stripInlineFormatMd(split.first).length
            remText = split.rest
            isContinued = true
            continue
          }
        }
        if (curItems.length > 0) {
          flushBodyPage()
          continue
        }
        curItems.push({ ...item, text: remText, ...(isContinued ? { continued: true, paraCharOffset: charOffsetAcc } : { paraCharOffset: 0 }) })
        curY += Math.min(hEst, contentH)
        break
      }
      continue
    }
    if (item.kind === 'image') {
      const matchedRule = matchStandalonePageRule('image', item.caption, item.path, format?.image?.pageRules)
      if (matchedRule != null && matchedRule.ownPage !== false) {
        flushBodyPage()
        bodyPages.push({
          kind: 'body',
          pageNum: 0,
          bodyPageNum: bodyPages.length + 1,
          paperSize: matchedRule.size,
          orientation: matchedRule.orientation,
          standaloneImage: true,
          items: [item],
        })
        pendingBreak = { kind: 'flow' }
        continue
      }
      const hEst = estimateImageH(item)
      if (curItems.length > 0 && curY + hEst > contentH) flushBodyPage()
      curItems.push(item)
      curY += hEst
      continue
    }
    if (item.kind === 'table') {
      if (item.rows.length === 0) continue
      const matchedRule = matchStandalonePageRule('table', item.caption, undefined, format?.image?.pageRules)
      if (matchedRule != null && matchedRule.ownPage !== false) {
        flushBodyPage()
        const isRuleA3 = matchedRule.size === 'A3'
        const isRuleLand = matchedRule.orientation === 'landscape'
        const rulePgW = isRuleA3 ? (isRuleLand ? A4_W * 2 : A4_H) : (isRuleLand ? A4_H : A4_W)
        const rulePgH = isRuleA3 ? (isRuleLand ? A4_H : A4_W * 2) : (isRuleLand ? A4_W : A4_H)
        const tblContentW = Math.max(320, rulePgW - mLeft - mRight)
        const tblContentH = Math.max(480, rulePgH - mTop - mBot - 16)
        const capH = item.captionLabel != null ? 22 : 0
        const colW = estimateTableColWidths(item.rows, tblContentW, tblFontPx)
        const colWidthPcts = item.colWidths != null && item.colWidths.length >= colW.length
          ? (() => {
            const raw = item.colWidths!.slice(0, colW.length).map((w) => Math.max(0.5, w))
            const sum = raw.reduce((a, b) => a + b, 0)
            return sum > 0 ? raw.map((w) => ((w / sum) * 100).toFixed(2) + '%') : toColWidthPcts(colW)
          })()
          : toColWidthPcts(colW)
        const headerRow = item.rows[0] ?? []
        const headerH = estimateTableRowHeight(headerRow, colW, tblFontPx, item.cells, 0)
        const dataRows = item.rows.slice(1)
        const dataHeights = dataRows.map((r, ri) => estimateTableRowHeight(r, colW, tblFontPx, item.cells, ri + 1))
        const totalH = capH + headerH + dataHeights.reduce((s, x) => s + x, 0) + 16
        const pushStandaloneTablePage = (tblChunk: TableSliceBlock): void => {
          bodyPages.push({
            kind: 'body',
            pageNum: 0,
            bodyPageNum: bodyPages.length + 1,
            paperSize: matchedRule.size,
            orientation: matchedRule.orientation,
            standaloneTable: true,
            items: [tblChunk],
          })
        }
        if (totalH <= tblContentH || item.rows.length <= 1) {
          pushStandaloneTablePage({ ...item, colWidthPcts })
        } else {
          let rowStart = 1
          let isFirstChunk = true
          while (rowStart < item.rows.length) {
            const chunkCapH = isFirstChunk ? capH : (item.captionLabel != null ? 20 : 0)
            const avail = Math.max(60, tblContentH - chunkCapH - headerH - 16)
            let used = 0
            let rowEnd = rowStart
            while (rowEnd < item.rows.length) {
              const rh = dataHeights[rowEnd - 1] ?? 24
              if (rowEnd > rowStart && used + rh > avail) break
              used += rh
              rowEnd += 1
            }
            if (rowEnd === rowStart && rowStart < item.rows.length) rowEnd = rowStart + 1
            const sliced = sliceTableCells(item.cells, item.rows, rowStart, rowEnd)
            const slicedRowHeights = item.rowHeights != null
              ? [item.rowHeights[0] ?? null, ...item.rowHeights.slice(rowStart, rowEnd)]
              : undefined
            pushStandaloneTablePage({
              kind: 'table',
              rows: sliced.rows,
              cells: sliced.cells,
              colAligns: item.colAligns,
              ...(item.colWidths != null ? { colWidths: item.colWidths } : {}),
              ...(slicedRowHeights != null ? { rowHeights: slicedRowHeights } : {}),
              colWidthPcts,
              header: item.header,
              caption: isFirstChunk ? item.caption : undefined,
              captionLabel: isFirstChunk ? item.captionLabel : (item.captionLabel != null ? item.captionLabel + '（续）' : undefined),
              continued: !isFirstChunk,
              sourceNodeId: item.sourceNodeId,
              sourceTitle: item.sourceTitle,
              ...(item.sourceBlockIdx != null ? { sourceBlockIdx: item.sourceBlockIdx } : {}),
              ...(isFirstChunk && item.captionSourceBlockIdx != null ? { captionSourceBlockIdx: item.captionSourceBlockIdx } : {}),
              sliceRowOffset: isFirstChunk ? 0 : rowStart,
            })
            rowStart = rowEnd
            isFirstChunk = false
          }
        }
        pendingBreak = { kind: 'flow' }
        continue
      }
      const capH = item.captionLabel != null ? 22 : 0
      const colW = estimateTableColWidths(item.rows, contentW, tblFontPx)
      const colWidthPcts = item.colWidths != null && item.colWidths.length >= colW.length
        ? (() => {
          const raw = item.colWidths!.slice(0, colW.length).map((w) => Math.max(0.5, w))
          const sum = raw.reduce((a, b) => a + b, 0)
          return sum > 0 ? raw.map((w) => ((w / sum) * 100).toFixed(2) + '%') : toColWidthPcts(colW)
        })()
        : toColWidthPcts(colW)
      const headerRow = item.rows[0] ?? []
      const headerH = estimateTableRowHeight(headerRow, colW, tblFontPx, item.cells, 0)
      const dataRows = item.rows.slice(1)
      const dataHeights = dataRows.map((r, ri) => estimateTableRowHeight(r, colW, tblFontPx, item.cells, ri + 1))
      const totalH = capH + headerH + dataHeights.reduce((s, x) => s + x, 0) + 16
      const sizedItem: TableSliceBlock = { ...item, colWidthPcts }

      if (curY + totalH <= contentH) {
        curItems.push(sizedItem)
        curY += totalH
        continue
      }
      // 短表（整表 <= 45% 页高且单页放得下）：若本页放不下则整体换页，保持紧凑完整
      const minStartNeed = capH + headerH + (dataHeights[0] ?? 24) + (dataHeights[1] ?? 0) + 16
      if (totalH <= contentH * 0.45 && curItems.length > 0) {
        flushBodyPage()
        curItems.push(sizedItem)
        curY += totalH
        continue
      }
      // 中长表：只要本页剩余空间放得下「题注 + 表头 + 至少 2 行」，就充分利用本页剩余空间并跨页续表，避免页尾出现大面积空白
      if (curItems.length > 0 && curY + minStartNeed > contentH) {
        flushBodyPage()
      }
      // 若换页后整表已经能一页放下，直接整表放入
      if (curY + totalH <= contentH) {
        curItems.push(sizedItem)
        curY += totalH
        continue
      }
      let rowStart = 1
      let isFirstChunk = true
      while (rowStart < item.rows.length || (isFirstChunk && item.rows.length <= 1)) {
        const chunkCapH = isFirstChunk ? capH : (item.captionLabel != null ? 20 : 0)
        const avail = contentH - curY - chunkCapH - headerH - 16
        let used = 0
        let rowEnd = rowStart
        while (rowEnd < item.rows.length) {
          const rh = dataHeights[rowEnd - 1] ?? 24
          if (rowEnd > rowStart && used + rh > avail) break
          used += rh
          rowEnd += 1
        }
        if (rowEnd === rowStart && rowStart < item.rows.length) rowEnd = rowStart + 1
        const sliced = sliceTableCells(item.cells, item.rows, rowStart, rowEnd)
        const slicedRowHeights = item.rowHeights != null
          ? [item.rowHeights[0] ?? null, ...item.rowHeights.slice(rowStart, rowEnd)]
          : undefined
        const chunk: TableSliceBlock = {
          kind: 'table',
          rows: sliced.rows,
          cells: sliced.cells,
          colAligns: item.colAligns,
          ...(item.colWidths != null ? { colWidths: item.colWidths } : {}),
          ...(slicedRowHeights != null ? { rowHeights: slicedRowHeights } : {}),
          colWidthPcts,
          header: item.header,
          caption: isFirstChunk ? item.caption : undefined,
          captionLabel: isFirstChunk ? item.captionLabel : (item.captionLabel != null ? item.captionLabel + '（续）' : undefined),
          continued: !isFirstChunk,
          sourceNodeId: item.sourceNodeId,
          sourceTitle: item.sourceTitle,
          ...(item.sourceBlockIdx != null ? { sourceBlockIdx: item.sourceBlockIdx } : {}),
          ...(isFirstChunk && item.captionSourceBlockIdx != null ? { captionSourceBlockIdx: item.captionSourceBlockIdx } : {}),
          sliceRowOffset: isFirstChunk ? 0 : rowStart,
        }
        curItems.push(chunk)
        curY += chunkCapH + headerH + used + 16
        rowStart = rowEnd
        isFirstChunk = false
        if (rowStart < item.rows.length) flushBodyPage()
        if (item.rows.length <= 1) break
      }
    }
  }
  flushBodyPage()

  // 4. 目录页 + 图目录页 + 表目录页（先估算页数再回填精确正文页码）
  const effTocEnabled = format?.toc?.enabled ?? spec.toc.enabled
  const effTocMaxLevel = format?.toc?.maxLevel ?? spec.toc.maxLevel ?? 3
  const effTocTitle = (format?.toc?.title != null && format.toc.title.trim() !== '') ? format.toc.title : (spec.toc.title || '目　录')
  const effLofTitle = (format?.toc?.listOfFiguresTitle != null && format.toc.listOfFiguresTitle.trim() !== '') ? format.toc.listOfFiguresTitle : '图目录'
  const effLotTitle = (format?.toc?.listOfTablesTitle != null && format.toc.listOfTablesTitle.trim() !== '') ? format.toc.listOfTablesTitle : '表目录'
  const tocCandidates = effTocEnabled
    ? tocItems.filter((t) => !t.isFigure && t.level <= effTocMaxLevel)
    : []
  const TOC_PER_PAGE = 26
  const tocPageCount = tocCandidates.length > 0 ? Math.ceil(tocCandidates.length / TOC_PER_PAGE) : 0

  const figEntriesRaw: Array<{ id: string; title: string; bodyPageNum: number }> = []
  const tblEntriesRaw: Array<{ id: string; title: string; bodyPageNum: number }> = []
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
  const wantLof = format?.toc?.listOfFigures === true && figEntriesRaw.length > 0
  const wantLot = format?.toc?.listOfTables === true && tblEntriesRaw.length > 0
  const lofPageCount = wantLof ? Math.ceil(figEntriesRaw.length / TOC_PER_PAGE) : 0
  const lotPageCount = wantLot ? Math.ceil(tblEntriesRaw.length / TOC_PER_PAGE) : 0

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

  // 回填目录页、图目录页、表目录页条目与页码
  const bodyOffset = coverPages.length + tocPageCount + lofPageCount + lotPageCount
  if (tocPageCount > 0) {
    for (let p = 0; p < tocPageCount; p += 1) {
      const slice = tocCandidates.slice(p * TOC_PER_PAGE, (p + 1) * TOC_PER_PAGE)
      const tocPage = pages[tocStartIdx + p] as TocPage
      tocPage.entries = slice.map((t) => {
        const absP = pageByNodeId.get(t.id) ?? (bodyOffset + 1)
        return {
          id: t.id,
          level: t.level,
          title: t.title,
          headingNum: t.headingNum,
          pageNum: Math.max(1, absP - bodyOffset),
        }
      })
    }
  }
  if (lofPageCount > 0) {
    for (let p = 0; p < lofPageCount; p += 1) {
      const slice = figEntriesRaw.slice(p * TOC_PER_PAGE, (p + 1) * TOC_PER_PAGE)
      const lofPage = pages[lofStartIdx + p] as TocPage
      lofPage.entries = slice.map((f) => ({
        id: f.id,
        level: 1,
        title: f.title,
        headingNum: '',
        pageNum: f.bodyPageNum,
        targetPage: bodyOffset + f.bodyPageNum,
      }))
    }
  }
  if (lotPageCount > 0) {
    for (let p = 0; p < lotPageCount; p += 1) {
      const slice = tblEntriesRaw.slice(p * TOC_PER_PAGE, (p + 1) * TOC_PER_PAGE)
      const lotPage = pages[lotStartIdx + p] as TocPage
      lotPage.entries = slice.map((t) => ({
        id: t.id,
        level: 1,
        title: t.title,
        headingNum: '',
        pageNum: t.bodyPageNum,
        targetPage: bodyOffset + t.bodyPageNum,
      }))
    }
  }

  return { pages, pageByNodeId }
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
): unknown {
  const grid: TableCellSpec[][] = cells ?? rows.map((r) => r.map((text) => ({ text })))
  const rowSpanOf = (r: number, c: number): number => {
    if (grid[r]?.[c]?.vmerge !== 'restart') return 1
    let n = 1
    while (grid[r + n]?.[c]?.vmerge === 'continue') n += 1
    return n
  }
  const hasCols = colWidthPcts != null && colWidthPcts.length > 0
  const preset = borderless ? 'borderless' : (tblFormat?.style ?? (threeLine ? 'threeLine' : 'doubleOuter'))
  const borders = tableBorderStylesOf(preset)
  const fmtFont = tblFormat != null ? cssFontFamily(tblFormat.font, tblFormat.westFont) : undefined
  const fmtSize = tblFormat?.size != null ? String(tblFormat.size) + 'pt' : undefined
  const fmtLine = tblFormat?.lineSpacing != null ? String(tblFormat.lineSpacing) : undefined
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
    ...(fmtSize != null ? { fontSize: fmtSize } : {}),
    ...(fmtLine != null ? { lineHeight: fmtLine } : {}),
    ...borders.table,
    ...(tableWidthPct != null && tableWidthPct < 100
      ? { width: String(tableWidthPct) + '%', marginLeft: 'auto', marginRight: 'auto' }
      : {}),
  }
  const cls = 'sw-ap-tbl' + (borderless ? ' borderless' : (threeLine ? ' threeline' : ''))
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
        const isHeader = ri === 0 && !borderless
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
