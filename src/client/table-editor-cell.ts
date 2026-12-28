/**
 * 在线表格编辑器单元格富文本直编组件与预设常量（从 table-editor.ts 拆出）。
 */
import { createElement as h, useEffect, useRef } from 'react'
import { domToInlineMd } from './blockparse.js'
import { parseInlineRichRuns } from './doc-render.js'
import { isNativeHistoryInputType, isUndoRedoShortcut, WORD_ALL_FONT_OPTIONS, WORD_FONT_SIZE_OPTIONS } from './editor-shortcuts.js'
import { parseTsvClipboard, type MdTableStyle } from './mdtable.js'

export const DEFAULT_TABLE_WIDTH_CM = 14.66
export const UNIFIED_TABLE_VIRTUALIZE_ROW_THRESHOLD = 80
export const UNIFIED_TABLE_DEFAULT_ROW_HEIGHT_PX = 34
export const UNIFIED_TABLE_DEFAULT_OVERSCAN_ROWS = 16

export type UnifiedTableRowSegment =
  | { kind: 'spacer'; height: number }
  | { kind: 'rows'; start: number; end: number }

export interface UnifiedTableRowWindowInput {
  totalRows: number
  rowHeightsPx?: readonly (number | null | undefined)[]
  defaultRowHeightPx?: number
  scrollTop: number
  viewportHeight: number
  overscanRows?: number
  pinnedRows?: readonly number[]
  vmergeSpans?: ReadonlyArray<{ startRow: number; endRow: number }>
}

export interface UnifiedTableRowWindow {
  virtualized: boolean
  firstVis: number
  lastVis: number
  renderStart: number
  renderEnd: number
  totalHeight: number
  rowTops: number[]
  segments: UnifiedTableRowSegment[]
}

const CELL_MERGE_ONLY_RE = /^[【〖\[]\s*(?:合并上|合并|合并↑|向上合并|纵向合并|合并左|合并←|向左合并|横向合并)\s*[】〗\]]$/
const CELL_MERGE_LEFT_RE = /^[【〖\[]\s*(?:合并左|合并←|向左合并|横向合并)\s*[】〗\]]$/
const CELL_META_TAG_RE_G = /[【〖]\s*(?:底纹|背景|bg|框线|边框|对齐|垂直|字体|字号|不合并|合并列)\s*(?:[=:：＝][^】〗]*)?[】〗]/gi
const CELL_INLINE_HTML_RE_G = /<\/?(?:u|s|b|i|em|strong|span|mark|sub|sup)\b[^>]*>/gi
const CELL_INLINE_MD_RE_G = /\*\*|__|~~|\{\/?color(?::[^}]*)?\}/gi
const CELL_BR_RE = /<br\s*\/?>/gi

function stripCellMarkersForHeightEstimate(raw: string): string {
  const trimmed = raw.trim()
  if (trimmed === '' || CELL_MERGE_ONLY_RE.test(trimmed)) return ''
  return raw
    .replace(CELL_META_TAG_RE_G, '')
    .replace(CELL_INLINE_HTML_RE_G, '')
    .replace(CELL_INLINE_MD_RE_G, '')
}

function measureVisualLineWidthPx(line: string, fontSizePx: number): number {
  let units = 0
  for (let i = 0; i < line.length; i += 1) {
    units += line.charCodeAt(i) <= 0x7f ? 0.55 : 1.0
  }
  return units * fontSizePx
}

/**
 * 纯函数：内容感知估算 `UnifiedTableGrid` 每行像素高度（零 DOM 依赖）。
 *  - 显式 `explicitRowHeightsPt[ri] > 0` 优先折算为 `Math.round(pt * 96 / 72)`；
 *  - 未设显式行高时按列宽占比、字号与字符宽（CJK 1.0 / ASCII 0.55）估算最高折行数；
 *  - 单行单元格严格返回 `defaultRowHeightPx`（默认 34px），多行长文本按折行数给出贴近实测的高度。
 */
