/**
 * Markdown 表格解析 / 光标位置识别 / 规整序列化 / Excel TSV 粘贴解析（纯函数，无运行期依赖）。
 *
 * 供客户端可视化表格编辑器与 Node 单元测试共用。
 */
import {
  formatCellCoord,
  parseFormulaMapJson,
  recalculateTableGrid,
  serializeFormulaMapJson,
  shiftTableFormulas,
  type FormulaShiftOp,
  type TableFormulaMap,
} from '../formula.ts'

export type MdTableAlign = 'default' | 'left' | 'center' | 'right'
export type MdTableStyle = 'doubleOuter' | 'grid' | 'threeLine' | 'borderless'

export interface MdTable {
  headers: string[]
  aligns: MdTableAlign[]
  rows: string[][]
  /** 表格框线预设（缺省沿用格式库默认值） */
  tableStyle?: MdTableStyle
  /** 表格字号（pt，缺省沿用格式库默认值） */
  fontSize?: number
  /** 显式列宽（cm） */
  colWidths?: number[]
  /** 显式最小行高（pt，null 表示自动） */
  rowHeights?: Array<number | null>
  /** 单元格公式映射（键为大写 A1 坐标；正文存实值、元数据注释存公式） */
  formulas?: TableFormulaMap
}

export interface DetectedMdTable extends MdTable {
  /** 表格在原文中的起始字符偏移（含首行） */
  start: number
  /** 表格在原文中的结束字符偏移（不含末尾换行符） */
  end: number
  /** 表格起始行号（0-based） */
  startLine: number
  /** 表格结束行号（0-based，含） */
  endLine: number
}

interface LineSpan {
  text: string
  start: number
  end: number
}

/** 将文本拆分为带精确字符起止偏移的行列表（兼容 \n 与 \r\n） */
function splitLinesWithOffsets(text: string): LineSpan[] {
  const out: LineSpan[] = []
  let lineStart = 0
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) === 10) {
      const end = i > lineStart && text.charCodeAt(i - 1) === 13 ? i - 1 : i
      out.push({ text: text.slice(lineStart, end), start: lineStart, end })
      lineStart = i + 1
    }
  }
  const tailEnd = text.length > lineStart && text.charCodeAt(text.length - 1) === 13
    ? text.length - 1
    : text.length
  out.push({ text: text.slice(lineStart, tailEnd), start: lineStart, end: tailEnd })
  return out
}

/** 判断某行是否包含至少一个未转义的管道符 `|` */
function hasUnescapedPipe(line: string): boolean {
  let escaped = false
  for (let i = 0; i < line.length; i += 1) {
    const ch = line.charCodeAt(i)
    if (escaped) {
      escaped = false
      continue
    }
    if (ch === 92) { // '\'
      escaped = true
      continue
    }
    if (ch === 124) return true // '|'
  }
  return false
}

/** 将一行 Markdown 表格按未转义的 `|` 拆分为原始单元格字符串 */
export function splitMdTableRow(line: string): string[] {
  let s = line.trim()
  if (s.startsWith('|')) s = s.slice(1)
  // 去掉行尾未转义的 `|`
  if (s.endsWith('|')) {
    let slashes = 0
    for (let i = s.length - 2; i >= 0 && s.charCodeAt(i) === 92; i -= 1) slashes += 1
    if (slashes % 2 === 0) s = s.slice(0, -1)
  }

  const cells: string[] = []
  let cur = ''
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i]
    if (ch === '\\' && i + 1 < s.length && s[i + 1] === '|') {
      cur += '|'
      i += 1
      continue
    }
    if (ch === '|') {
      cells.push(cur)
      cur = ''
      continue
    }
    cur += ch
  }
  cells.push(cur)
  return cells
}

/** 剥离 Markdown 管道语法紧邻的至多 1 个前导空格与至多 1 个尾随空格（保留其余用户显式空格） */
function stripPipePadding(raw: string): string {
  let s = raw
  if (s.startsWith(' ')) s = s.slice(1)
  if (s.endsWith(' ')) s = s.slice(0, -1)
  return s
}

/** 将首尾显式半角空格编码为 `&nbsp;`（中间连续空格与全角空格原样保留，无首尾空格时结果完全不变） */
function encodeEdgeSpaces(s: string): string {
  return s
    .replace(/^ +/, (m) => '&nbsp;'.repeat(m.length))
    .replace(/ +$/, (m) => '&nbsp;'.repeat(m.length))
}

