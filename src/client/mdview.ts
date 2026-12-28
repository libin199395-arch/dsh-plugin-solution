/**
 * Markdown 预览（生成内容 / 内容版本共用）：只认标题、段落、代码围栏、管道表、独占一行的图片、题注；
 * 其余按原文保留。目的不是完整 Markdown，而是让表格和图片在面板/版本弹窗里**能看**。
 *
 * 2026-11-24：从 index.ts 抽出（版本中心的「查看某版」也改成弹窗并要渲染，两边共用同一套解析）。
 * 2026-12-03（方案 A）：`ArtPreview` 新增可选 `docFormat`，行内富文本 / 正文样式 / 表格边框与表头底纹
 * 统一复用 `doc-render.ts` 内核 —— 与格式管理 A4 预览、合稿全文预览同一口径；不传 docFormat 时保持原阅读样式。
 */
import { createElement as h, memo, useEffect, useMemo, useRef, useState } from 'react'
import { API } from './http.js'
import { wordAutoLineHeightCss } from '../doc-metrics.js'
import {
  cellBorderStylesOf,
  cssFontFamily,
  DOC_PT_TO_PX,
  DocTableView,
  findHeadingStyleSpec,
  headingPrefixOf,
  renderInlineRich,
  renderInlineRichHighlighted,
  type DocTableData,
} from './doc-render.js'
import type { DocFormatRecord } from '../formatlib.js'
import type { HeadingNumberingPreset } from '../ooxml.js'
import {
  advanceHeadingCounters,
  parseHeadingNumCounters,
  resolveEffectiveHeadingLevel,
  stripLeadingHeadingNumber,
} from '../headingnum.js'
import {
  contrastTextColorForBg,
  isTableSeparatorCells,
  parseTableColAligns,
  parseTableMerges,
  type TableCellSpec,
  type TableColAlign,
} from '../tablemerge.js'
import { BODY_AI_BLOCK_END_RE, parseBlankParagraphMarker, parseBlockStyleDirective, parseBodyAiBlockHeader, parseBodyAiToken, parseTableMetaLine, type BlockImageRotate, type BlockTextAlign, type TableMetaLine } from './blockparse.js'
import { computeBlockCaptionPrefixes, type CaptionNumberingMode } from './editor-format-painter-core.js'
import { RotatedImage } from './ui-shared.js'

/* ---------------- v0.30.0：生成内容预览（Markdown 表格 / 图片） ---------------- */

export type ArtMdBlock =
  | { kind: 'h'; level: number; text: string; font?: string; size?: number; align?: BlockTextAlign; lineSpacing?: number; color?: string }
  | { kind: 'p'; text: string; font?: string; size?: number; align?: BlockTextAlign; firstLineIndent?: number; lineSpacing?: number; color?: string }
  | { kind: 'code'; text: string }
  | { kind: 'table'; rows: string[][]; cells?: TableCellSpec[][]; colAligns?: TableColAlign[]; tableStyle?: TableMetaLine['tableStyle']; fontSize?: number; colWidths?: number[]; rowHeights?: Array<number | null> }
  | { kind: 'image'; alt: string; path: string; rotate?: BlockImageRotate; width?: number; align?: 'left' | 'center' | 'right' }
  | { kind: 'ai'; aiKey: string; text: string; font?: string; size?: number; align?: BlockTextAlign; firstLineIndent?: number; lineSpacing?: number; color?: string }
  /** v0.48.2：`〖表〗…〖/表〗` / `〖图〗…〖/图〗`（含方括号别名）→ 题注样式，不再把标记露出来 */
  | { kind: 'caption'; tag?: '表' | '图'; text: string }

export interface ArtHeadingMeta {
  effLevel: number
  prefix: string
}

/**
 * 与 `RenderedBlockEditor` / `docgen.ts` 100% 同源的 1–9 级标题层级换算与自动编号推算：
 *  - 复用 `headingnum.ts` 唯一真源（`parseHeadingNumCounters` / `resolveEffectiveHeadingLevel` / `advanceHeadingCounters`）
 *    与 `headingPrefixOf`，确保跨级跳级补 `1` 防 `.0.`；
 *  - 未开启编号（`headingNumbering == null || headingNumbering === 'none'`）时仍准确算出 `effLevel`，`prefix` 为空串。
 */
export function computeArtHeadingMeta(
  blocks: readonly ArtMdBlock[],
  opts?: {
    chapterNum?: number | string
    headingNumbering?: HeadingNumberingPreset | null
  },
): Map<number, ArtHeadingMeta> {
  const out = new Map<number, ArtHeadingMeta>()
  const baseNums = parseHeadingNumCounters(opts?.chapterNum)
  const baseDepth = baseNums.length
  const preset = opts?.headingNumbering
  const hasNumbering = preset != null && preset !== 'none'
  let counters = [...baseNums]
  for (let i = 0; i < blocks.length; i += 1) {
    const b = blocks[i]
    if (b.kind !== 'h') continue
    const effLevel = resolveEffectiveHeadingLevel(b.level, baseDepth, b.text)
    counters = advanceHeadingCounters(counters, effLevel)
    const prefix = hasNumbering ? headingPrefixOf(preset, effLevel, counters) : ''
    out.set(i, { effLevel, prefix })
  }
  return out
}

/** 项目内图片预览地址（只读、服务端限项目目录与图片扩展名） */
export function contentMediaUrl(dir: string, rel: string, rev?: number): string {
  const raw = String(rel ?? '').trim()
  const low = raw.toLowerCase()
  if (
    raw.startsWith('/')
    || low.startsWith('http://')
    || low.startsWith('https://')
    || low.startsWith('data:')
    || low.startsWith('blob:')
  ) return raw
  // rev：回填后强制换 URL（浏览器对同一 URL 的 <img> 会吃内存缓存；服务端 ETag 管的是 HTTP 缓存）
  const tail = rev != null && rev > 0 ? '&v=' + String(rev) : ''
  if (dir.startsWith('kb:')) {
    const kbId = dir.slice(3).trim()
    const cleanFile = raw.startsWith('./assets/')
      ? raw.slice(9)
      : (raw.startsWith('assets/') ? raw.slice(7) : raw)
    return API + '/knowledge/asset?id=' + encodeURIComponent(kbId) + '&file=' + encodeURIComponent(cleanFile) + tail
  }
  return API + '/content/media?dialog=' + encodeURIComponent(dir) + '&rel=' + encodeURIComponent(raw) + tail
}

