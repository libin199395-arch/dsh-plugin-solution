/**
 * 封面 A4 渲染直编组件（方案 A 块级就地编辑）+ 纯解析函数再导出。
 *
 * 复用 `src/client/coverparse.ts` 的无损块级解析与切片补丁，
 * 在 1:1 仿真 A4 纸张上直接点选修改文字/样式/对齐/占位变量/空行/表格/图片/分页，
 * 同时利用 `POST /cover/preview` 返回的 `previewLines` 展示解析后的图片 URL 与变量替换效果。
 */

import { createElement as h, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { resolveCoverTextStyle } from '../covermd.js'
import { stripLeadingHeadingNumber } from '../headingnum.js'
import { parseTableMerges } from '../tablemerge.js'
import type { DocFormatRecord } from '../formatlib.js'
import { cellBorderStylesOf, cssFontFamily, headingPrefixOf, renderInlineRich, tableBorderStylesOf } from './doc-render.js'
import {
  FirstLineIndentSelect,
  FontColorPickerButton,
  FontSizeSelect,
  LineSpacingSelect,
  RibbonPlaceholderBar,
  ToolbarDropdown,
  ToolbarSelect,
  useFloatingBarClamp,
} from './unified-toolbar.js'
import { UnifiedTableGrid, type UnifiedTableGridHandle } from './table-editor.js'
import { computeTableWidthPct } from './mdtable.js'
import { RotatedImage } from './ui-shared.js'
import { isImeComposing, isModKey, shortcutKeyOf, stepFontSizePt, stripInlineMarkdownFormatting, toggleTextareaWrap } from './editor-shortcuts.js'
import { clampCtxMenuPos } from './ctxmenu-pos.js'
import {
  coverAlignLabel,
  createCoverVarResolver,
  deleteCoverBlockSlice,
  expandCoverVarToPlainText,
  hasLiveCoverValues,
  insertCoverBlockAfter,
  insertCoverBlockBefore,
  insertCoverDirectiveAround,
  insertCoverParagraphAround,
  insertTokenAtCaret,
  moveCoverBlock,
  parseAiSlotToken,
  parseCoverBlocks,
  removeCoverDirectiveBlockSmart,
  replaceCoverBlockSlice,
  serializeAiSlotToken,
  serializeCoverBlock,
  serializeLiveTokensToMd,
  tokenizeCoverLiveText,
  type CoverAiBlock,
  type CoverBlankBlock,
  type CoverBlock,
  type CoverBlockAlign,
  type CoverBlockMargins,
  type CoverBlockOrientation,
  type CoverCaptionBlock,
  type CoverFormTableBlock,
  type CoverHeadingBlock,
  type CoverImageBlock,
  type CoverLiveToken,
  type CoverMarginsBlock,
  type CoverPageBreakBlock,
  type CoverOrientationBlock,
  type CoverSplitOriginRecord,
  type CoverTableBlock,
  type CoverTableStyle,
  type CoverTextBlock,
} from './coverparse.js'

export {
  coverAlignLabel,
  createCoverVarResolver,
  deleteCoverBlockSlice,
  expandCoverVarToPlainText,
  hasLiveCoverValues,
  insertCoverBlockAfter,
  insertCoverBlockBefore,
  insertCoverDirectiveAround,
  insertCoverParagraphAround,
  moveCoverBlock,
  parseAiSlotToken,
  parseCoverBlocks,
  removeCoverDirectiveBlockSmart,
  replaceCoverBlockSlice,
  serializeAiSlotToken,
  serializeCoverBlock,
  serializeLiveTokensToMd,
  tokenizeCoverLiveText,
  type CoverAiBlock,
  type CoverAiSlotBlock,
  type CoverBlankBlock,
  type CoverBlock,
  type CoverBlockAlign,
  type CoverBlockBase,
  type CoverBlockImageRole,
  type CoverBlockMargins,
  type CoverBlockOrientation,
  type CoverLiveToken,
  type CoverMarginsBlock,
  type CoverCaptionBlock,
  type CoverFormTableBlock,
  type CoverHeadingBlock,
  type CoverImageBlock,
  type CoverOrientationBlock,
  type CoverPageBreakBlock,
  type CoverSplitOriginRecord,
  type CoverTableBlock,
  type CoverTableStyle,
  type CoverTextBlock,
} from './coverparse.js'
import {
  COVER_A4_DEFAULT_IMG_CM, COVER_A4_FALLBACK_H_PX, COVER_A4_FALLBACK_W_PX,
  COVER_A4_H_CM, COVER_A4_LANDSCAPE_MAX_IMG_CM, COVER_A4_MAX_IMG_CM, COVER_A4_W_CM,
  COVER_OVERFLOW_TOL_PX, coverWordLineHeight,
  type CoverPreviewCellLite, type CoverPreviewLineLite,
} from './cover-render.js'

export type { CoverPreviewCellLite, CoverPreviewLineLite }

export type FormFieldCatalogLite = {
  key: string
  label: string
  unitId: string
  unitTitle: string
  value: string
}

export type FormTableCatalogLite = {
  key: string
  label: string
  unitId: string
  unitTitle: string
  columns: Array<{ key: string; label: string }>
  rows: Array<Record<string, unknown>>
}

export type ProjectFormCatalogLite = {
  fields: FormFieldCatalogLite[]
  tables: FormTableCatalogLite[]
}

export type CoverChapterOptionLite = {
  id: string
  title: string
  parentTitle?: string
  groupTitle?: string
  headingNum?: string
  hasContent?: boolean
}

const TABLE_STYLE_LABELS: Record<CoverTableStyle, string> = {
  doubleOuter: '外双内单',
  grid: '全网格',
  threeLine: '三线表',
  borderless: '无边框',
}

const COVER_FONT_OPTIONS: string[] = ['黑体', '宋体', '仿宋', '楷体', '微软雅黑', '等线']

const COVER_SIZE_OPTIONS: Array<{ pt: number; label: string }> = [
  { pt: 10.5, label: '10.5pt (五号)' },
  { pt: 12, label: '12pt (小四)' },
  { pt: 14, label: '14pt (四号)' },
  { pt: 16, label: '16pt (三号)' },
  { pt: 18, label: '18pt (小二)' },
  { pt: 20, label: '20pt' },
  { pt: 22, label: '22pt (二号)' },
  { pt: 26, label: '26pt (一号)' },
  { pt: 36, label: '36pt (小初)' },
]

const ALIGN_OPTIONS: Array<{ align: CoverBlockAlign; label: string; title: string }> = [
  { align: 'left', label: '左', title: '左对齐 (Ctrl+L)' },
  { align: 'center', label: '中', title: '居中对齐 (Ctrl+E)' },
  { align: 'right', label: '右', title: '右对齐 (Ctrl+R)' },
]

const TEXT_ALIGN_OPTIONS: Array<{ align: CoverBlockAlign; label: string; title: string }> = [
  { align: 'left', label: '左', title: '左对齐 (Ctrl+L)' },
  { align: 'center', label: '中', title: '居中对齐 (Ctrl+E)' },
  { align: 'right', label: '右', title: '右对齐 (Ctrl+R)' },
  { align: 'both', label: '齐', title: '两端对齐 (Ctrl+J)' },
]

const STD_PAGE_MARGINS = { top: 2.54, bottom: 2.54, left: 3.17, right: 3.17 } as const
type ResolvedPageMargins = { top: number; bottom: number; left: number; right: number }

const PAGE_MARGIN_PRESETS: ReadonlyArray<{ label: string; margins: ResolvedPageMargins }> = [
  { label: '常规 (2.54/3.17)', margins: { top: 2.54, bottom: 2.54, left: 3.17, right: 3.17 } },
  { label: '窄 (1.27)', margins: { top: 1.27, bottom: 1.27, left: 1.27, right: 1.27 } },
  { label: '适中 (2.54/1.91)', margins: { top: 2.54, bottom: 2.54, left: 1.91, right: 1.91 } },
  { label: '公文 (3.7/3.5/2.8/2.6)', margins: { top: 3.7, bottom: 3.5, left: 2.8, right: 2.6 } },
]

function clampMarginCm(v: number, fallback: number): number {
  const n = Number.isFinite(v) ? v : fallback
  return Math.round(Math.max(0.5, Math.min(8, n)) * 100) / 100
}

function marginsSame(a: ResolvedPageMargins, b: ResolvedPageMargins): boolean {
  return Math.abs(a.top - b.top) < 0.005
    && Math.abs(a.bottom - b.bottom) < 0.005
    && Math.abs(a.left - b.left) < 0.005
    && Math.abs(a.right - b.right) < 0.005
}

function formatMarginsDirective(m: ResolvedPageMargins): string {
  return '【页边距|上=' + String(clampMarginCm(m.top, STD_PAGE_MARGINS.top))
    + '|下=' + String(clampMarginCm(m.bottom, STD_PAGE_MARGINS.bottom))
    + '|左=' + String(clampMarginCm(m.left, STD_PAGE_MARGINS.left))
    + '|右=' + String(clampMarginCm(m.right, STD_PAGE_MARGINS.right)) + '】'
}

interface InteractivePage {
  blocks: CoverBlock[]
  orientation: CoverBlockOrientation
  margins: ResolvedPageMargins
  inheritedMargins: ResolvedPageMargins
  pageBreakBlock?: CoverPageBreakBlock
  orientationBlock?: CoverOrientationBlock
  marginsBlock?: CoverMarginsBlock
}

function splitBlocksIntoPages(blocks: CoverBlock[]): InteractivePage[] {
  let curOrient: CoverBlockOrientation = 'portrait'
  let curMargins: ResolvedPageMargins = { ...STD_PAGE_MARGINS }
  const pages: InteractivePage[] = [{
    blocks: [],
    orientation: curOrient,
    margins: { ...curMargins },
    inheritedMargins: { ...STD_PAGE_MARGINS },
  }]
  for (const b of blocks) {
    if (b.kind === 'orientation') {
      curOrient = b.orientation
      const cur = pages[pages.length - 1]
      cur.orientation = curOrient
      cur.orientationBlock = b
      continue
    }
    if (b.kind === 'margins') {
      curMargins = {
        top: b.margins.top ?? curMargins.top,
        bottom: b.margins.bottom ?? curMargins.bottom,
        left: b.margins.left ?? curMargins.left,
        right: b.margins.right ?? curMargins.right,
      }
      const cur = pages[pages.length - 1]
      cur.margins = { ...curMargins }
      cur.marginsBlock = b
      continue
    }
    if (b.kind === 'pagebreak') {
      if (b.orientation != null) curOrient = b.orientation
      if (pages[pages.length - 1].blocks.length > 0) {
        pages.push({
          blocks: [],
          orientation: curOrient,
          margins: { ...curMargins },
          inheritedMargins: { ...curMargins },
          pageBreakBlock: b,
        })
      } else {
        const cur = pages[pages.length - 1]
        cur.orientation = curOrient
        cur.pageBreakBlock = b
      }
      continue
    }
    pages[pages.length - 1].blocks.push(b)
  }
  if (pages.length > 1 && pages[pages.length - 1].blocks.length === 0) pages.pop()
  return pages
}

function buildRenderHints(previewLines: CoverPreviewLineLite[] | undefined): {
  imageUrls: Map<string, string>
  tableRendered: CoverPreviewLineLite[]
} {
  const imageUrls = new Map<string, string>()
  const tableRendered: CoverPreviewLineLite[] = []
  if (previewLines == null) return { imageUrls, tableRendered }
  for (const l of previewLines) {
    if (l.kind === 'image' && l.image != null && l.image !== '' && l.imageUrl != null && l.imageUrl !== '') {
      imageUrls.set(l.image, l.imageUrl)
      const base = l.image.replace(/^.*[\\/]/, '')
      if (base !== '') imageUrls.set(base, l.imageUrl)
    } else if (l.kind === 'table' || l.kind === 'formTable') {
      tableRendered.push(l)
    }
  }
  return { imageUrls, tableRendered }
}

function renderInteractiveTable(
  b: CoverTableBlock,
  hint: CoverPreviewLineLite | undefined,
  format?: DocFormatRecord | null,
  landscape = false,
  contentWidthCm?: number,
  resolveCellText?: (raw: string) => string,
  isPlaceholder = false,
): unknown {
  const rawRows = [b.headers, ...b.rows]
  const fallbackGrid = parseTableMerges(rawRows, { auto: false })
  const useHintCells = resolveCellText == null && !isPlaceholder && hint?.cells != null && hint.cells.length === rawRows.length
  const cells: CoverPreviewCellLite[][] = useHintCells
    ? hint.cells!
    : fallbackGrid.cells.map((row) => row.map((c) => ({
      text: !isPlaceholder && resolveCellText != null ? resolveCellText(c.text) : c.text,
      ...(c.colspan != null && c.colspan > 1 ? { colspan: c.colspan } : {}),
      ...(c.vmerge != null ? { vmerge: c.vmerge } : {}),
      ...(c.merged ? { merged: true } : {}),
      ...(c.shading != null ? { shading: c.shading } : {}),
      ...(c.vAlign != null ? { vAlign: c.vAlign } : {}),
      ...(c.align != null ? { align: c.align } : {}),
      ...(c.font != null ? { font: c.font } : {}),
      ...(c.fontSize != null ? { fontSize: c.fontSize } : {}),
      ...(c.borders != null ? { borders: c.borders } : {}),
    })))
  const colAligns = b.aligns
  // 封面自包含隔离：不继承正文格式库的表头底纹、加粗或框线预设
  const effStyle: CoverTableStyle = b.tableStyle ?? (b.borderless ? 'borderless' : 'grid')
  const borderless = effStyle === 'borderless'
  const bdr = tableBorderStylesOf(effStyle)
  const tblFont = cssFontFamily('仿宋', 'Times New Roman')
  const tblSize = b.fontSize != null ? String(b.fontSize) + 'pt' : '10.5pt'
  const rowSpanOf = (ri: number, ci: number): number => {
    if (cells[ri]?.[ci]?.vmerge !== 'restart') return 1
    let span = 1
    for (let k = ri + 1; k < cells.length; k += 1) {
      if (cells[k]?.[ci]?.vmerge === 'continue') span += 1
      else break
    }
    return span
  }
  const colWidths = b.colWidths != null && b.colWidths.length >= b.headers.length ? b.colWidths.slice(0, b.headers.length) : null
  const colSum = colWidths != null ? colWidths.reduce((a, c) => a + Math.max(0.5, c), 0) : 0
  const colPcts = colWidths != null && colSum > 0
    ? colWidths.map((w) => ((Math.max(0.5, w) / colSum) * 100).toFixed(2) + '%')
    : null
  const refContentW = contentWidthCm != null && Number.isFinite(contentWidthCm) && contentWidthCm > 0
    ? contentWidthCm
    : (landscape ? 24.0 : 14.6)
  const wPct = computeTableWidthPct(colWidths, refContentW)
  return h('table', {
    className: 'sw-covtbl' + (borderless ? ' noborder' : ''),
    style: {
      ...bdr.table,
      ...(tblFont != null ? { fontFamily: tblFont } : {}),
      ...(tblSize != null ? { fontSize: tblSize } : {}),
      ...(colPcts != null ? { tableLayout: 'fixed' } : {}),
      ...(wPct != null && wPct < 100 ? { width: String(wPct) + '%', marginLeft: 'auto', marginRight: 'auto' } : {}),
    },
  },
    colPcts != null
      ? h('colgroup', null, ...colPcts.map((pct, ci) => h('col', { key: 'col-' + String(ci), style: { width: pct } })))
      : null,
    h('tbody', null,
      ...cells.map((row, ri) => {
        const rh = b.rowHeights?.[ri]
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
          const rawCellText = cell.text ?? ''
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
              ...(ta != null ? { textAlign: ta === 'both' ? 'justify' : ta } : {}),
              ...(cell.font != null && cell.font !== '' ? { fontFamily: cssFontFamily(cell.font, format?.body.westFont ?? 'Times New Roman') } : {}),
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

/** 供外层唯一 `+ 插入 ▾` 驱动编辑器在真实光标/活动块处执行插入的受控命令句柄 */
export interface CoverEditorCommandHandle {
  insertFormField: (key: string, label: string) => void
  insertPageDirective: (directive: '【封面分页】' | '【封面分页|横向】' | '【封面分页|纵向】') => void
  insertBlock: (
    kind: 'paragraph' | 'heading' | 'table' | 'blank' | 'figureCaption' | 'tableCaption' | 'formTable' | 'ai',
    payload?: string,
  ) => void
}

type CoverVarResolver = ReturnType<typeof createCoverVarResolver>

/** 实值调版富编辑器命令句柄（供工具栏「↵ 换行」「展开为纯文本」与顶栏「+ 插入 ▾」在真实光标处精准操作） */
export interface CoverLiveEditableHandle {
  insertBreakAtCaret: () => void
  insertTokenAtCaret: (token: string) => void
  expandAtCaretToPlainText: () => boolean
  getRawSelection: () => { start: number; end: number } | null
  getRawValue: () => string
  focusAt: (rawOffset: number) => void
}

interface CoverLiveTokenSpan {
  token: CoverLiveToken
  start: number
  end: number
  varIndex: number
}

function buildLiveTokenSpans(raw: string): CoverLiveTokenSpan[] {
  const tokens = tokenizeCoverLiveText(raw)
  const spans: CoverLiveTokenSpan[] = []
  let pos = 0
  let vIdx = 0
  for (const tok of tokens) {
    const len = tok.kind === 'br'
      ? 1
      : (tok.kind === 'var' ? tok.raw.length : tok.text.length)
    spans.push({
      token: tok,
      start: pos,
      end: pos + len,
      varIndex: tok.kind === 'var' ? vIdx : -1,
    })
    if (tok.kind === 'var') vIdx += 1
    pos += len
  }
  return spans
}

function renderLiveTokensIntoEl(el: HTMLElement, raw: string, resolver: CoverVarResolver): void {
  const tokens = tokenizeCoverLiveText(raw)
  el.textContent = ''
  const appendAnchor = (): void => { el.appendChild(document.createTextNode('\u200b')) }
  if (tokens.length === 0) {
    appendAnchor()
    return
  }
  let varIdx = 0
  for (const tok of tokens) {
    if (tok.kind === 'var') {
      if (el.lastChild == null || el.lastChild.nodeType !== Node.TEXT_NODE) appendAnchor()
      const sp = document.createElement('span')
      const val = resolver.resolveVar(tok.key, tok.fallback)
      const filled = resolver.isVarFilled(tok.key, tok.fallback)
      const lbl = resolver.getLabel(tok.key)
      sp.className = 'sw-cov-livevar' + (filled ? '' : ' is-missing')
      sp.setAttribute('contenteditable', 'false')
      sp.setAttribute('data-var-raw', tok.raw)
      sp.setAttribute('data-var-key', tok.key)
      if (tok.fallback !== undefined) sp.setAttribute('data-var-fb', tok.fallback)
      sp.setAttribute('data-var-idx', String(varIdx))
      sp.title = `${lbl} · ${tok.raw}（实值调版保护变量；右键或点工具栏「展开为纯文本」可转为可编辑文字）`
      sp.textContent = val
      el.appendChild(sp)
      varIdx += 1
    } else if (tok.kind === 'br') {
      el.appendChild(document.createElement('br'))
    } else {
      el.appendChild(document.createTextNode(tok.text))
    }
  }
  if (el.lastChild != null && el.lastChild.nodeType !== Node.TEXT_NODE) {
    appendAnchor()
  }
}

function readDomToLiveTokens(container: HTMLElement): CoverLiveToken[] {
  const tokens: CoverLiveToken[] = []
  const pushText = (s: string): void => {
    const clean = s.replace(/\u200b/g, '').replace(/\u00a0/g, ' ')
    if (clean === '') return
    const prev = tokens[tokens.length - 1]
    if (prev != null && prev.kind === 'text') prev.text += clean
    else tokens.push({ kind: 'text', text: clean })
  }
  const walk = (parent: Node): void => {
    for (let i = 0; i < parent.childNodes.length; i += 1) {
      const node = parent.childNodes[i]
      if (node.nodeType === Node.TEXT_NODE) {
        pushText(node.nodeValue ?? '')
      } else if (node.nodeType === Node.ELEMENT_NODE) {
        const el = node as HTMLElement
        const rawAttr = el.getAttribute('data-var-raw')
        if (rawAttr != null && rawAttr !== '') {
          const key = el.getAttribute('data-var-key') ?? ''
          const fb = el.hasAttribute('data-var-fb') ? (el.getAttribute('data-var-fb') ?? '') : undefined
          tokens.push({ kind: 'var', raw: rawAttr, key, ...(fb !== undefined ? { fallback: fb } : {}) })
        } else if (el.tagName === 'BR') {
          if (el.getAttribute('data-live-sentinel') !== '1') tokens.push({ kind: 'br' })
        } else if (el.tagName === 'DIV' || el.tagName === 'P') {
          if (tokens.length > 0 && tokens[tokens.length - 1].kind !== 'br') tokens.push({ kind: 'br' })
          if (!(el.childNodes.length === 1 && el.firstChild?.nodeName === 'BR')) walk(el)
        } else {
          walk(el)
        }
      }
    }
  }
  walk(container)
  return tokens
}

function rawLenOfLiveNode(node: Node): number {
  if (node.nodeType === Node.TEXT_NODE) {
    return (node.nodeValue ?? '').replace(/\u200b/g, '').length
  }
  if (node.nodeType === Node.ELEMENT_NODE) {
    const el = node as HTMLElement
    const rawAttr = el.getAttribute('data-var-raw')
    if (rawAttr != null && rawAttr !== '') return rawAttr.length
    if (el.tagName === 'BR') return el.getAttribute('data-live-sentinel') === '1' ? 0 : 1
    let sum = 0
    for (let i = 0; i < node.childNodes.length; i += 1) sum += rawLenOfLiveNode(node.childNodes[i])
    return sum
  }
  return 0
}

function rawOffsetAtDomPoint(container: HTMLElement, targetNode: Node, targetOffset: number): number {
  let offset = 0
  let found = false
  const visit = (node: Node): void => {
    if (found) return
    if (node === targetNode) {
      if (node.nodeType === Node.TEXT_NODE) {
        const s = (node.nodeValue ?? '').slice(0, targetOffset)
        offset += s.replace(/\u200b/g, '').length
      } else {
        const lim = Math.max(0, Math.min(targetOffset, node.childNodes.length))
        for (let i = 0; i < lim; i += 1) offset += rawLenOfLiveNode(node.childNodes[i])
      }
      found = true
      return
    }
    if (node.nodeType === Node.TEXT_NODE) {
      offset += (node.nodeValue ?? '').replace(/\u200b/g, '').length
      return
    }
    if (node.nodeType === Node.ELEMENT_NODE) {
      const el = node as HTMLElement
      const rawAttr = el.getAttribute('data-var-raw')
      if (rawAttr != null && rawAttr !== '') {
        if (el.contains(targetNode)) {
          offset += targetOffset === 0 ? 0 : rawAttr.length
          found = true
          return
        }
        offset += rawAttr.length
        return
      }
      if (el.tagName === 'BR') {
        if (el.getAttribute('data-live-sentinel') !== '1') offset += 1
        return
      }
      for (let i = 0; i < node.childNodes.length; i += 1) {
        visit(node.childNodes[i])
        if (found) return
      }
    }
  }
  visit(container)
  return offset
}

function getDomRawSelection(container: HTMLElement): { start: number; end: number } | null {
  if (typeof window === 'undefined') return null
  const sel = window.getSelection()
  if (sel == null || sel.rangeCount === 0) return null
  const range = sel.getRangeAt(0)
  if (!container.contains(range.startContainer) || !container.contains(range.endContainer)) return null
  const a = rawOffsetAtDomPoint(container, range.startContainer, range.startOffset)
  const b = rawOffsetAtDomPoint(container, range.endContainer, range.endOffset)
  return { start: Math.min(a, b), end: Math.max(a, b) }
}

function setDomCaretAtRawOffset(container: HTMLElement, targetRaw: number): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return
  const sel = window.getSelection()
  if (sel == null) return
  const want = Math.max(0, targetRaw)
  const range = document.createRange()
  let acc = 0
  let placed = false

  for (let i = 0; i < container.childNodes.length; i += 1) {
    const child = container.childNodes[i]
    if (child.nodeType === Node.TEXT_NODE) {
      const v = child.nodeValue ?? ''
      const cleanLen = v.replace(/\u200b/g, '').length
      if (cleanLen === 0 && want === acc) {
        range.setStart(child, v.length)
        range.collapse(true)
        placed = true
        break
      }
      if (cleanLen > 0 && want >= acc && want <= acc + cleanLen) {
        const rel = want - acc
        let seen = 0
        let domIdx = 0
        while (domIdx < v.length && seen < rel) {
          if (v[domIdx] !== '\u200b') seen += 1
          domIdx += 1
        }
        range.setStart(child, domIdx)
        range.collapse(true)
        placed = true
        break
      }
      acc += cleanLen
    } else if (child.nodeType === Node.ELEMENT_NODE) {
      const el = child as HTMLElement
      const rawAttr = el.getAttribute('data-var-raw')
      if (rawAttr != null && rawAttr !== '') {
        if (want <= acc) {
          const prev = container.childNodes[i - 1]
          if (prev != null && prev.nodeType === Node.TEXT_NODE) range.setStart(prev, (prev.nodeValue ?? '').length)
          else range.setStart(container, i)
          range.collapse(true)
          placed = true
          break
        }
        acc += rawAttr.length
      } else if (el.tagName === 'BR') {
        if (want <= acc) {
          range.setStart(container, i)
          range.collapse(true)
          placed = true
          break
        }
        if (el.getAttribute('data-live-sentinel') !== '1') acc += 1
      }
    }
  }

  if (!placed) {
    const last = container.lastChild
    if (last != null && last.nodeType === Node.TEXT_NODE) {
      range.setStart(last, (last.nodeValue ?? '').length)
    } else {
      range.setStart(container, container.childNodes.length)
    }
    range.collapse(true)
  }
  try {
    sel.removeAllRanges()
    sel.addRange(range)
  } catch { /* ignore */ }
}

/** 渲染非活动态实值段落/标题/题注：普通文字支持行内富文本，变量以保护 span 呈现（静止无边框，悬停显淡蓝虚线下划线） */
function renderLiveRichDisplay(raw: string, resolver: CoverVarResolver): unknown {
  const tokens = tokenizeCoverLiveText(raw)
  if (tokens.length === 0) return '\u00a0'
  const nodes: unknown[] = tokens.map((tok, i) => {
    if (tok.kind === 'br') return h('br', { key: 'br-' + String(i) })
    if (tok.kind === 'text') return h('span', { key: 't-' + String(i) }, renderInlineRich(tok.text))
    const val = resolver.resolveVar(tok.key, tok.fallback)
    const filled = resolver.isVarFilled(tok.key, tok.fallback)
    const lbl = resolver.getLabel(tok.key)
    return h('span', {
      key: 'v-' + String(i),
      className: 'sw-cov-livevar' + (filled ? '' : ' is-missing'),
      title: `${lbl} · ${tok.raw}（实值调版保护变量；点击该段后可右键或点「展开为纯文本」转为可编辑文字）`,
    }, val)
  })
  if (tokens[tokens.length - 1]?.kind === 'br') {
    nodes.push('\u00a0')
  }
  return nodes
}

/** 实值调版变量原子块富编辑器：受控 contentEditable，支持真光标/真换行/真删行、变量原子保护与右键转纯文本 */
function CoverLiveEditable(props: {
  value: string
  resolver: CoverVarResolver
  inline?: boolean
  readOnly?: boolean
  style?: Record<string, string | number>
  initialCaret?: 'start' | 'end' | number
  handleRef?: (handle: CoverLiveEditableHandle | null) => void
  onCaretChange?: (sel: { start: number; end: number }) => void
  onSplitAtCaret?: (start: number, end: number) => void
  onMergeWithPrev?: () => void
  onDeleteEmpty?: () => void
  onChange: (next: string) => void
  onCommit: () => void
  onToast?: (msg: string) => void
  onToggleBold?: () => void
  onToggleItalic?: () => void
  onClearBlockFormat?: () => void
  onSetAlign?: (align: CoverBlockAlign) => void
  allowJustify?: boolean
  onStepFontSize?: (delta: 1 | -1) => void
}): unknown {
  const elRef = useRef<HTMLDivElement | null>(null)
  const lastEmittedRef = useRef<string | null>(null)
  const lastResolvedSigRef = useRef<string>('')
  const isComposingRef = useRef(false)
  const pendingCaretRef = useRef<number | null>(null)
  const lastSelRef = useRef<{ start: number; end: number }>({ start: props.value.length, end: props.value.length })
  const lastVarIdxRef = useRef<number | null>(null)
  const propsRef = useRef(props)
  propsRef.current = props
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number; varIdx: number; raw: string; label: string } | null>(null)

  const resolvedSig = useMemo(() => {
    const tokens = tokenizeCoverLiveText(props.value)
    return tokens
      .filter((t): t is Extract<CoverLiveToken, { kind: 'var' }> => t.kind === 'var')
      .map((t) => `${t.raw}=${props.resolver.resolveVar(t.key, t.fallback)}`)
      .join('\u0001')
  }, [props.value, props.resolver])

  const syncSel = (): { start: number; end: number } | null => {
    const el = elRef.current
    if (el == null) return null
    const sel = getDomRawSelection(el)
    if (sel != null) {
      lastSelRef.current = sel
      propsRef.current.onCaretChange?.(sel)
    }
    return sel
  }

  const computeResolvedSig = (raw: string): string => tokenizeCoverLiveText(raw)
    .filter((t): t is Extract<CoverLiveToken, { kind: 'var' }> => t.kind === 'var')
    .map((t) => `${t.raw}=${propsRef.current.resolver.resolveVar(t.key, t.fallback)}`)
    .join('\u0001')

  const applyRawEdit = (nextRaw: string, nextCaret: number): void => {
    const el = elRef.current
    const clamped = Math.max(0, Math.min(nextCaret, nextRaw.length))
    pendingCaretRef.current = clamped
    lastSelRef.current = { start: clamped, end: clamped }
    propsRef.current.onCaretChange?.({ start: clamped, end: clamped })
    if (el != null) {
      renderLiveTokensIntoEl(el, nextRaw, propsRef.current.resolver)
      lastEmittedRef.current = nextRaw
      lastResolvedSigRef.current = computeResolvedSig(nextRaw)
      el.focus({ preventScroll: true })
      setDomCaretAtRawOffset(el, clamped)
      pendingCaretRef.current = null
    }
    propsRef.current.onChange(nextRaw)
  }

  const expandVarByIndex = (varIdx: number): boolean => {
    const curRaw = elRef.current != null ? serializeLiveTokensToMd(readDomToLiveTokens(elRef.current)) : propsRef.current.value
    const spans = buildLiveTokenSpans(curRaw)
    let targetSpan: CoverLiveTokenSpan | null = null
    if (varIdx >= 0) {
      targetSpan = spans.find((s) => s.varIndex === varIdx) ?? null
    }
    const res = expandCoverVarToPlainText(curRaw, varIdx, propsRef.current.resolver.resolveVar)
    if (!res.changed) return false
    const nextCaret = targetSpan != null && targetSpan.token.kind === 'var'
      ? targetSpan.start + propsRef.current.resolver.resolveVar(targetSpan.token.key, targetSpan.token.fallback).length
      : res.text.length
    applyRawEdit(res.text, nextCaret)
    propsRef.current.onToast?.('已转为当前项目纯文本，可在任意字间换行')
    return true
  }

  const pickAdjacentVarIndex = (raw: string, caretPos: number): number => {
    const spans = buildLiveTokenSpans(raw)
    const varSpans = spans.filter((s) => s.varIndex >= 0)
    if (varSpans.length === 0) return -1
    if (varSpans.length === 1) return varSpans[0].varIndex
    const hitBefore = varSpans.find((s) => s.end === caretPos)
    if (hitBefore != null) return hitBefore.varIndex
    const hitAfter = varSpans.find((s) => s.start === caretPos)
    if (hitAfter != null) return hitAfter.varIndex
    const hitInside = varSpans.find((s) => caretPos > s.start && caretPos < s.end)
    if (hitInside != null) return hitInside.varIndex
    if (lastVarIdxRef.current != null && varSpans.some((s) => s.varIndex === lastVarIdxRef.current)) {
      return lastVarIdxRef.current
    }
    return -1
  }

  useLayoutEffect(() => {
    const el = elRef.current
    if (el == null) return
    if (lastEmittedRef.current === props.value && lastResolvedSigRef.current === resolvedSig) return
    const wasFocused = typeof document !== 'undefined' && document.activeElement === el
    const saved = wasFocused ? (getDomRawSelection(el)?.start ?? lastSelRef.current.start) : null
    renderLiveTokensIntoEl(el, props.value, props.resolver)
    lastEmittedRef.current = props.value
    lastResolvedSigRef.current = resolvedSig
    if (pendingCaretRef.current != null) {
      const pos = Math.max(0, Math.min(pendingCaretRef.current, props.value.length))
      pendingCaretRef.current = null
      el.focus({ preventScroll: true })
      setDomCaretAtRawOffset(el, pos)
    } else if (wasFocused && saved != null) {
      setDomCaretAtRawOffset(el, Math.max(0, Math.min(saved, props.value.length)))
    }
  }, [props.value, resolvedSig, props.resolver])

  useEffect(() => {
    const el = elRef.current
    if (el == null) return
    el.focus({ preventScroll: true })
    const pos = typeof props.initialCaret === 'number'
      ? Math.max(0, Math.min(props.initialCaret, props.value.length))
      : (props.initialCaret === 'start' ? 0 : props.value.length)
    setDomCaretAtRawOffset(el, pos)
    lastSelRef.current = { start: pos, end: pos }
    propsRef.current.onCaretChange?.({ start: pos, end: pos })
  }, [])

  useEffect(() => {
    const handle: CoverLiveEditableHandle = {
      insertBreakAtCaret: () => {
        if (propsRef.current.readOnly === true) return
        const el = elRef.current
        const curRaw = el != null ? serializeLiveTokensToMd(readDomToLiveTokens(el)) : propsRef.current.value
        const sel = (el != null ? getDomRawSelection(el) : null) ?? lastSelRef.current
        const s = Math.max(0, Math.min(sel.start, curRaw.length))
        const e = Math.max(s, Math.min(sel.end, curRaw.length))
        applyRawEdit(curRaw.slice(0, s) + '\n' + curRaw.slice(e), s + 1)
      },
      insertTokenAtCaret: (token: string) => {
        if (propsRef.current.readOnly === true) return
        const el = elRef.current
        const curRaw = el != null ? serializeLiveTokensToMd(readDomToLiveTokens(el)) : propsRef.current.value
        const sel = (el != null ? getDomRawSelection(el) : null) ?? lastSelRef.current
        const s = Math.max(0, Math.min(sel.start, curRaw.length))
        const e = Math.max(s, Math.min(sel.end, curRaw.length))
        const ins = insertTokenAtCaret(curRaw, s, e, token)
        applyRawEdit(ins.text, ins.caret)
      },
      expandAtCaretToPlainText: () => {
        if (propsRef.current.readOnly === true) return false
        const el = elRef.current
        const curRaw = el != null ? serializeLiveTokensToMd(readDomToLiveTokens(el)) : propsRef.current.value
        const sel = (el != null ? getDomRawSelection(el) : null) ?? lastSelRef.current
        const targetIdx = pickAdjacentVarIndex(curRaw, sel.start)
        return expandVarByIndex(targetIdx)
      },
      getRawSelection: () => {
        const el = elRef.current
        return (el != null ? getDomRawSelection(el) : null) ?? lastSelRef.current
      },
      getRawValue: () => (elRef.current != null ? serializeLiveTokensToMd(readDomToLiveTokens(elRef.current)) : propsRef.current.value),
      focusAt: (rawOffset: number) => {
        const el = elRef.current
        if (el == null) return
        el.focus({ preventScroll: true })
        setDomCaretAtRawOffset(el, rawOffset)
        syncSel()
      },
    }
    propsRef.current.handleRef?.(handle)
    return () => { propsRef.current.handleRef?.(null) }
  }, [])

  useEffect(() => {
    if (ctxMenu == null) return
    const close = (): void => setCtxMenu(null)
    const onKey = (e: KeyboardEvent): void => { if (e.key === 'Escape') setCtxMenu(null) }
    window.addEventListener('mousedown', close)
    window.addEventListener('scroll', close, true)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('mousedown', close)
      window.removeEventListener('scroll', close, true)
      window.removeEventListener('keydown', onKey)
    }
  }, [ctxMenu])

  const menuPortal = ctxMenu != null && typeof document !== 'undefined'
    ? createPortal(
      h('div', {
        className: 'sw-cov-varctx',
        style: {
          left: String(Math.min(ctxMenu.x, Math.max(12, window.innerWidth - 220))) + 'px',
          top: String(Math.min(ctxMenu.y, Math.max(12, window.innerHeight - 120))) + 'px',
        },
        onMouseDown: (e: MouseEvent) => e.stopPropagation(),
        onClick: (e: MouseEvent) => e.stopPropagation(),
      },
        h('div', { className: 'sw-cov-varctx-hd' },
          h('strong', null, ctxMenu.label),
          ctxMenu.raw,
        ),
        h('button', {
          type: 'button',
          className: 'sw-cov-varctx-btn',
          onClick: () => {
            const idx = ctxMenu.varIdx
            setCtxMenu(null)
            expandVarByIndex(idx)
          },
        }, '转为可编辑文字（支持任意字间换行）'),
      ),
      document.body,
    )
    : null

  return h('div', { style: props.inline === true ? { display: 'inline' } : undefined },
    h('div', {
      ref: elRef,
      className: 'sw-covline sw-cov-liveedit' + (props.inline === true ? ' is-inline' : ''),
      contentEditable: props.readOnly !== true,
      suppressContentEditableWarning: true,
      spellCheck: false,
      style: props.style,
      onCompositionStart: () => { isComposingRef.current = true },
      onCompositionEnd: () => {
        isComposingRef.current = false
        const el = elRef.current
        if (el == null) return
        const nextRaw = serializeLiveTokensToMd(readDomToLiveTokens(el))
        lastEmittedRef.current = nextRaw
        lastResolvedSigRef.current = computeResolvedSig(nextRaw)
        syncSel()
        if (nextRaw !== propsRef.current.value) propsRef.current.onChange(nextRaw)
      },
      onInput: () => {
        if (isComposingRef.current) return
        const el = elRef.current
        if (el == null) return
        const nextRaw = serializeLiveTokensToMd(readDomToLiveTokens(el))
        lastEmittedRef.current = nextRaw
        lastResolvedSigRef.current = computeResolvedSig(nextRaw)
        syncSel()
        if (nextRaw !== propsRef.current.value) propsRef.current.onChange(nextRaw)
      },
      onMouseUp: () => { syncSel() },
      onKeyUp: () => { syncSel() },
      onFocus: () => { syncSel() },
      onClick: (e: MouseEvent) => {
        const el = elRef.current
        if (el == null) return
        const target = e.target as HTMLElement | null
        const varEl = target?.closest?.('.sw-cov-livevar') as HTMLElement | null
        if (varEl != null && el.contains(varEl)) {
          const idxAttr = Number(varEl.getAttribute('data-var-idx'))
          if (Number.isInteger(idxAttr) && idxAttr >= 0) lastVarIdxRef.current = idxAttr
          const winSel = typeof window !== 'undefined' ? window.getSelection() : null
          if (winSel == null || winSel.isCollapsed) {
            const curRaw = serializeLiveTokensToMd(readDomToLiveTokens(el))
            const span = buildLiveTokenSpans(curRaw).find((s) => s.varIndex === idxAttr)
            if (span != null) {
              const rect = varEl.getBoundingClientRect()
              const snapPos = e.clientX < rect.left + rect.width / 2 ? span.start : span.end
              setDomCaretAtRawOffset(el, snapPos)
            }
          }
        }
        syncSel()
      },
      onContextMenu: (e: MouseEvent) => {
        const el = elRef.current
        const target = e.target as HTMLElement | null
        const varEl = target?.closest?.('.sw-cov-livevar') as HTMLElement | null
        if (el == null || varEl == null || !el.contains(varEl) || propsRef.current.readOnly === true) return
        const idxAttr = Number(varEl.getAttribute('data-var-idx'))
        const rawAttr = varEl.getAttribute('data-var-raw') ?? ''
        const keyAttr = varEl.getAttribute('data-var-key') ?? ''
        if (!Number.isInteger(idxAttr) || idxAttr < 0 || rawAttr === '') return
        e.preventDefault()
        e.stopPropagation()
        lastVarIdxRef.current = idxAttr
        setCtxMenu({
          x: e.clientX,
          y: e.clientY,
          varIdx: idxAttr,
          raw: rawAttr,
          label: propsRef.current.resolver.getLabel(keyAttr),
        })
      },
      onPaste: (e: ClipboardEvent) => {
        if (propsRef.current.readOnly === true) return
        e.preventDefault()
        const pasted = (e.clipboardData?.getData('text/plain') ?? '').replace(/\r\n?/g, '\n')
        const el = elRef.current
        const curRaw = el != null ? serializeLiveTokensToMd(readDomToLiveTokens(el)) : propsRef.current.value
        const sel = (el != null ? getDomRawSelection(el) : null) ?? lastSelRef.current
        const s = Math.max(0, Math.min(sel.start, curRaw.length))
        const end = Math.max(s, Math.min(sel.end, curRaw.length))
        applyRawEdit(curRaw.slice(0, s) + pasted + curRaw.slice(end), s + pasted.length)
      },
      onKeyDown: (e: KeyboardEvent) => {
        if (isImeComposing(e, isComposingRef.current)) return
        const k = shortcutKeyOf(e)
        if (k === 'escape') {
          e.preventDefault()
          if (ctxMenu != null) setCtxMenu(null)
          else propsRef.current.onCommit()
          return
        }
        const el = elRef.current
        if (el == null) return
        const curRaw = serializeLiveTokensToMd(readDomToLiveTokens(el))
        const sel = getDomRawSelection(el) ?? lastSelRef.current
        const s = Math.max(0, Math.min(sel.start, curRaw.length))
        const end = Math.max(s, Math.min(sel.end, curRaw.length))

        if (k === 'enter') {
          e.preventDefault()
          if (propsRef.current.readOnly === true) return
          if (e.shiftKey || propsRef.current.onSplitAtCaret == null) {
            applyRawEdit(curRaw.slice(0, s) + '\n' + curRaw.slice(end), s + 1)
          } else {
            propsRef.current.onSplitAtCaret(s, end)
          }
          return
        }

        if (k === 'backspace' && !e.ctrlKey && !e.metaKey && !e.altKey) {
          if (propsRef.current.readOnly === true) { e.preventDefault(); return }
          if (s < end) {
            e.preventDefault()
            applyRawEdit(curRaw.slice(0, s) + curRaw.slice(end), s)
            return
          }
          if (s === 0) {
            e.preventDefault()
            propsRef.current.onMergeWithPrev?.()
            return
          }
          const spans = buildLiveTokenSpans(curRaw)
          const prevSpan = spans.find((sp) => sp.end === s)
          if (prevSpan != null && (prevSpan.token.kind === 'var' || prevSpan.token.kind === 'br')) {
            e.preventDefault()
            applyRawEdit(curRaw.slice(0, prevSpan.start) + curRaw.slice(s), prevSpan.start)
            return
          }
          // 若当前 DOM 光标前面仅剩零宽锚点或跨节点边界，拦截并精准删除前一个逻辑字符，避免空按一次 Backspace
          const winSel = typeof window !== 'undefined' ? window.getSelection() : null
          const rng = winSel != null && winSel.rangeCount > 0 ? winSel.getRangeAt(0) : null
          const needsManual = rng == null
            || rng.startContainer.nodeType !== Node.TEXT_NODE
            || (rng.startContainer.nodeValue ?? '').slice(0, rng.startOffset).replace(/\u200b/g, '').length === 0
          if (needsManual) {
            e.preventDefault()
            const chars = Array.from(curRaw.slice(0, s))
            const delLen = chars.length > 0 ? chars[chars.length - 1].length : 1
            const nextPos = Math.max(0, s - delLen)
            applyRawEdit(curRaw.slice(0, nextPos) + curRaw.slice(s), nextPos)
            return
          }
          return
        }

        if (k === 'delete' && !e.ctrlKey && !e.metaKey && !e.altKey) {
          if (propsRef.current.readOnly === true) { e.preventDefault(); return }
          if (s < end) {
            e.preventDefault()
            applyRawEdit(curRaw.slice(0, s) + curRaw.slice(end), s)
            return
          }
          if (s >= curRaw.length) {
            e.preventDefault()
            if (curRaw === '') propsRef.current.onDeleteEmpty?.()
            return
          }
          const spans = buildLiveTokenSpans(curRaw)
          const nextSpan = spans.find((sp) => sp.start === s)
          if (nextSpan != null && (nextSpan.token.kind === 'var' || nextSpan.token.kind === 'br')) {
            e.preventDefault()
            applyRawEdit(curRaw.slice(0, s) + curRaw.slice(nextSpan.end), s)
            return
          }
          const winSel = typeof window !== 'undefined' ? window.getSelection() : null
          const rng = winSel != null && winSel.rangeCount > 0 ? winSel.getRangeAt(0) : null
          const needsManual = rng == null
            || rng.startContainer.nodeType !== Node.TEXT_NODE
            || (rng.startContainer.nodeValue ?? '').slice(rng.startOffset).replace(/\u200b/g, '').length === 0
          if (needsManual) {
            e.preventDefault()
            const chars = Array.from(curRaw.slice(s))
            const delLen = chars.length > 0 ? chars[0].length : 1
            applyRawEdit(curRaw.slice(0, s) + curRaw.slice(s + delLen), s)
            return
          }
          return
        }

        if ((k === 'arrowleft' || k === 'arrowright') && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey && s === end) {
          const spans = buildLiveTokenSpans(curRaw)
          if (k === 'arrowleft') {
            const prevVar = spans.find((sp) => sp.token.kind === 'var' && sp.end === s)
            if (prevVar != null) {
              e.preventDefault()
              setDomCaretAtRawOffset(el, prevVar.start)
              syncSel()
              return
            }
          } else {
            const nextVar = spans.find((sp) => sp.token.kind === 'var' && sp.start === s)
            if (nextVar != null) {
              e.preventDefault()
              setDomCaretAtRawOffset(el, nextVar.end)
              syncSel()
              return
            }
          }
        }

        if (!isModKey(e)) return
        if (!e.shiftKey && k === 'b') {
          e.preventDefault()
          propsRef.current.onToggleBold?.()
          return
        }
        if (!e.shiftKey && k === 'i') {
          e.preventDefault()
          propsRef.current.onToggleItalic?.()
          return
        }
        if (!e.shiftKey && k === '\\') {
          e.preventDefault()
          propsRef.current.onClearBlockFormat?.()
          return
        }
        if (!e.shiftKey && propsRef.current.onSetAlign != null) {
          if (k === 'l') { e.preventDefault(); propsRef.current.onSetAlign('left'); return }
          if (k === 'e') { e.preventDefault(); propsRef.current.onSetAlign('center'); return }
          if (k === 'r') { e.preventDefault(); propsRef.current.onSetAlign('right'); return }
          if (k === 'j' && propsRef.current.allowJustify === true) { e.preventDefault(); propsRef.current.onSetAlign('both'); return }
        }
        if (!e.shiftKey && propsRef.current.onStepFontSize != null) {
          if (k === ']') { e.preventDefault(); propsRef.current.onStepFontSize(1); return }
          if (k === '[') { e.preventDefault(); propsRef.current.onStepFontSize(-1); return }
        }
      },
    }),
    menuPortal,
  )
}

/** 封面多行自适应透明编辑框：支持 Shift+Enter 段内软换行、Enter 拆段继承同样式、Esc 退出与全站统一快捷键 */
function CoverAutoTextarea(props: {
  value: string
  placeholder?: string
  style?: Record<string, string | number>
  multiline?: boolean
  readOnly?: boolean
  initialCaret?: 'start' | 'end' | number
  textareaRef?: (el: HTMLTextAreaElement | null) => void
  onCaretChange?: (sel: { start: number; end: number }) => void
  onSplitAtCaret?: (start: number, end: number) => void
  onMergeWithPrev?: () => void
  onDeleteEmpty?: () => void
  onChange: (next: string) => void
  onCommit: () => void
  onToggleBold?: () => void
  onToggleItalic?: () => void
  onClearBlockFormat?: () => void
  onSetAlign?: (align: CoverBlockAlign) => void
  allowJustify?: boolean
  onStepFontSize?: (delta: 1 | -1) => void
}): unknown {
  const ref = useRef<HTMLTextAreaElement | null>(null)
  const syncHeight = (): void => {
    const el = ref.current
    if (el == null) return
    el.style.height = 'auto'
    el.style.height = String(el.scrollHeight) + 'px'
  }
  const syncCaret = (el: HTMLTextAreaElement | null): void => {
    if (el == null) return
    if (typeof el.selectionStart === 'number' && typeof el.selectionEnd === 'number') {
      props.onCaretChange?.({ start: el.selectionStart, end: el.selectionEnd })
    }
  }
  useLayoutEffect(() => {
    syncHeight()
  }, [props.value, props.style])
  useEffect(() => {
    const el = ref.current
    if (el == null) return
    el.focus({ preventScroll: true })
    const pos = typeof props.initialCaret === 'number'
      ? Math.max(0, Math.min(props.initialCaret, el.value.length))
      : (props.initialCaret === 'start' ? 0 : el.value.length)
    el.setSelectionRange(pos, pos)
    props.onCaretChange?.({ start: pos, end: pos })
    syncHeight()
  }, [])
  const applyWrap = (prefix: string, suffix: string = prefix): void => {
    const el = ref.current
    if (el == null || props.readOnly === true) return
    const res = toggleTextareaWrap(el.value, el.selectionStart ?? 0, el.selectionEnd ?? 0, prefix, suffix)
    props.onChange(res.value.replace(/\r\n?/g, '\n'))
    props.onCaretChange?.({ start: res.start, end: res.end })
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => {
        if (ref.current != null) ref.current.setSelectionRange(res.start, res.end)
      })
    }
  }
  return h('textarea', {
    ref: (el: HTMLTextAreaElement | null) => {
      ref.current = el
      props.textareaRef?.(el)
    },
    rows: 1,
    className: 'sw-cov-edarea',
    spellCheck: false,
    value: props.value,
    placeholder: props.placeholder,
    readOnly: props.readOnly === true,
    style: props.style,
    onSelect: (e: { target: HTMLTextAreaElement }) => syncCaret(e.target),
    onClick: (e: { target: HTMLTextAreaElement }) => syncCaret(e.target),
    onKeyUp: (e: { target: HTMLTextAreaElement }) => syncCaret(e.target),
    onChange: (e: { target: HTMLTextAreaElement }) => {
      syncHeight()
      syncCaret(e.target)
      props.onChange(e.target.value.replace(/\r\n?/g, '\n'))
    },
    onKeyDown: (e: KeyboardEvent) => {
      if (isImeComposing(e)) return
      const k = shortcutKeyOf(e)
      if (k === 'escape') {
        e.preventDefault()
        props.onCommit()
        return
      }
      if (props.multiline !== true && k === 'backspace' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        const el = ref.current
        if (el != null && props.readOnly !== true && (el.selectionStart ?? 0) === 0 && (el.selectionEnd ?? 0) === 0 && props.onMergeWithPrev != null) {
          e.preventDefault()
          props.onMergeWithPrev()
          return
        }
      }
      if (props.multiline !== true && k === 'delete' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        const el = ref.current
        if (el != null && props.readOnly !== true && el.value === '' && props.onDeleteEmpty != null) {
          e.preventDefault()
          props.onDeleteEmpty()
          return
        }
      }
      if (props.multiline !== true && k === 'enter') {
        e.preventDefault()
        const el = ref.current
        if (el == null || props.readOnly === true) {
          props.onCommit()
          return
        }
        const s = el.selectionStart ?? el.value.length
        const end = el.selectionEnd ?? el.value.length
        if (e.shiftKey) {
          // Shift+Enter：段内光标处插入软换行 \n
          const ins = insertTokenAtCaret(el.value, s, end, '\n')
          props.onChange(ins.text)
          props.onCaretChange?.({ start: ins.caret, end: ins.caret })
          if (typeof requestAnimationFrame === 'function') {
            requestAnimationFrame(() => {
              if (ref.current != null) {
                ref.current.focus({ preventScroll: true })
                ref.current.setSelectionRange(ins.caret, ins.caret)
                syncHeight()
              }
            })
          }
          return
        }
        // Enter：若支持拆段则在光标处拆为同样式新段落，否则提交退出
        if (props.onSplitAtCaret != null) {
          props.onSplitAtCaret(s, end)
          return
        }
        props.onCommit()
        return
      }
      if (!isModKey(e)) return
      const el = ref.current
      const hasSel = el != null && (el.selectionStart ?? 0) < (el.selectionEnd ?? 0)
      if (!e.shiftKey && k === 'b') {
        e.preventDefault()
        if (hasSel) applyWrap('**')
        else if (props.onToggleBold != null) props.onToggleBold()
        else applyWrap('**')
        return
      }
      if (!e.shiftKey && k === 'i') {
        e.preventDefault()
        if (hasSel) applyWrap('*')
        else if (props.onToggleItalic != null) props.onToggleItalic()
        else applyWrap('*')
        return
      }
      if (!e.shiftKey && k === 'u') {
        e.preventDefault()
        applyWrap('<u>', '</u>')
        return
      }
      if (e.shiftKey && k === 'x') {
        e.preventDefault()
        applyWrap('~~')
        return
      }
      if (!e.shiftKey && k === '\\') {
        e.preventDefault()
        if (hasSel && el != null && props.readOnly !== true) {
          const s = el.selectionStart ?? 0
          const end = el.selectionEnd ?? 0
          const cleaned = stripInlineMarkdownFormatting(el.value.slice(s, end))
          const next = el.value.slice(0, s) + cleaned + el.value.slice(end)
          props.onChange(props.multiline === true ? next : next.replace(/\r?\n/g, ' '))
          if (typeof requestAnimationFrame === 'function') {
            requestAnimationFrame(() => {
              if (ref.current != null) ref.current.setSelectionRange(s, s + cleaned.length)
            })
          }
        } else if (props.onClearBlockFormat != null) {
          props.onClearBlockFormat()
        }
        return
      }
      if (!e.shiftKey && props.onSetAlign != null) {
        if (k === 'l') { e.preventDefault(); props.onSetAlign('left'); return }
        if (k === 'e') { e.preventDefault(); props.onSetAlign('center'); return }
        if (k === 'r') { e.preventDefault(); props.onSetAlign('right'); return }
        if (k === 'j' && props.allowJustify === true) { e.preventDefault(); props.onSetAlign('both'); return }
      }
      if (!e.shiftKey && props.onStepFontSize != null) {
        if (k === ']') { e.preventDefault(); props.onStepFontSize(1); return }
        if (k === '[') { e.preventDefault(); props.onStepFontSize(-1); return }
      }
    },
  })
}

function CoverInteractivePage(props: {
  page: InteractivePage
  pageIndex: number
  totalPages: number
  deskW: number
  deskH: number
  fitMode: 'page' | 'width'
  md: string
  allBlocks: CoverBlock[]
  splitOriginRef: { current: CoverSplitOriginRecord[] }
  activeId: string | null
  initialCaretRef: { current: 'start' | 'end' | number }
  activeTextAreaRef: { current: HTMLTextAreaElement | null }
  activeTextSelRef: { current: { blockId: string; start: number; end: number } | null }
  activeLiveEditRef: { current: CoverLiveEditableHandle | null }
  activeLiveSelRef: { current: { blockId: string; start: number; end: number } | null }
  activeTableCmdRef: { current: UnifiedTableGridHandle | null }
  isLiveMode: boolean
  varResolver: CoverVarResolver
  onToast: (msg: string) => void
  onBlockContextMenu: (e: MouseEvent, block: CoverBlock, pageLandscape: boolean) => void
  onSelect: (id: string | null, initialCaret?: 'start' | 'end' | number, skipEmptyNormalize?: boolean) => void
  onChange: (nextMd: string) => void
  onEditTable: (block: CoverTableBlock) => void
  imageUrls: Map<string, string>
  tableHintMap: Map<string, CoverPreviewLineLite>
  format?: DocFormatRecord | null
  formCatalog?: ProjectFormCatalogLite | null
  renderMode?: 'values' | 'placeholder'
  chapters?: CoverChapterOptionLite[]
  aiSlotValues?: Record<string, string>
  aiGeneratingKeys?: string[]
  enableAiBlock?: boolean
  onRegenerateAiSlot?: (slot: { key: string; prompt: string; deps: string[] }) => void
  onUpdateAiSlotValue?: (key: string, value: string) => void
  toolbarPortalTarget?: HTMLElement | null
}): unknown {
  const landscape = props.page.orientation === 'landscape'
  const paperWCm = landscape ? COVER_A4_H_CM : COVER_A4_W_CM
  const paperHCm = landscape ? COVER_A4_W_CM : COVER_A4_H_CM
  const fallbackW = landscape ? COVER_A4_FALLBACK_H_PX : COVER_A4_FALLBACK_W_PX
  const fallbackH = landscape ? COVER_A4_FALLBACK_W_PX : COVER_A4_FALLBACK_H_PX
  const mTop = props.page.margins.top
  const mBot = props.page.margins.bottom
  const mLeft = props.page.margins.left
  const mRight = props.page.margins.right
  const contentWidthCm = Math.max(4, Number((paperWCm - mLeft - mRight).toFixed(2)))
  const maxImgCm = contentWidthCm

  const pageRef = useRef<HTMLDivElement | null>(null)
  const marginsPopRef = useRef<HTMLDivElement | null>(null)
  const [rawSize, setRawSize] = useState<{ w: number; h: number }>({
    w: fallbackW,
    h: fallbackH,
  })
  const [dragBlockId, setDragBlockId] = useState<string | null>(null)
  const [dragOverId, setDragOverId] = useState<string | null>(null)
  const [aiConfigOpenId, setAiConfigOpenId] = useState<string | null>(null)
  const [aiDepQuery, setAiDepQuery] = useState('')
  const [marginsOpen, setMarginsOpen] = useState(false)
  const [marginDraft, setMarginDraft] = useState<{ top: string; bottom: string; left: string; right: string }>(() => ({
    top: String(mTop),
    bottom: String(mBot),
    left: String(mLeft),
    right: String(mRight),
  }))
  const fltBarRef = useRef<HTMLDivElement | null>(null)
  const useRibbonPortal = props.toolbarPortalTarget != null
  const barClamp = useFloatingBarClamp(fltBarRef, props.activeId, { disabled: useRibbonPortal })
  const covBarCls = 'sw-flt-bar sw-cov-edbar' + (barClamp.flipBelow ? ' flip-below' : '')
  const covBarStyle = { '--sw-bar-shift': String(barClamp.shiftX) + 'px' } as Record<string, string>

  useEffect(() => {
    setAiConfigOpenId(null)
    setAiDepQuery('')
  }, [props.activeId])

  useEffect(() => {
    if (props.activeId == null || typeof document === 'undefined') return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        props.onSelect(null)
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [props.activeId, props.onSelect])

  const measurePage = (): void => {
    const el = pageRef.current
    if (el == null) return
    const w = el.offsetWidth
    const hPx = el.offsetHeight
    if (w <= 0 || hPx <= 0) return
    setRawSize((prev) => (prev.w === w && prev.h === hPx ? prev : { w, h: hPx }))
  }

  useEffect(() => {
    setMarginDraft({
      top: String(mTop),
      bottom: String(mBot),
      left: String(mLeft),
      right: String(mRight),
    })
  }, [mTop, mBot, mLeft, mRight])

  useEffect(() => {
    if (!marginsOpen || typeof document === 'undefined') return
    const onDown = (e: MouseEvent): void => {
      const t = e.target as Node | null
      if (t != null && marginsPopRef.current?.contains(t)) return
      setMarginsOpen(false)
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setMarginsOpen(false)
    }
    document.addEventListener('mousedown', onDown, true)
    document.addEventListener('keydown', onKey, true)
    return () => {
      document.removeEventListener('mousedown', onDown, true)
      document.removeEventListener('keydown', onKey, true)
    }
  }, [marginsOpen])

  useLayoutEffect(() => {
    measurePage()
  }, [props.page.blocks, props.page.orientation, mTop, mBot, mLeft, mRight, props.activeId])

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
  const scaleByH = props.fitMode === 'page' && props.deskH > 120
    ? (props.deskH - 64) / a4H
    : 1
  const scale = Math.max(0.25, Math.min(1, scaleByW, scaleByH))
  const slotW = Math.round(paperW * scale)
  const slotH = Math.ceil(paperH * scale)
  const overflow = paperH > a4H + COVER_OVERFLOW_TOL_PX
  const estPages = overflow ? Math.max(2, Math.ceil((paperH - COVER_OVERFLOW_TOL_PX) / a4H)) : 1
  const rulers: number[] = []
  if (overflow) {
    for (let k = 1; k < estPages; k += 1) {
      if (Math.round(k * a4H * scale) < slotH - 2) rulers.push(k)
    }
  }

  const resolveImgUrl = (path: string): string => {
    const direct = props.imageUrls.get(path)
    if (direct != null) return direct
    const base = path.replace(/^.*[\\/]/, '')
    return props.imageUrls.get(base) ?? ''
  }

  const updateBlock = (b: CoverBlock, next: CoverBlock): void => {
    props.onChange(replaceCoverBlockSlice(props.md, b, serializeCoverBlock(next)))
  }

  const toggleOrientation = (): void => {
    const nextOrient: CoverBlockOrientation = landscape ? 'portrait' : 'landscape'
    if (props.page.pageBreakBlock != null) {
      updateBlock(props.page.pageBreakBlock, { ...props.page.pageBreakBlock, orientation: nextOrient })
      return
    }
    if (props.page.orientationBlock != null) {
      updateBlock(props.page.orientationBlock, { ...props.page.orientationBlock, orientation: nextOrient })
      return
    }
    const first = props.page.blocks[0]
    const line = '【页面方向】' + (nextOrient === 'landscape' ? '横向' : '纵向')
    if (first != null) props.onChange(insertCoverBlockBefore(props.md, first, line))
    else props.onChange(insertCoverBlockAfter(props.md, null, line))
  }

  const deleteDirectiveBlock = (target: CoverPageBreakBlock | CoverOrientationBlock | CoverMarginsBlock): void => {
    const res = removeCoverDirectiveBlockSmart(props.md, props.allBlocks, target, props.splitOriginRef.current)
    if (res.consumedOriginIdx >= 0) props.splitOriginRef.current.splice(res.consumedOriginIdx, 1)
    props.onChange(res.next)
    props.onSelect(null)
  }

  const applyPageMargins = (next: ResolvedPageMargins): void => {
    const clamped: ResolvedPageMargins = {
      top: clampMarginCm(next.top, mTop),
      bottom: clampMarginCm(next.bottom, mBot),
      left: clampMarginCm(next.left, mLeft),
      right: clampMarginCm(next.right, mRight),
    }
    const line = formatMarginsDirective(clamped)
    if (props.page.marginsBlock != null) {
      props.onChange(replaceCoverBlockSlice(props.md, props.page.marginsBlock, line))
      setMarginsOpen(false)
      return
    }
    const first = props.page.blocks[0]
    const ori = props.page.orientationBlock
    const pb = props.page.pageBreakBlock
    if (ori != null && (first == null || ori.end <= first.start)) {
      props.onChange(insertCoverBlockAfter(props.md, ori, line))
    } else if (pb != null) {
      props.onChange(insertCoverBlockAfter(props.md, pb, line))
    } else if (first != null) {
      props.onChange(insertCoverBlockBefore(props.md, first, line))
    } else {
      props.onChange(insertCoverBlockAfter(props.md, null, line))
    }
    setMarginsOpen(false)
  }

  const resetPageMargins = (): void => {
    if (marginsSame(props.page.inheritedMargins, STD_PAGE_MARGINS)) {
      if (props.page.marginsBlock != null) {
        deleteDirectiveBlock(props.page.marginsBlock)
      }
      setMarginsOpen(false)
      return
    }
    applyPageMargins({ ...STD_PAGE_MARGINS })
  }

  const deletePageBreak = (): void => {
    if (props.page.pageBreakBlock == null) return
    deleteDirectiveBlock(props.page.pageBreakBlock)
  }

  const appendToPage = (lineMd: string): void => {
    const last = props.page.blocks[props.page.blocks.length - 1] ?? props.page.pageBreakBlock ?? null
    props.onChange(insertCoverBlockAfter(props.md, last, lineMd))
  }

  const bgImages = props.page.blocks.filter((b): b is CoverImageBlock => b.kind === 'image' && b.role === 'background')
  const hdrImages = props.page.blocks.filter((b): b is CoverImageBlock => b.kind === 'image' && b.role === 'header')
  const ftrImages = props.page.blocks.filter((b): b is CoverImageBlock => b.kind === 'image' && b.role === 'footer')
  const bodyBlocks = props.page.blocks.filter((b) => !(b.kind === 'image' && (b.role === 'background' || b.role === 'header' || b.role === 'footer')))

  const moveBodyBlockBy = (b: CoverBlock, delta: -1 | 1): void => {
    const idx = bodyBlocks.findIndex((x) => x.id === b.id)
    if (idx < 0) return
    const target = bodyBlocks[idx + delta]
    if (target == null) return
    props.onChange(moveCoverBlock(props.md, b, target, delta < 0 ? 'before' : 'after'))
  }

  const renderMoveButtons = (b: CoverBlock): unknown => {
    const idx = bodyBlocks.findIndex((x) => x.id === b.id)
    if (idx < 0 || bodyBlocks.length <= 1) return null
    return [
      h('button', {
        key: 'mv-up',
        type: 'button',
        className: 'sw-cov-edbtn',
        disabled: idx === 0,
        title: '上移该块',
        onMouseDown: (e: MouseEvent) => e.preventDefault(),
        onClick: (e: MouseEvent) => { e.stopPropagation(); moveBodyBlockBy(b, -1) },
      }, '↑ 上移'),
      h('button', {
        key: 'mv-dn',
        type: 'button',
        className: 'sw-cov-edbtn',
        disabled: idx === bodyBlocks.length - 1,
        title: '下移该块',
        onMouseDown: (e: MouseEvent) => e.preventDefault(),
        onClick: (e: MouseEvent) => { e.stopPropagation(); moveBodyBlockBy(b, 1) },
      }, '↓ 下移'),
    ]
  }

  const renderBlockBar = (ariaLabel: string, children: unknown[]): unknown => {
    if (useRibbonPortal && props.toolbarPortalTarget != null) {
      return createPortal(
        h('div', {
          className: 'sw-ribbon-bar',
          role: 'toolbar',
          'aria-label': ariaLabel,
          onClick: (e: MouseEvent) => e.stopPropagation(),
          onMouseDown: (e: MouseEvent) => e.stopPropagation(),
        }, ...children),
        props.toolbarPortalTarget,
      )
    }
    return h('div', {
      ref: fltBarRef,
      className: covBarCls,
      style: covBarStyle,
      role: 'toolbar',
      'aria-label': ariaLabel,
      onClick: (e: MouseEvent) => e.stopPropagation(),
      onMouseDown: (e: MouseEvent) => e.stopPropagation(),
    }, ...children)
  }

  const nextAiBlockKey = (): string => {
    const used = new Set(
      parseCoverBlocks(props.md)
        .filter((x): x is CoverAiBlock => x.kind === 'ai')
        .map((x) => x.aiKey),
    )
    for (let i = 1; i < 1000; i += 1) {
      const k = 'AI块' + String(i)
      if (!used.has(k)) return k
    }
    return 'AI块' + String(Date.now()).slice(-4)
  }

  type ParaFormatFields = {
    font?: string
    westFont?: string
    size?: number
    bold?: boolean
    italic?: boolean
    color?: string
    align?: CoverBlockAlign
    firstLineIndent?: number
    lineSpacing?: number
    spaceBefore?: number
    spaceAfter?: number
  }

  const renderParaFormatControls = (
    b: ParaFormatFields,
    st: { bold: boolean; italic: boolean; size: number },
    effAlign: CoverBlockAlign,
    onPatch: (patch: Partial<ParaFormatFields>) => void,
  ): unknown[] => {
    const customFont = b.font != null && !COVER_FONT_OPTIONS.includes(b.font) ? b.font : null
    const hasExplicitStyle =
      b.font != null || b.westFont != null || b.size != null || b.bold != null || b.italic != null
      || b.color != null || b.align != null || b.firstLineIndent != null || b.lineSpacing != null
      || b.spaceBefore != null || b.spaceAfter != null
    const preventFocus = (e: MouseEvent): void => { e.preventDefault() }
    const selBtnCls = useRibbonPortal ? 'sw-be-sel' : undefined
    return [
      h(ToolbarSelect, {
        key: 'fmt-font',
        btnClassName: selBtnCls,
        style: { maxWidth: '94px' },
        ariaLabel: '字体',
        title: '选择字体（默认跟随格式库）',
        value: b.font ?? '',
        menuMinWidth: 132,
        options: [
          { value: '', label: '字体:默认' },
          ...(customFont != null ? [{ value: customFont, label: customFont }] : []),
          ...COVER_FONT_OPTIONS.map((fn) => ({ value: fn, label: fn })),
        ],
        onChange: (v) => {
          const t = v.trim()
          onPatch({ font: t !== '' ? t : undefined })
        },
      }),
      h(FontSizeSelect, {
        key: 'fmt-size',
        value: b.size,
        defaultSizePt: st.size,
        options: COVER_SIZE_OPTIONS,
        defaultLabel: '字号:默认',
        compact: useRibbonPortal,
        title: '选择字号（默认跟随格式库，Ctrl+[ / Ctrl+] 步进）',
        onChange: (size) => onPatch({ size }),
      }),
      h('span', { key: 'fmt-sep1', className: 'sw-cov-edsep' }),
      h('button', {
        key: 'fmt-bold',
        type: 'button',
        className: 'sw-cov-edbtn' + (st.bold ? ' on' : ''),
        title: st.bold ? '取消加粗 (Ctrl+B)' : '加粗 (Ctrl+B)',
        style: { fontWeight: 700 },
        onMouseDown: preventFocus,
        onClick: () => onPatch({ bold: !st.bold }),
      }, 'B'),
      h('button', {
        key: 'fmt-italic',
        type: 'button',
        className: 'sw-cov-edbtn' + (st.italic ? ' on' : ''),
        title: st.italic ? '取消斜体 (Ctrl+I)' : '斜体 (Ctrl+I)',
        style: { fontStyle: 'italic' },
        onMouseDown: preventFocus,
        onClick: () => onPatch({ italic: !st.italic }),
      }, 'I'),
      h(FontColorPickerButton, {
        key: 'fmt-color',
        color: b.color,
        btnClassName: 'sw-cov-edbtn',
        title: '设置字体颜色',
        onSelectColor: (hex) => onPatch({ color: hex }),
        onClearColor: () => onPatch({ color: undefined }),
      }),
      h('span', { key: 'fmt-sep2', className: 'sw-cov-edsep' }),
      ...TEXT_ALIGN_OPTIONS.map((opt) => h('button', {
        key: 'fmt-align-' + opt.align,
        type: 'button',
        className: 'sw-cov-edbtn' + (effAlign === opt.align ? ' on' : ''),
        title: opt.title,
        onMouseDown: preventFocus,
        onClick: () => onPatch({ align: opt.align }),
      }, opt.label)),
      h('span', { key: 'fmt-sep3', className: 'sw-cov-edsep' }),
      h(FirstLineIndentSelect, {
        key: 'fmt-indent',
        value: b.firstLineIndent,
        defaultChars: props.format?.body?.firstLineIndent ?? 0,
        className: selBtnCls,
        onChange: (firstLineIndent) => onPatch({ firstLineIndent }),
      }),
      h(LineSpacingSelect, {
        key: 'fmt-ls',
        value: b.lineSpacing,
        className: selBtnCls,
        onChange: (lineSpacing) => onPatch({ lineSpacing }),
      }),
      h('button', {
        key: 'fmt-clear',
        type: 'button',
        className: 'sw-cov-edbtn',
        disabled: !hasExplicitStyle,
        title: '清除格式 (Ctrl+\\，重置为跟随文档格式)',
        onMouseDown: preventFocus,
        onClick: () => onPatch({
          font: undefined,
          westFont: undefined,
          size: undefined,
          bold: undefined,
          italic: undefined,
          color: undefined,
          align: undefined,
          firstLineIndent: undefined,
          lineSpacing: undefined,
          spaceBefore: undefined,
          spaceAfter: undefined,
        }),
      }, '清除格式'),
    ]
  }

  const renderAiBlock = (b: CoverAiBlock): unknown => {
    const active = props.activeId === b.id
    const rawSlotValue = props.aiSlotValues?.[b.aiKey] ?? ''
    const generatedText = rawSlotValue.trim()
    const generating = props.aiGeneratingKeys?.includes(b.aiKey) === true
    const chapters = props.chapters ?? []
    const toggleDep = (depId: string): void => {
      const nextDeps = b.deps.includes(depId) ? b.deps.filter((x) => x !== depId) : [...b.deps, depId]
      updateBlock(b, { ...b, deps: nextDeps })
    }
    const bodyFmt = props.format?.body
    const st = resolveCoverTextStyle(b, bodyFmt)
    const effIndent = st.firstLineIndent != null && Number.isFinite(st.firstLineIndent) ? Math.max(0, st.firstLineIndent) : 0
    const effAlign: CoverBlockAlign = b.align
      ?? (bodyFmt?.align === 'both' || bodyFmt?.align === 'justify' ? 'both' : (bodyFmt?.align ?? 'both'))
    const paraStyle: Record<string, string | number> = {
      fontFamily: cssFontFamily(st.font, st.westFont),
      fontSize: String(st.size) + 'pt',
      fontWeight: st.bold ? 700 : 400,
      ...(st.italic ? { fontStyle: 'italic' } : {}),
      lineHeight: coverWordLineHeight(st.lineSpacing),
      textAlign: effAlign === 'both' ? 'justify' : effAlign,
      textIndent: effIndent > 0 ? String(effIndent) + 'em' : '0',
      marginTop: String(st.spaceBefore) + 'pt',
      marginBottom: String(st.spaceAfter) + 'pt',
      whiteSpace: 'pre-wrap',
      overflowWrap: 'anywhere',
      color: st.color ?? '#111827',
    }
    const configOpen = active && (generatedText === '' || aiConfigOpenId === b.id)

    const formatToolbar = active
      ? renderBlockBar('AI 生成块编辑工具条', [
        ...renderParaFormatControls(b, st, effAlign, (patch) => updateBlock(b, { ...b, ...patch })),
        h('span', { key: 'ai-sep1', className: 'sw-cov-edsep' }),
        h('button', {
          key: 'ai-cfg',
          type: 'button',
          className: 'sw-cov-edbtn' + (configOpen ? ' on' : ''),
          style: { color: configOpen ? undefined : '#0369a1', fontWeight: 600 },
          title: configOpen ? '收起 AI 生成块配置' : '配置提示词与参考素材',
          onMouseDown: (e: MouseEvent) => e.preventDefault(),
          onClick: () => {
            if (generatedText === '') props.onSelect(null)
            else setAiConfigOpenId(configOpen ? null : b.id)
          },
        }, '✨ AI 配置'),
        props.onRegenerateAiSlot != null
          ? h('button', {
            key: 'ai-regen',
            type: 'button',
            className: 'sw-cov-edbtn',
            disabled: generating,
            style: { display: 'inline-flex', alignItems: 'center', gap: '4px' },
            title: generatedText !== '' ? '按当前提示词与参考素材重新生成本块正文' : '立即按配置生成本块正文',
            onMouseDown: (e: MouseEvent) => e.preventDefault(),
            onClick: () => props.onRegenerateAiSlot?.({ key: b.aiKey, prompt: b.prompt, deps: b.deps }),
          },
            generating ? h('span', { className: 'sw-spin' }) : null,
            generating ? '生成中…' : (generatedText !== '' ? '重新生成' : '立即生成'),
          )
          : null,
        h('span', { key: 'ai-sep2', className: 'sw-cov-edsep' }),
        h('button', {
          key: 'ai-del',
          type: 'button',
          className: 'sw-cov-edbtn danger',
          onMouseDown: (e: MouseEvent) => e.preventDefault(),
          onClick: () => { props.onChange(deleteCoverBlockSlice(props.md, b)); props.onSelect(null) },
        }, '删除'),
        useRibbonPortal
          ? null
          : h('button', {
            key: 'ai-done',
            type: 'button',
            className: 'sw-cov-edbtn',
            onMouseDown: (e: MouseEvent) => e.preventDefault(),
            onClick: () => props.onSelect(null),
          }, '完成'),
      ])
      : null

    const chapterById = new Map(chapters.map((c) => [c.id, c]))
    const queryTokens = aiDepQuery.trim().toLowerCase().split(/\s+/).filter(Boolean)
    const filteredChapters = queryTokens.length === 0
      ? chapters
      : chapters.filter((c) => {
        const hay = [c.headingNum ?? '', c.title, c.groupTitle ?? '', c.parentTitle ?? '', c.id].join(' ').toLowerCase()
        return queryTokens.every((t) => hay.includes(t))
      })
    const groupedChapters: Array<{ group: string; items: CoverChapterOptionLite[] }> = []
    const groupIdx = new Map<string, number>()
    for (const c of filteredChapters) {
      const gName = (c.groupTitle ?? '').trim() || '其他素材'
      const idx = groupIdx.get(gName)
      if (idx == null) {
        groupIdx.set(gName, groupedChapters.length)
        groupedChapters.push({ group: gName, items: [c] })
      } else {
        groupedChapters[idx].items.push(c)
      }
    }

    const popover = configOpen
      ? h('div', {
        className: 'sw-cov-ai-pop',
        role: 'dialog',
        'aria-label': '配置 AI 生成块',
        onClick: (e: MouseEvent) => e.stopPropagation(),
        onMouseDown: (e: MouseEvent) => e.stopPropagation(),
      },
        h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' } },
          h('span', { style: { fontSize: '12.5px', fontWeight: 650, color: '#0369a1' } }, '✨ AI 生成块配置'),
          h('div', { style: { display: 'inline-flex', alignItems: 'center', gap: '4px' } },
            renderMoveButtons(b),
            h('button', {
              type: 'button',
              className: 'sw-cov-edbtn',
              title: '收起配置浮窗',
              onClick: () => {
                if (generatedText === '') props.onSelect(null)
                else setAiConfigOpenId(null)
              },
            }, '×'),
          ),
        ),
        h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px' } },
          h('label', { style: { fontSize: '11.5px', fontWeight: 600, color: '#334155', whiteSpace: 'nowrap' } }, '块名称'),
          h('input', {
            className: 'sw-input',
            style: { flex: 1, fontSize: '12px', padding: '4px 8px', background: '#fff' },
            value: b.aiKey,
            placeholder: '如：核心结论、建设背景',
            onInput: (e: { target: { value: string } }) => updateBlock(b, { ...b, aiKey: e.target.value }),
          }),
        ),
        h('div', { style: { display: 'flex', flexDirection: 'column', gap: '4px' } },
          h('label', { style: { fontSize: '11.5px', fontWeight: 600, color: '#334155' } }, '写作提示词'),
          h('textarea', {
            className: 'sw-input',
            rows: 3,
            style: { fontSize: '12px', padding: '6px 8px', background: '#fff', lineHeight: 1.5, resize: 'vertical' },
            value: b.prompt,
            placeholder: '描述该 AI 生成块的写作目标、要点、口径与字数要求…',
            onInput: (e: { target: { value: string } }) => updateBlock(b, { ...b, prompt: e.target.value }),
          }),
        ),
        h('div', { style: { display: 'flex', flexDirection: 'column', gap: '5px' } },
          h('label', { style: { fontSize: '11.5px', fontWeight: 600, color: '#334155' } },
            '参考素材（多选，已选 ' + String(b.deps.length) + ' 项）'),
          b.deps.length > 0
            ? h('div', { className: 'sw-cov-dep-pills' },
              ...b.deps.map((depId) => {
                const c = chapterById.get(depId)
                const label = c != null
                  ? ((c.headingNum ? c.headingNum + ' ' : '') + c.title)
                  : depId
                return h('span', { key: depId, className: 'sw-cov-dep-pill', title: label },
                  h('span', { className: 'sw-cov-dep-pill-txt' }, label),
                  h('button', {
                    type: 'button',
                    className: 'sw-cov-dep-pill-x',
                    title: '移除参考素材',
                    onClick: () => toggleDep(depId),
                  }, '×'),
                )
              }),
              h('button', {
                type: 'button',
                className: 'sw-cov-dep-clear',
                title: '清空已选参考素材',
                onClick: () => updateBlock(b, { ...b, deps: [] }),
              }, '清空'),
            )
            : null,
          chapters.length > 0
            ? h('div', { className: 'sw-cov-dep-search' },
              h('input', {
                type: 'text',
                className: 'sw-input',
                value: aiDepQuery,
                placeholder: '搜索参考素材（按名称、编号、所属大章筛选）…',
                onInput: (e: { target: { value: string } }) => setAiDepQuery(e.target.value),
              }),
              queryTokens.length > 0
                ? h('span', { className: 'sw-cov-dep-cnt' }, String(filteredChapters.length) + '/' + String(chapters.length))
                : null,
              aiDepQuery !== ''
                ? h('button', {
                  type: 'button',
                  className: 'sw-cov-dep-sclr',
                  title: '清空搜索',
                  onClick: () => setAiDepQuery(''),
                }, '×')
                : null,
            )
            : null,
          chapters.length > 0
            ? h('div', { className: 'sw-cov-dep-list' },
              groupedChapters.length === 0
                ? h('div', { className: 'sw-cov-dep-empty' }, '未找到匹配「' + aiDepQuery.trim() + '」的参考素材')
                : groupedChapters.map((g) => h('div', { key: g.group, className: 'sw-cov-dep-sec' },
                  h('div', { className: 'sw-cov-dep-grp' }, g.group),
                  ...g.items.map((c) => {
                    const pTitle = (c.parentTitle ?? '').trim()
                    const gTitle = (c.groupTitle ?? '').trim()
                    const showSub = pTitle !== '' && pTitle !== c.title.trim() && pTitle !== gTitle
                    const fullTip = [c.headingNum, c.title, showSub ? pTitle : ''].filter(Boolean).join(' ')
                    return h('label', {
                      key: c.id,
                      className: 'sw-cov-dep-item' + (b.deps.includes(c.id) ? ' on' : ''),
                      title: fullTip,
                    },
                      h('input', {
                        type: 'checkbox',
                        checked: b.deps.includes(c.id),
                        onChange: () => toggleDep(c.id),
                      }),
                      h('span', {
                        className: 'sw-cov-dep-dot' + (c.hasContent === true ? ' ready' : ''),
                        title: c.hasContent === true ? '已有内容' : '待生成',
                      }),
                      c.headingNum
                        ? h('span', { className: 'sw-cov-dep-num' }, c.headingNum)
                        : null,
                      h('span', { className: 'sw-cov-dep-title' }, c.title),
                      showSub
                        ? h('span', { className: 'sw-cov-dep-sub' }, '· ' + pTitle)
                        : null,
                    )
                  }),
                )),
            )
            : h('div', { style: { fontSize: '11.5px', color: '#64748b' } },
              b.deps.length > 0
                ? '已绑定参考素材：' + b.deps.join('、')
                : '当前项目暂无可选参考素材，生成时将自动引用项目表单信息。'),
        ),
        h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', paddingTop: '4px', borderTop: '1px solid #e2e8f0' } },
          h('button', {
            type: 'button',
            className: 'sw-cov-edbtn danger',
            onClick: () => { props.onChange(deleteCoverBlockSlice(props.md, b)); props.onSelect(null) },
          }, '删除此 AI 块'),
          props.onRegenerateAiSlot != null
            ? h('button', {
              type: 'button',
              className: 'sw-btn pri',
              style: { height: '28px', padding: '0 12px', fontSize: '12px', display: 'inline-flex', alignItems: 'center', gap: '5px' },
              disabled: generating,
              onClick: () => props.onRegenerateAiSlot?.({ key: b.aiKey, prompt: b.prompt, deps: b.deps }),
            },
              generating ? h('span', { className: 'sw-spin' }) : null,
              generating ? 'AI 生成中…' : (generatedText !== '' ? '重新生成' : '立即生成'),
            )
            : null,
        ),
      )
      : null

    // 状态 1：未生成内容时，以极轻量紧凑单行占位块呈现，点击直接打开配置浮窗
    if (generatedText === '') {
      return h('div', {
        key: b.id,
        className: 'sw-cov-ai-wrap' + (active ? ' active' : ''),
        onClick: (e: MouseEvent) => { e.stopPropagation(); props.onSelect(active ? null : b.id) },
      },
        formatToolbar,
        h('div', {
          className: 'sw-cov-ai-placeholder' + (active ? ' active' : ''),
          title: '点击配置提示词并生成正文',
        },
          h('span', { className: 'sw-cov-ai-ph-key' }, '✨ {{AI生成：' + b.aiKey + '}}'),
          generating
            ? h('span', { className: 'sw-cov-ai-ph-hint' }, h('span', { className: 'sw-spin' }), 'AI 生成中…')
            : h('span', { className: 'sw-cov-ai-ph-hint' }, '点击配置提示词并生成'),
        ),
        popover,
      )
    }

    // 状态 2：已生成内容时，未选中按真实文档排版渲染，点击直接在 A4 纸面原地编辑正文
    if (!active) {
      return h('div', {
        key: b.id,
        className: 'sw-cov-ai-wrap sw-cov-ai-rendered',
        title: '点击直接在纸面编辑正文，或在上方工具栏打开 AI 配置',
        onClick: (e: MouseEvent) => { e.stopPropagation(); props.onSelect(b.id) },
      },
        h('span', { className: 'sw-cov-ai-badge' + (generating ? ' busy' : '') },
          generating ? h('span', { className: 'sw-spin' }) : null,
          generating ? 'AI 生成中…' : '✨ AI',
        ),
        ...generatedText.split(/\r?\n/).map((ln, pIdx) => (
          ln.trim() === ''
            ? h('div', {
              key: pIdx,
              className: 'sw-covblank',
              style: {
                fontFamily: paraStyle.fontFamily,
                fontSize: paraStyle.fontSize,
                lineHeight: paraStyle.lineHeight,
                marginTop: paraStyle.marginTop,
                marginBottom: paraStyle.marginBottom,
              },
            }, '\u00a0')
            : h('p', {
              key: pIdx,
              style: paraStyle,
            }, renderInlineRich(ln))
        )),
      )
    }

    return h('div', {
      key: b.id,
      className: 'sw-cov-ai-wrap sw-cov-ai-rendered active',
      onClick: (e: MouseEvent) => e.stopPropagation(),
    },
      formatToolbar,
      generating
        ? h('span', { className: 'sw-cov-ai-badge busy' }, h('span', { className: 'sw-spin' }), 'AI 生成中…')
        : null,
      h(CoverAutoTextarea, {
        value: rawSlotValue,
        multiline: true,
        readOnly: props.onUpdateAiSlotValue == null,
        style: paraStyle,
        onChange: (v) => props.onUpdateAiSlotValue?.(b.aiKey, v),
        onCommit: () => props.onSelect(null),
        onToggleBold: () => updateBlock(b, { ...b, bold: !st.bold }),
        onToggleItalic: () => updateBlock(b, { ...b, italic: !st.italic }),
        onClearBlockFormat: () => updateBlock(b, { ...b, bold: undefined, italic: undefined }),
        onSetAlign: (al) => updateBlock(b, { ...b, align: al }),
        allowJustify: true,
        onStepFontSize: (delta) => updateBlock(b, { ...b, size: stepFontSizePt(st.size, delta) }),
      }),
      popover,
    )
  }

  const renderImageEditorBar = (b: CoverImageBlock): unknown => renderBlockBar('图片编辑工具条', [
    h('span', { key: 'img-lbl', className: 'sw-cov-edlbl' }, '宽(cm)'),
    h('input', {
      key: 'img-w',
      type: 'number',
      min: 0.5,
      max: maxImgCm,
      step: 0.5,
      className: 'sw-cov-ednum',
      value: b.width != null ? String(b.width) : String(COVER_A4_DEFAULT_IMG_CM),
      onChange: (e: { target: { value: string } }) => {
        const n = Number(e.target.value)
        if (Number.isFinite(n) && n > 0) updateBlock(b, { ...b, width: Math.min(maxImgCm, Math.round(n * 10) / 10) })
      },
    }),
    ...[4, 8, 14].map((w) => h('button', {
      key: 'w-' + String(w),
      type: 'button',
      className: 'sw-cov-edbtn' + (b.width === w ? ' on' : ''),
      onMouseDown: (e: MouseEvent) => e.preventDefault(),
      onClick: () => updateBlock(b, { ...b, width: w }),
    }, String(w) + 'cm')),
    h('span', { key: 'img-sep1', className: 'sw-cov-edsep' }),
    ...ALIGN_OPTIONS.map((opt) => h('button', {
      key: opt.align,
      type: 'button',
      className: 'sw-cov-edbtn' + ((b.align ?? 'center') === opt.align ? ' on' : ''),
      onMouseDown: (e: MouseEvent) => e.preventDefault(),
      onClick: () => updateBlock(b, { ...b, align: opt.align }),
    }, opt.label)),
    h('span', { key: 'img-sep-rot', className: 'sw-cov-edsep' }),
    h('button', {
      key: 'img-rot-l',
      type: 'button',
      className: 'sw-cov-edbtn',
      title: '逆时针旋转 90°',
      onMouseDown: (e: MouseEvent) => e.preventDefault(),
      onClick: () => {
        const next = (((b.rotate ?? 0) + 270) % 360) as 0 | 90 | 180 | 270
        updateBlock(b, { ...b, rotate: next === 0 ? undefined : next })
      },
    }, '↺ 左旋'),
    h('button', {
      key: 'img-rot-r',
      type: 'button',
      className: 'sw-cov-edbtn',
      title: '顺时针旋转 90°',
      onMouseDown: (e: MouseEvent) => e.preventDefault(),
      onClick: () => {
        const next = (((b.rotate ?? 0) + 90) % 360) as 0 | 90 | 180 | 270
        updateBlock(b, { ...b, rotate: next === 0 ? undefined : next })
      },
    }, '↻ 右旋'),
    (b.rotate ?? 0) !== 0
      ? h('button', {
        key: 'img-rot-reset',
        type: 'button',
        className: 'sw-cov-edbtn on',
        title: '点击复位 0°',
        onMouseDown: (e: MouseEvent) => e.preventDefault(),
        onClick: () => updateBlock(b, { ...b, rotate: undefined }),
      }, String(b.rotate) + '°')
      : null,
    h('span', { key: 'img-sep2', className: 'sw-cov-edsep' }),
    h('button', {
      key: 'img-del',
      type: 'button',
      className: 'sw-cov-edbtn danger',
      onMouseDown: (e: MouseEvent) => e.preventDefault(),
      onClick: () => { props.onChange(deleteCoverBlockSlice(props.md, b)); props.onSelect(null) },
    }, '删除'),
    useRibbonPortal
      ? null
      : h('button', {
        key: 'img-done',
        type: 'button',
        className: 'sw-cov-edbtn',
        onMouseDown: (e: MouseEvent) => e.preventDefault(),
        onClick: () => props.onSelect(null),
      }, '完成'),
  ])

  const splitBlockAtCaret = (b: CoverTextBlock | CoverHeadingBlock, start: number, end: number): void => {
    const s = Math.max(0, Math.min(start, b.text.length))
    const e = Math.max(s, Math.min(end, b.text.length))
    const beforeText = b.text.slice(0, s)
    const afterText = b.text.slice(e)
    const beforeMd = b.kind === 'text' && beforeText.trim() === ''
      ? serializeCoverBlock({
        kind: 'blank',
        id: b.id,
        start: b.start,
        end: b.end,
        raw: b.raw,
        count: 1,
        extraModifiers: [],
        ...(b.spaceBefore != null ? { spaceBefore: b.spaceBefore } : {}),
        ...(b.spaceAfter != null ? { spaceAfter: b.spaceAfter } : {}),
        ...(b.lineSpacing != null ? { lineSpacing: b.lineSpacing } : {}),
      })
      : serializeCoverBlock({ ...b, text: beforeText })
    const afterMd = serializeCoverBlock({ ...b, text: afterText })
    const eol = props.md.includes('\r\n') ? '\r\n' : '\n'
    const nextMd = replaceCoverBlockSlice(props.md, b, beforeMd + eol + afterMd)
    const targetStart = b.start + beforeMd.length + eol.length
    const nextBlocks = parseCoverBlocks(nextMd)
    const created = nextBlocks.find((nb) => nb.start >= targetStart && nb.kind === b.kind)
    props.onChange(nextMd)
    if (created != null) {
      props.onSelect(created.id, 'start', true)
    }
  }

  const deleteEmptyBlock = (b: CoverTextBlock): void => {
    if (b.text !== '' || props.allBlocks.length <= 1) return
    const nextMd = deleteCoverBlockSlice(props.md, b)
    props.onChange(nextMd)
    props.onSelect(null, 'end', true)
  }

  const mergeBlockWithPrev = (b: CoverTextBlock): void => {
    const idxInAll = props.allBlocks.findIndex((x) => x.id === b.id)
    if (idxInAll <= 0) {
      if (b.text === '' && props.allBlocks.length > 1) deleteEmptyBlock(b)
      return
    }
    const prev = props.allBlocks[idxInAll - 1]
    if (prev == null || prev.kind !== 'text' || !props.page.blocks.some((pb) => pb.id === prev.id)) {
      if (b.text === '' && props.allBlocks.length > 1) deleteEmptyBlock(b)
      return
    }
    const joinPos = prev.text.length
    const mergedMd = serializeCoverBlock({ ...prev, text: prev.text + b.text })
    const nextMd = props.md.slice(0, prev.start) + mergedMd + props.md.slice(b.end)
    const nextBlocks = parseCoverBlocks(nextMd)
    const updatedPrev = nextBlocks.find((nb) => nb.start === prev.start && nb.kind === 'text')
    props.onChange(nextMd)
    if (updatedPrev != null) {
      props.onSelect(updatedPrev.id, joinPos, true)
    }
  }

  const triggerLiveBreak = (b: CoverTextBlock | CoverHeadingBlock | CoverCaptionBlock): void => {
    if (props.activeLiveEditRef.current != null) {
      props.activeLiveEditRef.current.insertBreakAtCaret()
      return
    }
    const saved = props.activeLiveSelRef.current?.blockId === b.id ? props.activeLiveSelRef.current : null
    const s = saved != null ? Math.max(0, Math.min(saved.start, b.text.length)) : b.text.length
    const e = saved != null ? Math.max(s, Math.min(saved.end, b.text.length)) : b.text.length
    updateBlock(b, { ...b, text: b.text.slice(0, s) + '\n' + b.text.slice(e) })
  }

  const triggerLiveExpandPlain = (b: CoverTextBlock | CoverHeadingBlock | CoverCaptionBlock): void => {
    if (props.activeLiveEditRef.current != null) {
      props.activeLiveEditRef.current.expandAtCaretToPlainText()
      return
    }
    const res = expandCoverVarToPlainText(b.text, -1, props.varResolver.resolveVar)
    if (res.changed) {
      updateBlock(b, { ...b, text: res.text })
      props.onToast('已转为当前项目纯文本，可在任意字间换行')
    }
  }

  const switchBlockType = (
    b: CoverTextBlock | CoverHeadingBlock | CoverCaptionBlock,
    code: string,
  ): void => {
    const text = b.text
    const align = b.align
    if (code === 'text') {
      updateBlock(b, {
        kind: 'text',
        id: b.id,
        start: b.start,
        end: b.end,
        raw: b.raw,
        explicitMarker: true,
        ...(align != null ? { align } : {}),
        extraModifiers: [],
        text,
      })
      return
    }
    if (code.startsWith('heading:')) {
      const level = Math.max(1, Math.min(9, Number(code.slice(8)) || 1))
      updateBlock(b, {
        kind: 'heading',
        id: b.id,
        start: b.start,
        end: b.end,
        raw: b.raw,
        level,
        text,
        ...(align != null ? { align } : {}),
      })
      return
    }
    if (code === 'figureCaption' || code === 'tableCaption') {
      updateBlock(b, {
        kind: code,
        id: b.id,
        start: b.start,
        end: b.end,
        raw: b.raw,
        text,
        ...(align != null ? { align } : {}),
      })
    }
  }

  const renderTypeSelect = (
    b: CoverTextBlock | CoverHeadingBlock | CoverCaptionBlock,
    curCode: string,
  ): unknown => h(ToolbarSelect, {
    btnClassName: useRibbonPortal ? 'sw-be-sel' : undefined,
    style: { maxWidth: '88px' },
    ariaLabel: '块类型',
    title: '切换块类型（段落 / 1-6级标题 / 图注 / 表注）',
    value: curCode,
    menuMinWidth: 140,
    options: [
      { value: 'text', label: '段落' },
      ...[1, 2, 3, 4, 5, 6].map((lv) => ({ value: 'heading:' + String(lv), label: '标题 ' + String(lv), group: '章节标题（样式库）' })),
      { value: 'figureCaption', label: '图注', group: '图注 / 表注' },
      { value: 'tableCaption', label: '表注', group: '图注 / 表注' },
    ],
    onChange: (v) => switchBlockType(b, v),
  })

  const renderTextBlock = (b: CoverTextBlock): unknown => {
    const st = resolveCoverTextStyle(b, props.format?.body)
    const effIndent = st.firstLineIndent != null && Number.isFinite(st.firstLineIndent) ? Math.max(0, st.firstLineIndent) : 0
    const active = props.activeId === b.id
    const isLiveLayout = props.isLiveMode
    const hasVars = tokenizeCoverLiveText(b.text).some((t) => t.kind === 'var')
    const typoStyle = {
      fontFamily: cssFontFamily(st.font, st.westFont),
      fontSize: String(st.size) + 'pt',
      fontWeight: st.bold ? 700 : 400,
      ...(st.italic ? { fontStyle: 'italic' } : {}),
      ...(st.color != null ? { color: st.color } : {}),
      textAlign: st.align === 'both' ? ('justify' as const) : st.align,
      textIndent: effIndent > 0 ? String(effIndent) + 'em' : '0',
      lineHeight: coverWordLineHeight(st.lineSpacing),
      marginTop: String(st.spaceBefore) + 'pt',
      marginBottom: String(st.spaceAfter) + 'pt',
    }

    if (!active) {
      const rawText = b.text ?? ''
      const hasVisibleSpaces = /[ \u00a0\u3000]/.test(rawText)
      const needsMinHeight = rawText === '' || rawText.trim() === ''
      const displayText = rawText === ''
        ? '\u00a0'
        : rawText.endsWith('\n')
          ? rawText + '\u00a0'
          : (rawText.trim() === '' && !hasVisibleSpaces ? '\u00a0' : rawText)
      return h('div', {
        key: b.id,
        className: 'sw-covline sw-cov-edblock',
        style: needsMinHeight ? { ...typoStyle, minHeight: '1em' } : typoStyle,
        title: '点击直接编辑该行（支持字体、字号、加粗、对齐、行距、表单变量）',
        onClick: (e: MouseEvent) => { e.stopPropagation(); props.onSelect(b.id) },
      }, isLiveLayout
        ? renderLiveRichDisplay(b.text, props.varResolver)
        : (displayText === '\u00a0' ? '\u00a0' : renderInlineRich(displayText)))
    }

    const onDown = (e: MouseEvent): void => e.preventDefault()

    return h('div', {
      key: b.id,
      className: 'sw-cov-edwrap active' + (isLiveLayout ? ' is-live' : ''),
      style: { marginTop: typoStyle.marginTop, marginBottom: typoStyle.marginBottom },
      onClick: (e: MouseEvent) => e.stopPropagation(),
    },
      renderBlockBar('段落编辑工具条', [
        renderTypeSelect(b, 'text'),
        ...renderParaFormatControls(b, st, st.align, (patch) => updateBlock(b, { ...b, ...patch })),
        ...(isLiveLayout
          ? [
            h('span', { key: 'txt-sep-live', className: 'sw-cov-edsep' }),
            h('button', {
              key: 'live-br',
              type: 'button',
              className: 'sw-cov-edbtn',
              title: '在当前光标处插入段内软换行（同 Shift+Enter，保留变量与同样式）',
              onMouseDown: onDown,
              onClick: () => triggerLiveBreak(b),
            }, '↵ 换行'),
            h('button', {
              key: 'live-blank-up',
              type: 'button',
              className: 'sw-cov-edbtn',
              title: '在当前段落上方插入空行',
              onMouseDown: onDown,
              onClick: () => props.onChange(insertCoverBlockBefore(props.md, b, '【封面空行】')),
            }, '↑ 空行'),
            h('button', {
              key: 'live-blank-dn',
              type: 'button',
              className: 'sw-cov-edbtn',
              title: '在当前段落下方插入空行',
              onMouseDown: onDown,
              onClick: () => props.onChange(insertCoverBlockAfter(props.md, b, '【封面空行】')),
            }, '↓ 空行'),
            ...(hasVars
              ? [h('button', {
                key: 'live-expand-plain',
                type: 'button',
                className: 'sw-cov-edbtn',
                title: '将光标处变量转为当前项目纯文本，以便在超长文字中间手动换行',
                onMouseDown: onDown,
                onClick: () => triggerLiveExpandPlain(b),
              }, '展开为纯文本')]
              : []),
          ]
          : []),
        bodyBlocks.length > 1
          ? h(ToolbarDropdown, {
            key: 'txt-more',
            btnClassName: 'sw-cov-edbtn',
            alignRight: true,
            label: '更多 ▾',
            title: '块位置调整',
          }, renderMoveButtons(b))
          : null,
        h('span', { key: 'txt-sep2', className: 'sw-cov-edsep' }),
        h('button', {
          key: 'txt-del',
          type: 'button',
          className: 'sw-cov-edbtn danger',
          onMouseDown: onDown,
          onClick: () => { props.onChange(deleteCoverBlockSlice(props.md, b)); props.onSelect(null, 'end', true) },
        }, '删除'),
        useRibbonPortal
          ? null
          : h('button', {
            key: 'txt-done',
            type: 'button',
            className: 'sw-cov-edbtn',
            onMouseDown: onDown,
            onClick: () => props.onSelect(null),
          }, '完成'),
      ]),
      isLiveLayout
        ? h(CoverLiveEditable, {
          value: b.text,
          resolver: props.varResolver,
          initialCaret: props.initialCaretRef.current,
          handleRef: (hdl) => { props.activeLiveEditRef.current = hdl },
          onCaretChange: (sel) => { props.activeLiveSelRef.current = { blockId: b.id, start: sel.start, end: sel.end } },
          onSplitAtCaret: (s, e) => splitBlockAtCaret(b, s, e),
          onMergeWithPrev: () => mergeBlockWithPrev(b),
          onDeleteEmpty: () => deleteEmptyBlock(b),
          style: {
            ...typoStyle,
            marginTop: 0,
            marginBottom: 0,
          },
          onChange: (next) => updateBlock(b, { ...b, text: next }),
          onCommit: () => props.onSelect(null),
          onToast: props.onToast,
          onToggleBold: () => updateBlock(b, { ...b, bold: !st.bold }),
          onToggleItalic: () => updateBlock(b, { ...b, italic: !st.italic }),
          onClearBlockFormat: () => updateBlock(b, { ...b, bold: undefined, italic: undefined }),
          onSetAlign: (al) => updateBlock(b, { ...b, align: al }),
          allowJustify: true,
          onStepFontSize: (delta) => updateBlock(b, { ...b, size: stepFontSizePt(st.size, delta) }),
        })
        : h(CoverAutoTextarea, {
          value: b.text,
          placeholder: '输入文字（Shift+Enter 段内换行，Enter 拆段，顶部「+ 插入」插变量）',
          initialCaret: props.initialCaretRef.current,
          textareaRef: (el) => { props.activeTextAreaRef.current = el },
          onCaretChange: (sel) => { props.activeTextSelRef.current = { blockId: b.id, start: sel.start, end: sel.end } },
          onSplitAtCaret: (s, e) => splitBlockAtCaret(b, s, e),
          onMergeWithPrev: () => mergeBlockWithPrev(b),
          onDeleteEmpty: () => deleteEmptyBlock(b),
          style: {
            ...typoStyle,
            marginTop: 0,
            marginBottom: 0,
          },
          onChange: (next) => updateBlock(b, { ...b, text: next }),
          onCommit: () => props.onSelect(null),
          onToggleBold: () => updateBlock(b, { ...b, bold: !st.bold }),
          onToggleItalic: () => updateBlock(b, { ...b, italic: !st.italic }),
          onClearBlockFormat: () => updateBlock(b, { ...b, bold: undefined, italic: undefined }),
          onSetAlign: (al) => updateBlock(b, { ...b, align: al }),
          allowJustify: true,
          onStepFontSize: (delta) => updateBlock(b, { ...b, size: stepFontSizePt(st.size, delta) }),
        }),
    )
  }

  const renderHeadingBlock = (b: CoverHeadingBlock): unknown => {
    const lv = Math.max(1, Math.min(9, b.level || 1))
    const fmtH = props.format?.headings[lv]
    const align = b.align ?? (fmtH?.align === 'both' ? 'left' : fmtH?.align) ?? 'left'
    const active = props.activeId === b.id
    const isLiveLayout = props.isLiveMode
    const hasVars = tokenizeCoverLiveText(b.text).some((t) => t.kind === 'var')
    const prefix = props.format?.headingNumbering
      ? headingPrefixOf(props.format.headingNumbering, lv, Array.from({ length: lv }, () => 1))
      : ''
    const typoStyle = {
      ...(fmtH != null ? { fontFamily: cssFontFamily(fmtH.font, fmtH.westFont ?? props.format?.body.westFont) } : {}),
      fontSize: String(fmtH?.size ?? Math.max(12, 22 - (lv - 1) * 2)) + 'pt',
      fontWeight: (fmtH?.bold ?? true) ? 700 : 400,
      textAlign: align === 'both' ? ('justify' as const) : align,
      lineHeight: b.lineSpacing != null
        ? coverWordLineHeight(b.lineSpacing)
        : coverWordLineHeight(fmtH?.lineSpacing ?? 1.25),
      marginTop: String(b.spaceBefore ?? fmtH?.spaceBefore ?? 10) + 'pt',
      marginBottom: String(b.spaceAfter ?? fmtH?.spaceAfter ?? 6) + 'pt',
    }
    if (!active) {
      const cleanRaw = prefix !== '' ? stripLeadingHeadingNumber(b.text) : b.text
      return h('div', {
        key: b.id,
        className: 'sw-covline sw-cov-edblock',
        style: typoStyle,
        title: '点击编辑标题 ' + String(lv),
        onClick: (e: MouseEvent) => { e.stopPropagation(); props.onSelect(b.id) },
      },
        prefix !== '' ? prefix : null,
        cleanRaw !== ''
          ? (isLiveLayout ? renderLiveRichDisplay(cleanRaw, props.varResolver) : cleanRaw)
          : '（空标题）',
      )
    }
    const onDown = (e: MouseEvent): void => e.preventDefault()
    return h('div', {
      key: b.id,
      className: 'sw-cov-edwrap active' + (isLiveLayout ? ' is-live' : ''),
      style: { marginTop: typoStyle.marginTop, marginBottom: typoStyle.marginBottom },
      onClick: (e: MouseEvent) => e.stopPropagation(),
    },
      renderBlockBar('标题编辑工具条', [
        renderTypeSelect(b, 'heading:' + String(lv)),
        h('span', { key: 'h-sep1', className: 'sw-cov-edsep' }),
        ...ALIGN_OPTIONS.map((opt) => h('button', {
          key: opt.align,
          type: 'button',
          className: 'sw-cov-edbtn' + (align === opt.align ? ' on' : ''),
          title: opt.title,
          onMouseDown: onDown,
          onClick: () => updateBlock(b, { ...b, align: opt.align }),
        }, opt.label)),
        ...(isLiveLayout
          ? [
            h('span', { key: 'h-sep-live', className: 'sw-cov-edsep' }),
            h('button', {
              key: 'h-live-br',
              type: 'button',
              className: 'sw-cov-edbtn',
              title: '在当前光标处插入标题内软换行（同 Enter / Shift+Enter，保留变量）',
              onMouseDown: onDown,
              onClick: () => triggerLiveBreak(b),
            }, '↵ 换行'),
            h('button', {
              key: 'h-live-up',
              type: 'button',
              className: 'sw-cov-edbtn',
              title: '在标题上方插入空行',
              onMouseDown: onDown,
              onClick: () => props.onChange(insertCoverBlockBefore(props.md, b, '【封面空行】')),
            }, '↑ 空行'),
            h('button', {
              key: 'h-live-dn',
              type: 'button',
              className: 'sw-cov-edbtn',
              title: '在标题下方插入空行',
              onMouseDown: onDown,
              onClick: () => props.onChange(insertCoverBlockAfter(props.md, b, '【封面空行】')),
            }, '↓ 空行'),
            ...(hasVars
              ? [h('button', {
                key: 'h-live-expand-plain',
                type: 'button',
                className: 'sw-cov-edbtn',
                title: '将光标处变量转为当前项目纯文本，以便在超长文字中间手动换行',
                onMouseDown: onDown,
                onClick: () => triggerLiveExpandPlain(b),
              }, '展开为纯文本')]
              : []),
          ]
          : []),
        h('span', { key: 'h-sep3', className: 'sw-cov-edsep' }),
        renderMoveButtons(b),
        h('button', {
          key: 'h-del',
          type: 'button',
          className: 'sw-cov-edbtn danger',
          onMouseDown: onDown,
          onClick: () => { props.onChange(deleteCoverBlockSlice(props.md, b)); props.onSelect(null) },
        }, '删除'),
      ]),
      isLiveLayout
        ? (prefix !== ''
          ? h('div', { style: { ...typoStyle, marginTop: 0, marginBottom: 0 } },
            h('span', { className: 'sw-cov-hprefix' }, prefix),
            h(CoverLiveEditable, {
              inline: true,
              value: b.text,
              resolver: props.varResolver,
              initialCaret: props.initialCaretRef.current,
              handleRef: (hdl) => { props.activeLiveEditRef.current = hdl },
              onCaretChange: (sel) => { props.activeLiveSelRef.current = { blockId: b.id, start: sel.start, end: sel.end } },
              onChange: (next) => updateBlock(b, { ...b, text: next }),
              onCommit: () => props.onSelect(null),
              onToast: props.onToast,
              onSetAlign: (al) => updateBlock(b, { ...b, align: al }),
              allowJustify: false,
            }),
          )
          : h(CoverLiveEditable, {
            value: b.text,
            resolver: props.varResolver,
            initialCaret: props.initialCaretRef.current,
            handleRef: (hdl) => { props.activeLiveEditRef.current = hdl },
            onCaretChange: (sel) => { props.activeLiveSelRef.current = { blockId: b.id, start: sel.start, end: sel.end } },
            style: { ...typoStyle, marginTop: 0, marginBottom: 0 },
            onChange: (next) => updateBlock(b, { ...b, text: next }),
            onCommit: () => props.onSelect(null),
            onToast: props.onToast,
            onSetAlign: (al) => updateBlock(b, { ...b, align: al }),
            allowJustify: false,
          }))
        : h(CoverAutoTextarea, {
          value: b.text,
          placeholder: '输入标题内容（Shift+Enter 段内换行，Enter 拆段）',
          initialCaret: props.initialCaretRef.current,
          textareaRef: (el) => { props.activeTextAreaRef.current = el },
          onCaretChange: (sel) => { props.activeTextSelRef.current = { blockId: b.id, start: sel.start, end: sel.end } },
          onSplitAtCaret: (s, e) => splitBlockAtCaret(b, s, e),
          style: { ...typoStyle, marginTop: 0, marginBottom: 0 },
          onChange: (next) => updateBlock(b, { ...b, text: next }),
          onCommit: () => props.onSelect(null),
          onSetAlign: (al) => updateBlock(b, { ...b, align: al }),
          allowJustify: false,
        }),
    )
  }

  const renderCaptionBlock = (b: CoverCaptionBlock): unknown => {
    const cap = b.kind === 'figureCaption' ? props.format?.figureCaption : props.format?.tableCaption
    const align = b.align ?? (cap?.align === 'both' ? 'center' : cap?.align) ?? 'center'
    const active = props.activeId === b.id
    const isLiveLayout = props.isLiveMode
    const hasVars = tokenizeCoverLiveText(b.text).some((t) => t.kind === 'var')
    const typoStyle = {
      ...(cap != null ? { fontFamily: cssFontFamily(cap.font, props.format?.body.westFont) } : {}),
      fontSize: String(cap?.size ?? 10.5) + 'pt',
      fontWeight: cap?.bold ? 700 : 400,
      textAlign: align === 'both' ? ('justify' as const) : align,
      lineHeight: coverWordLineHeight(1.15),
      marginTop: '4pt',
      marginBottom: '6pt',
    }
    if (!active) {
      return h('div', {
        key: b.id,
        className: 'sw-covline sw-cov-edblock',
        style: typoStyle,
        title: '点击编辑' + (b.kind === 'figureCaption' ? '图注' : '表注'),
        onClick: (e: MouseEvent) => { e.stopPropagation(); props.onSelect(b.id) },
      }, b.text !== ''
        ? (isLiveLayout ? renderLiveRichDisplay(b.text, props.varResolver) : renderInlineRich(b.text))
        : '（空注）')
    }
    const onDown = (e: MouseEvent): void => e.preventDefault()
    return h('div', {
      key: b.id,
      className: 'sw-cov-edwrap active' + (isLiveLayout ? ' is-live' : ''),
      onClick: (e: MouseEvent) => e.stopPropagation(),
    },
      renderBlockBar('题注编辑工具条', [
        renderTypeSelect(b, b.kind),
        h('span', { key: 'cap-sep1', className: 'sw-cov-edsep' }),
        ...ALIGN_OPTIONS.map((opt) => h('button', {
          key: opt.align,
          type: 'button',
          className: 'sw-cov-edbtn' + (align === opt.align ? ' on' : ''),
          title: opt.title,
          onMouseDown: onDown,
          onClick: () => updateBlock(b, { ...b, align: opt.align }),
        }, opt.label)),
        ...(isLiveLayout
          ? [
            h('span', { key: 'cap-sep-live', className: 'sw-cov-edsep' }),
            h('button', {
              key: 'cap-live-br',
              type: 'button',
              className: 'sw-cov-edbtn',
              title: '在当前光标处插入软换行',
              onMouseDown: onDown,
              onClick: () => triggerLiveBreak(b),
            }, '↵ 换行'),
            h('button', {
              key: 'cap-live-up',
              type: 'button',
              className: 'sw-cov-edbtn',
              title: '在题注上方插入空行',
              onMouseDown: onDown,
              onClick: () => props.onChange(insertCoverBlockBefore(props.md, b, '【封面空行】')),
            }, '↑ 空行'),
            h('button', {
              key: 'cap-live-dn',
              type: 'button',
              className: 'sw-cov-edbtn',
              title: '在题注下方插入空行',
              onMouseDown: onDown,
              onClick: () => props.onChange(insertCoverBlockAfter(props.md, b, '【封面空行】')),
            }, '↓ 空行'),
            ...(hasVars
              ? [h('button', {
                key: 'cap-live-expand-plain',
                type: 'button',
                className: 'sw-cov-edbtn',
                title: '将光标处变量转为当前项目纯文本，以便手动换行',
                onMouseDown: onDown,
                onClick: () => triggerLiveExpandPlain(b),
              }, '展开为纯文本')]
              : []),
          ]
          : []),
        h('span', { key: 'cap-sep2', className: 'sw-cov-edsep' }),
        h('button', {
          key: 'cap-del',
          type: 'button',
          className: 'sw-cov-edbtn danger',
          onMouseDown: onDown,
          onClick: () => { props.onChange(deleteCoverBlockSlice(props.md, b)); props.onSelect(null) },
        }, '删除'),
      ]),
      isLiveLayout
        ? h(CoverLiveEditable, {
          value: b.text,
          resolver: props.varResolver,
          initialCaret: props.initialCaretRef.current,
          handleRef: (hdl) => { props.activeLiveEditRef.current = hdl },
          onCaretChange: (sel) => { props.activeLiveSelRef.current = { blockId: b.id, start: sel.start, end: sel.end } },
          style: { ...typoStyle, marginTop: 0, marginBottom: 0 },
          onChange: (next) => updateBlock(b, { ...b, text: next }),
          onCommit: () => props.onSelect(null),
          onToast: props.onToast,
          onSetAlign: (al) => updateBlock(b, { ...b, align: al }),
          allowJustify: false,
        })
        : h(CoverAutoTextarea, {
          value: b.text,
          placeholder: '输入题注文字',
          initialCaret: props.initialCaretRef.current,
          textareaRef: (el) => { props.activeTextAreaRef.current = el },
          onCaretChange: (sel) => { props.activeTextSelRef.current = { blockId: b.id, start: sel.start, end: sel.end } },
          style: { ...typoStyle, marginTop: 0, marginBottom: 0 },
          onChange: (next) => updateBlock(b, { ...b, text: next }),
          onCommit: () => props.onSelect(null),
          onSetAlign: (al) => updateBlock(b, { ...b, align: al }),
          allowJustify: false,
        }),
    )
  }

  const renderFormTableBlock = (b: CoverFormTableBlock): unknown => {
    const active = props.activeId === b.id
    const hint = props.tableHintMap.get(b.id)
    const catTbl = props.formCatalog?.tables.find((t) => t.key === b.formTableKey)
    const showPlaceholder = props.renderMode === 'placeholder' || (hint?.kind !== 'table' && (catTbl == null || catTbl.columns.length === 0))
    const previewRows: string[][] | null = !showPlaceholder
      ? (hint?.kind === 'table' && hint.rows != null
        ? hint.rows
        : (catTbl != null && catTbl.columns.length > 0
          ? [
              catTbl.columns.map((c) => c.label),
              ...catTbl.rows.map((r) => catTbl.columns.map((c) => (r[c.key] == null ? '' : String(r[c.key])))),
            ]
          : null))
      : null
    const effStyle: CoverTableStyle = b.tableStyle ?? (b.borderless ? 'borderless' : (props.format?.table.style ?? 'grid'))
    return h('div', {
      key: b.id,
      className: 'sw-cov-edblock' + (active ? ' active' : ''),
      style: { margin: '6pt 0', position: 'relative' },
      onClick: (e: MouseEvent) => { e.stopPropagation(); props.onSelect(active ? null : b.id) },
    },
      active
        ? renderBlockBar('动态表单表编辑工具条', [
          h('span', { key: 'ft-lbl', className: 'sw-cov-edlbl' }, '动态表: ' + (catTbl?.label || b.formTableKey)),
          h(ToolbarSelect, {
            key: 'ft-bdr',
            btnClassName: useRibbonPortal ? 'sw-be-sel' : undefined,
            style: { maxWidth: '126px' },
            ariaLabel: '动态表格边框预设',
            title: '动态表格边框预设',
            value: b.tableStyle ?? '',
            menuMinWidth: 132,
            options: [
              { value: '', label: '边框:随样式库' },
              ...(['doubleOuter', 'grid', 'threeLine', 'borderless'] as CoverTableStyle[]).map((ts) => ({
                value: ts,
                label: TABLE_STYLE_LABELS[ts],
              })),
            ],
            onChange: (v) => {
              const tv = v as CoverTableStyle | ''
              updateBlock(b, { ...b, tableStyle: tv === '' ? undefined : tv, borderless: tv === 'borderless' })
            },
          }),
          renderMoveButtons(b),
          h('button', {
            key: 'ft-del',
            type: 'button',
            className: 'sw-cov-edbtn danger',
            onMouseDown: (e: MouseEvent) => e.preventDefault(),
            onClick: () => { props.onChange(deleteCoverBlockSlice(props.md, b)); props.onSelect(null) },
          }, '删除'),
        ])
        : null,
      previewRows != null && previewRows.length > 0
        ? h('div', null,
          h('span', { className: 'sw-cov-edtbl-tag' },
            '动态表单表 · ' + (catTbl?.label || b.formTableKey) + ' (' + TABLE_STYLE_LABELS[effStyle] + ')'),
          renderInteractiveTable({
            kind: 'table',
            id: b.id,
            start: b.start,
            end: b.end,
            raw: b.raw,
            borderless: effStyle === 'borderless',
            tableStyle: effStyle,
            headers: previewRows[0] ?? [],
            aligns: (previewRows[0] ?? []).map(() => 'left'),
            rows: previewRows.slice(1),
            rawRows: previewRows,
          }, hint?.kind === 'table' ? hint : undefined, props.format, landscape),
        )
        : h('div', {
          style: {
            border: '1px dashed #60a5fa',
            background: '#eff6ff',
            color: '#1d4ed8',
            padding: '8px 12px',
            borderRadius: '6px',
            fontSize: '12pt',
            textAlign: 'center',
          },
        }, '【动态表单表格】' + (catTbl?.label ? catTbl.label + ' · ' : '') + '{{table:' + b.formTableKey + '}}'),
    )
  }

  const renderBlankBlock = (b: CoverBlankBlock): unknown => {
    const st = resolveCoverTextStyle(b, props.format?.body ?? null)
    const n = Math.max(1, b.count)
    return h('div', {
      key: b.id,
      className: 'sw-cov-edblank',
      onClick: (e: MouseEvent) => e.stopPropagation(),
    },
      ...Array.from({ length: n }, (_, idx) => h('div', {
        key: idx,
        className: 'sw-covblank',
        style: {
          fontFamily: cssFontFamily(st.font, st.westFont),
          fontSize: String(st.size) + 'pt',
          lineHeight: coverWordLineHeight(st.lineSpacing),
          marginTop: String(st.spaceBefore) + 'pt',
          marginBottom: String(st.spaceAfter) + 'pt',
        },
      }, '\u00a0')),
      h('div', { className: 'sw-cov-blankbar' },
        h('span', { className: 'sw-cov-edlbl' }, '空行 ×' + String(n)),
        h('button', {
          type: 'button',
          className: 'sw-cov-edbtn',
          title: '增加一行空行',
          onClick: () => updateBlock(b, { ...b, count: Math.min(30, n + 1) }),
        }, '+'),
        h('button', {
          type: 'button',
          className: 'sw-cov-edbtn',
          title: n > 1 ? '减少一行空行' : '删除该空行',
          onClick: () => {
            if (n > 1) updateBlock(b, { ...b, count: n - 1 })
            else props.onChange(deleteCoverBlockSlice(props.md, b))
          },
        }, '−'),
        h('button', {
          type: 'button',
          className: 'sw-cov-edbtn danger',
          onClick: () => props.onChange(deleteCoverBlockSlice(props.md, b)),
        }, '删除'),
      ),
    )
  }

  const renderBodyImage = (b: CoverImageBlock): unknown => {
    const imgW = b.width != null && b.width > 0 ? Math.min(b.width, maxImgCm) : COVER_A4_DEFAULT_IMG_CM
    const url = resolveImgUrl(b.path)
    const active = props.activeId === b.id
    return h('div', {
      key: b.id,
      className: 'sw-covimg sw-cov-edblock' + (active ? ' active' : ''),
      style: b.align != null ? { textAlign: b.align } : undefined,
      title: '点击调整图片宽度与对齐',
      onClick: (e: MouseEvent) => { e.stopPropagation(); props.onSelect(active ? null : b.id) },
    },
      active ? renderImageEditorBar(b) : null,
      url !== ''
        ? h(RotatedImage, {
          src: url,
          alt: '封面图片',
          rotate: b.rotate,
          style: { width: String(imgW) + 'cm' },
          onLoad: measurePage,
        })
        : h('span', { className: 'sw-dim' }, '[图片] ' + b.path),
    )
  }

  const renderTableBlock = (b: CoverTableBlock): unknown => {
    const active = props.activeId === b.id
    const styleLbl = b.tableStyle != null ? TABLE_STYLE_LABELS[b.tableStyle] : (b.borderless ? '无边框' : '')
    const effTblStyle = b.tableStyle ?? (b.borderless ? 'borderless' : undefined)
    if (active) {
      return h('div', {
        key: b.id,
        className: 'sw-cov-edtbl active',
        onClick: (e: MouseEvent) => e.stopPropagation(),
      },
        h(UnifiedTableGrid, {
          tableId: b.id,
          mode: 'inline',
          autoMerge: false,
          table: {
            headers: b.headers,
            aligns: b.aligns,
            rows: b.rows,
            ...(effTblStyle != null ? { tableStyle: effTblStyle } : {}),
            ...(b.fontSize != null ? { fontSize: b.fontSize } : {}),
            ...(b.colWidths != null ? { colWidths: b.colWidths } : {}),
            ...(b.rowHeights != null ? { rowHeights: b.rowHeights } : {}),
            ...(b.formulas != null ? { formulas: b.formulas } : {}),
          },
          format: props.format ?? null,
          formFields: props.formCatalog?.fields,
          cmdRef: props.activeTableCmdRef,
          tableStyleOverride: effTblStyle,
          contentWidthCm,
          toolbarPortalTarget: props.toolbarPortalTarget,
          onChange: (nextTbl) => {
            updateBlock(b, {
              ...b,
              borderless: nextTbl.tableStyle === 'borderless',
              tableStyle: nextTbl.tableStyle,
              fontSize: nextTbl.fontSize,
              headers: nextTbl.headers,
              aligns: nextTbl.aligns,
              rows: nextTbl.rows,
              colWidths: nextTbl.colWidths,
              rowHeights: nextTbl.rowHeights,
              formulas: nextTbl.formulas,
            })
          },
          onOpenModal: () => {
            props.onSelect(null)
            props.onEditTable(b)
          },
          onRemove: () => {
            props.onSelect(null)
            props.onChange(deleteCoverBlockSlice(props.md, b))
          },
          onDone: () => props.onSelect(null),
        }),
      )
    }
    return h('div', {
      key: b.id,
      className: 'sw-cov-edtbl',
      title: '点击原地编辑表格（支持真合并、底纹/字体色、拖拽调列宽行高、Excel 粘贴，并可点击「放大编辑」进入大窗）',
      onClick: (e: MouseEvent) => { e.stopPropagation(); props.onSelect(b.id) },
    },
      h('span', { className: 'sw-cov-edtbl-tag' },
        '点击原地编辑表格' + (styleLbl !== '' ? ' · ' + styleLbl : '')),
      renderInteractiveTable(
        b,
        props.tableHintMap.get(b.id),
        props.format,
        landscape,
        contentWidthCm,
        props.varResolver.resolveText,
        !props.isLiveMode,
      ),
    )
  }

  const orientTag = landscape ? '（横向）' : ''
  const pageBadge = props.totalPages === 1
    ? '第 1 页' + orientTag
    : '第 ' + String(props.pageIndex + 1) + ' 页 / 共 ' + String(props.totalPages) + ' 页' + orientTag

  return h('div', {
    className: 'sw-covslot-wrap',
    style: { width: String(slotW) + 'px' },
  },
    h('div', {
      className: 'sw-covslot' + (overflow ? ' over' : ''),
      style: { width: String(slotW) + 'px', height: String(slotH) + 'px' },
      onClick: () => props.onSelect(null),
    },
      h('div', {
        ref: pageRef,
        className: 'sw-covpage' + (landscape ? ' landscape' : ''),
        style: {
          ...(scale < 1 ? { transform: 'scale(' + String(scale) + ')' } : {}),
          padding: `${mTop}cm ${mRight}cm ${mBot}cm ${mLeft}cm`,
        },
      },
        ...bgImages.map((b) => {
          const url = resolveImgUrl(b.path)
          return url !== ''
            ? h(RotatedImage, {
              key: b.id,
              src: url,
              alt: '封面背景',
              rotate: b.rotate,
              className: 'sw-covbg' + (b.width != null && b.width > 0 ? ' wm' : ''),
              style: b.width != null && b.width > 0 ? { width: String(Math.min(b.width, paperWCm)) + 'cm' } : undefined,
            })
            : null
        }),
        hdrImages.length === 0
          ? null
          : h('div', { className: 'sw-covhdr' },
            ...hdrImages.map((b) => {
              const imgW = b.width != null && b.width > 0 ? Math.min(b.width, paperWCm) : COVER_A4_DEFAULT_IMG_CM
              const url = resolveImgUrl(b.path)
              const active = props.activeId === b.id
              return h('div', {
                key: b.id,
                className: 'sw-covhdr-img sw-cov-edblock' + (active ? ' active' : ''),
                style: b.align != null ? { textAlign: b.align } : undefined,
                onClick: (e: MouseEvent) => { e.stopPropagation(); props.onSelect(active ? null : b.id) },
                onContextMenu: (e: MouseEvent) => props.onBlockContextMenu(e, b, landscape),
              },
                active ? renderImageEditorBar(b) : null,
                url !== ''
                  ? h(RotatedImage, { src: url, alt: '封面页眉图片', rotate: b.rotate, style: { width: String(imgW) + 'cm' } })
                  : h('span', { className: 'sw-dim' }, '[页眉图] ' + b.path),
              )
            }),
          ),
        ftrImages.length === 0
          ? null
          : h('div', { className: 'sw-covftr' },
            ...ftrImages.map((b) => {
              const imgW = b.width != null && b.width > 0 ? Math.min(b.width, paperWCm) : COVER_A4_DEFAULT_IMG_CM
              const url = resolveImgUrl(b.path)
              const active = props.activeId === b.id
              return h('div', {
                key: b.id,
                className: 'sw-covftr-img sw-cov-edblock' + (active ? ' active' : ''),
                style: b.align != null ? { textAlign: b.align } : undefined,
                onClick: (e: MouseEvent) => { e.stopPropagation(); props.onSelect(active ? null : b.id) },
                onContextMenu: (e: MouseEvent) => props.onBlockContextMenu(e, b, landscape),
              },
                active ? renderImageEditorBar(b) : null,
                url !== ''
                  ? h(RotatedImage, { src: url, alt: '封面页脚图片', rotate: b.rotate, style: { width: String(imgW) + 'cm' } })
                  : h('span', { className: 'sw-dim' }, '[页脚图] ' + b.path),
              )
            }),
          ),
        h('div', { className: 'sw-covbody' },
          bodyBlocks.length === 0
            ? h('div', { className: 'sw-cov-empty-page' }, '本页暂无内容，点击纸页下方按钮添加文字、表格或 AI 块')
            : bodyBlocks.map((b) => {
              let inner: unknown = null
              if (b.kind === 'text') inner = renderTextBlock(b)
              else if (b.kind === 'heading') inner = renderHeadingBlock(b)
              else if (b.kind === 'figureCaption' || b.kind === 'tableCaption') inner = renderCaptionBlock(b)
              else if (b.kind === 'formTable') inner = renderFormTableBlock(b)
              else if (b.kind === 'ai') inner = renderAiBlock(b)
              else if (b.kind === 'blank') inner = renderBlankBlock(b)
              else if (b.kind === 'image') inner = renderBodyImage(b)
              else if (b.kind === 'table') inner = renderTableBlock(b)
              if (inner == null) return null
              const isDraggingOver = dragOverId === b.id && dragBlockId != null && dragBlockId !== b.id
              return h('div', {
                key: b.id,
                draggable: props.activeId !== b.id,
                style: isDraggingOver ? { outline: '2px dashed #3b82f6', outlineOffset: '2px', borderRadius: '4px' } : undefined,
                onContextMenu: (e: MouseEvent) => props.onBlockContextMenu(e, b, landscape),
                onDragStart: (e: DragEvent) => {
                  const tag = (e.target as HTMLElement | null)?.tagName
                  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'BUTTON') {
                    e.preventDefault()
                    return
                  }
                  setDragBlockId(b.id)
                  if (e.dataTransfer != null) {
                    e.dataTransfer.effectAllowed = 'move'
                    e.dataTransfer.setData('text/plain', b.id)
                  }
                },
                onDragOver: (e: DragEvent) => {
                  if (dragBlockId == null || dragBlockId === b.id) return
                  e.preventDefault()
                  if (dragOverId !== b.id) setDragOverId(b.id)
                },
                onDragLeave: () => {
                  if (dragOverId === b.id) setDragOverId(null)
                },
                onDrop: (e: DragEvent) => {
                  e.preventDefault()
                  const fromId = dragBlockId
                  setDragBlockId(null)
                  setDragOverId(null)
                  if (fromId == null || fromId === b.id) return
                  const fromBlock = bodyBlocks.find((x) => x.id === fromId)
                  if (fromBlock == null) return
                  props.onChange(moveCoverBlock(props.md, fromBlock, b))
                },
                onDragEnd: () => {
                  setDragBlockId(null)
                  setDragOverId(null)
                },
              }, inner)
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
      h('div', {
        className: 'sw-covbadges',
        onClick: (e: MouseEvent) => e.stopPropagation(),
      },
        overflow
          ? h('span', { className: 'sw-covbadge warn' }, '超出单页高度（约占 ' + String(estPages) + ' 页）')
          : null,
        h('div', {
          ref: marginsPopRef,
          className: 'sw-covmar-wrap',
          onClick: (e: MouseEvent) => e.stopPropagation(),
        },
          h('button', {
            type: 'button',
            className: 'sw-covbadge act' + (!marginsSame(props.page.margins, STD_PAGE_MARGINS) ? ' custom' : ''),
            title: !marginsSame(props.page.margins, STD_PAGE_MARGINS)
              ? `页边距：上 ${mTop} / 下 ${mBot} / 左 ${mLeft} / 右 ${mRight} cm`
              : '调整本页页边距（默认：上 2.54 / 下 2.54 / 左 3.17 / 右 3.17 cm）',
            onClick: (e: MouseEvent) => {
              e.stopPropagation()
              setMarginsOpen((v) => {
                if (!v) {
                  setMarginDraft({
                    top: String(mTop),
                    bottom: String(mBot),
                    left: String(mLeft),
                    right: String(mRight),
                  })
                }
                return !v
              })
            },
          }, '页边距'),
          marginsOpen
            ? h('div', {
              className: 'sw-covmar-pop',
              role: 'dialog',
              'aria-label': '页面页边距设置',
              onClick: (e: MouseEvent) => e.stopPropagation(),
              onMouseDown: (e: MouseEvent) => e.stopPropagation(),
            },
              h('div', { className: 'sw-covmar-head' },
                h('span', null, '页边距 (cm)'),
                h('span', { className: 'sw-covmar-cw' }, '版心宽 ' + contentWidthCm.toFixed(2) + 'cm'),
              ),
              h('div', { className: 'sw-covmar-presets' },
                ...PAGE_MARGIN_PRESETS.map((preset) => {
                  const activePreset = marginsSame(props.page.margins, preset.margins)
                  return h('button', {
                    key: preset.label,
                    type: 'button',
                    className: 'sw-covmar-preset' + (activePreset ? ' on' : ''),
                    onClick: () => applyPageMargins(preset.margins),
                  }, preset.label)
                }),
              ),
              h('div', { className: 'sw-covmar-grid' },
                ...([
                  ['top', '上'],
                  ['bottom', '下'],
                  ['left', '左'],
                  ['right', '右'],
                ] as const).map(([key, label]) => h('label', { key, className: 'sw-covmar-field' },
                  h('span', null, label),
                  h('input', {
                    type: 'number',
                    min: 0.5,
                    max: 8,
                    step: 0.1,
                    value: marginDraft[key],
                    'aria-label': label + '边距 (cm)',
                    onChange: (e: { target: { value: string } }) => setMarginDraft((prev) => ({ ...prev, [key]: e.target.value })),
                    onKeyDown: (e: KeyboardEvent) => {
                      e.stopPropagation()
                      if (e.key === 'Enter') {
                        e.preventDefault()
                        applyPageMargins({
                          top: Number(marginDraft.top),
                          bottom: Number(marginDraft.bottom),
                          left: Number(marginDraft.left),
                          right: Number(marginDraft.right),
                        })
                      } else if (e.key === 'Escape') {
                        setMarginsOpen(false)
                      }
                    },
                  }),
                )),
              ),
              h('div', { className: 'sw-covmar-foot' },
                h('button', {
                  type: 'button',
                  className: 'sw-covmar-btn',
                  onClick: resetPageMargins,
                }, '恢复常规'),
                h('button', {
                  type: 'button',
                  className: 'sw-covmar-btn pri',
                  onClick: () => applyPageMargins({
                    top: Number(marginDraft.top),
                    bottom: Number(marginDraft.bottom),
                    left: Number(marginDraft.left),
                    right: Number(marginDraft.right),
                  }),
                }, '应用'),
              ),
            )
            : null,
        ),
        h('button', {
          type: 'button',
          className: 'sw-covbadge act',
          title: '切换本页纵向 / 横向纸张',
          onClick: toggleOrientation,
        }, landscape ? '切纵向' : '切横向'),
        props.page.pageBreakBlock != null
          ? h('button', {
            type: 'button',
            className: 'sw-covbadge act danger',
            title: '删除此分页符（与上一页合并）',
            onClick: deletePageBreak,
          }, '删分页')
          : null,
        props.page.orientationBlock != null
          ? h('button', {
            type: 'button',
            className: 'sw-covbadge act danger',
            title: '删除此页面方向分节符',
            onClick: () => { if (props.page.orientationBlock != null) deleteDirectiveBlock(props.page.orientationBlock) },
          }, '删方向')
          : null,
        h('span', { className: 'sw-covbadge' }, pageBadge),
      ),
    ),
  )
}

export function CoverInteractivePreview(props: {
  md: string
  onChange: (nextMd: string) => void
  previewLines?: CoverPreviewLineLite[]
  onEditTable: (block: CoverTableBlock) => void
  onActiveBlockChange?: (blockId: string | null) => void
  editorCmdRef?: { current: CoverEditorCommandHandle | null }
  fitMode?: 'page' | 'width'
  format?: DocFormatRecord | null
  formCatalog?: ProjectFormCatalogLite | null
  renderMode?: 'values' | 'placeholder'
  chapters?: CoverChapterOptionLite[]
  aiSlotValues?: Record<string, string>
  aiGeneratingKeys?: string[]
  enableAiBlock?: boolean
  onRegenerateAiSlot?: (slot: { key: string; prompt: string; deps: string[] }) => void
  onUpdateAiSlotValue?: (key: string, value: string) => void
  onToast?: (msg: string) => void
  toolbarPortalTarget?: HTMLElement | null
}): unknown {
  const deskRef = useRef<HTMLDivElement | null>(null)
  const splitOriginRef = useRef<CoverSplitOriginRecord[]>([])
  const activeTextAreaRef = useRef<HTMLTextAreaElement | null>(null)
  const activeTextSelRef = useRef<{ blockId: string; start: number; end: number } | null>(null)
  const activeLiveEditRef = useRef<CoverLiveEditableHandle | null>(null)
  const activeLiveSelRef = useRef<{ blockId: string; start: number; end: number } | null>(null)
  const activeTableCmdRef = useRef<UnifiedTableGridHandle | null>(null)
  const initialCaretRef = useRef<'start' | 'end' | number>('end')
  const [deskSize, setDeskSize] = useState<{ w: number; h: number }>({ w: 0, h: 0 })
  const [activeId, setActiveIdRaw] = useState<string | null>(null)
  const [blockCtxMenu, setBlockCtxMenu] = useState<{
    x: number
    y: number
    block: CoverBlock
    pageLandscape: boolean
    selectedText: string
  } | null>(null)
  const blockCtxMenuRef = useRef<HTMLDivElement | null>(null)
  const [localToast, setLocalToast] = useState<string | null>(null)
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const renderInBodyPortal = (node: unknown): unknown => (
    typeof document !== 'undefined' && document.body != null ? createPortal(node as any, document.body) : node
  )
  const triggerToast = (msg: string): void => {
    if (props.onToast != null) {
      props.onToast(msg)
      return
    }
    setLocalToast(msg)
    if (toastTimerRef.current != null) clearTimeout(toastTimerRef.current)
    toastTimerRef.current = setTimeout(() => { setLocalToast(null) }, 2600)
  }
  useEffect(() => () => {
    if (toastTimerRef.current != null) clearTimeout(toastTimerRef.current)
  }, [])
  useLayoutEffect(() => {
    if (blockCtxMenu == null) return
    const el = blockCtxMenuRef.current
    if (el == null) return
    const rect = el.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return
    const next = clampCtxMenuPos(blockCtxMenu.x, blockCtxMenu.y, Math.ceil(rect.width), Math.ceil(rect.height))
    if (next.left !== blockCtxMenu.x || next.top !== blockCtxMenu.y) {
      setBlockCtxMenu((cur) => (cur == null ? null : { ...cur, x: next.left, y: next.top }))
    }
  }, [blockCtxMenu])
  useEffect(() => {
    if (blockCtxMenu == null || typeof window === 'undefined') return
    const onDown = (ev: MouseEvent): void => {
      const t = ev.target as HTMLElement | null
      if (t?.closest?.('.sw-be-ctx') == null) setBlockCtxMenu(null)
    }
    const onKey = (ev: KeyboardEvent): void => {
      if (ev.key === 'Escape') setBlockCtxMenu(null)
    }
    const onScroll = (): void => setBlockCtxMenu(null)
    window.addEventListener('mousedown', onDown, true)
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('scroll', onScroll, true)
    window.addEventListener('resize', onScroll)
    return () => {
      window.removeEventListener('mousedown', onDown, true)
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('resize', onScroll)
    }
  }, [blockCtxMenu != null])
  const handleBlockContextMenu = (e: MouseEvent, block: CoverBlock, pageLandscape: boolean): void => {
    if (e.defaultPrevented) return
    e.preventDefault()
    e.stopPropagation()
    const sel = typeof window !== 'undefined' ? String(window.getSelection?.()?.toString() ?? '').trim() : ''
    const pos = clampCtxMenuPos(e.clientX, e.clientY, 224, 360)
    setBlockCtxMenu({ x: pos.left, y: pos.top, block, pageLandscape, selectedText: sel })
  }
  const blocks = useMemo(() => parseCoverBlocks(props.md), [props.md])

  const setActiveId = (
    id: string | null,
    initialCaret: 'start' | 'end' | number = 'end',
    skipEmptyNormalize = false,
  ): void => {
    let nextId = id
    // 失焦或切换块时，若原活动普通段落已留空（用户按回车或工具栏留出空行），一律稳定序列化为【封面空行】
    // 显式删除 / Backspace 合并 / 拆段切块时传 skipEmptyNormalize=true，避免覆盖已有修改
    if (!skipEmptyNormalize && activeId != null && activeId !== id) {
      const prev = blocks.find((b) => b.id === activeId)
      if (prev != null && prev.kind === 'text' && prev.text.trim() === '') {
        const targetBefore = id != null ? (blocks.find((b) => b.id === id) ?? null) : null
        const blankSlice = serializeCoverBlock({
          kind: 'blank',
          id: prev.id,
          start: prev.start,
          end: prev.end,
          raw: prev.raw,
          count: 1,
          extraModifiers: [],
          ...(prev.spaceBefore != null ? { spaceBefore: prev.spaceBefore } : {}),
          ...(prev.spaceAfter != null ? { spaceAfter: prev.spaceAfter } : {}),
          ...(prev.lineSpacing != null ? { lineSpacing: prev.lineSpacing } : {}),
        })
        const nextMd = replaceCoverBlockSlice(props.md, prev, blankSlice)
        if (nextMd !== props.md) {
          if (targetBefore != null) {
            const delta = nextMd.length - props.md.length
            const shiftedStart = targetBefore.start > prev.start ? targetBefore.start + delta : targetBefore.start
            const nextBlocks = parseCoverBlocks(nextMd)
            const remapped = nextBlocks.find((nb) => nb.kind === targetBefore.kind && nb.start === shiftedStart)
              ?? nextBlocks.find((nb) => nb.kind === targetBefore.kind && nb.raw === targetBefore.raw)
            nextId = remapped?.id ?? null
          }
          props.onChange(nextMd)
        }
      }
    }
    initialCaretRef.current = initialCaret
    setActiveIdRaw(nextId)
    props.onActiveBlockChange?.(nextId)
  }
  const fitMode = props.fitMode ?? 'width'
  const pages = useMemo(() => splitBlocksIntoPages(blocks), [blocks])
  const hints = useMemo(() => buildRenderHints(props.previewLines), [props.previewLines])
  const hasLiveValues = useMemo(() => hasLiveCoverValues(props.formCatalog), [props.formCatalog])
  const isLiveMode = props.renderMode === 'placeholder'
    ? false
    : (props.renderMode === 'values' ? true : hasLiveValues)
  const varResolver = useMemo(() => createCoverVarResolver(props.formCatalog), [props.formCatalog])

  const tableHintMap = useMemo(() => {
    const tblMap = new Map<string, CoverPreviewLineLite>()
    let tbli = 0
    for (const b of blocks) {
      if (b.kind === 'table' || b.kind === 'formTable') {
        const rendered = hints.tableRendered[tbli]
        if (rendered != null) tblMap.set(b.id, rendered)
        tbli += 1
      }
    }
    return tblMap
  }, [blocks, hints])

  // 暴露给外层唯一「+ 插入 ▾」的受控命令句柄：精准感知当前焦点块/文本光标/表格单元格，彻底消除插入错乱
  const selectInsertedBlockAfter = (nextMd: string, insertAfterOffset: number): void => {
    const nextBlocks = parseCoverBlocks(nextMd)
    const hit = nextBlocks.find((nb) => nb.start >= insertAfterOffset) ?? nextBlocks[nextBlocks.length - 1]
    if (hit != null && hit.kind !== 'blank' && hit.kind !== 'pagebreak' && hit.kind !== 'orientation' && hit.kind !== 'margins') {
      setActiveId(hit.id, 'end')
    }
  }

  const cmdHandle: CoverEditorCommandHandle = {
    insertFormField: (key, label) => {
      const token = '{{' + key + '}}'
      const cur = activeId != null ? (blocks.find((b) => b.id === activeId) ?? null) : null
      // 1) 表格单元格激活：直接插入活动单元格光标处
      if (cur != null && cur.kind === 'table' && activeTableCmdRef.current != null) {
        activeTableCmdRef.current.insertTextAtActiveCell(token)
        return
      }
      // 2) 文本 / 标题 / 题注块激活
      if (cur != null && (cur.kind === 'text' || cur.kind === 'heading' || cur.kind === 'figureCaption' || cur.kind === 'tableCaption')) {
        if (isLiveMode) {
          if (activeLiveEditRef.current != null) {
            activeLiveEditRef.current.insertTokenAtCaret(token)
            return
          }
          const savedSel = activeLiveSelRef.current?.blockId === cur.id ? activeLiveSelRef.current : null
          const s = savedSel?.start ?? cur.text.length
          const e = savedSel?.end ?? cur.text.length
          const ins = insertTokenAtCaret(cur.text, s, e, token)
          activeLiveSelRef.current = { blockId: cur.id, start: ins.caret, end: ins.caret }
          props.onChange(replaceCoverBlockSlice(props.md, cur, serializeCoverBlock({ ...cur, text: ins.text })))
          return
        }
        const ta = activeTextAreaRef.current
        const curText = ta != null ? ta.value : cur.text
        const liveSel = ta != null && typeof ta.selectionStart === 'number' && typeof ta.selectionEnd === 'number' && document.activeElement === ta
        const savedSel = activeTextSelRef.current?.blockId === cur.id ? activeTextSelRef.current : null
        const s = liveSel ? (ta.selectionStart as number) : (savedSel?.start ?? curText.length)
        const e = liveSel ? (ta.selectionEnd as number) : (savedSel?.end ?? curText.length)
        const ins = insertTokenAtCaret(curText, s, e, token)
        activeTextSelRef.current = { blockId: cur.id, start: ins.caret, end: ins.caret }
        props.onChange(replaceCoverBlockSlice(props.md, cur, serializeCoverBlock({ ...cur, text: ins.text })))
        if (ta != null && typeof requestAnimationFrame === 'function') {
          requestAnimationFrame(() => {
            if (activeTextAreaRef.current != null) {
              activeTextAreaRef.current.focus({ preventScroll: true })
              try { activeTextAreaRef.current.setSelectionRange(ins.caret, ins.caret) } catch { /* ignore */ }
            }
          })
        }
        return
      }
      // 3) 无激活文本/表格块：追加到文档末尾（规范段落）并自动选中
      const snippet = '【段落】' + label + '：' + token
      const baseEnd = cur != null ? cur.end : props.md.length
      const nextMd = insertCoverBlockAfter(props.md, cur, snippet)
      props.onChange(nextMd)
      selectInsertedBlockAfter(nextMd, baseEnd)
    },
    insertPageDirective: (directive) => {
      const cur = activeId != null ? (blocks.find((b) => b.id === activeId) ?? null) : null
      if (cur != null && (cur.kind === 'text' || cur.kind === 'heading')) {
        const val = isLiveMode
          ? (activeLiveEditRef.current?.getRawValue() ?? cur.text)
          : (activeTextAreaRef.current?.value ?? cur.text)
        const pos = isLiveMode
          ? (activeLiveEditRef.current?.getRawSelection()?.start ?? (activeLiveSelRef.current?.blockId === cur.id ? activeLiveSelRef.current.start : null))
          : (activeTextAreaRef.current != null && typeof activeTextAreaRef.current.selectionStart === 'number'
            ? activeTextAreaRef.current.selectionStart
            : null)
        if (pos != null) {
          if (pos > 0 && pos < val.length) {
            const beforeText = val.slice(0, pos)
            const afterText = val.slice(pos)
            splitOriginRef.current.push({ beforeTrim: beforeText.trim(), afterTrim: afterText.trim() })
            if (splitOriginRef.current.length > 50) splitOriginRef.current.shift()
            const beforeMd = serializeCoverBlock({ ...cur, text: beforeText })
            const afterMd = serializeCoverBlock({ ...cur, text: afterText })
            const eol = props.md.includes('\r\n') ? '\r\n' : '\n'
            props.onChange(replaceCoverBlockSlice(props.md, cur, beforeMd + eol + directive + eol + afterMd))
            setActiveId(null)
            return
          }
          if (pos === 0 && val.length > 0) {
            const eol = props.md.includes('\r\n') ? '\r\n' : '\n'
            const synced = serializeCoverBlock({ ...cur, text: val })
            props.onChange(replaceCoverBlockSlice(props.md, cur, directive + eol + synced))
            setActiveId(null)
            return
          }
          if (val !== cur.text) {
            const eol = props.md.includes('\r\n') ? '\r\n' : '\n'
            const synced = serializeCoverBlock({ ...cur, text: val })
            props.onChange(replaceCoverBlockSlice(props.md, cur, synced + eol + directive))
            setActiveId(null)
            return
          }
        }
      }
      props.onChange(insertCoverBlockAfter(props.md, cur, directive))
      setActiveId(null)
    },
    insertBlock: (kind, payload) => {
      let baseMd = props.md
      let cur = activeId != null ? (blocks.find((b) => b.id === activeId) ?? null) : null
      // 先同步当前编辑框内尚未落盘的最新文字，避免插入新块丢字
      if (cur != null && (cur.kind === 'text' || cur.kind === 'heading' || cur.kind === 'figureCaption' || cur.kind === 'tableCaption')) {
        const latestText = isLiveMode
          ? (activeLiveEditRef.current?.getRawValue() ?? cur.text)
          : (activeTextAreaRef.current != null ? activeTextAreaRef.current.value.replace(/\r\n?/g, '\n') : cur.text)
        if (latestText !== cur.text) {
          const syncedSlice = serializeCoverBlock({ ...cur, text: latestText })
          baseMd = replaceCoverBlockSlice(baseMd, cur, syncedSlice)
          const reparsed = parseCoverBlocks(baseMd)
          cur = reparsed.find((nb) => nb.start === cur!.start && nb.kind === cur!.kind) ?? cur
        }
      }
      const inheritedAlign = cur != null && ('align' in cur) && cur.align != null ? cur.align : undefined
      let snippet = ''
      if (kind === 'paragraph') {
        snippet = '【段落' + (inheritedAlign != null ? '|' + coverAlignLabel(inheritedAlign) : '') + '】'
      } else if (kind === 'heading') {
        snippet = '【标题1】新标题'
      } else if (kind === 'table') {
        snippet = '【封面表格|全网格】\n| 列1 | 列2 |\n| :-- | :-- |\n|  |  |'
      } else if (kind === 'blank') {
        snippet = '【封面空行】'
      } else if (kind === 'figureCaption') {
        snippet = '【图注】图 1 示例图注'
      } else if (kind === 'tableCaption') {
        snippet = '【表注】表 1 示例表注'
      } else if (kind === 'formTable') {
        snippet = '【动态表格|全网格】' + (payload ?? '')
      } else if (kind === 'ai') {
        snippet = payload ?? serializeAiSlotToken('AI内容块', '请结合项目资料与依赖章节，撰写本块正文内容。', [])
      }
      if (snippet === '') return
      const afterOffset = cur != null ? cur.end : baseMd.length
      const nextMd = insertCoverBlockAfter(baseMd, cur, snippet)
      props.onChange(nextMd)
      selectInsertedBlockAfter(nextMd, afterOffset)
    },
  }

  if (props.editorCmdRef != null) {
    props.editorCmdRef.current = cmdHandle
  }
  useEffect(() => {
    if (props.editorCmdRef == null) return
    return () => {
      if (props.editorCmdRef != null) props.editorCmdRef.current = null
    }
  }, [props.editorCmdRef])

  useLayoutEffect(() => {
    const measureDesk = (): void => {
      const el = deskRef.current
      if (el == null) return
      const cs = typeof getComputedStyle === 'function' ? getComputedStyle(el) : null
      const padL = cs != null ? Number.parseFloat(cs.paddingLeft) || 0 : 0
      const padR = cs != null ? Number.parseFloat(cs.paddingRight) || 0 : 0
      const innerW = Math.max(0, el.clientWidth - padL - padR)
      const scrollHost = el.closest('.sw-covlib-canvas') ?? el.parentElement
      const availH = scrollHost != null ? scrollHost.clientHeight : 0
      if (innerW > 0) {
        setDeskSize((prev) => (prev.w === innerW && prev.h === availH ? prev : { w: innerW, h: availH }))
      }
    }
    measureDesk()
    const el = deskRef.current
    if (el == null || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(measureDesk)
    ro.observe(el)
    const host = el.closest('.sw-covlib-canvas') ?? el.parentElement
    if (host != null && host !== el) ro.observe(host)
    return () => ro.disconnect()
  }, [])

  const activeEditableBlock = useMemo(() => {
    if (activeId == null) return null
    const hit = blocks.find((b) => b.id === activeId)
    if (hit == null) return null
    if (hit.kind === 'blank' || hit.kind === 'pagebreak' || hit.kind === 'orientation' || hit.kind === 'margins') return null
    return hit
  }, [blocks, activeId])

  const placeholderPortal = props.toolbarPortalTarget != null && activeEditableBlock == null
    ? createPortal(
      h(RibbonPlaceholderBar, {
        hideDocActions: true,
        hint: '点击下方纸面中的段落、标题、表格或图片开始编辑',
      }),
      props.toolbarPortalTarget,
    )
    : null

  const toastPortal = localToast != null && typeof document !== 'undefined'
    ? createPortal(h('div', { className: 'sw-cov-livetoast', role: 'status' }, localToast), document.body)
    : null

  const blockCtxPortal = blockCtxMenu != null
    ? renderInBodyPortal((() => {
      const b = blockCtxMenu.block
      const curIsLand = blockCtxMenu.pageLandscape
      const selText = blockCtxMenu.selectedText
      const runDirective = (beforeDir: string | undefined, afterDir: string | undefined, toastMsg: string): void => {
        setBlockCtxMenu(null)
        const nextMd = insertCoverDirectiveAround(props.md, b, beforeDir, afterDir)
        if (nextMd !== props.md) props.onChange(nextMd)
        triggerToast(toastMsg)
      }
      const runInsertPara = (where: 'before' | 'after'): void => {
        setBlockCtxMenu(null)
        const res = insertCoverParagraphAround(props.md, b, where)
        props.onChange(res.md)
        const inserted = parseCoverBlocks(res.md).find((x) => x.start === res.insertOffset)
        if (inserted != null) setActiveId(inserted.id, 'start', true)
      }
      const runRotateImg = (delta: 90 | 270): void => {
        setBlockCtxMenu(null)
        if (b.kind !== 'image') return
        const nextRot = (((b.rotate ?? 0) + delta) % 360) as 0 | 90 | 180 | 270
        const nextMd = replaceCoverBlockSlice(props.md, b, serializeCoverBlock({ ...b, rotate: nextRot === 0 ? undefined : nextRot }))
        props.onChange(nextMd)
        triggerToast(nextRot === 0 ? '已复位图片方向（0°）' : '已旋转图片至 ' + String(nextRot) + '°')
      }
      return h('div', {
        ref: blockCtxMenuRef,
        className: 'sw-be-ctx',
        role: 'menu',
        style: { left: String(blockCtxMenu.x) + 'px', top: String(blockCtxMenu.y) + 'px' },
        onMouseDown: (ev: { stopPropagation(): void }) => ev.stopPropagation(),
      },
        selText !== ''
          ? h('button', {
            key: 'ctx-copy',
            type: 'button',
            role: 'menuitem',
            className: 'sw-be-ctx-item',
            onClick: () => {
              setBlockCtxMenu(null)
              if (typeof navigator !== 'undefined' && navigator.clipboard != null) {
                void navigator.clipboard.writeText(selText).then(() => triggerToast('已复制选中文字'))
              }
            },
          }, '复制选中文字')
          : null,
        selText !== '' ? h('div', { key: 'sep-copy', className: 'sw-ctxsep', role: 'separator' }) : null,
        b.kind === 'image'
          ? [
            h('button', {
              key: 'ctx-rot-l',
              type: 'button',
              role: 'menuitem',
              className: 'sw-be-ctx-item',
              onClick: () => runRotateImg(270),
            }, '↺ 左旋 90°'),
            h('button', {
              key: 'ctx-rot-r',
              type: 'button',
              role: 'menuitem',
              className: 'sw-be-ctx-item',
              onClick: () => runRotateImg(90),
            }, '↻ 右旋 90°'),
            h('div', { key: 'sep-rot', className: 'sw-ctxsep', role: 'separator' }),
          ]
          : null,
        h('button', {
          key: 'ctx-ins-before',
          type: 'button',
          role: 'menuitem',
          className: 'sw-be-ctx-item',
          onClick: () => runInsertPara('before'),
        }, '↑ 在上方插入段落'),
        h('button', {
          key: 'ctx-ins-after',
          type: 'button',
          role: 'menuitem',
          className: 'sw-be-ctx-item',
          onClick: () => runInsertPara('after'),
        }, '↓ 在下方插入段落'),
        h('div', { key: 'sep-sec', className: 'sw-ctxsep', role: 'separator' }),
        h('button', {
          key: 'ctx-pb-before',
          type: 'button',
          role: 'menuitem',
          className: 'sw-be-ctx-item',
          onClick: () => runDirective('【封面分页】', undefined, '已在此块前插入分页'),
        }, '⤓ 在此块前插入分页'),
        h('button', {
          key: 'ctx-pb-after',
          type: 'button',
          role: 'menuitem',
          className: 'sw-be-ctx-item',
          onClick: () => runDirective(undefined, '【封面分页】', '已在此块后插入分页'),
        }, '⤓ 在此块后插入分页'),
        h('button', {
          key: 'ctx-solo',
          type: 'button',
          role: 'menuitem',
          className: 'sw-be-ctx-item',
          onClick: () => runDirective('【封面分页】', '【封面分页】', '已将本块设为单独一页'),
        }, '✂ 将本块单独一页'),
        h('button', {
          key: 'ctx-solo-ori',
          type: 'button',
          role: 'menuitem',
          className: 'sw-be-ctx-item',
          onClick: () => runDirective(
            curIsLand ? '【封面分页|纵向】' : '【封面分页|横向】',
            curIsLand ? '【封面分页|横向】' : '【封面分页|纵向】',
            curIsLand ? '已将本块设为单独纵向页' : '已将本块设为单独横向页',
          ),
        }, curIsLand ? '⇄ 本块单独纵向页' : '⇄ 本块单独横向页'),
        h('button', {
          key: 'ctx-switch-ori',
          type: 'button',
          role: 'menuitem',
          className: 'sw-be-ctx-item',
          onClick: () => runDirective(
            curIsLand ? '【封面分页|纵向】' : '【封面分页|横向】',
            undefined,
            curIsLand ? '已从此处切为纵向页' : '已从此处切为横向页',
          ),
        }, curIsLand ? '⇄ 从此处切为纵向页' : '⇄ 从此处切为横向页'),
        h('div', { key: 'sep-del', className: 'sw-ctxsep', role: 'separator' }),
        h('button', {
          key: 'ctx-del',
          type: 'button',
          role: 'menuitem',
          className: 'sw-be-ctx-item danger',
          onClick: () => {
            setBlockCtxMenu(null)
            props.onChange(deleteCoverBlockSlice(props.md, b))
            setActiveId(null, 'end', true)
            triggerToast('已删除本块')
          },
        }, '🗑 删除本块'),
      )
    })())
    : null

  return h('div', {
    className: 'sw-covdesk',
    ref: deskRef,
    onClick: () => setActiveId(null),
  },
    placeholderPortal,
    toastPortal,
    blockCtxPortal,
    ...pages.map((p, idx) => h(CoverInteractivePage, {
      key: idx,
      page: p,
      pageIndex: idx,
      totalPages: pages.length,
      deskW: deskSize.w,
      deskH: deskSize.h,
      fitMode,
      md: props.md,
      allBlocks: blocks,
      splitOriginRef,
      activeId,
      initialCaretRef,
      activeTextAreaRef,
      activeTextSelRef,
      activeLiveEditRef,
      activeLiveSelRef,
      activeTableCmdRef,
      isLiveMode,
      varResolver,
      onToast: triggerToast,
      onBlockContextMenu: handleBlockContextMenu,
      onSelect: setActiveId,
      onChange: props.onChange,
      onEditTable: props.onEditTable,
      imageUrls: hints.imageUrls,
      tableHintMap,
      format: props.format,
      formCatalog: props.formCatalog,
      renderMode: props.renderMode,
      chapters: props.chapters,
      aiSlotValues: props.aiSlotValues,
      aiGeneratingKeys: props.aiGeneratingKeys,
      enableAiBlock: props.enableAiBlock,
      onRegenerateAiSlot: props.onRegenerateAiSlot,
      onUpdateAiSlotValue: props.onUpdateAiSlotValue,
      toolbarPortalTarget: props.toolbarPortalTarget,
    })),
  )
}

export const CoverVisualEditor = CoverInteractivePreview

/**
 * 将模板/封面 Markdown 实时转换为纯净只读 `CoverPreviewLineLite[]`（供 `[浏览 | 编辑]` 的浏览态渲染 `CoverPageCard` 使用）：
 * 同步保留未保存改动、图片 URL 映射、表单变量实值替换、AI 块已生成内容、表格合并与横/纵向分节。
 */
export function coverMdToPreviewLines(
  md: string,
  previewLines?: CoverPreviewLineLite[],
  formCatalog?: ProjectFormCatalogLite | null,
  aiSlotValues?: Record<string, string>,
  renderMode: 'values' | 'placeholder' = 'values',
): CoverPreviewLineLite[] {
  const isPlaceholder = renderMode === 'placeholder'
  const blocks = parseCoverBlocks(md)
  const hints = buildRenderHints(previewLines)
  const resolver = createCoverVarResolver(formCatalog)

  const out: CoverPreviewLineLite[] = []
  let tbli = 0

  for (const b of blocks) {
    if (b.kind === 'pagebreak') {
      out.push({ kind: 'pagebreak', ...(b.orientation != null ? { orientation: b.orientation } : {}) })
    } else if (b.kind === 'orientation') {
      out.push({ kind: 'orientation', orientation: b.orientation })
    } else if (b.kind === 'margins') {
      out.push({ kind: 'section', margins: b.margins })
    } else if (b.kind === 'blank') {
      const cnt = Math.max(1, b.count)
      for (let i = 0; i < cnt; i += 1) {
        out.push({
          kind: 'blank',
          ...(b.spaceBefore != null ? { spaceBefore: b.spaceBefore } : {}),
          ...(b.spaceAfter != null ? { spaceAfter: b.spaceAfter } : {}),
          ...(b.lineSpacing != null ? { lineSpacing: b.lineSpacing } : {}),
        })
      }
    } else if (b.kind === 'image') {
      const base = b.path.replace(/^.*[\\/]/, '')
      const imageUrl = hints.imageUrls.get(b.path) ?? (base !== '' ? hints.imageUrls.get(base) : undefined)
      out.push({
        kind: 'image',
        role: b.role,
        image: b.path,
        ...(imageUrl != null ? { imageUrl } : {}),
        ...(b.width != null ? { width: b.width } : {}),
        ...(b.align != null ? { align: b.align } : {}),
        ...(b.rotate != null && b.rotate !== 0 ? { rotate: b.rotate } : {}),
      })
    } else if (b.kind === 'heading') {
      out.push({
        kind: 'heading',
        level: b.level,
        text: isPlaceholder ? b.text : resolver.resolveText(b.text),
        ...(b.align != null ? { align: b.align } : {}),
        ...(b.spaceBefore != null ? { spaceBefore: b.spaceBefore } : {}),
        ...(b.spaceAfter != null ? { spaceAfter: b.spaceAfter } : {}),
        ...(b.lineSpacing != null ? { lineSpacing: b.lineSpacing } : {}),
      })
    } else if (b.kind === 'figureCaption' || b.kind === 'tableCaption') {
      out.push({
        kind: b.kind,
        text: isPlaceholder ? b.text : resolver.resolveText(b.text),
        ...(b.align != null ? { align: b.align } : {}),
      })
    } else if (b.kind === 'formTable') {
      const hint = hints.tableRendered[tbli]
      tbli += 1
      if (!isPlaceholder && hint != null && hint.kind === 'table' && hint.cells != null) {
        out.push(hint)
      } else {
        out.push({
          kind: 'formTable',
          formTableKey: b.formTableKey,
          ...(b.borderless != null ? { borderless: b.borderless } : {}),
          ...(b.tableStyle != null ? { tableStyle: b.tableStyle } : {}),
        })
      }
    } else if (b.kind === 'table') {
      tbli += 1
      const rawRows = [b.headers, ...b.rows]
      const fallbackGrid = parseTableMerges(rawRows, { auto: false })
      const cells: CoverPreviewCellLite[][] = fallbackGrid.cells.map((row) => row.map((c) => ({
        text: isPlaceholder ? c.text : resolver.resolveText(c.text),
        ...(c.colspan != null && c.colspan > 1 ? { colspan: c.colspan } : {}),
        ...(c.vmerge != null ? { vmerge: c.vmerge } : {}),
        ...(c.merged ? { merged: true } : {}),
        ...(c.shading != null ? { shading: c.shading } : {}),
        ...(c.vAlign != null ? { vAlign: c.vAlign } : {}),
        ...(c.align != null ? { align: c.align } : {}),
        ...(c.font != null ? { font: c.font } : {}),
        ...(c.fontSize != null ? { fontSize: c.fontSize } : {}),
        ...(c.borders != null ? { borders: c.borders } : {}),
      })))
      out.push({
        kind: 'table',
        cells,
        rows: rawRows,
        borderless: b.borderless,
        ...(b.tableStyle != null ? { tableStyle: b.tableStyle } : {}),
        ...(b.fontSize != null ? { fontSize: b.fontSize } : {}),
        colAligns: b.aligns.map((a) => (a === 'both' ? 'left' : a)),
        ...(b.colWidths != null ? { colWidths: b.colWidths } : {}),
        ...(b.rowHeights != null ? { rowHeights: b.rowHeights } : {}),
      })
    } else if (b.kind === 'ai') {
      const val = (aiSlotValues?.[b.aiKey] ?? '').trim()
      if (val === '') {
        out.push({
          kind: 'text',
          text: '〔待 AI 生成：' + b.aiKey + '〕',
          ...(b.font != null ? { font: b.font } : {}),
          ...(b.westFont != null ? { westFont: b.westFont } : {}),
          ...(b.size != null ? { size: b.size } : {}),
          ...(b.bold != null ? { bold: b.bold } : {}),
          ...(b.italic != null ? { italic: b.italic } : {}),
          ...(b.color != null ? { color: b.color } : {}),
          ...(b.align != null ? { align: b.align } : {}),
          ...(b.spaceBefore != null ? { spaceBefore: b.spaceBefore } : {}),
          ...(b.spaceAfter != null ? { spaceAfter: b.spaceAfter } : {}),
          ...(b.lineSpacing != null ? { lineSpacing: b.lineSpacing } : {}),
          ...(b.firstLineIndent != null ? { firstLineIndent: b.firstLineIndent } : {}),
        })
      } else {
        for (const ln of val.split(/\r?\n/)) {
          if (ln.trim() === '') {
            out.push({
              kind: 'blank',
              ...(b.font != null ? { font: b.font } : {}),
              ...(b.westFont != null ? { westFont: b.westFont } : {}),
              ...(b.size != null ? { size: b.size } : {}),
              ...(b.spaceBefore != null ? { spaceBefore: b.spaceBefore } : {}),
              ...(b.spaceAfter != null ? { spaceAfter: b.spaceAfter } : {}),
              ...(b.lineSpacing != null ? { lineSpacing: b.lineSpacing } : {}),
            })
            continue
          }
          out.push({
            kind: 'text',
            text: ln,
            ...(b.font != null ? { font: b.font } : {}),
            ...(b.westFont != null ? { westFont: b.westFont } : {}),
            ...(b.size != null ? { size: b.size } : {}),
            ...(b.bold != null ? { bold: b.bold } : {}),
            ...(b.italic != null ? { italic: b.italic } : {}),
            ...(b.color != null ? { color: b.color } : {}),
            ...(b.align != null ? { align: b.align } : {}),
            ...(b.spaceBefore != null ? { spaceBefore: b.spaceBefore } : {}),
            ...(b.spaceAfter != null ? { spaceAfter: b.spaceAfter } : {}),
            ...(b.lineSpacing != null ? { lineSpacing: b.lineSpacing } : {}),
            ...(b.firstLineIndent != null ? { firstLineIndent: b.firstLineIndent } : {}),
          })
        }
      }
    } else if (b.kind === 'text') {
      out.push({
        kind: 'text',
        text: isPlaceholder ? b.text : resolver.resolveText(b.text),
        ...(b.font != null ? { font: b.font } : {}),
        ...(b.westFont != null ? { westFont: b.westFont } : {}),
        ...(b.size != null ? { size: b.size } : {}),
        ...(b.bold != null ? { bold: b.bold } : {}),
        ...(b.italic != null ? { italic: b.italic } : {}),
        ...(b.color != null ? { color: b.color } : {}),
        ...(b.align != null ? { align: b.align } : {}),
        ...(b.spaceBefore != null ? { spaceBefore: b.spaceBefore } : {}),
        ...(b.spaceAfter != null ? { spaceAfter: b.spaceAfter } : {}),
        ...(b.lineSpacing != null ? { lineSpacing: b.lineSpacing } : {}),
        ...(b.firstLineIndent != null ? { firstLineIndent: b.firstLineIndent } : {}),
      })
    }
  }
  return out
}
