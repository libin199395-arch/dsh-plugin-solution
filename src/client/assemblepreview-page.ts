/**
 * 合稿全文预览 A4 纸面单页内容渲染器、内联编辑器挂载与批注定位辅助（零 Hook，从 AssemblePreviewModal 拆出）。
 */
import { createElement as h } from 'react'
import { API, apiPost } from './http.js'
import { contentMediaUrl, isWordNativeVectorPath, wordVectorFallbackText } from './mdview.js'
import { computeTableWidthPct, type MdTable } from './mdtable.js'
import { commentSourceKey, deleteProjectComment, updateProjectCommentStatus, type CommentSourceFilter, type ProjectCommentView } from './comments-shared.js'
import { clampCtxMenuPos, resolvePolishTargetText, type CachedTextSelection } from './ctxmenu-pos.js'
import { compareTexts, diffSegments } from './redline.js'
import { RenderedBlockEditor, type BlockImageUploadTarget, type ImagePreviewContext } from './blockeditor.js'
import { parseEditableBlocks } from './blockparse.js'
import { buildNodeBlockIdxLookup, resolveSingleBlockItemSlot, type NodeBlockIdxLookup, type NodeBlockIdxLookupOccurrenceHint, type NodeBlockIdxMatch } from './preview-block-lookup.js'
import { parseTableMerges } from '../tablemerge.js'
import { HeaderFieldInsertMenu, toolbarMoreDotsIconSvg, toolbarSparkleIconSvg, type FormVarMenuField } from './unified-toolbar.js'
import { a4PaperClassName } from './unified-doc-shell.js'
import { buildMediaDownloadUrl, cssFontFamily, formatPageNumByFmt, headingPrefixOf, renderInlineRich, suggestMediaDownloadFilename, triggerFileDownload } from './doc-render.js'
import { resolveCoverTextStyle } from '../covermd.js'
import { stripLeadingHeadingNumber } from '../headingnum.js'
import { computeStandaloneImageMaxHeightPx, normalizeDocPaperSize, resolvePaperSizeCm, wordAutoLineHeightCss } from '../doc-metrics.js'
import { matchWarningChapter } from '../warnmatch.js'
import type { DocFormatRecord } from '../formatlib.js'
import { COVER_A4_DEFAULT_IMG_CM, COVER_STD_MARGINS_CM, coverWordLineHeight, type CoverPreviewLineLite } from './cover-render.js'
import { RotatedImage } from './ui-shared.js'
import { ResizableImageFrame } from './resizable-image-frame.js'
import { resolveActiveImageBoxMetrics } from './image-resize-math.js'
import { countLiteralOccurrences, type FigureLayoutState } from './preview-find-replace.js'
import type { DocHeadingStyle, DocPreviewBlock, DocPreviewResult, DocPreviewSpec } from '../docgen.js'
import { CM_PX, effectiveBodyStyleOf, headingPrefixFor, renderRichWithCommentAnchors, renderRichWithFindMarks, renderRichWithPolishLock, renderSimTable, resolveBodyLineMetrics, resolveBodyMargins, resolvePreviewCaptionMetrics, resolvePreviewImageMaxHeightPx, type BodyRenderItem, type PreviewFindHit, type SimPage } from './assemblepreview-paginate.js'
import { type ActiveEditBlockState, type AssemblePreviewModalProps, type InlineDraft, renderCoverSimTable } from './assemblepreview-actions.js'
import { invalidateAssemblePreviewCache } from './assemblepreview-cache.js'

