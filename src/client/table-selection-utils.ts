/**
 * 表格快捷选区与两段式 Ctrl+A 决策纯函数（零 DOM / 零第三方依赖，正文表格与在线 Excel 弹窗共用）。
 */

export interface TableCellCoord {
  r: number
  c: number
}

export interface TableSelectionRange {
  anchor: TableCellCoord
  extent: TableCellCoord
}

export interface TableGridLike {
  headers: readonly string[]
  rows: readonly (readonly string[])[]
  formulas?: Record<string, { f: string; fmt?: string }>
}

export interface EditorShortcutGuardContext {
  targetTag?: string
  inImOverlay?: boolean
  inFormulaInput?: boolean
  inOtherModal?: boolean
  inlineSuspendedByTableModal?: boolean
  isComposing?: boolean
}

const CELL_STYLE_META_TOKEN_RE = /[【〖]\s*(?:(?:底纹|背景|bg|垂直|竖齐|竖对齐|纵对齐|valign|对齐|水平|横对齐|align|字体|font|字号|size|框线|边框|borders?)\s*[=:：＝][^】〗]*|不合并|合并列)[】〗]/gi
const CELL_MERGE_PLACEHOLDER_RE = /^[【〖](?:合并|合并上|合并↑|向上合并|纵向合并|合并左|合并←|向左合并|横向合并)[】〗]$/

function colIndexToA1Letters(col: number): string {
  const safe = Math.max(0, Math.floor(Number.isFinite(col) ? col : 0))
  let n = safe + 1
  let out = ''
  while (n > 0) {
    const rem = (n - 1) % 26
    out = String.fromCharCode(65 + rem) + out
    n = Math.floor((n - 1) / 26)
  }
  return out
}

function formatA1Cell(r: number, c: number): string {
  const safeR = Math.max(0, Math.floor(Number.isFinite(r) ? r : 0))
  return colIndexToA1Letters(c) + String(safeR + 1)
}

function clampIndex(idx: number, maxExclusive: number): number {
  const maxIdx = Math.max(0, Math.floor(Number.isFinite(maxExclusive) ? maxExclusive : 0) - 1)
  const v = Math.floor(Number.isFinite(idx) ? idx : 0)
  return Math.max(0, Math.min(maxIdx, v))
}

/** 构造覆盖整张表的选区范围 */
export function buildFullTableSelection(totalRows: number, totalCols: number): TableSelectionRange {
  const lastR = Math.max(0, Math.floor(Number.isFinite(totalRows) ? totalRows : 0) - 1)
  const lastC = Math.max(0, Math.floor(Number.isFinite(totalCols) ? totalCols : 0) - 1)
  return {
    anchor: { r: 0, c: 0 },
    extent: { r: lastR, c: lastC },
  }
}

/** 精确判断当前规范化选区是否覆盖整张表（空表恒返回 false） */
export function isFullTableSelection(
  anchor: TableCellCoord,
  extent: TableCellCoord,
  totalRows: number,
  totalCols: number,
): boolean {
  if (!Number.isFinite(totalRows) || !Number.isFinite(totalCols) || totalRows <= 0 || totalCols <= 0) {
    return false
  }
  const lastR = Math.floor(totalRows) - 1
  const lastC = Math.floor(totalCols) - 1
  const r0 = Math.min(anchor.r, extent.r)
  const r1 = Math.max(anchor.r, extent.r)
  const c0 = Math.min(anchor.c, extent.c)
  const c1 = Math.max(anchor.c, extent.c)
  return r0 === 0 && c0 === 0 && r1 === lastR && c1 === lastC
}

/** 点击列标选中整列；传入 shiftAnchorCol 时从锚点列连选到目标列（自动钳制在合法列范围内） */
export function buildColSelection(
  colIdx: number,
  totalRows: number,
  totalCols: number,
  shiftAnchorCol?: number,
): TableSelectionRange {
  const lastR = Math.max(0, Math.floor(Number.isFinite(totalRows) ? totalRows : 0) - 1)
  const targetC = clampIndex(colIdx, totalCols)
  const anchorC = shiftAnchorCol != null ? clampIndex(shiftAnchorCol, totalCols) : targetC
  return {
    anchor: { r: 0, c: anchorC },
    extent: { r: lastR, c: targetC },
  }
}

