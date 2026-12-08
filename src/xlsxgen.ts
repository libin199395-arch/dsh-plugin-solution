/**
 * 纯 TS 零外部依赖真公式 `.xlsx` 工作簿生成器（`docout` 层，兼容鸿蒙 DSHM `--jitless`）。
 *
 * 特点：
 *  - 仅依赖仓内 `src/zip.ts`、`src/formula.ts` 与 `src/tablemerge.ts`，零第三方 npm 包、零 Python、零 WASM；
 *  - 同时写出 `<f>` 活公式与 `<v>` 缓存实值，支持数值/文本/布尔/错误类型与自定义 `numFmt` 数字格式；
 *  - 完整还原表头加粗浅灰底纹、四边细实线边框、自动换行、列对齐、`【合并上】`/`【合并左】` 合并单元格与自适应列宽；
 *  - 自动剥离仓内行内样式标记（`〖粗〗`/`【底纹=...】`），数据行纯数字按数值格写入，Excel/WPS 打开即可二次运算。
 */
import { buildZip, type ZipEntryInput } from './zip.js'
import {
  formatCellCoord,
  parseCellNumericValue,
  parseFormulaMapJson,
  recalculateTableGrid,
  shiftFormulaByDelta,
  stripCellInlineMarkers,
  type TableFormulaMap,
} from './formula.js'
import { parseTableMerges } from './tablemerge.js'

export interface XlsxExportBlock {
  title?: string
  headers: string[]
  rows: string[][]
  aligns?: ReadonlyArray<'left' | 'center' | 'right'>
  colWidths?: ReadonlyArray<number>
  formulas?: TableFormulaMap
}

export interface XlsxExportSheet {
  name: string
  headers: string[]
  rows: string[][]
  aligns?: ReadonlyArray<'left' | 'center' | 'right'>
  colWidths?: ReadonlyArray<number>
  formulas?: TableFormulaMap
  blocks?: ReadonlyArray<XlsxExportBlock>
}

export interface ExtractedMdTable {
  index: number
  title: string
  caption: string
  heading: string
  headers: string[]
  rows: string[][]
  aligns: Array<'left' | 'center' | 'right'>
  colWidths?: number[]
  formulas?: TableFormulaMap
  formulaCount: number
  rawMarkdown: string
}

export type XlsxCombineMode = 'per-sheet' | 'single-sheet' | 'by-group'

export interface CombinedXlsxTableItem {
  title: string
  sheetName?: string
  headers: string[]
  rows: string[][]
  aligns?: ReadonlyArray<'left' | 'center' | 'right'>
  colWidths?: ReadonlyArray<number>
  formulas?: TableFormulaMap
}

function escapeXml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

/** 清洗 Excel Sheet 名（去除 `\/?*[]:` 与首尾单引号，限 31 字符并按大小写不敏感去重） */
export function sanitizeSheetName(raw: string, usedLower: Set<string>): string {
  let base = String(raw ?? '')
    .replace(/[\\/?*\[\]:]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^'+|'+$/g, '')
  if (base === '') base = '表格'
  if (base.length > 31) base = base.slice(0, 31).trim()
  let cand = base
  let seq = 2
  while (usedLower.has(cand.toLowerCase())) {
    const suffix = `(${seq})`
    const stem = base.slice(0, Math.max(1, 31 - suffix.length)).trim()
    cand = stem + suffix
    seq += 1
  }
  usedLower.add(cand.toLowerCase())
  return cand
}

/** 估算字符串在 Excel 单元格中的视觉字符宽度（CJK 计 2，ASCII 计 1） */
function visualColWidth(text: string): number {
  let maxLine = 0
  for (const line of text.split(/\r?\n/)) {
    let w = 0
    for (let i = 0; i < line.length; i += 1) {
      w += line.charCodeAt(i) > 0x7f ? 2 : 1
    }
    if (w > maxLine) maxLine = w
  }
  return maxLine
}

