/**
 * 在线 Excel 编辑弹窗状态辅助纯函数（零外部依赖，可直接被 Node 原生单测导入验证）。
 */

export const XLSX_FULLSCREEN_KEY = 'sw-xlsx-fullscreen'

export const XLSX_HISTORY_LIMIT = 30

export type XlsxModalEscapeAction = 'exit-inline' | 'ignore' | 'dismiss-guard' | 'exit-fullscreen' | 'close'

export interface XlsxModalEscapeState {
  inlineEditing: boolean
  hasFloatingImOverlay: boolean
  askCancel?: boolean
  askRefresh?: boolean
  isFullscreen: boolean
  saving: boolean
}

export interface XlsxEditSnapshot<TSheet = unknown, TOp = unknown> {
  sheets: TSheet[]
  pendingOps: TOp[]
  dirtyCellKeys: string[]
}

export interface XlsxHistoryState<TSheet = unknown, TOp = unknown> {
  past: Array<XlsxEditSnapshot<TSheet, TOp>>
  future: Array<XlsxEditSnapshot<TSheet, TOp>>
}

/** 读取在线表格弹窗桌面全屏偏好（`'1'` 为开启，默认 `false`，异常静默兜底） */
export function readXlsxFullscreenPref(
  storage?: { getItem(key: string): string | null } | null,
): boolean {
  try {
    const st = storage !== undefined ? storage : (typeof localStorage !== 'undefined' ? localStorage : null)
    return st?.getItem(XLSX_FULLSCREEN_KEY) === '1'
  } catch {
    return false
  }
}

/** 写入在线表格弹窗桌面全屏偏好（异常静默兜底） */
export function writeXlsxFullscreenPref(
  on: boolean,
  storage?: { setItem(key: string, value: string): void } | null,
): void {
  try {
    const st = storage !== undefined ? storage : (typeof localStorage !== 'undefined' ? localStorage : null)
    st?.setItem(XLSX_FULLSCREEN_KEY, on ? '1' : '0')
  } catch {
    /* 隐私模式或无存储环境静默兜底 */
  }
}

/**
 * 在线表格弹窗 Esc 键分层退出优先级：
 *  1. 正在行内编辑单元格 → 优先退出行内编辑并恢复原值（`'exit-inline'`）；
 *  2. 存在未固定浮层的「工作台助手」遮罩 → 不抢 Esc（`'ignore'`）；
 *  3. 未保存关闭/刷新确认条已展开 → 优先收起确认条（`'dismiss-guard'`）；
 *  4. 当前处于桌面全屏态 → 优先退出全屏还原窗口态（`'exit-fullscreen'`）；
 *  5. 非全屏态且非保存中 → 触发关闭/未保存守卫（`'close'`），保存中忽略（`'ignore'`）。
 */
export function resolveXlsxModalEscapeAction(state: XlsxModalEscapeState): XlsxModalEscapeAction {
  if (state.inlineEditing) return 'exit-inline'
  if (state.hasFloatingImOverlay) return 'ignore'
  if (state.askCancel === true || state.askRefresh === true) return 'dismiss-guard'
  if (state.isFullscreen) return 'exit-fullscreen'
  if (state.saving) return 'ignore'
  return 'close'
}

function cloneXlsxData<T>(value: T): T {
  if (typeof structuredClone === 'function') {
    return structuredClone(value)
  }
  return JSON.parse(JSON.stringify(value)) as T
}

/** 创建不可变轻快照（深拷贝工作表、待提交操作与脏单元格键集合） */
export function createXlsxSnapshot<TSheet, TOp>(
  sheets: ReadonlyArray<TSheet>,
  pendingOps: ReadonlyArray<TOp>,
  dirtyCellKeys: Iterable<string>,
): XlsxEditSnapshot<TSheet, TOp> {
  return {
    sheets: cloneXlsxData(Array.from(sheets)),
    pendingOps: cloneXlsxData(Array.from(pendingOps)),
    dirtyCellKeys: Array.from(dirtyCellKeys),
  }
}

/** 创建空撤销/重做历史栈 */
export function createEmptyXlsxHistory<TSheet = unknown, TOp = unknown>(): XlsxHistoryState<TSheet, TOp> {
  return { past: [], future: [] }
}

