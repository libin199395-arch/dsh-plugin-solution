/**
 * 封面渲染核心（统一 index.ts / coverblock.ts / assemblepreview.ts 三处原先重复的封面排版常量与纯渲染逻辑）。
 */
import { createElement as h, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { resolveCoverTextStyle } from '../covermd.js'
import { WORD_AUTO_LINE_HEIGHT_RATIO, formatPageBadgeSuffix, normalizeDocPaperSize, resolvePaperSizeCm, resolvePaperSizePx, wordAutoLineHeightValue, type DocPaperSize } from '../doc-metrics.js'
import { stripLeadingHeadingNumber } from '../headingnum.js'
import type { DocFormatRecord } from '../formatlib.js'
import type { TableCellBorders } from '../tablemerge.js'
import { cellBorderStylesOf, cssFontFamily, headingPrefixOf, renderInlineRich, tableBorderStylesOf } from './doc-render.js'
import { computeTableWidthPct } from './mdtable.js'
import { RotatedImage } from './ui-shared-base.js'
import { a4PaperClassName } from './unified-doc-shell.js'

/**
 * 「填写关键信息」弹窗（v0.11.0 起；v0.12.0 重排）。老板的两条原话是"太乱""提示词看不懂"：
 *  - 4 组分区（`form.fields[].group`），组标题小号加粗 + 分隔线；没有 group 的旧声明仍平铺；
 *  - 标签行 = 标签 * + 右侧灰色单位，**标签行不塞说明**；hint 只做输入框 placeholder（口语、无内部术语）；
 *  - 宽屏两列、窄屏（<720px）单列；长文本字段按 `wide`/textarea 占满；
 *  - 页脚常驻（走 Sheet 的 footer）：左「已填 M / N · 必填还差 K 项」，右「保存」；
 *  - 校验失败就近显示在该字段下方，并滚动/聚焦到第一个错项（不弹全局 alert）。
 */
/**
 * 封面渲染预览（v0.58.0）：按真实 A4 纸张（21×29.7cm，默认内边距 2.54cm 3.17cm，与 ooxml.ts 的 COVER_STD_MARGINS 同源）
 * 分页渲染封面 MD：
 *  - 字号用 CSS `pt`（26/20/16pt）、行高按黑体 1.25× 单倍行高系数换算、图片按 `line.width`（cm，缺省 4cm、纵向最大 14.66cm、横向最大 23.36cm）限制真实宽，折行与高度比例对齐关闭 snapToGrid 后的真 Word；
 *  - 按 `kind === 'pagebreak'` 拆成多张独立白纸卡片，外层容器窄于 21cm 时等比缩放并按缩放后高度占位；
 *  - 实测每张白纸渲染高度：超过单页 A4（29.7cm）时叠加整数倍底线虚线标尺，并在右上角给琥珀色提醒。
 */
/** Word 对黑体/宋体（SimHei/SimSun）在 w:lineRule="auto" + snapToGrid=0 下的真实单倍行高比例约为 1.25× 字号（16pt × 1.5 × 1.25 = 30pt） */
export const COVER_WORD_LH_RATIO = WORD_AUTO_LINE_HEIGHT_RATIO
export const coverWordLineHeight = (mult: number): number => wordAutoLineHeightValue(mult)

/** 与 src/ooxml.ts 的 COVER_STD_MARGINS 单一真相源对齐（纵向版心 14.66cm，横向版心 23.36cm） */
export const COVER_STD_MARGINS_CM = { top: 2.54, bottom: 2.54, left: 3.17, right: 3.17 } as const
export const COVER_A4_W_CM = 21
export const COVER_A4_H_CM = 29.7
export const COVER_A4_MAX_IMG_CM = 14.66
export const COVER_A4_LANDSCAPE_MAX_IMG_CM = 23.36
export const COVER_A4_DEFAULT_IMG_CM = 4
export const COVER_A4_FALLBACK_W_PX = Math.round(COVER_A4_W_CM * 96 / 2.54)
export const COVER_A4_FALLBACK_H_PX = Math.round(COVER_A4_H_CM * 96 / 2.54)
/** 溢出判定容差（px，约 1mm）：避免 29.7cm 像素取整（1122.52→1123px）误报溢出 */
export const COVER_OVERFLOW_TOL_PX = 4

export type CoverPreviewCell = {
  text: string
  colspan?: number
  vmerge?: 'restart' | 'continue'
  merged?: boolean
  shading?: string
  vAlign?: 'top' | 'center' | 'bottom'
  align?: 'left' | 'center' | 'right'
  font?: string
  fontSize?: number
  borders?: TableCellBorders
}

export type CoverPageMargins = {
  top?: number
  bottom?: number
  left?: number
  right?: number
}

export type CoverPreviewLine = {
  kind: 'text' | 'blank' | 'image' | 'pagebreak' | 'table' | 'orientation' | 'section' | 'heading' | 'figureCaption' | 'tableCaption' | 'formTable'
  text?: string
  font?: string
  westFont?: string
  size?: number
  bold?: boolean
  italic?: boolean
  underline?: boolean
  strike?: boolean
  color?: string
  level?: number
  align?: 'left' | 'center' | 'right' | 'both'
  spaceBefore?: number
  spaceAfter?: number
  lineSpacing?: number
  firstLineIndent?: number
  image?: string
  imageUrl?: string
  role?: 'body' | 'header' | 'footer' | 'background'
  width?: number
  rotate?: 0 | 90 | 180 | 270
  orientation?: 'portrait' | 'landscape'
  paperSize?: DocPaperSize
  margins?: CoverPageMargins
  rows?: string[][]
  cells?: CoverPreviewCell[][]
  borderless?: boolean
  tableStyle?: 'doubleOuter' | 'grid' | 'threeLine' | 'borderless'
  fontSize?: number
  formTableKey?: string
  colAligns?: Array<'left' | 'center' | 'right'>
  colWidths?: number[]
  rowHeights?: Array<number | null>
  label?: string
}

export type CoverPreviewPage = {
  lines: CoverPreviewLine[]
  orientation: 'portrait' | 'landscape'
  paperSize?: DocPaperSize
  margins?: CoverPageMargins
}

/** 按 `kind === 'pagebreak'` 把封面拆成多张独立白纸，同时跟踪每页的纵向/横向、纸张大小与显式页边距设置 */
export function splitCoverPages(
  lines: CoverPreviewLine[],
  initialOrientation: 'portrait' | 'landscape' = 'portrait',
): CoverPreviewPage[] {
  let curOrient: 'portrait' | 'landscape' = initialOrientation === 'landscape' ? 'landscape' : 'portrait'
  let curPaperSize: DocPaperSize = 'A4'
  let curMargins: CoverPageMargins | undefined
  const pages: CoverPreviewPage[] = [{ lines: [], orientation: curOrient, paperSize: curPaperSize }]
  for (const l of lines) {
    if (l.kind === 'orientation') {
      if (l.orientation === 'landscape' || l.orientation === 'portrait') {
        curOrient = l.orientation
        pages[pages.length - 1].orientation = curOrient
      }
      curPaperSize = normalizeDocPaperSize(l.paperSize ?? 'A4')
      pages[pages.length - 1].paperSize = curPaperSize
      if (l.margins != null) {
        curMargins = l.margins
        pages[pages.length - 1].margins = curMargins
      }
      continue
    }
    if (l.kind === 'section') {
      if (l.orientation === 'landscape' || l.orientation === 'portrait') {
        curOrient = l.orientation
        pages[pages.length - 1].orientation = curOrient
      }
      if (l.paperSize != null) {
        curPaperSize = normalizeDocPaperSize(l.paperSize)
        pages[pages.length - 1].paperSize = curPaperSize
      }
      if (l.margins != null) {
        curMargins = { ...(curMargins ?? {}), ...l.margins }
        pages[pages.length - 1].margins = curMargins
      }
      continue
    }
    if (l.kind === 'pagebreak') {
      if (l.orientation === 'landscape' || l.orientation === 'portrait') curOrient = l.orientation
      if (l.paperSize != null) curPaperSize = normalizeDocPaperSize(l.paperSize)
      else if (l.orientation != null) curPaperSize = 'A4'
      if (l.margins != null) curMargins = { ...(curMargins ?? {}), ...l.margins }
      if (pages[pages.length - 1].lines.length > 0) {
        pages.push({ lines: [], orientation: curOrient, paperSize: curPaperSize, ...(curMargins != null ? { margins: curMargins } : {}) })
      } else {
        pages[pages.length - 1].orientation = curOrient
        pages[pages.length - 1].paperSize = curPaperSize
        if (curMargins != null) pages[pages.length - 1].margins = curMargins
      }
      continue
    }
    pages[pages.length - 1].lines.push(l)
  }
  if (pages.length > 1 && pages[pages.length - 1].lines.length === 0) pages.pop()
  return pages
}

export function renderCoverTable(
  l: CoverPreviewLine,
  key: number,
  _format?: DocFormatRecord | null,
  landscape = false,
  contentWidthCm?: number,
): unknown {
  const rows = l.rows ?? []
  if (rows.length === 0) return null
  const cells: CoverPreviewCell[][] = l.cells ?? rows.map((r) => r.map((text) => ({ text })))
  const colAligns = l.colAligns ?? []
  // 封面自包含隔离：不继承正文格式库的表头底纹、加粗或外双内单框线，严格按封面自身显式表格属性渲染
  const effStyle = l.tableStyle ?? (l.borderless === true ? 'borderless' : 'grid')
  const borderless = effStyle === 'borderless'
  const bdr = tableBorderStylesOf(effStyle)
  const tblFont = cssFontFamily('仿宋', 'Times New Roman')
  const tblSize = l.fontSize != null ? String(l.fontSize) + 'pt' : '10.5pt'
  const rowSpanOf = (ri: number, ci: number): number => {
    if (cells[ri]?.[ci]?.vmerge !== 'restart') return 1
    let span = 1
    for (let k = ri + 1; k < cells.length; k += 1) {
      if (cells[k]?.[ci]?.vmerge === 'continue') span += 1
      else break
    }
    return span
  }
  const colWidths = l.colWidths != null && l.colWidths.length > 0 ? l.colWidths : null
  const colWidthSum = colWidths != null ? colWidths.reduce((a, b) => a + Math.max(0.5, b), 0) : 0
  const colWidthPcts = colWidths != null && colWidthSum > 0
    ? colWidths.map((w) => ((Math.max(0.5, w) / colWidthSum) * 100).toFixed(2) + '%')
    : null
  const refW = contentWidthCm != null && Number.isFinite(contentWidthCm) && contentWidthCm > 0
    ? contentWidthCm
    : (landscape ? COVER_A4_LANDSCAPE_MAX_IMG_CM : COVER_A4_MAX_IMG_CM)
  const wPct = computeTableWidthPct(colWidths, refW)
  return h('table', {
    key,
    className: 'sw-covtbl' + (borderless ? ' noborder' : ''),
    style: {
      ...bdr.table,
      ...(tblFont != null ? { fontFamily: tblFont } : {}),
      ...(tblSize != null ? { fontSize: tblSize } : {}),
      ...(colWidthPcts != null ? { tableLayout: 'fixed' } : {}),
      ...(wPct != null && wPct < 100 ? { width: String(wPct) + '%', marginLeft: 'auto', marginRight: 'auto' } : {}),
    },
  },
    colWidthPcts != null
      ? h('colgroup', null, ...colWidthPcts.map((pct, ci) => h('col', { key: 'col-' + String(ci), style: { width: pct } })))
      : null,
    h('tbody', null,
      ...cells.map((row, ri) => {
        const rh = l.rowHeights?.[ri]
        return h('tr', { key: ri, ...(rh != null && rh > 0 ? { style: { height: String(rh) + 'pt' } } : {}) },
        ...row.map((cell, ci) => {
          if (cell.merged === true || cell.vmerge === 'continue') return null
          const colSpan = cell.colspan != null && cell.colspan > 1 ? cell.colspan : undefined
          const rs = rowSpanOf(ri, ci)
          const rowSpan = rs > 1 ? rs : undefined
          const isHeader = !borderless && ri === 0
          const tag = isHeader ? 'th' : 'td'
          const ta = cell.align ?? colAligns[ci] ?? 'left'
          const cellBg = cell.shading === 'none'
            ? 'transparent'
            : (cell.shading != null && cell.shading !== ''
              ? (cell.shading.startsWith('#') ? cell.shading : '#' + cell.shading)
              : 'transparent')
          const rawCellText = String(cell.text ?? '').replace(/\r\n?/g, '\n').replace(/<br\s*\/?>/gi, '\n')
          const cellDisplay = rawCellText === ''
            ? '\u00a0'
            : rawCellText.endsWith('\n')
              ? renderInlineRich(rawCellText + '\u00a0')
              : renderInlineRich(rawCellText)
          return h(tag, {
            key: ci,
            ...(colSpan != null ? { colSpan } : {}),
            ...(rowSpan != null ? { rowSpan } : {}),
            style: {
              ...(isHeader ? bdr.th : bdr.td),
              ...cellBorderStylesOf(cell.borders),
              verticalAlign: cell.vAlign === 'top' ? 'top' : cell.vAlign === 'bottom' ? 'bottom' : 'middle',
              ...(ta != null ? { textAlign: ta } : {}),
              ...(cell.font != null && cell.font !== '' ? { fontFamily: cssFontFamily(cell.font, 'Times New Roman') } : {}),
              ...(cell.fontSize != null ? { fontSize: String(cell.fontSize) + 'pt' } : {}),
              ...(cellBg != null ? { backgroundColor: cellBg } : {}),
              fontWeight: 400,
            },
          }, cellDisplay)
        }),
      )
      }),
    ),
  )
}

export function CoverPageCard(props: {
  lines: CoverPreviewLine[]
  orientation: 'portrait' | 'landscape'
  paperSize?: DocPaperSize
  pageIndex: number
  totalPages: number
  deskW: number
  deskH?: number
  fitMode?: 'page' | 'width'
  format?: DocFormatRecord | null
  margins?: CoverPageMargins
  /** 只读文件预览态：隐藏编辑校对用的红色分页底线与「超出单页高度」告警徽标（缺省 false，保持编辑器原行为） */
  readOnlyPreview?: boolean
}): unknown {
  const paperSize = normalizeDocPaperSize(props.paperSize)
  const landscape = props.orientation === 'landscape'
  const { widthCm: paperWCm, heightCm: paperHCm } = resolvePaperSizeCm(paperSize, props.orientation)
  const { widthPx: fallbackW, heightPx: fallbackH } = resolvePaperSizePx(paperSize, props.orientation)
  const hasExplicitMargins = props.margins != null
    && (props.margins.top != null || props.margins.bottom != null || props.margins.left != null || props.margins.right != null)
  const mTop = props.margins?.top ?? COVER_STD_MARGINS_CM.top
  const mBot = props.margins?.bottom ?? COVER_STD_MARGINS_CM.bottom
  const mLeft = props.margins?.left ?? COVER_STD_MARGINS_CM.left
  const mRight = props.margins?.right ?? COVER_STD_MARGINS_CM.right
  const maxImgCm = (hasExplicitMargins || paperSize === 'A3')
    ? Math.max(4, Number((paperWCm - mLeft - mRight).toFixed(2)))
    : (landscape ? COVER_A4_LANDSCAPE_MAX_IMG_CM : COVER_A4_MAX_IMG_CM)

  const pageRef = useRef<HTMLDivElement | null>(null)
  const [rawSize, setRawSize] = useState<{ w: number; h: number }>({
    w: fallbackW,
    h: fallbackH,
  })

  const measurePage = (): void => {
    const el = pageRef.current
    if (el == null) return
    const w = el.offsetWidth
    const hPx = el.offsetHeight
    if (w <= 0 || hPx <= 0) return
    setRawSize((prev) => (prev.w === w && prev.h === hPx ? prev : { w, h: hPx }))
  }

  useLayoutEffect(() => {
    measurePage()
  }, [props.lines, props.orientation, paperSize, mTop, mBot, mLeft, mRight])

  useEffect(() => {
    const el = pageRef.current
    if (el == null || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => measurePage())
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const paperW = rawSize.w > 0 ? rawSize.w : fallbackW
  const paperH = rawSize.h > 0 ? rawSize.h : fallbackH
  const a4H = paperW * (paperHCm / paperWCm)
  const scaleByW = props.deskW > 0 ? props.deskW / paperW : 1
  const scaleByH = props.fitMode === 'page' && (props.deskH ?? 0) > 120
    ? ((props.deskH ?? 0) - 48) / a4H
    : 1
  const scale = Math.max(0.2, Math.min(1, scaleByW, scaleByH))
  const slotW = Math.round(paperW * scale)
  const slotH = Math.ceil(paperH * scale)
  const readOnlyPreview = props.readOnlyPreview === true
  const overflow = paperH > a4H + COVER_OVERFLOW_TOL_PX
  const showOverflowDecor = overflow && !readOnlyPreview
  const estPages = overflow ? Math.max(2, Math.ceil((paperH - COVER_OVERFLOW_TOL_PX) / a4H)) : 1
  const rulers: number[] = []
  if (showOverflowDecor) {
    for (let k = 1; k < estPages; k += 1) {
      if (Math.round(k * a4H * scale) < slotH - 2) rulers.push(k)
    }
  }
  const orientTag = formatPageBadgeSuffix(paperSize, props.orientation)
  const pageBadge = readOnlyPreview
    ? (props.totalPages === 1
      ? '第 1 页' + orientTag
      : '第 ' + String(props.pageIndex + 1) + ' 页 / 共 ' + String(props.totalPages) + ' 页' + orientTag)
    : (props.totalPages === 1
      ? '第 1 页' + orientTag + ' · 未插【封面分页】'
      : '第 ' + String(props.pageIndex + 1) + ' 页 / 共 ' + String(props.totalPages) + ' 页' + orientTag)

  const bgImages = props.lines.filter((l) => l.kind === 'image' && l.role === 'background')
  const hdrImages = props.lines.filter((l) => l.kind === 'image' && l.role === 'header')
  const ftrImages = props.lines.filter((l) => l.kind === 'image' && l.role === 'footer')
  const bodyLines = props.lines.filter((l) => !(l.kind === 'image' && (l.role === 'background' || l.role === 'header' || l.role === 'footer')))

  return h('div', {
    className: a4PaperClassName('sw-covslot' + (showOverflowDecor ? ' over' : '')),
    style: { width: String(slotW) + 'px', height: String(slotH) + 'px' },
  },
    h('div', {
      ref: pageRef,
      className: a4PaperClassName('sw-covpage', { paperSize, landscape }),
      style: (scale < 1 || hasExplicitMargins)
        ? {
          ...(scale < 1 ? { transform: 'scale(' + String(scale) + ')' } : {}),
          ...(hasExplicitMargins ? { padding: `${mTop}cm ${mRight}cm ${mBot}cm ${mLeft}cm` } : {}),
        }
        : undefined,
    },
      ...bgImages.map((l, i) => (
        l.imageUrl != null && l.imageUrl !== ''
          ? h(RotatedImage, {
            key: 'bg-' + String(i) + '-' + l.imageUrl,
            src: l.imageUrl,
            alt: '封面背景',
            rotate: l.rotate,
            className: 'sw-covbg' + (l.width != null && l.width > 0 ? ' wm' : ''),
            style: l.width != null && l.width > 0 ? { width: String(Math.min(l.width, paperWCm)) + 'cm' } : undefined,
          })
          : null
      )),
      hdrImages.length === 0
        ? null
        : h('div', { className: 'sw-covhdr' },
          ...hdrImages.map((l, i) => {
            const imgW = typeof l.width === 'number' && Number.isFinite(l.width) && l.width > 0
              ? Math.min(l.width, paperWCm)
              : COVER_A4_DEFAULT_IMG_CM
            return h('div', {
              key: 'hdr-' + String(i),
              className: 'sw-covhdr-img',
              style: l.align != null ? { textAlign: l.align === 'both' ? 'justify' : l.align } : undefined,
            },
              l.imageUrl != null && l.imageUrl !== ''
                ? h(RotatedImage, { key: 'hdr-img-' + String(i) + '-' + l.imageUrl, src: l.imageUrl, alt: '封面页眉图片', rotate: l.rotate, style: { width: String(imgW) + 'cm' } })
                : h('span', { className: 'sw-dim' }, l.label ?? ('[页眉图] ' + String(l.image ?? ''))),
            )
          }),
        ),
      ftrImages.length === 0
        ? null
        : h('div', { className: 'sw-covftr' },
          ...ftrImages.map((l, i) => {
            const imgW = typeof l.width === 'number' && Number.isFinite(l.width) && l.width > 0
              ? Math.min(l.width, paperWCm)
              : COVER_A4_DEFAULT_IMG_CM
            return h('div', {
              key: 'ftr-' + String(i),
              className: 'sw-covftr-img',
              style: l.align != null ? { textAlign: l.align === 'both' ? 'justify' : l.align } : undefined,
            },
              l.imageUrl != null && l.imageUrl !== ''
                ? h(RotatedImage, { key: 'ftr-img-' + String(i) + '-' + l.imageUrl, src: l.imageUrl, alt: '封面页脚图片', rotate: l.rotate, style: { width: String(imgW) + 'cm' } })
                : h('span', { className: 'sw-dim' }, l.label ?? ('[页脚图] ' + String(l.image ?? ''))),
            )
          }),
        ),
      h('div', { className: 'sw-covbody' },
        ...bodyLines.map((l, i) => {
          if (l.kind === 'blank') {
            const blankSt = resolveCoverTextStyle(l, props.format?.body ?? null)
            return h('div', {
              key: i,
              className: 'sw-covblank',
              style: {
                fontFamily: cssFontFamily(blankSt.font, blankSt.westFont),
                fontSize: String(blankSt.size) + 'pt',
                lineHeight: coverWordLineHeight(blankSt.lineSpacing),
                marginTop: String(blankSt.spaceBefore) + 'pt',
                marginBottom: String(blankSt.spaceAfter) + 'pt',
              },
            }, '\u00a0')
          }
          if (l.kind === 'table') return renderCoverTable(l, i, props.format, landscape, maxImgCm)
          if (l.kind === 'formTable') {
            return h('div', {
              key: i,
              className: 'sw-covline',
              style: {
                border: '1px dashed #60a5fa',
                background: '#eff6ff',
                color: '#1d4ed8',
                padding: '6px 10px',
                borderRadius: '4px',
                fontSize: '12pt',
                textAlign: 'center',
              },
            }, '【动态表单表格】{{table:' + String(l.formTableKey ?? '') + '}}')
          }
          if (l.kind === 'heading') {
            const lv = Math.max(1, Math.min(9, l.level ?? 1))
            const fmtH = props.format?.headings[lv]
            const prefix = props.format?.headingNumbering
              ? headingPrefixOf(props.format.headingNumbering, lv, Array.from({ length: lv }, () => 1))
              : ''
            const hText = prefix !== '' ? stripLeadingHeadingNumber(String(l.text ?? '')) : String(l.text ?? '')
            const hDeco = [l.underline ? 'underline' : '', l.strike ? 'line-through' : ''].filter(Boolean).join(' ')
            const effFont = l.font ?? fmtH?.font
            const effWest = l.westFont ?? fmtH?.westFont ?? props.format?.body.westFont
            return h('div', {
              key: i,
              className: 'sw-covline',
              style: {
                ...(effFont != null ? { fontFamily: cssFontFamily(effFont, effWest) } : {}),
                fontSize: String(l.size ?? fmtH?.size ?? Math.max(12, 22 - (lv - 1) * 2)) + 'pt',
                fontWeight: (l.bold ?? fmtH?.bold ?? true) ? 700 : 400,
                ...(l.italic ? { fontStyle: 'italic' } : {}),
                ...(hDeco !== '' ? { textDecoration: hDeco } : {}),
                ...(l.color != null ? { color: l.color } : {}),
                textAlign: (l.align === 'both' ? 'justify' : l.align) ?? (fmtH?.align === 'both' ? 'justify' : fmtH?.align) ?? 'left',
                lineHeight: l.lineSpacing != null
                  ? coverWordLineHeight(l.lineSpacing)
                  : coverWordLineHeight(fmtH?.lineSpacing ?? 1.25),
                marginTop: String(l.spaceBefore ?? fmtH?.spaceBefore ?? 10) + 'pt',
                marginBottom: String(l.spaceAfter ?? fmtH?.spaceAfter ?? 6) + 'pt',
              },
            }, prefix + hText)
          }
          if (l.kind === 'figureCaption' || l.kind === 'tableCaption') {
            const cap = l.kind === 'figureCaption' ? props.format?.figureCaption : props.format?.tableCaption
            const capDeco = [l.underline ? 'underline' : '', l.strike ? 'line-through' : ''].filter(Boolean).join(' ')
            const effFont = l.font ?? cap?.font
            const effWest = l.westFont ?? props.format?.body.westFont
            return h('div', {
              key: i,
              className: 'sw-covline',
              style: {
                ...(effFont != null ? { fontFamily: cssFontFamily(effFont, effWest) } : {}),
                fontSize: String(l.size ?? cap?.size ?? 10.5) + 'pt',
                fontWeight: (l.bold ?? cap?.bold ?? false) ? 700 : 400,
                ...(l.italic ? { fontStyle: 'italic' } : {}),
                ...(capDeco !== '' ? { textDecoration: capDeco } : {}),
                ...(l.color != null ? { color: l.color } : {}),
                textAlign: (l.align === 'both' ? 'justify' : l.align) ?? (cap?.align === 'both' ? 'justify' : cap?.align) ?? 'center',
                lineHeight: coverWordLineHeight(l.lineSpacing ?? 1.15),
                marginTop: String(l.spaceBefore ?? 4) + 'pt',
                marginBottom: String(l.spaceAfter ?? 6) + 'pt',
              },
            }, renderInlineRich(String(l.text ?? '')))
          }
          if (l.kind === 'image') {
            const imgW = typeof l.width === 'number' && Number.isFinite(l.width) && l.width > 0
              ? Math.min(l.width, maxImgCm)
              : COVER_A4_DEFAULT_IMG_CM
            return h('div', {
              key: i,
              className: 'sw-covimg',
              style: l.align != null ? { textAlign: l.align === 'both' ? 'justify' : l.align } : undefined,
            },
              l.imageUrl != null && l.imageUrl !== ''
                ? h(RotatedImage, {
                  key: 'body-img-' + String(i) + '-' + l.imageUrl,
                  src: l.imageUrl,
                  alt: '封面图片',
                  rotate: l.rotate,
                  style: { width: String(imgW) + 'cm' },
                  onLoad: measurePage,
                })
                : h('span', { className: 'sw-dim' }, l.label ?? ('[图片] ' + String(l.image ?? ''))),
            )
          }
          const st = resolveCoverTextStyle(l, props.format?.body ?? null)
          const textAlign = st.align === 'both' ? 'justify' : st.align
          const rawText = String(l.text ?? '').replace(/\r\n?/g, '\n').replace(/<br\s*\/?>/gi, '\n')
          const hasVisibleSpaces = /[ \u00a0\u3000]/.test(rawText)
          const needsMinHeight = rawText === '' || rawText.trim() === ''
          const displayText = rawText === ''
            ? '\u00a0'
            : rawText.endsWith('\n')
              ? rawText + '\u00a0'
              : (rawText.trim() === '' && !hasVisibleSpaces ? '\u00a0' : rawText)
          const textDeco = [st.underline ? 'underline' : '', st.strike ? 'line-through' : ''].filter(Boolean).join(' ')
          return h('div', {
            key: i,
            className: 'sw-covline',
            style: {
              fontFamily: cssFontFamily(st.font, st.westFont),
              fontSize: String(st.size) + 'pt',
              fontWeight: st.bold ? 700 : 400,
              ...(st.italic ? { fontStyle: 'italic' } : {}),
              ...(textDeco !== '' ? { textDecoration: textDeco } : {}),
              ...(st.color != null ? { color: st.color } : {}),
              textAlign,
              lineHeight: coverWordLineHeight(st.lineSpacing),
              marginTop: String(st.spaceBefore) + 'pt',
              marginBottom: String(st.spaceAfter) + 'pt',
              ...(needsMinHeight ? { minHeight: '1em' } : {}),
              ...(st.firstLineIndent != null ? { textIndent: st.firstLineIndent > 0 ? String(st.firstLineIndent) + 'em' : '0' } : {}),
            },
          }, displayText === '\u00a0' ? '\u00a0' : renderInlineRich(displayText))
        }),
      ),
    ),
    ...rulers.map((k) => h('div', {
      key: 'ruler-' + String(k),
      className: 'sw-covruler',
      style: { top: String(Math.round(k * a4H * scale)) + 'px' },
    },
      h('span', { className: 'sw-covruler-tag' },
        'A4 第 ' + String(k) + ' 页底线（以下落 Word 将自动溢到下一页）'),
    )),
    h('div', { className: 'sw-covbadges' },
      showOverflowDecor
        ? h('span', { className: 'sw-covbadge warn' }, '超出单页高度（约占 ' + String(estPages) + ' 页）')
        : null,
      h('span', { className: 'sw-covbadge' }, pageBadge),
    ),
  )
}

export function CoverPreview(props: {
  lines: CoverPreviewLine[]
  fitMode?: 'page' | 'width'
  format?: DocFormatRecord | null
  margins?: CoverPageMargins
  /** 只读文件预览态：隐藏编辑校对用的分页底线与溢出告警徽标（缺省 false） */
  readOnlyPreview?: boolean
}): unknown {
  const deskRef = useRef<HTMLDivElement | null>(null)
  const [deskSize, setDeskSize] = useState<{ w: number; h: number }>({ w: 0, h: 0 })
  const pages = useMemo(() => splitCoverPages(props.lines), [props.lines])

  useLayoutEffect(() => {
    const measureDesk = (): void => {
      const el = deskRef.current
      if (el == null) return
      const cs = typeof getComputedStyle === 'function' ? getComputedStyle(el) : null
      const padL = cs != null ? Number.parseFloat(cs.paddingLeft) || 0 : 0
      const padR = cs != null ? Number.parseFloat(cs.paddingRight) || 0 : 0
      const inner = Math.max(0, el.clientWidth - padL - padR)
      const host = el.closest('.sw-cov-split-r') ?? el.closest('.sw-covlib-canvas') ?? el.parentElement
      const availH = host != null ? host.clientHeight : 0
      setDeskSize((prev) => (Math.abs(prev.w - inner) < 1 && Math.abs(prev.h - availH) < 1 ? prev : { w: inner, h: availH }))
    }
    measureDesk()
    let ro: ResizeObserver | null = null
    if (deskRef.current != null && typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(() => measureDesk())
      ro.observe(deskRef.current)
      const host = deskRef.current.closest('.sw-cov-split-r') ?? deskRef.current.closest('.sw-covlib-canvas') ?? deskRef.current.parentElement
      if (host != null && host !== deskRef.current) ro.observe(host)
    }
    window.addEventListener('resize', measureDesk)
    return () => {
      if (ro != null) ro.disconnect()
      window.removeEventListener('resize', measureDesk)
    }
  }, [])

  return h('div', { ref: deskRef, className: 'sw-covdesk' },
    ...pages.map((page, idx) => h(CoverPageCard, {
      key: idx,
      lines: page.lines,
      orientation: page.orientation,
      paperSize: page.paperSize,
      pageIndex: idx,
      totalPages: pages.length,
      deskW: deskSize.w,
      deskH: deskSize.h,
      fitMode: props.fitMode,
      format: props.format,
      margins: page.margins ?? props.margins,
      readOnlyPreview: props.readOnlyPreview,
    })),
  )
}

/** 兼容旧命名（供 coverblock.ts / assemblepreview.ts 复用） */
export type CoverPreviewCellLite = CoverPreviewCell
export type CoverPreviewLineLite = CoverPreviewLine

export type CoverEntryView = { id: string; name: string; lineCount?: number; updatedAt?: string; sourceName?: string; assetCount?: number }
