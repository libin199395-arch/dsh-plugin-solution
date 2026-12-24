/**
 * 前后端共用 Word 物理排版度量单一真源（core 层，零运行期外部依赖）。
 *
 * 覆盖：
 *  1. `WORD_AUTO_LINE_HEIGHT_RATIO`（1.25×）与 `wordAutoLineHeightCss` / `wordAutoLineHeightValue`：
 *     对齐真 Word `w:lineRule="auto"` 且 `<w:snapToGrid w:val="0"/>` 下的真实单倍行高系数（及 `exact` / `atLeast` 固定 `<N>pt` 行距）；
 *  2. `STANDARD_TABLE_CELL_MAR_PT`（上下 3pt = 60 dxa，左右 5.4pt = 108 dxa）与
 *     `COMPACT_TABLE_CELL_MAR_PT`（上下 2pt = 40 dxa，左右 4pt = 80 dxa）：
 *     OOXML `<w:tblCellMar>` 与前端表格 CSS `padding` 同源引用；
 *  3. `computeAutoTableColWidthsCm(...)` 与 `colWidthsCmToPcts(...)`：
 *     无显式 `colWidths` 的表格在前端 `<colgroup>` 与后端 `<w:tblGrid><w:gridCol>` 共用同一纯函数计算列宽比例。
 */

/** Word 对宋体/黑体/仿宋等常见公文中文字体在 w:lineRule="auto" + snapToGrid=0 下的真实单倍行高比例（1.25×，如 12pt × 1.5 × 1.25 = 22.5pt = 30px） */
export const WORD_AUTO_LINE_HEIGHT_RATIO = 1.25

/** 96dpi 下 1pt 对应的 CSS 像素（96 / 72） */
export const DOC_METRICS_PT_TO_PX = 96 / 72

/** 1cm 对应的 Word twips（1440 / 2.54） */
export const DOC_METRICS_TWIPS_PER_CM = 1440 / 2.54

/** OOXML `<w:cantSplit/>` 与前端表格行跨页切分共享的最大不拆行数阈值（表头行及 <= 8 行数据行整行不拆，> 8 行允许跨页行内切分） */
export const TABLE_ROW_CANT_SPLIT_MAX_LINES = 8

/** 超长表格行跨页起排或行内切分时当前页至少容纳的单元格正文行数（防止页底出现 1 行孤行碎片） */
export const TABLE_ROW_SPLIT_MIN_LINES = 2

export interface WordLineHeightOptions {
  /** 生效中文字体（预留按字体微调扩展，当前公文主流字体在 snapToGrid=0 下统一 1.25×） */
  font?: string
  /** 固定或最小行距（pt，来自 Word w:lineRule="exact" | "atLeast"） */
  linePt?: number | null
  /** 行距规则 */
  lineRule?: 'auto' | 'exact' | 'atLeast' | null
}

/** 获取指定字体在 Word w:lineRule="auto" 下的单倍行高系数 */
export function wordAutoLineHeightRatio(_font?: string): number {
  return WORD_AUTO_LINE_HEIGHT_RATIO
}

/**
 * 判断节点主产物路径是否为图片（含 Word 原生矢量图 .emf / .wmf，前后端单一真源）。
 */
export function isImageOutput(path: string): boolean {
  return /\.(svg|png|jpe?g|webp|gif|bmp|tiff?|emf|wmf)$/i.test(String(path ?? '').trim())
}

/** 计算 Word 倍行距对应的无单位 CSS line-height 数值（如 1.5 -> 1.875，1.15 -> 1.438） */
export function wordAutoLineHeightValue(mult: number, font?: string): number {
  const safe = Number.isFinite(mult) && mult > 0 ? mult : 1.5
  return Math.round(safe * wordAutoLineHeightRatio(font) * 1000 + 1e-9) / 1000
}

/**
 * 将 Word 行距配置统一换算为 CSS `line-height` 字符串：
 *  - 当 `lineRule` 为 `'exact'` 或 `'atLeast'`（或省略但显式给出 `linePt > 0`）时，输出 `<linePt>pt`；
 *  - 否则按 Word `w:lineRule="auto"`（snapToGrid=0）规则输出 `mult × 1.25`（保留至多 3 位小数，如 `'1.875'`）。
 */
