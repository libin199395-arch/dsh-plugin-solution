/**
 * 表格公式栏、函数自动补全浮层、数值格式按钮、选区统计条与公式交互控制器
 * （与 `table-editor.ts` 解耦，保持单文件体积克制）。
 *
 * 职责边界：
 *  - 公式栏 UI（`TableFormulaBar`：活动格 A1 坐标徽标、`fx` 输入框、纯白 Portal 函数自动补全浮层、
 *    实时结果/错误提示、数值格式快捷组 `,`/`%`/`.0+`/`.0-`、`Σ 求和`、`A1 坐标` 显隐切换）；
 *  - 选区底部快捷统计条（`TableSelectionStatsBar` + `computeSelectionStats`）；
 *  - 公式点选/拖选插引用、6 色引用区域高亮计算、填充柄拖拽批量填充、数值格式切换与 `useTableFormulaController`。
 */
import { createElement as h, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { API, apiPost } from './http.js'
import {
  FORMULA_FUNCTION_CATALOG,
  cleanFloat,
  extractFormulaRefs,
  formatCellCoord,
  formatFormulaValue,
  isMergePlaceholderCell,
  parseCellCoord,
  parseCellNumericValue,
  preserveCellFormatting,
  recalculateTableGrid,
  shiftFormulaByDelta,
  stepNumberFormat,
  suggestAutoSumFormula,
  type FormulaCellResult,
  type FormulaErrorCode,
  type FormulaFunctionDoc,
  type TableFormulaMap,
} from '../formula.js'
import { serializeMdTable, type MdTable } from './mdtable.js'
import { getWorkspaceAvailWidth } from './im-dock-state.js'
export {
  buildFullTableSelection,
  isFullTableSelection,
  isMultiLogicalCellSelection,
  resolveMergedSelectionBox,
  buildColSelection,
  buildRowSelection,
  formatTableSelectionCoord,
  resolveTableCtrlAAction,
  serializeTableRangeToTsv,
  clearTableRangeCells,
  shouldCaptureEditorShortcut,
  type EditorShortcutGuardContext,
  type MergedCellBox,
  type MergedCellLike,
  type MergedSelectionBox,
  type TableCellCoord,
  type TableGridLike,
  type TableSelectionRange,
} from './table-selection-utils.js'

const FORMULA_ERROR_TIPS: Record<FormulaErrorCode, string> = {
  '#DIV/0!': '#DIV/0!：除数不能为 0',
  '#VALUE!': '#VALUE!：参数类型或表达式格式错误',
  '#REF!': '#REF!：引用的单元格已删除或越界',
  '#NAME?': '#NAME?：无法识别的函数名或名称',
  '#NUM!': '#NUM!：数值超出计算范围或无实数解',
  '#CYCLE!': '#CYCLE!：检测到循环引用',
}

/** 返回公式错误码对应的中文说明 tooltip */
export function formulaErrorTooltip(code: FormulaErrorCode): string {
  return FORMULA_ERROR_TIPS[code] ?? code
}

export interface SelectionStats {
  count: number
  sum: number
  avg: number
}

/** 计算框选多格（>= 2 格）内有效数值的计数、求和与平均值；不足 2 格或无有效数值返回 `null` */
export function computeSelectionStats(
  allRows: readonly (readonly string[])[],
  minR: number,
  maxR: number,
  minC: number,
  maxC: number,
  results?: Record<string, FormulaCellResult>,
): SelectionStats | null {
  const cellTotal = (maxR - minR + 1) * (maxC - minC + 1)
  if (cellTotal < 2) return null
  let count = 0
  let sum = 0
  for (let r = minR; r <= maxR; r += 1) {
    for (let c = minC; c <= maxC; c += 1) {
      const coord = formatCellCoord(r, c)
      const res = results?.[coord]
      let n: number | null = null
      if (res != null && res.error == null && typeof res.value === 'number' && Number.isFinite(res.value)) {
        n = res.value
      } else {
        const raw = allRows[r]?.[c]
        if (raw != null) n = parseCellNumericValue(raw)
      }
      if (n != null) {
        count += 1
        sum += n
      }
    }
  }
  if (count === 0) return null
  return {
    count,
    sum: cleanFloat(sum),
    avg: cleanFloat(sum / count),
  }
}

function formatStatNumber(n: number): string {
  const c = cleanFloat(n)
  if (!Number.isFinite(c)) return String(c)
  const neg = c < 0
  const abs = Math.abs(c)
  const str = Number.isInteger(abs) ? String(abs) : String(Math.round(abs * 10000) / 10000)
  const [intPart, decPart] = str.split('.')
  const grouped = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  return (neg ? '-' : '') + (decPart != null ? grouped + '.' + decPart : grouped)
}

function cloneFormulaMapShallow(formulas: TableFormulaMap | undefined): TableFormulaMap {
  const out: TableFormulaMap = {}
  if (formulas == null) return out
  for (const [k, v] of Object.entries(formulas)) {
    if (v != null && typeof v.f === 'string') {
      out[k] = v.fmt != null ? { f: v.f, fmt: v.fmt } : { f: v.f }
    }
  }
  return out
}

function cloneTableForFormulaEdit(table: MdTable): MdTable {
  return {
    headers: [...table.headers],
    aligns: [...table.aligns],
    rows: table.rows.map((row) => [...row]),
    ...(table.tableStyle != null ? { tableStyle: table.tableStyle } : {}),
    ...(table.fontSize != null ? { fontSize: table.fontSize } : {}),
    ...(table.colWidths != null ? { colWidths: [...table.colWidths] } : {}),
    ...(table.rowHeights != null ? { rowHeights: [...table.rowHeights] } : {}),
  }
}

/**
 * 纯函数：向指定单元格提交公式（以 `=` 开头）或普通内容，并自动触发全表公式重算。
 */
export function commitCellFormulaOrValue(
  table: MdTable,
  r: number,
  c: number,
  nextBodyText: string,
  rebuildRaw: (prevRaw: string, nextBodyMd: string, isHeaderRow: boolean) => string,
): MdTable {
  const g = cloneTableForFormulaEdit(table)
  const formulas = cloneFormulaMapShallow(table.formulas)
  const coord = formatCellCoord(r, c)
  const trimmed = nextBodyText.trim()

  if (trimmed.startsWith('=') && trimmed.length > 1) {
    const prevFmt = formulas[coord]?.fmt
    formulas[coord] = prevFmt != null ? { f: trimmed, fmt: prevFmt } : { f: trimmed }
    g.formulas = formulas
    const recalc = recalculateTableGrid([g.headers, ...g.rows], formulas)
    g.headers = recalc.rows[0] ?? g.headers
    g.rows = recalc.rows.slice(1)
    return g
  }

  if (coord in formulas) delete formulas[coord]
  const prevRaw = r === 0 ? (g.headers[c] ?? '') : (g.rows[r - 1]?.[c] ?? '')
  const nextRaw = rebuildRaw(prevRaw, nextBodyText.replace(/\r?\n/g, '<br>'), r === 0)
  if (r === 0) {
    if (c >= 0 && c < g.headers.length) g.headers[c] = nextRaw
  } else if (r >= 1 && r - 1 < g.rows.length && c >= 0 && c < g.rows[r - 1].length) {
    g.rows[r - 1][c] = nextRaw
  }

  if (Object.keys(formulas).length > 0) {
    g.formulas = formulas
    const recalc = recalculateTableGrid([g.headers, ...g.rows], formulas)
    g.headers = recalc.rows[0] ?? g.headers
    g.rows = recalc.rows.slice(1)
  }
  return g
}

/** 移动相邻两行时，交换两行上的公式映射键坐标 */
export function swapRowFormulas(
  formulas: TableFormulaMap | undefined,
  visualRowA: number,
  visualRowB: number,
): TableFormulaMap | undefined {
  if (formulas == null || Object.keys(formulas).length === 0) return undefined
  const out: TableFormulaMap = {}
  for (const [k, v] of Object.entries(formulas)) {
    const coord = parseCellCoord(k)
    if (coord == null) continue
    let nextRow = coord.row
    if (coord.row === visualRowA) nextRow = visualRowB
    else if (coord.row === visualRowB) nextRow = visualRowA
    const nextKey = formatCellCoord(nextRow, coord.col)
    out[nextKey] = v.fmt != null ? { f: v.f, fmt: v.fmt } : { f: v.f }
  }
  return Object.keys(out).length > 0 ? out : undefined
}

// ── 数值格式快捷切换（公式格 + 普通数值格） ─────────────────────

export type NumberFormatAction = 'comma' | 'percent' | 'decInc' | 'decDec'

function inferPlainCellFormat(raw: string): string | undefined {
  const s = raw.replace(/[【〖][^】〗]*[】〗]/g, '').replace(/<[^>]*>/g, '').replace(/[*~]/g, '').trim()
  if (s === '') return undefined
  const isPct = s.endsWith('%')
  const useComma = s.includes(',')
  const body = isPct ? s.slice(0, -1).trim() : s
  const dotIdx = body.indexOf('.')
  const dec = dotIdx >= 0 ? Math.min(6, body.slice(dotIdx + 1).replace(/[^0-9]/g, '').length) : 0
  if (!isPct && !useComma && dec === 0) return '0'
  return (useComma ? '#,##0' : '0') + (dec > 0 ? '.' + '0'.repeat(dec) : '') + (isPct ? '%' : '')
}

function nextFmtForAction(curFmt: string | undefined, action: NumberFormatAction): string | undefined {
  const cur = curFmt?.trim() ?? ''
  if (action === 'comma') {
    return cur.includes(',') && !cur.includes('%') ? undefined : '#,##0.00'
  }
  if (action === 'percent') {
    return cur.includes('%') ? undefined : '0.00%'
  }
  return stepNumberFormat(curFmt, action === 'decInc' ? 1 : -1)
}

/**
 * 纯函数：对选区 `[minR..maxR] × [minC..maxC]` 批量应用数值格式快捷操作（`,` / `%` / `.0+` / `.0-`）：
 *  - 公式格直接更新 `table.formulas[coord].fmt` 并触发全表重算；
 *  - 普通数值格按新格式重渲染实值（保留行内样式外衣）并触发下游依赖重算。
 */
export function applySelectionNumberFormat(
  table: MdTable,
  minR: number,
  maxR: number,
  minC: number,
  maxC: number,
  action: NumberFormatAction,
): MdTable {
  const g = cloneTableForFormulaEdit(table)
  const formulas = cloneFormulaMapShallow(table.formulas)
  let touched = false

  for (let r = minR; r <= maxR; r += 1) {
    for (let c = minC; c <= maxC; c += 1) {
      const prevRaw = r === 0 ? (g.headers[c] ?? '') : (g.rows[r - 1]?.[c] ?? '')
      if (isMergePlaceholderCell(prevRaw)) continue
      const coord = formatCellCoord(r, c)
      if (formulas[coord] != null) {
        const entry = formulas[coord]
        const curFmt = entry.fmt ?? (/^\s*=\s*IRR\s*\(/i.test(entry.f) ? '0.00%' : undefined)
        const nextFmt = nextFmtForAction(curFmt, action)
        formulas[coord] = nextFmt != null ? { f: entry.f, fmt: nextFmt } : { f: entry.f }
        touched = true
        continue
      }
      const num = parseCellNumericValue(prevRaw)
      if (num == null) continue
      const curFmt = inferPlainCellFormat(prevRaw)
      const nextFmt = nextFmtForAction(curFmt, action)
      const formatted = formatFormulaValue(num, nextFmt)
      const nextRaw = preserveCellFormatting(prevRaw, formatted)
      if (nextRaw !== prevRaw) {
        if (r === 0) g.headers[c] = nextRaw
        else if (g.rows[r - 1] != null) g.rows[r - 1][c] = nextRaw
        touched = true
      }
    }
  }

  if (!touched) return table
  if (Object.keys(formulas).length > 0) {
    g.formulas = formulas
    const recalc = recalculateTableGrid([g.headers, ...g.rows], formulas)
    g.headers = recalc.rows[0] ?? g.headers
    g.rows = recalc.rows.slice(1)
  }
  return g
}

// ── 填充柄（Fill Handle）批量偏移填充 ───────────────────────────

export interface FillRangeRect {
  srcR: number
  srcC: number
  r0: number
  r1: number
  c0: number
  c1: number
}

/** 根据源格与指针所在目标格，锁定为纵向或横向 1D 填充矩形 */
export function computeFillHandleRect(
  srcR: number,
  srcC: number,
  curR: number,
  curC: number,
): FillRangeRect | null {
  const dr = curR - srcR
  const dc = curC - srcC
  if (dr === 0 && dc === 0) return null
  if (Math.abs(dr) >= Math.abs(dc)) {
    return {
      srcR,
      srcC,
      r0: Math.min(srcR, curR),
      r1: Math.max(srcR, curR),
      c0: srcC,
      c1: srcC,
    }
  }
  return {
    srcR,
    srcC,
    r0: srcR,
    r1: srcR,
    c0: Math.min(srcC, curC),
    c1: Math.max(srcC, curC),
  }
}

/**
 * 纯函数：执行填充柄拖拽松手后的整批填充（单次提交，支持一次性撤销）：
 *  - 源格为公式格：按 `(r - srcR, c - srcC)` 调用 `shiftFormulaByDelta` 生成偏移公式并继承 `fmt`，随后全表重算；
 *  - 源格为普通格：复制原值到目标格，清除被覆盖格的旧公式并重算下游依赖。
 */
export function applyFillHandleToTable(table: MdTable, rect: FillRangeRect): MdTable {
  const g = cloneTableForFormulaEdit(table)
  const formulas = cloneFormulaMapShallow(table.formulas)
  const srcCoord = formatCellCoord(rect.srcR, rect.srcC)
  const srcFormula = formulas[srcCoord]
  const srcRaw = rect.srcR === 0 ? (g.headers[rect.srcC] ?? '') : (g.rows[rect.srcR - 1]?.[rect.srcC] ?? '')
  let changed = false

  for (let r = rect.r0; r <= rect.r1; r += 1) {
    for (let c = rect.c0; c <= rect.c1; c += 1) {
      if (r === rect.srcR && c === rect.srcC) continue
      const prevRaw = r === 0 ? (g.headers[c] ?? '') : (g.rows[r - 1]?.[c] ?? '')
      if (isMergePlaceholderCell(prevRaw)) continue
      const coord = formatCellCoord(r, c)
      if (srcFormula != null) {
        const shiftedF = shiftFormulaByDelta(srcFormula.f, r - rect.srcR, c - rect.srcC)
        formulas[coord] = srcFormula.fmt != null ? { f: shiftedF, fmt: srcFormula.fmt } : { f: shiftedF }
        changed = true
      } else {
        if (coord in formulas) delete formulas[coord]
        if (r === 0) g.headers[c] = srcRaw
        else if (g.rows[r - 1] != null) g.rows[r - 1][c] = srcRaw
        changed = true
      }
    }
  }

  if (!changed) return table
  if (Object.keys(formulas).length > 0) {
    g.formulas = formulas
    const recalc = recalculateTableGrid([g.headers, ...g.rows], formulas)
    g.headers = recalc.rows[0] ?? g.headers
    g.rows = recalc.rows.slice(1)
  }
  return g
}

// ── 公式点选插引用 + 6 色高亮框计算 ─────────────────────────────

export const FORMULA_REF_COLORS = [
  '#2563eb', // 蓝
  '#16a34a', // 绿
  '#9333ea', // 紫
  '#ea580c', // 橙
  '#0891b2', // 青
  '#db2777', // 粉
] as const

export interface CellRefHighlight {
  color: string
  top: boolean
  bottom: boolean
  left: boolean
  right: boolean
}

/** 计算当前正在编辑的公式中每个被引用单元格的彩色虚线框边集（6 色循环） */
export function buildFormulaRefHighlightMap(formula: string | null): Map<string, CellRefHighlight> {
  const out = new Map<string, CellRefHighlight>()
  if (formula == null || !formula.trimStart().startsWith('=')) return out
  const refs = extractFormulaRefs(formula)
  const colorByRaw = new Map<string, string>()
  let nextColorIdx = 0
  for (const span of refs) {
    const normKey = span.raw.toUpperCase()
    let color = colorByRaw.get(normKey)
    if (color == null) {
      color = FORMULA_REF_COLORS[nextColorIdx % FORMULA_REF_COLORS.length]
      colorByRaw.set(normKey, color)
      nextColorIdx += 1
    }
    if ((span.r1 - span.r0 + 1) * (span.c1 - span.c0 + 1) > 2000) continue
    for (let r = span.r0; r <= span.r1; r += 1) {
      for (let c = span.c0; c <= span.c1; c += 1) {
        const key = String(r) + ':' + String(c)
        const prev = out.get(key)
        out.set(key, {
          color,
          top: (prev?.top === true) || r === span.r0,
          bottom: (prev?.bottom === true) || r === span.r1,
          left: (prev?.left === true) || c === span.c0,
          right: (prev?.right === true) || c === span.c1,
        })
      }
    }
  }
  return out
}

const REF_TRIGGER_CHAR_RE = /[=(,+\-*/^&<>:!]$/

/** 判断公式输入框当前光标/选区位置是否允许通过点选/拖选单元格插入或替换 A1 引用 */
export function resolveRefPickInsertBounds(
  formula: string,
  selStart: number,
  selEnd: number,
): { start: number; end: number } | null {
  if (!formula.trimStart().startsWith('=')) return null
  const s = Math.max(0, Math.min(selStart, formula.length))
  const e = Math.max(s, Math.min(selEnd, formula.length))
  // 1) 若当前选中或光标紧贴一段已有引用，则直接替换该引用
  const refs = extractFormulaRefs(formula)
  for (const sp of refs) {
    if (s >= sp.start && e <= sp.end) return { start: sp.start, end: sp.end }
  }
  // 2) 若光标前一个非空字符是运算符 / 左括号 / 逗号 / 等号，则在当前位置插入
  const before = formula.slice(0, s).trimEnd()
  if (REF_TRIGGER_CHAR_RE.test(before)) return { start: s, end: e }
  return null
}

/** 格式化单格或区域引用（如 `D2` 或 `D2:D9`） */
export function formatRefRangeToken(r0: number, c0: number, r1: number, c1: number): string {
  const a = formatCellCoord(Math.min(r0, r1), Math.min(c0, c1))
  const b = formatCellCoord(Math.max(r0, r1), Math.max(c0, c1))
  return a === b ? a : a + ':' + b
}

// ── 函数自动补全前缀提取 ─────────────────────────────────────────

export function extractFuncPrefixAtCaret(
  formula: string,
  caretPos: number,
): { prefix: string; start: number; end: number; candidates: FormulaFunctionDoc[] } | null {
  if (!formula.trimStart().startsWith('=')) return null
  const pos = Math.max(0, Math.min(caretPos, formula.length))
  // 若光标在字符串字面量引号内，不弹函数补全
  let inQuotes = false
  for (let i = 0; i < pos; i += 1) {
    if (formula[i] === '"') inQuotes = !inQuotes
  }
  if (inQuotes) return null
  const before = formula.slice(0, pos)
  const m = /([A-Za-z]+)$/.exec(before)
  if (m == null) return null
  const start = pos - m[1].length
  const prevCh = start > 0 ? formula[start - 1] : ''
  if (prevCh === '$' || prevCh === '_' || prevCh === '.' || (prevCh >= '0' && prevCh <= '9')) return null
  // 若紧邻右侧已是 `(`，不再重复弹窗
  if (formula[pos] === '(') return null
  const up = m[1].toUpperCase()
  const prefixMatches = FORMULA_FUNCTION_CATALOG.filter((fn) => fn.name.startsWith(up))
  if (prefixMatches.length === 0) return null
  return { prefix: up, start, end: pos, candidates: prefixMatches }
}

// ── 公式栏组件（含 Portal 函数自动补全浮层 + 数值格式 + Σ 求和） ────

export interface TableFormulaBarHandle {
  focusWithText: (text: string, caretPos?: number) => void
  getEditSnapshot: () => { focused: boolean; draft: string; selStart: number; selEnd: number }
  replaceRangeWithRef: (start: number, end: number, refToken: string) => { refStart: number; refEnd: number }
  setSuppressBlur: (v: boolean) => void
}

export interface TableFormulaBarProps {
  /** 当前活动单元格标准 A1 坐标（如 `D10`） */
  coord: string
  /** 当前单元格显示的编辑值（公式格为 `=SUM(...)`，普通格为纯文本） */
  value: string
  /** 当前单元格是否已绑定公式 */
  hasFormula: boolean
  /** 当前单元格的公式求值结果 */
  result?: FormulaCellResult | null
  /** 当前单元格的数值格式（用于按钮高亮态） */
  currentFmt?: string
  /** 是否显示表格 `A/B/C` 列标与 `1/2/3` 行号 */
  showCoords: boolean
  /** 当前是否已选中整张表（用于高亮「全选表」按钮） */
  isFullTableSelected?: boolean
  /** 点击公式栏「全选表」按钮时触发 */
  onSelectAll?: () => void
  barHandleRef?: { current: TableFormulaBarHandle | null }
  onDraftChange?: (draft: string, focused: boolean) => void
  onToggleCoords: () => void
  onAutoSum: () => void
  onNumberFormat: (action: NumberFormatAction) => void
  onCommit: (nextValue: string) => void
  onCancel?: () => void
}

/** 单行紧凑 Excel 风格公式栏（含纯白 Portal 函数自动补全浮层、数值格式快捷组与 Σ 自动求和） */
export function TableFormulaBar(props: TableFormulaBarProps): unknown {
  const [draft, setDraft] = useState<string>(props.value)
  const [inputFocused, setInputFocused] = useState(false)
  const [caretPos, setCaretPos] = useState<number>(props.value.length)
  const [acIdx, setAcIdx] = useState(0)
  const [acDismissed, setAcDismissed] = useState(false)
  const [acPos, setAcPos] = useState<{ left: number; top: number; width: number } | null>(null)
  const inputRef = useRef<HTMLInputElement | null>(null)
  const skipBlurCommitRef = useRef(false)
  const suppressBlurRef = useRef(false)
  const draftRef = useRef<string>(props.value)
  const focusedRef = useRef<boolean>(false)

  draftRef.current = draft
  focusedRef.current = inputFocused

  useEffect(() => {
    if (!inputFocused) {
      setDraft(props.value)
      setCaretPos(props.value.length)
      setAcDismissed(false)
    }
  }, [props.coord, props.value, inputFocused])

  const acMatch = useMemo(
    () => (inputFocused && !acDismissed ? extractFuncPrefixAtCaret(draft, caretPos) : null),
    [inputFocused, acDismissed, draft, caretPos],
  )
  const candidates = acMatch?.candidates ?? []

  useEffect(() => {
    setAcIdx(0)
  }, [acMatch?.prefix])

  useEffect(() => {
    if (!inputFocused || candidates.length === 0 || inputRef.current == null || typeof window === 'undefined') {
      setAcPos(null)
      return
    }
    const updatePos = (): void => {
      const el = inputRef.current
      if (el == null) return
      const rect = el.getBoundingClientRect()
      const dropW = Math.min(360, Math.max(260, rect.width))
      const maxLeft = Math.max(8, getWorkspaceAvailWidth() - dropW - 12)
      const left = Math.max(8, Math.min(rect.left, maxLeft))
      const estH = Math.min(240, candidates.length * 42 + 12)
      const belowTop = rect.bottom + 4
      const top = belowTop + estH > window.innerHeight - 12
        ? Math.max(8, rect.top - estH - 4)
        : belowTop
      setAcPos({ left, top, width: dropW })
    }
    updatePos()
    window.addEventListener('resize', updatePos)
    window.addEventListener('scroll', updatePos, true)
    return () => {
      window.removeEventListener('resize', updatePos)
      window.removeEventListener('scroll', updatePos, true)
    }
  }, [inputFocused, candidates.length])

  if (props.barHandleRef != null) {
    props.barHandleRef.current = {
      focusWithText: (text: string, caret?: number) => {
        setDraft(text)
        draftRef.current = text
        setInputFocused(true)
        focusedRef.current = true
        setAcDismissed(false)
        const pos = caret != null ? Math.max(0, Math.min(caret, text.length)) : text.length
        setCaretPos(pos)
        props.onDraftChange?.(text, true)
        const applyFocus = (): void => {
          const el = inputRef.current
          if (el == null) return
          el.focus()
          try { el.setSelectionRange(pos, pos) } catch { /* ignore */ }
        }
        if (typeof requestAnimationFrame === 'function') requestAnimationFrame(applyFocus)
        else applyFocus()
      },
      getEditSnapshot: () => {
        const el = inputRef.current
        const cur = draftRef.current
        return {
          focused: focusedRef.current,
          draft: cur,
          selStart: el?.selectionStart ?? cur.length,
          selEnd: el?.selectionEnd ?? cur.length,
        }
      },
      replaceRangeWithRef: (start: number, end: number, refToken: string) => {
        const cur = draftRef.current
        const s = Math.max(0, Math.min(start, cur.length))
        const e = Math.max(s, Math.min(end, cur.length))
        const next = cur.slice(0, s) + refToken + cur.slice(e)
        const refEnd = s + refToken.length
        setDraft(next)
        draftRef.current = next
        setCaretPos(refEnd)
        setAcDismissed(true)
        props.onDraftChange?.(next, true)
        const applySel = (): void => {
          const el = inputRef.current
          if (el == null) return
          if (typeof document !== 'undefined' && document.activeElement !== el) el.focus()
          try { el.setSelectionRange(refEnd, refEnd) } catch { /* ignore */ }
        }
        if (typeof requestAnimationFrame === 'function') requestAnimationFrame(applySel)
        else applySel()
        return { refStart: s, refEnd }
      },
      setSuppressBlur: (v: boolean) => { suppressBlurRef.current = v },
    }
  }
  useEffect(() => {
    if (props.barHandleRef == null) return
    return () => {
      if (props.barHandleRef != null) props.barHandleRef.current = null
    }
  }, [props.barHandleRef])

  const applyAutocomplete = (doc: FormulaFunctionDoc): void => {
    if (acMatch == null) return
    const inserted = doc.name + '('
    const next = draft.slice(0, acMatch.start) + inserted + draft.slice(acMatch.end)
    const nextCaret = acMatch.start + inserted.length
    setDraft(next)
    draftRef.current = next
    setCaretPos(nextCaret)
    setAcDismissed(true)
    props.onDraftChange?.(next, true)
    const restore = (): void => {
      const el = inputRef.current
      if (el == null) return
      el.focus()
      try { el.setSelectionRange(nextCaret, nextCaret) } catch { /* ignore */ }
    }
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(restore)
    else restore()
  }

  const commitDraft = (): void => {
    if (draft !== props.value) {
      props.onCommit(draft)
    }
  }

  const errCode = props.result?.error
  const errTip = errCode != null ? formulaErrorTooltip(errCode) : undefined
  const fmtStr = props.currentFmt ?? ''
  const isCommaOn = fmtStr.includes(',') && !fmtStr.includes('%')
  const isPctOn = fmtStr.includes('%')

  const autocompletePortal = (acPos != null && candidates.length > 0 && typeof document !== 'undefined')
    ? createPortal(
      h('div', {
        className: 'sw-tbl-fx-ac',
        role: 'listbox',
        'aria-label': '公式函数自动补全',
        style: {
          position: 'fixed',
          left: String(acPos.left) + 'px',
          top: String(acPos.top) + 'px',
          width: String(acPos.width) + 'px',
        },
        onMouseDown: (e: { preventDefault(): void; stopPropagation(): void }) => {
          e.preventDefault()
          e.stopPropagation()
        },
      },
        candidates.map((fn, idx) => h('button', {
          key: fn.name,
          type: 'button',
          role: 'option',
          'aria-selected': idx === acIdx,
          className: 'sw-tbl-fx-ac-item' + (idx === acIdx ? ' act' : ''),
          onMouseEnter: () => setAcIdx(idx),
          onClick: () => applyAutocomplete(fn),
        },
          h('div', { className: 'sw-tbl-fx-ac-hd' },
            h('span', { className: 'sw-tbl-fx-ac-name' }, fn.name),
            h('span', { className: 'sw-tbl-fx-ac-sig' }, fn.signature),
          ),
          h('div', { className: 'sw-tbl-fx-ac-desc' }, fn.summary),
        )),
      ),
      document.body,
    )
    : null

  return h('div', {
    className: 'sw-tbl-fxbar',
    onMouseDown: (e: { stopPropagation(): void }) => e.stopPropagation(),
  },
    h('span', {
      className: 'sw-tbl-fx-coord',
      title: (props.coord.includes(':') ? '当前选区坐标 ' : '当前单元格坐标 ') + props.coord,
    }, props.coord),
    h('span', {
      className: 'sw-tbl-fx-icon',
      'aria-hidden': 'true',
      title: '公式栏：输入以 = 开头的公式（如 =SUM(D2:D9)、=NPV(8%,C2:G2)、=IRR(B2:G2)），编辑公式时可直接点选/拖选单元格',
    }, 'fx'),
    h('input', {
      ref: inputRef,
      type: 'text',
      className: 'sw-tbl-fx-input' + (draft.trim().startsWith('=') ? ' is-formula' : ''),
      value: draft,
      'aria-label': '单元格公式输入框',
      placeholder: '输入内容或以 = 开头的公式（支持点选单元格、函数提示与 Alt+= 求和）',
      onFocus: (e: { target: HTMLInputElement }) => {
        skipBlurCommitRef.current = false
        setInputFocused(true)
        focusedRef.current = true
        setCaretPos(e.target.selectionStart ?? draft.length)
        props.onDraftChange?.(draft, true)
      },
      onBlur: () => {
        if (suppressBlurRef.current) return
        setInputFocused(false)
        focusedRef.current = false
        setAcDismissed(false)
        props.onDraftChange?.(draft, false)
        if (skipBlurCommitRef.current) {
          skipBlurCommitRef.current = false
          return
        }
        commitDraft()
      },
      onChange: (e: { target: HTMLInputElement }) => {
        const val = e.target.value
        setDraft(val)
        draftRef.current = val
        setCaretPos(e.target.selectionStart ?? val.length)
        setAcDismissed(false)
        props.onDraftChange?.(val, true)
      },
      onSelect: (e: { target: HTMLInputElement }) => {
        setCaretPos(e.target.selectionStart ?? draft.length)
      },
      onClick: (e: { target: HTMLInputElement }) => {
        setCaretPos(e.target.selectionStart ?? draft.length)
      },
      onKeyDown: (e: { key: string; altKey?: boolean; preventDefault(): void; stopPropagation(): void }) => {
        e.stopPropagation()
        if (e.altKey && (e.key === '=' || e.key === '+')) {
          e.preventDefault()
          skipBlurCommitRef.current = true
          props.onAutoSum()
          return
        }
        if (candidates.length > 0) {
          if (e.key === 'ArrowDown') {
            e.preventDefault()
            setAcIdx((i) => (i + 1) % candidates.length)
            return
          }
          if (e.key === 'ArrowUp') {
            e.preventDefault()
            setAcIdx((i) => (i - 1 + candidates.length) % candidates.length)
            return
          }
          if (e.key === 'Tab' || e.key === 'Enter') {
            e.preventDefault()
            applyAutocomplete(candidates[acIdx] ?? candidates[0])
            return
          }
          if (e.key === 'Escape') {
            e.preventDefault()
            setAcDismissed(true)
            return
          }
        }
        if (e.key === 'Enter') {
          e.preventDefault()
          skipBlurCommitRef.current = true
          props.onCommit(draft)
          inputRef.current?.blur()
          return
        }
        if (e.key === 'Escape') {
          e.preventDefault()
          skipBlurCommitRef.current = true
          setDraft(props.value)
          draftRef.current = props.value
          props.onDraftChange?.(props.value, false)
          inputRef.current?.blur()
          props.onCancel?.()
        }
      },
    }),
    errCode != null
      ? h('span', {
        className: 'sw-tbl-fx-res err',
        title: errTip,
      }, errCode)
      : (props.hasFormula && props.result != null
        ? h('span', {
          className: 'sw-tbl-fx-res',
          title: '实时计算结果：' + props.result.formatted,
        }, '= ' + props.result.formatted)
        : null),
    h('span', { className: 'sw-tbl-fx-fmtgrp', role: 'group', 'aria-label': '数值格式快捷切换' },
      h('button', {
        type: 'button',
        className: 'sw-tbl-fx-btn' + (isCommaOn ? ' on' : ''),
        'aria-pressed': isCommaOn,
        title: '切换千分位两位小数（#,##0.00）',
        onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(),
        onClick: () => props.onNumberFormat('comma'),
      }, ','),
      h('button', {
        type: 'button',
        className: 'sw-tbl-fx-btn' + (isPctOn ? ' on' : ''),
        'aria-pressed': isPctOn,
        title: '切换百分比格式（0.00%）',
        onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(),
        onClick: () => props.onNumberFormat('percent'),
      }, '%'),
      h('button', {
        type: 'button',
        className: 'sw-tbl-fx-btn',
        title: '增加一位小数（最多 6 位）',
        onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(),
        onClick: () => props.onNumberFormat('decInc'),
      }, '.0+'),
      h('button', {
        type: 'button',
        className: 'sw-tbl-fx-btn',
        title: '减少一位小数（最少 0 位）',
        onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(),
        onClick: () => props.onNumberFormat('decDec'),
      }, '.0-'),
    ),
    h('button', {
      type: 'button',
      className: 'sw-tbl-fx-btn sw-tbl-fx-sumbtn',
      title: '自动求和（Alt+=）：优先向上汇总并自动防小计重复累加',
      onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(),
      onClick: props.onAutoSum,
    }, 'Σ 求和'),
    h('button', {
      type: 'button',
      className: 'sw-tbl-fx-coordbtn' + (props.showCoords ? ' on' : ''),
      'aria-pressed': props.showCoords,
      title: props.showCoords ? '隐藏 A/B/C 列标与 1/2/3 行号' : '显示 A/B/C 列标与 1/2/3 行号',
      onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(),
      onClick: props.onToggleCoords,
    }, 'A1 坐标'),
    props.onSelectAll != null
      ? h('button', {
        type: 'button',
        className: 'sw-tbl-fx-btn' + (props.isFullTableSelected === true ? ' on' : ''),
        'aria-pressed': props.isFullTableSelected === true,
        title: props.isFullTableSelected === true
          ? '已选中整张表（点击任意单元格取消）'
          : '一键选中整张表（快捷键 Ctrl+A）',
        onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(),
        onClick: () => props.onSelectAll?.(),
      }, '全选表')
      : null,
    autocompletePortal,
  )
}

/** 框选多格（>= 2 格且含有效数值）时在表格右下角展示的轻量快捷统计条 */
export function TableSelectionStatsBar(props: { stats: SelectionStats | null }): unknown {
  if (props.stats == null) return null
  const { count, sum, avg } = props.stats
  return h('div', {
    className: 'sw-tbl-statsbar',
    'aria-live': 'polite',
  }, '计数 ' + String(count) + ' · 求和 ' + formatStatNumber(sum) + ' · 平均值 ' + formatStatNumber(avg))
}

/** 渲染公式引用的彩色虚线高亮框叠加层 */
export function renderFormulaRefRing(refHl: CellRefHighlight | undefined): unknown {
  if (refHl == null) return null
  return h('span', {
    className: 'sw-tbl-fref-ring',
    'aria-hidden': 'true',
    style: {
      backgroundColor: refHl.color + '14',
      borderTop: refHl.top ? '2px dashed ' + refHl.color : 'none',
      borderBottom: refHl.bottom ? '2px dashed ' + refHl.color : 'none',
      borderLeft: refHl.left ? '2px dashed ' + refHl.color : 'none',
      borderRight: refHl.right ? '2px dashed ' + refHl.color : 'none',
    },
  })
}

/** 渲染单格右下角蓝色填充柄（6×6px，cursor:crosshair） */
export function renderTableFillHandle(onStart: () => void): unknown {
  return h('span', {
    className: 'sw-tbl-fill-hdl',
    title: '按住向下或向右拖动以自动填充公式或数值',
    onMouseDown: (e: { preventDefault(): void; stopPropagation(): void }) => {
      e.preventDefault()
      e.stopPropagation()
      onStart()
    },
    onClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
  })
}

// ── 表格公式交互控制器 Hook（供 UnifiedTableGrid 轻量挂载） ──────

export interface TableFormulaControllerArgs {
  table: MdTable
  rawRows: string[][]
  anchor: { r: number; c: number }
  minR: number
  maxR: number
  minC: number
  maxC: number
  activeCellText: string
  onChange: (nextTable: MdTable) => void
  onPlainTextChange: (r: number, c: number, nextInlineMd: string) => void
  rebuildRawWithMeta: (prevRaw: string, nextBodyMd: string, isHeaderRow: boolean) => string
}

export interface TableFormulaController {
  showCoords: boolean
  toggleCoords: () => void
  focusedCellKey: string | null
  setFocusedCellKey: (v: string | null | ((cur: string | null) => string | null)) => void
  formulaResults: Record<string, FormulaCellResult>
  refHighlights: Map<string, CellRefHighlight>
  selStats: SelectionStats | null
  fillPreview: FillRangeRect | null
  isRefPicking: boolean
  activeCoord: string
  activeFormulaValue: string
  activeHasFormula: boolean
  activeResult: FormulaCellResult | null
  activeFmt: string | undefined
  barHandleRef: { current: TableFormulaBarHandle | null }
  onBarDraftChange: (draft: string, focused: boolean) => void
  setCellFormulaDraft: (cellKey: string, text: string) => void
  getPendingFormulaDraft: () => { key: string; text: string } | null
  clearFormulaDraft: () => void
  commitCellInput: (r: number, c: number, nextInlineMd: string) => void
  handleAutoSum: () => void
  handleNumberFormat: (action: NumberFormatAction) => void
  tryStartRefPick: (r: number, c: number) => boolean
  extendRefPick: (r: number, c: number) => void
  startFillDrag: (srcR: number, srcC: number) => void
  extendFillDrag: (curR: number, curC: number) => void
}

/** 将公式状态、点选插引用、彩色高亮、Σ 求和、数值格式与填充柄拖拽收敛于独立控制器 Hook */
export function useTableFormulaController(args: TableFormulaControllerArgs): TableFormulaController {
  const { table, rawRows, anchor, minR, maxR, minC, maxC, activeCellText, onChange, onPlainTextChange, rebuildRawWithMeta } = args
  const hasAnyFormulas = table.formulas != null && Object.keys(table.formulas).length > 0
  const [showCoords, setShowCoords] = useState<boolean>(() => hasAnyFormulas)
  const [focusedCellKey, setFocusedCellKey] = useState<string | null>(null)
  const [formulaDraft, setFormulaDraft] = useState<{ key: string; text: string } | null>(null)
  const formulaDraftRef = useRef<{ key: string; text: string } | null>(null)
  formulaDraftRef.current = formulaDraft
  const [barEditState, setBarEditState] = useState<{ focused: boolean; draft: string }>({ focused: false, draft: '' })
  const [fillPreview, setFillPreview] = useState<FillRangeRect | null>(null)

  const prevHasFormulasRef = useRef<boolean>(hasAnyFormulas)
  const barHandleRef = useRef<TableFormulaBarHandle | null>(null)
  const refPickRef = useRef<{
    startR: number
    startC: number
    refStart: number
    refEnd: number
    source: 'bar' | 'cell'
    cellKey?: string
  } | null>(null)
  const fillDragRef = useRef<{ srcR: number; srcC: number; rect: FillRangeRect | null } | null>(null)
  const latestTableRef = useRef<MdTable>(table)
  const latestOnChangeRef = useRef(onChange)
  const skipBlurForCellRef = useRef<string | null>(null)
  latestTableRef.current = table
  latestOnChangeRef.current = onChange

  useEffect(() => {
    if (!prevHasFormulasRef.current && hasAnyFormulas) setShowCoords(true)
    prevHasFormulasRef.current = hasAnyFormulas
  }, [hasAnyFormulas])

  // 全局松手收尾：结束点选引用拖拽或提交填充柄拖拽
  useEffect(() => {
    if (typeof window === 'undefined') return
    const onGlobalUp = (): void => {
      if (refPickRef.current != null) {
        refPickRef.current = null
        barHandleRef.current?.setSuppressBlur(false)
      }
      const fd = fillDragRef.current
      if (fd != null) {
        fillDragRef.current = null
        setFillPreview(null)
        if (fd.rect != null) {
          const next = applyFillHandleToTable(latestTableRef.current, fd.rect)
          if (next !== latestTableRef.current) latestOnChangeRef.current(next)
        }
      }
    }
    window.addEventListener('mouseup', onGlobalUp)
    window.addEventListener('pointerup', onGlobalUp)
    window.addEventListener('pointercancel', onGlobalUp)
    return () => {
      window.removeEventListener('mouseup', onGlobalUp)
      window.removeEventListener('pointerup', onGlobalUp)
      window.removeEventListener('pointercancel', onGlobalUp)
    }
  }, [])

  const formulaResults = useMemo(
    () => (hasAnyFormulas ? recalculateTableGrid(rawRows, table.formulas).results : {}),
    [rawRows, table.formulas, hasAnyFormulas],
  )

  const activeCoord = formatCellCoord(anchor.r, anchor.c)
  const activeFormulaEntry = table.formulas?.[activeCoord]
  const activeKey = String(anchor.r) + ':' + String(anchor.c)
  const activeFormulaValue = formulaDraft != null && formulaDraft.key === activeKey
    ? formulaDraft.text
    : (activeFormulaEntry?.f ?? activeCellText)

  // 当前处于公式编辑态时提取全部引用区域供 6 色虚线框高亮
  const editingFormulaStr = useMemo(() => {
    if (barEditState.focused && barEditState.draft.trimStart().startsWith('=')) return barEditState.draft
    if (formulaDraft != null && formulaDraft.text.trimStart().startsWith('=')) return formulaDraft.text
    if (focusedCellKey === activeKey && activeFormulaEntry != null) return activeFormulaEntry.f
    return null
  }, [barEditState.focused, barEditState.draft, formulaDraft, focusedCellKey, activeKey, activeFormulaEntry])

  const refHighlights = useMemo(() => buildFormulaRefHighlightMap(editingFormulaStr), [editingFormulaStr])
  const selStats = useMemo(
    () => computeSelectionStats(rawRows, minR, maxR, minC, maxC, formulaResults),
    [rawRows, minR, maxR, minC, maxC, formulaResults],
  )

  const commitCellInput = (r: number, c: number, nextInlineMd: string): void => {
    const k = String(r) + ':' + String(c)
    if (skipBlurForCellRef.current === k) {
      skipBlurForCellRef.current = null
      return
    }
    if (formulaDraftRef.current?.key === k) formulaDraftRef.current = null
    setFormulaDraft((cur) => (cur?.key === k ? null : cur))
    const coord = formatCellCoord(r, c)
    const trimmed = nextInlineMd.trim()
    const hadFormula = table.formulas?.[coord] != null
    if (!hadFormula && !(trimmed.startsWith('=') && trimmed.length > 1)) {
      onPlainTextChange(r, c, nextInlineMd)
      return
    }
    if (hadFormula && trimmed === table.formulas?.[coord]?.f) return
    onChange(commitCellFormulaOrValue(table, r, c, nextInlineMd, rebuildRawWithMeta))
  }

  const handleAutoSum = (): void => {
    const suggested = suggestAutoSumFormula(rawRows, table.formulas, anchor.r, anchor.c)
    setShowCoords(true)
    if (suggested != null) {
      setFormulaDraft(null)
      onChange(commitCellFormulaOrValue(table, anchor.r, anchor.c, suggested, rebuildRawWithMeta))
      return
    }
    // 无法自动嗅探范围时，聚焦公式栏填入 `=SUM()` 并把光标停在括号内供用户直接拖选区域
    barHandleRef.current?.focusWithText('=SUM()', 5)
  }

  const handleNumberFormat = (action: NumberFormatAction): void => {
    const next = applySelectionNumberFormat(table, minR, maxR, minC, maxC, action)
    if (next !== table) onChange(next)
  }

  const tryStartRefPick = (r: number, c: number): boolean => {
    // 优先检查公式栏输入是否处于公式编辑态
    const barSnap = barHandleRef.current?.getEditSnapshot()
    if (barSnap != null && barSnap.focused) {
      const bounds = resolveRefPickInsertBounds(barSnap.draft, barSnap.selStart, barSnap.selEnd)
      if (bounds != null) {
        barHandleRef.current?.setSuppressBlur(true)
        const token = formatCellCoord(r, c)
        const res = barHandleRef.current!.replaceRangeWithRef(bounds.start, bounds.end, token)
        refPickRef.current = { startR: r, startC: c, refStart: res.refStart, refEnd: res.refEnd, source: 'bar' }
        return true
      }
    }
    // 其次检查单元格内是否正在输入 `=...` 公式（点其他格自动转交公式栏并插入引用，不触发失焦提交）
    if (focusedCellKey != null && focusedCellKey !== String(r) + ':' + String(c)) {
      const cellDraft = formulaDraft != null && formulaDraft.key === focusedCellKey
        ? formulaDraft.text
        : (focusedCellKey === activeKey ? activeFormulaEntry?.f : undefined)
      if (cellDraft != null && cellDraft.trimStart().startsWith('=')) {
        const bounds = resolveRefPickInsertBounds(cellDraft, cellDraft.length, cellDraft.length)
        if (bounds != null) {
          const token = formatCellCoord(r, c)
          const nextF = cellDraft.slice(0, bounds.start) + token + cellDraft.slice(bounds.end)
          const refEnd = bounds.start + token.length
          skipBlurForCellRef.current = focusedCellKey
          setFormulaDraft(null)
          barHandleRef.current?.setSuppressBlur(true)
          barHandleRef.current?.focusWithText(nextF, refEnd)
          refPickRef.current = { startR: r, startC: c, refStart: bounds.start, refEnd, source: 'bar' }
          return true
        }
      }
    }
    return false
  }

  const extendRefPick = (r: number, c: number): void => {
    const rp = refPickRef.current
    if (rp == null) return
    const token = formatRefRangeToken(rp.startR, rp.startC, r, c)
    const res = barHandleRef.current?.replaceRangeWithRef(rp.refStart, rp.refEnd, token)
    if (res != null) {
      rp.refStart = res.refStart
      rp.refEnd = res.refEnd
    }
  }

  const startFillDrag = (srcR: number, srcC: number): void => {
    fillDragRef.current = { srcR, srcC, rect: null }
    setFillPreview(null)
  }

  const extendFillDrag = (curR: number, curC: number): void => {
    const fd = fillDragRef.current
    if (fd == null) return
    const rect = computeFillHandleRect(fd.srcR, fd.srcC, curR, curC)
    fd.rect = rect
    setFillPreview(rect)
  }

  return {
    showCoords,
    toggleCoords: () => setShowCoords((v) => !v),
    focusedCellKey,
    setFocusedCellKey,
    formulaResults,
    refHighlights,
    selStats,
    fillPreview,
    isRefPicking: refPickRef.current != null,
    activeCoord,
    activeFormulaValue,
    activeHasFormula: activeFormulaEntry != null,
    activeResult: activeFormulaEntry != null ? (formulaResults[activeCoord] ?? null) : null,
    activeFmt: activeFormulaEntry?.fmt,
    barHandleRef,
    onBarDraftChange: (d, focused) => setBarEditState({ draft: d, focused }),
    setCellFormulaDraft: (k, text) => {
      formulaDraftRef.current = { key: k, text }
      setFormulaDraft({ key: k, text })
    },
    getPendingFormulaDraft: () => formulaDraftRef.current,
    clearFormulaDraft: () => {
      formulaDraftRef.current = null
      setFormulaDraft(null)
    },
    commitCellInput,
    handleAutoSum,
    handleNumberFormat,
    tryStartRefPick,
    extendRefPick,
    startFillDrag,
    extendFillDrag,
  }
}

// ── Phase 3：真公式 Excel（.xlsx）导入 / 导出交互组件与弹层 ────────

function triggerBrowserBlobDownload(blob: Blob, fileName: string): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = fileName.endsWith('.xlsx') ? fileName : fileName + '.xlsx'
  a.style.display = 'none'
  document.body.appendChild(a)
  a.click()
  window.setTimeout(() => {
    try { document.body.removeChild(a) } catch { /* ignore */ }
    URL.revokeObjectURL(url)
  }, 300)
}

async function postExportXlsx(
  payload: Record<string, unknown>,
  fallbackFileName: string,
): Promise<{ ok: boolean; sheetCount?: number; error?: string }> {
  try {
    const resp = await fetch(API + '/table/export-xlsx', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })
    if (!resp.ok) {
      let msg = 'HTTP ' + String(resp.status)
      try {
        const j = await resp.json() as { error?: string }
        if (typeof j.error === 'string' && j.error !== '') msg = j.error
      } catch { /* ignore */ }
      return { ok: false, error: msg }
    }
    const blob = await resp.blob()
    const sheetCount = Number(resp.headers.get('X-Sheet-Count') || '1') || 1
    triggerBrowserBlobDownload(blob, fallbackFileName)
    return { ok: true, sheetCount }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
}

/** 将单张可视化表格导出为带活公式的 `.xlsx` 文件 */
export function exportTableToXlsx(
  table: MdTable,
  name = '表格导出',
): Promise<{ ok: boolean; sheetCount?: number; error?: string }> {
  return postExportXlsx({ name, tableMarkdown: serializeMdTable(table), multiSheet: false }, name + '.xlsx')
}

/** 将整份文档/合稿中的全部表格一键导出为多 Sheet 真公式 `.xlsx` 工作簿 */
export function exportDocumentTablesToXlsx(opts: {
  dialog?: string
  markdown?: string
  drafts?: Record<string, string>
  name?: string
}): Promise<{ ok: boolean; sheetCount?: number; error?: string }> {
  const baseName = opts.name != null && opts.name.trim() !== '' ? opts.name.trim() : '合稿全部表格'
  return postExportXlsx({
    name: baseName,
    multiSheet: true,
    ...(opts.dialog != null ? { dialog: opts.dialog } : {}),
    ...(opts.markdown != null ? { markdown: opts.markdown } : {}),
    ...(opts.drafts != null ? { drafts: opts.drafts } : {}),
  }, baseName + '.xlsx')
}

interface ImportXlsxSheetInfo {
  name: string
  rows: number
  cols: number
}

interface ImportXlsxResponse {
  ok?: boolean
  error?: string
  sheets?: ImportXlsxSheetInfo[]
  sheetIndex?: number
  table?: MdTable
  importedFormulaCount?: number
  skippedFormulaCount?: number
}

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const s = String(reader.result ?? '')
      const idx = s.indexOf('base64,')
      resolve(idx >= 0 ? s.slice(idx + 7) : s)
    }
    reader.onerror = () => reject(new Error('读取 Excel 文件失败'))
    reader.readAsDataURL(file)
  })
}

