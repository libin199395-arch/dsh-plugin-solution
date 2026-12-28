/**
 * 块级就地编辑 · 纯函数解析与精确区间补丁（零运行期依赖，无 React/DOM）。
 *
 * 与 `mdview.ts`（parseArtMarkdown）、`mdtable.ts`、`tablemerge.ts` 保持同一套语法识别口径：
 *  - 识别：heading / caption / image / table / code / pendingTip / paragraph；
 *  - 每个块记录在 `rawText` 中的精确字符偏移 `[start, end]`，满足 `rawText.slice(b.start, b.end) === b.raw`；
 *  - 增/删/改只操作目标区间切片，其余块、空行、`〖粗〗`、`【合并上】/【合并左】`、`【待确认】` 100% 原样保留。
 */
import type { MdTableAlign, MdTableStyle } from './mdtable.js'
import { parseFormulaMapJson, serializeFormulaMapJson, type TableFormulaMap } from '../formula.ts'
import { parseSectionDirectiveComment, type DocPaperSize } from '../doc-metrics.ts'
import type { TableCellSpec, TableColAlign } from '../tablemerge.js'
import type { DocFormatImagePageRule } from '../imagepagerule.js'
import type { DocPreviewBlock } from '../docgen.js'
import { advanceHeadingCounters, hashesForTargetHeadingLevel, parseHeadingNumCounters, resolveEffectiveHeadingLevel } from '../headingnum.ts'
import { parseHandwrittenTableCaption } from './editor-format-painter-core.ts'
export { advanceHeadingCounters, hashesForTargetHeadingLevel, resolveEffectiveHeadingLevel }

export interface EditableBlockBase {
  /** 稳定块序号（从 0 起） */
  id: string
  /** 在 rawText 中的起始字符偏移（含） */
  start: number
  /** 在 rawText 中的结束字符偏移（不含） */
  end: number
  /** 精确原文切片 `rawText.slice(start, end)` */
  raw: string
}

export type BlockTextAlign = 'left' | 'center' | 'right' | 'justify'

interface EditableTextStyleFields { font?: string; size?: number; align?: BlockTextAlign; lineSpacing?: number; color?: string }

export interface EditableHeadingBlock extends EditableBlockBase, EditableTextStyleFields { kind: 'heading'; level: number; text: string }

export interface EditableParagraphBlock extends EditableBlockBase, EditableTextStyleFields { kind: 'paragraph'; text: string; firstLineIndent?: number }

export interface EditableCaptionBlock extends EditableBlockBase { kind: 'caption'; tag: '表' | '图'; text: string }

export interface EditableTableBlock extends EditableBlockBase {
  kind: 'table'
  headers: string[]
  aligns: MdTableAlign[]
  rows: string[][]
  /** 用于 parseTableMerges 渲染合并单元格的原始二维表（含表头首行） */
  rawRows: string[][]
  /** 用于预览对齐（纯 `---` 为 null，与 tablemerge.parseTableColAligns 同口径） */
  colAligns?: TableColAlign[]
  /** 表格框线预设 */
  tableStyle?: MdTableStyle
  /** 表格字号（pt） */
  fontSize?: number
  /** 显式列宽（cm） */
  colWidths?: number[]
  /** 显式最小行高（pt，null 表示自动） */
  rowHeights?: Array<number | null>
  /** 单元格公式映射（键为大写 A1 坐标） */
  formulas?: TableFormulaMap
  /** 可选表格自身题注（无紧邻前置 〖表〗 块时作为兜底） */
  caption?: string
}

export type BlockImageRotate = 0 | 90 | 180 | 270

/** 将任意角度值（数字或带 °/度/deg 的字符串）按 90° 取整并归一到 0 | 90 | 180 | 270 */
export function normalizeImageRotate(raw: unknown): BlockImageRotate {
  if (raw == null) return 0
  let n: number
  if (typeof raw === 'number') {
    n = raw
  } else if (typeof raw === 'string') {
    const cleaned = raw.trim().replace(/(?:°|度|deg)$/i, '').trim()
    if (cleaned === '') return 0
    n = Number(cleaned)
  } else {
    return 0
  }
  if (!Number.isFinite(n)) return 0
  const snapped = Math.round(n / 90) * 90
  const mod = ((snapped % 360) + 360) % 360
  if (mod === 90 || mod === 180 || mod === 270) return mod
  return 0
}

export interface EditableImageBlock extends EditableBlockBase {
  kind: 'image'
  alt: string
  path: string
  rotate?: BlockImageRotate
  /** 显式宽度（cm，缺省随格式库） */
  width?: number
  /** 显式水平对齐（缺省随格式库） */
  align?: 'left' | 'center' | 'right'
}

export interface EditableAiBlock extends EditableBlockBase, EditableTextStyleFields {
  kind: 'ai'; aiKey: string; prompt: string; deps: string[]
  /** 已生成的正文内容（空字符串表示未生成占位态） */
  text: string; firstLineIndent?: number
}

export interface EditableCodeBlock extends EditableBlockBase {
  kind: 'code'
  fence: string
  lang: string
  text: string
}

export interface EditablePendingTipBlock extends EditableBlockBase {
  kind: 'pendingTip'
  text: string
}

export interface EditablePageBreakBlock extends EditableBlockBase {
  kind: 'pagebreak'
}

export interface EditableOrientationBlock extends EditableBlockBase {
  kind: 'orientation'
  orientation: 'portrait' | 'landscape'
  paperSize?: DocPaperSize
}

export type EditableBlock =
  | EditableHeadingBlock
  | EditableParagraphBlock
  | EditableCaptionBlock
  | EditableTableBlock
  | EditableImageBlock
  | EditableAiBlock
  | EditableCodeBlock
  | EditablePendingTipBlock
  | EditablePageBreakBlock
  | EditableOrientationBlock

interface LineSpan {
  text: string
  start: number
  end: number
}

function splitLinesWithOffsets(text: string): LineSpan[] {
  const out: LineSpan[] = []
  let lineStart = 0
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) === 10) {
      const end = i > lineStart && text.charCodeAt(i - 1) === 13 ? i - 1 : i
      out.push({ text: text.slice(lineStart, end), start: lineStart, end })
      lineStart = i + 1
    }
  }
  const tailEnd = text.length > lineStart && text.charCodeAt(text.length - 1) === 13
    ? text.length - 1
    : text.length
  out.push({ text: text.slice(lineStart, tailEnd), start: lineStart, end: tailEnd })
  return out
}

function stripPipePadding(raw: string): string {
  let s = raw
  if (s.startsWith(' ')) s = s.slice(1)
  if (s.endsWith(' ')) s = s.slice(0, -1)
  return s
}

export function splitPipeRow(line: string): string[] {
  let s = line.trim()
  if (s.startsWith('|')) s = s.slice(1)
  if (s.endsWith('|')) {
    let slashes = 0
    for (let i = s.length - 2; i >= 0 && s.charCodeAt(i) === 92; i -= 1) slashes += 1
    if (slashes % 2 === 0) s = s.slice(0, -1)
  }
  const out: string[] = []
  let buf = ''
  for (let i = 0; i < s.length; i += 1) {
    if (s[i] === '\\' && s[i + 1] === '|') {
      buf += '|'
      i += 1
      continue
    }
    if (s[i] === '|') {
      out.push(stripPipePadding(buf))
      buf = ''
      continue
    }
    buf += s[i]
  }
  out.push(stripPipePadding(buf))
  return out
}

