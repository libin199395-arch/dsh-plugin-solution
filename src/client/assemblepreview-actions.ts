/**
 * 合稿全文预览基础类型、内联草稿加载保存、AI 润色与分节分页指令处理模块（零 Hook，从 assemblepreview.ts 拆出）。
 */
import { API, apiGet, apiPost } from './http.js'
import type { MdTable } from './mdtable.js'
import type { CachedTextSelection } from './ctxmenu-pos.js'
import { insertBlockAfter, replaceBlockSlice, type FocusTableHint, type BlockImageUploadTarget, type EditableBlock } from './blockeditor.js'
import { applyStaticBlockDirective, hasVisiblePreviewBody, parseEditableBlocks, removeDirectiveBlockSmart, splitParagraphWithDirectives, stripOrphanPendingTipsWhenBodyEmpty, wrapBlockWithDirectives, type BlockStyleMeta } from './blockparse.js'
import { applyTextBlockFormatToBlock, consumeSharedFormatPainter, getFormatPainterState } from './editor-format-painter.js'
import type { FormVarMenuField } from './unified-toolbar.js'
import { stripLeadingHeadingNumber } from '../headingnum.js'
import { renderCoverTable, type CoverPreviewLineLite } from './cover-render.js'
import type { CoverTableBlock, CoverTableStyle, ProjectFormCatalogLite } from './coverblock.js'
import { countLiteralOccurrences, pushBatchHistory, sameFigureLayoutState, stripMarkdownBlockMarkers, type FigureLayoutState, type HistoryChange, type HistoryEntry } from './preview-find-replace.js'
import { findEmptyDraftTargets } from './preview-node-delete.js'
import type { DocFormatRecord } from '../formatlib.js'
import type { TableCellSpec } from '../tablemerge.js'
import type { DocPreviewResult } from '../docgen.js'
import type { PreviewInitialOutlineItem } from './assemblepreview-cache.js'
import { formatSectionDirectiveComment, type DocPageOrientation, type DocPaperSize } from '../doc-metrics.js'
import { headingPrefixFor, type BodyPage, type PreviewFindHit, type SimPage } from './assemblepreview-paginate.js'
import { computeSinglePageSetupEdits, resolvePageEditableAnchor, type NodeMdPatch } from './section-pagesetup.js'
import type { PreviewSelBarState } from './block-selection-delete.js'
import {
  reconcilePartialSaveDraftsAndHistory,
  reconcileReloadedConflictDrafts,
  type SubmittedDraftSnapshot,
} from './preview-draft-reconcile.js'
export {
  reconcileDraftsAfterExternalReload,
  reconcilePartialSaveDraftsAndHistory,
  reconcileReloadedConflictDrafts,
  type PartialSaveReconcileInput,
  type PartialSaveReconcileResult,
  type ReconcilableCoverDraft,
  type ReconcilableDraft,
  type ReconcilableHistoryChange,
  type ReconcilableHistoryEntry,
  type ReconcilableNodeDraft,
  type ReconcileDraftsResult,
  type ReloadConflictDraftsInput,
  type ReloadConflictDraftsResult,
  type ReloadedConflictDraftEntry,
  type SubmittedDraftSnapshot,
} from './preview-draft-reconcile.js'

export const ZOOM_STEPS = [0.35, 0.5, 0.65, 0.75, 0.9, 1, 1.25, 1.5, 1.75, 2]

export interface AssemblePreviewModalProps {
  dir: string
  projectName?: string
  toast: (s: string) => void
  /** 点「确认合稿」：叠加或进入现有 AssembleSheet（审阅模式下自动勾选修订留痕版） */
  onProceedAssemble: (opts?: { trackChanges?: boolean }) => void
  /** 点「成品文件」：不关闭全文预览，将 AssembleSheet 叠加弹出在预览之上 */
  onOpenFiles?: () => void
  /** 点封面编辑器顶栏「版本管理」：打开主版本管理并自动定位选中文档封面 */
  onOpenCoverVersions?: () => void
  /** 外部变更序号（如工作台助手修改 SVG/节点内容后自增），触发媒体缓存刷新与无脏稿时的静默重载 */
  externalRev?: number
  /** 外部触发的预览内章节定位（如合稿提醒「定位 →」在预览内就地跳转） */
  jumpTarget?: { nodeId: string; seq: number } | null
  /** 当上层有叠加弹窗（如 AssembleSheet）打开时，暂停本层 Esc 与遮罩点击关闭 */
  suspended?: boolean
  /** 右键「跳转到对应节点」：关闭预览并定位选中节点 */
  onJumpToNode: (nodeId: string) => void
  /** 可选：旧版外部封面编辑回调（现已在预览上层内置封面编辑器，不再强制需要） */
  onEditCover?: () => void
  /** 就地保存或确认节点后通知主工作台刷新 */
  onRefresh: () => void
  /** 批注增删/状态切换后通知主工作台刷新顶栏「意见修订」未闭环计数 */
  onRevisionChanged?: () => void
  /** 将预览态未保存的章节草稿同步给外层（供「合稿 → 表格合集」导出时叠加最新改动） */
  onDraftsChange?: (drafts: Record<string, string>) => void
  /** 工作台内存中已有的章节大纲（首次无缓存加载期间先行呈现真实目录结构，零额外请求） */
  initialOutline?: readonly PreviewInitialOutlineItem[]
  onClose: () => void
  /** 复用主界面已有的可视化表格编辑器弹窗 */
  renderTableModal?: (opts: { initial: MdTable; isEdit: boolean; onApply: (t: MdTable) => void; onClose: () => void }) => unknown
}

/** 渲染封面表格（直接复用 cover-render.ts 的 renderCoverTable） */
export const renderCoverSimTable = renderCoverTable

export type NodeDraft = {
    kind: 'node'
    key: string
    nodeId: string
    title: string
    headingNum: string
    md: string
    origMd: string
    baseSha1?: string
    note: string
    focusQuery: string
    focusTableHint?: FocusTableHint | null
    focusSeq: number
    loading: boolean
    err: string
    imgBusy: boolean
    tblEdit: { table: MdTable; range: { start: number; end: number }; blockIdx?: number; source?: 'single-block' | 'section' } | null
    insertTableTarget: { block: EditableBlock | null; source?: 'single-block' | 'section' } | null
  }

export type CoverDraft = {
    kind: 'cover'
    key: '__cover__'
    md: string
    origMd: string
    coverType: string
    lines: CoverPreviewLineLite[]
    renderMode: 'values' | 'placeholder'
    formCatalog: ProjectFormCatalogLite | null
    aiSlotValues?: Record<string, string>
    aiGeneratingKeys?: string[]
    loading: boolean
    err: string
    tblEdit: { block: CoverTableBlock; borderless: boolean; tableStyle?: CoverTableStyle } | null
  }

export type InlineDraft = NodeDraft | CoverDraft

export type ActiveEditBlockState = {
    nodeId: string
    blockIdx: number
    caretOffset: number | null
    tableCell: { r: number; c: number } | null
    seq: number
  }

