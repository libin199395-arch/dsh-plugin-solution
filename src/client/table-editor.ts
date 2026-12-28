/**
 * 统一可视化表格编辑器（`UnifiedTableGrid` — 唯一真源）：
 *  - 原地表格直编（`blockeditor.ts`）与放大弹窗编辑（`MdTableModal`）共用同一套真合并富文本表格组件；
 *  - 真 `colSpan` / `rowSpan` 合并渲染 + 格内富文本（B / I / U / S + 字体颜色）+ 拖拽/Shift 框选合并与拆分；
 *  - 完整支持：上方/下方插行、↑上移/↓下移行、删除行、左侧/右侧插列、删除列、列对齐、单元格底纹色、Excel/WPS Ctrl+V 批量粘贴；
 *  - 拖拽调整列宽（`colWidths`，cm）与行高（`rowHeights`，pt）+ 一键「重置宽高」；
 *  - 界面彻底隐藏 `【合并上】` / `【合并左】` 原始文本（底层序列化自动读写合并标记）。
 */
import { createElement as h, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { DocFormatRecord } from '../formatlib.js'
import { colIndexToLetters, formatCellCoord, recalculateTableGrid } from '../formula.js'
import { colWidthsCmToPcts, computeAutoTableColWidthsCm, tableCellPaddingCss, wordAutoLineHeightCss } from '../doc-metrics.js'
import {
  TableExcelActions,
  TableFormulaBar,
  TableSelectionStatsBar,
  buildColSelection,
  buildFullTableSelection,
  buildRowSelection,
  clearTableRangeCells,
  commitCellFormulaOrValue,
  formatTableSelectionCoord,
  formulaErrorTooltip,
  isFullTableSelection,
  isMultiLogicalCellSelection,
  renderFormulaRefRing,
  renderTableFillHandle,
  resolveMergedSelectionBox,
  resolveTableCtrlAAction,
  serializeTableRangeToTsv,
  shouldCaptureEditorShortcut,
  swapRowFormulas,
  useTableFormulaController,
} from './table-formula-bar.js'
import { applyVerticalSameMerge, contrastTextColorForBg, extractCellAlign, extractCellBorders, extractCellFont, extractCellFontSize, extractCellShading, extractCellVAlign, parseTableMerges, setCellAlign, setCellBorders, setCellFont, setCellFontSize, setCellShading, setCellVAlign, type CellBorderSide, type CellBorderValue, type TableCellAlign, type TableCellBorders, type TableCellVAlign, type TableColAlign } from '../tablemerge.js'
import { domToInlineMd } from './blockparse.js'
import { cellBorderStylesOf, cssFontFamily, renderInlineRich, tableBorderStylesOf } from './doc-render.js'
import { ColorSwatchDropdown, FontColorPickerButton, FontSizeSelect, ToolbarDropdown, ToolbarSelect, detectExplicitSelectionColorHex, renderFormVarMenuItems, type FormVarMenuField } from './unified-toolbar.js'
import { computeCellRectRange, stepRangeSelection } from './touch-gestures.js'
import { isImeComposing, isModKey, shortcutKeyOf, stepFontSizePt, stripInlineMarkdownFormatting, toggleTextareaWrap } from './editor-shortcuts.js'
import {
  applyTableCellFormatToCell,
  consumeSharedFormatPainter,
  FormatPainterButton,
  getFormatPainterState,
  sampleTableCellFormat,
  useFormatPainter,
  type FormatPainterSample,
} from './editor-format-painter.js'
import { applyTsvPasteToTable, computeTableWidthPct, deleteMdTableCols, deleteMdTableRows, distributeTableColsWidth, equalizeTableRowsHeight, insertMdTableCol, insertMdTableRow, isMergeLeftCell, isMergeUpCell, parseTsvClipboard, scaleTableColWidths, scaleTableRowHeights, setTableColsWidth, setTableRowsHeight, updateTableColWidth, updateTableRowHeight, type MdTable, type MdTableAlign, type MdTableStyle } from './mdtable.js'
import {
  computeUnifiedTableRowWindow,
  DEFAULT_TABLE_WIDTH_CM,
  estimateUnifiedTableRowHeightsPx,
  placeCaretAtEnd,
  TABLE_FONT_OPTIONS,
  TABLE_SIZE_SELECT_OPTIONS,
  TABLE_STYLE_OPTIONS,
  TableCellEditable,
  tableCellMdToHtml,
  UNIFIED_TABLE_DEFAULT_OVERSCAN_ROWS,
  UNIFIED_TABLE_DEFAULT_ROW_HEIGHT_PX,
  UNIFIED_TABLE_VIRTUALIZE_ROW_THRESHOLD,
  type UnifiedTableRowWindow,
} from './table-editor-cell.js'
export {
  applyTsvPasteToTable,
  computeTableWidthPct,
  deleteMdTableCols,
  deleteMdTableRows,
  distributeTableColsWidth,
  equalizeTableRowsHeight,
  insertMdTableCol,
  insertMdTableRow,
  scaleTableColWidths,
  scaleTableRowHeights,
  setTableColsWidth,
  setTableRowsHeight,
  updateTableColWidth,
  updateTableRowHeight,
}
export {
  computeUnifiedTableRowWindow,
  estimateUnifiedTableRowHeightsPx,
  tableCellMdToHtml,
} from './table-editor-cell.js'
export {
  buildFullTableSelection,
  isFullTableSelection,
  buildColSelection,
  buildRowSelection,
  formatTableSelectionCoord,
  resolveTableCtrlAAction,
  serializeTableRangeToTsv,
  clearTableRangeCells,
  shouldCaptureEditorShortcut,
} from './table-formula-bar.js'

export function insertTokenIntoTableCell(
  table: MdTable,
  r: number,
  c: number,
  token: string,
  sel?: { start: number; end: number } | null,
): MdTable {
  const next: MdTable = {
    headers: [...table.headers],
    aligns: [...table.aligns],
    rows: table.rows.map((row) => [...row]),
    ...(table.tableStyle != null ? { tableStyle: table.tableStyle } : {}),
    ...(table.fontSize != null ? { fontSize: table.fontSize } : {}),
    ...(table.colWidths != null ? { colWidths: [...table.colWidths] } : {}),
    ...(table.rowHeights != null ? { rowHeights: [...table.rowHeights] } : {}),
    ...(table.formulas != null && Object.keys(table.formulas).length > 0
      ? { formulas: Object.fromEntries(Object.entries(table.formulas).map(([k, v]) => [k, { ...v }])) }
      : {}),
  }
  const prevRaw = r === 0 ? (next.headers[c] ?? '') : (next.rows[r - 1]?.[c] ?? '')
  const { shading, text: s1 } = extractCellShading(prevRaw)
  const { vAlign, text: s2 } = extractCellVAlign(s1)
  const { align, text: s3 } = extractCellAlign(s2)
  const { font, text: s4 } = extractCellFont(s3)
  const { fontSize, text: s5 } = extractCellFontSize(s4)
  const { borders, text: body } = extractCellBorders(s5)
  const cleanBody = body.replace(/<br\s*\/?>/gi, '\n')
  let nextBody: string
  if (sel != null) {
    const start = Math.max(0, Math.min(sel.start, cleanBody.length))
    const end = Math.max(start, Math.min(sel.end, cleanBody.length))
    nextBody = cleanBody.slice(0, start) + token + cleanBody.slice(end)
  } else {
    nextBody = cleanBody + token
  }
  let nextRaw = nextBody.replace(/\r?\n/g, '<br>')
  if (vAlign != null) nextRaw = setCellVAlign(nextRaw, vAlign)
  if (align != null) nextRaw = setCellAlign(nextRaw, align)
  if (font != null) nextRaw = setCellFont(nextRaw, font)
  if (fontSize != null) nextRaw = setCellFontSize(nextRaw, fontSize)
  if (shading != null) nextRaw = setCellShading(nextRaw, shading)
  if (borders != null) nextRaw = setCellBorders(nextRaw, borders)
  if (r === 0) {
    if (c >= 0 && c < next.headers.length) next.headers[c] = nextRaw
  } else if (r >= 1 && r - 1 < next.rows.length && c >= 0 && c < next.rows[r - 1].length) {
    next.rows[r - 1][c] = nextRaw
  }
  return next
}

export interface UnifiedTableGridHandle {
  insertTextAtActiveCell: (text: string) => void
  /** 同步刷出当前聚焦单元格 DOM 或公式栏中尚未失焦的草稿，返回最新 MdTable 快照 */
  flushPendingEdits: () => MdTable
}

export interface UnifiedTableGridProps {
  /** 唯一标识（如块 id 或 `'modal'`） */
  tableId: string
  table: MdTable
  onChange: (nextTable: MdTable) => void
  mode: 'inline' | 'modal'
  format?: DocFormatRecord | null
  colAligns?: TableColAlign[]
  tableStyleOverride?: 'doubleOuter' | 'grid' | 'threeLine' | 'borderless'
  initialCell?: { r: number; c: number } | null
  /** 可选：项目表单变量目录（非空时工具栏展示 `+ 变量 ▾` 一键插入到当前单元格光标处） */
  formFields?: FormVarMenuField[]
  /** 可选：受控命令句柄（供外层统一 `+ 插入 ▾` 在表格激活时直接向当前单元格插变量） */
  cmdRef?: { current: UnifiedTableGridHandle | null }
  /** inline 模式下的悬浮工具条类名/ref/style */
  barCls?: string
  barRef?: { current: HTMLDivElement | null }
  barStyle?: Record<string, string>
  /** 可选：将 inline 表格工具条 Portal 挂载至外部顶部固定功能区（消除表格内遮挡） */
  toolbarPortalTarget?: HTMLElement | null
  /** 可选版心宽度参考（cm；横页传 24.0，纵页默认 14.6） */
  contentWidthCm?: number
  /** 可选：一键在表格上方新增或定位已有表注 */
  onAddTableCaption?: () => void
  /** 可选：当前表格正上方是否已存在表注 */
  hasTableCaption?: boolean
  toast?: (msg: string) => void
  onOpenModal?: () => void
  onRemove?: () => void
  onDone?: () => void
  onSave?: () => void
  /** 可选：显式注入行级虚拟滚动视口高度（px，供无头行为单测验证大表行裁剪） */
  virtualViewportHeight?: number
  /** 可选：显式注入行级虚拟滚动偏移（px，配合 virtualViewportHeight 供单测模拟滚动） */
  virtualScrollTop?: number
  /** 可选：静态表切换为活动表时交接的精确行高快照（px，按逻辑行下标对应） */
  initialRowHeightsPx?: readonly number[] | null
}

const PT_PER_CM = 28.3465

function isTableRealBrowserViewport(): boolean {
  return typeof window !== 'undefined'
    && typeof document !== 'undefined'
    && typeof HTMLElement !== 'undefined'
    && typeof window.innerHeight === 'number'
    && window.innerHeight > 0
}

function findTableScrollHost(
  tblEl: HTMLElement | null,
  wrapEl: HTMLElement | null,
  mode: 'inline' | 'modal',
): HTMLElement | null {
  const isVertScrollable = (el: HTMLElement): boolean => {
    if (typeof el.clientHeight !== 'number' || el.clientHeight <= 0) return false
    if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
      const oy = window.getComputedStyle(el).overflowY
      if (oy === 'auto' || oy === 'scroll' || oy === 'overlay') return true
    }
    return typeof el.scrollHeight === 'number' && el.scrollHeight > el.clientHeight + 2
  }
  if (mode === 'modal' && wrapEl != null && isVertScrollable(wrapEl)) return wrapEl
  const startEl = tblEl ?? wrapEl
  if (startEl == null) return null
  if (typeof startEl.closest === 'function') {
    const preferred = startEl.closest<HTMLElement>('.sw-edpane-prev, .sw-tbl-body, .sw-ap-canvas, .sw-vrender, .sw-rl-edit-scroll')
    if (preferred != null && isVertScrollable(preferred)) return preferred
  }
  let cur: HTMLElement | null = startEl.parentElement ?? null
  while (cur != null) {
    if (isVertScrollable(cur)) return cur
    cur = cur.parentElement ?? null
  }
  return null
}

