/**
 * 合稿全文预览真窗口化虚拟滚动纯布局与 O(log N) 二分定位模块（零 DOM / React 依赖）。
 *
 * 职责：
 *  1. 单页竖排虚拟布局：O(N) 计算每页槽位几何坐标与总高度，O(log N) 二分定位可视窗口、焦点页与跨区间固定页分段；
 *  2. 多页网格虚拟布局：按列分组计算各行最大页高与行坐标，O(log R) 二分定位可视行区间与精准上下占位高度；
 *  3. 左侧目录纯展开过滤与固定行高虚拟窗口：O(N) 记忆化可见项过滤与 O(1) 固定行高窗口切分。
 */

export const SINGLE_PAGE_GAP_PX = 20
export const CANVAS_PAD_TOP_PX = 22
export const TOC_VIRTUAL_ROW_HEIGHT_PX = 28
export const TOC_VIRTUAL_THRESHOLD = 120

export interface SinglePageVirtualSlot {
  index: number
  top: number
  height: number
  bottom: number
}

export interface SinglePageVirtualLayout {
  slots: readonly SinglePageVirtualSlot[]
  gapPx: number
  padTopPx: number
  totalHeight: number
}

export type SinglePageVirtualSegment =
  | {
    kind: 'spacer'
    position: 'top' | 'middle' | 'bottom'
    startIndex: number
    endIndex: number
    heightPx: number
  }
  | {
    kind: 'pages'
    startIndex: number
    endIndex: number
  }

export interface SinglePageVirtualWindow {
  /** 视口内起止页下标（0-based，空文档为 start=0, end=-1） */
  visStart: number
  visEnd: number
  /** 含 overscan 的连续渲染区间起止下标（0-based，空文档为 start=0, end=-1） */
  renderStart: number
  renderEnd: number
  /** 当前视口焦点页号（1-based，以 scrollTop + viewportHeight * 0.35 命中为准） */
  curPage: number
  /** 首个渲染分段上方的精确占位高度（px，不含 padTopPx） */
  topSpacerPx: number
  /** 末个渲染分段下方的精确占位高度（px） */
  bottomSpacerPx: number
  /** 本帧全部需要挂载的页下标（升序去重，包含窗口页与 pinned 页） */
  renderedIndices: readonly number[]
  /** 按顺序交错排列的占位/页面渲染分段，确保跨区间 pinned 页垂直总高 100% 精确不抖动 */
  segments: readonly SinglePageVirtualSegment[]
}

export interface MultiPageVirtualRow {
  rowIndex: number
  startIndex: number
  endIndex: number
  top: number
  height: number
  bottom: number
}

export interface MultiPageRowLayout {
  rows: readonly MultiPageVirtualRow[]
  cols: number
  rowGapPx: number
  padTopPx: number
  pageCount: number
  totalHeight: number
}

export type MultiPageRowSegment =
  | {
    kind: 'spacer'
    position: 'top' | 'middle' | 'bottom'
    startRow: number
    endRow: number
    heightPx: number
  }
  | {
    kind: 'rows'
    startRow: number
    endRow: number
    startIndex: number
    endIndex: number
  }

export interface MultiPageRowWindow {
  visStartRow: number
  visEndRow: number
  renderStartRow: number
  renderEndRow: number
  renderStart: number
  renderEnd: number
  curPage: number
  topSpacerPx: number
  bottomSpacerPx: number
  renderedIndices: readonly number[]
  segments: readonly MultiPageRowSegment[]
}

export interface FixedRowWindow {
  start: number
  end: number
  topSpacerPx: number
  bottomSpacerPx: number
  totalHeightPx: number
}

export interface VirtualSpacerStyle {
  width: string
  height: string
  flexShrink: number
  pointerEvents: 'none'
  flexBasis?: string
  gridColumn?: string
  marginTop?: string
  marginBottom?: string
}

function sanitizeNonNeg(value: number | undefined, fallback = 0): number {
  return value != null && Number.isFinite(value) && value > 0 ? value : fallback
}

/** O(log N) 二分查找：找到首个 bottom >= target 的下标；若全小于 target 返回 length */
function lowerBoundBottom(items: readonly { bottom: number }[], target: number): number {
  let lo = 0
  let hi = items.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (items[mid].bottom < target) lo = mid + 1
    else hi = mid
  }
  return lo
}

/** O(log N) 二分查找：找到末个 top <= target 的下标；若全大于 target 返回 -1 */
function upperBoundTop(items: readonly { top: number }[], target: number): number {
  let lo = 0
  let hi = items.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (items[mid].top <= target) lo = mid + 1
    else hi = mid
  }
  return lo - 1
}

/** O(log N) 二分查找焦点槽位下标（0-based，自动跳过被剥离的 0 高度空槽） */
function findFocusIndex(items: readonly { top: number; bottom: number; height?: number }[], focusY: number): number {
  const n = items.length
  if (n === 0) return 0
  const isVis = (i: number): boolean => (items[i].height ?? (items[i].bottom - items[i].top)) > 0
  const idx = lowerBoundBottom(items, focusY)
  if (idx >= n) {
    for (let i = n - 1; i >= 0; i -= 1) {
      if (isVis(i)) return i
    }
    return n - 1
  }
  if (focusY >= items[idx].top && isVis(idx)) return idx
  let prevVis = idx - 1
  while (prevVis >= 0 && !isVis(prevVis)) prevVis -= 1
  let nextVis = idx
  while (nextVis < n && !isVis(nextVis)) nextVis += 1
  if (prevVis < 0 && nextVis >= n) return idx
  if (prevVis < 0) return nextVis
  if (nextVis >= n) return prevVis
  const distPrev = Math.abs(focusY - items[prevVis].bottom)
  const distCur = Math.abs(items[nextVis].top - focusY)
  return distPrev <= distCur ? prevVis : nextVis
}

