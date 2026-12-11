/**
 * 方案 A：零依赖块级就地编辑组件（`RenderedBlockEditor`）。
 *
 * 复用 `blockparse.ts` 的精确区间块解析与补丁纯函数，以及 `mdview.ts` / `tablemerge.ts` 的排版口径：
 *  - 非激活态按与 `ArtPreview` 完全一致的样式渲染，悬停显示轻边框与 `✎ 编辑 / ＋ 插块 / 🗑 删除`；
 *  - 激活态按块类型（paragraph / heading / caption / table / image / code / pendingTip）精准交互；
 *  - 单块修改仅替换 `[start, end]` 切片，其余块与 `〖粗〗`、`〖表〗/〖图〗`、`【合并上】/【合并左】`、`【待确认】` 100% 原样保留。
 */
import { createElement as h, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { stripLeadingHeadingNumber } from '../headingnum.js'
import { matchStandalonePageRule, type DocFormatImagePageRule } from '../imagepagerule.js'
import type { DocFormatRecord } from '../formatlib.js'
import { API, apiPost } from './http.js'
import { contentMediaUrl, type HighlightSpec } from './mdview.js'
import { RotatedImage } from './ui-shared.js'
import {
  FORMAT_CHANGED_EVENT,
  cellBorderStylesOf,
  cssFontFamily,
  headingPrefixOf,
  loadEffectiveFormat,
  parseInlineRichRuns,
  renderInlineRich,
  renderInlineRichHighlighted,
  resolveFormatImageStyle,
  tableBorderStylesOf,
} from './doc-render.js'
import {
  DocInsertToolbar,
  FirstLineIndentSelect,
  FontColorPickerButton,
  FontSizeSelect,
  LineSpacingSelect,
  RibbonPlaceholderBar,
  ToolbarDropdown,
  ToolbarSelect,
  useFloatingBarClamp,
} from './unified-toolbar.js'
import { CommentPopover, PolishPopover } from './polish-popover.js'
import {
  LONG_PRESS_DELAY_MS,
  clampCtxMenuPos,
  isLongPressMoveExceeded,
  resolvePolishTargetText,
  type CachedTextSelection,
} from './ctxmenu-pos.js'
import { isModKey, shortcutKeyOf, stepFontSizePt } from './editor-shortcuts.js'
import { UnifiedTableGrid } from './table-editor.js'
import { computeTableWidthPct, serializeMdTable, type MdTable } from './mdtable.js'
import { contrastTextColorForBg, parseTableMerges, type TableCellSpec } from '../tablemerge.js'
import {
  buildDirectiveInsertionForBlock,
  deleteBlockSlice,
  domToInlineMd,
  formatBlockWithStyle,
  formatImageBlock,
  formatStandaloneImageRuleLabel,
  formatStandalonePageRuleLabel,
  hasAutoPageRuleBlocks,
  hasAutoPageRuleImageBlocks,
  insertBlockAfter,
  mergeParagraphWithPrev,
  parseBlockStyleDirective,
  parseEditableBlocks,
  removeDirectiveBlockSmart,
  replaceBlockSlice,
  resolveCaptionLinkedBlockRange,
  resolveImageBlockCaption,
  resolveTableBlockCaption,
  splitEditableBlocksIntoSheets,
  splitParagraphWithDirectives,
  stripInlineFormatMd,
  toggleZhuBold,
  wrapBlockRangeWithDirectives,
  wrapBlockWithDirectives,
  type BlockStyleMeta,
  type BlockTextAlign,
  type EditableBlock,
  type EditableCaptionBlock,
  type EditableCodeBlock,
  type EditableHeadingBlock,
  type EditableImageBlock,
  type EditableOrientationBlock,
  type EditablePageBreakBlock,
  type EditableParagraphBlock,
  type EditablePendingTipBlock,
  type EditableTableBlock,
  type ImagePageRuleMatcher,
  type TablePageRuleMatcher,
  type InlineDomNode,
  type SheetSeg,
  type SplitOriginRecord,
} from './blockparse.js'

export {
  buildDirectiveInsertionForBlock,
  deleteBlockSlice,
  domToInlineMd,
  formatBlockWithStyle,
  formatStandaloneImageRuleLabel,
  formatStandalonePageRuleLabel,
  hasAutoPageRuleBlocks,
  hasAutoPageRuleImageBlocks,
  insertBlockAfter,
  mergeParagraphWithPrev,
  parseBlockStyleDirective,
  parseEditableBlocks,
  removeDirectiveBlockSmart,
  replaceBlockSlice,
  resolveImageBlockCaption,
  resolveTableBlockCaption,
  splitEditableBlocksIntoSheets,
  toggleZhuBold,
  type BlockTextAlign,
  type EditableBlock,
  type EditableCaptionBlock,
  type EditableCodeBlock,
  type EditableHeadingBlock,
  type EditableImageBlock,
  type EditableOrientationBlock,
  type EditablePageBreakBlock,
  type EditableParagraphBlock,
  type EditablePendingTipBlock,
  type EditableTableBlock,
  type ImagePageRuleMatcher,
  type TablePageRuleMatcher,
  type InlineDomNode,
  type SheetSeg,
  type SplitOriginRecord,
}

/**
 * 检测 Markdown 正文中是否存在命中格式库 `image.pageRules`（且 `ownPage !== false`）的独立分页图片块或表格块。
 * 复用 `parseEditableBlocks` 与 `matchStandalonePageRule`，与静态全文预览及 Word 出稿判定口径 100% 一致。
 */
export function mdHasAutoPageRuleImage(
  md: string,
  rules?: readonly DocFormatImagePageRule[] | null,
): boolean {
  if (md === '' || !Array.isArray(rules) || rules.length === 0) return false
  const blocks = parseEditableBlocks(md)
  return hasAutoPageRuleImageBlocks(
    blocks,
    (cap, p) => matchStandalonePageRule('image', cap, p, rules),
    (cap) => matchStandalonePageRule('table', cap, undefined, rules),
  )
}

export type BlockImageUploadTarget =
  | { mode: 'replace'; block: EditableImageBlock }
  | { mode: 'insertAfter'; block: EditableBlock | null }

export interface FocusTableHint {
  cellText: string
  rowTexts: string[]
  colIdx: number
  headerTexts: string[]
}

export interface RenderedBlockEditorProps {
  value: string
  onChange: (next: string) => void
  dir: string
  rev?: number
  /** 初始自动聚焦的块序号（如详情栏双击某块进入就地编辑） */
  initialActiveIndex?: number | null
  /** 可选：自动定位并选中包含该文字的首个块（兼容忽略 〖粗〗/〖/粗〗/** 标记） */
  focusQuery?: string
  /** 可选：点击跨页表格单元格时的精确表/行/列提示，一步直达目标单元格编辑态 */
  focusTableHint?: FocusTableHint | null
  /** 可选：触发定位的序号（变化时执行一次，避免重复抢焦点） */
  focusSeq?: number
  /** 可选：单块聚焦模式（传入非负下标时仅渲染并编辑 blocks[onlyBlockIndex] 这 1 个块，同时保留整节 onChange、顶栏工具条、右键菜单、AI 润色与插删块能力） */
  onlyBlockIndex?: number | null
  /** 可选：进入文本块（paragraph / heading / caption）编辑时精准落光标到指定字符偏移（优先 placeCaretAtTextOffset，兜底落段尾） */
  focusCaretOffset?: number | null
  /** 可选：单块模式下进入表格块编辑时的初始单元格坐标 */
  initialTableCell?: { r: number; c: number } | null
  /** 可选：单块模式下结构变更（插段、复制、删块、分节、退格合并、Esc 退出、上下跨块）通知外层同步聚焦块下标（null 表示退出聚焦） */
  onActiveBlockIndexChange?: (nextIdx: number | null) => void
  /** 可选：点击画布空白区域退出聚焦时的回调 */
  onBlurOutside?: () => void
  /** 可选：页内查找高亮（与 ArtPreview 同一 HighlightSpec 口径，直接高亮渲染态文字） */
  highlight?: HighlightSpec | null
  /** 可选：仅外部检索跳转时允许 scrollIntoView（默认 true；画布原地点击直编传 false，禁止自动滚动晃动） */
  scrollOnFocusQuery?: boolean
  /** 可选：覆盖正文段落排版样式（用于全局预览原地直编与 .sw-ap-p 逐像素对齐） */
  bodyStyleOverride?: Record<string, string | number>
  /** 可选：当用户激活内部任意块时通知外层（用于多节点草稿池无缝切换当前激活节点） */
  onActivate?: () => void
  /** 触发整体保存（Ctrl+S） */
  onSave?: () => void
  /** 点击查看大图 */
  onPreview?: (src: string) => void
  /** 打开可视化表格编辑器修改现有表格块 */
  onEditTable: (table: MdTable, range: { start: number; end: number }) => void
  /** 在指定块后（或空正文时 `null`）插入新表格 */
  onInsertTableAfter: (block: EditableBlock | null) => void
  /** 本地选图上传（替换现有图片块，或在某块下方插图） */
  onUploadImage: (file: File, target: BlockImageUploadTarget) => void | Promise<void>
  imgBusy?: boolean
  /** 可选：正文图片回填 */
  onBackfill?: (rel: string, file: File | null) => void
  /** 可选：内置 SVG 架构图编辑器入口（M7） */
  onEditSvg?: (rel: string) => void
  /** 可选：外部透传的生效格式库记录（缺省自动按 dir 加载并监听格式库切换；传 null 表示保持工作台 UI 无衬线字体） */
  format?: DocFormatRecord | null
  /** 可选：当前所在页面是否为横向纸页（用于图片限高与 A4/A3 横向版心一致） */
  landscape?: boolean
  /** 可选：顶部停靠工具栏模式（用于版本对比等窄双栏场景，固定吸顶在编辑区顶部，不浮在正文上遮挡小标题） */
  dockedToolbar?: boolean
  /** 可选：外部单行固定顶部功能区挂载槽（传入非空 HTMLElement 时，工具条通过 createPortal 挂至顶栏并启用安静纸面） */
  toolbarPortalTarget?: HTMLElement | null
  /** 可选：当前节所属章号（用于图注/表注实时算号，如 '4.2' -> 图 4-1 / 表 4-1，仅作视觉前缀，不污染源 Markdown） */
  chapterNum?: number | string
  /** 可选：当前节点 ID 与节标题（用于右键「添加批注」写入意见修订中心） */
  nodeId?: string
  sectionTitle?: string
  /** 可选：供外层「全部保存」在保存前同步刷新当前聚焦块未失焦内容的句柄 */
  flushRef?: { current: (() => void) | null }
  /** 可选：外部强制失活序号（变化时收起当前激活块与悬浮工具栏，如外部进入标题原地改名） */
  deactivateSeq?: number
  /** 可选：轻量提示回调（用于右键 AI 润色反馈） */
  toast?: (s: string) => void
  /** 可选：编辑态纸面实时分页与横/纵向视觉渲染（合稿预览就地直编 / 独立正文编辑弹窗传入） */
  paperVisual?: {
    enabled: boolean
    initialOrientation: 'portrait' | 'landscape'
    /** 为 true 时即使正文无分页/方向指令也渲染标准 A4 纸面（默认 false，合稿预览内嵌仅含指令时拆纸） */
    alwaysSheet?: boolean
    /** 独立弹窗纸面模式（附加 .standalone 类名，按标准 A4 纵向 794px / 横向 1123px 展示） */
    standalone?: boolean
    padStyle?: Record<string, string | number>
  }
}

/**
 * 在原始块文本中查找 query 区间（优先字面匹配，未命中时自动忽略 〖粗〗/〖/粗〗/【粗】/【/粗】/** 标记再映射回原始偏移）。
 */
function findNormalizedMatchRange(raw: string, query: string): [number, number] | null {
  const q = query.trim()
  if (q === '' || raw === '') return null
  const direct = raw.indexOf(q)
  if (direct >= 0) return [direct, direct + q.length]
  const directLower = raw.toLowerCase().indexOf(q.toLowerCase())
  if (directLower >= 0) return [directLower, directLower + q.length]

  const stripToMap = (src: string): { clean: string; map: number[] } => {
    let clean = ''
    const map: number[] = []
    let i = 0
    while (i < src.length) {
      if (src.startsWith('〖粗〗', i) || src.startsWith('【粗】', i)) { i += 3; continue }
      if (src.startsWith('〖/粗〗', i) || src.startsWith('【/粗】', i)) { i += 4; continue }
      if (src.startsWith('**', i)) { i += 2; continue }
      clean += src[i]
      map.push(i)
      i += 1
    }
    return { clean, map }
  }

  const cleanQ = stripToMap(q).clean.trim()
  if (cleanQ === '') return null
  const { clean, map } = stripToMap(raw)
  let cIdx = clean.indexOf(cleanQ)
  if (cIdx < 0) cIdx = clean.toLowerCase().indexOf(cleanQ.toLowerCase())
  if (cIdx < 0) return null
  const startRaw = map[cIdx]
  const endRaw = map[cIdx + cleanQ.length - 1] + 1
  return [startRaw, endRaw]
}

function autoResizeTextarea(el: HTMLTextAreaElement | null): void {
  if (el == null) return
  el.style.height = 'auto'
  el.style.height = String(Math.max(28, el.scrollHeight)) + 'px'
}

function escapeHtmlText(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/** 将行内 Markdown（含 ** / 〖粗〗 / * / <u> / ~~，以及表格内 <br>）渲染为 contentEditable 所需的干净富文本 HTML */
function inlineMdToHtml(md: string): string {
  if (md === '') return ''
  const normalized = md.replace(/<br\s*\/?>/gi, '\n')
  const runs = parseInlineRichRuns(normalized)
  let html = ''
  for (const r of runs) {
    if (r.text === '') continue
    let chunk = escapeHtmlText(r.text).replace(/\r?\n/g, '<br>')
    if (r.strike === true) chunk = '<s>' + chunk + '</s>'
    if (r.underline === true) chunk = '<u>' + chunk + '</u>'
    if (r.italic === true) chunk = '<em>' + chunk + '</em>'
    if (r.bold === true) chunk = '<strong>' + chunk + '</strong>'
    if (r.color != null && r.color !== '') chunk = '<span style="color:' + r.color + '">' + chunk + '</span>'
    html += chunk
  }
  return html
}

function placeCaretAtEnd(el: HTMLElement): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return
  const sel = window.getSelection()
  if (sel == null) return
  const range = document.createRange()
  range.selectNodeContents(el)
  range.collapse(false)
  sel.removeAllRanges()
  sel.addRange(range)
}

function placeCaretAtTextOffset(el: HTMLElement, offset: number): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return
  const sel = window.getSelection()
  if (sel == null) return
  const target = Math.max(0, offset)
  if (target === 0) {
    const range = document.createRange()
    range.setStart(el, 0)
    range.collapse(true)
    sel.removeAllRanges()
    sel.addRange(range)
    return
  }
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
  let pos = 0
  let cur = walker.nextNode()
  while (cur != null) {
    const len = (cur.textContent ?? '').length
    if (target >= pos && target <= pos + len) {
      const range = document.createRange()
      range.setStart(cur, target - pos)
      range.collapse(true)
      sel.removeAllRanges()
      sel.addRange(range)
      return
    }
    pos += len
    cur = walker.nextNode()
  }
  placeCaretAtEnd(el)
}

function selectQueryInElement(el: HTMLElement, query: string): boolean {
  if (typeof window === 'undefined' || typeof document === 'undefined') return false
  const q = query.trim()
  if (q === '') return false
  const full = el.textContent ?? ''
  let idx = full.indexOf(q)
  if (idx < 0) idx = full.toLowerCase().indexOf(q.toLowerCase())
  if (idx < 0) return false
  const endIdx = idx + q.length
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
  let pos = 0
  let startNode: Node | null = null
  let startOff = 0
  let endNode: Node | null = null
  let endOff = 0
  let cur = walker.nextNode()
  while (cur != null) {
    const len = (cur.textContent ?? '').length
    if (startNode == null && idx >= pos && idx <= pos + len) {
      startNode = cur
      startOff = idx - pos
    }
    if (endIdx >= pos && endIdx <= pos + len) {
      endNode = cur
      endOff = endIdx - pos
      break
    }
    pos += len
    cur = walker.nextNode()
  }
  if (startNode == null || endNode == null) return false
  const sel = window.getSelection()
  if (sel == null) return false
  const range = document.createRange()
  range.setStart(startNode, startOff)
  range.setEnd(endNode, endOff)
  sel.removeAllRanges()
  sel.addRange(range)
  return true
}

function RichInlineEditable(props: {
  blockKey: string
  initialMd: string
  singleLine?: boolean
  className?: string
  style?: Record<string, string | number>
  placeholder?: string
  editorRef: (el: HTMLDivElement | null) => void
  onChangeMd: (nextMd: string) => void
  onKeyDown: (e: {
    key: string
    code?: string
    ctrlKey: boolean
    metaKey: boolean
    altKey: boolean
    shiftKey: boolean
    preventDefault(): void
    stopPropagation(): void
  }) => void
  onSelectionSync?: () => void
  onClearFormat?: () => void
  onSetAlign?: (align: BlockTextAlign) => void
  onStepFontSize?: (delta: 1 | -1) => void
}): unknown {
  const elRef = useRef<HTMLDivElement | null>(null)
  const lastMdRef = useRef<string>('\u0000__init__')
  const lastKeyRef = useRef<string>('')

  const readMd = (el: HTMLDivElement): string => {
    const raw = domToInlineMd(el)
    return props.singleLine === true ? raw.replace(/\r?\n/g, ' ') : raw
  }

  useEffect(() => {
    const el = elRef.current
    if (el == null) return
    if (lastKeyRef.current !== props.blockKey || lastMdRef.current !== props.initialMd) {
      el.innerHTML = inlineMdToHtml(props.initialMd)
      lastKeyRef.current = props.blockKey
      lastMdRef.current = props.initialMd
    }
  }, [props.blockKey, props.initialMd])

  const emit = (): void => {
    const el = elRef.current
    if (el == null) return
    const next = readMd(el)
    if (next !== lastMdRef.current) {
      lastMdRef.current = next
      props.onChangeMd(next)
    }
  }

  return h('div', {
    ref: (el: HTMLDivElement | null) => {
      elRef.current = el
      props.editorRef(el)
    },
    className: props.className,
    style: props.style,
    contentEditable: true,
    suppressContentEditableWarning: true,
    'data-placeholder': props.placeholder ?? '',
    onInput: () => {
      emit()
      props.onSelectionSync?.()
    },
    onBlur: () => {
      emit()
    },
    onKeyUp: () => {
      props.onSelectionSync?.()
    },
    onMouseUp: () => {
      props.onSelectionSync?.()
    },
    onPaste: (e: { preventDefault(): void; clipboardData?: DataTransfer | null }) => {
      e.preventDefault()
      const raw = e.clipboardData?.getData('text/plain') ?? ''
      const clean = props.singleLine === true ? raw.replace(/\r?\n/g, ' ') : raw
      if (clean === '') return
      let ok = false
      try {
        if (typeof document !== 'undefined' && typeof document.execCommand === 'function') {
          ok = document.execCommand('insertText', false, clean)
        }
      } catch { ok = false }
      if (!ok && typeof window !== 'undefined' && typeof document !== 'undefined') {
        const sel = window.getSelection()
        if (sel != null && sel.rangeCount > 0) {
          const range = sel.getRangeAt(0)
          range.deleteContents()
          const tn = document.createTextNode(clean)
          range.insertNode(tn)
          range.setStartAfter(tn)
          range.collapse(true)
          sel.removeAllRanges()
          sel.addRange(range)
        }
      }
      emit()
    },
    onKeyDown: (e: {
      key: string
      code?: string
      ctrlKey: boolean
      metaKey: boolean
      altKey: boolean
      shiftKey: boolean
      preventDefault(): void
      stopPropagation(): void
    }) => {
      const k = shortcutKeyOf(e)
      if (props.singleLine === true && k === 'enter') {
        e.preventDefault()
        return
      }
      if (isModKey(e)) {
        if (!e.shiftKey && (k === 'b' || k === 'i' || k === 'u')) {
          e.preventDefault()
          e.stopPropagation()
          const cmd = k === 'b' ? 'bold' : k === 'i' ? 'italic' : 'underline'
          try { document.execCommand(cmd, false) } catch { /* ignore */ }
          emit()
          props.onSelectionSync?.()
          return
        }
        if (e.shiftKey && k === 'x') {
          e.preventDefault()
          e.stopPropagation()
          try { document.execCommand('strikeThrough', false) } catch { /* ignore */ }
          emit()
          props.onSelectionSync?.()
          return
        }
        if (!e.shiftKey && k === '\\') {
          e.preventDefault()
          e.stopPropagation()
          if (props.onClearFormat != null) {
            props.onClearFormat()
          } else {
            try { document.execCommand('removeFormat', false) } catch { /* ignore */ }
            emit()
            props.onSelectionSync?.()
          }
          return
        }
        if (!e.shiftKey && props.onSetAlign != null) {
          if (k === 'l') { e.preventDefault(); e.stopPropagation(); props.onSetAlign('left'); return }
          if (k === 'e') { e.preventDefault(); e.stopPropagation(); props.onSetAlign('center'); return }
          if (k === 'r') { e.preventDefault(); e.stopPropagation(); props.onSetAlign('right'); return }
          if (k === 'j') { e.preventDefault(); e.stopPropagation(); props.onSetAlign('justify'); return }
        }
        if (!e.shiftKey && props.onStepFontSize != null) {
          if (k === ']') { e.preventDefault(); e.stopPropagation(); props.onStepFontSize(1); return }
          if (k === '[') { e.preventDefault(); e.stopPropagation(); props.onStepFontSize(-1); return }
        }
      }
      props.onKeyDown(e)
    },
  })
}