/** 将单个 Markdown 单元格文本反转义为可编辑纯文本（`\|` 已在拆格时还原；`&nbsp;` 还原为空格；`<br>` 还原为 `\n`） */
function unescapeCell(raw: string): string {
  return stripPipePadding(raw)
    .replace(/&nbsp;/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
}

/** 将单个可编辑单元格文本转义为安全 Markdown 单元格（`|` → `\|`，换行 → `<br>`，首尾显式空格 → `&nbsp;`） */
export function escapeMdTableCell(raw: string): string {
  const norm = String(raw ?? '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/\u00a0/g, ' ')
    .replace(/\|/g, '\\|')
    .replace(/\n/g, '<br>')
  return encodeEdgeSpaces(norm)
}

/** 判断某行是否为合法 Markdown 表格分隔行，并解析各列对齐方式；非法返回 null */
export function parseSeparatorRow(line: string): MdTableAlign[] | null {
  const trimmed = line.trim()
  if (trimmed === '' || !hasUnescapedPipe(trimmed)) return null
  const rawCells = splitMdTableRow(trimmed)
  if (rawCells.length === 0) return null
  const aligns: MdTableAlign[] = []
  for (const raw of rawCells) {
    const c = raw.trim()
    if (!/^:?-{1,}:?$/.test(c)) return null
    const left = c.startsWith(':')
    const right = c.endsWith(':')
    if (left && right) aligns.push('center')
    else if (right) aligns.push('right')
    else if (left) aligns.push('left')
    else aligns.push('default')
  }
  return aligns
}

/** 判断某行是否可能是表格行（非空且含未转义 `|`） */
function isPipeLine(line: string): boolean {
  const t = line.trim()
  return t !== '' && hasUnescapedPipe(t)
}

/**
 * 识别光标 `pos` 当前是否落在某张 Markdown 表格内。
 * 若命中，返回表格起止字符偏移、行范围、表头、各列对齐与二维数据行；否则返回 null。
 */
export function detectTableAtCursor(text: string, pos: number): DetectedMdTable | null {
  if (text === '') return null
  const lines = splitLinesWithOffsets(text)
  const clampedPos = Math.max(0, Math.min(pos, text.length))

  // 找到包含 clampedPos 的行索引
  let curLine = lines.length - 1
  for (let i = 0; i < lines.length; i += 1) {
    const nextStart = i + 1 < lines.length ? lines[i + 1].start : text.length + 1
    if (clampedPos >= lines[i].start && clampedPos < nextStart) {
      curLine = i
      break
    }
  }

  if (!isPipeLine(lines[curLine].text)) return null

  // 向前后扩展连续的管道行块
  let blockStart = curLine
  while (blockStart > 0 && isPipeLine(lines[blockStart - 1].text)) {
    blockStart -= 1
  }
  let blockEnd = curLine
  while (blockEnd + 1 < lines.length && isPipeLine(lines[blockEnd + 1].text)) {
    blockEnd += 1
  }

  if (blockEnd - blockStart < 1) return null

  // 块内可能前置了非表格管道行，或者紧挨多张表；找到包含 curLine 的那张表（由最近的分隔行界定）
  let sepLine = -1
  for (let i = Math.min(curLine + 1, blockEnd); i >= blockStart + 1; i -= 1) {
    if (parseSeparatorRow(lines[i].text) != null) {
      // 如果 curLine 在这张表头之前（即 i - 1 > curLine），不算命中
      if (i - 1 <= curLine) {
        sepLine = i
        break
      }
    }
  }
  if (sepLine === -1) return null

  const tableStartLine = sepLine - 1
  if (!isPipeLine(lines[tableStartLine].text) || parseSeparatorRow(lines[tableStartLine].text) != null) {
    return null
  }

  // 数据行从 sepLine + 1 向下延伸，直到块尾或遇到下一张表的表头+分隔行
  let tableEndLine = sepLine
  for (let i = sepLine + 1; i <= blockEnd; i += 1) {
    if (parseSeparatorRow(lines[i].text) != null) {
      // i 是下一张表的分隔行，那么 i - 1 属于下一张表的表头
      if (i - 1 > sepLine) tableEndLine = i - 2
      break
    }
    tableEndLine = i
  }

  if (curLine < tableStartLine || curLine > tableEndLine) return null

  const rawHeaders = splitMdTableRow(lines[tableStartLine].text).map(unescapeCell)
  const rawAligns = parseSeparatorRow(lines[sepLine].text)
  if (rawAligns == null) return null

  const rawRows: string[][] = []
  for (let i = sepLine + 1; i <= tableEndLine; i += 1) {
    rawRows.push(splitMdTableRow(lines[i].text).map(unescapeCell))
  }

  let colCount = Math.max(rawHeaders.length, rawAligns.length, 1)
  for (const r of rawRows) {
    if (r.length > colCount) colCount = r.length
  }

  const headers: string[] = []
  const aligns: MdTableAlign[] = []
  for (let c = 0; c < colCount; c += 1) {
    headers.push(rawHeaders[c] ?? '')
    aligns.push(rawAligns[c] ?? 'default')
  }
  const rows = rawRows.map((r) => {
    const padded: string[] = []
    for (let c = 0; c < colCount; c += 1) padded.push(r[c] ?? '')
    return padded
  })

  const metaAbove = tableStartLine > 0 ? parseMetaLine(lines[tableStartLine - 1].text) : null
  const effStartLine = metaAbove != null ? tableStartLine - 1 : tableStartLine
  return {
    start: lines[effStartLine].start,
    end: lines[tableEndLine].end,
    startLine: effStartLine,
    endLine: tableEndLine,
    headers,
    aligns,
    rows,
    ...(metaAbove?.tableStyle != null ? { tableStyle: metaAbove.tableStyle } : {}),
    ...(metaAbove?.fontSize != null ? { fontSize: metaAbove.fontSize } : {}),
    ...(metaAbove?.colWidths != null ? { colWidths: metaAbove.colWidths } : {}),
    ...(metaAbove?.rowHeights != null ? { rowHeights: metaAbove.rowHeights } : {}),
    ...(metaAbove?.formulas != null ? { formulas: metaAbove.formulas } : {}),
  }
}

export interface MdTableMeta {
  tableStyle?: MdTableStyle
  fontSize?: number
  colWidths?: number[]
  rowHeights?: Array<number | null>
  formulas?: TableFormulaMap
}

const TABLE_STYLE_TO_LABEL: Record<MdTableStyle, string> = {
  doubleOuter: '外双内单',
  grid: '全网格',
  threeLine: '三线表',
  borderless: '无边框',
}

function parseTableStyleValue(raw: string): MdTableStyle | null {
  const t = raw.trim().toLowerCase()
  if (t === '外双内单' || t === '双外单内' || t === 'doubleouter') return 'doubleOuter'
  if (t === '全网格' || t === '网格' || t === '有边框' || t === 'grid') return 'grid'
  if (t === '三线表' || t === '三线' || t === 'threeline') return 'threeLine'
  if (t === '无边框' || t === '无框线' || t === 'borderless') return 'borderless'
  return null
}

function parseMetaLine(line: string): MdTableMeta | null {
  const trimmed = line.trim()
  const cm = /^<!--\s*表格\s*[|｜](.+?)\s*-->$/.exec(trimmed)
  const bm = cm == null ? /^[【〖]表格[|｜]([^】〗]+)[】〗]$/.exec(trimmed) : null
  const body = cm?.[1] ?? bm?.[1]
  if (body == null) return null
  let tableStyle: MdTableStyle | undefined
  let fontSize: number | undefined
  let colWidths: number[] | undefined
  let rowHeights: Array<number | null> | undefined
  let formulas: TableFormulaMap | undefined
  for (const part of body.split(/[|｜]/)) {
    const t = part.trim()
    if (t === '') continue
    const fm = /^(?:公式|formulas?)\s*[=:]\s*(.+)$/i.exec(t)
    if (fm != null) {
      const parsedFormulas = parseFormulaMapJson(fm[1])
      if (parsedFormulas != null) formulas = parsedFormulas
      continue
    }
    const st = /^(?:框线|边框|样式|style|tableStyle)\s*[=:]\s*(.+)$/i.exec(t)
    if (st != null) {
      const parsed = parseTableStyleValue(st[1])
      if (parsed != null) tableStyle = parsed
      continue
    }
    const bareStyle = parseTableStyleValue(t)
    if (bareStyle != null) {
      tableStyle = bareStyle
      continue
    }
    const fs = /^(?:字号|fontSize|size)\s*[=:]\s*([\d.]+)\s*(?:pt|磅)?$/i.exec(t)
    if (fs != null) {
      const n = Number(fs[1])
      if (Number.isFinite(n) && n >= 6 && n <= 72) fontSize = Math.round(n * 10) / 10
      continue
    }
    const cw = /^(?:列宽|colWidths?)\s*[=:]\s*([0-9.,\s]+)$/i.exec(t)
    if (cw != null) {
      const arr = cw[1].split(',').map((s) => Number(s.trim())).filter((n) => Number.isFinite(n) && n > 0)
      if (arr.length > 0) colWidths = arr.map((n) => Math.round(n * 100) / 100)
      continue
    }
    const rh = /^(?:行高|rowHeights?)\s*[=:]\s*([0-9.,\s-]+)$/i.exec(t)
    if (rh != null) {
      const arr = rh[1].split(',').map((s) => {
        const x = s.trim()
        if (x === '' || x === '-' || x === '0') return null
        const n = Number(x)
        return Number.isFinite(n) && n > 0 ? Math.round(n * 10) / 10 : null
      })
      if (arr.some((x) => x != null)) rowHeights = arr
    }
  }
  if (tableStyle == null && fontSize == null && colWidths == null && rowHeights == null && formulas == null) return null
  return {
    ...(tableStyle != null ? { tableStyle } : {}),
    ...(fontSize != null ? { fontSize } : {}),
    ...(colWidths != null ? { colWidths } : {}),
    ...(rowHeights != null ? { rowHeights } : {}),
    ...(formulas != null ? { formulas } : {}),
  }
}

/** 将结构化表格序列化为规整的 Markdown 表格字符串（保留 --- / :-- / :--: / --:，可选 `<!-- 表格|... -->` 元数据注释行） */
export function serializeMdTable(table: MdTable): string {
  let colCount = Math.max(table.headers.length, table.aligns.length, 1)
  for (const r of table.rows) {
    if (r.length > colCount) colCount = r.length
  }

  let effHeaders = Array.from({ length: colCount }, (_, c) => table.headers[c] ?? '')
  let effRows = table.rows.map((r) => Array.from({ length: colCount }, (_, c) => r[c] ?? ''))
  const formulaJson = serializeFormulaMapJson(table.formulas)
  if (formulaJson !== '' && table.formulas != null) {
    const recalc = recalculateTableGrid([effHeaders, ...effRows], table.formulas)
    effHeaders = recalc.rows[0] ?? effHeaders
    effRows = recalc.rows.slice(1)
  }

  const headCells: string[] = []
  const sepCells: string[] = []
  for (let c = 0; c < colCount; c += 1) {
    headCells.push(escapeMdTableCell(effHeaders[c] ?? ''))
    const a = table.aligns[c] ?? 'default'
    sepCells.push(a === 'center' ? ':--:' : a === 'right' ? '--:' : a === 'left' ? ':--' : '---')
  }

  const out: string[] = []
  const metaMods: string[] = []
  if (table.tableStyle != null && TABLE_STYLE_TO_LABEL[table.tableStyle] != null) {
    metaMods.push('框线=' + TABLE_STYLE_TO_LABEL[table.tableStyle])
  }
  if (table.fontSize != null && Number.isFinite(table.fontSize) && table.fontSize >= 6 && table.fontSize <= 72) {
    metaMods.push('字号=' + String(Math.round(table.fontSize * 10) / 10) + 'pt')
  }
  if (table.colWidths != null && table.colWidths.length > 0) {
    metaMods.push('列宽=' + table.colWidths.slice(0, colCount).map((w) => String(Math.round(Math.max(0.5, w) * 100) / 100)).join(','))
  }
  if (table.rowHeights != null && table.rowHeights.some((h) => h != null && h > 0)) {
    const totalR = 1 + effRows.length
    const rhSlice = Array.from({ length: totalR }, (_, i) => {
      const h = table.rowHeights?.[i]
      return h != null && h > 0 ? String(Math.round(h * 10) / 10) : '0'
    })
    metaMods.push('行高=' + rhSlice.join(','))
  }
  if (formulaJson !== '') {
    metaMods.push('公式=' + formulaJson)
  }
  if (metaMods.length > 0) out.push('<!-- 表格|' + metaMods.join('|') + ' -->')

  out.push(
    '| ' + headCells.join(' | ') + ' |',
    '| ' + sepCells.join(' | ') + ' |',
  )
  for (const r of effRows) {
    const cells: string[] = []
    for (let c = 0; c < colCount; c += 1) {
      cells.push(escapeMdTableCell(r[c] ?? ''))
    }
    out.push('| ' + cells.join(' | ') + ' |')
  }
  return out.join('\n')
}

/** 创建默认空白表格（默认 3 行数据 × 4 列） */
export function createEmptyMdTable(dataRows = 3, cols = 4): MdTable {
  const c = Math.max(1, Math.floor(cols))
  const r = Math.max(1, Math.floor(dataRows))
  const headers: string[] = []
  const aligns: MdTableAlign[] = []
  for (let i = 0; i < c; i += 1) {
    headers.push('列' + String(i + 1))
    aligns.push('default')
  }
  const rows: string[][] = []
  for (let i = 0; i < r; i += 1) {
    rows.push(Array.from({ length: c }, () => ''))
  }
  return { headers, aligns, rows }
}

/**
 * 解析从 Excel / WPS 复制的制表符分隔多行文本（支持带双引号的格内换行）。
 */
export function parseTsvClipboard(raw: string): string[][] {
  if (raw === '') return []
  const text = raw.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let inQuotes = false

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]
    if (inQuotes) {
      if (ch === '"') {
        if (i + 1 < text.length && text[i + 1] === '"') {
          cell += '"'
          i += 1
        } else {
          inQuotes = false
        }
      } else {
        cell += ch
      }
      continue
    }
    if (ch === '"' && cell === '') {
      inQuotes = true
      continue
    }
    if (ch === '\t') {
      row.push(cell)
      cell = ''
      continue
    }
    if (ch === '\n') {
      row.push(cell)
      rows.push(row)
      row = []
      cell = ''
      continue
    }
    cell += ch
  }
  row.push(cell)
  rows.push(row)

  // Excel 复制常在末尾附带一个空行，去掉最后一个纯空行
  if (rows.length > 1) {
    const last = rows[rows.length - 1]
    if (last.length === 1 && last[0] === '') rows.pop()
  }
  return rows
}