export function buildAssemblePreviewActionsPart1(ctx: { activeDraftKey: string; activeEditBlockRef: { current: ActiveEditBlockState | null }; activeEditorFlushRef: { current: (() => void) | null }; canvasRef: { current: HTMLDivElement | null }; captureExitAnchor: (preferredNodeId?: string) => void; conflictDraftKeysRef: { current: string[] }; data: (DocPreviewResult & { coverPreviewLines: CoverPreviewLineLite[] }) | null; dataRef: any; draftsRef: { current: Record<string, InlineDraft> }; editingTitleRef: { current: { nodeId: string; origTitle: string; draft: string } | null }; flushEditingTitleSync: () => boolean; flushPendingDraftSync: () => void; frozenDraftRef: { current: { nodeId: string; blockIdx: number; md: string; blockCount: number } | null }; getOrigCleanNodeTitle: (nodeId: string) => string; getOrigFigureLayout: (nodeId: string) => FigureLayoutState; headerFormLoadedRef: { current: boolean }; lastSaveNoteRef: { current: string }; lastSelectionRef: { current: CachedTextSelection | null }; loadPreview: any; openReqSeqRef: { current: number }; pendingDeleteIdsRef: { current: Set<string> }; pendingDraftSyncKeysRef: { current: Set<string> }; pendingDraftSyncTimerRef: any; pendingFigureLayoutsRef: { current: Record<string, FigureLayoutState> }; pendingInlineScrollRef: { current: {
    nodeId: string
    scrollTop: number
    origClientY: number
    query: string
    tableHint?: FocusTableHint | null
    capturedAtMs?: number
  } | null }; pendingTitlesRef: { current: Record<string, string> }; props: AssemblePreviewModalProps; redoStackRef: { current: HistoryEntry[] }; savingAll: boolean; selHideTimerRef: any; setActiveDraftKey: (value: (string) | ((prev: string) => string)) => void; setActiveEditBlock: (value: (ActiveEditBlockState | null) | ((prev: ActiveEditBlockState | null) => ActiveEditBlockState | null)) => void; setCloseGuardOpen: (value: (boolean) | ((prev: boolean) => boolean)) => void; setConflictDraftKeys: (value: (string[]) | ((prev: string[]) => string[])) => void; setDrafts: (value: (Record<string, InlineDraft>) | ((prev: Record<string, InlineDraft>) => Record<string, InlineDraft>)) => void; setEditingTitle: (value: ({ nodeId: string; origTitle: string; draft: string } | null) | ((prev: { nodeId: string; origTitle: string; draft: string } | null) => { nodeId: string; origTitle: string; draft: string } | null)) => void; setHeaderFormFields: (value: (FormVarMenuField[]) | ((prev: FormVarMenuField[]) => FormVarMenuField[])) => void; setHistVer: (value: (number) | ((prev: number) => number)) => void; setLoadingInlineNodeId: (value: (string) | ((prev: string) => string)) => void; setPendingDeleteIds: (value: (Set<string>) | ((prev: Set<string>) => Set<string>)) => void; setPendingFigureLayouts: (value: (Record<string, FigureLayoutState>) | ((prev: Record<string, FigureLayoutState>) => Record<string, FigureLayoutState>)) => void; setPendingTitles: (value: (Record<string, string>) | ((prev: Record<string, string>) => Record<string, string>)) => void; setSaveAllErr: (value: (string) | ((prev: string) => string)) => void; setSaveDeleteGuard: (value: ({ closeAfter: boolean } | null) | ((prev: { closeAfter: boolean } | null) => { closeAfter: boolean } | null)) => void; setSaveNoteModal: (value: ({ sub: string; closeAfter: boolean } | null) | ((prev: { sub: string; closeAfter: boolean } | null) => { sub: string; closeAfter: boolean } | null)) => void; setSavingAll: (value: (boolean) | ((prev: boolean) => boolean)) => void; setSelBar: (value: (PreviewSelBarState | null) | ((prev: PreviewSelBarState | null) => PreviewSelBarState | null)) => void; setSelectedFigureId: (value: (string) | ((prev: string) => string)) => void; setViewMode: (value: ('browse' | 'edit') | ((prev: 'browse' | 'edit') => 'browse' | 'edit')) => void; undoStackRef: { current: HistoryEntry[] }; updateDraftMd: (key: string, nextMd: string, recordHistory?: boolean, deferCommit?: boolean) => void }) {
  const { activeDraftKey, activeEditBlockRef, activeEditorFlushRef, canvasRef, captureExitAnchor, conflictDraftKeysRef, data, dataRef, draftsRef, editingTitleRef, flushEditingTitleSync, flushPendingDraftSync, frozenDraftRef, getOrigCleanNodeTitle, getOrigFigureLayout, headerFormLoadedRef, lastSaveNoteRef, lastSelectionRef, loadPreview, openReqSeqRef, pendingDeleteIdsRef, pendingDraftSyncKeysRef, pendingDraftSyncTimerRef, pendingFigureLayoutsRef, pendingInlineScrollRef, pendingTitlesRef, props, redoStackRef, savingAll, selHideTimerRef, setActiveDraftKey, setActiveEditBlock, setCloseGuardOpen, setConflictDraftKeys, setDrafts, setEditingTitle, setHeaderFormFields, setHistVer, setLoadingInlineNodeId, setPendingDeleteIds, setPendingFigureLayouts, setPendingTitles, setSaveAllErr, setSaveDeleteGuard, setSaveNoteModal, setSavingAll, setSelBar, setSelectedFigureId, setViewMode, undoStackRef, updateDraftMd } = ctx
const ensureNodeDraftSync = (nodeId: string): NodeDraft | null => {
    const existing = draftsRef.current[nodeId]
    if (existing != null && existing.kind === 'node' && !existing.loading) return existing
    const st = dataRef.current?.nodeStates[nodeId]
    if (st == null || !st.isText) return null
    const preloaded = dataRef.current?.nodeSources?.[nodeId]
    const rawMd = typeof preloaded === 'string'
      ? preloaded
      : (!st.hasOutput ? '' : null)
    if (rawMd == null) return null
    const preloadedSha1 = dataRef.current?.nodeSha1s?.[nodeId]
    const baseSha1 = typeof preloadedSha1 === 'string'
      ? preloadedSha1
      : (!st.hasOutput ? '' : undefined)
    const ready: NodeDraft = {
      kind: 'node',
      key: nodeId,
      nodeId,
      title: pendingTitlesRef.current[nodeId] ?? st.title,
      headingNum: st.headingNum,
      md: rawMd,
      origMd: rawMd,
      ...(baseSha1 !== undefined ? { baseSha1 } : {}),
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
    draftsRef.current = { ...draftsRef.current, [nodeId]: ready }
    setDrafts((prev) => (prev[nodeId] != null ? prev : { ...prev, [nodeId]: ready }))
    return ready
  }

  /** 真 Word 单块原地激活：0ms 就地激活目标块并落精确光标/单元格，整节其余块与后续页保持静态纸面 */
  const activateSingleBlock = (
    nodeId: string,
    blockIdx: number,
    caretOffset: number | null,
    tableCell: { r: number; c: number } | null,
    anchorEl?: HTMLElement | null,
    clientY?: number,
  ): boolean => {
    const d = ensureNodeDraftSync(nodeId)
    if (d == null) return false
    const curActive = activeEditBlockRef.current
    if (curActive != null && (curActive.nodeId !== nodeId || curActive.blockIdx !== blockIdx)) {
      activeEditorFlushRef.current?.()
      flushPendingDraftSync()
    }
    const canvas = canvasRef.current
    if (canvas != null) {
      const origClientY = anchorEl != null && anchorEl.isConnected
        ? anchorEl.getBoundingClientRect().top
        : (clientY ?? (canvas.getBoundingClientRect().top + 120))
      pendingInlineScrollRef.current = {
        nodeId,
        scrollTop: canvas.scrollTop,
        origClientY,
        query: '',
        tableHint: tableCell != null ? { cellText: '', rowTexts: [], colIdx: tableCell.c, headerTexts: [] } : null,
        capturedAtMs: Date.now(),
      }
    }
    const latestDraft = draftsRef.current[nodeId]
    const latestMd = latestDraft?.kind === 'node' ? latestDraft.md : d.md
    const fp = getFormatPainterState()
    if (fp.mode !== 'off' && fp.sample?.kind === 'text-block') {
      const blks = parseEditableBlocks(latestMd)
      const targetBlk = blks[blockIdx]
      if (targetBlk != null && (targetBlk.kind === 'paragraph' || targetBlk.kind === 'heading' || targetBlk.kind === 'caption')) {
        const nextBlkMd = applyTextBlockFormatToBlock(targetBlk, fp.sample)
        const nextMd = replaceBlockSlice(latestMd, targetBlk, nextBlkMd)
        updateDraftMd(nodeId, nextMd)
        consumeSharedFormatPainter()
        return true
      }
    }
    frozenDraftRef.current = {
      nodeId,
      blockIdx,
      md: latestMd,
      blockCount: parseEditableBlocks(latestMd).length,
    }
    const nextSeq = (openReqSeqRef.current += 1)
    setLoadingInlineNodeId('')
    setSelectedFigureId('')
    setViewMode('edit')
    setActiveDraftKey(nodeId)
    setActiveEditBlock({ nodeId, blockIdx, caretOffset, tableCell, seq: nextSeq })
    return true
  }

  /**
   * 点击空节占位行 `.sw-ap-emptysec` 入口：
   * 先自愈清理存量孤立【待确认】块（记入 undo 历史可撤销），再按剩余块数决定：
   *  - 0 块：干净展开单块空节编写入口（.sw-be-empty）；
   *  - 含分页/横版等控制块：打开整节编辑器，避免 onlyBlockIndex=0 卡死在控制块上。
   */
  const activateEmptySection = (
    nodeId: string,
    anchorEl?: HTMLElement | null,
    clientY?: number,
  ): void => {
    const d = ensureNodeDraftSync(nodeId)
    if (d == null) {
      void openInlineNode(nodeId, '', anchorEl, clientY, null)
      return
    }
    const latestDraft = draftsRef.current[nodeId]
    const latestMd = latestDraft?.kind === 'node' ? latestDraft.md : d.md
    let cleanedMd = latestMd
    if (!hasVisiblePreviewBody(latestMd)) {
      cleanedMd = stripOrphanPendingTipsWhenBodyEmpty(latestMd)
      if (cleanedMd !== latestMd) {
        updateDraftMd(nodeId, cleanedMd, true, false)
      }
    }
    const cleanedBlocks = parseEditableBlocks(cleanedMd)
    if (cleanedBlocks.length === 0) {
      activateSingleBlock(nodeId, 0, null, null, anchorEl, clientY)
    } else {
      if (activeEditBlockRef.current != null) {
        activeEditorFlushRef.current?.()
        flushPendingDraftSync()
        frozenDraftRef.current = null
        setActiveEditBlock(null)
      }
      void openInlineNode(nodeId, '', anchorEl, clientY, null)
    }
  }

  const openInlineNode = async (
    nodeId: string,
    query = '',
    anchorEl?: HTMLElement | null,
    clientY?: number,
    tableHint: FocusTableHint | null = null,
  ): Promise<void> => {
    const st = data?.nodeStates[nodeId]
    if (st == null || !st.isText) return
    const reqSeq = (openReqSeqRef.current += 1)
    const captureAnchor = (): { scrollTop: number; origClientY: number } | null => {
      const canvas = canvasRef.current
      if (canvas == null) return null
      const origClientY = anchorEl != null && anchorEl.isConnected
        ? anchorEl.getBoundingClientRect().top
        : (clientY ?? (canvas.getBoundingClientRect().top + 120))
      return { scrollTop: canvas.scrollTop, origClientY }
    }
    const existing = draftsRef.current[nodeId]
    if (existing != null && existing.kind === 'node') {
      const snap = captureAnchor()
      if (snap != null) {
        pendingInlineScrollRef.current = { nodeId, scrollTop: snap.scrollTop, origClientY: snap.origClientY, query, tableHint, capturedAtMs: Date.now() }
      }
      setLoadingInlineNodeId('')
      setViewMode('edit')
      setActiveDraftKey(nodeId)
      if (query !== '' || tableHint != null) {
        setDrafts((prev) => {
          const cur = prev[nodeId]
          if (cur == null || cur.kind !== 'node') return prev
          return { ...prev, [nodeId]: { ...cur, focusQuery: query, focusTableHint: tableHint, focusSeq: cur.focusSeq + 1 } }
        })
      }
      return
    }
    // 空章节（无产物）直接以空串初始化，避免请求 /artifact 报「产物不存在」
    if (!st.hasOutput) {
      const snap = captureAnchor()
      if (snap != null) {
        pendingInlineScrollRef.current = { nodeId, scrollTop: snap.scrollTop, origClientY: snap.origClientY, query, tableHint, capturedAtMs: Date.now() }
      }
      const readyDraft: NodeDraft = {
        kind: 'node',
        key: nodeId,
        nodeId,
        title: pendingTitlesRef.current[nodeId] ?? st.title,
        headingNum: st.headingNum,
        md: '',
        origMd: '',
        baseSha1: '',
        note: '',
        focusQuery: query,
        focusTableHint: tableHint,
        focusSeq: query !== '' || tableHint != null ? 1 : 0,
        loading: false,
        err: '',
        imgBusy: false,
        tblEdit: null,
        insertTableTarget: null,
      }
      draftsRef.current = { ...draftsRef.current, [nodeId]: readyDraft }
      setLoadingInlineNodeId('')
      setViewMode('edit')
      setActiveDraftKey(nodeId)
      setDrafts((prev) => ({ ...prev, [nodeId]: readyDraft }))
      return
    }
    // 静默拉取 /artifact，绝不提前写入加载占位草稿，避免纸页先塌缩再拉长
    setLoadingInlineNodeId(nodeId)
    try {
      const j = await apiGet<{ ok?: boolean; text?: string; sha1?: string; error?: string }>(
        API + '/artifact?dialog=' + encodeURIComponent(props.dir) + '&unit=' + encodeURIComponent(nodeId) + '&full=1',
      )
      if (openReqSeqRef.current !== reqSeq) return
      setLoadingInlineNodeId((cur) => (cur === nodeId ? '' : cur))
      if (j.ok !== true || typeof j.text !== 'string') {
        props.toast('读取节点内容失败：' + String(j.error ?? '未知错误'))
        return
      }
      const txt = j.text
      // 返回后再重采样一次原点击元素 clientY，抵消请求期间微滚偏差
      const snap = captureAnchor()
      if (snap != null) {
        pendingInlineScrollRef.current = { nodeId, scrollTop: snap.scrollTop, origClientY: snap.origClientY, query, tableHint, capturedAtMs: Date.now() }
      }
      const readyDraft: NodeDraft = {
        kind: 'node',
        key: nodeId,
        nodeId,
        title: pendingTitlesRef.current[nodeId] ?? st.title,
        headingNum: st.headingNum,
        md: txt,
        origMd: txt,
        ...(typeof j.sha1 === 'string' ? { baseSha1: j.sha1 } : {}),
        note: '',
        focusQuery: query,
        focusTableHint: tableHint,
        focusSeq: query !== '' || tableHint != null ? 1 : 0,
        loading: false,
        err: '',
        imgBusy: false,
        tblEdit: null,
        insertTableTarget: null,
      }
      // 同一渲染批次原子切换 DOM，由 useLayoutEffect 同步对齐滚动位置
      setViewMode('edit')
      setActiveDraftKey(nodeId)
      setDrafts((prev) => ({ ...prev, [nodeId]: readyDraft }))
    } catch (e) {
      if (openReqSeqRef.current !== reqSeq) return
      setLoadingInlineNodeId((cur) => (cur === nodeId ? '' : cur))
      props.toast('读取节点内容失败：' + (e instanceof Error ? e.message : String(e)))
    }
  }

  const openInlineCover = async (): Promise<void> => {
    setViewMode('edit')
    setActiveDraftKey('__cover__')
    if (draftsRef.current.__cover__ != null) return
    const initCover: CoverDraft = {
      kind: 'cover',
      key: '__cover__',
      md: '',
      origMd: '',
      coverType: '',
      lines: [],
      renderMode: 'values',
      formCatalog: null,
      loading: true,
      err: '',
      tblEdit: null,
    }
    setDrafts((prev) => ({ ...prev, __cover__: initCover }))
    try {
      const [cj, catJ] = await Promise.all([
        apiGet<{
          ok?: boolean
          md?: string
          type?: string
          id?: string
          current?: { id?: string; name?: string } | null
          lines?: CoverPreviewLineLite[]
          error?: string
        }>(
          API + '/cover?dialog=' + encodeURIComponent(props.dir),
        ),
        apiGet<{ ok?: boolean; fields?: ProjectFormCatalogLite['fields']; tables?: ProjectFormCatalogLite['tables'] }>(
          API + '/cover/form-catalog?dialog=' + encodeURIComponent(props.dir),
        ).catch(() => ({ ok: false as const })),
      ])
      if (cj.ok !== true) {
        setDrafts((prev) => {
          const cur = prev.__cover__
          if (cur == null || cur.kind !== 'cover') return prev
          return { ...prev, __cover__: { ...cur, loading: false, err: String(cj.error ?? '读取封面失败') } }
        })
        return
      }
      const md = String(cj.md ?? '')
      const catalog: ProjectFormCatalogLite | null = catJ.ok === true
        ? {
            fields: Array.isArray((catJ as { fields?: ProjectFormCatalogLite['fields'] }).fields) ? (catJ as { fields: ProjectFormCatalogLite['fields'] }).fields : [],
            tables: Array.isArray((catJ as { tables?: ProjectFormCatalogLite['tables'] }).tables) ? (catJ as { tables: ProjectFormCatalogLite['tables'] }).tables : [],
          }
        : null
      if (catalog != null && catalog.fields.length > 0) {
        headerFormLoadedRef.current = true
        setHeaderFormFields(catalog.fields)
      }
      setDrafts((prev) => {
        const cur = prev.__cover__
        if (cur == null || cur.kind !== 'cover') return prev
        return {
          ...prev,
          __cover__: {
            ...cur,
            loading: false,
            md,
            origMd: md,
            coverType: String(cj.current?.id ?? cj.current?.name ?? cj.id ?? cj.type ?? ''),
            lines: Array.isArray(cj.lines) ? cj.lines : [],
            formCatalog: catalog,
          },
        }
      })
    } catch (e) {
      setDrafts((prev) => {
        const cur = prev.__cover__
        if (cur == null || cur.kind !== 'cover') return prev
        return { ...prev, __cover__: { ...cur, loading: false, err: e instanceof Error ? e.message : String(e) } }
      })
    }
  }

  const executeSaveAllDrafts = async (
    noteOverride = '',
    opts?: { forceConflictKeys?: ReadonlySet<string> },
  ): Promise<boolean> => {
    if (savingAll) return false
    // 先把当前激活编辑块及正在编辑的章节标题刷入暂存态，彻底消除竞态丢改动
    activeEditorFlushRef.current?.()
    flushPendingDraftSync()
    flushEditingTitleSync()
    const delSet = pendingDeleteIdsRef.current
    const deleteIds = [...delSet]
    const targets = Object.values(draftsRef.current).filter(
      (d) => !d.loading && d.md !== d.origMd && !(d.kind === 'node' && delSet.has(d.nodeId)),
    )
    const submittedTitles = Object.keys(pendingTitlesRef.current)
      .filter((nid) => !delSet.has(nid) && pendingTitlesRef.current[nid] !== getOrigCleanNodeTitle(nid))
      .map((nid) => ({ nodeId: nid, title: pendingTitlesRef.current[nid] }))
    const submittedFigureLayouts = Object.keys(pendingFigureLayoutsRef.current)
      .filter((nid) => !delSet.has(nid) && !sameFigureLayoutState(pendingFigureLayoutsRef.current[nid], getOrigFigureLayout(nid)))
      .map((nid) => ({ nodeId: nid, layout: { ...pendingFigureLayoutsRef.current[nid] } }))
    if (targets.length === 0 && submittedTitles.length === 0 && submittedFigureLayouts.length === 0 && deleteIds.length === 0) {
      props.toast('暂无需要保存的改动')
      return true
    }
    setSavingAll(true)
    setSaveAllErr('')
    setConflictDraftKeys([])
    let savedCount = 0
    let removedCount = 0
    let deleteFailed = false
    let preservedShellNote = ''
    const submittedSnapshots: SubmittedDraftSnapshot[] = targets.map((d) => ({
      key: d.key,
      submittedMd: d.md,
    }))
    const savedKeys = new Set<string>()
    const savedTitleIds = new Set<string>()
    const savedFigureLayoutIds = new Set<string>()
    const savedSha1ByKey = new Map<string, string>()
    const removedIds = new Set<string>()
    const failedKeys = new Set<string>()
    const nextConflictKeys: string[] = []
    const errors: string[] = []
    const sharedNote = noteOverride.trim()
    lastSaveNoteRef.current = sharedNote
    for (const d of targets) {
      if (d.kind === 'cover' && d.md.trim() === '') {
        failedKeys.add(d.key)
        errors.push('封面：内容为空')
        continue
      }
      try {
        if (d.kind === 'cover') {
          const j = await apiPost<{
            ok?: boolean
            error?: string
            current?: { id?: string; name?: string } | null
            saved?: { id?: string; name?: string }
          }>(API + '/cover', {
            dialog: props.dir,
            type: d.coverType,
            md: d.md,
          })
          if (j.ok !== true) {
            failedKeys.add(d.key)
            errors.push('封面：' + String(j.error ?? '保存失败'))
            continue
          }
          const nextCoverType = String(j.current?.id || j.current?.name || j.saved?.id || j.saved?.name || d.coverType || '')
          if (nextCoverType !== d.coverType) {
            const curCov = draftsRef.current.__cover__
            if (curCov != null && curCov.kind === 'cover') {
              draftsRef.current = {
                ...draftsRef.current,
                __cover__: { ...curCov, coverType: nextCoverType },
              }
            }
            setDrafts((prev) => {
              const cur = prev.__cover__
              if (cur == null || cur.kind !== 'cover') return prev
              return { ...prev, __cover__: { ...cur, coverType: nextCoverType } }
            })
          }
          savedKeys.add(d.key)
          savedCount += 1
        } else {
          const trimmedNote = sharedNote !== '' ? sharedNote : d.note.trim()
          const isClearEmpty = d.md.trim() === ''
          const forceThis = opts?.forceConflictKeys?.has(d.key) === true
          const j = await apiPost<{
            ok?: boolean
            unchanged?: boolean
            cleared?: boolean
            n?: number
            sha1?: string
            code?: string
            error?: string
          }>(API + '/unit/artifact', {
            dialog: props.dir,
            id: d.nodeId,
            text: isClearEmpty ? '' : d.md,
            ...(isClearEmpty ? { allowEmpty: true } : {}),
            ...(trimmedNote !== '' ? { note: trimmedNote } : {}),
            ...(typeof d.baseSha1 === 'string' ? { expectedSha1: d.baseSha1 } : {}),
            ...(forceThis ? { forceOverwrite: true } : {}),
          })
          if (j.ok !== true) {
            failedKeys.add(d.key)
            if (j.code === 'ARTIFACT_CONFLICT') {
              nextConflictKeys.push(d.key)
            }
            errors.push(d.title + '：' + String(j.error ?? '保存失败'))
            continue
          }
          if (j.cleared === true) savedSha1ByKey.set(d.key, '')
          else if (typeof j.sha1 === 'string') savedSha1ByKey.set(d.key, j.sha1)
          savedKeys.add(d.key)
          savedCount += 1
        }
      } catch (e) {
        failedKeys.add(d.key)
        errors.push((d.kind === 'cover' ? '封面' : d.title) + '：' + (e instanceof Error ? e.message : String(e)))
      }
    }
    for (const t of submittedTitles) {
      try {
        const j = await apiPost<{ ok?: boolean; error?: string }>(API + '/unit/edit', {
          dialog: props.dir,
          id: t.nodeId,
          fields: { title: t.title },
          syncMergedParent: true,
        })
        if (j.ok !== true) {
          failedKeys.add('title:' + t.nodeId)
          errors.push(t.title + '（修改标题）：' + String(j.error ?? '保存失败'))
          continue
        }
        savedTitleIds.add(t.nodeId)
        if (!savedKeys.has(t.nodeId)) savedCount += 1
      } catch (e) {
        failedKeys.add('title:' + t.nodeId)
        errors.push(t.title + '（修改标题）：' + (e instanceof Error ? e.message : String(e)))
      }
    }
    for (const fig of submittedFigureLayouts) {
      try {
        const j = await apiPost<{ ok?: boolean; error?: string }>(API + '/unit/edit', {
          dialog: props.dir,
          id: fig.nodeId,
          fields: {
            imageWidth: fig.layout.width ?? null,
            imageAlign: fig.layout.align ?? null,
            imageRotate: fig.layout.rotate ?? 0,
          },
        })
        if (j.ok !== true) {
          failedKeys.add('figure:' + fig.nodeId)
          const st = dataRef.current?.nodeStates[fig.nodeId]
          errors.push((st?.title ?? fig.nodeId) + '（图节点排版）：' + String(j.error ?? '保存失败'))
          continue
        }
        savedFigureLayoutIds.add(fig.nodeId)
        if (!savedKeys.has(fig.nodeId) && !savedTitleIds.has(fig.nodeId)) savedCount += 1
      } catch (e) {
        failedKeys.add('figure:' + fig.nodeId)
        const st = dataRef.current?.nodeStates[fig.nodeId]
        errors.push((st?.title ?? fig.nodeId) + '（图节点排版）：' + (e instanceof Error ? e.message : String(e)))
      }
    }
    if (deleteIds.length > 0 && failedKeys.size === 0) {
      try {
        const j = await apiPost<{
          ok?: boolean
          removed?: string[]
          skipped?: Array<{ id: string; reason: string }>
          error?: string
        }>(API + '/units/batch-remove', {
          dialog: props.dir,
          ids: deleteIds,
        })
        if (j.ok !== true) {
          deleteFailed = true
          errors.push('删除节点失败：' + String(j.error ?? '未知错误'))
        } else {
          const actualRemoved = Array.isArray(j.removed) ? j.removed : deleteIds
          for (const id of actualRemoved) removedIds.add(id)
          removedCount = actualRemoved.length
          const shellSkips = (j.skipped ?? []).filter((s) => s.reason.includes('保留章外壳'))
          if (shellSkips.length > 0) {
            preservedShellNote = '（有 ' + String(shellSkips.length) + ' 个章含隐藏子节点，已保留章外壳）'
          }
        }
      } catch (e) {
        deleteFailed = true
        errors.push('删除节点失败：' + (e instanceof Error ? e.message : String(e)))
      }
    } else if (deleteIds.length > 0 && failedKeys.size > 0) {
      deleteFailed = true
    }

    const submittedTitleById = new Map<string, string>()
    for (const t of submittedTitles) submittedTitleById.set(t.nodeId, t.title)
    const nextPendingTitles: Record<string, string> = {}
    for (const [nid, val] of Object.entries(pendingTitlesRef.current)) {
      if (removedIds.has(nid)) continue
      if (savedTitleIds.has(nid) && val === submittedTitleById.get(nid)) continue
      nextPendingTitles[nid] = val
    }
    const submittedFigureById = new Map<string, FigureLayoutState>()
    for (const f of submittedFigureLayouts) submittedFigureById.set(f.nodeId, f.layout)
    const nextPendingFigureLayouts: Record<string, FigureLayoutState> = {}
    for (const [nid, val] of Object.entries(pendingFigureLayoutsRef.current)) {
      if (removedIds.has(nid)) continue
      if (savedFigureLayoutIds.has(nid) && sameFigureLayoutState(val, submittedFigureById.get(nid))) continue
      nextPendingFigureLayouts[nid] = val
    }

    const reconciled = reconcilePartialSaveDraftsAndHistory({
      drafts: draftsRef.current,
      submittedSnapshots,
      savedKeys,
      savedTitleIds,
      savedFigureLayoutIds,
      savedSha1ByKey,
      removedIds,
      undoStack: undoStackRef.current,
      redoStack: redoStackRef.current,
    })

    if (failedKeys.size === 0 && !deleteFailed) {
      const hasMidFlightChanges = Object.keys(reconciled.nextDrafts).length > 0
        || Object.keys(nextPendingTitles).length > 0
        || Object.keys(nextPendingFigureLayouts).length > 0
      pendingTitlesRef.current = hasMidFlightChanges ? nextPendingTitles : {}
      setPendingTitles(hasMidFlightChanges ? nextPendingTitles : {})
      pendingFigureLayoutsRef.current = hasMidFlightChanges ? nextPendingFigureLayouts : {}
      setPendingFigureLayouts(hasMidFlightChanges ? nextPendingFigureLayouts : {})
      if (!hasMidFlightChanges) {
        captureExitAnchor(activeDraftKey)
        frozenDraftRef.current = null
        setActiveEditBlock(null)
        draftsRef.current = {}
        setDrafts({})
        setActiveDraftKey('')
        undoStackRef.current = []
        redoStackRef.current = []
      } else {
        draftsRef.current = reconciled.nextDrafts
        setDrafts(reconciled.nextDrafts)
        if (activeDraftKey !== '' && reconciled.nextDrafts[activeDraftKey] == null) {
          setActiveDraftKey(Object.keys(reconciled.nextDrafts)[0] ?? '')
          if (activeEditBlockRef.current != null && reconciled.nextDrafts[activeEditBlockRef.current.nodeId] == null) {
            setActiveEditBlock(null)
          }
        }
        undoStackRef.current = reconciled.nextUndoStack
        redoStackRef.current = reconciled.nextRedoStack
      }
      pendingDeleteIdsRef.current = new Set()
      setPendingDeleteIds(new Set())
      setSaveDeleteGuard(null)
      setConflictDraftKeys([])
      setHistVer((v) => v + 1)
      if (removedCount > 0 && savedCount > 0) {
        props.toast('已保存 ' + String(savedCount) + ' 处修改并删除 ' + String(removedCount) + ' 个节点' + preservedShellNote)
      } else if (removedCount > 0) {
        props.toast('已删除 ' + String(removedCount) + ' 个节点并刷新大纲' + preservedShellNote)
      } else {
        props.toast('已全部保存 ' + String(savedCount) + ' 处修改并刷新预览')
      }
    } else {
      pendingTitlesRef.current = nextPendingTitles
      setPendingTitles(nextPendingTitles)
      pendingFigureLayoutsRef.current = nextPendingFigureLayouts
      setPendingFigureLayouts(nextPendingFigureLayouts)
      draftsRef.current = reconciled.nextDrafts
      setDrafts(reconciled.nextDrafts)
      if (activeDraftKey !== '' && reconciled.nextDrafts[activeDraftKey] == null) {
        const fallbackKey = Object.keys(reconciled.nextDrafts)[0] ?? ''
        setActiveDraftKey(fallbackKey)
        if (activeEditBlockRef.current != null && reconciled.nextDrafts[activeEditBlockRef.current.nodeId] == null) {
          setActiveEditBlock(null)
        }
      }
      if (savedCount > 0 || removedCount > 0 || savedTitleIds.size > 0 || savedFigureLayoutIds.size > 0 || reconciled.historyChanged) {
        undoStackRef.current = reconciled.nextUndoStack
        redoStackRef.current = reconciled.nextRedoStack
        setHistVer((v) => v + 1)
      }
      if (!deleteFailed && deleteIds.length > 0) {
        pendingDeleteIdsRef.current = new Set()
        setPendingDeleteIds(new Set())
      }
      setConflictDraftKeys(nextConflictKeys)
      setSaveAllErr(errors.join('；'))
      if (savedCount > 0 || removedCount > 0) {
        props.toast('部分操作已完成，另有错误：' + errors[0])
      }
    }
    setSavingAll(false)
    if (savedCount > 0 || removedCount > 0 || savedTitleIds.size > 0 || savedFigureLayoutIds.size > 0) {
      await loadPreview(true)
      props.onRefresh()
    }
    return failedKeys.size === 0 && !deleteFailed
  }

  /**
   * 统一保存入口（草稿条「保存修改」、Ctrl+S、关闭确认「保存并关闭」共用）：
   * - 先同步刷出当前激活块及章节标题的未提交输入；
   * - 若包含待删章/节点，弹出专属强防呆确认弹窗 PreviewSaveGuardModal；
   * - 若包含节点正文或标题改动，弹出全站统一的 VersionNoteModal 填写/确认版本备注后再保存；
   * - 若仅修改封面无节点变动，直接保存无需弹备注框。
   */
  const requestSaveAllDrafts = (opts?: { closeAfter?: boolean }): void => {
    if (savingAll) return
    activeEditorFlushRef.current?.()
    flushPendingDraftSync()
    flushEditingTitleSync()
    const delSet = pendingDeleteIdsRef.current
    const targets = Object.values(draftsRef.current).filter(
      (d) => !d.loading && d.md !== d.origMd && !(d.kind === 'node' && delSet.has(d.nodeId)),
    )
    const titleTargetIds = Object.keys(pendingTitlesRef.current).filter(
      (nid) => !delSet.has(nid) && pendingTitlesRef.current[nid] !== getOrigCleanNodeTitle(nid),
    )
    const figureTargetIds = Object.keys(pendingFigureLayoutsRef.current).filter(
      (nid) => !delSet.has(nid) && !sameFigureLayoutState(pendingFigureLayoutsRef.current[nid], getOrigFigureLayout(nid)),
    )
    if (targets.length === 0 && titleTargetIds.length === 0 && figureTargetIds.length === 0 && delSet.size === 0) {
      if (opts?.closeAfter === true) {
        setCloseGuardOpen(false)
        props.onClose()
      } else {
        props.toast('暂无需要保存的改动')
      }
      return
    }
    const emptyTargets = findEmptyDraftTargets(draftsRef.current, delSet)
    const emptyCovers = emptyTargets.filter((t) => t.kind === 'cover')
    if (emptyCovers.length > 0) {
      setCloseGuardOpen(false)
      setSaveAllErr('封面内容为空，无法保存为空文件（请补充封面内容，或撤销/放弃修改）')
      return
    }
    setSaveAllErr('')
    if (delSet.size > 0) {
      setCloseGuardOpen(false)
      setSaveDeleteGuard({ closeAfter: opts?.closeAfter === true })
      return
    }
    const hasNodeChanges = targets.some((d) => d.kind === 'node') || titleTargetIds.length > 0
    if (hasNodeChanges) {
      const titleTargetSet = new Set(titleTargetIds)
      const targetNodeIds = new Set<string>()
      const subParts: string[] = []
      for (const d of targets) {
        if (d.kind === 'cover') {
          subParts.push('封面')
          continue
        }
        targetNodeIds.add(d.nodeId)
        const titleText = pendingTitlesRef.current[d.nodeId] ?? d.title
        const label = (d.headingNum !== '' ? d.headingNum + ' ' : '') + titleText
        const tags: string[] = []
        if (titleTargetSet.has(d.nodeId)) tags.push('修改标题')
        if (d.md.trim() === '') tags.push('清空正文')
        subParts.push(tags.length > 0 ? label + '（' + tags.join('、') + '）' : label)
      }
      for (const nid of titleTargetIds) {
        if (targetNodeIds.has(nid)) continue
        const st = dataRef.current?.nodeStates[nid]
        const hNum = st?.headingNum ?? ''
        const titleText = pendingTitlesRef.current[nid] ?? st?.title ?? nid
        const label = (hNum !== '' ? hNum + ' ' : '') + titleText
        subParts.push(label + '（修改标题）')
      }
      setCloseGuardOpen(false)
      setSaveNoteModal({ sub: subParts.join('、'), closeAfter: opts?.closeAfter === true })
      return
    }
    void executeSaveAllDrafts('').then((ok) => {
      if (ok && opts?.closeAfter === true) {
        setCloseGuardOpen(false)
        props.onClose()
      }
    })
  }

  const convertEmptyDraftsToDelete = (): void => {
    if (savingAll) return
    activeEditorFlushRef.current?.()
    flushPendingDraftSync()
    const emptyTargets = findEmptyDraftTargets(draftsRef.current, pendingDeleteIdsRef.current)
    const emptyNodeIds = emptyTargets
      .filter((t): t is { key: string; kind: 'node'; nodeId: string; label: string } => t.kind === 'node' && t.nodeId != null)
      .map((t) => t.nodeId)
    if (emptyNodeIds.length === 0) {
      setSaveAllErr('')
      return
    }
    const beforeDel = [...pendingDeleteIdsRef.current]
    const nextDel = new Set<string>(beforeDel)
    const nodeStates = dataRef.current?.nodeStates ?? {}
    for (const id of emptyNodeIds) {
      nextDel.add(id)
      const mergedParentId = nodeStates[id]?.mergedParentId
      if (mergedParentId != null && mergedParentId !== '') {
        nextDel.add(mergedParentId)
      }
    }
    pushBatchHistory(undoStackRef.current, [], '空节转为待删除', Date.now(), 200, {
      before: beforeDel,
      after: [...nextDel],
    })
    redoStackRef.current = []
    pendingDeleteIdsRef.current = nextDel
    setPendingDeleteIds(nextDel)
    if (activeEditBlockRef.current != null && nextDel.has(activeEditBlockRef.current.nodeId)) {
      frozenDraftRef.current = null
      setActiveEditBlock(null)
    }
    if (activeDraftKey !== '' && nextDel.has(activeDraftKey)) {
      setActiveDraftKey('')
    }
    setHistVer((v) => v + 1)
    if (emptyTargets.some((t) => t.kind === 'cover')) {
      setSaveAllErr('空章节已转为待删除；封面内容仍为空，请补充封面内容后再保存')
    } else {
      setSaveAllErr('')
      setCloseGuardOpen(false)
      setSaveDeleteGuard({ closeAfter: false })
    }
  }

  const discardAllDrafts = (): void => {
    if (savingAll) return
    flushEditingTitleSync()
    if (pendingDraftSyncTimerRef.current != null) {
      clearTimeout(pendingDraftSyncTimerRef.current)
      pendingDraftSyncTimerRef.current = null
    }
    pendingDraftSyncKeysRef.current.clear()
    captureExitAnchor(activeDraftKey)
    frozenDraftRef.current = null
    editingTitleRef.current = null
    setEditingTitle(null)
    pendingTitlesRef.current = {}
    setPendingTitles({})
    pendingFigureLayoutsRef.current = {}
    setPendingFigureLayouts({})
    setSelectedFigureId('')
    setActiveEditBlock(null)
    draftsRef.current = {}
    setDrafts({})
    setActiveDraftKey('')
    pendingDeleteIdsRef.current = new Set()
    setPendingDeleteIds(new Set())
    setSaveDeleteGuard(null)
    setConflictDraftKeys([])
    setSaveAllErr('')
    undoStackRef.current = []
    redoStackRef.current = []
    setHistVer((v) => v + 1)
  }

  /** 仅重新拉取冲突章节最新正文与最新 baseSha1，清空其脏态与历史帧，绝对保留其他未冲突章节的未保存草稿 */
  const reloadConflictDrafts = async (): Promise<void> => {
    if (savingAll) return
    const keys = conflictDraftKeysRef.current.filter((k) => {
      const d = draftsRef.current[k]
      return d != null && d.kind === 'node'
    })
    if (keys.length === 0) {
      setConflictDraftKeys([])
      setSaveAllErr('')
      return
    }
    activeEditorFlushRef.current?.()
    flushPendingDraftSync()
    setSavingAll(true)
    const reloadedByKey = new Map<string, { md: string; baseSha1: string }>()
    const loadErrors: string[] = []
    try {
      for (const k of keys) {
        const d = draftsRef.current[k]
        if (d == null || d.kind !== 'node') continue
        try {
          const j = await apiGet<{ ok?: boolean; text?: string; sha1?: string; error?: string }>(
            API + '/artifact?dialog=' + encodeURIComponent(props.dir) + '&unit=' + encodeURIComponent(d.nodeId) + '&full=1',
          )
          if (j.ok !== true || typeof j.text !== 'string') {
            loadErrors.push(d.title + '：' + String(j.error ?? '读取最新正文失败'))
            continue
          }
          reloadedByKey.set(k, {
            md: j.text,
            baseSha1: typeof j.sha1 === 'string' ? j.sha1 : '',
          })
        } catch (e) {
          loadErrors.push(d.title + '：' + (e instanceof Error ? e.message : String(e)))
        }
      }
      if (reloadedByKey.size > 0) {
        const rec = reconcileReloadedConflictDrafts({
          drafts: draftsRef.current,
          reloadedByKey,
          undoStack: undoStackRef.current,
          redoStack: redoStackRef.current,
        })
        draftsRef.current = rec.nextDrafts
        setDrafts(rec.nextDrafts)
        undoStackRef.current = rec.nextUndoStack
        redoStackRef.current = rec.nextRedoStack
        const curActive = activeEditBlockRef.current
        if (curActive != null && reloadedByKey.has(curActive.nodeId)) {
          frozenDraftRef.current = null
          const freshMd = reloadedByKey.get(curActive.nodeId)!.md
          const cnt = parseEditableBlocks(freshMd).length
          if (cnt === 0 || curActive.blockIdx >= cnt) {
            setActiveEditBlock(null)
          }
        }
        setHistVer((v) => v + 1)
      }
      const remainKeys = keys.filter((k) => !reloadedByKey.has(k))
      setConflictDraftKeys(remainKeys)
      if (loadErrors.length > 0) {
        setSaveAllErr(loadErrors.join('；'))
      } else {
        setSaveAllErr('')
        props.toast('已加载 ' + String(reloadedByKey.size) + ' 个冲突章节最新内容（其余未冲突草稿已保留）')
      }
    } finally {
      setSavingAll(false)
    }
    if (reloadedByKey.size > 0) {
      await loadPreview(true)
      props.onRefresh()
    }
  }

  /** 对当前冲突章节显式传 forceOverwrite: true 重新落盘保存 */
  const forceSaveConflictDrafts = async (): Promise<void> => {
    if (savingAll) return
    const keys = conflictDraftKeysRef.current
    if (keys.length === 0) return
    await executeSaveAllDrafts(lastSaveNoteRef.current, { forceConflictKeys: new Set(keys) })
  }

  const clearSelectionTracking = (): void => {
    if (selHideTimerRef.current != null) {
      clearTimeout(selHideTimerRef.current)
      selHideTimerRef.current = null
    }
    lastSelectionRef.current = null
    setSelBar(null)
  }

  const snapshotSelectionForNode = (nodeId: string): void => {
    if (typeof window === 'undefined' || nodeId === '') return
    const live = (window.getSelection?.()?.toString() ?? '').trim()
    if (live !== '') {
      lastSelectionRef.current = { text: live, scopeId: nodeId, at: Date.now() }
    }
  }
  return { activateEmptySection, activateSingleBlock, clearSelectionTracking, convertEmptyDraftsToDelete, discardAllDrafts, ensureNodeDraftSync, executeSaveAllDrafts, forceSaveConflictDrafts, openInlineCover, openInlineNode, reloadConflictDrafts, requestSaveAllDrafts, snapshotSelectionForNode }
}

export function buildAssemblePreviewActionsPart2(ctx: { activeDraftKey: string; activeEditorFlushRef: { current: (() => void) | null }; capturePageSetupAnchor?: (pageNum: number, nodeId?: string) => void; clearSelectionTracking: () => void; data: (DocPreviewResult & { coverPreviewLines: CoverPreviewLineLite[] }) | null; dataRef: any; draftsRef: { current: Record<string, InlineDraft> }; editingTitle: {
    nodeId: string
    origTitle: string
    draft: string
  } | null; editingTitleRef: { current: { nodeId: string; origTitle: string; draft: string } | null }; ensureNodeDraftSync: (nodeId: string) => NodeDraft | null; flushEditingTitleSync: () => boolean; flushPendingDraftSync: () => void; frozenDraftRef: { current: { nodeId: string; blockIdx: number; md: string; blockCount: number } | null }; polishPanel: {
    x: number
    y: number
    nodeId: string
    selectedText: string
    isPartial?: boolean
  } | null; props: AssemblePreviewModalProps; setActiveDraftKey: (value: (string) | ((prev: string) => string)) => void; setActiveEditBlock: (value: (ActiveEditBlockState | null) | ((prev: ActiveEditBlockState | null) => ActiveEditBlockState | null)) => void; setCtxMenu: (value: ({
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
  } | null)) => void; setDrafts: (value: (Record<string, InlineDraft>) | ((prev: Record<string, InlineDraft>) => Record<string, InlineDraft>)) => void; setPolishPanel: (value: ({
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
  } | null)) => void; docBaseOrientationRef: { current: DocPageOrientation }; docBasePaperSizeRef: { current: DocPaperSize }; pagesRef: { current: SimPage[] }; redoStackRef: { current: HistoryEntry[] }; repackPagesWithPatchesRef: { current: ((patches: readonly NodeMdPatch[], hints?: { stopAfterBodyPageCount?: number }) => SimPage[] | null) | null }; setHistVer: (value: (number) | ((prev: number) => number)) => void; setTouchedGapPage: (value: (number | null) | ((prev: number | null) => number | null)) => void; setViewMode: (value: ('browse' | 'edit') | ((prev: 'browse' | 'edit') => 'browse' | 'edit')) => void; undoStackRef: { current: HistoryEntry[] }; updateDraftMd: any }) {
  const { activeDraftKey, activeEditorFlushRef, capturePageSetupAnchor, clearSelectionTracking, data, dataRef, docBaseOrientationRef, docBasePaperSizeRef, draftsRef, editingTitle, editingTitleRef, ensureNodeDraftSync, flushEditingTitleSync, flushPendingDraftSync, frozenDraftRef, pagesRef, polishPanel, props, redoStackRef, repackPagesWithPatchesRef, setActiveDraftKey, setActiveEditBlock, setCtxMenu, setDrafts, setHistVer, setPolishPanel, setTouchedGapPage, setViewMode, undoStackRef, updateDraftMd } = ctx
const openPolishPanel = (x: number, y: number, nodeId: string, selectedText: string, isPartial = false): void => {
    activeEditorFlushRef.current?.()
    flushPendingDraftSync()
    const clean = selectedText.trim()
    if (clean === '') return
    setCtxMenu(null)
    clearSelectionTracking()
    setPolishPanel({ x, y, nodeId, selectedText: clean, isPartial })
  }

  const replaceNormalizedInMd = (rawMd: string, needle: string, replacement: string): string | null => {
    const directIdx = rawMd.indexOf(needle)
    if (directIdx >= 0) return rawMd.slice(0, directIdx) + replacement + rawMd.slice(directIdx + needle.length)
    // 忽略 ** / 〖粗〗 / * / <u> / ~~ 等行内标记映射回原文区间
    let clean = ''
    const map: number[] = []
    let i = 0
    while (i < rawMd.length) {
      if (rawMd.startsWith('〖粗〗', i) || rawMd.startsWith('【粗】', i)) { i += 3; continue }
      if (rawMd.startsWith('〖/粗〗', i) || rawMd.startsWith('【/粗】', i)) { i += 4; continue }
      if (rawMd.startsWith('**', i) || rawMd.startsWith('~~', i) || rawMd.startsWith('__', i)) { i += 2; continue }
      if (rawMd.startsWith('<u>', i)) { i += 3; continue }
      if (rawMd.startsWith('</u>', i)) { i += 4; continue }
      if (rawMd[i] === '*') { i += 1; continue }
      clean += rawMd[i]
      map.push(i)
      i += 1
    }
    const cleanNeedle = needle.replace(/\s+/g, ' ').trim()
    let hit = clean.indexOf(needle)
    let hitLen = needle.length
    if (hit < 0 && cleanNeedle !== '') {
      hit = clean.indexOf(cleanNeedle)
      hitLen = cleanNeedle.length
    }
    if (hit < 0 || hit + hitLen - 1 >= map.length) return null
    const startRaw = map[hit]
    const endRaw = map[hit + hitLen - 1] + 1
    return rawMd.slice(0, startRaw) + replacement + rawMd.slice(endRaw)
  }

  const applyPolishResult = async (resultText: string): Promise<void> => {
    if (polishPanel == null) return
    const { nodeId, selectedText } = polishPanel
    const st = data?.nodeStates[nodeId]
    if (st == null || !st.isText) return
    let baseMd = ''
    const existing = draftsRef.current[nodeId]
    if (existing != null && existing.kind === 'node' && !existing.loading) {
      baseMd = existing.md
    } else {
      const j = await apiGet<{ ok?: boolean; text?: string; sha1?: string; error?: string }>(
        API + '/artifact?dialog=' + encodeURIComponent(props.dir) + '&unit=' + encodeURIComponent(nodeId) + '&full=1',
      )
      if (j.ok !== true || typeof j.text !== 'string') {
        throw new Error(String(j.error ?? '读取节点原文失败'))
      }
      baseMd = j.text
      const initDraft: NodeDraft = {
        kind: 'node',
        key: nodeId,
        nodeId,
        title: st.title,
        headingNum: st.headingNum,
        md: baseMd,
        origMd: baseMd,
        ...(typeof j.sha1 === 'string' ? { baseSha1: j.sha1 } : {}),
        note: '',
        focusQuery: '',
        focusSeq: 0,
        loading: false,
        err: '',
        imgBusy: false,
        tblEdit: null,
        insertTableTarget: null,
      }
      draftsRef.current = { ...draftsRef.current, [nodeId]: initDraft }
      setDrafts((prev) => ({ ...prev, [nodeId]: initDraft }))
    }
    const nextMd = replaceNormalizedInMd(baseMd, selectedText, resultText)
    if (nextMd == null) {
      throw new Error('未能在源文档中精确定位选中片段，请尝试框选连续正文后重试')
    }
    setViewMode('edit')
    setActiveDraftKey(nodeId)
    updateDraftMd(nodeId, nextMd, true)
    setPolishPanel(null)
    props.toast('已采纳润色结果到草稿池（可 Ctrl+Z 撤回或点「全部保存」）')
  }

  const handleInlineUploadImage = async (nodeId: string, file: File, target: BlockImageUploadTarget): Promise<void> => {
    const curDraft = draftsRef.current[nodeId]
    if (curDraft == null || curDraft.kind !== 'node') return
    const isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name)
    setDrafts((prev) => {
      const c = prev[nodeId]
      return c?.kind === 'node' ? { ...prev, [nodeId]: { ...c, imgBusy: true, err: '' } } : prev
    })
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(String(reader.result ?? ''))
        reader.onerror = () => reject(new Error(isPdf ? '读取 PDF 失败' : '读取图片失败'))
        reader.readAsDataURL(file)
      })
      let imgMd = ''
      if (isPdf) {
        const j = await apiPost<{ ok?: boolean; relPaths?: string[]; markdown?: string; error?: string }>(API + '/unit/editor-pdf-images', {
          dialog: props.dir,
          data: dataUrl,
          name: file.name,
        })
        if (j.ok !== true || typeof j.markdown !== 'string' || j.markdown.trim() === '') {
          setDrafts((prev) => {
            const c = prev[nodeId]
            return c?.kind === 'node' ? { ...prev, [nodeId]: { ...c, imgBusy: false, err: String(j.error ?? '提取 PDF 图片失败') } } : prev
          })
          return
        }
        imgMd = j.markdown
      } else {
        const j = await apiPost<{ ok?: boolean; relPath?: string; error?: string }>(API + '/unit/editor-image', {
          dialog: props.dir,
          id: nodeId,
          data: dataUrl,
          name: file.name,
        })
        if (j.ok !== true || !j.relPath) {
          setDrafts((prev) => {
            const c = prev[nodeId]
            return c?.kind === 'node' ? { ...prev, [nodeId]: { ...c, imgBusy: false, err: String(j.error ?? '上传图片失败') } } : prev
          })
          return
        }
        // 插入图片默认不带文件名图注；替换已有图片时保留原图注
        const alt = target.mode === 'replace' ? target.block.alt : ''
        imgMd = '![' + alt + '](' + j.relPath + ')'
      }
      const latest = draftsRef.current[nodeId]
      if (latest?.kind === 'node') {
        const nextMd = target.mode === 'replace'
          ? replaceBlockSlice(latest.md, target.block, imgMd)
          : insertBlockAfter(latest.md, target.block, imgMd)
        updateDraftMd(nodeId, nextMd)
      }
      setDrafts((prev) => {
        const c = prev[nodeId]
        return c?.kind === 'node' ? { ...prev, [nodeId]: { ...c, imgBusy: false } } : prev
      })
    } catch (e) {
      setDrafts((prev) => {
        const c = prev[nodeId]
        return c?.kind === 'node' ? { ...prev, [nodeId]: { ...c, imgBusy: false, err: e instanceof Error ? e.message : String(e) } } : prev
      })
    }
  }

  const ensureNodeDraftLoaded = async (nodeId: string): Promise<NodeDraft | null> => {
    const syncDraft = ensureNodeDraftSync(nodeId)
    if (syncDraft != null) return syncDraft
    const existing = draftsRef.current[nodeId]
    if (existing != null && existing.kind === 'node' && !existing.loading) return existing
    const st = dataRef.current?.nodeStates[nodeId]
    if (st == null || !st.isText) return null
    try {
      const j = await apiGet<{ ok?: boolean; text?: string; sha1?: string; error?: string }>(
        API + '/artifact?dialog=' + encodeURIComponent(props.dir) + '&unit=' + encodeURIComponent(nodeId) + '&full=1',
      )
      if (j.ok !== true || typeof j.text !== 'string') {
        props.toast('读取节点正文失败：' + String(j.error ?? '未知错误'))
        return null
      }
      const created: NodeDraft = {
        kind: 'node',
        key: nodeId,
        nodeId,
        title: st.title,
        headingNum: st.headingNum,
        md: j.text,
        origMd: j.text,
        ...(typeof j.sha1 === 'string' ? { baseSha1: j.sha1 } : {}),
        note: '',
        focusQuery: '',
        focusSeq: 0,
        loading: false,
        err: '',
        imgBusy: false,
        tblEdit: null,
        insertTableTarget: null,
      }
      draftsRef.current = { ...draftsRef.current, [nodeId]: created }
      setDrafts((prev) => ({ ...prev, [nodeId]: created }))
      return created
    } catch (e) {
      props.toast('读取节点正文失败：' + (e instanceof Error ? e.message : String(e)))
      return null
    }
  }

  const findPlainMatchRangeInMd = (raw: string, needle: string): [number, number] | null => {
    const cleanNeedle = needle.trim()
    if (cleanNeedle === '') return null
    const direct = raw.indexOf(cleanNeedle)
    if (direct >= 0) return [direct, direct + cleanNeedle.length]
    let clean = ''
    const map: number[] = []
    let i = 0
    while (i < raw.length) {
      if (raw.startsWith('〖粗〗', i) || raw.startsWith('【粗】', i)) { i += 3; continue }
      if (raw.startsWith('〖/粗〗', i) || raw.startsWith('【/粗】', i)) { i += 4; continue }
      if (raw.startsWith('**', i) || raw.startsWith('~~', i) || raw.startsWith('__', i)) { i += 2; continue }
      if (raw.startsWith('<u>', i)) { i += 3; continue }
      if (raw.startsWith('</u>', i)) { i += 4; continue }
      if (raw[i] === '*') { i += 1; continue }
      clean += raw[i]
      map.push(i)
      i += 1
    }
    const hit = clean.indexOf(cleanNeedle)
    if (hit < 0 || hit + cleanNeedle.length - 1 >= map.length) return null
    return [map[hit], map[hit + cleanNeedle.length - 1] + 1]
  }

  const modifyPageBreakDirective = async (
    nodeId: string,
    ordinal: number,
    action: 'delete' | 'landscape' | 'portrait',
  ): Promise<void> => {
    if (nodeId === '') return
    const d = await ensureNodeDraftLoaded(nodeId)
    if (d == null) return
    const blks = parseEditableBlocks(d.md)
    let seen = 0
    let targetIdx = -1
    for (let i = 0; i < blks.length; i += 1) {
      if (blks[i].kind === 'pagebreak' || blks[i].kind === 'orientation') {
        if (seen === ordinal) { targetIdx = i; break }
        seen += 1
      }
    }
    if (targetIdx < 0) {
      props.toast('未定位到对应分节指令，请直接进入该节编辑')
      return
    }
    const targetBlk = blks[targetIdx]
    const nextMd = action === 'delete'
      ? removeDirectiveBlockSmart(d.md, blks, targetIdx).next
      : replaceBlockSlice(
        d.md,
        targetBlk,
        formatSectionDirectiveComment(action, targetBlk.kind === 'orientation' ? targetBlk.paperSize : undefined),
      )
    if (nextMd === d.md) return
    if (activeDraftKey === nodeId) {
      frozenDraftRef.current = null
      setActiveEditBlock(null)
      setActiveDraftKey('')
    }
    updateDraftMd(nodeId, nextMd, true)
    props.toast(
      action === 'delete'
        ? '已删除该处分节/分页符（Ctrl+Z 可撤回）'
        : (action === 'landscape' ? '已切换下页为横向 (A4 横)（Ctrl+Z 可撤回）' : '已切换下页为纵向 (A4 纵)（Ctrl+Z 可撤回）'),
    )
  }

  const insertPageGapDirective = async (
    nextPg: BodyPage,
    directive: string,
    toastMsg: string,
  ): Promise<void> => {
    const firstWithNode = nextPg.items.find((it) => it.sourceNodeId != null && it.sourceNodeId !== '')
    const targetNodeId = firstWithNode?.sourceNodeId ?? ''
    if (targetNodeId === '') {
      props.toast('当前页未关联可编辑节点')
      return
    }
    const d = await ensureNodeDraftLoaded(targetNodeId)
    if (d == null) return
    const eol = d.md.includes('\r\n') ? '\r\n' : '\n'
    const sep = eol + eol
    const blks = parseEditableBlocks(d.md)
    let nextMd: string | null = null

    const anchorItem = nextPg.items.find((it) => it.sourceNodeId === targetNodeId && !(it.kind === 'para' && it.continued === true))
    if (anchorItem != null) {
      if (anchorItem.kind === 'heading' && anchorItem.isNodeHeading === true) {
        nextMd = d.md.trimStart().startsWith(directive) ? d.md : (directive + sep + d.md.replace(/^(?:\r?\n)+/, ''))
      } else if (anchorItem.kind === 'para' || anchorItem.kind === 'heading') {
        const needle = anchorItem.text.trim().slice(0, 36)
        const hit = blks.find((b) => (b.kind === 'paragraph' || b.kind === 'heading') && findPlainMatchRangeInMd(b.text, needle) != null)
        if (hit != null) nextMd = wrapBlockWithDirectives(d.md, hit, directive)
      } else if (anchorItem.kind === 'image') {
        const hit = blks.find((b) => b.kind === 'image' && b.path === anchorItem.path)
        if (hit != null) nextMd = wrapBlockWithDirectives(d.md, hit, directive)
      } else if (anchorItem.kind === 'table') {
        const firstCell = (anchorItem.rows[0]?.[0] ?? anchorItem.rows[1]?.[0] ?? '').trim().slice(0, 24)
        const hit = blks.find((b) => b.kind === 'table' && (firstCell === '' || b.headers.some((c) => c.includes(firstCell)) || b.rows.some((r) => r.some((c) => c.includes(firstCell)))))
        if (hit != null) nextMd = wrapBlockWithDirectives(d.md, hit, directive)
      }
    } else {
      const contPara = nextPg.items.find((it) => it.sourceNodeId === targetNodeId && it.kind === 'para' && it.continued === true)
      if (contPara != null && contPara.kind === 'para') {
        const needle = contPara.text.trim().slice(0, 28)
        for (const b of blks) {
          if (b.kind !== 'paragraph') continue
          const range = findPlainMatchRangeInMd(b.text, needle)
          if (range != null) {
            if (range[0] > 0) {
              const style: BlockStyleMeta = {
                font: b.font, size: b.size, align: b.align,
                firstLineIndent: b.firstLineIndent, lineSpacing: b.lineSpacing, color: b.color,
              }
              const splitMd = splitParagraphWithDirectives(style, b.text.slice(0, range[0]), '', b.text.slice(range[0]), directive, undefined, eol)
              nextMd = replaceBlockSlice(d.md, b, splitMd)
            } else {
              nextMd = wrapBlockWithDirectives(d.md, b, directive)
            }
            break
          }
        }
      }
    }
    if (nextMd == null) {
      nextMd = d.md.trimStart().startsWith(directive) ? d.md : (directive + sep + d.md.replace(/^(?:\r?\n)+/, ''))
    }
    if (nextMd === d.md) return
    if (activeDraftKey === targetNodeId) {
      frozenDraftRef.current = null
      setActiveEditBlock(null)
      setActiveDraftKey('')
    }
    setTouchedGapPage(null)
    updateDraftMd(targetNodeId, nextMd, true)
    props.toast(toastMsg + '（Ctrl+Z 可撤回）')
  }

  /** 解析节点主标题插入分节/分页指令的目标文本节点（纯容器模块自动定位到本章首个可编辑正文节） */
  const resolveHeadingDirectiveTarget = (
    nodeId: string,
  ): { targetNodeId: string; redirectedLabel: string } | null => {
    if (data == null) return null
    const st = data.nodeStates[nodeId]
    if (st != null && st.kind === 'task' && st.isText) {
      return { targetNodeId: nodeId, redirectedLabel: '' }
    }
    const toc = data.tocItems
    const modIdx = toc.findIndex((t) => t.id === nodeId)
    const modLv = modIdx >= 0 ? toc[modIdx].level : 0
    if (modIdx >= 0) {
      for (let k = modIdx + 1; k < toc.length; k += 1) {
        const t = toc[k]
        if (t.isSubHeading) continue
        if (t.level <= modLv) break
        const cst = data.nodeStates[t.id]
        if (cst != null && cst.kind === 'task' && cst.isText) {
          return {
            targetNodeId: t.id,
            redirectedLabel: '（已插入至本章首个正文节「' + t.title + '」之前）',
          }
        }
      }
    }
    return null
  }

  const applyStaticCtxDirective = async (
    nodeId: string,
    selectedText: string,
    blockText: string,
    beforeDir: string,
    afterDir?: string,
    toastMsg = '已插入分节符',
    targetOpts?: { blockIdx?: number | null; isNodeHeading?: boolean },
  ): Promise<void> => {
    flushEditingTitleSync()

    // 分支 A：节点主标题（含纯容器章节标题自动重定向到首个正文节）
    if (targetOpts?.isNodeHeading === true) {
      const resolved = resolveHeadingDirectiveTarget(nodeId)
      if (resolved == null) {
        props.toast('当前章节下暂无可编辑正文节，无法插入分节/分页符')
        return
      }
      const { targetNodeId, redirectedLabel } = resolved
      const d = await ensureNodeDraftLoaded(targetNodeId)
      if (d == null) return
      const applied = applyStaticBlockDirective(d.md, {
        beforeDir,
        afterDir,
        isNodeHeading: true,
      })
      if (!applied.changed) {
        props.toast('该标题前已存在相同指令')
        return
      }
      if (activeDraftKey === targetNodeId) {
        frozenDraftRef.current = null
        setActiveEditBlock(null)
        setActiveDraftKey('')
      }
      updateDraftMd(targetNodeId, applied.md, true)
      props.toast(toastMsg + redirectedLabel + '（Ctrl+Z 可撤回）')
      return
    }

    const d = await ensureNodeDraftLoaded(nodeId)
    if (d == null) return
    const eol = d.md.includes('\r\n') ? '\r\n' : '\n'
    const sep = eol + eol
    const blks = parseEditableBlocks(d.md)
    const cleanSel = selectedText.trim()
    const blockIdx = targetOpts?.blockIdx ?? null
    let nextMd: string | null = null

    const tryApplySelectionOnBlock = (b: EditableBlock): string | null => {
      if (b.kind === 'paragraph') {
        const hit = findPlainMatchRangeInMd(b.text, cleanSel)
        if (hit != null) {
          const style: BlockStyleMeta = {
            font: b.font, size: b.size, align: b.align,
            firstLineIndent: b.firstLineIndent, lineSpacing: b.lineSpacing, color: b.color,
          }
          const splitMd = splitParagraphWithDirectives(
            style,
            b.text.slice(0, hit[0]),
            b.text.slice(hit[0], hit[1]),
            b.text.slice(hit[1]),
            beforeDir,
            afterDir,
            eol,
          )
          return replaceBlockSlice(d.md, b, splitMd)
        }
      } else if ((b.kind === 'heading' || b.kind === 'caption') && findPlainMatchRangeInMd(b.text, cleanSel) != null) {
        return wrapBlockWithDirectives(d.md, b, beforeDir, afterDir)
      }
      return null
    }

    // 分支 B：存在正文选区且非节点主标题，优先在 blks[blockIdx] 精准匹配
    if (cleanSel !== '') {
      if (blockIdx != null && blks[blockIdx] != null) {
        nextMd = tryApplySelectionOnBlock(blks[blockIdx])
      }
      if (nextMd == null) {
        for (const b of blks) {
          const matched = tryApplySelectionOnBlock(b)
          if (matched != null) {
            nextMd = matched
            break
          }
        }
      }
    }

    // 分支 C：精确 blockIdx 定向包裹（覆盖段落/标题/题注/表格/图片五类块，并保护图表与题注不被拆散）
    if (nextMd == null && blockIdx != null && blks[blockIdx] != null) {
      const applied = applyStaticBlockDirective(d.md, {
        beforeDir,
        afterDir,
        blockIdx,
      })
      nextMd = applied.md
    }

    // 分支 D：无 blockIdx 时的文本匹配回落
    if (nextMd == null && blockText.trim() !== '') {
      const rawNeedle = blockText.trim().slice(0, 36)
      const strippedNeedle = stripLeadingHeadingNumber(blockText.trim()).slice(0, 36)
      const hit = blks.find((b) =>
        (b.kind === 'paragraph' || b.kind === 'heading' || b.kind === 'caption')
        && (findPlainMatchRangeInMd(b.text, rawNeedle) != null
          || (strippedNeedle !== '' && strippedNeedle !== rawNeedle && findPlainMatchRangeInMd(b.text, strippedNeedle) != null)),
      )
      if (hit != null) nextMd = wrapBlockWithDirectives(d.md, hit, beforeDir, afterDir)
    }

    if (nextMd == null) {
      const trimmed = d.md.trim()
      const normBefore = beforeDir.trim()
      const normAfter = (afterDir ?? '').trim()
      const needBefore = normBefore !== '' && !trimmed.startsWith(normBefore)
      const needAfter = normAfter !== '' && !trimmed.endsWith(normAfter)
      if (!needBefore && !needAfter) {
        nextMd = d.md
      } else {
        nextMd = (needBefore ? normBefore + sep : '')
          + trimmed
          + (needAfter ? sep + normAfter : '')
      }
    }
    if (nextMd === d.md) {
      props.toast('该位置已存在相同分节/分页指令')
      return
    }
    if (activeDraftKey === nodeId) {
      frozenDraftRef.current = null
      setActiveEditBlock(null)
      setActiveDraftKey('')
    }
    updateDraftMd(nodeId, nextMd, true)
    props.toast(toastMsg + '（Ctrl+Z 可撤回）')
  }

  /** 在正在编辑节点自身标题时，从顶栏 Ribbon 一键在标题前插入分页符或横/纵向分节符 */
  const insertDirectiveForEditingTitle = async (
    directive: '<!-- pagebreak -->' | '<!-- orientation: landscape -->' | '<!-- orientation: portrait -->',
    toastMsg: string,
  ): Promise<void> => {
    const cur = editingTitleRef.current ?? editingTitle
    if (cur == null || data == null) return
    flushEditingTitleSync()

    const resolved = resolveHeadingDirectiveTarget(cur.nodeId)
    if (resolved == null) {
      props.toast('当前章节下暂无可编辑正文节，无法插入分节/分页符')
      return
    }
    const { targetNodeId, redirectedLabel } = resolved

    const d = await ensureNodeDraftLoaded(targetNodeId)
    if (d == null) return
    const applied = applyStaticBlockDirective(d.md, {
      beforeDir: directive,
      isNodeHeading: true,
    })
    if (!applied.changed) {
      props.toast('该标题前已存在相同指令')
      return
    }
    if (activeDraftKey === targetNodeId) {
      frozenDraftRef.current = null
      setActiveEditBlock(null)
      setActiveDraftKey('')
    }
    updateDraftMd(targetNodeId, applied.md, true)
    props.toast(toastMsg + redirectedLabel + '（Ctrl+Z 可撤回）')
  }

  /**
   * 仅修改当前单页的纸张大小（A3 / A4）或方向（横向 / 纵向），或清除本页显式分节指令：
   *  - 精准解析纯容器模块标题到其下首个可编辑文本节，彻底根治首页与跨章页静默失效；
   *  - 当新幅面/方向导致单页高度缩小时，先在内存中实时重排一次再在重排后的新下一页首插入恢复指令，
   *    确保仅当前 1 页为目标幅面/方向、溢出内容自动从下一页恢复原幅面；
   *  - 跨越两个相邻节点时用 `pushBatchHistory` 合并为一笔撤销记录，按一次 Ctrl+Z 同时撤回页首与页尾。
   */
  const toggleSinglePageSetup = async (
    pageIdx: number,
    nextPaperSize: DocPaperSize,
    nextOrientation: DocPageOrientation,
    mode: 'set' | 'clear' = 'set',
  ): Promise<void> => {
    activeEditorFlushRef.current?.()
    flushPendingDraftSync()
    flushEditingTitleSync()
    const allPages = pagesRef.current
    const pg = allPages[pageIdx]
    if (pg == null || pg.kind !== 'body' || pg.standaloneImage === true || pg.standaloneTable === true) return

    const isTextNode = (nid: string): boolean => {
      const st = dataRef.current?.nodeStates[nid]
      return st != null && st.kind === 'task' && st.isText === true
    }
    const resolveModuleFirstTextNode = (modId: string): string | null =>
      resolveHeadingDirectiveTarget(modId)?.targetNodeId ?? null

    const pgAnchor = resolvePageEditableAnchor(pg.items, isTextNode, resolveModuleFirstTextNode)
    const pgHasEditableBreak = pg.breakKind === 'orientation' && pg.breakNodeId != null && isTextNode(pg.breakNodeId)
    if (pgAnchor == null && !pgHasEditableBreak) {
      props.toast('当前页暂无可编辑的正文节，无法切换单页幅面')
      return
    }

    // 预加载当前页全部涉及的真实可编辑文本节点，以及下一普通正文页对应的文本节点（绝不对模块节点调用 ensureNodeDraftLoaded）
    const needNodeIds = new Set<string>()
    if (pgHasEditableBreak && pg.breakNodeId != null) needNodeIds.add(pg.breakNodeId)
    if (pgAnchor != null) needNodeIds.add(pgAnchor.nodeId)
    for (const it of pg.items) {
      if (it.sourceNodeId != null && isTextNode(it.sourceNodeId)) needNodeIds.add(it.sourceNodeId)
    }
    for (let k = pageIdx + 1; k < allPages.length; k += 1) {
      const cand = allPages[k]
      if (cand.kind === 'body' && cand.standaloneImage !== true && cand.standaloneTable !== true) {
        if (cand.breakKind === 'orientation' && cand.breakNodeId != null && isTextNode(cand.breakNodeId)) {
          needNodeIds.add(cand.breakNodeId)
        }
        const nxtAnchor = resolvePageEditableAnchor(cand.items, isTextNode, resolveModuleFirstTextNode)
        if (nxtAnchor != null) needNodeIds.add(nxtAnchor.nodeId)
        break
      }
    }
    if (needNodeIds.size === 0) {
      props.toast('当前页暂无可编辑的正文节，无法切换单页幅面')
      return
    }
    for (const nid of needNodeIds) {
      const loaded = await ensureNodeDraftLoaded(nid)
      if (loaded == null) {
        props.toast('加载节点正文失败，无法切换单页幅面')
        return
      }
    }

    const missingNodeIds = new Set<string>()
    const readNodeMd = (nid: string): string | null => {
      const existing = draftsRef.current[nid]
      if (existing != null && existing.kind === 'node' && !existing.loading) return existing.md
      const synced = ensureNodeDraftSync(nid)
      if (synced != null) return synced.md
      if (isTextNode(nid)) missingNodeIds.add(nid)
      return null
    }

    const runCompute = (): NodeMdPatch[] => computeSinglePageSetupEdits({
      pages: allPages,
      pageIdx,
      basePaperSize: docBasePaperSizeRef.current,
      baseOrientation: docBaseOrientationRef.current,
      targetPaperSize: nextPaperSize,
      targetOrientation: nextOrientation,
      getNodeMd: readNodeMd,
      mode,
      isTextNode,
      resolveModuleFirstTextNode,
      repackAfterHeadPatch: (headPatches, hints) => repackPagesWithPatchesRef.current?.(headPatches, hints) ?? null,
    })

    let patches = runCompute()
    if (missingNodeIds.size > 0) {
      let loadedAny = false
      for (const nid of Array.from(missingNodeIds)) {
        const loaded = await ensureNodeDraftLoaded(nid)
        if (loaded != null) loadedAny = true
      }
      missingNodeIds.clear()
      if (loadedAny) patches = runCompute()
    }
    if (patches.length === 0) {
      props.toast('当前页已是目标幅面或未找到可调整的分节位置')
      return
    }

    capturePageSetupAnchor?.(pg.pageNum, pgAnchor?.nodeId)

    const touchedIds = new Set(patches.map((p) => p.nodeId))
    if (touchedIds.has(activeDraftKey)) {
      frozenDraftRef.current = null
      setActiveEditBlock(null)
      setActiveDraftKey('')
    }
    setTouchedGapPage(null)

    if (patches.length === 1) {
      updateDraftMd(patches[0].nodeId, patches[0].afterMd, true)
    } else {
      const changes: HistoryChange[] = patches.map((p) => ({
        key: p.nodeId,
        beforeMd: p.beforeMd,
        afterMd: p.afterMd,
      }))
      pushBatchHistory(
        undoStackRef.current,
        changes,
        mode === 'clear' ? '恢复单页默认幅面' : '切换单页幅面/方向',
      )
      redoStackRef.current = []
      setHistVer((v) => v + 1)
      for (const p of patches) updateDraftMd(p.nodeId, p.afterMd, false)
    }

    const specLbl = nextPaperSize + ' ' + (nextOrientation === 'landscape' ? '横向' : '纵向')
    props.toast(
      mode === 'clear'
        ? '已恢复第 ' + String(pg.pageNum) + ' 页为默认幅面（Ctrl+Z 可撤回）'
        : '已将第 ' + String(pg.pageNum) + ' 页切换为 ' + specLbl + '（仅本页生效，Ctrl+Z 可撤回）',
    )
  }

  return { applyPolishResult, applyStaticCtxDirective, handleInlineUploadImage, insertDirectiveForEditingTitle, insertPageGapDirective, modifyPageBreakDirective, openPolishPanel, toggleSinglePageSetup }
}