/** 点击行号选中整行；传入 shiftAnchorRow 时从锚点行连选到目标行（自动钳制在合法行范围内） */
export function buildRowSelection(
  rowIdx: number,
  totalRows: number,
  totalCols: number,
  shiftAnchorRow?: number,
): TableSelectionRange {
  const lastC = Math.max(0, Math.floor(Number.isFinite(totalCols) ? totalCols : 0) - 1)
  const targetR = clampIndex(rowIdx, totalRows)
  const anchorR = shiftAnchorRow != null ? clampIndex(shiftAnchorRow, totalRows) : targetR
  return {
    anchor: { r: anchorR, c: 0 },
    extent: { r: targetR, c: lastC },
  }
}

/** 格式化选区坐标：单格返回 A1，多格（含反序选区）始终规范化为左上到右下如 A1:D12 */
export function formatTableSelectionCoord(anchor: TableCellCoord, extent: TableCellCoord): string {
  const r0 = Math.max(0, Math.min(anchor.r, extent.r))
  const r1 = Math.max(0, Math.max(anchor.r, extent.r))
  const c0 = Math.max(0, Math.min(anchor.c, extent.c))
  const c1 = Math.max(0, Math.max(anchor.c, extent.c))
  const start = formatA1Cell(r0, c0)
  if (r0 === r1 && c0 === c1) return start
  return start + ':' + formatA1Cell(r1, c1)
}

/** 两段式 Ctrl+A 决策：格内有未全选文本时先选格内文字，空单元格/已全选文字/已全选整表时全选整张表 */
export function resolveTableCtrlAAction(opts: {
  cellTextEmpty: boolean
  cellTextFullySelected: boolean
  fullTableSelected: boolean
}): 'select-cell-text' | 'select-all-table' {
  if (opts.fullTableSelected || opts.cellTextEmpty || opts.cellTextFullySelected) {
    return 'select-all-table'
  }
  return 'select-cell-text'
}