const DEFAULT_TABLE_WIDTH_CM = 14.6

/** 纯函数：将 Excel/WPS 粘贴的二维矩阵写入表格（必要时自动扩展行列） */
export function applyTsvPasteToTable(
  table: MdTable,
  startRow: number,
  startCol: number,
  tsv: string[][],
): MdTable {
  if (tsv.length === 0) return table
  const pasteCols = tsv.reduce((m, r) => Math.max(m, r.length), 0)
  if (pasteCols === 0) return table

  const nextHeaders = [...table.headers]
  const nextAligns = [...table.aligns]
  const nextRows = table.rows.map((r) => [...r])
  const nextColWidths = table.colWidths != null ? [...table.colWidths] : undefined
  const nextRowHeights = table.rowHeights != null ? [...table.rowHeights] : undefined

  const needCols = startCol + pasteCols
  while (nextHeaders.length < needCols) {
    nextHeaders.push('列' + String(nextHeaders.length + 1))
    nextAligns.push('default')
    for (const r of nextRows) r.push('')
    if (nextColWidths != null) nextColWidths.push(2.5)
  }

  const needTotalRows = startRow + tsv.length
  while (1 + nextRows.length < needTotalRows) {
    nextRows.push(Array.from({ length: nextHeaders.length }, () => ''))
    if (nextRowHeights != null) nextRowHeights.push(null)
  }

  const nextFormulas: TableFormulaMap | undefined = table.formulas != null ? cloneFormulaMap(table.formulas) : undefined
  let workingFormulas = nextFormulas
  for (let dr = 0; dr < tsv.length; dr += 1) {
    const tr = startRow + dr
    const srcRow = tsv[dr]
    for (let dc = 0; dc < srcRow.length; dc += 1) {
      const tc = startCol + dc
      const val = (srcRow[dc] ?? '').replace(/\r?\n/g, '<br>')
      const coord = formatCellCoord(tr, tc)
      if (val.trim().startsWith('=') && val.trim().length > 1) {
        if (workingFormulas == null) workingFormulas = {}
        workingFormulas[coord] = { f: val.trim() }
      } else if (workingFormulas != null && coord in workingFormulas) {
        delete workingFormulas[coord]
      }
      if (tr === 0) nextHeaders[tc] = val
      else nextRows[tr - 1][tc] = val
    }
  }

  const outTbl: MdTable = {
    headers: nextHeaders,
    aligns: nextAligns,
    rows: nextRows,
    ...(table.tableStyle != null ? { tableStyle: table.tableStyle } : {}),
    ...(table.fontSize != null ? { fontSize: table.fontSize } : {}),
    ...(nextColWidths != null ? { colWidths: nextColWidths } : {}),
    ...(nextRowHeights != null ? { rowHeights: nextRowHeights } : {}),
    ...(workingFormulas != null && Object.keys(workingFormulas).length > 0 ? { formulas: workingFormulas } : {}),
  }
  if (outTbl.formulas != null) {
    const recalc = recalculateTableGrid([outTbl.headers, ...outTbl.rows], outTbl.formulas)
    outTbl.headers = recalc.rows[0] ?? outTbl.headers
    outTbl.rows = recalc.rows.slice(1)
  }
  return outTbl
}

