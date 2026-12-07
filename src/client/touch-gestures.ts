/**
 * 触控交互纯函数工具（零 React/DOM 依赖，供 table-editor.ts、assemblepreview.ts 与 Node 单测共用）：
 *  - 表格「连选多格」起点/终点矩形选区计算与边界夹紧；
 *  - 合稿全文预览双指捏合缩放比例计算（[0.35, 2.0] 夹紧）与双指中心稳定滚动偏移计算。
 */

export interface CellCoord {
  r: number
  c: number
}

export interface CellRectRange {
  minR: number
  maxR: number
  minC: number
  maxC: number
}

export interface RangeSelectTapResult {
  anchor: CellCoord
  extent: CellCoord
  /** true = 刚设定起点，等待点击终点格；false = 已完成起止两格圈选 */
  awaitingEnd: boolean
  rect: CellRectRange
}

function clampCellCoord(coord: CellCoord, totalRows: number, totalCols: number): CellCoord {
  const maxRow = Math.max(0, Math.floor(Number.isFinite(totalRows) ? totalRows : 1) - 1)
  const maxCol = Math.max(0, Math.floor(Number.isFinite(totalCols) ? totalCols : 1) - 1)
  const r = Number.isFinite(coord.r) ? Math.floor(coord.r) : 0
  const c = Number.isFinite(coord.c) ? Math.floor(coord.c) : 0
  return {
    r: Math.max(0, Math.min(maxRow, r)),
    c: Math.max(0, Math.min(maxCol, c)),
  }
}

/** 根据起点与终点单元格计算合法矩形选区（自动处理反向选择与越界夹紧） */
export function computeCellRectRange(
  start: CellCoord,
  end: CellCoord,
  totalRows: number,
  totalCols: number,
): CellRectRange {
  const a = clampCellCoord(start, totalRows, totalCols)
  const b = clampCellCoord(end, totalRows, totalCols)
  return {
    minR: Math.min(a.r, b.r),
    maxR: Math.max(a.r, b.r),
    minC: Math.min(a.c, b.c),
    maxC: Math.max(a.c, b.c),
  }
}

/**
 * 表格「连选多格」点击步进状态机：
 *  - awaitingEnd=false：将点击格设为新选区起点，进入等待终点态；
 *  - awaitingEnd=true：以原起点与当前点击格构成完整矩形选区，结束等待态（可直接合并/批设样式）。
 */
export function stepRangeSelection(
  currentAnchor: CellCoord,
  awaitingEnd: boolean,
  tapped: CellCoord,
  totalRows: number,
  totalCols: number,
): RangeSelectTapResult {
  const safeTap = clampCellCoord(tapped, totalRows, totalCols)
  if (!awaitingEnd) {
    return {
      anchor: safeTap,
      extent: safeTap,
      awaitingEnd: true,
      rect: { minR: safeTap.r, maxR: safeTap.r, minC: safeTap.c, maxC: safeTap.c },
    }
  }
  const safeAnchor = clampCellCoord(currentAnchor, totalRows, totalCols)
  return {
    anchor: safeAnchor,
    extent: safeTap,
    awaitingEnd: false,
    rect: computeCellRectRange(safeAnchor, safeTap, totalRows, totalCols),
  }
}

export const PREVIEW_ZOOM_MIN = 0.35
export const PREVIEW_ZOOM_MAX = 2.0

/** 将预览缩放比例安全夹紧在 [0.35, 2.0] 并保留两位小数 */
export function clampPreviewZoom(
  zoom: number,
  min = PREVIEW_ZOOM_MIN,
  max = PREVIEW_ZOOM_MAX,
): number {
  const safeMin = Number.isFinite(min) && min > 0 ? min : PREVIEW_ZOOM_MIN
  const safeMax = Number.isFinite(max) && max >= safeMin ? max : PREVIEW_ZOOM_MAX
  if (!Number.isFinite(zoom) || zoom <= 0) return 1
  return Math.max(safeMin, Math.min(safeMax, Math.round(zoom * 100) / 100))
}

/** 计算两触点的欧氏间距与屏幕中点坐标 */
export function touchPairMetrics(
  t0: { clientX: number; clientY: number },
  t1: { clientX: number; clientY: number },
): { dist: number; midX: number; midY: number } {
  const dx = t1.clientX - t0.clientX
  const dy = t1.clientY - t0.clientY
  return {
    dist: Math.hypot(dx, dy),
    midX: (t0.clientX + t1.clientX) / 2,
    midY: (t0.clientY + t1.clientY) / 2,
  }
}

export interface PinchZoomInput {
  startDist: number
  currentDist: number
  startZoom: number
  startScrollLeft: number
  startScrollTop: number
  startMidX: number
  startMidY: number
  currentMidX: number
  currentMidY: number
  containerLeft: number
  containerTop: number
  minZoom?: number
  maxZoom?: number
}

export interface PinchZoomOutput {
  zoom: number
  scrollLeft: number
  scrollTop: number
}

/**
 * 计算合稿预览双指捏合后的目标缩放比例与保持双指中心稳定的滚动位置。
 */
export function calcPinchZoomState(input: PinchZoomInput): PinchZoomOutput {
  const minZoom = input.minZoom ?? PREVIEW_ZOOM_MIN
  const maxZoom = input.maxZoom ?? PREVIEW_ZOOM_MAX
  const baseZoom = clampPreviewZoom(input.startZoom, minZoom, maxZoom)
  const fallbackLeft = Math.max(0, Math.round(Number.isFinite(input.startScrollLeft) ? input.startScrollLeft : 0))
  const fallbackTop = Math.max(0, Math.round(Number.isFinite(input.startScrollTop) ? input.startScrollTop : 0))

  if (!Number.isFinite(input.startDist) || input.startDist <= 0 || !Number.isFinite(input.currentDist) || input.currentDist <= 0) {
    return { zoom: baseZoom, scrollLeft: fallbackLeft, scrollTop: fallbackTop }
  }

  const nextZoom = clampPreviewZoom(baseZoom * (input.currentDist / input.startDist), minZoom, maxZoom)
  const ratio = nextZoom / baseZoom
  const relStartX = input.startMidX - input.containerLeft
  const relStartY = input.startMidY - input.containerTop
  const relCurX = input.currentMidX - input.containerLeft
  const relCurY = input.currentMidY - input.containerTop
  const contentX = fallbackLeft + relStartX
  const contentY = fallbackTop + relStartY

  return {
    zoom: nextZoom,
    scrollLeft: Math.max(0, Math.round(contentX * ratio - relCurX)),
    scrollTop: Math.max(0, Math.round(contentY * ratio - relCurY)),
  }
}