/** 裁掉每个区间首尾 0 高度剥离槽，并合并仅被 0 高度槽隔开的相邻可见区间，保证虚拟分段与 DOM 子节点 100% 对齐 */
function normalizeVisibleRanges(
  rawRanges: readonly [number, number][],
  items: readonly { height: number }[],
): Array<[number, number]> {
  const trimmed: Array<[number, number]> = []
  for (let r = 0; r < rawRanges.length; r += 1) {
    let [s, e] = rawRanges[r]
    while (s <= e && items[s].height <= 0) s += 1
    while (e >= s && items[e].height <= 0) e -= 1
    if (s <= e) trimmed.push([s, e])
  }
  if (trimmed.length <= 1) return trimmed
  const merged: Array<[number, number]> = [trimmed[0]]
  for (let r = 1; r < trimmed.length; r += 1) {
    const last = merged[merged.length - 1]
    const cur = trimmed[r]
    let hasVisibleBetween = false
    for (let i = last[1] + 1; i < cur[0]; i += 1) {
      if (items[i].height > 0) {
        hasVisibleBetween = true
        break
      }
    }
    if (!hasVisibleBetween) {
      last[1] = cur[1]
    } else {
      merged.push(cur)
    }
  }
  return merged
}

/** 将基础区间与若干离散固定下标合并为有序且非相邻的闭区间列表 */
function mergeRangesWithPinned(
  baseStart: number,
  baseEnd: number,
  maxIndex: number,
  pinnedIndices?: ReadonlySet<number>,
): Array<[number, number]> {
  const intervals: Array<[number, number]> = [[baseStart, baseEnd]]
  if (pinnedIndices != null && pinnedIndices.size > 0) {
    for (const rawIdx of pinnedIndices) {
      const idx = Math.floor(rawIdx)
      if (!Number.isFinite(idx) || idx < 0 || idx > maxIndex) continue
      if (idx >= baseStart && idx <= baseEnd) continue
      intervals.push([idx, idx])
    }
  }
  intervals.sort((a, b) => a[0] - b[0] || a[1] - b[1])
  const merged: Array<[number, number]> = []
  for (const [s, e] of intervals) {
    if (merged.length === 0) {
      merged.push([s, e])
    } else {
      const last = merged[merged.length - 1]
      if (s <= last[1] + 1) {
        if (e > last[1]) last[1] = e
      } else {
        merged.push([s, e])
      }
    }
  }
  return merged
}

/**
 * O(N) 预计算单页竖排全部页槽位的垂直几何坐标（top / height / bottom）与总高度。
 * 被剥离隐藏的 0 高度页不累加 gapPx，确保相邻可见页间距严格等于 1 倍 gapPx，与真实 DOM 高度逐像素一致。
 */
export function computeSinglePageVirtualLayout(
  heights: readonly number[],
  gapPx: number,
  padTopPx = 0,
): SinglePageVirtualLayout {
  const safeGap = sanitizeNonNeg(gapPx)
  const safePadTop = sanitizeNonNeg(padTopPx)
  const n = heights.length
  if (n === 0) {
    return { slots: [], gapPx: safeGap, padTopPx: safePadTop, totalHeight: 0 }
  }
  const slots = new Array<SinglePageVirtualSlot>(n)
  let cursor = safePadTop
  let hasVisible = false
  for (let i = 0; i < n; i += 1) {
    const h = sanitizeNonNeg(heights[i])
    if (h === 0) {
      slots[i] = { index: i, top: cursor, height: 0, bottom: cursor }
      continue
    }
    const top = hasVisible ? cursor + safeGap : cursor
    const bottom = top + h
    slots[i] = { index: i, top, height: h, bottom }
    cursor = bottom
    hasVisible = true
  }
  return {
    slots,
    gapPx: safeGap,
    padTopPx: safePadTop,
    totalHeight: cursor,
  }
}

/**
 * O(log N) 二分查找单页竖排可视窗口、焦点页（scrollTop + viewportHeight * 0.35）与跨区间固定页分段。
 */