function unescapeCell(raw: string): string {
  return raw
    .replace(/&nbsp;/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
}

function isSeparatorCells(cells: string[]): boolean {
  return cells.length > 0 && cells.every((c) => /^:?-+:?$/.test(c.trim()))
}

function parseMdAligns(cells: string[], cols: number): MdTableAlign[] {
  const out: MdTableAlign[] = []
  for (let i = 0; i < cols; i += 1) {
    const c = (cells[i] ?? '').trim()
    const left = c.startsWith(':')
    const right = c.endsWith(':')
    if (left && right) out.push('center')
    else if (right) out.push('right')
    else if (left) out.push('left')
    else out.push('default')
  }
  return out
}

function parsePreviewColAligns(cells: string[], cols: number): TableColAlign[] | undefined {
  const out: TableColAlign[] = []
  let hasExplicit = false
  for (let i = 0; i < cols; i += 1) {
    const raw = (cells[i] ?? '').trim()
    let a: TableColAlign = null
    if (/^:-+:$/.test(raw)) a = 'center'
    else if (/^:-+$/.test(raw)) a = 'left'
    else if (/^-+:$/.test(raw)) a = 'right'
    if (a != null) hasExplicit = true
    out.push(a)
  }
  return hasExplicit ? out : undefined
}

function isTableAt(lines: LineSpan[], i: number): boolean {
  const line = lines[i]?.text
  const next = lines[i + 1]?.text
  if (line == null || next == null || !line.includes('|') || !next.includes('|')) return false
  if (/^\s*#{1,9}\s/.test(line)) return false
  return isSeparatorCells(splitPipeRow(next))
}

/** `【待确认】` 开头段落判定（允许前导空白、列表/引用前缀或左括号，与 pendingtips.ts 同口径） */
const PENDING_TIP_LINE_RE = /^\s*(?:(?:[-*+>]|\d+[.)])\s*|[（(]?\s*[>*_]*\s*)[【〖]待确认[】〗]/

/**
 * 将 Markdown 原文解析为带精确字符起止偏移 `[start, end]` 的可编辑块列表。
 * 与 `mdview.ts`（parseArtMarkdown）及 `mdtable.ts` 保持一致口径。
 */
/** 显式空段 / 纯空格段标记（仅用于用户刻意留出的空行或纯空格段，不改变普通 `\n\n` 段间分隔语义） */
export const BLANK_PARA_MARKER = '<!-- blank -->'
const BLANK_PARA_RE = /^<!--\s*blank\s*-->([ \t]*)$/i

/** 解析显式空段 / 纯空格段标记；命中返回对应空串或纯空格文本，未命中返回 null */
export function parseBlankParagraphMarker(text: string): string | null {
  const m = BLANK_PARA_RE.exec(text)
  return m != null ? m[1] : null
}

/** 解析段首/标题首/图片首的 `<!-- fmt: ... -->` 或 `<!-- style: ... -->` 块级样式指令 */
export function parseBlockStyleDirective(raw: string): {
  text: string
  font?: string
  size?: number
  align?: BlockTextAlign
  firstLineIndent?: number
  lineSpacing?: number
  color?: string
  rotate?: BlockImageRotate
  width?: number
} {
  const m = /^<!--\s*(fmt|style):\s*([^>]+?)\s*-->/i.exec(raw)
  if (m == null) return { text: raw }
  const dirKind = m[1].toLowerCase()
  let font: string | undefined
  let size: number | undefined
  let align: BlockTextAlign | undefined
  let firstLineIndent: number | undefined
  let lineSpacing: number | undefined
  let color: string | undefined
  let rotate: BlockImageRotate | undefined
  let width: number | undefined
  for (const part of m[2].split(';')) {
    const kv = part.trim()
    const eq = kv.indexOf('=')
    if (eq <= 0) continue
    const k = kv.slice(0, eq).trim().toLowerCase()
    const v = kv.slice(eq + 1).trim()
    if (k === 'font' && v !== '') font = v
    else if (k === 'size') {
      const n = Number(v.replace(/pt$/i, ''))
      if (Number.isFinite(n) && n >= 6 && n <= 72) size = Math.round(n * 10) / 10
    } else if (k === 'align' && (v === 'left' || v === 'center' || v === 'right' || v === 'justify')) align = v
    else if (k === 'indent') {
      const n = Number(v)
      if (Number.isFinite(n) && n >= 0 && n <= 12) firstLineIndent = Math.round(n * 100) / 100
    } else if (k === 'line' || k === 'linespacing') {
      const n = Number(v)
      if (Number.isFinite(n) && n >= 0.8 && n <= 4) lineSpacing = Math.round(n * 100) / 100
    } else if (k === 'color') {
      const cm = /^#?([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.exec(v)
      if (cm != null) {
        const h = cm[1]
        color = '#' + (h.length === 3 ? h[0] + h[0] + h[1] + h[1] + h[2] + h[2] : h).toUpperCase()
      }
    } else if (k === 'rotate' || k === 'rot') {
      const r = normalizeImageRotate(v)
      if (r !== 0) rotate = r
    } else if (k === 'width' || k === 'w') {
      const n = Number(v.replace(/cm$/i, '').trim())
      if (Number.isFinite(n) && n >= 0.5 && n <= 35) width = Math.round(n * 10) / 10
    }
  }
  let rest = raw.slice(m[0].length)
  // `<!-- fmt: ... -->` 后绝不吞掉同行行首空格；兼容历史格式刷 `<!-- style: ... --> ` 写法至多消费 1 个分隔空格
  if (dirKind === 'style' && rest.startsWith(' ')) rest = rest.slice(1)
  return {
    text: rest,
    ...(font != null ? { font } : {}),
    ...(size != null ? { size } : {}),
    ...(align != null ? { align } : {}),
    ...(firstLineIndent != null ? { firstLineIndent } : {}),
    ...(lineSpacing != null ? { lineSpacing } : {}),
    ...(color != null ? { color } : {}),
    ...(rotate != null ? { rotate } : {}),
    ...(width != null ? { width } : {}),
  }
}

export interface BlockStyleMeta {
  font?: string
  size?: number
  align?: BlockTextAlign
  firstLineIndent?: number
  lineSpacing?: number
  color?: string
  rotate?: BlockImageRotate
  width?: number
}

/** 序列化块级样式指令注释（无有效属性时返回空串，归默认时不写冗余注释） */
export function serializeBlockStyleDirective(style?: BlockStyleMeta): string {
  const parts: string[] = []
  const font = (style?.font ?? '').trim()
  const size = style?.size
  const align = style?.align
  const indent = style?.firstLineIndent
  const line = style?.lineSpacing
  const color = (style?.color ?? '').trim()
  const rotate = normalizeImageRotate(style?.rotate)
  const width = style?.width
  if (font !== '') parts.push('font=' + font)
  if (size != null && Number.isFinite(size) && size >= 6 && size <= 72) parts.push('size=' + String(Math.round(size * 10) / 10))
  if (width != null && Number.isFinite(width) && width >= 0.5 && width <= 35) parts.push('width=' + String(Math.round(width * 10) / 10))
  if (align != null) parts.push('align=' + align)
  if (indent != null && Number.isFinite(indent) && indent >= 0) parts.push('indent=' + String(Math.round(indent * 100) / 100))
  if (line != null && Number.isFinite(line) && line >= 0.8 && line <= 4) parts.push('line=' + String(Math.round(line * 100) / 100))
  if (/^#[0-9a-fA-F]{6}$/.test(color)) parts.push('color=' + color.toUpperCase())
  if (rotate !== 0) parts.push('rotate=' + String(rotate))
  if (parts.length === 0) return ''
  return '<!-- fmt: ' + parts.join('; ') + ' -->'
}

/** 序列化块级字体/字号/对齐/首行缩进/行距/颜色/旋转/宽度指令前缀（均为空时不写任何注释，保持纯净 Markdown） */
export function formatBlockWithStyle(
  text: string,
  style?: BlockStyleMeta,
): string {
  const prefix = serializeBlockStyleDirective(style)
  return prefix === '' ? text : prefix + text
}

/**
 * 序列化正文段落块：
 * - 普通非空文本（`text.trim() !== ''`）：照旧输出 `[<!-- fmt: ... -->]text`（完整保留行首/行尾/连续空格，零冗余标记）；
 * - 显式空段（`text === ''`）：输出 `[<!-- fmt: ... -->]<!-- blank -->`；
 * - 纯空格段（`text !== '' && text.trim() === ''`）：输出 `[<!-- fmt: ... -->]<!-- blank -->` + 纯空格，防止被普通空行分隔符吞掉。
 */
export function serializeParagraphBlock(
  text: string,
  style?: BlockStyleMeta,
): string {
  const clean = text.replace(/\r/g, '')
  if (clean.trim() !== '') return formatBlockWithStyle(clean, style)
  const singleLineSpaces = clean.replace(/\n/g, '')
  return formatBlockWithStyle(BLANK_PARA_MARKER + singleLineSpaces, style)
}

export interface ImageBlockFormatOpts {
  rotate?: BlockImageRotate
  width?: number
  align?: 'left' | 'center' | 'right'
}

/** 序列化图片块（含可选宽 cm / 对齐 / 旋转指令；全默认时输出纯净 `![alt](path)`） */
export function formatImageBlock(
  alt: string,
  path: string,
  rotateOrOpts?: BlockImageRotate | ImageBlockFormatOpts,
): string {
  const opts: ImageBlockFormatOpts = typeof rotateOrOpts === 'number'
    ? { rotate: rotateOrOpts }
    : (rotateOrOpts ?? {})
  const rot = normalizeImageRotate(opts.rotate)
  const width = opts.width != null && Number.isFinite(opts.width) && opts.width >= 0.5 && opts.width <= 35
    ? Math.round(opts.width * 10) / 10
    : undefined
  const align = opts.align === 'left' || opts.align === 'center' || opts.align === 'right' ? opts.align : undefined
  const prefix = serializeBlockStyleDirective({
    ...(width != null ? { width } : {}),
    ...(align != null ? { align } : {}),
    ...(rot !== 0 ? { rotate: rot } : {}),
  })
  const imgMd = '![' + alt + '](' + path + ')'
  return prefix === '' ? imgMd : prefix + imgMd
}

function encodeBodyAiAttr(v: string): string {
  return String(v ?? '')
    .replace(/%/g, '%25')
    .replace(/;/g, '%3B')
    .replace(/\r/g, '%0D')
    .replace(/\n/g, '%0A')
    .replace(/>/g, '%3E')
    .replace(/--/g, '%2D%2D')
}

function decodeBodyAiAttr(v: string): string {
  try {
    return decodeURIComponent(v)
  } catch {
    return v
      .replace(/%2D%2D/gi, '--')
      .replace(/%3E/gi, '>')
      .replace(/%0A/gi, '\n')
      .replace(/%0D/gi, '\r')
      .replace(/%3B/gi, ';')
      .replace(/%25/gi, '%')
  }
}

/** 解析单行 `{{ai: 块名 | 写作提示词 | deps=u1,u2}}`（与封面/配套材料兼容） */
export function parseBodyAiToken(raw: string): { aiKey: string; prompt: string; deps: string[] } | null {
  const m = /^\{\{\s*ai\s*[:：]([\s\S]+?)\}\}$/i.exec(raw.trim())
  if (m == null) return null
  const segs = m[1].split(/[|｜]/).map((s) => s.trim())
  const aiKey = (segs[0] ?? '').trim() || 'AI段落'
  const deps: string[] = []
  const promptParts: string[] = []
  for (let i = 1; i < segs.length; i += 1) {
    const seg = segs[i]
    if (seg === '') continue
    const dm = /^(?:deps|依赖|参考)\s*[:：=]\s*(.*)$/i.exec(seg)
    if (dm != null) {
      for (const d of dm[1].split(/[,，、\s]+/)) {
        const dt = d.trim()
        if (dt !== '' && !deps.includes(dt)) deps.push(dt)
      }
    } else if (i === segs.length - 1 && segs.length >= 3 && /^[a-zA-Z0-9_.\-:]+(?:\s*,\s*[a-zA-Z0-9_.\-:]+)*$/.test(seg)) {
      for (const d of seg.split(',')) {
        const dt = d.trim()
        if (dt !== '' && !deps.includes(dt)) deps.push(dt)
      }
    } else {
      promptParts.push(seg)
    }
  }
  return { aiKey, prompt: promptParts.join(' | '), deps }
}

/** 解析正文 AI 块起始头 `<!-- ai-block: key=...; prompt=...; deps=...; ... -->` */
export function parseBodyAiBlockHeader(raw: string): {
  aiKey: string
  prompt: string
  deps: string[]
  font?: string
  size?: number
  align?: BlockTextAlign
  firstLineIndent?: number
  lineSpacing?: number
  color?: string
} | null {
  const m = /^<!--\s*ai-block:\s*([\s\S]+?)\s*-->$/i.exec(raw.trim())
  if (m == null) return null
  let aiKey = 'AI段落'
  let prompt = ''
  const deps: string[] = []
  let font: string | undefined
  let size: number | undefined
  let align: BlockTextAlign | undefined
  let firstLineIndent: number | undefined
  let lineSpacing: number | undefined
  let color: string | undefined
  for (const part of m[1].split(';')) {
    const kv = part.trim()
    const eq = kv.indexOf('=')
    if (eq <= 0) continue
    const k = kv.slice(0, eq).trim().toLowerCase()
    const v = kv.slice(eq + 1).trim()
    if (k === 'key' || k === 'name') {
      const dec = decodeBodyAiAttr(v).trim()
      if (dec !== '') aiKey = dec
    } else if (k === 'prompt') {
      prompt = decodeBodyAiAttr(v)
    } else if (k === 'deps') {
      for (const d of decodeBodyAiAttr(v).split(/[,，]+/)) {
        const dt = d.trim()
        if (dt !== '' && !deps.includes(dt)) deps.push(dt)
      }
    } else if (k === 'font' && v !== '') font = decodeBodyAiAttr(v)
    else if (k === 'size') {
      const n = Number(v.replace(/pt$/i, ''))
      if (Number.isFinite(n) && n >= 6 && n <= 72) size = Math.round(n * 10) / 10
    } else if (k === 'align' && (v === 'left' || v === 'center' || v === 'right' || v === 'justify')) align = v
    else if (k === 'indent') {
      const n = Number(v)
      if (Number.isFinite(n) && n >= 0 && n <= 12) firstLineIndent = Math.round(n * 100) / 100
    } else if (k === 'line' || k === 'linespacing') {
      const n = Number(v)
      if (Number.isFinite(n) && n >= 0.8 && n <= 4) lineSpacing = Math.round(n * 100) / 100
    } else if (k === 'color') {
      const cm = /^#?([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.exec(v)
      if (cm != null) {
        const h = cm[1]
        color = '#' + (h.length === 3 ? h[0] + h[0] + h[1] + h[1] + h[2] + h[2] : h).toUpperCase()
      }
    }
  }
  return {
    aiKey,
    prompt,
    deps,
    ...(font != null ? { font } : {}),
    ...(size != null ? { size } : {}),
    ...(align != null ? { align } : {}),
    ...(firstLineIndent != null ? { firstLineIndent } : {}),
    ...(lineSpacing != null ? { lineSpacing } : {}),
    ...(color != null ? { color } : {}),
  }
}

export const BODY_AI_BLOCK_END_RE = /^<!--\s*\/ai-block\s*-->$/i

/** 序列化正文 AI段落（同时无损保留块名/提示词/依赖/格式与已生成正文） */
export function serializeBodyAiBlock(block: {
  aiKey: string
  prompt: string
  deps?: string[]
  text?: string
  font?: string
  size?: number
  align?: BlockTextAlign
  firstLineIndent?: number
  lineSpacing?: number
  color?: string
}): string {
  const attrs: string[] = ['key=' + encodeBodyAiAttr((block.aiKey ?? '').trim() || 'AI段落')]
  if ((block.prompt ?? '').trim() !== '') attrs.push('prompt=' + encodeBodyAiAttr(block.prompt))
  const cleanDeps = (block.deps ?? []).map((d) => d.trim()).filter(Boolean)
  if (cleanDeps.length > 0) attrs.push('deps=' + encodeBodyAiAttr(cleanDeps.join(',')))
  if ((block.font ?? '').trim() !== '') attrs.push('font=' + encodeBodyAiAttr(block.font!.trim()))
  if (block.size != null && Number.isFinite(block.size) && block.size >= 6 && block.size <= 72) {
    attrs.push('size=' + String(Math.round(block.size * 10) / 10))
  }
  if (block.align != null) attrs.push('align=' + block.align)
  if (block.firstLineIndent != null && Number.isFinite(block.firstLineIndent) && block.firstLineIndent >= 0) {
    attrs.push('indent=' + String(Math.round(block.firstLineIndent * 100) / 100))
  }
  if (block.lineSpacing != null && Number.isFinite(block.lineSpacing) && block.lineSpacing >= 0.8 && block.lineSpacing <= 4) {
    attrs.push('line=' + String(Math.round(block.lineSpacing * 100) / 100))
  }
  if (block.color != null && /^#[0-9a-fA-F]{6}$/.test(block.color.trim())) {
    attrs.push('color=' + block.color.trim().toUpperCase())
  }
  const head = '<!-- ai-block: ' + attrs.join('; ') + ' -->'
  const body = (block.text ?? '').replace(/^\r?\n+|\r?\n+$/g, '')
  return body !== '' ? head + '\n' + body + '\n<!-- /ai-block -->' : head + '\n<!-- /ai-block -->'
}

/** 清除行内富文本格式标记（加粗/斜体/下划线/删除线/字体颜色/HTML 标签），保留纯文本与换行 */
export function stripInlineFormatMd(md: string): string {
  let s = String(md ?? '')
  // 去除块级 fmt 注释前缀
  s = s.replace(/^<!--\s*fmt:[^>]*-->/, '')
  // 反复剥离嵌套 HTML 格式标签（span/font/u/b/strong/i/em/s/del/code）
  let prev = ''
  while (prev !== s) {
    prev = s
    s = s.replace(/<\/?(?:span|font|u|b|strong|i|em|s|del|strike|code)\b[^>]*>/gi, '')
    s = s.replace(/\*\*([\s\S]+?)\*\*/g, '$1')
    s = s.replace(/__([\s\S]+?)__/g, '$1')
    s = s.replace(/~~([\s\S]+?)~~/g, '$1')
    s = s.replace(/(?<!\*)\*([^*\n]+?)\*(?!\*)/g, '$1')
    s = s.replace(/`([^`\n]+?)`/g, '$1')
  }
  return s
}

export interface TableMetaLine {
  tableStyle?: MdTableStyle
  fontSize?: number
  colWidths?: number[]
  rowHeights?: Array<number | null>
  formulas?: TableFormulaMap
}

const BP_TABLE_STYLE_LABEL: Record<MdTableStyle, string> = {
  doubleOuter: '外双内单',
  grid: '全网格',
  threeLine: '三线表',
  borderless: '无边框',
}

function parseBpTableStyle(raw: string): MdTableStyle | null {
  const t = raw.trim().toLowerCase()
  if (t === '外双内单' || t === '双外单内' || t === 'doubleouter') return 'doubleOuter'
  if (t === '全网格' || t === '网格' || t === '有边框' || t === 'grid') return 'grid'
  if (t === '三线表' || t === '三线' || t === 'threeline') return 'threeLine'
  if (t === '无边框' || t === '无框线' || t === 'borderless') return 'borderless'
  return null
}

/** 解析表格元数据行 `<!-- 表格|框线=三线表|字号=9pt|列宽=3.5,6.0|行高=28,0,36 -->`（同时兼容旧格式 `【表格|...】`） */
export function parseTableMetaLine(line: string): TableMetaLine | null {
  const trimmed = line.trim()
  const cm = /^<!--\s*表格\s*[|｜](.+?)\s*-->$/.exec(trimmed)
  const bm = cm == null ? /^[【〖]表格[|｜]([^】〗]+)[】〗]$/.exec(trimmed) : null
  const body = cm?.[1] ?? bm?.[1]
  if (body == null) return null
  let tableStyle: MdTableStyle | undefined
  let fontSize: number | undefined
  let colWidths: number[] | undefined
  let rowHeights: Array<number | null> | undefined
  let formulas: TableFormulaMap | undefined
  for (const part of body.split(/[|｜]/)) {
    const t = part.trim()
    if (t === '') continue
    const fm = /^(?:公式|formulas?)\s*[=:]\s*(.+)$/i.exec(t)
    if (fm != null) {
      const parsedFormulas = parseFormulaMapJson(fm[1])
      if (parsedFormulas != null) formulas = parsedFormulas
      continue
    }
    const st = /^(?:框线|边框|样式|style|tableStyle)\s*[=:]\s*(.+)$/i.exec(t)
    if (st != null) {
      const parsed = parseBpTableStyle(st[1])
      if (parsed != null) tableStyle = parsed
      continue
    }
    const bareStyle = parseBpTableStyle(t)
    if (bareStyle != null) {
      tableStyle = bareStyle
      continue
    }
    const fs = /^(?:字号|fontSize|size)\s*[=:：]\s*([\d.]+)\s*(?:pt|磅)?$/i.exec(t)
    if (fs != null) {
      const n = Number(fs[1])
      if (Number.isFinite(n) && n >= 5 && n <= 72) fontSize = Math.round(n * 10) / 10
      continue
    }
    const cw = /^(?:列宽|colWidths?)\s*[=:]\s*([0-9.,\s]+)$/i.exec(t)
    if (cw != null) {
      const arr = cw[1].split(',').map((s) => Number(s.trim())).filter((n) => Number.isFinite(n) && n > 0)
      if (arr.length > 0) colWidths = arr.map((n) => Math.round(n * 100) / 100)
      continue
    }
    const rh = /^(?:行高|rowHeights?)\s*[=:]\s*([0-9.,\s-]+)$/i.exec(t)
    if (rh != null) {
      const arr = rh[1].split(',').map((s) => {
        const x = s.trim()
        if (x === '' || x === '-' || x === '0') return null
        const n = Number(x)
        return Number.isFinite(n) && n > 0 ? Math.round(n * 10) / 10 : null
      })
      if (arr.some((x) => x != null)) rowHeights = arr
    }
  }
  if (tableStyle == null && fontSize == null && colWidths == null && rowHeights == null && formulas == null) return null
  return {
    ...(tableStyle != null ? { tableStyle } : {}),
    ...(fontSize != null ? { fontSize } : {}),
    ...(colWidths != null ? { colWidths } : {}),
    ...(rowHeights != null ? { rowHeights } : {}),
    ...(formulas != null ? { formulas } : {}),
  }
}

/** 序列化表格元数据注释行 `<!-- 表格|... -->`（均为空时不写注释） */
export function formatTableMetaLine(
  colWidthsOrMeta?: number[] | TableMetaLine,
  rowHeights?: Array<number | null>,
): string {
  const meta: TableMetaLine = Array.isArray(colWidthsOrMeta) || colWidthsOrMeta == null
    ? { colWidths: colWidthsOrMeta, rowHeights }
    : colWidthsOrMeta
  const mods: string[] = []
  if (meta.tableStyle != null && BP_TABLE_STYLE_LABEL[meta.tableStyle] != null) {
    mods.push('框线=' + BP_TABLE_STYLE_LABEL[meta.tableStyle])
  }
  if (meta.fontSize != null && Number.isFinite(meta.fontSize) && meta.fontSize >= 5 && meta.fontSize <= 72) {
    mods.push('字号=' + String(Math.round(meta.fontSize * 10) / 10) + 'pt')
  }
  if (meta.colWidths != null && meta.colWidths.length > 0) {
    mods.push('列宽=' + meta.colWidths.map((w) => String(Math.round(w * 100) / 100)).join(','))
  }
  if (meta.rowHeights != null && meta.rowHeights.some((h) => h != null && h > 0)) {
    mods.push('行高=' + meta.rowHeights.map((h) => (h != null && h > 0 ? String(Math.round(h * 10) / 10) : '0')).join(','))
  }
  const formulaJson = serializeFormulaMapJson(meta.formulas)
  if (formulaJson !== '') {
    mods.push('公式=' + formulaJson)
  }
  return mods.length > 0 ? '<!-- 表格|' + mods.join('|') + ' -->' : ''
}

export function parseEditableBlocks(rawText: string): EditableBlock[] {
  if (rawText === '') return []
  const lines = splitLinesWithOffsets(rawText)
  const out: EditableBlock[] = []
  let seq = 0
  const nextId = (kind: string): string => kind + '-' + String(seq++)

  let paraStartIdx = -1
  let paraEndIdx = -1
  type PendingBlockFmt = {
    start: number
    font?: string
    size?: number
    align?: BlockTextAlign
    firstLineIndent?: number
    lineSpacing?: number
    color?: string
  }
  let pendingFmt: PendingBlockFmt | null = null
  const hasBlockFmtFields = (p: ReturnType<typeof parseBlockStyleDirective>): boolean =>
    p.font != null || p.size != null || p.align != null || p.firstLineIndent != null || p.lineSpacing != null || p.color != null
  const stashPendingFmt = (p: ReturnType<typeof parseBlockStyleDirective>, start: number): void => {
    if (!hasBlockFmtFields(p)) return
    pendingFmt = {
      ...(pendingFmt ?? { start }),
      ...(p.font != null ? { font: p.font } : {}),
      ...(p.size != null ? { size: p.size } : {}),
      ...(p.align != null ? { align: p.align } : {}),
      ...(p.firstLineIndent != null ? { firstLineIndent: p.firstLineIndent } : {}),
      ...(p.lineSpacing != null ? { lineSpacing: p.lineSpacing } : {}),
      ...(p.color != null ? { color: p.color } : {}),
    }
  }
  const consumeBlockFmt = (p: ReturnType<typeof parseBlockStyleDirective>, fallbackStart: number, includeIndent: boolean) => {
    const start = pendingFmt != null ? pendingFmt.start : fallbackStart
    const font = p.font ?? pendingFmt?.font
    const size = p.size ?? pendingFmt?.size
    const align = p.align ?? pendingFmt?.align
    const firstLineIndent = includeIndent ? (p.firstLineIndent ?? pendingFmt?.firstLineIndent) : undefined
    const lineSpacing = p.lineSpacing ?? pendingFmt?.lineSpacing
    const color = p.color ?? pendingFmt?.color
    pendingFmt = null
    return {
      start,
      style: {
        ...(font != null ? { font } : {}),
        ...(size != null ? { size } : {}),
        ...(align != null ? { align } : {}),
        ...(firstLineIndent != null ? { firstLineIndent } : {}),
        ...(lineSpacing != null ? { lineSpacing } : {}),
        ...(color != null ? { color } : {}),
      },
    }
  }
  const STANDALONE_FMT_RE = /^<!--\s*(?:fmt|style):\s*[^>]+?\s*-->$/i

  const flushParagraph = (): void => {
    if (paraStartIdx < 0 || paraEndIdx < paraStartIdx) {
      paraStartIdx = -1
      paraEndIdx = -1
      return
    }
    const start = lines[paraStartIdx].start
    const end = lines[paraEndIdx].end
    const bodyRaw = rawText.slice(start, end)
    paraStartIdx = -1
    paraEndIdx = -1
    if (bodyRaw.trim() !== '') {
      const parsed = parseBlockStyleDirective(bodyRaw)
      if (parsed.text.trim() === '' && STANDALONE_FMT_RE.test(bodyRaw.trim())) {
        stashPendingFmt(parsed, start)
        return
      }
      const { start: effStart, style } = consumeBlockFmt(parsed, start, true)
      out.push({ kind: 'paragraph', id: nextId('p'), start: effStart, end, raw: rawText.slice(effStart, end), text: parsed.text, ...style })
    }
  }

  for (let i = 0; i < lines.length; i += 1) {
    const span = lines[i]
    const line = span.text

    // 1. 代码围栏
    const fenceOpen = /^\s{0,3}(`{3,}|~{3,})(.*)$/.exec(line)
    if (fenceOpen != null) {
      flushParagraph()
      pendingFmt = null
      const fenceMark = fenceOpen[1]
      const fenceChar = fenceMark[0]
      const lang = fenceOpen[2].trim()
      const closeRe = new RegExp('^\\s{0,3}' + fenceChar + '{' + String(fenceMark.length) + ',}\\s*$')
      let j = i + 1
      const innerLines: string[] = []
      while (j < lines.length && !closeRe.test(lines[j].text)) {
        innerLines.push(lines[j].text)
        j += 1
      }
      const endLineIdx = j < lines.length ? j : lines.length - 1
      const start = lines[i].start
      const end = lines[endLineIdx].end
      out.push({
        kind: 'code',
        id: nextId('code'),
        start,
        end,
        raw: rawText.slice(start, end),
        fence: fenceMark,
        lang,
        text: innerLines.join('\n'),
      })
      i = endLineIdx
      continue
    }

    // 2. 空行
    if (line.trim() === '') {
      flushParagraph()
      continue
    }

    // 2.5 分页符与页面方向切换注释（<!-- pagebreak --> / <!-- orientation: landscape|portrait -->）
    const trimmedDir = line.trim()
    if (/^<!--\s*pagebreak\s*-->$/i.test(trimmedDir)) {
      flushParagraph()
      pendingFmt = null
      out.push({
        kind: 'pagebreak',
        id: nextId('pb'),
        start: span.start,
        end: span.end,
        raw: rawText.slice(span.start, span.end),
      })
      continue
    }
    const orientMatch = parseSectionDirectiveComment(trimmedDir)
    if (orientMatch != null) {
      flushParagraph()
      pendingFmt = null
      out.push({
        kind: 'orientation',
        id: nextId('ori'),
        start: span.start,
        end: span.end,
        raw: rawText.slice(span.start, span.end),
        orientation: orientMatch.orientation,
        ...(orientMatch.paperSize != null ? { paperSize: orientMatch.paperSize } : {}),
      })
      continue
    }

    // 2.6 正文 AI 生成块（`<!-- ai-block: ... --> ... <!-- /ai-block -->` 或单行 `{{ai:...}}`）
    const aiHead = parseBodyAiBlockHeader(trimmedDir)
    if (aiHead != null) {
      flushParagraph()
      pendingFmt = null
      let endIdx = i
      const bodyLines: string[] = []
      let foundEnd = false
      for (let j = i + 1; j < lines.length; j += 1) {
        if (BODY_AI_BLOCK_END_RE.test(lines[j].text.trim())) {
          endIdx = j
          foundEnd = true
          break
        }
        bodyLines.push(lines[j].text)
      }
      if (foundEnd) {
        const start = span.start
        const end = lines[endIdx].end
        out.push({
          kind: 'ai',
          id: nextId('ai'),
          start,
          end,
          raw: rawText.slice(start, end),
          aiKey: aiHead.aiKey,
          prompt: aiHead.prompt,
          deps: aiHead.deps,
          text: bodyLines.join('\n').replace(/^\r?\n+|\r?\n+$/g, ''),
          ...(aiHead.font != null ? { font: aiHead.font } : {}),
          ...(aiHead.size != null ? { size: aiHead.size } : {}),
          ...(aiHead.align != null ? { align: aiHead.align } : {}),
          ...(aiHead.firstLineIndent != null ? { firstLineIndent: aiHead.firstLineIndent } : {}),
          ...(aiHead.lineSpacing != null ? { lineSpacing: aiHead.lineSpacing } : {}),
          ...(aiHead.color != null ? { color: aiHead.color } : {}),
        })
        i = endIdx
        continue
      }
    }

    // 3. 独占一行的图片（支持行首或紧邻前一行独立 `<!-- fmt/style: width=N; align=...; rotate=N -->`）
    const imgFmtParsed = parseBlockStyleDirective(line)
    const aiTok = parseBodyAiToken(imgFmtParsed.text)
    if (aiTok != null) {
      flushParagraph()
      const { start: effStart, style } = consumeBlockFmt(imgFmtParsed, span.start, true)
      out.push({
        kind: 'ai',
        id: nextId('ai'),
        start: effStart,
        end: span.end,
        raw: rawText.slice(effStart, span.end),
        aiKey: aiTok.aiKey,
        prompt: aiTok.prompt,
        deps: aiTok.deps,
        text: '',
        ...style,
      })
      continue
    }
    const imgFmtAlign = imgFmtParsed.align === 'left' || imgFmtParsed.align === 'center' || imgFmtParsed.align === 'right'
      ? imgFmtParsed.align
      : undefined
    if (
      imgFmtParsed.text.trim() === ''
      && (imgFmtParsed.rotate != null || imgFmtParsed.width != null || imgFmtAlign != null)
      && i + 1 < lines.length
    ) {
      const nextIm = /^ {0,3}!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)\s*$/.exec(lines[i + 1].text)
      if (nextIm != null) {
        flushParagraph()
        pendingFmt = null
        const start = span.start
        const end = lines[i + 1].end
        out.push({
          kind: 'image',
          id: nextId('img'),
          start,
          end,
          raw: rawText.slice(start, end),
          alt: nextIm[1],
          path: nextIm[2],
          ...(imgFmtParsed.rotate != null ? { rotate: imgFmtParsed.rotate } : {}),
          ...(imgFmtParsed.width != null ? { width: imgFmtParsed.width } : {}),
          ...(imgFmtAlign != null ? { align: imgFmtAlign } : {}),
        })
        i += 1
        continue
      }
    }
    const im = /^ {0,3}!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)\s*$/.exec(imgFmtParsed.text)
    if (im != null) {
      flushParagraph()
      pendingFmt = null
      out.push({
        kind: 'image',
        id: nextId('img'),
        start: span.start,
        end: span.end,
        raw: rawText.slice(span.start, span.end),
        alt: im[1],
        path: im[2],
        ...(imgFmtParsed.rotate != null ? { rotate: imgFmtParsed.rotate } : {}),
        ...(imgFmtParsed.width != null ? { width: imgFmtParsed.width } : {}),
        ...(imgFmtAlign != null ? { align: imgFmtAlign } : {}),
      })
      continue
    }
    // 3.5 独占一行的 `<!-- fmt: ... -->`（不生成空段落，统一挂起到紧随其后的下一段正文或标题）
    if (imgFmtParsed.text.trim() === '' && STANDALONE_FMT_RE.test(trimmedDir)) {
      flushParagraph()
      stashPendingFmt(imgFmtParsed, span.start)
      continue
    }

    // 3.6 显式空段 / 纯空格段（`<!-- blank -->` 及其后可选同行纯空格，支持同行 `<!-- fmt: ... -->` 或承接独立 `pendingFmt`）
    const blankSpaces = parseBlankParagraphMarker(imgFmtParsed.text)
    if (blankSpaces != null) {
      flushParagraph()
      const { start: effStart, style } = consumeBlockFmt(imgFmtParsed, span.start, true)
      out.push({ kind: 'paragraph', id: nextId('p'), start: effStart, end: span.end, raw: rawText.slice(effStart, span.end), text: blankSpaces, ...style })
      continue
    }

    // 4. 题注标记独占一行（〖表〗…〖/表〗 / 〖图〗…〖/图〗 及方括号别名）
    const cap = /^[【〖](表|图)[】〗]([\s\S]*?)[【〖][\/／]\1[】〗]$/.exec(line.trim())
    if (cap != null) {
      flushParagraph()
      pendingFmt = null
      out.push({
        kind: 'caption',
        id: nextId('cap'),
        start: span.start,
        end: span.end,
        raw: rawText.slice(span.start, span.end),
        tag: cap[1] as '表' | '图',
        text: cap[2].trim(),
      })
      continue
    }

    // 5. 标题
    const hm = /^ {0,3}(#{1,9})\s+(.+?)\s*#*\s*$/.exec(line)
    if (hm != null) {
      flushParagraph()
      const parsed = parseBlockStyleDirective(hm[2])
      const { start: effStart, style } = consumeBlockFmt(parsed, span.start, false)
      out.push({ kind: 'heading', id: nextId('h'), start: effStart, end: span.end, raw: rawText.slice(effStart, span.end), level: hm[1].length, text: parsed.text, ...style })
      continue
    }

    // 6. GFM 管道表（支持前置可选 `【表格|列宽=...|行高=...】` 元信息行）
    const tblMeta = parseTableMetaLine(line)
    const hasMetaTable = tblMeta != null && i + 1 < lines.length && isTableAt(lines, i + 1)
    if (hasMetaTable || isTableAt(lines, i)) {
      flushParagraph()
      pendingFmt = null
      const tIdx = hasMetaTable ? i + 1 : i
      const headerRaw = splitPipeRow(lines[tIdx].text)
      const sepRaw = splitPipeRow(lines[tIdx + 1].text)
      const dataRaw: string[][] = []
      let j = tIdx + 2
      while (j < lines.length && lines[j].text.trim() !== '' && lines[j].text.includes('|')) {
        dataRaw.push(splitPipeRow(lines[j].text))
        j += 1
      }
      const endLineIdx = j - 1
      let colCount = Math.max(headerRaw.length, sepRaw.length, 1)
      for (const r of dataRaw) {
        if (r.length > colCount) colCount = r.length
      }
      const headers: string[] = []
      for (let c = 0; c < colCount; c += 1) headers.push(unescapeCell(headerRaw[c] ?? ''))
      const aligns = parseMdAligns(sepRaw, colCount)
      const colAligns = parsePreviewColAligns(sepRaw, colCount)
      const rows = dataRaw.map((r) => {
        const padded: string[] = []
        for (let c = 0; c < colCount; c += 1) padded.push(unescapeCell(r[c] ?? ''))
        return padded
      })
      const rawRows: string[][] = [headerRaw, ...dataRaw]
      const start = lines[i].start
      const end = lines[endLineIdx].end
      out.push({
        kind: 'table',
        id: nextId('tbl'),
        start,
        end,
        raw: rawText.slice(start, end),
        headers,
        aligns,
        rows,
        rawRows,
        ...(colAligns != null ? { colAligns } : {}),
        ...(hasMetaTable && tblMeta.tableStyle != null ? { tableStyle: tblMeta.tableStyle } : {}),
        ...(hasMetaTable && tblMeta.fontSize != null ? { fontSize: tblMeta.fontSize } : {}),
        ...(hasMetaTable && tblMeta.colWidths != null ? { colWidths: tblMeta.colWidths } : {}),
        ...(hasMetaTable && tblMeta.rowHeights != null ? { rowHeights: tblMeta.rowHeights } : {}),
        ...(hasMetaTable && tblMeta.formulas != null ? { formulas: tblMeta.formulas } : {}),
      })
      i = endLineIdx
      continue
    }

    // 7. 【待确认】开头段落（独立成块，避免编辑普通正文时被误删或吞并）
    if (PENDING_TIP_LINE_RE.test(line)) {
      flushParagraph()
      pendingFmt = null
      out.push({
        kind: 'pendingTip',
        id: nextId('tip'),
        start: span.start,
        end: span.end,
        raw: rawText.slice(span.start, span.end),
        text: rawText.slice(span.start, span.end),
      })
      continue
    }

    // 8. 普通正文段落
    if (paraStartIdx < 0) paraStartIdx = i
    paraEndIdx = i
  }

  flushParagraph()
  return out
}

