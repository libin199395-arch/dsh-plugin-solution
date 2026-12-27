/**
 * 格式刷纯函数状态机 / 样式提取与刷写 / 图表注一键防重插入 / 工具栏多位置持久化与视口夹紧（零 React/DOM 依赖）。
 */

/* ================================ 1. 一键图注 / 表注防重与精确插入 ================================ */

export interface CaptionBlockKindLike {
  kind: string
  tag?: '图' | '表'
}

export interface CaptionNavBlockLike extends CaptionBlockKindLike {
  start: number
  end: number
  text?: string
  alt?: string
  path?: string
}

export interface CaptionPrefixBlockLike {
  id: string
  kind: string
  level?: number
  tag?: '图' | '表'
  text?: string
}

export type CaptionNumberingMode = 'seq' | 'chapter' | 'field'

export type CaptionActionResult =
  | { action: 'focus'; targetIdx: number; selectText: string }
  | { action: 'insert'; nextMd: string; targetIdx: number; selectText: string }

const TABLE_META_LINE_RE = /^(?:<!--\s*表格\s*[|｜].+?\s*-->|[【〖]表格[|｜][^】〗]+[】〗])$/
const PURE_IMAGE_FILENAME_RE = /^[^/\\:*?"<>|\r\n]+\.(?:png|jpe?g|gif|webp|bmp|svg|emf|wmf|tiff?|ico|avif)$/i
const PLACEHOLDER_FIGURE_ALT_RE = /^(?:图片|插图|示意图|图|image|img|picture|figure)(?:[\s_\-]*\d+)?$/i
const CAPTION_DASH = '\\u2010-\\u2015\\-－—.．'
const HANDWRITTEN_FIGURE_LINE_RE = new RegExp(
  `^\\s*附?图\\s*\\d+(?:\\s*[${CAPTION_DASH}]\\s*\\d+)*(?:\\s*[:：、.]|\\s+)\\s*[^。；！？，]{1,60}$`,
)
const HANDWRITTEN_TABLE_LINE_RE = new RegExp(
  `^\\s*附?表\\s*(?:\\d+(?:\\s*[${CAPTION_DASH}]\\s*\\d+)*(?:\\s*[:：、.]\\s*|\\s+|(?=\\D))|[：:、]\\s*|\\s+)[^。；！？，]{1,60}$`,
)
const CAPTION_PREFIX_NUM_RE = new RegExp(
  `^\\s*附?(?:表|图)\\s*\\d+(?:\\s*[${CAPTION_DASH}]\\s*\\d+)*(?:\\s*[:：、.]\\s*|\\s+|(?=\\D))(\\S[\\s\\S]*)$`,
)
const CAPTION_PREFIX_BARE_RE = /^\s*附?(?:表|图)(?:\s*[：:、]|\s+)\s*(\S[\s\S]*)$/

function unwrapCaptionEmphasisPure(text: string): string {
  const m = /^\s*(?:\*\*|__|〖粗〗|【粗】)\s*([\s\S]*?)\s*(?:\*\*|__|〖\/粗〗|【\/粗】|【／粗】)\s*$/.exec(text)
  return m == null ? text : m[1]
}

function stripCaptionPrefixPure(text: string): { text: string; hadNumber: boolean } {
  const m = CAPTION_PREFIX_NUM_RE.exec(text)
  if (m != null) return { text: (m[1] ?? '').trim(), hadNumber: true }
  const bare = CAPTION_PREFIX_BARE_RE.exec(text)
  if (bare != null) return { text: (bare[1] ?? '').trim(), hadNumber: false }
  return { text: text.trim(), hadNumber: false }
}

/** 识别紧邻图片下方的单行手写图题（如 `图 4-2 某流程` / `**图 4-2：某流程**` / `附图 1 某拓扑`），命中时返回剥离编号后的纯图名 */
export function parseHandwrittenFigureCaption(rawText: string | undefined): string | null {
  const src = String(rawText ?? '')
  if (src.includes('\n')) return null
  const trimmed = src.trim()
  if (trimmed === '' || trimmed.length > 100) return null
  const unwrapped = unwrapCaptionEmphasisPure(trimmed).trim()
  if (!HANDWRITTEN_FIGURE_LINE_RE.test(unwrapped)) return null
  const clean = stripCaptionPrefixPure(unwrapped).text.replace(/[【〖]\/?图[】〗]/g, '').trim()
  return clean !== '' ? clean : null
}

/** 识别紧邻表格上方的单行手写表题（与 docgen.ts TABLE_CAPTION_LINE 同口径），命中时返回剥离编号后的纯表名 */
export function parseHandwrittenTableCaption(
  rawText: string | undefined,
): { text: string; hadNumber: boolean; raw: string } | null {
  const src = String(rawText ?? '')
  if (src.includes('\n')) return null
  const trimmed = src.trim()
  if (trimmed === '' || trimmed.length > 100) return null
  const unwrapped = unwrapCaptionEmphasisPure(trimmed).trim()
  if (!HANDWRITTEN_TABLE_LINE_RE.test(unwrapped)) return null
  const stripped = stripCaptionPrefixPure(unwrapped)
  const clean = stripped.text.replace(/[【〖]\/?表[】〗]/g, '').trim()
  if (clean === '') return null
  return { text: clean, hadNumber: stripped.hadNumber, raw: unwrapped }
}

/** 判定图片 Markdown alt 是否为空或无效占位文字（纯空白、图片文件名、或「图片/image/...」占位词） */
export function isPlaceholderFigureAlt(rawAlt: string | undefined): boolean {
  const s = String(rawAlt ?? '').trim()
  if (s === '') return true
  if (PURE_IMAGE_FILENAME_RE.test(s)) return true
  if (PLACEHOLDER_FIGURE_ALT_RE.test(s)) return true
  return false
}

/** 检查图片块相邻（优先正下方，兼容正上方前置图注）是否已有图注，命中返回块下标，否则返回 -1 */
export function findAdjacentFigureCaptionIdx(blocks: ReadonlyArray<CaptionBlockKindLike>, imgIdx: number): number {
  if (imgIdx < 0 || imgIdx >= blocks.length) return -1
  const next = blocks[imgIdx + 1]
  if (next != null && next.kind === 'caption' && next.tag === '图') return imgIdx + 1
  const prev = blocks[imgIdx - 1]
  if (prev != null && prev.kind === 'caption' && prev.tag === '图') return imgIdx - 1
  return -1
}

/** 计算块列表内每条图注/表注的视觉编号前缀（支持真实章节号、同章/全文前序图表偏移与 seq/chapter/field 编号模式，与合稿预览一致） */
export function computeBlockCaptionPrefixes(
  blocks: ReadonlyArray<CaptionPrefixBlockLike>,
  opts?: {
    chapterNum?: number | string
    figureOffset?: number
    tableOffset?: number
    captionNumbering?: CaptionNumberingMode
  },
): Map<string, string> {
  const map = new Map<string, string>()
  const byChapter = opts?.captionNumbering !== 'seq'
  const rawChap = opts?.chapterNum != null ? String(opts.chapterNum).trim() : ''
  const chapMatch = /^(\d+)/.exec(rawChap)
  let chap = chapMatch != null ? Math.max(1, Number(chapMatch[1])) : 0
  let figSeq = Math.max(0, Math.floor(Number(opts?.figureOffset ?? 0) || 0))
  let tblSeq = Math.max(0, Math.floor(Number(opts?.tableOffset ?? 0) || 0))
  for (const b of blocks) {
    const txt = String(b.text ?? '').trim()
    if (b.kind === 'heading' && b.level === 1 && chapMatch == null) {
      const hm = /^(\d+)/.exec(txt)
      chap = hm != null ? Math.max(1, Number(hm[1])) : chap + 1
      if (byChapter) {
        figSeq = 0
        tblSeq = 0
      }
      continue
    }
    if (b.kind !== 'caption') continue
    const curChap = Math.max(1, chap || 1)
    if (b.tag === '图') {
      figSeq += 1
      if (!/^图\s*\d/.test(txt)) {
        map.set(b.id, byChapter ? ('图 ' + String(curChap) + '-' + String(figSeq) + ' ') : ('图 ' + String(figSeq) + ' '))
      }
    } else {
      tblSeq += 1
      if (!/^表\s*\d/.test(txt)) {
        map.set(b.id, byChapter ? ('表 ' + String(curChap) + '-' + String(tblSeq) + ' ') : ('表 ' + String(tblSeq) + ' '))
      }
    }
  }
  return map
}

/** 检查表格块紧邻正上方是否已有表注 */
export function hasTableCaptionAbove(blocks: ReadonlyArray<CaptionNavBlockLike>, tblIdx: number): boolean {
  if (tblIdx <= 0 || tblIdx >= blocks.length) return false
  const prev = blocks[tblIdx - 1]
  return prev != null && prev.kind === 'caption' && prev.tag === '表'
}

/**
 * 计算表注在表格上方的安全插入偏移：
 * 若 `tableStart` 之前紧邻（含中间隔空行）存在独立 `<!-- 表格|... -->` 或 `【表格|...】` 元数据行，
 * 则将偏移前移到该元数据行之前，确保表注始终位于最上方、元数据行紧贴管道表。
 */
export function findTableMetaInsertOffset(md: string, tableStart: number): number {
  const safeStart = Math.max(0, Math.min(tableStart, md.length))
  let pos = safeStart
  // 跳过 tableStart 之前的空白行，查看紧邻上一条非空行是否为表格元数据行
  let scan = pos
  while (scan > 0) {
    let lineEnd = scan
    if (lineEnd > 0 && md[lineEnd - 1] === '\n') {
      lineEnd -= 1
      if (lineEnd > 0 && md[lineEnd - 1] === '\r') lineEnd -= 1
    }
    let lineStart = lineEnd
    while (lineStart > 0 && md[lineStart - 1] !== '\n') lineStart -= 1
    const lineText = md.slice(lineStart, lineEnd).trim()
    if (lineText === '') {
      scan = lineStart
      continue
    }
    if (TABLE_META_LINE_RE.test(lineText)) {
      pos = lineStart
    }
    break
  }
  return pos
}

function insertBlockTextAfterOffset(md: string, offset: number, blockText: string): string {
  const eol = md.includes('\r\n') ? '\r\n' : '\n'
  const safeOffset = Math.max(0, Math.min(offset, md.length))
  const before = md.slice(0, safeOffset)
  const after = md.slice(safeOffset)
  const lead = before === '' ? '' : (before.endsWith(eol + eol) ? '' : (before.endsWith(eol) ? eol : eol + eol))
  const trail = after === '' ? '' : (after.startsWith(eol + eol) ? '' : (after.startsWith(eol) ? eol : eol + eol))
  return before + lead + blockText + trail + after
}

function insertBlockTextBeforeOffset(md: string, offset: number, blockText: string): string {
  const eol = md.includes('\r\n') ? '\r\n' : '\n'
  const safeOffset = Math.max(0, Math.min(offset, md.length))
  const before = md.slice(0, safeOffset)
  const after = md.slice(safeOffset)
  const lead = before === '' ? '' : (before.endsWith(eol + eol) ? '' : (before.endsWith(eol) ? eol : eol + eol))
  const trail = after === '' ? '' : (after.startsWith(eol + eol) ? '' : (after.startsWith(eol) ? eol : eol + eol))
  return before + lead + blockText + trail + after
}

/** 选中图片块时一键「增加图注」：已有相邻图注直接聚焦防重；若紧邻下方是手写图题则原地转正为 `〖图〗...〖/图〗`；否则优先继承非占位 alt 插入标准 `〖图〗<图名>〖/图〗` */
export function resolveFigureCaptionAction(
  md: string,
  blocks: ReadonlyArray<CaptionNavBlockLike>,
  imgIdx: number,
): CaptionActionResult | null {
  const blk = blocks[imgIdx]
  if (blk == null || blk.kind !== 'image') return null
  const existingIdx = findAdjacentFigureCaptionIdx(blocks, imgIdx)
  if (existingIdx >= 0) {
    return {
      action: 'focus',
      targetIdx: existingIdx,
      selectText: String(blocks[existingIdx]?.text ?? ''),
    }
  }
  const next = blocks[imgIdx + 1]
  if (next != null && next.kind === 'paragraph') {
    const hwTitle = parseHandwrittenFigureCaption(next.text)
    if (hwTitle != null) {
      const nextMd = md.slice(0, next.start) + `〖图〗${hwTitle}〖/图〗` + md.slice(next.end)
      return {
        action: 'insert',
        nextMd,
        targetIdx: imgIdx + 1,
        selectText: hwTitle,
      }
    }
  }
  const cleanAlt = String(blk.alt ?? '')
    .replace(/[\r\n]+/g, ' ')
    .replace(/[【〖]\/?图[】〗]/g, '')
    .trim()
  const initText = !isPlaceholderFigureAlt(cleanAlt) ? cleanAlt : '图名'
  const nextMd = insertBlockTextAfterOffset(md, blk.end, `〖图〗${initText}〖/图〗`)
  return {
    action: 'insert',
    nextMd,
    targetIdx: imgIdx + 1,
    selectText: initText,
  }
}

/** 选中表格块时一键「增加表注」：上方已有表注直接聚焦防重；若紧邻上方是手写表题则原地转正为 `〖表〗...〖/表〗`；否则在表上方（且在 `<!-- 表格|... -->` 之前）插入 `〖表〗表名〖/表〗` */
export function resolveTableCaptionAction(
  md: string,
  blocks: ReadonlyArray<CaptionNavBlockLike>,
  tblIdx: number,
): CaptionActionResult | null {
  const blk = blocks[tblIdx]
  if (blk == null || blk.kind !== 'table') return null
  if (hasTableCaptionAbove(blocks, tblIdx)) {
    return {
      action: 'focus',
      targetIdx: tblIdx - 1,
      selectText: String(blocks[tblIdx - 1]?.text ?? ''),
    }
  }
  const prev = tblIdx > 0 ? blocks[tblIdx - 1] : null
  if (prev != null && prev.kind === 'paragraph') {
    const hw = parseHandwrittenTableCaption(prev.text)
    if (hw != null) {
      const nextMd = md.slice(0, prev.start) + `〖表〗${hw.text}〖/表〗` + md.slice(prev.end)
      return {
        action: 'insert',
        nextMd,
        targetIdx: tblIdx - 1,
        selectText: hw.text,
      }
    }
  }
  const insertPos = findTableMetaInsertOffset(md, blk.start)
  const nextMd = insertBlockTextBeforeOffset(md, insertPos, '〖表〗表名〖/表〗')
  return {
    action: 'insert',
    nextMd,
    targetIdx: tblIdx,
    selectText: '表名',
  }
}

/** 通用插入图注 / 表注（用于 `+ 插入 ▾` 下拉与未聚焦顶栏插入） */
export function buildCaptionSnippet(tag: '图' | '表'): { snippet: string; placeholder: string } {
  const placeholder = tag === '图' ? '图名' : '表名'
  return {
    snippet: `〖${tag}〗${placeholder}〖/${tag}〗`,
    placeholder,
  }
}

/* ================================ 2. 格式刷状态机与样式提取/应用 ================================ */

export type FormatPainterMode = 'off' | 'once' | 'locked'
export type TextBlockAlign = 'left' | 'center' | 'right' | 'justify'
export type CellBorderValueLite = 'none' | 'single' | 'double'

export interface TextInlineStyleSample {
  bold?: boolean
  italic?: boolean
  underline?: boolean
  strike?: boolean
  inlineColor?: string
}

export interface TextBlockFormatSample {
  kind: 'text-block'
  blockKind: 'paragraph' | 'heading' | 'caption'
  level?: number
  font?: string
  size?: number
  align?: TextBlockAlign
  firstLineIndent?: number
  lineSpacing?: number
  color?: string
  inline?: TextInlineStyleSample
}

export interface TableCellBordersSample {
  top?: CellBorderValueLite
  right?: CellBorderValueLite
  bottom?: CellBorderValueLite
  left?: CellBorderValueLite
}

export interface TableCellFormatSample {
  kind: 'table-cell'
  font?: string
  fontSize?: number
  bold?: boolean
  italic?: boolean
  underline?: boolean
  strike?: boolean
  color?: string
  shading?: string
  align?: 'left' | 'center' | 'right'
  vAlign?: 'top' | 'center' | 'bottom'
  borders?: TableCellBordersSample | null
}

export type FormatPainterSample = TextBlockFormatSample | TableCellFormatSample

export interface FormatPainterState {
  mode: FormatPainterMode
  sample: FormatPainterSample | null
}

export const INITIAL_FORMAT_PAINTER_STATE: FormatPainterState = {
  mode: 'off',
  sample: null,
}

export function startFormatPainter(
  sample: FormatPainterSample,
  mode: 'once' | 'locked' = 'once',
): FormatPainterState {
  return { mode, sample }
}

/** 刷写 1 次后的状态转移：`once` 自动退出，`locked` 保持锁定 */
export function consumeFormatPainter(state: FormatPainterState): FormatPainterState {
  if (state.mode === 'locked' && state.sample != null) return state
  return INITIAL_FORMAT_PAINTER_STATE
}

export function stopFormatPainter(): FormatPainterState {
  return INITIAL_FORMAT_PAINTER_STATE
}

export function toggleFormatPainterClick(
  current: FormatPainterState,
  sample: FormatPainterSample | null,
  isDoubleClick: boolean,
): FormatPainterState {
  if (isDoubleClick) {
    return sample != null ? { mode: 'locked', sample } : INITIAL_FORMAT_PAINTER_STATE
  }
  if (current.mode !== 'off') return INITIAL_FORMAT_PAINTER_STATE
  return sample != null ? { mode: 'once', sample } : INITIAL_FORMAT_PAINTER_STATE
}

const COLOR_SPAN_WRAP_RE = /^<span\b[^>]*style\s*=\s*(?:"[^"]*color\s*:\s*([^;"']+)[^"]*"|'[^']*color\s*:\s*([^;"']+)[^']*')[^>]*>([\s\S]*)<\/span>$/i

function normalizeColorValue(raw: string | undefined): string | undefined {
  if (raw == null) return undefined
  const s = raw.trim()
  if (s === '') return undefined
  const hex6 = /^#?([0-9a-fA-F]{6})$/.exec(s)
  if (hex6 != null) return '#' + hex6[1].toUpperCase()
  const hex3 = /^#?([0-9a-fA-F]{3})$/.exec(s)
  if (hex3 != null) {
    const h = hex3[1].toUpperCase()
    return '#' + h[0] + h[0] + h[1] + h[1] + h[2] + h[2]
  }
  const rgb = /^rgb\s*\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*\)$/i.exec(s)
  if (rgb != null) {
    const r = Number(rgb[1])
    const g = Number(rgb[2])
    const b = Number(rgb[3])
    if (r <= 255 && g <= 255 && b <= 255) {
      return '#' + [r, g, b].map((n) => n.toString(16).padStart(2, '0').toUpperCase()).join('')
    }
  }
  return undefined
}