export function wordAutoLineHeightCss(
  mult: number,
  fontOrOpts?: string | WordLineHeightOptions,
): string {
  if (typeof fontOrOpts === 'object' && fontOrOpts != null) {
    const { linePt, lineRule, font } = fontOrOpts
    if (
      linePt != null
      && Number.isFinite(linePt)
      && linePt > 0
      && (lineRule === 'exact' || lineRule === 'atLeast' || lineRule == null)
    ) {
      return String(linePt) + 'pt'
    }
    return String(wordAutoLineHeightValue(mult, font))
  }
  return String(wordAutoLineHeightValue(mult, fontOrOpts))
}

export interface TableCellMarginPt {
  readonly top: number
  readonly right: number
  readonly bottom: number
  readonly left: number
}

/** 标准表格（外双内单 / 全网格 / 三线表）单元格内边距（pt）：上下 3pt = 60 dxa，左右 5.4pt = 108 dxa */
export const STANDARD_TABLE_CELL_MAR_PT: TableCellMarginPt = {
  top: 3,
  right: 5.4,
  bottom: 3,
  left: 5.4,
}

/** 紧凑/无边框表格（borderless）单元格内边距（pt）：上下 2pt = 40 dxa，左右 4pt = 80 dxa */
export const COMPACT_TABLE_CELL_MAR_PT: TableCellMarginPt = {
  top: 2,
  right: 4,
  bottom: 2,
  left: 4,
}

/** 将统一表格单元格边距常量换算为 OOXML dxa（1pt = 20 dxa） */
export function tableCellMarginDxaOf(compact = false): { top: number; right: number; bottom: number; left: number } {
  const m = compact ? COMPACT_TABLE_CELL_MAR_PT : STANDARD_TABLE_CELL_MAR_PT
  return {
    top: Math.round(m.top * 20),
    right: Math.round(m.right * 20),
    bottom: Math.round(m.bottom * 20),
    left: Math.round(m.left * 20),
  }
}

/** 将统一表格单元格边距常量换算为 CSS `padding` 字符串（scale=1 输出原生 `3pt 5.4pt` / `2pt 4pt`） */
export function tableCellPaddingCss(compact = false, scale = 1): string {
  const m = compact ? COMPACT_TABLE_CELL_MAR_PT : STANDARD_TABLE_CELL_MAR_PT
  if (scale === 1 || !Number.isFinite(scale) || scale <= 0) {
    return `${m.top}pt ${m.right}pt`
  }
  const vPx = (m.top * DOC_METRICS_PT_TO_PX * scale).toFixed(2)
  const hPx = (m.right * DOC_METRICS_PT_TO_PX * scale).toFixed(2)
  return `${vPx}px ${hPx}px`
}

export interface AutoTableColCellLike {
  text?: string
  merged?: boolean
  vmerge?: 'restart' | 'continue'
}

export interface AutoTableColWidthOptions {
  cells?: readonly (readonly AutoTableColCellLike[])[]
  colCount?: number
  fontSizePt?: number
  compact?: boolean
}

/**
 * 计算表格单元格纯文本视觉宽度权重（剥离行内 Markdown/HTML 标记，按单行最大视觉字宽估算：
 * 全角/汉字 = 1.0，ASCII = 0.52）。
 */
export function visualTableTextWeight(raw: string): number {
  let s = String(raw ?? '')
  s = s.replace(/<\/?(?:span|font|u|b|strong|i|em|s|del|strike|code)\b[^>]*>/gi, '')
  s = s.replace(/〖\/?粗〗|【\/?粗】|〖色[:：][^〗]+〗|〖\/色〗|【色[:：][^】]+】|【\/色】|\*\*|__|~~/g, '')
  let maxSeg = 0
  for (const part of s.split(/\n|<br\s*\/?>/i)) {
    let w = 0
    for (let i = 0; i < part.length; i += 1) {
      w += part.charCodeAt(i) > 255 ? 1 : 0.52
    }
    if (w > maxSeg) maxSeg = w
  }
  return maxSeg
}

