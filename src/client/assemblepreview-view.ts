/**
 * 合稿全文预览对话框顶栏、目录侧栏、全文查找替换与浮层弹框视图（零 Hook，从 AssemblePreviewModal 拆出）。
 */
import { createElement as h } from 'react'
import { API, apiGet, apiPost } from './http.js'
import { createEmptyMdTable, serializeMdTable } from './mdtable.js'
import { SvgEditorModal } from './svg-editor.js'
import { CommentPopover, PolishPopover } from './polish-popover.js'
import type { CommentSourceFilter, ProjectCommentView } from './comments-shared.js'
import { clampCtxMenuPos, resolvePolishTargetText, type CachedTextSelection } from './ctxmenu-pos.js'
import { PREVIEW_ZOOM_MAX, PREVIEW_ZOOM_MIN } from './touch-gestures.js'
import { insertBlockAfter, type FocusTableHint } from './blockeditor.js'
import { computeTableSliceRowIndex, resolveUnprojectedClickBlockIdx } from './blockparse.js'
import { applyTableEditToNodeMd, type NodeBlockIdxLookup } from './preview-block-lookup.js'
import { RibbonPlaceholderBar, ToolbarSelect, renderUnifiedImageFormatControls, type ToolbarSelectOption } from './unified-toolbar.js'
import { buildMediaDownloadUrl, notifyFormatChanged, suggestMediaDownloadFilename, triggerFileDownload } from './doc-render.js'
import { stripLeadingHeadingNumber } from '../headingnum.js'
import { classifyAssembleWarning, formatAssembleWarningDisplay, summarizeAssembleWarnings, type AssembleWarningKind } from '../warnmatch.js'
import type { DocFormatRecord } from '../formatlib.js'
import type { CoverPreviewLineLite } from './cover-render.js'
import { CoverInteractivePreview, replaceCoverBlockSlice, serializeCoverBlock } from './coverblock.js'
import { requestEditorAiBlockGenerate } from './ai-block-popover.js'
import { ProjectCoverModal } from './cover-manager.js'
import { FormatLibraryModal } from './format-manager.js'
import { ConfirmDialog, HScrollBar, MdTableModal, UiIcon } from './ui-shared.js'
import { FloatingHoverPill } from './split-modal-shell.js'
import { replaceAllLiteral } from './search-modal.js'
import { countLiteralOccurrences, pushBatchHistory, replaceHitInMarkdown, type FigureLayoutState, type HistoryChange, type HistoryEntry } from './preview-find-replace.js'
import { VersionNoteModal } from './version-note.js'
import { PreviewSaveGuardModal } from './preview-save-guard-modal.js'
import type { PendingDeleteSummary } from './preview-node-delete.js'
import { isModKey, shortcutKeyOf } from './editor-shortcuts.js'
import { UnifiedDocRibbon, UnifiedPaperZoomBar, a4PaperClassName } from './unified-doc-shell.js'
import { formatPageBadgeSuffix, normalizeDocOrientation, normalizeDocPaperSize, resolvePaperSizePx, type DocPageOrientation, type DocPaperSize } from '../doc-metrics.js'
import type { DocPreviewBlock, DocPreviewResult, DocPreviewSpec, DocPreviewTocItem } from '../docgen.js'
import { computeCaretOffsetFromPoint, headingPrefixFor, type BodyPage, type PreviewFindHit, type PreviewLayoutMode, type SimPage } from './assemblepreview-paginate.js'
import { AssemblePreviewCommentsPane } from './assemblepreview-comments.js'
import { type ActiveEditBlockState, type AssemblePreviewModalProps, type InlineDraft, type NodeDraft, ZOOM_STEPS } from './assemblepreview-actions.js'
import type { PreviewSelBarState, PreviewSelectionWithNodes } from './block-selection-delete.js'
import { buildMultiSelectionSummary, resolvePreviewContextMenuCapabilities } from './selection-ribbon-helpers.js'
import { MULTI_PAGE_GAP_PX, buildMultiPageTrackStyle } from './assemblepreview-layout.js'
import {
  SINGLE_PAGE_GAP_PX,
  TOC_VIRTUAL_ROW_HEIGHT_PX,
  resolveVirtualSpacerStyle,
  type FixedRowWindow,
  type MultiPageRowWindow,
  type SinglePageVirtualWindow,
} from './preview-virtual-layout.js'