/** 纯函数：更新第 `colIndex` 列的宽度（cm，下限 1.2cm） */
export function updateTableColWidth(
  colWidths: number[] | undefined,
  colCount: number,
  colIndex: number,
  deltaCm: number,
): number[] {
  const base = colWidths != null && colWidths.length >= colCount
    ? colWidths.slice(0, colCount)
    : Array.from({ length: colCount }, () => Math.round((DEFAULT_TABLE_WIDTH_CM / Math.max(1, colCount)) * 100) / 100)
  const next = [...base]
  const cur = next[colIndex] ?? 2.5
  next[colIndex] = Math.round(Math.max(1.2, Math.min(20, cur + deltaCm)) * 100) / 100
  return next
}

/** 纯函数：更新第 `rowIndex` 行的最小高度（pt，下限 18pt） */
export function updateTableRowHeight(
  rowHeights: Array<number | null> | undefined,
  rowCount: number,
  rowIndex: number,
  nextPt: number,
): Array<number | null> {
  const next: Array<number | null> = Array.from({ length: rowCount }, (_, i) => rowHeights?.[i] ?? null)
  next[rowIndex] = Math.round(Math.max(18, Math.min(360, nextPt)) * 10) / 10
  return next
}

/** 内部工具：规范化基线列宽数组（不足 colCount 时按参考版心宽度均分） */
function normalizeBaseColWidths(
  colWidths: readonly number[] | undefined,
  colCount: number,
  refContentWidthCm = DEFAULT_TABLE_WIDTH_CM,
): number[] {
  const n = Math.max(0, colCount)
  if (n === 0) return []
  if (colWidths != null && colWidths.length >= n) {
    return colWidths.slice(0, n).map((w) => (Number.isFinite(w) && w > 0 ? Math.round(w * 100) / 100 : 2.5))
  }
  const refW = Number.isFinite(refContentWidthCm) && refContentWidthCm > 0
    ? refContentWidthCm
    : DEFAULT_TABLE_WIDTH_CM
  const each = Math.round((refW / n) * 100) / 100
  return Array.from({ length: n }, () => each)
}

