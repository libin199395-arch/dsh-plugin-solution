/**
 * 「合稿 → 表格合集（Excel）」独立面板：
 *  - 通过 `GET /table/list` 扫描项目全部参与合稿章节的表格元数据；
 *  - 顶部配置卡片采用共享 `UiSectionCard` + `UiSegmented` 承载组合方式与输出文件配置；
 *  - 清单卡片整合共享 `SplitModalSearchInput` 与 `SplitAddMenuButton`（「快速选择 ▾」收拢 4 项批量勾选）；
 *  - 支持行级直接 HTML5 拖拽排序（6 点拖拽柄 + 2px 主题蓝插入指示线 + 搜索态自动禁用 + `Alt+↑/↓` 键盘微调），彻底移除逐行上下按钮；
 *  - 导出时通过 `POST /table/export-xlsx` 生成真公式 `.xlsx`，可选同步落盘至 `<项目>/成果/` 并联动刷新成品列表。
 */
import { createElement as h, useEffect, useMemo, useRef, useState } from 'react'
import { API, apiGet } from './http.js'
import { reorderXlsxTableOrder, stepReorderXlsxTableOrder, type XlsxDropPlacement } from './assemble-xlsx-order.js'
import { SplitAddMenuButton, SplitModalSearchInput, SplitRowMoreMenu } from './split-modal-shell.js'
import { UiBadge, UiButton, UiEmptyState, UiSectionCard, UiSegmented } from './ui-primitives.js'
import { InfoHelpButton } from './ui-shared.js'

export { reorderXlsxTableOrder, stepReorderXlsxTableOrder, type XlsxDropPlacement }

export type XlsxCombineMode = 'per-sheet' | 'by-group' | 'single-sheet'

export interface ProjectTableMeta {
  tableId: string
  unitId: string
  chapterTitle: string
  caption: string
  defaultSheetName: string
  rows: number
  cols: number
  formulaCount: number
  previewHeaders: string[]
  isNumericOrQuote: boolean
}

export interface AssembleXlsxTabProps {
  dir: string
  previewDrafts?: Record<string, string>
  busy?: boolean
  toast: (s: string) => void
  onSavedToOutput?: (info: { rel: string; name: string }) => void
  onOpenOutputRel?: (rel: string) => void
}

interface RowDragEvt {
  target?: unknown
  currentTarget?: {
    getBoundingClientRect?: () => { top: number; height: number }
    contains?: (node: unknown) => boolean
  } | null
  relatedTarget?: unknown
  clientY?: number
  dataTransfer?: {
    effectAllowed?: string
    dropEffect?: string
    setData?: (type: string, val: string) => void
    getData?: (type: string) => string
  } | null
  preventDefault?: () => void
  stopPropagation?: () => void
}

interface RowKeyEvt {
  key: string
  altKey?: boolean
  target?: unknown
  currentTarget?: unknown
  preventDefault?: () => void
  stopPropagation?: () => void
}

function isInteractiveDragTarget(target: unknown): boolean {
  if (target == null || typeof target !== 'object') return false
  const tag = typeof (target as { tagName?: unknown }).tagName === 'string'
    ? (target as { tagName: string }).tagName.toUpperCase()
    : ''
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'BUTTON') return true
  const closest = (target as { closest?: (sel: string) => unknown }).closest
  if (typeof closest === 'function') {
    try {
      if (closest.call(target, 'input,textarea,select,button') != null) return true
    } catch { /* ignore */ }
  }
  return false
}

function computeDropPlacement(e: RowDragEvt, fallback: XlsxDropPlacement = 'after'): XlsxDropPlacement {
  const rect = typeof e.currentTarget?.getBoundingClientRect === 'function'
    ? e.currentTarget.getBoundingClientRect()
    : null
  if (rect != null && typeof e.clientY === 'number' && rect.height > 0) {
    return e.clientY < rect.top + rect.height / 2 ? 'before' : 'after'
  }
  return fallback
}

