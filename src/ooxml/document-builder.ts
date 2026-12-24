/**
 * OOXML 段落/跨页表格/目录域/分节页眉页脚组装与 buildDocx 主构建器（docout 层）。
 */
import { computeAutoTableColWidthsCm, TABLE_ROW_CANT_SPLIT_MAX_LINES, visualTableTextWeight } from '../doc-metrics.js'
import { stripLeadingHeadingNumber } from '../headingnum.js'
import { matchStandalonePageRule } from '../imagepagerule.js'
import type { DocCaptionStyle, DocSpec, DocStyle, DocTableTextStyle } from '../docgen.js'
import type { CellBorderSide, TableCellBorders, TableColAlign } from '../tablemerge.js'
import { buildRPrXml, buildSpacingXml, cmToEmu, cmToTwips, COVER_WORD_LH_RATIO, DEFAULT_BODY_FONT, DEFAULT_MARGINS, DEFAULT_WEST_FONT, defaultCompress, escXml, type HeadingNumberingPreset, type ImageCropRect, type ImageSizeSpec, mapAlign, normalizeHexColor, type OoxmlBlock, type OoxmlBuildOptions, type OoxmlCoverLineSpec, type OoxmlDocSpec, type OoxmlFooterConfig, type OoxmlHeaderConfig, type OoxmlHeadingBlock, type OoxmlImageSkippedMeta, type OoxmlParaBlock, type OoxmlRevisionMeta, type OoxmlRevisionSegment, type OoxmlTableCellSpec, type OoxmlTocStyles, packZip, type PageMarginsCm, type PageNumberFormat, type PageOrientation, paperSizeCm, ptToTwips, R_NS, resolveCroppedImageDims, resolveImageSizeCm, type RunStyleOpts, type TableStylePreset, type TextAlign, type TocTabLeader, UTF8_ENC, W_NS, type ZipInputEntry } from './types-media.js'
import { attachSectPrToSection, buildBackgroundAnchorXml, buildFieldXml, buildInlineDrawingXml, buildNumberingXml, buildRevisionRunsXml, buildSectPrXml, buildSettingsXml, buildStylesXml, buildTextRunsXml, contentWidthCmOf, formatHeadingNumPrefix, type MediaAsset, PackageBuilder, type RelEntry, resolveHeadingStyles, safeImageMaxHeightCm, type SectionChunk, type SectionProps, tableStyleIdFor } from './styles-parts.js'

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
    underline?: boolean
    strike?: boolean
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
    wordWrap?: boolean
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
  if (opts.wordWrap === false) pPrParts.push('<w:wordWrap w:val="0"/>')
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
    underline: opts.underline,
    strike: opts.strike,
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
  pageBreakBefore?: boolean,
): string {
  const font = captionStyle?.font ?? '黑体'
  const capWest = captionStyle?.westFont ?? westFont
  const size = captionStyle?.size ?? 10.5
  const rPr = buildRPrXml({ font, westFont: capWest, size, bold: captionStyle?.bold })
  const styleId = label === '图' ? 'FigureCaption' : 'TableCaption'
  const keepNext = label === '表' ? '<w:keepNext/>' : ''
  const pbb = pageBreakBefore === true ? '<w:pageBreakBefore/>' : ''
  const pPr = `<w:pPr><w:pStyle w:val="${styleId}"/>${keepNext}${pbb}<w:ind w:firstLine="0" w:firstLineChars="0"/></w:pPr>`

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
  return visualTableTextWeight(s)
}

/**
 * 与前端共用 `src/doc-metrics.ts` 的 `computeAutoTableColWidthsCm`（单位转换为 twips）：
 *  - 确保导出 Word `<w:tblGrid><w:gridCol>` 与前端 `<colgroup>` 100% 同源对齐；
 *  - 末列吸收四舍五入尾差，保证列宽总和精确等于 `totalTwips`。
 */
