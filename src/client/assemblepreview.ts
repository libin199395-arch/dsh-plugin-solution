/**
 * 合稿全文预览（全屏仿真 A4 排版）：
 *  - 顶部工具栏：标题 / 目录折叠 / 合稿提醒下拉 / 单页·双页·多页切换 / 缩放(35%~150% + 适合宽度 + Ctrl+滚轮) / 页码跳转 / 成品文件 / 确认合稿 →；
 *  - 左侧可折叠大纲目录：按层级缩进 + 编号 + 状态点，点击平滑定位并短暂高亮；
 *  - A4 纸页仿真：封面页、目录页（可点击跳转）、1~9 级标题、正文段落（〖粗〗/首行缩进/两端对齐）、题注、合并表格（超长表自动跨页并重复表头）、项目图片；
 *  - 大文档性能：IntersectionObserver 按可视范围懒渲染，视野外保留精确等高占位；
 *  - 右键菜单：复制选中文字 / 编辑本节内容（上层弹窗就地编辑，支持渲染编辑+分栏+仅源码+表格+插图，带选区定位词，保存后原地刷新保持滚动） / 确认本节 / 跳转到对应节点 / 编辑封面。
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { API, apiGet, apiPost } from './http.js'
import {
  extractPreviewTocPageHints,
  fetchAssemblePreviewConditional,
  getAssemblePreviewSnapshot,
  getPaginatedPreviewCache,
  invalidateAssemblePreviewCache,
  invalidatePreviewTocPageHints,
  serializeMeasuredImgDims,
  setPaginatedPreviewCache,
  setPreviewTocPageHints,
  shouldUseAsyncPreviewPrewarm,
  shouldUseProgressiveFirstScreen,
  type AssemblePreviewPayload,
  type AssemblePreviewSnapshot,
  type PaginatedPreviewCacheKey,
  type PreviewInitialOutlineItem,
} from './assemblepreview-cache.js'
import { commentSourceKey, fetchProjectComments, type CommentSourceFilter, type ProjectCommentView } from './comments-shared.js'
import { clampCtxMenuPos, type CachedTextSelection } from './ctxmenu-pos.js'
import { PREVIEW_ZOOM_MAX, PREVIEW_ZOOM_MIN, calcPinchZoomState, clampPreviewZoom, touchPairMetrics } from './touch-gestures.js'
import type { FocusTableHint } from './blockeditor.js'
import { hasVisiblePreviewBody, parseEditableBlocks, projectNodeMdToPreviewBlocks, stripOrphanPendingTipsWhenBodyEmpty } from './blockparse.js'
import type { NodeBlockIdxLookup } from './preview-block-lookup.js'
import { parseTableMerges } from '../tablemerge.js'
import type { FormVarMenuField } from './unified-toolbar.js'
import { FORMAT_CHANGED_EVENT, loadEffectiveFormat, notifyFormatChanged } from './doc-render.js'
import { clearLayoutMeasureCaches, createFastYieldTurn, preMeasureDocLayoutAsync } from './doc-layout-measure.js'
import { stripLeadingHeadingNumber } from '../headingnum.js'
import type { AssembleWarningKind } from '../warnmatch.js'
import type { DocFormatRecord } from '../formatlib.js'
import type { CoverPreviewLineLite } from './cover-render.js'
import { useCompactMobile } from './ui-shared.js'
import { MOBILE_BACK_PRIORITY, useMobileBackHandler } from './mobile-back-nav.js'
import { nudgeMobileKeyboardAlignment, subscribeMobileKeyboard } from './mobile-keyboard-guard.js'
import { applyHistoryRedo, applyHistoryUndo, pushBatchHistory, pushFigureLayoutHistory, pushSingleHistory, pushTitleHistory, sameFigureLayoutState, type FigureLayoutState, type HistoryChange, type HistoryEntry } from './preview-find-replace.js'
import { isImeComposing, isModKey, shortcutKeyOf } from './editor-shortcuts.js'
import { useFormatPainter } from './editor-format-painter.js'
import { usePaperWheelZoom } from './unified-doc-shell.js'
import { applyMultiNodeSelectionDeletes, resolvePreviewSelectionWithNodes, type PreviewSelBarState, type PreviewSelectionWithNodes } from './block-selection-delete.js'
import { buildFilteredPreviewView, findEmptyDraftTargets, planPreviewSelectionDelete, resolvePreviewNodeHasBody, summarizePendingDeleteTree } from './preview-node-delete.js'
import { formatSelectionDeleteToast } from './preview-save-guard-modal.js'
import { normalizeDocOrientation, normalizeDocPaperSize, resolvePaperSizePx, type DocPageOrientation, type DocPaperSize } from '../doc-metrics.js'
import type { DocPreviewBlock, DocPreviewResult, DocPreviewSpec } from '../docgen.js'
import { A4_H, A4_W, CM_PX, PT_PX, buildTocTreeMeta, collectPreviewPreMeasureTasks, computeCaretOffsetFromPoint, createDocPreviewPaginator, effectiveBodyStyleOf, estimateParaHeight, estimateTableColWidths, estimateTableRowHeight, fallbackCoverLinesFromSpec, findPolishMatchRange, headingPrefixFor, paginateDocPreview, paginateDocPreviewAsync, renderRichWithCommentAnchors, renderRichWithFindMarks, renderRichWithPolishLock, renderSimTable, resolveBodyLineMetrics, resolveBodyMargins, resolveEffectiveTableStyleSpec, sliceTableCells, splitCoverPreviewPages, toColWidthPcts, visualTextWeight, type BodyLineMetrics, type BodyPage, type BodyRenderItem, type CoverPage, type DocPreviewAsyncPaginateOpts, type DocPreviewPaginateOpts, type DocPreviewPaginator, type EffectiveTableStyleDefaults, type EffectiveTableStyleSpec, type PreviewFindHit, type PreviewLayoutMode, type SimPage, type TableSliceBlock, type TocEntry, type TocPage, type TocTreeMeta } from './assemblepreview-paginate.js'
import { AssemblePreviewCommentsPane, type AssemblePreviewCommentsPaneProps } from './assemblepreview-comments.js'
import { type ActiveEditBlockState, type AssemblePreviewModalProps, buildAssemblePreviewActionsPart1, buildAssemblePreviewActionsPart2, collectPreviewFindHits, type InlineDraft, type NodeDraft, reconcileDraftsAfterExternalReload } from './assemblepreview-actions.js'
import { buildAssemblePreviewPageRenderers } from './assemblepreview-page.js'
import { renderAssemblePreviewModalView } from './assemblepreview-view.js'
import { CANVAS_HORIZONTAL_PADDING_PX, MULTI_PAGE_GAP_PX, computeCanvasCenterScrollTop, computeMultiPageTrackMetrics, type MultiPageTrackMetrics } from './assemblepreview-layout.js'
import {
  CANVAS_PAD_TOP_PX,
  SINGLE_PAGE_GAP_PX,
  TOC_VIRTUAL_ROW_HEIGHT_PX,
  TOC_VIRTUAL_THRESHOLD,
  computeAnchoredScrollTop,
  computeFixedRowWindow,
  computeMultiPageRowLayout,
  computeSinglePageVirtualLayout,
  filterVisibleTocItems,
  findMultiPageRowWindow,
  findSinglePageVirtualWindow,
  shouldProjectNodeInPreview,
  type ExitScrollAnchor,
  type MultiPageRowLayout,
  type SinglePageVirtualLayout,
} from './preview-virtual-layout.js'
import {
  applyCanvasAnchoredScroll,
  bindCanvasAnchorRelease,
  captureCanvasViewportAnchorEntry,
  captureDomExitAnchor,
  clearAnchorPulse,
  isInlineScrollAnchorExpired,
  resolveNearestPageForNode,
  restoreDomExitAnchor,
  restoreInlineEditScrollAnchor,
  type PendingViewportAnchorEntry,
  type ViewportAnchorReason,
} from './preview-anchor.js'
import type { NodeMdPatch } from './section-pagesetup.js'

export {
  A4_H, A4_W, CM_PX, PT_PX,
  AssemblePreviewCommentsPane,
  buildTocTreeMeta, collectPreviewPreMeasureTasks, computeCaretOffsetFromPoint, createDocPreviewPaginator, effectiveBodyStyleOf, estimateParaHeight,
  estimateTableColWidths, estimateTableRowHeight, fallbackCoverLinesFromSpec, findPolishMatchRange,
  headingPrefixFor, paginateDocPreview, paginateDocPreviewAsync, renderRichWithCommentAnchors, renderRichWithFindMarks,
  renderRichWithPolishLock, renderSimTable, resolveBodyLineMetrics, resolveBodyMargins,
  resolveEffectiveTableStyleSpec, sliceTableCells, splitCoverPreviewPages, toColWidthPcts, visualTextWeight,
}
export type {
  AssemblePreviewCommentsPaneProps,
  BodyLineMetrics, BodyPage, BodyRenderItem, CoverPage,
  DocPreviewAsyncPaginateOpts, DocPreviewPaginateOpts, DocPreviewPaginator,
  EffectiveTableStyleDefaults, EffectiveTableStyleSpec,
  PreviewFindHit, PreviewLayoutMode, SimPage, TableSliceBlock,
  TocEntry, TocPage, TocTreeMeta,
}
export {
  computeMultiPageTrackMetrics,
}
export type {
  MultiPageTrackMetrics,
}
export {
  reconcileDraftsAfterExternalReload,
} from './assemblepreview-actions.js'
export type {
  AssemblePreviewModalProps,
  ReconcileDraftsResult,
} from './assemblepreview-actions.js'
export type {
  PreviewInitialOutlineItem,
} from './assemblepreview-cache.js'

type PreviewViewData = DocPreviewResult & { coverPreviewLines: CoverPreviewLineLite[] }

const EMPTY_COVER_LINES: CoverPreviewLineLite[] = []
const EMPTY_TOC_ITEMS: PreviewViewData['tocItems'] = []
const EMPTY_NODE_STATES: PreviewViewData['nodeStates'] = {}

function previewDataFromPayload(payload: AssemblePreviewPayload | null | undefined): PreviewViewData | null {
  if (payload == null || payload.spec == null) return null
  return {
    spec: payload.spec,
    coverPreviewLines: Array.isArray(payload.coverPreviewLines) ? payload.coverPreviewLines : EMPTY_COVER_LINES,
    tocItems: payload.tocItems ?? EMPTY_TOC_ITEMS,
    nodeStates: payload.nodeStates ?? EMPTY_NODE_STATES,
    nodeSources: payload.nodeSources ?? {},
    nodeSha1s: payload.nodeSha1s ?? {},
    unconfirmedCount: payload.unconfirmedCount ?? 0,
    warnings: payload.warnings ?? [],
  }
}

export function AssemblePreviewModal(props: AssemblePreviewModalProps): unknown {
  const initialSnapRef = useRef<AssemblePreviewSnapshot | null | undefined>(undefined)
  if (initialSnapRef.current === undefined) {
    initialSnapRef.current = getAssemblePreviewSnapshot(props.dir)
  }
  const initSnap = initialSnapRef.current
  const [loading, setLoading] = useState<boolean>(() => initSnap == null)
  const [revalidating, setRevalidating] = useState<boolean>(false)
  const [err, setErr] = useState('')
  const [data, setData] = useState<PreviewViewData | null>(() => previewDataFromPayload(initSnap?.payload))
  const dataDirRef = useRef<string>(initSnap != null ? props.dir : '')
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])
  const previewLoadSeqRef = useRef(0)
  const initViewportW = typeof window !== 'undefined' ? window.innerWidth : 1280
  const calcMobileFitZoom = (viewportW: number): number =>
    Math.max(45, Math.min(90, Math.floor(((viewportW - 32) / 810) * 100))) / 100
  const [tocDrawerMode, setTocDrawerMode] = useState<boolean>(() => initViewportW > 0 && initViewportW < 900)
  const tocDrawerPrevRef = useRef(initViewportW > 0 && initViewportW < 900)
  const [tocOpen, setTocOpen] = useState<boolean>(() => !(initViewportW > 0 && initViewportW < 900))
  const [collapsedToc, setCollapsedToc] = useState<Set<string>>(() => new Set())
  const tocCollapseInitRef = useRef(false)
  const [warnOpen, setWarnOpen] = useState(false)
  const [warnFilter, setWarnFilter] = useState<'all' | AssembleWarningKind>('all')
  const [warnPos, setWarnPos] = useState<{ top: number; left: number }>({ top: 96, left: 160 })
  const [layout, setLayout] = useState<PreviewLayoutMode>('single')
  const [zoom, setZoom] = useState<number>(() => (initViewportW > 0 && initViewportW < 820 ? calcMobileFitZoom(initViewportW) : 1))
  const zoomRef = useRef(zoom)
  zoomRef.current = zoom
  const pendingPinchScrollRef = useRef<{ scrollLeft: number; scrollTop: number } | null>(null)
  const fitWidthModeRef = useRef(initViewportW > 0 && initViewportW < 820)
  const dialogRef = useRef<HTMLDivElement | null>(null)
  const isMobile = useCompactMobile(768)
  const isMobileRef = useRef(isMobile)
  isMobileRef.current = isMobile
  const [asyncPaginateState, setAsyncPaginateState] = useState<{
    key: PaginatedPreviewCacheKey | null
    result: { pages: SimPage[]; pageByNodeId: Map<string, number> } | null
    partial: boolean
    progress: number
  }>({ key: null, result: null, partial: false, progress: 0 })
  const prewarmRunSeqRef = useRef(0)
  const prewarmStatusTextRef = useRef<HTMLSpanElement | null>(null)
  const bgPaginateStatusTextRef = useRef<HTMLSpanElement | null>(null)
  const isBackgroundPaginatingRef = useRef(false)
  const lastRenderedPagesRef = useRef<{
    dir: string
    result: { pages: SimPage[]; pageByNodeId: Map<string, number> }
  } | null>(null)
  useEffect(() => () => { lastRenderedPagesRef.current = null }, [])
  const [fullscreen, setFullscreen] = useState(false)
  const isFullscreen = isMobile || fullscreen
  // 手机竖屏（<=768px）隐藏「多页」并排切换并自动锁定单页模式
  useEffect(() => {
    if (isMobile && layout !== 'single') setLayout('single')
  }, [isMobile, layout])
  const effectiveLayout: PreviewLayoutMode = isMobile ? 'single' : layout
  const [editorDeactivateSeq, setEditorDeactivateSeq] = useState(0)
  const [curPage, setCurPage] = useState(1)
  const curPageRef = useRef(1)
  curPageRef.current = curPage
  const [pageInput, setPageInput] = useState('1')
  const [hlNodeId, setHlNodeId] = useState('')
  const [visRange, setVisRange] = useState<{ start: number; end: number }>({ start: 0, end: 24 })
  const [canvasScrollState, setCanvasScrollState] = useState<{ scrollTop: number; viewportHeight: number }>({ scrollTop: 0, viewportHeight: 900 })
  const canvasScrollStateRef = useRef(canvasScrollState)
  canvasScrollStateRef.current = canvasScrollState
  const scrollSyncRafRef = useRef<number | null>(null)
  const lastSyncWinRef = useRef<{ start: number; end: number }>({ start: 0, end: 24 })
  const tocBodyRef = useRef<HTMLDivElement | null>(null)
  const tocScrollRafRef = useRef<number | null>(null)
  const lastTocWinRef = useRef<{ start: number; end: number }>({ start: 0, end: -1 })
  const [tocScrollState, setTocScrollState] = useState<{ scrollTop: number; viewportHeight: number }>({ scrollTop: 0, viewportHeight: 600 })
  const tocScrollStateRef = useRef(tocScrollState)
  tocScrollStateRef.current = tocScrollState
  const virtualLayoutRef = useRef<{
    effectiveLayout: PreviewLayoutMode
    totalPages: number
    singleLayout: SinglePageVirtualLayout
    multiLayout: MultiPageRowLayout
    pinnedIndices: ReadonlySet<number>
    overscanPages: number
    overscanRows: number
  }>({
    effectiveLayout: 'single',
    totalPages: 0,
    singleLayout: { slots: [], gapPx: SINGLE_PAGE_GAP_PX, padTopPx: CANVAS_PAD_TOP_PX, totalHeight: 0 },
    multiLayout: { rows: [], cols: 2, rowGapPx: MULTI_PAGE_GAP_PX, padTopPx: CANVAS_PAD_TOP_PX, pageCount: 0, totalHeight: 0 },
    pinnedIndices: new Set<number>(),
    overscanPages: 3,
    overscanRows: 2,
  })
  const [canvasAvailW, setCanvasAvailW] = useState<number>(0)
  const [ctxMenu, setCtxMenu] = useState<{
    x: number
    y: number
    nodeId: string
    selectedText: string
    blockText: string
    pageOrientation?: 'portrait' | 'landscape'
    fromToolbarMore?: boolean
    blockIdx?: number | null
    isNodeHeading?: boolean
  } | null>(null)
  const [touchedGapPage, setTouchedGapPage] = useState<number | null>(null)
  const ctxMenuRef = useRef<HTMLDivElement | null>(null)
  const [activeStaticNodeId, setActiveStaticNodeId] = useState('')
  const [polishPanel, setPolishPanel] = useState<{
    x: number
    y: number
    nodeId: string
    selectedText: string
    isPartial?: boolean
  } | null>(null)
  const polishPanelRef = useRef(polishPanel)
  polishPanelRef.current = polishPanel
  const dataRef = useRef(data)
  dataRef.current = data
  const lastSelectionRef = useRef<CachedTextSelection | null>(null)
  const selHideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [selBar, setSelBar] = useState<PreviewSelBarState | null>(null)
  const [polishBusy, setPolishBusy] = useState(false)
  const [editCoverOpen, setEditCoverOpen] = useState(false)
  const [signingId, setSigningId] = useState('')
  /** 当前生效格式：表格边框/表头底纹/标题编号都按它渲染；取不到时回落原有样式（老服务端兼容） */
  const [docFormat, setDocFormat] = useState<DocFormatRecord | null>(() => initSnap?.payload.effectiveFormat ?? null)
  const docFormatSigRef = useRef(initSnap?.payload.effectiveFormat != null ? JSON.stringify(initSnap.payload.effectiveFormat) : '')
  const applyDocFormatIfChanged = (nextFmt: DocFormatRecord | null | undefined): void => {
    if (nextFmt == null) return
    const sig = JSON.stringify(nextFmt)
    if (sig === docFormatSigRef.current) return
    docFormatSigRef.current = sig
    setDocFormat(nextFmt)
  }
  const measuredImgDimsRef = useRef<Record<string, { widthPx: number; heightPx: number }>>({})
  const [measuredImgDimsVer, setMeasuredImgDimsVer] = useState(0)
  const reportLoadedImgDims = (
    path: string,
    naturalWidth: number,
    naturalHeight: number,
    knownW?: number,
    knownH?: number,
  ): void => {
    if (path === '' || !Number.isFinite(naturalWidth) || !Number.isFinite(naturalHeight) || naturalWidth <= 0 || naturalHeight <= 0) return
    const prev = measuredImgDimsRef.current[path]
    const refDims = prev ?? (knownW != null && knownW > 0 && knownH != null && knownH > 0 ? { widthPx: knownW, heightPx: knownH } : null)
    const nextRatio = naturalHeight / naturalWidth
    if (refDims != null) {
      const refRatio = refDims.heightPx / refDims.widthPx
      if (refRatio > 0 && Math.abs(nextRatio - refRatio) / refRatio <= 0.02) return
    }
    measuredImgDimsRef.current = {
      ...measuredImgDimsRef.current,
      [path]: { widthPx: naturalWidth, heightPx: naturalHeight },
    }
    setMeasuredImgDimsVer((v) => v + 1)
  }
  const [formatList, setFormatList] = useState<Array<{ id: string; name: string }>>([])
  const [formatBusy, setFormatBusy] = useState(false)
  const [hasCustomFormat, setHasCustomFormat] = useState<boolean>(() => initSnap?.payload.hasCustomOverrides === true)
  const [formatModalOpen, setFormatModalOpen] = useState(false)
  /** 顶栏「浏览 / 直接编辑」模式 + 多节点草稿池与全局撤销/重做栈（复用 blockeditor.ts / coverblock.ts / svg-editor.ts） */
  
  
  
  

  const [viewMode, setViewMode] = useState<'browse' | 'edit'>('browse')
  const viewModeRef = useRef<'browse' | 'edit'>(viewMode)
  viewModeRef.current = viewMode
  const formatPainter = useFormatPainter()
  const editingInnerElsRef = useRef<Map<number, HTMLDivElement>>(new Map())
  const editingRoRef = useRef<ResizeObserver | null>(null)
  const [editingInnerHeights, setEditingInnerHeights] = useState<Record<number, number>>({})
  const [drafts, setDrafts] = useState<Record<string, InlineDraft>>({})
  useEffect(() => {
    if (props.onDraftsChange == null) return
    const next: Record<string, string> = {}
    for (const [k, d] of Object.entries(drafts)) {
      if (d.kind === 'node') next[k] = d.md
    }
    props.onDraftsChange(next)
  }, [drafts])
  const [activeDraftKey, setActiveDraftKey] = useState<string>('')
  const [activeEditBlock, setActiveEditBlock] = useState<ActiveEditBlockState | null>(null)
  const activeEditBlockRef = useRef<ActiveEditBlockState | null>(null)
  activeEditBlockRef.current = activeEditBlock
  const frozenDraftRef = useRef<{ nodeId: string; blockIdx: number; md: string; blockCount: number } | null>(null)
  const projectionCacheRef = useRef<Map<string, { md: string; origFirst: DocPreviewBlock | undefined; blocks: DocPreviewBlock[]; lookup?: NodeBlockIdxLookup }>>(new Map())
  const lastEffectiveSpecRef = useRef<{
    baseSpec: DocPreviewSpec
    pendingTitles: Record<string, string>
    pendingFigureLayouts: Record<string, FigureLayoutState>
    projectedEntries: Array<[string, DocPreviewBlock[]]>
    blockCount: number
    spec: DocPreviewSpec
  } | null>(null)
  const [loadingInlineNodeId, setLoadingInlineNodeId] = useState<string>('')
  const [selectedFigureId, setSelectedFigureId] = useState<string>('')
  const [pendingFigureLayouts, setPendingFigureLayouts] = useState<Record<string, FigureLayoutState>>({})
  const pendingFigureLayoutsRef = useRef<Record<string, FigureLayoutState>>(pendingFigureLayouts)
  pendingFigureLayoutsRef.current = pendingFigureLayouts
  const [editingTitle, setEditingTitle] = useState<{
    nodeId: string
    origTitle: string
    draft: string
  } | null>(null)
  const editingTitleRef = useRef<{
    nodeId: string
    origTitle: string
    draft: string
  } | null>(editingTitle)
  editingTitleRef.current = editingTitle
  const [pendingTitles, setPendingTitles] = useState<Record<string, string>>({})
  const pendingTitlesRef = useRef<Record<string, string>>(pendingTitles)
  pendingTitlesRef.current = pendingTitles
  const titleInputRef = useRef<HTMLInputElement | null>(null)
  const [findOpen, setFindOpen] = useState(false)
  const [findReplaceOpen, setFindReplaceOpen] = useState(false)
  const [findQuery, setFindQuery] = useState('')
  const [findReplaceText, setFindReplaceText] = useState('')
  const [findCase, setFindCase] = useState(false)
  const [findIdx, setFindIdx] = useState(0)
  const [findReplaceBusy, setFindReplaceBusy] = useState(false)
  const [findReplaceConfirm, setFindReplaceConfirm] = useState<{
    unitIds: string[]
    nodeCount: number
    query: string
    replacement: string
  } | null>(null)
  const findInRef = useRef<HTMLInputElement | null>(null)
  const replaceInRef = useRef<HTMLInputElement | null>(null)
  const findQueryRef = useRef('')
  findQueryRef.current = findQuery
  const findScrollSeqRef = useRef(0)
  const findScrollRafRef = useRef<number | null>(null)
  const lastAutoFindKeyRef = useRef<string>('')
  const [savingAll, setSavingAll] = useState(false)
  const [saveAllErr, setSaveAllErr] = useState('')
  const [conflictDraftKeys, setConflictDraftKeys] = useState<string[]>([])
  const conflictDraftKeysRef = useRef<string[]>(conflictDraftKeys)
  conflictDraftKeysRef.current = conflictDraftKeys
  const lastSaveNoteRef = useRef('')
  const [histVer, setHistVer] = useState(0)
  const [svgEditTarget, setSvgEditTarget] = useState<{ rel: string; nodeId?: string } | null>(null)
  const [mediaRev, setMediaRev] = useState(() => Date.now())
  useEffect(() => {
    measuredImgDimsRef.current = {}
  }, [props.dir, mediaRev])
  const [closeGuardOpen, setCloseGuardOpen] = useState(false)
  const [saveNoteModal, setSaveNoteModal] = useState<{ sub: string; closeAfter: boolean } | null>(null)
  const [pendingDeleteIds, setPendingDeleteIds] = useState<Set<string>>(() => new Set())
  const pendingDeleteIdsRef = useRef<Set<string>>(pendingDeleteIds)
  pendingDeleteIdsRef.current = pendingDeleteIds
  const [saveDeleteGuard, setSaveDeleteGuard] = useState<{ closeAfter: boolean } | null>(null)
  const [commentPanel, setCommentPanel] = useState<{ x: number; y: number; selectedText: string; nodeId?: string; sectionTitle?: string } | null>(null)
  const [reviewMode, setReviewMode] = useState(false)
  const [reviewDisplay, setReviewDisplay] = useState<'markup' | 'clean'>('markup')
  const reviewModeRef = useRef(reviewMode)
  reviewModeRef.current = reviewMode
  const reviewDisplayRef = useRef<'markup' | 'clean'>(reviewDisplay)
  reviewDisplayRef.current = reviewDisplay
  const canEditDeleteNow = (): boolean => viewModeRef.current === 'edit' && !(reviewModeRef.current && reviewDisplayRef.current === 'markup')
  const [hfEdit, setHfEdit] = useState<
    | null
    | { kind: 'footer'; x: number; y: number; text: string; pageNumber: boolean; align: 'left' | 'center' | 'right' }
  >(null)
  const [inlineHeaderEdit, setInlineHeaderEdit] = useState<{ pageNum: number; text: string } | null>(null)
  const inlineHdrInputRef = useRef<HTMLInputElement | null>(null)
  const [hfSaving, setHfSaving] = useState(false)
  const [resolvedHeaderText, setResolvedHeaderText] = useState<string | null>(() => (
    typeof initSnap?.payload.resolvedHeaderText === 'string' ? initSnap.payload.resolvedHeaderText : null
  ))
  const [hasHeaderOverride, setHasHeaderOverride] = useState<boolean>(() => initSnap?.payload.hasHeaderOverride === true)
  const [headerFormFields, setHeaderFormFields] = useState<FormVarMenuField[]>([])
  const headerFormLoadedRef = useRef(false)
  const headerFormInflightRef = useRef(false)
  const headerFormDirRef = useRef(props.dir)
  headerFormDirRef.current = props.dir

  // 全局批注侧栏状态与正文双向联动（全部 Hook 均置于顶层提前返回前）
  const [commentsOpen, setCommentsOpen] = useState(false)
  const [commentsDrawerMode, setCommentsDrawerMode] = useState<boolean>(() => initViewportW > 0 && initViewportW < 1080)
  const [projectComments, setProjectComments] = useState<ProjectCommentView[]>([])
  const [commentsLoading, setCommentsLoading] = useState(false)
  const [cmtStatusFilter, setCmtStatusFilter] = useState<'open' | 'closed' | 'all'>('open')
  const cmtFilterInitRef = useRef(false)
  const [cmtSourceFilter, setCmtSourceFilter] = useState<CommentSourceFilter>('all')
  const [cmtQuery, setCmtQuery] = useState('')
  const [focusedCommentKey, setFocusedCommentKey] = useState('')
  const [pulseCommentKey, setPulseCommentKey] = useState('')
  const [cmtBusyKey, setCmtBusyKey] = useState('')
  const [cmtDelConfirmKey, setCmtDelConfirmKey] = useState('')
  const cmtPulseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const cmtCardRefs = useRef<Map<string, HTMLElement>>(new Map())

  const loadProjectComments = async (silent = false): Promise<void> => {
    if (props.dir === '') return
    if (!silent) setCommentsLoading(true)
    try {
      const res = await fetchProjectComments(props.dir)
      setProjectComments(res.comments)
      if (!cmtFilterInitRef.current) {
        cmtFilterInitRef.current = true
        if (res.openCount === 0 && res.total > 0) setCmtStatusFilter('all')
      }
    } catch {
      // 批注加载失败不阻断合稿预览
    } finally {
      if (!silent) setCommentsLoading(false)
    }
  }

  useEffect(() => {
    cmtFilterInitRef.current = false
    void loadProjectComments(false)
    return () => {
      if (cmtPulseTimerRef.current != null) clearTimeout(cmtPulseTimerRef.current)
    }
  }, [props.dir])

  useEffect(() => {
    if (typeof window === 'undefined') return
    const syncDrawer = (): void => {
      setCommentsDrawerMode(window.innerWidth > 0 && window.innerWidth < 1080)
    }
    syncDrawer()
    window.addEventListener('resize', syncDrawer)
    return () => window.removeEventListener('resize', syncDrawer)
  }, [])

  const openCommentCount = useMemo(
    () => projectComments.filter((c) => c.status !== 'closed').length,
    [projectComments],
  )
  const openCommentsByNode = useMemo(() => {
    const map = new Map<string, ProjectCommentView[]>()
    for (const c of projectComments) {
      if (c.status === 'closed') continue
      for (const uid of c.unitIds) {
        const list = map.get(uid)
        if (list != null) list.push(c)
        else map.set(uid, [c])
      }
    }
    return map
  }, [projectComments])

  const commentChapterLabel = (c: ProjectCommentView): string => {
    for (const uid of c.unitIds) {
      const st = data?.nodeStates[uid]
      if (st != null) {
        const p = headingPrefixFor(docFormat, 2, st.headingNum)
        return p !== '' ? p + stripLeadingHeadingNumber(st.title) : st.title
      }
    }
    return c.chapterRefs[0] ?? '未关联章节'
  }

  const filteredProjectComments = useMemo(() => {
    const q = cmtQuery.trim().toLowerCase()
    return projectComments.filter((c) => {
      if (cmtStatusFilter === 'open' && c.status === 'closed') return false
      if (cmtStatusFilter === 'closed' && c.status !== 'closed') return false
      if (cmtSourceFilter !== 'all' && commentSourceKey(c) !== cmtSourceFilter) return false
      if (q !== '') {
        const chap = commentChapterLabel(c).toLowerCase()
        const hay = (c.text + ' ' + c.anchorQuote + ' ' + c.author + ' ' + c.code + ' ' + chap).toLowerCase()
        if (!hay.includes(q)) return false
      }
      return true
    })
  }, [projectComments, cmtStatusFilter, cmtSourceFilter, cmtQuery, data, docFormat])

  const ensureHeaderFormFields = (): void => {
    if (headerFormLoadedRef.current || headerFormInflightRef.current) return
    const reqDir = props.dir
    headerFormInflightRef.current = true
    void apiGet<{ ok?: boolean; fields?: FormVarMenuField[] }>(
      API + '/cover/form-catalog?dialog=' + encodeURIComponent(reqDir),
    )
      .then((res) => {
        if (headerFormDirRef.current !== reqDir) return
        if (res.ok === true && Array.isArray(res.fields)) {
          headerFormLoadedRef.current = true
          setHeaderFormFields(res.fields)
        }
      })
      .catch(() => {})
      .finally(() => {
        if (headerFormDirRef.current === reqDir) headerFormInflightRef.current = false
      })
  }

  const saveInlineHeaderText = (nextText: string): void => {
    if (hfSaving) return
    setHfSaving(true)
    void apiPost<{
      ok?: boolean
      effectiveFormat?: DocFormatRecord
      resolvedHeaderText?: string
      hasHeaderOverride?: boolean
      error?: string
    }>(API + '/assemble/format', {
      dialog: props.dir,
      header: { text: nextText },
    })
      .then((j) => {
        if (j.ok === true && j.effectiveFormat != null) {
          applyDocFormatIfChanged(j.effectiveFormat)
          if (typeof j.resolvedHeaderText === 'string') setResolvedHeaderText(j.resolvedHeaderText)
          if (typeof j.hasHeaderOverride === 'boolean') setHasHeaderOverride(j.hasHeaderOverride)
          notifyFormatChanged(props.dir)
          setInlineHeaderEdit(null)
          props.toast(nextText.trim() === '' ? '已清除空页眉覆写并恢复跟随当前格式页眉' : '已更新本项目页眉文字并同步所有纸页')
        } else {
          props.toast('保存失败：' + String(j.error ?? '未知错误'))
        }
      })
      .catch((e: unknown) => props.toast('保存失败：' + (e instanceof Error ? e.message : String(e))))
      .finally(() => setHfSaving(false))
  }

  const resetInlineHeaderToFormat = (): void => {
    if (hfSaving) return
    setHfSaving(true)
    void apiPost<{
      ok?: boolean
      effectiveFormat?: DocFormatRecord
      resolvedHeaderText?: string
      hasHeaderOverride?: boolean
      error?: string
    }>(API + '/assemble/format', {
      dialog: props.dir,
      header: null,
    })
      .then((j) => {
        if (j.ok === true && j.effectiveFormat != null) {
          applyDocFormatIfChanged(j.effectiveFormat)
          if (typeof j.resolvedHeaderText === 'string') setResolvedHeaderText(j.resolvedHeaderText)
          setHasHeaderOverride(j.hasHeaderOverride === true)
          notifyFormatChanged(props.dir)
          setInlineHeaderEdit(null)
          props.toast('已恢复跟随当前格式页眉')
        } else {
          props.toast('恢复失败：' + String(j.error ?? '未知错误'))
        }
      })
      .catch((e: unknown) => props.toast('恢复失败：' + (e instanceof Error ? e.message : String(e))))
      .finally(() => setHfSaving(false))
  }

  const draftsRef = useRef<Record<string, InlineDraft>>({})
  const pendingDraftSyncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pendingDraftSyncKeysRef = useRef<Set<string>>(new Set())
  if (pendingDraftSyncKeysRef.current.size === 0) {
    draftsRef.current = drafts
  } else {
    const mergedDrafts: Record<string, InlineDraft> = { ...drafts }
    for (const pk of pendingDraftSyncKeysRef.current) {
      const pendingItem = draftsRef.current[pk]
      if (pendingItem != null) mergedDrafts[pk] = pendingItem
    }
    draftsRef.current = mergedDrafts
  }
  const activeEditorFlushRef = useRef<(() => void) | null>(null)
  const undoStackRef = useRef<HistoryEntry[]>([])
  const redoStackRef = useRef<HistoryEntry[]>([])

  const flushPendingDraftSync = (): void => {
    if (pendingDraftSyncTimerRef.current != null) {
      clearTimeout(pendingDraftSyncTimerRef.current)
      pendingDraftSyncTimerRef.current = null
    }
    if (pendingDraftSyncKeysRef.current.size === 0) return
    const keys = Array.from(pendingDraftSyncKeysRef.current)
    pendingDraftSyncKeysRef.current.clear()
    setDrafts((prev) => {
      let changed = false
      let next = prev
      for (const k of keys) {
        const latest = draftsRef.current[k]
        if (latest != null && prev[k] !== latest) {
          if (!changed) {
            next = { ...prev }
            changed = true
          }
          next[k] = latest
        }
      }
      return changed ? next : prev
    })
    setHistVer((v) => v + 1)
  }

  useEffect(() => () => {
    if (pendingDraftSyncTimerRef.current != null) {
      clearTimeout(pendingDraftSyncTimerRef.current)
      pendingDraftSyncTimerRef.current = null
    }
  }, [])

  const getOrigCleanNodeTitle = (nodeId: string): string => {
    const raw = dataRef.current?.nodeStates[nodeId]?.title ?? ''
    const stripped = stripLeadingHeadingNumber(raw).trim()
    return stripped !== '' ? stripped : raw.trim()
  }

  const getOrigFigureLayout = (nodeId: string): FigureLayoutState => {
    const blocks = dataRef.current?.spec?.blocks ?? []
    const blk = blocks.find(
      (b): b is Extract<DocPreviewBlock, { kind: 'image' }> => b.kind === 'image' && b.sourceNodeId === nodeId && b.sourceBlockIdx == null,
    )
    if (blk == null) return {}
    return {
      ...(blk.width != null && blk.width > 0 ? { width: blk.width } : {}),
      ...(blk.align != null ? { align: blk.align } : {}),
      ...(blk.rotate === 90 || blk.rotate === 180 || blk.rotate === 270 ? { rotate: blk.rotate } : {}),
    }
  }

  const stageFigureLayoutEdit = (nodeId: string, patch: Partial<FigureLayoutState>): boolean => {
    if (nodeId === '') return false
    const orig = getOrigFigureLayout(nodeId)
    const cur = pendingFigureLayoutsRef.current[nodeId] ?? orig
    const nextW = 'width' in patch
      ? (patch.width != null && Number.isFinite(patch.width) && patch.width > 0 ? Math.round(patch.width * 100) / 100 : undefined)
      : cur.width
    const nextAl = 'align' in patch ? patch.align : cur.align
    const nextRot = 'rotate' in patch
      ? (patch.rotate === 90 || patch.rotate === 180 || patch.rotate === 270 ? patch.rotate : undefined)
      : cur.rotate
    const nextLayout: FigureLayoutState = {
      ...(nextW != null ? { width: nextW } : {}),
      ...(nextAl != null ? { align: nextAl } : {}),
      ...(nextRot != null ? { rotate: nextRot } : {}),
    }
    if (sameFigureLayoutState(cur, nextLayout)) return false
    pushFigureLayoutHistory(undoStackRef.current, nodeId, cur, nextLayout)
    redoStackRef.current = []
    const nextPending = { ...pendingFigureLayoutsRef.current }
    if (sameFigureLayoutState(nextLayout, orig)) {
      delete nextPending[nodeId]
    } else {
      nextPending[nodeId] = nextLayout
    }
    pendingFigureLayoutsRef.current = nextPending
    setPendingFigureLayouts(nextPending)
    setSaveAllErr((prev) => (prev === '' ? prev : ''))
    setHistVer((v) => v + 1)
    return true
  }

  const applyFigureLayoutChangesFromHistory = (
    changes: ReadonlyArray<{ nodeId: string; layout: FigureLayoutState }>,
  ): void => {
    if (changes.length === 0) return
    const nextPending = { ...pendingFigureLayoutsRef.current }
    for (const ch of changes) {
      const orig = getOrigFigureLayout(ch.nodeId)
      if (sameFigureLayoutState(ch.layout, orig)) {
        delete nextPending[ch.nodeId]
      } else {
        nextPending[ch.nodeId] = { ...ch.layout }
      }
    }
    pendingFigureLayoutsRef.current = nextPending
    setPendingFigureLayouts(nextPending)
  }

  const stageNodeTitleEdit = (nodeId: string, rawDraftTitle: string): boolean => {
    if (nodeId === '') return false
    const nextTitle = stripLeadingHeadingNumber(rawDraftTitle).trim() || rawDraftTitle.trim()
    if (nextTitle === '') return false
    const origTitle = getOrigCleanNodeTitle(nodeId)
    const curTitle = pendingTitlesRef.current[nodeId] ?? origTitle
    if (nextTitle === curTitle) return false
    pushTitleHistory(undoStackRef.current, nodeId, curTitle, nextTitle)
    redoStackRef.current = []
    const nextPending = { ...pendingTitlesRef.current }
    if (nextTitle === origTitle) {
      delete nextPending[nodeId]
    } else {
      nextPending[nodeId] = nextTitle
    }
    pendingTitlesRef.current = nextPending
    setPendingTitles(nextPending)
    const curDraft = draftsRef.current[nodeId]
    if (curDraft != null && curDraft.kind === 'node') {
      const updatedDraft: NodeDraft = { ...curDraft, title: nextTitle }
      draftsRef.current = { ...draftsRef.current, [nodeId]: updatedDraft }
      setDrafts((prev) => {
        const item = prev[nodeId]
        if (item == null || item.kind !== 'node') return prev
        return { ...prev, [nodeId]: { ...item, title: nextTitle } }
      })
    }
    setSaveAllErr((prev) => (prev === '' ? prev : ''))
    setHistVer((v) => v + 1)
    return true
  }

  const flushEditingTitleSync = (): boolean => {
    const cur = editingTitleRef.current
    if (cur == null) return false
    editingTitleRef.current = null
    setEditingTitle(null)
    return stageNodeTitleEdit(cur.nodeId, cur.draft)
  }

  const applyTitleChangesFromHistory = (changes: ReadonlyArray<{ nodeId: string; title: string }>): void => {
    if (changes.length === 0) return
    const nextPending = { ...pendingTitlesRef.current }
    let draftsTouched = false
    let nextDrafts = draftsRef.current
    for (const ch of changes) {
      const orig = getOrigCleanNodeTitle(ch.nodeId)
      if (ch.title === orig) {
        delete nextPending[ch.nodeId]
      } else {
        nextPending[ch.nodeId] = ch.title
      }
      const curDraft = nextDrafts[ch.nodeId]
      if (curDraft != null && curDraft.kind === 'node' && curDraft.title !== ch.title) {
        if (!draftsTouched) {
          nextDrafts = { ...nextDrafts }
          draftsTouched = true
        }
        nextDrafts[ch.nodeId] = { ...curDraft, title: ch.title }
      }
    }
    pendingTitlesRef.current = nextPending
    setPendingTitles(nextPending)
    if (draftsTouched) {
      draftsRef.current = nextDrafts
      setDrafts((prev) => {
        let changed = false
        let out = prev
        for (const ch of changes) {
          const item = out[ch.nodeId]
          if (item != null && item.kind === 'node' && item.title !== ch.title) {
            if (!changed) {
              out = { ...prev }
              changed = true
            }
            out[ch.nodeId] = { ...item, title: ch.title }
          }
        }
        return changed ? out : prev
      })
    }
  }

  const activeDraft: InlineDraft | null = activeDraftKey !== '' ? (drafts[activeDraftKey] ?? null) : null
  const dirtyDrafts = Object.values(drafts).filter(
    (d) => !d.loading && d.md !== d.origMd && !(d.kind === 'node' && pendingDeleteIds.has(d.nodeId)),
  )
  const dirtyTitleIds = Object.keys(pendingTitles).filter(
    (nid) => !pendingDeleteIds.has(nid) && pendingTitles[nid] !== getOrigCleanNodeTitle(nid),
  )
  const dirtyFigureIds = Object.keys(pendingFigureLayouts).filter(
    (nid) => !pendingDeleteIds.has(nid) && !sameFigureLayoutState(pendingFigureLayouts[nid], getOrigFigureLayout(nid)),
  )
  const pendingDeleteSummary = useMemo(
    () => summarizePendingDeleteTree(pendingDeleteIds, data?.nodeStates ?? {}, data?.tocItems ?? []),
    [pendingDeleteIds, data?.nodeStates, data?.tocItems],
  )
  const emptyDraftNodeIds = useMemo(
    () => findEmptyDraftTargets(drafts, pendingDeleteIds)
      .filter((t): t is { key: string; kind: 'node'; nodeId: string; label: string } => t.kind === 'node' && t.nodeId != null)
      .map((t) => t.nodeId),
    [drafts, pendingDeleteIds],
  )
  const pendingDeleteCount = pendingDeleteSummary.totalCount > 0 ? pendingDeleteSummary.totalCount : pendingDeleteIds.size
  const dirtyUnitKeySet = new Set<string>()
  for (const d of dirtyDrafts) dirtyUnitKeySet.add(d.key)
  for (const nid of dirtyTitleIds) dirtyUnitKeySet.add(nid)
  for (const nid of dirtyFigureIds) dirtyUnitKeySet.add(nid)
  const dirtyCount = dirtyUnitKeySet.size + pendingDeleteCount
  const dirtyCountRef = useRef(dirtyCount)
  dirtyCountRef.current = dirtyCount
  const canUndo = undoStackRef.current.length > 0 && histVer >= 0
  const canRedo = redoStackRef.current.length > 0 && histVer >= 0

  const canvasRef = useRef<HTMLDivElement | null>(null)
  const warnBtnRef = useRef<HTMLButtonElement | null>(null)
  const pageRefs = useRef<Map<number, HTMLElement>>(new Map())
  const hlTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const maskDownRef = useRef(false)

  const loadPreview = async (
    preserveScroll = false,
    opts?: { forceFresh?: boolean; background?: boolean },
  ): Promise<void> => {
    const seq = ++previewLoadSeqRef.current
    const reqDir = props.dir
    const hasCurrentData = dataRef.current != null && dataDirRef.current === reqDir
    const isBackground = opts?.background === true || (!preserveScroll && hasCurrentData)
    const shouldPreserveScroll = preserveScroll || isBackground
    const forceFresh = opts?.forceFresh === true || (preserveScroll && opts?.background !== true)
    const savedScroll = shouldPreserveScroll ? (canvasRef.current?.scrollTop ?? 0) : 0
    if (forceFresh) {
      invalidateAssemblePreviewCache(reqDir)
    }
    if (!shouldPreserveScroll && !hasCurrentData) {
      setLoading(true)
    } else {
      setRevalidating(true)
    }
    if (!isBackground) setErr('')
    try {
      const res = await fetchAssemblePreviewConditional(reqDir, { forceFresh })
      if (!mountedRef.current || seq !== previewLoadSeqRef.current) return
      const j = res.snapshot.payload
      if (res.status === 'not-modified' && dataRef.current != null && dataDirRef.current === reqDir) {
        // 304 Not Modified：内容未变，零 setData、零重排、零滚动抖动
        return
      }
      if (j.effectiveFormat != null) {
        applyDocFormatIfChanged(j.effectiveFormat)
        if (typeof j.resolvedHeaderText === 'string') setResolvedHeaderText(j.resolvedHeaderText)
        if (typeof j.hasHeaderOverride === 'boolean') setHasHeaderOverride(j.hasHeaderOverride)
        if (typeof j.hasCustomOverrides === 'boolean') setHasCustomFormat(j.hasCustomOverrides)
      } else {
        reloadFormatRef.current?.(false)
      }
      const nextNodeSources = j.nodeSources ?? {}
      const nextNodeSha1s = j.nodeSha1s ?? {}
      const reconciled = reconcileDraftsAfterExternalReload(
        draftsRef.current,
        nextNodeSources,
        activeEditBlockRef.current,
        { nextNodeSha1s },
      )
      projectionCacheRef.current.clear()
      lastEffectiveSpecRef.current = null
      if (!shouldPreserveScroll || reconciled.activeBlockSynced || activeEditBlockRef.current == null) {
        frozenDraftRef.current = null
      }
      if (reconciled.changed) {
        draftsRef.current = reconciled.nextDrafts
        setDrafts(reconciled.nextDrafts)
        setActiveDraftKey((prevKey) => (prevKey !== '' && reconciled.nextDrafts[prevKey] == null ? '' : prevKey))
      }
      if (reconciled.activeBlockSynced) {
        const curActive = activeEditBlockRef.current
        if (curActive != null) {
          const syncedMd = reconciled.activeSyncedMd ?? nextNodeSources[curActive.nodeId]
          if (typeof syncedMd === 'string') {
            const cnt = parseEditableBlocks(syncedMd).length
            if (cnt === 0 || curActive.blockIdx >= cnt) {
              setActiveEditBlock(null)
            }
          }
        }
      }
      const nextNodeStates = j.nodeStates ?? EMPTY_NODE_STATES
      const curPendingTitles = pendingTitlesRef.current
      const pendingTitleKeys = Object.keys(curPendingTitles)
      if (pendingTitleKeys.length > 0) {
        let ptChanged = false
        const nextPendingTitles: Record<string, string> = {}
        for (const nid of pendingTitleKeys) {
          const st = nextNodeStates[nid]
          if (st == null) {
            ptChanged = true
            continue
          }
          const origRaw = st.title ?? ''
          const origClean = stripLeadingHeadingNumber(origRaw).trim() || origRaw.trim()
          if (curPendingTitles[nid] === origClean) {
            ptChanged = true
            continue
          }
          nextPendingTitles[nid] = curPendingTitles[nid]
        }
        if (ptChanged) {
          pendingTitlesRef.current = nextPendingTitles
          setPendingTitles(nextPendingTitles)
        }
      }
      dataDirRef.current = reqDir
      setData({
        spec: j.spec,
        coverPreviewLines: Array.isArray(j.coverPreviewLines) ? j.coverPreviewLines : EMPTY_COVER_LINES,
        tocItems: j.tocItems ?? EMPTY_TOC_ITEMS,
        nodeStates: nextNodeStates,
        nodeSources: nextNodeSources,
        nodeSha1s: nextNodeSha1s,
        unconfirmedCount: j.unconfirmedCount ?? 0,
        warnings: j.warnings ?? [],
      })
      setErr('')
      if (shouldPreserveScroll && savedScroll > 0 && typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(() => {
          if (canvasRef.current != null) canvasRef.current.scrollTop = savedScroll
        })
      }
    } catch (e) {
      if (!mountedRef.current || seq !== previewLoadSeqRef.current) return
      const msg = e instanceof Error ? e.message : String(e)
      if (dataRef.current != null && dataDirRef.current === reqDir && isBackground) {
        props.toast('同步最新预览失败：' + msg)
      } else {
        setErr(msg)
      }
    } finally {
      if (mountedRef.current && seq === previewLoadSeqRef.current) {
        setLoading(false)
        setRevalidating(false)
      }
    }
  }

  const prevPreviewDirRef = useRef(props.dir)
  useEffect(() => {
    const dirChanged = prevPreviewDirRef.current !== props.dir
    prevPreviewDirRef.current = props.dir
    if (dirChanged) {
      prewarmRunSeqRef.current += 1
      lastRenderedPagesRef.current = null
      setAsyncPaginateState({ key: null, result: null, partial: false, progress: 0 })
      const snap = getAssemblePreviewSnapshot(props.dir)
      if (snap != null) {
        dataDirRef.current = props.dir
        setData(previewDataFromPayload(snap.payload))
        if (snap.payload.effectiveFormat != null) applyDocFormatIfChanged(snap.payload.effectiveFormat)
        if (typeof snap.payload.resolvedHeaderText === 'string') setResolvedHeaderText(snap.payload.resolvedHeaderText)
        setHasHeaderOverride(snap.payload.hasHeaderOverride === true)
        setHasCustomFormat(snap.payload.hasCustomOverrides === true)
        setLoading(false)
        void loadPreview(false, { background: true })
      } else {
        dataDirRef.current = ''
        setData(null)
        setLoading(true)
        void loadPreview(false)
      }
      return
    }
    const hasInit = dataRef.current != null && dataDirRef.current === props.dir
    void loadPreview(false, { background: hasInit })
  }, [props.dir])

  const reloadFormatRef = useRef<((force?: boolean) => void) | null>(null)
  const prevExternalRevRef = useRef(props.externalRev ?? 0)
  useEffect(() => {
    const nextRev = props.externalRev ?? 0
    if (nextRev === prevExternalRevRef.current) return
    prevExternalRevRef.current = nextRev
    setMediaRev((r) => Math.max(r + 1, Date.now()))
    invalidateAssemblePreviewCache(props.dir)
    reloadFormatRef.current?.(true)
    void loadPreview(true, { forceFresh: true })
  }, [props.externalRev])

  // 生效格式与格式列表随项目和格式变更广播即时刷新（首开复用 /assemble/preview 首包格式，消除双次分页）
  const prevFormatEffectDirRef = useRef(props.dir)
  useEffect(() => {
    let alive = true
    if (prevFormatEffectDirRef.current !== props.dir) {
      prevFormatEffectDirRef.current = props.dir
      const cachedFmt = getAssemblePreviewSnapshot(props.dir)?.payload.effectiveFormat
      docFormatSigRef.current = cachedFmt != null ? JSON.stringify(cachedFmt) : ''
    }
    headerFormLoadedRef.current = false
    headerFormInflightRef.current = false
    setHeaderFormFields([])
    const loadFormats = (): void => {
      void apiGet<{ ok?: boolean; items?: Array<{ id: string; name: string }> }>(API + '/formats')
        .then((r) => { if (alive && Array.isArray(r.items)) setFormatList(r.items) })
        .catch(() => {})
    }
    const loadFormatMeta = (force = false): void => {
      void apiGet<{
        ok?: boolean
        effectiveFormat?: DocFormatRecord
        resolvedHeaderText?: string
        hasHeaderOverride?: boolean
        hasCustomOverrides?: boolean
      }>(API + '/assemble/format?dialog=' + encodeURIComponent(props.dir))
        .then((r) => {
          if (!alive) return
          if (force) {
            projectionCacheRef.current.clear()
            lastEffectiveSpecRef.current = null
          }
          if (r.effectiveFormat != null) applyDocFormatIfChanged(r.effectiveFormat)
          if (typeof r.resolvedHeaderText === 'string') setResolvedHeaderText(r.resolvedHeaderText)
          setHasHeaderOverride(r.hasHeaderOverride === true)
          setHasCustomFormat(r.hasCustomOverrides === true)
          if (r.effectiveFormat == null) {
            void (force ? loadEffectiveFormat(props.dir, true) : loadEffectiveFormat(props.dir)).then((f) => { if (alive) applyDocFormatIfChanged(f) })
          }
        })
        .catch(() => {
          void (force ? loadEffectiveFormat(props.dir, true) : loadEffectiveFormat(props.dir)).then((f) => { if (alive) applyDocFormatIfChanged(f) })
        })
    }
    reloadFormatRef.current = (force = true): void => {
      loadFormats()
      loadFormatMeta(force)
    }
    loadFormats()
    const onChanged = (): void => {
      clearLayoutMeasureCaches()
      prewarmRunSeqRef.current += 1
      setAsyncPaginateState({ key: null, result: null, partial: false, progress: 0 })
      invalidateAssemblePreviewCache(props.dir)
      loadFormats()
      loadFormatMeta(true)
      void loadPreview(true, { forceFresh: true })
    }
    if (typeof window !== 'undefined') window.addEventListener(FORMAT_CHANGED_EVENT, onChanged)
    return () => {
      alive = false
      reloadFormatRef.current = null
      if (typeof window !== 'undefined') window.removeEventListener(FORMAT_CHANGED_EVENT, onChanged)
    }
  }, [props.dir])

  const switchProjectFormat = async (nextFormatId: string): Promise<void> => {
    if (formatBusy || nextFormatId === '' || nextFormatId === (docFormat?.id ?? '')) return
    setFormatBusy(true)
    try {
      const j = await apiPost<{
        ok?: boolean
        effectiveFormat?: DocFormatRecord
        effectiveFormatName?: string
        resolvedHeaderText?: string
        hasHeaderOverride?: boolean
        hasCustomOverrides?: boolean
        error?: string
      }>(
        API + '/assemble/format',
        { dialog: props.dir, formatId: nextFormatId },
      )
      if (j.ok !== true) {
        props.toast('切换格式失败：' + String(j.error ?? '未知错误'))
        return
      }
      if (j.effectiveFormat != null) {
        clearLayoutMeasureCaches()
        prewarmRunSeqRef.current += 1
        setAsyncPaginateState({ key: null, result: null, partial: false, progress: 0 })
        applyDocFormatIfChanged(j.effectiveFormat)
      }
      if (typeof j.resolvedHeaderText === 'string') setResolvedHeaderText(j.resolvedHeaderText)
      setHasHeaderOverride(j.hasHeaderOverride === true)
      setHasCustomFormat(j.hasCustomOverrides === true)
      invalidateAssemblePreviewCache(props.dir)
      notifyFormatChanged(props.dir)
      props.toast('已切换项目合稿格式：' + String(j.effectiveFormatName ?? nextFormatId))
    } catch (e) {
      props.toast('切换格式失败：' + (e instanceof Error ? e.message : String(e)))
    } finally {
      setFormatBusy(false)
    }
  }

  const requestClosePreview = (): void => {
    if (savingAll) return
    activeEditorFlushRef.current?.()
    flushPendingDraftSync()
    flushEditingTitleSync()
    const delSet = pendingDeleteIdsRef.current
    const hasDirtyTitle = Object.keys(pendingTitlesRef.current).some(
      (nid) => !delSet.has(nid) && pendingTitlesRef.current[nid] !== getOrigCleanNodeTitle(nid),
    )
    const hasDirtyFigure = Object.keys(pendingFigureLayoutsRef.current).some(
      (nid) => !delSet.has(nid) && !sameFigureLayoutState(pendingFigureLayoutsRef.current[nid], getOrigFigureLayout(nid)),
    )
    const hasDirty = delSet.size > 0
      || hasDirtyTitle
      || hasDirtyFigure
      || Object.values(draftsRef.current).some((d) => !d.loading && d.md !== d.origMd && !(d.kind === 'node' && delSet.has(d.nodeId)))
    if (hasDirty || dirtyCount > 0) {
      setCloseGuardOpen(true)
      return
    }
    props.onClose()
  }

  const refreshInlineCoverPreview = async (md: string, renderMode: 'values' | 'placeholder'): Promise<void> => {
    try {
      const j = await apiPost<{ ok?: boolean; lines?: CoverPreviewLineLite[] }>(API + '/cover/preview', {
        dialog: props.dir,
        source: 'project',
        md,
        renderMode,
      })
      if (j.ok === true && Array.isArray(j.lines)) {
        setDrafts((prev) => {
          const cur = prev.__cover__
          if (cur == null || cur.kind !== 'cover') return prev
          return { ...prev, __cover__: { ...cur, lines: j.lines! } }
        })
      }
    } catch { /* ignore */ }
  }

  const updateDraftMd = (key: string, nextMd: string, recordHistory = true, deferCommit = false): void => {
    const cur = draftsRef.current[key]
    if (cur == null || cur.md === nextMd) return
    const effectiveNextMd = (
      cur.kind === 'node'
      && recordHistory === true
      && hasVisiblePreviewBody(cur.md)
      && !hasVisiblePreviewBody(nextMd)
    )
      ? stripOrphanPendingTipsWhenBodyEmpty(nextMd)
      : nextMd
    if (cur.md === effectiveNextMd) return
    let histPushed = false
    if (recordHistory) {
      if (pushSingleHistory(undoStackRef.current, key, cur.md, effectiveNextMd)) {
        redoStackRef.current = []
        histPushed = true
      }
    }
    const nextDraftItem: InlineDraft = { ...cur, md: effectiveNextMd, err: '' }
    draftsRef.current = { ...draftsRef.current, [key]: nextDraftItem }
    setSaveAllErr((prev) => (prev === '' ? prev : ''))
    if (
      deferCommit
      && cur.kind === 'node'
      && activeEditBlockRef.current != null
      && activeEditBlockRef.current.nodeId === key
    ) {
      const frozen = frozenDraftRef.current
      const prevCount = frozen != null && frozen.nodeId === key
        ? frozen.blockCount
        : parseEditableBlocks(cur.md).length
      const nextCount = parseEditableBlocks(effectiveNextMd).length
      if (nextCount === prevCount) {
        pendingDraftSyncKeysRef.current.add(key)
        if (pendingDraftSyncTimerRef.current != null) clearTimeout(pendingDraftSyncTimerRef.current)
        pendingDraftSyncTimerRef.current = setTimeout(() => {
          pendingDraftSyncTimerRef.current = null
          flushPendingDraftSync()
        }, 120)
        return
      }
      // 块数变化（如添加图注/表注、插段、删块）时同步更新 frozenDraftRef，避免紧随其后的 onActiveBlockIndexChange 触发二次重排
      if (frozen != null && frozen.nodeId === key) {
        frozenDraftRef.current = {
          nodeId: key,
          blockIdx: frozen.blockIdx,
          md: effectiveNextMd,
          blockCount: nextCount,
        }
      }
    }
    if (!deferCommit && frozenDraftRef.current?.nodeId === key) {
      frozenDraftRef.current = null
    }
    pendingDraftSyncKeysRef.current.delete(key)
    if (pendingDraftSyncKeysRef.current.size === 0 && pendingDraftSyncTimerRef.current != null) {
      clearTimeout(pendingDraftSyncTimerRef.current)
      pendingDraftSyncTimerRef.current = null
    }
    if (histPushed) setHistVer((v) => v + 1)
    setDrafts((prev) => {
      const item = prev[key]
      if (item == null) return prev
      return { ...prev, [key]: { ...item, md: effectiveNextMd, err: '' } }
    })
    if (cur.kind === 'cover') {
      void refreshInlineCoverPreview(effectiveNextMd, cur.renderMode)
    }
  }

  const performUndo = (): void => {
    activeEditorFlushRef.current?.()
    flushPendingDraftSync()
    flushEditingTitleSync()
    const res = applyHistoryUndo(undoStackRef.current, redoStackRef.current, draftsRef.current)
    if (res == null) return
    const hasTitleChanges = res.appliedTitleChanges != null && res.appliedTitleChanges.length > 0
    const hasFigureChanges = res.appliedFigureLayoutChanges != null && res.appliedFigureLayoutChanges.length > 0
    if (res.appliedKeys.length === 0 && res.nextDeletedIds == null && !hasTitleChanges && !hasFigureChanges) {
      setHistVer((v) => v + 1)
      return
    }
    if (hasTitleChanges) {
      applyTitleChangesFromHistory(res.appliedTitleChanges!)
    }
    if (hasFigureChanges) {
      applyFigureLayoutChangesFromHistory(res.appliedFigureLayoutChanges!)
    }
    if (res.nextDeletedIds != null) {
      const nextDel = new Set(res.nextDeletedIds)
      pendingDeleteIdsRef.current = nextDel
      setPendingDeleteIds(nextDel)
      if (activeEditBlockRef.current != null && nextDel.has(activeEditBlockRef.current.nodeId)) {
        setActiveEditBlock(null)
        setActiveDraftKey('')
      }
    }
    if (res.appliedKeys.length > 0) {
      const appliedSet = new Set(res.appliedKeys)
      const nextDrafts: Record<string, InlineDraft> = { ...res.nextDrafts }
      for (const k of res.appliedKeys) {
        const item = nextDrafts[k]
        if (item != null) nextDrafts[k] = { ...item, err: '' }
      }
      draftsRef.current = nextDrafts
      setDrafts((prev) => {
        const out = { ...prev }
        for (const k of appliedSet) {
          const item = nextDrafts[k]
          if (item != null && out[k] != null) out[k] = item
        }
        return out
      })
      if (res.focusKey !== '') {
        const focusItem = nextDrafts[res.focusKey]
        if (focusItem?.kind === 'node' && focusItem.md.trim() === '') setActiveDraftKey('')
        else setActiveDraftKey(res.focusKey)
      }
      if (activeEditBlockRef.current != null && appliedSet.has(activeEditBlockRef.current.nodeId)) {
        const nd = nextDrafts[activeEditBlockRef.current.nodeId]
        const cnt = nd?.kind === 'node' ? parseEditableBlocks(nd.md).length : 0
        if (nd?.kind === 'node' && nd.md.trim() === '') {
          setActiveEditBlock(null)
          setActiveDraftKey('')
        } else if (activeEditBlockRef.current.blockIdx >= cnt) {
          setActiveEditBlock(null)
        }
      }
      for (const ch of res.entry.changes) {
        const item = nextDrafts[ch.key]
        if (item?.kind === 'cover') void refreshInlineCoverPreview(ch.beforeMd, item.renderMode)
      }
    }
    frozenDraftRef.current = null
    setSaveAllErr((prev) => (prev === '' ? prev : ''))
    setHistVer((v) => v + 1)
  }

  const performRedo = (): void => {
    activeEditorFlushRef.current?.()
    flushPendingDraftSync()
    flushEditingTitleSync()
    const res = applyHistoryRedo(undoStackRef.current, redoStackRef.current, draftsRef.current)
    if (res == null) return
    const hasTitleChanges = res.appliedTitleChanges != null && res.appliedTitleChanges.length > 0
    const hasFigureChanges = res.appliedFigureLayoutChanges != null && res.appliedFigureLayoutChanges.length > 0
    if (res.appliedKeys.length === 0 && res.nextDeletedIds == null && !hasTitleChanges && !hasFigureChanges) {
      setHistVer((v) => v + 1)
      return
    }
    if (hasTitleChanges) {
      applyTitleChangesFromHistory(res.appliedTitleChanges!)
    }
    if (hasFigureChanges) {
      applyFigureLayoutChangesFromHistory(res.appliedFigureLayoutChanges!)
    }
    if (res.nextDeletedIds != null) {
      const nextDel = new Set(res.nextDeletedIds)
      pendingDeleteIdsRef.current = nextDel
      setPendingDeleteIds(nextDel)
      if (activeEditBlockRef.current != null && nextDel.has(activeEditBlockRef.current.nodeId)) {
        setActiveEditBlock(null)
        setActiveDraftKey('')
      }
    }
    if (res.appliedKeys.length > 0) {
      const appliedSet = new Set(res.appliedKeys)
      const nextDrafts: Record<string, InlineDraft> = { ...res.nextDrafts }
      for (const k of res.appliedKeys) {
        const item = nextDrafts[k]
        if (item != null) nextDrafts[k] = { ...item, err: '' }
      }
      draftsRef.current = nextDrafts
      setDrafts((prev) => {
        const out = { ...prev }
        for (const k of appliedSet) {
          const item = nextDrafts[k]
          if (item != null && out[k] != null) out[k] = item
        }
        return out
      })
      if (res.focusKey !== '') {
        const focusItem = nextDrafts[res.focusKey]
        if (focusItem?.kind === 'node' && focusItem.md.trim() === '') setActiveDraftKey('')
        else setActiveDraftKey(res.focusKey)
      }
      if (activeEditBlockRef.current != null && appliedSet.has(activeEditBlockRef.current.nodeId)) {
        const nd = nextDrafts[activeEditBlockRef.current.nodeId]
        const cnt = nd?.kind === 'node' ? parseEditableBlocks(nd.md).length : 0
        if (nd?.kind === 'node' && nd.md.trim() === '') {
          setActiveEditBlock(null)
          setActiveDraftKey('')
        } else if (activeEditBlockRef.current.blockIdx >= cnt) {
          setActiveEditBlock(null)
        }
      }
      for (const ch of res.entry.changes) {
        const item = nextDrafts[ch.key]
        if (item?.kind === 'cover') void refreshInlineCoverPreview(ch.afterMd, item.renderMode)
      }
    }
    frozenDraftRef.current = null
    setSaveAllErr((prev) => (prev === '' ? prev : ''))
    setHistVer((v) => v + 1)
  }

  const undoPendingDeletes = (): void => {
    if (pendingDeleteIdsRef.current.size === 0) return
    const before = [...pendingDeleteIdsRef.current]
    pushBatchHistory(undoStackRef.current, [], '恢复待删除章/节点', Date.now(), 200, { before, after: [] })
    redoStackRef.current = []
    pendingDeleteIdsRef.current = new Set()
    setPendingDeleteIds(new Set())
    setSaveDeleteGuard(null)
    setSaveAllErr((prev) => (prev === '' ? prev : ''))
    setHistVer((v) => v + 1)
    props.toast('已恢复待删除章/节点（其他正文修改已保留）')
  }

  const dismissErrorBar = (): void => {
    setSaveAllErr('')
    setConflictDraftKeys([])
    if (activeDraft != null && activeDraft.err !== '') {
      const k = activeDraft.key
      const cur = draftsRef.current[k]
      if (cur != null) {
        draftsRef.current = { ...draftsRef.current, [k]: { ...cur, err: '' } }
      }
      setDrafts((prev) => {
        const item = prev[k]
        if (item == null || item.err === '') return prev
        return { ...prev, [k]: { ...item, err: '' } }
      })
    }
  }

  const openReqSeqRef = useRef(0)
  const pendingInlineScrollRef = useRef<{
    nodeId: string
    scrollTop: number
    origClientY: number
    query: string
    tableHint?: FocusTableHint | null
    capturedAtMs?: number
  } | null>(null)
  const pendingExitScrollRef = useRef<ExitScrollAnchor | null>(null)
  const pendingViewportAnchorRef = useRef<PendingViewportAnchorEntry | null>(null)
  const anchorLockSuppressUntilRef = useRef(0)
  const inlineScrollCancelGenRef = useRef(0)
  const activeBlockHostPageIdxRef = useRef(-1)
  const pendingFollowHostPageRef = useRef<{
    nodeId: string
    blockIdx: number
    prevPageIdx: number
    cancelGen: number
    capturedAtMs: number
  } | null>(null)

  const clearAllPendingScrollAnchors = (): void => {
    pendingViewportAnchorRef.current = null
    pendingInlineScrollRef.current = null
    pendingExitScrollRef.current = null
    pendingFollowHostPageRef.current = null
    anchorLockSuppressUntilRef.current = 0
    inlineScrollCancelGenRef.current += 1
  }

  const captureViewportAnchor = (
    reason: ViewportAnchorReason,
    opts?: { preferredPageNum?: number; nodeId?: string; keepMs?: number; preserveExisting?: boolean },
  ): void => {
    const existing = pendingViewportAnchorRef.current
    if (opts?.preserveExisting === true && existing != null && (existing.keepUntilMs === 0 || Date.now() <= existing.keepUntilMs)) return
    const entry = captureCanvasViewportAnchorEntry(canvasRef.current, virtualLayoutRef.current, canvasScrollStateRef.current.viewportHeight, activeEditBlockRef.current, reason, opts)
    if (entry != null) pendingViewportAnchorRef.current = entry
  }

  const captureExitAnchor = (preferredNodeId?: string): void => {
    const exitAnchor = captureDomExitAnchor(canvasRef.current, { preferredNodeId: preferredNodeId ?? activeDraftKey, activeEditBlock: activeEditBlockRef.current, fallbackPageNum: curPageRef.current })
    if (exitAnchor != null) pendingExitScrollRef.current = exitAnchor
  }

  const setTocOpenAnchored = (value: boolean | ((prev: boolean) => boolean)): void => {
    if (!tocDrawerMode) captureViewportAnchor('toc', { keepMs: 280 })
    setTocOpen(value)
  }
  const setFullscreenAnchored = (value: boolean | ((prev: boolean) => boolean)): void => {
    captureViewportAnchor('fullscreen', { keepMs: 320 })
    setFullscreen(value)
  }
  const setZoomAnchored = (value: number | ((prev: number) => number)): void => {
    if (pendingPinchScrollRef.current == null) captureViewportAnchor('zoom', { preserveExisting: true })
    setZoom(value)
  }

  const exitActiveBlockEdit = (): void => {
    activeEditorFlushRef.current?.()
    flushPendingDraftSync()
    frozenDraftRef.current = null
    setActiveEditBlock(null)
    setActiveDraftKey('')
  }

  /** 打开或执行查找前同步刷出当前单块 DOM 并解除单块冻结态，确保刚编辑的文字立刻投影至 pages 并可高亮（不抢查找框焦点） */
  const prepareForPreviewFind = (): void => {
    if (activeEditBlockRef.current != null) {
      exitActiveBlockEdit()
      return
    }
    activeEditorFlushRef.current?.()
    flushPendingDraftSync()
    if (frozenDraftRef.current != null) {
      frozenDraftRef.current = null
    }
  }

  // 切入审阅修订留痕模式时，自动退出单块聚焦并解冻分页，确保留痕差异即时渲染
  useEffect(() => {
    if (reviewMode && reviewDisplay === 'markup' && activeEditBlockRef.current != null) {
      exitActiveBlockEdit()
    }
  }, [reviewMode, reviewDisplay])

  // 移动端原地直编激活或软键盘尺寸变化时，触发全局安全带滚动对齐，确保当前直编段落与光标行稳居键盘上方
  useEffect(() => {
    if (viewMode !== 'edit' || activeEditBlock == null) return
    nudgeMobileKeyboardAlignment()
    return subscribeMobileKeyboard((snap) => {
      if (snap.open) nudgeMobileKeyboardAlignment()
    })
  }, [viewMode, activeEditBlock?.nodeId, activeEditBlock?.blockIdx, activeEditBlock?.seq])

  // 退出编辑态或切入审阅留痕对比态时清理可删除选区胶囊、图节点选中并刷出标题编辑态，严禁在只读/留痕态残留删除按钮或未提交标题框
  useEffect(() => {
    if (viewMode !== 'edit' || (reviewMode && reviewDisplay === 'markup')) {
      flushEditingTitleSync()
      setSelectedFigureId('')
      setSelBar((prev) => (prev != null && (prev.deleteTargets.length > 0 || (prev.plannedDeleteTotal ?? 0) > 0) ? null : prev))
    }
  }, [viewMode, reviewMode, reviewDisplay])

  /** 0ms 同步初始化节点草稿（直接复用预览接口预载的 data.nodeSources，无网络等待与塌缩闪动） */
  const { activateEmptySection, activateSingleBlock, clearSelectionTracking, convertEmptyDraftsToDelete, discardAllDrafts, ensureNodeDraftSync, executeSaveAllDrafts, forceSaveConflictDrafts, openInlineCover, openInlineNode, reloadConflictDrafts, requestSaveAllDrafts, snapshotSelectionForNode } = buildAssemblePreviewActionsPart1({ activeDraftKey, activeEditBlockRef, activeEditorFlushRef, canvasRef, captureExitAnchor, conflictDraftKeysRef, data, dataRef, draftsRef, editingTitleRef, flushEditingTitleSync, flushPendingDraftSync, frozenDraftRef, getOrigCleanNodeTitle, getOrigFigureLayout, headerFormLoadedRef, lastSaveNoteRef, lastSelectionRef, loadPreview, openReqSeqRef, pendingDeleteIdsRef, pendingDraftSyncKeysRef, pendingDraftSyncTimerRef, pendingFigureLayoutsRef, pendingInlineScrollRef, pendingTitlesRef, props, redoStackRef, savingAll, selHideTimerRef, setActiveDraftKey, setActiveEditBlock, setCloseGuardOpen, setConflictDraftKeys, setDrafts, setEditingTitle, setHeaderFormFields, setHistVer, setLoadingInlineNodeId, setPendingDeleteIds, setPendingFigureLayouts, setPendingTitles, setSaveAllErr, setSaveDeleteGuard, setSaveNoteModal, setSavingAll, setSelBar, setSelectedFigureId, setViewMode, undoStackRef, updateDraftMd })

  const getNodeBlocksForPreview = (nid: string) => {
    const d = draftsRef.current[nid]
    if (d != null && d.kind === 'node' && !d.loading) return parseEditableBlocks(d.md)
    const src = dataRef.current?.nodeSources?.[nid]
    return typeof src === 'string' ? parseEditableBlocks(src) : null
  }

  const readLiveMdForPreview = (nid: string): string => {
    const d = draftsRef.current[nid]
    if (d != null && d.kind === 'node' && !d.loading) return d.md
    const src = dataRef.current?.nodeSources?.[nid]
    return typeof src === 'string' ? src : ''
  }

  const deletePreviewSelection = async (resolved: PreviewSelectionWithNodes): Promise<boolean> => {
    if (!canEditDeleteNow()) return false
    const { targets, headingHits, nonTextNodeIds, crossNode } = resolved
    if (targets.length === 0 && headingHits.length === 0 && nonTextNodeIds.length === 0) return false
    const nodeStates = dataRef.current?.nodeStates ?? {}
    const curActive = activeEditBlockRef.current
    const touchedIds = new Set<string>([
      ...targets.map((t) => t.nodeId),
      ...headingHits.map((h) => h.nodeId),
      ...nonTextNodeIds,
    ])
    if (curActive != null && touchedIds.has(curActive.nodeId)) {
      activeEditorFlushRef.current?.()
      flushPendingDraftSync()
      frozenDraftRef.current = null
      setActiveEditBlock(null)
      setActiveDraftKey('')
    }

    const inputs: Array<{ nodeId: string; md: string; spec: PreviewSelectionWithNodes['targets'][number]['spec'] }> = []
    for (const t of targets) {
      const st = nodeStates[t.nodeId]
      if (st == null || !st.isText) continue
      let draft = ensureNodeDraftSync(t.nodeId)
      if (draft == null && st.hasOutput) {
        try {
          const j = await apiGet<{ ok?: boolean; text?: string; sha1?: string }>(
            API + '/artifact?dialog=' + encodeURIComponent(props.dir) + '&unit=' + encodeURIComponent(t.nodeId) + '&full=1',
          )
          if (j.ok === true && typeof j.text === 'string') {
            const ready: NodeDraft = {
              kind: 'node', key: t.nodeId, nodeId: t.nodeId, title: pendingTitlesRef.current[t.nodeId] ?? st.title, headingNum: st.headingNum,
              md: j.text, origMd: j.text,
              ...(typeof j.sha1 === 'string' ? { baseSha1: j.sha1 } : {}),
              note: '', focusQuery: '', focusTableHint: null, focusSeq: 0,
              loading: false, err: '', imgBusy: false, tblEdit: null, insertTableTarget: null,
            }
            draftsRef.current = { ...draftsRef.current, [t.nodeId]: ready }
            setDrafts((prev) => (prev[t.nodeId] != null ? prev : { ...prev, [t.nodeId]: ready }))
            draft = ready
          }
        } catch { /* ignore */ }
      }
      if (draft == null) continue
      inputs.push({ nodeId: t.nodeId, md: draft.md, spec: t.spec })
    }

    const applied = inputs.length > 0 ? applyMultiNodeSelectionDeletes(inputs, { stripOrphanPendingTips: true }) : []
    const plan = planPreviewSelectionDelete({
      textDeletes: applied,
      headingHits,
      nonTextNodeIds,
      nodeStates,
      pendingDeleteIds: pendingDeleteIdsRef.current,
      hasBodyContent: (nid) => resolvePreviewNodeHasBody(nid, nodeStates, draftsRef.current, dataRef.current?.nodeSources),
      crossNode,
    })

    if (plan.textChanges.length === 0 && plan.deleteNodeIds.length === 0) {
      if (plan.preservedModules.length > 0) {
        props.toast('已保留章外壳（章下仍有未选中小节或隐藏表单/过程节点）')
      }
      return false
    }

    if (typeof window !== 'undefined') {
      try { window.getSelection?.()?.removeAllRanges() } catch { /* ignore */ }
    }
    clearSelectionTracking()

    const emptiedNodeIds = new Set(
      plan.textChanges.filter((a) => a.afterMd.trim() === '').map((a) => a.nodeId),
    )
    if (
      (activeDraftKey !== '' && (emptiedNodeIds.has(activeDraftKey) || plan.deleteNodeIds.includes(activeDraftKey)))
      || (activeEditBlockRef.current != null && (emptiedNodeIds.has(activeEditBlockRef.current.nodeId) || plan.deleteNodeIds.includes(activeEditBlockRef.current.nodeId)))
    ) {
      frozenDraftRef.current = null
      setActiveEditBlock(null)
      setActiveDraftKey('')
    }

    if (plan.deleteNodeIds.length > 0) {
      const beforeDel = [...pendingDeleteIdsRef.current]
      const nextDel = new Set<string>(beforeDel)
      for (const id of plan.deleteNodeIds) nextDel.add(id)
      const changes: HistoryChange[] = plan.textChanges.map((a) => ({
        key: a.nodeId, beforeMd: a.beforeMd, afterMd: a.afterMd,
      }))
      pushBatchHistory(undoStackRef.current, changes, '删除选中章/节点', Date.now(), 200, {
        before: beforeDel,
        after: [...nextDel],
      })
      redoStackRef.current = []
      pendingDeleteIdsRef.current = nextDel
      setPendingDeleteIds(nextDel)
      for (const a of plan.textChanges) updateDraftMd(a.nodeId, a.afterMd, false)
      setHistVer((v) => v + 1)
      const addedSum = summarizePendingDeleteTree(plan.deleteNodeIds, nodeStates, dataRef.current?.tocItems ?? [])
      props.toast(formatSelectionDeleteToast(addedSum, plan.preservedModules, plan.emptiedWithoutHeadingNodeIds.length))
      return true
    }

    if (plan.textChanges.length === 1) {
      updateDraftMd(plan.textChanges[0].nodeId, plan.textChanges[0].afterMd, true)
      props.toast(
        plan.emptiedWithoutHeadingNodeIds.length > 0
          ? '正文已清空；可直接保存为空白待写节，或连同节标题选中删除整节'
          : '已删除选中内容',
      )
    } else {
      const changes: HistoryChange[] = plan.textChanges.map((a) => ({
        key: a.nodeId, beforeMd: a.beforeMd, afterMd: a.afterMd,
      }))
      pushBatchHistory(undoStackRef.current, changes, '删除跨章节选中内容')
      redoStackRef.current = []
      setHistVer((v) => v + 1)
      for (const a of plan.textChanges) updateDraftMd(a.nodeId, a.afterMd, false)
      props.toast(
        plan.emptiedWithoutHeadingNodeIds.length > 0
          ? '已删除 ' + String(plan.textChanges.length) + ' 节选中正文（如需整节删除，请连同节标题一起选中）'
          : '已删除 ' + String(plan.textChanges.length) + ' 个章节中的选中内容（章节标题已保留）',
      )
    }
    return true
  }
  const deletePreviewSelectionRef = useRef(deletePreviewSelection)
  deletePreviewSelectionRef.current = deletePreviewSelection

  // 监听预览画布选区变化：浏览态维持单节润色/批注；编辑态额外支持单节跨块、从内联块拖出及跨多章节正文选区删除
  useEffect(() => {
    if (typeof document === 'undefined') return
    const onSelectionChange = (): void => {
      if (polishPanelRef.current != null) return
      const canvas = canvasRef.current
      if (canvas == null) return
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
      const rawText = sel.toString().trim()
      const anchorNode = sel.anchorNode
      const focusNode = sel.focusNode
      const anchorEl = anchorNode != null
        ? (anchorNode.nodeType === 1 ? (anchorNode as HTMLElement) : anchorNode.parentElement)
        : null
      const focusEl = focusNode != null
        ? (focusNode.nodeType === 1 ? (focusNode as HTMLElement) : focusNode.parentElement)
        : null
      const anchorInCanvas = anchorEl != null && canvas.contains(anchorEl)
      const focusInCanvas = focusEl != null && canvas.contains(focusEl)
      if (!anchorInCanvas && !focusInCanvas) {
        setSelBar(null)
        return
      }
      if (anchorEl != null && anchorEl.closest('.sw-ap-ctx, .sw-ap-polish, .sw-sel-ribbon, .sw-ap-node-bar, .sw-ap-findbar') != null) return
      // 若起止点都在同一个内嵌块编辑器（.sw-be）内部，由 blockeditor.ts 自行维护底部胶囊，避免双胶囊叠加
      const anchorBe = anchorEl?.closest('.sw-be') ?? null
      const focusBe = focusEl?.closest('.sw-be') ?? null
      if (anchorBe != null && focusBe != null && anchorBe === focusBe) {
        setSelBar(null)
        return
      }
      const allowEditDelete = canEditDeleteNow()
      if (!allowEditDelete && (anchorBe != null || focusBe != null)) {
        setSelBar(null)
        return
      }

      if (allowEditDelete) {
        const resolved = resolvePreviewSelectionWithNodes(canvas, sel.getRangeAt(0), activeEditBlockRef.current, {
          isTextNode: (nid) => dataRef.current?.nodeStates[nid]?.isText === true,
          getNodeBlocks: getNodeBlocksForPreview,
        })
        const hasStruct = resolved.headingHits.length > 0 || resolved.nonTextNodeIds.length > 0
        const effectiveTargets = resolved.targets.length === 1 && resolved.targets[0].isInsideSingleEditable && !hasStruct
          ? []
          : resolved.targets
        const nodeStates = dataRef.current?.nodeStates ?? {}
        const simApplied = effectiveTargets.length > 0
          ? applyMultiNodeSelectionDeletes(effectiveTargets.map((t) => ({ nodeId: t.nodeId, md: readLiveMdForPreview(t.nodeId), spec: t.spec })), { stripOrphanPendingTips: true })
          : []
        const simPlan = planPreviewSelectionDelete({
          textDeletes: simApplied,
          headingHits: resolved.headingHits,
          nonTextNodeIds: resolved.nonTextNodeIds,
          nodeStates,
          pendingDeleteIds: pendingDeleteIdsRef.current,
          hasBodyContent: (nid) => resolvePreviewNodeHasBody(nid, nodeStates, draftsRef.current, dataRef.current?.nodeSources),
          crossNode: resolved.crossNode,
        })
        const delSum = summarizePendingDeleteTree(simPlan.deleteNodeIds, nodeStates, dataRef.current?.tocItems ?? [])
        if (effectiveTargets.length > 0 || delSum.totalCount > 0) {
          const totalBlocks = effectiveTargets.reduce((sum, t) => sum + t.blockCount, 0)
          const touchedNodeSet = new Set<string>(effectiveTargets.map((t) => t.nodeId))
          for (const it of delSum.items) touchedNodeSet.add(it.id)
          const nodeCount = touchedNodeSet.size
          const isSingleNodePureText = (() => {
            if (delSum.totalCount > 0 || hasStruct || effectiveTargets.length !== 1 || rawText === '' || anchorBe != null || focusBe != null) return false
            const t = effectiveTargets[0]
            const blks = getNodeBlocksForPreview(t.nodeId)
            if (blks == null) return t.blockCount === 1
            for (let bi = t.spec.startIdx; bi <= t.spec.endIdx; bi += 1) {
              const bk = blks[bi]
              if (bk == null || (bk.kind !== 'paragraph' && bk.kind !== 'heading' && bk.kind !== 'caption')) {
                return false
              }
            }
            return true
          })()
          if (selHideTimerRef.current != null) {
            clearTimeout(selHideTimerRef.current)
            selHideTimerRef.current = null
          }
          const primaryNodeId = effectiveTargets[0]?.nodeId ?? resolved.headingHits[0]?.nodeId ?? resolved.nonTextNodeIds[0] ?? ''
          if (isSingleNodePureText) {
            lastSelectionRef.current = { text: rawText, scopeId: primaryNodeId, at: Date.now() }
          }
          const nextBar: PreviewSelBarState = {
            nodeId: primaryNodeId,
            text: rawText,
            deleteTargets: effectiveTargets,
            headingHits: resolved.headingHits,
            nonTextNodeIds: resolved.nonTextNodeIds,
            crossNode: resolved.crossNode,
            plannedDeleteModules: delSum.moduleCount,
            plannedDeleteNodes: delSum.nodeCount + delSum.figureCount,
            plannedDeleteTotal: delSum.totalCount,
            totalBlocks,
            nodeCount,
            canPolishOrComment: isSingleNodePureText,
          }
          setSelBar((prev) => (
            prev != null
            && prev.nodeId === nextBar.nodeId
            && prev.text === nextBar.text
            && prev.totalBlocks === nextBar.totalBlocks
            && prev.nodeCount === nextBar.nodeCount
            && prev.canPolishOrComment === nextBar.canPolishOrComment
            && prev.plannedDeleteModules === nextBar.plannedDeleteModules
            && prev.plannedDeleteNodes === nextBar.plannedDeleteNodes
            && prev.plannedDeleteTotal === nextBar.plannedDeleteTotal
            && (prev.headingHits?.length ?? 0) === (nextBar.headingHits?.length ?? 0)
            && (prev.nonTextNodeIds?.length ?? 0) === (nextBar.nonTextNodeIds?.length ?? 0)
            && prev.deleteTargets.length === nextBar.deleteTargets.length
            && prev.deleteTargets.every((x, i) => (
              x.nodeId === nextBar.deleteTargets[i].nodeId
              && x.spec.startIdx === nextBar.deleteTargets[i].spec.startIdx
              && x.spec.endIdx === nextBar.deleteTargets[i].spec.endIdx
              && x.spec.startOffset === nextBar.deleteTargets[i].spec.startOffset
              && x.spec.endOffset === nextBar.deleteTargets[i].spec.endOffset
              && x.spec.wholeStart === nextBar.deleteTargets[i].spec.wholeStart
              && x.spec.wholeEnd === nextBar.deleteTargets[i].spec.wholeEnd
            ))
              ? prev
              : nextBar
          ))
          return
        }
      }

      // 浏览模式或未命中可删正文块（如表格单格内划选/章节大标题）：仅缓存选区供右键「复制选中文字 / 添加批注」与审阅条使用
      if (rawText === '' || anchorEl == null || anchorBe != null || focusBe != null) {
        setSelBar(null)
        return
      }
      const host = anchorEl.closest<HTMLElement>('[data-node-id]')
      const focusHost = focusEl?.closest<HTMLElement>('[data-node-id]') ?? host
      if (host == null || !canvas.contains(host)) {
        setSelBar(null)
        return
      }
      const nodeId = host.getAttribute('data-node-id') ?? ''
      const focusNodeId = focusHost?.getAttribute('data-node-id') ?? nodeId
      if (nodeId === '' || nodeId === '__cover__' || focusNodeId !== nodeId) {
        setSelBar(null)
        return
      }
      const st = dataRef.current?.nodeStates[nodeId]
      if (st == null || !st.isText) {
        setSelBar(null)
        return
      }
      if (selHideTimerRef.current != null) {
        clearTimeout(selHideTimerRef.current)
        selHideTimerRef.current = null
      }
      lastSelectionRef.current = { text: rawText, scopeId: nodeId, at: Date.now() }
      if (!allowEditDelete && !reviewModeRef.current) {
        setSelBar(null)
        return
      }
      setSelBar((prev) => (
        prev != null
        && prev.nodeId === nodeId
        && prev.text === rawText
        && prev.deleteTargets.length === 0
        && prev.canPolishOrComment
          ? prev
          : { nodeId, text: rawText, deleteTargets: [], totalBlocks: 0, nodeCount: 0, canPolishOrComment: true }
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

  // 切换行内编辑节点时清理外部选区追踪
  useEffect(() => {
    clearSelectionTracking()
  }, [activeDraftKey])

  const pagesRef = useRef<SimPage[]>([])
  const docBasePaperSizeRef = useRef<DocPaperSize>('A4')
  const docBaseOrientationRef = useRef<DocPageOrientation>('portrait')
  const repackPagesWithPatchesRef = useRef<((patches: readonly NodeMdPatch[], hints?: { stopAfterBodyPageCount?: number }) => SimPage[] | null) | null>(null)

  const { applyPolishResult, applyStaticCtxDirective, handleInlineUploadImage, insertDirectiveForEditingTitle, insertPageGapDirective, modifyPageBreakDirective, openPolishPanel, toggleSinglePageSetup } = buildAssemblePreviewActionsPart2({ activeDraftKey, activeEditorFlushRef, capturePageSetupAnchor: (pageNum, nodeId) => captureViewportAnchor('pagesetup', { preferredPageNum: pageNum, nodeId }), clearSelectionTracking, data, dataRef, docBaseOrientationRef, docBasePaperSizeRef, draftsRef, editingTitle, editingTitleRef, ensureNodeDraftSync, flushEditingTitleSync, flushPendingDraftSync, frozenDraftRef, pagesRef, polishPanel, props, redoStackRef, repackPagesWithPatchesRef, setActiveDraftKey, setActiveEditBlock, setCtxMenu, setDrafts, setHistVer, setPolishPanel, setTouchedGapPage, setViewMode, undoStackRef, updateDraftMd })

  const origSpansByNodeId = useMemo<Map<string, DocPreviewBlock[]>>(() => {
    const map = new Map<string, DocPreviewBlock[]>()
    const srcBlocks = data?.spec.blocks
    if (srcBlocks == null) return map
    for (let k = 0; k < srcBlocks.length; k += 1) {
      const b = srcBlocks[k]
      const bNid = b.sourceNodeId
      if (bNid == null || bNid === '') continue
      let list = map.get(bNid)
      if (list == null) {
        list = []
        map.set(bNid, list)
      }
      list.push(b)
    }
    return map
  }, [data?.spec])

  const baseEffectiveSpec = useMemo<DocPreviewSpec | null>(() => {
    if (data == null) return null
    const sources = data.nodeSources ?? {}
    const hasSources = Object.keys(sources).length > 0
    const hasPendingTitles = Object.keys(pendingTitles).length > 0
    const hasPendingFigures = Object.keys(pendingFigureLayouts).length > 0
    const readyDrafts = new Map<string, NodeDraft>()
    for (const d of Object.values(drafts)) {
      if (d.kind === 'node' && !d.loading) {
        readyDrafts.set(d.nodeId, d)
      }
    }
    if (!hasSources && readyDrafts.size === 0 && !hasPendingTitles && !hasPendingFigures) return data.spec

    const nextBlocks: DocPreviewBlock[] = []
    const srcBlocks = data.spec.blocks
    const lastBlockIdxByNodeId = new Map<string, number>()
    for (let k = 0; k < srcBlocks.length; k += 1) {
      const bNid = srcBlocks[k].sourceNodeId
      if (bNid != null && bNid !== '') lastBlockIdxByNodeId.set(bNid, k)
    }
    const projectedEntries: Array<[string, DocPreviewBlock[]]> = []
    let i = 0
    while (i < srcBlocks.length) {
      const blk = srcBlocks[i]
      const nid = blk.sourceNodeId ?? ''
      const draftItem = nid !== '' ? readyDrafts.get(nid) : undefined
      const preloadedMd = nid !== '' && typeof sources[nid] === 'string' ? sources[nid] : null
      if (nid !== '' && (draftItem != null || preloadedMd != null)) {
        const span: DocPreviewBlock[] = []
        while (i < srcBlocks.length && srcBlocks[i].sourceNodeId === nid) {
          span.push(srcBlocks[i])
          i += 1
        }
        const liveMd = draftItem != null ? draftItem.md : preloadedMd!
        const baselineMd = preloadedMd ?? draftItem?.origMd ?? null
        let projMd = liveMd
        const frozen = frozenDraftRef.current
        if (
          activeEditBlock != null
          && activeEditBlock.nodeId === nid
          && frozen != null
          && frozen.nodeId === nid
        ) {
          if (liveMd === frozen.md) {
            projMd = frozen.md
          } else {
            const nextCount = parseEditableBlocks(liveMd).length
            if (nextCount === frozen.blockCount) {
              // 单块持续打字且块数未变：冻结分页骨架，消除敲字闪跳与全量重排开销
              projMd = frozen.md
            } else {
              // 块数变化（插段/删块/合并/插入分节符）：立即解冻并平滑重排
              frozenDraftRef.current = {
                nodeId: nid,
                blockIdx: activeEditBlock.blockIdx,
                md: liveMd,
                blockCount: nextCount,
              }
              projMd = liveMd
            }
          }
        }
        const hasModifiedDraft = draftItem != null && (baselineMd == null || projMd !== baselineMd)
        if (!shouldProjectNodeInPreview({
          nodeId: nid,
          hasModifiedDraft,
          rawMd: projMd,
        })) {
          nextBlocks.push(...span)
          continue
        }
        // docgen 已将前导控制块越过纯容器父模块标题提升到前方时，该控制块与主体 span 被父模块标题隔开；
        // 主体 span 重投影时会按最新 liveMd 重建所有前导控制块并由 paginateDocPreview 重新提升，此处跳过纯控制前置片段避免重复投影整节。
        const isHoistedCtrlOnlySpan = span.every((b) => b.kind === 'pagebreak' || b.kind === 'orientation')
          && (lastBlockIdxByNodeId.get(nid) ?? -1) >= i
        if (isHoistedCtrlOnlySpan) continue
        const cached = projectionCacheRef.current.get(nid)
        let projected: DocPreviewBlock[]
        if (cached != null && cached.md === projMd && cached.origFirst === span[0]) {
          projected = cached.blocks
        } else {
          const title = pendingTitles[nid] ?? draftItem?.title ?? data.nodeStates[nid]?.title ?? (span[0]?.sourceTitle ?? '')
          projected = projectNodeMdToPreviewBlocks(nid, title, projMd, span, parseTableMerges)
          projectionCacheRef.current.set(nid, { md: projMd, origFirst: span[0], blocks: projected })
        }
        projectedEntries.push([nid, projected])
        nextBlocks.push(...projected)
        continue
      }
      nextBlocks.push(blk)
      i += 1
    }
    if (projectedEntries.length === 0 && !hasPendingTitles && !hasPendingFigures) {
      return data.spec
    }
    const finalBlocks = hasPendingTitles || hasPendingFigures
      ? nextBlocks.map((b) => {
        if (
          hasPendingTitles
          && b.kind === 'heading'
          && b.anchorId == null
          && b.sourceNodeId != null
          && pendingTitles[b.sourceNodeId] != null
        ) {
          return { ...b, text: pendingTitles[b.sourceNodeId], sourceTitle: pendingTitles[b.sourceNodeId] }
        }
        if (
          hasPendingFigures
          && b.kind === 'image'
          && b.sourceBlockIdx == null
          && b.sourceNodeId != null
          && pendingFigureLayouts[b.sourceNodeId] != null
        ) {
          const lay = pendingFigureLayouts[b.sourceNodeId]
          const nextImg = { ...b }
          if (lay.width != null && lay.width > 0) nextImg.width = lay.width
          else delete nextImg.width
          if (lay.align != null) nextImg.align = lay.align
          else delete nextImg.align
          if (lay.rotate === 90 || lay.rotate === 180 || lay.rotate === 270) nextImg.rotate = lay.rotate
          else delete nextImg.rotate
          return nextImg
        }
        return b
      })
      : nextBlocks
    const prevEff = lastEffectiveSpecRef.current
    if (
      prevEff != null
      && prevEff.baseSpec === data.spec
      && prevEff.pendingTitles === pendingTitles
      && prevEff.pendingFigureLayouts === pendingFigureLayouts
      && prevEff.blockCount === finalBlocks.length
      && prevEff.projectedEntries.length === projectedEntries.length
    ) {
      let same = true
      for (let k = 0; k < projectedEntries.length; k += 1) {
        if (
          projectedEntries[k][0] !== prevEff.projectedEntries[k][0]
          || projectedEntries[k][1] !== prevEff.projectedEntries[k][1]
        ) {
          same = false
          break
        }
      }
      if (same) return prevEff.spec
    }
    const builtSpec: DocPreviewSpec = { ...data.spec, blocks: finalBlocks }
    lastEffectiveSpecRef.current = {
      baseSpec: data.spec,
      pendingTitles,
      pendingFigureLayouts,
      projectedEntries,
      blockCount: finalBlocks.length,
      spec: builtSpec,
    }
    return builtSpec
  }, [data, drafts, activeEditBlock, pendingTitles, pendingFigureLayouts])

  const filteredPreviewView = useMemo(
    () => (data == null || baseEffectiveSpec == null
      ? null
      : buildFilteredPreviewView(baseEffectiveSpec, data.tocItems, data.nodeStates, pendingDeleteIds)),
    [data, baseEffectiveSpec, pendingDeleteIds],
  )
  const effectiveSpec = filteredPreviewView?.spec ?? baseEffectiveSpec
  const rawEffectiveTocItems = filteredPreviewView?.tocItems ?? (data?.tocItems ?? [])
  const effectiveTocItems = useMemo(() => {
    if (Object.keys(pendingTitles).length === 0) return rawEffectiveTocItems
    return rawEffectiveTocItems.map((it) => (
      !it.isSubHeading && !it.isFigure && pendingTitles[it.id] != null
        ? { ...it, title: pendingTitles[it.id] }
        : it
    ))
  }, [rawEffectiveTocItems, pendingTitles])

  const effectiveTableStats = useMemo(() => {
    if (effectiveSpec == null) return { tableCount: 0, totalTableRows: 0 }
    let tableCount = 0
    let totalTableRows = 0
    for (let i = 0; i < effectiveSpec.blocks.length; i += 1) {
      const b = effectiveSpec.blocks[i]
      if (b.kind === 'table' && b.rows.length > 0) {
        tableCount += 1
        totalTableRows += b.rows.length
      }
    }
    return { tableCount, totalTableRows }
  }, [effectiveSpec])
  const effectiveTableCount = effectiveTableStats.tableCount
  const effectiveTableRowCount = effectiveTableStats.totalTableRows

  const docFormatSig = useMemo(
    () => (docFormat != null ? JSON.stringify(docFormat) : ''),
    [docFormat],
  )
  const measuredImgDimsSig = useMemo(
    () => serializeMeasuredImgDims(measuredImgDimsRef.current),
    [measuredImgDimsVer],
  )
  const paginatedCacheKey: PaginatedPreviewCacheKey | null = useMemo(() => {
    if (data == null || effectiveSpec == null) return null
    return {
      dir: props.dir,
      spec: effectiveSpec,
      tocItems: effectiveTocItems,
      nodeStates: data.nodeStates,
      coverPreviewLines: data.coverPreviewLines,
      docFormatSig,
      measuredImgDimsSig,
    }
  }, [props.dir, data, effectiveSpec, effectiveTocItems, docFormatSig, measuredImgDimsSig])

  const cachedPaginated = paginatedCacheKey != null
    ? getPaginatedPreviewCache<SimPage>(paginatedCacheKey)
    : null

  const samePaginatedKey = (
    a: PaginatedPreviewCacheKey | null,
    b: PaginatedPreviewCacheKey | null,
  ): boolean => {
    if (a == null || b == null) return false
    return a.dir === b.dir
      && a.spec === b.spec
      && a.tocItems === b.tocItems
      && a.nodeStates === b.nodeStates
      && a.coverPreviewLines === b.coverPreviewLines
      && a.docFormatSig === b.docFormatSig
      && a.measuredImgDimsSig === b.measuredImgDimsSig
  }

  const isAsyncScaleDoc = data != null
    && effectiveSpec != null
    && shouldUseAsyncPreviewPrewarm({
      isMobile,
      blockCount: effectiveSpec.blocks.length,
      tableCount: effectiveTableCount,
      totalTableRows: effectiveTableRowCount,
    })

  const hasExactAsyncFullResult = paginatedCacheKey != null
    && asyncPaginateState.result != null
    && !asyncPaginateState.partial
    && samePaginatedKey(asyncPaginateState.key, paginatedCacheKey)

  const sameDirAsyncResult = asyncPaginateState.result != null
    && asyncPaginateState.key != null
    && asyncPaginateState.key.dir === props.dir
    && asyncPaginateState.result.pages.length > 0
    ? asyncPaginateState.result
    : null

  const fallbackSameDirResult = sameDirAsyncResult
    ?? (lastRenderedPagesRef.current != null
      && lastRenderedPagesRef.current.dir === props.dir
      && lastRenderedPagesRef.current.result.pages.length > 0
      ? lastRenderedPagesRef.current.result
      : null)

  const needsAsyncPaginate = data != null
    && effectiveSpec != null
    && paginatedCacheKey != null
    && err === ''
    && cachedPaginated == null
    && !hasExactAsyncFullResult
    && dirtyCount === 0
    && isAsyncScaleDoc

  const isPrewarming = needsAsyncPaginate && fallbackSameDirResult == null
  const isBackgroundPaginating = needsAsyncPaginate && fallbackSameDirResult != null
  isBackgroundPaginatingRef.current = isBackgroundPaginating
  const prewarmProgress = isPrewarming ? asyncPaginateState.progress : 0
  const bgPaginateProgress = isBackgroundPaginating ? asyncPaginateState.progress : 0

  // 大文档两段式全异步流水线：
  //   首屏快出阶段（命中 shouldUseProgressiveFirstScreen 且尚无同项目可展示页）：
  //     先预热前 10*45 项并装箱前 10 页正文 + 锁死封面/目录/图/表目录页数，亚秒退出全屏骨架；
  //   阶段 1（1%→55%）：后台分帧离屏测高预热（preMeasureDocLayoutAsync，自动跳过首屏已缓存项）；
  //   阶段 2（55%→99%）：后台时间片分帧分页装箱（paginateDocPreviewAsync，含巨表逐页可中断与加权进度）；
  //   进度直写 bgPaginateStatusTextRef / prewarmStatusTextRef（零中间 React 重渲染），全书完成后平滑替换并写入缓存。
  useEffect(() => {
    if (!needsAsyncPaginate || data == null || effectiveSpec == null || paginatedCacheKey == null) return
    const targetKey = paginatedCacheKey
    const targetDir = props.dir
    const seq = ++prewarmRunSeqRef.current
    let cancelled = false
    const isCancelled = (): boolean => cancelled || !mountedRef.current || prewarmRunSeqRef.current !== seq
    const specSnapshot = effectiveSpec
    const tocSnapshot = effectiveTocItems
    const statesSnapshot = data.nodeStates
    const coverLinesSnapshot = data.coverPreviewLines
    const fmtSnapshot = docFormat
    const imgDimsSnapshot = { ...measuredImgDimsRef.current }
    const mobileNow = isMobile
    const frameBudgetMs = mobileNow ? 48 : 80
    const fastYield = createFastYieldTurn(mobileNow ? 150 : 64)
    const paintYield = createFastYieldTurn(0)
    const sharedTableInputCache = new WeakMap<object, Map<string, unknown>>()
    const useProgressive = shouldUseProgressiveFirstScreen({
      isMobile: mobileNow,
      blockCount: specSnapshot.blocks.length,
      tableCount: effectiveTableCount,
      totalTableRows: effectiveTableRowCount,
    })
    const alreadyHasSameDirPages = fallbackSameDirResult != null
    const nowMs = (): number => (
      typeof performance !== 'undefined' && typeof performance.now === 'function'
        ? performance.now()
        : Date.now()
    )
    let lastShownPct = 0
    let lastDomUpdateAt = 0
    if (bgPaginateStatusTextRef.current != null) {
      bgPaginateStatusTextRef.current.textContent = '全书排版中…'
    } else if (prewarmStatusTextRef.current != null) {
      prewarmStatusTextRef.current.textContent = '正在排版生成全文预览…'
    }
    const pushProgress = (nextPct: number): void => {
      const clamped = Math.min(99, Math.max(1, Math.round(nextPct)))
      if (clamped <= lastShownPct) return
      const now = nowMs()
      if (clamped < 99 && lastDomUpdateAt > 0 && now - lastDomUpdateAt < 60) return
      const bgEl = bgPaginateStatusTextRef.current
      if (bgEl != null) {
        bgEl.textContent = '全书排版中（' + String(clamped) + '%）…'
        lastShownPct = clamped
        lastDomUpdateAt = now
        return
      }
      const labelEl = prewarmStatusTextRef.current
      if (labelEl != null) {
        labelEl.textContent = '正在排版生成全文预览（' + String(clamped) + '%）…'
        lastShownPct = clamped
        lastDomUpdateAt = now
      }
    }
    void (async () => {
      try {
        await new Promise<void>((resolve) => { setTimeout(resolve, 0) })
        if (isCancelled()) return

        if (useProgressive && !alreadyHasSameDirPages) {
          const FIRST_SCREEN_BODY_PAGES = 10
          const firstBundle = collectPreviewPreMeasureTasks(
            specSnapshot,
            tocSnapshot,
            statesSnapshot,
            targetDir,
            fmtSnapshot,
            { sharedTableInputCache, stopAfterBodyPageCount: FIRST_SCREEN_BODY_PAGES },
          )
          if (isCancelled()) return
          const firstPreRes = await preMeasureDocLayoutAsync(firstBundle, {
            paraBatchSize: mobileNow ? 180 : 400,
            tableBatchSize: mobileNow ? 12 : 32,
            maxTableCellsPerBatch: mobileNow ? 600 : 1500,
            frameBudgetMs,
            yieldTurn: fastYield,
            isCancelled,
          })
          if (firstPreRes.cancelled || isCancelled()) return
          const firstPagedRes = await paginateDocPreviewAsync(
            specSnapshot,
            tocSnapshot,
            statesSnapshot,
            coverLinesSnapshot,
            targetDir,
            fmtSnapshot,
            imgDimsSnapshot,
            {
              stopAfterBodyPageCount: FIRST_SCREEN_BODY_PAGES,
              preserveFrontMatterPageCount: true,
              frameBudgetMs,
              yieldTurn: fastYield,
              sharedTableInputCache,
              isCancelled,
            },
          )
          if (firstPagedRes.cancelled || isCancelled()) return
          if (firstPagedRes.pages.length > 0) {
            const firstResult = { pages: firstPagedRes.pages, pageByNodeId: firstPagedRes.pageByNodeId }
            lastRenderedPagesRef.current = { dir: targetDir, result: firstResult }
            setAsyncPaginateState({
              key: targetKey,
              result: firstResult,
              partial: true,
              progress: 1,
            })
            await paintYield()
            if (isCancelled()) return
          }
        }

        pushProgress(1)
        const bundle = collectPreviewPreMeasureTasks(
          specSnapshot,
          tocSnapshot,
          statesSnapshot,
          targetDir,
          fmtSnapshot,
          { sharedTableInputCache },
        )
        if (isCancelled()) return
        const preRes = await preMeasureDocLayoutAsync(bundle, {
          paraBatchSize: mobileNow ? 180 : 400,
          tableBatchSize: mobileNow ? 12 : 32,
          maxTableCellsPerBatch: mobileNow ? 600 : 1500,
          frameBudgetMs,
          yieldTurn: fastYield,
          isCancelled,
          onProgress: ({ percent }) => {
            if (isCancelled()) return
            pushProgress(1 + (percent / 100) * 54)
          },
        })
        if (preRes.cancelled || isCancelled()) return
        pushProgress(55)
        const pagedRes = await paginateDocPreviewAsync(
          specSnapshot,
          tocSnapshot,
          statesSnapshot,
          coverLinesSnapshot,
          targetDir,
          fmtSnapshot,
          imgDimsSnapshot,
          {
            frameBudgetMs,
            yieldTurn: fastYield,
            sharedTableInputCache,
            isCancelled,
            onProgress: ({ percent }) => {
              if (isCancelled()) return
              pushProgress(55 + (percent / 100) * 44)
            },
          },
        )
        if (pagedRes.cancelled || isCancelled()) return
        await fastYield()
        if (isCancelled()) return
        const pagedResult = { pages: pagedRes.pages, pageByNodeId: pagedRes.pageByNodeId }
        lastRenderedPagesRef.current = { dir: targetDir, result: pagedResult }
        setPaginatedPreviewCache(targetKey, pagedResult)
        if (dirtyCountRef.current === 0) {
          setPreviewTocPageHints(
            targetDir,
            extractPreviewTocPageHints(pagedResult.pages, fmtSnapshot?.id ?? '', targetKey.docFormatSig),
          )
        }
        setAsyncPaginateState({
          key: targetKey,
          result: pagedResult,
          partial: false,
          progress: 100,
        })
      } catch (e) {
        if (isCancelled()) return
        const msg = e instanceof Error ? e.message : String(e)
        if (typeof console !== 'undefined' && typeof console.error === 'function') {
          console.error('[AssemblePreview] 异步排版预览失败：', e)
        }
        setAsyncPaginateState({ key: null, result: null, partial: false, progress: 0 })
        setErr(msg !== '' ? msg : '排版生成全文预览失败，请重试')
      }
    })()
    return () => {
      cancelled = true
      prewarmRunSeqRef.current += 1
    }
  }, [needsAsyncPaginate, props.dir, data, effectiveSpec, effectiveTocItems, effectiveTableCount, effectiveTableRowCount, docFormat, docFormatSig, measuredImgDimsSig, isMobile, paginatedCacheKey])

  const { pages, pageByNodeId } = useMemo(() => {
    if (data == null || effectiveSpec == null || err !== '') {
      return { pages: [] as SimPage[], pageByNodeId: new Map<string, number>() }
    }
    if (cachedPaginated != null) {
      return cachedPaginated
    }
    if (hasExactAsyncFullResult && asyncPaginateState.result != null) {
      return asyncPaginateState.result
    }
    if (needsAsyncPaginate) {
      if (fallbackSameDirResult != null) return fallbackSameDirResult
      return { pages: [] as SimPage[], pageByNodeId: new Map<string, number>() }
    }
    const res = paginateDocPreview(
      effectiveSpec,
      effectiveTocItems,
      data.nodeStates,
      data.coverPreviewLines,
      props.dir,
      docFormat,
      measuredImgDimsRef.current,
      isMobile
        ? { preMeasureLimits: { paraBatchSize: 180, tableBatchSize: 12, maxTableCellsPerBatch: 600 } }
        : null,
    )
    if (paginatedCacheKey != null) {
      setPaginatedPreviewCache(paginatedCacheKey, res)
      if (dirtyCount === 0) {
        setPreviewTocPageHints(
          props.dir,
          extractPreviewTocPageHints(res.pages, docFormat?.id ?? '', docFormatSig),
        )
      }
    }
    return res
  }, [data, effectiveSpec, effectiveTocItems, props.dir, docFormat, docFormatSig, measuredImgDimsSig, needsAsyncPaginate, hasExactAsyncFullResult, asyncPaginateState.result, fallbackSameDirResult, err, isMobile, cachedPaginated, paginatedCacheKey, dirtyCount])

  useEffect(() => {
    if (dirtyCount > 0) {
      invalidatePreviewTocPageHints(props.dir)
    } else if (cachedPaginated != null && paginatedCacheKey != null) {
      setPreviewTocPageHints(
        props.dir,
        extractPreviewTocPageHints(cachedPaginated.pages, docFormat?.id ?? '', docFormatSig),
      )
    }
  }, [props.dir, dirtyCount, cachedPaginated, paginatedCacheKey, docFormat?.id, docFormatSig])

  if (pages.length > 0 && data != null) {
    lastRenderedPagesRef.current = { dir: props.dir, result: { pages, pageByNodeId } }
  } else if (lastRenderedPagesRef.current != null && lastRenderedPagesRef.current.dir !== props.dir) {
    lastRenderedPagesRef.current = null
  }

  const tocMeta = useMemo(() => buildTocTreeMeta(effectiveTocItems), [effectiveTocItems])

  // 初始打开预览时，默认折叠 3 级及以上深层分支（1–3 级默认展开可见，4 级及更深子标题按需展开）
  useEffect(() => {
    if (data == null || data.tocItems.length === 0 || tocCollapseInitRef.current) return
    tocCollapseInitRef.current = true
    const initCollapsed = new Set<string>()
    for (const it of data.tocItems) {
      if (it.level >= 3 && tocMeta.hasChildrenSet.has(it.id)) {
        initCollapsed.add(it.id)
      }
    }
    setCollapsedToc(initCollapsed)
  }, [data, tocMeta])

  const toggleTocBranch = (id: string): void => {
    setCollapsedToc((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const tocCollapseState = useMemo(() => {
    const items = effectiveTocItems
    let hasCollapsedL1 = false
    let hasAnyCollapsed = false
    let hasExpandedL2Plus = false
    let hasExpandedL1Plus = false
    let hasL2WithChildren = false
    for (const it of items) {
      if (!tocMeta.hasChildrenSet.has(it.id)) continue
      const isCollapsed = collapsedToc.has(it.id)
      if (isCollapsed) {
        hasAnyCollapsed = true
        if (it.level === 1) hasCollapsedL1 = true
      } else {
        if (it.level >= 1) hasExpandedL1Plus = true
        if (it.level >= 2) hasExpandedL2Plus = true
      }
      if (it.level >= 2) hasL2WithChildren = true
    }
    return { hasCollapsedL1, hasAnyCollapsed, hasExpandedL2Plus, hasExpandedL1Plus, hasL2WithChildren }
  }, [effectiveTocItems, tocMeta, collapsedToc])

  const expandTocStep = (): void => {
    if (data == null) return
    if (tocCollapseState.hasCollapsedL1) {
      setCollapsedToc((prev) => {
        const next = new Set(prev)
        for (const it of effectiveTocItems) {
          if (it.level === 1) next.delete(it.id)
        }
        return next
      })
      return
    }
    setCollapsedToc(new Set())
  }

  const collapseTocStep = (): void => {
    if (data == null) return
    const minLevel = tocCollapseState.hasExpandedL2Plus ? 2 : 1
    setCollapsedToc((prev) => {
      const next = new Set(prev)
      for (const it of effectiveTocItems) {
        if (it.level >= minLevel && tocMeta.hasChildrenSet.has(it.id)) {
          next.add(it.id)
        }
      }
      return next
    })
  }

  const expandTocAncestors = (id: string): void => {
    const ancestors: string[] = []
    let cur = tocMeta.parentById.get(id) ?? null
    const seen = new Set<string>()
    while (cur != null && !seen.has(cur)) {
      seen.add(cur)
      ancestors.push(cur)
      cur = tocMeta.parentById.get(cur) ?? null
    }
    if (ancestors.length === 0) return
    setCollapsedToc((prev) => {
      let changed = false
      for (const a of ancestors) {
        if (prev.has(a)) { changed = true; break }
      }
      if (!changed) return prev
      const next = new Set(prev)
      for (const a of ancestors) next.delete(a)
      return next
    })
  }

  const visibleTocItems = useMemo(
    () => filterVisibleTocItems(effectiveTocItems, collapsedToc, (id) => tocMeta.parentById.get(id) ?? undefined),
    [effectiveTocItems, collapsedToc, tocMeta],
  )

  const totalPages = pages.length

  // 监听合稿预览容器/视口宽度：<=1199px 切换为浮层目录抽屉并默认收起，旋转回宽屏自动恢复侧栏模式
  useEffect(() => {
    const syncCompact = (): void => {
      const w = dialogRef.current?.clientWidth || (typeof window !== 'undefined' ? window.innerWidth : 1280)
      const compact = w > 0 && w <= 1199
      setTocDrawerMode(compact)
      if (compact && !tocDrawerPrevRef.current) setTocOpen(false)
      tocDrawerPrevRef.current = compact
    }
    syncCompact()
    const el = dialogRef.current
    if (el != null && typeof ResizeObserver === 'function') {
      const ro = new ResizeObserver(syncCompact)
      ro.observe(el)
      return () => { ro.disconnect() }
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('resize', syncCompact)
      return () => { window.removeEventListener('resize', syncCompact) }
    }
    return undefined
  }, [])

  // 监听画布内容可用宽度（扣除 .sw-ap-canvas 左右内边距 48px），驱动多页网格轨道居中对齐与动态懒渲染窗口
  useEffect(() => {
    const syncCanvasW = (): void => {
      const el = canvasRef.current
      const w = el != null && el.clientWidth > 0 ? Math.max(0, Math.floor(el.clientWidth - CANVAS_HORIZONTAL_PADDING_PX)) : 0
      setCanvasAvailW((prev) => {
        if (prev === w) return prev
        if (prev > 0 && w > 0 && pendingViewportAnchorRef.current == null && virtualLayoutRef.current.effectiveLayout === 'multi') {
          captureViewportAnchor('toc', { keepMs: 180 })
        }
        return w
      })
    }
    syncCanvasW()
    const el = canvasRef.current
    if (el != null && typeof ResizeObserver === 'function') {
      const ro = new ResizeObserver(syncCanvasW)
      ro.observe(el)
      return () => { ro.disconnect() }
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('resize', syncCanvasW)
      return () => { window.removeEventListener('resize', syncCanvasW) }
    }
    return undefined
  }, [])

  const docBasePageCfg = data?.spec.isTemplateShell !== true && docFormat?.page != null ? docFormat.page : data?.spec.page
  const docBasePaperSize = normalizeDocPaperSize(docBasePageCfg?.size ?? data?.spec.page?.size)
  const docBaseOrientation = normalizeDocOrientation(docBasePageCfg?.orientation ?? data?.spec.page?.orientation)
  pagesRef.current = pages
  docBasePaperSizeRef.current = docBasePaperSize
  docBaseOrientationRef.current = docBaseOrientation
  repackPagesWithPatchesRef.current = (
    patches: readonly NodeMdPatch[],
    hints?: { stopAfterBodyPageCount?: number },
  ): SimPage[] | null => {
    const curData = dataRef.current
    if (curData == null) return null
    const patchMap = new Map<string, string>()
    for (const p of patches) patchMap.set(p.nodeId, p.afterMd)
    const sources = curData.nodeSources ?? {}
    const srcBlocks = curData.spec.blocks
    const lastBlockIdxByNodeId = new Map<string, number>()
    for (let k = 0; k < srcBlocks.length; k += 1) {
      const bNid = srcBlocks[k].sourceNodeId
      if (bNid != null && bNid !== '') lastBlockIdxByNodeId.set(bNid, k)
    }
    const nextBlocks: DocPreviewBlock[] = []
    let i = 0
    while (i < srcBlocks.length) {
      const blk = srcBlocks[i]
      const nid = blk.sourceNodeId ?? ''
      const patchedMd = nid !== '' ? patchMap.get(nid) : undefined
      const draftItem = nid !== '' ? draftsRef.current[nid] : undefined
      const preloadedMd = nid !== '' && typeof sources[nid] === 'string' ? sources[nid] : null
      const liveMd = patchedMd !== undefined
        ? patchedMd
        : (draftItem != null && draftItem.kind === 'node' && !draftItem.loading ? draftItem.md : preloadedMd)
      if (nid !== '' && liveMd != null) {
        const span: DocPreviewBlock[] = []
        while (i < srcBlocks.length && srcBlocks[i].sourceNodeId === nid) {
          span.push(srcBlocks[i])
          i += 1
        }
        const isHoistedCtrlOnlySpan = span.every((b) => b.kind === 'pagebreak' || b.kind === 'orientation')
          && (lastBlockIdxByNodeId.get(nid) ?? -1) >= i
        if (isHoistedCtrlOnlySpan) continue
        if (patchedMd === undefined) {
          const cached = projectionCacheRef.current.get(nid)
          if (cached != null && cached.md === liveMd && cached.origFirst === span[0]) {
            nextBlocks.push(...cached.blocks)
            continue
          }
        }
        const title = pendingTitles[nid] ?? (draftItem?.kind === 'node' ? draftItem.title : undefined) ?? curData.nodeStates[nid]?.title ?? (span[0]?.sourceTitle ?? '')
        nextBlocks.push(...projectNodeMdToPreviewBlocks(nid, title, liveMd, span, parseTableMerges))
        continue
      }
      nextBlocks.push(blk)
      i += 1
    }
    const hasPendingTitles = Object.keys(pendingTitles).length > 0
    const curPendingFigures = pendingFigureLayoutsRef.current
    const hasPendingFigures = Object.keys(curPendingFigures).length > 0
    const finalBlocks = hasPendingTitles || hasPendingFigures
      ? nextBlocks.map((b) => {
        if (
          hasPendingTitles
          && b.kind === 'heading'
          && b.anchorId == null
          && b.sourceNodeId != null
          && pendingTitles[b.sourceNodeId] != null
        ) {
          return { ...b, text: pendingTitles[b.sourceNodeId], sourceTitle: pendingTitles[b.sourceNodeId] }
        }
        if (
          hasPendingFigures
          && b.kind === 'image'
          && b.sourceBlockIdx == null
          && b.sourceNodeId != null
          && curPendingFigures[b.sourceNodeId] != null
        ) {
          const lay = curPendingFigures[b.sourceNodeId]
          const nextImg = { ...b }
          if (lay.width != null && lay.width > 0) nextImg.width = lay.width
          else delete nextImg.width
          if (lay.align != null) nextImg.align = lay.align
          else delete nextImg.align
          if (lay.rotate === 90 || lay.rotate === 180 || lay.rotate === 270) nextImg.rotate = lay.rotate
          else delete nextImg.rotate
          return nextImg
        }
        return b
      })
      : nextBlocks
    const builtSpec: DocPreviewSpec = { ...curData.spec, blocks: finalBlocks }
    const filtered = buildFilteredPreviewView(builtSpec, curData.tocItems, curData.nodeStates, pendingDeleteIdsRef.current)
    const effToc = hasPendingTitles
      ? filtered.tocItems.map((it) => (!it.isSubHeading && !it.isFigure && pendingTitles[it.id] != null ? { ...it, title: pendingTitles[it.id] } : it))
      : filtered.tocItems
    return paginateDocPreview(
      filtered.spec,
      effToc,
      curData.nodeStates,
      curData.coverPreviewLines,
      props.dir,
      docFormat,
      measuredImgDimsRef.current,
      hints?.stopAfterBodyPageCount != null
        ? {
          stopAfterBodyPageCount: hints.stopAfterBodyPageCount,
          ...(isMobile ? { preMeasureLimits: { paraBatchSize: 120, tableBatchSize: 6, maxTableCellsPerBatch: 300 } } : {}),
        }
        : (isMobile ? { preMeasureLimits: { paraBatchSize: 120, tableBatchSize: 6, maxTableCellsPerBatch: 300 } } : null),
    ).pages
  }
  const docBasePageW = resolvePaperSizePx(docBasePaperSize, docBaseOrientation).widthPx
  const maxPageSlotW = useMemo(() => {
    let maxW = 0
    for (const pg of pages) {
      const effSize = normalizeDocPaperSize(pg.paperSize ?? docBasePaperSize)
      const effOri = normalizeDocOrientation(pg.orientation ?? docBaseOrientation)
      const sW = Math.round(resolvePaperSizePx(effSize, effOri).widthPx * zoom)
      if (sW > maxW) maxW = sW
    }
    return maxW
  }, [pages, docBasePaperSize, docBaseOrientation, zoom])
  const multiTrack = useMemo(
    () => computeMultiPageTrackMetrics({
      canvasAvailW,
      basePageW: docBasePageW,
      zoom,
      maxPageSlotW,
    }),
    [canvasAvailW, docBasePageW, zoom, maxPageSlotW],
  )
  const multiCols = multiTrack.cols
  const multiTrackW = multiTrack.trackW

  const resolveFitBasePageW = (): number => {
    const effPageCfg = data?.spec.isTemplateShell !== true && docFormat?.page != null ? docFormat.page : data?.spec.page
    const effSize = normalizeDocPaperSize(effPageCfg?.size ?? data?.spec.page?.size)
    const effOri = normalizeDocOrientation(effPageCfg?.orientation ?? data?.spec.page?.orientation)
    const curPg = pages[Math.max(0, Math.min(pages.length - 1, curPage - 1))]
    if (curPg != null) {
      return resolvePaperSizePx(curPg.paperSize ?? effSize, curPg.orientation ?? effOri).widthPx
    }
    return resolvePaperSizePx(effSize, effOri).widthPx
  }

  // 初始打开时，如果视口/容器小于当前纸宽则自动按屏宽计算初始缩放比例
  useEffect(() => {
    const el = canvasRef.current
    const viewportW = el?.clientWidth || (typeof window !== 'undefined' ? window.innerWidth : 0)
    if (viewportW > 0 && viewportW < 820) {
      fitWidthModeRef.current = true
      setZoom(calcMobileFitZoom(viewportW))
      return
    }
    if (el == null) return
    const avail = el.clientWidth - 48
    const baseW = resolveFitBasePageW()
    if (avail > 200 && avail < baseW) {
      fitWidthModeRef.current = true
      setZoom(Math.max(0.35, Math.min(1, Math.floor((avail / baseW) * 100) / 100)))
    }
  }, [loading])

  // 逐层 Esc 关闭 + 全局跨块 Ctrl+Z / Ctrl+Y / Ctrl+Shift+Z 撤销重做 + Ctrl+S 全部保存（捕获阶段防 contentEditable 原生撤销/宿主截胡）
  useEffect(() => {
    if (typeof document === 'undefined') return
    const onKey = (e: KeyboardEvent): void => {
      const targetEl = e.target as HTMLElement | null
      const inImPortal = targetEl != null && typeof targetEl.closest === 'function' && targetEl.closest('.sw-im-modal, .sw-im-portal, .sw-im-libpop, .sw-im-imgbox') != null
      if (inImPortal) return
      if (editCoverOpen || formatModalOpen || svgEditTarget != null || props.suspended === true) return
      const anyTblModal = Object.values(draftsRef.current).some(
        (d) => d.tblEdit != null || (d.kind === 'node' && d.insertTableTarget != null),
      )
      if (anyTblModal) return
      const k = shortcutKeyOf(e)
      if (isModKey(e)) {
        const tag = (targetEl?.tagName ?? '').toUpperCase()
        const isPlainInput = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT'
        if (!isPlainInput && k === 'z' && !e.shiftKey) {
          e.preventDefault()
          e.stopPropagation()
          activeEditorFlushRef.current?.()
          flushPendingDraftSync()
          flushEditingTitleSync()
          if (undoStackRef.current.length > 0) performUndo()
          return
        }
        if (!isPlainInput && ((k === 'y' && !e.shiftKey) || (k === 'z' && e.shiftKey))) {
          e.preventDefault()
          e.stopPropagation()
          if (redoStackRef.current.length > 0) performRedo()
          return
        }
        if (k === 'f' && !e.shiftKey) {
          e.preventDefault()
          e.stopPropagation()
          if (isBackgroundPaginatingRef.current) {
            props.toast('正在完成全书页码排版，请稍候…')
            return
          }
          prepareForPreviewFind()
          setFindOpen(true)
          setFindReplaceOpen(false)
          if (typeof requestAnimationFrame === 'function') {
            requestAnimationFrame(() => { findInRef.current?.focus(); findInRef.current?.select() })
          }
          return
        }
        if (k === 'h' && !e.shiftKey) {
          e.preventDefault()
          e.stopPropagation()
          if (isBackgroundPaginatingRef.current) {
            props.toast('正在完成全书页码排版，请稍候…')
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
          return
        }
        if (k === 's' && !e.shiftKey && saveNoteModal == null && saveDeleteGuard == null) {
          e.preventDefault()
          e.stopPropagation()
          activeEditorFlushRef.current?.()
          flushPendingDraftSync()
          flushEditingTitleSync()
          requestSaveAllDrafts()
          return
        }
      }
      if ((k === 'backspace' || k === 'delete') && !e.ctrlKey && !e.metaKey && !e.altKey && !isImeComposing(e)) {
        if (
          canEditDeleteNow()
          && editingTitle == null
          && findReplaceConfirm == null
          && saveNoteModal == null
          && saveDeleteGuard == null
          && !closeGuardOpen
          && polishPanel == null
          && commentPanel == null
          && ctxMenu == null
        ) {
          const targetTag = ((e.target as HTMLElement | null)?.tagName ?? '').toUpperCase()
          if (targetTag !== 'INPUT' && targetTag !== 'TEXTAREA' && targetTag !== 'SELECT') {
            const canvas = canvasRef.current
            const sel = typeof window !== 'undefined' ? window.getSelection?.() : null
            if (canvas != null && sel != null && !sel.isCollapsed && sel.rangeCount > 0) {
              const aEl = sel.anchorNode != null
                ? (sel.anchorNode.nodeType === 1 ? (sel.anchorNode as HTMLElement) : sel.anchorNode.parentElement)
                : null
              const fEl = sel.focusNode != null
                ? (sel.focusNode.nodeType === 1 ? (sel.focusNode as HTMLElement) : sel.focusNode.parentElement)
                : null
              const aBe = aEl?.closest('.sw-be') ?? null
              const fBe = fEl?.closest('.sw-be') ?? null
              // 单一内嵌 .sw-be 内部选区交由 contentEditable / blockeditor.ts 自行处理
              if (!(aBe != null && fBe != null && aBe === fBe) && ((aEl != null && canvas.contains(aEl)) || (fEl != null && canvas.contains(fEl)))) {
                const resolved = resolvePreviewSelectionWithNodes(canvas, sel.getRangeAt(0), activeEditBlockRef.current, {
                  isTextNode: (nid) => dataRef.current?.nodeStates[nid]?.isText === true,
                  getNodeBlocks: getNodeBlocksForPreview,
                })
                const hasStruct = resolved.headingHits.length > 0 || resolved.nonTextNodeIds.length > 0
                const effectiveTargets = resolved.targets.length === 1 && resolved.targets[0].isInsideSingleEditable && !hasStruct
                  ? []
                  : resolved.targets
                if (effectiveTargets.length > 0 || hasStruct) {
                  e.preventDefault()
                  e.stopPropagation()
                  void deletePreviewSelectionRef.current({ ...resolved, targets: effectiveTargets })
                  return
                }
              }
            }
          }
        }
      }
      if (k !== 'escape') return
      e.preventDefault()
      e.stopPropagation()
      if (editingTitleRef.current != null) { editingTitleRef.current = null; setEditingTitle(null); return }
      if (findReplaceConfirm != null) { if (!findReplaceBusy) setFindReplaceConfirm(null); return }
      if (saveDeleteGuard != null) { if (!savingAll) setSaveDeleteGuard(null); return }
      if (saveNoteModal != null) { if (!savingAll) setSaveNoteModal(null); return }
      if (closeGuardOpen) { setCloseGuardOpen(false); return }
      if (polishPanel != null) { setPolishPanel(null); return }
      if (ctxMenu != null) { setCtxMenu(null); return }
      if (hfEdit != null) { if (!hfSaving) setHfEdit(null); return }
      if (warnOpen) { setWarnOpen(false); return }
      if (findOpen) { setFindOpen(false); setFindReplaceOpen(false); return }
      if (commentsDrawerMode && commentsOpen) { setCommentsOpen(false); return }
      if (tocDrawerMode && tocOpen) { setTocOpen(false); return }
      if (activeEditBlock != null) { exitActiveBlockEdit(); return }
      if (selectedFigureId !== '') { setSelectedFigureId(''); return }
      if (activeDraftKey !== '') { setActiveDraftKey(''); return }
      if (activeStaticNodeId !== '') { setActiveStaticNodeId(''); return }
      if (!isMobile && fullscreen) { setFullscreenAnchored(false); return }
      requestClosePreview()
    }
    document.addEventListener('keydown', onKey, true)
    return () => { document.removeEventListener('keydown', onKey, true) }
  }, [ctxMenu, hfEdit, hfSaving, warnOpen, polishPanel, commentPanel, closeGuardOpen, saveDeleteGuard, saveNoteModal, editingTitle, findOpen, commentsDrawerMode, commentsOpen, tocDrawerMode, tocOpen, findReplaceConfirm, findReplaceBusy, editCoverOpen, formatModalOpen, svgEditTarget, activeEditBlock, selectedFigureId, activeDraftKey, activeStaticNodeId, isMobile, fullscreen, dirtyCount, savingAll, props.suspended, props.onClose])

  const previewBackEnabled = props.suspended !== true && !formatModalOpen
  useMobileBackHandler(previewBackEnabled, () => requestClosePreview(), '关闭合稿预览', MOBILE_BACK_PRIORITY.MODAL)
  useMobileBackHandler(previewBackEnabled && tocDrawerMode && tocOpen, () => setTocOpen(false), '关闭目录', MOBILE_BACK_PRIORITY.MODAL_PANE)
  useMobileBackHandler(previewBackEnabled && commentsDrawerMode && commentsOpen, () => setCommentsOpen(false), '关闭批注抽屉', MOBILE_BACK_PRIORITY.MODAL_PANE)
  useMobileBackHandler(previewBackEnabled && findOpen, () => { setFindOpen(false); setFindReplaceOpen(false) }, '关闭查找', MOBILE_BACK_PRIORITY.MODAL_PANE)
  useMobileBackHandler(previewBackEnabled && hfEdit != null, () => { if (!hfSaving) setHfEdit(null) }, '关闭页脚编辑', MOBILE_BACK_PRIORITY.SUBMODAL)
  useMobileBackHandler(previewBackEnabled && warnOpen, () => setWarnOpen(false), '关闭提醒', MOBILE_BACK_PRIORITY.SUBMODAL)

  // 点击空白处收起右键菜单 / 提醒下拉，并对右键菜单按真实渲染尺寸做视口安全区夹紧
  useEffect(() => {
    if ((ctxMenu == null && !warnOpen) || typeof document === 'undefined') return
    if (ctxMenu != null) {
      const el = ctxMenuRef.current
      if (el != null) {
        const r = el.getBoundingClientRect()
        const pos = clampCtxMenuPos(ctxMenu.x, ctxMenu.y, Math.ceil(r.width), Math.ceil(r.height))
        el.style.left = String(pos.left) + 'px'
        el.style.top = String(pos.top) + 'px'
      }
    }
    const onDown = (e: MouseEvent): void => {
      const t = e.target as HTMLElement | null
      if (ctxMenu != null && t?.closest('.sw-ap-ctx') == null) setCtxMenu(null)
      if (warnOpen && t?.closest('.sw-ap-warnwrap') == null && t?.closest('.sw-ap-warndrop') == null) setWarnOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    return () => { document.removeEventListener('mousedown', onDown) }
  }, [ctxMenu, warnOpen])

  // 双指捏合缩放提交新纸页尺寸后，同步恢复保持双指中心稳定的滚动位置
  useLayoutEffect(() => {
    const target = pendingPinchScrollRef.current
    const el = canvasRef.current
    if (target == null || el == null) return
    pendingPinchScrollRef.current = null
    pendingViewportAnchorRef.current = null
    el.scrollLeft = target.scrollLeft
    el.scrollTop = target.scrollTop
  }, [zoom])

  // Ctrl + 滚轮平滑缩放（复用全局统一 Hook）
  usePaperWheelZoom(canvasRef, {
    onZoomDelta: (delta) => {
      fitWidthModeRef.current = false
      captureViewportAnchor('zoom')
      setZoom((z) => clampPreviewZoom(z + delta, PREVIEW_ZOOM_MIN, PREVIEW_ZOOM_MAX))
    },
    deps: [loading],
  })

  // 双指捏合缩放：仅在 touches.length === 2 时介入并阻止整页 WebView 缩放，单指完全放行给原生惯性滚动
  useEffect(() => {
    const el = canvasRef.current
    if (el == null) return
    let pinch: {
      startDist: number
      startZoom: number
      startScrollLeft: number
      startScrollTop: number
      startMidX: number
      startMidY: number
    } | null = null
    let rafId: number | null = null
    let pending: { zoom: number; scrollLeft: number; scrollTop: number } | null = null

    const flushPinch = (): void => {
      rafId = null
      const p = pending
      if (p == null) return
      pending = null
      if (Math.abs(p.zoom - zoomRef.current) >= 0.005) {
        pendingPinchScrollRef.current = { scrollLeft: p.scrollLeft, scrollTop: p.scrollTop }
        setZoom(p.zoom)
      } else {
        el.scrollLeft = p.scrollLeft
        el.scrollTop = p.scrollTop
      }
    }

    const endPinch = (): void => {
      pinch = null
      pending = null
      if (rafId != null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rafId)
        rafId = null
      }
    }

    const beginPinch = (e: TouchEvent): void => {
      const { dist, midX, midY } = touchPairMetrics(e.touches[0], e.touches[1])
      if (dist < 10) return
      fitWidthModeRef.current = false
      pinch = {
        startDist: dist,
        startZoom: zoomRef.current,
        startScrollLeft: el.scrollLeft,
        startScrollTop: el.scrollTop,
        startMidX: midX,
        startMidY: midY,
      }
    }

    const onTouchStart = (e: TouchEvent): void => {
      if (e.touches.length === 2) {
        beginPinch(e)
      } else if (pinch != null) {
        endPinch()
      }
    }

    const onTouchMove = (e: TouchEvent): void => {
      if (e.touches.length !== 2) {
        if (pinch != null) endPinch()
        return
      }
      if (pinch == null) beginPinch(e)
      if (pinch == null) return
      e.preventDefault()
      const { dist, midX, midY } = touchPairMetrics(e.touches[0], e.touches[1])
      const rect = el.getBoundingClientRect()
      pending = calcPinchZoomState({
        startDist: pinch.startDist,
        currentDist: dist,
        startZoom: pinch.startZoom,
        startScrollLeft: pinch.startScrollLeft,
        startScrollTop: pinch.startScrollTop,
        startMidX: pinch.startMidX,
        startMidY: pinch.startMidY,
        currentMidX: midX,
        currentMidY: midY,
        containerLeft: rect.left,
        containerTop: rect.top,
        minZoom: PREVIEW_ZOOM_MIN,
        maxZoom: PREVIEW_ZOOM_MAX,
      })
      if (rafId == null) {
        if (typeof requestAnimationFrame === 'function') {
          rafId = requestAnimationFrame(flushPinch)
        } else {
          flushPinch()
        }
      }
    }

    const onTouchEnd = (e: TouchEvent): void => {
      if (e.touches.length < 2) endPinch()
    }

    el.addEventListener('touchstart', onTouchStart, { passive: true })
    el.addEventListener('touchmove', onTouchMove, { passive: false })
    el.addEventListener('touchend', onTouchEnd, { passive: true })
    el.addEventListener('touchcancel', endPinch, { passive: true })
    return () => {
      endPinch()
      el.removeEventListener('touchstart', onTouchStart)
      el.removeEventListener('touchmove', onTouchMove)
      el.removeEventListener('touchend', onTouchEnd)
      el.removeEventListener('touchcancel', endPinch)
    }
  }, [loading])

  // O(log N) 数学滚动定位：单次只读 scrollTop / clientHeight，零全量 getBoundingClientRect() 遍历，并经 rAF 合并更新
  const flushScrollSync = (forceSync = false): void => {
    scrollSyncRafRef.current = null
    const box = canvasRef.current
    const v = virtualLayoutRef.current
    if (box == null || v.totalPages === 0) return
    if (Date.now() < anchorLockSuppressUntilRef.current) return
    if (pendingViewportAnchorRef.current != null && (pendingViewportAnchorRef.current.keepUntilMs === 0 || Date.now() <= pendingViewportAnchorRef.current.keepUntilMs)) return
    const scrollTop = Math.max(0, box.scrollTop)
    const viewportHeight = box.clientHeight > 0 ? box.clientHeight : 900
    const win = v.effectiveLayout === 'multi'
      ? findMultiPageRowWindow(v.multiLayout, scrollTop, viewportHeight, v.overscanRows, v.pinnedIndices)
      : findSinglePageVirtualWindow(v.singleLayout, scrollTop, viewportHeight, v.overscanPages, v.pinnedIndices)
    if (win.curPage !== curPageRef.current) {
      curPageRef.current = win.curPage
      setCurPage(win.curPage)
      setPageInput(String(win.curPage))
    }
    const prevWin = lastSyncWinRef.current
    const vpChanged = Math.abs(viewportHeight - canvasScrollStateRef.current.viewportHeight) >= 2
    if (forceSync || win.renderStart !== prevWin.start || win.renderEnd !== prevWin.end || vpChanged) {
      lastSyncWinRef.current = { start: win.renderStart, end: win.renderEnd }
      const nextScroll = { scrollTop, viewportHeight }
      canvasScrollStateRef.current = nextScroll
      setCanvasScrollState((prev) => (
        Math.abs(prev.scrollTop - nextScroll.scrollTop) < 1 && Math.abs(prev.viewportHeight - nextScroll.viewportHeight) < 1
          ? prev
          : nextScroll
      ))
      setVisRange((prev) => (prev.start === win.renderStart && prev.end === win.renderEnd ? prev : { start: win.renderStart, end: win.renderEnd }))
    }
  }

  const syncScrollState = (): void => {
    if (scrollSyncRafRef.current != null) return
    if (typeof requestAnimationFrame === 'function') {
      scrollSyncRafRef.current = requestAnimationFrame(() => flushScrollSync(false))
    } else {
      flushScrollSync(false)
    }
  }

  useEffect(() => () => {
    if (scrollSyncRafRef.current != null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(scrollSyncRafRef.current)
      scrollSyncRafRef.current = null
    }
    if (tocScrollRafRef.current != null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(tocScrollRafRef.current)
      tocScrollRafRef.current = null
    }
    if (findScrollRafRef.current != null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(findScrollRafRef.current)
      findScrollRafRef.current = null
    }
    findScrollSeqRef.current += 1
    clearAnchorPulse(canvasRef.current)
  }, [])

  // 用户手动滚动或点击操作时立即解除全部待恢复锚点与在途 fineTune rAF，绝不干扰实时滚动
  useEffect(() => bindCanvasAnchorRelease(canvasRef.current, clearAllPendingScrollAnchors), [loading])

  useEffect(() => {
    if (Date.now() < anchorLockSuppressUntilRef.current || pendingViewportAnchorRef.current != null) return
    flushScrollSync(true)
    if (typeof requestAnimationFrame === 'function') {
      const id = requestAnimationFrame(() => flushScrollSync(true))
      return () => {
        if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(id)
      }
    }
  }, [totalPages, zoom, effectiveLayout, tocOpen, multiCols, canvasAvailW])

  const fitWidth = (targetLayout: PreviewLayoutMode = layout, skipCapture = false): void => {
    const el = canvasRef.current
    if (el == null) return
    const cols = targetLayout === 'multi' ? 2 : 1
    const avail = el.clientWidth - 48 - (cols - 1) * 18
    const maxZ = targetLayout === 'multi' ? 0.85 : 1.0
    const basePageW = resolveFitBasePageW()
    const next = Math.max(0.35, Math.min(maxZ, Math.floor((avail / (basePageW * cols)) * 100) / 100))
    if (!skipCapture && pendingPinchScrollRef.current == null) {
      captureViewportAnchor('zoom', { preserveExisting: true })
    }
    fitWidthModeRef.current = true
    setZoom(next)
  }

  // 全屏切换或全局纸张/方向变更后在下一帧重测容器宽度：若处于适宽模式则自动重算缩放，并同步可视页范围
  useEffect(() => {
    if (typeof requestAnimationFrame !== 'function') return
    const id = requestAnimationFrame(() => {
      if (fitWidthModeRef.current) fitWidth(layout)
      syncScrollState()
    })
    return () => {
      if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(id)
    }
  }, [isFullscreen, docFormat?.page?.size, docFormat?.page?.orientation])

  const switchLayout = (next: PreviewLayoutMode): void => {
    captureViewportAnchor('layout')
    setLayout(next)
    fitWidth(next, true)
  }

  const toggleWarnOpen = (): void => {
    setWarnOpen((prev) => {
      const next = !prev
      if (next && warnBtnRef.current != null) {
        const r = warnBtnRef.current.getBoundingClientRect()
        const vw = typeof window !== 'undefined' ? window.innerWidth : 1280
        const dropW = Math.min(480, Math.floor(vw * 0.8))
        setWarnPos({
          top: Math.round(r.bottom + 6),
          left: Math.max(12, Math.min(Math.round(r.left), vw - dropW - 12)),
        })
      }
      return next
    })
  }

  const jumpToPage = (pNum: number): void => {
    clearAllPendingScrollAnchors()
    if (scrollSyncRafRef.current != null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(scrollSyncRafRef.current)
      scrollSyncRafRef.current = null
    }
    const v = virtualLayoutRef.current
    const n = v.totalPages
    if (n === 0) return
    const clamped = Math.max(1, Math.min(n, Math.floor(pNum)))
    const idx = clamped - 1
    const box = canvasRef.current
    const viewportHeight = box != null && box.clientHeight > 0
      ? box.clientHeight
      : canvasScrollStateRef.current.viewportHeight
    let targetScrollTop = 0
    if (v.effectiveLayout === 'multi') {
      const rowIdx = Math.min(v.multiLayout.rows.length - 1, Math.floor(idx / v.multiLayout.cols))
      const row = v.multiLayout.rows[rowIdx]
      targetScrollTop = row != null ? Math.max(0, row.top - v.multiLayout.padTopPx) : 0
    } else {
      const slot = v.singleLayout.slots[idx]
      targetScrollTop = slot != null ? Math.max(0, slot.top - v.singleLayout.padTopPx) : 0
    }
    const win = v.effectiveLayout === 'multi'
      ? findMultiPageRowWindow(v.multiLayout, targetScrollTop, viewportHeight, v.overscanRows, v.pinnedIndices)
      : findSinglePageVirtualWindow(v.singleLayout, targetScrollTop, viewportHeight, v.overscanPages, v.pinnedIndices)
    curPageRef.current = clamped
    setCurPage(clamped)
    setPageInput(String(clamped))
    lastSyncWinRef.current = { start: win.renderStart, end: win.renderEnd }
    const nextScroll = { scrollTop: targetScrollTop, viewportHeight }
    canvasScrollStateRef.current = nextScroll
    setCanvasScrollState(nextScroll)
    setVisRange({ start: win.renderStart, end: win.renderEnd })
    if (box == null) return
    box.scrollTop = targetScrollTop
  }

  const jumpToNode = (nodeId: string): void => {
    const pNum = pageByNodeId.get(nodeId)
    if (pNum == null) {
      if (isBackgroundPaginatingRef.current) {
        props.toast('正在完成全书页码排版，请稍候…')
      }
      return
    }
    const wasMounted = pageRefs.current.has(pNum)
    expandTocAncestors(nodeId)
    jumpToPage(pNum)
    const jumpGen = inlineScrollCancelGenRef.current
    setHlNodeId(nodeId)
    if (hlTimerRef.current != null) clearTimeout(hlTimerRef.current)
    hlTimerRef.current = setTimeout(() => setHlNodeId(''), 2200)
    if (!wasMounted && typeof requestAnimationFrame === 'function') {
      const locateHeading = (attempt: number): void => {
        if (inlineScrollCancelGenRef.current !== jumpGen) return
        const host = canvasRef.current
        if (host == null) return
        const els = host.querySelectorAll<HTMLElement>('[data-node-id]')
        for (const el of Array.from(els)) {
          if (el.getAttribute('data-node-id') === nodeId) {
            if (typeof el.scrollIntoView === 'function') {
              el.scrollIntoView({ behavior: 'auto', block: 'nearest' })
            }
            return
          }
        }
        if (attempt < 4) requestAnimationFrame(() => locateHeading(attempt + 1))
      }
      requestAnimationFrame(() => requestAnimationFrame(() => locateHeading(0)))
    }
  }

  const lastHandledJumpSeqRef = useRef(0)
  useEffect(() => {
    const jt = props.jumpTarget
    if (jt == null || jt.seq <= 0 || jt.seq === lastHandledJumpSeqRef.current) return
    if (data == null || pageByNodeId.size === 0) return
    const targetId = jt.nodeId
    if (!pageByNodeId.has(targetId)) {
      if (isBackgroundPaginating) return
      lastHandledJumpSeqRef.current = jt.seq
      props.toast('合稿预览中未找到对应章节')
      return
    }
    lastHandledJumpSeqRef.current = jt.seq
    jumpToNode(targetId)
    const focusTargetNode = (attempt: number): void => {
      const host = canvasRef.current
      if (host == null) return
      const els = host.querySelectorAll<HTMLElement>('[data-node-id]')
      for (const el of Array.from(els)) {
        if (el.getAttribute('data-node-id') === targetId) {
          el.scrollIntoView({ behavior: 'smooth', block: 'center' })
          return
        }
      }
      if (attempt < 4) {
        if (typeof requestAnimationFrame === 'function') {
          requestAnimationFrame(() => focusTargetNode(attempt + 1))
        } else if (typeof window !== 'undefined') {
          window.setTimeout(() => focusTargetNode(attempt + 1), 45)
        }
      }
    }
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => requestAnimationFrame(() => focusTargetNode(0)))
    } else if (typeof window !== 'undefined') {
      window.setTimeout(() => focusTargetNode(0), 90)
    }
  }, [props.jumpTarget?.seq, data, pageByNodeId, isBackgroundPaginating])

  const onSingleBlockIndexSwitched = (nodeId: string, nextBlockIdx: number): void => {
    pendingFollowHostPageRef.current = {
      nodeId,
      blockIdx: nextBlockIdx,
      prevPageIdx: activeBlockHostPageIdxRef.current,
      cancelGen: inlineScrollCancelGenRef.current,
      capturedAtMs: Date.now(),
    }
  }

  const { activeBlockHostPageIdx, copySelection, coverDraft, ctxCanConfirm, ctxNode, deleteProjectCommentItem, editingPageKey, firstCoverIdx, firstCoverPage, firstLofPage, firstLotPage, firstPageIdxByNodeId, firstTocPage, focusCommentsForNode, handleContextMenu, isSingleBlockActive, jumpFromWarning, locateCommentInCanvas, mountCoverEditor, mountedNodeIds, renderPageContent, resolveBodyItemBlockIdx, signNodeInPlace, strippedPageIndices, toggleProjectCommentStatus, unconfCount, warnCount } = buildAssemblePreviewPageRenderers({ activeDraftKey, activeEditBlock, activeEditorFlushRef, activeStaticNodeId, canvasRef, cmtBusyKey, cmtCardRefs, cmtPulseTimerRef, cmtQuery, cmtSourceFilter, cmtStatusFilter, commentsDrawerMode, ctxMenu, data, docFormat, drafts, draftsRef, editingTitle, editingTitleRef, editorDeactivateSeq, ensureHeaderFormFields, exitActiveBlockEdit, findCase, findOpen, findQuery, flushEditingTitleSync, flushPendingDraftSync, frozenDraftRef, getOrigCleanNodeTitle, handleInlineUploadImage, hasHeaderOverride, headerFormFields, hfSaving, hlNodeId, inlineHdrInputRef, inlineHeaderEdit, jumpToNode, jumpToPage, lastSelectionRef, loadPreview, mediaRev, onSingleBlockIndexSwitched, openCommentsByNode, openPolishPanel, openReqSeqRef, origSpansByNodeId, pageByNodeId, pages, pendingTitles, pendingTitlesRef, polishBusy, polishPanel, polishPanelRef, projectComments, projectionCacheRef, props, pulseCommentKey, reportLoadedImgDims, requestSaveAllDrafts, resetInlineHeaderToFormat, resolvedHeaderText, reviewDisplay, reviewMode, ribbonSlotEl: null, saveInlineHeaderText, selBar, selectedFigureId, setActiveDraftKey, setActiveEditBlock, setCmtBusyKey, setCmtDelConfirmKey, setCmtQuery, setCmtSourceFilter, setCmtStatusFilter, setCommentsOpen, setCtxMenu, setData, setDrafts, setEditingTitle, setEditorDeactivateSeq, setFocusedCommentKey, setHfEdit, setInlineHeaderEdit, setProjectComments, setPulseCommentKey, setSelectedFigureId, setSigningId, setSvgEditTarget, setViewMode, setWarnOpen, signingId, snapshotSelectionForNode, stageFigureLayoutEdit, titleInputRef, updateDraftMd, viewMode })
  activeBlockHostPageIdxRef.current = activeBlockHostPageIdx
  const strippedIndicesKey = Array.from(strippedPageIndices).sort((a, b) => a - b).join(',')

  // 预计算全部页槽位高度与虚拟滚动布局（含剥离页 0 高度对齐与编辑页实测高度覆盖）
  const pageSlotHeights = useMemo<number[]>(() => {
    if (pages.length === 0) return []
    const editingHostNumSet = new Set<number>()
    if (editingPageKey !== '') {
      for (const s of editingPageKey.split(',')) {
        const n = Number(s)
        if (Number.isFinite(n) && n > 0) editingHostNumSet.add(n)
      }
    }
    const strippedSet = new Set<number>(
      strippedIndicesKey === '' ? [] : strippedIndicesKey.split(',').map((s) => Number(s)),
    )
    const heights = new Array<number>(pages.length)
    for (let i = 0; i < pages.length; i += 1) {
      const pg = pages[i]
      if (strippedSet.has(i)) {
        heights[i] = 0
        continue
      }
      const effSize = normalizeDocPaperSize(pg.paperSize ?? docBasePaperSize)
      const effOri = normalizeDocOrientation(pg.orientation ?? docBaseOrientation)
      const { heightPx: pgH } = resolvePaperSizePx(effSize, effOri)
      const sH = Math.round(pgH * zoom)
      if (editingHostNumSet.has(pg.pageNum)) {
        const measuredInnerH = editingInnerHeights[pg.pageNum]
        heights[i] = Math.max(sH, Math.ceil((measuredInnerH ?? pgH) * zoom))
      } else {
        heights[i] = sH
      }
    }
    return heights
  }, [pages, docBasePaperSize, docBaseOrientation, zoom, editingPageKey, editingInnerHeights, strippedIndicesKey])

  const singleVirtualLayout = useMemo(
    () => computeSinglePageVirtualLayout(pageSlotHeights, SINGLE_PAGE_GAP_PX, CANVAS_PAD_TOP_PX),
    [pageSlotHeights],
  )
  const multiVirtualLayout = useMemo(
    () => computeMultiPageRowLayout(pageSlotHeights, multiCols, MULTI_PAGE_GAP_PX, CANVAS_PAD_TOP_PX),
    [pageSlotHeights, multiCols],
  )

  const mountedNodeIdsKey = Array.from(mountedNodeIds).sort().join(',')
  const findHits = useMemo<PreviewFindHit[]>(
    () => (findOpen && findQuery !== '' ? collectPreviewFindHits(pages, findQuery, findCase, docFormat, drafts, mountedNodeIds) : []),
    [findOpen, findQuery, findCase, pages, docFormat, drafts, mountedNodeIdsKey],
  )
  const safeFindIdx = findHits.length === 0 ? -1 : ((findIdx % findHits.length) + findHits.length) % findHits.length
  const curFindHit = safeFindIdx >= 0 ? findHits[safeFindIdx] : null

  const pinnedIndexList: number[] = []
  if (mountCoverEditor && firstCoverIdx >= 0 && firstCoverIdx < pages.length) {
    pinnedIndexList.push(firstCoverIdx)
  }
  for (const pIdx of firstPageIdxByNodeId.values()) {
    if (pIdx >= 0 && pIdx < pages.length && !pinnedIndexList.includes(pIdx)) pinnedIndexList.push(pIdx)
  }
  if (isSingleBlockActive && activeBlockHostPageIdx >= 0 && activeBlockHostPageIdx < pages.length && !pinnedIndexList.includes(activeBlockHostPageIdx)) {
    pinnedIndexList.push(activeBlockHostPageIdx)
  }
  if (findOpen && curFindHit != null) {
    const findPageIdx = curFindHit.pageNum - 1
    if (findPageIdx >= 0 && findPageIdx < pages.length && !pinnedIndexList.includes(findPageIdx)) {
      pinnedIndexList.push(findPageIdx)
    }
  }
  pinnedIndexList.sort((a, b) => a - b)
  const pinnedIndicesKey = pinnedIndexList.join(',')
  const pinnedPageIndices = useMemo<ReadonlySet<number>>(
    () => new Set(pinnedIndicesKey === '' ? [] : pinnedIndicesKey.split(',').map((s) => Number(s))),
    [pinnedIndicesKey],
  )

  const singleOverscanPages = 3
  const multiOverscanRows = 2
  virtualLayoutRef.current = {
    effectiveLayout,
    totalPages,
    singleLayout: singleVirtualLayout,
    multiLayout: multiVirtualLayout,
    pinnedIndices: pinnedPageIndices,
    overscanPages: singleOverscanPages,
    overscanRows: multiOverscanRows,
  }

  // 浏览器绘制前同步锁稳进入/退出编辑态及全状态切换（单页↔多页、缩放、目录收放、全屏、切 A3/横向）的视口锚点
  useLayoutEffect(() => {
    const syncAnchored = (targetScrollTop: number, targetPageNum: number): void => {
      if (scrollSyncRafRef.current != null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(scrollSyncRafRef.current)
        scrollSyncRafRef.current = null
      }
      const snap = applyCanvasAnchoredScroll(canvasRef.current, virtualLayoutRef.current, targetScrollTop, targetPageNum, canvasScrollStateRef.current.viewportHeight)
      if (snap == null) return
      curPageRef.current = snap.pageNum
      setCurPage((prev) => (prev === snap.pageNum ? prev : snap.pageNum))
      setPageInput(String(snap.pageNum))
      lastSyncWinRef.current = { start: snap.renderStart, end: snap.renderEnd }
      const nextScroll = { scrollTop: snap.scrollTop, viewportHeight: snap.viewportHeight }
      canvasScrollStateRef.current = nextScroll
      setCanvasScrollState((prev) => (Math.abs(prev.scrollTop - nextScroll.scrollTop) < 1 && Math.abs(prev.viewportHeight - nextScroll.viewportHeight) < 1 ? prev : nextScroll))
      setVisRange((prev) => (prev.start === snap.renderStart && prev.end === snap.renderEnd ? prev : { start: snap.renderStart, end: snap.renderEnd }))
      anchorLockSuppressUntilRef.current = Date.now() + 120
    }
    const inlineSaved = pendingInlineScrollRef.current
    if (inlineSaved != null) {
      pendingInlineScrollRef.current = null
      if (!isInlineScrollAnchorExpired(inlineSaved, Date.now())) {
        const gen = inlineScrollCancelGenRef.current
        if (restoreInlineEditScrollAnchor(canvasRef, inlineSaved, () => inlineScrollCancelGenRef.current !== gen)) {
          pendingViewportAnchorRef.current = null
        }
      }
      return
    }
    const followHost = pendingFollowHostPageRef.current
    if (followHost != null) {
      pendingFollowHostPageRef.current = null
      const isValidFollow = followHost.cancelGen === inlineScrollCancelGenRef.current
        && Date.now() - followHost.capturedAtMs <= 600
        && isSingleBlockActive
        && activeEditBlock != null
        && activeEditBlock.nodeId === followHost.nodeId
        && activeEditBlock.blockIdx === followHost.blockIdx
        && activeBlockHostPageIdx >= 0
        && activeBlockHostPageIdx !== followHost.prevPageIdx
      if (isValidFollow) {
        const targetPg = pages[activeBlockHostPageIdx]
        const v = virtualLayoutRef.current
        const canvas = canvasRef.current
        if (targetPg != null && canvas != null) {
          let targetTop = 0
          let targetBottom = 0
          if (v.effectiveLayout === 'multi') {
            const rIdx = Math.min(v.multiLayout.rows.length - 1, Math.floor(activeBlockHostPageIdx / v.multiLayout.cols))
            const row = v.multiLayout.rows[rIdx]
            if (row != null) {
              targetTop = Math.max(0, row.top - v.multiLayout.padTopPx)
              targetBottom = row.bottom - v.multiLayout.padTopPx
            }
          } else {
            const slot = v.singleLayout.slots[activeBlockHostPageIdx]
            if (slot != null) {
              targetTop = Math.max(0, slot.top - v.singleLayout.padTopPx)
              targetBottom = slot.bottom - v.singleLayout.padTopPx
            }
          }
          const vh = canvas.clientHeight > 0 ? canvas.clientHeight : canvasScrollStateRef.current.viewportHeight
          const curTop = canvas.scrollTop
          const alreadyVisible = targetTop >= curTop - 24 && targetBottom <= curTop + vh + 24
          if ((targetPg.kind === 'body' && targetPg.standaloneImage === true) || !alreadyVisible) {
            const snap = applyCanvasAnchoredScroll(canvas, v, targetTop, targetPg.pageNum, vh)
            if (snap != null) {
              curPageRef.current = snap.pageNum
              setCurPage((prev) => (prev === snap.pageNum ? prev : snap.pageNum))
              setPageInput(String(snap.pageNum))
              lastSyncWinRef.current = { start: snap.renderStart, end: snap.renderEnd }
              const nextScroll = { scrollTop: snap.scrollTop, viewportHeight: snap.viewportHeight }
              canvasScrollStateRef.current = nextScroll
              setCanvasScrollState((prev) => (Math.abs(prev.scrollTop - nextScroll.scrollTop) < 1 && Math.abs(prev.viewportHeight - nextScroll.viewportHeight) < 1 ? prev : nextScroll))
              setVisRange((prev) => (prev.start === snap.renderStart && prev.end === snap.renderEnd ? prev : { start: snap.renderStart, end: snap.renderEnd }))
            }
          }
        }
      }
      return
    }
    const exitSaved = pendingExitScrollRef.current
    if (exitSaved != null && activeDraftKey === '') {
      const canvas = canvasRef.current
      if (canvas == null) return
      pendingExitScrollRef.current = null
      pendingViewportAnchorRef.current = null
      const maxPageHeightPx = Math.round(resolvePaperSizePx(docBasePaperSize, docBaseOrientation).heightPx * zoom)
      const res = restoreDomExitAnchor(canvas, exitSaved, { maxPageHeightPx })
      syncAnchored(res.restoredScrollTop, res.targetPageNum)
      return
    }
    if (pendingPinchScrollRef.current != null) return
    const vpEntry = pendingViewportAnchorRef.current
    const canvas = canvasRef.current
    if (vpEntry == null || totalPages === 0 || canvas == null) return
    const viewportHeight = canvas.clientHeight > 0 ? canvas.clientHeight : canvasScrollStateRef.current.viewportHeight
    const resolvedPageNum = vpEntry.reason === 'pagesetup' ? resolveNearestPageForNode(pages, vpEntry.anchor.nodeId, vpEntry.anchor.pageNum) : null
    const anchored = computeAnchoredScrollTop({
      mode: effectiveLayout === 'multi' ? 'multi' : 'single',
      singleLayout: singleVirtualLayout,
      multiLayout: multiVirtualLayout,
      anchor: vpEntry.anchor,
      resolvedPageNum,
      viewportHeight,
    })
    syncAnchored(anchored.targetScrollTop, anchored.targetPageNum)
    if (vpEntry.keepUntilMs === 0 || Date.now() >= vpEntry.keepUntilMs) pendingViewportAnchorRef.current = null
  }, [drafts, activeDraftKey, activeEditBlock, activeBlockHostPageIdx, viewMode, reviewMode, reviewDisplay, data, docFormat, effectiveLayout, zoom, multiCols, canvasAvailW, totalPages, pages, tocOpen, isFullscreen, singleVirtualLayout, multiVirtualLayout])

  const singleVirtualWindow = useMemo(
    () => findSinglePageVirtualWindow(
      singleVirtualLayout,
      canvasScrollState.scrollTop,
      canvasScrollState.viewportHeight,
      singleOverscanPages,
      pinnedPageIndices,
    ),
    [singleVirtualLayout, canvasScrollState.scrollTop, canvasScrollState.viewportHeight, pinnedPageIndices],
  )
  const multiVirtualWindow = useMemo(
    () => findMultiPageRowWindow(
      multiVirtualLayout,
      canvasScrollState.scrollTop,
      canvasScrollState.viewportHeight,
      multiOverscanRows,
      pinnedPageIndices,
    ),
    [multiVirtualLayout, canvasScrollState.scrollTop, canvasScrollState.viewportHeight, pinnedPageIndices],
  )

  // 左侧大纲目录固定行高虚拟滚动（>120 条时启用，保留上下各 15 条缓冲）
  const tocVirtualEnabled = visibleTocItems.length > TOC_VIRTUAL_THRESHOLD
  const tocSysCount = (firstCoverPage != null ? 1 : 0)
    + (firstTocPage != null ? 1 : 0)
    + (firstLofPage != null ? 1 : 0)
    + (firstLotPage != null ? 1 : 0)
  const tocSysOffsetPx = tocSysCount > 0 ? tocSysCount * TOC_VIRTUAL_ROW_HEIGHT_PX + 11 : 0
  const tocVirtualWindow = useMemo(
    () => (tocVirtualEnabled
      ? computeFixedRowWindow(
        visibleTocItems.length,
        TOC_VIRTUAL_ROW_HEIGHT_PX,
        Math.max(0, tocScrollState.scrollTop - tocSysOffsetPx),
        tocScrollState.viewportHeight,
        15,
      )
      : null),
    [tocVirtualEnabled, visibleTocItems.length, tocScrollState.scrollTop, tocScrollState.viewportHeight, tocSysOffsetPx],
  )

  const flushTocScroll = (force = false): void => {
    tocScrollRafRef.current = null
    const el = tocBodyRef.current
    if (el == null || !tocVirtualEnabled) return
    const st = Math.max(0, el.scrollTop)
    const vh = el.clientHeight > 0 ? el.clientHeight : 600
    const nextWin = computeFixedRowWindow(
      visibleTocItems.length,
      TOC_VIRTUAL_ROW_HEIGHT_PX,
      Math.max(0, st - tocSysOffsetPx),
      vh,
      15,
    )
    const prevWin = lastTocWinRef.current
    const vpChanged = Math.abs(vh - tocScrollStateRef.current.viewportHeight) >= 2
    if (force || nextWin.start !== prevWin.start || nextWin.end !== prevWin.end || vpChanged) {
      lastTocWinRef.current = { start: nextWin.start, end: nextWin.end }
      const next = { scrollTop: st, viewportHeight: vh }
      tocScrollStateRef.current = next
      setTocScrollState((prev) => (
        Math.abs(prev.scrollTop - next.scrollTop) < 1 && Math.abs(prev.viewportHeight - next.viewportHeight) < 1
          ? prev
          : next
      ))
    }
  }

  const handleTocScroll = (): void => {
    if (!tocVirtualEnabled || tocScrollRafRef.current != null) return
    if (typeof requestAnimationFrame === 'function') {
      tocScrollRafRef.current = requestAnimationFrame(() => flushTocScroll(false))
    } else {
      flushTocScroll(false)
    }
  }

  useEffect(() => {
    if (!tocOpen || !tocVirtualEnabled) return
    flushTocScroll(true)
  }, [tocOpen, tocVirtualEnabled, visibleTocItems.length])

  // 独立 useLayoutEffect 统一维护编辑页 ResizeObserver：rAF 合并 + >=2px 阈值更新，彻底杜绝 ref 回调 setState 引发的 React #185 死循环
  useLayoutEffect(() => {
    if (editingPageKey === '') {
      editingRoRef.current?.disconnect()
      editingRoRef.current = null
      setEditingInnerHeights((prev) => (Object.keys(prev).length === 0 ? prev : {}))
      return
    }
    const activeSet = new Set(
      editingPageKey.split(',').map((s) => Number(s)).filter((n) => Number.isFinite(n) && n > 0),
    )
    const pending = new Map<number, number>()
    let rafId = 0
    const flushHeights = (): void => {
      rafId = 0
      if (pending.size === 0) return
      const batch = Array.from(pending.entries())
      pending.clear()
      setEditingInnerHeights((prev) => {
        let changed = false
        let next = prev
        for (const [pn, hPx] of batch) {
          const oldH = next[pn]
          if (oldH == null || Math.abs(oldH - hPx) >= 2) {
            if (!changed) {
              next = { ...prev }
              changed = true
            }
            next[pn] = hPx
          }
        }
        return changed ? next : prev
      })
    }
    const scheduleFlush = (): void => {
      if (pending.size === 0 || rafId !== 0) return
      if (typeof requestAnimationFrame === 'function') {
        rafId = requestAnimationFrame(flushHeights)
      } else {
        flushHeights()
      }
    }
    for (const [pn, el] of editingInnerElsRef.current.entries()) {
      if (!activeSet.has(pn)) continue
      const hPx = Math.ceil(el.offsetHeight)
      if (hPx > 0) pending.set(pn, hPx)
    }
    scheduleFlush()
    if (typeof ResizeObserver === 'undefined') {
      return () => {
        if (rafId !== 0 && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId)
      }
    }
    const ro = new ResizeObserver((entries) => {
      for (const ent of entries) {
        const el = ent.target as HTMLElement
        const pn = Number(el.getAttribute('data-edit-page') ?? '')
        if (!Number.isFinite(pn) || pn <= 0 || !activeSet.has(pn)) continue
        const hPx = Math.ceil(el.offsetHeight || ent.contentRect.height)
        if (hPx > 0) pending.set(pn, hPx)
      }
      scheduleFlush()
    })
    editingRoRef.current = ro
    for (const [pn, el] of editingInnerElsRef.current.entries()) {
      if (activeSet.has(pn)) ro.observe(el)
    }
    return () => {
      if (rafId !== 0 && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId)
      ro.disconnect()
      editingRoRef.current = null
    }
  }, [editingPageKey])
  const curPageObj = pages[curPage - 1]
  const isOnCover = curPageObj?.kind === 'cover'
  const isOnToc = curPageObj?.kind === 'toc' && (curPageObj.tocKind == null || curPageObj.tocKind === 'main')
  const isOnLof = curPageObj?.kind === 'toc' && curPageObj.tocKind === 'lof'
  const isOnLot = curPageObj?.kind === 'toc' && curPageObj.tocKind === 'lot'

  const scrollCurrentMarkIntoView = (hit?: PreviewFindHit | null): void => {
    const seq = (findScrollSeqRef.current += 1)
    if (findScrollRafRef.current != null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(findScrollRafRef.current)
      findScrollRafRef.current = null
    }
    if (hit != null && hit.pageNum > 0) {
      jumpToPage(hit.pageNum)
    }
    if (typeof requestAnimationFrame !== 'function') return
    const tryFocusMark = (attempt: number): void => {
      if (findScrollSeqRef.current !== seq) return
      findScrollRafRef.current = null
      const canvas = canvasRef.current
      if (canvas == null) return
      let targetEl: HTMLElement | null = null
      if (hit != null && hit.pageNum > 0) {
        targetEl = canvas.querySelector<HTMLElement>(
          '[data-page-num="' + String(hit.pageNum) + '"] .sw-ap-mark.cur',
        )
      }
      if (targetEl == null) {
        targetEl = canvas.querySelector<HTMLElement>('.sw-ap-mark.cur')
      }
      if (targetEl == null && hit != null && hit.blockIdx === -1 && hit.nodeId !== '') {
        targetEl = canvas.querySelector<HTMLElement>(
          '[data-inline-node-id="' + hit.nodeId.replace(/"/g, '\\"') + '"]',
        )
      }
      if (targetEl != null) {
        const canvasRect = canvas.getBoundingClientRect()
        const targetRect = targetEl.getBoundingClientRect()
        canvas.scrollTop = computeCanvasCenterScrollTop(
          canvasRect.top,
          canvas.clientHeight,
          canvas.scrollTop,
          canvas.scrollHeight,
          targetRect.top,
          targetRect.height,
        )
        syncScrollState()
        return
      }
      if (attempt < 12) {
        findScrollRafRef.current = requestAnimationFrame(() => tryFocusMark(attempt + 1))
      }
    }
    findScrollRafRef.current = requestAnimationFrame(() => {
      if (findScrollSeqRef.current !== seq) return
      findScrollRafRef.current = requestAnimationFrame(() => tryFocusMark(0))
    })
  }

  // 输入关键字或切换大小写后自动精准定位至第 1 处命中（替换场景下同查询词不误跳回首处）
  const firstFindHit = findHits[0] ?? null
  useEffect(() => {
    if (!findOpen || findQuery === '') {
      lastAutoFindKeyRef.current = ''
      findScrollSeqRef.current += 1
      if (findScrollRafRef.current != null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(findScrollRafRef.current)
        findScrollRafRef.current = null
      }
      return
    }
    if (firstFindHit == null) return
    const qKey = (findCase ? '1' : '0') + '\0' + findQuery
    if (lastAutoFindKeyRef.current === qKey) return
    lastAutoFindKeyRef.current = qKey
    setFindIdx(0)
    scrollCurrentMarkIntoView(firstFindHit)
  }, [findOpen, findQuery, findCase, findHits.length, firstFindHit?.pageNum, firstFindHit?.blockIdx, firstFindHit?.occInBlock])

  const nodeTblModalDraft: NodeDraft | null = (() => {
    if (activeDraft?.kind === 'node' && (activeDraft.tblEdit != null || activeDraft.insertTableTarget != null)) {
      return activeDraft
    }
    for (const d of Object.values(drafts)) {
      if (d.kind === 'node' && (d.tblEdit != null || d.insertTableTarget != null)) {
        return d
      }
    }
    return null
  })()

  return renderAssemblePreviewModalView({ activateEmptySection, activateSingleBlock, activeBlockHostPageIdx, activeDraft, activeDraftKey, activeEditBlock, activeEditorFlushRef, applyPolishResult, applyStaticCtxDirective, bgPaginateProgress, bgPaginateStatusTextRef, canRedo, canUndo, canvasRef, captureExitAnchor, captureViewportAnchor, clearSelectionTracking, closeGuardOpen, cmtBusyKey, cmtCardRefs, cmtDelConfirmKey, cmtQuery, cmtSourceFilter, cmtStatusFilter, collapseTocStep, collapsedToc, commentChapterLabel, commentPanel, commentsDrawerMode, commentsLoading, commentsOpen, conflictDraftKeys, convertEmptyDraftsToDelete, copySelection, coverDraft, ctxCanConfirm, ctxMenu, ctxMenuRef, ctxNode, curPage, data, deletePreviewSelection, deleteProjectCommentItem, dialogRef, dirtyCount, dirtyDrafts, dirtyTitleIds, discardAllDrafts, dismissErrorBar, docFormat, draftsRef, editCoverOpen, editingInnerElsRef, editingInnerHeights, editingTitle, effectiveLayout, effectiveSpec, effectiveTocItems, emptyDraftNodeIds, err, executeSaveAllDrafts, exitActiveBlockEdit, expandTocStep, filteredProjectComments, findCase, findHits, findIdx, findInRef, findOpen, findQuery, findQueryRef, findReplaceBusy, findReplaceConfirm, findReplaceOpen, findReplaceText, firstCoverIdx, firstCoverPage, firstLofPage, firstLotPage, firstPageIdxByNodeId, firstTocPage, fitWidth, fitWidthModeRef, flushEditingTitleSync, flushPendingDraftSync, focusCommentsForNode, focusedCommentKey, forceSaveConflictDrafts, formatBusy, formatList, formatModalOpen, frozenDraftRef, fullscreen, getOrigFigureLayout, handleContextMenu, handleTocScroll, hasCustomFormat, hfEdit, hfSaving, hlNodeId, insertDirectiveForEditingTitle, insertPageGapDirective, isBackgroundPaginating, isFormatPainting: formatPainter.mode !== 'off', isFullscreen, isMobile, isOnCover, isOnLof, isOnLot, isOnToc, isPrewarming, isSingleBlockActive, jumpFromWarning, jumpToNode, jumpToPage, lastEffectiveSpecRef, lastSelectionRef, layout, loadPreview, loadProjectComments, loading, loadingInlineNodeId, locateCommentInCanvas, maskDownRef, mediaRev, modifyPageBreakDirective, mountCoverEditor, mountedNodeIds, multiCols, multiTrackW, multiVirtualWindow, nodeTblModalDraft, openCommentCount, openCommentsByNode, openInlineCover, openInlineNode, openPolishPanel, pageByNodeId, pageInput, pageRefs, pages, pendingDeleteCount, pendingDeleteSummary, pendingFigureLayouts, pendingTitles, performRedo, performUndo, polishPanel, prepareForPreviewFind, prewarmProgress, prewarmStatusTextRef, projectComments, projectionCacheRef, props, redoStackRef, refreshInlineCoverPreview, reloadConflictDrafts, renderPageContent, replaceInRef, requestClosePreview, requestSaveAllDrafts, resolveBodyItemBlockIdx, revalidating, reviewDisplay, reviewMode, saveAllErr, saveDeleteGuard, saveNoteModal, savingAll, scrollCurrentMarkIntoView, selBar, selectedFigureId, setActiveDraftKey, setActiveEditBlock, setActiveStaticNodeId, setCloseGuardOpen, setCmtDelConfirmKey, setCmtQuery, setCmtSourceFilter, setCmtStatusFilter, setCommentPanel, setCommentsOpen, setCtxMenu, setDocFormat, setDrafts, setEditCoverOpen, setFindCase, setFindIdx, setFindOpen, setFindQuery, setFindReplaceBusy, setFindReplaceConfirm, setFindReplaceOpen, setFindReplaceText, setFocusedCommentKey, setFormatModalOpen, setFullscreen: setFullscreenAnchored, setHfEdit, setHfSaving, setHistVer, setHlNodeId, setMediaRev, setPageInput, setPolishBusy, setPolishPanel, setReviewDisplay, setReviewMode, setSaveDeleteGuard, setSaveNoteModal, setSelectedFigureId, setSvgEditTarget, setTocOpen: setTocOpenAnchored, setTouchedGapPage, setViewMode, setWarnFilter, setWarnOpen, setZoom: setZoomAnchored, signNodeInPlace, signingId, singleVirtualWindow, stageFigureLayoutEdit, strippedPageIndices, svgEditTarget, switchLayout, switchProjectFormat, syncScrollState, tocBodyRef, tocCollapseState, tocDrawerMode, tocMeta, tocOpen, tocVirtualWindow, toggleProjectCommentStatus, toggleSinglePageSetup, toggleTocBranch, toggleWarnOpen, totalPages, touchedGapPage, unconfCount, undoPendingDeletes, undoStackRef, updateDraftMd, viewMode, visRange, visibleTocItems, warnBtnRef, warnCount, warnFilter, warnOpen, warnPos, zoom })
}
