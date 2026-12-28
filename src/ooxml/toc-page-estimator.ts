/**
 * OOXML 服务端离散物理分页与目录/图目录/表目录页码估算器（docout 层，纯函数零 I/O）。
 *
 * 复用 `src/doc-metrics.ts` 单一物理度量真源，按 OOXML 实际生成的分节、纸张尺寸/方向、页边距、
 * 标题/正文/表内/题注字号与行距、`WORD_AUTO_LINE_HEIGHT_RATIO (1.25×)`、`<w:widowControl w:val="0"/>`、
 * `<w:keepNext/>` 连续标题链整体推页、`L1–L9 pageBreakBefore`、跨页表格列宽/折行/`<w:cantSplit/>`/
 * `>8 行`超长行拆页/`<w:tblHeader/>` 重复表头与独立横版/A3 图表节，精确计算正文各标题/图题/表题页码；
 * 并提供第 1 层前端预览页码快照 1:1 核对覆盖纯函数 `applyOoxmlTocPageHints`。
 */
import {
  COMPACT_TABLE_CELL_MAR_PT,
  computeAutoTableColWidthsCm,
  STANDARD_TABLE_CELL_MAR_PT,
  TABLE_ROW_CANT_SPLIT_MAX_LINES,
  TABLE_ROW_SPLIT_MIN_LINES,
  WORD_AUTO_LINE_HEIGHT_RATIO,
  wordAutoLineHeightValue,
} from '../doc-metrics.js'
import type { DocCaptionStyle, DocHeadingStyle, DocSpec, DocStyle, DocTableTextStyle } from '../docgen.js'
import { stripLeadingHeadingNumber } from '../headingnum.js'
import { matchStandalonePageRule } from '../imagepagerule.js'
import {
  DEFAULT_BODY_FONT,
  DEFAULT_MARGINS,
  DEFAULT_WEST_FONT,
  type HeadingNumberingPreset,
  type ImageSizeSpec,
  type OoxmlBlock,
  type OoxmlDocSpec,
  type OoxmlHeadingBlock,
  type OoxmlImageBlock,
  type OoxmlParaBlock,
  type OoxmlRevisionSegment,
  type OoxmlTableBlock,
  type OoxmlTableCellSpec,
  type OoxmlTocPageHints,
  type PageMarginsCm,
  type PageOrientation,
  parseInlineRichText,
  resolveImageSizeCm,
  type TableStylePreset,
} from './types-media.js'
import {
  contentHeightCmOf,
  contentWidthCmOf,
  formatHeadingNumPrefix,
  resolveHeadingStyles,
  safeImageMaxHeightCm,
  type SectionProps,
} from './styles-parts.js'

/** 1cm 对应的印刷点（pt = 72 / 2.54） */
const CM_TO_PT = 72 / 2.54

/** 与预览端 2px 亚像素防裁切容差（2 * 72 / 96 = 1.5pt）对齐的版心高度容差 */
const PAGE_SUBPIXEL_TOLERANCE_PT = 1.5

/**
 * Word `settings.xml` 启用 `<w:adjustLineHeightInTable/>` 时，表格单元格内中英混排（宋体 + Times New Roman）
 * 在 `w:lineRule="auto"` 下的实际行高比例修正系数（相对 `WORD_AUTO_LINE_HEIGHT_RATIO = 1.25` 约高 3.7%，即 1.296×）。
 */
const TABLE_CELL_AUTO_LH_SCALE = 1.296 / WORD_AUTO_LINE_HEIGHT_RATIO

