/**
 * 正文块级编辑器非空文档块工具条、活动块与静态块渲染视图层（零 Hook，从 RenderedBlockEditor 拆出）。
 */
import { createElement as h } from 'react'
import { createPortal } from 'react-dom'
import { stripLeadingHeadingNumber } from '../headingnum.js'
import { matchStandalonePageRule } from '../imagepagerule.js'
import { contentMediaUrl } from './mdview.js'
import { RotatedImage } from './ui-shared.js'
import { cssFontFamily, renderInlineRich, renderInlineRichHighlighted, resolveFormatImageStyle } from './doc-render.js'
import { DocInsertToolbar, FirstLineIndentSelect, FontColorPickerButton, FontSizeSelect, LineSpacingSelect, RibbonPlaceholderBar, ToolbarDropdown, ToolbarSelect } from './unified-toolbar.js'
import { CommentPopover, PolishPopover } from './polish-popover.js'
import { clampCtxMenuPos, resolvePolishTargetText, type CachedTextSelection } from './ctxmenu-pos.js'
import { stepFontSizePt } from './editor-shortcuts.js'
import { UnifiedTableGrid } from './table-editor.js'
import { serializeMdTable, type MdTable } from './mdtable.js'
import { domToInlineMd, formatBlockWithStyle, formatImageBlock, splitEditableBlocksIntoSheets, stripInlineFormatMd, type BlockTextAlign, type EditableBlock, type EditableCaptionBlock, type EditableHeadingBlock, type EditableParagraphBlock, type SheetSeg } from './blockparse.js'
import { autoResizeTextarea, type BlockImageUploadTarget, bodyParaStyleOf, captionStyleOf, escapeHtmlText, findNormalizedMatchRange, headingStyleOf, type RenderedBlockEditorProps, renderMergedTable, RichInlineEditable } from './blockeditor-inline.js'
import type { BlockEditorSelBarState, BlockSelectionSpec } from './block-selection-delete.js'

