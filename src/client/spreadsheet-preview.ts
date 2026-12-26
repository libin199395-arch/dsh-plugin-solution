/**
 * 轻量级电子表格只读在线预览组件（纯 React.createElement，零第三方依赖）：
 *  - 复用 `resolveCellDisplayColors` 与 CSS 自定义属性（`--sw-cell-bg` / `--sw-cell-fg`）还原单元格底纹、字色与加粗，亮暗双主题自动保对比且不触发反色选择器误杀；
 *  - 复用 `table-formula-bar.ts` 提供单击/Shift 连选/拖拽框选、行列全选、只读坐标与 `fx` 公式条、`Ctrl/Cmd+C` 复制标准 TSV 及右下角多格实时统计条（计数/求和/平均值）；
 *  - 严格保留 `.sw-orig-sheet-tbl`、`.sw-orig-sheet-tab`（`role="tab"`）与截断提示条 `.sw-uip-btn`，挂载 `data-sw-no-swipe-back="1"` 防移动端横滑误触返回。
 */
import { createElement as h, useEffect, useMemo, useRef, useState } from 'react'
import type { OriginalPreviewSheet, OriginalPreviewSheetCell } from '../api.js'
import {
  TableSelectionStatsBar,
  buildColSelection,
  buildFullTableSelection,
  buildRowSelection,
  computeSelectionStats,
  formatTableSelectionCoord,
  serializeTableRangeToTsv,
  type TableSelectionRange,
} from './table-formula-bar.js'
import { resolveCellDisplayColors } from './xlsx-cell-colors.js'

/** 0 起列下标转 Excel 列字母（0=A, 25=Z, 26=AA） */
export function spreadsheetColLetters(index: number): string {
  let v = Math.floor(index) + 1
  if (v <= 0) return 'A'
  let out = ''
  while (v > 0) {
    const rem = (v - 1) % 26
    out = String.fromCharCode(65 + rem) + out
    v = Math.floor((v - 1) / 26)
  }
  return out
}

function readIsDarkTheme(): boolean {
  if (typeof document === 'undefined') return false
  if (document.documentElement?.getAttribute?.('data-sw-theme') === 'dark') return true
  return typeof document.querySelector === 'function' && document.querySelector('[data-sw-theme="dark"]') != null
}

function copyTextToClipboard(text: string): boolean {
  if (typeof navigator !== 'undefined' && navigator.clipboard != null && typeof navigator.clipboard.writeText === 'function') {
    void navigator.clipboard.writeText(text).catch(() => {})
    return true
  }
  return false
}

