/**
 * 正文块级编辑器非空文档块工具条、活动块与静态块渲染视图层（零 Hook，从 RenderedBlockEditor 拆出）。
 */
import { createElement as h } from 'react'
import { createPortal } from 'react-dom'
import { hashesForTargetHeadingLevel, resolveEffectiveHeadingLevel, stripLeadingHeadingNumber } from '../headingnum.js'
import { computeStandaloneImageMaxHeightPx, DOC_METRICS_CM_TO_PX, formatPageBadgeSuffix, formatSectionDirectiveComment, normalizeDocOrientation, normalizeDocPaperSize, wordAutoLineHeightCss } from '../doc-metrics.js'
import { applySingleSheetSetupMd } from './section-pagesetup.js'
import type { DocFormatImagePageRule } from '../imagepagerule.js'
import { contentMediaUrl, isWordNativeVectorPath, wordVectorFallbackText } from './mdview.js'
import { RotatedImage } from './ui-shared.js'
import { ResizableImageFrame } from './resizable-image-frame.js'
import { resolveActiveImageBoxMetrics } from './image-resize-math.js'
import { buildMediaDownloadUrl, cssFontFamily, renderInlineRich, renderInlineRichHighlighted, resolveFormatImageStyle, suggestMediaDownloadFilename, triggerFileDownload } from './doc-render.js'
import { DocInsertToolbar, RibbonPlaceholderBar, ToolbarDropdown, renderUnifiedImageFormatControls, renderUnifiedTextFormatControls, toolbarCommentIconSvg, toolbarMoreDotsIconSvg, toolbarSparkleIconSvg } from './unified-toolbar.js'
import { a4PaperClassName } from './unified-doc-shell.js'
import { AiBlockConfigPopover } from './ai-block-popover.js'
import { CommentPopover, PolishPopover } from './polish-popover.js'
import { clampCtxMenuPos, resolvePolishTargetText, type CachedTextSelection } from './ctxmenu-pos.js'
import { stepFontSizePt, WORD_ALL_FONT_OPTIONS } from './editor-shortcuts.js'
import {
  findAdjacentFigureCaptionIdx,
  hasTableCaptionAbove,
  type FormatPainterSample,
  type FormatPainterState,
} from './editor-format-painter.js'
import { UnifiedTableGrid, type UnifiedTableGridHandle } from './table-editor.js'
import { serializeMdTable, type MdTable } from './mdtable.js'
import { domToInlineMd, formatBlockWithStyle, formatImageBlock, serializeBodyAiBlock, serializeParagraphBlock, stripInlineFormatMd, type BlockTextAlign, type BlockVirtualWindow, type EditableAiBlock, type EditableBlock, type EditableCaptionBlock, type EditableHeadingBlock, type EditableParagraphBlock, type SheetSeg } from './blockparse.js'
import { autoResizeTextarea, type BlockImageUploadTarget, bodyParaStyleOf, captionStyleOf, escapeHtmlText, findNormalizedMatchRange, headingStyleOf, type RenderedBlockEditorProps, renderMergedTable, RichInlineEditable } from './blockeditor-inline.js'
import type { BlockEditorSelBarState, BlockSelectionSpec } from './block-selection-delete.js'
import { buildMultiSelectionSummary } from './selection-ribbon-helpers.js'

