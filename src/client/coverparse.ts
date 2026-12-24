/**
 * 封面 Markdown 块级解析与无损切片补丁（纯函数，零运行期依赖）。
 *
 * 与 `src/covermd.ts` 保持 100% 同一套显式属性口径：
 *  - text：`【段落|字体=...|字号=...pt|加粗|居中|段前=...pt|段后=...pt|行距=...】文字` 及无标记普通行（存量 `【封面大标题】` 等旧标记在解析入口做一次薄映射转成显式属性）；
 *  - blank：`【封面空行】`（兼容 `×N` / `N` 重复次数）；
 *  - image：`【封面图片】` / `【封面背景】` / `【封面页眉图片】` / `【封面页脚图片】`（解析 role / path / width / align）；
 *  - table：Markdown 管道表（含上方可选 `【封面表格|无边框】`、`【合并左】/【合并上】`、列对齐）；
 *  - pagebreak / orientation：`【封面分页】`、`【封面分页|横向】`、`【页面方向】横向/纵向`。
 *
 * 每块记录精确字符区间 `[start, end]`，满足 `md.slice(b.start, b.end) === b.raw`。
 */
import { parseFormulaMapJson, recalculateTableGrid, serializeFormulaMapJson, type TableFormulaMap } from '../formula.ts'
import { applyVarLineBreaks, formatVarToken, parseVarKeyAndBreaks } from '../varbreaks.ts'
import { parseSectionDirectiveComment, type DocPaperSize } from '../doc-metrics.ts'

/** 存量旧标记一次性薄映射表（与 src/covermd.ts 同源；保持 coverparse.ts 零运行期依赖便于直接 Node 单测） */
const LEGACY_COVER_MARKER_PROPS: Record<string, {
  font: string
  size: number
  bold: boolean
  align: CoverBlockAlign
  lineSpacing: number
}> = {
  封面大标题: { font: '黑体', size: 26, bold: true, align: 'center', lineSpacing: 1 },
  封面副标题: { font: '黑体', size: 20, bold: true, align: 'center', lineSpacing: 1.5 },
  封面正文: { font: '黑体', size: 20, bold: true, align: 'center', lineSpacing: 1 },
  封内正文: { font: '黑体', size: 16, bold: false, align: 'left', lineSpacing: 1.5 },
}

export type CoverBlockAlign = 'left' | 'center' | 'right' | 'both'
export type CoverBlockOrientation = 'portrait' | 'landscape'
export type CoverBlockImageRole = 'body' | 'header' | 'footer' | 'background'
export type CoverTableStyle = 'doubleOuter' | 'grid' | 'threeLine' | 'borderless'
export type CoverImageRotate = 0 | 90 | 180 | 270

