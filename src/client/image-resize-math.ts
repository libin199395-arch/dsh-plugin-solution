/**
 * 图片拖拽等比缩放纯数学计算模块（零 DOM / React 依赖，可由 Node 原生单测直接验证）。
 *
 * 供 `ResizableImageFrame` 统一复用，解决：
 *  - CSS 像素与厘米（96dpi）双向换算；
 *  - 居中对齐双倍对称扩缩 vs 左/右对齐单侧扩缩；
 *  - 全文预览 `transform: scale(zoom)` 缩放倍率自动抵消；
 *  - 四角手柄横纵双轴取最大有效幅度（竖长图上下拖拽不卡死），左右中点手柄仅响应水平位移；
 *  - 步进取整与版心最小/最大宽度安全钳制。
 */

/** 96dpi 标准 CSS 像素 / 厘米换算系数 */
export const CSS_PX_PER_CM = 96 / 2.54

export const DEFAULT_MIN_IMAGE_WIDTH_CM = 1.5
export const DEFAULT_MAX_IMAGE_WIDTH_CM = 40
export const DEFAULT_IMAGE_RESIZE_STEP_CM = 0.1

export type ImageResizeHandle = 'nw' | 'ne' | 'sw' | 'se' | 'w' | 'e'
export type ImageResizeAlign = 'left' | 'center' | 'right'

export interface ComputeImageDragWidthInput {
  handle: ImageResizeHandle
  /** 拖拽起始时图片未缩放 CSS 布局宽度（px） */
  startWidthPx: number
  /** 拖拽起始时图片未缩放 CSS 布局高度（px） */
  startHeightPx: number
  /** 指针相对起点的屏幕水平位移（px） */
  dxScreenPx: number
  /** 指针相对起点的屏幕垂直位移（px） */
  dyScreenPx: number
  /** 容器当前实际视觉缩放倍率（默认 1，安全下限 0.1） */
  cssScale?: number
  /** 图片水平对齐方式（默认 'center'） */
  align?: ImageResizeAlign
  /** 最小宽度（cm，默认 1.5） */
  minWidthCm?: number
  /** 版心可用最大宽度（cm，自动与 40 取较小值且不低于 minWidthCm） */
  maxWidthCm: number
  /** 步进精度（cm，默认 0.1） */
  stepCm?: number
}

export interface ComputeImageDragWidthResult {
  widthCm: number
  widthPx: number
  /** 占版心最大宽度的整数百分比（1..100） */
  pctOfMax: number
}

/** CSS 像素换算厘米（96dpi） */
export function pxToCm(px: number): number {
  return px / CSS_PX_PER_CM
}

/** 厘米换算 CSS 像素（96dpi） */
export function cmToPx(cm: number): number {
  return cm * CSS_PX_PER_CM
}

/** 根据拖拽手柄、位移、缩放倍率与对齐方式计算实时目标宽度（cm / px / 版心占比） */
export function computeImageDragWidthCm(input: ComputeImageDragWidthInput): ComputeImageDragWidthResult {
  const minCm = input.minWidthCm != null && Number.isFinite(input.minWidthCm) && input.minWidthCm > 0
    ? input.minWidthCm
    : DEFAULT_MIN_IMAGE_WIDTH_CM
  const rawMax = Number.isFinite(input.maxWidthCm) && input.maxWidthCm > 0
    ? Math.min(input.maxWidthCm, DEFAULT_MAX_IMAGE_WIDTH_CM)
    : DEFAULT_MAX_IMAGE_WIDTH_CM
  const maxCm = Math.max(minCm, rawMax)
  const stepCm = input.stepCm != null && Number.isFinite(input.stepCm) && input.stepCm > 0
    ? input.stepCm
    : DEFAULT_IMAGE_RESIZE_STEP_CM
  const effScale = input.cssScale != null && Number.isFinite(input.cssScale) && input.cssScale > 0
    ? Math.max(0.1, input.cssScale)
    : 1

  const startW = Number.isFinite(input.startWidthPx) && input.startWidthPx > 0
    ? input.startWidthPx
    : cmToPx(minCm)
  const startH = Number.isFinite(input.startHeightPx) && input.startHeightPx > 0
    ? input.startHeightPx
    : 0
  const dxLayout = (Number.isFinite(input.dxScreenPx) ? input.dxScreenPx : 0) / effScale
  const dyLayout = (Number.isFinite(input.dyScreenPx) ? input.dyScreenPx : 0) / effScale

  const handle = input.handle
  const signX = handle === 'ne' || handle === 'se' || handle === 'e' ? 1 : -1
  const align: ImageResizeAlign = input.align === 'left' || input.align === 'right' ? input.align : 'center'
  const alignMulX = align === 'center' ? 2 : 1

  const wFromX = startW + signX * alignMulX * dxLayout
  let targetPx = wFromX

  const isCorner = handle === 'nw' || handle === 'ne' || handle === 'sw' || handle === 'se'
  if (isCorner && startH > 0) {
    const signY = handle === 'sw' || handle === 'se' ? 1 : -1
    const aspect = Math.max(0.15, Math.min(6, startW / startH))
    const wFromY = (startH + signY * dyLayout) * aspect
    targetPx = Math.abs(wFromX - startW) >= Math.abs(wFromY - startW) ? wFromX : wFromY
  }

  const rawCm = pxToCm(targetPx)
  const decimals = stepCm < 1 ? Math.min(4, Math.ceil(-Math.log10(stepCm))) : 0
  const pow = 10 ** decimals
  const steppedCm = Math.round((Math.round(rawCm / stepCm) * stepCm) * pow) / pow
  const clampedCm = Math.round(Math.max(minCm, Math.min(maxCm, steppedCm)) * pow) / pow
  const pctOfMax = Math.max(1, Math.min(100, Math.round((clampedCm / maxCm) * 100)))

  return {
    widthCm: clampedCm,
    widthPx: cmToPx(clampedCm),
    pctOfMax,
  }
}