/**
 * 前后端唯一同源表格自动列宽计算（单位：cm）：
 *  - 按每列单元格视觉宽度 90 分位（p90）计算弹性权重，短列自动收窄、长描述列自然加宽；
 *  - 最小列宽按字号与单元格左右边距（`STANDARD_TABLE_CELL_MAR_PT` / `COMPACT_TABLE_CELL_MAR_PT`）下限约束，
 *    确保至少容纳 2~3 字表头不竖排；
 *  - 返回列宽数组之和精确等于 `contentWidthCm`（前端转百分比、后端转 `<w:gridCol>` twips 100% 同源对齐）。
 */
export function computeAutoTableColWidthsCm(
  rows: readonly (readonly string[])[],
  contentWidthCm: number,
  opts?: AutoTableColWidthOptions,
): number[] {
  const cells = opts?.cells
  const rowCount = cells != null ? cells.length : rows.length
  let colCount = opts?.colCount ?? 0
  if (colCount <= 0) {
    if (cells != null) {
      for (const r of cells) colCount = Math.max(colCount, r.length)
    } else {
      for (const r of rows) colCount = Math.max(colCount, r.length)
    }
  }
  colCount = Math.max(1, colCount)
  const safeContentCm = Number.isFinite(contentWidthCm) && contentWidthCm > 0 ? contentWidthCm : 14.66
  if (colCount === 1) return [Number(safeContentCm.toFixed(4))]

  const fontSizePt = opts?.fontSizePt != null && Number.isFinite(opts.fontSizePt) && opts.fontSizePt > 0
    ? opts.fontSizePt
    : 10.5
  const mar = opts?.compact === true ? COMPACT_TABLE_CELL_MAR_PT : STANDARD_TABLE_CELL_MAR_PT
  const ptToCm = 2.54 / 72
  const charCm = Math.max(8 * ptToCm, fontSizePt * ptToCm)
  const padCm = (mar.left + mar.right) * ptToCm + 0.08
  const minFloorCm = 1.2
  const minCeilCm = 1.905

  const minW: number[] = []
  const score: number[] = []
  for (let c = 0; c < colCount; c += 1) {
    const weights: number[] = []
    for (let r = 0; r < rowCount; r += 1) {
      if (cells != null) {
        const cell = cells[r]?.[c]
        if (cell == null || cell.merged === true || cell.vmerge === 'continue') continue
        const txt = String(cell.text ?? '')
        if (txt === '【合并左】' || txt === '【合并上】') continue
        weights.push(visualTableTextWeight(txt))
      } else {
        const txt = String(rows[r]?.[c] ?? '')
        if (txt === '【合并左】' || txt === '【合并上】') continue
        weights.push(visualTableTextWeight(txt))
      }
    }
    weights.sort((a, b) => a - b)
    const p90 = weights.length > 0 ? weights[Math.min(weights.length - 1, Math.floor(weights.length * 0.9))] : 2
    const headTxt = cells != null ? String(cells[0]?.[c]?.text ?? '') : String(rows[0]?.[c] ?? '')
    const headW = visualTableTextWeight(headTxt)
    const clampedHeadChars = Math.min(Math.max(headW, 2), 3)
    const baseMin = Math.max(minFloorCm, Math.min(minCeilCm, clampedHeadChars * charCm + padCm))
    minW.push(baseMin)
    score.push(Math.pow(Math.max(1.2, p90), 0.95))
  }

  const sumMin = minW.reduce((s, x) => s + x, 0)
  const raw: number[] = []
  if (sumMin >= safeContentCm) {
    const scale = safeContentCm / Math.max(1e-6, sumMin)
    for (let c = 0; c < colCount; c += 1) raw.push(Math.max(0.635, minW[c] * scale))
  } else {
    const extra = safeContentCm - sumMin
    const sumScore = score.reduce((s, x) => s + x, 0) || colCount
    for (let c = 0; c < colCount; c += 1) raw.push(minW[c] + extra * (score[c] / sumScore))
  }

  const rawSum = raw.reduce((s, x) => s + x, 0) || safeContentCm
  const out: number[] = []
  let acc = 0
  for (let c = 0; c < colCount; c += 1) {
    if (c === colCount - 1) {
      out.push(Number(Math.max(0.5, safeContentCm - acc).toFixed(4)))
    } else {
      const v = Number(((raw[c] / rawSum) * safeContentCm).toFixed(4))
      out.push(v)
      acc += v
    }
  }
  return out
}