function isSafePatchedBlock(nb: EditableBlock): boolean {
  if (nb.kind === 'code') {
    const codeLines = splitLinesWithOffsets(nb.raw)
    if (codeLines.length < 2) return false
    const closeRe = new RegExp('^\\s{0,3}' + nb.fence[0] + '{' + String(nb.fence.length) + ',}\\s*$')
    if (!closeRe.test(codeLines[codeLines.length - 1].text)) return false
  }
  if (nb.kind === 'paragraph') {
    const pLines = splitLinesWithOffsets(nb.raw)
    if (parseTableMetaLine(pLines[pLines.length - 1]?.text ?? '') != null) return false
  }
  return true
}

function assemblePatchedBlocks(
  prevBlocks: readonly EditableBlock[],
  replaceStartIdx: number,
  replaceEndIdx: number,
  insertedBlocks: readonly EditableBlock[],
  delta: number,
): EditableBlock[] {
  const nextBlocks: EditableBlock[] = new Array(replaceStartIdx + insertedBlocks.length + (prevBlocks.length - (replaceEndIdx + 1)))
  let outIdx = 0
  for (let i = 0; i < replaceStartIdx; i += 1) nextBlocks[outIdx++] = prevBlocks[i]
  for (let i = 0; i < insertedBlocks.length; i += 1) nextBlocks[outIdx++] = insertedBlocks[i]
  for (let i = replaceEndIdx + 1; i < prevBlocks.length; i += 1) {
    const cur = prevBlocks[i]
    nextBlocks[outIdx++] = delta === 0 ? cur : ({ ...cur, start: cur.start + delta, end: cur.end + delta } as EditableBlock)
  }
  return nextBlocks
}