/** 剥离行内 Markdown / span 颜色 / `〖粗〗` 格式标记，保留纯文本 */
export function stripInlineFormattingPure(text: string): string {
  if (text === '') return ''
  let cur = text
  for (let pass = 0; pass < 10; pass += 1) {
    const next = cur
      .replace(/<span\b[^>]*style\s*=\s*(?:"[^"]*"|'[^']*')[^>]*>([\s\S]*?)<\/span>/gi, '$1')
      .replace(/<u>([\s\S]*?)<\/u>/gi, '$1')
      .replace(/~~([\s\S]*?)~~/g, '$1')
      .replace(/〖粗〗([\s\S]*?)〖\/粗〗/g, '$1')
      .replace(/\*\*([\s\S]*?)\*\*/g, '$1')
      .replace(/(^|[^*])\*([^*\s](?:[^*]*?[^*\s])?)\*(?!\*)/g, '$1$2')
    if (next === cur) break
    cur = next
  }
  return cur
}

/** 从一段行内 Markdown 中提取外层显式行内字符样式（加粗/斜体/下划线/删除线/颜色） */
export function extractInlineStyleFromMd(md: string): TextInlineStyleSample {
  let cur = md.trim()
  const out: TextInlineStyleSample = {}
  if (cur === '') return out
  for (let pass = 0; pass < 8; pass += 1) {
    let matched = false
    const cm = COLOR_SPAN_WRAP_RE.exec(cur)
    if (cm != null && !cm[3].includes('</span>')) {
      const hex = normalizeColorValue(cm[1] || cm[2])
      if (hex != null) out.inlineColor = hex
      cur = cm[3]
      matched = true
      continue
    }
    if (/^<u>[\s\S]*<\/u>$/i.test(cur) && !cur.slice(3, -4).toLowerCase().includes('</u>')) {
      out.underline = true
      cur = cur.slice(3, -4)
      matched = true
      continue
    }
    if (/^~~[\s\S]*~~$/.test(cur) && !cur.slice(2, -2).includes('~~')) {
      out.strike = true
      cur = cur.slice(2, -2)
      matched = true
      continue
    }
    if (/^〖粗〗[\s\S]*〖\/粗〗$/.test(cur) && !cur.slice(3, -4).includes('〖/粗〗')) {
      out.bold = true
      cur = cur.slice(3, -4)
      matched = true
      continue
    }
    if (/^\*\*\*[\s\S]*\*\*\*$/.test(cur) && !cur.slice(3, -3).includes('***')) {
      out.bold = true
      out.italic = true
      cur = cur.slice(3, -3)
      matched = true
      continue
    }
    if (/^\*\*[\s\S]*\*\*$/.test(cur) && !cur.slice(2, -2).includes('**')) {
      out.bold = true
      cur = cur.slice(2, -2)
      matched = true
      continue
    }
    if (/^\*[^*][\s\S]*[^*]\*$/.test(cur) || (/^\*[^*\s]\*$/.test(cur))) {
      out.italic = true
      cur = cur.slice(1, -1)
      matched = true
      continue
    }
    if (!matched) break
  }
  return out
}

function wrapSingleLineWithInline(plain: string, inline: TextInlineStyleSample): string {
  if (plain === '') return ''
  let out = plain
  if (inline.italic === true) out = `*${out}*`
  if (inline.bold === true) out = `**${out}**`
  if (inline.underline === true) out = `<u>${out}</u>`
  if (inline.strike === true) out = `~~${out}~~`
  const hex = normalizeColorValue(inline.inlineColor)
  if (hex != null) out = `<span style="color:${hex}">${out}</span>`
  return out
}

/** 将提取的行内字符样式刷写到目标文本片段（按行包裹以保证多行段落 Markdown 合法） */
export function applyInlineStyleToMd(rawMd: string, inline: TextInlineStyleSample): string {
  const plain = stripInlineFormattingPure(rawMd)
  if (plain === '') return ''
  const eol = rawMd.includes('\r\n') ? '\r\n' : '\n'
  return plain
    .split(/\r?\n/)
    .map((ln) => (ln === '' ? '' : wrapSingleLineWithInline(ln, inline)))
    .join(eol)
}

export interface TextBlockSampleSource {
  kind: 'paragraph' | 'heading' | 'caption'
  text: string
  level?: number
  tag?: '图' | '表'
  font?: string
  size?: number
  align?: TextBlockAlign
  firstLineIndent?: number
  lineSpacing?: number
  color?: string
}

/** 从激活文本块（及可选实时选区行内状态）采样格式刷载荷 */
export function sampleTextBlockFormat(
  block: TextBlockSampleSource,
  liveInline?: TextInlineStyleSample | null,
): TextBlockFormatSample {
  const extracted = extractInlineStyleFromMd(block.text)
  const mergedInline: TextInlineStyleSample = liveInline != null
    ? {
      ...(liveInline.bold ? { bold: true } : {}),
      ...(liveInline.italic ? { italic: true } : {}),
      ...(liveInline.underline ? { underline: true } : {}),
      ...(liveInline.strike ? { strike: true } : {}),
      ...(normalizeColorValue(liveInline.inlineColor) != null ? { inlineColor: normalizeColorValue(liveInline.inlineColor) } : {}),
    }
    : extracted
  return {
    kind: 'text-block',
    blockKind: block.kind,
    ...(block.kind === 'heading' && block.level != null ? { level: block.level } : {}),
    ...(block.font != null && block.font !== '' ? { font: block.font } : {}),
    ...(block.size != null && Number.isFinite(block.size) ? { size: block.size } : {}),
    ...(block.align != null ? { align: block.align } : {}),
    ...(block.firstLineIndent != null && Number.isFinite(block.firstLineIndent) ? { firstLineIndent: block.firstLineIndent } : {}),
    ...(block.lineSpacing != null && Number.isFinite(block.lineSpacing) ? { lineSpacing: block.lineSpacing } : {}),
    ...(block.color != null && block.color !== '' ? { color: block.color } : {}),
    inline: mergedInline,
  }
}

function formatStyleDirectivePure(style: {
  font?: string
  size?: number
  align?: TextBlockAlign
  firstLineIndent?: number
  lineSpacing?: number
  color?: string
}): string {
  const parts: string[] = []
  if (style.font != null && style.font.trim() !== '') parts.push('font=' + style.font.trim())
  if (style.size != null && Number.isFinite(style.size) && style.size >= 5 && style.size <= 120) {
    parts.push('size=' + String(Math.round(style.size * 10) / 10))
  }
  if (style.align != null) parts.push('align=' + style.align)
  if (style.firstLineIndent != null && Number.isFinite(style.firstLineIndent) && style.firstLineIndent >= 0 && style.firstLineIndent <= 12) {
    parts.push('indent=' + String(Math.round(style.firstLineIndent * 100) / 100))
  }
  if (style.lineSpacing != null && Number.isFinite(style.lineSpacing) && style.lineSpacing >= 0.8 && style.lineSpacing <= 4) {
    parts.push('line=' + String(Math.round(style.lineSpacing * 100) / 100))
  }
  if (style.color != null && /^#[0-9a-fA-F]{3,6}$/.test(style.color.trim())) {
    parts.push('color=' + style.color.trim())
  }
  return parts.length > 0 ? '<!-- style: ' + parts.join('; ') + ' -->' : ''
}

function attachStyleToBody(body: string, style: {
  font?: string
  size?: number
  align?: TextBlockAlign
  firstLineIndent?: number
  lineSpacing?: number
  color?: string
}): string {
  const dir = formatStyleDirectivePure(style)
  return dir !== '' ? dir + ' ' + body : body
}

/** 将格式刷文本样本应用到目标段落/标题/题注块，返回替换后的完整块级 Markdown 字符串 */
export function applyTextBlockFormatToBlock(
  target: TextBlockSampleSource,
  sample: TextBlockFormatSample,
): string {
  const nextText = sample.inline != null
    ? applyInlineStyleToMd(target.text, sample.inline)
    : target.text

  if (target.kind === 'caption') {
    const tag = target.tag ?? '图'
    return `〖${tag}〗${nextText.replace(/\r?\n/g, ' ')}〖/${tag}〗`
  }

  if (target.kind === 'heading') {
    const nextLevel = sample.blockKind === 'heading' && sample.level != null
      ? Math.max(1, Math.min(9, Math.round(sample.level)))
      : Math.max(1, Math.min(9, Math.round(target.level ?? 1)))
    const hBody = attachStyleToBody(nextText.replace(/\r?\n/g, ' '), {
      font: sample.font,
      size: sample.size,
      align: sample.align,
      lineSpacing: sample.lineSpacing,
      color: sample.color,
    })
    return '#'.repeat(nextLevel) + ' ' + hBody
  }

  // paragraph
  return attachStyleToBody(nextText, {
    font: sample.font,
    size: sample.size,
    align: sample.align,
    firstLineIndent: sample.firstLineIndent,
    lineSpacing: sample.lineSpacing,
    color: sample.color,
  })
}

export interface TableCellFormatCarrier {
  text: string
  font?: string
  fontSize?: number
  shading?: string
  align?: 'left' | 'center' | 'right'
  vAlign?: 'top' | 'center' | 'bottom'
  borders?: TableCellBordersSample | null
}

/** 从源单元格已解析样式载体中采样表格格式刷样本 */
export function sampleTableCellFormat(
  cell: TableCellFormatCarrier,
  fallbackAlign?: 'left' | 'center' | 'right',
): TableCellFormatSample {
  const inline = extractInlineStyleFromMd(cell.text)
  const align = cell.align ?? fallbackAlign
  return {
    kind: 'table-cell',
    ...(cell.font != null && cell.font !== '' ? { font: cell.font } : {}),
    ...(cell.fontSize != null && Number.isFinite(cell.fontSize) ? { fontSize: cell.fontSize } : {}),
    ...(inline.bold ? { bold: true } : {}),
    ...(inline.italic ? { italic: true } : {}),
    ...(inline.underline ? { underline: true } : {}),
    ...(inline.strike ? { strike: true } : {}),
    ...(inline.inlineColor != null ? { color: inline.inlineColor } : {}),
    ...(cell.shading != null && cell.shading !== '' ? { shading: cell.shading } : {}),
    ...(align != null ? { align } : {}),
    ...(cell.vAlign != null ? { vAlign: cell.vAlign } : {}),
    borders: cell.borders != null ? { ...cell.borders } : null,
  }
}

/** 将表格格式刷样本刷写到目标单元格载体（保留目标文本内容，同步字体/字号/底纹/对齐/框线与行内文字样式） */
export function applyTableCellFormatToCell(
  target: TableCellFormatCarrier,
  sample: TableCellFormatSample,
): TableCellFormatCarrier {
  const styledText = applyInlineStyleToMd(target.text, {
    bold: sample.bold,
    italic: sample.italic,
    underline: sample.underline,
    strike: sample.strike,
    inlineColor: sample.color,
  })
  return {
    text: styledText,
    ...(sample.font != null && sample.font !== '' ? { font: sample.font } : {}),
    ...(sample.fontSize != null && Number.isFinite(sample.fontSize) ? { fontSize: sample.fontSize } : {}),
    ...(sample.shading != null && sample.shading !== '' ? { shading: sample.shading } : {}),
    ...(sample.align != null ? { align: sample.align } : {}),
    ...(sample.vAlign != null ? { vAlign: sample.vAlign } : {}),
    borders: sample.borders != null ? { ...sample.borders } : null,
  }
}

/* ================================ 3. 编辑工具栏 4 档位置偏好与视口安全夹紧 ================================ */

export const EDITOR_TOOLBAR_LAYOUT_STORAGE_KEY = 'sw:editor-toolbar-layout:v1'

export type EditorToolbarMode = 'top' | 'bottom' | 'follow' | 'float'

export interface EditorToolbarFloatPos {
  x: number
  y: number
}

export interface EditorToolbarLayoutPref {
  mode: EditorToolbarMode
  floatPos: EditorToolbarFloatPos
}

export const DEFAULT_EDITOR_TOOLBAR_LAYOUT: EditorToolbarLayoutPref = {
  mode: 'top',
  floatPos: { x: 24, y: 112 },
}

export const EDITOR_TOOLBAR_MODE_OPTIONS: ReadonlyArray<{
  value: EditorToolbarMode
  label: string
  shortLabel: string
  desc: string
}> = [
  { value: 'top', label: '顶部固定', shortLabel: '顶部', desc: '固定停靠在编辑区顶部' },
  { value: 'bottom', label: '底部停靠', shortLabel: '底部', desc: '固定停靠在编辑画布正下方' },
  { value: 'follow', label: '跟随编辑块', shortLabel: '跟随', desc: '贴近当前选中的段落或表格悬浮' },
  { value: 'float', label: '自由拖动悬浮', shortLabel: '悬浮', desc: '可拖动至屏幕任意空白位置' },
]

function isValidToolbarMode(v: unknown): v is EditorToolbarMode {
  return v === 'top' || v === 'bottom' || v === 'follow' || v === 'float'
}

/** 容错解析工具栏位置持久化 JSON（损坏或越界字段安全回落默认值） */
export function parseEditorToolbarLayoutPref(raw: string | null | undefined): EditorToolbarLayoutPref {
  if (raw == null || raw.trim() === '') {
    return { mode: DEFAULT_EDITOR_TOOLBAR_LAYOUT.mode, floatPos: { ...DEFAULT_EDITOR_TOOLBAR_LAYOUT.floatPos } }
  }
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown> | null
    if (parsed == null || typeof parsed !== 'object') {
      return { mode: DEFAULT_EDITOR_TOOLBAR_LAYOUT.mode, floatPos: { ...DEFAULT_EDITOR_TOOLBAR_LAYOUT.floatPos } }
    }
    const mode: EditorToolbarMode = isValidToolbarMode(parsed.mode) ? parsed.mode : DEFAULT_EDITOR_TOOLBAR_LAYOUT.mode
    const fp = parsed.floatPos as Record<string, unknown> | null | undefined
    const rx = typeof fp?.x === 'number' && Number.isFinite(fp.x) ? Math.round(fp.x) : DEFAULT_EDITOR_TOOLBAR_LAYOUT.floatPos.x
    const ry = typeof fp?.y === 'number' && Number.isFinite(fp.y) ? Math.round(fp.y) : DEFAULT_EDITOR_TOOLBAR_LAYOUT.floatPos.y
    return {
      mode,
      floatPos: {
        x: Math.max(0, rx),
        y: Math.max(0, ry),
      },
    }
  } catch {
    return { mode: DEFAULT_EDITOR_TOOLBAR_LAYOUT.mode, floatPos: { ...DEFAULT_EDITOR_TOOLBAR_LAYOUT.floatPos } }
  }
}