export function renderAssemblePreviewModalView(ctx: { activateEmptySection: (nodeId: string, anchorEl?: HTMLElement | null, clientY?: number) => void; activateSingleBlock: (nodeId: string, blockIdx: number, caretOffset: number | null, tableCell: { r: number; c: number } | null, anchorEl?: HTMLElement | null, clientY?: number) => boolean; activeBlockHostPageIdx: any; activeDraft: InlineDraft | null; activeDraftKey: string; activeEditBlock: ActiveEditBlockState | null; activeEditorFlushRef: { current: (() => void) | null }; applyPolishResult: (resultText: string) => Promise<void>; applyStaticCtxDirective: any; bgPaginateProgress: number; bgPaginateStatusTextRef: { current: HTMLSpanElement | null }; canRedo: any; canUndo: any; canvasRef: { current: HTMLDivElement | null }; captureExitAnchor: (preferredNodeId?: string) => void; captureViewportAnchor: (reason: 'layout' | 'zoom' | 'toc' | 'fullscreen' | 'pagesetup' | 'mode', opts?: { preferredPageNum?: number; nodeId?: string; keepMs?: number; preserveExisting?: boolean }) => void; clearSelectionTracking: () => void; closeGuardOpen: boolean; cmtBusyKey: string; cmtCardRefs: { current: Map<string, HTMLElement> }; cmtDelConfirmKey: string; cmtQuery: string; cmtSourceFilter: CommentSourceFilter; cmtStatusFilter: 'open' | 'closed' | 'all'; collapseTocStep: () => void; collapsedToc: Set<string>; commentChapterLabel: (c: ProjectCommentView) => string; commentPanel: { x: number; y: number; selectedText: string; nodeId?: string; sectionTitle?: string } | null; commentsDrawerMode: boolean; commentsLoading: boolean; commentsOpen: boolean; conflictDraftKeys: string[]; convertEmptyDraftsToDelete: () => void; copySelection: (text: string) => void; coverDraft: any; ctxCanConfirm: any; ctxMenu: {
    x: number
    y: number
    nodeId: string
    selectedText: string
    blockText: string
    pageOrientation?: 'portrait' | 'landscape'
    fromToolbarMore?: boolean
    blockIdx?: number | null
    isNodeHeading?: boolean
  } | null; ctxMenuRef: { current: HTMLDivElement | null }; ctxNode: any; curPage: number; data: (DocPreviewResult & { coverPreviewLines: CoverPreviewLineLite[] }) | null; deletePreviewSelection: (resolved: PreviewSelectionWithNodes) => Promise<boolean>; deleteProjectCommentItem: (c: ProjectCommentView) => Promise<void>; dialogRef: { current: HTMLDivElement | null }; dirtyCount: any; dirtyDrafts: InlineDraft[]; dirtyTitleIds: string[]; discardAllDrafts: () => void; dismissErrorBar: () => void; docFormat: DocFormatRecord | null; draftsRef: { current: Record<string, InlineDraft> }; editCoverOpen: boolean; editingInnerElsRef: { current: Map<number, HTMLDivElement> }; editingInnerHeights: Record<number, number>; editingTitle: {
    nodeId: string
    origTitle: string
    draft: string
  } | null; effectiveLayout: PreviewLayoutMode; effectiveSpec: DocPreviewSpec | null; effectiveTocItems: DocPreviewTocItem[]; emptyDraftNodeIds: string[]; err: string; executeSaveAllDrafts: any; exitActiveBlockEdit: () => void; expandTocStep: () => void; filteredProjectComments: any; findCase: boolean; findHits: PreviewFindHit[]; findIdx: number; findInRef: { current: HTMLInputElement | null }; findOpen: boolean; findQuery: string; findQueryRef: { current: string }; findReplaceBusy: boolean; findReplaceConfirm: {
    unitIds: string[]
    nodeCount: number
    query: string
    replacement: string
  } | null; findReplaceOpen: boolean; findReplaceText: string; firstCoverIdx: any; firstCoverPage: any; firstLofPage: any; firstLotPage: any; firstPageIdxByNodeId: Map<string, number>; firstTocPage: any; fitWidth: (targetLayout?: PreviewLayoutMode) => void; fitWidthModeRef: any; flushEditingTitleSync: () => boolean; flushPendingDraftSync: () => void; focusCommentsForNode: (nodeId: string, specificKey?: string) => void; focusedCommentKey: string; forceSaveConflictDrafts: () => Promise<void>; formatBusy: boolean; formatList: Array<{ id: string; name: string }>; formatModalOpen: boolean; frozenDraftRef: { current: { nodeId: string; blockIdx: number; md: string; blockCount: number } | null }; fullscreen: boolean; getOrigFigureLayout: (nodeId: string) => FigureLayoutState; handleContextMenu: (e: { preventDefault(): void; clientX: number; clientY: number; target: unknown }) => void; handleTocScroll: () => void; hasCustomFormat: boolean; hfEdit: | null
    | { kind: 'footer'; x: number; y: number; text: string; pageNumber: boolean; align: 'left' | 'center' | 'right' }; hfSaving: boolean; hlNodeId: string; insertDirectiveForEditingTitle: (directive: '<!-- pagebreak -->' | '<!-- orientation: landscape -->' | '<!-- orientation: portrait -->', toastMsg: string) => Promise<void>; insertPageGapDirective: (nextPg: BodyPage, directive: string, toastMsg: string) => Promise<void>; isBackgroundPaginating: boolean; isFormatPainting: boolean; isFullscreen: any; isMobile: any; isOnCover: boolean; isOnLof: any; isOnLot: any; isOnToc: any; isPrewarming: boolean; isSingleBlockActive: any; jumpFromWarning: (msg: string) => void; jumpToNode: (nodeId: string) => void; jumpToPage: (pNum: number) => void; lastEffectiveSpecRef: { current: unknown }; lastSelectionRef: { current: CachedTextSelection | null }; layout: PreviewLayoutMode; loadPreview: any; loadProjectComments: any; loading: boolean; loadingInlineNodeId: string; locateCommentInCanvas: (c: ProjectCommentView) => void; maskDownRef: { current: boolean }; mediaRev: any; modifyPageBreakDirective: (nodeId: string, ordinal: number, action: 'delete' | 'landscape' | 'portrait') => Promise<void>; mountCoverEditor: any; mountedNodeIds: Set<string>; multiCols: number; multiTrackW: number; multiVirtualWindow: MultiPageRowWindow; nodeTblModalDraft: NodeDraft | null; openCommentCount: any; openCommentsByNode: any; openInlineCover: () => Promise<void>; openInlineNode: any; openPolishPanel: any; pageByNodeId: any; pageInput: string; pageRefs: { current: Map<number, HTMLElement> }; pages: any; pendingDeleteCount: number; pendingDeleteSummary: PendingDeleteSummary; pendingTitles: Record<string, string>; performRedo: () => void; performUndo: () => void; polishPanel: {
    x: number
    y: number
    nodeId: string
    selectedText: string
    isPartial?: boolean
  } | null; prepareForPreviewFind: () => void; prewarmProgress: number; prewarmStatusTextRef: { current: HTMLSpanElement | null }; projectComments: ProjectCommentView[]; projectionCacheRef: { current: Map<string, { md: string; origFirst: DocPreviewBlock | undefined; blocks: DocPreviewBlock[]; lookup?: NodeBlockIdxLookup }> }; props: AssemblePreviewModalProps; redoStackRef: { current: HistoryEntry[] }; refreshInlineCoverPreview: (md: string, renderMode: 'values' | 'placeholder') => Promise<void>; reloadConflictDrafts: () => Promise<void>; renderPageContent: (page: SimPage, spec: DocPreviewSpec, hostNodeSet?: Set<string>, activeFindHit?: PreviewFindHit | null, hostSingleBlock?: ActiveEditBlockState | null, portalTargetOverride?: HTMLDivElement | null) => unknown; replaceInRef: { current: HTMLInputElement | null }; requestClosePreview: () => void; requestSaveAllDrafts: (opts?: { closeAfter?: boolean }) => void; resolveBodyItemBlockIdx: (it: any) => { sourceBlockIdx?: number; captionSourceBlockIdx?: number }; revalidating: boolean; reviewDisplay: 'markup' | 'clean'; reviewMode: boolean; saveAllErr: string; saveDeleteGuard: { closeAfter: boolean } | null; saveNoteModal: { sub: string; closeAfter: boolean } | null; savingAll: boolean; scrollCurrentMarkIntoView: (hit?: PreviewFindHit | null) => void; selBar: PreviewSelBarState | null; selectedFigureId: string; setActiveDraftKey: (value: (string) | ((prev: string) => string)) => void; setActiveEditBlock: (value: (ActiveEditBlockState | null) | ((prev: ActiveEditBlockState | null) => ActiveEditBlockState | null)) => void; setActiveStaticNodeId: (value: (string) | ((prev: string) => string)) => void; setCloseGuardOpen: (value: (boolean) | ((prev: boolean) => boolean)) => void; setCmtDelConfirmKey: (value: (string) | ((prev: string) => string)) => void; setCmtQuery: (value: (string) | ((prev: string) => string)) => void; setCmtSourceFilter: (value: (CommentSourceFilter) | ((prev: CommentSourceFilter) => CommentSourceFilter)) => void; setCmtStatusFilter: (value: ('open' | 'closed' | 'all') | ((prev: 'open' | 'closed' | 'all') => 'open' | 'closed' | 'all')) => void; setCommentPanel: (value: ({ x: number; y: number; selectedText: string; nodeId?: string; sectionTitle?: string } | null) | ((prev: { x: number; y: number; selectedText: string; nodeId?: string; sectionTitle?: string } | null) => { x: number; y: number; selectedText: string; nodeId?: string; sectionTitle?: string } | null)) => void; setCommentsOpen: (value: (boolean) | ((prev: boolean) => boolean)) => void; setCtxMenu: (value: ({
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
  } | null)) => void; setDocFormat: (value: (DocFormatRecord | null) | ((prev: DocFormatRecord | null) => DocFormatRecord | null)) => void; setDrafts: (value: (Record<string, InlineDraft>) | ((prev: Record<string, InlineDraft>) => Record<string, InlineDraft>)) => void; setEditCoverOpen: (value: (boolean) | ((prev: boolean) => boolean)) => void; setFindCase: (value: (boolean) | ((prev: boolean) => boolean)) => void; setFindIdx: (value: (number) | ((prev: number) => number)) => void; setFindOpen: (value: (boolean) | ((prev: boolean) => boolean)) => void; setFindQuery: (value: (string) | ((prev: string) => string)) => void; setFindReplaceBusy: (value: (boolean) | ((prev: boolean) => boolean)) => void; setFindReplaceConfirm: (value: ({
    unitIds: string[]
    nodeCount: number
    query: string
    replacement: string
  } | null) | ((prev: {
    unitIds: string[]
    nodeCount: number
    query: string
    replacement: string
  } | null) => {
    unitIds: string[]
    nodeCount: number
    query: string
    replacement: string
  } | null)) => void; setFindReplaceOpen: (value: (boolean) | ((prev: boolean) => boolean)) => void; setFindReplaceText: (value: (string) | ((prev: string) => string)) => void; setFocusedCommentKey: (value: (string) | ((prev: string) => string)) => void; setFormatModalOpen: (value: (boolean) | ((prev: boolean) => boolean)) => void; setFullscreen: (value: (boolean) | ((prev: boolean) => boolean)) => void; setHfEdit: (value: (| null
    | { kind: 'footer'; x: number; y: number; text: string; pageNumber: boolean; align: 'left' | 'center' | 'right' }) | ((prev: | null
    | { kind: 'footer'; x: number; y: number; text: string; pageNumber: boolean; align: 'left' | 'center' | 'right' }) => | null
    | { kind: 'footer'; x: number; y: number; text: string; pageNumber: boolean; align: 'left' | 'center' | 'right' })) => void; setHfSaving: (value: (boolean) | ((prev: boolean) => boolean)) => void; setHistVer: (value: (number) | ((prev: number) => number)) => void; setHlNodeId: (value: (string) | ((prev: string) => string)) => void; setMediaRev: any; setPageInput: (value: (string) | ((prev: string) => string)) => void; setPolishBusy: (value: (boolean) | ((prev: boolean) => boolean)) => void; setPolishPanel: (value: ({
    x: number
    y: number
    nodeId: string
    selectedText: string
    isPartial?: boolean
  } | null) | ((prev: {
    x: number
    y: number
    nodeId: string
    selectedText: string
    isPartial?: boolean
  } | null) => {
    x: number
    y: number
    nodeId: string
    selectedText: string
    isPartial?: boolean
  } | null)) => void; setReviewDisplay: (value: ('markup' | 'clean') | ((prev: 'markup' | 'clean') => 'markup' | 'clean')) => void; setReviewMode: (value: (boolean) | ((prev: boolean) => boolean)) => void; setSaveDeleteGuard: (value: ({ closeAfter: boolean } | null) | ((prev: { closeAfter: boolean } | null) => { closeAfter: boolean } | null)) => void; setSaveNoteModal: (value: ({ sub: string; closeAfter: boolean } | null) | ((prev: { sub: string; closeAfter: boolean } | null) => { sub: string; closeAfter: boolean } | null)) => void; setSelectedFigureId: (value: (string) | ((prev: string) => string)) => void; setSvgEditTarget: (value: ({ rel: string; nodeId?: string } | null) | ((prev: { rel: string; nodeId?: string } | null) => { rel: string; nodeId?: string } | null)) => void; setTocOpen: (value: (boolean) | ((prev: boolean) => boolean)) => void; setTouchedGapPage: (value: (number | null) | ((prev: number | null) => number | null)) => void; setViewMode: (value: ('browse' | 'edit') | ((prev: ('browse' | 'edit')) => 'browse' | 'edit')) => void; setWarnFilter: (value: ('all' | AssembleWarningKind) | ((prev: 'all' | AssembleWarningKind) => 'all' | AssembleWarningKind)) => void; setWarnOpen: (value: (boolean) | ((prev: boolean) => boolean)) => void; setZoom: (value: (number) | ((prev: number) => number)) => void; signNodeInPlace: (nodeId: string) => Promise<void>; signingId: string; singleVirtualWindow: SinglePageVirtualWindow; stageFigureLayoutEdit: (nodeId: string, patch: Partial<FigureLayoutState>) => boolean; strippedPageIndices: ReadonlySet<number>; svgEditTarget: { rel: string; nodeId?: string } | null; switchLayout: (next: PreviewLayoutMode) => void; switchProjectFormat: (nextFormatId: string) => Promise<void>; syncScrollState: () => void; tocBodyRef: { current: HTMLDivElement | null }; tocCollapseState: any; tocDrawerMode: boolean; tocMeta: any; tocOpen: boolean; tocVirtualWindow: FixedRowWindow | null; toggleProjectCommentStatus: (c: ProjectCommentView) => Promise<void>; toggleSinglePageSetup: (pageIdx: number, nextPaperSize: DocPaperSize, nextOrientation: DocPageOrientation, mode?: 'set' | 'clear') => Promise<void>; toggleTocBranch: (id: string) => void; toggleWarnOpen: () => void; totalPages: any; touchedGapPage: number | null; unconfCount: any; undoPendingDeletes: () => void; undoStackRef: { current: HistoryEntry[] }; updateDraftMd: any; viewMode: 'browse' | 'edit'; visRange: { start: number; end: number }; visibleTocItems: DocPreviewTocItem[]; warnBtnRef: { current: HTMLButtonElement | null }; warnCount: any; warnFilter: 'all' | AssembleWarningKind; warnOpen: boolean; warnPos: { top: number; left: number }; zoom: number; pendingFigureLayouts: Record<string, FigureLayoutState> }): any {
  const { activateEmptySection, activateSingleBlock, activeBlockHostPageIdx, activeDraft, activeDraftKey, activeEditBlock, activeEditorFlushRef, applyPolishResult, applyStaticCtxDirective, bgPaginateProgress, bgPaginateStatusTextRef, canRedo, canUndo, canvasRef, captureExitAnchor, captureViewportAnchor, clearSelectionTracking, closeGuardOpen, cmtBusyKey, cmtCardRefs, cmtDelConfirmKey, cmtQuery, cmtSourceFilter, cmtStatusFilter, collapseTocStep, collapsedToc, commentChapterLabel, commentPanel, commentsDrawerMode, commentsLoading, commentsOpen, conflictDraftKeys, convertEmptyDraftsToDelete, copySelection, coverDraft, ctxCanConfirm, ctxMenu, ctxMenuRef, ctxNode, curPage, data, deletePreviewSelection, deleteProjectCommentItem, dialogRef, dirtyCount, dirtyDrafts, dirtyTitleIds, discardAllDrafts, dismissErrorBar, docFormat, draftsRef, editCoverOpen, editingInnerElsRef, editingInnerHeights, editingTitle, effectiveLayout, effectiveSpec, effectiveTocItems, emptyDraftNodeIds, err, executeSaveAllDrafts, exitActiveBlockEdit, expandTocStep, filteredProjectComments, findCase, findHits, findIdx, findInRef, findOpen, findQuery, findQueryRef, findReplaceBusy, findReplaceConfirm, findReplaceOpen, findReplaceText, firstCoverIdx, firstCoverPage, firstLofPage, firstLotPage, firstPageIdxByNodeId, firstTocPage, fitWidth, fitWidthModeRef, flushEditingTitleSync, flushPendingDraftSync, focusCommentsForNode, focusedCommentKey, forceSaveConflictDrafts, formatBusy, formatList, formatModalOpen, frozenDraftRef, fullscreen, getOrigFigureLayout, handleContextMenu, handleTocScroll, hasCustomFormat, hfEdit, hfSaving, hlNodeId, insertDirectiveForEditingTitle, insertPageGapDirective, isBackgroundPaginating, isFormatPainting, isFullscreen, isMobile, isOnCover, isOnLof, isOnLot, isOnToc, isPrewarming, isSingleBlockActive, jumpFromWarning, jumpToNode, jumpToPage, lastEffectiveSpecRef, lastSelectionRef, layout, loadPreview, loadProjectComments, loading, loadingInlineNodeId, locateCommentInCanvas, maskDownRef, mediaRev, modifyPageBreakDirective, mountCoverEditor, mountedNodeIds, multiCols, multiTrackW, multiVirtualWindow, nodeTblModalDraft, openCommentCount, openCommentsByNode, openInlineCover, openInlineNode, openPolishPanel, pageByNodeId, pageInput, pageRefs, pages, pendingDeleteCount, pendingDeleteSummary, pendingFigureLayouts, pendingTitles, performRedo, performUndo, polishPanel, prepareForPreviewFind, prewarmProgress, prewarmStatusTextRef, projectComments, projectionCacheRef, props, redoStackRef, refreshInlineCoverPreview, reloadConflictDrafts, renderPageContent, replaceInRef, requestClosePreview, requestSaveAllDrafts, resolveBodyItemBlockIdx, revalidating, reviewDisplay, reviewMode, saveAllErr, saveDeleteGuard, saveNoteModal, savingAll, scrollCurrentMarkIntoView, selBar, selectedFigureId, setActiveDraftKey, setActiveEditBlock, setActiveStaticNodeId, setCloseGuardOpen, setCmtDelConfirmKey, setCmtQuery, setCmtSourceFilter, setCmtStatusFilter, setCommentPanel, setCommentsOpen, setCtxMenu, setDocFormat, setDrafts, setEditCoverOpen, setFindCase, setFindIdx, setFindOpen, setFindQuery, setFindReplaceBusy, setFindReplaceConfirm, setFindReplaceOpen, setFindReplaceText, setFocusedCommentKey, setFormatModalOpen, setFullscreen, setHfEdit, setHfSaving, setHistVer, setHlNodeId, setMediaRev, setPageInput, setPolishBusy, setPolishPanel, setReviewDisplay, setReviewMode, setSaveDeleteGuard, setSaveNoteModal, setSelectedFigureId, setSvgEditTarget, setTocOpen, setTouchedGapPage, setViewMode, setWarnFilter, setWarnOpen, setZoom, signNodeInPlace, signingId, singleVirtualWindow, stageFigureLayoutEdit, strippedPageIndices, svgEditTarget, switchLayout, switchProjectFormat, syncScrollState, tocBodyRef, tocCollapseState, tocDrawerMode, tocMeta, tocOpen, tocVirtualWindow, toggleProjectCommentStatus, toggleSinglePageSetup, toggleTocBranch, toggleWarnOpen, totalPages, touchedGapPage, unconfCount, undoPendingDeletes, undoStackRef, updateDraftMd, viewMode, visibleTocItems, warnBtnRef, warnCount, warnFilter, warnOpen, warnPos, zoom } = ctx
  const bgPaginatingTip = '正在完成全书页码排版，请稍候…'
const safeFindIdx = findHits.length === 0 ? -1 : ((findIdx % findHits.length) + findHits.length) % findHits.length
  const curFindHit = safeFindIdx >= 0 ? findHits[safeFindIdx] : null

  const stepFindHit = (delta: number): void => {
    if (activeEditBlock != null || frozenDraftRef.current != null) {
      prepareForPreviewFind()
    }
    if (findHits.length === 0) return
    const next = (((safeFindIdx < 0 ? 0 : safeFindIdx) + delta) % findHits.length + findHits.length) % findHits.length
    setFindIdx(next)
    scrollCurrentMarkIntoView(findHits[next])
  }

  const ensureNodeDraftsLoaded = async (
    unitIds: string[],
  ): Promise<{ draftsMap: Record<string, NodeDraft>; failedCount: number }> => {
    const uniqueIds = Array.from(new Set(unitIds.filter((id) => id !== '')))
    const draftsMap: Record<string, NodeDraft> = {}
    const toFetch: string[] = []
    for (const nid of uniqueIds) {
      const existing = draftsRef.current[nid]
      if (existing != null && existing.kind === 'node' && !existing.loading) {
        draftsMap[nid] = existing
      } else {
        const st = data?.nodeStates[nid]
        if (st != null && st.isText) toFetch.push(nid)
      }
    }
    let failedCount = 0
    const batchSize = 8
    for (let i = 0; i < toFetch.length; i += batchSize) {
      const chunk = toFetch.slice(i, i + batchSize)
      await Promise.all(chunk.map(async (nid) => {
        const st = data?.nodeStates[nid]
        if (st == null || !st.isText) return
        try {
          const j = await apiGet<{ ok?: boolean; text?: string; error?: string }>(
            API + '/artifact?dialog=' + encodeURIComponent(props.dir) + '&unit=' + encodeURIComponent(nid) + '&full=1',
          )
          if (j.ok !== true || typeof j.text !== 'string') {
            failedCount += 1
            return
          }
          const txt = j.text
          draftsMap[nid] = {
            kind: 'node',
            key: nid,
            nodeId: nid,
            title: st.title,
            headingNum: st.headingNum,
            md: txt,
            origMd: txt,
            note: '',
            focusQuery: '',
            focusTableHint: null,
            focusSeq: 0,
            loading: false,
            err: '',
            imgBusy: false,
            tblEdit: null,
            insertTableTarget: null,
          }
        } catch {
          failedCount += 1
        }
      }))
    }
    return { draftsMap, failedCount }
  }

  const commitDraftReplaceChanges = (
    updatedDrafts: Record<string, NodeDraft>,
    changes: HistoryChange[],
    label: string,
    totalCount: number,
  ): void => {
    if (changes.length === 0) return
    pushBatchHistory(undoStackRef.current, changes, label)
    redoStackRef.current = []
    draftsRef.current = { ...draftsRef.current, ...updatedDrafts }
    setDrafts((prev) => ({ ...prev, ...updatedDrafts }))
    if (viewMode !== 'edit') setViewMode('edit')
    setHistVer((v) => v + 1)
    props.toast(
      '已在草稿中替换 ' + String(changes.length) + ' 个章节共 ' + String(totalCount) + ' 处（可 Ctrl+Z 撤回，点「保存修改」落盘）',
    )
  }

  const handleReplaceCurrentHit = async (): Promise<void> => {
    if (findQuery === '' || curFindHit == null || findReplaceBusy) return
    if (curFindHit.isNodeHeading === true || curFindHit.isSvgText === true) {
      props.toast('节点标题请直接点击标题修改，正文外内容暂不自动替换')
      return
    }
    const nid = curFindHit.nodeId
    const st = nid !== '' ? data?.nodeStates[nid] : undefined
    if (nid === '' || st == null || !st.isText) {
      props.toast('节点标题请直接点击标题修改，正文外内容暂不自动替换')
      return
    }
    activeEditorFlushRef.current?.()
    setFindReplaceBusy(true)
    try {
      const { draftsMap, failedCount } = await ensureNodeDraftsLoaded([nid])
      const draft = draftsMap[nid]
      if (draft == null) {
        props.toast(failedCount > 0 ? '读取章节内容失败，未能替换' : '未找到可替换的正文草稿')
        return
      }
      const res = replaceHitInMarkdown(draft.md, findQuery, findReplaceText, {
        occInNode: curFindHit.occInNode ?? curFindHit.occInBlock,
        caseSensitive: findCase,
        blockText: curFindHit.blockText,
        occInBlock: curFindHit.occInBlock,
        fromDraft: curFindHit.fromDraft,
      })
      if (!res.replaced || res.next === draft.md) {
        props.toast('当前高亮位于自动编号或正文外内容，暂不支持自动替换')
        return
      }
      const nextDraft: NodeDraft = { ...draft, md: res.next, err: '' }
      commitDraftReplaceChanges(
        { [nid]: nextDraft },
        [{ key: nid, beforeMd: draft.md, afterMd: res.next }],
        '替换本处',
        1,
      )
      // 替换后自动跳向下一处命中：若替换文本本身也包含查询词，则跳过刚替换的次数
      const selfHits = countLiteralOccurrences(findReplaceText, findQuery, findCase)
      if (selfHits > 0) {
        setFindIdx(safeFindIdx + selfHits)
      }
      const nextHintHit = findHits.length > 1
        ? findHits[(safeFindIdx + 1) % findHits.length]
        : (selfHits > 0 ? curFindHit : null)
      scrollCurrentMarkIntoView(nextHintHit)
    } catch (e) {
      props.toast('替换失败：' + (e instanceof Error ? e.message : String(e)))
    } finally {
      setFindReplaceBusy(false)
    }
  }

  const executePreviewReplace = async (
    unitIds: string[],
    query: string,
    replacement: string,
    label: '替换本节' | '全部替换' = '全部替换',
  ): Promise<void> => {
    if (query === '' || unitIds.length === 0 || findReplaceBusy) return
    activeEditorFlushRef.current?.()
    setFindReplaceBusy(true)
    try {
      const uniqueIds = Array.from(new Set(unitIds.filter((id) => id !== '')))
      const { draftsMap, failedCount } = await ensureNodeDraftsLoaded(uniqueIds)
      const updatedDrafts: Record<string, NodeDraft> = {}
      const changes: HistoryChange[] = []
      let totalCount = 0
      for (const nid of uniqueIds) {
        const d = draftsMap[nid]
        if (d == null) continue
        const r = replaceAllLiteral(d.md, query, replacement, findCase)
        if (r.count > 0 && r.next !== d.md) {
          updatedDrafts[nid] = { ...d, md: r.next, err: '' }
          changes.push({ key: nid, beforeMd: d.md, afterMd: r.next })
          totalCount += r.count
        }
      }
      if (totalCount > 0 && changes.length > 0) {
        commitDraftReplaceChanges(updatedDrafts, changes, label, totalCount)
      } else if (failedCount > 0) {
        props.toast('读取章节内容失败，未能完成替换')
      } else if (label === '替换本节' && curFindHit?.isNodeHeading === true) {
        props.toast('节点标题请直接点击标题修改，本节正文中未找到可替换项')
      } else {
        props.toast('未找到可替换的匹配项')
      }
    } catch (e) {
      props.toast('替换失败：' + (e instanceof Error ? e.message : String(e)))
    } finally {
      setFindReplaceBusy(false)
      setFindReplaceConfirm(null)
    }
  }

  const handleReplaceCurrentNode = (): void => {
    if (findQuery === '' || curFindHit == null || curFindHit.nodeId === '') return
    void executePreviewReplace([curFindHit.nodeId], findQuery, findReplaceText, '替换本节')
  }

  const handleRequestReplaceAll = (): void => {
    if (findQuery === '' || findReplaceBusy) return
    const idSet = new Set<string>()
    for (const hit of findHits) {
      if (hit.nodeId !== '' && hit.isNodeHeading !== true && hit.isSvgText !== true) idSet.add(hit.nodeId)
    }
    for (const d of Object.values(draftsRef.current)) {
      if (d.kind === 'node' && !d.loading && countLiteralOccurrences(d.md, findQuery, findCase) > 0) {
        idSet.add(d.nodeId)
      }
    }
    const unitIds = Array.from(idSet)
    if (unitIds.length === 0) {
      props.toast('当前全文正文中没有可替换的匹配项')
      return
    }
    setFindReplaceConfirm({ unitIds, nodeCount: unitIds.length, query: findQuery, replacement: findReplaceText })
  }

  const hasCoverRibbonHost = !reviewMode && activeDraft != null && activeDraft.kind === 'cover' && !activeDraft.loading
  const hasNodeRibbonHost = activeDraft != null && activeDraft.kind === 'node' && !activeDraft.loading && (isSingleBlockActive || mountedNodeIds.has(activeDraft.nodeId))
  const hasRibbonHost = hasNodeRibbonHost || hasCoverRibbonHost
  const titleRibbonEl = !hasRibbonHost && editingTitle != null
    ? h('div', { className: 'sw-ap-title-ribbon', role: 'toolbar', 'aria-label': '标题分页与分节操作' },
      h('span', { className: 'sw-ap-title-ribbon-lbl' }, '标题前插入'),
      h('button', {
        type: 'button',
        className: 'sw-mini',
        disabled: savingAll,
        title: '在此标题上方插入分页符（标题连同正文移至下一页）',
        onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(),
        onClick: () => { void insertDirectiveForEditingTitle('<!-- pagebreak -->', '已在标题前插入分页符') },
      }, '⤓ 插入分页符'),
      h('button', {
        type: 'button',
        className: 'sw-mini',
        disabled: savingAll,
        title: '从此标题起切换为横向页面（标题连同正文进入横向新节）',
        onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(),
        onClick: () => { void insertDirectiveForEditingTitle('<!-- orientation: landscape -->', '已将此标题切至横向新页') },
      }, '⇄ 下页切横向'),
      h('button', {
        type: 'button',
        className: 'sw-mini',
        disabled: savingAll,
        title: '从此标题起切换为纵向页面（标题连同正文进入纵向新节）',
        onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(),
        onClick: () => { void insertDirectiveForEditingTitle('<!-- orientation: portrait -->', '已将此标题切至纵向新页') },
      }, '⇅ 下页切纵向'),
    )
    : null

  const multiSelSummary = viewMode === 'edit' && !(reviewMode && reviewDisplay === 'markup') && selBar != null
    ? buildMultiSelectionSummary({
      crossNode: selBar.crossNode,
      nodeCount: selBar.nodeCount,
      totalBlocks: selBar.totalBlocks,
      hasDeleteTargets: selBar.deleteTargets.length > 0,
      plannedDeleteModules: selBar.plannedDeleteModules,
      plannedDeleteNodes: selBar.plannedDeleteNodes,
      plannedDeleteTotal: selBar.plannedDeleteTotal,
    })
    : { isMultiSelection: false, canDelete: false, label: '' }

  const multiSelRibbonEl = multiSelSummary.canDelete && selBar != null
    ? h('div', {
      className: 'sw-sel-ribbon',
      role: 'toolbar',
      'aria-label': '跨块选区删除操作',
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
          void deletePreviewSelection({
            targets: selBar.deleteTargets,
            headingHits: selBar.headingHits ?? [],
            nonTextNodeIds: selBar.nonTextNodeIds ?? [],
            crossNode: selBar.crossNode === true,
          })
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

  const hasMultiSelRibbon = multiSelRibbonEl != null

  const selectedFigureBlock = !hasRibbonHost && !hasMultiSelRibbon && viewMode === 'edit' && !(reviewMode && reviewDisplay === 'markup') && selectedFigureId !== ''
    ? ((effectiveSpec?.blocks ?? []).find(
      (b): b is Extract<DocPreviewBlock, { kind: 'image' }> => b.kind === 'image' && b.sourceNodeId === selectedFigureId && b.sourceBlockIdx == null,
    ) ?? null)
    : null
  const selectedFigurePage = selectedFigureBlock != null
    ? ((pages as SimPage[]).find(
      (p) => p.kind === 'body' && p.items.some((it) => it.kind === 'image' && it.sourceNodeId === selectedFigureId && it.sourceBlockIdx == null),
    ) ?? null)
    : null
  const figureRibbonEl = selectedFigureBlock != null
    ? (() => {
      const curLayout = pendingFigureLayouts[selectedFigureId] ?? getOrigFigureLayout(selectedFigureId)
      const figIsLand = selectedFigurePage != null && selectedFigurePage.kind === 'body' && selectedFigurePage.orientation === 'landscape'
      const figIsA3 = selectedFigurePage != null && selectedFigurePage.kind === 'body' && selectedFigurePage.paperSize === 'A3'
      const maxCm = figIsA3 ? (figIsLand ? 38 : 26) : (figIsLand ? 24 : 16)
      return h('div', {
        className: 'sw-be-bar in-ribbon',
        role: 'toolbar',
        'aria-label': '独立图节点格式工具条',
        onMouseDown: (e: { stopPropagation(): void }) => e.stopPropagation(),
      },
        ...renderUnifiedImageFormatControls({
          width: {
            value: curLayout.width,
            maxCm,
            presets: [4, 8, 14],
            onChange: (nextW) => { stageFigureLayoutEdit(selectedFigureId, { width: nextW }) },
          },
          align: {
            value: curLayout.align ?? (docFormat?.image?.align ?? 'center'),
            onChange: (nextAl) => { stageFigureLayoutEdit(selectedFigureId, { align: nextAl }) },
          },
          rotate: {
            value: (curLayout.rotate ?? 0) as 0 | 90 | 180 | 270,
            onChange: (nextRot) => { stageFigureLayoutEdit(selectedFigureId, { rotate: nextRot }) },
          },
          onEditSvg: /\.svg$/i.test(selectedFigureBlock.path)
            ? () => setSvgEditTarget({ rel: selectedFigureBlock.path, nodeId: selectedFigureId })
            : undefined,
          download: !/^https?:/i.test(selectedFigureBlock.path) && props.dir !== ''
            ? {
              label: /\.svg$/i.test(selectedFigureBlock.path) ? '下载 SVG' : '下载',
              title: /\.svg$/i.test(selectedFigureBlock.path) ? '下载 SVG 原图到本地' : '下载图片到本地',
              onClick: () => {
                const capHint = (selectedFigureBlock.caption ?? selectedFigureBlock.sourceTitle ?? '').trim()
                const fileName = suggestMediaDownloadFilename(selectedFigureBlock.path, capHint)
                triggerFileDownload(buildMediaDownloadUrl(props.dir, selectedFigureBlock.path, capHint), fileName)
              },
            }
            : undefined,
        }),
      )
    })()
    : null

  const layoutSegEl = h('div', { className: 'sw-ap-seg', role: 'group', 'aria-label': '纸页铺排模式' },
    (['single', 'multi'] as PreviewLayoutMode[]).map((m) => h('button', {
      key: m,
      type: 'button',
      className: 'sw-ap-seg-b' + (effectiveLayout === m ? ' on' : ''),
      onClick: () => switchLayout(m),
    }, m === 'single' ? '单页' : '多页')),
  )

  const zoomBarEl = h(UnifiedPaperZoomBar, {
    zoom,
    steps: ZOOM_STEPS,
    min: PREVIEW_ZOOM_MIN,
    max: PREVIEW_ZOOM_MAX,
    onFitWidth: () => fitWidth(layout),
    onChangeZoom: (next) => {
      fitWidthModeRef.current = false
      setZoom(next)
    },
    ariaLabel: '缩放控制',
    selectAriaLabel: '缩放比例',
  })

  const pageCtrlEl = h('span', { className: 'sw-ap-pgctrl' },
    h('input', {
      type: 'text',
      className: 'sw-ap-pgin',
      value: pageInput,
      'aria-label': '当前页码',
      onInput: (e: { target: { value: string } }) => setPageInput(e.target.value.replace(/[^\d]/g, '')),
      onKeyDown: (e: { key: string }) => {
        if (e.key === 'Enter') {
          const n = Number(pageInput)
          if (Number.isFinite(n) && n >= 1) jumpToPage(n)
        }
      },
      onBlur: () => setPageInput(String(curPage)),
    }),
    ' / ' + String(totalPages),
  )

  return h(UnifiedDocRibbon, {
    active: viewMode === 'edit',
    isMobile: isMobile === true,
    variant: 'preview',
    slotVisible: !hasMultiSelRibbon && hasRibbonHost,
    fallback: multiSelRibbonEl ?? figureRibbonEl ?? titleRibbonEl ?? h(RibbonPlaceholderBar, { hint: '点击下方任意段落、标题、图片或表格开始编辑' }),
    followFallback: multiSelRibbonEl ?? figureRibbonEl ?? titleRibbonEl,
    floatExtraContent: multiSelRibbonEl ?? (!hasRibbonHost ? (figureRibbonEl ?? titleRibbonEl) : null),
    floatIdleHint: '点击段落、图片或表格开始编辑',
    canUndo: canUndo === true,
    canRedo: canRedo === true,
    undoDisabled: savingAll,
    redoDisabled: savingAll,
    onUndo: performUndo,
    onRedo: performRedo,
    dirtyPill: dirtyCount > 0
      ? h('span', { className: 'sw-ap-draft-pill' + (pendingDeleteCount > 0 ? ' has-del' : '') },
        '未保存 ' + String(dirtyCount) + ' 处' + (pendingDeleteCount > 0 ? '（含删 ' + String(pendingDeleteCount) + ' 节）' : ''),
      )
      : null,
    discard: {
      disabled: savingAll || (dirtyCount === 0 && !canUndo && !canRedo),
      title: '放弃所有未保存的封面与正文改动',
      onClick: discardAllDrafts,
    },
    save: {
      label: savingAll ? '保存中…' : (dirtyCount > 0 ? '保存修改 (' + String(dirtyCount) + ')' : '保存修改'),
      disabled: savingAll || dirtyCount === 0,
      title: '保存已修改的封面与正文节点（Ctrl+S）',
      onClick: () => { requestSaveAllDrafts() },
    },
    ariaLabel: '直编格式与保存功能区',
    slotAriaLabel: '直编格式按钮区',
    floatAriaLabel: '自由悬浮格式工具栏',
    render: (ribbon) => h('div', {
    className: 'sw-ap-mask' + (isFullscreen ? ' is-fullscreen' : ''),
    role: 'dialog',
    'aria-modal': 'true',
    'aria-label': '合稿全文预览',
    onMouseDown: (e: { target: unknown; currentTarget: unknown }) => {
      maskDownRef.current = e.target === e.currentTarget
    },
    onClick: (e: { target: unknown; currentTarget: unknown }) => {
      if (maskDownRef.current && e.target === e.currentTarget && !editCoverOpen && svgEditTarget == null && props.suspended !== true) {
        requestClosePreview()
      }
      maskDownRef.current = false
    },
  },
    h('div', {
      className: 'sw-ap-dialog sw-ap-modal' + (isFullscreen ? ' is-fullscreen' : '') + (isMobile ? '' : ' is-floating-islands'),
      ref: dialogRef,
    },
      // 顶部工具栏（中性灰槽白卡分段 + 幽灵次级按钮 + 唯一主蓝「确认合稿」）
      h('div', { className: 'sw-ap-top' },
        h('div', { className: 'sw-ap-top-l' },
          h('button', {
            type: 'button',
            className: 'sw-ap-ghost sw-ap-iconbtn sw-ap-toc-toggle' + (tocOpen ? ' on' : ''),
            title: tocOpen ? '收起左侧目录' : '展开左侧目录',
            'aria-label': tocOpen ? '收起左侧目录' : '展开左侧目录',
            onClick: () => setTocOpen((v) => !v),
          },
            h('svg', { width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': 'true' },
              tocOpen ? h('rect', { x: 1.5, y: 2.5, width: 4, height: 11, rx: 1.2, fill: 'currentColor', fillOpacity: 0.22 }) : null,
              h('rect', { x: 1.5, y: 2.5, width: 13, height: 11, rx: 2, stroke: 'currentColor', strokeWidth: 1.3 }),
              h('line', { x1: 5.5, y1: 2.5, x2: 5.5, y2: 13.5, stroke: 'currentColor', strokeWidth: 1.3 }),
            ),
          ),
          h('span', { className: 'sw-ap-title' }, '合稿全文预览'),
          isBackgroundPaginating && data != null
            ? h('span', {
              className: 'sw-ap-sync-hint',
              role: 'status',
              'aria-live': 'polite',
            },
              h('span', { className: 'sw-ap-sync-dot', 'aria-hidden': 'true' }),
              h('span', { ref: bgPaginateStatusTextRef },
                bgPaginateProgress > 0
                  ? '全书排版中（' + String(Math.min(99, Math.max(1, Math.round(bgPaginateProgress)))) + '%）…'
                  : '全书排版中…',
              ),
            )
            : (revalidating && data != null
              ? h('span', {
                className: 'sw-ap-sync-hint',
                role: 'status',
                'aria-live': 'polite',
              },
                h('span', { className: 'sw-ap-sync-dot', 'aria-hidden': 'true' }),
                '同步中…',
              )
              : null),
          warnCount > 0 || unconfCount > 0
            ? (() => {
              const badgeParts: string[] = []
              if (warnCount > 0) badgeParts.push(String(warnCount) + ' 提醒')
              if (unconfCount > 0) badgeParts.push(String(unconfCount) + ' 节未确认')
              const unconfItems = (data?.tocItems ?? []).filter((t) => {
                if (t.isSubHeading || t.isFigure) return false
                const st = data?.nodeStates[t.parentNodeId ?? t.id]
                if (st == null || st.kind === 'module') return false
                return !t.confirmed || (t.reconfirm !== '' && t.reconfirm !== 'none')
              })
              return h('div', { className: 'sw-ap-warnwrap' },
                h('button', {
                  ref: warnBtnRef,
                  type: 'button',
                  className: 'sw-ap-amber-badge',
                  title: '点击查看合稿提醒与未确认章节明细',
                  onClick: toggleWarnOpen,
                }, badgeParts.join(' · ')),
                warnOpen
                  ? h('div', {
                    className: 'sw-ap-warndrop',
                    style: { top: String(warnPos.top) + 'px', left: String(warnPos.left) + 'px' },
                  },
                    warnCount > 0
                      ? (() => {
                        const warnSummary = summarizeAssembleWarnings(data!.warnings)
                        const hasCaptionWarn = warnSummary.missingTable > 0 || warnSummary.missingFigure > 0
                        const nonZeroKinds = [warnSummary.missingTable, warnSummary.missingFigure, warnSummary.other].filter((n) => n > 0).length
                        const showWarnFilters = hasCaptionWarn && nonZeroKinds >= 2
                        const activeFlt: 'all' | AssembleWarningKind = !showWarnFilters
                          ? 'all'
                          : (warnFilter === 'missing-table-caption' && warnSummary.missingTable === 0)
                            || (warnFilter === 'missing-figure-caption' && warnSummary.missingFigure === 0)
                            || (warnFilter === 'other' && warnSummary.other === 0)
                            ? 'all'
                            : warnFilter
                        const visibleWarns = activeFlt === 'all'
                          ? data!.warnings
                          : data!.warnings.filter((w) => classifyAssembleWarning(w) === activeFlt)
                        const filterTabs: Array<{ key: 'all' | AssembleWarningKind; label: string; count: number }> = [
                          { key: 'all', label: '全部', count: warnSummary.total },
                          ...(warnSummary.missingTable > 0 ? [{ key: 'missing-table-caption' as const, label: '缺表注', count: warnSummary.missingTable }] : []),
                          ...(warnSummary.missingFigure > 0 ? [{ key: 'missing-figure-caption' as const, label: '缺图注', count: warnSummary.missingFigure }] : []),
                          ...(warnSummary.other > 0 ? [{ key: 'other' as const, label: '其他', count: warnSummary.other }] : []),
                        ]
                        return [
                          h('div', { key: 'wh', className: 'sw-ap-warndrop-h' }, '合稿提醒（' + String(warnCount) + '，点击定位）'),
                          showWarnFilters
                            ? h('div', { key: 'wf', className: 'sw-ap-warn-filters', role: 'group', 'aria-label': '合稿提醒分类筛选' },
                              ...filterTabs.map((tab) => h('button', {
                                key: tab.key,
                                type: 'button',
                                className: 'sw-ap-warn-flt' + (activeFlt === tab.key ? ' on' : ''),
                                onClick: () => setWarnFilter(tab.key),
                              }, tab.label + ' ' + String(tab.count))),
                            )
                            : null,
                          ...visibleWarns.map((w, wi) => h('div', {
                            key: 'w-' + activeFlt + '-' + String(wi),
                            className: 'sw-ap-warnitem',
                            title: w,
                            onClick: () => jumpFromWarning(w),
                          }, String(wi + 1) + '. ' + formatAssembleWarningDisplay(w))),
                        ]
                      })()
                      : null,
                    unconfCount > 0
                      ? [
                        h('div', { key: 'uh', className: 'sw-ap-warndrop-h', style: warnCount > 0 ? { marginTop: '6px' } : undefined },
                          '待确认章节（' + String(unconfCount) + '，点击跳转核对）'),
                        ...(unconfItems.length > 0
                          ? unconfItems.slice(0, 30).map((it) => {
                            const p = headingPrefixFor(docFormat, it.level, it.headingNum)
                            const label = p !== '' ? p + stripLeadingHeadingNumber(it.title) : it.title
                            return h('div', {
                              key: 'u-' + it.id,
                              className: 'sw-ap-warnitem',
                              onClick: () => { setWarnOpen(false); jumpToNode(it.id) },
                            }, label)
                          })
                          : [h('div', { key: 'u-more', className: 'sw-ap-warnitem', onClick: () => setWarnOpen(false) },
                            '尚有 ' + String(unconfCount) + ' 节未确认，可右键正文确认或点「确认合稿」统一确认')]),
                      ]
                      : null,
                  )
                  : null,
              )
            })()
            : null,
        ),
        // 中窄屏（<=1320px）整块折为对称第 2 行工具子栏；手机端（<=768px）由 HScrollBar 承接单行横滑与渐隐引导
        h(HScrollBar, { className: 'sw-ap-top-tools', innerClassName: 'sw-ap-top-tools-in', size: 'none', fadeBg: '#f8fafc' },
          h('div', { className: 'sw-ap-top-c' },
          h('div', { className: 'sw-ap-seg', role: 'group', 'aria-label': '浏览、编辑与审阅模式切换' },
            h('button', {
              type: 'button',
              className: 'sw-ap-seg-b' + (!reviewMode && viewMode === 'browse' ? ' on' : ''),
              title: '浏览模式（双击任意正文块/表格/封面仍可就地直编）',
              onClick: () => {
                flushEditingTitleSync()
                captureExitAnchor(activeDraftKey)
                frozenDraftRef.current = null
                setActiveEditBlock(null)
                setReviewMode(false)
                setViewMode('browse')
                setActiveDraftKey('')
                setActiveStaticNodeId('')
                setSelectedFigureId('')
              },
            }, '浏览'),
            h('button', {
              type: 'button',
              className: 'sw-ap-seg-b' + (!reviewMode && viewMode === 'edit' ? ' on' : ''),
              disabled: isBackgroundPaginating,
              title: isBackgroundPaginating ? bgPaginatingTip : '直接编辑模式：点击仿真 A4 纸页内任意正文块/表格/封面/页眉页脚就地 WYSIWYG 编辑',
              onClick: () => {
                if (isBackgroundPaginating) return
                flushEditingTitleSync()
                captureViewportAnchor('mode')
                setReviewMode(false)
                setViewMode('edit')
              },
            }, '编辑'),
            h('button', {
              type: 'button',
              className: 'sw-ap-seg-b' + (reviewMode ? ' on' : ''),
              'aria-label': '审阅修订',
              disabled: isBackgroundPaginating,
              title: isBackgroundPaginating ? bgPaginatingTip : '审阅修订模式：实时留痕展示人工修改与 AI 润色差异，确认合稿时自动预勾选 Word 修订留痕版',
              onClick: () => {
                if (isBackgroundPaginating) return
                flushEditingTitleSync()
                captureViewportAnchor('mode')
                setReviewMode(true)
                setViewMode('edit')
              },
            }, '审阅'),
          ),
          !reviewMode && viewMode === 'edit' && activeDraft != null && activeDraft.kind === 'cover'
            ? [
              h('span', { key: 'cov-rm-sep', className: 'sw-ap-top-sep', 'aria-hidden': 'true' }),
              h('div', { key: 'cov-rm-seg', className: 'sw-ap-seg', role: 'group', 'aria-label': '封面渲染态' },
                h('button', {
                  type: 'button',
                  className: 'sw-ap-seg-b' + (activeDraft.renderMode === 'values' ? ' on' : ''),
                  title: '实值态：使用项目表单字段实时渲染封面内容',
                  onClick: () => {
                    const cur = draftsRef.current.__cover__
                    if (cur?.kind === 'cover') draftsRef.current = { ...draftsRef.current, __cover__: { ...cur, renderMode: 'values' } }
                    setDrafts((prev) => {
                      const c = prev.__cover__
                      return c?.kind === 'cover' ? { ...prev, __cover__: { ...c, renderMode: 'values' } } : prev
                    })
                    void refreshInlineCoverPreview(activeDraft.md, 'values')
                  },
                }, '实值态'),
                h('button', {
                  type: 'button',
                  className: 'sw-ap-seg-b' + (activeDraft.renderMode === 'placeholder' ? ' on' : ''),
                  title: '占位态：直接展示 {{...}} 变量占位符，便于直观编辑模板字段',
                  onClick: () => {
                    const cur = draftsRef.current.__cover__
                    if (cur?.kind === 'cover') draftsRef.current = { ...draftsRef.current, __cover__: { ...cur, renderMode: 'placeholder' } }
                    setDrafts((prev) => {
                      const c = prev.__cover__
                      return c?.kind === 'cover' ? { ...prev, __cover__: { ...c, renderMode: 'placeholder' } } : prev
                    })
                    void refreshInlineCoverPreview(activeDraft.md, 'placeholder')
                  },
                }, '占位态'),
              ),
            ]
            : null,
          isMobile ? zoomBarEl : null,
          isMobile ? pageCtrlEl : null,
          ),
          h('div', { className: 'sw-ap-top-r-tools' },
            h('button', {
              type: 'button',
              className: 'sw-ap-btn' + (findOpen && !findReplaceOpen ? ' on' : ''),
              disabled: isBackgroundPaginating,
              title: isBackgroundPaginating ? bgPaginatingTip : '全文查找（Ctrl+F）',
              'aria-label': '全文查找',
              onClick: () => {
                if (isBackgroundPaginating) return
                if (findOpen && !findReplaceOpen) {
                  setFindOpen(false)
                  return
                }
                prepareForPreviewFind()
                setFindOpen(true)
                setFindReplaceOpen(false)
                if (typeof requestAnimationFrame === 'function') {
                  requestAnimationFrame(() => { findInRef.current?.focus(); findInRef.current?.select() })
                }
              },
            }, h(UiIcon, { name: 'search' }), '查找'),
            h('button', {
              type: 'button',
              className: 'sw-ap-btn' + (findOpen && findReplaceOpen ? ' on' : ''),
              disabled: isBackgroundPaginating,
              title: isBackgroundPaginating ? bgPaginatingTip : '全文替换（Ctrl+H）',
              'aria-label': '全文替换',
              onClick: () => {
                if (isBackgroundPaginating) return
                if (findOpen && findReplaceOpen) {
                  setFindOpen(false)
                  setFindReplaceOpen(false)
                  return
                }
                prepareForPreviewFind()
                setFindOpen(true)
                setFindReplaceOpen(true)
                if (typeof requestAnimationFrame === 'function') {
                  requestAnimationFrame(() => {
                    if (findQueryRef.current === '') {
                      findInRef.current?.focus()
                      findInRef.current?.select()
                    } else {
                      replaceInRef.current?.focus()
                      replaceInRef.current?.select()
                    }
                  })
                }
              },
            }, h(UiIcon, { name: 'replace' }), '替换'),
            h('button', {
              type: 'button',
              className: 'sw-ap-btn' + (commentsOpen ? ' on' : ''),
              title: commentsOpen ? '收起全局批注侧栏' : '展开全局批注侧栏（查看、筛选与定位全项目批注）',
              'aria-label': '全局批注',
              onClick: () => {
                const next = !commentsOpen
                setCommentsOpen(next)
                if (next) void loadProjectComments(true)
              },
            },
              h(UiIcon, { name: 'comment' }),
              '批注',
              openCommentCount > 0 ? h('span', { className: 'sw-ap-cmt-cnt' }, String(openCommentCount)) : null,
            ),
            formatList.length > 0
              ? (() => {
                const fmtOpts: ToolbarSelectOption[] = [
                  ...(docFormat != null && !formatList.some((f) => f.id === docFormat.id)
                    ? [{ value: docFormat.id, label: docFormat.name }]
                    : []),
                  ...formatList.map((f) => ({ value: f.id, label: f.name })),
                ]
                return h('div', {
                  className: 'sw-ap-fmtbox',
                  title: isBackgroundPaginating ? bgPaginatingTip : '切换当前项目的正文排版与合稿格式',
                },
                  h('span', { className: 'sw-ap-fmtlbl' }, '排版格式'),
                  h(ToolbarSelect, {
                    btnClassName: 'sw-ap-fmtsel',
                    value: docFormat?.id ?? '',
                    options: fmtOpts,
                    disabled: formatBusy || isBackgroundPaginating,
                    ariaLabel: '排版格式',
                    title: isBackgroundPaginating ? bgPaginatingTip : '切换当前项目的正文排版与合稿格式',
                    menuMinWidth: 188,
                    searchable: formatList.length > 8,
                    searchPlaceholder: '搜索排版格式…',
                    onChange: (nextId) => { void switchProjectFormat(nextId) },
                  }),
                  h('button', {
                    type: 'button',
                    className: 'sw-ap-fmtcust' + (hasCustomFormat ? ' has-custom' : ''),
                    title: isBackgroundPaginating ? bgPaginatingTip : '调整本项目专属排版格式，仅影响本项目，不改动全局格式库',
                    disabled: formatBusy || isBackgroundPaginating,
                    onClick: () => setFormatModalOpen(true),
                  }, '定制', hasCustomFormat ? h('span', { className: 'sw-ap-fmtdot', 'aria-hidden': 'true' }) : null),
                )
              })()
              : null,
            h('button', {
              type: 'button',
              className: 'sw-ap-btn',
              title: '查看或打开历史已生成的 Word / PDF / Excel 成品',
              onClick: () => (props.onOpenFiles ?? props.onProceedAssemble)(),
            },
              h('svg', {
                width: 14,
                height: 14,
                viewBox: '0 0 16 16',
                fill: 'none',
                stroke: 'currentColor',
                strokeWidth: 1.5,
                strokeLinecap: 'round',
                strokeLinejoin: 'round',
                'aria-hidden': 'true',
              },
                h('path', { d: 'M2.5 4.5A1.5 1.5 0 0 1 4 3h2.4l1.2 1.5H12A1.5 1.5 0 0 1 13.5 6v5.5A1.5 1.5 0 0 1 12 13H4a1.5 1.5 0 0 1-1.5-1.5v-7z' }),
              ),
              '历史成稿',
            ),
          ),
        ),
        // 始终固定在第一行最右侧：确认合稿 + 全屏 + × 关闭按钮（<=1320px 绝不掉到第二行）
        h('div', { className: 'sw-ap-top-r' },
          h('button', {
            type: 'button',
            className: 'sw-ap-pri',
            title: unconfCount > 0
              ? '尚有 ' + String(unconfCount) + ' 节未确认，点击仍可打开合稿中心，导出 Word / PDF 或选表导出 Excel'
              : '打开合稿中心，导出 Word / PDF 或选表导出 Excel',
            onClick: () => props.onProceedAssemble({ trackChanges: reviewMode }),
          }, '确认合稿'),
          isMobile
            ? null
            : h('button', {
              type: 'button',
              className: 'sw-ap-ghost sw-ap-iconbtn' + (fullscreen ? ' on' : ''),
              title: fullscreen ? '退出全屏 (Esc)' : '全屏预览',
              'aria-label': fullscreen ? '退出全屏' : '全屏预览',
              onClick: () => setFullscreen((v) => !v),
            },
              fullscreen
                ? h('svg', { width: 15, height: 15, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true' },
                  h('path', { d: 'M6 2.5v3.5H2.5M10 2.5v3.5h3.5M6 13.5V10H2.5M10 13.5V10h3.5' }),
                )
                : h('svg', { width: 15, height: 15, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true' },
                  h('path', { d: 'M2.5 6V2.5H6M13.5 6V2.5H10M2.5 10v3.5H6M13.5 10v3.5H10' }),
                ),
            ),
          h('button', {
            type: 'button',
            className: 'sw-ap-ghost sw-ap-iconbtn',
            title: '关闭（Esc）',
            'aria-label': '关闭合稿全文预览',
            onClick: requestClosePreview,
          }, '×'),
        ),
      ),
      // 审阅修订模式状态条
      reviewMode
        ? h('div', { className: 'sw-ap-rev-bar', role: 'region', 'aria-label': '审阅修订控制栏' },
          h('strong', null, '审阅中'),
          h('span', null, '已追踪 ' + String(dirtyCount) + ' 处修改（人工改字与 AI 润色均实时留痕；点击「确认合稿」将自动勾选 Word 修订留痕版）'),
          h('span', { className: 'sw-grow' }),
          h('div', { className: 'sw-ap-seg', role: 'group', 'aria-label': '审阅展示方式' },
            h('button', {
              type: 'button',
              className: 'sw-ap-seg-b' + (reviewDisplay === 'markup' ? ' on' : ''),
              onClick: () => { flushEditingTitleSync(); captureViewportAnchor('mode'); setReviewDisplay('markup') },
            }, '显示修订'),
            h('button', {
              type: 'button',
              className: 'sw-ap-seg-b' + (reviewDisplay === 'clean' ? ' on' : ''),
              onClick: () => { flushEditingTitleSync(); captureViewportAnchor('mode'); setReviewDisplay('clean') },
            }, '预览净稿'),
          ),
        )
        : null,
      // 编辑态常驻固定高度单行统一可滑动功能区（支持 顶部固定 / 底部停靠 / 跟随编辑块 / 自由拖动悬浮）
      viewMode === 'edit'
        ? ribbon.topRibbonEl
        : (dirtyCount > 0
          ? h('div', { className: 'sw-ap-draftbar', role: 'region', 'aria-label': '未保存改动操作栏' },
            h('span', { className: 'sw-ap-draft-pill' + (pendingDeleteCount > 0 ? ' has-del' : '') },
              '未保存 ' + String(dirtyCount) + ' 处' + (pendingDeleteCount > 0 ? '（含删 ' + String(pendingDeleteCount) + ' 节）' : ''),
            ),
            h('span', { className: 'sw-grow' }),
            h('button', {
              type: 'button',
              className: 'sw-mini',
              disabled: savingAll || dirtyCount === 0,
              title: '放弃所有未保存的封面与正文改动',
              onClick: discardAllDrafts,
            }, '放弃修改'),
            h('button', {
              type: 'button',
              className: 'sw-btn pri',
              disabled: savingAll || dirtyCount === 0,
              title: '保存已修改的封面与正文节点（Ctrl+S）',
              onClick: () => { requestSaveAllDrafts() },
            }, savingAll ? '保存中…' : (dirtyCount > 0 ? '保存修改 (' + String(dirtyCount) + ')' : '保存修改')),
          )
          : null),
    // 独立、可换行、可关闭的错误提示条（绝不挤占 40px 功能区右侧操作按钮）
    (() => {
      const saveErrText = saveAllErr.trim()
      const activeDraftErr = activeDraft != null ? activeDraft.err.trim() : ''
      const errBarText = saveErrText !== '' && activeDraftErr !== '' && saveErrText !== activeDraftErr
        ? saveErrText + '；' + activeDraftErr
        : (saveErrText !== '' ? saveErrText : activeDraftErr)
      if (errBarText === '') return null
      return h('div', { className: 'sw-ap-errbar', role: 'alert' },
        h('div', { className: 'sw-ap-errbar-msg' }, errBarText),
        h('div', { className: 'sw-ap-errbar-acts' },
          saveErrText !== '' && conflictDraftKeys.length > 0
            ? h('button', {
              type: 'button',
              className: 'sw-mini',
              disabled: savingAll,
              title: '仅重新加载冲突章节的最新内容并同步基线，保留其余未冲突章节的修改',
              onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(),
              onClick: () => { void reloadConflictDrafts() },
            }, '加载最新内容')
            : null,
          saveErrText !== '' && conflictDraftKeys.length > 0
            ? h('button', {
              type: 'button',
              className: 'sw-ap-errbar-del',
              disabled: savingAll,
              title: '以当前编辑内容强制覆盖保存冲突章节',
              onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(),
              onClick: () => { void forceSaveConflictDrafts() },
            }, savingAll ? '保存中…' : '确认覆盖保存')
            : null,
          saveErrText !== '' && emptyDraftNodeIds.length > 0
            ? h('button', {
              type: 'button',
              className: 'sw-ap-errbar-del',
              disabled: savingAll,
              title: '将正文为空的 ' + String(emptyDraftNodeIds.length) + ' 个章节加入待删除并打开删除确认弹窗',
              onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(),
              onClick: convertEmptyDraftsToDelete,
            }, '转为删除空节' + (emptyDraftNodeIds.length > 1 ? ' (' + String(emptyDraftNodeIds.length) + ')' : ''))
            : null,
          h('button', {
            type: 'button',
            className: 'sw-ap-errbar-close',
            title: '关闭错误提示',
            'aria-label': '关闭错误提示',
            onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(),
            onClick: dismissErrorBar,
          }, '×'),
        ),
      )
    })(),
    // 主体：左侧目录（<900px 自动收起并以浮层抽屉覆盖）+ 右侧仿真 A4 画布
    h('div', { className: 'sw-ap-main' + (tocDrawerMode ? ' is-toc-drawer' : '') + (commentsDrawerMode ? ' is-cmt-drawer' : '') },
      tocOpen && tocDrawerMode
        ? h('div', {
          className: 'sw-ap-toc-mask',
          'aria-hidden': 'true',
          onClick: () => setTocOpen(false),
        })
        : null,
      tocOpen
        ? h('aside', { className: 'sw-ap-toc' + (tocDrawerMode ? ' is-drawer' : '') },
          h('div', { className: 'sw-ap-toc-h' },
            h('span', { className: 'sw-ap-toc-ht' }, '文档目录'),
            data != null && tocMeta.hasChildrenSet.size > 0
              ? h('div', { className: 'sw-ap-toc-hacts' },
                h('button', {
                  type: 'button',
                  className: 'sw-ap-toc-hbtn',
                  disabled: !tocCollapseState.hasAnyCollapsed,
                  title: !tocCollapseState.hasAnyCollapsed
                    ? '已展开全部层级'
                    : (tocCollapseState.hasCollapsedL1 && tocCollapseState.hasL2WithChildren ? '展开到二级目录' : '展开全部层级'),
                  onClick: expandTocStep,
                }, '展开'),
                h('button', {
                  type: 'button',
                  className: 'sw-ap-toc-hbtn',
                  disabled: !tocCollapseState.hasExpandedL1Plus,
                  title: !tocCollapseState.hasExpandedL1Plus
                    ? '已收起到一级章'
                    : (tocCollapseState.hasExpandedL2Plus
                      ? '收起到二级目录'
                      : (tocCollapseState.hasL2WithChildren ? '继续收起到一级章' : '收起到一级章')),
                  onClick: collapseTocStep,
                }, '收起'),
              )
              : null,
          ),
          h('div', {
            className: 'sw-ap-toc-b',
            ref: tocBodyRef,
            onScroll: handleTocScroll,
          },
            firstCoverPage != null
              ? h('div', {
                key: 'toc-__cover__',
                className: 'sw-ap-toci sw-ap-toci-sys' + (isOnCover ? ' on' : ''),
                style: { paddingLeft: '6px' },
                title: '跳转到封面（第 ' + String(firstCoverPage) + ' 页）',
                onClick: () => { setHlNodeId(''); jumpToPage(firstCoverPage); if (tocDrawerMode) setTocOpen(false) },
              },
                h('span', { className: 'sw-ap-toc-caret-sp', 'aria-hidden': 'true' }),
                h('span', { className: 'sw-ap-dot sys' }),
                h('span', { className: 'sw-ap-tocilbl' }, '封面'),
              )
              : null,
            firstTocPage != null
              ? h('div', {
                key: 'toc-__toc__',
                className: 'sw-ap-toci sw-ap-toci-sys' + (isOnToc ? ' on' : ''),
                style: { paddingLeft: '6px' },
                title: '跳转到目录页（第 ' + String(firstTocPage) + ' 页）',
                onClick: () => { setHlNodeId(''); jumpToPage(firstTocPage); if (tocDrawerMode) setTocOpen(false) },
              },
                h('span', { className: 'sw-ap-toc-caret-sp', 'aria-hidden': 'true' }),
                h('span', { className: 'sw-ap-dot sys' }),
                h('span', { className: 'sw-ap-tocilbl' }, '目录'),
              )
              : null,
            firstLofPage != null
              ? h('div', {
                key: 'toc-__lof__',
                className: 'sw-ap-toci sw-ap-toci-sys' + (isOnLof ? ' on' : ''),
                style: { paddingLeft: '6px' },
                title: '跳转到' + (docFormat?.toc?.listOfFiguresTitle?.trim() || '图目录') + '（第 ' + String(firstLofPage) + ' 页）',
                onClick: () => { setHlNodeId(''); jumpToPage(firstLofPage); if (tocDrawerMode) setTocOpen(false) },
              },
                h('span', { className: 'sw-ap-toc-caret-sp', 'aria-hidden': 'true' }),
                h('span', { className: 'sw-ap-dot sys' }),
                h('span', { className: 'sw-ap-tocilbl' }, docFormat?.toc?.listOfFiguresTitle?.trim() || '图目录'),
              )
              : null,
            firstLotPage != null
              ? h('div', {
                key: 'toc-__lot__',
                className: 'sw-ap-toci sw-ap-toci-sys' + (isOnLot ? ' on' : ''),
                style: { paddingLeft: '6px' },
                title: '跳转到' + (docFormat?.toc?.listOfTablesTitle?.trim() || '表目录') + '（第 ' + String(firstLotPage) + ' 页）',
                onClick: () => { setHlNodeId(''); jumpToPage(firstLotPage); if (tocDrawerMode) setTocOpen(false) },
              },
                h('span', { className: 'sw-ap-toc-caret-sp', 'aria-hidden': 'true' }),
                h('span', { className: 'sw-ap-dot sys' }),
                h('span', { className: 'sw-ap-tocilbl' }, docFormat?.toc?.listOfTablesTitle?.trim() || '表目录'),
              )
              : null,
            (firstCoverPage != null || firstTocPage != null || firstLofPage != null || firstLotPage != null) && data != null && effectiveTocItems.length > 0
              ? h('div', { className: 'sw-ap-toc-sep' })
              : null,
            data == null && loading
              ? (Array.isArray(props.initialOutline) && props.initialOutline.length > 0
                ? h('div', { className: 'sw-ap-toc-preview', 'aria-busy': 'true', 'aria-label': '目录加载中' },
                  props.initialOutline.map((it) => {
                    const isUnconf = !it.isFigure
                      && (it.confirmed === false || (it.reconfirm != null && it.reconfirm !== '' && it.reconfirm !== 'none'))
                    const dotCls = it.hasOutput === false ? 'empty' : isUnconf ? 'unconf' : 'ok'
                    const p = headingPrefixFor(docFormat, it.level, it.headingNum)
                    const displayTitle = p !== '' ? p + stripLeadingHeadingNumber(it.title) : it.title
                    return h('div', {
                      key: 'init-toc-' + it.id,
                      className: 'sw-ap-toci is-skel-outline',
                      style: { paddingLeft: String(6 + (Math.min(7, Math.max(1, it.level)) - 1) * 12) + 'px' },
                      title: displayTitle,
                    },
                      h('span', { className: 'sw-ap-toc-caret-sp', 'aria-hidden': 'true' }),
                      h('span', { className: 'sw-ap-dot ' + dotCls }),
                      h('span', { className: 'sw-ap-tocilbl' }, displayTitle),
                    )
                  }),
                )
                : h('div', { className: 'sw-ap-toc-skel', 'aria-busy': 'true', 'aria-label': '目录加载中' },
                  [
                    { lv: 1, w: 66 }, { lv: 2, w: 78 }, { lv: 2, w: 58 }, { lv: 3, w: 72 }, { lv: 2, w: 64 },
                    { lv: 1, w: 70 }, { lv: 2, w: 76 }, { lv: 3, w: 54 }, { lv: 2, w: 68 }, { lv: 1, w: 60 },
                  ].map((row, idx) => h('div', {
                    key: 'toc-skel-' + String(idx),
                    className: 'sw-ap-toc-skel-row',
                    style: { paddingLeft: String(10 + (row.lv - 1) * 14) + 'px' },
                  },
                    h('span', { className: 'sw-ap-toc-skel-dot', 'aria-hidden': 'true' }),
                    h('span', {
                      className: 'sw-ap-skel-bar sw-ap-toc-skel-bar' + (row.lv === 1 ? ' is-l1' : ''),
                      style: { width: String(row.w) + '%' },
                    }),
                  )),
                ))
              : data == null || effectiveTocItems.length === 0
              ? h('div', { className: 'sw-dim', style: { padding: '12px' } }, '暂无目录项')
              : (() => {
                const isVirtualToc = tocVirtualWindow != null
                const renderTocItem = (it: DocPreviewTocItem): unknown => {
                  const hasChildren = tocMeta.hasChildrenSet.has(it.id)
                  const isCollapsed = hasChildren && collapsedToc.has(it.id)
                  const stateOwner = data.nodeStates[it.parentNodeId ?? it.id]
                  const isUnconf = !it.isFigure && stateOwner?.kind !== 'module'
                    && (!it.confirmed || (it.reconfirm !== '' && it.reconfirm !== 'none'))
                  const isEmpty = !it.hasOutput
                  const dotCls = isEmpty ? 'empty' : isUnconf ? 'unconf' : 'ok'
                  const dotTitle = isEmpty ? '暂无正文' : isUnconf ? '未确认' : '已就绪'
                  const p = headingPrefixFor(docFormat, it.level, it.headingNum)
                  const displayTitle = p !== '' ? p + stripLeadingHeadingNumber(it.title) : it.title
                  return h('div', {
                    key: 'toc-' + it.id,
                    className: 'sw-ap-toci' + (hlNodeId === it.id ? ' on' : '') + (isVirtualToc ? ' is-virtual' : ''),
                    style: {
                      paddingLeft: String(6 + (Math.min(7, it.level) - 1) * 12) + 'px',
                      ...(isVirtualToc ? { height: String(TOC_VIRTUAL_ROW_HEIGHT_PX) + 'px', boxSizing: 'border-box' as const } : {}),
                    },
                    title: displayTitle + '（' + dotTitle + '）',
                    onClick: () => { jumpToNode(it.id); if (tocDrawerMode) setTocOpen(false) },
                  },
                    hasChildren
                      ? h('button', {
                        type: 'button',
                        className: 'sw-ap-toc-caret',
                        title: isCollapsed ? '展开子级' : '折叠子级',
                        'aria-label': isCollapsed ? '展开子级' : '折叠子级',
                        onClick: (e: { stopPropagation(): void }) => {
                          e.stopPropagation()
                          toggleTocBranch(it.id)
                        },
                      }, isCollapsed ? '▸' : '▾')
                      : h('span', { className: 'sw-ap-toc-caret-sp', 'aria-hidden': 'true' }),
                    h('span', { className: 'sw-ap-dot ' + dotCls }),
                    h('span', { className: 'sw-ap-tocilbl' }, displayTitle),
                    !it.isSubHeading && (openCommentsByNode.get(it.id)?.length ?? 0) > 0
                      ? h('button', {
                        type: 'button',
                        className: 'sw-ap-toc-cmt',
                        title: '查看本节 ' + String(openCommentsByNode.get(it.id)?.length ?? 0) + ' 条未处理批注',
                        onClick: (e: { stopPropagation(): void }) => {
                          e.stopPropagation()
                          if (tocDrawerMode) setTocOpen(false)
                          focusCommentsForNode(it.id)
                        },
                      }, String(openCommentsByNode.get(it.id)?.length ?? 0))
                      : null,
                  )
                }
                if (!isVirtualToc) {
                  return visibleTocItems.map(renderTocItem)
                }
                const out: unknown[] = []
                if (tocVirtualWindow.topSpacerPx > 0) {
                  out.push(h('div', {
                    key: 'toc-spacer-top',
                    className: 'sw-ap-toc-spacer',
                    'aria-hidden': 'true',
                    style: { height: String(tocVirtualWindow.topSpacerPx) + 'px' },
                  }))
                }
                for (let ti = tocVirtualWindow.start; ti <= tocVirtualWindow.end; ti += 1) {
                  const it = visibleTocItems[ti]
                  if (it != null) out.push(renderTocItem(it))
                }
                if (tocVirtualWindow.bottomSpacerPx > 0) {
                  out.push(h('div', {
                    key: 'toc-spacer-bottom',
                    className: 'sw-ap-toc-spacer',
                    'aria-hidden': 'true',
                    style: { height: String(tocVirtualWindow.bottomSpacerPx) + 'px' },
                  }))
                }
                return out
              })(),
          ),
        )
        : null,
      h('div', { className: 'sw-ap-canvas-wrap' },
        loadingInlineNodeId !== ''
          ? h('div', { className: 'sw-ap-inline-loading-pill', role: 'status', 'aria-live': 'polite' }, '正在打开章节编辑…')
          : null,
        findOpen
          ? h('div', { className: 'sw-ap-findbar', role: 'search', 'aria-label': findReplaceOpen ? '全文预览替换' : '全文预览查找' },
            h('div', { className: 'sw-ap-findrow' },
              h('input', {
                ref: findInRef,
                type: 'text',
                className: 'sw-ap-findin',
                value: findQuery,
                placeholder: '查找全文…',
                'aria-label': '查找内容',
                onInput: (e: { target: { value: string } }) => {
                  const val = e.target.value
                  if (val !== '' && (activeEditBlock != null || frozenDraftRef.current != null)) {
                    prepareForPreviewFind()
                  }
                  setFindQuery(val)
                  setFindIdx(0)
                },
                onKeyDown: (e: KeyboardEvent) => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    stepFindHit(e.shiftKey ? -1 : 1)
                  }
                },
              }),
              h('span', { className: 'sw-ap-findcnt' + (findQuery !== '' && findHits.length === 0 ? ' none' : '') }, findHits.length > 0 ? String(safeFindIdx + 1) + ' / ' + String(findHits.length) : '0 / 0'),
              h('button', {
                type: 'button',
                className: 'sw-mini' + (findCase ? ' on' : ''),
                title: '区分大小写',
                'aria-label': '区分大小写',
                'aria-pressed': findCase,
                onClick: () => { setFindCase((v) => !v); setFindIdx(0) },
              }, 'Aa'),
              h('button', {
                type: 'button',
                className: 'sw-mini',
                disabled: findHits.length === 0,
                title: '上一处（Shift+Enter）',
                'aria-label': '上一处',
                onClick: () => stepFindHit(-1),
              }, '上一处'),
              h('button', {
                type: 'button',
                className: 'sw-mini',
                disabled: findHits.length === 0,
                title: '下一处（Enter）',
                'aria-label': '下一处',
                onClick: () => stepFindHit(1),
              }, '下一处'),
              h('button', {
                type: 'button',
                className: 'sw-x',
                title: '关闭查找（Esc）',
                'aria-label': '关闭查找',
                onClick: () => { setFindOpen(false); setFindReplaceOpen(false) },
              }, '×'),
            ),
            findReplaceOpen
              ? h('div', { className: 'sw-ap-findrow' },
                h('input', {
                  ref: replaceInRef,
                  type: 'text',
                  className: 'sw-ap-findin',
                  value: findReplaceText,
                  placeholder: '替换为…',
                  'aria-label': '替换为',
                  onInput: (e: { target: { value: string } }) => setFindReplaceText(e.target.value),
                  onKeyDown: (e: KeyboardEvent) => {
                    if (e.key === 'Enter') {
                      e.preventDefault()
                      void handleReplaceCurrentHit()
                    }
                  },
                }),
                h('button', {
                  type: 'button',
                  className: 'sw-mini',
                  disabled: findReplaceBusy || findQuery === '' || curFindHit == null,
                  title: '仅替换当前高亮的这一处匹配（Enter）',
                  onClick: () => { void handleReplaceCurrentHit() },
                }, '替换本处'),
                h('button', {
                  type: 'button',
                  className: 'sw-mini',
                  disabled: findReplaceBusy || findQuery === '' || curFindHit == null || curFindHit.nodeId === '',
                  title: '替换当前命中所在章节的全部匹配（写入草稿池）',
                  onClick: handleReplaceCurrentNode,
                }, '替换本节'),
                h('button', {
                  type: 'button',
                  className: 'sw-mini pri',
                  disabled: findReplaceBusy || findQuery === '' || findHits.length === 0,
                  title: '在所有命中章节中批量替换全部匹配（写入草稿池，可 Ctrl+Z 撤回）',
                  onClick: handleRequestReplaceAll,
                }, findReplaceBusy ? '替换中…' : '全部替换'),
              )
              : null,
          )
          : null,
        h('div', {
          className: 'sw-ap-canvas'
            + (viewMode === 'edit' ? ' edit-mode' : '')
            + (loadingInlineNodeId !== '' ? ' inline-loading' : '')
            + (isFormatPainting ? ' is-format-painting' : ''),
          ref: canvasRef,
          onScroll: syncScrollState,
          onContextMenu: handleContextMenu,
        },
        ((loading && data == null) || isPrewarming) && err === ''
          ? h('div', { className: 'sw-ap-skel-stage', 'aria-busy': 'true', 'aria-label': '正在排版生成全文预览' },
            h('div', { className: 'sw-ap-skel-sheet' },
              h('div', { className: 'sw-ap-skel-status', role: 'status', 'aria-live': 'polite' },
                h('span', { className: 'sw-ap-sync-dot', 'aria-hidden': 'true' }),
                h('span', { ref: prewarmStatusTextRef },
                  isPrewarming && prewarmProgress > 0
                    ? '正在排版生成全文预览（' + String(Math.min(99, Math.max(1, Math.round(prewarmProgress)))) + '%）…'
                    : '正在排版生成全文预览…',
                ),
              ),
              h('div', { className: 'sw-ap-skel-hdr', 'aria-hidden': 'true' },
                h('span', { className: 'sw-ap-skel-bar sw-ap-skel-hdr-bar' }),
              ),
              h('div', { className: 'sw-ap-skel-h1-wrap', 'aria-hidden': 'true' },
                h('span', { className: 'sw-ap-skel-bar sw-ap-skel-h1' }),
              ),
              h('div', { className: 'sw-ap-skel-para', 'aria-hidden': 'true' },
                h('span', { className: 'sw-ap-skel-bar sw-ap-skel-h2' }),
                h('span', { className: 'sw-ap-skel-bar sw-ap-skel-line is-indent' }),
                h('span', { className: 'sw-ap-skel-bar sw-ap-skel-line' }),
                h('span', { className: 'sw-ap-skel-bar sw-ap-skel-line' }),
                h('span', { className: 'sw-ap-skel-bar sw-ap-skel-line is-short' }),
              ),
              h('div', { className: 'sw-ap-skel-tbl-wrap', 'aria-hidden': 'true' },
                h('span', { className: 'sw-ap-skel-bar sw-ap-skel-cap' }),
                h('div', { className: 'sw-ap-skel-tbl' },
                  h('div', { className: 'sw-ap-skel-tbl-row is-head' },
                    h('span', { className: 'sw-ap-skel-bar sw-ap-skel-cell' }),
                    h('span', { className: 'sw-ap-skel-bar sw-ap-skel-cell' }),
                    h('span', { className: 'sw-ap-skel-bar sw-ap-skel-cell' }),
                    h('span', { className: 'sw-ap-skel-bar sw-ap-skel-cell' }),
                  ),
                  ...[0, 1, 2].map((rIdx) => h('div', { key: 'skel-tr-' + String(rIdx), className: 'sw-ap-skel-tbl-row' },
                    h('span', { className: 'sw-ap-skel-bar sw-ap-skel-cell' }),
                    h('span', { className: 'sw-ap-skel-bar sw-ap-skel-cell' }),
                    h('span', { className: 'sw-ap-skel-bar sw-ap-skel-cell' }),
                    h('span', { className: 'sw-ap-skel-bar sw-ap-skel-cell' }),
                  )),
                ),
              ),
              h('div', { className: 'sw-ap-skel-para', 'aria-hidden': 'true' },
                h('span', { className: 'sw-ap-skel-bar sw-ap-skel-h2 is-narrow' }),
                h('span', { className: 'sw-ap-skel-bar sw-ap-skel-line is-indent' }),
                h('span', { className: 'sw-ap-skel-bar sw-ap-skel-line' }),
                h('span', { className: 'sw-ap-skel-bar sw-ap-skel-line is-mid' }),
              ),
              h('div', { className: 'sw-ap-skel-ftr', 'aria-hidden': 'true' },
                h('span', { className: 'sw-ap-skel-bar sw-ap-skel-ftr-bar' }),
              ),
            ),
          )
          : err !== ''
            ? h('div', { className: 'sw-ap-state err' }, '加载全文预览失败：' + err)
            : pages.length === 0
              ? h('div', { className: 'sw-ap-state' }, '当前项目暂无可预览的入稿章节')
              : h('div', {
                className: 'sw-ap-pages mode-' + effectiveLayout,
                'data-sw-mq-ignore': '1',
                style: effectiveLayout === 'multi'
                  ? buildMultiPageTrackStyle({ cols: multiCols, trackW: multiTrackW })
                  : undefined,
              },
                (() => {
                  const effPageCfg = data?.spec.isTemplateShell !== true && docFormat?.page != null ? docFormat.page : data?.spec.page
                  const basePaperSize = normalizeDocPaperSize(effPageCfg?.size ?? data?.spec.page?.size)
                  const baseOrientation = normalizeDocOrientation(effPageCfg?.orientation ?? data?.spec.page?.orientation)

                  const renderPageAt = (idx: number): unknown => {
                    const pg: SimPage | undefined = pages[idx]
                    if (pg == null || strippedPageIndices.has(idx)) return null
                    const effPaperSize = normalizeDocPaperSize(pg.paperSize ?? basePaperSize)
                    const effOrientation = normalizeDocOrientation(pg.orientation ?? baseOrientation)
                    const isLand = effOrientation === 'landscape'
                    const { widthPx: pgW, heightPx: pgH } = resolvePaperSizePx(effPaperSize, effOrientation)
                    const sW = Math.round(pgW * zoom)
                    const sH = Math.round(pgH * zoom)

                    // 封面原地直编：严格保持当前缩放宽度 sW，绝不放大跳变
                    if (mountCoverEditor && coverDraft != null && pg.kind === 'cover') {
                      if (idx !== firstCoverIdx) return null
                      return h('div', {
                        key: 'pg-inline-cover-' + String(pg.pageNum),
                        className: 'sw-ap-inline-cover-slot',
                        'data-page-num': String(pg.pageNum),
                        style: { width: String(sW) + 'px' },
                        ref: (el: HTMLElement | null) => {
                          if (el != null) pageRefs.current.set(pg.pageNum, el)
                          else pageRefs.current.delete(pg.pageNum)
                        },
                        onClick: (e: { stopPropagation(): void }) => { e.stopPropagation(); setViewMode('edit'); setActiveDraftKey('__cover__') },
                        onDoubleClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
                        onContextMenu: (e: { stopPropagation(): void }) => e.stopPropagation(),
                        onKeyDown: (e: { ctrlKey: boolean; metaKey: boolean; altKey?: boolean; shiftKey?: boolean; key: string; code?: string; preventDefault(): void; stopPropagation?: () => void }) => {
                          if (isModKey(e) && !e.shiftKey && shortcutKeyOf(e) === 's') {
                            e.preventDefault()
                            e.stopPropagation?.()
                            activeEditorFlushRef.current?.()
                            flushPendingDraftSync()
                            requestSaveAllDrafts()
                          }
                        },
                      },
                        h('div', { className: 'sw-ap-inline-cover-inner', style: { width: String(sW) + 'px' } },
                          coverDraft.loading
                            ? h('div', { className: 'sw-ap-state', style: { margin: '24px auto' } }, '正在加载封面源文档…')
                            : h(CoverInteractivePreview, {
                              md: coverDraft.md,
                              onChange: (nextMd) => {
                                setActiveDraftKey('__cover__')
                                updateDraftMd('__cover__', nextMd)
                              },
                              previewLines: coverDraft.lines,
                              format: null,
                              formCatalog: coverDraft.formCatalog,
                              renderMode: coverDraft.renderMode,
                              fitMode: 'width',
                              dir: props.dir,
                              uploadId: 'cover',
                              enableAiBlock: true,
                              chapters: data != null
                                ? Object.entries(data.nodeStates).map(([id, st]) => ({
                                  id,
                                  title: st.title,
                                  headingNum: st.headingNum || undefined,
                                  groupTitle: '项目章节',
                                  hasContent: st.hasOutput,
                                }))
                                : [],
                              aiSlotValues: coverDraft.aiSlotValues,
                              aiGeneratingKeys: coverDraft.aiGeneratingKeys,
                              onUpdateAiSlotValue: (key, val) => {
                                setDrafts((prev) => {
                                  const c = prev.__cover__
                                  if (c == null || c.kind !== 'cover') return prev
                                  return { ...prev, __cover__: { ...c, aiSlotValues: { ...(c.aiSlotValues ?? {}), [key]: val } } }
                                })
                              },
                              onRegenerateAiSlot: (slot) => {
                                const k = slot.key.trim() || 'AI段落'
                                setDrafts((prev) => {
                                  const c = prev.__cover__
                                  if (c == null || c.kind !== 'cover') return prev
                                  const cur = c.aiGeneratingKeys ?? []
                                  return { ...prev, __cover__: { ...c, aiGeneratingKeys: cur.includes(k) ? cur : [...cur, k] } }
                                })
                                void requestEditorAiBlockGenerate({
                                  dialog: props.dir,
                                  blockName: k,
                                  prompt: slot.prompt.trim() || ('围绕「' + k + '」撰写项目封面内容'),
                                  deps: slot.deps,
                                  docContext: coverDraft.md,
                                }).then((r) => {
                                  setDrafts((prev) => {
                                    const c = prev.__cover__
                                    if (c == null || c.kind !== 'cover') return prev
                                    const nextBusy = (c.aiGeneratingKeys ?? []).filter((x) => x !== k)
                                    const nextVals = r.ok && r.text != null
                                      ? { ...(c.aiSlotValues ?? {}), [k]: r.text }
                                      : c.aiSlotValues
                                    return { ...prev, __cover__: { ...c, aiGeneratingKeys: nextBusy, aiSlotValues: nextVals } }
                                  })
                                  if (r.ok && r.text != null) props.toast('✨ 已生成封面 AI段落「' + k + '」')
                                  else props.toast('AI 生成失败：' + (r.error ?? '未知错误'))
                                })
                              },
                              onToast: props.toast,
                              toolbarPortalTarget: !reviewMode && viewMode === 'edit' && activeDraft?.kind === 'cover' ? ribbon.portalTarget : null,
                              onEditTable: (block) => {
                                setActiveDraftKey('__cover__')
                                setDrafts((prev) => {
                                  const c = prev.__cover__
                                  return c?.kind === 'cover'
                                    ? { ...prev, __cover__: { ...c, tblEdit: { block, borderless: block.borderless, tableStyle: block.tableStyle } } }
                                    : prev
                                })
                              },
                            }),
                        ),
                      )
                    }

                    // 多节点原地直编：审阅修订/兜底整节挂入 hostNodeSet；常态单块直编仅替换命中的 1 个块，绝不整章合页拉长
                    let effectivePg: SimPage = pg
                    const hostNodeSet = new Set<string>()
                    const stripNodeSet = new Set<string>()
                    if (pg.kind === 'body' && mountedNodeIds.size > 0) {
                      for (const [nid, firstIdx] of firstPageIdxByNodeId.entries()) {
                        if (idx === firstIdx) hostNodeSet.add(nid)
                        else if (idx > firstIdx) stripNodeSet.add(nid)
                      }
                      if (stripNodeSet.size > 0) {
                        const hasStrip = pg.items.some((it) => it.sourceNodeId != null && stripNodeSet.has(it.sourceNodeId))
                        if (hasStrip) {
                          const remaining = pg.items.filter((it) => it.sourceNodeId == null || !stripNodeSet.has(it.sourceNodeId))
                          if (remaining.length === 0 && hostNodeSet.size === 0) return null
                          effectivePg = { ...pg, items: remaining }
                        }
                      }
                    }
                    let hostSingleBlock: ActiveEditBlockState | null = null
                    if (isSingleBlockActive && pg.kind === 'body' && activeBlockHostPageIdx >= 0 && activeEditBlock != null) {
                      if (idx === activeBlockHostPageIdx) {
                        hostSingleBlock = activeEditBlock
                      } else if (idx > activeBlockHostPageIdx && effectivePg.kind === 'body') {
                        const contItems = effectivePg.items
                        const isContOfActive = (it: typeof contItems[number]): boolean => (
                          it.sourceNodeId === activeEditBlock.nodeId
                          && it.kind !== 'emptyHint'
                          && resolveBodyItemBlockIdx(it).sourceBlockIdx === activeEditBlock.blockIdx
                        )
                        const hasCont = contItems.some(isContOfActive)
                        if (hasCont) {
                          const remaining = contItems.filter((it) => !isContOfActive(it))
                          if (remaining.length === 0 && hostNodeSet.size === 0) return null
                          effectivePg = { ...effectivePg, items: remaining }
                        }
                      }
                    }

                    const isFullNodeHost = hostNodeSet.size > 0
                    const isInlineNodeHost = isFullNodeHost || hostSingleBlock != null
                    const isFixedStandaloneEdit = pg.kind === 'body' && pg.standaloneImage === true && hostSingleBlock != null && !isFullNodeHost
                    const measuredInnerH = editingInnerHeights[pg.pageNum]
                    const editSlotH = isInlineNodeHost && !isFixedStandaloneEdit ? Math.max(sH, Math.ceil((measuredInnerH ?? pgH) * zoom)) : sH
                    const openFromPageMouseEvent = (e: MouseEvent): void => {
                      if (pg.kind === 'cover') {
                        setSelectedFigureId('')
                        void openInlineCover()
                        return
                      }
                      const rawTarget = e.target as HTMLElement | null
                      const target = rawTarget?.closest<HTMLElement>('[data-node-id]')
                      const nid = target?.getAttribute('data-node-id') ?? ''
                      if (nid !== '' && nid !== '__cover__' && target != null) {
                        const nodeSt = data?.nodeStates[nid]
                        if (nodeSt?.kind === 'figure' && !(reviewMode && reviewDisplay === 'markup')) {
                          const liveSel = typeof window !== 'undefined' ? (window.getSelection?.()?.toString() ?? '').trim() : ''
                          if (liveSel !== '') return
                          flushEditingTitleSync()
                          activeEditorFlushRef.current?.()
                          frozenDraftRef.current = null
                          setActiveEditBlock(null)
                          setActiveDraftKey('')
                          setActiveStaticNodeId('')
                          setSelectedFigureId(nid)
                          return
                        }
                        if (nodeSt == null || !nodeSt.isText) {
                          setSelectedFigureId('')
                          setActiveStaticNodeId(nid)
                          return
                        }
                        const liveSel = typeof window !== 'undefined' ? (window.getSelection?.()?.toString() ?? '').trim() : ''
                        if (liveSel !== '') return
                        setActiveStaticNodeId('')
                        setSelectedFigureId('')
                        const blockElHost = rawTarget?.closest<HTMLElement>('[data-block-idx]')
                        const rawBlockIdx = blockElHost != null && (target === blockElHost || target.contains(blockElHost))
                          ? blockElHost.getAttribute('data-block-idx')
                          : target.getAttribute('data-block-idx')
                        const parsedBlockIdx = rawBlockIdx != null && /^\d+$/.test(rawBlockIdx) ? Number(rawBlockIdx) : null
                        const clickedCell = rawTarget?.closest<HTMLElement>('td, th')
                        if (clickedCell != null) {
                          const cellText = (clickedCell.textContent ?? '').trim()
                          const tr = clickedCell.closest('tr')
                          const rowCells = tr != null ? Array.from(tr.querySelectorAll<HTMLElement>('td, th')) : []
                          const rowTexts = rowCells.map((c) => (c.textContent ?? '').trim())
                          const colIdx = Math.max(0, rowCells.indexOf(clickedCell))
                          const tbl = clickedCell.closest('table')
                          const allTrs = tbl != null ? Array.from(tbl.querySelectorAll('tr')) : []
                          const localRowIdx = tr != null ? Math.max(0, allTrs.indexOf(tr)) : 0
                          const firstTr = allTrs[0] ?? null
                          const headerTexts = firstTr != null
                            ? Array.from(firstTr.querySelectorAll<HTMLElement>('th, td')).map((c) => (c.textContent ?? '').trim())
                            : []
                          const tableHint: FocusTableHint = { cellText, rowTexts, colIdx, headerTexts }
                          const q = (cellText || rowTexts.find(Boolean) || '').slice(0, 40)
                          const effTblBlockIdx = parsedBlockIdx ?? resolveUnprojectedClickBlockIdx(
                            draftsRef.current[nid]?.kind === 'node' ? draftsRef.current[nid].md : data?.nodeSources?.[nid],
                            { isTable: true, cellText, headerTexts },
                          )
                          if (effTblBlockIdx != null && !(reviewMode && reviewDisplay === 'markup')) {
                            const sliceRowOffset = Number(target.getAttribute('data-tbl-row-offset') ?? '0') || 0
                            const origRowIdx = computeTableSliceRowIndex(localRowIdx, sliceRowOffset)
                            if (activateSingleBlock(nid, effTblBlockIdx, null, { r: origRowIdx, c: colIdx }, clickedCell, e.clientY)) return
                          }
                          void openInlineNode(nid, q, clickedCell, e.clientY, tableHint)
                        } else {
                          const blockEl = rawTarget?.closest<HTMLElement>('p, h1, h2, h3, h4, h5, h6, li, .sw-ap-p, .sw-ap-h, .sw-ap-cap, .sw-ap-emptysec, .sw-cov-ai-placeholder')
                          const anchor = blockEl != null && (target === blockEl || target.contains(blockEl)) ? blockEl : target
                          if (anchor.classList.contains('sw-ap-emptysec') && !(reviewMode && reviewDisplay === 'markup')) {
                            activateEmptySection(nid, anchor, e.clientY)
                            return
                          }
                          if (anchor.classList.contains('sw-cov-ai-placeholder') && parsedBlockIdx != null && !(reviewMode && reviewDisplay === 'markup')) {
                            if (activateSingleBlock(nid, parsedBlockIdx, null, null, anchor, e.clientY)) return
                          }
                          const q = (anchor.textContent ?? '').trim().slice(0, 32)
                          const measureEl = anchor.classList.contains('sw-ap-h')
                            ? (anchor.querySelector<HTMLElement>(':scope > span:not(.sw-ap-h-num)') ?? anchor)
                            : anchor
                          const effTextBlockIdx = parsedBlockIdx ?? resolveUnprojectedClickBlockIdx(
                            draftsRef.current[nid]?.kind === 'node' ? draftsRef.current[nid].md : data?.nodeSources?.[nid],
                            {
                              clickedText: (measureEl.textContent ?? '').trim(),
                              isHeading: anchor.classList.contains('sw-ap-h'),
                              isCaption: anchor.classList.contains('sw-ap-cap'),
                            },
                          )
                          if (effTextBlockIdx != null && !(reviewMode && reviewDisplay === 'markup')) {
                            const localOff = computeCaretOffsetFromPoint(measureEl, e.clientX, e.clientY)
                            const paraOff = Number(anchor.getAttribute('data-para-offset') ?? '0') || 0
                            const caretOffset = localOff != null ? localOff + paraOff : null
                            if (activateSingleBlock(nid, effTextBlockIdx, caretOffset, null, anchor, e.clientY)) return
                          }
                          void openInlineNode(nid, q, anchor, e.clientY, null)
                        }
                      } else {
                        if (activeEditBlock != null) exitActiveBlockEdit()
                        if (selectedFigureId !== '') setSelectedFigureId('')
                      }
                    }
                    const prevPg = idx > 0 ? pages[idx - 1] : null
                    const showBodyGap = effectiveLayout === 'single' && pg.kind === 'body' && prevPg != null && prevPg.kind === 'body'
                    const isExplicitBreak = showBodyGap && (pg.breakKind === 'orientation' || pg.breakKind === 'pagebreak')
                    const pageGapEl = showBodyGap
                      ? (isExplicitBreak
                        ? h('div', {
                          key: 'pg-gap-' + String(pg.pageNum),
                          className: 'sw-ap-pagegap is-explicit' + (pg.breakKind === 'orientation' ? ' is-section' : ''),
                          style: { width: String(sW) + 'px' },
                          onClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
                        },
                          h('div', { className: 'sw-ap-pagegap-pill' },
                            h('span', { className: 'sw-ap-pagegap-lbl' },
                              pg.breakKind === 'orientation'
                                ? (effOrientation === 'landscape'
                                  ? '分节 · 下页横向 (' + effPaperSize + ' 横)'
                                  : '分节 · 下页纵向 (' + effPaperSize + ' 纵)')
                                : '分页符',
                            ),
                            pg.breakNodeId != null && pg.breakDirectiveOrdinal != null
                              ? h('button', {
                                type: 'button',
                                className: 'sw-ap-pagegap-btn',
                                onClick: () => {
                                  const nextOri: 'landscape' | 'portrait' = pg.orientation === 'landscape' ? 'portrait' : 'landscape'
                                  void modifyPageBreakDirective(pg.breakNodeId!, pg.breakDirectiveOrdinal!, nextOri)
                                },
                              }, pg.breakKind === 'orientation'
                                ? (pg.orientation === 'landscape' ? '切为纵向' : '切为横向')
                                : (pg.orientation === 'landscape' ? '下页切纵向' : '下页切横向'))
                              : null,
                            pg.breakNodeId != null && pg.breakDirectiveOrdinal != null
                              ? h('button', {
                                type: 'button',
                                className: 'sw-ap-pagegap-btn danger',
                                onClick: () => {
                                  void modifyPageBreakDirective(pg.breakNodeId!, pg.breakDirectiveOrdinal!, 'delete')
                                },
                              }, pg.breakKind === 'orientation' ? '删除分节' : '删除')
                              : null,
                          ),
                        )
                        : (viewMode === 'edit'
                          ? h('div', {
                            key: 'pg-gap-' + String(pg.pageNum),
                            className: 'sw-ap-pagegap is-auto' + (touchedGapPage === pg.pageNum ? ' is-open' : ''),
                            style: { width: String(sW) + 'px' },
                            onClick: (e: { stopPropagation(): void }) => {
                              e.stopPropagation()
                              setTouchedGapPage((cur) => (cur === pg.pageNum ? null : pg.pageNum))
                            },
                          },
                            h('div', { className: 'sw-ap-pagegap-pill' },
                              h('button', {
                                type: 'button',
                                className: 'sw-ap-pagegap-btn',
                                onClick: (e: { stopPropagation(): void }) => {
                                  e.stopPropagation()
                                  const nextOri = pg.orientation === 'landscape' ? 'portrait' : 'landscape'
                                  void insertPageGapDirective(
                                    pg,
                                    '<!-- orientation: ' + nextOri + ' -->',
                                    nextOri === 'landscape'
                                      ? '已将下页切换为横向 (' + effPaperSize + ' 横)'
                                      : '已将下页切换为纵向 (' + effPaperSize + ' 纵)',
                                  )
                                },
                              }, pg.orientation === 'landscape' ? '⇄ 下页切纵向' : '⇄ 下页切横向'),
                              h('button', {
                                type: 'button',
                                className: 'sw-ap-pagegap-btn',
                                onClick: (e: { stopPropagation(): void }) => {
                                  e.stopPropagation()
                                  void insertPageGapDirective(pg, '<!-- pagebreak -->', '已在此页缝插入分页符')
                                },
                              }, '＋ 分页符'),
                            ),
                          )
                          : null))
                      : null

                    const pageEl = h('div', {
                      className: a4PaperClassName(
                        'sw-ap-page'
                          + (pg.kind === 'cover' ? ' cover-page' : '')
                          + (pg.kind === 'body' && pg.softFlowTop === true ? ' soft-flow-top' : '')
                          + (isInlineNodeHost ? ' editing' : '')
                          + (isFixedStandaloneEdit ? ' is-standalone-fixed' : ''),
                        { paperSize: effPaperSize, landscape: isLand },
                      ),
                      'data-page-num': String(pg.pageNum),
                      'data-edit-page': isInlineNodeHost && !isFixedStandaloneEdit ? String(pg.pageNum) : undefined,
                      ref: isInlineNodeHost && !isFixedStandaloneEdit
                        ? (el: HTMLDivElement | null) => {
                          const map = editingInnerElsRef.current
                          const prevEl = map.get(pg.pageNum)
                          if (el == null) {
                            if (prevEl != null) map.delete(pg.pageNum)
                          } else if (prevEl !== el) {
                            map.set(pg.pageNum, el)
                          }
                        }
                        : undefined,
                      style: isInlineNodeHost && !isFixedStandaloneEdit
                        ? {
                          width: String(pgW) + 'px',
                          minHeight: String(pgH) + 'px',
                          height: 'auto',
                          transform: 'scale(' + String(zoom) + ')',
                        }
                        : {
                          width: String(pgW) + 'px',
                          height: String(pgH) + 'px',
                          transform: 'scale(' + String(zoom) + ')',
                          ...(viewMode === 'edit' && !isInlineNodeHost ? { cursor: 'default' } : {}),
                        },
                      onClick: viewMode === 'edit' ? openFromPageMouseEvent : undefined,
                      onDoubleClick: viewMode === 'edit' ? openFromPageMouseEvent : undefined,
                    },
                      data != null
                        ? renderPageContent(effectivePg, data.spec, hostNodeSet, curFindHit, hostSingleBlock, ribbon.portalTarget)
                        : null,
                    )

                    const pageBadgesEl = (() => {
                      if (pg.kind !== 'body') return null
                      const isSpecialPage = effPaperSize !== basePaperSize || effOrientation !== baseOrientation
                      const isReviewReadonly = reviewMode && reviewDisplay === 'markup'
                      const isStandaloneRule = pg.standaloneImage === true || pg.standaloneTable === true
                      const canEditPageSetup = !isReviewReadonly && !isStandaloneRule
                      const isMultiTiny = effectiveLayout === 'multi' && sW < 200
                      const isMultiNarrow = effectiveLayout === 'multi' && sW < 340
                      if (isMultiTiny && !isSpecialPage) return null
                      const showActions = canEditPageSetup && !isMultiTiny
                      const badgeCls = isMultiTiny
                        ? 'sw-covbadges sw-ap-badges is-compact'
                        : (effectiveLayout === 'single' && viewMode === 'edit'
                          ? 'sw-covbadges sw-ap-badges'
                          : ('sw-covbadges sw-ap-badges'
                            + (isMultiNarrow ? ' is-compact' : '')
                            + (isSpecialPage ? ' is-hover-acts' : ' is-hover-all')))
                      const pageBadgeText = '第 ' + String(pg.pageNum) + ' 页' + formatPageBadgeSuffix(effPaperSize, effOrientation, basePaperSize, baseOrientation)
                      return h('div', {
                        className: badgeCls,
                        onMouseDown: (e: { stopPropagation(): void }) => e.stopPropagation(),
                        onClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
                      },
                        showActions
                          ? h('button', {
                            type: 'button',
                            className: 'sw-covbadge act sw-ap-pageact',
                            title: effPaperSize === 'A3' ? '仅将本页切换为 A4 纸张（不影响下一页）' : '仅将本页切换为 A3 纸张（不影响下一页）',
                            onClick: () => { void toggleSinglePageSetup(idx, effPaperSize === 'A3' ? 'A4' : 'A3', effOrientation) },
                          }, effPaperSize === 'A3' ? '切A4' : '切A3')
                          : null,
                        showActions
                          ? h('button', {
                            type: 'button',
                            className: 'sw-covbadge act sw-ap-pageact',
                            title: isLand ? '仅将本页切换为纵向（不影响下一页）' : '仅将本页切换为横向（不影响下一页）',
                            onClick: () => { void toggleSinglePageSetup(idx, effPaperSize, isLand ? 'portrait' : 'landscape') },
                          }, isLand ? '切纵向' : '切横向')
                          : null,
                        showActions && pg.breakKind === 'pagebreak' && pg.breakNodeId != null && pg.breakDirectiveOrdinal != null
                          ? h('button', {
                            type: 'button',
                            className: 'sw-covbadge act danger sw-ap-pageact',
                            title: '删除此分页符',
                            onClick: () => { void modifyPageBreakDirective(pg.breakNodeId!, pg.breakDirectiveOrdinal!, 'delete') },
                          }, '删分页')
                          : null,
                        h('span', { className: 'sw-covbadge sw-ap-pagenum' }, pageBadgeText),
                      )
                    })()

                    const slotEl = h('div', {
                      key: 'pg-' + String(pg.pageNum),
                      className: 'sw-ap-page-slot'
                        + (isInlineNodeHost ? ' editing' : '')
                        + (isFullNodeHost ? ' is-fullrow-editing' : ''),
                      'data-page-num': String(pg.pageNum),
                      style: { width: String(sW) + 'px', height: String(editSlotH) + 'px' },
                      ref: (el: HTMLElement | null) => {
                        if (el != null) pageRefs.current.set(pg.pageNum, el)
                        else pageRefs.current.delete(pg.pageNum)
                      },
                    },
                      isFullNodeHost
                        ? h('div', {
                          className: 'sw-ap-page-slot-anchor',
                          style: { width: String(sW) + 'px', height: String(editSlotH) + 'px' },
                        }, pageEl, pageBadgesEl)
                        : pageEl,
                      isFullNodeHost ? null : pageBadgesEl,
                    )
                    return pageGapEl != null ? [pageGapEl, slotEl] : slotEl
                  }

                  const renderedNodes: unknown[] = []
                  if (effectiveLayout === 'multi') {
                    for (const seg of multiVirtualWindow.segments) {
                      if (seg.kind === 'spacer') {
                        renderedNodes.push(h('div', {
                          key: 'ap-msp-' + seg.position + '-' + String(seg.startRow),
                          className: 'sw-ap-vspacer is-multi',
                          'aria-hidden': 'true',
                          style: resolveVirtualSpacerStyle(seg.heightPx, MULTI_PAGE_GAP_PX, seg.position, true),
                        }))
                      } else {
                        for (let idx = seg.startIndex; idx <= seg.endIndex; idx += 1) {
                          const node = renderPageAt(idx)
                          if (node != null) renderedNodes.push(node)
                        }
                      }
                    }
                  } else {
                    for (const seg of singleVirtualWindow.segments) {
                      if (seg.kind === 'spacer') {
                        renderedNodes.push(h('div', {
                          key: 'ap-sp-' + seg.position + '-' + String(seg.startIndex),
                          className: 'sw-ap-vspacer',
                          'aria-hidden': 'true',
                          style: resolveVirtualSpacerStyle(seg.heightPx, SINGLE_PAGE_GAP_PX, seg.position, false),
                        }))
                      } else {
                        for (let idx = seg.startIndex; idx <= seg.endIndex; idx += 1) {
                          const node = renderPageAt(idx)
                          if (node != null) renderedNodes.push(node)
                        }
                      }
                    }
                  }
                  return renderedNodes
                })(),
              ),
        ),
        !isMobile
          ? h(FloatingHoverPill, { className: 'sw-ap-floatpill', ariaLabel: '画布视图、缩放与页码控制' },
            layoutSegEl,
            h('span', { className: 'sw-covlib-pillsep', 'aria-hidden': 'true' }),
            zoomBarEl,
            h('span', { className: 'sw-covlib-pillsep', 'aria-hidden': 'true' }),
            pageCtrlEl,
          )
          : null,
      ),
      h(AssemblePreviewCommentsPane, {
        open: commentsOpen,
        drawerMode: commentsDrawerMode,
        loading: commentsLoading,
        totalCount: projectComments.length,
        openCount: openCommentCount,
        comments: filteredProjectComments,
        statusFilter: cmtStatusFilter,
        onStatusFilterChange: setCmtStatusFilter,
        sourceFilter: cmtSourceFilter,
        onSourceFilterChange: setCmtSourceFilter,
        query: cmtQuery,
        onQueryChange: setCmtQuery,
        focusedCommentKey,
        busyKey: cmtBusyKey,
        delConfirmKey: cmtDelConfirmKey,
        onDelConfirmKeyChange: setCmtDelConfirmKey,
        chapterLabelOf: commentChapterLabel,
        canLocateComment: (c) => c.unitIds.some((uid) => pageByNodeId.has(uid)),
        onRegisterCardRef: (key, el) => {
          if (el != null) cmtCardRefs.current.set(key, el)
          else cmtCardRefs.current.delete(key)
        },
        onSelectComment: (c, key, canLocate) => {
          if (canLocate) locateCommentInCanvas(c)
          else setFocusedCommentKey(key)
        },
        onLocateComment: locateCommentInCanvas,
        onToggleStatus: (c) => { void toggleProjectCommentStatus(c) },
        onDeleteComment: (c) => { void deleteProjectCommentItem(c) },
        onClose: () => setCommentsOpen(false),
      }),
    ),
      ribbon.bottomRibbonEl,
      ribbon.floatingCardEl,
    ),
    // 就地直编表格编辑弹窗（正文 / 封面）
    nodeTblModalDraft != null
      ? h(MdTableModal, {
        initial: nodeTblModalDraft.tblEdit != null ? nodeTblModalDraft.tblEdit.table : createEmptyMdTable(3, 3),
        isEdit: nodeTblModalDraft.tblEdit != null,
        format: docFormat,
        onClose: () => {
          const k = nodeTblModalDraft.key
          const openedFromSingleBlock = nodeTblModalDraft.tblEdit?.source === 'single-block' || nodeTblModalDraft.insertTableTarget?.source === 'single-block'
          const cur = draftsRef.current[k]
          if (cur?.kind === 'node') {
            draftsRef.current = { ...draftsRef.current, [k]: { ...cur, tblEdit: null, insertTableTarget: null } }
          }
          setDrafts((prev) => {
            const c = prev[k]
            return c?.kind === 'node' ? { ...prev, [k]: { ...c, tblEdit: null, insertTableTarget: null } } : prev
          })
          if (openedFromSingleBlock) {
            frozenDraftRef.current = null
            setActiveEditBlock(null)
            setActiveDraftKey('')
          }
        },
        onApply: (nextTbl) => {
          const mdStr = serializeMdTable(nextTbl)
          const k = nodeTblModalDraft.key
          const modalTblEdit = nodeTblModalDraft.tblEdit
          const modalInsertTarget = nodeTblModalDraft.insertTableTarget
          const openedFromSingleBlock = modalTblEdit?.source === 'single-block' || modalInsertTarget?.source === 'single-block'
          flushPendingDraftSync()
          const latest = draftsRef.current[k]
          if (latest?.kind === 'node') {
            const effTblEdit = latest.tblEdit ?? modalTblEdit
            const effInsertTarget = latest.insertTableTarget ?? modalInsertTarget
            const nextMd = effTblEdit != null
              ? applyTableEditToNodeMd(latest.md, mdStr, { blockIdx: effTblEdit.blockIdx, range: effTblEdit.range })
              : insertBlockAfter(latest.md, effInsertTarget?.block ?? null, mdStr)
            frozenDraftRef.current = null
            projectionCacheRef.current.delete(k)
            lastEffectiveSpecRef.current = null
            updateDraftMd(k, nextMd, true, false)
            frozenDraftRef.current = null
            projectionCacheRef.current.delete(k)
            lastEffectiveSpecRef.current = null
          }
          const curAfter = draftsRef.current[k]
          if (curAfter?.kind === 'node') {
            draftsRef.current = { ...draftsRef.current, [k]: { ...curAfter, tblEdit: null, insertTableTarget: null } }
          }
          setDrafts((prev) => {
            const c = prev[k]
            return c?.kind === 'node' ? { ...prev, [k]: { ...c, tblEdit: null, insertTableTarget: null } } : prev
          })
          if (openedFromSingleBlock) {
            setActiveEditBlock(null)
            setActiveDraftKey('')
          }
        },
      })
      : null,
    activeDraft?.kind === 'cover' && activeDraft.tblEdit != null
      ? h(MdTableModal, {
        initial: {
          headers: activeDraft.tblEdit.block.headers,
          aligns: activeDraft.tblEdit.block.aligns,
          rows: activeDraft.tblEdit.block.rows,
          ...(activeDraft.tblEdit.block.colWidths != null ? { colWidths: activeDraft.tblEdit.block.colWidths } : {}),
          ...(activeDraft.tblEdit.block.rowHeights != null ? { rowHeights: activeDraft.tblEdit.block.rowHeights } : {}),
          ...(activeDraft.tblEdit.block.formulas != null ? { formulas: activeDraft.tblEdit.block.formulas } : {}),
        },
        isEdit: true,
        format: docFormat,
        borderless: activeDraft.tblEdit.borderless,
        onBorderlessChange: (v) => setDrafts((prev) => {
          const c = prev.__cover__
          return c?.kind === 'cover' && c.tblEdit != null ? { ...prev, __cover__: { ...c, tblEdit: { ...c.tblEdit, borderless: v } } } : prev
        }),
        tableStyle: activeDraft.tblEdit.tableStyle,
        onTableStyleChange: (v) => setDrafts((prev) => {
          const c = prev.__cover__
          return c?.kind === 'cover' && c.tblEdit != null ? { ...prev, __cover__: { ...c, tblEdit: { ...c.tblEdit, tableStyle: v, borderless: v === 'borderless' } } } : prev
        }),
        applyLabel: '应用到封面',
        onClose: () => setDrafts((prev) => {
          const c = prev.__cover__
          return c?.kind === 'cover' ? { ...prev, __cover__: { ...c, tblEdit: null } } : prev
        }),
        onApply: (nextTbl) => {
          const te = activeDraft.tblEdit!
          const updated = serializeCoverBlock({
            ...te.block,
            borderless: te.borderless,
            tableStyle: te.tableStyle,
            headers: nextTbl.headers,
            aligns: nextTbl.aligns.map((a): 'left' | 'center' | 'right' => (a === 'default' ? 'left' : a)),
            rows: nextTbl.rows,
            colWidths: nextTbl.colWidths,
            rowHeights: nextTbl.rowHeights,
            formulas: nextTbl.formulas,
          })
          const nextMd = replaceCoverBlockSlice(activeDraft.md, te.block, updated)
          updateDraftMd('__cover__', nextMd)
          setDrafts((prev) => {
            const c = prev.__cover__
            return c?.kind === 'cover' ? { ...prev, __cover__: { ...c, tblEdit: null } } : prev
          })
        },
      })
      : null,
    // 内置 SVG 架构图编辑器弹窗（保存新版本后自动刷新图片缓存与节点版本状态）
    svgEditTarget != null
      ? h(SvgEditorModal, {
        key: 'ap-svg-editor-' + svgEditTarget.rel,
        dir: props.dir,
        rel: svgEditTarget.rel,
        nodeId: svgEditTarget.nodeId,
        rev: mediaRev,
        toast: props.toast,
        onSaved: () => {
          setMediaRev((x) => x + 1)
          void loadPreview(true)
          props.onRefresh()
        },
        onClose: () => setSvgEditTarget(null),
      })
      : null,
    // 右键上下文菜单（浏览态仅保留只读与添加批注；编辑态保留全部编辑能力）
    ctxMenu != null
      ? (() => {
        const caps = resolvePreviewContextMenuCapabilities({
          viewMode,
          fromToolbarMore: ctxMenu.fromToolbarMore === true,
          isCover: ctxMenu.nodeId === '__cover__',
          isTextNode: ctxNode != null && ctxNode.isText === true,
          hasSelection: ctxMenu.selectedText !== '',
          hasBlockText: ctxMenu.blockText !== '',
          isNodeHeading: ctxMenu.isNodeHeading === true,
          canConfirm: Boolean(ctxCanConfirm),
        })
        if (!caps.hasAnyAction) return null
        const pos = clampCtxMenuPos(ctxMenu.x, ctxMenu.y, 200, 240)
        return h('div', {
          ref: ctxMenuRef,
          className: 'sw-ap-ctx',
          role: 'menu',
          style: { left: String(pos.left) + 'px', top: String(pos.top) + 'px' },
        },
        caps.showCopySelection
          ? h('button', {
            type: 'button',
            className: 'sw-ap-ctx-item',
            onClick: () => { copySelection(ctxMenu.selectedText); setCtxMenu(null) },
          }, '📋 复制选中文字')
          : null,
        ctxMenu.nodeId === '__cover__'
          ? (caps.showEditCover
            ? h('button', {
              type: 'button',
              className: 'sw-ap-ctx-item',
              onClick: () => { setCtxMenu(null); setEditCoverOpen(true) },
            }, '✎ 编辑封面')
            : null)
          : h('div', null,
            caps.showPolish
              ? h('button', {
                type: 'button',
                className: 'sw-ap-ctx-item',
                onClick: () => {
                  const resolved = resolvePolishTargetText(ctxMenu.selectedText, lastSelectionRef.current, ctxMenu.nodeId, ctxMenu.blockText)
                  const { x, y, nodeId } = ctxMenu
                  setCtxMenu(null)
                  openPolishPanel(x, y, nodeId, resolved.text, resolved.isPartial)
                },
              }, '✨ AI 润色…')
              : null,
            caps.showAddComment
              ? h('button', {
                type: 'button',
                className: 'sw-ap-ctx-item',
                onClick: () => {
                  const quote = ctxMenu.selectedText !== '' ? ctxMenu.selectedText : ctxMenu.blockText
                  const { x, y, nodeId } = ctxMenu
                  const secTitle = ctxNode != null
                    ? ((ctxNode.headingNum !== '' ? ctxNode.headingNum + ' ' : '') + ctxNode.title)
                    : ''
                  setCtxMenu(null)
                  setCommentPanel({ x, y, selectedText: quote, nodeId, sectionTitle: secTitle })
                },
              }, '💬 添加批注')
              : null,
            caps.showLayoutDirectives
              ? (() => {
                const isLand = ctxMenu.pageOrientation === 'landscape'
                const targetOri = isLand ? 'portrait' : 'landscape'
                const restoreOri = isLand ? 'landscape' : 'portrait'
                const hasSel = ctxMenu.selectedText.trim() !== ''
                const { nodeId, selectedText, blockText, blockIdx, isNodeHeading } = ctxMenu
                const targetOpts = { blockIdx, isNodeHeading }
                const keepFocusOnMouseDown = (e: { preventDefault(): void }): void => { e.preventDefault() }
                return [
                  caps.showCopySelection || caps.showPolish || caps.showAddComment
                    ? h('div', { key: 'sep-ap-sec', className: 'sw-ctxsep', role: 'separator' })
                    : null,
                  hasSel
                    ? h('button', {
                      key: 'ap-wrap-sel',
                      type: 'button',
                      className: 'sw-ap-ctx-item',
                      onMouseDown: keepFocusOnMouseDown,
                      onClick: () => {
                        setCtxMenu(null)
                        void applyStaticCtxDirective(nodeId, selectedText, blockText, '<!-- pagebreak -->', '<!-- pagebreak -->', '已将选中内容单独一页', targetOpts)
                      },
                    }, '✂ 将选中内容单独一页')
                    : h('button', {
                      key: 'ap-pb',
                      type: 'button',
                      className: 'sw-ap-ctx-item',
                      onMouseDown: keepFocusOnMouseDown,
                      onClick: () => {
                        setCtxMenu(null)
                        void applyStaticCtxDirective(nodeId, '', blockText, '<!-- pagebreak -->', undefined, '已插入分页符', targetOpts)
                      },
                    }, '⤓ 插入分页符'),
                  !hasSel
                    ? h('button', {
                      key: 'ap-wrap-blk',
                      type: 'button',
                      className: 'sw-ap-ctx-item',
                      onMouseDown: keepFocusOnMouseDown,
                      onClick: () => {
                        setCtxMenu(null)
                        void applyStaticCtxDirective(nodeId, '', blockText, '<!-- pagebreak -->', '<!-- pagebreak -->', '已将本块单独一页', targetOpts)
                      },
                    }, '✂ 将本块单独一页')
                    : null,
                  h('button', {
                    key: 'ap-ori',
                    type: 'button',
                    className: 'sw-ap-ctx-item',
                    onMouseDown: keepFocusOnMouseDown,
                    onClick: () => {
                      setCtxMenu(null)
                      void applyStaticCtxDirective(
                        nodeId,
                        selectedText,
                        blockText,
                        '<!-- orientation: ' + targetOri + ' -->',
                        '<!-- orientation: ' + restoreOri + ' -->',
                        hasSel
                          ? (isLand ? '已将选中内容设为独立纵向页' : '已将选中内容设为独立横向页')
                          : (isLand ? '已设为独立纵向页' : '已设为独立横向页'),
                        targetOpts,
                      )
                    },
                  }, hasSel
                    ? (isLand ? '⇄ 选中内容单独纵向页' : '⇄ 选中内容单独横向页')
                    : (isLand ? '⇄ 本块单独纵向页' : '⇄ 本块单独横向页')),
                  h('div', { key: 'sep-ap-sec2', className: 'sw-ctxsep', role: 'separator' }),
                ]
              })()
              : (caps.showCopySelection || caps.showAddComment
                ? h('div', { key: 'sep-ap-browse', className: 'sw-ctxsep', role: 'separator' })
                : null),
            caps.showEditSection
              ? h('button', {
                type: 'button',
                className: 'sw-ap-ctx-item',
                onClick: () => {
                  const q = ctxMenu.selectedText
                  const nid = ctxMenu.nodeId
                  const cy = ctxMenu.y
                  setCtxMenu(null)
                  setViewMode('edit')
                  void openInlineNode(nid, q, null, cy, null)
                },
              }, '✎ 编辑本节内容')
              : null,
            caps.showConfirmSection
              ? h('button', {
                type: 'button',
                className: 'sw-ap-ctx-item',
                disabled: signingId !== '',
                onClick: () => {
                  const nid = ctxMenu.nodeId
                  setCtxMenu(null)
                  void signNodeInPlace(nid)
                },
              }, '✓ 确认本节')
              : null,
            caps.showJumpToNode
              ? h('button', {
                type: 'button',
                className: 'sw-ap-ctx-item',
                onClick: () => {
                  const nid = ctxMenu.nodeId
                  setCtxMenu(null)
                  props.onJumpToNode(nid)
                },
              }, '↗ 跳转到对应节点')
              : null,
          ),
        )
      })()
      : null,
    // 右键 AI 润色统一浮窗（共用 PolishPopover）
    polishPanel != null
      ? h(PolishPopover, {
        x: polishPanel.x,
        y: polishPanel.y,
        selectedText: polishPanel.selectedText,
        scopeLabel: polishPanel.isPartial === true ? '局部选中' : '整节',
        dialog: props.dir,
        toast: props.toast,
        onBusyChange: setPolishBusy,
        onClose: () => { setPolishPanel(null); setPolishBusy(false); clearSelectionTracking() },
        onApply: (text) => applyPolishResult(text),
      })
      : null,
    // 右键添加批注浮窗（提交至意见修订中心）
    commentPanel != null
      ? h(CommentPopover, {
        x: commentPanel.x,
        y: commentPanel.y,
        dialog: props.dir,
        selectedText: commentPanel.selectedText,
        nodeId: commentPanel.nodeId,
        sectionTitle: commentPanel.sectionTitle,
        toast: props.toast,
        onAdded: () => {
          void loadProjectComments(true)
          props.onRevisionChanged?.()
        },
        onClose: () => setCommentPanel(null),
      })
      : null,
    // 页脚就地编辑轻浮层（页眉已改为极简行内改字，开关/字号/对齐/下划线归口样式管理）
    hfEdit != null
      ? h('div', {
        className: 'sw-ap-hf-pop',
        style: (() => {
          const vw = typeof window !== 'undefined' ? window.innerWidth : 1280
          const vh = typeof window !== 'undefined' ? window.innerHeight : 800
          const popW = Math.min(440, Math.max(240, vw - 16))
          const top = String(Math.max(54, Math.min(hfEdit.y + 12, vh - 240))) + 'px'
          if (vw <= 768) return { left: '8px', right: '8px', width: 'auto', top }
          return { left: String(Math.max(8, Math.min(hfEdit.x - 160, Math.max(8, vw - popW - 8)))) + 'px', top }
        })(),
        onClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
        onMouseDown: (e: { stopPropagation(): void }) => e.stopPropagation(),
      },
        h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontWeight: 650 } },
          h('span', null, '编辑项目页脚（写入 _源/格式.json）'),
          h('button', { type: 'button', className: 'sw-mini', onClick: () => setHfEdit(null) }, '×'),
        ),
        h('input', {
          key: 'ft',
          type: 'text',
          className: 'sw-input',
          placeholder: '页脚前缀文字（可选，如「第 」或项目简称）',
          value: hfEdit.text,
          onInput: (e: { target: { value: string } }) => setHfEdit((c) => (c != null ? { ...c, text: e.target.value } : c)),
        }),
        h('div', { key: 'fo', style: { display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' } },
          h('label', { style: { display: 'inline-flex', alignItems: 'center', gap: '5px' } },
            h('input', {
              type: 'checkbox',
              checked: hfEdit.pageNumber,
              onChange: (e: { target: { checked: boolean } }) => setHfEdit((c) => (c != null ? { ...c, pageNumber: e.target.checked } : c)),
            }),
            '显示页码',
          ),
          h('div', { className: 'sw-edseg' },
            (['left', 'center', 'right'] as const).map((al) => h('button', {
              key: al,
              type: 'button',
              className: 'sw-edseg-b' + (hfEdit.align === al ? ' on' : ''),
              onClick: () => setHfEdit((c) => (c != null ? { ...c, align: al } : c)),
            }, al === 'left' ? '左' : al === 'center' ? '中' : '右')),
          ),
        ),
        h('div', { style: { display: 'flex', justifyContent: 'flex-end', gap: '6px' } },
          h('button', { type: 'button', className: 'sw-btn', disabled: hfSaving, onClick: () => setHfEdit(null) }, '取消'),
          h('button', {
            type: 'button',
            className: 'sw-btn pri',
            disabled: hfSaving,
            onClick: () => {
              if (hfEdit == null || hfSaving) return
              setHfSaving(true)
              const payload = { dialog: props.dir, footer: { text: hfEdit.text, pageNumber: hfEdit.pageNumber, align: hfEdit.align } }
              void apiPost<{ ok?: boolean; effectiveFormat?: DocFormatRecord; error?: string }>(API + '/assemble/format', payload)
                .then((j) => {
                  if (j.ok === true && j.effectiveFormat != null) {
                    setDocFormat(j.effectiveFormat)
                    notifyFormatChanged(props.dir)
                    setHfEdit(null)
                    props.toast('已更新本项目页脚并同步所有纸页')
                  } else {
                    props.toast('保存失败：' + String(j.error ?? '未知错误'))
                  }
                })
                .catch((e: unknown) => props.toast('保存失败：' + (e instanceof Error ? e.message : String(e))))
                .finally(() => setHfSaving(false))
            },
          }, hfSaving ? '保存中…' : '确认应用'),
        ),
      )
      : null,
    // 预览上层就地编辑项目封面弹窗（统一复用 ProjectCoverModal）
    editCoverOpen
      ? h(ProjectCoverModal, {
        dir: props.dir,
        refreshSeq: props.externalRev,
        toast: props.toast,
        onOpenVersions: props.onOpenCoverVersions,
        onSaved: () => {
          void loadPreview(true)
          props.onRefresh()
        },
        onClose: () => setEditCoverOpen(false),
      })
      : null,
    // 未保存改动关闭确认弹窗（替代浏览器原生 window.confirm）
    closeGuardOpen
      ? h('div', {
        className: 'sw-vnote-mask',
        onClick: (e: { target: unknown; currentTarget: unknown; stopPropagation?: () => void }) => {
          e.stopPropagation?.()
          if (e.target === e.currentTarget && !savingAll) setCloseGuardOpen(false)
        },
      },
        h('div', {
          className: 'sw-vnote-box',
          role: 'dialog',
          'aria-modal': 'true',
          'aria-label': '存在未保存修改',
          onClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
        },
          h('div', { className: 'sw-vnote-hd' },
            h('div', { className: 'sw-vnote-hd-main' },
              h('div', { className: 'sw-vnote-title' }, '存在未保存的修改'),
              h('div', { className: 'sw-vnote-sub' }, '当前还有 ' + String(Math.max(1, dirtyCount)) + ' 处未保存改动，关闭前请选择处理方式。'),
            ),
            h('button', {
              type: 'button',
              className: 'sw-x',
              disabled: savingAll,
              title: '继续编辑（Esc）',
              onClick: () => setCloseGuardOpen(false),
            }, '×'),
          ),
          h('div', { className: 'sw-vnote-ft' },
            h('button', {
              type: 'button',
              className: 'sw-btn',
              disabled: savingAll,
              onClick: () => {
                setCloseGuardOpen(false)
                discardAllDrafts()
                props.onClose()
              },
            }, '放弃修改'),
            h('span', { className: 'sw-grow' }),
            h('button', {
              type: 'button',
              className: 'sw-btn',
              disabled: savingAll,
              onClick: () => setCloseGuardOpen(false),
            }, '继续编辑'),
            h('button', {
              type: 'button',
              className: 'sw-btn pri',
              disabled: savingAll,
              onClick: () => { requestSaveAllDrafts({ closeAfter: true }) },
            }, savingAll ? '保存中…' : '保存并关闭'),
          ),
        ),
      )
      : null,
    // 全部替换确认弹窗
    findReplaceConfirm != null
      ? h(ConfirmDialog, {
        title: '确认全部替换',
        sub: '将在 ' + String(findReplaceConfirm.nodeCount) + ' 个章节中替换全部匹配的 ‘' + findReplaceConfirm.query + '’ → ‘' + findReplaceConfirm.replacement + '’。将写入草稿池预览，可随时 Ctrl+Z 撤回，点击顶部「保存修改」后落盘，是否继续？',
        busy: findReplaceBusy,
        confirmLabel: findReplaceBusy ? '替换中…' : '确认替换',
        onCancel: () => { if (!findReplaceBusy) setFindReplaceConfirm(null) },
        onConfirm: () => {
          void executePreviewReplace(findReplaceConfirm.unitIds, findReplaceConfirm.query, findReplaceConfirm.replacement, '全部替换')
        },
      })
      : null,
    // 强防呆保存确认弹窗（仅当存在待删除章/节点时弹出）
    saveDeleteGuard != null && pendingDeleteSummary.totalCount > 0
      ? h(PreviewSaveGuardModal, {
        summary: pendingDeleteSummary,
        textChangeTitles: (() => {
          const titleSet = new Set(dirtyTitleIds)
          const seenNodeIds = new Set<string>()
          const out: string[] = []
          for (const d of dirtyDrafts) {
            if (d.kind !== 'node') continue
            seenNodeIds.add(d.nodeId)
            const titleText = pendingTitles[d.nodeId] ?? d.title
            const label = (d.headingNum !== '' ? d.headingNum + ' ' : '') + titleText
            const tags: string[] = []
            if (titleSet.has(d.nodeId)) tags.push('修改标题')
            if (d.md.trim() === '') tags.push('清空正文')
            out.push(tags.length > 0 ? label + '（' + tags.join('、') + '）' : label)
          }
          for (const nid of dirtyTitleIds) {
            if (seenNodeIds.has(nid)) continue
            const st = data?.nodeStates[nid]
            const hNum = st?.headingNum ?? ''
            const titleText = pendingTitles[nid] ?? st?.title ?? nid
            out.push((hNum !== '' ? hNum + ' ' : '') + titleText + '（修改标题）')
          }
          return out
        })(),
        hasCoverChange: dirtyDrafts.some((d) => d.kind === 'cover'),
        busy: savingAll,
        onCancel: () => { if (!savingAll) setSaveDeleteGuard(null) },
        onUndoDeletes: () => { if (!savingAll) undoPendingDeletes() },
        onConfirm: (note: string) => {
          const closeAfter = saveDeleteGuard.closeAfter
          void executeSaveAllDrafts(note).then((ok) => {
            if (ok) {
              setSaveDeleteGuard(null)
              if (closeAfter) props.onClose()
            }
          })
        },
      })
      : null,
    // 统一版本备注确认弹窗（仅在包含正文节点变动且无待删节点时弹出，仅改封面直接保存）
    saveNoteModal != null
      ? h(VersionNoteModal, {
        title: '保存修改',
        sub: '本次修改：' + saveNoteModal.sub,
        busy: savingAll,
        onCancel: () => { if (!savingAll) setSaveNoteModal(null) },
        onConfirm: (note: string) => {
          const closeAfter = saveNoteModal.closeAfter
          void executeSaveAllDrafts(note).then((ok) => {
            if (ok) {
              setSaveNoteModal(null)
              if (closeAfter) props.onClose()
            }
          })
        },
      })
      : null,
    // 原地项目专属格式编辑器（保存后经 FORMAT_CHANGED_EVENT 自动触发合稿预览实时重排）
    formatModalOpen
      ? h(FormatLibraryModal, {
        mode: 'project',
        projectDir: props.dir,
        projectName: props.projectName,
        onClose: () => setFormatModalOpen(false),
      })
      : null,
  ),
  })
}
