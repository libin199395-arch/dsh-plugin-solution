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
import {
  TableExcelActions,
  TableFormulaBar,
  TableSelectionStatsBar,
  formulaErrorTooltip,
  renderFormulaRefRing,
  renderTableFillHandle,
  swapRowFormulas,
  useTableFormulaController,
} from './table-formula-bar.js'
import {
  contrastTextColorForBg,
  extractCellAlign,
  extractCellBorders,
  extractCellFont,
  extractCellFontSize,
  extractCellShading,
  extractCellVAlign,
  parseTableMerges,
  setCellAlign,
  setCellBorders,
  setCellFont,
  setCellFontSize,
  setCellShading,
  setCellVAlign,
  type CellBorderSide,
  type CellBorderValue,
  type TableCellAlign,
  type TableCellBorders,
  type TableCellVAlign,
  type TableColAlign,
} from '../tablemerge.js'
import { domToInlineMd } from './blockparse.js'
import { cellBorderStylesOf, cssFontFamily, parseInlineRichRuns, tableBorderStylesOf } from './doc-render.js'
import {
  ColorSwatchDropdown,
  FontColorPickerButton,
  FontSizeSelect,
  ToolbarDropdown,
  ToolbarSelect,
  renderFormVarMenuItems,
  type FormVarMenuField,
} from './unified-toolbar.js'
import { computeCellRectRange, stepRangeSelection } from './touch-gestures.js'
import { isModKey, shortcutKeyOf, stepFontSizePt, stripInlineMarkdownFormatting, toggleTextareaWrap } from './editor-shortcuts.js'
import {
  applyTsvPasteToTable,
  computeTableWidthPct,
  deleteMdTableCols,
  deleteMdTableRows,
  distributeTableColsWidth,
  equalizeTableRowsHeight,
  insertMdTableCol,
  insertMdTableRow,
  isMergeLeftCell,
  isMergeUpCell,
  parseTsvClipboard,
  scaleTableColWidths,
  scaleTableRowHeights,
  setTableColsWidth,
  setTableRowsHeight,
  updateTableColWidth,
  updateTableRowHeight,
  type MdTable,
  type MdTableAlign,
  type MdTableStyle,
} from './mdtable.js'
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

const DEFAULT_TABLE_WIDTH_CM = 14.6

const TABLE_STYLE_OPTIONS: Array<{ value: '' | MdTableStyle; label: string }> = [
  { value: '', label: '框线:默认' },
  { value: 'doubleOuter', label: '外双内单' },
  { value: 'grid', label: '全网格' },
  { value: 'threeLine', label: '三线表' },
  { value: 'borderless', label: '无边框' },
]

const TABLE_FONT_OPTIONS: Array<{ value: string; label: string }> = [
  { value: '', label: '字体:默认' },
  { value: '宋体', label: '宋体' },
  { value: '仿宋', label: '仿宋' },
  { value: '仿宋_GB2312', label: '仿宋_GB2312' },
  { value: '黑体', label: '黑体' },
  { value: '楷体', label: '楷体' },
  { value: '楷体_GB2312', label: '楷体_GB2312' },
  { value: '微软雅黑', label: '微软雅黑' },
  { value: '等线', label: '等线' },
  { value: 'Times New Roman', label: 'Times New Roman' },
]

const TABLE_FONT_SIZE_OPTIONS: Array<{ value: string; label: string }> = [
  { value: '', label: '字号:默认' },
  { value: '7.5', label: '六号 7.5pt' },
  { value: '9', label: '小五 9pt' },
  { value: '10', label: '10pt' },
  { value: '10.5', label: '五号 10.5pt' },
  { value: '11', label: '11pt' },
  { value: '12', label: '小四 12pt' },
  { value: '14', label: '四号 14pt' },
  { value: '15', label: '小三 15pt' },
  { value: '16', label: '三号 16pt' },
  { value: '18', label: '小二 18pt' },
  { value: '20', label: '20pt' },
  { value: '22', label: '二号 22pt' },
]

const TABLE_SIZE_SELECT_OPTIONS = TABLE_FONT_SIZE_OPTIONS
  .filter((o) => o.value !== '')
  .map((o) => ({ pt: Number(o.value), label: o.label }))

function escapeHtmlText(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function normalizeTableCellMd(s: string): string {
  return String(s ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/&nbsp;/gi, ' ')
    .replace(/\u00a0/g, ' ')
}

/** 行内 Markdown → contentEditable HTML（支持加粗/斜体/下划线/删除线/颜色与换行，完整保留空格） */
export function tableCellMdToHtml(md: string): string {
  if (md === '') return ''
  const normalized = normalizeTableCellMd(md)
  const runs = parseInlineRichRuns(normalized)
  let html = ''
  for (const r of runs) {
    if (r.text === '') continue
    let chunk = escapeHtmlText(r.text).replace(/\r?\n/g, '<br>')
    if (r.strike === true) chunk = '<s>' + chunk + '</s>'
    if (r.underline === true) chunk = '<u>' + chunk + '</u>'
    if (r.italic === true) chunk = '<em>' + chunk + '</em>'
    if (r.bold === true) chunk = '<strong>' + chunk + '</strong>'
    if (r.color != null && r.color !== '') chunk = '<span style="color:' + r.color + '">' + chunk + '</span>'
    html += chunk
  }
  return html
}

function placeCaretAtEnd(el: HTMLElement): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return
  const sel = window.getSelection()
  if (sel == null) return
  const range = document.createRange()
  range.selectNodeContents(el)
  range.collapse(false)
  sel.removeAllRanges()
  sel.addRange(range)
}