function stripInlineFmtForTsv(text: string): string {
  if (text === '') return ''
  let cur = text
  for (let pass = 0; pass < 10; pass += 1) {
    const next = cur
      .replace(/<span\b[^>]*style\s*=\s*(?:"[^"]*"|'[^']*')[^>]*>([\s\S]*?)<\/span>/gi, '$1')
      .replace(/<(?:u|s|strong|em|b|i)>([\s\S]*?)<\/(?:u|s|strong|em|b|i)>/gi, '$1')
      .replace(/~~([\s\S]*?)~~/g, '$1')
      .replace(/\*\*([\s\S]*?)\*\*/g, '$1')
      .replace(/(^|[^*])\*([^*\s](?:[^*]*?[^*\s])?)\*(?!\*)/g, '$1$2')
    if (next === cur) break
    cur = next
  }
  return cur
}

function extractPureCellDisplayText(raw: string): string {
  const withoutMeta = String(raw ?? '').replace(CELL_STYLE_META_TOKEN_RE, '')
  if (CELL_MERGE_PLACEHOLDER_RE.test(withoutMeta.trim())) return ''
  const withLf = withoutMeta
    .replace(/\r\n?/g, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/&nbsp;/gi, ' ')
    .replace(/\u00a0/g, ' ')
  return stripInlineFmtForTsv(withLf).trim()
}

function escapeTsvCell(val: string): string {
  if (/[\n\r\t"]/.test(val)) {
    return '"' + val.replace(/"/g, '""') + '"'
  }
  return val
}

/**
 * 将所选矩形区域提取为纯净展示文本 TSV（剥离内部底纹/对齐/框线/字体/合并标记），
 * 按 `\t` 分列、`\n` 分行，单元格内换行与双引号按标准 TSV 规则转义。
 */
export function serializeTableRangeToTsv(
  table: TableGridLike,
  r0: number,
  r1: number,
  c0: number,
  c1: number,
): string {
  const totalRows = 1 + table.rows.length
  const totalCols = Math.max(0, table.headers.length)
  if (totalRows <= 0 || totalCols <= 0) return ''
  const minR = clampIndex(Math.min(r0, r1), totalRows)
  const maxR = clampIndex(Math.max(r0, r1), totalRows)
  const minC = clampIndex(Math.min(c0, c1), totalCols)
  const maxC = clampIndex(Math.max(c0, c1), totalCols)

  const lines: string[] = []
  for (let r = minR; r <= maxR; r += 1) {
    const cols: string[] = []
    for (let c = minC; c <= maxC; c += 1) {
      const raw = r === 0 ? (table.headers[c] ?? '') : (table.rows[r - 1]?.[c] ?? '')
      cols.push(escapeTsvCell(extractPureCellDisplayText(raw)))
    }
    lines.push(cols.join('\t'))
  }
  return lines.join('\n')
}

/**
 * 批量清空指定矩形区域所有主单元格正文文本与对应坐标公式（保留合并占位标记与样式元数据）。
 */
export function clearTableRangeCells<T extends TableGridLike>(
  table: T,
  r0: number,
  r1: number,
  c0: number,
  c1: number,
): { table: T; changed: boolean } {
  const totalRows = 1 + table.rows.length
  const totalCols = Math.max(0, table.headers.length)
  if (totalRows <= 0 || totalCols <= 0) return { table, changed: false }
  const minR = clampIndex(Math.min(r0, r1), totalRows)
  const maxR = clampIndex(Math.max(r0, r1), totalRows)
  const minC = clampIndex(Math.min(c0, c1), totalCols)
  const maxC = clampIndex(Math.max(c0, c1), totalCols)

  const nextHeaders = [...table.headers]
  const nextRows = table.rows.map((row) => [...row])
  const nextFormulas: Record<string, { f: string; fmt?: string }> | undefined = table.formulas != null
    ? Object.fromEntries(
      Object.entries(table.formulas).map(([k, v]) => [k, v.fmt != null ? { f: v.f, fmt: v.fmt } : { f: v.f }]),
    )
    : undefined

  let changed = false
  for (let r = minR; r <= maxR; r += 1) {
    for (let c = minC; c <= maxC; c += 1) {
      const prevRaw = r === 0 ? (nextHeaders[c] ?? '') : (nextRows[r - 1]?.[c] ?? '')
      const withoutMeta = prevRaw.replace(CELL_STYLE_META_TOKEN_RE, '')
      if (CELL_MERGE_PLACEHOLDER_RE.test(withoutMeta.trim())) continue

      const keptMeta = (prevRaw.match(CELL_STYLE_META_TOKEN_RE) ?? []).join('')
      if (keptMeta !== prevRaw) {
        if (r === 0) nextHeaders[c] = keptMeta
        else if (nextRows[r - 1] != null) nextRows[r - 1][c] = keptMeta
        changed = true
      }
      if (nextFormulas != null) {
        const coord = formatA1Cell(r, c)
        if (coord in nextFormulas) {
          delete nextFormulas[coord]
          changed = true
        }
      }
    }
  }

  if (!changed) return { table, changed: false }
  const out = {
    ...table,
    headers: nextHeaders,
    rows: nextRows,
  } as T & { formulas?: Record<string, { f: string; fmt?: string }> }
  if (nextFormulas != null && Object.keys(nextFormulas).length > 0) {
    out.formulas = nextFormulas
  } else if ('formulas' in out) {
    delete out.formulas
  }
  return { table: out, changed: true }
}

/**
 * 统一捕获层快捷键守卫：防止误拦输入框、公式栏、IM 浮窗、其他模态框、大窗口优先让位及中文 IME 拼字。
 */
export function shouldCaptureEditorShortcut(ctx: EditorShortcutGuardContext): boolean {
  if (ctx.isComposing === true) return false
  if (ctx.inImOverlay === true) return false
  if (ctx.inFormulaInput === true) return false
  if (ctx.inOtherModal === true) return false
  if (ctx.inlineSuspendedByTableModal === true) return false
  const tag = String(ctx.targetTag ?? '').trim().toUpperCase()
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return false
  return true
}
