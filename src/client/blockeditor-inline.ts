/**
 * 正文块级编辑器行内富文本编辑组件（RichInlineEditable）、合并表格预览与段落样式计算辅助（从 blockeditor.ts 拆出）。
 */
import { createElement as h, useEffect, useRef } from 'react'
import type { AiBlockChapterOption } from './ai-block-popover.js'
import type { DocFormatRecord } from '../formatlib.js'
import type { HighlightSpec } from './mdview.js'
import { colWidthsCmToPcts, computeAutoTableColWidthsCm, tableCellPaddingCss, wordAutoLineHeightCss } from '../doc-metrics.js'
import { cellBorderStylesOf, cssFontFamily, findHeadingStyleSpec, parseInlineRichRuns, renderInlineRich, renderInlineRichHighlighted, tableBorderStylesOf } from './doc-render.js'
import { isImeComposing, isModKey, isNativeHistoryInputType, isUndoRedoShortcut, shortcutKeyOf } from './editor-shortcuts.js'
import { computeTableWidthPct, type MdTable } from './mdtable.js'
import { contrastTextColorForBg, parseTableMerges, type TableCellSpec } from '../tablemerge.js'
import { domToInlineMd, type BlockTextAlign, type EditableBlock, type EditableImageBlock, type EditableTableBlock, type InlineDomNode } from './blockparse.js'

export type BlockImageUploadTarget =
  | { mode: 'replace'; block: EditableImageBlock }
  | { mode: 'insertAfter'; block: EditableBlock | null }

export interface FocusTableHint {
  cellText: string
  rowTexts: string[]
  colIdx: number
  headerTexts: string[]
}

export interface ImagePreviewContext {
  paperSize: 'A4' | 'A3'
  orientation: 'portrait' | 'landscape'
  standaloneImage?: boolean
  maxHeightPx?: number
  widthPct?: number
  align?: 'left' | 'center' | 'right'
  maxWidthCm?: number
  embedInFigure?: boolean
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
  /** 可选：单块模式下结构变更（插段、复制、删块、分节、回车拆段、退格合并、Esc 退出、上下跨块）通知外层同步聚焦块下标与精确光标偏移（null 表示退出聚焦） */
  onActiveBlockIndexChange?: (nextIdx: number | null, caretOffset?: number | null) => void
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
  onEditTable: (table: MdTable, range: { start: number; end: number }, blockIdx?: number) => void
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
  /** 可选：来自合稿预览当前页的真实图片布局上下文（保证选中态与未选中态尺寸/限高/对齐 0px 跳变） */
  imagePreviewContext?: ImagePreviewContext
  /** 可选：顶部停靠工具栏模式（用于版本对比等窄双栏场景，固定吸顶在编辑区顶部，不浮在正文上遮挡小标题） */
  dockedToolbar?: boolean
  /** 可选：外部单行固定顶部功能区挂载槽（传入非空 HTMLElement 时，工具条通过 createPortal 挂至顶栏并启用安静纸面） */
  toolbarPortalTarget?: HTMLElement | null
  /** 可选：当前节所属章号（用于图注/表注实时算号，如 '4.2' -> 图 4-1 / 表 4-1，仅作视觉前缀，不污染源 Markdown） */
  chapterNum?: number | string
  /** 可选：当前节点所在顶层章内在它之前的图数量偏移（默认 0，使图 X-Y 与全局预览一致） */
  figureOffset?: number
  /** 可选：当前节点所在顶层章内在它之前的表数量偏移（默认 0，使表 X-Y 与全局预览一致） */
  tableOffset?: number
  /** 可选：图表编号模式（'seq' 全文顺序编号；其余按章编号，与合稿预览一致） */
  captionNumbering?: 'seq' | 'chapter' | 'field'
  /** 可选：当前节点 ID 与节标题（用于右键「添加批注」写入意见修订中心） */
  nodeId?: string
  sectionTitle?: string
  /** 可选：供外层「全部保存」在保存前同步刷新当前聚焦块未失焦内容的句柄 */
  flushRef?: { current: (() => void) | null }
  /** 可选：大文档连续输入防抖延迟毫秒数（<= 0 或未传且小文档保持同步提交；大文档默认 160ms） */
  deferInputMs?: number
  /** 可选：外部强制失活序号（变化时收起当前激活块与悬浮工具栏，如外部进入标题原地改名） */
  deactivateSeq?: number
  /** 可选：轻量提示回调（用于右键 AI 润色反馈） */
  toast?: (s: string) => void
  /** 可选：隐藏【待确认】提示块（全局合稿预览传入 true：不渲染、不可键盘跳转、不进入编辑态；单节详情页默认 false） */
  hidePendingTips?: boolean
  /** 可选：项目内参考素材候选列表（供正文内嵌 AI 生成块 `AiBlockConfigPopover` 选择参考章节；缺省或空时自动隐藏参考素材区） */
  chapters?: AiBlockChapterOption[]
  /** 可选：显式注入虚拟滚动视口高度（px，供无头单测验证窗口化 DOM 裁剪） */
  virtualViewportHeight?: number
  /** 可选：显式注入虚拟滚动偏移（px，配合 virtualViewportHeight 供单测模拟滚动） */
  virtualScrollTop?: number
  /** 可选：编辑态纸面实时分页与横/纵向视觉渲染（合稿预览就地直编 / 独立正文编辑弹窗传入） */
  paperVisual?: {
    enabled: boolean
    initialPaperSize?: 'A4' | 'A3'
    initialOrientation: 'portrait' | 'landscape'
    /** 为 true 时即使正文无分页/方向指令也渲染标准 A4 纸面（默认 false，合稿预览内嵌仅含指令时拆纸） */
    alwaysSheet?: boolean
    /** 独立弹窗纸面模式（附加 .standalone 类名，按标准 A4 纵向 794px / 横向 1123px 展示） */
    standalone?: boolean
    padStyle?: Record<string, string | number>
    /** 可选：挂载于首张 .sw-be-sheet 顶部的节标题头节点（与合稿全文预览版心结构对齐） */
    firstSheetHeader?: unknown
  }
}