export function buildAssemblePreviewPageRenderers(ctx: { activeDraftKey: string; activeEditBlock: ActiveEditBlockState | null; activeEditorFlushRef: { current: (() => void) | null }; activeStaticNodeId: string; canvasRef: { current: HTMLDivElement | null }; cmtBusyKey: string; cmtCardRefs: { current: Map<string, HTMLElement> }; cmtPulseTimerRef: any; cmtQuery: string; cmtSourceFilter: CommentSourceFilter; cmtStatusFilter: 'open' | 'closed' | 'all'; commentsDrawerMode: boolean; ctxMenu: {
    x: number
    y: number
    nodeId: string
    selectedText: string
    blockText: string
    pageOrientation?: 'portrait' | 'landscape'
    fromToolbarMore?: boolean
    blockIdx?: number | null
    isNodeHeading?: boolean
  } | null; data: (DocPreviewResult & { coverPreviewLines: CoverPreviewLineLite[] }) | null; docFormat: DocFormatRecord | null; drafts: Record<string, InlineDraft>; draftsRef: { current: Record<string, InlineDraft> }; editingTitle: {
    nodeId: string
    origTitle: string
    draft: string
  } | null; editingTitleRef: { current: { nodeId: string; origTitle: string; draft: string } | null }; editorDeactivateSeq: number; ensureHeaderFormFields: () => void; exitActiveBlockEdit: () => void; findCase: boolean; findOpen: boolean; findQuery: string; flushEditingTitleSync: () => boolean; flushPendingDraftSync: () => void; frozenDraftRef: { current: { nodeId: string; blockIdx: number; md: string; blockCount: number } | null }; getOrigCleanNodeTitle: (nodeId: string) => string; handleInlineUploadImage: (nodeId: string, file: File, target: BlockImageUploadTarget) => Promise<void>; hasHeaderOverride: boolean; headerFormFields: FormVarMenuField[]; hfSaving: boolean; hlNodeId: string; inlineHdrInputRef: { current: HTMLInputElement | null }; inlineHeaderEdit: { pageNum: number; text: string } | null; jumpToNode: (nodeId: string) => void; jumpToPage: (pNum: number) => void; lastSelectionRef: { current: CachedTextSelection | null }; loadPreview: any; mediaRev: any; onSingleBlockIndexSwitched?: (nodeId: string, nextBlockIdx: number) => void; openCommentsByNode: any; openPolishPanel: any; openReqSeqRef: { current: number }; origSpansByNodeId: Map<string, DocPreviewBlock[]>; pageByNodeId: any; pages: any; pendingTitles: Record<string, string>; pendingTitlesRef: { current: Record<string, string> }; polishBusy: boolean; polishPanel: {
    x: number
    y: number
    nodeId: string
    selectedText: string
    isPartial?: boolean
  } | null; polishPanelRef: any; projectComments: ProjectCommentView[]; projectionCacheRef: { current: Map<string, { md: string; origFirst: DocPreviewBlock | undefined; blocks: DocPreviewBlock[]; lookup?: NodeBlockIdxLookup }> }; props: AssemblePreviewModalProps; pulseCommentKey: string; reportLoadedImgDims?: (path: string, naturalWidth: number, naturalHeight: number, knownW?: number, knownH?: number) => void; requestSaveAllDrafts: (opts?: { closeAfter?: boolean }) => void; resetInlineHeaderToFormat: () => void; resolvedHeaderText: string | null; reviewDisplay: 'markup' | 'clean'; reviewMode: boolean; ribbonSlotEl: HTMLDivElement | null; saveInlineHeaderText: (nextText: string) => void; selBar: { nodeId: string; text: string } | null; setActiveDraftKey: (value: (string) | ((prev: string) => string)) => void; setActiveEditBlock: (value: (ActiveEditBlockState | null) | ((prev: ActiveEditBlockState | null) => ActiveEditBlockState | null)) => void; setCmtBusyKey: (value: (string) | ((prev: string) => string)) => void; setCmtDelConfirmKey: (value: (string) | ((prev: string) => string)) => void; setCmtQuery: (value: (string) | ((prev: string) => string)) => void; setCmtSourceFilter: (value: (CommentSourceFilter) | ((prev: CommentSourceFilter) => CommentSourceFilter)) => void; setCmtStatusFilter: (value: ('open' | 'closed' | 'all') | ((prev: 'open' | 'closed' | 'all') => 'open' | 'closed' | 'all')) => void; setCommentsOpen: (value: (boolean) | ((prev: boolean) => boolean)) => void; setCtxMenu: (value: ({
    x: number
    y: number
    nodeId: string
    selectedText: string
    blockText: string
    pageOrientation?: 'portrait' | 'landscape'
    fromToolbarMore?: boolean
    blockIdx?: number | null
    isNodeHeading?: boolean
  } | null) | ((prev: {
    x: number
    y: number
    nodeId: string
    selectedText: string
    blockText: string
    pageOrientation?: 'portrait' | 'landscape'
    fromToolbarMore?: boolean
    blockIdx?: number | null
    isNodeHeading?: boolean
  } | null) => {
    x: number
    y: number
    nodeId: string
    selectedText: string
    blockText: string
    pageOrientation?: 'portrait' | 'landscape'
    fromToolbarMore?: boolean
    blockIdx?: number | null
    isNodeHeading?: boolean
  } | null)) => void; setData: (value: ((DocPreviewResult & { coverPreviewLines: CoverPreviewLineLite[] }) | null) | ((prev: (DocPreviewResult & { coverPreviewLines: CoverPreviewLineLite[] }) | null) => (DocPreviewResult & { coverPreviewLines: CoverPreviewLineLite[] }) | null)) => void; setDrafts: (value: (Record<string, InlineDraft>) | ((prev: Record<string, InlineDraft>) => Record<string, InlineDraft>)) => void; setEditingTitle: (value: ({
    nodeId: string
    origTitle: string
    draft: string
  } | null) | ((prev: {
    nodeId: string
    origTitle: string
    draft: string
  } | null) => {
    nodeId: string
    origTitle: string
    draft: string
  } | null)) => void; setEditorDeactivateSeq: (value: (number) | ((prev: number) => number)) => void; setFocusedCommentKey: (value: (string) | ((prev: string) => string)) => void; setHfEdit: (value: (| null
    | { kind: 'footer'; x: number; y: number; text: string; pageNumber: boolean; align: 'left' | 'center' | 'right' }) | ((prev: | null
    | { kind: 'footer'; x: number; y: number; text: string; pageNumber: boolean; align: 'left' | 'center' | 'right' }) => | null
    | { kind: 'footer'; x: number; y: number; text: string; pageNumber: boolean; align: 'left' | 'center' | 'right' })) => void; setInlineHeaderEdit: (value: ({ pageNum: number; text: string } | null) | ((prev: { pageNum: number; text: string } | null) => { pageNum: number; text: string } | null)) => void; setProjectComments: (value: (ProjectCommentView[]) | ((prev: ProjectCommentView[]) => ProjectCommentView[])) => void; setPulseCommentKey: (value: (string) | ((prev: string) => string)) => void; setSelectedFigureId: (value: (string) | ((prev: string) => string)) => void; setSigningId: (value: (string) | ((prev: string) => string)) => void; setSvgEditTarget: (value: ({ rel: string; nodeId?: string } | null) | ((prev: { rel: string; nodeId?: string } | null) => { rel: string; nodeId?: string } | null)) => void; setViewMode: (value: ('browse' | 'edit') | ((prev: 'browse' | 'edit') => 'browse' | 'edit')) => void; setWarnOpen: (value: (boolean) | ((prev: boolean) => boolean)) => void; selectedFigureId: string; signingId: string; snapshotSelectionForNode: (nodeId: string) => void; stageFigureLayoutEdit: (nodeId: string, patch: Partial<FigureLayoutState>) => boolean; titleInputRef: { current: HTMLInputElement | null }; updateDraftMd: any; viewMode: 'browse' | 'edit' }) {
  const { activeDraftKey, activeEditBlock, activeEditorFlushRef, activeStaticNodeId, canvasRef, cmtBusyKey, cmtCardRefs, cmtPulseTimerRef, cmtQuery, cmtSourceFilter, cmtStatusFilter, commentsDrawerMode, ctxMenu, data, docFormat, drafts, draftsRef, editingTitle, editingTitleRef, editorDeactivateSeq, ensureHeaderFormFields, exitActiveBlockEdit, findCase, findOpen, findQuery, flushEditingTitleSync, flushPendingDraftSync, frozenDraftRef, getOrigCleanNodeTitle, handleInlineUploadImage, hasHeaderOverride, headerFormFields, hfSaving, hlNodeId, inlineHdrInputRef, inlineHeaderEdit, jumpToNode, jumpToPage, lastSelectionRef, mediaRev, onSingleBlockIndexSwitched, openCommentsByNode, openPolishPanel, openReqSeqRef, origSpansByNodeId, pageByNodeId, pages, pendingTitles, pendingTitlesRef, polishBusy, polishPanel, polishPanelRef, projectComments, projectionCacheRef, props, pulseCommentKey, reportLoadedImgDims, requestSaveAllDrafts, resetInlineHeaderToFormat, resolvedHeaderText, reviewDisplay, reviewMode, ribbonSlotEl, saveInlineHeaderText, selBar, selectedFigureId, setActiveDraftKey, setActiveEditBlock, setCmtBusyKey, setCmtDelConfirmKey, setCmtQuery, setCmtSourceFilter, setCmtStatusFilter, setCommentsOpen, setCtxMenu, setData, setDrafts, setEditingTitle, setEditorDeactivateSeq, setFocusedCommentKey, setHfEdit, setInlineHeaderEdit, setProjectComments, setPulseCommentKey, setSelectedFigureId, setSigningId, setSvgEditTarget, setViewMode, setWarnOpen, signingId, snapshotSelectionForNode, stageFigureLayoutEdit, titleInputRef, updateDraftMd, viewMode } = ctx
const locateCommentInCanvas = (c: ProjectCommentView): void => {
    const cmtKey = c.roundId + ':' + c.itemId
    setFocusedCommentKey(cmtKey)
    const targetNodeId = c.unitIds.find((uid) => pageByNodeId.has(uid)) ?? c.unitIds[0] ?? ''
    if (targetNodeId === '' || !pageByNodeId.has(targetNodeId)) {
      props.toast('该批注未关联可定位的正文章节')
      return
    }
    jumpToNode(targetNodeId)
    setPulseCommentKey(cmtKey)
    if (cmtPulseTimerRef.current != null) clearTimeout(cmtPulseTimerRef.current)
    cmtPulseTimerRef.current = setTimeout(() => setPulseCommentKey(''), 1800)
    if (commentsDrawerMode) setCommentsOpen(false)
    const tryLocateMark = (attempt: number): void => {
      const host = canvasRef.current
      if (host == null) return
      const marks = host.querySelectorAll<HTMLElement>('[data-cmt-id]')
      for (const el of Array.from(marks)) {
        if (el.getAttribute('data-cmt-id') === cmtKey) {
          el.scrollIntoView({ behavior: 'smooth', block: 'center' })
          return
        }
      }
      if (attempt < 5) {
        if (typeof requestAnimationFrame === 'function') {
          requestAnimationFrame(() => tryLocateMark(attempt + 1))
        } else if (typeof window !== 'undefined') {
          window.setTimeout(() => tryLocateMark(attempt + 1), 45)
        }
      }
    }
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => requestAnimationFrame(() => tryLocateMark(0)))
    } else if (typeof window !== 'undefined') {
      window.setTimeout(() => tryLocateMark(0), 90)
    }
  }

  const focusCommentsForNode = (nodeId: string, specificKey?: string): void => {
    setCommentsOpen(true)
    const nodeList = openCommentsByNode.get(nodeId) ?? projectComments.filter((c) => c.unitIds.includes(nodeId))
    const target = specificKey != null
      ? projectComments.find((c) => (c.roundId + ':' + c.itemId) === specificKey)
      : nodeList[0]
    if (target == null) return
    const key = target.roundId + ':' + target.itemId
    if (cmtStatusFilter === 'open' && target.status === 'closed') setCmtStatusFilter('all')
    if (cmtStatusFilter === 'closed' && target.status !== 'closed') setCmtStatusFilter('all')
    if (cmtSourceFilter !== 'all' && commentSourceKey(target) !== cmtSourceFilter) setCmtSourceFilter('all')
    if (cmtQuery !== '') setCmtQuery('')
    setFocusedCommentKey(key)
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          const card = cmtCardRefs.current.get(key)
          card?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
        })
      })
    }
  }

  const toggleProjectCommentStatus = async (c: ProjectCommentView): Promise<void> => {
    if (cmtBusyKey !== '') return
    const key = c.roundId + ':' + c.itemId
    const nextStatus: 'open' | 'closed' = c.status === 'closed' ? 'open' : 'closed'
    setCmtBusyKey(key)
    try {
      await updateProjectCommentStatus(props.dir, c.roundId, c.itemId, nextStatus)
      setProjectComments((prev) => prev.map((x) => (
        x.roundId === c.roundId && x.itemId === c.itemId ? { ...x, status: nextStatus } : x
      )))
      props.onRevisionChanged?.()
      props.toast(nextStatus === 'closed' ? '已标为已处理' : '已重新打开批注')
    } catch (e) {
      props.toast('更新批注失败：' + (e instanceof Error ? e.message : String(e)))
    } finally {
      setCmtBusyKey('')
    }
  }

  const deleteProjectCommentItem = async (c: ProjectCommentView): Promise<void> => {
    if (cmtBusyKey !== '') return
    const key = c.roundId + ':' + c.itemId
    setCmtBusyKey(key)
    try {
      await deleteProjectComment(props.dir, c.roundId, c.itemId)
      setProjectComments((prev) => prev.filter((x) => !(x.roundId === c.roundId && x.itemId === c.itemId)))
      setCmtDelConfirmKey('')
      props.onRevisionChanged?.()
      props.toast('已删除批注')
    } catch (e) {
      props.toast('删除批注失败：' + (e instanceof Error ? e.message : String(e)))
    } finally {
      setCmtBusyKey('')
    }
  }

  const jumpFromWarning = (msg: string): void => {
    setWarnOpen(false)
    if (data == null) return
    const hit = matchWarningChapter(msg, data.tocItems)
    if (hit != null) jumpToNode(hit.id)
  }

  const openContextMenuForNode = (
    nodeId: string,
    clientX: number,
    clientY: number,
    blockText = '',
    selectedText?: string,
    pageOrientation: 'portrait' | 'landscape' = 'portrait',
    opts?: { fromToolbarMore?: boolean; blockIdx?: number | null; isNodeHeading?: boolean },
  ): void => {
    if (nodeId === '' || polishPanelRef.current != null) return
    const isNodeHeading = opts?.isNodeHeading === true
    const liveSel = isNodeHeading
      ? ''
      : (selectedText != null
        ? selectedText
        : (typeof window !== 'undefined' ? (window.getSelection()?.toString() ?? '').trim() : ''))
    const sel = isNodeHeading
      ? ''
      : resolvePolishTargetText(liveSel, lastSelectionRef.current, nodeId, '').text
    const pos = clampCtxMenuPos(clientX, clientY, 220, 300)
    setCtxMenu({
      x: pos.left,
      y: pos.top,
      nodeId,
      selectedText: sel,
      blockText,
      pageOrientation,
      fromToolbarMore: opts?.fromToolbarMore === true,
      blockIdx: isNodeHeading ? null : (opts?.blockIdx ?? null),
      isNodeHeading,
    })
  }

  const handleContextMenu = (e: { preventDefault(): void; clientX: number; clientY: number; target: unknown }): void => {
    const targetEl = e.target as HTMLElement | null
    const host = targetEl?.closest?.('[data-node-id]') as HTMLElement | null
    const nodeId = host?.getAttribute('data-node-id') ?? ''
    if (nodeId === '' || host == null) return
    e.preventDefault()
    const blockElHost = targetEl?.closest?.('[data-block-idx]') as HTMLElement | null
    const rawBlockIdx = blockElHost != null && (host === blockElHost || host.contains(blockElHost))
      ? blockElHost.getAttribute('data-block-idx')
      : host.getAttribute('data-block-idx')
    const parsedBlockIdx = rawBlockIdx != null && /^\d+$/.test(rawBlockIdx) ? Number(rawBlockIdx) : null
    const isNodeHeading = host.classList.contains('sw-ap-h') && parsedBlockIdx == null
    const sel = isNodeHeading
      ? ''
      : (typeof window !== 'undefined' ? (window.getSelection()?.toString() ?? '').trim() : '')
    const blockText = isNodeHeading
      ? (editingTitle?.nodeId === nodeId
        ? editingTitle.draft
        : (pendingTitles[nodeId] ?? (host.querySelector(':scope > span:not(.sw-ap-h-num):not(.sw-ap-unconf)')?.textContent ?? ''))).trim()
      : (host.textContent ?? '').trim()
    const pageEl = host.closest?.('.sw-ap-page') as HTMLElement | null
    const pageOri: 'portrait' | 'landscape' = pageEl?.classList.contains('landscape') ? 'landscape' : 'portrait'
    openContextMenuForNode(nodeId, e.clientX, e.clientY, blockText, sel, pageOri, {
      blockIdx: isNodeHeading ? null : parsedBlockIdx,
      isNodeHeading,
    })
  }

  /** 触控/编辑/审阅态章节浮动快捷操作条（✨ 润色 + ⋯ 复用右键菜单） */
  const renderPreviewNodeBar = (nodeId: string, fallbackText: string): unknown => {
    if (nodeId === '' || (!reviewMode && viewMode !== 'edit')) return null
    const st = data?.nodeStates[nodeId]
    const canPolish = st != null && st.isText
    const hasPartialSel = canPolish
      && selBar != null
      && selBar.nodeId === nodeId
      && selBar.text.trim() !== ''
      && selBar.text.trim() !== fallbackText.trim()
    return h('div', {
      className: 'sw-ap-node-bar',
      role: 'toolbar',
      'aria-label': '章节快捷操作',
      onClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
      onDoubleClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
    },
      canPolish
        ? h('button', {
          type: 'button',
          className: 'sw-mini pri sw-ap-node-act sw-be-polish-btn',
          title: hasPartialSel
            ? 'AI 润色选中文字（' + String(selBar!.text.trim().length) + ' 字）'
            : 'AI 润色当前整节',
          onMouseDown: (e: { preventDefault(): void }) => {
            e.preventDefault()
            snapshotSelectionForNode(nodeId)
          },
          onTouchStart: () => {
            snapshotSelectionForNode(nodeId)
          },
          onPointerDown: (e: { preventDefault(): void }) => {
            snapshotSelectionForNode(nodeId)
            e.preventDefault()
          },
          onClick: (e: { stopPropagation(): void; currentTarget?: EventTarget | null; clientX?: number; clientY?: number }) => {
            e.stopPropagation()
            const liveSel = typeof window !== 'undefined' ? (window.getSelection()?.toString() ?? '').trim() : ''
            const resolved = resolvePolishTargetText(liveSel, lastSelectionRef.current, nodeId, fallbackText)
            if (resolved.text === '') {
              props.toast('当前章节暂无可润色正文')
              return
            }
            const btn = e.currentTarget as HTMLElement | null
            const r = btn?.getBoundingClientRect?.()
            const x = r != null ? Math.round(r.left) : (e.clientX ?? 120)
            const y = r != null ? Math.round(r.bottom + 6) : (e.clientY ?? 120)
            openPolishPanel(x, y, nodeId, resolved.text, resolved.isPartial)
          },
        }, toolbarSparkleIconSvg(14), h('span', null, 'AI 润色'))
        : null,
      h('button', {
        type: 'button',
        className: 'sw-mini sw-ap-node-act sw-tb-iconbtn',
        'aria-label': '章节更多操作',
        title: '章节更多操作（确认本节、分页/独立页、编辑本节、跳转节点）',
        onMouseDown: (e: { preventDefault(): void }) => {
          e.preventDefault()
          snapshotSelectionForNode(nodeId)
        },
        onTouchStart: () => {
          snapshotSelectionForNode(nodeId)
        },
        onPointerDown: (e: { preventDefault(): void }) => {
          snapshotSelectionForNode(nodeId)
          e.preventDefault()
        },
        onClick: (e: { stopPropagation(): void; currentTarget?: EventTarget | null; clientX?: number; clientY?: number }) => {
          e.stopPropagation()
          const btn = e.currentTarget as HTMLElement | null
          const r = btn?.getBoundingClientRect?.()
          const x = r != null ? Math.round(r.right) : (e.clientX ?? 120)
          const y = r != null ? Math.round(r.bottom + 4) : (e.clientY ?? 120)
          openContextMenuForNode(nodeId, x, y, fallbackText.trim(), undefined, 'portrait', { fromToolbarMore: true })
        },
      }, toolbarMoreDotsIconSvg(14)),
    )
  }

  const signNodeInPlace = async (nodeId: string): Promise<void> => {
    if (signingId !== '' || data == null) return
    const st = data.nodeStates[nodeId]
    if (st == null) return
    setSigningId(nodeId)
    try {
      const j = await apiPost<{ ok?: boolean; signed?: string[]; skipped?: Array<{ id: string; reason: string }>; error?: string }>(API + '/unit/sign', {
        dialog: props.dir,
        ids: [nodeId],
      })
      if (j.ok !== true) {
        props.toast('确认失败：' + String(j.error ?? '未知错误'))
        return
      }
      const signed = Array.isArray(j.signed) ? j.signed : []
      const skip = Array.isArray(j.skipped) ? j.skipped.find((x) => x.id === nodeId) : undefined
      if (signed.length === 0 && skip != null && skip.reason !== '已经签过') {
        props.toast('无法确认：' + skip.reason)
        return
      }
      setData((prev) => {
        if (prev == null) return prev
        const curSt = prev.nodeStates[nodeId]
        const wasUnconfirmed = curSt != null && (!curSt.confirmed || (curSt.reconfirm !== '' && curSt.reconfirm !== 'none'))
        const nextStates = curSt == null
          ? prev.nodeStates
          : { ...prev.nodeStates, [nodeId]: { ...curSt, confirmed: true, reconfirm: 'none' } }
        const nextToc = prev.tocItems.map((t) => (t.id === nodeId ? { ...t, confirmed: true, reconfirm: 'none' } : t))
        return {
          ...prev,
          nodeStates: nextStates,
          tocItems: nextToc,
          unconfirmedCount: wasUnconfirmed ? Math.max(0, prev.unconfirmedCount - 1) : prev.unconfirmedCount,
        }
      })
      props.toast('已确认：' + st.title)
      invalidateAssemblePreviewCache(props.dir)
      props.onRefresh()
    } catch (e) {
      props.toast('确认失败：' + (e instanceof Error ? e.message : String(e)))
    } finally {
      setSigningId('')
    }
  }

  const copySelection = (text: string): void => {
    if (text === '') return
    if (typeof navigator !== 'undefined' && navigator.clipboard != null) {
      void navigator.clipboard.writeText(text).then(() => props.toast('已复制选中文字')).catch(() => {})
    }
  }

  const editorChapterOptions = data != null
    ? Object.entries(data.nodeStates).map(([id, st]) => ({
      id,
      title: st.title,
      headingNum: st.headingNum || undefined,
      groupTitle: '项目章节',
      hasContent: st.hasOutput,
    }))
    : undefined

  const renderInlineNodeEditor = (
    nodeId: string,
    paraStyle?: Record<string, string | number>,
    landscape = false,
    portalTargetOverride?: HTMLDivElement | null,
  ): unknown => {
    const d = drafts[nodeId]
    if (d == null || d.kind !== 'node') return null
    const isAct = activeDraftKey === nodeId
    return h('div', {
      key: 'inline-node-' + d.nodeId,
      'data-inline-node-id': d.nodeId,
      className: 'sw-ap-inline-node' + (isAct ? ' active' : ''),
      onClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
      onDoubleClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
      onContextMenu: (e: { stopPropagation(): void }) => e.stopPropagation(),
    },
      d.loading
        ? h('div', { className: 'sw-dim', style: { padding: '16px 0', textAlign: 'center' } }, '正在加载源文档…')
        : h(RenderedBlockEditor, {
          value: d.md,
          onChange: (nextMd) => updateDraftMd(nodeId, nextMd),
          dir: props.dir,
          rev: mediaRev,
          format: docFormat,
          chapterNum: d.headingNum,
          captionNumbering: data?.spec?.captionNumbering,
          chapters: editorChapterOptions,
          nodeId: d.nodeId,
          sectionTitle: (d.headingNum !== '' ? d.headingNum + ' ' : '') + d.title,
          flushRef: isAct ? activeEditorFlushRef : undefined,
          deactivateSeq: editorDeactivateSeq,
          toolbarPortalTarget: isAct ? (portalTargetOverride !== undefined ? portalTargetOverride : ribbonSlotEl) : null,
          toast: props.toast,
          hidePendingTips: true,
          focusQuery: isAct ? d.focusQuery : '',
          focusTableHint: isAct ? (d.focusTableHint ?? null) : null,
          focusSeq: isAct ? d.focusSeq : 0,
          scrollOnFocusQuery: false,
          bodyStyleOverride: paraStyle,
          landscape,
          paperVisual: {
            enabled: false,
            initialOrientation: landscape ? 'landscape' : 'portrait',
          },
          imgBusy: d.imgBusy,
          onActivate: () => { setViewMode('edit'); setActiveDraftKey(nodeId) },
          onSave: () => { requestSaveAllDrafts() },
          onEditTable: (table, range, blockIdx) => {
            flushPendingDraftSync()
            const refItem = draftsRef.current[nodeId]
            const latestMd = refItem?.kind === 'node' ? refItem.md : d.md
            const latestBlk = blockIdx != null ? parseEditableBlocks(latestMd)[blockIdx] : undefined
            const resolvedTable: MdTable = latestBlk?.kind === 'table'
              ? {
                headers: latestBlk.headers,
                aligns: latestBlk.aligns,
                rows: latestBlk.rows,
                ...(latestBlk.tableStyle != null ? { tableStyle: latestBlk.tableStyle } : {}),
                ...(latestBlk.fontSize != null ? { fontSize: latestBlk.fontSize } : {}),
                ...(latestBlk.colWidths != null ? { colWidths: latestBlk.colWidths } : {}),
                ...(latestBlk.rowHeights != null ? { rowHeights: latestBlk.rowHeights } : {}),
                ...(latestBlk.formulas != null ? { formulas: latestBlk.formulas } : {}),
              }
              : table
            const resolvedRange = latestBlk?.kind === 'table'
              ? { start: latestBlk.start, end: latestBlk.end }
              : range
            const nextTblEdit = { table: resolvedTable, range: resolvedRange, ...(blockIdx != null ? { blockIdx } : {}), source: 'section' as const }
            setActiveDraftKey(nodeId)
            if (refItem?.kind === 'node') {
              draftsRef.current = { ...draftsRef.current, [nodeId]: { ...refItem, tblEdit: nextTblEdit } }
            }
            setDrafts((prev) => {
              const c = prev[nodeId]
              return c?.kind === 'node'
                ? { ...prev, [nodeId]: { ...c, md: refItem?.kind === 'node' ? refItem.md : c.md, tblEdit: nextTblEdit } }
                : prev
            })
          },
          onInsertTableAfter: (block) => {
            const nextInsertTarget = { block, source: 'section' as const }
            setActiveDraftKey(nodeId)
            const refItem = draftsRef.current[nodeId]
            if (refItem?.kind === 'node') {
              draftsRef.current = { ...draftsRef.current, [nodeId]: { ...refItem, insertTableTarget: nextInsertTarget } }
            }
            setDrafts((prev) => {
              const c = prev[nodeId]
              return c?.kind === 'node' ? { ...prev, [nodeId]: { ...c, insertTableTarget: nextInsertTarget } } : prev
            })
          },
          onUploadImage: (file, target) => handleInlineUploadImage(nodeId, file, target),
          onEditSvg: (rel) => setSvgEditTarget({ rel, nodeId }),
        }),
    )
  }

  const renderInlineBlockEditor = (
    target: ActiveEditBlockState,
    paraStyle?: Record<string, string | number>,
    landscape = false,
    portalTargetOverride?: HTMLDivElement | null,
    imagePreviewContext?: ImagePreviewContext,
  ): unknown => {
    const d = drafts[target.nodeId]
    if (d == null || d.kind !== 'node') return null
    return h('div', {
      key: 'inline-blk-' + d.nodeId + '-' + String(target.blockIdx),
      'data-inline-node-id': d.nodeId,
      'data-inline-block-idx': String(target.blockIdx),
      className: 'sw-ap-inline-node sw-ap-inline-blk active',
      onClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
      onDoubleClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
      onContextMenu: (e: { stopPropagation(): void }) => e.stopPropagation(),
    },
      h(RenderedBlockEditor, {
        value: d.md,
        onChange: (nextMd) => updateDraftMd(target.nodeId, nextMd, true, true),
        dir: props.dir,
        rev: mediaRev,
        format: docFormat,
        chapterNum: d.headingNum,
        captionNumbering: data?.spec?.captionNumbering,
        chapters: editorChapterOptions,
        nodeId: d.nodeId,
        sectionTitle: (d.headingNum !== '' ? d.headingNum + ' ' : '') + d.title,
        flushRef: activeEditorFlushRef,
        deactivateSeq: editorDeactivateSeq,
        toolbarPortalTarget: portalTargetOverride !== undefined ? portalTargetOverride : ribbonSlotEl,
        toast: props.toast,
        hidePendingTips: true,
        onlyBlockIndex: target.blockIdx,
        focusCaretOffset: target.caretOffset,
        initialTableCell: target.tableCell,
        focusSeq: target.seq,
        scrollOnFocusQuery: false,
        bodyStyleOverride: paraStyle,
        landscape,
        imagePreviewContext,
        paperVisual: {
          enabled: false,
          initialOrientation: landscape ? 'landscape' : 'portrait',
        },
        imgBusy: d.imgBusy,
        onActivate: () => { setViewMode('edit'); setActiveDraftKey(target.nodeId) },
        onActiveBlockIndexChange: (nextIdx, nextCaretOffset) => {
          if (nextIdx == null) {
            exitActiveBlockEdit()
            return
          }
          // 若同一事件循环内已先通过 onChange(nextMd) 写入 draftsRef（如添加图注/表注、插段、回车拆段），
          // 绝不再次调用持有旧 props.value 的 activeEditorFlushRef，直接复用最新 draftsRef 与 frozenDraftRef 避免双次全册重排
          const preLatest = draftsRef.current[target.nodeId]
          if (preLatest == null || preLatest.kind !== 'node' || preLatest.md === d.md) {
            activeEditorFlushRef.current?.()
          }
          flushPendingDraftSync()
          const latest = draftsRef.current[target.nodeId]
          const latestMd = latest?.kind === 'node' ? latest.md : d.md
          const curFrozen = frozenDraftRef.current
          if (curFrozen != null && curFrozen.nodeId === target.nodeId && curFrozen.md === latestMd) {
            frozenDraftRef.current = {
              ...curFrozen,
              blockIdx: nextIdx,
            }
          } else {
            frozenDraftRef.current = {
              nodeId: target.nodeId,
              blockIdx: nextIdx,
              md: latestMd,
              blockCount: parseEditableBlocks(latestMd).length,
            }
          }
          const nextSeq = (openReqSeqRef.current += 1)
          onSingleBlockIndexSwitched?.(target.nodeId, nextIdx)
          setActiveEditBlock({
            nodeId: target.nodeId,
            blockIdx: nextIdx,
            caretOffset: nextCaretOffset ?? null,
            tableCell: null,
            seq: nextSeq,
          })
        },
        onBlurOutside: () => { exitActiveBlockEdit() },
        onSave: () => { requestSaveAllDrafts() },
        onEditTable: (table, range, blockIdx) => {
          flushPendingDraftSync()
          const refItem = draftsRef.current[target.nodeId]
          const latestMd = refItem?.kind === 'node' ? refItem.md : d.md
          const effBlockIdx = blockIdx ?? target.blockIdx
          const latestBlk = parseEditableBlocks(latestMd)[effBlockIdx]
          const resolvedTable: MdTable = latestBlk?.kind === 'table'
            ? {
              headers: latestBlk.headers,
              aligns: latestBlk.aligns,
              rows: latestBlk.rows,
              ...(latestBlk.tableStyle != null ? { tableStyle: latestBlk.tableStyle } : {}),
              ...(latestBlk.fontSize != null ? { fontSize: latestBlk.fontSize } : {}),
              ...(latestBlk.colWidths != null ? { colWidths: latestBlk.colWidths } : {}),
              ...(latestBlk.rowHeights != null ? { rowHeights: latestBlk.rowHeights } : {}),
              ...(latestBlk.formulas != null ? { formulas: latestBlk.formulas } : {}),
            }
            : table
          const resolvedRange = latestBlk?.kind === 'table'
            ? { start: latestBlk.start, end: latestBlk.end }
            : range
          const nextTblEdit = { table: resolvedTable, range: resolvedRange, blockIdx: effBlockIdx, source: 'single-block' as const }
          if (refItem?.kind === 'node') {
            draftsRef.current = { ...draftsRef.current, [target.nodeId]: { ...refItem, tblEdit: nextTblEdit } }
          }
          setDrafts((prev) => {
            const c = prev[target.nodeId]
            const base = c?.kind === 'node' ? c : (refItem?.kind === 'node' ? refItem : null)
            return base != null
              ? { ...prev, [target.nodeId]: { ...base, md: refItem?.kind === 'node' ? refItem.md : base.md, tblEdit: nextTblEdit } }
              : prev
          })
        },
        onInsertTableAfter: (block) => {
          flushPendingDraftSync()
          const nextInsertTarget = { block, source: 'single-block' as const }
          const refItem = draftsRef.current[target.nodeId]
          if (refItem?.kind === 'node') {
            draftsRef.current = { ...draftsRef.current, [target.nodeId]: { ...refItem, insertTableTarget: nextInsertTarget } }
          }
          setDrafts((prev) => {
            const c = prev[target.nodeId]
            const base = c?.kind === 'node' ? c : (refItem?.kind === 'node' ? refItem : null)
            return base != null
              ? { ...prev, [target.nodeId]: { ...base, md: refItem?.kind === 'node' ? refItem.md : base.md, insertTableTarget: nextInsertTarget } }
              : prev
          })
        },
        onUploadImage: (file, upTarget) => handleInlineUploadImage(target.nodeId, file, upTarget),
        onEditSvg: (rel) => setSvgEditTarget({ rel, nodeId: target.nodeId }),
      }),
    )
  }

  const getNodeBlockIdxLookup = (nid: string): NodeBlockIdxLookup | null => {
    if (data == null || nid === '') return null
    const st = data.nodeStates[nid]
    if (st == null || !st.isText) return null
    const draftItem = drafts[nid]
    const preloadedMd = data.nodeSources?.[nid]
    const rawMd = draftItem != null && draftItem.kind === 'node' && !draftItem.loading
      ? draftItem.md
      : (typeof preloadedMd === 'string' ? preloadedMd : null)
    if (rawMd == null || rawMd === '') return null
    const span = origSpansByNodeId.get(nid) ?? []
    const origFirst = span[0]
    const cached = projectionCacheRef.current.get(nid)
    if (cached != null && cached.md === rawMd && cached.origFirst === origFirst) {
      if (cached.lookup != null) return cached.lookup
      const title = pendingTitles[nid] ?? (draftItem?.kind === 'node' ? draftItem.title : undefined) ?? st.title
      const lookup = buildNodeBlockIdxLookup(nid, title, rawMd, span, parseTableMerges, cached.blocks)
      cached.lookup = lookup
      return lookup
    }
    const title = pendingTitles[nid] ?? (draftItem?.kind === 'node' ? draftItem.title : undefined) ?? st.title
    const lookup = buildNodeBlockIdxLookup(nid, title, rawMd, span, parseTableMerges)
    projectionCacheRef.current.set(nid, { md: rawMd, origFirst, blocks: lookup.projected, lookup })
    return lookup
  }

  const resolveBodyItemBlockIdx = (
    it: BodyRenderItem,
    hint?: NodeBlockIdxLookupOccurrenceHint,
  ): NodeBlockIdxMatch => {
    if (it.kind === 'emptyHint') return { sourceBlockIdx: 0 }
    if (it.kind === 'heading' && it.isNodeHeading === true) return {}
    if (it.sourceBlockIdx != null) {
      const capIdx = (it.kind === 'image' || it.kind === 'table') ? it.captionSourceBlockIdx : undefined
      return {
        sourceBlockIdx: it.sourceBlockIdx,
        ...(capIdx != null ? { captionSourceBlockIdx: capIdx } : {}),
      }
    }
    const nid = it.sourceNodeId ?? ''
    if (nid === '') return {}
    const lookup = getNodeBlockIdxLookup(nid)
    if (lookup == null) return {}
    return lookup.resolveItem(it, hint)
  }

  const renderPageContent = (
    page: SimPage,
    spec: DocPreviewSpec,
    hostNodeSet: Set<string> = new Set(),
    activeFindHit: PreviewFindHit | null = null,
    hostSingleBlock: ActiveEditBlockState | null = null,
    portalTargetOverride?: HTMLDivElement | null,
  ): unknown => {
    const { leftCm, rightCm, mTop, mBot, mLeft, mRight } = resolveBodyMargins(spec, docFormat)
    const padStyle = { padding: `${mTop}px ${mRight}px ${mBot}px ${mLeft}px` }
    // 对齐 OOXML buildSectPrXml: w:header="851"(1.50cm), w:footer="992"(1.75cm), 左右齐平当前页版心
    const hdrTopPx = Math.max(16, Math.min(Math.round(1.5 * CM_PX), mTop - 26))
    const ftrBotPx = Math.max(14, Math.min(Math.round(1.75 * CM_PX) - 18, mBot - 22))
    const hdrPosStyle = { top: `${hdrTopPx}px`, left: `${mLeft}px`, right: `${mRight}px` }
    const ftrPosStyle = { bottom: `${ftrBotPx}px`, left: `${mLeft}px`, right: `${mRight}px` }

    if (page.kind === 'cover') {
      const effCoverSize = normalizeDocPaperSize(
        page.paperSize ?? (spec.isTemplateShell !== true ? docFormat?.page?.size : undefined) ?? spec.page?.size,
      )
      const landscape = page.orientation === 'landscape'
      const { widthCm: paperWCm } = resolvePaperSizeCm(effCoverSize, page.orientation)
      const covTop = page.margins?.top ?? COVER_STD_MARGINS_CM.top
      const covBot = page.margins?.bottom ?? COVER_STD_MARGINS_CM.bottom
      const covLeft = page.margins?.left ?? COVER_STD_MARGINS_CM.left
      const covRight = page.margins?.right ?? COVER_STD_MARGINS_CM.right
      const maxImgCm = Math.max(4, Number((paperWCm - covLeft - covRight).toFixed(2)))
      const bgImages = page.lines.filter((l) => l.kind === 'image' && l.role === 'background')
      const hdrImages = page.lines.filter((l) => l.kind === 'image' && l.role === 'header')
      const ftrImages = page.lines.filter((l) => l.kind === 'image' && l.role === 'footer')
      const bodyLines = page.lines.filter((l) => !(l.kind === 'image' && (l.role === 'background' || l.role === 'header' || l.role === 'footer')))

      return h('div', {
        className: a4PaperClassName('sw-covpage', { paperSize: effCoverSize, landscape }),
        'data-node-id': '__cover__',
        style: { padding: `${covTop}cm ${covRight}cm ${covBot}cm ${covLeft}cm` },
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
              const blankSt = resolveCoverTextStyle(l, null)
              return h('div', {
                key: 'cb-' + String(i),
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
            if (l.kind === 'table') return renderCoverSimTable(l, i, undefined, landscape, maxImgCm)
            if (l.kind === 'heading') {
              const lv = Math.max(1, Math.min(9, l.level ?? 1))
              const fmtH = docFormat?.headings.find((x) => x.level === lv) ?? docFormat?.headings[lv - 1]
              const prefix = docFormat?.headingNumbering
                ? headingPrefixOf(docFormat.headingNumbering, lv, Array.from({ length: lv }, () => 1))
                : ''
              const hText = prefix !== '' ? stripLeadingHeadingNumber(String(l.text ?? '')) : String(l.text ?? '')
              const normHText = hText.replace(/\r\n?/g, '\n').replace(/<br\s*\/?>/gi, '\n')
              return h('div', {
                key: 'ch-' + String(i),
                className: 'sw-covline',
                style: {
                  fontFamily: cssFontFamily(l.font ?? fmtH?.font ?? docFormat?.body.font, l.westFont ?? fmtH?.westFont ?? docFormat?.body.westFont),
                  fontSize: String(l.size ?? fmtH?.size ?? Math.max(12, 22 - (lv - 1) * 2)) + 'pt',
                  fontWeight: (l.bold ?? fmtH?.bold ?? true) ? 700 : 400,
                  ...(l.italic ? { fontStyle: 'italic' } : {}),
                  ...(l.color != null && l.color !== '' ? { color: l.color } : {}),
                  textAlign: (l.align === 'both' ? 'justify' : l.align) ?? (fmtH?.align === 'both' ? 'justify' : fmtH?.align) ?? 'left',
                  textIndent: '0',
                  lineHeight: l.lineSpacing != null
                    ? coverWordLineHeight(l.lineSpacing)
                    : coverWordLineHeight(fmtH?.lineSpacing ?? 1.25),
                  marginTop: String(l.spaceBefore ?? fmtH?.spaceBefore ?? 10) + 'pt',
                  marginBottom: String(l.spaceAfter ?? fmtH?.spaceAfter ?? 6) + 'pt',
                },
              }, prefix !== '' ? [prefix, renderInlineRich(normHText)] : renderInlineRich(normHText))
            }
            if (l.kind === 'figureCaption' || l.kind === 'tableCaption') {
              const cap = l.kind === 'figureCaption' ? docFormat?.figureCaption : docFormat?.tableCaption
              const normCapText = String(l.text ?? '').replace(/\r\n?/g, '\n').replace(/<br\s*\/?>/gi, '\n')
              return h('div', {
                key: 'cc-' + String(i),
                className: 'sw-covline',
                style: {
                  fontFamily: cssFontFamily(l.font ?? cap?.font ?? docFormat?.body.font, l.westFont ?? cap?.westFont ?? docFormat?.body.westFont),
                  fontSize: String(l.size ?? cap?.size ?? 10.5) + 'pt',
                  fontWeight: (l.bold ?? cap?.bold) ? 700 : 400,
                  ...(l.italic ? { fontStyle: 'italic' } : {}),
                  ...(l.color != null && l.color !== '' ? { color: l.color } : {}),
                  textAlign: (l.align === 'both' ? 'justify' : l.align) ?? (cap?.align === 'both' ? 'justify' : cap?.align) ?? 'center',
                  textIndent: '0',
                  lineHeight: coverWordLineHeight(l.lineSpacing ?? 1.15),
                  marginTop: String(l.spaceBefore ?? cap?.spaceBefore ?? 4) + 'pt',
                  marginBottom: String(l.spaceAfter ?? cap?.spaceAfter ?? 6) + 'pt',
                },
              }, renderInlineRich(normCapText))
            }
            if (l.kind === 'image') {
              const imgW = typeof l.width === 'number' && Number.isFinite(l.width) && l.width > 0
                ? Math.min(l.width, maxImgCm)
                : COVER_A4_DEFAULT_IMG_CM
              return h('div', {
                key: 'ci-' + String(i),
                className: 'sw-covimg',
                style: l.align != null ? { textAlign: l.align === 'both' ? 'justify' : l.align } : undefined,
              },
                l.imageUrl != null && l.imageUrl !== ''
                  ? h(RotatedImage, { key: 'body-img-' + String(i) + '-' + l.imageUrl, src: l.imageUrl, alt: '封面图片', rotate: l.rotate, style: { width: String(imgW) + 'cm' } })
                  : h('span', { className: 'sw-dim' }, l.label ?? ('[图片] ' + String(l.image ?? ''))),
              )
            }
            const st = resolveCoverTextStyle(l, null)
            const textAlign = st.align === 'both' ? 'justify' : st.align
            const explicitIndent = typeof (l as { firstLineIndent?: number }).firstLineIndent === 'number'
              && Number.isFinite((l as { firstLineIndent?: number }).firstLineIndent)
              && ((l as { firstLineIndent?: number }).firstLineIndent as number) > 0
              ? ((l as { firstLineIndent?: number }).firstLineIndent as number)
              : 0
            const rawText = String(l.text ?? '').replace(/\r\n?/g, '\n').replace(/<br\s*\/?>/gi, '\n')
            const hasVisibleSpaces = /[ \u00a0\u3000]/.test(rawText)
            const needsMinHeight = rawText === '' || rawText.trim() === ''
            const displayText = rawText === ''
              ? '\u00a0'
              : rawText.endsWith('\n')
                ? rawText + '\u00a0'
                : (rawText.trim() === '' && !hasVisibleSpaces ? '\u00a0' : rawText)
            return h('div', {
              key: 'cl-' + String(i),
              className: 'sw-covline',
              style: {
                fontFamily: cssFontFamily(st.font, st.westFont),
                fontSize: String(st.size) + 'pt',
                fontWeight: st.bold ? 700 : 400,
                ...(st.italic ? { fontStyle: 'italic' } : {}),
                ...(st.color != null ? { color: st.color } : {}),
                textIndent: explicitIndent > 0 ? String(explicitIndent) + 'em' : '0',
                ...(needsMinHeight ? { minHeight: '1em' } : {}),
                textAlign,
                lineHeight: coverWordLineHeight(st.lineSpacing),
                marginTop: String(st.spaceBefore) + 'pt',
                marginBottom: String(st.spaceAfter) + 'pt',
              },
            }, displayText === '\u00a0' ? '\u00a0' : renderInlineRich(displayText))
          }),
        ),
      )
    }

    const effHdrEnabled = docFormat != null
      ? docFormat.header?.enabled !== false
      : (spec.header != null && spec.header.text !== '')
    const effHdrRawText = docFormat?.header?.text ?? spec.header?.text ?? ''
    const effHdrText = resolvedHeaderText != null
      ? resolvedHeaderText
      : ((spec.header?.text != null && spec.header.text !== '' && (effHdrRawText === '' || effHdrRawText.includes('{{')))
        ? spec.header.text
        : effHdrRawText)
    const effHdrAlign = (docFormat?.header?.align ?? spec.header?.align ?? 'center') as 'left' | 'center' | 'right'
    const effHdrUnderline = docFormat?.header?.underline !== false
    const effHdrFontFamily = docFormat?.header?.font != null && docFormat.header.font !== ''
      ? cssFontFamily(docFormat.header.font, docFormat.header.westFont)
      : undefined
    const effHdrFontSize = docFormat?.header?.size != null ? String(docFormat.header.size) + 'pt' : '9pt'

    if (page.kind === 'toc') {
      const isFigOrTblToc = page.tocKind === 'lof' || page.tocKind === 'lot'
      const tocCfg = docFormat?.toc
      const tocLevels = tocCfg?.styles?.levels
      const tocHeadingStyle = tocCfg?.styles?.heading
      const tocFigTblStyle = tocCfg?.styles?.figureTable
      const tocPageNumStyle = tocCfg?.styles?.pageNumber
      const showTocPageNums = tocCfg?.showPageNumbers !== false
      const tocLeader = tocCfg?.tabLeader ?? 'dot'
      const tocLeaderBorder = tocLeader === 'hyphen'
        ? '1px dashed #94a3b8'
        : tocLeader === 'underscore'
          ? '1px solid #94a3b8'
          : tocLeader === 'none'
            ? 'none'
            : '1px dotted #94a3b8'
      const showTocHeader = docFormat?.header?.showOnToc === true && effHdrEnabled && effHdrText !== ''
      const tocOwnPgFmt = tocCfg?.pageNumber ?? 'lowerRoman'
      const tocOwnPgStart = tocCfg?.pageNumberStart ?? 1
      const tocOwnPgText = formatPageNumByFmt(tocOwnPgStart + (page.tocSecIdx ?? 0), tocOwnPgFmt)
      const tocFtrCfg = tocCfg?.footer
      const tocFtrAlign = (tocFtrCfg?.align ?? docFormat?.footer?.align ?? 'center') as 'left' | 'center' | 'right'
      const tocFtrFont = tocFtrCfg?.font ?? docFormat?.footer?.font
      const tocFtrWestFont = tocFtrCfg?.westFont ?? docFormat?.footer?.westFont
      const tocFtrSize = tocFtrCfg?.size ?? docFormat?.footer?.size

      return h('div', { className: 'sw-ap-page-in', style: padStyle },
        showTocHeader
          ? h('div', {
            className: 'sw-ap-hdr',
            style: {
              ...hdrPosStyle,
              textAlign: effHdrAlign,
              borderBottom: effHdrUnderline ? '1px solid #cbd5e1' : 'none',
              ...(effHdrFontFamily != null ? { fontFamily: effHdrFontFamily } : {}),
              fontSize: effHdrFontSize,
            },
          }, effHdrText)
          : null,
        page.isFirst
          ? h('div', {
            className: 'sw-ap-toctitle',
            style: {
              ...(tocHeadingStyle?.font ? { fontFamily: cssFontFamily(tocHeadingStyle.font, tocHeadingStyle.westFont) } : {}),
              ...(tocHeadingStyle?.size != null ? { fontSize: String(tocHeadingStyle.size) + 'pt' } : {}),
              ...(tocHeadingStyle?.bold != null ? { fontWeight: tocHeadingStyle.bold ? 700 : 400 } : {}),
              ...(tocHeadingStyle?.align != null ? { textAlign: tocHeadingStyle.align === 'both' ? 'justify' : tocHeadingStyle.align } : {}),
              ...(tocHeadingStyle?.lineSpacing != null ? { lineHeight: String(tocHeadingStyle.lineSpacing) } : {}),
            },
          }, page.title)
          : null,
        h('div', { className: 'sw-ap-toclist' },
          page.entries.map((ent, idx) => {
            const levelStyle = !isFigOrTblToc && Array.isArray(tocLevels)
              ? (tocLevels.find((lv, li) => (lv.level ?? li + 1) === ent.level) ?? tocLevels[ent.level - 1])
              : undefined
            const rowCfg = isFigOrTblToc ? tocFigTblStyle : levelStyle
            const isBold = isFigOrTblToc
              ? (tocFigTblStyle?.bold === true)
              : (levelStyle?.bold != null ? levelStyle.bold === true : ent.level === 1)
            const rowClass = isFigOrTblToc
              ? 'sw-ap-tocrow sw-ap-tocrow-sub'
              : 'sw-ap-tocrow lv' + String(Math.min(4, ent.level))
            const leftPad = rowCfg?.leftIndentCm != null
              ? String(Math.round(rowCfg.leftIndentCm * 37.795)) + 'px'
              : (isFigOrTblToc ? '0px' : String((ent.level - 1) * 18) + 'px')
            return h('div', {
              key: 'te-' + ent.id + '-' + String(idx),
              className: rowClass,
              style: {
                paddingLeft: leftPad,
                fontWeight: isBold ? 700 : 400,
                ...(rowCfg?.font ? { fontFamily: cssFontFamily(rowCfg.font, rowCfg.westFont) } : {}),
                ...(rowCfg?.size != null ? { fontSize: String(rowCfg.size) + 'pt' } : {}),
                ...(rowCfg?.lineSpacing != null ? { lineHeight: String(rowCfg.lineSpacing) } : {}),
              },
              title: ent.targetPage != null
                ? '点击跳转到第 ' + String(ent.pageNum) + ' 页'
                : (ent.pageNum === 0 ? '正在计算页码…' : '点击跳转到该章节'),
              onClick: () => {
                if (ent.targetPage != null) jumpToPage(ent.targetPage)
                else jumpToNode(ent.id)
              },
            },
              h('span', { className: 'sw-ap-toctxt' }, (() => {
                if (isFigOrTblToc) return ent.title
                const p = headingPrefixFor(docFormat, ent.level, ent.headingNum)
                return p !== '' ? p + stripLeadingHeadingNumber(ent.title) : ent.title
              })()),
              showTocPageNums
                ? h('span', { className: 'sw-ap-tocdots', style: { borderBottom: tocLeaderBorder } })
                : null,
              showTocPageNums
                ? h('span', {
                  className: 'sw-ap-tocpg',
                  style: {
                    ...(tocPageNumStyle?.font ? { fontFamily: cssFontFamily(tocPageNumStyle.font, tocPageNumStyle.westFont) } : {}),
                    ...(tocPageNumStyle?.size != null ? { fontSize: String(tocPageNumStyle.size) + 'pt' } : {}),
                    ...(tocPageNumStyle?.bold != null ? { fontWeight: tocPageNumStyle.bold ? 700 : 400 } : {}),
                  },
                }, ent.pageNum > 0 ? String(ent.pageNum) : '…')
                : null,
            )
          }),
        ),
        tocOwnPgText !== ''
          ? h('div', {
            className: 'sw-ap-ftr',
            style: {
              ...ftrPosStyle,
              textAlign: tocFtrAlign,
              ...(tocFtrFont ? { fontFamily: cssFontFamily(tocFtrFont, tocFtrWestFont) } : {}),
              fontSize: tocFtrSize != null ? String(tocFtrSize) + 'pt' : '9pt',
            },
          }, tocOwnPgText)
          : null,
      )
    }

    // Body page
    const headingMap = new Map<number, DocHeadingStyle>()
    for (const hs of spec.styles.heading) headingMap.set(hs.level, hs)
    if (spec.isTemplateShell !== true && docFormat?.headings != null && docFormat.headings.length > 0) {
      for (const fh of docFormat.headings) {
        const prev = headingMap.get(fh.level)
        const isFixedLine = fh.linePt != null && fh.linePt > 0 && (fh.lineRule === 'exact' || fh.lineRule === 'atLeast')
        headingMap.set(fh.level, {
          ...(prev ?? { level: fh.level, font: fh.font, size: fh.size }),
          level: fh.level,
          font: fh.font ?? prev?.font ?? '黑体',
          westFont: fh.westFont ?? prev?.westFont,
          size: fh.size ?? prev?.size ?? 12,
          ...(fh.bold != null ? { bold: fh.bold } : {}),
          ...(fh.align != null ? { align: fh.align } : {}),
          ...(fh.spaceBefore != null ? { before: fh.spaceBefore } : {}),
          ...(fh.spaceAfter != null ? { after: fh.spaceAfter } : {}),
          ...(isFixedLine
            ? { line: undefined, linePt: fh.linePt, lineRule: fh.lineRule }
            : (fh.lineSpacing != null ? { line: fh.lineSpacing, linePt: undefined, lineRule: 'auto' } : {})),
          ...(fh.keepNext != null ? { keepNext: fh.keepNext } : {}),
          ...(fh.pageBreakBefore != null ? { pageBreakBefore: fh.pageBreakBefore } : {}),
        })
      }
    }
    const effectiveBody = effectiveBodyStyleOf(spec.styles.body, docFormat)
    const bodyFont = cssFontFamily(effectiveBody.font, effectiveBody.westFont)
    const bodyMetrics = resolveBodyLineMetrics(effectiveBody)
    const capMetrics = resolvePreviewCaptionMetrics(spec, docFormat)
    const figCapStyle = capMetrics.figureCaption
    const tblCapStyle = capMetrics.tableCaption
    const effTblFmt = spec.isTemplateShell === true ? null : (docFormat?.table ?? null)
    const tblFont = cssFontFamily(
      effTblFmt?.font ?? spec.styles.tableText?.font,
      effTblFmt?.westFont ?? spec.styles.tableText?.westFont ?? effectiveBody.westFont,
    )
    const tblSizePt = effTblFmt?.size ?? spec.styles.tableText?.size ?? 10.5
    const threeLine = spec.table?.threeLine === true && spec.isTemplateShell !== true
    const tblStyle = {
      fontFamily: tblFont,
      fontSize: String(tblSizePt) + 'pt',
      lineHeight: wordAutoLineHeightCss(effTblFmt?.lineSpacing ?? spec.styles.tableText?.line ?? 1.15, {
        font: effTblFmt?.font ?? spec.styles.tableText?.font,
        linePt: effTblFmt?.linePt ?? spec.styles.tableText?.linePt,
        lineRule: effTblFmt?.lineRule ?? spec.styles.tableText?.lineRule,
      }),
    }

    const renderBodyItem = (
      it: BodyRenderItem,
      idx: number,
      inlineSlots?: { contentEditor?: unknown; captionEditor?: unknown },
      effBlockIdx?: number,
      effCaptionBlockIdx?: number,
    ): unknown => {
      const contentEditor = inlineSlots?.contentEditor
      const captionEditor = inlineSlots?.captionEditor
      const resolvedBlockIdx = effBlockIdx ?? (it.kind !== 'emptyHint' ? it.sourceBlockIdx : undefined)
      const resolvedCapBlockIdx = effCaptionBlockIdx ?? ((it.kind === 'image' || it.kind === 'table') ? it.captionSourceBlockIdx : undefined)
      const k = 'b-' + String(page.pageNum) + '-' + String(idx)
      const nid = it.sourceNodeId
      const activeQ = findOpen ? findQuery : ''
      const isActiveHitBlock = activeFindHit != null && activeFindHit.pageNum === page.pageNum && activeFindHit.blockIdx === idx
      if (it.kind === 'heading') {
        const hs = headingMap.get(it.level)
        const st = nid != null ? data?.nodeStates[nid] : undefined
        const showUnconfirmed = it.isNodeHeading === true && st != null && st.kind !== 'module'
          && (!st.confirmed || (st.reconfirm !== '' && st.reconfirm !== 'none'))
        const targetKey = it.anchorId ?? (it.isNodeHeading === true ? nid : undefined)
        const isHl = targetKey != null && targetKey === hlNodeId
        const p = headingPrefixFor(docFormat, it.level, it.headingNum)
        const txt = p !== '' ? stripLeadingHeadingNumber(it.text) : it.text
        const canEditTitle = viewMode === 'edit' && !(reviewMode && reviewDisplay === 'markup') && it.isNodeHeading === true && nid != null && nid !== ''
        const isEditingThisTitle = canEditTitle && editingTitle != null && editingTitle.nodeId === nid
        const hAlign = it.align ?? hs?.align ?? (it.level === 1 ? 'center' : 'left')
        const pendingTitle = it.isNodeHeading === true && nid != null ? pendingTitles[nid] : undefined
        const origCleanTitle = it.isNodeHeading === true && nid != null ? getOrigCleanNodeTitle(nid) : ''
        const showTitleRevMarkup = reviewMode
          && reviewDisplay === 'markup'
          && it.isNodeHeading === true
          && pendingTitle != null
          && origCleanTitle !== ''
          && pendingTitle !== origCleanTitle
        return h('div', {
          key: k,
          className: 'sw-ap-h sw-ap-h' + String(Math.min(6, it.level)) + (isHl ? ' hl' : '') + (canEditTitle && !isEditingThisTitle ? ' sw-ap-h-editable' : '') + (isEditingThisTitle ? ' sw-ap-h-editing' : ''),
          'data-node-id': nid,
          'data-node-heading': it.isNodeHeading === true ? '1' : undefined,
          'data-block-idx': it.isNodeHeading !== true && resolvedBlockIdx != null ? String(resolvedBlockIdx) : undefined,
          title: canEditTitle && !isEditingThisTitle ? '点击原地修改标题名称' : undefined,
          onClick: canEditTitle && !isEditingThisTitle
            ? (e: { stopPropagation(): void }) => {
              if (typeof window !== 'undefined' && (window.getSelection?.()?.toString().trim() ?? '') !== '') return
              e.stopPropagation()
              flushEditingTitleSync()
              activeEditorFlushRef.current?.()
              if (typeof document !== 'undefined' && document.activeElement instanceof HTMLElement) {
                document.activeElement.blur()
              }
              setEditorDeactivateSeq((n) => n + 1)
              frozenDraftRef.current = null
              if (activeEditBlock != null) setActiveEditBlock(null)
              if (activeDraftKey !== '') setActiveDraftKey('')
              if (selectedFigureId !== '') setSelectedFigureId('')
              const startDraft = pendingTitlesRef.current[nid] ?? txt
              const nextEdit = { nodeId: nid, origTitle: startDraft, draft: startDraft }
              editingTitleRef.current = nextEdit
              setEditingTitle(nextEdit)
              if (typeof requestAnimationFrame === 'function') {
                requestAnimationFrame(() => { titleInputRef.current?.focus(); titleInputRef.current?.select() })
              }
            }
            : (isEditingThisTitle ? (e: { stopPropagation(): void }) => e.stopPropagation() : undefined),
          onDoubleClick: canEditTitle ? (e: { stopPropagation(): void }) => e.stopPropagation() : undefined,
          style: {
            fontFamily: it.font != null && it.font !== '' ? cssFontFamily(it.font, hs?.westFont) : cssFontFamily(hs?.font, hs?.westFont),
            fontSize: String(it.size ?? hs?.size ?? 12) + 'pt',
            textAlign: hAlign,
            fontWeight: hs?.bold === false ? 400 : 700,
            lineHeight: it.lineSpacing != null
              ? wordAutoLineHeightCss(it.lineSpacing, it.font ?? hs?.font)
              : wordAutoLineHeightCss(hs?.line ?? 1.35, {
                font: hs?.font,
                linePt: hs?.linePt,
                lineRule: hs?.lineRule,
              }),
            ...(it.color != null ? { color: it.color } : {}),
            marginTop: String(hs?.before ?? 8) + 'pt',
            marginBottom: String(hs?.after ?? 4) + 'pt',
          },
        },
          p !== '' ? h('span', { key: 'hp', className: 'sw-ap-h-num', 'data-be-prefix': 'true' }, p) : null,
          isEditingThisTitle
            ? h('input', {
              key: 'ht-in',
              ref: titleInputRef,
              type: 'text',
              className: 'sw-ap-h-input',
              value: editingTitle.draft,
              'aria-label': '修改标题名称',
              style: { textAlign: hAlign },
              onClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
              onDoubleClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
              onInput: (e: { target: { value: string } }) => {
                const v = e.target.value
                if (editingTitleRef.current != null && editingTitleRef.current.nodeId === nid) {
                  editingTitleRef.current = { ...editingTitleRef.current, draft: v }
                }
                setEditingTitle((prev) => (prev != null && prev.nodeId === nid ? { ...prev, draft: v } : prev))
              },
              onBlur: () => { flushEditingTitleSync() },
              onKeyDown: (e: KeyboardEvent) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  e.stopPropagation()
                  flushEditingTitleSync()
                } else if (e.key === 'Escape') {
                  e.preventDefault()
                  e.stopPropagation()
                  editingTitleRef.current = null
                  setEditingTitle(null)
                }
              },
            })
            : (showTitleRevMarkup
              ? h('span', { key: 'ht', className: 'sw-ap-h-rev' },
                h('del', { key: 'ht-del', className: 'sw-ap-rev-del' }, origCleanTitle),
                h('ins', { key: 'ht-ins', className: 'sw-ap-rev-ins' }, pendingTitle),
              )
              : h('span', { key: 'ht' }, (() => {
                const renderSeg = (t: string): unknown => (activeQ !== ''
                  ? renderRichWithFindMarks(t, activeQ, findCase, isActiveHitBlock ? activeFindHit.occInBlock : null, k + '-ht')
                  : renderInlineRich(t))
                return polishPanel != null && nid === polishPanel.nodeId
                  ? renderRichWithPolishLock(txt, polishPanel.selectedText, polishBusy, k + '-hpl', renderSeg)
                  : renderSeg(txt)
              })())),
          showUnconfirmed ? h('span', { className: 'sw-ap-unconf' }, '未确认') : null,
          viewMode !== 'edit' && it.isNodeHeading === true && nid != null && (openCommentsByNode.get(nid)?.length ?? 0) > 0
            ? h('button', {
              type: 'button',
              className: 'sw-ap-cmt-chip',
              title: '查看本节 ' + String(openCommentsByNode.get(nid)?.length ?? 0) + ' 条未处理批注',
              onClick: (e: { stopPropagation(): void }) => {
                e.stopPropagation()
                focusCommentsForNode(nid)
              },
            }, '批注 ' + String(openCommentsByNode.get(nid)?.length ?? 0))
            : null,
          !isEditingThisTitle && activeStaticNodeId === nid && nid !== '' && activeDraftKey !== nid
            ? renderPreviewNodeBar(nid, txt)
            : null,
        )
      }
      if (it.kind === 'emptyHint') {
        const emptyHintText = viewMode === 'edit' ? '（本节暂无正文，点击此处输入内容）' : '（本节暂无正文）'
        return h('div', { key: k, className: 'sw-ap-emptysec', 'data-node-id': nid, 'data-block-idx': '0' }, emptyHintText)
      }
      if (it.kind === 'aiPlaceholder') {
        if (viewMode === 'edit') {
          return h('div', {
            key: k,
            className: 'sw-cov-ai-placeholder',
            'data-node-id': nid,
            'data-block-idx': resolvedBlockIdx != null ? String(resolvedBlockIdx) : undefined,
            'data-ai-placeholder': '1',
            title: '点击配置提示词并生成正文',
            style: {
              marginTop: String(bodyMetrics.beforePt) + 'pt',
              marginBottom: String(bodyMetrics.afterPt) + 'pt',
              cursor: 'pointer',
            },
          },
            h('span', { className: 'sw-cov-ai-ph-key' }, '✨ {{AI段落：' + it.aiKey + '}}'),
            h('span', { className: 'sw-cov-ai-ph-hint' }, '点击配置提示词并生成'),
          )
        }
        return h('div', {
          key: k,
          className: 'sw-cov-ai-placeholder',
          'data-node-id': nid,
          'data-block-idx': resolvedBlockIdx != null ? String(resolvedBlockIdx) : undefined,
          'data-ai-placeholder': '1',
          style: {
            marginTop: String(bodyMetrics.beforePt) + 'pt',
            marginBottom: String(bodyMetrics.afterPt) + 'pt',
            opacity: 0.85,
          },
        },
          h('span', { className: 'sw-cov-ai-ph-key' }, '✨ {{AI段落：' + it.aiKey + '}}'),
          h('span', { className: 'sw-cov-ai-ph-hint' }, '未生成（切换编辑态可配置生成）'),
        )
      }
      if (it.kind === 'para') {
        const nodeOpenCmts = viewMode !== 'edit' && nid != null ? (openCommentsByNode.get(nid) ?? []) : []
        const renderParaText = (t: string): unknown => {
          if (activeQ !== '') {
            return renderRichWithFindMarks(t, activeQ, findCase, isActiveHitBlock ? activeFindHit.occInBlock : null, k + '-p')
          }
          if (viewMode !== 'edit' && nid != null && nodeOpenCmts.length > 0) {
            return renderRichWithCommentAnchors(t, nid, nodeOpenCmts, pulseCommentKey, k + '-ca', focusCommentsForNode)
          }
          return renderInlineRich(t)
        }
        const rawParaAlign = it.align ?? effectiveBody.align ?? 'justify'
        const paraAlign = rawParaAlign === 'both' ? 'justify' : rawParaAlign
        const isJustify = paraAlign === 'justify'
        const displayParaText = it.text === ''
          ? '\u00a0'
          : (it.text.trim() === ''
            ? it.text.replace(/ /g, '\u00a0')
            : (it.text.endsWith('\n') ? it.text + '\u00a0' : it.text))
        return h('div', {
          key: k,
          className: 'sw-ap-p',
          'data-node-id': nid,
          'data-block-idx': resolvedBlockIdx != null ? String(resolvedBlockIdx) : undefined,
          'data-para-offset': it.paraCharOffset != null && it.paraCharOffset > 0 ? String(it.paraCharOffset) : undefined,
          style: {
            fontFamily: it.font != null && it.font !== '' ? cssFontFamily(it.font, spec.styles.body.westFont) : bodyFont,
            fontSize: String(it.size ?? bodyMetrics.fontSizePt) + 'pt',
            lineHeight: it.lineSpacing != null
              ? wordAutoLineHeightCss(it.lineSpacing, it.font ?? effectiveBody.font)
              : bodyMetrics.lineHeightCss,
            ...(it.color != null ? { color: it.color } : {}),
            marginTop: it.continued === true ? '0' : String(bodyMetrics.beforePt) + 'pt',
            marginBottom: it.splitBottom === true ? '0' : String(bodyMetrics.afterPt) + 'pt',
            textIndent: it.continued === true
              ? '0'
              : (it.firstLineIndent != null
                ? (it.firstLineIndent > 0 ? String(it.firstLineIndent) + 'em' : '0')
                : (bodyMetrics.firstIndentChars > 0 ? String(bodyMetrics.firstIndentChars) + 'em' : '0')),
            textAlign: paraAlign,
            textAlignLast: it.splitBottom === true && isJustify ? 'justify' : 'auto',
          },
        }, it.text === ''
          ? '\u00a0'
          : (polishPanel != null && nid === polishPanel.nodeId
            ? renderRichWithPolishLock(
              displayParaText,
              polishPanel.selectedText,
              polishBusy,
              k + '-ppl',
              renderParaText,
            )
            : (activeQ !== ''
              ? renderRichWithFindMarks(displayParaText, activeQ, findCase, isActiveHitBlock ? activeFindHit.occInBlock : null, k + '-p')
              : (viewMode !== 'edit' && nid != null && nodeOpenCmts.length > 0
                ? renderRichWithCommentAnchors(displayParaText, nid, nodeOpenCmts, pulseCommentKey, k + '-ca', focusCommentsForNode)
                : renderInlineRich(displayParaText)))))
      }
      if (it.kind === 'image') {
        const isSvgImg = /\.svg$/i.test(it.path)
        const canEditSvgNow = viewMode === 'edit' && isSvgImg
        const canDownloadImg = contentEditor == null && props.dir !== '' && !/^https?:/i.test(it.path)
        const hasOverlayActions = (canEditSvgNow && contentEditor == null) || canDownloadImg
        const imgDownloadTitle = (it.caption ?? it.captionLabel ?? '').trim()
        const isFigureNode = resolvedBlockIdx == null && nid != null && nid !== '' && data?.nodeStates[nid]?.kind === 'figure'
        const isFigureSelected = viewMode === 'edit' && !(reviewMode && reviewDisplay === 'markup') && isFigureNode && selectedFigureId === nid
        const isStandalone = page.standaloneImage === true
        const effPageSize = normalizeDocPaperSize(
          page.paperSize ?? (spec.isTemplateShell !== true ? docFormat?.page?.size : undefined) ?? spec.page?.size,
        )
        const imgFmt = !isStandalone
          ? resolvePreviewImageMaxHeightPx(spec.isTemplateShell === true ? null : docFormat?.image, page.orientation === 'landscape', effPageSize)
          : null
        const hasFigCaption = captionEditor != null || (it.captionLabel != null && it.captionLabel.trim() !== '')
        const svgHitCount = activeQ !== '' && it.svgText != null && it.svgText !== ''
          ? countLiteralOccurrences(it.svgText, activeQ, findCase)
          : 0
        const isActiveSvgHit = isActiveHitBlock && activeFindHit?.isSvgText === true
        const effImgAlign = it.align ?? imgFmt?.align ?? 'center'
        const effImgMargin = effImgAlign === 'left' ? '0 auto 0 0' : (effImgAlign === 'right' ? '0 0 0 auto' : '0 auto')
        const standaloneAlignItems = it.align === 'left' ? 'flex-start' : (it.align === 'right' ? 'flex-end' : 'center')
        const figMaxCm = effPageSize === 'A3'
          ? (page.orientation === 'landscape' ? 38 : 26)
          : (page.orientation === 'landscape' ? 24 : 16)
        const figDefaultWidthPct = isStandalone ? 100 : (imgFmt?.widthPct ?? 100)
        const standaloneImgMaxHPx = isStandalone
          ? computeStandaloneImageMaxHeightPx(effPageSize, page.orientation, mTop, mBot, hasFigCaption)
          : 0
        const effImgMaxHPx = isStandalone ? standaloneImgMaxHPx : (imgFmt?.effMaxH ?? null)
        const imgFrameNode = contentEditor != null
          ? contentEditor
          : h(ResizableImageFrame, {
            enabled: isFigureSelected,
            align: effImgAlign,
            currentWidthCm: it.width,
            defaultWidthPct: figDefaultWidthPct,
            maxWidthCm: figMaxCm,
            onCommitWidthCm: (nextCm) => {
              if (nid != null && nid !== '') stageFigureLayoutEdit(nid, { width: nextCm })
            },
            renderImage: (liveWidthCm) => {
              const imgMetrics = resolveActiveImageBoxMetrics({
                explicitWidthCm: liveWidthCm ?? it.width,
                defaultWidthPct: figDefaultWidthPct,
                maxHeightPx: effImgMaxHPx,
                maxWidthCm: figMaxCm,
                align: effImgAlign,
                standaloneImage: isStandalone,
              })
              return h(RotatedImage, {
                className: 'sw-ap-img',
                src: contentMediaUrl(props.dir, it.path, mediaRev),
                alt: it.caption ?? '',
                rotate: it.rotate,
                loading: 'lazy',
                title: canEditSvgNow ? '单击选中调整尺寸/对齐/旋转，双击编辑 SVG' : (viewMode === 'edit' ? '单击选中调整尺寸/对齐/旋转' : undefined),
                style: {
                  width: imgMetrics.imgWidth,
                  maxWidth: !isFigureSelected && imgMetrics.usePctFrame ? imgMetrics.frameMaxWidth : imgMetrics.imgMaxWidth,
                  height: 'auto',
                  ...(imgMetrics.imgMaxHeight != null ? { maxHeight: imgMetrics.imgMaxHeight } : {}),
                  objectFit: 'contain',
                  display: 'block',
                  margin: isFigureSelected ? '0 auto' : (isStandalone ? (it.align != null ? effImgMargin : '0 auto') : effImgMargin),
                  ...(canEditSvgNow || viewMode === 'edit' ? { cursor: 'pointer' } : {}),
                },
                onDoubleClick: canEditSvgNow
                  ? (e: { stopPropagation(): void }) => { e.stopPropagation(); setSvgEditTarget({ rel: it.path, nodeId: nid !== '' ? nid : undefined }) }
                  : undefined,
                onLoad: !isStandalone && reportLoadedImgDims != null
                  ? (e?: unknown) => {
                    const target = (e as { currentTarget?: HTMLImageElement } | undefined)?.currentTarget
                    if (target != null && target.naturalWidth > 0 && target.naturalHeight > 0) {
                      reportLoadedImgDims(it.path, target.naturalWidth, target.naturalHeight, it.widthPx, it.heightPx)
                    }
                  }
                  : undefined,
                onError: isWordNativeVectorPath(it.path)
                  ? (e: { currentTarget: HTMLImageElement }) => {
                    const img = e.currentTarget
                    img.style.display = 'none'
                    const host = img.parentElement
                    const box = img.closest('.sw-ap-fig') ?? host
                    if (host == null || box == null || box.querySelector('.sw-md-img-vector') != null) return
                    const tip = document.createElement('div')
                    tip.className = 'sw-md-img-vector'
                    tip.textContent = wordVectorFallbackText(it.path)
                    host.insertBefore(tip, img.nextSibling)
                  }
                  : undefined,
              })
            },
          })
        return h('figure', {
          key: k,
          className: 'sw-ap-fig'
            + (hasOverlayActions ? ' sw-ap-fig-editable' : '')
            + (viewMode === 'edit' && isFigureNode ? ' sw-ap-fig-clickable' : '')
            + (isFigureSelected ? ' sw-ap-fig-selected' : ''),
          'data-node-id': isStandalone && !isFigureNode ? undefined : nid,
          'data-block-idx': isStandalone || contentEditor != null ? undefined : (resolvedBlockIdx != null ? String(resolvedBlockIdx) : undefined),
          'data-figure-node': isFigureNode ? '1' : undefined,
          style: isStandalone
            ? {
              margin: 0,
              height: '100%',
              display: 'flex',
              flexDirection: 'column',
              alignItems: standaloneAlignItems,
              justifyContent: 'center',
              gap: '8px',
            }
            : {
              textAlign: effImgAlign,
              marginTop: String(capMetrics.imgBeforePt) + 'pt',
              marginBottom: String(hasFigCaption ? figCapStyle.spaceAfterPt : capMetrics.imgAfterPt) + 'pt',
            },
        },
          hasOverlayActions
            ? h('div', {
              className: 'sw-ap-fig-actions',
              onClick: (e: { stopPropagation(): void }) => { e.stopPropagation() },
              onDoubleClick: (e: { stopPropagation(): void }) => { e.stopPropagation() },
            },
              canEditSvgNow && contentEditor == null
                ? h('button', {
                  type: 'button',
                  className: 'sw-ap-svgedit-btn',
                  title: '编辑 SVG',
                  onClick: (e: { stopPropagation(): void }) => {
                    e.stopPropagation()
                    setSvgEditTarget({ rel: it.path, nodeId: nid !== '' ? nid : undefined })
                  },
                }, '编辑 SVG')
                : null,
              canDownloadImg
                ? h('button', {
                  type: 'button',
                  className: 'sw-ap-svgedit-btn sw-ap-imgdl-btn',
                  title: isSvgImg ? '下载 SVG 原图到本地' : '下载图片到本地',
                  onClick: (e: { stopPropagation(): void }) => {
                    e.stopPropagation()
                    const fileName = suggestMediaDownloadFilename(it.path, imgDownloadTitle)
                    triggerFileDownload(buildMediaDownloadUrl(props.dir, it.path, imgDownloadTitle), fileName)
                  },
                }, isSvgImg ? '下载 SVG' : '下载')
                : null,
            )
            : null,
          isStandalone && !isFigureNode
            ? h('div', {
              className: 'sw-ap-fig-imgbox',
              'data-node-id': contentEditor != null ? undefined : nid,
              'data-block-idx': contentEditor != null ? undefined : (resolvedBlockIdx != null ? String(resolvedBlockIdx) : undefined),
              style: {
                maxWidth: '100%',
                ...(contentEditor != null || it.width == null || it.width <= 0 ? { width: '100%' } : {}),
              },
            }, imgFrameNode)
            : imgFrameNode,
          svgHitCount > 0
            ? h('div', {
              className: 'sw-ap-svghit' + (isActiveSvgHit ? ' cur sw-ap-mark' : ''),
              title: canEditSvgNow ? '双击编辑 SVG' : '切到编辑模式后双击图片可编辑 SVG',
              style: canEditSvgNow ? { cursor: 'pointer' } : undefined,
              onDoubleClick: canEditSvgNow
                ? (e: { stopPropagation(): void }) => { e.stopPropagation(); setSvgEditTarget({ rel: it.path, nodeId: nid !== '' ? nid : undefined }) }
                : undefined,
            }, '图内命中 ' + String(svgHitCount) + ' 处（双击编辑 SVG）')
            : null,
          captionEditor != null
            ? captionEditor
            : (it.captionLabel != null
              ? h('figcaption', {
                className: 'sw-ap-cap',
                'data-node-id': nid,
                'data-block-idx': resolvedCapBlockIdx != null ? String(resolvedCapBlockIdx) : undefined,
                style: {
                  fontFamily: figCapStyle.fontFamily,
                  fontSize: String(figCapStyle.sizePt) + 'pt',
                  fontWeight: figCapStyle.bold ? 700 : 400,
                  lineHeight: figCapStyle.lineHeightCss,
                  textAlign: figCapStyle.align,
                  marginTop: isStandalone ? '0' : String(capMetrics.imgAfterPt + figCapStyle.spaceBeforePt) + 'pt',
                  marginBottom: '0',
                },
              }, activeQ !== ''
                ? renderRichWithFindMarks(it.captionLabel, activeQ, findCase, isActiveHitBlock && activeFindHit?.isSvgText !== true ? activeFindHit.occInBlock : null, k + '-fc')
                : (() => {
                  const pm = /^(?:图|表)\s+\d+(?:-\d+)?\s+/.exec(it.captionLabel)
                  return pm != null
                    ? [h('span', { key: k + '-fcp', 'data-be-prefix': 'true' }, pm[0]), it.captionLabel.slice(pm[0].length)]
                    : it.captionLabel
                })())
              : null),
        )
      }
      if (it.kind === 'table') {
        const tblFindHl = activeQ !== ''
          ? {
            query: activeQ,
            caseSensitive: findCase,
            activeCellKey: isActiveHitBlock ? (activeFindHit.cellKey ?? null) : null,
            activeOcc: isActiveHitBlock ? activeFindHit.occInBlock : null,
          }
          : null
        const hasTblCaption = captionEditor != null || (it.captionLabel != null && it.captionLabel.trim() !== '')
        return h('div', {
          key: k,
          className: 'sw-ap-tblbox',
          'data-node-id': nid,
          'data-block-idx': contentEditor != null ? undefined : (resolvedBlockIdx != null ? String(resolvedBlockIdx) : undefined),
          'data-tbl-row-offset': contentEditor != null ? undefined : (it.sliceRowOffset != null && it.sliceRowOffset > 0 ? String(it.sliceRowOffset) : undefined),
          style: {
            marginTop: hasTblCaption ? String(tblCapStyle.spaceBeforePt) + 'pt' : '0',
            marginBottom: String(capMetrics.tblAfterPt) + 'pt',
          },
        },
          captionEditor != null
            ? captionEditor
            : (it.captionLabel != null
              ? h('div', {
                className: 'sw-ap-cap',
                'data-node-id': nid,
                'data-block-idx': resolvedCapBlockIdx != null ? String(resolvedCapBlockIdx) : undefined,
                style: {
                  fontFamily: tblCapStyle.fontFamily,
                  fontSize: String(tblCapStyle.sizePt) + 'pt',
                  fontWeight: tblCapStyle.bold ? 700 : 400,
                  lineHeight: tblCapStyle.lineHeightCss,
                  textAlign: tblCapStyle.align,
                  marginTop: '0',
                  marginBottom: String(tblCapStyle.spaceAfterPt) + 'pt',
                },
              }, activeQ !== ''
                ? renderRichWithFindMarks(it.captionLabel, activeQ, findCase, isActiveHitBlock && activeFindHit.cellKey === 'cap' ? activeFindHit.occInBlock : null, k + '-tc')
                : (() => {
                  const pm = /^(?:表|图)\s+\d+(?:-\d+)?\s+/.exec(it.captionLabel)
                  const hasCont = it.captionLabel.endsWith('（续）')
                  if (pm == null && !hasCont) return it.captionLabel
                  const bodyStart = pm != null ? pm[0].length : 0
                  const bodyEnd = hasCont ? it.captionLabel.length - 3 : it.captionLabel.length
                  return [
                    pm != null ? h('span', { key: k + '-tcp', 'data-be-prefix': 'true' }, pm[0]) : null,
                    it.captionLabel.slice(bodyStart, Math.max(bodyStart, bodyEnd)),
                    hasCont ? h('span', { key: k + '-tcs', 'data-be-prefix': 'true' }, '（续）') : null,
                  ]
                })())
              : null),
          contentEditor != null
            ? contentEditor
            // 套壳母版项目：预览保持原有「标准网格表」口径（母版自带表样式，不套格式预设）
            : renderSimTable(
            it.rows,
            it.cells,
            it.colAligns,
            false,
            k,
            threeLine,
            tblStyle,
            it.colWidthPcts,
            spec.isTemplateShell === true ? null : (docFormat?.table ?? null),
            it.rowHeights,
            tblFindHl,
            computeTableWidthPct(
              it.colWidths,
              Math.max(
                4,
                resolvePaperSizeCm(
                  page.paperSize ?? (spec.isTemplateShell !== true ? docFormat?.page?.size : undefined) ?? spec.page?.size,
                  page.orientation,
                ).widthCm - leftCm - rightCm,
              ),
            ),
            it.fontSize != null || it.style != null ? { fontSize: it.fontSize, style: it.style } : undefined,
          ),
        )
      }
      return null
    }

    const inlineParaStyle: Record<string, string | number> = {
      fontFamily: bodyFont,
      fontSize: String(bodyMetrics.fontSizePt) + 'pt',
      lineHeight: bodyMetrics.lineHeightCss,
      marginTop: String(bodyMetrics.beforePt) + 'pt',
      marginBottom: String(bodyMetrics.afterPt) + 'pt',
      textIndent: bodyMetrics.firstIndentChars > 0 ? String(bodyMetrics.firstIndentChars) + 'em' : '0',
      textAlign: effectiveBody.align ?? 'justify',
    }

    const renderReviewMarkupNode = (nid: string): unknown => {
      const d = drafts[nid]
      if (d == null || d.kind !== 'node') return null
      const diffRes = compareTexts(d.origMd, d.md)
      return h('div', {
        key: 'rev-node-' + nid,
        className: 'sw-ap-rev-node',
        onClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
      },
        h('div', { className: 'sw-ap-rev-node-hd' },
          h('strong', null, '审阅修订 · ' + (d.headingNum !== '' ? d.headingNum + ' ' : '') + d.title),
          h('span', { className: 'sw-grow' }),
          h('button', {
            type: 'button',
            className: 'sw-mini',
            onClick: () => { setViewMode('edit'); setActiveDraftKey(nid) },
          }, '继续编辑'),
          h('button', {
            type: 'button',
            className: 'sw-mini pri sw-be-polish-btn',
            title: selBar != null && selBar.nodeId === nid && selBar.text.trim() !== '' && selBar.text.trim() !== d.md.trim()
              ? 'AI 润色选中文字（' + String(selBar.text.trim().length) + ' 字）'
              : 'AI 润色当前整节',
            onMouseDown: (e: { preventDefault(): void }) => {
              e.preventDefault()
              snapshotSelectionForNode(nid)
            },
            onTouchStart: () => {
              snapshotSelectionForNode(nid)
            },
            onPointerDown: (e: { preventDefault(): void }) => {
              snapshotSelectionForNode(nid)
              e.preventDefault()
            },
            onClick: (e: { stopPropagation(): void; currentTarget?: EventTarget | null; clientX?: number; clientY?: number }) => {
              e.stopPropagation()
              const liveSel = typeof window !== 'undefined' ? (window.getSelection()?.toString() ?? '').trim() : ''
              const resolved = resolvePolishTargetText(liveSel, lastSelectionRef.current, nid, d.md)
              if (resolved.text === '') return
              const btn = e.currentTarget as HTMLElement | null
              const r = btn?.getBoundingClientRect?.()
              openPolishPanel(r != null ? Math.round(r.left) : (e.clientX ?? 120), r != null ? Math.round(r.bottom + 6) : (e.clientY ?? 120), nid, resolved.text, resolved.isPartial)
            },
          }, toolbarSparkleIconSvg(14), h('span', null, 'AI 润色')),
          h('button', {
            type: 'button',
            className: 'sw-mini sw-tb-iconbtn',
            'aria-label': '章节更多操作',
            title: '章节更多操作（确认本节、分页/独立页、编辑本节、跳转节点）',
            onMouseDown: (e: { preventDefault(): void }) => {
              e.preventDefault()
              snapshotSelectionForNode(nid)
            },
            onTouchStart: () => {
              snapshotSelectionForNode(nid)
            },
            onPointerDown: (e: { preventDefault(): void }) => {
              snapshotSelectionForNode(nid)
              e.preventDefault()
            },
            onClick: (e: { stopPropagation(): void; currentTarget?: EventTarget | null; clientX?: number; clientY?: number }) => {
              e.stopPropagation()
              const btn = e.currentTarget as HTMLElement | null
              const r = btn?.getBoundingClientRect?.()
              openContextMenuForNode(nid, r != null ? Math.round(r.right) : (e.clientX ?? 120), r != null ? Math.round(r.bottom + 4) : (e.clientY ?? 120), d.md.trim(), undefined, 'portrait', { fromToolbarMore: true })
            },
          }, toolbarMoreDotsIconSvg(14)),
          h('button', {
            type: 'button',
            className: 'sw-mini pri',
            title: '将当前修改确认为本节新基线',
            onClick: () => {
              const cur = draftsRef.current[nid]
              if (cur?.kind !== 'node') return
              const accepted = { ...cur, origMd: cur.md }
              draftsRef.current = { ...draftsRef.current, [nid]: accepted }
              setDrafts((prev) => ({ ...prev, [nid]: accepted }))
              props.toast('已接受本节全部修改')
            },
          }, '接受本节全部修改'),
          h('button', {
            type: 'button',
            className: 'sw-mini danger',
            title: '撤销本节所有未保存改动，恢复至基线',
            onClick: () => {
              const cur = draftsRef.current[nid]
              if (cur?.kind !== 'node') return
              const reverted = { ...cur, md: cur.origMd }
              draftsRef.current = { ...draftsRef.current, [nid]: reverted }
              setDrafts((prev) => ({ ...prev, [nid]: reverted }))
              props.toast('已撤销本节修改')
            },
          }, '撤销本节修改'),
        ),
        ...diffRes.blocks.map((blk, bi) => {
          if (blk.kind === 'same') {
            return h('div', { key: 'rb-s-' + String(bi), className: 'sw-ap-p', style: inlineParaStyle }, blk.left.join('\n'))
          }
          if (blk.kind === 'del') {
            return h('div', { key: 'rb-d-' + String(bi), className: 'sw-ap-p', style: inlineParaStyle },
              h('del', { className: 'sw-ap-rev-del' }, blk.left.join('\n')),
            )
          }
          if (blk.kind === 'ins') {
            return h('div', { key: 'rb-i-' + String(bi), className: 'sw-ap-p', style: inlineParaStyle },
              h('ins', { className: 'sw-ap-rev-ins' }, blk.right.join('\n')),
            )
          }
          const lText = blk.left.join('\n')
          const rText = blk.right.join('\n')
          const segs = diffSegments(lText, rText)
          const fmtOnly = lText.replace(/<!--\s*fmt:[^>]*-->/g, '') === rText.replace(/<!--\s*fmt:[^>]*-->/g, '')
          return h('div', { key: 'rb-r-' + String(bi), className: 'sw-ap-p', style: inlineParaStyle },
            fmtOnly
              ? h('span', { className: 'sw-ap-rev-fmt', title: '格式变更' }, rText.replace(/<!--\s*fmt:[^>]*-->/g, ''))
              : segs.map((seg, si) => (
                seg.kind === 'del'
                  ? h('del', { key: 'd-' + String(si), className: 'sw-ap-rev-del' }, seg.text)
                  : seg.kind === 'ins'
                    ? h('ins', { key: 'i-' + String(si), className: 'sw-ap-rev-ins' }, seg.text)
                    : h('span', { key: 's-' + String(si) }, seg.text)
              )),
          )
        }),
      )
    }

    const bodyChildren: unknown[] = []
    const insertedNodeIds = new Set<string>()
    let insertedSingleBlock = false
    const pageOccMap = viewMode === 'edit' ? new Map<string, number>() : null
    const nextOcc = (key: string): number => {
      if (pageOccMap == null) return 0
      const cur = pageOccMap.get(key) ?? 0
      pageOccMap.set(key, cur + 1)
      return cur
    }
    for (let idx = 0; idx < page.items.length; idx += 1) {
      const it = page.items[idx]
      const nid = it.sourceNodeId ?? ''
      let effBlockIdx: number | undefined = it.kind !== 'emptyHint' ? it.sourceBlockIdx : 0
      let effCaptionBlockIdx: number | undefined = (it.kind === 'image' || it.kind === 'table') ? it.captionSourceBlockIdx : undefined
      if (viewMode === 'edit' && it.kind !== 'emptyHint' && effBlockIdx == null && nid !== '') {
        const hint: NodeBlockIdxLookupOccurrenceHint | undefined = pageOccMap != null
          ? (it.kind === 'para'
            ? { paraExactOrdinal: nextOcc(nid + '\0p\0' + it.text) }
            : it.kind === 'heading' && it.isNodeHeading !== true
              ? { subHeadingOrdinal: nextOcc(nid + '\0h\0' + it.text) }
              : it.kind === 'image'
                ? { imageOrdinal: nextOcc(nid + '\0i\0' + it.path) }
                : it.kind === 'table'
                  ? { tableOrdinal: nextOcc(nid + '\0t\0' + (it.caption ?? '')) }
                  : undefined)
          : undefined
        const mapped = resolveBodyItemBlockIdx(it, hint)
        effBlockIdx = mapped.sourceBlockIdx
        effCaptionBlockIdx = mapped.captionSourceBlockIdx
      }
      const slotDecision = resolveSingleBlockItemSlot({
        itemKind: it.kind,
        itemNodeId: nid,
        effBlockIdx,
        effCaptionBlockIdx,
        activeNodeId: hostSingleBlock?.nodeId,
        activeBlockIdx: hostSingleBlock?.blockIdx,
      })
      if (slotDecision.mode === 'replace' && hostSingleBlock != null) {
        if (!insertedSingleBlock) {
          insertedSingleBlock = true
          bodyChildren.push(renderInlineBlockEditor(hostSingleBlock, inlineParaStyle, page.orientation === 'landscape', portalTargetOverride))
        }
        continue
      }
      if (slotDecision.mode === 'content' && hostSingleBlock != null) {
        if (!insertedSingleBlock) {
          insertedSingleBlock = true
          let imgPreviewCtx: ImagePreviewContext | undefined
          if (it.kind === 'image') {
            const isStandaloneImg = page.standaloneImage === true
            const effOrientation: 'portrait' | 'landscape' = page.orientation === 'landscape' ? 'landscape' : 'portrait'
            const effPageSize = normalizeDocPaperSize(
              page.paperSize ?? (spec.isTemplateShell !== true ? docFormat?.page?.size : undefined) ?? spec.page?.size,
            )
            const imgFmt = !isStandaloneImg
              ? resolvePreviewImageMaxHeightPx(spec.isTemplateShell === true ? null : docFormat?.image, effOrientation === 'landscape', effPageSize)
              : null
            const hasFigCap = it.captionLabel != null && it.captionLabel.trim() !== ''
            const standaloneMaxH = isStandaloneImg
              ? computeStandaloneImageMaxHeightPx(effPageSize, effOrientation, mTop, mBot, hasFigCap)
              : 0
            const figMaxCm = effPageSize === 'A3'
              ? (effOrientation === 'landscape' ? 38 : 26)
              : (effOrientation === 'landscape' ? 24 : 16)
            imgPreviewCtx = {
              paperSize: effPageSize,
              orientation: effOrientation,
              standaloneImage: isStandaloneImg,
              maxHeightPx: isStandaloneImg ? standaloneMaxH : imgFmt?.effMaxH,
              widthPct: isStandaloneImg ? 100 : (imgFmt?.widthPct ?? 100),
              align: it.align ?? imgFmt?.align ?? 'center',
              maxWidthCm: figMaxCm,
              embedInFigure: true,
            }
          }
          const contentEd = renderInlineBlockEditor(
            hostSingleBlock,
            inlineParaStyle,
            page.orientation === 'landscape',
            portalTargetOverride,
            imgPreviewCtx,
          )
          bodyChildren.push(renderBodyItem(it, idx, { contentEditor: contentEd }, effBlockIdx, effCaptionBlockIdx))
        }
        continue
      }
      if (slotDecision.mode === 'caption' && hostSingleBlock != null && !insertedSingleBlock) {
        insertedSingleBlock = true
        const capEd = renderInlineBlockEditor(hostSingleBlock, inlineParaStyle, page.orientation === 'landscape', portalTargetOverride)
        bodyChildren.push(renderBodyItem(it, idx, { captionEditor: capEd }, effBlockIdx, effCaptionBlockIdx))
        continue
      }
      if (nid !== '' && hostNodeSet.has(nid)) {
        if (!insertedNodeIds.has(nid)) {
          insertedNodeIds.add(nid)
          if (it.kind === 'heading' && it.isNodeHeading === true) {
            bodyChildren.push(renderBodyItem(it, idx, undefined, effBlockIdx, effCaptionBlockIdx))
          }
          const draftItem = drafts[nid]
          const showMarkup = reviewMode && reviewDisplay === 'markup' && activeDraftKey !== nid && draftItem?.kind === 'node' && draftItem.md !== draftItem.origMd
          bodyChildren.push(showMarkup
            ? renderReviewMarkupNode(nid)
            : renderInlineNodeEditor(nid, inlineParaStyle, page.orientation === 'landscape', portalTargetOverride))
        }
        continue
      }
      bodyChildren.push(renderBodyItem(it, idx, undefined, effBlockIdx, effCaptionBlockIdx))
    }

    const effFtrText = docFormat?.footer?.text ?? spec.footer.text ?? ''
    const effFtrPageNum = docFormat?.footer?.pageNumber ?? spec.footer.pageNumber
    const effFtrAlign = (docFormat?.footer?.align ?? 'center') as 'left' | 'center' | 'right'
    const effFtrFontFamily = docFormat?.footer?.font != null && docFormat.footer.font !== ''
      ? cssFontFamily(docFormat.footer.font, docFormat.footer.westFont)
      : undefined
    const effFtrFontSize = docFormat?.footer?.size != null ? String(docFormat.footer.size) + 'pt' : '9pt'

    const insertTokenIntoInlineHeader = (token: string): void => {
      const el = inlineHdrInputRef.current
      setInlineHeaderEdit((prev) => {
        if (prev == null) return null
        if (el != null && typeof el.selectionStart === 'number' && typeof el.selectionEnd === 'number') {
          const s = el.selectionStart
          const e = el.selectionEnd
          const next = prev.text.slice(0, s) + token + prev.text.slice(e)
          if (typeof requestAnimationFrame === 'function') {
            requestAnimationFrame(() => {
              el.focus({ preventScroll: true })
              el.setSelectionRange(s + token.length, s + token.length)
            })
          }
          return { ...prev, text: next }
        }
        return { ...prev, text: prev.text + token }
      })
    }

    return h('div', { className: 'sw-ap-page-in' + (page.softFlowTop === true ? ' soft-flow-top' : ''), style: padStyle },
      page.standaloneImage === true || page.standaloneTable === true
        ? h('div', { className: 'sw-ap-pagebadge' },
          (page.paperSize === 'A3' ? 'A3' : 'A4')
          + ' '
          + (page.orientation === 'landscape' ? '横向' : '纵向')
          + ' · 独立分页',
        )
        : null,
      effHdrEnabled && (effHdrText !== '' || viewMode === 'edit')
        ? (viewMode === 'edit' && inlineHeaderEdit != null && inlineHeaderEdit.pageNum === page.pageNum
          ? h('div', {
            className: 'sw-ap-hdr',
            style: {
              ...hdrPosStyle,
              display: 'flex',
              alignItems: 'center',
              gap: '5px',
              overflow: 'visible',
              borderBottom: effHdrUnderline ? '1px solid #cbd5e1' : 'none',
            },
            onClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
            onMouseDown: (e: { stopPropagation(): void }) => e.stopPropagation(),
          },
            h('input', {
              ref: inlineHdrInputRef,
              type: 'text',
              disabled: hfSaving,
              value: inlineHeaderEdit.text,
              placeholder: '输入页眉文字（留空默认用项目名，支持 {{project.name}}）',
              style: {
                flex: 1,
                minWidth: 0,
                border: '1px solid #60a5fa',
                borderRadius: '4px',
                padding: '1px 6px',
                font: 'inherit',
                fontSize: '10pt',
                textAlign: effHdrAlign,
                background: '#fff',
                color: '#111827',
                outline: 'none',
              },
              onInput: (e: { target: { value: string } }) => setInlineHeaderEdit((prev) => (prev != null ? { ...prev, text: e.target.value } : null)),
              onKeyDown: (e: { key: string; preventDefault(): void; stopPropagation(): void }) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  e.stopPropagation()
                  saveInlineHeaderText(inlineHeaderEdit.text)
                } else if (e.key === 'Escape') {
                  e.preventDefault()
                  e.stopPropagation()
                  setInlineHeaderEdit(null)
                }
              },
            }),
            h(HeaderFieldInsertMenu, {
              disabled: hfSaving,
              formFields: headerFormFields,
              onInsert: insertTokenIntoInlineHeader,
            }),
            h('button', {
              type: 'button',
              className: 'sw-mini',
              disabled: hfSaving,
              title: hasHeaderOverride ? '清除本项目独立页眉覆盖，恢复跟随当前格式配置' : '当前已跟随格式配置（点击重新同步）',
              onClick: () => resetInlineHeaderToFormat(),
            }, '恢复跟随格式'),
            h('button', {
              type: 'button',
              className: 'sw-mini pri',
              disabled: hfSaving,
              onClick: () => saveInlineHeaderText(inlineHeaderEdit.text),
            }, hfSaving ? '保存中…' : '确认'),
            h('button', {
              type: 'button',
              className: 'sw-mini',
              disabled: hfSaving,
              onClick: () => setInlineHeaderEdit(null),
            }, '取消'),
          )
          : h('div', {
            className: 'sw-ap-hdr' + (viewMode === 'edit' ? ' sw-ap-hf-editable' : ''),
            style: {
              ...hdrPosStyle,
              textAlign: effHdrAlign,
              borderBottom: effHdrUnderline ? '1px solid #cbd5e1' : 'none',
              color: effHdrText !== '' ? '#4b5563' : '#94a3b8',
              ...(effHdrFontFamily != null ? { fontFamily: effHdrFontFamily } : {}),
              fontSize: effHdrFontSize,
            },
            title: viewMode === 'edit' ? '点击就地修改页眉文字（样式/开关请在样式管理中配置）' : undefined,
            onClick: viewMode === 'edit'
              ? (e: { stopPropagation(): void }) => {
                e.stopPropagation()
                setHfEdit(null)
                ensureHeaderFormFields()
                setInlineHeaderEdit({ pageNum: page.pageNum, text: effHdrRawText })
                if (typeof requestAnimationFrame === 'function') {
                  requestAnimationFrame(() => inlineHdrInputRef.current?.focus({ preventScroll: true }))
                }
              }
              : undefined,
          }, effHdrText !== '' ? effHdrText : '点击输入页眉文字…'))
        : null,
      h('div', { className: 'sw-ap-body' }, bodyChildren),
      effFtrPageNum || effFtrText !== '' || viewMode === 'edit'
        ? h('div', {
          className: 'sw-ap-ftr' + (viewMode === 'edit' ? ' sw-ap-hf-editable' : ''),
          style: {
            ...ftrPosStyle,
            textAlign: effFtrAlign,
            ...(effFtrFontFamily != null ? { fontFamily: effFtrFontFamily } : {}),
            fontSize: effFtrFontSize,
          },
          title: viewMode === 'edit' ? '点击就地编辑页脚与页码（写入本项目 _源/格式.json）' : undefined,
          onClick: viewMode === 'edit'
            ? (e: { stopPropagation(): void; clientX: number; clientY: number }) => {
              e.stopPropagation()
              setHfEdit({
                kind: 'footer',
                x: e.clientX,
                y: e.clientY,
                text: effFtrText,
                pageNumber: effFtrPageNum,
                align: effFtrAlign,
              })
            }
            : undefined,
        },
          effFtrText !== '' ? h('span', null, effFtrText + '  ') : null,
          effFtrPageNum ? h('span', null, String(page.bodyPageNum)) : null,
          !effFtrPageNum && effFtrText === '' ? h('span', { style: { color: '#94a3b8' } }, '点击编辑页脚…') : null,
        )
        : null,
    )
  }

  const ctxNode = ctxMenu != null && data != null && ctxMenu.nodeId !== '__cover__'
    ? data.nodeStates[ctxMenu.nodeId] ?? null
    : null
  const ctxCanConfirm = ctxNode != null && ctxNode.kind !== 'module'
    && ctxNode.status !== 'doing' && ctxNode.status !== 'canceled'
    && (!ctxNode.confirmed || (ctxNode.reconfirm !== '' && ctxNode.reconfirm !== 'none'))

  const warnCount = data?.warnings.length ?? 0
  const unconfCount = data?.unconfirmedCount ?? 0
  const firstCoverPage = pages.find((p) => p.kind === 'cover')?.pageNum ?? null
  const firstCoverIdx = pages.findIndex((p) => p.kind === 'cover')
  const firstTocPage = pages.find((p) => p.kind === 'toc' && (p.tocKind == null || p.tocKind === 'main'))?.pageNum ?? null
  const firstLofPage = pages.find((p) => p.kind === 'toc' && p.tocKind === 'lof')?.pageNum ?? null
  const firstLotPage = pages.find((p) => p.kind === 'toc' && p.tocKind === 'lot')?.pageNum ?? null
  const coverDraft = drafts.__cover__?.kind === 'cover' ? drafts.__cover__ : null
  const mountCoverEditor = coverDraft != null && (activeDraftKey === '__cover__' || (!coverDraft.loading && coverDraft.md !== coverDraft.origMd))
  const mountedNodeIds = new Set<string>()
  const isReviewMarkup = reviewMode && reviewDisplay === 'markup'
  for (const d of Object.values(drafts)) {
    const isSingleBlockTableModal = d.kind === 'node' && (d.tblEdit?.source === 'single-block' || d.insertTableTarget?.source === 'single-block')
    if (d.kind === 'node' && !isSingleBlockTableModal && (
      (activeDraftKey === d.key && activeEditBlock == null && !isReviewMarkup && d.md.trim() !== '')
      || (isReviewMarkup && !d.loading && (d.md !== d.origMd || (activeDraftKey === d.key && activeEditBlock == null && d.md.trim() !== '')))
    )) {
      mountedNodeIds.add(d.nodeId)
    }
  }
  const firstPageIdxByNodeId = new Map<string, number>()
  for (const nid of mountedNodeIds) {
    const pIdx = pages.findIndex((p) => p.kind === 'body' && p.items.some((it) => it.sourceNodeId === nid))
    if (pIdx >= 0) firstPageIdxByNodeId.set(nid, pIdx)
  }
  const isSingleBlockActive = activeEditBlock != null && !(reviewMode && reviewDisplay === 'markup')
  const activeBlockHostPageIdx = isSingleBlockActive
    ? pages.findIndex((p: SimPage) => p.kind === 'body' && p.items.some((it) => {
      if (it.sourceNodeId !== activeEditBlock.nodeId) return false
      if (it.kind === 'emptyHint') return activeEditBlock.blockIdx === 0
      const resolved = resolveBodyItemBlockIdx(it)
      return resolved.sourceBlockIdx === activeEditBlock.blockIdx
        || ((it.kind === 'image' || it.kind === 'table') && resolved.captionSourceBlockIdx === activeEditBlock.blockIdx)
    }))
    : -1
  const editingPageNums: number[] = []
  const fullNodeHostIdxSet = new Set<number>()
  for (const pIdx of firstPageIdxByNodeId.values()) {
    fullNodeHostIdxSet.add(pIdx)
    const p = pages[pIdx]
    if (p != null) editingPageNums.push(p.pageNum)
  }
  if (isSingleBlockActive && activeBlockHostPageIdx >= 0) {
    const p = pages[activeBlockHostPageIdx]
    const isFixedStandalone = p?.kind === 'body' && p.standaloneImage === true && !fullNodeHostIdxSet.has(activeBlockHostPageIdx)
    if (p != null && !isFixedStandalone && !editingPageNums.includes(p.pageNum)) editingPageNums.push(p.pageNum)
  }
  editingPageNums.sort((a, b) => a - b)
  const editingPageKey = editingPageNums.join(',')
  const strippedPageIndices = new Set<number>()
  const hasAnyStripSource = (mountCoverEditor && coverDraft != null)
    || firstPageIdxByNodeId.size > 0
    || (isSingleBlockActive && activeBlockHostPageIdx >= 0 && activeEditBlock != null)
  if (hasAnyStripSource) {
    for (let i = 0; i < pages.length; i += 1) {
      const pg: SimPage = pages[i]
      if (mountCoverEditor && coverDraft != null && pg.kind === 'cover' && i !== firstCoverIdx) {
        strippedPageIndices.add(i)
        continue
      }
      if (pg.kind !== 'body') continue
      let hostCount = 0
      const stripNodeSet = new Set<string>()
      if (firstPageIdxByNodeId.size > 0) {
        for (const [nid, firstIdx] of firstPageIdxByNodeId.entries()) {
          if (i === firstIdx) hostCount += 1
          else if (i > firstIdx) stripNodeSet.add(nid)
        }
      }
      let remaining = pg.items
      let strippedAny = false
      if (stripNodeSet.size > 0 && remaining.some((it) => it.sourceNodeId != null && stripNodeSet.has(it.sourceNodeId))) {
        remaining = remaining.filter((it) => it.sourceNodeId == null || !stripNodeSet.has(it.sourceNodeId))
        strippedAny = true
      }
      if (isSingleBlockActive && activeBlockHostPageIdx >= 0 && activeEditBlock != null && i > activeBlockHostPageIdx) {
        const isCont = (it: typeof remaining[number]): boolean => (
          it.sourceNodeId === activeEditBlock.nodeId
          && it.kind !== 'emptyHint'
          && resolveBodyItemBlockIdx(it).sourceBlockIdx === activeEditBlock.blockIdx
        )
        if (remaining.some(isCont)) {
          remaining = remaining.filter((it) => !isCont(it))
          strippedAny = true
        }
      }
      if (strippedAny && remaining.length === 0 && hostCount === 0) {
        strippedPageIndices.add(i)
      }
    }
  }
  return { activeBlockHostPageIdx, copySelection, coverDraft, ctxCanConfirm, ctxNode, deleteProjectCommentItem, editingPageKey, firstCoverIdx, firstCoverPage, firstLofPage, firstLotPage, firstPageIdxByNodeId, firstTocPage, focusCommentsForNode, handleContextMenu, isSingleBlockActive, jumpFromWarning, locateCommentInCanvas, mountCoverEditor, mountedNodeIds, renderPageContent, resolveBodyItemBlockIdx, signNodeInPlace, strippedPageIndices, toggleProjectCommentStatus, unconfCount, warnCount }
}
