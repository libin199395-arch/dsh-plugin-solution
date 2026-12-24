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

export interface InitialComparePairInput {
  versionNumbers: readonly number[]
  currentVersion?: number | null
  fromVersion?: number | null
  toVersion?: number | null
}

export interface InitialComparePairResult {
  left: number
  right: number
  upgradedFromAiVersion?: number
}

/**
 * 解析版本对比的初始左右版本号配对：
 * - 若节点自助手修订版 `toVersion` 之后已产生更新生效版本（`latestN > toVersion`），
 *   自动以「左 = AI 当时修订版 `toVersion`，右 = 当前最新生效版 `latestN`」打开，并标记 `upgradedFromAiVersion`；
 * - 否则按常规口径对比 `fromVersion → toVersion`（缺失或越界时安全回退至倒数两版且保证 `left !== right`）。
 */
export function resolveInitialComparePair(
  input: InitialComparePairInput,
): InitialComparePairResult | null {
  const validSet = new Set<number>()
  for (const raw of input.versionNumbers) {
    if (typeof raw === 'number' && Number.isInteger(raw) && raw >= 1) {
      validSet.add(raw)
    }
  }
  const sorted = [...validSet].sort((a, b) => a - b)
  if (sorted.length < 2) return null

  const latestN = input.currentVersion != null && validSet.has(input.currentVersion)
    ? input.currentVersion
    : sorted[sorted.length - 1]

  const toVer = input.toVersion != null && validSet.has(input.toVersion)
    ? input.toVersion
    : null
  if (toVer != null && latestN > toVer) {
    return {
      left: toVer,
      right: latestN,
      upgradedFromAiVersion: toVer,
    }
  }

  const right = toVer ?? latestN
  const fromVer = input.fromVersion != null && validSet.has(input.fromVersion) && input.fromVersion !== right
    ? input.fromVersion
    : null
  let left: number
  if (fromVer != null) {
    left = fromVer
  } else {
    const rightIdx = sorted.indexOf(right)
    left = rightIdx > 0 ? sorted[rightIdx - 1] : sorted.find((n) => n !== right)!
  }
  return { left, right }
}