/** 纯函数：将 `rowIndices` 中所有行统一设为 `nextPt`（约束 18..360pt，保留 1 位小数），其他行保持原值 */
export function setTableRowsHeight(
  rowHeights: Array<number | null> | undefined,
  rowCount: number,
  rowIndices: readonly number[],
  nextPt: number,
): Array<number | null> {
  const n = Math.max(0, rowCount)
  const next: Array<number | null> = Array.from({ length: n }, (_, i) => rowHeights?.[i] ?? null)
  const safePt = Number.isFinite(nextPt) ? nextPt : 18
  const clamped = Math.round(Math.max(18, Math.min(360, safePt)) * 10) / 10
  for (const idx of rowIndices) {
    if (Number.isInteger(idx) && idx >= 0 && idx < n) {
      next[idx] = clamped
    }
  }
  return next
}

/** 纯函数：将选中多行统一设为它们当前实际高度的平均值（pt，保留 1 位小数；`fallbackPts` 为 DOM 实测高度数组兜底） */
export function equalizeTableRowsHeight(
  rowHeights: Array<number | null> | undefined,
  rowCount: number,
  rowIndices: readonly number[],
  fallbackPts?: ReadonlyArray<number | null | undefined>,
): Array<number | null> {
  const n = Math.max(0, rowCount)
  const valid = Array.from(new Set(rowIndices.filter((i) => Number.isInteger(i) && i >= 0 && i < n)))
  if (valid.length === 0) {
    return Array.from({ length: n }, (_, i) => rowHeights?.[i] ?? null)
  }
  let sum = 0
  for (const idx of valid) {
    const stored = rowHeights?.[idx]
    const fb = fallbackPts?.[idx]
    const cur = stored != null && Number.isFinite(stored) && stored > 0
      ? stored
      : (fb != null && Number.isFinite(fb) && fb > 0 ? fb : 24)
    sum += cur
  }
  const avg = sum / valid.length
  return setTableRowsHeight(rowHeights, n, valid, avg)
}

/** 纯函数：将 `colIndices` 中所有列统一设为 `nextCm`（约束 1.2..20cm，保留 2 位小数），其他列保持原值 */
export function setTableColsWidth(
  colWidths: readonly number[] | undefined,
  colCount: number,
  colIndices: readonly number[],
  nextCm: number,
  refContentWidthCm = DEFAULT_TABLE_WIDTH_CM,
): number[] {
  const next = normalizeBaseColWidths(colWidths, colCount, refContentWidthCm)
  const safeCm = Number.isFinite(nextCm) ? nextCm : 1.2
  const clamped = Math.round(Math.max(1.2, Math.min(20, safeCm)) * 100) / 100
  for (const idx of colIndices) {
    if (Number.isInteger(idx) && idx >= 0 && idx < next.length) {
      next[idx] = clamped
    }
  }
  return next
}

/** 纯函数：保持选中各列当前总宽不变，将其平均分配给选中各列（每列不低于 1.2cm，最后 1 列吸收舍入误差） */
export function distributeTableColsWidth(
  colWidths: readonly number[] | undefined,
  colCount: number,
  colIndices: readonly number[],
  refContentWidthCm = DEFAULT_TABLE_WIDTH_CM,
): number[] {
  const next = normalizeBaseColWidths(colWidths, colCount, refContentWidthCm)
  const valid = Array.from(new Set(colIndices.filter((i) => Number.isInteger(i) && i >= 0 && i < next.length)))
    .sort((a, b) => a - b)
  if (valid.length === 0) return next
  const rawSum = valid.reduce((acc, idx) => acc + next[idx], 0)
  const totalCents = Math.round(rawSum * 100)
  const minCents = 120
  const maxCents = 2000
  if (totalCents <= minCents * valid.length) {
    for (const idx of valid) next[idx] = 1.2
    return next
  }
  const baseCents = Math.min(maxCents, Math.max(minCents, Math.floor(totalCents / valid.length)))
  let assigned = 0
  for (let i = 0; i < valid.length - 1; i += 1) {
    next[valid[i]] = baseCents / 100
    assigned += baseCents
  }
  const lastCents = Math.min(maxCents, Math.max(minCents, totalCents - assigned))
  next[valid[valid.length - 1]] = lastCents / 100
  return next
}

