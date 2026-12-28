/**
 * 工作台在线 Excel 表格编辑弹窗（标准 <Sheet> 外壳 + UnifiedDocRibbon + 共用 TableFormulaBar/StatsBar）。
 *
 * 特点：
 *  - 通过 `GET /unit/xlsx` 加载多工作表网格、公式原文与合并单元格；
 *  - 顶栏支持 `[浏览 | 编辑]` 双态分段切换、刷新、本地打开、帮助说明与桌面全屏切换；
 *  - 编辑态统一接入 `UnifiedDocRibbon`（顶部/底部/自由悬浮工具栏 + 撤销/重做 + 未保存胶囊 + 放弃修改 + 保存修改），
 *    桌面端移除底部冗余 Footer，工作表切换栏统一置于网格顶部并接入 `HScrollBar` 可拖滚横滑；
 *  - 复用标准表格样式控件（`行列 ▾`、`连选多格`/鼠标拖拽矩形框选、`底纹 ▾`、`B`、`A`、`格式刷`）与
 *    共用 `TableFormulaBar`（函数自动补全、`Σ 求和`、数值格式快捷切换）+ `TableSelectionStatsBar`（多格实时统计）；
 *  - 支持 `Ctrl+S` 保存、`Ctrl+Z` 撤销、`Ctrl+Y / Ctrl+Shift+Z` 重做、`Esc` 分层退出及未保存/冲突守卫。
 */