export function estimateUnifiedTableRowHeightsPx(params: {
  rawRows: readonly (readonly string[])[]
  explicitRowHeightsPt?: readonly (number | null | undefined)[]
  colWidthPcts?: readonly string[] | null
  contentWidthCm?: number
  fontSizePt?: number
  defaultRowHeightPx?: number
}): number[] {
  const rawRows = params.rawRows
  const totalRows = rawRows.length
  if (totalRows === 0) return []
  const defH = params.defaultRowHeightPx != null && Number.isFinite(params.defaultRowHeightPx) && params.defaultRowHeightPx > 0
    ? params.defaultRowHeightPx
    : UNIFIED_TABLE_DEFAULT_ROW_HEIGHT_PX
  const contentCm = params.contentWidthCm != null && Number.isFinite(params.contentWidthCm) && params.contentWidthCm > 0
    ? params.contentWidthCm
    : DEFAULT_TABLE_WIDTH_CM
  const fontPt = params.fontSizePt != null && Number.isFinite(params.fontSizePt) && params.fontSizePt > 0
    ? params.fontSizePt
    : 10.5
  const fontSizePx = fontPt * (96 / 72)
  const lineHeightPx = Math.round(fontSizePx * 1.42)

  let colCount = 1
  for (let ri = 0; ri < totalRows; ri += 1) {
    const len = rawRows[ri]?.length ?? 0
    if (len > colCount) colCount = len
  }
  const tablePx = contentCm * 37.795
  const minColInnerPx = Math.max(24, fontSizePx * 2)
  const colOuterPx = new Array<number>(colCount)
  const colInnerPx = new Array<number>(colCount)
  for (let ci = 0; ci < colCount; ci += 1) {
    const rawPct = params.colWidthPcts?.[ci]
    let pct = 1 / colCount
    if (typeof rawPct === 'string' && rawPct.trim() !== '') {
      const parsed = parseFloat(rawPct)
      if (Number.isFinite(parsed) && parsed > 0) pct = parsed / 100
    }
    const outer = tablePx * pct
    colOuterPx[ci] = outer
    colInnerPx[ci] = Math.max(minColInnerPx, outer - 14)
  }

  const out = new Array<number>(totalRows)
  for (let ri = 0; ri < totalRows; ri += 1) {
    const explicitPt = params.explicitRowHeightsPt?.[ri]
    if (explicitPt != null && Number.isFinite(explicitPt) && explicitPt > 0) {
      out[ri] = Math.round(explicitPt * (96 / 72))
      continue
    }
    const row = rawRows[ri]
    if (row == null || row.length === 0) {
      out[ri] = defH
      continue
    }
    let maxLines = 1
    for (let ci = 0; ci < row.length; ci += 1) {
      const rawCell = row[ci]
      if (rawCell == null || rawCell === '') continue
      const cleaned = stripCellMarkersForHeightEstimate(String(rawCell))
      if (cleaned === '') continue
      let availPx = colInnerPx[ci] ?? minColInnerPx
      let spanCi = ci + 1
      while (spanCi < row.length && CELL_MERGE_LEFT_RE.test(String(row[spanCi] ?? '').trim())) {
        availPx += colOuterPx[spanCi] ?? (minColInnerPx + 14)
        spanCi += 1
      }
      const norm = cleaned.replace(/\r\n?/g, '\n').replace(CELL_BR_RE, '\n')
      const segs = norm.split('\n')
      let cellLines = 0
      for (let si = 0; si < segs.length; si += 1) {
        const seg = segs[si]
        if (seg === '') {
          cellLines += 1
        } else {
          const wPx = measureVisualLineWidthPx(seg, fontSizePx)
          cellLines += Math.max(1, Math.ceil(wPx / availPx))
        }
      }
      if (cellLines > maxLines) maxLines = cellLines
    }
    out[ri] = maxLines <= 1 ? defH : Math.round(Math.max(defH, maxLines * lineHeightPx + 14))
  }
  return out
}

