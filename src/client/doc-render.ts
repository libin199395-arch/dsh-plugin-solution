/**
 * 全站统一文档渲染内核（方案 A，2026-12-03）：
 *  - 样式换算：`cssFontFamily`（中英文字体栈）、`headingPrefixOf`（1–9 级标题编号，与 Word numbering.xml 同口径）、
 *    `tableBorderStylesOf`（doubleOuter / grid / threeLine / borderless 四种边框预设）、`renderInlineRich`（行内富文本）；
 *  - 渲染原语：`DocTableView`（四预设 + 表头底纹/加粗/对齐 + 单元格合并/单格底纹）、
 *    `DocPagePreview`（A4/A3 真实纸张尺寸与缩放、页眉/目录/多级标题/正文/表注/图片/图注/页脚）；
 *  - 生效格式加载：`loadEffectiveFormat`（GET /assemble/format → GET /formats/item，带项目级缓存）。
 *
 * 唯一真相源：格式管理 A4 预览、合稿全文预览、节点正文预览三处都从这里取，不再各写一套排版换算式。
 * 本文件是纯前端模块（只依赖 react 与客户端 http），不 import 任何 node: 内置模块。
 */
import { createElement as h } from 'react'

import { advanceHeadingCounters, hashesForTargetHeadingLevel, resolveEffectiveHeadingLevel, stripLeadingHeadingNumber } from '../headingnum.js'
export { advanceHeadingCounters, hashesForTargetHeadingLevel, resolveEffectiveHeadingLevel }
import { matchStandalonePageRule } from '../imagepagerule.js'
import {
  colWidthsCmToPcts,
  computeAutoTableColWidthsCm,
  resolvePaperImageCssCapPx,
  resolvePaperSizeCm,
  tableCellPaddingCss,
  wordAutoLineHeightCss,
  type DocPaperSize,
} from '../doc-metrics.js'
import type { DocFormatImage, DocFormatRecord, DocFormatTable } from '../formatlib.js'
import type { HeadingNumberingPreset, PageNumberFormat, TableStylePreset, TextAlign } from '../ooxml.js'
import { contrastTextColorForBg, type CellBorderValue, type TableCellBorders, type TableCellSpec, type TableColAlign } from '../tablemerge.js'
import { clearLayoutMeasureCaches } from './doc-layout-measure.js'
import { API, apiGet } from './http.js'
import { a4PaperClassName } from './unified-doc-shell.js'

/* ================================ 常量 ================================ */

/** 96dpi 下 1cm 对应的屏幕像素（与 Word 版面换算同一口径） */
export const DOC_PX_PER_CM = 37.795
/** 96dpi 下 1pt 对应的屏幕像素（96 / 72） */
export const DOC_PT_TO_PX = 4 / 3
/** 纸页基准宽度（px，100% 缩放时 A4 纵向的显示宽度；宽度变大字号等比放大） */
export const DOC_PAPER_BASE_W_PX = 580
/** 格式变更广播事件名：格式管理保存后通知正文预览重新拉取生效格式 */
export const FORMAT_CHANGED_EVENT = 'sw-format-changed'

/**
 * 唯一真源：依据格式库 `docFormat.image`（与 `ooxml.ts` 1:1 对齐）计算普通正文图片的宽度占比、限高像素与对齐样式。
 */
export function resolveFormatImageStyle(
  imgCfg: DocFormatImage | null | undefined,
  opts?: { landscape?: boolean; paperSize?: DocPaperSize },
): {
  widthPct: number
  maxHeightPx: number
  align: 'left' | 'center' | 'right'
  imgStyle: Record<string, string | number>
} {
  const rawW = imgCfg?.widthPct
  const widthPct = rawW != null && Number.isFinite(rawW) && rawW > 0
    ? Math.max(10, Math.min(100, rawW))
    : 100
  const pageCapPx = resolvePaperImageCssCapPx(opts?.paperSize, opts?.landscape === true ? 'landscape' : 'portrait')
  const rawMaxH = imgCfg?.maxHeight
  const maxHeightPx = rawMaxH != null && Number.isFinite(rawMaxH) && rawMaxH > 0
    ? Math.min(pageCapPx, Math.round(rawMaxH * DOC_PX_PER_CM))
    : pageCapPx
  const align: 'left' | 'center' | 'right' = imgCfg?.align ?? 'center'
  const margin = align === 'left'
    ? '0 auto 0 0'
    : align === 'right'
      ? '0 0 0 auto'
      : '0 auto'
  return {
    widthPct,
    maxHeightPx,
    align,
    imgStyle: {
      width: String(widthPct) + '%',
      maxWidth: '100%',
      height: 'auto',
      maxHeight: String(maxHeightPx) + 'px',
      objectFit: 'contain',
      display: 'block',
      margin,
    },
  }
}

/* ================================ 1. 字体栈 ================================ */

interface CnFontStack {
  re: RegExp
  stack: string[]
  generic: 'serif' | 'sans-serif'
}

/**
 * 常见国标公文与办公中文字体的 CSS 回退栈（与 Word `w:rFonts w:eastAsia` 对应）。
 * 规则：具体变体（GB2312 / 方正 / 华文 / 思源）必须严格排在泛化基类（仿宋 / 楷体 / 宋体 / 黑体）之前，
 * 防止本机已安装对应公文字体时被普通仿宋/楷体/宋体抢先吞没。
 */
const CN_FONT_STACKS: CnFontStack[] = [
  // 仿宋族：具体变体优先于普通仿宋
  { re: /仿宋[_ -]?gb2312|fangsong[_ -]?gb2312/i, stack: ['"仿宋_GB2312"', '"FangSong_GB2312"', '"方正仿宋_GBK"', '"FangSong"', '"仿宋"', '"STFangsong"'], generic: 'serif' },
  { re: /方正仿宋|fzfangsong/i, stack: ['"方正仿宋_GBK"', '"FZFangSong-Z02"', '"方正仿宋简体"', '"仿宋_GB2312"', '"FangSong"', '"仿宋"'], generic: 'serif' },
  { re: /华文仿宋|stfangsong/i, stack: ['"华文仿宋"', '"STFangsong"', '"FangSong"', '"仿宋"'], generic: 'serif' },
  { re: /仿宋|fangsong/i, stack: ['"FangSong"', '"仿宋"', '"仿宋_GB2312"', '"FangSong_GB2312"', '"STFangsong"'], generic: 'serif' },
  // 楷体族：具体变体优先于普通楷体
  { re: /楷体[_ -]?gb2312|kaiti[_ -]?gb2312/i, stack: ['"楷体_GB2312"', '"KaiTi_GB2312"', '"方正楷体_GBK"', '"KaiTi"', '"楷体"', '"STKaiti"'], generic: 'serif' },
  { re: /方正楷体|fzkai/i, stack: ['"方正楷体_GBK"', '"FZKai-Z03"', '"方正楷体简体"', '"楷体_GB2312"', '"KaiTi"', '"楷体"'], generic: 'serif' },
  { re: /华文楷体|stkaiti/i, stack: ['"华文楷体"', '"STKaiti"', '"KaiTi"', '"楷体"'], generic: 'serif' },
  { re: /楷体|kaiti/i, stack: ['"KaiTi"', '"楷体"', '"楷体_GB2312"', '"KaiTi_GB2312"', '"STKaiti"'], generic: 'serif' },
  // 标宋 / 中宋 / 宋体族：具体变体优先于普通宋体
  { re: /方正小标宋[_ -]?gbk|fzxbs[_ -]?gbk|fzxiao ?biaosong-b05(?!s)/i, stack: ['"方正小标宋_GBK"', '"FZXiaoBiaoSong-B05"', '"方正小标宋简体"', '"FZXiaoBiaoSong-B05S"', '"华文中宋"', '"STZhongsong"', '"SimSun"'], generic: 'serif' },
  { re: /方正小标宋|fzxbs|xiaobiaosong/i, stack: ['"方正小标宋简体"', '"FZXiaoBiaoSong-B05S"', '"方正小标宋_GBK"', '"FZXiaoBiaoSong-B05"', '"华文中宋"', '"STZhongsong"', '"SimSun"'], generic: 'serif' },
  { re: /华文中宋|stzhongsong/i, stack: ['"华文中宋"', '"STZhongsong"', '"SimSun"', '"宋体"'], generic: 'serif' },
  { re: /华文宋体|stsong/i, stack: ['"华文宋体"', '"STSong"', '"SimSun"', '"宋体"', '"Songti SC"'], generic: 'serif' },
  { re: /思源宋体|source ?han ?serif|noto serif/i, stack: ['"思源宋体"', '"Source Han Serif SC"', '"Noto Serif SC"', '"SimSun"', '"宋体"'], generic: 'serif' },
  { re: /宋体|simsun|songti/i, stack: ['"SimSun"', '"宋体"', '"Noto Serif SC"', '"Songti SC"'], generic: 'serif' },
  // 黑体族：方正黑体 / 思源黑体优先于普通黑体
  { re: /方正黑体|fzhei/i, stack: ['"方正黑体_GBK"', '"FZHei-B01"', '"方正黑体简体"', '"SimHei"', '"黑体"', '"Microsoft YaHei"'], generic: 'sans-serif' },
  { re: /思源黑体|source ?han ?sans|noto sans/i, stack: ['"Source Han Sans SC"', '"思源黑体"', '"Noto Sans SC"', '"Microsoft YaHei"'], generic: 'sans-serif' },
  { re: /黑体|simhei/i, stack: ['"SimHei"', '"黑体"', '"Microsoft YaHei"'], generic: 'sans-serif' },
  // 现代办公与艺术字体
  { re: /微软雅黑|yahei/i, stack: ['"Microsoft YaHei"', '"微软雅黑"', '"PingFang SC"'], generic: 'sans-serif' },
  { re: /等线|dengxian/i, stack: ['"DengXian"', '"等线"', '"Microsoft YaHei"'], generic: 'sans-serif' },
  { re: /隶书|lisu/i, stack: ['"隶书"', '"LiSu"', '"STLiti"', '"SimSun"'], generic: 'serif' },
  { re: /幼圆|youyuan/i, stack: ['"幼圆"', '"YouYuan"', '"Microsoft YaHei"'], generic: 'sans-serif' },
]

