/**
 * 封面与复合模板单页 A4 交互式画布组件（CoverInteractivePage，从 coverblock.ts 拆出）。
 */
import { createElement as h, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { resolveCoverTextStyle } from '../covermd.js'
import { stripLeadingHeadingNumber } from '../headingnum.js'
import type { DocFormatRecord } from '../formatlib.js'
import { cellBorderStylesOf, cssFontFamily, headingPrefixOf, renderInlineRich, tableBorderStylesOf } from './doc-render.js'
import { FirstLineIndentSelect, FontColorPickerButton, FontSizeSelect, LineSpacingSelect, ToolbarDropdown, ToolbarSelect, useFloatingBarClamp } from './unified-toolbar.js'
import { UnifiedTableGrid, type UnifiedTableGridHandle } from './table-editor.js'
import { RotatedImage } from './ui-shared.js'
import { isImeComposing, isModKey, shortcutKeyOf, stepFontSizePt, stripInlineMarkdownFormatting, toggleTextareaWrap } from './editor-shortcuts.js'
import { deleteCoverBlockSlice, expandCoverVarToPlainText, insertCoverBlockAfter, insertCoverBlockBefore, moveCoverBlock, parseCoverBlocks, removeCoverDirectiveBlockSmart, replaceCoverBlockSlice, serializeCoverBlock, tokenizeCoverLiveText, type CoverAiBlock, type CoverBlankBlock, type CoverBlock, type CoverBlockAlign, type CoverBlockOrientation, type CoverCaptionBlock, type CoverFormTableBlock, type CoverHeadingBlock, type CoverImageBlock, type CoverMarginsBlock, type CoverPageBreakBlock, type CoverOrientationBlock, type CoverSplitOriginRecord, type CoverTableBlock, type CoverTableStyle, type CoverTextBlock } from './coverparse.js'
import { COVER_A4_DEFAULT_IMG_CM, COVER_A4_FALLBACK_H_PX, COVER_A4_FALLBACK_W_PX, COVER_A4_H_CM, COVER_A4_W_CM, COVER_OVERFLOW_TOL_PX, coverWordLineHeight, type CoverPreviewLineLite } from './cover-render.js'
import { ALIGN_OPTIONS, clampMarginCm, COVER_FONT_OPTIONS, COVER_SIZE_OPTIONS, CoverAutoTextarea, type CoverChapterOptionLite, CoverLiveEditable, type CoverLiveEditableHandle, type CoverVarResolver, formatMarginsDirective, type InteractivePage, marginsSame, PAGE_MARGIN_PRESETS, type ProjectFormCatalogLite, renderInteractiveTable, renderLiveRichDisplay, type ResolvedPageMargins, STD_PAGE_MARGINS, TABLE_STYLE_LABELS, TEXT_ALIGN_OPTIONS } from './coverblock-live.js'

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