function renderMergedTable(
  b: EditableTableBlock,
  keyPrefix: string,
  fmt?: DocFormatRecord | null,
  onCellClick?: (r: number, c: number) => void,
  landscape = false,
  hl?: HighlightSpec | null,
  hlCounter?: { n: number },
): unknown {
  const merged = parseTableMerges(b.rawRows)
  const cells: TableCellSpec[][] = merged.cells
  const effStyle = b.tableStyle ?? fmt?.table.style ?? 'grid'
  const bdr = tableBorderStylesOf(effStyle)
  const headerBg = fmt?.table.headerBg
  const headerBold = fmt?.table.headerBold ?? true
  const tblFont = fmt != null ? cssFontFamily(fmt.table.font, fmt.body.westFont) : undefined
  const tblSize = b.fontSize != null ? String(b.fontSize) + 'pt' : (fmt != null ? String(fmt.table.size) + 'pt' : undefined)
  const tblLine = fmt?.table.lineSpacing
  const rowSpanOf = (r: number, c: number): number => {
    if (cells[r]?.[c]?.vmerge !== 'restart') return 1
    let n = 1
    while (cells[r + n]?.[c]?.vmerge === 'continue') n += 1
    return n
  }
  const colWidths = b.colWidths != null && b.colWidths.length >= b.headers.length ? b.colWidths.slice(0, b.headers.length) : null
  const colSum = colWidths != null ? colWidths.reduce((a, c) => a + Math.max(0.5, c), 0) : 0
  const colPcts = colWidths != null && colSum > 0
    ? colWidths.map((w) => ((Math.max(0.5, w) / colSum) * 100).toFixed(2) + '%')
    : null
  const wPct = computeTableWidthPct(colWidths, landscape ? 24.0 : 14.6)
  return h('div', { className: 'sw-md-tblwrap' },
    h('table', {
      className: 'sw-md-table',
      style: {
        ...bdr.table,
        ...(tblFont != null ? { fontFamily: tblFont } : {}),
        ...(tblSize != null ? { fontSize: tblSize } : {}),
        ...(tblLine != null ? { lineHeight: tblLine } : {}),
        ...(colPcts != null ? { tableLayout: 'fixed' } : {}),
        ...(wPct != null && wPct < 100 ? { width: String(wPct) + '%', marginLeft: 'auto', marginRight: 'auto' } : {}),
      },
    },
      colPcts != null
        ? h('colgroup', null, ...colPcts.map((pct, ci) => h('col', { key: keyPrefix + '-col-' + String(ci), style: { width: pct } })))
        : null,
      h('tbody', null, cells.map((row, ri) => {
        const rh = b.rowHeights?.[ri]
        return h('tr', { key: keyPrefix + '-r' + String(ri), ...(rh != null && rh > 0 ? { style: { height: String(rh) + 'pt' } } : {}) },
        row.map((cell, ci) => {
          if (cell.merged === true || cell.vmerge === 'continue') return null
          const span = rowSpanOf(ri, ci)
          const colSpan = Math.max(1, Number(cell.colspan) || 1)
          const isHeader = ri === 0
          const tag = isHeader ? 'th' : 'td'
          const attrs: Record<string, unknown> = {
            key: keyPrefix + '-c' + String(ci),
            ...(onCellClick != null ? {
              onClick: (e: { stopPropagation(): void }) => {
                e.stopPropagation()
                onCellClick(ri, ci)
              },
            } : {}),
          }
          if (span > 1) attrs.rowSpan = span
          if (colSpan > 1) attrs.colSpan = colSpan
          const align = cell.align ?? b.colAligns?.[ci] ?? (isHeader ? fmt?.table.headerAlign : fmt?.table.align)
          const cellBg = cell.shading === 'none'
            ? 'transparent'
            : (cell.shading != null && cell.shading !== ''
              ? (cell.shading.startsWith('#') ? cell.shading : '#' + cell.shading)
              : (isHeader && headerBg != null && headerBg !== '' ? headerBg : undefined))
          const cellFg = cellBg != null && cellBg !== 'transparent' ? contrastTextColorForBg(cellBg) : undefined
          attrs.style = {
            ...(isHeader ? bdr.th : bdr.td),
            ...cellBorderStylesOf(cell.borders),
            verticalAlign: cell.vAlign === 'top' ? 'top' : cell.vAlign === 'bottom' ? 'bottom' : 'middle',
            ...(align != null ? { textAlign: align } : {}),
            ...(cell.font != null && cell.font !== '' ? { fontFamily: cssFontFamily(cell.font, fmt?.body.westFont) } : {}),
            ...(cell.fontSize != null ? { fontSize: String(cell.fontSize) + 'pt' } : {}),
            ...(cellBg != null ? { backgroundColor: cellBg } : {}),
            ...(cellFg != null ? { color: cellFg } : {}),
            ...(isHeader ? { fontWeight: headerBold ? 700 : 400 } : {}),
          }
          const rawCellText = cell.text ?? ''
          const displayCellText = rawCellText.endsWith('\n') ? rawCellText + '\u00a0' : rawCellText
          return h(tag, attrs, rawCellText === '' ? '\u00a0'
            : (hl != null && hl.query !== '' && hlCounter != null
              ? renderInlineRichHighlighted(displayCellText, hl, hlCounter, keyPrefix + '-c' + String(ri) + '-' + String(ci))
              : renderInlineRich(displayCellText)))
        }),
      )
      })),
    ),
  )
}


function bodyParaStyleOf(fmt: DocFormatRecord | null): Record<string, string | number> | undefined {
  if (fmt == null) return undefined
  const b = fmt.body
  const indent = b.firstLineIndent != null && Number.isFinite(b.firstLineIndent) ? Math.max(0, b.firstLineIndent) : 0
  return {
    fontFamily: cssFontFamily(b.font, b.westFont),
    fontSize: String(b.size) + 'pt',
    lineHeight: b.lineSpacing ?? 1.5,
    marginTop: String(b.spaceBefore ?? 0) + 'pt',
    marginBottom: String(b.spaceAfter ?? 0) + 'pt',
    textIndent: indent > 0 ? String(indent) + 'em' : '0',
    ...(b.align != null ? { textAlign: b.align === 'both' ? 'justify' : b.align } : {}),
  }
}

function headingStyleOf(fmt: DocFormatRecord | null, level: number): Record<string, string | number> | undefined {
  if (fmt == null) return undefined
  const lv = Math.max(1, Math.min(9, level))
  const hs = fmt.headings[lv]
  if (hs == null) return undefined
  return {
    fontFamily: cssFontFamily(hs.font, hs.westFont ?? fmt.body.westFont),
    fontSize: String(hs.size) + 'pt',
    fontWeight: hs.bold === false ? 400 : 700,
    lineHeight: hs.lineSpacing ?? 1.35,
    marginTop: String(hs.spaceBefore ?? 10) + 'pt',
    marginBottom: String(hs.spaceAfter ?? 6) + 'pt',
    ...(hs.align != null ? { textAlign: hs.align === 'both' ? 'justify' : hs.align } : {}),
  }
}

function captionStyleOf(fmt: DocFormatRecord | null, tag: '图' | '表'): Record<string, string | number> | undefined {
  if (fmt == null) return undefined
  const c = tag === '图' ? fmt.figureCaption : fmt.tableCaption
  return {
    fontFamily: cssFontFamily(c.font, fmt.body.westFont),
    fontSize: String(c.size) + 'pt',
    fontWeight: c.bold ? 700 : 400,
    ...(c.align != null ? { textAlign: c.align === 'both' ? 'justify' : c.align } : {}),
  }
}