/** 增量单块重解析：仅替换目标块切片并平移后续块偏移；不满足安全条件时返回 `null` 回退全量解析。 */
export function patchEditableBlocksIncremental(
  prevText: string,
  prevBlocks: readonly EditableBlock[],
  nextText: string,
  blockIdx: number,
  nextBlockRaw: string,
): EditableBlock[] | null {
  const b = blockIdx >= 0 && blockIdx < prevBlocks.length ? prevBlocks[blockIdx] : null
  if (b == null || nextBlockRaw === '' || b.kind === 'pagebreak' || b.kind === 'orientation') return null
  const oldLen = b.end - b.start
  if (oldLen !== b.raw.length || b.start < 0 || b.end > prevText.length) return null
  if (b.start > 0 && prevText[b.start - 1] !== '\n') return null
  if (b.end < prevText.length && prevText[b.end] !== '\n' && prevText[b.end] !== '\r') return null
  const delta = nextBlockRaw.length - oldLen
  if (nextText.length !== prevText.length + delta || !nextText.startsWith(nextBlockRaw, b.start)) return null
  if (prevText.slice(0, b.start) !== nextText.slice(0, b.start) || prevText.slice(b.end) !== nextText.slice(b.start + nextBlockRaw.length)) return null
  const partial = parseEditableBlocks(nextBlockRaw)
  if (partial.length !== 1) return null
  const nb = partial[0]
  if (nb.kind !== b.kind || nb.start !== 0 || nb.end !== nextBlockRaw.length || nb.raw !== nextBlockRaw) return null
  if (b.kind === 'heading' && (nb as EditableHeadingBlock).level !== b.level) return null
  if (b.kind === 'caption' && (nb as EditableCaptionBlock).tag !== b.tag) return null
  if (nb.kind !== 'ai' && nextBlockRaw.includes('<!--') && /<!--\s*ai-block\s*:/i.test(nextBlockRaw)) return null
  if (!isSafePatchedBlock(nb)) return null
  return assemblePatchedBlocks(prevBlocks, blockIdx, blockIdx, [{ ...nb, id: b.id, start: b.start, end: b.start + nextBlockRaw.length } as EditableBlock], delta)
}

/** 增量结构补丁（拆段/合并/插段/删块）：仅局部重解析替换区间，保留前序引用与后续块稳定 `id`；越界或不安全时返回 `null`。 */
export function patchEditableBlocksStructural(
  prevText: string,
  prevBlocks: readonly EditableBlock[],
  nextText: string,
  replaceStartIdx: number,
  replaceEndIdx: number,
  nextSliceRaw: string,
  allocId: (kindPrefix: string) => string,
): EditableBlock[] | null {
  if (replaceStartIdx < 0 || replaceEndIdx < replaceStartIdx || replaceEndIdx >= prevBlocks.length) return null
  for (let i = replaceStartIdx; i <= replaceEndIdx; i += 1) {
    const blk = prevBlocks[i]
    if (blk == null || blk.kind === 'pagebreak' || blk.kind === 'orientation' || blk.kind === 'ai') return null
    if (blk.start < 0 || blk.end < blk.start || blk.end > prevText.length || blk.end - blk.start !== blk.raw.length) return null
  }
  const firstOld = prevBlocks[replaceStartIdx]
  const lastOld = prevBlocks[replaceEndIdx]
  const hasPrev = replaceStartIdx > 0
  const hasNext = replaceEndIdx + 1 < prevBlocks.length
  const prevBoundary = hasPrev ? prevBlocks[replaceStartIdx - 1].end : 0
  const nextBoundary = hasNext ? prevBlocks[replaceEndIdx + 1].start : prevText.length
  if (prevBoundary > firstOld.start || nextBoundary < lastOld.end) return null
  if (hasPrev && prevText[prevBoundary] !== '\n' && prevText[prevBoundary] !== '\r') return null
  if (hasNext && prevText[nextBoundary - 1] !== '\n') return null
  const suffixLen = prevText.length - nextBoundary
  if (nextText.length < prevBoundary + suffixLen) return null
  if (prevText.slice(0, prevBoundary) !== nextText.slice(0, prevBoundary) || prevText.slice(nextBoundary) !== nextText.slice(nextText.length - suffixLen)) return null

  const exactMatch = nextText.length === prevText.length - (lastOld.end - firstOld.start) + nextSliceRaw.length
    && nextText.startsWith(nextSliceRaw, firstOld.start)
    && prevText.slice(0, firstOld.start) === nextText.slice(0, firstOld.start)
    && prevText.slice(lastOld.end) === nextText.slice(firstOld.start + nextSliceRaw.length)
  const nextSpan = nextText.slice(prevBoundary, nextText.length - suffixLen)
  const blankLineRe = /\r?\n[ \t]*\r?\n/
  let parseTarget: string
  let baseOffset: number
  if (exactMatch) {
    parseTarget = nextSliceRaw
    baseOffset = firstOld.start
    const leadGap = prevText.slice(prevBoundary, firstOld.start) + (nextSliceRaw.match(/^(?:[ \t]*\r?\n)*/)?.[0] ?? '')
    const trailGap = (nextSliceRaw.match(/(?:\r?\n[ \t]*)*$/)?.[0] ?? '') + prevText.slice(lastOld.end, nextBoundary)
    if (nextSliceRaw.trim() === '') {
      if (hasPrev && hasNext && !blankLineRe.test(nextSpan)) return null
    } else if ((hasPrev && !blankLineRe.test(leadGap)) || (hasNext && !blankLineRe.test(trailGap))) {
      return null
    }
  } else {
    if (nextSpan.trim() !== nextSliceRaw.trim()) return null
    parseTarget = nextSpan
    baseOffset = prevBoundary
    if (nextSpan.trim() === '') {
      if ((hasPrev && hasNext && !blankLineRe.test(nextSpan)) || (!hasPrev && hasNext && nextSpan !== '' && !nextSpan.endsWith('\n'))) return null
    } else if ((hasPrev && !/^\r?\n[ \t]*\r?\n/.test(nextSpan)) || (hasNext && !/\r?\n[ \t]*\r?\n$/.test(nextSpan))) {
      return null
    }
  }
  if (parseTarget.includes('<!--') && /<!--\s*(?:ai-block\s*:|pagebreak\b|orientation\b)/i.test(parseTarget)) return null
  const partial = parseTarget.trim() === '' ? [] : parseEditableBlocks(parseTarget)
  for (const nb of partial) {
    if (nb.kind === 'pagebreak' || nb.kind === 'orientation' || nb.kind === 'ai' || !isSafePatchedBlock(nb)) return null
  }
  let reusedFirstOldId = false
  const insertedBlocks: EditableBlock[] = partial.map((nb, idx) => {
    const prefix = nb.id.split('-')[0] || 'p'
    let id: string
    if (idx === 0 && nb.kind === firstOld.kind) { id = firstOld.id; reusedFirstOldId = true }
    else if (!reusedFirstOldId && idx === partial.length - 1 && nb.kind === firstOld.kind && nb.raw === firstOld.raw) { id = firstOld.id; reusedFirstOldId = true }
    else id = allocId(prefix)
    return { ...nb, id, start: nb.start + baseOffset, end: nb.end + baseOffset } as EditableBlock
  })
  return assemblePatchedBlocks(prevBlocks, replaceStartIdx, replaceEndIdx, insertedBlocks, nextText.length - prevText.length)
}

/** 检测文本主换行符（兼容 CRLF 与 LF） */
function detectEol(raw: string): string {
  return raw.includes('\r\n') ? '\r\n' : '\n'
}

/** 精确替换目标块切片 `[block.start, block.end]`，其余文本与空行 100% 原样保留 */
export function replaceBlockSlice(
  raw: string,
  block: Pick<EditableBlockBase, 'start' | 'end'>,
  nextMarkdown: string,
): string {
  return raw.slice(0, block.start) + nextMarkdown + raw.slice(block.end)
}

/** 在目标块后插入新块（`block == null` 时追加到文末或写入空文档），保证段落间单空行且不破坏其它区间 */
export function insertBlockAfter(
  raw: string,
  block: Pick<EditableBlockBase, 'start' | 'end'> | null,
  newMarkdown: string,
): string {
  const eol = detectEol(raw)
  const payload = eol === '\r\n' ? newMarkdown.replace(/\r?\n/g, '\r\n') : newMarkdown
  if (block == null) {
    if (raw.trim() === '') return payload
    const trimmedEnd = raw.replace(/(?:\r?\n)+$/, '')
    return trimmedEnd + eol + eol + payload
  }
  const before = raw.slice(0, block.end)
  const after = raw.slice(block.end)
  const lead = eol + eol
  if (after === '') return before + lead + payload
  if (/^\r?\n\r?\n/.test(after)) return before + lead + payload + after
  if (/^\r?\n/.test(after)) return before + lead + payload + eol + after
  return before + lead + payload + eol + eol + after
}

function wrapSliceWithDirectives(
  src: string,
  start: number,
  end: number,
  beforeDirective: string,
  afterDirective?: string,
): string {
  const eol = detectEol(src)
  const sep = eol + eol
  const norm = (s: string): string => (eol === '\r\n' ? s.trim().replace(/\r?\n/g, '\r\n') : s.trim().replace(/\r?\n/g, '\n'))
  const beforeDir = norm(beforeDirective)
  const afterDir = norm(afterDirective ?? '')

  const rawPrefix = src.slice(0, start)
  const target = src.slice(start, end)
  const rawSuffix = src.slice(end)

  let left = rawPrefix
  if (beforeDir !== '' && !rawPrefix.trimEnd().endsWith(beforeDir)) {
    const trimmedPrefix = rawPrefix.replace(/(?:\r?\n)+$/, '')
    left = trimmedPrefix === '' ? (beforeDir + sep) : (trimmedPrefix + sep + beforeDir + sep)
  }

  let right = rawSuffix
  if (afterDir !== '' && !rawSuffix.trimStart().startsWith(afterDir)) {
    const trimmedSuffix = rawSuffix.replace(/^(?:\r?\n)+/, '')
    right = trimmedSuffix === '' ? (sep + afterDir) : (sep + afterDir + sep + trimmedSuffix)
  }

  return left + target + right
}