/**
 * 纯函数：计算 `UnifiedTableGrid` 大表行级窗口虚拟化区间与交替占位高度段。
 *  - 当 `totalRows <= 80` 或 `viewportHeight <= 0` 时全量返回且 `virtualized = false`；
 *  - 大表按 O(N) 累计行高 + O(log N) 二分定位可视行范围，自动向两端扩展 `overscanRows`（默认 16），
 *    并入 `pinnedRows`，并在 `vmergeSpans` 跨窗界时迭代向外扩展至完整合并区间，严防撕裂 `rowSpan`。
 */
export function computeUnifiedTableRowWindow(params: UnifiedTableRowWindowInput): UnifiedTableRowWindow {
  const totalRows = Math.max(0, Math.floor(Number(params.totalRows) || 0))
  const defH = params.defaultRowHeightPx != null && Number.isFinite(params.defaultRowHeightPx) && params.defaultRowHeightPx > 0
    ? params.defaultRowHeightPx
    : UNIFIED_TABLE_DEFAULT_ROW_HEIGHT_PX
  if (totalRows === 0) {
    return {
      virtualized: false,
      firstVis: 0,
      lastVis: -1,
      renderStart: 0,
      renderEnd: -1,
      totalHeight: 0,
      rowTops: [],
      segments: [],
    }
  }
  const rowTops = new Array<number>(totalRows)
  const rowBottoms = new Array<number>(totalRows)
  let acc = 0
  for (let i = 0; i < totalRows; i += 1) {
    rowTops[i] = acc
    const rh = params.rowHeightsPx?.[i]
    const hPx = rh != null && Number.isFinite(rh) && rh > 0 ? rh : defH
    acc += hPx
    rowBottoms[i] = acc
  }
  const totalHeight = acc
  const vpH = Number.isFinite(params.viewportHeight) && params.viewportHeight > 0 ? params.viewportHeight : 0
  if (totalRows <= UNIFIED_TABLE_VIRTUALIZE_ROW_THRESHOLD || vpH <= 0) {
    return {
      virtualized: false,
      firstVis: 0,
      lastVis: totalRows - 1,
      renderStart: 0,
      renderEnd: totalRows - 1,
      totalHeight,
      rowTops,
      segments: [{ kind: 'rows', start: 0, end: totalRows - 1 }],
    }
  }

  const scrollTop = Number.isFinite(params.scrollTop) ? Math.max(0, params.scrollTop) : 0
  const visTop = scrollTop
  const visBottom = scrollTop + vpH

  let lo = 0
  let hi = totalRows - 1
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (rowBottoms[mid] <= visTop) lo = mid + 1
    else hi = mid
  }
  const firstVis = Math.max(0, Math.min(totalRows - 1, lo))

  lo = firstVis
  hi = totalRows - 1
  while (lo < hi) {
    const mid = (lo + hi + 1) >>> 1
    if (rowTops[mid] < visBottom) lo = mid
    else hi = mid - 1
  }
  const lastVis = Math.max(firstVis, Math.min(totalRows - 1, lo))

  const overscan = params.overscanRows != null && Number.isFinite(params.overscanRows) && params.overscanRows >= 0
    ? Math.floor(params.overscanRows)
    : UNIFIED_TABLE_DEFAULT_OVERSCAN_ROWS
  const winStart = Math.max(0, firstVis - overscan)
  const winEnd = Math.min(totalRows - 1, lastVis + overscan)

  const mergeRanges = (list: Array<{ start: number; end: number }>): Array<{ start: number; end: number }> => {
    list.sort((a, b) => a.start - b.start)
    const out: Array<{ start: number; end: number }> = []
    for (let i = 0; i < list.length; i += 1) {
      const r = list[i]
      const last = out[out.length - 1]
      if (last != null && r.start <= last.end + 1) {
        if (r.end > last.end) last.end = r.end
      } else {
        out.push({ start: r.start, end: r.end })
      }
    }
    return out
  }

  const initRanges: Array<{ start: number; end: number }> = [{ start: winStart, end: winEnd }]
  if (params.pinnedRows != null && params.pinnedRows.length > 0) {
    for (let i = 0; i < params.pinnedRows.length; i += 1) {
      const pr = params.pinnedRows[i]
      if (Number.isInteger(pr) && pr >= 0 && pr < totalRows) {
        initRanges.push({ start: pr, end: pr })
      }
    }
  }
  let ranges = mergeRanges(initRanges)

  const rawSpans = params.vmergeSpans
  if (rawSpans != null && rawSpans.length > 0) {
    const validSpans: Array<{ s: number; e: number }> = []
    for (let i = 0; i < rawSpans.length; i += 1) {
      const sp = rawSpans[i]
      const s = Math.max(0, Math.min(totalRows - 1, Math.floor(Number(sp.startRow) || 0)))
      const e = Math.max(s, Math.min(totalRows - 1, Math.floor(Number(sp.endRow) || 0)))
      if (e > s) validSpans.push({ s, e })
    }
    if (validSpans.length > 0) {
      let changed = true
      while (changed) {
        changed = false
        for (let ri = 0; ri < ranges.length; ri += 1) {
          const r = ranges[ri]
          for (let si = 0; si < validSpans.length; si += 1) {
            const sp = validSpans[si]
            if (sp.e < r.start || sp.s > r.end) continue
            if (sp.s < r.start) {
              r.start = sp.s
              changed = true
            }
            if (sp.e > r.end) {
              r.end = sp.e
              changed = true
            }
          }
        }
        if (changed) ranges = mergeRanges(ranges)
      }
    }
  }

  const segments: UnifiedTableRowSegment[] = []
  let cursor = 0
  for (let i = 0; i < ranges.length; i += 1) {
    const r = ranges[i]
    if (r.start > cursor) {
      const spacerH = Math.round(rowTops[r.start] - rowTops[cursor])
      if (spacerH > 0) segments.push({ kind: 'spacer', height: spacerH })
    }
    segments.push({ kind: 'rows', start: r.start, end: r.end })
    cursor = r.end + 1
  }
  if (cursor < totalRows) {
    const tailH = Math.round(totalHeight - rowTops[cursor])
    if (tailH > 0) segments.push({ kind: 'spacer', height: tailH })
  }

  return {
    virtualized: true,
    firstVis,
    lastVis,
    renderStart: winStart,
    renderEnd: winEnd,
    totalHeight,
    rowTops,
    segments,
  }
}

