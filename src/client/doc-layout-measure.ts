/**
 * 浏览器离屏真实 DOM 度量与段落逐行切分引擎（纯 TypeScript，零第三方依赖，Node 单测环境高精度确定性回退）。
 *
 * 职责：
 *  1. 段落逐行排版、行内富文本词法与跨页切分（原 `blockparse.ts` 尾部迁移沉淀于此，对外 API 100% 兼容）；
 *  2. 浏览器同版心 `.sw-a4-paper` 离屏单例宿主：
 *     - `measureTableRowsDom`：按真实 `<colgroup>`、边框预设、单元格合并/字号/行高一次性读取各行真实 DOM 像素高度（带 LRU 缓存）；
 *     - `measureHeadingDom`：真实标题高度测量（带 LRU 缓存）；
 *     - `measureParaHeightDom` / `measureAndSplitParaDom`：真实段落像素高度测量 + DOM `Range` 二分查找跨页精确切点并自动闭合/续开富文本标签；
 *  3. 无 `document` 的 Node 环境下自动回退至同源列宽 + `layoutParaLines` 精确估算。
 */
import {
  COMPACT_TABLE_CELL_MAR_PT,
  computeAutoTableColWidthsCm,
  DOC_METRICS_CM_TO_PX,
  DOC_METRICS_PT_TO_PX,
  STANDARD_TABLE_CELL_MAR_PT,
  TABLE_ROW_SPLIT_MIN_LINES,
  tableCellPaddingCss,
  wordAutoLineHeightValue,
} from '../doc-metrics.ts'
import type { TableCellBorders, TableCellSpec, TableColAlign } from '../tablemerge.js'
import type { TableStylePreset } from '../ooxml.js'

const PT_PX = DOC_METRICS_PT_TO_PX
const CM_PX = DOC_METRICS_CM_TO_PX