export function renderNonEmptyBlockEditorView(ctx: { activateBlock: (block: EditableBlock, idx: number, tableCell?: { r: number; c: number }) => void; activateBlockRef: { current: (block: EditableBlock, idx: number, tableCell?: { r: number; c: number }) => void }; activeAiAnchorRef: { current: HTMLDivElement | null }; activeInputRef: { current: HTMLInputElement | null }; activeIsTable: any; activeRichBaselineRef: { current: { blockId: string; domMd: string } | null }; activeRichRef: { current: HTMLDivElement | null }; activeTaRef: { current: HTMLTextAreaElement | null }; activeTableCmdRef: { current: UnifiedTableGridHandle | null }; addOrFocusFigureCaption: (idx: number) => void; addOrFocusTableCaption: (idx: number) => void; aiConfigOpenId: string | null; aiGeneratingId: string | null; applyCtxDirective: (ctx: {
      block: EditableBlock
      idx: number
      selectedText: string
      rangeParts?: { beforeMd: string; selectedMd: string; afterMd: string } | null
    }, beforeDirective: string, afterDirective?: string) => void; applyPainterToRichSelection: (b: EditableParagraphBlock | EditableHeadingBlock | EditableCaptionBlock) => boolean; barClamp: any; barFlipBelow: boolean; baseHeadingDepth: number; bindBlockLongPress: any; blockElsRef: { current: Map<string, HTMLDivElement> }; blockHeights?: readonly number[]; blockIsLandscape: any; blockVirtualWindow?: BlockVirtualWindow | null; blocks: EditableBlock[]; blocksRef: { current: EditableBlock[] }; captionPrefixes: any; clearSelectionTracking: () => void; commentTarget: { x: number; y: number; selectedText: string } | null; ctxMenu: {
    x: number
    y: number
    block: EditableBlock
    idx: number
    selectedText: string
    rangeParts?: { beforeMd: string; selectedMd: string; afterMd: string } | null
    fromToolbarMore?: boolean
  } | null; ctxMenuRef: { current: HTMLDivElement | null }; deleteSelectedRange: (explicitSpec?: BlockSelectionSpec) => boolean; effFormat: any; effectiveDeferInputMs: number; effectiveRevealedCount: number; fltBarRef: { current: HTMLDivElement | null }; fmtState: { bold: boolean; italic: boolean; underline: boolean; strike: boolean; color: string }; formatPainter: FormatPainterState; handleCommonKeyDown: (e: {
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
  }) => void; generateBodyAiBlock: (b: EditableAiBlock) => Promise<void>; headingEffLevels: Map<string, number>; headingPrefixes: Map<string, string>; hiddenFileInput: any; hlTableId: string; imagePageRules: any; indexedSheets: SheetSeg<{ block: EditableBlock; idx: number }>[]; insertAiBlockAfter: (block: EditableBlock | null, idx: number | null) => void; insertCaptionAfter: (block: EditableBlock | null, idx: number | null, tag: '图' | '表') => void; insertDirectiveAfter: (block: EditableBlock | null, rawDirective: string) => void; insertDirectiveAfterRef: { current: (block: EditableBlock | null, rawDirective: string) => void }; insertDirectiveAtCaret: (b: EditableBlock | null, directive: string) => void; insertMenuIdx: number | null; insertParagraphAfter: (block: EditableBlock | null, idx: number | null) => void; insertParagraphAfterRef: { current: (block: EditableBlock | null, idx: number | null) => void }; insertParagraphBefore: (block: EditableBlock, idx: number) => void; isDocked: boolean; isSingleBlockMode: any; lastSelectionRef: { current: CachedTextSelection | null }; objIdRef: { current: { map: WeakMap<object, number>; seq: number } }; onBlockElMountChangeRef?: { current: (id: string, el: HTMLDivElement | null) => void }; openBlockContextMenu: (e: { preventDefault(): void; stopPropagation(): void; clientX: number; clientY: number }, b: EditableBlock, idx: number, opts?: { fromToolbarMore?: boolean }) => void; openBlockContextMenuRef: { current: (e: { preventDefault(): void; stopPropagation(): void; clientX: number; clientY: number }, b: EditableBlock, idx: number, opts?: { fromToolbarMore?: boolean }) => void }; openBlockPolish: (b: EditableParagraphBlock | EditableHeadingBlock | EditableCaptionBlock | EditableAiBlock, x: number, y: number, targetText: string, isPartial: boolean) => void; pasteParagraphMultiline: (idx: number, beforeMd: string, pastedText: string, afterMd: string) => void; pendingTableCell: { r: number; c: number } | null; pendingTableInitHeightsRef?: { current: { blockId: string; heights: number[] } | null }; polishBusy: boolean; polishTarget: {
    x: number
    y: number
    block: EditableParagraphBlock | EditableHeadingBlock | EditableCaptionBlock | EditableAiBlock
    selectedText: string
    isPartial?: boolean
  } | null; polishingBlockId: any; polishingBlockIdRef: { current: string }; props: RenderedBlockEditorProps; propsRef: { current: RenderedBlockEditorProps }; refreshFmtState: () => void; scheduleRefreshFmtState: () => void; registerCancelPendingRichTimer: (fn: (() => void) | null) => void; registerPendingRichFlush: (fn: (() => void) | null) => void; removeBlock: (block: EditableBlock) => void; removeBlockRef: { current: (block: EditableBlock) => void }; renderInBodyPortal: (node: unknown) => unknown; rootRef: { current: HTMLDivElement | null }; safeActiveIdx: any; sampleActiveTextBlockFormat: (b: EditableParagraphBlock | EditableHeadingBlock | EditableCaptionBlock | EditableAiBlock) => FormatPainterSample; savedColorRangeRef: { current: Range | null }; selBar: BlockEditorSelBarState | null; selectActiveIdx: (next: number | null, caretOffset?: number | null) => void; setActiveIdx: (value: (number | null) | ((prev: number | null) => number | null)) => void; setAiConfigOpenId: (value: (string | null) | ((prev: string | null) => string | null)) => void; setCommentTarget: (value: ({ x: number; y: number; selectedText: string } | null) | ((prev: { x: number; y: number; selectedText: string } | null) => { x: number; y: number; selectedText: string } | null)) => void; setCtxMenu: (value: ({
    x: number
    y: number
    block: EditableBlock
    idx: number
    selectedText: string
    rangeParts?: { beforeMd: string; selectedMd: string; afterMd: string } | null
    fromToolbarMore?: boolean
  } | null) | ((prev: {
    x: number
    y: number
    block: EditableBlock
    idx: number
    selectedText: string
    rangeParts?: { beforeMd: string; selectedMd: string; afterMd: string } | null
    fromToolbarMore?: boolean
  } | null) => {
    x: number
    y: number
    block: EditableBlock
    idx: number
    selectedText: string
    rangeParts?: { beforeMd: string; selectedMd: string; afterMd: string } | null
    fromToolbarMore?: boolean
  } | null)) => void; setInsertMenuIdx: (value: (number | null) | ((prev: number | null) => number | null)) => void; setPolishBusy: (value: (boolean) | ((prev: boolean) => boolean)) => void; setPolishTarget: (value: ({
    x: number
    y: number
    block: EditableParagraphBlock | EditableHeadingBlock | EditableCaptionBlock | EditableAiBlock
    selectedText: string
    isPartial?: boolean
  } | null) | ((prev: {
    x: number
    y: number
    block: EditableParagraphBlock | EditableHeadingBlock | EditableCaptionBlock | EditableAiBlock
    selectedText: string
    isPartial?: boolean
  } | null) => {
    x: number
    y: number
    block: EditableParagraphBlock | EditableHeadingBlock | EditableCaptionBlock | EditableAiBlock
    selectedText: string
    isPartial?: boolean
  } | null)) => void; snapshotRichCaret: () => void; snapshotSelectionForBlock: (blockId: string) => void; splitParagraphBlock: (idx: number, beforeMd: string, afterMd: string) => void; standaloneImageRuleByIdx: any; staticBlockCacheRef: { current: Map<string, {
    raw: string
    globalSig: string
    land: boolean
    effLv: number
    hPrefix: string
    capPrefix: string
    standaloneSig: string
    menuOpen: boolean
    isHlTable: boolean
    isFrozen: boolean
    isAiGen: boolean
    vnode: unknown
  }> }; syncActiveRichBaseline: (domMd: string, blockId: string) => void; triggerBlockPolish: (b: EditableParagraphBlock | EditableHeadingBlock | EditableCaptionBlock | EditableAiBlock, anchorEl?: HTMLElement | null) => void; triggerUpload: (target: BlockImageUploadTarget) => void; triggerUploadRef: { current: (target: BlockImageUploadTarget) => void }; updateBlock: (block: EditableBlock, nextMarkdown: string) => void; updateBlockRef: { current: (block: EditableBlock, nextMarkdown: string) => void }; useFixedBar: any; usePaperSheets: boolean; useRibbonPortal: boolean }): any {
  const { activateBlock, activateBlockRef, activeAiAnchorRef, activeIsTable, activeRichBaselineRef, activeRichRef, activeTaRef, activeTableCmdRef, addOrFocusFigureCaption, addOrFocusTableCaption, aiConfigOpenId, aiGeneratingId, applyCtxDirective, applyPainterToRichSelection, barClamp, barFlipBelow, baseHeadingDepth, bindBlockLongPress, blockElsRef, blockHeights, blockIsLandscape, blockVirtualWindow, blocks, blocksRef, captionPrefixes, clearSelectionTracking, commentTarget, ctxMenu, ctxMenuRef, deleteSelectedRange, effFormat, effectiveDeferInputMs, effectiveRevealedCount, fltBarRef, fmtState, formatPainter, generateBodyAiBlock, handleCommonKeyDown, headingEffLevels, headingPrefixes, hiddenFileInput, hlTableId, indexedSheets, insertAiBlockAfter, insertCaptionAfter, insertDirectiveAfter, insertDirectiveAfterRef, insertDirectiveAtCaret, insertMenuIdx, insertParagraphAfter, insertParagraphAfterRef, insertParagraphBefore, isDocked, isSingleBlockMode, lastSelectionRef, objIdRef, onBlockElMountChangeRef, openBlockContextMenu, openBlockContextMenuRef, openBlockPolish, pasteParagraphMultiline, pendingTableCell, pendingTableInitHeightsRef, polishBusy, polishTarget, polishingBlockId, polishingBlockIdRef, props, propsRef, refreshFmtState, scheduleRefreshFmtState, registerCancelPendingRichTimer, registerPendingRichFlush, removeBlock, removeBlockRef, renderInBodyPortal, rootRef, safeActiveIdx, sampleActiveTextBlockFormat, savedColorRangeRef, selBar, selectActiveIdx, setActiveIdx, setAiConfigOpenId, setCommentTarget, setCtxMenu, setInsertMenuIdx, setPolishBusy, setPolishTarget, snapshotRichCaret, snapshotSelectionForBlock, splitParagraphBlock, standaloneImageRuleByIdx, staticBlockCacheRef, syncActiveRichBaseline, triggerBlockPolish, triggerUpload, triggerUploadRef, updateBlock, updateBlockRef, useFixedBar, usePaperSheets, useRibbonPortal } = ctx
const bindBlockRef = (id: string) => (el: HTMLDivElement | null): void => {
    if (el != null) blockElsRef.current.set(id, el)
    else blockElsRef.current.delete(id)
    onBlockElMountChangeRef?.current(id, el)
  }
  const bindRichEditorRef = (blockId: string) => (el: HTMLDivElement | null): void => {
    activeRichRef.current = el
    if (el == null && activeRichBaselineRef.current?.blockId === blockId) {
      activeRichBaselineRef.current = null
    }
  }

  const effBasePaperSize = normalizeDocPaperSize(props.paperVisual?.initialPaperSize ?? effFormat?.page?.size)
  const effBaseOrientation = normalizeDocOrientation(props.paperVisual?.initialOrientation ?? effFormat?.page?.orientation)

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
    h('div', { className: 'sw-flt-drop-sep' }),
    h('button', {
      type: 'button',
      className: 'sw-be-btn',
      onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(),
      onClick: () => {
        if (b.kind === 'image') addOrFocusFigureCaption(idx)
        else insertCaptionAfter(b, idx, '图')
      },
    }, b.kind === 'image' ? '增加图注' : '插入图注'),
    h('button', {
      type: 'button',
      className: 'sw-be-btn',
      onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(),
      onClick: () => {
        if (b.kind === 'table') addOrFocusTableCaption(idx)
        else insertCaptionAfter(b, idx, '表')
      },
    }, b.kind === 'table' ? '增加表注' : '插入表注'),
    h('div', { className: 'sw-flt-drop-sep' }),
    h('button', {
      type: 'button',
      className: 'sw-be-btn',
      title: '在下方插入可配置的 AI段落（支持提示词、参考素材与一键生成）',
      onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(),
      onClick: () => { insertAiBlockAfter(b, idx) },
    }, '✨ AI段落'),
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

  const FONT_OPTIONS = WORD_ALL_FONT_OPTIONS
  const effHeadingLevelOf = (b: EditableHeadingBlock): number => (
    headingEffLevels.get(b.id) ?? resolveEffectiveHeadingLevel(b.level, baseHeadingDepth, b.text)
  )
  const defaultHeadingSizePt = (effLv: number): number => {
    const hs = effFormat?.headings?.find((x: { level: number; size: number }) => x.level === effLv)
      ?? effFormat?.headings?.[effLv - 1]
    return hs?.size ?? Math.max(12, 22 - (effLv - 1) * 2)
  }
  const allowedHeadingLevels = baseHeadingDepth <= 0
    ? [1, 2, 3, 4, 5, 6, 7, 8, 9]
    : (baseHeadingDepth >= 9
      ? [9]
      : Array.from({ length: 9 - baseHeadingDepth }, (_, i) => baseHeadingDepth + 1 + i))
  const BODY_BLOCK_TYPE_OPTIONS = [
    { value: 'para', label: '正文' },
    ...allowedHeadingLevels.map((lv, idx) => ({
      value: 'h' + String(lv),
      label: '标题 ' + String(lv),
      ...(baseHeadingDepth >= 9
        ? { subLabel: '已达9级上限' }
        : (baseHeadingDepth > 0 && idx === 0 ? { subLabel: '本节子标题' } : {})),
      group: '标题',
    })),
    { value: 'cap-fig', label: '图注', group: '题注' },
    { value: 'cap-tbl', label: '表注', group: '题注' },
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
      ...(lineSpacing != null ? { lineHeight: wordAutoLineHeightCss(lineSpacing, font ?? effFormat?.body.font) } : {}),
      ...(color != null && color !== '' ? { color } : {}),
    }
  }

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
      const targetLv = Math.max(1, Math.min(9, Number(nextType.slice(1)) || 1))
      const hashes = hashesForTargetHeadingLevel(targetLv, baseHeadingDepth)
      updateBlock(b, '#'.repeat(hashes) + ' ' + formatBlockWithStyle(single === '' ? '标题' : single, style))
    }
  }

  const readLiveRichMd = (fallback: string, singleLine = false, disallowDoubleNewline = false): string => {
    const el = activeRichRef.current
    if (el == null) return fallback
    const raw = domToInlineMd(el)
    if (singleLine) return raw.replace(/\r?\n/g, ' ')
    if (disallowDoubleNewline) return raw.replace(/\n(?:[ \t]*\n)+/g, '\n')
    return raw
  }

  const renderMoreBtn = (b: EditableBlock, idx: number): unknown => h('button', {
    key: 'bar-more',
    type: 'button',
    className: 'sw-be-btn sw-be-more-btn sw-tb-iconbtn',
    'aria-label': '更多块操作',
    title: '更多块操作',
    onMouseDown: (e: { preventDefault(): void }) => {
      e.preventDefault()
      snapshotRichCaret()
      snapshotSelectionForBlock(b.id)
    },
    onTouchStart: () => {
      snapshotRichCaret()
      snapshotSelectionForBlock(b.id)
    },
    onPointerDown: (e: { preventDefault(): void }) => {
      snapshotRichCaret()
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
  }, toolbarMoreDotsIconSvg(14))

  const renderCommentBtn = (
    b: EditableParagraphBlock | EditableHeadingBlock | EditableCaptionBlock | EditableAiBlock,
  ): unknown => {
    if (props.dir === '' || props.dir.startsWith('kb:')) return null
    const hasPartialSel = selBar != null
      && selBar.blockId === b.id
      && selBar.text.trim() !== ''
      && selBar.text.trim() !== b.text.trim()
    return h('button', {
      key: 'bar-comment',
      type: 'button',
      className: 'sw-be-btn sw-tb-cmt-btn',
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
    },
      toolbarCommentIconSvg(14),
      h('span', null, '批注'),
    )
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
        updateBlock(b, serializeParagraphBlock(nextText, nextStyle))
      }
      const hasPartialSel = selBar != null && selBar.blockId === b.id && selBar.text.trim() !== '' && selBar.text.trim() !== b.text.trim()
      return h('div', { ref: useFixedBar ? undefined : fltBarRef, className: barCls, style: barStyle, role: 'toolbar', 'aria-label': '段落编辑工具条' },
        ...renderUnifiedTextFormatControls({
          blockType: {
            value: 'para',
            options: BODY_BLOCK_TYPE_OPTIONS,
            onChange: (t) => convertBlockType(b, readLiveRichMd(b.text, false, true), t, { font: b.font, align: b.align }),
          },
          font: {
            value: b.font ?? '',
            defaultLabel: '跟随格式',
            options: FONT_OPTIONS,
            title: '块级字体覆盖（同时生效于直编、预览与 Word 出稿）',
            onChange: (font) => savePara(readLiveRichMd(b.text, false, true), { ...curStyle, font }),
          },
          fontSize: {
            value: b.size,
            defaultSizePt: curStyle.size ?? effFormat?.body.size ?? 12,
            onChange: (size) => savePara(readLiveRichMd(b.text, false, true), { ...curStyle, size }),
          },
          inline: {
            boldActive: fmtState.bold,
            italicActive: fmtState.italic,
            underlineActive: fmtState.underline,
            strikeActive: fmtState.strike,
            onToggleBold: () => applyRichCmd('bold', (nextMd) => savePara(nextMd), false),
            onToggleItalic: () => applyRichCmd('italic', (nextMd) => savePara(nextMd), false),
            onToggleUnderline: () => applyRichCmd('underline', (nextMd) => savePara(nextMd), false),
            onToggleStrike: () => applyRichCmd('strikeThrough', (nextMd) => savePara(nextMd), false),
            color: fmtState.color,
            colorTitle: '选中文字颜色',
            onBeforeOpenColor: saveRichColorSelection,
            onSelectColor: (hex) => applyRichColor(hex, (nextMd) => savePara(nextMd), false),
            onClearColor: () => applyRichColor(null, (nextMd) => savePara(nextMd), false),
          },
          formatPainter: {
            compact: !useRibbonPortal,
            onSample: () => sampleActiveTextBlockFormat(b),
            toast: props.toast,
          },
          align: {
            value: b.align,
            toggleOff: true,
            justifyValue: 'justify',
            onChange: (align) => savePara(readLiveRichMd(b.text, false, true), { ...curStyle, align: align as BlockTextAlign | undefined }),
          },
          firstLineIndent: {
            value: b.firstLineIndent,
            defaultChars: effFormat?.body.firstLineIndent ?? 0,
            onChange: (firstLineIndent) => savePara(readLiveRichMd(b.text, false, true), { ...curStyle, firstLineIndent }),
          },
          lineSpacing: {
            value: b.lineSpacing,
            onChange: (lineSpacing) => savePara(readLiveRichMd(b.text, false, true), { ...curStyle, lineSpacing }),
          },
          clearFormat: {
            title: '清除格式（Ctrl+\\，清除行内格式并重置块级样式为跟随格式）',
            onClick: () => clearRichFormatting(
              (nextMd) => savePara(nextMd),
              false,
              (plainMd) => savePara(plainMd, { font: undefined, size: undefined, align: undefined, firstLineIndent: undefined, lineSpacing: undefined, color: undefined }),
            ),
          },
          insertSlot: renderBarInsertDrop(b, idx, true, true),
          polish: {
            disabled: polishTarget != null,
            title: hasPartialSel ? 'AI 润色选中文字（' + String(selBar!.text.trim().length) + ' 字）' : 'AI 润色当前整段',
            onPrepareSelection: () => snapshotSelectionForBlock(b.id),
            onClick: (btnEl) => triggerBlockPolish(b, btnEl),
          },
          extraSlots: [renderCommentBtn(b)],
          moreSlot: renderMoreBtn(b, idx),
        }),
      )
    }
    if (b.kind === 'heading') {
      const effLv = effHeadingLevelOf(b)
      const curHStyle = { font: b.font, size: b.size, align: b.align, lineSpacing: b.lineSpacing, color: b.color }
      const saveHeading = (nextMd: string, nextStyle = curHStyle): void => {
        updateBlock(b, '#'.repeat(b.level) + ' ' + formatBlockWithStyle(nextMd.replace(/\r?\n/g, ' '), nextStyle))
      }
      const hasPartialSel = selBar != null && selBar.blockId === b.id && selBar.text.trim() !== '' && selBar.text.trim() !== b.text.trim()
      return h('div', { ref: useFixedBar ? undefined : fltBarRef, className: barCls, style: barStyle, role: 'toolbar', 'aria-label': '标题编辑工具条' },
        ...renderUnifiedTextFormatControls({
          blockType: {
            value: 'h' + String(effLv),
            options: BODY_BLOCK_TYPE_OPTIONS,
            onChange: (t) => convertBlockType(b, readLiveRichMd(b.text, true), t, { font: b.font, align: b.align }),
          },
          font: {
            value: b.font ?? '',
            defaultLabel: '跟随格式',
            options: FONT_OPTIONS,
            title: '块级字体覆盖（同时生效于直编、预览与 Word 出稿）',
            onChange: (font) => saveHeading(readLiveRichMd(b.text, true), { ...curHStyle, font }),
          },
          fontSize: {
            value: b.size,
            defaultSizePt: curHStyle.size ?? defaultHeadingSizePt(effLv),
            onChange: (size) => saveHeading(readLiveRichMd(b.text, true), { ...curHStyle, size }),
          },
          inline: {
            boldActive: fmtState.bold,
            italicActive: fmtState.italic,
            underlineActive: fmtState.underline,
            strikeActive: fmtState.strike,
            onToggleBold: () => applyRichCmd('bold', (nextMd) => saveHeading(nextMd), true),
            onToggleItalic: () => applyRichCmd('italic', (nextMd) => saveHeading(nextMd), true),
            onToggleUnderline: () => applyRichCmd('underline', (nextMd) => saveHeading(nextMd), true),
            onToggleStrike: () => applyRichCmd('strikeThrough', (nextMd) => saveHeading(nextMd), true),
            color: fmtState.color,
            colorTitle: '选中文字颜色',
            onBeforeOpenColor: saveRichColorSelection,
            onSelectColor: (hex) => applyRichColor(hex, (nextMd) => saveHeading(nextMd), true),
            onClearColor: () => applyRichColor(null, (nextMd) => saveHeading(nextMd), true),
          },
          formatPainter: {
            compact: !useRibbonPortal,
            onSample: () => sampleActiveTextBlockFormat(b),
            toast: props.toast,
          },
          align: {
            value: b.align,
            toggleOff: true,
            justifyValue: 'justify',
            onChange: (align) => saveHeading(readLiveRichMd(b.text, true), { ...curHStyle, align: align as BlockTextAlign | undefined }),
          },
          lineSpacing: {
            value: b.lineSpacing,
            onChange: (lineSpacing) => saveHeading(readLiveRichMd(b.text, true), { ...curHStyle, lineSpacing }),
          },
          clearFormat: {
            title: '清除格式（Ctrl+\\）',
            onClick: () => clearRichFormatting(
              (nextMd) => saveHeading(nextMd),
              true,
              (plainMd) => saveHeading(plainMd, { font: undefined, size: undefined, align: undefined, lineSpacing: undefined, color: undefined }),
            ),
          },
          insertSlot: renderBarInsertDrop(b, idx, true, true),
          polish: {
            disabled: polishTarget != null,
            title: hasPartialSel ? 'AI 润色选中文字（' + String(selBar!.text.trim().length) + ' 字）' : 'AI 润色当前标题',
            onPrepareSelection: () => snapshotSelectionForBlock(b.id),
            onClick: (btnEl) => triggerBlockPolish(b, btnEl),
          },
          extraSlots: [renderCommentBtn(b)],
          moreSlot: renderMoreBtn(b, idx),
        }),
      )
    }
    if (b.kind === 'caption') {
      const saveCaption = (nextMd: string): void => {
        updateBlock(b, '〖' + b.tag + '〗' + nextMd.replace(/\r?\n/g, ' ') + '〖/' + b.tag + '〗')
      }
      return h('div', { ref: useFixedBar ? undefined : fltBarRef, className: barCls, style: barStyle, role: 'toolbar', 'aria-label': '题注编辑工具条' },
        ...renderUnifiedTextFormatControls({
          blockType: {
            value: b.tag === '图' ? 'cap-fig' : 'cap-tbl',
            options: BODY_BLOCK_TYPE_OPTIONS,
            onChange: (t) => convertBlockType(b, readLiveRichMd(b.text, true), t),
          },
          inline: {
            boldActive: fmtState.bold,
            italicActive: fmtState.italic,
            underlineActive: fmtState.underline,
            strikeActive: fmtState.strike,
            onToggleBold: () => applyRichCmd('bold', saveCaption, true),
            onToggleItalic: () => applyRichCmd('italic', saveCaption, true),
            onToggleUnderline: () => applyRichCmd('underline', saveCaption, true),
            onToggleStrike: () => applyRichCmd('strikeThrough', saveCaption, true),
            color: fmtState.color,
            colorTitle: '选中文字颜色',
            onBeforeOpenColor: saveRichColorSelection,
            onSelectColor: (hex) => applyRichColor(hex, saveCaption, true),
            onClearColor: () => applyRichColor(null, saveCaption, true),
          },
          formatPainter: {
            compact: !useRibbonPortal,
            onSample: () => sampleActiveTextBlockFormat(b),
            toast: props.toast,
          },
          clearFormat: {
            title: '清除格式（Ctrl+\\）',
            onClick: () => clearRichFormatting(saveCaption, true),
          },
          insertSlot: renderBarInsertDrop(b, idx, true, false),
          polish: {
            disabled: polishTarget != null,
            title: 'AI 润色当前题注',
            onPrepareSelection: () => snapshotSelectionForBlock(b.id),
            onClick: (btnEl) => triggerBlockPolish(b, btnEl),
          },
          extraSlots: [renderCommentBtn(b)],
          moreSlot: renderMoreBtn(b, idx),
        }),
      )
    }
    if (b.kind === 'ai') {
      const saveAi = (patch: Partial<EditableAiBlock>): void => {
        const latestText = 'text' in patch ? patch.text : (b.text.trim() !== '' ? readLiveRichMd(b.text, false) : b.text)
        updateBlock(b, serializeBodyAiBlock({ ...b, ...patch, ...(latestText !== undefined ? { text: latestText } : {}) }))
      }
      const configOpen = aiConfigOpenId === b.id
      const generating = aiGeneratingId === b.id
      const hasGenerated = b.text.trim() !== ''
      return h('div', { ref: useFixedBar ? undefined : fltBarRef, className: barCls, style: barStyle, role: 'toolbar', 'aria-label': 'AI段落编辑工具条' },
        ...renderUnifiedTextFormatControls({
          font: {
            value: b.font ?? '',
            defaultLabel: '跟随格式',
            options: FONT_OPTIONS,
            title: '块级字体覆盖',
            onChange: (font) => saveAi({ font }),
          },
          fontSize: {
            value: b.size,
            defaultSizePt: b.size ?? effFormat?.body.size ?? 12,
            onChange: (size) => saveAi({ size }),
          },
          inline: {
            boldActive: fmtState.bold,
            italicActive: fmtState.italic,
            underlineActive: fmtState.underline,
            strikeActive: fmtState.strike,
            onToggleBold: () => applyRichCmd('bold', (nextMd) => saveAi({ text: nextMd }), false),
            onToggleItalic: () => applyRichCmd('italic', (nextMd) => saveAi({ text: nextMd }), false),
            onToggleUnderline: () => applyRichCmd('underline', (nextMd) => saveAi({ text: nextMd }), false),
            onToggleStrike: () => applyRichCmd('strikeThrough', (nextMd) => saveAi({ text: nextMd }), false),
            color: fmtState.color,
            colorTitle: '选中文字颜色',
            onBeforeOpenColor: saveRichColorSelection,
            onSelectColor: (hex) => applyRichColor(hex, (nextMd) => saveAi({ text: nextMd }), false),
            onClearColor: () => applyRichColor(null, (nextMd) => saveAi({ text: nextMd }), false),
          },
          formatPainter: {
            compact: !useRibbonPortal,
            onSample: () => sampleActiveTextBlockFormat(b),
            toast: props.toast,
          },
          align: {
            value: b.align,
            toggleOff: true,
            justifyValue: 'justify',
            onChange: (align) => saveAi({ align: align as BlockTextAlign | undefined }),
          },
          firstLineIndent: {
            value: b.firstLineIndent,
            defaultChars: effFormat?.body.firstLineIndent ?? 0,
            onChange: (firstLineIndent) => saveAi({ firstLineIndent }),
          },
          lineSpacing: {
            value: b.lineSpacing,
            onChange: (lineSpacing) => saveAi({ lineSpacing }),
          },
          clearFormat: {
            title: '清除格式',
            onClick: () => clearRichFormatting(
              (nextMd) => saveAi({ text: nextMd }),
              false,
              (plainMd) => saveAi({ text: plainMd, font: undefined, size: undefined, align: undefined, firstLineIndent: undefined, lineSpacing: undefined, color: undefined }),
            ),
          },
          insertSlot: renderBarInsertDrop(b, idx, true, true),
          polish: hasGenerated
            ? {
              disabled: polishTarget != null,
              title: 'AI 润色当前已生成正文',
              onPrepareSelection: () => snapshotSelectionForBlock(b.id),
              onClick: (btnEl) => triggerBlockPolish(b, btnEl),
            }
            : undefined,
          extraSlots: [
            h('button', {
              key: 'ai-cfg',
              type: 'button',
              'data-sw-ai-cfg-trigger': '1',
              className: 'sw-be-btn sw-cov-ai-cfgbtn' + (configOpen ? ' on' : ''),
              title: configOpen ? '收起 AI段落配置' : '打开 AI段落配置（提示词与参考素材）',
              onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(),
              onClick: () => setAiConfigOpenId((prev) => (prev === b.id ? null : b.id)),
            }, '✨ AI段落配置'),
            h('button', {
              key: 'ai-regen',
              type: 'button',
              className: 'sw-be-btn',
              disabled: generating,
              style: { display: 'inline-flex', alignItems: 'center', gap: '4px' },
              title: hasGenerated ? '按当前提示词与参考素材重新生成本块正文' : '立即按配置生成本块正文',
              onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(),
              onClick: () => { void generateBodyAiBlock(b) },
            },
              generating ? h('span', { className: 'sw-spin' }) : null,
              generating ? '生成中…' : (hasGenerated ? '重新生成' : '立即生成'),
            ),
            renderCommentBtn(b),
          ],
          moreSlot: renderMoreBtn(b, idx),
        }),
      )
    }
    if (b.kind === 'image') {
      const src = contentMediaUrl(props.dir, b.path, props.rev)
      const openable = !/^https?:/i.test(b.path) && props.dir !== ''
      const figCapIdx = findAdjacentFigureCaptionIdx(blocks, idx)
      const hasFigCap = figCapIdx >= 0
      const figCapBlock = figCapIdx >= 0 ? blocks[figCapIdx] : null
      const figCapTitle = figCapBlock?.kind === 'caption'
        ? stripInlineFormatMd(figCapBlock.text).trim()
        : (b.alt ?? '').trim()
      const isSvgImg = /\.svg$/i.test(b.path)
      const updateImg = (patch: { width?: number; align?: 'left' | 'center' | 'right'; rotate?: 0 | 90 | 180 | 270 }): void => {
        const nextW = 'width' in patch ? patch.width : b.width
        const nextAl = 'align' in patch ? patch.align : b.align
        const nextRot = 'rotate' in patch ? patch.rotate : b.rotate
        updateBlock(b, formatImageBlock(b.alt, b.path, { width: nextW, align: nextAl, rotate: nextRot }))
      }
      return h('div', { className: barCls, role: 'toolbar', 'aria-label': '图片编辑工具条' },
        ...renderUnifiedImageFormatControls({
          width: {
            value: b.width,
            maxCm: blockIsLandscape[idx] ? 24 : 16,
            presets: [4, 8, 14],
            onChange: (nextW) => updateImg({ width: nextW }),
          },
          align: {
            value: b.align ?? (effFormat?.image?.align ?? 'center'),
            onChange: (nextAl) => updateImg({ align: nextAl }),
          },
          caption: {
            hasCaption: hasFigCap,
            onClick: () => addOrFocusFigureCaption(idx),
          },
          rotate: {
            value: (b.rotate ?? 0) as 0 | 90 | 180 | 270,
            onChange: (nextRot) => updateImg({ rotate: nextRot }),
          },
          replace: {
            busy: props.imgBusy === true,
            title: '替换图片（当前路径：' + b.path + '）',
            onClick: () => triggerUpload({ mode: 'replace', block: b }),
          },
          onEditSvg: openable && props.onEditSvg != null && isSvgImg
            ? () => props.onEditSvg?.(b.path)
            : undefined,
          download: openable
            ? {
              label: isSvgImg ? '下载 SVG' : '下载',
              title: isSvgImg ? '下载 SVG 原图到本地' : '下载图片到本地',
              onClick: () => {
                const fileName = suggestMediaDownloadFilename(b.path, figCapTitle)
                triggerFileDownload(buildMediaDownloadUrl(props.dir, b.path, figCapTitle), fileName)
              },
            }
            : undefined,
          onBackfill: openable && props.onBackfill != null
            ? () => props.onBackfill?.(b.path, null)
            : undefined,
          preview: props.onPreview != null
            ? {
              title: '查看大图（路径：' + b.path + '）',
              onClick: () => props.onPreview?.(src),
            }
            : undefined,
          insertSlot: renderBarInsertDrop(b, idx, true, true),
          moreSlot: renderMoreBtn(b, idx),
          onDelete: () => removeBlock(b),
        }),
      )
    }
    if (b.kind === 'code') {
      return h('div', { className: barCls, role: 'toolbar', 'aria-label': '代码块编辑工具条' },
        h('span', { className: 'sw-be-lbl' }, '代码' + (b.lang !== '' ? ' · ' + b.lang : '')),
        h('span', { className: 'sw-be-sep' }),
        renderBarInsertDrop(b, idx, true, false),
        h('span', { className: 'sw-be-sep' }),
        renderMoreBtn(b, idx),
        h('button', { type: 'button', className: 'sw-be-btn danger', onClick: () => removeBlock(b) }, '删除'),
      )
    }
    if (b.kind === 'pendingTip') {
      return h('div', { className: barCls, role: 'toolbar', 'aria-label': '待确认提示编辑工具条' },
        h('span', { className: 'sw-be-tip-badge' }, '【待确认】不进合稿'),
        h('span', { className: 'sw-be-sep' }),
        renderBarInsertDrop(b, idx, false, false),
        h('span', { className: 'sw-be-sep' }),
        renderMoreBtn(b, idx),
        h('button', { type: 'button', className: 'sw-be-btn danger', onClick: () => removeBlock(b) }, '删除'),
      )
    }
    return h('div', { className: barCls, role: 'toolbar', 'aria-label': '表格编辑工具条' },
      h('span', { className: 'sw-be-lbl' }, '表格编辑中（使用表内工具调整行列/对齐）'),
      h('span', { className: 'sw-grow' }),
      renderMoreBtn(b, idx),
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

  const renderActiveEditor = (b: EditableBlock, idx: number): unknown => {
    // 1. 段落就地富文本编辑（所见即所得 contentEditable，紧凑工具栏含类型/字体/对齐/B·I·U·S）
    if (b.kind === 'paragraph') {
      const curStyle = { font: b.font, size: b.size, align: b.align, firstLineIndent: b.firstLineIndent, lineSpacing: b.lineSpacing, color: b.color }
      const savePara = (nextText: string, nextStyle = curStyle): void => {
        updateBlock(b, serializeParagraphBlock(nextText, nextStyle))
      }
      const baseParaStyle = props.bodyStyleOverride != null
        ? { ...(bodyParaStyleOf(effFormat) ?? {}), ...props.bodyStyleOverride }
        : bodyParaStyleOf(effFormat)
      const pStyle = mergeBlockStyle(baseParaStyle, b.font, b.align, b.firstLineIndent, b.size, b.lineSpacing, b.color)
      const isFrozen = polishingBlockId === b.id
      return h('div', {
        className: 'sw-be-item active' + (isFrozen ? ' sw-be-frozen' : ''),
        'data-be-block-id': b.id,
        key: b.id,
        ref: bindBlockRef(b.id),
        onMouseUp: () => { if (!isFrozen) applyPainterToRichSelection(b) },
      },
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
            disallowDoubleNewline: true,
            deferInputMs: effectiveDeferInputMs,
            className: 'sw-be-rich sw-md-p',
            style: pStyle,
            placeholder: '输入段落内容',
            editorRef: bindRichEditorRef(b.id),
            onBaselineSync: syncActiveRichBaseline,
            onBeforeBlur: snapshotRichCaret,
            registerFlushPending: registerPendingRichFlush,
            registerCancelPending: registerCancelPendingRichTimer,
            onChangeMd: (nextMd) => { if (!isFrozen) savePara(nextMd) },
            onSplitAtCaret: (beforeMd, afterMd) => { if (!isFrozen) splitParagraphBlock(idx, beforeMd, afterMd) },
            onPasteMultiline: (beforeMd, pastedText, afterMd) => { if (!isFrozen) pasteParagraphMultiline(idx, beforeMd, pastedText, afterMd) },
            onKeyDown: handleCommonKeyDown,
            onSelectionSync: scheduleRefreshFmtState,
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
      const effLv = effHeadingLevelOf(b)
      const hStyle = mergeBlockStyle(headingStyleOf(effFormat, effLv), b.font, b.align, undefined, b.size, b.lineSpacing, b.color)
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
      return h('div', {
        className: 'sw-be-item active' + (isFrozen ? ' sw-be-frozen' : ''),
        'data-be-block-id': b.id,
        key: b.id,
        ref: bindBlockRef(b.id),
        onMouseUp: () => { if (!isFrozen) applyPainterToRichSelection(b) },
      },
        useFixedBar ? null : renderBlockToolbar(b, idx),
        h('div', { className: 'sw-be-hrow', style: hRowStyle },
          hPrefix !== '' ? h('span', { className: 'sw-md-h', 'data-be-prefix': 'true', style: { ...hInnerStyle, whiteSpace: 'nowrap', flex: 'none' } }, hPrefix) : null,
          isFrozen && polishTarget != null
            ? h('div', {
              className: 'sw-be-rich sw-md-h sw-md-h' + String(Math.min(6, effLv)),
              style: hInnerStyle,
              contentEditable: false,
            }, renderPolishLockedRich(b.text, polishTarget.selectedText, b.id))
            : h(RichInlineEditable, {
              blockKey: b.id,
              initialMd: b.text,
              singleLine: true,
              deferInputMs: effectiveDeferInputMs,
              className: 'sw-be-rich sw-md-h sw-md-h' + String(Math.min(6, effLv)),
              style: hInnerStyle,
              placeholder: '输入标题文字',
              editorRef: bindRichEditorRef(b.id),
              onBaselineSync: syncActiveRichBaseline,
              onBeforeBlur: snapshotRichCaret,
              registerFlushPending: registerPendingRichFlush,
              registerCancelPending: registerCancelPendingRichTimer,
              onChangeMd: (nextMd) => saveHeading(nextMd),
              onKeyDown: handleCommonKeyDown,
              onSelectionSync: scheduleRefreshFmtState,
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
                const basePt = b.size ?? defaultHeadingSizePt(effLv)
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
      return h('div', {
        className: 'sw-be-item active' + (isFrozen ? ' sw-be-frozen' : ''),
        'data-be-block-id': b.id,
        key: b.id,
        ref: bindBlockRef(b.id),
        onMouseUp: () => { if (!isFrozen) applyPainterToRichSelection(b) },
      },
        useFixedBar ? null : renderBlockToolbar(b, idx),
        h('div', { className: 'sw-be-capwrap' },
          capPrefix !== '' ? h('span', { className: 'sw-md-cap', 'data-be-prefix': 'true', style: { ...captionStyleOf(effFormat, b.tag), whiteSpace: 'nowrap', userSelect: 'none' } }, capPrefix) : null,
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
              deferInputMs: effectiveDeferInputMs,
              className: 'sw-be-rich sw-md-cap',
              style: captionStyleOf(effFormat, b.tag),
              placeholder: '输入题注文字',
              editorRef: bindRichEditorRef(b.id),
              onBaselineSync: syncActiveRichBaseline,
              onBeforeBlur: snapshotRichCaret,
              registerFlushPending: registerPendingRichFlush,
              registerCancelPending: registerCancelPendingRichTimer,
              onChangeMd: saveCaption,
              onKeyDown: handleCommonKeyDown,
              onSelectionSync: scheduleRefreshFmtState,
              onClearFormat: () => {
                if (isFrozen) return
                clearRichFormatting(saveCaption, true)
              },
            }),
        ),
      )
    }

    // 3.5 AI 生成块就地编辑
    if (b.kind === 'ai') {
      const baseParaStyle = props.bodyStyleOverride != null
        ? { ...(bodyParaStyleOf(effFormat) ?? {}), ...props.bodyStyleOverride }
        : bodyParaStyleOf(effFormat)
      const aiStyle = mergeBlockStyle(baseParaStyle, b.font, b.align, b.firstLineIndent, b.size, b.lineSpacing, b.color)
      const configOpen = aiConfigOpenId === b.id
      const generating = aiGeneratingId === b.id
      const hasGenerated = b.text.trim() !== ''
      const saveAi = (patch: Partial<EditableAiBlock>): void => {
        const latestText = 'text' in patch ? patch.text : (b.text.trim() !== '' ? readLiveRichMd(b.text, false) : b.text)
        updateBlock(b, serializeBodyAiBlock({ ...b, ...patch, ...(latestText !== undefined ? { text: latestText } : {}) }))
      }
      const cfgBadge = h('button', {
        type: 'button',
        'data-sw-ai-cfg-trigger': '1',
        className: 'sw-cov-ai-badge' + (generating ? ' busy' : '') + (configOpen ? ' on' : ''),
        title: configOpen ? '收起 AI段落配置' : '打开 AI段落配置（提示词与参考素材）',
        onMouseDown: (e: { preventDefault(): void; stopPropagation(): void }) => { e.preventDefault(); e.stopPropagation() },
        onClick: (e: { stopPropagation(): void }) => {
          e.stopPropagation()
          setAiConfigOpenId((prev) => (prev === b.id ? null : b.id))
        },
      },
        generating ? h('span', { className: 'sw-spin' }) : null,
        generating ? 'AI 生成中…' : '✨ AI段落配置',
      )
      const popover = h(AiBlockConfigPopover, {
        open: configOpen,
        anchorRef: activeAiAnchorRef,
        blockName: b.aiKey,
        prompt: b.prompt,
        deps: b.deps,
        chapters: props.chapters,
        generating,
        hasGeneratedText: hasGenerated,
        repositionDeps: [b.id, idx],
        onChangeBlockName: (nextName) => saveAi({ aiKey: nextName }),
        onChangePrompt: (nextPrompt) => saveAi({ prompt: nextPrompt }),
        onChangeDeps: (nextDeps) => saveAi({ deps: nextDeps }),
        onGenerate: () => { void generateBodyAiBlock(b) },
        onDelete: () => { setAiConfigOpenId(null); removeBlock(b) },
        onClose: () => setAiConfigOpenId(null),
      })
      return h('div', {
        className: 'sw-be-item active sw-cov-ai-wrap' + (hasGenerated ? ' sw-cov-ai-rendered' : ''),
        'data-be-block-id': b.id,
        key: b.id,
        ref: (el: HTMLDivElement | null) => {
          bindBlockRef(b.id)(el)
          activeAiAnchorRef.current = el
        },
      },
        useFixedBar ? null : renderBlockToolbar(b, idx),
        hasGenerated ? cfgBadge : null,
        hasGenerated
          ? h(RichInlineEditable, {
            blockKey: b.id,
            initialMd: b.text,
            deferInputMs: effectiveDeferInputMs,
            className: 'sw-be-rich sw-md-p',
            style: aiStyle,
            placeholder: '输入正文内容',
            editorRef: bindRichEditorRef(b.id),
            onBaselineSync: syncActiveRichBaseline,
            onBeforeBlur: snapshotRichCaret,
            registerFlushPending: registerPendingRichFlush,
            registerCancelPending: registerCancelPendingRichTimer,
            onChangeMd: (nextMd) => saveAi({ text: nextMd }),
            onSelectionSync: scheduleRefreshFmtState,
            onKeyDown: handleCommonKeyDown,
          })
          : h('div', {
            className: 'sw-cov-ai-placeholder active',
            'data-sw-ai-cfg-trigger': '1',
            title: '点击配置提示词并生成正文',
            onClick: (e: { stopPropagation(): void }) => {
              e.stopPropagation()
              setAiConfigOpenId((prev) => (prev === b.id ? null : b.id))
            },
          },
            h('span', { className: 'sw-cov-ai-ph-key' }, '✨ {{AI段落：' + b.aiKey + '}}'),
            generating
              ? h('span', { className: 'sw-cov-ai-ph-hint' }, h('span', { className: 'sw-spin' }), 'AI 生成中…')
              : h('span', { className: 'sw-cov-ai-ph-hint' }, '点击配置提示词并生成'),
          ),
        popover,
      )
    }

    // 4. 图片就地编辑
    if (b.kind === 'image') {
      const src = contentMediaUrl(props.dir, b.path, props.rev)
      const isSvgEditable = !/^https?:/i.test(b.path) && props.dir !== '' && props.onEditSvg != null && /\.svg$/i.test(b.path)
      const previewCtx = props.imagePreviewContext
      const standaloneRule = standaloneImageRuleByIdx.get(idx) as DocFormatImagePageRule | undefined
      const isStandaloneRuleImg = previewCtx?.standaloneImage ?? (standaloneRule != null)
      const rulePaperSize = previewCtx?.paperSize ?? standaloneRule?.size ?? effBasePaperSize
      const ruleOrientation = previewCtx?.orientation ?? standaloneRule?.orientation ?? (blockIsLandscape[idx] ? 'landscape' : effBaseOrientation)
      const mTopPx = Math.round((effFormat?.page?.margins?.top ?? 2.54) * DOC_METRICS_CM_TO_PX)
      const mBotPx = Math.round((effFormat?.page?.margins?.bottom ?? 2.54) * DOC_METRICS_CM_TO_PX)
      const standaloneMaxHPx = isStandaloneRuleImg
        ? (previewCtx?.maxHeightPx != null && previewCtx.maxHeightPx > 0
          ? previewCtx.maxHeightPx
          : computeStandaloneImageMaxHeightPx(rulePaperSize, ruleOrientation, mTopPx, mBotPx, findAdjacentFigureCaptionIdx(blocks, idx) >= 0))
        : 0
      const fmtImg = !isStandaloneRuleImg && effFormat != null
        ? resolveFormatImageStyle(effFormat.image, { landscape: ruleOrientation === 'landscape', paperSize: rulePaperSize })
        : null
      const effMaxHeightPx = previewCtx?.maxHeightPx != null && previewCtx.maxHeightPx > 0
        ? previewCtx.maxHeightPx
        : (isStandaloneRuleImg ? standaloneMaxHPx : (fmtImg?.maxHeightPx ?? null))
      const effAlign = b.align ?? previewCtx?.align ?? fmtImg?.align ?? 'center'
      const maxImgCm = previewCtx?.maxWidthCm != null && previewCtx.maxWidthCm > 0
        ? previewCtx.maxWidthCm
        : (rulePaperSize === 'A3'
          ? (ruleOrientation === 'landscape' ? 38 : 26)
          : (ruleOrientation === 'landscape' ? 24 : 16))
      const defaultWidthPct = isStandaloneRuleImg
        ? 100
        : (previewCtx?.widthPct ?? fmtImg?.widthPct ?? 100)
      const baseBoxInput = {
        defaultWidthPct,
        maxHeightPx: effMaxHeightPx,
        maxWidthCm: maxImgCm,
        align: effAlign,
        standaloneImage: isStandaloneRuleImg,
        embedInFigure: previewCtx?.embedInFigure === true,
      }
      const baseMetrics = resolveActiveImageBoxMetrics({
        ...baseBoxInput,
        explicitWidthCm: b.width,
      })
      return h('div', { className: 'sw-be-item active', 'data-be-block-id': b.id, key: b.id, ref: bindBlockRef(b.id) },
        useFixedBar ? null : renderBlockToolbar(b, idx),
        h('figure', {
          className: 'sw-md-fig',
          style: {
            textAlign: baseMetrics.align,
            alignItems: baseMetrics.alignItems,
            ...(baseMetrics.zeroFigureMargin ? { margin: 0 } : {}),
          },
        },
          h(ResizableImageFrame, {
            enabled: true,
            align: baseMetrics.align,
            currentWidthCm: b.width,
            defaultWidthPct: baseMetrics.defaultWidthPct,
            maxWidthCm: baseMetrics.maxWidthCm,
            onCommitWidthCm: (nextCm) => {
              updateBlock(b, formatImageBlock(b.alt, b.path, { width: nextCm, align: b.align, rotate: b.rotate }))
            },
            renderImage: (liveWidthCm) => {
              const curMetrics = resolveActiveImageBoxMetrics({
                ...baseBoxInput,
                explicitWidthCm: liveWidthCm ?? b.width,
              })
              return h(RotatedImage, {
                className: 'sw-md-img',
                src,
                alt: b.alt,
                rotate: b.rotate,
                loading: 'lazy',
                title: isSvgEditable ? '双击编辑 SVG' : undefined,
                style: {
                  width: curMetrics.imgWidth,
                  maxWidth: curMetrics.imgMaxWidth,
                  height: 'auto',
                  ...(curMetrics.imgMaxHeight != null ? { maxHeight: curMetrics.imgMaxHeight } : {}),
                  objectFit: 'contain',
                  display: 'block',
                  margin: '0 auto',
                  ...(isSvgEditable ? { cursor: 'pointer' } : {}),
                },
                onClick: !isSvgEditable && props.onPreview != null ? () => props.onPreview?.(src) : undefined,
                onDoubleClick: isSvgEditable
                  ? (e: { stopPropagation(): void }) => { e.stopPropagation(); props.onEditSvg?.(b.path) }
                  : undefined,
                onError: isWordNativeVectorPath(b.path)
                  ? (e: { currentTarget: HTMLImageElement }) => {
                    const img = e.currentTarget
                    img.style.display = 'none'
                    const host = img.parentElement
                    const box = img.closest('.sw-md-fig') ?? host
                    if (host == null || box == null || box.querySelector('.sw-md-img-vector') != null) return
                    const tip = document.createElement('div')
                    tip.className = 'sw-md-img-vector'
                    tip.textContent = wordVectorFallbackText(b.path)
                    host.insertBefore(tip, img.nextSibling)
                  }
                  : undefined,
              })
            },
          }),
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
            const normVal = e.target.value.replace(/\r\n/g, '\n')
            if (normVal === b.text.replace(/\r\n/g, '\n')) return
            const bodyWithEol = eol === '\r\n' ? normVal.replace(/\n/g, '\r\n') : normVal
            updateBlock(b, openLine + eol + bodyWithEol + eol + b.fence)
          },
          onKeyDown: handleCommonKeyDown,
        }),
      )
    }

    // 6. 【待确认】提示块就地编辑（绝不静默丢弃；合稿预览 hidePendingTips=true 时不渲染、不可编辑）
    if (b.kind === 'pendingTip') {
      if (props.hidePendingTips === true) return null
      return h('div', { className: 'sw-be-item active sw-be-tip-active', 'data-be-block-id': b.id, key: b.id, ref: bindBlockRef(b.id) },
        useFixedBar ? null : renderBlockToolbar(b, idx),
        h('textarea', {
          ref: activeTaRef,
          className: 'sw-be-ta sw-be-tip-ta',
          rows: 1,
          value: b.text,
          onChange: (e: { target: HTMLTextAreaElement }) => {
            autoResizeTextarea(e.target)
            const normVal = e.target.value.replace(/\r\n/g, '\n')
            if (normVal === b.raw.replace(/\r\n/g, '\n')) return
            const eol = props.value.includes('\r\n') ? '\r\n' : '\n'
            updateBlock(b, eol === '\r\n' ? normVal.replace(/\n/g, '\r\n') : normVal)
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
          cmdRef: activeTableCmdRef,
          contentWidthCm: Math.max(
            4,
            Number((((blockIsLandscape[idx] ? 29.7 : 21.0) - (effFormat?.page?.margins?.left ?? 3.17) - (effFormat?.page?.margins?.right ?? 3.17))).toFixed(2)),
          ),
          barCls,
          barRef: useFixedBar ? undefined : fltBarRef,
          barStyle,
          toolbarPortalTarget: props.toolbarPortalTarget,
          initialCell: pendingTableCell ?? (isSingleBlockMode ? (props.initialTableCell ?? null) : null),
          initialRowHeightsPx: pendingTableInitHeightsRef?.current?.blockId === b.id
            && pendingTableInitHeightsRef.current.heights.length === b.rows.length + 1
            ? pendingTableInitHeightsRef.current.heights
            : null,
          hasTableCaption: hasTableCaptionAbove(blocks, idx),
          onAddTableCaption: () => addOrFocusTableCaption(idx),
          toast: props.toast,
          onChange: (nextTbl) => updateBlock(b, serializeMdTable(nextTbl)),
          onOpenModal: () => {
            const latestTbl = activeTableCmdRef.current != null
              ? activeTableCmdRef.current.flushPendingEdits()
              : tblData
            selectActiveIdx(null)
            props.onEditTable(latestTbl, { start: b.start, end: b.end }, idx)
          },
          onRemove: () => removeBlock(b),
          onDone: () => selectActiveIdx(null),
          onSave: props.onSave,
        }),
      )
    }

    if (b.kind === 'pagebreak' || b.kind === 'orientation') {
      const isPb = b.kind === 'pagebreak'
      const lbl = isPb
        ? '分页符'
        : ('页面方向：' + (b.paperSize != null ? b.paperSize + ' ' : '') + (b.orientation === 'landscape' ? '横向' : '纵向'))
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
                updateBlock(b, formatSectionDirectiveComment(nextOri, b.paperSize))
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
  const hasActiveHighlight = props.highlight != null && props.highlight.query !== ''
  const getObjId = (obj: unknown): number => {
    if (obj == null || typeof obj !== 'object') return 0
    const rec = objIdRef.current
    let id = rec.map.get(obj)
    if (id == null) {
      id = ++rec.seq
      rec.map.set(obj, id)
    }
    return id
  }
  const effFormatId = getObjId(effFormat)
  const bodyStyleOverrideSig = props.bodyStyleOverride != null ? JSON.stringify(props.bodyStyleOverride) : ''
  const hasOnEditSvg = props.onEditSvg != null
  const globalStaticSig = [
    useFixedBar ? '1' : '0',
    props.imgBusy === true ? '1' : '0',
    String(props.rev ?? 0),
    props.dir,
    String(effFormatId),
    bodyStyleOverrideSig,
    effBasePaperSize,
    effBaseOrientation,
    hasOnEditSvg ? '1' : '0',
  ].join('\u0001')
  const renderBlockRich = (text: string, keyPrefix: string): unknown => {
    if (hasActiveHighlight && props.highlight != null) {
      return renderInlineRichHighlighted(text, props.highlight, hlCounter, keyPrefix)
    }
    return renderInlineRich(text)
  }

  const resolveLiveIdx = (blockId: string, fallbackIdx: number): number => {
    const list = blocksRef.current
    if (fallbackIdx >= 0 && fallbackIdx < list.length && list[fallbackIdx]?.id === blockId) {
      return fallbackIdx
    }
    return list.findIndex((x) => x.id === blockId)
  }

  const renderStaticBlock = (b: EditableBlock, idx: number): unknown => {
    const isPolishLocked = polishTarget != null && polishTarget.block.id === b.id
    const menuOpen = insertMenuIdx === idx
    const isHlTable = b.kind === 'table' && hlTableId === b.id
    const isFrozen = polishingBlockId === b.id
    const isAiGen = aiGeneratingId === b.id
    const isLand = blockIsLandscape[idx] === true
    const effLv = b.kind === 'heading' ? effHeadingLevelOf(b) : 0
    const hPrefix = b.kind === 'heading' ? (headingPrefixes.get(b.id) ?? '') : ''
    const capPrefix = b.kind === 'caption' ? (captionPrefixes.get(b.id) ?? '') : ''
    const standaloneRule = standaloneImageRuleByIdx.get(idx) as DocFormatImagePageRule | undefined
    const standaloneSig = standaloneRule != null
      ? standaloneRule.size + ':' + standaloneRule.orientation + ':' + (b.kind === 'image' && findAdjacentFigureCaptionIdx(blocks, idx) >= 0 ? '1' : '0')
      : ''
    const canUseCache = !hasActiveHighlight && !isPolishLocked
    if (canUseCache) {
      const cached = staticBlockCacheRef.current.get(b.id)
      if (
        cached != null
        && cached.raw === b.raw
        && cached.globalSig === globalStaticSig
        && cached.land === isLand
        && cached.effLv === effLv
        && cached.hPrefix === hPrefix
        && cached.capPrefix === capPrefix
        && cached.standaloneSig === standaloneSig
        && cached.menuOpen === menuOpen
        && cached.isHlTable === isHlTable
        && cached.isFrozen === isFrozen
        && cached.isAiGen === isAiGen
      ) {
        return cached.vnode
      }
    }
    const blockId = b.id
    let content: unknown
    if (b.kind === 'heading') {
      const hTxt = hPrefix !== '' ? stripLeadingHeadingNumber(b.text) : b.text
      content = h('div', {
        className: 'sw-md-h sw-md-h' + String(Math.min(6, effLv)),
        style: mergeBlockStyle(headingStyleOf(effFormat, effLv), b.font, b.align, undefined, b.size, b.lineSpacing, b.color),
      }, hPrefix !== '' ? h('span', { 'data-be-prefix': 'true' }, hPrefix) : null, isPolishLocked ? renderPolishLockedRich(hTxt, polishTarget.selectedText, b.id) : renderBlockRich(hTxt, b.id + '-h'))
    } else if (b.kind === 'caption') {
      content = h('div', {
        className: 'sw-md-cap',
        style: captionStyleOf(effFormat, b.tag),
      }, capPrefix !== '' ? h('span', { 'data-be-prefix': 'true' }, capPrefix) : null, isPolishLocked ? renderPolishLockedRich(b.text, polishTarget.selectedText, b.id) : renderBlockRich(b.text, b.id + '-c'))
    } else if (b.kind === 'code') {
      content = h('pre', { className: 'sw-md-code' }, b.text)
    } else if (b.kind === 'table') {
      content = renderMergedTable(b, b.id, effFormat, (r, c) => {
        const liveIdx = resolveLiveIdx(blockId, idx)
        const cur = liveIdx >= 0 ? blocksRef.current[liveIdx] : null
        if (cur != null) activateBlockRef.current(cur, liveIdx, { r, c })
      }, blockIsLandscape[idx], props.highlight, hlCounter)
    } else if (b.kind === 'ai') {
      const baseParaStyle = props.bodyStyleOverride != null
        ? { ...(bodyParaStyleOf(effFormat) ?? {}), ...props.bodyStyleOverride }
        : bodyParaStyleOf(effFormat)
      const aiStyle = mergeBlockStyle(baseParaStyle, b.font, b.align, b.firstLineIndent, b.size, b.lineSpacing, b.color)
      const generating = isAiGen
      if (b.text.trim() === '') {
        content = h('div', {
          className: 'sw-cov-ai-placeholder',
          title: '点击配置提示词并生成正文',
          onClick: (e: { stopPropagation(): void }) => {
            e.stopPropagation()
            const liveIdx = resolveLiveIdx(blockId, idx)
            const cur = liveIdx >= 0 ? blocksRef.current[liveIdx] : null
            if (cur != null) {
              setAiConfigOpenId(cur.id)
              activateBlockRef.current(cur, liveIdx)
            }
          },
        },
          h('span', { className: 'sw-cov-ai-ph-key' }, '✨ {{AI段落：' + b.aiKey + '}}'),
          generating
            ? h('span', { className: 'sw-cov-ai-ph-hint' }, h('span', { className: 'sw-spin' }), 'AI 生成中…')
            : h('span', { className: 'sw-cov-ai-ph-hint' }, '点击配置提示词并生成'),
        )
      } else {
        content = h('div', { className: 'sw-cov-ai-wrap sw-cov-ai-rendered' },
          h('button', {
            type: 'button',
            'data-sw-ai-cfg-trigger': '1',
            className: 'sw-cov-ai-badge' + (generating ? ' busy' : ''),
            title: '打开 AI段落配置（提示词与参考素材）',
            onMouseDown: (e: { preventDefault(): void; stopPropagation(): void }) => { e.preventDefault(); e.stopPropagation() },
            onClick: (e: { stopPropagation(): void }) => {
              e.stopPropagation()
              const liveIdx = resolveLiveIdx(blockId, idx)
              const cur = liveIdx >= 0 ? blocksRef.current[liveIdx] : null
              if (cur != null) {
                setAiConfigOpenId(cur.id)
                activateBlockRef.current(cur, liveIdx)
              }
            },
          }, generating ? 'AI 生成中…' : '✨ AI段落配置'),
          h('div', { className: 'sw-md-p', style: aiStyle },
            isPolishLocked ? renderPolishLockedRich(b.text, polishTarget.selectedText, b.id) : renderBlockRich(b.text, b.id + '-ai'),
          ),
        )
      }
    } else if (b.kind === 'image') {
      const src = contentMediaUrl(props.dir, b.path, props.rev)
      const isSvgEditable = !/^https?:/i.test(b.path) && props.dir !== '' && hasOnEditSvg && /\.svg$/i.test(b.path)
      const isStandaloneRuleImg = standaloneRule != null
      const rulePaperSize = standaloneRule?.size ?? effBasePaperSize
      const ruleOrientation = standaloneRule?.orientation ?? (blockIsLandscape[idx] ? 'landscape' : effBaseOrientation)
      const mTopPx = Math.round((effFormat?.page?.margins?.top ?? 2.54) * DOC_METRICS_CM_TO_PX)
      const mBotPx = Math.round((effFormat?.page?.margins?.bottom ?? 2.54) * DOC_METRICS_CM_TO_PX)
      const standaloneMaxHPx = isStandaloneRuleImg
        ? computeStandaloneImageMaxHeightPx(rulePaperSize, ruleOrientation, mTopPx, mBotPx, findAdjacentFigureCaptionIdx(blocks, idx) >= 0)
        : 0
      const fmtImg = !isStandaloneRuleImg && effFormat != null
        ? resolveFormatImageStyle(effFormat.image, { landscape: blockIsLandscape[idx], paperSize: effBasePaperSize })
        : null
      const effAlign = b.align ?? (fmtImg?.align ?? 'center')
      const maxImgCm = rulePaperSize === 'A3'
        ? (ruleOrientation === 'landscape' ? 38 : 26)
        : (ruleOrientation === 'landscape' ? 24 : 16)
      const staticMetrics = resolveActiveImageBoxMetrics({
        explicitWidthCm: b.width,
        defaultWidthPct: isStandaloneRuleImg ? 100 : (fmtImg?.widthPct ?? 100),
        maxHeightPx: isStandaloneRuleImg ? standaloneMaxHPx : (fmtImg?.maxHeightPx ?? null),
        maxWidthCm: maxImgCm,
        align: effAlign,
        standaloneImage: isStandaloneRuleImg,
      })
      const effMargin = staticMetrics.align === 'left' ? '0 auto 0 0' : (staticMetrics.align === 'right' ? '0 0 0 auto' : '0 auto')
      content = h('figure', { className: 'sw-md-fig', style: { textAlign: staticMetrics.align, alignItems: staticMetrics.alignItems } },
        h(RotatedImage, {
          className: 'sw-md-img',
          src,
          alt: b.alt,
          rotate: b.rotate,
          loading: 'lazy',
          title: isSvgEditable ? '双击编辑 SVG（单击选中）' : undefined,
          style: {
            width: staticMetrics.imgWidth,
            maxWidth: staticMetrics.usePctFrame ? staticMetrics.frameMaxWidth : staticMetrics.imgMaxWidth,
            height: 'auto',
            ...(staticMetrics.imgMaxHeight != null ? { maxHeight: staticMetrics.imgMaxHeight } : {}),
            objectFit: 'contain',
            display: 'block',
            margin: effMargin,
            ...(isSvgEditable ? { cursor: 'pointer' } : {}),
          },
          onDoubleClick: isSvgEditable
            ? (e: { stopPropagation(): void }) => {
              e.stopPropagation()
              const liveIdx = resolveLiveIdx(blockId, idx)
              const cur = liveIdx >= 0 ? blocksRef.current[liveIdx] : null
              if (cur != null && cur.kind === 'image') propsRef.current.onEditSvg?.(cur.path)
            }
            : undefined,
          onError: isWordNativeVectorPath(b.path)
            ? (e: { currentTarget: HTMLImageElement }) => {
              const img = e.currentTarget
              img.style.display = 'none'
              const box = img.closest('.sw-md-fig') ?? img.parentElement
              if (box == null || box.querySelector('.sw-md-img-vector') != null) return
              const tip = document.createElement('div')
              tip.className = 'sw-md-img-vector'
              tip.textContent = wordVectorFallbackText(b.path)
              box.insertBefore(tip, img.nextSibling)
            }
            : undefined,
        }),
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
        : (b.orientation === 'landscape'
          ? '分节符 · 横向页面 (' + effBasePaperSize + ' 横)'
          : '分节符 · 纵向页面 (' + effBasePaperSize + ' 纵)')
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
                const liveIdx = resolveLiveIdx(blockId, idx)
                const cur = liveIdx >= 0 ? blocksRef.current[liveIdx] : null
                if (cur != null && cur.kind === 'orientation') {
                  const nextOri = cur.orientation === 'landscape' ? 'portrait' : 'landscape'
                  updateBlockRef.current(cur, formatSectionDirectiveComment(nextOri, cur.paperSize))
                }
              },
            }, b.orientation === 'landscape' ? '切为纵向' : '切为横向')
            : null,
          h('button', {
            type: 'button',
            className: 'sw-be-btn danger',
            onClick: (e: { stopPropagation(): void }) => {
              e.stopPropagation()
              const liveIdx = resolveLiveIdx(blockId, idx)
              const cur = liveIdx >= 0 ? blocksRef.current[liveIdx] : null
              if (cur != null) removeBlockRef.current(cur)
            },
          }, '删除'),
        ),
        h('span', { className: 'sw-be-divider-line' }),
      )
    } else {
      const baseParaStyle = props.bodyStyleOverride != null
        ? { ...(bodyParaStyleOf(effFormat) ?? {}), ...props.bodyStyleOverride }
        : bodyParaStyleOf(effFormat)
      const displayParaText = b.text === ''
        ? '\u00a0'
        : (b.text.trim() === ''
          ? b.text.replace(/ /g, '\u00a0')
          : (b.text.endsWith('\n') ? b.text + '\u00a0' : b.text))
      content = h('div', {
        className: 'sw-md-p',
        style: mergeBlockStyle(baseParaStyle, b.font, b.align, b.firstLineIndent, b.size, b.lineSpacing, b.color),
      }, isPolishLocked ? renderPolishLockedRich(b.text, polishTarget.selectedText, b.id) : (b.text === '' ? '\u00a0' : renderBlockRich(displayParaText, b.id + '-p')))
    }

    const isStaticTextBlock = b.kind === 'paragraph' || b.kind === 'heading' || b.kind === 'caption'
    const vnode = h('div', {
      className: 'sw-be-item' + (b.kind === 'table' ? ' is-table' : '') + (isHlTable ? ' hl-hit' : '') + (isFrozen ? ' sw-be-frozen' : ''),
      'data-be-block-id': blockId,
      key: blockId,
      ref: bindBlockRef(blockId),
      onClick: () => {
        if (polishingBlockIdRef.current === blockId) return
        const liveSel = typeof window !== 'undefined' ? (window.getSelection?.()?.toString() ?? '').trim() : ''
        if (liveSel !== '') return
        const liveIdx = resolveLiveIdx(blockId, idx)
        const cur = liveIdx >= 0 ? blocksRef.current[liveIdx] : null
        if (cur != null) activateBlockRef.current(cur, liveIdx)
      },
      onContextMenu: (e: { preventDefault(): void; stopPropagation(): void; clientX: number; clientY: number }) => {
        const liveIdx = resolveLiveIdx(blockId, idx)
        const cur = liveIdx >= 0 ? blocksRef.current[liveIdx] : null
        if (cur != null) openBlockContextMenuRef.current(e, cur, liveIdx)
      },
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
              onClick: () => {
                const liveIdx = resolveLiveIdx(blockId, idx)
                const cur = liveIdx >= 0 ? blocksRef.current[liveIdx] : null
                if (cur != null) activateBlockRef.current(cur, liveIdx)
              },
            }, '✎ 编辑')
            : null,
          h('button', {
            type: 'button',
            className: 'sw-be-act' + (menuOpen ? ' on' : ''),
            title: '在下方插入新块',
            onClick: () => {
              const liveIdx = resolveLiveIdx(blockId, idx)
              if (liveIdx >= 0) setInsertMenuIdx((prev) => (prev === liveIdx ? null : liveIdx))
            },
          }, '＋ 插块'),
          h('button', {
            type: 'button',
            className: 'sw-be-act danger',
            title: '删除本块',
            onClick: () => {
              const liveIdx = resolveLiveIdx(blockId, idx)
              const cur = liveIdx >= 0 ? blocksRef.current[liveIdx] : null
              if (cur != null) removeBlockRef.current(cur)
            },
          }, '🗑 删除'),
        )
        : null,
      !useFixedBar && menuOpen
        ? h('div', {
          className: 'sw-be-insmenu',
          onClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
        },
          h('button', {
            type: 'button',
            className: 'sw-be-btn',
            onClick: () => {
              const liveIdx = resolveLiveIdx(blockId, idx)
              const cur = liveIdx >= 0 ? blocksRef.current[liveIdx] : null
              if (cur != null) insertParagraphAfterRef.current(cur, liveIdx)
            },
          }, '＋ 段落'),
          h('button', {
            type: 'button',
            className: 'sw-be-btn',
            onClick: () => {
              setInsertMenuIdx(null)
              const liveIdx = resolveLiveIdx(blockId, idx)
              const cur = liveIdx >= 0 ? blocksRef.current[liveIdx] : null
              if (cur != null) propsRef.current.onInsertTableAfter(cur)
            },
          }, '＋ 表格'),
          h('button', {
            type: 'button',
            className: 'sw-be-btn',
            disabled: props.imgBusy === true,
            onClick: () => {
              setInsertMenuIdx(null)
              const liveIdx = resolveLiveIdx(blockId, idx)
              const cur = liveIdx >= 0 ? blocksRef.current[liveIdx] : null
              if (cur != null) triggerUploadRef.current({ mode: 'insertAfter', block: cur })
            },
          }, '＋ 图片'),
          h('button', {
            type: 'button',
            className: 'sw-be-btn',
            onMouseDown: (e: { preventDefault(): void }) => { e.preventDefault(); snapshotRichCaret() },
            onClick: () => {
              const liveIdx = resolveLiveIdx(blockId, idx)
              const cur = liveIdx >= 0 ? blocksRef.current[liveIdx] : null
              if (cur != null) insertDirectiveAfterRef.current(cur, '<!-- pagebreak -->')
            },
          }, '＋ 分页符'),
          h('button', {
            type: 'button',
            className: 'sw-be-btn',
            onMouseDown: (e: { preventDefault(): void }) => { e.preventDefault(); snapshotRichCaret() },
            onClick: () => {
              const liveIdx = resolveLiveIdx(blockId, idx)
              const cur = liveIdx >= 0 ? blocksRef.current[liveIdx] : null
              if (cur != null) insertDirectiveAfterRef.current(cur, '<!-- orientation: landscape -->')
            },
          }, '＋ 切横向'),
        )
        : null,
      content,
    )
    if (canUseCache) {
      staticBlockCacheRef.current.set(blockId, {
        raw: b.raw,
        globalSig: globalStaticSig,
        land: isLand,
        effLv,
        hPrefix,
        capPrefix,
        standaloneSig,
        menuOpen,
        isHlTable,
        isFrozen,
        isAiGen,
        vnode,
      })
    }
    return vnode
  }

  const activeBlk = safeActiveIdx != null ? (blocks[safeActiveIdx] ?? null) : null
  const hideTips = props.hidePendingTips === true
  const revealLimit = isSingleBlockMode ? blocks.length : Math.min(blocks.length, effectiveRevealedCount)
  const renderBlockAt = (idx: number): unknown => {
    const b = blocks[idx]
    if (b == null) return null
    return hideTips && b.kind === 'pendingTip'
      ? null
      : (idx === safeActiveIdx ? renderActiveEditor(b, idx) : renderStaticBlock(b, idx))
  }
  const activeVirtualWin = !isSingleBlockMode && blockVirtualWindow != null ? blockVirtualWindow : null
  let renderedBlocks: unknown[]
  if (isSingleBlockMode) {
    renderedBlocks = activeBlk != null && safeActiveIdx != null && !(hideTips && activeBlk.kind === 'pendingTip')
      ? [renderActiveEditor(activeBlk, safeActiveIdx)]
      : []
  } else if (activeVirtualWin != null && !usePaperSheets) {
    renderedBlocks = []
    for (let si = 0; si < activeVirtualWin.segments.length; si += 1) {
      const seg = activeVirtualWin.segments[si]
      if (seg.kind === 'spacer') {
        renderedBlocks.push(h('div', {
          key: 'vspacer-' + String(si),
          className: 'sw-be-vspacer',
          'aria-hidden': 'true',
          style: { height: String(seg.height) + 'px' },
        }))
      } else {
        for (let idx = seg.start; idx <= seg.end; idx += 1) {
          renderedBlocks.push(renderBlockAt(idx))
        }
      }
    }
  } else if (activeVirtualWin != null && usePaperSheets) {
    // 纸页模式下按纸页内区间直接裁剪渲染，跳过构建整表数组
    renderedBlocks = []
  } else {
    renderedBlocks = new Array(revealLimit)
    for (let idx = 0; idx < revealLimit; idx += 1) {
      renderedBlocks[idx] = renderBlockAt(idx)
    }
  }
  if (staticBlockCacheRef.current.size > blocks.length + 128) {
    const liveIds = new Set<string>()
    for (let i = 0; i < blocks.length; i += 1) liveIds.add(blocks[i].id)
    for (const k of Array.from(staticBlockCacheRef.current.keys())) {
      if (!liveIds.has(k)) staticBlockCacheRef.current.delete(k)
    }
  }
  const insertAnchorBlk = activeBlk ?? (blocks.length > 0 ? blocks[blocks.length - 1] : null)
  const insertAnchorIdx = safeActiveIdx ?? (blocks.length > 0 ? blocks.length - 1 : null)

  let bodyContent: unknown = renderedBlocks
  if (usePaperSheets) {
    const initOri = effBaseOrientation
    const visibleSheetIndices = indexedSheets
      .map((s, i) => (s.items.length === 0 && indexedSheets.length > 1 ? -1 : i))
      .filter((i) => i >= 0)
    const winRanges = activeVirtualWin != null
      ? activeVirtualWin.segments.filter((s): s is { kind: 'blocks'; start: number; end: number } => s.kind === 'blocks')
      : null
    const renderVirtualSheetItems = (
      items: ReadonlyArray<{ block: EditableBlock; idx: number }>,
      sheetKey: string,
    ): unknown[] => {
      const out: unknown[] = []
      const ranges = winRanges ?? []
      let spacerAcc = 0
      let spacerSeq = 0
      const flushSpacer = (): void => {
        if (spacerAcc > 0) {
          out.push(h('div', {
            key: sheetKey + '-vs-' + String(spacerSeq++),
            className: 'sw-be-vspacer',
            'aria-hidden': 'true',
            style: { height: String(Math.round(spacerAcc)) + 'px' },
          }))
          spacerAcc = 0
        }
      }
      let ri = 0
      for (let ii = 0; ii < items.length; ii += 1) {
        const idx = items[ii].idx
        while (ri < ranges.length && ranges[ri].end < idx) ri += 1
        const inWindow = ri < ranges.length && idx >= ranges[ri].start && idx <= ranges[ri].end
        if (inWindow) {
          flushSpacer()
          out.push(renderBlockAt(idx))
        } else {
          spacerAcc += blockHeights?.[idx] ?? 32
        }
      }
      flushSpacer()
      return out
    }
    const sheetNodes: unknown[] = []
    for (let si = 0; si < indexedSheets.length; si += 1) {
      const seg = indexedSheets[si]
      let revealedItems: unknown[]
      if (activeVirtualWin != null) {
        revealedItems = renderVirtualSheetItems(seg.items, 'sheet-' + String(si))
      } else {
        revealedItems = []
        for (let ii = 0; ii < seg.items.length; ii += 1) {
          const entry = seg.items[ii]
          if (entry.idx < revealLimit) {
            revealedItems.push(renderedBlocks[entry.idx])
          }
        }
        if (si > 0 && revealedItems.length === 0 && revealLimit < blocks.length) {
          continue
        }
      }
      if (seg.divider != null) {
        const divBlk = seg.divider
        const isPb = divBlk.kind === 'pagebreak'
        const gapLabel = isPb
          ? '分页符'
          : (divBlk.orientation === 'landscape'
            ? '分节 · 切换横向 (' + seg.paperSize + ' 横)'
            : '分节 · 切换纵向 (' + seg.paperSize + ' 纵)')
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
                  updateBlock(divBlk, formatSectionDirectiveComment(nextOri, divBlk.paperSize))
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
      if (seg.items.length === 0 && indexedSheets.length > 1) continue
      const visOrder = visibleSheetIndices.indexOf(si)
      const sheetPageNum = (visOrder >= 0 ? visOrder : si) + 1
      const sheetSuffix = formatPageBadgeSuffix(seg.paperSize, seg.orientation, effBasePaperSize, effBaseOrientation)
      const sheetPageBadge = visibleSheetIndices.length > 1
        ? '第 ' + String(sheetPageNum) + ' 页 / 共 ' + String(visibleSheetIndices.length) + ' 页' + sheetSuffix
        : '第 1 页' + sheetSuffix
      const applySheetSetup = (nextSize: 'A4' | 'A3', nextOri: 'portrait' | 'landscape', mode: 'set' | 'clear' = 'set'): void => {
        const rawSheets: SheetSeg<EditableBlock>[] = indexedSheets.map((s) => ({
          ...s,
          items: s.items.map((x) => x.block),
        }))
        const nextMd = applySingleSheetSetupMd(props.value, {
          sheets: rawSheets,
          sheetIdx: si,
          basePaperSize: effBasePaperSize,
          baseOrientation: effBaseOrientation,
          targetPaperSize: nextSize,
          targetOrientation: nextOri,
          mode,
        })
        if (nextMd !== props.value) {
          setActiveIdx(null)
          props.onChange(nextMd)
        }
      }
      sheetNodes.push(h('div', {
        key: 'sheet-' + String(si),
        className: a4PaperClassName('sw-be-sheet', {
          paperSize: seg.paperSize,
          landscape: seg.orientation === 'landscape',
          standaloneImage: seg.standaloneImage === true,
        }),
        style: props.paperVisual?.padStyle,
      },
        si === 0 && props.paperVisual?.firstSheetHeader != null ? props.paperVisual.firstSheetHeader : null,
        seg.standaloneImage === true && seg.ruleLabel != null
          ? h('div', { className: 'sw-be-sheet-badge' }, seg.ruleLabel)
          : null,
        seg.standaloneImage !== true
          ? h('div', {
            className: 'sw-covbadges',
            onClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
          },
            h('button', {
              type: 'button',
              className: 'sw-covbadge act',
              title: seg.paperSize === 'A3' ? '仅将本页切换为 A4 纸张（不影响下一页）' : '仅将本页切换为 A3 纸张（不影响下一页）',
              onClick: () => applySheetSetup(seg.paperSize === 'A3' ? 'A4' : 'A3', seg.orientation),
            }, seg.paperSize === 'A3' ? '切A4' : '切A3'),
            h('button', {
              type: 'button',
              className: 'sw-covbadge act',
              title: seg.orientation === 'landscape' ? '仅将本页切换为纵向（不影响下一页）' : '仅将本页切换为横向（不影响下一页）',
              onClick: () => applySheetSetup(seg.paperSize, seg.orientation === 'landscape' ? 'portrait' : 'landscape'),
            }, seg.orientation === 'landscape' ? '切纵向' : '切横向'),
            seg.divider?.kind === 'pagebreak'
              ? h('button', {
                type: 'button',
                className: 'sw-covbadge act danger',
                title: '删除此分页符',
                onClick: () => { if (seg.divider != null) removeBlock(seg.divider) },
              }, '删分页')
              : null,
            h('span', { className: 'sw-covbadge' }, sheetPageBadge),
          )
          : null,
        revealedItems,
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
    onInsertFigureCaption: () => insertCaptionAfter(insertAnchorBlk, insertAnchorIdx, '图'),
    onInsertTableCaption: () => insertCaptionAfter(insertAnchorBlk, insertAnchorIdx, '表'),
    onInsertAiBlock: () => insertAiBlockAfter(insertAnchorBlk, insertAnchorIdx),
    onInsertPageBreak: () => insertDirectiveAtCaret(insertAnchorBlk, '<!-- pagebreak -->'),
    onInsertLandscape: () => insertDirectiveAtCaret(insertAnchorBlk, '<!-- orientation: landscape -->'),
    onInsertPortrait: () => insertDirectiveAtCaret(insertAnchorBlk, '<!-- orientation: portrait -->'),
  })

  const multiSelSummary = selBar != null && selBar.isMultiBlock && selBar.canDelete
    ? buildMultiSelectionSummary({
      nodeCount: 1,
      totalBlocks: selBar.blockCount,
      hasDeleteTargets: selBar.canDelete,
    })
    : { isMultiSelection: false, canDelete: false, label: '' }

  const multiSelBarEl = multiSelSummary.canDelete && selBar != null
    ? h('div', {
      className: 'sw-sel-ribbon',
      role: 'toolbar',
      'aria-label': '多块选区删除操作',
      onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(),
    },
      h('span', { className: 'sw-sel-ribbon-lbl' }, multiSelSummary.label),
      h('button', {
        type: 'button',
        className: 'sw-mini sw-sel-ribbon-del',
        title: '删除选中内容（Backspace / Delete）',
        onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(),
        onClick: (e: { stopPropagation(): void }) => {
          e.stopPropagation()
          deleteSelectedRange(selBar.spec)
        },
      }, '🗑 删除选中'),
      h('button', {
        type: 'button',
        className: 'sw-mini',
        title: '取消选区',
        onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(),
        onClick: (e: { stopPropagation(): void }) => {
          e.stopPropagation()
          clearSelectionTracking()
          try { window.getSelection?.()?.removeAllRanges() } catch { /* ignore */ }
        },
      }, '取消'),
    )
    : null

  const ribbonPortalEl = useRibbonPortal
    ? (multiSelBarEl != null
      ? createPortal(multiSelBarEl, props.toolbarPortalTarget!)
      : (activeBlk != null && safeActiveIdx != null
        ? (activeBlk.kind === 'table'
          ? null
          : createPortal(renderBlockToolbar(activeBlk, safeActiveIdx), props.toolbarPortalTarget!))
        : createPortal(h(RibbonPlaceholderBar, { extraActions: docInsertBar }), props.toolbarPortalTarget!)))
    : null

  const isTextPainting = formatPainter.mode !== 'off' && formatPainter.sample?.kind === 'text-block'
  const isLargeDoc = !isSingleBlockMode && activeVirtualWin == null && blocks.length >= 80
  return h('div', {
    ref: rootRef,
    'data-sw-mq-ignore': '1',
    className: (isDocked ? 'sw-be sw-be-docked' : 'sw-be sw-md' + (usePaperSheets ? ' sw-md-paper' : ''))
      + (useFixedBar ? ' is-quiet' : '')
      + (isSingleBlockMode ? ' is-single-block' : '')
      + (isLargeDoc ? ' is-large-doc' : '')
      + (isTextPainting ? ' is-format-painting' : ''),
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
        multiSelBarEl != null
          ? multiSelBarEl
          : (activeBlk != null && safeActiveIdx != null
            ? renderBlockToolbar(activeBlk, safeActiveIdx)
            : h('span', { className: 'sw-be-dock-hint' }, '点击下方任意段落或标题开始编辑 · 支持 Ctrl+Z/Y 撤销重做与右键 AI 润色')),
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
            }, '复制选中文字')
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
            }, toolbarSparkleIconSvg(13), h('span', null, 'AI 润色…'))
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
            }, toolbarCommentIconSvg(13), h('span', null, '添加批注'))
            : null,
          (ctxMenu.fromToolbarMore !== true && isTextBlk) || ctxMenu.selectedText !== ''
            ? h('div', { className: 'sw-ctxsep', role: 'separator' })
            : null,
          b.kind === 'image'
            ? h('button', {
              type: 'button',
              role: 'menuitem',
              className: 'sw-be-ctx-item',
              onClick: () => {
                const { idx } = ctxMenu
                setCtxMenu(null)
                addOrFocusFigureCaption(idx)
              },
            }, findAdjacentFigureCaptionIdx(blocks, ctxMenu.idx) >= 0 ? '编辑图注' : '增加图注')
            : null,
          b.kind === 'table'
            ? h('button', {
              type: 'button',
              role: 'menuitem',
              className: 'sw-be-ctx-item',
              onClick: () => {
                const { idx } = ctxMenu
                setCtxMenu(null)
                addOrFocusTableCaption(idx)
              },
            }, hasTableCaptionAbove(blocks, ctxMenu.idx) ? '编辑表注' : '增加表注')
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
                  }, '将选中内容单独一页')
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
                  }, '插入分页符'),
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
                  }, '将本块单独一页')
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
                  ? (curIsLand ? '选中内容单独纵向页' : '选中内容单独横向页')
                  : (curIsLand ? '本块单独纵向页' : '本块单独横向页')),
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
          }, '删除此块'),
        )
      })())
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
          } else if (block.kind === 'ai') {
            updateBlock(block, serializeBodyAiBlock({ ...block, text: nextBody }))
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