/** 将列宽数组（cm 或任意正数权重）归一为 CSS `<col>` 百分比字符串 */
export function colWidthsCmToPcts(colWidths: readonly number[]): string[] {
  const total = colWidths.reduce((s, x) => s + Math.max(0, x), 0)
  if (total <= 0) return colWidths.map(() => (100 / Math.max(1, colWidths.length)).toFixed(2) + '%')
  return colWidths.map((w) => ((Math.max(0, w) / total) * 100).toFixed(2) + '%')
}

/** 96dpi 下 1cm 对应的 CSS 像素（与前端预览/Word 排版换算同源） */
export const DOC_METRICS_CM_TO_PX = 96 / 2.54

function parseSvgLengthPxInner(raw: string | undefined): { px: number | null; isPct: boolean } {
  if (raw == null) return { px: null, isPct: false }
  const s = raw.trim()
  if (s === '') return { px: null, isPct: false }
  if (s.endsWith('%')) return { px: null, isPct: true }
  const m = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)\s*(px|pt|cm|mm|in|pc)?$/i.exec(s)
  if (m == null) return { px: null, isPct: false }
  const v = Number(m[1])
  if (!Number.isFinite(v) || v <= 0) return { px: null, isPct: false }
  const unit = (m[2] ?? 'px').toLowerCase()
  switch (unit) {
    case 'pt': return { px: v * (96 / 72), isPct: false }
    case 'cm': return { px: v * (96 / 2.54), isPct: false }
    case 'mm': return { px: v * (96 / 25.4), isPct: false }
    case 'in': return { px: v * 96, isPct: false }
    case 'pc': return { px: v * 16, isPct: false }
    default: return { px: v, isPct: false }
  }
}

/**
 * 纯文本轻量解析 `<svg>` 真实像素尺寸（供前后端共用，零外部依赖）：
 *  - 支持 `<svg>` 出现在前 32KB 内的任意 XML 声明、DOCTYPE 或注释之后；
 *  - 当 `width` 或 `height` 为百分比（如 `width="100%"`）且存在合法 `viewBox` 时，
 *    优先按 `viewBox` 真实宽高比输出尺寸，绝不因另一侧存在固定 `attrH` / `attrW` 而破坏比例。
 */
export function parseSvgTextDimensions(svgText: string): { widthPx: number; heightPx: number } | null {
  if (typeof svgText !== 'string' || svgText.length === 0) return null
  const head = svgText.slice(0, 32_768).replace(/^\uFEFF/, '')
  const tagMatch = /<svg\b((?:"[^"]*"|'[^']*'|[^'">])*)>/i.exec(head)
  if (tagMatch == null) return null
  const attrs = tagMatch[1] ?? ''

  const wMatch = /(?:^|\s)width\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attrs)
  const hMatch = /(?:^|\s)height\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attrs)
  const vbMatch = /(?:^|\s)viewBox\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attrs)

  const wParsed = parseSvgLengthPxInner(wMatch?.[1] ?? wMatch?.[2])
  const hParsed = parseSvgLengthPxInner(hMatch?.[1] ?? hMatch?.[2])
  const attrW = wParsed.px
  const attrH = hParsed.px

  let vbW: number | null = null
  let vbH: number | null = null
  const vbRaw = (vbMatch?.[1] ?? vbMatch?.[2] ?? '').trim()
  if (vbRaw !== '') {
    const nums = vbRaw.split(/[\s,]+/).map(Number)
    if (nums.length >= 4 && Number.isFinite(nums[2]) && Number.isFinite(nums[3]) && nums[2] > 0 && nums[3] > 0) {
      vbW = nums[2]
      vbH = nums[3]
    }
  }

  let widthPx: number | null = null
  let heightPx: number | null = null
  if ((wParsed.isPct || hParsed.isPct) && vbW != null && vbH != null) {
    widthPx = vbW
    heightPx = vbH
  } else if (attrW != null && attrH != null) {
    widthPx = attrW
    heightPx = attrH
  } else if (attrW != null) {
    widthPx = attrW
    heightPx = vbW != null && vbH != null ? attrW * (vbH / vbW) : (vbH ?? null)
  } else if (attrH != null) {
    heightPx = attrH
    widthPx = vbW != null && vbH != null ? attrH * (vbW / vbH) : (vbW ?? null)
  } else if (vbW != null && vbH != null) {
    widthPx = vbW
    heightPx = vbH
  }

  if (widthPx == null || heightPx == null || widthPx <= 0 || heightPx <= 0) return null
  return {
    widthPx: Math.max(1, Math.round(widthPx)),
    heightPx: Math.max(1, Math.round(heightPx)),
  }
}