import { createElement as h, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { API, apiGet, apiPost } from './http.js'
import { hasDshmFilePreviewBridge, invokeDshmFilePreview, joinClientPath } from './dshm-file.js'
import { resolveCellDisplayColors } from './xlsx-cell-colors.js'
import { HScrollBar, InfoHelpButton, Sheet, UiIcon, useCompactMobile, useMobileNarrow } from './ui-shared-base.js'
import { isModKey, shortcutKeyOf } from './editor-shortcuts.js'
import { UnifiedDocRibbon } from './unified-doc-shell.js'
import { ColorSwatchDropdown, FontColorPickerButton, ToolbarDropdown } from './unified-toolbar.js'
import { getMobileKeyboardSnapshot, nudgeMobileKeyboardAlignment, subscribeMobileKeyboard } from './mobile-keyboard-guard.js'
import {
  FormatPainterButton,
  clearSharedFormatPainter,
  consumeSharedFormatPainter,
  getFormatPainterState,
  useFormatPainter,
} from './format-painter-state.js'
import type { FormatPainterSample } from './editor-format-painter-core.js'
import {
  TableFormulaBar,
  TableSelectionStatsBar,
  buildColSelection,
  buildFullTableSelection,
  buildRowSelection,
  computeSelectionStats,
  formatTableSelectionCoord,
  isFullTableSelection,
  type NumberFormatAction,
  type TableFormulaBarHandle,
} from './table-formula-bar.js'
import {
  formatFormulaValue,
  parseCellNumericValue,
  recalculateTableGrid,
  stepNumberFormat,
  type FormulaCellResult,
  type TableFormulaMap,
} from '../formula.js'
import {
  XLSX_DEFAULT_ROW_HEIGHT_PX,
  XLSX_HISTORY_LIMIT,
  readXlsxFullscreenPref,
  writeXlsxFullscreenPref,
  resolveXlsxModalEscapeAction,
  createEmptyXlsxHistory,
  createXlsxSnapshot,
  pushXlsxHistory,
  undoXlsxHistory,
  redoXlsxHistory,
  xlsxColLetters,
  normalizeXlsxSelection,
  formatXlsxRangeRef,
  applyXlsxStyleRangeOptimistic,
  computeXlsxAutoSumFormula,
  computeXlsxVisibleRowWindow,
  type XlsxEditSnapshot,
  type XlsxHistoryState,
  type XlsxSelectionRect,
  type XlsxStylePatchInput,
  type XlsxPendingOpState,
} from './xlsx-modal-state.js'

export { resolveCellDisplayColors } from './xlsx-cell-colors.js'
export {
  XLSX_FULLSCREEN_KEY,
  XLSX_HISTORY_LIMIT,
  XLSX_VIRTUALIZE_ROW_THRESHOLD,
  XLSX_DEFAULT_ROW_HEIGHT_PX,
  XLSX_DEFAULT_OVERSCAN_ROWS,
  readXlsxFullscreenPref,
  writeXlsxFullscreenPref,
  resolveXlsxModalEscapeAction,
  createEmptyXlsxHistory,
  createXlsxSnapshot,
  pushXlsxHistory,
  undoXlsxHistory,
  redoXlsxHistory,
  xlsxColLetters,
  normalizeXlsxSelection,
  formatXlsxRangeRef,
  applyXlsxStyleRangeOptimistic,
  computeXlsxAutoSumFormula,
  computeXlsxVisibleRowWindow,
  type XlsxModalEscapeAction,
  type XlsxModalEscapeState,
  type XlsxEditSnapshot,
  type XlsxHistoryState,
  type XlsxSelectionRect,
  type XlsxStylePatchInput,
  type XlsxPendingOpState,
  type XlsxVisibleRowWindowInput,
  type XlsxVisibleRowWindow,
} from './xlsx-modal-state.js'

export type XlsxEditorViewMode = 'view' | 'edit'

export interface ClientXlsxMerge {
  s: { r: number; c: number }
  e: { r: number; c: number }
  ref: string
}

export interface ClientXlsxCell {
  ref: string
  r: number
  c: number
  t: string
  raw: string | number | boolean | null
  text: string
  formula?: string
  fill?: string
  fontColor?: string
  bold?: boolean
}

export interface ClientXlsxSheet {
  name: string
  rowsCount: number
  colsCount: number
  merges: ClientXlsxMerge[]
  cells: ClientXlsxCell[]
}

export interface XlsxEditorModalProps {
  dir: string
  nodeId?: string
  fileRel?: string
  title: string
  sub?: string
  outputRel: string
  toast: (msg: string) => void
  onSaved: () => void
  onClose: () => void
}

type PendingOp = XlsxPendingOpState

function readIsDarkTheme(): boolean {
  if (typeof document === 'undefined') return false
  if (document.documentElement?.getAttribute('data-sw-theme') === 'dark') return true
  return document.querySelector('[data-sw-theme="dark"]') != null
}

function parseInputToOpValue(rawInput: string): { value?: string | number | boolean | null; formula?: string } {
  const s = rawInput
  const trimmed = s.trim()
  if (trimmed === '') return { value: null }
  if (trimmed.startsWith('=') && !trimmed.startsWith('==') && trimmed.length > 1) {
    return { formula: trimmed }
  }
  if (/^[+-]?\d+(?:\.\d+)?$/.test(trimmed)) {
    const num = Number(trimmed)
    if (Number.isFinite(num)) return { value: num }
  }
  if (trimmed.toUpperCase() === 'TRUE') return { value: true }
  if (trimmed.toUpperCase() === 'FALSE') return { value: false }
  return { value: s }
}

function buildCellMap(sheet: ClientXlsxSheet): Map<string, ClientXlsxCell> {
  const m = new Map<string, ClientXlsxCell>()
  for (const c of sheet.cells) m.set(`${c.r}:${c.c}`, c)
  return m
}

function formatCellFormulaValue(cell: ClientXlsxCell | undefined): string {
  if (cell == null) return ''
  if (cell.formula != null && cell.formula !== '') return '=' + cell.formula
  return cell.text
}

function inferNumericFmtFromText(text: string): string | undefined {
  const s = text.trim()
  if (s === '') return undefined
  const isPct = s.endsWith('%')
  const useComma = s.includes(',')
  const body = isPct ? s.slice(0, -1).trim() : s
  const dotIdx = body.indexOf('.')
  const dec = dotIdx >= 0 ? Math.min(6, body.slice(dotIdx + 1).replace(/[^0-9]/g, '').length) : 0
  if (!isPct && !useComma && dec === 0) return '0'
  return (useComma ? '#,##0' : '0') + (dec > 0 ? '.' + '0'.repeat(dec) : '') + (isPct ? '%' : '')
}

export function XlsxEditorModal(props: XlsxEditorModalProps): unknown {
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [conflictDetected, setConflictDetected] = useState(false)
  const [askCancel, setAskCancel] = useState(false)
  const [askRefresh, setAskRefresh] = useState(false)
  const [editView, setEditView] = useState<XlsxEditorViewMode>('edit')
  const [sheets, setSheets] = useState<ClientXlsxSheet[]>([])
  const [activeIdx, setActiveIdx] = useState(0)
  const [selected, setSelected] = useState<{ r: number; c: number }>({ r: 0, c: 0 })
  const [selExtent, setSelExtent] = useState<{ r: number; c: number }>({ r: 0, c: 0 })
  const [rangeSelectMode, setRangeSelectMode] = useState(false)
  const [rangeAwaitingEnd, setRangeAwaitingEnd] = useState(false)
  const [showCoords, setShowCoords] = useState(true)
  const [inlineEditing, setInlineEditing] = useState(false)
  const [inlineDraft, setInlineDraft] = useState('')
  const [pendingOps, setPendingOps] = useState<PendingOp[]>([])
  const [dirtyCellKeys, setDirtyCellKeys] = useState<Set<string>>(() => new Set())
  const [history, setHistory] = useState<XlsxHistoryState<ClientXlsxSheet, PendingOp>>(() => createEmptyXlsxHistory())
  const [openingLocal, setOpeningLocal] = useState(false)
  const [isDark, setIsDark] = useState<boolean>(() => readIsDarkTheme())
  const isNarrowMobile = useMobileNarrow(768)
  const isCompactMobile = useCompactMobile(768)
  const isMobile = isNarrowMobile || isCompactMobile
  const [fullscreen, setFullscreen] = useState<boolean>(() => readXlsxFullscreenPref())
  const isFullscreen = !isMobile && fullscreen
  const [vvRect, setVvRect] = useState<{ h: number; top: number; kbOpen: boolean } | null>(null)
  const formatPainter = useFormatPainter()

  const inlineInputRef = useRef<HTMLInputElement | null>(null)
  const formulaBarHandleRef = useRef<TableFormulaBarHandle | null>(null)
  const sheetTabsWrapRef = useRef<HTMLDivElement | null>(null)
  const cancelInlineBlurRef = useRef(false)
  const dragSelectingRef = useRef(false)
  const baseSha1Ref = useRef<string>('')
  const effectiveNodeId = String(props.nodeId ?? '').trim()
  const effectiveFileRel = (String(props.fileRel ?? '').trim() || String(props.outputRel ?? '').trim()).replace(/\\/g, '/')
  const resolvedNodeIdRef = useRef<string>(effectiveNodeId)

  const sheetsRef = useRef<ClientXlsxSheet[]>(sheets)
  const activeIdxRef = useRef<number>(activeIdx)
  const selectedRef = useRef<{ r: number; c: number }>(selected)
  const selExtentRef = useRef<{ r: number; c: number }>(selExtent)
  const pendingOpsRef = useRef<PendingOp[]>(pendingOps)
  const dirtyCellKeysRef = useRef<Set<string>>(dirtyCellKeys)
  const historyRef = useRef<XlsxHistoryState<ClientXlsxSheet, PendingOp>>(history)
  const loadWorkbookRef = useRef<() => Promise<boolean>>(async () => false)
  const applyPainterToSelRef = useRef<() => void>(() => { /* updated per render */ })

  resolvedNodeIdRef.current = effectiveNodeId !== '' ? effectiveNodeId : resolvedNodeIdRef.current
  sheetsRef.current = sheets
  activeIdxRef.current = activeIdx
  selectedRef.current = selected
  selExtentRef.current = selExtent
  pendingOpsRef.current = pendingOps
  dirtyCellKeysRef.current = dirtyCellKeys
  historyRef.current = history

  const setSingleSelection = (r: number, c: number): void => {
    const pos = { r, c }
    selectedRef.current = pos
    selExtentRef.current = pos
    setSelected(pos)
    setSelExtent(pos)
  }

  const exitRangeSelectMode = (): void => {
    setRangeSelectMode(false)
    setRangeAwaitingEnd(false)
  }

  const resetHistory = (): void => {
    const empty = createEmptyXlsxHistory<ClientXlsxSheet, PendingOp>()
    historyRef.current = empty
    setHistory(empty)
  }

  const pushHistoryBeforeMutation = (): void => {
    const before = createXlsxSnapshot(sheetsRef.current, pendingOpsRef.current, dirtyCellKeysRef.current)
    const nextHist = pushXlsxHistory(historyRef.current, before, XLSX_HISTORY_LIMIT)
    historyRef.current = nextHist
    setHistory(nextHist)
  }

  const loadWorkbook = async (): Promise<boolean> => {
    setLoading(true)
    setError('')
    setConflictDetected(false)
    setAskCancel(false)
    setAskRefresh(false)
    try {
      const queryPart = effectiveNodeId !== ''
        ? '&id=' + encodeURIComponent(effectiveNodeId)
        : '&fileRel=' + encodeURIComponent(effectiveFileRel)
      const j = await apiGet<{
        ok?: boolean
        id?: string
        sha1?: string
        sheets?: ClientXlsxSheet[]
        error?: string
      }>(API + '/unit/xlsx?project=' + encodeURIComponent(props.dir) + queryPart)
      if (j.ok !== true || !Array.isArray(j.sheets)) {
        setError(j.error || '加载 Excel 失败')
        sheetsRef.current = []
        setSheets([])
        return false
      }
      baseSha1Ref.current = typeof j.sha1 === 'string' ? j.sha1.trim().toLowerCase() : ''
      if (typeof j.id === 'string' && j.id.trim() !== '') {
        resolvedNodeIdRef.current = j.id.trim()
      }
      setConflictDetected(false)
      sheetsRef.current = j.sheets
      setSheets(j.sheets)
      const nextIdx = activeIdxRef.current < j.sheets.length ? activeIdxRef.current : 0
      activeIdxRef.current = nextIdx
      setActiveIdx(nextIdx)
      pendingOpsRef.current = []
      setPendingOps([])
      const emptyDirty = new Set<string>()
      dirtyCellKeysRef.current = emptyDirty
      setDirtyCellKeys(emptyDirty)
      resetHistory()
      return true
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
      return false
    } finally {
      setLoading(false)
    }
  }

  loadWorkbookRef.current = loadWorkbook

  useEffect(() => {
    resolvedNodeIdRef.current = effectiveNodeId
    void loadWorkbook()
  }, [props.dir, effectiveNodeId, effectiveFileRel])

  useEffect(() => {
    if (typeof window === 'undefined') return
    const applySnap = (snap: { open: boolean; vvHeight: number; vvTop: number }): void => {
      const rawH = snap.vvHeight > 0 ? snap.vvHeight : (window.visualViewport?.height ?? window.innerHeight)
      const vh = Math.max(220, Math.round(rawH))
      const top = Math.max(0, Math.round(snap.vvTop))
      const kbOpen = snap.open
      setVvRect((prev) => (prev != null && prev.h === vh && prev.top === top && prev.kbOpen === kbOpen ? prev : { h: vh, top, kbOpen }))
      if (kbOpen) nudgeMobileKeyboardAlignment()
    }
    applySnap(getMobileKeyboardSnapshot())
    return subscribeMobileKeyboard((snap) => applySnap(snap))
  }, [])

  useEffect(() => {
    if (typeof window === 'undefined') return
    const normProject = (p: string): string => String(p ?? '').trim().replace(/[\\/]+$/, '').replace(/\\/g, '/').toLowerCase()
    const onImUnitUpdated = (rawEv: Event): void => {
      const detail = (rawEv as CustomEvent<{ project?: string; unitId?: string }>).detail
      if (detail == null) return
      const evProj = typeof detail.project === 'string' ? detail.project : ''
      const evUnitId = typeof detail.unitId === 'string' ? detail.unitId.trim() : ''
      const targetNodeId = effectiveNodeId !== '' ? effectiveNodeId : resolvedNodeIdRef.current
      if (evProj === '' || normProject(evProj) !== normProject(props.dir)) return
      if (targetNodeId === '' || evUnitId !== targetNodeId) return
      if (pendingOpsRef.current.length === 0) {
        void loadWorkbookRef.current()
      }
    }
    window.addEventListener('solution:im-unit-updated', onImUnitUpdated)
    return () => window.removeEventListener('solution:im-unit-updated', onImUnitUpdated)
  }, [props.dir, effectiveNodeId])

  useEffect(() => {
    const syncTheme = (): void => setIsDark(readIsDarkTheme())
    syncTheme()
    if (typeof MutationObserver === 'undefined' || typeof document === 'undefined') return
    const obs = new MutationObserver(syncTheme)
    if (document.documentElement != null) {
      obs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-sw-theme'] })
    }
    const rootEl = document.querySelector('.sw-root')
    if (rootEl != null) {
      obs.observe(rootEl, { attributes: true, attributeFilter: ['data-sw-theme'] })
    }
    return () => obs.disconnect()
  }, [])

  useEffect(() => {
    writeXlsxFullscreenPref(fullscreen)
  }, [fullscreen])

  // 切换工作表后自动将激活标签滚入横向可视区，避免末尾工作表被裁切不可见
  useEffect(() => {
    const wrap = sheetTabsWrapRef.current
    if (wrap == null || typeof wrap.querySelector !== 'function') return
    const activeTab = wrap.querySelector('.sw-xlsx-tab.on') as HTMLElement | null
    if (activeTab != null && typeof activeTab.scrollIntoView === 'function') {
      try {
        activeTab.scrollIntoView({ inline: 'nearest', block: 'nearest' })
      } catch {
        /* ignore unsupported scrollIntoView options */
      }
    }
  }, [activeIdx, sheets.length])

  // 全局松手结束矩形拖拽框选，并在格式刷激活时直接对框选区刷入样式
  useEffect(() => {
    if (typeof window === 'undefined') return
    const onUp = (): void => {
      if (!dragSelectingRef.current) return
      dragSelectingRef.current = false
      const fp = getFormatPainterState()
      if (fp.mode !== 'off' && fp.sample?.kind === 'table-cell') {
        applyPainterToSelRef.current()
      }
    }
    window.addEventListener('mouseup', onUp)
    window.addEventListener('pointerup', onUp)
    return () => {
      window.removeEventListener('mouseup', onUp)
      window.removeEventListener('pointerup', onUp)
    }
  }, [])

  const activeSheet = sheets[activeIdx] ?? null
  const gridWrapRef = useRef<HTMLDivElement | null>(null)
  const scrollRafRef = useRef<number | null>(null)
  const [scrollWindowState, setScrollWindowState] = useState<{ scrollTop: number; viewportHeight: number }>({
    scrollTop: 0,
    viewportHeight: 600,
  })
  const sheetObjIdRef = useRef<{ map: WeakMap<object, number>; seq: number }>({ map: new WeakMap(), seq: 0 })
  const rowVNodeCacheRef = useRef<Map<number, { sig: string; vnode: unknown }>>(new Map())
  const lastCachedSheetIdRef = useRef<number>(0)

  const activeSheetId = (() => {
    if (activeSheet == null) return 0
    const rec = sheetObjIdRef.current
    let id = rec.map.get(activeSheet)
    if (id == null) {
      id = ++rec.seq
      rec.map.set(activeSheet, id)
    }
    return id
  })()

  useEffect(() => {
    const el = gridWrapRef.current
    if (el != null) {
      el.scrollTop = 0
    }
    const nextVpH = el != null && el.clientHeight > 0 ? Math.round(el.clientHeight) : 600
    setScrollWindowState((prev) => (prev.scrollTop === 0 && prev.viewportHeight === nextVpH ? prev : { scrollTop: 0, viewportHeight: nextVpH }))
  }, [activeIdx])

  useEffect(() => {
    const el = gridWrapRef.current
    if (el == null || el.clientHeight <= 0) return
    const nextVpH = Math.round(el.clientHeight)
    setScrollWindowState((prev) => (prev.viewportHeight === nextVpH ? prev : { ...prev, viewportHeight: nextVpH }))
  }, [loading, isFullscreen, sheets.length])

  useEffect(() => () => {
    if (scrollRafRef.current != null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(scrollRafRef.current)
      scrollRafRef.current = null
    }
  }, [])

  const handleGridScroll = (): void => {
    if (scrollRafRef.current != null) return
    const sync = (): void => {
      scrollRafRef.current = null
      const el = gridWrapRef.current
      if (el == null) return
      const nextTop = Math.max(0, Math.round(el.scrollTop))
      const nextVpH = el.clientHeight > 0 ? Math.round(el.clientHeight) : 600
      setScrollWindowState((prev) => (
        prev.scrollTop === nextTop && prev.viewportHeight === nextVpH
          ? prev
          : { scrollTop: nextTop, viewportHeight: nextVpH }
      ))
    }
    if (typeof requestAnimationFrame === 'function') {
      scrollRafRef.current = requestAnimationFrame(sync)
    } else {
      sync()
    }
  }

  const { cellMap, cellIdxMap } = useMemo(() => {
    const map = new Map<string, ClientXlsxCell>()
    const idxMap = new Map<string, number>()
    if (activeSheet != null) {
      for (let i = 0; i < activeSheet.cells.length; i += 1) {
        const c = activeSheet.cells[i]
        const k = `${c.r}:${c.c}`
        map.set(k, c)
        idxMap.set(k, i)
      }
    }
    return { cellMap: map, cellIdxMap: idxMap }
  }, [activeSheet])
  const cellMapRef = useRef<{ sheet: ClientXlsxSheet | null; map: Map<string, ClientXlsxCell>; idxMap: Map<string, number> }>({
    sheet: null,
    map: cellMap,
    idxMap: cellIdxMap,
  })
  cellMapRef.current = { sheet: activeSheet, map: cellMap, idxMap: cellIdxMap }

  const mergeMeta = useMemo(() => {
    const spans = new Map<string, { rowSpan: number; colSpan: number }>()
    const covered = new Set<string>()
    if (activeSheet != null) {
      for (const m of activeSheet.merges) {
        const rs = Math.max(1, m.e.r - m.s.r + 1)
        const cs = Math.max(1, m.e.c - m.s.c + 1)
        spans.set(`${m.s.r}:${m.s.c}`, { rowSpan: rs, colSpan: cs })
        for (let r = m.s.r; r <= m.e.r; r += 1) {
          for (let c = m.s.c; c <= m.e.c; c += 1) {
            if (r === m.s.r && c === m.s.c) continue
            covered.add(`${r}:${c}`)
          }
        }
      }
    }
    return { spans, covered }
  }, [activeSheet])

  const rowCount = Math.max(12, (activeSheet?.rowsCount ?? 0) + 2)
  const colCount = Math.max(6, (activeSheet?.colsCount ?? 0) + 1)
  const colLetters = useMemo(
    () => Array.from({ length: colCount }, (_, c) => xlsxColLetters(c)),
    [colCount],
  )
  const cellDisplayStyleMap = useMemo(() => {
    const map = new Map<string, { hasFill: boolean; style?: Record<string, string> }>()
    if (activeSheet == null) return map
    for (const c of activeSheet.cells) {
      if (c.fill == null && c.fontColor == null) continue
      const displayColors = resolveCellDisplayColors(c.fill, c.fontColor, isDark)
      if (displayColors.background != null || displayColors.color != null) {
        map.set(`${c.r}:${c.c}`, {
          hasFill: displayColors.background != null,
          style: {
            ...(displayColors.background != null ? { background: displayColors.background } : {}),
            ...(displayColors.color != null ? { color: displayColors.color } : {}),
          },
        })
      }
    }
    return map
  }, [activeSheet, isDark])
  const dirtyByRow = useMemo(() => {
    const cols = new Map<number, Set<number>>()
    const sigs = new Map<number, string>()
    if (activeSheet == null || dirtyCellKeys.size === 0) return { cols, sigs }
    const prefix = activeSheet.name + '!'
    for (const fullKey of dirtyCellKeys) {
      if (!fullKey.startsWith(prefix)) continue
      const refPart = fullKey.slice(prefix.length)
      const m = /^([A-Z]+)(\d+)$/.exec(refPart)
      if (m == null) continue
      const letters = m[1]
      const r = Number(m[2]) - 1
      if (!Number.isInteger(r) || r < 0) continue
      let c = 0
      for (let i = 0; i < letters.length; i += 1) {
        c = c * 26 + (letters.charCodeAt(i) - 64)
      }
      c -= 1
      if (c < 0) continue
      let set = cols.get(r)
      if (set == null) {
        set = new Set<number>()
        cols.set(r, set)
      }
      set.add(c)
    }
    for (const [r, set] of cols) {
      sigs.set(r, Array.from(set).sort((a, b) => a - b).join(','))
    }
    return { cols, sigs }
  }, [activeSheet, dirtyCellKeys])
  const rowWindow = useMemo(
    () => computeXlsxVisibleRowWindow({
      rowCount,
      scrollTop: scrollWindowState.scrollTop,
      viewportHeight: scrollWindowState.viewportHeight,
      merges: activeSheet?.merges,
    }),
    [rowCount, scrollWindowState.scrollTop, scrollWindowState.viewportHeight, activeSheet?.merges],
  )

  const selRect = useMemo(() => normalizeXlsxSelection(selected, selExtent), [selected, selExtent])
  const isMultiSel = selRect.r1 > selRect.r0 || selRect.c1 > selRect.c0
  const selRef = xlsxColLetters(selected.c) + String(selected.r + 1)
  const selRangeRef = formatXlsxRangeRef(selRect)
  const fullSheetRows = activeSheet != null ? (activeSheet.rowsCount > 0 ? activeSheet.rowsCount : rowCount) : 0
  const fullSheetCols = activeSheet != null ? (activeSheet.colsCount > 0 ? activeSheet.colsCount : colCount) : 0
  const isFullSheetSelected = activeSheet != null && isFullTableSelection(selected, selExtent, fullSheetRows, fullSheetCols)
  const selCell = cellMap.get(`${selected.r}:${selected.c}`)
  const activeFormulaValue = formatCellFormulaValue(selCell)
  const activeHasFormula = selCell?.formula != null && selCell.formula !== ''

  // 构建当前工作表的客户端轻量公式重算与多格选区实时统计（仅随 activeSheet 变更重算，光标移动 0 重算）
  const { gridRows, formulaResults } = useMemo(() => {
    if (activeSheet == null) {
      return { gridRows: [] as string[][], formulaResults: {} as Record<string, FormulaCellResult> }
    }
    const maxR = Math.min(2000, Math.max(1, activeSheet.rowsCount))
    const maxC = Math.min(200, Math.max(1, activeSheet.colsCount))
    const rows: string[][] = Array.from({ length: maxR }, () => Array.from({ length: maxC }, () => ''))
    const fMap: TableFormulaMap = {}
    let hasF = false
    for (const c of activeSheet.cells) {
      if (c.r >= 0 && c.r < maxR && c.c >= 0 && c.c < maxC) {
        rows[c.r][c.c] = c.text
        if (c.formula != null && c.formula !== '') {
          fMap[xlsxColLetters(c.c) + String(c.r + 1)] = { f: '=' + c.formula }
          hasF = true
        }
      }
    }
    const results = hasF ? recalculateTableGrid(rows, fMap).results : {}
    return { gridRows: rows, formulaResults: results }
  }, [activeSheet])

  const selStats = useMemo(
    () => computeSelectionStats(gridRows, selRect.r0, selRect.r1, selRect.c0, selRect.c1, formulaResults),
    [gridRows, selRect.r0, selRect.r1, selRect.c0, selRect.c1, formulaResults],
  )

  const activeFormulaResult: FormulaCellResult | null = activeHasFormula ? (formulaResults[selRef] ?? null) : null

  const ensureCellVisible = (r: number, c: number): void => {
    const wrap = gridWrapRef.current
    if (wrap == null) return
    const cellEl = typeof wrap.querySelector === 'function'
      ? (wrap.querySelector(`td[data-xlsx-r="${r}"][data-xlsx-c="${c}"]`) as HTMLElement | null)
      : null
    if (cellEl != null && typeof cellEl.scrollIntoView === 'function') {
      try {
        cellEl.scrollIntoView({ block: 'nearest', inline: 'nearest' })
        return
      } catch { /* fallback below */ }
    }
    const estH = XLSX_DEFAULT_ROW_HEIGHT_PX
    const vpH = wrap.clientHeight > 0 ? wrap.clientHeight : scrollWindowState.viewportHeight
    const headerH = showCoords ? estH : 0
    const usableH = Math.max(estH, vpH - headerH)
    const rowTop = r * estH
    const rowBottom = (r + 1) * estH
    let nextTop = wrap.scrollTop
    if (rowTop < wrap.scrollTop) {
      nextTop = rowTop
    } else if (rowBottom > wrap.scrollTop + usableH) {
      nextTop = Math.max(0, rowBottom - usableH)
    }
    if (nextTop !== wrap.scrollTop) {
      wrap.scrollTop = nextTop
      setScrollWindowState((prev) => ({
        scrollTop: Math.round(nextTop),
        viewportHeight: wrap.clientHeight > 0 ? Math.round(wrap.clientHeight) : prev.viewportHeight,
      }))
    }
  }

  useEffect(() => {
    if (inlineEditing) {
      window.setTimeout(() => {
        const el = inlineInputRef.current
        el?.focus()
        if (el != null) nudgeMobileKeyboardAlignment(el)
      }, 0)
    }
  }, [inlineEditing])

  const commitCellEdit = (r: number, c: number, rawVal: string, skipHistory = false): void => {
    const curIdx = activeIdxRef.current
    const curSheet = sheetsRef.current[curIdx]
    if (curSheet == null) return
    const ref = xlsxColLetters(c) + String(r + 1)
    const key = `${r}:${c}`
    const cachedMapHit = cellMapRef.current.sheet === curSheet
    const prev = cachedMapHit
      ? cellMapRef.current.map.get(key)
      : curSheet.cells.find((x) => x.r === r && x.c === c)
    const prevExpr = formatCellFormulaValue(prev)
    if (prevExpr === rawVal) return

    if (!skipHistory) pushHistoryBeforeMutation()

    const parsed = parseInputToOpValue(rawVal)
    const op: PendingOp = {
      op: 'set_cell',
      sheet: curSheet.name,
      cell: ref,
      ...(parsed.formula != null ? { formula: parsed.formula } : { value: parsed.value ?? null }),
    }

    const nextOps = [...pendingOpsRef.current]
    let merged = false
    for (let i = nextOps.length - 1; i >= 0; i -= 1) {
      const it = nextOps[i]
      if (it.op === 'insert_rows' || it.op === 'delete_rows') break
      if (it.op === 'set_cell' && it.sheet === op.sheet && it.cell === op.cell) {
        nextOps[i] = op
        merged = true
        break
      }
    }
    if (!merged) nextOps.push(op)
    pendingOpsRef.current = nextOps
    setPendingOps(nextOps)

    const nextDirty = new Set(dirtyCellKeysRef.current)
    nextDirty.add(`${curSheet.name}!${ref}`)
    dirtyCellKeysRef.current = nextDirty
    setDirtyCellKeys(nextDirty)

    const prevCellIdx = cachedMapHit ? (cellMapRef.current.idxMap.get(key) ?? -1) : -1
    const nextSheets = sheetsRef.current.map((sh, idx) => {
      if (idx !== curIdx) return sh
      const displayText = parsed.formula != null
        ? parsed.formula
        : (parsed.value == null ? '' : String(parsed.value))
      const nextCell: ClientXlsxCell = {
        ref,
        r,
        c,
        t: parsed.formula != null ? 'str' : (typeof parsed.value === 'number' ? 'n' : 'inlineStr'),
        raw: parsed.formula != null ? null : (parsed.value ?? null),
        text: displayText,
        ...(parsed.formula != null ? { formula: parsed.formula.replace(/^=/, '') } : {}),
        ...(prev?.fill != null ? { fill: prev.fill } : {}),
        ...(prev?.fontColor != null ? { fontColor: prev.fontColor } : {}),
        ...(prev?.bold === true ? { bold: true } : {}),
      }
      const nextCells = sh.cells.slice()
      const replaceIdx = prevCellIdx >= 0 && nextCells[prevCellIdx]?.r === r && nextCells[prevCellIdx]?.c === c
        ? prevCellIdx
        : (prev != null ? nextCells.findIndex((x) => x.r === r && x.c === c) : -1)
      if (replaceIdx >= 0) nextCells[replaceIdx] = nextCell
      else nextCells.push(nextCell)
      return {
        ...sh,
        rowsCount: Math.max(sh.rowsCount, r + 1),
        colsCount: Math.max(sh.colsCount, c + 1),
        cells: nextCells,
      }
    })
    sheetsRef.current = nextSheets
    setSheets(nextSheets)
  }

  const flushActiveInput = (): void => {
    if (inlineEditing && inlineInputRef.current != null) {
      const val = inlineInputRef.current.value
      cancelInlineBlurRef.current = true
      commitCellEdit(selectedRef.current.r, selectedRef.current.c, val)
      setInlineEditing(false)
      return
    }
    const barSnap = formulaBarHandleRef.current?.getEditSnapshot()
    if (barSnap != null && barSnap.focused) {
      commitCellEdit(selectedRef.current.r, selectedRef.current.c, barSnap.draft)
    }
  }

  const selectAllSheetCells = (): void => {
    if (editView !== 'edit') return
    const curSheet = sheetsRef.current[activeIdxRef.current]
    if (curSheet == null) return
    flushActiveInput()
    exitRangeSelectMode()
    const totalR = curSheet.rowsCount > 0 ? curSheet.rowsCount : Math.max(12, curSheet.rowsCount + 2)
    const totalC = curSheet.colsCount > 0 ? curSheet.colsCount : Math.max(6, curSheet.colsCount + 1)
    const full = buildFullTableSelection(totalR, totalC)
    selectedRef.current = full.anchor
    selExtentRef.current = full.extent
    setSelected(full.anchor)
    setSelExtent(full.extent)
  }

  const handleInsertRow = (atRow1: number): void => {
    const curIdx = activeIdxRef.current
    const curSheet = sheetsRef.current[curIdx]
    if (curSheet == null) return
    flushActiveInput()
    pushHistoryBeforeMutation()

    const atZero = atRow1 - 1
    const nextOps: PendingOp[] = [...pendingOpsRef.current, { op: 'insert_rows', sheet: curSheet.name, atRow: atRow1, count: 1 }]
    pendingOpsRef.current = nextOps
    setPendingOps(nextOps)

    const nextSheets = sheetsRef.current.map((sh, idx) => {
      if (idx !== curIdx) return sh
      const nextCells = sh.cells.map((cell) => {
        if (cell.r >= atZero) {
          const nr = cell.r + 1
          return { ...cell, r: nr, ref: xlsxColLetters(cell.c) + String(nr + 1) }
        }
        return cell
      })
      const nextMerges = sh.merges.map((m) => {
        if (m.s.r >= atZero) {
          const ns = { r: m.s.r + 1, c: m.s.c }
          const ne = { r: m.e.r + 1, c: m.e.c }
          return { s: ns, e: ne, ref: xlsxColLetters(ns.c) + String(ns.r + 1) + ':' + xlsxColLetters(ne.c) + String(ne.r + 1) }
        }
        if (m.e.r >= atZero) {
          const ne = { r: m.e.r + 1, c: m.e.c }
          return { s: m.s, e: ne, ref: xlsxColLetters(m.s.c) + String(m.s.r + 1) + ':' + xlsxColLetters(ne.c) + String(ne.r + 1) }
        }
        return m
      })
      return { ...sh, rowsCount: sh.rowsCount + 1, cells: nextCells, merges: nextMerges }
    })
    sheetsRef.current = nextSheets
    setSheets(nextSheets)
    setSingleSelection(atZero, selectedRef.current.c)
  }

  const handleDeleteSelectedRows = (): void => {
    const curIdx = activeIdxRef.current
    const curSheet = sheetsRef.current[curIdx]
    if (curSheet == null) return
    flushActiveInput()
    pushHistoryBeforeMutation()

    const rect = normalizeXlsxSelection(selectedRef.current, selExtentRef.current)
    const startRow1 = rect.r0 + 1
    const delCount = Math.max(1, rect.r1 - rect.r0 + 1)
    const delStart = rect.r0
    const delEnd = rect.r1

    const nextOps: PendingOp[] = [...pendingOpsRef.current, { op: 'delete_rows', sheet: curSheet.name, startRow: startRow1, count: delCount }]
    pendingOpsRef.current = nextOps
    setPendingOps(nextOps)

    const nextSheets = sheetsRef.current.map((sh, idx) => {
      if (idx !== curIdx) return sh
      const nextCells = sh.cells
        .filter((cell) => cell.r < delStart || cell.r > delEnd)
        .map((cell) => {
          if (cell.r > delEnd) {
            const nr = cell.r - delCount
            return { ...cell, r: nr, ref: xlsxColLetters(cell.c) + String(nr + 1) }
          }
          return cell
        })
      const nextMerges: ClientXlsxMerge[] = []
      for (const m of sh.merges) {
        if (m.s.r >= delStart && m.e.r <= delEnd) continue
        const sr = m.s.r > delEnd ? m.s.r - delCount : (m.s.r >= delStart ? delStart : m.s.r)
        const er = m.e.r > delEnd ? m.e.r - delCount : (m.e.r >= delStart ? delStart - 1 : m.e.r)
        if (er >= sr && (er > sr || m.e.c > m.s.c)) {
          nextMerges.push({
            s: { r: sr, c: m.s.c },
            e: { r: er, c: m.e.c },
            ref: xlsxColLetters(m.s.c) + String(sr + 1) + ':' + xlsxColLetters(m.e.c) + String(er + 1),
          })
        }
      }
      return { ...sh, rowsCount: Math.max(0, sh.rowsCount - delCount), cells: nextCells, merges: nextMerges }
    })
    sheetsRef.current = nextSheets
    setSheets(nextSheets)
    setSingleSelection(Math.max(0, delStart - 1), selectedRef.current.c)
  }

  const handleStyleRangeOnRect = (rect: XlsxSelectionRect, patch: XlsxStylePatchInput): void => {
    const curIdx = activeIdxRef.current
    const curSheet = sheetsRef.current[curIdx]
    if (curSheet == null) return
    flushActiveInput()
    pushHistoryBeforeMutation()

    const applied = applyXlsxStyleRangeOptimistic(
      sheetsRef.current,
      curIdx,
      rect,
      patch,
      pendingOpsRef.current,
      dirtyCellKeysRef.current,
    )
    if (applied == null) return
    sheetsRef.current = applied.sheets
    pendingOpsRef.current = applied.pendingOps
    dirtyCellKeysRef.current = applied.dirtyCellKeys
    setSheets(applied.sheets)
    setPendingOps(applied.pendingOps)
    setDirtyCellKeys(applied.dirtyCellKeys)
  }

  const handleStyleSelection = (patch: XlsxStylePatchInput): void => {
    const rect = normalizeXlsxSelection(selectedRef.current, selExtentRef.current)
    handleStyleRangeOnRect(rect, patch)
  }

  const sampleActiveExcelCellFormat = (): FormatPainterSample | null => {
    const curSheet = sheetsRef.current[activeIdxRef.current]
    if (curSheet == null) return null
    const cell = curSheet.cells.find((x) => x.r === selectedRef.current.r && x.c === selectedRef.current.c)
    return {
      kind: 'table-cell',
      ...(cell?.fill != null && cell.fill !== '' ? { shading: cell.fill.replace(/^#/, '') } : {}),
      ...(cell?.fontColor != null && cell.fontColor !== '' ? { color: cell.fontColor } : {}),
      ...(cell?.bold === true ? { bold: true } : {}),
    }
  }

  const applyPainterToCurrentSelection = (): void => {
    const fp = getFormatPainterState()
    if (fp.mode === 'off' || fp.sample == null || fp.sample.kind !== 'table-cell') return
    const sample = fp.sample
    const rect = normalizeXlsxSelection(selectedRef.current, selExtentRef.current)
    const patch: XlsxStylePatchInput = {
      fill: sample.shading != null && sample.shading !== '' && sample.shading !== 'none'
        ? (sample.shading.startsWith('#') ? sample.shading : '#' + sample.shading)
        : 'none',
      fontColor: sample.color != null && sample.color !== '' && sample.color !== 'none'
        ? (sample.color.startsWith('#') ? sample.color : '#' + sample.color)
        : 'none',
      bold: sample.bold === true,
    }
    handleStyleRangeOnRect(rect, patch)
    consumeSharedFormatPainter()
  }
  applyPainterToSelRef.current = applyPainterToCurrentSelection

  const handleAutoSum = (): void => {
    const curSheet = sheetsRef.current[activeIdxRef.current]
    if (curSheet == null) return
    const suggested = computeXlsxAutoSumFormula(curSheet, selectedRef.current.r, selectedRef.current.c)
    if (suggested != null) {
      commitCellEdit(selectedRef.current.r, selectedRef.current.c, suggested)
      return
    }
    formulaBarHandleRef.current?.focusWithText('=SUM()', 5)
  }

  const handleNumberFormat = (action: NumberFormatAction): void => {
    const curSheet = sheetsRef.current[activeIdxRef.current]
    if (curSheet == null) return
    const rect = normalizeXlsxSelection(selectedRef.current, selExtentRef.current)
    const map = buildCellMap(curSheet)
    const updates: Array<{ r: number; c: number; nextVal: string }> = []

    for (let r = rect.r0; r <= rect.r1; r += 1) {
      for (let c = rect.c0; c <= rect.c1; c += 1) {
        const cell = map.get(`${r}:${c}`)
        if (cell == null) continue
        if (cell.formula != null && cell.formula !== '') {
          if (action === 'decInc' || action === 'decDec') {
            const m = /^ROUND\((.+),\s*(\d+)\)$/i.exec(cell.formula.trim())
            const inner = m != null ? m[1].trim() : cell.formula.trim()
            const curDec = m != null ? Number(m[2]) : 2
            const nextDec = Math.max(0, Math.min(6, curDec + (action === 'decInc' ? 1 : -1)))
            updates.push({ r, c, nextVal: `=ROUND(${inner},${nextDec})` })
          }
          continue
        }
        const num = typeof cell.raw === 'number' && Number.isFinite(cell.raw)
          ? cell.raw
          : parseCellNumericValue(cell.text)
        if (num == null) continue
        const curFmt = inferNumericFmtFromText(cell.text)
        let nextFmt: string | undefined
        if (action === 'comma') {
          nextFmt = curFmt != null && curFmt.includes(',') && !curFmt.includes('%') ? '0' : '#,##0.00'
        } else if (action === 'percent') {
          nextFmt = curFmt != null && curFmt.includes('%') ? '0.00' : '0.00%'
        } else {
          nextFmt = stepNumberFormat(curFmt, action === 'decInc' ? 1 : -1)
        }
        const formatted = formatFormulaValue(num, nextFmt)
        if (formatted !== cell.text) {
          updates.push({ r, c, nextVal: formatted })
        }
      }
    }

    if (updates.length === 0) return
    pushHistoryBeforeMutation()
    for (const u of updates) {
      commitCellEdit(u.r, u.c, u.nextVal, true)
    }
  }

  const applyRestoredSnapshot = (
    nextHist: XlsxHistoryState<ClientXlsxSheet, PendingOp>,
    snap: XlsxEditSnapshot<ClientXlsxSheet, PendingOp>,
  ): void => {
    if (inlineEditing) {
      cancelInlineBlurRef.current = true
      setInlineEditing(false)
    }
    historyRef.current = nextHist
    setHistory(nextHist)
    sheetsRef.current = snap.sheets
    setSheets(snap.sheets)
    pendingOpsRef.current = snap.pendingOps
    setPendingOps(snap.pendingOps)
    const nextDirty = new Set(snap.dirtyCellKeys)
    dirtyCellKeysRef.current = nextDirty
    setDirtyCellKeys(nextDirty)
    if (activeIdxRef.current >= snap.sheets.length) {
      const clamped = Math.max(0, snap.sheets.length - 1)
      activeIdxRef.current = clamped
      setActiveIdx(clamped)
    }
    if (snap.pendingOps.length === 0) {
      setAskCancel(false)
      setAskRefresh(false)
    }
  }

  const handleUndo = (): void => {
    if (loading || saving || historyRef.current.past.length === 0) return
    const current = createXlsxSnapshot(sheetsRef.current, pendingOpsRef.current, dirtyCellKeysRef.current)
    const res = undoXlsxHistory(historyRef.current, current, XLSX_HISTORY_LIMIT)
    if (res == null) return
    applyRestoredSnapshot(res.history, res.snapshot)
  }

  const handleRedo = (): void => {
    if (loading || saving || historyRef.current.future.length === 0) return
    const current = createXlsxSnapshot(sheetsRef.current, pendingOpsRef.current, dirtyCellKeysRef.current)
    const res = redoXlsxHistory(historyRef.current, current, XLSX_HISTORY_LIMIT)
    if (res == null) return
    applyRestoredSnapshot(res.history, res.snapshot)
  }

  const handleSave = async (forceOverwrite = false, closeAfterSave = false): Promise<void> => {
    flushActiveInput()
    const ops = pendingOpsRef.current
    if (ops.length === 0 || saving || loading) return
    setSaving(true)
    setError('')
    try {
      const j = await apiPost<{
        ok?: boolean
        sha1?: string
        code?: string
        currentSha1?: string
        sheets?: ClientXlsxSheet[]
        changedCells?: number
        recalculatedFormulas?: number
        version?: number | null
        error?: string
      }>(API + '/unit/xlsx/edit', {
        project: props.dir,
        ...(effectiveNodeId !== '' ? { id: effectiveNodeId } : { fileRel: effectiveFileRel }),
        operations: ops,
        note: '工作台在线编辑 Excel',
        ...(baseSha1Ref.current !== '' ? { expectedSha1: baseSha1Ref.current } : {}),
        ...(forceOverwrite ? { forceOverwrite: true } : {}),
      })
      if (j.ok !== true) {
        if (j.code === 'XLSX_CONFLICT') {
          setConflictDetected(true)
          setAskCancel(false)
          setAskRefresh(false)
          setError(j.error || '该表格刚刚已被工作台助手或其他窗口更新，为防止覆盖最新内容已暂停保存，请先加载最新表格或确认覆盖保存')
          return
        }
        setConflictDetected(false)
        setError(j.error || '保存失败')
        return
      }
      if (typeof j.sha1 === 'string' && j.sha1.trim() !== '') {
        baseSha1Ref.current = j.sha1.trim().toLowerCase()
      }
      setConflictDetected(false)
      setAskCancel(false)
      setAskRefresh(false)
      if (Array.isArray(j.sheets)) {
        sheetsRef.current = j.sheets
        setSheets(j.sheets)
      }
      pendingOpsRef.current = []
      setPendingOps([])
      const emptyDirty = new Set<string>()
      dirtyCellKeysRef.current = emptyDirty
      setDirtyCellKeys(emptyDirty)
      resetHistory()
      const verTip = j.version != null ? `（已归档 v${j.version}）` : ''
      const recalcTip = (j.recalculatedFormulas ?? 0) > 0 ? `，重算 ${j.recalculatedFormulas} 个公式` : ''
      props.toast(`已保存 Excel${verTip}${recalcTip}`)
      props.onSaved()
      if (closeAfterSave) {
        props.onClose()
      }
    } catch (e) {
      setConflictDetected(false)
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setSaving(false)
    }
  }

  const handleOpenLocalFile = async (): Promise<void> => {
    if (openingLocal || effectiveFileRel === '') return
    setOpeningLocal(true)
    try {
      const targetPath = joinClientPath(props.dir, effectiveFileRel)
      const j = await apiPost<{ ok?: boolean; via?: string; path?: string; error?: string }>(API + '/unit/open-file', {
        dialog: props.dir,
        path: targetPath,
        clientBridge: hasDshmFilePreviewBridge(),
      })
      if (j.ok !== true) {
        props.toast(String(j.error ?? '打开本地文件失败'))
        return
      }
      if (j.via === 'dshm-bridge') {
        const r = invokeDshmFilePreview(typeof j.path === 'string' && j.path !== '' ? j.path : targetPath)
        if (!r.ok) { props.toast(r.error); return }
        props.toast('正在打开系统预览')
      }
    } catch (e) {
      props.toast('打开失败：' + (e instanceof Error ? e.message : String(e)))
    } finally {
      setOpeningLocal(false)
    }
  }

  const handleRefresh = async (): Promise<void> => {
    if (loading || saving) return
    flushActiveInput()
    if (pendingOpsRef.current.length > 0) {
      setAskCancel(false)
      setAskRefresh(true)
      return
    }
    setInlineEditing(false)
    const loaded = await loadWorkbook()
    if (loaded) {
      props.toast('已刷新表格最新内容')
    }
  }

  const handleDiscardChanges = (): void => {
    if (loading || saving || pendingOpsRef.current.length === 0) return
    flushActiveInput()
    setAskCancel(false)
    setAskRefresh(true)
  }

  const requestClose = (): void => {
    if (saving) return
    flushActiveInput()
    if (pendingOpsRef.current.length === 0) {
      props.onClose()
      return
    }
    setAskRefresh(false)
    setAskCancel(true)
  }

  const cancelInlineEdit = (): void => {
    cancelInlineBlurRef.current = true
    setInlineEditing(false)
  }

  const handleEscape = (): void => {
    if (getFormatPainterState().mode !== 'off') {
      clearSharedFormatPainter()
      return
    }
    if (rangeSelectMode) {
      exitRangeSelectMode()
      return
    }
    if (inlineEditing) {
      cancelInlineEdit()
      return
    }
    const barSnap = formulaBarHandleRef.current?.getEditSnapshot()
    if (barSnap != null && barSnap.focused) {
      return
    }
    const hasFloatingImOverlay = typeof document !== 'undefined' && document.querySelector('.sw-im-mask:not(.is-pinned)') != null
    const action = resolveXlsxModalEscapeAction({
      inlineEditing,
      hasFloatingImOverlay,
      askCancel,
      askRefresh,
      isFullscreen,
      saving,
    })
    if (action === 'exit-inline') {
      cancelInlineEdit()
    } else if (action === 'dismiss-guard') {
      setAskCancel(false)
      setAskRefresh(false)
    } else if (action === 'exit-fullscreen') {
      setFullscreen(false)
    } else if (action === 'close') {
      requestClose()
    }
  }

  const switchEditView = (next: XlsxEditorViewMode): void => {
    if (next === editView) return
    if (next === 'view') {
      flushActiveInput()
      setInlineEditing(false)
      exitRangeSelectMode()
    }
    setEditView(next)
  }

  // 全局快捷键 + 非编辑态键盘光标导航（单次挂载，消除换行反复解绑重绑）
  const keyHandlerRef = useRef<(e: KeyboardEvent) => void>(() => {})
  keyHandlerRef.current = (e: KeyboardEvent): void => {
    const evtTarget = e.target as HTMLElement | null
    if (evtTarget != null && typeof evtTarget.closest === 'function' && evtTarget.closest('.sw-im-modal,.sw-im-portal,.sw-im-libpop,.sw-im-imgbox') != null) return
    if (isModKey(e)) {
      const k = shortcutKeyOf(e)
      if (!e.shiftKey && k === 's') {
        e.preventDefault()
        e.stopPropagation()
        flushActiveInput()
        if (pendingOpsRef.current.length === 0) {
          if (!loading && !saving) props.toast('当前没有未保存的修改')
          return
        }
        void handleSave(false)
        return
      }
      if (editView !== 'edit') return
      const tag = (evtTarget?.tagName ?? '').toUpperCase()
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return
      if (!e.shiftKey && !e.altKey && k === 'a') {
        e.preventDefault()
        e.stopPropagation()
        selectAllSheetCells()
        return
      }
      if (!e.shiftKey && k === 'b') {
        e.preventDefault()
        e.stopPropagation()
        const curSheet = sheetsRef.current[activeIdxRef.current]
        const curKey = `${selectedRef.current.r}:${selectedRef.current.c}`
        const curCell = cellMapRef.current.sheet === curSheet
          ? cellMapRef.current.map.get(curKey)
          : curSheet?.cells.find((x) => x.r === selectedRef.current.r && x.c === selectedRef.current.c)
        handleStyleSelection({ bold: !(curCell?.bold === true) })
        return
      }
      if (!e.shiftKey && k === 'z') {
        e.preventDefault()
        e.stopPropagation()
        if (historyRef.current.past.length > 0) handleUndo()
        return
      }
      if ((k === 'y' && !e.shiftKey) || (e.shiftKey && k === 'z')) {
        e.preventDefault()
        e.stopPropagation()
        if (historyRef.current.future.length > 0) handleRedo()
        return
      }
      return
    }
    if (e.altKey || loading || saving || activeSheet == null || inlineEditing) return
    const tag = (evtTarget?.tagName ?? '').toUpperCase()
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || evtTarget?.isContentEditable === true) return
    const maxRowIdx = Math.max(0, rowCount - 1)
    const maxColIdx = Math.max(0, colCount - 1)
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown' || e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault()
      e.stopPropagation()
      const dr = e.key === 'ArrowUp' ? -1 : (e.key === 'ArrowDown' ? 1 : 0)
      const dc = e.key === 'ArrowLeft' ? -1 : (e.key === 'ArrowRight' ? 1 : 0)
      if (e.shiftKey) {
        const nextExt = {
          r: Math.max(0, Math.min(maxRowIdx, selExtentRef.current.r + dr)),
          c: Math.max(0, Math.min(maxColIdx, selExtentRef.current.c + dc)),
        }
        selExtentRef.current = nextExt
        setSelExtent(nextExt)
        ensureCellVisible(nextExt.r, nextExt.c)
      } else {
        const nr = Math.max(0, Math.min(maxRowIdx, selectedRef.current.r + dr))
        const nc = Math.max(0, Math.min(maxColIdx, selectedRef.current.c + dc))
        setSingleSelection(nr, nc)
        ensureCellVisible(nr, nc)
      }
      return
    }
    if (e.key === 'Tab') {
      e.preventDefault()
      e.stopPropagation()
      let nr = selectedRef.current.r
      let nc = selectedRef.current.c + (e.shiftKey ? -1 : 1)
      if (nc > maxColIdx) {
        if (nr < maxRowIdx) { nr += 1; nc = 0 }
        else nc = maxColIdx
      } else if (nc < 0) {
        if (nr > 0) { nr -= 1; nc = maxColIdx }
        else nc = 0
      }
      setSingleSelection(nr, nc)
      ensureCellVisible(nr, nc)
      return
    }
    if (e.key === 'Enter') {
      if (tag === 'BUTTON') return
      e.preventDefault()
      e.stopPropagation()
      const nr = e.shiftKey
        ? Math.max(0, selectedRef.current.r - 1)
        : Math.min(maxRowIdx, selectedRef.current.r + 1)
      setSingleSelection(nr, selectedRef.current.c)
      ensureCellVisible(nr, selectedRef.current.c)
      return
    }
    if (e.key === 'F2') {
      if (editView !== 'edit') return
      e.preventDefault()
      e.stopPropagation()
      const curCell = cellMap.get(`${selectedRef.current.r}:${selectedRef.current.c}`)
      setInlineDraft(formatCellFormulaValue(curCell))
      setInlineEditing(true)
    }
  }
  useEffect(() => {
    if (typeof document === 'undefined') return
    const onKey = (e: KeyboardEvent): void => { keyHandlerRef.current(e) }
    document.addEventListener('keydown', onKey, true)
    return () => { document.removeEventListener('keydown', onKey, true) }
  }, [])

  const resolvedSub = (props.sub ?? '').trim() !== '' ? props.sub!.trim() : props.title
  const mobileTitle = (() => {
    const firstPart = resolvedSub.split('·')[0]?.trim() ?? ''
    return firstPart !== '' ? firstPart : props.title
  })()
  const mobileVerPart = (() => {
    const parts = resolvedSub.split('·').map((s) => s.trim()).filter((s) => s !== '')
    return parts.length > 1 ? parts.slice(1).join(' · ') : ''
  })()

  const desktopSubMeta = loading
    ? '正在读取工作簿…'
    : activeSheet == null
      ? '共 0 个工作表'
      : '共 ' + String(sheets.length) + ' 个工作表 · ' + String(activeSheet.rowsCount) + ' 行 × ' + String(activeSheet.colsCount) + ' 列'

  const mobileSubMeta = (() => {
    const parts: string[] = []
    if (mobileVerPart !== '') parts.push(mobileVerPart)
    if (!loading && activeSheet != null) {
      parts.push(String(activeSheet.rowsCount) + '×' + String(activeSheet.colsCount))
    }
    if (pendingOps.length > 0) parts.push('已改 ' + String(pendingOps.length) + ' 处')
    return parts.join(' · ')
  })()

  const saveBtnLabel = effectiveNodeId !== '' ? '保存为新版本' : '保存修改'

  const helpItems = useMemo(() => {
    const items: Array<string | { label: string; value: string }> = []
    if (effectiveFileRel !== '') {
      items.push({ label: '文件路径', value: effectiveFileRel })
    }
    if (sheets.length > 0) {
      items.push({ label: '工作表数', value: String(sheets.length) + ' 个' })
    }
    items.push('支持鼠标拖拽、Shift+点击或开启「连选多格」框选矩形区域，批量设置底纹色、加粗、文字颜色或使用格式刷。')
    items.push('双击单元格或通过 fx 公式栏修改并回车提交，支持函数自动补全、Σ 求和与多格选区实时统计。')
    items.push('快捷键：Ctrl+A 全选整表 · Ctrl+S 保存 · Ctrl+Z 撤销 · Ctrl+Y / Ctrl+Shift+Z 重做 · Ctrl+B 加粗 · Esc 取消输入或退出全屏。')
    return items
  }, [effectiveFileRel, sheets.length])

  const helpBtnEl = h(InfoHelpButton, {
    title: '表格编辑与保存说明',
    items: helpItems,
  })

  const viewModeSegEl = h('div', { className: 'sw-edseg', role: 'group', 'aria-label': '视图模式' },
    h('button', {
      type: 'button',
      className: 'sw-edseg-b' + (editView === 'view' ? ' on' : ''),
      title: '切换为纯净阅览模式（隐藏编辑工具栏与公式栏）',
      onClick: () => switchEditView('view'),
    }, '浏览'),
    h('button', {
      type: 'button',
      className: 'sw-edseg-b' + (editView === 'edit' ? ' on' : ''),
      title: '编辑模式（支持框选样式、公式栏与行列操作）',
      onClick: () => switchEditView('edit'),
    }, '编辑'),
  )

  const refreshBtnEl = h('button', {
    type: 'button',
    className: 'sw-mini',
    disabled: loading || saving,
    title: '重新读取最新表格内容',
    onClick: () => { void handleRefresh() },
  }, '刷新')

  const openLocalBtnEl = effectiveFileRel !== ''
    ? h('button', {
      type: 'button',
      className: 'sw-mini',
      disabled: openingLocal,
      title: '用系统默认程序（Excel / WPS）打开此表格文件',
      onClick: () => { void handleOpenLocalFile() },
    }, openingLocal ? '打开中…' : '本地打开')
    : null

  const headControls = isMobile
    ? h(HScrollBar, {
      className: 'sw-edhead-acts-hs',
      innerClassName: 'sw-edhead-acts is-mobile',
      size: 'sub',
      fadeBg: 'var(--sw-modal-bg, var(--sw-pane-main, #ffffff))',
    },
      viewModeSegEl,
      refreshBtnEl,
      openLocalBtnEl,
      h('button', {
        type: 'button',
        className: 'sw-btn pri sw-artedit-mob-save',
        disabled: saving || loading || pendingOps.length === 0,
        onClick: () => { void handleSave(false) },
      }, h(UiIcon, { name: 'save' }), saving ? '保存中…' : '保存'),
      helpBtnEl,
    )
    : h('div', { className: 'sw-edhead-acts' },
      viewModeSegEl,
      refreshBtnEl,
      openLocalBtnEl,
      helpBtnEl,
      h('button', {
        type: 'button',
        className: 'sw-imp-fsbtn' + (isFullscreen ? ' on' : ''),
        title: isFullscreen ? '退出全屏 (Esc)' : '全屏编辑',
        'aria-label': isFullscreen ? '退出全屏 (Esc)' : '全屏编辑',
        'aria-pressed': isFullscreen,
        onClick: () => setFullscreen((v) => !v),
      },
        isFullscreen
          ? h('svg', { width: 15, height: 15, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true' },
            h('path', { d: 'M6 2.5v3.5H2.5M10 2.5v3.5h3.5M6 13.5V10H2.5M10 13.5V10h3.5' }),
          )
          : h('svg', { width: 15, height: 15, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true' },
            h('path', { d: 'M2.5 6V2.5H6M13.5 6V2.5H10M2.5 10v3.5H6M13.5 10v3.5H10' }),
          ),
      ),
    )

  const preventBlur = (e: { preventDefault(): void }): void => { e.preventDefault() }
  const btnCls = 'sw-be-btn'
  const sepCls = 'sw-be-sep'
  const toolDisabled = loading || saving || activeSheet == null
  const isPaintingExcel = formatPainter.mode !== 'off' && formatPainter.sample?.kind === 'table-cell'

  const excelToolbarNode = h('div', {
    className: 'sw-ribbon-bar sw-utbl-ribbon',
    role: 'toolbar',
    'aria-label': '在线表格样式与行列工具条',
  },
    h(ToolbarDropdown, {
      key: 'xlsx-rc',
      label: '行列 ▾',
      title: '插入或删除选中行',
      btnClassName: btnCls,
      disabled: toolDisabled,
    },
      h('button', { type: 'button', className: btnCls, disabled: toolDisabled, onMouseDown: preventBlur, onClick: () => handleInsertRow(selRect.r0 + 1) }, '↑ 上方插行'),
      h('button', { type: 'button', className: btnCls, disabled: toolDisabled, onMouseDown: preventBlur, onClick: () => handleInsertRow(selRect.r1 + 2) }, '↓ 下方插行'),
      h('div', { style: { height: '1px', background: 'var(--sw-hairline, #e2e8f0)', margin: '3px 0' } }),
      h('button', {
        type: 'button',
        className: btnCls + ' danger',
        disabled: toolDisabled,
        onMouseDown: preventBlur,
        onClick: handleDeleteSelectedRows,
      }, selRect.r1 > selRect.r0 ? `删除选中 ${selRect.r1 - selRect.r0 + 1} 行` : '删除选中行'),
    ),
    h('button', {
      key: 'xlsx-rng',
      type: 'button',
      className: btnCls + (rangeSelectMode ? ' on' : '') + ' sw-utbl-range-btn',
      'aria-pressed': rangeSelectMode,
      disabled: toolDisabled,
      title: rangeSelectMode
        ? (rangeAwaitingEnd ? '已选起点，请点击终点单元格完成框选（再次点击退出）' : '请先点击起点单元格，再点击终点单元格（再次点击退出）')
        : '开启连选多格模式：无需鼠标拖拽，依次点击起点与终点即可框选矩形区域',
      onMouseDown: preventBlur,
      onClick: () => {
        if (rangeSelectMode) exitRangeSelectMode()
        else { setRangeSelectMode(true); setRangeAwaitingEnd(false) }
      },
    }, rangeSelectMode ? (rangeAwaitingEnd ? '连选·选终点' : '连选·选起点') : '连选多格'),
    h('span', { key: 'xlsx-s1', className: sepCls }),
    h(ColorSwatchDropdown, {
      key: 'xlsx-fill',
      mode: 'shading',
      color: selCell?.fill ?? '',
      btnClassName: btnCls,
      title: `设置 ${selRangeRef} 单元格底纹色`,
      onSelectColor: (hex) => { if (!toolDisabled) handleStyleSelection({ fill: hex }) },
      onClearColor: () => { if (!toolDisabled) handleStyleSelection({ fill: 'none' }) },
    }),
    h('button', {
      key: 'xlsx-bold',
      type: 'button',
      className: btnCls + (selCell?.bold === true ? ' on' : ''),
      style: { fontWeight: 700, padding: '0 6px' },
      disabled: toolDisabled,
      title: `切换 ${selRangeRef} 加粗（Ctrl+B）`,
      onMouseDown: preventBlur,
      onClick: () => handleStyleSelection({ bold: !(selCell?.bold === true) }),
    }, 'B'),
    h(FontColorPickerButton, {
      key: 'xlsx-fcol',
      color: selCell?.fontColor ?? '',
      btnClassName: btnCls,
      title: `设置 ${selRangeRef} 文字颜色`,
      onSelectColor: (hex) => { if (!toolDisabled) handleStyleSelection({ fontColor: hex }) },
      onClearColor: () => { if (!toolDisabled) handleStyleSelection({ fontColor: 'none' }) },
    }),
    h(FormatPainterButton, {
      key: 'xlsx-fp',
      btnClassName: btnCls,
      compact: true,
      expectedKind: 'table-cell',
      onSample: sampleActiveExcelCellFormat,
      toast: props.toast,
    }),
  )

  const vvKbOpen = vvRect?.kbOpen === true
  const vvWrapStyle: Record<string, string> | undefined = (isMobile || vvKbOpen) && vvRect != null
    ? { '--sw-vv-h': String(vvRect.h) + 'px', '--sw-vv-top': String(vvRect.top) + 'px' }
    : undefined

  const modalBody = h(UnifiedDocRibbon, {
    active: editView === 'edit',
    isMobile,
    hideFollow: true,
    canUndo: history.past.length > 0,
    canRedo: history.future.length > 0,
    undoDisabled: loading || saving,
    redoDisabled: loading || saving,
    onUndo: handleUndo,
    onRedo: handleRedo,
    dirtyPill: pendingOps.length > 0
      ? h('span', { className: 'sw-inline-dirty' }, '已修改 ' + String(pendingOps.length) + ' 处')
      : null,
    discard: isMobile
      ? null
      : {
        label: '放弃修改',
        disabled: loading || saving || pendingOps.length === 0,
        title: '放弃所有未保存的修改并重新加载表格',
        onClick: handleDiscardChanges,
      },
    save: isMobile
      ? null
      : {
        label: saving ? '保存中…' : saveBtnLabel,
        icon: h(UiIcon, { name: 'save' }),
        disabled: saving || loading || pendingOps.length === 0,
        title: '保存表格修改（Ctrl+S）',
        onClick: () => { void handleSave(false) },
      },
    ariaLabel: '在线表格编辑功能区',
    slotAriaLabel: '在线表格样式按钮区',
    floatAriaLabel: '自由悬浮表格样式工具栏',
    floatIdleHint: '选择单元格以调整表格样式',
    render: (ribbon) => h('div', { className: 'sw-art-editmodal sw-xlsx-body' },
      ribbon.portalTarget != null ? createPortal(excelToolbarNode, ribbon.portalTarget) : null,

      // 非冲突错误提示条（桌面端与移动端共用）
      error !== '' && !conflictDetected
        ? h('div', { className: 'sw-artedit-moberr', role: 'alert' }, error)
        : null,

      // 冲突守卫提示条（409 XLSX_CONFLICT）
      conflictDetected && error !== ''
        ? h('div', { className: 'sw-closeguard', role: 'alert' },
          h('span', null, '该表格内容已在外部更新：' + error),
          h('span', { className: 'sw-grow' }),
          h('button', {
            type: 'button',
            className: 'sw-btn pri',
            disabled: loading || saving,
            onClick: () => {
              setInlineEditing(false)
              void loadWorkbook()
            },
          }, loading ? '加载中…' : '重新加载最新内容'),
          h('button', {
            type: 'button',
            className: 'sw-btn danger',
            disabled: loading || saving,
            onClick: () => { void handleSave(true) },
          }, saving ? '保存中…' : '仍以当前编辑覆盖保存'),
          h('button', {
            type: 'button',
            className: 'sw-btn',
            disabled: loading || saving,
            onClick: () => {
              setConflictDetected(false)
              setError('')
            },
          }, '关闭提示'),
        )
        : null,

      // 未保存关闭守卫提示条
      askCancel
        ? h('div', { className: 'sw-closeguard', role: 'alert' },
          h('span', null, '表格内容有改动未保存，关闭会丢掉。'),
          h('span', { className: 'sw-grow' }),
          h('button', {
            type: 'button',
            className: 'sw-btn pri',
            disabled: saving,
            onClick: () => { void handleSave(false, true) },
          }, saving ? '保存中…' : '保存'),
          h('button', {
            type: 'button',
            className: 'sw-btn danger',
            disabled: saving,
            onClick: props.onClose,
          }, '放弃'),
        )
        : null,

      // 未保存刷新/放弃确认提示条
      askRefresh
        ? h('div', { className: 'sw-closeguard', role: 'alert' },
          h('span', null, '表格内容有改动未保存，确认放弃当前修改并重新加载最新文件？'),
          h('span', { className: 'sw-grow' }),
          h('button', {
            type: 'button',
            className: 'sw-btn danger',
            disabled: loading || saving,
            onClick: () => {
              setAskRefresh(false)
              setInlineEditing(false)
              void loadWorkbook().then((loaded) => {
                if (loaded) props.toast('已放弃修改并重新加载表格')
              })
            },
          }, loading ? '加载中…' : '放弃修改并重载'),
          h('button', {
            type: 'button',
            className: 'sw-btn',
            disabled: loading || saving,
            onClick: () => setAskRefresh(false),
          }, '取消'),
        )
        : null,

      ribbon.topRibbonEl,

      // 共用公式栏（仅编辑态显示）
      editView === 'edit' && activeSheet != null
        ? h(TableFormulaBar, {
          coord: formatTableSelectionCoord(selected, selExtent),
          value: activeFormulaValue,
          hasFormula: activeHasFormula,
          result: activeFormulaResult,
          showCoords,
          isFullTableSelected: isFullSheetSelected,
          onSelectAll: selectAllSheetCells,
          barHandleRef: formulaBarHandleRef,
          onToggleCoords: () => setShowCoords((v) => !v),
          onAutoSum: handleAutoSum,
          onNumberFormat: handleNumberFormat,
          onCommit: (nextVal) => commitCellEdit(selected.r, selected.c, nextVal),
        })
        : null,

      // 顶部紧凑可拖滚工作表切换栏 + 主表格画布 + 多格选区实时统计条
      h('div', { className: 'sw-xlsx-stage' },
        sheets.length > 0
          ? h('div', {
            ref: sheetTabsWrapRef,
            className: 'sw-xlsx-tabs',
            role: 'tablist',
            'aria-label': '工作表切换',
            'data-sw-no-swipe-back': '1',
          },
            h(HScrollBar, {
              className: 'sw-xlsx-tabs-hs',
              innerClassName: 'sw-xlsx-tabs-in',
              size: 'sub',
              fadeBg: 'var(--sw-xlsx-tabs-bg, var(--sw-soft, #f8fafc))',
              'aria-label': '工作表切换',
            },
              sheets.map((sh, idx) => h('button', {
                key: sh.name + ':' + String(idx),
                type: 'button',
                role: 'tab',
                'aria-selected': idx === activeIdx,
                className: 'sw-xlsx-tab' + (idx === activeIdx ? ' on' : ''),
                onClick: () => {
                  if (inlineEditing) {
                    commitCellEdit(selected.r, selected.c, inlineDraft)
                    setInlineEditing(false)
                  }
                  activeIdxRef.current = idx
                  setActiveIdx(idx)
                  setSingleSelection(0, 0)
                },
              }, sh.name)),
            ),
          )
          : null,

        h('div', {
          ref: gridWrapRef,
          className: 'sw-xlsx-gridwrap',
          onScroll: handleGridScroll,
        },
          loading
            ? h('div', { className: 'sw-xlsx-empty' }, '正在读取 Excel 工作簿…')
            : activeSheet == null
              ? h('div', { className: 'sw-xlsx-empty' }, error !== '' ? error : '未找到可编辑的工作表')
              : (() => {
                if (lastCachedSheetIdRef.current !== activeSheetId) {
                  rowVNodeCacheRef.current.clear()
                  lastCachedSheetIdRef.current = activeSheetId
                }
                const totalVisualCols = colCount + (showCoords ? 1 : 0)
                const resolveCellTarget = (rawTarget: unknown): { r: number; c: number } | null => {
                  const el = rawTarget as HTMLElement | null
                  if (el == null || typeof el.closest !== 'function') return null
                  const td = el.closest('td[data-xlsx-r][data-xlsx-c]') as HTMLElement | null
                  if (td == null) return null
                  const r = Number(td.getAttribute('data-xlsx-r'))
                  const c = Number(td.getAttribute('data-xlsx-c'))
                  return Number.isInteger(r) && Number.isInteger(c) ? { r, c } : null
                }
                const resolveRowHdTarget = (rawTarget: unknown): number | null => {
                  const el = rawTarget as HTMLElement | null
                  if (el == null || typeof el.closest !== 'function') return null
                  const td = el.closest('td[data-xlsx-rowhd]') as HTMLElement | null
                  if (td == null) return null
                  const r = Number(td.getAttribute('data-xlsx-rowhd'))
                  return Number.isInteger(r) ? r : null
                }
                const onTbodyMouseDown = (ev: { target?: unknown; button?: number; shiftKey?: boolean; preventDefault(): void }): void => {
                  if (resolveRowHdTarget(ev.target) != null) {
                    preventBlur(ev)
                    return
                  }
                  const pos = resolveCellTarget(ev.target)
                  if (pos == null) return
                  if (ev.button != null && ev.button !== 0) return
                  const { r, c } = pos
                  const isAnchor = selectedRef.current.r === r && selectedRef.current.c === c
                  if (inlineEditing && !isAnchor) {
                    commitCellEdit(selectedRef.current.r, selectedRef.current.c, inlineDraft)
                    setInlineEditing(false)
                  }
                  if (inlineEditing && isAnchor) return
                  if (rangeSelectMode && editView === 'edit') {
                    if (!rangeAwaitingEnd) {
                      setSingleSelection(r, c)
                      setRangeAwaitingEnd(true)
                    } else {
                      selExtentRef.current = { r, c }
                      setSelExtent({ r, c })
                      exitRangeSelectMode()
                      if (getFormatPainterState().mode !== 'off' && getFormatPainterState().sample?.kind === 'table-cell') {
                        applyPainterToCurrentSelection()
                      }
                    }
                    return
                  }
                  if (ev.shiftKey) {
                    selExtentRef.current = { r, c }
                    setSelExtent({ r, c })
                    if (getFormatPainterState().mode !== 'off' && getFormatPainterState().sample?.kind === 'table-cell') {
                      applyPainterToCurrentSelection()
                    }
                    return
                  }
                  setSingleSelection(r, c)
                  if (editView === 'edit') {
                    dragSelectingRef.current = true
                  }
                }
                const onTbodyClick = (ev: { target?: unknown; shiftKey?: boolean }): void => {
                  const r = resolveRowHdTarget(ev.target)
                  if (r == null) return
                  if (inlineEditing) {
                    commitCellEdit(selectedRef.current.r, selectedRef.current.c, inlineDraft)
                    setInlineEditing(false)
                  }
                  exitRangeSelectMode()
                  const effRows = Math.max(rowCount, activeSheet.rowsCount)
                  const effCols = Math.max(1, activeSheet.colsCount)
                  const sel = buildRowSelection(r, effRows, effCols, ev.shiftKey === true ? selectedRef.current.r : undefined)
                  selectedRef.current = sel.anchor
                  selExtentRef.current = sel.extent
                  setSelected(sel.anchor)
                  setSelExtent(sel.extent)
                }
                const onTbodyMouseOver = (ev: { target?: unknown }): void => {
                  if (!dragSelectingRef.current) return
                  const pos = resolveCellTarget(ev.target)
                  if (pos == null) return
                  if (selExtentRef.current.r === pos.r && selExtentRef.current.c === pos.c) return
                  selExtentRef.current = pos
                  setSelExtent(pos)
                }
                const onTbodyDoubleClick = (ev: { target?: unknown }): void => {
                  if (editView !== 'edit') return
                  if (getFormatPainterState().mode !== 'off') return
                  const pos = resolveCellTarget(ev.target)
                  if (pos == null) return
                  const cell = cellMap.get(`${pos.r}:${pos.c}`)
                  setSingleSelection(pos.r, pos.c)
                  setInlineDraft(formatCellFormulaValue(cell))
                  setInlineEditing(true)
                }
                const rowNodes: unknown[] = []
                if (rowWindow.topSpacerPx > 0) {
                  rowNodes.push(h('tr', {
                    key: 'xlsx-vtop',
                    'aria-hidden': 'true',
                    style: { height: String(rowWindow.topSpacerPx) + 'px' },
                  }, h('td', { colSpan: totalVisualCols, style: { padding: 0, border: 'none' } })))
                }
                for (let r = rowWindow.start; r <= rowWindow.end && r < rowCount; r += 1) {
                  const rowInSel = r >= selRect.r0 && r <= selRect.r1
                  const anchorCol = selected.r === r ? selected.c : -1
                  const isEditingRow = anchorCol >= 0 && inlineEditing && editView === 'edit'
                  const dirtyRowSig = dirtyByRow.sigs.get(r) ?? ''
                  const rowSig = [
                    String(activeSheetId),
                    isDark ? '1' : '0',
                    showCoords ? '1' : '0',
                    editView,
                    String(colCount),
                    dirtyRowSig,
                    rowInSel ? `1:${selRect.c0}:${selRect.c1}:${isMultiSel ? '1' : '0'}` : '0',
                    String(anchorCol),
                    isEditingRow ? `E:${inlineDraft}` : '',
                  ].join('|')
                  const cachedRow = rowVNodeCacheRef.current.get(r)
                  if (cachedRow != null && cachedRow.sig === rowSig) {
                    rowNodes.push(cachedRow.vnode)
                    continue
                  }
                  const dirtyCols = dirtyByRow.cols.get(r)
                  const cellsNodes: unknown[] = []
                  if (showCoords) {
                    cellsNodes.push(h('td', {
                      key: 'rhd-' + String(r),
                      'data-xlsx-rowhd': String(r),
                      className: 'sw-xlsx-rowhd' + (rowInSel ? ' is-sel' : ''),
                      title: '点击选中整行（Shift+点击连选多行）',
                    }, String(r + 1)))
                  }
                  for (let c = 0; c < colCount; c += 1) {
                    const key = `${r}:${c}`
                    if (mergeMeta.covered.has(key)) continue
                    const span = mergeMeta.spans.get(key)
                    const cell = cellMap.get(key)
                    const isAnchor = anchorCol === c
                    const inRange = isMultiSel && rowInSel && c >= selRect.c0 && c <= selRect.c1
                    const ref = colLetters[c] + String(r + 1)
                    const isDirty = dirtyCols != null && dirtyCols.has(c)
                    const hasFormula = cell?.formula != null && cell.formula !== ''
                    const styleMeta = cellDisplayStyleMap.get(key)
                    const cellCls = 'sw-xlsx-cell'
                      + (isAnchor ? ' is-sel' : '')
                      + (inRange ? ' is-in-range' : '')
                      + (isAnchor && isEditingRow ? ' is-editing' : '')
                      + (isDirty ? ' is-dirty' : '')
                      + (hasFormula ? ' is-formula' : '')
                      + (cell?.bold === true ? ' is-bold' : '')
                      + (styleMeta?.hasFill === true ? ' has-fill' : '')
                    cellsNodes.push(h('td', {
                      key: 'cell-' + key,
                      'data-xlsx-r': String(r),
                      'data-xlsx-c': String(c),
                      className: cellCls,
                      ...(span != null && span.rowSpan > 1 ? { rowSpan: span.rowSpan } : {}),
                      ...(span != null && span.colSpan > 1 ? { colSpan: span.colSpan } : {}),
                      title: hasFormula ? `公式：=${cell!.formula}` : ref,
                      ...(styleMeta?.style != null ? { style: styleMeta.style } : {}),
                    },
                      isDirty && styleMeta?.hasFill === true
                        ? h('span', { className: 'sw-xlsx-dirty-mark', 'aria-hidden': 'true' })
                        : null,
                      isAnchor && isEditingRow
                        ? h('input', {
                          ref: inlineInputRef,
                          type: 'text',
                          className: 'sw-xlsx-inline-in',
                          value: inlineDraft,
                          onInput: (ev: { target: { value: string } }) => setInlineDraft(ev.target.value),
                          onChange: (ev: { target: { value: string } }) => setInlineDraft(ev.target.value),
                          onKeyDown: (ev: { key: string; shiftKey?: boolean; preventDefault(): void }) => {
                            if (ev.key === 'Enter') {
                              ev.preventDefault()
                              cancelInlineBlurRef.current = true
                              commitCellEdit(r, c, inlineDraft)
                              setInlineEditing(false)
                              const nextR = ev.shiftKey === true
                                ? Math.max(0, r - 1)
                                : Math.min(rowCount - 1, r + 1)
                              setSingleSelection(nextR, c)
                              ensureCellVisible(nextR, c)
                            } else if (ev.key === 'Tab') {
                              ev.preventDefault()
                              cancelInlineBlurRef.current = true
                              commitCellEdit(r, c, inlineDraft)
                              setInlineEditing(false)
                              const nextC = ev.shiftKey === true
                                ? Math.max(0, c - 1)
                                : Math.min(colCount - 1, c + 1)
                              setSingleSelection(r, nextC)
                              ensureCellVisible(r, nextC)
                            } else if (ev.key === 'Escape') {
                              ev.preventDefault()
                              cancelInlineEdit()
                            }
                          },
                          onBlur: () => {
                            if (cancelInlineBlurRef.current) {
                              cancelInlineBlurRef.current = false
                              return
                            }
                            commitCellEdit(r, c, inlineDraft)
                            setInlineEditing(false)
                          },
                        })
                        : (cell?.text ?? ''),
                    ))
                  }
                  const trNode = h('tr', { key: 'row-' + String(r) }, cellsNodes)
                  rowVNodeCacheRef.current.set(r, { sig: rowSig, vnode: trNode })
                  rowNodes.push(trNode)
                }
                if (rowWindow.bottomSpacerPx > 0) {
                  rowNodes.push(h('tr', {
                    key: 'xlsx-vbot',
                    'aria-hidden': 'true',
                    style: { height: String(rowWindow.bottomSpacerPx) + 'px' },
                  }, h('td', { colSpan: totalVisualCols, style: { padding: 0, border: 'none' } })))
                }
                return h('table', {
                  className: 'sw-xlsx-table'
                    + (editView === 'view' ? ' is-readonly' : '')
                    + (rangeSelectMode ? ' range-mode' : '')
                    + (isPaintingExcel ? ' is-format-painting' : ''),
                },
                  showCoords
                    ? h('thead', null,
                      h('tr', null,
                        h('th', {
                          className: 'sw-xlsx-corner' + (isFullSheetSelected ? ' is-sel' : ''),
                          title: '全选当前工作表（Ctrl+A）',
                          'aria-label': '全选当前工作表',
                          onMouseDown: preventBlur,
                          onClick: selectAllSheetCells,
                        }, '#'),
                        colLetters.map((colLbl, c) => h('th', {
                          key: 'col-' + String(c),
                          className: 'sw-xlsx-colhd' + (c >= selRect.c0 && c <= selRect.c1 ? ' is-sel' : ''),
                          title: '点击选中整列（Shift+点击连选多列）',
                          onMouseDown: preventBlur,
                          onClick: (ev: { shiftKey?: boolean }) => {
                            if (inlineEditing) {
                              commitCellEdit(selected.r, selected.c, inlineDraft)
                              setInlineEditing(false)
                            }
                            exitRangeSelectMode()
                            const effRows = Math.max(1, activeSheet.rowsCount)
                            const effCols = Math.max(colCount, activeSheet.colsCount)
                            const sel = buildColSelection(c, effRows, effCols, ev.shiftKey === true ? selectedRef.current.c : undefined)
                            selectedRef.current = sel.anchor
                            selExtentRef.current = sel.extent
                            setSelected(sel.anchor)
                            setSelExtent(sel.extent)
                          },
                        }, colLbl)),
                      ),
                    )
                    : null,
                  h('tbody', {
                    onMouseDown: onTbodyMouseDown,
                    onClick: onTbodyClick,
                    onMouseOver: onTbodyMouseOver,
                    onDoubleClick: onTbodyDoubleClick,
                  }, rowNodes),
                )
              })(),
        ),

        h(TableSelectionStatsBar, { stats: selStats }),
      ),

      ribbon.bottomRibbonEl,
      ribbon.floatingCardEl,
    ),
  })

  return h(Sheet, {
    key: 'xlsx-edit',
    title: isMobile ? mobileTitle : '编辑表格',
    sub: isMobile ? undefined : resolvedSub,
    subMeta: isMobile
      ? (mobileSubMeta !== '' ? h('span', null, mobileSubMeta) : undefined)
      : h('span', { className: 'sw-hint' }, desktopSubMeta),
    wide: true,
    className: 'sw-sheet-artedit sw-xlsx-sheet' + (isFullscreen ? ' is-fullscreen' : ''),
    wrapClassName: 'sw-artedit-fullwrap'
      + (vvKbOpen ? ' is-vv-kb' : '')
      + (isFullscreen ? ' is-fullscreen' : ''),
    wrapStyle: vvWrapStyle,
    onClose: requestClose,
    onEscape: handleEscape,
    headAction: headControls,
  }, modalBody)
}
