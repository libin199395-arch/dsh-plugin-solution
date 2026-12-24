/**
 * 独立 Markdown 真合并富文本表格「放大编辑」弹窗（`MdTableModal`）：
 *  - 统一复用标准 `<Sheet wide>` 外壳（支持桌面全屏与 `Esc` 分层退出不穿透底层）；
 *  - 接入 `UnifiedDocRibbon`（顶部/底部/自由悬浮工具栏 + 本地撤销/重做栈 `Ctrl+Z / Ctrl+Y` + `Ctrl+S` 应用）；
 *  - 在 `.sw-a4-paper` 白纸仿真画布上挂载 `UnifiedTableGrid`（支持 `UnifiedPaperZoomBar` + `Ctrl+滚轮` 缩放），
 *    暗黑模式下与正文/封面表格保持 100% 一致的白纸黑字所见即所得视觉。
 */
import { createElement as h, useEffect, useRef, useState } from 'react'
import type { DocFormatRecord } from '../formatlib.js'
import type { MdTable } from './mdtable.js'
import { UnifiedTableGrid, type UnifiedTableGridHandle } from './table-editor.js'
import type { FormVarMenuField } from './unified-toolbar.js'
import { Sheet, useMobileNarrow } from './ui-shared-base.js'
import { isModKey, shortcutKeyOf } from './editor-shortcuts.js'
import {
  UnifiedDocRibbon,
  UnifiedPaperZoomBar,
  a4PaperClassName,
  clampPaperZoom,
  usePaperWheelZoom,
} from './unified-doc-shell.js'

const MD_TABLE_HISTORY_LIMIT = 50

function cloneMdTableSnapshot(t: MdTable, fallbackStyle?: MdTable['tableStyle']): MdTable {
  const initStyle = t.tableStyle ?? fallbackStyle
  const formulas = t.formulas != null
    ? Object.fromEntries(Object.entries(t.formulas).map(([k, v]) => [k, { ...v }]))
    : undefined
  return {
    headers: [...t.headers],
    aligns: [...t.aligns],
    rows: t.rows.map((r) => [...r]),
    ...(initStyle != null ? { tableStyle: initStyle } : {}),
    ...(t.fontSize != null ? { fontSize: t.fontSize } : {}),
    ...(t.colWidths != null ? { colWidths: [...t.colWidths] } : {}),
    ...(t.rowHeights != null ? { rowHeights: [...t.rowHeights] } : {}),
    ...(formulas != null ? { formulas } : {}),
  }
}