export function serializeEditorToolbarLayoutPref(pref: EditorToolbarLayoutPref): string {
  const mode: EditorToolbarMode = isValidToolbarMode(pref.mode) ? pref.mode : 'top'
  const x = Number.isFinite(pref.floatPos?.x) ? Math.round(pref.floatPos.x) : DEFAULT_EDITOR_TOOLBAR_LAYOUT.floatPos.x
  const y = Number.isFinite(pref.floatPos?.y) ? Math.round(pref.floatPos.y) : DEFAULT_EDITOR_TOOLBAR_LAYOUT.floatPos.y
  return JSON.stringify({ mode, floatPos: { x: Math.max(0, x), y: Math.max(0, y) } })
}

/** 自由浮动工具栏视口边界安全夹紧：确保永不飞出屏幕可视区域 */
export function clampFloatingToolbarPos(
  pos: EditorToolbarFloatPos,
  barWidth: number,
  barHeight: number,
  viewportW: number,
  viewportH: number,
  pad = 12,
): EditorToolbarFloatPos {
  const safePad = Math.max(0, Math.round(pad))
  const vw = Number.isFinite(viewportW) && viewportW > 0 ? viewportW : 1280
  const vh = Number.isFinite(viewportH) && viewportH > 0 ? viewportH : 800
  const bw = Number.isFinite(barWidth) && barWidth > 0 ? Math.min(barWidth, Math.max(120, vw - safePad * 2)) : 320
  const bh = Number.isFinite(barHeight) && barHeight > 0 ? Math.min(barHeight, Math.max(36, vh - safePad * 2)) : 44
  const maxX = Math.max(safePad, Math.floor(vw - bw - safePad))
  const maxY = Math.max(safePad, Math.floor(vh - bh - safePad))
  const rawX = Number.isFinite(pos.x) ? pos.x : DEFAULT_EDITOR_TOOLBAR_LAYOUT.floatPos.x
  const rawY = Number.isFinite(pos.y) ? pos.y : DEFAULT_EDITOR_TOOLBAR_LAYOUT.floatPos.y
  return {
    x: Math.round(Math.max(safePad, Math.min(rawX, maxX))),
    y: Math.round(Math.max(safePad, Math.min(rawY, maxY))),
  }
}