function inferNumericFmtFromText(raw: string): string | undefined {
  const clean = stripCellInlineMarkers(raw)
  if (clean === '') return undefined
  const isPct = clean.endsWith('%')
  const useComma = clean.includes(',')
  const prefixM = /^([¥￥$€£])/.exec(clean)
  const prefix = prefixM?.[1] ?? ''
  const body = isPct ? clean.slice(0, -1).trim() : clean
  const dotIdx = body.indexOf('.')
  const dec = dotIdx >= 0 ? Math.min(6, body.slice(dotIdx + 1).replace(/[^0-9]/g, '').length) : 0
  if (!isPct && !useComma && prefix === '' && dec === 0) return undefined
  const intPart = useComma ? '#,##0' : '0'
  const decPart = dec > 0 ? '.' + '0'.repeat(dec) : ''
  return prefix + intPart + decPart + (isPct ? '%' : '')
}

class StyleRegistry {
  private readonly numFmtIds = new Map<string, number>()
  private readonly customFmts: Array<{ id: number; code: string }> = []
  private nextNumFmtId = 164
  private readonly xfIndex = new Map<string, number>()
  private readonly xfs: Array<{ fontId: number; fillId: number; borderId: number; numFmtId: number; align: 'left' | 'center' | 'right'; wrap: boolean }> = []

  constructor() {
    // 索引 0：默认空白样式（OOXML 必需基线）
    this.xfs.push({ fontId: 0, fillId: 0, borderId: 0, numFmtId: 0, align: 'left', wrap: false })
  }

  private getNumFmtId(fmt?: string): number {
    const code = fmt?.trim() ?? ''
    if (code === '') return 0
    const hit = this.numFmtIds.get(code)
    if (hit != null) return hit
    const id = this.nextNumFmtId
    this.nextNumFmtId += 1
    this.numFmtIds.set(code, id)
    this.customFmts.push({ id, code })
    return id
  }

  getCellStyle(opts: { isHeader: boolean; align: 'left' | 'center' | 'right'; fmt?: string }): number {
    const numFmtId = opts.isHeader ? 0 : this.getNumFmtId(opts.fmt)
    const align = opts.isHeader ? 'center' : opts.align
    const key = `${opts.isHeader ? 1 : 0}|${align}|${numFmtId}`
    const hit = this.xfIndex.get(key)
    if (hit != null) return hit
    const idx = this.xfs.length
    this.xfs.push({
      fontId: opts.isHeader ? 1 : 0,
      fillId: opts.isHeader ? 2 : 0,
      borderId: 1,
      numFmtId,
      align,
      wrap: true,
    })
    this.xfIndex.set(key, idx)
    return idx
  }

  /** 单 Sheet 多表拼接时的表题行样式：加粗左对齐、无填充无边框 */
  getTitleStyle(): number {
    const key = 'title|left|0'
    const hit = this.xfIndex.get(key)
    if (hit != null) return hit
    const idx = this.xfs.length
    this.xfs.push({
      fontId: 1,
      fillId: 0,
      borderId: 0,
      numFmtId: 0,
      align: 'left',
      wrap: true,
    })
    this.xfIndex.set(key, idx)
    return idx
  }

  toXml(): string {
    const numFmtsXml = this.customFmts.length > 0
      ? `<numFmts count="${this.customFmts.length}">${this.customFmts.map((f) => `<numFmt numFmtId="${f.id}" formatCode="${escapeXml(f.code)}"/>`).join('')}</numFmts>`
      : ''
    const xfsXml = this.xfs.map((x) => (
      `<xf numFmtId="${x.numFmtId}" fontId="${x.fontId}" fillId="${x.fillId}" borderId="${x.borderId}" xfId="0"`
      + ` applyFont="1" applyFill="${x.fillId > 0 ? 1 : 0}" applyBorder="${x.borderId > 0 ? 1 : 0}" applyNumberFormat="${x.numFmtId > 0 ? 1 : 0}" applyAlignment="1">`
      + `<alignment horizontal="${x.align}" vertical="center"${x.wrap ? ' wrapText="1"' : ''}/>`
      + `</xf>`
    )).join('')

    return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
      + '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
      + numFmtsXml
      + '<fonts count="2">'
      + '<font><sz val="10"/><name val="微软雅黑"/></font>'
      + '<font><b/><sz val="10"/><name val="微软雅黑"/></font>'
      + '</fonts>'
      + '<fills count="3">'
      + '<fill><patternFill patternType="none"/></fill>'
      + '<fill><patternFill patternType="gray125"/></fill>'
      + '<fill><patternFill patternType="solid"><fgColor rgb="FFF1F5F9"/><bgColor indexed="64"/></patternFill></fill>'
      + '</fills>'
      + '<borders count="2">'
      + '<border><left/><right/><top/><bottom/><diagonal/></border>'
      + '<border>'
      + '<left style="thin"><color rgb="FFCBD5E1"/></left>'
      + '<right style="thin"><color rgb="FFCBD5E1"/></right>'
      + '<top style="thin"><color rgb="FFCBD5E1"/></top>'
      + '<bottom style="thin"><color rgb="FFCBD5E1"/></bottom>'
      + '<diagonal/>'
      + '</border>'
      + '</borders>'
      + '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
      + `<cellXfs count="${this.xfs.length}">${xfsXml}</cellXfs>`
      + '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>'
      + '</styleSheet>'
  }
}

