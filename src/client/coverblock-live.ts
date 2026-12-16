/**
 * 封面与复合模板块级直编器：变量原子块编辑器（CoverLiveEditable）与基础排版辅助（从 coverblock.ts 拆出）。
 */
import { createElement as h, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { parseTableMerges } from '../tablemerge.js'
import { addVarBreak, parseVarKeyAndBreaks, removeVarBreak } from '../varbreaks.js'
import type { DocFormatRecord } from '../formatlib.js'
import { cellBorderStylesOf, cssFontFamily, renderInlineRich, tableBorderStylesOf } from './doc-render.js'
import { computeTableWidthPct } from './mdtable.js'
import { isImeComposing, isModKey, shortcutKeyOf, stripInlineMarkdownFormatting, toggleTextareaWrap } from './editor-shortcuts.js'
import { type createCoverVarResolver, expandCoverVarToPlainText, insertTokenAtCaret, serializeLiveTokensToMd, setCoverVarBreaks, tokenizeCoverLiveText, type CoverBlock, type CoverBlockAlign, type CoverBlockOrientation, type CoverLiveToken, type CoverMarginsBlock, type CoverPageBreakBlock, type CoverOrientationBlock, type CoverTableBlock, type CoverTableStyle } from './coverparse.js'
import type { CoverPreviewCellLite, CoverPreviewLineLite } from './cover-render.js'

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

export const TABLE_STYLE_LABELS: Record<CoverTableStyle, string> = {
  doubleOuter: '外双内单',
  grid: '全网格',
  threeLine: '三线表',
  borderless: '无边框',
}

export const COVER_FONT_OPTIONS: string[] = ['黑体', '宋体', '仿宋', '楷体', '微软雅黑', '等线']

export const COVER_SIZE_OPTIONS: Array<{ pt: number; label: string }> = [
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

export const ALIGN_OPTIONS: Array<{ align: CoverBlockAlign; label: string; title: string }> = [
  { align: 'left', label: '左', title: '左对齐 (Ctrl+L)' },
  { align: 'center', label: '中', title: '居中对齐 (Ctrl+E)' },
  { align: 'right', label: '右', title: '右对齐 (Ctrl+R)' },
]

export const TEXT_ALIGN_OPTIONS: Array<{ align: CoverBlockAlign; label: string; title: string }> = [
  { align: 'left', label: '左', title: '左对齐 (Ctrl+L)' },
  { align: 'center', label: '中', title: '居中对齐 (Ctrl+E)' },
  { align: 'right', label: '右', title: '右对齐 (Ctrl+R)' },
  { align: 'both', label: '齐', title: '两端对齐 (Ctrl+J)' },
]

export const STD_PAGE_MARGINS = { top: 2.54, bottom: 2.54, left: 3.17, right: 3.17 } as const
export type ResolvedPageMargins = { top: number; bottom: number; left: number; right: number }

export const PAGE_MARGIN_PRESETS: ReadonlyArray<{ label: string; margins: ResolvedPageMargins }> = [
  { label: '常规 (2.54/3.17)', margins: { top: 2.54, bottom: 2.54, left: 3.17, right: 3.17 } },
  { label: '窄 (1.27)', margins: { top: 1.27, bottom: 1.27, left: 1.27, right: 1.27 } },
  { label: '适中 (2.54/1.91)', margins: { top: 2.54, bottom: 2.54, left: 1.91, right: 1.91 } },
  { label: '公文 (3.7/3.5/2.8/2.6)', margins: { top: 3.7, bottom: 3.5, left: 2.8, right: 2.6 } },
]

export function clampMarginCm(v: number, fallback: number): number {
  const n = Number.isFinite(v) ? v : fallback
  return Math.round(Math.max(0.5, Math.min(8, n)) * 100) / 100
}

export function marginsSame(a: ResolvedPageMargins, b: ResolvedPageMargins): boolean {
  return Math.abs(a.top - b.top) < 0.005
    && Math.abs(a.bottom - b.bottom) < 0.005
    && Math.abs(a.left - b.left) < 0.005
    && Math.abs(a.right - b.right) < 0.005
}

export function formatMarginsDirective(m: ResolvedPageMargins): string {
  return '【页边距|上=' + String(clampMarginCm(m.top, STD_PAGE_MARGINS.top))
    + '|下=' + String(clampMarginCm(m.bottom, STD_PAGE_MARGINS.bottom))
    + '|左=' + String(clampMarginCm(m.left, STD_PAGE_MARGINS.left))
    + '|右=' + String(clampMarginCm(m.right, STD_PAGE_MARGINS.right)) + '】'
}

export interface InteractivePage {
  blocks: CoverBlock[]
  orientation: CoverBlockOrientation
  margins: ResolvedPageMargins
  inheritedMargins: ResolvedPageMargins
  pageBreakBlock?: CoverPageBreakBlock
  orientationBlock?: CoverOrientationBlock
  marginsBlock?: CoverMarginsBlock
}

export function splitBlocksIntoPages(blocks: CoverBlock[]): InteractivePage[] {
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

export function buildRenderHints(previewLines: CoverPreviewLineLite[] | undefined): {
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

export function renderInteractiveTable(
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

export type CoverVarResolver = ReturnType<typeof createCoverVarResolver>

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

interface ActiveVarCaretInfo {
  varEl: HTMLElement
  varIdx: number
  charOffset: number
  totalChars: number
  afterBreak: boolean
  beforeBreak: boolean
}

const codePointLen = (s: string): number => Array.from(s.replace(/\u200b/g, '')).length

function utf16OffsetForCodePoints(raw: string, wantCp: number): number {
  let cp = 0
  let i = 0
  while (i < raw.length && cp < wantCp) {
    const code = raw.codePointAt(i) ?? 0
    const step = code > 0xffff ? 2 : 1
    if (code !== 0x200b) cp += 1
    i += step
  }
  return i
}

function isVarBrElement(node: Node | null | undefined): boolean {
  if (node == null || node.nodeType !== Node.ELEMENT_NODE) return false
  const el = node as HTMLElement
  return el.tagName === 'BR' && (el.getAttribute('data-var-br') === '1' || el.closest('.sw-cov-livevar') != null)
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
      const val = resolver.resolveVarWithBreaks(tok.key, tok.fallback, tok.breaks)
      const filled = resolver.isVarFilled(tok.key, tok.fallback)
      const lbl = resolver.getLabel(tok.key)
      sp.className = 'sw-cov-livevar' + (filled ? '' : ' is-missing')
      sp.setAttribute('data-var-raw', tok.raw)
      sp.setAttribute('data-var-key', tok.key)
      if (tok.fallback !== undefined) sp.setAttribute('data-var-fb', tok.fallback)
      if (tok.breaks != null && tok.breaks.length > 0) sp.setAttribute('data-var-breaks', tok.breaks.join(','))
      sp.setAttribute('data-var-idx', String(varIdx))
      sp.title = `${lbl} · ${tok.raw}（直接点进字间按回车即可段内换行并保留绑定；右键可清除换行或转为纯文本）`
      const parts = val.split('\n')
      for (let pi = 0; pi < parts.length; pi += 1) {
        if (pi > 0) {
          const br = document.createElement('br')
          br.setAttribute('data-var-br', '1')
          sp.appendChild(br)
        }
        if (parts[pi] !== '') sp.appendChild(document.createTextNode(parts[pi]))
      }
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

/** 计算给定 DOM 点在 `.sw-cov-livevar` 内的精确码点坐标与紧邻折行状态。 */
function computeVarCaretInfoFromPoint(
  varEl: HTMLElement,
  targetNode: Node,
  targetOffset: number,
): ActiveVarCaretInfo {
  const varIdxAttr = Number(varEl.getAttribute('data-var-idx'))
  const varIdx = Number.isInteger(varIdxAttr) && varIdxAttr >= 0 ? varIdxAttr : -1

  type LeafItem = { kind: 'text'; node: Text; cpLen: number } | { kind: 'br'; node: Node }
  const leaves: LeafItem[] = []
  const collectLeaves = (node: Node): void => {
    if (node.nodeType === Node.TEXT_NODE) {
      leaves.push({ kind: 'text', node: node as Text, cpLen: codePointLen(node.nodeValue ?? '') })
      return
    }
    if (isVarBrElement(node)) {
      leaves.push({ kind: 'br', node })
      return
    }
    for (let i = 0; i < node.childNodes.length; i += 1) collectLeaves(node.childNodes[i])
  }
  collectLeaves(varEl)

  let totalChars = 0
  for (const item of leaves) {
    if (item.kind === 'text') totalChars += item.cpLen
  }

  let charOffset = 0
  let afterBreak = false
  let beforeBreak = false

  if (targetNode.nodeType === Node.TEXT_NODE) {
    let foundIdx = -1
    for (let i = 0; i < leaves.length; i += 1) {
      const it = leaves[i]
      if (it.kind === 'text' && it.node === targetNode) {
        const raw = it.node.nodeValue ?? ''
        const clamped = Math.max(0, Math.min(targetOffset, raw.length))
        const beforeCp = codePointLen(raw.slice(0, clamped))
        const afterCp = codePointLen(raw.slice(clamped))
        charOffset += beforeCp
        foundIdx = i
        if (beforeCp === 0) {
          for (let j = i - 1; j >= 0; j -= 1) {
            const prevLeaf = leaves[j]
            if (prevLeaf.kind === 'br') { afterBreak = true; break }
            if (prevLeaf.cpLen > 0) break
          }
        }
        if (afterCp === 0) {
          for (let j = i + 1; j < leaves.length; j += 1) {
            const nextLeaf = leaves[j]
            if (nextLeaf.kind === 'br') { beforeBreak = true; break }
            if (nextLeaf.cpLen > 0) break
          }
        }
        break
      }
      if (it.kind === 'text') charOffset += it.cpLen
    }
    if (foundIdx < 0) charOffset = totalChars
  } else {
    const lim = Math.max(0, Math.min(targetOffset, targetNode.childNodes.length))
    const beforeSet = new Set<Node>()
    const collectSub = (n: Node): void => {
      beforeSet.add(n)
      for (let i = 0; i < n.childNodes.length; i += 1) collectSub(n.childNodes[i])
    }
    for (let i = 0; i < lim; i += 1) collectSub(targetNode.childNodes[i])
    let lastBefore: LeafItem | null = null
    let firstAfter: LeafItem | null = null
    for (const it of leaves) {
      if (beforeSet.has(it.node)) {
        if (it.kind === 'text') charOffset += it.cpLen
        if (it.kind === 'br' || it.cpLen > 0) lastBefore = it
      } else if (firstAfter == null && (it.kind === 'br' || it.cpLen > 0)) {
        firstAfter = it
      }
    }
    afterBreak = lastBefore?.kind === 'br'
    beforeBreak = firstAfter?.kind === 'br'
  }

  return { varEl, varIdx, charOffset, totalChars, afterBreak, beforeBreak }
}

/** 当当前折叠选区落在某个 `.sw-cov-livevar` 内部时，返回其精确码点坐标与折行邻接信息。 */
function getActiveVarCaretInfo(container: HTMLElement): ActiveVarCaretInfo | null {
  if (typeof window === 'undefined') return null
  const sel = window.getSelection()
  if (sel == null || sel.rangeCount === 0 || !sel.isCollapsed) return null
  const range = sel.getRangeAt(0)
  if (!container.contains(range.startContainer)) return null
  const startEl = range.startContainer.nodeType === Node.ELEMENT_NODE
    ? (range.startContainer as HTMLElement)
    : range.startContainer.parentElement
  const varEl = startEl?.closest?.('.sw-cov-livevar') as HTMLElement | null
  if (varEl == null || !container.contains(varEl)) return null
  return computeVarCaretInfoFromPoint(varEl, range.startContainer, range.startOffset)
}

/** 在就地重渲 `.sw-cov-livevar` 后，将真实光标精准放回折行新行首（`preferAfterBreak=true`）或原字间位置。 */
function setDomCaretInVar(
  container: HTMLElement,
  varIdx: number,
  charOffset: number,
  preferAfterBreak: boolean,
): boolean {
  if (typeof window === 'undefined' || typeof document === 'undefined') return false
  const sel = window.getSelection()
  if (sel == null) return false
  const varEl = container.querySelector(`.sw-cov-livevar[data-var-idx="${String(varIdx)}"]`) as HTMLElement | null
  if (varEl == null) return false
  const want = Math.max(0, charOffset)
  const range = document.createRange()
  let acc = 0
  let placed = false

  for (let i = 0; i < varEl.childNodes.length; i += 1) {
    const child = varEl.childNodes[i]
    if (child.nodeType === Node.TEXT_NODE) {
      const v = child.nodeValue ?? ''
      const cpLen = codePointLen(v)
      const nextIsBr = isVarBrElement(varEl.childNodes[i + 1])
      if (want >= acc && want <= acc + cpLen) {
        if (want === acc + cpLen && preferAfterBreak && nextIsBr) {
          acc += cpLen
          continue
        }
        const utf16Pos = utf16OffsetForCodePoints(v, want - acc)
        range.setStart(child, utf16Pos)
        range.collapse(true)
        placed = true
        break
      }
      acc += cpLen
    } else if (isVarBrElement(child)) {
      if (want === acc && preferAfterBreak) {
        const next = varEl.childNodes[i + 1]
        if (next != null && next.nodeType === Node.TEXT_NODE) {
          range.setStart(next, 0)
        } else {
          range.setStart(varEl, i + 1)
        }
        range.collapse(true)
        placed = true
        break
      }
      if (want <= acc && !preferAfterBreak) {
        range.setStart(varEl, i)
        range.collapse(true)
        placed = true
        break
      }
    }
  }

  if (!placed) {
    const last = varEl.lastChild
    if (last != null && last.nodeType === Node.TEXT_NODE) {
      range.setStart(last, (last.nodeValue ?? '').length)
    } else {
      range.setStart(varEl, varEl.childNodes.length)
    }
    range.collapse(true)
  }

  try {
    sel.removeAllRanges()
    sel.addRange(range)
  } catch { /* ignore */ }
  return true
}

/** 读取 `.sw-cov-livevar` 当前实际 DOM 显示文本（折行 `<br>` 视作 `\n`，剥离 `\u200b`）。 */
function readVarSpanDisplayText(varEl: HTMLElement): string {
  let out = ''
  const walk = (n: Node): void => {
    if (n.nodeType === Node.TEXT_NODE) {
      out += (n.nodeValue ?? '').replace(/\u200b/g, '').replace(/\u00a0/g, ' ')
      return
    }
    if (n.nodeType === Node.ELEMENT_NODE) {
      if ((n as HTMLElement).tagName === 'BR') { out += '\n'; return }
      for (let i = 0; i < n.childNodes.length; i += 1) walk(n.childNodes[i])
    }
  }
  walk(varEl)
  return out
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
          const brAttr = el.getAttribute('data-var-breaks') ?? ''
          const breaks = brAttr !== '' ? parseVarKeyAndBreaks(key + '#br=' + brAttr).breaks : []
          tokens.push({
            kind: 'var',
            raw: rawAttr,
            key,
            ...(fb !== undefined ? { fallback: fb } : {}),
            ...(breaks.length > 0 ? { breaks } : {}),
          })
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
          const info = computeVarCaretInfoFromPoint(el, targetNode, targetOffset)
          offset += info.charOffset === 0 ? 0 : rawAttr.length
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
export function renderLiveRichDisplay(raw: string, resolver: CoverVarResolver): unknown {
  const tokens = tokenizeCoverLiveText(raw)
  if (tokens.length === 0) return '\u00a0'
  const nodes: unknown[] = tokens.map((tok, i) => {
    if (tok.kind === 'br') return h('br', { key: 'br-' + String(i) })
    if (tok.kind === 'text') return h('span', { key: 't-' + String(i) }, renderInlineRich(tok.text))
    const val = resolver.resolveVarWithBreaks(tok.key, tok.fallback, tok.breaks)
    const filled = resolver.isVarFilled(tok.key, tok.fallback)
    const lbl = resolver.getLabel(tok.key)
    const parts = val.split('\n')
    const content = parts.length > 1
      ? parts.flatMap((part, pi) => (pi > 0 ? [h('br', { key: 'vbr-' + String(i) + '-' + String(pi), 'data-var-br': '1' }), part] : [part]))
      : val
    return h('span', {
      key: 'v-' + String(i),
      className: 'sw-cov-livevar' + (filled ? '' : ' is-missing'),
      ...(tok.breaks != null && tok.breaks.length > 0 ? { 'data-var-breaks': tok.breaks.join(',') } : {}),
      title: `${lbl} · ${tok.raw}（直接点进字间按回车即可段内换行并保留绑定；右键可清除换行或转为纯文本）`,
    }, content)
  })
  if (tokens[tokens.length - 1]?.kind === 'br') {
    nodes.push('\u00a0')
  }
  return nodes
}

/** 实值调版变量原子块富编辑器：受控 contentEditable，支持真光标/真换行/真删行、变量原子保护与右键转纯文本 */
export function CoverLiveEditable(props: {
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
  const lastVarCaretRef = useRef<ActiveVarCaretInfo | null>(null)
  const lastProtectToastRef = useRef<number>(0)
  const propsRef = useRef(props)
  propsRef.current = props
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number; varIdx: number; raw: string; label: string; breaks: number[] } | null>(null)

  const resolvedSig = useMemo(() => {
    const tokens = tokenizeCoverLiveText(props.value)
    return tokens
      .filter((t): t is Extract<CoverLiveToken, { kind: 'var' }> => t.kind === 'var')
      .map((t) => `${t.raw}=${props.resolver.resolveVarWithBreaks(t.key, t.fallback, t.breaks)}`)
      .join('\u0001')
  }, [props.value, props.resolver])

  const notifyProtectedVar = (): void => {
    const now = Date.now()
    if (now - lastProtectToastRef.current < 3000) return
    lastProtectToastRef.current = now
    propsRef.current.onToast?.('动态字段已保护文字：按回车可段内换行，改字请右键转为纯文本')
  }

  const syncSel = (): { start: number; end: number } | null => {
    const el = elRef.current
    if (el == null) return null
    const vc = getActiveVarCaretInfo(el)
    lastVarCaretRef.current = vc
    if (vc != null && vc.varIdx >= 0) lastVarIdxRef.current = vc.varIdx
    const sel = getDomRawSelection(el)
    if (sel != null) {
      lastSelRef.current = sel
      propsRef.current.onCaretChange?.(sel)
    }
    return sel
  }

  const computeResolvedSig = (raw: string): string => tokenizeCoverLiveText(raw)
    .filter((t): t is Extract<CoverLiveToken, { kind: 'var' }> => t.kind === 'var')
    .map((t) => `${t.raw}=${propsRef.current.resolver.resolveVarWithBreaks(t.key, t.fallback, t.breaks)}`)
    .join('\u0001')

  const applyRawEdit = (nextRaw: string, nextCaret: number): void => {
    const el = elRef.current
    const clamped = Math.max(0, Math.min(nextCaret, nextRaw.length))
    pendingCaretRef.current = clamped
    lastSelRef.current = { start: clamped, end: clamped }
    lastVarCaretRef.current = null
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
      ? targetSpan.start + propsRef.current.resolver.resolveVarWithBreaks(
        targetSpan.token.key,
        targetSpan.token.fallback,
        targetSpan.token.breaks,
      ).length
      : res.text.length
    applyRawEdit(res.text, nextCaret)
    propsRef.current.onToast?.('已转为当前项目纯文本，可在任意字间换行')
    return true
  }

  const applyVarBreaksByIndex = (varIdx: number, nextBreaks: ReadonlyArray<number>): boolean => {
    const curRaw = elRef.current != null ? serializeLiveTokensToMd(readDomToLiveTokens(elRef.current)) : propsRef.current.value
    const res = setCoverVarBreaks(curRaw, varIdx, nextBreaks)
    if (res.changed) {
      const nextSpan = buildLiveTokenSpans(res.text).find((s) => s.varIndex === varIdx)
      applyRawEdit(res.text, nextSpan != null ? nextSpan.end : res.text.length)
      propsRef.current.onToast?.('已更新字段内换行（保留变量绑定）')
      return true
    }
    return false
  }

  const mutateVarBreakInPlace = (
    varIdx: number,
    op: 'add' | 'remove',
    charOffset: number,
    totalChars: number,
  ): boolean => {
    if (propsRef.current.readOnly === true) return false
    const el = elRef.current
    const curRaw = el != null ? serializeLiveTokensToMd(readDomToLiveTokens(el)) : propsRef.current.value
    const targetSpan = buildLiveTokenSpans(curRaw).find((s) => s.varIndex === varIdx)
    if (targetSpan == null || targetSpan.token.kind !== 'var') return false
    const tok = targetSpan.token
    const resolver = propsRef.current.resolver
    if (!resolver.isVarFilled(tok.key, tok.fallback)) {
      propsRef.current.onToast?.('该字段尚未填写实值，填写项目信息后再调整字段内换行')
      return false
    }
    const curBreaks = tok.breaks ?? []
    const nextBreaks = op === 'add'
      ? addVarBreak(curBreaks, charOffset, totalChars)
      : removeVarBreak(curBreaks, charOffset)
    const res = setCoverVarBreaks(curRaw, varIdx, nextBreaks)
    if (!res.changed) return false
    if (el != null) {
      renderLiveTokensIntoEl(el, res.text, resolver)
      lastEmittedRef.current = res.text
      lastResolvedSigRef.current = computeResolvedSig(res.text)
      el.focus({ preventScroll: true })
      setDomCaretInVar(el, varIdx, charOffset, op === 'add')
      syncSel()
    }
    propsRef.current.onChange(res.text)
    return true
  }

  /** 兜底校验：若输入法绕过 beforeinput 改写了 `.sw-cov-livevar` 内部文本节点，按保护策略立即还原或把边界输入移出字段。 */
  const syncAndRepairDomInput = (): void => {
    const el = elRef.current
    if (el == null) return
    const nextRaw = serializeLiveTokensToMd(readDomToLiveTokens(el))
    const resolver = propsRef.current.resolver
    const spans = buildLiveTokenSpans(nextRaw)
    const varEls = Array.from(el.querySelectorAll('.sw-cov-livevar')) as HTMLElement[]
    let corrupted = false
    let restoreVarIdx = -1
    let restoreOffset = 0
    let hoistedRaw: string | null = null
    let hoistedCaret = 0

    for (const ve of varEls) {
      const idx = Number(ve.getAttribute('data-var-idx'))
      const sp = spans.find((s) => s.varIndex === idx)
      if (sp == null || sp.token.kind !== 'var') continue
      const expected = resolver.resolveVarWithBreaks(sp.token.key, sp.token.fallback, sp.token.breaks)
      const actual = readVarSpanDisplayText(ve)
      if (actual === expected) continue
      corrupted = true
      restoreVarIdx = idx
      const prevCaret = lastVarCaretRef.current
      restoreOffset = prevCaret != null && prevCaret.varIdx === idx
        ? Math.min(prevCaret.charOffset, codePointLen(expected))
        : 0
      // 若输入法恰好在字段首/尾边界键入了额外文字，把额外文字无损挪到字段外部
      if (prevCaret != null && prevCaret.varIdx === idx && prevCaret.charOffset === prevCaret.totalChars && actual.startsWith(expected)) {
        const extra = actual.slice(expected.length)
        if (extra !== '') {
          hoistedRaw = nextRaw.slice(0, sp.end) + extra + nextRaw.slice(sp.end)
          hoistedCaret = sp.end + extra.length
        }
      } else if (prevCaret != null && prevCaret.varIdx === idx && prevCaret.charOffset === 0 && actual.endsWith(expected)) {
        const extra = actual.slice(0, actual.length - expected.length)
        if (extra !== '') {
          hoistedRaw = nextRaw.slice(0, sp.start) + extra + nextRaw.slice(sp.start)
          hoistedCaret = sp.start + extra.length
        }
      }
      break
    }

    if (hoistedRaw != null) {
      applyRawEdit(hoistedRaw, hoistedCaret)
      return
    }
    if (corrupted) {
      renderLiveTokensIntoEl(el, nextRaw, resolver)
      lastEmittedRef.current = nextRaw
      lastResolvedSigRef.current = computeResolvedSig(nextRaw)
      if (restoreVarIdx >= 0) setDomCaretInVar(el, restoreVarIdx, restoreOffset, false)
      syncSel()
      notifyProtectedVar()
      if (nextRaw !== propsRef.current.value) propsRef.current.onChange(nextRaw)
      return
    }

    lastEmittedRef.current = nextRaw
    lastResolvedSigRef.current = computeResolvedSig(nextRaw)
    syncSel()
    if (nextRaw !== propsRef.current.value) propsRef.current.onChange(nextRaw)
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
        const liveVarCaret = (el != null ? getActiveVarCaretInfo(el) : null) ?? lastVarCaretRef.current
        if (liveVarCaret != null && liveVarCaret.varIdx >= 0 && liveVarCaret.charOffset > 0 && liveVarCaret.charOffset < liveVarCaret.totalChars) {
          mutateVarBreakInPlace(liveVarCaret.varIdx, 'add', liveVarCaret.charOffset, liveVarCaret.totalChars)
          return
        }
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
    const el = elRef.current
    if (el == null) return
    const onBeforeInput = (e: Event): void => {
      if (propsRef.current.readOnly === true) {
        e.preventDefault()
        return
      }
      const ie = e as InputEvent
      const varCaret = getActiveVarCaretInfo(el)
      if (varCaret == null || varCaret.varIdx < 0) return
      const inputType = ie.inputType ?? ''
      const strictlyInside = varCaret.charOffset > 0 && varCaret.charOffset < varCaret.totalChars

      if (strictlyInside) {
        if (inputType === 'insertLineBreak' || inputType === 'insertParagraph') {
          e.preventDefault()
          mutateVarBreakInPlace(varCaret.varIdx, 'add', varCaret.charOffset, varCaret.totalChars)
          return
        }
        if (inputType === 'deleteContentBackward') {
          e.preventDefault()
          if (varCaret.afterBreak) {
            mutateVarBreakInPlace(varCaret.varIdx, 'remove', varCaret.charOffset, varCaret.totalChars)
          } else {
            notifyProtectedVar()
          }
          return
        }
        if (inputType === 'deleteContentForward') {
          e.preventDefault()
          if (varCaret.beforeBreak) {
            mutateVarBreakInPlace(varCaret.varIdx, 'remove', varCaret.charOffset, varCaret.totalChars)
          } else {
            notifyProtectedVar()
          }
          return
        }
        // 其它改字/粘贴/输入法上屏：严格保护动态字段文字
        e.preventDefault()
        notifyProtectedVar()
        return
      }

      // 折叠光标落在字段最前或最后边界时，输入文字自然写到字段外部
      if ((inputType === 'insertText' || inputType === 'insertFromPaste') && typeof ie.data === 'string' && ie.data !== '') {
        const curRaw = serializeLiveTokensToMd(readDomToLiveTokens(el))
        const span = buildLiveTokenSpans(curRaw).find((s) => s.varIndex === varCaret.varIdx)
        if (span != null) {
          e.preventDefault()
          const pos = varCaret.charOffset === 0 ? span.start : span.end
          applyRawEdit(curRaw.slice(0, pos) + ie.data + curRaw.slice(pos), pos + ie.data.length)
        }
      }
    }
    el.addEventListener('beforeinput', onBeforeInput)
    return () => { el.removeEventListener('beforeinput', onBeforeInput) }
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
          left: String(Math.min(ctxMenu.x, Math.max(12, window.innerWidth - 240))) + 'px',
          top: String(Math.min(ctxMenu.y, Math.max(12, window.innerHeight - 140))) + 'px',
        },
        onMouseDown: (e: MouseEvent) => e.stopPropagation(),
        onClick: (e: MouseEvent) => e.stopPropagation(),
      },
        h('div', { className: 'sw-cov-varctx-hd' },
          h('strong', null, ctxMenu.label),
          ctxMenu.raw,
        ),
        ctxMenu.breaks.length > 0
          ? h('button', {
            type: 'button',
            className: 'sw-cov-varctx-btn',
            onClick: () => {
              const idx = ctxMenu.varIdx
              setCtxMenu(null)
              applyVarBreaksByIndex(idx, [])
            },
          }, '清除字段内换行')
          : null,
        h('button', {
          type: 'button',
          className: 'sw-cov-varctx-btn',
          onClick: () => {
            const idx = ctxMenu.varIdx
            setCtxMenu(null)
            expandVarByIndex(idx)
          },
        }, '转为可编辑文字（断开变量绑定）'),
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
        syncAndRepairDomInput()
      },
      onInput: () => {
        if (isComposingRef.current) return
        syncAndRepairDomInput()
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
        const brAttr = varEl.getAttribute('data-var-breaks') ?? ''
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
          breaks: brAttr !== '' ? parseVarKeyAndBreaks(keyAttr + '#br=' + brAttr).breaks : [],
        })
      },
      onPaste: (e: ClipboardEvent) => {
        if (propsRef.current.readOnly === true) return
        e.preventDefault()
        const el = elRef.current
        const varCaret = el != null ? getActiveVarCaretInfo(el) : null
        if (varCaret != null && varCaret.charOffset > 0 && varCaret.charOffset < varCaret.totalChars) {
          notifyProtectedVar()
          return
        }
        const pasted = (e.clipboardData?.getData('text/plain') ?? '').replace(/\r\n?/g, '\n')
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
        const varCaret = getActiveVarCaretInfo(el)

        if (k === 'enter') {
          e.preventDefault()
          if (propsRef.current.readOnly === true) return
          if (varCaret != null && varCaret.varIdx >= 0 && varCaret.charOffset > 0 && varCaret.charOffset < varCaret.totalChars) {
            mutateVarBreakInPlace(varCaret.varIdx, 'add', varCaret.charOffset, varCaret.totalChars)
            return
          }
          if (e.shiftKey || propsRef.current.onSplitAtCaret == null) {
            applyRawEdit(curRaw.slice(0, s) + '\n' + curRaw.slice(end), s + 1)
          } else {
            propsRef.current.onSplitAtCaret(s, end)
          }
          return
        }

        if (k === 'backspace' && !e.ctrlKey && !e.metaKey && !e.altKey) {
          if (propsRef.current.readOnly === true) { e.preventDefault(); return }
          if (varCaret != null && varCaret.varIdx >= 0) {
            if (varCaret.afterBreak) {
              e.preventDefault()
              mutateVarBreakInPlace(varCaret.varIdx, 'remove', varCaret.charOffset, varCaret.totalChars)
              return
            }
            if (varCaret.charOffset > 0 && varCaret.charOffset < varCaret.totalChars) {
              e.preventDefault()
              notifyProtectedVar()
              return
            }
            // charOffset === 0 按字段前边界退格，charOffset === totalChars 按既有逻辑整块删除该变量
          }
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
          if (varCaret != null && varCaret.varIdx >= 0) {
            if (varCaret.beforeBreak) {
              e.preventDefault()
              mutateVarBreakInPlace(varCaret.varIdx, 'remove', varCaret.charOffset, varCaret.totalChars)
              return
            }
            if (varCaret.charOffset < varCaret.totalChars) {
              e.preventDefault()
              notifyProtectedVar()
              return
            }
            // charOffset === totalChars 按字段后边界向后删除
          }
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
export function CoverAutoTextarea(props: {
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
