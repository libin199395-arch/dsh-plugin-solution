/**
 * 90°/270° 旋转图片纯尺寸收敛计算引擎（零 React / DOM / 相对导入依赖，供 RotatedImage 与 Node 24 原生单测共用）。
 *
 * 设计原则：
 *  - 严格单向依赖稳定父容器的净可用宽/高与样式约束，绝不回读旋转图自身宽度，彻底杜绝 ResizeObserver 自激振荡；
 *  - 相同父容器输入下重复计算任意轮均严格幂等（0 漂移、0 振荡），统一收敛到 0.1px 确定性像素尺寸。
 */

/** 96dpi 标准 CSS 像素每厘米换算系数（96 / 2.54 ≈ 37.7952756） */
export const ROTATED_IMAGE_PX_PER_CM = 96 / 2.54

const DEFAULT_FALLBACK_WIDTH_PX = 240
const MAX_FALLBACK_NATURAL_WIDTH_PX = 480
const DEFAULT_NATURAL_RATIO = 0.75
const MIN_CALC_MAX_HEIGHT_FLOOR_PX = 40

export interface RotatedImageLayoutInput {
  /** 稳定父容器内容净宽（px，已扣除左右 padding） */
  parentWidthPx?: number | null
  /** 稳定父容器内容净高（px，仅 maxHeight 含百分比时需要） */
  parentHeightPx?: number | null
  /** 调用方传入的 style.width（支持 px/cm/mm/pt/数值/%） */
  styleWidth?: unknown
  /** 调用方传入的 style.maxWidth（支持 px/cm/mm/pt/数值/%/'none'） */
  styleMaxWidth?: unknown
  /** 调用方传入的 style.maxHeight（支持 px/cm/mm/pt/数值/%/calc(P% ± Npx|cm)） */
  styleMaxHeight?: unknown
  /** 图片原始 naturalWidth（旋转前像素宽） */
  naturalWidth?: number | null
  /** 图片原始 naturalHeight（旋转前像素高） */
  naturalHeight?: number | null
}

export interface RotatedImageLayoutResult {
  /** 旋转后外框确定性宽度（px，0.1px 精度） */
  widthPx: number
  /** 旋转后外框确定性高度（px，0.1px 精度） */
  heightPx: number
  /** 是否因触达 maxHeight 触发等比收缩夹紧 */
  clampedByMaxH: boolean
}

function toPositiveFinite(val: unknown): number | null {
  return typeof val === 'number' && Number.isFinite(val) && val > 0 ? val : null
}

function roundTenthPx(val: number): number {
  if (!Number.isFinite(val) || val <= 0) return 0.1
  return Math.max(0.1, Math.round(val * 10) / 10)
}

/**
 * 解析固定 CSS 长度为 96dpi 像素值（支持正有限数值、px、cm、mm、pt）；百分比与非法串返回 null。
 */
export function parseCssLengthPx(val: unknown): number | null {
  if (typeof val === 'number') return Number.isFinite(val) && val > 0 ? val : null
  if (typeof val !== 'string') return null
  const s = val.trim()
  if (s === '') return null
  const cm = /^(\d+(?:\.\d+)?|\.\d+)cm$/i.exec(s)
  if (cm != null) {
    const n = Number(cm[1])
    return Number.isFinite(n) && n > 0 ? n * ROTATED_IMAGE_PX_PER_CM : null
  }
  const mm = /^(\d+(?:\.\d+)?|\.\d+)mm$/i.exec(s)
  if (mm != null) {
    const n = Number(mm[1])
    return Number.isFinite(n) && n > 0 ? (n * 96) / 25.4 : null
  }
  const pt = /^(\d+(?:\.\d+)?|\.\d+)pt$/i.exec(s)
  if (pt != null) {
    const n = Number(pt[1])
    return Number.isFinite(n) && n > 0 ? (n * 96) / 72 : null
  }
  const px = /^(\d+(?:\.\d+)?|\.\d+)px$/i.exec(s)
  if (px != null) {
    const n = Number(px[1])
    return Number.isFinite(n) && n > 0 ? n : null
  }
  return null
}

/**
 * 解析正百分比 CSS 字符串（如 '100%'、'85%'、'62.5%'），返回百分数（如 100、85、62.5）；非法串返回 null。
 */
export function parseCssPercent(val: unknown): number | null {
  if (typeof val !== 'string') return null
  const m = /^(\d+(?:\.\d+)?|\.\d+)%$/.exec(val.trim())
  if (m == null) return null
  const n = Number(m[1])
  return Number.isFinite(n) && n > 0 ? n : null
}

