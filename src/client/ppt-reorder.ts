/**
 * PPT 汇报编辑器列表拖拽重排纯函数（零运行时依赖，供组件与原生 Node 单测同源调用）。
 */

export type PptDropPosition = 'before' | 'after'

export type PptListDragKind = 'slides' | 'toc-items' | 'slide-items'

export interface PptDropRect {
  top: number
  bottom: number
}

export interface PptListDragState {
  kind: PptListDragKind
  fromIndex: number
  targetIndex: number
  position: PptDropPosition
  effective: boolean
}

export interface PptPointerDownLike {
  button?: number
  clientX: number
  clientY: number
  pointerId?: number
  pointerType?: string
  target?: EventTarget | null
  currentTarget?: (EventTarget & {
    setPointerCapture?: (id: number) => void
    releasePointerCapture?: (id: number) => void
  }) | null
  preventDefault: () => void
  stopPropagation: () => void
}

/**
 * 判断一次拖拽落点是否会产生实际顺序变化（拖到自身、紧邻等价槽位或越界均返回 false）。
 */
export function isPptReorderEffective(
  length: number,
  fromIndex: number,
  targetIndex: number,
  position: PptDropPosition,
): boolean {
  if (
    !Number.isInteger(length)
    || !Number.isInteger(fromIndex)
    || !Number.isInteger(targetIndex)
    || length <= 1
    || fromIndex < 0
    || fromIndex >= length
    || targetIndex < 0
    || targetIndex >= length
    || fromIndex === targetIndex
  ) {
    return false
  }
  const rawInsert = position === 'after' ? targetIndex + 1 : targetIndex
  const finalInsert = fromIndex < rawInsert ? rawInsert - 1 : rawInsert
  return finalInsert !== fromIndex
}

/**
 * 确定性列表重排纯函数：
 *  - 精确计算移除 `fromIndex` 后的插入下标；
 *  - 若落点与原位置等价（如拖到自身、紧邻等价位置）或下标越界，直接返回原数组引用，避免产生无效脏状态。
 */
export function reorderPptList<T>(
  items: readonly T[],
  fromIndex: number,
  targetIndex: number,
  position: PptDropPosition,
): T[] {
  if (!isPptReorderEffective(items.length, fromIndex, targetIndex, position)) {
    return items as T[]
  }
  const rawInsert = position === 'after' ? targetIndex + 1 : targetIndex
  const finalInsert = fromIndex < rawInsert ? rawInsert - 1 : rawInsert
  const next = [...items]
  const [moved] = next.splice(fromIndex, 1)
  next.splice(finalInsert, 0, moved)
  return next
}

/**
 * 根据指针 clientY 与各条目边界框中线对比，解析悬停目标下标及 before / after 落点。
 */
export function resolvePptDropTarget(
  rects: readonly (PptDropRect | null | undefined)[],
  clientY: number,
  fallbackIndex: number,
): { targetIndex: number; position: PptDropPosition } | null {
  let firstIdx = -1
  let lastIdx = -1
  let firstTop = Infinity
  let lastBottom = -Infinity
  let nearestIdx = -1
  let nearestDist = Infinity
  let nearestPos: PptDropPosition = 'after'

  for (let i = 0; i < rects.length; i += 1) {
    const r = rects[i]
    if (r == null) continue
    if (firstIdx < 0) {
      firstIdx = i
      firstTop = r.top
    }
    lastIdx = i
    lastBottom = r.bottom
    const mid = (r.top + r.bottom) / 2
    if (clientY >= r.top && clientY <= r.bottom) {
      return { targetIndex: i, position: clientY < mid ? 'before' : 'after' }
    }
    const dist = Math.abs(clientY - mid)
    if (dist < nearestDist) {
      nearestDist = dist
      nearestIdx = i
      nearestPos = clientY < mid ? 'before' : 'after'
    }
  }

  if (firstIdx < 0) return null
  if (clientY < firstTop) return { targetIndex: firstIdx, position: 'before' }
  if (clientY > lastBottom) return { targetIndex: lastIdx, position: 'after' }
  if (nearestIdx >= 0) return { targetIndex: nearestIdx, position: nearestPos }
  return {
    targetIndex: Math.max(0, Math.min(rects.length - 1, fallbackIndex)),
    position: 'after',
  }
}