export function RenderedBlockEditor(props: RenderedBlockEditorProps): unknown {
  const blocks = useMemo(() => parseEditableBlocks(props.value), [props.value])
  const blockIsLandscape = useMemo(() => {
    const out: boolean[] = []
    let curLand = props.paperVisual?.initialOrientation === 'landscape' || props.landscape === true
    for (const blk of blocks) {
      if (blk.kind === 'orientation') curLand = blk.orientation === 'landscape'
      out.push(curLand)
    }
    return out
  }, [blocks, props.landscape, props.paperVisual?.initialOrientation])
  const [activeIdx, setActiveIdx] = useState<number | null>(() => {
    const init = props.initialActiveIndex
    if (init == null || init < 0) return null
    return init
  })
  const [insertMenuIdx, setInsertMenuIdx] = useState<number | null>(null)
  const [barInsOpen, setBarInsOpen] = useState(false)
  const [barPageOpen, setBarPageOpen] = useState(false)
  const [barFlipBelow, setBarFlipBelow] = useState(false)
  const [barAlignRight, setBarAlignRight] = useState(false)
  const [hlTableId, setHlTableId] = useState<string>('')
  const [pendingTableCell, setPendingTableCell] = useState<{ r: number; c: number } | null>(null)
  const [autoFormat, setAutoFormat] = useState<DocFormatRecord | null>(null)
  const [ctxMenu, setCtxMenu] = useState<{
    x: number
    y: number
    block: EditableBlock
    idx: number
    selectedText: string
    rangeParts?: { beforeMd: string; selectedMd: string; afterMd: string } | null
    fromToolbarMore?: boolean
  } | null>(null)
  const ctxMenuRef = useRef<HTMLDivElement | null>(null)
  const longPressRef = useRef<{
    timer: ReturnType<typeof setTimeout> | null
    startX: number
    startY: number
  }>({ timer: null, startX: 0, startY: 0 })
  const [polishTarget, setPolishTarget] = useState<{
    x: number
    y: number
    block: EditableParagraphBlock | EditableHeadingBlock | EditableCaptionBlock
    selectedText: string
    isPartial?: boolean
  } | null>(null)
  const polishTargetRef = useRef(polishTarget)
  polishTargetRef.current = polishTarget
  const [polishBusy, setPolishBusy] = useState(false)
  const polishingBlockId = polishTarget != null ? polishTarget.block.id : ''
  const rootRef = useRef<HTMLDivElement | null>(null)
  const blocksRef = useRef(blocks)
  blocksRef.current = blocks
  const lastSelectionRef = useRef<CachedTextSelection | null>(null)
  const selHideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [selBar, setSelBar] = useState<{ blockId: string; idx: number; text: string } | null>(null)
  const [kbBottomOffset, setKbBottomOffset] = useState(0)
  const effFormat = props.format !== undefined ? props.format : autoFormat
  const imagePageRules = effFormat?.image?.pageRules
  const standaloneImageRuleByIdx = useMemo(() => {
    const map = new Map<number, DocFormatImagePageRule>()
    if (!Array.isArray(imagePageRules) || imagePageRules.length === 0) return map
    for (let i = 0; i < blocks.length; i += 1) {
      const blk = blocks[i]
      if (blk.kind === 'image') {
        const caption = resolveImageBlockCaption(blocks, i)
        const matched = matchStandalonePageRule('image', caption, blk.path, imagePageRules)
        if (matched != null && matched.ownPage !== false) {
          map.set(i, matched)
        }
      } else if (blk.kind === 'table') {
        const caption = resolveTableBlockCaption(blocks, i)
        const matched = matchStandalonePageRule('table', caption, undefined, imagePageRules)
        if (matched != null && matched.ownPage !== false) {
          map.set(i, matched)
        }
      }
    }
    return map
  }, [blocks, imagePageRules])

  useEffect(() => {
    if (props.format !== undefined) return
    let alive = true
    const load = (force = false): void => {
      void loadEffectiveFormat(props.dir, force).then((f) => { if (alive) setAutoFormat(f) })
    }
    load(false)
    const onChanged = (): void => load(true)
    if (typeof window !== 'undefined') window.addEventListener(FORMAT_CHANGED_EVENT, onChanged)
    return () => {
      alive = false
      if (typeof window !== 'undefined') window.removeEventListener(FORMAT_CHANGED_EVENT, onChanged)
    }
  }, [props.dir, props.format])

  const headingPrefixes = useMemo(() => {
    const map = new Map<string, string>()
    if (effFormat?.headingNumbering == null || effFormat.headingNumbering === 'none') return map
    const rawChap = props.chapterNum != null ? String(props.chapterNum).trim() : ''
    const baseNums = rawChap !== '' && /^\d+(?:\.\d+)*$/.test(rawChap)
      ? rawChap.split('.').map((x) => Math.max(1, Number(x) || 1))
      : []
    const baseDepth = baseNums.length
    const counters = Array.from({ length: 9 }, (_, i) => (i < baseDepth ? baseNums[i] : 0))
    for (const b of blocks) {
      if (b.kind !== 'heading') continue
      // 若正文标题自身已带有显式多级数字编号（如 "3.1.1.1 xxx"），按实际层级计算，绝不重置为第 1 章
      const explicitMatch = /^(\d+(?:\.\d+)*)(?:\s+|$)/.exec(b.text.trim())
      if (explicitMatch != null) {
        const parts = explicitMatch[1].split('.').map((x) => Math.max(1, Number(x) || 1))
        const lv = Math.max(1, Math.min(9, parts.length))
        for (let k = 0; k < lv; k += 1) counters[k] = parts[k]
        for (let k = lv; k < 9; k += 1) counters[k] = 0
        map.set(b.id, headingPrefixOf(effFormat.headingNumbering, lv, counters.slice(0, lv)))
        continue
      }
      // 当编辑某个子节点正文（如 3.1.1）时，其内部 #/## 标题偏移到 baseDepth + b.level，杜绝误渲染为「第 1 章」
      const effLv = baseDepth > 0
        ? Math.max(baseDepth + 1, Math.min(9, baseDepth + b.level))
        : Math.max(1, Math.min(9, b.level))
      counters[effLv - 1] += 1
      for (let k = effLv; k < 9; k += 1) counters[k] = 0
      map.set(b.id, headingPrefixOf(effFormat.headingNumbering, effLv, counters.slice(0, effLv)))
    }
    return map
  }, [blocks, effFormat, props.chapterNum])
  const captionPrefixes = useMemo(() => {
    const map = new Map<string, string>()
    const rawChap = props.chapterNum != null ? String(props.chapterNum).trim() : ''
    const chapMatch = /^(\d+)/.exec(rawChap)
    let chap = chapMatch != null ? Math.max(1, Number(chapMatch[1])) : 0
    let figSeq = 0
    let tblSeq = 0
    for (const b of blocks) {
      if (b.kind === 'heading' && b.level === 1 && chapMatch == null) {
        const hm = /^(\d+)/.exec(b.text.trim())
        chap = hm != null ? Math.max(1, Number(hm[1])) : chap + 1
        figSeq = 0
        tblSeq = 0
        continue
      }
      if (b.kind !== 'caption') continue
      const curChap = Math.max(1, chap || 1)
      if (b.tag === '图') {
        figSeq += 1
        if (!/^图\s*\d/.test(b.text.trim())) map.set(b.id, '图 ' + String(curChap) + '-' + String(figSeq) + ' ')
      } else {
        tblSeq += 1
        if (!/^表\s*\d/.test(b.text.trim())) map.set(b.id, '表 ' + String(curChap) + '-' + String(tblSeq) + ' ')
      }
    }
    return map
  }, [blocks, props.chapterNum])
  const activeTaRef = useRef<HTMLTextAreaElement | null>(null)
  const activeInputRef = useRef<HTMLInputElement | null>(null)
  const activeRichRef = useRef<HTMLDivElement | null>(null)
  /** 缓存当前富文本块最近一次有效光标前后内容，防止点工具栏瞬间失焦导致段首光标丢失 */
  const lastRichCaretRef = useRef<{ blockId: string; beforeMd: string; afterMd: string } | null>(null)
  const savedColorRangeRef = useRef<Range | null>(null)
  const splitOriginRef = useRef<SplitOriginRecord[]>([])
  const pendingCaretOffsetRef = useRef<{ blockIdx: number; offset: number } | null>(null)
  const fltBarRef = useRef<HTMLDivElement | null>(null)
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const pendingUploadRef = useRef<BlockImageUploadTarget | null>(null)
  const blockElsRef = useRef<Map<string, HTMLDivElement>>(new Map())
  const pendingSelectRef = useRef<{ blockIdx: number; start: number; end: number; query?: string } | null>(null)
  const lastFocusKeyRef = useRef<string>('')
  const lastAppliedCaretKeyRef = useRef<string>('')
  const hlTableTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const appliedInitRef = useRef(false)
  const [fmtState, setFmtState] = useState<{ bold: boolean; italic: boolean; underline: boolean; strike: boolean }>({
    bold: false,
    italic: false,
    underline: false,
    strike: false,
  })
  const [commentTarget, setCommentTarget] = useState<{ x: number; y: number; selectedText: string } | null>(null)

  const refreshFmtState = (): void => {
    if (typeof document === 'undefined') return
    const richEl = activeRichRef.current
    const curBlk = safeActiveIdx != null ? blocks[safeActiveIdx] : null
    if (richEl != null && curBlk != null && (curBlk.kind === 'paragraph' || curBlk.kind === 'heading' || curBlk.kind === 'caption') && typeof window !== 'undefined') {
      try {
        const sel = window.getSelection?.()
        if (sel != null && sel.rangeCount > 0) {
          const selRange = sel.getRangeAt(0)
          if (richEl.contains(selRange.startContainer)) {
            const beforeRange = document.createRange()
            beforeRange.setStart(richEl, 0)
            beforeRange.setEnd(selRange.startContainer, selRange.startOffset)
            const beforeBox = document.createElement('div')
            beforeBox.appendChild(beforeRange.cloneContents())
            const afterRange = document.createRange()
            afterRange.setStart(selRange.startContainer, selRange.startOffset)
            afterRange.setEnd(richEl, richEl.childNodes.length)
            const afterBox = document.createElement('div')
            afterBox.appendChild(afterRange.cloneContents())
            lastRichCaretRef.current = {
              blockId: curBlk.id,
              beforeMd: domToInlineMd(beforeBox as unknown as InlineDomNode),
              afterMd: domToInlineMd(afterBox as unknown as InlineDomNode),
            }
          }
        }
      } catch { /* ignore */ }
    }
    if (typeof document.queryCommandState !== 'function') return
    try {
      const next = {
        bold: document.queryCommandState('bold'),
        italic: document.queryCommandState('italic'),
        underline: document.queryCommandState('underline'),
        strike: document.queryCommandState('strikeThrough'),
      }
      setFmtState((prev) => (
        prev.bold === next.bold && prev.italic === next.italic
        && prev.underline === next.underline && prev.strike === next.strike
          ? prev
          : next
      ))
    } catch { /* ignore */ }
  }

  const isSingleBlockMode = props.onlyBlockIndex != null && props.onlyBlockIndex >= 0
  const singleBlockIdx = isSingleBlockMode && props.onlyBlockIndex! < blocks.length ? props.onlyBlockIndex! : null
  // 当激活块下标越界（如外部删减文本后），自动收起激活态；单块模式下锁定为 singleBlockIdx
  const safeActiveIdx = isSingleBlockMode
    ? singleBlockIdx
    : (activeIdx != null && activeIdx >= 0 && activeIdx < blocks.length ? activeIdx : null)

  const selectActiveIdx = (next: number | null): void => {
    setActiveIdx(next)
    if (isSingleBlockMode) props.onActiveBlockIndexChange?.(next)
  }

  // 单块模式下若目标块下标因外部撤销/删除越界，安全通知外层退出聚焦而不崩溃
  useEffect(() => {
    if (isSingleBlockMode && singleBlockIdx == null && blocks.length > 0) {
      props.onActiveBlockIndexChange?.(null)
    }
  }, [isSingleBlockMode, singleBlockIdx, blocks.length])

  // 响应外部强制失活序号（如全局预览点击标题进入原地改名时收起下方段落的悬浮工具栏）
  useEffect(() => {
    if (props.deactivateSeq == null || props.deactivateSeq === 0) return
    setActiveIdx(null)
    setInsertMenuIdx(null)
    setBarInsOpen(false)
    setBarPageOpen(false)
  }, [props.deactivateSeq])

  // 右键上下文菜单：真实尺寸防溢出夹紧 + 点外部或 Esc 自动关闭
  useEffect(() => {
    if (ctxMenu == null || typeof document === 'undefined') return
    const el = ctxMenuRef.current
    if (el != null) {
      const r = el.getBoundingClientRect()
      const pos = clampCtxMenuPos(ctxMenu.x, ctxMenu.y, Math.ceil(r.width), Math.ceil(r.height))
      el.style.left = String(pos.left) + 'px'
      el.style.top = String(pos.top) + 'px'
    }
    const onDown = (e: Event): void => {
      const t = e.target as HTMLElement | null
      if (t?.closest('.sw-be-ctx') != null) return
      if (ctxMenu.fromToolbarMore === true && t?.closest('.sw-be-more-btn') != null) return
      setCtxMenu(null)
    }
    const onKey = (e: KeyboardEvent): void => {
      if (shortcutKeyOf(e) === 'escape') setCtxMenu(null)
    }
    document.addEventListener('pointerdown', onDown, true)
    document.addEventListener('mousedown', onDown, true)
    document.addEventListener('keydown', onKey, true)
    return () => {
      document.removeEventListener('pointerdown', onDown, true)
      document.removeEventListener('mousedown', onDown, true)
      document.removeEventListener('keydown', onKey, true)
    }
  }, [ctxMenu])

  const cancelLongPress = (): void => {
    if (longPressRef.current.timer != null) {
      clearTimeout(longPressRef.current.timer)
      longPressRef.current.timer = null
    }
  }
  useEffect(() => () => cancelLongPress(), [])

  const clearSelectionTracking = (): void => {
    if (selHideTimerRef.current != null) {
      clearTimeout(selHideTimerRef.current)
      selHideTimerRef.current = null
    }
    lastSelectionRef.current = null
    setSelBar(null)
  }

  const snapshotSelectionForBlock = (blockId: string): void => {
    if (typeof window === 'undefined' || blockId === '') return
    const live = (window.getSelection?.()?.toString() ?? '').trim()
    if (live !== '') {
      lastSelectionRef.current = { text: live, scopeId: blockId, at: Date.now() }
    }
  }

  // 实时追踪正文/标题/题注块内局部选区，供移动端触控防丢选区与底部选区胶囊使用
  useEffect(() => {
    if (typeof document === 'undefined') return
    const onSelectionChange = (): void => {
      if (polishTargetRef.current != null) return
      const root = rootRef.current
      if (root == null) return
      const sel = window.getSelection?.()
      const rawText = sel != null && !sel.isCollapsed ? sel.toString().trim() : ''
      if (rawText === '' || sel == null || sel.rangeCount === 0) {
        if (selHideTimerRef.current != null) clearTimeout(selHideTimerRef.current)
        selHideTimerRef.current = setTimeout(() => {
          selHideTimerRef.current = null
          const curSel = typeof window !== 'undefined' ? (window.getSelection?.()?.toString() ?? '').trim() : ''
          if (curSel === '') setSelBar(null)
        }, 260)
        return
      }
      const anchorNode = sel.anchorNode
      const focusNode = sel.focusNode
      const anchorEl = anchorNode != null
        ? (anchorNode.nodeType === 1 ? (anchorNode as HTMLElement) : anchorNode.parentElement)
        : null
      const focusEl = focusNode != null
        ? (focusNode.nodeType === 1 ? (focusNode as HTMLElement) : focusNode.parentElement)
        : null
      if (anchorEl == null || !root.contains(anchorEl)) {
        setSelBar(null)
        return
      }
      if (anchorEl.closest('.sw-flt-bar, .sw-be-ctx, .sw-ap-polish, .sw-sel-fab, .sw-be-dock') != null) return
      const itemEl = anchorEl.closest<HTMLElement>('[data-be-block-id]')
      const focusItemEl = focusEl?.closest<HTMLElement>('[data-be-block-id]') ?? itemEl
      if (itemEl == null || !root.contains(itemEl) || (focusItemEl != null && focusItemEl !== itemEl)) {
        setSelBar(null)
        return
      }
      const blockId = itemEl.getAttribute('data-be-block-id') ?? ''
      if (blockId === '') return
      const curBlocks = blocksRef.current
      const idx = curBlocks.findIndex((x) => x.id === blockId)
      if (idx < 0) return
      const blk = curBlocks[idx]
      if (blk.kind !== 'paragraph' && blk.kind !== 'heading' && blk.kind !== 'caption') {
        setSelBar(null)
        return
      }
      if (selHideTimerRef.current != null) {
        clearTimeout(selHideTimerRef.current)
        selHideTimerRef.current = null
      }
      lastSelectionRef.current = { text: rawText, scopeId: blockId, at: Date.now() }
      setSelBar((prev) => (
        prev != null && prev.blockId === blockId && prev.idx === idx && prev.text === rawText
          ? prev
          : { blockId, idx, text: rawText }
      ))
    }
    document.addEventListener('selectionchange', onSelectionChange)
    return () => {
      document.removeEventListener('selectionchange', onSelectionChange)
      if (selHideTimerRef.current != null) {
        clearTimeout(selHideTimerRef.current)
        selHideTimerRef.current = null
      }
    }
  }, [])

  // 监听 visualViewport，移动端软键盘弹出时将底部选区胶囊贴紧键盘上方
  useEffect(() => {
    if (selBar == null || typeof window === 'undefined' || window.visualViewport == null) {
      setKbBottomOffset(0)
      return
    }
    const vv = window.visualViewport
    const sync = (): void => {
      setKbBottomOffset(Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop)))
    }
    sync()
    vv.addEventListener('resize', sync)
    vv.addEventListener('scroll', sync)
    return () => {
      vv.removeEventListener('resize', sync)
      vv.removeEventListener('scroll', sync)
    }
  }, [selBar != null])

  // 悬浮工具栏自动防遮挡：激活块距滚动容器顶部不足、紧贴上一行短标题、或贴近右边缘时自动翻转/右对齐
  useEffect(() => {
    setBarInsOpen(false)
    setBarPageOpen(false)
    clearSelectionTracking()
    if (safeActiveIdx == null) { setBarFlipBelow(false); setBarAlignRight(false); return }
    const b = blocks[safeActiveIdx]
    if (b == null) return
    const checkPos = (): void => {
      const el = blockElsRef.current.get(b.id)
      if (el == null) return
      const rect = el.getBoundingClientRect()
      const scrollHost = el.closest('.sw-ap-canvas, .sw-edpane-prev, .sw-vrender, .sw-rl-edit-scroll')
      const hostRect = scrollHost != null ? scrollHost.getBoundingClientRect() : null
      const hostTop = hostRect != null ? hostRect.top : 0
      const nearTop = rect.top - hostTop < 72
      const overflowRight = hostRect != null && rect.left + 440 > hostRect.right
      const prevIsHeading = (safeActiveIdx > 0 && blocks[safeActiveIdx - 1]?.kind === 'heading')
        || (safeActiveIdx === 0 && el.closest('.sw-ap-inline-node') != null)
      if (nearTop) {
        setBarFlipBelow(true)
        setBarAlignRight(overflowRight)
      } else if (prevIsHeading && rect.height <= 220) {
        setBarFlipBelow(true)
        setBarAlignRight(overflowRight)
      } else if (prevIsHeading || overflowRight) {
        setBarFlipBelow(false)
        setBarAlignRight(true)
      } else {
        setBarFlipBelow(false)
        setBarAlignRight(false)
      }
    }
    checkPos()
    const el = blockElsRef.current.get(b.id)
    const scrollHost = el?.closest('.sw-ap-canvas, .sw-edpane-prev, .sw-vrender, .sw-rl-edit-scroll')
    scrollHost?.addEventListener('scroll', checkPos, { passive: true })
    return () => { scrollHost?.removeEventListener('scroll', checkPos) }
  }, [safeActiveIdx])

  // 初始聚焦处理（包括表格在内均直接在原位进入编辑）
  useEffect(() => {
    if (appliedInitRef.current) return
    appliedInitRef.current = true
    const init = props.initialActiveIndex
    if (init == null || init < 0 || init >= blocks.length) return
    setActiveIdx(init)
  }, [props.initialActiveIndex, blocks.length])

  // 响应外部 focusQuery / focusTableHint + focusSeq：查找首个匹配块（表格直接激活目标单元格 UnifiedTableGrid，不丢焦点）
  useEffect(() => {
    if (isSingleBlockMode) return
    const q = (props.focusQuery ?? '').trim()
    const th = props.focusTableHint ?? null
    if ((q === '' && th == null) || blocks.length === 0) return
    const thKey = th != null
      ? `${th.colIdx}|${th.cellText}|${th.rowTexts.slice(0, 4).join(',')}|${th.headerTexts.slice(0, 4).join(',')}`
      : ''
    const key = String(props.focusSeq ?? 0) + '\u0000' + q + '\u0000' + thKey
    if (lastFocusKeyRef.current === key) return

    const normCell = (s: string): string => s
      .replace(/\*\*|〖\/?粗〗|【\/?粗】|〖色:[^〗]*〗|〖\/色〗|[【〖]\s*(?:底纹|背景|bg)\s*[=:：＝][^】〗]*[】〗]|<br\s*\/?>/gi, '')
      .replace(/\s+/g, '')

    // 1. 优先按 focusTableHint 精确锁定目标表格、行号、列号，一步直达对应单元格编辑态
    if (th != null) {
      const hintHeaders = th.headerTexts.map(normCell).filter((x) => x !== '')
      const hintRows = th.rowTexts.map(normCell).filter((x) => x !== '')
      const hintCell = normCell(th.cellText)
      let bestIdx = -1
      let bestScore = -1
      let bestR = 0
      let bestC = Math.max(0, th.colIdx)

      for (let i = 0; i < blocks.length; i += 1) {
        const b = blocks[i]
        if (b.kind !== 'table') continue
        const allRows = [b.headers, ...b.rows]
        let hdrScore = 0
        if (hintHeaders.length > 0) {
          const bHdrs = b.headers.map(normCell)
          for (const hh of hintHeaders) {
            if (bHdrs.some((bh) => bh === hh || (bh !== '' && bh.includes(hh)))) hdrScore += 3
          }
        }
        let rowBestR = 0
        let rowBestScore = -1
        let rowBestC = Math.min(Math.max(0, th.colIdx), Math.max(0, b.headers.length - 1))
        for (let r = 0; r < allRows.length; r += 1) {
          const rowNorms = allRows[r].map(normCell)
          let rScore = 0
          for (const hr of hintRows) {
            if (rowNorms.some((rn) => rn === hr || (rn !== '' && (rn.includes(hr) || hr.includes(rn))))) rScore += 2
          }
          let matchedC = -1
          if (hintCell !== '') {
            if (th.colIdx >= 0 && th.colIdx < rowNorms.length && (rowNorms[th.colIdx] === hintCell || rowNorms[th.colIdx].includes(hintCell))) {
              rScore += 5
              matchedC = th.colIdx
            } else {
              const foundC = rowNorms.findIndex((rn) => rn === hintCell || (rn !== '' && rn.includes(hintCell)))
              if (foundC >= 0) {
                rScore += 4
                matchedC = foundC
              }
            }
          }
          if (rScore > rowBestScore) {
            rowBestScore = rScore
            rowBestR = r
            rowBestC = matchedC >= 0 ? matchedC : Math.min(Math.max(0, th.colIdx), Math.max(0, allRows[r].length - 1))
          }
        }
        const totalScore = hdrScore + Math.max(0, rowBestScore)
        if (totalScore > bestScore) {
          bestScore = totalScore
          bestIdx = i
          bestR = rowBestR
          bestC = rowBestC
        }
      }
      if (bestIdx >= 0) {
        lastFocusKeyRef.current = key
        setPendingTableCell({ r: bestR, c: bestC })
        setActiveIdx(bestIdx)
        return
      }
    }

    let hitIdx = -1
    let hitRange: [number, number] | null = null
    let hitTableCell: { r: number; c: number } | null = null
    for (let i = 0; i < blocks.length; i += 1) {
      const b = blocks[i]
      if (b.kind === 'table') {
        const allRows = [b.headers, ...b.rows]
        let found = false
        for (let r = 0; r < allRows.length && !found; r += 1) {
          for (let c = 0; c < allRows[r].length; c += 1) {
            if (findNormalizedMatchRange(allRows[r][c], q) != null) {
              hitIdx = i
              hitTableCell = { r, c }
              found = true
              break
            }
          }
        }
        if (found) break
      } else if (b.kind === 'image') {
        const r = findNormalizedMatchRange(b.alt, q)
        if (r != null) { hitIdx = i; hitRange = r; break }
      } else if (b.kind === 'pagebreak' || b.kind === 'orientation') {
        continue
      } else {
        const r = findNormalizedMatchRange(b.text, q)
        if (r != null) { hitIdx = i; hitRange = r; break }
      }
    }
    if (hitIdx < 0) return
    lastFocusKeyRef.current = key
    const hit = blocks[hitIdx]
    if (hit.kind === 'table') {
      setPendingTableCell(hitTableCell ?? { r: 0, c: 0 })
      setActiveIdx(hitIdx)
      return
    }
    pendingSelectRef.current = hitRange != null ? { blockIdx: hitIdx, start: hitRange[0], end: hitRange[1], query: q } : null
    if (safeActiveIdx === hitIdx) {
      // 已处于激活态时直接应用选区（仅外部检索跳转允许 scrollIntoView）
      const applySame = (): void => {
        if (props.scrollOnFocusQuery !== false) {
          const wrap = blockElsRef.current.get(hit.id)
          if (wrap != null && typeof wrap.scrollIntoView === 'function') {
            wrap.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
          }
        }
        const pending = pendingSelectRef.current
        pendingSelectRef.current = null
        const rich = activeRichRef.current
        if (rich != null) {
          rich.focus({ preventScroll: true })
          if (pending?.query != null && selectQueryInElement(rich, pending.query)) {
            refreshFmtState()
            return
          }
          placeCaretAtEnd(rich)
          refreshFmtState()
          return
        }
        const ta = activeTaRef.current
        if (ta != null) {
          autoResizeTextarea(ta)
          ta.focus({ preventScroll: true })
          if (pending != null) ta.setSelectionRange(pending.start, pending.end)
          return
        }
        const inp = activeInputRef.current
        if (inp != null) {
          inp.focus({ preventScroll: true })
          if (pending != null) inp.setSelectionRange(pending.start, pending.end)
        }
      }
      if (typeof requestAnimationFrame === 'function') requestAnimationFrame(applySame)
      else applySame()
      return
    }
    setActiveIdx(hitIdx)
  }, [props.focusQuery, props.focusTableHint, props.focusSeq, props.scrollOnFocusQuery, blocks])

  // 切换激活块或切换块类型（如 正文 → 图注/表注/标题）时自动聚焦（统一 preventScroll: true；仅外部检索跳转允许 scrollIntoView，直接点击严禁滚动画布）
  const activeBlockKind = safeActiveIdx != null ? (blocks[safeActiveIdx]?.kind ?? '') : ''
  useEffect(() => {
    if (safeActiveIdx == null) return
    const activeBlock = blocks[safeActiveIdx]
    const apply = (): void => {
      const pending = pendingSelectRef.current != null && pendingSelectRef.current.blockIdx === safeActiveIdx
        ? pendingSelectRef.current
        : null
      if (pending != null) pendingSelectRef.current = null
      const pendingCaret = pendingCaretOffsetRef.current != null && pendingCaretOffsetRef.current.blockIdx === safeActiveIdx
        ? pendingCaretOffsetRef.current
        : null
      if (pendingCaret != null) pendingCaretOffsetRef.current = null
      if (pending != null && props.scrollOnFocusQuery !== false && activeBlock != null) {
        const wrap = blockElsRef.current.get(activeBlock.id)
        if (wrap != null && typeof wrap.scrollIntoView === 'function') {
          wrap.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
        }
      }
      const rich = activeRichRef.current
      if (rich != null) {
        rich.focus({ preventScroll: true })
        if (pendingCaret != null) {
          placeCaretAtTextOffset(rich, pendingCaret.offset)
          refreshFmtState()
          return
        }
        const caretKey = String(safeActiveIdx) + ':' + String(props.focusSeq ?? 0)
        if (props.focusCaretOffset != null && Number.isFinite(props.focusCaretOffset) && lastAppliedCaretKeyRef.current !== caretKey) {
          lastAppliedCaretKeyRef.current = caretKey
          placeCaretAtTextOffset(rich, Math.max(0, Math.floor(props.focusCaretOffset)))
          refreshFmtState()
          return
        }
        if (pending?.query != null && selectQueryInElement(rich, pending.query)) {
          refreshFmtState()
          return
        }
        placeCaretAtEnd(rich)
        refreshFmtState()
        return
      }
      const ta = activeTaRef.current
      if (ta != null) {
        autoResizeTextarea(ta)
        ta.focus({ preventScroll: true })
        if (pending != null) {
          ta.setSelectionRange(pending.start, pending.end)
        } else {
          const end = ta.value.length
          ta.setSelectionRange(end, end)
        }
        return
      }
      const inp = activeInputRef.current
      if (inp != null) {
        inp.focus({ preventScroll: true })
        if (pending != null) {
          inp.setSelectionRange(pending.start, pending.end)
        } else {
          const end = inp.value.length
          inp.setSelectionRange(end, end)
        }
      }
    }
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(apply)
    else apply()
  }, [safeActiveIdx, activeBlockKind, props.focusSeq])

  // 全局 Ctrl+S 兜底（即使焦点不在某个 textarea 内也能保存；仅在传入 props.onSave 时消费）
  useEffect(() => {
    if (props.onSave == null || typeof document === 'undefined') return
    const onKey = (e: KeyboardEvent): void => {
      if (isModKey(e) && !e.shiftKey && shortcutKeyOf(e) === 's') {
        e.preventDefault()
        e.stopPropagation()
        props.onSave?.()
      }
    }
    document.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('keydown', onKey) }
  }, [props.onSave])

  const useRibbonPortal = props.toolbarPortalTarget != null
  const useFixedBar = useRibbonPortal || props.dockedToolbar === true
  const renderInBodyPortal = (node: unknown): unknown => (
    typeof document !== 'undefined' && document.body != null ? createPortal(node, document.body) : node
  )

  // 固定功能区模式下：点击纸面空白处自动退出块聚焦（贴近 Word 习惯，避免工具栏残留）
  useEffect(() => {
    if ((!useFixedBar && !isSingleBlockMode) || safeActiveIdx == null || typeof document === 'undefined') return
    const onDown = (e: MouseEvent): void => {
      const t = e.target as HTMLElement | null
      if (t == null) return
      if (t.closest('.sw-be-item, .sw-ribbon-slot, .sw-ribbon-bar, .sw-ed-ribbon, .sw-ap-ribbon, .sw-be-dock, .sw-flt-dropmenu, .sw-flt-color-pop, .sw-be-ctx, .sw-ap-polish, .sw-sel-fab, .sw-tbl-bar, .sw-sheet-f, .sw-ap-editft') != null) return
      if (isSingleBlockMode && t.closest('[data-block-idx], .sw-ap-h-editable, .sw-ap-emptysec, .sw-ap-pagegap') != null) return
      if (t.closest('.sw-edpane-prev, .sw-ap-canvas, .sw-be-sheets, .sw-be') != null) {
        selectActiveIdx(null)
        props.onBlurOutside?.()
      }
    }
    document.addEventListener('mousedown', onDown)
    return () => { document.removeEventListener('mousedown', onDown) }
  }, [useFixedBar, isSingleBlockMode, safeActiveIdx])

  const triggerUpload = (target: BlockImageUploadTarget): void => {
    pendingUploadRef.current = target
    fileInputRef.current?.click()
  }

  const updateBlock = (block: EditableBlock, nextMarkdown: string): void => {
    clearSelectionTracking()
    props.onChange(replaceBlockSlice(props.value, block, nextMarkdown))
  }

  const removeBlock = (block: EditableBlock): void => {
    selectActiveIdx(null)
    setInsertMenuIdx(null)
    if (block.kind === 'pagebreak' || block.kind === 'orientation') {
      const idx = blocks.findIndex((x) => x.id === block.id)
      if (idx >= 0) {
        const res = removeDirectiveBlockSmart(props.value, blocks, idx, splitOriginRef.current)
        if (res.consumedOriginIdx >= 0) splitOriginRef.current.splice(res.consumedOriginIdx, 1)
        props.onChange(res.next)
        return
      }
    }
    props.onChange(deleteBlockSlice(props.value, block))
  }

  const insertParagraphAfter = (block: EditableBlock | null, idx: number | null): void => {
    setInsertMenuIdx(null)
    const next = insertBlockAfter(props.value, block, '请输入段落内容')
    props.onChange(next)
    selectActiveIdx(idx == null ? 0 : idx + 1)
  }

  const insertParagraphBefore = (block: EditableBlock, idx: number): void => {
    setInsertMenuIdx(null)
    const eol = props.value.includes('\r\n') ? '\r\n' : '\n'
    const prefix = props.value.slice(0, block.start)
    const suffix = props.value.slice(block.start)
    const lead = prefix === '' ? '' : (prefix.endsWith(eol + eol) ? '' : (prefix.endsWith(eol) ? eol : eol + eol))
    props.onChange(prefix + lead + '请输入段落内容' + eol + eol + suffix)
    selectActiveIdx(idx)
  }

  const openBlockContextMenuAt = (
    x: number,
    y: number,
    b: EditableBlock,
    idx: number,
    opts?: { fromToolbarMore?: boolean },
  ): void => {
    if (polishTarget != null || polishTargetRef.current != null) return
    const liveSel = typeof window !== 'undefined' ? (window.getSelection?.()?.toString() ?? '').trim() : ''
    const resolvedSel = resolvePolishTargetText(liveSel, lastSelectionRef.current, b.id, '')
    let rangeParts: { beforeMd: string; selectedMd: string; afterMd: string } | null = null
    if (b.kind === 'paragraph' || b.kind === 'heading' || b.kind === 'caption') {
      const richEl = safeActiveIdx === idx ? activeRichRef.current : null
      if (richEl != null && typeof window !== 'undefined' && typeof document !== 'undefined') {
        const sel = window.getSelection?.()
        if (sel != null && sel.rangeCount > 0) {
          const selRange = sel.getRangeAt(0)
          if (richEl.contains(selRange.startContainer) && richEl.contains(selRange.endContainer)) {
            const beforeRange = document.createRange()
            beforeRange.setStart(richEl, 0)
            beforeRange.setEnd(selRange.startContainer, selRange.startOffset)
            const beforeBox = document.createElement('div')
            beforeBox.appendChild(beforeRange.cloneContents())

            const selBox = document.createElement('div')
            selBox.appendChild(selRange.cloneContents())

            const afterRange = document.createRange()
            afterRange.setStart(selRange.endContainer, selRange.endOffset)
            afterRange.setEnd(richEl, richEl.childNodes.length)
            const afterBox = document.createElement('div')
            afterBox.appendChild(afterRange.cloneContents())

            rangeParts = {
              beforeMd: domToInlineMd(beforeBox as unknown as InlineDomNode),
              selectedMd: domToInlineMd(selBox as unknown as InlineDomNode),
              afterMd: domToInlineMd(afterBox as unknown as InlineDomNode),
            }
          }
        }
      }
      if (rangeParts == null && safeActiveIdx === idx) {
        const cached = lastRichCaretRef.current
        if (cached != null && cached.blockId === b.id) {
          rangeParts = {
            beforeMd: cached.beforeMd,
            selectedMd: '',
            afterMd: cached.afterMd,
          }
        }
      }
      if (rangeParts == null && resolvedSel.text !== '') {
        const hit = findNormalizedMatchRange(b.text, resolvedSel.text)
        if (hit != null) {
          rangeParts = {
            beforeMd: b.text.slice(0, hit[0]),
            selectedMd: b.text.slice(hit[0], hit[1]),
            afterMd: b.text.slice(hit[1]),
          }
        }
      }
    }
    const pos = clampCtxMenuPos(x, y, 220, 320)
    setCtxMenu({
      x: pos.left,
      y: pos.top,
      block: b,
      idx,
      selectedText: resolvedSel.text,
      rangeParts,
      fromToolbarMore: opts?.fromToolbarMore === true,
    })
  }

  const applyCtxDirective = (
    ctx: {
      block: EditableBlock
      idx: number
      selectedText: string
      rangeParts?: { beforeMd: string; selectedMd: string; afterMd: string } | null
    },
    beforeDirective: string,
    afterDirective?: string,
  ): void => {
    const { block: b, idx, rangeParts } = ctx
    const eol = props.value.includes('\r\n') ? '\r\n' : '\n'
    clearSelectionTracking()
    const wrapTargetWithCaptionProtection = (beforeDir: string, afterDir?: string): string => {
      if (idx >= 0 && idx < blocks.length && blocks[idx]?.id === b.id) {
        const { startIdx, endIdx } = resolveCaptionLinkedBlockRange(blocks, idx)
        return wrapBlockRangeWithDirectives(props.value, blocks, startIdx, endIdx, beforeDir, afterDir)
      }
      return wrapBlockWithDirectives(props.value, b, beforeDir, afterDir)
    }

    if (b.kind === 'paragraph' && rangeParts != null) {
      const style: BlockStyleMeta = {
        font: b.font,
        size: b.size,
        align: b.align,
        firstLineIndent: b.firstLineIndent,
        lineSpacing: b.lineSpacing,
        color: b.color,
      }
      if (rangeParts.selectedMd.trim() !== '') {
        const nextMd = splitParagraphWithDirectives(
          style,
          rangeParts.beforeMd,
          rangeParts.selectedMd,
          rangeParts.afterMd,
          beforeDirective,
          afterDirective,
          eol,
        )
        props.onChange(replaceBlockSlice(props.value, b, nextMd))
        selectActiveIdx(null)
        return
      }
      if (afterDirective == null) {
        const bTrim = rangeParts.beforeMd.trim()
        const aTrim = rangeParts.afterMd.trim()
        if (bTrim !== '' && aTrim !== '') {
          splitOriginRef.current.push({ beforeTrim: bTrim, afterTrim: aTrim })
          if (splitOriginRef.current.length > 50) splitOriginRef.current.shift()
        }
        const nextMd = splitParagraphWithDirectives(
          style,
          rangeParts.beforeMd,
          '',
          rangeParts.afterMd,
          beforeDirective,
          undefined,
          eol,
        )
        props.onChange(replaceBlockSlice(props.value, b, nextMd))
        selectActiveIdx(null)
        return
      }
    }
    if (afterDirective != null) {
      props.onChange(wrapTargetWithCaptionProtection(beforeDirective, afterDirective))
      selectActiveIdx(null)
      return
    }
    if (b.kind === 'heading' || b.kind === 'caption') {
      if (rangeParts != null) {
        const built = buildDirectiveInsertionForBlock(
          b,
          rangeParts.beforeMd,
          rangeParts.selectedMd + rangeParts.afterMd,
          beforeDirective,
          eol,
        )
        props.onChange(replaceBlockSlice(props.value, b, built.replacement))
        selectActiveIdx(null)
        return
      }
      props.onChange(wrapBlockWithDirectives(props.value, b, beforeDirective))
      selectActiveIdx(null)
      return
    }
    props.onChange(wrapTargetWithCaptionProtection(beforeDirective))
    selectActiveIdx(null)
  }

  const openBlockContextMenu = (
    e: { preventDefault(): void; stopPropagation(): void; clientX: number; clientY: number },
    b: EditableBlock,
    idx: number,
    opts?: { fromToolbarMore?: boolean },
  ): void => {
    e.preventDefault()
    e.stopPropagation()
    openBlockContextMenuAt(e.clientX, e.clientY, b, idx, opts)
  }

  const openBlockPolish = (
    b: EditableParagraphBlock | EditableHeadingBlock | EditableCaptionBlock,
    x: number,
    y: number,
    targetText: string,
    isPartial: boolean,
  ): void => {
    if (polishTarget != null || polishTargetRef.current != null) return
    const clean = targetText.trim()
    if (clean === '') {
      props.toast?.('当前块内容为空，无法 AI 润色')
      return
    }
    setCtxMenu(null)
    clearSelectionTracking()
    const pos = clampCtxMenuPos(x, y, 420, 260)
    setPolishTarget({ x: pos.left, y: pos.top, block: b, selectedText: clean, isPartial })
  }

  const triggerBlockPolish = (
    b: EditableParagraphBlock | EditableHeadingBlock | EditableCaptionBlock,
    anchorEl?: HTMLElement | null,
  ): void => {
    if (polishTarget != null || polishTargetRef.current != null) return
    const liveSel = typeof window !== 'undefined' ? (window.getSelection?.()?.toString() ?? '').trim() : ''
    const resolved = resolvePolishTargetText(liveSel, lastSelectionRef.current, b.id, b.text)
    const r = anchorEl?.getBoundingClientRect?.()
    openBlockPolish(b, r != null ? r.left : 120, r != null ? r.bottom + 6 : 120, resolved.text, resolved.isPartial)
  }

  /** 触控长按（500ms 且移动 < 8px）弹出块菜单：仅用于非正文块，双重保护不干扰原生选字与润色浮窗 */
  const bindBlockLongPress = (b: EditableBlock, idx: number) => ({
    onTouchStart: (e: { touches?: ArrayLike<{ clientX: number; clientY: number }>; target?: EventTarget | null }) => {
      cancelLongPress()
      if (polishTarget != null || polishTargetRef.current != null) return
      if (e.touches == null || e.touches.length !== 1) return
      const targetEl = e.target as HTMLElement | null
      if (targetEl?.closest?.('[contenteditable="true"], textarea, input, .sw-be-rich, .sw-md-p, .sw-md-h, .sw-md-cap, button, select, .sw-flt-bar, .sw-be-acts, .sw-be-insmenu, .sw-be-ctx') != null) return
      const t = e.touches[0]
      longPressRef.current.startX = t.clientX
      longPressRef.current.startY = t.clientY
      longPressRef.current.timer = setTimeout(() => {
        longPressRef.current.timer = null
        if (polishTargetRef.current != null) return
        if (typeof window !== 'undefined' && (window.getSelection?.()?.toString() ?? '').trim() !== '') return
        openBlockContextMenuAt(longPressRef.current.startX, longPressRef.current.startY, b, idx)
      }, LONG_PRESS_DELAY_MS)
    },
    onTouchMove: (e: { touches?: ArrayLike<{ clientX: number; clientY: number }> }) => {
      if (longPressRef.current.timer == null) return
      if (e.touches == null || e.touches.length !== 1) { cancelLongPress(); return }
      const t = e.touches[0]
      if (isLongPressMoveExceeded(longPressRef.current.startX, longPressRef.current.startY, t.clientX, t.clientY)) {
        cancelLongPress()
      }
    },
    onTouchEnd: () => { cancelLongPress() },
    onTouchCancel: () => { cancelLongPress() },
  })

  const insertDirectiveAfter = (block: EditableBlock | null, rawDirective: string): void => {
    setInsertMenuIdx(null)
    setBarInsOpen(false)
    setBarPageOpen(false)
    props.onChange(insertBlockAfter(props.value, block, rawDirective))
    selectActiveIdx(null)
  }

  /** 光标感知插入分页/页面方向指令：段落支持段中拆分、段首插上方、段尾插下方；标题/题注支持段首插上方、段中/段尾插下方并保留 DOM 最新文字 */
  const insertDirectiveAtCaret = (b: EditableBlock | null, directive: string): void => {
    setInsertMenuIdx(null)
    setBarInsOpen(false)
    setBarPageOpen(false)
    if (b == null) {
      props.onChange(insertBlockAfter(props.value, null, directive))
      selectActiveIdx(null)
      return
    }
    if (b.kind === 'paragraph' || b.kind === 'heading' || b.kind === 'caption') {
      const richEl = activeRichRef.current
      let beforeMd: string | null = null
      let afterMd: string | null = null
      if (richEl != null && typeof window !== 'undefined' && typeof document !== 'undefined') {
        const sel = window.getSelection?.()
        if (sel != null && sel.rangeCount > 0) {
          const selRange = sel.getRangeAt(0)
          if (richEl.contains(selRange.startContainer)) {
            const beforeRange = document.createRange()
            beforeRange.setStart(richEl, 0)
            beforeRange.setEnd(selRange.startContainer, selRange.startOffset)
            const beforeBox = document.createElement('div')
            beforeBox.appendChild(beforeRange.cloneContents())

            const afterRange = document.createRange()
            afterRange.setStart(selRange.startContainer, selRange.startOffset)
            afterRange.setEnd(richEl, richEl.childNodes.length)
            const afterBox = document.createElement('div')
            afterBox.appendChild(afterRange.cloneContents())

            beforeMd = domToInlineMd(beforeBox as unknown as InlineDomNode)
            afterMd = domToInlineMd(afterBox as unknown as InlineDomNode)
          }
        }
      }
      if (beforeMd == null || afterMd == null) {
        const cached = lastRichCaretRef.current
        if (cached != null && cached.blockId === b.id) {
          beforeMd = cached.beforeMd
          afterMd = cached.afterMd
        }
      }
      if (beforeMd != null && afterMd != null) {
        const eol = props.value.includes('\r\n') ? '\r\n' : '\n'
        const built = buildDirectiveInsertionForBlock(b, beforeMd, afterMd, directive, eol)
        if (built.splitOrigin != null) {
          splitOriginRef.current.push(built.splitOrigin)
          if (splitOriginRef.current.length > 50) splitOriginRef.current.shift()
        }
        props.onChange(replaceBlockSlice(props.value, b, built.replacement))
        selectActiveIdx(null)
        return
      }
    }
    props.onChange(insertBlockAfter(props.value, b, directive))
    selectActiveIdx(null)
  }

  const activateBlock = (block: EditableBlock, idx: number, tableCell?: { r: number; c: number }): void => {
    props.onActivate?.()
    setInsertMenuIdx(null)
    // 全块类型（段落/标题/题注/表格/图片等）激活前统一记录滚动容器位置与点击块视口偏移，激活后立即补偿防止跳动
    const blockEl = blockElsRef.current.get(block.id) ?? null
    const scrollHost = blockEl?.closest<HTMLElement>('.sw-ap-canvas, .sw-edpane-prev, .sw-vrender, .sw-rl-edit-scroll, .sw-sheet-bd') ?? null
    const savedScrollTop = scrollHost?.scrollTop ?? null
    const origTop = blockEl != null && scrollHost != null
      ? blockEl.getBoundingClientRect().top - scrollHost.getBoundingClientRect().top
      : null
    setPendingTableCell(block.kind === 'table' ? (tableCell ?? { r: 0, c: 0 }) : null)
    setActiveIdx(idx)
    if (scrollHost != null && savedScrollTop != null && typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => {
        const nextEl = blockElsRef.current.get(block.id)
        if (nextEl != null && origTop != null) {
          const nextTop = nextEl.getBoundingClientRect().top - scrollHost.getBoundingClientRect().top
          const delta = nextTop - origTop
          if (Math.abs(delta) > 1) scrollHost.scrollTop = Math.max(0, savedScrollTop + delta)
          else scrollHost.scrollTop = savedScrollTop
        } else {
          scrollHost.scrollTop = savedScrollTop
        }
      })
    }
  }

  const handleCommonKeyDown = (e: {
    key: string
    code?: string
    ctrlKey: boolean
    metaKey: boolean
    altKey: boolean
    shiftKey: boolean
    preventDefault(): void
    stopPropagation(): void
  }): void => {
    const k = shortcutKeyOf(e)
    if (k === 'escape') {
      e.preventDefault()
      e.stopPropagation()
      selectActiveIdx(null)
      return
    }
    if (isModKey(e) && k === 'enter') {
      e.preventDefault()
      e.stopPropagation()
      selectActiveIdx(null)
      return
    }
    if (isModKey(e) && !e.shiftKey && k === 's') {
      if (props.onSave != null) {
        e.preventDefault()
        e.stopPropagation()
        props.onSave()
      }
      return
    }
    if (
      isSingleBlockMode
      && (k === 'arrowup' || k === 'arrowdown')
      && !e.ctrlKey
      && !e.metaKey
      && !e.altKey
      && !e.shiftKey
      && safeActiveIdx != null
    ) {
      const richEl = activeRichRef.current
      if (richEl != null && typeof window !== 'undefined' && typeof document !== 'undefined') {
        const sel = window.getSelection?.()
        if (sel != null && sel.rangeCount > 0 && sel.isCollapsed) {
          const range = sel.getRangeAt(0)
          if (richEl.contains(range.startContainer)) {
            const isNavTextKind = (bk: EditableBlock['kind']): boolean =>
              bk === 'paragraph' || bk === 'heading' || bk === 'caption' || bk === 'code' || bk === 'pendingTip'
            if (k === 'arrowup') {
              const pre = document.createRange()
              pre.setStart(richEl, 0)
              pre.setEnd(range.startContainer, range.startOffset)
              if (pre.toString().length === 0) {
                for (let k = safeActiveIdx - 1; k >= 0; k -= 1) {
                  if (isNavTextKind(blocks[k].kind)) {
                    e.preventDefault()
                    e.stopPropagation()
                    selectActiveIdx(k)
                    return
                  }
                }
              }
            } else {
              const post = document.createRange()
              post.setStart(range.endContainer, range.endOffset)
              post.setEnd(richEl, richEl.childNodes.length)
              if (post.toString().length === 0) {
                for (let k = safeActiveIdx + 1; k < blocks.length; k += 1) {
                  if (isNavTextKind(blocks[k].kind)) {
                    e.preventDefault()
                    e.stopPropagation()
                    pendingCaretOffsetRef.current = { blockIdx: k, offset: 0 }
                    selectActiveIdx(k)
                    return
                  }
                }
              }
            }
          }
        }
      }
    }
    if (
      k === 'backspace'
      && !e.ctrlKey
      && !e.metaKey
      && !e.altKey
      && !e.shiftKey
      && safeActiveIdx != null
      && safeActiveIdx > 0
    ) {
      const curr = blocks[safeActiveIdx]
      const richEl = activeRichRef.current
      if (
        curr?.kind === 'paragraph'
        && richEl != null
        && typeof window !== 'undefined'
        && typeof document !== 'undefined'
      ) {
        const sel = window.getSelection?.()
        if (sel != null && sel.rangeCount > 0 && sel.isCollapsed) {
          const range = sel.getRangeAt(0)
          if (richEl.contains(range.startContainer)) {
            const pre = document.createRange()
            pre.setStart(richEl, 0)
            pre.setEnd(range.startContainer, range.startOffset)
            if (pre.toString().length === 0) {
              const prev = blocks[safeActiveIdx - 1]
              if (prev?.kind === 'pagebreak' || prev?.kind === 'orientation') {
                e.preventDefault()
                e.stopPropagation()
                const res = removeDirectiveBlockSmart(props.value, blocks, safeActiveIdx - 1, splitOriginRef.current)
                if (res.consumedOriginIdx >= 0) splitOriginRef.current.splice(res.consumedOriginIdx, 1)
                props.onChange(res.next)
                if (res.merged) {
                  const targetIdx = safeActiveIdx - 2
                  pendingCaretOffsetRef.current = { blockIdx: targetIdx, offset: res.joinTextOffset }
                  selectActiveIdx(targetIdx)
                } else {
                  const targetIdx = safeActiveIdx - 1
                  pendingCaretOffsetRef.current = { blockIdx: targetIdx, offset: 0 }
                  selectActiveIdx(targetIdx)
                }
                return
              }
              if (prev?.kind === 'paragraph') {
                e.preventDefault()
                e.stopPropagation()
                const res = mergeParagraphWithPrev(props.value, blocks, safeActiveIdx)
                if (res != null) {
                  props.onChange(res.next)
                  pendingCaretOffsetRef.current = { blockIdx: res.prevIdx, offset: res.joinTextOffset }
                  selectActiveIdx(res.prevIdx)
                }
                return
              }
            }
          }
        }
      }
    }
  }

  const hiddenFileInput = h('input', {
    ref: fileInputRef,
    type: 'file',
    accept: 'image/png,image/jpeg,image/gif,image/webp',
    style: { display: 'none' },
    onChange: (e: { target: { files: ArrayLike<File> | null; value: string } }) => {
      const f = e.target.files?.[0]
      e.target.value = ''
      const target = pendingUploadRef.current
      pendingUploadRef.current = null
      if (f != null && target != null) void props.onUploadImage(f, target)
    },
  })

  const isDocked = props.dockedToolbar === true
  const activeBarKey = safeActiveIdx != null ? (blocks[safeActiveIdx]?.id ?? null) : null
  const activeIsTable = safeActiveIdx != null && blocks[safeActiveIdx]?.kind === 'table'
  const barClamp = useFloatingBarClamp(fltBarRef, activeBarKey, {
    disabled: useFixedBar || activeIsTable || blocks.length === 0,
    preferFlipBelow: !activeIsTable && barFlipBelow,
  })

  // 暴露同步 flush 句柄：外层点「全部保存」时无需等待 blur，立即将当前聚焦块的最新 DOM 内容刷入 onChange
  useEffect(() => {
    if (props.flushRef == null) return
    props.flushRef.current = () => {
      if (safeActiveIdx == null) return
      const b = blocks[safeActiveIdx]
      if (b == null) return
      if (activeRichRef.current != null && (b.kind === 'paragraph' || b.kind === 'heading' || b.kind === 'caption')) {
        const raw = domToInlineMd(activeRichRef.current)
        if (b.kind === 'paragraph') {
          const next = formatBlockWithStyle(raw, { font: b.font, size: b.size, align: b.align, firstLineIndent: b.firstLineIndent, lineSpacing: b.lineSpacing, color: b.color })
          if (next !== b.raw) updateBlock(b, next)
        } else if (b.kind === 'heading') {
          const next = '#'.repeat(b.level) + ' ' + formatBlockWithStyle(raw.replace(/\r?\n/g, ' '), { font: b.font, size: b.size, align: b.align, lineSpacing: b.lineSpacing, color: b.color })
          if (next !== b.raw) updateBlock(b, next)
        } else if (b.kind === 'caption') {
          const next = '〖' + b.tag + '〗' + raw.replace(/\r?\n/g, ' ') + '〖/' + b.tag + '〗'
          if (next !== b.raw) updateBlock(b, next)
        }
      } else if (activeTaRef.current != null && (b.kind === 'code' || b.kind === 'pendingTip')) {
        const val = activeTaRef.current.value
        if (b.kind === 'pendingTip' && val !== b.raw) updateBlock(b, val)
        else if (b.kind === 'code') {
          const eol = props.value.includes('\r\n') ? '\r\n' : '\n'
          const openLine = b.fence + (b.lang !== '' ? b.lang : '')
          const next = openLine + eol + val + eol + b.fence
          if (next !== b.raw) updateBlock(b, next)
        }
      }
    }
    return () => { if (props.flushRef != null) props.flushRef.current = null }
  })

  // 空正文入口
  if (blocks.length === 0) {
    const emptyInsertBar = h(DocInsertToolbar, {
      btnClassName: 'sw-be-btn',
      hidePageDirectives: true,
      onInsertParagraph: () => insertParagraphAfter(null, null),
      onInsertHeading: () => insertDirectiveAfter(null, '### 新小节标题'),
      onInsertTable: () => props.onInsertTableAfter(null),
      onUploadImage: () => triggerUpload({ mode: 'insertAfter', block: null }),
    })
    return h('div', { className: 'sw-be' + (useFixedBar ? ' is-quiet' : '') },
      hiddenFileInput,
      useRibbonPortal
        ? createPortal(h(RibbonPlaceholderBar, { extraActions: emptyInsertBar }), props.toolbarPortalTarget!)
        : null,
      h('div', { className: 'sw-be-empty' },
        h('div', { className: 'sw-be-empty-t' }, '当前正文为空，点击下方入口直接开始编写'),
        h('div', { className: 'sw-be-empty-acts' },
          h('button', {
            type: 'button',
            className: 'sw-btn pri',
            onClick: () => insertParagraphAfter(null, null),
          }, '＋ 添加第一段'),
          h('button', {
            type: 'button',
            className: 'sw-btn',
            onClick: () => props.onInsertTableAfter(null),
          }, '＋ 插入表格'),
          h('button', {
            type: 'button',
            className: 'sw-btn',
            disabled: props.imgBusy === true,
            onClick: () => triggerUpload({ mode: 'insertAfter', block: null }),
          }, props.imgBusy === true ? '上传中…' : '＋ 插入图片'),
        ),
      ),
    )
  }

  const bindBlockRef = (id: string) => (el: HTMLDivElement | null): void => {
    if (el != null) blockElsRef.current.set(id, el)
    else blockElsRef.current.delete(id)
  }

  const renderBarInsertDrop = (
    b: EditableBlock,
    idx: number,
    includeTable = true,
    includeImage = true,
  ): unknown => h(ToolbarDropdown, {
    label: '+ 插入 ▾',
    title: '在当前块下方插入新块',
    btnClassName: 'sw-be-btn',
  },
    h('button', {
      type: 'button',
      className: 'sw-be-btn',
      onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(),
      onClick: () => { insertParagraphAfter(b, idx) },
    }, '下方插段'),
    includeTable
      ? h('button', {
        type: 'button',
        className: 'sw-be-btn',
        onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(),
        onClick: () => { props.onInsertTableAfter(b) },
      }, '下方插表')
      : null,
    includeImage
      ? h('button', {
        type: 'button',
        className: 'sw-be-btn',
        disabled: props.imgBusy === true,
        onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(),
        onClick: () => { triggerUpload({ mode: 'insertAfter', block: b }) },
      }, '下方插图')
      : null,
  )

  const barCls = useRibbonPortal
    ? 'sw-ribbon-bar'
    : (isDocked
      ? 'sw-be-dock-inner'
      : (activeIsTable
        ? 'sw-be-tbl-sticky'
        : ('sw-flt-bar sw-be-bar' + ((barFlipBelow || barClamp.flipBelow) ? ' flip-below' : ''))))
  const barStyle = useFixedBar || activeIsTable
    ? undefined
    : ({ '--sw-bar-shift': String(barClamp.shiftX) + 'px' } as Record<string, string>)

  const applyRichCmd = (
    cmd: 'bold' | 'italic' | 'underline' | 'strikeThrough',
    onAfterSync: (nextMd: string) => void,
    singleLine = false,
  ): void => {
    const el = activeRichRef.current
    if (el == null) return
    if (typeof document !== 'undefined' && document.activeElement !== el) el.focus({ preventScroll: true })
    try {
      if (typeof document !== 'undefined' && typeof document.execCommand === 'function') {
        document.execCommand(cmd, false)
      }
    } catch { /* ignore */ }
    const raw = domToInlineMd(el)
    onAfterSync(singleLine ? raw.replace(/\r?\n/g, ' ') : raw)
    refreshFmtState()
  }

  const saveRichColorSelection = (): void => {
    const el = activeRichRef.current
    if (el == null || typeof window === 'undefined') {
      savedColorRangeRef.current = null
      return
    }
    const sel = window.getSelection()
    if (sel != null && sel.rangeCount > 0 && !sel.isCollapsed) {
      const r = sel.getRangeAt(0)
      if (el.contains(r.startContainer) && el.contains(r.endContainer)) {
        savedColorRangeRef.current = r.cloneRange()
        return
      }
    }
    savedColorRangeRef.current = null
  }

  const applyRichColor = (
    hex: string | null,
    onAfterSync: (nextMd: string) => void,
    singleLine = false,
  ): void => {
    const el = activeRichRef.current
    if (el == null) return
    if (typeof document !== 'undefined' && document.activeElement !== el) el.focus({ preventScroll: true })
    if (typeof window !== 'undefined') {
      const sel = window.getSelection()
      const hasNonEmptyInside = sel != null && sel.rangeCount > 0 && !sel.isCollapsed
        && el.contains(sel.getRangeAt(0).startContainer)
        && el.contains(sel.getRangeAt(0).endContainer)
      const saved = savedColorRangeRef.current
      if (!hasNonEmptyInside && saved != null && sel != null && el.contains(saved.startContainer) && el.contains(saved.endContainer)) {
        try {
          sel.removeAllRanges()
          sel.addRange(saved.cloneRange())
        } catch { /* ignore */ }
      }
    }
    savedColorRangeRef.current = null
    try {
      if (typeof document !== 'undefined' && typeof document.execCommand === 'function') {
        if (hex != null) {
          try { document.execCommand('styleWithCSS', false, 'true') } catch { /* ignore */ }
          document.execCommand('foreColor', false, hex)
        } else {
          const sel = typeof window !== 'undefined' ? window.getSelection() : null
          if (sel != null && sel.rangeCount > 0 && !sel.isCollapsed) {
            const range = sel.getRangeAt(0)
            const frag = range.extractContents()
            const stripColors = (node: Node): void => {
              if (node.nodeType === 1) {
                const he = node as HTMLElement
                if (he.style) he.style.color = ''
                if (he.tagName === 'FONT') he.removeAttribute('color')
              }
              for (let i = 0; i < node.childNodes.length; i += 1) stripColors(node.childNodes[i])
            }
            stripColors(frag)
            range.insertNode(frag)
          } else {
            el.querySelectorAll('span, font').forEach((n) => {
              const he = n as HTMLElement
              if (he.style) he.style.color = ''
              if (he.tagName === 'FONT') he.removeAttribute('color')
            })
          }
        }
      }
    } catch { /* ignore */ }
    const raw = domToInlineMd(el)
    onAfterSync(singleLine ? raw.replace(/\r?\n/g, ' ') : raw)
    refreshFmtState()
  }

  const clearRichFormatting = (
    onAfterSync: (nextMd: string) => void,
    singleLine = false,
    onClearBlockStyle?: (plainMd: string) => void,
  ): void => {
    const el = activeRichRef.current
    if (el == null) {
      if (onClearBlockStyle != null) onClearBlockStyle('')
      return
    }
    if (typeof document !== 'undefined' && document.activeElement !== el) el.focus({ preventScroll: true })
    const sel = typeof window !== 'undefined' ? window.getSelection() : null
    if (sel != null && sel.rangeCount > 0 && !sel.isCollapsed && el.contains(sel.anchorNode)) {
      const range = sel.getRangeAt(0)
      const plain = range.toString()
      range.deleteContents()
      const tn = document.createTextNode(plain)
      range.insertNode(tn)
      const nextRange = document.createRange()
      nextRange.selectNodeContents(tn)
      sel.removeAllRanges()
      sel.addRange(nextRange)
    } else {
      const cleaned = stripInlineFormatMd(domToInlineMd(el))
      el.innerHTML = escapeHtmlText(cleaned).replace(/\r?\n/g, '<br>')
    }
    const raw = domToInlineMd(el)
    const finalMd = singleLine ? raw.replace(/\r?\n/g, ' ') : raw
    if (onClearBlockStyle != null) onClearBlockStyle(finalMd)
    else onAfterSync(finalMd)
    refreshFmtState()
  }

  const renderRichFmtButtons = (
    onAfterSync: (nextMd: string) => void,
    singleLine = false,
    onClearBlockStyle?: (plainMd: string) => void,
  ): unknown[] => [
    h('button', {
      key: 'fmt-b',
      type: 'button',
      className: 'sw-be-btn' + (fmtState.bold ? ' on' : ''),
      style: { fontWeight: 700 },
      title: '加粗（Ctrl+B）',
      onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(),
      onClick: () => applyRichCmd('bold', onAfterSync, singleLine),
    }, 'B'),
    h('button', {
      key: 'fmt-i',
      type: 'button',
      className: 'sw-be-btn' + (fmtState.italic ? ' on' : ''),
      style: { fontStyle: 'italic' },
      title: '斜体（Ctrl+I）',
      onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(),
      onClick: () => applyRichCmd('italic', onAfterSync, singleLine),
    }, 'I'),
    h('button', {
      key: 'fmt-u',
      type: 'button',
      className: 'sw-be-btn' + (fmtState.underline ? ' on' : ''),
      style: { textDecoration: 'underline' },
      title: '下划线（Ctrl+U）',
      onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(),
      onClick: () => applyRichCmd('underline', onAfterSync, singleLine),
    }, 'U'),
    h('button', {
      key: 'fmt-s',
      type: 'button',
      className: 'sw-be-btn' + (fmtState.strike ? ' on' : ''),
      style: { textDecoration: 'line-through' },
      title: '删除线（Ctrl+Shift+X）',
      onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(),
      onClick: () => applyRichCmd('strikeThrough', onAfterSync, singleLine),
    }, 'S'),
    h(FontColorPickerButton, {
      key: 'fmt-color',
      btnClassName: 'sw-be-btn',
      title: '选中文字颜色',
      onBeforeOpen: saveRichColorSelection,
      onSelectColor: (hex) => applyRichColor(hex, onAfterSync, singleLine),
      onClearColor: () => applyRichColor(null, onAfterSync, singleLine),
    }),
    h('button', {
      key: 'fmt-clear',
      type: 'button',
      className: 'sw-be-btn',
      title: '清除格式（Ctrl+\\，清除选中文字或当前块的加粗/斜体/下划线/删除线/颜色，并重置块级样式为跟随格式）',
      onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(),
      onClick: () => clearRichFormatting(onAfterSync, singleLine, onClearBlockStyle),
    }, useRibbonPortal ? '清除' : '清除格式'),
  ]

  const FONT_OPTIONS = ['仿宋', '宋体', '黑体', '楷体', '微软雅黑'] as const
  const ALIGN_OPTIONS: Array<{ value: BlockTextAlign; label: string; title: string }> = [
    { value: 'left', label: '左', title: '左对齐（Ctrl+L）' },
    { value: 'center', label: '中', title: '居中对齐（Ctrl+E）' },
    { value: 'right', label: '右', title: '右对齐（Ctrl+R）' },
    { value: 'justify', label: '齐', title: '两端对齐（Ctrl+J）' },
  ]

  const mergeBlockStyle = (
    base: Record<string, string | number> | undefined,
    font?: string,
    align?: BlockTextAlign,
    firstLineIndent?: number,
    size?: number,
    lineSpacing?: number,
    color?: string,
  ): Record<string, string | number> | undefined => {
    if (font == null && align == null && firstLineIndent == null && size == null && lineSpacing == null && color == null) return base
    return {
      ...(base ?? {}),
      ...(font != null && font !== '' ? { fontFamily: cssFontFamily(font, effFormat?.body.westFont) } : {}),
      ...(size != null ? { fontSize: String(size) + 'pt' } : {}),
      ...(align != null ? { textAlign: align } : {}),
      ...(firstLineIndent != null ? { textIndent: firstLineIndent > 0 ? String(firstLineIndent) + 'em' : '0' } : {}),
      ...(lineSpacing != null ? { lineHeight: String(lineSpacing) } : {}),
      ...(color != null && color !== '' ? { color } : {}),
    }
  }

  const renderTypeSelect = (
    curType: string,
    onSelectType: (nextType: string) => void,
  ): unknown => h(ToolbarSelect, {
    btnClassName: 'sw-be-sel',
    style: { maxWidth: '84px' },
    ariaLabel: '块类型',
    title: '切换块类型（正文 / 标题 1–9 / 图注 / 表注）',
    value: curType,
    menuMinWidth: 124,
    options: [
      { value: 'para', label: '正文' },
      ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((lv) => ({ value: 'h' + String(lv), label: '标题 ' + String(lv), group: '标题' })),
      { value: 'cap-fig', label: '图注', group: '题注' },
      { value: 'cap-tbl', label: '表注', group: '题注' },
    ],
    onChange: onSelectType,
  })

  const renderFontSelect = (
    curFont: string | undefined,
    onSelectFont: (nextFont: string | undefined) => void,
  ): unknown => h(ToolbarSelect, {
    btnClassName: 'sw-be-sel',
    style: { maxWidth: '92px' },
    ariaLabel: '字体',
    title: '块级字体覆盖（同时生效于直编、预览与 Word 出稿）',
    value: curFont ?? '',
    menuMinWidth: 136,
    options: [
      { value: '', label: '跟随格式' },
      ...FONT_OPTIONS.map((fn) => ({ value: fn, label: fn })),
      ...(curFont != null && curFont !== '' && !(FONT_OPTIONS as readonly string[]).includes(curFont)
        ? [{ value: curFont, label: curFont }]
        : []),
    ],
    onChange: (v) => onSelectFont(v !== '' ? v : undefined),
  })

  const renderAlignButtons = (
    curAlign: BlockTextAlign | undefined,
    onSelectAlign: (nextAlign: BlockTextAlign | undefined) => void,
  ): unknown[] => ALIGN_OPTIONS.map((opt) => h('button', {
    key: 'al-' + opt.value,
    type: 'button',
    className: 'sw-be-btn' + (curAlign === opt.value ? ' on' : ''),
    style: { padding: '0 5px' },
    title: curAlign === opt.value ? opt.title + '（再次点击恢复默认）' : opt.title,
    onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(),
    onClick: () => onSelectAlign(curAlign === opt.value ? undefined : opt.value),
  }, opt.label))

  const convertBlockType = (
    b: EditableBlock,
    text: string,
    nextType: string,
    style?: { font?: string; align?: BlockTextAlign },
  ): void => {
    const single = text.replace(/\r?\n/g, ' ').trim()
    if (nextType === 'para') {
      updateBlock(b, formatBlockWithStyle(text, style))
      return
    }
    if (nextType === 'cap-fig') {
      updateBlock(b, '〖图〗' + (single === '' ? '图名' : single) + '〖/图〗')
      return
    }
    if (nextType === 'cap-tbl') {
      updateBlock(b, '〖表〗' + (single === '' ? '表名' : single) + '〖/表〗')
      return
    }
    if (nextType.startsWith('h')) {
      const lv = Math.max(1, Math.min(9, Number(nextType.slice(1)) || 1))
      updateBlock(b, '#'.repeat(lv) + ' ' + formatBlockWithStyle(single === '' ? '标题' : single, style))
    }
  }

  const renderBarTouchActions = (b: EditableBlock, idx: number): unknown[] => {
    const canPolish = b.kind === 'paragraph' || b.kind === 'heading' || b.kind === 'caption'
    const hasPartialSel = canPolish
      && selBar != null
      && selBar.blockId === b.id
      && selBar.text.trim() !== ''
      && selBar.text.trim() !== b.text.trim()
    return [
      canPolish
        ? h('button', {
          key: 'bar-polish',
          type: 'button',
          className: 'sw-be-btn pri sw-be-polish-btn',
          disabled: polishTarget != null,
          title: hasPartialSel
            ? 'AI 润色选中文字（' + String(selBar!.text.trim().length) + ' 字）'
            : 'AI 润色当前整段',
          onMouseDown: (e: { preventDefault(): void }) => {
            e.preventDefault()
            snapshotSelectionForBlock(b.id)
          },
          onTouchStart: () => {
            snapshotSelectionForBlock(b.id)
          },
          onPointerDown: (e: { preventDefault(): void }) => {
            snapshotSelectionForBlock(b.id)
            e.preventDefault()
          },
          onClick: (e: { stopPropagation(): void; currentTarget?: EventTarget | null }) => {
            e.stopPropagation()
            triggerBlockPolish(b, e.currentTarget as HTMLElement | null)
          },
        }, '✨ AI 润色')
        : null,
      canPolish && props.dir !== ''
        ? h('button', {
          key: 'bar-comment',
          type: 'button',
          className: 'sw-be-btn',
          title: hasPartialSel
            ? '对选中文字添加批注（' + String(selBar!.text.trim().length) + ' 字）'
            : '对当前段添加批注',
          onMouseDown: (e: { preventDefault(): void }) => {
            e.preventDefault()
            snapshotSelectionForBlock(b.id)
          },
          onTouchStart: () => {
            snapshotSelectionForBlock(b.id)
          },
          onPointerDown: (e: { preventDefault(): void }) => {
            snapshotSelectionForBlock(b.id)
            e.preventDefault()
          },
          onClick: (e: { stopPropagation(): void; currentTarget?: EventTarget | null; clientX?: number; clientY?: number }) => {
            e.stopPropagation()
            const liveSel = typeof window !== 'undefined' ? (window.getSelection?.()?.toString() ?? '').trim() : ''
            const resolved = resolvePolishTargetText(liveSel, lastSelectionRef.current, b.id, b.text)
            const btn = e.currentTarget as HTMLElement | null
            const r = btn?.getBoundingClientRect?.()
            const pos = clampCtxMenuPos(
              r != null ? Math.round(r.left) : (e.clientX ?? 120),
              r != null ? Math.round(r.bottom + 6) : (e.clientY ?? 120),
              420,
              260,
            )
            setCtxMenu(null)
            clearSelectionTracking()
            setCommentTarget({ x: pos.left, y: pos.top, selectedText: resolved.text })
          },
        }, '💬 批注')
        : null,
      h('button', {
        key: 'bar-more',
        type: 'button',
        className: 'sw-be-btn sw-be-more-btn',
        'aria-label': '块更多操作',
        title: '更多块操作（上下插段、分页/独立页、删除）',
        onMouseDown: (e: { preventDefault(): void }) => {
          e.preventDefault()
          snapshotSelectionForBlock(b.id)
        },
        onTouchStart: () => {
          snapshotSelectionForBlock(b.id)
        },
        onPointerDown: (e: { preventDefault(): void }) => {
          snapshotSelectionForBlock(b.id)
          e.preventDefault()
        },
        onClick: (e: { preventDefault(): void; stopPropagation(): void; currentTarget?: EventTarget | null; clientX?: number; clientY?: number }) => {
          if (ctxMenu != null && ctxMenu.fromToolbarMore === true && ctxMenu.block.id === b.id) {
            e.preventDefault()
            e.stopPropagation()
            setCtxMenu(null)
            return
          }
          const btn = e.currentTarget as HTMLElement | null
          const r = btn?.getBoundingClientRect?.()
          openBlockContextMenu({
            preventDefault: () => e.preventDefault(),
            stopPropagation: () => e.stopPropagation(),
            clientX: r != null ? Math.round(r.left) : (e.clientX ?? 0),
            clientY: r != null ? Math.round(r.bottom + 4) : (e.clientY ?? 0),
          }, b, idx, { fromToolbarMore: true })
        },
      }, '更多选项'),
    ]
  }

  const renderBlockToolbar = (b: EditableBlock, idx: number): unknown => {
    if (b.kind === 'paragraph') {
      const curStyle = {
        font: b.font,
        size: b.size,
        align: b.align,
        firstLineIndent: b.firstLineIndent,
        lineSpacing: b.lineSpacing,
        color: b.color,
      }
      const savePara = (nextText: string, nextStyle = curStyle): void => {
        updateBlock(b, formatBlockWithStyle(nextText, nextStyle))
      }
      return h('div', { ref: useFixedBar ? undefined : fltBarRef, className: barCls, style: barStyle, role: 'toolbar', 'aria-label': '段落编辑工具条' },
        renderTypeSelect('para', (t) => convertBlockType(b, b.text, t, { font: b.font, align: b.align })),
        renderFontSelect(b.font, (font) => savePara(b.text, { ...curStyle, font })),
        h(FontSizeSelect, {
          value: b.size,
          defaultSizePt: curStyle.size ?? effFormat?.body.size ?? 12,
          compact: useRibbonPortal,
          onChange: (size) => savePara(b.text, { ...curStyle, size }),
        }),
        h('span', { className: 'sw-be-sep' }),
        ...renderRichFmtButtons(
          (nextMd) => savePara(nextMd),
          false,
          (plainMd) => savePara(plainMd, { font: undefined, size: undefined, align: undefined, firstLineIndent: undefined, lineSpacing: undefined, color: undefined }),
        ),
        h('span', { className: 'sw-be-sep' }),
        ...renderAlignButtons(b.align, (align) => savePara(b.text, { ...curStyle, align })),
        h('span', { className: 'sw-be-sep' }),
        h(FirstLineIndentSelect, {
          value: b.firstLineIndent,
          defaultChars: effFormat?.body.firstLineIndent ?? 0,
          className: 'sw-be-sel',
          onChange: (firstLineIndent) => savePara(b.text, { ...curStyle, firstLineIndent }),
        }),
        h(LineSpacingSelect, {
          value: b.lineSpacing,
          className: 'sw-be-sel',
          onChange: (lineSpacing) => savePara(b.text, { ...curStyle, lineSpacing }),
        }),
        h('span', { className: 'sw-be-sep' }),
        renderBarInsertDrop(b, idx, true, true),
        h('span', { className: 'sw-be-sep' }),
        ...renderBarTouchActions(b, idx),
        useRibbonPortal ? null : h('button', { type: 'button', className: 'sw-be-btn danger', onClick: () => removeBlock(b) }, '删除'),
        useRibbonPortal ? null : h('button', { type: 'button', className: 'sw-be-btn', title: '退出编辑回到渲染态（Esc）', onClick: () => setActiveIdx(null) }, '完成'),
      )
    }
    if (b.kind === 'heading') {
      const curHStyle = { font: b.font, size: b.size, align: b.align, lineSpacing: b.lineSpacing, color: b.color }
      const saveHeading = (nextMd: string, nextStyle = curHStyle): void => {
        updateBlock(b, '#'.repeat(b.level) + ' ' + formatBlockWithStyle(nextMd.replace(/\r?\n/g, ' '), nextStyle))
      }
      return h('div', { ref: useFixedBar ? undefined : fltBarRef, className: barCls, style: barStyle, role: 'toolbar', 'aria-label': '标题编辑工具条' },
        renderTypeSelect('h' + String(Math.max(1, Math.min(9, b.level))), (t) => convertBlockType(b, b.text, t, { font: b.font, align: b.align })),
        renderFontSelect(b.font, (font) => saveHeading(b.text, { ...curHStyle, font })),
        h(FontSizeSelect, {
          value: b.size,
          defaultSizePt: curHStyle.size ?? effFormat?.headings[Math.max(1, Math.min(9, b.level))]?.size ?? Math.max(12, 22 - (b.level - 1) * 2),
          compact: useRibbonPortal,
          onChange: (size) => saveHeading(b.text, { ...curHStyle, size }),
        }),
        h('span', { className: 'sw-be-sep' }),
        ...renderRichFmtButtons(
          (nextMd) => saveHeading(nextMd),
          true,
          (plainMd) => saveHeading(plainMd, { font: undefined, size: undefined, align: undefined, lineSpacing: undefined, color: undefined }),
        ),
        h('span', { className: 'sw-be-sep' }),
        ...renderAlignButtons(b.align, (align) => saveHeading(b.text, { ...curHStyle, align })),
        h(LineSpacingSelect, {
          value: b.lineSpacing,
          className: 'sw-be-sel',
          onChange: (lineSpacing) => saveHeading(b.text, { ...curHStyle, lineSpacing }),
        }),
        h('span', { className: 'sw-be-sep' }),
        renderBarInsertDrop(b, idx, true, true),
        h('span', { className: 'sw-be-sep' }),
        ...renderBarTouchActions(b, idx),
        useRibbonPortal ? null : h('button', { type: 'button', className: 'sw-be-btn danger', onClick: () => removeBlock(b) }, '删除'),
        useRibbonPortal ? null : h('button', { type: 'button', className: 'sw-be-btn', onClick: () => setActiveIdx(null) }, '完成'),
      )
    }
    if (b.kind === 'caption') {
      const saveCaption = (nextMd: string): void => {
        updateBlock(b, '〖' + b.tag + '〗' + nextMd.replace(/\r?\n/g, ' ') + '〖/' + b.tag + '〗')
      }
      return h('div', { ref: useFixedBar ? undefined : fltBarRef, className: barCls, style: barStyle, role: 'toolbar', 'aria-label': '题注编辑工具条' },
        renderTypeSelect(b.tag === '图' ? 'cap-fig' : 'cap-tbl', (t) => convertBlockType(b, b.text, t)),
        h('span', { className: 'sw-be-sep' }),
        ...renderRichFmtButtons(saveCaption, true),
        h('span', { className: 'sw-be-sep' }),
        renderBarInsertDrop(b, idx, true, false),
        h('span', { className: 'sw-be-sep' }),
        ...renderBarTouchActions(b, idx),
        useRibbonPortal ? null : h('button', { type: 'button', className: 'sw-be-btn danger', onClick: () => removeBlock(b) }, '删除'),
        useRibbonPortal ? null : h('button', { type: 'button', className: 'sw-be-btn', onClick: () => setActiveIdx(null) }, '完成'),
      )
    }
    if (b.kind === 'image') {
      const src = contentMediaUrl(props.dir, b.path, props.rev)
      const openable = !/^https?:/i.test(b.path) && props.dir !== ''
      return h('div', { className: barCls, role: 'toolbar', 'aria-label': '图片编辑工具条' },
        h('input', {
          ref: activeInputRef,
          type: 'text',
          className: 'sw-be-altin',
          style: { flex: '0 1 130px', minWidth: '90px' },
          value: b.alt,
          placeholder: '图片说明',
          onInput: (e: { target: { value: string } }) => {
            const nextAlt = e.target.value.replace(/[\r\n\]]/g, '')
            updateBlock(b, formatImageBlock(nextAlt, b.path, b.rotate))
          },
          onKeyDown: handleCommonKeyDown,
        }),
        h('button', {
          type: 'button',
          className: 'sw-be-btn',
          title: '逆时针旋转 90°',
          onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(),
          onClick: () => {
            const next = (((b.rotate ?? 0) + 270) % 360) as 0 | 90 | 180 | 270
            updateBlock(b, formatImageBlock(b.alt, b.path, next))
          },
        }, '↺ 左旋'),
        h('button', {
          type: 'button',
          className: 'sw-be-btn',
          title: '顺时针旋转 90°',
          onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(),
          onClick: () => {
            const next = (((b.rotate ?? 0) + 90) % 360) as 0 | 90 | 180 | 270
            updateBlock(b, formatImageBlock(b.alt, b.path, next))
          },
        }, '↻ 右旋'),
        (b.rotate ?? 0) !== 0
          ? h('button', {
            type: 'button',
            className: 'sw-be-btn on',
            title: '点击复位 0°',
            onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(),
            onClick: () => updateBlock(b, formatImageBlock(b.alt, b.path, 0)),
          }, String(b.rotate) + '°')
          : null,
        h('button', {
          type: 'button',
          className: 'sw-be-btn pri',
          disabled: props.imgBusy === true,
          onClick: () => triggerUpload({ mode: 'replace', block: b }),
        }, props.imgBusy === true ? '上传中…' : '替换图'),
        openable && props.onEditSvg != null && /\.svg$/i.test(b.path)
          ? h('button', {
            type: 'button',
            className: 'sw-be-btn pri',
            onClick: () => props.onEditSvg?.(b.path),
          }, '编辑 SVG')
          : null,
        openable && props.onBackfill != null
          ? h('button', {
            type: 'button',
            className: 'sw-be-btn',
            onClick: () => props.onBackfill?.(b.path, null),
          }, '回填')
          : null,
        props.onPreview != null
          ? h('button', {
            type: 'button',
            className: 'sw-be-btn',
            onClick: () => props.onPreview?.(src),
          }, '大图')
          : null,
        h('span', { className: 'sw-be-sep' }),
        renderBarInsertDrop(b, idx, true, true),
        h('span', { className: 'sw-be-sep' }),
        ...renderBarTouchActions(b, idx),
        h('button', { type: 'button', className: 'sw-be-btn danger', onClick: () => removeBlock(b) }, '删除'),
        useRibbonPortal ? null : h('button', { type: 'button', className: 'sw-be-btn', onClick: () => setActiveIdx(null) }, '完成'),
      )
    }
    if (b.kind === 'code') {
      return h('div', { className: barCls, role: 'toolbar', 'aria-label': '代码块编辑工具条' },
        h('span', { className: 'sw-be-lbl' }, '代码' + (b.lang !== '' ? ' · ' + b.lang : '')),
        h('span', { className: 'sw-be-sep' }),
        renderBarInsertDrop(b, idx, true, false),
        h('span', { className: 'sw-be-sep' }),
        ...renderBarTouchActions(b, idx),
        h('button', { type: 'button', className: 'sw-be-btn danger', onClick: () => removeBlock(b) }, '删除'),
        useRibbonPortal ? null : h('button', { type: 'button', className: 'sw-be-btn', onClick: () => setActiveIdx(null) }, '完成'),
      )
    }
    if (b.kind === 'pendingTip') {
      return h('div', { className: barCls, role: 'toolbar', 'aria-label': '待确认提示编辑工具条' },
        h('span', { className: 'sw-be-tip-badge' }, '【待确认】不进合稿'),
        h('span', { className: 'sw-be-sep' }),
        renderBarInsertDrop(b, idx, false, false),
        h('span', { className: 'sw-be-sep' }),
        ...renderBarTouchActions(b, idx),
        h('button', { type: 'button', className: 'sw-be-btn danger', onClick: () => removeBlock(b) }, '删除'),
        useRibbonPortal ? null : h('button', { type: 'button', className: 'sw-be-btn', onClick: () => setActiveIdx(null) }, '完成'),
      )
    }
    return h('div', { className: barCls, role: 'toolbar', 'aria-label': '表格编辑工具条' },
      h('span', { className: 'sw-be-lbl' }, '表格编辑中（使用表内工具调整行列/对齐）'),
      h('span', { className: 'sw-grow' }),
      ...renderBarTouchActions(b, idx),
      useRibbonPortal ? null : h('button', { type: 'button', className: 'sw-be-btn', onClick: () => setActiveIdx(null) }, '完成'),
    )
  }

  const renderPolishLockedRich = (text: string, selectedText: string, keyPrefix: string): unknown => {
    const cleanSel = selectedText.trim()
    const range = cleanSel !== '' ? findNormalizedMatchRange(text, cleanSel) : null
    const [s, e] = range ?? [0, text.length]
    const nodes: unknown[] = []
    if (s > 0) nodes.push(h('span', { key: keyPrefix + '-pre' }, renderInlineRich(text.slice(0, s))))
    nodes.push(
      h('mark', {
        key: keyPrefix + '-lock',
        className: 'sw-polish-lock' + (polishBusy ? ' is-busy' : ''),
      },
        renderInlineRich(text.slice(s, e)),
        polishBusy
          ? h('span', { className: 'sw-polish-lock-tag' }, h('span', { className: 'sw-spin' }), '润色中')
          : null,
      ),
    )
    if (e < text.length) nodes.push(h('span', { key: keyPrefix + '-post' }, renderInlineRich(text.slice(e))))
    return nodes
  }

  const readLiveRichMd = (fallback: string, singleLine = false): string => {
    const el = activeRichRef.current
    if (el == null) return fallback
    const raw = domToInlineMd(el)
    return singleLine ? raw.replace(/\r?\n/g, ' ') : raw
  }

  const renderActiveEditor = (b: EditableBlock, idx: number): unknown => {
    // 1. 段落就地富文本编辑（所见即所得 contentEditable，紧凑工具栏含类型/字体/对齐/B·I·U·S）
    if (b.kind === 'paragraph') {
      const curStyle = { font: b.font, size: b.size, align: b.align, firstLineIndent: b.firstLineIndent, lineSpacing: b.lineSpacing, color: b.color }
      const savePara = (nextText: string, nextStyle = curStyle): void => {
        updateBlock(b, formatBlockWithStyle(nextText, nextStyle))
      }
      const baseParaStyle = props.bodyStyleOverride != null
        ? { ...(bodyParaStyleOf(effFormat) ?? {}), ...props.bodyStyleOverride }
        : bodyParaStyleOf(effFormat)
      const pStyle = mergeBlockStyle(baseParaStyle, b.font, b.align, b.firstLineIndent, b.size, b.lineSpacing, b.color)
      const isFrozen = polishingBlockId === b.id
      return h('div', { className: 'sw-be-item active' + (isFrozen ? ' sw-be-frozen' : ''), 'data-be-block-id': b.id, key: b.id, ref: bindBlockRef(b.id) },
        useFixedBar ? null : renderBlockToolbar(b, idx),
        isFrozen && polishTarget != null
          ? h('div', {
            className: 'sw-be-rich sw-md-p',
            style: pStyle,
            contentEditable: false,
          }, renderPolishLockedRich(b.text, polishTarget.selectedText, b.id))
          : h(RichInlineEditable, {
            blockKey: b.id,
            initialMd: b.text,
            className: 'sw-be-rich sw-md-p',
            style: pStyle,
            placeholder: '输入段落内容',
            editorRef: (el) => { activeRichRef.current = el },
            onChangeMd: (nextMd) => { if (!isFrozen) savePara(nextMd) },
            onKeyDown: handleCommonKeyDown,
            onSelectionSync: refreshFmtState,
            onClearFormat: () => {
              if (isFrozen) return
              clearRichFormatting(
                (nextMd) => savePara(nextMd),
                false,
                (plainMd) => savePara(plainMd, { font: undefined, size: undefined, align: undefined, firstLineIndent: undefined, lineSpacing: undefined, color: undefined }),
              )
            },
            onSetAlign: (align) => {
              if (isFrozen) return
              savePara(readLiveRichMd(b.text), { ...curStyle, align })
            },
            onStepFontSize: (delta) => {
              if (isFrozen) return
              const basePt = b.size ?? effFormat?.body.size ?? 12
              savePara(readLiveRichMd(b.text), { ...curStyle, size: stepFontSizePt(basePt, delta) })
            },
          }),
      )
    }

    // 2. 标题就地富文本编辑
    if (b.kind === 'heading') {
      const hStyle = mergeBlockStyle(headingStyleOf(effFormat, b.level), b.font, b.align, undefined, b.size, b.lineSpacing, b.color)
      const hRowStyle: Record<string, string | number> = {}
      if (hStyle?.marginTop != null) hRowStyle.marginTop = hStyle.marginTop
      if (hStyle?.marginBottom != null) hRowStyle.marginBottom = hStyle.marginBottom
      const hInnerStyle: Record<string, string | number> = { ...(hStyle ?? {}), marginTop: 0, marginBottom: 0 }
      const hPrefix = headingPrefixes.get(b.id) ?? ''
      const curHStyle = { font: b.font, size: b.size, align: b.align, lineSpacing: b.lineSpacing, color: b.color }
      const saveHeading = (nextMd: string, nextStyle = curHStyle): void => {
        updateBlock(b, '#'.repeat(b.level) + ' ' + formatBlockWithStyle(nextMd.replace(/\r?\n/g, ' '), nextStyle))
      }
      const isFrozen = polishingBlockId === b.id
      return h('div', { className: 'sw-be-item active' + (isFrozen ? ' sw-be-frozen' : ''), 'data-be-block-id': b.id, key: b.id, ref: bindBlockRef(b.id) },
        useFixedBar ? null : renderBlockToolbar(b, idx),
        h('div', { className: 'sw-be-hrow', style: hRowStyle },
          hPrefix !== '' ? h('span', { className: 'sw-md-h', style: { ...hInnerStyle, whiteSpace: 'nowrap', flex: 'none' } }, hPrefix) : null,
          isFrozen && polishTarget != null
            ? h('div', {
              className: 'sw-be-rich sw-md-h sw-md-h' + String(Math.min(6, b.level)),
              style: hInnerStyle,
              contentEditable: false,
            }, renderPolishLockedRich(b.text, polishTarget.selectedText, b.id))
            : h(RichInlineEditable, {
              blockKey: b.id,
              initialMd: b.text,
              singleLine: true,
              className: 'sw-be-rich sw-md-h sw-md-h' + String(Math.min(6, b.level)),
              style: hInnerStyle,
              placeholder: '输入标题文字',
              editorRef: (el) => { activeRichRef.current = el },
              onChangeMd: (nextMd) => saveHeading(nextMd),
              onKeyDown: handleCommonKeyDown,
              onSelectionSync: refreshFmtState,
              onClearFormat: () => {
                if (isFrozen) return
                clearRichFormatting(
                  (nextMd) => saveHeading(nextMd),
                  true,
                  (plainMd) => saveHeading(plainMd, { font: undefined, size: undefined, align: undefined, lineSpacing: undefined, color: undefined }),
                )
              },
              onSetAlign: (align) => {
                if (isFrozen) return
                saveHeading(readLiveRichMd(b.text, true), { ...curHStyle, align })
              },
              onStepFontSize: (delta) => {
                if (isFrozen) return
                const basePt = b.size ?? effFormat?.headings[Math.max(1, Math.min(9, b.level))]?.size ?? Math.max(12, 22 - (b.level - 1) * 2)
                saveHeading(readLiveRichMd(b.text, true), { ...curHStyle, size: stepFontSizePt(basePt, delta) })
              },
            }),
        ),
      )
    }

    // 3. 题注就地富文本编辑（自动维护 〖表〗…〖/表〗 / 〖图〗…〖/图〗）
    if (b.kind === 'caption') {
      const capPrefix = captionPrefixes.get(b.id) ?? ''
      const saveCaption = (nextMd: string): void => {
        updateBlock(b, '〖' + b.tag + '〗' + nextMd.replace(/\r?\n/g, ' ') + '〖/' + b.tag + '〗')
      }
      const isFrozen = polishingBlockId === b.id
      return h('div', { className: 'sw-be-item active' + (isFrozen ? ' sw-be-frozen' : ''), 'data-be-block-id': b.id, key: b.id, ref: bindBlockRef(b.id) },
        useFixedBar ? null : renderBlockToolbar(b, idx),
        h('div', { className: 'sw-be-capwrap' },
          capPrefix !== '' ? h('span', { className: 'sw-md-cap', style: { ...captionStyleOf(effFormat, b.tag), whiteSpace: 'nowrap', userSelect: 'none' } }, capPrefix) : null,
          isFrozen && polishTarget != null
            ? h('div', {
              className: 'sw-be-rich sw-md-cap',
              style: captionStyleOf(effFormat, b.tag),
              contentEditable: false,
            }, renderPolishLockedRich(b.text, polishTarget.selectedText, b.id))
            : h(RichInlineEditable, {
              blockKey: b.id,
              initialMd: b.text,
              singleLine: true,
              className: 'sw-be-rich sw-md-cap',
              style: captionStyleOf(effFormat, b.tag),
              placeholder: '输入题注文字',
              editorRef: (el) => { activeRichRef.current = el },
              onChangeMd: saveCaption,
              onKeyDown: handleCommonKeyDown,
              onSelectionSync: refreshFmtState,
              onClearFormat: () => {
                if (isFrozen) return
                clearRichFormatting(saveCaption, true)
              },
            }),
        ),
      )
    }

    // 4. 图片就地编辑
    if (b.kind === 'image') {
      const src = contentMediaUrl(props.dir, b.path, props.rev)
      const isSvgEditable = !/^https?:/i.test(b.path) && props.dir !== '' && props.onEditSvg != null && /\.svg$/i.test(b.path)
      const isStandaloneRuleImg = standaloneImageRuleByIdx.has(idx)
      const fmtImg = !isStandaloneRuleImg && effFormat != null
        ? resolveFormatImageStyle(effFormat.image, { landscape: blockIsLandscape[idx] })
        : null
      return h('div', { className: 'sw-be-item active', 'data-be-block-id': b.id, key: b.id, ref: bindBlockRef(b.id) },
        useFixedBar ? null : renderBlockToolbar(b, idx),
        h('figure', { className: 'sw-md-fig' },
          h(RotatedImage, {
            className: 'sw-md-img',
            src,
            alt: b.alt,
            rotate: b.rotate,
            loading: 'lazy',
            title: isSvgEditable ? '双击编辑 SVG' : undefined,
            style: isStandaloneRuleImg
              ? {
                width: '100%',
                maxWidth: '100%',
                height: 'auto',
                objectFit: 'contain',
                display: 'block',
                margin: '0 auto',
                ...(isSvgEditable ? { cursor: 'pointer' } : {}),
              }
              : {
                ...(fmtImg?.imgStyle ?? {}),
                ...(isSvgEditable ? { cursor: 'pointer' } : {}),
              },
            onClick: !isSvgEditable && props.onPreview != null ? () => props.onPreview?.(src) : undefined,
            onDoubleClick: isSvgEditable
              ? (e: { stopPropagation(): void }) => { e.stopPropagation(); props.onEditSvg?.(b.path) }
              : undefined,
          }),
          h('div', { className: 'sw-dim', style: { fontSize: '11.5px' } }, '路径：' + b.path + (isSvgEditable ? '（双击图片编辑 SVG）' : '')),
        ),
      )
    }

    // 5. 代码块就地编辑
    if (b.kind === 'code') {
      const eol = props.value.includes('\r\n') ? '\r\n' : '\n'
      const openLine = b.fence + (b.lang !== '' ? b.lang : '')
      return h('div', { className: 'sw-be-item active', 'data-be-block-id': b.id, key: b.id, ref: bindBlockRef(b.id) },
        useFixedBar ? null : renderBlockToolbar(b, idx),
        h('textarea', {
          ref: activeTaRef,
          className: 'sw-be-ta sw-be-code-ta',
          rows: Math.max(3, b.text.split('\n').length),
          spellCheck: false,
          value: b.text,
          onChange: (e: { target: HTMLTextAreaElement }) => {
            autoResizeTextarea(e.target)
            updateBlock(b, openLine + eol + e.target.value + eol + b.fence)
          },
          onKeyDown: handleCommonKeyDown,
        }),
      )
    }

    // 6. 【待确认】提示块就地编辑（绝不静默丢弃）
    if (b.kind === 'pendingTip') {
      return h('div', { className: 'sw-be-item active sw-be-tip-active', 'data-be-block-id': b.id, key: b.id, ref: bindBlockRef(b.id) },
        useFixedBar ? null : renderBlockToolbar(b, idx),
        h('textarea', {
          ref: activeTaRef,
          className: 'sw-be-ta sw-be-tip-ta',
          rows: 1,
          value: b.text,
          onChange: (e: { target: HTMLTextAreaElement }) => {
            autoResizeTextarea(e.target)
            updateBlock(b, e.target.value)
          },
          onKeyDown: handleCommonKeyDown,
        }),
      )
    }

    // 7. 表格纸面原地直编（与放大弹窗共用 UnifiedTableGrid 唯一真源）
    if (b.kind === 'table') {
      const tblData: MdTable = {
        headers: b.headers,
        aligns: b.aligns,
        rows: b.rows,
        ...(b.tableStyle != null ? { tableStyle: b.tableStyle } : {}),
        ...(b.fontSize != null ? { fontSize: b.fontSize } : {}),
        ...(b.colWidths != null ? { colWidths: b.colWidths } : {}),
        ...(b.rowHeights != null ? { rowHeights: b.rowHeights } : {}),
        ...(b.formulas != null ? { formulas: b.formulas } : {}),
      }
      return h('div', { className: 'sw-be-item active is-table', 'data-be-block-id': b.id, key: b.id, ref: bindBlockRef(b.id) },
        h(UnifiedTableGrid, {
          tableId: b.id,
          table: tblData,
          mode: 'inline',
          format: effFormat,
          colAligns: b.colAligns,
          contentWidthCm: blockIsLandscape[idx] ? 24.0 : 14.6,
          barCls,
          barRef: useFixedBar ? undefined : fltBarRef,
          barStyle,
          toolbarPortalTarget: props.toolbarPortalTarget,
          initialCell: pendingTableCell ?? (isSingleBlockMode ? (props.initialTableCell ?? null) : null),
          onChange: (nextTbl) => updateBlock(b, serializeMdTable(nextTbl)),
          onOpenModal: () => {
            selectActiveIdx(null)
            props.onEditTable(tblData, { start: b.start, end: b.end })
          },
          onRemove: () => removeBlock(b),
          onDone: () => selectActiveIdx(null),
          onSave: props.onSave,
        }),
      )
    }

    if (b.kind === 'pagebreak' || b.kind === 'orientation') {
      const isPb = b.kind === 'pagebreak'
      const lbl = isPb ? '分页符' : (b.orientation === 'landscape' ? '页面方向：横向' : '页面方向：纵向')
      return h('div', { className: 'sw-be-item active', 'data-be-block-id': b.id, key: b.id, ref: bindBlockRef(b.id) },
        h('div', { className: 'sw-be-divider' },
          h('span', { className: 'sw-be-divider-line' }),
          h('span', { className: 'sw-be-divider-tag' }, '--- ' + lbl + ' ---'),
          !isPb
            ? h('button', {
              type: 'button',
              className: 'sw-be-btn',
              onClick: (e: { stopPropagation(): void }) => {
                e.stopPropagation()
                const nextOri = b.orientation === 'landscape' ? 'portrait' : 'landscape'
                updateBlock(b, '<!-- orientation: ' + nextOri + ' -->')
              },
            }, b.orientation === 'landscape' ? '切为纵向' : '切为横向')
            : null,
          h('button', {
            type: 'button',
            className: 'sw-be-btn danger',
            onClick: (e: { stopPropagation(): void }) => { e.stopPropagation(); removeBlock(b) },
          }, '删除'),
          h('span', { className: 'sw-be-divider-line' }),
        ),
      )
    }

    return null
  }

  const hlCounter = { n: 0 }
  const renderBlockRich = (text: string, keyPrefix: string): unknown => {
    if (props.highlight != null && props.highlight.query !== '') {
      return renderInlineRichHighlighted(text, props.highlight, hlCounter, keyPrefix)
    }
    return renderInlineRich(text)
  }

  const renderStaticBlock = (b: EditableBlock, idx: number): unknown => {
    const isPolishLocked = polishTarget != null && polishTarget.block.id === b.id
    let content: unknown
    if (b.kind === 'heading') {
      const hPrefix = headingPrefixes.get(b.id) ?? ''
      const hTxt = hPrefix !== '' ? stripLeadingHeadingNumber(b.text) : b.text
      content = h('div', {
        className: 'sw-md-h sw-md-h' + String(Math.min(6, b.level)),
        style: mergeBlockStyle(headingStyleOf(effFormat, b.level), b.font, b.align, undefined, b.size, b.lineSpacing, b.color),
      }, hPrefix, isPolishLocked ? renderPolishLockedRich(hTxt, polishTarget.selectedText, b.id) : renderBlockRich(hTxt, b.id + '-h'))
    } else if (b.kind === 'caption') {
      const capPrefix = captionPrefixes.get(b.id) ?? ''
      content = h('div', {
        className: 'sw-md-cap',
        style: captionStyleOf(effFormat, b.tag),
      }, capPrefix, isPolishLocked ? renderPolishLockedRich(b.text, polishTarget.selectedText, b.id) : renderBlockRich(b.text, b.id + '-c'))
    } else if (b.kind === 'code') {
      content = h('pre', { className: 'sw-md-code' }, b.text)
    } else if (b.kind === 'table') {
      content = renderMergedTable(b, b.id, effFormat, (r, c) => activateBlock(b, idx, { r, c }), blockIsLandscape[idx], props.highlight, hlCounter)
    } else if (b.kind === 'image') {
      const src = contentMediaUrl(props.dir, b.path, props.rev)
      const isSvgEditable = !/^https?:/i.test(b.path) && props.dir !== '' && props.onEditSvg != null && /\.svg$/i.test(b.path)
      const isStandaloneRuleImg = standaloneImageRuleByIdx.has(idx)
      const fmtImg = !isStandaloneRuleImg && effFormat != null
        ? resolveFormatImageStyle(effFormat.image, { landscape: blockIsLandscape[idx] })
        : null
      const next = blocks[idx + 1]
      const altEcho = b.alt.trim() !== '' && next != null
        && (next.kind === 'caption' || next.kind === 'paragraph')
        && next.text.trim() === b.alt.trim()
      const hasCaption = b.alt !== '' && !altEcho
      content = h('figure', { className: 'sw-md-fig' },
        h(RotatedImage, {
          className: 'sw-md-img',
          src,
          alt: b.alt,
          rotate: b.rotate,
          loading: 'lazy',
          title: isSvgEditable ? '双击编辑 SVG（单击选中）' : undefined,
          style: isStandaloneRuleImg
            ? {
              width: '100%',
              maxWidth: '100%',
              height: 'auto',
              objectFit: 'contain',
              display: 'block',
              margin: '0 auto',
              ...(isSvgEditable ? { cursor: 'pointer' } : {}),
            }
            : {
              ...(fmtImg?.imgStyle ?? {}),
              ...(isSvgEditable ? { cursor: 'pointer' } : {}),
            },
          onDoubleClick: isSvgEditable
            ? (e: { stopPropagation(): void }) => { e.stopPropagation(); props.onEditSvg?.(b.path) }
            : undefined,
        }),
        hasCaption ? h('div', { className: 'sw-md-cap', style: captionStyleOf(effFormat, '图') }, renderBlockRich(b.alt, b.id + '-alt')) : null,
      )
    } else if (b.kind === 'pendingTip') {
      content = h('div', { className: 'sw-be-tip' },
        h('span', { className: 'sw-be-tip-badge' }, '待确认'),
        h('span', { className: 'sw-be-tip-txt' }, b.text),
      )
    } else if (b.kind === 'pagebreak' || b.kind === 'orientation') {
      const isPb = b.kind === 'pagebreak'
      const lbl = isPb
        ? '分页符'
        : (b.orientation === 'landscape' ? '分节符 · 横向页面 (A4 横)' : '分节符 · 纵向页面 (A4 纵)')
      content = h('div', {
        className: 'sw-be-divider' + (isPb ? '' : ' is-section'),
        onClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
      },
        h('span', { className: 'sw-be-divider-line' }),
        h('div', { className: 'sw-be-divider-pill' },
          h('span', { className: 'sw-be-divider-tag' }, lbl),
          !isPb
            ? h('button', {
              type: 'button',
              className: 'sw-be-btn',
              onClick: (e: { stopPropagation(): void }) => {
                e.stopPropagation()
                const nextOri = b.orientation === 'landscape' ? 'portrait' : 'landscape'
                updateBlock(b, '<!-- orientation: ' + nextOri + ' -->')
              },
            }, b.orientation === 'landscape' ? '切为纵向' : '切为横向')
            : null,
          h('button', {
            type: 'button',
            className: 'sw-be-btn danger',
            onClick: (e: { stopPropagation(): void }) => {
              e.stopPropagation()
              removeBlock(b)
            },
          }, '删除'),
        ),
        h('span', { className: 'sw-be-divider-line' }),
      )
    } else {
      const baseParaStyle = props.bodyStyleOverride != null
        ? { ...(bodyParaStyleOf(effFormat) ?? {}), ...props.bodyStyleOverride }
        : bodyParaStyleOf(effFormat)
      content = h('div', {
        className: 'sw-md-p',
        style: mergeBlockStyle(baseParaStyle, b.font, b.align, b.firstLineIndent, b.size, b.lineSpacing, b.color),
      }, isPolishLocked ? renderPolishLockedRich(b.text, polishTarget.selectedText, b.id) : renderBlockRich(b.text, b.id + '-p'))
    }

    const menuOpen = insertMenuIdx === idx
    const isHlTable = b.kind === 'table' && hlTableId === b.id
    const isFrozen = polishingBlockId === b.id
    const isStaticTextBlock = b.kind === 'paragraph' || b.kind === 'heading' || b.kind === 'caption'
    return h('div', {
      className: 'sw-be-item' + (b.kind === 'table' ? ' is-table' : '') + (isHlTable ? ' hl-hit' : '') + (isFrozen ? ' sw-be-frozen' : ''),
      'data-be-block-id': b.id,
      key: b.id,
      ref: bindBlockRef(b.id),
      onClick: () => {
        if (isFrozen) return
        const liveSel = typeof window !== 'undefined' ? (window.getSelection?.()?.toString() ?? '').trim() : ''
        if (liveSel !== '') return
        activateBlock(b, idx)
      },
      onContextMenu: (e: { preventDefault(): void; stopPropagation(): void; clientX: number; clientY: number }) => openBlockContextMenu(e, b, idx),
      ...(!isStaticTextBlock ? bindBlockLongPress(b, idx) : {}),
    },
      isFrozen
        ? h('div', { className: 'sw-be-polishing' },
          polishBusy ? h('span', { className: 'sw-spin' }) : null,
          polishBusy ? 'AI 润色中…' : 'AI 润色已锁定',
        )
        : null,
      !useFixedBar
        ? h('div', {
          className: 'sw-be-acts' + (menuOpen ? ' open' : ''),
          onClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
        },
          b.kind !== 'image'
            ? h('button', {
              type: 'button',
              className: 'sw-be-act',
              title: b.kind === 'table' ? '打开可视化表格编辑器' : '编辑本块',
              onClick: () => activateBlock(b, idx),
            }, '✎ 编辑')
            : null,
          h('button', {
            type: 'button',
            className: 'sw-be-act' + (menuOpen ? ' on' : ''),
            title: '在下方插入新块',
            onClick: () => setInsertMenuIdx(menuOpen ? null : idx),
          }, '＋ 插块'),
          h('button', {
            type: 'button',
            className: 'sw-be-act danger',
            title: '删除本块',
            onClick: () => removeBlock(b),
          }, '🗑 删除'),
        )
        : null,
      !useFixedBar && menuOpen
        ? h('div', {
          className: 'sw-be-insmenu',
          onClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
        },
          h('button', { type: 'button', className: 'sw-be-btn', onClick: () => insertParagraphAfter(b, idx) }, '＋ 段落'),
          h('button', { type: 'button', className: 'sw-be-btn', onClick: () => { setInsertMenuIdx(null); props.onInsertTableAfter(b) } }, '＋ 表格'),
          h('button', {
            type: 'button',
            className: 'sw-be-btn',
            disabled: props.imgBusy === true,
            onClick: () => { setInsertMenuIdx(null); triggerUpload({ mode: 'insertAfter', block: b }) },
          }, '＋ 图片'),
          h('button', { type: 'button', className: 'sw-be-btn', onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(), onClick: () => insertDirectiveAfter(b, '<!-- pagebreak -->') }, '＋ 分页符'),
          h('button', { type: 'button', className: 'sw-be-btn', onClick: () => insertDirectiveAfter(b, '<!-- orientation: landscape -->') }, '＋ 切横向'),
        )
        : null,
      content,
    )
  }

  const activeBlk = safeActiveIdx != null ? (blocks[safeActiveIdx] ?? null) : null
  const renderedBlocks = isSingleBlockMode
    ? (activeBlk != null && safeActiveIdx != null ? [renderActiveEditor(activeBlk, safeActiveIdx)] : [])
    : blocks.map((b, idx) => (idx === safeActiveIdx ? renderActiveEditor(b, idx) : renderStaticBlock(b, idx)))
  const insertAnchorBlk = activeBlk ?? (blocks.length > 0 ? blocks[blocks.length - 1] : null)
  const insertAnchorIdx = safeActiveIdx ?? (blocks.length > 0 ? blocks.length - 1 : null)

  const hasPageDirective = blocks.some((b) => b.kind === 'pagebreak' || b.kind === 'orientation')
    || standaloneImageRuleByIdx.size > 0
  const usePaperSheets = !isSingleBlockMode && !isDocked && props.paperVisual?.enabled === true && (props.paperVisual.alwaysSheet === true || hasPageDirective)
  let bodyContent: unknown = renderedBlocks
  if (usePaperSheets) {
    const initOri = props.paperVisual!.initialOrientation
    const sheets: SheetSeg<unknown>[] = splitEditableBlocksIntoSheets(blocks, {
      initialOrientation: initOri,
      matchRule: (cap, p) => matchStandalonePageRule('image', cap, p, imagePageRules),
      matchTableRule: (cap) => matchStandalonePageRule('table', cap, undefined, imagePageRules),
      mapItem: (_blk, idx) => renderedBlocks[idx],
    })
    const sheetNodes: unknown[] = []
    for (let si = 0; si < sheets.length; si += 1) {
      const seg = sheets[si]
      if (seg.divider != null) {
        const divBlk = seg.divider
        const isPb = divBlk.kind === 'pagebreak'
        const gapLabel = isPb
          ? '分页符'
          : (divBlk.orientation === 'landscape' ? '分节 · 切换横向 (A4 横)' : '分节 · 切换纵向 (A4 纵)')
        sheetNodes.push(h('div', {
          key: 'gap-' + divBlk.id,
          className: 'sw-be-pagegap' + (isPb ? '' : ' is-section'),
          ref: bindBlockRef(divBlk.id),
        },
          h('div', { className: 'sw-be-pagegap-pill' },
            h('span', { className: 'sw-be-pagegap-lbl' }, gapLabel),
            !isPb
              ? h('button', {
                type: 'button',
                className: 'sw-be-btn',
                onClick: (e: { stopPropagation(): void }) => {
                  e.stopPropagation()
                  const nextOri = divBlk.orientation === 'landscape' ? 'portrait' : 'landscape'
                  updateBlock(divBlk, '<!-- orientation: ' + nextOri + ' -->')
                },
              }, divBlk.orientation === 'landscape' ? '切为纵向' : '切为横向')
              : null,
            h('button', {
              type: 'button',
              className: 'sw-be-btn danger',
              onClick: (e: { stopPropagation(): void }) => {
                e.stopPropagation()
                removeBlock(divBlk)
              },
            }, '删除'),
          ),
        ))
      } else if (si > 0 && seg.items.length > 0) {
        const autoLabel = seg.standaloneImage === true
          ? '自动分页 · ' + (seg.ruleLabel ?? '独立分页')
          : '自动恢复 · ' + (seg.paperSize === 'A3' ? 'A3 ' : 'A4 ') + (seg.orientation === 'landscape' ? '横向' : '纵向')
        sheetNodes.push(h('div', {
          key: 'gap-auto-' + String(si),
          className: 'sw-be-pagegap is-auto-rule' + (seg.standaloneImage === true ? ' is-section' : ''),
        },
          h('div', { className: 'sw-be-pagegap-pill' },
            h('span', { className: 'sw-be-pagegap-lbl' }, autoLabel),
          ),
        ))
      }
      if (seg.items.length === 0 && sheets.length > 1) continue
      sheetNodes.push(h('div', {
        key: 'sheet-' + String(si),
        className: 'sw-be-sheet'
          + (seg.paperSize === 'A3' ? ' a3' : '')
          + (seg.orientation === 'landscape' ? ' landscape' : '')
          + (seg.standaloneImage === true ? ' standalone-img' : ''),
        style: props.paperVisual?.padStyle,
      },
        seg.standaloneImage === true && seg.ruleLabel != null
          ? h('div', { className: 'sw-be-sheet-badge' }, seg.ruleLabel)
          : null,
        seg.items,
      ))
    }
    bodyContent = h('div', {
      className: 'sw-be-sheets'
        + (initOri === 'landscape' ? ' from-landscape' : '')
        + (props.paperVisual?.standalone === true ? ' standalone' : ''),
    }, sheetNodes)
  }

  const docInsertBar = h(DocInsertToolbar, {
    btnClassName: 'sw-be-btn',
    hidePageDirectives: true,
    onInsertParagraph: () => insertParagraphAfter(insertAnchorBlk, insertAnchorIdx),
    onInsertHeading: () => insertDirectiveAfter(insertAnchorBlk, '### 新小节标题'),
    onInsertTable: () => insertDirectiveAfter(insertAnchorBlk, '| 列1 | 列2 |\n| :-- | :-- |\n| 内容 | 内容 |'),
    onUploadImage: () => triggerUpload({ mode: 'insertAfter', block: insertAnchorBlk }),
    onInsertPageBreak: () => insertDirectiveAtCaret(insertAnchorBlk, '<!-- pagebreak -->'),
    onInsertLandscape: () => insertDirectiveAtCaret(insertAnchorBlk, '<!-- orientation: landscape -->'),
    onInsertPortrait: () => insertDirectiveAtCaret(insertAnchorBlk, '<!-- orientation: portrait -->'),
  })

  const ribbonPortalEl = useRibbonPortal
    ? (activeBlk != null && safeActiveIdx != null
      ? (activeBlk.kind === 'table'
        ? null
        : createPortal(renderBlockToolbar(activeBlk, safeActiveIdx), props.toolbarPortalTarget!))
      : createPortal(h(RibbonPlaceholderBar, { extraActions: docInsertBar }), props.toolbarPortalTarget!))
    : null

  return h('div', {
    ref: rootRef,
    className: (isDocked ? 'sw-be sw-be-docked' : 'sw-be sw-md') + (useFixedBar ? ' is-quiet' : '') + (isSingleBlockMode ? ' is-single-block' : ''),
    onContextMenu: (e: { preventDefault(): void; stopPropagation(): void; clientX: number; clientY: number }) => {
      if (safeActiveIdx == null) return
      const b = blocks[safeActiveIdx]
      if (b == null) return
      openBlockContextMenu(e, b, safeActiveIdx)
    },
  },
    hiddenFileInput,
    ribbonPortalEl,
    isDocked && !useRibbonPortal
      ? h('div', { className: 'sw-be-dock' },
        docInsertBar,
        h('span', { className: 'sw-be-sep' }),
        activeBlk != null && safeActiveIdx != null
          ? renderBlockToolbar(activeBlk, safeActiveIdx)
          : h('span', { className: 'sw-be-dock-hint' }, '点击下方任意段落或标题开始编辑 · 支持 Ctrl+Z/Y 撤销重做与右键 AI 润色'),
      )
      : null,
    isDocked
      ? h('div', { className: 'sw-be-dock-body sw-md' }, renderedBlocks)
      : bodyContent,
    ctxMenu != null
      ? renderInBodyPortal((() => {
        const b = ctxMenu.block
        const isTextBlk = b.kind === 'paragraph' || b.kind === 'heading' || b.kind === 'caption'
        return h('div', {
          ref: ctxMenuRef,
          className: 'sw-be-ctx',
          role: 'menu',
          style: { left: String(ctxMenu.x) + 'px', top: String(ctxMenu.y) + 'px' },
          onMouseDown: (e: { stopPropagation(): void }) => e.stopPropagation(),
        },
          ctxMenu.selectedText !== ''
            ? h('button', {
              type: 'button',
              role: 'menuitem',
              className: 'sw-be-ctx-item',
              onClick: () => {
                const t = ctxMenu.selectedText
                setCtxMenu(null)
                if (typeof navigator !== 'undefined' && navigator.clipboard != null) {
                  void navigator.clipboard.writeText(t).then(() => props.toast?.('已复制选中文字'))
                }
              },
            }, '📋 复制选中文字')
            : null,
          ctxMenu.fromToolbarMore !== true && isTextBlk
            ? h('button', {
              type: 'button',
              role: 'menuitem',
              className: 'sw-be-ctx-item pri',
              disabled: polishTarget != null,
              onClick: () => {
                const { x, y, selectedText } = ctxMenu
                const resolved = resolvePolishTargetText(selectedText, lastSelectionRef.current, b.id, b.text)
                openBlockPolish(b, x, y, resolved.text, resolved.isPartial)
              },
            }, '✨ AI 润色…')
            : null,
          ctxMenu.fromToolbarMore !== true && isTextBlk && props.dir !== ''
            ? h('button', {
              type: 'button',
              role: 'menuitem',
              className: 'sw-be-ctx-item',
              onClick: () => {
                const { x, y, selectedText } = ctxMenu
                const quote = selectedText !== '' ? selectedText : b.text
                setCtxMenu(null)
                setCommentTarget({ x, y, selectedText: quote })
              },
            }, '💬 添加批注')
            : null,
          (ctxMenu.fromToolbarMore !== true && isTextBlk) || ctxMenu.selectedText !== ''
            ? h('div', { className: 'sw-ctxsep', role: 'separator' })
            : null,
          h('button', {
            type: 'button',
            role: 'menuitem',
            className: 'sw-be-ctx-item',
            onClick: () => {
              const { idx } = ctxMenu
              setCtxMenu(null)
              insertParagraphBefore(b, idx)
            },
          }, '↑ 在上方插入段落'),
          h('button', {
            type: 'button',
            role: 'menuitem',
            className: 'sw-be-ctx-item',
            onClick: () => {
              const { idx } = ctxMenu
              setCtxMenu(null)
              insertParagraphAfter(b, idx)
            },
          }, '↓ 在下方插入段落'),
          b.kind !== 'pagebreak' && b.kind !== 'orientation'
            ? (() => {
              const curIsLand = blockIsLandscape[ctxMenu.idx] === true
              const targetOri = curIsLand ? 'portrait' : 'landscape'
              const restoreOri = curIsLand ? 'landscape' : 'portrait'
              const targetOriDir = '<!-- orientation: ' + targetOri + ' -->'
              const restoreOriDir = '<!-- orientation: ' + restoreOri + ' -->'
              const hasLocalSel = ctxMenu.selectedText.trim() !== ''
                && isTextBlk
                && ctxMenu.selectedText.trim() !== b.text.trim()
              const curCtx = ctxMenu
              return [
                h('div', { key: 'sep-sec', className: 'sw-ctxsep', role: 'separator' }),
                hasLocalSel
                  ? h('button', {
                    key: 'sec-wrap-sel',
                    type: 'button',
                    role: 'menuitem',
                    className: 'sw-be-ctx-item',
                    onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(),
                    onClick: () => {
                      setCtxMenu(null)
                      applyCtxDirective(curCtx, '<!-- pagebreak -->', '<!-- pagebreak -->')
                    },
                  }, '✂ 将选中内容单独一页')
                  : h('button', {
                    key: 'sec-pb',
                    type: 'button',
                    role: 'menuitem',
                    className: 'sw-be-ctx-item',
                    onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(),
                    onClick: () => {
                      setCtxMenu(null)
                      applyCtxDirective(curCtx, '<!-- pagebreak -->')
                    },
                  }, '⤓ 插入分页符'),
                !hasLocalSel
                  ? h('button', {
                    key: 'sec-wrap-blk',
                    type: 'button',
                    role: 'menuitem',
                    className: 'sw-be-ctx-item',
                    onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(),
                    onClick: () => {
                      setCtxMenu(null)
                      applyCtxDirective(curCtx, '<!-- pagebreak -->', '<!-- pagebreak -->')
                    },
                  }, '✂ 将本块单独一页')
                  : null,
                h('button', {
                  key: 'sec-ori',
                  type: 'button',
                  role: 'menuitem',
                  className: 'sw-be-ctx-item',
                  onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(),
                  onClick: () => {
                    setCtxMenu(null)
                    applyCtxDirective(curCtx, targetOriDir, restoreOriDir)
                  },
                }, hasLocalSel
                  ? (curIsLand ? '⇄ 选中内容单独纵向页' : '⇄ 选中内容单独横向页')
                  : (curIsLand ? '⇄ 本块单独纵向页' : '⇄ 本块单独横向页')),
              ]
            })()
            : null,
          h('div', { className: 'sw-ctxsep', role: 'separator' }),
          h('button', {
            type: 'button',
            role: 'menuitem',
            className: 'sw-be-ctx-item danger',
            onClick: () => {
              setCtxMenu(null)
              removeBlock(b)
            },
          }, '🗑 删除本块'),
        )
      })())
      : null,
    selBar != null && polishTarget == null && ctxMenu == null && commentTarget == null
      ? (() => {
        const selBlk = blocks.find((x) => x.id === selBar.blockId) ?? blocks[selBar.idx]
        if (selBlk == null || (selBlk.kind !== 'paragraph' && selBlk.kind !== 'heading' && selBlk.kind !== 'caption')) return null
        const cleanSel = selBar.text.trim()
        if (cleanSel === '') return null
        return renderInBodyPortal(h('div', {
          className: 'sw-sel-fab',
          role: 'toolbar',
          'aria-label': '选区快捷操作',
          style: kbBottomOffset > 0 ? { bottom: String(kbBottomOffset + 10) + 'px' } : undefined,
          onClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
          onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(),
        },
          h('button', {
            type: 'button',
            className: 'sw-btn pri',
            onMouseDown: (e: { preventDefault(): void }) => {
              e.preventDefault()
              snapshotSelectionForBlock(selBlk.id)
            },
            onTouchStart: () => {
              snapshotSelectionForBlock(selBlk.id)
            },
            onPointerDown: (e: { preventDefault(): void }) => {
              snapshotSelectionForBlock(selBlk.id)
              e.preventDefault()
            },
            onClick: (e: { stopPropagation(): void; currentTarget?: EventTarget | null }) => {
              e.stopPropagation()
              const live = typeof window !== 'undefined' ? (window.getSelection?.()?.toString() ?? '').trim() : ''
              const resolved = resolvePolishTargetText(
                live !== '' ? live : cleanSel,
                lastSelectionRef.current,
                selBlk.id,
                selBlk.text,
              )
              const r = (e.currentTarget as HTMLElement | null)?.getBoundingClientRect?.()
              openBlockPolish(selBlk, r != null ? r.left : 120, r != null ? Math.max(48, r.top - 280) : 120, resolved.text, resolved.isPartial)
            },
          }, '✨ AI 润色'),
          props.dir !== ''
            ? h('button', {
              type: 'button',
              className: 'sw-btn',
              onMouseDown: (e: { preventDefault(): void }) => {
                e.preventDefault()
                snapshotSelectionForBlock(selBlk.id)
              },
              onTouchStart: () => {
                snapshotSelectionForBlock(selBlk.id)
              },
              onPointerDown: (e: { preventDefault(): void }) => {
                snapshotSelectionForBlock(selBlk.id)
                e.preventDefault()
              },
              onClick: (e: { stopPropagation(): void; currentTarget?: EventTarget | null }) => {
                e.stopPropagation()
                const live = typeof window !== 'undefined' ? (window.getSelection?.()?.toString() ?? '').trim() : ''
                const resolved = resolvePolishTargetText(
                  live !== '' ? live : cleanSel,
                  lastSelectionRef.current,
                  selBlk.id,
                  selBlk.text,
                )
                const r = (e.currentTarget as HTMLElement | null)?.getBoundingClientRect?.()
                const pos = clampCtxMenuPos(r != null ? r.left : 120, r != null ? Math.max(48, r.top - 260) : 120, 420, 260)
                clearSelectionTracking()
                setCommentTarget({ x: pos.left, y: pos.top, selectedText: resolved.text })
              },
            }, '💬 批注')
            : null,
          h('button', {
            type: 'button',
            className: 'sw-btn sw-sel-fab-x',
            'aria-label': '关闭选区快捷条',
            title: '关闭',
            onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(),
            onClick: (e: { stopPropagation(): void }) => {
              e.stopPropagation()
              clearSelectionTracking()
            },
          }, '×'),
        ))
      })()
      : null,
    commentTarget != null && props.dir !== ''
      ? renderInBodyPortal(h(CommentPopover, {
        x: commentTarget.x,
        y: commentTarget.y,
        dialog: props.dir,
        selectedText: commentTarget.selectedText,
        nodeId: props.nodeId,
        sectionTitle: props.sectionTitle,
        toast: props.toast,
        onClose: () => setCommentTarget(null),
      }))
      : null,
    polishTarget != null
      ? renderInBodyPortal(h(PolishPopover, {
        x: polishTarget.x,
        y: polishTarget.y,
        selectedText: polishTarget.selectedText,
        scopeLabel: polishTarget.isPartial === true ? '局部选中' : '整段',
        dialog: props.dir,
        toast: props.toast,
        onBusyChange: setPolishBusy,
        onClose: () => { setPolishTarget(null); setPolishBusy(false); clearSelectionTracking() },
        onApply: (polished) => {
          const { block, selectedText } = polishTarget
          let nextBody = polished
          if (selectedText !== '' && selectedText !== block.text) {
            const hit = findNormalizedMatchRange(block.text, selectedText)
            if (hit != null) nextBody = block.text.slice(0, hit[0]) + polished + block.text.slice(hit[1])
          }
          if (block.kind === 'heading') {
            updateBlock(block, '#'.repeat(block.level) + ' ' + formatBlockWithStyle(nextBody.replace(/\r?\n/g, ' '), {
              font: block.font,
              size: block.size,
              align: block.align,
              lineSpacing: block.lineSpacing,
              color: block.color,
            }))
          } else if (block.kind === 'caption') {
            updateBlock(block, '〖' + block.tag + '〗' + nextBody.replace(/\r?\n/g, ' ') + '〖/' + block.tag + '〗')
          } else {
            updateBlock(block, formatBlockWithStyle(nextBody, {
              font: block.font,
              size: block.size,
              align: block.align,
              firstLineIndent: block.firstLineIndent,
              lineSpacing: block.lineSpacing,
              color: block.color,
            }))
          }
          setPolishTarget(null)
          setPolishBusy(false)
          clearSelectionTracking()
          props.toast?.('✨ AI 润色已应用（Ctrl+Z 可撤销）')
        },
      }))
      : null,
  )
}