function TableCellEditable(props: {
  cellKey: string
  initialMd: string
  style?: Record<string, string | number>
  multiSelected?: boolean
  editorRef: (el: HTMLDivElement | null) => void
  onChangeMd: (nextMd: string) => void
  onFocus?: () => void
  onBlurCommit?: (curMd: string) => void
  onSelectionSync: () => void
  onTsvPaste: (tsv: string[][]) => void
  onKeyDown: (e: {
    key: string
    code?: string
    ctrlKey: boolean
    metaKey: boolean
    altKey: boolean
    shiftKey: boolean
    preventDefault(): void
    stopPropagation(): void
  }) => void
}): unknown {
  const elRef = useRef<HTMLDivElement | null>(null)
  const lastMdRef = useRef<string>('\u0000__init__')
  const lastKeyRef = useRef<string>('')

  useEffect(() => {
    const el = elRef.current
    if (el == null) return
    const normInit = normalizeTableCellMd(props.initialMd)
    if (lastKeyRef.current !== props.cellKey) {
      el.innerHTML = tableCellMdToHtml(props.initialMd)
      lastKeyRef.current = props.cellKey
      lastMdRef.current = normInit
      return
    }
    if (lastMdRef.current !== normInit) {
      // 正在该单元格内键入时，仅当 DOM 规范化结果已与传入 initialMd 完全一致（含空格）才跳过覆写，既防跳光标又不吞空格编辑
      const isActive = typeof document !== 'undefined' && document.activeElement === el
      if (isActive && normalizeTableCellMd(domToInlineMd(el)) === normInit) {
        lastMdRef.current = normInit
        return
      }
      el.innerHTML = tableCellMdToHtml(props.initialMd)
      lastMdRef.current = normInit
      if (isActive) placeCaretAtEnd(el)
    }
  }, [props.cellKey, props.initialMd])

  const emit = (): void => {
    const el = elRef.current
    if (el == null) return
    const next = normalizeTableCellMd(domToInlineMd(el))
    if (next !== lastMdRef.current) {
      lastMdRef.current = next
      props.onChangeMd(next)
    }
  }

  return h('div', {
    ref: (el: HTMLDivElement | null) => {
      elRef.current = el
      props.editorRef(el)
    },
    className: 'sw-be-rich',
    style: props.style,
    contentEditable: true,
    suppressContentEditableWarning: true,
    onFocus: () => props.onFocus?.(),
    onInput: () => {
      emit()
      props.onSelectionSync()
    },
    onBlur: () => {
      const el = elRef.current
      if (el != null && props.onBlurCommit != null) {
        const cur = normalizeTableCellMd(domToInlineMd(el))
        lastMdRef.current = cur
        props.onBlurCommit(cur)
        return
      }
      emit()
    },
    onKeyUp: () => props.onSelectionSync(),
    onMouseUp: () => props.onSelectionSync(),
    onPaste: (e: { preventDefault(): void; clipboardData?: DataTransfer | null }) => {
      const raw = e.clipboardData?.getData('text/plain') ?? ''
      if (raw === '') return
      // 检测来自 Excel / WPS 的多格 TSV（含 Tab 或多行）
      if (raw.includes('\t')) {
        const tsv = parseTsvClipboard(raw)
        if (tsv.length > 0 && (tsv.length > 1 || (tsv[0]?.length ?? 0) > 1)) {
          e.preventDefault()
          props.onTsvPaste(tsv)
          return
        }
      }
      e.preventDefault()
      let ok = false
      try {
        if (typeof document !== 'undefined' && typeof document.execCommand === 'function') {
          ok = document.execCommand('insertText', false, raw)
        }
      } catch { ok = false }
      if (!ok && typeof window !== 'undefined' && typeof document !== 'undefined') {
        const sel = window.getSelection()
        if (sel != null && sel.rangeCount > 0) {
          const range = sel.getRangeAt(0)
          range.deleteContents()
          const tn = document.createTextNode(raw)
          range.insertNode(tn)
          range.setStartAfter(tn)
          range.collapse(true)
          sel.removeAllRanges()
          sel.addRange(range)
        }
      }
      emit()
    },
    onKeyDown: (e: {
      key: string
      code?: string
      ctrlKey: boolean
      metaKey: boolean
      altKey: boolean
      shiftKey: boolean
      preventDefault(): void
      stopPropagation(): void
    }) => {
      if (isModKey(e) && props.multiSelected !== true) {
        const k = shortcutKeyOf(e)
        if (!e.shiftKey && (k === 'b' || k === 'i' || k === 'u')) {
          e.preventDefault()
          e.stopPropagation()
          const cmd = k === 'b' ? 'bold' : k === 'i' ? 'italic' : 'underline'
          try { document.execCommand(cmd, false) } catch { /* ignore */ }
          emit()
          props.onSelectionSync()
          return
        }
        if (e.shiftKey && k === 'x') {
          e.preventDefault()
          e.stopPropagation()
          try { document.execCommand('strikeThrough', false) } catch { /* ignore */ }
          emit()
          props.onSelectionSync()
          return
        }
        if (!e.shiftKey && k === '\\') {
          e.preventDefault()
          e.stopPropagation()
          try { document.execCommand('removeFormat', false) } catch { /* ignore */ }
          emit()
          props.onSelectionSync()
          return
        }
      }
      props.onKeyDown(e)
    },
  })
}

/**
 * 纯函数：向 Markdown 表格指定单元格插入变量/文本令牌（严格保留单元格样式前缀，如对齐/底纹/字号/框线）；
 * 给出 `sel` 时在选区/光标处插入并替换选区，未给时追加到单元格正文末尾。
 */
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
  /** 是否启用相邻同名格自动纵向合并（默认 `true`，与正文预览/Word 出稿一致；封面/配套材料自由排版传 `false`） */
  autoMerge?: boolean
  onOpenModal?: () => void
  onRemove?: () => void
  onDone?: () => void
  onSave?: () => void
}

const PT_PER_CM = 28.3465