/**
 * 移动端窄屏工具栏位置解析：
 * - 普通块级/文档编辑场景（`hideFollow !== true`）：小屏一律强制锁定 `'follow'`（跟随编辑块），
 *   不覆写桌面端在 localStorage 中的用户偏好；
 * - 纯网格表格等无块跟随语义的场景（`hideFollow === true`）：移动端遇到 `'float'` 或 `'follow'` 安全回落为 `'top'`；
 * - 桌面端（`isMobile === false`）：完整保留 4 档（纯网格隐藏 `'follow'` 时回落 `'top'`）。
 */
export function resolveEffectiveToolbarMode(
  mode: EditorToolbarMode,
  isMobile: boolean,
  hideFollow = false,
): EditorToolbarMode {
  if (isMobile) {
    if (hideFollow) return mode === 'float' || mode === 'follow' ? 'top' : mode
    return 'follow'
  }
  if (hideFollow && mode === 'follow') return 'top'
  return mode
}

/** 是否显示「工具栏位置 ▾」切换器：小屏块级/文档编辑已锁定跟随，隐藏位置切换器释放顶栏空间 */
export function shouldRenderToolbarLayoutSwitcher(isMobile: boolean, hideFollow = false): boolean {
  return !(isMobile && !hideFollow)
}

export interface FloatingBarFlipInput {
  anchorTop: number
  anchorBottom: number
  barHeight: number
  boundTop: number
  boundBottom: number
  preferFlipBelow?: boolean
}

