/**
 * 版本对比（RedlineView）全局排版同源解析、整表聚合与纯函数差异引擎（零 React / DOM 依赖）。
 *
 * 供 `src/client/redline-render.ts` 与 Node 24 原生行为单测直接复用：
 *  1. 复用 `src/tablemerge.ts`（`parseTableMerges` / `parseTableColAligns` / `isTableSeparatorCells`）与
 *     `src/client/blockparse.ts`（`parseTableMetaLine` / `parseBlockStyleDirective` / `parseBodyAiBlockHeader` /
 *     `BODY_AI_BLOCK_END_RE` / `parseBodyAiToken` / `splitPipeRow`）及 `src/doc-metrics.ts`（`parseSectionDirectiveComment`）；
 *  2. 将连续表格块（含前置 `<!-- 表格|... -->` 元信息行、表头、分隔行与全部数据行）聚合为整张表格对比块，
 *     真实还原 `colSpan`/`rowSpan`/`vmerge` 并彻底隐藏 `【合并左】`/`【合并上】` 占位格与单元格内联属性标记；
 *  3. 识别并语义化分页符、页面方向/纸幅指令、独立行 `<!-- fmt/style:... -->`、AI 段落块（脱壳保留正文差异）与图片样式指令，
 *     杜绝原始 HTML 注释与表格标记裸露。
 */
import {
  alignKey,
  compareRichRuns,
  diffSegments,
  extractBlockFmtDiff,
  normalizeEquivalentMd,
  type RedlineStats,
  type RichDiffRun,
  type RichStyleRun,
} from './redline.ts'
import {
  BODY_AI_BLOCK_END_RE,
  parseBlockStyleDirective,
  parseBodyAiBlockHeader,
  parseBodyAiToken,
  parseTableMetaLine,
  serializeBlockStyleDirective,
  splitPipeRow,
  type BlockImageRotate,
  type BlockStyleMeta,
  type TableMetaLine,
} from './blockparse.ts'
import {
  isTableSeparatorCells,
  parseTableColAligns,
  parseTableMerges,
  type TableCellBorders,
  type TableCellSpec,
  type TableColAlign,
} from '../tablemerge.ts'
import { parseSectionDirectiveComment, type DocPaperSize } from '../doc-metrics.ts'
import { hasImageMediaSha1Diff } from './version-media-logic.ts'

export type RichRunParser = (text: string) => RichStyleRun[]

export interface RedlineAiBadge {
  aiKey: string
  prompt?: string
  deps?: string[]
}

export type ParsedDiffLine =
  | { kind: 'h'; level: number; body: string; aiBadge?: RedlineAiBadge }
  | { kind: 'caption'; tag: '表' | '图'; body: string; aiBadge?: RedlineAiBadge }
  | {
    kind: 'image'
    alt: string
    path: string
    rotate?: BlockImageRotate
    width?: number
    align?: 'left' | 'center' | 'right'
    aiBadge?: RedlineAiBadge
  }
  | {
    kind: 'directive'
    directiveKind: 'pagebreak' | 'orientation'
    orientation?: 'landscape' | 'portrait'
    paperSize?: DocPaperSize
    label: string
    aiBadge?: RedlineAiBadge
  }
  | {
    kind: 'ai-placeholder'
    aiKey: string
    prompt: string
    deps: string[]
    body: string
    aiBadge?: RedlineAiBadge
  }
  | { kind: 'code'; body: string; aiBadge?: RedlineAiBadge }
  | { kind: 'p'; body: string; aiBadge?: RedlineAiBadge }

export interface RedlineTableUnit {
  kind: 'table'
  meta: TableMetaLine | null
  colAligns?: TableColAlign[]
  rawRows: string[][]
  rows: string[][]
  cells: TableCellSpec[][]
  colCount: number
  rawLines: string[]
  aiBadge?: RedlineAiBadge
}

export type RedlineDocUnit =
  | {
    kind: 'line'
    parsed: ParsedDiffLine
    /** 携带规范化 `<!-- fmt:... -->` 前缀 + 剥离后的文本，用于 `extractBlockFmtDiff` 与 `alignKey` */
    fmtLine: string
    rawLine: string
  }
  | RedlineTableUnit

export interface RedlineTableRenderCell {
  col: number
  colSpan: number
  rowSpan: number
  isHeader: boolean
  /** 已剥离合并与属性标记的纯单元格正文 */
  text: string
  runs: RichDiffRun[]
  cellDiff: 'same' | 'del' | 'ins' | 'changed' | 'fmt'
  diffIdx?: number
  styleHint?: string
  shading?: string
  align?: 'left' | 'center' | 'right'
  vAlign?: 'top' | 'center' | 'bottom'
  font?: string
  fontSize?: number
  borders?: TableCellBorders
}

export interface RedlineTableRenderRow {
  rowIdx: number
  isHeader: boolean
  rowKind: 'same' | 'del' | 'ins' | 'changed'
  /** 整行新增/删除时的跳转序号 */
  rowDiffIdx?: number
  rowHeightPt?: number | null
  cells: RedlineTableRenderCell[]
}

export interface RedlineTableSideRender {
  meta: TableMetaLine | null
  colAligns?: TableColAlign[]
  colCount: number
  rows: RedlineTableRenderRow[]
  aiBadge?: RedlineAiBadge
}

export type PreparedDiffItem =
  | { kind: 'same'; key: string; lp: ParsedDiffLine; rp: ParsedDiffLine }
  | { kind: 'del'; key: string; diffIdx: number; lp: ParsedDiffLine }
  | { kind: 'ins'; key: string; diffIdx: number; rp: ParsedDiffLine }
  | {
    kind: 'replace-rich'
    key: string
    diffIdx: number
    lp: ParsedDiffLine
    rp: ParsedDiffLine
    leftRuns: RichDiffRun[]
    rightRuns: RichDiffRun[]
    kindChanged: boolean
    kindDesc: string
    fmtDesc: string
  }
  | {
    kind: 'replace-directive'
    key: string
    diffIdx: number
    lp: Extract<ParsedDiffLine, { kind: 'directive' }>
    rp: Extract<ParsedDiffLine, { kind: 'directive' }>
    fmtDesc: string
  }
  | {
    kind: 'replace-fallback'
    key: string
    diffIdx: number
    lp: ParsedDiffLine | null
    rp: ParsedDiffLine | null
    fmtDesc: string
  }
  | {
    kind: 'table-same'
    key: string
    leftTable: RedlineTableSideRender
    rightTable: RedlineTableSideRender
  }
  | {
    kind: 'table-del'
    key: string
    diffIdx: number
    leftTable: RedlineTableSideRender
  }
  | {
    kind: 'table-ins'
    key: string
    diffIdx: number
    rightTable: RedlineTableSideRender
  }
  | {
    kind: 'table-diff'
    key: string
    /** 仅当表内无具体单元格/整行变更、仅有表级样式变更时使用 */
    tableDiffIdx?: number
    leftTable: RedlineTableSideRender
    rightTable: RedlineTableSideRender
    fmtTags: string[]
    changedCellCount: number
  }

export interface PreparedRedlineResult {
  items: PreparedDiffItem[]
  stats: RedlineStats
  diffCount: number
}

export interface PrepareRedlineOptions {
  leftMediaSha1Map?: ReadonlyMap<string, string>
  rightMediaSha1Map?: ReadonlyMap<string, string>
  parseRichRuns?: RichRunParser
}

