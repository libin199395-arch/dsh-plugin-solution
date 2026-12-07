/**
 * 原生 SVG 架构图编辑器操作引擎（DOMParser 保真渲染 + XMLSerializer 无损回写 + 纯函数历史栈）。
 *
 * 零第三方依赖：
 *  - 浏览器端提供 `parseSvgDom` / `serializeSvgDom` / `computeOverlayBoxInSvgCoords` / `translateSvgDomNode` /
 *    `resizeSvgDomNode` / `updateSvgDomText` / `updateSvgDomStyle` / `appendSvgDomElement`，
 *    100% 无损保留 `<defs>`、`<style>`、嵌套 `<g>`、`transform`、`text-anchor`、`dominant-baseline`、`font-*`、`opacity`、`stroke="none"`、百分比宽高与自定义属性；
 *  - 同时保留纯函数 `parseSvgSource` / `serializeSvgState`（已修复无描边加蓝框、百分比误解析、`text-anchor` / `<style>` 丢失等问题）与不可变 `UndoHistory<T>` 供 Node 单测与无 DOM 场景使用。
 */

export const SVG_NS = 'http://www.w3.org/2000/svg'
export const SW_UID_ATTR = 'data-sw-uid'
export const SW_EDITING_ATTR = 'data-sw-editing'

export type ResizeCorner = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w' | 'start' | 'end'

export type SvgAlignOp = 'left' | 'center-x' | 'right' | 'top' | 'center-y' | 'bottom' | 'distribute-h' | 'distribute-v'

export interface SvgRectElem {
  id: string
  kind: 'rect'
  x: number
  y: number
  width: number
  height: number
  rawWidth?: string
  rawHeight?: string
  rx?: number
  fill: string
  stroke?: string
  strokeWidth?: number
  extraAttrs?: string
}

export interface SvgTextElem {
  id: string
  kind: 'text'
  x: number
  y: number
  fontSize: number
  fill: string
  lines: string[]
  textAnchor?: string
  dominantBaseline?: string
  fontWeight?: string
  fontFamily?: string
  extraAttrs?: string
}

export interface SvgLineElem {
  id: string
  kind: 'line'
  x1: number
  y1: number
  x2: number
  y2: number
  stroke: string
  strokeWidth: number
  arrowEnd: boolean
  extraAttrs?: string
}

export interface SvgRawElem {
  id: string
  kind: 'raw'
  outerXml: string
  tx: number
  ty: number
}

export type SvgElem = SvgRectElem | SvgTextElem | SvgLineElem | SvgRawElem

export interface SvgDocState {
  width: number
  height: number
  viewBox: string
  defsXml: string
  stylesXml?: string
  elements: SvgElem[]
  nextSeq: number
}

export interface UndoHistory<T> {
  past: T[]
  present: T
  future: T[]
}

export function createHistory<T>(initial: T): UndoHistory<T> {
  return { past: [], present: initial, future: [] }
}

export function pushHistory<T>(h: UndoHistory<T>, next: T, maxLen = 80): UndoHistory<T> {
  const past = [...h.past, h.present]
  if (past.length > maxLen) past.splice(0, past.length - maxLen)
  return { past, present: next, future: [] }
}

export function undoHistory<T>(h: UndoHistory<T>): UndoHistory<T> {
  if (h.past.length === 0) return h
  const prev = h.past[h.past.length - 1]
  return {
    past: h.past.slice(0, -1),
    present: prev,
    future: [h.present, ...h.future],
  }
}

export function redoHistory<T>(h: UndoHistory<T>): UndoHistory<T> {
  if (h.future.length === 0) return h
  const next = h.future[0]
  return {
    past: [...h.past, h.present],
    present: next,
    future: h.future.slice(1),
  }
}

function parseAttr(tag: string, name: string): string | undefined {
  const re = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i')
  const m = re.exec(tag)
  return m != null ? (m[1] ?? m[2] ?? '') : undefined
}

function parseNum(v: string | undefined, fallback: number): number {
  if (v == null || v.trim() === '') return fallback
  const n = Number.parseFloat(v)
  return Number.isFinite(n) ? n : fallback
}

function stripKnownAttrs(rawAttrs: string, names: string[]): string {
  let out = rawAttrs
  for (const name of names) {
    const re = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"[^"]*"|'[^']*')`, 'gi')
    out = out.replace(re, '')
  }
  return out.trim()
}

function unescapeXml(s: string): string {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
}

