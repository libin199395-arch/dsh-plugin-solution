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