const DEFAULT_CN_STACK: CnFontStack = { re: /$^/, stack: ['"SimSun"', '"宋体"', '"Noto Serif SC"'], generic: 'serif' }

function quoteFontName(name: string): string {
  const n = name.trim().replace(/^["']|["']$/g, '')
  if (n === '') return ''
  return '"' + n.replace(/"/g, '') + '"'
}

function cnStackOf(cnFont?: string): CnFontStack {
  const f = (cnFont ?? '').trim()
  if (f === '') return DEFAULT_CN_STACK
  for (const s of CN_FONT_STACKS) if (s.re.test(f)) return s
  return { re: /$^/, stack: [quoteFontName(f)], generic: 'serif' }
}

/**
 * 统一中英文字体栈拼接：西文字体在前（拉丁字形优先）、中文字体回退链在后、最后补通用族。
 * 缺省（两个都不给）= 宋体 + serif，与 Word 正文默认一致。
 */
export function cssFontFamily(cnFont?: string, westFont?: string): string {
  const rawCn = (cnFont ?? '').trim()
  const matchedCn = rawCn !== '' && CN_FONT_STACKS.some((s) => s.re.test(rawCn))
  const isLatinOnly = rawCn !== '' && !matchedCn && /^[A-Za-z0-9 _-]+$/.test(rawCn)
  const cn = cnStackOf(cnFont)
  const west = quoteFontName(westFont ?? '')
  const parts: string[] = []
  if (isLatinOnly) {
    for (const f of cn.stack) if (f !== '' && !parts.includes(f)) parts.push(f)
    if (west !== '' && !parts.includes(west)) parts.push(west)
  } else {
    if (west !== '') parts.push(west)
    for (const f of cn.stack) if (f !== '' && !parts.includes(f)) parts.push(f)
  }
  return parts.join(',') + ',' + cn.generic
}

/* ================================ 2. 标题编号 ================================ */

const CN_DIGITS = '零一二三四五六七八九'

function chineseCounting(n: number): string {
  const v = Math.floor(n)
  if (!Number.isFinite(v) || v <= 0) return ''
  if (v < 10) return CN_DIGITS[v]
  if (v < 20) return '十' + (v % 10 === 0 ? '' : CN_DIGITS[v % 10])
  if (v < 100) return CN_DIGITS[Math.floor(v / 10)] + '十' + (v % 10 === 0 ? '' : CN_DIGITS[v % 10])
  if (v < 1000) {
    const head = Math.floor(v / 100)
    const rest = v % 100
    return CN_DIGITS[head] + '百' + (rest === 0 ? '' : rest < 10 ? '零' + CN_DIGITS[rest] : chineseCounting(rest))
  }
  if (v < 10000) {
    const head = Math.floor(v / 1000)
    const rest = v % 1000
    return CN_DIGITS[head] + '千' + (rest === 0 ? '' : rest < 100 ? '零' + chineseCounting(rest) : chineseCounting(rest))
  }
  return String(v)
}

function lowerLetter(n: number): string {
  let v = Math.max(1, Math.floor(n))
  let out = ''
  while (v > 0) {
    const r = (v - 1) % 26
    out = String.fromCharCode(97 + r) + out
    v = Math.floor((v - 1) / 26)
  }
  return out
}

const ROMAN_PAIRS: Array<[number, string]> = [
  [1000, 'm'], [900, 'cm'], [500, 'd'], [400, 'cd'], [100, 'c'], [90, 'xc'],
  [50, 'l'], [40, 'xl'], [10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i'],
]

function lowerRoman(n: number): string {
  let v = Math.max(1, Math.floor(n))
  let out = ''
  for (const [num, sym] of ROMAN_PAIRS) {
    while (v >= num) { out += sym; v -= num }
  }
  return out
}

/** 按页码格式（none / lowerRoman / upperRoman / decimal）格式化页码字符串 */
export function formatPageNumByFmt(n: number, fmt: PageNumberFormat | undefined): string {
  if (fmt === 'none' || fmt == null) return ''
  const v = Math.max(1, Math.floor(n))
  if (fmt === 'lowerRoman') return lowerRoman(v)
  if (fmt === 'upperRoman') return lowerRoman(v).toUpperCase()
  if (fmt === 'decimal') return String(v)
  return ''
}

const HEADER_PREVIEW_SAMPLES: Record<string, string> = {
  project: '示例项目',
  'project.name': '示例项目',
  'project.schemeType': '方案',
  'doc.version': 'V1.0',
  'org.author': '示例编制单位',
  'doc.date': '2026年12月',
  date: '2026-12-07',
}

export interface HeaderPreviewFieldHint {
  key: string
  label?: string
  value?: string
}

/** 格式管理预览专用：把页眉模板里的 {{...}} 替换为项目真实值、中文字段占位或可读示例值，避免预览露出裸花括号 */
export function renderHeaderSampleText(
  raw: string,
  formFields?: ReadonlyArray<HeaderPreviewFieldHint>,
): string {
  const s = (raw ?? '').trim()
  if (s === '') return '文档页眉示例'
  const fieldMap = new Map<string, HeaderPreviewFieldHint>()
  if (Array.isArray(formFields)) {
    for (const f of formFields) {
      if (f != null && typeof f.key === 'string' && f.key.trim() !== '') {
        fieldMap.set(f.key.trim(), f)
      }
    }
  }
  const replaced = s.replace(/\{\{\s*([^}|]+?)(?:\|([^}]*))?\s*\}\}/g, (_m, kRaw: string, fb?: string) => {
    const k = kRaw.trim()
    const field = fieldMap.get(k)
    const liveVal = (field?.value ?? '').trim()
    if (liveVal !== '') return liveVal
    if (HEADER_PREVIEW_SAMPLES[k] != null) return HEADER_PREVIEW_SAMPLES[k]
    const lbl = (field?.label ?? '').trim()
    if (lbl !== '') return '【' + lbl + '】'
    const f = (fb ?? '').trim()
    return f !== '' ? f : '示例值'
  })
  return replaced.trim() !== '' ? replaced : '文档页眉示例'
}

const ENCLOSED_CIRCLES = '①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳'

function enclosedCircle(n: number): string {
  const v = Math.floor(n)
  return v >= 1 && v <= ENCLOSED_CIRCLES.length ? ENCLOSED_CIRCLES[v - 1] : '(' + String(v) + ')'
}

/** 取第 level 级（1 起）的计数器值；counters 不够时补 1（与 Word 从 1 开始一致） */
function counterAt(counters: readonly number[] | undefined, level: number): number {
  const v = counters?.[level - 1]
  return Number.isFinite(v) && (v as number) > 0 ? Math.floor(v as number) : 1
}

function decimalsUpTo(level: number, counters?: readonly number[]): string {
  const out: number[] = []
  for (let i = 1; i <= level; i += 1) out.push(counterAt(counters, i))
  return out.join('.')
}

/**
 * 统一 1–9 级标题编号前缀（含 Word `<w:suff w:val="space"/>` 的那一个空格）。
 *
 * 口径与 `src/ooxml.ts` 的 `getNumberingLevels` 逐级对齐：
 *  - `chapter` / `chapterNumeric`：H1 `第N章 `、H2–H9 全数字延续（`1.1`…）；
 *  - `numeric`：H1–H9 全数字（`1`、`1.1`…）；
 *  - `official`：`一、` / `（一）` / `1.` / `（1）` / `1)` / `①` / `a.` / `(a)` / `i.`；
 *  - `chapterMixed`：H1 `第N章`、H2–H4 全数字、H5+ 混排（`（1）` / `1)` / `①` / `a.` / `i.`）；
 *  - `none`：空串。
 *
 * `counters[0]` 是 1 级计数（1 起），缺省按 1。调用方一般直接传 `headingNum.split('.')` 的结果。
 */
export function headingPrefixOf(
  preset: HeadingNumberingPreset,
  level: number,
  counters?: readonly number[],
): string {
  const lv = Math.max(1, Math.min(9, Math.floor(level) || 1))
  if (preset === 'none') return ''
  if (preset === 'numeric') return decimalsUpTo(lv, counters) + ' '
  if (preset === 'official') {
    const n = (i: number): number => counterAt(counters, i)
    switch (lv) {
      case 1: return chineseCounting(n(1)) + '、 '
      case 2: return '（' + chineseCounting(n(2)) + '） '
      case 3: return String(n(3)) + '. '
      case 4: return '（' + String(n(4)) + '） '
      case 5: return String(n(5)) + ') '
      case 6: return enclosedCircle(n(6)) + ' '
      case 7: return lowerLetter(n(7)) + '. '
      case 8: return '(' + lowerLetter(n(8)) + ') '
      default: return lowerRoman(n(9)) + '. '
    }
  }
  if (preset === 'chapterMixed') {
    const n = (i: number): number => counterAt(counters, i)
    if (lv === 1) return '第' + String(n(1)) + '章 '
    if (lv <= 4) return decimalsUpTo(lv, counters) + ' '
    switch (lv) {
      case 5: return '（' + String(n(5)) + '） '
      case 6: return String(n(6)) + ') '
      case 7: return enclosedCircle(n(7)) + ' '
      case 8: return lowerLetter(n(8)) + '. '
      default: return lowerRoman(n(9)) + '. '
    }
  }
  // chapter / chapterNumeric（默认）：第N章 → 1–9 级全数字延续
  if (lv === 1) return '第' + String(counterAt(counters, 1)) + '章 '
  return decimalsUpTo(lv, counters) + ' '
}

/* ================================ 3. 表格边框 ================================ */

/** 表格三块边框样式：`table` 挂 <table>，`th` / `td` 挂单元格（内双外单/全网格/三线/无边框） */
export interface DocTableBorderStyles {
  table: Record<string, string | number>
  th: Record<string, string | number>
  td: Record<string, string | number>
}

/**
 * 统一 4 种表格边框预设（与 `src/ooxml.ts` 的 `buildTableStylesXml` 同口径）：
 *  - `doubleOuter` 外双内单：表格外框 double，单元格 1px solid；
 *  - `grid` 全网格：表格与所有单元格 1px solid；
 *  - `threeLine` 三线表：表格上下粗线，表头下方一条线，表体无线；
 *  - `borderless` 无边框：全无。
 *
 * `scale` 只影响预览线宽（纸张缩放时等比变细/变粗，最小 1px，避免缩小时消失）。
 */
export function tableBorderStylesOf(style: TableStylePreset, scale = 1): DocTableBorderStyles {
  const k = Number.isFinite(scale) && scale > 0 ? scale : 1
  const outerDouble = Math.max(2, Math.round(3 * k * 10) / 10)
  const one = Math.max(1, Math.round(k * 10) / 10)
  const three = Math.max(1.5, Math.round(1.5 * k * 10) / 10)
  const solid = 'solid #000'
  if (style === 'doubleOuter') {
    return {
      table: { border: outerDouble + 'px double #000' },
      th: { border: one + 'px ' + solid },
      td: { border: one + 'px ' + solid },
    }
  }
  if (style === 'grid') {
    return {
      table: { border: 'none' },
      th: { border: one + 'px ' + solid },
      td: { border: one + 'px ' + solid },
    }
  }
  if (style === 'threeLine') {
    return {
      table: { borderTop: three + 'px ' + solid, borderBottom: three + 'px ' + solid, borderLeft: 'none', borderRight: 'none' },
      th: { border: 'none', borderBottom: one + 'px ' + solid },
      td: { border: 'none' },
    }
  }
  // borderless
  return { table: { border: 'none' }, th: { border: 'none' }, td: { border: 'none' } }
}

/** 单格框线覆盖 CSS（叠加在整表框线预设之上，保证编辑态/预览态与 Word 出稿一致） */
export function cellBorderStylesOf(
  borders: TableCellBorders | undefined,
  scale = 1,
): Record<string, string> {
  if (borders == null) return {}
  const k = Number.isFinite(scale) && scale > 0 ? scale : 1
  const one = Math.max(1, Math.round(k * 10) / 10)
  const dbl = Math.max(2, Math.round(3 * k * 10) / 10)
  const toCss = (v: CellBorderValue): string => (
    v === 'none'
      ? 'none'
      : v === 'double'
        ? dbl + 'px double #000'
        : one + 'px solid #000'
  )
  const out: Record<string, string> = {}
  if (borders.top != null) out.borderTop = toCss(borders.top)
  if (borders.right != null) out.borderRight = toCss(borders.right)
  if (borders.bottom != null) out.borderBottom = toCss(borders.bottom)
  if (borders.left != null) out.borderLeft = toCss(borders.left)
  return out
}

/* ================================ 4. 行内富文本 ================================ */

export interface InlineRichRun {
  text: string
  bold?: boolean
  italic?: boolean
  underline?: boolean
  strike?: boolean
  color?: string
  code?: boolean
}

interface InlineState {
  bold: boolean
  italic: boolean
  underline: boolean
  strike: boolean
  color?: string
  code?: boolean
}

/** 归一行内颜色值（支持 #RGB / #RRGGBB / RRGGBB / rgb(r,g,b) → #RRGGBB） */
export function normalizeInlineColor(raw: string | undefined): string | null {
  if (raw == null) return null
  const s = raw.trim()
  if (s === '') return null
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

function findClosingColorMark(src: string, from: number): number {
  let depth = 1
  let i = from
  while (i < src.length) {
    const rest = src.slice(i)
    if (/^[〖【]色[:：]\s*[^〗】]+[〗】]/.test(rest)) {
      const m = /^[〖【]色[:：]\s*[^〗】]+[〗】]/.exec(rest)!
      depth += 1
      i += m[0].length
      continue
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

function findClosingSpan(src: string, from: number): number {
  let depth = 1
  let i = from
  while (i < src.length) {
    const rest = src.slice(i)
    if (/^<span\b[^>]*>/i.test(rest)) {
      const m = /^<span\b[^>]*>/i.exec(rest)!
      depth += 1
      i += m[0].length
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

/** 方括号别名归一（与 docgen.normalizeMarkBrackets 同口径）：`【粗】` → `〖粗〗`，再统一成 `**` */
export function normalizeInlineRichText(text: string): string {
  return String(text ?? '')
    .replace(/【粗】/g, '〖粗〗')
    .replace(/【\/粗】|【／粗】/g, '〖/粗〗')
    .replace(/〖粗〗/g, '**')
    .replace(/〖\/粗〗/g, '**')
}

function findClosingToken(src: string, from: number, token: string): number {
  let i = from
  while (i < src.length) {
    if (src[i] === '\\' && i + 1 < src.length) { i += 2; continue }
    if (src[i] === '`' && src[i + 1] !== '`') {
      const lineEnd = src.indexOf('\n', i + 1)
      const searchEnd = lineEnd === -1 ? src.length : lineEnd
      const closeTick = src.indexOf('`', i + 1)
      if (closeTick > i + 1 && closeTick < searchEnd && !src.slice(i + 1, closeTick).includes('\r')) {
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

function findClosingU(src: string, from: number): number {
  let depth = 1
  let i = from
  while (i < src.length) {
    const rest = src.slice(i)
    if (/^<u>/i.test(rest)) { depth += 1; i += 3; continue }
    if (/^<\/u>/i.test(rest)) {
      depth -= 1
      if (depth === 0) return i
      i += 4
      continue
    }
    i += 1
  }
  return -1
}

function findClosingStrikeTag(src: string, from: number, tag: 's' | 'del'): number {
  const openRe = tag === 's' ? /^<s>/i : /^<del>/i
  const closeRe = tag === 's' ? /^<\/s>/i : /^<\/del>/i
  const openLen = tag === 's' ? 3 : 5
  const closeLen = tag === 's' ? 4 : 6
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

function parseInlineRec(src: string, st: InlineState, out: InlineRichRun[]): void {
  let buf = ''
  const flush = (): void => {
    if (buf === '') return
    const prev = out[out.length - 1]
    if (
      prev != null &&
      Boolean(prev.bold) === st.bold &&
      Boolean(prev.italic) === st.italic &&
      Boolean(prev.underline) === st.underline &&
      Boolean(prev.strike) === st.strike &&
      Boolean(prev.code) === Boolean(st.code) &&
      (prev.color ?? '') === (st.color ?? '')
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
        ...(st.code === true ? { code: true } : {}),
      })
    }
    buf = ''
  }

  let i = 0
  while (i < src.length) {
    // Prompt 242：优先识别同行单反引号行内代码 `...`（不跨行，内容字面保留不递归解析 */__/~~；未闭合按普通字符输出）
    if (src[i] === '`' && src[i + 1] !== '`') {
      const lineEnd = src.indexOf('\n', i + 1)
      const searchEnd = lineEnd === -1 ? src.length : lineEnd
      const close = src.indexOf('`', i + 1)
      if (close > i + 1 && close < searchEnd) {
        const codeText = src.slice(i + 1, close)
        if (!codeText.includes('\r')) {
          flush()
          out.push({
            text: codeText,
            ...(st.bold ? { bold: true } : {}),
            ...(st.italic ? { italic: true } : {}),
            ...(st.underline ? { underline: true } : {}),
            ...(st.strike ? { strike: true } : {}),
            ...(st.color != null && st.color !== '' ? { color: st.color } : {}),
            code: true,
          })
          i = close + 1
          continue
        }
      }
    }
    // 反斜杠转义（\* \_ \~ \\ \ < >）
    if (src[i] === '\\' && i + 1 < src.length && '*_~\\<>'.includes(src[i + 1])) {
      buf += src[i + 1]
      i += 2
      continue
    }
    // 〖色:#RRGGBB〗…〖/色〗 或 【色:#RRGGBB】…【/色】
    if (src[i] === '〖' || src[i] === '【') {
      const cm = /^[〖【]色[:：]\s*([^〗】]+)[〗】]/.exec(src.slice(i))
      if (cm != null) {
        const hex = normalizeInlineColor(cm[1])
        const close = findClosingColorMark(src, i + cm[0].length)
        if (hex != null && close >= i + cm[0].length) {
          flush()
          parseInlineRec(src.slice(i + cm[0].length, close), { ...st, color: hex }, out)
          i = close + 4
          continue
        }
      }
    }
    // <span style="color:...">…</span>
    if (src[i] === '<' && /^<span\b/i.test(src.slice(i, i + 6))) {
      const sm = /^<span\b([^>]*)>/i.exec(src.slice(i))
      if (sm != null) {
        const styleAttr = /\bstyle\s*=\s*["']([^"']*)["']/i.exec(sm[1])?.[1] ?? ''
        const colorVal = /(?:^|;)\s*color\s*:\s*([^;]+)/i.exec(styleAttr)?.[1]
        const hex = normalizeInlineColor(colorVal)
        const close = findClosingSpan(src, i + sm[0].length)
        if (hex != null && close >= i + sm[0].length) {
          flush()
          parseInlineRec(src.slice(i + sm[0].length, close), { ...st, color: hex }, out)
          i = close + 7
          continue
        }
      }
    }
    // <u>…</u>（允许嵌套）
    if (src[i] === '<' && /^<u>/i.test(src.slice(i, i + 3))) {
      const close = findClosingU(src, i + 3)
      if (close > i + 3) {
        flush()
        parseInlineRec(src.slice(i + 3, close), { ...st, underline: true }, out)
        i = close + 4
        continue
      }
    }
    // <s>…</s> / <del>…</del>（允许嵌套）
    if (src[i] === '<' && /^<s>/i.test(src.slice(i, i + 3))) {
      const close = findClosingStrikeTag(src, i + 3, 's')
      if (close > i + 3) {
        flush()
        parseInlineRec(src.slice(i + 3, close), { ...st, strike: true }, out)
        i = close + 4
        continue
      }
    }
    if (src[i] === '<' && /^<del>/i.test(src.slice(i, i + 5))) {
      const close = findClosingStrikeTag(src, i + 5, 'del')
      if (close > i + 5) {
        flush()
        parseInlineRec(src.slice(i + 5, close), { ...st, strike: true }, out)
        i = close + 6
        continue
      }
    }
    // **加粗**
    if (src.startsWith('**', i)) {
      const close = findClosingToken(src, i + 2, '**')
      if (close > i + 2) {
        flush()
        parseInlineRec(src.slice(i + 2, close), { ...st, bold: true }, out)
        i = close + 2
        continue
      }
    }
    // __下划线__
    if (src.startsWith('__', i)) {
      const close = findClosingToken(src, i + 2, '__')
      if (close > i + 2) {
        flush()
        parseInlineRec(src.slice(i + 2, close), { ...st, underline: true }, out)
        i = close + 2
        continue
      }
    }
    // ~~横杆~~
    if (src.startsWith('~~', i)) {
      const close = findClosingToken(src, i + 2, '~~')
      if (close > i + 2) {
        flush()
        parseInlineRec(src.slice(i + 2, close), { ...st, strike: true }, out)
        i = close + 2
        continue
      }
    }
    // *倾斜*
    if (src[i] === '*' && src[i + 1] !== '*') {
      const close = findClosingToken(src, i + 1, '*')
      if (close > i + 1) {
        flush()
        parseInlineRec(src.slice(i + 1, close), { ...st, italic: true }, out)
        i = close + 1
        continue
      }
    }
    buf += src[i]
    i += 1
  }
  flush()
}

/**
 * 统一行内富文本解析（与 `src/ooxml.ts` 的 `parseInlineRichText` 同一口径）：
 * 支持任意嵌套 `**加粗**`、`*倾斜*`、`<u>下划线</u>` / `__下划线__`、`~~横杆~~`，
 * 并先归一 `【粗】/〖粗〗` 别名。渲染端与 Word 出稿共用这一份规则。
 */
export function parseInlineRichRuns(text: string): InlineRichRun[] {
  const out: InlineRichRun[] = []
  parseInlineRec(normalizeInlineRichText(text), { bold: false, italic: false, underline: false, strike: false }, out)
  return out
}

export interface InlineRichHighlight {
  query?: string
  caseSensitive?: boolean
  /** 当前焦点命中序号（0-based） */
  activeIndex?: number
}

function highlightLeaves(
  text: string,
  hl: InlineRichHighlight | null | undefined,
  counter: { n: number } | undefined,
  keyPrefix: string,
): unknown {
  const query = hl?.query ?? ''
  if (hl == null || query === '' || text === '') return text
  const ctr = counter ?? { n: 0 }
  const caseSensitive = hl.caseSensitive === true
  const needle = caseSensitive ? query : query.toLowerCase()
  const hay = caseSensitive ? text : text.toLowerCase()
  if (needle === '' || !hay.includes(needle)) return text
  const parts: unknown[] = []
  let pos = 0
  while (pos <= hay.length - needle.length) {
    const idx = hay.indexOf(needle, pos)
    if (idx === -1) break
    if (idx > pos) parts.push(text.slice(pos, idx))
    const occ = ctr.n
    ctr.n += 1
    parts.push(h('mark', {
      key: keyPrefix + '-h' + String(occ),
      className: occ === (hl.activeIndex ?? -1) ? 'sw-hit cur' : 'sw-hit',
      'data-hit-idx': String(occ),
    }, text.slice(idx, idx + needle.length)))
    pos = idx + needle.length
  }
  if (pos < text.length) parts.push(text.slice(pos))
  return parts.length === 1 ? parts[0] : parts
}

function wrapInlineRun(
  node: unknown,
  run: InlineRichRun,
  key: string,
): unknown {
  let out = node
  if (run.code === true) out = h('code', { key: key + '-cd' }, out)
  if (run.strike === true) out = h('s', { key }, out)
  if (run.underline === true) out = h('u', { key }, out)
  if (run.italic === true) out = h('em', { key }, out)
  if (run.bold === true) out = h('strong', { key }, out)
  if (run.color != null && run.color !== '') out = h('span', { key: key + '-c', style: { color: run.color } }, out)
  return out
}

function renderRuns(
  runs: InlineRichRun[],
  decorate: (text: string) => unknown,
): unknown {
  const parts: unknown[] = []
  for (let i = 0; i < runs.length; i += 1) {
    const run = runs[i]
    if (run.text === '') continue
    const key = 'ir' + String(i)
    const leaf = decorate(run.text)
    const styled = wrapInlineRun(leaf, run, key)
    parts.push(styled)
  }
  if (parts.length === 0) return ''
  return parts.length === 1 ? parts[0] : parts
}

/** 统一行内富文本渲染：`**加粗**` / `*倾斜*` / `<u>下划线</u>` / `~~横杆~~`（含 `【粗】` 别名） */
export function renderInlineRich(text: string): unknown {
  return renderRuns(parseInlineRichRuns(text), (t) => t)
}

/**
 * 行内富文本渲染 + 检索高亮（节点正文预览保留既有 `HighlightSpec` 能力）：
 * 文本叶子先按关键词拆成 `.sw-hit` 标记，再套加粗/倾斜/下划线/横杆，**不使用 dangerouslySetInnerHTML**。
 * `counter` 在同一个预览内复用，保证 `data-hit-idx` 连续、`activeIndex` 能定位到焦点命中。
 */
export function renderInlineRichHighlighted(
  text: string,
  hl?: InlineRichHighlight | null,
  counter?: { n: number },
  keyPrefix = 'ir',
): unknown {
  const ctr = counter ?? { n: 0 }
  let leafIndex = 0
  return renderRuns(parseInlineRichRuns(text), (t) => {
    leafIndex += 1
    return highlightLeaves(t, hl, ctr, keyPrefix + '-t' + String(leafIndex))
  })
}

/* ================================ 5. DocTableView ================================ */

/** 表格一格（在 TableCellSpec 基础上补单格底纹 / 对齐 / 加粗，供样章与格式预览用） */
export interface DocTableCellView extends TableCellSpec {
  /** 显式跨行数（缺省时按 vmerge 链自动推算） */
  rowspan?: number
  shading?: string
  align?: 'left' | 'center' | 'right'
  font?: string
  fontSize?: number
  bold?: boolean
}

export interface DocTableData {
  rows: string[][]
  cells?: DocTableCellView[][]
  colAligns?: TableColAlign[]
  /** 列宽（CSS 宽度，如 `'20%'`）；给了就固定布局，与合稿列宽估算同形 */
  colWidthPcts?: string[]
  /** 显式列宽（cm），未给 colWidthPcts 时自动折算百分比 */
  colWidths?: number[]
  /** 显式最小行高（pt，null/<=0 表示自动） */
  rowHeights?: Array<number | null | undefined>
  /** 单表框线样式覆盖（优先于格式库默认值） */
  tableStyle?: TableStylePreset
  /** 单表字号覆盖（pt，优先于格式库默认值） */
  fontSize?: number
}

/** 表格样式源：直接吃 `DocFormatRecord['table']`（字段全可选，便于样章/复用） */
export type DocTableStyle = Partial<DocFormatTable> & { style: TableStylePreset }

export interface DocTableViewProps {
  data: DocTableData
  /** 表格样式；缺省 = 中性（面板默认阅读样式），传 format.table 即按出稿格式渲染 */
  table?: DocTableStyle | null
  /** 缩放系数（纸张预览传纸张 scale；正文面板传 1 或面板缩放） */
  scale?: number
  className?: string
  keyPrefix?: string
  /** 单元格文字渲染（默认 renderInlineRich；正文预览传带检索高亮的版本） */
  renderText?: (text: string, key: string) => unknown
  /** 追加到 <table> 的内联样式（如 `tableLayout:'fixed'`） */
  tableStyle?: Record<string, string | number>
  /** 可选版心宽度参考（cm，默认按 A4 3.17cm 边距算得 14.66cm） */
  contentWidthCm?: number
}

function textAlignCss(align: TextAlign | undefined): 'left' | 'center' | 'right' | 'justify' | undefined {
  if (align == null) return undefined
  return align === 'both' ? 'justify' : align
}

/**
 * 统一表格渲染：4 种边框预设、表头底纹/加粗/对齐、表体默认对齐、表内字体/字号/行距、
 * 单元格 `colspan` / 纵向合并（`vmerge`）/ 单格 `shading` / 格内行内富文本。
 *
 * 与合稿预览的 `renderSimTable`、格式管理 A4 预览、Word 出稿同一套边框与对齐口径。
 */
export function DocTableView(props: DocTableViewProps): unknown {
  const cfg = props.table ?? null
  const scale = Number.isFinite(props.scale) && (props.scale as number) > 0 ? (props.scale as number) : 1
  const kp = props.keyPrefix ?? 'dt'
  const data = props.data
  const grid: DocTableCellView[][] = data.cells ?? data.rows.map((r) => r.map((text) => ({ text })))
  if (grid.length === 0) return null

  const preset: TableStylePreset = data.tableStyle ?? cfg?.style ?? 'grid'
  const borders = tableBorderStylesOf(preset, scale)

  const headerBg = cfg == null
    ? '#f5f6f8'
    : (cfg.headerBg != null && cfg.headerBg.trim() !== ''
      ? cfg.headerBg.trim()
      : (preset === 'doubleOuter' || preset === 'grid' ? '#F2F2F2' : ''))
  const fontFamily = cfg != null ? cssFontFamily(cfg.font, cfg.westFont) : undefined
  const effFontPt = data.fontSize != null && Number.isFinite(data.fontSize) && data.fontSize > 0
    ? data.fontSize
    : (cfg != null ? (cfg.size ?? 10.5) : undefined)
  const fontSize = effFontPt != null ? pxPt(effFontPt, scale) : undefined
  const lineHeight = cfg != null
    ? wordAutoLineHeightCss(cfg.lineSpacing ?? 1.15, {
      font: cfg.font,
      linePt: cfg.linePt,
      lineRule: cfg.lineRule,
    })
    : undefined
  const cellPad = tableCellPaddingCss(preset === 'borderless', scale)
  const bodyAlign = textAlignCss(cfg?.align)
  const headerAlign = textAlignCss(cfg?.headerAlign) ?? 'center'
  const headerBold = cfg == null ? true : cfg.headerBold !== false
  const explicitPcts = data.colWidthPcts != null && data.colWidthPcts.length > 0 ? data.colWidthPcts : null
  const derivedPcts = explicitPcts == null && data.colWidths != null && data.colWidths.length > 0
    ? (() => {
      const sum = data.colWidths!.reduce((a, b) => a + Math.max(0.5, b), 0)
      return sum > 0 ? data.colWidths!.map((w) => ((Math.max(0.5, w) / sum) * 100).toFixed(2) + '%') : null
    })()
    : null
  const colCount = grid.reduce((m, r) => Math.max(m, r.length), 0)
  const refContentWidthCm = props.contentWidthCm != null && Number.isFinite(props.contentWidthCm) && props.contentWidthCm > 0
    ? props.contentWidthCm
    : 14.66
  const autoPcts = explicitPcts == null && derivedPcts == null && colCount > 1
    ? colWidthsCmToPcts(computeAutoTableColWidthsCm(data.rows, refContentWidthCm, {
      cells: data.cells,
      colCount,
      fontSizePt: effFontPt,
      compact: preset === 'borderless',
    }))
    : null
  const colWidthPcts = explicitPcts ?? derivedPcts ?? autoPcts
  const rowSpanOf = (r: number, c: number): number => {
    if (grid[r]?.[c]?.vmerge !== 'restart') return 1
    let n = 1
    while (grid[r + n]?.[c]?.vmerge === 'continue') n += 1
    return n
  }
  const renderText = props.renderText ?? ((t: string, key: string) => renderInlineRich(t))

  return h('table', {
    className: props.className,
    style: {
      width: '100%',
      borderCollapse: 'collapse',
      ...(fontFamily != null ? { fontFamily } : {}),
      ...(fontSize != null ? { fontSize } : {}),
      ...(lineHeight != null ? { lineHeight } : {}),
      ...(colWidthPcts != null ? { tableLayout: 'fixed' } : {}),
      ...borders.table,
      ...(props.tableStyle ?? {}),
    },
  },
    colWidthPcts != null
      ? h('colgroup', null, ...colWidthPcts.map((pct, ci) => h('col', { key: kp + '-col' + String(ci), style: { width: pct } })))
      : null,
    h('tbody', null, ...grid.map((row, ri) => {
      const rowH = data.rowHeights?.[ri]
      const trStyle = rowH != null && Number.isFinite(rowH) && rowH > 0 ? { height: pxPt(rowH, scale) } : undefined
      return h('tr', { key: kp + '-r' + String(ri), ...(trStyle != null ? { style: trStyle } : {}) },
      ...row.map((cell, ci) => {
        if (cell.merged === true || cell.vmerge === 'continue') return null
        const isHeader = ri === 0
        const useTh = isHeader && preset !== 'borderless'
        const colWidthAlign = textAlignCss(data.colAligns?.[ci] ?? undefined)
        const align = cell.align != null
          ? textAlignCss(cell.align)
          : (isHeader ? headerAlign : (colWidthAlign ?? bodyAlign ?? 'left'))
        const isNoFill = cell.shading === 'none'
        const shading = isNoFill ? '' : (cell.shading ?? (isHeader ? headerBg : ''))
        const cellBg = isNoFill
          ? 'transparent'
          : (shading !== '' && shading !== 'transparent'
            ? (/^[0-9a-fA-F]{6}$/.test(shading) ? '#' + shading : shading)
            : undefined)
        const cellFg = !isNoFill && cellBg != null ? contrastTextColorForBg(cellBg) : undefined
        const isDefaultHeaderBg = isHeader && !isNoFill && (cell.shading == null || cell.shading.trim() === '') && cellBg != null
        const cellFontFamily = cell.font != null && cell.font.trim() !== ''
          ? cssFontFamily(cell.font, cfg?.westFont)
          : undefined
        const cellFontSize = cell.fontSize != null && Number.isFinite(cell.fontSize) && cell.fontSize >= 6 && cell.fontSize <= 72
          ? pxPt(cell.fontSize, scale)
          : undefined
        const attrs: Record<string, unknown> = {
          key: kp + '-c' + String(ri) + '-' + String(ci),
          ...(isDefaultHeaderBg ? { 'data-doc-default-hdr': '1' } : {}),
          style: {
            padding: cellPad,
            verticalAlign: cell.vAlign === 'top' ? 'top' : cell.vAlign === 'bottom' ? 'bottom' : 'middle',
            whiteSpace: 'pre-wrap',
            ...(isHeader ? borders.th : borders.td),
            ...cellBorderStylesOf(cell.borders, scale),
            ...(isHeader ? { fontWeight: headerBold ? 700 : 400 } : {}),
            ...(align != null ? { textAlign: align } : {}),
            ...(cellFontFamily != null ? { fontFamily: cellFontFamily } : {}),
            ...(cellFontSize != null ? { fontSize: cellFontSize } : {}),
            ...(cell.bold === true ? { fontWeight: 700 } : {}),
            ...(cellBg != null ? { backgroundColor: cellBg } : {}),
            ...(cellFg != null ? { color: cellFg } : {}),
          },
        }
        const explicitRowSpan = Math.max(0, Number(cell.rowspan) || 0)
        const span = explicitRowSpan > 1 ? explicitRowSpan : rowSpanOf(ri, ci)
        if (span > 1) attrs.rowSpan = span
        const colSpan = Math.max(1, Number(cell.colspan) || 1)
        if (colSpan > 1) attrs.colSpan = colSpan
        const tag = useTh ? 'th' : 'td'
        const rawText = cell.text ?? ''
        const displayText = rawText === ''
          ? '\u00a0'
          : renderText(rawText.endsWith('\n') ? rawText + '\u00a0' : rawText, kp + '-' + String(ri) + '-' + String(ci))
        return h(tag, attrs, displayText)
      }),
    )
    })),
  )
}

function pxPt(pt: number, scale: number): string {
  return (pt * DOC_PT_TO_PX * scale).toFixed(2) + 'px'
}

/* ================================ 6. DocPagePreview ================================ */

/** 样章块（格式管理右侧 A4 预览用） */
export type DocSampleBlock =
  | { kind: 'heading'; level: number; text: string }
  | { kind: 'para'; text: string }
  | { kind: 'table'; caption?: string; rows: string[][]; cells?: DocTableCellView[][]; colAligns?: TableColAlign[] }
  | { kind: 'image'; caption?: string; hint?: string }

/** 内置样章（2 章）：覆盖多级标题、章前分页、正文行内富文本、表注+表格、图片+图注，用于目录/图目录/表目录与多页分页演示 */
export const DOC_PAGE_SAMPLE: DocSampleBlock[] = [
  { kind: 'heading', level: 1, text: '项目概述' },
  {
    kind: 'para',
    text: '本样章按真实纸张比例与字号缩放渲染，实时反映**页边距**、*正文字体*、<u>行距</u>与~~表格边框~~预设。',
  },
  { kind: 'heading', level: 2, text: '建设内容清单' },
  {
    kind: 'table',
    caption: '表 1-1 核心建设内容一览表',
    rows: [
      ['序号', '模块名称', '建设目标', '责任单位'],
      ['1', '统一数据底座', '实现跨部门数据实时汇聚与治理', '信息中心'],
      ['2', '智能分析平台', '提供多维指标分析与可视化看板', '大数据局'],
      ['3', '安全保障体系', '满足等保三级与数据分类分级要求', '安全运维部'],
    ],
  },
  { kind: 'heading', level: 3, text: '核心模块说明' },
  { kind: 'para', text: '正文段落演示首行缩进与段前段后间距，开启一级标题章前分页时下一章将自动另起新页。' },
  { kind: 'heading', level: 1, text: '系统架构设计' },
  { kind: 'heading', level: 2, text: '总体技术架构' },
  { kind: 'para', text: '系统采用分层解耦架构，兼顾高可用扩展与数据安全合规，支持多端协同与平滑演进。' },
  { kind: 'image', caption: '图 2-1 系统总体架构示意', hint: '示意图占位' },
]

export interface FormatPreviewTocRow {
  level: number
  text: string
  page: string
}

export interface FormatPreviewBodyBlockItem {
  block: DocSampleBlock
  blockIndex: number
  headingPrefix?: string
  headingText?: string
}

export interface FormatPreviewPage {
  role: string
  kind: 'toc' | 'lof' | 'lot' | 'body'
  badge: string
  size: 'A4' | 'A3'
  orientation: 'portrait' | 'landscape'
  showHeader: boolean
  pageNumText: string
  showFooter: boolean
  tocTitle?: string
  tocRows?: FormatPreviewTocRow[]
  blocks?: FormatPreviewBodyBlockItem[]
  hasTable?: boolean
  hasMedia?: boolean
  matchedRulePattern?: string
}

/**
 * 纯函数：按与 `src/ooxml.ts` 一致的 Word 出稿分节/分页口径，把格式配置与样章拆分为真实多页纸张模型：
 *  - 目录节：主目录页 +（可选）独立图目录页 +（可选）独立表目录页，目录页码自然递增，页眉遵守 `header.showOnToc`；
 *  - 正文节：按各级标题 `pageBreakBefore` 与 `image.pageRules` 独立大图规则真实分页/切纸，页码按 `pageNumberStart` 从 1 起算或续编。
 */
/**
 * 按标题层级安全查找格式定义：
 *  1. 优先精确命中 `x.level === lv`；
 *  2. 未命中时取不超过目标层级的最深一级（避免 7–9 级深层标题误回退到 1 级大标题）；
 *  3. 若仍无更浅层级，回退到数组最后一项。
 */
export function findHeadingStyleSpec<T extends { level: number }>(
  headings: readonly T[] | null | undefined,
  level: number,
): T | undefined {
  if (headings == null || headings.length === 0) return undefined
  const lv = Math.max(1, Math.min(9, Math.floor(level) || 1))
  const exact = headings.find((x) => x.level === lv)
  if (exact != null) return exact
  let deepest: T | undefined
  for (const cand of headings) {
    if (cand.level <= lv && (deepest == null || cand.level > deepest.level)) {
      deepest = cand
    }
  }
  return deepest ?? headings[headings.length - 1]
}

export function buildFormatPreviewPages(
  format: DocFormatRecord,
  sample: readonly DocSampleBlock[] = DOC_PAGE_SAMPLE,
): FormatPreviewPage[] {
  const tocEnabled = format.toc.enabled !== false
  const hasLof = tocEnabled && format.toc.listOfFigures === true
  const hasLot = tocEnabled && format.toc.listOfTables === true
  const tocPageCount = (tocEnabled ? 1 : 0) + (hasLof ? 1 : 0) + (hasLot ? 1 : 0)
  const bodyStartNum = format.page.pageNumberStart === 1 ? 1 : tocPageCount + 1
  const maxTocLevel = Math.max(1, Math.min(9, format.toc.maxLevel ?? 3))

  const headingDefOf = (level: number) =>
    findHeadingStyleSpec(format.headings, level)

  interface BodyAcc {
    size: 'A4' | 'A3'
    orientation: 'portrait' | 'landscape'
    blocks: FormatPreviewBodyBlockItem[]
    hasTable: boolean
    hasMedia: boolean
    matchedRulePattern?: string
  }

  const bodyPages: BodyAcc[] = []
  let cur: BodyAcc | null = null
  const hasCurBlocks = (): boolean => cur != null && cur.blocks.length > 0
  const ensureCur = (): BodyAcc => {
    if (cur == null) {
      cur = {
        size: format.page.size,
        orientation: format.page.orientation,
        blocks: [],
        hasTable: false,
        hasMedia: false,
      }
    }
    return cur
  }
  const flushCur = (): void => {
    if (cur != null && cur.blocks.length > 0) {
      bodyPages.push(cur)
    }
    cur = null
  }

  let headingCounters: number[] = []
  const tocEntryMeta: Array<{ level: number; text: string; bodyPageIdx: number }> = []
  const lofEntries: Array<{ text: string; bodyPageIdx: number }> = []
  const lotEntries: Array<{ text: string; bodyPageIdx: number }> = []

  for (let bi = 0; bi < sample.length; bi += 1) {
    const block = sample[bi]
    if (block.kind === 'heading') {
      const lv = Math.max(1, Math.min(9, block.level))
      headingCounters = advanceHeadingCounters(headingCounters, lv)
      const prefix = headingPrefixOf(format.headingNumbering, lv, [...headingCounters])
      const hText = prefix !== '' ? stripLeadingHeadingNumber(block.text) : block.text
      const hd = headingDefOf(lv)
      if (hd?.pageBreakBefore === true && hasCurBlocks()) {
        flushCur()
      }
      const target = ensureCur()
      target.blocks.push({ block, blockIndex: bi, headingPrefix: prefix, headingText: hText })
      if (lv <= maxTocLevel) {
        tocEntryMeta.push({ level: lv, text: prefix + hText, bodyPageIdx: bodyPages.length })
      }
    } else if (block.kind === 'image') {
      const matched = matchStandalonePageRule('image', block.caption, undefined, format.image.pageRules)
      if (matched != null && matched.ownPage !== false) {
        flushCur()
        bodyPages.push({
          size: matched.size,
          orientation: matched.orientation,
          blocks: [{ block, blockIndex: bi }],
          hasTable: false,
          hasMedia: true,
          matchedRulePattern: matched.pattern,
        })
        lofEntries.push({ text: (block.caption ?? '').trim() || block.hint || '示例图', bodyPageIdx: bodyPages.length - 1 })
      } else {
        const target = ensureCur()
        if (matched != null) {
          target.size = matched.size
          target.orientation = matched.orientation
          target.matchedRulePattern = matched.pattern
        }
        target.blocks.push({ block, blockIndex: bi })
        target.hasMedia = true
        lofEntries.push({ text: (block.caption ?? '').trim() || block.hint || '示例图', bodyPageIdx: bodyPages.length })
      }
    } else if (block.kind === 'table') {
      const matched = matchStandalonePageRule('table', block.caption, undefined, format.image.pageRules)
      if (matched != null && matched.ownPage !== false) {
        flushCur()
        bodyPages.push({
          size: matched.size,
          orientation: matched.orientation,
          blocks: [{ block, blockIndex: bi }],
          hasTable: true,
          hasMedia: false,
          matchedRulePattern: matched.pattern,
        })
        lotEntries.push({ text: (block.caption ?? '').trim() || '示例表', bodyPageIdx: bodyPages.length - 1 })
      } else {
        const target = ensureCur()
        if (matched != null) {
          target.size = matched.size
          target.orientation = matched.orientation
          target.matchedRulePattern = matched.pattern
        }
        target.blocks.push({ block, blockIndex: bi })
        target.hasTable = true
        lotEntries.push({ text: (block.caption ?? '').trim() || '示例表', bodyPageIdx: bodyPages.length })
      }
    } else {
      const target = ensureCur()
      target.blocks.push({ block, blockIndex: bi })
    }
  }
  flushCur()
  if (bodyPages.length === 0) {
    bodyPages.push({
      size: format.page.size,
      orientation: format.page.orientation,
      blocks: [],
      hasTable: false,
      hasMedia: false,
    })
  }

  const bodyPageRef = (bodyPageIdx: number): string => {
    const num = bodyStartNum + bodyPageIdx
    const formatted = formatPageNumByFmt(num, format.page.pageNumber)
    return formatted !== '' ? formatted : String(num)
  }

  const pages: FormatPreviewPage[] = []
  if (tocEnabled) {
    const showTocHeader = format.header.enabled !== false && format.header.showOnToc === true
    const tocPnFmt: PageNumberFormat = format.toc.pageNumber ?? 'lowerRoman'
    let tocSeq = format.toc.pageNumberStart ?? 1

    const tocPn = formatPageNumByFmt(tocSeq, tocPnFmt)
    pages.push({
      role: 'toc',
      kind: 'toc',
      badge: tocPn !== '' ? '目录 · ' + tocPn : '目录',
      size: format.page.size,
      orientation: format.page.orientation,
      showHeader: showTocHeader,
      pageNumText: tocPn,
      showFooter: tocPn !== '',
      tocTitle: format.toc.title || '目  录',
      tocRows: tocEntryMeta.map((e) => ({ level: e.level, text: e.text, page: bodyPageRef(e.bodyPageIdx) })),
    })
    tocSeq += 1

    if (hasLof) {
      const lofPn = formatPageNumByFmt(tocSeq, tocPnFmt)
      pages.push({
        role: 'lof',
        kind: 'lof',
        badge: lofPn !== '' ? '图目录 · ' + lofPn : '图目录',
        size: format.page.size,
        orientation: format.page.orientation,
        showHeader: showTocHeader,
        pageNumText: lofPn,
        showFooter: lofPn !== '',
        tocTitle: (format.toc.listOfFiguresTitle ?? '').trim() || '图目录',
        tocRows: lofEntries.map((e) => ({ level: 1, text: e.text, page: bodyPageRef(e.bodyPageIdx) })),
      })
      tocSeq += 1
    }

    if (hasLot) {
      const lotPn = formatPageNumByFmt(tocSeq, tocPnFmt)
      pages.push({
        role: 'lot',
        kind: 'lot',
        badge: lotPn !== '' ? '表目录 · ' + lotPn : '表目录',
        size: format.page.size,
        orientation: format.page.orientation,
        showHeader: showTocHeader,
        pageNumText: lotPn,
        showFooter: lotPn !== '',
        tocTitle: (format.toc.listOfTablesTitle ?? '').trim() || '表目录',
        tocRows: lotEntries.map((e) => ({ level: 1, text: e.text, page: bodyPageRef(e.bodyPageIdx) })),
      })
    }
  }

  const bodyHeaderShow = format.header.enabled !== false
  const bodyFooterShow = format.footer.enabled !== false || (format.footer.text ?? '') !== '' || format.footer.pageNumber === true
  for (let i = 0; i < bodyPages.length; i += 1) {
    const bp = bodyPages[i]
    const num = bodyStartNum + i
    const pn = format.footer.pageNumber === false ? '' : formatPageNumByFmt(num, format.page.pageNumber)
    const ruleTag = bp.matchedRulePattern
      ? ' · ' + bp.size + (bp.orientation === 'landscape' ? '横' : '纵')
      : ''
    const numSuffix = pn !== '' && pn !== String(i + 1) ? ' (' + pn + ')' : ''
    pages.push({
      role: 'body-' + String(i + 1),
      kind: 'body',
      badge: '正文 · 第 ' + String(i + 1) + ' 页' + numSuffix + ruleTag,
      size: bp.size,
      orientation: bp.orientation,
      showHeader: bodyHeaderShow,
      pageNumText: pn,
      showFooter: bodyFooterShow,
      blocks: bp.blocks,
      hasTable: bp.hasTable,
      hasMedia: bp.hasMedia,
      matchedRulePattern: bp.matchedRulePattern,
    })
  }

  return pages
}

export interface DocPagePreviewProps {
  format: DocFormatRecord
  /** 缩放系数（0.25–1.5）；也可用旧名 `zoom` */
  scale?: number
  /** 兼容旧调用：等价于 scale */
  zoom?: number
  /** 样章数据；缺省用 DOC_PAGE_SAMPLE */
  sample?: DocSampleBlock[]
  /** 纸页基准宽度（px），默认 580 */
  baseWidthPx?: number
  /** 可选：表单变量目录（供页眉模板实时预览真实值或【字段中文名】） */
  headerFormFields?: ReadonlyArray<HeaderPreviewFieldHint>
  className?: string
}

/**
 * 统一渲染真实多页分节纸张预览（格式管理右侧实时预览）：
 * 严格按 Word 出稿口径（`ooxml.ts`）拆分目录页、图目录页、表目录页与正文多章分页/独立大图页，
 * 等比换算每页纸张尺寸、页边距、页眉底线、字号、前导符与页脚页码。
 */
export function DocPagePreview(props: DocPagePreviewProps): unknown {
  const draft = props.format
  const zoom = props.scale ?? props.zoom ?? 1
  const { widthCm: defPaperWcm } = resolvePaperSizeCm(draft.page.size, draft.page.orientation)
  const previewWpx = Math.round((props.baseWidthPx ?? DOC_PAPER_BASE_W_PX) * zoom)
  const scale = previewWpx / (defPaperWcm * DOC_PX_PER_CM)
  const pt = (v: number): string => pxPt(v, scale)
  const cm = (v: number): string => (v * DOC_PX_PER_CM * scale).toFixed(2) + 'px'

  const headingOf = (level: number): { font: string; westFont?: string; size: number; bold?: boolean; align?: TextAlign; spaceBefore?: number; spaceAfter?: number; lineSpacing?: number; linePt?: number; lineRule?: 'auto' | 'exact' | 'atLeast' } => {
    const hit = findHeadingStyleSpec(draft.headings, level)
    return hit ?? { font: draft.body.font, size: draft.body.size }
  }

  const sample = props.sample ?? DOC_PAGE_SAMPLE
  const pages = buildFormatPreviewPages(draft, sample)

  const bodyAlign = textAlignCss(draft.body.align) ?? 'justify'
  const bodyFixedPt = draft.body.linePt ?? (draft.body.lineSpacingRule === 'exact' ? draft.body.lineSpacing : undefined)
  const bodyFixedRule = draft.body.lineRule ?? draft.body.lineSpacingRule
  const bodyLineHeight = bodyFixedPt != null && bodyFixedPt > 0 && (bodyFixedRule === 'exact' || bodyFixedRule === 'atLeast')
    ? pt(bodyFixedPt)
    : wordAutoLineHeightCss(draft.body.lineSpacing ?? 1.5, draft.body.font)
  const tocHStyle = draft.toc.styles?.heading
  const tocPageNumStyle = draft.toc.styles?.pageNumber
  const tocFtStyle = draft.toc.styles?.figureTable
  const showTocPageNums = draft.toc.showPageNumbers !== false
  const tocLeader = draft.toc.tabLeader ?? 'dot'
  const tocLeaderBorder = tocLeader === 'hyphen'
    ? '1px dashed #94a3b8'
    : tocLeader === 'underscore'
      ? '1px solid #94a3b8'
      : tocLeader === 'none'
        ? 'none'
        : '1px dotted #94a3b8'
  const tocOwnFtr = draft.toc.footer
  const tocOwnFtrAlign = tocOwnFtr?.align ?? draft.footer.align ?? 'center'
  const tocLevelStyleOf = (lv: number) => {
    const levels = draft.toc.styles?.levels
    if (!Array.isArray(levels)) return undefined
    return levels.find((l) => l.level === lv) ?? levels[lv - 1]
  }
  const footerAlign = draft.footer.align ?? 'center'
  const headerText = renderHeaderSampleText(draft.header.text ?? '', props.headerFormFields)

  return h('div', {
    className: props.className ?? 'sw-docpreview',
    style: {
      flex: 1,
      overflow: 'auto',
      padding: '14px 16px 24px',
      boxSizing: 'border-box',
    },
  },
    h('div', {
      className: 'sw-docpreview-stack',
      style: {
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        gap: '18px',
        minWidth: 'fit-content',
      },
    },
      ...pages.map((pg) => {
        const { widthCm: pgWcm, heightCm: pgHcm } = resolvePaperSizeCm(pg.size, pg.orientation)
        const pgWpx = Math.round(pgWcm * DOC_PX_PER_CM * scale)
        const pgHpx = Math.round(pgHcm * DOC_PX_PER_CM * scale)
        const isTocKind = pg.kind === 'toc' || pg.kind === 'lof' || pg.kind === 'lot'
        const tocOwnPageNum = isTocKind ? pg.pageNumText : ''

        return h('div', {
          key: pg.role,
          className: 'sw-docpreview-sheet',
          'data-fmt-page-role': pg.role,
          'data-fmt-has-table': pg.hasTable === true ? '1' : undefined,
          'data-fmt-has-media': pg.hasMedia === true ? '1' : undefined,
          style: {
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'flex-start',
            gap: '5px',
          },
        },
          h('div', {
            className: 'sw-docpreview-tag',
            style: {
              fontSize: '11px',
              lineHeight: '16px',
              padding: '1px 7px',
              borderRadius: '999px',
              background: '#e2e8f0',
              color: '#475569',
              fontWeight: 500,
              fontVariantNumeric: 'tabular-nums',
              userSelect: 'none',
            },
          }, pg.badge),
          h('div', {
            className: a4PaperClassName('sw-docpreview-paper'),
            style: {
              width: pgWpx + 'px',
              minHeight: pgHpx + 'px',
              background: '#fff',
              color: '#111827',
              boxShadow: '0 3px 14px rgba(15,23,42,0.10), 0 0 0 1px rgba(15,23,42,0.05)',
              boxSizing: 'border-box',
              display: 'flex',
              flexDirection: 'column',
              paddingTop: cm(draft.page.margins.top),
              paddingBottom: cm(draft.page.margins.bottom),
              paddingLeft: cm(draft.page.margins.left),
              paddingRight: cm(draft.page.margins.right),
              fontFamily: cssFontFamily(draft.body.font, draft.body.westFont),
              fontSize: pt(draft.body.size),
              lineHeight: bodyLineHeight,
            },
          },
            pg.showHeader
              ? h('div', {
                style: {
                  fontSize: pt(draft.header.size ?? 9),
                  fontFamily: cssFontFamily(draft.header.font ?? draft.body.font, draft.header.westFont ?? draft.body.westFont),
                  textAlign: (draft.header.align ?? 'right') as 'left' | 'center' | 'right',
                  borderBottom: draft.header.underline !== false ? '1px solid #475569' : 'none',
                  paddingBottom: '2px',
                  marginBottom: cm(draft.page.margins.top * 0.3),
                  color: '#475569',
                },
              }, headerText)
              : null,
            isTocKind
              ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: '2px' } },
                h('div', {
                  style: {
                    textAlign: textAlignCss(tocHStyle?.align) ?? 'center',
                    fontFamily: tocHStyle?.font ? cssFontFamily(tocHStyle.font, tocHStyle.westFont) : undefined,
                    fontWeight: tocHStyle?.bold !== false ? 700 : 400,
                    fontSize: pt(tocHStyle?.size ?? 14),
                    lineHeight: tocHStyle?.lineSpacing != null ? String(tocHStyle.lineSpacing) : undefined,
                    marginBottom: '6px',
                  },
                }, pg.tocTitle || '目  录'),
                ...(pg.tocRows ?? []).map((row, ri) => {
                  const isFigTbl = pg.kind === 'lof' || pg.kind === 'lot'
                  const ls = isFigTbl ? tocFtStyle : tocLevelStyleOf(row.level)
                  const fallbackSize = isFigTbl ? 10.5 : (row.level <= 1 ? 10 : 9.5)
                  const fallbackIndent = isFigTbl ? '0' : String((row.level - 1) * 10) + '%'
                  return h('div', {
                    key: pg.role + '-r-' + String(ri),
                    style: {
                      display: 'flex',
                      alignItems: 'baseline',
                      gap: '4px',
                      paddingLeft: ls?.leftIndentCm != null ? cm(ls.leftIndentCm) : fallbackIndent,
                      fontFamily: ls?.font ? cssFontFamily(ls.font, ls.westFont) : undefined,
                      fontSize: pt(ls?.size ?? fallbackSize),
                      fontWeight: ls?.bold === true ? 700 : 400,
                      lineHeight: ls?.lineSpacing != null ? String(ls.lineSpacing) : undefined,
                      color: isFigTbl || row.level <= 1 ? '#334155' : '#64748b',
                    },
                  },
                    h('span', { style: { flex: 'none' } }, row.text),
                    showTocPageNums
                      ? h('span', { style: { flex: 1, minWidth: '10px', borderBottom: tocLeaderBorder } })
                      : null,
                    showTocPageNums
                      ? h('span', {
                        style: {
                          flex: 'none',
                          fontVariantNumeric: 'tabular-nums',
                          fontFamily: tocPageNumStyle?.font ? cssFontFamily(tocPageNumStyle.font, tocPageNumStyle.westFont) : undefined,
                          fontSize: tocPageNumStyle?.size != null ? pt(tocPageNumStyle.size) : undefined,
                          fontWeight: tocPageNumStyle?.bold != null ? (tocPageNumStyle.bold ? 700 : 400) : undefined,
                        },
                      }, row.page)
                      : null,
                  )
                }),
              )
              : (pg.blocks ?? []).map((item) => renderSampleBlock(item.block, item.blockIndex, {
                draft,
                scale,
                pt,
                cm,
                headingOf,
                bodyAlign,
                headingPrefix: item.headingPrefix,
                headingText: item.headingText,
              })),
            isTocKind
              ? (tocOwnPageNum !== ''
                ? h('div', {
                  style: {
                    marginTop: 'auto',
                    paddingTop: '6px',
                    textAlign: tocOwnFtrAlign,
                    fontFamily: cssFontFamily(tocOwnFtr?.font ?? draft.footer.font ?? draft.body.font, tocOwnFtr?.westFont ?? draft.footer.westFont ?? draft.body.westFont),
                    fontSize: pt(tocOwnFtr?.size ?? draft.footer.size ?? 9),
                    color: '#64748b',
                  },
                }, tocOwnPageNum)
                : null)
              : (pg.showFooter
                ? h('div', {
                  style: {
                    marginTop: 'auto',
                    paddingTop: '6px',
                    display: 'flex',
                    justifyContent: footerAlign === 'left' ? 'flex-start' : footerAlign === 'right' ? 'flex-end' : 'center',
                    gap: '8px',
                    fontFamily: cssFontFamily(draft.footer.font ?? draft.body.font, draft.footer.westFont ?? draft.body.westFont),
                    fontSize: pt(draft.footer.size ?? 9),
                    color: '#64748b',
                  },
                },
                  draft.footer.text ? h('span', null, draft.footer.text) : null,
                  pg.pageNumText === '' ? null : h('span', null, pg.pageNumText),
                )
                : null),
          ),
        )
      }),
    ),
  )
}

function renderSampleBlock(
  block: DocSampleBlock,
  bi: number,
  ctx: {
    draft: DocFormatRecord
    scale: number
    pt: (v: number) => string
    cm: (v: number) => string
    headingOf: (level: number) => { font: string; westFont?: string; size: number; bold?: boolean; align?: TextAlign; spaceBefore?: number; spaceAfter?: number; lineSpacing?: number; linePt?: number; lineRule?: 'auto' | 'exact' | 'atLeast' }
    bodyAlign: 'left' | 'center' | 'right' | 'justify'
    headingPrefix?: string
    headingText?: string
  },
): unknown {
  const { draft, scale, pt, cm } = ctx
  if (block.kind === 'heading') {
    const hd = ctx.headingOf(block.level)
    const prefix = ctx.headingPrefix ?? ''
    const hText = ctx.headingText ?? block.text
    return h('div', {
      key: 'h-' + String(bi),
      style: {
        fontFamily: cssFontFamily(hd.font, hd.westFont),
        fontSize: pt(hd.size),
        fontWeight: hd.bold !== false ? 700 : 400,
        lineHeight: hd.linePt != null && hd.linePt > 0 && (hd.lineRule === 'exact' || hd.lineRule === 'atLeast')
          ? pt(hd.linePt)
          : wordAutoLineHeightCss(hd.lineSpacing ?? 1.35, hd.font),
        textAlign: textAlignCss(hd.align) ?? (block.level === 1 ? 'center' : 'left'),
        marginTop: pt(hd.spaceBefore ?? 12),
        marginBottom: pt(hd.spaceAfter ?? 6),
      },
    }, prefix + hText)
  }
  if (block.kind === 'para') {
    const indent = draft.body.firstLineIndent ?? 0
    return h('p', {
      key: 'p-' + String(bi),
      style: {
        textIndent: indent > 0 ? String(indent) + 'em' : '0',
        textAlign: ctx.bodyAlign,
        marginTop: pt(draft.body.spaceBefore ?? 0),
        marginBottom: pt(draft.body.spaceAfter ?? 4),
      },
    }, renderInlineRich(block.text))
  }
  if (block.kind === 'table') {
    const cap = draft.tableCaption
    return h('div', { key: 't-' + String(bi) },
      block.caption != null && block.caption !== ''
        ? h('div', {
          style: {
            fontFamily: cssFontFamily(cap.font ?? draft.body.font, cap.westFont),
            fontSize: pt(cap.size ?? 10.5),
            fontWeight: cap.bold !== false ? 700 : 400,
            textAlign: textAlignCss(cap.align) ?? 'center',
            marginTop: pt(cap.spaceBefore ?? 6),
            marginBottom: pt(cap.spaceAfter ?? 3),
          },
        }, block.caption)
        : null,
      DocTableView({
        data: { rows: block.rows, cells: block.cells, colAligns: block.colAligns },
        table: draft.table,
        scale,
        keyPrefix: 'sample-tbl',
      }),
    )
  }
  // image
  const img = draft.image
  const widthPct = Math.max(10, Math.min(100, img.widthPct ?? 85))
  const cap = draft.figureCaption
  return h('div', { key: 'i-' + String(bi), style: { marginTop: '10px' } },
    h('div', {
      style: {
        display: 'flex',
        justifyContent: img.align === 'left' ? 'flex-start' : img.align === 'right' ? 'flex-end' : 'center',
      },
    },
      h('div', {
        style: {
          width: String(widthPct) + '%',
          height: cm(2),
          border: '1px dashed #94a3b8',
          background: '#f8fafc',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          fontSize: pt(9),
          color: '#64748b',
        },
      }, (block.hint ?? '示意图占位') + '（宽 ' + String(widthPct) + '%）'),
    ),
    block.caption != null && block.caption !== ''
      ? h('div', {
        style: {
          fontFamily: cssFontFamily(cap.font ?? draft.body.font, cap.westFont),
          fontSize: pt(cap.size ?? 10.5),
          fontWeight: cap.bold === true ? 700 : 400,
          textAlign: textAlignCss(cap.align) ?? 'center',
          marginTop: pt(cap.spaceBefore ?? 3),
          marginBottom: pt(cap.spaceAfter ?? 6),
        },
      }, block.caption)
      : null,
  )
}

/* ================================ 7. 生效格式加载 ================================ */

const FORMAT_CACHE = new Map<string, DocFormatRecord | null>()
const FORMAT_LOADING = new Map<string, Promise<DocFormatRecord | null>>()

/**
 * 按项目加载「当前生效的全局格式」（格式解析优先级见 `docgen.resolveEffectiveFormat`）。
 *
 * 走两个既有只读接口：`GET /assemble/format` 拿 effectiveFormatId → `GET /formats/item` 拿完整记录。
 * 结果按项目目录缓存（项目切换才重新拉；格式变更后由 `notifyFormatChanged` 失效）。
 * 宿主还没重启到带格式路由的版本时接口 404 —— 这里吞掉并返回 null，节点预览回落默认阅读样式。
 */
export async function loadEffectiveFormat(dir: string, force = false): Promise<DocFormatRecord | null> {
  const rawKey = (dir ?? '').trim()
  const isGlobal = rawKey === ''
  const cacheKey = isGlobal ? '__global__' : rawKey
  if (!force && FORMAT_CACHE.has(cacheKey)) return FORMAT_CACHE.get(cacheKey) ?? null
  if (!force) {
    const running = FORMAT_LOADING.get(cacheKey)
    if (running != null) return running
  }
  const task = (async (): Promise<DocFormatRecord | null> => {
    try {
      if (isGlobal) {
        const listed = await apiGet<{ ok?: boolean; defaultId?: string; items?: Array<{ id: string; isDefault?: boolean }> }>(
          API + '/formats',
        )
        const list = Array.isArray(listed.items) ? listed.items : []
        const defId = (typeof listed.defaultId === 'string' && listed.defaultId.trim() !== '')
          ? listed.defaultId.trim()
          : (list.find((x) => x.isDefault)?.id ?? list[0]?.id ?? '')
        if (defId === '') return null
        const detail = await apiGet<{ ok?: boolean; item?: DocFormatRecord }>(
          API + '/formats/item?id=' + encodeURIComponent(defId),
        )
        return detail.item ?? null
      }
      const meta = await apiGet<{ ok?: boolean; effectiveFormatId?: string; effectiveFormat?: DocFormatRecord }>(
        API + '/assemble/format?dialog=' + encodeURIComponent(rawKey),
      )
      if (meta.effectiveFormat != null) return meta.effectiveFormat
      const id = typeof meta.effectiveFormatId === 'string' ? meta.effectiveFormatId.trim() : ''
      if (id === '') return null
      const res = await apiGet<{ ok?: boolean; item?: DocFormatRecord }>(
        API + '/formats/item?id=' + encodeURIComponent(id),
      )
      return res.item ?? null
    } catch {
      return null
    }
  })()
  FORMAT_LOADING.set(cacheKey, task)
  try {
    const out = await task
    FORMAT_CACHE.set(cacheKey, out)
    return out
  } finally {
    FORMAT_LOADING.delete(cacheKey)
  }
}

/** 失效生效格式缓存（不传 dir = 全部失效） */
export function invalidateEffectiveFormatCache(dir?: string): void {
  if (dir == null) FORMAT_CACHE.clear()
  else {
    const k = dir.trim()
    FORMAT_CACHE.delete(k === '' ? '__global__' : k)
  }
  clearLayoutMeasureCaches()
}

/**
 * 格式变更广播：格式管理保存/新建/删除/导入后调用 —— 清缓存并 window 事件通知已挂载的预览重拉。
 * 服务端不用动，纯前端协调。
 */
export function notifyFormatChanged(dir?: string): void {
  invalidateEffectiveFormatCache(dir)
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(new CustomEvent(FORMAT_CHANGED_EVENT))
  }
}

/* ================================ 8. 图片/SVG 统一本地下载工具 ================================ */

/**
 * 为图片或 SVG 生成安全且易读的本地下载文件名：
 *  - 优先采用关联图注/标题，清洗路径分隔符与非法文件名字符并确保附带原扩展名（或 `forceExt`）；
 *  - 无图注时回退为路径原文件名。
 */
export function suggestMediaDownloadFilename(
  rel: string,
  suggestedTitle?: string,
  forceExt?: string,
): string {
  const cleanRel = String(rel ?? '').trim().replace(/[?#].*$/, '').replace(/\\/g, '/')
  const origBase = cleanRel.split('/').filter((s) => s !== '' && s !== '.' && s !== '..').pop() ?? ''
  const origExt = (/\.([a-z0-9]+)$/i.exec(origBase)?.[1] ?? '').toLowerCase()
  const ext = (forceExt != null && forceExt.trim() !== ''
    ? forceExt.trim().replace(/^\.+/, '').toLowerCase()
    : origExt) || 'png'
  const extRe = new RegExp('\\.' + ext + '$', 'i')
  const sanitizeStem = (raw: string): string => (
    raw
      .replace(/[\r\n\x00-\x1f\x7f<>:"/\\|?*;]+/g, ' ')
      .replace(/^\.+|\.+$/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 80)
  )
  const rawTitle = String(suggestedTitle ?? '').trim()
  if (rawTitle !== '') {
    const cleanedTitle = sanitizeStem(rawTitle)
    if (cleanedTitle !== '') {
      const stem = extRe.test(cleanedTitle)
        ? cleanedTitle.replace(extRe, '').trim()
        : cleanedTitle
      if (stem !== '') return stem + '.' + ext
    }
  }
  const origStem = sanitizeStem(origBase.replace(/\.[^.]+$/, ''))
  return (origStem !== '' ? origStem : 'image') + '.' + ext
}

/** 构造指向 `/content/media?download=1&filename=...` 的图片附件下载链接 */
export function buildMediaDownloadUrl(dir: string, rel: string, suggestedTitle?: string): string {
  const raw = String(rel ?? '').trim()
  const low = raw.toLowerCase()
  if (
    low.startsWith('http://')
    || low.startsWith('https://')
    || low.startsWith('data:')
    || low.startsWith('blob:')
  ) return raw
  const fileName = suggestMediaDownloadFilename(raw, suggestedTitle)
  if (dir.startsWith('kb:')) {
    const kbId = dir.slice(3).trim()
    const cleanFile = raw.startsWith('./assets/')
      ? raw.slice(9)
      : (raw.startsWith('assets/') ? raw.slice(7) : raw)
    return API
      + '/knowledge/asset?id=' + encodeURIComponent(kbId)
      + '&file=' + encodeURIComponent(cleanFile)
      + '&download=1&filename=' + encodeURIComponent(fileName)
  }
  return API
    + '/content/media?dialog=' + encodeURIComponent(dir)
    + '&rel=' + encodeURIComponent(raw)
    + '&download=1&filename=' + encodeURIComponent(fileName)
}

/** 统一触发浏览器文件下载（支持 URL 字符串或内存 Blob，并自动回收 ObjectURL） */
export function triggerFileDownload(urlOrBlob: string | Blob, fileName: string): void {
  if (typeof document === 'undefined') return
  const isBlob = typeof Blob !== 'undefined' && urlOrBlob instanceof Blob
  const href = isBlob ? URL.createObjectURL(urlOrBlob) : String(urlOrBlob)
  const a = document.createElement('a')
  a.href = href
  a.download = fileName || 'download'
  a.rel = 'noopener'
  a.style.display = 'none'
  document.body.appendChild(a)
  a.click()
  a.remove()
  if (isBlob) {
    window.setTimeout(() => {
      try { URL.revokeObjectURL(href) } catch { /* ignore */ }
    }, 1500)
  }
}