export interface DocImageDisplayPxInput {
  contentW: number
  effMaxH: number
  /** 生效格式图片宽度占比（%）；缺省无格式时为 100 */
  widthPct?: number | null
  /** 图片块显式指定的宽度（cm），优先于 widthPct 并受 contentW 封顶 */
  itemWidthCm?: number | null
  /** 块自带像素尺寸 */
  widthPx?: number | null
  heightPx?: number | null
  /** 运行时浏览器已加载图片实测自然尺寸（最高优先级） */
  measuredDims?: { widthPx: number; heightPx: number } | null
  /** 内联 SVG 文本（用于缺少 widthPx/heightPx 时精确解析 viewBox 比例） */
  svgText?: string | null
  /** 顺时针旋转角度（90 / 270 时宽高互换） */
  rotate?: 0 | 90 | 180 | 270
}

/**
 * 与 Word OOXML `resolveImageSizeCm` 保持 100% 同一套数学模型的预览图片版面尺寸计算（px）：
 *  - 显式 `itemWidthCm > 0` 时 `targetW = Math.min(contentW, itemWidthCm * CM_PX)`，否则按 `widthPct` 占版心比例；
 *  - 宽高获取优先级：① `measuredDims` -> ② `widthPx/heightPx` -> ③ `parseSvgTextDimensions(svgText)` -> ④ 横版兜底比 `0.62`；
 *  - 等比受 `effMaxH` 封顶（CSS `object-fit: contain` 下实际占用高度即 `Math.min(effMaxH, targetW * aspectRatio)`）。
 */
export function resolveDocImageDisplayPx(input: DocImageDisplayPxInput): {
  widthPx: number
  heightPx: number
  aspectRatio: number
} {
  const safeContentW = Number.isFinite(input.contentW) && input.contentW > 0 ? input.contentW : 604
  const pct = input.widthPct != null && Number.isFinite(input.widthPct) && input.widthPct > 0
    ? Math.max(10, Math.min(100, input.widthPct))
    : 100
  const targetW = input.itemWidthCm != null && Number.isFinite(input.itemWidthCm) && input.itemWidthCm > 0
    ? Math.min(safeContentW, input.itemWidthCm * DOC_METRICS_CM_TO_PX)
    : safeContentW * (pct / 100)

  const isQuarter = input.rotate === 90 || input.rotate === 270
  let natW: number | null = null
  let natH: number | null = null

  if (
    input.measuredDims != null
    && Number.isFinite(input.measuredDims.widthPx) && input.measuredDims.widthPx > 0
    && Number.isFinite(input.measuredDims.heightPx) && input.measuredDims.heightPx > 0
  ) {
    natW = input.measuredDims.widthPx
    natH = input.measuredDims.heightPx
  } else if (
    input.widthPx != null && Number.isFinite(input.widthPx) && input.widthPx > 0
    && input.heightPx != null && Number.isFinite(input.heightPx) && input.heightPx > 0
  ) {
    natW = input.widthPx
    natH = input.heightPx
  } else if (input.svgText != null && input.svgText !== '') {
    const svgDims = parseSvgTextDimensions(input.svgText)
    if (svgDims != null) {
      natW = svgDims.widthPx
      natH = svgDims.heightPx
    }
  }

  let aspectRatio: number
  if (natW != null && natH != null) {
    const effW = isQuarter ? natH : natW
    const effH = isQuarter ? natW : natH
    aspectRatio = effH / effW
  } else {
    aspectRatio = isQuarter ? (1 / 0.62) : 0.62
  }

  let w = targetW
  let h = w * aspectRatio
  if (Number.isFinite(input.effMaxH) && input.effMaxH > 0 && h > input.effMaxH) {
    const scale = input.effMaxH / h
    h = input.effMaxH
    w = w * scale
  }
  return {
    widthPx: Math.max(1, Math.round(w)),
    heightPx: Math.max(1, Math.ceil(h)),
    aspectRatio,
  }
}