export function UnifiedTableGrid(props: UnifiedTableGridProps): unknown {
  const { table, format } = props
  const refContentWidthCm = props.contentWidthCm != null && Number.isFinite(props.contentWidthCm) && props.contentWidthCm > 0
    ? props.contentWidthCm
    : DEFAULT_TABLE_WIDTH_CM
  const autoMerge = props.autoMerge !== false
  const rawRows = useMemo(() => [table.headers, ...table.rows], [table.headers, table.rows])
  const merged = useMemo(() => parseTableMerges(rawRows, { auto: autoMerge }), [rawRows, autoMerge])
  const cells = merged.cells
  const totalRows = cells.length
  const totalCols = Math.max(1, table.headers.length)

  const [anchor, setAnchor] = useState<{ r: number; c: number }>(() => props.initialCell ?? { r: 0, c: 0 })
  const [extent, setExtent] = useState<{ r: number; c: number }>(() => props.initialCell ?? { r: 0, c: 0 })
  const [rangeSelectMode, setRangeSelectMode] = useState(false)
  const [rangeAwaitingEnd, setRangeAwaitingEnd] = useState(false)
  const [scrollHint, setScrollHint] = useState<{ left: boolean; right: boolean }>({ left: false, right: false })
  const [fmtState, setFmtState] = useState({ bold: false, italic: false, underline: false, strike: false })
  const [resizeTip, setResizeTip] = useState<string | null>(null)
  const [rowHeightInput, setRowHeightInput] = useState<string>('24')
  const [colWidthInput, setColWidthInput] = useState<string>('3.00')
  const [varMenuOpen, setVarMenuOpen] = useState(false)
  const [varQuery, setVarQuery] = useState('')
  const [collapsedVarGroups, setCollapsedVarGroups] = useState<Record<string, boolean>>({})
  const draggingRef = useRef(false)
  const cellRefs = useRef<Map<string, HTMLDivElement>>(new Map())
  const savedCellRangeRef = useRef<{ key: string; range: Range } | null>(null)
  const savedCellColorRangeRef = useRef<{ key: string; range: Range } | null>(null)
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

  const focusCell = (r: number, c: number): void => {
    const rr = Math.max(0, Math.min(totalRows - 1, r))
    const cc = Math.max(0, Math.min(totalCols - 1, c))
    let tr = rr
    let tc = cc
    while (tc > 0 && cells[tr]?.[tc]?.merged === true) tc -= 1
    while (tr > 0 && cells[tr]?.[tc]?.vmerge === 'continue') tr -= 1
    setAnchor({ r: tr, c: tc })
    setExtent({ r: tr, c: tc })
    const applyFocus = (): void => {
      const el = cellRefs.current.get(cellKey(tr, tc))
      if (el != null) {
        el.focus({ preventScroll: true })
        placeCaretAtEnd(el)
      }
    }
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(applyFocus)
    else applyFocus()
  }

  const refreshFmt = (): void => {
    if (typeof document === 'undefined' || typeof document.queryCommandState !== 'function') return
    try {
      setFmtState({
        bold: document.queryCommandState('bold'),
        italic: document.queryCommandState('italic'),
        underline: document.queryCommandState('underline'),
        strike: document.queryCommandState('strikeThrough'),
      })
    } catch { /* ignore */ }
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

  const EXPLICIT_MERGE_UP_RE = /^[【〖](?:合并|合并上|合并↑|向上合并|纵向合并)[】〗]$/
  const rebuildRawWithMeta = (prevRaw: string, nextBodyMd: string, isHeaderRow: boolean): string => {
    const { shading, text: afterShading } = extractCellShading(prevRaw)
    const { vAlign, text: afterVAlign } = extractCellVAlign(afterShading)
    const { align, text: afterAlign } = extractCellAlign(afterVAlign)
    const { font, text: afterFont } = extractCellFont(afterAlign)
    const { fontSize, text: afterFontSize } = extractCellFontSize(afterFont)
    const { borders, text: prevClean } = extractCellBorders(afterFontSize)
    let body = nextBodyMd
    if (isHeaderRow && /[【〖]不合并[】〗]/.test(prevClean) && !/[【〖]不合并[】〗]/.test(body)) {
      body = body + '【不合并】'
    }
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
    const g = cloneGrid()
    const prevRaw = getRawCell(g, r, c)
    const cellMd = nextInlineMd.replace(/\r?\n/g, '<br>')
    const nextRaw = rebuildRawWithMeta(prevRaw, cellMd, r === 0)
    let changed = nextRaw !== prevRaw
    if (changed) setRawCell(g, r, c, nextRaw)

    // 纵向合并首格改字：同步更新下方自动合并的同名重复格（显式【合并上】保持原样不动），防止改字后合并裂开
    const curCell = cells[r]?.[c]
    if (curCell?.vmerge === 'restart') {
      let span = 1
      while (cells[r + span]?.[c]?.vmerge === 'continue') span += 1
      if (span > 1) {
        for (let rr = r + 1; rr < r + span; rr += 1) {
          const subRaw = getRawCell(g, rr, c)
          const { text: s1 } = extractCellShading(subRaw)
          const { text: s2 } = extractCellVAlign(s1)
          const { text: s3 } = extractCellAlign(s2)
          const { text: s3b } = extractCellFont(s3)
          const { text: s4 } = extractCellFontSize(s3b)
          const { text: subClean } = extractCellBorders(s4)
          if (EXPLICIT_MERGE_UP_RE.test(subClean.trim())) continue
          const nextSubRaw = rebuildRawWithMeta(subRaw, cellMd, false)
          if (nextSubRaw !== subRaw) {
            setRawCell(g, rr, c, nextSubRaw)
            changed = true
          }
        }
      }
    }

    if (!changed) return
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

  if (props.cmdRef != null) {
    props.cmdRef.current = { insertTextAtActiveCell }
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

  const execSingleCellFmt = (cmd: 'bold' | 'italic' | 'underline' | 'strikeThrough'): void => {
    const el = cellRefs.current.get(cellKey(anchor.r, anchor.c))
    if (el == null) return
    if (typeof document !== 'undefined' && document.activeElement !== el) el.focus({ preventScroll: true })
    try { document.execCommand(cmd, false) } catch { /* ignore */ }
    updateCellText(anchor.r, anchor.c, domToInlineMd(el))
    refreshFmt()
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

  const canMerge = (maxR > minR && minR >= 1) || maxC > minC
  const mergeSelected = (): void => {
    if (!canMerge) return
    const g = cloneGrid()
    const effMaxR = minR === 0 ? 0 : maxR
    const texts: string[] = []
    let firstShading: string | undefined
    let firstVAlign: TableCellVAlign | undefined
    let firstAlign: TableCellAlign | undefined
    let firstFont: string | undefined
    let firstFontSize: number | undefined
    let firstBorders: TableCellBorders | undefined
    for (let r = minR; r <= effMaxR; r += 1) {
      for (let c = minC; c <= maxC; c += 1) {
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
        const clean = text.trim()
        if (clean !== '' && !/^[【〖](?:合并|合并上|合并左)/.test(clean)) texts.push(clean)
      }
    }
    let joined = texts.join(' ')
    if (firstVAlign != null) joined = setCellVAlign(joined, firstVAlign)
    if (firstAlign != null) joined = setCellAlign(joined, firstAlign)
    if (firstFont != null) joined = setCellFont(joined, firstFont)
    if (firstFontSize != null) joined = setCellFontSize(joined, firstFontSize)
    if (firstShading != null) joined = setCellShading(joined, firstShading)
    if (firstBorders != null) joined = setCellBorders(joined, firstBorders)
    setRawCell(g, minR, minC, joined)
    for (let r = minR; r <= effMaxR; r += 1) {
      for (let c = minC; c <= maxC; c += 1) {
        if (r === minR && c === minC) continue
        if (c > minC) setRawCell(g, r, c, '【合并左】')
        else setRawCell(g, r, c, '【合并上】')
      }
    }
    props.onChange(g)
    setAnchor({ r: minR, c: minC })
    setExtent({ r: minR, c: minC })
    if (rangeSelectMode) exitRangeSelectMode()
  }

  const splitSelected = (): void => {
    const g = cloneGrid()
    const ancCell = cells[anchor.r]?.[anchor.c]
    const spanC = Math.max(1, Number(ancCell?.colspan) || 1)
    let spanR = 1
    if (ancCell?.vmerge === 'restart') {
      while (cells[anchor.r + spanR]?.[anchor.c]?.vmerge === 'continue') spanR += 1
    }
    const r0 = Math.min(minR, anchor.r)
    const r1 = Math.max(maxR, anchor.r + spanR - 1)
    const c0 = Math.min(minC, anchor.c)
    const c1 = Math.max(maxC, anchor.c + spanC - 1)
    let changed = false
    const autoMergedCols = new Set<number>()
    for (let r = r0; r <= r1; r += 1) {
      for (let c = c0; c <= c1; c += 1) {
        const cur = getRawCell(g, r, c).trim()
        if (/^[【〖](?:合并|合并上|合并左)/.test(cur)) {
          setRawCell(g, r, c, '')
          changed = true
        } else if (autoMerge && cells[r]?.[c]?.vmerge != null) {
          autoMergedCols.add(c)
        }
      }
    }
    if (!changed && autoMergedCols.size > 0) {
      for (const c of autoMergedCols) {
        const headRaw = getRawCell(g, 0, c)
        if (!/[【〖]不合并[】〗]/.test(headRaw)) {
          setRawCell(g, 0, c, headRaw + '【不合并】')
          changed = true
        }
        const headText = cells[r0]?.[c]?.text ?? ''
        for (let rr = r0 + 1; rr <= r1; rr += 1) {
          const subRaw = getRawCell(g, rr, c)
          const { text: s1 } = extractCellShading(subRaw)
          const { text: s2 } = extractCellVAlign(s1)
          const { text: s3 } = extractCellAlign(s2)
          const { text: s3b } = extractCellFont(s3)
          const { text: s4 } = extractCellFontSize(s3b)
          const { text: subClean } = extractCellBorders(s4)
          if (/^(?:—|－|-|–)$/.test(subClean.trim()) && headText !== '') {
            setRawCell(g, rr, c, rebuildRawWithMeta(subRaw, headText, false))
            changed = true
          }
        }
      }
      const msg = '已取消本列自动同名合并，各行已拆分独立编辑'
      setResizeTip(msg)
      if (typeof window !== 'undefined') {
        window.setTimeout(() => setResizeTip((cur) => (cur === msg ? null : cur)), 2800)
      }
    }
    if (changed) props.onChange(g)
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
  const tblLine = format?.table.lineSpacing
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

  const getSelectionBoxes = (): { selR0: number; selR1: number; selC0: number; selC1: number; owners: Map<string, CellBox> } => {
    let selR0 = minR
    let selR1 = maxR
    let selC0 = minC
    let selC1 = maxC
    const owners = new Map<string, CellBox>()
    for (let r = minR; r <= maxR; r += 1) {
      for (let c = minC; c <= maxC; c += 1) {
        const o = ownerOf(r, c)
        if (o == null) continue
        owners.set(cellKey(o.r, o.c), o)
        if (o.r0 < selR0) selR0 = o.r0
        if (o.r1 > selR1) selR1 = o.r1
        if (o.c0 < selC0) selC0 = o.c0
        if (o.c1 > selC1) selC1 = o.c1
      }
    }
    return { selR0, selR1, selC0, selC1, owners }
  }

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

  const colWidths = table.colWidths != null && table.colWidths.length >= totalCols ? table.colWidths.slice(0, totalCols) : null
  const colWidthSum = colWidths != null ? colWidths.reduce((a, b) => a + Math.max(0.5, b), 0) : 0
  const colWidthPcts = colWidths != null && colWidthSum > 0
    ? colWidths.map((w) => ((Math.max(0.5, w) / colWidthSum) * 100).toFixed(2) + '%')
    : null
  const tableWidthPct = computeTableWidthPct(colWidths, refContentWidthCm)
  const hasCustomDims = colWidths != null || (table.rowHeights != null && table.rowHeights.some((x) => x != null && x > 0))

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

    // 基线行高（pt）：使用未缩放 CSS px（offsetHeight）结合已有 rowHeights
    const trEls = tblEl != null ? Array.from(tblEl.querySelectorAll('tbody > tr')) : []
    const baseRowPts: number[] = Array.from({ length: totalRows }, (_, ri) => {
      const tr = trEls[ri] as HTMLElement | undefined
      const cssH = tr != null && tr.offsetHeight > 0
        ? tr.offsetHeight
        : ((tr?.getBoundingClientRect().height ?? 28) / domScale)
      const domPt = Math.max(14, Math.round(cssH * 0.75 * 10) / 10)
      const existing = table.rowHeights?.[ri]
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

  const selRangeBox = getSelectionBoxes()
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
    const trEls = tblEl != null ? Array.from(tblEl.querySelectorAll('tbody > tr')) : []
    return Array.from({ length: totalRows }, (_, ri) => {
      const tr = trEls[ri] as HTMLElement | undefined
      const cssH = tr != null && tr.offsetHeight > 0
        ? tr.offsetHeight
        : ((tr?.getBoundingClientRect().height ?? 32) / domScale)
      return Math.round(Math.max(18, Math.min(360, cssH * 0.75)) * 10) / 10
    })
  }

  useEffect(() => {
    const firstR = selRangeBox.selR0
    const storedRow = table.rowHeights?.[firstR]
    if (storedRow != null && Number.isFinite(storedRow) && storedRow > 0) {
      setRowHeightInput(String(Math.round(storedRow * 10) / 10))
    } else {
      const tblEl = tableRef.current
      const tr = tblEl?.querySelectorAll('tbody > tr')?.[firstR] as HTMLElement | undefined
      const domScale = getDomScale()
      const cssH = tr != null && tr.offsetHeight > 0
        ? tr.offsetHeight
        : ((tr?.getBoundingClientRect().height ?? 32) / domScale)
      const pt = Math.round(Math.max(18, Math.min(360, cssH * 0.75)) * 10) / 10
      setRowHeightInput(String(pt))
    }
    const firstC = selRangeBox.selC0
    const curColCm = colWidths != null && colWidths[firstC] > 0
      ? colWidths[firstC]
      : Math.round((refContentWidthCm / Math.max(1, totalCols)) * 100) / 100
    setColWidthInput(curColCm.toFixed(2))
  }, [selRangeBox.selR0, selRangeBox.selR1, selRangeBox.selC0, selRangeBox.selC1, table.rowHeights, table.colWidths, totalCols, refContentWidthCm])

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
    },
      h('div', {
        style: { minWidth: '216px', padding: '4px 6px', display: 'flex', flexDirection: 'column', gap: '8px' },
        onMouseDown: stopOnly,
        onClick: stopOnly,
      },
        // 行高区
        h('div', { style: { display: 'flex', flexDirection: 'column', gap: '4px' } },
          h('div', { style: { fontSize: '11px', color: '#475569', fontWeight: 600 } },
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
              style: { width: '92px', height: '24px', padding: '0 6px', fontSize: '12px', border: '1px solid #cbd5e1', borderRadius: '4px', boxSizing: 'border-box' },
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
        h('div', { style: { height: '1px', background: '#e2e8f0' } }),
        // 列宽区
        h('div', { style: { display: 'flex', flexDirection: 'column', gap: '4px' } },
          h('div', { style: { fontSize: '11px', color: '#475569', fontWeight: 600 } },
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
              style: { width: '92px', height: '24px', padding: '0 6px', fontSize: '12px', border: '1px solid #cbd5e1', borderRadius: '4px', boxSizing: 'border-box' },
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
      h('div', { style: { height: '1px', background: '#e2e8f0', margin: '3px 0' } }),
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
  const usePortalBar = !isModal && props.toolbarPortalTarget != null
  const btnCls = isModal ? 'sw-mini' : 'sw-be-btn'
  const sepCls = isModal ? 'sw-edbar-sep' : 'sw-be-sep'
  // 接入外部顶部固定功能区时渲染为单行 .sw-ribbon-bar；否则回落吸顶条
  const toolbarCls = isModal ? 'sw-tbl-bar' : (usePortalBar ? 'sw-ribbon-bar sw-utbl-ribbon' : (props.barCls ?? 'sw-be-tbl-sticky'))

  const curStyleVal = table.tableStyle ?? ''
  const ancOwner = ownerOf(anchor.r, anchor.c)
  const curCellFont = cells[ancOwner?.r ?? anchor.r]?.[ancOwner?.c ?? anchor.c]?.font ?? ''
  const hasCustomFontOpt = curCellFont !== '' && !TABLE_FONT_OPTIONS.some((o) => o.value === curCellFont)
  const curCellFontSize = cells[anchor.r]?.[anchor.c]?.fontSize
  const isMultiCellSelected = selRangeBox.selR1 > selRangeBox.selR0 || selRangeBox.selC1 > selRangeBox.selC0

  const extractCleanCellBody = (raw: string): string => {
    const { text: s1 } = extractCellShading(raw)
    const { text: s2 } = extractCellVAlign(s1)
    const { text: s3 } = extractCellAlign(s2)
    const { text: s3b } = extractCellFont(s3)
    const { text: s4 } = extractCellFontSize(s3b)
    const { text: clean } = extractCellBorders(s4)
    return clean.replace(/[【〖]不合并[】〗]/g, '').trim()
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
      const el = cellRefs.current.get(cellKey(anchor.r, anchor.c))
      if (el == null) return
      if (typeof document !== 'undefined' && document.activeElement !== el) el.focus({ preventScroll: true })
      try { document.execCommand('removeFormat', false) } catch { /* ignore */ }
      updateCellText(anchor.r, anchor.c, domToInlineMd(el))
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

  const stepSelectedFontSize = (delta: 1 | -1): void => {
    const basePt = curCellFontSize ?? effSizePt ?? 10.5
    const nextPt = stepFontSizePt(basePt, delta)
    setSelectedFontSize(String(nextPt))
  }

  const handleTableContainerKeyDown = (e: {
    key: string
    code?: string
    ctrlKey: boolean
    metaKey: boolean
    altKey: boolean
    shiftKey: boolean
    target: unknown
    preventDefault(): void
    stopPropagation(): void
  }): void => {
    const tag = ((e.target as HTMLElement | null)?.tagName ?? '').toUpperCase()
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return
    if (e.altKey && (e.key === '=' || e.key === '+')) {
      e.preventDefault()
      e.stopPropagation()
      fx.handleAutoSum()
      return
    }
    if (!isModKey(e)) return
    const k = shortcutKeyOf(e)
    if (!e.shiftKey && k === 'b') { e.preventDefault(); execCellFmt('bold'); return }
    if (!e.shiftKey && k === 'i') { e.preventDefault(); execCellFmt('italic'); return }
    if (!e.shiftKey && k === 'u') { e.preventDefault(); execCellFmt('underline'); return }
    if (e.shiftKey && k === 'x') { e.preventDefault(); execCellFmt('strikeThrough'); return }
    if (!e.shiftKey && k === '\\') { e.preventDefault(); clearSelectedCellFormatting(); return }
    if (!e.shiftKey && k === 'l') { e.preventDefault(); setSelectedAlign('left'); return }
    if (!e.shiftKey && k === 'e') { e.preventDefault(); setSelectedAlign('center'); return }
    if (!e.shiftKey && k === 'r') { e.preventDefault(); setSelectedAlign('right'); return }
    if (!e.shiftKey && k === ']') { e.preventDefault(); stepSelectedFontSize(1); return }
    if (!e.shiftKey && k === '[') { e.preventDefault(); stepSelectedFontSize(-1); return }
  }

  const renderStyleAndSizeSelects = (keyPrefix: string): unknown[] => [
    h(ToolbarSelect, {
      key: keyPrefix + '-bdr',
      btnClassName: btnCls,
      compact: !isModal,
      style: { height: isModal ? '24px' : '22px', maxWidth: '94px' },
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
      h('div', { style: { height: '1px', background: '#e2e8f0', margin: '3px 0' } }),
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
      compact: !isModal,
      style: { height: isModal ? '24px' : '22px', maxWidth: '104px' },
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
      defaultLabel: '字号:默认',
      ariaLabel: '单元格字号',
      title: '单元格字号（Ctrl+[ / Ctrl+] 步进）',
      compact: !isModal,
      style: { height: isModal ? '24px' : '22px' },
      onChange: (size) => setSelectedFontSize(size != null ? String(size) : ''),
    }),
  ]

  const renderExcelActions = (keyPrefix: string): unknown => h(TableExcelActions, {
    key: keyPrefix + '-xlsx', table, btnClassName: btnCls,
    onImportTable: (imp) => props.onChange({ ...table, headers: imp.headers, aligns: imp.aligns, rows: imp.rows, formulas: imp.formulas }),
  })

  const renderModalToolbarItems = (): unknown[] => [
    h('button', { key: 'ra', type: 'button', className: btnCls, title: '在当前行上方插入新行', onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(), onClick: () => insertRowAt(minR - 1) }, '+上方插行'),
    h('button', { key: 'rb', type: 'button', className: btnCls, title: '在当前行下方插入新行', onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(), onClick: () => insertRowAt(Math.max(0, maxR)) }, '+下方插行'),
    h('button', { key: 'rd', type: 'button', className: btnCls + ' danger', disabled: table.rows.length <= 1, title: '删除选中行', onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(), onClick: deleteSelectedRows }, '删行'),
    h('span', { key: 's1', className: sepCls }),
    h('button', { key: 'cl', type: 'button', className: btnCls, title: '在当前列左侧插入新列', onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(), onClick: () => insertColAt(minC) }, '+左侧插列'),
    h('button', { key: 'cr', type: 'button', className: btnCls, title: '在当前列右侧插入新列', onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(), onClick: () => insertColAt(maxC + 1) }, '+右侧插列'),
    h('button', { key: 'cd', type: 'button', className: btnCls + ' danger', disabled: table.headers.length <= 1, title: '删除选中列', onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(), onClick: deleteSelectedCols }, '删列'),
    h('span', { key: 's2', className: sepCls }),
    h('button', {
      key: 'rng',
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
    }, rangeSelectMode ? (rangeAwaitingEnd ? '连选多格·选终点' : '连选多格·选起点') : '连选多格'),
    h('button', { key: 'mg', type: 'button', className: btnCls, disabled: !canMerge, title: canMerge ? '合并选中的单元格' : '拖拽、Shift+点击或开启「连选多格」框选多格后合并', onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(), onClick: mergeSelected }, '合并单元格'),
    h('button', { key: 'sp', type: 'button', className: btnCls, title: '拆分当前/选中区域的合并格', onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(), onClick: splitSelected }, '拆分'),
    h('span', { key: 's3', className: sepCls }),
    h(ColorSwatchDropdown, {
      key: 'shd',
      mode: 'shading',
      color: curCellShading,
      btnClassName: btnCls,
      title: '设置选中单元格底纹色',
      onSelectColor: (hex) => setSelectedShading(hex.replace(/^#/, '')),
      onClearColor: () => setSelectedShading(''),
    }),
    h(FontColorPickerButton, {
      key: 'fcol',
      btnClassName: btnCls,
      title: '单元格文字颜色',
      onBeforeOpen: saveCellColorSelection,
      onSelectColor: (hex) => execCellColor(hex),
      onClearColor: () => execCellColor(null),
    }),
    h('button', { key: 'fb', type: 'button', className: btnCls + (fmtState.bold ? ' on' : ''), style: { fontWeight: 700 }, title: '加粗（Ctrl+B）', onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(), onClick: () => execCellFmt('bold') }, 'B'),
    h('button', { key: 'fi', type: 'button', className: btnCls + (fmtState.italic ? ' on' : ''), style: { fontStyle: 'italic' }, title: '斜体（Ctrl+I）', onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(), onClick: () => execCellFmt('italic') }, 'I'),
    h('button', { key: 'fu', type: 'button', className: btnCls + (fmtState.underline ? ' on' : ''), style: { textDecoration: 'underline' }, title: '下划线（Ctrl+U）', onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(), onClick: () => execCellFmt('underline') }, 'U'),
    h('button', { key: 'fs', type: 'button', className: btnCls + (fmtState.strike ? ' on' : ''), style: { textDecoration: 'line-through' }, title: '删除线（Ctrl+Shift+X）', onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(), onClick: () => execCellFmt('strikeThrough') }, 'S'),
    h('span', { key: 's4', className: sepCls }),
    ...(['left', 'center', 'right'] as TableCellAlign[]).map((al) => h('button', {
      key: 'tal-' + al,
      type: 'button',
      className: btnCls + (curCellAlign === al ? ' on' : ''),
      title: al === 'left' ? '单元格左对齐（Ctrl+L）' : al === 'center' ? '单元格居中（Ctrl+E）' : '单元格右对齐（Ctrl+R）',
      onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(),
      onClick: () => setSelectedAlign(al),
    }, al === 'left' ? '左' : al === 'center' ? '中' : '右')),
    h('span', { key: 's4b', className: sepCls }),
    ...(['top', 'center', 'bottom'] as TableCellVAlign[]).map((va) => h('button', {
      key: 'tval-' + va,
      type: 'button',
      className: btnCls + (curCellVAlign === va ? ' on' : ''),
      title: va === 'top' ? '单元格靠顶对齐' : va === 'center' ? '单元格垂直居中' : '单元格靠底对齐',
      onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(),
      onClick: () => setSelectedVAlign(va),
    }, va === 'top' ? '顶' : va === 'center' ? '垂中' : '底')),
    h('span', { key: 's5', className: sepCls }),
    ...renderStyleAndSizeSelects('m'),
    h('span', { key: 's6', className: sepCls }),
    renderDimensionsDropdown('m'),
    h('span', { key: 's6x', className: sepCls }),
    renderExcelActions('m'),
    ...(formFields.length > 0 ? [h('span', { key: 's7', className: sepCls }), renderVarDropdown('m')] : []),
  ]

  const renderCompactAlignDropdown = (): unknown => h(ToolbarDropdown, {
    key: 'i-align-drop',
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

  const toolbarNode = h('div', {
    ref: props.mode === 'inline' && !usePortalBar ? props.barRef : undefined,
    className: toolbarCls,
    style: props.mode === 'inline' && !usePortalBar ? props.barStyle : undefined,
    role: 'toolbar',
    'aria-label': '统一表格编辑工具条',
  },
    ...(isModal
      ? renderModalToolbarItems()
      : usePortalBar
        ? [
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
            h('div', { style: { height: '1px', background: '#e2e8f0', margin: '3px 0' } }),
            h('button', { type: 'button', className: btnCls, onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(), onClick: () => insertColAt(minC) }, '← 左侧插列'),
            h('button', { type: 'button', className: btnCls, onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(), onClick: () => insertColAt(maxC + 1) }, '→ 右侧插列'),
            h('button', { type: 'button', className: btnCls + ' danger', disabled: table.headers.length <= 1, onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(), onClick: deleteSelectedCols }, '删除当前列'),
          ),
          h('button', {
            key: 'irng',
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
          h('button', { key: 'img', type: 'button', className: btnCls, disabled: !canMerge, title: canMerge ? '合并选中的单元格' : '拖拽、Shift+点击或开启「连选多格」框选多格后合并', onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(), onClick: mergeSelected }, '合并'),
          h('button', { key: 'isp', type: 'button', className: btnCls, title: '拆分当前/选中区域的合并格', onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(), onClick: splitSelected }, '拆分'),
          h('span', { key: 'is1', className: sepCls }),
          h(ColorSwatchDropdown, {
            key: 'ishd',
            mode: 'shading',
            color: curCellShading,
            btnClassName: btnCls,
            title: '设置选中单元格底纹色',
            onSelectColor: (hex) => setSelectedShading(hex.replace(/^#/, '')),
            onClearColor: () => setSelectedShading(''),
          }),
          ...renderStyleAndSizeSelects('i'),
          h('span', { key: 'is2', className: sepCls }),
          h('button', { key: 'ib', type: 'button', className: btnCls + (fmtState.bold ? ' on' : ''), style: { fontWeight: 700, padding: '0 5px' }, title: '加粗（Ctrl+B）', onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(), onClick: () => execCellFmt('bold') }, 'B'),
          h('button', { key: 'ii', type: 'button', className: btnCls + (fmtState.italic ? ' on' : ''), style: { fontStyle: 'italic', padding: '0 5px' }, title: '斜体（Ctrl+I）', onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(), onClick: () => execCellFmt('italic') }, 'I'),
          h('button', { key: 'iu', type: 'button', className: btnCls + (fmtState.underline ? ' on' : ''), style: { textDecoration: 'underline', padding: '0 5px' }, title: '下划线（Ctrl+U）', onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(), onClick: () => execCellFmt('underline') }, 'U'),
          h('button', { key: 'is', type: 'button', className: btnCls + (fmtState.strike ? ' on' : ''), style: { textDecoration: 'line-through', padding: '0 5px' }, title: '删除线（Ctrl+Shift+X）', onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(), onClick: () => execCellFmt('strikeThrough') }, 'S'),
          h(FontColorPickerButton, {
            key: 'ifcol',
            btnClassName: btnCls,
            title: '单元格文字颜色',
            onBeforeOpen: saveCellColorSelection,
            onSelectColor: (hex) => execCellColor(hex),
            onClearColor: () => execCellColor(null),
          }),
          h('span', { key: 'is3', className: sepCls }),
          renderCompactAlignDropdown(),
          h('span', { key: 'is4', className: sepCls }),
          renderDimensionsDropdown('i'),
          renderExcelActions('ip'),
          ...(formFields.length > 0 ? [h('span', { key: 'is4v', className: sepCls }), renderVarDropdown('i')] : []),
          h('span', { key: 'is5', className: sepCls }),
          props.onOpenModal != null
            ? h('button', { key: 'imod', type: 'button', className: btnCls, title: '打开大窗口表格编辑器', onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(), onClick: props.onOpenModal }, '放大编辑')
            : null,
          props.onRemove != null
            ? h('button', { key: 'irm', type: 'button', className: btnCls + ' danger', onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(), onClick: props.onRemove }, '删除表')
            : null,
        ]
        : [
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
            h('div', { style: { height: '1px', background: '#e2e8f0', margin: '3px 0' } }),
            h('button', { type: 'button', className: btnCls, onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(), onClick: () => insertColAt(minC) }, '← 左侧插列'),
            h('button', { type: 'button', className: btnCls, onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(), onClick: () => insertColAt(maxC + 1) }, '→ 右侧插列'),
            h('button', { type: 'button', className: btnCls + ' danger', disabled: table.headers.length <= 1, onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(), onClick: deleteSelectedCols }, '删除当前列'),
          ),
          h('span', { key: 'is1', className: sepCls }),
          h('button', {
            key: 'irng',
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
          }, rangeSelectMode ? (rangeAwaitingEnd ? '连选多格·选终点' : '连选多格·选起点') : '连选多格'),
          h('button', { key: 'img', type: 'button', className: btnCls, disabled: !canMerge, title: canMerge ? '合并选中的单元格' : '拖拽、Shift+点击或开启「连选多格」框选多格后合并', onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(), onClick: mergeSelected }, '合并'),
          h('button', { key: 'isp', type: 'button', className: btnCls, title: '拆分当前/选中区域的合并格', onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(), onClick: splitSelected }, '拆分'),
          h(ColorSwatchDropdown, {
            key: 'ishd',
            mode: 'shading',
            color: curCellShading,
            btnClassName: btnCls,
            title: '设置选中单元格底纹色',
            onSelectColor: (hex) => setSelectedShading(hex.replace(/^#/, '')),
            onClearColor: () => setSelectedShading(''),
          }),
          h('span', { key: 'is2', className: sepCls }),
          h('button', { key: 'ib', type: 'button', className: btnCls + (fmtState.bold ? ' on' : ''), style: { fontWeight: 700, padding: '0 5px' }, title: '加粗（Ctrl+B）', onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(), onClick: () => execCellFmt('bold') }, 'B'),
          h('button', { key: 'ii', type: 'button', className: btnCls + (fmtState.italic ? ' on' : ''), style: { fontStyle: 'italic', padding: '0 5px' }, title: '斜体（Ctrl+I）', onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(), onClick: () => execCellFmt('italic') }, 'I'),
          h('button', { key: 'iu', type: 'button', className: btnCls + (fmtState.underline ? ' on' : ''), style: { textDecoration: 'underline', padding: '0 5px' }, title: '下划线（Ctrl+U）', onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(), onClick: () => execCellFmt('underline') }, 'U'),
          h('button', { key: 'is', type: 'button', className: btnCls + (fmtState.strike ? ' on' : ''), style: { textDecoration: 'line-through', padding: '0 5px' }, title: '删除线（Ctrl+Shift+X）', onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(), onClick: () => execCellFmt('strikeThrough') }, 'S'),
          h(FontColorPickerButton, {
            key: 'ifcol',
            btnClassName: btnCls,
            title: '单元格文字颜色',
            onBeforeOpen: saveCellColorSelection,
            onSelectColor: (hex) => execCellColor(hex),
            onClearColor: () => execCellColor(null),
          }),
          h('span', { key: 'is3', className: sepCls }),
          ...(['left', 'center', 'right'] as TableCellAlign[]).map((al) => h('button', {
            key: 'tal-' + al,
            type: 'button',
            className: btnCls + (curCellAlign === al ? ' on' : ''),
            style: { padding: '0 5px' },
            title: al === 'left' ? '单元格左对齐（Ctrl+L）' : al === 'center' ? '单元格居中（Ctrl+E）' : '单元格右对齐（Ctrl+R）',
            onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(),
            onClick: () => setSelectedAlign(al),
          }, al === 'left' ? '左' : al === 'center' ? '中' : '右')),
          h('span', { key: 'is3b', className: sepCls }),
          ...(['top', 'center', 'bottom'] as TableCellVAlign[]).map((va) => h('button', {
            key: 'tval-' + va,
            type: 'button',
            className: btnCls + (curCellVAlign === va ? ' on' : ''),
            style: { padding: '0 5px' },
            title: va === 'top' ? '单元格靠顶对齐' : va === 'center' ? '单元格垂直居中' : '单元格靠底对齐',
            onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(),
            onClick: () => setSelectedVAlign(va),
          }, va === 'top' ? '顶' : va === 'center' ? '垂中' : '底')),
          h('span', { key: 'is4', className: sepCls }),
          ...renderStyleAndSizeSelects('i'),
          h('span', { key: 'is5', className: sepCls }),
          renderDimensionsDropdown('i'),
          renderExcelActions('if'),
          props.onOpenModal != null
            ? h('button', { key: 'imod', type: 'button', className: btnCls, title: '打开大窗口表格编辑器', onClick: props.onOpenModal }, '放大编辑')
            : null,
          ...(formFields.length > 0 ? [renderVarDropdown('f')] : []),
          props.onRemove != null
            ? h('button', { key: 'irm', type: 'button', className: btnCls + ' danger', onClick: props.onRemove }, '删除')
            : null,
          props.onDone != null
            ? h('button', { key: 'idn', type: 'button', className: btnCls, title: '退出表格编辑（Esc）', onClick: props.onDone }, '完成')
            : null,
        ]),
  )

  return h('div', {
    className: (props.mode === 'inline' ? 'sw-be-tbl-active' : 'sw-utbl-modal-inner') + (rangeSelectMode ? ' range-mode' : ''),
    tabIndex: -1,
    onKeyDown: handleTableContainerKeyDown,
  },
    usePortalBar ? createPortal(toolbarNode, props.toolbarPortalTarget!) : toolbarNode,
    h(TableFormulaBar, {
      coord: fx.activeCoord,
      value: fx.activeFormulaValue,
      hasFormula: fx.activeHasFormula,
      result: fx.activeResult,
      currentFmt: fx.activeFmt,
      showCoords: fx.showCoords,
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
              h('th', { className: 'sw-tbl-coord-corner', 'aria-hidden': 'true' }, ''),
              ...Array.from({ length: totalCols }, (_, ci) => h('th', {
                key: props.tableId + '-ch-' + String(ci),
                className: 'sw-tbl-coord-th' + (ci >= minC && ci <= maxC ? ' act' : ''),
              }, colIndexToLetters(ci))),
            ),
          )
          : null,
        h('tbody', null, cells.map((row, ri) => {
          const rowH = table.rowHeights?.[ri]
          return h('tr', {
            key: props.tableId + '-er-' + String(ri),
            style: rowH != null && rowH > 0 ? { height: String(rowH) + 'pt' } : undefined,
          },
            fx.showCoords
              ? h('th', {
                key: props.tableId + '-rn-' + String(ri),
                className: 'sw-tbl-coord-rn' + (ri >= minR && ri <= maxR ? ' act' : ''),
              }, String(ri + 1))
              : null,
            row.map((cell, ci) => {
              if (cell.merged === true || cell.vmerge === 'continue') return null
              const span = rowSpanOf(ri, ci)
              const colSpan = Math.max(1, Number(cell.colspan) || 1)
              const isHeader = ri === 0
              const tag = isHeader ? 'th' : 'td'
              const isSelected = ri >= minR && ri <= maxR && ci >= minC && ci <= maxC
              const isAnchor = ri === anchor.r && ci === anchor.c
              const cKey = cellKey(ri, ci)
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
              const attrs: Record<string, unknown> = {
                key: props.tableId + '-ec-' + String(ci),
                'data-tbl-r': String(ri),
                'data-tbl-c': String(ci),
                ...(isAnchor ? { 'data-tbl-active': '1' } : {}),
                ...(cellFormula != null
                  ? { title: cellFormulaErr != null ? formulaErrorTooltip(cellFormulaErr) + ' · ' + cellFormula.f : '公式：' + cellFormula.f }
                  : {}),
                className: 'sw-be-tbl-cell sw-utbl-cell'
                  + (isSelected && (maxR > minR || maxC > minC) ? ' sel' : '')
                  + (isAnchor ? ' anc' : '')
                  + (cellFormula != null ? ' has-formula' : '')
                  + (cellFormulaErr != null ? ' has-formula-err' : '')
                  + (inFillPreview ? ' fill-preview' : ''),
                style: {
                  ...(isHeader ? bdr.th : bdr.td),
                  ...cellBorderStylesOf(cell.borders),
                  verticalAlign: cell.vAlign === 'top' ? 'top' : cell.vAlign === 'bottom' ? 'bottom' : 'middle',
                  ...(align != null ? { textAlign: align } : {}),
                  ...(cell.font != null && cell.font !== '' ? { fontFamily: cssFontFamily(cell.font, format?.body.westFont) } : {}),
                  ...(cell.fontSize != null ? { fontSize: String(cell.fontSize) + 'pt' } : {}),
                  ...(cellBg != null ? { backgroundColor: cellBg } : {}),
                  ...(cellFg != null ? { color: cellFg } : {}),
                  ...(isHeader ? { fontWeight: headerBold ? 700 : 400 } : {}),
                  position: 'relative',
                },
                onMouseDown: (e: { shiftKey: boolean; preventDefault(): void }) => {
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
                  draggingRef.current = true
                  setAnchor({ r: ri, c: ci })
                  setExtent({ r: ri, c: ci })
                },
                onMouseEnter: () => {
                  fx.extendRefPick(ri, ci)
                  fx.extendFillDrag(ri, ci)
                  if (!rangeSelectMode && draggingRef.current) setExtent({ r: ri, c: ci })
                },
                onClick: rangeSelectMode
                  ? (e: { stopPropagation(): void }) => {
                    e.stopPropagation()
                    const step = stepRangeSelection(anchor, rangeAwaitingEnd, { r: ri, c: ci }, totalRows, totalCols)
                    setAnchor(step.anchor)
                    setExtent(step.extent)
                    setRangeAwaitingEnd(step.awaitingEnd)
                  }
                  : undefined,
              }
              if (span > 1) attrs.rowSpan = span
              if (colSpan > 1) attrs.colSpan = colSpan
              return h(tag, attrs,
                h(TableCellEditable, {
                  key: props.tableId + ':ed:' + String(ri) + ':' + String(ci),
                  cellKey: props.tableId + ':' + String(ri) + ':' + String(ci),
                  initialMd: isCellFocused && cellFormula != null ? cellFormula.f : cell.text,
                  multiSelected: isMultiCellSelected,
                  style: {
                    ...(align != null ? { textAlign: align } : {}),
                    ...(cell.font != null && cell.font !== '' ? { fontFamily: cssFontFamily(cell.font, format?.body.westFont) } : {}),
                    ...(cell.fontSize != null ? { fontSize: String(cell.fontSize) + 'pt' } : {}),
                    minHeight: '1.4em',
                  },
                  editorRef: (el) => {
                    if (el != null) cellRefs.current.set(cKey, el)
                    else cellRefs.current.delete(cKey)
                  },
                  onFocus: () => fx.setFocusedCellKey(cKey),
                  onChangeMd: (nextMd) => {
                    if (cellFormula != null || nextMd.trim().startsWith('=')) {
                      fx.setCellFormulaDraft(cKey, nextMd)
                      return
                    }
                    updateCellText(ri, ci, nextMd)
                  },
                  onBlurCommit: (curMd) => {
                    fx.setFocusedCellKey((cur) => (cur === cKey ? null : cur))
                    fx.commitCellInput(ri, ci, curMd)
                  },
                  onSelectionSync: () => { saveActiveCellSelection(); refreshFmt() },
                  onTsvPaste: (tsv) => props.onChange(applyTsvPasteToTable(table, ri, ci, tsv)),
                  onKeyDown: (e) => {
                    const k = shortcutKeyOf(e)
                    const flushPendingFormula = (): void => {
                      const curEl = cellRefs.current.get(cKey)
                      if (curEl == null) return
                      const curMd = domToInlineMd(curEl)
                      if (cellFormula != null || curMd.trim().startsWith('=')) {
                        fx.commitCellInput(ri, ci, curMd)
                      }
                    }
                    if (e.altKey && (e.key === '=' || e.key === '+')) {
                      e.preventDefault()
                      e.stopPropagation()
                      fx.handleAutoSum()
                      return
                    }
                    if (k === 'escape' && props.onDone != null) {
                      e.preventDefault()
                      e.stopPropagation()
                      fx.clearFormulaDraft()
                      props.onDone()
                      return
                    }
                    if (isModKey(e) && !e.shiftKey && k === 's' && props.onSave != null) {
                      e.preventDefault()
                      e.stopPropagation()
                      flushPendingFormula()
                      props.onSave()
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
                }),
                // 列宽拖拽手柄（右边缘，PointerEvent 支持鼠标与触控；多选列时联动统一列宽）
                h('span', {
                  className: 'sw-utbl-col-hdl',
                  title: '拖动调整列宽（框选多列时同步统一列宽）',
                  style: { touchAction: 'none' },
                  onPointerDown: (e: PointerEvent) => {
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
                  onMouseDown: (e: { preventDefault(): void; stopPropagation(): void }) => {
                    e.preventDefault()
                    e.stopPropagation()
                  },
                  onClick: (e: { stopPropagation(): void }) => { e.stopPropagation() },
                }),
                // 行高拖拽手柄（底边缘，PointerEvent 支持鼠标与触控；多选行时联动统一行高）
                h('span', {
                  className: 'sw-utbl-row-hdl',
                  title: '拖动调整行高（框选多行时同步统一行高）',
                  style: { touchAction: 'none' },
                  onPointerDown: (e: PointerEvent) => {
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
                  onMouseDown: (e: { preventDefault(): void; stopPropagation(): void }) => {
                    e.preventDefault()
                    e.stopPropagation()
                  },
                  onClick: (e: { stopPropagation(): void }) => { e.stopPropagation() },
                }),
                renderFormulaRefRing(refHl),
                isAnchor && !isMultiCellSelected && !rangeSelectMode
                  ? renderTableFillHandle(() => fx.startFillDrag(ri, ci))
                  : null,
              )
            }),
          )
        })),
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