class SharedStringTable {
  private readonly map = new Map<string, number>()
  private readonly items: string[] = []

  add(s: string): number {
    const hit = this.map.get(s)
    if (hit != null) return hit
    const idx = this.items.length
    this.map.set(s, idx)
    this.items.push(s)
    return idx
  }

  toXml(): string {
    const body = this.items.map((s) => {
      const preserve = /^\s|\s$|\n/.test(s) ? ' xml:space="preserve"' : ''
      return `<si><t${preserve}>${escapeXml(s)}</t></si>`
    }).join('')
    return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
      + `<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${this.items.length}" uniqueCount="${this.items.length}">`
      + body
      + '</sst>'
  }
}

function renderTableBlockRows(
  block: {
    headers: string[]
    rows: string[][]
    aligns?: ReadonlyArray<'left' | 'center' | 'right'>
    formulas?: TableFormulaMap
  },
  baseRow0: number,
  styles: StyleRegistry,
  sst: SharedStringTable,
  maxVisualW: number[],
  mergeRefs: string[],
  rowXmlParts: string[],
): number {
  let colCount = Math.max(block.headers.length, block.aligns?.length ?? 0, 1)
  for (const r of block.rows) if (r.length > colCount) colCount = r.length

  const padRow = (r: readonly string[]): string[] => Array.from({ length: colCount }, (_, c) => r[c] ?? '')
  const rawGrid = [padRow(block.headers), ...block.rows.map(padRow)]
  const hasFormulas = block.formulas != null && Object.keys(block.formulas).length > 0
  const recalc = hasFormulas ? recalculateTableGrid(rawGrid, block.formulas) : null
  const effGrid = recalc != null ? recalc.rows : rawGrid
  const merged = parseTableMerges(effGrid, { auto: false })

  const rowSpanOf = (r: number, c: number): number => {
    if (merged.cells[r]?.[c]?.vmerge !== 'restart') return 1
    let n = 1
    while (merged.cells[r + n]?.[c]?.vmerge === 'continue') n += 1
    return n
  }

  for (let r = 0; r < effGrid.length; r += 1) {
    const isHeader = r === 0
    const sheetRow0 = baseRow0 + r
    const cellXmlParts: string[] = []
    for (let c = 0; c < colCount; c += 1) {
      const localCoord = formatCellCoord(r, c)
      const sheetCoord = formatCellCoord(sheetRow0, c)
      const spec = merged.cells[r]?.[c]
      const align = spec?.align ?? block.aligns?.[c] ?? 'left'

      // 记录合并区域（按 baseRow0 精确行偏移）
      if (spec != null && spec.merged !== true && spec.vmerge !== 'continue') {
        const cs = Math.max(1, Number(spec.colspan) || 1)
        const rs = rowSpanOf(r, c)
        if (cs > 1 || rs > 1) {
          const endRow0 = baseRow0 + Math.min(effGrid.length - 1, r + rs - 1)
          const endCol0 = Math.min(colCount - 1, c + cs - 1)
          mergeRefs.push(`${sheetCoord}:${formatCellCoord(endRow0, endCol0)}`)
        }
      }

      // 被合并的占位格只写空壳保边框，绝不重复填字
      if (spec?.merged === true || spec?.vmerge === 'continue') {
        const sIdx = styles.getCellStyle({ isHeader, align })
        cellXmlParts.push(`<c r="${sheetCoord}" s="${sIdx}"/>`)
        continue
      }

      const fEntry = block.formulas?.[localCoord]
      if (fEntry != null && fEntry.f.trim().startsWith('=')) {
        const shiftedFormula = baseRow0 > 0
          ? shiftFormulaByDelta(fEntry.f.trim(), baseRow0, 0, { shiftAbsolute: true })
          : fEntry.f.trim()
        const formulaBody = shiftedFormula.startsWith('=') ? shiftedFormula.slice(1) : shiftedFormula
        const res = recalc?.results[localCoord]
        const isIrr = /^\s*=\s*IRR\s*\(/i.test(fEntry.f)
        const effFmt = fEntry.fmt ?? (isIrr ? '0.00%' : undefined)
        const sIdx = styles.getCellStyle({ isHeader, align: isHeader ? 'center' : (block.aligns?.[c] ?? 'right'), fmt: effFmt })
        const dispText = res?.formatted ?? ''
        const vw = visualColWidth(dispText)
        if (vw > maxVisualW[c]) maxVisualW[c] = vw

        if (res?.error != null) {
          cellXmlParts.push(`<c r="${sheetCoord}" s="${sIdx}" t="e"><f>${escapeXml(formulaBody)}</f><v>${escapeXml(res.error)}</v></c>`)
        } else if (typeof res?.value === 'number' && Number.isFinite(res.value)) {
          cellXmlParts.push(`<c r="${sheetCoord}" s="${sIdx}"><f>${escapeXml(formulaBody)}</f><v>${String(res.value)}</v></c>`)
        } else if (typeof res?.value === 'boolean') {
          cellXmlParts.push(`<c r="${sheetCoord}" s="${sIdx}" t="b"><f>${escapeXml(formulaBody)}</f><v>${res.value ? '1' : '0'}</v></c>`)
        } else {
          cellXmlParts.push(`<c r="${sheetCoord}" s="${sIdx}" t="str"><f>${escapeXml(formulaBody)}</f><v>${escapeXml(String(res?.value ?? ''))}</v></c>`)
        }
        continue
      }

      const rawCell = effGrid[r]?.[c] ?? ''
      const cleanText = stripCellInlineMarkers(rawCell.replace(/<br\s*\/?>/gi, '\n'))
      const vw = visualColWidth(cleanText)
      if (vw > maxVisualW[c]) maxVisualW[c] = vw

      // 数据行纯数值按 Excel 数值格写入（可直接参与后续二次公式运算）
      const numVal = !isHeader ? parseCellNumericValue(rawCell) : null
      if (numVal != null) {
        const inferredFmt = inferNumericFmtFromText(rawCell)
        const sIdx = styles.getCellStyle({ isHeader: false, align: block.aligns?.[c] ?? 'right', fmt: inferredFmt })
        cellXmlParts.push(`<c r="${sheetCoord}" s="${sIdx}"><v>${String(numVal)}</v></c>`)
      } else if (cleanText !== '') {
        const sIdx = styles.getCellStyle({ isHeader, align })
        const ssIdx = sst.add(cleanText)
        cellXmlParts.push(`<c r="${sheetCoord}" s="${sIdx}" t="s"><v>${ssIdx}</v></c>`)
      } else {
        const sIdx = styles.getCellStyle({ isHeader, align })
        cellXmlParts.push(`<c r="${sheetCoord}" s="${sIdx}"/>`)
      }
    }
    const rowHt = isHeader ? ' ht="24" customHeight="1"' : ''
    rowXmlParts.push(`<row r="${sheetRow0 + 1}"${rowHt}>${cellXmlParts.join('')}</row>`)
  }

  return effGrid.length
}

function buildWorksheetXml(
  sheet: XlsxExportSheet,
  styles: StyleRegistry,
  sst: SharedStringTable,
): string {
  const isMultiBlock = sheet.blocks != null && sheet.blocks.length > 0
  let colCount = 1
  if (isMultiBlock) {
    for (const blk of sheet.blocks!) {
      if (blk.headers.length > colCount) colCount = blk.headers.length
      if ((blk.aligns?.length ?? 0) > colCount) colCount = blk.aligns!.length
      for (const r of blk.rows) if (r.length > colCount) colCount = r.length
    }
  } else {
    colCount = Math.max(sheet.headers.length, sheet.aligns?.length ?? 0, 1)
    for (const r of sheet.rows) if (r.length > colCount) colCount = r.length
  }

  // 收集列宽估算（单表显式 colWidths cm 优先；多块拼接按各块每列最大视觉宽度自适应）
  const maxVisualW = new Array<number>(colCount).fill(8)
  const mergeRefs: string[] = []
  const rowXmlParts: string[] = []

  if (isMultiBlock) {
    let curRow0 = 0
    const titleStyleIdx = styles.getTitleStyle()
    for (let bi = 0; bi < sheet.blocks!.length; bi += 1) {
      const blk = sheet.blocks![bi]
      if (bi > 0) curRow0 += 2 // 块与块之间留 2 行空白

      let blkCols = Math.max(blk.headers.length, blk.aligns?.length ?? 0, 1)
      for (const r of blk.rows) if (r.length > blkCols) blkCols = r.length

      const titleText = stripCellInlineMarkers((blk.title ?? '').trim())
      if (titleText !== '') {
        const titleCoord = formatCellCoord(curRow0, 0)
        const ssIdx = sst.add(titleText)
        const titleCells: string[] = [`<c r="${titleCoord}" s="${titleStyleIdx}" t="s"><v>${ssIdx}</v></c>`]
        if (blkCols > 1) {
          for (let c = 1; c < blkCols; c += 1) {
            titleCells.push(`<c r="${formatCellCoord(curRow0, c)}" s="${titleStyleIdx}"/>`)
          }
          mergeRefs.push(`${titleCoord}:${formatCellCoord(curRow0, blkCols - 1)}`)
        }
        rowXmlParts.push(`<row r="${curRow0 + 1}" ht="22" customHeight="1">${titleCells.join('')}</row>`)
        curRow0 += 1
      }

      const writtenRows = renderTableBlockRows(blk, curRow0, styles, sst, maxVisualW, mergeRefs, rowXmlParts)
      curRow0 += writtenRows
    }
  } else {
    renderTableBlockRows(sheet, 0, styles, sst, maxVisualW, mergeRefs, rowXmlParts)
  }

  const colXmlParts: string[] = []
  for (let c = 0; c < colCount; c += 1) {
    const explicitCm = !isMultiBlock ? sheet.colWidths?.[c] : undefined
    const w = explicitCm != null && Number.isFinite(explicitCm) && explicitCm > 0
      ? Math.max(8, Math.min(60, Math.round(explicitCm * 4.5 * 10) / 10))
      : Math.max(10, Math.min(48, maxVisualW[c] + 4))
    colXmlParts.push(`<col min="${c + 1}" max="${c + 1}" width="${w}" customWidth="1"/>`)
  }

  const mergeXml = mergeRefs.length > 0
    ? `<mergeCells count="${mergeRefs.length}">${mergeRefs.map((ref) => `<mergeCell ref="${ref}"/>`).join('')}</mergeCells>`
    : ''

  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
    + `<cols>${colXmlParts.join('')}</cols>`
    + `<sheetData>${rowXmlParts.join('')}</sheetData>`
    + mergeXml
    + '</worksheet>'
}

/** 将一个或多个工作表打包为标准 OOXML `.xlsx` 二进制 Buffer（真活公式 + 缓存实值 + 样式 + 合并格） */
export function buildXlsxBuffer(sheets: readonly XlsxExportSheet[]): Buffer {
  const effSheets: XlsxExportSheet[] = sheets.length > 0
    ? [...sheets]
    : [{ name: '表格', headers: ['列1'], rows: [['']] }]

  const styles = new StyleRegistry()
  const sst = new SharedStringTable()
  const usedNames = new Set<string>()
  const cleanNames = effSheets.map((s) => sanitizeSheetName(s.name, usedNames))

  const sheetXmls = effSheets.map((s) => buildWorksheetXml(s, styles, sst))

  const contentTypeOverrides = cleanNames.map((_, idx) => (
    `<Override PartName="/xl/worksheets/sheet${idx + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`
  )).join('')

  const contentTypesXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
    + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
    + '<Default Extension="xml" ContentType="application/xml"/>'
    + '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
    + '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>'
    + '<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>'
    + contentTypeOverrides
    + '</Types>'

  const rootRelsXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
    + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>'
    + '</Relationships>'

  const sheetDefs = cleanNames.map((name, idx) => (
    `<sheet name="${escapeXml(name)}" sheetId="${idx + 1}" r:id="rId${idx + 1}"/>`
  )).join('')
  const workbookXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
    + `<sheets>${sheetDefs}</sheets>`
    + '<calcPr calcId="191029" fullCalcOnLoad="1"/>'
    + '</workbook>'

  const wbRels = [
    ...cleanNames.map((_, idx) => (
      `<Relationship Id="rId${idx + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${idx + 1}.xml"/>`
    )),
    `<Relationship Id="rId${cleanNames.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>`,
    `<Relationship Id="rId${cleanNames.length + 2}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/>`,
  ].join('')
  const workbookRelsXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${wbRels}</Relationships>`

  const entries: ZipEntryInput[] = [
    { name: '[Content_Types].xml', data: contentTypesXml },
    { name: '_rels/.rels', data: rootRelsXml },
    { name: 'xl/workbook.xml', data: workbookXml },
    { name: 'xl/_rels/workbook.xml.rels', data: workbookRelsXml },
    { name: 'xl/styles.xml', data: styles.toXml() },
    { name: 'xl/sharedStrings.xml', data: sst.toXml() },
    ...sheetXmls.map((xml, idx) => ({ name: `xl/worksheets/sheet${idx + 1}.xml`, data: xml })),
  ]
  return buildZip(entries)
}

// ── Markdown 批量提取表格 → 多 Sheet `.xlsx` ──────────────────────

function splitPipeCells(line: string): string[] {
  let s = line.trim()
  if (s.startsWith('|')) s = s.slice(1)
  if (s.endsWith('|')) {
    let slashes = 0
    for (let i = s.length - 2; i >= 0 && s.charCodeAt(i) === 92; i -= 1) slashes += 1
    if (slashes % 2 === 0) s = s.slice(0, -1)
  }
  const out: string[] = []
  let cur = ''
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i]
    if (ch === '\\' && i + 1 < s.length && s[i + 1] === '|') {
      cur += '|'
      i += 1
      continue
    }
    if (ch === '|') {
      out.push(cur.trim())
      cur = ''
      continue
    }
    cur += ch
  }
  out.push(cur.trim())
  return out
}

function parseSepAligns(line: string): Array<'left' | 'center' | 'right'> | null {
  const t = line.trim()
  if (t === '' || !t.includes('|')) return null
  const cells = splitPipeCells(t)
  if (cells.length === 0) return null
  const aligns: Array<'left' | 'center' | 'right'> = []
  for (const c of cells) {
    if (!/^:?-{1,}:?$/.test(c)) return null
    const l = c.startsWith(':')
    const r = c.endsWith(':')
    aligns.push(l && r ? 'center' : r ? 'right' : 'left')
  }
  return aligns
}

function parseTableMetaForXlsx(line: string): { colWidths?: number[]; formulas?: TableFormulaMap } | null {
  const trimmed = line.trim()
  const cm = /^<!--\s*表格\s*[|｜](.+?)\s*-->$/.exec(trimmed)
  const bm = cm == null ? /^[【〖](?:封面)?表格[|｜]([^】〗]+)[】〗]$/.exec(trimmed) : null
  const body = cm?.[1] ?? bm?.[1]
  if (body == null) return null
  let colWidths: number[] | undefined
  let formulas: TableFormulaMap | undefined
  for (const part of body.split(/[|｜]/)) {
    const t = part.trim()
    const fm = /^(?:公式|formulas?)\s*[=:]\s*(.+)$/i.exec(t)
    if (fm != null) {
      const parsed = parseFormulaMapJson(fm[1])
      if (parsed != null) formulas = parsed
      continue
    }
    const cw = /^(?:列宽|colWidths?)\s*[=:]\s*([0-9.,\s]+)$/i.exec(t)
    if (cw != null) {
      const arr = cw[1].split(',').map((x) => Number(x.trim())).filter((n) => Number.isFinite(n) && n > 0)
      if (arr.length > 0) colWidths = arr
    }
  }
  return colWidths != null || formulas != null ? { colWidths, formulas } : null
}

function parseAdjacentTableCaption(trimmed: string): string {
  const capM = /^〖表〗(.+?)〖\/表〗$/.exec(trimmed)
  if (capM != null) return capM[1].trim()
  if (trimmed === '' || trimmed.startsWith('#') || trimmed.startsWith('|') || trimmed.startsWith('<!--') || trimmed.startsWith('>') || trimmed.startsWith('- ') || trimmed.startsWith('* ')) {
    return ''
  }
  const unwrapped = stripCellInlineMarkers(
    trimmed
      .replace(/^\*{1,2}(.+?)\*{1,2}$/, '$1')
      .replace(/^_{1,2}(.+?)_{1,2}$/, '$1'),
  ).trim()
  if (unwrapped === '' || unwrapped.length > 80) return ''
  // 识别常见表题：「表 4-1 硬件清单」「表4.1：报价明细」「表1 xxx」「表一 xxx」
  if (/^表\s*(?:[0-9]+(?:[-.．—][0-9]+)*|[一二三四五六七八九十]+)(?:\s*[:：、.\s]\s*.*|$)/.test(unwrapped)) {
    return unwrapped
  }
  // 识别显式加粗的「**表...**」或「〖粗〗表...〖/粗〗」短表题
  if ((/^\*{2}.+\*{2}$/.test(trimmed) || /^〖粗〗.+〖\/粗〗$/.test(trimmed)) && /^表\S/.test(unwrapped) && !/[。！？]$/.test(unwrapped)) {
    return unwrapped
  }
  return ''
}

/** 从 Markdown 正文提取全部表格的结构化元数据、数据与公式映射 */
export function extractMarkdownTables(
  markdown: string,
  fallbackPrefix = '表',
): ExtractedMdTable[] {
  const lines = String(markdown ?? '').split(/\r?\n/)
  const out: ExtractedMdTable[] = []
  let inFence = false
  let lastHeading = ''
  let pendingCaption = ''
  let pendingMeta: { colWidths?: number[]; formulas?: TableFormulaMap } | null = null
  let pendingMetaLine = ''

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    if (/^\s{0,3}(`{3,}|~{3,})/.test(line)) {
      inFence = !inFence
      continue
    }
    if (inFence) continue

    const trimmed = line.trim()
    const hm = /^#{1,6}\s+(.+?)\s*#*\s*$/.exec(trimmed)
    if (hm != null) {
      lastHeading = hm[1].replace(/[【〖][^】〗]*[】〗]/g, '').trim()
      pendingCaption = ''
      pendingMeta = null
      pendingMetaLine = ''
      continue
    }
    const cap = parseAdjacentTableCaption(trimmed)
    if (cap !== '') {
      pendingCaption = cap
      continue
    }
    const meta = parseTableMetaForXlsx(line)
    if (meta != null) {
      pendingMeta = meta
      pendingMetaLine = line
      continue
    }

    if (line.includes('|') && i + 1 < lines.length) {
      const aligns = parseSepAligns(lines[i + 1])
      if (aligns != null) {
        const headers = splitPipeCells(line)
        const rows: string[][] = []
        const rawLines: string[] = []
        if (pendingMetaLine !== '') rawLines.push(pendingMetaLine)
        rawLines.push(line, lines[i + 1])
        let j = i + 2
        while (j < lines.length) {
          const rl = lines[j]
          if (rl.trim() === '' || !rl.includes('|') || parseSepAligns(rl) != null) break
          rows.push(splitPipeCells(rl))
          rawLines.push(rl)
          j += 1
        }
        const index = out.length
        const caption = pendingCaption
        const heading = lastHeading
        const fallbackTitle = `${fallbackPrefix} ${index + 1}`
        const title = caption !== '' ? caption : (heading !== '' ? heading : fallbackTitle)
        const formulas = pendingMeta?.formulas
        out.push({
          index,
          title,
          caption,
          heading,
          headers,
          aligns,
          rows,
          ...(pendingMeta?.colWidths != null ? { colWidths: pendingMeta.colWidths } : {}),
          ...(formulas != null ? { formulas } : {}),
          formulaCount: formulas != null ? Object.keys(formulas).length : 0,
          rawMarkdown: rawLines.join('\n'),
        })
        pendingCaption = ''
        pendingMeta = null
        pendingMetaLine = ''
        i = j - 1
        continue
      }
    }
    if (trimmed !== '') {
      pendingCaption = ''
      pendingMeta = null
      pendingMetaLine = ''
    }
  }

  return out
}

