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

export interface ActiveImageBoxMetricsInput {
  /** 显式宽度（cm，来自块属性 b.width 或拖拽实时 liveWidthCm） */
  explicitWidthCm?: number | null
  /** 格式/页面默认最大占比（10..100，普通图如 80，独立分页大图为 100） */
  defaultWidthPct?: number | null
  /** 与未选中静态态同源的限高（px；独立页为扣减图注后的 standaloneImgMaxHPx，普通页为 effMaxH） */
  maxHeightPx?: number | null
  /** 允许的最大宽度（cm，如 A4 纵 16 / 横 24，A3 纵 26 / 横 38） */
  maxWidthCm?: number | null
  /** 水平对齐（left / center / right） */
  align?: ImageResizeAlign | null
  /** 是否独立分页大图 */
  standaloneImage?: boolean
  /** 是否嵌入外层 <figure class="sw-ap-fig">（避免重复叠加外边距） */
  embedInFigure?: boolean
}

export interface ActiveImageBoxMetrics {
  align: ImageResizeAlign
  /** flex 列容器 .sw-md-fig 的 alignItems（按对齐返回 flex-start / center / flex-end，绝不使用 stretch） */
  alignItems: 'flex-start' | 'center' | 'flex-end'
  maxHeightPx: number | null
  maxWidthCm: number
  defaultWidthPct: number
  clampedWidthCm: number | null
  /** 外层 ResizableImageFrame 是否按占比限制最大宽度（收缩包裹，不强撑满宽） */
  usePctFrame: boolean
  frameMaxWidth: string
  /** 内层 <img> 的 CSS width（未显式设宽时为 'auto'，避免受限高缩小的图片或蓝框被撑宽） */
  imgWidth: string
  imgMaxWidth: string
  imgMaxHeight?: string
  zeroFigureMargin: boolean
}

/**
 * 统一计算图片选中态与未选中态的盒模型尺寸、限高与对齐参数：
 * - 始终继承静态态 `maxHeightPx`（独立页大图严格使用扣减图注高度后的限高）；
 * - 未显式设宽时，外框按 `maxWidth: '<defaultWidthPct>%'` 收缩包裹、内层 `<img>` 为 `width: 'auto'`，
 *   确保受 `maxHeight` 限制的图片与蓝框严格贴合实际画幅，0px 跳变且绝不挤压图注；
 * - 用户显式指定或拖拽宽度（cm）时，按钳制后的 `'<cm>cm'` 展示，同时保留 `maxWidth: '100%'` 与 `maxHeight`。
 */
export function resolveActiveImageBoxMetrics(input: ActiveImageBoxMetricsInput): ActiveImageBoxMetrics {
  const align: ImageResizeAlign = input.align === 'left' || input.align === 'right' ? input.align : 'center'
  const alignItems: 'flex-start' | 'center' | 'flex-end' =
    align === 'left' ? 'flex-start' : (align === 'right' ? 'flex-end' : 'center')

  const rawMaxW = input.maxWidthCm
  const maxWidthCm = rawMaxW != null && Number.isFinite(rawMaxW) && rawMaxW > 0
    ? Math.max(DEFAULT_MIN_IMAGE_WIDTH_CM, Math.min(rawMaxW, DEFAULT_MAX_IMAGE_WIDTH_CM))
    : 16

  const rawPct = input.defaultWidthPct
  const defaultWidthPct = input.standaloneImage === true
    ? 100
    : (rawPct != null && Number.isFinite(rawPct) && rawPct > 0
      ? Math.max(10, Math.min(100, rawPct))
      : 100)

  const rawMaxH = input.maxHeightPx
  const maxHeightPx = rawMaxH != null && Number.isFinite(rawMaxH) && rawMaxH > 0
    ? Math.round(rawMaxH)
    : null

  const rawExpW = input.explicitWidthCm
  const clampedWidthCm = rawExpW != null && Number.isFinite(rawExpW) && rawExpW > 0
    ? Math.round(Math.min(maxWidthCm, rawExpW) * 100) / 100
    : null

  const hasExplicitWidth = clampedWidthCm != null
  const usePctFrame = !hasExplicitWidth && defaultWidthPct < 100
  const frameMaxWidth = usePctFrame ? String(defaultWidthPct) + '%' : '100%'
  const imgWidth = hasExplicitWidth ? String(clampedWidthCm) + 'cm' : 'auto'
  const imgMaxWidth = '100%'

  return {
    align,
    alignItems,
    maxHeightPx,
    maxWidthCm,
    defaultWidthPct,
    clampedWidthCm,
    usePctFrame,
    frameMaxWidth,
    imgWidth,
    imgMaxWidth,
    ...(maxHeightPx != null ? { imgMaxHeight: String(maxHeightPx) + 'px' } : {}),
    zeroFigureMargin: input.embedInFigure === true,
  }
}