export function findSinglePageVirtualWindow(
  layout: SinglePageVirtualLayout,
  scrollTop: number,
  viewportHeight: number,
  overscanPages: number,
  pinnedIndices?: ReadonlySet<number>,
): SinglePageVirtualWindow {
  const { slots, padTopPx, totalHeight } = layout
  const n = slots.length
  if (n === 0) {
    return {
      visStart: 0,
      visEnd: -1,
      renderStart: 0,
      renderEnd: -1,
      curPage: 1,
      topSpacerPx: 0,
      bottomSpacerPx: 0,
      renderedIndices: [],
      segments: [],
    }
  }
  const safeScrollTop = sanitizeNonNeg(scrollTop)
  const safeViewportH = sanitizeNonNeg(viewportHeight)
  const safeOverscan = Math.max(0, Math.floor(Number.isFinite(overscanPages) ? overscanPages : 0))
  const viewBottom = safeScrollTop + safeViewportH

  const rawStart = lowerBoundBottom(slots, safeScrollTop)
  const visStart = Math.min(n - 1, Math.max(0, rawStart))
  const rawEnd = upperBoundTop(slots, viewBottom)
  const visEnd = Math.min(n - 1, Math.max(visStart, rawEnd))

  const focusY = safeScrollTop + safeViewportH * 0.35
  const curPage = findFocusIndex(slots, focusY) + 1

  const renderStart = Math.max(0, visStart - safeOverscan)
  const renderEnd = Math.min(n - 1, visEnd + safeOverscan)

  const rawRanges = mergeRangesWithPinned(renderStart, renderEnd, n - 1, pinnedIndices)
  const ranges = normalizeVisibleRanges(rawRanges, slots)
  if (ranges.length === 0) {
    return {
      visStart,
      visEnd,
      renderStart: 0,
      renderEnd: -1,
      curPage,
      topSpacerPx: 0,
      bottomSpacerPx: 0,
      renderedIndices: [],
      segments: [],
    }
  }
  let effRenderStart = renderStart
  let effRenderEnd = renderEnd
  while (effRenderStart <= effRenderEnd && slots[effRenderStart].height <= 0) effRenderStart += 1
  while (effRenderEnd >= effRenderStart && slots[effRenderEnd].height <= 0) effRenderEnd -= 1
  if (effRenderStart > effRenderEnd) {
    effRenderStart = ranges[0][0]
    effRenderEnd = ranges[0][1]
  }
  const segments: SinglePageVirtualSegment[] = []
  const renderedIndices: number[] = []

  const firstStart = ranges[0][0]
  const lastEnd = ranges[ranges.length - 1][1]
  const topSpacerPx = firstStart > 0 ? Math.max(0, slots[firstStart].top - padTopPx) : 0
  const bottomSpacerPx = lastEnd < n - 1 ? Math.max(0, totalHeight - slots[lastEnd].bottom) : 0

  if (firstStart > 0 && topSpacerPx > 0) {
    segments.push({
      kind: 'spacer',
      position: 'top',
      startIndex: 0,
      endIndex: firstStart - 1,
      heightPx: topSpacerPx,
    })
  }

  for (let r = 0; r < ranges.length; r += 1) {
    const [segStart, segEnd] = ranges[r]
    segments.push({ kind: 'pages', startIndex: segStart, endIndex: segEnd })
    for (let idx = segStart; idx <= segEnd; idx += 1) {
      if (slots[idx].height > 0) renderedIndices.push(idx)
    }
    if (r + 1 < ranges.length) {
      const nextStart = ranges[r + 1][0]
      const midHeight = Math.max(0, slots[nextStart].top - slots[segEnd].bottom)
      if (midHeight > 0) {
        segments.push({
          kind: 'spacer',
          position: 'middle',
          startIndex: segEnd + 1,
          endIndex: nextStart - 1,
          heightPx: midHeight,
        })
      }
    }
  }

  if (lastEnd < n - 1 && bottomSpacerPx > 0) {
    segments.push({
      kind: 'spacer',
      position: 'bottom',
      startIndex: lastEnd + 1,
      endIndex: n - 1,
      heightPx: bottomSpacerPx,
    })
  }

  return {
    visStart,
    visEnd,
    renderStart: effRenderStart,
    renderEnd: effRenderEnd,
    curPage,
    topSpacerPx,
    bottomSpacerPx,
    renderedIndices,
    segments,
  }
}

/**
 * O(N) 按列预计算多页网格各行几何坐标（每行高度取该行最大页高）与总高度。
 */
export function computeMultiPageRowLayout(
  heights: readonly number[],
  cols: number,
  rowGapPx: number,
  padTopPx = 0,
): MultiPageRowLayout {
  const safeCols = Math.max(1, Math.floor(Number.isFinite(cols) && cols > 0 ? cols : 1))
  const safeGap = sanitizeNonNeg(rowGapPx)
  const safePadTop = sanitizeNonNeg(padTopPx)
  const n = heights.length
  if (n === 0) {
    return {
      rows: [],
      cols: safeCols,
      rowGapPx: safeGap,
      padTopPx: safePadTop,
      pageCount: 0,
      totalHeight: 0,
    }
  }
  const rowCount = Math.ceil(n / safeCols)
  const rows = new Array<MultiPageVirtualRow>(rowCount)
  let cursor = safePadTop
  let hasVisibleRow = false
  for (let r = 0; r < rowCount; r += 1) {
    const startIndex = r * safeCols
    const endIndex = Math.min(n - 1, startIndex + safeCols - 1)
    let maxH = 0
    for (let i = startIndex; i <= endIndex; i += 1) {
      const h = sanitizeNonNeg(heights[i])
      if (h > maxH) maxH = h
    }
    if (maxH === 0) {
      rows[r] = { rowIndex: r, startIndex, endIndex, top: cursor, height: 0, bottom: cursor }
      continue
    }
    const top = hasVisibleRow ? cursor + safeGap : cursor
    const bottom = top + maxH
    rows[r] = { rowIndex: r, startIndex, endIndex, top, height: maxH, bottom }
    cursor = bottom
    hasVisibleRow = true
  }
  return {
    rows,
    cols: safeCols,
    rowGapPx: safeGap,
    padTopPx: safePadTop,
    pageCount: n,
    totalHeight: cursor,
  }
}

/**
 * O(log R) 二分查找多页网格可视行区间、焦点页与精确上下占位高度。
 */