const PAGEBREAK_RE = /^<!--\s*pagebreak\s*-->$/i
const STANDALONE_FMT_COMMENT_RE = /^<!--\s*(?:fmt|style):\s*([\s\S]*?)\s*-->$/i
const IMAGE_LINE_RE = /^!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)$/
const CAPTION_LINE_RE = /^[【〖](表|图)[】〗]([\s\S]*?)[【〖][\/／]\1[】〗]$/
const HEADING_LINE_RE = /^(#{1,9})\s+(.+?)\s*#*$/

const TABLE_STYLE_LABEL: Record<string, string> = {
  doubleOuter: '外双内单',
  grid: '全网格',
  threeLine: '三线表',
  borderless: '无边框',
}

/* ================================ 1. 纯函数行内富文本解析（零 React 兜底） ================================ */

function normalizeInlineRichPure(text: string): string {
  return String(text ?? '')
    .replace(/【粗】/g, '〖粗〗')
    .replace(/【\/粗】|【／粗】/g, '〖/粗〗')
    .replace(/〖粗〗/g, '**')
    .replace(/〖\/粗〗/g, '**')
}

function normalizeColorPure(raw: string | undefined): string | undefined {
  if (raw == null) return undefined
  const s = raw.trim()
  const hex = /^#?([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.exec(s)
  if (hex != null) {
    const h = hex[1]
    return '#' + (h.length === 3 ? h[0] + h[0] + h[1] + h[1] + h[2] + h[2] : h).toUpperCase()
  }
  return undefined
}

function findCloseTokenPure(src: string, from: number, token: string): number {
  let i = from
  while (i < src.length) {
    if (src[i] === '\\' && i + 1 < src.length) { i += 2; continue }
    if (src[i] === '`' && src[i + 1] !== '`') {
      const lineEnd = src.indexOf('\n', i + 1)
      const end = lineEnd === -1 ? src.length : lineEnd
      const closeTick = src.indexOf('`', i + 1)
      if (closeTick > i + 1 && closeTick < end && !src.slice(i + 1, closeTick).includes('\r')) {
        i = closeTick + 1
        continue
      }
    }
    if (src.startsWith(token, i)) {
      if (token === '*' && src[i + 1] === '*' && src[i + 2] !== '*') { i += 2; continue }
      if (i > from) return i
    }
    i += 1
  }
  return -1
}

function findCloseTagPure(src: string, from: number, openRe: RegExp, closeRe: RegExp, openLen: number, closeLen: number): number {
  let depth = 1
  let i = from
  while (i < src.length) {
    const rest = src.slice(i)
    if (openRe.test(rest)) { depth += 1; i += openLen; continue }
    if (closeRe.test(rest)) {
      depth -= 1
      if (depth === 0) return i
      i += closeLen
      continue
    }
    i += 1
  }
  return -1
}

function findCloseColorPure(src: string, from: number): number {
  let depth = 1
  let i = from
  while (i < src.length) {
    const rest = src.slice(i)
    if (/^[〖【]色[:：]/.test(rest)) {
      const closeBracket = rest.search(/[〗】]/)
      if (closeBracket > 0) { depth += 1; i += closeBracket + 1; continue }
    }
    if (/^[〖【][\/／]色[〗】]/.test(rest)) {
      depth -= 1
      if (depth === 0) return i
      i += 4
      continue
    }
    i += 1
  }
  return -1
}

function findCloseSpanPure(src: string, from: number): number {
  let depth = 1
  let i = from
  while (i < src.length) {
    const rest = src.slice(i)
    if (/^<span\b[^>]*>/i.test(rest)) {
      const gt = rest.indexOf('>')
      depth += 1
      i += gt >= 0 ? gt + 1 : 5
      continue
    }
    if (/^<\/span>/i.test(rest)) {
      depth -= 1
      if (depth === 0) return i
      i += 7
      continue
    }
    i += 1
  }
  return -1
}

interface PureInlineState {
  bold: boolean
  italic: boolean
  underline: boolean
  strike: boolean
  color?: string
}

function parseInlineRecPure(src: string, st: PureInlineState, out: RichStyleRun[]): void {
  let buf = ''
  const flush = (): void => {
    if (buf === '') return
    const prev = out[out.length - 1]
    if (
      prev != null
      && Boolean(prev.bold) === st.bold
      && Boolean(prev.italic) === st.italic
      && Boolean(prev.underline) === st.underline
      && Boolean(prev.strike) === st.strike
      && (prev.color ?? '') === (st.color ?? '')
    ) {
      prev.text += buf
    } else {
      out.push({
        text: buf,
        ...(st.bold ? { bold: true } : {}),
        ...(st.italic ? { italic: true } : {}),
        ...(st.underline ? { underline: true } : {}),
        ...(st.strike ? { strike: true } : {}),
        ...(st.color != null && st.color !== '' ? { color: st.color } : {}),
      })
    }
    buf = ''
  }

  let i = 0
  while (i < src.length) {
    if (src[i] === '`' && src[i + 1] !== '`') {
      const lineEnd = src.indexOf('\n', i + 1)
      const searchEnd = lineEnd === -1 ? src.length : lineEnd
      const close = src.indexOf('`', i + 1)
      if (close > i + 1 && close < searchEnd) {
        const codeText = src.slice(i + 1, close)
        if (!codeText.includes('\r')) {
          buf += codeText
          i = close + 1
          continue
        }
      }
    }
    if (src[i] === '\\' && i + 1 < src.length && '*_~\\<>'.includes(src[i + 1])) {
      buf += src[i + 1]
      i += 2
      continue
    }
    if (src[i] === '〖' || src[i] === '【') {
      const cm = /^[〖【]色[:：]\s*([^〗】]+)[〗】]/.exec(src.slice(i))
      if (cm != null) {
        const hex = normalizeColorPure(cm[1])
        const close = findCloseColorPure(src, i + cm[0].length)
        if (hex != null && close >= i + cm[0].length) {
          flush()
          parseInlineRecPure(src.slice(i + cm[0].length, close), { ...st, color: hex }, out)
          i = close + 4
          continue
        }
      }
    }
    if (src[i] === '<' && /^<span\b/i.test(src.slice(i, i + 6))) {
      const sm = /^<span\b([^>]*)>/i.exec(src.slice(i))
      if (sm != null) {
        const styleAttr = /\bstyle\s*=\s*["']([^"']*)["']/i.exec(sm[1])?.[1] ?? ''
        const colorVal = /(?:^|;)\s*color\s*:\s*([^;]+)/i.exec(styleAttr)?.[1]
        const hex = normalizeColorPure(colorVal)
        const close = findCloseSpanPure(src, i + sm[0].length)
        if (hex != null && close >= i + sm[0].length) {
          flush()
          parseInlineRecPure(src.slice(i + sm[0].length, close), { ...st, color: hex }, out)
          i = close + 7
          continue
        }
      }
    }
    if (src[i] === '<' && /^<u>/i.test(src.slice(i, i + 3))) {
      const close = findCloseTagPure(src, i + 3, /^<u>/i, /^<\/u>/i, 3, 4)
      if (close > i + 3) {
        flush()
        parseInlineRecPure(src.slice(i + 3, close), { ...st, underline: true }, out)
        i = close + 4
        continue
      }
    }
    if (src[i] === '<' && /^<s>/i.test(src.slice(i, i + 3))) {
      const close = findCloseTagPure(src, i + 3, /^<s>/i, /^<\/s>/i, 3, 4)
      if (close > i + 3) {
        flush()
        parseInlineRecPure(src.slice(i + 3, close), { ...st, strike: true }, out)
        i = close + 4
        continue
      }
    }
    if (src[i] === '<' && /^<del>/i.test(src.slice(i, i + 5))) {
      const close = findCloseTagPure(src, i + 5, /^<del>/i, /^<\/del>/i, 5, 6)
      if (close > i + 5) {
        flush()
        parseInlineRecPure(src.slice(i + 5, close), { ...st, strike: true }, out)
        i = close + 6
        continue
      }
    }
    if (src.startsWith('**', i)) {
      const close = findCloseTokenPure(src, i + 2, '**')
      if (close > i + 2) {
        flush()
        parseInlineRecPure(src.slice(i + 2, close), { ...st, bold: true }, out)
        i = close + 2
        continue
      }
    }
    if (src.startsWith('__', i)) {
      const close = findCloseTokenPure(src, i + 2, '__')
      if (close > i + 2) {
        flush()
        parseInlineRecPure(src.slice(i + 2, close), { ...st, underline: true }, out)
        i = close + 2
        continue
      }
    }
    if (src.startsWith('~~', i)) {
      const close = findCloseTokenPure(src, i + 2, '~~')
      if (close > i + 2) {
        flush()
        parseInlineRecPure(src.slice(i + 2, close), { ...st, strike: true }, out)
        i = close + 2
        continue
      }
    }
    if (src[i] === '*' && src[i + 1] !== '*') {
      const close = findCloseTokenPure(src, i + 1, '*')
      if (close > i + 1) {
        flush()
        parseInlineRecPure(src.slice(i + 1, close), { ...st, italic: true }, out)
        i = close + 1
        continue
      }
    }
    buf += src[i]
    i += 1
  }
  flush()
}

/** 零 React 依赖的行内富文本解析，与 `doc-render.parseInlineRichRuns` 保持一致口径 */
export function parseInlineRichRunsPure(text: string): RichStyleRun[] {
  const out: RichStyleRun[] = []
  parseInlineRecPure(normalizeInlineRichPure(text), { bold: false, italic: false, underline: false, strike: false }, out)
  return out
}

/* ================================ 2. 指令 / 单行解析辅助 ================================ */

/** 格式化分页/分节指令的语义中文标签 */
export function formatDirectiveLabel(
  directiveKind: 'pagebreak' | 'orientation',
  orientation?: 'landscape' | 'portrait',
  paperSize?: DocPaperSize,
): string {
  if (directiveKind === 'pagebreak') return '分页符'
  const oriCn = orientation === 'landscape' ? '横向' : '纵向'
  return paperSize != null ? ('分节 · ' + oriCn + '（' + paperSize + '）') : ('分节 · ' + oriCn)
}

export function blockKindLabel(parsed: ParsedDiffLine): string {
  if (parsed.kind === 'h') {
    const cn = ['', '一级标题', '二级标题', '三级标题', '四级标题', '五级标题', '六级标题']
    return cn[Math.min(6, Math.max(1, parsed.level))] ?? ('标题 ' + String(parsed.level))
  }
  if (parsed.kind === 'caption') return parsed.tag + '注'
  if (parsed.kind === 'image') return '图片'
  if (parsed.kind === 'directive') return parsed.directiveKind === 'pagebreak' ? '分页符' : '页面方向'
  if (parsed.kind === 'ai-placeholder') return 'AI 段落'
  if (parsed.kind === 'code') return '代码块'
  return '正文'
}

export function diffLineKindClass(parsed: ParsedDiffLine): string {
  if (parsed.kind === 'h') return 'is-h is-h' + String(Math.min(6, parsed.level))
  return 'is-' + parsed.kind
}

function mergeStyleMeta(base: BlockStyleMeta | null | undefined, override: BlockStyleMeta | null | undefined): BlockStyleMeta {
  return {
    ...(base?.font != null ? { font: base.font } : {}),
    ...(base?.size != null ? { size: base.size } : {}),
    ...(base?.align != null ? { align: base.align } : {}),
    ...(base?.firstLineIndent != null ? { firstLineIndent: base.firstLineIndent } : {}),
    ...(base?.lineSpacing != null ? { lineSpacing: base.lineSpacing } : {}),
    ...(base?.color != null ? { color: base.color } : {}),
    ...(base?.rotate != null ? { rotate: base.rotate } : {}),
    ...(base?.width != null ? { width: base.width } : {}),
    ...(override?.font != null ? { font: override.font } : {}),
    ...(override?.size != null ? { size: override.size } : {}),
    ...(override?.align != null ? { align: override.align } : {}),
    ...(override?.firstLineIndent != null ? { firstLineIndent: override.firstLineIndent } : {}),
    ...(override?.lineSpacing != null ? { lineSpacing: override.lineSpacing } : {}),
    ...(override?.color != null ? { color: override.color } : {}),
    ...(override?.rotate != null ? { rotate: override.rotate } : {}),
    ...(override?.width != null ? { width: override.width } : {}),
  }
}

function extractStyleMetaFromParsed(p: ReturnType<typeof parseBlockStyleDirective>): BlockStyleMeta {
  return {
    ...(p.font != null ? { font: p.font } : {}),
    ...(p.size != null ? { size: p.size } : {}),
    ...(p.align != null ? { align: p.align } : {}),
    ...(p.firstLineIndent != null ? { firstLineIndent: p.firstLineIndent } : {}),
    ...(p.lineSpacing != null ? { lineSpacing: p.lineSpacing } : {}),
    ...(p.color != null ? { color: p.color } : {}),
    ...(p.rotate != null ? { rotate: p.rotate } : {}),
    ...(p.width != null ? { width: p.width } : {}),
  }
}

/** 解析单行非表格文本（支持行首/行尾 fmt 指令、分页/方向指令、AI 占位符、图片、题注、标题与正文） */
export function parseDiffLine(line: string, inheritedMeta?: BlockStyleMeta | null, aiBadge?: RedlineAiBadge): {
  parsed: ParsedDiffLine
  fmtLine: string
} {
  const trimmedRaw = String(line ?? '').replace(/\r$/, '').trim()
  if (PAGEBREAK_RE.test(trimmedRaw)) {
    return {
      parsed: { kind: 'directive', directiveKind: 'pagebreak', label: formatDirectiveLabel('pagebreak'), ...(aiBadge != null ? { aiBadge } : {}) },
      fmtLine: trimmedRaw,
    }
  }
  const orient = parseSectionDirectiveComment(trimmedRaw)
  if (orient != null) {
    return {
      parsed: {
        kind: 'directive',
        directiveKind: 'orientation',
        orientation: orient.orientation,
        ...(orient.paperSize != null ? { paperSize: orient.paperSize } : {}),
        label: formatDirectiveLabel('orientation', orient.orientation, orient.paperSize),
        ...(aiBadge != null ? { aiBadge } : {}),
      },
      fmtLine: trimmedRaw,
    }
  }

  // 合并独立行挂起样式 + 当前行首/行尾样式指令
  const leadParsed = parseBlockStyleDirective(String(line ?? '').replace(/\r$/, ''))
  const cleanAfterRedline = extractBlockFmtDiff(leadParsed.text, '').leftBody
  const mergedMeta = mergeStyleMeta(inheritedMeta, extractStyleMetaFromParsed(leadParsed))
  const inheritedPrefix = serializeBlockStyleDirective(inheritedMeta ?? undefined)
  const buildFmtLine = (bodyForDiff: string): string => {
    const rawCombined = inheritedPrefix !== '' ? (inheritedPrefix + String(line ?? '').replace(/\r$/, '')) : String(line ?? '').replace(/\r$/, '')
    const fmtDiffSelf = extractBlockFmtDiff(rawCombined, '')
    // 尽量保留原有 fmt 注释（经由 serializeBlockStyleDirective 归一化合并，避免丢失未知字段或重复）
    const canonical = serializeBlockStyleDirective(mergedMeta)
    if (canonical !== '') return canonical + bodyForDiff
    if (fmtDiffSelf.leftBody !== rawCombined) {
      const strippedLead = rawCombined.slice(0, rawCombined.length - fmtDiffSelf.leftBody.length)
      return strippedLead + bodyForDiff
    }
    return bodyForDiff
  }

  const t = cleanAfterRedline.trim()
  const aiTok = parseBodyAiToken(t)
  if (aiTok != null) {
    return {
      parsed: {
        kind: 'ai-placeholder',
        aiKey: aiTok.aiKey,
        prompt: aiTok.prompt,
        deps: aiTok.deps,
        body: aiTok.prompt !== '' ? aiTok.prompt : '待生成内容',
        ...(aiBadge != null ? { aiBadge } : {}),
      },
      fmtLine: buildFmtLine(t),
    }
  }

  const im = IMAGE_LINE_RE.exec(t)
  if (im != null) {
    const imgAlign = mergedMeta.align === 'left' || mergedMeta.align === 'center' || mergedMeta.align === 'right'
      ? mergedMeta.align
      : undefined
    return {
      parsed: {
        kind: 'image',
        alt: im[1],
        path: im[2],
        ...(mergedMeta.rotate != null ? { rotate: mergedMeta.rotate } : {}),
        ...(mergedMeta.width != null ? { width: mergedMeta.width } : {}),
        ...(imgAlign != null ? { align: imgAlign } : {}),
        ...(aiBadge != null ? { aiBadge } : {}),
      },
      fmtLine: buildFmtLine(t),
    }
  }

  const cap = CAPTION_LINE_RE.exec(t)
  if (cap != null) {
    return {
      parsed: {
        kind: 'caption',
        tag: cap[1] as '表' | '图',
        body: cap[2].trim(),
        ...(aiBadge != null ? { aiBadge } : {}),
      },
      fmtLine: buildFmtLine(t),
    }
  }

  const hm = HEADING_LINE_RE.exec(t)
  if (hm != null) {
    // 同时剥离标题内部可能紧跟在 `## ` 后的 `<!-- fmt:... -->`
    const innerFmt = parseBlockStyleDirective(hm[2])
    const innerMeta = mergeStyleMeta(mergedMeta, extractStyleMetaFromParsed(innerFmt))
    const innerClean = extractBlockFmtDiff(innerFmt.text, '').leftBody.trim()
    const headFmtPrefix = serializeBlockStyleDirective(innerMeta)
    return {
      parsed: {
        kind: 'h',
        level: hm[1].length,
        body: innerClean,
        ...(aiBadge != null ? { aiBadge } : {}),
      },
      fmtLine: headFmtPrefix + hm[1] + ' ' + innerClean,
    }
  }

  return {
    parsed: {
      kind: 'p',
      body: cleanAfterRedline,
      ...(aiBadge != null ? { aiBadge } : {}),
    },
    fmtLine: buildFmtLine(cleanAfterRedline),
  }
}

/* ================================ 3. 文档结构化切块（整表聚合 + 指令识别 + AI 脱壳） ================================ */

function isTableStartAt(lines: string[], idx: number): boolean {
  const line = lines[idx]
  const next = lines[idx + 1]
  if (line == null || next == null) return false
  if (!line.includes('|') || !next.includes('|')) return false
  if (/^\s*#{1,9}\s/.test(line)) return false
  const headerCells = splitPipeRow(line)
  const sepCells = splitPipeRow(next)
  return headerCells.length >= 2 && sepCells.length >= 2 && isTableSeparatorCells(sepCells)
}

/**
 * 将 Markdown 文档解析为版本对比专用逻辑单元流：
 *  - 连续表格（含前置 `<!-- 表格|... -->` / `【表格|...】`）聚合为单个 `RedlineTableUnit` 并执行 `parseTableMerges`；
 *  - 独立行 `<!-- fmt:... -->` / `<!-- style:... -->` 挂起到紧随其后的块；
 *  - `<!-- ai-block: ... --> ... <!-- /ai-block -->` 脱壳并为其正文单元附带轻量 `aiBadge`；
 *  - `<!-- pagebreak -->` 与 `<!-- orientation: ... -->` 识别为语义指令单元；
 *  - 代码围栏内原文按 code 行保留，防止误拆代码中的管道符或注释。
 */
export function parseRedlineUnits(
  rawText: string,
  inheritedMeta?: BlockStyleMeta | null,
  initialAiBadge?: RedlineAiBadge,
): RedlineDocUnit[] {
  const text = String(rawText ?? '')
  if (text.trim() === '') return []
  const lines = text.split(/\r?\n/).map((l) => l.replace(/\r$/, ''))
  const out: RedlineDocUnit[] = []
  let pendingFmt: BlockStyleMeta | null = inheritedMeta != null ? { ...inheritedMeta } : null
  let pendingTableMeta: TableMetaLine | null = null
  let pendingAiBadge: RedlineAiBadge | undefined = initialAiBadge
  let fenceChar: '' | '`' | '~' = ''
  let fenceLen = 0

  const consumeAiBadge = (): RedlineAiBadge | undefined => {
    const b = pendingAiBadge
    pendingAiBadge = undefined
    return b
  }

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    const trimmed = line.trim()

    // 1. 代码围栏
    if (fenceChar !== '') {
      if (trimmed.length >= fenceLen && trimmed === fenceChar.repeat(trimmed.length)) {
        fenceChar = ''
        fenceLen = 0
        continue
      }
      if (trimmed !== '') {
        const badge = consumeAiBadge()
        out.push({
          kind: 'line',
          parsed: { kind: 'code', body: line, ...(badge != null ? { aiBadge: badge } : {}) },
          fmtLine: line,
          rawLine: line,
        })
      }
      continue
    }
    const fenceOpen = /^\s{0,3}(`{3,}|~{3,})(.*)$/.exec(line)
    if (fenceOpen != null) {
      pendingTableMeta = null
      fenceChar = fenceOpen[1][0] as '`' | '~'
      fenceLen = fenceOpen[1].length
      continue
    }

    // 2. 空行（挂起的 standalone fmt 与 tableMeta 可跨空行贴附到紧随块，与 blockparse 口径一致）
    if (trimmed === '') continue

    // 3. 分页符与页面方向/纸幅指令
    if (PAGEBREAK_RE.test(trimmed)) {
      pendingTableMeta = null
      const badge = consumeAiBadge()
      const { parsed, fmtLine } = parseDiffLine(trimmed, null, badge)
      out.push({ kind: 'line', parsed, fmtLine, rawLine: line })
      continue
    }
    if (parseSectionDirectiveComment(trimmed) != null) {
      pendingTableMeta = null
      const badge = consumeAiBadge()
      const { parsed, fmtLine } = parseDiffLine(trimmed, null, badge)
      out.push({ kind: 'line', parsed, fmtLine, rawLine: line })
      continue
    }

    // 4. AI 段落块（`<!-- ai-block: ... --> ... <!-- /ai-block -->`）
    const aiHead = parseBodyAiBlockHeader(trimmed)
    if (aiHead != null) {
      pendingTableMeta = null
      let endIdx = -1
      for (let j = i + 1; j < lines.length; j += 1) {
        if (BODY_AI_BLOCK_END_RE.test(lines[j].trim())) {
          endIdx = j
          break
        }
      }
      const aiMeta: BlockStyleMeta = mergeStyleMeta(pendingFmt, {
        ...(aiHead.font != null ? { font: aiHead.font } : {}),
        ...(aiHead.size != null ? { size: aiHead.size } : {}),
        ...(aiHead.align != null ? { align: aiHead.align } : {}),
        ...(aiHead.firstLineIndent != null ? { firstLineIndent: aiHead.firstLineIndent } : {}),
        ...(aiHead.lineSpacing != null ? { lineSpacing: aiHead.lineSpacing } : {}),
        ...(aiHead.color != null ? { color: aiHead.color } : {}),
      })
      pendingFmt = null
      const badge: RedlineAiBadge = {
        aiKey: aiHead.aiKey,
        ...(aiHead.prompt !== '' ? { prompt: aiHead.prompt } : {}),
        ...(aiHead.deps.length > 0 ? { deps: aiHead.deps } : {}),
      }
      const innerLines = endIdx >= 0 ? lines.slice(i + 1, endIdx) : lines.slice(i + 1)
      const innerText = innerLines.join('\n').trim()
      if (innerText === '') {
        const prefix = serializeBlockStyleDirective(aiMeta)
        out.push({
          kind: 'line',
          parsed: {
            kind: 'ai-placeholder',
            aiKey: aiHead.aiKey,
            prompt: aiHead.prompt,
            deps: aiHead.deps,
            body: aiHead.prompt !== '' ? aiHead.prompt : '待生成内容',
            aiBadge: badge,
          },
          fmtLine: prefix + '{{ai:' + aiHead.aiKey + '}}',
          rawLine: line,
        })
      } else {
        const innerUnits = parseRedlineUnits(innerLines.join('\n'), aiMeta, badge)
        for (const u of innerUnits) out.push(u)
      }
      i = endIdx >= 0 ? endIdx : lines.length - 1
      continue
    }
    // 兜底跳过孤立结束注释，避免原始 HTML 注释裸露
    if (BODY_AI_BLOCK_END_RE.test(trimmed)) {
      continue
    }

    // 5. 表格元数据行 `<!-- 表格|... -->` / `【表格|...】`
    const tblMeta = parseTableMetaLine(trimmed)
    if (tblMeta != null) {
      pendingTableMeta = tblMeta
      continue
    }

    // 6. 独立行块级样式指令 `<!-- fmt: ... -->` / `<!-- style: ... -->`
    if (STANDALONE_FMT_COMMENT_RE.test(trimmed)) {
      const parsedStyle = parseBlockStyleDirective(trimmed)
      if (parsedStyle.text.trim() === '') {
        pendingFmt = mergeStyleMeta(pendingFmt, extractStyleMetaFromParsed(parsedStyle))
        continue
      }
    }

    // 7. 连续 Markdown 表格聚合（含前置 meta、表头、分隔行与全部数据行）
    if (isTableStartAt(lines, i)) {
      const header = splitPipeRow(line)
      const sepCells = splitPipeRow(lines[i + 1] ?? '')
      const colAligns = parseTableColAligns(sepCells, header.length)
      const rawRows: string[][] = [header]
      const rawLines: string[] = [line, lines[i + 1] ?? '']
      let j = i + 2
      while (j < lines.length && lines[j].trim() !== '' && lines[j].includes('|')) {
        const rowCells = splitPipeRow(lines[j])
        if (rowCells.length < 2) break
        rawRows.push(rowCells)
        rawLines.push(lines[j])
        j += 1
      }
      const colCount = rawRows.reduce((m, r) => Math.max(m, r.length), 0)
      const normRows = rawRows.map((r) => (r.length < colCount ? [...r, ...Array<string>(colCount - r.length).fill('')] : r))
      const merged = parseTableMerges(normRows)
      const badge = consumeAiBadge()
      out.push({
        kind: 'table',
        meta: pendingTableMeta,
        ...(colAligns != null ? { colAligns } : {}),
        rawRows: normRows,
        rows: merged.rows,
        cells: merged.cells,
        colCount,
        rawLines,
        ...(badge != null ? { aiBadge: badge } : {}),
      })
      pendingTableMeta = null
      pendingFmt = null
      i = j - 1
      continue
    }

    // 非表格块出现时丢弃未消费的表格元数据，防止错挂到远处的其他表
    pendingTableMeta = null

    // 8. 常规块（标题 / 题注 / 图片 / AI 单行占位 / 正文段落）
    const badge = consumeAiBadge()
    const { parsed, fmtLine } = parseDiffLine(line, pendingFmt, badge)
    pendingFmt = null
    out.push({ kind: 'line', parsed, fmtLine, rawLine: line })
  }

  return out
}

/* ================================ 4. 整表对比算法（真合并 + 逐格 diff + 语义提示） ================================ */

function computeRowSpan(cells: readonly (readonly TableCellSpec[])[], r: number, c: number): number {
  if (cells[r]?.[c]?.vmerge !== 'restart') return 1
  let span = 1
  while (cells[r + span]?.[c]?.vmerge === 'continue') span += 1
  return span
}

function isHiddenTableCell(cell: TableCellSpec | undefined): boolean {
  return cell != null && (cell.merged === true || cell.vmerge === 'continue')
}

function rowAlignSignature(row: readonly TableCellSpec[]): string {
  const parts: string[] = []
  for (let c = 0; c < row.length; c += 1) {
    const cell = row[c]
    if (cell == null || isHiddenTableCell(cell)) continue
    parts.push(normalizeEquivalentMd(cell.text ?? '').trim())
  }
  return parts.join('\t')
}

function rowLeadKey(row: readonly TableCellSpec[]): string {
  for (let c = 0; c < Math.min(2, row.length); c += 1) {
    const cell = row[c]
    if (cell == null || isHiddenTableCell(cell)) continue
    const t = normalizeEquivalentMd(cell.text ?? '').trim()
    if (t !== '') return t
  }
  return ''
}

function lcsIndexPairs(a: string[], b: string[], maxCells = 250_000): Array<[number, number]> {
  const n = a.length
  const m = b.length
  if (n === 0 || m === 0 || n * m > maxCells) return []
  const w = m + 1
  const dp = new Uint32Array((n + 1) * w)
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      dp[i * w + j] = a[i] === b[j]
        ? dp[(i + 1) * w + j + 1] + 1
        : Math.max(dp[(i + 1) * w + j], dp[i * w + j + 1])
    }
  }
  const pairs: Array<[number, number]> = []
  let i = 0
  let j = 0
  while (i < n && j < m) {
    if (a[i] === b[j]) { pairs.push([i, j]); i += 1; j += 1 }
    else if (dp[(i + 1) * w + j] >= dp[i * w + j + 1]) i += 1
    else j += 1
  }
  return pairs
}

