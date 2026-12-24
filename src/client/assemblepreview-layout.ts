/**
 * 合稿全文预览「多页」轨道网格纯几何计算模块（零 DOM/React 依赖，供预览宿主与 Node 24 原生单测直接导入）。
 */

export const MULTI_PAGE_GAP_PX = 18
export const CANVAS_HORIZONTAL_PADDING_PX = 48

export interface MultiPageTrackMetrics {
  /** 当前画布宽度下每行标准列数（无测量值兜底为 2） */
  cols: number
  /** 多页网格外层轨道宽度（px）；无测量值兜底为 0，由 CSS justify-content: center 居中 */
  trackW: number
  /** 文档基准纸张缩放后单页宽度（px） */
  baseSlotW: number
}

export interface MultiPageTrackStyle {
  width: string
  maxWidth: string
  margin: string
  justifyContent: 'flex-start'
}

/**
 * 计算多页模式下的标准列数与整体居中轨道宽度：
 *  - `canvasAvailW > 0` 时按基准纸张缩放宽 + 18px 间距计算每行列数，并据此锁定轨道宽度；
 *  - 若文档混排横向页 / A3 页导致单页最大槽宽超过标准轨道宽度，则扩展轨道宽至 `maxPageSlotW`；
 *  - `canvasAvailW <= 0`（尚未完成首帧测量）时返回 `cols: 2, trackW: 0`，保持 CSS `justify-content: center` 兜底。
 */
export function computeMultiPageTrackMetrics(opts: {
  canvasAvailW: number
  basePageW: number
  zoom: number
  maxPageSlotW?: number
  gapPx?: number
}): MultiPageTrackMetrics {
  const gap = opts.gapPx ?? MULTI_PAGE_GAP_PX
  const safeBasePageW = Number.isFinite(opts.basePageW) && opts.basePageW > 0 ? opts.basePageW : 794
  const safeZoom = Number.isFinite(opts.zoom) && opts.zoom > 0 ? opts.zoom : 1
  const baseSlotW = Math.round(safeBasePageW * safeZoom)
  const availW = Number.isFinite(opts.canvasAvailW) ? opts.canvasAvailW : 0
  if (availW <= 0) {
    return { cols: 2, trackW: 0, baseSlotW }
  }
  const cols = Math.max(1, Math.floor((availW + gap) / Math.max(80, baseSlotW + gap)))
  let trackW = cols * baseSlotW + Math.max(0, cols - 1) * gap
  const maxSlotW = opts.maxPageSlotW != null && Number.isFinite(opts.maxPageSlotW) ? Math.round(opts.maxPageSlotW) : 0
  if (maxSlotW > trackW) trackW = maxSlotW
  return { cols, trackW, baseSlotW }
}

/**
 * 生成 `.sw-ap-pages.mode-multi` 轨道容器内联样式：
 *  - 仅在已测得有效轨道宽度且 `cols >= 2` 时启用「轨道整体居中 + 行内左对齐」；
 *  - 窄视口（1 列）或未测量兜底态返回 `undefined`，沿用 CSS `justify-content: center`。
 */
export function buildMultiPageTrackStyle(track: { cols: number; trackW: number }): MultiPageTrackStyle | undefined {
  if (track.trackW > 0 && track.cols >= 2) {
    return {
      width: String(track.trackW) + 'px',
      maxWidth: '100%',
      margin: '0 auto',
      justifyContent: 'flex-start',
    }
  }
  return undefined
}

/**
 * 基于 `getBoundingClientRect()` 实时视觉坐标计算将目标命中元素垂直居中于 `.sw-ap-canvas` 视口时的目标 `scrollTop`：
 *  - 天然适配任意 `transform: scale(zoom)` 缩放倍率，无需手算 scale；
 *  - 自动夹紧到 `[0, Math.max(0, canvasScrollHeight - canvasClientHeight)]`；
 *  - 避免 `scrollIntoView` 误带偏外层祖先滚动容器或与虚拟滚动冲突。
 */
export function computeCanvasCenterScrollTop(
  canvasRectTop: number,
  canvasClientHeight: number,
  canvasScrollTop: number,
  canvasScrollHeight: number,
  targetRectTop: number,
  targetRectHeight: number,
): number {
  const safeCanvasTop = Number.isFinite(canvasRectTop) ? canvasRectTop : 0
  const safeClientH = Number.isFinite(canvasClientHeight) && canvasClientHeight > 0 ? canvasClientHeight : 0
  const safeScrollTop = Number.isFinite(canvasScrollTop) ? canvasScrollTop : 0
  const safeScrollH = Number.isFinite(canvasScrollHeight) && canvasScrollHeight > 0 ? canvasScrollHeight : safeClientH
  const safeTargetTop = Number.isFinite(targetRectTop) ? targetRectTop : safeCanvasTop
  const safeTargetH = Number.isFinite(targetRectHeight) && targetRectHeight > 0 ? targetRectHeight : 0
  const maxScrollTop = Math.max(0, safeScrollH - safeClientH)
  const targetCenterY = safeScrollTop + (safeTargetTop - safeCanvasTop) + safeTargetH / 2
  const raw = targetCenterY - safeClientH / 2
  return Math.round(Math.max(0, Math.min(maxScrollTop, raw)))
}
