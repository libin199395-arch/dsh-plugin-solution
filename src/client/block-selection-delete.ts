/**
 * 单节点正文编辑 & 合稿全文预览编辑态「按真实选区直接删除」纯逻辑与 DOM 选区解析模块。
 *
 * 架构职责：
 *  - 零第三方运行时依赖，零 `node:*` 依赖，严格归属 `client` 层；
 *  - 纯函数部分（`sliceInlineMarkdownByVisibleOffsets`、`deleteSelectionRangeFromMarkdown`、
 *    `applyMultiNodeSelectionDeletes`）完全无 DOM 依赖，可由 `node --test` 直接单测；
 *  - DOM 解析部分（`resolveBlockEditorSelection`、`resolvePreviewSelectionTargets`）
 *    将浏览器 `Range` 映射为精确的 `BlockSelectionSpec`，自动排除工具栏与自动编号前缀。
 */
import {
  deleteBlockSlice,
  formatBlockWithStyle,
  parseEditableBlocks,
  replaceBlockSlice,
  stripOrphanPendingTipsWhenBodyEmpty,
  type EditableBlock,
  type EditableCaptionBlock,
  type EditableCodeBlock,
  type EditableHeadingBlock,
  type EditableParagraphBlock,
} from './blockparse.ts'

/* ================================ 1. 类型定义 ================================ */

export interface InlineSliceResult {
  beforeMd: string
  removedMd: string
  afterMd: string
  visibleLength: number
}

export interface BlockSelectionSpec {
  startIdx: number
  endIdx: number
  /** 首块内起始可见字符偏移；缺省或 <= 0 视为从首块开头选中 */
  startOffset?: number
  /** 末块内结束可见字符偏移；缺省或 >= 可见长度视为选至末块结尾 */
  endOffset?: number
  /** 显式整块选中标记（用于表格/图片/分页符等非纯文本块） */
  wholeStart?: boolean
  wholeEnd?: boolean
}

export interface BlockSelectionDeleteResult {
  next: string
  changed: boolean
  deletedBlocks: number
  caretBlockIdx: number | null
  caretTextOffset: number
}

export interface ResolvedBlockEditorSelection {
  spec: BlockSelectionSpec
  startBlock: EditableBlock
  endBlock: EditableBlock
  blockCount: number
  isMultiBlock: boolean
  /** 是否处于单一激活 contentEditable 内部选区（键盘由浏览器原生处理，胶囊按钮仍可执行） */
  isInsideSingleEditable: boolean
  /** 单块且为 paragraph/heading/caption 时保留 AI 润色 / 批注入口 */
  canPolishOrComment: boolean
  /** 是否允许执行选区删除（表格单格局部选区为 false，防误删整表） */
  canDelete: boolean
  selectedText: string
}

export interface PreviewSelectionTarget {
  nodeId: string
  spec: BlockSelectionSpec
  blockCount: number
  /** 是否处于单一挂载的 contentEditable 内部选区 */
  isInsideSingleEditable: boolean
}

export interface PreviewHeadingHit {
  nodeId: string
  wholeHeading: boolean
}

export interface PreviewSelectionWithNodes {
  targets: PreviewSelectionTarget[]
  headingHits: PreviewHeadingHit[]
  nonTextNodeIds: string[]
  /** 选区是否跨越多于一个节点（综合正文、章节大标题与非文本/图节点） */
  crossNode: boolean
}

export interface PreviewSelectionResolveOptions {
  /** 判断节点是否为可编辑文本节点（过滤非文本节点与封面） */
  isTextNode?: (nodeId: string) => boolean
  /** 读取目标节点当前草稿/源文的已解析块列表，用于精确判断块类型与可见偏移 */
  getNodeBlocks?: (nodeId: string) => readonly EditableBlock[] | null
}

export interface BlockEditorSelBarState {
  blockId: string
  idx: number
  text: string
  isMultiBlock: boolean
  blockCount: number
  canPolishOrComment: boolean
  canDelete: boolean
  spec: BlockSelectionSpec
}

export interface PreviewSelBarState {
  nodeId: string
  text: string
  deleteTargets: PreviewSelectionTarget[]
  headingHits?: PreviewHeadingHit[]
  nonTextNodeIds?: string[]
  crossNode?: boolean
  plannedDeleteModules?: number
  plannedDeleteNodes?: number
  plannedDeleteTotal?: number
  totalBlocks: number
  nodeCount: number
  canPolishOrComment: boolean
}

export interface MultiNodeDeleteInput {
  nodeId: string
  md: string
  spec: BlockSelectionSpec
}

export interface MultiNodeDeleteChange {
  nodeId: string
  beforeMd: string
  afterMd: string
  deletedBlocks: number
}

/* ================================ 2. 行内 Markdown 安全切片 ================================ */

type InlineAstNode =
  | { kind: 'text'; raw: string; visLen: number }
  | { kind: 'code'; open: string; close: string; content: string }
  | { kind: 'wrap'; open: string; close: string; children: InlineAstNode[] }

const PAIRED_HTML_TAGS = new Set(['u', 'b', 'strong', 'i', 'em', 's', 'del', 'strike'])