/**
 * 解析 style.maxHeight 为像素上限：
 *  - 优先支持固定长度（px/cm/mm/pt/数值）；
 *  - 若传入有效 parentHeightPx，额外支持纯百分比（如 '90%'）与 `calc(P% - Npx|cm)` / `calc(P% + Npx|cm)`。
 */
export function parseCssMaxHeightPx(val: unknown, parentHeightPx?: number | null): number | null {
  const fixed = parseCssLengthPx(val)
  if (fixed != null) return fixed
  const validParentH = toPositiveFinite(parentHeightPx)
  if (validParentH == null || typeof val !== 'string') return null
  const s = val.trim()
  if (s === '') return null

  const pct = parseCssPercent(s)
  if (pct != null) {
    return Math.max(1, validParentH * (pct / 100))
  }

  const calc = /^calc\(\s*(\d+(?:\.\d+)?|\.\d+)%\s*([+-])\s*(\d+(?:\.\d+)?|\.\d+)(px|cm)\s*\)$/i.exec(s)
  if (calc != null) {
    const basePct = Number(calc[1])
    const op = calc[2]
    const deltaRaw = Number(calc[3])
    const unit = calc[4].toLowerCase()
    if (Number.isFinite(basePct) && basePct > 0 && Number.isFinite(deltaRaw) && deltaRaw >= 0) {
      const deltaPx = unit === 'cm' ? deltaRaw * ROTATED_IMAGE_PX_PER_CM : deltaRaw
      const raw = validParentH * (basePct / 100) + (op === '-' ? -deltaPx : deltaPx)
      const floorPx = Math.min(MIN_CALC_MAX_HEIGHT_FLOOR_PX, validParentH)
      return Math.max(floorPx, raw)
    }
  }

  return null
}

/**
 * 计算 90°/270° 旋转图片外框的确定性目标像素尺寸。
 * 严格单向依赖父容器可用宽/高，保证连续多轮调用完全幂等、零振荡。
 */
export function computeRotatedImageLayout(input: RotatedImageLayoutInput): RotatedImageLayoutResult {
  const validParentW = toPositiveFinite(input.parentWidthPx)
  const validParentH = toPositiveFinite(input.parentHeightPx)
  const validNatW = toPositiveFinite(input.naturalWidth)
  const validNatH = toPositiveFinite(input.naturalHeight)

  const fallbackW = validNatH != null
    ? Math.min(validNatH, MAX_FALLBACK_NATURAL_WIDTH_PX)
    : DEFAULT_FALLBACK_WIDTH_PX
  const natRatio = validNatW != null && validNatH != null
    ? validNatW / validNatH
    : DEFAULT_NATURAL_RATIO

  const explicitW = parseCssLengthPx(input.styleWidth)
  const widthPct = explicitW == null ? parseCssPercent(input.styleWidth) : null

  const maxWidthStr = typeof input.styleMaxWidth === 'string' ? input.styleMaxWidth.trim().toLowerCase() : ''
  const maxWidthIsNone = maxWidthStr === 'none'
  const explicitMaxW = parseCssLengthPx(input.styleMaxWidth)
  const maxWidthPct = explicitMaxW == null ? parseCssPercent(input.styleMaxWidth) : null
  const maxWPx = explicitMaxW != null
    ? explicitMaxW
    : (maxWidthPct != null && validParentW != null ? validParentW * (maxWidthPct / 100) : null)

  const maxWidthRelaxesParent = maxWidthIsNone
    || (explicitMaxW != null && validParentW != null && explicitMaxW > validParentW)
    || (maxWidthPct != null && maxWidthPct > 100)

  let desiredW: number
  if (explicitW != null) {
    desiredW = validParentW != null && !maxWidthRelaxesParent
      ? Math.min(explicitW, validParentW)
      : explicitW
  } else if (widthPct != null) {
    desiredW = validParentW != null
      ? validParentW * (widthPct / 100)
      : fallbackW
  } else if (validParentW != null) {
    desiredW = validNatH != null
      ? Math.min(validNatH, validParentW)
      : Math.min(DEFAULT_FALLBACK_WIDTH_PX, validParentW)
  } else {
    desiredW = fallbackW
  }

  if (maxWPx != null && desiredW > maxWPx) {
    desiredW = maxWPx
  }
  if (!Number.isFinite(desiredW) || desiredW <= 0) {
    desiredW = fallbackW
  }

  let targetW = desiredW
  let targetH = targetW * natRatio
  const maxHPx = parseCssMaxHeightPx(input.styleMaxHeight, validParentH)
  let clampedByMaxH = false
  if (maxHPx != null && targetH > maxHPx) {
    targetW = maxHPx / natRatio
    targetH = maxHPx
    clampedByMaxH = true
  }

  return {
    widthPx: roundTenthPx(targetW),
    heightPx: roundTenthPx(targetH),
    clampedByMaxH,
  }
}