/** 内部工具：保持原有比例将正数数组等比缩放到 targetTotal，并保证每项不低于 minVal */
function scaleProportionalWithFloor(
  base: readonly number[],
  targetTotal: number,
  minVal: number,
): number[] {
  const n = base.length
  if (n === 0) return []
  const safeBase = base.map((v) => (Number.isFinite(v) && v > 0 ? v : minVal))
  const target = Math.max(minVal * n, targetTotal)
  const locked = new Array<boolean>(n).fill(false)
  const out = new Array<number>(n).fill(minVal)
  let remTarget = target
  while (true) {
    let freeSum = 0
    for (let i = 0; i < n; i += 1) {
      if (!locked[i]) freeSum += safeBase[i]
    }
    if (freeSum <= 0) break
    const ratio = remTarget / freeSum
    let hitMin = false
    for (let i = 0; i < n; i += 1) {
      if (locked[i]) continue
      const scaled = safeBase[i] * ratio
      if (scaled <= minVal) {
        out[i] = minVal
        locked[i] = true
        remTarget -= minVal
        hitMin = true
      } else {
        out[i] = scaled
      }
    }
    if (!hitMin) break
  }
  return out
}

/** 纯函数：保持各列宽原有比例，将总宽等比缩放至 `targetTotalCm`（每列不低于 `minColCm`，保留 2 位小数） */
export function scaleTableColWidths(
  baseWidths: readonly number[],
  targetTotalCm: number,
  minColCm = 0.8,
): number[] {
  if (baseWidths.length === 0) return []
  const minCol = Math.max(0.1, Number.isFinite(minColCm) ? minColCm : 0.8)
  const safeTarget = Number.isFinite(targetTotalCm) ? targetTotalCm : DEFAULT_TABLE_WIDTH_CM
  return scaleProportionalWithFloor(baseWidths, safeTarget, minCol)
    .map((v) => Math.round(Math.max(minCol, v) * 100) / 100)
}

/** 纯函数：保持各行高原有比例，将总高等比缩放至 `targetTotalPt`（每行不低于 `minRowPt`，保留 1 位小数） */
export function scaleTableRowHeights(
  baseRowPts: readonly number[],
  targetTotalPt: number,
  minRowPt = 14,
): number[] {
  if (baseRowPts.length === 0) return []
  const minRow = Math.max(1, Number.isFinite(minRowPt) ? minRowPt : 14)
  const safeTarget = Number.isFinite(targetTotalPt) ? targetTotalPt : minRow * baseRowPts.length
  return scaleProportionalWithFloor(baseRowPts, safeTarget, minRow)
    .map((v) => Math.round(Math.max(minRow, v) * 10) / 10)
}

/**
 * 纯函数：根据自定义列宽总和与版心参考宽，计算前端表格应渲染的百分比宽度（30..100）。
 * 当未自定义列宽或总宽已达版心宽（`>= refContentWidthCm - 0.1`）时返回 `null`（走默认 `100%` 铺满，完全向后兼容）。
 */
export function computeTableWidthPct(
  colWidths: readonly number[] | null | undefined,
  refContentWidthCm = DEFAULT_TABLE_WIDTH_CM,
): number | null {
  if (colWidths == null || colWidths.length === 0) return null
  const refW = Number.isFinite(refContentWidthCm) && refContentWidthCm > 0
    ? refContentWidthCm
    : DEFAULT_TABLE_WIDTH_CM
  let sum = 0
  for (const w of colWidths) {
    if (Number.isFinite(w) && w > 0) sum += Math.max(0.5, w)
  }
  if (sum <= 0 || sum >= refW - 0.1) return null
  const pct = (sum / refW) * 100
  return Math.round(Math.max(30, Math.min(100, pct)) * 100) / 100
}

const CELL_INLINE_META_RE = /[【〖]\s*(?:底纹|背景|bg|垂直|纵对齐|valign|对齐|水平|横对齐|align|字体|font|字号|size|框线|边框|borders?)\s*[=:：＝][^】〗]*[】〗]/gi
const CELL_MERGE_UP_RE = /^[【〖](?:合并|合并上|合并↑|向上合并|纵向合并)[】〗]$/
const CELL_MERGE_LEFT_RE = /^[【〖](?:合并左|合并←|向左合并|横向合并)[】〗]$/

function stripCellInlineMeta(raw: string): string {
  return String(raw ?? '').replace(CELL_INLINE_META_RE, '').trim()
}

/** 判断单元格是否为 `【合并上】` 纵向合并占位格 */
export function isMergeUpCell(raw: string): boolean {
  return CELL_MERGE_UP_RE.test(stripCellInlineMeta(raw))
}

/** 判断单元格是否为 `【合并左】` 横向合并占位格 */
export function isMergeLeftCell(raw: string): boolean {
  return CELL_MERGE_LEFT_RE.test(stripCellInlineMeta(raw))
}

function cloneFormulaMap(formulas: TableFormulaMap): TableFormulaMap {
  const out: TableFormulaMap = {}
  for (const [k, v] of Object.entries(formulas)) {
    if (v != null && typeof v.f === 'string') {
      out[k] = v.fmt != null ? { f: v.f, fmt: v.fmt } : { f: v.f }
    }
  }
  return out
}

