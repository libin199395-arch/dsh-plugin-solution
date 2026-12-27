/**
 * 封面与复合模板单页 A4 交互式画布组件（CoverInteractivePage，从 coverblock.ts 拆出）。
 */
import { createElement as h, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { resolveCoverTextStyle } from '../covermd.js'
import { formatPageBadgeSuffix, normalizeDocPaperSize, resolvePaperSizeCm, resolvePaperSizePx, type DocPaperSize } from '../doc-metrics.js'
import { stripLeadingHeadingNumber } from '../headingnum.js'
import type { DocFormatRecord } from '../formatlib.js'
import { cssFontFamily, headingPrefixOf, renderInlineRich } from './doc-render.js'
import { DocInsertToolbar, ToolbarSelect, renderUnifiedImageFormatControls, renderUnifiedTextFormatControls, useFloatingBarClamp } from './unified-toolbar.js'
import { a4PaperClassName } from './unified-doc-shell.js'
import { AiBlockConfigPopover } from './ai-block-popover.js'
import { PolishPopover } from './polish-popover.js'
import { clampCtxMenuPos } from './ctxmenu-pos.js'
import { consumeSharedFormatPainter, useFormatPainter, type FormatPainterSample } from './editor-format-painter.js'
import { UnifiedTableGrid, type UnifiedTableGridHandle } from './table-editor.js'
import { RotatedImage, getWorkspaceHorizontalBounds } from './ui-shared-base.js'
import { ResizableImageFrame } from './resizable-image-frame.js'
import { stepFontSizePt } from './editor-shortcuts.js'
import { deleteCoverBlockSlice, findAdjacentCoverFigureCaptionIdx, findCoverTableCaptionAboveIdx, insertCoverBlockAfter, insertCoverBlockBefore, moveCoverBlock, parseCoverBlocks, removeCoverDirectiveBlockSmart, replaceCoverBlockSlice, resolveCoverFigureCaptionAction, resolveCoverTableCaptionAction, serializeAiSlotToken, serializeCoverBlock, type CoverAiBlock, type CoverBlankBlock, type CoverBlock, type CoverBlockAlign, type CoverBlockOrientation, type CoverCaptionBlock, type CoverFormTableBlock, type CoverHeadingBlock, type CoverImageBlock, type CoverMarginsBlock, type CoverPageBreakBlock, type CoverOrientationBlock, type CoverSplitOriginRecord, type CoverTableBlock, type CoverTableStyle, type CoverTextBlock } from './coverparse.js'
import { COVER_A4_DEFAULT_IMG_CM, COVER_OVERFLOW_TOL_PX, coverWordLineHeight, type CoverPreviewLineLite } from './cover-render.js'
import { clampMarginCm, COVER_FONT_OPTIONS, COVER_SIZE_OPTIONS, CoverAutoTextarea, type CoverChapterOptionLite, CoverLiveEditable, type CoverLiveEditableHandle, type CoverVarResolver, formatMarginsDirective, type InteractivePage, marginsSame, PAGE_MARGIN_PRESETS, type ProjectFormCatalogLite, renderInteractiveTable, renderLiveRichDisplay, type ResolvedPageMargins, STD_PAGE_MARGINS, TABLE_STYLE_LABELS } from './coverblock-live.js'

export function CoverInteractivePage(props: {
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
  onReplaceImage?: (file: File, block: CoverImageBlock) => void | Promise<void>
  imgBusy?: boolean
  dir?: string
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
  const paperSize: DocPaperSize = normalizeDocPaperSize(props.page.paperSize)
  const landscape = props.page.orientation === 'landscape'
  const { widthCm: paperWCm, heightCm: paperHCm } = resolvePaperSizeCm(paperSize, props.page.orientation)
  const { widthPx: fallbackW, heightPx: fallbackH } = resolvePaperSizePx(paperSize, props.page.orientation)
  const mTop = props.page.margins.top
  const mBot = props.page.margins.bottom
  const mLeft = props.page.margins.left
  const mRight = props.page.margins.right
  const contentWidthCm = Math.max(4, Number((paperWCm - mLeft - mRight).toFixed(2)))
  const maxImgCm = contentWidthCm

  const pageRef = useRef<HTMLDivElement | null>(null)
  const marginsBtnRef = useRef<HTMLButtonElement | null>(null)
  const marginsPopRef = useRef<HTMLDivElement | null>(null)
  const [rawSize, setRawSize] = useState<{ w: number; h: number }>({
    w: fallbackW,
    h: fallbackH,
  })
  const [dragBlockId, setDragBlockId] = useState<string | null>(null)
  const [dragOverId, setDragOverId] = useState<string | null>(null)
  const [aiConfigOpenId, setAiConfigOpenId] = useState<string | null>(null)
  const activeAiAnchorRef = useRef<HTMLDivElement | null>(null)
  const [polishTarget, setPolishTarget] = useState<{
    x: number
    y: number
    block: CoverTextBlock | CoverHeadingBlock | CoverCaptionBlock | CoverAiBlock
    selectedText: string
    rangeStart?: number
    rangeEnd?: number
    isPartial: boolean
  } | null>(null)
  const [marginsOpen, setMarginsOpen] = useState(false)
  const [marginsPopPos, setMarginsPopPos] = useState<{ left: number; top: number; width: number } | null>(null)
  const [marginDraft, setMarginDraft] = useState<{ top: string; bottom: string; left: string; right: string }>(() => ({
    top: String(mTop),
    bottom: String(mBot),
    left: String(mLeft),
    right: String(mRight),
  }))
  const fltBarRef = useRef<HTMLDivElement | null>(null)
  const formatPainter = useFormatPainter()
  const replaceImgInputRef = useRef<HTMLInputElement | null>(null)
  const replaceImgTargetRef = useRef<CoverImageBlock | null>(null)
  const useRibbonPortal = props.toolbarPortalTarget != null
  const barClamp = useFloatingBarClamp(fltBarRef, props.activeId, { disabled: useRibbonPortal })
  const covBarCls = 'sw-flt-bar sw-cov-edbar' + (barClamp.flipBelow ? ' flip-below' : '')
  const covBarStyle = { '--sw-bar-shift': String(barClamp.shiftX) + 'px' } as Record<string, string>

  useEffect(() => {
    if (props.activeId == null) {
      setAiConfigOpenId(null)
      return
    }
    const targetAi = props.page.blocks.find((blk): blk is CoverAiBlock => blk.kind === 'ai' && blk.id === props.activeId)
    if (targetAi == null) {
      setAiConfigOpenId(null)
      return
    }
    const val = (props.aiSlotValues?.[targetAi.aiKey] ?? '').trim()
    setAiConfigOpenId((prev) => (val === '' || prev === targetAi.id ? targetAi.id : null))
  }, [props.activeId])

  useEffect(() => {
    if (props.activeId == null || typeof document === 'undefined') return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        if (polishTarget != null) setPolishTarget(null)
        else if (aiConfigOpenId != null) setAiConfigOpenId(null)
        else props.onSelect(null)
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [props.activeId, props.onSelect, aiConfigOpenId, polishTarget])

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

  const computeMarginsPopPos = (): { left: number; top: number; width: number } => {
    const winW = typeof window !== 'undefined' && Number.isFinite(window.innerWidth) && window.innerWidth > 0 ? window.innerWidth : 1280
    const winH = typeof window !== 'undefined' && Number.isFinite(window.innerHeight) && window.innerHeight > 0 ? window.innerHeight : 800
    const bounds = getWorkspaceHorizontalBounds(winW)
    const pad = 8
    const popW = Math.min(258, Math.max(200, bounds.maxX - bounds.minX - pad * 2))
    const popH = marginsPopRef.current != null && marginsPopRef.current.offsetHeight > 0 ? marginsPopRef.current.offsetHeight : 230
    const r = marginsBtnRef.current?.getBoundingClientRect?.()
    const rawLeft = r != null ? Math.round(r.right - popW) : Math.round(bounds.maxX - popW - pad)
    const minLeft = bounds.minX + pad
    const maxLeft = Math.max(minLeft, bounds.maxX - popW - pad)
    const left = Math.max(minLeft, Math.min(rawLeft, maxLeft))
    let top = r != null ? Math.round(r.bottom + 6) : 64
    if (r != null && top + popH > winH - pad && r.top - popH - 6 >= pad) {
      top = Math.round(r.top - popH - 6)
    }
    top = Math.max(pad, Math.min(top, Math.max(pad, winH - popH - pad)))
    return { left, top, width: popW }
  }

  useLayoutEffect(() => {
    if (!marginsOpen) return
    setMarginsPopPos(computeMarginsPopPos())
  }, [marginsOpen])

  useEffect(() => {
    if (!marginsOpen || typeof document === 'undefined') return
    const onDown = (e: MouseEvent): void => {
      const t = e.target as Node | null
      if (t != null && (marginsPopRef.current?.contains(t) || marginsBtnRef.current?.contains(t))) return
      setMarginsOpen(false)
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setMarginsOpen(false)
    }
    const onReposition = (e?: Event): void => {
      const target = e?.target as Node | null | undefined
      if (target != null && marginsPopRef.current?.contains(target)) return
      setMarginsPopPos(computeMarginsPopPos())
    }
    document.addEventListener('mousedown', onDown, true)
    document.addEventListener('keydown', onKey, true)
    if (typeof window !== 'undefined') {
      window.addEventListener('resize', onReposition)
      window.addEventListener('scroll', onReposition, true)
    }
    return () => {
      document.removeEventListener('mousedown', onDown, true)
      document.removeEventListener('keydown', onKey, true)
      if (typeof window !== 'undefined') {
        window.removeEventListener('resize', onReposition)
        window.removeEventListener('scroll', onReposition, true)
      }
    }
  }, [marginsOpen])

  useLayoutEffect(() => {
    measurePage()
  }, [props.page.blocks, props.page.orientation, paperSize, mTop, mBot, mLeft, mRight, props.activeId])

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
    const keepSize = paperSize === 'A3' ? 'A3' : undefined
    if (props.page.pageBreakBlock != null) {
      updateBlock(props.page.pageBreakBlock, {
        ...props.page.pageBreakBlock,
        orientation: nextOrient,
        paperSize: keepSize,
      })
      return
    }
    if (props.page.orientationBlock != null) {
      updateBlock(props.page.orientationBlock, {
        ...props.page.orientationBlock,
        orientation: nextOrient,
        paperSize: keepSize,
      })
      return
    }
    const first = props.page.blocks[0]
    const line = '【页面方向】' + (nextOrient === 'landscape' ? '横向' : '纵向') + (keepSize != null ? ' ' + keepSize : '')
    if (first != null) props.onChange(insertCoverBlockBefore(props.md, first, line))
    else props.onChange(insertCoverBlockAfter(props.md, null, line))
  }

  const togglePaperSize = (): void => {
    const nextSize: DocPaperSize = paperSize === 'A3' ? 'A4' : 'A3'
    const nextSizeProp: DocPaperSize | undefined = nextSize === 'A3' ? 'A3' : undefined
    if (props.page.pageBreakBlock != null) {
      updateBlock(props.page.pageBreakBlock, {
        ...props.page.pageBreakBlock,
        orientation: props.page.orientation,
        paperSize: nextSizeProp,
      })
      return
    }
    if (props.page.orientationBlock != null) {
      updateBlock(props.page.orientationBlock, {
        ...props.page.orientationBlock,
        orientation: props.page.orientation,
        paperSize: nextSizeProp,
      })
      return
    }
    const first = props.page.blocks[0]
    const line = '【页面方向】' + (landscape ? '横向' : '纵向') + (nextSizeProp != null ? ' ' + nextSizeProp : '')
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
        className: 'sw-be-btn',
        disabled: idx === 0,
        title: '上移该块',
        onMouseDown: (e: MouseEvent) => e.preventDefault(),
        onClick: (e: MouseEvent) => { e.stopPropagation(); moveBodyBlockBy(b, -1) },
      }, '↑ 上移'),
      h('button', {
        key: 'mv-dn',
        type: 'button',
        className: 'sw-be-btn',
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

  type ParaFormatFields = {
    font?: string
    westFont?: string
    size?: number
    bold?: boolean
    italic?: boolean
    underline?: boolean
    strike?: boolean
    color?: string
    align?: CoverBlockAlign
    firstLineIndent?: number
    lineSpacing?: number
    spaceBefore?: number
    spaceAfter?: number
  }

  const textDecoOf = (underline?: boolean, strike?: boolean): string | undefined => {
    const parts: string[] = []
    if (underline === true) parts.push('underline')
    if (strike === true) parts.push('line-through')
    return parts.length > 0 ? parts.join(' ') : undefined
  }

  const applyFormatPainterToCoverBlock = (
    target: CoverTextBlock | CoverHeadingBlock | CoverCaptionBlock | CoverAiBlock,
  ): boolean => {
    if (formatPainter.mode === 'off' || formatPainter.sample?.kind !== 'text-block') return false
    const s = formatPainter.sample
    const mappedAlign: CoverBlockAlign | undefined = s.align === 'justify' ? 'both' : s.align
    const patch: Partial<ParaFormatFields> = {
      ...(s.font != null ? { font: s.font } : {}),
      ...(s.size != null ? { size: s.size } : {}),
      ...(s.inline?.bold != null ? { bold: s.inline.bold } : {}),
      ...(s.inline?.italic != null ? { italic: s.inline.italic } : {}),
      ...(s.inline?.underline != null ? { underline: s.inline.underline } : {}),
      ...(s.inline?.strike != null ? { strike: s.inline.strike } : {}),
      ...(s.color != null ? { color: s.color } : {}),
      ...(mappedAlign != null ? { align: mappedAlign } : {}),
      ...(s.lineSpacing != null ? { lineSpacing: s.lineSpacing } : {}),
      ...(target.kind === 'text' || target.kind === 'ai'
        ? (s.firstLineIndent != null ? { firstLineIndent: s.firstLineIndent } : {})
        : {}),
    }
    updateBlock(target, { ...target, ...patch })
    const wasOnce = formatPainter.mode === 'once'
    consumeSharedFormatPainter()
    if (wasOnce) props.onToast('已应用格式刷样式')
    return true
  }

  const handleAddOrFocusCoverFigureCaption = (imgBlock: CoverImageBlock): void => {
    const imgIdx = props.allBlocks.findIndex((x) => x.id === imgBlock.id)
    if (imgIdx < 0) return
    const res = resolveCoverFigureCaptionAction(props.md, props.allBlocks, imgIdx)
    if (res == null) return
    if (res.action === 'insert') {
      props.onChange(res.nextMd)
      if (res.targetId !== '') props.onSelect(res.targetId, 'end', true)
      return
    }
    props.onSelect(res.targetId, 'end', true)
  }

  const handleAddOrFocusCoverTableCaption = (tblBlock: CoverTableBlock): void => {
    const tblIdx = props.allBlocks.findIndex((x) => x.id === tblBlock.id)
    if (tblIdx < 0) return
    const res = resolveCoverTableCaptionAction(props.md, props.allBlocks, tblIdx)
    if (res == null) return
    if (res.action === 'insert') {
      props.onChange(res.nextMd)
      if (res.targetId !== '') props.onSelect(res.targetId, 'end', true)
      return
    }
    props.onSelect(res.targetId, 'end', true)
  }

  const nextCoverAiKey = (): string => {
    const used = new Set(props.allBlocks.filter((x): x is CoverAiBlock => x.kind === 'ai').map((x) => x.aiKey))
    let idx = used.size + 1
    while (used.has('AI段落' + String(idx))) idx += 1
    return 'AI段落' + String(idx)
  }

  const renderBlockInsertDrop = (b: CoverBlock): unknown => h(DocInsertToolbar, {
    key: 'cov-ins-drop',
    btnClassName: 'sw-be-btn',
    onInsertParagraph: () => props.onChange(insertCoverBlockAfter(props.md, b, '【段落】')),
    onInsertHeading: () => props.onChange(insertCoverBlockAfter(props.md, b, '【标题1】新标题')),
    onInsertTable: () => props.onChange(insertCoverBlockAfter(props.md, b, '【封面表格|全网格】\n| 列1 | 列2 |\n| :-- | :-- |\n|  |  |')),
    onInsertBlank: () => props.onChange(insertCoverBlockAfter(props.md, b, '【封面空行】')),
    onInsertFigureCaption: () => props.onChange(insertCoverBlockAfter(props.md, b, '【图注】图 1 示例图注')),
    onInsertTableCaption: () => props.onChange(insertCoverBlockAfter(props.md, b, '【表注】表 1 示例表注')),
    formFields: props.formCatalog?.fields,
    onInsertFormField: (props.formCatalog?.fields.length ?? 0) > 0
      ? (k, lbl) => props.onChange(insertCoverBlockAfter(props.md, b, '【段落】' + lbl + '：{{' + k + '}}'))
      : undefined,
    formTables: props.formCatalog?.tables,
    onInsertFormTable: (props.formCatalog?.tables.length ?? 0) > 0
      ? (k) => props.onChange(insertCoverBlockAfter(props.md, b, '【动态表格|全网格】' + k))
      : undefined,
    onInsertAiBlock: props.enableAiBlock !== false
      ? () => {
        const tok = serializeAiSlotToken(nextCoverAiKey(), '请结合项目资料与依赖章节，撰写本块正文内容。', [])
        props.onChange(insertCoverBlockAfter(props.md, b, tok))
      }
      : undefined,
    onInsertPageBreak: () => props.onChange(insertCoverBlockAfter(props.md, b, '【封面分页】')),
    onInsertLandscape: () => props.onChange(insertCoverBlockAfter(props.md, b, '【封面分页|横向】')),
    onInsertPortrait: () => props.onChange(insertCoverBlockAfter(props.md, b, '【封面分页|纵向】')),
  })

  const openCoverBlockPolish = (
    b: CoverTextBlock | CoverHeadingBlock | CoverCaptionBlock | CoverAiBlock,
    btnEl: HTMLElement | null,
  ): void => {
    const fullText = b.kind === 'ai' ? (props.aiSlotValues?.[b.aiKey] ?? '') : b.text
    if (fullText.trim() === '') {
      props.onToast('当前块内容为空，暂无法润色')
      return
    }
    let rangeStart: number | undefined
    let rangeEnd: number | undefined
    let selectedText = fullText
    let isPartial = false
    if (b.kind !== 'ai') {
      const sel = props.isLiveMode ? props.activeLiveSelRef.current : props.activeTextSelRef.current
      if (sel != null && sel.blockId === b.id && sel.end > sel.start) {
        const sub = fullText.slice(sel.start, sel.end)
        if (sub.trim() !== '' && sub.trim() !== fullText.trim()) {
          selectedText = sub
          rangeStart = sel.start
          rangeEnd = sel.end
          isPartial = true
        }
      }
    }
    const r = btnEl?.getBoundingClientRect?.()
    const pos = clampCtxMenuPos(
      r != null ? Math.round(r.left) : 160,
      r != null ? Math.round(r.bottom + 6) : 160,
      460,
      300,
    )
    setPolishTarget({
      x: pos.left,
      y: pos.top,
      block: b,
      selectedText,
      rangeStart,
      rangeEnd,
      isPartial,
    })
  }

  const coverTypeOptions = [
    { value: 'text', label: '段落' },
    ...[1, 2, 3, 4, 5, 6].map((lv) => ({ value: 'heading:' + String(lv), label: '标题 ' + String(lv), group: '章节标题（样式库）' })),
    { value: 'figureCaption', label: '图注', group: '图注 / 表注' },
    { value: 'tableCaption', label: '表注', group: '图注 / 表注' },
  ]

  const renderParaFormatControls = (
    b: CoverTextBlock | CoverHeadingBlock | CoverCaptionBlock | CoverAiBlock,
    st: { font: string; bold: boolean; italic: boolean; underline: boolean; strike: boolean; size: number; color?: string; lineSpacing: number; firstLineIndent?: number },
    effAlign: CoverBlockAlign,
    onPatch: (patch: Partial<ParaFormatFields>) => void,
    opts?: {
      showIndent?: boolean
      blockKind?: 'paragraph' | 'heading' | 'caption'
      typeCode?: string
      onTypeChange?: (code: string) => void
      canPolish?: boolean
      extraSlots?: readonly unknown[]
      moreMenuItems?: readonly unknown[]
      onDelete?: () => void
    },
  ): unknown[] => {
    const hasExplicitStyle =
      b.font != null || b.westFont != null || b.size != null || b.bold != null || b.italic != null
      || b.underline != null || b.strike != null
      || b.color != null || b.align != null || b.firstLineIndent != null || b.lineSpacing != null
      || b.spaceBefore != null || b.spaceAfter != null
    const showIndent = opts?.showIndent !== false
    return renderUnifiedTextFormatControls({
      blockType: opts?.typeCode != null && opts.onTypeChange != null
        ? {
          value: opts.typeCode,
          options: coverTypeOptions,
          title: '切换块类型（段落 / 1-6级标题 / 图注 / 表注）',
          menuMinWidth: 140,
          onChange: opts.onTypeChange,
        }
        : undefined,
      font: {
        value: b.font ?? '',
        defaultLabel: '跟随格式',
        options: COVER_FONT_OPTIONS,
        title: '选择字体（默认跟随格式库）',
        onChange: (font) => onPatch({ font }),
      },
      fontSize: {
        value: b.size,
        defaultSizePt: st.size,
        options: COVER_SIZE_OPTIONS,
        title: '选择字号（默认跟随格式库，Ctrl+[ / Ctrl+] 步进）',
        onChange: (size) => onPatch({ size }),
      },
      inline: {
        boldActive: st.bold,
        italicActive: st.italic,
        underlineActive: st.underline,
        strikeActive: st.strike,
        onToggleBold: () => onPatch({ bold: !st.bold }),
        onToggleItalic: () => onPatch({ italic: !st.italic }),
        onToggleUnderline: () => onPatch({ underline: !st.underline }),
        onToggleStrike: () => onPatch({ strike: !st.strike }),
        color: b.color,
        onSelectColor: (hex) => onPatch({ color: hex }),
        onClearColor: () => onPatch({ color: undefined }),
      },
      formatPainter: {
        compact: !useRibbonPortal,
        toast: props.onToast,
        onSample: (): FormatPainterSample => ({
          kind: 'text-block',
          blockKind: opts?.blockKind ?? 'paragraph',
          font: b.font ?? st.font,
          size: b.size ?? st.size,
          align: effAlign === 'both' ? 'justify' : effAlign,
          ...(showIndent ? { firstLineIndent: b.firstLineIndent ?? st.firstLineIndent } : {}),
          lineSpacing: b.lineSpacing ?? st.lineSpacing,
          color: b.color ?? st.color,
          inline: {
            bold: st.bold,
            italic: st.italic,
            underline: st.underline,
            strike: st.strike,
          },
        }),
      },
      align: {
        value: effAlign,
        toggleOff: false,
        justifyValue: 'both',
        onChange: (next) => {
          if (next != null) onPatch({ align: (next === 'justify' ? 'both' : next) as CoverBlockAlign })
        },
      },
      firstLineIndent: showIndent
        ? {
          value: b.firstLineIndent,
          defaultChars: props.format?.body?.firstLineIndent ?? 0,
          onChange: (firstLineIndent) => onPatch({ firstLineIndent }),
        }
        : undefined,
      lineSpacing: {
        value: b.lineSpacing,
        onChange: (lineSpacing) => onPatch({ lineSpacing }),
      },
      clearFormat: {
        disabled: !hasExplicitStyle,
        title: '清除格式 (Ctrl+\\，重置为跟随文档格式)',
        onClick: () => onPatch({
          font: undefined,
          westFont: undefined,
          size: undefined,
          bold: undefined,
          italic: undefined,
          underline: undefined,
          strike: undefined,
          color: undefined,
          align: undefined,
          firstLineIndent: undefined,
          lineSpacing: undefined,
          spaceBefore: undefined,
          spaceAfter: undefined,
        }),
      },
      insertSlot: renderBlockInsertDrop(b),
      polish: opts?.canPolish !== false
        ? {
          disabled: polishTarget != null,
          title: 'AI 润色当前文字或选区',
          onClick: (btnEl) => openCoverBlockPolish(b, btnEl),
        }
        : undefined,
      extraSlots: opts?.extraSlots,
      moreMenuItems: opts?.moreMenuItems,
      onDelete: opts?.onDelete,
      btnClassName: 'sw-be-btn',
      selectClassName: 'sw-be-sel',
    })
  }

  const renderAiBlock = (b: CoverAiBlock): unknown => {
    const active = props.activeId === b.id
    const rawSlotValue = props.aiSlotValues?.[b.aiKey] ?? ''
    const generatedText = rawSlotValue.trim()
    const generating = props.aiGeneratingKeys?.includes(b.aiKey) === true
    const chapters = props.chapters ?? []
    const bodyFmt = props.format?.body
    const st = resolveCoverTextStyle(b, bodyFmt)
    const effIndent = st.firstLineIndent != null && Number.isFinite(st.firstLineIndent) ? Math.max(0, st.firstLineIndent) : 0
    const effAlign: CoverBlockAlign = b.align
      ?? (bodyFmt?.align === 'both' || bodyFmt?.align === 'justify' ? 'both' : (bodyFmt?.align ?? 'both'))
    const aiDeco = textDecoOf(st.underline, st.strike)
    const paraStyle: Record<string, string | number> = {
      fontFamily: cssFontFamily(st.font, st.westFont),
      fontSize: String(st.size) + 'pt',
      fontWeight: st.bold ? 700 : 400,
      ...(st.italic ? { fontStyle: 'italic' } : {}),
      ...(aiDeco != null ? { textDecoration: aiDeco } : {}),
      lineHeight: coverWordLineHeight(st.lineSpacing),
      textAlign: effAlign === 'both' ? 'justify' : effAlign,
      textIndent: effIndent > 0 ? String(effIndent) + 'em' : '0',
      marginTop: String(st.spaceBefore) + 'pt',
      marginBottom: String(st.spaceAfter) + 'pt',
      whiteSpace: 'pre-wrap',
      overflowWrap: 'anywhere',
      color: st.color ?? '#111827',
    }
    const configOpen = active && aiConfigOpenId === b.id

    const formatToolbar = active
      ? renderBlockBar('AI段落编辑工具条', renderParaFormatControls(
        b,
        st,
        effAlign,
        (patch) => updateBlock(b, { ...b, ...patch }),
        {
          canPolish: generatedText !== '' && props.onUpdateAiSlotValue != null,
          extraSlots: [
            h('button', {
              key: 'ai-cfg',
              type: 'button',
              'data-sw-ai-cfg-trigger': '1',
              className: 'sw-be-btn sw-cov-ai-cfgbtn' + (configOpen ? ' on' : ''),
              title: configOpen ? '收起 AI段落配置' : '打开 AI段落配置（提示词与参考素材）',
              onMouseDown: (e: MouseEvent) => e.preventDefault(),
              onClick: () => setAiConfigOpenId((prev) => (prev === b.id ? null : b.id)),
            }, '✨ AI段落配置'),
            props.onRegenerateAiSlot != null
              ? h('button', {
                key: 'ai-regen',
                type: 'button',
                className: 'sw-be-btn',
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
          ],
          moreMenuItems: renderCoverBlockMoreItems(b),
          onDelete: () => { props.onChange(deleteCoverBlockSlice(props.md, b)); props.onSelect(null) },
        },
      ))
      : null

    const popover = h(AiBlockConfigPopover, {
      open: configOpen,
      anchorRef: activeAiAnchorRef,
      blockName: b.aiKey,
      prompt: b.prompt,
      deps: b.deps,
      chapters,
      generating,
      hasGeneratedText: generatedText !== '',
      headerExtra: renderMoveButtons(b),
      repositionDeps: [props.deskW, props.deskH, props.fitMode, b.id],
      onChangeBlockName: (nextName) => updateBlock(b, { ...b, aiKey: nextName }),
      onChangePrompt: (nextPrompt) => updateBlock(b, { ...b, prompt: nextPrompt }),
      onChangeDeps: (nextDeps) => updateBlock(b, { ...b, deps: nextDeps }),
      onGenerate: props.onRegenerateAiSlot != null
        ? () => props.onRegenerateAiSlot?.({ key: b.aiKey, prompt: b.prompt, deps: b.deps })
        : undefined,
      onDelete: () => {
        setAiConfigOpenId(null)
        props.onChange(deleteCoverBlockSlice(props.md, b))
        props.onSelect(null)
      },
      onClose: () => setAiConfigOpenId(null),
    })

    const cfgBadge = h('button', {
      type: 'button',
      'data-sw-ai-cfg-trigger': '1',
      className: 'sw-cov-ai-badge' + (generating ? ' busy' : '') + (configOpen ? ' on' : ''),
      title: configOpen ? '收起 AI段落配置' : '打开 AI段落配置（提示词与参考素材）',
      onMouseDown: (e: MouseEvent) => { e.preventDefault(); e.stopPropagation() },
      onClick: (e: MouseEvent) => {
        e.stopPropagation()
        if (!active) {
          setAiConfigOpenId(b.id)
          props.onSelect(b.id)
        } else {
          setAiConfigOpenId((prev) => (prev === b.id ? null : b.id))
        }
      },
    },
      generating ? h('span', { className: 'sw-spin' }) : null,
      generating ? 'AI 生成中…' : '✨ AI段落配置',
    )

    // 状态 1：未生成内容时，以极轻量紧凑单行占位块呈现，点击直接打开配置浮窗
    if (generatedText === '') {
      return h('div', {
        key: b.id,
        ref: active ? activeAiAnchorRef : undefined,
        'data-sw-ai-cfg-trigger': '1',
        className: 'sw-cov-ai-wrap' + (active ? ' active' : ''),
        onClick: (e: MouseEvent) => {
          e.stopPropagation()
          if (!active) {
            setAiConfigOpenId(b.id)
            props.onSelect(b.id)
          } else {
            setAiConfigOpenId((prev) => (prev === b.id ? null : b.id))
          }
        },
      },
        formatToolbar,
        h('div', {
          className: 'sw-cov-ai-placeholder' + (active ? ' active' : ''),
          title: '点击配置提示词并生成正文',
        },
          h('span', { className: 'sw-cov-ai-ph-key' }, '✨ {{AI段落：' + b.aiKey + '}}'),
          generating
            ? h('span', { className: 'sw-cov-ai-ph-hint' }, h('span', { className: 'sw-spin' }), 'AI 生成中…')
            : h('span', { className: 'sw-cov-ai-ph-hint' }, '点击配置提示词并生成'),
        ),
        popover,
      )
    }

    // 状态 2：已生成内容时，未选中按真实文档排版渲染，右上角胶囊可直达配置，点击正文原地编辑
    if (!active) {
      return h('div', {
        key: b.id,
        className: 'sw-cov-ai-wrap sw-cov-ai-rendered',
        title: '点击直接在纸面编辑正文，或点击右上角「✨ AI段落配置」调整提示词',
        onClick: (e: MouseEvent) => {
          e.stopPropagation()
          if (applyFormatPainterToCoverBlock(b)) return
          props.onSelect(b.id)
        },
      },
        cfgBadge,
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
      ref: activeAiAnchorRef,
      className: 'sw-cov-ai-wrap sw-cov-ai-rendered active',
      onClick: (e: MouseEvent) => e.stopPropagation(),
    },
      formatToolbar,
      cfgBadge,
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

  const renderImageEditorBar = (b: CoverImageBlock): unknown => {
    const imgIdx = b.role === 'body' ? props.allBlocks.findIndex((x) => x.id === b.id) : -1
    const hasFigCap = imgIdx >= 0 && findAdjacentCoverFigureCaptionIdx(props.allBlocks, imgIdx) >= 0
    return renderBlockBar('图片编辑工具条', renderUnifiedImageFormatControls({
      width: {
        value: b.width,
        defaultDisplayCm: COVER_A4_DEFAULT_IMG_CM,
        maxCm: maxImgCm,
        presets: [4, 8, 14],
        onChange: (nextW) => updateBlock(b, { ...b, width: nextW }),
      },
      align: {
        value: b.align === 'both' ? 'center' : (b.align ?? 'center'),
        onChange: (nextAlign) => updateBlock(b, { ...b, align: nextAlign }),
      },
      caption: b.role === 'body'
        ? {
          hasCaption: hasFigCap,
          onClick: () => handleAddOrFocusCoverFigureCaption(b),
        }
        : undefined,
      rotate: {
        value: (b.rotate ?? 0) as 0 | 90 | 180 | 270,
        onChange: (nextRot) => updateBlock(b, { ...b, rotate: nextRot === 0 ? undefined : nextRot }),
      },
      replace: props.onReplaceImage != null
        ? {
          busy: props.imgBusy === true,
          title: '从本地选择新图片替换当前图片',
          onClick: () => {
            replaceImgTargetRef.current = b
            replaceImgInputRef.current?.click()
          },
        }
        : undefined,
      insertSlot: b.role === 'body' ? renderBlockInsertDrop(b) : undefined,
      onDelete: () => { props.onChange(deleteCoverBlockSlice(props.md, b)); props.onSelect(null) },
    }))
  }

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

  /** 收拢进统一 `⋯` 更多菜单的封面块结构微调项（实值态软换行、上下插空行、上下移块） */
  const renderCoverBlockMoreItems = (
    b: CoverBlock,
    liveTextBlock?: CoverTextBlock | CoverHeadingBlock | CoverCaptionBlock,
  ): unknown[] => {
    const onDown = (e: MouseEvent): void => e.preventDefault()
    const items: unknown[] = []
    if (liveTextBlock != null && props.isLiveMode) {
      items.push(
        h('button', {
          key: 'more-live-br',
          type: 'button',
          role: 'menuitem',
          className: 'sw-tb-selopt',
          title: '在当前光标处插入段内软换行（同 Shift+Enter；光标在动态字段内也可直接字间换行并保留绑定）',
          onMouseDown: onDown,
          onClick: () => triggerLiveBreak(liveTextBlock),
        },
          h('span', { className: 'sw-tb-selopt-chk', 'aria-hidden': 'true' }, ''),
          h('span', { className: 'sw-tb-selopt-main' }, '段内软换行'),
          h('span', { className: 'sw-tb-selopt-sub' }, 'Shift+Enter'),
        ),
        h('button', {
          key: 'more-blank-up',
          type: 'button',
          role: 'menuitem',
          className: 'sw-tb-selopt',
          onMouseDown: onDown,
          onClick: () => props.onChange(insertCoverBlockBefore(props.md, b, '【封面空行】')),
        },
          h('span', { className: 'sw-tb-selopt-chk', 'aria-hidden': 'true' }, ''),
          h('span', { className: 'sw-tb-selopt-main' }, '在上方插入空行'),
        ),
        h('button', {
          key: 'more-blank-dn',
          type: 'button',
          role: 'menuitem',
          className: 'sw-tb-selopt',
          onMouseDown: onDown,
          onClick: () => props.onChange(insertCoverBlockAfter(props.md, b, '【封面空行】')),
        },
          h('span', { className: 'sw-tb-selopt-chk', 'aria-hidden': 'true' }, ''),
          h('span', { className: 'sw-tb-selopt-main' }, '在下方插入空行'),
        ),
      )
    }
    const idx = bodyBlocks.findIndex((x) => x.id === b.id)
    if (idx >= 0 && bodyBlocks.length > 1) {
      if (items.length > 0) {
        items.push(h('div', { key: 'more-sep-mv', className: 'sw-flt-drop-sep', role: 'separator' }))
      }
      items.push(
        h('button', {
          key: 'more-mv-up',
          type: 'button',
          role: 'menuitem',
          className: 'sw-tb-selopt',
          disabled: idx === 0,
          onMouseDown: onDown,
          onClick: () => moveBodyBlockBy(b, -1),
        },
          h('span', { className: 'sw-tb-selopt-chk', 'aria-hidden': 'true' }, ''),
          h('span', { className: 'sw-tb-selopt-main' }, '上移一块'),
        ),
        h('button', {
          key: 'more-mv-dn',
          type: 'button',
          role: 'menuitem',
          className: 'sw-tb-selopt',
          disabled: idx === bodyBlocks.length - 1,
          onMouseDown: onDown,
          onClick: () => moveBodyBlockBy(b, 1),
        },
          h('span', { className: 'sw-tb-selopt-chk', 'aria-hidden': 'true' }, ''),
          h('span', { className: 'sw-tb-selopt-main' }, '下移一块'),
        ),
      )
    }
    return items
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

  const renderTextBlock = (b: CoverTextBlock): unknown => {
    const st = resolveCoverTextStyle(b, props.format?.body)
    const effIndent = st.firstLineIndent != null && Number.isFinite(st.firstLineIndent) ? Math.max(0, st.firstLineIndent) : 0
    const active = props.activeId === b.id
    const isLiveLayout = props.isLiveMode
    const txtDeco = textDecoOf(st.underline, st.strike)
    const typoStyle = {
      fontFamily: cssFontFamily(st.font, st.westFont),
      fontSize: String(st.size) + 'pt',
      fontWeight: st.bold ? 700 : 400,
      ...(st.italic ? { fontStyle: 'italic' } : {}),
      ...(txtDeco != null ? { textDecoration: txtDeco } : {}),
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
        onClick: (e: MouseEvent) => {
          e.stopPropagation()
          if (applyFormatPainterToCoverBlock(b)) return
          props.onSelect(b.id)
        },
      }, isLiveLayout
        ? renderLiveRichDisplay(b.text, props.varResolver)
        : (displayText === '\u00a0' ? '\u00a0' : renderInlineRich(displayText)))
    }

    return h('div', {
      key: b.id,
      className: 'sw-cov-edwrap active' + (isLiveLayout ? ' is-live' : ''),
      style: { marginTop: typoStyle.marginTop, marginBottom: typoStyle.marginBottom },
      onClick: (e: MouseEvent) => e.stopPropagation(),
    },
      renderBlockBar('段落编辑工具条', renderParaFormatControls(
        b,
        st,
        st.align,
        (patch) => updateBlock(b, { ...b, ...patch }),
        {
          typeCode: 'text',
          onTypeChange: (v) => switchBlockType(b, v),
          moreMenuItems: renderCoverBlockMoreItems(b, b),
          onDelete: () => { props.onChange(deleteCoverBlockSlice(props.md, b)); props.onSelect(null, 'end', true) },
        },
      )),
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
    const st = resolveCoverTextStyle(b, {
      font: fmtH?.font ?? props.format?.body.font ?? '黑体',
      westFont: fmtH?.westFont ?? props.format?.body.westFont ?? 'Times New Roman',
      size: fmtH?.size ?? Math.max(12, 22 - (lv - 1) * 2),
      bold: fmtH?.bold ?? true,
      align: fmtH?.align === 'both' ? 'left' : (fmtH?.align ?? 'left'),
      lineSpacing: fmtH?.lineSpacing ?? 1.25,
      spaceBefore: fmtH?.spaceBefore ?? 10,
      spaceAfter: fmtH?.spaceAfter ?? 6,
      firstLineIndent: 0,
    })
    const align = st.align
    const active = props.activeId === b.id
    const isLiveLayout = props.isLiveMode
    const prefix = props.format?.headingNumbering
      ? headingPrefixOf(props.format.headingNumbering, lv, Array.from({ length: lv }, () => 1))
      : ''
    const hDeco = textDecoOf(st.underline, st.strike)
    const typoStyle = {
      fontFamily: cssFontFamily(st.font, st.westFont),
      fontSize: String(st.size) + 'pt',
      fontWeight: st.bold ? 700 : 400,
      ...(st.italic ? { fontStyle: 'italic' } : {}),
      ...(hDeco != null ? { textDecoration: hDeco } : {}),
      ...(st.color != null ? { color: st.color } : {}),
      textAlign: align === 'both' ? ('justify' as const) : align,
      lineHeight: coverWordLineHeight(st.lineSpacing),
      marginTop: String(st.spaceBefore) + 'pt',
      marginBottom: String(st.spaceAfter) + 'pt',
    }
    if (!active) {
      const cleanRaw = prefix !== '' ? stripLeadingHeadingNumber(b.text) : b.text
      return h('div', {
        key: b.id,
        className: 'sw-covline sw-cov-edblock',
        style: typoStyle,
        title: '点击编辑标题 ' + String(lv),
        onClick: (e: MouseEvent) => {
          e.stopPropagation()
          if (applyFormatPainterToCoverBlock(b)) return
          props.onSelect(b.id)
        },
      },
        prefix !== '' ? prefix : null,
        cleanRaw !== ''
          ? (isLiveLayout ? renderLiveRichDisplay(cleanRaw, props.varResolver) : cleanRaw)
          : '（空标题）',
      )
    }
    return h('div', {
      key: b.id,
      className: 'sw-cov-edwrap active' + (isLiveLayout ? ' is-live' : ''),
      style: { marginTop: typoStyle.marginTop, marginBottom: typoStyle.marginBottom },
      onClick: (e: MouseEvent) => e.stopPropagation(),
    },
      renderBlockBar('标题编辑工具条', renderParaFormatControls(
        b,
        st,
        align,
        (patch) => updateBlock(b, { ...b, ...patch }),
        {
          showIndent: false,
          blockKind: 'heading',
          typeCode: 'heading:' + String(lv),
          onTypeChange: (v) => switchBlockType(b, v),
          moreMenuItems: renderCoverBlockMoreItems(b, b),
          onDelete: () => { props.onChange(deleteCoverBlockSlice(props.md, b)); props.onSelect(null) },
        },
      )),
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
              onToggleBold: () => updateBlock(b, { ...b, bold: !st.bold }),
              onToggleItalic: () => updateBlock(b, { ...b, italic: !st.italic }),
              onClearBlockFormat: () => updateBlock(b, { ...b, font: undefined, size: undefined, bold: undefined, italic: undefined, underline: undefined, strike: undefined, color: undefined }),
              onSetAlign: (al) => updateBlock(b, { ...b, align: al }),
              allowJustify: true,
              onStepFontSize: (delta) => updateBlock(b, { ...b, size: stepFontSizePt(st.size, delta) }),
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
            onToggleBold: () => updateBlock(b, { ...b, bold: !st.bold }),
            onToggleItalic: () => updateBlock(b, { ...b, italic: !st.italic }),
            onClearBlockFormat: () => updateBlock(b, { ...b, font: undefined, size: undefined, bold: undefined, italic: undefined, underline: undefined, strike: undefined, color: undefined }),
            onSetAlign: (al) => updateBlock(b, { ...b, align: al }),
            allowJustify: true,
            onStepFontSize: (delta) => updateBlock(b, { ...b, size: stepFontSizePt(st.size, delta) }),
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
          onToggleBold: () => updateBlock(b, { ...b, bold: !st.bold }),
          onToggleItalic: () => updateBlock(b, { ...b, italic: !st.italic }),
          onClearBlockFormat: () => updateBlock(b, { ...b, font: undefined, size: undefined, bold: undefined, italic: undefined, underline: undefined, strike: undefined, color: undefined }),
          onSetAlign: (al) => updateBlock(b, { ...b, align: al }),
          allowJustify: true,
          onStepFontSize: (delta) => updateBlock(b, { ...b, size: stepFontSizePt(st.size, delta) }),
        }),
    )
  }

  const renderCaptionBlock = (b: CoverCaptionBlock): unknown => {
    const cap = b.kind === 'figureCaption' ? props.format?.figureCaption : props.format?.tableCaption
    const st = resolveCoverTextStyle(b, {
      font: cap?.font ?? props.format?.body.font ?? '黑体',
      westFont: cap?.westFont ?? props.format?.body.westFont ?? 'Times New Roman',
      size: cap?.size ?? 10.5,
      bold: cap?.bold ?? false,
      align: cap?.align === 'both' ? 'center' : (cap?.align ?? 'center'),
      lineSpacing: 1.15,
      spaceBefore: 4,
      spaceAfter: 6,
      firstLineIndent: 0,
    })
    const align = st.align
    const active = props.activeId === b.id
    const isLiveLayout = props.isLiveMode
    const capDeco = textDecoOf(st.underline, st.strike)
    const typoStyle = {
      fontFamily: cssFontFamily(st.font, st.westFont),
      fontSize: String(st.size) + 'pt',
      fontWeight: st.bold ? 700 : 400,
      ...(st.italic ? { fontStyle: 'italic' } : {}),
      ...(capDeco != null ? { textDecoration: capDeco } : {}),
      ...(st.color != null ? { color: st.color } : {}),
      textAlign: align === 'both' ? ('justify' as const) : align,
      lineHeight: coverWordLineHeight(st.lineSpacing),
      marginTop: String(st.spaceBefore) + 'pt',
      marginBottom: String(st.spaceAfter) + 'pt',
    }
    if (!active) {
      return h('div', {
        key: b.id,
        className: 'sw-covline sw-cov-edblock',
        style: typoStyle,
        title: '点击编辑' + (b.kind === 'figureCaption' ? '图注' : '表注'),
        onClick: (e: MouseEvent) => {
          e.stopPropagation()
          if (applyFormatPainterToCoverBlock(b)) return
          props.onSelect(b.id)
        },
      }, b.text !== ''
        ? (isLiveLayout ? renderLiveRichDisplay(b.text, props.varResolver) : renderInlineRich(b.text))
        : '（空注）')
    }
    return h('div', {
      key: b.id,
      className: 'sw-cov-edwrap active' + (isLiveLayout ? ' is-live' : ''),
      onClick: (e: MouseEvent) => e.stopPropagation(),
    },
      renderBlockBar('题注编辑工具条', renderParaFormatControls(
        b,
        st,
        align,
        (patch) => updateBlock(b, { ...b, ...patch }),
        {
          showIndent: false,
          blockKind: 'caption',
          typeCode: b.kind,
          onTypeChange: (v) => switchBlockType(b, v),
          moreMenuItems: renderCoverBlockMoreItems(b, b),
          onDelete: () => { props.onChange(deleteCoverBlockSlice(props.md, b)); props.onSelect(null) },
        },
      )),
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
          onToggleBold: () => updateBlock(b, { ...b, bold: !st.bold }),
          onToggleItalic: () => updateBlock(b, { ...b, italic: !st.italic }),
          onClearBlockFormat: () => updateBlock(b, { ...b, font: undefined, size: undefined, bold: undefined, italic: undefined, underline: undefined, strike: undefined, color: undefined }),
          onSetAlign: (al) => updateBlock(b, { ...b, align: al }),
          allowJustify: true,
          onStepFontSize: (delta) => updateBlock(b, { ...b, size: stepFontSizePt(st.size, delta) }),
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
          onToggleBold: () => updateBlock(b, { ...b, bold: !st.bold }),
          onToggleItalic: () => updateBlock(b, { ...b, italic: !st.italic }),
          onClearBlockFormat: () => updateBlock(b, { ...b, font: undefined, size: undefined, bold: undefined, italic: undefined, underline: undefined, strike: undefined, color: undefined }),
          onSetAlign: (al) => updateBlock(b, { ...b, align: al }),
          allowJustify: true,
          onStepFontSize: (delta) => updateBlock(b, { ...b, size: stepFontSizePt(st.size, delta) }),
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
            className: 'sw-be-btn danger',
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
    const active = props.activeId === b.id
    return h('div', {
      key: b.id,
      className: 'sw-cov-edblank' + (active ? ' active' : ''),
      onClick: (e: MouseEvent) => { e.stopPropagation(); props.onSelect(active ? null : b.id) },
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
          className: 'sw-be-btn',
          title: '增加一行空行',
          onClick: (e: MouseEvent) => { e.stopPropagation(); updateBlock(b, { ...b, count: Math.min(30, n + 1) }) },
        }, '+'),
        h('button', {
          type: 'button',
          className: 'sw-be-btn',
          title: n > 1 ? '减少一行空行' : '删除该空行',
          onClick: (e: MouseEvent) => {
            e.stopPropagation()
            if (n > 1) updateBlock(b, { ...b, count: n - 1 })
            else props.onChange(deleteCoverBlockSlice(props.md, b))
          },
        }, '−'),
        h('button', {
          type: 'button',
          className: 'sw-be-btn danger',
          onClick: (e: MouseEvent) => { e.stopPropagation(); props.onChange(deleteCoverBlockSlice(props.md, b)) },
        }, '删除'),
      ),
    )
  }

  const renderBodyImage = (b: CoverImageBlock): unknown => {
    const imgW = b.width != null && b.width > 0 ? Math.min(b.width, maxImgCm) : COVER_A4_DEFAULT_IMG_CM
    const url = resolveImgUrl(b.path)
    const active = props.activeId === b.id
    const align: 'left' | 'center' | 'right' = b.align === 'left' || b.align === 'right' ? b.align : 'center'
    return h('div', {
      key: b.id,
      className: 'sw-covimg sw-cov-edblock' + (active ? ' active' : ''),
      style: b.align != null ? { textAlign: b.align } : undefined,
      title: '点击调整图片宽度与对齐',
      onClick: (e: MouseEvent) => { e.stopPropagation(); props.onSelect(active ? null : b.id) },
    },
      active ? renderImageEditorBar(b) : null,
      url !== ''
        ? h(ResizableImageFrame, {
          enabled: active,
          align,
          currentWidthCm: imgW,
          maxWidthCm: maxImgCm,
          onCommitWidthCm: (nextCm) => {
            updateBlock(b, { ...b, width: Math.min(maxImgCm, nextCm) })
            measurePage()
          },
          renderImage: (liveWidthCm) => h(RotatedImage, {
            key: b.id + ':' + url,
            src: url,
            alt: '封面图片',
            rotate: b.rotate,
            style: { width: String(liveWidthCm ?? imgW) + 'cm' },
            onLoad: measurePage,
          }),
        })
        : h('span', { className: 'sw-dim' }, '[图片] ' + b.path),
    )
  }

  const renderTableBlock = (b: CoverTableBlock): unknown => {
    const active = props.activeId === b.id
    const styleLbl = b.tableStyle != null ? TABLE_STYLE_LABELS[b.tableStyle] : (b.borderless ? '无边框' : '')
    const effTblStyle = b.tableStyle ?? (b.borderless ? 'borderless' : undefined)
    const tblIdx = props.allBlocks.findIndex((x) => x.id === b.id)
    const hasTableCaption = tblIdx >= 0 && findCoverTableCaptionAboveIdx(props.allBlocks, tblIdx) >= 0
    if (active) {
      return h('div', {
        key: b.id,
        className: 'sw-cov-edtbl active',
        onClick: (e: MouseEvent) => e.stopPropagation(),
      },
        h(UnifiedTableGrid, {
          tableId: b.id,
          mode: 'inline',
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
          hasTableCaption,
          onAddTableCaption: () => handleAddOrFocusCoverTableCaption(b),
          onChange: (nextTbl) => {
            updateBlock(b, {
              ...b,
              borderless: nextTbl.tableStyle === 'borderless',
              tableStyle: nextTbl.tableStyle,
              fontSize: nextTbl.fontSize,
              headers: nextTbl.headers,
              aligns: nextTbl.aligns.map((a): 'left' | 'center' | 'right' => (a === 'default' ? 'left' : a)),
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

  const orientTag = formatPageBadgeSuffix(paperSize, props.page.orientation)
  const pageBadge = props.totalPages === 1
    ? '第 1 页' + orientTag
    : '第 ' + String(props.pageIndex + 1) + ' 页 / 共 ' + String(props.totalPages) + ' 页' + orientTag

  return h('div', {
    className: 'sw-covslot-wrap',
    style: { width: String(slotW) + 'px' },
  },
    props.onReplaceImage != null
      ? h('input', {
        ref: replaceImgInputRef,
        type: 'file',
        accept: 'image/png,image/jpeg,image/gif,image/webp,image/*',
        style: { display: 'none' },
        onChange: (e: { target: HTMLInputElement }) => {
          const f = e.target.files?.[0]
          e.target.value = ''
          const target = replaceImgTargetRef.current
          replaceImgTargetRef.current = null
          if (f != null && target != null) void props.onReplaceImage?.(f, target)
        },
      })
      : null,
    h('div', {
      className: a4PaperClassName('sw-covslot' + (overflow ? ' over' : '')),
      style: { width: String(slotW) + 'px', height: String(slotH) + 'px' },
      onClick: () => props.onSelect(null),
    },
      h('div', {
        ref: pageRef,
        className: a4PaperClassName('sw-covpage' + (formatPainter.mode !== 'off' ? ' is-format-painting' : ''), { paperSize, landscape }),
        style: {
          ...(scale < 1 ? { transform: 'scale(' + String(scale) + ')' } : {}),
          padding: `${mTop}cm ${mRight}cm ${mBot}cm ${mLeft}cm`,
        },
      },
        ...bgImages.map((b) => {
          const url = resolveImgUrl(b.path)
          return url !== ''
            ? h(RotatedImage, {
              key: b.id + ':' + url,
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
                  ? h(RotatedImage, { key: b.id + ':' + url, src: url, alt: '封面页眉图片', rotate: b.rotate, style: { width: String(imgW) + 'cm' } })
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
                  ? h(RotatedImage, { key: b.id + ':' + url, src: url, alt: '封面页脚图片', rotate: b.rotate, style: { width: String(imgW) + 'cm' } })
                  : h('span', { className: 'sw-dim' }, '[页脚图] ' + b.path),
              )
            }),
          ),
        h('div', { className: 'sw-covbody' },
          bodyBlocks.length === 0
            ? h('div', { className: 'sw-cov-empty-page' }, '本页暂无内容，点击纸页下方按钮添加文字、表格或 AI段落')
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
          className: 'sw-covmar-wrap',
          onClick: (e: MouseEvent) => e.stopPropagation(),
        },
          h('button', {
            ref: marginsBtnRef,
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
                  setMarginsPopPos(computeMarginsPopPos())
                }
                return !v
              })
            },
          }, '页边距'),
          marginsOpen
            ? (() => {
              const usePortal = typeof document !== 'undefined' && document.body != null
              const pos = marginsPopPos ?? computeMarginsPopPos()
              const popNode = h('div', {
                ref: marginsPopRef,
                className: 'sw-covmar-pop',
                role: 'dialog',
                'aria-label': '页面页边距设置',
                style: usePortal
                  ? {
                    position: 'fixed',
                    left: String(pos.left) + 'px',
                    top: String(pos.top) + 'px',
                    right: 'auto',
                    width: String(pos.width) + 'px',
                    zIndex: 10075,
                  }
                  : undefined,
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
              return usePortal ? createPortal(popNode, document.body) : popNode
            })()
            : null,
        ),
        h('button', {
          type: 'button',
          className: 'sw-covbadge act',
          title: paperSize === 'A3' ? '切换本页纸张大小为 A4' : '切换本页纸张大小为 A3',
          onClick: togglePaperSize,
        }, paperSize === 'A3' ? '切A4' : '切A3'),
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
        h('span', { className: 'sw-covbadge' }, pageBadge),
      ),
    ),
    polishTarget != null && typeof document !== 'undefined' && document.body != null
      ? createPortal(
        h(PolishPopover, {
          x: polishTarget.x,
          y: polishTarget.y,
          selectedText: polishTarget.selectedText,
          scopeLabel: polishTarget.isPartial ? '选中文字' : '当前块',
          dialog: props.dir,
          toast: props.onToast,
          onApply: (polishedText: string) => {
            const target = polishTarget
            setPolishTarget(null)
            if (target.block.kind === 'ai') {
              const cur = props.aiSlotValues?.[target.block.aiKey] ?? ''
              const nextVal = target.isPartial && target.rangeStart != null && target.rangeEnd != null
                ? cur.slice(0, target.rangeStart) + polishedText + cur.slice(target.rangeEnd)
                : polishedText
              props.onUpdateAiSlotValue?.(target.block.aiKey, nextVal)
              props.onToast('已应用 AI 润色结果')
              return
            }
            const cur = target.block.text
            const nextText = target.isPartial && target.rangeStart != null && target.rangeEnd != null
              ? cur.slice(0, target.rangeStart) + polishedText + cur.slice(target.rangeEnd)
              : polishedText
            updateBlock(target.block, { ...target.block, text: nextText })
            props.onToast('已应用 AI 润色结果')
          },
          onClose: () => setPolishTarget(null),
        }),
        document.body,
      )
      : null,
  )
}