export interface TableExcelActionsProps {
  table: MdTable
  btnClassName: string
  onImportTable: (nextTable: MdTable) => void
  onNotify?: (msg: string) => void
}

/** 表格工具条内的「导出 Excel / 导入 Excel」操作组与多 Sheet 纯白选择弹层 */
export function TableExcelActions(props: TableExcelActionsProps): unknown {
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [picker, setPicker] = useState<{
    fileName: string
    dataBase64: string
    sheets: ImportXlsxSheetInfo[]
    selectedIdx: number
  } | null>(null)
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const maskDownRef = useRef(false)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => () => {
    if (timerRef.current != null) clearTimeout(timerRef.current)
  }, [])

  const showMsg = (msg: string): void => {
    if (props.onNotify != null) {
      props.onNotify(msg)
      return
    }
    setNotice(msg)
    if (timerRef.current != null) clearTimeout(timerRef.current)
    timerRef.current = setTimeout(() => setNotice(''), 3400)
  }

  const applyImportResult = (j: ImportXlsxResponse): void => {
    if (j.table == null) return
    props.onImportTable(j.table)
    const rowCnt = 1 + (j.table.rows?.length ?? 0)
    const colCnt = j.table.headers?.length ?? 0
    const fCnt = j.importedFormulaCount ?? 0
    const sCnt = j.skippedFormulaCount ?? 0
    const tail = fCnt > 0
      ? `，保留 ${String(fCnt)} 个活公式` + (sCnt > 0 ? `（${String(sCnt)} 个跨表/外部公式已转为实值）` : '')
      : ''
    showMsg(`已导入 ${String(rowCnt)} 行 ${String(colCnt)} 列${tail}`)
  }

  const runImportSheet = async (dataBase64: string, fileName: string, sheetIndex: number): Promise<void> => {
    setBusy(true)
    try {
      const j = await apiPost<ImportXlsxResponse>(API + '/table/import-xlsx', {
        dataBase64,
        fileName,
        sheetIndex,
      })
      if (j.ok !== true || j.table == null) {
        showMsg('导入失败：' + String(j.error ?? '未知错误'))
        return
      }
      setPicker(null)
      applyImportResult(j)
    } catch (e) {
      showMsg('导入失败：' + (e instanceof Error ? e.message : String(e)))
    } finally {
      setBusy(false)
    }
  }

  const handleFileChange = async (file: File | undefined): Promise<void> => {
    if (file == null) return
    if (file.size > 20 * 1024 * 1024) {
      showMsg('Excel 文件超过 20 MB 上限，无法导入')
      return
    }
    setBusy(true)
    try {
      const dataBase64 = await readFileAsBase64(file)
      const j = await apiPost<ImportXlsxResponse>(API + '/table/import-xlsx', {
        dataBase64,
        fileName: file.name,
        sheetIndex: 0,
      })
      if (j.ok !== true) {
        showMsg('导入失败：' + String(j.error ?? '未知错误'))
        return
      }
      const sheets = j.sheets ?? []
      if (sheets.length > 1) {
        setPicker({ fileName: file.name, dataBase64, sheets, selectedIdx: 0 })
      } else {
        applyImportResult(j)
      }
    } catch (e) {
      showMsg('导入失败：' + (e instanceof Error ? e.message : String(e)))
    } finally {
      setBusy(false)
    }
  }

  const handleExport = async (): Promise<void> => {
    if (busy) return
    setBusy(true)
    try {
      const res = await exportTableToXlsx(props.table, '表格导出')
      if (!res.ok) showMsg('导出失败：' + String(res.error ?? '未知错误'))
      else showMsg('已导出带公式 Excel (.xlsx)')
    } finally {
      setBusy(false)
    }
  }

  const sheetPickerModal = (picker != null && typeof document !== 'undefined')
    ? createPortal(
      h('div', {
        className: 'sw-tbl-xlsx-mask',
        onMouseDown: (e: { target: unknown; currentTarget: unknown }) => { maskDownRef.current = e.target === e.currentTarget },
        onClick: (e: { target: unknown; currentTarget: unknown }) => {
          if (maskDownRef.current && e.target === e.currentTarget) setPicker(null)
          maskDownRef.current = false
        },
      },
        h('div', {
          className: 'sw-tbl-xlsx-box',
          role: 'dialog',
          'aria-modal': 'true',
          'aria-label': '选择要导入的工作表',
          onClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
        },
          h('div', { className: 'sw-tbl-xlsx-hd' },
            h('span', { className: 'sw-tbl-xlsx-title' }, '选择要导入的工作表'),
            h('span', { className: 'sw-tbl-xlsx-sub' }, picker.fileName),
            h('button', {
              type: 'button',
              className: 'sw-mini',
              'aria-label': '关闭',
              onClick: () => setPicker(null),
            }, '×'),
          ),
          h('div', { className: 'sw-tbl-xlsx-list' },
            picker.sheets.map((sh, idx) => h('button', {
              key: sh.name + ':' + String(idx),
              type: 'button',
              className: 'sw-tbl-xlsx-item' + (idx === picker.selectedIdx ? ' on' : ''),
              onClick: () => setPicker((cur) => (cur != null ? { ...cur, selectedIdx: idx } : null)),
            },
              h('span', { className: 'sw-tbl-xlsx-name' }, sh.name),
              h('span', { className: 'sw-tbl-xlsx-meta' }, `${String(sh.rows)} 行 × ${String(sh.cols)} 列`),
            )),
          ),
          h('div', { className: 'sw-tbl-xlsx-ft' },
            h('button', { type: 'button', className: 'sw-mini', onClick: () => setPicker(null) }, '取消'),
            h('button', {
              type: 'button',
              className: 'sw-btn-pri',
              disabled: busy,
              onClick: () => { void runImportSheet(picker.dataBase64, picker.fileName, picker.selectedIdx) },
            }, busy ? '导入中…' : '导入所选工作表'),
          ),
        ),
      ),
      document.body,
    )
    : null

  return [
    h('input', {
      key: 'xlsx-file-in',
      ref: fileInputRef,
      type: 'file',
      accept: '.xlsx',
      style: { display: 'none' },
      onChange: (e: { target: HTMLInputElement }) => {
        const file = e.target.files?.[0]
        e.target.value = ''
        void handleFileChange(file)
      },
    }),
    h('button', {
      key: 'xlsx-exp-btn',
      type: 'button',
      className: props.btnClassName,
      disabled: busy,
      title: '将当前表格导出为带活公式的 Excel (.xlsx)',
      onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(),
      onClick: () => { void handleExport() },
    }, '导出 Excel'),
    h('button', {
      key: 'xlsx-imp-btn',
      type: 'button',
      className: props.btnClassName,
      disabled: busy,
      title: '从本地 Excel (.xlsx) 导入表格并保留活公式',
      onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(),
      onClick: () => fileInputRef.current?.click(),
    }, '导入 Excel'),
    notice !== ''
      ? h('span', { key: 'xlsx-notice', className: 'sw-tbl-xlsx-toast', role: 'status', 'aria-live': 'polite' }, notice)
      : null,
    sheetPickerModal,
  ]
}