/** 推入一次编辑前快照（超出上限裁剪最旧项，并清空重做栈） */
export function pushXlsxHistory<TSheet, TOp>(
  history: XlsxHistoryState<TSheet, TOp>,
  before: XlsxEditSnapshot<TSheet, TOp>,
  limit = XLSX_HISTORY_LIMIT,
): XlsxHistoryState<TSheet, TOp> {
  const cap = Math.max(1, Math.floor(limit))
  const snap = createXlsxSnapshot(before.sheets, before.pendingOps, before.dirtyCellKeys)
  const nextPast = [...history.past, snap]
  const trimmedPast = nextPast.length > cap ? nextPast.slice(nextPast.length - cap) : nextPast
  return { past: trimmedPast, future: [] }
}

/** 撤销一步：弹出 past 栈顶并把当前状态压入 future */
export function undoXlsxHistory<TSheet, TOp>(
  history: XlsxHistoryState<TSheet, TOp>,
  current: XlsxEditSnapshot<TSheet, TOp>,
  limit = XLSX_HISTORY_LIMIT,
): { history: XlsxHistoryState<TSheet, TOp>; snapshot: XlsxEditSnapshot<TSheet, TOp> } | null {
  if (history.past.length === 0) return null
  const cap = Math.max(1, Math.floor(limit))
  const prev = history.past[history.past.length - 1]
  const nextPast = history.past.slice(0, -1)
  const curSnap = createXlsxSnapshot(current.sheets, current.pendingOps, current.dirtyCellKeys)
  const nextFuture = [...history.future, curSnap]
  const trimmedFuture = nextFuture.length > cap ? nextFuture.slice(nextFuture.length - cap) : nextFuture
  return {
    history: { past: nextPast, future: trimmedFuture },
    snapshot: createXlsxSnapshot(prev.sheets, prev.pendingOps, prev.dirtyCellKeys),
  }
}

/** 重做一步：弹出 future 栈顶并把当前状态压入 past */
export function redoXlsxHistory<TSheet, TOp>(
  history: XlsxHistoryState<TSheet, TOp>,
  current: XlsxEditSnapshot<TSheet, TOp>,
  limit = XLSX_HISTORY_LIMIT,
): { history: XlsxHistoryState<TSheet, TOp>; snapshot: XlsxEditSnapshot<TSheet, TOp> } | null {
  if (history.future.length === 0) return null
  const cap = Math.max(1, Math.floor(limit))
  const next = history.future[history.future.length - 1]
  const nextFuture = history.future.slice(0, -1)
  const curSnap = createXlsxSnapshot(current.sheets, current.pendingOps, current.dirtyCellKeys)
  const nextPast = [...history.past, curSnap]
  const trimmedPast = nextPast.length > cap ? nextPast.slice(nextPast.length - cap) : nextPast
  return {
    history: { past: trimmedPast, future: nextFuture },
    snapshot: createXlsxSnapshot(next.sheets, next.pendingOps, next.dirtyCellKeys),
  }
}

/* ================================ 矩形选区、样式乐观更新与自动求和纯函数 ================================ */

export interface XlsxSelectionRect {
  r0: number
  c0: number
  r1: number
  c1: number
}

export interface XlsxStylePatchInput {
  fill?: string
  fontColor?: string
  bold?: boolean
}