/**
 * 在目标块前后成对插入分节/分页指令（例如宽表/大图前切横向、后恢复纵向），
 * 自动规避多余空行与相邻重复指令。
 */
export function wrapBlockWithDirectives(
  src: string,
  block: EditableBlock,
  beforeDirective: string,
  afterDirective?: string,
): string {
  return wrapSliceWithDirectives(src, block.start, block.end, beforeDirective, afterDirective)
}

/**
 * 计算图表与紧邻题注的联动包裹区间，避免分页符/分节符把表注与表格、图注与图片拆散：
 * - `table` 块前紧邻 `〖表〗` 题注时，将起点前移包含表注；
 * - `image` 块前/后紧邻 `〖图〗` 题注时，将起止范围扩展包含对应图注。
 */
export function resolveCaptionLinkedBlockRange(
  blocks: readonly EditableBlock[],
  idx: number,
): { startIdx: number; endIdx: number } {
  let startIdx = idx
  let endIdx = idx
  const target = blocks[idx]
  if (target == null) return { startIdx, endIdx }
  if (target.kind === 'table') {
    const prev = idx > 0 ? blocks[idx - 1] : null
    if (prev != null && prev.kind === 'caption' && prev.tag === '表') {
      startIdx = idx - 1
    }
  } else if (target.kind === 'image') {
    const prev = idx > 0 ? blocks[idx - 1] : null
    if (prev != null && prev.kind === 'caption' && prev.tag === '图') {
      startIdx = idx - 1
    }
    const next = idx + 1 < blocks.length ? blocks[idx + 1] : null
    if (next != null && next.kind === 'caption' && next.tag === '图') {
      endIdx = idx + 1
    }
  }
  return { startIdx, endIdx }
}

/**
 * 按块下标闭区间 `[startIdx, endIdx]` 成对包裹分节/分页指令（供图表+题注联动包裹等场景使用）。
 */
export function wrapBlockRangeWithDirectives(
  src: string,
  blocks: readonly EditableBlock[],
  startIdx: number,
  endIdx: number,
  beforeDirective: string,
  afterDirective?: string,
): string {
  if (startIdx < 0 || endIdx < startIdx || endIdx >= blocks.length) return src
  return wrapSliceWithDirectives(src, blocks[startIdx].start, blocks[endIdx].end, beforeDirective, afterDirective)
}

/**
 * 静态预览右键分节/分页指令的纯函数核心：
 * - `isNodeHeading === true`：在节点 Markdown 开头插入 `beforeDir`（有 `afterDir` 时末尾补齐），并精确去重；
 * - 指定有效 `blockIdx`：直接定位 `blocks[blockIdx]` 并联动保护表注/图注，避免误匹配重复文本段落或遗漏表/图块。
 */
export function applyStaticBlockDirective(
  src: string,
  opts: {
    beforeDir: string
    afterDir?: string
    isNodeHeading?: boolean
    blockIdx?: number | null
  },
): { md: string; changed: boolean } {
  const eol = detectEol(src)
  const sep = eol + eol
  const norm = (s: string): string => (eol === '\r\n' ? s.trim().replace(/\r?\n/g, '\r\n') : s.trim().replace(/\r?\n/g, '\n'))

  if (opts.isNodeHeading === true) {
    const beforeDir = norm(opts.beforeDir)
    const afterDir = norm(opts.afterDir ?? '')
    const trimmed = src.trim()
    if (trimmed === '') {
      if (beforeDir === '') return { md: src, changed: false }
      const nextMd = afterDir !== '' && afterDir !== beforeDir ? beforeDir + sep + afterDir : beforeDir
      return { md: nextMd, changed: nextMd !== src }
    }
    const needBefore = beforeDir !== '' && !trimmed.startsWith(beforeDir)
    const needAfter = afterDir !== '' && !trimmed.endsWith(afterDir)
    if (!needBefore && !needAfter) return { md: src, changed: false }
    const nextMd = (needBefore ? beforeDir + sep : '') + trimmed + (needAfter ? sep + afterDir : '')
    return { md: nextMd, changed: nextMd !== src }
  }

  if (opts.blockIdx != null) {
    const blocks = parseEditableBlocks(src)
    if (opts.blockIdx >= 0 && opts.blockIdx < blocks.length) {
      const { startIdx, endIdx } = resolveCaptionLinkedBlockRange(blocks, opts.blockIdx)
      const nextMd = wrapBlockRangeWithDirectives(src, blocks, startIdx, endIdx, opts.beforeDir, opts.afterDir)
      return { md: nextMd, changed: nextMd !== src }
    }
  }

  return { md: src, changed: false }
}

/**
 * 将段落按选区前/中/后三段 Markdown 拆分为带块级样式与成对分节/分页指令的新片段：
 *  - 有选中内容（`selectedMd.trim() !== ''`）：在选中内容前后成对插入 `beforeDirective` 与 `afterDirective`，首尾空段自动省略；
 *  - 无选中内容（纯光标）：退化为光标处单点插入 `beforeDirective`；
 *  - 完整保留 `font / size / align / firstLineIndent / lineSpacing / color` 与行内富文本格式。
 */
export function splitParagraphWithDirectives(
  style: BlockStyleMeta,
  beforeMd: string,
  selectedMd: string,
  afterMd: string,
  beforeDirective: string,
  afterDirective?: string,
  eol = '\n',
  afterStyle?: BlockStyleMeta,
): string {
  const sep = eol + eol
  const b = beforeMd.trim()
  const s = selectedMd.trim()
  const a = afterMd.trim()
  const bDir = beforeDirective.trim()
  const aDir = (afterDirective ?? '').trim()
  const tailStyle = afterStyle ?? style

  const parts: string[] = []
  if (s !== '') {
    if (b !== '') parts.push(formatBlockWithStyle(b, style))
    if (bDir !== '') parts.push(bDir)
    parts.push(formatBlockWithStyle(s, style))
    if (aDir !== '') parts.push(aDir)
    if (a !== '') parts.push(formatBlockWithStyle(a, tailStyle))
    return parts.join(sep)
  }
  if (b !== '') parts.push(formatBlockWithStyle(b, style))
  if (bDir !== '') parts.push(bDir)
  if (a !== '') parts.push(formatBlockWithStyle(a, tailStyle))
  return parts.join(sep)
}

/** 精确删除目标块切片，同时平滑处理相邻空行（不留三连空行、不把前后两块黏在一起） */
export function deleteBlockSlice(
  raw: string,
  block: Pick<EditableBlockBase, 'start' | 'end'>,
): string {
  const before = raw.slice(0, block.start)
  const after = raw.slice(block.end)
  if (before === '') return after.replace(/^(?:\r?\n)+/, '')
  if (after === '') return before.replace(/(?:\r?\n)+$/, '')
  if (/\r?\n\r?\n$/.test(before)) return before + after.replace(/^(?:\r?\n){1,2}/, '')
  if (/\r?\n$/.test(before)) return before + after.replace(/^\r?\n/, '')
  return before + after
}

/** 段内插入分页/分节符拆分后记录的前后半段指纹 */
export interface SplitOriginRecord {
  beforeTrim: string
  afterTrim: string
}

const SENTENCE_END_PUNCT_RE = /[。！？.!?;；]$/

function stripZhuInlineMarkers(s: string): string {
  return s
    .replace(/〖\/?(?:粗|色(?::#[0-9a-fA-F]{3,6})?)〗/g, '')
    .replace(/【\/?粗】/g, '')
}

/** 计算段落行内 Markdown 渲染后的可见纯文本长度（用于合并段落后精准定位光标） */
export function visibleInlineTextLength(md: string): number {
  return stripZhuInlineMarkers(stripInlineFormatMd(md)).length
}

/** 判断段落文本末尾是否以句末终结标点（[。！？.!?;；]）结尾（忽略尾随行内格式闭合标记） */
export function endsWithSentencePunct(text: string): boolean {
  const plain = stripZhuInlineMarkers(stripInlineFormatMd(text)).trimEnd()
  return SENTENCE_END_PUNCT_RE.test(plain)
}

function paragraphStyleOf(b: EditableParagraphBlock): {
  font?: string
  size?: number
  align?: BlockTextAlign
  firstLineIndent?: number
  lineSpacing?: number
  color?: string
} {
  return {
    font: b.font,
    size: b.size,
    align: b.align,
    firstLineIndent: b.firstLineIndent,
    lineSpacing: b.lineSpacing,
    color: b.color,
  }
}

/**
 * 删除分页/页面方向指令块时的智能回合并：
 * - 若前后块同为 paragraph，且满足：① 命中段内拆分指纹 splitOrigins，或 ② 前段不以句末终结标点结尾，
 *   则将 prev + block + next 三块原地无损合回单一段落（保留前段块级样式与行内富文本）；
 * - 若前后本就是两段独立完整段落，则只删指令块、保持原有两段不误合并。
 */
export function removeDirectiveBlockSmart(
  raw: string,
  blocks: ReadonlyArray<EditableBlock>,
  idx: number,
  splitOrigins?: ReadonlyArray<SplitOriginRecord>,
): { next: string; merged: boolean; consumedOriginIdx: number; joinTextOffset: number } {
  const block = blocks[idx]
  if (block == null) return { next: raw, merged: false, consumedOriginIdx: -1, joinTextOffset: 0 }
  if (block.kind !== 'pagebreak' && block.kind !== 'orientation') {
    return { next: deleteBlockSlice(raw, block), merged: false, consumedOriginIdx: -1, joinTextOffset: 0 }
  }
  const prev = blocks[idx - 1]
  const next = blocks[idx + 1]
  if (prev?.kind === 'paragraph' && next?.kind === 'paragraph') {
    const prevTrim = prev.text.trim()
    const nextTrim = next.text.trim()
    const originIdx = splitOrigins != null
      ? splitOrigins.findIndex((o) => o.beforeTrim === prevTrim && o.afterTrim === nextTrim)
      : -1
    const isSplitContIndent = next.firstLineIndent === 0 && prev.firstLineIndent !== 0
    if (originIdx >= 0 || !endsWithSentencePunct(prev.text) || isSplitContIndent) {
      const mergedMd = formatBlockWithStyle(prev.text + next.text, paragraphStyleOf(prev))
      return {
        next: raw.slice(0, prev.start) + mergedMd + raw.slice(next.end),
        merged: true,
        consumedOriginIdx: originIdx,
        joinTextOffset: visibleInlineTextLength(prev.text),
      }
    }
  }
  return { next: deleteBlockSlice(raw, block), merged: false, consumedOriginIdx: -1, joinTextOffset: 0 }
}

/**
 * 段首 Backspace 向前合并段落：将第 idx 个段落拼接到第 idx - 1 个段落末尾，
 * 保留前段块级样式与双边行内富文本，返回合并后的 Markdown 及拼接处可见文本偏移。
 */
export function mergeParagraphWithPrev(
  raw: string,
  blocks: ReadonlyArray<EditableBlock>,
  idx: number,
): { next: string; joinTextOffset: number; prevIdx: number } | null {
  if (idx <= 0 || idx >= blocks.length) return null
  const prev = blocks[idx - 1]
  const curr = blocks[idx]
  if (prev?.kind !== 'paragraph' || curr?.kind !== 'paragraph') return null
  const mergedMd = serializeParagraphBlock(prev.text + curr.text, paragraphStyleOf(prev))
  return {
    next: raw.slice(0, prev.start) + mergedMd + raw.slice(curr.end),
    joinTextOffset: visibleInlineTextLength(prev.text),
    prevIdx: idx - 1,
  }
}

/**
 * 正文段落 Enter 光标拆段（与 `mergeParagraphWithPrev` 对称）：
 * - 继承原段落的全部块级样式（font / size / align / firstLineIndent / lineSpacing / color）；
 * - 段中回车：拆成两段（`\n\n` 分隔），双边保留空格与样式；
 * - 段尾回车：在当前段后追加一个显式空段（`<!-- blank -->`）；
 * - 段首回车：在当前段前插入一个显式空段，原段顺移至 `idx + 1`；
 * - 空段回车：在当前空段后再追加一个显式空段。
 */
export function splitParagraphAtCaret(
  raw: string,
  blocks: ReadonlyArray<EditableBlock>,
  idx: number,
  beforeMd: string,
  afterMd: string,
): { next: string; nextBlockIdx: number; nextCaretOffset: number } | null {
  if (idx < 0 || idx >= blocks.length) return null
  const curr = blocks[idx]
  if (curr?.kind !== 'paragraph') return null
  const eol = detectEol(raw)
  const sep = eol + eol
  const style = paragraphStyleOf(curr)
  const firstMd = serializeParagraphBlock(beforeMd, style)
  const secondMd = serializeParagraphBlock(afterMd, style)
  return {
    next: replaceBlockSlice(raw, curr, firstMd + sep + secondMd),
    nextBlockIdx: idx + 1,
    nextCaretOffset: 0,
  }
}

/**
 * 正文段落多行纯文本粘贴切分：
 * - 按空行拆分段落，并保留连续多空行为显式空段（连续 k 个空行中第 1 个作段落分隔，其余 k - 1 个产出显式空段）；
 * - 纯空格行独立保留为纯空格段（带 `<!-- blank -->` 前缀），防止被后续空行分隔符吞掉；
 * - 首段前拼接 `beforeMd`、末段后拼接 `afterMd`，全部继承原块级样式。
 */
export function splitPastedParagraphs(
  raw: string,
  blocks: ReadonlyArray<EditableBlock>,
  idx: number,
  beforeMd: string,
  pastedText: string,
  afterMd: string,
): { next: string; nextBlockIdx: number; nextCaretOffset: number } | null {
  if (idx < 0 || idx >= blocks.length) return null
  const curr = blocks[idx]
  if (curr?.kind !== 'paragraph') return null
  const normalized = pastedText.replace(/\r\n?/g, '\n')
  const rawLines = normalized.split('\n')
  const paragraphs: string[] = []
  let curLines: string[] = []
  let i = 0
  while (i < rawLines.length) {
    const ln = rawLines[i]
    if (ln === '') {
      let emptyCount = 0
      while (i < rawLines.length && rawLines[i] === '') {
        emptyCount += 1
        i += 1
      }
      paragraphs.push(curLines.join('\n'))
      curLines = []
      // 连续 emptyCount 个空行：第 1 个仅作段落分隔，其余 emptyCount - 1 个各自保留为显式空段
      for (let k = 1; k < emptyCount; k += 1) {
        paragraphs.push('')
      }
      continue
    }
    if (ln.trim() === '') {
      // 纯空格行独立成段，避免与相邻文本混入或被视作普通空行吞掉
      if (curLines.length > 0) {
        paragraphs.push(curLines.join('\n'))
        curLines = []
      }
      paragraphs.push(ln)
      i += 1
      continue
    }
    curLines.push(ln)
    i += 1
  }
  paragraphs.push(curLines.join('\n'))

  // 合并首尾上下文，同时避免在单段内部残留未受控的连续空行
  if (paragraphs.length === 0) paragraphs.push('')
  const firstBefore = beforeMd.replace(/\r\n?/g, '\n')
  const lastAfter = afterMd.replace(/\r\n?/g, '\n')
  paragraphs[0] = firstBefore + paragraphs[0]
  const lastRawBeforeAfter = paragraphs[paragraphs.length - 1]
  const caretOffset = visibleInlineTextLength(lastRawBeforeAfter)
  paragraphs[paragraphs.length - 1] = lastRawBeforeAfter + lastAfter

  const eol = detectEol(raw)
  const sep = eol + eol
  const style = paragraphStyleOf(curr)
  const serialized = paragraphs.map((p) => serializeParagraphBlock(p, style)).join(sep)
  return {
    next: replaceBlockSlice(raw, curr, serialized),
    nextBlockIdx: idx + paragraphs.length - 1,
    nextCaretOffset: caretOffset,
  }
}

/**
 * 段落选区 `〖粗〗…〖/粗〗` 加粗/取消加粗切换（严禁插入 `**`）。
 * 支持两种取消情形：选区外侧紧贴 `〖粗〗…〖/粗〗`，或选区本身以 `〖粗〗` 开头且以 `〖/粗〗` 结尾。
 */
export function toggleZhuBold(
  text: string,
  selStart: number,
  selEnd: number,
  placeholder = '加粗文字',
): { next: string; start: number; end: number } {
  const open = '〖粗〗'
  const close = '〖/粗〗'
  const s = Math.max(0, Math.min(selStart, text.length))
  const e = Math.max(s, Math.min(selEnd, text.length))
  const sel = text.slice(s, e)

  // 情况 1：选区外侧已被包裹
  if (s >= open.length && text.slice(s - open.length, s) === open && text.slice(e, e + close.length) === close) {
    const next = text.slice(0, s - open.length) + sel + text.slice(e + close.length)
    return { next, start: s - open.length, end: e - open.length }
  }
  // 情况 2：选区本身包含起止标记
  if (sel.startsWith(open) && sel.endsWith(close) && sel.length >= open.length + close.length) {
    const inner = sel.slice(open.length, sel.length - close.length)
    const next = text.slice(0, s) + inner + text.slice(e)
    return { next, start: s, end: s + inner.length }
  }
  const inner = sel !== '' ? sel : placeholder
  const next = text.slice(0, s) + open + inner + close + text.slice(e)
  return { next, start: s + open.length, end: s + open.length + inner.length }
}

/** `domToInlineMd` 可接受的最小 DOM 节点形状（兼容浏览器 HTMLElement/Node 与单测轻量 mock） */
export interface InlineDomNode {
  nodeType: number
  nodeName?: string
  textContent?: string | null
  childNodes?: ArrayLike<InlineDomNode>
  color?: string
  getAttribute?(name: string): string | null
  style?: {
    fontWeight?: string
    fontStyle?: string
    textDecoration?: string
    textDecorationLine?: string
    color?: string
  } | null
}

interface InlineFmtCtx {
  bold: boolean
  italic: boolean
  underline: boolean
  strike: boolean
  color?: string
}

function normalizeDomColor(raw: string | null | undefined): string | null {
  if (raw == null) return null
  const s = raw.trim()
  if (s === '' || s === 'inherit' || s === 'initial' || s === 'currentcolor' || s === 'transparent') return null
  const hex3 = /^#?([0-9a-fA-F]{3})$/.exec(s)
  if (hex3 != null) {
    const h = hex3[1]
    return '#' + (h[0] + h[0] + h[1] + h[1] + h[2] + h[2]).toUpperCase()
  }
  const hex6 = /^#?([0-9a-fA-F]{6})$/.exec(s)
  if (hex6 != null) return '#' + hex6[1].toUpperCase()
  const rgb = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})(?:\s*,\s*[\d.]+)?\s*\)$/i.exec(s)
  if (rgb != null) {
    const toHex = (n: string): string => Math.max(0, Math.min(255, Number(n) || 0)).toString(16).padStart(2, '0').toUpperCase()
    return '#' + toHex(rgb[1]) + toHex(rgb[2]) + toHex(rgb[3])
  }
  return null
}