export function findMultiPageRowWindow(
  rowLayout: MultiPageRowLayout,
  scrollTop: number,
  viewportHeight: number,
  overscanRows: number,
  pinnedIndices?: ReadonlySet<number>,
): MultiPageRowWindow {
  const { rows, cols, padTopPx, pageCount, totalHeight } = rowLayout
  const rowCount = rows.length
  if (rowCount === 0 || pageCount === 0) {
    return {
      visStartRow: 0,
      visEndRow: -1,
      renderStartRow: 0,
      renderEndRow: -1,
      renderStart: 0,
      renderEnd: -1,
      curPage: 1,
      topSpacerPx: 0,
      bottomSpacerPx: 0,
      renderedIndices: [],
      segments: [],
    }
  }
  const safeScrollTop = sanitizeNonNeg(scrollTop)
  const safeViewportH = sanitizeNonNeg(viewportHeight)
  const safeOverscan = Math.max(0, Math.floor(Number.isFinite(overscanRows) ? overscanRows : 0))
  const viewBottom = safeScrollTop + safeViewportH

  const rawStartRow = lowerBoundBottom(rows, safeScrollTop)
  const visStartRow = Math.min(rowCount - 1, Math.max(0, rawStartRow))
  const rawEndRow = upperBoundTop(rows, viewBottom)
  const visEndRow = Math.min(rowCount - 1, Math.max(visStartRow, rawEndRow))

  const focusY = safeScrollTop + safeViewportH * 0.35
  const focusRow = findFocusIndex(rows, focusY)
  const curPage = rows[focusRow].startIndex + 1

  const renderStartRow = Math.max(0, visStartRow - safeOverscan)
  const renderEndRow = Math.min(rowCount - 1, visEndRow + safeOverscan)

  let pinnedRows: Set<number> | undefined
  if (pinnedIndices != null && pinnedIndices.size > 0) {
    pinnedRows = new Set<number>()
    for (const rawIdx of pinnedIndices) {
      const idx = Math.floor(rawIdx)
      if (!Number.isFinite(idx) || idx < 0 || idx >= pageCount) continue
      pinnedRows.add(Math.floor(idx / cols))
    }
  }

  const rawRowRanges = mergeRangesWithPinned(renderStartRow, renderEndRow, rowCount - 1, pinnedRows)
  const rowRanges = normalizeVisibleRanges(rawRowRanges, rows)
  if (rowRanges.length === 0) {
    return {
      visStartRow,
      visEndRow,
      renderStartRow: 0,
      renderEndRow: -1,
      renderStart: 0,
      renderEnd: -1,
      curPage,
      topSpacerPx: 0,
      bottomSpacerPx: 0,
      renderedIndices: [],
      segments: [],
    }
  }
  let effStartRow = renderStartRow
  let effEndRow = renderEndRow
  while (effStartRow <= effEndRow && rows[effStartRow].height <= 0) effStartRow += 1
  while (effEndRow >= effStartRow && rows[effEndRow].height <= 0) effEndRow -= 1
  if (effStartRow > effEndRow) {
    effStartRow = rowRanges[0][0]
    effEndRow = rowRanges[0][1]
  }
  const segments: MultiPageRowSegment[] = []
  const renderedIndices: number[] = []

  const firstRow = rowRanges[0][0]
  const lastRow = rowRanges[rowRanges.length - 1][1]
  const topSpacerPx = firstRow > 0 ? Math.max(0, rows[firstRow].top - padTopPx) : 0
  const bottomSpacerPx = lastRow < rowCount - 1 ? Math.max(0, totalHeight - rows[lastRow].bottom) : 0

  if (firstRow > 0 && topSpacerPx > 0) {
    segments.push({
      kind: 'spacer',
      position: 'top',
      startRow: 0,
      endRow: firstRow - 1,
      heightPx: topSpacerPx,
    })
  }

  for (let r = 0; r < rowRanges.length; r += 1) {
    const [segStartRow, segEndRow] = rowRanges[r]
    const segStartIdx = rows[segStartRow].startIndex
    const segEndIdx = rows[segEndRow].endIndex
    segments.push({
      kind: 'rows',
      startRow: segStartRow,
      endRow: segEndRow,
      startIndex: segStartIdx,
      endIndex: segEndIdx,
    })
    for (let rr = segStartRow; rr <= segEndRow; rr += 1) {
      if (rows[rr].height <= 0) continue
      for (let idx = rows[rr].startIndex; idx <= rows[rr].endIndex; idx += 1) renderedIndices.push(idx)
    }
    if (r + 1 < rowRanges.length) {
      const nextStartRow = rowRanges[r + 1][0]
      const midHeight = Math.max(0, rows[nextStartRow].top - rows[segEndRow].bottom)
      if (midHeight > 0) {
        segments.push({
          kind: 'spacer',
          position: 'middle',
          startRow: segEndRow + 1,
          endRow: nextStartRow - 1,
          heightPx: midHeight,
        })
      }
    }
  }

  if (lastRow < rowCount - 1 && bottomSpacerPx > 0) {
    segments.push({
      kind: 'spacer',
      position: 'bottom',
      startRow: lastRow + 1,
      endRow: rowCount - 1,
      heightPx: bottomSpacerPx,
    })
  }

  return {
    visStartRow,
    visEndRow,
    renderStartRow: effStartRow,
    renderEndRow: effEndRow,
    renderStart: rows[effStartRow].startIndex,
    renderEnd: rows[effEndRow].endIndex,
    curPage,
    topSpacerPx,
    bottomSpacerPx,
    renderedIndices,
    segments,
  }
}