export type DocPaperSize = 'A4' | 'A3'
export type DocPageOrientation = 'portrait' | 'landscape'

/** 规范化纸张幅面（仅支持 A4 / A3，缺省回退 A4） */
export function normalizeDocPaperSize(raw?: string | null): DocPaperSize {
  return String(raw ?? '').trim().toUpperCase() === 'A3' ? 'A3' : 'A4'
}

/** 规范化纸张方向（portrait / landscape，缺省回退 portrait） */
export function normalizeDocOrientation(raw?: string | null): DocPageOrientation {
  return String(raw ?? '').trim().toLowerCase() === 'landscape' ? 'landscape' : 'portrait'
}

/**
 * 前后端单一纸张物理厘米几何真源：
 *  - A4 基准 21.0 × 29.7 cm，A3 基准 29.7 × 42.0 cm；
 *  - orientation === 'landscape' 时宽高互换。
 */
export function resolvePaperSizeCm(
  paperSize?: string | null,
  orientation?: string | null,
): { widthCm: number; heightCm: number; paperSize: DocPaperSize; orientation: DocPageOrientation } {
  const ps = normalizeDocPaperSize(paperSize)
  const ori = normalizeDocOrientation(orientation)
  const baseW = ps === 'A3' ? 29.7 : 21.0
  const baseH = ps === 'A3' ? 42.0 : 29.7
  return ori === 'landscape'
    ? { widthCm: baseH, heightCm: baseW, paperSize: ps, orientation: ori }
    : { widthCm: baseW, heightCm: baseH, paperSize: ps, orientation: ori }
}

/**
 * 前后端单一纸张屏幕像素几何真源（与 A4_W=794 / A4_H=1123 精确衔接）：
 *  - A4 portrait: 794 × 1123，A4 landscape: 1123 × 794；
 *  - A3 portrait: 1123 × 1588，A3 landscape: 1588 × 1123。
 */
export function resolvePaperSizePx(
  paperSize?: string | null,
  orientation?: string | null,
): { widthPx: number; heightPx: number; paperSize: DocPaperSize; orientation: DocPageOrientation } {
  const ps = normalizeDocPaperSize(paperSize)
  const ori = normalizeDocOrientation(orientation)
  const baseW = ps === 'A3' ? 1123 : 794
  const baseH = ps === 'A3' ? 1588 : 1123
  return ori === 'landscape'
    ? { widthPx: baseH, heightPx: baseW, paperSize: ps, orientation: ori }
    : { widthPx: baseW, heightPx: baseH, paperSize: ps, orientation: ori }
}

/**
 * 纯纸张物理像素级正文图片限高（绝不依赖随浏览器视口变化的 vh）：
 *  - A4 portrait -> 760，A4 landscape -> 520；
 *  - A3 portrait -> 1360，A3 landscape -> 900。
 */
export function resolvePaperImageCssCapPx(
  paperSize?: string | null,
  orientation?: string | null,
): number {
  const ps = normalizeDocPaperSize(paperSize)
  const ori = normalizeDocOrientation(orientation)
  if (ps === 'A3') return ori === 'landscape' ? 900 : 1360
  return ori === 'landscape' ? 520 : 760
}

/**
 * 独立图页（A3/A4 纵/横）内图片允许的确定性 CSS 像素最大高度（前后端同源，零 DOM 依赖）：
 * `Math.max(120, pgH - mTop - mBot - (hasCaption ? 64 : 24))`
 * 替代 `calc(100% - 34px)`，彻底避免编辑态或容器未定高时百分比上限失效导致图片撑爆纸面。
 */
export function computeStandaloneImageMaxHeightPx(
  paperSize?: string | null,
  orientation?: string | null,
  marginTopPx = 96,
  marginBottomPx = 96,
  hasCaption = false,
): number {
  const { heightPx: pgH } = resolvePaperSizePx(paperSize, orientation)
  const mTop = Number.isFinite(marginTopPx) && marginTopPx > 0 ? marginTopPx : 0
  const mBot = Number.isFinite(marginBottomPx) && marginBottomPx > 0 ? marginBottomPx : 0
  return Math.max(120, Math.round(pgH - mTop - mBot - (hasCaption ? 64 : 24)))
}