function isBoldStyle(fw: string | undefined): boolean {
  if (fw == null || fw === '') return false
  const s = fw.trim().toLowerCase()
  if (s === 'bold' || s === 'bolder') return true
  const n = Number(s)
  return Number.isFinite(n) && n >= 600
}

function hasDecoStyle(style: InlineDomNode['style'], token: string): boolean {
  if (style == null) return false
  const a = (style.textDecorationLine ?? '').toLowerCase()
  const b = (style.textDecoration ?? '').toLowerCase()
  return a.includes(token) || b.includes(token)
}

function isBlockTag(tag: string): boolean {
  return tag === 'DIV' || tag === 'P' || tag === 'LI'
}

function isOnlySingleBr(node: InlineDomNode): boolean {
  const kids = node.childNodes
  if (kids == null || kids.length !== 1) return false
  const first = kids[0]
  return first.nodeType === 1 && (first.nodeName ?? '').toUpperCase() === 'BR'
}

function serializeChildren(node: InlineDomNode, ctx: InlineFmtCtx): string {
  const kids = node.childNodes
  if (kids == null || kids.length === 0) {
    return node.nodeType === 3 ? (node.textContent ?? '').replace(/\u00a0/g, ' ').replace(/\u200b/g, '') : ''
  }
  let out = ''
  for (let i = 0; i < kids.length; i += 1) {
    const ch = kids[i]
    if (ch.nodeType === 3) {
      out += (ch.textContent ?? '').replace(/\u00a0/g, ' ').replace(/\u200b/g, '')
      continue
    }
    if (ch.nodeType !== 1) continue
    const tag = (ch.nodeName ?? '').toUpperCase()
    if (tag === 'BR') {
      // 跳过显式哨兵 <br data-sw-sentinel="1"> 或容器末尾浏览器自动补的哨兵 <br>
      if (typeof ch.getAttribute === 'function' && ch.getAttribute('data-sw-sentinel') === '1') continue
      if (i === kids.length - 1 && out !== '' && !out.endsWith('\n')) continue
      out += '\n'
      continue
    }
    if (isBlockTag(tag)) {
      if (out !== '' && !out.endsWith('\n')) out += '\n'
      if (isOnlySingleBr(ch)) {
        out += '\n'
      } else {
        out += serializeChildren(ch, ctx)
      }
      continue
    }
    const isSpan = tag === 'SPAN' || tag === 'FONT'
    const bold = tag === 'STRONG' || tag === 'B' || (isSpan && isBoldStyle(ch.style?.fontWeight))
    const italic = tag === 'EM' || tag === 'I' || (isSpan && /^(italic|oblique)$/i.test((ch.style?.fontStyle ?? '').trim()))
    const underline = tag === 'U' || (isSpan && hasDecoStyle(ch.style, 'underline'))
    const strike = tag === 'S' || tag === 'DEL' || tag === 'STRIKE' || (isSpan && hasDecoStyle(ch.style, 'line-through'))
    const ownColor = isSpan
      ? normalizeDomColor(ch.style?.color ?? (typeof ch.getAttribute === 'function' ? ch.getAttribute('color') : null) ?? ch.color)
      : null
    const effColor = ownColor ?? ctx.color

    const nextCtx: InlineFmtCtx = {
      bold: ctx.bold || bold,
      italic: ctx.italic || italic,
      underline: ctx.underline || underline,
      strike: ctx.strike || strike,
      ...(effColor != null ? { color: effColor } : {}),
    }
    let inner = serializeChildren(ch, nextCtx)
    if (inner.trim() === '') {
      out += inner
      continue
    }
    if (italic && !ctx.italic) inner = '*' + inner + '*'
    if (underline && !ctx.underline) inner = '<u>' + inner + '</u>'
    if (strike && !ctx.strike) inner = '~~' + inner + '~~'
    if (bold && !ctx.bold) inner = '**' + inner + '**'
    if (ownColor != null && ownColor !== ctx.color) inner = '〖色:' + ownColor + '〗' + inner + '〖/色〗'
    out += inner
  }
  return out
}

/**
 * 将 `contentEditable` 富文本 DOM 节点无损序列化为标准行内 Markdown：
 * `<strong>/<b>` → `**...**`，`<em>/<i>` → `*...*`，`<u>` → `<u>...</u>`，`<s>/<del>` → `~~...~~`。
 * 自动忽略祖先重复嵌套、空样式标签与浏览器哨兵 `<br>`，并合并紧邻同类标记。
 */
export function domToInlineMd(el: InlineDomNode | null | undefined): string {
  if (el == null) return ''
  const raw = serializeChildren(el, { bold: false, italic: false, underline: false, strike: false })
  return raw
    .replace(/\r\n/g, '\n')
    .replace(/\*\*\*\*/g, '')
    .replace(/<\/u><u>/g, '')
    .replace(/~~~~/g, '')
}

/**
 * 解析图片块对应的有效图注文本（与 `docgen.ts` 保持同一优先级）：
 * 1. 紧随其后的独立图题注块（`〖图〗…〖/图〗`）；
 * 2. 紧邻其前且未归属上一张图的独立图题注块；
 * 3. 仅识别相邻 `〖图〗…〖/图〗` 块，不回退到图片自身的 `alt` 文本。
 */
export function resolveImageBlockCaption(blocks: readonly EditableBlock[], idx: number): string {
  const blk = blocks[idx]
  if (blk == null || blk.kind !== 'image') return ''
  const next = blocks[idx + 1]
  if (next != null && next.kind === 'caption' && next.tag === '图' && next.text.trim() !== '') {
    return next.text.trim()
  }
  const prev = idx > 0 ? blocks[idx - 1] : null
  const prevPrev = idx > 1 ? blocks[idx - 2] : null
  if (prev != null && prev.kind === 'caption' && prev.tag === '图' && prevPrev?.kind !== 'image' && prev.text.trim() !== '') {
    return prev.text.trim()
  }
  return ''
}

/**
 * 解析表格块对应的有效表注文字：
 * 1. 优先取紧邻其前的独立表题注块（`〖表〗…〖/表〗`）；
 * 2. 否则取表格块自身的 `caption` 字段。
 */
export function resolveTableBlockCaption(blocks: readonly EditableBlock[], idx: number): string {
  const blk = blocks[idx]
  if (blk == null || blk.kind !== 'table') return ''
  const prev = idx > 0 ? blocks[idx - 1] : null
  if (prev != null && prev.kind === 'caption' && prev.tag === '表' && prev.text.trim() !== '') {
    return prev.text.trim()
  }
  return (blk.caption ?? '').trim()
}

export function formatStandaloneImageRuleLabel(rule: Pick<DocFormatImagePageRule, 'size' | 'orientation'>): string {
  const sizeTxt = rule.size === 'A3' ? 'A3' : 'A4'
  const oriTxt = rule.orientation === 'landscape' ? '横向' : '纵向'
  return `${sizeTxt} ${oriTxt} · 独立分页`
}

export const formatStandalonePageRuleLabel = formatStandaloneImageRuleLabel

export type ImagePageRuleMatcher = (
  caption: string | undefined,
  path: string | undefined,
) => DocFormatImagePageRule | null

export type TablePageRuleMatcher = (
  caption: string | undefined,
) => DocFormatImagePageRule | null

export interface SheetSeg<T = unknown> {
  paperSize: 'A4' | 'A3'
  orientation: 'portrait' | 'landscape'
  standaloneImage?: boolean
  standaloneKind?: 'image' | 'table'
  ruleLabel?: string
  divider: EditablePageBreakBlock | EditableOrientationBlock | null
  items: T[]
}

/**
 * 检测块序列中是否存在命中独立分页规则（`ownPage !== false`）的图片块或表格块。
 */
export function hasAutoPageRuleImageBlocks(
  blocks: readonly EditableBlock[],
  matchRule?: ImagePageRuleMatcher | null,
  matchTableRule?: TablePageRuleMatcher | null,
): boolean {
  if (matchRule == null && matchTableRule == null) return false
  for (let i = 0; i < blocks.length; i += 1) {
    const blk = blocks[i]
    if (blk.kind === 'image' && matchRule != null) {
      const caption = resolveImageBlockCaption(blocks, i)
      const matched = matchRule(caption, blk.path)
      if (matched != null && matched.ownPage !== false) return true
    } else if (blk.kind === 'table' && matchTableRule != null) {
      const caption = resolveTableBlockCaption(blocks, i)
      const matched = matchTableRule(caption)
      if (matched != null && matched.ownPage !== false) return true
    }
  }
  return false
}

export const hasAutoPageRuleBlocks = hasAutoPageRuleImageBlocks

/**
 * 将块序列拆分为多纸页渲染段（`SheetSeg`）：
 *  - 支持手工 `<!-- pagebreak -->` 与 `<!-- orientation: landscape|portrait -->`；
 *  - 支持格式库 `image.pageRules`（`ownPage !== false`）：命中规则的图片（含紧随其后的独立图题注）或表格（含紧邻前置的 `〖表〗` 题注）
 *    单独拆为对应纸张尺寸与方向的独立纸页，并在其后有其他内容块时自动新起一张恢复到先前方向（`curOri`）与基准尺寸（`basePaperSize`）的纸页。
 */