/**
 * 计算带 Flex/Grid 容器 gap 补偿的虚拟滚动占位节点样式：
 *  - top spacer 后接渲染项（自带 1 倍 gap），故净高扣除 1 倍 gap；
 *  - middle spacer 前后均接渲染项（自带 2 倍 gap），故净高扣除 2 倍 gap；
 *  - bottom spacer 前接渲染项（自带 1 倍 gap），故净高扣除 1 倍 gap；
 *  - multi 网格模式下强制 `gridColumn: '1 / -1'` 与 `flexBasis: '100%'` 占满整行轨道，避免错列。
 */
export function resolveVirtualSpacerStyle(
  heightPx: number,
  gapPx: number,
  position: 'top' | 'middle' | 'bottom',
  multiGrid: boolean,
): VirtualSpacerStyle {
  const safeH = sanitizeNonNeg(heightPx)
  const safeGap = sanitizeNonNeg(gapPx)
  const gapAllowance = position === 'middle' ? safeGap * 2 : safeGap
  const style: VirtualSpacerStyle = {
    width: '100%',
    height: String(Math.max(0, safeH - gapAllowance)) + 'px',
    flexShrink: 0,
    pointerEvents: 'none',
  }
  if (safeH < gapAllowance) {
    const deficit = gapAllowance - safeH
    if (position === 'bottom') style.marginTop = String(-deficit) + 'px'
    else style.marginBottom = String(-deficit) + 'px'
  }
  if (multiGrid) {
    style.flexBasis = '100%'
    style.gridColumn = '1 / -1'
  }
  return style
}

/**
 * 单趟 O(N) 过滤全部可见目录项（利用先序记忆化缓存 + 环保护，彻底替代渲染期逐条爬祖先链）。
 */
export function filterVisibleTocItems<T extends { id: string }>(
  items: readonly T[],
  collapsedIds: ReadonlySet<string>,
  parentIdOf: (id: string) => string | undefined,
): T[] {
  if (items.length === 0) return []
  if (collapsedIds.size === 0) return items.slice()

  const hiddenCache = new Map<string, boolean>()
  const visible: T[] = []

  const resolveHidden = (id: string): boolean => {
    const cached = hiddenCache.get(id)
    if (cached !== undefined) return cached
    const parent = parentIdOf(id)
    if (parent == null) {
      hiddenCache.set(id, false)
      return false
    }
    if (collapsedIds.has(parent)) {
      hiddenCache.set(id, true)
      return true
    }
    const parentCached = hiddenCache.get(parent)
    if (parentCached !== undefined) {
      hiddenCache.set(id, parentCached)
      return parentCached
    }
    const chain: string[] = [id]
    const visiting = new Set<string>([id])
    let cur: string | undefined = parent
    let hidden = false
    while (cur != null) {
      if (visiting.has(cur)) {
        hidden = false
        break
      }
      if (collapsedIds.has(cur)) {
        hidden = true
        break
      }
      const curCached = hiddenCache.get(cur)
      if (curCached !== undefined) {
        hidden = curCached
        break
      }
      visiting.add(cur)
      chain.push(cur)
      cur = parentIdOf(cur)
    }
    for (let k = 0; k < chain.length; k += 1) {
      hiddenCache.set(chain[k], hidden)
    }
    return hidden
  }

  for (let i = 0; i < items.length; i += 1) {
    const it = items[i]
    if (!resolveHidden(it.id)) visible.push(it)
  }
  return visible
}

/**
 * O(1) 固定行高虚拟窗口计算（供左侧大纲目录虚拟滚动使用）。
 */
export function computeFixedRowWindow(
  totalCount: number,
  rowHeightPx: number,
  scrollTop: number,
  viewportHeight: number,
  overscanRows = 15,
): FixedRowWindow {
  const safeCount = Math.max(0, Math.floor(Number.isFinite(totalCount) ? totalCount : 0))
  const safeRowH = sanitizeNonNeg(rowHeightPx, 1)
  const totalHeightPx = safeCount * safeRowH
  if (safeCount === 0) {
    return { start: 0, end: -1, topSpacerPx: 0, bottomSpacerPx: 0, totalHeightPx: 0 }
  }
  const safeScrollTop = sanitizeNonNeg(scrollTop)
  const safeViewportH = sanitizeNonNeg(viewportHeight)
  const safeOverscan = Math.max(0, Math.floor(Number.isFinite(overscanRows) ? overscanRows : 0))

  const visStart = Math.min(safeCount - 1, Math.floor(safeScrollTop / safeRowH))
  const visEnd = Math.min(
    safeCount - 1,
    Math.max(visStart, Math.floor((safeScrollTop + safeViewportH) / safeRowH)),
  )
  const start = Math.max(0, visStart - safeOverscan)
  const end = Math.min(safeCount - 1, visEnd + safeOverscan)
  const topSpacerPx = start * safeRowH
  const bottomSpacerPx = (safeCount - 1 - end) * safeRowH
  return { start, end, topSpacerPx, bottomSpacerPx, totalHeightPx }
}

export interface ShouldProjectNodeInPreviewOpts {
  nodeId: string
  /** 是否存在已改动内容的活跃草稿（`draft.md !== preloadedMd`）；优先于 `hasDraft` */
  hasModifiedDraft?: boolean
  /** 兼容旧字段：未显式传入 `hasModifiedDraft` 时，结合可选 `baselineMd` 判断草稿是否改动 */
  hasDraft?: boolean
  /** 服务端预加载或草稿基线 Markdown（传入时仅当 `rawMd !== baselineMd` 才视作有改动） */
  baselineMd?: string | null | undefined
  rawMd: string | null | undefined
  /** 兼容保留字段：切换浏览/编辑态已解耦，不再触发全册重投 */
  viewMode?: 'browse' | 'edit'
  /** 兼容保留字段：滚动窗口节点集合已解耦，不再触发全册重投 */
  activeNodeIds?: ReadonlySet<string> | null
}