/** 将任意角度值（数字或带 °/度/deg 的字符串）按 90° 取整并归一到 0 | 90 | 180 | 270 */
export function normalizeImageRotate(raw: unknown): CoverImageRotate {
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

function parseImageRotateToken(raw: string): CoverImageRotate | undefined {
  const m = /^(?:旋转|rotate|rot)\s*[=:]\s*([+-]?\d+(?:\.\d+)?)\s*(?:°|度|deg)?$/i.exec(raw.trim())
  if (m == null) return undefined
  return normalizeImageRotate(Number(m[1]))
}

export interface CoverBlockBase {
  id: string
  start: number
  end: number
  raw: string
}

export interface CoverTextBlock extends CoverBlockBase {
  kind: 'text'
  explicitMarker: boolean
  align?: CoverBlockAlign
  spaceBefore?: number
  spaceAfter?: number
  lineSpacing?: number
  font?: string
  westFont?: string
  size?: number
  bold?: boolean
  italic?: boolean
  underline?: boolean
  strike?: boolean
  color?: string
  firstLineIndent?: number
  extraModifiers: string[]
  text: string
}

export interface CoverBlankBlock extends CoverBlockBase {
  kind: 'blank'
  count: number
  spaceBefore?: number
  spaceAfter?: number
  lineSpacing?: number
  extraModifiers: string[]
}

export interface CoverImageBlock extends CoverBlockBase {
  kind: 'image'
  role: CoverBlockImageRole
  markerName: string
  path: string
  width?: number
  align?: CoverBlockAlign
  rotate?: CoverImageRotate
  extraModifiers: string[]
}

export interface CoverTableBlock extends CoverBlockBase {
  kind: 'table'
  borderless: boolean
  tableStyle?: CoverTableStyle
  fontSize?: number
  headers: string[]
  aligns: Array<'left' | 'center' | 'right'>
  rows: string[][]
  rawRows: string[][]
  colWidths?: number[]
  rowHeights?: Array<number | null>
  formulas?: TableFormulaMap
}

export interface CoverHeadingBlock extends CoverBlockBase {
  kind: 'heading'
  level: number
  text: string
  font?: string
  westFont?: string
  size?: number
  bold?: boolean
  italic?: boolean
  underline?: boolean
  strike?: boolean
  color?: string
  align?: CoverBlockAlign
  spaceBefore?: number
  spaceAfter?: number
  lineSpacing?: number
  firstLineIndent?: number
  extraModifiers?: string[]
}

export interface CoverCaptionBlock extends CoverBlockBase {
  kind: 'figureCaption' | 'tableCaption'
  text: string
  font?: string
  westFont?: string
  size?: number
  bold?: boolean
  italic?: boolean
  underline?: boolean
  strike?: boolean
  color?: string
  align?: CoverBlockAlign
  spaceBefore?: number
  spaceAfter?: number
  lineSpacing?: number
  firstLineIndent?: number
  extraModifiers?: string[]
}

export interface CoverFormTableBlock extends CoverBlockBase {
  kind: 'formTable'
  formTableKey: string
  borderless?: boolean
  tableStyle?: CoverTableStyle
}

export interface CoverAiBlock extends CoverBlockBase {
  kind: 'ai'
  aiKey: string
  prompt: string
  deps: string[]
  font?: string
  westFont?: string
  size?: number
  bold?: boolean
  italic?: boolean
  underline?: boolean
  strike?: boolean
  color?: string
  align?: CoverBlockAlign
  spaceBefore?: number
  spaceAfter?: number
  lineSpacing?: number
  firstLineIndent?: number
  extraModifiers?: string[]
}

export type CoverAiSlotBlock = CoverAiBlock

export interface CoverPageBreakBlock extends CoverBlockBase {
  kind: 'pagebreak'
  orientation?: CoverBlockOrientation
  paperSize?: DocPaperSize
}

export interface CoverOrientationBlock extends CoverBlockBase {
  kind: 'orientation'
  orientation: CoverBlockOrientation
  paperSize?: DocPaperSize
}

export interface CoverBlockMargins {
  top?: number
  bottom?: number
  left?: number
  right?: number
}

export interface CoverMarginsBlock extends CoverBlockBase {
  kind: 'margins'
  margins: CoverBlockMargins
}

export type CoverBlock =
  | CoverTextBlock
  | CoverHeadingBlock
  | CoverCaptionBlock
  | CoverFormTableBlock
  | CoverAiBlock
  | CoverBlankBlock
  | CoverImageBlock
  | CoverTableBlock
  | CoverPageBreakBlock
  | CoverOrientationBlock
  | CoverMarginsBlock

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

const TEXT_MARKER_NAMES = new Set(['段落', '文字', '正文', '封面大标题', '封面副标题', '封面正文', '封内正文'])

const IMAGE_MARKER_ROLE: Record<string, CoverBlockImageRole> = {
  封面图片: 'body',
  封面背景: 'background',
  背景图片: 'background',
  封面水印: 'background',
  封面页眉图片: 'header',
  页眉图片: 'header',
  封面页脚图片: 'footer',
  页脚图片: 'footer',
}

const ROLE_DEFAULT_MARKER: Record<CoverBlockImageRole, string> = {
  body: '封面图片',
  background: '封面背景',
  header: '封面页眉图片',
  footer: '封面页脚图片',
}

export function coverAlignLabel(align: CoverBlockAlign): string {
  if (align === 'center') return '居中'
  if (align === 'right') return '右对齐'
  if (align === 'both') return '两端对齐'
  return '左对齐'
}

function parseAlignToken(raw: string): CoverBlockAlign | null {
  const t = raw.trim().toLowerCase()
  if (t === '居中' || t === '中' || t === 'center' || t === 'centre') return 'center'
  if (t === '左对齐' || t === '居左' || t === '左' || t === 'left') return 'left'
  if (t === '右对齐' || t === '居右' || t === '右' || t === 'right') return 'right'
  if (t === '两端对齐' || t === '两端' || t === '齐' || t === 'both' || t === 'justify') return 'both'
  return null
}

function parseOrientationToken(raw: string): CoverBlockOrientation | null {
  const t = raw.trim().toLowerCase()
  if (t === '横向' || t === '横' || t === '横版' || t === 'landscape') return 'landscape'
  if (t === '纵向' || t === '纵' || t === '竖向' || t === '竖' || t === '竖版' || t === 'portrait') return 'portrait'
  return null
}

function parsePaperSizeToken(raw: string): DocPaperSize | null {
  const t = raw.trim().replace(/^(?:纸张|幅面|size|paperSize)\s*[=:：]\s*/i, '').trim().toUpperCase()
  if (t === 'A3') return 'A3'
  if (t === 'A4') return 'A4'
  return null
}

function parseOrientAndSizeTokens(tokens: string[]): { orientation?: CoverBlockOrientation; paperSize?: DocPaperSize } {
  let orientation: CoverBlockOrientation | undefined
  let paperSize: DocPaperSize | undefined
  for (const raw of tokens) {
    for (const part of raw.trim().split(/[\s|｜,，;；]+/).filter((s) => s !== '')) {
      const o = parseOrientationToken(part)
      if (o != null) { orientation = o; continue }
      const ps = parsePaperSizeToken(part)
      if (ps != null) { paperSize = ps; continue }
    }
  }
  return {
    ...(orientation != null ? { orientation } : {}),
    ...(paperSize != null ? { paperSize } : {}),
  }
}

const round1 = (n: number): number => Math.round(n * 10) / 10
const round2 = (n: number): number => Math.round(n * 100) / 100

function parseMarginsMods(mods: string[], bodyRaw: string): CoverBlockMargins | null {
  const extra = bodyRaw.trim() !== ''
    ? bodyRaw.split(/[|｜]/).map((s) => s.trim()).filter((s) => s !== '')
    : []
  const out: CoverBlockMargins = {}
  let hit = false
  for (const tok of [...mods, ...extra]) {
    const m = /^(上|下|左|右|top|bottom|left|right)\s*[=:：]\s*([0-9]+(?:\.[0-9]+)?)\s*(?:cm)?$/i.exec(tok.trim())
    if (m == null) continue
    const raw = Number(m[2])
    if (!Number.isFinite(raw)) continue
    const val = round2(Math.max(0.5, Math.min(8, raw)))
    const key = m[1].toLowerCase()
    if (key === '上' || key === 'top') out.top = val
    else if (key === '下' || key === 'bottom') out.bottom = val
    else if (key === '左' || key === 'left') out.left = val
    else if (key === '右' || key === 'right') out.right = val
    hit = true
  }
  return hit ? out : null
}

function parseFontToken(raw: string): string | null {
  const m = /^(?:字体|font)\s*[=:]\s*(.+)$/i.exec(raw.trim())
  if (m == null) return null
  const v = m[1].trim()
  return v !== '' ? v : null
}

function parseWestFontToken(raw: string): string | null {
  const m = /^(?:西文字体|westFont)\s*[=:]\s*(.+)$/i.exec(raw.trim())
  if (m == null) return null
  const v = m[1].trim()
  return v !== '' ? v : null
}

function parseSizeToken(raw: string): number | null {
  const m = /^(?:字号|fontSize|size)\s*[=:：]\s*([\d.]+)\s*(pt|磅)?$/i.exec(raw.trim())
  if (m == null) return null
  const n = Number(m[1])
  if (!Number.isFinite(n) || n <= 0) return null
  return round1(Math.min(120, Math.max(5, n)))
}

function parseBoldToken(raw: string): boolean | null {
  const t = raw.trim().toLowerCase()
  if (t === '加粗' || t === '粗体' || t === 'bold' || t === '加粗=true' || t === '加粗=1' || t === 'bold=true' || t === 'bold=1') return true
  if (t === '常规' || t === '不加粗' || t === 'normal' || t === '加粗=false' || t === '加粗=0' || t === 'bold=false' || t === 'bold=0') return false
  return null
}

function parseItalicToken(raw: string): boolean | null {
  const t = raw.trim().toLowerCase()
  if (t === '斜体' || t === 'italic' || t === 'italic=true') return true
  if (t === '不斜体' || t === 'italic=false') return false
  return null
}

function parseUnderlineToken(raw: string): boolean | null {
  const t = raw.trim().toLowerCase()
  if (t === '下划线' || t === 'underline' || t === 'underline=true' || t === 'u') return true
  if (t === '无下划线' || t === '不下划线' || t === 'no-underline' || t === 'underline=false') return false
  return null
}

function parseStrikeToken(raw: string): boolean | null {
  const t = raw.trim().toLowerCase()
  if (t === '删除线' || t === 'strike' || t === 'strikethrough' || t === 'strike=true' || t === 's') return true
  if (t === '无删除线' || t === '不删除线' || t === 'no-strike' || t === 'strike=false') return false
  return null
}

function parseColorToken(raw: string): string | null {
  const m = /^(?:颜色|color)\s*[=:]\s*(#?[0-9a-fA-F]{3,8})$/i.exec(raw.trim())
  if (m == null) return null
  return m[1].startsWith('#') ? m[1] : '#' + m[1]
}

function parseSpaceToken(raw: string, kind: 'before' | 'after', basePt: number): number | null {
  const re = kind === 'before'
    ? /^(?:段前|before)\s*[=:]\s*([\d.]+)\s*(pt|磅|行|lines?)?$/i
    : /^(?:段后|after)\s*[=:]\s*([\d.]+)\s*(pt|磅|行|lines?)?$/i
  const m = re.exec(raw.trim())
  if (m == null) return null
  const n = Number(m[1])
  if (!Number.isFinite(n) || n < 0) return null
  const unit = (m[2] ?? '').toLowerCase()
  const ptVal = unit === '行' || unit === 'line' || unit === 'lines' ? n * basePt : n
  return round1(Math.min(120, Math.max(0, ptVal)))
}

function parseLineSpacingToken(raw: string): number | null {
  const m = /^(?:行距|line)\s*[=:]\s*([\d.]+)\s*(倍|x)?$/i.exec(raw.trim())
  if (m == null) return null
  const n = Number(m[1])
  if (!Number.isFinite(n) || n <= 0) return null
  return round2(Math.min(4, Math.max(0.8, n)))
}

function parseFirstLineIndentToken(raw: string): number | null {
  const m = /^(?:首行缩进|缩进|indent)\s*[=:]\s*([\d.]+)\s*(?:字符|字|ch|em)?$/i.exec(raw.trim())
  if (m == null) return null
  const n = Number(m[1])
  if (!Number.isFinite(n) || n < 0 || n > 12) return null
  return round2(n)
}

function parseTableColWidthsMod(mods: string[]): number[] | undefined {
  for (const mod of mods) {
    const m = /^(?:列宽|colWidths?)\s*[=:：]\s*([0-9.,\s]+)$/i.exec(mod.trim())
    if (m == null) continue
    const arr = m[1].split(',').map((s) => Number(s.trim())).filter((n) => Number.isFinite(n) && n > 0)
    if (arr.length > 0) return arr.map((n) => round2(n))
  }
  return undefined
}

function parseTableRowHeightsMod(mods: string[]): Array<number | null> | undefined {
  for (const mod of mods) {
    const m = /^(?:行高|rowHeights?)\s*[=:：]\s*([0-9.,\s-]+)$/i.exec(mod.trim())
    if (m == null) continue
    const arr = m[1].split(',').map((s) => {
      const t = s.trim()
      if (t === '' || t === '-' || t === '0') return null
      const n = Number(t)
      return Number.isFinite(n) && n > 0 ? round1(n) : null
    })
    if (arr.some((x) => x != null)) return arr
  }
  return undefined
}

function parseTableFormulasMod(mods: string[]): TableFormulaMap | undefined {
  for (const mod of mods) {
    const m = /^(?:公式|formulas?)\s*[=:：]\s*(.+)$/i.exec(mod.trim())
    if (m == null) continue
    const parsed = parseFormulaMapJson(m[1])
    if (parsed != null) return parsed
  }
  return undefined
}

function parseImageWidth(raw: string): number | undefined {
  const m = /(?:宽|width)\s*[=:]\s*([\d.]+)\s*(cm)?/i.exec(raw) ?? /(?:^|[|｜])\s*([\d.]+)\s*cm\s*(?:$|[|｜])/i.exec(raw)
  if (m == null) return undefined
  const n = Number(m[1])
  return Number.isFinite(n) && n > 0 ? round1(Math.min(n, 40)) : undefined
}

const MARK_RE = /^[【〖]([^【】〖〗]{1,4096})[】〗](.*)$/
const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

function stripClosing(body: string, marker: string): string {
  const re = new RegExp('\\s*[【〖]\\/?' + escapeRe(marker) + '(?:[|｜][^【】〖〗]*)?[】〗]\\s*$')
  return body.replace(re, '')
}

function parseBlankRepeat(body: string): number {
  const t = body.trim().replace(/^[×xX*]\s*/, '').replace(/\s*行$/, '')
  if (t === '') return 1
  const n = Number(t)
  if (!Number.isInteger(n) || n < 1) return 1
  return Math.min(n, 30)
}

/** 剥离 Markdown 管道语法紧邻的至多 1 个前导空格与至多 1 个尾随空格（保留其余用户显式空格） */
function stripPipePadding(raw: string): string {
  let s = raw
  if (s.startsWith(' ')) s = s.slice(1)
  if (s.endsWith(' ')) s = s.slice(0, -1)
  return s
}

function splitPipeRow(line: string): string[] {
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
    if (s[i] === '\\' && s[i + 1] === '|') { buf += '|'; i += 1; continue }
    if (s[i] === '|') { out.push(stripPipePadding(buf)); buf = ''; continue }
    buf += s[i]
  }
  out.push(stripPipePadding(buf))
  return out
}

function isSeparatorCells(cells: string[]): boolean {
  return cells.length > 0 && cells.every((c) => /^:?-+:?$/.test(c.trim()))
}

function parseAlignsFromSep(cells: string[], cols: number): Array<'left' | 'center' | 'right'> {
  const out: Array<'left' | 'center' | 'right'> = []
  for (let i = 0; i < cols; i += 1) {
    const c = (cells[i] ?? '').trim()
    if (c.startsWith(':') && c.endsWith(':')) out.push('center')
    else if (c.endsWith(':')) out.push('right')
    else out.push('left')
  }
  return out
}

function isTableAt(lines: LineSpan[], i: number): boolean {
  const a = lines[i]?.text
  const b = lines[i + 1]?.text
  if (a == null || b == null || !a.includes('|') || !b.includes('|')) return false
  return isSeparatorCells(splitPipeRow(b))
}

/** 封面/配套材料段内软换行编解码：MD 单行存储 `<br>`，编辑与预览/Word 还原为 `\n`（导出 `<w:br/>`） */
export function decodeCoverSoftBreaks(raw: string): string {
  return raw.replace(/<br\s*\/?>/gi, '\n')
}

export function encodeCoverSoftBreaks(text: string): string {
  return text.replace(/\r\n?/g, '\n').replace(/\n/g, '<br>')
}

/** 光标处插入文本/变量令牌（替换选区并返回新光标位） */
export function insertTokenAtCaret(
  text: string,
  start: number,
  end: number,
  token: string,
): { text: string; caret: number } {
  const s = Math.max(0, Math.min(start, text.length))
  const e = Math.max(s, Math.min(end, text.length))
  const next = text.slice(0, s) + token + text.slice(e)
  return { text: next, caret: s + token.length }
}

/** 实值态分段映射：将含 `{{var}}` 的模板与实值渲染位置建立精确双向坐标，确保实值态插换行/变量不破坏 `{{...}}` */
export interface LiveValueSegment {
  kind: 'text' | 'var'
  rawStart: number
  rawEnd: number
  rawText: string
  key?: string
  displayStart: number
  displayEnd: number
  displayText: string
}

const LIVE_VAR_RE = /\{\{\s*([A-Za-z0-9_.\-\u4e00-\u9fff]+(?:#br=[0-9,\s]+)?)(?:\|([^}]*))?\s*\}\}/gi

export function buildLiveValueSegments(
  rawTemplate: string,
  resolveVar: (key: string, fallback?: string) => string,
): LiveValueSegment[] {
  const out: LiveValueSegment[] = []
  let rawCursor = 0
  let dispCursor = 0
  LIVE_VAR_RE.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = LIVE_VAR_RE.exec(rawTemplate)) !== null) {
    const start = m.index
    const end = start + m[0].length
    const rawKey = m[1].trim()
    const fb = m[2]
    if (rawKey.startsWith('ai:') || rawKey.startsWith('table:')) continue
    const brMatch = /^([^#]+?)#br\s*=\s*(.*)$/i.exec(rawKey)
    const key = brMatch != null ? brMatch[1].trim() : rawKey
    if (start > rawCursor) {
      const chunk = rawTemplate.slice(rawCursor, start)
      out.push({
        kind: 'text',
        rawStart: rawCursor,
        rawEnd: start,
        rawText: chunk,
        displayStart: dispCursor,
        displayEnd: dispCursor + chunk.length,
        displayText: chunk,
      })
      dispCursor += chunk.length
    }
    const baseVal = resolveVar(key, fb)
    let dispVal = baseVal
    if (brMatch != null && baseVal !== '') {
      const chars = Array.from(baseVal)
      const pts = [...new Set(
        brMatch[2]
          .split(',')
          .map((s) => Number(s.trim()))
          .filter((n) => Number.isSafeInteger(n) && n > 0 && n < chars.length),
      )].sort((a, b) => a - b)
      if (pts.length > 0) {
        const parts: string[] = []
        let prev = 0
        for (const p of pts) {
          parts.push(chars.slice(prev, p).join(''))
          prev = p
        }
        parts.push(chars.slice(prev).join(''))
        dispVal = parts.join('\n')
      }
    }
    out.push({
      kind: 'var',
      rawStart: start,
      rawEnd: end,
      rawText: m[0],
      key,
      displayStart: dispCursor,
      displayEnd: dispCursor + dispVal.length,
      displayText: dispVal,
    })
    dispCursor += dispVal.length
    rawCursor = end
  }
  if (rawCursor < rawTemplate.length) {
    const tail = rawTemplate.slice(rawCursor)
    out.push({
      kind: 'text',
      rawStart: rawCursor,
      rawEnd: rawTemplate.length,
      rawText: tail,
      displayStart: dispCursor,
      displayEnd: dispCursor + tail.length,
      displayText: tail,
    })
  }
  return out
}

/** 将实值显示偏移映射回原始模板安全插入位（落入变量内部时自动吸附到最近的变量前/后边界，绝不截断 `{{...}}`） */
export function mapDisplayPosToRawPos(
  segments: ReadonlyArray<LiveValueSegment>,
  displayPos: number,
): number {
  if (segments.length === 0) return 0
  const pos = Math.max(0, displayPos)
  for (const seg of segments) {
    if (pos <= seg.displayStart) return seg.rawStart
    if (pos <= seg.displayEnd) {
      if (seg.kind === 'text') {
        return seg.rawStart + (pos - seg.displayStart)
      }
      // 变量段：严格吸附至前/后边界，绝不切开 {{...}}
      return (pos - seg.displayStart) <= (seg.displayEnd - pos) ? seg.rawStart : seg.rawEnd
    }
  }
  return segments[segments.length - 1].rawEnd
}

/** 实值态在指定显示偏移处插入软换行 `\n`（底层精确映射回原始模板，不破坏任何 `{{...}}`） */
export function insertBreakAtDisplayOffset(
  rawTemplate: string,
  displayPos: number,
  resolveVar: (key: string, fallback?: string) => string,
): string {
  const segs = buildLiveValueSegments(rawTemplate, resolveVar)
  const rawPos = mapDisplayPosToRawPos(segs, displayPos)
  return rawTemplate.slice(0, rawPos) + '\n' + rawTemplate.slice(rawPos)
}

/** 实值态在指定显示偏移处插入 `{{key}}`（落入变量内部自动吸附边界，不破坏既有占位符） */
export function insertTokenAtDisplayOffset(
  rawTemplate: string,
  displayPos: number,
  token: string,
  resolveVar: (key: string, fallback?: string) => string,
): string {
  const segs = buildLiveValueSegments(rawTemplate, resolveVar)
  const rawPos = mapDisplayPosToRawPos(segs, displayPos)
  return rawTemplate.slice(0, rawPos) + token + rawTemplate.slice(rawPos)
}

/** 实值调版富编辑器原子片段：普通文本 / 软换行 `\n` / 受保护的 `{{key}}`（支持 `#br=`）变量原子块 */
export type CoverLiveToken =
  | { kind: 'text'; text: string }
  | { kind: 'br' }
  | { kind: 'var'; raw: string; key: string; fallback?: string; breaks?: number[] }

/**
 * 将模板原文无损拆分为有序片段：`text`（普通文字）、`br`（软换行 `\n`）、`var`（`{{key}}`、`{{key#br=10,18}}` 或 `{{key|fallback}}`）。
 * 跳过 `{{ai:...}}` 与 `{{table:...}}` 块级指令，保留 inline Markdown（如 `**加粗**` / `*斜体*`）原文。
 */
export function tokenizeCoverLiveText(raw: string): CoverLiveToken[] {
  const normalized = raw.replace(/\r\n?/g, '\n')
  if (normalized === '') return []
  const tokens: CoverLiveToken[] = []
  const pushPlain = (chunk: string): void => {
    if (chunk === '') return
    const parts = chunk.split('\n')
    for (let i = 0; i < parts.length; i += 1) {
      if (i > 0) tokens.push({ kind: 'br' })
      if (parts[i] !== '') tokens.push({ kind: 'text', text: parts[i] })
    }
  }
  let cursor = 0
  LIVE_VAR_RE.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = LIVE_VAR_RE.exec(normalized)) !== null) {
    const start = m.index
    const end = start + m[0].length
    const rawKey = m[1].trim()
    const fb = m[2]
    if (rawKey.startsWith('ai:') || rawKey.startsWith('table:')) continue
    const { key, breaks } = parseVarKeyAndBreaks(rawKey)
    if (start > cursor) pushPlain(normalized.slice(cursor, start))
    tokens.push({
      kind: 'var',
      raw: m[0],
      key,
      ...(fb !== undefined ? { fallback: fb } : {}),
      ...(breaks.length > 0 ? { breaks } : {}),
    })
    cursor = end
  }
  if (cursor < normalized.length) pushPlain(normalized.slice(cursor))
  return tokens
}

/**
 * 将 `CoverLiveToken[]` 无损拼回原始模板文本：
 * - 自动剥离编辑器内部使用的零宽光标锚点 `\u200b`；
 * - 完整保留全部 `{{...}}` 原子变量与软换行 `\n`，不产生多余尾换行。
 */
export function serializeLiveTokensToMd(tokens: ReadonlyArray<CoverLiveToken>): string {
  let out = ''
  for (const tok of tokens) {
    if (tok.kind === 'br') {
      out += '\n'
    } else if (tok.kind === 'var') {
      out += tok.raw !== ''
        ? tok.raw
        : formatVarToken(tok.key, tok.breaks ?? [], tok.fallback)
    } else {
      out += tok.text.replace(/\u200b/g, '')
    }
  }
  return out
}

/** 判断给定表单目录是否具备可用于「实值调版」的非空项目实值（供 template-workbench 与 coverblock 统一口径） */
export function hasLiveCoverValues(
  formCatalog?: { fields?: ReadonlyArray<{ value?: string }> } | null,
): boolean {
  return formCatalog?.fields?.some((f) => String(f.value ?? '').trim() !== '') === true
}

/** 格式化当天本地日期（供 doc.date / date 内置兜底） */
export function formatCoverTodayDate(now: Date = new Date()): string {
  return `${now.getFullYear()}年${now.getMonth() + 1}月${now.getDate()}日`
}

const COVER_VAR_ALIASES: Record<string, string> = {
  project: 'project.name',
  date: 'doc.date',
}

/** 构建统一的封面/配套材料变量实时求值器（优先 formCatalog，内置 doc.date/date 当天日期、doc.version=V1.0 兜底） */
export function createCoverVarResolver(
  formCatalog?: { fields?: ReadonlyArray<{ key: string; label?: string; value?: string }> } | null,
  now?: Date,
): {
  resolveVar: (key: string, fallback?: string) => string
  resolveVarWithBreaks: (key: string, fallback?: string, breaks?: ReadonlyArray<number>) => string
  isVarFilled: (key: string, fallback?: string) => boolean
  getLabel: (key: string) => string
  resolveText: (raw: string) => string
} {
  const fieldMap = new Map<string, string>()
  const labelMap = new Map<string, string>()
  for (const f of formCatalog?.fields ?? []) {
    const k = f.key.trim()
    if (k === '') continue
    if (f.label != null && f.label.trim() !== '') labelMap.set(k, f.label.trim())
    if (f.value != null && f.value.trim() !== '') fieldMap.set(k, f.value)
  }
  const lookup = (rawKey: string): string | undefined => {
    const key = rawKey.trim()
    const direct = fieldMap.get(key)
    if (direct != null && direct.trim() !== '') return direct
    const alias = COVER_VAR_ALIASES[key]
    if (alias != null) {
      const hit = fieldMap.get(alias)
      if (hit != null && hit.trim() !== '') return hit
    }
    return undefined
  }
  const resolveBuiltin = (key: string): string | undefined => {
    if (key === 'doc.date' || key === 'date') return formatCoverTodayDate(now)
    if (key === 'doc.version') return 'V1.0'
    return undefined
  }
  const resolveVar = (k: string, fb?: string): string => {
    const key = k.trim()
    const hit = lookup(key)
    if (hit != null) return hit
    if (fb != null && fb.trim() !== '') return fb.trim()
    const builtin = resolveBuiltin(key)
    if (builtin != null) return builtin
    return `〔未填：${key}〕`
  }
  const isVarFilled = (k: string, fb?: string): boolean => {
    const key = k.trim()
    if (lookup(key) != null) return true
    if (fb != null && fb.trim() !== '') return true
    return resolveBuiltin(key) != null
  }
  const resolveVarWithBreaks = (k: string, fb?: string, breaks?: ReadonlyArray<number>): string => {
    const val = resolveVar(k, fb)
    if (breaks == null || breaks.length === 0 || !isVarFilled(k, fb)) return val
    return applyVarLineBreaks(val, breaks)
  }
  const getLabel = (k: string): string => {
    const key = k.trim()
    return labelMap.get(key)
      ?? (COVER_VAR_ALIASES[key] != null ? labelMap.get(COVER_VAR_ALIASES[key]) : undefined)
      ?? (key === 'doc.date' || key === 'date' ? '日期' : key === 'doc.version' ? '版本号' : key)
  }
  const resolveText = (raw: string): string => raw.replace(
    /\{\{\s*([A-Za-z0-9_.\-\u4e00-\u9fff]+(?:#br=[0-9,\s]+)?)(?:\|([^}]*))?\s*\}\}/gi,
    (full, k: string, fb?: string) => {
      const trimmed = k.trim()
      if (trimmed.startsWith('ai:') || trimmed.startsWith('table:')) return full
      const { key, breaks } = parseVarKeyAndBreaks(trimmed)
      return resolveVarWithBreaks(key, fb, breaks)
    },
  )
  return { resolveVar, resolveVarWithBreaks, isVarFilled, getLabel, resolveText }
}

/**
 * 精准更新第 `varIndex` 个变量的 `#br=` 修饰（`breaks` 为空时移除 `#br=` 恢复干净的 `{{key}}`），
 * 绝不影响同段内其它文字与变量。
 */
export function setCoverVarBreaks(
  raw: string,
  varIndex: number,
  breaks: ReadonlyArray<number>,
): { text: string; changed: boolean } {
  if (!Number.isInteger(varIndex) || varIndex < 0) return { text: raw, changed: false }
  const tokens = tokenizeCoverLiveText(raw)
  let seenVar = 0
  let changed = false
  const nextTokens: CoverLiveToken[] = tokens.map((tok) => {
    if (tok.kind !== 'var') return tok
    const idx = seenVar
    seenVar += 1
    if (idx !== varIndex) return tok
    const nextRaw = formatVarToken(tok.key, breaks, tok.fallback)
    if (nextRaw === tok.raw) return tok
    changed = true
    const parsed = parseVarKeyAndBreaks(tok.key + (breaks.length > 0 ? '#br=' + breaks.join(',') : ''))
    return {
      kind: 'var',
      raw: nextRaw,
      key: tok.key,
      ...(tok.fallback !== undefined ? { fallback: tok.fallback } : {}),
      ...(parsed.breaks.length > 0 ? { breaks: parsed.breaks } : {}),
    }
  })
  return { text: changed ? serializeLiveTokensToMd(nextTokens) : raw, changed }
}

function encodeEdgeSpaces(s: string): string {
  return s
    .replace(/^ +/, (m) => '&nbsp;'.repeat(m.length))
    .replace(/ +$/, (m) => '&nbsp;'.repeat(m.length))
}

function unescapeCell(raw: string): string {
  return raw
    .replace(/&nbsp;/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
}

function escapeCell(raw: string): string {
  const norm = String(raw ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/\u00a0/g, ' ')
    .replace(/\|/g, '\\|')
    .replace(/\n/g, '<br>')
  return encodeEdgeSpaces(norm)
}

const HEADING_MARKER_RE = /^标题([1-9])$/
const FORM_TABLE_TOKEN_RE = /^\{\{\s*table\s*:\s*([A-Za-z0-9_.\-\u4e00-\u9fff]+)\s*\}\}$/
const AI_SLOT_LINE_RE = /^\{\{\s*ai\s*:\s*([\s\S]+?)\s*\}\}$/

function splitUnescapedPipe(input: string): string[] {
  const out: string[] = []
  let buf = ''
  for (let i = 0; i < input.length; i += 1) {
    if (input[i] === '\\' && i + 1 < input.length && (input[i + 1] === '|' || input[i + 1] === '}')) {
      buf += input[i + 1]
      i += 1
      continue
    }
    if (input[i] === '|') {
      out.push(buf)
      buf = ''
      continue
    }
    buf += input[i]
  }
  out.push(buf)
  return out
}

function unescapeAiField(raw: string): string {
  return raw.trim().replace(/\\n/g, '\n').replace(/\\\|/g, '|').replace(/\\\}/g, '}')
}

function escapeAiField(raw: string): string {
  return raw.replace(/\r\n?/g, '\n').trim().replace(/\|/g, '\\|').replace(/\}/g, '\\}').replace(/\n/g, '\\n')
}

/** 解析单行 `{{ai: 槽位名 | 写作提示词 | deps=id1,id2}}` */
export function parseAiSlotToken(line: string): { aiKey: string; prompt: string; deps: string[] } | null {
  const m = AI_SLOT_LINE_RE.exec(line.trim())
  if (m == null) return null
  const parts = splitUnescapedPipe(m[1])
  const aiKey = unescapeAiField(parts[0] ?? '')
  if (aiKey === '') return null
  const deps: string[] = []
  const promptParts: string[] = []
  for (let i = 1; i < parts.length; i += 1) {
    const seg = parts[i].trim()
    const dm = /^deps\s*=\s*(.*)$/i.exec(seg)
    if (dm != null) {
      for (const item of dm[1].split(/[,，]/)) {
        const id = item.trim()
        if (id !== '' && !deps.includes(id)) deps.push(id)
      }
      continue
    }
    if (seg !== '') promptParts.push(unescapeAiField(seg))
  }
  return { aiKey, prompt: promptParts.join(' | '), deps }
}

/** 序列化 AI 生成块为 `{{ai: ...}}` 槽位文本 */
export function serializeAiSlotToken(aiKey: string, prompt: string, deps: string[] = []): string {
  const cleanKey = escapeAiField(aiKey) || 'AI段落'
  const cleanPrompt = escapeAiField(prompt)
  const cleanDeps = deps.map((d) => d.trim()).filter((d) => d !== '')
  const segs: string[] = [cleanKey]
  if (cleanPrompt !== '') segs.push(cleanPrompt)
  if (cleanDeps.length > 0) segs.push('deps=' + cleanDeps.join(','))
  return '{{ai: ' + segs.join(' | ') + '}}'
}

function parseTableStyleMods(mods: string[], body = ''): CoverTableStyle | undefined {
  for (const raw of [...mods, body.trim()]) {
    const x = raw.trim().replace(/^(?:框线|边框|样式|style|tableStyle)\s*[=:：]\s*/i, '').trim()
    if (x === '') continue
    if (/^(?:无边框|无框线|无框|borderless|noborder)$/i.test(x)) return 'borderless'
    if (/^(?:三线表|三线|threeLine)$/i.test(x)) return 'threeLine'
    if (/^(?:外双内单|doubleOuter)$/i.test(x)) return 'doubleOuter'
    if (/^(?:全网格|网格|有边框|grid)$/i.test(x)) return 'grid'
  }
  return undefined
}

function tableStyleLabel(ts: CoverTableStyle | undefined, borderless?: boolean): string {
  if (ts === 'borderless' || (ts == null && borderless === true)) return '无边框'
  if (ts === 'threeLine') return '三线表'
  if (ts === 'doubleOuter') return '外双内单'
  if (ts === 'grid') return '全网格'
  return ''
}

/**
 * 解析封面 MD 为带精确字符区间 `[start, end]` 的块列表（与 `src/covermd.ts` 同口径）。
 */
export function parseCoverBlocks(md: string): CoverBlock[] {
  if (md === '') return []
  const lines = splitLinesWithOffsets(md)
  const out: CoverBlock[] = []
  let seq = 0
  const nextId = (k: string): string => k + '-' + String(seq++)

  for (let i = 0; i < lines.length; i += 1) {
    const span = lines[i]
    const trimmed = span.text.trim()
    if (trimmed === '') continue

    // 0a. 独立动态表单表格占位行 `{{table:key}}`
    const ftTok = FORM_TABLE_TOKEN_RE.exec(trimmed)
    if (ftTok != null) {
      out.push({
        kind: 'formTable',
        id: nextId('ftbl'),
        start: span.start,
        end: span.end,
        raw: md.slice(span.start, span.end),
        formTableKey: ftTok[1],
      })
      continue
    }

    // 0a-2. 独立 AI 生成块 `{{ai: 槽位名 | 写作提示词 | deps=...}}`
    const aiTok = parseAiSlotToken(trimmed)
    if (aiTok != null) {
      out.push({
        kind: 'ai',
        id: nextId('ai'),
        start: span.start,
        end: span.end,
        raw: md.slice(span.start, span.end),
        aiKey: aiTok.aiKey,
        prompt: aiTok.prompt,
        deps: aiTok.deps,
      })
      continue
    }

    // 0a-3. 兼容 HTML 分节指令注释 `<!-- orientation: landscape; size: A3 -->`
    const htmlDir = parseSectionDirectiveComment(trimmed)
    if (htmlDir != null) {
      out.push({
        kind: 'orientation',
        id: nextId('ori'),
        start: span.start,
        end: span.end,
        raw: md.slice(span.start, span.end),
        orientation: htmlDir.orientation,
        ...(htmlDir.paperSize != null ? { paperSize: htmlDir.paperSize } : {}),
      })
      continue
    }

    // 0b. Markdown 标题 `# ` .. `######### `
    const mdH = /^(#{1,9})\s+(.+?)\s*#*\s*$/.exec(trimmed)
    if (mdH != null) {
      out.push({
        kind: 'heading',
        id: nextId('hd'),
        start: span.start,
        end: span.end,
        raw: md.slice(span.start, span.end),
        level: mdH[1].length,
        text: decodeCoverSoftBreaks(mdH[2].trim()),
      })
      continue
    }

    // 1. 可选前置标记 `【封面表格|...】`、`<!-- 表格|... -->` 或 `【表格|...】` + 管道表
    let tableStartIdx = i
    let borderless = false
    let tableStyle: CoverTableStyle | undefined
    const tm = MARK_RE.exec(trimmed)
    const tblCommentMeta = /^<!--\s*表格\s*[|｜](.+?)\s*-->$/.exec(trimmed)
    let tblMetaMods: string[] | null = null
    let tblMetaBody = ''
    if (tblCommentMeta != null) {
      tblMetaMods = tblCommentMeta[1].split(/[|｜]/).map((s) => s.trim()).filter((s) => s !== '')
    } else if (tm != null) {
      const parts = tm[1].split(/[|｜]/).map((s) => s.trim()).filter((s) => s !== '')
      const headName = parts[0] ?? ''
      if (headName === '封面表格' || headName === '表格') {
        tblMetaMods = parts.slice(1)
        tblMetaBody = tm[2] ?? ''
      }
    }
    if (tblMetaMods != null) {
      tableStyle = parseTableStyleMods(tblMetaMods, tblMetaBody)
      borderless = tableStyle === 'borderless'
      let fontSize: number | undefined
      for (const mod of tblMetaMods) {
        const sz = parseSizeToken(mod)
        if (sz != null) { fontSize = sz; break }
      }
      const colWidths = parseTableColWidthsMod(tblMetaMods)
      const rowHeights = parseTableRowHeightsMod(tblMetaMods)
      const formulas = parseTableFormulasMod(tblMetaMods)
      // 向下找紧随其后的管道表（允许中间夹空行）
      let k = i + 1
      while (k < lines.length && lines[k].text.trim() === '') k += 1
      if (isTableAt(lines, k)) {
        const headerRaw = splitPipeRow(lines[k].text)
        const sepRaw = splitPipeRow(lines[k + 1].text)
        const dataRaw: string[][] = []
        let j = k + 2
        while (
          j < lines.length &&
          lines[j].text.trim() !== '' &&
          lines[j].text.includes('|') &&
          !MARK_RE.test(lines[j].text.trim())
        ) {
          dataRaw.push(splitPipeRow(lines[j].text))
          j += 1
        }
        const endIdx = j - 1
        let cols = Math.max(headerRaw.length, sepRaw.length, 1)
        for (const r of dataRaw) if (r.length > cols) cols = r.length
        const headers = Array.from({ length: cols }, (_, c) => unescapeCell(headerRaw[c] ?? ''))
        const aligns = parseAlignsFromSep(sepRaw, cols)
        const rows = dataRaw.map((r) => Array.from({ length: cols }, (_, c) => unescapeCell(r[c] ?? '')))
        const start = lines[tableStartIdx].start
        const end = lines[endIdx].end
        out.push({
          kind: 'table',
          id: nextId('tbl'),
          start,
          end,
          raw: md.slice(start, end),
          borderless,
          ...(tableStyle != null ? { tableStyle } : {}),
          ...(fontSize != null ? { fontSize } : {}),
          ...(colWidths != null ? { colWidths } : {}),
          ...(rowHeights != null ? { rowHeights } : {}),
          ...(formulas != null ? { formulas } : {}),
          headers,
          aligns,
          rows,
          rawRows: [headerRaw, ...dataRaw],
        })
        i = endIdx
        continue
      }
    }

    // 2. 裸管道表
    if (isTableAt(lines, i)) {
      const headerRaw = splitPipeRow(lines[i].text)
      const sepRaw = splitPipeRow(lines[i + 1].text)
      const dataRaw: string[][] = []
      let j = i + 2
      while (
        j < lines.length &&
        lines[j].text.trim() !== '' &&
        lines[j].text.includes('|') &&
        !MARK_RE.test(lines[j].text.trim())
      ) {
        dataRaw.push(splitPipeRow(lines[j].text))
        j += 1
      }
      const endIdx = j - 1
      let cols = Math.max(headerRaw.length, sepRaw.length, 1)
      for (const r of dataRaw) if (r.length > cols) cols = r.length
      const headers = Array.from({ length: cols }, (_, c) => unescapeCell(headerRaw[c] ?? ''))
      const aligns = parseAlignsFromSep(sepRaw, cols)
      const rows = dataRaw.map((r) => Array.from({ length: cols }, (_, c) => unescapeCell(r[c] ?? '')))
      const start = lines[i].start
      const end = lines[endIdx].end
      out.push({
        kind: 'table',
        id: nextId('tbl'),
        start,
        end,
        raw: md.slice(start, end),
        borderless: false,
        headers,
        aligns,
        rows,
        rawRows: [headerRaw, ...dataRaw],
      })
      i = endIdx
      continue
    }

    // 3. 带【…】标记的行
    if (tm != null) {
      const parts = tm[1].split(/[|｜]/).map((s) => s.trim()).filter((s) => s !== '')
      const markerName = parts[0] ?? ''
      const mods = parts.slice(1)
      const bodyRaw = stripClosing(tm[2] ?? '', markerName)

      // 3a) 分页
      if (markerName === '封面分页') {
        const parsed = parseOrientAndSizeTokens([...mods, bodyRaw.trim()])
        out.push({
          kind: 'pagebreak',
          id: nextId('pb'),
          start: span.start,
          end: span.end,
          raw: md.slice(span.start, span.end),
          ...(parsed.orientation != null ? { orientation: parsed.orientation } : {}),
          ...(parsed.paperSize != null ? { paperSize: parsed.paperSize } : {}),
        })
        continue
      }

      // 3b) 页面方向
      if (markerName === '页面方向' || markerName === '封面方向') {
        const parsed = parseOrientAndSizeTokens([...mods, bodyRaw.trim()])
        const orientation: CoverBlockOrientation = parsed.orientation ?? 'portrait'
        out.push({
          kind: 'orientation',
          id: nextId('ori'),
          start: span.start,
          end: span.end,
          raw: md.slice(span.start, span.end),
          orientation,
          ...(parsed.paperSize != null ? { paperSize: parsed.paperSize } : {}),
        })
        continue
      }

      // 3b-2) 页边距
      if (markerName === '页边距' || markerName === '页面边距') {
        const margins = parseMarginsMods(mods, bodyRaw)
        if (margins != null) {
          out.push({
            kind: 'margins',
            id: nextId('mar'),
            start: span.start,
            end: span.end,
            raw: md.slice(span.start, span.end),
            margins,
          })
          continue
        }
      }

      // 3c) 空行
      if (markerName === '封面空行') {
        let spaceBefore: number | undefined
        let spaceAfter: number | undefined
        let lineSpacing: number | undefined
        const extraModifiers: string[] = []
        for (const m of mods) {
          const sb = parseSpaceToken(m, 'before', 16)
          if (sb != null) { spaceBefore = sb; continue }
          const sa = parseSpaceToken(m, 'after', 16)
          if (sa != null) { spaceAfter = sa; continue }
          const ls = parseLineSpacingToken(m)
          if (ls != null) { lineSpacing = ls; continue }
          extraModifiers.push(m)
        }
        out.push({
          kind: 'blank',
          id: nextId('blk'),
          start: span.start,
          end: span.end,
          raw: md.slice(span.start, span.end),
          count: parseBlankRepeat(bodyRaw),
          ...(spaceBefore != null ? { spaceBefore } : {}),
          ...(spaceAfter != null ? { spaceAfter } : {}),
          ...(lineSpacing != null ? { lineSpacing } : {}),
          extraModifiers,
        })
        continue
      }

      // 3d) 图片
      const imgRole = IMAGE_MARKER_ROLE[markerName]
      if (imgRole != null) {
        let align: CoverBlockAlign | undefined
        let rotate: CoverImageRotate | undefined
        const extraModifiers: string[] = []
        for (const m of mods) {
          const a = parseAlignToken(m)
          if (a != null) { align = a; continue }
          const r = parseImageRotateToken(m)
          if (r != null) { rotate = r; continue }
          extraModifiers.push(m)
        }
        const trimmedBody = bodyRaw.trim()
        const bar = trimmedBody.search(/[|｜]/)
        const path = (bar < 0 ? trimmedBody : trimmedBody.slice(0, bar)).trim().replace(/^["'“”]|["'“”]$/g, '')
        const rest = bar < 0 ? '' : trimmedBody.slice(bar + 1)
        const width = parseImageWidth(rest)
        for (const part of rest.split(/[|｜]/)) {
          const a = parseAlignToken(part)
          if (a != null) align = a
          const r = parseImageRotateToken(part)
          if (r != null) rotate = r
        }
        out.push({
          kind: 'image',
          id: nextId('img'),
          start: span.start,
          end: span.end,
          raw: md.slice(span.start, span.end),
          role: imgRole,
          markerName,
          path,
          ...(width != null ? { width } : {}),
          ...(align != null ? { align } : {}),
          ...(rotate != null && rotate !== 0 ? { rotate } : {}),
          extraModifiers,
        })
        continue
      }

      // 3d-2) 动态表单表格
      if (markerName === '动态表格' || markerName === '表单表格') {
        const key = bodyRaw.trim().replace(/^\{\{\s*table\s*:\s*|\s*\}\}$/g, '').trim()
        const ts = parseTableStyleMods(mods)
        out.push({
          kind: 'formTable',
          id: nextId('ftbl'),
          start: span.start,
          end: span.end,
          raw: md.slice(span.start, span.end),
          formTableKey: key,
          ...(ts === 'borderless' ? { borderless: true } : {}),
          ...(ts != null ? { tableStyle: ts } : {}),
        })
        continue
      }

      const parseBlockStyleMods = (modList: string[], defaultPt: number) => {
        let font: string | undefined
        let westFont: string | undefined
        let size: number | undefined
        let bold: boolean | undefined
        let italic: boolean | undefined
        let underline: boolean | undefined
        let strike: boolean | undefined
        let color: string | undefined
        let align: CoverBlockAlign | undefined
        let spaceBefore: number | undefined
        let spaceAfter: number | undefined
        let lineSpacing: number | undefined
        let firstLineIndent: number | undefined
        const extraModifiers: string[] = []
        for (const m of modList) {
          const sz = parseSizeToken(m)
          if (sz != null) size = sz
        }
        const refPt = size ?? defaultPt
        for (const m of modList) {
          const fn = parseFontToken(m)
          if (fn != null) { font = fn; continue }
          const wf = parseWestFontToken(m)
          if (wf != null) { westFont = wf; continue }
          if (parseSizeToken(m) != null) continue
          const bd = parseBoldToken(m)
          if (bd != null) { bold = bd; continue }
          const it = parseItalicToken(m)
          if (it != null) { italic = it; continue }
          const ul = parseUnderlineToken(m)
          if (ul != null) { underline = ul; continue }
          const st = parseStrikeToken(m)
          if (st != null) { strike = st; continue }
          const cl = parseColorToken(m)
          if (cl != null) { color = cl; continue }
          const a = parseAlignToken(m)
          if (a != null) { align = a; continue }
          const sb = parseSpaceToken(m, 'before', refPt)
          if (sb != null) { spaceBefore = sb; continue }
          const sa = parseSpaceToken(m, 'after', refPt)
          if (sa != null) { spaceAfter = sa; continue }
          const ls = parseLineSpacingToken(m)
          if (ls != null) { lineSpacing = ls; continue }
          const ind = parseFirstLineIndentToken(m)
          if (ind != null) { firstLineIndent = ind; continue }
          extraModifiers.push(m)
        }
        return {
          ...(font != null ? { font } : {}),
          ...(westFont != null ? { westFont } : {}),
          ...(size != null ? { size } : {}),
          ...(bold != null ? { bold } : {}),
          ...(italic != null ? { italic } : {}),
          ...(underline != null ? { underline } : {}),
          ...(strike != null ? { strike } : {}),
          ...(color != null ? { color } : {}),
          ...(align != null ? { align } : {}),
          ...(spaceBefore != null ? { spaceBefore } : {}),
          ...(spaceAfter != null ? { spaceAfter } : {}),
          ...(lineSpacing != null ? { lineSpacing } : {}),
          ...(firstLineIndent != null ? { firstLineIndent } : {}),
          ...(extraModifiers.length > 0 ? { extraModifiers } : {}),
        }
      }

      // 3d-3) 标题1..9
      const hm = HEADING_MARKER_RE.exec(markerName)
      if (hm != null) {
        const level = Number(hm[1])
        out.push({
          kind: 'heading',
          id: nextId('hd'),
          start: span.start,
          end: span.end,
          raw: md.slice(span.start, span.end),
          level,
          text: decodeCoverSoftBreaks(bodyRaw.trim()),
          ...parseBlockStyleMods(mods, 16),
        })
        continue
      }

      // 3d-4) 图注 / 表注
      if (markerName === '图注' || markerName === '表注') {
        out.push({
          kind: markerName === '图注' ? 'figureCaption' : 'tableCaption',
          id: nextId(markerName === '图注' ? 'fc' : 'tc'),
          start: span.start,
          end: span.end,
          raw: md.slice(span.start, span.end),
          text: decodeCoverSoftBreaks(bodyRaw.trim()),
          ...parseBlockStyleMods(mods, 10.5),
        })
        continue
      }

      // 3e) 文字块（标准 `【段落|...】` 与存量旧标记一次性薄映射）
      if (TEXT_MARKER_NAMES.has(markerName)) {
        const legacy = LEGACY_COVER_MARKER_PROPS[markerName]
        let font: string | undefined
        let westFont: string | undefined
        let size: number | undefined
        let bold: boolean | undefined
        let italic: boolean | undefined
        let underline: boolean | undefined
        let strike: boolean | undefined
        let color: string | undefined
        let align: CoverBlockAlign | undefined
        let spaceBefore: number | undefined
        let spaceAfter: number | undefined
        let lineSpacing: number | undefined
        let firstLineIndent: number | undefined
        const extraModifiers: string[] = []
        for (const m of mods) {
          const sz = parseSizeToken(m)
          if (sz != null) size = sz
        }
        const basePt = size ?? legacy?.size ?? 12
        for (const m of mods) {
          const fn = parseFontToken(m)
          if (fn != null) { font = fn; continue }
          const wf = parseWestFontToken(m)
          if (wf != null) { westFont = wf; continue }
          if (parseSizeToken(m) != null) continue
          const bd = parseBoldToken(m)
          if (bd != null) { bold = bd; continue }
          const it = parseItalicToken(m)
          if (it != null) { italic = it; continue }
          const ul = parseUnderlineToken(m)
          if (ul != null) { underline = ul; continue }
          const st = parseStrikeToken(m)
          if (st != null) { strike = st; continue }
          const cl = parseColorToken(m)
          if (cl != null) { color = cl; continue }
          const a = parseAlignToken(m)
          if (a != null) { align = a; continue }
          const sb = parseSpaceToken(m, 'before', basePt)
          if (sb != null) { spaceBefore = sb; continue }
          const sa = parseSpaceToken(m, 'after', basePt)
          if (sa != null) { spaceAfter = sa; continue }
          const ls = parseLineSpacingToken(m)
          if (ls != null) { lineSpacing = ls; continue }
          const ind = parseFirstLineIndentToken(m)
          if (ind != null) { firstLineIndent = ind; continue }
          extraModifiers.push(m)
        }
        const effFont = font ?? legacy?.font
        const effSize = size ?? legacy?.size
        const effBold = bold ?? legacy?.bold
        const effAlign = align ?? legacy?.align
        const effLineSpacing = lineSpacing ?? legacy?.lineSpacing
        const trimmedBody = bodyRaw.trim()
        const prefixedAi = parseAiSlotToken(trimmedBody)
        if (prefixedAi != null) {
          out.push({
            kind: 'ai',
            id: nextId('ai'),
            start: span.start,
            end: span.end,
            raw: md.slice(span.start, span.end),
            aiKey: prefixedAi.aiKey,
            prompt: prefixedAi.prompt,
            deps: prefixedAi.deps,
            ...(effFont != null ? { font: effFont } : {}),
            ...(westFont != null ? { westFont } : {}),
            ...(effSize != null ? { size: effSize } : {}),
            ...(effBold != null ? { bold: effBold } : {}),
            ...(italic != null ? { italic } : {}),
            ...(underline != null ? { underline } : {}),
            ...(strike != null ? { strike } : {}),
            ...(color != null ? { color } : {}),
            ...(effAlign != null ? { align: effAlign } : {}),
            ...(spaceBefore != null ? { spaceBefore } : {}),
            ...(spaceAfter != null ? { spaceAfter } : {}),
            ...(effLineSpacing != null ? { lineSpacing: effLineSpacing } : {}),
            ...(firstLineIndent != null ? { firstLineIndent } : {}),
            ...(extraModifiers.length > 0 ? { extraModifiers } : {}),
          })
          continue
        }
        out.push({
          kind: 'text',
          id: nextId('txt'),
          start: span.start,
          end: span.end,
          raw: md.slice(span.start, span.end),
          explicitMarker: true,
          ...(effFont != null ? { font: effFont } : {}),
          ...(westFont != null ? { westFont } : {}),
          ...(effSize != null ? { size: effSize } : {}),
          ...(effBold != null ? { bold: effBold } : {}),
          ...(italic != null ? { italic } : {}),
          ...(underline != null ? { underline } : {}),
          ...(strike != null ? { strike } : {}),
          ...(color != null ? { color } : {}),
          ...(effAlign != null ? { align: effAlign } : {}),
          ...(spaceBefore != null ? { spaceBefore } : {}),
          ...(spaceAfter != null ? { spaceAfter } : {}),
          ...(effLineSpacing != null ? { lineSpacing: effLineSpacing } : {}),
          ...(firstLineIndent != null ? { firstLineIndent } : {}),
          extraModifiers,
          text: decodeCoverSoftBreaks(trimmedBody),
        })
        continue
      }
    }

    // 4. 无标记普通行 → 普通段落（缺省回落当前生效格式库）
    out.push({
      kind: 'text',
      id: nextId('txt'),
      start: span.start,
      end: span.end,
      raw: md.slice(span.start, span.end),
      explicitMarker: false,
      extraModifiers: [],
      text: decodeCoverSoftBreaks(trimmed),
    })
  }

  return out
}

function buildParaStyleMods(b: {
  font?: string
  westFont?: string
  size?: number
  bold?: boolean
  italic?: boolean
  underline?: boolean
  strike?: boolean
  color?: string
  align?: CoverBlockAlign
  spaceBefore?: number
  spaceAfter?: number
  lineSpacing?: number
  firstLineIndent?: number
  extraModifiers?: string[]
}): string[] {
  const mods: string[] = []
  if (b.font != null && b.font.trim() !== '') mods.push('字体=' + b.font.trim())
  if (b.westFont != null && b.westFont.trim() !== '') mods.push('西文字体=' + b.westFont.trim())
  if (b.size != null && Number.isFinite(b.size) && b.size > 0) mods.push('字号=' + String(round1(b.size)) + 'pt')
  if (b.bold === true) mods.push('加粗')
  else if (b.bold === false) mods.push('常规')
  if (b.italic === true) mods.push('斜体')
  if (b.underline === true) mods.push('下划线')
  if (b.strike === true) mods.push('删除线')
  if (b.color != null && b.color.trim() !== '') mods.push('颜色=' + b.color.trim())
  if (b.align != null) mods.push(coverAlignLabel(b.align))
  if (b.spaceBefore != null) mods.push('段前=' + String(b.spaceBefore) + 'pt')
  if (b.spaceAfter != null) mods.push('段后=' + String(b.spaceAfter) + 'pt')
  if (b.lineSpacing != null) mods.push('行距=' + String(b.lineSpacing))
  if (b.firstLineIndent != null) mods.push('首行缩进=' + String(b.firstLineIndent))
  for (const m of b.extraModifiers ?? []) mods.push(m)
  return mods
}

/** 将单个封面块无损序列化回封面 MD（保留变量 {{...}}、对齐与间距修饰） */
export function serializeCoverBlock(b: CoverBlock): string {
  if (b.kind === 'pagebreak') {
    const mods: string[] = []
    if (b.orientation === 'landscape') mods.push('横向')
    else if (b.orientation === 'portrait') mods.push('纵向')
    if (b.paperSize != null) mods.push(b.paperSize)
    return mods.length > 0 ? '【封面分页|' + mods.join('|') + '】' : '【封面分页】'
  }
  if (b.kind === 'orientation') {
    return '【页面方向】' + (b.orientation === 'landscape' ? '横向' : '纵向') + (b.paperSize != null ? ' ' + b.paperSize : '')
  }
  if (b.kind === 'margins') {
    const parts: string[] = []
    const fmt = (v: number): string => String(round2(Math.max(0.5, Math.min(8, v))))
    if (b.margins.top != null && Number.isFinite(b.margins.top)) parts.push('上=' + fmt(b.margins.top))
    if (b.margins.bottom != null && Number.isFinite(b.margins.bottom)) parts.push('下=' + fmt(b.margins.bottom))
    if (b.margins.left != null && Number.isFinite(b.margins.left)) parts.push('左=' + fmt(b.margins.left))
    if (b.margins.right != null && Number.isFinite(b.margins.right)) parts.push('右=' + fmt(b.margins.right))
    return parts.length > 0 ? '【页边距|' + parts.join('|') + '】' : ''
  }
  if (b.kind === 'blank') {
    const mods: string[] = []
    if (b.spaceBefore != null) mods.push('段前=' + String(b.spaceBefore) + 'pt')
    if (b.spaceAfter != null) mods.push('段后=' + String(b.spaceAfter) + 'pt')
    if (b.lineSpacing != null) mods.push('行距=' + String(b.lineSpacing))
    for (const m of b.extraModifiers) mods.push(m)
    const head = '【封面空行' + (mods.length > 0 ? '|' + mods.join('|') : '') + '】'
    const n = Math.max(1, Math.min(30, Math.floor(b.count || 1)))
    return n > 1 ? head + '×' + String(n) : head
  }
  if (b.kind === 'image') {
    const marker = b.markerName || ROLE_DEFAULT_MARKER[b.role]
    const head = '【' + marker + (b.extraModifiers.length > 0 ? '|' + b.extraModifiers.join('|') : '') + '】'
    const tail: string[] = [b.path]
    if (b.width != null && b.width > 0) tail.push('宽=' + String(b.width) + 'cm')
    if (b.align != null) tail.push(coverAlignLabel(b.align))
    const rot = normalizeImageRotate(b.rotate)
    if (rot !== 0) tail.push('旋转=' + String(rot))
    return head + tail.join('|')
  }
  if (b.kind === 'formTable') {
    const lbl = tableStyleLabel(b.tableStyle, b.borderless)
    return '【动态表格' + (lbl !== '' ? '|' + lbl : '') + '】' + b.formTableKey
  }
  if (b.kind === 'ai') {
    const tok = serializeAiSlotToken(b.aiKey, b.prompt, b.deps)
    const mods = buildParaStyleMods(b)
    return mods.length > 0 ? '【段落|' + mods.join('|') + '】' + tok : tok
  }
  if (b.kind === 'heading') {
    const lv = Math.max(1, Math.min(9, b.level || 1))
    const mods = buildParaStyleMods(b)
    return '【标题' + String(lv) + (mods.length > 0 ? '|' + mods.join('|') : '') + '】' + encodeCoverSoftBreaks(b.text)
  }
  if (b.kind === 'figureCaption' || b.kind === 'tableCaption') {
    const marker = b.kind === 'figureCaption' ? '图注' : '表注'
    const mods = buildParaStyleMods(b)
    return '【' + marker + (mods.length > 0 ? '|' + mods.join('|') : '') + '】' + encodeCoverSoftBreaks(b.text)
  }
  if (b.kind === 'table') {
    let cols = Math.max(b.headers.length, b.aligns.length, 1)
    for (const r of b.rows) if (r.length > cols) cols = r.length
    let effHeaders = Array.from({ length: cols }, (_, c) => b.headers[c] ?? '')
    let effRows = b.rows.map((r) => Array.from({ length: cols }, (_, c) => r[c] ?? ''))
    const formulaJson = serializeFormulaMapJson(b.formulas)
    if (formulaJson !== '' && b.formulas != null) {
      const recalc = recalculateTableGrid([effHeaders, ...effRows], b.formulas)
      effHeaders = recalc.rows[0] ?? effHeaders
      effRows = recalc.rows.slice(1)
    }
    const hd = Array.from({ length: cols }, (_, c) => escapeCell(effHeaders[c] ?? ''))
    const sep = Array.from({ length: cols }, (_, c) => {
      const a = b.aligns[c] ?? 'left'
      return a === 'center' ? ':--:' : a === 'right' ? '--:' : ':--'
    })
    const out: string[] = []
    const tblMods: string[] = []
    const lbl = tableStyleLabel(b.tableStyle, b.borderless)
    if (lbl !== '') tblMods.push(lbl)
    if (b.fontSize != null && Number.isFinite(b.fontSize) && b.fontSize >= 6 && b.fontSize <= 72) {
      tblMods.push('字号=' + String(round1(b.fontSize)) + 'pt')
    }
    if (b.colWidths != null && b.colWidths.length > 0) {
      tblMods.push('列宽=' + b.colWidths.map((w) => String(round2(w))).join(','))
    }
    if (b.rowHeights != null && b.rowHeights.some((h) => h != null && h > 0)) {
      tblMods.push('行高=' + b.rowHeights.map((h) => (h != null && h > 0 ? String(round1(h)) : '0')).join(','))
    }
    if (formulaJson !== '') {
      tblMods.push('公式=' + formulaJson)
    }
    if (tblMods.length > 0) out.push('【封面表格|' + tblMods.join('|') + '】')
    out.push('| ' + hd.join(' | ') + ' |')
    out.push('| ' + sep.join(' | ') + ' |')
    for (const r of effRows) {
      const cells = Array.from({ length: cols }, (_, c) => escapeCell(r[c] ?? ''))
      out.push('| ' + cells.join(' | ') + ' |')
    }
    return out.join('\n')
  }
  // text（统一序列化为显式排版属性 `【段落|...】`）
  if (b.kind !== 'text') return ''
  const mods = buildParaStyleMods(b)
  return '【段落' + (mods.length > 0 ? '|' + mods.join('|') : '') + '】' + encodeCoverSoftBreaks(b.text)
}

function detectEol(md: string): string {
  return md.includes('\r\n') ? '\r\n' : '\n'
}

/** 精确替换目标封面块 `[start, end]` 切片，未动块与空行 100% 原样保留 */
export function replaceCoverBlockSlice(
  md: string,
  block: Pick<CoverBlockBase, 'start' | 'end'>,
  nextLineMd: string,
): string {
  const eol = detectEol(md)
  const payload = eol === '\r\n' ? nextLineMd.replace(/\r?\n/g, '\r\n') : nextLineMd
  return md.slice(0, block.start) + payload + md.slice(block.end)
}

/** 在目标封面块之后插入新块（`block == null` 时追加到末尾或写入空文档） */
export function insertCoverBlockAfter(
  md: string,
  block: Pick<CoverBlockBase, 'start' | 'end'> | null,
  newLineMd: string,
): string {
  const eol = detectEol(md)
  const payload = eol === '\r\n' ? newLineMd.replace(/\r?\n/g, '\r\n') : newLineMd
  if (block == null) {
    if (md.trim() === '') return payload
    return md.replace(/(?:\r?\n)+$/, '') + eol + payload
  }
  const before = md.slice(0, block.end)
  const after = md.slice(block.end)
  if (after === '') return before + eol + payload
  if (/^\r?\n/.test(after)) return before + eol + payload + after
  return before + eol + payload + eol + after
}

/** 在目标封面块之前插入新块（用于“上方加空行”等） */
export function insertCoverBlockBefore(
  md: string,
  block: Pick<CoverBlockBase, 'start' | 'end'>,
  newLineMd: string,
): string {
  const eol = detectEol(md)
  const payload = eol === '\r\n' ? newLineMd.replace(/\r?\n/g, '\r\n') : newLineMd
  const before = md.slice(0, block.start)
  const after = md.slice(block.start)
  if (before === '') return payload + eol + after
  if (/\r?\n$/.test(before)) return before + payload + eol + after
  return before + eol + payload + eol + after
}

/**
 * 在目标块上方或下方插入一行标准空白可编辑段落（`【段落】`），
 * 完整保留原有换行风格与其余块文本，返回新文本与新块起始偏移供编辑器自动聚焦。
 */
export function insertCoverParagraphAround(
  md: string,
  block: Pick<CoverBlockBase, 'start' | 'end'>,
  where: 'before' | 'after',
): { md: string; insertOffset: number } {
  const eol = detectEol(md)
  const payload = '【段落】'
  if (where === 'before') {
    const before = md.slice(0, block.start)
    const after = md.slice(block.start)
    if (before === '') return { md: payload + eol + after, insertOffset: 0 }
    if (/\r?\n$/.test(before)) return { md: before + payload + eol + after, insertOffset: before.length }
    return { md: before + eol + payload + eol + after, insertOffset: before.length + eol.length }
  }
  const before = md.slice(0, block.end)
  const after = md.slice(block.end)
  const insertOffset = before.length + eol.length
  if (after === '') return { md: before + eol + payload, insertOffset }
  if (/^\r?\n/.test(after)) return { md: before + eol + payload + after, insertOffset }
  return { md: before + eol + payload + eol + after, insertOffset }
}

function isCoverDirectiveKind(kind: CoverBlock['kind']): boolean {
  return kind === 'pagebreak' || kind === 'orientation' || kind === 'margins'
}

function directiveOrientationOf(directive: string): CoverBlockOrientation | null {
  if (/横向/.test(directive)) return 'landscape'
  if (/纵向/.test(directive)) return 'portrait'
  return null
}

/**
 * 在目标块前/后按需插入分页或方向分节指令（如 `【封面分页】`、`【封面分页|横向】`、`【封面分页|纵向】`）。
 * 智能防空白页与防重复：
 *  - 首内容块不插入冗余前分页（若带方向则改用 `【页面方向】横向/纵向`）；
 *  - 紧邻已有同类 `pagebreak`/`orientation` 指令时不重复叠加，带方向时就地替换；
 *  - 末内容块不插入冗余尾分页。
 */
export function insertCoverDirectiveAround(
  md: string,
  block: Pick<CoverBlockBase, 'id' | 'start' | 'end'>,
  beforeDirective?: string,
  afterDirective?: string,
): string {
  const beforeDir = (beforeDirective ?? '').trim()
  const afterDir = (afterDirective ?? '').trim()
  if (beforeDir === '' && afterDir === '') return md

  const blocks = parseCoverBlocks(md)
  const idx = blocks.findIndex((b) => b.start === block.start && b.end === block.end)
    >= 0
    ? blocks.findIndex((b) => b.start === block.start && b.end === block.end)
    : blocks.findIndex((b) => b.id === block.id)
  if (idx < 0) return md

  const target = blocks[idx]
  const prev = blocks[idx - 1]
  const next = blocks[idx + 1]
  const hasContentBefore = blocks.slice(0, idx).some((b) => !isCoverDirectiveKind(b.kind))
  const hasContentAfter = blocks.slice(idx + 1).some((b) => !isCoverDirectiveKind(b.kind))

  let nextMd = md

  // 先处理后置指令，保持 target.start / prev 偏移稳定
  if (afterDir !== '' && hasContentAfter) {
    const afterOri = directiveOrientationOf(afterDir)
    if (next?.kind === 'pagebreak') {
      if (afterOri != null && next.orientation !== afterOri) {
        nextMd = replaceCoverBlockSlice(nextMd, next, afterDir)
      }
    } else {
      nextMd = insertCoverBlockAfter(nextMd, target, afterDir)
    }
  }

  // 再处理前置指令
  if (beforeDir !== '') {
    const beforeOri = directiveOrientationOf(beforeDir)
    if (!hasContentBefore) {
      if (beforeOri != null) {
        const oriLine = '【页面方向】' + (beforeOri === 'landscape' ? '横向' : '纵向')
        if (prev != null && (prev.kind === 'orientation' || prev.kind === 'pagebreak')) {
          nextMd = replaceCoverBlockSlice(nextMd, prev, oriLine)
        } else {
          nextMd = insertCoverBlockBefore(nextMd, target, oriLine)
        }
      }
    } else if (prev != null && (prev.kind === 'pagebreak' || prev.kind === 'orientation')) {
      if (beforeOri != null) {
        nextMd = replaceCoverBlockSlice(nextMd, prev, beforeDir)
      }
    } else {
      nextMd = insertCoverBlockBefore(nextMd, target, beforeDir)
    }
  }

  return nextMd
}

/** 精确删除目标封面块切片，不留多余空行 */
export function deleteCoverBlockSlice(
  md: string,
  block: Pick<CoverBlockBase, 'start' | 'end'>,
): string {
  const before = md.slice(0, block.start)
  const after = md.slice(block.end)
  if (before === '') return after.replace(/^(?:\r?\n)+/, '')
  if (after === '') return before.replace(/(?:\r?\n)+$/, '')
  if (/\r?\n$/.test(before) && /^\r?\n/.test(after)) return before + after.replace(/^\r?\n/, '')
  return before + after
}

/** 封面段内插入分页/方向指令拆分时记录的前后半段指纹 */
export interface CoverSplitOriginRecord {
  beforeTrim: string
  afterTrim: string
}

const COVER_SENTENCE_END_RE = /[。！？.!?;；]$/

/**
 * 删除封面分页/页面方向指令块时的智能回合并：
 * - 若前后块同为 text，且命中段内拆分指纹 splitOrigins 或前段不以句末终结标点结尾，
 *   则把前后两半文字行无损合回原单行（保留前块样式）；
 * - 否则仅删除指令块，保持前后两行独立。
 */
export function removeCoverDirectiveBlockSmart(
  md: string,
  blocks: ReadonlyArray<CoverBlock>,
  target: CoverPageBreakBlock | CoverOrientationBlock | CoverMarginsBlock,
  splitOrigins?: ReadonlyArray<CoverSplitOriginRecord>,
): { next: string; merged: boolean; consumedOriginIdx: number } {
  const idx = blocks.findIndex((x) => x.id === target.id || (x.start === target.start && x.end === target.end))
  if (idx < 0) return { next: deleteCoverBlockSlice(md, target), merged: false, consumedOriginIdx: -1 }
  const prev = blocks[idx - 1]
  const next = blocks[idx + 1]
  if (prev?.kind === 'text' && next?.kind === 'text') {
    const prevTrim = prev.text.trim()
    const nextTrim = next.text.trim()
    const originIdx = splitOrigins != null
      ? splitOrigins.findIndex((o) => o.beforeTrim === prevTrim && o.afterTrim === nextTrim)
      : -1
    const plainEnd = prev.text
      .replace(/<\/?(?:span|font|u|b|strong|i|em|s|del|strike|code)\b[^>]*>/gi, '')
      .replace(/\*\*|__|~~|\*/g, '')
      .replace(/〖\/?(?:粗|色(?::#[0-9a-fA-F]{3,6})?)〗|【\/?粗】/g, '')
      .trimEnd()
    if (originIdx >= 0 || !COVER_SENTENCE_END_RE.test(plainEnd)) {
      const mergedMd = serializeCoverBlock({ ...prev, text: prev.text + next.text })
      const eol = detectEol(md)
      const payload = eol === '\r\n' ? mergedMd.replace(/\r?\n/g, '\r\n') : mergedMd
      return {
        next: md.slice(0, prev.start) + payload + md.slice(next.end),
        merged: true,
        consumedOriginIdx: originIdx,
      }
    }
  }
  return { next: deleteCoverBlockSlice(md, target), merged: false, consumedOriginIdx: -1 }
}

/** 移动单个块到目标块之前或之后（支持拖拽重排与上下移动，未动块原样保留） */
export function moveCoverBlock(
  md: string,
  from: Pick<CoverBlockBase, 'start' | 'end' | 'raw'>,
  to: Pick<CoverBlockBase, 'start' | 'end' | 'raw'>,
  position?: 'before' | 'after',
): string {
  if (from.start === to.start && from.end === to.end) return md
  if (from.start < to.start) {
    const pos = position ?? 'after'
    const inserted = pos === 'before'
      ? insertCoverBlockBefore(md, to, from.raw)
      : insertCoverBlockAfter(md, to, from.raw)
    return deleteCoverBlockSlice(inserted, from)
  }
  const pos = position ?? 'before'
  const removed = deleteCoverBlockSlice(md, from)
  return pos === 'after'
    ? insertCoverBlockAfter(removed, to, from.raw)
    : insertCoverBlockBefore(removed, to, from.raw)
}

export type CoverCaptionActionResult =
  | { action: 'focus'; targetIdx: number; targetId: string; selectText: string }
  | { action: 'insert'; nextMd: string; targetIdx: number; targetId: string; selectText: string }

/** 检查封面/配套材料图片块相邻（优先正下方，兼容正上方前置图注）是否已有 figureCaption */
export function findAdjacentCoverFigureCaptionIdx(blocks: ReadonlyArray<CoverBlock>, imgIdx: number): number {
  if (imgIdx < 0 || imgIdx >= blocks.length) return -1
  if (blocks[imgIdx + 1]?.kind === 'figureCaption') return imgIdx + 1
  if (blocks[imgIdx - 1]?.kind === 'figureCaption') return imgIdx - 1
  return -1
}

/** 检查封面/配套材料表格块紧邻正上方是否已有 tableCaption */
export function findCoverTableCaptionAboveIdx(blocks: ReadonlyArray<CoverBlock>, tblIdx: number): number {
  if (tblIdx <= 0 || tblIdx >= blocks.length) return -1
  return blocks[tblIdx - 1]?.kind === 'tableCaption' ? tblIdx - 1 : -1
}

/** 封面/配套材料图片一键「+ 图注 / 编辑图注」：已有紧邻图注直接聚焦，否则在图片正下方插入 `【图注】图名` */
export function resolveCoverFigureCaptionAction(
  md: string,
  blocks: ReadonlyArray<CoverBlock>,
  imgIdx: number,
): CoverCaptionActionResult | null {
  const blk = blocks[imgIdx]
  if (blk == null || blk.kind !== 'image') return null
  const existingIdx = findAdjacentCoverFigureCaptionIdx(blocks, imgIdx)
  if (existingIdx >= 0) {
    const existing = blocks[existingIdx] as CoverCaptionBlock
    return {
      action: 'focus',
      targetIdx: existingIdx,
      targetId: existing.id,
      selectText: existing.text,
    }
  }
  const nextMd = insertCoverBlockAfter(md, blk, '【图注】图名')
  const reparsed = parseCoverBlocks(nextMd)
  const insertedIdx = reparsed.findIndex((b) => b.kind === 'figureCaption' && b.start >= blk.end)
  const safeIdx = insertedIdx >= 0 ? insertedIdx : imgIdx + 1
  const inserted = reparsed[safeIdx]
  return {
    action: 'insert',
    nextMd,
    targetIdx: safeIdx,
    targetId: inserted?.id ?? '',
    selectText: '图名',
  }
}

/** 封面/配套材料表格一键「+ 表注 / 编辑表注」：正上方已有表注直接聚焦，否则在表格正上方插入 `【表注】表名` */
export function resolveCoverTableCaptionAction(
  md: string,
  blocks: ReadonlyArray<CoverBlock>,
  tblIdx: number,
): CoverCaptionActionResult | null {
  const blk = blocks[tblIdx]
  if (blk == null || blk.kind !== 'table') return null
  const existingIdx = findCoverTableCaptionAboveIdx(blocks, tblIdx)
  if (existingIdx >= 0) {
    const existing = blocks[existingIdx] as CoverCaptionBlock
    return {
      action: 'focus',
      targetIdx: existingIdx,
      targetId: existing.id,
      selectText: existing.text,
    }
  }
  const nextMd = insertCoverBlockBefore(md, blk, '【表注】表名')
  const reparsed = parseCoverBlocks(nextMd)
  const insertedIdx = reparsed.findIndex((b) => b.kind === 'tableCaption' && b.start >= blk.start)
  const safeIdx = insertedIdx >= 0 ? insertedIdx : tblIdx
  const inserted = reparsed[safeIdx]
  return {
    action: 'insert',
    nextMd,
    targetIdx: safeIdx,
    targetId: inserted?.id ?? '',
    selectText: '表名',
  }
}