export function findNormalizedMatchRange(raw: string, query: string): [number, number] | null {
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

export function autoResizeTextarea(el: HTMLTextAreaElement | null): void {
  if (el == null) return
  el.style.height = 'auto'
  el.style.height = String(Math.max(28, el.scrollHeight)) + 'px'
}

export function escapeHtmlText(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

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
  if (normalized.endsWith('\n')) html += '<br data-sw-sentinel="1">'
  return html
}

export function placeCaretAtEnd(el: HTMLElement): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return
  const sel = window.getSelection()
  if (sel == null) return
  const range = document.createRange()
  range.selectNodeContents(el)
  range.collapse(false)
  sel.removeAllRanges()
  sel.addRange(range)
}

export function placeCaretAtTextOffset(el: HTMLElement, offset: number): void {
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

export function selectQueryInElement(el: HTMLElement, query: string): boolean {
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

export function shouldCommitRichBlockMd(
  currentDomMd: string,
  baselineDomMd: string,
  lastCommittedMd: string,
): boolean {
  if (currentDomMd === baselineDomMd) return false
  if (currentDomMd === lastCommittedMd) return false
  return true
}

export function RichInlineEditable(props: {
  blockKey: string
  initialMd: string
  singleLine?: boolean
  disallowDoubleNewline?: boolean
  deferInputMs?: number
  className?: string
  style?: Record<string, string | number>
  placeholder?: string
  editorRef: (el: HTMLDivElement | null) => void
  onBaselineSync?: (baselineDomMd: string, blockKey: string) => void
  onBeforeBlur?: () => void
  registerFlushPending?: (fn: (() => void) | null) => void
  registerCancelPending?: (fn: (() => void) | null) => void
  onChangeMd: (nextMd: string) => void
  onSplitAtCaret?: (beforeMd: string, afterMd: string) => void
  onPasteMultiline?: (beforeMd: string, pastedText: string, afterMd: string) => void
  onKeyDown: (e: {
    key: string
    code?: string
    keyCode?: number
    isComposing?: boolean
    nativeEvent?: { isComposing?: boolean; keyCode?: number }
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
  const lastMountedElRef = useRef<HTMLDivElement | null>(null)
  const baselineDomMdRef = useRef<string>('\u0000__init__')
  const lastMdRef = useRef<string>('\u0000__init__')
  const lastKeyRef = useRef<string>('')
  const isComposingRef = useRef<boolean>(false)
  const deferTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const deferInputMsRef = useRef<number>(0)
  deferInputMsRef.current = props.deferInputMs != null && props.deferInputMs > 0 ? props.deferInputMs : 0
  const blockKeyRef = useRef<string>(props.blockKey)
  blockKeyRef.current = props.blockKey
  const singleLineRef = useRef<boolean>(props.singleLine === true)
  singleLineRef.current = props.singleLine === true
  const disallowDoubleNewlineRef = useRef<boolean>(props.disallowDoubleNewline === true)
  disallowDoubleNewlineRef.current = props.disallowDoubleNewline === true
  const onChangeMdRef = useRef(props.onChangeMd)
  onChangeMdRef.current = props.onChangeMd
  const onBaselineSyncRef = useRef(props.onBaselineSync)
  onBaselineSyncRef.current = props.onBaselineSync
  const onBeforeBlurRef = useRef(props.onBeforeBlur)
  onBeforeBlurRef.current = props.onBeforeBlur
  const registerFlushPendingRef = useRef(props.registerFlushPending)
  registerFlushPendingRef.current = props.registerFlushPending
  const registerCancelPendingRef = useRef(props.registerCancelPending)
  registerCancelPendingRef.current = props.registerCancelPending

  const cancelDeferTimer = (): void => {
    if (deferTimerRef.current != null) {
      clearTimeout(deferTimerRef.current)
      deferTimerRef.current = null
    }
  }

  const readMd = (el: HTMLDivElement): string => {
    const raw = domToInlineMd(el)
    if (singleLineRef.current) return raw.replace(/\r?\n/g, ' ')
    // 防御性守卫：普通段落块未拆块时绝不允许写出未受控的 `\n\n` 导致隐式分裂重影
    if (disallowDoubleNewlineRef.current) return raw.replace(/\n(?:[ \t]*\n)+/g, '\n')
    return raw
  }

  const extractCaretSplit = (el: HTMLDivElement): { beforeMd: string; afterMd: string } => {
    if (typeof window !== 'undefined' && typeof document !== 'undefined') {
      const sel = window.getSelection?.()
      if (sel != null && sel.rangeCount > 0) {
        const selRange = sel.getRangeAt(0)
        if (el.contains(selRange.startContainer) && el.contains(selRange.endContainer)) {
          const beforeRange = document.createRange()
          beforeRange.setStart(el, 0)
          beforeRange.setEnd(selRange.startContainer, selRange.startOffset)
          const beforeBox = document.createElement('div')
          beforeBox.appendChild(beforeRange.cloneContents())

          const afterRange = document.createRange()
          afterRange.setStart(selRange.endContainer, selRange.endOffset)
          afterRange.setEnd(el, el.childNodes.length)
          const afterBox = document.createElement('div')
          afterBox.appendChild(afterRange.cloneContents())

          const beforeRaw = domToInlineMd(beforeBox as unknown as InlineDomNode)
          const afterRaw = domToInlineMd(afterBox as unknown as InlineDomNode)
          return {
            beforeMd: disallowDoubleNewlineRef.current ? beforeRaw.replace(/\n(?:[ \t]*\n)+/g, '\n') : beforeRaw,
            afterMd: disallowDoubleNewlineRef.current ? afterRaw.replace(/\n(?:[ \t]*\n)+/g, '\n') : afterRaw,
          }
        }
      }
    }
    return { beforeMd: readMd(el), afterMd: '' }
  }

  const emitFromEl = (el: HTMLDivElement | null): void => {
    cancelDeferTimer()
    if (el == null) return
    const next = readMd(el)
    if (!shouldCommitRichBlockMd(next, baselineDomMdRef.current, lastMdRef.current)) return
    baselineDomMdRef.current = next
    lastMdRef.current = next
    onBaselineSyncRef.current?.(next, blockKeyRef.current)
    onChangeMdRef.current(next)
  }

  const emit = (): void => {
    emitFromEl(elRef.current)
  }

  const scheduleEmit = (): void => {
    const ms = deferInputMsRef.current
    if (ms <= 0) {
      emit()
      return
    }
    cancelDeferTimer()
    deferTimerRef.current = setTimeout(() => {
      deferTimerRef.current = null
      emit()
    }, ms)
  }

  // 每轮 render 后检查 DOM 与数据源同步状态：
  // 即使外部撤销/规范化/拆块后 props.initialMd 碰巧与上一轮 render 相同，
  // 只要 lastMdRef.current !== props.initialMd 也立即重刷 DOM，根治编辑框残留与重复克隆。
  useEffect(() => {
    const el = elRef.current
    if (el == null) return
    if (lastKeyRef.current !== props.blockKey || lastMdRef.current !== props.initialMd) {
      const sameKeyMatchesDom = lastKeyRef.current === props.blockKey && readMd(el) === props.initialMd
      if (!sameKeyMatchesDom) {
        el.innerHTML = inlineMdToHtml(props.initialMd)
      }
      const domBaseline = readMd(el)
      baselineDomMdRef.current = domBaseline
      lastKeyRef.current = props.blockKey
      lastMdRef.current = props.initialMd
      props.onBaselineSync?.(domBaseline, props.blockKey)
    }
  })

  // 向外层编辑器注册同步刷回与取消防抖句柄；卸载前若存在未到期防抖提交则立即同步刷回，绝不丢字
  useEffect(() => {
    registerFlushPendingRef.current?.(() => emit())
    registerCancelPendingRef.current?.(cancelDeferTimer)
    return () => {
      if (deferTimerRef.current != null) {
        clearTimeout(deferTimerRef.current)
        deferTimerRef.current = null
        emitFromEl(elRef.current ?? lastMountedElRef.current)
      }
      registerFlushPendingRef.current?.(null)
      registerCancelPendingRef.current?.(null)
    }
  }, [])

  // 底层拦截浏览器原生 historyUndo / historyRedo（含右键菜单「撤销/重做」），杜绝受控 DOM 与原生 UndoManager 失步重复
  useEffect(() => {
    const el = elRef.current
    if (el == null) return
    const onBeforeInput = (ev: Event): void => {
      if (isNativeHistoryInputType((ev as InputEvent).inputType)) {
        ev.preventDefault()
      }
    }
    el.addEventListener('beforeinput', onBeforeInput)
    return () => { el.removeEventListener('beforeinput', onBeforeInput) }
  }, [])

  const insertSoftLineBreakAtCaret = (el: HTMLDivElement): void => {
    if (typeof window === 'undefined' || typeof document === 'undefined') return
    if (disallowDoubleNewlineRef.current) {
      const { beforeMd, afterMd } = extractCaretSplit(el)
      if (beforeMd.endsWith('\n') || afterMd.startsWith('\n')) return
    }
    const sel = window.getSelection?.()
    if (sel == null || sel.rangeCount === 0) return
    const range = sel.getRangeAt(0)
    if (!el.contains(range.startContainer) || !el.contains(range.endContainer)) return
    range.deleteContents()
    const br = document.createElement('br')
    range.insertNode(br)
    // 若软换行后没有后续可见文本，补 1 个带标记的哨兵 <br> 以便光标立即落到新行且 domToInlineMd 不重复计行
    const afterCheck = document.createRange()
    afterCheck.setStartAfter(br)
    afterCheck.setEnd(el, el.childNodes.length)
    const afterBox = document.createElement('div')
    afterBox.appendChild(afterCheck.cloneContents())
    const hasFollowingContent = domToInlineMd(afterBox as unknown as InlineDomNode) !== ''
    const existingSentinel = el.querySelector('br[data-sw-sentinel="1"]')
    if (!hasFollowingContent && existingSentinel == null) {
      const sentinel = document.createElement('br')
      sentinel.setAttribute('data-sw-sentinel', '1')
      br.parentNode?.insertBefore(sentinel, br.nextSibling)
    }
    const nextRange = document.createRange()
    nextRange.setStartAfter(br)
    nextRange.collapse(true)
    sel.removeAllRanges()
    sel.addRange(nextRange)
    emit()
    props.onSelectionSync?.()
  }

  return h('div', {
    ref: (el: HTMLDivElement | null) => {
      if (el != null) lastMountedElRef.current = el
      elRef.current = el
      props.editorRef(el)
    },
    className: props.className,
    style: props.style,
    contentEditable: true,
    suppressContentEditableWarning: true,
    'data-placeholder': props.placeholder ?? '',
    onCompositionStart: () => {
      isComposingRef.current = true
    },
    onCompositionEnd: () => {
      isComposingRef.current = false
      emit()
      props.onSelectionSync?.()
    },
    onInput: () => {
      scheduleEmit()
      props.onSelectionSync?.()
    },
    onBlur: () => {
      isComposingRef.current = false
      onBeforeBlurRef.current?.()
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
      const el = elRef.current
      if (props.singleLine !== true && props.onPasteMultiline != null && el != null && /\r?\n/.test(clean)) {
        const { beforeMd, afterMd } = extractCaretSplit(el)
        const hasBlankOrSpaceLine = /\r?\n[ \t]*\r?\n/.test(clean)
          || /(?:^|\r?\n)[ \t]+(?:\r?\n|$)/.test(clean)
          || /^\r?\n/.test(clean)
          || /\r?\n$/.test(clean)
          || beforeMd.endsWith('\n')
          || afterMd.startsWith('\n')
        if (hasBlankOrSpaceLine) {
          emit()
          props.onPasteMultiline(beforeMd, clean, afterMd)
          return
        }
      }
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
      keyCode?: number
      isComposing?: boolean
      nativeEvent?: { isComposing?: boolean; keyCode?: number }
      ctrlKey: boolean
      metaKey: boolean
      altKey: boolean
      shiftKey: boolean
      defaultPrevented?: boolean
      preventDefault(): void
      stopPropagation(): void
    }) => {
      if (isImeComposing(e, isComposingRef.current)) return
      if (e.defaultPrevented === true) return
      const k = shortcutKeyOf(e)
      if (isUndoRedoShortcut(e) != null) {
        e.preventDefault()
        return
      }
      if (k === 'enter') {
        if (props.singleLine === true) {
          e.preventDefault()
          return
        }
        if (!e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey && props.onSplitAtCaret != null) {
          e.preventDefault()
          e.stopPropagation()
          const el = elRef.current
          if (el != null) {
            const { beforeMd, afterMd } = extractCaretSplit(el)
            emit()
            props.onSplitAtCaret(beforeMd, afterMd)
          }
          return
        }
        if (e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
          e.preventDefault()
          e.stopPropagation()
          const el = elRef.current
          if (el != null) insertSoftLineBreakAtCaret(el)
          return
        }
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
          emit()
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
          if (k === 'l') { e.preventDefault(); e.stopPropagation(); emit(); props.onSetAlign('left'); return }
          if (k === 'e') { e.preventDefault(); e.stopPropagation(); emit(); props.onSetAlign('center'); return }
          if (k === 'r') { e.preventDefault(); e.stopPropagation(); emit(); props.onSetAlign('right'); return }
          if (k === 'j') { e.preventDefault(); e.stopPropagation(); emit(); props.onSetAlign('justify'); return }
        }
        if (!e.shiftKey && props.onStepFontSize != null) {
          if (k === ']') { e.preventDefault(); e.stopPropagation(); emit(); props.onStepFontSize(1); return }
          if (k === '[') { e.preventDefault(); e.stopPropagation(); emit(); props.onStepFontSize(-1); return }
        }
      }
      props.onKeyDown(e)
    },
  })
}

interface TableLayoutCacheEntry {
  cells: TableCellSpec[][]
  colPcts: string[] | null
}

const TABLE_LAYOUT_CACHE_MAX = 256
const tableLayoutCache = new Map<string, TableLayoutCacheEntry>()

function getCachedTableLayout(
  b: EditableTableBlock,
  refWidthCm: number,
  effSizePt: number,
  effStyle: string,
  colWidths: number[] | null,
  colSum: number,
): TableLayoutCacheEntry {
  const key = b.raw + '|' + String(refWidthCm) + '|' + String(effSizePt) + '|' + effStyle + '|' + (b.colWidths?.join(',') ?? '')
  const hit = tableLayoutCache.get(key)
  if (hit != null) {
    tableLayoutCache.delete(key)
    tableLayoutCache.set(key, hit)
    return hit
  }
  const merged = parseTableMerges(b.rawRows)
  const cells: TableCellSpec[][] = merged.cells
  const colPcts = colWidths != null && colSum > 0
    ? colWidths.map((w) => ((Math.max(0.5, w) / colSum) * 100).toFixed(2) + '%')
    : (b.headers.length > 1
      ? colWidthsCmToPcts(computeAutoTableColWidthsCm(b.rawRows, refWidthCm, {
        cells,
        colCount: b.headers.length,
        fontSizePt: effSizePt,
        compact: effStyle === 'borderless',
      }))
      : null)
  const entry: TableLayoutCacheEntry = { cells, colPcts }
  if (tableLayoutCache.size >= TABLE_LAYOUT_CACHE_MAX) {
    const oldest = tableLayoutCache.keys().next().value
    if (oldest !== undefined) tableLayoutCache.delete(oldest)
  }
  tableLayoutCache.set(key, entry)
  return entry
}

export function renderMergedTable(
  b: EditableTableBlock,
  keyPrefix: string,
  fmt?: DocFormatRecord | null,
  onCellClick?: (r: number, c: number) => void,
  landscape = false,
  hl?: HighlightSpec | null,
  hlCounter?: { n: number },
): unknown {
  const effStyle = b.tableStyle ?? fmt?.table.style ?? 'grid'
  const bdr = tableBorderStylesOf(effStyle)
  const headerBg = fmt?.table.headerBg
  const headerBold = fmt?.table.headerBold ?? true
  const tblFont = fmt != null ? cssFontFamily(fmt.table.font, fmt.table.westFont ?? fmt.body.westFont) : undefined
  const effSizePt = b.fontSize ?? fmt?.table.size ?? 10.5
  const tblSize = String(effSizePt) + 'pt'
  const tblLine = fmt != null
    ? wordAutoLineHeightCss(fmt.table.lineSpacing ?? 1.15, {
      font: fmt.table.font,
      linePt: fmt.table.linePt,
      lineRule: fmt.table.lineRule,
    })
    : undefined
  const cellPad = tableCellPaddingCss(effStyle === 'borderless')
  const mLeftCm = fmt?.page?.margins?.left ?? 3.17
  const mRightCm = fmt?.page?.margins?.right ?? 3.17
  const refWidthCm = Math.max(4, Number(((landscape ? 29.7 : 21.0) - mLeftCm - mRightCm).toFixed(2)))
  const colWidths = b.colWidths != null && b.colWidths.length >= b.headers.length ? b.colWidths.slice(0, b.headers.length) : null
  const colSum = colWidths != null ? colWidths.reduce((a, c) => a + Math.max(0.5, c), 0) : 0
  const { cells, colPcts } = getCachedTableLayout(b, refWidthCm, effSizePt, effStyle, colWidths, colSum)
  const rowSpanOf = (r: number, c: number): number => {
    if (cells[r]?.[c]?.vmerge !== 'restart') return 1
    let n = 1
    while (cells[r + n]?.[c]?.vmerge === 'continue') n += 1
    return n
  }
  const wPct = computeTableWidthPct(colWidths, refWidthCm)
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
            padding: cellPad,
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

export function bodyParaStyleOf(fmt: DocFormatRecord | null): Record<string, string | number> | undefined {
  if (fmt == null) return undefined
  const b = fmt.body
  const indent = b.firstLineIndent != null && Number.isFinite(b.firstLineIndent) ? Math.max(0, b.firstLineIndent) : 0
  const linePt = b.linePt ?? (b.lineSpacingRule === 'exact' ? b.lineSpacing : undefined)
  const lineRule = b.lineRule ?? b.lineSpacingRule
  return {
    fontFamily: cssFontFamily(b.font, b.westFont),
    fontSize: String(b.size) + 'pt',
    lineHeight: wordAutoLineHeightCss(b.lineSpacing ?? 1.5, { font: b.font, linePt, lineRule }),
    marginTop: String(b.spaceBefore ?? 0) + 'pt',
    marginBottom: String(b.spaceAfter ?? 0) + 'pt',
    textIndent: indent > 0 ? String(indent) + 'em' : '0',
    ...(b.align != null ? { textAlign: b.align === 'both' ? 'justify' : b.align } : {}),
  }
}

export function headingStyleOf(fmt: DocFormatRecord | null, level: number): Record<string, string | number> | undefined {
  if (fmt == null) return undefined
  const lv = Math.max(1, Math.min(9, Math.floor(level) || 1))
  const hs = findHeadingStyleSpec(fmt.headings, lv)
  if (hs == null) return undefined
  return {
    fontFamily: cssFontFamily(hs.font, hs.westFont ?? fmt.body.westFont),
    fontSize: String(hs.size) + 'pt',
    fontWeight: hs.bold === false ? 400 : 700,
    lineHeight: wordAutoLineHeightCss(hs.lineSpacing ?? 1.35, {
      font: hs.font,
      linePt: hs.linePt,
      lineRule: hs.lineRule,
    }),
    marginTop: String(hs.spaceBefore ?? 10) + 'pt',
    marginBottom: String(hs.spaceAfter ?? 6) + 'pt',
    ...(hs.align != null ? { textAlign: hs.align === 'both' ? 'justify' : hs.align } : {}),
  }
}

export function captionStyleOf(fmt: DocFormatRecord | null, tag: '图' | '表'): Record<string, string | number> | undefined {
  if (fmt == null) return undefined
  const c = tag === '图' ? fmt.figureCaption : fmt.tableCaption
  return {
    fontFamily: cssFontFamily(c.font, fmt.body.westFont),
    fontSize: String(c.size) + 'pt',
    fontWeight: c.bold ? 700 : 400,
    lineHeight: wordAutoLineHeightCss(c.lineSpacing ?? 1.25, c.font),
    ...(c.align != null ? { textAlign: c.align === 'both' ? 'justify' : c.align } : {}),
  }
}