interface TableRowAlignment {
  li: number | null
  ri: number | null
}

function areTableRowsPairable(
  lRow: readonly TableCellSpec[],
  rRow: readonly TableCellSpec[],
): boolean {
  const lk = rowLeadKey(lRow)
  const rk = rowLeadKey(rRow)
  if (lk !== '' && lk === rk) return true
  const maxCols = Math.max(lRow.length, rRow.length)
  let lConcat = ''
  let rConcat = ''
  for (let c = 0; c < maxCols; c += 1) {
    const lc = lRow[c]
    const rc = rRow[c]
    const lt = lc != null && !isHiddenTableCell(lc) ? normalizeEquivalentMd(lc.text ?? '').trim() : ''
    const rt = rc != null && !isHiddenTableCell(rc) ? normalizeEquivalentMd(rc.text ?? '').trim() : ''
    if (lt !== '' && lt === rt) return true
    if (lt !== '') lConcat += lt
    if (rt !== '') rConcat += rt
  }
  if (lConcat === '' && rConcat === '') return true
  if (lConcat === '' || rConcat === '') return false
  const lChars = new Map<string, number>()
  for (const ch of lConcat) lChars.set(ch, (lChars.get(ch) ?? 0) + 1)
  let common = 0
  for (const ch of rConcat) {
    const n = lChars.get(ch) ?? 0
    if (n > 0) {
      common += 1
      lChars.set(ch, n - 1)
    }
  }
  const denom = Math.max(lConcat.length, rConcat.length)
  return denom > 0 && common / denom >= 0.25
}