/** 扫描全部仿真页面与脏草稿收集全文查找命中列表（纯函数） */
export function collectPreviewFindHits(
  pages: readonly SimPage[],
  findQuery: string,
  findCase: boolean,
  docFormat: DocFormatRecord | null,
  drafts: Record<string, InlineDraft>,
  fullMountedNodeIds?: ReadonlySet<string>,
): PreviewFindHit[] {
  if (findQuery === '') return []
  const hits: PreviewFindHit[] = []
  const countedDirtyDrafts = new Set<string>()
  const nodeBodyOcc = new Map<string, number>()
  const nextNodeOcc = (nid: string): number => {
    const cur = nodeBodyOcc.get(nid) ?? 0
    nodeBodyOcc.set(nid, cur + 1)
    return cur
  }
  for (const pg of pages) {
    if (pg.kind !== 'body') continue
    for (let bi = 0; bi < pg.items.length; bi += 1) {
      const it = pg.items[bi]
      const nid = it.sourceNodeId ?? ''
      const draftItem = nid !== '' ? drafts[nid] : undefined
      const isDirtyDraft = draftItem != null && draftItem.kind === 'node' && !draftItem.loading && draftItem.md !== draftItem.origMd
      // 仅当该节点当前由整节行内编辑器替代渲染（静态页项未挂载）时，才退回整节草稿文本扫描兜底；
      // 其余所有未保存草稿均已实时投影至 pages，一律走逐页逐块精确扫描以产出真实 pageNum 与 blockIdx。
      if (isDirtyDraft && fullMountedNodeIds != null && fullMountedNodeIds.has(nid)) {
        if (it.kind === 'heading' && it.isNodeHeading === true) {
          const p = headingPrefixFor(docFormat, it.level, it.headingNum)
          const txt = p !== '' ? stripLeadingHeadingNumber(it.text) : it.text
          const n = countLiteralOccurrences(txt, findQuery, findCase)
          for (let o = 0; o < n; o += 1) {
            hits.push({ pageNum: pg.pageNum, nodeId: nid, blockIdx: bi, occInBlock: o, isNodeHeading: true, blockText: txt })
          }
        }
        if (!countedDirtyDrafts.has(nid)) {
          countedDirtyDrafts.add(nid)
          const visible = stripMarkdownBlockMarkers(draftItem.md)
          const n = countLiteralOccurrences(visible, findQuery, findCase)
          for (let o = 0; o < n; o += 1) {
            hits.push({ pageNum: pg.pageNum, nodeId: nid, blockIdx: -1, occInBlock: o, occInNode: o, fromDraft: true })
          }
        }
        continue
      }
      const draftFlag = isDirtyDraft ? { fromDraft: true } : {}
      if (it.kind === 'heading') {
        const p = headingPrefixFor(docFormat, it.level, it.headingNum)
        const txt = p !== '' ? stripLeadingHeadingNumber(it.text) : it.text
        const n = countLiteralOccurrences(txt, findQuery, findCase)
        for (let o = 0; o < n; o += 1) {
          if (it.isNodeHeading === true) {
            hits.push({ pageNum: pg.pageNum, nodeId: nid, blockIdx: bi, occInBlock: o, isNodeHeading: true, blockText: txt })
          } else {
            hits.push({ pageNum: pg.pageNum, nodeId: nid, blockIdx: bi, occInBlock: o, blockText: txt, occInNode: nextNodeOcc(nid), ...draftFlag })
          }
        }
      } else if (it.kind === 'para') {
        const n = countLiteralOccurrences(it.text, findQuery, findCase)
        for (let o = 0; o < n; o += 1) {
          hits.push({ pageNum: pg.pageNum, nodeId: nid, blockIdx: bi, occInBlock: o, blockText: it.text, occInNode: nextNodeOcc(nid), ...draftFlag })
        }
      } else if (it.kind === 'image') {
        if (it.captionLabel != null) {
          const n = countLiteralOccurrences(it.captionLabel, findQuery, findCase)
          for (let o = 0; o < n; o += 1) {
            hits.push({ pageNum: pg.pageNum, nodeId: nid, blockIdx: bi, occInBlock: o, blockText: it.captionLabel, occInNode: nextNodeOcc(nid), ...draftFlag })
          }
        }
        if (it.svgText != null && it.svgText !== '') {
          const n = countLiteralOccurrences(it.svgText, findQuery, findCase)
          for (let o = 0; o < n; o += 1) {
            hits.push({ pageNum: pg.pageNum, nodeId: nid, blockIdx: bi, occInBlock: o, isSvgText: true, blockText: it.svgText })
          }
        }
      } else if (it.kind === 'table') {
        if (it.continued !== true && it.captionLabel != null) {
          const n = countLiteralOccurrences(it.captionLabel, findQuery, findCase)
          for (let o = 0; o < n; o += 1) {
            hits.push({ pageNum: pg.pageNum, nodeId: nid, blockIdx: bi, occInBlock: o, cellKey: 'cap', blockText: it.captionLabel, occInNode: nextNodeOcc(nid), ...draftFlag })
          }
        }
        const grid: TableCellSpec[][] = it.cells ?? it.rows.map((r) => r.map((text) => ({ text })))
        for (let ri = 0; ri < grid.length; ri += 1) {
          if (it.continued === true && ri === 0) continue
          const row = grid[ri]
          for (let ci = 0; ci < row.length; ci += 1) {
            const cell = row[ci]
            if (cell.merged === true || cell.vmerge === 'continue') continue
            const n = countLiteralOccurrences(cell.text, findQuery, findCase)
            if (n > 0) {
              const ck = String(ri) + ':' + String(ci)
              for (let o = 0; o < n; o += 1) {
                hits.push({ pageNum: pg.pageNum, nodeId: nid, blockIdx: bi, occInBlock: o, cellKey: ck, blockText: cell.text, occInNode: nextNodeOcc(nid), ...draftFlag })
              }
            }
          }
        }
      }
    }
  }
  return hits
}
