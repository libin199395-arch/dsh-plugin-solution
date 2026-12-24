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
import { matchStandalonePageRule, type DocFormatImagePageRule } from '../imagepagerule.js'
import type { DocFormatRecord } from '../formatlib.js'
import { FORMAT_CHANGED_EVENT, headingPrefixOf, loadEffectiveFormat } from './doc-render.js'
import { DocInsertToolbar, RibbonPlaceholderBar, useFloatingBarClamp } from './unified-toolbar.js'
import { a4PaperClassName } from './unified-doc-shell.js'
import { requestEditorAiBlockGenerate } from './ai-block-popover.js'
import { LONG_PRESS_DELAY_MS, clampCtxMenuPos, isLongPressMoveExceeded, resolvePolishTargetText, type CachedTextSelection } from './ctxmenu-pos.js'
import { detectExplicitSelectionColorHex, isImeComposing, isModKey, shortcutKeyOf, stepFontSizePt, stripInlineMarkdownFormatting } from './editor-shortcuts.js'
import { shouldCaptureEditorShortcut } from './table-selection-utils.js'
import {
  applyInlineStyleToMd,
  applyTextBlockFormatToBlock,
  buildCaptionSnippet,
  computeBlockCaptionPrefixes,
  consumeSharedFormatPainter,
  extractInlineStyleFromMd,
  getFormatPainterState,
  resolveFigureCaptionAction,
  resolveTableCaptionAction,
  sampleTextBlockFormat,
  useFormatPainter,
  type FormatPainterSample,
  type TextInlineStyleSample,
} from './editor-format-painter.js'
import { deleteSelectionRangeFromMarkdown, resolveBlockEditorSelection, type BlockEditorSelBarState, type BlockSelectionSpec } from './block-selection-delete.js'
import { buildDirectiveInsertionForBlock, deleteBlockSlice, domToInlineMd, findAdjacentNavigableBlockIndex, formatBlockWithStyle, formatStandaloneImageRuleLabel, formatStandalonePageRuleLabel, hasAutoPageRuleBlocks, hasAutoPageRuleImageBlocks, insertBlockAfter, mergeParagraphWithPrev, parseBlockStyleDirective, parseEditableBlocks, removeDirectiveBlockSmart, replaceBlockSlice, resolveCaptionLinkedBlockRange, resolveImageBlockCaption, resolveTableBlockCaption, serializeBodyAiBlock, serializeParagraphBlock, splitEditableBlocksIntoSheets, splitParagraphAtCaret, splitParagraphWithDirectives, splitPastedParagraphs, toggleZhuBold, wrapBlockRangeWithDirectives, wrapBlockWithDirectives, type BlockStyleMeta, type BlockTextAlign, type EditableAiBlock, type EditableBlock, type EditableCaptionBlock, type EditableCodeBlock, type EditableHeadingBlock, type EditableImageBlock, type EditableOrientationBlock, type EditablePageBreakBlock, type EditableParagraphBlock, type EditablePendingTipBlock, type EditableTableBlock, type ImagePageRuleMatcher, type TablePageRuleMatcher, type InlineDomNode, type SheetSeg, type SplitOriginRecord } from './blockparse.js'
import { autoResizeTextarea, type BlockImageUploadTarget, escapeHtmlText, findNormalizedMatchRange, placeCaretAtEnd, placeCaretAtTextOffset, type RenderedBlockEditorProps, selectQueryInElement } from './blockeditor-inline.js'
import { renderNonEmptyBlockEditorView } from './blockeditor-render.js'
import type { UnifiedTableGridHandle } from './table-editor.js'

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
  serializeParagraphBlock,
  splitEditableBlocksIntoSheets,
  splitParagraphAtCaret,
  splitPastedParagraphs,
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
export type {
  BlockImageUploadTarget,
  FocusTableHint,
  ImagePreviewContext,
  RenderedBlockEditorProps,
} from './blockeditor-inline.js'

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
  const [barFlipBelow, setBarFlipBelow] = useState(false)
  const [hlTableId] = useState<string>('')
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
    block: EditableParagraphBlock | EditableHeadingBlock | EditableCaptionBlock | EditableAiBlock
    selectedText: string
    isPartial?: boolean
  } | null>(null)
  const polishTargetRef = useRef(polishTarget)
  polishTargetRef.current = polishTarget
  const [aiConfigOpenId, setAiConfigOpenId] = useState<string | null>(null)
  const [aiGeneratingId, setAiGeneratingId] = useState<string | null>(null)
  const activeAiAnchorRef = useRef<HTMLDivElement | null>(null)
  const [polishBusy, setPolishBusy] = useState(false)
  const polishingBlockId = polishTarget != null ? polishTarget.block.id : ''
  const rootRef = useRef<HTMLDivElement | null>(null)
  const blocksRef = useRef(blocks)
  blocksRef.current = blocks
  const lastSelectionRef = useRef<CachedTextSelection | null>(null)
  const selHideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [selBar, setSelBar] = useState<BlockEditorSelBarState | null>(null)
  const selBarRef = useRef<BlockEditorSelBarState | null>(null)
  selBarRef.current = selBar
  const valueRef = useRef(props.value)
  valueRef.current = props.value
  const onChangeRef = useRef(props.onChange)
  onChangeRef.current = props.onChange
  const ctxMenuOpenRef = useRef(false)
  ctxMenuOpenRef.current = ctxMenu != null
  const formatPainter = useFormatPainter()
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
  const captionPrefixes = useMemo(
    () => computeBlockCaptionPrefixes(blocks, {
      chapterNum: props.chapterNum,
      figureOffset: props.figureOffset,
      tableOffset: props.tableOffset,
      captionNumbering: props.captionNumbering,
    }),
    [blocks, props.chapterNum, props.figureOffset, props.tableOffset, props.captionNumbering],
  )
  const activeTaRef = useRef<HTMLTextAreaElement | null>(null)
  const activeInputRef = useRef<HTMLInputElement | null>(null)
  const activeRichRef = useRef<HTMLDivElement | null>(null)
  const activeTableCmdRef = useRef<UnifiedTableGridHandle | null>(null)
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
  const lastAutoFocusSigRef = useRef<{ sig: string; focusSeq: number } | null>(null)
  const appliedInitRef = useRef(false)
  const [fmtState, setFmtState] = useState<{ bold: boolean; italic: boolean; underline: boolean; strike: boolean; color: string }>({
    bold: false,
    italic: false,
    underline: false,
    strike: false,
    color: '',
  })
  const [commentTarget, setCommentTarget] = useState<{ x: number; y: number; selectedText: string } | null>(null)
  const commentTargetOpenRef = useRef(false)
  commentTargetOpenRef.current = commentTarget != null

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
        color: detectExplicitSelectionColorHex(activeRichRef.current),
      }
      setFmtState((prev) => (
        prev.bold === next.bold && prev.italic === next.italic
        && prev.underline === next.underline && prev.strike === next.strike
        && prev.color === next.color
          ? prev
          : next
      ))
    } catch { /* ignore */ }
  }

  const isSingleBlockMode = props.onlyBlockIndex != null && props.onlyBlockIndex >= 0
  const isSingleBlockModeRef = useRef(isSingleBlockMode)
  isSingleBlockModeRef.current = isSingleBlockMode
  const hidePendingTips = props.hidePendingTips === true
  const rawSingleBlockIdx = isSingleBlockMode && props.onlyBlockIndex! < blocks.length ? props.onlyBlockIndex! : null
  const singleBlockIdx = rawSingleBlockIdx != null && !(hidePendingTips && blocks[rawSingleBlockIdx]?.kind === 'pendingTip')
    ? rawSingleBlockIdx
    : null
  const isEffectivelyEmpty = blocks.length === 0 || (hidePendingTips && blocks.every((b) => b.kind === 'pendingTip'))
  // 当激活块下标越界（如外部删减文本后）或落入被隐藏的 pendingTip，自动收起激活态；单块模式下锁定为 singleBlockIdx
  const safeActiveIdx = isSingleBlockMode
    ? singleBlockIdx
    : (activeIdx != null && activeIdx >= 0 && activeIdx < blocks.length && !(hidePendingTips && blocks[activeIdx]?.kind === 'pendingTip') ? activeIdx : null)
  const safeActiveIdxRef = useRef<number | null>(safeActiveIdx)
  safeActiveIdxRef.current = safeActiveIdx

  const selectActiveIdx = (next: number | null, caretOffset?: number | null): void => {
    if (next != null && caretOffset != null) {
      pendingCaretOffsetRef.current = { blockIdx: next, offset: caretOffset }
    }
    setActiveIdx(next)
    if (isSingleBlockMode) {
      const effCaret = caretOffset !== undefined
        ? caretOffset
        : (next != null && pendingCaretOffsetRef.current?.blockIdx === next ? pendingCaretOffsetRef.current.offset : null)
      props.onActiveBlockIndexChange?.(next, effCaret)
    }
  }

  // 单块模式下若目标块下标因外部撤销/删除越界或落入被隐藏的 pendingTip，安全通知外层退出聚焦而不崩溃
  useEffect(() => {
    if (isSingleBlockMode && singleBlockIdx == null && !isEffectivelyEmpty) {
      props.onActiveBlockIndexChange?.(null)
    }
  }, [isSingleBlockMode, singleBlockIdx, isEffectivelyEmpty])

  // 单块模式下点击或新插入未生成 AI段落时自动展开配置浮窗
  const autoOpenAiId = isSingleBlockMode
    && singleBlockIdx != null
    && blocks[singleBlockIdx]?.kind === 'ai'
    && (blocks[singleBlockIdx] as EditableAiBlock).text.trim() === ''
    ? blocks[singleBlockIdx].id
    : null
  const lastAutoOpenAiKeyRef = useRef<string>('')
  useEffect(() => {
    if (autoOpenAiId == null) {
      lastAutoOpenAiKeyRef.current = ''
      return
    }
    const openKey = autoOpenAiId + '\u0000' + String(props.focusSeq ?? 0)
    if (lastAutoOpenAiKeyRef.current === openKey) return
    lastAutoOpenAiKeyRef.current = openKey
    setAiConfigOpenId(autoOpenAiId)
  }, [autoOpenAiId, props.focusSeq])

  // 响应外部强制失活序号（如全局预览点击标题进入原地改名时收起下方段落的悬浮工具栏）
  useEffect(() => {
    if (props.deactivateSeq == null || props.deactivateSeq === 0) return
    setActiveIdx(null)
    setInsertMenuIdx(null)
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

  const deleteSelectedRange = (explicitSpec?: BlockSelectionSpec): boolean => {
    const spec = explicitSpec ?? selBarRef.current?.spec ?? (() => {
      if (typeof window === 'undefined' || rootRef.current == null) return null
      const sel = window.getSelection?.()
      if (sel == null || sel.isCollapsed || sel.rangeCount === 0) return null
      const resolved = resolveBlockEditorSelection(rootRef.current, blocksRef.current, sel.getRangeAt(0))
      return resolved != null && resolved.canDelete ? resolved.spec : null
    })()
    if (spec == null) return false
    const res = deleteSelectionRangeFromMarkdown(valueRef.current, blocksRef.current, spec)
    if (!res.changed) return false
    if (typeof window !== 'undefined') {
      try { window.getSelection?.()?.removeAllRanges() } catch { /* ignore */ }
    }
    clearSelectionTracking()
    setInsertMenuIdx(null)
    onChangeRef.current(res.next)
    if (res.caretBlockIdx != null) {
      pendingCaretOffsetRef.current = { blockIdx: res.caretBlockIdx, offset: res.caretTextOffset }
      if (safeActiveIdxRef.current === res.caretBlockIdx) {
        const targetOffset = res.caretTextOffset
        const placeSame = (): void => {
          const rich = activeRichRef.current
          if (rich == null) return
          pendingCaretOffsetRef.current = null
          rich.focus({ preventScroll: true })
          placeCaretAtTextOffset(rich, targetOffset)
          refreshFmtState()
        }
        if (typeof requestAnimationFrame === 'function') requestAnimationFrame(placeSame)
        else placeSame()
      } else {
        selectActiveIdx(res.caretBlockIdx)
      }
    } else {
      selectActiveIdx(null)
    }
    return true
  }
  const deleteSelectedRangeRef = useRef(deleteSelectedRange)
  deleteSelectedRangeRef.current = deleteSelectedRange

  // 实时追踪单块局部选区与跨多块选区，快照 BlockSelectionSpec 供底部选区胶囊与键盘删除使用
  useEffect(() => {
    if (typeof document === 'undefined') return
    const onSelectionChange = (): void => {
      if (polishTargetRef.current != null) return
      const root = rootRef.current
      if (root == null) return
      const sel = window.getSelection?.()
      if (sel == null || sel.isCollapsed || sel.rangeCount === 0) {
        if (selHideTimerRef.current != null) clearTimeout(selHideTimerRef.current)
        selHideTimerRef.current = setTimeout(() => {
          selHideTimerRef.current = null
          const curSel = typeof window !== 'undefined' ? window.getSelection?.() : null
          if (curSel == null || curSel.isCollapsed || curSel.rangeCount === 0) setSelBar(null)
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
      if (anchorEl != null && anchorEl.closest('.sw-flt-bar, .sw-be-ctx, .sw-ap-polish, .sw-sel-ribbon, .sw-be-dock') != null) return
      const anchorInRoot = anchorEl != null && root.contains(anchorEl)
      const focusInRoot = focusEl != null && root.contains(focusEl)
      // 全文预览内嵌单块模式下若选区拖出当前块编辑器，交由 AssemblePreviewModal 接管跨块胶囊
      if (isSingleBlockModeRef.current && (!anchorInRoot || !focusInRoot)) {
        setSelBar(null)
        return
      }
      if (!anchorInRoot && !focusInRoot) {
        setSelBar(null)
        return
      }
      const resolved = resolveBlockEditorSelection(root, blocksRef.current, sel.getRangeAt(0))
      if (resolved == null || (!resolved.canDelete && !resolved.canPolishOrComment)) {
        setSelBar(null)
        return
      }
      if (selHideTimerRef.current != null) {
        clearTimeout(selHideTimerRef.current)
        selHideTimerRef.current = null
      }
      const blockId = resolved.startBlock.id
      const idx = resolved.spec.startIdx
      if (resolved.canPolishOrComment && resolved.selectedText !== '') {
        lastSelectionRef.current = { text: resolved.selectedText, scopeId: blockId, at: Date.now() }
      }
      const nextState: BlockEditorSelBarState = {
        blockId,
        idx,
        text: resolved.selectedText,
        isMultiBlock: resolved.isMultiBlock,
        blockCount: resolved.blockCount,
        canPolishOrComment: resolved.canPolishOrComment,
        canDelete: resolved.canDelete,
        spec: resolved.spec,
      }
      setSelBar((prev) => (
        prev != null
        && prev.blockId === nextState.blockId
        && prev.idx === nextState.idx
        && prev.text === nextState.text
        && prev.isMultiBlock === nextState.isMultiBlock
        && prev.blockCount === nextState.blockCount
        && prev.canPolishOrComment === nextState.canPolishOrComment
        && prev.canDelete === nextState.canDelete
        && prev.spec.startIdx === nextState.spec.startIdx
        && prev.spec.endIdx === nextState.spec.endIdx
        && prev.spec.startOffset === nextState.spec.startOffset
        && prev.spec.endOffset === nextState.spec.endOffset
        && prev.spec.wholeStart === nextState.spec.wholeStart
        && prev.spec.wholeEnd === nextState.spec.wholeEnd
          ? prev
          : nextState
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

  // 跨块选区 / 非激活静态块选区直接按 Backspace / Delete 删除（严禁干扰单块 contentEditable 原生编辑与中文 IME）
  useEffect(() => {
    if (typeof document === 'undefined') return
    const onKeyDown = (e: KeyboardEvent): void => {
      if (isImeComposing(e) || e.ctrlKey || e.metaKey || e.altKey) return
      const k = shortcutKeyOf(e)
      if (k !== 'backspace' && k !== 'delete') return
      if (polishTargetRef.current != null || ctxMenuOpenRef.current || commentTargetOpenRef.current) return
      const targetEl = e.target as HTMLElement | null
      const tag = (targetEl?.tagName ?? '').toUpperCase()
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return
      const root = rootRef.current
      if (root == null) return
      const sel = window.getSelection?.()
      if (sel == null || sel.isCollapsed || sel.rangeCount === 0) return
      const anchorEl = sel.anchorNode != null
        ? (sel.anchorNode.nodeType === 1 ? (sel.anchorNode as HTMLElement) : sel.anchorNode.parentElement)
        : null
      const focusEl = sel.focusNode != null
        ? (sel.focusNode.nodeType === 1 ? (sel.focusNode as HTMLElement) : sel.focusNode.parentElement)
        : null
      if (anchorEl == null || focusEl == null || !root.contains(anchorEl) || !root.contains(focusEl)) return
      if (anchorEl.closest('.sw-flt-bar, .sw-be-ctx, .sw-ap-polish, .sw-sel-ribbon, .sw-be-dock') != null) return
      const resolved = resolveBlockEditorSelection(root, blocksRef.current, sel.getRangeAt(0))
      if (resolved == null || !resolved.canDelete || resolved.isInsideSingleEditable) return
      e.preventDefault()
      e.stopPropagation()
      deleteSelectedRangeRef.current(resolved.spec)
    }
    document.addEventListener('keydown', onKeyDown)
    return () => { document.removeEventListener('keydown', onKeyDown) }
  }, [])

  const useRibbonPortal = props.toolbarPortalTarget != null
  const useFixedBar = useRibbonPortal || props.dockedToolbar === true

  // 悬浮工具栏自动防遮挡：激活块距滚动容器顶部不足、或紧贴上一行短标题时自动翻转至下方
  // 固定顶栏模式（含全局预览固定顶栏 Portal）无悬浮条，跳过 scroll 监听并保持 barFlipBelow = false
  useEffect(() => {
    clearSelectionTracking()
    if (useFixedBar || safeActiveIdx == null) { setBarFlipBelow(false); return }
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
      const prevIsHeading = (safeActiveIdx > 0 && blocks[safeActiveIdx - 1]?.kind === 'heading')
        || (safeActiveIdx === 0 && el.closest('.sw-ap-inline-node') != null)
      if (nearTop || (prevIsHeading && rect.height <= 220)) {
        setBarFlipBelow(true)
      } else {
        setBarFlipBelow(false)
      }
    }
    checkPos()
    const el = blockElsRef.current.get(b.id)
    const scrollHost = el?.closest('.sw-ap-canvas, .sw-edpane-prev, .sw-vrender, .sw-rl-edit-scroll')
    scrollHost?.addEventListener('scroll', checkPos, { passive: true })
    return () => { scrollHost?.removeEventListener('scroll', checkPos) }
  }, [safeActiveIdx, useFixedBar])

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
    if (safeActiveIdx == null) {
      lastAutoFocusSigRef.current = null
      return
    }
    const curFocusSeq = props.focusSeq ?? 0
    const focusSig = String(safeActiveIdx) + '\u0000' + activeBlockKind + '\u0000' + String(curFocusSeq)
    const prevFocus = lastAutoFocusSigRef.current
    const focusSeqUnchanged = prevFocus != null && prevFocus.focusSeq === curFocusSeq
    if (isSingleBlockMode && prevFocus != null && prevFocus.sig === focusSig) {
      return
    }
    const activeBlock = blocks[safeActiveIdx]
    const apply = (): void => {
      if (isSingleBlockMode && focusSeqUnchanged) {
        const targetEl = activeRichRef.current ?? activeTaRef.current ?? activeInputRef.current
          ?? (activeBlock != null ? blockElsRef.current.get(activeBlock.id) ?? null : null)
        if (targetEl != null) {
          const scrollHost = targetEl.closest<HTMLElement>('.sw-ap-canvas, .sw-edpane-prev, .sw-vrender, .sw-rl-edit-scroll')
          if (scrollHost != null) {
            const hRect = scrollHost.getBoundingClientRect()
            const tRect = targetEl.getBoundingClientRect()
            if (tRect.bottom <= hRect.top || tRect.top >= hRect.bottom) return
          }
        }
      }
      lastAutoFocusSigRef.current = { sig: focusSig, focusSeq: curFocusSeq }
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
        if (activeBlock?.kind === 'caption' && (activeBlock.text === '图名' || activeBlock.text === '表名') && selectQueryInElement(rich, activeBlock.text)) {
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
    if (typeof requestAnimationFrame === 'function') {
      const id = requestAnimationFrame(apply)
      return () => {
        if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(id)
      }
    }
    apply()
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

  const renderInBodyPortal = (node: unknown): unknown => (
    typeof document !== 'undefined' && document.body != null ? createPortal(node, document.body) : node
  )

  // 固定功能区模式下：点击纸面空白处自动退出块聚焦（贴近 Word 习惯，避免工具栏残留）
  useEffect(() => {
    if ((!useFixedBar && !isSingleBlockMode) || safeActiveIdx == null || typeof document === 'undefined') return
    const onDown = (e: MouseEvent): void => {
      const t = e.target as HTMLElement | null
      if (t == null) return
      if (t.closest('.sw-be-item, .sw-ribbon-slot, .sw-ribbon-bar, .sw-ribbon-scroll-wrap, .sw-hscroll-arrow, .sw-float-fmt-card, .sw-ed-ribbon, .sw-ap-ribbon, .sw-covlib-ribbon, .sw-ribbon-drag, .sw-tblayout-btn, .sw-ap-errbar, .sw-be-dock, .sw-flt-dropmenu, .sw-flt-color-pop, .sw-be-ctx, .sw-ap-polish, .sw-sel-ribbon, .sw-tbl-bar, .sw-sheet-f, .sw-ap-editft, .sw-cov-edwrap, .sw-cov-edtbl, .sw-covpage, .sw-cov-ai-pop, [data-sw-ai-cfg-trigger]') != null) return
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

  const splitParagraphBlock = (idx: number, beforeMd: string, afterMd: string): void => {
    clearSelectionTracking()
    setInsertMenuIdx(null)
    const res = splitParagraphAtCaret(props.value, blocks, idx, beforeMd, afterMd)
    if (res == null) return
    props.onChange(res.next)
    selectActiveIdx(res.nextBlockIdx, res.nextCaretOffset)
  }

  const pasteParagraphMultiline = (idx: number, beforeMd: string, pastedText: string, afterMd: string): void => {
    clearSelectionTracking()
    setInsertMenuIdx(null)
    const res = splitPastedParagraphs(props.value, blocks, idx, beforeMd, pastedText, afterMd)
    if (res == null) return
    props.onChange(res.next)
    selectActiveIdx(res.nextBlockIdx, res.nextCaretOffset)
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

  const insertCaptionAfter = (block: EditableBlock | null, idx: number | null, tag: '图' | '表'): void => {
    setInsertMenuIdx(null)
    const { snippet, placeholder } = buildCaptionSnippet(tag)
    const next = insertBlockAfter(props.value, block, snippet)
    const targetIdx = idx == null ? 0 : idx + 1
    pendingSelectRef.current = { blockIdx: targetIdx, start: 0, end: placeholder.length, query: placeholder }
    props.onChange(next)
    selectActiveIdx(targetIdx)
  }

  const addOrFocusFigureCaption = (idx: number): void => {
    setInsertMenuIdx(null)
    const res = resolveFigureCaptionAction(props.value, blocks, idx)
    if (res == null) return
    pendingSelectRef.current = { blockIdx: res.targetIdx, start: 0, end: res.selectText.length, query: res.selectText }
    if (res.action === 'insert') props.onChange(res.nextMd)
    selectActiveIdx(res.targetIdx)
  }

  const addOrFocusTableCaption = (idx: number): void => {
    setInsertMenuIdx(null)
    const res = resolveTableCaptionAction(props.value, blocks, idx)
    if (res == null) return
    pendingSelectRef.current = { blockIdx: res.targetIdx, start: 0, end: res.selectText.length, query: res.selectText }
    if (res.action === 'insert') props.onChange(res.nextMd)
    selectActiveIdx(res.targetIdx)
  }

  const computeFlushedMarkdown = (): { md: string; changed: boolean } => {
    if (safeActiveIdx == null) return { md: props.value, changed: false }
    const curB = blocks[safeActiveIdx]
    if (curB == null) return { md: props.value, changed: false }
    if (activeRichRef.current != null && (curB.kind === 'paragraph' || curB.kind === 'heading' || curB.kind === 'caption' || (curB.kind === 'ai' && curB.text.trim() !== ''))) {
      const raw = domToInlineMd(activeRichRef.current)
      let next: string | null = null
      if (curB.kind === 'paragraph') {
        next = serializeParagraphBlock(raw.replace(/\n(?:[ \t]*\n)+/g, '\n'), { font: curB.font, size: curB.size, align: curB.align, firstLineIndent: curB.firstLineIndent, lineSpacing: curB.lineSpacing, color: curB.color })
      } else if (curB.kind === 'heading') {
        next = '#'.repeat(curB.level) + ' ' + formatBlockWithStyle(raw.replace(/\r?\n/g, ' '), { font: curB.font, size: curB.size, align: curB.align, lineSpacing: curB.lineSpacing, color: curB.color })
      } else if (curB.kind === 'caption') {
        next = '〖' + curB.tag + '〗' + raw.replace(/\r?\n/g, ' ') + '〖/' + curB.tag + '〗'
      } else if (curB.kind === 'ai') {
        if (raw !== curB.text) next = serializeBodyAiBlock({ ...curB, text: raw })
      }
      if (next != null && next !== curB.raw) {
        return { md: replaceBlockSlice(props.value, curB, next), changed: true }
      }
    } else if (activeTaRef.current != null && (curB.kind === 'code' || curB.kind === 'pendingTip')) {
      const val = activeTaRef.current.value
      let next: string | null = null
      if (curB.kind === 'pendingTip') {
        next = val
      } else if (curB.kind === 'code') {
        const eol = props.value.includes('\r\n') ? '\r\n' : '\n'
        const openLine = curB.fence + (curB.lang !== '' ? curB.lang : '')
        next = openLine + eol + val + eol + curB.fence
      }
      if (next != null && next !== curB.raw) {
        return { md: replaceBlockSlice(props.value, curB, next), changed: true }
      }
    }
    return { md: props.value, changed: false }
  }

  const insertAiBlockAfter = (block: EditableBlock | null, idx: number | null): void => {
    const flushed = computeFlushedMarkdown()
    const baseMd = flushed.md
    const baseBlocks = flushed.changed ? parseEditableBlocks(baseMd) : blocks
    const anchorBlock = block != null
      ? (idx != null && baseBlocks[idx] != null ? baseBlocks[idx] : (baseBlocks.find((x) => x.id === block.id) ?? block))
      : null
    const used = new Set(baseBlocks.filter((x): x is EditableAiBlock => x.kind === 'ai').map((x) => x.aiKey))
    let num = used.size + 1
    while (used.has('AI段落' + String(num))) num += 1
    const aiKey = 'AI段落' + String(num)
    const snippet = serializeBodyAiBlock({
      aiKey,
      prompt: '请结合当前项目或文档上下文，撰写专业、精炼、数据准确的正文内容。',
      deps: [],
      text: '',
    })
    const nextMd = insertBlockAfter(baseMd, anchorBlock, snippet)
    if (props.flushRef != null) props.flushRef.current = null
    props.onChange(nextMd)
    const nextBlocks = parseEditableBlocks(nextMd)
    const targetIdx = idx != null ? Math.min(idx + 1, nextBlocks.length - 1) : nextBlocks.length - 1
    const created = nextBlocks[targetIdx]
    selectActiveIdx(targetIdx)
    if (created != null && created.kind === 'ai') {
      setAiConfigOpenId(created.id)
    }
    setInsertMenuIdx(null)
  }

  const generateBodyAiBlock = async (b: EditableAiBlock): Promise<void> => {
    if (aiGeneratingId != null) return
    const prompt = (b.prompt ?? '').trim() || ('围绕「' + b.aiKey + '」撰写专业正文')
    setAiGeneratingId(b.id)
    try {
      const dialogDir = props.dir !== '' && !props.dir.startsWith('kb:') ? props.dir : undefined
      const res = await requestEditorAiBlockGenerate({
        dialog: dialogDir,
        blockName: b.aiKey,
        prompt,
        deps: b.deps,
        docContext: props.value,
      })
      if (res.ok && res.text != null && res.text.trim() !== '') {
        updateBlock(b, serializeBodyAiBlock({ ...b, text: res.text.trim() }))
        setAiConfigOpenId(null)
        props.toast?.('✨ 已生成 AI段落「' + b.aiKey + '」（Ctrl+Z 可撤销）')
      } else {
        props.toast?.('AI 生成失败：' + (res.error ?? '未知错误'))
      }
    } finally {
      setAiGeneratingId(null)
    }
  }

  const sampleActiveTextBlockFormat = (
    b: EditableParagraphBlock | EditableHeadingBlock | EditableCaptionBlock | EditableAiBlock,
  ): FormatPainterSample => {
    let liveInline: TextInlineStyleSample | null = null
    const richEl = activeRichRef.current
    if (richEl != null && typeof window !== 'undefined' && typeof document !== 'undefined') {
      const sel = window.getSelection?.()
      if (sel != null && sel.rangeCount > 0 && !sel.isCollapsed) {
        const range = sel.getRangeAt(0)
        if (richEl.contains(range.startContainer) && richEl.contains(range.endContainer)) {
          const box = document.createElement('div')
          box.appendChild(range.cloneContents())
          const selMd = domToInlineMd(box as unknown as InlineDomNode)
          const parsedSel = extractInlineStyleFromMd(selMd)
          liveInline = {
            ...(fmtState.bold || parsedSel.bold ? { bold: true } : {}),
            ...(fmtState.italic || parsedSel.italic ? { italic: true } : {}),
            ...(fmtState.underline || parsedSel.underline ? { underline: true } : {}),
            ...(fmtState.strike || parsedSel.strike ? { strike: true } : {}),
            ...(parsedSel.inlineColor != null ? { inlineColor: parsedSel.inlineColor } : {}),
          }
        }
      } else if (fmtState.bold || fmtState.italic || fmtState.underline || fmtState.strike) {
        liveInline = {
          ...(fmtState.bold ? { bold: true } : {}),
          ...(fmtState.italic ? { italic: true } : {}),
          ...(fmtState.underline ? { underline: true } : {}),
          ...(fmtState.strike ? { strike: true } : {}),
        }
      }
    }
    const sampleTarget = b.kind === 'ai'
      ? {
        kind: 'paragraph' as const,
        id: b.id,
        start: b.start,
        end: b.end,
        raw: b.raw,
        text: b.text,
        font: b.font,
        size: b.size,
        align: b.align,
        firstLineIndent: b.firstLineIndent,
        lineSpacing: b.lineSpacing,
        color: b.color,
      }
      : b
    return sampleTextBlockFormat(sampleTarget, liveInline)
  }

  const applyPainterToRichSelection = (
    b: EditableParagraphBlock | EditableHeadingBlock | EditableCaptionBlock,
  ): boolean => {
    const st = getFormatPainterState()
    if (st.mode === 'off' || st.sample == null || st.sample.kind !== 'text-block') return false
    const richEl = activeRichRef.current
    if (richEl != null && typeof window !== 'undefined' && typeof document !== 'undefined') {
      const sel = window.getSelection?.()
      if (sel != null && sel.rangeCount > 0 && !sel.isCollapsed) {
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

          const beforeMd = domToInlineMd(beforeBox as unknown as InlineDomNode)
          const selectedMd = domToInlineMd(selBox as unknown as InlineDomNode)
          const afterMd = domToInlineMd(afterBox as unknown as InlineDomNode)
          const styledSel = applyInlineStyleToMd(selectedMd, st.sample.inline ?? {})
          const nextBody = beforeMd + styledSel + afterMd
          if (b.kind === 'paragraph') {
            updateBlock(b, serializeParagraphBlock(nextBody, {
              font: b.font,
              size: b.size,
              align: b.align,
              firstLineIndent: b.firstLineIndent,
              lineSpacing: b.lineSpacing,
              color: b.color,
            }))
          } else if (b.kind === 'heading') {
            updateBlock(b, '#'.repeat(b.level) + ' ' + formatBlockWithStyle(nextBody.replace(/\r?\n/g, ' '), {
              font: b.font,
              size: b.size,
              align: b.align,
              lineSpacing: b.lineSpacing,
              color: b.color,
            }))
          } else {
            updateBlock(b, '〖' + b.tag + '〗' + nextBody.replace(/\r?\n/g, ' ') + '〖/' + b.tag + '〗')
          }
          consumeSharedFormatPainter()
          return true
        }
      }
    }
    return false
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
    b: EditableParagraphBlock | EditableHeadingBlock | EditableCaptionBlock | EditableAiBlock,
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
    b: EditableParagraphBlock | EditableHeadingBlock | EditableCaptionBlock | EditableAiBlock,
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
    props.onChange(insertBlockAfter(props.value, block, rawDirective))
    selectActiveIdx(null)
  }

  /** 光标感知插入分页/页面方向指令：段落支持段中拆分、段首插上方、段尾插下方；标题/题注支持段首插上方、段中/段尾插下方并保留 DOM 最新文字 */
  const insertDirectiveAtCaret = (b: EditableBlock | null, directive: string): void => {
    setInsertMenuIdx(null)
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
    // 格式刷激活态点击目标文本块：直接刷写块级排版与行内样式（完整进入撤销栈）
    const fp = getFormatPainterState()
    if (
      fp.mode !== 'off'
      && fp.sample?.kind === 'text-block'
      && (block.kind === 'paragraph' || block.kind === 'heading' || block.kind === 'caption')
    ) {
      updateBlock(block, applyTextBlockFormatToBlock(block, fp.sample))
      consumeSharedFormatPainter()
      if (fp.mode === 'locked') return
    }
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
    keyCode?: number
    isComposing?: boolean
    nativeEvent?: { isComposing?: boolean; keyCode?: number }
    ctrlKey: boolean
    metaKey: boolean
    altKey: boolean
    shiftKey: boolean
    preventDefault(): void
    stopPropagation(): void
  }): void => {
    if (isImeComposing(e)) return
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
            if (k === 'arrowup') {
              const pre = document.createRange()
              pre.setStart(richEl, 0)
              pre.setEnd(range.startContainer, range.startOffset)
              if (pre.toString().length === 0) {
                const prevIdx = findAdjacentNavigableBlockIndex(blocks, safeActiveIdx, -1, { hidePendingTips })
                if (prevIdx != null) {
                  e.preventDefault()
                  e.stopPropagation()
                  selectActiveIdx(prevIdx)
                  return
                }
              }
            } else {
              const post = document.createRange()
              post.setStart(range.endContainer, range.endOffset)
              post.setEnd(richEl, richEl.childNodes.length)
              if (post.toString().length === 0) {
                const nextIdx = findAdjacentNavigableBlockIndex(blocks, safeActiveIdx, 1, { hidePendingTips })
                if (nextIdx != null) {
                  e.preventDefault()
                  e.stopPropagation()
                  selectActiveIdx(nextIdx, 0)
                  return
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
              if (safeActiveIdx === 0) {
                // 首块显式空段再按 Backspace：干净删除该空段（有后续块时聚焦到新首块，否则清空退出）
                if (curr.text === '') {
                  e.preventDefault()
                  e.stopPropagation()
                  const nextMd = deleteBlockSlice(props.value, curr)
                  props.onChange(nextMd)
                  const nextBlocks = parseEditableBlocks(nextMd)
                  if (nextBlocks.length > 0 && (nextBlocks[0].kind === 'paragraph' || nextBlocks[0].kind === 'heading' || nextBlocks[0].kind === 'caption')) {
                    selectActiveIdx(0, 0)
                  } else {
                    selectActiveIdx(null)
                  }
                }
                return
              }
              const prev = blocks[safeActiveIdx - 1]
              if (prev?.kind === 'pagebreak' || prev?.kind === 'orientation') {
                e.preventDefault()
                e.stopPropagation()
                const res = removeDirectiveBlockSmart(props.value, blocks, safeActiveIdx - 1, splitOriginRef.current)
                if (res.consumedOriginIdx >= 0) splitOriginRef.current.splice(res.consumedOriginIdx, 1)
                props.onChange(res.next)
                if (res.merged) {
                  selectActiveIdx(safeActiveIdx - 2, res.joinTextOffset)
                } else {
                  selectActiveIdx(safeActiveIdx - 1, 0)
                }
                return
              }
              if (prev?.kind === 'paragraph') {
                e.preventDefault()
                e.stopPropagation()
                const res = mergeParagraphWithPrev(props.value, blocks, safeActiveIdx)
                if (res != null) {
                  props.onChange(res.next)
                  selectActiveIdx(res.prevIdx, res.joinTextOffset)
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
    accept: 'image/png,image/jpeg,image/gif,image/webp,image/bmp,image/svg+xml,application/pdf,.svg,.emf,.wmf,.pdf',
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
      if (activeRichRef.current != null && (b.kind === 'paragraph' || b.kind === 'heading' || b.kind === 'caption' || (b.kind === 'ai' && b.text.trim() !== ''))) {
        const raw = domToInlineMd(activeRichRef.current)
        if (b.kind === 'paragraph') {
          const next = serializeParagraphBlock(raw.replace(/\n(?:[ \t]*\n)+/g, '\n'), { font: b.font, size: b.size, align: b.align, firstLineIndent: b.firstLineIndent, lineSpacing: b.lineSpacing, color: b.color })
          if (next !== b.raw) updateBlock(b, next)
        } else if (b.kind === 'heading') {
          const next = '#'.repeat(b.level) + ' ' + formatBlockWithStyle(raw.replace(/\r?\n/g, ' '), { font: b.font, size: b.size, align: b.align, lineSpacing: b.lineSpacing, color: b.color })
          if (next !== b.raw) updateBlock(b, next)
        } else if (b.kind === 'caption') {
          const next = '〖' + b.tag + '〗' + raw.replace(/\r?\n/g, ' ') + '〖/' + b.tag + '〗'
          if (next !== b.raw) updateBlock(b, next)
        } else if (b.kind === 'ai') {
          if (raw !== b.text) updateBlock(b, serializeBodyAiBlock({ ...b, text: raw }))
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
      } else if (b.kind === 'table') {
        activeTableCmdRef.current?.flushPendingEdits()
      }
    }
    return () => { if (props.flushRef != null) props.flushRef.current = null }
  })

  const captureFmtHandlerRef = useRef<(e: KeyboardEvent) => void>(() => {})
  captureFmtHandlerRef.current = (e: KeyboardEvent): void => {
    if (isImeComposing(e) || !isModKey(e)) return
    const idx = safeActiveIdxRef.current
    if (idx == null) return
    const b = blocksRef.current[idx]
    if (b == null || (b.kind !== 'paragraph' && b.kind !== 'heading' && b.kind !== 'caption')) return
    if (polishTargetRef.current != null || ctxMenuOpenRef.current || commentTargetOpenRef.current) return
    const rootEl = rootRef.current
    const richEl = activeRichRef.current
    if (rootEl == null || !rootEl.isConnected || richEl == null || !richEl.isConnected) return
    const targetEl = e.target as HTMLElement | null
    const inImOverlay = targetEl != null && typeof targetEl.closest === 'function'
      && targetEl.closest('.sw-im-modal, .sw-im-portal, .sw-im-libpop, .sw-im-imgbox') != null
    const inFormulaInput = targetEl != null && typeof targetEl.closest === 'function'
      && targetEl.closest('.sw-tbl-fx-input') != null
    const inTableEditor = targetEl != null && typeof targetEl.closest === 'function'
      && targetEl.closest('.sw-be-tbl-active, .sw-utbl-modal-inner') != null
    const inlineSuspendedByTableModal = typeof document !== 'undefined'
      && document.querySelector('.sw-utbl-modal-inner') != null
    let inOtherModal = inTableEditor
    if (!inOtherModal && typeof document !== 'undefined') {
      if (document.querySelector('.sw-tbl-xlsx-mask, .sw-be-ctx, .sw-ap-polish') != null) {
        inOtherModal = true
      } else {
        const ownDialog = rootEl.closest('[role="dialog"]')
        if (targetEl != null && typeof targetEl.closest === 'function') {
          const targetDialog = targetEl.closest('[role="dialog"]')
          if (targetDialog != null && targetDialog !== ownDialog && !rootEl.contains(targetDialog)) {
            inOtherModal = true
          }
        }
        if (!inOtherModal) {
          const dialogs = document.querySelectorAll('[role="dialog"]')
          for (let i = 0; i < dialogs.length; i += 1) {
            const dlg = dialogs[i]
            if (dlg === ownDialog || dlg.contains(rootEl) || rootEl.contains(dlg)) continue
            if (dlg.classList.contains('sw-im-modal') || dlg.closest('.sw-im-modal') != null) continue
            if (ownDialog == null || (ownDialog.compareDocumentPosition(dlg) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0) {
              inOtherModal = true
              break
            }
          }
        }
      }
    }
    if (!shouldCaptureEditorShortcut({
      targetTag: targetEl?.tagName,
      inImOverlay,
      inFormulaInput,
      inOtherModal,
      inlineSuspendedByTableModal,
      isComposing: false,
    })) return

    const k = shortcutKeyOf(e)
    const stopAll = (): void => {
      e.preventDefault()
      e.stopPropagation()
      if (typeof e.stopImmediatePropagation === 'function') e.stopImmediatePropagation()
    }
    const singleLine = b.kind === 'heading' || b.kind === 'caption'
    const saveBlockText = (nextMd: string, styleOverride?: {
      font?: string
      size?: number
      align?: BlockTextAlign
      firstLineIndent?: number
      lineSpacing?: number
      color?: string
    }): void => {
      if (b.kind === 'paragraph') {
        const st = styleOverride ?? { font: b.font, size: b.size, align: b.align, firstLineIndent: b.firstLineIndent, lineSpacing: b.lineSpacing, color: b.color }
        updateBlock(b, serializeParagraphBlock(nextMd, st))
      } else if (b.kind === 'heading') {
        const st = styleOverride ?? { font: b.font, size: b.size, align: b.align, lineSpacing: b.lineSpacing, color: b.color }
        updateBlock(b, '#'.repeat(b.level) + ' ' + formatBlockWithStyle(nextMd.replace(/\r?\n/g, ' '), st))
      } else {
        updateBlock(b, '〖' + b.tag + '〗' + nextMd.replace(/\r?\n/g, ' ') + '〖/' + b.tag + '〗')
      }
    }
    const readLiveMd = (): string => {
      const raw = domToInlineMd(richEl)
      return singleLine ? raw.replace(/\r?\n/g, ' ') : raw
    }
    const runInlineExec = (cmd: 'bold' | 'italic' | 'underline' | 'strikeThrough'): void => {
      stopAll()
      if (typeof document !== 'undefined' && document.activeElement !== richEl) {
        richEl.focus({ preventScroll: true })
      }
      try {
        if (typeof document !== 'undefined' && typeof document.execCommand === 'function') {
          document.execCommand(cmd, false)
        }
      } catch { /* ignore */ }
      saveBlockText(readLiveMd())
      refreshFmtState()
    }

    if (!e.shiftKey && k === 'b') { runInlineExec('bold'); return }
    if (!e.shiftKey && k === 'i') { runInlineExec('italic'); return }
    if (!e.shiftKey && k === 'u') { runInlineExec('underline'); return }
    if (e.shiftKey && k === 'x') { runInlineExec('strikeThrough'); return }
    if (!e.shiftKey && k === '\\') {
      stopAll()
      if (typeof document !== 'undefined' && document.activeElement !== richEl) {
        richEl.focus({ preventScroll: true })
      }
      const sel = typeof window !== 'undefined' ? window.getSelection() : null
      if (sel != null && sel.rangeCount > 0 && !sel.isCollapsed && richEl.contains(sel.anchorNode)) {
        const range = sel.getRangeAt(0)
        const plain = range.toString()
        range.deleteContents()
        const tn = document.createTextNode(plain)
        range.insertNode(tn)
        const nextRange = document.createRange()
        nextRange.selectNodeContents(tn)
        sel.removeAllRanges()
        sel.addRange(nextRange)
        saveBlockText(readLiveMd())
      } else {
        const cleaned = stripInlineMarkdownFormatting(domToInlineMd(richEl))
        richEl.innerHTML = escapeHtmlText(cleaned).replace(/\r?\n/g, '<br>')
        const finalMd = singleLine ? cleaned.replace(/\r?\n/g, ' ') : cleaned
        if (b.kind === 'paragraph') {
          saveBlockText(finalMd, { font: undefined, size: undefined, align: undefined, firstLineIndent: undefined, lineSpacing: undefined, color: undefined })
        } else if (b.kind === 'heading') {
          saveBlockText(finalMd, { font: undefined, size: undefined, align: undefined, lineSpacing: undefined, color: undefined })
        } else {
          saveBlockText(finalMd)
        }
      }
      refreshFmtState()
      return
    }
    if (!e.shiftKey && (b.kind === 'paragraph' || b.kind === 'heading')) {
      if (k === 'l' || k === 'e' || k === 'r' || k === 'j') {
        stopAll()
        const align: BlockTextAlign = k === 'l' ? 'left' : k === 'e' ? 'center' : k === 'r' ? 'right' : 'justify'
        const st = b.kind === 'paragraph'
          ? { font: b.font, size: b.size, align, firstLineIndent: b.firstLineIndent, lineSpacing: b.lineSpacing, color: b.color }
          : { font: b.font, size: b.size, align, lineSpacing: b.lineSpacing, color: b.color }
        saveBlockText(readLiveMd(), st)
        return
      }
      if (k === '[' || k === ']') {
        stopAll()
        const delta: 1 | -1 = k === ']' ? 1 : -1
        const basePt = b.kind === 'paragraph'
          ? (b.size ?? effFormat?.body.size ?? 12)
          : (b.size ?? effFormat?.headings[Math.max(1, Math.min(9, b.level))]?.size ?? Math.max(12, 22 - (b.level - 1) * 2))
        const nextSize = stepFontSizePt(basePt, delta)
        const st = b.kind === 'paragraph'
          ? { font: b.font, size: nextSize, align: b.align, firstLineIndent: b.firstLineIndent, lineSpacing: b.lineSpacing, color: b.color }
          : { font: b.font, size: nextSize, align: b.align, lineSpacing: b.lineSpacing, color: b.color }
        saveBlockText(readLiveMd(), st)
        return
      }
    }
  }

  useEffect(() => {
    if (typeof document === 'undefined') return
    const onFmtKey = (e: KeyboardEvent): void => captureFmtHandlerRef.current(e)
    document.addEventListener('keydown', onFmtKey, true)
    return () => { document.removeEventListener('keydown', onFmtKey, true) }
  }, [])

  // 空正文入口（开启 hidePendingTips 时仅含 pendingTip 也视作空正文，绝不暴露提示块编辑框）
  const renderEmptyBodyView = (): unknown => {
    const emptyInsertBar = h(DocInsertToolbar, {
      btnClassName: 'sw-be-btn',
      hidePageDirectives: true,
      onInsertParagraph: () => insertParagraphAfter(null, null),
      onInsertHeading: () => insertDirectiveAfter(null, '### 新小节标题'),
      onInsertTable: () => props.onInsertTableAfter(null),
      onUploadImage: () => triggerUpload({ mode: 'insertAfter', block: null }),
      onInsertFigureCaption: () => insertCaptionAfter(null, null, '图'),
      onInsertTableCaption: () => insertCaptionAfter(null, null, '表'),
      onInsertAiBlock: () => insertAiBlockAfter(null, null),
    })
    const emptyBox = h('div', { className: 'sw-be-empty' },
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
    )
    const wrapInSheet = !isSingleBlockMode && !isDocked && props.paperVisual?.enabled === true && props.paperVisual.alwaysSheet === true
    const emptyPaperSize: 'A4' | 'A3' = props.paperVisual?.initialPaperSize ?? (effFormat?.page?.size === 'A3' ? 'A3' : 'A4')
    const emptyLandscape = (props.paperVisual?.initialOrientation ?? effFormat?.page?.orientation) === 'landscape'
    return h('div', { className: 'sw-be' + (useFixedBar ? ' is-quiet' : '') + (wrapInSheet ? ' has-sheets' : '') },
      hiddenFileInput,
      useRibbonPortal
        ? createPortal(h(RibbonPlaceholderBar, { extraActions: emptyInsertBar }), props.toolbarPortalTarget!)
        : null,
      wrapInSheet
        ? h('div', { className: 'sw-be-sheets' + (props.paperVisual?.standalone === true ? ' standalone' : '') },
          h('div', { className: a4PaperClassName('sw-be-sheet', { paperSize: emptyPaperSize, landscape: emptyLandscape }), style: props.paperVisual?.padStyle },
            props.paperVisual?.firstSheetHeader ?? null,
            emptyBox,
          ),
        )
        : emptyBox,
    )
  }
  if (blocks.length === 0) return renderEmptyBodyView()
  if (isEffectivelyEmpty) return renderEmptyBodyView()

  return renderNonEmptyBlockEditorView({ activateBlock, activeAiAnchorRef, activeInputRef, activeIsTable, activeRichRef, activeTaRef, activeTableCmdRef, addOrFocusFigureCaption, addOrFocusTableCaption, aiConfigOpenId, aiGeneratingId, applyCtxDirective, applyPainterToRichSelection, barClamp, barFlipBelow, bindBlockLongPress, blockElsRef, blockIsLandscape, blocks, captionPrefixes, clearSelectionTracking, commentTarget, ctxMenu, ctxMenuRef, deleteSelectedRange, effFormat, fltBarRef, fmtState, formatPainter, generateBodyAiBlock, handleCommonKeyDown, headingPrefixes, hiddenFileInput, hlTableId, imagePageRules, insertAiBlockAfter, insertCaptionAfter, insertDirectiveAfter, insertDirectiveAtCaret, insertMenuIdx, insertParagraphAfter, insertParagraphBefore, isDocked, isSingleBlockMode, lastSelectionRef, openBlockContextMenu, openBlockPolish, pasteParagraphMultiline, pendingTableCell, polishBusy, polishTarget, polishingBlockId, props, refreshFmtState, removeBlock, renderInBodyPortal, rootRef, safeActiveIdx, sampleActiveTextBlockFormat, savedColorRangeRef, selBar, selectActiveIdx, setActiveIdx, setAiConfigOpenId, setCommentTarget, setCtxMenu, setInsertMenuIdx, setPolishBusy, setPolishTarget, snapshotSelectionForBlock, splitParagraphBlock, standaloneImageRuleByIdx, triggerBlockPolish, triggerUpload, updateBlock, useFixedBar, useRibbonPortal })
}