function applyFormulaShiftAndRecalc(g: MdTable, op: FormulaShiftOp): void {
  if (g.formulas == null || Object.keys(g.formulas).length === 0) return
  const shifted = shiftTableFormulas(g.formulas, op)
  if (Object.keys(shifted).length === 0) {
    delete g.formulas
    return
  }
  g.formulas = shifted
  const recalc = recalculateTableGrid([g.headers, ...g.rows], shifted)
  g.headers = recalc.rows[0] ?? g.headers
  g.rows = recalc.rows.slice(1)
}

function cloneMdTableGrid(table: MdTable): MdTable {
  const cols = Math.max(1, table.headers.length)
  const headers = Array.from({ length: cols }, (_, c) => table.headers[c] ?? '')
  const aligns = Array.from({ length: cols }, (_, c) => table.aligns[c] ?? 'default')
  const rows = table.rows.map((r) => Array.from({ length: cols }, (_, c) => r[c] ?? ''))
  return {
    headers,
    aligns,
    rows,
    ...(table.tableStyle != null ? { tableStyle: table.tableStyle } : {}),
    ...(table.fontSize != null ? { fontSize: table.fontSize } : {}),
    ...(table.colWidths != null ? { colWidths: [...table.colWidths] } : {}),
    ...(table.rowHeights != null ? { rowHeights: [...table.rowHeights] } : {}),
    ...(table.formulas != null && Object.keys(table.formulas).length > 0 ? { formulas: cloneFormulaMap(table.formulas) } : {}),
  }
}

function normalizeRowHeights(
  rowHeights: ReadonlyArray<number | null> | undefined,
  totalRows: number,
): Array<number | null> {
  return Array.from({ length: totalRows }, (_, i) => {
    const v = rowHeights?.[i]
    return v != null && Number.isFinite(v) && v > 0 ? v : null
  })
}

function pickInheritedRowHeight(
  heights: ReadonlyArray<number | null>,
  insertVisualIdx: number,
  refVisualRow?: number,
): number | null {
  const tryAt = (idx: number | undefined): number | null => {
    if (idx == null || idx < 0 || idx >= heights.length) return null
    const v = heights[idx]
    return v != null && Number.isFinite(v) && v > 0 ? v : null
  }
  const direct = tryAt(refVisualRow)
    ?? tryAt(insertVisualIdx - 1)
    ?? tryAt(insertVisualIdx)
  if (direct != null) return direct
  for (let i = insertVisualIdx - 2; i >= 0; i -= 1) {
    const v = tryAt(i)
    if (v != null) return v
  }
  for (let i = insertVisualIdx + 1; i < heights.length; i += 1) {
    const v = tryAt(i)
    if (v != null) return v
  }
  return null
}

/**
 * 在指定数据行索引插入新行（`bodyIdx < 0` 表示在表头行上方插入，原表头下移为首数据行）：
 *  - 若表已有 `rowHeights`，新行继承参考相邻行（优先当前选中行或上一行）的非空行高，且长度严格与 `1 + rows.length` 同步；
 *  - 若插入位置处原目标行某列为 `【合并上】`，新行该列自动填入 `【合并上】`（并连带维护同一 2D 合并块右侧的 `【合并左】`），防止纵向合并断裂。
 */
export function insertMdTableRow(
  table: MdTable,
  bodyIdx: number,
  refVisualRow?: number,
): { table: MdTable; focusRow: number } {
  const g = cloneMdTableGrid(table)
  const cols = g.headers.length
  const oldTotalRows = 1 + g.rows.length
  if (bodyIdx < 0) {
    const oldHeaders = g.headers
    g.headers = Array.from({ length: cols }, () => '')
    g.rows.unshift(oldHeaders)
    if (g.rowHeights != null) {
      const heights = normalizeRowHeights(g.rowHeights, oldTotalRows)
      const inherited = pickInheritedRowHeight(heights, 0, refVisualRow ?? 0)
      heights.splice(0, 0, inherited)
      g.rowHeights = heights
    }
    applyFormulaShiftAndRecalc(g, { kind: 'insertRow', atVisualRow: 0 })
    return { table: g, focusRow: 0 }
  }
  const at = Math.max(0, Math.min(g.rows.length, bodyIdx))
  const nextRow = g.rows[at]
  const newRow = Array.from({ length: cols }, () => '')
  if (nextRow != null) {
    for (let c = 0; c < cols; c += 1) {
      if (isMergeUpCell(nextRow[c] ?? '')) {
        newRow[c] = '【合并上】'
        let k = c + 1
        while (k < cols && isMergeLeftCell(nextRow[k] ?? '')) {
          newRow[k] = '【合并左】'
          k += 1
        }
      }
    }
  }
  g.rows.splice(at, 0, newRow)
  if (g.rowHeights != null) {
    const heights = normalizeRowHeights(g.rowHeights, oldTotalRows)
    const insertVisualIdx = at + 1
    const inherited = pickInheritedRowHeight(heights, insertVisualIdx, refVisualRow)
    heights.splice(insertVisualIdx, 0, inherited)
    g.rowHeights = heights
  }
  applyFormulaShiftAndRecalc(g, { kind: 'insertRow', atVisualRow: at + 1 })
  return { table: g, focusRow: at + 1 }
}

/**
 * 删除视觉行区间 `[minR, maxR]`（`0` 为表头行，`1..rows.length` 为数据行）：
 *  - 边界保护：始终保留至少 2 行（表头 + 至少 1 行数据行），`rowHeights.length === 1 + rows.length`；
 *  - 若被删区块包含纵向合并首格，将其内容迁入下方紧邻存活格（无内容则清为 `''`），杜绝残留孤立 `【合并上】`。
 */