export function splitEditableBlocksIntoSheets<T = EditableBlock>(
  blocks: readonly EditableBlock[],
  options: {
    initialPaperSize?: 'A4' | 'A3'
    initialOrientation: 'portrait' | 'landscape'
    matchRule?: ImagePageRuleMatcher | null
    matchTableRule?: TablePageRuleMatcher | null
    mapItem?: (block: EditableBlock, index: number) => T
  },
): SheetSeg<T>[] {
  const mapItem = options.mapItem ?? ((blk: EditableBlock) => blk as unknown as T)
  const matchRule = options.matchRule ?? null
  const matchTableRule = options.matchTableRule ?? null
  const basePaperSize: 'A4' | 'A3' = options.initialPaperSize === 'A3' ? 'A3' : 'A4'
  let curPaperSize: 'A4' | 'A3' = basePaperSize
  let curOri: 'portrait' | 'landscape' = options.initialOrientation
  const sheets: SheetSeg<T>[] = [{ paperSize: curPaperSize, orientation: curOri, divider: null, items: [] }]

  const pushStandaloneSheet = (matched: DocFormatImagePageRule, kind: 'image' | 'table', segItems: T[]): void => {
    const last = sheets[sheets.length - 1]
    const ruleLabel = formatStandaloneImageRuleLabel(matched)
    if (last.items.length === 0 && last.standaloneImage !== true) {
      last.paperSize = matched.size
      last.orientation = matched.orientation
      last.standaloneImage = true
      last.standaloneKind = kind
      last.ruleLabel = ruleLabel
      last.items = segItems
    } else {
      sheets.push({
        paperSize: matched.size,
        orientation: matched.orientation,
        standaloneImage: true,
        standaloneKind: kind,
        ruleLabel,
        divider: null,
        items: segItems,
      })
    }
  }

  for (let i = 0; i < blocks.length; i += 1) {
    const blk = blocks[i]
    if (blk.kind === 'pagebreak') {
      sheets.push({ paperSize: curPaperSize, orientation: curOri, divider: blk, items: [] })
      continue
    }
    if (blk.kind === 'orientation') {
      curOri = blk.orientation
      curPaperSize = blk.paperSize ?? basePaperSize
      sheets.push({ paperSize: curPaperSize, orientation: curOri, divider: blk, items: [] })
      continue
    }
    if (blk.kind === 'image' && matchRule != null) {
      const caption = resolveImageBlockCaption(blocks, i)
      const matched = matchRule(caption, blk.path)
      if (matched != null && matched.ownPage !== false) {
        const segItems: T[] = [mapItem(blk, i)]
        const next = blocks[i + 1]
        if (next != null && next.kind === 'caption' && next.tag === '图') {
          segItems.push(mapItem(next, i + 1))
          i += 1
        }
        pushStandaloneSheet(matched, 'image', segItems)
        continue
      }
    }
    if (blk.kind === 'caption' && blk.tag === '表' && matchTableRule != null) {
      const next = blocks[i + 1]
      if (next != null && next.kind === 'table') {
        const caption = resolveTableBlockCaption(blocks, i + 1)
        const matched = matchTableRule(caption)
        if (matched != null && matched.ownPage !== false) {
          pushStandaloneSheet(matched, 'table', [mapItem(blk, i), mapItem(next, i + 1)])
          i += 1
          continue
        }
      }
    }
    if (blk.kind === 'table' && matchTableRule != null) {
      const caption = resolveTableBlockCaption(blocks, i)
      const matched = matchTableRule(caption)
      if (matched != null && matched.ownPage !== false) {
        pushStandaloneSheet(matched, 'table', [mapItem(blk, i)])
        continue
      }
    }
    const last = sheets[sheets.length - 1]
    if (last.standaloneImage === true) {
      sheets.push({ paperSize: curPaperSize, orientation: curOri, divider: null, items: [mapItem(blk, i)] })
    } else {
      last.items.push(mapItem(blk, i))
    }
  }

  return sheets
}

/**
 * 将跨页表格切片中的局部行号（`localRowIdx`，0 为表头/重复表头，>=1 为数据行）映射为原表格全局行号。
 */
export function computeTableSliceRowIndex(localRowIdx: number, sliceRowOffset: number): number {
  if (localRowIdx <= 0) return 0
  return sliceRowOffset > 0 ? sliceRowOffset + localRowIdx - 1 : localRowIdx
}

/**
 * 计算在段落/标题/题注块的光标处插入分页/分节指令后的替换 Markdown：
 * - `paragraph`：段中精准拆分（保留样式）、段首插上方、段尾插下方；
 * - `heading` / `caption`：为避免把标题/题注劈成两半，光标在段首（`beforeMd.trim() === ''` 且正文非空）时插到正上方，
 *   光标在中间或末尾时插到正下方；同时始终基于最新 DOM 文本序列化，避免丢失未落盘修改。
 */
export function buildDirectiveInsertionForBlock(
  block: EditableParagraphBlock | EditableHeadingBlock | EditableCaptionBlock,
  beforeMd: string,
  afterMd: string,
  directive: string,
  eol = '\n',
): { replacement: string; splitOrigin?: { beforeTrim: string; afterTrim: string } } {
  const sep = eol + eol
  const bTrim = beforeMd.trim()
  const aTrim = afterMd.trim()
  if (block.kind === 'paragraph') {
    const style: BlockStyleMeta = {
      font: block.font,
      size: block.size,
      align: block.align,
      firstLineIndent: block.firstLineIndent,
      lineSpacing: block.lineSpacing,
      color: block.color,
    }
    if (bTrim !== '' && aTrim !== '') {
      return {
        replacement: formatBlockWithStyle(bTrim, style) + sep + directive + sep + formatBlockWithStyle(aTrim, style),
        splitOrigin: { beforeTrim: bTrim, afterTrim: aTrim },
      }
    }
    if (bTrim === '' && aTrim !== '') {
      return { replacement: directive + sep + formatBlockWithStyle(aTrim, style) }
    }
    if (bTrim !== '') {
      return { replacement: formatBlockWithStyle(bTrim, style) + sep + directive }
    }
    return { replacement: directive }
  }
  if (block.kind === 'heading') {
    const fullText = (beforeMd + afterMd).replace(/\r?\n/g, ' ').trim()
    const style: BlockStyleMeta = {
      font: block.font,
      size: block.size,
      align: block.align,
      lineSpacing: block.lineSpacing,
      color: block.color,
    }
    const serialized = '#'.repeat(block.level) + ' ' + formatBlockWithStyle(fullText !== '' ? fullText : block.text, style)
    if (bTrim === '' && fullText !== '') {
      return { replacement: directive + sep + serialized }
    }
    return { replacement: serialized + sep + directive }
  }
  const fullText = (beforeMd + afterMd).replace(/\r?\n/g, ' ').trim()
  const serialized = '〖' + block.tag + '〗' + (fullText !== '' ? fullText : block.text) + '〖/' + block.tag + '〗'
  if (bTrim === '' && fullText !== '') {
    return { replacement: directive + sep + serialized }
  }
  return { replacement: serialized + sep + directive }
}

/**
 * 从 `fromIdx + dir` 开始按方向查找下一个可键盘导航的文本类块下标：
 * 默认包含 `paragraph` / `heading` / `caption` / `code` / `pendingTip`；
 * 开启 `opts.hidePendingTips === true` 时自动跳过所有 `pendingTip` 块。
 */
export function findAdjacentNavigableBlockIndex(
  blocks: readonly EditableBlock[],
  fromIdx: number,
  dir: -1 | 1,
  opts?: { hidePendingTips?: boolean },
): number | null {
  const hideTips = opts?.hidePendingTips === true
  for (let k = fromIdx + dir; k >= 0 && k < blocks.length; k += dir) {
    const bk = blocks[k].kind
    if (
      bk === 'paragraph'
      || bk === 'heading'
      || bk === 'caption'
      || bk === 'code'
      || (!hideTips && bk === 'pendingTip')
    ) {
      return k
    }
  }
  return null
}

/** 判断节点 Markdown 是否存在至少一个合稿预览可见正文块（与 paginateDocPreview 同口径） */
export function hasVisiblePreviewBody(md: string): boolean {
  const blocks = parseEditableBlocks(md)
  for (const b of blocks) {
    if (b.kind === 'pendingTip' || b.kind === 'pagebreak' || b.kind === 'orientation') continue
    if (b.kind === 'paragraph') {
      if (b.text.trim() !== '') return true
      continue
    }
    if (b.kind === 'heading') {
      if (b.text.trim() !== '') return true
      continue
    }
    if (b.kind === 'table') {
      if (b.headers.length > 0 || b.rows.length > 0) return true
      continue
    }
    return true
  }
  return false
}

/**
 * 当节点已无任何合稿预览可见正文时，清理残留的孤立【待确认】块（保留 pagebreak/orientation 控制块）；
 * 若仍有任意可见正文，则原样返回 md，绝不误删【待确认】。
 */
export function stripOrphanPendingTipsWhenBodyEmpty(md: string): string {
  if (hasVisiblePreviewBody(md)) return md
  const blocks = parseEditableBlocks(md)
  const tipIndices: number[] = []
  for (let i = 0; i < blocks.length; i += 1) {
    if (blocks[i].kind === 'pendingTip') tipIndices.push(i)
  }
  if (tipIndices.length === 0) return md
  let next = md
  for (let k = tipIndices.length - 1; k >= 0; k -= 1) {
    next = deleteBlockSlice(next, blocks[tipIndices[k]])
  }
  return next.trim() === '' ? '' : next
}

/**
 * 将文本节点原始 Markdown 投射为预览块列表，并为每个业务块精确标注 `sourceBlockIdx`（与 `parseEditableBlocks(md)` 0-based 下标 1:1 对齐）。
 * 自动保留原节点首条大纲主标题、`headingNum`、已解析图片路径与 `svgText` 检索索引；
 * 若节点 Markdown 开头存在连续的前导分页/方向控制块，将其提升到节点自身主标题之前（与 `docgen.buildDocSpec` 口径一致）。
 */
export function projectNodeMdToPreviewBlocks(
  nid: string,
  title: string,
  md: string,
  origNodeBlocks: readonly DocPreviewBlock[] = [],
  parseMerges?: (rawRows: string[][]) => { rows: string[][]; cells: TableCellSpec[][] },
): DocPreviewBlock[] {
  const out: DocPreviewBlock[] = []
  const nodeHeading = origNodeBlocks.find(
    (b): b is Extract<DocPreviewBlock, { kind: 'heading' }> => b.kind === 'heading' && b.anchorId == null,
  )
  const hasNodeHeading = nodeHeading != null
  const baseLevel = hasNodeHeading ? nodeHeading.level : 1
  const origSubHeadings = origNodeBlocks.filter(
    (b): b is Extract<DocPreviewBlock, { kind: 'heading' }> => b.kind === 'heading' && b.anchorId != null,
  )
  const origImgByPath = new Map<string, Extract<DocPreviewBlock, { kind: 'image' }>>()
  for (const b of origNodeBlocks) {
    if (b.kind === 'image') origImgByPath.set(b.path, b)
  }
  const parsed = parseEditableBlocks(md)
  const consumedCapIdx = new Set<number>()
  const tblCapIdxByTbl = new Map<number, number>()
  const tblCapTextByTbl = new Map<number, string>()
  const imgCapIdxByImg = new Map<number, number>()
  for (let i = 0; i < parsed.length; i += 1) {
    const b = parsed[i]
    if (b.kind === 'table' && i > 0) {
      const prev = parsed[i - 1]
      if (prev.kind === 'caption' && prev.tag === '表') {
        consumedCapIdx.add(i - 1)
        tblCapIdxByTbl.set(i, i - 1)
        tblCapTextByTbl.set(i, prev.text)
      } else if (prev.kind === 'paragraph') {
        const hw = parseHandwrittenTableCaption(prev.text)
        if (hw != null) {
          consumedCapIdx.add(i - 1)
          tblCapIdxByTbl.set(i, i - 1)
          tblCapTextByTbl.set(i, hw.text)
        }
      }
    }
    if (b.kind === 'image') {
      if (i + 1 < parsed.length && parsed[i + 1].kind === 'caption' && (parsed[i + 1] as { tag?: string }).tag === '图') {
        consumedCapIdx.add(i + 1)
        imgCapIdxByImg.set(i, i + 1)
      } else if (i > 0 && parsed[i - 1].kind === 'caption' && (parsed[i - 1] as { tag?: string }).tag === '图') {
        consumedCapIdx.add(i - 1)
        imgCapIdxByImg.set(i, i - 1)
      }
    }
  }
  // 将节点正文开头连续的 pagebreak/orientation 控制块提升到节点主标题之前
  let startIdx = 0
  if (hasNodeHeading) {
    while (startIdx < parsed.length) {
      const b = parsed[startIdx]
      if (b.kind === 'pendingTip') { startIdx += 1; continue }
      if (b.kind === 'pagebreak') {
        out.push({ kind: 'pagebreak', sourceNodeId: nid, sourceTitle: title, sourceBlockIdx: startIdx })
        startIdx += 1
        continue
      }
      if (b.kind === 'orientation') {
        out.push({
          kind: 'orientation',
          orientation: b.orientation,
          ...(b.paperSize != null ? { paperSize: b.paperSize } : {}),
          sourceNodeId: nid,
          sourceTitle: title,
          sourceBlockIdx: startIdx,
        })
        startIdx += 1
        continue
      }
      break
    }
    out.push(nodeHeading)
  }
  let hSeq = 1
  const baseHeadingCounters = hasNodeHeading ? parseHeadingNumCounters(nodeHeading.headingNum) : []
  let subCounters: number[] | null = baseHeadingCounters.length > 0 ? [...baseHeadingCounters] : null
  const pickBlockStyle = (
    b: { font?: string; size?: number; align?: BlockTextAlign; firstLineIndent?: number; lineSpacing?: number; color?: string },
    withIndent: boolean,
  ) => ({
    ...(b.font != null ? { font: b.font } : {}),
    ...(b.size != null ? { size: b.size } : {}),
    ...(b.align != null ? { align: b.align } : {}),
    ...(withIndent && b.firstLineIndent != null ? { firstLineIndent: b.firstLineIndent } : {}),
    ...(b.lineSpacing != null ? { lineSpacing: b.lineSpacing } : {}),
    ...(b.color != null ? { color: b.color } : {}),
  })
  for (let i = startIdx; i < parsed.length; i += 1) {
    if (consumedCapIdx.has(i)) continue
    const b = parsed[i]
    if (b.kind === 'pendingTip') continue
    if (b.kind === 'pagebreak') {
      out.push({ kind: 'pagebreak', sourceNodeId: nid, sourceTitle: title, sourceBlockIdx: i })
      continue
    }
    if (b.kind === 'orientation') {
      out.push({
        kind: 'orientation', orientation: b.orientation,
        ...(b.paperSize != null ? { paperSize: b.paperSize } : {}),
        sourceNodeId: nid, sourceTitle: title, sourceBlockIdx: i,
      })
      continue
    }
    if (b.kind === 'heading') {
      const origSub = origSubHeadings[hSeq - 1]
      const effLv = resolveEffectiveHeadingLevel(b.level, baseLevel, b.text)
      let computedHeadingNum: string | undefined
      if (subCounters != null) {
        subCounters = advanceHeadingCounters(subCounters, effLv)
        computedHeadingNum = subCounters.join('.')
      } else if (origSub?.headingNum != null && origSub.level === effLv) {
        computedHeadingNum = origSub.headingNum
      }
      out.push({
        kind: 'heading', level: effLv, text: b.text, ...pickBlockStyle(b, false),
        sourceNodeId: nid, sourceTitle: title,
        ...(computedHeadingNum != null && computedHeadingNum !== '' ? { headingNum: computedHeadingNum } : {}),
        anchorId: nid + '#h' + String(hSeq++), sourceBlockIdx: i,
      })
      continue
    }
    if (b.kind === 'paragraph') {
      out.push({ kind: 'para', text: b.text, ...pickBlockStyle(b, true), sourceNodeId: nid, sourceTitle: title, sourceBlockIdx: i })
      continue
    }
    if (b.kind === 'table') {
      const capIdx = tblCapIdxByTbl.get(i)
      const prevCap = tblCapTextByTbl.get(i)
      const rawRows = [b.headers, ...b.rows]
      const merged = parseMerges != null ? parseMerges(rawRows) : { rows: rawRows, cells: undefined }
      out.push({
        kind: 'table', rows: merged.rows,
        ...(merged.cells != null ? { cells: merged.cells } : {}),
        colAligns: b.colAligns,
        ...(b.colWidths != null ? { colWidths: b.colWidths } : {}),
        ...(b.rowHeights != null ? { rowHeights: b.rowHeights } : {}),
        ...(b.tableStyle != null ? { style: b.tableStyle } : {}),
        ...(b.fontSize != null ? { fontSize: b.fontSize } : {}),
        ...(prevCap != null && prevCap !== '' ? { caption: prevCap } : {}),
        sourceNodeId: nid, sourceTitle: title, sourceBlockIdx: i,
        ...(capIdx != null ? { captionSourceBlockIdx: capIdx } : {}),
      } as DocPreviewBlock)
      continue
    }
    if (b.kind === 'ai') {
      if (b.text.trim() === '') {
        out.push({
          kind: 'aiPlaceholder', aiKey: b.aiKey,
          ...(b.prompt !== '' ? { prompt: b.prompt } : {}),
          sourceNodeId: nid, sourceTitle: title, sourceBlockIdx: i,
        })
      } else {
        const aiStyle = pickBlockStyle(b, true)
        for (const para of b.text.split(/\r?\n\s*\r?\n/)) {
          const t = para.trim()
          if (t !== '') out.push({ kind: 'para', text: t, ...aiStyle, sourceNodeId: nid, sourceTitle: title, sourceBlockIdx: i, aiKey: b.aiKey })
        }
      }
      continue
    }
    if (b.kind === 'image') {
      const capIdx = imgCapIdxByImg.get(i)
      const cap = resolveImageBlockCaption(parsed, i)
      const origImg = origImgByPath.get(b.path)
        ?? Array.from(origImgByPath.values()).find((o) => o.path.endsWith('/' + b.path) || b.path.endsWith('/' + o.path))
      out.push({
        kind: 'image', path: origImg?.path ?? b.path,
        ...(origImg?.widthPx != null && origImg.widthPx > 0 ? { widthPx: origImg.widthPx } : {}),
        ...(origImg?.heightPx != null && origImg.heightPx > 0 ? { heightPx: origImg.heightPx } : {}),
        ...(origImg?.svgText != null ? { svgText: origImg.svgText } : {}),
        ...(cap !== '' ? { caption: cap } : {}),
        ...(b.width != null ? { width: b.width } : {}),
        ...(b.align != null ? { align: b.align } : {}),
        ...(b.rotate != null && b.rotate !== 0 ? { rotate: b.rotate } : {}),
        sourceNodeId: nid, sourceTitle: title, sourceBlockIdx: i,
        ...(capIdx != null ? { captionSourceBlockIdx: capIdx } : {}),
      } as DocPreviewBlock)
      continue
    }
    if (b.kind === 'caption' || b.kind === 'code') {
      out.push({ kind: 'para', text: b.text, sourceNodeId: nid, sourceTitle: title, sourceBlockIdx: i })
    }
  }
  return out
}