function alignTableBodyRows(
  leftCells: readonly (readonly TableCellSpec[])[],
  rightCells: readonly (readonly TableCellSpec[])[],
): TableRowAlignment[] {
  const out: TableRowAlignment[] = []
  if (leftCells.length > 0 && rightCells.length > 0) {
    out.push({ li: 0, ri: 0 })
  } else {
    for (let i = 0; i < leftCells.length; i += 1) out.push({ li: i, ri: null })
    for (let j = 0; j < rightCells.length; j += 1) out.push({ li: null, ri: j })
    return out
  }

  const lBody = leftCells.slice(1)
  const rBody = rightCells.slice(1)
  const lSigs = lBody.map(rowAlignSignature)
  const rSigs = rBody.map(rowAlignSignature)
  const exactPairs = lcsIndexPairs(lSigs, rSigs)

  const pushGap = (ai: number, bi: number, aEnd: number, bEnd: number): void => {
    const laLen = aEnd - ai
    const lbLen = bEnd - bi
    if (laLen <= 0 && lbLen <= 0) return
    if (laLen <= 0) {
      for (let x = bi; x < bEnd; x += 1) out.push({ li: null, ri: x + 1 })
      return
    }
    if (lbLen <= 0) {
      for (let x = ai; x < aEnd; x += 1) out.push({ li: x + 1, ri: null })
      return
    }
    // 二级按首列键对齐（财务测算表/指标表中仅改数值或中间插删行时精准对齐同名行）
    const lKeys = lBody.slice(ai, aEnd).map(rowLeadKey)
    const rKeys = rBody.slice(bi, bEnd).map(rowLeadKey)
    const canKeyAlign = lKeys.some((k) => k !== '') && rKeys.some((k) => k !== '')
    const keyPairs = canKeyAlign ? lcsIndexPairs(
      lKeys.map((k, idx) => (k !== '' ? k : '__L' + String(idx))),
      rKeys.map((k, idx) => (k !== '' ? k : '__R' + String(idx))),
      64_000,
    ) : []
    const flushPositional = (pA: number, pB: number, eA: number, eB: number): void => {
      const k = Math.min(eA - pA, eB - pB)
      for (let t = 0; t < k; t += 1) {
        const li = ai + pA + t + 1
        const ri = bi + pB + t + 1
        if (areTableRowsPairable(leftCells[li] ?? [], rightCells[ri] ?? [])) {
          out.push({ li, ri })
        } else {
          out.push({ li, ri: null })
          out.push({ li: null, ri })
        }
      }
      for (let t = k; t < eA - pA; t += 1) out.push({ li: ai + pA + t + 1, ri: null })
      for (let t = k; t < eB - pB; t += 1) out.push({ li: null, ri: bi + pB + t + 1 })
    }
    let curA = 0
    let curB = 0
    for (const [ka, kb] of keyPairs) {
      flushPositional(curA, curB, ka, kb)
      out.push({ li: ai + ka + 1, ri: bi + kb + 1 })
      curA = ka + 1
      curB = kb + 1
    }
    flushPositional(curA, curB, laLen, lbLen)
  }

  let i = 0
  let j = 0
  for (const [pi, pj] of exactPairs) {
    pushGap(i, j, pi, pj)
    out.push({ li: pi + 1, ri: pj + 1 })
    i = pi + 1
    j = pj + 1
  }
  pushGap(i, j, lBody.length, rBody.length)
  return out
}