export interface XlsxCellStateLike {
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

export interface XlsxSheetStateLike {
  name: string
  rowsCount: number
  colsCount: number
  merges: Array<{ s: { r: number; c: number }; e: { r: number; c: number }; ref: string }>
  cells: XlsxCellStateLike[]
}

export type XlsxPendingOpState =
  | { op: 'set_cell'; sheet: string; cell: string; value?: string | number | boolean | null; formula?: string; fill?: string; fontColor?: string; bold?: boolean }
  | { op: 'style_range'; sheet: string; range: string; fill?: string; fontColor?: string; bold?: boolean }
  | { op: 'insert_rows'; sheet: string; atRow: number; count: number }
  | { op: 'delete_rows'; sheet: string; startRow: number; count: number }

export function xlsxColLetters(index: number): string {
  let n = Math.max(0, Math.floor(index)) + 1
  let out = ''
  while (n > 0) {
    const rem = (n - 1) % 26
    out = String.fromCharCode(65 + rem) + out
    n = Math.floor((n - 1) / 26)
  }
  return out
}

export function normalizeXlsxSelection(
  anchor: { r: number; c: number },
  extent: { r: number; c: number },
): XlsxSelectionRect {
  return {
    r0: Math.max(0, Math.min(anchor.r, extent.r)),
    c0: Math.max(0, Math.min(anchor.c, extent.c)),
    r1: Math.max(0, Math.max(anchor.r, extent.r)),
    c1: Math.max(0, Math.max(anchor.c, extent.c)),
  }
}

export function formatXlsxRangeRef(rect: XlsxSelectionRect): string {
  const a = xlsxColLetters(rect.c0) + String(rect.r0 + 1)
  const b = xlsxColLetters(rect.c1) + String(rect.r1 + 1)
  return a === b ? a : a + ':' + b
}

function normalizeStyleColorValue(raw: string): string {
  const s = raw.trim()
  if (s === '' || s.toLowerCase() === 'none') return 'none'
  const hex = s.startsWith('#') ? s.slice(1) : s
  return '#' + hex.toUpperCase()
}

/**
 * 纯函数：对指定工作表的矩形选区应用 `style_range`（`fill` / `fontColor` / `bold`），
 * 同步生成/合并待提交操作、标记脏单元格并乐观更新工作表单元格数据。
 */
export function applyXlsxStyleRangeOptimistic<TSheet extends XlsxSheetStateLike>(
  sheets: ReadonlyArray<TSheet>,
  sheetIdx: number,
  rect: XlsxSelectionRect,
  patch: XlsxStylePatchInput,
  pendingOps: ReadonlyArray<XlsxPendingOpState>,
  dirtyCellKeys: Iterable<string>,
): {
  sheets: TSheet[]
  pendingOps: XlsxPendingOpState[]
  dirtyCellKeys: Set<string>
  rangeRef: string
} | null {
  const curSheet = sheets[sheetIdx]
  if (curSheet == null) return null
  const normPatch: XlsxStylePatchInput = {}
  if (patch.fill !== undefined) normPatch.fill = normalizeStyleColorValue(patch.fill)
  if (patch.fontColor !== undefined) normPatch.fontColor = normalizeStyleColorValue(patch.fontColor)
  if (patch.bold !== undefined) normPatch.bold = Boolean(patch.bold)
  if (normPatch.fill === undefined && normPatch.fontColor === undefined && normPatch.bold === undefined) return null

  const rangeRef = formatXlsxRangeRef(rect)
  const op: XlsxPendingOpState = {
    op: 'style_range',
    sheet: curSheet.name,
    range: rangeRef,
    ...(normPatch.fill !== undefined ? { fill: normPatch.fill } : {}),
    ...(normPatch.fontColor !== undefined ? { fontColor: normPatch.fontColor } : {}),
    ...(normPatch.bold !== undefined ? { bold: normPatch.bold } : {}),
  }

  const nextOps = [...pendingOps]
  let merged = false
  for (let i = nextOps.length - 1; i >= 0; i -= 1) {
    const it = nextOps[i]
    if (it.op === 'insert_rows' || it.op === 'delete_rows') break
    if (it.op === 'style_range' && it.sheet === op.sheet && it.range === op.range) {
      nextOps[i] = {
        ...it,
        ...(normPatch.fill !== undefined ? { fill: normPatch.fill } : {}),
        ...(normPatch.fontColor !== undefined ? { fontColor: normPatch.fontColor } : {}),
        ...(normPatch.bold !== undefined ? { bold: normPatch.bold } : {}),
      }
      merged = true
      break
    }
  }
  if (!merged) nextOps.push(op)

  const nextDirty = new Set<string>(dirtyCellKeys)
  const nextSheets = sheets.map((sh, idx) => {
    if (idx !== sheetIdx) return sh
    const byKey = new Map<string, XlsxCellStateLike>()
    for (const cell of sh.cells) byKey.set(`${cell.r}:${cell.c}`, cell)

    for (let r = rect.r0; r <= rect.r1; r += 1) {
      for (let c = rect.c0; c <= rect.c1; c += 1) {
        const ref = xlsxColLetters(c) + String(r + 1)
        nextDirty.add(`${sh.name}!${ref}`)
        const k = `${r}:${c}`
        const existing = byKey.get(k)
        if (existing != null) {
          const updated: XlsxCellStateLike = { ...existing }
          if (normPatch.fill !== undefined) {
            if (normPatch.fill === 'none') delete updated.fill
            else updated.fill = normPatch.fill
          }
          if (normPatch.fontColor !== undefined) {
            if (normPatch.fontColor === 'none') delete updated.fontColor
            else updated.fontColor = normPatch.fontColor
          }
          if (normPatch.bold !== undefined) {
            if (normPatch.bold) updated.bold = true
            else delete updated.bold
          }
          byKey.set(k, updated)
        } else {
          const hasVisibleStyle =
            (normPatch.fill !== undefined && normPatch.fill !== 'none')
            || (normPatch.fontColor !== undefined && normPatch.fontColor !== 'none')
            || normPatch.bold === true
          if (hasVisibleStyle) {
            const created: XlsxCellStateLike = {
              ref,
              r,
              c,
              t: 'empty',
              raw: null,
              text: '',
              ...(normPatch.fill !== undefined && normPatch.fill !== 'none' ? { fill: normPatch.fill } : {}),
              ...(normPatch.fontColor !== undefined && normPatch.fontColor !== 'none' ? { fontColor: normPatch.fontColor } : {}),
              ...(normPatch.bold === true ? { bold: true } : {}),
            }
            byKey.set(k, created)
          }
        }
      }
    }

    return {
      ...sh,
      rowsCount: Math.max(sh.rowsCount, rect.r1 + 1),
      colsCount: Math.max(sh.colsCount, rect.c1 + 1),
      cells: Array.from(byKey.values()),
    } as TSheet
  })

  return {
    sheets: nextSheets,
    pendingOps: nextOps,
    dirtyCellKeys: nextDirty,
    rangeRef,
  }
}

function isNumericXlsxCell(cell: XlsxCellStateLike | undefined): boolean {
  if (cell == null) return false
  if (typeof cell.raw === 'number' && Number.isFinite(cell.raw)) return true
  const txt = String(cell.text ?? '').replace(/[,，\s%￥$¥]/g, '').trim()
  if (txt === '') return false
  const n = Number(txt)
  return Number.isFinite(n)
}

function isSumFormulaCell(cell: XlsxCellStateLike | undefined): boolean {
  if (cell?.formula == null) return false
  return /\bSUM\s*\(/i.test(cell.formula)
}

/**
 * 纯函数：为在线 Excel 活动单元格自动嗅探求和范围（优先向上扫描、其次向左，遇到已有 SUM 小计自动防重复累加）。
 */
export function computeXlsxAutoSumFormula(
  sheet: XlsxSheetStateLike | null | undefined,
  targetR: number,
  targetC: number,
): string | null {
  if (sheet == null) return null
  const byKey = new Map<string, XlsxCellStateLike>()
  for (const c of sheet.cells) byKey.set(`${c.r}:${c.c}`, c)

  let upEnd = -1
  let upStart = -1
  for (let r = targetR - 1; r >= 0; r -= 1) {
    const cell = byKey.get(`${r}:${targetC}`)
    if (isSumFormulaCell(cell)) break
    if (isNumericXlsxCell(cell)) {
      if (upEnd < 0) upEnd = r
      upStart = r
    } else if (upEnd >= 0) {
      break
    }
  }
  if (upStart >= 0 && upEnd >= upStart) {
    const a = xlsxColLetters(targetC) + String(upStart + 1)
    const b = xlsxColLetters(targetC) + String(upEnd + 1)
    return `=SUM(${a}:${b})`
  }

  let leftEnd = -1
  let leftStart = -1
  for (let c = targetC - 1; c >= 0; c -= 1) {
    const cell = byKey.get(`${targetR}:${c}`)
    if (isSumFormulaCell(cell)) break
    if (isNumericXlsxCell(cell)) {
      if (leftEnd < 0) leftEnd = c
      leftStart = c
    } else if (leftEnd >= 0) {
      break
    }
  }
  if (leftStart >= 0 && leftEnd >= leftStart) {
    const a = xlsxColLetters(leftStart) + String(targetR + 1)
    const b = xlsxColLetters(leftEnd) + String(targetR + 1)
    return `=SUM(${a}:${b})`
  }
  return null
}

/* ================================ 大表行窗口虚拟化纯函数 ================================ */

export const XLSX_VIRTUALIZE_ROW_THRESHOLD = 80
export const XLSX_DEFAULT_ROW_HEIGHT_PX = 31
export const XLSX_DEFAULT_OVERSCAN_ROWS = 16

export interface XlsxVisibleRowWindowInput {
  rowCount: number
  scrollTop: number
  viewportHeight: number
  estRowHeight?: number
  overscan?: number
  merges?: ReadonlyArray<{ s: { r: number }; e: { r: number } }>
}

export interface XlsxVisibleRowWindow {
  start: number
  end: number
  topSpacerPx: number
  bottomSpacerPx: number
  virtualized: boolean
}

/**
 * 纯函数：计算在线 Excel 网格的可视行窗口与上下占位高度。
 *  - 小表（rowCount <= 80）直接返回全量区间且 virtualized=false；
 *  - 大表按 scrollTop / viewportHeight / estRowHeight + overscan 裁剪；
 *  - 若存在纵向合并格（m.e.r > m.s.r）跨越窗口边界，自动向外迭代扩展至完整包含，避免拆断 rowSpan。
 */
export function computeXlsxVisibleRowWindow(input: XlsxVisibleRowWindowInput): XlsxVisibleRowWindow {
  const rowCount = Math.max(0, Math.floor(Number(input.rowCount) || 0))
  if (rowCount <= XLSX_VIRTUALIZE_ROW_THRESHOLD) {
    return {
      start: 0,
      end: Math.max(0, rowCount - 1),
      topSpacerPx: 0,
      bottomSpacerPx: 0,
      virtualized: false,
    }
  }
  const estRowH = input.estRowHeight != null && Number.isFinite(input.estRowHeight) && input.estRowHeight > 0
    ? input.estRowHeight
    : XLSX_DEFAULT_ROW_HEIGHT_PX
  const vpH = input.viewportHeight != null && Number.isFinite(input.viewportHeight) && input.viewportHeight > 0
    ? input.viewportHeight
    : 600
  const overscan = input.overscan != null && Number.isFinite(input.overscan) && input.overscan >= 0
    ? Math.floor(input.overscan)
    : XLSX_DEFAULT_OVERSCAN_ROWS
  const scrollTop = Number.isFinite(input.scrollTop) ? Math.max(0, input.scrollTop) : 0

  const firstVisible = Math.floor(scrollTop / estRowH)
  const visibleCount = Math.max(1, Math.ceil(vpH / estRowH))
  let start = Math.max(0, Math.min(rowCount - 1, firstVisible - overscan))
  let end = Math.max(start, Math.min(rowCount - 1, firstVisible + visibleCount + overscan))

  const merges = input.merges
  if (merges != null && merges.length > 0) {
    const vertMerges = merges.filter((m) => m.e.r > m.s.r)
    if (vertMerges.length > 0) {
      let expanded = true
      while (expanded) {
        expanded = false
        for (const m of vertMerges) {
          const ms = Math.max(0, Math.min(rowCount - 1, Math.floor(m.s.r)))
          const me = Math.max(ms, Math.min(rowCount - 1, Math.floor(m.e.r)))
          if (me < start || ms > end) continue
          if (ms < start) {
            start = ms
            expanded = true
          }
          if (me > end) {
            end = me
            expanded = true
          }
        }
      }
    }
  }

  return {
    start,
    end,
    topSpacerPx: start * estRowH,
    bottomSpacerPx: Math.max(0, rowCount - 1 - end) * estRowH,
    virtualized: true,
  }
}