export function escapeXml(s: string): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/** 按视觉字符宽估算单字符像素宽度（中文/全角≈1.0，大写/宽字符≈0.62，小写/数字≈0.55，空格/窄标点≈0.34） */
function estimateCharWidthPx(ch: string, fontSize: number): number {
  const code = ch.codePointAt(0) ?? 0
  if (ch === ' ' || ch === '\t' || /^[.,:;!?'`()[\]{}|\\/\-_~·]$/.test(ch)) {
    return fontSize * 0.34
  }
  if (
    (code >= 0x2e80 && code <= 0x9fff)
    || (code >= 0xac00 && code <= 0xd7af)
    || (code >= 0xf900 && code <= 0xfaff)
    || (code >= 0xfe30 && code <= 0xfe6f)
    || (code >= 0xff00 && code <= 0xffef)
    || (code >= 0x2000 && code <= 0x206f)
    || code > 0xffff
  ) {
    return fontSize * 1.0
  }
  if ((code >= 0x41 && code <= 0x5a) || ch === '@' || ch === '%' || ch === '&' || ch === '#') {
    return fontSize * 0.62
  }
  if (code <= 0x7f) {
    return fontSize * 0.55
  }
  return fontSize * 1.0
}

function measureTextWidthPx(s: string, fontSize: number): number {
  let w = 0
  for (const ch of Array.from(s)) w += estimateCharWidthPx(ch, fontSize)
  return w
}

/** 按像素宽度自动换行（中文按字自然折行，英文单词优先按空格/连字符折行，超宽单词按字符截断，保留显式换行） */
export function wrapTextToPixelWidth(text: string, maxWidthPx: number, fontSize: number): string[] {
  const manual = String(text ?? '').replace(/\r\n?/g, '\n').split('\n')
  const fs = Number.isFinite(fontSize) && fontSize > 0 ? fontSize : 14
  if (!Number.isFinite(maxWidthPx) || maxWidthPx <= 0) {
    return manual.length > 0 ? manual : ['']
  }
  const limit = maxWidthPx + 1e-6
  const out: string[] = []

  for (const para of manual) {
    if (para === '') {
      out.push('')
      continue
    }
    // 拆分为原子 token：连续空白 / ASCII 单词（可带尾部连字符） / 单字符（中文与标点）
    const tokens: string[] = []
    const chars = Array.from(para)
    let i = 0
    while (i < chars.length) {
      const ch = chars[i]
      if (ch === ' ' || ch === '\t') {
        let j = i + 1
        while (j < chars.length && (chars[j] === ' ' || chars[j] === '\t')) j += 1
        tokens.push(chars.slice(i, j).join(''))
        i = j
        continue
      }
      if (/^[A-Za-z0-9_']$/.test(ch)) {
        let j = i + 1
        while (j < chars.length && /^[A-Za-z0-9_']$/.test(chars[j])) j += 1
        if (j < chars.length && chars[j] === '-') j += 1
        tokens.push(chars.slice(i, j).join(''))
        i = j
        continue
      }
      tokens.push(ch)
      i += 1
    }

    let curLine = ''
    let curW = 0
    let pushedAny = false
    for (const tok of tokens) {
      const isSpace = /^[ \t]+$/.test(tok)
      const tokW = measureTextWidthPx(tok, fs)
      if (isSpace) {
        if (curLine === '') continue
        if (curW + tokW <= limit) {
          curLine += tok
          curW += tokW
        } else {
          out.push(curLine.trimEnd())
          pushedAny = true
          curLine = ''
          curW = 0
        }
        continue
      }
      if (curLine !== '' && curW + tokW > limit) {
        out.push(curLine.trimEnd())
        pushedAny = true
        curLine = ''
        curW = 0
      }
      if (tokW <= limit) {
        curLine += tok
        curW += tokW
      } else {
        // 单个英文单词超宽：按字符截断
        for (const ch of Array.from(tok)) {
          const cw = estimateCharWidthPx(ch, fs)
          if (curLine !== '' && curW + cw > limit) {
            out.push(curLine.trimEnd())
            pushedAny = true
            curLine = ch
            curW = cw
          } else {
            curLine += ch
            curW += cw
          }
        }
      }
    }
    if (curLine !== '' || !pushedAny) {
      out.push(curLine.trimEnd())
    }
  }
  return out.length > 0 ? out : ['']
}

/** 将软折行后的多行文本合并还原（相邻均为 ASCII 字母数字时补空格，中文直接无缝拼接） */
export function unwrapSvgTextLines(lines: readonly string[]): string {
  const cleaned = lines.map((l) => String(l ?? ''))
  if (cleaned.length === 0) return ''
  let out = cleaned[0]
  for (let i = 1; i < cleaned.length; i += 1) {
    const next = cleaned[i]
    if (next === '') continue
    if (out === '') {
      out = next
      continue
    }
    const lastCh = out[out.length - 1]
    const firstCh = next[0]
    if (/[A-Za-z0-9]/.test(lastCh) && /[A-Za-z0-9]/.test(firstCh)) {
      out += ' ' + next
    } else {
      out += next
    }
  }
  return out
}

/** 按指定每行最大字符数自动换行（同时保留手动换行） */
export function wrapTextLines(text: string, maxCharsPerLine = 0): string[] {
  const manual = String(text ?? '').replace(/\r\n?/g, '\n').split('\n')
  if (maxCharsPerLine <= 0) return manual.length > 0 ? manual : ['']
  const out: string[] = []
  for (const line of manual) {
    if (line.length <= maxCharsPerLine) {
      out.push(line)
      continue
    }
    for (let i = 0; i < line.length; i += maxCharsPerLine) {
      out.push(line.slice(i, i + maxCharsPerLine))
    }
  }
  return out.length > 0 ? out : ['']
}

/** 解析 SVG 源码为可编辑结构化状态（无损保留 `<style>`、`text-anchor`、`dominant-baseline`、`stroke="none"`、百分比尺寸与未知属性） */
export function parseSvgSource(svgText: string): SvgDocState {
  const src = String(svgText ?? '').trim()
  const svgOpen = /<svg\b([^>]*)>/i.exec(src)
  const openAttrs = svgOpen?.[1] ?? ''
  const vb = parseAttr(openAttrs, 'viewBox') ?? ''
  const rawSvgW = parseAttr(openAttrs, 'width')
  const rawSvgH = parseAttr(openAttrs, 'height')
  let width = rawSvgW != null && !rawSvgW.trim().endsWith('%') ? parseNum(rawSvgW, 800) : 800
  let height = rawSvgH != null && !rawSvgH.trim().endsWith('%') ? parseNum(rawSvgH, 500) : 500
  if (vb !== '') {
    const parts = vb.trim().split(/[\s,]+/).map(Number)
    if (parts.length === 4 && parts.every(Number.isFinite) && parts[2] > 0 && parts[3] > 0) {
      width = parts[2]
      height = parts[3]
    }
  }
  const viewBox = vb !== '' ? vb : `0 0 ${width} ${height}`

  let inner = src
  if (svgOpen != null) {
    const startIdx = svgOpen.index + svgOpen[0].length
    const closeIdx = src.toLowerCase().lastIndexOf('</svg>')
    inner = closeIdx >= startIdx ? src.slice(startIdx, closeIdx) : src.slice(startIdx)
  }

  // 提取 <defs>...</defs> 与 <style>...</style>
  let defsXml = ''
  inner = inner.replace(/<defs\b[^>]*>[\s\S]*?<\/defs>/gi, (m) => {
    defsXml += m + '\n'
    return ''
  })
  let stylesXml = ''
  inner = inner.replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, (m) => {
    stylesXml += m + '\n'
    return ''
  })

  const elements: SvgElem[] = []
  let seq = 1
  const nextId = (prefix: string): string => `${prefix}-${seq++}`

  // 按顺序扫描顶层标签（注意先完整消费嵌套 <g>...</g>）
  const tokenRe = /<(rect|line|text|g|path|polygon|polyline|circle|ellipse|image)\b([^>]*?)(?:\/>|>([\s\S]*?)<\/\1>)/gi
  let m: RegExpExecArray | null
  while ((m = tokenRe.exec(inner)) != null) {
    const tag = m[1].toLowerCase()
    const attrs = m[2] ?? ''
    const body = m[3] ?? ''
    const existingId = parseAttr(attrs, 'id')

    if (tag === 'rect') {
      const rawW = parseAttr(attrs, 'width')
      const rawH = parseAttr(attrs, 'height')
      const isPctW = rawW != null && rawW.trim().endsWith('%')
      const isPctH = rawH != null && rawH.trim().endsWith('%')
      const rxRaw = parseAttr(attrs, 'rx')
      const strokeAttr = parseAttr(attrs, 'stroke')
      const swAttr = parseAttr(attrs, 'stroke-width')
      const extraAttrs = stripKnownAttrs(attrs, ['id', 'x', 'y', 'width', 'height', 'rx', 'fill', 'stroke', 'stroke-width'])
      elements.push({
        id: existingId || nextId('rect'),
        kind: 'rect',
        x: parseNum(parseAttr(attrs, 'x'), 0),
        y: parseNum(parseAttr(attrs, 'y'), 0),
        width: isPctW ? Math.round((parseNum(rawW, 100) / 100) * width) : Math.max(1, parseNum(rawW, 120)),
        height: isPctH ? Math.round((parseNum(rawH, 100) / 100) * height) : Math.max(1, parseNum(rawH, 60)),
        ...(isPctW ? { rawWidth: rawW!.trim() } : {}),
        ...(isPctH ? { rawHeight: rawH!.trim() } : {}),
        ...(rxRaw != null ? { rx: parseNum(rxRaw, 0) } : {}),
        fill: parseAttr(attrs, 'fill') ?? 'none',
        ...(strokeAttr != null ? { stroke: strokeAttr } : {}),
        ...(swAttr != null ? { strokeWidth: parseNum(swAttr, 1) } : {}),
        ...(extraAttrs !== '' ? { extraAttrs } : {}),
      })
      continue
    }

    if (tag === 'line') {
      const markerEnd = parseAttr(attrs, 'marker-end') ?? ''
      const extraAttrs = stripKnownAttrs(attrs, ['id', 'x1', 'y1', 'x2', 'y2', 'stroke', 'stroke-width', 'marker-end'])
      elements.push({
        id: existingId || nextId('line'),
        kind: 'line',
        x1: parseNum(parseAttr(attrs, 'x1'), 0),
        y1: parseNum(parseAttr(attrs, 'y1'), 0),
        x2: parseNum(parseAttr(attrs, 'x2'), 100),
        y2: parseNum(parseAttr(attrs, 'y2'), 0),
        stroke: parseAttr(attrs, 'stroke') ?? '#334155',
        strokeWidth: parseNum(parseAttr(attrs, 'stroke-width'), 2),
        arrowEnd: markerEnd !== '',
        ...(extraAttrs !== '' ? { extraAttrs } : {}),
      })
      continue
    }

    if (tag === 'text') {
      const tspans: string[] = []
      const tsRe = /<tspan\b[^>]*>([\s\S]*?)<\/tspan>/gi
      let tm: RegExpExecArray | null
      while ((tm = tsRe.exec(body)) != null) {
        tspans.push(unescapeXml(tm[1]))
      }
      const lines = tspans.length > 0
        ? tspans
        : unescapeXml(body.replace(/<[^>]+>/g, '')).split('\n')
      const textAnchor = parseAttr(attrs, 'text-anchor')
      const dominantBaseline = parseAttr(attrs, 'dominant-baseline')
      const fontWeight = parseAttr(attrs, 'font-weight')
      const fontFamily = parseAttr(attrs, 'font-family')
      const extraAttrs = stripKnownAttrs(attrs, [
        'id', 'x', 'y', 'font-size', 'fill', 'text-anchor', 'dominant-baseline', 'font-weight', 'font-family',
      ])
      elements.push({
        id: existingId || nextId('text'),
        kind: 'text',
        x: parseNum(parseAttr(attrs, 'x'), 20),
        y: parseNum(parseAttr(attrs, 'y'), 40),
        fontSize: parseNum(parseAttr(attrs, 'font-size'), 14),
        fill: parseAttr(attrs, 'fill') ?? '#0f172a',
        lines: lines.length > 0 ? lines : [''],
        ...(textAnchor != null ? { textAnchor } : {}),
        ...(dominantBaseline != null ? { dominantBaseline } : {}),
        ...(fontWeight != null ? { fontWeight } : {}),
        ...(fontFamily != null ? { fontFamily } : {}),
        ...(extraAttrs !== '' ? { extraAttrs } : {}),
      })
      continue
    }

    elements.push({
      id: existingId || nextId(tag),
      kind: 'raw',
      outerXml: m[0],
      tx: 0,
      ty: 0,
    })
  }

  return {
    width,
    height,
    viewBox,
    defsXml,
    ...(stylesXml !== '' ? { stylesXml } : {}),
    elements,
    nextSeq: seq,
  }
}

const ARROW_MARKER_DEF = `<marker id="sw-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 0 1 L 10 5 L 0 9 z" fill="context-stroke"/></marker>`

/** 将结构化状态序列化为标准 SVG 字符串 */
export function serializeSvgState(doc: SvgDocState): string {
  const needsArrow = doc.elements.some((e) => e.kind === 'line' && e.arrowEnd)
  let defs = doc.defsXml.trim()
  if (needsArrow && !defs.includes('id="sw-arrow"')) {
    if (defs.includes('</defs>')) {
      defs = defs.replace('</defs>', `  ${ARROW_MARKER_DEF}\n</defs>`)
    } else {
      defs = `<defs>\n  ${ARROW_MARKER_DEF}\n</defs>` + (defs !== '' ? '\n' + defs : '')
    }
  }

  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${doc.width}" height="${doc.height}" viewBox="${escapeXml(doc.viewBox)}">`,
  ]
  if (defs !== '') parts.push(defs)
  if (doc.stylesXml != null && doc.stylesXml.trim() !== '') parts.push(doc.stylesXml.trim())

  for (const el of doc.elements) {
    if (el.kind === 'rect') {
      const wAttr = el.rawWidth != null ? escapeXml(el.rawWidth) : String(Math.round(el.width))
      const hAttr = el.rawHeight != null ? escapeXml(el.rawHeight) : String(Math.round(el.height))
      const rxAttr = el.rx != null && el.rx > 0 ? ` rx="${el.rx}"` : ''
      const strokeAttr = el.stroke != null && el.stroke !== '' ? ` stroke="${escapeXml(el.stroke)}"` : ''
      const swAttr = el.strokeWidth != null ? ` stroke-width="${el.strokeWidth}"` : ''
      const extra = el.extraAttrs != null && el.extraAttrs !== '' ? ' ' + el.extraAttrs : ''
      parts.push(
        `  <rect id="${escapeXml(el.id)}" x="${Math.round(el.x)}" y="${Math.round(el.y)}" width="${wAttr}" height="${hAttr}"${rxAttr} fill="${escapeXml(el.fill)}"${strokeAttr}${swAttr}${extra}/>`,
      )
    } else if (el.kind === 'line') {
      const mAttr = el.arrowEnd ? ' marker-end="url(#sw-arrow)"' : ''
      const extra = el.extraAttrs != null && el.extraAttrs !== '' ? ' ' + el.extraAttrs : ''
      parts.push(
        `  <line id="${escapeXml(el.id)}" x1="${Math.round(el.x1)}" y1="${Math.round(el.y1)}" x2="${Math.round(el.x2)}" y2="${Math.round(el.y2)}" stroke="${escapeXml(el.stroke)}" stroke-width="${el.strokeWidth}"${mAttr}${extra}/>`,
      )
    } else if (el.kind === 'text') {
      const x = Math.round(el.x)
      const y = Math.round(el.y)
      const lh = Math.round(el.fontSize * 1.35)
      const anchorAttr = el.textAnchor != null ? ` text-anchor="${escapeXml(el.textAnchor)}"` : ''
      const baseAttr = el.dominantBaseline != null ? ` dominant-baseline="${escapeXml(el.dominantBaseline)}"` : ''
      const weightAttr = el.fontWeight != null ? ` font-weight="${escapeXml(el.fontWeight)}"` : ''
      const ffAttr = ` font-family="${escapeXml(el.fontFamily ?? 'Microsoft YaHei, PingFang SC, sans-serif')}"`
      const extra = el.extraAttrs != null && el.extraAttrs !== '' ? ' ' + el.extraAttrs : ''
      const common = `id="${escapeXml(el.id)}" x="${x}" y="${y}" font-size="${el.fontSize}" fill="${escapeXml(el.fill)}"${anchorAttr}${baseAttr}${weightAttr}${ffAttr}${extra}`
      if (el.lines.length <= 1) {
        parts.push(`  <text ${common}>${escapeXml(el.lines[0] ?? '')}</text>`)
      } else {
        const tspans = el.lines
          .map((line, i) => `<tspan x="${x}" dy="${i === 0 ? 0 : lh}">${escapeXml(line)}</tspan>`)
          .join('')
        parts.push(`  <text ${common}>${tspans}</text>`)
      }
    } else {
      if (el.tx !== 0 || el.ty !== 0) {
        parts.push(`  <g transform="translate(${Math.round(el.tx)},${Math.round(el.ty)})">${el.outerXml}</g>`)
      } else {
        parts.push('  ' + el.outerXml)
      }
    }
  }
  parts.push('</svg>')
  return parts.join('\n')
}

export function moveSvgElem(doc: SvgDocState, id: string, dx: number, dy: number): SvgDocState {
  return {
    ...doc,
    elements: doc.elements.map((el) => {
      if (el.id !== id) return el
      if (el.kind === 'rect') return { ...el, x: el.x + dx, y: el.y + dy }
      if (el.kind === 'text') return { ...el, x: el.x + dx, y: el.y + dy }
      if (el.kind === 'line') return { ...el, x1: el.x1 + dx, y1: el.y1 + dy, x2: el.x2 + dx, y2: el.y2 + dy }
      return { ...el, tx: el.tx + dx, ty: el.ty + dy }
    }),
  }
}

export function resizeSvgElem(
  doc: SvgDocState,
  id: string,
  corner: ResizeCorner,
  dx: number,
  dy: number,
): SvgDocState {
  const MIN = 16
  return {
    ...doc,
    elements: doc.elements.map((el) => {
      if (el.id !== id) return el
      if (el.kind === 'rect') {
        let { x, y, width, height } = el
        if (corner === 'se') {
          width = Math.max(MIN, width + dx)
          height = Math.max(MIN, height + dy)
        } else if (corner === 'sw') {
          const nw = Math.max(MIN, width - dx)
          x = x + (width - nw)
          width = nw
          height = Math.max(MIN, height + dy)
        } else if (corner === 'ne') {
          width = Math.max(MIN, width + dx)
          const nh = Math.max(MIN, height - dy)
          y = y + (height - nh)
          height = nh
        } else if (corner === 'nw') {
          const nw = Math.max(MIN, width - dx)
          const nh = Math.max(MIN, height - dy)
          x = x + (width - nw)
          y = y + (height - nh)
          width = nw
          height = nh
        } else if (corner === 'e') {
          width = Math.max(MIN, width + dx)
        } else if (corner === 'w') {
          const nw = Math.max(MIN, width - dx)
          x = x + (width - nw)
          width = nw
        } else if (corner === 's') {
          height = Math.max(MIN, height + dy)
        } else if (corner === 'n') {
          const nh = Math.max(MIN, height - dy)
          y = y + (height - nh)
          height = nh
        }
        return { ...el, x, y, width, height, rawWidth: undefined, rawHeight: undefined }
      }
      if (el.kind === 'line') {
        if (corner === 'start') return { ...el, x1: el.x1 + dx, y1: el.y1 + dy }
        if (corner === 'end') return { ...el, x2: el.x2 + dx, y2: el.y2 + dy }
      }
      return el
    }),
  }
}

export function updateSvgElemStyle(
  doc: SvgDocState,
  id: string,
  patch: { fill?: string; stroke?: string; strokeWidth?: number; rx?: number; fontSize?: number; fontFamily?: string; fontWeight?: string },
): SvgDocState {
  return {
    ...doc,
    elements: doc.elements.map((el) => {
      if (el.id !== id) return el
      if (el.kind === 'rect') {
        return {
          ...el,
          ...(patch.fill != null ? { fill: patch.fill } : {}),
          ...(patch.stroke != null ? { stroke: patch.stroke } : {}),
          ...(patch.strokeWidth != null ? { strokeWidth: Math.max(0, patch.strokeWidth) } : {}),
          ...(patch.rx != null ? { rx: Math.max(0, patch.rx) } : {}),
        }
      }
      if (el.kind === 'line') {
        return {
          ...el,
          ...(patch.stroke != null ? { stroke: patch.stroke } : {}),
          ...(patch.strokeWidth != null ? { strokeWidth: Math.max(0.5, patch.strokeWidth) } : {}),
        }
      }
      if (el.kind === 'text') {
        return {
          ...el,
          ...(patch.fill != null ? { fill: patch.fill } : {}),
          ...(patch.fontSize != null ? { fontSize: Math.max(8, Math.min(72, patch.fontSize)) } : {}),
          ...(patch.fontFamily != null ? { fontFamily: patch.fontFamily } : {}),
          ...(patch.fontWeight != null ? { fontWeight: patch.fontWeight } : {}),
        }
      }
      return el
    }),
  }
}

export function updateSvgTextLines(
  doc: SvgDocState,
  id: string,
  text: string,
  maxCharsPerLine = 0,
): SvgDocState {
  const lines = wrapTextLines(text, maxCharsPerLine)
  return {
    ...doc,
    elements: doc.elements.map((el) => (el.id === id && el.kind === 'text' ? { ...el, lines } : el)),
  }
}

export function addSvgRect(doc: SvgDocState, x = 80, y = 80, opts?: { rx?: number }): { doc: SvgDocState; id: string } {
  const id = 'rect-' + String(doc.nextSeq)
  const elem: SvgRectElem = {
    id,
    kind: 'rect',
    x,
    y,
    width: 160,
    height: 64,
    rx: opts?.rx != null ? Math.max(0, opts.rx) : 6,
    fill: '#eff6ff',
    stroke: '#2563eb',
    strokeWidth: 1.5,
  }
  return {
    id,
    doc: { ...doc, nextSeq: doc.nextSeq + 1, elements: [...doc.elements, elem] },
  }
}

export function addSvgText(doc: SvgDocState, x = 100, y = 120, text = '双击编辑文字'): { doc: SvgDocState; id: string } {
  const id = 'text-' + String(doc.nextSeq)
  const elem: SvgTextElem = {
    id,
    kind: 'text',
    x,
    y,
    fontSize: 14,
    fill: '#0f172a',
    lines: wrapTextLines(text),
  }
  return {
    id,
    doc: { ...doc, nextSeq: doc.nextSeq + 1, elements: [...doc.elements, elem] },
  }
}

export function addSvgArrow(
  doc: SvgDocState,
  x1 = 120,
  y1 = 180,
  x2 = 280,
  y2 = 180,
): { doc: SvgDocState; id: string } {
  const id = 'arrow-' + String(doc.nextSeq)
  const elem: SvgLineElem = {
    id,
    kind: 'line',
    x1,
    y1,
    x2,
    y2,
    stroke: '#334155',
    strokeWidth: 2,
    arrowEnd: true,
  }
  return {
    id,
    doc: { ...doc, nextSeq: doc.nextSeq + 1, elements: [...doc.elements, elem] },
  }
}

export function deleteSvgElem(doc: SvgDocState, id: string): SvgDocState {
  return {
    ...doc,
    elements: doc.elements.filter((el) => el.id !== id),
  }
}

/** 批量复制图元（默认偏移 +16, +16，分配新 ID） */
export function duplicateSvgElems(
  doc: SvgDocState,
  ids: readonly string[],
  dx = 16,
  dy = 16,
): { doc: SvgDocState; newIds: string[] } {
  const idSet = new Set(ids)
  let seq = doc.nextSeq
  const clones: SvgElem[] = []
  const newIds: string[] = []
  for (const el of doc.elements) {
    if (!idSet.has(el.id)) continue
    const newId = el.kind + '-' + String(seq++)
    newIds.push(newId)
    if (el.kind === 'rect') {
      clones.push({ ...el, id: newId, x: el.x + dx, y: el.y + dy })
    } else if (el.kind === 'text') {
      clones.push({ ...el, id: newId, x: el.x + dx, y: el.y + dy, lines: [...el.lines] })
    } else if (el.kind === 'line') {
      clones.push({ ...el, id: newId, x1: el.x1 + dx, y1: el.y1 + dy, x2: el.x2 + dx, y2: el.y2 + dy })
    } else {
      clones.push({ ...el, id: newId })
    }
  }
  return {
    newIds,
    doc: { ...doc, nextSeq: seq, elements: [...doc.elements, ...clones] },
  }
}

/** 归一化常见 SVG 颜色（#RGB / #RRGGBB / rgb(...)）为大写 #RRGGBB；忽略 none/transparent/url(...) */
export function normalizeSvgColor(raw: string | null | undefined): string | null {
  const s = (raw ?? '').trim()
  if (s === '') return null
  const low = s.toLowerCase()
  if (low === 'none' || low === 'transparent' || low === 'currentcolor' || low === 'context-stroke' || low === 'context-fill' || low.startsWith('url(')) {
    return null
  }
  if (/^#[0-9a-f]{6}$/i.test(s)) return s.toUpperCase()
  const hex3 = /^#([0-9a-f]{3})$/i.exec(s)
  if (hex3 != null) {
    const h3 = hex3[1].toUpperCase()
    return '#' + h3[0] + h3[0] + h3[1] + h3[1] + h3[2] + h3[2]
  }
  const rgb = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})/i.exec(s)
  if (rgb != null) {
    const ch = (v: string): string => Math.max(0, Math.min(255, Number(v) || 0)).toString(16).padStart(2, '0').toUpperCase()
    return '#' + ch(rgb[1]) + ch(rgb[2]) + ch(rgb[3])
  }
  return null
}

/** 自动扫描当前 SVG 文档所有填充色与描边色，去重并按出现频次降序返回「本图配色」色板 */
export function extractSvgPalette(svgXml: string, maxColors = 16): string[] {
  const counts = new Map<string, number>()
  const add = (raw: string): void => {
    const hex = normalizeSvgColor(raw)
    if (hex == null) return
    counts.set(hex, (counts.get(hex) ?? 0) + 1)
  }
  // 匹配属性 fill="..." / stroke="..." 以及 style="..." 中的 fill:... / stroke:...
  const attrRe = /\b(?:fill|stroke)\s*=\s*["']([^"']+)["']/gi
  let m: RegExpExecArray | null
  while ((m = attrRe.exec(svgXml)) !== null) add(m[1])
  const cssRe = /\b(?:fill|stroke)\s*:\s*([^;}"']+)/gi
  while ((m = cssRe.exec(svgXml)) !== null) add(m[1])

  return Array.from(counts.entries())
    .sort((a, b) => (b[1] !== a[1] ? b[1] - a[1] : a[0].localeCompare(b[0])))
    .slice(0, maxColors)
    .map(([hex]) => hex)
}

/** 计算多图元对齐 / 等距分布位移增量（纯函数，可用于 DOM 与 Node 单测） */
export function computeSvgAlignDeltas(
  items: ReadonlyArray<{ id: string; box: SvgBBox }>,
  op: SvgAlignOp,
): Array<{ id: string; dx: number; dy: number }> {
  if (items.length < 2) return []
  const round1 = (n: number): number => Math.round(n * 10) / 10

  if (op === 'distribute-h') {
    if (items.length < 3) return []
    const sorted = [...items].sort((a, b) => a.box.x - b.box.x)
    const first = sorted[0]
    const last = sorted[sorted.length - 1]
    const totalSpan = (last.box.x + last.box.width) - first.box.x
    const sumW = sorted.reduce((acc, it) => acc + it.box.width, 0)
    const gap = (totalSpan - sumW) / (sorted.length - 1)
    let cursor = first.box.x + first.box.width + gap
    const res: Array<{ id: string; dx: number; dy: number }> = []
    for (let i = 1; i < sorted.length - 1; i += 1) {
      const it = sorted[i]
      const dx = round1(cursor - it.box.x)
      if (dx !== 0) res.push({ id: it.id, dx, dy: 0 })
      cursor += it.box.width + gap
    }
    return res
  }

  if (op === 'distribute-v') {
    if (items.length < 3) return []
    const sorted = [...items].sort((a, b) => a.box.y - b.box.y)
    const first = sorted[0]
    const last = sorted[sorted.length - 1]
    const totalSpan = (last.box.y + last.box.height) - first.box.y
    const sumH = sorted.reduce((acc, it) => acc + it.box.height, 0)
    const gap = (totalSpan - sumH) / (sorted.length - 1)
    let cursor = first.box.y + first.box.height + gap
    const res: Array<{ id: string; dx: number; dy: number }> = []
    for (let i = 1; i < sorted.length - 1; i += 1) {
      const it = sorted[i]
      const dy = round1(cursor - it.box.y)
      if (dy !== 0) res.push({ id: it.id, dx: 0, dy })
      cursor += it.box.height + gap
    }
    return res
  }

  let minX = Infinity
  let maxX = -Infinity
  let minY = Infinity
  let maxY = -Infinity
  for (const it of items) {
    if (it.box.x < minX) minX = it.box.x
    if (it.box.x + it.box.width > maxX) maxX = it.box.x + it.box.width
    if (it.box.y < minY) minY = it.box.y
    if (it.box.y + it.box.height > maxY) maxY = it.box.y + it.box.height
  }
  const midX = (minX + maxX) / 2
  const midY = (minY + maxY) / 2

  const out: Array<{ id: string; dx: number; dy: number }> = []
  for (const it of items) {
    let dx = 0
    let dy = 0
    if (op === 'left') dx = round1(minX - it.box.x)
    else if (op === 'right') dx = round1(maxX - (it.box.x + it.box.width))
    else if (op === 'center-x') dx = round1(midX - (it.box.x + it.box.width / 2))
    else if (op === 'top') dy = round1(minY - it.box.y)
    else if (op === 'bottom') dy = round1(maxY - (it.box.y + it.box.height))
    else if (op === 'center-y') dy = round1(midY - (it.box.y + it.box.height / 2))
    if (dx !== 0 || dy !== 0) out.push({ id: it.id, dx, dy })
  }
  return out
}

/** 纯函数层多图元对齐/分布（供 Node 单测与无 DOM 场景使用） */
export function alignSvgElems(doc: SvgDocState, ids: readonly string[], op: SvgAlignOp): SvgDocState {
  const idSet = new Set(ids)
  const items: Array<{ id: string; box: SvgBBox }> = []
  for (const el of doc.elements) {
    if (!idSet.has(el.id)) continue
    if (el.kind === 'rect') {
      items.push({ id: el.id, box: { x: el.x, y: el.y, width: el.width, height: el.height } })
    } else if (el.kind === 'line') {
      const x = Math.min(el.x1, el.x2)
      const y = Math.min(el.y1, el.y2)
      items.push({ id: el.id, box: { x, y, width: Math.abs(el.x2 - el.x1), height: Math.abs(el.y2 - el.y1) } })
    } else if (el.kind === 'text') {
      const maxLen = Math.max(1, ...el.lines.map((l) => l.length))
      items.push({ id: el.id, box: { x: el.x, y: el.y - el.fontSize, width: maxLen * el.fontSize, height: el.lines.length * el.fontSize * 1.35 } })
    }
  }
  const deltas = computeSvgAlignDeltas(items, op)
  let next = doc
  for (const d of deltas) {
    next = moveSvgElem(next, d.id, d.dx, d.dy)
  }
  return next
}

/* ================================ 浏览器端原生 DOMParser / XMLSerializer 无损编辑原语 ================================ */

const SELECTABLE_TAGS = new Set(['rect', 'text', 'line', 'path', 'circle', 'ellipse', 'polygon', 'polyline', 'image'])
const NON_SELECTABLE_CONTAINERS = new Set(['defs', 'style', 'marker', 'clippath', 'mask', 'filter', 'lineargradient', 'radialgradient'])

export interface SvgCanvasMetrics {
  minX: number
  minY: number
  width: number
  height: number
  viewBox: string
}

export interface SvgBBox {
  x: number
  y: number
  width: number
  height: number
}

/** 浏览器端用原生 DOMParser 解析 SVG，100% 保留原文档全部节点与属性 */
export function parseSvgDom(svgText: string): SVGSVGElement {
  const clean = String(svgText ?? '').trim() || '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="500" viewBox="0 0 800 500"></svg>'
  const parser = new DOMParser()
  const doc = parser.parseFromString(clean, 'image/svg+xml')
  const errNode = doc.querySelector('parsererror')
  if (errNode != null) {
    throw new Error('SVG 解析失败：' + (errNode.textContent ?? 'XML 语法错误').slice(0, 120))
  }
  const root = doc.documentElement
  if (root == null || root.tagName.toLowerCase() !== 'svg') {
    throw new Error('SVG 文档根节点不是 <svg>')
  }
  if (!root.getAttribute('xmlns')) root.setAttribute('xmlns', SVG_NS)
  assignStableSvgUids(root as unknown as SVGSVGElement)
  return root as unknown as SVGSVGElement
}

/** 为所有可交互图元分配稳定的内部索引属性（序列化回写时自动剥离，不污染源 SVG） */
export function assignStableSvgUids(svgEl: SVGSVGElement, force = false): void {
  let seq = 1
  const walk = (node: Element): void => {
    const tag = node.tagName.toLowerCase()
    if (NON_SELECTABLE_CONTAINERS.has(tag)) {
      return
    }
    if (SELECTABLE_TAGS.has(tag)) {
      if (force || !node.getAttribute(SW_UID_ATTR)) {
        node.setAttribute(SW_UID_ATTR, 'swu-' + String(seq++))
      } else {
        seq += 1
      }
    }
    for (let i = 0; i < node.children.length; i += 1) {
      walk(node.children[i])
    }
  }
  walk(svgEl)
}

/** 计算当前 svgRoot 中下一个确定性顺序 UID（与 assignStableSvgUids 的 DFS 序号 swu-N 保持一致） */
export function nextSequentialSvgUid(svgEl: SVGSVGElement): string {
  let count = 0
  const walk = (node: Element): void => {
    const tag = node.tagName.toLowerCase()
    if (NON_SELECTABLE_CONTAINERS.has(tag)) return
    if (SELECTABLE_TAGS.has(tag)) count += 1
    for (let i = 0; i < node.children.length; i += 1) {
      walk(node.children[i])
    }
  }
  walk(svgEl)
  return 'swu-' + String(count + 1)
}

/** 读取 SVG 画布坐标尺寸与 viewBox（不误解析 width="100%" 为 100） */
export function getSvgCanvasMetrics(svgEl: SVGSVGElement): SvgCanvasMetrics {
  const vb = (svgEl.getAttribute('viewBox') ?? '').trim()
  if (vb !== '') {
    const parts = vb.split(/[\s,]+/).map(Number)
    if (parts.length === 4 && parts.every(Number.isFinite) && parts[2] > 0 && parts[3] > 0) {
      return { minX: parts[0], minY: parts[1], width: parts[2], height: parts[3], viewBox: vb }
    }
  }
  const rawW = svgEl.getAttribute('width') ?? ''
  const rawH = svgEl.getAttribute('height') ?? ''
  const w = !rawW.trim().endsWith('%') ? parseNum(rawW, 800) : 800
  const h = !rawH.trim().endsWith('%') ? parseNum(rawH, 500) : 500
  return { minX: 0, minY: 0, width: Math.max(10, w), height: Math.max(10, h), viewBox: `0 0 ${w} ${h}` }
}

/** 用原生 XMLSerializer 无损序列化 SVG（剥离编辑器临时 `data-sw-uid` 与 `data-sw-editing` 属性） */
export function serializeSvgDom(svgEl: SVGSVGElement): string {
  const clone = svgEl.cloneNode(true) as SVGSVGElement
  clone.removeAttribute(SW_UID_ATTR)
  clone.removeAttribute(SW_EDITING_ATTR)
  clone.querySelectorAll('[' + SW_UID_ATTR + ']').forEach((n) => n.removeAttribute(SW_UID_ATTR))
  clone.querySelectorAll('[' + SW_EDITING_ATTR + ']').forEach((n) => n.removeAttribute(SW_EDITING_ATTR))
  return new XMLSerializer().serializeToString(clone)
}

/** 从事件目标向上查找最近的可选图形节点（支持 `<text>` 内的 `<tspan>` 点击命中 `<text>`） */
export function findSelectableSvgNode(target: EventTarget | null, svgRoot: SVGSVGElement): SVGGraphicsElement | null {
  let cur = target as Element | null
  while (cur != null && cur !== svgRoot) {
    const tag = cur.tagName.toLowerCase()
    if (tag === 'defs' || tag === 'marker' || tag === 'style') return null
    if (SELECTABLE_TAGS.has(tag)) return cur as unknown as SVGGraphicsElement
    cur = cur.parentElement
  }
  return null
}

/** 利用原生 `getBBox()` 与 `getCTM()` 将嵌套 `<g transform>` 内图元的精确包围盒投影到根 `<svg>` 坐标系 */
export function computeOverlayBoxInSvgCoords(
  svgRoot: SVGSVGElement,
  targetEl: SVGGraphicsElement,
): SvgBBox | null {
  try {
    const bbox = targetEl.getBBox()
    const elCtm = targetEl.getCTM()
    const rootCtm = svgRoot.getCTM()
    if (elCtm == null || rootCtm == null) {
      return { x: bbox.x, y: bbox.y, width: bbox.width, height: bbox.height }
    }
    const rel = rootCtm.inverse().multiply(elCtm)
    const pts = [
      new DOMPoint(bbox.x, bbox.y).matrixTransform(rel),
      new DOMPoint(bbox.x + bbox.width, bbox.y).matrixTransform(rel),
      new DOMPoint(bbox.x, bbox.y + bbox.height).matrixTransform(rel),
      new DOMPoint(bbox.x + bbox.width, bbox.y + bbox.height).matrixTransform(rel),
    ]
    let minX = Infinity
    let minY = Infinity
    let maxX = -Infinity
    let maxY = -Infinity
    for (const p of pts) {
      if (p.x < minX) minX = p.x
      if (p.y < minY) minY = p.y
      if (p.x > maxX) maxX = p.x
      if (p.y > maxY) maxY = p.y
    }
    if (!Number.isFinite(minX) || !Number.isFinite(minY)) return null
    return { x: minX, y: minY, width: Math.max(2, maxX - minX), height: Math.max(2, maxY - minY) }
  } catch {
    return null
  }
}

/** 将根 `<svg>` 坐标增量 `(dx, dy)` 转换为目标节点父级局部坐标增量（精确兼容 `<g transform>` 嵌套） */
function deltaToParentLocal(svgRoot: SVGSVGElement, el: SVGGraphicsElement, dx: number, dy: number): { lx: number; ly: number } {
  try {
    const parent = el.parentElement as unknown as SVGGraphicsElement | null
    const parentCtm = parent != null && typeof parent.getCTM === 'function' ? parent.getCTM() : svgRoot.getCTM()
    const rootCtm = svgRoot.getCTM()
    if (parentCtm != null && rootCtm != null) {
      const m = parentCtm.inverse().multiply(rootCtm)
      return { lx: m.a * dx + m.c * dy, ly: m.b * dx + m.d * dy }
    }
  } catch { /* fallback */ }
  return { lx: dx, ly: dy }
}

/** 叠加/更新元素的 `transform="translate(x, y)"`（保留原有 rotate/scale 等其他变换） */
function addTranslateTransform(el: Element, tx: number, ty: number): void {
  const cur = (el.getAttribute('transform') ?? '').trim()
  const re = /^translate\(\s*([+-]?[\d.]+)(?:[\s,]+([+-]?[\d.]+))?\s*\)/i
  const m = re.exec(cur)
  if (m != null) {
    const nx = Math.round((Number(m[1]) + tx) * 10) / 10
    const ny = Math.round(((m[2] != null ? Number(m[2]) : 0) + ty) * 10) / 10
    const rest = cur.slice(m[0].length).trim()
    el.setAttribute('transform', `translate(${nx},${ny})` + (rest !== '' ? ' ' + rest : ''))
  } else {
    const nx = Math.round(tx * 10) / 10
    const ny = Math.round(ty * 10) / 10
    el.setAttribute('transform', `translate(${nx},${ny})` + (cur !== '' ? ' ' + cur : ''))
  }
}

/** 无损移动 DOM 图元（按根 SVG 坐标增量 dx/dy） */
export function translateSvgDomNode(svgRoot: SVGSVGElement, el: SVGGraphicsElement, dx: number, dy: number): void {
  if (dx === 0 && dy === 0) return
  const { lx, ly } = deltaToParentLocal(svgRoot, el, dx, dy)
  const tag = el.tagName.toLowerCase()
  const hasTransform = (el.getAttribute('transform') ?? '').trim() !== ''
  if (!hasTransform && (tag === 'rect' || tag === 'image')) {
    const x = parseNum(el.getAttribute('x') ?? undefined, 0) + lx
    const y = parseNum(el.getAttribute('y') ?? undefined, 0) + ly
    el.setAttribute('x', String(Math.round(x * 10) / 10))
    el.setAttribute('y', String(Math.round(y * 10) / 10))
    return
  }
  if (!hasTransform && tag === 'text') {
    const x = parseNum(el.getAttribute('x') ?? undefined, 0) + lx
    const y = parseNum(el.getAttribute('y') ?? undefined, 0) + ly
    el.setAttribute('x', String(Math.round(x * 10) / 10))
    el.setAttribute('y', String(Math.round(y * 10) / 10))
    el.querySelectorAll('tspan').forEach((ts) => {
      const tx = ts.getAttribute('x')
      if (tx != null && tx.trim() !== '') {
        ts.setAttribute('x', String(Math.round((parseNum(tx, 0) + lx) * 10) / 10))
      }
      const ty = ts.getAttribute('y')
      if (ty != null && ty.trim() !== '') {
        ts.setAttribute('y', String(Math.round((parseNum(ty, 0) + ly) * 10) / 10))
      }
    })
    return
  }
  if (!hasTransform && tag === 'line') {
    el.setAttribute('x1', String(Math.round((parseNum(el.getAttribute('x1') ?? undefined, 0) + lx) * 10) / 10))
    el.setAttribute('y1', String(Math.round((parseNum(el.getAttribute('y1') ?? undefined, 0) + ly) * 10) / 10))
    el.setAttribute('x2', String(Math.round((parseNum(el.getAttribute('x2') ?? undefined, 0) + lx) * 10) / 10))
    el.setAttribute('y2', String(Math.round((parseNum(el.getAttribute('y2') ?? undefined, 0) + ly) * 10) / 10))
    return
  }
  if (!hasTransform && (tag === 'circle' || tag === 'ellipse')) {
    el.setAttribute('cx', String(Math.round((parseNum(el.getAttribute('cx') ?? undefined, 0) + lx) * 10) / 10))
    el.setAttribute('cy', String(Math.round((parseNum(el.getAttribute('cy') ?? undefined, 0) + ly) * 10) / 10))
    return
  }
  addTranslateTransform(el, lx, ly)
}

/** 无损缩放 DOM 图元（支持 rect / image / line / circle / ellipse） */
export function resizeSvgDomNode(
  svgRoot: SVGSVGElement,
  el: SVGGraphicsElement,
  corner: ResizeCorner,
  dx: number,
  dy: number,
): void {
  const { lx, ly } = deltaToParentLocal(svgRoot, el, dx, dy)
  const tag = el.tagName.toLowerCase()
  const MIN = 12
  if (tag === 'rect' || tag === 'image') {
    const rawW = el.getAttribute('width') ?? ''
    const rawH = el.getAttribute('height') ?? ''
    if (rawW.trim().endsWith('%') || rawH.trim().endsWith('%')) return
    let x = parseNum(el.getAttribute('x') ?? undefined, 0)
    let y = parseNum(el.getAttribute('y') ?? undefined, 0)
    let w = parseNum(rawW, 100)
    let h = parseNum(rawH, 50)
    if (corner === 'se') {
      w = Math.max(MIN, w + lx)
      h = Math.max(MIN, h + ly)
    } else if (corner === 'sw') {
      const nw = Math.max(MIN, w - lx)
      x += w - nw
      w = nw
      h = Math.max(MIN, h + ly)
    } else if (corner === 'ne') {
      w = Math.max(MIN, w + lx)
      const nh = Math.max(MIN, h - ly)
      y += h - nh
      h = nh
    } else if (corner === 'nw') {
      const nw = Math.max(MIN, w - lx)
      const nh = Math.max(MIN, h - ly)
      x += w - nw
      y += h - nh
      w = nw
      h = nh
    } else if (corner === 'e') {
      w = Math.max(MIN, w + lx)
    } else if (corner === 'w') {
      const nw = Math.max(MIN, w - lx)
      x += w - nw
      w = nw
    } else if (corner === 's') {
      h = Math.max(MIN, h + ly)
    } else if (corner === 'n') {
      const nh = Math.max(MIN, h - ly)
      y += h - nh
      h = nh
    }
    el.setAttribute('x', String(Math.round(x * 10) / 10))
    el.setAttribute('y', String(Math.round(y * 10) / 10))
    el.setAttribute('width', String(Math.round(w * 10) / 10))
    el.setAttribute('height', String(Math.round(h * 10) / 10))
    return
  }
  if (tag === 'line') {
    if (corner === 'start') {
      el.setAttribute('x1', String(Math.round((parseNum(el.getAttribute('x1') ?? undefined, 0) + lx) * 10) / 10))
      el.setAttribute('y1', String(Math.round((parseNum(el.getAttribute('y1') ?? undefined, 0) + ly) * 10) / 10))
    } else if (corner === 'end') {
      el.setAttribute('x2', String(Math.round((parseNum(el.getAttribute('x2') ?? undefined, 0) + lx) * 10) / 10))
      el.setAttribute('y2', String(Math.round((parseNum(el.getAttribute('y2') ?? undefined, 0) + ly) * 10) / 10))
    }
    return
  }
  if (tag === 'circle') {
    const r = parseNum(el.getAttribute('r') ?? undefined, 20)
    let delta = 0
    if (corner === 'e') delta = lx / 2
    else if (corner === 'w') delta = -lx / 2
    else if (corner === 's') delta = ly / 2
    else if (corner === 'n') delta = -ly / 2
    else {
      const signX = corner === 'nw' || corner === 'sw' ? -1 : 1
      const signY = corner === 'nw' || corner === 'ne' ? -1 : 1
      delta = (signX * lx + signY * ly) / 2
    }
    el.setAttribute('r', String(Math.max(6, Math.round((r + delta) * 10) / 10)))
    return
  }
  if (tag === 'ellipse') {
    const rx = parseNum(el.getAttribute('rx') ?? undefined, 30)
    const ry = parseNum(el.getAttribute('ry') ?? undefined, 20)
    if (corner === 'e' || corner === 'w') {
      const signX = corner === 'w' ? -1 : 1
      el.setAttribute('rx', String(Math.max(6, Math.round((rx + signX * lx / 2) * 10) / 10)))
    } else if (corner === 'n' || corner === 's') {
      const signY = corner === 'n' ? -1 : 1
      el.setAttribute('ry', String(Math.max(6, Math.round((ry + signY * ly / 2) * 10) / 10)))
    } else {
      const signX = corner === 'nw' || corner === 'sw' ? -1 : 1
      const signY = corner === 'nw' || corner === 'ne' ? -1 : 1
      el.setAttribute('rx', String(Math.max(6, Math.round((rx + signX * lx / 2) * 10) / 10)))
      el.setAttribute('ry', String(Math.max(6, Math.round((ry + signY * ly / 2) * 10) / 10)))
    }
  }
}

/** 读取 `<text>` 节点的多行纯文本 */
export function readSvgDomText(el: SVGTextElement): string {
  const tspans = el.querySelectorAll('tspan')
  if (tspans.length > 0) {
    return Array.from(tspans).map((t) => t.textContent ?? '').join('\n')
  }
  return el.textContent ?? ''
}

/** 无损更新 `<text>` 文字内容：100% 保留原 `text-anchor`、`dominant-baseline`、`font-*`、`style`、`class`、`x`/`y` */
export function updateSvgDomText(el: SVGTextElement, text: string, maxCharsPerLine = 0): void {
  const lines = wrapTextLines(text, maxCharsPerLine)
  const doc = el.ownerDocument
  const firstTspan = el.querySelector('tspan')
  const elX = el.getAttribute('x')
  const elY = el.getAttribute('y')
  const tsX = firstTspan?.getAttribute('x') ?? null
  const tsY = firstTspan?.getAttribute('y') ?? null
  if ((elX == null || elX.trim() === '') && tsX != null && tsX.trim() !== '') {
    el.setAttribute('x', tsX)
  }
  if ((elY == null || elY.trim() === '') && tsY != null && tsY.trim() !== '') {
    el.setAttribute('y', tsY)
  }
  const xAttr = el.getAttribute('x') ?? tsX ?? '0'
  const fsRaw = el.getAttribute('font-size') ?? (typeof getComputedStyle === 'function' ? getComputedStyle(el).fontSize : '14')
  const fs = Math.max(8, parseNum(fsRaw, 14))
  const lh = Math.round(fs * 1.35)

  while (el.firstChild != null) el.removeChild(el.firstChild)
  if (lines.length <= 1) {
    el.appendChild(doc.createTextNode(lines[0] ?? ''))
    return
  }
  lines.forEach((line, i) => {
    const ts = doc.createElementNS(SVG_NS, 'tspan')
    ts.setAttribute('x', xAttr)
    ts.setAttribute('dy', i === 0 ? '0' : String(lh))
    ts.textContent = line
    el.appendChild(ts)
  })
}

/**
 * 按目标像素宽度实时重排 `<text>` 自动换行（100% 原生 `<tspan>`，Word/PDF 完美兼容）。
 * - 居中基线保护：`dominant-baseline` 为 `central`/`middle` 时，首行 `dy` 自动补偿 `-((lines.length - 1) * lh) / 2`；
 * - 支持 `opts.anchorShiftDx` 在拖拽非锚点边时同步调整 `x` 坐标（自动转换到父级局部坐标系）。
 */
export function reflowSvgDomTextToWidth(
  svgRoot: SVGSVGElement,
  el: SVGTextElement,
  rawSingleFlowText: string,
  targetWidthPx: number,
  opts?: { anchorShiftDx?: number },
): void {
  const doc = el.ownerDocument
  const firstTspan = el.querySelector('tspan')
  const elX = el.getAttribute('x')
  const elY = el.getAttribute('y')
  const tsX = firstTspan?.getAttribute('x') ?? null
  const tsY = firstTspan?.getAttribute('y') ?? null
  if ((elX == null || elX.trim() === '') && tsX != null && tsX.trim() !== '') {
    el.setAttribute('x', tsX)
  }
  if ((elY == null || elY.trim() === '') && tsY != null && tsY.trim() !== '') {
    el.setAttribute('y', tsY)
  }

  let curX = parseNum(el.getAttribute('x') ?? tsX ?? undefined, 0)
  if (opts?.anchorShiftDx != null && Number.isFinite(opts.anchorShiftDx) && opts.anchorShiftDx !== 0) {
    const { lx } = deltaToParentLocal(svgRoot, el as unknown as SVGGraphicsElement, opts.anchorShiftDx, 0)
    curX = Math.round((curX + lx) * 10) / 10
    el.setAttribute('x', String(curX))
  }
  const xAttr = el.getAttribute('x') ?? String(curX)

  const cs = typeof getComputedStyle === 'function' ? getComputedStyle(el) : null
  const fsRaw = el.getAttribute('font-size') ?? cs?.fontSize ?? '14'
  const fs = Math.max(8, parseNum(fsRaw, 14))
  const lh = Math.round(fs * 1.35)
  const baseline = (el.getAttribute('dominant-baseline') ?? cs?.dominantBaseline ?? '').trim().toLowerCase()
  const isMiddleBaseline = baseline === 'central' || baseline === 'middle'

  const clampedWidth = Math.max(fs * 2, Number.isFinite(targetWidthPx) ? targetWidthPx : fs * 2)
  const lines = wrapTextToPixelWidth(rawSingleFlowText, clampedWidth, fs)

  while (el.firstChild != null) el.removeChild(el.firstChild)
  if (lines.length <= 1) {
    el.appendChild(doc.createTextNode(lines[0] ?? ''))
    return
  }
  const firstDy = isMiddleBaseline
    ? Math.round((-((lines.length - 1) * lh) / 2) * 10) / 10
    : 0
  lines.forEach((line, i) => {
    const ts = doc.createElementNS(SVG_NS, 'tspan')
    ts.setAttribute('x', xAttr)
    ts.setAttribute('dy', String(i === 0 ? firstDy : lh))
    ts.textContent = line
    el.appendChild(ts)
  })
}

export interface AppendSvgElementOpts {
  rx?: number
  x?: number
  y?: number
  width?: number
  height?: number
  x1?: number
  y1?: number
  x2?: number
  y2?: number
}

/** 在原生 SVG DOM 中新增直角矩形 / 圆角矩形 / 文本框 / 箭头 */
export function appendSvgDomElement(
  svgRoot: SVGSVGElement,
  kind: 'rect' | 'round-rect' | 'text' | 'arrow',
  opts?: AppendSvgElementOpts,
): string {
  const doc = svgRoot.ownerDocument
  const metrics = getSvgCanvasMetrics(svgRoot)
  const round1 = (v: number): number => Math.round(v * 10) / 10
  const hasCenter = opts?.x != null && Number.isFinite(opts.x) && opts?.y != null && Number.isFinite(opts.y)
  const cx = hasCenter ? round1(opts.x!) : Math.round(metrics.minX + metrics.width / 2)
  const cy = hasCenter ? round1(opts.y!) : Math.round(metrics.minY + metrics.height / 2)
  const uid = nextSequentialSvgUid(svgRoot)

  if (kind === 'rect' || kind === 'round-rect') {
    const rect = doc.createElementNS(SVG_NS, 'rect')
    const rxVal = opts?.rx != null ? Math.max(0, opts.rx) : (kind === 'round-rect' ? 8 : 0)
    let rx0: number
    let ry0: number
    let rw: number
    let rh: number
    if (
      opts?.x1 != null && Number.isFinite(opts.x1)
      && opts?.y1 != null && Number.isFinite(opts.y1)
      && opts?.x2 != null && Number.isFinite(opts.x2)
      && opts?.y2 != null && Number.isFinite(opts.y2)
    ) {
      rx0 = round1(Math.min(opts.x1, opts.x2))
      ry0 = round1(Math.min(opts.y1, opts.y2))
      rw = round1(Math.max(12, Math.abs(opts.x2 - opts.x1)))
      rh = round1(Math.max(12, Math.abs(opts.y2 - opts.y1)))
    } else if (
      (opts?.width != null && Number.isFinite(opts.width))
      || (opts?.height != null && Number.isFinite(opts.height))
    ) {
      rw = round1(Math.max(12, opts?.width ?? 160))
      rh = round1(Math.max(12, opts?.height ?? 64))
      rx0 = hasCenter ? round1(opts.x!) : round1(cx - rw / 2)
      ry0 = hasCenter ? round1(opts.y!) : round1(cy - rh / 2)
    } else {
      rw = 160
      rh = 64
      rx0 = round1(cx - rw / 2)
      ry0 = round1(cy - rh / 2)
    }
    rect.setAttribute('x', String(rx0))
    rect.setAttribute('y', String(ry0))
    rect.setAttribute('width', String(rw))
    rect.setAttribute('height', String(rh))
    rect.setAttribute('rx', String(rxVal))
    rect.setAttribute('fill', '#eff6ff')
    rect.setAttribute('stroke', '#2563eb')
    rect.setAttribute('stroke-width', '1.5')
    rect.setAttribute(SW_UID_ATTR, uid)
    svgRoot.appendChild(rect)
    return uid
  }
  if (kind === 'text') {
    const txt = doc.createElementNS(SVG_NS, 'text')
    const hasDragBox = opts?.width != null && Number.isFinite(opts.width) && opts.width > 0
    const tx = hasDragBox && hasCenter ? round1(opts.x! + opts.width! / 2) : cx
    const ty = hasDragBox && hasCenter && opts?.height != null && Number.isFinite(opts.height)
      ? round1(opts.y! + opts.height / 2)
      : cy
    txt.setAttribute('x', String(tx))
    txt.setAttribute('y', String(ty))
    txt.setAttribute('text-anchor', 'middle')
    txt.setAttribute('dominant-baseline', 'central')
    txt.setAttribute('font-size', '14')
    txt.setAttribute('fill', '#0f172a')
    txt.setAttribute('font-family', 'Microsoft YaHei, PingFang SC, sans-serif')
    txt.setAttribute(SW_UID_ATTR, uid)
    svgRoot.appendChild(txt)
    if (hasDragBox) {
      reflowSvgDomTextToWidth(svgRoot, txt as unknown as SVGTextElement, '双击编辑文字', opts.width!)
    } else {
      txt.textContent = '双击编辑文字'
    }
    return uid
  }
  // arrow：确保存在 sw-arrow marker
  let defs = svgRoot.querySelector('defs')
  if (defs == null) {
    defs = doc.createElementNS(SVG_NS, 'defs')
    svgRoot.insertBefore(defs, svgRoot.firstChild)
  }
  if (svgRoot.querySelector('#sw-arrow') == null) {
    const marker = doc.createElementNS(SVG_NS, 'marker')
    marker.setAttribute('id', 'sw-arrow')
    marker.setAttribute('viewBox', '0 0 10 10')
    marker.setAttribute('refX', '9')
    marker.setAttribute('refY', '5')
    marker.setAttribute('markerWidth', '7')
    marker.setAttribute('markerHeight', '7')
    marker.setAttribute('orient', 'auto-start-reverse')
    const p = doc.createElementNS(SVG_NS, 'path')
    p.setAttribute('d', 'M 0 1 L 10 5 L 0 9 z')
    p.setAttribute('fill', 'context-stroke')
    marker.appendChild(p)
    defs.appendChild(marker)
  }
  const line = doc.createElementNS(SVG_NS, 'line')
  const hasLineRange = opts?.x1 != null && Number.isFinite(opts.x1)
    && opts?.y1 != null && Number.isFinite(opts.y1)
    && opts?.x2 != null && Number.isFinite(opts.x2)
    && opts?.y2 != null && Number.isFinite(opts.y2)
  line.setAttribute('x1', String(hasLineRange ? round1(opts.x1!) : round1(cx - 80)))
  line.setAttribute('y1', String(hasLineRange ? round1(opts.y1!) : round1(cy)))
  line.setAttribute('x2', String(hasLineRange ? round1(opts.x2!) : round1(cx + 80)))
  line.setAttribute('y2', String(hasLineRange ? round1(opts.y2!) : round1(cy)))
  line.setAttribute('stroke', '#334155')
  line.setAttribute('stroke-width', '2')
  line.setAttribute('marker-end', 'url(#sw-arrow)')
  line.setAttribute(SW_UID_ATTR, uid)
  svgRoot.appendChild(line)
  return uid
}

/** 序列化选中 DOM 节点片段（用于 Ctrl+C 复制） */
export function serializeSvgNodeSnippets(svgRoot: SVGSVGElement, uids: readonly string[]): string[] {
  const ser = new XMLSerializer()
  const out: string[] = []
  for (const uid of uids) {
    const el = svgRoot.querySelector(`[${SW_UID_ATTR}="${uid}"]`)
    if (el == null) continue
    const clone = el.cloneNode(true) as Element
    clone.removeAttribute(SW_UID_ATTR)
    clone.removeAttribute(SW_EDITING_ATTR)
    clone.querySelectorAll('[' + SW_UID_ATTR + ']').forEach((n) => n.removeAttribute(SW_UID_ATTR))
    clone.querySelectorAll('[' + SW_EDITING_ATTR + ']').forEach((n) => n.removeAttribute(SW_EDITING_ATTR))
    out.push(ser.serializeToString(clone))
  }
  return out
}

/** 粘贴已复制的 SVG 节点片段并偏移 (+dx, +dy)，分配新 ID 与确定性顺序 data-sw-uid */
export function pasteSvgDomSnippets(
  svgRoot: SVGSVGElement,
  snippets: readonly string[],
  dx = 16,
  dy = 16,
): string[] {
  const doc = svgRoot.ownerDocument
  const parser = new DOMParser()
  const newUids: string[] = []
  const stamp = String(Date.now())
  snippets.forEach((snippet, idx) => {
    const wrapped = `<svg xmlns="${SVG_NS}">${snippet}</svg>`
    const parsed = parser.parseFromString(wrapped, 'image/svg+xml')
    const child = parsed.documentElement?.firstElementChild
    if (child == null) return
    const imported = doc.importNode(child, true) as unknown as SVGGraphicsElement
    const oldId = imported.getAttribute('id')
    if (oldId != null && oldId.trim() !== '') {
      imported.setAttribute('id', oldId + '-copy-' + stamp.slice(-4) + '-' + String(idx + 1))
    }
    const uid = nextSequentialSvgUid(svgRoot)
    imported.setAttribute(SW_UID_ATTR, uid)
    svgRoot.appendChild(imported)
    translateSvgDomNode(svgRoot, imported, dx, dy)
    newUids.push(uid)
  })
  return newUids
}

/** 对多个 DOM 图元执行对齐或等距分布 */
export function alignSvgDomNodes(
  svgRoot: SVGSVGElement,
  uids: readonly string[],
  op: SvgAlignOp,
): boolean {
  const items: Array<{ id: string; box: SvgBBox; el: SVGGraphicsElement }> = []
  for (const uid of uids) {
    const el = svgRoot.querySelector(`[${SW_UID_ATTR}="${uid}"]`) as SVGGraphicsElement | null
    if (el == null) continue
    const box = computeOverlayBoxInSvgCoords(svgRoot, el)
    if (box != null) items.push({ id: uid, box, el })
  }
  const deltas = computeSvgAlignDeltas(items.map(({ id, box }) => ({ id, box })), op)
  if (deltas.length === 0) return false
  const elMap = new Map(items.map((it) => [it.id, it.el]))
  for (const d of deltas) {
    const el = elMap.get(d.id)
    if (el != null) translateSvgDomNode(svgRoot, el, d.dx, d.dy)
  }
  return true
}

export const SVG_MIN_ZOOM = 0.15
export const SVG_MAX_ZOOM = 4

export interface PinchTransformInput {
  startDist: number
  curDist: number
  startMid: { x: number; y: number }
  curMid: { x: number; y: number }
  startZoom: number
  startPan: { x: number; y: number }
  minZoom?: number
  maxZoom?: number
}

export interface PinchTransformResult {
  zoom: number
  pan: { x: number; y: number }
}

/**
 * 纯函数：根据双指初始与当前距离/中点（相对舞台左上角），计算捏合缩放后的 zoom 与同步平移后的 pan。
 * 保证两指初始中点对应的画布内容点始终锚定在当前两指中点之下，缩放受上下限 clamp 时亦不漂移。
 */
export function computePinchTransform(input: PinchTransformInput): PinchTransformResult {
  const minZ = input.minZoom ?? SVG_MIN_ZOOM
  const maxZ = input.maxZoom ?? SVG_MAX_ZOOM
  const safeStartDist = Math.max(1, input.startDist)
  const safeCurDist = Math.max(1, input.curDist)
  const safeStartZoom = Math.max(minZ, input.startZoom)
  const rawZoom = safeStartZoom * (safeCurDist / safeStartDist)
  const clampedZoom = Math.max(minZ, Math.min(maxZ, rawZoom))
  const nextZoom = Math.round(clampedZoom * 1000) / 1000
  const scaleRatio = nextZoom / safeStartZoom
  const nextPanX = Math.round((input.curMid.x - (input.startMid.x - input.startPan.x) * scaleRatio) * 10) / 10
  const nextPanY = Math.round((input.curMid.y - (input.startMid.y - input.startPan.y) * scaleRatio) * 10) / 10
  return {
    zoom: nextZoom,
    pan: { x: nextPanX, y: nextPanY },
  }
}