function serializeBordersKey(b: TableCellBorders | undefined): string {
  if (b == null) return ''
  return [b.top ?? '', b.right ?? '', b.bottom ?? '', b.left ?? ''].join(',')
}

function describeCellStyleDiff(l: TableCellSpec, r: TableCellSpec): string {
  const parts: string[] = []
  if ((l.shading ?? '') !== (r.shading ?? '')) parts.push('底纹变更')
  if ((l.align ?? '') !== (r.align ?? '')) parts.push('对齐变更')
  if ((l.vAlign ?? 'center') !== (r.vAlign ?? 'center')) parts.push('垂直对齐变更')
  if ((l.font ?? '') !== (r.font ?? '')) parts.push('字体变更')
  if ((l.fontSize ?? 0) !== (r.fontSize ?? 0)) parts.push('字号变更')
  if (serializeBordersKey(l.borders) !== serializeBordersKey(r.borders)) parts.push('框线变更')
  return parts.join('、')
}

function describeTableMetaDiff(left: RedlineTableUnit, right: RedlineTableUnit): string[] {
  const tags: string[] = []
  const ls = left.meta?.tableStyle ?? ''
  const rs = right.meta?.tableStyle ?? ''
  if (ls !== rs) {
    const lLbl = ls !== '' ? (TABLE_STYLE_LABEL[ls] ?? ls) : '默认'
    const rLbl = rs !== '' ? (TABLE_STYLE_LABEL[rs] ?? rs) : '默认'
    tags.push('表格样式变更：' + lLbl + ' → ' + rLbl)
  }
  const lf = left.meta?.fontSize
  const rf = right.meta?.fontSize
  if (lf !== rf) {
    tags.push('表格字号变更：' + (lf != null ? String(lf) + 'pt' : '默认') + ' → ' + (rf != null ? String(rf) + 'pt' : '默认'))
  }
  const lw = (left.meta?.colWidths ?? []).join(',')
  const rw = (right.meta?.colWidths ?? []).join(',')
  if (lw !== rw) tags.push('列宽变更')
  const lh = (left.meta?.rowHeights ?? []).map((x) => x ?? '').join(',')
  const rh = (right.meta?.rowHeights ?? []).map((x) => x ?? '').join(',')
  if (lh !== rh) tags.push('行高变更')
  const la = (left.colAligns ?? []).map((x) => x ?? '').join(',')
  const ra = (right.colAligns ?? []).map((x) => x ?? '').join(',')
  if (la !== ra) tags.push('列对齐变更')
  return tags
}