export interface ParsedSectionDirective {
  orientation: DocPageOrientation
  paperSize?: DocPaperSize
}

const SECTION_DIRECTIVE_COMMENT_RE = /^<!--\s*orientation\s*:\s*(landscape|portrait)(?:\s*;\s*size\s*:\s*(A3|A4))?\s*-->$/i

/**
 * 解析 HTML 分节指令注释（100% 向后兼容既有纯方向语法，同时支持扩展纸张大小）：
 *  - `<!-- orientation: landscape -->` → `{ orientation: 'landscape' }`
 *  - `<!-- orientation: landscape; size: A3 -->` → `{ orientation: 'landscape', paperSize: 'A3' }`
 */
export function parseSectionDirectiveComment(trimmedLine: string): ParsedSectionDirective | null {
  const m = SECTION_DIRECTIVE_COMMENT_RE.exec(String(trimmedLine ?? '').trim())
  if (m == null) return null
  const orientation: DocPageOrientation = m[1].toLowerCase() === 'landscape' ? 'landscape' : 'portrait'
  const paperSize: DocPaperSize | undefined = m[2] != null
    ? (m[2].toUpperCase() === 'A3' ? 'A3' : 'A4')
    : undefined
  return paperSize != null ? { orientation, paperSize } : { orientation }
}

/**
 * 格式化 HTML 分节指令注释：
 *  - 未传 `paperSize` 时输出既有 `<!-- orientation: landscape|portrait -->`；
 *  - 传入 `paperSize` 时输出 `<!-- orientation: landscape|portrait; size: A3|A4 -->`。
 */
export function formatSectionDirectiveComment(
  orientation: DocPageOrientation,
  paperSize?: DocPaperSize,
): string {
  const ori = normalizeDocOrientation(orientation)
  if (paperSize == null) return '<!-- orientation: ' + ori + ' -->'
  return '<!-- orientation: ' + ori + '; size: ' + normalizeDocPaperSize(paperSize) + ' -->'
}

/**
 * 生成纸页右上角页码胶囊的幅面后缀（与配套材料现有 `第 1 页（横向）` 口径一致）：
 *  - 默认 A4 纵向且与基准一致时返回 `''`；
 *  - 仅横向（A4 横）返回 `'（横向）'`；
 *  - 仅 A3 纵向返回 `'（A3）'`；
 *  - A3 横向返回 `'（A3 横向）'`；
 *  - 全局基准为横向而本页切为纵向时，返回 `'（纵向）'` 或 `'（' + paperSize + ' 纵向）'`；
 *  - 全局基准为 A3 而本页切为 A4 时，返回 `'（A4）'` 或 `'（A4 横向）'`。
 */
export function formatPageBadgeSuffix(
  paperSize: DocPaperSize,
  orientation: DocPageOrientation,
  baseSize: DocPaperSize = 'A4',
  baseOri: DocPageOrientation = 'portrait',
): string {
  const ps = normalizeDocPaperSize(paperSize)
  const ori = normalizeDocOrientation(orientation)
  const bPs = normalizeDocPaperSize(baseSize)
  const bOri = normalizeDocOrientation(baseOri)
  if (ps === 'A4' && ori === 'portrait' && bPs === 'A4' && bOri === 'portrait') return ''
  if (ps === bPs && ori === bOri) {
    if (ps === 'A4' && ori === 'landscape') return '（横向）'
    if (ps === 'A3' && ori === 'portrait') return '（A3）'
    if (ps === 'A3' && ori === 'landscape') return '（A3 横向）'
    return ''
  }
  if (bOri === 'landscape' && ori === 'portrait') {
    return ps !== bPs || ps === 'A3' ? '（' + ps + ' 纵向）' : '（纵向）'
  }
  if (bPs === 'A3' && ps === 'A4') {
    return ori === 'landscape' ? '（A4 横向）' : '（A4）'
  }
  if (ps === 'A3') return ori === 'landscape' ? '（A3 横向）' : '（A3）'
  if (ori === 'landscape') return '（横向）'
  return ''
}