/** 按选表清单与组合模式生成 `.xlsx` 工作簿（支持每表独立 Sheet / 按名称分组合并 / 全部拼入单 Sheet） */
export function buildCombinedXlsxBuffer(
  items: ReadonlyArray<CombinedXlsxTableItem>,
  opts: { combineMode: XlsxCombineMode; singleSheetName?: string },
): { buffer: Buffer; sheetCount: number; tableCount: number } {
  if (items.length === 0) {
    return { buffer: buildXlsxBuffer([]), sheetCount: 0, tableCount: 0 }
  }

  const sheets: XlsxExportSheet[] = []
  if (opts.combineMode === 'single-sheet') {
    const sheetName = (opts.singleSheetName ?? '').trim() || '表格合集'
    sheets.push({
      name: sheetName,
      headers: [],
      rows: [],
      blocks: items.map((it) => ({
        title: it.title,
        headers: it.headers,
        rows: it.rows,
        ...(it.aligns != null ? { aligns: it.aligns } : {}),
        ...(it.colWidths != null ? { colWidths: it.colWidths } : {}),
        ...(it.formulas != null ? { formulas: it.formulas } : {}),
      })),
    })
  } else if (opts.combineMode === 'by-group') {
    const groups = new Map<string, CombinedXlsxTableItem[]>()
    for (const it of items) {
      const groupName = (it.sheetName ?? '').trim() || '表格合集'
      const list = groups.get(groupName)
      if (list != null) list.push(it)
      else groups.set(groupName, [it])
    }
    for (const [groupName, groupItems] of groups.entries()) {
      if (groupItems.length === 1) {
        const g = groupItems[0]
        sheets.push({
          name: groupName,
          headers: g.headers,
          rows: g.rows,
          ...(g.aligns != null ? { aligns: g.aligns } : {}),
          ...(g.colWidths != null ? { colWidths: g.colWidths } : {}),
          ...(g.formulas != null ? { formulas: g.formulas } : {}),
        })
      } else {
        sheets.push({
          name: groupName,
          headers: [],
          rows: [],
          blocks: groupItems.map((g) => ({
            title: g.title,
            headers: g.headers,
            rows: g.rows,
            ...(g.aligns != null ? { aligns: g.aligns } : {}),
            ...(g.colWidths != null ? { colWidths: g.colWidths } : {}),
            ...(g.formulas != null ? { formulas: g.formulas } : {}),
          })),
        })
      }
    }
  } else {
    // per-sheet
    for (const it of items) {
      const sheetName = (it.sheetName ?? '').trim() || it.title.trim() || '表格'
      sheets.push({
        name: sheetName,
        headers: it.headers,
        rows: it.rows,
        ...(it.aligns != null ? { aligns: it.aligns } : {}),
        ...(it.colWidths != null ? { colWidths: it.colWidths } : {}),
        ...(it.formulas != null ? { formulas: it.formulas } : {}),
      })
    }
  }

  return {
    buffer: buildXlsxBuffer(sheets),
    sheetCount: sheets.length,
    tableCount: items.length,
  }
}

/** 从 Markdown 正文提取全部表格并生成多 Sheet `.xlsx` 工作簿（按标题/表题自动命名 Sheet） */
export function markdownTablesToXlsxBuffer(
  markdown: string,
  fallbackSheetName = '表格',
): { buffer: Buffer; sheetCount: number } {
  const extracted = extractMarkdownTables(markdown, fallbackSheetName)
  const sheets: XlsxExportSheet[] = extracted.map((t, idx) => {
    const rawName = t.caption !== ''
      ? t.caption
      : (t.heading !== '' ? t.heading : (idx === 0 ? fallbackSheetName : `${fallbackSheetName}${idx + 1}`))
    return {
      name: rawName,
      headers: t.headers,
      aligns: t.aligns,
      rows: t.rows,
      ...(t.colWidths != null ? { colWidths: t.colWidths } : {}),
      ...(t.formulas != null ? { formulas: t.formulas } : {}),
    }
  })

  return {
    buffer: buildXlsxBuffer(sheets),
    sheetCount: sheets.length,
  }
}