function makeRenderCell(
  cell: TableCellSpec,
  col: number,
  rowSpan: number,
  isHeader: boolean,
  runs: RichDiffRun[],
  cellDiff: RedlineTableRenderCell['cellDiff'],
  diffIdx?: number,
  styleHint?: string,
): RedlineTableRenderCell {
  return {
    col,
    colSpan: Math.max(1, Number(cell.colspan) || 1),
    rowSpan: Math.max(1, rowSpan),
    isHeader,
    text: cell.text ?? '',
    runs,
    cellDiff,
    ...(diffIdx != null ? { diffIdx } : {}),
    ...(styleHint != null && styleHint !== '' ? { styleHint } : {}),
    ...(cell.shading != null ? { shading: cell.shading } : {}),
    ...(cell.align != null ? { align: cell.align } : {}),
    ...(cell.vAlign != null ? { vAlign: cell.vAlign } : {}),
    ...(cell.font != null ? { font: cell.font } : {}),
    ...(cell.fontSize != null ? { fontSize: cell.fontSize } : {}),
    ...(cell.borders != null ? { borders: cell.borders } : {}),
  }
}

export function buildSingleSideTableRender(
  tbl: RedlineTableUnit,
  mode: 'same' | 'del' | 'ins',
  parseRich: RichRunParser,
): RedlineTableSideRender {
  const rows: RedlineTableRenderRow[] = tbl.cells.map((row, ri) => {
    const isHeader = ri === 0
    const visibleCells: RedlineTableRenderCell[] = []
    for (let ci = 0; ci < row.length; ci += 1) {
      const cell = row[ci]
      if (cell == null || isHiddenTableCell(cell)) continue
      const rowSpan = computeRowSpan(tbl.cells, ri, ci)
      const runs = parseRich(cell.text ?? '').map((r) => ({ ...r, diff: mode }))
      visibleCells.push(makeRenderCell(cell, ci, rowSpan, isHeader, runs, mode))
    }
    return {
      rowIdx: ri,
      isHeader,
      rowKind: mode,
      rowHeightPt: tbl.meta?.rowHeights?.[ri] ?? null,
      cells: visibleCells,
    }
  })
  return {
    meta: tbl.meta,
    ...(tbl.colAligns != null ? { colAligns: tbl.colAligns } : {}),
    colCount: tbl.colCount,
    rows,
    ...(tbl.aiBadge != null ? { aiBadge: tbl.aiBadge } : {}),
  }
}

function compareTableUnits(
  left: RedlineTableUnit,
  right: RedlineTableUnit,
  parseRich: RichRunParser,
  allocDiffIdx: () => number,
): {
  hasDiff: boolean
  leftTable: RedlineTableSideRender
  rightTable: RedlineTableSideRender
  fmtTags: string[]
  changedCellCount: number
  tableDiffIdx?: number
} {
  const alignments = alignTableBodyRows(left.cells, right.cells)
  const leftRowsMap = new Map<number, RedlineTableRenderRow>()
  const rightRowsMap = new Map<number, RedlineTableRenderRow>()
  const fmtTags = describeTableMetaDiff(left, right)
  let mergeChanged = false
  let cellStyleChanged = false
  let changedCellCount = 0
  let rowDiffCount = 0

  for (const al of alignments) {
    if (al.li != null && al.ri == null) {
      const ri = al.li
      const row = left.cells[ri] ?? []
      const rowDiffIdx = allocDiffIdx()
      rowDiffCount += 1
      const visibleCells: RedlineTableRenderCell[] = []
      for (let ci = 0; ci < row.length; ci += 1) {
        const cell = row[ci]
        if (cell == null || isHiddenTableCell(cell)) continue
        const rowSpan = computeRowSpan(left.cells, ri, ci)
        const runs = parseRich(cell.text ?? '').map((r) => ({ ...r, diff: 'del' as const }))
        visibleCells.push(makeRenderCell(cell, ci, rowSpan, ri === 0, runs, 'del'))
      }
      leftRowsMap.set(ri, {
        rowIdx: ri,
        isHeader: ri === 0,
        rowKind: 'del',
        rowDiffIdx,
        rowHeightPt: left.meta?.rowHeights?.[ri] ?? null,
        cells: visibleCells,
      })
      continue
    }

    if (al.li == null && al.ri != null) {
      const rj = al.ri
      const row = right.cells[rj] ?? []
      const rowDiffIdx = allocDiffIdx()
      rowDiffCount += 1
      const visibleCells: RedlineTableRenderCell[] = []
      for (let ci = 0; ci < row.length; ci += 1) {
        const cell = row[ci]
        if (cell == null || isHiddenTableCell(cell)) continue
        const rowSpan = computeRowSpan(right.cells, rj, ci)
        const runs = parseRich(cell.text ?? '').map((r) => ({ ...r, diff: 'ins' as const }))
        visibleCells.push(makeRenderCell(cell, ci, rowSpan, rj === 0, runs, 'ins'))
      }
      rightRowsMap.set(rj, {
        rowIdx: rj,
        isHeader: rj === 0,
        rowKind: 'ins',
        rowDiffIdx,
        rowHeightPt: right.meta?.rowHeights?.[rj] ?? null,
        cells: visibleCells,
      })
      continue
    }

    // 两侧配对行
    const li = al.li!
    const ri = al.ri!
    const lRow = left.cells[li] ?? []
    const rRow = right.cells[ri] ?? []
    const maxCols = Math.max(lRow.length, rRow.length)
    const lVisible: RedlineTableRenderCell[] = []
    const rVisible: RedlineTableRenderCell[] = []
    let rowHasChange = false

    for (let ci = 0; ci < maxCols; ci += 1) {
      const lCell = lRow[ci]
      const rCell = rRow[ci]
      const lVis = lCell != null && !isHiddenTableCell(lCell)
      const rVis = rCell != null && !isHiddenTableCell(rCell)

      if (!lVis && !rVis) {
        if ((lCell == null) !== (rCell == null)) mergeChanged = true
        continue
      }

      if (lVis && rVis) {
        const lColSpan = Math.max(1, Number(lCell.colspan) || 1)
        const rColSpan = Math.max(1, Number(rCell.colspan) || 1)
        const lRowSpan = computeRowSpan(left.cells, li, ci)
        const rRowSpan = computeRowSpan(right.cells, ri, ci)
        const spanDiff = lColSpan !== rColSpan || lRowSpan !== rRowSpan
        if (spanDiff) mergeChanged = true

        const styleDiffDesc = describeCellStyleDiff(lCell, rCell)
        if (styleDiffDesc !== '') cellStyleChanged = true

        const lRuns = parseRich(lCell.text ?? '')
        const rRuns = parseRich(rCell.text ?? '')
        const lClean = lRuns.map((x) => x.text).join('')
        const rClean = rRuns.map((x) => x.text).join('')
        const segs = diffSegments(lClean, rClean)
        const cmp = compareRichRuns(lRuns, rRuns, segs)
        const hasTextDiff = segs.some((s) => s.kind !== 'same')
        const hasFmtOnly = !hasTextDiff && (cmp.hasFormatDiff || styleDiffDesc !== '' || spanDiff)
        const hasAny = hasTextDiff || hasFmtOnly

        const hintParts: string[] = []
        if (spanDiff) hintParts.push('合并跨度变更')
        if (styleDiffDesc !== '') hintParts.push(styleDiffDesc)
        const hint = hintParts.join(' · ')

        if (hasAny) {
          rowHasChange = true
          const idx = allocDiffIdx()
          changedCellCount += 1
          const kind = hasTextDiff ? 'changed' : 'fmt'
          lVisible.push(makeRenderCell(lCell, ci, lRowSpan, li === 0, cmp.left, kind, idx, hint))
          rVisible.push(makeRenderCell(rCell, ci, rRowSpan, ri === 0, cmp.right, kind, idx, hint))
        } else {
          lVisible.push(makeRenderCell(lCell, ci, lRowSpan, li === 0, cmp.left, 'same'))
          rVisible.push(makeRenderCell(rCell, ci, rRowSpan, ri === 0, cmp.right, 'same'))
        }
        continue
      }

      if (lVis && !rVis) {
        if (rCell != null) mergeChanged = true
        const lRowSpan = computeRowSpan(left.cells, li, ci)
        const lText = (lCell.text ?? '').trim()
        const idx = allocDiffIdx()
        changedCellCount += 1
        rowHasChange = true
        const runs = parseRich(lCell.text ?? '').map((r) => ({ ...r, diff: 'del' as const }))
        const hint = rCell != null ? '该格在新版已被合并' : '该列已删除'
        lVisible.push(makeRenderCell(lCell, ci, lRowSpan, li === 0, runs, lText !== '' || rCell == null ? 'del' : 'fmt', idx, hint))
        continue
      }

      if (!lVis && rVis) {
        if (lCell != null) mergeChanged = true
        const rRowSpan = computeRowSpan(right.cells, ri, ci)
        const rText = (rCell.text ?? '').trim()
        const idx = allocDiffIdx()
        changedCellCount += 1
        rowHasChange = true
        const runs = parseRich(rCell.text ?? '').map((r) => ({ ...r, diff: 'ins' as const }))
        const hint = lCell != null ? '该格在新版已拆分为独立格' : '新增列'
        rVisible.push(makeRenderCell(rCell, ci, rRowSpan, ri === 0, runs, rText !== '' || lCell == null ? 'ins' : 'fmt', idx, hint))
      }
    }

    leftRowsMap.set(li, {
      rowIdx: li,
      isHeader: li === 0,
      rowKind: rowHasChange ? 'changed' : 'same',
      rowHeightPt: left.meta?.rowHeights?.[li] ?? null,
      cells: lVisible,
    })
    rightRowsMap.set(ri, {
      rowIdx: ri,
      isHeader: ri === 0,
      rowKind: rowHasChange ? 'changed' : 'same',
      rowHeightPt: right.meta?.rowHeights?.[ri] ?? null,
      cells: rVisible,
    })
  }

  if (mergeChanged && !fmtTags.includes('合并结构变更')) fmtTags.push('合并结构变更')
  if (cellStyleChanged && !fmtTags.includes('单元格样式变更')) fmtTags.push('单元格样式变更')

  const leftRows: RedlineTableRenderRow[] = []
  for (let i = 0; i < left.cells.length; i += 1) {
    const r = leftRowsMap.get(i)
    if (r != null) leftRows.push(r)
  }
  const rightRows: RedlineTableRenderRow[] = []
  for (let j = 0; j < right.cells.length; j += 1) {
    const r = rightRowsMap.get(j)
    if (r != null) rightRows.push(r)
  }

  const hasDiff = changedCellCount > 0 || rowDiffCount > 0 || fmtTags.length > 0
  let tableDiffIdx: number | undefined
  if (hasDiff && changedCellCount === 0 && rowDiffCount === 0) {
    tableDiffIdx = allocDiffIdx()
  }

  return {
    hasDiff,
    leftTable: {
      meta: left.meta,
      ...(left.colAligns != null ? { colAligns: left.colAligns } : {}),
      colCount: left.colCount,
      rows: leftRows,
      ...(left.aiBadge != null ? { aiBadge: left.aiBadge } : {}),
    },
    rightTable: {
      meta: right.meta,
      ...(right.colAligns != null ? { colAligns: right.colAligns } : {}),
      colCount: right.colCount,
      rows: rightRows,
      ...(right.aiBadge != null ? { aiBadge: right.aiBadge } : {}),
    },
    fmtTags,
    changedCellCount: changedCellCount + rowDiffCount,
    ...(tableDiffIdx != null ? { tableDiffIdx } : {}),
  }
}