/**
 * 轻量判断节点源码是否包含尚未生成的 AI 段落占位标记：
 *  - 单行 `{{ai: ...}}`；
 *  - 空白体 `<!-- ai-block: ... --> ... <!-- /ai-block -->`。
 */
export function hasUnfilledAiParagraphMarker(md: string | null | undefined): boolean {
  if (md == null || md === '') return false
  if (md.includes('{{') && /\{\{\s*ai\s*[:：][\s\S]+?\}\}/i.test(md)) return true
  if (
    (md.includes('ai-block') || md.includes('AI-BLOCK') || md.includes('Ai-Block'))
    && /<!--\s*ai-block:(?:(?!-->)[\s\S])*-->\s*<!--\s*\/ai-block\s*-->/i.test(md)
  ) {
    return true
  }
  return false
}

/**
 * 判断合稿全文预览中某个节点是否需要执行前端 `projectNodeMdToPreviewBlocks` 重投射：
 *  1. 存在内容已改动的活跃草稿（`hasModifiedDraft === true`，或 `hasDraft === true` 且与基线不同）；
 *  2. 源码包含未生成 AI 段落标记（需前端渲染 `aiPlaceholder` 卡片）。
 * 切换 `browse ↔ edit` 与编辑态滚动翻页不再触发全册重投（单页视口内由只读映射层按需就地标注 `data-block-idx`）。
 */
export function shouldProjectNodeInPreview(opts: ShouldProjectNodeInPreviewOpts): boolean {
  if (opts.nodeId === '') return false
  const modifiedDraft = opts.hasModifiedDraft != null
    ? opts.hasModifiedDraft
    : (opts.hasDraft === true && (opts.baselineMd === undefined || opts.rawMd !== opts.baselineMd))
  if (modifiedDraft) return true
  if (hasUnfilledAiParagraphMarker(opts.rawMd)) return true
  return false
}

/**
 * 从当前虚拟窗口渲染页集合提取去重排序的 `sourceNodeId` 列表（含附加活跃节点 ID）。
 */
export function collectPreviewWindowNodeIds(
  pages: readonly { kind: string; items?: readonly { sourceNodeId?: string }[] }[],
  renderedIndices: readonly number[],
  extraIds?: readonly (string | null | undefined)[],
): string[] {
  const set = new Set<string>()
  for (let k = 0; k < renderedIndices.length; k += 1) {
    const pg = pages[renderedIndices[k]]
    if (pg == null || pg.kind !== 'body' || pg.items == null) continue
    for (let j = 0; j < pg.items.length; j += 1) {
      const nid = pg.items[j].sourceNodeId
      if (nid != null && nid !== '') set.add(nid)
    }
  }
  if (extraIds != null) {
    for (let k = 0; k < extraIds.length; k += 1) {
      const id = extraIds[k]
      if (id != null && id !== '') set.add(id)
    }
  }
  return Array.from(set).sort()
}

export interface PreviewViewportAnchor {
  pageNum: number
  offsetRatioInPage: number
  nodeId?: string
  blockIdx?: number | null
  pulseAnchor?: boolean
}

export interface CaptureViewportPageAnchorInput {
  mode: 'single' | 'multi'
  singleLayout?: SinglePageVirtualLayout
  multiLayout?: MultiPageRowLayout
  scrollTop: number
  viewportHeight: number
  /** 光标/选区/当前聚焦页优先（1-based） */
  preferredPageNum?: number | null
  nodeId?: string
  blockIdx?: number | null
  pulseAnchor?: boolean
}

export interface ComputeAnchoredScrollTopInput {
  mode: 'single' | 'multi'
  singleLayout?: SinglePageVirtualLayout
  multiLayout?: MultiPageRowLayout
  anchor: PreviewViewportAnchor
  /** 可选重排校准页码（1-based） */
  resolvedPageNum?: number | null
  viewportHeight: number
}

export interface AnchoredScrollResult {
  targetScrollTop: number
  targetPageNum: number
}

export interface ExitScrollAnchor {
  pageNum: number
  nodeId: string
  blockIdx: number | null
  /** 元素顶边相对画布容器顶边的偏移（r.top - cRect.top），不受顶部工具条显隐影响 */
  relTopInCanvas: number
  scrollTop: number
  hadInlineHost: boolean
  /** 切回浏览态前若存在光标/单块聚焦或选区，还原后触发 1.2s 脉冲高亮 */
  pulseAnchor?: boolean
}

export interface ExitAnchorCandidate {
  pageNum: number | null
  nodeId: string
  blockIdx: number | null
  relTopInCanvas: number
}

export interface SelectExitAnchorOptions {
  /** 参考单页高度（用于防猛跳护栏），默认 1123px */
  maxPageHeightPx?: number
  /** 允许的异常跳变倍页数上限，默认 1.5 倍页高 */
  maxJumpPages?: number
}

export interface ExitAnchorSelectionResult {
  /** 选中的候选下标（-1 表示无合适匹配） */
  candidateIndex: number
  /** 建议施加到 scrollTop 的修正量（px）；未展开内联编辑或触发防猛跳护栏时为 0 */
  delta: number
  /** 是否因防猛跳护栏拒绝了 DOM 拉扯 */
  clampedByGuard: boolean
}