const ASCII_TOKEN_CHAR_RE = /[A-Za-z0-9_+./%-]/
/** Word 标准中文避头标点（严禁出现在行首，即下一页 rest 首字不得为这些字符） */
const KINSOKU_NO_LINE_START_RE = /^[，。、；：！？）》”’】〕〉」』〗｝.,;:!?\])}%‰℃°·…—～]$/
/** Word 标准中文避尾标点（严禁出现在行尾，即当前页 first 末字不得为这些字符） */
const KINSOKU_NO_LINE_END_RE = /^[（《“‘【〔〈「『〖｛([{\u00a5￥$#]$/
/** 中西文/汉数自动微间距字符集（对齐 OOXML autoSpaceDE / autoSpaceDN） */
const CJK_CHAR_RE = /[\u3400-\u9fff\uf900-\ufaff]/
const LATIN_DIGIT_RE = /[A-Za-z0-9]/

function effectiveAtomAdvancePx(
  atoms: readonly ParaAtom[],
  widths: readonly number[],
  idx: number,
  lineStart: number,
  safeFontPx: number,
): number {
  let w = widths[idx]
  if (idx > lineStart) {
    const prevCh = atoms[idx - 1].ch
    const ch = atoms[idx].ch
    if (
      (CJK_CHAR_RE.test(prevCh) && LATIN_DIGIT_RE.test(ch))
      || (LATIN_DIGIT_RE.test(prevCh) && CJK_CHAR_RE.test(ch))
    ) {
      w += 0.125 * safeFontPx
    }
  }
  return w
}

const DEFAULT_MEASURE_FONT_FAMILY = '"Times New Roman","SimSun","宋体","Noto Serif SC",serif'

export interface ParaMeasureOpts {
  /** 当前段落生效 CSS font-family（传入 2D Canvas measureText） */
  fontFamily?: string
  /** 当前段落生效字号（pt）；省略时按 fontSizePx 换算 */
  fontSizePt?: number
  /** 切分后当前页首段至少保留行数（默认 2 保持向后兼容；合稿正文页对齐 OOXML `<w:widowControl w:val="0"/>` 时显式传 1） */
  minFirstLines?: number
  /** 切分后续段至少保留行数（默认 2 行；表格单元格及合稿正文页对齐 `<w:widowControl w:val="0"/>` 时显式传 1） */
  minRestLines?: number
  /** 可选自定义单字测宽回调（用于单测注入或外部字体度量） */
  measureWidthPx?: (ch: string, style: { bold: boolean; italic: boolean; fontSizePx: number; fontFamily: string }) => number
}

export interface ParaVisualLine {
  startAtom: number
  endAtom: number
  nextStartAtom: number
  widthPx: number
  contentW: number
}

export interface ParaSplitResult {
  first: string
  rest: string
  /** 本次切分在原始输入 text 中的起始偏移增量（对应 rest 主体在原文中的位置，不含合成续开标签） */
  rawAdvance: number
  /** 本次切分在可见纯文本中的字符偏移增量（精确对齐 paraCharOffset 光标定位与高亮） */
  plainAdvance: number
}

interface ParaOpenTagFrame {
  openTag: string
  closeTag: string
  openRawStart: number
  openRawEnd: number
  closeRawStart: number
  closeRawEnd: number
}

export interface ParaAtom {
  ch: string
  rawStart: number
  rawEnd: number
  bold: boolean
  italic: boolean
  underline?: boolean
  strike?: boolean
  code?: boolean
  openStack: readonly ParaOpenTagFrame[]
}

let cachedMeasureCtx: CanvasRenderingContext2D | null | undefined
const CANVAS_CHAR_WIDTH_CACHE = new Map<string, number>()
const CANVAS_CHAR_WIDTH_CACHE_MAX = 8192

function getMeasureCanvasCtx(): CanvasRenderingContext2D | null {
  if (cachedMeasureCtx !== undefined) return cachedMeasureCtx
  if (typeof document === 'undefined' || typeof document.createElement !== 'function') {
    cachedMeasureCtx = null
    return null
  }
  try {
    const canvas = document.createElement('canvas')
    cachedMeasureCtx = canvas.getContext('2d')
  } catch {
    cachedMeasureCtx = null
  }
  return cachedMeasureCtx
}

/**
 * Node / 无 Canvas 环境下的校准字宽估算（无 1.02× 虚高膨胀系数）：
 *  - 汉字与全角标点精确按 1.0 × fontSizePx（与 OOXML `doNotCompress` / CSS `text-spacing-trim: space-all` 同源）；
 *  - 西文槽位弯引号 `“`/`”`（0.44em）、`‘`/`’`（0.33em）及 ASCII 字符按 `Times New Roman` 实测比例校准。
 */
export function fallbackMeasureCharWidthPx(ch: string, fontSizePx: number, bold = false): number {
  if (ch === '') return 0
  const code = ch.charCodeAt(0)
  if (code === 0x201c || code === 0x201d) return 0.44 * (bold ? 1.04 : 1) * fontSizePx
  if (code === 0x2018 || code === 0x2019) return 0.33 * (bold ? 1.04 : 1) * fontSizePx
  if (code > 255) return fontSizePx
  let ratio = 0.52
  if (ch === ' ') ratio = 0.26
  else if (ch === '\t') ratio = 2.0
  else if ("ilIj.,:;!|'".includes(ch)) ratio = 0.28
  else if ('frt()[]"'.includes(ch) || ch === '`') ratio = 0.34
  else if ((code >= 48 && code <= 57) || '+-=/\\'.includes(ch)) ratio = 0.5
  else if (ch === 'm' || ch === 'w') ratio = 0.78
  else if (ch === 'M' || ch === 'W') ratio = 0.88
  else if (ch === '%') ratio = 0.83
  else if (code >= 97 && code <= 122) ratio = 0.46
  else if (code >= 65 && code <= 90) ratio = 0.66
  return ratio * (bold ? 1.04 : 1) * fontSizePx
}

function measureAtomWidthPx(
  atom: ParaAtom,
  fontSizePx: number,
  fontFamily: string,
  fontSizePt: number | undefined,
  customMeasure: ParaMeasureOpts['measureWidthPx'],
  ctx: CanvasRenderingContext2D | null,
): number {
  if (atom.ch === '\n') return 0
  if (customMeasure != null) {
    const w = customMeasure(atom.ch, {
      bold: atom.bold,
      italic: atom.italic,
      fontSizePx,
      fontFamily,
    })
    return Number.isFinite(w) && w >= 0 ? w : fallbackMeasureCharWidthPx(atom.ch, fontSizePx, atom.bold)
  }
  if (ctx != null) {
    const sizeSpec = fontSizePt != null && Number.isFinite(fontSizePt) && fontSizePt > 0
      ? String(fontSizePt) + 'pt'
      : String(fontSizePx) + 'px'
    const fontSpec = `${atom.italic ? 'italic ' : ''}${atom.bold ? '700 ' : '400 '}${sizeSpec} ${fontFamily}`
    const cacheKey = fontSpec + '\0' + atom.ch
    let w = CANVAS_CHAR_WIDTH_CACHE.get(cacheKey)
    if (w == null) {
      if (ctx.font !== fontSpec) ctx.font = fontSpec
      const measured = ctx.measureText(atom.ch).width
      w = Number.isFinite(measured) && measured >= 0
        ? measured
        : fallbackMeasureCharWidthPx(atom.ch, fontSizePx, atom.bold)
      if (CANVAS_CHAR_WIDTH_CACHE.size >= CANVAS_CHAR_WIDTH_CACHE_MAX) CANVAS_CHAR_WIDTH_CACHE.clear()
      CANVAS_CHAR_WIDTH_CACHE.set(cacheKey, w)
    }
    return w
  }
  return fallbackMeasureCharWidthPx(atom.ch, fontSizePx, atom.bold)
}

function findClosingHtmlTagRange(
  src: string,
  from: number,
  end: number,
  tagName: string,
): { closeStart: number; closeEnd: number; closeTag: string } | null {
  const openRe = new RegExp(`^<${tagName}\\b[^>]*>`, 'i')
  const closeRe = new RegExp(`^<\\/${tagName}\\s*>`, 'i')
  let depth = 1
  let i = from
  while (i < end) {
    if (src[i] === '<') {
      const slice = src.slice(i, end)
      const cm = closeRe.exec(slice)
      if (cm != null) {
        depth -= 1
        if (depth === 0) return { closeStart: i, closeEnd: i + cm[0].length, closeTag: cm[0] }
        i += cm[0].length
        continue
      }
      const om = openRe.exec(slice)
      if (om != null && !om[0].endsWith('/>')) {
        depth += 1
        i += om[0].length
        continue
      }
    }
    i += 1
  }
  return null
}

function findClosingZhuTagRange(
  src: string,
  from: number,
  end: number,
  kind: 'bold' | 'color',
): { closeStart: number; closeEnd: number; closeTag: string } | null {
  const openRe = kind === 'bold'
    ? /^[〖【]粗[〗】]/
    : /^[〖【]色[:：]\s*[^〗】]+[〗】]/
  const closeRe = kind === 'bold'
    ? /^[〖【][\/／]粗[〗】]/
    : /^[〖【][\/／]色[〗】]/
  let depth = 1
  let i = from
  while (i < end) {
    const ch = src[i]
    if (ch === '〖' || ch === '【') {
      const slice = src.slice(i, end)
      const cm = closeRe.exec(slice)
      if (cm != null) {
        depth -= 1
        if (depth === 0) return { closeStart: i, closeEnd: i + cm[0].length, closeTag: cm[0] }
        i += cm[0].length
        continue
      }
      const om = openRe.exec(slice)
      if (om != null) {
        depth += 1
        i += om[0].length
        continue
      }
    }
    i += 1
  }
  return null
}

function findClosingMdDelim(src: string, from: number, end: number, token: string): number {
  let i = from
  while (i < end) {
    if (src[i] === '\\' && i + 1 < end) { i += 2; continue }
    if (src[i] === '`' && src[i + 1] !== '`') {
      const lineEnd = src.indexOf('\n', i + 1)
      const limit = lineEnd === -1 ? end : Math.min(end, lineEnd)
      const closeTick = src.indexOf('`', i + 1)
      if (closeTick > i + 1 && closeTick < limit && !src.slice(i + 1, closeTick).includes('\r')) {
        i = closeTick + 1
        continue
      }
    }
    if (i + token.length <= end && src.startsWith(token, i)) {
      if (token === '*' && src[i + 1] === '*' && src[i + 2] !== '*') { i += 2; continue }
      if (i > from) return i
    }
    i += 1
  }
  return -1
}

function parseParaAtomsRange(
  src: string,
  start: number,
  end: number,
  bold: boolean,
  italic: boolean,
  underline: boolean,
  strike: boolean,
  stack: readonly ParaOpenTagFrame[],
  out: ParaAtom[],
): void {
  let i = start
  while (i < end) {
    const ch = src[i]
    // 单反引号行内代码（不跨行，内容字面保留）
    if (ch === '`' && src[i + 1] !== '`') {
      const lineEnd = src.indexOf('\n', i + 1)
      const limit = lineEnd === -1 ? end : Math.min(end, lineEnd)
      const close = src.indexOf('`', i + 1)
      if (close > i + 1 && close < limit && !src.slice(i + 1, close).includes('\r')) {
        const frame: ParaOpenTagFrame = {
          openTag: '`',
          closeTag: '`',
          openRawStart: i,
          openRawEnd: i + 1,
          closeRawStart: close,
          closeRawEnd: close + 1,
        }
        const nextStack = [...stack, frame]
        for (let k = i + 1; k < close; k += 1) {
          out.push({ ch: src[k], rawStart: k, rawEnd: k + 1, bold, italic, underline, strike, code: true, openStack: nextStack })
        }
        i = close + 1
        continue
      }
    }
    // 反斜杠转义（\* \_ \~ \\ \< \>）
    if (ch === '\\' && i + 1 < end && '*_~\\<>'.includes(src[i + 1])) {
      out.push({ ch: src[i + 1], rawStart: i, rawEnd: i + 2, bold, italic, underline, strike, openStack: stack })
      i += 2
      continue
    }
    // 〖粗〗…〖/粗〗 / 【粗】…【/粗】 / 〖色:...〗…〖/色〗
    if (ch === '〖' || ch === '【') {
      const slice = src.slice(i, end)
      const bm = /^[〖【]粗[〗】]/.exec(slice)
      if (bm != null) {
        const close = findClosingZhuTagRange(src, i + bm[0].length, end, 'bold')
        if (close != null) {
          const frame: ParaOpenTagFrame = {
            openTag: bm[0],
            closeTag: close.closeTag,
            openRawStart: i,
            openRawEnd: i + bm[0].length,
            closeRawStart: close.closeStart,
            closeRawEnd: close.closeEnd,
          }
          parseParaAtomsRange(src, frame.openRawEnd, close.closeStart, true, italic, underline, strike, [...stack, frame], out)
          i = close.closeEnd
          continue
        }
      }
      const cm = /^[〖【]色[:：]\s*[^〗】]+[〗】]/.exec(slice)
      if (cm != null) {
        const close = findClosingZhuTagRange(src, i + cm[0].length, end, 'color')
        if (close != null) {
          const frame: ParaOpenTagFrame = {
            openTag: cm[0],
            closeTag: close.closeTag,
            openRawStart: i,
            openRawEnd: i + cm[0].length,
            closeRawStart: close.closeStart,
            closeRawEnd: close.closeEnd,
          }
          parseParaAtomsRange(src, frame.openRawEnd, close.closeStart, bold, italic, underline, strike, [...stack, frame], out)
          i = close.closeEnd
          continue
        }
      }
    }
    // HTML 行内格式标签（<span> / <u> / <s> / <del> / <strike> / <b> / <strong> / <i> / <em>）
    if (ch === '<') {
      const slice = src.slice(i, end)
      const hm = /^<(span|u|s|del|strike|b|strong|i|em)\b[^>]*>/i.exec(slice)
      if (hm != null && !hm[0].endsWith('/>')) {
        const tagLower = hm[1].toLowerCase()
        const close = findClosingHtmlTagRange(src, i + hm[0].length, end, tagLower)
        if (close != null) {
          const frame: ParaOpenTagFrame = {
            openTag: hm[0],
            closeTag: close.closeTag,
            openRawStart: i,
            openRawEnd: i + hm[0].length,
            closeRawStart: close.closeStart,
            closeRawEnd: close.closeEnd,
          }
          const nextBold = bold || tagLower === 'b' || tagLower === 'strong'
          const nextItalic = italic || tagLower === 'i' || tagLower === 'em'
          const nextUnderline = underline || tagLower === 'u'
          const nextStrike = strike || tagLower === 's' || tagLower === 'del' || tagLower === 'strike'
          parseParaAtomsRange(src, frame.openRawEnd, close.closeStart, nextBold, nextItalic, nextUnderline, nextStrike, [...stack, frame], out)
          i = close.closeEnd
          continue
        }
      }
    }
    // **加粗**
    if (i + 2 <= end && src.startsWith('**', i)) {
      const close = findClosingMdDelim(src, i + 2, end, '**')
      if (close > i + 2) {
        const frame: ParaOpenTagFrame = {
          openTag: '**',
          closeTag: '**',
          openRawStart: i,
          openRawEnd: i + 2,
          closeRawStart: close,
          closeRawEnd: close + 2,
        }
        parseParaAtomsRange(src, i + 2, close, true, italic, underline, strike, [...stack, frame], out)
        i = close + 2
        continue
      }
    }
    // __下划线__
    if (i + 2 <= end && src.startsWith('__', i)) {
      const close = findClosingMdDelim(src, i + 2, end, '__')
      if (close > i + 2) {
        const frame: ParaOpenTagFrame = {
          openTag: '__',
          closeTag: '__',
          openRawStart: i,
          openRawEnd: i + 2,
          closeRawStart: close,
          closeRawEnd: close + 2,
        }
        parseParaAtomsRange(src, i + 2, close, bold, italic, true, strike, [...stack, frame], out)
        i = close + 2
        continue
      }
    }
    // ~~删除线~~
    if (i + 2 <= end && src.startsWith('~~', i)) {
      const close = findClosingMdDelim(src, i + 2, end, '~~')
      if (close > i + 2) {
        const frame: ParaOpenTagFrame = {
          openTag: '~~',
          closeTag: '~~',
          openRawStart: i,
          openRawEnd: i + 2,
          closeRawStart: close,
          closeRawEnd: close + 2,
        }
        parseParaAtomsRange(src, i + 2, close, bold, italic, underline, true, [...stack, frame], out)
        i = close + 2
        continue
      }
    }
    // *斜体*
    if (ch === '*' && src[i + 1] !== '*') {
      const close = findClosingMdDelim(src, i + 1, end, '*')
      if (close > i + 1) {
        const frame: ParaOpenTagFrame = {
          openTag: '*',
          closeTag: '*',
          openRawStart: i,
          openRawEnd: i + 1,
          closeRawStart: close,
          closeRawEnd: close + 1,
        }
        parseParaAtomsRange(src, i + 1, close, bold, true, underline, strike, [...stack, frame], out)
        i = close + 1
        continue
      }
    }
    out.push({ ch, rawStart: i, rawEnd: i + 1, bold, italic, underline, strike, openStack: stack })
    i += 1
  }
}

export function parseParaAtoms(text: string): ParaAtom[] {
  const out: ParaAtom[] = []
  parseParaAtomsRange(text, 0, text.length, false, false, false, false, [], out)
  return out
}

/**
 * 按给定可见原子切点切分富文本段落，自动在 `first` 末尾补齐闭合标签、在 `rest` 开头续开相同标签。
 */
export function splitParaAtAtomIndex(
  text: string,
  atoms: readonly ParaAtom[],
  firstEndAtom: number,
  initialRestStartAtom = firstEndAtom,
): ParaSplitResult | null {
  let restStartAtom = initialRestStartAtom
  while (restStartAtom < atoms.length && atoms[restStartAtom].ch === '\n') {
    restStartAtom += 1
  }
  if (firstEndAtom <= 0 || restStartAtom >= atoms.length) return null

  const lastFirst = atoms[firstEndAtom - 1]
  const firstRest = atoms[restStartAtom]
  const firstStack = lastFirst.openStack
  const restStack = firstRest.openStack

  let firstRawEnd: number
  let restRawStart: number
  let closeSuffix: string
  let reopenPrefix: string

  if (restStartAtom === firstEndAtom) {
    const restOpenStarts = new Set(restStack.map((f) => f.openRawStart))
    const commonStack = firstStack.filter((f) => restOpenStarts.has(f.openRawStart))
    const commonStarts = new Set(commonStack.map((f) => f.openRawStart))

    firstRawEnd = lastFirst.rawEnd
    for (const f of firstStack) {
      if (!commonStarts.has(f.openRawStart) && f.closeRawEnd > firstRawEnd) {
        firstRawEnd = f.closeRawEnd
      }
    }
    restRawStart = firstRest.rawStart
    for (const f of restStack) {
      if (!commonStarts.has(f.openRawStart) && f.openRawStart < restRawStart) {
        restRawStart = f.openRawStart
      }
    }
    closeSuffix = commonStack.slice().reverse().map((f) => f.closeTag).join('')
    reopenPrefix = commonStack.map((f) => f.openTag).join('')
  } else {
    const nlStart = atoms[firstEndAtom].rawStart
    const nlEnd = atoms[restStartAtom - 1].rawEnd
    firstRawEnd = lastFirst.rawEnd
    const openForFirst: ParaOpenTagFrame[] = []
    for (const f of firstStack) {
      if (f.closeRawEnd <= nlStart) {
        if (f.closeRawEnd > firstRawEnd) firstRawEnd = f.closeRawEnd
      } else {
        openForFirst.push(f)
      }
    }
    restRawStart = firstRest.rawStart
    const reopenForRest: ParaOpenTagFrame[] = []
    for (const f of restStack) {
      if (f.openRawStart >= nlEnd) {
        if (f.openRawStart < restRawStart) restRawStart = f.openRawStart
      } else {
        reopenForRest.push(f)
      }
    }
    closeSuffix = openForFirst.slice().reverse().map((f) => f.closeTag).join('')
    reopenPrefix = reopenForRest.map((f) => f.openTag).join('')
  }

  const firstHead = text.slice(0, firstRawEnd).replace(/[ \t]+$/, '')
  const first = firstHead + closeSuffix
  const rest = reopenPrefix + text.slice(restRawStart)
  if (first.trim() === '' || rest.trim() === '') return null
  return {
    first,
    rest,
    rawAdvance: restRawStart,
    plainAdvance: restStartAtom,
  }
}

export const PARA_LAYOUT_CACHE_MAX = 80_000
const PARA_LAYOUT_CACHE_EVICT_BATCH = 10_000
const PARA_LAYOUT_CACHE = new Map<string, readonly ParaVisualLine[]>()

function buildParaLayoutCacheKey(
  text: string,
  contentW: number,
  fontSizePx: number,
  firstIndentChars: number,
  opts?: ParaMeasureOpts,
): string {
  const safeFontPx = Number.isFinite(fontSizePx) && fontSizePx > 0 ? fontSizePx : 16
  const safeContentW = Math.max(safeFontPx * 1.5, Number.isFinite(contentW) ? contentW : 604)
  const safeIndent = Math.max(0, Number.isFinite(firstIndentChars) ? firstIndentChars : 0)
  const fontFamily = opts?.fontFamily != null && opts.fontFamily.trim() !== ''
    ? opts.fontFamily
    : DEFAULT_MEASURE_FONT_FAMILY
  const fontSizePt = opts?.fontSizePt != null && Number.isFinite(opts.fontSizePt) && opts.fontSizePt > 0
    ? String(opts.fontSizePt)
    : ''
  return `${safeContentW}|${safeFontPx}|${safeIndent}|${fontSizePt}|${fontFamily}\0${text}`
}

function getCachedParaLayoutLines(
  text: string,
  contentW: number,
  fontSizePx: number,
  firstIndentChars: number,
  opts?: ParaMeasureOpts,
): readonly ParaVisualLine[] {
  if (opts?.measureWidthPx != null) {
    return layoutParaAtoms(parseParaAtoms(text), contentW, fontSizePx, firstIndentChars, opts)
  }
  const key = buildParaLayoutCacheKey(text, contentW, fontSizePx, firstIndentChars, opts)
  const cached = PARA_LAYOUT_CACHE.get(key)
  if (cached != null) return cached
  const computed = layoutParaAtoms(parseParaAtoms(text), contentW, fontSizePx, firstIndentChars, opts)
  if (PARA_LAYOUT_CACHE.size >= PARA_LAYOUT_CACHE_MAX) {
    let removed = 0
    for (const oldKey of PARA_LAYOUT_CACHE.keys()) {
      PARA_LAYOUT_CACHE.delete(oldKey)
      removed += 1
      if (removed >= PARA_LAYOUT_CACHE_EVICT_BATCH) break
    }
  }
  PARA_LAYOUT_CACHE.set(key, computed)
  return computed
}

/**
 * 按真实富文本可见 Run、Canvas（或校准无膨胀系数 Node 回退）字宽与 Word 标准 `<w:kinsoku/>` 避头尾规则逐行排版。
 * 供 `estimateParaLines` 与 `splitParaAtLines` 同源复用，确保行数估算与跨页断行 100% 一致。
 */
export function layoutParaLines(
  text: string,
  contentW: number,
  fontSizePx: number,
  firstIndentChars: number,
  opts?: ParaMeasureOpts,
): ParaVisualLine[] {
  const lines = getCachedParaLayoutLines(text, contentW, fontSizePx, firstIndentChars, opts)
  return opts?.measureWidthPx != null ? (lines as ParaVisualLine[]) : lines.slice()
}

function layoutParaAtoms(
  atoms: readonly ParaAtom[],
  contentW: number,
  fontSizePx: number,
  firstIndentChars: number,
  opts?: ParaMeasureOpts,
): ParaVisualLine[] {
  const safeFontPx = Number.isFinite(fontSizePx) && fontSizePx > 0 ? fontSizePx : 16
  const safeContentW = Math.max(safeFontPx * 1.5, Number.isFinite(contentW) ? contentW : 604)
  if (atoms.length === 0) {
    return [{ startAtom: 0, endAtom: 0, nextStartAtom: 0, widthPx: 0, contentW: safeContentW }]
  }
  const fontFamily = opts?.fontFamily != null && opts.fontFamily.trim() !== ''
    ? opts.fontFamily
    : DEFAULT_MEASURE_FONT_FAMILY
  const fontSizePt = opts?.fontSizePt
  const customMeasure = opts?.measureWidthPx
  const ctx = customMeasure == null ? getMeasureCanvasCtx() : null

  const widths = new Array<number>(atoms.length)
  for (let i = 0; i < atoms.length; i += 1) {
    widths[i] = measureAtomWidthPx(atoms[i], safeFontPx, fontFamily, fontSizePt, customMeasure, ctx)
  }

  const lines: ParaVisualLine[] = []
  let lineStart = 0
  let lineIdx = 0

  while (lineStart < atoms.length) {
    const indentPx = lineIdx === 0 ? Math.max(0, firstIndentChars) * safeFontPx : 0
    let widthPx = indentPx
    let i = lineStart
    let broke = false

    while (i < atoms.length) {
      if (atoms[i].ch === '\n') {
        lines.push({
          startAtom: lineStart,
          endAtom: i,
          nextStartAtom: i + 1,
          widthPx,
          contentW: safeContentW,
        })
        lineStart = i + 1
        lineIdx += 1
        broke = true
        break
      }
      const w = effectiveAtomAdvancePx(atoms, widths, i, lineStart, safeFontPx)
      if (i > lineStart && widthPx + w > safeContentW + 0.01) {
        let cut = i
        // 1. ASCII 连续词/数字/表达式边界保护（如 2026、98.5%、1+10+N）
        if (
          cut > lineStart
          && ASCII_TOKEN_CHAR_RE.test(atoms[cut - 1].ch)
          && ASCII_TOKEN_CHAR_RE.test(atoms[cut].ch)
        ) {
          let back = cut
          while (back > lineStart && ASCII_TOKEN_CHAR_RE.test(atoms[back - 1].ch)) back -= 1
          if (back > lineStart) cut = back
        }
        // 2. Word 标准 <w:kinsoku/> 避头禁则：禁止行首出现结束标点，仅精确微调 1 字（或紧邻 ASCII 短词）
        let headSteps = 0
        while (
          headSteps < 2
          && cut > lineStart + 1
          && KINSOKU_NO_LINE_START_RE.test(atoms[cut].ch)
        ) {
          cut -= 1
          headSteps += 1
          if (
            cut > lineStart
            && ASCII_TOKEN_CHAR_RE.test(atoms[cut - 1].ch)
            && ASCII_TOKEN_CHAR_RE.test(atoms[cut].ch)
          ) {
            let back = cut
            while (back > lineStart && ASCII_TOKEN_CHAR_RE.test(atoms[back - 1].ch)) back -= 1
            if (back > lineStart) cut = back
          }
        }
        // 3. Word 标准 <w:kinsoku/> 避尾禁则：禁止行尾出现起始标点，仅精确微调 1 字
        let tailSteps = 0
        while (
          tailSteps < 2
          && cut > lineStart + 1
          && KINSOKU_NO_LINE_END_RE.test(atoms[cut - 1].ch)
        ) {
          cut -= 1
          tailSteps += 1
        }

        let actualW = indentPx
        for (let k = lineStart; k < cut; k += 1) {
          actualW += effectiveAtomAdvancePx(atoms, widths, k, lineStart, safeFontPx)
        }
        lines.push({
          startAtom: lineStart,
          endAtom: cut,
          nextStartAtom: cut,
          widthPx: actualW,
          contentW: safeContentW,
        })
        lineStart = cut
        lineIdx += 1
        broke = true
        break
      }
      widthPx += w
      i += 1
    }

    if (!broke) {
      lines.push({
        startAtom: lineStart,
        endAtom: atoms.length,
        nextStartAtom: atoms.length,
        widthPx,
        contentW: safeContentW,
      })
      break
    }
  }

  return lines.length > 0
    ? lines
    : [{ startAtom: 0, endAtom: 0, nextStartAtom: 0, widthPx: 0, contentW: safeContentW }]
}

/**
 * 估算段落视觉行数：剥离全部不可见行内标记，按真实富文本 Run 逐字测量（浏览器走 2D Canvas measureText，Node 走无膨胀校准表）。
 */
export function estimateParaLines(
  text: string,
  contentW: number,
  fontSizePx: number,
  firstIndentChars: number,
  opts?: ParaMeasureOpts,
): number {
  return getCachedParaLayoutLines(text, contentW, fontSizePx, firstIndentChars, opts).length
}

/**
 * 按当前页可容纳行数（maxLines >= minFirstLines，默认 2）精确满行切分长段落：
 *  - 先解析全部行内格式标记（`**`、`*`、`〖粗〗`、`<u>`、`<s>`、`<span style="color:...">` 等），绝不把不可见标签计入字宽；
 *  - 切点落在行内格式内部时，自动在 `first` 末尾补齐闭合标签、在 `rest` 开头续开相同标签，绝不整串回退；
 *  - 严格遵守 Word `<w:kinsoku/>` 单字避头尾与 ASCII 连续词边界保护，不提前前溯 1~4 字断句；
 *  - 返回 `rawAdvance` 与 `plainAdvance` 供分页续段精确维护 `paraCharOffset`；
 *  - 孤行控制阈值可配（默认 `minFirstLines = 2`、`minRestLines = 2`；合稿正文页对齐 `<w:widowControl w:val="0"/>` 时显式传 1）：
 *    若按 `maxLines` 切分后 `rest < minRestLines` 且可回退，自动回退重切。
 */
export function splitParaAtLines(
  text: string,
  maxLines: number,
  contentW: number,
  fontSizePx: number,
  firstIndentChars: number,
  opts?: ParaMeasureOpts,
): ParaSplitResult | null {
  const minFirst = Math.max(1, opts?.minFirstLines ?? 2)
  if (maxLines < minFirst) return null
  const minRest = Math.max(1, opts?.minRestLines ?? 2)
  const atoms = parseParaAtoms(text)
  if (atoms.length === 0) return null
  const lines = layoutParaAtoms(atoms, contentW, fontSizePx, firstIndentChars, opts)
  if (lines.length <= maxLines) return null

  let targetLines = maxLines
  if (lines.length - targetLines < minRest) {
    const deficit = minRest - (lines.length - targetLines)
    if (targetLines - deficit >= minFirst && lines.length >= minFirst + minRest) targetLines -= deficit
    else return null
  }
  if (targetLines < minFirst || lines.length - targetLines < minRest) return null

  const buildAtLine = (lineCount: number): ParaSplitResult | null => {
    const splitLine = lines[lineCount - 1]
    if (splitLine == null) return null
    return splitParaAtAtomIndex(text, atoms, splitLine.endAtom, splitLine.nextStartAtom)
  }

  const res = buildAtLine(targetLines)
  if (res != null) return res
  if (targetLines > minFirst) return buildAtLine(targetLines - 1)
  return null
}

/* ================================ 浏览器离屏真实 DOM 测量器 ================================ */

let offscreenHost: HTMLDivElement | null = null
let offscreenStage: HTMLDivElement | null = null
let offscreenDoc: Document | null = null
let offscreenUsesShadow = false

const PARA_PROTO_CACHE = new Map<string, HTMLDivElement>()
const HEADING_PROTO_CACHE = new Map<string, HTMLDivElement>()
const PROTO_CACHE_MAX = 64

const OFFSCREEN_SHADOW_CSS = [
  ':host,.sw-a4-paper{line-break:strict;text-justify:inter-ideograph;font-kerning:normal;text-autospace:normal;text-spacing-trim:space-all;box-sizing:border-box}',
  '.sw-lm-stage{margin:0;padding:0;box-sizing:border-box}',
  '.sw-ap-p{box-sizing:border-box;margin:0;padding:0;white-space:pre-wrap;overflow-wrap:anywhere;text-align:left;text-align-last:auto}',
  '.sw-ap-h{box-sizing:border-box;margin:0;padding:0;white-space:pre-wrap;overflow-wrap:anywhere}',
  '.sw-ap-tbl{border-collapse:collapse;box-sizing:border-box;width:100%}',
  `.sw-ap-tbl th,.sw-ap-tbl td{padding:${tableCellPaddingCss(false)};vertical-align:middle;word-break:break-word;white-space:pre-wrap;border:1px solid #000}`,
  '.sw-ap-tbl th{font-weight:700}',
  `.sw-ap-tbl.borderless th,.sw-ap-tbl.borderless td{padding:${tableCellPaddingCss(true)};border:none}`,
  '.sw-ap-tbl.threeline th,.sw-ap-tbl.threeline td{border:none}',
  '.sw-ap-tbl.threeline th{border-bottom:1px solid #000}',
].join('')

export const TABLE_MEASURE_CACHE_MAX = 8_000
export const HEADING_MEASURE_CACHE_MAX = 20_000
export const PARA_MEASURE_CACHE_MAX = 80_000
export const PARA_SPLIT_CACHE_MAX = 20_000

const TABLE_MEASURE_CACHE = new Map<string, TableRowMeasureResult>()
const HEADING_MEASURE_CACHE = new Map<string, number>()
const PARA_MEASURE_CACHE = new Map<string, number>()
const PARA_SPLIT_CACHE = new Map<string, (ParaSplitResult & { firstHeightPx?: number }) | null>()

function lruGet<V>(map: Map<string, V>, key: string): V | undefined {
  const val = map.get(key)
  if (val !== undefined) {
    map.delete(key)
    map.set(key, val)
  }
  return val
}

function lruSet<V>(map: Map<string, V>, key: string, val: V, max: number): void {
  if (map.has(key)) map.delete(key)
  else if (map.size >= max) {
    const oldest = map.keys().next().value
    if (oldest !== undefined) map.delete(oldest)
  }
  map.set(key, val)
}

/** 清理离屏 DOM 测量与段落折行缓存（供单测或字体变更时主动失效） */
export function clearLayoutMeasureCaches(): void {
  TABLE_MEASURE_CACHE.clear()
  HEADING_MEASURE_CACHE.clear()
  PARA_MEASURE_CACHE.clear()
  PARA_SPLIT_CACHE.clear()
  PARA_LAYOUT_CACHE.clear()
  PARA_PROTO_CACHE.clear()
  HEADING_PROTO_CACHE.clear()
}

/** 返回离屏 DOM 测量与段落折行各 LRU 缓存当前条数（供监控与单测校验） */
export function getLayoutMeasureCacheStats(): {
  table: number
  heading: number
  para: number
  paraSplit: number
  paraLayout: number
} {
  return {
    table: TABLE_MEASURE_CACHE.size,
    heading: HEADING_MEASURE_CACHE.size,
    para: PARA_MEASURE_CACHE.size,
    paraSplit: PARA_SPLIT_CACHE.size,
    paraLayout: PARA_LAYOUT_CACHE.size,
  }
}

export interface ParaMeasureKeyInput {
  contentW: number
  fontFamily: string
  fontSizePt: number
  lineHeightCss: string
  firstIndentChars: number
  align?: string
  splitBottom?: boolean
  text: string
}

/** 构造段落离屏 DOM 高度缓存唯一键（单测与批量预测 100% 同源，零碰撞） */
export function paraMeasureCacheKey(input: ParaMeasureKeyInput): string {
  const effIndent = Math.max(0, input.firstIndentChars)
  const effAlign = input.align ?? 'justify'
  return `${Math.round(input.contentW * 10)}|${input.fontFamily}|${input.fontSizePt}|${input.lineHeightCss}|${effIndent}|${effAlign}|${input.splitBottom === true ? '1' : '0'}\0${input.text}`
}

export interface HeadingMeasureKeyInput {
  contentW: number
  fontFamily: string
  fontSizePt: number
  bold?: boolean
  lineHeightCss: string
  text: string
  prefix?: string
}

/** 构造标题离屏 DOM 高度缓存唯一键（单测与批量预测 100% 同源，零碰撞） */
export function headingMeasureCacheKey(input: HeadingMeasureKeyInput): string {
  const fullText = (input.prefix ?? '') + input.text
  return `${Math.round(input.contentW * 10)}|${input.fontFamily}|${input.fontSizePt}|${input.bold === false ? '400' : '700'}|${input.lineHeightCss}\0${fullText}`
}

export interface ParaSplitKeyInput {
  contentW: number
  fontFamily: string
  fontSizePt: number
  lineHeightCss: string
  lineHeightPx?: number
  firstIndentChars: number
  align?: string
  maxLines: number
  minFirstLines?: number
  minRestLines?: number
  text: string
}

/** 构造跨页段落切分结果缓存唯一键（覆盖全部样式与行限维度） */
export function paraSplitCacheKey(input: ParaSplitKeyInput): string {
  const effIndent = Math.max(0, input.firstIndentChars)
  const effAlign = input.align ?? 'justify'
  const minFirst = Math.max(1, input.minFirstLines ?? 2)
  const minRest = Math.max(1, input.minRestLines ?? 2)
  const lhPxTag = input.lineHeightPx != null && Number.isFinite(input.lineHeightPx)
    ? String(Math.round(input.lineHeightPx * 100))
    : ''
  return `${Math.round(input.contentW * 10)}|${input.fontFamily}|${input.fontSizePt}|${input.lineHeightCss}|${lhPxTag}|${effIndent}|${effAlign}|${input.maxLines}|${minFirst}|${minRest}\0${input.text}`
}

interface OffscreenMeasureStage {
  host: HTMLDivElement
  stage: HTMLDivElement
  usesShadow: boolean
}

function getOffscreenMeasureHost(): HTMLDivElement | null {
  if (typeof document === 'undefined' || typeof document.createElement !== 'function') {
    return null
  }
  const mountParent = document.documentElement ?? document.body
  if (mountParent == null || typeof mountParent.appendChild !== 'function') {
    return null
  }
  if (offscreenHost != null && offscreenHost.isConnected && offscreenDoc === document) {
    return offscreenHost
  }
  PARA_PROTO_CACHE.clear()
  HEADING_PROTO_CACHE.clear()
  offscreenStage = null
  offscreenUsesShadow = false
  const host = document.createElement('div')
  host.className = 'sw-a4-paper sw-layout-measure-host'
  host.setAttribute('aria-hidden', 'true')
  host.setAttribute('data-sw-mq-ignore', '1')
  host.style.position = 'fixed'
  host.style.left = '-99999px'
  host.style.top = '0'
  host.style.width = '1600px'
  host.style.height = '1px'
  host.style.overflow = 'hidden'
  host.style.visibility = 'hidden'
  host.style.pointerEvents = 'none'
  host.style.zIndex = '-1'
  host.style.boxSizing = 'border-box'
  host.style.margin = '0'
  host.style.padding = '0'
  host.style.contain = 'strict'
  mountParent.appendChild(host)
  offscreenHost = host
  offscreenDoc = document
  return host
}

function getOffscreenMeasureStage(): OffscreenMeasureStage | null {
  const host = getOffscreenMeasureHost()
  if (host == null) return null
  if (offscreenStage != null) {
    return { host, stage: offscreenStage, usesShadow: offscreenUsesShadow }
  }
  let stage: HTMLDivElement = host
  let usesShadow = false
  if (typeof host.attachShadow === 'function') {
    try {
      const shadow = host.attachShadow({ mode: 'open' })
      const styleEl = document.createElement('style')
      styleEl.textContent = OFFSCREEN_SHADOW_CSS
      const stageEl = document.createElement('div')
      stageEl.className = 'sw-a4-paper sw-lm-stage'
      shadow.appendChild(styleEl)
      shadow.appendChild(stageEl)
      stage = stageEl
      usesShadow = true
    } catch {
      stage = host
      usesShadow = false
    }
  }
  offscreenStage = stage
  offscreenUsesShadow = usesShadow
  return { host, stage, usesShadow }
}

function fnv1aHash(str: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return (h >>> 0).toString(36)
}

interface RichTextNodeSegment {
  node: Text
  start: number
  end: number
}

/** `parseParaAtomsRange` 唯一会触发行内样式解析的 8 个起始字符；未命中时整段/整格均为纯文本，可直接零分配写入 */
const INLINE_MARKUP_HINT_RE = /[`\\〖【<*_~]/

function isRealCssStyleDeclaration(style: CSSStyleDeclaration): boolean {
  return typeof CSSStyleDeclaration !== 'undefined' && style instanceof CSSStyleDeclaration
}

function populateRichOrPlainDomElement(el: HTMLElement, text: string): void {
  if (text === '') {
    el.textContent = '\u00a0'
    return
  }
  if (!INLINE_MARKUP_HINT_RE.test(text)) {
    el.textContent = text
    return
  }
  el.textContent = ''
  const atoms = parseParaAtoms(text)
  if (atoms.length === 0) el.textContent = '\u00a0'
  else appendAtomsToDom(el, atoms)
}

/** 将 `ParaAtom[]` 1:1 渲染到目标 DOM 容器，连续相同样式文本合并为单个 Text 节点（字符偏移与 `atoms` 精确对应） */
function appendAtomsToDom(container: HTMLElement, atoms: readonly ParaAtom[]): RichTextNodeSegment[] {
  const segs: RichTextNodeSegment[] = []
  let i = 0
  while (i < atoms.length) {
    const a = atoms[i]
    let j = i + 1
    let chunk = a.ch
    while (
      j < atoms.length
      && atoms[j].bold === a.bold
      && atoms[j].italic === a.italic
      && Boolean(atoms[j].underline) === Boolean(a.underline)
      && Boolean(atoms[j].strike) === Boolean(a.strike)
      && Boolean(atoms[j].code) === Boolean(a.code)
    ) {
      chunk += atoms[j].ch
      j += 1
    }
    const tn = document.createTextNode(chunk)
    segs.push({ node: tn, start: i, end: j })
    if (a.bold || a.italic || a.underline || a.strike || a.code) {
      const el = document.createElement(a.code ? 'code' : (a.bold ? 'strong' : 'span'))
      if (a.bold && el.tagName !== 'STRONG') el.style.fontWeight = '700'
      if (a.italic) el.style.fontStyle = 'italic'
      if (a.underline && a.strike) el.style.textDecoration = 'underline line-through'
      else if (a.underline) el.style.textDecoration = 'underline'
      else if (a.strike) el.style.textDecoration = 'line-through'
      el.appendChild(tn)
      container.appendChild(el)
    } else {
      container.appendChild(tn)
    }
    i = j
  }
  return segs
}

function applyCellBorderCss(el: HTMLElement, borders: TableCellBorders | undefined): void {
  if (borders == null) return
  const toCss = (v: 'single' | 'double' | 'none'): string => (
    v === 'none' ? 'none' : v === 'double' ? '3px double #000' : '1px solid #000'
  )
  if (borders.top != null) el.style.borderTop = toCss(borders.top)
  if (borders.right != null) el.style.borderRight = toCss(borders.right)
  if (borders.bottom != null) el.style.borderBottom = toCss(borders.bottom)
  if (borders.left != null) el.style.borderLeft = toCss(borders.left)
}

function parseLineHeightPx(lineHeightCss: string, fontSizePx: number, lineMult: number): number {
  const mPt = /^([+-]?(?:\d+\.?\d*|\.\d+))pt$/i.exec(lineHeightCss.trim())
  if (mPt != null) {
    const v = Number(mPt[1])
    if (Number.isFinite(v) && v > 0) return v * PT_PX
  }
  const mPx = /^([+-]?(?:\d+\.?\d*|\.\d+))px$/i.exec(lineHeightCss.trim())
  if (mPx != null) {
    const v = Number(mPx[1])
    if (Number.isFinite(v) && v > 0) return v
  }
  const num = Number(lineHeightCss.trim())
  if (Number.isFinite(num) && num > 0) return fontSizePx * num
  return fontSizePx * wordAutoLineHeightValue(lineMult)
}

export interface TableRowMeasureInput {
  rows: readonly (readonly string[])[]
  cells?: readonly (readonly TableCellSpec[])[]
  contentW: number
  colWidthPcts: readonly string[]
  colWidthsPx?: readonly number[]
  explicitColWidthsCm?: readonly number[]
  tableWidthPct?: number | null
  rowHeights?: ReadonlyArray<number | null | undefined>
  preset?: TableStylePreset
  fontFamily: string
  fontSizePt: number
  lineHeightCss: string
  lineMult: number
  headerBold?: boolean
  borderless?: boolean
  colAligns?: readonly TableColAlign[]
  westFont?: string
  resolveFontFamily?: (cn?: string, west?: string) => string
}

export interface TableRowMeasureResult {
  rowHeights: number[]
  tableChromeH: number
  measuredByDom: boolean
}

function resolveFallbackColWidthsPx(input: TableRowMeasureInput): number[] {
  if (input.colWidthsPx != null && input.colWidthsPx.length > 0) {
    return input.colWidthsPx.slice()
  }
  const effTableW = input.tableWidthPct != null && input.tableWidthPct > 0 && input.tableWidthPct < 100
    ? input.contentW * (input.tableWidthPct / 100)
    : input.contentW
  if (input.colWidthPcts.length > 0) {
    const parsed = input.colWidthPcts.map((p) => {
      const n = Number.parseFloat(p)
      return Number.isFinite(n) && n > 0 ? n : 0
    })
    const sum = parsed.reduce((a, b) => a + b, 0)
    if (sum > 0) return parsed.map((p) => effTableW * (p / sum))
  }
  const contentWidthCm = Math.max(4, effTableW / CM_PX)
  const widthsCm = computeAutoTableColWidthsCm(input.rows, contentWidthCm, {
    cells: input.cells,
    fontSizePt: input.fontSizePt,
    compact: input.borderless === true || input.preset === 'borderless',
  })
  return widthsCm.map((cm) => cm * CM_PX)
}

/**
 * Node / 无 DOM 环境下升级版表格行高估算：
 *  - 使用与 OOXML 100% 同源的列宽数组；
 *  - 使用 `layoutParaLines`（而非粗糙的 `Math.floor(innerW / fontSizePx)`）精确计算每个单元格的折行行数；
 *  - 兼容 `colspan`、`vmerge`、`cell.fontSize` 与显式 `rowHeights`。
 */
export function estimateTableRowHeightFallback(input: TableRowMeasureInput): TableRowMeasureResult {
  const rowCount = input.cells != null && input.cells.length > 0 ? input.cells.length : input.rows.length
  if (rowCount === 0) return { rowHeights: [], tableChromeH: 0, measuredByDom: false }

  const colWidths = resolveFallbackColWidthsPx(input)
  const cols = Math.max(1, colWidths.length)
  const isCompact = input.borderless === true || input.preset === 'borderless'
  const mar = isCompact ? COMPACT_TABLE_CELL_MAR_PT : STANDARD_TABLE_CELL_MAR_PT
  const horizPadPx = (mar.left + mar.right) * PT_PX
  const vertPadPx = (mar.top + mar.bottom) * PT_PX + (isCompact ? 0 : 1)
  const baseFontPt = Number.isFinite(input.fontSizePt) && input.fontSizePt > 0 ? input.fontSizePt : 10.5
  const baseFontPx = baseFontPt * PT_PX
  const baseLinePx = parseLineHeightPx(input.lineHeightCss, baseFontPx, input.lineMult)

  const out: number[] = new Array<number>(rowCount)
  for (let ri = 0; ri < rowCount; ri += 1) {
    const row = input.rows[ri] ?? []
    const cellRow = input.cells?.[ri]
    const isHeader = ri === 0 && !isCompact
    let maxRowContentH = baseLinePx
    for (let ci = 0; ci < cols; ci += 1) {
      const specCell = cellRow?.[ci]
      if (specCell?.merged === true || specCell?.vmerge === 'continue') continue
      const span = Math.max(1, Number(specCell?.colspan) || 1)
      let spanW = 0
      for (let k = 0; k < span && ci + k < cols; k += 1) spanW += colWidths[ci + k]
      const innerW = Math.max(18, spanW - horizPadPx)
      const cellFontPt = specCell?.fontSize != null && Number.isFinite(specCell.fontSize) && specCell.fontSize > 0
        ? specCell.fontSize
        : baseFontPt
      const cellFontPx = cellFontPt * PT_PX
      const cellLinePx = cellFontPt === baseFontPt
        ? baseLinePx
        : parseLineHeightPx(input.lineHeightCss, cellFontPx, input.lineMult)
      const cellFontFamily = specCell?.font != null && specCell.font !== '' && input.resolveFontFamily != null
        ? input.resolveFontFamily(specCell.font, input.westFont)
        : input.fontFamily
      const rawTxt = String(specCell?.text ?? row[ci] ?? '')
      const txtForMeasure = isHeader && input.headerBold !== false && rawTxt !== '' ? '**' + rawTxt + '**' : rawTxt
      let lines = rawTxt === ''
        ? 1
        : layoutParaLines(txtForMeasure, innerW, cellFontPx, 0, {
          fontFamily: cellFontFamily,
          fontSizePt: cellFontPt,
        }).length
      if (specCell?.vmerge === 'restart' && input.cells != null) {
        let rowSpan = 1
        while (input.cells[ri + rowSpan]?.[ci]?.vmerge === 'continue') rowSpan += 1
        if (rowSpan > 1) lines = Math.max(1, Math.ceil(lines / rowSpan))
      }
      const cellContentH = lines * cellLinePx
      if (cellContentH > maxRowContentH) maxRowContentH = cellContentH
    }
    let estH = Math.ceil(maxRowContentH + vertPadPx)
    const explicitRhPt = input.rowHeights?.[ri]
    if (explicitRhPt != null && Number.isFinite(explicitRhPt) && explicitRhPt > 0) {
      estH = Math.max(estH, Math.ceil(explicitRhPt * PT_PX))
    }
    out[ri] = estH
  }
  const tableChromeH = input.preset === 'doubleOuter' ? 4 : input.preset === 'threeLine' ? 3 : 0
  return { rowHeights: out, tableChromeH, measuredByDom: false }
}

function buildTableSignature(input: TableRowMeasureInput): string {
  const parts: string[] = [
    String(Math.round(input.contentW * 10)),
    String(input.tableWidthPct ?? 100),
    input.preset ?? 'doubleOuter',
    input.borderless === true ? '1' : '0',
    input.headerBold === false ? '0' : '1',
    input.fontFamily,
    String(input.fontSizePt),
    input.lineHeightCss,
    input.colWidthPcts.join(','),
    (input.rowHeights ?? []).map((x) => (x == null ? '' : String(x))).join(','),
  ]
  const rowCount = input.cells != null && input.cells.length > 0 ? input.cells.length : input.rows.length
  parts.push('R' + String(rowCount))
  for (let ri = 0; ri < rowCount; ri += 1) {
    const cellRow = input.cells?.[ri]
    if (cellRow != null) {
      for (let ci = 0; ci < cellRow.length; ci += 1) {
        const c = cellRow[ci]
        parts.push(
          (c.text ?? '')
          + '\u001f' + String(c.colspan ?? 1)
          + (c.merged ? 'M' : '')
          + (c.vmerge ?? '')
          + (c.font ?? '')
          + (c.fontSize != null ? '@' + String(c.fontSize) : ''),
        )
      }
    } else {
      const r = input.rows[ri] ?? []
      parts.push(r.join('\u001f'))
    }
    parts.push('\u001e')
  }
  return fnv1aHash(parts.join('|')) + ':' + String(rowCount) + ':' + String(Math.round(input.contentW))
}

function buildTableMeasureElement(
  input: TableRowMeasureInput,
  useShadowStyle = false,
): { wrap: HTMLDivElement; table: HTMLTableElement; trs: HTMLTableRowElement[] } {
  const preset: TableStylePreset = input.borderless === true ? 'borderless' : (input.preset ?? 'doubleOuter')
  const isCompact = preset === 'borderless'
  const cellPad = tableCellPaddingCss(isCompact)
  const headerBold = input.headerBold !== false
  const hasCells = input.cells != null && input.cells.length > 0

  const wrap = document.createElement('div')
  wrap.style.width = String(input.contentW) + 'px'
  wrap.style.boxSizing = 'border-box'
  wrap.style.margin = '0'
  wrap.style.padding = '0'

  const table = document.createElement('table')
  table.className = 'sw-ap-tbl' + (isCompact ? ' borderless' : preset === 'threeLine' ? ' threeline' : '')
  table.style.borderCollapse = 'collapse'
  table.style.boxSizing = 'border-box'
  table.style.fontFamily = input.fontFamily
  table.style.fontSize = String(input.fontSizePt) + 'pt'
  table.style.lineHeight = input.lineHeightCss
  table.style.width = input.tableWidthPct != null && input.tableWidthPct > 0 && input.tableWidthPct < 100
    ? String(input.tableWidthPct) + '%'
    : '100%'
  if (input.colWidthPcts.length > 0) table.style.tableLayout = 'fixed'
  if (preset === 'doubleOuter') table.style.border = '3px double #000'
  else if (preset === 'threeLine') {
    table.style.borderTop = '1.5px solid #000'
    table.style.borderBottom = '1.5px solid #000'
    table.style.borderLeft = 'none'
    table.style.borderRight = 'none'
  } else {
    table.style.border = 'none'
  }

  if (input.colWidthPcts.length > 0) {
    const colgroup = document.createElement('colgroup')
    for (const pct of input.colWidthPcts) {
      const col = document.createElement('col')
      col.style.width = pct
      colgroup.appendChild(col)
    }
    table.appendChild(colgroup)
  }

  const tbody = document.createElement('tbody')
  const trs: HTMLTableRowElement[] = []
  const useCssText = !useShadowStyle && isRealCssStyleDeclaration(table.style)
  const tdBorderCss = (preset === 'doubleOuter' || preset === 'grid') ? 'border:1px solid #000;' : 'border:none;'
  const thBorderCss = preset === 'threeLine' ? 'border:none;border-bottom:1px solid #000;' : tdBorderCss
  const commonCellTail = `padding:${cellPad};word-break:break-word;white-space:pre-wrap;`
  const tdBaseCssMiddle = `${commonCellTail}vertical-align:middle;${tdBorderCss}`
  const thBaseCssMiddle = `${commonCellTail}vertical-align:middle;${thBorderCss}font-weight:${headerBold ? '700' : '400'};`

  const applyFallbackCellBaseStyle = (
    el: HTMLTableCellElement,
    isHeader: boolean,
    vAlign?: TableCellSpec['vAlign'],
  ): void => {
    if (useCssText) {
      el.style.cssText = isHeader ? thBaseCssMiddle : tdBaseCssMiddle
      if (vAlign === 'top' || vAlign === 'bottom') {
        el.style.verticalAlign = vAlign
      }
      return
    }
    el.style.padding = cellPad
    el.style.verticalAlign = vAlign === 'top' ? 'top' : vAlign === 'bottom' ? 'bottom' : 'middle'
    el.style.wordBreak = 'break-word'
    el.style.whiteSpace = 'pre-wrap'
    if (preset === 'doubleOuter' || preset === 'grid') {
      el.style.border = '1px solid #000'
    } else if (preset === 'threeLine') {
      el.style.border = 'none'
      if (isHeader) el.style.borderBottom = '1px solid #000'
    } else {
      el.style.border = 'none'
    }
    if (isHeader) el.style.fontWeight = headerBold ? '700' : '400'
  }

  if (hasCells) {
    const grid = input.cells!
    const rowSpanOf = (r: number, c: number): number => {
      if (grid[r]?.[c]?.vmerge !== 'restart') return 1
      let n = 1
      while (grid[r + n]?.[c]?.vmerge === 'continue') n += 1
      return n
    }
    for (let ri = 0; ri < grid.length; ri += 1) {
      const row = grid[ri]
      const tr = document.createElement('tr')
      const explicitRh = input.rowHeights?.[ri]
      if (explicitRh != null && Number.isFinite(explicitRh) && explicitRh > 0) {
        tr.style.height = String(explicitRh) + 'pt'
      }
      const isHeader = ri === 0 && !isCompact
      for (let ci = 0; ci < row.length; ci += 1) {
        const cell = row[ci]
        if (cell.merged === true || cell.vmerge === 'continue') continue
        const el = document.createElement(isHeader ? 'th' : 'td')
        const rSpan = rowSpanOf(ri, ci)
        const cSpan = Math.max(1, Number(cell.colspan) || 1)
        if (rSpan > 1) el.rowSpan = rSpan
        if (cSpan > 1) el.colSpan = cSpan

        if (useShadowStyle) {
          if (isHeader && !headerBold) el.style.fontWeight = '400'
          if (cell.vAlign === 'top' || cell.vAlign === 'bottom') {
            el.style.verticalAlign = cell.vAlign
          }
        } else {
          applyFallbackCellBaseStyle(el, isHeader, cell.vAlign)
        }
        applyCellBorderCss(el, cell.borders)
        if (cell.font != null && cell.font !== '') {
          el.style.fontFamily = input.resolveFontFamily != null
            ? input.resolveFontFamily(cell.font, input.westFont)
            : cell.font
        }
        if (cell.fontSize != null && Number.isFinite(cell.fontSize) && cell.fontSize > 0) {
          el.style.fontSize = String(cell.fontSize) + 'pt'
        }
        const rawText = cell.text ?? ''
        if (rawText === '') {
          el.textContent = '\u00a0'
        } else {
          const displayText = rawText.endsWith('\n') ? rawText + '\u00a0' : rawText
          populateRichOrPlainDomElement(el, displayText)
        }
        tr.appendChild(el)
      }
      trs.push(tr)
      tbody.appendChild(tr)
    }
  } else {
    const rows = input.rows
    for (let ri = 0; ri < rows.length; ri += 1) {
      const row = rows[ri]
      const tr = document.createElement('tr')
      const explicitRh = input.rowHeights?.[ri]
      if (explicitRh != null && Number.isFinite(explicitRh) && explicitRh > 0) {
        tr.style.height = String(explicitRh) + 'pt'
      }
      const isHeader = ri === 0 && !isCompact
      for (let ci = 0; ci < row.length; ci += 1) {
        const el = document.createElement(isHeader ? 'th' : 'td')
        if (useShadowStyle) {
          if (isHeader && !headerBold) el.style.fontWeight = '400'
        } else {
          applyFallbackCellBaseStyle(el, isHeader)
        }
        const rawText = row[ci] ?? ''
        if (rawText === '') {
          el.textContent = '\u00a0'
        } else {
          const displayText = rawText.endsWith('\n') ? rawText + '\u00a0' : rawText
          populateRichOrPlainDomElement(el, displayText)
        }
        tr.appendChild(el)
      }
      trs.push(tr)
      tbody.appendChild(tr)
    }
  }
  table.appendChild(tbody)
  wrap.appendChild(table)
  return { wrap, table, trs }
}

function extractTableMeasureResult(
  table: HTMLTableElement,
  trs: readonly HTMLTableRowElement[],
  _input: TableRowMeasureInput,
): TableRowMeasureResult | null {
  const tableH = table.getBoundingClientRect().height
  if (!Number.isFinite(tableH) || tableH <= 0) {
    return null
  }
  const rowHeights: number[] = new Array<number>(trs.length)
  let sumTr = 0
  for (let i = 0; i < trs.length; i += 1) {
    const h = trs[i].getBoundingClientRect().height
    const safeH = Number.isFinite(h) && h > 0 ? h : 20
    rowHeights[i] = safeH
    sumTr += safeH
  }
  const tableChromeH = Math.max(0, tableH - sumTr)
  return { rowHeights, tableChromeH, measuredByDom: true }
}

/**
 * 浏览器真实表格行高测量（带 LRU 缓存；无 `document` 时自动无缝回退至 `estimateTableRowHeightFallback`）。
 */
export function measureTableRowsDom(input: TableRowMeasureInput): TableRowMeasureResult {
  const rowCount = input.cells != null && input.cells.length > 0 ? input.cells.length : input.rows.length
  if (rowCount === 0) return { rowHeights: [], tableChromeH: 0, measuredByDom: false }

  const env = getOffscreenMeasureStage()
  if (env == null) return estimateTableRowHeightFallback(input)

  const sig = buildTableSignature(input)
  const cached = lruGet(TABLE_MEASURE_CACHE, sig)
  if (cached != null) return cached

  const { wrap, table, trs } = buildTableMeasureElement(input, env.usesShadow)
  env.stage.appendChild(wrap)

  try {
    const result = extractTableMeasureResult(table, trs, input)
    if (result == null) {
      return estimateTableRowHeightFallback(input)
    }
    lruSet(TABLE_MEASURE_CACHE, sig, result, TABLE_MEASURE_CACHE_MAX)
    return result
  } finally {
    env.stage.removeChild(wrap)
  }
}

/**
 * 统计表格在离屏测高时实际需挂载的 DOM 单元格总数（用于单元格预算切批，防止多张大表同批挂载撑爆移动端 WebView）：
 *  - 优先统计 `cells` 中非 `merged` 且非 `vmerge === 'continue'` 的可见单元格数；
 *  - 无 `cells` 时累加每行 `rows[ri].length`；
 *  - 保底返回 `>= 1`。
 */
export function countTableMeasureCells(input: TableRowMeasureInput): number {
  let count = 0
  if (input.cells != null && input.cells.length > 0) {
    for (let ri = 0; ri < input.cells.length; ri += 1) {
      const row = input.cells[ri]
      if (row == null) continue
      for (let ci = 0; ci < row.length; ci += 1) {
        const cell = row[ci]
        if (cell == null || cell.merged === true || cell.vmerge === 'continue') continue
        count += 1
      }
    }
  } else {
    for (let ri = 0; ri < input.rows.length; ri += 1) {
      const row = input.rows[ri]
      if (row != null) count += row.length
    }
  }
  return Math.max(1, count)
}

function measureTableBatchIntoCache(
  stage: HTMLDivElement,
  batch: ReadonlyArray<{ sig: string; task: TableRowMeasureInput }>,
  usesShadow = false,
): number {
  if (batch.length === 0) return 0
  const frag = document.createDocumentFragment()
  const built: Array<{
    sig: string
    task: TableRowMeasureInput
    table: HTMLTableElement
    trs: HTMLTableRowElement[]
  }> = []
  for (let k = 0; k < batch.length; k += 1) {
    const item = batch[k]
    const { wrap, table, trs } = buildTableMeasureElement(item.task, usesShadow)
    frag.appendChild(wrap)
    built.push({ sig: item.sig, task: item.task, table, trs })
  }
  stage.appendChild(frag)
  let measuredTables = 0
  try {
    for (let k = 0; k < built.length; k += 1) {
      const entry = built[k]
      const result = extractTableMeasureResult(entry.table, entry.trs, entry.task)
      if (result != null) {
        lruSet(TABLE_MEASURE_CACHE, entry.sig, result, TABLE_MEASURE_CACHE_MAX)
        measuredTables += 1
      }
    }
  } finally {
    stage.textContent = ''
  }
  return measuredTables
}

/**
 * 批量离屏真实 DOM 表格测高预测（Batch Pre-Measure）：
 *  - 与 `measureTableRowsDom` 共用完全一致的 DOM 构造与读高逻辑，确保缓存结果逐像素 0px 等价；
 *  - 先按 `buildTableSignature` 去重，跳过空表与已命中 `TABLE_MEASURE_CACHE` 的任务；
 *  - 剩余未命中表同时受「单批表个数 <= batchSize（默认 32）」与「单批累计单元格数 <= maxCellsPerBatch（默认 1200）」双约束切批
 *    （若单张巨表自身单元格数已超预算，则独占 1 批安全测量，绝不与其他表捆绑），
 *    每批拼入同一 `DocumentFragment` 一次性挂载并统一读高写缓存，再一次性 `host.textContent = ''` 清空。
 */
export function preMeasureTablesDom(
  tasks: readonly TableRowMeasureInput[],
  batchSize = 32,
  maxCellsPerBatch = 1200,
): { measuredTables: number } {
  const env = getOffscreenMeasureStage()
  if (env == null) return { measuredTables: 0 }

  const pending: Array<{ sig: string; task: TableRowMeasureInput; cells: number }> = []
  const seen = new Set<string>()
  for (let i = 0; i < tasks.length; i += 1) {
    const task = tasks[i]
    const rowCount = task.cells != null && task.cells.length > 0 ? task.cells.length : task.rows.length
    if (rowCount === 0) continue
    const sig = buildTableSignature(task)
    if (seen.has(sig) || TABLE_MEASURE_CACHE.has(sig)) continue
    seen.add(sig)
    pending.push({ sig, task, cells: countTableMeasureCells(task) })
  }

  if (pending.length === 0) return { measuredTables: 0 }

  const chunkSize = Math.max(1, Math.floor(Number.isFinite(batchSize) ? batchSize : 32))
  const cellBudget = Math.max(1, Math.floor(Number.isFinite(maxCellsPerBatch) ? maxCellsPerBatch : 1200))
  let measuredTables = 0

  let offset = 0
  while (offset < pending.length) {
    let end = offset
    let batchCells = 0
    while (end < pending.length && (end - offset) < chunkSize) {
      const itemCells = pending[end].cells
      if (end > offset && batchCells + itemCells > cellBudget) break
      batchCells += itemCells
      end += 1
      if (batchCells >= cellBudget) break
    }
    measuredTables += measureTableBatchIntoCache(env.stage, pending.slice(offset, end), env.usesShadow)
    offset = end
  }

  return { measuredTables }
}

export interface HeadingMeasureInput {
  text: string
  prefix?: string
  contentW: number
  fontFamily: string
  fontSizePt: number
  bold?: boolean
  lineHeightCss: string
  lineHeightPx: number
  beforePx: number
  afterPx: number
  isPageTop?: boolean
}

function buildHeadingDomElement(
  contentW: number,
  fontFamily: string,
  fontSizePt: number,
  bold: boolean,
  lineHeightCss: string,
): HTMLDivElement {
  const weight = bold ? '700' : '400'
  const protoKey = `${contentW}|${fontFamily}|${fontSizePt}|${weight}|${lineHeightCss}`
  const cachedProto = HEADING_PROTO_CACHE.get(protoKey)
  if (cachedProto != null && typeof cachedProto.cloneNode === 'function') {
    return cachedProto.cloneNode(false) as HTMLDivElement
  }
  const el = document.createElement('div')
  el.className = 'sw-ap-h'
  if (isRealCssStyleDeclaration(el.style)) {
    el.style.cssText = `width:${contentW}px;box-sizing:border-box;margin:0;padding:0;font-family:${fontFamily};font-size:${fontSizePt}pt;font-weight:${weight};line-height:${lineHeightCss};white-space:pre-wrap;overflow-wrap:anywhere;`
  } else {
    el.style.width = String(contentW) + 'px'
    el.style.boxSizing = 'border-box'
    el.style.margin = '0'
    el.style.padding = '0'
    el.style.fontFamily = fontFamily
    el.style.fontSize = String(fontSizePt) + 'pt'
    el.style.fontWeight = weight
    el.style.lineHeight = lineHeightCss
    el.style.whiteSpace = 'pre-wrap'
    el.style.overflowWrap = 'anywhere'
  }
  if (typeof el.cloneNode === 'function') {
    if (HEADING_PROTO_CACHE.size >= PROTO_CACHE_MAX) {
      const oldest = HEADING_PROTO_CACHE.keys().next().value
      if (oldest !== undefined) HEADING_PROTO_CACHE.delete(oldest)
    }
    HEADING_PROTO_CACHE.set(protoKey, el)
    return el.cloneNode(false) as HTMLDivElement
  }
  return el
}

/**
 * 测量标题块总高度（px，浏览器走离屏真实 DOM + LRU 缓存，Node 回退 `layoutParaLines`）。
 */
export function measureHeadingDom(input: HeadingMeasureInput): number {
  const topPx = input.isPageTop === true ? 0 : Math.max(0, input.beforePx)
  const botPx = Math.max(0, input.afterPx)
  const fullText = (input.prefix ?? '') + input.text
  const env = getOffscreenMeasureStage()
  if (env != null) {
    const sig = headingMeasureCacheKey({
      contentW: input.contentW,
      fontFamily: input.fontFamily,
      fontSizePt: input.fontSizePt,
      bold: input.bold,
      lineHeightCss: input.lineHeightCss,
      text: input.text,
      prefix: input.prefix,
    })
    const cachedH = lruGet(HEADING_MEASURE_CACHE, sig)
    if (cachedH != null) return Math.ceil(cachedH + topPx + botPx)

    const el = buildHeadingDomElement(
      input.contentW,
      input.fontFamily,
      input.fontSizePt,
      input.bold !== false,
      input.lineHeightCss,
    )
    populateRichOrPlainDomElement(el, fullText)
    env.stage.appendChild(el)
    try {
      const h = el.getBoundingClientRect().height
      if (Number.isFinite(h) && h > 0) {
        lruSet(HEADING_MEASURE_CACHE, sig, h, HEADING_MEASURE_CACHE_MAX)
        return Math.ceil(h + topPx + botPx)
      }
    } finally {
      env.stage.removeChild(el)
    }
  }
  const sizePx = input.fontSizePt * PT_PX
  const lines = estimateParaLines(fullText, input.contentW, sizePx, 0, {
    fontFamily: input.fontFamily,
    fontSizePt: input.fontSizePt,
  })
  return Math.ceil(lines * input.lineHeightPx + topPx + botPx)
}

export interface ParaDomMeasureInput {
  text: string
  contentW: number
  fontFamily: string
  fontSizePt: number
  fontSizePx: number
  lineHeightCss: string
  lineHeightPx: number
  firstIndentChars: number
  align?: string
  beforePx: number
  afterPx: number
  isPageTop?: boolean
  continued?: boolean
  splitBottom?: boolean
  measureOpts?: ParaMeasureOpts
}

function buildParaDomElement(
  contentW: number,
  fontFamily: string,
  fontSizePt: number,
  lineHeightCss: string,
  firstIndentChars: number,
  align: string,
  splitBottom: boolean,
): HTMLDivElement {
  const normAlign = align === 'both' ? 'justify' : align
  const indentCss = firstIndentChars > 0 ? String(firstIndentChars) + 'em' : '0'
  // 离屏测高与跨页切行仅读取垂直高度与行号，不依赖两端对齐水平字距拉伸；常规盒用 left 免去 Chromium justify 额外重排
  const alignLastCss = splitBottom && normAlign === 'justify' ? 'justify' : 'auto'
  const protoKey = `${contentW}|${fontFamily}|${fontSizePt}|${lineHeightCss}|${indentCss}|${alignLastCss}`
  const cachedProto = PARA_PROTO_CACHE.get(protoKey)
  if (cachedProto != null && typeof cachedProto.cloneNode === 'function') {
    return cachedProto.cloneNode(false) as HTMLDivElement
  }
  const el = document.createElement('div')
  el.className = 'sw-ap-p'
  if (isRealCssStyleDeclaration(el.style)) {
    el.style.cssText = `width:${contentW}px;box-sizing:border-box;margin:0;padding:0;font-family:${fontFamily};font-size:${fontSizePt}pt;line-height:${lineHeightCss};text-indent:${indentCss};text-align:left;text-align-last:${alignLastCss};white-space:pre-wrap;overflow-wrap:anywhere;`
  } else {
    el.style.width = String(contentW) + 'px'
    el.style.boxSizing = 'border-box'
    el.style.margin = '0'
    el.style.padding = '0'
    el.style.fontFamily = fontFamily
    el.style.fontSize = String(fontSizePt) + 'pt'
    el.style.lineHeight = lineHeightCss
    el.style.textIndent = indentCss
    el.style.textAlign = 'left'
    el.style.textAlignLast = alignLastCss
    el.style.whiteSpace = 'pre-wrap'
    el.style.overflowWrap = 'anywhere'
  }
  if (typeof el.cloneNode === 'function') {
    if (PARA_PROTO_CACHE.size >= PROTO_CACHE_MAX) {
      const oldest = PARA_PROTO_CACHE.keys().next().value
      if (oldest !== undefined) PARA_PROTO_CACHE.delete(oldest)
    }
    PARA_PROTO_CACHE.set(protoKey, el)
    return el.cloneNode(false) as HTMLDivElement
  }
  return el
}

function normalizeParaMeasureText(text: string): string {
  if (text === '') return ''
  if (text.trim() === '') return text.replace(/ /g, '\u00a0')
  return text.endsWith('\n') ? text + '\u00a0' : text
}

function populateParaDomElement(el: HTMLDivElement, text: string): void {
  populateRichOrPlainDomElement(el, normalizeParaMeasureText(text))
}

/**
 * 测量整段高度（px）：浏览器走离屏真实 DOM + LRU 缓存，Node 或自定义测宽回调回退纯函数 `estimateParaLines`。
 */
export function measureParaHeightDom(input: ParaDomMeasureInput): number {
  const topPx = (input.continued === true || input.isPageTop === true) ? 0 : Math.max(0, input.beforePx)
  const botPx = input.splitBottom === true ? 0 : Math.max(0, input.afterPx)
  const effIndent = input.continued === true ? 0 : Math.max(0, input.firstIndentChars)
  const effAlign = input.align ?? 'justify'

  const env = input.measureOpts?.measureWidthPx == null ? getOffscreenMeasureStage() : null
  if (env != null) {
    const sig = paraMeasureCacheKey({
      contentW: input.contentW,
      fontFamily: input.fontFamily,
      fontSizePt: input.fontSizePt,
      lineHeightCss: input.lineHeightCss,
      firstIndentChars: effIndent,
      align: effAlign,
      splitBottom: input.splitBottom === true,
      text: input.text,
    })
    const cachedH = lruGet(PARA_MEASURE_CACHE, sig)
    if (cachedH != null) return Math.ceil(cachedH + topPx + botPx)

    const el = buildParaDomElement(
      input.contentW,
      input.fontFamily,
      input.fontSizePt,
      input.lineHeightCss,
      effIndent,
      effAlign,
      input.splitBottom === true,
    )
    populateParaDomElement(el, input.text)
    env.stage.appendChild(el)
    try {
      const h = el.getBoundingClientRect().height
      if (Number.isFinite(h) && h > 0) {
        lruSet(PARA_MEASURE_CACHE, sig, h, PARA_MEASURE_CACHE_MAX)
        return Math.ceil(h + topPx + botPx)
      }
    } finally {
      env.stage.removeChild(el)
    }
  }

  const lines = estimateParaLines(input.text, input.contentW, input.fontSizePx, effIndent, input.measureOpts)
  return Math.ceil(lines * input.lineHeightPx + topPx + botPx)
}

export interface ParaBatchTask {
  text: string
  contentW: number
  fontFamily: string
  fontSizePt: number
  lineHeightCss: string
  firstIndentChars: number
  align?: string
  splitBottom?: boolean
}

export interface HeadingBatchTask {
  text: string
  prefix?: string
  contentW: number
  fontFamily: string
  fontSizePt: number
  bold?: boolean
  lineHeightCss: string
}

/**
 * 批量离屏真实 DOM 预测（Batch Pre-Measure）：
 *  - 先按同源缓存键去重并过滤已命中缓存的任务；
 *  - 剩余未命中项按 `batchSize`（默认 400）分批拼入 `DocumentFragment` 一次性挂载，
 *    统一只读一轮 `getBoundingClientRect().height` 写入 `PARA_MEASURE_CACHE` / `HEADING_MEASURE_CACHE`，
 *    再一次性 `host.textContent = ''` 清空，消除逐段 Layout Thrashing，且单元素高度与逐个测量 100% 逐像素等价。
 */
export function preMeasureParaAndHeadingHeightsDom(
  tasks: {
    paras: readonly ParaBatchTask[]
    headings: readonly HeadingBatchTask[]
  },
  batchSize = 400,
): { measuredParas: number; measuredHeadings: number } {
  const env = getOffscreenMeasureStage()
  if (env == null) return { measuredParas: 0, measuredHeadings: 0 }

  type PendingItem =
    | { kind: 'heading'; sig: string; fullText: string; task: HeadingBatchTask }
    | { kind: 'para'; sig: string; task: ParaBatchTask }

  const pending: PendingItem[] = []
  const seenHeadings = new Set<string>()
  for (let i = 0; i < tasks.headings.length; i += 1) {
    const task = tasks.headings[i]
    const sig = headingMeasureCacheKey(task)
    if (seenHeadings.has(sig) || HEADING_MEASURE_CACHE.has(sig)) continue
    seenHeadings.add(sig)
    pending.push({ kind: 'heading', sig, fullText: (task.prefix ?? '') + task.text, task })
  }

  const seenParas = new Set<string>()
  for (let i = 0; i < tasks.paras.length; i += 1) {
    const task = tasks.paras[i]
    const sig = paraMeasureCacheKey(task)
    if (seenParas.has(sig) || PARA_MEASURE_CACHE.has(sig)) continue
    seenParas.add(sig)
    pending.push({ kind: 'para', sig, task })
  }

  if (pending.length === 0) return { measuredParas: 0, measuredHeadings: 0 }

  const chunkSize = Math.max(1, Math.floor(Number.isFinite(batchSize) ? batchSize : 400))
  let measuredParas = 0
  let measuredHeadings = 0

  for (let offset = 0; offset < pending.length; offset += chunkSize) {
    const end = Math.min(pending.length, offset + chunkSize)
    const frag = document.createDocumentFragment()
    const batch: Array<{ kind: 'heading' | 'para'; sig: string; el: HTMLDivElement }> = []
    for (let k = offset; k < end; k += 1) {
      const item = pending[k]
      if (item.kind === 'heading') {
        const el = buildHeadingDomElement(
          item.task.contentW,
          item.task.fontFamily,
          item.task.fontSizePt,
          item.task.bold !== false,
          item.task.lineHeightCss,
        )
        populateRichOrPlainDomElement(el, item.fullText)
        frag.appendChild(el)
        batch.push({ kind: 'heading', sig: item.sig, el })
      } else {
        const effIndent = Math.max(0, item.task.firstIndentChars)
        const effAlign = item.task.align ?? 'justify'
        const el = buildParaDomElement(
          item.task.contentW,
          item.task.fontFamily,
          item.task.fontSizePt,
          item.task.lineHeightCss,
          effIndent,
          effAlign,
          item.task.splitBottom === true,
        )
        populateParaDomElement(el, item.task.text)
        frag.appendChild(el)
        batch.push({ kind: 'para', sig: item.sig, el })
      }
    }
    env.stage.appendChild(frag)
    try {
      for (let k = 0; k < batch.length; k += 1) {
        const entry = batch[k]
        const h = entry.el.getBoundingClientRect().height
        if (Number.isFinite(h) && h > 0) {
          if (entry.kind === 'para') {
            lruSet(PARA_MEASURE_CACHE, entry.sig, h, PARA_MEASURE_CACHE_MAX)
            measuredParas += 1
          } else {
            lruSet(HEADING_MEASURE_CACHE, entry.sig, h, HEADING_MEASURE_CACHE_MAX)
            measuredHeadings += 1
          }
        }
      }
    } finally {
      env.stage.textContent = ''
    }
  }

  return { measuredParas, measuredHeadings }
}

export interface DocLayoutPreMeasureBundle {
  paras: readonly ParaBatchTask[]
  headings: readonly HeadingBatchTask[]
  tables: readonly TableRowMeasureInput[]
}

export interface DocLayoutAsyncPreMeasureOpts {
  paraBatchSize?: number
  tableBatchSize?: number
  maxTableCellsPerBatch?: number
  frameBudgetMs?: number
  isCancelled?: () => boolean
  onProgress?: (progress: { done: number; total: number; percent: number }) => void
  yieldTurn?: () => Promise<void>
}

/**
 * 创建零钳制高频事件循环让出器：
 *  - 优先使用 `MessageChannel` 宏任务实现 0ms 让出（彻底消除浏览器嵌套 >5 次 `setTimeout(0)` 的 4～16ms 钳制），
 *    同时允许浏览器立即响应点击关闭与滑屏返回事件；
 *  - 仅在距上次绘制已满 `paintIntervalMs`（默认 64ms）且页面可见、存在 `requestAnimationFrame` 时走一次 `rAF` 刷新画面，
 *    其余让出零额外重绘开销；无 `MessageChannel` 环境自动回退 `setTimeout(0)`。
 */
export function createFastYieldTurn(paintIntervalMs = 64): () => Promise<void> {
  const safeInterval = Number.isFinite(paintIntervalMs) ? Math.max(0, paintIntervalMs) : 64
  const nowMs = (): number => (
    typeof performance !== 'undefined' && typeof performance.now === 'function'
      ? performance.now()
      : Date.now()
  )
  let lastPaintAt = nowMs()
  let channel: MessageChannel | null = null
  let pendingResolvers: Array<() => void> = []

  const ensureChannel = (): MessageChannel => {
    if (channel != null) return channel
    const ch = new MessageChannel()
    const p1 = ch.port1 as MessagePort & { unref?: () => void }
    const p2 = ch.port2 as MessagePort & { unref?: () => void }
    ch.port1.onmessage = () => {
      const list = pendingResolvers
      pendingResolvers = []
      if (pendingResolvers.length === 0) {
        p1.unref?.()
        p2.unref?.()
      }
      for (let i = 0; i < list.length; i += 1) list[i]()
    }
    p1.unref?.()
    p2.unref?.()
    channel = ch
    return ch
  }

  return () => {
    const now = nowMs()
    const canRaf = typeof requestAnimationFrame === 'function'
      && (typeof document === 'undefined' || document.visibilityState !== 'hidden')
    if (canRaf && now - lastPaintAt >= safeInterval) {
      return new Promise<void>((resolve) => {
        let settled = false
        let rafId: number | null = null
        let timerId: ReturnType<typeof setTimeout> | null = null
        const settle = (): void => {
          if (settled) return
          settled = true
          if (timerId != null) {
            clearTimeout(timerId)
            timerId = null
          }
          if (rafId != null && typeof cancelAnimationFrame === 'function') {
            cancelAnimationFrame(rafId)
            rafId = null
          }
          lastPaintAt = nowMs()
          resolve()
        }
        timerId = setTimeout(settle, 80)
        const id = requestAnimationFrame(() => {
          rafId = null
          settle()
        })
        if (!settled) rafId = id
      })
    }
    if (typeof MessageChannel === 'function') {
      return new Promise<void>((resolve) => {
        let settled = false
        let timerId: ReturnType<typeof setTimeout> | null = null
        const ch = ensureChannel()
        const p1 = ch.port1 as MessagePort & { ref?: () => void; unref?: () => void }
        const p2 = ch.port2 as MessagePort & { ref?: () => void; unref?: () => void }
        const entry = (): void => {
          if (settled) return
          settled = true
          if (timerId != null) {
            clearTimeout(timerId)
            timerId = null
          }
          resolve()
        }
        p1.ref?.()
        p2.ref?.()
        pendingResolvers.push(entry)
        timerId = setTimeout(() => {
          timerId = null
          const idx = pendingResolvers.indexOf(entry)
          if (idx >= 0) pendingResolvers.splice(idx, 1)
          if (pendingResolvers.length === 0) {
            p1.unref?.()
            p2.unref?.()
          }
          entry()
        }, 120)
        ch.port2.postMessage(0)
      })
    }
    return new Promise<void>((resolve) => {
      setTimeout(resolve, 0)
    })
  }
}

/**
 * 时间片分帧异步离屏测高预热驱动（移动端大文档防主线程阻塞 / 防 WebView OOM）：
 *  - 先按与同步测高 100% 同源的缓存键一次性过滤已命中缓存项并去重，若待测总数为 0 则立即返回（0 次 yield、0ms 阻塞）；
 *  - 按小批依次驱动 `preMeasureParaAndHeadingHeightsDom` 与 `preMeasureTablesDom`，每批开始前检查取消信号；
 *  - 当单片耗时达到 `frameBudgetMs`（默认 16ms）且仍有剩余任务时，回调进度并经 `createFastYieldTurn` 让出事件循环，
 *    确保骨架屏帧绘制、关闭/返回手势响应与临时 DOM 及时回收；预热结果与同步测高 100% 逐像素等价。
 */
export async function preMeasureDocLayoutAsync(
  tasks: DocLayoutPreMeasureBundle,
  opts?: DocLayoutAsyncPreMeasureOpts,
): Promise<{
  measuredParas: number
  measuredHeadings: number
  measuredTables: number
  cancelled: boolean
  yieldCount: number
}> {
  const env = getOffscreenMeasureStage()
  if (env == null) {
    return { measuredParas: 0, measuredHeadings: 0, measuredTables: 0, cancelled: false, yieldCount: 0 }
  }
  if (opts?.isCancelled?.() === true) {
    return { measuredParas: 0, measuredHeadings: 0, measuredTables: 0, cancelled: true, yieldCount: 0 }
  }

  const pendingHeadings: HeadingBatchTask[] = []
  const seenHeadings = new Set<string>()
  for (let i = 0; i < tasks.headings.length; i += 1) {
    const task = tasks.headings[i]
    const sig = headingMeasureCacheKey(task)
    if (seenHeadings.has(sig) || HEADING_MEASURE_CACHE.has(sig)) continue
    seenHeadings.add(sig)
    pendingHeadings.push(task)
  }

  const pendingParas: ParaBatchTask[] = []
  const seenParas = new Set<string>()
  for (let i = 0; i < tasks.paras.length; i += 1) {
    const task = tasks.paras[i]
    const sig = paraMeasureCacheKey(task)
    if (seenParas.has(sig) || PARA_MEASURE_CACHE.has(sig)) continue
    seenParas.add(sig)
    pendingParas.push(task)
  }

  const tableWeightOf = (cells: number): number => Math.max(6, Math.ceil(Math.max(1, cells) / 6))
  const pendingTables: Array<{ sig: string; task: TableRowMeasureInput; cells: number; weight: number }> = []
  const seenTables = new Set<string>()
  for (let i = 0; i < tasks.tables.length; i += 1) {
    const task = tasks.tables[i]
    const rowCount = task.cells != null && task.cells.length > 0 ? task.cells.length : task.rows.length
    if (rowCount === 0) continue
    const sig = buildTableSignature(task)
    if (seenTables.has(sig) || TABLE_MEASURE_CACHE.has(sig)) continue
    seenTables.add(sig)
    const cells = countTableMeasureCells(task)
    pendingTables.push({ sig, task, cells, weight: tableWeightOf(cells) })
  }

  const total = pendingHeadings.length + pendingParas.length + pendingTables.length
  if (total === 0) {
    return { measuredParas: 0, measuredHeadings: 0, measuredTables: 0, cancelled: false, yieldCount: 0 }
  }
  let totalWeight = pendingHeadings.length + pendingParas.length
  for (let i = 0; i < pendingTables.length; i += 1) {
    totalWeight += pendingTables[i].weight
  }
  totalWeight = Math.max(1, totalWeight)

  const paraBatchSize = Math.max(1, Math.floor(Number.isFinite(opts?.paraBatchSize) ? Number(opts?.paraBatchSize) : 80))
  const tableBatchSize = Math.max(1, Math.floor(Number.isFinite(opts?.tableBatchSize) ? Number(opts?.tableBatchSize) : 4))
  const maxTableCellsPerBatch = Math.max(
    1,
    Math.floor(Number.isFinite(opts?.maxTableCellsPerBatch) ? Number(opts?.maxTableCellsPerBatch) : 240),
  )
  const frameBudgetMs = Math.max(0, Number.isFinite(opts?.frameBudgetMs) ? Number(opts?.frameBudgetMs) : 16)
  const yieldTurn = opts?.yieldTurn ?? createFastYieldTurn()
  const nowMs = (): number => (
    typeof performance !== 'undefined' && typeof performance.now === 'function'
      ? performance.now()
      : Date.now()
  )

  let measuredParas = 0
  let measuredHeadings = 0
  let measuredTables = 0
  let done = 0
  let doneWeight = 0
  let lastPercent = 0
  let yieldCount = 0
  let sliceStart = nowMs()

  const maybeYield = async (forceYield: boolean): Promise<void> => {
    if (done >= total) return
    if (!forceYield && nowMs() - sliceStart < frameBudgetMs) return
    const rawPct = Math.min(99, Math.max(0, Math.floor((doneWeight / totalWeight) * 100)))
    const percent = Math.max(lastPercent, rawPct)
    lastPercent = percent
    opts?.onProgress?.({ done, total, percent })
    yieldCount += 1
    await yieldTurn()
    sliceStart = nowMs()
  }

  const textItems: Array<
    | { kind: 'heading'; task: HeadingBatchTask }
    | { kind: 'para'; task: ParaBatchTask }
  > = []
  for (let i = 0; i < pendingHeadings.length; i += 1) {
    textItems.push({ kind: 'heading', task: pendingHeadings[i] })
  }
  for (let i = 0; i < pendingParas.length; i += 1) {
    textItems.push({ kind: 'para', task: pendingParas[i] })
  }

  for (let offset = 0; offset < textItems.length; offset += paraBatchSize) {
    if (opts?.isCancelled?.() === true) {
      return { measuredParas, measuredHeadings, measuredTables, cancelled: true, yieldCount }
    }
    const end = Math.min(textItems.length, offset + paraBatchSize)
    const batchHeadings: HeadingBatchTask[] = []
    const batchParas: ParaBatchTask[] = []
    for (let k = offset; k < end; k += 1) {
      const item = textItems[k]
      if (item.kind === 'heading') batchHeadings.push(item.task)
      else batchParas.push(item.task)
    }
    const res = preMeasureParaAndHeadingHeightsDom(
      { paras: batchParas, headings: batchHeadings },
      paraBatchSize,
    )
    measuredParas += res.measuredParas
    measuredHeadings += res.measuredHeadings
    const batchCount = end - offset
    done += batchCount
    doneWeight += batchCount
    await maybeYield(false)
  }

  let tIdx = 0
  while (tIdx < pendingTables.length) {
    if (opts?.isCancelled?.() === true) {
      return { measuredParas, measuredHeadings, measuredTables, cancelled: true, yieldCount }
    }
    let tEnd = tIdx
    let batchCells = 0
    while (tEnd < pendingTables.length && (tEnd - tIdx) < tableBatchSize) {
      const itemCells = pendingTables[tEnd].cells
      if (tEnd > tIdx && batchCells + itemCells > maxTableCellsPerBatch) break
      batchCells += itemCells
      tEnd += 1
      if (batchCells >= maxTableCellsPerBatch) break
    }
    const batchEntries: Array<{ sig: string; task: TableRowMeasureInput }> = []
    let batchWeight = 0
    for (let k = tIdx; k < tEnd; k += 1) {
      batchEntries.push({ sig: pendingTables[k].sig, task: pendingTables[k].task })
      batchWeight += pendingTables[k].weight
    }
    const activeEnv = getOffscreenMeasureStage() ?? env
    measuredTables += measureTableBatchIntoCache(activeEnv.stage, batchEntries, activeEnv.usesShadow)
    done += batchEntries.length
    doneWeight += batchWeight
    tIdx = tEnd
    await maybeYield(false)
  }

  if (opts?.isCancelled?.() === true) {
    return { measuredParas, measuredHeadings, measuredTables, cancelled: true, yieldCount }
  }
  opts?.onProgress?.({ done: total, total, percent: 100 })
  return { measuredParas, measuredHeadings, measuredTables, cancelled: false, yieldCount }
}

function locateTextNodeOffset(
  segs: readonly RichTextNodeSegment[],
  atomIdx: number,
): { node: Text; offset: number } | null {
  if (segs.length === 0) return null
  if (atomIdx <= 0) return { node: segs[0].node, offset: 0 }
  for (let i = 0; i < segs.length; i += 1) {
    const s = segs[i]
    if (atomIdx <= s.end) {
      return { node: s.node, offset: Math.max(0, atomIdx - s.start) }
    }
  }
  const last = segs[segs.length - 1]
  return { node: last.node, offset: last.end - last.start }
}

function countRangeVisualLines(
  segs: readonly RichTextNodeSegment[],
  endAtomIdx: number,
  lineHeightPx: number,
  sharedRange?: Range | null,
): number {
  const startPos = locateTextNodeOffset(segs, 0)
  const endPos = locateTextNodeOffset(segs, endAtomIdx)
  if (startPos == null || endPos == null) return 0
  const range = sharedRange ?? document.createRange()
  range.setStart(startPos.node, startPos.offset)
  range.setEnd(endPos.node, endPos.offset)
  const rects = range.getClientRects()
  const tops: number[] = []
  const tol = Math.max(2, lineHeightPx * 0.4)
  for (let i = 0; i < rects.length; i += 1) {
    const r = rects[i]
    if (r.height <= 0.5) continue
    let matched = false
    for (let t = 0; t < tops.length; t += 1) {
      if (Math.abs(tops[t] - r.top) <= tol) {
        matched = true
        break
      }
    }
    if (!matched) tops.push(r.top)
  }
  return Math.max(1, tops.length)
}

function countVisualLinesAtAtom(
  segs: readonly RichTextNodeSegment[],
  endAtomIdx: number,
  lineHeightPx: number,
  sharedRange: Range,
  elTop: number,
  actualLineH: number,
  canUseSingleCharRect: boolean,
  getCharAt: (idx: number) => string,
): number {
  if (canUseSingleCharRect && endAtomIdx >= 1) {
    const chIdx = endAtomIdx - 1
    const ch = getCharAt(chIdx)
    const code = ch.length > 0 ? ch.charCodeAt(0) : 0
    if (
      ch !== ''
      && ch !== '\n'
      && ch !== '\r'
      && !(code >= 0xd800 && code <= 0xdfff)
    ) {
      let targetSeg: RichTextNodeSegment | null = null
      if (segs.length === 1) {
        const s0 = segs[0]
        if (chIdx >= s0.start && chIdx < s0.end) targetSeg = s0
      } else {
        let sLo = 0
        let sHi = segs.length - 1
        while (sLo <= sHi) {
          const sMid = (sLo + sHi) >> 1
          const s = segs[sMid]
          if (chIdx < s.start) sHi = sMid - 1
          else if (chIdx >= s.end) sLo = sMid + 1
          else { targetSeg = s; break }
        }
      }
      if (targetSeg != null) {
        const localOff = chIdx - targetSeg.start
        sharedRange.setStart(targetSeg.node, localOff)
        sharedRange.setEnd(targetSeg.node, localOff + 1)
        const r = sharedRange.getBoundingClientRect()
        if (
          r != null
          && Number.isFinite(r.top)
          && Number.isFinite(r.height)
          && r.height > 0.5
          && (r.width === undefined || r.width > 0.1)
        ) {
          const midY = r.top + r.height * 0.5
          return Math.max(1, Math.floor((midY - elTop) / actualLineH) + 1)
        }
      }
    }
  }
  return countRangeVisualLines(segs, endAtomIdx, lineHeightPx, sharedRange)
}

export interface ParaDomSplitInput {
  text: string
  maxLines: number
  contentW: number
  fontFamily: string
  fontSizePt: number
  fontSizePx: number
  lineHeightCss: string
  lineHeightPx: number
  firstIndentChars: number
  align?: string
  /** 切分后当前页首段至少保留行数（默认 2 保持向后兼容；合稿正文页对齐 OOXML `<w:widowControl w:val="0"/>` 时显式传 1） */
  minFirstLines?: number
  /** 切分后续段至少保留行数（默认 2 行；表格单元格及合稿正文页对齐 OOXML `<w:widowControl w:val="0"/>` 时显式传 1） */
  minRestLines?: number
  measureOpts?: ParaMeasureOpts
}

/**
 * 浏览器离屏真实 DOM 跨页段落切分：
 *  - 在真实 DOM `<div class="sw-ap-p">` 内用原生 `Range` 二分查找第 `targetLines` 行末精确可见字符偏移 `plainCutIdx`；
 *  - 校验切出前半段在真实 DOM 中恰好占满 `targetLines` 行且不溢出第 `targetLines + 1` 行，并满足可配置孤行门槛（默认 `first >= minFirstLines (2) && rest >= minRestLines (2)`）；
 *  - 通过 `splitParaAtAtomIndex` 映射回富文本标签栈，自动闭合/续开 `**`/`<span>`/`<u>`/`<s>`/`〖粗〗` 等标签；
 *  - Node 环境无缝回退至 `splitParaAtLines`。
 */
export function measureAndSplitParaDom(
  input: ParaDomSplitInput,
): (ParaSplitResult & { firstHeightPx?: number }) | null {
  const minFirst = Math.max(1, input.minFirstLines ?? input.measureOpts?.minFirstLines ?? 2)
  if (input.maxLines < minFirst) return null
  const minRest = Math.max(1, input.minRestLines ?? input.measureOpts?.minRestLines ?? 2)
  const effOpts: ParaMeasureOpts | undefined = (input.minFirstLines != null || input.minRestLines != null)
    ? { ...input.measureOpts, minFirstLines: minFirst, minRestLines: minRest }
    : input.measureOpts
  const env = input.measureOpts?.measureWidthPx == null ? getOffscreenMeasureStage() : null
  const useDom = env != null && typeof document.createRange === 'function'
  const canCache = input.measureOpts?.measureWidthPx == null
  const splitSig = canCache
    ? (useDom ? 'D|' : 'F|') + paraSplitCacheKey({
      contentW: input.contentW,
      fontFamily: input.fontFamily,
      fontSizePt: input.fontSizePt,
      lineHeightCss: input.lineHeightCss,
      lineHeightPx: input.lineHeightPx,
      firstIndentChars: input.firstIndentChars,
      align: input.align,
      maxLines: input.maxLines,
      minFirstLines: minFirst,
      minRestLines: minRest,
      text: input.text,
    })
    : ''
  if (canCache && PARA_SPLIT_CACHE.has(splitSig)) {
    const hit = lruGet(PARA_SPLIT_CACHE, splitSig)
    return hit == null ? null : { ...hit }
  }
  const cacheAndReturn = (
    res: (ParaSplitResult & { firstHeightPx?: number }) | null,
  ): (ParaSplitResult & { firstHeightPx?: number }) | null => {
    if (canCache) {
      lruSet(PARA_SPLIT_CACHE, splitSig, res == null ? null : { ...res }, PARA_SPLIT_CACHE_MAX)
    }
    return res
  }

  if (!useDom || env == null) {
    return cacheAndReturn(splitParaAtLines(
      input.text,
      input.maxLines,
      input.contentW,
      input.fontSizePx,
      input.firstIndentChars,
      effOpts,
    ))
  }

  const effFirstIndent = Math.max(0, input.firstIndentChars)
  const effAlign = input.align ?? 'justify'
  const resolveTargetLines = (totalLines: number): number => {
    if (totalLines <= input.maxLines) return 0
    let target = input.maxLines
    if (totalLines - target < minRest) {
      const deficit = minRest - (totalLines - target)
      if (target - deficit >= minFirst && totalLines >= minFirst + minRest) target -= deficit
      else return 0
    }
    if (target < minFirst || totalLines - target < minRest) return 0
    return target
  }

  // 缓存前置早退：利用已有整段像素高度 0 DOM 操作直接拒掉不可拆的短段或孤行段
  if (canCache) {
    const cachedTotalH = lruGet(
      PARA_MEASURE_CACHE,
      paraMeasureCacheKey({
        contentW: input.contentW,
        fontFamily: input.fontFamily,
        fontSizePt: input.fontSizePt,
        lineHeightCss: input.lineHeightCss,
        firstIndentChars: effFirstIndent,
        align: effAlign,
        splitBottom: false,
        text: input.text,
      }),
    )
    if (cachedTotalH != null && Number.isFinite(cachedTotalH) && cachedTotalH > 0) {
      const cachedTotalLines = Math.max(1, Math.round(cachedTotalH / input.lineHeightPx))
      if (resolveTargetLines(cachedTotalLines) === 0) {
        return cacheAndReturn(null)
      }
    }
  }

  const isPlainText = !INLINE_MARKUP_HINT_RE.test(input.text)
  const atoms = isPlainText ? null : parseParaAtoms(input.text)
  const atomCount = atoms != null ? atoms.length : input.text.length
  if (atomCount < Math.max(2, minFirst + minRest)) return cacheAndReturn(null)

  const populateSplitSourceDom = (targetEl: HTMLDivElement): RichTextNodeSegment[] => {
    targetEl.textContent = ''
    if (atoms != null) {
      return appendAtomsToDom(targetEl, atoms)
    }
    const tn = document.createTextNode(input.text)
    targetEl.appendChild(tn)
    return [{ node: tn, start: 0, end: input.text.length }]
  }

  const el = buildParaDomElement(
    input.contentW,
    input.fontFamily,
    input.fontSizePt,
    input.lineHeightCss,
    effFirstIndent,
    effAlign,
    false,
  )
  let segs = populateSplitSourceDom(el)
  env.stage.appendChild(el)

  try {
    let elRect = el.getBoundingClientRect()
    const totalH = elRect.height
    if (!Number.isFinite(totalH) || totalH <= 0) {
      return cacheAndReturn(splitParaAtLines(
        input.text,
        input.maxLines,
        input.contentW,
        input.fontSizePx,
        input.firstIndentChars,
        effOpts,
      ))
    }
    const totalLines = Math.max(1, Math.round(totalH / input.lineHeightPx))
    const targetLines = resolveTargetLines(totalLines)
    if (targetLines === 0) return cacheAndReturn(null)

    const sharedRange = document.createRange()
    let elTop = Number.isFinite(elRect.top) ? elRect.top : 0
    let actualLineH = totalH / totalLines
    let canUseSingleCharRect = typeof sharedRange.getBoundingClientRect === 'function'
      && Number.isFinite(elRect.top)
      && totalH > 0
      && actualLineH > 0
    const getCharAt = (charIdx: number): string => (
      atoms != null ? (atoms[charIdx]?.ch ?? '') : (input.text[charIdx] ?? '')
    )
    const lineAtAtom = (endIdx: number): number => countVisualLinesAtAtom(
      segs,
      endIdx,
      input.lineHeightPx,
      sharedRange,
      elTop,
      actualLineH,
      canUseSingleCharRect,
      getCharAt,
    )
    let elMutated = false

    const trySplitAtTarget = (wantLines: number): (ParaSplitResult & { firstHeightPx?: number }) | null => {
      if (wantLines < minFirst) return null
      if (elMutated) {
        el.className = 'sw-ap-p'
        el.style.width = String(input.contentW) + 'px'
        el.style.textIndent = effFirstIndent > 0 ? String(effFirstIndent) + 'em' : '0'
        el.style.textAlignLast = 'auto'
        segs = populateSplitSourceDom(el)
        elMutated = false
        elRect = el.getBoundingClientRect()
        if (Number.isFinite(elRect.top) && Number.isFinite(elRect.height) && elRect.height > 0) {
          elTop = elRect.top
          actualLineH = elRect.height / totalLines
          canUseSingleCharRect = typeof sharedRange.getBoundingClientRect === 'function' && actualLineH > 0
        } else {
          canUseSingleCharRect = false
        }
      }
      // 紧凑 ±12 / ±32 指数夹逼二分查找满足行号 <= wantLines 的最大字符偏移（与全区间 [1, maxIdx] 严格同解）
      const maxIdx = atomCount - 1
      let lo = 1
      let hi = maxIdx
      let best = 0
      if (maxIdx > 16) {
        const guess = Math.max(1, Math.min(maxIdx, Math.round(atomCount * (wantLines / totalLines))))
        const gLine = lineAtAtom(guess)
        if (gLine <= wantLines) {
          best = guess
          lo = guess + 1
          if (guess < maxIdx) {
            const p1 = Math.min(maxIdx, guess + 12)
            const l1 = lineAtAtom(p1)
            if (l1 > wantLines) {
              hi = p1 - 1
            } else {
              best = p1
              lo = p1 + 1
              if (p1 < maxIdx) {
                const p2 = Math.min(maxIdx, p1 + 32)
                const l2 = lineAtAtom(p2)
                if (l2 > wantLines) {
                  hi = p2 - 1
                } else {
                  best = p2
                  lo = p2 + 1
                }
              }
            }
          }
        } else {
          hi = guess - 1
          if (guess > 1) {
            const p1 = Math.max(1, guess - 12)
            const l1 = lineAtAtom(p1)
            if (l1 <= wantLines) {
              best = p1
              lo = p1 + 1
            } else {
              hi = p1 - 1
              if (p1 > 1) {
                const p2 = Math.max(1, p1 - 32)
                const l2 = lineAtAtom(p2)
                if (l2 <= wantLines) {
                  best = p2
                  lo = p2 + 1
                } else {
                  hi = p2 - 1
                }
              }
            }
          }
        }
      }
      while (lo <= hi) {
        const mid = (lo + hi) >> 1
        const lineCnt = lineAtAtom(mid)
        if (lineCnt <= wantLines) {
          best = mid
          lo = mid + 1
        } else {
          hi = mid - 1
        }
      }
      if (best <= 0 || best >= atomCount) return null

      // 原地将已挂载的 el 转为双子盒单次布局容器，单轮同步读出 firstH 与 restH（0 次额外 host.appendChild、减少 33% 串行回流）
      const maxAllowedFirstH = wantLines * input.lineHeightPx + 2
      let firstBox: HTMLDivElement | null = null
      let restBox: HTMLDivElement | null = null
      let cut = best
      for (let step = 0; step < 6 && cut > 0; step += 1) {
        let restStart = cut
        const cutCh = atoms != null ? atoms[cut]?.ch : input.text[cut]
        if (cutCh === '\n') restStart = cut + 1
        let cand: ParaSplitResult | null
        if (atoms != null) {
          cand = splitParaAtAtomIndex(input.text, atoms, cut, restStart)
        } else {
          let rStart = restStart
          while (rStart < atomCount && input.text[rStart] === '\n') rStart += 1
          if (cut <= 0 || rStart >= atomCount) {
            cand = null
          } else {
            const first = input.text.slice(0, cut).replace(/[ \t]+$/, '')
            const rest = input.text.slice(rStart)
            cand = first.trim() === '' || rest.trim() === ''
              ? null
              : { first, rest, rawAdvance: rStart, plainAdvance: rStart }
          }
        }
        if (cand == null) {
          cut -= 1
          continue
        }
        if (firstBox == null || restBox == null) {
          elMutated = true
          el.className = ''
          el.style.textIndent = '0'
          el.style.textAlignLast = 'auto'
          el.textContent = ''
          firstBox = buildParaDomElement(
            input.contentW,
            input.fontFamily,
            input.fontSizePt,
            input.lineHeightCss,
            effFirstIndent,
            effAlign,
            true,
          )
          restBox = buildParaDomElement(
            input.contentW,
            input.fontFamily,
            input.fontSizePt,
            input.lineHeightCss,
            0,
            effAlign,
            false,
          )
          populateParaDomElement(firstBox, cand.first)
          populateParaDomElement(restBox, cand.rest)
          el.appendChild(firstBox)
          el.appendChild(restBox)
        } else {
          populateParaDomElement(firstBox, cand.first)
          populateParaDomElement(restBox, cand.rest)
        }
        const firstH = firstBox.getBoundingClientRect().height
        if (firstH > maxAllowedFirstH) {
          cut -= 1
          continue
        }
        // 同一轮布局直接读取 restH（0 次额外回流，严格使用与 measureParaHeightDom 一致的规范化）
        const restH = restBox.getBoundingClientRect().height
        const restLines = Math.max(1, Math.round(restH / input.lineHeightPx))
        if (restLines < minRest) return null
        if (Number.isFinite(firstH) && firstH > 0) {
          lruSet(
            PARA_MEASURE_CACHE,
            paraMeasureCacheKey({
              contentW: input.contentW,
              fontFamily: input.fontFamily,
              fontSizePt: input.fontSizePt,
              lineHeightCss: input.lineHeightCss,
              firstIndentChars: effFirstIndent,
              align: effAlign,
              splitBottom: true,
              text: cand.first,
            }),
            firstH,
            PARA_MEASURE_CACHE_MAX,
          )
        }
        if (Number.isFinite(restH) && restH > 0) {
          lruSet(
            PARA_MEASURE_CACHE,
            paraMeasureCacheKey({
              contentW: input.contentW,
              fontFamily: input.fontFamily,
              fontSizePt: input.fontSizePt,
              lineHeightCss: input.lineHeightCss,
              firstIndentChars: 0,
              align: effAlign,
              splitBottom: false,
              text: cand.rest,
            }),
            restH,
            PARA_MEASURE_CACHE_MAX,
          )
        }
        return { ...cand, firstHeightPx: Math.ceil(firstH) }
      }
      return null
    }

    const res = trySplitAtTarget(targetLines)
    if (res != null) return cacheAndReturn(res)
    if (targetLines > minFirst) return cacheAndReturn(trySplitAtTarget(targetLines - 1))
    return cacheAndReturn(null)
  } finally {
    env.stage.removeChild(el)
  }
}

export interface OversizedTableRowSplitInput {
  rowText: readonly string[]
  rowCells?: readonly TableCellSpec[]
  availHeightPx: number
  measureBase: Omit<TableRowMeasureInput, 'rows' | 'cells' | 'rowHeights'> & {
    headerRow: readonly string[]
    headerCells?: readonly TableCellSpec[]
    explicitRowHeightPt?: number | null
  }
}

export interface OversizedTableRowSplitResult {
  firstRow: string[]
  firstCells?: TableCellSpec[]
  firstRowH: number
  restRow: string[]
  restCells?: TableCellSpec[]
  restRowH: number
}

/**
 * 通用超长表格数据行（> `TABLE_ROW_CANT_SPLIT_MAX_LINES` 行）跨页行内切分器：
 *  - 短列完整留在当前页，续页对应单元格置空 `''`（保留 `vmerge: 'restart'` 以无缝承接后续 `vmerge: 'continue'`）；
 *  - 超长列（支持同行多列同时超长）通过 `measureAndSplitParaDom(..., minRestLines: 1)` 切分并自动闭合/续开行内富文本标签；
 *  - 切分后调用 `measureTableRowsDom` 实测 `[header, firstRow]` 与 `[header, restRow]` 真实像素高度，若因 `<td>` 折行微差略超 `availHeightPx + 2` 自动回退 1 行重试（最多 2 次）。
 */
export function splitOversizedTableRow(
  input: OversizedTableRowSplitInput,
): OversizedTableRowSplitResult | null {
  const { rowText, rowCells, availHeightPx, measureBase } = input
  const isCompact = measureBase.borderless === true || measureBase.preset === 'borderless'
  const mar = isCompact ? COMPACT_TABLE_CELL_MAR_PT : STANDARD_TABLE_CELL_MAR_PT
  const horizPadPx = (mar.left + mar.right) * PT_PX
  const vertPadPx = (mar.top + mar.bottom) * PT_PX + (isCompact ? 0 : 1)
  const baseFontPt = Number.isFinite(measureBase.fontSizePt) && measureBase.fontSizePt > 0 ? measureBase.fontSizePt : 10.5
  const baseFontPx = baseFontPt * PT_PX
  const baseLinePx = parseLineHeightPx(measureBase.lineHeightCss, baseFontPx, measureBase.lineMult)
  const minSplitH = Math.ceil(TABLE_ROW_SPLIT_MIN_LINES * baseLinePx + vertPadPx)

  if (!Number.isFinite(availHeightPx) || availHeightPx < minSplitH) return null
  if (
    measureBase.explicitRowHeightPt != null
    && Number.isFinite(measureBase.explicitRowHeightPt)
    && measureBase.explicitRowHeightPt > 0
    && measureBase.explicitRowHeightPt * PT_PX > availHeightPx
  ) {
    return null
  }

  const colCount = Math.max(measureBase.headerRow.length, rowText.length, rowCells?.length ?? 0)
  if (colCount === 0) return null

  const hasCells = rowCells != null && rowCells.length > 0
  const srcCells: TableCellSpec[] = new Array<TableCellSpec>(colCount)
  for (let ci = 0; ci < colCount; ci += 1) {
    srcCells[ci] = rowCells?.[ci] != null
      ? { ...rowCells[ci] }
      : { text: String(rowText[ci] ?? '') }
  }
  const headCellsNorm: TableCellSpec[] | undefined = hasCells
    ? (measureBase.headerCells != null && measureBase.headerCells.length > 0
      ? measureBase.headerCells.map((c) => ({ ...c }))
      : measureBase.headerRow.map((text) => ({ text })))
    : undefined

  const colWidthsPx = resolveFallbackColWidthsPx({
    ...measureBase,
    rows: [measureBase.headerRow, rowText],
    ...(headCellsNorm != null ? { cells: [headCellsNorm, srcCells] } : {}),
  })

  const trySplitForBudget = (targetAvailH: number): OversizedTableRowSplitResult | null => {
    if (targetAvailH < minSplitH) return null
    const firstRow: string[] = new Array<string>(colCount)
    const restRow: string[] = new Array<string>(colCount)
    const firstCells: TableCellSpec[] = new Array<TableCellSpec>(colCount)
    const restCells: TableCellSpec[] = new Array<TableCellSpec>(colCount)
    let anyFirstNonEmpty = false
    let anyRestNonEmpty = false

    for (let ci = 0; ci < colCount; ci += 1) {
      const cell = srcCells[ci]
      if (cell.merged === true || cell.vmerge === 'continue') {
        firstRow[ci] = String(rowText[ci] ?? cell.text ?? '')
        restRow[ci] = ''
        firstCells[ci] = { ...cell }
        restCells[ci] = { ...cell, text: '' }
        continue
      }

      const span = Math.max(1, Number(cell.colspan) || 1)
      let spanW = 0
      for (let k = 0; k < span && ci + k < colWidthsPx.length; k += 1) {
        spanW += colWidthsPx[ci + k]
      }
      const innerW = Math.max(18, spanW - horizPadPx)
      const cellFontPt = cell.fontSize != null && Number.isFinite(cell.fontSize) && cell.fontSize > 0
        ? cell.fontSize
        : baseFontPt
      const cellFontPx = cellFontPt * PT_PX
      const cellLinePx = cellFontPt === baseFontPt
        ? baseLinePx
        : parseLineHeightPx(measureBase.lineHeightCss, cellFontPx, measureBase.lineMult)
      const cellFontFamily = cell.font != null && cell.font !== '' && measureBase.resolveFontFamily != null
        ? measureBase.resolveFontFamily(cell.font, measureBase.westFont)
        : measureBase.fontFamily
      const cellAlign = cell.align ?? measureBase.colAligns?.[ci] ?? 'left'
      const maxCellLines = Math.floor((targetAvailH - vertPadPx) / cellLinePx)
      if (maxCellLines < TABLE_ROW_SPLIT_MIN_LINES) return null

      const rawText = String(cell.text ?? rowText[ci] ?? '')
      if (rawText.trim() === '') {
        firstRow[ci] = rawText
        restRow[ci] = ''
        firstCells[ci] = { ...cell, text: rawText }
        restCells[ci] = { ...cell, text: '' }
        continue
      }

      const cellFullH = measureParaHeightDom({
        text: rawText,
        contentW: innerW,
        fontFamily: cellFontFamily,
        fontSizePt: cellFontPt,
        fontSizePx: cellFontPx,
        lineHeightCss: measureBase.lineHeightCss,
        lineHeightPx: cellLinePx,
        firstIndentChars: 0,
        align: cellAlign,
        beforePx: 0,
        afterPx: 0,
        measureOpts: { fontFamily: cellFontFamily, fontSizePt: cellFontPt },
      })
      const estLines = Math.max(1, Math.round(cellFullH / cellLinePx))

      if (estLines <= maxCellLines) {
        anyFirstNonEmpty = true
        firstRow[ci] = rawText
        restRow[ci] = ''
        firstCells[ci] = { ...cell, text: rawText }
        restCells[ci] = { ...cell, text: '' }
      } else {
        const split = measureAndSplitParaDom({
          text: rawText,
          maxLines: maxCellLines,
          contentW: innerW,
          fontFamily: cellFontFamily,
          fontSizePt: cellFontPt,
          fontSizePx: cellFontPx,
          lineHeightCss: measureBase.lineHeightCss,
          lineHeightPx: cellLinePx,
          firstIndentChars: 0,
          align: cellAlign,
          minRestLines: 1,
          measureOpts: { fontFamily: cellFontFamily, fontSizePt: cellFontPt, minRestLines: 1 },
        })
        if (split == null) return null
        anyFirstNonEmpty = true
        if (split.rest.trim() !== '') anyRestNonEmpty = true
        firstRow[ci] = split.first
        restRow[ci] = split.rest
        firstCells[ci] = { ...cell, text: split.first }
        restCells[ci] = { ...cell, text: split.rest }
      }
    }

    if (!anyFirstNonEmpty || !anyRestNonEmpty) return null

    const mFirst = measureTableRowsDom({
      ...measureBase,
      rows: [measureBase.headerRow, firstRow],
      ...(headCellsNorm != null ? { cells: [headCellsNorm, firstCells] } : {}),
      rowHeights: [null, null],
    })
    const firstRowH = mFirst.rowHeights[1] ?? Math.ceil(baseLinePx + vertPadPx)
    if (firstRowH > availHeightPx + 2) return null

    const mRest = measureTableRowsDom({
      ...measureBase,
      rows: [measureBase.headerRow, restRow],
      ...(headCellsNorm != null ? { cells: [headCellsNorm, restCells] } : {}),
      rowHeights: [null, null],
    })
    const restRowH = mRest.rowHeights[1] ?? Math.ceil(baseLinePx + vertPadPx)
    return {
      firstRow,
      ...(hasCells ? { firstCells } : {}),
      firstRowH,
      restRow,
      ...(hasCells ? { restCells } : {}),
      restRowH,
    }
  }

  for (let retry = 0; retry <= 2; retry += 1) {
    const budget = availHeightPx - retry * baseLinePx
    if (budget < minSplitH) break
    const res = trySplitForBudget(budget)
    if (res != null) return res
  }
  return null
}
