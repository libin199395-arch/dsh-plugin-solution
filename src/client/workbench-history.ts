/**
 * 纯函数历史与版本切版工具（零第三方依赖、零 React 依赖，供版本中心、模板工作台与 Node 单测共用）。
 */

export const TEMPLATE_UNDO_LIMIT = 80

export interface TemplateUndoHistory {
  past: string[]
  present: string
  future: string[]
}

export function createTemplateHistory(initial: string): TemplateUndoHistory {
  return { past: [], present: initial, future: [] }
}

export function pushTemplateHistory(
  hist: TemplateUndoHistory,
  next: string,
  limit = TEMPLATE_UNDO_LIMIT,
): TemplateUndoHistory {
  if (next === hist.present) return hist
  const nextPast = [...hist.past, hist.present]
  return {
    past: nextPast.length > limit ? nextPast.slice(nextPast.length - limit) : nextPast,
    present: next,
    future: [],
  }
}

export function undoTemplateHistory(hist: TemplateUndoHistory): TemplateUndoHistory {
  if (hist.past.length === 0) return hist
  const prev = hist.past[hist.past.length - 1]
  return {
    past: hist.past.slice(0, -1),
    present: prev,
    future: [hist.present, ...hist.future].slice(0, TEMPLATE_UNDO_LIMIT),
  }
}

export function redoTemplateHistory(hist: TemplateUndoHistory): TemplateUndoHistory {
  if (hist.future.length === 0) return hist
  const next = hist.future[0]
  return {
    past: [...hist.past, hist.present].slice(-TEMPLATE_UNDO_LIMIT),
    present: next,
    future: hist.future.slice(1),
  }
}

/** 计算版本对比界面任意切换左/右版本或一键互换后的目标版本对 */
export function resolveCompareVersionChange(
  curLeft: number,
  curRight: number,
  action: { kind: 'left' | 'right'; n: number } | { kind: 'swap' },
): { left: number; right: number } {
  if (action.kind === 'swap') return { left: curRight, right: curLeft }
  const nextN = Math.floor(action.n)
  if (!Number.isFinite(nextN) || nextN < 1) return { left: curLeft, right: curRight }
  return action.kind === 'left'
    ? { left: nextN, right: curRight }
    : { left: curLeft, right: nextN }
}