export function renderNonEmptyBlockEditorView(ctx: { activateBlock: (block: EditableBlock, idx: number, tableCell?: { r: number; c: number }) => void; activeInputRef: { current: HTMLInputElement | null }; activeIsTable: any; activeRichRef: { current: HTMLDivElement | null }; activeTaRef: { current: HTMLTextAreaElement | null }; applyCtxDirective: (ctx: {
      block: EditableBlock
      idx: number
      selectedText: string
      rangeParts?: { beforeMd: string; selectedMd: string; afterMd: string } | null
    }, beforeDirective: string, afterDirective?: string) => void; barClamp: any; barFlipBelow: boolean; bindBlockLongPress: any; blockElsRef: { current: Map<string, HTMLDivElement> }; blockIsLandscape: any; blocks: any; captionPrefixes: any; clearSelectionTracking: () => void; commentTarget: { x: number; y: number; selectedText: string } | null; ctxMenu: {
    x: number
    y: number
    block: EditableBlock
    idx: number
    selectedText: string
    rangeParts?: { beforeMd: string; selectedMd: string; afterMd: string } | null
    fromToolbarMore?: boolean
  } | null; ctxMenuRef: { current: HTMLDivElement | null }; deleteSelectedRange: (explicitSpec?: BlockSelectionSpec) => boolean; effFormat: any; fltBarRef: { current: HTMLDivElement | null }; fmtState: { bold: boolean; italic: boolean; underline: boolean; strike: boolean }; handleCommonKeyDown: (e: {
    key: string
    code?: string
    ctrlKey: boolean
    metaKey: boolean
    altKey: boolean
    shiftKey: boolean
    preventDefault(): void
    stopPropagation(): void
  }) => void; headingPrefixes: any; hiddenFileInput: any; hlTableId: string; imagePageRules: any; insertDirectiveAfter: (block: EditableBlock | null, rawDirective: string) => void; insertDirectiveAtCaret: (b: EditableBlock | null, directive: string) => void; insertMenuIdx: number | null; insertParagraphAfter: (block: EditableBlock | null, idx: number | null) => void; insertParagraphBefore: (block: EditableBlock, idx: number) => void; isDocked: boolean; isSingleBlockMode: any; kbBottomOffset: number; lastSelectionRef: { current: CachedTextSelection | null }; openBlockContextMenu: (e: { preventDefault(): void; stopPropagation(): void; clientX: number; clientY: number }, b: EditableBlock, idx: number, opts?: { fromToolbarMore?: boolean }) => void; openBlockPolish: (b: EditableParagraphBlock | EditableHeadingBlock | EditableCaptionBlock, x: number, y: number, targetText: string, isPartial: boolean) => void; pendingTableCell: { r: number; c: number } | null; polishBusy: boolean; polishTarget: {
    x: number
    y: number
    block: EditableParagraphBlock | EditableHeadingBlock | EditableCaptionBlock
    selectedText: string
    isPartial?: boolean
  } | null; polishingBlockId: any; props: RenderedBlockEditorProps; refreshFmtState: () => void; removeBlock: (block: EditableBlock) => void; renderInBodyPortal: (node: unknown) => unknown; rootRef: { current: HTMLDivElement | null }; safeActiveIdx: any; savedColorRangeRef: { current: Range | null }; selBar: BlockEditorSelBarState | null; selectActiveIdx: (next: number | null) => void; setActiveIdx: (value: (number | null) | ((prev: number | null) => number | null)) => void; setCommentTarget: (value: ({ x: number; y: number; selectedText: string } | null) | ((prev: { x: number; y: number; selectedText: string } | null) => { x: number; y: number; selectedText: string } | null)) => void; setCtxMenu: (value: ({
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
    block: EditableParagraphBlock | EditableHeadingBlock | EditableCaptionBlock
    selectedText: string
    isPartial?: boolean
  } | null) | ((prev: {
    x: number
    y: number
    block: EditableParagraphBlock | EditableHeadingBlock | EditableCaptionBlock
    selectedText: string
    isPartial?: boolean
  } | null) => {
    x: number
    y: number
    block: EditableParagraphBlock | EditableHeadingBlock | EditableCaptionBlock
    selectedText: string
    isPartial?: boolean
  } | null)) => void; snapshotSelectionForBlock: (blockId: string) => void; standaloneImageRuleByIdx: any; triggerBlockPolish: (b: EditableParagraphBlock | EditableHeadingBlock | EditableCaptionBlock, anchorEl?: HTMLElement | null) => void; triggerUpload: (target: BlockImageUploadTarget) => void; updateBlock: (block: EditableBlock, nextMarkdown: string) => void; useFixedBar: any; useRibbonPortal: boolean }): any {
  const { activateBlock, activeInputRef, activeIsTable, activeRichRef, activeTaRef, applyCtxDirective, barClamp, barFlipBelow, bindBlockLongPress, blockElsRef, blockIsLandscape, blocks, captionPrefixes, clearSelectionTracking, commentTarget, ctxMenu, ctxMenuRef, deleteSelectedRange, effFormat, fltBarRef, fmtState, handleCommonKeyDown, headingPrefixes, hiddenFileInput, hlTableId, imagePageRules, insertDirectiveAfter, insertDirectiveAtCaret, insertMenuIdx, insertParagraphAfter, insertParagraphBefore, isDocked, isSingleBlockMode, kbBottomOffset, lastSelectionRef, openBlockContextMenu, openBlockPolish, pendingTableCell, polishBusy, polishTarget, polishingBlockId, props, refreshFmtState, removeBlock, renderInBodyPortal, rootRef, safeActiveIdx, savedColorRangeRef, selBar, selectActiveIdx, setActiveIdx, setCommentTarget, setCtxMenu, setInsertMenuIdx, setPolishBusy, setPolishTarget, snapshotSelectionForBlock, standaloneImageRuleByIdx, triggerBlockPolish, triggerUpload, updateBlock, useFixedBar, useRibbonPortal } = ctx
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
          hPrefix !== '' ? h('span', { className: 'sw-md-h', 'data-be-prefix': 'true', style: { ...hInnerStyle, whiteSpace: 'nowrap', flex: 'none' } }, hPrefix) : null,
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
      }, hPrefix !== '' ? h('span', { 'data-be-prefix': 'true' }, hPrefix) : null, isPolishLocked ? renderPolishLockedRich(hTxt, polishTarget.selectedText, b.id) : renderBlockRich(hTxt, b.id + '-h'))
    } else if (b.kind === 'caption') {
      const capPrefix = captionPrefixes.get(b.id) ?? ''
      content = h('div', {
        className: 'sw-md-cap',
        style: captionStyleOf(effFormat, b.tag),
      }, capPrefix !== '' ? h('span', { 'data-be-prefix': 'true' }, capPrefix) : null, isPolishLocked ? renderPolishLockedRich(b.text, polishTarget.selectedText, b.id) : renderBlockRich(b.text, b.id + '-c'))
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
  const hideTips = props.hidePendingTips === true
  const renderedBlocks = isSingleBlockMode
    ? (activeBlk != null && safeActiveIdx != null && !(hideTips && activeBlk.kind === 'pendingTip') ? [renderActiveEditor(activeBlk, safeActiveIdx)] : [])
    : blocks.map((b, idx) => (hideTips && b.kind === 'pendingTip' ? null : (idx === safeActiveIdx ? renderActiveEditor(b, idx) : renderStaticBlock(b, idx))))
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
        const selBlk = blocks.find((x: EditableBlock) => x.id === selBar.blockId) ?? blocks[selBar.idx]
        const cleanSel = selBar.text.trim()
        const showSingleTextTools = !selBar.isMultiBlock
          && selBar.canPolishOrComment
          && cleanSel !== ''
          && selBlk != null
          && (selBlk.kind === 'paragraph' || selBlk.kind === 'heading' || selBlk.kind === 'caption')
        const showDeleteBtn = selBar.canDelete
        if (!showSingleTextTools && !showDeleteBtn) return null
        return renderInBodyPortal(h('div', {
          className: 'sw-sel-fab',
          role: 'toolbar',
          'aria-label': '选区快捷操作',
          style: kbBottomOffset > 0 ? { bottom: String(kbBottomOffset + 10) + 'px' } : undefined,
          onClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
          onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(),
        },
          selBar.isMultiBlock
            ? h('span', { className: 'sw-sel-fab-meta' }, '已选 ' + String(selBar.blockCount) + ' 块')
            : null,
          showSingleTextTools
            ? h('button', {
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
            }, '✨ AI 润色')
            : null,
          showSingleTextTools && props.dir !== ''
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
          showDeleteBtn
            ? h('button', {
              type: 'button',
              className: 'sw-btn sw-sel-fab-del',
              title: '删除选中内容（Backspace / Delete）',
              onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(),
              onPointerDown: (e: { preventDefault(): void }) => e.preventDefault(),
              onClick: (e: { stopPropagation(): void }) => {
                e.stopPropagation()
                deleteSelectedRange(selBar.spec)
              },
            }, selBar.isMultiBlock ? '🗑 删除选中' : '🗑 删除')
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