const ASCII_TOKEN_CHAR_RE = /[A-Za-z0-9_+./%-]/
const KINSOKU_NO_LINE_START_RE = /^[，。、；：！？）》”’】〕〉」』〗｝.,;:!?\])}%‰℃°·…—～]$/
const KINSOKU_NO_LINE_END_RE = /^[（《“‘【〔〈「『〖｛([{\u00a5￥$#]$/
const CJK_CHAR_RE = /[\u3400-\u9fff\uf900-\ufaff]/
const LATIN_DIGIT_RE = /[A-Za-z0-9]/

export interface ResolvedOoxmlImageEstimate {
  /** 该图片块在构建期间被跳过（无图/损坏/无加载器） */
  skipped?: boolean
  /** 已解析完成的实际写入宽度（cm） */
  widthCm?: number
  /** 已解析完成的实际写入高度（cm） */
  heightCm?: number
  /** 裁切后的有效自然像素宽（供未预填 heightCm 时计算） */
  widthPx?: number
  /** 裁切后的有效自然像素高（供未预填 heightCm 时计算） */
  heightPx?: number
}

export interface EstimateOoxmlTocPagesOpts {
  /** 按 `spec.blocks` 索引传入 `buildDocx` 已解码解析的图片尺寸与跳过状态，避免二次读图解码 */
  resolvedImages?: ReadonlyMap<number, ResolvedOoxmlImageEstimate>
}

export interface EstimatedOoxmlTocPages {
  /** 标题块在 `spec.blocks` 中的索引 -> 1-based 正文页码 */
  headingPageByBlockIdx: Map<number, number>
  /** 有图注图片块在 `spec.blocks` 中的索引 -> 1-based 正文页码 */
  figurePageByBlockIdx: Map<number, number>
  /** 有表注表格块在 `spec.blocks` 中的索引 -> 1-based 正文页码 */
  tablePageByBlockIdx: Map<number, number>
  /** 按文档顺序收集的 TOC 目录条目估算页码（已按 `toc.maxLevel` 过滤） */
  tocPages: Array<{ blockIdx: number; level: number; rawTitle: string; page: number }>
  /** 按文档顺序收集的图目录估算页码 */
  lofPages: Array<{ blockIdx: number; caption: string; page: number }>
  /** 按文档顺序收集的表目录估算页码 */
  lotPages: Array<{ blockIdx: number; caption: string; page: number }>
  /** 估算正文总页数（>= 1） */
  totalBodyPages: number
}

export interface ApplyTocPageHintsTargets {
  tocEntries: Array<{ level: number; estPage: number }>
  tocRawTitles: readonly string[]
  lofEntries: Array<{ estPage: number }>
  lofRawCaptions: readonly string[]
  lotEntries: Array<{ estPage: number }>
  lotRawCaptions: readonly string[]
}

export interface ApplyTocPageHintsResult {
  tocApplied: boolean
  lofApplied: boolean
  lotApplied: boolean
}

/* ================================ 字符宽度与行高物理度量 ================================ */

function resolveLineHeightPt(
  sizePt: number,
  lineMult: number | undefined,
  linePt: number | undefined,
  lineRule: 'auto' | 'exact' | 'atLeast' | undefined,
  font?: string,
): number {
  const safeSize = Number.isFinite(sizePt) && sizePt > 0 ? sizePt : 12
  if (
    linePt != null
    && Number.isFinite(linePt)
    && linePt > 0
    && (lineRule === 'exact' || lineRule === 'atLeast' || lineRule == null)
  ) {
    if (lineRule === 'atLeast') {
      return Math.max(linePt, safeSize * wordAutoLineHeightValue(1, font))
    }
    return linePt
  }
  const mult = lineMult != null && Number.isFinite(lineMult) && lineMult > 0 ? lineMult : 1.5
  return safeSize * wordAutoLineHeightValue(mult, font)
}

/** 与前端 `doc-layout-measure.ts` 同源的无膨胀单字宽度比例（pt） */
function measureCharWidthPt(ch: string, fontSizePt: number, bold: boolean): number {
  if (ch === '' || ch === '\n') return 0
  const code = ch.charCodeAt(0)
  const boldMul = bold ? 1.04 : 1
  if (code === 0x201c || code === 0x201d) return 0.44 * boldMul * fontSizePt
  if (code === 0x2018 || code === 0x2019) return 0.33 * boldMul * fontSizePt
  if (code > 255) return fontSizePt
  let ratio = 0.52
  if (ch === ' ') ratio = 0.26
  else if (ch === '\t') ratio = 2.0
  else if ("ilIj.,:;!|'".includes(ch)) ratio = 0.28
  else if ('frt()[]"'.includes(ch) || ch === '`') ratio = 0.34
  else if ((code >= 48 && code <= 57) || '+-=/\\'.includes(ch)) ratio = 0.5
  else if (ch === 'm' || ch === 'w') ratio = 0.78
  else if (ch === 'M' || ch === 'W') ratio = 0.88
  else if (ch === '%') ratio = 0.83
  else if (code >= 97 && code <= 122) ratio = 0.46
  else if (code >= 65 && code <= 90) ratio = 0.66
  return ratio * boldMul * fontSizePt
}

interface PlainGlyph {
  ch: string
  widthPt: number
}

function extractPlainGlyphs(
  rawText: string,
  fontSizePt: number,
  baseBold: boolean,
  revisions?: readonly OoxmlRevisionSegment[],
): PlainGlyph[] {
  const src = revisions != null && revisions.length > 0
    ? revisions.map((s) => s.text).join('')
    : rawText
  if (src === '') return []
  const runs = parseInlineRichText(src)
  const out: PlainGlyph[] = []
  for (let ri = 0; ri < runs.length; ri += 1) {
    const run = runs[ri]
    const bold = baseBold || run.bold === true
    const clean = run.text.replace(/<br\s*\/?>/gi, '\n').replace(/\r\n?/g, '\n')
    for (let ci = 0; ci < clean.length; ci += 1) {
      const ch = clean[ci]
      out.push({
        ch,
        widthPt: ch === '\n' ? 0 : measureCharWidthPt(ch, fontSizePt, bold),
      })
    }
  }
  return out
}

function effectiveGlyphAdvancePt(
  glyphs: readonly PlainGlyph[],
  idx: number,
  lineStart: number,
  fontSizePt: number,
): number {
  let w = glyphs[idx].widthPt
  if (idx > lineStart) {
    const prevCh = glyphs[idx - 1].ch
    const ch = glyphs[idx].ch
    if (
      (CJK_CHAR_RE.test(prevCh) && LATIN_DIGIT_RE.test(ch))
      || (LATIN_DIGIT_RE.test(prevCh) && CJK_CHAR_RE.test(ch))
    ) {
      w += 0.125 * fontSizePt
    }
  }
  return w
}

/**
 * 离散逐行折行测算（与 Word `<w:kinsoku/>`、ASCII 词边界保护、中西文 0.125em 留白及前端 `layoutParaAtoms` 同源）。
 */
export function estimateTextLinesPt(
  rawText: string,
  contentWidthPt: number,
  fontSizePt: number,
  firstIndentChars = 0,
  baseBold = false,
  revisions?: readonly OoxmlRevisionSegment[],
): number {
  const safeFontPt = Number.isFinite(fontSizePt) && fontSizePt > 0 ? fontSizePt : 12
  const safeWidthPt = Math.max(safeFontPt * 1.5, Number.isFinite(contentWidthPt) ? contentWidthPt : 415)
  const glyphs = extractPlainGlyphs(rawText, safeFontPt, baseBold, revisions)
  if (glyphs.length === 0) return 1

  let lineCount = 0
  let lineStart = 0
  let lineIdx = 0

  while (lineStart < glyphs.length) {
    const indentPt = lineIdx === 0 ? Math.max(0, firstIndentChars) * safeFontPt : 0
    let widthPt = indentPt
    let i = lineStart
    let broke = false

    while (i < glyphs.length) {
      if (glyphs[i].ch === '\n') {
        lineCount += 1
        lineStart = i + 1
        lineIdx += 1
        broke = true
        break
      }
      const w = effectiveGlyphAdvancePt(glyphs, i, lineStart, safeFontPt)
      if (i > lineStart && widthPt + w > safeWidthPt + 0.01) {
        let cut = i
        if (
          cut > lineStart
          && ASCII_TOKEN_CHAR_RE.test(glyphs[cut - 1].ch)
          && ASCII_TOKEN_CHAR_RE.test(glyphs[cut].ch)
        ) {
          let back = cut
          while (back > lineStart && ASCII_TOKEN_CHAR_RE.test(glyphs[back - 1].ch)) back -= 1
          if (back > lineStart) cut = back
        }
        let headSteps = 0
        while (
          headSteps < 2
          && cut > lineStart + 1
          && KINSOKU_NO_LINE_START_RE.test(glyphs[cut].ch)
        ) {
          cut -= 1
          headSteps += 1
          if (
            cut > lineStart
            && ASCII_TOKEN_CHAR_RE.test(glyphs[cut - 1].ch)
            && ASCII_TOKEN_CHAR_RE.test(glyphs[cut].ch)
          ) {
            let back = cut
            while (back > lineStart && ASCII_TOKEN_CHAR_RE.test(glyphs[back - 1].ch)) back -= 1
            if (back > lineStart) cut = back
          }
        }
        let tailSteps = 0
        while (
          tailSteps < 2
          && cut > lineStart + 1
          && KINSOKU_NO_LINE_END_RE.test(glyphs[cut - 1].ch)
        ) {
          cut -= 1
          tailSteps += 1
        }
        lineCount += 1
        lineStart = cut
        lineIdx += 1
        broke = true
        break
      }
      widthPt += w
      i += 1
    }

    if (!broke) {
      lineCount += 1
      break
    }
  }

  return Math.max(1, lineCount)
}

/* ================================ 表格物理行高与跨页拆行模型 ================================ */

interface EstimatedTableRow {
  heightPt: number
  remLines: number
  linePt: number
  vertPadPt: number
  canSplit: boolean
  minSplitH: number
  explicitRh: number | null
}

interface EstimatedTableLayout {
  rowCount: number
  colCount: number
  hasHeader: boolean
  tableChromePt: number
  headerRowH: number
  dataRows: EstimatedTableRow[]
}

function detectAllBorderlessCells(cells: readonly (readonly OoxmlTableCellSpec[])[] | undefined): boolean {
  if (cells == null || cells.length === 0) return false
  const rowCount = cells.length
  let visibleCount = 0
  for (let r = 0; r < rowCount; r += 1) {
    const row = cells[r]
    if (row == null) continue
    for (let c = 0; c < row.length; c += 1) {
      const cell = row[c]
      if (cell == null || cell.merged === true) continue
      visibleCount += 1
      const b = cell.borders
      const needTop = cell.vmerge !== 'continue'
      const needBottom = !(r + 1 < rowCount && cells[r + 1]?.[c]?.vmerge === 'continue')
      if (
        b == null
        || b.left !== 'none'
        || b.right !== 'none'
        || (needTop && b.top !== 'none')
        || (needBottom && b.bottom !== 'none')
      ) {
        return false
      }
    }
  }
  return visibleCount > 0
}

function estimateTableLayoutPt(
  block: OoxmlTableBlock,
  contentWidthCm: number,
  defaultTablePreset: TableStylePreset,
  tableText: DocTableTextStyle | undefined,
  defaultHeaderBold: boolean,
): EstimatedTableLayout {
  const rowCount = block.cells != null ? block.cells.length : block.rows.length
  let colCount = 0
  if (block.cells != null) {
    for (const r of block.cells) colCount = Math.max(colCount, r.length)
  } else {
    for (const r of block.rows) colCount = Math.max(colCount, r.length)
  }
  if (rowCount === 0 || colCount === 0) {
    return { rowCount: 0, colCount: 0, hasHeader: false, tableChromePt: 0, headerRowH: 0, dataRows: [] }
  }

  const preset: TableStylePreset = block.style ?? defaultTablePreset
  const isBorderless = preset === 'borderless' || detectAllBorderlessCells(block.cells)
  const mar = isBorderless ? COMPACT_TABLE_CELL_MAR_PT : STANDARD_TABLE_CELL_MAR_PT
  const horizPadPt = mar.left + mar.right
  const vertPadPt = mar.top + mar.bottom + (isBorderless ? 0 : 0.5)
  const tableChromePt = isBorderless ? 0 : (preset === 'doubleOuter' ? 3.0 : (preset === 'threeLine' ? 2.25 : 1.0))
  const headerExtraBorderPt = !isBorderless && (preset === 'doubleOuter' || preset === 'threeLine') ? 1.5 : 0

  const tSize = block.fontSize != null && Number.isFinite(block.fontSize) && block.fontSize > 0
    ? block.fontSize
    : (tableText?.size ?? 10.5)
  const tLineMult = tableText?.line ?? 1.15
  const isFixedTableLine = tableText?.linePt != null
    && Number.isFinite(tableText.linePt)
    && tableText.linePt > 0
    && (tableText.lineRule === 'exact' || tableText.lineRule === 'atLeast' || tableText.lineRule == null)
  const resolveTableCellLinePt = (sz: number): number => {
    const base = resolveLineHeightPt(sz, tLineMult, tableText?.linePt, tableText?.lineRule, tableText?.font)
    return isFixedTableLine ? base : base * TABLE_CELL_AUTO_LH_SCALE
  }
  const tLinePt = resolveTableCellLinePt(tSize)
  const hasHeader = block.header !== false
  const effHeaderBold = (block.headerBold ?? defaultHeaderBold) !== false

  const safeContentCm = Math.max(4, contentWidthCm)
  let colWidthsPt: number[]
  if (block.colWidths != null && block.colWidths.length >= colCount) {
    const raw = block.colWidths.slice(0, colCount).map((w) => Math.max(0.5, Number(w) || 0.5))
    const sum = raw.reduce((a, b) => a + b, 0)
    const scale = sum > safeContentCm ? safeContentCm / sum : 1
    colWidthsPt = raw.map((w) => w * scale * CM_TO_PT)
  } else if (colCount > 1) {
    const widthsCm = computeAutoTableColWidthsCm(block.rows, safeContentCm, {
      cells: block.cells,
      colCount,
      fontSizePt: tSize,
      compact: isBorderless,
    })
    colWidthsPt = widthsCm.map((cm) => cm * CM_TO_PT)
  } else {
    colWidthsPt = [safeContentCm * CM_TO_PT]
  }

  const allRows: EstimatedTableRow[] = []
  for (let r = 0; r < rowCount; r += 1) {
    const isHeaderRow = hasHeader && r === 0
    const cellRow: OoxmlTableCellSpec[] | undefined = block.cells?.[r]
    const strRow: string[] | undefined = block.rows[r]
    let maxContentPt = tLinePt
    let maxLines = 1
    let tallestLinePt = tLinePt

    for (let c = 0; c < colCount; c += 1) {
      const cell = cellRow?.[c]
      if (cell?.merged === true || cell?.vmerge === 'continue') continue
      const span = cell?.colspan != null && cell.colspan > 1 ? Math.min(cell.colspan, colCount - c) : 1
      let spanW = 0
      for (let k = 0; k < span && c + k < colCount; k += 1) spanW += colWidthsPt[c + k] ?? 0
      const innerW = Math.max(14, spanW - horizPadPt)
      const cellSizePt = cell?.fontSize != null && Number.isFinite(cell.fontSize) && cell.fontSize >= 5 && cell.fontSize <= 72
        ? cell.fontSize
        : tSize
      const cellLinePt = cellSizePt === tSize
        ? tLinePt
        : resolveTableCellLinePt(cellSizePt)
      const cellBold = cell?.bold === true || (isHeaderRow && effHeaderBold)
      const rawTxt = cell != null ? String(cell.text ?? '') : String(strRow?.[c] ?? '')
      let lines = rawTxt === '' && (cell?.revisions == null || cell.revisions.length === 0)
        ? 1
        : estimateTextLinesPt(rawTxt, innerW, cellSizePt, 0, cellBold, cell?.revisions)
      if (cell?.vmerge === 'restart' && block.cells != null) {
        let rowSpan = 1
        while (block.cells[r + rowSpan]?.[c]?.vmerge === 'continue') rowSpan += 1
        if (rowSpan > 1) lines = Math.max(1, Math.ceil(lines / rowSpan))
      }
      const contentPt = lines * cellLinePt
      if (contentPt > maxContentPt) {
        maxContentPt = contentPt
        tallestLinePt = cellLinePt
      }
      if (lines > maxLines) {
        maxLines = lines
      }
    }

    const rowVertPadPt = vertPadPt + (isHeaderRow ? headerExtraBorderPt : 0)
    const naturalH = maxContentPt + rowVertPadPt
    const rawRh = block.rowHeights?.[r]
    const explicitRh = rawRh != null && Number.isFinite(rawRh) && rawRh > 0 ? rawRh : null
    const heightPt = explicitRh != null ? Math.max(naturalH, explicitRh) : naturalH
    const canSplit = !isHeaderRow && maxLines > TABLE_ROW_CANT_SPLIT_MAX_LINES
    const minSplitH = TABLE_ROW_SPLIT_MIN_LINES * tallestLinePt + rowVertPadPt

    allRows.push({
      heightPt,
      remLines: maxLines,
      linePt: tallestLinePt,
      vertPadPt: rowVertPadPt,
      canSplit,
      minSplitH,
      explicitRh,
    })
  }

  return {
    rowCount,
    colCount,
    hasHeader,
    tableChromePt,
    headerRowH: hasHeader ? (allRows[0]?.heightPt ?? 24) : 0,
    dataRows: hasHeader ? allRows.slice(1) : allRows,
  }
}

/* ================================ 离散物理分页主状态机 ================================ */

function resolveCaptionStylePt(
  specific: DocCaptionStyle | undefined,
  fallback: DocCaptionStyle | undefined,
  defaultBefore: number,
  defaultAfter: number,
): { sizePt: number; bold: boolean; beforePt: number; afterPt: number; linePt: number } {
  const sizePt = specific?.size ?? fallback?.size ?? 10.5
  const bold = (specific?.bold ?? fallback?.bold) === true
  const beforePt = specific?.spaceBefore ?? specific?.before ?? fallback?.spaceBefore ?? fallback?.before ?? defaultBefore
  const afterPt = specific?.spaceAfter ?? specific?.after ?? fallback?.spaceAfter ?? fallback?.after ?? defaultAfter
  const lineMult = specific?.lineSpacing ?? specific?.line ?? fallback?.lineSpacing ?? fallback?.line ?? 1.0
  const font = specific?.font ?? fallback?.font ?? '黑体'
  const linePt = sizePt * wordAutoLineHeightValue(lineMult, font)
  return { sizePt, bold, beforePt, afterPt, linePt }
}

function formatEstCaptionText(
  label: '图' | '表',
  captionText: string,
  chapterNum: number,
  seqNum: number,
  captionNumbering: 'seq' | 'chapter' | 'field',
): string {
  return captionNumbering === 'seq'
    ? `${label} ${seqNum} ${captionText}`
    : `${label} ${Math.max(1, chapterNum)}-${seqNum} ${captionText}`
}

function minFirstDataRowStartPt(row: EstimatedTableRow | undefined): number {
  if (row == null) return 0
  if (!row.canSplit) return row.heightPt
  if (row.explicitRh != null && row.explicitRh > row.minSplitH) {
    return Math.min(row.heightPt, row.explicitRh)
  }
  return row.minSplitH
}

/**
 * 对 `OoxmlDocSpec` 执行与 Word OOXML 同源的离散物理分页估算，返回所有标题、图题、表题的 1-based 正文页码。
 */
export function estimateOoxmlTocPages(
  spec: OoxmlDocSpec | DocSpec,
  opts?: EstimateOoxmlTocPagesOpts,
): EstimatedOoxmlTocPages {
  const ooxmlSpec = spec as OoxmlDocSpec
  const rawBodyBlocks = ooxmlSpec.blocks ?? []
  const tocMaxLv = Math.max(1, Math.min(9, ooxmlSpec.toc?.maxLevel ?? 3))

  const headingPageByBlockIdx = new Map<number, number>()
  const figurePageByBlockIdx = new Map<number, number>()
  const tablePageByBlockIdx = new Map<number, number>()
  const tocPages: Array<{ blockIdx: number; level: number; rawTitle: string; page: number }> = []
  const lofPages: Array<{ blockIdx: number; caption: string; page: number }> = []
  const lotPages: Array<{ blockIdx: number; caption: string; page: number }> = []

  if (rawBodyBlocks.length === 0) {
    return {
      headingPageByBlockIdx,
      figurePageByBlockIdx,
      tablePageByBlockIdx,
      tocPages,
      lofPages,
      lotPages,
      totalBodyPages: 1,
    }
  }

  const bodyExt = (spec.styles?.body ?? {}) as DocStyle & { spaceBefore?: number; spaceAfter?: number; lineSpacing?: number }
  const bodyStyle: DocStyle = {
    font: spec.styles?.body?.font || DEFAULT_BODY_FONT,
    westFont: spec.styles?.body?.westFont || DEFAULT_WEST_FONT,
    size: spec.styles?.body?.size || 12,
    line: spec.styles?.body?.line ?? bodyExt.lineSpacing ?? 1.5,
    linePt: spec.styles?.body?.linePt,
    lineRule: spec.styles?.body?.lineRule,
    firstLineIndent: spec.styles?.body?.firstLineIndent ?? 0,
    align: spec.styles?.body?.align ?? 'justify',
    before: spec.styles?.body?.before ?? bodyExt.spaceBefore ?? 0,
    after: spec.styles?.body?.after ?? bodyExt.spaceAfter ?? 0,
  }
  const headings = resolveHeadingStyles(spec.styles?.heading)
  const numberingPreset: HeadingNumberingPreset = ooxmlSpec.headingNumbering ?? 'chapter'
  const defaultTablePreset: TableStylePreset =
    ooxmlSpec.tableStyle ?? (spec.table?.threeLine === true ? 'threeLine' : 'doubleOuter')
  const captionNumbering = spec.captionNumbering ?? 'field'
  const defaultHeaderBold = spec.table?.headerBold !== false

  const figCapStyle = resolveCaptionStylePt(spec.styles?.figureCaption, spec.styles?.caption, 4, 8)
  const tblCapStyle = resolveCaptionStylePt(spec.styles?.tableCaption, spec.styles?.caption, 8, 4)
  const IMG_BEFORE_PT = 6
  const IMG_AFTER_PT = 3
  const TBL_AFTER_PT = 10

  const baseSize = spec.page?.size ?? 'A4'
  const baseOrientation: PageOrientation = ooxmlSpec.page?.orientation === 'landscape' ? 'landscape' : 'portrait'
  const baseMargins: PageMarginsCm = {
    top: spec.page?.margins?.top ?? DEFAULT_MARGINS.top,
    bottom: spec.page?.margins?.bottom ?? DEFAULT_MARGINS.bottom,
    left: spec.page?.margins?.left ?? DEFAULT_MARGINS.left,
    right: spec.page?.margins?.right ?? DEFAULT_MARGINS.right,
  }
  const hasBodyHeader = ooxmlSpec.header != null && ooxmlSpec.header.text.trim() !== ''
  const hasBodyFooter = ooxmlSpec.footer?.pageNumber !== false

  let curFlowPaperSize = baseSize
  let curFlowOrientation: PageOrientation = baseOrientation
  let curSecProps: SectionProps = {
    size: curFlowPaperSize,
    orientation: curFlowOrientation,
    margins: baseMargins,
    headerRId: hasBodyHeader ? 'h' : undefined,
    footerRId: hasBodyFooter ? 'f' : undefined,
  }

  let page = 1
  let curY = 0
  let hasContentOnPage = false
  let secHasElements = false
  let softFlowTop = false
  let pendingPageBreakBefore = false

  let chapterCounter = 0
  let figCounter = 0
  let tblCounter = 0
  const headingCounters = [0, 0, 0, 0, 0, 0, 0, 0, 0]

  const availWidthPtOf = (sec: SectionProps): number => Math.max(72, contentWidthCmOf(sec) * CM_TO_PT)
  const availHeightPtOf = (sec: SectionProps): number => Math.max(180, contentHeightCmOf(sec) * CM_TO_PT - PAGE_SUBPIXEL_TOLERANCE_PT)

  const startHardNewPage = (): void => {
    page += 1
    curY = 0
    hasContentOnPage = false
    softFlowTop = false
  }

  const startSoftNewPage = (): void => {
    page += 1
    curY = 0
    hasContentOnPage = false
    softFlowTop = true
  }

  const measureHeadingBlockPt = (
    blk: OoxmlHeadingBlock,
    countersSnapshot: readonly number[],
    availW: number,
    suppressTop: boolean,
  ): number => {
    const lv = Math.max(1, Math.min(9, Math.round(blk.level)))
    const hStyle = headings[lv - 1]
    const hExt = hStyle as DocHeadingStyle & { spaceBefore?: number; spaceAfter?: number; lineSpacing?: number }
    const sizePt = blk.size ?? hStyle.size ?? 12
    const beforePt = suppressTop ? 0 : (hStyle.before ?? hExt.spaceBefore ?? 6)
    const afterPt = hStyle.after ?? hExt.spaceAfter ?? 3
    const linePt = blk.lineSpacing != null
      ? sizePt * wordAutoLineHeightValue(blk.lineSpacing, blk.font ?? hStyle.font)
      : resolveLineHeightPt(
        sizePt,
        hStyle.line ?? hExt.lineSpacing ?? 1.5,
        hStyle.linePt,
        hStyle.lineRule,
        blk.font ?? hStyle.font,
      )
    const numPrefix = formatHeadingNumPrefix(numberingPreset, countersSnapshot, lv)
    const rawHeadingText = numberingPreset !== 'none'
      ? stripLeadingHeadingNumber(blk.text)
      : blk.text
    const displayText = numPrefix !== '' ? `${numPrefix} ${rawHeadingText}` : rawHeadingText
    const lines = estimateTextLinesPt(displayText, availW, sizePt, 0, hStyle.bold !== false, blk.revisions)
    return beforePt + lines * linePt + afterPt
  }

  const resolveInlineImageBlockPt = (
    bi: number,
    blk: OoxmlImageBlock,
    sec: SectionProps,
    suppressTop: boolean,
    nextFigNum: number,
    chapNum: number,
  ): { corePt: number; fullPt: number } => {
    const hasCap = blk.caption != null && blk.caption.trim() !== ''
    const resolved = opts?.resolvedImages?.get(bi)
    let reqHCm: number
    if (resolved?.heightCm != null && Number.isFinite(resolved.heightCm) && resolved.heightCm > 0) {
      reqHCm = resolved.heightCm
    } else {
      const maxW = contentWidthCmOf(sec)
      const pageSafeMaxH = safeImageMaxHeightCm(sec, hasCap)
      const effMaxH = blk.maxHeight != null && blk.maxHeight > 0
        ? Math.min(blk.maxHeight, pageSafeMaxH)
        : pageSafeMaxH
      const dims = resolved?.widthPx != null && resolved.heightPx != null && resolved.widthPx > 0 && resolved.heightPx > 0
        ? { widthPx: resolved.widthPx, heightPx: resolved.heightPx }
        : { widthPx: 1000, heightPx: 620 }
      const imgSizeSpec: ImageSizeSpec = { ...blk, maxHeight: effMaxH }
      reqHCm = resolveImageSizeCm(imgSizeSpec, dims, maxW, maxW).heightCm
    }
    const topBefore = suppressTop ? 0 : IMG_BEFORE_PT
    const imgPt = reqHCm * CM_TO_PT
    if (!hasCap) {
      return { corePt: topBefore + imgPt, fullPt: topBefore + imgPt + IMG_AFTER_PT }
    }
    const capDisplay = formatEstCaptionText('图', blk.caption!.trim(), chapNum, nextFigNum, captionNumbering)
    const capLines = estimateTextLinesPt(capDisplay, availWidthPtOf(sec), figCapStyle.sizePt, 0, figCapStyle.bold)
    const capTextH = capLines * figCapStyle.linePt
    const corePt = topBefore + imgPt + IMG_AFTER_PT + figCapStyle.beforePt + capTextH
    const fullPt = corePt + figCapStyle.afterPt
    return { corePt, fullPt }
  }

  const estimateFollowNeedAfterHeadingChain = (
    nextStartIdx: number,
    sec: SectionProps,
    simChapterCounter: number,
  ): number => {
    let probe = nextStartIdx
    while (probe < rawBodyBlocks.length) {
      const nb = rawBodyBlocks[probe] as OoxmlBlock
      if (nb.kind === 'image' && opts?.resolvedImages?.get(probe)?.skipped === true) {
        probe += 1
        continue
      }
      if (nb.kind === 'section' || nb.kind === 'pagebreak' || nb.kind === 'orientation' || nb.kind === 'heading') {
        return 0
      }
      if (nb.kind === 'para') {
        if (nb.pageBreakBefore === true) return 0
        const pSize = nb.size ?? bodyStyle.size ?? 12
        const pBefore = nb.spaceBefore ?? bodyStyle.before ?? 0
        const pLinePt = resolveLineHeightPt(
          pSize,
          nb.lineSpacing ?? bodyStyle.line ?? 1.5,
          nb.linePt ?? (nb.lineSpacing != null ? undefined : bodyStyle.linePt),
          nb.lineRule ?? (nb.lineSpacing != null ? 'auto' : bodyStyle.lineRule),
          nb.font ?? bodyStyle.font,
        )
        // 对齐 Word `<w:keepNext/>` + `<w:widowControl w:val="0"/>`：标题链后至少容纳 1 行正文即可同页起排
        return pBefore + pLinePt
      }
      if (nb.kind === 'image') {
        const matchedRule = matchStandalonePageRule('image', nb.caption, nb.path, ooxmlSpec.imagePageRules)
        if (matchedRule != null && matchedRule.ownPage !== false) return 0
        const nextFig = captionNumbering === 'seq' ? figCounter + 1 : (simChapterCounter > chapterCounter ? 1 : figCounter + 1)
        return resolveInlineImageBlockPt(probe, nb, sec, false, nextFig, Math.max(1, simChapterCounter)).corePt
      }
      if (nb.kind === 'table') {
        const matchedRule = matchStandalonePageRule('table', nb.caption, undefined, ooxmlSpec.imagePageRules)
        if (matchedRule != null && matchedRule.ownPage !== false) return 0
        const layout = estimateTableLayoutPt(nb, contentWidthCmOf(sec), defaultTablePreset, spec.styles?.tableText, defaultHeaderBold)
        if (layout.rowCount === 0) return 0
        const hasCap = nb.caption != null && nb.caption.trim() !== ''
        let capPt = 0
        if (hasCap) {
          const nextTbl = captionNumbering === 'seq' ? tblCounter + 1 : (simChapterCounter > chapterCounter ? 1 : tblCounter + 1)
          const capDisplay = formatEstCaptionText('表', nb.caption!.trim(), Math.max(1, simChapterCounter), nextTbl, captionNumbering)
          const capLines = estimateTextLinesPt(capDisplay, availWidthPtOf(sec), tblCapStyle.sizePt, 0, tblCapStyle.bold)
          capPt = tblCapStyle.beforePt + capLines * tblCapStyle.linePt + tblCapStyle.afterPt
        }
        return capPt + layout.tableChromePt + layout.headerRowH + minFirstDataRowStartPt(layout.dataRows[0])
      }
      return 0
    }
    return 0
  }

  const paginateTableRows = (
    layout: EstimatedTableLayout,
    curAvailH: number,
    initialHadOtherContentOnPage: boolean,
  ): void => {
    const queue: EstimatedTableRow[] = layout.dataRows.map((r) => ({ ...r }))
    let rowsPlacedOnPage = 0
    let hadOtherContentOnPage = initialHadOtherContentOnPage
    let guard = 0
    const maxSteps = Math.max(64, queue.length * 16)

    while (queue.length > 0 && guard < maxSteps) {
      guard += 1
      const row = queue[0]
      const remAvail = curAvailH - curY
      if (row.heightPt <= remAvail + 0.01) {
        curY += row.heightPt
        queue.shift()
        rowsPlacedOnPage += 1
        continue
      }
      const isExtremeOnBlank = rowsPlacedOnPage === 0 && !hadOtherContentOnPage && row.heightPt > remAvail
      if ((row.canSplit || isExtremeOnBlank) && remAvail >= row.minSplitH) {
        const availTextPt = Math.max(0, remAvail - row.vertPadPt)
        const fitLines = Math.max(TABLE_ROW_SPLIT_MIN_LINES, Math.floor((availTextPt + 0.01) / row.linePt))
        if (fitLines < row.remLines) {
          curY += fitLines * row.linePt + row.vertPadPt
          row.remLines -= fitLines
          row.heightPt = row.remLines * row.linePt + row.vertPadPt
          row.canSplit = row.remLines > TABLE_ROW_CANT_SPLIT_MAX_LINES
          row.explicitRh = null
          startSoftNewPage()
          curY += layout.tableChromePt + layout.headerRowH
          hasContentOnPage = true
          secHasElements = true
          softFlowTop = false
          rowsPlacedOnPage = 0
          hadOtherContentOnPage = false
          continue
        }
      }
      if (rowsPlacedOnPage === 0 && !hadOtherContentOnPage) {
        // 极端退化行：高于整张空白页且无法继续按 minSplitH 切分，直接消耗并翻页避免死循环
        curY = curAvailH
        queue.shift()
        if (queue.length > 0) {
          startSoftNewPage()
          curY += layout.tableChromePt + layout.headerRowH
          hasContentOnPage = true
          secHasElements = true
          softFlowTop = false
        }
        continue
      }
      startSoftNewPage()
      curY += layout.tableChromePt + layout.headerRowH
      hasContentOnPage = true
      secHasElements = true
      softFlowTop = false
      rowsPlacedOnPage = 0
      hadOtherContentOnPage = false
    }
  }

  for (let bi = 0; bi < rawBodyBlocks.length; bi += 1) {
    const block = rawBodyBlocks[bi] as OoxmlBlock

    if (block.kind === 'section') {
      const hadPendingBreak = pendingPageBreakBefore
      pendingPageBreakBefore = false
      if (secHasElements && !hadPendingBreak) startHardNewPage()
      const nextMargins: PageMarginsCm = {
        top: block.margins?.top ?? baseMargins.top,
        bottom: block.margins?.bottom ?? baseMargins.bottom,
        left: block.margins?.left ?? baseMargins.left,
        right: block.margins?.right ?? baseMargins.right,
      }
      curFlowOrientation = block.orientation ?? baseOrientation
      curFlowPaperSize = block.size ?? baseSize
      curSecProps = {
        size: curFlowPaperSize,
        orientation: curFlowOrientation,
        margins: nextMargins,
        headerRId: block.header === false ? undefined : (hasBodyHeader || typeof block.header === 'object' ? 'h' : undefined),
        footerRId: block.footer === false || block.pageNumber === 'none' ? undefined : (hasBodyFooter ? 'f' : undefined),
      }
      secHasElements = false
      if (block.pageNumberStart != null && Number.isFinite(block.pageNumberStart) && block.pageNumberStart >= 1 && block.pageNumber !== 'none') {
        page = Math.round(block.pageNumberStart)
      }
      continue
    }

    if (block.kind === 'pagebreak') {
      if (secHasElements && !pendingPageBreakBefore) {
        pendingPageBreakBefore = true
        startHardNewPage()
      }
      continue
    }

    if (block.kind === 'orientation') {
      const hadPendingBreak = pendingPageBreakBefore
      pendingPageBreakBefore = false
      curFlowOrientation = block.orientation
      curFlowPaperSize = block.paperSize ?? baseSize
      if (!secHasElements) {
        curSecProps = { ...curSecProps, size: curFlowPaperSize, orientation: curFlowOrientation }
      } else {
        if (!hadPendingBreak) startHardNewPage()
        curSecProps = { ...curSecProps, size: curFlowPaperSize, orientation: curFlowOrientation }
        secHasElements = false
      }
      continue
    }

    if (block.kind === 'heading') {
      const firstLv = Math.max(1, Math.min(9, Math.round(block.level)))
      const firstStyle = headings[firstLv - 1]
      const isChapterBreak = firstLv === 1 && chapterCounter >= 1 && firstStyle.pageBreakBefore !== false
      const isExplicitPb = firstStyle.pageBreakBefore === true || (firstLv === 1 && firstStyle.pageBreakBefore !== false)

      if (isChapterBreak && secHasElements) {
        if (!pendingPageBreakBefore) startHardNewPage()
        secHasElements = false
        pendingPageBreakBefore = false
      } else if (firstLv === 1 && !secHasElements) {
        pendingPageBreakBefore = false
      } else if (firstLv >= 2 && firstStyle.pageBreakBefore === true) {
        if (hasContentOnPage && !pendingPageBreakBefore) startHardNewPage()
        pendingPageBreakBefore = false
      } else {
        pendingPageBreakBefore = false
      }

      // 构建连续 `<w:keepNext/>` 标题链并预估链后首个内容块的最小起排高度
      const curAvailW = availWidthPtOf(curSecProps)
      const curAvailH = availHeightPtOf(curSecProps)
      let chainEnd = bi
      while (chainEnd + 1 < rawBodyBlocks.length) {
        const curChainBlk = rawBodyBlocks[chainEnd] as OoxmlHeadingBlock
        const curChainLv = Math.max(1, Math.min(9, Math.round(curChainBlk.level)))
        if (headings[curChainLv - 1].keepNext === false) break
        const nextBlk = rawBodyBlocks[chainEnd + 1] as OoxmlBlock
        if (nextBlk.kind !== 'heading') break
        const nextLv = Math.max(1, Math.min(9, Math.round(nextBlk.level)))
        const nextHs = headings[nextLv - 1]
        if (nextHs.pageBreakBefore === true || (nextLv === 1 && nextHs.pageBreakBefore !== false)) break
        chainEnd += 1
      }

      const simCounters = headingCounters.slice()
      let simChapter = chapterCounter
      let chainH = 0
      for (let k = bi; k <= chainEnd; k += 1) {
        const hBlk = rawBodyBlocks[k] as OoxmlHeadingBlock
        const lv = Math.max(1, Math.min(9, Math.round(hBlk.level)))
        if (lv === 1) simChapter += 1
        simCounters[lv - 1] += 1
        for (let z = lv; z < simCounters.length; z += 1) simCounters[z] = 0
        const suppressTop = k === bi && !hasContentOnPage && softFlowTop && !isExplicitPb
        chainH += measureHeadingBlockPt(hBlk, simCounters, curAvailW, suppressTop)
      }

      const lastChainBlk = rawBodyBlocks[chainEnd] as OoxmlHeadingBlock
      const lastChainLv = Math.max(1, Math.min(9, Math.round(lastChainBlk.level)))
      const followNeed = headings[lastChainLv - 1].keepNext !== false
        ? estimateFollowNeedAfterHeadingChain(chainEnd + 1, curSecProps, simChapter)
        : 0

      if (hasContentOnPage && curY + chainH + followNeed > curAvailH + 0.01) {
        startSoftNewPage()
      }

      for (let k = bi; k <= chainEnd; k += 1) {
        const hBlk = rawBodyBlocks[k] as OoxmlHeadingBlock
        const lv = Math.max(1, Math.min(9, Math.round(hBlk.level)))
        const hStyle = headings[lv - 1]
        if (lv === 1) {
          chapterCounter += 1
          if (captionNumbering !== 'seq') {
            figCounter = 0
            tblCounter = 0
          }
        }
        headingCounters[lv - 1] += 1
        for (let z = lv; z < headingCounters.length; z += 1) headingCounters[z] = 0
        const hIsPb = hStyle.pageBreakBefore === true || (lv === 1 && hStyle.pageBreakBefore !== false)
        const suppressTop = k === bi && !hasContentOnPage && softFlowTop && !hIsPb
        const hPt = measureHeadingBlockPt(hBlk, headingCounters, curAvailW, suppressTop)

        headingPageByBlockIdx.set(k, page)
        if (lv <= tocMaxLv) {
          const rawTitle = (numberingPreset !== 'none' ? stripLeadingHeadingNumber(hBlk.text) : hBlk.text).trim()
          tocPages.push({ blockIdx: k, level: lv, rawTitle, page })
        }

        curY += hPt
        hasContentOnPage = true
        secHasElements = true
        softFlowTop = false
      }

      bi = chainEnd
      continue
    }

    if (block.kind === 'para') {
      const paraBlk = block as OoxmlParaBlock
      const normalizedText = paraBlk.text.replace(/\r/g, '')
      const paraSubs = paraBlk.revisions == null && normalizedText.includes('\n')
        ? normalizedText.split('\n')
        : [normalizedText]
      const needBreak = paraSubs.length > 0 ? pendingPageBreakBefore : false
      if (paraSubs.length > 0) pendingPageBreakBefore = false

      const curAvailW = availWidthPtOf(curSecProps)
      const curAvailH = availHeightPtOf(curSecProps)
      const pSize = paraBlk.size ?? bodyStyle.size ?? 12
      const pBefore = paraBlk.spaceBefore ?? bodyStyle.before ?? 0
      const pAfter = paraBlk.spaceAfter ?? bodyStyle.after ?? 0
      const pLinePt = resolveLineHeightPt(
        pSize,
        paraBlk.lineSpacing ?? bodyStyle.line ?? 1.5,
        paraBlk.linePt ?? (paraBlk.lineSpacing != null ? undefined : bodyStyle.linePt),
        paraBlk.lineRule ?? (paraBlk.lineSpacing != null ? 'auto' : bodyStyle.lineRule),
        paraBlk.font ?? bodyStyle.font,
      )
      const pIndentChars = paraBlk.firstLineIndent != null
        ? Math.max(0, paraBlk.firstLineIndent)
        : Math.max(0, bodyStyle.firstLineIndent ?? 0)

      for (let pi = 0; pi < paraSubs.length; pi += 1) {
        const effBreak = pi === 0 && (paraBlk.pageBreakBefore === true || needBreak)
        if (effBreak && !needBreak && hasContentOnPage) {
          startHardNewPage()
        }
        const totalLines = estimateTextLinesPt(
          paraSubs[pi],
          curAvailW,
          pSize,
          pIndentChars,
          paraBlk.bold === true,
          pi === 0 ? paraBlk.revisions : undefined,
        )
        let remLines = totalLines
        let isContinued = false
        let guard = 0
        while (remLines > 0 && guard < 200) {
          guard += 1
          const suppressTop = !hasContentOnPage && softFlowTop
          const topGap = (isContinued || suppressTop) ? 0 : pBefore
          const fitNeed = topGap + remLines * pLinePt
          if (curY + fitNeed <= curAvailH + 0.01) {
            curY += fitNeed + pAfter
            hasContentOnPage = true
            secHasElements = true
            softFlowTop = false
            break
          }
          const availForLines = curAvailH - curY - topGap
          const maxLines = Math.floor((availForLines + 0.01) / pLinePt)
          if (maxLines >= 1) {
            const take = Math.min(remLines, maxLines)
            curY += topGap + take * pLinePt
            hasContentOnPage = true
            secHasElements = true
            softFlowTop = false
            remLines -= take
            isContinued = true
            if (remLines > 0) {
              startSoftNewPage()
            } else {
              curY += pAfter
            }
          } else if (hasContentOnPage) {
            startSoftNewPage()
          } else {
            curY += topGap + pLinePt
            hasContentOnPage = true
            secHasElements = true
            softFlowTop = false
            remLines -= 1
            isContinued = true
            if (remLines > 0) startSoftNewPage()
          }
        }
      }
      continue
    }

    if (block.kind === 'image') {
      const resolved = opts?.resolvedImages?.get(bi)
      if (resolved?.skipped === true) continue
      const hasCap = block.caption != null && block.caption.trim() !== ''
      const matchedRule = matchStandalonePageRule('image', block.caption, block.path, ooxmlSpec.imagePageRules)

      if (matchedRule != null && matchedRule.ownPage !== false) {
        const hadPendingBreak = pendingPageBreakBefore
        pendingPageBreakBefore = false
        if (secHasElements && !hadPendingBreak) startHardNewPage()
        if (hasCap) {
          figCounter += 1
          const capText = block.caption!.trim()
          figurePageByBlockIdx.set(bi, page)
          lofPages.push({ blockIdx: bi, caption: capText, page })
        }
        hasContentOnPage = true
        secHasElements = true
        softFlowTop = false
        if (bi + 1 < rawBodyBlocks.length) {
          startHardNewPage()
          curSecProps = {
            size: curFlowPaperSize,
            orientation: curFlowOrientation,
            margins: baseMargins,
            headerRId: hasBodyHeader ? 'h' : undefined,
            footerRId: hasBodyFooter ? 'f' : undefined,
          }
          secHasElements = false
        }
        continue
      }

      pendingPageBreakBefore = false
      const curAvailH = availHeightPtOf(curSecProps)
      const nextFigNum = figCounter + 1
      const initSuppressTop = !hasContentOnPage && softFlowTop
      let dimsPt = resolveInlineImageBlockPt(bi, block, curSecProps, initSuppressTop, nextFigNum, Math.max(1, chapterCounter))
      if (hasContentOnPage && curY + dimsPt.corePt > curAvailH + 0.01) {
        startSoftNewPage()
        dimsPt = resolveInlineImageBlockPt(bi, block, curSecProps, true, nextFigNum, Math.max(1, chapterCounter))
      }
      if (hasCap) {
        figCounter += 1
        const capText = block.caption!.trim()
        figurePageByBlockIdx.set(bi, page)
        lofPages.push({ blockIdx: bi, caption: capText, page })
      }
      curY += Math.min(curAvailH, dimsPt.fullPt)
      hasContentOnPage = true
      secHasElements = true
      softFlowTop = false
      continue
    }

    if (block.kind === 'table') {
      const hasCap = block.caption != null && block.caption.trim() !== ''
      const matchedRule = matchStandalonePageRule('table', block.caption, undefined, ooxmlSpec.imagePageRules)

      if (matchedRule != null && matchedRule.ownPage !== false) {
        const hadPendingBreak = pendingPageBreakBefore
        pendingPageBreakBefore = false
        if (secHasElements && !hadPendingBreak) startHardNewPage()
        const ruleMargins: PageMarginsCm = {
          top: Math.min(baseMargins.top, 2.0),
          bottom: Math.min(baseMargins.bottom, 2.0),
          left: Math.min(baseMargins.left, 1.8),
          right: Math.min(baseMargins.right, 1.8),
        }
        const tblSecProps: SectionProps = {
          size: matchedRule.size,
          orientation: matchedRule.orientation,
          margins: ruleMargins,
          headerRId: hasBodyHeader ? 'h' : undefined,
          footerRId: hasBodyFooter ? 'f' : undefined,
        }
        const tblAvailW = availWidthPtOf(tblSecProps)
        const tblAvailH = availHeightPtOf(tblSecProps)
        let capPt = 0
        if (hasCap) {
          tblCounter += 1
          const capText = block.caption!.trim()
          tablePageByBlockIdx.set(bi, page)
          lotPages.push({ blockIdx: bi, caption: capText, page })
          const capDisplay = formatEstCaptionText('表', capText, Math.max(1, chapterCounter), tblCounter, captionNumbering)
          const capLines = estimateTextLinesPt(capDisplay, tblAvailW, tblCapStyle.sizePt, 0, tblCapStyle.bold)
          capPt = tblCapStyle.beforePt + capLines * tblCapStyle.linePt + tblCapStyle.afterPt
        }
        const layout = estimateTableLayoutPt(block, contentWidthCmOf(tblSecProps), defaultTablePreset, spec.styles?.tableText, defaultHeaderBold)
        if (layout.rowCount > 0) {
          curY = capPt + layout.tableChromePt + layout.headerRowH
          hasContentOnPage = true
          secHasElements = true
          softFlowTop = false
          paginateTableRows(layout, tblAvailH, false)
          curY += TBL_AFTER_PT
        } else if (hasCap) {
          curY = capPt
          hasContentOnPage = true
          secHasElements = true
          softFlowTop = false
        }
        if (bi + 1 < rawBodyBlocks.length) {
          startHardNewPage()
          curSecProps = {
            size: curFlowPaperSize,
            orientation: curFlowOrientation,
            margins: baseMargins,
            headerRId: hasBodyHeader ? 'h' : undefined,
            footerRId: hasBodyFooter ? 'f' : undefined,
          }
          secHasElements = false
        }
        continue
      }

      const needBreak = pendingPageBreakBefore
      pendingPageBreakBefore = false
      const curAvailW = availWidthPtOf(curSecProps)
      const curAvailH = availHeightPtOf(curSecProps)
      const layout = estimateTableLayoutPt(block, contentWidthCmOf(curSecProps), defaultTablePreset, spec.styles?.tableText, defaultHeaderBold)

      if (layout.rowCount === 0) {
        if (hasCap) {
          const nextTblNum = tblCounter + 1
          const capText = block.caption!.trim()
          const capDisplay = formatEstCaptionText('表', capText, Math.max(1, chapterCounter), nextTblNum, captionNumbering)
          const capLines = estimateTextLinesPt(capDisplay, curAvailW, tblCapStyle.sizePt, 0, tblCapStyle.bold)
          const topBefore = (!hasContentOnPage && softFlowTop) ? 0 : tblCapStyle.beforePt
          const capCorePt = topBefore + capLines * tblCapStyle.linePt
          if (hasContentOnPage && curY + capCorePt > curAvailH + 0.01) startSoftNewPage()
          tblCounter += 1
          tablePageByBlockIdx.set(bi, page)
          lotPages.push({ blockIdx: bi, caption: capText, page })
          const finalTop = (!hasContentOnPage && softFlowTop) ? 0 : tblCapStyle.beforePt
          curY += finalTop + capLines * tblCapStyle.linePt + tblCapStyle.afterPt
          hasContentOnPage = true
          secHasElements = true
          softFlowTop = false
        } else if (needBreak) {
          pendingPageBreakBefore = true
        }
        continue
      }

      const capText = hasCap ? block.caption!.trim() : ''
      const nextTblNum = tblCounter + 1
      const capLines = hasCap
        ? estimateTextLinesPt(
          formatEstCaptionText('表', capText, Math.max(1, chapterCounter), nextTblNum, captionNumbering),
          curAvailW,
          tblCapStyle.sizePt,
          0,
          tblCapStyle.bold,
        )
        : 0
      const capCorePt = hasCap ? capLines * tblCapStyle.linePt + tblCapStyle.afterPt : 0
      const initTopBefore = (!hasContentOnPage && softFlowTop) ? 0 : (hasCap ? tblCapStyle.beforePt : 0)
      const minStartNeed = initTopBefore + capCorePt + layout.tableChromePt + layout.headerRowH + minFirstDataRowStartPt(layout.dataRows[0])
      if (hasContentOnPage && curY + minStartNeed > curAvailH + 0.01) {
        startSoftNewPage()
      }
      const hadOtherContent = hasContentOnPage
      if (hasCap) {
        tblCounter += 1
        tablePageByBlockIdx.set(bi, page)
        lotPages.push({ blockIdx: bi, caption: capText, page })
      }
      const effTopBefore = (!hasContentOnPage && softFlowTop) ? 0 : (hasCap ? tblCapStyle.beforePt : 0)
      curY += effTopBefore + capCorePt + layout.tableChromePt + layout.headerRowH
      hasContentOnPage = true
      secHasElements = true
      softFlowTop = false

      paginateTableRows(layout, curAvailH, hadOtherContent)
      curY += TBL_AFTER_PT
      continue
    }
  }

  return {
    headingPageByBlockIdx,
    figurePageByBlockIdx,
    tablePageByBlockIdx,
    tocPages,
    lofPages,
    lotPages,
    totalBodyPages: Math.max(1, page),
  }
}

/* ================================ 第 1 层预览页码快照 1:1 校验覆盖 ================================ */

function isPositiveIntPage(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= 1
}

/**
 * 严格校验前端全书预览页码快照并覆盖对应 `tocEntries / lofEntries / lotEntries` 的 `estPage`：
 *  - 目录：将 `hints.headings` 过滤至 `level <= tocMaxLevel`，仅当条数相等且逐条满足层级一致、
 *    去编号标题 `stripLeadingHeadingNumber(text).trim()` 一致、页码为正整数时整组覆盖；
 *  - 图目录/表目录：仅当条数相等且逐条去首尾空白题注一致、页码为正整数时整组覆盖；
 *  - 任意校验不通过时静默保持第 2 层估算器页码，不抛错、不污染部分条目。
 */
export function applyOoxmlTocPageHints(
  targets: ApplyTocPageHintsTargets,
  hints: OoxmlTocPageHints | undefined,
  options: { tocMaxLevel: number },
): ApplyTocPageHintsResult {
  let tocApplied = false
  let lofApplied = false
  let lotApplied = false
  if (hints == null) return { tocApplied, lofApplied, lotApplied }

  const maxLv = Math.max(1, Math.min(9, Math.round(options.tocMaxLevel)))

  if (
    Array.isArray(hints.headings)
    && targets.tocEntries.length > 0
    && targets.tocRawTitles.length === targets.tocEntries.length
  ) {
    const filtered = hints.headings.filter((h) => h != null && typeof h.level === 'number' && Math.round(h.level) >= 1 && Math.round(h.level) <= maxLv)
    if (filtered.length === targets.tocEntries.length) {
      let allMatch = true
      for (let i = 0; i < filtered.length; i += 1) {
        const h = filtered[i]
        const entry = targets.tocEntries[i]
        if (
          !isPositiveIntPage(h.page)
          || Math.round(h.level) !== entry.level
          || stripLeadingHeadingNumber(String(h.text ?? '')).trim() !== stripLeadingHeadingNumber(String(targets.tocRawTitles[i] ?? '')).trim()
        ) {
          allMatch = false
          break
        }
      }
      if (allMatch) {
        for (let i = 0; i < filtered.length; i += 1) {
          targets.tocEntries[i].estPage = filtered[i].page
        }
        tocApplied = true
      }
    }
  }

  if (
    Array.isArray(hints.figures)
    && targets.lofEntries.length > 0
    && targets.lofRawCaptions.length === targets.lofEntries.length
    && hints.figures.length === targets.lofEntries.length
  ) {
    let allMatch = true
    for (let i = 0; i < hints.figures.length; i += 1) {
      const f = hints.figures[i]
      if (
        f == null
        || !isPositiveIntPage(f.page)
        || String(f.text ?? '').trim() !== String(targets.lofRawCaptions[i] ?? '').trim()
      ) {
        allMatch = false
        break
      }
    }
    if (allMatch) {
      for (let i = 0; i < hints.figures.length; i += 1) {
        targets.lofEntries[i].estPage = hints.figures[i].page
      }
      lofApplied = true
    }
  }

  if (
    Array.isArray(hints.tables)
    && targets.lotEntries.length > 0
    && targets.lotRawCaptions.length === targets.lotEntries.length
    && hints.tables.length === targets.lotEntries.length
  ) {
    let allMatch = true
    for (let i = 0; i < hints.tables.length; i += 1) {
      const t = hints.tables[i]
      if (
        t == null
        || !isPositiveIntPage(t.page)
        || String(t.text ?? '').trim() !== String(targets.lotRawCaptions[i] ?? '').trim()
      ) {
        allMatch = false
        break
      }
    }
    if (allMatch) {
      for (let i = 0; i < hints.tables.length; i += 1) {
        targets.lotEntries[i].estPage = hints.tables[i].page
      }
      lotApplied = true
    }
  }

  return { tocApplied, lofApplied, lotApplied }
}