function estimateAutoColTwips(
  rows: string[][],
  cells: OoxmlTableCellSpec[][] | undefined,
  colCount: number,
  totalTwips: number,
  fontSizePt: number,
  compact = false,
): number[] {
  const contentWidthCm = (totalTwips * 2.54) / 1440
  const widthsCm = computeAutoTableColWidthsCm(rows, contentWidthCm, {
    cells,
    colCount,
    fontSizePt,
    compact,
  })
  const raw = widthsCm.map((cm) => Math.max(360, cmToTwips(cm)))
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
    pageBreakBefore?: boolean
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
    colTwips.push(...estimateAutoColTwips(tbl.rows, tbl.cells, colCount, totalTwips, tSize, tbl.style === 'borderless'))
  } else {
    const each = Math.floor(totalTwips / colCount)
    for (let c = 0; c < colCount; c += 1) {
      colTwips.push(c === colCount - 1 ? totalTwips - each * (colCount - 1) : each)
    }
  }
  const actualTblW = colTwips.reduce((a, b) => a + b, 0)

  const hasHeader = tbl.header !== false

  // 预计算每个物理格归属的 <w:tc> 列索引与初始框线（含 vmerge=continue 继承），
  // 再做共享边双向压制兜底与全表无框线检测，避免相邻格默认边线在 Word/LibreOffice 中复活。
  const gridCells: OoxmlTableCellSpec[][] = []
  const rowOwnerCol: Array<Array<number | null>> = []
  const cellSpans: number[][] = []
  const baseBorders: Array<Array<TableCellBorders | undefined>> = []

  for (let r = 0; r < rowCount; r += 1) {
    const rawRow: OoxmlTableCellSpec[] = tbl.cells != null
      ? (tbl.cells[r] ?? [])
      : (tbl.rows[r] ?? []).map((text) => ({ text }))
    const normRow: OoxmlTableCellSpec[] = []
    const owners = new Array<number | null>(colCount).fill(null)
    const spans = new Array<number>(colCount).fill(0)
    const bRow = new Array<TableCellBorders | undefined>(colCount).fill(undefined)
    for (let c = 0; c < colCount; c += 1) {
      normRow.push(rawRow[c] ?? { text: '' })
    }
    gridCells.push(normRow)
    for (let c = 0; c < colCount; c += 1) {
      const cell = normRow[c]
      if (cell.merged === true) continue
      const span = cell.colspan != null && cell.colspan > 1 ? Math.min(cell.colspan, colCount - c) : 1
      spans[c] = span
      for (let k = 0; k < span; k += 1) owners[c + k] = c
    }
    rowOwnerCol.push(owners)
    cellSpans.push(spans)
    baseBorders.push(bRow)
  }

  for (let r = 0; r < rowCount; r += 1) {
    for (let c = 0; c < colCount; c += 1) {
      const cell = gridCells[r][c]
      if (cell.merged === true) continue
      let eff: TableCellBorders | undefined = cell.borders != null ? { ...cell.borders } : undefined
      if (cell.vmerge === 'continue' && tbl.cells != null) {
        let headR = r - 1
        while (headR > 0 && gridCells[headR]?.[c]?.vmerge === 'continue') headR -= 1
        const headBorders = gridCells[headR]?.[c]?.borders
        if (headBorders != null) {
          const isLastMergedRow = gridCells[r + 1]?.[c]?.vmerge !== 'continue'
          const inherited: TableCellBorders = {
            ...(headBorders.left != null ? { left: headBorders.left } : {}),
            ...(headBorders.right != null ? { right: headBorders.right } : {}),
            ...(isLastMergedRow && headBorders.bottom != null ? { bottom: headBorders.bottom } : {}),
            ...(eff ?? {}),
          }
          if (Object.keys(inherited).length > 0) eff = inherited
        }
      }
      baseBorders[r][c] = eff
    }
  }

  const resolvedBorders: Array<Array<TableCellBorders | undefined>> = baseBorders.map((row) =>
    row.map((b) => (b != null ? { ...b } : undefined)),
  )
  const isExplicitVisible = (v: TableCellBorders[CellBorderSide]): boolean => v === 'single' || v === 'double'
  const setSuppressedSide = (r: number, c: number, side: CellBorderSide): void => {
    const cur = resolvedBorders[r][c]
    if (isExplicitVisible(cur?.[side])) return
    resolvedBorders[r][c] = { ...(cur ?? {}), [side]: 'none' }
  }

  // 水平共享边双向压制（同行相邻 <w:tc>）
  for (let r = 0; r < rowCount; r += 1) {
    for (let c = 0; c < colCount; c += 1) {
      const span = cellSpans[r][c]
      if (span <= 0) continue
      const nextCol = c + span
      if (nextCol >= colCount) continue
      const rightC = rowOwnerCol[r][nextCol]
      if (rightC == null) continue
      if (baseBorders[r][c]?.right === 'none') setSuppressedSide(r, rightC, 'left')
      if (baseBorders[r][rightC]?.left === 'none') setSuppressedSide(r, c, 'right')
    }
  }

  // 垂直共享边双向压制（相邻行物理列区间全覆盖才压制，兼顾 colspan 与 vmerge）
  for (let r = 0; r + 1 < rowCount; r += 1) {
    for (let c = 0; c < colCount; c += 1) {
      const span = cellSpans[r][c]
      if (span <= 0) continue
      if (gridCells[r + 1][c]?.vmerge === 'continue') continue
      let allBelowSuppressTop = true
      for (let x = c; x < c + span; x += 1) {
        const belowC = rowOwnerCol[r + 1][x]
        if (belowC == null || gridCells[r + 1][belowC]?.vmerge === 'continue' || baseBorders[r + 1][belowC]?.top !== 'none') {
          allBelowSuppressTop = false
          break
        }
      }
      if (allBelowSuppressTop) setSuppressedSide(r, c, 'bottom')
    }
    for (let c = 0; c < colCount; c += 1) {
      const span = cellSpans[r + 1][c]
      if (span <= 0) continue
      if (gridCells[r + 1][c]?.vmerge === 'continue') continue
      let allAboveSuppressBottom = true
      for (let x = c; x < c + span; x += 1) {
        const aboveC = rowOwnerCol[r][x]
        if (aboveC == null || gridCells[r + 1][x]?.vmerge === 'continue' || baseBorders[r][aboveC]?.bottom !== 'none') {
          allAboveSuppressBottom = false
          break
        }
      }
      if (allAboveSuppressBottom) setSuppressedSide(r + 1, c, 'top')
    }
  }

  // 检测是否全表所有可见单元格四边均已被设为 'none'
  let visibleCellCount = 0
  let allVisibleCellsBorderless = true
  for (let r = 0; r < rowCount && allVisibleCellsBorderless; r += 1) {
    for (let c = 0; c < colCount; c += 1) {
      if (cellSpans[r][c] <= 0) continue
      visibleCellCount += 1
      const cell = gridCells[r][c]
      const rb = resolvedBorders[r][c]
      const needTop = cell.vmerge !== 'continue'
      const needBottom = !(r + 1 < rowCount && gridCells[r + 1][c]?.vmerge === 'continue')
      if (
        rb == null
        || rb.left !== 'none'
        || rb.right !== 'none'
        || (needTop && rb.top !== 'none')
        || (needBottom && rb.bottom !== 'none')
      ) {
        allVisibleCellsBorderless = false
        break
      }
    }
  }
  const isBorderlessTable = tbl.style === 'borderless' || (visibleCellCount > 0 && allVisibleCellsBorderless)
  const styleId = tableStyleIdFor(isBorderlessTable ? 'borderless' : tbl.style)
  const tblLook = hasHeader
    ? '<w:tblLook w:val="04A0" w:firstRow="1" w:lastRow="0" w:firstColumn="0" w:lastColumn="0" w:noHBand="0" w:noVBand="1"/>'
    : '<w:tblLook w:val="0000" w:firstRow="0" w:lastRow="0" w:firstColumn="0" w:lastColumn="0" w:noHBand="1" w:noVBand="1"/>'
  const inlineBorderlessTblBorders = isBorderlessTable
    ? '<w:tblBorders>'
      + '<w:top w:val="none" w:sz="0" w:space="0" w:color="auto"/>'
      + '<w:left w:val="none" w:sz="0" w:space="0" w:color="auto"/>'
      + '<w:bottom w:val="none" w:sz="0" w:space="0" w:color="auto"/>'
      + '<w:right w:val="none" w:sz="0" w:space="0" w:color="auto"/>'
      + '<w:insideH w:val="none" w:sz="0" w:space="0" w:color="auto"/>'
      + '<w:insideV w:val="none" w:sz="0" w:space="0" w:color="auto"/>'
      + '</w:tblBorders>'
    : ''

  const tblPr =
    `<w:tblPr>` +
    `<w:tblStyle w:val="${styleId}"/>` +
    `<w:tblW w:w="${actualTblW}" w:type="dxa"/>` +
    `<w:jc w:val="center"/>` +
    inlineBorderlessTblBorders +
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
    if (isHeaderRow || maxEstLines <= TABLE_ROW_CANT_SPLIT_MAX_LINES) trPrParts.push('<w:cantSplit/>')
    if (isHeaderRow) trPrParts.push('<w:tblHeader/>')
    const rowH = tbl.rowHeights?.[r]
    if (rowH != null && Number.isFinite(rowH) && rowH > 0) {
      // rowHeights 语义为「整行物理总高（pt，含单元格上下内边距与框线）」；
      // Word / LibreOffice 对 <w:trHeight> 解释为单元格内容区高度并在外侧额外叠加 tblCellMar + border，
      // 写出前扣除对应表格样式的垂直开销（有框线表 3+3+0.5=6.5pt，无边框表 2+2=4pt），下限 6pt。
      const cellVertOverheadPt = isBorderlessTable ? 4 : 6.5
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

      const effBorders = resolvedBorders[r][c]

      if (effBorders != null) {
        const tcBorderSides: string[] = []
        const sideOrder: readonly CellBorderSide[] = ['top', 'left', 'bottom', 'right']
        for (const side of sideOrder) {
          const bv = effBorders[side]
          if (bv === 'none') {
            tcBorderSides.push(`<w:${side} w:val="nil"/>`)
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
      const cellSize = cell.fontSize != null && Number.isFinite(cell.fontSize) && cell.fontSize >= 5 && cell.fontSize <= 72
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
        pageBreakBefore: tbl.pageBreakBefore === true && r === 0 && c === 0 ? true : undefined,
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

export interface TocEntryItem {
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
  const resolveImageCrop = options.resolveImageCrop
  const compress = options.compress ?? defaultCompress

  const resolveEffectiveImage = (
    imgPath: string,
    imgBytes: Uint8Array,
    asset: MediaAsset,
    explicitCrop?: ImageCropRect,
  ): { crop?: ImageCropRect; dims: { widthPx: number; heightPx: number } } => {
    const crop = explicitCrop
      ?? resolveImageCrop?.(imgPath, imgBytes, asset.info)
      ?? asset.info.crop
    const dims = resolveCroppedImageDims(asset.info, crop)
    return { crop, dims }
  }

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
  const baseOrientation: PageOrientation = ooxmlSpec.page?.orientation === 'landscape' ? 'landscape' : 'portrait'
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
    const coverBaseSize = ooxmlSpec.cover.size ?? baseSize
    let curCoverSize: string = coverBaseSize
    let curCoverOrient: PageOrientation = ooxmlSpec.cover.orientation ?? baseOrientation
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
    let coverDim = paperSizeCm(curCoverSize, curCoverOrient)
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
          size: curCoverSize,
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

      // 页面方向 / 纸张大小 / 页边距切换（含【页边距|...】、【页面方向】或带方向/幅面的【封面分页|横向|A3】）：按节更新纸张规格与页边距，空节就地更新不产生空白首页
      if (isPureControl && (line.orientation != null || line.paperSize != null || line.margins != null)) {
        const nextOrient = line.orientation ?? curCoverOrient
        const nextSize = line.paperSize ?? (line.orientation != null ? coverBaseSize : curCoverSize)
        const nextMargins: PageMarginsCm = line.margins != null
          ? {
            top: line.margins.top ?? curCoverMargins.top,
            bottom: line.margins.bottom ?? curCoverMargins.bottom,
            left: line.margins.left ?? curCoverMargins.left,
            right: line.margins.right ?? curCoverMargins.right,
          }
          : curCoverMargins
        const orientChanged = nextOrient !== curCoverOrient
        const sizeChanged = nextSize !== curCoverSize
        const marginsChanged = nextMargins.top !== curCoverMargins.top
          || nextMargins.bottom !== curCoverMargins.bottom
          || nextMargins.left !== curCoverMargins.left
          || nextMargins.right !== curCoverMargins.right
        if (coverElements.length === 0 && coverHeaderParas.length === 0 && coverFooterParas.length === 0) {
          curCoverOrient = nextOrient
          curCoverSize = nextSize
          curCoverMargins = nextMargins
          coverDim = paperSizeCm(curCoverSize, curCoverOrient)
          coverContentW = Math.max(4, coverDim.w - curCoverMargins.left - curCoverMargins.right)
        } else if (orientChanged || sizeChanged || marginsChanged || line.pageBreakBefore === true) {
          flushCoverSection()
          curCoverOrient = nextOrient
          curCoverSize = nextSize
          curCoverMargins = nextMargins
          coverDim = paperSizeCm(curCoverSize, curCoverOrient)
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
              const { crop: effectiveCrop, dims: effDims } = resolveEffectiveImage(line.image, imgBytes, asset, line.crop)
              const { widthCm: reqW, heightCm: reqH } = resolveImageSizeCm(line, effDims, coverContentW, 4)
              const jc = mapAlign(line.align ?? 'center') ?? 'center'
              if (role === 'header') {
                const rId = addPartImageRel(coverHeaderRels, asset)
                const svgRId = asset.svgAsset != null ? addPartImageRel(coverHeaderRels, asset.svgAsset) : undefined
                const drawing = buildInlineDrawingXml(pkg.allocDocPrId(), rId, cmToEmu(reqW), cmToEmu(reqH), 'CoverHeaderImg', svgRId, line.rotate, effectiveCrop)
                coverHeaderParas.push(`<w:p><w:pPr><w:ind w:firstLine="0" w:firstLineChars="0"/><w:jc w:val="${jc}"/></w:pPr><w:r>${drawing}</w:r></w:p>`)
                continue
              }
              if (role === 'footer') {
                const rId = addPartImageRel(coverFooterRels, asset)
                const svgRId = asset.svgAsset != null ? addPartImageRel(coverFooterRels, asset.svgAsset) : undefined
                const drawing = buildInlineDrawingXml(pkg.allocDocPrId(), rId, cmToEmu(reqW), cmToEmu(reqH), 'CoverFooterImg', svgRId, line.rotate, effectiveCrop)
                coverFooterParas.push(`<w:p><w:pPr><w:ind w:firstLine="0" w:firstLineChars="0"/><w:jc w:val="${jc}"/></w:pPr><w:r>${drawing}</w:r></w:p>`)
                continue
              }
              // body 封面插图
              const rId = pkg.ensureDocImageRel(asset)
              const svgRId = asset.svgAsset != null ? pkg.ensureDocImageRel(asset.svgAsset) : undefined
              const drawing = buildInlineDrawingXml(pkg.allocDocPrId(), rId, cmToEmu(reqW), cmToEmu(reqH), 'CoverImg', svgRId, line.rotate, effectiveCrop)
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
          underline: line.underline,
          strike: line.strike,
          color: line.color,
          align: line.align ?? defaultCoverAlign,
          spaceBefore: line.spaceBefore ?? 0,
          spaceAfter: line.spaceAfter ?? 0,
          lineSpacing: spacing.lineSpacing,
          linePt: spacing.linePt,
          lineRule: spacing.lineRule,
          firstLineIndent: line.firstLineIndent ?? 0,
          snapToGrid: false,
          wordWrap: false,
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
    let curFlowOrientation: PageOrientation = baseOrientation
    let curFlowPaperSize: string = baseSize
    let currentSec: SectionChunk = {
      props: {
        size: curFlowPaperSize,
        orientation: curFlowOrientation,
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
      const hCm = paperSizeCm(props.size, props.orientation).h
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

    let pendingPageBreakBefore = false

    for (let bi = 0; bi < rawBodyBlocks.length; bi += 1) {
    const rawBlock = rawBodyBlocks[bi]
    const block = rawBlock as OoxmlBlock
    if (block.kind === 'section') {
      const hadPendingBreak = pendingPageBreakBefore
      pendingPageBreakBefore = false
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

      if (currentSec.elements.length > 0 && !hadPendingBreak) startEstNewPage()
      const nextOrient: PageOrientation = block.orientation ?? baseOrientation
      const nextSize: string = block.size ?? baseSize
      curFlowOrientation = nextOrient
      curFlowPaperSize = nextSize
      currentSec = {
        props: {
          size: nextSize,
          orientation: nextOrient,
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
      if (currentSec.elements.length > 0 && !pendingPageBreakBefore) {
        pendingPageBreakBefore = true
        startEstNewPage()
      }
      continue
    }

    if (block.kind === 'orientation') {
      const hadPendingBreak = pendingPageBreakBefore
      pendingPageBreakBefore = false
      curFlowOrientation = block.orientation
      curFlowPaperSize = block.paperSize ?? baseSize
      if (currentSec.elements.length === 0) {
        currentSec.props.orientation = curFlowOrientation
        currentSec.props.size = curFlowPaperSize
      } else {
        if (!hadPendingBreak) startEstNewPage()
        currentSec = {
          props: {
            ...currentSec.props,
            size: curFlowPaperSize,
            orientation: curFlowOrientation,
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
          if (!pendingPageBreakBefore) startEstNewPage()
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
      let needBreak = false
      if (lv === 1 && currentSec.elements.length === 0) {
        pendingPageBreakBefore = false
      } else {
        needBreak = pendingPageBreakBefore
        pendingPageBreakBefore = false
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
        ...(needBreak ? { pageBreakBefore: true } : {}),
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
      const normalizedParaText = block.text.replace(/\r/g, '')
      const paraLines = paraRevisions == null && normalizedParaText.includes('\n')
        ? normalizedParaText.split('\n')
        : [normalizedParaText]
      const pSize = block.size ?? bodyStyle.size
      const pLine = block.lineSpacing ?? bodyStyle.line ?? bodyExt.lineSpacing ?? 1.5
      const charsPerLine = Math.max(12, Math.floor((contentWidthCmOf(currentSec.props) * 28.346) / Math.max(8, pSize)))
      const needBreak = paraLines.length > 0 ? pendingPageBreakBefore : false
      if (paraLines.length > 0) pendingPageBreakBefore = false
      for (let pi = 0; pi < paraLines.length; pi += 1) {
        const effBreak = pi === 0 && (block.pageBreakBefore === true || needBreak)
        if (effBreak && !needBreak) startEstNewPage()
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
            pageBreakBefore: effBreak ? true : undefined,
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
      const { crop: effectiveCrop, dims: effDims } = resolveEffectiveImage(block.path, imgBytes, asset, block.crop)
      const rId = pkg.ensureDocImageRel(asset)
      const svgRId = asset.svgAsset != null ? pkg.ensureDocImageRel(asset.svgAsset) : undefined
      const hasCap = block.caption != null && block.caption.trim() !== ''
      const matchedRule = matchStandalonePageRule('image', block.caption, block.path, ooxmlSpec.imagePageRules)

      if (matchedRule != null && matchedRule.ownPage !== false) {
        const hadPendingBreak = pendingPageBreakBefore
        pendingPageBreakBefore = false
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
          if (!hadPendingBreak) startEstNewPage()
          targetSec = { props: imgSecProps, elements: [] }
          sections.push(targetSec)
        }
        const paperBaseW = ruleSize === 'A3' ? 29.7 : 21.0
        const paperBaseH = ruleSize === 'A3' ? 42.0 : 29.7
        const paperW = ruleOrient === 'landscape' ? paperBaseH : paperBaseW
        const availW = Math.max(8, paperW - ruleMargins.left - ruleMargins.right)
        const availH = safeImageMaxHeightCm(imgSecProps, hasCap)
        const isQuarterRule = block.rotate === 90 || block.rotate === 270
        const effRuleW = isQuarterRule ? effDims.heightPx : effDims.widthPx
        const effRuleH = isQuarterRule ? effDims.widthPx : effDims.heightPx
        const ratio = effRuleH > 0 ? effRuleW / effRuleH : 4 / 3
        let reqW = block.width != null && block.width > 0 ? Math.min(block.width, availW) : availW
        let reqH = reqW / Math.max(0.1, ratio)
        if (reqH > availH) {
          reqH = availH
          reqW = reqH * Math.max(0.1, ratio)
        }
        const ruleJc = mapAlign(block.align ?? 'center') ?? 'center'
        const drawing = buildInlineDrawingXml(
          pkg.allocDocPrId(),
          rId,
          cmToEmu(reqW),
          cmToEmu(reqH),
          `Figure_${pkg.media.length}`,
          svgRId,
          block.rotate,
          effectiveCrop,
        )
        const topSpacePt = Math.max(0, Math.round(((availH - reqH) / 2) * 28.346))
        targetSec.elements.push(
          `<w:p><w:pPr>${hasCap ? '<w:keepNext/>' : ''}<w:snapToGrid w:val="0"/><w:spacing w:before="${Math.round(topSpacePt * 20)}" w:after="80" w:line="240" w:lineRule="auto"/><w:ind w:firstLine="0" w:firstLineChars="0"/><w:jc w:val="${ruleJc}"/></w:pPr><w:r>${drawing}</w:r></w:p>`,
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
              size: curFlowPaperSize,
              orientation: curFlowOrientation,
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

      const needBreak = pendingPageBreakBefore
      pendingPageBreakBefore = false
      const maxW = contentWidthCmOf(currentSec.props)
      const pageSafeMaxH = safeImageMaxHeightCm(currentSec.props, hasCap)
      const effMaxH = block.maxHeight != null && block.maxHeight > 0
        ? Math.min(block.maxHeight, pageSafeMaxH)
        : pageSafeMaxH
      const imgSizeSpec: ImageSizeSpec = { ...block, maxHeight: effMaxH }
      const { widthCm: reqW, heightCm: reqH } = resolveImageSizeCm(
        imgSizeSpec,
        effDims,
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
        effectiveCrop,
      )
      currentSec.elements.push(
        `<w:p><w:pPr>${hasCap ? '<w:keepNext/>' : ''}${needBreak ? '<w:pageBreakBefore/>' : ''}<w:snapToGrid w:val="0"/><w:spacing w:before="120" w:after="60" w:line="240" w:lineRule="auto"/><w:ind w:firstLine="0" w:firstLineChars="0"/><w:jc w:val="${jc}"/></w:pPr><w:r>${drawing}</w:r></w:p>`,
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
        const hadPendingBreak = pendingPageBreakBefore
        pendingPageBreakBefore = false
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
          if (!hadPendingBreak) startEstNewPage()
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
              size: curFlowPaperSize,
              orientation: curFlowOrientation,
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
      const needBreak = pendingPageBreakBefore
      pendingPageBreakBefore = false
      if (hasCap) {
        ensureSpaceOrFlip(56)
        tblCounter += 1
        const capText = block.caption!.trim()
        let capXml = buildCaptionXml('表', capText, chapterCounter, tblCounter, captionNumbering, spec.styles?.tableCaption ?? spec.styles?.caption, westFont, needBreak)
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
          pageBreakBefore: !hasCap && needBreak ? true : undefined,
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
      } else if (!hasCap && needBreak) {
        pendingPageBreakBefore = true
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
      orientation: baseOrientation,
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