export function SpreadsheetPreview(props: {
  sheets: OriginalPreviewSheet[]
  fileName: string
  downloadUrl: string
}): unknown {
  const [activeIdx, setActiveIdx] = useState(0)
  const [isDark, setIsDark] = useState<boolean>(() => readIsDarkTheme())
  const [selection, setSelection] = useState<TableSelectionRange | null>(null)
  const [copiedNotice, setCopiedNotice] = useState(false)
  const dragSelectingRef = useRef(false)
  const stageRef = useRef<HTMLDivElement | null>(null)
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    setActiveIdx(0)
    setSelection(null)
    dragSelectingRef.current = false
  }, [props.sheets, props.fileName])

  useEffect(() => {
    setSelection(null)
    dragSelectingRef.current = false
  }, [activeIdx])

  useEffect(() => {
    const syncTheme = (): void => setIsDark(readIsDarkTheme())
    syncTheme()
    if (typeof MutationObserver === 'undefined' || typeof document === 'undefined') return
    const obs = new MutationObserver(syncTheme)
    if (document.documentElement != null) {
      obs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-sw-theme'] })
    }
    const rootEl = typeof document.querySelector === 'function' ? document.querySelector('.sw-root') : null
    if (rootEl != null && rootEl !== document.documentElement) {
      obs.observe(rootEl, { attributes: true, attributeFilter: ['data-sw-theme'] })
    }
    return () => obs.disconnect()
  }, [])

  useEffect(() => {
    if (typeof window === 'undefined') return
    const endDrag = (): void => {
      dragSelectingRef.current = false
    }
    window.addEventListener('mouseup', endDrag)
    window.addEventListener('pointerup', endDrag)
    window.addEventListener('pointercancel', endDrag)
    return () => {
      window.removeEventListener('mouseup', endDrag)
      window.removeEventListener('pointerup', endDrag)
      window.removeEventListener('pointercancel', endDrag)
    }
  }, [])

  useEffect(() => () => {
    if (copyTimerRef.current != null) {
      clearTimeout(copyTimerRef.current)
      copyTimerRef.current = null
    }
  }, [])

  const sheets = Array.isArray(props.sheets) ? props.sheets : []
  const safeIdx = activeIdx >= 0 && activeIdx < sheets.length ? activeIdx : 0
  const activeSheet = sheets[safeIdx] ?? null

  const gridIndex = useMemo(() => {
    if (activeSheet == null || activeSheet.rows.length === 0 || activeSheet.colCount <= 0) {
      return {
        rowCount: 0,
        colCount: 0,
        allRows: [] as string[][],
        cellByCoord: new Map<string, OriginalPreviewSheetCell>(),
        mergeOriginByCoord: new Map<string, { r: number; c: number }>(),
      }
    }
    const rowCount = activeSheet.rows.length
    const colCount = activeSheet.colCount
    const allRows: string[][] = Array.from({ length: rowCount }, () => new Array<string>(colCount).fill(''))
    const cellByCoord = new Map<string, OriginalPreviewSheetCell>()
    const mergeOriginByCoord = new Map<string, { r: number; c: number }>()

    for (let ri = 0; ri < rowCount; ri += 1) {
      const row = activeSheet.rows[ri]
      for (const cell of row.cells) {
        if (cell.c < 0 || cell.c >= colCount) continue
        allRows[ri][cell.c] = cell.text ?? ''
        cellByCoord.set(`${ri}:${cell.c}`, cell)
        const rSpan = cell.rowSpan != null && cell.rowSpan > 1 ? cell.rowSpan : 1
        const cSpan = cell.colSpan != null && cell.colSpan > 1 ? cell.colSpan : 1
        if (rSpan > 1 || cSpan > 1) {
          const rEnd = Math.min(rowCount - 1, ri + rSpan - 1)
          const cEnd = Math.min(colCount - 1, cell.c + cSpan - 1)
          for (let rr = ri; rr <= rEnd; rr += 1) {
            for (let cc = cell.c; cc <= cEnd; cc += 1) {
              if (rr === ri && cc === cell.c) continue
              mergeOriginByCoord.set(`${rr}:${cc}`, { r: ri, c: cell.c })
            }
          }
        }
      }
    }
    return { rowCount, colCount, allRows, cellByCoord, mergeOriginByCoord }
  }, [activeSheet])

  const normRange = useMemo(() => {
    if (selection == null || gridIndex.rowCount <= 0 || gridIndex.colCount <= 0) return null
    const maxRIdx = gridIndex.rowCount - 1
    const maxCIdx = gridIndex.colCount - 1
    const ar = Math.max(0, Math.min(maxRIdx, selection.anchor.r))
    const ac = Math.max(0, Math.min(maxCIdx, selection.anchor.c))
    const er = Math.max(0, Math.min(maxRIdx, selection.extent.r))
    const ec = Math.max(0, Math.min(maxCIdx, selection.extent.c))
    return {
      anchor: { r: ar, c: ac },
      extent: { r: er, c: ec },
      minR: Math.min(ar, er),
      maxR: Math.max(ar, er),
      minC: Math.min(ac, ec),
      maxC: Math.max(ac, ec),
    }
  }, [selection, gridIndex.rowCount, gridIndex.colCount])

  const selStats = useMemo(() => {
    if (normRange == null) return null
    return computeSelectionStats(
      gridIndex.allRows,
      normRange.minR,
      normRange.maxR,
      normRange.minC,
      normRange.maxC,
    )
  }, [gridIndex.allRows, normRange])

  const activeCell = useMemo<OriginalPreviewSheetCell | null>(() => {
    if (normRange == null) return null
    const key = `${normRange.anchor.r}:${normRange.anchor.c}`
    const direct = gridIndex.cellByCoord.get(key)
    if (direct != null) return direct
    const origin = gridIndex.mergeOriginByCoord.get(key)
    if (origin != null) return gridIndex.cellByCoord.get(`${origin.r}:${origin.c}`) ?? null
    return null
  }, [normRange, gridIndex.cellByCoord, gridIndex.mergeOriginByCoord])

  const flashCopied = (): void => {
    setCopiedNotice(true)
    if (copyTimerRef.current != null) clearTimeout(copyTimerRef.current)
    copyTimerRef.current = setTimeout(() => {
      setCopiedNotice(false)
      copyTimerRef.current = null
    }, 1600)
  }

  const buildSelectedTsv = (): string => {
    if (normRange == null || gridIndex.allRows.length === 0) return ''
    return serializeTableRangeToTsv(
      { headers: gridIndex.allRows[0] ?? [], rows: gridIndex.allRows.slice(1) },
      normRange.minR,
      normRange.maxR,
      normRange.minC,
      normRange.maxC,
    )
  }

  const handleStageKeyDown = (e: {
    key: string
    ctrlKey?: boolean
    metaKey?: boolean
    altKey?: boolean
    preventDefault: () => void
  }): void => {
    const mod = (e.ctrlKey === true || e.metaKey === true) && e.altKey !== true
    if (mod && (e.key === 'c' || e.key === 'C')) {
      const tsv = buildSelectedTsv()
      if (tsv === '') return
      e.preventDefault()
      if (copyTextToClipboard(tsv)) flashCopied()
      return
    }
    if (mod && (e.key === 'a' || e.key === 'A')) {
      if (gridIndex.rowCount > 0 && gridIndex.colCount > 0) {
        e.preventDefault()
        setSelection(buildFullTableSelection(gridIndex.rowCount, gridIndex.colCount))
      }
      return
    }
    if (e.key === 'Escape' && selection != null) {
      e.preventDefault()
      setSelection(null)
    }
  }

  const handleStageCopy = (e: {
    preventDefault: () => void
    clipboardData?: { setData?: (type: string, data: string) => void }
  }): void => {
    const tsv = buildSelectedTsv()
    if (tsv === '') return
    if (e.clipboardData != null && typeof e.clipboardData.setData === 'function') {
      e.preventDefault()
      e.clipboardData.setData('text/plain', tsv)
      flashCopied()
    }
  }

  if (activeSheet == null) {
    return h('div', { className: 'sw-orig-sheet-root' },
      h('div', { className: 'sw-orig-sheet-empty' }, '当前电子表格暂无可预览的工作表'),
    )
  }

  const colHeaders: unknown[] = []
  for (let c = 0; c < activeSheet.colCount; c += 1) {
    const colSelected = normRange != null && c >= normRange.minC && c <= normRange.maxC
    colHeaders.push(
      h('th', {
        key: 'ch-' + String(c),
        className: 'sw-orig-sheet-colh' + (colSelected ? ' is-sel' : ''),
        scope: 'col',
        title: `点击选中 ${spreadsheetColLetters(c)} 列（Shift+点击连选多列）`,
        onClick: (e: { shiftKey?: boolean }) => {
          if (gridIndex.rowCount <= 0 || gridIndex.colCount <= 0) return
          const shiftAnchor = e.shiftKey === true && normRange != null ? normRange.anchor.c : undefined
          setSelection(buildColSelection(c, gridIndex.rowCount, gridIndex.colCount, shiftAnchor))
          stageRef.current?.focus?.({ preventScroll: true })
        },
      }, spreadsheetColLetters(c)),
    )
  }

  const dimSummary = (sheets.length > 1 ? `${String(sheets.length)} 个工作表 · ` : '')
    + `共 ${String(activeSheet.totalRows)} 行 × ${String(activeSheet.totalCols)} 列`

  const isTruncated = activeSheet.truncatedRows === true || activeSheet.truncatedCols === true
  const selCoordText = normRange != null ? formatTableSelectionCoord(normRange.anchor, normRange.extent) : '—'
  const activeFormula = activeCell != null && typeof activeCell.formula === 'string' && activeCell.formula.trim() !== ''
    ? '=' + activeCell.formula.trim().replace(/^=/, '')
    : ''
  const activeDisplayText = activeCell?.text ?? ''
  const isAllSelected = normRange != null
    && gridIndex.rowCount > 0
    && gridIndex.colCount > 0
    && normRange.minR === 0
    && normRange.maxR === gridIndex.rowCount - 1
    && normRange.minC === 0
    && normRange.maxC === gridIndex.colCount - 1

  return h('div', { className: 'sw-orig-sheet-root' },
    h('div', { className: 'sw-orig-sheet-bar' },
      h('div', {
        className: 'sw-orig-sheet-tabs',
        role: 'tablist',
        'aria-label': '切换电子表格工作表',
        'data-sw-no-swipe-back': '1',
      },
        ...sheets.map((sh, idx) => h('button', {
          key: 'sh-' + String(idx) + '-' + sh.name,
          type: 'button',
          role: 'tab',
          'aria-selected': idx === safeIdx,
          className: 'sw-orig-sheet-tab' + (idx === safeIdx ? ' on' : ''),
          title: `${sh.name}（${String(sh.totalRows)} 行 × ${String(sh.totalCols)} 列）`,
          onClick: () => {
            setActiveIdx(idx)
            setSelection(null)
            dragSelectingRef.current = false
          },
        }, sh.name)),
      ),
      h('span', { className: 'sw-orig-sheet-dim' }, dimSummary),
    ),

    isTruncated
      ? h('div', { className: 'sw-orig-trunc-bar' },
        h('span', null, `当前工作表共 ${String(activeSheet.totalRows)} 行 × ${String(activeSheet.totalCols)} 列，在线预览展示前 ${String(activeSheet.rows.length)} 行 × ${String(activeSheet.colCount)} 列，完整数据请下载原件查看。`),
        h('a', {
          className: 'sw-uip-btn is-soft is-sm',
          href: props.downloadUrl,
          download: props.fileName,
        }, '下载原件'),
      )
      : null,

    h('div', { className: 'sw-orig-sheet-fxbar', role: 'region', 'aria-label': '只读公式与坐标栏' },
      h('span', {
        className: 'sw-orig-sheet-coord' + (normRange != null ? ' is-active' : ''),
        title: normRange != null ? `当前选区 ${selCoordText}` : '未选中单元格',
      }, selCoordText),
      h('span', {
        className: 'sw-orig-sheet-fxicon' + (activeFormula !== '' ? ' is-formula' : ''),
        'aria-hidden': 'true',
      }, 'fx'),
      normRange == null
        ? h('span', { className: 'sw-orig-sheet-fxplaceholder' }, '点击或拖拽单元格可查看完整内容、公式与求和统计')
        : activeFormula !== ''
          ? h('span', { className: 'sw-orig-sheet-fxval' },
            h('span', { className: 'sw-orig-sheet-fxtext is-formula', title: activeFormula }, activeFormula),
            activeDisplayText !== '' && activeDisplayText !== activeFormula
              ? h('span', { className: 'sw-orig-sheet-fxres', title: `计算结果：${activeDisplayText}` }, `= ${activeDisplayText}`)
              : null,
          )
          : h('span', {
            className: 'sw-orig-sheet-fxtext' + (activeDisplayText === '' ? ' is-empty' : ''),
            title: activeDisplayText,
          }, activeDisplayText !== '' ? activeDisplayText : '（空单元格）'),
      copiedNotice
        ? h('span', { className: 'sw-orig-sheet-copied', role: 'status' }, '已复制')
        : null,
    ),

    h('div', {
      ref: stageRef,
      className: 'sw-orig-sheet-stage',
      tabIndex: 0,
      onKeyDown: handleStageKeyDown,
      onCopy: handleStageCopy,
    },
      h('div', {
        className: 'sw-orig-sheet-scroll',
        'data-sw-no-swipe-back': '1',
      },
        activeSheet.rows.length === 0 || activeSheet.colCount === 0
          ? h('div', { className: 'sw-orig-sheet-empty' }, '该工作表为空')
          : h('table', { className: 'sw-orig-sheet-tbl' },
            h('thead', null,
              h('tr', null,
                h('th', {
                  className: 'sw-orig-sheet-corner' + (isAllSelected ? ' is-sel' : ''),
                  scope: 'col',
                  'aria-label': '全选工作表',
                  title: '点击全选当前工作表（Ctrl/Cmd+C 复制选区）',
                  onClick: () => {
                    if (gridIndex.rowCount <= 0 || gridIndex.colCount <= 0) return
                    setSelection(buildFullTableSelection(gridIndex.rowCount, gridIndex.colCount))
                    stageRef.current?.focus?.({ preventScroll: true })
                  },
                }, '#'),
                ...colHeaders,
              ),
            ),
            h('tbody', null,
              activeSheet.rows.map((row, ri) => {
                const rowSelected = normRange != null && ri >= normRange.minR && ri <= normRange.maxR
                return h('tr', { key: 'r-' + String(row.rowNum) },
                  h('th', {
                    className: 'sw-orig-sheet-rowh' + (rowSelected ? ' is-sel' : ''),
                    scope: 'row',
                    title: `点击选中第 ${String(row.rowNum)} 行（Shift+点击连选多行）`,
                    onClick: (e: { shiftKey?: boolean }) => {
                      if (gridIndex.rowCount <= 0 || gridIndex.colCount <= 0) return
                      const shiftAnchor = e.shiftKey === true && normRange != null ? normRange.anchor.r : undefined
                      setSelection(buildRowSelection(ri, gridIndex.rowCount, gridIndex.colCount, shiftAnchor))
                      stageRef.current?.focus?.({ preventScroll: true })
                    },
                  }, String(row.rowNum)),
                  row.cells.map((cell) => {
                    const hasFormula = typeof cell.formula === 'string' && cell.formula !== ''
                    const rSpan = cell.rowSpan != null && cell.rowSpan > 1 ? cell.rowSpan : 1
                    const cSpan = cell.colSpan != null && cell.colSpan > 1 ? cell.colSpan : 1
                    const isMerged = rSpan > 1 || cSpan > 1
                    const cellEndR = ri + rSpan - 1
                    const cellEndC = cell.c + cSpan - 1

                    const hasExplicitColor = (cell.fill != null && cell.fill !== '') || (cell.fontColor != null && cell.fontColor !== '')
                    const colors = hasExplicitColor
                      ? resolveCellDisplayColors(cell.fill, cell.fontColor, isDark)
                      : null
                    const hasFill = colors?.background != null
                    const hasFg = colors != null && colors.color !== 'var(--sw-ink)'
                    const isBold = cell.bold === true

                    const isAnchor = normRange != null
                      && normRange.anchor.r >= ri
                      && normRange.anchor.r <= cellEndR
                      && normRange.anchor.c >= cell.c
                      && normRange.anchor.c <= cellEndC
                    const isInRange = normRange != null
                      && ri <= normRange.maxR
                      && cellEndR >= normRange.minR
                      && cell.c <= normRange.maxC
                      && cellEndC >= normRange.minC
                      && (normRange.minR !== normRange.maxR || normRange.minC !== normRange.maxC)

                    const cls = 'sw-orig-sheet-td'
                      + (cell.num === true ? ' is-num' : '')
                      + (hasFormula ? ' has-formula' : '')
                      + (isMerged ? ' is-merged' : '')
                      + (hasFill ? ' has-fill' : '')
                      + (hasFg ? ' has-fg' : '')
                      + (isBold ? ' is-bold' : '')
                      + (isInRange ? ' is-in-range' : '')
                      + (isAnchor ? ' is-sel' : '')

                    const cellStyle: Record<string, string> | undefined = (hasFill || hasFg)
                      ? {
                        ...(hasFill ? { '--sw-cell-bg': colors!.background! } : {}),
                        ...(hasFg ? { '--sw-cell-fg': colors!.color } : {}),
                      }
                      : undefined

                    const title = hasFormula
                      ? '公式：=' + String(cell.formula).replace(/^=/, '')
                      : (cell.text.length > 40 ? cell.text : undefined)

                    return h('td', {
                      key: 'c-' + String(row.rowNum) + '-' + String(cell.c),
                      className: cls,
                      ...(cellStyle != null ? { style: cellStyle } : {}),
                      ...(rSpan > 1 ? { rowSpan: rSpan } : {}),
                      ...(cSpan > 1 ? { colSpan: cSpan } : {}),
                      ...(title != null ? { title } : {}),
                      onMouseDown: (e: { button?: number; shiftKey?: boolean; preventDefault?: () => void }) => {
                        if (e.button != null && e.button !== 0) return
                        e.preventDefault?.()
                        if (e.shiftKey === true && normRange != null) {
                          setSelection({ anchor: normRange.anchor, extent: { r: ri, c: cell.c } })
                        } else {
                          dragSelectingRef.current = true
                          setSelection({ anchor: { r: ri, c: cell.c }, extent: { r: ri, c: cell.c } })
                        }
                        stageRef.current?.focus?.({ preventScroll: true })
                      },
                      onMouseEnter: () => {
                        if (!dragSelectingRef.current) return
                        setSelection((cur) => (cur == null
                          ? { anchor: { r: ri, c: cell.c }, extent: { r: ri, c: cell.c } }
                          : { anchor: cur.anchor, extent: { r: ri, c: cell.c } }))
                      },
                    }, cell.text !== '' ? cell.text : '\u00a0')
                  }),
                )
              }),
            ),
          ),
      ),
      h(TableSelectionStatsBar, { stats: selStats }),
    ),
  )
}