function findBalancedZhuClose(src: string, from: number, kind: 'bold' | 'color'): { idx: number; len: number } | null {
  const openRe = kind === 'bold'
    ? /^[〖【]粗[〗】]/
    : /^[〖【]色[:：]\s*[^〗】]+[〗】]/
  const closeRe = kind === 'bold'
    ? /^[〖【][\/／]粗[〗】]/
    : /^[〖【][\/／]色[〗】]/
  let depth = 1
  let i = from
  while (i < src.length) {
    if (src[i] === '`' && src[i + 1] !== '`') {
      const lineEnd = src.indexOf('\n', i + 1)
      const searchEnd = lineEnd === -1 ? src.length : lineEnd
      const close = src.indexOf('`', i + 1)
      if (close > i + 1 && close < searchEnd) {
        i = close + 1
        continue
      }
    }
    if (src[i] === '〖' || src[i] === '【') {
      const sub = src.slice(i)
      const cm = closeRe.exec(sub)
      if (cm != null) {
        depth -= 1
        if (depth === 0) return { idx: i, len: cm[0].length }
        i += cm[0].length
        continue
      }
      const om = openRe.exec(sub)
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

function findBalancedHtmlClose(src: string, from: number, tagName: string): { idx: number; len: number } | null {
  const openRe = new RegExp('^<' + tagName + '(?:\\s[^>]*)?>', 'i')
  const closeRe = new RegExp('^</' + tagName + '\\s*>', 'i')
  let depth = 1
  let i = from
  while (i < src.length) {
    if (src[i] === '`' && src[i + 1] !== '`') {
      const lineEnd = src.indexOf('\n', i + 1)
      const searchEnd = lineEnd === -1 ? src.length : lineEnd
      const close = src.indexOf('`', i + 1)
      if (close > i + 1 && close < searchEnd) {
        i = close + 1
        continue
      }
    }
    if (src[i] === '<') {
      const sub = src.slice(i)
      const cm = closeRe.exec(sub)
      if (cm != null) {
        depth -= 1
        if (depth === 0) return { idx: i, len: cm[0].length }
        i += cm[0].length
        continue
      }
      const om = openRe.exec(sub)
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

function findClosingDelimiter(src: string, from: number, delim: '**' | '__' | '~~' | '*'): number {
  let i = from
  while (i < src.length) {
    if (src[i] === '\\' && i + 1 < src.length) {
      i += 2
      continue
    }
    if (src[i] === '`' && src[i + 1] !== '`') {
      const lineEnd = src.indexOf('\n', i + 1)
      const searchEnd = lineEnd === -1 ? src.length : lineEnd
      const close = src.indexOf('`', i + 1)
      if (close > i + 1 && close < searchEnd) {
        i = close + 1
        continue
      }
    }
    if (delim === '*') {
      if (src.startsWith('**', i)) {
        const innerClose = findClosingDelimiter(src, i + 2, '**')
        if (innerClose > i + 2) {
          i = innerClose + 2
          continue
        }
      }
      if (src[i] === '*') return i
      i += 1
      continue
    }
    if (src.startsWith(delim, i)) return i
    i += 1
  }
  return -1
}

function parseInlineAst(src: string): InlineAstNode[] {
  const out: InlineAstNode[] = []
  let plainBuf = ''
  const flushPlain = (): void => {
    if (plainBuf !== '') {
      out.push({ kind: 'text', raw: plainBuf, visLen: plainBuf.length })
      plainBuf = ''
    }
  }

  let i = 0
  while (i < src.length) {
    // 1. 行内代码 `...`（不跨行，内容字面保留）
    if (src[i] === '`' && src[i + 1] !== '`') {
      const lineEnd = src.indexOf('\n', i + 1)
      const searchEnd = lineEnd === -1 ? src.length : lineEnd
      const close = src.indexOf('`', i + 1)
      if (close > i + 1 && close < searchEnd) {
        const codeContent = src.slice(i + 1, close)
        if (!codeContent.includes('\r')) {
          flushPlain()
          out.push({ kind: 'code', open: '`', close: '`', content: codeContent })
          i = close + 1
          continue
        }
      }
    }

    // 2. 反斜杠转义（原子 1 可见字符）
    if (src[i] === '\\' && i + 1 < src.length && '*_~\\<>'.includes(src[i + 1])) {
      flushPlain()
      out.push({ kind: 'text', raw: src.slice(i, i + 2), visLen: 1 })
      i += 2
      continue
    }

    // 3. CRLF 换行（原子 1 可见字符）
    if (src[i] === '\r' && src[i + 1] === '\n') {
      flushPlain()
      out.push({ kind: 'text', raw: '\r\n', visLen: 1 })
      i += 2
      continue
    }

    // 4. <br> / <br/> / <br />（原子 1 可见字符，切分不破坏标签）
    if (src[i] === '<') {
      const brMatch = /^<br\s*\/?>/i.exec(src.slice(i, i + 12))
      if (brMatch != null) {
        flushPlain()
        out.push({ kind: 'text', raw: brMatch[0], visLen: 1 })
        i += brMatch[0].length
        continue
      }
    }

    // 5. 〖粗〗…〖/粗〗 / 【粗】…【/粗】
    if (src[i] === '〖' || src[i] === '【') {
      const boldOpen = /^[〖【]粗[〗】]/.exec(src.slice(i, i + 4))
      if (boldOpen != null) {
        const close = findBalancedZhuClose(src, i + boldOpen[0].length, 'bold')
        if (close != null) {
          flushPlain()
          const inner = src.slice(i + boldOpen[0].length, close.idx)
          out.push({
            kind: 'wrap',
            open: boldOpen[0],
            close: src.slice(close.idx, close.idx + close.len),
            children: parseInlineAst(inner),
          })
          i = close.idx + close.len
          continue
        }
      }
      // 6. 〖色:#RRGGBB〗…〖/色〗 / 【色:#RRGGBB】…【/色】
      const colorOpen = /^[〖【]色[:：]\s*[^〗】]+[〗】]/.exec(src.slice(i))
      if (colorOpen != null) {
        const close = findBalancedZhuClose(src, i + colorOpen[0].length, 'color')
        if (close != null) {
          flushPlain()
          const inner = src.slice(i + colorOpen[0].length, close.idx)
          out.push({
            kind: 'wrap',
            open: colorOpen[0],
            close: src.slice(close.idx, close.idx + close.len),
            children: parseInlineAst(inner),
          })
          i = close.idx + close.len
          continue
        }
      }
    }

    // 7. <span ...>…</span> 及常见行内 HTML 标签（<u>/<b>/<strong>/<i>/<em>/<s>/<del>/<strike>）
    if (src[i] === '<') {
      const spanOpen = /^<span\b[^>]*>/i.exec(src.slice(i))
      if (spanOpen != null) {
        const close = findBalancedHtmlClose(src, i + spanOpen[0].length, 'span')
        if (close != null) {
          flushPlain()
          const inner = src.slice(i + spanOpen[0].length, close.idx)
          out.push({
            kind: 'wrap',
            open: spanOpen[0],
            close: src.slice(close.idx, close.idx + close.len),
            children: parseInlineAst(inner),
          })
          i = close.idx + close.len
          continue
        }
      }
      const tagOpen = /^<([a-zA-Z]+)(?:\s[^>]*)?>/.exec(src.slice(i))
      if (tagOpen != null && PAIRED_HTML_TAGS.has(tagOpen[1].toLowerCase())) {
        const tagName = tagOpen[1].toLowerCase()
        const close = findBalancedHtmlClose(src, i + tagOpen[0].length, tagName)
        if (close != null) {
          flushPlain()
          const inner = src.slice(i + tagOpen[0].length, close.idx)
          out.push({
            kind: 'wrap',
            open: tagOpen[0],
            close: src.slice(close.idx, close.idx + close.len),
            children: parseInlineAst(inner),
          })
          i = close.idx + close.len
          continue
        }
      }
    }

    // 8. **加粗** / __下划线__ / ~~删除线~~ / *斜体*（允许空对如 **** / ____ / ~~~~ 在切分后自然消除）
    if (src.startsWith('**', i)) {
      const close = findClosingDelimiter(src, i + 2, '**')
      if (close >= i + 2) {
        flushPlain()
        out.push({ kind: 'wrap', open: '**', close: '**', children: close > i + 2 ? parseInlineAst(src.slice(i + 2, close)) : [] })
        i = close + 2
        continue
      }
    }
    if (src.startsWith('__', i)) {
      const close = findClosingDelimiter(src, i + 2, '__')
      if (close >= i + 2) {
        flushPlain()
        out.push({ kind: 'wrap', open: '__', close: '__', children: close > i + 2 ? parseInlineAst(src.slice(i + 2, close)) : [] })
        i = close + 2
        continue
      }
    }
    if (src.startsWith('~~', i)) {
      const close = findClosingDelimiter(src, i + 2, '~~')
      if (close >= i + 2) {
        flushPlain()
        out.push({ kind: 'wrap', open: '~~', close: '~~', children: close > i + 2 ? parseInlineAst(src.slice(i + 2, close)) : [] })
        i = close + 2
        continue
      }
    }
    if (src[i] === '*' && src[i + 1] !== '*') {
      const close = findClosingDelimiter(src, i + 1, '*')
      if (close > i + 1) {
        flushPlain()
        out.push({ kind: 'wrap', open: '*', close: '*', children: parseInlineAst(src.slice(i + 1, close)) })
        i = close + 1
        continue
      }
    }

    plainBuf += src[i]
    i += 1
  }
  flushPlain()
  return out
}

function measureAstVisibleLength(nodes: readonly InlineAstNode[]): number {
  let len = 0
  for (const n of nodes) {
    if (n.kind === 'text') len += n.visLen
    else if (n.kind === 'code') len += n.content.length
    else len += measureAstVisibleLength(n.children)
  }
  return len
}

function extractAstVisiblePlainText(nodes: readonly InlineAstNode[]): string {
  let out = ''
  for (const n of nodes) {
    if (n.kind === 'text') {
      if (n.visLen === n.raw.length) out += n.raw
      else if (n.raw === '\r\n' || /^<br\s*\/?>$/i.test(n.raw)) out += '\n'
      else if (n.raw.startsWith('\\') && n.raw.length === 2) out += n.raw[1]
      else out += n.raw
    } else if (n.kind === 'code') {
      out += n.content
    } else {
      out += extractAstVisiblePlainText(n.children)
    }
  }
  return out
}

function sliceAstNodes(
  nodes: readonly InlineAstNode[],
  startPos: number,
  s: number,
  e: number,
): { before: string; removed: string; after: string; nextPos: number } {
  let before = ''
  let removed = ''
  let after = ''
  let pos = startPos

  for (const n of nodes) {
    if (n.kind === 'text') {
      const nodeStart = pos
      const nodeEnd = pos + n.visLen
      if (n.visLen === n.raw.length) {
        const bEnd = Math.max(nodeStart, Math.min(s, nodeEnd)) - nodeStart
        const rEnd = Math.max(nodeStart, Math.min(e, nodeEnd)) - nodeStart
        if (bEnd > 0) before += n.raw.slice(0, bEnd)
        if (rEnd > bEnd) removed += n.raw.slice(bEnd, rEnd)
        if (rEnd < n.raw.length) after += n.raw.slice(rEnd)
      } else {
        // 原子 1 可见字符（<br> / \r\n / 转义符），绝不半截切开
        if (nodeEnd <= s) before += n.raw
        else if (nodeStart >= e) after += n.raw
        else removed += n.raw
      }
      pos = nodeEnd
      continue
    }

    if (n.kind === 'code') {
      const nodeStart = pos
      const nodeEnd = pos + n.content.length
      const bEnd = Math.max(nodeStart, Math.min(s, nodeEnd)) - nodeStart
      const rEnd = Math.max(nodeStart, Math.min(e, nodeEnd)) - nodeStart
      const bPart = n.content.slice(0, bEnd)
      const rPart = n.content.slice(bEnd, rEnd)
      const aPart = n.content.slice(rEnd)
      if (bPart !== '') before += n.open + bPart + n.close
      if (rPart !== '') removed += n.open + rPart + n.close
      if (aPart !== '') after += n.open + aPart + n.close
      pos = nodeEnd
      continue
    }

    const sub = sliceAstNodes(n.children, pos, s, e)
    if (sub.before !== '') before += n.open + sub.before + n.close
    if (sub.removed !== '') removed += n.open + sub.removed + n.close
    if (sub.after !== '') after += n.open + sub.after + n.close
    pos = sub.nextPos
  }

  return { before, removed, after, nextPos: pos }
}

function stripEmptyInlinePairs(md: string): string {
  let cur = md
  let prev = ''
  while (prev !== cur) {
    prev = cur
    cur = cur
      .replace(/[〖【]粗[〗】][〖【][\/／]粗[〗】]/g, '')
      .replace(/[〖【]色[:：]\s*[^〗】]+[〗】][〖【][\/／]色[〗】]/g, '')
      .replace(/<(u|b|strong|i|em|s|del|strike)\b[^>]*><\/\1>/gi, '')
      .replace(/<span\b[^>]*><\/span>/gi, '')
      .replace(/\*\*\*\*/g, '')
      .replace(/____/g, '')
      .replace(/~~~~/g, '')
      .replace(/``/g, '')
  }
  return cur
}

/** 拼接前后两段安全切片时，消除接缝处紧邻的同类闭合+重开标记（如 〖/粗〗〖粗〗、</u><u>、****） */
function mergeAdjacentInlineAtSeam(beforeMd: string, afterMd: string): string {
  let left = beforeMd
  let right = afterMd
  const pairs: ReadonlyArray<[string, string]> = [
    ['〖/粗〗', '〖粗〗'],
    ['【/粗】', '【粗】'],
    ['</u>', '<u>'],
    ['</s>', '<s>'],
    ['</b>', '<b>'],
    ['</i>', '<i>'],
    ['</strong>', '<strong>'],
    ['</em>', '<em>'],
    ['</del>', '<del>'],
    ['**', '**'],
    ['__', '__'],
    ['~~', '~~'],
    ['`', '`'],
  ]
  let merged = true
  while (merged && left !== '' && right !== '') {
    merged = false
    for (const [closeTok, openTok] of pairs) {
      if (left.endsWith(closeTok) && right.startsWith(openTok)) {
        left = left.slice(0, left.length - closeTok.length)
        right = right.slice(openTok.length)
        merged = true
        break
      }
    }
    if (!merged && (left.endsWith('〖/色〗') || left.endsWith('【/色】'))) {
      const rightColor = /^([〖【]色[:：]\s*[^〗】]+[〗】])/.exec(right)
      if (rightColor != null) {
        const lastOpenIdx = left.lastIndexOf(rightColor[1])
        const lastCloseIdx = left.lastIndexOf(left.endsWith('〖/色〗') ? '〖/色〗' : '【/色】', left.length - 5)
        if (lastOpenIdx >= 0 && lastOpenIdx > lastCloseIdx) {
          left = left.slice(0, left.length - 4)
          right = right.slice(rightColor[1].length)
          merged = true
        }
      }
    }
  }
  return stripEmptyInlinePairs(left + right)
}

/**
 * 按可见字符偏移 `[startVis, endVis)` 安全切分行内 Markdown：
 *  - 正确识别 `〖粗〗`、`〖色:#...〗`、`**`、`*`、`<u>`、`~~`、`` `…` ``、`<br>`/`<br/>` 等标记；
 *  - 仅按用户看到的可见字符计数定位偏移（`<br>` 与换行按 1 个可见字符计，绝不半截切破标签）；
 *  - 切点处自动闭合前半段未关闭标记，并在后半段自动重开，同时杜绝空标签残留。
 */
export function sliceInlineMarkdownByVisibleOffsets(
  md: string,
  startVis: number,
  endVis: number,
): InlineSliceResult {
  const src = String(md ?? '')
  const ast = parseInlineAst(src)
  const visibleLength = measureAstVisibleLength(ast)
  const s = Math.max(0, Math.min(Number.isFinite(startVis) ? Math.floor(startVis) : 0, visibleLength))
  const e = Math.max(s, Math.min(Number.isFinite(endVis) ? Math.floor(endVis) : visibleLength, visibleLength))
  const sliced = sliceAstNodes(ast, 0, s, e)
  return {
    beforeMd: stripEmptyInlinePairs(sliced.before),
    removedMd: stripEmptyInlinePairs(sliced.removed),
    afterMd: stripEmptyInlinePairs(sliced.after),
    visibleLength,
  }
}

/* ================================ 3. 单节点选区删除纯函数 ================================ */

function detectEol(raw: string): string {
  return raw.includes('\r\n') ? '\r\n' : '\n'
}

function deleteSpanClean(raw: string, start: number, end: number): string {
  const before = raw.slice(0, start)
  const after = raw.slice(end)
  if (before.trim() === '' && after.trim() === '') return ''
  if (before.trim() === '') return after.replace(/^(?:\r?\n)+/, '')
  if (after.trim() === '') return before.replace(/(?:\r?\n)+$/, '')
  return deleteBlockSlice(raw, { start, end })
}

function serializeParagraph(b: EditableParagraphBlock, nextText: string): string {
  return formatBlockWithStyle(nextText, {
    font: b.font,
    size: b.size,
    align: b.align,
    firstLineIndent: b.firstLineIndent,
    lineSpacing: b.lineSpacing,
    color: b.color,
  })
}

function serializeHeading(b: EditableHeadingBlock, nextText: string): string {
  return '#'.repeat(b.level) + ' ' + formatBlockWithStyle(nextText.replace(/\r?\n/g, ' '), {
    font: b.font,
    size: b.size,
    align: b.align,
    lineSpacing: b.lineSpacing,
    color: b.color,
  })
}

function serializeCaption(b: EditableCaptionBlock, nextText: string): string {
  return '〖' + b.tag + '〗' + nextText.replace(/\r?\n/g, ' ') + '〖/' + b.tag + '〗'
}

function serializeCode(b: EditableCodeBlock, nextText: string, eol: string): string {
  const openLine = b.fence + (b.lang !== '' ? b.lang : '')
  return openLine + eol + nextText + eol + b.fence
}

function isInlineTextBlock(
  b: EditableBlock,
): b is EditableParagraphBlock | EditableHeadingBlock | EditableCaptionBlock {
  return b.kind === 'paragraph' || b.kind === 'heading' || b.kind === 'caption'
}

function serializeInlineTextBlock(
  b: EditableParagraphBlock | EditableHeadingBlock | EditableCaptionBlock,
  nextText: string,
): string {
  if (b.kind === 'paragraph') return serializeParagraph(b, nextText)
  if (b.kind === 'heading') return serializeHeading(b, nextText)
  return serializeCaption(b, nextText)
}

function visibleLenOfInlineMd(md: string): number {
  return measureAstVisibleLength(parseInlineAst(md))
}

function hasVisibleContent(md: string): boolean {
  const ast = parseInlineAst(md)
  return extractAstVisiblePlainText(ast).trim() !== ''
}

/**
 * 单节点 Markdown 选区删除纯函数：
 *  - 同块局部删除：安全切片并保留块级样式/标题 `#`/题注包装；删空后整块删除；表格未整块选中时防误删；
 *  - 跨多块删除：中间块全删，首/末文本块保留未被选中前后缀；首末均为段落且均保留残段时按 Word 习惯无缝合为单段。
 */
export function deleteSelectionRangeFromMarkdown(
  raw: string,
  blocks: readonly EditableBlock[],
  spec: BlockSelectionSpec,
): BlockSelectionDeleteResult {
  const noChange: BlockSelectionDeleteResult = {
    next: raw,
    changed: false,
    deletedBlocks: 0,
    caretBlockIdx: null,
    caretTextOffset: 0,
  }
  if (blocks.length === 0) return noChange

  let startIdx = Math.floor(spec.startIdx)
  let endIdx = Math.floor(spec.endIdx)
  let startOffset = spec.startOffset
  let endOffset = spec.endOffset
  let wholeStart = spec.wholeStart === true
  let wholeEnd = spec.wholeEnd === true

  if (!Number.isFinite(startIdx) || !Number.isFinite(endIdx)) return noChange
  if (startIdx > endIdx) {
    const tmpIdx = startIdx; startIdx = endIdx; endIdx = tmpIdx
    const tmpOff = startOffset; startOffset = endOffset; endOffset = tmpOff
    const tmpWhole = wholeStart; wholeStart = wholeEnd; wholeEnd = tmpWhole
  }
  if (endIdx < 0 || startIdx >= blocks.length) return noChange
  startIdx = Math.max(0, startIdx)
  endIdx = Math.min(blocks.length - 1, endIdx)

  const eol = detectEol(raw)

  // 一、同块选区删除
  if (startIdx === endIdx) {
    const b = blocks[startIdx]
    if (isInlineTextBlock(b)) {
      const visLen = visibleLenOfInlineMd(b.text)
      const sOff = wholeStart || startOffset == null || startOffset <= 0
        ? 0
        : Math.min(Math.floor(startOffset), visLen)
      const eOff = wholeEnd || endOffset == null || endOffset >= visLen
        ? visLen
        : Math.max(0, Math.floor(endOffset))
      if (eOff <= sOff) {
        if (visLen === 0 && wholeStart && wholeEnd) {
          const next = deleteSpanClean(raw, b.start, b.end)
          return { next, changed: next !== raw, deletedBlocks: 1, caretBlockIdx: null, caretTextOffset: 0 }
        }
        return noChange
      }
      const sliced = sliceInlineMarkdownByVisibleOffsets(b.text, sOff, eOff)
      const merged = mergeAdjacentInlineAtSeam(sliced.beforeMd, sliced.afterMd)
      if (!hasVisibleContent(merged)) {
        const next = deleteSpanClean(raw, b.start, b.end)
        return { next, changed: next !== raw, deletedBlocks: 1, caretBlockIdx: null, caretTextOffset: 0 }
      }
      const nextBlockMd = serializeInlineTextBlock(b, merged)
      const next = replaceBlockSlice(raw, b, nextBlockMd)
      return {
        next,
        changed: next !== raw,
        deletedBlocks: 0,
        caretBlockIdx: startIdx,
        caretTextOffset: sOff,
      }
    }

    if (b.kind === 'table') {
      // 表格防误删保护：仅当整表被选中时删除整表
      if (wholeStart && wholeEnd) {
        const next = deleteSpanClean(raw, b.start, b.end)
        return { next, changed: next !== raw, deletedBlocks: 1, caretBlockIdx: null, caretTextOffset: 0 }
      }
      return noChange
    }

    if (b.kind === 'code' || b.kind === 'pendingTip') {
      if (wholeStart && wholeEnd) {
        const next = deleteSpanClean(raw, b.start, b.end)
        return { next, changed: next !== raw, deletedBlocks: 1, caretBlockIdx: null, caretTextOffset: 0 }
      }
      const len = b.text.length
      const sOff = startOffset == null || startOffset <= 0 ? 0 : Math.min(Math.floor(startOffset), len)
      const eOff = endOffset == null || endOffset >= len ? len : Math.max(0, Math.floor(endOffset))
      if (eOff <= sOff) return noChange
      if (sOff === 0 && eOff >= len) {
        const next = deleteSpanClean(raw, b.start, b.end)
        return { next, changed: next !== raw, deletedBlocks: 1, caretBlockIdx: null, caretTextOffset: 0 }
      }
      const nextText = b.text.slice(0, sOff) + b.text.slice(eOff)
      if (nextText.trim() === '') {
        const next = deleteSpanClean(raw, b.start, b.end)
        return { next, changed: next !== raw, deletedBlocks: 1, caretBlockIdx: null, caretTextOffset: 0 }
      }
      const nextBlockMd = b.kind === 'code' ? serializeCode(b, nextText, eol) : nextText
      const next = replaceBlockSlice(raw, b, nextBlockMd)
      return {
        next,
        changed: next !== raw,
        deletedBlocks: 0,
        caretBlockIdx: startIdx,
        caretTextOffset: sOff,
      }
    }

    // image / pagebreak / orientation
    if ((wholeStart && wholeEnd) || (startOffset == null && endOffset == null)) {
      const next = deleteSpanClean(raw, b.start, b.end)
      return { next, changed: next !== raw, deletedBlocks: 1, caretBlockIdx: null, caretTextOffset: 0 }
    }
    return noChange
  }

  // 二、跨多块选区删除（startIdx < endIdx）
  const first = blocks[startIdx]
  const last = blocks[endIdx]
  const totalSpanBlocks = endIdx - startIdx + 1

  let firstPrefixMd = ''
  let keepFirst = false
  let firstPrefixVisLen = 0
  if (isInlineTextBlock(first) && !wholeStart && startOffset != null && startOffset > 0) {
    const firstVisLen = visibleLenOfInlineMd(first.text)
    const clampedStart = Math.min(Math.floor(startOffset), firstVisLen)
    if (clampedStart > 0) {
      const slicedFirst = sliceInlineMarkdownByVisibleOffsets(first.text, clampedStart, firstVisLen)
      firstPrefixMd = slicedFirst.beforeMd
      firstPrefixVisLen = visibleLenOfInlineMd(firstPrefixMd)
      if (firstPrefixVisLen > 0) keepFirst = true
    }
  }

  let lastSuffixMd = ''
  let keepLast = false
  if (isInlineTextBlock(last) && !wholeEnd && endOffset != null) {
    const lastVisLen = visibleLenOfInlineMd(last.text)
    const clampedEnd = Math.max(0, Math.floor(endOffset))
    if (clampedEnd < lastVisLen) {
      const slicedLast = sliceInlineMarkdownByVisibleOffsets(last.text, 0, clampedEnd)
      lastSuffixMd = slicedLast.afterMd
      if (visibleLenOfInlineMd(lastSuffixMd) > 0) keepLast = true
    }
  }

  // Word 式无缝回合并：首块与末块均为 paragraph 且同时保留了前后残段
  if (
    keepFirst
    && keepLast
    && first.kind === 'paragraph'
    && last.kind === 'paragraph'
  ) {
    const mergedText = mergeAdjacentInlineAtSeam(firstPrefixMd, lastSuffixMd)
    if (hasVisibleContent(mergedText)) {
      const mergedMd = serializeParagraph(first, mergedText)
      const next = replaceBlockSlice(raw, { start: first.start, end: last.end }, mergedMd)
      return {
        next,
        changed: next !== raw,
        deletedBlocks: totalSpanBlocks - 1,
        caretBlockIdx: startIdx,
        caretTextOffset: firstPrefixVisLen,
      }
    }
  }

  const keptParts: string[] = []
  let keptFirstEffective = false
  if (keepFirst && isInlineTextBlock(first) && hasVisibleContent(firstPrefixMd)) {
    keptParts.push(serializeInlineTextBlock(first, firstPrefixMd))
    keptFirstEffective = true
  }
  if (keepLast && isInlineTextBlock(last) && hasVisibleContent(lastSuffixMd)) {
    keptParts.push(serializeInlineTextBlock(last, lastSuffixMd))
  }

  if (keptParts.length === 0) {
    const next = deleteSpanClean(raw, first.start, last.end)
    return {
      next,
      changed: next !== raw,
      deletedBlocks: totalSpanBlocks,
      caretBlockIdx: null,
      caretTextOffset: 0,
    }
  }

  const replacement = keptParts.join(eol + eol)
  const next = replaceBlockSlice(raw, { start: first.start, end: last.end }, replacement)
  return {
    next,
    changed: next !== raw,
    deletedBlocks: totalSpanBlocks - keptParts.length,
    caretBlockIdx: startIdx,
    caretTextOffset: keptFirstEffective ? firstPrefixVisLen : 0,
  }
}

/** 批量执行多章节节点的选区删除（纯函数，供全文预览与单元测试复用） */
export function applyMultiNodeSelectionDeletes(
  inputs: ReadonlyArray<MultiNodeDeleteInput>,
  opts?: { stripOrphanPendingTips?: boolean },
): MultiNodeDeleteChange[] {
  const stripOrphan = opts?.stripOrphanPendingTips === true
  const out: MultiNodeDeleteChange[] = []
  for (const item of inputs) {
    const blocks = parseEditableBlocks(item.md)
    const res = deleteSelectionRangeFromMarkdown(item.md, blocks, item.spec)
    if (res.changed) {
      const finalMd = stripOrphan ? stripOrphanPendingTipsWhenBodyEmpty(res.next) : res.next
      if (finalMd !== item.md) {
        out.push({
          nodeId: item.nodeId,
          beforeMd: item.md,
          afterMd: finalMd,
          deletedBlocks: res.deletedBlocks,
        })
      }
    }
  }
  return out
}

/* ================================ 4. DOM 选区偏移与范围解析 ================================ */

const IGNORED_OFFSET_SELECTOR = [
  '[data-be-prefix="true"]',
  '.sw-flt-bar',
  '.sw-be-acts',
  '.sw-be-insmenu',
  '.sw-be-polishing',
  '.sw-be-ctx',
  '.sw-be-tip-badge',
  '.sw-ap-h-num',
  '.sw-ap-unconf',
  '.sw-ap-cmt-chip',
  '.sw-ap-node-bar',
  '.sw-ap-svgedit-btn',
  '.sw-ap-svghit',
].join(',')

const EXCLUDED_UI_SELECTOR = [
  '.sw-flt-bar',
  '.sw-be-ctx',
  '.sw-ap-polish',
  '.sw-sel-ribbon',
  '.sw-be-dock',
  '.sw-be-acts',
  '.sw-be-insmenu',
  '.sw-ap-ctx',
  '.sw-ap-node-bar',
  '.sw-ap-findbar',
].join(',')

function nodeToElement(node: Node | null): Element | null {
  if (node == null) return null
  return node.nodeType === 1 ? (node as Element) : node.parentElement
}

function isIgnoredOffsetElement(el: Element): boolean {
  return typeof el.matches === 'function' && el.matches(IGNORED_OFFSET_SELECTOR)
}

function isTrailingSentinelBr(brEl: Element, containerEl: Element): boolean {
  // contentEditable 末尾浏览器自动补的哨兵 <br>：后面再无可见文本/元素
  let cur: Node | null = brEl
  while (cur != null && cur !== containerEl) {
    let sib = cur.nextSibling
    while (sib != null) {
      if (sib.nodeType === 3 && (sib.textContent ?? '') !== '') return false
      if (sib.nodeType === 1) {
        const sEl = sib as Element
        if (!isIgnoredOffsetElement(sEl)) {
          if (sEl.tagName === 'BR' || (sEl.textContent ?? '') !== '') return false
        }
      }
      sib = sib.nextSibling
    }
    cur = cur.parentNode
  }
  return containerEl.getAttribute('contenteditable') === 'true'
    || containerEl.closest('[contenteditable="true"]') != null
}

/** 计算容器元素内排除前缀与工具栏后的可见文本与长度（`<br>` 记 1 字符，与切片口径对齐） */
export function measureVisibleTextInElement(containerEl: Element): { text: string; length: number } {
  let text = ''
  const walk = (cur: Node): void => {
    if (cur.nodeType === 1) {
      const el = cur as Element
      if (el !== containerEl && isIgnoredOffsetElement(el)) return
      if (el.tagName === 'BR') {
        if (!isTrailingSentinelBr(el, containerEl)) text += '\n'
        return
      }
      const children = cur.childNodes
      for (let i = 0; i < children.length; i += 1) walk(children[i])
      return
    }
    if (cur.nodeType === 3) {
      text += cur.textContent ?? ''
    }
  }
  walk(containerEl)
  return { text, length: text.length }
}

/** 计算 DOM 选区端点 `(boundaryNode, boundaryOffset)` 在 `containerEl` 内的可见字符偏移 */
export function measureVisibleOffsetInElement(
  containerEl: Element,
  boundaryNode: Node,
  boundaryOffset: number,
): number {
  if (containerEl !== boundaryNode && !containerEl.contains(boundaryNode)) {
    if (typeof document !== 'undefined' && typeof document.createRange === 'function') {
      try {
        const probe = document.createRange()
        probe.selectNodeContents(containerEl)
        const cmpStart = probe.comparePoint(boundaryNode, boundaryOffset)
        if (cmpStart <= 0) return 0
        return measureVisibleTextInElement(containerEl).length
      } catch {
        // fallback to compareDocumentPosition
      }
    }
    const pos = containerEl.compareDocumentPosition(boundaryNode)
    if ((pos & 2) !== 0) return 0
    return measureVisibleTextInElement(containerEl).length
  }

  let count = 0
  let found = false
  const walk = (cur: Node): void => {
    if (found) return
    if (cur.nodeType === 1) {
      const el = cur as Element
      if (el !== containerEl && isIgnoredOffsetElement(el)) {
        if (cur === boundaryNode || cur.contains(boundaryNode)) {
          found = true
        }
        return
      }
      if (el.tagName === 'BR') {
        if (cur === boundaryNode) {
          if (boundaryOffset > 0 && !isTrailingSentinelBr(el, containerEl)) count += 1
          found = true
          return
        }
        if (!isTrailingSentinelBr(el, containerEl)) count += 1
        return
      }
      const children = cur.childNodes
      if (cur === boundaryNode) {
        const lim = Math.max(0, Math.min(boundaryOffset, children.length))
        for (let i = 0; i < lim; i += 1) {
          walk(children[i])
          if (found) return
        }
        found = true
        return
      }
      for (let i = 0; i < children.length; i += 1) {
        walk(children[i])
        if (found) return
      }
      return
    }
    if (cur.nodeType === 3) {
      const txt = cur.textContent ?? ''
      if (cur === boundaryNode) {
        count += Math.max(0, Math.min(boundaryOffset, txt.length))
        found = true
        return
      }
      count += txt.length
    }
  }
  walk(containerEl)
  return count
}

function closestContentEditable(node: Node | null, stopAt: Element): HTMLElement | null {
  let cur: Element | null = nodeToElement(node)
  while (cur != null) {
    if (cur.getAttribute('contenteditable') === 'true') return cur as HTMLElement
    if (cur === stopAt) break
    cur = cur.parentElement
  }
  return null
}

function rangeIntersectsElement(range: Range, el: Element): boolean {
  try {
    if (typeof range.intersectsNode === 'function') {
      return range.intersectsNode(el)
    }
  } catch { /* fallback */ }
  if (typeof document === 'undefined' || typeof document.createRange !== 'function') return false
  try {
    const elRange = document.createRange()
    elRange.selectNode(el)
    const startBeforeEnd = range.compareBoundaryPoints(Range.START_TO_END, elRange) > 0
    const endAfterStart = range.compareBoundaryPoints(Range.END_TO_START, elRange) < 0
    return startBeforeEnd && endAfterStart
  } catch {
    return false
  }
}

/** 校正标题/题注因剥离显式编号或附带（续）导致的 DOM 可见文本与源 Markdown 偏移差 */
function alignOffsetsToBlockText(
  block: EditableParagraphBlock | EditableHeadingBlock | EditableCaptionBlock,
  domText: string,
  rawStartOff: number,
  rawEndOff: number,
  isAtStartBoundary: boolean,
  isAtEndBoundary: boolean,
): { startOffset: number; endOffset: number; visLen: number } {
  const ast = parseInlineAst(block.text)
  const blockPlain = extractAstVisiblePlainText(ast)
  const visLen = blockPlain.length
  const domLen = domText.length

  // 若整段 DOM 都被选中，直接映射为全量 [0, visLen]
  if (isAtStartBoundary && isAtEndBoundary) {
    return { startOffset: 0, endOffset: visLen, visLen }
  }

  let sOff = Math.max(0, Math.min(rawStartOff, domLen))
  let eOff = Math.max(sOff, Math.min(rawEndOff, domLen))

  if (block.kind === 'heading' && domLen > 0 && domLen < visLen && blockPlain.endsWith(domText)) {
    const leadDelta = visLen - domLen
    sOff = isAtStartBoundary ? 0 : Math.min(visLen, sOff + leadDelta)
    eOff = isAtEndBoundary ? visLen : Math.min(visLen, eOff + leadDelta)
    return { startOffset: sOff, endOffset: eOff, visLen }
  }

  return {
    startOffset: Math.min(sOff, visLen),
    endOffset: Math.min(eOff, visLen),
    visLen,
  }
}

/** 判断表格元素是否处于「整表被选中」状态（而非单个/局部单元格内划选） */
function isWholeTableSelected(tableHostEl: Element, range: Range): boolean {
  const tableEl = tableHostEl.tagName === 'TABLE'
    ? tableHostEl
    : tableHostEl.querySelector('table')
  if (tableEl == null) return false

  const startEl = nodeToElement(range.startContainer)
  const endEl = nodeToElement(range.endContainer)
  const startCell = startEl?.closest('td, th') ?? null
  const endCell = endEl?.closest('td, th') ?? null

  // 起点与终点都在同一个单元格内 -> 绝对不是整表选中
  if (startCell != null && endCell != null && startCell === endCell) {
    return false
  }

  // 检查是否覆盖全部单元格：起点在首格起点或表格之前，且终点在末格末尾或表格之后
  const cells = tableEl.querySelectorAll('th, td')
  if (cells.length === 0) return true

  const firstCell = cells[0]
  const lastCell = cells[cells.length - 1]
  const startsBeforeOrAtFirst =
    !tableEl.contains(range.startContainer)
    || (
      (startCell === firstCell || range.startContainer === tableEl)
      && measureVisibleOffsetInElement(firstCell, range.startContainer, range.startOffset) <= 0
    )
  const lastCellLen = measureVisibleTextInElement(lastCell).length
  const endsAfterOrAtLast =
    !tableEl.contains(range.endContainer)
    || (
      (endCell === lastCell || range.endContainer === tableEl)
      && measureVisibleOffsetInElement(lastCell, range.endContainer, range.endOffset) >= lastCellLen
    )

  return startsBeforeOrAtFirst && endsAfterOrAtLast
}

function getBlockContentElement(itemEl: Element, block: EditableBlock): Element {
  if (block.kind === 'paragraph' || block.kind === 'heading' || block.kind === 'caption') {
    const rich = itemEl.querySelector('.sw-be-rich')
    if (rich != null) return rich
    if (block.kind === 'heading') return itemEl.querySelector('.sw-md-h') ?? itemEl
    if (block.kind === 'caption') return itemEl.querySelector('.sw-md-cap') ?? itemEl
    return itemEl.querySelector('.sw-md-p') ?? itemEl
  }
  if (block.kind === 'code') return itemEl.querySelector('.sw-md-code') ?? itemEl
  if (block.kind === 'pendingTip') return itemEl.querySelector('.sw-be-tip-txt') ?? itemEl
  if (block.kind === 'table') return itemEl.querySelector('table') ?? itemEl
  return itemEl
}

function isBoundaryZeroAtStart(el: Element, range: Range): boolean {
  if (!el.contains(range.endContainer) && range.endContainer !== el) return false
  if (range.endContainer === el && range.endOffset === 0) return true
  return measureVisibleOffsetInElement(el, range.endContainer, range.endOffset) === 0
}

function isBoundaryAtFullEnd(el: Element, range: Range): boolean {
  if (!el.contains(range.startContainer) && range.startContainer !== el) return false
  const total = measureVisibleTextInElement(el).length
  if (total === 0) return false
  return measureVisibleOffsetInElement(el, range.startContainer, range.startOffset) >= total
}

/**
 * 单节点编辑器（`RenderedBlockEditor`）DOM Range → 选区规格解析器：
 *  - 自动定位与 `range` 相交的首块与末块，排除工具栏/锁定标签/自动编号前缀；
 *  - 自动裁掉三击段落时浏览器附带落到下一块 0 偏移的虚假尾部相交块；
 *  - 识别单一激活 `contentEditable` 内部选区与表格单格防误删保护。
 */
export function resolveBlockEditorSelection(
  rootEl: HTMLElement,
  blocks: readonly EditableBlock[],
  range: Range,
): ResolvedBlockEditorSelection | null {
  if (range.collapsed || blocks.length === 0) return null

  const startEl = nodeToElement(range.startContainer)
  const endEl = nodeToElement(range.endContainer)
  if (startEl != null && endEl != null) {
    if (startEl.closest(EXCLUDED_UI_SELECTOR) != null && endEl.closest(EXCLUDED_UI_SELECTOR) != null) {
      return null
    }
  }

  const idxById = new Map<string, number>()
  for (let i = 0; i < blocks.length; i += 1) idxById.set(blocks[i].id, i)

  const itemEls = Array.from(rootEl.querySelectorAll<HTMLElement>('[data-be-block-id]'))
  const hits: Array<{ idx: number; block: EditableBlock; itemEl: HTMLElement; contentEl: Element }> = []
  for (const el of itemEls) {
    const id = el.getAttribute('data-be-block-id') ?? ''
    const idx = idxById.get(id)
    if (idx == null) continue
    if (!rangeIntersectsElement(range, el)) continue
    const block = blocks[idx]
    hits.push({ idx, block, itemEl: el, contentEl: getBlockContentElement(el, block) })
  }
  if (hits.length === 0) return null

  hits.sort((a, b) => a.idx - b.idx)

  // 裁掉浏览器三击/拖选尾部落在下一块开头 0 偏移的虚假命中
  while (hits.length > 1) {
    const tail = hits[hits.length - 1]
    if (isInlineTextBlock(tail.block) && isBoundaryZeroAtStart(tail.contentEl, range)) {
      hits.pop()
      continue
    }
    if (!isInlineTextBlock(tail.block) && range.endContainer === tail.itemEl && range.endOffset === 0) {
      hits.pop()
      continue
    }
    break
  }
  // 裁掉起点落在上一块末尾满偏移的虚假命中
  while (hits.length > 1) {
    const head = hits[0]
    if (isInlineTextBlock(head.block) && isBoundaryAtFullEnd(head.contentEl, range)) {
      hits.shift()
      continue
    }
    break
  }

  const first = hits[0]
  const last = hits[hits.length - 1]
  const isMultiBlock = first.idx < last.idx
  const blockCount = last.idx - first.idx + 1
  const selectedText = range.toString().trim()

  const startCe = closestContentEditable(range.startContainer, rootEl)
  const endCe = closestContentEditable(range.endContainer, rootEl)
  const isInsideSingleEditable = !isMultiBlock && startCe != null && startCe === endCe

  // 构造 BlockSelectionSpec
  let startOffset: number | undefined
  let endOffset: number | undefined
  let wholeStart = false
  let wholeEnd = false

  if (!isMultiBlock) {
    const b = first.block
    if (isInlineTextBlock(b)) {
      const measured = measureVisibleTextInElement(first.contentEl)
      const rawS = first.contentEl.contains(range.startContainer) || first.contentEl === range.startContainer
        ? measureVisibleOffsetInElement(first.contentEl, range.startContainer, range.startOffset)
        : 0
      const rawE = first.contentEl.contains(range.endContainer) || first.contentEl === range.endContainer
        ? measureVisibleOffsetInElement(first.contentEl, range.endContainer, range.endOffset)
        : measured.length
      if (rawE <= rawS) return null
      const aligned = alignOffsetsToBlockText(b, measured.text, rawS, rawE, rawS <= 0, rawE >= measured.length)
      startOffset = aligned.startOffset
      endOffset = aligned.endOffset
      wholeStart = aligned.startOffset <= 0
      wholeEnd = aligned.endOffset >= aligned.visLen
    } else if (b.kind === 'table') {
      const whole = isWholeTableSelected(first.itemEl, range)
      wholeStart = whole
      wholeEnd = whole
    } else if (b.kind === 'code' || b.kind === 'pendingTip') {
      const measured = measureVisibleTextInElement(first.contentEl)
      const rawS = measureVisibleOffsetInElement(first.contentEl, range.startContainer, range.startOffset)
      const rawE = measureVisibleOffsetInElement(first.contentEl, range.endContainer, range.endOffset)
      if (rawE <= rawS) return null
      startOffset = rawS
      endOffset = rawE
      wholeStart = rawS <= 0
      wholeEnd = rawE >= measured.length
    } else {
      wholeStart = true
      wholeEnd = true
    }
  } else {
    if (isInlineTextBlock(first.block)) {
      const measured = measureVisibleTextInElement(first.contentEl)
      const rawS = first.contentEl.contains(range.startContainer) || first.contentEl === range.startContainer
        ? measureVisibleOffsetInElement(first.contentEl, range.startContainer, range.startOffset)
        : 0
      const aligned = alignOffsetsToBlockText(first.block, measured.text, rawS, measured.length, rawS <= 0, true)
      startOffset = aligned.startOffset
      wholeStart = aligned.startOffset <= 0
    } else {
      wholeStart = true
    }

    if (isInlineTextBlock(last.block)) {
      const measured = measureVisibleTextInElement(last.contentEl)
      const rawE = last.contentEl.contains(range.endContainer) || last.contentEl === range.endContainer
        ? measureVisibleOffsetInElement(last.contentEl, range.endContainer, range.endOffset)
        : measured.length
      const aligned = alignOffsetsToBlockText(last.block, measured.text, 0, rawE, true, rawE >= measured.length)
      endOffset = aligned.endOffset
      wholeEnd = aligned.endOffset >= aligned.visLen
    } else {
      wholeEnd = true
    }
  }

  const canPolishOrComment = !isMultiBlock && isInlineTextBlock(first.block) && selectedText !== ''
  const canDelete = isMultiBlock || first.block.kind !== 'table' || (wholeStart && wholeEnd)

  return {
    spec: {
      startIdx: first.idx,
      endIdx: last.idx,
      ...(startOffset != null ? { startOffset } : {}),
      ...(endOffset != null ? { endOffset } : {}),
      ...(wholeStart ? { wholeStart: true } : {}),
      ...(wholeEnd ? { wholeEnd: true } : {}),
    },
    startBlock: first.block,
    endBlock: last.block,
    blockCount,
    isMultiBlock,
    isInsideSingleEditable,
    canPolishOrComment,
    canDelete,
    selectedText,
  }
}

/* ================================ 5. 全文预览 DOM Range 解析 ================================ */

interface PreviewCandidateUnit {
  nodeId: string
  blockIdx: number
  kindHint: 'text' | 'heading' | 'caption' | 'table' | 'image' | 'nodeHeading' | 'other'
  /** 用于相交测试的元素（如表格体 <table>、图片 <img> 或段落 <div>） */
  hitEl: Element
  /** 用于测量可见字符偏移的元素 */
  contentEl: Element
  /** 分页续段在原段落中的起始可见偏移（data-para-offset） */
  paraOffset: number
  /** 是否来自当前挂载的内联编辑块 */
  isInlineEditor: boolean
}

function inferPreviewKindHint(el: Element, block?: EditableBlock | null): PreviewCandidateUnit['kindHint'] {
  if (block != null) {
    if (block.kind === 'heading') return 'heading'
    if (block.kind === 'caption') return 'caption'
    if (block.kind === 'paragraph') return 'text'
    if (block.kind === 'table') return 'table'
    if (block.kind === 'image') return 'image'
    return 'other'
  }
  if (el.getAttribute('data-node-heading') === '1') return 'nodeHeading'
  if (el.classList.contains('sw-ap-h')) return 'heading'
  if (el.classList.contains('sw-ap-cap')) return 'caption'
  if (el.classList.contains('sw-ap-p')) return 'text'
  if (el.classList.contains('sw-ap-tblbox') || el.tagName === 'TABLE') return 'table'
  if (el.classList.contains('sw-ap-fig') || el.tagName === 'IMG') return 'image'
  return 'other'
}

function collectPreviewCandidateUnits(
  canvasEl: HTMLElement,
  opts?: PreviewSelectionResolveOptions,
  includeNodeStructure = false,
): PreviewCandidateUnit[] {
  const units: PreviewCandidateUnit[] = []
  const blocksCache = new Map<string, readonly EditableBlock[] | null>()
  const readBlocks = (nid: string): readonly EditableBlock[] | null => {
    if (blocksCache.has(nid)) return blocksCache.get(nid) ?? null
    const list = opts?.getNodeBlocks?.(nid) ?? null
    blocksCache.set(nid, list)
    return list
  }

  const walk = (el: Element): void => {
    // 跳过封面、目录/图目录/表目录、页眉页脚、修订对比区、页间缝隙与弹层
    if (
      el.classList.contains('sw-ap-cover')
      || el.classList.contains('sw-ap-toc')
      || el.classList.contains('sw-ap-hdr')
      || el.classList.contains('sw-ap-ftr')
      || el.classList.contains('sw-ap-diff')
      || el.classList.contains('sw-ap-pagegap')
      || el.classList.contains('sw-ap-emptysec')
      || el.classList.contains('sw-ap-ctx')
      || el.classList.contains('sw-ap-polish')
      || el.classList.contains('sw-sel-ribbon')
    ) {
      return
    }

    // 1. 内联单块编辑器（[data-inline-node-id][data-inline-block-idx]）
    const inlineNid = el.getAttribute('data-inline-node-id')
    if (inlineNid != null && inlineNid !== '' && inlineNid !== '__cover__') {
      if (opts?.isTextNode != null && !opts.isTextNode(inlineNid)) return
      const inlineIdxAttr = el.getAttribute('data-inline-block-idx')
      const nodeBlocks = readBlocks(inlineNid)
      if (inlineIdxAttr != null) {
        const bIdx = Number(inlineIdxAttr)
        if (Number.isInteger(bIdx) && bIdx >= 0) {
          const blk = nodeBlocks?.[bIdx] ?? null
          const itemEl = el.querySelector('[data-be-block-id]') ?? el
          const contentEl = blk != null ? getBlockContentElement(itemEl, blk) : (itemEl.querySelector('.sw-be-rich') ?? itemEl)
          units.push({
            nodeId: inlineNid,
            blockIdx: bIdx,
            kindHint: inferPreviewKindHint(itemEl, blk),
            hitEl: itemEl,
            contentEl,
            paraOffset: 0,
            isInlineEditor: true,
          })
        }
        return
      }
      // 整节内联编辑器（renderInlineNodeEditor）
      const beItems = el.querySelectorAll('[data-be-block-id]')
      const idxById = new Map<string, number>()
      if (nodeBlocks != null) {
        for (let i = 0; i < nodeBlocks.length; i += 1) idxById.set(nodeBlocks[i].id, i)
      }
      for (let i = 0; i < beItems.length; i += 1) {
        const itemEl = beItems[i]
        const id = itemEl.getAttribute('data-be-block-id') ?? ''
        const bIdx = idxById.get(id) ?? i
        const blk = nodeBlocks?.[bIdx] ?? null
        const contentEl = blk != null ? getBlockContentElement(itemEl, blk) : (itemEl.querySelector('.sw-be-rich') ?? itemEl)
        units.push({
          nodeId: inlineNid,
          blockIdx: bIdx,
          kindHint: inferPreviewKindHint(itemEl, blk),
          hitEl: itemEl,
          contentEl,
          paraOffset: 0,
          isInlineEditor: true,
        })
      }
      return
    }

    // 2. 静态预览表格容器（含可选前置表注 div.sw-ap-cap[data-block-idx] + <table>）
    if (el.classList.contains('sw-ap-tblbox')) {
      const nid = el.getAttribute('data-node-id') ?? ''
      if (nid === '' || nid === '__cover__') return
      if (opts?.isTextNode != null && !opts.isTextNode(nid)) return
      const nodeBlocks = readBlocks(nid)
      // 若内部有独立挂载的表注内联编辑器或静态表注，按 DOM 顺序先收录表注，再收录表格体
      for (let i = 0; i < el.children.length; i += 1) {
        const ch = el.children[i]
        if (ch.hasAttribute('data-inline-node-id')) {
          walk(ch)
          continue
        }
        if (ch.classList.contains('sw-ap-cap')) {
          const capIdxAttr = ch.getAttribute('data-block-idx')
          if (capIdxAttr != null) {
            const capIdx = Number(capIdxAttr)
            if (Number.isInteger(capIdx) && capIdx >= 0) {
              units.push({
                nodeId: nid,
                blockIdx: capIdx,
                kindHint: 'caption',
                hitEl: ch,
                contentEl: ch,
                paraOffset: 0,
                isInlineEditor: false,
              })
            }
          }
          continue
        }
        if (ch.tagName === 'TABLE') {
          const tblIdxAttr = el.getAttribute('data-block-idx')
          if (tblIdxAttr != null) {
            const tblIdx = Number(tblIdxAttr)
            if (Number.isInteger(tblIdx) && tblIdx >= 0) {
              units.push({
                nodeId: nid,
                blockIdx: tblIdx,
                kindHint: inferPreviewKindHint(ch, nodeBlocks?.[tblIdx]),
                hitEl: ch,
                contentEl: ch,
                paraOffset: 0,
                isInlineEditor: false,
              })
            }
          }
        }
      }
      return
    }

    // 3. 静态预览图片容器（figure.sw-ap-fig：独立图节点无 data-block-idx；正文内嵌图带 data-block-idx + 可选图注；A3 独立图页则挂在内部 .sw-ap-fig-imgbox 上）
    if (el.classList.contains('sw-ap-fig')) {
      const imgBox = el.querySelector<HTMLElement>(':scope > .sw-ap-fig-imgbox[data-block-idx]')
      const nid = el.getAttribute('data-node-id') ?? imgBox?.getAttribute('data-node-id') ?? ''
      if (nid === '' || nid === '__cover__') return
      const imgIdxAttr = el.getAttribute('data-block-idx') ?? imgBox?.getAttribute('data-block-idx')
      if (imgIdxAttr == null) {
        // 挂在章节树中的独立图节点（kind === 'figure'）：不因 isTextNode === false 跳过
        if (includeNodeStructure) {
          units.push({
            nodeId: nid,
            blockIdx: -1,
            kindHint: 'image',
            hitEl: el,
            contentEl: el,
            paraOffset: 0,
            isInlineEditor: false,
          })
        }
        return
      }
      if (opts?.isTextNode != null && !opts.isTextNode(nid)) return
      const imgEl = el.querySelector('img, .sw-md-img-vector')
      const imgIdx = Number(imgIdxAttr)
      if (Number.isInteger(imgIdx) && imgIdx >= 0) {
        units.push({
          nodeId: nid,
          blockIdx: imgIdx,
          kindHint: 'image',
          hitEl: imgEl ?? el,
          contentEl: imgEl ?? el,
          paraOffset: 0,
          isInlineEditor: false,
        })
      }
      for (let i = 0; i < el.children.length; i += 1) {
        const ch = el.children[i]
        if (ch.hasAttribute('data-inline-node-id')) {
          walk(ch)
        } else if (ch.classList.contains('sw-ap-cap')) {
          const capIdxAttr = ch.getAttribute('data-block-idx')
          if (capIdxAttr != null) {
            const capIdx = Number(capIdxAttr)
            if (Number.isInteger(capIdx) && capIdx >= 0) {
              units.push({
                nodeId: nid,
                blockIdx: capIdx,
                kindHint: 'caption',
                hitEl: ch,
                contentEl: ch,
                paraOffset: 0,
                isInlineEditor: false,
              })
            }
          }
        }
      }
      return
    }

    // 3.5 章节结构大标题（[data-node-id][data-node-heading="1"]，不因 isTextNode === false 跳过，供整章/整节删除规划）
    if (includeNodeStructure && el.getAttribute('data-node-heading') === '1') {
      const nid = el.getAttribute('data-node-id') ?? ''
      if (nid !== '' && nid !== '__cover__') {
        units.push({
          nodeId: nid,
          blockIdx: -1,
          kindHint: 'nodeHeading',
          hitEl: el,
          contentEl: el,
          paraOffset: 0,
          isInlineEditor: false,
        })
      }
      return
    }

    // 4. 普通静态正文块（[data-node-id][data-block-idx]：段落/小标题等；无 data-block-idx 的章节结构大标题自动跳过）
    const nid = el.getAttribute('data-node-id')
    const idxAttr = el.getAttribute('data-block-idx')
    if (nid != null && nid !== '' && nid !== '__cover__' && idxAttr != null) {
      if (opts?.isTextNode != null && !opts.isTextNode(nid)) return
      const bIdx = Number(idxAttr)
      if (Number.isInteger(bIdx) && bIdx >= 0) {
        const nodeBlocks = readBlocks(nid)
        const blk = nodeBlocks?.[bIdx] ?? null
        const paraOffRaw = Number(el.getAttribute('data-para-offset') ?? '0')
        const paraOffset = Number.isFinite(paraOffRaw) && paraOffRaw > 0 ? Math.floor(paraOffRaw) : 0
        units.push({
          nodeId: nid,
          blockIdx: bIdx,
          kindHint: inferPreviewKindHint(el, blk),
          hitEl: el,
          contentEl: el,
          paraOffset,
          isInlineEditor: false,
        })
      }
      return
    }

    // 递归子节点
    for (let i = 0; i < el.children.length; i += 1) {
      walk(el.children[i])
    }
  }

  walk(canvasEl)
  return units
}

function isUnitTextLike(u: PreviewCandidateUnit): boolean {
  return u.kindHint === 'text' || u.kindHint === 'heading' || u.kindHint === 'caption' || u.kindHint === 'nodeHeading'
}

function trimPreviewBoundaryHits(hits: PreviewCandidateUnit[], range: Range): void {
  // 裁掉浏览器三击/拖选尾部落在下一块（含下一章大标题）开头 0 偏移的虚假命中
  while (hits.length > 1) {
    const tail = hits[hits.length - 1]
    if (isUnitTextLike(tail) && isBoundaryZeroAtStart(tail.contentEl, range)) {
      hits.pop()
      continue
    }
    if (!isUnitTextLike(tail) && range.endContainer === tail.hitEl && range.endOffset === 0) {
      hits.pop()
      continue
    }
    break
  }
  while (hits.length > 1) {
    const head = hits[0]
    if (isUnitTextLike(head) && isBoundaryAtFullEnd(head.contentEl, range)) {
      hits.shift()
      continue
    }
    break
  }
}

function buildPreviewBodyTargets(
  hits: PreviewCandidateUnit[],
  canvasEl: HTMLElement,
  range: Range,
  opts?: PreviewSelectionResolveOptions,
  hasStructuralHits = false,
): PreviewSelectionTarget[] {
  if (hits.length === 0) return []
  const startCe = closestContentEditable(range.startContainer, canvasEl)
  const endCe = closestContentEditable(range.endContainer, canvasEl)
  const rangeInsideSingleEditable = !hasStructuralHits && startCe != null && startCe === endCe

  // 按 nodeId 分组（保持文档出现顺序）
  const groupedOrder: string[] = []
  const grouped = new Map<string, PreviewCandidateUnit[]>()
  for (const h of hits) {
    let arr = grouped.get(h.nodeId)
    if (arr == null) {
      arr = []
      grouped.set(h.nodeId, arr)
      groupedOrder.push(h.nodeId)
    }
    arr.push(h)
  }

  const out: PreviewSelectionTarget[] = []
  for (const nodeId of groupedOrder) {
    const list = grouped.get(nodeId)
    if (list == null || list.length === 0) continue
    const nodeBlocks = opts?.getNodeBlocks?.(nodeId) ?? null
    const first = list[0]
    const last = list[list.length - 1]
    const invertedOrder = first.blockIdx > last.blockIdx
    const startIdx = Math.min(first.blockIdx, last.blockIdx)
    const endIdx = Math.max(first.blockIdx, last.blockIdx)
    const isSameBlock = startIdx === endIdx
    const firstBlk = nodeBlocks?.[first.blockIdx] ?? null
    const lastBlk = nodeBlocks?.[last.blockIdx] ?? null

    let startOffset: number | undefined
    let endOffset: number | undefined
    let wholeStart = false
    let wholeEnd = false

    if (invertedOrder) {
      wholeStart = true
      wholeEnd = true
    } else if (isSameBlock) {
      if (first.kindHint === 'table') {
        const whole = isWholeTableSelected(first.hitEl, range)
        if (!whole) continue
        wholeStart = true
        wholeEnd = true
      } else if (isUnitTextLike(first)) {
        const firstMeasured = measureVisibleTextInElement(first.contentEl)
        const lastMeasured = first === last ? firstMeasured : measureVisibleTextInElement(last.contentEl)
        const rawS = first.contentEl.contains(range.startContainer) || first.contentEl === range.startContainer
          ? measureVisibleOffsetInElement(first.contentEl, range.startContainer, range.startOffset)
          : 0
        const rawE = last.contentEl.contains(range.endContainer) || last.contentEl === range.endContainer
          ? measureVisibleOffsetInElement(last.contentEl, range.endContainer, range.endOffset)
          : lastMeasured.length
        const sAbs = first.paraOffset + rawS
        const eAbs = last.paraOffset + rawE
        if (eAbs <= sAbs) continue
        if (firstBlk != null && isInlineTextBlock(firstBlk) && first.paraOffset === 0 && last.paraOffset === 0) {
          const aligned = alignOffsetsToBlockText(
            firstBlk,
            firstMeasured.text,
            rawS,
            rawE,
            rawS <= 0,
            rawE >= firstMeasured.length,
          )
          startOffset = aligned.startOffset
          endOffset = aligned.endOffset
          wholeStart = aligned.startOffset <= 0
          wholeEnd = aligned.endOffset >= aligned.visLen
        } else {
          startOffset = sAbs
          endOffset = eAbs
          const totalBlockVis = firstBlk != null && isInlineTextBlock(firstBlk)
            ? visibleLenOfInlineMd(firstBlk.text)
            : (last.paraOffset + lastMeasured.length)
          wholeStart = sAbs <= 0
          wholeEnd = eAbs >= totalBlockVis
        }
      } else {
        wholeStart = true
        wholeEnd = true
      }
    } else {
      if (isUnitTextLike(first)) {
        const measured = measureVisibleTextInElement(first.contentEl)
        const rawS = first.contentEl.contains(range.startContainer) || first.contentEl === range.startContainer
          ? measureVisibleOffsetInElement(first.contentEl, range.startContainer, range.startOffset)
          : 0
        if (firstBlk != null && isInlineTextBlock(firstBlk) && first.paraOffset === 0) {
          const aligned = alignOffsetsToBlockText(firstBlk, measured.text, rawS, measured.length, rawS <= 0, true)
          startOffset = aligned.startOffset
          wholeStart = aligned.startOffset <= 0
        } else {
          startOffset = first.paraOffset + rawS
          wholeStart = startOffset <= 0
        }
      } else {
        wholeStart = true
      }

      if (isUnitTextLike(last)) {
        const measured = measureVisibleTextInElement(last.contentEl)
        const rawE = last.contentEl.contains(range.endContainer) || last.contentEl === range.endContainer
          ? measureVisibleOffsetInElement(last.contentEl, range.endContainer, range.endOffset)
          : measured.length
        if (lastBlk != null && isInlineTextBlock(lastBlk) && last.paraOffset === 0) {
          const aligned = alignOffsetsToBlockText(lastBlk, measured.text, 0, rawE, true, rawE >= measured.length)
          endOffset = aligned.endOffset
          wholeEnd = aligned.endOffset >= aligned.visLen
        } else {
          const totalBlockVis = lastBlk != null && isInlineTextBlock(lastBlk)
            ? visibleLenOfInlineMd(lastBlk.text)
            : (last.paraOffset + measured.length)
          endOffset = last.paraOffset + rawE
          wholeEnd = endOffset >= totalBlockVis
        }
      } else {
        wholeEnd = true
      }
    }

    const isInsideSingleEditable =
      groupedOrder.length === 1
      && isSameBlock
      && first.isInlineEditor
      && rangeInsideSingleEditable

    out.push({
      nodeId,
      spec: {
        startIdx,
        endIdx,
        ...(startOffset != null ? { startOffset } : {}),
        ...(endOffset != null ? { endOffset } : {}),
        ...(wholeStart ? { wholeStart: true } : {}),
        ...(wholeEnd ? { wholeEnd: true } : {}),
      },
      blockCount: endIdx - startIdx + 1,
      isInsideSingleEditable,
    })
  }

  return out
}

/**
 * 全文预览编辑态 DOM Range → 多节点选区目标解析器（仅正文块，保持既有签名与语义 100% 不变）：
 *  - 同时兼容静态预览块与挂载中的内联编辑块（含从内联编辑块拖出到静态块的跨块选区）；
 *  - 自动跳过封面 `__cover__`、无 `data-block-idx` 的章节结构大标题、目录/图表目录与非文本节点；
 *  - 按 `nodeId` 分组产出有序目标列表，表格单格局部选区自动过滤防误删。
 */
export function resolvePreviewSelectionTargets(
  canvasEl: HTMLElement,
  range: Range,
  activeEditBlock?: { nodeId: string; blockIdx: number } | null,
  opts?: PreviewSelectionResolveOptions,
): PreviewSelectionTarget[] {
  if (range.collapsed) return []
  void activeEditBlock

  const candidates = collectPreviewCandidateUnits(canvasEl, opts, false)
  const hits: PreviewCandidateUnit[] = []
  for (const unit of candidates) {
    if (rangeIntersectsElement(range, unit.hitEl)) {
      hits.push(unit)
    }
  }
  if (hits.length === 0) return []
  trimPreviewBoundaryHits(hits, range)
  return buildPreviewBodyTargets(hits, canvasEl, range, opts, false)
}

/**
 * 全文预览编辑态 DOM Range → 正文块 + 章节结构大标题 + 独立图节点联合解析器：
 *  - 在保留正文块级解析精度的同时，同步识别命中的 `[data-node-heading="1"]` 章节大标题
 *    以及挂在章节树下的独立图节点（`.sw-ap-fig` 无 `data-block-idx`）；
 *  - 沿用起止边界 0 偏移/末尾裁切规则，避免拖选止于下一章标题开头或起于上一章标题末尾时误伤邻章。
 */
export function resolvePreviewSelectionWithNodes(
  canvasEl: HTMLElement,
  range: Range,
  activeEditBlock?: { nodeId: string; blockIdx: number } | null,
  opts?: PreviewSelectionResolveOptions,
): PreviewSelectionWithNodes {
  if (range.collapsed) {
    return { targets: [], headingHits: [], nonTextNodeIds: [], crossNode: false }
  }
  void activeEditBlock

  const candidates = collectPreviewCandidateUnits(canvasEl, opts, true)
  const hits: PreviewCandidateUnit[] = []
  for (const unit of candidates) {
    if (rangeIntersectsElement(range, unit.hitEl)) {
      hits.push(unit)
    }
  }
  if (hits.length === 0) {
    return { targets: [], headingHits: [], nonTextNodeIds: [], crossNode: false }
  }

  trimPreviewBoundaryHits(hits, range)

  const headingHits: PreviewHeadingHit[] = []
  const headingSeen = new Set<string>()
  const nonTextNodeIds: string[] = []
  const nonTextSeen = new Set<string>()
  const bodyHits: PreviewCandidateUnit[] = []

  for (const u of hits) {
    if (u.kindHint === 'nodeHeading') {
      if (headingSeen.has(u.nodeId)) continue
      const measured = measureVisibleTextInElement(u.contentEl)
      const rawS = u.contentEl.contains(range.startContainer) || u.contentEl === range.startContainer
        ? measureVisibleOffsetInElement(u.contentEl, range.startContainer, range.startOffset)
        : 0
      const rawE = u.contentEl.contains(range.endContainer) || u.contentEl === range.endContainer
        ? measureVisibleOffsetInElement(u.contentEl, range.endContainer, range.endOffset)
        : measured.length
      if (measured.length > 0 && rawE <= rawS) continue
      const wholeHeading = measured.length === 0 ? true : (rawS <= 0 && rawE >= measured.length)
      headingSeen.add(u.nodeId)
      headingHits.push({ nodeId: u.nodeId, wholeHeading })
      continue
    }
    if (u.blockIdx < 0) {
      if (!nonTextSeen.has(u.nodeId)) {
        nonTextSeen.add(u.nodeId)
        nonTextNodeIds.push(u.nodeId)
      }
      continue
    }
    bodyHits.push(u)
  }

  const hasStructuralHits = headingHits.length > 0 || nonTextNodeIds.length > 0
  const targets = buildPreviewBodyTargets(bodyHits, canvasEl, range, opts, hasStructuralHits)
  const allNodeIds = new Set<string>()
  for (const t of targets) allNodeIds.add(t.nodeId)
  for (const h of headingHits) allNodeIds.add(h.nodeId)
  for (const id of nonTextNodeIds) allNodeIds.add(id)

  return {
    targets,
    headingHits,
    nonTextNodeIds,
    crossNode: allNodeIds.size > 1,
  }
}