export function deleteMdTableRows(
  table: MdTable,
  minR: number,
  maxR: number,
): { table: MdTable; focusRow: number } | null {
  const g = cloneMdTableGrid(table)
  const oldTotalRows = 1 + g.rows.length
  if (oldTotalRows <= 2) return null
  const r0 = Math.max(0, Math.min(oldTotalRows - 1, minR))
  const r1 = Math.max(r0, Math.min(oldTotalRows - 1, maxR))
  const delCount = Math.min(r1 - r0 + 1, oldTotalRows - 2)
  if (delCount <= 0) return null

  const allRows: string[][] = [g.headers, ...g.rows]
  const cols = g.headers.length
  const belowIdx = r0 + delCount
  if (belowIdx < allRows.length) {
    for (let c = 0; c < cols; c += 1) {
      if (!isMergeUpCell(allRows[belowIdx][c] ?? '')) continue
      let top = belowIdx - 1
      while (top > 0 && isMergeUpCell(allRows[top][c] ?? '')) top -= 1
      if (r0 === 0 || top >= r0) {
        const headRaw = allRows[top]?.[c] ?? ''
        allRows[belowIdx][c] = (!isMergeUpCell(headRaw) && !isMergeLeftCell(headRaw)) ? headRaw : ''
      }
    }
  }

  allRows.splice(r0, delCount)
  g.headers = allRows[0]
  g.rows = allRows.slice(1)
  for (let c = 0; c < cols; c += 1) {
    if (isMergeUpCell(g.headers[c] ?? '')) g.headers[c] = ''
  }
  if (g.rowHeights != null) {
    const heights = normalizeRowHeights(g.rowHeights, oldTotalRows)
    heights.splice(r0, delCount)
    g.rowHeights = heights
  }
  applyFormulaShiftAndRecalc(g, { kind: 'deleteRows', minR: r0, maxR: r0 + delCount - 1 })
  return { table: g, focusRow: Math.min(r0, g.rows.length) }
}

/**
 * 在列索引 `at` 插入新列：
 *  - 逐行（含表头 `headers` 与全部 `rows`）检查：若插入后原位于 `at` 的格为 `【合并左】`，新插入格自动填入 `【合并左】`，绝不劈开跨列合并。
 */
export function insertMdTableCol(
  table: MdTable,
  at: number,
): { table: MdTable; focusCol: number } {
  const g = cloneMdTableGrid(table)
  const oldCols = g.headers.length
  const idx = Math.max(0, Math.min(oldCols, at))
  const headInsideMerge = idx > 0 && idx < g.headers.length && isMergeLeftCell(g.headers[idx] ?? '')
  g.headers.splice(idx, 0, headInsideMerge ? '【合并左】' : '新列')
  g.aligns.splice(idx, 0, 'default')
  for (const row of g.rows) {
    const insideMerge = idx > 0 && idx < row.length && isMergeLeftCell(row[idx] ?? '')
    row.splice(idx, 0, insideMerge ? '【合并左】' : '')
  }
  if (g.colWidths != null) {
    const widths = Array.from({ length: oldCols }, (_, c) => {
      const w = g.colWidths?.[c]
      return w != null && Number.isFinite(w) && w > 0 ? w : 2.5
    })
    widths.splice(idx, 0, 2.5)
    g.colWidths = widths
  }
  applyFormulaShiftAndRecalc(g, { kind: 'insertCol', atCol: idx })
  return { table: g, focusCol: idx }
}

/**
 * 删除列区间 `[minC, maxC]`：
 *  - 始终至少保留 1 列；
 *  - 逐行（含表头与数据行）检查紧邻被删列右侧的存活格：若其横向合并首格被删、右侧残留 `【合并左】`，将首格内容迁入该存活格（或清为 `''`），杜绝残留孤立 `【合并左】`。
 */
export function deleteMdTableCols(
  table: MdTable,
  minC: number,
  maxC: number,
): { table: MdTable; focusCol: number } | null {
  const g = cloneMdTableGrid(table)
  const oldCols = g.headers.length
  if (oldCols <= 1) return null
  const c0 = Math.max(0, Math.min(oldCols - 1, minC))
  const c1 = Math.max(c0, Math.min(oldCols - 1, maxC))
  const delCount = Math.min(c1 - c0 + 1, oldCols - 1)
  if (delCount <= 0) return null

  const rightIdx = c0 + delCount
  const fixRow = (row: string[]): void => {
    if (rightIdx < row.length && isMergeLeftCell(row[rightIdx] ?? '')) {
      let lead = rightIdx - 1
      while (lead > 0 && isMergeLeftCell(row[lead] ?? '')) lead -= 1
      if (lead >= c0) {
        const headRaw = row[lead] ?? ''
        row[rightIdx] = isMergeLeftCell(headRaw) ? '' : headRaw
      }
    }
    row.splice(c0, delCount)
    if (row.length > 0 && isMergeLeftCell(row[0] ?? '')) row[0] = ''
  }

  fixRow(g.headers)
  g.aligns.splice(c0, delCount)
  for (const row of g.rows) fixRow(row)
  if (g.colWidths != null) {
    const widths = Array.from({ length: oldCols }, (_, c) => {
      const w = g.colWidths?.[c]
      return w != null && Number.isFinite(w) && w > 0 ? w : 2.5
    })
    widths.splice(c0, delCount)
    g.colWidths = widths
  }
  applyFormulaShiftAndRecalc(g, { kind: 'deleteCols', minC: c0, maxC: c0 + delCount - 1 })
  return { table: g, focusCol: Math.min(c0, g.headers.length - 1) }
}