export const PPT_HISTORY_MAX_STEPS = 60
export const PPT_HISTORY_COALESCE_MS = 400

export interface PptHistoryEntry {
  deckJson: string
  activeSlideId: string
}

export interface PptHistoryState {
  past: PptHistoryEntry[]
  present: PptHistoryEntry | null
  future: PptHistoryEntry[]
  lastCoalesceKey: string
  lastPushAt: number
}

/** 创建或重置 PPT 编辑器撤销/重做历史栈基准 */
export function createPptHistory(initial?: PptHistoryEntry | null): PptHistoryState {
  return {
    past: [],
    present: initial ?? null,
    future: [],
    lastCoalesceKey: '',
    lastPushAt: 0,
  }
}

/**
 * 压入一次 PPT 历史快照：
 *  - 容量上限默认 60 步；
 *  - 传入非空 `coalesceKey` 且在 `400ms` 窗口内与上次合并键一致时，自动合并为同一条撤销记录（用于连续打字防碎片化）；
 *  - 不传 `coalesceKey` 时作为独立历史步压栈（删页、加页、拖拽、切换主题/版式/字号、AI 生成等）。
 */
export function pushPptHistory(
  state: PptHistoryState,
  next: PptHistoryEntry,
  opts: {
    prevActiveSlideId?: string
    coalesceKey?: string
    nowMs?: number
    maxSteps?: number
    coalesceWindowMs?: number
  } = {},
): PptHistoryState {
  const maxSteps = Math.max(1, opts.maxSteps ?? PPT_HISTORY_MAX_STEPS)
  const coalesceWindowMs = Math.max(0, opts.coalesceWindowMs ?? PPT_HISTORY_COALESCE_MS)
  const nowMs = opts.nowMs ?? Date.now()
  const coalesceKey = opts.coalesceKey ?? ''

  if (state.present == null) {
    return {
      past: [],
      present: next,
      future: [],
      lastCoalesceKey: coalesceKey,
      lastPushAt: nowMs,
    }
  }

  if (state.present.deckJson === next.deckJson) {
    if (state.present.activeSlideId === next.activeSlideId) return state
    return {
      ...state,
      present: next,
    }
  }

  const canCoalesce = coalesceKey !== ''
    && state.past.length > 0
    && state.lastCoalesceKey === coalesceKey
    && nowMs >= state.lastPushAt
    && (nowMs - state.lastPushAt) <= coalesceWindowMs

  if (canCoalesce) {
    return {
      past: state.past,
      present: next,
      future: [],
      lastCoalesceKey: coalesceKey,
      lastPushAt: nowMs,
    }
  }

  const prevSnapshot: PptHistoryEntry = opts.prevActiveSlideId != null
    ? { deckJson: state.present.deckJson, activeSlideId: opts.prevActiveSlideId }
    : state.present
  const nextPast = [...state.past, prevSnapshot]
  if (nextPast.length > maxSteps) {
    nextPast.splice(0, nextPast.length - maxSteps)
  }
  return {
    past: nextPast,
    present: next,
    future: [],
    lastCoalesceKey: coalesceKey,
    lastPushAt: nowMs,
  }
}

/** 撤销一步：弹出 past 栈顶作为当前快照，将原当前快照压入 future 供重做 */
export function undoPptHistory(state: PptHistoryState): PptHistoryState {
  if (state.past.length === 0 || state.present == null) return state
  const prev = state.past[state.past.length - 1]
  return {
    past: state.past.slice(0, -1),
    present: prev,
    future: [state.present, ...state.future],
    lastCoalesceKey: '',
    lastPushAt: 0,
  }
}

/** 重做一步：弹出 future 队首作为当前快照，将原当前快照压回 past */
export function redoPptHistory(state: PptHistoryState): PptHistoryState {
  if (state.future.length === 0 || state.present == null) return state
  const [next, ...restFuture] = state.future
  return {
    past: [...state.past, state.present],
    present: next,
    future: restFuture,
    lastCoalesceKey: '',
    lastPushAt: 0,
  }
}