export const TABLE_STYLE_OPTIONS: Array<{ value: '' | MdTableStyle; label: string }> = [
  { value: '', label: '框线:默认' },
  { value: 'doubleOuter', label: '外双内单' },
  { value: 'grid', label: '全网格' },
  { value: 'threeLine', label: '三线表' },
  { value: 'borderless', label: '无边框' },
]

export const TABLE_FONT_OPTIONS: Array<{ value: string; label: string }> = [
  { value: '', label: '字体:默认' },
  ...WORD_ALL_FONT_OPTIONS.map((f) => ({ value: f, label: f })),
]

export const TABLE_SIZE_SELECT_OPTIONS: ReadonlyArray<{ pt: number; label: string }> = WORD_FONT_SIZE_OPTIONS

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

export function placeCaretAtEnd(el: HTMLElement): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return
  const sel = window.getSelection()
  if (sel == null) return
  const range = document.createRange()
  range.selectNodeContents(el)
  range.collapse(false)
  sel.removeAllRanges()
  sel.addRange(range)
}

export function TableCellEditable(props: {
  cellKey: string
  initialMd: string
  style?: Record<string, string | number>
  multiSelected?: boolean
  deferInputMs?: number
  registerFlushPending?: (fn: (() => void) | null) => void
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
  const pendingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pendingMdRef = useRef<string | null>(null)
  const onChangeMdRef = useRef(props.onChangeMd)
  onChangeMdRef.current = props.onChangeMd
  const registerFlushRef = useRef(props.registerFlushPending)
  registerFlushRef.current = props.registerFlushPending
  const deferMs = props.deferInputMs != null && Number.isFinite(props.deferInputMs) && props.deferInputMs > 0
    ? Math.floor(props.deferInputMs)
    : 0

  const clearPendingTimer = (): void => {
    if (pendingTimerRef.current != null) {
      clearTimeout(pendingTimerRef.current)
      pendingTimerRef.current = null
    }
  }

  const flushPending = (): void => {
    if (pendingTimerRef.current == null && pendingMdRef.current == null) return
    clearPendingTimer()
    const el = elRef.current
    const queued = pendingMdRef.current
    pendingMdRef.current = null
    const next = el != null ? normalizeTableCellMd(domToInlineMd(el)) : queued
    if (next != null && next !== lastMdRef.current) {
      lastMdRef.current = next
      onChangeMdRef.current(next)
    }
  }

  useEffect(() => {
    registerFlushRef.current?.(flushPending)
    return () => {
      clearPendingTimer()
      const queued = pendingMdRef.current
      pendingMdRef.current = null
      if (queued != null && queued !== lastMdRef.current) {
        lastMdRef.current = queued
        onChangeMdRef.current(queued)
      }
      registerFlushRef.current?.(null)
    }
  }, [props.cellKey])

  useEffect(() => {
    const el = elRef.current
    if (el == null) return
    const normInit = normalizeTableCellMd(props.initialMd)
    if (lastKeyRef.current !== props.cellKey) {
      clearPendingTimer()
      pendingMdRef.current = null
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
      clearPendingTimer()
      pendingMdRef.current = null
      el.innerHTML = tableCellMdToHtml(props.initialMd)
      lastMdRef.current = normInit
      if (isActive) placeCaretAtEnd(el)
    }
  }, [props.cellKey, props.initialMd])

  // 底层拦截浏览器原生 historyUndo / historyRedo（含右键菜单「撤销/重做」），防受控表格单元格内容重复回放
  useEffect(() => {
    const el = elRef.current
    if (el == null) return
    const onBeforeInput = (ev: Event): void => {
      if (isNativeHistoryInputType((ev as InputEvent).inputType)) {
        ev.preventDefault()
      }
    }
    el.addEventListener('beforeinput', onBeforeInput)
    return () => { el.removeEventListener('beforeinput', onBeforeInput) }
  }, [])

  const emitImmediate = (): void => {
    clearPendingTimer()
    pendingMdRef.current = null
    const el = elRef.current
    if (el == null) return
    const next = normalizeTableCellMd(domToInlineMd(el))
    if (next !== lastMdRef.current) {
      lastMdRef.current = next
      onChangeMdRef.current(next)
    }
  }

  const emit = (): void => {
    const el = elRef.current
    if (el == null) return
    const next = normalizeTableCellMd(domToInlineMd(el))
    if (deferMs > 0 && !next.trimStart().startsWith('=')) {
      if (next === lastMdRef.current) {
        clearPendingTimer()
        pendingMdRef.current = null
        return
      }
      pendingMdRef.current = next
      clearPendingTimer()
      pendingTimerRef.current = setTimeout(() => {
        pendingTimerRef.current = null
        const queued = pendingMdRef.current
        pendingMdRef.current = null
        if (queued != null && queued !== lastMdRef.current) {
          lastMdRef.current = queued
          onChangeMdRef.current(queued)
        }
      }, deferMs)
      return
    }
    clearPendingTimer()
    pendingMdRef.current = null
    if (next !== lastMdRef.current) {
      lastMdRef.current = next
      onChangeMdRef.current(next)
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
      clearPendingTimer()
      pendingMdRef.current = null
      const el = elRef.current
      if (el != null && props.onBlurCommit != null) {
        const cur = normalizeTableCellMd(domToInlineMd(el))
        lastMdRef.current = cur
        props.onBlurCommit(cur)
        return
      }
      emitImmediate()
    },
    onKeyUp: () => props.onSelectionSync(),
    onMouseUp: () => props.onSelectionSync(),
    onPaste: (e: { preventDefault(): void; clipboardData?: DataTransfer | null }) => {
      clearPendingTimer()
      pendingMdRef.current = null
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
      emitImmediate()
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
      if (isUndoRedoShortcut(e) != null) {
        e.preventDefault()
        return
      }
      if (
        e.key === 'Enter'
        || e.key === 'Tab'
        || e.key === 'ArrowUp'
        || e.key === 'ArrowDown'
        || e.key === 'Escape'
      ) {
        flushPending()
      }
      props.onKeyDown(e)
    },
  })
}