/**
 * 跟随编辑块的悬浮工具栏上下翻转判定（感知 visualViewport，防止翻入软键盘遮挡区）：
 * 优先位于激活块上方；需下翻时若下方可视区不足以容纳工具条且不如上方宽裕，则留在上方。
 */
export function computeFloatingBarFlip(input: FloatingBarFlipInput): boolean {
  const spaceAbove = input.anchorTop - input.boundTop
  const spaceBelow = input.boundBottom - input.anchorBottom
  const wantFlip = input.preferFlipBelow === true || (spaceAbove < input.barHeight + 14)
  if (!wantFlip) return false
  return spaceBelow >= input.barHeight + 10 || spaceBelow > spaceAbove
}

/** 自由浮动格式卡片容器背景拖拽排除的交互控件选择器 */
export const FLOAT_DRAG_IGNORE_SELECTOR =
  'button, input, select, textarea, a, [role="button"], .sw-flt-dropmenu, .sw-be-dropmenu, .sw-flt-color-pop'

/** 判断在自由浮动格式卡片空白处按下指针是否应启动拖拽（排除所有交互控件与弹层） */
export function shouldStartFloatContainerDrag(
  target: { closest?: (selector: string) => unknown } | null | undefined,
  button: number,
): boolean {
  if (button !== 0) return false
  if (target == null || typeof target.closest !== 'function') return false
  return target.closest(FLOAT_DRAG_IGNORE_SELECTOR) == null
}