function clampOffsetRatio(ratio: number): number {
  if (!Number.isFinite(ratio)) return 0
  if (ratio <= 0) return 0
  if (ratio >= 0.95) return 0.95
  return ratio
}

/**
 * 捕获当前视口的纯数学页级锚点（覆盖单页/多页模式，优先锁定视口内可见的 `preferredPageNum`）。
 * 使用画布顶部基准线 `topAnchorY = scrollTop + padTopPx` 与页/行坐标换算，确保跨模式与跨缩放双向可逆守恒。
 */
export function captureViewportPageAnchor(input: CaptureViewportPageAnchorInput): PreviewViewportAnchor {
  const safeScrollTop = sanitizeNonNeg(input.scrollTop)
  const safeViewportH = sanitizeNonNeg(input.viewportHeight)
  const viewBottom = safeScrollTop + safeViewportH
  const extra: Partial<PreviewViewportAnchor> = {}
  if (input.nodeId != null && input.nodeId !== '') extra.nodeId = input.nodeId
  if (input.blockIdx !== undefined) extra.blockIdx = input.blockIdx
  if (input.pulseAnchor != null) extra.pulseAnchor = input.pulseAnchor

  if (input.mode === 'multi') {
    const rowLayout = input.multiLayout
    if (rowLayout == null || rowLayout.pageCount === 0 || rowLayout.rows.length === 0) {
      return { pageNum: 1, offsetRatioInPage: 0, ...extra }
    }
    const { rows, cols, padTopPx, pageCount } = rowLayout
    const topAnchorY = safeScrollTop + padTopPx

    if (input.preferredPageNum != null && Number.isFinite(input.preferredPageNum)) {
      const pref = Math.floor(input.preferredPageNum)
      if (pref >= 1 && pref <= pageCount) {
        const prefRowIdx = Math.min(rows.length - 1, Math.floor((pref - 1) / cols))
        const prefRow = rows[prefRowIdx]
        const isPrefVisible = safeViewportH <= 0 || (prefRow.bottom > safeScrollTop && prefRow.top < viewBottom)
        if (isPrefVisible) {
          const ratio = prefRow.height > 0 ? clampOffsetRatio((topAnchorY - prefRow.top) / prefRow.height) : 0
          return { pageNum: pref, offsetRatioInPage: ratio, ...extra }
        }
      }
    }

    const rawRowIdx = lowerBoundBottom(rows, topAnchorY)
    const rowIdx = Math.min(rows.length - 1, Math.max(0, rawRowIdx))
    const row = rows[rowIdx]
    const ratio = row.height > 0 ? clampOffsetRatio((topAnchorY - row.top) / row.height) : 0
    return {
      pageNum: row.startIndex + 1,
      offsetRatioInPage: ratio,
      ...extra,
    }
  }

  const singleLayout = input.singleLayout
  if (singleLayout == null || singleLayout.slots.length === 0) {
    return { pageNum: 1, offsetRatioInPage: 0, ...extra }
  }
  const { slots, padTopPx } = singleLayout
  const pageCount = slots.length
  const topAnchorY = safeScrollTop + padTopPx

  if (input.preferredPageNum != null && Number.isFinite(input.preferredPageNum)) {
    const pref = Math.floor(input.preferredPageNum)
    if (pref >= 1 && pref <= pageCount) {
      const prefSlot = slots[pref - 1]
      const isPrefVisible = safeViewportH <= 0 || (prefSlot.bottom > safeScrollTop && prefSlot.top < viewBottom)
      if (isPrefVisible) {
        const ratio = prefSlot.height > 0 ? clampOffsetRatio((topAnchorY - prefSlot.top) / prefSlot.height) : 0
        return { pageNum: pref, offsetRatioInPage: ratio, ...extra }
      }
    }
  }

  const rawIdx = lowerBoundBottom(slots, topAnchorY)
  const idx = Math.min(pageCount - 1, Math.max(0, rawIdx))
  const slot = slots[idx]
  const ratio = slot.height > 0 ? clampOffsetRatio((topAnchorY - slot.top) / slot.height) : 0
  return {
    pageNum: idx + 1,
    offsetRatioInPage: ratio,
    ...extra,
  }
}

/**
 * 根据目标布局与已捕获的页级锚点，计算精确且边界安全的 `targetScrollTop` 与 `targetPageNum`。
 * 始终钳制在 `[0, Math.max(0, totalHeight - viewportHeight)]`。
 */
export function computeAnchoredScrollTop(input: ComputeAnchoredScrollTopInput): AnchoredScrollResult {
  const safeViewportH = sanitizeNonNeg(input.viewportHeight)
  const ratio = clampOffsetRatio(input.anchor.offsetRatioInPage)
  const rawPage = input.resolvedPageNum != null && Number.isFinite(input.resolvedPageNum) && input.resolvedPageNum >= 1
    ? Math.floor(input.resolvedPageNum)
    : Math.floor(input.anchor.pageNum)

  if (input.mode === 'multi') {
    const rowLayout = input.multiLayout
    if (rowLayout == null || rowLayout.pageCount === 0 || rowLayout.rows.length === 0) {
      return { targetScrollTop: 0, targetPageNum: 1 }
    }
    const targetPageNum = Math.max(1, Math.min(rowLayout.pageCount, Number.isFinite(rawPage) ? rawPage : 1))
    const rowIdx = Math.max(0, Math.min(rowLayout.rows.length - 1, Math.floor((targetPageNum - 1) / rowLayout.cols)))
    const row = rowLayout.rows[rowIdx]
    const rawScroll = row.top - rowLayout.padTopPx + ratio * row.height
    const maxScroll = Math.max(0, rowLayout.totalHeight - safeViewportH)
    const targetScrollTop = Math.max(0, Math.min(maxScroll, rawScroll))
    return { targetScrollTop, targetPageNum }
  }

  const singleLayout = input.singleLayout
  if (singleLayout == null || singleLayout.slots.length === 0) {
    return { targetScrollTop: 0, targetPageNum: 1 }
  }
  const targetPageNum = Math.max(1, Math.min(singleLayout.slots.length, Number.isFinite(rawPage) ? rawPage : 1))
  const slot = singleLayout.slots[targetPageNum - 1]
  const rawScroll = slot.top - singleLayout.padTopPx + ratio * slot.height
  const maxScroll = Math.max(0, singleLayout.totalHeight - safeViewportH)
  const targetScrollTop = Math.max(0, Math.min(maxScroll, rawScroll))
  return { targetScrollTop, targetPageNum }
}