export function MdTableModal(props: {
  initial: MdTable
  isEdit: boolean
  onApply: (table: MdTable) => void
  onClose: () => void
  borderless?: boolean
  onBorderlessChange?: (v: boolean) => void
  tableStyle?: 'doubleOuter' | 'grid' | 'threeLine' | 'borderless'
  onTableStyleChange?: (v: 'doubleOuter' | 'grid' | 'threeLine' | 'borderless') => void
  format?: DocFormatRecord | null
  formFields?: FormVarMenuField[]
  applyLabel?: string
}): unknown {
  const [table, setTable] = useState<MdTable>(() => {
    const initStyle = props.initial.tableStyle ?? props.tableStyle ?? (props.borderless ? 'borderless' : undefined)
    return cloneMdTableSnapshot(props.initial, initStyle)
  })
  const [undoStack, setUndoStack] = useState<MdTable[]>([])
  const [redoStack, setRedoStack] = useState<MdTable[]>([])
  const [fullscreen, setFullscreen] = useState(false)
  const [zoom, setZoom] = useState(1)
  const isMobile = useMobileNarrow(768)
  const isFullscreen = !isMobile && fullscreen
  const canvasRef = useRef<HTMLDivElement | null>(null)
  const gridCmdRef = useRef<UnifiedTableGridHandle | null>(null)
  const tableRef = useRef<MdTable>(table)
  const undoRef = useRef<MdTable[]>(undoStack)
  const redoRef = useRef<MdTable[]>(redoStack)
  const onApplyRef = useRef(props.onApply)

  tableRef.current = table
  undoRef.current = undoStack
  redoRef.current = redoStack
  onApplyRef.current = props.onApply

  const syncTableStyleCallbacks = (prevStyle: MdTable['tableStyle'], nextStyle: MdTable['tableStyle']): void => {
    if (nextStyle === prevStyle) return
    if (nextStyle != null) props.onTableStyleChange?.(nextStyle)
    props.onBorderlessChange?.(nextStyle === 'borderless')
  }

  const handleTableChange = (next: MdTable): void => {
    const prevSnap = cloneMdTableSnapshot(tableRef.current)
    const nextPast = [...undoRef.current, prevSnap]
    const trimmed = nextPast.length > MD_TABLE_HISTORY_LIMIT
      ? nextPast.slice(nextPast.length - MD_TABLE_HISTORY_LIMIT)
      : nextPast
    undoRef.current = trimmed
    redoRef.current = []
    setUndoStack(trimmed)
    setRedoStack([])
    tableRef.current = next
    setTable(next)
    syncTableStyleCallbacks(prevSnap.tableStyle, next.tableStyle)
  }

  const handleUndo = (): void => {
    if (undoRef.current.length === 0) return
    const prev = undoRef.current[undoRef.current.length - 1]
    const nextPast = undoRef.current.slice(0, -1)
    const curSnap = cloneMdTableSnapshot(tableRef.current)
    const nextFuture = [...redoRef.current, curSnap].slice(-MD_TABLE_HISTORY_LIMIT)
    undoRef.current = nextPast
    redoRef.current = nextFuture
    tableRef.current = prev
    setUndoStack(nextPast)
    setRedoStack(nextFuture)
    setTable(prev)
    syncTableStyleCallbacks(curSnap.tableStyle, prev.tableStyle)
  }

  const handleRedo = (): void => {
    if (redoRef.current.length === 0) return
    const next = redoRef.current[redoRef.current.length - 1]
    const nextFuture = redoRef.current.slice(0, -1)
    const curSnap = cloneMdTableSnapshot(tableRef.current)
    const nextPast = [...undoRef.current, curSnap].slice(-MD_TABLE_HISTORY_LIMIT)
    undoRef.current = nextPast
    redoRef.current = nextFuture
    tableRef.current = next
    setUndoStack(nextPast)
    setRedoStack(nextFuture)
    setTable(next)
    syncTableStyleCallbacks(curSnap.tableStyle, next.tableStyle)
  }

  const handleApply = (): void => {
    const latest = gridCmdRef.current != null
      ? gridCmdRef.current.flushPendingEdits()
      : tableRef.current
    tableRef.current = latest
    onApplyRef.current(latest)
  }

  const handleEscape = (): void => {
    if (isFullscreen) {
      setFullscreen(false)
      return
    }
    props.onClose()
  }

  usePaperWheelZoom(canvasRef, {
    enabled: !isMobile,
    onZoomDelta: (delta) => setZoom((z) => clampPaperZoom(z + delta)),
  })

  // 弹窗局部快捷键：Ctrl+S 应用、Ctrl+Z 撤销、Ctrl+Y / Ctrl+Shift+Z 重做
  useEffect(() => {
    if (typeof document === 'undefined') return
    const onKey = (e: KeyboardEvent): void => {
      const evtTarget = e.target as HTMLElement | null
      if (evtTarget != null && typeof evtTarget.closest === 'function' && evtTarget.closest('.sw-im-modal,.sw-im-portal,.sw-im-libpop,.sw-im-imgbox') != null) return
      if (!isModKey(e)) return
      const k = shortcutKeyOf(e)
      if (!e.shiftKey && k === 's') {
        e.preventDefault()
        e.stopPropagation()
        handleApply()
        return
      }
      const tag = (evtTarget?.tagName ?? '').toUpperCase()
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return
      if (!e.shiftKey && k === 'z') {
        e.preventDefault()
        e.stopPropagation()
        if (undoRef.current.length > 0) handleUndo()
        return
      }
      if ((k === 'y' && !e.shiftKey) || (e.shiftKey && k === 'z')) {
        e.preventDefault()
        e.stopPropagation()
        if (redoRef.current.length > 0) handleRedo()
        return
      }
    }
    document.addEventListener('keydown', onKey, true)
    return () => { document.removeEventListener('keydown', onKey, true) }
  }, [])

  const headAction = !isMobile
    ? h('div', { className: 'sw-edhead-acts' },
      h(UnifiedPaperZoomBar, {
        zoom,
        onChangeZoom: (z) => setZoom(clampPaperZoom(z)),
        ariaLabel: '表格纸面缩放控制',
        selectAriaLabel: '表格纸面缩放比例',
      }),
      h('button', {
        type: 'button',
        className: 'sw-imp-fsbtn' + (isFullscreen ? ' on' : ''),
        title: isFullscreen ? '退出全屏 (Esc)' : '全屏编辑表格',
        'aria-label': isFullscreen ? '退出全屏 (Esc)' : '全屏编辑表格',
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
    : undefined

  const totalRows = table.rows.length + 1
  const totalCols = table.headers.length
  const subText = String(totalRows) + ' 行 × ' + String(totalCols) + ' 列 · 支持真合并、拖拽调列宽行高、公式与 Excel 导入导出'

  const body = h(UnifiedDocRibbon, {
    active: true,
    isMobile,
    hideFollow: true,
    canUndo: undoStack.length > 0,
    canRedo: redoStack.length > 0,
    onUndo: handleUndo,
    onRedo: handleRedo,
    discard: {
      label: '取消',
      title: '放弃本次表格修改并返回',
      onClick: props.onClose,
    },
    save: {
      label: props.applyLabel ?? '应用到正文',
      title: '将表格修改应用到正文（Ctrl+S）',
      onClick: handleApply,
    },
    ariaLabel: '表格编辑格式工具栏',
    slotAriaLabel: '表格格式按钮区',
    floatAriaLabel: '自由悬浮表格格式工具栏',
    floatIdleHint: '点击单元格编辑表格格式',
    render: (ribbon) => h('div', { className: 'sw-art-editmodal sw-mdtbl-body' },
      ribbon.topRibbonEl,
      h('div', {
        ref: canvasRef,
        className: 'sw-edpane-prev is-paper-canvas sw-mdtbl-canvas',
      },
        h('div', {
          className: a4PaperClassName('sw-be-sheet sw-tbl-modal-paper'),
          style: !isMobile && Math.abs(zoom - 1) > 0.001 ? { zoom } : undefined,
        },
          h(UnifiedTableGrid, {
            tableId: 'modal',
            table,
            mode: 'modal',
            format: props.format,
            cmdRef: gridCmdRef,
            formFields: props.formFields,
            tableStyleOverride: table.tableStyle ?? props.tableStyle ?? (props.borderless ? 'borderless' : undefined),
            toolbarPortalTarget: ribbon.portalTarget,
            onChange: handleTableChange,
          }),
        ),
      ),
      ribbon.bottomRibbonEl,
      ribbon.floatingCardEl,
    ),
  })

  return h(Sheet, {
    key: 'md-table-modal',
    title: props.isEdit ? '编辑当前表格' : '插入 Markdown 表格',
    sub: isMobile ? (String(totalRows) + '×' + String(totalCols)) : subText,
    wide: true,
    className: 'sw-sheet-artedit sw-sheet-mdtbl' + (isFullscreen ? ' is-fullscreen' : ''),
    wrapClassName: 'sw-artedit-fullwrap over' + (isFullscreen ? ' is-fullscreen' : ''),
    onClose: props.onClose,
    onEscape: handleEscape,
    headAction,
  }, body)
}