/* ================================ 5. 顶层逻辑单元对齐与 PreparedRedlineResult 组装 ================================ */

const MAX_UNIT_ALIGN_CELLS = 1_000_000

function tableExactSignature(tbl: RedlineTableUnit): string {
  const rowSigs = tbl.cells.map(rowAlignSignature)
  return '__TBL__:' + String(tbl.colCount) + ':' + rowSigs.join('\n')
}

function tableHeaderFingerprint(tbl: RedlineTableUnit): string {
  const head = tbl.cells[0] != null ? rowAlignSignature(tbl.cells[0]) : ''
  return '__TBLH__:' + head
}

function unitExactKey(u: RedlineDocUnit): string {
  if (u.kind === 'table') return tableExactSignature(u)
  const p = u.parsed
  if (p.kind === 'image') return '__IMG__:' + p.path + ':' + p.alt
  if (p.kind === 'directive') {
    return '__DIR__:' + p.directiveKind + ':' + (p.orientation ?? '') + ':' + (p.paperSize ?? '')
  }
  if (p.kind === 'ai-placeholder') return '__AI__:' + p.aiKey + ':' + p.body
  if (p.kind === 'code') return '__CODE__:' + p.body.trim()
  return alignKey(u.fmtLine)
}

function unitSecondaryKindKey(u: RedlineDocUnit): string {
  if (u.kind === 'table') return tableHeaderFingerprint(u)
  const p = u.parsed
  if (p.kind === 'directive') return '__DIRK__:' + p.directiveKind
  if (p.kind === 'image') return '__IMGK__:' + p.path
  if (p.kind === 'ai-placeholder') return '__AIK__:' + p.aiKey
  return ''
}

function canPairInGap(a: RedlineDocUnit, b: RedlineDocUnit): boolean {
  if (a.kind === 'table' || b.kind === 'table') return a.kind === 'table' && b.kind === 'table'
  if (a.parsed.kind === 'directive' || b.parsed.kind === 'directive') {
    return a.parsed.kind === 'directive' && b.parsed.kind === 'directive'
  }
  return true
}

/**
 * 主入口：将左右两版原始 Markdown 文本解析、整表聚合、指令语义化、AI 段落脱壳，
 * 并返回可直接供 `RedlineView` 渲染的 `PreparedRedlineResult`（含统计与差异跳转总数）。
 */