export function UnifiedTableGrid(props: UnifiedTableGridProps): unknown {
  const { table, format } = props
  const refContentWidthCm = props.contentWidthCm != null && Number.isFinite(props.contentWidthCm) && props.contentWidthCm > 0
    ? props.contentWidthCm
    : DEFAULT_TABLE_WIDTH_CM
  const rawRows = useMemo(() => [table.headers, ...table.rows], [table.headers, table.rows])
  const merged = useMemo(() => parseTableMerges(rawRows), [rawRows])
  const cells = merged.cells
  const totalRows = cells.length
  const totalCols = Math.max(1, table.headers.length)

  const [anchor, setAnchor] = useState<{ r: number; c: number }>(() => props.initialCell ?? { r: 0, c: 0 })
  const [extent, setExtent] = useState<{ r: number; c: number }>(() => props.initialCell ?? { r: 0, c: 0 })
  const anchorRef = useRef(anchor)
  anchorRef.current = anchor
  const extentRef = useRef(extent)
  extentRef.current = extent
  const formatPainter = useFormatPainter()
  const painterBrushPendingRef = useRef(false)
  const applyTablePainterRef = useRef<() => void>(() => {})
  const [rangeSelectMode, setRangeSelectMode] = useState(false)
  const [rangeAwaitingEnd, setRangeAwaitingEnd] = useState(false)
  const [scrollHint, setScrollHint] = useState<{ left: boolean; right: boolean }>({ left: false, right: false })
  const [fmtState, setFmtState] = useState<{ bold: boolean; italic: boolean; underline: boolean; strike: boolean; color: string }>({
    bold: false,
    italic: false,
    underline: false,
    strike: false,
    color: '',
  })
  const [resizeTip, setResizeTip] = useState<string | null>(null)
  const [rowHeightInput, setRowHeightInput] = useState<string>('24')
  const [colWidthInput, setColWidthInput] = useState<string>('3.00')
  const [varMenuOpen, setVarMenuOpen] = useState(false)
  const [varQuery, setVarQuery] = useState('')
  const [collapsedVarGroups, setCollapsedVarGroups] = useState<Record<string, boolean>>({})
  const draggingRef = useRef(false)
  const cellRefs = useRef<Map<string, HTMLDivElement>>(new Map())
  const cellFlushMapRef = useRef<Map<string, () => void>>(new Map())
  const pendingCellFlushRef = useRef<(() => void) | null>(null)
  pendingCellFlushRef.current = () => {
    for (const fn of cellFlushMapRef.current.values()) fn()
  }
  const focusedCellKeyRef = useRef<string | null>(null)
  const pendingAutoFocusRef = useRef<string | null>(null)
  const pendingScrollIntoViewRef = useRef<boolean>(false)
  const syncFocusFormulaRef = useRef<(r: number, c: number) => void>(() => {})
  const fmtRafRef = useRef<number | null>(null)
  const rowVNodeCacheRef = useRef<Map<number, { globalSig: string; dataSig: string; uiSig: string; vnode: unknown }>>(new Map())
  const tblObjIdRef = useRef<{ map: WeakMap<object, number>; seq: number }>({ map: new WeakMap(), seq: 0 })
  const savedCellRangeRef = useRef<{ key: string; range: Range } | null>(null)
  const savedCellColorRangeRef = useRef<{ key: string; range: Range } | null>(null)
  const containerRef = useRef<HTMLDivElement | null>(null)
  const wrapRef = useRef<HTMLDivElement | null>(null)
  const tableRef = useRef<HTMLTableElement | null>(null)
  const resizeDragRef = useRef<
    | null
    | {
      kind: 'col'
      colIdx: number
      colIndices: number[]
      startX: number
      baseWidths: number[]
      tablePxW: number
      pointerId?: number
    }
    | {
      kind: 'row'
      rowIdx: number
      rowIndices: number[]
      startY: number
      basePt: number
      baseRowHeights: Array<number | null> | undefined
      domScale: number
      pointerId?: number
    }
    | {
      kind: 'table-se' | 'table-e' | 'table-s'
      startX: number
      startY: number
      domScale: number
      origTablePxW: number
      containerPxW: number
      pxPerCm: number
      origTotalCm: number
      baseWidths: number[]
      origTotalPt: number
      baseRowPts: number[]
      pointerId?: number
    }
  >(null)

  const getDomScale = (): number => {
    const tblEl = tableRef.current
    return tblEl != null && tblEl.offsetWidth > 0
      ? Math.max(0.2, tblEl.getBoundingClientRect().width / tblEl.offsetWidth)
      : 1
  }

  const cellKey = (r: number, c: number): string => String(r) + ':' + String(c)
  const exitRangeSelectMode = (): void => {
    setRangeSelectMode(false)
    setRangeAwaitingEnd(false)
  }

  const syncScrollHint = (): void => {
    const el = wrapRef.current
    if (el == null) return
    const overflow = el.scrollWidth - el.clientWidth > 8
    const left = overflow && el.scrollLeft > 2
    const right = overflow && el.scrollLeft + el.clientWidth < el.scrollWidth - 8
    setScrollHint((prev) => (prev.left === left && prev.right === right ? prev : { left, right }))
  }

  useEffect(() => {
    syncScrollHint()
    const el = wrapRef.current
    if (el == null || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => syncScrollHint())
    ro.observe(el)
    if (tableRef.current != null) ro.observe(tableRef.current)
    return () => ro.disconnect()
  }, [props.tableId, totalCols, table.colWidths, props.mode])

  useEffect(() => {
    const onMove = (e: PointerEvent): void => {
      const rd = resizeDragRef.current
      if (rd == null) return
      if (rd.pointerId != null && e.pointerId !== rd.pointerId) return
      e.preventDefault()
      if (rd.kind === 'col') {
        const dxPx = e.clientX - rd.startX
        const totalCm = rd.baseWidths.reduce((a, b) => a + b, 0) || refContentWidthCm
        const pxPerCm = Math.max(4, rd.tablePxW / totalCm)
        const dxCm = dxPx / pxPerCm
        let nextW: number[]
        if (rd.colIndices.length > 1) {
          const baseColCm = rd.baseWidths[rd.colIdx] ?? (refContentWidthCm / totalCols)
          nextW = setTableColsWidth(rd.baseWidths, totalCols, rd.colIndices, baseColCm + dxCm, refContentWidthCm)
        } else {
          nextW = updateTableColWidth(rd.baseWidths, totalCols, rd.colIdx, dxCm)
        }
        props.onChange({ ...table, colWidths: nextW })
        const appliedCm = nextW[rd.colIdx] ?? (refContentWidthCm / totalCols)
        setResizeTip(
          rd.colIndices.length > 1
            ? '已选 ' + String(rd.colIndices.length) + ' 列 · 统一列宽 ' + appliedCm.toFixed(2) + 'cm'
            : '列宽 ' + appliedCm.toFixed(2) + 'cm',
        )
      } else if (rd.kind === 'row') {
        const dyCssPx = (e.clientY - rd.startY) / rd.domScale
        const nextPt = rd.basePt + dyCssPx * 0.75
        const nextH = setTableRowsHeight(rd.baseRowHeights, totalRows, rd.rowIndices, nextPt)
        props.onChange({ ...table, rowHeights: nextH })
        const appliedPt = nextH[rd.rowIdx] ?? Math.round(Math.max(18, Math.min(360, nextPt)) * 10) / 10
        const appliedCm = appliedPt / PT_PER_CM
        setResizeTip(
          rd.rowIndices.length > 1
            ? '已选 ' + String(rd.rowIndices.length) + ' 行 · 统一行高 ' + appliedPt.toFixed(1) + 'pt (' + appliedCm.toFixed(2) + 'cm)'
            : '行高 ' + appliedPt.toFixed(1) + 'pt (' + appliedCm.toFixed(2) + 'cm)',
        )
      } else {
        const scaleW = rd.kind === 'table-se' || rd.kind === 'table-e'
        const scaleH = rd.kind === 'table-se' || rd.kind === 'table-s'
        const nextTbl: MdTable = { ...table }
        let curWidthCm = rd.origTotalCm
        let curTotalPt = rd.origTotalPt
        if (scaleW) {
          // 表格水平居中：右边缘移动 dxCssPx 对应总宽变化 2 * dxCssPx，保持手柄紧跟指针
          const dxCssPx = (e.clientX - rd.startX) / rd.domScale
          const minTotalCm = Math.min(refContentWidthCm, Math.max(4.5, totalCols * 0.8))
          const rawTargetCm = rd.origTotalCm + (dxCssPx * 2) / rd.pxPerCm
          const targetTotalCm = Math.max(minTotalCm, Math.min(refContentWidthCm, rawTargetCm))
          const nextColWidths = scaleTableColWidths(rd.baseWidths, targetTotalCm, 0.8)
          nextTbl.colWidths = nextColWidths
          curWidthCm = nextColWidths.reduce((a, b) => a + b, 0)
        }
        if (scaleH) {
          const dyCssPx = (e.clientY - rd.startY) / rd.domScale
          const minTotalPt = totalRows * 14
          const maxTotalPt = totalRows * 360
          const targetTotalPt = Math.max(minTotalPt, Math.min(maxTotalPt, rd.origTotalPt + dyCssPx * 0.75))
          const nextRowHeights = scaleTableRowHeights(rd.baseRowPts, targetTotalPt, 14)
          nextTbl.rowHeights = nextRowHeights
          curTotalPt = nextRowHeights.reduce((a, b) => a + b, 0)
        }
        props.onChange(nextTbl)
        const curHeightCm = curTotalPt / PT_PER_CM
        setResizeTip('宽 ' + curWidthCm.toFixed(1) + 'cm × 高 ' + curHeightCm.toFixed(1) + 'cm')
      }
    }
    const onUp = (e: Event): void => {
      draggingRef.current = false
      if (painterBrushPendingRef.current) {
        painterBrushPendingRef.current = false
        applyTablePainterRef.current()
      }
      const rd = resizeDragRef.current
      const pid = 'pointerId' in e ? (e as PointerEvent).pointerId : undefined
      if (rd != null && (pid == null || rd.pointerId == null || pid === rd.pointerId)) {
        resizeDragRef.current = null
        setResizeTip(null)
      }
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('pointermove', onMove, { passive: false })
      window.addEventListener('pointerup', onUp)
      window.addEventListener('pointercancel', onUp)
      window.addEventListener('mouseup', onUp)
    }
    return () => {
      if (typeof window !== 'undefined') {
        window.removeEventListener('pointermove', onMove)
        window.removeEventListener('pointerup', onUp)
        window.removeEventListener('pointercancel', onUp)
        window.removeEventListener('mouseup', onUp)
      }
    }
  }, [table, totalCols, totalRows, refContentWidthCm, props.onChange])

  useEffect(() => {
    const target = props.initialCell ?? { r: 0, c: 0 }
    setAnchor(target)
    setExtent(target)
    exitRangeSelectMode()
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => {
        const el = cellRefs.current.get(cellKey(target.r, target.c))
        if (el != null) {
          el.focus({ preventScroll: true })
          placeCaretAtEnd(el)
        }
      })
    }
  }, [props.tableId, props.initialCell?.r, props.initialCell?.c])

  useEffect(() => {
    const wantKey = pendingAutoFocusRef.current
    if (wantKey == null) return
    const el = cellRefs.current.get(wantKey)
    if (el != null) {
      pendingAutoFocusRef.current = null
      const shouldScroll = pendingScrollIntoViewRef.current
      pendingScrollIntoViewRef.current = false
      if (typeof document === 'undefined' || document.activeElement !== el) {
        el.focus({ preventScroll: true })
        placeCaretAtEnd(el)
      }
      if (shouldScroll) {
        const trEl = typeof el.closest === 'function' ? el.closest('tr') : null
        ;(trEl ?? el).scrollIntoView?.({ block: 'nearest' })
      }
    }
  }, [anchor.r, anchor.c])

  useEffect(() => () => {
    if (fmtRafRef.current != null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(fmtRafRef.current)
      fmtRafRef.current = null
    }
  }, [])

  const focusCell = (r: number, c: number): void => {
    const rr = Math.max(0, Math.min(totalRows - 1, r))
    const cc = Math.max(0, Math.min(totalCols - 1, c))
    let tr = rr
    let tc = cc
    while (tc > 0 && cells[tr]?.[tc]?.merged === true) tc -= 1
    while (tr > 0 && cells[tr]?.[tc]?.vmerge === 'continue') tr -= 1
    const targetKey = cellKey(tr, tc)
    anchorRef.current = { r: tr, c: tc }
    extentRef.current = { r: tr, c: tc }
    focusedCellKeyRef.current = targetKey
    pendingAutoFocusRef.current = targetKey
    pendingScrollIntoViewRef.current = true
    setAnchor({ r: tr, c: tc })
    setExtent({ r: tr, c: tc })
    syncFocusFormulaRef.current(tr, tc)
    const applyFocus = (): void => {
      const el = cellRefs.current.get(targetKey)
      if (el != null) {
        pendingAutoFocusRef.current = null
        const shouldScroll = pendingScrollIntoViewRef.current
        pendingScrollIntoViewRef.current = false
        if (typeof document === 'undefined' || document.activeElement !== el) {
          el.focus({ preventScroll: true })
          placeCaretAtEnd(el)
        }
        if (shouldScroll) {
          const trEl = typeof el.closest === 'function' ? el.closest('tr') : null
          ;(trEl ?? el).scrollIntoView?.({ block: 'nearest' })
        }
      }
    }
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(applyFocus)
    else applyFocus()
  }

  const refreshFmt = (): void => {
    if (typeof document === 'undefined' || typeof document.queryCommandState !== 'function') return
    try {
      const curCellEl = cellRefs.current.get(cellKey(anchorRef.current.r, anchorRef.current.c)) ?? null
      const next = {
        bold: document.queryCommandState('bold'),
        italic: document.queryCommandState('italic'),
        underline: document.queryCommandState('underline'),
        strike: document.queryCommandState('strikeThrough'),
        color: detectExplicitSelectionColorHex(curCellEl),
      }
      setFmtState((prev) => (
        prev.bold === next.bold && prev.italic === next.italic
        && prev.underline === next.underline && prev.strike === next.strike
        && prev.color === next.color
          ? prev
          : next
      ))
    } catch { /* ignore */ }
  }

  const scheduleRefreshFmt = (): void => {
    if (typeof requestAnimationFrame !== 'function') {
      refreshFmt()
      return
    }
    if (fmtRafRef.current != null) return
    fmtRafRef.current = requestAnimationFrame(() => {
      fmtRafRef.current = null
      refreshFmt()
    })
  }

  const { minR, maxR, minC, maxC } = computeCellRectRange(anchor, extent, totalRows, totalCols)

  const cloneGrid = (): MdTable => ({
    headers: [...table.headers], aligns: [...table.aligns], rows: table.rows.map((r) => [...r]),
    ...(table.tableStyle != null ? { tableStyle: table.tableStyle } : {}),
    ...(table.fontSize != null ? { fontSize: table.fontSize } : {}),
    ...(table.colWidths != null ? { colWidths: [...table.colWidths] } : {}),
    ...(table.rowHeights != null ? { rowHeights: [...table.rowHeights] } : {}),
    ...(table.formulas != null && Object.keys(table.formulas).length > 0 ? { formulas: Object.fromEntries(Object.entries(table.formulas).map(([k, v]) => [k, { ...v }])) } : {}),
  })

  const getRawCell = (g: MdTable, r: number, c: number): string => (
    r === 0 ? (g.headers[c] ?? '') : (g.rows[r - 1]?.[c] ?? '')
  )
  const setRawCell = (g: MdTable, r: number, c: number, val: string): void => {
    if (r === 0) g.headers[c] = val
    else if (g.rows[r - 1] != null) g.rows[r - 1][c] = val
  }

  const rebuildRawWithMeta = (prevRaw: string, nextBodyMd: string, isHeaderRow: boolean): string => {
    const { shading, text: afterShading } = extractCellShading(prevRaw)
    const { vAlign, text: afterVAlign } = extractCellVAlign(afterShading)
    const { align, text: afterAlign } = extractCellAlign(afterVAlign)
    const { font, text: afterFont } = extractCellFont(afterAlign)
    const { fontSize, text: afterFontSize } = extractCellFontSize(afterFont)
    const { borders } = extractCellBorders(afterFontSize)
    const body = isHeaderRow
      ? nextBodyMd.replace(/[【〖](?:不合并|合并列)[】〗]/g, '')
      : nextBodyMd
    let nextRaw = body
    if (vAlign != null) nextRaw = setCellVAlign(nextRaw, vAlign)
    if (align != null) nextRaw = setCellAlign(nextRaw, align)
    if (font != null) nextRaw = setCellFont(nextRaw, font)
    if (fontSize != null) nextRaw = setCellFontSize(nextRaw, fontSize)
    if (shading != null) nextRaw = setCellShading(nextRaw, shading)
    if (borders != null) nextRaw = setCellBorders(nextRaw, borders)
    return nextRaw
  }

  const updateCellText = (r: number, c: number, nextInlineMd: string): void => {
    const prevRaw = getRawCell(table, r, c)
    const cellMd = nextInlineMd.replace(/\r?\n/g, '<br>')
    const nextRaw = rebuildRawWithMeta(prevRaw, cellMd, r === 0)
    if (nextRaw === prevRaw) return
    const g = cloneGrid()
    setRawCell(g, r, c, nextRaw)
    if (g.formulas != null && Object.keys(g.formulas).length > 0) {
      const recalc = recalculateTableGrid([g.headers, ...g.rows], g.formulas)
      g.headers = recalc.rows[0] ?? g.headers
      g.rows = recalc.rows.slice(1)
    }
    props.onChange(g)
  }

  const fx = useTableFormulaController({
    table,
    rawRows,
    anchor,
    minR,
    maxR,
    minC,
    maxC,
    activeCellText: cells[anchor.r]?.[anchor.c]?.text ?? '',
    onChange: props.onChange,
    onPlainTextChange: updateCellText,
    rebuildRawWithMeta,
  })
  syncFocusFormulaRef.current = (r: number, c: number): void => {
    const k = cellKey(r, c)
    const coord = formatCellCoord(r, c)
    const hasF = table.formulas?.[coord] != null || fx.getPendingFormulaDraft()?.key === k
    if (hasF) {
      if (fx.focusedCellKey !== k) fx.setFocusedCellKey(k)
    } else if (fx.focusedCellKey != null) {
      fx.setFocusedCellKey(null)
    }
  }

  const saveActiveCellSelection = (): void => {
    if (typeof window === 'undefined') return
    const key = cellKey(anchor.r, anchor.c)
    const el = cellRefs.current.get(key)
    const sel = window.getSelection()
    if (el == null || sel == null || sel.rangeCount === 0) return
    const r = sel.getRangeAt(0)
    if (el.contains(r.startContainer) && el.contains(r.endContainer)) {
      savedCellRangeRef.current = { key, range: r.cloneRange() }
    }
  }

  const insertTextAtActiveCell = (text: string): void => {
    if (text === '') return
    const key = cellKey(anchor.r, anchor.c)
    const el = cellRefs.current.get(key)
    if (el != null && typeof window !== 'undefined' && typeof document !== 'undefined') {
      const sel = window.getSelection()
      let hasInsideRange = false
      if (sel != null && sel.rangeCount > 0) {
        const curRange = sel.getRangeAt(0)
        if (el.contains(curRange.startContainer) && el.contains(curRange.endContainer)) {
          hasInsideRange = true
        }
      }
      if (!hasInsideRange && savedCellRangeRef.current != null && savedCellRangeRef.current.key === key && sel != null) {
        const saved = savedCellRangeRef.current.range
        if (el.contains(saved.startContainer) && el.contains(saved.endContainer)) {
          el.focus({ preventScroll: true })
          sel.removeAllRanges()
          sel.addRange(saved)
          hasInsideRange = true
        }
      }
      if (hasInsideRange) {
        el.focus({ preventScroll: true })
        let ok = false
        try {
          if (typeof document.execCommand === 'function') {
            ok = document.execCommand('insertText', false, text)
          }
        } catch { ok = false }
        if (!ok && sel != null && sel.rangeCount > 0) {
          const range = sel.getRangeAt(0)
          range.deleteContents()
          const tn = document.createTextNode(text)
          range.insertNode(tn)
          range.setStartAfter(tn)
          range.collapse(true)
          sel.removeAllRanges()
          sel.addRange(range)
        }
        saveActiveCellSelection()
        updateCellText(anchor.r, anchor.c, domToInlineMd(el))
        refreshFmt()
        return
      }
    }
    // 仅选中单元格未进入文本光标：安全追加至该格末尾并落入文档草稿
    props.onChange(insertTokenIntoTableCell(table, anchor.r, anchor.c, text, null))
  }

  const applyPendingCellDraftToTable = (base: MdTable, r: number, c: number, nextInlineMd: string): MdTable => {
    const coord = formatCellCoord(r, c)
    const trimmed = nextInlineMd.trim()
    const hadFormula = base.formulas?.[coord] != null
    if (!hadFormula && !(trimmed.startsWith('=') && trimmed.length > 1)) {
      const prevRaw = getRawCell(base, r, c)
      const cellMd = nextInlineMd.replace(/\r?\n/g, '<br>')
      const nextRaw = rebuildRawWithMeta(prevRaw, cellMd, r === 0)
      if (nextRaw === prevRaw) return base
      const g: MdTable = {
        headers: [...base.headers],
        aligns: [...base.aligns],
        rows: base.rows.map((row) => [...row]),
        ...(base.tableStyle != null ? { tableStyle: base.tableStyle } : {}),
        ...(base.fontSize != null ? { fontSize: base.fontSize } : {}),
        ...(base.colWidths != null ? { colWidths: [...base.colWidths] } : {}),
        ...(base.rowHeights != null ? { rowHeights: [...base.rowHeights] } : {}),
        ...(base.formulas != null ? { formulas: { ...base.formulas } } : {}),
      }
      setRawCell(g, r, c, nextRaw)
      if (g.formulas != null && Object.keys(g.formulas).length > 0) {
        const recalc = recalculateTableGrid([g.headers, ...g.rows], g.formulas)
        g.headers = recalc.rows[0] ?? g.headers
        g.rows = recalc.rows.slice(1)
      }
      return g
    }
    if (hadFormula && trimmed === base.formulas?.[coord]?.f) return base
    return commitCellFormulaOrValue(base, r, c, nextInlineMd, rebuildRawWithMeta)
  }

  const flushPendingEdits = (): MdTable => {
    pendingCellFlushRef.current?.()
    let nextTable = table
    let changed = false
    const barSnap = fx.barHandleRef.current?.getEditSnapshot()
    if (barSnap != null && barSnap.focused) {
      const updated = applyPendingCellDraftToTable(nextTable, anchor.r, anchor.c, barSnap.draft)
      if (updated !== nextTable) {
        nextTable = updated
        changed = true
      }
      fx.clearFormulaDraft()
    } else {
      let targetKey: string | null = fx.focusedCellKey ?? focusedCellKeyRef.current
      if (targetKey == null && typeof document !== 'undefined' && document.activeElement != null) {
        for (const [k, el] of cellRefs.current.entries()) {
          if (el === document.activeElement || el.contains(document.activeElement)) {
            targetKey = k
            break
          }
        }
      }
      if (targetKey != null) {
        const parts = targetKey.split(':')
        const r = Number(parts[0])
        const c = Number(parts[1])
        if (Number.isInteger(r) && Number.isInteger(c) && r >= 0 && r < totalRows && c >= 0 && c < totalCols) {
          const el = cellRefs.current.get(targetKey)
          if (el != null) {
            const curMd = domToInlineMd(el)
            const updated = applyPendingCellDraftToTable(nextTable, r, c, curMd)
            if (updated !== nextTable) {
              nextTable = updated
              changed = true
            }
            fx.clearFormulaDraft()
          }
        }
      } else {
        const pendingFormula = fx.getPendingFormulaDraft()
        if (pendingFormula != null) {
          const parts = pendingFormula.key.split(':')
          const r = Number(parts[0])
          const c = Number(parts[1])
          if (Number.isInteger(r) && Number.isInteger(c) && r >= 0 && r < totalRows && c >= 0 && c < totalCols) {
            const updated = applyPendingCellDraftToTable(nextTable, r, c, pendingFormula.text)
            if (updated !== nextTable) {
              nextTable = updated
              changed = true
            }
          }
          fx.clearFormulaDraft()
        }
      }
    }
    if (changed) {
      props.onChange(nextTable)
    }
    return nextTable
  }

  if (props.cmdRef != null) {
    props.cmdRef.current = { insertTextAtActiveCell, flushPendingEdits }
  }
  useEffect(() => {
    if (props.cmdRef == null) return
    return () => {
      if (props.cmdRef != null) props.cmdRef.current = null
    }
  }, [props.cmdRef])

  const formFields = props.formFields ?? []
  const renderVarDropdown = (keyPrefix: string): unknown => {
    if (formFields.length === 0) return null
    return h(ToolbarDropdown, {
      key: keyPrefix + '-vars',
      open: varMenuOpen,
      onOpenChange: (v) => {
        if (v) saveActiveCellSelection()
        setVarMenuOpen(v)
        if (!v) setVarQuery('')
      },
      closeOnContentClick: false,
      btnClassName: btnCls,
      menuStyle: { minWidth: '256px' },
      label: '+ 变量 ▾',
      title: '在当前活动单元格光标处插入表单变量（支持搜索与分组）',
    },
      h('div', { key: 'tv-hd', className: 'sw-flt-drop-sec' }, '插入表单变量（' + String(formFields.length) + '）'),
      ...renderFormVarMenuItems({
        fields: formFields,
        query: varQuery,
        onQueryChange: setVarQuery,
        collapsedGroups: collapsedVarGroups,
        onToggleGroup: (g) => setCollapsedVarGroups((cur) => ({ ...cur, [g]: !cur[g] })),
        onSelectField: (ff) => {
          setVarMenuOpen(false)
          setVarQuery('')
          insertTextAtActiveCell('{{' + ff.key + '}}')
        },
      }),
    )
  }

  const saveCellColorSelection = (): void => {
    const key = cellKey(anchor.r, anchor.c)
    const el = cellRefs.current.get(key)
    if (el == null || typeof window === 'undefined') {
      savedCellColorRangeRef.current = null
      return
    }
    const sel = window.getSelection()
    if (sel != null && sel.rangeCount > 0) {
      const r = sel.getRangeAt(0)
      if (el.contains(r.startContainer) && el.contains(r.endContainer)) {
        savedCellColorRangeRef.current = { key, range: r.cloneRange() }
        return
      }
    }
    savedCellColorRangeRef.current = null
  }

  const execCellColor = (hex: string | null): void => {
    const key = cellKey(anchor.r, anchor.c)
    const el = cellRefs.current.get(key)
    if (el == null) return
    if (typeof document !== 'undefined' && document.activeElement !== el) el.focus({ preventScroll: true })
    if (typeof window !== 'undefined') {
      const sel = window.getSelection()
      const hasNonEmptyInside = sel != null && sel.rangeCount > 0 && !sel.isCollapsed
        && el.contains(sel.getRangeAt(0).startContainer)
        && el.contains(sel.getRangeAt(0).endContainer)
      const saved = savedCellColorRangeRef.current
      if (!hasNonEmptyInside && saved != null && saved.key === key && sel != null
        && el.contains(saved.range.startContainer) && el.contains(saved.range.endContainer)) {
        try {
          sel.removeAllRanges()
          sel.addRange(saved.range.cloneRange())
        } catch { /* ignore */ }
      }
    }
    savedCellColorRangeRef.current = null
    try {
      if (hex != null) {
        try { document.execCommand('styleWithCSS', false, 'true') } catch { /* ignore */ }
        document.execCommand('foreColor', false, hex)
      } else {
        const sel = typeof window !== 'undefined' ? window.getSelection() : null
        if (sel != null && sel.rangeCount > 0 && !sel.isCollapsed
          && el.contains(sel.getRangeAt(0).startContainer) && el.contains(sel.getRangeAt(0).endContainer)) {
          const range = sel.getRangeAt(0)
          const frag = range.extractContents()
          const stripColors = (node: Node): void => {
            if (node.nodeType === 1) {
              const he = node as HTMLElement
              if (he.style) he.style.color = ''
              if (he.tagName === 'FONT') he.removeAttribute('color')
            }
            for (let i = 0; i < node.childNodes.length; i += 1) stripColors(node.childNodes[i])
          }
          stripColors(frag)
          range.insertNode(frag)
        } else {
          el.querySelectorAll('span, font').forEach((n) => {
            const he = n as HTMLElement
            if (he.style) he.style.color = ''
            if (he.tagName === 'FONT') he.removeAttribute('color')
          })
        }
      }
    } catch { /* ignore */ }
    updateCellText(anchor.r, anchor.c, domToInlineMd(el))
    refreshFmt()
  }

  const insertRowAt = (bodyIdx: number): void => {
    const res = insertMdTableRow(table, bodyIdx, anchor.r)
    props.onChange(res.table)
    focusCell(res.focusRow, minC)
  }

  const moveActiveRow = (dir: -1 | 1): void => {
    if (anchor.r < 1) return
    const idx = anchor.r - 1
    const target = idx + dir
    if (target < 0 || target >= table.rows.length) return
    const g = cloneGrid()
    const [moved] = g.rows.splice(idx, 1)
    g.rows.splice(target, 0, moved)
    if (g.rowHeights != null) {
      const heights = Array.from({ length: 1 + g.rows.length }, (_, i) => g.rowHeights?.[i] ?? null)
      const [mh] = heights.splice(idx + 1, 1)
      heights.splice(target + 1, 0, mh)
      g.rowHeights = heights
    }
    if (g.formulas != null) {
      const swapped = swapRowFormulas(g.formulas, idx + 1, target + 1)
      if (swapped != null) {
        g.formulas = swapped
        const recalc = recalculateTableGrid([g.headers, ...g.rows], swapped)
        g.headers = recalc.rows[0] ?? g.headers
        g.rows = recalc.rows.slice(1)
      }
    }
    props.onChange(g)
    focusCell(target + 1, anchor.c)
  }

  const deleteSelectedRows = (): void => {
    const res = deleteMdTableRows(table, minR, maxR)
    if (res == null) return
    props.onChange(res.table)
    focusCell(res.focusRow, minC)
  }

  const insertColAt = (at: number): void => {
    const res = insertMdTableCol(table, at)
    props.onChange(res.table)
    focusCell(minR, res.focusCol)
  }

  const deleteSelectedCols = (): void => {
    const res = deleteMdTableCols(table, minC, maxC)
    if (res == null) return
    props.onChange(res.table)
    focusCell(minR, res.focusCol)
  }

  const setSelectedAlign = (al: TableCellAlign): void => {
    const g = cloneGrid()
    for (let r = minR; r <= maxR; r += 1) {
      for (let c = minC; c <= maxC; c += 1) {
        const cur = getRawCell(g, r, c)
        if (/^[【〖](?:合并|合并上|合并左)/.test(cur.trim())) continue
        setRawCell(g, r, c, setCellAlign(cur, al))
      }
    }
    props.onChange(g)
    if (rangeSelectMode) exitRangeSelectMode()
  }

  const setSelectedVAlign = (va: TableCellVAlign): void => {
    const g = cloneGrid()
    for (let r = minR; r <= maxR; r += 1) {
      for (let c = minC; c <= maxC; c += 1) {
        const cur = getRawCell(g, r, c)
        if (/^[【〖](?:合并|合并上|合并左)/.test(cur.trim())) continue
        setRawCell(g, r, c, setCellVAlign(cur, va))
      }
    }
    props.onChange(g)
    if (rangeSelectMode) exitRangeSelectMode()
  }

  const setSelectedShading = (hex: string): void => {
    const g = cloneGrid()
    for (let r = minR; r <= maxR; r += 1) {
      for (let c = minC; c <= maxC; c += 1) {
        const cur = getRawCell(g, r, c)
        if (/^[【〖](?:合并|合并上|合并左)/.test(cur.trim())) continue
        const target = hex !== '' ? hex : (r === 0 && format != null ? 'none' : null)
        setRawCell(g, r, c, setCellShading(cur, target))
      }
    }
    props.onChange(g)
    if (rangeSelectMode) exitRangeSelectMode()
  }

  const rowSpanOf = (r: number, c: number): number => {
    if (cells[r]?.[c]?.vmerge !== 'restart') return 1
    let n = 1
    while (cells[r + n]?.[c]?.vmerge === 'continue') n += 1
    return n
  }

  type CellBox = { r: number; c: number; r0: number; r1: number; c0: number; c1: number }
  const ownerOf = (r: number, c: number): CellBox | null => {
    if (r < 0 || r >= totalRows || c < 0 || c >= totalCols) return null
    let tr = r
    let tc = c
    while (tc > 0 && cells[tr]?.[tc]?.merged === true) tc -= 1
    while (tr > 0 && cells[tr]?.[tc]?.vmerge === 'continue') tr -= 1
    const cell = cells[tr]?.[tc]
    if (cell == null) return null
    const rs = rowSpanOf(tr, tc)
    const cs = Math.max(1, Number(cell.colspan) || 1)
    return {
      r: tr,
      c: tc,
      r0: tr,
      r1: Math.min(totalRows - 1, tr + rs - 1),
      c0: tc,
      c1: Math.min(totalCols - 1, tc + cs - 1),
    }
  }

  const getSelectionBoxes = (): { selR0: number; selR1: number; selC0: number; selC1: number; owners: Map<string, CellBox> } => (
    resolveMergedSelectionBox(cells, minR, maxR, minC, maxC)
  )

  const selRangeBox = getSelectionBoxes()
  const isMultiCellSelected = isMultiLogicalCellSelection(selRangeBox.owners.size)

  const showQuickTip = (msg: string): void => {
    if (props.toast != null) {
      props.toast(msg)
      return
    }
    setResizeTip(msg)
    if (typeof window !== 'undefined') {
      window.setTimeout(() => setResizeTip((cur) => (cur === msg ? null : cur)), 2800)
    }
  }

  const canMerge = isMultiCellSelected
  const mergeSelected = (): void => {
    if (!canMerge) return
    const g = cloneGrid()
    const { selR0, selR1, selC0, selC1 } = getSelectionBoxes()
    const texts: string[] = []
    let firstShading: string | undefined
    let firstVAlign: TableCellVAlign | undefined
    let firstAlign: TableCellAlign | undefined
    let firstFont: string | undefined
    let firstFontSize: number | undefined
    let firstBorders: TableCellBorders | undefined
    for (let r = selR0; r <= selR1; r += 1) {
      for (let c = selC0; c <= selC1; c += 1) {
        const raw = getRawCell(g, r, c)
        const { shading, text: afterShading } = extractCellShading(raw)
        const { vAlign, text: afterVAlign } = extractCellVAlign(afterShading)
        const { align, text: afterAlign } = extractCellAlign(afterVAlign)
        const { font, text: afterFont } = extractCellFont(afterAlign)
        const { fontSize, text: afterFontSize } = extractCellFontSize(afterFont)
        const { borders, text } = extractCellBorders(afterFontSize)
        if (firstShading == null && shading != null) firstShading = shading
        if (firstVAlign == null && vAlign != null) firstVAlign = vAlign
        if (firstAlign == null && align != null) firstAlign = align
        if (firstFont == null && font != null) firstFont = font
        if (firstFontSize == null && fontSize != null) firstFontSize = fontSize
        if (firstBorders == null && borders != null) firstBorders = borders
        const stripped = r === 0 ? text.replace(/[【〖](?:不合并|合并列)[】〗]/g, '') : text
        const clean = stripped.trim()
        if (clean !== '' && !isMergeUpCell(clean) && !isMergeLeftCell(clean)) texts.push(clean)
      }
    }
    let joined = texts.join(' ')
    if (firstVAlign != null) joined = setCellVAlign(joined, firstVAlign)
    if (firstAlign != null) joined = setCellAlign(joined, firstAlign)
    if (firstFont != null) joined = setCellFont(joined, firstFont)
    if (firstFontSize != null) joined = setCellFontSize(joined, firstFontSize)
    if (firstShading != null) joined = setCellShading(joined, firstShading)
    if (firstBorders != null) joined = setCellBorders(joined, firstBorders)
    setRawCell(g, selR0, selC0, joined)
    for (let r = selR0; r <= selR1; r += 1) {
      for (let c = selC0; c <= selC1; c += 1) {
        if (r === selR0 && c === selC0) continue
        if (c > selC0) setRawCell(g, r, c, '【合并左】')
        else setRawCell(g, r, c, '【合并上】')
      }
    }
    if (g.formulas != null && Object.keys(g.formulas).length > 0) {
      const recalc = recalculateTableGrid([g.headers, ...g.rows], g.formulas)
      g.headers = recalc.rows[0] ?? g.headers
      g.rows = recalc.rows.slice(1)
    }
    props.onChange(g)
    setAnchor({ r: selR0, c: selC0 })
    setExtent({ r: selR0, c: selC0 })
    if (rangeSelectMode) exitRangeSelectMode()
  }

  const splitSelected = (): void => {
    const g = cloneGrid()
    const { selR0, selR1, selC0, selC1 } = getSelectionBoxes()
    let changed = false
    for (let r = selR0; r <= selR1; r += 1) {
      for (let c = selC0; c <= selC1; c += 1) {
        const raw = getRawCell(g, r, c)
        if (isMergeUpCell(raw) || isMergeLeftCell(raw)) {
          setRawCell(g, r, c, '')
          changed = true
          continue
        }
        if (r === 0 && /[【〖](?:不合并|合并列)[】〗]/.test(raw)) {
          setRawCell(g, 0, c, raw.replace(/[【〖](?:不合并|合并列)[】〗]/g, ''))
          changed = true
        }
      }
    }
    if (changed) props.onChange(g)
  }

  const mergeVerticalSameSelected = (): void => {
    const g = cloneGrid()
    const cols = maxC > minC
      ? Array.from({ length: maxC - minC + 1 }, (_, i) => minC + i)
      : [anchor.c]
    const res = applyVerticalSameMerge([g.headers, ...g.rows], { cols })
    if (res.mergedCount <= 0) {
      showQuickTip(cols.length > 1 ? '所选列无相邻同类可合并格' : '当前列无相邻同类可合并格')
      return
    }
    g.headers = res.rows[0] ?? g.headers
    g.rows = res.rows.slice(1)
    if (g.formulas != null && Object.keys(g.formulas).length > 0) {
      const recalc = recalculateTableGrid([g.headers, ...g.rows], g.formulas)
      g.headers = recalc.rows[0] ?? g.headers
      g.rows = recalc.rows.slice(1)
    }
    props.onChange(g)
    if (rangeSelectMode) exitRangeSelectMode()
    showQuickTip('已纵向合并 ' + String(res.mergedCount) + ' 处同类格（可随时拆分或撤销）')
  }

  const setTableStyle = (raw: string): void => {
    const g = cloneGrid()
    if (raw === '') delete g.tableStyle
    else g.tableStyle = raw as MdTableStyle
    props.onChange(g)
  }

  const setSelectedFontSize = (raw: string): void => {
    const g = cloneGrid()
    const n = Number(raw)
    const sz = raw === '' || !Number.isFinite(n) || n < 6 || n > 72 ? null : Math.round(n * 10) / 10
    for (let r = minR; r <= maxR; r += 1) {
      for (let c = minC; c <= maxC; c += 1) {
        const cur = getRawCell(g, r, c)
        if (isMergeUpCell(cur) || isMergeLeftCell(cur)) continue
        setRawCell(g, r, c, setCellFontSize(cur, sz))
      }
    }
    props.onChange(g)
    if (rangeSelectMode) exitRangeSelectMode()
  }

  const resetDimensions = (): void => {
    const g = cloneGrid()
    delete g.colWidths
    delete g.rowHeights
    props.onChange(g)
  }

  const moveNextCell = (dir: 1 | -1): void => {
    const flat: Array<{ r: number; c: number }> = []
    for (let r = 0; r < totalRows; r += 1) {
      for (let c = 0; c < totalCols; c += 1) {
        const cell = cells[r]?.[c]
        if (cell == null || cell.merged === true || cell.vmerge === 'continue') continue
        flat.push({ r, c })
      }
    }
    const idx = flat.findIndex((p) => p.r === anchor.r && p.c === anchor.c)
    if (idx < 0) return
    const nextIdx = idx + dir
    if (nextIdx >= 0 && nextIdx < flat.length) focusCell(flat[nextIdx].r, flat[nextIdx].c)
    else if (dir === 1) insertRowAt(table.rows.length)
  }

  const isFreeLayout = format == null
  const effStyle = table.tableStyle ?? props.tableStyleOverride ?? format?.table.style ?? 'grid'
  const bdr = tableBorderStylesOf(effStyle)
  const headerBg = format?.table.headerBg
  const headerBold = isFreeLayout ? false : (format.table.headerBold ?? true)
  const tblFont = format != null ? cssFontFamily(format.table.font, format.body.westFont) : undefined
  const effSizePt = table.fontSize ?? format?.table.size
  const tblSize = effSizePt != null ? String(effSizePt) + 'pt' : undefined
  const tblLine = format != null
    ? wordAutoLineHeightCss(format.table.lineSpacing ?? 1.15, {
      font: format.table.font,
      linePt: format.table.linePt,
      lineRule: format.table.lineRule,
    })
    : undefined
  const cellPad = !isFreeLayout ? tableCellPaddingCss(effStyle === 'borderless') : undefined

  const setSelectedFont = (raw: string): void => {
    const g = cloneGrid()
    const nextFont = raw.trim() === '' ? null : raw.trim()
    const { owners } = getSelectionBoxes()
    for (const box of owners.values()) {
      const cur = getRawCell(g, box.r, box.c)
      if (isMergeUpCell(cur) || isMergeLeftCell(cur)) continue
      setRawCell(g, box.r, box.c, setCellFont(cur, nextFont))
    }
    props.onChange(g)
    if (rangeSelectMode) exitRangeSelectMode()
  }

  const defaultSideVisible = (box: CellBox, side: CellBorderSide): boolean => {
    if (effStyle === 'borderless') return false
    if (effStyle === 'threeLine') {
      if (side === 'top') return box.r0 === 0
      if (side === 'bottom') return box.r0 === 0 || box.r1 === totalRows - 1
      return false
    }
    return true
  }

  const isSelectedSideOn = (side: CellBorderSide): boolean => {
    const o = ownerOf(anchor.r, anchor.c)
    if (o == null) return false
    const v = cells[o.r]?.[o.c]?.borders?.[side]
    if (v === 'none') return false
    if (v === 'single' || v === 'double') return true
    return defaultSideVisible(o, side)
  }

  const syncNeighborSide = (
    g: MdTable,
    touched: Map<string, { box: CellBox; borders: TableCellBorders }>,
    box: CellBox,
    side: CellBorderSide,
    val: CellBorderValue,
    selectedKeys: Set<string>,
  ): void => {
    const getEntry = (b: CellBox): TableCellBorders => {
      const k = cellKey(b.r, b.c)
      let hit = touched.get(k)
      if (hit == null) {
        const cur = extractCellBorders(getRawCell(g, b.r, b.c)).borders
        hit = { box: b, borders: cur != null ? { ...cur } : {} }
        touched.set(k, hit)
      }
      return hit.borders
    }
    const oppSide: CellBorderSide = side === 'top' ? 'bottom' : side === 'bottom' ? 'top' : side === 'left' ? 'right' : 'left'
    const neighbors = new Map<string, CellBox>()
    if (side === 'top' && box.r0 > 0) {
      for (let cc = box.c0; cc <= box.c1; cc += 1) {
        const nb = ownerOf(box.r0 - 1, cc)
        if (nb != null) neighbors.set(cellKey(nb.r, nb.c), nb)
      }
    } else if (side === 'bottom' && box.r1 < totalRows - 1) {
      for (let cc = box.c0; cc <= box.c1; cc += 1) {
        const nb = ownerOf(box.r1 + 1, cc)
        if (nb != null) neighbors.set(cellKey(nb.r, nb.c), nb)
      }
    } else if (side === 'left' && box.c0 > 0) {
      for (let rr = box.r0; rr <= box.r1; rr += 1) {
        const nb = ownerOf(rr, box.c0 - 1)
        if (nb != null) neighbors.set(cellKey(nb.r, nb.c), nb)
      }
    } else if (side === 'right' && box.c1 < totalCols - 1) {
      for (let rr = box.r0; rr <= box.r1; rr += 1) {
        const nb = ownerOf(rr, box.c1 + 1)
        if (nb != null) neighbors.set(cellKey(nb.r, nb.c), nb)
      }
    }
    for (const [nk, nb] of neighbors) {
      if (selectedKeys.has(nk)) continue
      const nbB = getEntry(nb)
      if (val === 'none') {
        nbB[oppSide] = 'none'
      } else if (nbB[oppSide] === 'none') {
        delete nbB[oppSide]
      }
    }
  }

  const flushTouchedBorders = (g: MdTable, touched: Map<string, { box: CellBox; borders: TableCellBorders }>): void => {
    for (const { box, borders } of touched.values()) {
      const next = setCellBorders(getRawCell(g, box.r, box.c), Object.keys(borders).length > 0 ? borders : null)
      setRawCell(g, box.r, box.c, next)
    }
  }

  const applyCellBorderPreset = (preset: 'all' | 'outer' | 'bottomOnly' | 'none' | 'reset'): void => {
    const g = cloneGrid()
    const { selR0, selR1, selC0, selC1, owners } = getSelectionBoxes()
    if (owners.size === 0) return
    if (preset === 'reset') {
      for (const box of owners.values()) {
        setRawCell(g, box.r, box.c, setCellBorders(getRawCell(g, box.r, box.c), null))
      }
      props.onChange(g)
      if (rangeSelectMode) exitRangeSelectMode()
      return
    }
    const selectedKeys = new Set(owners.keys())
    const touched = new Map<string, { box: CellBox; borders: TableCellBorders }>()
    for (const [k, box] of owners) {
      let nextB: TableCellBorders
      if (preset === 'all') {
        nextB = { top: 'single', right: 'single', bottom: 'single', left: 'single' }
      } else if (preset === 'none') {
        nextB = { top: 'none', right: 'none', bottom: 'none', left: 'none' }
      } else if (preset === 'bottomOnly') {
        nextB = { top: 'none', right: 'none', bottom: 'single', left: 'none' }
      } else {
        // outer：仅框选区外圈实线，内部清掉
        nextB = {
          top: box.r0 === selR0 ? 'single' : 'none',
          bottom: box.r1 === selR1 ? 'single' : 'none',
          left: box.c0 === selC0 ? 'single' : 'none',
          right: box.c1 === selC1 ? 'single' : 'none',
        }
      }
      touched.set(k, { box, borders: nextB })
    }
    for (const { box, borders } of Array.from(touched.values())) {
      if (box.r0 === selR0 && borders.top != null) syncNeighborSide(g, touched, box, 'top', borders.top, selectedKeys)
      if (box.r1 === selR1 && borders.bottom != null) syncNeighborSide(g, touched, box, 'bottom', borders.bottom, selectedKeys)
      if (box.c0 === selC0 && borders.left != null) syncNeighborSide(g, touched, box, 'left', borders.left, selectedKeys)
      if (box.c1 === selC1 && borders.right != null) syncNeighborSide(g, touched, box, 'right', borders.right, selectedKeys)
    }
    flushTouchedBorders(g, touched)
    props.onChange(g)
    if (rangeSelectMode) exitRangeSelectMode()
  }

  const toggleCellBorderSide = (side: CellBorderSide): void => {
    const g = cloneGrid()
    const { selR0, selR1, selC0, selC1, owners } = getSelectionBoxes()
    if (owners.size === 0) return
    const nextVal: CellBorderValue = isSelectedSideOn(side) ? 'none' : 'single'
    const selectedKeys = new Set(owners.keys())
    const touched = new Map<string, { box: CellBox; borders: TableCellBorders }>()
    for (const [k, box] of owners) {
      const onBoundary = side === 'top'
        ? box.r0 === selR0
        : side === 'bottom'
          ? box.r1 === selR1
          : side === 'left'
            ? box.c0 === selC0
            : box.c1 === selC1
      if (!onBoundary) continue
      const cur = extractCellBorders(getRawCell(g, box.r, box.c)).borders
      const nextB: TableCellBorders = cur != null ? { ...cur } : {}
      nextB[side] = nextVal
      touched.set(k, { box, borders: nextB })
    }
    for (const { box } of Array.from(touched.values())) {
      syncNeighborSide(g, touched, box, side, nextVal, selectedKeys)
    }
    flushTouchedBorders(g, touched)
    props.onChange(g)
    if (rangeSelectMode) exitRangeSelectMode()
  }

  // 大表行级窗口虚拟化（totalRows > 80 且存在真实滚动视口时仅挂载可见行 + pinned 行 + 完整纵向合并区间）
  const vmergeSpans = useMemo<Array<{ startRow: number; endRow: number }>>(() => {
    const out: Array<{ startRow: number; endRow: number }> = []
    for (let r = 0; r < cells.length; r += 1) {
      const row = cells[r]
      for (let c = 0; c < row.length; c += 1) {
        if (row[c]?.vmerge !== 'restart') continue
        let end = r
        while (cells[end + 1]?.[c]?.vmerge === 'continue') end += 1
        if (end > r) out.push({ startRow: r, endRow: end })
      }
    }
    return out
  }, [cells])
  const vmergeSpansRef = useRef(vmergeSpans)
  vmergeSpansRef.current = vmergeSpans

  const canVirtualizeRows = totalRows > UNIFIED_TABLE_VIRTUALIZE_ROW_THRESHOLD
  const [rowViewport, setRowViewport] = useState<{ scrollTop: number; viewportHeight: number } | null>(() => {
    if (props.virtualViewportHeight != null && Number.isFinite(props.virtualViewportHeight) && props.virtualViewportHeight > 0) {
      return { scrollTop: Math.max(0, props.virtualScrollTop ?? 0), viewportHeight: props.virtualViewportHeight }
    }
    if (isTableRealBrowserViewport()) {
      const vpH = Math.max(400, Math.round(window.innerHeight))
      const initR = Math.max(0, Math.min(totalRows - 1, props.initialCell?.r ?? 0))
      if (initR > 0) {
        let estTop = 0
        for (let i = 0; i < initR; i += 1) {
          const initH = props.initialRowHeightsPx?.[i]
          const pt = table.rowHeights?.[i]
          if (pt != null && Number.isFinite(pt) && pt > 0) estTop += Math.round(pt * (96 / 72))
          else if (initH != null && Number.isFinite(initH) && initH > 0) estTop += Math.round(initH)
          else estTop += UNIFIED_TABLE_DEFAULT_ROW_HEIGHT_PX
        }
        return { scrollTop: Math.max(0, Math.round(estTop - vpH * 0.45)), viewportHeight: vpH }
      }
      return { scrollTop: 0, viewportHeight: vpH }
    }
    return null
  })
  const rowViewportRef = useRef(rowViewport)
  rowViewportRef.current = rowViewport
  const rowScrollHostRef = useRef<HTMLElement | null>(null)
  const lastRowWinRef = useRef<UnifiedTableRowWindow | null>(null)
  const liveTableScrollTopRef = useRef<number>(rowViewport?.scrollTop ?? 0)
  const programmaticScrollLockRef = useRef<boolean>(false)
  const effectiveRowViewport = rowScrollHostRef.current == null
    && props.virtualViewportHeight != null
    && Number.isFinite(props.virtualViewportHeight)
    && props.virtualViewportHeight > 0
    ? { scrollTop: Math.max(0, props.virtualScrollTop ?? 0), viewportHeight: props.virtualViewportHeight }
    : rowViewport
  const shouldVirtualizeRows = canVirtualizeRows && effectiveRowViewport != null && effectiveRowViewport.viewportHeight > 0

  const colWidths = useMemo(
    () => (table.colWidths != null && table.colWidths.length >= totalCols ? table.colWidths.slice(0, totalCols) : null),
    [table.colWidths, totalCols],
  )
  const colWidthSum = useMemo(
    () => (colWidths != null ? colWidths.reduce((a, b) => a + Math.max(0.5, b), 0) : 0),
    [colWidths],
  )
  const colWidthPcts = useMemo(() => {
    if (colWidths != null && colWidthSum > 0) {
      return colWidths.map((w) => ((Math.max(0.5, w) / colWidthSum) * 100).toFixed(2) + '%')
    }
    if ((!isFreeLayout || shouldVirtualizeRows) && totalCols > 1) {
      return colWidthsCmToPcts(computeAutoTableColWidthsCm(table.rows, refContentWidthCm, {
        cells,
        colCount: totalCols,
        fontSizePt: effSizePt,
        compact: effStyle === 'borderless',
      }))
    }
    return null
  }, [colWidths, colWidthSum, isFreeLayout, shouldVirtualizeRows, totalCols, table.rows, refContentWidthCm, cells, effSizePt, effStyle])
  const tableWidthPct = computeTableWidthPct(colWidths, refContentWidthCm)
  const hasCustomDims = colWidths != null || (table.rowHeights != null && table.rowHeights.some((x) => x != null && x > 0))

  const rowDataSigs = useMemo(() => {
    const out: string[] = new Array(cells.length)
    const hasFormulas = table.formulas != null && Object.keys(table.formulas).length > 0
    for (let ri = 0; ri < cells.length; ri += 1) {
      const row = cells[ri]
      const rawRow = rawRows[ri]
      const parts: string[] = [String(table.rowHeights?.[ri] ?? '')]
      for (let ci = 0; ci < row.length; ci += 1) {
        const cell = row[ci]
        const rawStr = rawRow?.[ci] ?? ''
        const span = cell.vmerge === 'restart' ? rowSpanOf(ri, ci) : 1
        let item = rawStr + '\u0003' + (cell.merged === true ? '1' : '0') + ':' + (cell.vmerge ?? '') + ':' + String(cell.colspan ?? 1) + ':' + String(span)
        if (hasFormulas) {
          const coord = formatCellCoord(ri, ci)
          const f = table.formulas?.[coord]
          if (f != null) {
            const res = fx.formulaResults[coord]
            item += '\u0004' + f.f + '=' + String(res?.formatted ?? '') + '!' + String(res?.error ?? '')
          }
        }
        parts.push(item)
      }
      out[ri] = parts.join('\u0002')
    }
    return out
  }, [cells, rawRows, table.formulas, fx.formulaResults, table.rowHeights])

  // 持久化实测行高缓存（行卸出视口不清空；仅表结构/列宽变化全清、单行内容变更单行失效）
  const measuredRowHeightsRef = useRef<Map<number, number>>(new Map())
  const [rowMeasureTick, setRowMeasureTick] = useState(0)
  const tableRowHeightsRef = useRef(table.rowHeights)
  tableRowHeightsRef.current = table.rowHeights
  const colWidthSig = (colWidthPcts != null ? colWidthPcts.join(',') : (table.colWidths ?? []).join(','))
    + '|' + String(effSizePt ?? '')
    + '|' + String(refContentWidthCm)
  const rowMeasureMetaRef = useRef<{
    inited: boolean
    tableId: string
    totalRows: number
    totalCols: number
    colWidthSig: string
    initHeightsRef: readonly number[] | null | undefined
    prevRowSigs: readonly string[] | null
  }>({
    inited: false,
    tableId: props.tableId,
    totalRows,
    totalCols,
    colWidthSig,
    initHeightsRef: undefined,
    prevRowSigs: null,
  })
  const seedInitialHeights = (src: readonly number[] | null | undefined, overwrite: boolean): void => {
    if (src == null || src.length === 0) return
    const limit = Math.min(totalRows, src.length)
    for (let ri = 0; ri < limit; ri += 1) {
      const hPx = src[ri]
      if (hPx != null && Number.isFinite(hPx) && hPx > 0) {
        if (overwrite || !measuredRowHeightsRef.current.has(ri)) {
          measuredRowHeightsRef.current.set(ri, Math.round(hPx))
        }
      }
    }
  }
  const meta = rowMeasureMetaRef.current
  if (
    !meta.inited
    || meta.tableId !== props.tableId
    || meta.totalRows !== totalRows
    || meta.totalCols !== totalCols
    || meta.colWidthSig !== colWidthSig
  ) {
    measuredRowHeightsRef.current.clear()
    seedInitialHeights(props.initialRowHeightsPx, true)
    meta.inited = true
    meta.tableId = props.tableId
    meta.totalRows = totalRows
    meta.totalCols = totalCols
    meta.colWidthSig = colWidthSig
    meta.initHeightsRef = props.initialRowHeightsPx
    meta.prevRowSigs = rowDataSigs
  } else {
    if (meta.initHeightsRef !== props.initialRowHeightsPx) {
      seedInitialHeights(props.initialRowHeightsPx, meta.initHeightsRef == null)
      meta.initHeightsRef = props.initialRowHeightsPx
    }
    if (meta.prevRowSigs !== rowDataSigs) {
      const prevSigs = meta.prevRowSigs
      if (prevSigs != null) {
        const limit = Math.min(prevSigs.length, rowDataSigs.length)
        for (let ri = 0; ri < limit; ri += 1) {
          if (prevSigs[ri] !== rowDataSigs[ri]) measuredRowHeightsRef.current.delete(ri)
        }
      }
      meta.prevRowSigs = rowDataSigs
    }
  }

  const estimatedRowHeightsPx = useMemo<number[]>(() => {
    if (!canVirtualizeRows) return []
    return estimateUnifiedTableRowHeightsPx({
      rawRows,
      explicitRowHeightsPt: table.rowHeights,
      colWidthPcts,
      contentWidthCm: refContentWidthCm,
      fontSizePt: effSizePt,
      defaultRowHeightPx: UNIFIED_TABLE_DEFAULT_ROW_HEIGHT_PX,
    })
  }, [canVirtualizeRows, rawRows, table.rowHeights, colWidthPcts, refContentWidthCm, effSizePt])

  const effectiveRowHeightsPx = useMemo<number[]>(() => {
    const out = new Array<number>(totalRows)
    const measured = measuredRowHeightsRef.current
    for (let i = 0; i < totalRows; i += 1) {
      const pt = table.rowHeights?.[i]
      if (pt != null && Number.isFinite(pt) && pt > 0) {
        out[i] = Math.round(pt * (96 / 72))
      } else {
        const mh = measured.get(i)
        out[i] = mh != null && Number.isFinite(mh) && mh > 0
          ? mh
          : (estimatedRowHeightsPx[i] ?? UNIFIED_TABLE_DEFAULT_ROW_HEIGHT_PX)
      }
    }
    return out
  }, [totalRows, table.rowHeights, estimatedRowHeightsPx, rowMeasureTick, props.tableId, props.initialRowHeightsPx])
  const effectiveRowHeightsPxRef = useRef(effectiveRowHeightsPx)
  effectiveRowHeightsPxRef.current = effectiveRowHeightsPx

  const rowElsRef = useRef<Map<number, HTMLTableRowElement>>(new Map())
  const rowElIdxMapRef = useRef<WeakMap<Element, number>>(new WeakMap())
  const rowRoRef = useRef<ResizeObserver | null>(null)
  const rowRefCallbacksRef = useRef<Map<number, (el: HTMLTableRowElement | null) => void>>(new Map())
  const getRowRefCallback = (ri: number): ((el: HTMLTableRowElement | null) => void) => {
    let cb = rowRefCallbacksRef.current.get(ri)
    if (cb == null) {
      cb = (el: HTMLTableRowElement | null) => {
        const prevEl = rowElsRef.current.get(ri)
        if (prevEl != null && prevEl !== el) {
          rowRoRef.current?.unobserve(prevEl)
          rowElsRef.current.delete(ri)
        }
        if (el != null) {
          rowElsRef.current.set(ri, el)
          rowElIdxMapRef.current.set(el, ri)
          rowRoRef.current?.observe(el)
        }
      }
      rowRefCallbacksRef.current.set(ri, cb)
    }
    return cb
  }

  const pinnedRows = useMemo<number[]>(() => {
    if (!shouldVirtualizeRows) return []
    const set = new Set<number>([0])
    const a0 = Math.max(0, anchor.r - 2)
    const a1 = Math.min(totalRows - 1, anchor.r + 2)
    for (let r = a0; r <= a1; r += 1) set.add(r)
    const s0 = Math.max(0, selRangeBox.selR0)
    const s1 = Math.min(totalRows - 1, selRangeBox.selR1)
    for (let r = s0; r <= s1; r += 1) set.add(r)
    return Array.from(set)
  }, [shouldVirtualizeRows, anchor.r, totalRows, selRangeBox.selR0, selRangeBox.selR1])
  const pinnedRowsRef = useRef(pinnedRows)
  pinnedRowsRef.current = pinnedRows

  const rowWindow = useMemo<UnifiedTableRowWindow>(() => {
    if (!shouldVirtualizeRows || effectiveRowViewport == null) {
      return {
        virtualized: false,
        firstVis: 0,
        lastVis: Math.max(0, totalRows - 1),
        renderStart: 0,
        renderEnd: Math.max(0, totalRows - 1),
        totalHeight: 0,
        rowTops: [],
        segments: totalRows > 0 ? [{ kind: 'rows', start: 0, end: totalRows - 1 }] : [],
      }
    }
    return computeUnifiedTableRowWindow({
      totalRows,
      rowHeightsPx: effectiveRowHeightsPx,
      defaultRowHeightPx: UNIFIED_TABLE_DEFAULT_ROW_HEIGHT_PX,
      scrollTop: effectiveRowViewport.scrollTop,
      viewportHeight: effectiveRowViewport.viewportHeight,
      overscanRows: UNIFIED_TABLE_DEFAULT_OVERSCAN_ROWS,
      pinnedRows,
      vmergeSpans,
    })
  }, [shouldVirtualizeRows, effectiveRowViewport, totalRows, effectiveRowHeightsPx, pinnedRows, vmergeSpans])
  lastRowWinRef.current = rowWindow

  useEffect(() => {
    if (!canVirtualizeRows) {
      rowScrollHostRef.current = null
      setRowViewport((prev) => (prev == null ? prev : null))
      return
    }
    const host = findTableScrollHost(tableRef.current, wrapRef.current, props.mode)
    if (host == null) {
      rowScrollHostRef.current = null
      if (props.virtualViewportHeight != null && Number.isFinite(props.virtualViewportHeight) && props.virtualViewportHeight > 0) {
        const next = { scrollTop: Math.max(0, props.virtualScrollTop ?? 0), viewportHeight: props.virtualViewportHeight }
        liveTableScrollTopRef.current = next.scrollTop
        setRowViewport((prev) => (prev != null && prev.scrollTop === next.scrollTop && prev.viewportHeight === next.viewportHeight ? prev : next))
      } else {
        setRowViewport((prev) => (prev == null ? prev : null))
      }
      return
    }
    rowScrollHostRef.current = host
    const readTableViewport = (): { scrollTop: number; viewportHeight: number } => {
      const tblEl = tableRef.current
      const vpH = Math.max(120, Math.round(host.clientHeight || 0))
      if (tblEl != null && typeof tblEl.getBoundingClientRect === 'function' && typeof host.getBoundingClientRect === 'function') {
        const hRect = host.getBoundingClientRect()
        const tRect = tblEl.getBoundingClientRect()
        return { scrollTop: Math.max(0, Math.round(hRect.top - tRect.top)), viewportHeight: vpH }
      }
      return { scrollTop: Math.max(0, Math.round(host.scrollTop || 0)), viewportHeight: vpH }
    }
    const initialVp = readTableViewport()
    liveTableScrollTopRef.current = initialVp.scrollTop
    const curMountVp = rowViewportRef.current
    const curMountWin = lastRowWinRef.current
    const initWin = computeUnifiedTableRowWindow({
      totalRows,
      rowHeightsPx: effectiveRowHeightsPxRef.current,
      defaultRowHeightPx: UNIFIED_TABLE_DEFAULT_ROW_HEIGHT_PX,
      scrollTop: initialVp.scrollTop,
      viewportHeight: initialVp.viewportHeight,
      overscanRows: UNIFIED_TABLE_DEFAULT_OVERSCAN_ROWS,
      pinnedRows: pinnedRowsRef.current,
      vmergeSpans: vmergeSpansRef.current,
    })
    const alreadySafeOnMount = curMountVp != null
      && curMountWin != null
      && curMountWin.virtualized
      && initWin.virtualized
      && (curMountWin.renderStart === 0 || initWin.firstVis >= curMountWin.renderStart + 4)
      && (curMountWin.renderEnd === totalRows - 1 || initWin.lastVis <= curMountWin.renderEnd - 4)
      && Math.abs(initialVp.viewportHeight - curMountVp.viewportHeight) < 20
    if (!alreadySafeOnMount) {
      setRowViewport((prev) => (
        prev != null && prev.scrollTop === initialVp.scrollTop && prev.viewportHeight === initialVp.viewportHeight
          ? prev
          : initialVp
      ))
    }
    let rafId = 0
    const flush = (): void => {
      rafId = 0
      if (programmaticScrollLockRef.current) return
      const next = readTableViewport()
      liveTableScrollTopRef.current = next.scrollTop
      const prevVp = rowViewportRef.current
      const prevWin = lastRowWinRef.current
      const nextWin = computeUnifiedTableRowWindow({
        totalRows,
        rowHeightsPx: effectiveRowHeightsPxRef.current,
        defaultRowHeightPx: UNIFIED_TABLE_DEFAULT_ROW_HEIGHT_PX,
        scrollTop: next.scrollTop,
        viewportHeight: next.viewportHeight,
        overscanRows: UNIFIED_TABLE_DEFAULT_OVERSCAN_ROWS,
        pinnedRows: pinnedRowsRef.current,
        vmergeSpans: vmergeSpansRef.current,
      })
      // 窗口滞回死区：目标可视行仍安全落在已挂载窗口内且距非边界端保留 >= 4 行缓冲时跳过重切
      const safeInsidePrev = prevVp != null
        && prevWin != null
        && prevWin.virtualized
        && nextWin.virtualized
        && (prevWin.renderStart === 0 || nextWin.firstVis >= prevWin.renderStart + 4)
        && (prevWin.renderEnd === totalRows - 1 || nextWin.lastVis <= prevWin.renderEnd - 4)
        && Math.abs(next.viewportHeight - prevVp.viewportHeight) < 20
      if (safeInsidePrev) return
      if (
        prevVp == null
        || prevWin == null
        || !prevWin.virtualized
        || prevWin.renderStart !== nextWin.renderStart
        || prevWin.renderEnd !== nextWin.renderEnd
        || prevWin.segments.length !== nextWin.segments.length
        || Math.abs(next.viewportHeight - prevVp.viewportHeight) >= 20
      ) {
        setRowViewport(next)
      }
    }
    const onScroll = (): void => {
      if (programmaticScrollLockRef.current) return
      if (rafId !== 0) return
      if (typeof requestAnimationFrame === 'function') {
        rafId = requestAnimationFrame(flush)
      } else {
        flush()
      }
    }
    host.addEventListener('scroll', onScroll, { passive: true })
    let ro: ResizeObserver | null = null
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(() => onScroll())
      ro.observe(host)
    }
    return () => {
      if (rafId !== 0 && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId)
      host.removeEventListener('scroll', onScroll)
      ro?.disconnect()
    }
  }, [canVirtualizeRows, props.tableId, props.mode, totalRows, props.virtualViewportHeight, props.virtualScrollTop])

  useEffect(() => {
    if (!shouldVirtualizeRows || typeof ResizeObserver === 'undefined') {
      rowRoRef.current?.disconnect()
      rowRoRef.current = null
      return
    }
    let tickRaf = 0
    let lockRaf = 0
    let pendingDeltaAbove = 0
    const ro = new ResizeObserver((entries) => {
      let changed = false
      let deltaAbove = 0
      const curTableScrollTop = liveTableScrollTopRef.current
      const curRowTops = lastRowWinRef.current?.rowTops
      const curEffHeights = effectiveRowHeightsPxRef.current
      const explicitRowHeights = tableRowHeightsRef.current
      for (let i = 0; i < entries.length; i += 1) {
        const entry = entries[i]
        let ri = rowElIdxMapRef.current.get(entry.target)
        if (ri == null) {
          const rawAttr = (entry.target as HTMLElement | null)?.getAttribute?.('data-tbl-row-idx')
          if (rawAttr != null && rawAttr !== '') ri = Number(rawAttr)
        }
        if (ri == null || !Number.isInteger(ri) || ri < 0 || ri >= curEffHeights.length) continue
        const explicitPt = explicitRowHeights?.[ri]
        if (explicitPt != null && Number.isFinite(explicitPt) && explicitPt > 0) continue
        const rawH = entry.borderBoxSize?.[0]?.blockSize ?? entry.contentRect?.height ?? 0
        const nextH = Math.round(rawH)
        if (nextH <= 0) continue
        const prevH = curEffHeights[ri] ?? UNIFIED_TABLE_DEFAULT_ROW_HEIGHT_PX
        if (Math.abs(nextH - prevH) >= 2) {
          measuredRowHeightsRef.current.set(ri, nextH)
          changed = true
          if (curRowTops != null && ri < curRowTops.length && curRowTops[ri] + prevH <= curTableScrollTop) {
            deltaAbove += nextH - prevH
          }
        }
      }
      if (!changed) return
      if (deltaAbove !== 0 && rowScrollHostRef.current != null) {
        const host = rowScrollHostRef.current
        programmaticScrollLockRef.current = true
        host.scrollTop = Math.max(0, host.scrollTop + deltaAbove)
        liveTableScrollTopRef.current = Math.max(0, liveTableScrollTopRef.current + deltaAbove)
        if (rowViewportRef.current != null) {
          rowViewportRef.current = {
            ...rowViewportRef.current,
            scrollTop: Math.max(0, rowViewportRef.current.scrollTop + deltaAbove),
          }
        }
        pendingDeltaAbove += deltaAbove
        if (lockRaf === 0) {
          if (typeof requestAnimationFrame === 'function') {
            lockRaf = requestAnimationFrame(() => {
              lockRaf = 0
              programmaticScrollLockRef.current = false
            })
          } else {
            programmaticScrollLockRef.current = false
          }
        }
      }
      if (tickRaf === 0) {
        const commitMeasure = (): void => {
          tickRaf = 0
          const d = pendingDeltaAbove
          pendingDeltaAbove = 0
          if (d !== 0) {
            setRowViewport((prev) => (prev != null ? { ...prev, scrollTop: Math.max(0, prev.scrollTop + d) } : prev))
          }
          setRowMeasureTick((v) => v + 1)
        }
        if (typeof requestAnimationFrame === 'function') {
          tickRaf = requestAnimationFrame(commitMeasure)
        } else {
          commitMeasure()
        }
      }
    })
    rowRoRef.current = ro
    for (const [ri, el] of rowElsRef.current.entries()) {
      rowElIdxMapRef.current.set(el, ri)
      ro.observe(el)
    }
    return () => {
      if (tickRaf !== 0 && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(tickRaf)
      if (lockRaf !== 0 && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(lockRaf)
      programmaticScrollLockRef.current = false
      ro.disconnect()
      if (rowRoRef.current === ro) rowRoRef.current = null
    }
  }, [shouldVirtualizeRows, props.tableId])

  const startTableResize = (kind: 'table-se' | 'table-e' | 'table-s', e: PointerEvent): void => {
    e.preventDefault()
    e.stopPropagation()
    try { (e.currentTarget as HTMLElement | null)?.setPointerCapture?.(e.pointerId) } catch { /* ignore */ }
    const tblEl = tableRef.current
    const wrapEl = wrapRef.current
    const domScale = getDomScale()
    const origTablePxW = Math.max(
      80,
      tblEl != null && tblEl.offsetWidth > 0
        ? tblEl.offsetWidth
        : ((tblEl?.getBoundingClientRect().width ?? 560) / domScale),
    )
    const wrapStyle = typeof window !== 'undefined' && wrapEl != null ? window.getComputedStyle(wrapEl) : null
    const padX = wrapStyle != null
      ? (parseFloat(wrapStyle.paddingLeft || '0') || 0) + (parseFloat(wrapStyle.paddingRight || '0') || 0)
      : 0
    const containerPxW = Math.max(origTablePxW, (wrapEl?.clientWidth ?? origTablePxW) - padX)
    const pxPerCm = Math.max(12, containerPxW / refContentWidthCm)

    // 基线列宽（cm）：已有 colWidths 直接沿用（超版心先归一至版心）；未设时从 DOM 渲染列宽按比例折算，杜绝突跳
    let baseWidths: number[]
    let origTotalCm: number
    if (colWidths != null && colWidthSum > 0) {
      if (colWidthSum > refContentWidthCm) {
        baseWidths = scaleTableColWidths(colWidths, refContentWidthCm, 0.8)
        origTotalCm = refContentWidthCm
      } else {
        baseWidths = [...colWidths]
        origTotalCm = colWidthSum
      }
    } else {
      const domColPx = new Array<number>(totalCols).fill(0)
      if (tblEl != null) {
        const cellEls = tblEl.querySelectorAll('th[data-tbl-c], td[data-tbl-c]')
        cellEls.forEach((node) => {
          const td = node as HTMLTableCellElement
          if (td.colSpan !== 1) return
          const ci = Number(td.getAttribute('data-tbl-c'))
          if (Number.isInteger(ci) && ci >= 0 && ci < totalCols && domColPx[ci] <= 0) {
            const w = td.offsetWidth > 0 ? td.offsetWidth : (td.getBoundingClientRect().width / domScale)
            if (w > 0) domColPx[ci] = w
          }
        })
      }
      const fallbackPx = origTablePxW / totalCols
      const safePx = domColPx.map((w) => (w > 0 ? w : fallbackPx))
      origTotalCm = Math.max(4.5, Math.min(refContentWidthCm, origTablePxW / pxPerCm))
      baseWidths = scaleTableColWidths(safePx, origTotalCm, 0.8)
    }

    // 基线行高（pt）：优先按 data-tbl-row-idx 匹配已挂载行，离屏虚拟化行回退已存行高或默认 24pt
    const mountedTrByIdx = new Map<number, HTMLElement>()
    if (tblEl != null) {
      const trNodes = tblEl.querySelectorAll('tbody > tr[data-tbl-row-idx]')
      trNodes.forEach((node) => {
        const idx = Number((node as HTMLElement).getAttribute('data-tbl-row-idx'))
        if (Number.isInteger(idx)) mountedTrByIdx.set(idx, node as HTMLElement)
      })
    }
    const baseRowPts: number[] = Array.from({ length: totalRows }, (_, ri) => {
      const tr = mountedTrByIdx.get(ri)
      const existing = table.rowHeights?.[ri]
      if (tr == null) return existing != null && existing > 0 ? existing : 24
      const cssH = tr.offsetHeight > 0
        ? tr.offsetHeight
        : ((tr.getBoundingClientRect().height || 28) / domScale)
      const domPt = Math.max(14, Math.round(cssH * 0.75 * 10) / 10)
      return existing != null && existing > 0 ? Math.max(existing, domPt) : domPt
    })
    const origTotalPt = baseRowPts.reduce((a, b) => a + b, 0)

    resizeDragRef.current = {
      kind,
      startX: e.clientX,
      startY: e.clientY,
      domScale,
      origTablePxW,
      containerPxW,
      pxPerCm,
      origTotalCm,
      baseWidths,
      origTotalPt,
      baseRowPts,
      pointerId: e.pointerId,
    }
    setResizeTip('宽 ' + origTotalCm.toFixed(1) + 'cm × 高 ' + (origTotalPt / PT_PER_CM).toFixed(1) + 'cm')
  }

  const selRowIndices = Array.from(
    { length: Math.max(1, selRangeBox.selR1 - selRangeBox.selR0 + 1) },
    (_, i) => selRangeBox.selR0 + i,
  )
  const selColIndices = Array.from(
    { length: Math.max(1, selRangeBox.selC1 - selRangeBox.selC0 + 1) },
    (_, i) => selRangeBox.selC0 + i,
  )

  const measureDomRowPts = (): number[] => {
    const tblEl = tableRef.current
    const domScale = getDomScale()
    const mountedTrByIdx = new Map<number, HTMLElement>()
    if (tblEl != null) {
      const trNodes = tblEl.querySelectorAll('tbody > tr[data-tbl-row-idx]')
      trNodes.forEach((node) => {
        const idx = Number((node as HTMLElement).getAttribute('data-tbl-row-idx'))
        if (Number.isInteger(idx)) mountedTrByIdx.set(idx, node as HTMLElement)
      })
    }
    return Array.from({ length: totalRows }, (_, ri) => {
      const tr = mountedTrByIdx.get(ri)
      if (tr == null) {
        const existing = table.rowHeights?.[ri]
        return existing != null && existing > 0 ? Math.round(existing * 10) / 10 : 24
      }
      const cssH = tr.offsetHeight > 0
        ? tr.offsetHeight
        : ((tr.getBoundingClientRect().height || 32) / domScale)
      return Math.round(Math.max(18, Math.min(360, cssH * 0.75)) * 10) / 10
    })
  }

  // 仅在用户实际展开「宽高 ▾」下拉菜单时按需同步当前选区行高/列宽，彻底消除每次点击换行的强制同步重排与二次渲染
  const syncDimensionInputsFromSelection = (): void => {
    const firstR = selRangeBox.selR0
    const storedRow = table.rowHeights?.[firstR]
    if (storedRow != null && Number.isFinite(storedRow) && storedRow > 0) {
      setRowHeightInput(String(Math.round(storedRow * 10) / 10))
    } else {
      const tblEl = tableRef.current
      const tr = (tblEl?.querySelector?.('tbody > tr[data-tbl-row-idx="' + String(firstR) + '"]')
        ?? tblEl?.querySelectorAll?.('tbody > tr')?.[firstR]) as HTMLElement | null | undefined
      if (tr != null) {
        const domScale = getDomScale()
        const cssH = tr.offsetHeight > 0
          ? tr.offsetHeight
          : ((tr.getBoundingClientRect().height || 32) / domScale)
        const pt = Math.round(Math.max(18, Math.min(360, cssH * 0.75)) * 10) / 10
        setRowHeightInput(String(pt))
      } else {
        setRowHeightInput('24')
      }
    }
    const firstC = selRangeBox.selC0
    const curColCm = colWidths != null && colWidths[firstC] > 0
      ? colWidths[firstC]
      : Math.round((refContentWidthCm / Math.max(1, totalCols)) * 100) / 100
    setColWidthInput(curColCm.toFixed(2))
  }

  const applySelectedRowsHeight = (): void => {
    const v = Number(rowHeightInput)
    if (!Number.isFinite(v) || v <= 0) return
    const nextH = setTableRowsHeight(table.rowHeights, totalRows, selRowIndices, v)
    props.onChange({ ...table, rowHeights: nextH })
  }

  const applyEqualizeSelectedRows = (): void => {
    const nextH = equalizeTableRowsHeight(table.rowHeights, totalRows, selRowIndices, measureDomRowPts())
    props.onChange({ ...table, rowHeights: nextH })
  }

  const applySelectedColsWidth = (): void => {
    const v = Number(colWidthInput)
    if (!Number.isFinite(v) || v <= 0) return
    const nextW = setTableColsWidth(colWidths ?? undefined, totalCols, selColIndices, v, refContentWidthCm)
    props.onChange({ ...table, colWidths: nextW })
  }

  const applyDistributeSelectedCols = (): void => {
    const nextW = distributeTableColsWidth(colWidths ?? undefined, totalCols, selColIndices, refContentWidthCm)
    props.onChange({ ...table, colWidths: nextW })
  }

  const renderDimensionsDropdown = (keyPrefix: string): unknown => {
    const multiRow = selRowIndices.length > 1
    const multiCol = selColIndices.length > 1
    const stopOnly = (e: { stopPropagation(): void }): void => { e.stopPropagation() }
    return h(ToolbarDropdown, {
      key: keyPrefix + '-dims',
      label: '宽高 ▾',
      title: '统一调整所选行高/列宽、均分布列或重置宽高',
      btnClassName: btnCls,
      alignRight: true,
      onOpenChange: (open: boolean) => {
        if (open) syncDimensionInputsFromSelection()
      },
    },
      h('div', {
        style: { minWidth: '216px', padding: '4px 6px', display: 'flex', flexDirection: 'column', gap: '8px' },
        onMouseDown: stopOnly,
        onClick: stopOnly,
      },
        // 行高区
        h('div', { style: { display: 'flex', flexDirection: 'column', gap: '4px' } },
          h('div', { style: { fontSize: '11px', color: 'var(--sw-ink2, #475569)', fontWeight: 600 } },
            multiRow ? ('统一所选 ' + String(selRowIndices.length) + ' 行行高 (pt)') : '当前行高 (pt)',
          ),
          h('div', { style: { display: 'flex', alignItems: 'center', gap: '4px' } },
            h('input', {
              type: 'number',
              step: 1,
              min: 18,
              max: 360,
              value: rowHeightInput,
              'aria-label': multiRow ? '统一所选行高 (pt)' : '当前行高 (pt)',
              style: { width: '92px', height: '24px', padding: '0 6px', fontSize: '12px', border: '1px solid var(--sw-modal-bd, #cbd5e1)', borderRadius: '4px', boxSizing: 'border-box' },
              onMouseDown: stopOnly,
              onClick: stopOnly,
              onChange: (e: { target: { value: string } }) => setRowHeightInput(e.target.value),
              onKeyDown: (e: { key: string; preventDefault(): void; stopPropagation(): void }) => {
                e.stopPropagation()
                if (e.key === 'Enter') {
                  e.preventDefault()
                  applySelectedRowsHeight()
                }
              },
            }),
            h('button', {
              type: 'button',
              className: btnCls,
              style: { width: 'auto', flex: 'none', justifyContent: 'center', padding: '0 8px' },
              onMouseDown: (e: { preventDefault(): void; stopPropagation(): void }) => { e.preventDefault(); e.stopPropagation() },
              onClick: (e: { stopPropagation(): void }) => { e.stopPropagation(); applySelectedRowsHeight() },
            }, '应用'),
          ),
          multiRow
            ? h('button', {
              type: 'button',
              className: btnCls,
              onMouseDown: (e: { preventDefault(): void; stopPropagation(): void }) => { e.preventDefault(); e.stopPropagation() },
              onClick: (e: { stopPropagation(): void }) => { e.stopPropagation(); applyEqualizeSelectedRows() },
            }, '平均分布所选行高')
            : null,
        ),
        h('div', { style: { height: '1px', background: 'var(--sw-hairline, #e2e8f0)' } }),
        // 列宽区
        h('div', { style: { display: 'flex', flexDirection: 'column', gap: '4px' } },
          h('div', { style: { fontSize: '11px', color: 'var(--sw-ink2, #475569)', fontWeight: 600 } },
            multiCol ? ('统一所选 ' + String(selColIndices.length) + ' 列列宽 (cm)') : '当前列宽 (cm)',
          ),
          h('div', { style: { display: 'flex', alignItems: 'center', gap: '4px' } },
            h('input', {
              type: 'number',
              step: 0.1,
              min: 1.2,
              max: 20,
              value: colWidthInput,
              'aria-label': multiCol ? '统一所选列宽 (cm)' : '当前列宽 (cm)',
              style: { width: '92px', height: '24px', padding: '0 6px', fontSize: '12px', border: '1px solid var(--sw-modal-bd, #cbd5e1)', borderRadius: '4px', boxSizing: 'border-box' },
              onMouseDown: stopOnly,
              onClick: stopOnly,
              onChange: (e: { target: { value: string } }) => setColWidthInput(e.target.value),
              onKeyDown: (e: { key: string; preventDefault(): void; stopPropagation(): void }) => {
                e.stopPropagation()
                if (e.key === 'Enter') {
                  e.preventDefault()
                  applySelectedColsWidth()
                }
              },
            }),
            h('button', {
              type: 'button',
              className: btnCls,
              style: { width: 'auto', flex: 'none', justifyContent: 'center', padding: '0 8px' },
              onMouseDown: (e: { preventDefault(): void; stopPropagation(): void }) => { e.preventDefault(); e.stopPropagation() },
              onClick: (e: { stopPropagation(): void }) => { e.stopPropagation(); applySelectedColsWidth() },
            }, '应用'),
          ),
          multiCol
            ? h('button', {
              type: 'button',
              className: btnCls,
              onMouseDown: (e: { preventDefault(): void; stopPropagation(): void }) => { e.preventDefault(); e.stopPropagation() },
              onClick: (e: { stopPropagation(): void }) => { e.stopPropagation(); applyDistributeSelectedCols() },
            }, '平均分布所选列宽')
            : null,
        ),
      ),
      h('div', { style: { height: '1px', background: 'var(--sw-hairline, #e2e8f0)', margin: '3px 0' } }),
      h('button', {
        type: 'button',
        className: btnCls,
        disabled: !hasCustomDims,
        title: '重置所有列宽与行高为自动分配',
        onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(),
        onClick: resetDimensions,
      }, '重置全部宽高'),
    )
  }

  const explicitMdAlign = (a: MdTableAlign | undefined): TableCellAlign | undefined =>
    a === 'left' || a === 'center' || a === 'right' ? a : undefined
  const curCellAlign: TableCellAlign | 'both' | 'justify' = cells[anchor.r]?.[anchor.c]?.align
    ?? props.colAligns?.[anchor.c]
    ?? explicitMdAlign(table.aligns[anchor.c])
    ?? (anchor.r === 0 ? format?.table.headerAlign : format?.table.align)
    ?? 'left'
  const curCellVAlign: TableCellVAlign = cells[anchor.r]?.[anchor.c]?.vAlign ?? 'center'
  const rawCellShading = cells[anchor.r]?.[anchor.c]?.shading ?? ''
  const curCellShading = rawCellShading === 'none' ? '' : rawCellShading
  const isModal = props.mode === 'modal'
  const usePortalBar = props.toolbarPortalTarget != null
  const btnCls = 'sw-be-btn'
  const sepCls = 'sw-be-sep'
  // 接入外部功能区（UnifiedDocRibbon）时渲染为单行 .sw-ribbon-bar；否则回落吸顶条或弹窗内嵌条
  const toolbarCls = usePortalBar
    ? 'sw-ribbon-bar sw-utbl-ribbon'
    : (isModal ? 'sw-tbl-bar' : (props.barCls ?? 'sw-be-tbl-sticky'))

  const curStyleVal = table.tableStyle ?? ''
  const ancOwner = ownerOf(anchor.r, anchor.c)
  const curCellFont = cells[ancOwner?.r ?? anchor.r]?.[ancOwner?.c ?? anchor.c]?.font ?? ''
  const hasCustomFontOpt = curCellFont !== '' && !TABLE_FONT_OPTIONS.some((o) => o.value === curCellFont)
  const curCellFontSize = cells[anchor.r]?.[anchor.c]?.fontSize
  const isAllSelected = isFullTableSelection(anchor, extent, totalRows, totalCols)

  const extractCleanCellBody = (raw: string): string => {
    const { text: s1 } = extractCellShading(raw)
    const { text: s2 } = extractCellVAlign(s1)
    const { text: s3 } = extractCellAlign(s2)
    const { text: s3b } = extractCellFont(s3)
    const { text: s4 } = extractCellFontSize(s3b)
    const { text: clean } = extractCellBorders(s4)
    return clean.replace(/[【〖](?:不合并|合并列)[】〗]/g, '').trim()
  }

  const hasNonEmptySelectionInside = (el: HTMLElement | null): boolean => {
    if (el == null || typeof window === 'undefined') return false
    const sel = window.getSelection()
    if (sel == null || sel.rangeCount === 0 || sel.isCollapsed) return false
    const range = sel.getRangeAt(0)
    return el.contains(range.startContainer) && el.contains(range.endContainer) && range.toString().length > 0
  }

  const execSingleCellFmt = (cmd: 'bold' | 'italic' | 'underline' | 'strikeThrough'): void => {
    const o = ownerOf(anchor.r, anchor.c)
    const tr = o?.r ?? anchor.r
    const tc = o?.c ?? anchor.c
    const el = cellRefs.current.get(cellKey(tr, tc)) ?? null
    if (el != null && hasNonEmptySelectionInside(el)) {
      if (typeof document !== 'undefined' && document.activeElement !== el) el.focus({ preventScroll: true })
      try { document.execCommand(cmd, false) } catch { /* ignore */ }
      updateCellText(tr, tc, domToInlineMd(el))
      refreshFmt()
      return
    }
    const [prefix, suffix] = cmd === 'bold'
      ? ['**', '**']
      : cmd === 'italic'
        ? ['*', '*']
        : cmd === 'underline'
          ? ['<u>', '</u>']
          : ['~~', '~~']
    const g = cloneGrid()
    const prevRaw = getRawCell(g, tr, tc)
    if (isMergeUpCell(prevRaw) || isMergeLeftCell(prevRaw)) return
    const liveBody = (el != null && typeof document !== 'undefined' && document.activeElement === el)
      ? domToInlineMd(el)
      : extractCleanCellBody(prevRaw)
    if (liveBody.trim() === '') {
      if (el != null) {
        if (typeof document !== 'undefined' && document.activeElement !== el) el.focus({ preventScroll: true })
        try { document.execCommand(cmd, false) } catch { /* ignore */ }
        refreshFmt()
      }
      return
    }
    const nextBody = toggleTextareaWrap(liveBody, 0, liveBody.length, prefix, suffix).value
    const nextRaw = rebuildRawWithMeta(prevRaw, nextBody.replace(/\r?\n/g, '<br>'), tr === 0)
    if (nextRaw !== prevRaw) {
      setRawCell(g, tr, tc, nextRaw)
      if (g.formulas != null && Object.keys(g.formulas).length > 0) {
        const recalc = recalculateTableGrid([g.headers, ...g.rows], g.formulas)
        g.headers = recalc.rows[0] ?? g.headers
        g.rows = recalc.rows.slice(1)
      }
      props.onChange(g)
    }
    refreshFmt()
  }

  const execCellFmt = (cmd: 'bold' | 'italic' | 'underline' | 'strikeThrough'): void => {
    if (!isMultiCellSelected) {
      execSingleCellFmt(cmd)
      return
    }
    const [prefix, suffix] = cmd === 'bold'
      ? ['**', '**']
      : cmd === 'italic'
        ? ['*', '*']
        : cmd === 'underline'
          ? ['<u>', '</u>']
          : ['~~', '~~']
    const g = cloneGrid()
    const targets: Array<{ r: number; c: number; prevRaw: string; body: string; wrapped: boolean }> = []
    for (let r = selRangeBox.selR0; r <= selRangeBox.selR1; r += 1) {
      for (let c = selRangeBox.selC0; c <= selRangeBox.selC1; c += 1) {
        const prevRaw = getRawCell(g, r, c)
        if (isMergeUpCell(prevRaw) || isMergeLeftCell(prevRaw)) continue
        const body = extractCleanCellBody(prevRaw)
        if (body === '') continue
        const toggled = toggleTextareaWrap(body, 0, body.length, prefix, suffix)
        targets.push({ r, c, prevRaw, body, wrapped: toggled.value.length < body.length })
      }
    }
    if (targets.length === 0) return
    const shouldUnwrapAll = targets.every((t) => t.wrapped)
    let changed = false
    for (const t of targets) {
      if (shouldUnwrapAll && !t.wrapped) continue
      if (!shouldUnwrapAll && t.wrapped) continue
      const nextBody = toggleTextareaWrap(t.body, 0, t.body.length, prefix, suffix).value
      const nextRaw = rebuildRawWithMeta(t.prevRaw, nextBody, t.r === 0)
      if (nextRaw !== t.prevRaw) {
        setRawCell(g, t.r, t.c, nextRaw)
        changed = true
      }
    }
    if (changed) props.onChange(g)
  }

  const clearSelectedCellFormatting = (): void => {
    if (!isMultiCellSelected) {
      const o = ownerOf(anchor.r, anchor.c)
      const tr = o?.r ?? anchor.r
      const tc = o?.c ?? anchor.c
      const el = cellRefs.current.get(cellKey(tr, tc)) ?? null
      if (el != null && hasNonEmptySelectionInside(el)) {
        if (typeof document !== 'undefined' && document.activeElement !== el) el.focus({ preventScroll: true })
        try { document.execCommand('removeFormat', false) } catch { /* ignore */ }
        updateCellText(tr, tc, domToInlineMd(el))
        refreshFmt()
        return
      }
      const g = cloneGrid()
      const prevRaw = getRawCell(g, tr, tc)
      if (isMergeUpCell(prevRaw) || isMergeLeftCell(prevRaw)) return
      const liveBody = (el != null && typeof document !== 'undefined' && document.activeElement === el)
        ? domToInlineMd(el)
        : extractCleanCellBody(prevRaw)
      const cleaned = stripInlineMarkdownFormatting(liveBody)
      const nextRaw = rebuildRawWithMeta(prevRaw, cleaned.replace(/\r?\n/g, '<br>'), tr === 0)
      if (nextRaw !== prevRaw) {
        setRawCell(g, tr, tc, nextRaw)
        if (g.formulas != null && Object.keys(g.formulas).length > 0) {
          const recalc = recalculateTableGrid([g.headers, ...g.rows], g.formulas)
          g.headers = recalc.rows[0] ?? g.headers
          g.rows = recalc.rows.slice(1)
        }
        props.onChange(g)
      }
      refreshFmt()
      return
    }
    const g = cloneGrid()
    let changed = false
    for (let r = selRangeBox.selR0; r <= selRangeBox.selR1; r += 1) {
      for (let c = selRangeBox.selC0; c <= selRangeBox.selC1; c += 1) {
        const prevRaw = getRawCell(g, r, c)
        if (isMergeUpCell(prevRaw) || isMergeLeftCell(prevRaw)) continue
        const body = extractCleanCellBody(prevRaw)
        const cleaned = stripInlineMarkdownFormatting(body)
        if (cleaned !== body) {
          const nextRaw = rebuildRawWithMeta(prevRaw, cleaned, r === 0)
          if (nextRaw !== prevRaw) {
            setRawCell(g, r, c, nextRaw)
            changed = true
          }
        }
      }
    }
    if (changed) props.onChange(g)
  }

  const clearSelectedRangeCells = (): void => {
    const { selR0, selR1, selC0, selC1 } = getSelectionBoxes()
    const cleared = clearTableRangeCells(table, selR0, selR1, selC0, selC1)
    if (!cleared.changed) return
    fx.clearFormulaDraft()
    const nextTable = cleared.table
    if (nextTable.formulas != null && Object.keys(nextTable.formulas).length > 0) {
      const recalc = recalculateTableGrid([nextTable.headers, ...nextTable.rows], nextTable.formulas)
      nextTable.headers = recalc.rows[0] ?? nextTable.headers
      nextTable.rows = recalc.rows.slice(1)
    }
    props.onChange(nextTable)
  }

  const stepSelectedFontSize = (delta: 1 | -1): void => {
    const basePt = curCellFontSize ?? effSizePt ?? 10.5
    const nextPt = stepFontSizePt(basePt, delta)
    setSelectedFontSize(String(nextPt))
  }

  const flushPendingCellFormulaDraft = (): void => {
    const pending = fx.getPendingFormulaDraft()
    if (pending != null) {
      const parts = pending.key.split(':')
      const pr = Number(parts[0])
      const pc = Number(parts[1])
      if (Number.isInteger(pr) && Number.isInteger(pc) && pr >= 0 && pr < totalRows && pc >= 0 && pc < totalCols) {
        fx.commitCellInput(pr, pc, pending.text)
      } else {
        fx.clearFormulaDraft()
      }
    }
  }

  const focusTableContainerAndClearTextSel = (): void => {
    if (typeof window !== 'undefined') {
      try { window.getSelection()?.removeAllRanges() } catch { /* ignore */ }
    }
    containerRef.current?.focus({ preventScroll: true })
  }

  const selectAllCells = (): void => {
    focusTableContainerAndClearTextSel()
    flushPendingCellFormulaDraft()
    if (rangeSelectMode) exitRangeSelectMode()
    const sel = buildFullTableSelection(totalRows, totalCols)
    anchorRef.current = sel.anchor
    extentRef.current = sel.extent
    setAnchor(sel.anchor)
    setExtent(sel.extent)
  }

  const selectEntireCol = (ci: number, shiftKey: boolean): void => {
    focusTableContainerAndClearTextSel()
    flushPendingCellFormulaDraft()
    if (rangeSelectMode) exitRangeSelectMode()
    const sel = buildColSelection(ci, totalRows, totalCols, shiftKey ? anchorRef.current.c : undefined)
    anchorRef.current = sel.anchor
    extentRef.current = sel.extent
    setAnchor(sel.anchor)
    setExtent(sel.extent)
  }

  const selectEntireRow = (ri: number, shiftKey: boolean): void => {
    focusTableContainerAndClearTextSel()
    flushPendingCellFormulaDraft()
    if (rangeSelectMode) exitRangeSelectMode()
    const sel = buildRowSelection(ri, totalRows, totalCols, shiftKey ? anchorRef.current.r : undefined)
    anchorRef.current = sel.anchor
    extentRef.current = sel.extent
    setAnchor(sel.anchor)
    setExtent(sel.extent)
  }

  const checkTableCaptureGuard = (targetEl: HTMLElement | null, composing: boolean): boolean => {
    const rootEl = containerRef.current
    if (rootEl == null || !rootEl.isConnected || typeof document === 'undefined') return false
    const inImOverlay = targetEl != null && typeof targetEl.closest === 'function'
      && targetEl.closest('.sw-im-modal, .sw-im-portal, .sw-im-libpop, .sw-im-imgbox') != null
    const inFormulaInput = targetEl != null && typeof targetEl.closest === 'function'
      && targetEl.closest('.sw-tbl-fx-input') != null
    const inlineSuspendedByTableModal = props.mode === 'inline'
      && document.querySelector('.sw-utbl-modal-inner') != null
    let inOtherModal = document.querySelector('.sw-tbl-xlsx-mask, .sw-be-ctx, .sw-ap-polish') != null
    if (!inOtherModal) {
      const ownDialog = rootEl.closest('[role="dialog"]')
      if (targetEl != null && typeof targetEl.closest === 'function') {
        const targetDialog = targetEl.closest('[role="dialog"]')
        if (targetDialog != null && targetDialog !== ownDialog && !rootEl.contains(targetDialog)) {
          inOtherModal = true
        }
      }
      if (!inOtherModal) {
        const dialogs = document.querySelectorAll('[role="dialog"]')
        for (let i = 0; i < dialogs.length; i += 1) {
          const dlg = dialogs[i]
          if (dlg === ownDialog || dlg.contains(rootEl) || rootEl.contains(dlg)) continue
          if (dlg.classList.contains('sw-im-modal') || dlg.closest('.sw-im-modal') != null) continue
          if (ownDialog == null || (ownDialog.compareDocumentPosition(dlg) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0) {
            inOtherModal = true
            break
          }
        }
      }
    }
    return shouldCaptureEditorShortcut({
      targetTag: targetEl?.tagName,
      inImOverlay,
      inFormulaInput,
      inOtherModal,
      inlineSuspendedByTableModal,
      isComposing: composing,
    })
  }

  const findFocusedCellEl = (): HTMLDivElement | null => {
    if (typeof document === 'undefined') return null
    const active = document.activeElement
    if (active == null) return null
    for (const el of cellRefs.current.values()) {
      if (el === active || el.contains(active)) return el
    }
    return null
  }

  const hasNonEmptyCellTextSelection = (): boolean => {
    if (typeof window === 'undefined') return false
    const sel = window.getSelection()
    if (sel == null || sel.rangeCount === 0 || sel.isCollapsed) return false
    const range = sel.getRangeAt(0)
    if (range.toString().length === 0) return false
    for (const el of cellRefs.current.values()) {
      if (el.contains(range.startContainer) && el.contains(range.endContainer)) return true
    }
    return false
  }

  const captureActionsRef = useRef<{
    onKeyDown: (e: KeyboardEvent) => void
    onCopy: (e: ClipboardEvent) => void
    onCut: (e: ClipboardEvent) => void
    onPaste: (e: ClipboardEvent) => void
  }>({
    onKeyDown: () => {},
    onCopy: () => {},
    onCut: () => {},
    onPaste: () => {},
  })

  captureActionsRef.current = {
    onKeyDown: (e: KeyboardEvent) => {
      const targetEl = e.target as HTMLElement | null
      if (!checkTableCaptureGuard(targetEl, isImeComposing(e))) return
      const stopAll = (): void => {
        e.preventDefault()
        e.stopPropagation()
        if (typeof e.stopImmediatePropagation === 'function') e.stopImmediatePropagation()
      }
      if (e.altKey && !e.ctrlKey && !e.metaKey && (e.key === '=' || e.key === '+')) {
        stopAll()
        fx.handleAutoSum()
        return
      }
      const k = shortcutKeyOf(e)
      if (!e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && (k === 'delete' || k === 'backspace')) {
        const focusedCell = findFocusedCellEl()
        if (isMultiCellSelected || focusedCell == null) {
          stopAll()
          clearSelectedRangeCells()
        }
        return
      }
      if (!isModKey(e)) return
      if (!e.shiftKey && !e.altKey && k === 'a') {
        const focusedCell = findFocusedCellEl()
        if (focusedCell != null && !isMultiCellSelected) {
          const plainText = (focusedCell.textContent ?? '').replace(/\u200b/g, '')
          const cellTextEmpty = plainText.length === 0
          let cellTextFullySelected = false
          if (!cellTextEmpty && typeof window !== 'undefined') {
            const sel = window.getSelection()
            if (sel != null && sel.rangeCount > 0) {
              const range = sel.getRangeAt(0)
              if (focusedCell.contains(range.startContainer) && focusedCell.contains(range.endContainer)) {
                const selText = range.toString().replace(/\u200b/g, '')
                cellTextFullySelected = selText.length >= plainText.length && selText === plainText
              }
            }
          }
          const action = resolveTableCtrlAAction({
            cellTextEmpty,
            cellTextFullySelected,
            fullTableSelected: isAllSelected,
          })
          if (action === 'select-cell-text') return
        }
        stopAll()
        selectAllCells()
        return
      }
      if (!e.shiftKey && k === 's' && props.onSave != null) {
        stopAll()
        flushPendingEdits()
        props.onSave()
        return
      }
      if (!e.shiftKey && k === 'b') { stopAll(); execCellFmt('bold'); return }
      if (!e.shiftKey && k === 'i') { stopAll(); execCellFmt('italic'); return }
      if (!e.shiftKey && k === 'u') { stopAll(); execCellFmt('underline'); return }
      if (e.shiftKey && k === 'x') { stopAll(); execCellFmt('strikeThrough'); return }
      if (!e.shiftKey && k === '\\') { stopAll(); clearSelectedCellFormatting(); return }
      if (!e.shiftKey && k === 'l') { stopAll(); setSelectedAlign('left'); return }
      if (!e.shiftKey && k === 'e') { stopAll(); setSelectedAlign('center'); return }
      if (!e.shiftKey && k === 'r') { stopAll(); setSelectedAlign('right'); return }
      if (!e.shiftKey && k === ']') { stopAll(); stepSelectedFontSize(1); return }
      if (!e.shiftKey && k === '[') { stopAll(); stepSelectedFontSize(-1); return }
    },
    onCopy: (e: ClipboardEvent) => {
      const targetEl = e.target as HTMLElement | null
      if (!checkTableCaptureGuard(targetEl, false)) return
      const focusedCell = findFocusedCellEl()
      if (!isMultiCellSelected && (focusedCell != null || hasNonEmptyCellTextSelection())) return
      const { selR0, selR1, selC0, selC1 } = getSelectionBoxes()
      const tsv = serializeTableRangeToTsv(table, selR0, selR1, selC0, selC1)
      if (e.clipboardData != null) {
        e.clipboardData.setData('text/plain', tsv)
        e.preventDefault()
        e.stopPropagation()
      }
    },
    onCut: (e: ClipboardEvent) => {
      const targetEl = e.target as HTMLElement | null
      if (!checkTableCaptureGuard(targetEl, false)) return
      const focusedCell = findFocusedCellEl()
      if (!isMultiCellSelected && (focusedCell != null || hasNonEmptyCellTextSelection())) return
      const { selR0, selR1, selC0, selC1 } = getSelectionBoxes()
      const tsv = serializeTableRangeToTsv(table, selR0, selR1, selC0, selC1)
      if (e.clipboardData != null) {
        e.clipboardData.setData('text/plain', tsv)
        e.preventDefault()
        e.stopPropagation()
      }
      clearSelectedRangeCells()
    },
    onPaste: (e: ClipboardEvent) => {
      const targetEl = e.target as HTMLElement | null
      if (!checkTableCaptureGuard(targetEl, false)) return
      if (findFocusedCellEl() != null) return
      const raw = e.clipboardData?.getData('text/plain') ?? ''
      if (raw === '') return
      const tsv = parseTsvClipboard(raw)
      if (tsv.length === 0) return
      e.preventDefault()
      e.stopPropagation()
      props.onChange(applyTsvPasteToTable(table, anchorRef.current.r, anchorRef.current.c, tsv))
    },
  }

  useEffect(() => {
    if (typeof document === 'undefined') return
    const handleKey = (e: KeyboardEvent): void => captureActionsRef.current.onKeyDown(e)
    const handleCopy = (e: ClipboardEvent): void => captureActionsRef.current.onCopy(e)
    const handleCut = (e: ClipboardEvent): void => captureActionsRef.current.onCut(e)
    const handlePaste = (e: ClipboardEvent): void => captureActionsRef.current.onPaste(e)
    document.addEventListener('keydown', handleKey, true)
    document.addEventListener('copy', handleCopy)
    document.addEventListener('cut', handleCut)
    document.addEventListener('paste', handlePaste)
    return () => {
      document.removeEventListener('keydown', handleKey, true)
      document.removeEventListener('copy', handleCopy)
      document.removeEventListener('cut', handleCut)
      document.removeEventListener('paste', handlePaste)
    }
  }, [])

  const renderStyleAndSizeSelects = (keyPrefix: string): unknown[] => [
    h(ToolbarSelect, {
      key: keyPrefix + '-bdr',
      btnClassName: btnCls,
      style: { maxWidth: '94px' },
      title: '表格框线样式',
      ariaLabel: '表格框线样式',
      value: curStyleVal,
      menuMinWidth: 120,
      options: TABLE_STYLE_OPTIONS.map((opt) => ({ value: opt.value, label: opt.label })),
      onChange: (v) => setTableStyle(v),
    }),
    h(ToolbarDropdown, {
      key: keyPrefix + '-cbdr',
      label: '格框线 ▾',
      title: '调整当前选中单格或框选区的框线',
      btnClassName: btnCls,
    },
      h('button', { type: 'button', className: btnCls, onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(), onClick: () => applyCellBorderPreset('all') }, '全框线'),
      h('button', { type: 'button', className: btnCls, onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(), onClick: () => applyCellBorderPreset('outer') }, '仅外框线'),
      h('button', { type: 'button', className: btnCls, onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(), onClick: () => applyCellBorderPreset('bottomOnly') }, '仅下框线'),
      h('button', { type: 'button', className: btnCls, onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(), onClick: () => applyCellBorderPreset('none') }, '无框线'),
      h('button', { type: 'button', className: btnCls, onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(), onClick: () => applyCellBorderPreset('reset') }, '恢复默认'),
      h('div', { style: { height: '1px', background: 'var(--sw-hairline, #e2e8f0)', margin: '3px 0' } }),
      ...([
        ['top', '上框线'],
        ['bottom', '下框线'],
        ['left', '左框线'],
        ['right', '右框线'],
      ] as Array<[CellBorderSide, string]>).map(([side, label]) => {
        const on = isSelectedSideOn(side)
        return h('button', {
          key: 'cb-' + side,
          type: 'button',
          className: btnCls + (on ? ' on' : ''),
          onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(),
          onClick: () => toggleCellBorderSide(side),
        }, (on ? '✓ ' : '　 ') + label)
      }),
    ),
    h(ToolbarSelect, {
      key: keyPrefix + '-ff',
      btnClassName: btnCls,
      style: { maxWidth: '104px' },
      title: '单元格字体',
      ariaLabel: '单元格字体',
      value: curCellFont,
      menuMinWidth: 140,
      options: [
        ...TABLE_FONT_OPTIONS.map((opt) => ({ value: opt.value, label: opt.label })),
        ...(hasCustomFontOpt ? [{ value: curCellFont, label: curCellFont }] : []),
      ],
      onChange: (v) => setSelectedFont(v),
    }),
    h(FontSizeSelect, {
      key: keyPrefix + '-fs',
      value: curCellFontSize,
      defaultSizePt: table.fontSize ?? format?.table.size ?? 10.5,
      options: TABLE_SIZE_SELECT_OPTIONS,
      defaultLabel: '默认',
      ariaLabel: '单元格字号',
      title: '单元格字号（Ctrl+[ / Ctrl+] 步进）',
      onChange: (size) => setSelectedFontSize(size != null ? String(size) : ''),
    }),
  ]

  const renderExcelActions = (keyPrefix: string): unknown => h(TableExcelActions, {
    key: keyPrefix + '-xlsx', table, btnClassName: btnCls,
    onImportTable: (imp) => props.onChange({ ...table, headers: imp.headers, aligns: imp.aligns, rows: imp.rows, formulas: imp.formulas }),
  })

  const sampleAnchorCellFormat = (): FormatPainterSample | null => {
    const o = ownerOf(anchor.r, anchor.c)
    if (o == null) return null
    const raw = getRawCell(table, o.r, o.c)
    const { shading, text: s1 } = extractCellShading(raw)
    const { align, text: s2 } = extractCellAlign(s1)
    const { vAlign, text: s3 } = extractCellVAlign(s2)
    const { font, text: s4 } = extractCellFont(s3)
    const { fontSize, text: s5 } = extractCellFontSize(s4)
    const { borders, text: body } = extractCellBorders(s5)
    const colAl = table.aligns[o.c]
    const fallbackAlign = colAl === 'left' || colAl === 'center' || colAl === 'right'
      ? colAl
      : undefined
    return sampleTableCellFormat(
      { text: body, font, fontSize, shading, align, vAlign, borders },
      fallbackAlign,
    )
  }

  const applyTablePainterToCurrentSelection = (): void => {
    const st = getFormatPainterState()
    if (st.mode === 'off' || st.sample == null || st.sample.kind !== 'table-cell') return
    const sample = st.sample
    const r0 = Math.min(anchorRef.current.r, extentRef.current.r)
    const r1 = Math.max(anchorRef.current.r, extentRef.current.r)
    const c0 = Math.min(anchorRef.current.c, extentRef.current.c)
    const c1 = Math.max(anchorRef.current.c, extentRef.current.c)
    const owners = new Map<string, CellBox>()
    for (let rr = r0; rr <= r1; rr += 1) {
      for (let cc = c0; cc <= c1; cc += 1) {
        const o = ownerOf(rr, cc)
        if (o != null) owners.set(cellKey(o.r, o.c), o)
      }
    }
    if (owners.size === 0) return
    const g = cloneGrid()
    const selectedKeys = new Set(owners.keys())
    const touchedBorders = new Map<string, { box: CellBox; borders: TableCellBorders }>()
    for (const [k, box] of owners) {
      const prevRaw = getRawCell(g, box.r, box.c)
      const { text: s1 } = extractCellShading(prevRaw)
      const { text: s2 } = extractCellAlign(s1)
      const { text: s3 } = extractCellVAlign(s2)
      const { text: s4 } = extractCellFont(s3)
      const { text: s5 } = extractCellFontSize(s4)
      const { text: cleanBody } = extractCellBorders(s5)
      const applied = applyTableCellFormatToCell({ text: cleanBody }, sample)
      let nextRaw = applied.text
      nextRaw = setCellShading(nextRaw, applied.shading ?? null)
      nextRaw = setCellAlign(nextRaw, applied.align ?? null)
      nextRaw = setCellVAlign(nextRaw, applied.vAlign ?? null)
      nextRaw = setCellFont(nextRaw, applied.font ?? null)
      nextRaw = setCellFontSize(nextRaw, applied.fontSize ?? null)
      nextRaw = setCellBorders(nextRaw, applied.borders ?? null)
      setRawCell(g, box.r, box.c, nextRaw)
      if (applied.borders != null) {
        touchedBorders.set(k, { box, borders: { ...applied.borders } })
        for (const side of ['top', 'right', 'bottom', 'left'] as const) {
          const sv = applied.borders[side]
          if (sv != null) syncNeighborSide(g, touchedBorders, box, side, sv, selectedKeys)
        }
      }
      const domEl = cellRefs.current.get(k)
      if (domEl != null) domEl.innerHTML = tableCellMdToHtml(applied.text)
    }
    if (touchedBorders.size > 0) flushTouchedBorders(g, touchedBorders)
    props.onChange(g)
    consumeSharedFormatPainter()
  }
  applyTablePainterRef.current = applyTablePainterToCurrentSelection

  const renderTableCaptionBtn = (keyPrefix: string): unknown => props.onAddTableCaption != null
    ? h('button', {
      key: keyPrefix + '-tcap',
      type: 'button',
      className: btnCls + (props.hasTableCaption === true ? ' on' : ''),
      title: props.hasTableCaption === true ? '定位并编辑当前表格上方的表注' : '在当前表格正上方插入标准表注',
      onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(),
      onClick: () => props.onAddTableCaption?.(),
    }, props.hasTableCaption === true ? '编辑表注' : '添加表注')
    : null

  const renderTablePainterBtn = (keyPrefix: string): unknown => h(FormatPainterButton, {
    key: keyPrefix + '-fp',
    btnClassName: btnCls,
    compact: true,
    expectedKind: 'table-cell',
    onSample: sampleAnchorCellFormat,
    toast: props.toast,
  })

  const renderCompactAlignDropdown = (): unknown => h(ToolbarDropdown, {
    key: 'u-align-drop',
    label: '对齐 ▾',
    title: '单元格水平与垂直对齐',
    btnClassName: btnCls,
  },
    h('div', { className: 'sw-flt-drop-sec' }, '水平对齐'),
    h('div', { style: { display: 'flex', alignItems: 'center', gap: '3px', padding: '2px 4px' } },
      ...(['left', 'center', 'right'] as TableCellAlign[]).map((al) => h('button', {
        key: 'tal-' + al,
        type: 'button',
        className: btnCls + (curCellAlign === al ? ' on' : ''),
        style: { width: 'auto', flex: '1 1 0', justifyContent: 'center', padding: '0 6px' },
        title: al === 'left' ? '单元格左对齐（Ctrl+L）' : al === 'center' ? '单元格居中（Ctrl+E）' : '单元格右对齐（Ctrl+R）',
        onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(),
        onClick: () => setSelectedAlign(al),
      }, al === 'left' ? '左' : al === 'center' ? '中' : '右')),
    ),
    h('div', { className: 'sw-flt-drop-sep' }),
    h('div', { className: 'sw-flt-drop-sec' }, '垂直对齐'),
    h('div', { style: { display: 'flex', alignItems: 'center', gap: '3px', padding: '2px 4px' } },
      ...(['top', 'center', 'bottom'] as TableCellVAlign[]).map((va) => h('button', {
        key: 'tval-' + va,
        type: 'button',
        className: btnCls + (curCellVAlign === va ? ' on' : ''),
        style: { width: 'auto', flex: '1 1 0', justifyContent: 'center', padding: '0 6px' },
        title: va === 'top' ? '单元格靠顶对齐' : va === 'center' ? '单元格垂直居中' : '单元格靠底对齐',
        onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(),
        onClick: () => setSelectedVAlign(va),
      }, va === 'top' ? '顶' : va === 'center' ? '垂中' : '底')),
    ),
  )

  const renderUnifiedTableToolbarItems = (): unknown[] => [
    h(ToolbarDropdown, {
      key: 'rc-drop',
      label: '行列 ▾',
      title: '插入/移动/删除行与列',
      btnClassName: btnCls,
    },
      h('button', { type: 'button', className: btnCls, onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(), onClick: () => insertRowAt(minR - 1) }, '↑ 上方插行'),
      h('button', { type: 'button', className: btnCls, onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(), onClick: () => insertRowAt(Math.max(0, maxR)) }, '↓ 下方插行'),
      h('button', { type: 'button', className: btnCls, disabled: anchor.r <= 1, onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(), onClick: () => moveActiveRow(-1) }, '↑ 上移行'),
      h('button', { type: 'button', className: btnCls, disabled: anchor.r < 1 || anchor.r >= table.rows.length, onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(), onClick: () => moveActiveRow(1) }, '↓ 下移行'),
      h('button', { type: 'button', className: btnCls + ' danger', disabled: table.rows.length <= 1, onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(), onClick: deleteSelectedRows }, '删除当前行'),
      h('div', { style: { height: '1px', background: 'var(--sw-hairline, #e2e8f0)', margin: '3px 0' } }),
      h('button', { type: 'button', className: btnCls, onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(), onClick: () => insertColAt(minC) }, '← 左侧插列'),
      h('button', { type: 'button', className: btnCls, onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(), onClick: () => insertColAt(maxC + 1) }, '→ 右侧插列'),
      h('button', { type: 'button', className: btnCls + ' danger', disabled: table.headers.length <= 1, onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(), onClick: deleteSelectedCols }, '删除当前列'),
    ),
    h('button', {
      key: 'ur-rng',
      type: 'button',
      className: btnCls + (rangeSelectMode ? ' on' : '') + ' sw-utbl-range-btn',
      'aria-pressed': rangeSelectMode,
      title: rangeSelectMode
        ? (rangeAwaitingEnd ? '已选起点，请点击终点单元格完成框选（再次点击退出）' : '请先点击起点单元格，再点击终点单元格（再次点击退出）')
        : '开启连选多格模式：无需鼠标拖拽，依次点击起点与终点即可框选矩形区域',
      onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(),
      onClick: () => {
        if (rangeSelectMode) exitRangeSelectMode()
        else { setRangeSelectMode(true); setRangeAwaitingEnd(false) }
      },
    }, rangeSelectMode ? (rangeAwaitingEnd ? '连选·选终点' : '连选·选起点') : '连选多格'),
    h('button', {
      key: 'ur-selall',
      type: 'button',
      className: btnCls + (isAllSelected ? ' on' : ''),
      'aria-pressed': isAllSelected,
      title: isAllSelected ? '已选中整张表（点击任意单元格取消）' : '一键选中整张表（快捷键 Ctrl+A）',
      onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(),
      onClick: selectAllCells,
    }, '全选表'),
    h('button', { key: 'ur-mg', type: 'button', className: btnCls, disabled: !canMerge, title: canMerge ? '合并选中的单元格（支持多行表头纵向合并）' : '拖拽、Shift+点击或开启「连选多格」框选多格后合并', onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(), onClick: mergeSelected }, '合并'),
    h('button', { key: 'ur-sp', type: 'button', className: btnCls, title: '拆分当前/选中区域的合并格', onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(), onClick: splitSelected }, '拆分'),
    h('button', {
      key: 'ur-vsame',
      type: 'button',
      className: btnCls,
      disabled: table.rows.length < 2,
      title: maxC > minC
        ? '将所选列中相邻相同的单元格显式纵向合并（自动跳过表头、汇总行、数字/日期与短横线）'
        : '将当前列中相邻相同的单元格显式纵向合并（框选多列可批量执行，自动跳过表头、汇总行、数字/日期与短横线）',
      onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(),
      onClick: mergeVerticalSameSelected,
    }, '同类合并'),
    renderTableCaptionBtn('u'),
    h('span', { key: 'us1', className: sepCls }),
    h(ColorSwatchDropdown, {
      key: 'ushd',
      mode: 'shading',
      color: curCellShading,
      btnClassName: btnCls,
      title: '设置选中单元格底纹色',
      onSelectColor: (hex) => setSelectedShading(hex.replace(/^#/, '')),
      onClearColor: () => setSelectedShading(''),
    }),
    ...renderStyleAndSizeSelects('u'),
    h('span', { key: 'us2', className: sepCls }),
    h('button', { key: 'ub', type: 'button', className: btnCls + (fmtState.bold ? ' on' : ''), style: { fontWeight: 700, padding: '0 5px' }, title: '加粗（Ctrl+B）', onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(), onClick: () => execCellFmt('bold') }, 'B'),
    h('button', { key: 'ui', type: 'button', className: btnCls + (fmtState.italic ? ' on' : ''), style: { fontStyle: 'italic', padding: '0 5px' }, title: '斜体（Ctrl+I）', onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(), onClick: () => execCellFmt('italic') }, 'I'),
    h('button', { key: 'uu', type: 'button', className: btnCls + (fmtState.underline ? ' on' : ''), style: { textDecoration: 'underline', padding: '0 5px' }, title: '下划线（Ctrl+U）', onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(), onClick: () => execCellFmt('underline') }, 'U'),
    h('button', { key: 'us', type: 'button', className: btnCls + (fmtState.strike ? ' on' : ''), style: { textDecoration: 'line-through', padding: '0 5px' }, title: '删除线（Ctrl+Shift+X）', onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(), onClick: () => execCellFmt('strikeThrough') }, 'S'),
    h(FontColorPickerButton, {
      key: 'ufcol',
      color: fmtState.color,
      btnClassName: btnCls,
      title: '单元格文字颜色',
      onBeforeOpen: saveCellColorSelection,
      onSelectColor: (hex) => execCellColor(hex),
      onClearColor: () => execCellColor(null),
    }),
    renderTablePainterBtn('u'),
    h('span', { key: 'us3', className: sepCls }),
    renderCompactAlignDropdown(),
    h('span', { key: 'us4', className: sepCls }),
    renderDimensionsDropdown('u'),
    renderExcelActions('u'),
    ...(formFields.length > 0 ? [h('span', { key: 'us4v', className: sepCls }), renderVarDropdown('u')] : []),
    ...(!isModal && props.onOpenModal != null
      ? [
        h('span', { key: 'us5', className: sepCls }),
        h('button', { key: 'umod', type: 'button', className: btnCls, title: '打开大窗口表格编辑器', onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(), onClick: props.onOpenModal }, '放大编辑'),
      ]
      : []),
    ...(props.onRemove != null
      ? [
        ...(isModal || props.onOpenModal == null ? [h('span', { key: 'us5r', className: sepCls })] : []),
        h('button', { key: 'urm', type: 'button', className: btnCls + ' danger', onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(), onClick: props.onRemove }, '删除表'),
      ]
      : []),
  ]

  const toolbarNode = h('div', {
    ref: props.mode === 'inline' && !usePortalBar ? props.barRef : undefined,
    className: toolbarCls,
    style: props.mode === 'inline' && !usePortalBar ? props.barStyle : undefined,
    role: 'toolbar',
    'aria-label': '统一表格编辑工具条',
  },
    ...renderUnifiedTableToolbarItems(),
  )

  const isLargeTable = totalRows * totalCols > 120
  const deferCellInputMs = totalRows * totalCols >= 80 ? 140 : 0
  const getTblObjId = (obj: unknown): number => {
    if (obj == null || typeof obj !== 'object') return 0
    const rec = tblObjIdRef.current
    let id = rec.map.get(obj)
    if (id == null) {
      id = ++rec.seq
      rec.map.set(obj, id)
    }
    return id
  }

  const rowActRef = useRef<{
    selectEntireRow: (ri: number, shiftKey: boolean) => void
    onCellMouseDown: (ri: number, ci: number, mountEditableRow: boolean, e: { shiftKey: boolean; preventDefault(): void }) => void
    onCellMouseEnter: (ri: number, ci: number) => void
    onCellClickRange: (ri: number, ci: number, e: { stopPropagation(): void }) => void
    onCellFocus: (ri: number, ci: number, cKey: string) => void
    onCellChangeMd: (ri: number, ci: number, cKey: string, nextMd: string) => void
    onCellBlurCommit: (ri: number, ci: number, cKey: string, curMd: string) => void
    onCellSelectionSync: () => void
    onCellTsvPaste: (ri: number, ci: number, tsv: string[][]) => void
    onCellKeyDown: (ri: number, ci: number, cKey: string, e: {
      key: string
      code?: string
      ctrlKey: boolean
      metaKey: boolean
      altKey: boolean
      shiftKey: boolean
      preventDefault(): void
      stopPropagation(): void
    }) => void
    onColResizePointerDown: (rightColIdx: number, e: PointerEvent) => void
    onRowResizePointerDown: (bottomRowIdx: number, e: PointerEvent) => void
    startFillDrag: (ri: number, ci: number) => void
  }>(null!)
  rowActRef.current = {
    selectEntireRow: (ri, shiftKey) => selectEntireRow(ri, shiftKey),
    onCellMouseDown: (ri, ci, mountEditableRow, e) => {
      if (fx.tryStartRefPick(ri, ci)) {
        e.preventDefault()
        return
      }
      if (rangeSelectMode) {
        e.preventDefault()
        return
      }
      if (e.shiftKey) {
        e.preventDefault()
        setExtent({ r: ri, c: ci })
        return
      }
      const curFp = getFormatPainterState()
      const isPainting = curFp.mode !== 'off' && curFp.sample?.kind === 'table-cell'
      if (isPainting) {
        e.preventDefault()
        painterBrushPendingRef.current = true
      }
      draggingRef.current = true
      anchorRef.current = { r: ri, c: ci }
      extentRef.current = { r: ri, c: ci }
      if (!mountEditableRow && !isPainting) {
        pendingAutoFocusRef.current = cellKey(ri, ci)
      }
      setAnchor({ r: ri, c: ci })
      setExtent({ r: ri, c: ci })
      syncFocusFormulaRef.current(ri, ci)
    },
    onCellMouseEnter: (ri, ci) => {
      fx.extendRefPick(ri, ci)
      fx.extendFillDrag(ri, ci)
      if (!rangeSelectMode && draggingRef.current) setExtent({ r: ri, c: ci })
    },
    onCellClickRange: (ri, ci, e) => {
      e.stopPropagation()
      const step = stepRangeSelection(anchor, rangeAwaitingEnd, { r: ri, c: ci }, totalRows, totalCols)
      setAnchor(step.anchor)
      setExtent(step.extent)
      setRangeAwaitingEnd(step.awaitingEnd)
    },
    onCellFocus: (ri, ci, cKey) => {
      focusedCellKeyRef.current = cKey
      const coord = formatCellCoord(ri, ci)
      const hasF = table.formulas?.[coord] != null || fx.getPendingFormulaDraft()?.key === cKey
      if (hasF) {
        if (fx.focusedCellKey !== cKey) fx.setFocusedCellKey(cKey)
      } else if (fx.focusedCellKey != null) {
        fx.setFocusedCellKey(null)
      }
    },
    onCellChangeMd: (ri, ci, cKey, nextMd) => {
      const coord = formatCellCoord(ri, ci)
      if (table.formulas?.[coord] != null || nextMd.trim().startsWith('=')) {
        if (fx.focusedCellKey !== cKey) fx.setFocusedCellKey(cKey)
        fx.setCellFormulaDraft(cKey, nextMd)
        return
      }
      updateCellText(ri, ci, nextMd)
    },
    onCellBlurCommit: (ri, ci, cKey, curMd) => {
      if (focusedCellKeyRef.current === cKey) focusedCellKeyRef.current = null
      if (fx.focusedCellKey === cKey) {
        fx.setFocusedCellKey((cur) => (cur === cKey ? null : cur))
      }
      fx.commitCellInput(ri, ci, curMd)
    },
    onCellSelectionSync: () => { saveActiveCellSelection(); scheduleRefreshFmt() },
    onCellTsvPaste: (ri, ci, tsv) => props.onChange(applyTsvPasteToTable(table, ri, ci, tsv)),
    onCellKeyDown: (ri, ci, cKey, e) => {
      const k = shortcutKeyOf(e)
      const coord = formatCellCoord(ri, ci)
      const cellFormula = table.formulas?.[coord]
      const flushPendingFormula = (): void => {
        const curEl = cellRefs.current.get(cKey)
        if (curEl == null) return
        const curMd = domToInlineMd(curEl)
        if (cellFormula != null || curMd.trim().startsWith('=')) {
          fx.commitCellInput(ri, ci, curMd)
        }
      }
      if (k === 'escape' && props.onDone != null) {
        e.preventDefault()
        e.stopPropagation()
        fx.clearFormulaDraft()
        props.onDone()
        return
      }
      if (k === 'tab') {
        e.preventDefault()
        flushPendingFormula()
        moveNextCell(e.shiftKey ? -1 : 1)
        return
      }
      if (k === 'enter' && !e.shiftKey) {
        e.preventDefault()
        flushPendingFormula()
        if (ri + 1 < totalRows) focusCell(ri + 1, ci)
        else insertRowAt(table.rows.length)
        return
      }
      if (e.key === 'ArrowDown' && !e.shiftKey) {
        if (ri + 1 < totalRows) { e.preventDefault(); focusCell(ri + 1, ci) }
        return
      }
      if (e.key === 'ArrowUp' && !e.shiftKey) {
        if (ri > 0) { e.preventDefault(); focusCell(ri - 1, ci) }
      }
    },
    onColResizePointerDown: (rightColIdx, e) => {
      e.preventDefault()
      e.stopPropagation()
      try { (e.currentTarget as HTMLElement | null)?.setPointerCapture?.(e.pointerId) } catch { /* ignore */ }
      const tblW = tableRef.current?.getBoundingClientRect().width ?? 560
      const baseW = colWidths != null
        ? [...colWidths]
        : Array.from({ length: totalCols }, () => Math.round((refContentWidthCm / totalCols) * 100) / 100)
      const { selC0, selC1 } = getSelectionBoxes()
      const colIndices = selC1 > selC0 && rightColIdx >= selC0 && rightColIdx <= selC1
        ? Array.from({ length: selC1 - selC0 + 1 }, (_, i) => selC0 + i)
        : [rightColIdx]
      resizeDragRef.current = {
        kind: 'col',
        colIdx: rightColIdx,
        colIndices,
        startX: e.clientX,
        baseWidths: baseW,
        tablePxW: tblW,
        pointerId: e.pointerId,
      }
      const initCm = baseW[rightColIdx] ?? (refContentWidthCm / totalCols)
      setResizeTip(
        colIndices.length > 1
          ? '已选 ' + String(colIndices.length) + ' 列 · 统一列宽 ' + initCm.toFixed(2) + 'cm'
          : '列宽 ' + initCm.toFixed(2) + 'cm',
      )
    },
    onRowResizePointerDown: (bottomRowIdx, e) => {
      e.preventDefault()
      e.stopPropagation()
      try { (e.currentTarget as HTMLElement | null)?.setPointerCapture?.(e.pointerId) } catch { /* ignore */ }
      const domScale = getDomScale()
      const trEl = (e.currentTarget as HTMLElement | null)?.closest('tr') as HTMLElement | null
      const curHpx = trEl != null && trEl.offsetHeight > 0
        ? trEl.offsetHeight
        : ((trEl?.getBoundingClientRect().height ?? 28) / domScale)
      const basePt = table.rowHeights?.[bottomRowIdx] ?? Math.round(curHpx * 0.75 * 10) / 10
      const { selR0, selR1 } = getSelectionBoxes()
      const rowIndices = selR1 > selR0 && bottomRowIdx >= selR0 && bottomRowIdx <= selR1
        ? Array.from({ length: selR1 - selR0 + 1 }, (_, i) => selR0 + i)
        : [bottomRowIdx]
      resizeDragRef.current = {
        kind: 'row',
        rowIdx: bottomRowIdx,
        rowIndices,
        startY: e.clientY,
        basePt,
        baseRowHeights: table.rowHeights != null ? [...table.rowHeights] : undefined,
        domScale,
        pointerId: e.pointerId,
      }
      const initCm = basePt / PT_PER_CM
      setResizeTip(
        rowIndices.length > 1
          ? '已选 ' + String(rowIndices.length) + ' 行 · 统一行高 ' + basePt.toFixed(1) + 'pt (' + initCm.toFixed(2) + 'cm)'
          : '行高 ' + basePt.toFixed(1) + 'pt (' + initCm.toFixed(2) + 'cm)',
      )
    },
    startFillDrag: (ri, ci) => fx.startFillDrag(ri, ci),
  }

  const refHlByRow = useMemo(() => {
    const map = new Map<number, string>()
    if (fx.refHighlights.size === 0) return map
    const grouped = new Map<number, string[]>()
    for (const [k, hl] of fx.refHighlights.entries()) {
      const r = Number(k.split(':')[0])
      if (!Number.isInteger(r)) continue
      let list = grouped.get(r)
      if (list == null) {
        list = []
        grouped.set(r, list)
      }
      list.push(k + ':' + String(hl.color) + ':' + (hl.top ? '1' : '0') + (hl.bottom ? '1' : '0') + (hl.left ? '1' : '0') + (hl.right ? '1' : '0'))
    }
    for (const [r, list] of grouped) {
      map.set(r, list.sort().join(';'))
    }
    return map
  }, [fx.refHighlights])

  const tableGlobalRowSig = [
    props.tableId,
    String(getTblObjId(format)),
    String(getTblObjId(props.colAligns)),
    String(table.tableStyle ?? ''),
    String(table.fontSize ?? ''),
    isFreeLayout ? '1' : '0',
    fx.showCoords ? '1' : '0',
    rangeSelectMode ? '1' : '0',
    isMultiCellSelected ? '1' : '0',
    String(totalRows),
    String(totalCols),
    String(deferCellInputMs),
    table.aligns.join(','),
    (table.colWidths ?? []).join(','),
  ].join('\u0001')

  const isTablePainting = formatPainter.mode !== 'off' && formatPainter.sample?.kind === 'table-cell'
  return h('div', {
    ref: containerRef,
    className: (props.mode === 'inline' ? 'sw-be-tbl-active' : 'sw-utbl-modal-inner')
      + (rangeSelectMode ? ' range-mode' : '')
      + (isTablePainting ? ' is-format-painting' : ''),
    tabIndex: -1,
  },
    usePortalBar ? createPortal(toolbarNode, props.toolbarPortalTarget!) : toolbarNode,
    h(TableFormulaBar, {
      coord: formatTableSelectionCoord(anchor, extent),
      value: fx.activeFormulaValue,
      hasFormula: fx.activeHasFormula,
      result: fx.activeResult,
      currentFmt: fx.activeFmt,
      showCoords: fx.showCoords,
      isFullTableSelected: isAllSelected,
      onSelectAll: selectAllCells,
      barHandleRef: fx.barHandleRef,
      onDraftChange: fx.onBarDraftChange,
      onToggleCoords: fx.toggleCoords,
      onAutoSum: fx.handleAutoSum,
      onNumberFormat: fx.handleNumberFormat,
      onCommit: (nextVal) => fx.commitCellInput(anchor.r, anchor.c, nextVal),
      onCancel: fx.clearFormulaDraft,
    }),
    h('div', {
      className: 'sw-utbl-scroll-shell'
        + (scrollHint.left ? ' can-scroll-l' : '')
        + (scrollHint.right ? ' can-scroll-r' : ''),
    },
    h('div', {
      ref: wrapRef,
      className: (props.mode === 'inline' ? 'sw-md-tblwrap' : 'sw-tbl-body') + ' sw-utbl-scroll',
      onScroll: syncScrollHint,
    },
      h('div', {
        className: 'sw-utbl-frame',
        style: tableWidthPct != null && tableWidthPct < 100
          ? { width: String(tableWidthPct) + '%', marginLeft: 'auto', marginRight: 'auto' }
          : { width: '100%', marginLeft: 'auto', marginRight: 'auto' },
      },
        h('table', {
          ref: tableRef,
          className: 'sw-md-table sw-utbl-grid' + (fx.showCoords ? ' has-coords' : ''),
          style: {
            ...bdr.table,
            ...(tblFont != null ? { fontFamily: tblFont } : {}),
            ...(tblSize != null ? { fontSize: tblSize } : {}),
            ...(tblLine != null ? { lineHeight: tblLine } : {}),
            ...(colWidthPcts != null ? { tableLayout: 'fixed' } : {}),
            width: '100%',
          },
        },
        colWidthPcts != null
          ? h('colgroup', null,
            fx.showCoords ? h('col', { key: props.tableId + '-col-rn', style: { width: '32px' } }) : null,
            ...colWidthPcts.map((pct, ci) => h('col', { key: props.tableId + '-col-' + String(ci), style: { width: pct } })),
          )
          : null,
        fx.showCoords
          ? h('thead', { className: 'sw-tbl-coord-hd' },
            h('tr', null,
              h('th', {
                className: 'sw-tbl-coord-corner' + (isAllSelected ? ' act' : ''),
                title: '选中整张表（Ctrl+A）',
                'aria-label': '选中整张表',
                onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(),
                onClick: selectAllCells,
              }, ''),
              ...Array.from({ length: totalCols }, (_, ci) => h('th', {
                key: props.tableId + '-ch-' + String(ci),
                className: 'sw-tbl-coord-th' + (ci >= minC && ci <= maxC ? ' act' : ''),
                title: '点击选中整列（Shift+点击连选多列）',
                onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(),
                onClick: (e: { shiftKey: boolean }) => selectEntireCol(ci, e.shiftKey),
              }, colIndexToLetters(ci))),
            ),
          )
          : null,
        h('tbody', null, (() => {
          const renderTableRow = (ri: number): unknown => {
            const row = cells[ri]
            if (row == null) return null
            const rowH = table.rowHeights?.[ri]
            const mountEditableRow = !isLargeTable || ri === 0 || Math.abs(ri - anchor.r) <= 2
            const mountResizeHandlesRow = !isLargeTable || ri === 0 || ri === anchor.r || (ri >= minR && ri <= maxR)
            const rowInSel = ri >= minR && ri <= maxR
            const rowInBox = ri >= selRangeBox.selR0 && ri <= selRangeBox.selR1
            const anchorCol = ri === anchor.r ? anchor.c : -1
            const focusedColSig = fx.focusedCellKey != null && fx.focusedCellKey.startsWith(String(ri) + ':')
              ? fx.focusedCellKey
              : ''
            const refHlRowSig = refHlByRow.get(ri) ?? ''
            const fillRowSig = fx.fillPreview != null && ri >= fx.fillPreview.r0 && ri <= fx.fillPreview.r1
              ? `${fx.fillPreview.c0}:${fx.fillPreview.c1}:${fx.fillPreview.srcR}:${fx.fillPreview.srcC}`
              : ''
            const selRowSig = rowInSel || rowInBox
              ? `${rowInSel ? '1' : '0'}:${selRangeBox.selC0}:${selRangeBox.selC1}:${isMultiCellSelected ? '1' : '0'}`
              : '0'
            const rowDataSig = rowDataSigs[ri] ?? ''
            const rowUiSig = selRowSig
              + '\u0005' + String(anchorCol)
              + '\u0005' + (mountEditableRow ? '1' : '0') + (mountResizeHandlesRow ? '1' : '0')
              + '\u0005' + focusedColSig
              + '\u0005' + refHlRowSig
              + '\u0005' + fillRowSig
            const cachedRow = rowVNodeCacheRef.current.get(ri)
            if (
              cachedRow != null
              && cachedRow.globalSig === tableGlobalRowSig
              && cachedRow.dataSig === rowDataSig
              && cachedRow.uiSig === rowUiSig
            ) {
              return cachedRow.vnode
            }
            const trNode = h('tr', {
              key: props.tableId + '-er-' + String(ri),
              ref: getRowRefCallback(ri),
              'data-tbl-row-idx': String(ri),
              style: rowH != null && rowH > 0 ? { height: String(rowH) + 'pt' } : undefined,
            },
              fx.showCoords
                ? h('th', {
                  key: props.tableId + '-rn-' + String(ri),
                  className: 'sw-tbl-coord-rn' + (rowInSel ? ' act' : ''),
                  title: '点击选中整行（Shift+点击连选多行）',
                  onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(),
                  onClick: (e: { shiftKey: boolean }) => rowActRef.current.selectEntireRow(ri, e.shiftKey),
                }, String(ri + 1))
                : null,
              row.map((cell, ci) => {
                if (cell.merged === true || cell.vmerge === 'continue') return null
                const span = rowSpanOf(ri, ci)
                const colSpan = Math.max(1, Number(cell.colspan) || 1)
                const isHeader = ri === 0
                const tag = isHeader ? 'th' : 'td'
                const cKey = cellKey(ri, ci)
                const isSelected = selRangeBox.owners.has(cKey)
                const isAnchor = anchorCol === ci
                const cCoord = formatCellCoord(ri, ci)
                const cellFormula = table.formulas?.[cCoord]
                const cellFormulaRes = cellFormula != null ? fx.formulaResults[cCoord] : undefined
                const cellFormulaErr = cellFormulaRes?.error
                const isCellFocused = fx.focusedCellKey === cKey
                const refHl = fx.refHighlights.get(cKey)
                const inFillPreview = fx.fillPreview != null
                  && ri >= fx.fillPreview.r0 && ri <= fx.fillPreview.r1
                  && ci >= fx.fillPreview.c0 && ci <= fx.fillPreview.c1
                  && !(ri === fx.fillPreview.srcR && ci === fx.fillPreview.srcC)
                const rawAlign = cell.align
                  ?? props.colAligns?.[ci]
                  ?? explicitMdAlign(table.aligns[ci])
                  ?? (isHeader ? format?.table.headerAlign : format?.table.align)
                  ?? 'left'
                const align = rawAlign === 'both' ? 'justify' : rawAlign
                const cellBg = cell.shading === 'none'
                  ? 'transparent'
                  : (cell.shading != null && cell.shading !== ''
                    ? (cell.shading.startsWith('#') ? cell.shading : '#' + cell.shading)
                    : (isHeader
                      ? (isFreeLayout ? 'transparent' : (headerBg != null && headerBg !== '' ? headerBg : undefined))
                      : undefined))
                const cellFg = cellBg != null && cellBg !== 'transparent' ? contrastTextColorForBg(cellBg) : undefined
                const rightColIdx = Math.min(totalCols - 1, ci + colSpan - 1)
                const bottomRowIdx = Math.min(totalRows - 1, ri + span - 1)
                const cellTextStyle: Record<string, string | number> = {
                  ...(align != null ? { textAlign: align } : {}),
                  ...(cell.font != null && cell.font !== '' ? { fontFamily: cssFontFamily(cell.font, format?.body.westFont) } : {}),
                  ...(cell.fontSize != null ? { fontSize: String(cell.fontSize) + 'pt' } : {}),
                  minHeight: '1.4em',
                }
                const attrs: Record<string, unknown> = {
                  key: props.tableId + '-ec-' + String(ci),
                  'data-tbl-r': String(ri),
                  'data-tbl-c': String(ci),
                  ...(isAnchor ? { 'data-tbl-active': '1' } : {}),
                  ...(cellFormula != null
                    ? { title: cellFormulaErr != null ? formulaErrorTooltip(cellFormulaErr) + ' · ' + cellFormula.f : '公式：' + cellFormula.f }
                    : {}),
                  className: 'sw-be-tbl-cell sw-utbl-cell'
                    + (isSelected && isMultiCellSelected ? ' sel' : '')
                    + (isAnchor ? ' anc' : '')
                    + (cellFormula != null ? ' has-formula' : '')
                    + (cellFormulaErr != null ? ' has-formula-err' : '')
                    + (inFillPreview ? ' fill-preview' : ''),
                  style: {
                    ...(isHeader ? bdr.th : bdr.td),
                    ...cellBorderStylesOf(cell.borders),
                    ...(cellPad != null ? { padding: cellPad } : {}),
                    verticalAlign: cell.vAlign === 'top' ? 'top' : cell.vAlign === 'bottom' ? 'bottom' : 'middle',
                    ...(align != null ? { textAlign: align } : {}),
                    ...(cell.font != null && cell.font !== '' ? { fontFamily: cssFontFamily(cell.font, format?.body.westFont) } : {}),
                    ...(cell.fontSize != null ? { fontSize: String(cell.fontSize) + 'pt' } : {}),
                    ...(cellBg != null ? { backgroundColor: cellBg } : {}),
                    ...(cellFg != null ? { color: cellFg } : {}),
                    ...(isHeader ? { fontWeight: headerBold ? 700 : 400 } : {}),
                    position: 'relative',
                  },
                  onMouseDown: (e: { shiftKey: boolean; preventDefault(): void }) => rowActRef.current.onCellMouseDown(ri, ci, mountEditableRow, e),
                  onMouseEnter: () => rowActRef.current.onCellMouseEnter(ri, ci),
                  onClick: rangeSelectMode
                    ? (e: { stopPropagation(): void }) => rowActRef.current.onCellClickRange(ri, ci, e)
                    : undefined,
                }
                if (span > 1) attrs.rowSpan = span
                if (colSpan > 1) attrs.colSpan = colSpan
                return h(tag, attrs,
                  mountEditableRow
                    ? h(TableCellEditable, {
                      key: props.tableId + ':ed:' + String(ri) + ':' + String(ci),
                      cellKey: props.tableId + ':' + String(ri) + ':' + String(ci),
                      initialMd: isCellFocused && cellFormula != null ? cellFormula.f : cell.text,
                      multiSelected: isMultiCellSelected,
                      deferInputMs: deferCellInputMs,
                      registerFlushPending: (fn) => {
                        if (fn != null) cellFlushMapRef.current.set(cKey, fn)
                        else cellFlushMapRef.current.delete(cKey)
                      },
                      style: cellTextStyle,
                      editorRef: (el) => {
                        if (el != null) cellRefs.current.set(cKey, el)
                        else cellRefs.current.delete(cKey)
                      },
                      onFocus: () => rowActRef.current.onCellFocus(ri, ci, cKey),
                      onChangeMd: (nextMd) => rowActRef.current.onCellChangeMd(ri, ci, cKey, nextMd),
                      onBlurCommit: (curMd) => rowActRef.current.onCellBlurCommit(ri, ci, cKey, curMd),
                      onSelectionSync: () => rowActRef.current.onCellSelectionSync(),
                      onTsvPaste: (tsv) => rowActRef.current.onCellTsvPaste(ri, ci, tsv),
                      onKeyDown: (e) => rowActRef.current.onCellKeyDown(ri, ci, cKey, e),
                    })
                    : h('div', {
                      className: 'sw-be-rich',
                      style: cellTextStyle,
                    }, cell.text === '' ? '\u00a0' : renderInlineRich(cell.text.replace(/<br\s*\/?>/gi, '\n'))),
                  // 列宽拖拽手柄（右边缘，PointerEvent 支持鼠标与触控；多选列时联动统一列宽）
                  mountResizeHandlesRow
                    ? h('span', {
                      className: 'sw-utbl-col-hdl',
                      title: '拖动调整列宽（框选多列时同步统一列宽）',
                      style: { touchAction: 'none' },
                      onPointerDown: (e: PointerEvent) => rowActRef.current.onColResizePointerDown(rightColIdx, e),
                      onMouseDown: (e: { preventDefault(): void; stopPropagation(): void }) => {
                        e.preventDefault()
                        e.stopPropagation()
                      },
                      onClick: (e: { stopPropagation(): void }) => { e.stopPropagation() },
                    })
                    : null,
                  // 行高拖拽手柄（底边缘，PointerEvent 支持鼠标与触控；多选行时联动统一行高）
                  mountResizeHandlesRow
                    ? h('span', {
                      className: 'sw-utbl-row-hdl',
                      title: '拖动调整行高（框选多行时同步统一行高）',
                      style: { touchAction: 'none' },
                      onPointerDown: (e: PointerEvent) => rowActRef.current.onRowResizePointerDown(bottomRowIdx, e),
                      onMouseDown: (e: { preventDefault(): void; stopPropagation(): void }) => {
                        e.preventDefault()
                        e.stopPropagation()
                      },
                      onClick: (e: { stopPropagation(): void }) => { e.stopPropagation() },
                    })
                    : null,
                  renderFormulaRefRing(refHl),
                  isAnchor && !isMultiCellSelected && !rangeSelectMode
                    ? renderTableFillHandle(() => rowActRef.current.startFillDrag(ri, ci))
                    : null,
                )
              }),
            )
            rowVNodeCacheRef.current.set(ri, {
              globalSig: tableGlobalRowSig,
              dataSig: rowDataSig,
              uiSig: rowUiSig,
              vnode: trNode,
            })
            return trNode
          }
          const spacerColSpan = totalCols + (fx.showCoords ? 1 : 0)
          const out: unknown[] = []
          for (let si = 0; si < rowWindow.segments.length; si += 1) {
            const seg = rowWindow.segments[si]
            if (seg.kind === 'spacer') {
              out.push(h('tr', {
                key: props.tableId + '-vs-' + String(si),
                className: 'sw-utbl-vspacer',
                'aria-hidden': 'true',
              },
                h('td', {
                  colSpan: spacerColSpan,
                  style: { height: String(seg.height) + 'px', padding: 0, border: 'none' },
                }),
              ))
            } else {
              for (let ri = seg.start; ri <= seg.end; ri += 1) {
                out.push(renderTableRow(ri))
              }
            }
          }
          return out
        })()),
      ),
      h('span', {
        className: 'sw-utbl-resize-e',
        title: '拖动等比缩放整表总宽度',
        style: { touchAction: 'none' },
        onPointerDown: (e: PointerEvent) => startTableResize('table-e', e),
      }),
      h('span', {
        className: 'sw-utbl-resize-s',
        title: '拖动等比缩放整表总高度',
        style: { touchAction: 'none' },
        onPointerDown: (e: PointerEvent) => startTableResize('table-s', e),
      }),
      h('span', {
        className: 'sw-utbl-resize-se',
        title: '拖动同时等比缩放整表宽度与高度',
        style: { touchAction: 'none' },
        onPointerDown: (e: PointerEvent) => startTableResize('table-se', e),
      }),
      resizeTip != null
        ? h('div', { className: 'sw-utbl-resize-tip', 'aria-live': 'polite' }, resizeTip)
        : null,
      ),
    ),
    scrollHint.right
      ? h('div', { className: 'sw-utbl-scroll-tip', 'aria-hidden': 'true' }, '右滑查看其余列 →')
      : null,
    h(TableSelectionStatsBar, { stats: fx.selStats }),
    ),
  )
}