/** 是否为浏览器原生不支持直接光栅渲染的 Word 矢量图（.emf / .wmf） */
export function isWordNativeVectorPath(path: string): boolean {
  return /\.(?:emf|wmf)(?:[?#].*)?$/i.test(String(path ?? '').trim())
}

/** 浏览器加载 .emf / .wmf 失败时的友好占位文案 */
export function wordVectorFallbackText(path: string): string {
  const clean = String(path ?? '').trim().replace(/\\/g, '/').replace(/[?#].*$/, '')
  const name = clean.split('/').filter((s) => s !== '').pop() || clean
  return 'Word 原生矢量图（' + name + '），导出 Word 后正常显示'
}

export interface HighlightSpec {
  query: string
  caseSensitive?: boolean
  /** 当前焦点命中序号（0-based） */
  activeIndex: number
}

/**
 * 纯 React 元素拆分高亮：严禁 dangerouslySetInnerHTML，不破坏表格/标题/段落排版。
 * 同一轮渲染共用 `counter` 递增值，为所有命中生成连续 `data-hit-idx` 与 `.sw-hit` / `.sw-hit.cur`。
 */
function highlightChunk(
  text: string,
  spec: HighlightSpec | null | undefined,
  counter: { n: number },
  keyPrefix: string,
): unknown {
  if (spec == null || spec.query === '' || text === '') return text
  const needle = spec.caseSensitive === true ? spec.query : spec.query.toLowerCase()
  const hay = spec.caseSensitive === true ? text : text.toLowerCase()
  if (needle === '' || !hay.includes(needle)) return text
  const parts: unknown[] = []
  let pos = 0
  while (pos <= hay.length - needle.length) {
    const idx = hay.indexOf(needle, pos)
    if (idx === -1) break
    if (idx > pos) parts.push(text.slice(pos, idx))
    const occ = counter.n
    counter.n += 1
    const isCur = occ === spec.activeIndex
    parts.push(h('mark', {
      key: keyPrefix + '-h' + String(occ),
      className: isCur ? 'sw-hit cur' : 'sw-hit',
      'data-hit-idx': String(occ),
    }, text.slice(idx, idx + needle.length)))
    pos = idx + needle.length
  }
  if (pos < text.length) parts.push(text.slice(pos))
  return parts.length === 1 ? parts[0] : parts
}

/** 原文（raw）模式复用：将整段文本安全拆分为普通文字与 `<mark className="sw-hit">` */
export function highlightPlainText(text: string, spec: HighlightSpec | null | undefined): unknown {
  if (spec == null || spec.query === '') return text
  return highlightChunk(text, spec, { n: 0 }, 'raw')
}

/**
 * 行内加粗：`**文字**` 与写节约定里的 `〖粗〗文字〖/粗〗`（含方括号别名 `【粗】…【/粗】`）。
 * v0.48.2：以前预览只认 `**`，产物里按格式要求写的 `【粗】` 会原样露出标记 —— 现在预览与合稿同一口径。
 * 标记没闭合时按普通文字显示（不吞后面的内容）。
 */
export function inlineBold(
  text: string,
  spec?: HighlightSpec | null,
  counter?: { n: number },
  keyPrefix = 'ib',
): unknown[] {
  // 方括号别名先归一（与 docgen.normalizeMarkBrackets 同一口径）
  const src = String(text ?? '')
    .replace(/【粗】/g, '〖粗〗')
    .replace(/【\/粗】|【／粗】/g, '〖/粗〗')
  const out: unknown[] = []
  const ctr = counter ?? { n: 0 }
  let buf = ''
  let i = 0
  let key = 0
  const flush = (): void => {
    if (buf !== '') {
      out.push(highlightChunk(buf, spec, ctr, keyPrefix + '-t' + String(key)))
      key += 1
      buf = ''
    }
  }
  while (i < src.length) {
    if (src.startsWith('\\*\\*', i)) { buf += '**'; i += 3; continue }
    if (src.startsWith('**', i)) {
      const close = src.indexOf('**', i + 2)
      if (close > i + 2) {
        flush()
        out.push(h('b', { key: 'b' + String(key) }, highlightChunk(src.slice(i + 2, close), spec, ctr, keyPrefix + '-b' + String(key))))
        key += 1
        i = close + 2
        continue
      }
    }
    // 写节约定的加粗标记：〖粗〗…〖/粗〗（长度 3 / 4 个字符）
    if (src.startsWith('〖粗〗', i)) {
      const close = src.indexOf('〖/粗〗', i + 3)
      if (close > i + 3) {
        flush()
        out.push(h('b', { key: 'b' + String(key) }, highlightChunk(src.slice(i + 3, close), spec, ctr, keyPrefix + '-b' + String(key))))
        key += 1
        i = close + 4
        continue
      }
    }
    buf += src[i]
    i += 1
  }
  flush()
  return out
}

/* ---------------- 2026-12-03：按生效格式渲染节点正文（方案 A，统一渲染内核） ---------------- */

/**
 * 面板字号缩放：节点正文不是纸页（栏宽 ≠ A4 版心），字号按屏幕阅读比例展示 ——
 * 既保留格式里各级标题/正文/表格的相对大小差异，又保证仿宋等细笔画字体在屏幕上清晰不发虚。
 */
export const ART_DOC_SCALE = 0.9

export type ArtDensity = 'normal' | 'sidebar' | 'paper'

function artEffectiveBodyPx(fmt: DocFormatRecord, density: ArtDensity): number {
  const raw = Math.max(8, Number(fmt.body.size) || 12) * DOC_PT_TO_PX
  if (density === 'paper') return raw
  if (density === 'sidebar') {
    // 窄侧栏舒适阅读区间：下限 15px 避免仿宋发虚，上限 16.5px 避免三号字在窄栏里过挤
    return Math.max(15, Math.min(16.5, raw * 0.92))
  }
  return Math.max(14.5, Math.min(18.5, raw * ART_DOC_SCALE))
}

function artEffectiveScale(fmt: DocFormatRecord, density: ArtDensity): number {
  if (density === 'paper') return 1
  const raw = Math.max(8, Number(fmt.body.size) || 12) * DOC_PT_TO_PX
  return artEffectiveBodyPx(fmt, density) / raw
}

function artPtPx(ptValue: number, scale = ART_DOC_SCALE): string {
  return (ptValue * DOC_PT_TO_PX * scale).toFixed(2) + 'px'
}

function artAlign(align: string | undefined): 'left' | 'center' | 'right' | 'justify' | undefined {
  if (align == null) return undefined
  return align === 'both' ? 'justify' : (align as 'left' | 'center' | 'right')
}

/**
 * 行内富文本渲染（ArtPreview 用）：统一走 `doc-render.renderInlineRich`，
 * 同时保留既有 `HighlightSpec` 检索高亮（文本叶子先拆 `.sw-hit`，再套加粗/倾斜/下划线/横杆）。
 */
function artInline(
  text: string,
  hl: HighlightSpec | null | undefined,
  counter: { n: number },
  keyPrefix: string,
): unknown {
  if (hl == null || hl.query === '') return renderInlineRich(text)
  return renderInlineRichHighlighted(text, {
    query: hl.query,
    caseSensitive: hl.caseSensitive,
    activeIndex: hl.activeIndex,
  }, counter, keyPrefix)
}

/** 按密度计算正文容器样式：'paper' 为 1:1 真实 A4 纸面（正黑文字、严格遵循 docFormat 行距字号）；其余保留屏幕阅读缩放 */
export function artBodyStyleFor(fmt: DocFormatRecord, density: ArtDensity = 'normal'): Record<string, string> {
  const bodyPx = artEffectiveBodyPx(fmt, density)
  if (density === 'paper') {
    const linePt = fmt.body.linePt ?? (fmt.body.lineSpacingRule === 'exact' ? fmt.body.lineSpacing : undefined)
    const lineRule = fmt.body.lineRule ?? fmt.body.lineSpacingRule
    return {
      fontFamily: cssFontFamily(fmt.body.font, fmt.body.westFont),
      fontSize: bodyPx.toFixed(2) + 'px',
      lineHeight: wordAutoLineHeightCss(fmt.body.lineSpacing ?? 1.5, { font: fmt.body.font, linePt, lineRule }),
      color: '#111',
    }
  }
  const minLine = density === 'sidebar' ? 1.72 : 1.65
  const lineH = Math.max(fmt.body.lineSpacing ?? 1.5, minLine)
  return {
    fontFamily: cssFontFamily(fmt.body.font, fmt.body.westFont),
    fontSize: bodyPx.toFixed(2) + 'px',
    lineHeight: String(lineH),
  }
}

/** 正文容器样式：字体/字号/行距按生效格式（docFormat 缺省时返回 undefined，走原有 CSS） */
export function artBodyStyle(fmt: DocFormatRecord): Record<string, string> {
  return artBodyStyleFor(fmt, 'normal')
}

/** 按密度计算某级标题样式：取格式里对应 level 的字体/字号/加粗/对齐/段距（缺失深层时回退到不超过目标层级的最深一级） */
export function artHeadingStyleFor(fmt: DocFormatRecord, level: number, density: ArtDensity = 'normal'): Record<string, string | number> {
  const lv = Math.max(1, Math.min(9, Math.floor(level) || 1))
  const hd = findHeadingStyleSpec(fmt.headings, lv)
  if (hd == null) return {}
  if (density === 'paper') {
    const headPx = (Number(hd.size) || fmt.body.size) * DOC_PT_TO_PX
    return {
      fontFamily: cssFontFamily(hd.font, hd.westFont ?? fmt.body.westFont),
      fontSize: headPx.toFixed(2) + 'px',
      fontWeight: hd.bold !== false ? 700 : 400,
      lineHeight: wordAutoLineHeightCss(hd.lineSpacing ?? 1.35, {
        font: hd.font,
        linePt: hd.linePt,
        lineRule: hd.lineRule,
      }),
      textAlign: artAlign(hd.align) ?? (lv === 1 ? 'center' : 'left'),
      marginTop: artPtPx(hd.spaceBefore ?? 10, 1),
      marginBottom: artPtPx(hd.spaceAfter ?? 6, 1),
      color: '#111',
    }
  }
  const bodyPx = artEffectiveBodyPx(fmt, density)
  const scale = artEffectiveScale(fmt, density)
  const maxHeadPx = density === 'sidebar' ? 21 : 26
  const headPx = Math.max(bodyPx, Math.min(maxHeadPx, (Number(hd.size) || fmt.body.size) * DOC_PT_TO_PX * scale))
  return {
    fontFamily: cssFontFamily(hd.font, hd.westFont ?? fmt.body.westFont),
    fontSize: headPx.toFixed(2) + 'px',
    fontWeight: hd.bold !== false ? 700 : 400,
    lineHeight: Math.max(hd.lineSpacing ?? 1.4, 1.4),
    textAlign: artAlign(hd.align) ?? (lv === 1 ? 'center' : 'left'),
    marginTop: artPtPx(hd.spaceBefore ?? 10, scale),
    marginBottom: artPtPx(hd.spaceAfter ?? 5, scale),
  }
}

/** 某级标题样式：取格式里对应 level 的字体/字号/加粗/对齐/段距 */
export function artHeadingStyle(fmt: DocFormatRecord, level: number): Record<string, string | number> {
  return artHeadingStyleFor(fmt, level, 'normal')
}

/** 按密度计算正文段落样式：首行缩进 / 段前段后 / 对齐 */
export function artParaStyleFor(fmt: DocFormatRecord, density: ArtDensity = 'normal'): Record<string, string | number> {
  const scale = artEffectiveScale(fmt, density)
  const indent = fmt.body.firstLineIndent ?? 0
  return {
    textIndent: indent > 0 ? String(indent) + 'em' : '0',
    textAlign: artAlign(fmt.body.align) ?? 'justify',
    marginTop: artPtPx(fmt.body.spaceBefore ?? 0, scale),
    marginBottom: artPtPx(fmt.body.spaceAfter ?? (density === 'paper' ? 0 : 4), scale),
  }
}

/** 正文段落样式：首行缩进 / 段前段后 / 对齐 */
export function artParaStyle(fmt: DocFormatRecord): Record<string, string | number> {
  return artParaStyleFor(fmt, 'normal')
}

/** 题注样式（表注 / 图注）：字体/字号/加粗/对齐与生效格式一致 */
export function artCaptionStyle(fmt: DocFormatRecord, tag?: '表' | '图', density: ArtDensity = 'normal'): Record<string, string | number> {
  const cap = tag === '图' ? fmt.figureCaption : fmt.tableCaption
  if (density === 'paper') {
    const capPx = (Number(cap.size) || 10.5) * DOC_PT_TO_PX
    return {
      fontFamily: cssFontFamily(cap.font, fmt.body.westFont),
      fontSize: capPx.toFixed(2) + 'px',
      fontWeight: cap.bold ? 700 : 400,
      lineHeight: wordAutoLineHeightCss(cap.lineSpacing ?? 1.25, cap.font),
      textAlign: artAlign(cap.align) ?? 'center',
      color: '#111',
    }
  }
  const scale = artEffectiveScale(fmt, density)
  const capPx = Math.max(12.5, Math.min(16, (Number(cap.size) || 10.5) * DOC_PT_TO_PX * scale))
  return {
    fontFamily: cssFontFamily(cap.font, fmt.body.westFont),
    fontSize: capPx.toFixed(2) + 'px',
    fontWeight: cap.bold ? 700 : 400,
    textAlign: artAlign(cap.align) ?? 'center',
  }
}

/** 拆一行管道表（处理 `\|` 转义；还原 `&nbsp;` 与 `<br>`；保留单元格内连续空格与全角空格；空单元格保留） */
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
    if (s[i] === '\\' && s[i + 1] === '|') { buf += '|'; i += 1; continue }
    if (s[i] === '|') {
      out.push(buf.replace(/^[ \t]+|[ \t]+$/g, '').replace(/&nbsp;/gi, ' ').replace(/<br\s*\/?>/gi, '\n'))
      buf = ''
      continue
    }
    buf += s[i]
  }
  out.push(buf.replace(/^[ \t]+|[ \t]+$/g, '').replace(/&nbsp;/gi, ' ').replace(/<br\s*\/?>/gi, '\n'))
  return out
}

/**
 * 管道表：首行有 |，第二行是分隔行。
 * 分隔行判定与合稿同一口径（`tablemerge.isTableSeparatorCells`，GFM `:?-+:?`，1 个短横也认）——
 * 以前这里自带一份 `-{3,}`，`|--:|---|` 的表在预览里和解稿时一起认不出（2026-11-24）。
 */
function artTableAt(lines: string[], i: number): boolean {
  const line = lines[i]
  const next = lines[i + 1]
  if (line == null || next == null || !line.includes('|') || !next.includes('|')) return false
  if (/^\s*#{1,9}\s/.test(line)) return false
  return isTableSeparatorCells(splitPipeRow(next))
}

/**
 * 生成内容的"轻量 Markdown"解析：只认标题（1–9 级） / 段落 / 代码围栏 / 管道表 / 独占一行的图片 / 显式空行。
 * 目的不是完整 Markdown 渲染，而是让表格和图片在面板里**能看**；其余内容按原文保留。
 */
export function parseArtMarkdown(text: string): ArtMdBlock[] {
  const out: ArtMdBlock[] = []
  const lines = text.split(/\r?\n/)
  let buf: string[] = []
  let inFence = false
  type PendingArtFmt = {
    font?: string
    size?: number
    align?: BlockTextAlign
    firstLineIndent?: number
    lineSpacing?: number
    color?: string
  }
  let pendingFmt: PendingArtFmt | null = null
  const STANDALONE_FMT_RE = /^<!--\s*(?:fmt|style):\s*[^>]+?\s*-->$/i
  const hasArtFmtFields = (p: ReturnType<typeof parseBlockStyleDirective>): boolean =>
    p.font != null
    || p.size != null
    || p.align != null
    || p.firstLineIndent != null
    || p.lineSpacing != null
    || p.color != null
  const mergePendingArtFmt = (
    base: PendingArtFmt | null,
    next: ReturnType<typeof parseBlockStyleDirective>,
  ): PendingArtFmt => ({
    ...(base ?? {}),
    ...(next.font != null ? { font: next.font } : {}),
    ...(next.size != null ? { size: next.size } : {}),
    ...(next.align != null ? { align: next.align } : {}),
    ...(next.firstLineIndent != null ? { firstLineIndent: next.firstLineIndent } : {}),
    ...(next.lineSpacing != null ? { lineSpacing: next.lineSpacing } : {}),
    ...(next.color != null ? { color: next.color } : {}),
  })
  const flush = (): void => {
    const rawJoined = buf.join('\n').replace(/\r/g, '')
    buf = []
    if (rawJoined.trim() !== '') {
      const parsed = parseBlockStyleDirective(rawJoined)
      if (parsed.text.trim() === '' && STANDALONE_FMT_RE.test(rawJoined.trim())) {
        if (hasArtFmtFields(parsed)) pendingFmt = mergePendingArtFmt(pendingFmt, parsed)
        return
      }
      const blankSpaces = parseBlankParagraphMarker(parsed.text.trimStart())
      const effFmt = mergePendingArtFmt(pendingFmt, parsed)
      pendingFmt = null
      out.push({
        kind: 'p',
        text: blankSpaces != null ? blankSpaces : parsed.text,
        ...(effFmt.font != null ? { font: effFmt.font } : {}),
        ...(effFmt.size != null ? { size: effFmt.size } : {}),
        ...(effFmt.align != null ? { align: effFmt.align } : {}),
        ...(effFmt.firstLineIndent != null ? { firstLineIndent: effFmt.firstLineIndent } : {}),
        ...(effFmt.lineSpacing != null ? { lineSpacing: effFmt.lineSpacing } : {}),
        ...(effFmt.color != null ? { color: effFmt.color } : {}),
      })
    }
  }
  let pendingTblMeta: TableMetaLine | null = null
  let pendingImageRotate: BlockImageRotate | undefined
  let pendingImageWidth: number | undefined
  let pendingImageAlign: 'left' | 'center' | 'right' | undefined
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    if (/^\s{0,3}(`{3,}|~{3,})/.test(line)) {
      if (inFence) { out.push({ kind: 'code', text: buf.join('\n') }); buf = [] }
      else flush()
      inFence = !inFence
      continue
    }
    if (inFence) { buf.push(line); continue }
    if (line.trim() === '') {
      flush()
      pendingImageRotate = undefined
      pendingImageWidth = undefined
      pendingImageAlign = undefined
      continue
    }
    const aiHead = parseBodyAiBlockHeader(line.trim())
    if (aiHead != null) {
      let endIdx = -1
      for (let j = i + 1; j < lines.length; j += 1) {
        if (BODY_AI_BLOCK_END_RE.test(lines[j].trim())) { endIdx = j; break }
      }
      if (endIdx >= 0) {
        flush()
        out.push({
          kind: 'ai',
          aiKey: aiHead.aiKey,
          text: lines.slice(i + 1, endIdx).join('\n').trim(),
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
    const imgFmt = parseBlockStyleDirective(line)
    const aiTok = parseBodyAiToken(imgFmt.text)
    if (aiTok != null) {
      flush()
      out.push({
        kind: 'ai',
        aiKey: aiTok.aiKey,
        text: '',
        ...(imgFmt.font != null ? { font: imgFmt.font } : {}),
        ...(imgFmt.size != null ? { size: imgFmt.size } : {}),
        ...(imgFmt.align != null ? { align: imgFmt.align } : {}),
        ...(imgFmt.firstLineIndent != null ? { firstLineIndent: imgFmt.firstLineIndent } : {}),
        ...(imgFmt.lineSpacing != null ? { lineSpacing: imgFmt.lineSpacing } : {}),
        ...(imgFmt.color != null ? { color: imgFmt.color } : {}),
      })
      continue
    }
    const imgFmtAlign = imgFmt.align === 'left' || imgFmt.align === 'center' || imgFmt.align === 'right'
      ? imgFmt.align
      : undefined
    if (
      imgFmt.text.trim() === ''
      && (imgFmt.rotate != null || imgFmt.width != null || imgFmtAlign != null)
      && i + 1 < lines.length
      && /^ {0,3}!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)\s*$/.test(lines[i + 1])
    ) {
      flush()
      pendingImageRotate = imgFmt.rotate
      pendingImageWidth = imgFmt.width
      pendingImageAlign = imgFmtAlign
      continue
    }
    const im = /^ {0,3}!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)\s*$/.exec(imgFmt.text)
    if (im != null) {
      flush()
      pendingFmt = null
      const rot = imgFmt.rotate ?? pendingImageRotate
      const width = imgFmt.width ?? pendingImageWidth
      const align = imgFmtAlign ?? pendingImageAlign
      pendingImageRotate = undefined
      pendingImageWidth = undefined
      pendingImageAlign = undefined
      out.push({
        kind: 'image',
        alt: im[1],
        path: im[2],
        ...(rot != null && rot !== 0 ? { rotate: rot } : {}),
        ...(width != null ? { width } : {}),
        ...(align != null ? { align } : {}),
      })
      continue
    }
    if (imgFmt.text.trim() === '' && STANDALONE_FMT_RE.test(line.trim())) {
      flush()
      if (hasArtFmtFields(imgFmt)) pendingFmt = mergePendingArtFmt(pendingFmt, imgFmt)
      continue
    }
    const blankSpaces = parseBlankParagraphMarker(imgFmt.text.trimStart())
    if (blankSpaces != null) {
      flush()
      const effFmt = mergePendingArtFmt(pendingFmt, imgFmt)
      pendingFmt = null
      out.push({
        kind: 'p',
        text: blankSpaces,
        ...(effFmt.font != null ? { font: effFmt.font } : {}),
        ...(effFmt.size != null ? { size: effFmt.size } : {}),
        ...(effFmt.align != null ? { align: effFmt.align } : {}),
        ...(effFmt.firstLineIndent != null ? { firstLineIndent: effFmt.firstLineIndent } : {}),
        ...(effFmt.lineSpacing != null ? { lineSpacing: effFmt.lineSpacing } : {}),
        ...(effFmt.color != null ? { color: effFmt.color } : {}),
      })
      continue
    }
    // v0.48.2：题注标记独占一行（`【表】表名【/表】` / `〖图〗图名〖/图〗`）→ 题注样式，与合稿一致
    const cap = /^[【〖](表|图)[】〗]([\s\S]*?)[【〖][\/／]\1[】〗]$/.exec(line.trim())
    if (cap != null) { flush(); pendingFmt = null; out.push({ kind: 'caption', tag: cap[1] as '表' | '图', text: cap[2].trim() }); continue }
    const hm = /^ {0,3}(#{1,9})\s+(.+?)\s*#*\s*$/.exec(line)
    if (hm != null) {
      flush()
      const parsed = parseBlockStyleDirective(hm[2])
      const effFmt = mergePendingArtFmt(pendingFmt, parsed)
      pendingFmt = null
      out.push({
        kind: 'h',
        level: hm[1].length,
        text: parsed.text,
        ...(effFmt.font != null ? { font: effFmt.font } : {}),
        ...(effFmt.size != null ? { size: effFmt.size } : {}),
        ...(effFmt.align != null ? { align: effFmt.align } : {}),
        ...(effFmt.lineSpacing != null ? { lineSpacing: effFmt.lineSpacing } : {}),
        ...(effFmt.color != null ? { color: effFmt.color } : {}),
      })
      continue
    }
    const tblMeta = parseTableMetaLine(line)
    if (tblMeta != null) {
      flush()
      pendingTblMeta = tblMeta
      continue
    }
    if (artTableAt(lines, i)) {
      flush()
      const header = splitPipeRow(line)
      const colAligns = parseTableColAligns(splitPipeRow(lines[i + 1] ?? ''), header.length)
      const rows: string[][] = [header]
      let j = i + 2
      while (j < lines.length && lines[j].trim() !== '' && lines[j].includes('|')) {
        rows.push(splitPipeRow(lines[j]))
        j += 1
      }
      // v0.48.2：合并标记（【合并上】/【合并左】）与合稿同一口径，预览也按合并显示
      const merged = parseTableMerges(rows)
      out.push({
        kind: 'table',
        rows: merged.rows,
        cells: merged.cells,
        ...(colAligns != null ? { colAligns } : {}),
        ...(pendingTblMeta?.tableStyle != null ? { tableStyle: pendingTblMeta.tableStyle } : {}),
        ...(pendingTblMeta?.fontSize != null ? { fontSize: pendingTblMeta.fontSize } : {}),
        ...(pendingTblMeta?.colWidths != null ? { colWidths: pendingTblMeta.colWidths } : {}),
        ...(pendingTblMeta?.rowHeights != null ? { rowHeights: pendingTblMeta.rowHeights } : {}),
      })
      pendingTblMeta = null
      i = j - 1
      continue
    }
    pendingTblMeta = null
    buf.push(line)
  }
  if (inFence && buf.length > 0) out.push({ kind: 'code', text: buf.join('\n') })
  else flush()
  return out
}

/**
 * 《项目信息清单》表格本地化（2026-11-24，老板：表格第 1 列要显示中文「填写项」）。
 *
 * 只改**显示**：产物文件里的 `cover.type` 这类变量键一个字不动（下游 `snippet.ts parseInfoList`
 * 仍按变量键取值）。规则：
 *  - 预览只从表格开始：开头的 `# 项目信息清单` 标题与 `>` 说明（由工作台表单生成 / 键是点号变量键…）
 *    在面板里是冗余，去掉（老板：内容冗余了，去掉）；文件里这些行原样保留，切「原文」仍能看到；
 *  - 表头 `| 键 | 值 |` → `| 填写项 | 值 |`；
 *  - 数据行第 1 格是变量键且映射表里有中文标签 → 换成标签，其余格原样；
 *  - **派生项不显示**（`DERIVED_INFO_KEYS`）：金额三项不是人填的、是概算表带出来的，
 *    老板看表格时会以为"表单里怎么还有这三项"（2026-11-24：这个怎么还有）。文件里照写，给下游用。
 */
const DERIVED_INFO_KEYS = new Set(['budget.total', 'budget.engineering', 'budget.other'])

/** 常用内置表单变量键兜底中文名（优先取项目表单字段定义，缺失时回退至此表，避免表格裸露英文变量键） */
export const BUILTIN_INFO_KEY_LABELS: Record<string, string> = {
  'cover.type': '封面类型',
  'project.name': '项目名称',
  'project.schemeType': '方案类型',
  'project.owner': '建设单位',
  'project.start': '开工时间',
  'project.accept': '验收时间',
  'bid.method': '招标方式',
  'org.author': '编制单位',
  'org.phone': '联系电话',
  'org.address': '单位地址',
  'doc.date': '编制日期',
  'doc.version': '版本号',
  'doc.volume': '册名',
  'doc.subtitle': '副标题',
}

export function localizeInfoList(md: string, labels: Record<string, string>): string {
  if (md === '') return md
  const lines = md.split(/\r?\n/)
  // 跳过开头的空行 / 标题 / 引用说明，停在第一段正文（也就是表格）
  let start = 0
  while (start < lines.length) {
    const t = lines[start].trim()
    if (t === '' || /^#{1,9}\s/.test(t) || /^>\s?/.test(t)) { start += 1; continue }
    break
  }
  const body = lines.slice(start)
  const out: string[] = []
  for (const line of body) {
    const head = /^\|\s*键\s*\|/.exec(line)
    if (head != null) { out.push(line.replace(head[0], '| 填写项 |')); continue }
    const row = /^\|\s*([a-z][a-zA-Z0-9_.]*)\s*\|/.exec(line)
    if (row == null) { out.push(line); continue }
    if (DERIVED_INFO_KEYS.has(row[1])) continue
    const label = labels[row[1]] ?? BUILTIN_INFO_KEY_LABELS[row[1]]
    out.push(label == null ? line : line.replace(row[0], '| ' + label + ' |'))
  }
  return out.join('\n')
}

export type ArtPreviewVirtualSegment =
  | { kind: 'spacer'; height: number }
  | { kind: 'blocks'; start: number; end: number }

export interface ArtPreviewVirtualWindow {
  renderStart: number
  renderEnd: number
  totalHeight: number
  slotTops: number[]
  segments: ArtPreviewVirtualSegment[]
}

const ART_TBL_MERGE_ONLY_RE = /^[【〖\[]\s*(?:合并上|合并|合并↑|向上合并|纵向合并|合并左|合并←|向左合并|横向合并)\s*[】〗\]]$/
const ART_TBL_META_RE_G = /[【〖]\s*(?:底纹|背景|bg|框线|边框|对齐|垂直|字体|字号|不合并|合并列)\s*(?:[=:：＝][^】〗]*)?[】〗]/gi
const ART_TBL_INLINE_RE_G = /<\/?(?:u|s|b|i|em|strong|span|mark|sub|sup)\b[^>]*>|\*\*|__|~~|\{\/?color(?::[^}]*)?\}/gi
const ART_TBL_BR_RE = /<br\s*\/?>/gi

function estimateArtTableRowPxFast(
  row: readonly string[] | undefined,
  explicitPt: number | null | undefined,
  availPx: number,
  fontSizePx: number,
  lineHeightPx: number,
): number {
  if (explicitPt != null && Number.isFinite(explicitPt) && explicitPt > 0) {
    return Math.round(explicitPt * (96 / 72))
  }
  if (row == null || row.length === 0) return 32
  const fastCharLimit = Math.max(2, Math.floor(availPx / fontSizePx))
  let maxLines = 1
  for (let ci = 0; ci < row.length; ci += 1) {
    const raw = row[ci]
    if (raw == null || raw === '') continue
    const s = String(raw)
    if (s.length <= fastCharLimit && !s.includes('\n') && !s.includes('<br') && !s.includes('<BR')) continue
    const trimmed = s.trim()
    if (trimmed === '' || ART_TBL_MERGE_ONLY_RE.test(trimmed)) continue
    const cleaned = s.replace(ART_TBL_META_RE_G, '').replace(ART_TBL_INLINE_RE_G, '')
    if (cleaned === '') continue
    const norm = cleaned.replace(/\r\n?/g, '\n').replace(ART_TBL_BR_RE, '\n')
    const segs = norm.split('\n')
    let lines = 0
    for (let si = 0; si < segs.length; si += 1) {
      const seg = segs[si]
      if (seg === '') {
        lines += 1
      } else {
        let units = 0
        for (let k = 0; k < seg.length; k += 1) units += seg.charCodeAt(k) <= 0x7f ? 0.55 : 1.0
        lines += Math.max(1, Math.ceil((units * fontSizePx) / availPx))
      }
    }
    if (lines > maxLines) maxLines = lines
  }
  return maxLines <= 1 ? 32 : Math.round(Math.max(32, maxLines * lineHeightPx + 14))
}

/** 估算 ArtPreview 单个 Markdown 块的像素高度（纯函数，零 DOM 依赖） */
export function estimateArtBlockHeightPx(b: ArtMdBlock): number {
  if (b.kind === 'h') return 44
  if (b.kind === 'caption') return 28
  if (b.kind === 'image') return 260
  if (b.kind === 'table') {
    const rows = Array.isArray(b.rows) ? b.rows : []
    if (rows.length === 0) return 56
    const colCount = Math.max(1, rows[0]?.length ?? 0)
    const fontPt = b.fontSize != null && Number.isFinite(b.fontSize) && b.fontSize > 0 ? b.fontSize : 10.5
    const fontSizePx = fontPt * (96 / 72)
    const lineHeightPx = Math.round(fontSizePx * 1.42)
    const availPx = Math.max(28, (554 / colCount) - 14)
    let sum = 0
    for (let i = 0; i < rows.length; i += 1) {
      sum += estimateArtTableRowPxFast(rows[i], b.rowHeights?.[i], availPx, fontSizePx, lineHeightPx)
    }
    return Math.max(56, sum + 16)
  }
  if (b.kind === 'code') {
    const lines = Math.max(1, String(b.text ?? '').split('\n').length)
    return Math.max(48, lines * 20 + 24)
  }
  const txt = String(b.text ?? '')
  if (txt.trim() === '') return b.kind === 'ai' ? 56 : 28
  const rawLines = txt.split('\n')
  let wrapped = 0
  for (let i = 0; i < rawLines.length; i += 1) {
    wrapped += Math.max(1, Math.ceil(rawLines[i].length / 34))
  }
  return Math.max(28, wrapped * 24 + 10)
}

/**
 * 纯函数：按前缀高度数组与视口滚动坐标计算 `ArtPreview` 的可视块窗口与交替占位段。
 * O(N) 构建前缀坐标 + O(log N) 二分定位可视区间，并合并 `pinnedIndices`。
 */
export function computeArtPreviewVirtualWindow(params: {
  heights: readonly number[]
  scrollTop: number
  viewportHeight: number
  overscanPx?: number
  pinnedIndices?: ReadonlySet<number>
}): ArtPreviewVirtualWindow {
  const n = params.heights.length
  if (n === 0) {
    return { renderStart: 0, renderEnd: -1, totalHeight: 0, slotTops: [], segments: [] }
  }
  const slotTops = new Array<number>(n)
  const slotBottoms = new Array<number>(n)
  let acc = 0
  for (let i = 0; i < n; i += 1) {
    slotTops[i] = acc
    const rawH = params.heights[i]
    const hPx = Number.isFinite(rawH) && rawH > 0 ? rawH : 32
    acc += hPx
    slotBottoms[i] = acc
  }
  const totalHeight = acc
  const vpH = Number.isFinite(params.viewportHeight) && params.viewportHeight > 0 ? params.viewportHeight : 0
  if (vpH <= 0) {
    return {
      renderStart: 0,
      renderEnd: n - 1,
      totalHeight,
      slotTops,
      segments: [{ kind: 'blocks', start: 0, end: n - 1 }],
    }
  }
  const scrollTop = Number.isFinite(params.scrollTop) ? Math.max(0, params.scrollTop) : 0
  const overscan = params.overscanPx != null && Number.isFinite(params.overscanPx) && params.overscanPx >= 0
    ? params.overscanPx
    : 900
  const visTop = Math.max(0, scrollTop - overscan)
  const visBottom = scrollTop + vpH + overscan

  // 二分查找首个 bottom > visTop 的块
  let lo = 0
  let hi = n - 1
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (slotBottoms[mid] <= visTop) lo = mid + 1
    else hi = mid
  }
  const renderStart = Math.max(0, Math.min(n - 1, lo))

  // 二分查找最后 top < visBottom 的块
  lo = renderStart
  hi = n - 1
  while (lo < hi) {
    const mid = (lo + hi + 1) >>> 1
    if (slotTops[mid] < visBottom) lo = mid
    else hi = mid - 1
  }
  const renderEnd = Math.max(renderStart, Math.min(n - 1, lo))

  const rawRanges: Array<{ start: number; end: number }> = [{ start: renderStart, end: renderEnd }]
  if (params.pinnedIndices != null && params.pinnedIndices.size > 0) {
    for (const idx of params.pinnedIndices) {
      if (Number.isInteger(idx) && idx >= 0 && idx < n) {
        rawRanges.push({ start: idx, end: idx })
      }
    }
  }
  rawRanges.sort((a, b) => a.start - b.start)
  const mergedRanges: Array<{ start: number; end: number }> = []
  for (let i = 0; i < rawRanges.length; i += 1) {
    const r = rawRanges[i]
    const last = mergedRanges[mergedRanges.length - 1]
    if (last != null && r.start <= last.end + 1) {
      if (r.end > last.end) last.end = r.end
    } else {
      mergedRanges.push({ start: r.start, end: r.end })
    }
  }

  const segments: ArtPreviewVirtualSegment[] = []
  let cursor = 0
  for (let i = 0; i < mergedRanges.length; i += 1) {
    const r = mergedRanges[i]
    if (r.start > cursor) {
      const spacerH = Math.round(slotTops[r.start] - slotTops[cursor])
      if (spacerH > 0) segments.push({ kind: 'spacer', height: spacerH })
    }
    segments.push({ kind: 'blocks', start: r.start, end: r.end })
    cursor = r.end + 1
  }
  if (cursor < n) {
    const tailH = Math.round(totalHeight - slotTops[cursor])
    if (tailH > 0) segments.push({ kind: 'spacer', height: tailH })
  }

  return { renderStart, renderEnd, totalHeight, slotTops, segments }
}

function isArtRealBrowserViewport(): boolean {
  return typeof window !== 'undefined'
    && typeof document !== 'undefined'
    && typeof HTMLElement !== 'undefined'
    && typeof window.innerHeight === 'number'
    && window.innerHeight > 0
}

function findArtScrollHost(rootEl: HTMLElement | null): HTMLElement | null {
  if (rootEl == null) return null
  if (typeof rootEl.closest === 'function') {
    const preferred = rootEl.closest<HTMLElement>('.sw-panel-b, .sw-edpane-prev, .sw-vrender, .sw-sheet-b')
    if (preferred != null && typeof preferred.clientHeight === 'number' && preferred.clientHeight > 0) {
      return preferred
    }
  }
  let cur: HTMLElement | null = rootEl.parentElement ?? null
  while (cur != null) {
    if (typeof cur.clientHeight === 'number' && cur.clientHeight > 0) {
      if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
        const oy = window.getComputedStyle(cur).overflowY
        if (oy === 'auto' || oy === 'scroll' || oy === 'overlay') return cur
      }
    }
    cur = cur.parentElement ?? null
  }
  return null
}

/** 生成内容预览：表格渲染成真表格、图片走 /content/media，其它按段落保留换行 */
function ArtPreviewImpl(props: {
  text: string
  dir: string
  onPreview?: (src: string) => void
  /** 刷新计数：换图后 +1 强制换 URL（否则 <img> 还是老的） */
  rev?: number
  /** 搜索关键词高亮（纯 React 节点拆分，不改原文、不用 dangerouslySetInnerHTML） */
  highlight?: HighlightSpec | null
  /**
   * 生效的全局格式（2026-12-03，方案 A）：给了就按格式渲染正文/标题/表格（字体、字号、行距、
   * 段前段后、首行缩进、表格边框预设与表头底纹）；**不传 = 保持原有默认阅读样式**（100% 向后兼容）。
   */
  docFormat?: DocFormatRecord | null
  /** 可选：所属章号（用于图注/表注实时算号，缺省按正文标题或 1 起算） */
  chapterNum?: number | string
  /** 可选：当前节点在所属顶层章内之前的图数量偏移（默认 0，使图 X-Y 与合稿预览一致） */
  figureOffset?: number
  /** 可选：当前节点在所属顶层章内之前的表数量偏移（默认 0，使表 X-Y 与合稿预览一致） */
  tableOffset?: number
  /** 可选：图表编号模式（'seq' 全文顺序编号；其余按章编号，与合稿预览一致） */
  captionNumbering?: CaptionNumberingMode
  /** 渲染密度：'sidebar' 用于节点详情窄侧栏，微调字号与行距提升屏幕清晰度 */
  density?: ArtDensity
  /** 可选：覆盖图片 URL 解析（版本管理查看历史版本 vN 时用于指向 /unit/version/media 历史快照） */
  resolveImageSrc?: (rel: string) => string
  /** 可选：显式注入虚拟滚动视口高度（px，主要供行为单测模拟真实视口） */
  virtualViewportHeight?: number
  /** 可选：显式注入虚拟滚动偏移（px，配合 virtualViewportHeight 供行为单测模拟滚动） */
  virtualScrollTop?: number
}): unknown {
  const blocks = useMemo(() => parseArtMarkdown(props.text), [props.text])
  const headingMeta = useMemo(
    () => computeArtHeadingMeta(blocks, {
      chapterNum: props.chapterNum,
      headingNumbering: props.docFormat?.headingNumbering,
    }),
    [blocks, props.chapterNum, props.docFormat?.headingNumbering],
  )
  const capPrefixes = useMemo(
    () => computeBlockCaptionPrefixes(
      blocks.map((b, i) => ({
        id: String(i),
        kind: b.kind === 'h' ? 'heading' : b.kind,
        level: b.kind === 'h' ? b.level : undefined,
        tag: b.kind === 'caption' ? b.tag : undefined,
        text: b.kind === 'h' || b.kind === 'caption' ? b.text : undefined,
      })),
      {
        chapterNum: props.chapterNum,
        figureOffset: props.figureOffset,
        tableOffset: props.tableOffset,
        captionNumbering: props.captionNumbering,
      },
    ),
    [blocks, props.chapterNum, props.figureOffset, props.tableOffset, props.captionNumbering],
  )
  const totalTableRows = useMemo(() => {
    let sum = 0
    for (let i = 0; i < blocks.length; i += 1) {
      const b = blocks[i]
      if (b.kind === 'table') sum += b.rows.length
    }
    return sum
  }, [blocks])
  const hl = props.highlight != null && props.highlight.query !== '' ? props.highlight : null
  const canVirtualize = hl == null && (blocks.length >= 80 || totalTableRows >= 150)

  const rootRef = useRef<HTMLDivElement | null>(null)
  const scrollHostRef = useRef<HTMLElement | null>(null)
  const measuredHeightsRef = useRef<Map<number, number>>(new Map())
  const mountedElsRef = useRef<Map<number, HTMLElement>>(new Map())
  const elIdxMapRef = useRef<WeakMap<Element, number>>(new WeakMap())
  const blockRoRef = useRef<ResizeObserver | null>(null)
  const lastBlocksRef = useRef<readonly ArtMdBlock[]>(blocks)
  const lastWinRef = useRef<ArtPreviewVirtualWindow | null>(null)
  const programmaticScrollLockRef = useRef<boolean>(false)
  if (lastBlocksRef.current !== blocks) {
    lastBlocksRef.current = blocks
    measuredHeightsRef.current.clear()
    lastWinRef.current = null
  }
  const [measureTick, setMeasureTick] = useState(0)
  const [vScroll, setVScroll] = useState<{ relScrollTop: number; viewportHeight: number } | null>(() => {
    if (props.virtualViewportHeight != null && Number.isFinite(props.virtualViewportHeight) && props.virtualViewportHeight > 0) {
      return { relScrollTop: Math.max(0, props.virtualScrollTop ?? 0), viewportHeight: props.virtualViewportHeight }
    }
    if (isArtRealBrowserViewport()) {
      return { relScrollTop: 0, viewportHeight: Math.max(400, Math.round(window.innerHeight)) }
    }
    return null
  })
  const vScrollRef = useRef(vScroll)
  vScrollRef.current = vScroll

  const heights = useMemo<number[]>(() => {
    if (!canVirtualize) return []
    const measured = measuredHeightsRef.current
    const out = new Array<number>(blocks.length)
    for (let i = 0; i < blocks.length; i += 1) {
      const mh = measured.get(i)
      out[i] = mh != null && mh > 0 ? mh : estimateArtBlockHeightPx(blocks[i])
    }
    return out
  }, [canVirtualize, blocks, measureTick])
  const heightsRef = useRef(heights)
  heightsRef.current = heights

  useEffect(() => {
    if (!canVirtualize) {
      scrollHostRef.current = null
      return
    }
    const host = findArtScrollHost(rootRef.current)
    if (host == null) {
      scrollHostRef.current = null
      if (props.virtualViewportHeight != null && Number.isFinite(props.virtualViewportHeight) && props.virtualViewportHeight > 0) {
        const next = { relScrollTop: Math.max(0, props.virtualScrollTop ?? 0), viewportHeight: props.virtualViewportHeight }
        setVScroll((prev) => (prev != null && prev.relScrollTop === next.relScrollTop && prev.viewportHeight === next.viewportHeight ? prev : next))
      } else {
        setVScroll((prev) => (prev == null ? prev : null))
      }
      return
    }
    scrollHostRef.current = host
    const readViewport = (): { relScrollTop: number; viewportHeight: number } => {
      const rootEl = rootRef.current
      const vpH = Math.max(120, Math.round(host.clientHeight || 0))
      if (rootEl != null && typeof rootEl.getBoundingClientRect === 'function' && typeof host.getBoundingClientRect === 'function') {
        const hRect = host.getBoundingClientRect()
        const rRect = rootEl.getBoundingClientRect()
        return { relScrollTop: Math.max(0, Math.round(hRect.top - rRect.top)), viewportHeight: vpH }
      }
      return { relScrollTop: Math.max(0, Math.round(host.scrollTop || 0)), viewportHeight: vpH }
    }
    const syncInitial = readViewport()
    setVScroll((prev) => (
      prev != null && prev.relScrollTop === syncInitial.relScrollTop && prev.viewportHeight === syncInitial.viewportHeight
        ? prev
        : syncInitial
    ))
    let rafId = 0
    const flush = (): void => {
      rafId = 0
      if (programmaticScrollLockRef.current) return
      const next = readViewport()
      const prevScroll = vScrollRef.current
      const prevWin = lastWinRef.current
      const nextWin = computeArtPreviewVirtualWindow({
        heights: heightsRef.current,
        scrollTop: next.relScrollTop,
        viewportHeight: next.viewportHeight,
        overscanPx: 900,
      })
      if (
        prevScroll == null
        || prevWin == null
        || prevWin.renderStart !== nextWin.renderStart
        || prevWin.renderEnd !== nextWin.renderEnd
        || prevWin.segments.length !== nextWin.segments.length
        || Math.abs(next.viewportHeight - prevScroll.viewportHeight) >= 20
      ) {
        setVScroll(next)
      }
    }
    const onScroll = (): void => {
      if (programmaticScrollLockRef.current) return
      if (rafId !== 0) return
      if (typeof requestAnimationFrame === 'function') {
        rafId = requestAnimationFrame(flush)
      } else {
        flush()
      }
    }
    host.addEventListener('scroll', onScroll, { passive: true })
    let ro: ResizeObserver | null = null
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(() => onScroll())
      ro.observe(host)
    }
    return () => {
      if (rafId !== 0 && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId)
      host.removeEventListener('scroll', onScroll)
      ro?.disconnect()
    }
  }, [canVirtualize, blocks, props.virtualViewportHeight, props.virtualScrollTop])

  const effectiveVScroll = scrollHostRef.current == null
    && props.virtualViewportHeight != null
    && Number.isFinite(props.virtualViewportHeight)
    && props.virtualViewportHeight > 0
    ? { relScrollTop: Math.max(0, props.virtualScrollTop ?? 0), viewportHeight: props.virtualViewportHeight }
    : vScroll
  const useVirtual = canVirtualize && effectiveVScroll != null && effectiveVScroll.viewportHeight > 0

  useEffect(() => {
    if (!useVirtual || typeof ResizeObserver === 'undefined') {
      blockRoRef.current?.disconnect()
      blockRoRef.current = null
      return
    }
    let tickRaf = 0
    let lockRaf = 0
    let pendingDeltaAbove = 0
    const ro = new ResizeObserver((entries) => {
      let changed = false
      let deltaAbove = 0
      const curScroll = vScrollRef.current?.relScrollTop ?? 0
      const curTops = lastWinRef.current?.slotTops
      for (let i = 0; i < entries.length; i += 1) {
        const entry = entries[i]
        const idx = elIdxMapRef.current.get(entry.target)
        if (idx == null || idx < 0 || idx >= lastBlocksRef.current.length) continue
        const rawH = entry.borderBoxSize?.[0]?.blockSize ?? entry.contentRect?.height ?? 0
        const nextH = Math.round(rawH)
        if (nextH <= 0) continue
        const prevH = measuredHeightsRef.current.get(idx) ?? estimateArtBlockHeightPx(lastBlocksRef.current[idx])
        if (Math.abs(nextH - prevH) >= 4) {
          measuredHeightsRef.current.set(idx, nextH)
          changed = true
          if (curTops != null && idx < curTops.length && curTops[idx] + prevH <= curScroll) {
            deltaAbove += nextH - prevH
          }
        }
      }
      if (!changed) return
      if (deltaAbove !== 0 && scrollHostRef.current != null) {
        programmaticScrollLockRef.current = true
        scrollHostRef.current.scrollTop = Math.max(0, scrollHostRef.current.scrollTop + deltaAbove)
        if (vScrollRef.current != null) {
          vScrollRef.current = {
            ...vScrollRef.current,
            relScrollTop: Math.max(0, vScrollRef.current.relScrollTop + deltaAbove),
          }
        }
        pendingDeltaAbove += deltaAbove
        if (lockRaf === 0) {
          if (typeof requestAnimationFrame === 'function') {
            lockRaf = requestAnimationFrame(() => {
              lockRaf = 0
              programmaticScrollLockRef.current = false
            })
          } else {
            programmaticScrollLockRef.current = false
          }
        }
      }
      if (tickRaf === 0) {
        const commitMeasure = (): void => {
          tickRaf = 0
          const d = pendingDeltaAbove
          pendingDeltaAbove = 0
          if (d !== 0) {
            setVScroll((prev) => (prev != null ? { ...prev, relScrollTop: Math.max(0, prev.relScrollTop + d) } : prev))
          }
          setMeasureTick((v) => v + 1)
        }
        if (typeof requestAnimationFrame === 'function') {
          tickRaf = requestAnimationFrame(commitMeasure)
        } else {
          commitMeasure()
        }
      }
    })
    blockRoRef.current = ro
    for (const [idx, el] of mountedElsRef.current.entries()) {
      elIdxMapRef.current.set(el, idx)
      ro.observe(el)
    }
    return () => {
      if (tickRaf !== 0 && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(tickRaf)
      if (lockRaf !== 0 && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(lockRaf)
      programmaticScrollLockRef.current = false
      ro.disconnect()
      if (blockRoRef.current === ro) blockRoRef.current = null
    }
  }, [useVirtual])

  const virtualWindow = useMemo<ArtPreviewVirtualWindow | null>(() => {
    if (!useVirtual || effectiveVScroll == null) return null
    return computeArtPreviewVirtualWindow({
      heights,
      scrollTop: effectiveVScroll.relScrollTop,
      viewportHeight: effectiveVScroll.viewportHeight,
      overscanPx: 900,
    })
  }, [useVirtual, heights, effectiveVScroll])
  lastWinRef.current = virtualWindow

  if (blocks.length === 0) return h('span', { className: 'sw-dim' }, '（空内容）')
  const fmt = props.docFormat ?? null
  const density: ArtDensity = props.density ?? 'normal'
  const tblScale = density === 'paper' ? 1 : (fmt != null ? artEffectiveScale(fmt, density) : ART_DOC_SCALE)
  const counter = { n: 0 }

  const bindArtBlockRef = (idx: number) => (el: HTMLElement | null): void => {
    const prev = mountedElsRef.current.get(idx)
    if (prev != null && prev !== el) {
      blockRoRef.current?.unobserve(prev)
    }
    if (el != null) {
      mountedElsRef.current.set(idx, el)
      elIdxMapRef.current.set(el, idx)
      blockRoRef.current?.observe(el)
    } else {
      mountedElsRef.current.delete(idx)
    }
  }

  const renderArtBlock = (b: ArtMdBlock, i: number, refCb?: (el: HTMLElement | null) => void): unknown => {
    const bIdx = String(i)
    const refProp = refCb != null ? { ref: refCb } : {}
    if (b.kind === 'h') {
      const hm = headingMeta.get(i)
      const effLevel = hm?.effLevel ?? Math.max(1, Math.min(9, b.level))
      const hPrefix = hm?.prefix ?? ''
      const hTxt = hPrefix !== '' ? stripLeadingHeadingNumber(b.text) : b.text
      const hStyle: Record<string, string | number> | undefined = (
        fmt != null
        || b.font != null
        || b.size != null
        || b.align != null
        || b.lineSpacing != null
        || b.color != null
      )
        ? {
          ...(fmt != null ? artHeadingStyleFor(fmt, effLevel, density) : {}),
          ...(b.font != null && b.font !== '' ? { fontFamily: cssFontFamily(b.font, fmt?.body.westFont) } : {}),
          ...(b.size != null ? { fontSize: String(b.size) + 'pt' } : {}),
          ...(b.align != null ? { textAlign: b.align } : {}),
          ...(b.lineSpacing != null
            ? { lineHeight: density === 'paper' ? wordAutoLineHeightCss(b.lineSpacing, b.font ?? fmt?.body.font) : String(b.lineSpacing) }
            : {}),
          ...(b.color != null && b.color !== '' ? { color: b.color } : {}),
        }
        : undefined
      return h('div', {
        ...refProp,
        className: 'sw-md-h sw-md-h' + String(Math.min(6, effLevel)),
        key: 'h' + bIdx,
        'data-block-idx': bIdx,
        'data-heading-level': String(effLevel),
        ...(hStyle != null ? { style: hStyle } : {}),
      }, hPrefix !== '' ? h('span', { 'data-be-prefix': 'true' }, hPrefix) : null, artInline(hTxt, hl, counter, 'h' + bIdx))
    }
    if (b.kind === 'caption') {
      const capPrefix = capPrefixes.get(bIdx) ?? ''
      return h('div', {
        ...refProp,
        className: 'sw-md-cap',
        key: 'cap' + bIdx,
        'data-block-idx': bIdx,
        ...(fmt != null ? { style: artCaptionStyle(fmt, b.tag, density) } : {}),
      }, capPrefix, artInline(b.text, hl, counter, 'cap' + bIdx))
    }
    if (b.kind === 'code') return h('pre', { ...refProp, className: 'sw-md-code', key: 'c' + bIdx, 'data-block-idx': bIdx }, highlightChunk(b.text, hl, counter, 'c' + bIdx))
    if (b.kind === 'ai') {
      if (b.text.trim() === '') {
        return h('div', {
          ...refProp,
          key: 'ai' + bIdx,
          className: 'sw-cov-ai-placeholder',
          'data-block-idx': bIdx,
        },
          h('span', { className: 'sw-cov-ai-ph-key' }, '✨ {{AI段落：' + b.aiKey + '}}'),
          h('span', { className: 'sw-cov-ai-ph-hint' }, '未生成（切换编辑态生成）'),
        )
      }
      const aiPStyle: Record<string, string | number> | undefined = (fmt != null || b.font != null || b.size != null || b.align != null || b.firstLineIndent != null || b.lineSpacing != null || b.color != null)
        ? {
          ...(fmt != null ? artParaStyleFor(fmt, density) : {}),
          ...(b.font != null ? { fontFamily: cssFontFamily(b.font, fmt?.body.westFont) } : {}),
          ...(b.size != null ? { fontSize: String(b.size) + 'pt' } : {}),
          ...(b.align != null ? { textAlign: b.align } : {}),
          ...(b.firstLineIndent != null ? { textIndent: b.firstLineIndent > 0 ? String(b.firstLineIndent) + 'em' : '0' } : {}),
          ...(b.lineSpacing != null
            ? { lineHeight: density === 'paper' ? wordAutoLineHeightCss(b.lineSpacing, b.font ?? fmt?.body.font) : String(b.lineSpacing) }
            : {}),
          ...(b.color != null ? { color: b.color } : {}),
        }
        : undefined
      return h('div', {
        ...refProp,
        key: 'ai' + bIdx,
        'data-block-idx': bIdx,
      }, ...b.text.split(/\r?\n\s*\r?\n/).map((seg, si) => h('p', {
        key: 'aip' + String(si),
        className: 'sw-md-p',
        ...(aiPStyle != null ? { style: aiPStyle } : {}),
      }, artInline(seg, hl, counter, 'ai' + bIdx + '-' + String(si)))))
    }
    if (b.kind === 'image') {
      // 只读查看态保持纯粹浏览：单击放大看原图；图片 alt 仅作无障碍属性，正式图注唯一来自独立 〖图〗…〖/图〗
      const src = props.resolveImageSrc != null
        ? props.resolveImageSrc(b.path)
        : contentMediaUrl(props.dir, b.path, props.rev)
      const effAlign = b.align ?? (fmt?.image?.align ?? 'center')
      const imgMargin = effAlign === 'left' ? '0 auto 0 0' : (effAlign === 'right' ? '0 0 0 auto' : '0 auto')
      return h('figure', {
        ...refProp,
        className: 'sw-md-fig',
        key: 'i' + String(i),
        'data-block-idx': String(i),
        style: { textAlign: effAlign },
      },
        h(RotatedImage, {
          key: 'img-' + src,
          className: 'sw-md-img', src, alt: b.alt, loading: 'lazy',
          rotate: b.rotate,
          title: '点一下看原图',
          style: {
            cursor: 'zoom-in',
            margin: imgMargin,
            ...(b.width != null ? { width: String(b.width) + 'cm', maxWidth: '100%' } : {}),
          },
          onLoad: (e?: unknown) => {
            const img = (e as { currentTarget?: HTMLImageElement | null } | undefined)?.currentTarget
            if (img == null) return
            if (img.style != null) img.style.display = ''
            const box = typeof img.closest === 'function' ? (img.closest('figure') ?? img.parentElement) : img.parentElement
            if (box != null) {
              if (typeof box.querySelectorAll === 'function') {
                for (const stale of Array.from(box.querySelectorAll('.sw-md-imgerr'))) stale.remove()
              } else if (typeof box.querySelector === 'function') {
                box.querySelector('.sw-md-imgerr')?.remove()
              }
            }
          },
          onError: (e: { currentTarget: HTMLImageElement }) => {
            const img = e.currentTarget
            img.style.display = 'none'
            const box = img.closest('figure') ?? img.parentElement
            if (box == null || box.querySelector('.sw-md-imgerr') != null) return
            const tip = document.createElement('div')
            if (isWordNativeVectorPath(b.path)) {
              tip.className = 'sw-md-imgerr sw-md-img-vector'
              tip.textContent = wordVectorFallbackText(b.path)
            } else {
              tip.className = 'sw-dim sw-md-imgerr'
              tip.textContent = '图未找到：' + b.path + '（新绘矢量图放 _源/图/xxx.svg，复用原图放 _源/媒体/xxx.png|emf，正文只写相对路径）'
            }
            box.appendChild(tip)
          },
          onClick: props.onPreview == null ? undefined : () => props.onPreview?.(src),
        }),
      )
    }
    if (b.kind === 'table') {
      /**
       * v0.48.2：表格按 `cells` 渲染（`colspan` / `vmerge` 来自 `【合并左】/【合并上】`）。
       * 合并要跨"表头行 → 数据行"，所以整表放一个 tbody（`th` 仍按第一行出，样式不变）；
       * 被横向并掉的格（merged）与纵向 continue 格不渲染 —— 它们由首格的 colSpan / rowSpan 覆盖。
       */
      const cells: TableCellSpec[][] = b.cells ?? b.rows.map((r) => r.map((text) => ({ text })))
      // 2026-12-03（方案 A）：有生效格式或单表显式框线/字号时走统一内核 DocTableView（边框预设/字号/表头底纹/行距同出稿）
      if (fmt != null || b.tableStyle != null || b.fontSize != null) {
        const data: DocTableData = {
          rows: b.rows,
          cells,
          ...(b.colAligns != null ? { colAligns: b.colAligns } : {}),
          ...(b.tableStyle != null ? { tableStyle: b.tableStyle } : {}),
          ...(b.fontSize != null ? { fontSize: b.fontSize } : {}),
          ...(b.colWidths != null ? { colWidths: b.colWidths } : {}),
          ...(b.rowHeights != null ? { rowHeights: b.rowHeights } : {}),
        }
        return h('div', {
          ...refProp,
          className: 'sw-md-tblwrap',
          // 有格式或显式框线时去掉面板默认的外框/圆角：三线表/无边框要一眼看出来，不能被一个灰框包住
          style: { border: 'none', borderRadius: 0, overflow: 'auto', ...(density === 'paper' ? { width: '100%' } : {}) },
          key: 't' + String(i),
          'data-block-idx': String(i),
        },
          DocTableView({
            data,
            table: fmt?.table ?? null,
            scale: density === 'paper' ? 1 : (fmt != null ? tblScale : 1),
            contentWidthCm: Math.max(4, Number((21.0 - (fmt?.page?.margins?.left ?? 3.17) - (fmt?.page?.margins?.right ?? 3.17)).toFixed(2))),
            className: 'sw-md-table',
            keyPrefix: 't' + String(i),
            renderText: (text: string, key: string) => (text.trim() === '' ? '\u00a0' : artInline(text, hl, counter, key)),
          }),
        )
      }
      const rowSpanOf = (r: number, c: number): number => {
        if (cells[r]?.[c]?.vmerge !== 'restart') return 1
        let n = 1
        while (cells[r + n]?.[c]?.vmerge === 'continue') n += 1
        return n
      }
      return h('div', { ...refProp, className: 'sw-md-tblwrap', key: 't' + String(i), 'data-block-idx': String(i) },
        h('table', { className: 'sw-md-table' },
          h('tbody', null, cells.map((row, ri) => h('tr', { key: 'r' + String(ri) },
            row.map((cell, ci) => {
              if (cell.merged === true || cell.vmerge === 'continue') return null
              const span = rowSpanOf(ri, ci)
              const colSpan = Math.max(1, Number(cell.colspan) || 1)
              const tag = ri === 0 ? 'th' : 'td'
              const attrs: Record<string, unknown> = { key: 'c' + String(ci) }
              if (span > 1) attrs.rowSpan = span
              if (colSpan > 1) attrs.colSpan = colSpan
              const cellStyle: Record<string, string | number> = {
                verticalAlign: cell.vAlign === 'top' ? 'top' : cell.vAlign === 'bottom' ? 'bottom' : 'middle',
                ...cellBorderStylesOf(cell.borders),
              }
              const cellAlign = cell.align ?? (ri > 0 ? b.colAligns?.[ci] : undefined)
              if (cellAlign != null) cellStyle.textAlign = cellAlign
              if (cell.font != null && cell.font !== '') cellStyle.fontFamily = cssFontFamily(cell.font)
              if (cell.fontSize != null) cellStyle.fontSize = String(cell.fontSize) + 'pt'
              if (cell.shading === 'none') {
                cellStyle.backgroundColor = 'transparent'
              } else if (cell.shading != null && cell.shading !== '') {
                const bg = /^[0-9a-fA-F]{6}$/.test(cell.shading) ? '#' + cell.shading : cell.shading
                cellStyle.backgroundColor = bg
                const fg = contrastTextColorForBg(bg)
                if (fg != null) cellStyle.color = fg
              }
              attrs.style = cellStyle
              const rawCellText = cell.text ?? ''
              const displayCellText = rawCellText.endsWith('\n') ? rawCellText + '\u00a0' : rawCellText
              return h(tag, attrs, rawCellText === '' ? '\u00a0' : artInline(displayCellText, hl, counter, 't' + String(i) + '-' + String(ri) + '-' + String(ci)))
            }),
          ))),
        ),
      )
    }
    const pStyle: Record<string, string | number> | undefined = (fmt != null || b.font != null || b.size != null || b.align != null || b.firstLineIndent != null || b.lineSpacing != null || b.color != null)
      ? {
        ...(fmt != null ? artParaStyleFor(fmt, density) : {}),
        ...(b.font != null ? { fontFamily: cssFontFamily(b.font, fmt?.body.westFont) } : {}),
        ...(b.size != null ? { fontSize: String(b.size) + 'pt' } : {}),
        ...(b.align != null ? { textAlign: b.align } : {}),
        ...(b.firstLineIndent != null ? { textIndent: b.firstLineIndent > 0 ? String(b.firstLineIndent) + 'em' : '0' } : {}),
        ...(b.lineSpacing != null
          ? { lineHeight: density === 'paper' ? wordAutoLineHeightCss(b.lineSpacing, b.font ?? fmt?.body.font) : String(b.lineSpacing) }
          : {}),
        ...(b.color != null ? { color: b.color } : {}),
      }
      : undefined
    const displayParaText = b.text === ''
      ? '\u00a0'
      : (b.text.trim() === ''
        ? b.text.replace(/ /g, '\u00a0')
        : (b.text.endsWith('\n') ? b.text + '\u00a0' : b.text))
    return h('div', {
      ...refProp,
      className: 'sw-md-p',
      key: 'p' + String(i),
      'data-block-idx': String(i),
      ...(pStyle != null ? { style: pStyle } : {}),
    }, b.text === '' ? '\u00a0' : artInline(displayParaText, hl, counter, 'p' + String(i)))
  }

  let children: unknown[]
  if (virtualWindow != null) {
    children = []
    for (let si = 0; si < virtualWindow.segments.length; si += 1) {
      const seg = virtualWindow.segments[si]
      if (seg.kind === 'spacer') {
        children.push(h('div', {
          key: 'vs-' + String(si),
          className: 'sw-md-vspacer',
          'aria-hidden': 'true',
          style: { height: String(seg.height) + 'px' },
        }))
      } else {
        for (let idx = seg.start; idx <= seg.end; idx += 1) {
          children.push(renderArtBlock(blocks[idx], idx, bindArtBlockRef(idx)))
        }
      }
    }
  } else {
    children = blocks.map((b, i) => renderArtBlock(b, i))
  }

  return h('div', {
    ref: rootRef,
    className: 'sw-md' + (density === 'sidebar' ? ' sw-md-sidebar' : density === 'paper' ? ' sw-md-paper' : ''),
    style: fmt != null ? artBodyStyleFor(fmt, density) : (density === 'paper' ? { color: '#111' } : undefined),
  }, children)
}

export const ArtPreview = typeof memo === 'function' ? memo(ArtPreviewImpl) : ArtPreviewImpl