export function prepareRedlineDiff(
  leftText: string,
  rightText: string,
  opts: PrepareRedlineOptions = {},
): PreparedRedlineResult {
  const parseRich = opts.parseRichRuns ?? parseInlineRichRunsPure
  const leftUnits = parseRedlineUnits(leftText)
  const rightUnits = parseRedlineUnits(rightText)
  const approximate = leftUnits.length * rightUnits.length > MAX_UNIT_ALIGN_CELLS
  const pairs = approximate
    ? []
    : lcsIndexPairs(leftUnits.map(unitExactKey), rightUnits.map(unitExactKey), MAX_UNIT_ALIGN_CELLS)

  const items: PreparedDiffItem[] = []
  const stats: RedlineStats = {
    changed: 0,
    removed: 0,
    added: 0,
    replaced: 0,
    same: 0,
    approximate,
  }
  let diffCount = 0
  let seq = 0
  const nextKey = (prefix: string): string => prefix + '-' + String(seq++)
  const allocDiffIdx = (): number => {
    const idx = diffCount
    diffCount += 1
    return idx
  }

  const pushDelUnit = (u: RedlineDocUnit): void => {
    if (u.kind === 'table') {
      const idx = allocDiffIdx()
      items.push({
        kind: 'table-del',
        key: nextKey('tdl'),
        diffIdx: idx,
        leftTable: buildSingleSideTableRender(u, 'del', parseRich),
      })
      stats.removed += 1
      stats.changed += 1
      return
    }
    const idx = allocDiffIdx()
    items.push({ kind: 'del', key: nextKey('dl'), diffIdx: idx, lp: u.parsed })
    stats.removed += 1
    stats.changed += 1
  }

  const pushInsUnit = (u: RedlineDocUnit): void => {
    if (u.kind === 'table') {
      const idx = allocDiffIdx()
      items.push({
        kind: 'table-ins',
        key: nextKey('tin'),
        diffIdx: idx,
        rightTable: buildSingleSideTableRender(u, 'ins', parseRich),
      })
      stats.added += 1
      stats.changed += 1
      return
    }
    const idx = allocDiffIdx()
    items.push({ kind: 'ins', key: nextKey('in'), diffIdx: idx, rp: u.parsed })
    stats.added += 1
    stats.changed += 1
  }

  const pushPairedUnits = (lu: RedlineDocUnit, ru: RedlineDocUnit): void => {
    if (lu.kind === 'table' && ru.kind === 'table') {
      const cmp = compareTableUnits(lu, ru, parseRich, allocDiffIdx)
      if (!cmp.hasDiff) {
        items.push({
          kind: 'table-same',
          key: nextKey('tsm'),
          leftTable: cmp.leftTable,
          rightTable: cmp.rightTable,
        })
        stats.same += 1
      } else {
        items.push({
          kind: 'table-diff',
          key: nextKey('tdiff'),
          ...(cmp.tableDiffIdx != null ? { tableDiffIdx: cmp.tableDiffIdx } : {}),
          leftTable: cmp.leftTable,
          rightTable: cmp.rightTable,
          fmtTags: cmp.fmtTags,
          changedCellCount: cmp.changedCellCount,
        })
        stats.replaced += 1
        stats.changed += 1
      }
      return
    }

    if (lu.kind === 'table' || ru.kind === 'table') {
      pushDelUnit(lu)
      pushInsUnit(ru)
      return
    }

    const lp = lu.parsed
    const rp = ru.parsed
    const fmtDesc = extractBlockFmtDiff(lu.fmtLine, ru.fmtLine).fmtDesc

    // 排版指令对比（分页符 / 页面方向）
    if (lp.kind === 'directive' && rp.kind === 'directive') {
      const sameDir = lp.directiveKind === rp.directiveKind
        && lp.orientation === rp.orientation
        && lp.paperSize === rp.paperSize
      if (sameDir) {
        items.push({ kind: 'same', key: nextKey('sm'), lp, rp })
        stats.same += 1
      } else {
        const idx = allocDiffIdx()
        items.push({
          kind: 'replace-directive',
          key: nextKey('rdir'),
          diffIdx: idx,
          lp,
          rp,
          fmtDesc: '排版变更：' + lp.label + ' → ' + rp.label,
        })
        stats.replaced += 1
        stats.changed += 1
      }
      return
    }
    if (lp.kind === 'directive' || rp.kind === 'directive') {
      pushDelUnit(lu)
      pushInsUnit(ru)
      return
    }

    // 图片对比（含媒体 SHA-1 指纹更新检测与宽高/对齐/旋转样式变更）
    if (lp.kind === 'image' && rp.kind === 'image') {
      const imgMediaChanged = hasImageMediaSha1Diff(lp.path, opts.leftMediaSha1Map, opts.rightMediaSha1Map)
      if (lp.path === rp.path && lp.alt === rp.alt && fmtDesc === '' && !imgMediaChanged) {
        items.push({ kind: 'same', key: nextKey('sm'), lp, rp })
        stats.same += 1
      } else {
        const idx = allocDiffIdx()
        items.push({
          kind: 'replace-fallback',
          key: nextKey('rimg'),
          diffIdx: idx,
          lp,
          rp,
          fmtDesc: imgMediaChanged
            ? (fmtDesc !== '' ? fmtDesc + ' · 图像内容已更新' : '图像内容已更新')
            : fmtDesc,
        })
        stats.replaced += 1
        stats.changed += 1
      }
      return
    }
    if (lp.kind === 'image' || rp.kind === 'image') {
      const idx = allocDiffIdx()
      items.push({
        kind: 'replace-fallback',
        key: nextKey('rfb'),
        diffIdx: idx,
        lp,
        rp,
        fmtDesc,
      })
      stats.replaced += 1
      stats.changed += 1
      return
    }

    // 文本类块（标题 / 正文 / 题注 / AI 占位 / 代码行）逐字 + 富文本格式比对
    const lRuns = parseRich(lp.body)
    const rRuns = parseRich(rp.body)
    const lClean = lRuns.map((x) => x.text).join('')
    const rClean = rRuns.map((x) => x.text).join('')
    const segs = diffSegments(lClean, rClean)
    const cmpRuns = compareRichRuns(lRuns, rRuns, segs)
    const hasTextDiff = segs.some((s) => s.kind !== 'same')
    const kindChanged = lp.kind !== rp.kind || (lp.kind === 'h' && rp.kind === 'h' && lp.level !== rp.level)
    const aiKeyChanged = lp.kind === 'ai-placeholder' && rp.kind === 'ai-placeholder' && lp.aiKey !== rp.aiKey
    const hasRealDiff = hasTextDiff || cmpRuns.hasFormatDiff || kindChanged || fmtDesc !== '' || aiKeyChanged

    if (!hasRealDiff) {
      items.push({ kind: 'same', key: nextKey('sm'), lp, rp })
      stats.same += 1
      return
    }

    const idx = allocDiffIdx()
    const kindDesc = kindChanged ? ('格式变更：' + blockKindLabel(lp) + ' → ' + blockKindLabel(rp)) : ''
    const mergedFmtDesc = aiKeyChanged
      ? (fmtDesc !== '' ? fmtDesc + ' · AI 段落名称变更' : 'AI 段落名称变更')
      : fmtDesc
    items.push({
      kind: 'replace-rich',
      key: nextKey('rp'),
      diffIdx: idx,
      lp,
      rp,
      leftRuns: cmpRuns.left,
      rightRuns: cmpRuns.right,
      kindChanged,
      kindDesc,
      fmtDesc: mergedFmtDesc,
    })
    stats.replaced += 1
    stats.changed += 1
  }

  const pushGap = (ai: number, bi: number, aEnd: number, bEnd: number): void => {
    const la = leftUnits.slice(ai, aEnd)
    const lb = rightUnits.slice(bi, bEnd)
    if (la.length === 0 && lb.length === 0) return
    if (la.length === 0) {
      for (const u of lb) pushInsUnit(u)
      return
    }
    if (lb.length === 0) {
      for (const u of la) pushDelUnit(u)
      return
    }

    // 先在间隙内做二级结构锚点对齐（同表头表格 / 同类排版指令 / 同路径图片），避免删除一段文字导致后续整表错位
    const lSec = la.map((u, idx) => {
      const k = unitSecondaryKindKey(u)
      return k !== '' ? k : '__UL_' + String(idx)
    })
    const rSec = lb.map((u, idx) => {
      const k = unitSecondaryKindKey(u)
      return k !== '' ? k : '__UR_' + String(idx)
    })
    const secPairs = lcsIndexPairs(lSec, rSec, 64_000)

    const flushSubGap = (pA: number, pB: number, eA: number, eB: number): void => {
      let x = pA
      let y = pB
      while (x < eA && y < eB) {
        const lx = la[x]
        const ry = lb[y]
        if (canPairInGap(lx, ry)) {
          pushPairedUnits(lx, ry)
          x += 1
          y += 1
        } else if (lx.kind === 'table' || lx.parsed.kind === 'directive') {
          // 优先检查右侧后续是否存在同类型块可配对
          let foundY = -1
          for (let yy = y + 1; yy < eB; yy += 1) {
            if (canPairInGap(lx, lb[yy])) { foundY = yy; break }
          }
          if (foundY >= 0) {
            for (let yy = y; yy < foundY; yy += 1) pushInsUnit(lb[yy])
            pushPairedUnits(lx, lb[foundY])
            x += 1
            y = foundY + 1
          } else {
            pushDelUnit(lx)
            x += 1
          }
        } else {
          // 左侧是普通段，右侧是表格/指令：先看左侧后续有无表格/指令
          let foundX = -1
          for (let xx = x + 1; xx < eA; xx += 1) {
            if (canPairInGap(la[xx], ry)) { foundX = xx; break }
          }
          if (foundX >= 0) {
            for (let xx = x; xx < foundX; xx += 1) pushDelUnit(la[xx])
            pushPairedUnits(la[foundX], ry)
            x = foundX + 1
            y += 1
          } else {
            pushInsUnit(ry)
            y += 1
          }
        }
      }
      while (x < eA) { pushDelUnit(la[x]); x += 1 }
      while (y < eB) { pushInsUnit(lb[y]); y += 1 }
    }

    let curA = 0
    let curB = 0
    for (const [sa, sb] of secPairs) {
      flushSubGap(curA, curB, sa, sb)
      pushPairedUnits(la[sa], lb[sb])
      curA = sa + 1
      curB = sb + 1
    }
    flushSubGap(curA, curB, la.length, lb.length)
  }

  let i = 0
  let j = 0
  for (const [pi, pj] of pairs) {
    pushGap(i, j, pi, pj)
    pushPairedUnits(leftUnits[pi], rightUnits[pj])
    i = pi + 1
    j = pj + 1
  }
  pushGap(i, j, leftUnits.length, rightUnits.length)

  return { items, stats, diffCount }
}