/** 极速跳转编辑态点击尚未完成前端投射的节点时，按点击文本/表格线索同步反查 `parseEditableBlocks(md)` 中的精确块下标。 */
export function resolveUnprojectedClickBlockIdx(
  md: string | null | undefined,
  hint: { isTable?: boolean; cellText?: string; headerTexts?: readonly string[]; clickedText?: string; isHeading?: boolean; isCaption?: boolean },
): number | null {
  if (md == null || md.trim() === '') return null
  const blocks = parseEditableBlocks(md)
  if (blocks.length === 0) return null
  const norm = (s: string): string => s.replace(/\s+/g, '').trim()

  if (hint.isTable === true) {
    const tableIndices: number[] = []
    const wantCell = norm(hint.cellText ?? '')
    const wantHeaders = (hint.headerTexts ?? []).map(norm).filter((x) => x !== '')
    for (let i = 0; i < blocks.length; i += 1) {
      const b = blocks[i]
      if (b.kind !== 'table') continue
      tableIndices.push(i)
      const hdrs = b.headers.map((h) => norm(stripInlineFormatMd(h)))
      if (wantHeaders.length > 0 && wantHeaders.every((wh, idx) => hdrs[idx] === wh || hdrs.includes(wh))) {
        if (wantCell === '' || hdrs.some((h) => h.includes(wantCell)) || b.rows.some((r) => r.some((c) => norm(stripInlineFormatMd(c)).includes(wantCell)))) return i
      }
    }
    if (wantCell !== '') {
      for (const idx of tableIndices) {
        const b = blocks[idx]
        if (b.kind === 'table' && (b.headers.some((h) => norm(stripInlineFormatMd(h)).includes(wantCell)) || b.rows.some((r) => r.some((c) => norm(stripInlineFormatMd(c)).includes(wantCell))))) return idx
      }
    }
    return tableIndices.length === 1 ? tableIndices[0] : null
  }

  const want = norm(hint.clickedText ?? '')
  if (want === '') return null
  let fallbackIdx: number | null = null
  for (let i = 0; i < blocks.length; i += 1) {
    const b = blocks[i]
    if (b.kind !== 'paragraph' && b.kind !== 'heading' && b.kind !== 'caption' && b.kind !== 'code' && b.kind !== 'ai') continue
    const txt = norm(stripInlineFormatMd(b.text))
    if (txt === '' || (txt !== want && !txt.includes(want) && !want.includes(txt))) continue
    if (hint.isHeading === true && b.kind === 'heading') return i
    if (hint.isCaption === true && b.kind === 'caption') return i
    if (hint.isHeading !== true && hint.isCaption !== true && (b.kind === 'paragraph' || b.kind === 'ai')) return i
    if (fallbackIdx == null) fallbackIdx = i
  }
  return fallbackIdx
}

export type BlockVirtualSegment = { kind: 'spacer'; height: number } | { kind: 'blocks'; start: number; end: number }
export interface BlockVirtualWindow { renderStart: number; renderEnd: number; totalHeight: number; slotTops: number[]; segments: BlockVirtualSegment[] }

const BLOCK_TBL_TAG_RE = /[【〖]\s*(?:底纹|背景|bg|框线|边框|对齐|垂直|字体|字号|不合并|合并列)\s*(?:[=:：＝][^】〗]*)?[】〗]|<\/?(?:u|s|b|i|em|strong|span|mark|sub|sup)\b[^>]*>|\*\*|__|~~|\{\/?color(?::[^}]*)?\}/gi
const BLOCK_TBL_MERGE_RE = /^[【〖\[]\s*(?:合并上|合并|合并↑|向上合并|纵向合并|合并左|合并←|向左合并|横向合并)\s*[】〗\]]$/

/** 估算单个可编辑块在编辑态画布中的像素高度（纯函数，零 DOM 依赖） */
export function estimateEditableBlockHeightPx(b: EditableBlock): number {
  if (b.kind === 'table') {
    const hdrs = Array.isArray(b.headers) ? b.headers : []; const rows = Array.isArray(b.rows) ? b.rows : []
    const fsPx = (b.fontSize != null && Number.isFinite(b.fontSize) && b.fontSize > 0 ? b.fontSize : 10.5) * (96 / 72)
    const lineH = Math.round(fsPx * 1.42); const avail = Math.max(28, (554 / Math.max(1, hdrs.length, rows[0]?.length ?? 0)) - 14)
    const fastLim = Math.max(2, Math.floor(avail / fsPx))
    const rowPx = (row: readonly string[] | undefined, pt: number | null | undefined): number => {
      if (pt != null && Number.isFinite(pt) && pt > 0) return Math.round(pt * (96 / 72))
      if (!row?.length) return 34
      let maxL = 1
      for (const raw of row) {
        const s = raw == null ? '' : String(raw)
        if (!s || (s.length <= fastLim && !s.includes('\n') && !s.includes('<br') && !s.includes('<BR')) || BLOCK_TBL_MERGE_RE.test(s.trim())) continue
        const cleaned = s.replace(BLOCK_TBL_TAG_RE, ''); if (!cleaned) continue
        let lines = 0
        for (const seg of cleaned.replace(/\r\n?/g, '\n').replace(/<br\s*\/?>/gi, '\n').split('\n')) {
          let u = 0; for (let k = 0; k < seg.length; k += 1) u += seg.charCodeAt(k) <= 0x7f ? 0.55 : 1.0
          lines += seg === '' ? 1 : Math.max(1, Math.ceil((u * fsPx) / avail))
        }
        if (lines > maxL) maxL = lines
      }
      return maxL <= 1 ? 34 : Math.round(Math.max(34, maxL * lineH + 14))
    }
    let sum = rowPx(hdrs, b.rowHeights?.[0]); for (let i = 0; i < rows.length; i += 1) sum += rowPx(rows[i], b.rowHeights?.[i + 1])
    return Math.max(64, sum + 28)
  }
  if (b.kind === 'heading') return b.level <= 2 ? 48 : 40
  if (b.kind === 'caption') return 30
  if (b.kind === 'image') return 260
  if (b.kind === 'pagebreak' || b.kind === 'orientation' || b.kind === 'pendingTip') return 44
  if (b.kind === 'code') return Math.max(52, Math.max(1, String(b.text ?? '').split('\n').length) * 20 + 28)
  const txt = String(b.text ?? ''); if (txt.trim() === '') return b.kind === 'ai' ? 64 : 28
  let wrapped = 0; for (const line of txt.split('\n')) wrapped += Math.max(1, Math.ceil(line.length / 36))
  return Math.max(28, wrapped * 26 + 12)
}

/** 纯函数：O(N) 前缀槽位 + O(log N) 二分定位 `RenderedBlockEditor` 可视块窗口，支持多区间 `pinnedIndices` 与 spacer 精确对齐 */
export function computeBlockVirtualWindow(params: {
  heights: readonly number[]; scrollTop: number; viewportHeight: number; overscanPx?: number; pinnedIndices?: ReadonlySet<number>
}): BlockVirtualWindow {
  const n = params.heights.length
  if (n === 0) return { renderStart: 0, renderEnd: -1, totalHeight: 0, slotTops: [], segments: [] }
  const slotTops = new Array<number>(n); const slotBottoms = new Array<number>(n); let acc = 0
  for (let i = 0; i < n; i += 1) { slotTops[i] = acc; acc += Number.isFinite(params.heights[i]) && params.heights[i] > 0 ? params.heights[i] : 32; slotBottoms[i] = acc }
  const vpH = Number.isFinite(params.viewportHeight) && params.viewportHeight > 0 ? params.viewportHeight : 0
  if (vpH <= 0) return { renderStart: 0, renderEnd: n - 1, totalHeight: acc, slotTops, segments: [{ kind: 'blocks', start: 0, end: n - 1 }] }
  const scrollTop = Number.isFinite(params.scrollTop) ? Math.max(0, params.scrollTop) : 0
  const overscan = params.overscanPx != null && Number.isFinite(params.overscanPx) && params.overscanPx >= 0 ? params.overscanPx : 1200
  const visTop = Math.max(0, scrollTop - overscan); const visBottom = scrollTop + vpH + overscan
  let lo = 0; let hi = n - 1
  while (lo < hi) { const mid = (lo + hi) >>> 1; if (slotBottoms[mid] <= visTop) lo = mid + 1; else hi = mid }
  const renderStart = Math.max(0, Math.min(n - 1, lo)); lo = renderStart; hi = n - 1
  while (lo < hi) { const mid = (lo + hi + 1) >>> 1; if (slotTops[mid] < visBottom) lo = mid; else hi = mid - 1 }
  const renderEnd = Math.max(renderStart, Math.min(n - 1, lo))
  const rawRanges: Array<{ start: number; end: number }> = [{ start: renderStart, end: renderEnd }]
  if (params.pinnedIndices != null) { for (const idx of params.pinnedIndices) { if (Number.isInteger(idx) && idx >= 0 && idx < n) rawRanges.push({ start: idx, end: idx }) } }
  rawRanges.sort((a, b) => a.start - b.start)
  const mergedRanges: Array<{ start: number; end: number }> = []
  for (const r of rawRanges) { const last = mergedRanges[mergedRanges.length - 1]; if (last != null && r.start <= last.end + 1) { if (r.end > last.end) last.end = r.end } else mergedRanges.push({ start: r.start, end: r.end }) }
  const segments: BlockVirtualSegment[] = []; let cursor = 0
  for (const r of mergedRanges) {
    if (r.start > cursor) { const sh = Math.round(slotTops[r.start] - slotTops[cursor]); if (sh > 0) segments.push({ kind: 'spacer', height: sh }) }
    segments.push({ kind: 'blocks', start: r.start, end: r.end }); cursor = r.end + 1
  }
  if (cursor < n) { const th = Math.round(acc - slotTops[cursor]); if (th > 0) segments.push({ kind: 'spacer', height: th }) }
  return { renderStart, renderEnd, totalHeight: acc, slotTops, segments }
}

export { fallbackMeasureCharWidthPx, layoutParaLines, estimateParaLines, splitParaAtLines, type ParaMeasureOpts, type ParaVisualLine, type ParaSplitResult } from './doc-layout-measure.ts'