/**
 * 退出编辑态锚点目标选择器与防猛跳护栏（纯函数）：
 *  1. 严禁裸抓全画布首个 `[data-node-id]`，按 `同页+同块` > `同页+同节最近位置` > `近邻页+同块` > `近邻页+同节最近位置` 精确匹配；
 *  2. 若切换前未展开任何内联编辑器（`!anchor.hadInlineHost`），不做任何 DOM `delta` 拉扯（`delta = 0`）；
 *  3. 若计算出的 `Math.abs(delta)` 异常超过单页高度的 1.5 倍且页号未发生明显重排漂移，拒绝错位拉扯并触发护栏。
 */
export function selectBestExitAnchorCandidate(
  anchor: ExitScrollAnchor,
  candidates: readonly ExitAnchorCandidate[],
  opts?: SelectExitAnchorOptions,
): ExitAnchorSelectionResult {
  if (anchor.nodeId === '' || candidates.length === 0) {
    return { candidateIndex: -1, delta: 0, clampedByGuard: false }
  }

  const pickClosestRel = (indices: readonly number[]): number => {
    let bestIdx = -1
    let bestDist = Number.POSITIVE_INFINITY
    for (let i = 0; i < indices.length; i += 1) {
      const idx = indices[i]
      const dist = Math.abs(candidates[idx].relTopInCanvas - anchor.relTopInCanvas)
      if (dist < bestDist) {
        bestDist = dist
        bestIdx = idx
      }
    }
    return bestIdx
  }

  const samePageSameBlock: number[] = []
  const samePageSameNode: number[] = []
  const nearPageSameBlock: number[] = []
  const nearPageSameNode: number[] = []

  const hasAnchorPage = Number.isFinite(anchor.pageNum) && anchor.pageNum > 0
  const hasAnchorBlock = anchor.blockIdx != null && Number.isFinite(anchor.blockIdx)

  for (let i = 0; i < candidates.length; i += 1) {
    const c = candidates[i]
    if (c.nodeId !== anchor.nodeId) continue
    const cHasPage = c.pageNum != null && Number.isFinite(c.pageNum) && c.pageNum > 0
    const pageDiff = hasAnchorPage && cHasPage ? Math.abs(c.pageNum! - anchor.pageNum) : 0
    const isSamePage = hasAnchorPage && cHasPage && pageDiff === 0
    const isNearPage = !hasAnchorPage || !cHasPage || pageDiff <= 2
    const isSameBlock = hasAnchorBlock && c.blockIdx != null && c.blockIdx === anchor.blockIdx

    if (isSamePage) {
      if (isSameBlock) samePageSameBlock.push(i)
      samePageSameNode.push(i)
    } else if (isNearPage) {
      if (isSameBlock) nearPageSameBlock.push(i)
      nearPageSameNode.push(i)
    }
  }

  let bestIdx = -1
  if (samePageSameBlock.length > 0) {
    bestIdx = pickClosestRel(samePageSameBlock)
  } else if (samePageSameNode.length > 0) {
    bestIdx = pickClosestRel(samePageSameNode)
  } else if (nearPageSameBlock.length > 0) {
    bestIdx = pickClosestRel(nearPageSameBlock)
  } else if (nearPageSameNode.length > 0) {
    bestIdx = pickClosestRel(nearPageSameNode)
  }

  if (bestIdx < 0) {
    return { candidateIndex: -1, delta: 0, clampedByGuard: false }
  }

  if (!anchor.hadInlineHost) {
    return { candidateIndex: bestIdx, delta: 0, clampedByGuard: false }
  }

  const chosen = candidates[bestIdx]
  const rawDelta = chosen.relTopInCanvas - anchor.relTopInCanvas
  if (Math.abs(rawDelta) <= 1) {
    return { candidateIndex: bestIdx, delta: 0, clampedByGuard: false }
  }

  const maxPageH = sanitizeNonNeg(opts?.maxPageHeightPx, 1123)
  const maxJumpPages = sanitizeNonNeg(opts?.maxJumpPages, 1.5)
  const maxSafeDelta = Math.max(120, maxPageH * maxJumpPages)
  const chosenPageDiff = hasAnchorPage && chosen.pageNum != null && chosen.pageNum > 0
    ? Math.abs(chosen.pageNum - anchor.pageNum)
    : 0
  if (Math.abs(rawDelta) > maxSafeDelta && chosenPageDiff <= 1) {
    return { candidateIndex: bestIdx, delta: 0, clampedByGuard: true }
  }

  return { candidateIndex: bestIdx, delta: rawDelta, clampedByGuard: false }
}