function triggerXlsxBlobDownload(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = fileName.toLowerCase().endsWith('.xlsx') ? fileName : fileName + '.xlsx'
  a.style.display = 'none'
  document.body.appendChild(a)
  a.click()
  window.setTimeout(() => {
    try { document.body.removeChild(a) } catch { /* ignore */ }
    URL.revokeObjectURL(url)
  }, 300)
}

function normalizeXlsxFileInput(raw: string, fallbackBase: string): string {
  const trimmed = raw.trim()
  if (trimmed === '') return fallbackBase + '_表格合集.xlsx'
  return trimmed.toLowerCase().endsWith('.xlsx') ? trimmed : trimmed + '.xlsx'
}

const COMBINE_MODE_OPTIONS: ReadonlyArray<{ value: XlsxCombineMode; label: string }> = [
  { value: 'per-sheet', label: '每表独立 Sheet' },
  { value: 'by-group', label: '按名称分组合并' },
  { value: 'single-sheet', label: '合并为 1 个 Sheet' },
]

export function AssembleXlsxTab(props: AssembleXlsxTabProps): unknown {
  const groupDatalistId = useRef('sw-ax-grp-' + Math.random().toString(36).slice(2, 9)).current
  const dragIdRef = useRef('')
  const [loading, setLoading] = useState(true)
  const [loadErr, setLoadErr] = useState('')
  const [projectName, setProjectName] = useState('')
  const [tables, setTables] = useState<ProjectTableMeta[]>([])
  const [orderIds, setOrderIds] = useState<string[]>([])
  const [selectedSet, setSelectedSet] = useState<Set<string>>(() => new Set())
  const [sheetNames, setSheetNames] = useState<Record<string, string>>({})
  const [query, setQuery] = useState('')
  const [combineMode, setCombineMode] = useState<XlsxCombineMode>('per-sheet')
  const [singleSheetName, setSingleSheetName] = useState('表格合集')
  const [fileName, setFileName] = useState('')
  const [fileNameDirty, setFileNameDirty] = useState(false)
  const [saveToOutput, setSaveToOutput] = useState(true)
  const [exporting, setExporting] = useState(false)
  const [exportErr, setExportErr] = useState('')
  const [lastSaved, setLastSaved] = useState<{ rel: string; name: string } | null>(null)
  const [dragTableId, setDragTableId] = useState('')
  const [dropTarget, setDropTarget] = useState<{ tableId: string; placement: XlsxDropPlacement } | null>(null)
  const [openOrderMenuId, setOpenOrderMenuId] = useState('')

  const dirBase = useMemo(() => {
    const seg = props.dir.replace(/[\\/]+$/, '').replace(/^.*[\\/]/, '').trim()
    return seg !== '' ? seg : '项目'
  }, [props.dir])

  const loadTableList = async (): Promise<void> => {
    setLoading(true)
    setLoadErr('')
    try {
      const j = await apiGet<{
        ok?: boolean
        projectName?: string
        tables?: ProjectTableMeta[]
        error?: string
      }>(API + '/table/list?dialog=' + encodeURIComponent(props.dir))
      if (j.ok !== true) {
        setLoadErr(String(j.error ?? '读取项目表格清单失败'))
        return
      }
      const list = Array.isArray(j.tables) ? j.tables : []
      const pName = typeof j.projectName === 'string' && j.projectName.trim() !== '' ? j.projectName.trim() : dirBase
      setProjectName(pName)
      setTables(list)
      const ids = list.map((t) => t.tableId)
      setOrderIds(ids)
      setSelectedSet(new Set(ids))
      const nextNames: Record<string, string> = {}
      for (const t of list) nextNames[t.tableId] = t.defaultSheetName || t.caption
      setSheetNames(nextNames)
      if (!fileNameDirty) {
        setFileName(pName + '_表格合集.xlsx')
      }
    } catch (e) {
      setLoadErr(e instanceof Error ? e.message : String(e))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    setFileNameDirty(false)
    setLastSaved(null)
    setExportErr('')
    dragIdRef.current = ''
    setDragTableId('')
    setDropTarget(null)
    setOpenOrderMenuId('')
    void loadTableList()
  }, [props.dir])

  const byId = useMemo(() => new Map(tables.map((t) => [t.tableId, t])), [tables])

  const orderedTables = useMemo(() => {
    const out: ProjectTableMeta[] = []
    for (const id of orderIds) {
      const hit = byId.get(id)
      if (hit != null) out.push(hit)
    }
    return out
  }, [orderIds, byId])

  const normalizedQuery = query.trim().toLowerCase()
  const visibleTables = useMemo(() => {
    if (normalizedQuery === '') return orderedTables
    return orderedTables.filter((t) => {
      const hay = (t.caption + ' ' + t.chapterTitle + ' ' + t.previewHeaders.join(' ')).toLowerCase()
      return hay.includes(normalizedQuery)
    })
  }, [orderedTables, normalizedQuery])

  const selectedOrdered = useMemo(
    () => orderedTables.filter((t) => selectedSet.has(t.tableId)),
    [orderedTables, selectedSet],
  )

  const formulaTotal = useMemo(
    () => tables.filter((t) => t.formulaCount > 0).length,
    [tables],
  )
  const quoteTotal = useMemo(
    () => tables.filter((t) => t.isNumericOrQuote).length,
    [tables],
  )

  const groupSuggestions = useMemo(() => {
    if (combineMode !== 'by-group') return []
    const seen = new Set<string>()
    const out: string[] = []
    for (const t of selectedOrdered) {
      const val = (sheetNames[t.tableId] ?? '').trim()
      if (val !== '' && !seen.has(val)) {
        seen.add(val)
        out.push(val)
      }
    }
    return out
  }, [combineMode, selectedOrdered, sheetNames])

  const toggleTable = (tableId: string): void => {
    setSelectedSet((prev) => {
      const next = new Set(prev)
      if (next.has(tableId)) next.delete(tableId)
      else next.add(tableId)
      return next
    })
  }

  const clearDragState = (): void => {
    dragIdRef.current = ''
    setDragTableId('')
    setDropTarget(null)
  }

  const disableOrderDrag = normalizedQuery !== '' || exporting

  useEffect(() => {
    if (disableOrderDrag && (dragIdRef.current !== '' || dragTableId !== '' || dropTarget != null)) {
      clearDragState()
    }
    if (disableOrderDrag && openOrderMenuId !== '') {
      setOpenOrderMenuId('')
    }
  }, [disableOrderDrag, dragTableId, dropTarget, openOrderMenuId])

  const handleRowDragStart = (e: RowDragEvt, tableId: string): void => {
    if (disableOrderDrag || isInteractiveDragTarget(e.target)) {
      e.preventDefault?.()
      return
    }
    dragIdRef.current = tableId
    setDragTableId(tableId)
    setDropTarget(null)
    if (e.dataTransfer != null) {
      e.dataTransfer.effectAllowed = 'move'
      try { e.dataTransfer.setData?.('text/plain', tableId) } catch { /* ignore */ }
    }
  }

  const handleRowDragOver = (e: RowDragEvt, targetId: string): void => {
    if (disableOrderDrag) return
    const activeDrag = dragIdRef.current || dragTableId
    if (activeDrag === '' || activeDrag === targetId) {
      if (dropTarget != null) setDropTarget(null)
      return
    }
    e.preventDefault?.()
    if (e.dataTransfer != null) e.dataTransfer.dropEffect = 'move'
    const placement = computeDropPlacement(e, 'after')
    setDropTarget((cur) => (cur?.tableId === targetId && cur.placement === placement ? cur : { tableId: targetId, placement }))
  }

  const handleRowDragLeave = (e: RowDragEvt, targetId: string): void => {
    if (e.relatedTarget != null && typeof e.currentTarget?.contains === 'function') {
      try {
        if (e.currentTarget.contains(e.relatedTarget)) return
      } catch { /* ignore */ }
    }
    setDropTarget((cur) => (cur?.tableId === targetId ? null : cur))
  }

  const handleRowDrop = (e: RowDragEvt, targetId: string): void => {
    e.preventDefault?.()
    e.stopPropagation?.()
    if (disableOrderDrag) {
      clearDragState()
      return
    }
    let activeDrag = dragIdRef.current || dragTableId
    if (activeDrag === '' && typeof e.dataTransfer?.getData === 'function') {
      try { activeDrag = e.dataTransfer.getData('text/plain') || '' } catch { /* ignore */ }
    }
    const fallbackPlacement: XlsxDropPlacement = dropTarget?.tableId === targetId ? dropTarget.placement : 'after'
    const placement = computeDropPlacement(e, fallbackPlacement)
    if (activeDrag !== '' && activeDrag !== targetId) {
      setOrderIds((prev) => reorderXlsxTableOrder(prev, activeDrag, targetId, placement))
    }
    clearDragState()
  }

  const handleRowKeyDown = (e: RowKeyEvt, tableId: string): void => {
    if (e.target !== e.currentTarget) return
    if (!disableOrderDrag && e.altKey === true && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      e.preventDefault?.()
      e.stopPropagation?.()
      setOrderIds((prev) => stepReorderXlsxTableOrder(prev, tableId, e.key === 'ArrowUp' ? -1 : 1))
    }
  }

  const selectAllVisible = (): void => {
    setSelectedSet((prev) => {
      const next = new Set(prev)
      for (const t of visibleTables) next.add(t.tableId)
      return next
    })
  }

  const clearAll = (): void => {
    setSelectedSet(new Set())
  }

  const selectFormulaOnly = (): void => {
    const matched = tables.filter((t) => t.formulaCount > 0).map((t) => t.tableId)
    setSelectedSet(new Set(matched))
    if (matched.length === 0) props.toast('当前项目表格中暂未包含活公式')
  }

  const selectQuoteOnly = (): void => {
    const matched = tables.filter((t) => t.isNumericOrQuote).map((t) => t.tableId)
    setSelectedSet(new Set(matched))
    if (matched.length === 0) props.toast('当前项目表格中未检测到报价或概算类表格')
  }

  const runExport = async (wantSaveToOutput: boolean): Promise<void> => {
    if (exporting || props.busy || selectedOrdered.length === 0) return
    setExporting(true)
    setExportErr('')
    try {
      const effFileName = normalizeXlsxFileInput(fileName, projectName || dirBase)
      const selection = selectedOrdered.map((t) => ({
        tableId: t.tableId,
        sheetName: (sheetNames[t.tableId] ?? '').trim() || t.defaultSheetName,
      }))
      const payload: Record<string, unknown> = {
        dialog: props.dir,
        name: effFileName,
        selection,
        combineMode,
        ...(combineMode === 'single-sheet'
          ? { singleSheetName: singleSheetName.trim() || '表格合集' }
          : {}),
        saveToOutput: wantSaveToOutput,
        download: true,
        ...(props.previewDrafts != null && Object.keys(props.previewDrafts).length > 0
          ? { drafts: props.previewDrafts }
          : {}),
      }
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
        setExportErr(msg)
        props.toast('导出 Excel 失败：' + msg)
        return
      }
      const blob = await resp.blob()
      const sheetCount = Number(resp.headers.get('X-Sheet-Count') || '1') || 1
      const tableCount = Number(resp.headers.get('X-Table-Count') || String(selection.length)) || selection.length
      const rawSavedRel = resp.headers.get('X-Saved-Rel') || ''
      const savedRel = rawSavedRel !== '' ? decodeURIComponent(rawSavedRel) : ''
      const rawSavedName = resp.headers.get('X-Saved-Name') || ''
      const savedName = rawSavedName !== '' ? decodeURIComponent(rawSavedName) : effFileName

      triggerXlsxBlobDownload(blob, savedName)

      if (savedRel !== '') {
        setLastSaved({ rel: savedRel, name: savedName })
        props.onSavedToOutput?.({ rel: savedRel, name: savedName })
        props.toast(
          '已导出 ' + String(tableCount) + ' 张表（' + String(sheetCount) + ' 个工作表）并保存至 ' + savedRel,
        )
      } else {
        props.toast('已下载 Excel（' + String(tableCount) + ' 张表 / ' + String(sheetCount) + ' 个工作表）')
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      setExportErr(msg)
      props.toast('导出 Excel 失败：' + msg)
    } finally {
      setExporting(false)
    }
  }

  const showSheetInput = combineMode === 'per-sheet' || combineMode === 'by-group'
  const stopChildDrag = (e: { stopPropagation?: () => void; preventDefault?: () => void }): void => {
    e.preventDefault?.()
    e.stopPropagation?.()
  }
  const stopChildPointer = (e: { stopPropagation?: () => void }): void => {
    e.stopPropagation?.()
  }

  const renderDragGrip = (): unknown => h('span', {
    className: 'sw-ax-draggrip' + (disableOrderDrag ? ' is-disabled' : ''),
    'aria-hidden': 'true',
    title: normalizedQuery !== ''
      ? '清空搜索后可拖拽排序'
      : (exporting ? '导出进行中暂不可调整顺序' : '拖拽调整顺序（聚焦行时支持 Alt+↑/↓ 微调）'),
  },
    h('svg', { width: 10, height: 14, viewBox: '0 0 10 14', fill: 'currentColor' },
      h('circle', { cx: 3, cy: 3, r: 1.15 }),
      h('circle', { cx: 7, cy: 3, r: 1.15 }),
      h('circle', { cx: 3, cy: 7, r: 1.15 }),
      h('circle', { cx: 7, cy: 7, r: 1.15 }),
      h('circle', { cx: 3, cy: 11, r: 1.15 }),
      h('circle', { cx: 7, cy: 11, r: 1.15 }),
    ),
  )

  return h('div', { className: 'sw-ax-root' },
    // 顶部配置卡片（组合方式 + 输出文件）
    h(UiSectionCard, {
      title: '导出设置',
      className: 'sw-ax-cfg-card',
      bodyClassName: 'sw-ax-cfg sw-ax-cfg-in',
      titleRight: h(InfoHelpButton, {
        compact: true,
        title: '多表组合与公式说明',
        items: [
          { label: '每表独立 Sheet', value: '每张勾选的表格独立生成一个工作表，可在行内自定义工作表名。' },
          { label: '按名称分组合并', value: '将目标 Sheet 名相同的表格按顺序纵向拼入同一工作表，不同名称自动分表。' },
          { label: '合并为 1 个 Sheet', value: '将全部勾选表格按序纵向拼入同一个工作表，表间留空行分隔。' },
          { label: '活公式自动平移', value: '同 Sheet 合并时自动加表题行并精确平移重写所有活公式与合并单元格坐标。' },
        ],
      }),
    },
      h('div', { className: 'sw-ax-cfg-row' },
        h('span', { className: 'sw-asm-cfg-lbl' }, '组合方式'),
        h(UiSegmented<XlsxCombineMode>, {
          size: 'sm',
          role: 'tablist',
          ariaLabel: 'Excel 工作表组合模式',
          className: 'sw-ax-mode-seg',
          value: combineMode,
          options: COMBINE_MODE_OPTIONS,
          onChange: (next) => setCombineMode(next),
        }),
        combineMode === 'single-sheet'
          ? h('input', {
            type: 'text',
            className: 'sw-input sw-ax-single-in',
            placeholder: '工作表名称',
            'aria-label': '单工作表名称',
            value: singleSheetName,
            maxLength: 31,
            onChange: (e: { target: { value: string } }) => setSingleSheetName(e.target.value),
          })
          : null,
      ),
      h('div', { className: 'sw-ax-cfg-row' },
        h('span', { className: 'sw-asm-cfg-lbl' }, '输出文件'),
        h('input', {
          type: 'text',
          className: 'sw-input sw-ax-fname',
          placeholder: (projectName || dirBase) + '_表格合集.xlsx',
          'aria-label': '输出 Excel 文件名',
          value: fileName,
          onChange: (e: { target: { value: string } }) => {
            setFileName(e.target.value)
            setFileNameDirty(true)
          },
        }),
        h('label', {
          className: 'sw-asm-opt-card sw-ax-save-opt' + (saveToOutput ? ' checked' : ''),
          title: '勾选后将同步保存至项目「成果/」目录，并显示在成品列表中随时打开或管理',
        },
          h('input', {
            type: 'checkbox',
            checked: saveToOutput,
            onChange: (e: { target: { checked: boolean } }) => setSaveToOutput(e.target.checked),
          }),
          h('span', null, '同时保存到成品目录（成果/）'),
        ),
      ),
    ),

    // 按名称分组合并时的已有分组名 datalist 联想
    combineMode === 'by-group'
      ? h('datalist', { id: groupDatalistId },
        ...groupSuggestions.map((g) => h('option', { key: g, value: g })),
      )
      : null,

    // 表格清单卡片（检索 + 快速选择 ▾ + 拖拽排序列表一体）
    h('section', { className: 'sw-uip-card sw-ax-list-card', 'aria-label': '表格清单' },
      h('div', { className: 'sw-ax-bar' },
        h(SplitModalSearchInput, {
          className: 'sw-ax-searchbox',
          inputClassName: 'sw-ax-search',
          value: query,
          onChange: setQuery,
          placeholder: '搜索章节、表题或列名…',
          ariaLabel: '搜索项目表格',
        }),
        h('span', { className: 'sw-ax-stat' },
          '已选 ' + String(selectedOrdered.length) + ' / ' + String(tables.length) + ' 张表',
        ),
        h(SplitAddMenuButton, {
          variant: 'soft',
          size: 'sm',
          align: 'right',
          showCaret: true,
          label: '快速选择',
          ariaLabel: '快速选择表格',
          menuAriaLabel: '快速选择表格',
          disabled: loading || tables.length === 0,
          items: [
            {
              key: 'select-all',
              label: '全选当前',
              disabled: loading || visibleTables.length === 0,
              onSelect: selectAllVisible,
            },
            {
              key: 'clear-all',
              label: '全部取消',
              disabled: loading || selectedOrdered.length === 0,
              onSelect: clearAll,
            },
            {
              key: 'formula-only',
              label: '仅选含公式 (' + String(formulaTotal) + ')',
              separatorBefore: true,
              disabled: loading || tables.length === 0,
              onSelect: selectFormulaOnly,
            },
            {
              key: 'quote-only',
              label: '仅选报价/概算 (' + String(quoteTotal) + ')',
              disabled: loading || tables.length === 0,
              onSelect: selectQuoteOnly,
            },
          ],
        }),
      ),

      loadErr !== ''
        ? h('div', { className: 'sw-ax-card-msg' },
          h('div', { className: 'sw-create-err', role: 'alert' }, loadErr),
        )
        : loading
          ? h(UiEmptyState, { compact: true, title: '正在扫描项目表格…' })
          : tables.length === 0
            ? h(UiEmptyState, {
              compact: true,
              title: '暂无可导出的项目表格',
              description: '当前参与合稿的章节中暂未检测到 Markdown 表格。',
            })
            : visibleTables.length === 0
              ? h(UiEmptyState, {
                compact: true,
                title: '未找到匹配的表格',
                description: '请尝试清空或调整搜索关键词。',
              })
              : h('div', { className: 'sw-ax-list sw-ax-list-in', role: 'list', 'aria-label': '可导出表格清单' },
                ...visibleTables.map((t, rowIdx) => {
                  const checked = selectedSet.has(t.tableId)
                  const curSheet = sheetNames[t.tableId] ?? t.defaultSheetName
                  const isDragging = dragTableId === t.tableId
                  const dropCls = dropTarget?.tableId === t.tableId ? ' is-drop-' + dropTarget.placement : ''
                  const showOrderMenu = !disableOrderDrag && visibleTables.length > 1
                  const isFirstRow = rowIdx === 0
                  const isLastRow = rowIdx === visibleTables.length - 1
                  const orderMenuOpen = showOrderMenu && openOrderMenuId === t.tableId
                  return h('div', {
                    key: t.tableId,
                    role: 'listitem',
                    tabIndex: 0,
                    draggable: !disableOrderDrag,
                    className: 'sw-ax-row'
                      + (checked ? ' checked' : '')
                      + (isDragging ? ' is-dragging' : '')
                      + dropCls
                      + (disableOrderDrag ? ' is-drag-disabled' : ''),
                    onKeyDown: (e: RowKeyEvt) => handleRowKeyDown(e, t.tableId),
                    onDragStart: (e: RowDragEvt) => handleRowDragStart(e, t.tableId),
                    onDragOver: (e: RowDragEvt) => handleRowDragOver(e, t.tableId),
                    onDragLeave: (e: RowDragEvt) => handleRowDragLeave(e, t.tableId),
                    onDrop: (e: RowDragEvt) => handleRowDrop(e, t.tableId),
                    onDragEnd: clearDragState,
                  },
                    renderDragGrip(),
                    h('input', {
                      type: 'checkbox',
                      className: 'sw-asm-chk',
                      checked,
                      'aria-label': '选择表格 ' + t.caption,
                      onMouseDown: stopChildPointer,
                      onClick: stopChildPointer,
                      onDragStart: stopChildDrag,
                      onChange: () => toggleTable(t.tableId),
                    }),
                    h('div', {
                      className: 'sw-ax-row-main',
                      onClick: () => toggleTable(t.tableId),
                    },
                      h('div', { className: 'sw-ax-row-top' },
                        h('span', { className: 'sw-ax-cap', title: t.caption }, t.caption),
                        h(UiBadge, {
                          tone: 'neutral',
                          size: 'xs',
                          className: 'sw-ax-ch-badge',
                          title: '所属章节：' + t.chapterTitle,
                        }, t.chapterTitle),
                      ),
                      h('div', { className: 'sw-ax-row-sub' },
                        h('span', { className: 'sw-ax-dim' }, String(t.rows) + '行×' + String(t.cols) + '列'),
                        t.formulaCount > 0
                          ? h(UiBadge, {
                            tone: 'blue',
                            size: 'xs',
                            className: 'sw-ax-fx-uip',
                          }, String(t.formulaCount) + ' 公式')
                          : null,
                        t.previewHeaders.length > 0
                          ? h('span', { className: 'sw-ax-hdrs', title: t.previewHeaders.join(' | ') },
                            t.previewHeaders.join(' · '),
                          )
                          : null,
                      ),
                    ),
                    checked && showSheetInput
                      ? h('div', { className: 'sw-ax-row-r' },
                        h('input', {
                          type: 'text',
                          className: 'sw-input sw-ax-sheet-in',
                          value: curSheet,
                          maxLength: 31,
                          list: combineMode === 'by-group' ? groupDatalistId : undefined,
                          placeholder: combineMode === 'by-group' ? '填同名自动合并' : '目标 Sheet 名',
                          title: combineMode === 'by-group'
                            ? '目标分组 Sheet 名（填写相同名称的表格将按序合并到同一 Sheet）'
                            : '自定义导出后的工作表名称（限 31 字符）',
                          'aria-label': '目标 Sheet 名 ' + t.caption,
                          onMouseDown: stopChildPointer,
                          onClick: stopChildPointer,
                          onDragStart: stopChildDrag,
                          onChange: (e: { target: { value: string } }) => {
                            const val = e.target.value
                            setSheetNames((prev) => ({ ...prev, [t.tableId]: val }))
                          },
                        }),
                      )
                      : null,
                    showOrderMenu
                      ? h(SplitRowMoreMenu, {
                        open: orderMenuOpen,
                        onToggle: () => setOpenOrderMenuId((cur) => (cur === t.tableId ? '' : t.tableId)),
                        onClose: () => setOpenOrderMenuId(''),
                        ariaLabel: '调整顺序：' + t.caption,
                        title: '调整表格导出顺序',
                      },
                        h('button', {
                          key: 'move-up',
                          type: 'button',
                          role: 'menuitem',
                          className: 'sw-split-more-item',
                          disabled: isFirstRow,
                          onClick: () => {
                            setOpenOrderMenuId('')
                            if (!isFirstRow) {
                              setOrderIds((prev) => stepReorderXlsxTableOrder(prev, t.tableId, -1))
                            }
                          },
                        }, '上移一位'),
                        h('button', {
                          key: 'move-down',
                          type: 'button',
                          role: 'menuitem',
                          className: 'sw-split-more-item',
                          disabled: isLastRow,
                          onClick: () => {
                            setOpenOrderMenuId('')
                            if (!isLastRow) {
                              setOrderIds((prev) => stepReorderXlsxTableOrder(prev, t.tableId, 1))
                            }
                          },
                        }, '下移一位'),
                      )
                      : null,
                  )
                }),
              ),
    ),

    exportErr !== ''
      ? h('div', { className: 'sw-create-err', role: 'alert' }, exportErr)
      : null,

    // 底部操作条
    h('div', { className: 'sw-ax-foot' },
      lastSaved != null
        ? h('div', { className: 'sw-ax-saved' },
          h('span', { className: 'sw-ax-saved-txt', title: lastSaved.rel }, '已存至 ' + lastSaved.rel),
          props.onOpenOutputRel != null
            ? h(UiButton, {
              variant: 'soft',
              size: 'sm',
              onClick: () => props.onOpenOutputRel?.(lastSaved.rel),
            }, '查看成品')
            : null,
        )
        : h('span', { className: 'sw-ax-hint' },
          combineMode === 'by-group'
            ? '拖拽行可调整工作表顺序 · 同名自动合并'
            : (combineMode === 'single-sheet'
              ? '拖拽行可调整拼接顺序 · 自动平移活公式'
              : '拖拽行可调整工作表顺序'),
        ),
      h('span', { className: 'sw-grow' }),
      h('div', { className: 'sw-ax-foot-acts' },
        h(UiButton, {
          variant: 'soft',
          size: 'md',
          disabled: exporting || props.busy || selectedOrdered.length === 0,
          title: '直接下载 .xlsx 到浏览器默认下载目录，不写入项目成品目录',
          onClick: () => { void runExport(false) },
        }, '仅下载 (.xlsx)'),
        h(UiButton, {
          variant: 'primary',
          size: 'md',
          disabled: exporting || props.busy || selectedOrdered.length === 0,
          title: saveToOutput
            ? '导出选中的表格为 .xlsx 并同步保存到项目「成果/」目录'
            : '导出选中的表格为 .xlsx',
          onClick: () => { void runExport(saveToOutput) },
        }, exporting
          ? '导出中…'
          : ('导出 Excel（' + String(selectedOrdered.length) + ' 张表）')),
      ),
    ),
  )
}
