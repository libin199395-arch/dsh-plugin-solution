/**
 * dsh-plugin-solution 客户端（数据一律走 /state 真接口；2026-11-17 起已删掉 MOCK 假数据）
 *
 * 交互主线（用户定的三条）：
 *  1. 进入先「定项目」：填项目名 → 建项目 + 绑一个新会话（骨架里只做界面）；
 *  2. 定完进入分屏：左会话、右面板（面板挂在右侧栏 tab，不占主列）；
 *  3. 面板 = 汇总数字栏 + 可视化画布（点节点弹详情）+ 运行日志（弹层：按节 / 按时间）。
 *
 * 关键实现：侧栏入口被 shell 派发到 main 面板；main 面板挂载时**立刻**
 * 打开右侧 tab 并把主列切回 conversation —— 于是用户点一下就是分屏态。
 */
import { createElement as h, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { API, apiGet, apiPost, bodyOf } from './http.js'
import { readVersionsFullscreenPref, writeVersionsFullscreenPref, type VersionsInitialCompareReq } from './versions.js'
import { AssemblePreviewModal } from './assemblepreview.js'
import { getPreviewTocPageHints, invalidateAssemblePreviewCache, invalidatePreviewTocPageHints, prefetchAssemblePreview, type PreviewInitialOutlineItem } from './assemblepreview-cache.js'
import { ChapterKnowledgeModal, KnowledgeReplaceUnitModal, ProjectKnowledgeModal, type KnowledgeReplaceUnitCandidate } from './knowledge-project-modals.js'
import { OriginalsManagerModal } from './originals-manager.js'
import { RunScopeModal } from './run-scope-modal.js'
import { analyzeProjectRunHealth } from './run-scope-logic.js'
import { ProjectDepsModal } from './project-deps-modal.js'
import type { ProjectNodeManagerTab } from './project-node-sync-pane.js'
import { CLOUD_AUTO_STATE_POLL_MS, cloudDotClass, cloudToneOfAutoState, conflictSignatureOf, createEmptyCloudAutoState, formatCloudButtonTitle, formatConflictSummary, type CloudAutoStateSnapshot } from './cloudsync-auto.js'
import { WorkTopbarMoreMenu } from './work-topbar-menu.js'
import { CSS } from './styles/index.js'
import { Entry, GlobalManagerOverlayHost, type EntryOpenManagerReq } from './entry.js'
import { VoiceMemoOverlay, requestFocusMemo, useVoiceMemoController } from './voice-memo-hud.js'
import { MOBILE_BACK_PRIORITY, installMobileSwipeBackGesture, useMobileBackHandler } from './mobile-back-nav.js'
import { installMobileKeyboardGuard } from './mobile-keyboard-guard.js'
import { installPillMarqueeGuard } from './pill-marquee-guard.js'
import { Stats, TabBar, clampCtxMenuPos, computeModTreeFoldState, dialogName, findModById, getModTreeFoldLabels, mergeSyncedProjTabs, readCurrent, readHiddenTabs, readOnlyRunning, readTabs, reorderProjTabs, stepCollapseModTree, stepExpandModTree, writeCurrent, writeHiddenTabs, writeOnlyRunning, writeTabs, type CtxMenuState, type FilterKey, type ProjTab, type TabSummary } from './work-tree.js'
import type { ActiveSearch } from './search-modal.js'
import { isModKey, shortcutKeyOf } from './editor-shortcuts.js'
import { SEL_KEY, readSel, writeSel } from './log-sheet.js'
import { parseInlineRichRuns, FORMAT_CHANGED_EVENT, invalidateEffectiveFormatCache, loadEffectiveFormat } from './doc-render.js'
import { clearLayoutMeasureCaches } from './doc-layout-measure.js'
import { stampName } from './unit-content.js'
import { XlsxEditorModal } from './xlsx-editor-modal.js'
import { SW_OPEN_IM_SCRIPT_ASSIST_EVENT, type OpenImScriptAssistDetail } from './script-editor.js'
import { HOME_IM_SCOPE, IM_DOCK_MIN_VP_W, IM_MODAL_MARGIN, IM_MODAL_TOP_SAFE, ImCenterModal, ImFloatingBall, clampImModalOffset, clampImModalSize, computeImDockBox, displayAttachFileName, extractClipboardUploadFiles, filterImThreadsForTab, fmtAttachBytes, formatImTranscriptMarkdown, getAttachFileBadge, groupImMessages, groupImMessagesForRender, isAnonymousClipboardImage, isPreviewableImageExt, isThreadInScope, normalizeTabForScope, pickDefaultActiveThreadId, readSavedDockSide, saveDockSide, toggleDockSide, type ChatUiActionView, type ImDockLayoutState, type ImDockSide } from './im-center.js'
import { measureWorkspaceLeftOffset, setDocumentImResizing } from './im-dock-state.js'
import type { DocFormatRecord } from '../formatlib.js'
import { AssembleSheet, PauseModal } from './work-modals.js'
import { WORK_COVER_SEL_ID, type ProjectCoverSummary } from './project-cover-panel.js'
import { HScrollBar, MdTableModal, UiIcon, fmtLocalFull, SW_LIBRARY_MUTATED_EVENT, isForeignOsPath, notifyLibraryMutated, resolveLocalProjectDir, sameProjDir, syncDocumentImDock, useMobileNarrow, type AuditData, type MaterialCard, type Mod, type Node, type RNode, type RState, type RUnit, type TokUsage } from './ui-shared.js'
import type { SearchResult } from '../search.js'
import type { DialogListResponse } from '../api.js'
import { depsActionOf, isRegenReasons } from '../gatelogic.js'
import { orderedModChildren } from '../headingnum.js'
import { applyImDockWorkbenchTransition, Boundary, debugOn, DETAIL_W_KEY, detectHostDarkTheme, IconSolution, IM_DOCK_MIN_DETAIL_W, IM_DOCK_MIN_OUTLINE_W, type ImDockWorkbenchSnapshot, LayoutProbe, listLen, NS, PANEL_ID, readDetailWidth, readPaneSwapped, isSwLightPalette, readStoredLightPalette, readStoredThemePref, resolveNodeToastTitle, resolveWorkExclusiveModalState, saveDetailWidth, savePaneSwapped, skippedTail, type SlotsCtx, stageOf, SW_PALETTE_CHANGE_EVENT, SW_THEME_CHANGE_EVENT, type SwLightPalette, type SwThemeMode, type SwThemePref, syncDocumentLightPalette, syncDocumentTheme, TAB_ID, TAB_KIND, tryCollapseHostLeftSidebar, UI_REV, type WorkExclusiveModalView, type WorkImBridge, writeThemePref } from './index-theme-host.js'
import { auditSyncSignatureOf, buildWorkActionsBlock1, buildWorkActionsBlock2, buildWorkActionsBlock3, buildWorkActionsBlock4, buildWorkActionsBlock5, buildWorkActionsBlock6, buildWorkDerivedViewState } from './index-work-actions.js'
import { renderWorkCanvasAndMobileDrawer, renderWorkOutlineDrawerNode, renderWorkOverlaysPart1, renderWorkOverlaysPart2 } from './index-work-view.js'
export {
  IM_DOCK_MIN_VP_W,
  IM_MODAL_MARGIN,
  IM_MODAL_TOP_SAFE,
  clampImModalOffset,
  clampImModalSize,
  computeImDockBox,
  displayAttachFileName,
  extractClipboardUploadFiles,
  filterImThreadsForTab,
  fmtAttachBytes,
  formatImTranscriptMarkdown,
  getAttachFileBadge,
  groupImMessages,
  groupImMessagesForRender,
  isAnonymousClipboardImage,
  isPreviewableImageExt,
  isThreadInScope,
  normalizeTabForScope,
  pickDefaultActiveThreadId,
  readSavedDockSide,
  saveDockSide,
  toggleDockSide,
  parseInlineRichRuns,
  stampName,
}
export {
  IM_DOCK_KEEP_OUTLINE_MIN_AVAIL_W,
  IM_DOCK_MIN_DETAIL_W,
  IM_DOCK_MIN_OUTLINE_W,
  SW_LIGHT_PALETTE_KEY,
  SW_PALETTE_CHANGE_EVENT,
  SW_THEME_STORAGE_KEY,
  applyImDockWorkbenchTransition,
  detectHostDarkTheme,
  inject,
  isSwLightPalette,
  readStoredLightPalette,
  readStoredThemeMode,
  readStoredThemePref,
  readThemeMode,
  resolveWorkExclusiveModalState,
  saveThemeMode,
  syncDocumentLightPalette,
  syncDocumentTheme,
  tryCollapseHostLeftSidebar,
  writeLightPalette,
  writeThemePref,
} from './index-theme-host.js'
export type {
  HostThemeDetectEnv,
  ImDockWorkbenchSnapshot,
  SwLightPalette,
  SwThemeMode,
  SwThemePref,
  WorkExclusiveModalState,
  WorkExclusiveModalView,
} from './index-theme-host.js'

let mountedThemeDockCount = 0
let openSessionApi: ((sessionId: string) => void) | null = null

/**
 * 计算项目已落盘/结算内容的稳定修订签名（忽略 `planned ↔ doing` 进行态心跳与已取消节点）：
 * 仅当任一有效节点结算为 `done`/`blocked`、退出结算态或产物路径/版本发生变化时变更，
 * 供 `Work` 后台轮询精准失效合稿预览缓存与页码提示，同时避免批量开工心跳引发无关节点图片闪烁。
 */
export function settledContentRevisionSignatureOf(state: RState | null): string {
  if (state == null) return ''
  const units = Array.isArray(state.units) ? state.units : []
  const parts: string[] = []
  for (const u of units) {
    if (u.status === 'canceled') continue
    const settled = u.status === 'done' ? 'done' : (u.status === 'blocked' ? 'blocked' : 'other')
    const ov = u.outputVersion
    parts.push([
      String(u.id ?? ''),
      settled,
      String(u.output ?? ''),
      String(ov?.n ?? 0),
      String(ov?.sha1 ?? ''),
      String(ov?.at ?? ''),
      String(ov?.bytes ?? 0),
    ].join(':'))
  }
  return parts.join(';')
}

function Work(props: {
  dir: string
  name: string
  toast: (s: string) => void
  onBack: () => void
  startDeliverableId?: string
  startUnitId?: string
  startView?: 'project' | 'deliverables' | 'versions' | 'assemble' | 'assemble_history' | ''
  startCompareReq?: VersionsInitialCompareReq | null
  startViewSeq?: number
  onOpenIm?: (threadId?: string) => void
  onImBridge?: (bridge: WorkImBridge | null) => void
  tabsbar?: unknown
  themeMode?: SwThemeMode
  themePref?: SwThemePref
  hostDark?: boolean
  onChangeThemePref?: (next: SwThemePref) => void
}): unknown {
  const path = props.dir
  const [state, setState] = useState<RState | null>(null)
  /**
   * 当前项目「生效的全局格式」（2026-12-03，方案 A）：节点正文预览按它渲染字体/字号/行距/首行缩进/
   * 表格边框与表头底纹，与格式管理 A4 预览、合稿全文预览同一口径。
   *
   * 加载口径：`doc-render.loadEffectiveFormat` 按项目目录缓存 —— 项目切换才重新拉；
   * 格式管理保存/删除后广播 `FORMAT_CHANGED_EVENT` → 清本项目缓存并重拉，不用刷新页面。
   * 宿主还没重启到带格式接口的版本时返回 null，ArtPreview 回落原有默认阅读样式。
   */
  const [docFormat, setDocFormat] = useState<DocFormatRecord | null>(null)
  const [formatRev, setFormatRev] = useState(0)
  useEffect(() => {
    const onFormatChanged = (): void => {
      invalidateEffectiveFormatCache(path)
      invalidateAssemblePreviewCache(path)
      setFormatRev((x) => x + 1)
    }
    window.addEventListener(FORMAT_CHANGED_EVENT, onFormatChanged)
    return () => window.removeEventListener(FORMAT_CHANGED_EVENT, onFormatChanged)
  }, [path])
  useEffect(() => {
    let alive = true
    void loadEffectiveFormat(path).then((f) => { if (alive) setDocFormat(f) })
    return () => { alive = false }
  }, [path, formatRev])
  const [err, setErr] = useState('')
  /**
   * 动作级在飞态：每个动作一个 key。原来只有一个全局 busy —— 并发时先结束的那个把 busy 置 false，
   * 别的按钮就提前解锁（可重复提交）；反过来 if (busy) return 又让"另一个操作点了没反应"。
   */
  const [pending, setPending] = useState<Record<string, boolean>>({})
  /**
   * 同步的"在飞 key"登记（2026-11-17 修正）：不能只靠 `setPending` 的 updater 判重入 ——
   * React 的 updater 是渲染期才执行的，`if (skip) return` 读到的可能是旧值，
   * 同一 tick 连点两次仍能进两次。用 ref 记真值，state 只负责驱动 UI。
   */
  const inflightRef = useRef<Set<string>>(new Set())
  /** 同一 key 在飞时直接忽略（原来 if (busy) return 的替代） */
  async function run(key: string, fn: () => Promise<void> | void): Promise<void> {
    if (inflightRef.current.has(key)) return
    inflightRef.current.add(key)
    setPending((p) => ({ ...p, [key]: true }))
    try { await fn() } finally {
      inflightRef.current.delete(key)
      setPending((p) => { const n = { ...p }; delete n[key]; return n })
    }
  }
  /** 任一动作在飞：给"只能整体禁用"的地方用（详情栏/弹层入口分不清具体动作） */
  const busyAny = Object.values(pending).some(Boolean)
  /** 跨组件仍是布尔（UnitPanel/Drawer 只收到一个布尔值），恒等于 busyAny */
  const busy = busyAny
  const [mode, setMode] = useState<'module' | 'dep'>('module')
  const [filter, setFilter] = useState<FilterKey>('')
  const [sel, setSel] = useState<string | null>(null)
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({})
  // 详情左栏（v0.16.2 从右移到左）：容器宽度 < 720px 才重新生成抽屉（不用视口宽度，右侧 dock 里也不会被挤扁）。
  // v0.15.0：阈值从 900 下调到 720 —— 正常窗口下详情栏必须常驻成侧栏，不能一点就变浮层。
  const [narrow, setNarrow] = useState(false)
  const [layoutMode, setLayoutMode] = useState<'desktop' | 'tablet' | 'mobile'>('desktop')
  const [detailExpanded, setDetailExpanded] = useState(false)
  const [mobilePane, setMobilePane] = useState<'tree' | 'detail'>('tree')
  const isMobileViewport = useMobileNarrow(768)
  const [outlineOpen, setOutlineOpen] = useState(false)
  /**
   * 2026-11-25（老板：左侧详情栏能放大到约 750px）：详情栏宽度可拖拽，宽度记在 localStorage。
   * null = 用 CSS 默认 clamp；拖过之后用内联 width，并在 resize 时由 max-width 兜住。
   */
  const [detailW, setDetailW] = useState<number | null>(() => readDetailWidth())
  const [paneSwapped, setPaneSwapped] = useState<boolean>(() => readPaneSwapped())
  const detailRef = useRef<HTMLDivElement | null>(null)
  const detailDrag = useRef<{
    startX: number
    startW: number
    lastW: number
    pendingClientX: number
    rafId: number | null
    changed: boolean
  } | null>(null)
  useEffect(() => () => {
    const d = detailDrag.current
    if (d != null) {
      if (d.rafId != null && typeof cancelAnimationFrame === 'function') {
        try { cancelAnimationFrame(d.rafId) } catch { /* ignore */ }
      }
      detailDrag.current = null
      setDocumentImResizing(false)
    }
  }, [])
  const startDetailDrag = (e: {
    preventDefault(): void
    clientX: number
    pointerId?: number
    button?: number
    currentTarget?: EventTarget | null
  }): void => {
    if (typeof e.button === 'number' && e.button !== 0) return
    if (detailDrag.current != null) return
    const el = detailRef.current
    if (el == null) return
    e.preventDefault()
    const swappedAtStart = paneSwapped
    const startW = el.getBoundingClientRect().width
    detailDrag.current = {
      startX: e.clientX,
      startW,
      lastW: Math.round(startW),
      pendingClientX: e.clientX,
      rafId: null,
      changed: false,
    }
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'
    setDocumentImResizing(true)
    const dockReserve = imDockWidthRef.current > 0 ? imDockWidthRef.current : 0
    const midAvailW = Math.max(
      320,
      (midRef.current?.clientWidth ?? (typeof window !== 'undefined' ? window.innerWidth : 1200)) - dockReserve,
    )
    const minW = dockReserve > 0
      ? Math.min(IM_DOCK_MIN_DETAIL_W, Math.max(280, Math.floor(midAvailW * 0.42)))
      : Math.min(360, Math.max(280, Math.floor(midAvailW * 0.28)))
    const minOutlineReserve = dockReserve > 0 ? IM_DOCK_MIN_OUTLINE_W : minW
    const maxW = Math.max(minW, midAvailW - minOutlineReserve)
    const usePointer = typeof PointerEvent !== 'undefined' && typeof e.pointerId === 'number'
    const pointerId = usePointer ? e.pointerId : null
    const captureTarget = e.currentTarget instanceof Element ? e.currentTarget : null
    if (usePointer && pointerId != null && captureTarget != null && typeof captureTarget.setPointerCapture === 'function') {
      try { captureTarget.setPointerCapture(pointerId) } catch { /* 忽略不支持或非活动指针 */ }
    }
    const flushDetailFrame = (d: NonNullable<typeof detailDrag.current>): void => {
      const delta = swappedAtStart ? (d.startX - d.pendingClientX) : (d.pendingClientX - d.startX)
      const w = Math.round(Math.min(maxW, Math.max(minW, d.startW + delta)))
      if (w === d.lastW) return
      d.lastW = w
      d.changed = true
      el.style.width = String(w) + 'px'
    }
    const move = (ev: MouseEvent | PointerEvent): void => {
      if (pointerId != null && 'pointerId' in ev && ev.pointerId !== pointerId) return
      const d = detailDrag.current
      if (d == null) return
      d.pendingClientX = ev.clientX
      if (d.rafId != null) return
      if (typeof requestAnimationFrame === 'function') {
        d.rafId = requestAnimationFrame(() => {
          const cur = detailDrag.current
          if (cur == null) return
          cur.rafId = null
          flushDetailFrame(cur)
        })
      } else {
        flushDetailFrame(d)
      }
    }
    const up = (ev?: MouseEvent | PointerEvent): void => {
      if (pointerId != null && ev != null && 'pointerId' in ev && ev.pointerId !== pointerId) return
      const d = detailDrag.current
      if (d != null && d.rafId != null) {
        if (typeof cancelAnimationFrame === 'function') {
          try { cancelAnimationFrame(d.rafId) } catch { /* ignore */ }
        }
        d.rafId = null
        flushDetailFrame(d)
      }
      if (usePointer) {
        document.removeEventListener('pointermove', move)
        document.removeEventListener('pointerup', up)
        document.removeEventListener('pointercancel', up)
        if (pointerId != null && captureTarget != null && typeof captureTarget.releasePointerCapture === 'function') {
          try { captureTarget.releasePointerCapture(pointerId) } catch { /* 忽略 */ }
        }
      } else {
        document.removeEventListener('mousemove', move)
        document.removeEventListener('mouseup', up)
      }
      document.body.style.cursor = ''
      document.body.style.userSelect = ''
      setDocumentImResizing(false)
      detailDrag.current = null
      if (d != null) {
        if (d.changed) setDetailW(d.lastW)
        if (imDockWidthRef.current <= 0) saveDetailWidth(d.lastW)
      }
    }
    if (usePointer) {
      document.addEventListener('pointermove', move)
      document.addEventListener('pointerup', up)
      document.addEventListener('pointercancel', up)
    } else {
      document.addEventListener('mousemove', move)
      document.addEventListener('mouseup', up)
    }
  }
  const resetDetailWidth = (): void => {
    setDetailW(null)
    try { localStorage.removeItem(DETAIL_W_KEY) } catch { /* 忽略 */ }
  }
  // 运行日志弹层：数据由 LogSheet 自己按页签/页码拉 /log（不再预取 /runs）
  const [sheet, setSheet] = useState<'none' | 'log'>('none')
  /** v0.17.5：从统计条右侧「警告」数点进来 —— 打开日志并锁定到告警条（高亮） */
  const [sheetFocusWarn, setSheetFocusWarn] = useState(false)
  /** 2026-11-26：统一添加弹窗（内部顶部 .sw-seg 切换「添加节点 | 添加章」） */
  const [adding, setAdding] = useState(false)
  /** 2026-11-26：右键菜单直达添加弹窗时的预填项（关闭时清空） */
  const [addInit, setAddInit] = useState<{ kind?: 'task' | 'unit' | 'module'; parent?: string } | null>(null)
  /** 2026-11-26：统一删除弹窗（内部顶部 .sw-seg 切换「删除节点 | 删除章」） */
  const [removing, setRemoving] = useState(false)
  /** 2026-11-26：右键菜单直达删除弹窗时的预填项（关闭时清空） */
  const [removeInit, setRemoveInit] = useState<{ kind?: 'unit' | 'module'; unitId?: string; modId?: string } | null>(null)
  /** 项目级「节点管理」三页签弹窗状态、初始聚焦节点与初始页签 */
  const [depsModalOpen, setDepsModalOpen] = useState(false)
  const [depsModalInitId, setDepsModalInitId] = useState<string | null>(null)
  const [depsModalInitTab, setDepsModalInitTab] = useState<ProjectNodeManagerTab>('config')
  const openDepsConfig = (unitId = '', tab: ProjectNodeManagerTab = 'config'): void => {
    setDepsModalInitId(unitId.trim() !== '' ? unitId.trim() : null)
    setDepsModalInitTab(tab)
    setDepsModalOpen(true)
  }
  /** 2026-11-26：目录树右键快捷菜单状态 + DOM 引用 */
  const [ctxMenu, setCtxMenu] = useState<CtxMenuState | null>(null)
  const ctxMenuRef = useRef<HTMLDivElement | null>(null)
  /** 2026-11-26：右键「重命名」触发信号（透传给 Tree / NodeRow 激活行内改名） */
  const [renameReq, setRenameReq] = useState<{ kind: 'module' | 'unit'; id: string; tick: number } | null>(null)
  /** 回收确认弹层 */
  const [reclaiming, setReclaiming] = useState(false)
  /** R10：重试阻塞弹层（失败暂停的节点批量清 paused 再派工） */
  const [retrying, setRetrying] = useState(false)
  const [batching, setBatching] = useState(false)
  /**
   * v0.48.0 批处理 ③「重新生成已生成的节」：勾选态 + 关键词筛选。
   * 默认一个都不勾（141 节的项目全勾上 = 一大笔额度，必须人自己挑）。
   */
  const [batchSel, setBatchSel] = useState<Record<string, boolean>>({})
  const [batchQ, setBatchQ] = useState('')
  const [batchCollapsed, setBatchCollapsed] = useState<Record<string, boolean>>({})
  /** 中止确认弹层 */
  const [aborting, setAborting] = useState(false)
  /** v0.45.18：暂停确认弹层（与「中止」同一套抽屉式，先说清后果再点） */
  const [pauseAsk, setPauseAsk] = useState(false)
  /** v0.45.21：合稿进度弹窗（进度取自轮询到的 state.lastAssemble） */
  const [asmOpen, setAsmOpen] = useState(() => props.startView === 'assemble_history')
  const [asmMode, setAsmMode] = useState<'assemble' | 'history'>(() => (props.startView === 'assemble_history' ? 'history' : 'assemble'))
  const [asmDefaultTrackChanges, setAsmDefaultTrackChanges] = useState(false)
  const [asmReqErr, setAsmReqErr] = useState('')
  const [asmPreviewOpen, setAsmPreviewOpen] = useState(() => props.startView === 'assemble')
  const [asmPreviewDrafts, setAsmPreviewDrafts] = useState<Record<string, string>>({})
  const [delivOpen, setDelivOpen] = useState(() => props.startView === 'deliverables' || (props.startDeliverableId ?? '') !== '')
  const [delivInitId, setDelivInitId] = useState(() => props.startDeliverableId ?? '')
  const [transferOpen, setTransferOpen] = useState(false)
  const [cloudOpen, setCloudOpen] = useState(false)
  const [imDockWidth, setImDockWidth] = useState(0)
  const [imDockSide, setImDockSide] = useState<ImDockSide | null>(null)
  const imDockWidthRef = useRef(imDockWidth)
  imDockWidthRef.current = imDockWidth
  const imDockSideRef = useRef(imDockSide)
  imDockSideRef.current = imDockSide
  const imDockSnapshotRef = useRef<ImDockWorkbenchSnapshot | null>(null)
  const detailExpandedRef = useRef(detailExpanded)
  detailExpandedRef.current = detailExpanded
  const detailWRef = useRef(detailW)
  detailWRef.current = detailW
  const computeWorkAvailWidth = (dockW: number): number | undefined => {
    const safeDockW = Number.isFinite(dockW) && dockW > 0 ? Math.round(dockW) : 0
    const midW = midRef.current?.clientWidth ?? 0
    if (midW > 0) {
      return Math.max(0, Math.round(midW - safeDockW))
    }
    if (typeof window !== 'undefined' && Number.isFinite(window.innerWidth) && window.innerWidth > 0) {
      return Math.max(0, Math.round(window.innerWidth - measureWorkspaceLeftOffset() - safeDockW))
    }
    return undefined
  }
  const handleImDockLayoutChange = (next: ImDockLayoutState): void => {
    const nextW = next.active ? Math.max(0, Math.round(next.width || 0)) : 0
    const availW = next.active && nextW > 0 ? computeWorkAvailWidth(nextW) : undefined
    const res = applyImDockWorkbenchTransition(
      { detailExpanded: detailExpandedRef.current, detailW: detailWRef.current },
      imDockSnapshotRef.current,
      next,
      availW != null ? { availW } : undefined,
    )
    imDockSnapshotRef.current = res.snapshot
    setImDockWidth(res.imDockWidth)
    setImDockSide(res.imDockSide)
    if (res.detailExpanded !== detailExpandedRef.current) setDetailExpanded(res.detailExpanded)
    if (res.detailW !== detailWRef.current) setDetailW(res.detailW)
    if (!res.detailExpanded) setOutlineOpen(false)
  }
  useEffect(() => {
    if (imDockWidth <= 0 || typeof window === 'undefined') return
    const onResize = (): void => {
      const w = imDockWidthRef.current
      if (w <= 0) return
      handleImDockLayoutChange({
        active: true,
        width: w,
        side: imDockSideRef.current ?? 'right',
      })
    }
    window.addEventListener('resize', onResize)
    return () => { window.removeEventListener('resize', onResize) }
  }, [imDockWidth > 0])
  const openIm = (threadId = ''): void => {
    props.onOpenIm?.(threadId)
  }
  const [cloudAuto, setCloudAuto] = useState<CloudAutoStateSnapshot>(() => createEmptyCloudAutoState())
  const [cloudConflictDismissSig, setCloudConflictDismissSig] = useState('')
  const cloudPullSeqInitRef = useRef<number | null>(null)
  const cloudPushAtInitRef = useRef<string | null | undefined>(undefined)
  const cloudUnmountedRef = useRef(false)
  /** 移动节点弹层：存要移动的节点 id */
  const [moving, setMoving] = useState<string | null>(null)
  /** 上游依赖变更轻提醒条：用户点 × 临时收起 */
  const [depsBarClosed, setDepsBarClosed] = useState(false)
  /** 运行异常/前置表单阻断提醒条：按当前异常节点与原因签名记住临时关闭态，新异常自动重显 */
  const [runBarDismissSig, setRunBarDismissSig] = useState('')
  /** R8：/audit 只读数据（缓存一次，详情切换不重复拉） */
  const [audit, setAudit] = useState<AuditData | null>(null)
  const [auditErr, setAuditErr] = useState('')
  /** R14：逐节 token 消耗（节点 id → 用量）；接口自己带会话级缓存，没读到的下一轮补 */
  const [usage, setUsage] = useState<Record<string, TokUsage>>({})
  const midRef = useRef<HTMLDivElement | null>(null)
  /** 用户主动关掉了详情（窄屏抽屉的 ×）：本轮不再自动选中，免得关了又弹回来 */
  const closedRef = useRef(false)
  /** v0.29.0：整页视图（版本中心 / 导入比对都是整页，不叠 Sheet） */
  const [versionsOpen, setVersionsOpen] = useState(() => props.startView === 'versions' || props.startCompareReq != null)
  const [versionsFullscreen, setVersionsFullscreenState] = useState<boolean>(() => readVersionsFullscreenPref())
  const [versionsInitialNodeId, setVersionsInitialNodeId] = useState(() => props.startCompareReq?.nodeId ?? '')
  const [versionsCompareReq, setVersionsCompareReq] = useState<VersionsInitialCompareReq | null>(() => props.startCompareReq ?? null)
  const [versionsDirectCompare, setVersionsDirectCompare] = useState<boolean>(
    () => props.startCompareReq != null && (props.startCompareReq.nodeId ?? '').trim() !== '',
  )
  const versionsOpenRef = useRef(versionsOpen)
  versionsOpenRef.current = versionsOpen
  const appliedStartCompareSeqRef = useRef(0)
  const closeVersionsModal = (): void => {
    setVersionsOpen(false)
    setVersionsCompareReq(null)
    setVersionsDirectCompare(false)
  }
  const toggleVersionsFullscreen = (): void => {
    setVersionsFullscreenState((prev) => {
      const next = !prev
      writeVersionsFullscreenPref(next)
      return next
    })
  }
  const [kbProjOpen, setKbProjOpen] = useState(false)
  const [kbFocusId, setKbFocusId] = useState('')
  const [origLibOpen, setOrigLibOpen] = useState(false)
  const [origFocusId, setOrigFocusId] = useState('')
  const [runScopeOpen, setRunScopeOpen] = useState(false)
  const [chapterKbTarget, setChapterKbTarget] = useState<{ id: string; title: string } | null>(null)
  const [kbReplaceTarget, setKbReplaceTarget] = useState<{
    targetUnit?: KnowledgeReplaceUnitCandidate | null
    chapterTitle?: string
    candidateUnits?: KnowledgeReplaceUnitCandidate[]
  } | null>(null)
  const [kbRevisedCount, setKbRevisedCount] = useState(0)
  const [projectCoverSummary, setProjectCoverSummary] = useState<ProjectCoverSummary | null>(null)
  const refreshProjectCoverSummary = (): void => {
    if (path === '') return
    void apiGet<{ ok?: boolean; current?: { id?: string; name?: string } | null; source?: 'project' | 'library' | 'preset' | 'none' }>(
      API + '/cover?dialog=' + encodeURIComponent(path),
    )
      .then((j) => {
        if (j?.ok !== true) return
        setProjectCoverSummary({
          name: String(j.current?.name ?? '').trim(),
          source: j.source ?? 'none',
        })
      })
      .catch(() => null)
  }
  const refreshKbRevisedCount = (): void => {
    if (path === '') return
    void apiGet<{ ok?: boolean; revisedCount?: number }>(API + '/knowledge/project-status?dialog=' + encodeURIComponent(path))
      .then((j) => { if (j.ok === true && typeof j.revisedCount === 'number') setKbRevisedCount(j.revisedCount) })
      .catch(() => null)
  }
  useEffect(() => {
    refreshKbRevisedCount()
    refreshProjectCoverSummary()
    const onMut = (): void => {
      refreshKbRevisedCount()
      refreshProjectCoverSummary()
    }
    if (typeof window !== 'undefined') window.addEventListener(SW_LIBRARY_MUTATED_EVENT, onMut)
    return () => { if (typeof window !== 'undefined') window.removeEventListener(SW_LIBRARY_MUTATED_EVENT, onMut) }
  }, [path])
  /** 意见修订中心（MVP）：弹窗开关 + 未闭环意见数角标 */
  const [revisionOpen, setRevisionOpen] = useState(false)
  const [revisionOpenCount, setRevisionOpenCount] = useState(0)
  /** 全项目节点内容搜索（仅当前版本）：弹窗开闭与保留的搜索词/选项/结果/正文高亮态 */
  const [searchOpen, setSearchOpen] = useState(false)
  const [searchReplaceMode, setSearchReplaceMode] = useState(false)
  const [searchFocusTrigger, setSearchFocusTrigger] = useState<{ mode: 'search' | 'replace'; seq: number }>({ mode: 'search', seq: 0 })
  const [searchQuery, setSearchQuery] = useState('')
  const [searchCase, setSearchCase] = useState(false)
  const [searchContentOnly, setSearchContentOnly] = useState(false)
  const [searchIncludeSvg, setSearchIncludeSvg] = useState(true)
  const [searchRes, setSearchRes] = useState<SearchResult | null>(null)
  const [searchBusy, setSearchBusy] = useState(false)
  const [searchErr, setSearchErr] = useState('')
  const [activeSearch, setActiveSearch] = useState<ActiveSearch | null>(null)
  const searchSeqRef = useRef(0)

  /** Prompt 560：统一互斥主视图切换，自动收起所有竞争全屏弹窗与辅助遮罩，确保目标窗口立刻置顶可见（保留侧边并排助手） */
  const activateExclusiveWorkView = (target: WorkExclusiveModalView): void => {
    const next = resolveWorkExclusiveModalState(target)
    setAsmPreviewOpen(next.asmPreviewOpen)
    if (!next.asmPreviewOpen) setAsmPreviewJumpTarget(null)
    setAsmOpen(next.asmOpen)
    if (!next.asmOpen) setAsmReqErr('')
    setVersionsOpen(next.versionsOpen)
    if (!next.versionsOpen) {
      setVersionsCompareReq(null)
      setVersionsDirectCompare(false)
    }
    setDelivOpen(next.delivOpen)
    if (next.closeSecondaryOverlays) {
      setRevisionOpen(false)
      setSearchOpen(false)
      setKbProjOpen(false)
      setKbFocusId('')
      setOrigLibOpen(false)
      setOrigFocusId('')
      setBatching(false)
      setRunScopeOpen(false)
      setTransferOpen(false)
      setCloudOpen(false)
      setChapterKbTarget(null)
      setKbReplaceTarget(null)
      setDepsModalOpen(false)
      setDepsModalInitId(null)
      setSheet('none')
      setSheetFocusWarn(false)
      setAdding(false)
      setAddInit(null)
      setRemoving(false)
      setRemoveInit(null)
      setMoving(null)
      setReclaiming(false)
      setRetrying(false)
      setAborting(false)
      setPauseAsk(false)
      setCtxMenu(null)
      setOutlineOpen(false)
    }
  }
  useEffect(() => {
    if (props.startCompareReq != null && props.startCompareReq.seq > appliedStartCompareSeqRef.current) {
      appliedStartCompareSeqRef.current = props.startCompareReq.seq
      const reqNodeId = (props.startCompareReq.nodeId ?? '').trim()
      setVersionsInitialNodeId(reqNodeId)
      setVersionsCompareReq(props.startCompareReq)
      setVersionsDirectCompare((prevDirect) => (versionsOpenRef.current ? prevDirect : reqNodeId !== ''))
      activateExclusiveWorkView('versions')
    } else if (props.startView === 'versions' && props.startCompareReq == null) {
      setVersionsCompareReq(null)
      setVersionsDirectCompare(false)
      activateExclusiveWorkView('versions')
    } else if (props.startView === 'assemble') {
      activateExclusiveWorkView('assemble')
    } else if (props.startView === 'assemble_history') {
      setAsmDefaultTrackChanges(false)
      setAsmMode('history')
      activateExclusiveWorkView('assemble_history')
    } else if (props.startView === 'deliverables' || (props.startDeliverableId ?? '') !== '') {
      if ((props.startDeliverableId ?? '') !== '') setDelivInitId(props.startDeliverableId!)
      activateExclusiveWorkView('deliverables')
    } else if (props.startView === 'project') {
      activateExclusiveWorkView('none')
    }
  }, [props.startView, props.startDeliverableId, props.startCompareReq, props.startViewSeq])
  const openVersionsModal = (nodeId = ''): void => {
    setVersionsCompareReq(null)
    setVersionsDirectCompare(false)
    setVersionsInitialNodeId(nodeId)
    activateExclusiveWorkView('versions')
  }
  const openVersionsCompare = (req: VersionsInitialCompareReq): void => {
    const reqNodeId = (req.nodeId ?? '').trim()
    setVersionsInitialNodeId(reqNodeId)
    setVersionsCompareReq(req)
    setVersionsDirectCompare((prevDirect) => (versionsOpenRef.current ? prevDirect : reqNodeId !== ''))
    activateExclusiveWorkView('versions')
  }

  // 切换项目页签（path 变化）时清空搜索词、结果与高亮状态
  useEffect(() => {
    setSearchOpen(false)
    setSearchReplaceMode(false)
    setSearchQuery('')
    setSearchRes(null)
    setSearchBusy(false)
    setSearchErr('')
    setActiveSearch(null)
    setRevisionOpen(false)
    handleImDockLayoutChange({ active: false, width: 0 })
    let alive = true
    void apiGet<{ ok?: boolean; openTotal?: number }>(API + '/revision/rounds?dialog=' + encodeURIComponent(path))
      .then((j) => { if (alive && j.ok === true) setRevisionOpenCount(Number(j.openTotal ?? 0)) })
      .catch(() => { if (alive) setRevisionOpenCount(0) })
    return () => { alive = false }
  }, [path])

  const refreshRevisionCount = (): void => {
    if (path === '') return
    void apiGet<{ ok?: boolean; openTotal?: number }>(API + '/revision/rounds?dialog=' + encodeURIComponent(path))
      .then((j) => { if (j.ok === true) setRevisionOpenCount(Number(j.openTotal ?? 0)) })
      .catch(() => {})
  }

  useEffect(() => {
    setOutlineOpen(false)
  }, [path])
  useEffect(() => {
    if (imDockWidth > 0 && detailExpanded) return
    if (mobilePane === 'tree' || (!narrow && layoutMode !== 'mobile' && !isMobileViewport)) {
      setOutlineOpen(false)
    }
  }, [mobilePane, narrow, layoutMode, isMobileViewport, imDockWidth, detailExpanded])
  useMobileBackHandler(layoutMode === 'mobile' && mobilePane === 'detail', () => {
    setMobilePane('tree')
    setOutlineOpen(false)
  }, '返回目录', MOBILE_BACK_PRIORITY.PANE)
  useMobileBackHandler(outlineOpen, () => setOutlineOpen(false), '关闭目录', MOBILE_BACK_PRIORITY.PANE)

  // 项目工作台激活时监听 Ctrl+F / Cmd+F（搜索）、Ctrl+H / Cmd+H（搜索并替换），保留 Ctrl+K / Ctrl+Shift+F 兼容
  useEffect(() => {
    if (typeof document === 'undefined') return
    const onKey = (e: KeyboardEvent): void => {
      if (!isModKey(e)) return
      const k = shortcutKeyOf(e)
      // 「编辑生成内容」「合稿全文预览」及封面/配套材料/格式管理等上层模态打开时，由上层接管快捷键
      if (document.querySelector('.sw-art-editmodal, .sw-ap-mask, .sw-covlib-sheet, .sw-fmt-sheet') != null) return
      if ((k === 'k' && !e.shiftKey) || (k === 'f' && e.shiftKey)) {
        e.preventDefault()
        e.stopPropagation()
        setSearchReplaceMode(false)
        setSearchOpen(true)
        setSearchFocusTrigger((t) => ({ mode: 'search', seq: t.seq + 1 }))
        return
      }
      if (!e.shiftKey && (k === 'f' || k === 'h')) {
        const el = (e.target as HTMLElement | null) ?? (document.activeElement as HTMLElement | null)
        // 焦点位于工作台助手浮窗内，或工作台助手处于非置顶模态遮罩态时，交由工作台助手自身的会话内查找处理
        const inImModal = el != null && typeof el.closest === 'function' && el.closest('.sw-im-modal') != null
        if (inImModal || document.querySelector('.sw-im-mask:not(.is-pinned)') != null) return
        const inSearchModal = el != null && typeof el.closest === 'function' && el.closest('.sw-search-wrap') != null
        const tag = el?.tagName?.toUpperCase() ?? ''
        const isEditable = tag === 'INPUT' || tag === 'TEXTAREA' || el?.isContentEditable === true
        // 焦点位于其他普通输入框（如对话框、表单字段、标题内联编辑等）时不拦截，避免干扰常规输入
        if (isEditable && !inSearchModal) return
        e.preventDefault()
        e.stopPropagation()
        if (k === 'h') {
          setSearchReplaceMode(true)
          setSearchOpen(true)
          setSearchFocusTrigger((t) => ({ mode: 'replace', seq: t.seq + 1 }))
        } else {
          setSearchReplaceMode(false)
          setSearchOpen(true)
          setSearchFocusTrigger((t) => ({ mode: 'search', seq: t.seq + 1 }))
        }
      }
    }
    document.addEventListener('keydown', onKey, true)
    return () => { document.removeEventListener('keydown', onKey, true) }
  }, [])

  const lastStateTextRef = useRef('')
  const stateRef = useRef<RState | null>(null)
  const runningRef = useRef(false)
  const usagePendingRef = useRef(0)

  // 2026-11-26：右键快捷菜单全局关闭监听（点外部 / Esc / 滚动 / 缩放）+ 真实尺寸防溢出微调
  useEffect(() => {
    if (ctxMenu == null) return
    const el = ctxMenuRef.current
    if (el != null) {
      const r = el.getBoundingClientRect()
      const pos = clampCtxMenuPos(ctxMenu.x, ctxMenu.y, Math.ceil(r.width), Math.ceil(r.height))
      el.style.left = String(pos.left) + 'px'
      el.style.top = String(pos.top) + 'px'
    }
    const onDown = (e: MouseEvent): void => {
      if (ctxMenuRef.current != null && e.target != null && ctxMenuRef.current.contains(e.target as globalThis.Node)) return
      setCtxMenu(null)
    }
    const onKey = (e: KeyboardEvent): void => {
      if (shortcutKeyOf(e) === 'escape') setCtxMenu(null)
    }
    const onDismiss = (): void => setCtxMenu(null)
    document.addEventListener('mousedown', onDown, true)
    document.addEventListener('keydown', onKey)
    window.addEventListener('scroll', onDismiss, true)
    window.addEventListener('resize', onDismiss)
    return () => {
      document.removeEventListener('mousedown', onDown, true)
      document.removeEventListener('keydown', onKey)
      window.removeEventListener('scroll', onDismiss, true)
      window.removeEventListener('resize', onDismiss)
    }
  }, [ctxMenu])

  /** 2026-11-26：右键空章一键删除（直接调 POST /unit/remove，无需再弹确认框或下拉选择） */
  const { refresh, removeEmptyMod } = buildWorkActionsBlock1({ lastStateTextRef, path, props, run, runningRef, setErr, setState, stateRef })

  useEffect(() => {
    lastStateTextRef.current = ''
    stateRef.current = null
    void refresh()
    const tick = (): void => {
      if (typeof document !== 'undefined' && document.hidden) return
      void refresh()
    }
    const onVis = (): void => {
      if (typeof document !== 'undefined' && !document.hidden) void refresh()
    }
    const t = setInterval(tick, 2500)
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVis)
    return () => {
      clearInterval(t)
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVis)
    }
  }, [path])

  /**
   * R8：留底/依赖指纹只读视图。
   * T-23（2026-11-17）：抽成 reloadAudit() —— 写操作（留底 / 依赖重生成 / 批量重生成 / 采纳库变更）之后要重拉，
   * 否则顶部「N 个节点依赖发生变化」要刷新页面才变。
   * v0.34.7：失败不再留一条永久横幅 —— 退避重试 3 次（1.2s / 2.4s / 3.6s），
   * 插件热重载/宿主重启那几百毫秒里的 404 会自动消掉；仍失败就给手动「重试」。
   */
  const auditTries = useRef(0)
  const auditTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const lastAuditSigRef = useRef('')
  const { reloadAudit } = buildWorkActionsBlock2({ auditTimer, auditTries, path, setAudit, setAuditErr })
  const auditSyncSig = useMemo(() => auditSyncSignatureOf(state), [state])
  const hasBlockingAudit = useMemo(() => {
    const unitsMap = audit?.units
    if (unitsMap == null) return false
    return Object.values(unitsMap).some((u) => depsActionOf(u.affected).blocking)
  }, [audit])

  // 切项目时重置签名并主动拉一次 /audit
  useEffect(() => {
    lastAuditSigRef.current = ''
    void reloadAudit()
  }, [path])

  // 当任意节点 status / outputVersion / deps 或 running 发生真实变化时，精准联动刷新 /audit（空闲轮询与首帧 state 到达均零额外请求）
  useEffect(() => {
    if (auditSyncSig === '' || auditSyncSig === lastAuditSigRef.current) return
    if (lastAuditSigRef.current === '') {
      lastAuditSigRef.current = auditSyncSig
      return
    }
    lastAuditSigRef.current = auditSyncSig
    void reloadAudit()
  }, [auditSyncSig, path])

  // 上游更新节点全部归零时，自动解除残留的 upstream 空筛选并重置横幅收起态
  useEffect(() => {
    if (hasBlockingAudit) return
    setFilter((cur) => (cur === 'upstream' ? '' : cur))
    setDepsBarClosed((cur) => (cur ? false : cur))
  }, [hasBlockingAudit])

  // v0.34.7：卸载时别让 /audit 的退避重试继续跑
  useEffect(() => () => { if (auditTimer.current != null) clearTimeout(auditTimer.current) }, [])

  /**
   * R14：逐节 token 消耗。
   * /unit/usage 按子代理会话缓存（读完的会话不再重读），第一次可能 pending>0 —— 连问几轮补上；
   * F-25：后台页签暂停轮询，空闲且无待补读会话时停止 6 秒轮询，开工/收工时再触发补读。
   */
  const { loadUsage, pollCloudAutoState, stateRunning } = buildWorkActionsBlock3({ cloudPullSeqInitRef, cloudPushAtInitRef, cloudUnmountedRef, path, props, refresh, setCloudAuto, setUsage, state, usagePendingRef })

  const [mediaRevSeq, setMediaRevSeq] = useState(0)
  const [coverRevSeq, setCoverRevSeq] = useState(0)
  const [asmPreviewJumpTarget, setAsmPreviewJumpTarget] = useState<{ nodeId: string; seq: number } | null>(null)

  const lastSettledContentSigRef = useRef('')
  const asmPreviewOpenRef = useRef(asmPreviewOpen)
  asmPreviewOpenRef.current = asmPreviewOpen
  const settledContentSig = useMemo(() => settledContentRevisionSignatureOf(state), [state])

  useEffect(() => {
    lastSettledContentSigRef.current = ''
  }, [path])

  useEffect(() => {
    if (settledContentSig === '') return
    if (lastSettledContentSigRef.current === '') {
      lastSettledContentSigRef.current = settledContentSig
      return
    }
    if (settledContentSig === lastSettledContentSigRef.current) return
    lastSettledContentSigRef.current = settledContentSig
    invalidateAssemblePreviewCache(path)
    invalidatePreviewTocPageHints(path)
    if (asmPreviewOpenRef.current) {
      setMediaRevSeq((n) => n + 1)
    }
  }, [settledContentSig, path])

  const refreshAfterLocalMutation = (): Promise<void> => {
    invalidateAssemblePreviewCache(path)
    invalidatePreviewTocPageHints(path)
    setMediaRevSeq((n) => n + 1)
    setCoverRevSeq((n) => n + 1)
    refreshProjectCoverSummary()
    void pollCloudAutoState()
    void reloadAudit()
    return refresh()
  }

  useEffect(() => {
    cloudUnmountedRef.current = false
    cloudPullSeqInitRef.current = null
    cloudPushAtInitRef.current = undefined
    void pollCloudAutoState()
    const timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
      void pollCloudAutoState()
    }, CLOUD_AUTO_STATE_POLL_MS)
    const onVis = (): void => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        void pollCloudAutoState()
      }
    }
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVis)
    return () => {
      cloudUnmountedRef.current = true
      clearInterval(timer)
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVis)
    }
  }, [path])
  useEffect(() => {
    let stop = false
    let timer: ReturnType<typeof setTimeout> | null = null
    const fill = async (round: number): Promise<void> => {
      if (stop) return
      if (typeof document !== 'undefined' && document.hidden) return
      const pending = await loadUsage()
      if (stop || pending <= 0 || round >= 20) return
      timer = setTimeout(() => { void fill(round + 1) }, 1200)
    }
    void fill(0)
    const onVis = (): void => {
      if (typeof document !== 'undefined' && !document.hidden && (runningRef.current || usagePendingRef.current > 0)) {
        void fill(0)
      }
    }
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVis)
    const t = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return
      if (!runningRef.current && usagePendingRef.current <= 0) return
      void loadUsage()
    }, 6000)
    return () => {
      stop = true
      clearInterval(t)
      if (timer != null) clearTimeout(timer)
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVis)
    }
  }, [path, stateRunning])
  // state 为空时主区还没挂载（没有 .sw-mid），所以依赖「state 有没有到」再量一次
  useLayoutEffect(() => {
    const el = midRef.current
    if (el == null) return
    const measure = (): void => {
      const w = el.clientWidth
      setNarrow(w > 0 && w < 720)
      setLayoutMode(w > 0 && w < 768 ? 'mobile' : (w >= 768 && w <= 1024 ? 'tablet' : 'desktop'))
    }
    measure()
    if (typeof ResizeObserver === 'function') {
      const ro = new ResizeObserver(measure)
      ro.observe(el)
      return () => { ro.disconnect() }
    }
    window.addEventListener('resize', measure)
    return () => { window.removeEventListener('resize', measure) }
  }, [state != null])

  /**
   * 写操作按接口归一个动作 key：按钮的禁用/转圈据此分粒度。
   * 有几个调用点（批量确认 / 批量重生成 / 单节打回 / 拖动）的源码形状被静态测试锁了，
   * 不能加第三个参数传 key，所以 key 在这里按 sub 归类。
   */
  const postKey = (sub: string): string => {
    if (sub === '/unit/sign') return 'sign'
    if (sub === '/unit/complete') return 'form'
    if (sub === '/unit/run') return 'gen'
    if (sub === '/unit/reject') return 'reject'
    if (sub === '/unit/edit') return 'edit'
    if (sub === '/unit/move' || sub === '/unit/batch/swap') return 'move'
    if (sub === '/unit/note') return 'note'
    if (sub === '/unit/input/remove') return 'attach'
    if (sub === '/assemble') return 'assemble'
    if (sub === '/run') return 'run'
    if (sub === '/slots') return 'slots'
    if (sub === '/pause') return 'pause'
    return 'post'
  }

  /** 落一个写操作：返回是否成功（编辑区据此决定收不收） */
  const post = async (sub: string, body: Record<string, unknown> = {}): Promise<boolean> => {
    let ok = false
    if (sub === '/assemble') setAsmReqErr('')
    await run(postKey(sub), async () => {
      try {
        const j = await apiPost<Record<string, unknown>>(API + sub, {
          // dialog 是新口径（REQ §6）；project 保留给旧路由，targetOf 两个都认
          dialog: path, project: path, ...body,
        })
        // T-11：409 + BOARD_CONFLICT = 另一个窗口/实例刚写过这块板子（本页的 version 已过期）。
        // 别显示成 "HTTP 409"，直接告诉人「刷新后再试」。
        if (j.code === 'BOARD_CONFLICT') {
          const conflictMsg = '别人改过这块板子，刷新后再试'
          if (sub === '/assemble') setAsmReqErr(conflictMsg)
          props.toast(conflictMsg)
          return
        }
        if (j.ok !== true) {
          const msg = String(j.error ?? '请求失败')
          // v0.45.18：宿主没重启时服务端没有新路由，别把「未知路径 /xxx」原样丢给老板
          const shown = msg.includes('未知路径 /pause') || msg.includes('未知路径 /run-settings')
            ? '服务端还是旧版本：重启 DSH 之后这个按钮才生效。'
            : msg
          if (sub === '/assemble') setAsmReqErr(shown)
          props.toast(shown)
          return
        }
        if (sub === '/run') {
          const n = String(j.count ?? '')
          const recBits: string[] = []
          if (typeof j.reclaimedCount === 'number' && j.reclaimedCount > 0) recBits.push('已恢复卡死 ' + String(j.reclaimedCount) + ' 节')
          if (typeof j.unblockCount === 'number' && j.unblockCount > 0) recBits.push('含重试阻塞 ' + String(j.unblockCount) + ' 节')
          const recTag = recBits.length > 0 ? '（' + recBits.join('，') + '）' : ''
          if (j.scoped === true && typeof j.scopeCount === 'number') {
            props.toast('已开工：生成所选 ' + String(j.scopeCount) + ' 节' + recTag + '，并发上限 ' + n + ' 自动推进')
          } else {
            props.toast(j.auto === false
              ? '已开工' + recTag + '：并发上限 ' + n + '（指定），自动推进直至完成'
              : '已开工' + recTag + '：按当前并发 ' + n + ' 自动推进直至完成')
          }
        }
        if (sub === '/pause') props.toast('已暂停派工：停止派发新节点，等待当前正在生成的完成后自动停下；点「开工」继续')
        if (sub === '/slots') {
          const s = j.slots as { write?: number; review?: number; host?: number } | undefined
          props.toast('并发已更新：写手 ' + String(s?.write ?? '?') + ' / 审稿 ' + String(s?.review ?? '?') + ' / 总上限 ' + String(s?.host ?? '?') + '（下一波生效）')
        }
        if (sub === '/unit/sign') props.toast('已确认 ' + listLen(j.signed) + ' 个' + skippedTail(j.skipped))
        if (sub === '/unit/run') {
          const ids = Array.isArray(j.ids) ? j.ids.map(String) : []
          if (j.queued === true) {
            props.toast('当前并发槽位已满，已加入队列，空闲后自动开跑')
          } else {
            props.toast(ids.length > 1
              ? '已重新生成 ' + String(ids.length) + ' 个：' + ids.join('、') + '，跑完会自动刷新'
              : '已派工 ' + String(ids[0] ?? j.id ?? '') + '，跑完会自动刷新')
          }
        }
        if (sub === '/unit/complete') props.toast('已完成人工节点 ' + listLen(j.completed) + ' 个' + skippedTail(j.skipped))
        if (sub === '/assemble') props.toast((body.withPdf === true ? '已开始合稿（同时生成 PDF）：' : '已开始合稿：') + String(j.output ?? '') + '（进度与成品在合稿弹窗里）')
        if (sub === '/unit/reject') {
          const auto = Array.isArray(j.autoRun) ? j.autoRun.map(String) : []
          // v0.48.0：同一个接口两档语义（打回 / 反悔重新生成），提示词跟着请求里的理由走，别把重生成说成"打回"
          const regen = body.regen === true || isRegenReasons(Array.isArray(body.reasons) ? body.reasons : null)
          if (j.queued === true) {
            props.toast('当前并发槽位已满，已加入队列，空闲后自动开跑')
          } else {
            props.toast((regen ? '已撤回确认并退回重生成 ' : '已打回 ') + listLen(j.rejected) + ' 个'
              + (auto.length > 0 ? (regen ? '，已自动开跑 ' : '，已自动重跑 ') + String(auto.length) + ' 个' : '')
              + skippedTail(j.skipped))
          }
        }
        if (sub === '/unit/edit' || sub === '/unit/move' || sub === '/unit/add' || sub === '/unit/remove') {
          const verb = sub === '/unit/edit' ? '已保存' : sub === '/unit/move' ? '已移动' : sub === '/unit/add' ? '已添加' : '已删除'
          const title = resolveNodeToastTitle(j, body, state?.nodes ?? [])
          props.toast(title !== '' ? verb + '「' + title + '」' : verb)
        }
        if (sub === '/unit/reclaim') {
          const rec = Array.isArray(j.reclaimed) ? j.reclaimed.map(String) : []
          props.toast(rec.length === 0 ? '没有超租约的节' : '已重置 ' + rec.length + ' 个：' + rec.join('、'))
        }
        await refresh()
        ok = true
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e)
        if (sub === '/assemble') setAsmReqErr(msg)
        props.toast(msg)
      }
    })
    return ok
  }

  /** 确认 / 打回 / 单节生成：成功后 post 内部已 refresh，面板会就地更新 */
  const { complete, doBatchRegen, doBatchRegenPicked, doBatchSign, gen, nodes, regenBy, regenDeps, reject, sign, units } = buildWorkActionsBlock4({ audit, path, pending, post, props, refresh, reloadAudit, run, setBatchSel, setBatching, setFilter, state })
  // ⚠️ 服务端新加的字段必须在这里映射进 Node，否则界面读到的永远是 undefined 兜底值
  //    （已经踩过两次：materials → 详情栏「补充内容（文件）」全空；note → 「节点备注」全空）
  const mods: Mod[] = useMemo(() => {
    // T-05：空板 / 还在加载一律返回空数组。以前这里回落 MOCK：
    // 新建的空项目会显示一套「第1章 项目概述 已确认」的假进度，还能对它点确认（服务端 404）。
    // 空态由渲染层统一给（见下方 sw-empty 分支）。
    if (units.length === 0 && !nodes.some((n) => n.type === 'module')) return []
    const nodeDocById = new Map<string, boolean>()
    const orderById = new Map<string, number>()
    for (let i = 0; i < nodes.length; i += 1) {
      const n = nodes[i]
      orderById.set(n.id, i)
      if (n.doc === false) nodeDocById.set(n.id, false)
    }
    const toNode = (u: RUnit): Node => ({
      id: u.id, title: u.title, stage: stageOf(u), stageText: u.stage !== '' ? u.stage : undefined,
      status: u.status, mode: u.mode, confirmed: u.confirmed,
      // 编辑区回填用；老服务端不返回这几个字段时保持 undefined（draftOf 会给空）
      acceptance: u.acceptance, config: u.config ?? undefined,
      note: u.note ?? '',
      // v0.33.2：配置比产物新（服务端算好）；老服务端没有 → undefined
      cfgNewer: u.cfgNewer === true,
      // F-28：补映射 chatCtx 与 figure，避免配置/新建产物目录/默认角色失真
      chatCtx: u.chatCtx !== false,
      figure: u.figure === true,
      // Prompt 159：节点级默认模型与供应商（老服务端不返回 → null，节点配置里显示"跟随默认"）
      llmProvider: u.llmProvider ?? null,
      model: u.model ?? null,
      // v0.49.0：节点级思考深度（老服务端不返回 → null，节点配置里显示"跟随默认"）
      reasoningEffort: u.reasoningEffort ?? null,
      action: u.action ?? 'build',
      actionText: u.actionText ?? '',
      skills: u.skills ?? [],
      // 表单节点：声明给弹窗，answer 给信息页（老服务端不返回时保持 undefined）
      form: u.form ?? undefined, answer: u.answer ?? null,
      stale: false,
      baseline: u.baseline ?? null,
      // 生成内容版本（v0.21.0）：标题行徽标直接吃这两个字段（不额外请求；老服务端没有 → 0/null）
      outputVersion: u.outputVersion ?? null,
      confirmedVersion: u.confirmedVersion ?? null,
      owner: u.owner ?? undefined, attempts: u.attempts, since: u.leaseAt ?? undefined, human: u.waitsHuman || undefined, childId: u.childId ?? undefined,
      livePhase: typeof u.livePhase === 'string' && u.livePhase !== '' ? u.livePhase : undefined,
      liveAlert: u.liveAlert ?? null,
      scripted: u.scripted === true,
      ...(typeof u.cmd === 'string' && u.cmd.trim() !== '' ? { cmd: u.cmd.trim() } : {}),
      deliverable: u.deliverable === true,
      ...(nodeDocById.get(u.id) === false ? { doc: false } : {}),
      // X10 / X2：待重确认 + 处理方式一律吃服务端字段（老服务端没有 → 按 none / undefined 兜底）
      reconfirm: u.reconfirm ?? 'none',
      handler: u.handler,
      output: u.output, card: u.card, deps: u.deps,
      // v0.22.3：悬空依赖直接吃服务端字段（老服务端没有 → 空数组，关系段不显示提示）
      depsMissing: u.depsMissing ?? [],
      // 跨项目只读上游依赖引用与实时脱敏解析态（老服务端没有 → 空数组，不改变本地 hasDeps 列宽口径）
      externalDeps: Array.isArray(u.externalDeps) ? u.externalDeps : [],
      ...(Array.isArray(u.externalDepsResolved) && u.externalDepsResolved.length > 0
        ? { externalDepsResolved: u.externalDepsResolved }
        : {}),
      // 补充内容（文件）必须映射进来：以前漏了这一行 → 详情栏的「补充内容（文件）」区永远是空的（老板说的"页面没显示"）
      materials: u.materials ?? [],
      inputs: u.inputs ?? [],
      // 附加产物（2026-11-25）：漏映射会让节点配置回填成空，再点「添加产物」就把已有条目整组覆盖掉
      products: u.products ?? [],
      reject: u.lastReject != null ? u.lastReject.reasons.join('；') : undefined,
      // v0.48.0：上次是「重新生成」还是「打回」——同一口径（理由前缀），面板据此换提示词
      rejectRegen: u.lastReject != null && isRegenReasons(u.lastReject.reasons),
      // 2026-11-23：失败来源（human / solution:driver / solution:scripted…），面板据此换标题
      rejectBy: u.lastReject != null ? u.lastReject.by : undefined,
      ai: u.review != null && u.review.items.length > 0 ? u.review.items[0].issue : undefined,
      review: u.review ?? null,
      // R14：生成消耗（/unit/usage 按子代理会话统计；没有就不显示，不编 0）
      usage: usage[u.id],
      ...(orderById.has(u.id) ? { boardOrder: orderById.get(u.id) } : {}),
    })
    const tasks = units.filter((u) => u.status !== 'canceled')
    const mods0 = nodes.filter((n) => n.type === 'module')
    // F-25：用 Map 预索引 parent 关系，模块树构建 O(N)（原每层线性 nodes.find + tasks.filter 为 O(N²)）
    const parentById = new Map<string, string | null>()
    for (const n of nodes) parentById.set(n.id, n.parent ?? null)
    const modIdSet = new Set<string>(mods0.map((m) => m.id))
    const tasksByParent = new Map<string, RUnit[]>()
    const stray: RUnit[] = []
    for (const t of tasks) {
      const p = parentById.get(t.id) ?? null
      if (p == null || !modIdSet.has(p)) { stray.push(t); continue }
      const list = tasksByParent.get(p)
      if (list != null) list.push(t)
      else tasksByParent.set(p, [t])
    }
    const modsByParent = new Map<string | null, RNode[]>()
    for (const m of mods0) {
      const p = parentById.get(m.id) ?? null
      const list = modsByParent.get(p)
      if (list != null) list.push(m)
      else modsByParent.set(p, [m])
    }
    /** 递归建树：模块可以套模块（章 → 节 → 小节），挂错到任务下的节点进"未分组" */
    const buildMod = (m: RNode): Mod => ({
      id: m.id,
      title: m.title,
      ...(m.doc === false ? { doc: false } : {}),
      ...(orderById.has(m.id) ? { boardOrder: orderById.get(m.id) } : {}),
      nodes: (tasksByParent.get(m.id) ?? []).map(toNode),
      children: (modsByParent.get(m.id) ?? []).map((c) => buildMod(c)),
    })
    const out: Mod[] = (modsByParent.get(null) ?? []).map((m) => buildMod(m))
    // 空模块也保留：节/章是模板的一部分，把唯一一个节点拖走不该让这一级消失
    // （筛选时另算：pruneMod 只留命中的，空模块自然不显示）
    const tidy = out
    if (stray.length > 0) tidy.push({ id: '__other', title: '未分组', nodes: stray.map(toNode), children: [] })
    return tidy
  }, [units, nodes, usage])

  /** 全部节点（含子模块，按同级 boardOrder 归并展平以与大纲阅读顺序一致） */
  const flatten = (ms: Mod[]): Node[] => ms.flatMap((m) =>
    orderedModChildren(m.nodes, m.children).flatMap((entry) =>
      entry.kind === 'node' ? [entry.item] : flatten([entry.item]),
    ),
  )
  const all = useMemo(() => flatten(mods), [mods])
  /** 供合稿全文预览首次无缓存打开时先行渲染左侧真实章节目录（零额外网络请求） */
  const previewInitialOutline = useMemo<PreviewInitialOutlineItem[]>(() => {
    const out: PreviewInitialOutlineItem[] = []
    const nums = state?.headingNums?.detail ?? {}
    const walk = (ms: Mod[], level: number): void => {
      for (const m of ms) {
        if (m.doc === false) continue
        const children = orderedModChildren(m.nodes, m.children)
        const hasVisibleChild = children.some((entry) =>
          entry.kind === 'mod'
            ? entry.item.doc !== false
            : (entry.item.doc !== false && entry.item.deliverable !== true && entry.item.form == null),
        )
        if (m.id !== '__other' && (hasVisibleChild || level === 1)) {
          out.push({
            id: m.id,
            level: Math.min(6, level),
            title: m.title,
            headingNum: nums[m.id] ?? '',
            hasOutput: true,
            confirmed: true,
            reconfirm: 'none',
          })
        }
        for (const entry of children) {
          if (entry.kind === 'mod') {
            walk([entry.item], level + 1)
          } else {
            const n = entry.item
            if (n.doc === false || n.deliverable === true || n.form != null) continue
            out.push({
              id: n.id,
              level: Math.min(6, m.id === '__other' ? level : level + 1),
              title: n.title,
              headingNum: nums[n.id] ?? '',
              isFigure: n.figure === true,
              hasOutput: n.stage === 'done'
                || n.stage === 'review'
                || (typeof n.outputVersion === 'number' ? n.outputVersion > 0 : (n.outputVersion?.n ?? 0) > 0),
              confirmed: n.confirmed === true,
              reconfirm: n.reconfirm ?? 'none',
            })
          }
        }
      }
    }
    walk(mods, 1)
    return out
  }, [mods, state?.headingNums?.detail])
  const asmPrefetchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const clearAsmPrefetchTimer = (): void => {
    if (asmPrefetchTimerRef.current != null) {
      clearTimeout(asmPrefetchTimerRef.current)
      asmPrefetchTimerRef.current = null
    }
  }
  useEffect(() => clearAsmPrefetchTimer, [path])
  const shouldSkipTouchPreviewPrefetch = (): boolean => (
    narrow
    || (typeof window !== 'undefined' && (
      (window.innerWidth > 0 && window.innerWidth <= 768)
      || window.matchMedia?.('(pointer: coarse)').matches === true
    ))
  )
  const scheduleAsmPreviewPrefetch = (): void => {
    if (assembling || path === '' || asmPreviewOpen || shouldSkipTouchPreviewPrefetch()) return
    clearAsmPrefetchTimer()
    asmPrefetchTimerRef.current = setTimeout(() => {
      asmPrefetchTimerRef.current = null
      if (!assembling && path !== '' && !shouldSkipTouchPreviewPrefetch()) void prefetchAssemblePreview(path)
    }, 150)
  }
  const triggerAsmPreviewPrefetchNow = (): void => {
    clearAsmPrefetchTimer()
    if (assembling || path === '' || asmPreviewOpen || shouldSkipTouchPreviewPrefetch()) return
    void prefetchAssemblePreview(path)
  }
  /** 2026-11-24：节点 id → 标题（行内「依赖节点：…」用；state 里是含模块的全量） */
  const titleById = useMemo(() => new Map((state?.nodes ?? []).map((n) => [n.id, n.title])), [state?.nodes])
  /** 2026-11-24：整块项目有依赖才显示行尾依赖列（没有就不占宽度） */
  const hasDeps = useMemo(() => all.some((n) => (n.deps ?? []).length > 0), [all])
  /**
   * 列表行「依赖节点：…」标红高亮：nodeId → { upstreamId: 版本变化原因 }。
   * Task N-5：严格对齐顶部横幅 blockingIds 与运行日志 affBlocking 口径，
   * 仅对真正的上游内容变更/缺失（a.kind === 'content' || a.kind === 'missing'）标红，不再把 unregistered 标红。
   */
  const changedUpstreamMap = useMemo<Record<string, Record<string, string>>>(() => {
    const out: Record<string, Record<string, string>> = {}
    const unitsMap = audit?.units
    if (unitsMap == null) return out
    const ver = (r: { n: number } | null): string => (r == null ? '不存在' : (r.n === 0 ? '未登记' : 'v' + String(r.n)))
    for (const [nodeId, u] of Object.entries(unitsMap)) {
      if (!depsActionOf(u.affected).blocking) continue
      const upMap: Record<string, string> = {}
      for (const a of u.affected) {
        if (a.kind !== 'content' && a.kind !== 'missing') continue
        upMap[a.upstream] = a.kind === 'missing'
          ? '上游节点已不存在（' + ver(a.recorded) + ' → 不存在）'
          : '上游内容已更新（' + ver(a.recorded) + ' → ' + ver(a.current) + '）'
      }
      if (Object.keys(upMap).length > 0) out[nodeId] = upMap
    }
    return out
  }, [audit])

  /**
   * 详情栏常驻后要"打开就有内容"：没选中时自动挑一个。
   * 优先级：① localStorage 里上次看的（还在项目里）② 第一个待重新生成 ③ 第一个节点。
   * 用户手选的不会被抢：sel 还在 all 里就直接返回（只有节点被删才重新挑）。
   */
  useEffect(() => {
    if (sel === WORK_COVER_SEL_ID) return
    if (all.length === 0) return
    if (sel != null && all.some((n) => n.id === sel)) return
    if (sel == null && closedRef.current) return
    const targetStart = (props.startUnitId ?? '').trim()
    if (targetStart !== '' && all.some((n) => n.id === targetStart)) return
    const last = readSel(SEL_KEY + path)
    if (last === WORK_COVER_SEL_ID) {
      setSel(WORK_COVER_SEL_ID)
      return
    }
    const hit = last === '' ? null : (all.find((n) => n.id === last) ?? null)
    const pick = hit ?? all.find((n) => n.stage === 'rework') ?? all[0]
    if (pick == null) return
    setSel(pick.id)
    writeSel(SEL_KEY + path, pick.id)
  }, [all, sel, path, props.startUnitId])

  const inlineDirtyRef = useRef(false)
  const [pendingSwitchSel, setPendingSwitchSel] = useState<{ kind: 'sel'; id: string | null } | { kind: 'back' } | null>(null)
  const { focusUnitInTree, handleBack, pickSel } = buildWorkActionsBlock5({ all, closedRef, filter, inlineDirtyRef, layoutMode, path, props, sel, setCollapsed, setFilter, setMobilePane, setPendingSwitchSel, setSel, state })
  const appliedStartUnitRef = useRef('')
  useEffect(() => {
    const targetId = (props.startUnitId ?? '').trim()
    if (targetId === '' || all.length === 0) return
    const key = targetId + '#' + String(props.startViewSeq ?? 0)
    if (appliedStartUnitRef.current === key) return
    if (!all.some((n) => n.id === targetId)) return
    appliedStartUnitRef.current = key
    focusUnitInTree(targetId)
  }, [all, props.startUnitId, props.startViewSeq])
  const nodeById = useMemo(() => new Map(all.map((n) => [n.id, n])), [all])
  /** 从全项目搜索结果跳转到目标节点：展开右侧大纲对应祖先模块、选中节点、临时收起弹窗并下发高亮词 */
  const { closeSel, lastSelId, moduleOptions, pickSearchHit } = buildWorkActionsBlock6({ all, closedRef, filter, path, pickSel, searchCase, searchQuery, searchRes, searchSeqRef, setActiveSearch, setCollapsed, setFilter, setSearchOpen, setSel, state })

  // Prompt 202 / Prompt 203 / Prompt 560：将当前项目屏状态与操作回调实时桥接给顶层 Dock 的「工作台助手」（必须位于所有早退 return 之前，杜绝 React #310）
  const imBridgeCbRef = useRef({
    onDockLayoutChange: handleImDockLayoutChange,
    onFocusUnit: (uid: string) => {
      activateExclusiveWorkView('none')
      focusUnitInTree(uid)
    },
    onOpenVersionsCompare: (req: VersionsInitialCompareReq) => openVersionsCompare(req),
    onRunUnit: (uid: string) => { void gen(uid) },
    onRerunUnit: (uid: string) => { void regenBy(uid, 'manual') },
    onRefreshState: () => { void refreshAfterLocalMutation() },
  })
  imBridgeCbRef.current = {
    onDockLayoutChange: handleImDockLayoutChange,
    onFocusUnit: (uid: string) => {
      activateExclusiveWorkView('none')
      focusUnitInTree(uid)
    },
    onOpenVersionsCompare: (req: VersionsInitialCompareReq) => openVersionsCompare(req),
    onRunUnit: (uid: string) => { void gen(uid) },
    onRerunUnit: (uid: string) => { void regenBy(uid, 'manual') },
    onRefreshState: () => { void refreshAfterLocalMutation() },
  }
  const onImBridgeRef = useRef(props.onImBridge)
  onImBridgeRef.current = props.onImBridge
  const imReady = state != null
  const criticalAlertUnits = (state?.units ?? []).filter((u) => u.liveAlert?.shouldAbort === true)
  const imAnomalyCount = criticalAlertUnits.length
  const imFirstAnomalyUnitId = criticalAlertUnits[0]?.id ?? ''
  const imRunningCount = imReady ? all.filter((n) => n.status === 'doing' || n.stage === 'writing').length : 0
  useEffect(() => {
    onImBridgeRef.current?.({
      dir: path,
      nodes: imReady ? all : [],
      selectedUnitId: sel ?? '',
      anomalyCount: imAnomalyCount,
      firstAnomalyUnitId: imFirstAnomalyUnitId,
      runningCount: imRunningCount,
      onDockLayoutChange: (next) => imBridgeCbRef.current.onDockLayoutChange(next),
      onFocusUnit: (uid) => imBridgeCbRef.current.onFocusUnit(uid),
      onOpenVersionsCompare: (req) => imBridgeCbRef.current.onOpenVersionsCompare(req),
      onRunUnit: (uid) => imBridgeCbRef.current.onRunUnit(uid),
      onRerunUnit: (uid) => imBridgeCbRef.current.onRerunUnit(uid),
      onRefreshState: () => imBridgeCbRef.current.onRefreshState(),
    })
  }, [path, imReady, all, sel, imAnomalyCount, imFirstAnomalyUnitId, imRunningCount])
  useEffect(() => () => {
    onImBridgeRef.current?.(null)
  }, [])

  if (state == null && err === '') {
    return h('div', { className: 'sw-root' },
      h('div', { style: { padding: '24px', fontSize: '14.5px', color: '#6b7280' } },
        '正在读取项目数据…',
        h('div', { style: { marginTop: '6px', fontSize: '13px', color: '#9ca3af' } }, path),
      ),
    )
  }

  const bodyModeCls = ' sw-mode-' + layoutMode
    + (layoutMode !== 'mobile' && detailExpanded ? ' sw-detail-expanded sw-tablet-expanded' : '')
    + (layoutMode === 'mobile' ? ' sw-mobile-' + mobilePane : '')

  if (state == null && err !== '') {
    return h('div', { className: 'sw-body' + (narrow ? ' sw-narrow' : '') + bodyModeCls },
      h('div', { className: 'sw-top-island' },
        h('div', { className: 'sw-head' },
          h('div', { className: 'sw-h1' },
            h('div', { className: 'sw-h1-acts' }),
            h('div', { className: 'sw-h1-mid' },
              h('button', {
                type: 'button',
                className: 'sw-title sw-title-btn',
                onClick: handleBack,
                title: '场景：未绑定 · 节点表 v?\n路径：' + path + '\n点击返回首页',
              }, '方案工作台'),
              h('span', { className: 'sw-badge' }, '未读到节点表'),
            ),
            h('div', { className: 'sw-h1-end' },
              h('button', { className: 'sw-btn', onClick: handleBack, title: '返回对话列表' }, '返回'),
            ),
          ),
        ),
      ),
      h('div', { className: 'sw-scroll' },
        h('div', { className: 'sw-setup' },
          h('div', { className: 'sw-setup-t' }, '这个对话还没有节点表'),
          h('div', { className: 'sw-setup-d' }, err),
          h('div', { className: 'sw-hint' }, (() => {
            const sep = path.includes('\\') ? '\\' : '/'
            return `节点表文件应为：${path}${sep}.plan-board${sep}plan.board.json`
          })()),
          h('button', { className: 'sw-btn', onClick: () => { void refresh() } }, '重试'),
          h('button', { className: 'sw-btn', onClick: props.onBack }, '返回入口'),
        ),
      ),
    )
  }

  const openChapterKb = (chapterId: string, chapterTitle: string): void => setChapterKbTarget({ id: chapterId, title: chapterTitle })
  const toKbReplaceCandidate = (u: {
    id: string
    title: string
    status?: string
    confirmed?: boolean
    outputVersion?: unknown
  }): KnowledgeReplaceUnitCandidate => ({
    id: u.id,
    title: u.title,
    headingNum: state?.headingNums?.detail?.[u.id],
    status: u.status,
    confirmed: u.confirmed === true,
    hasContent: u.outputVersion != null || u.status === 'done',
  })
  const openUnitKbReplace = (unitId: string): void => {
    const u = units.find((x) => x.id === unitId)
    if (u == null || u.form != null || u.deliverable === true) return
    setKbReplaceTarget({ targetUnit: toKbReplaceCandidate(u) })
  }
  const openChapterKbReplace = (chapterId: string, chapterTitle: string): void => {
    const mod = findModById(mods, chapterId)
    const list: KnowledgeReplaceUnitCandidate[] = []
    const collect = (m: Mod): void => {
      for (const u of m.nodes) {
        if (u.form != null || u.deliverable === true) continue
        list.push(toKbReplaceCandidate(u))
      }
      for (const c of m.children) collect(c)
    }
    if (mod != null) collect(mod)
    if (list.length === 0) {
      props.toast('本章下暂无可替换的正文节点')
      return
    }
    setKbReplaceTarget({ chapterTitle, candidateUnits: list })
  }
  const handleProjectCoverChanged = (summary: ProjectCoverSummary, opts?: { refreshWork?: boolean }): void => {
    setProjectCoverSummary(summary)
    if (opts?.refreshWork === true) {
      void refreshAfterLocalMutation()
    }
  }
  const openAssemblePreviewFromCover = (): void => {
    if (assembling) {
      setAsmMode('assemble')
      setAsmOpen(true)
    } else {
      setAsmPreviewOpen(true)
    }
  }
  const tbIcon = (paths: string[]): unknown => h('svg', {
    className: 'sw-tb-ico',
    width: 14,
    height: 14,
    viewBox: '0 0 16 16',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.75,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    'aria-hidden': 'true',
  }, ...paths.map((d, i) => h('path', { key: i, d })))

  // Prompt 605 / Prompt 710：统一顶栏运行主按钮 —— 非运行态收敛为唯一「开工 / 继续开工」按钮，运行态保持「暂停 / 中止」
  const ready0 = state?.ready ?? []
  const dispatchable0 = Math.max(ready0.length, state?.dispatchable ?? 0)
  const running0 = state?.running === true
  const runHealth = analyzeProjectRunHealth({
    allNodes: all,
    running: running0,
    dispatchable: dispatchable0,
    pendingRun: pending['run'] === true,
    headingNums: state?.headingNums?.tree,
  })
  const runBtnCls = 'sw-mini pri'
    + (runHealth.buttonVariant === 'blocked'
      ? ' sw-tb-run-blocked'
      : (runHealth.buttonVariant === 'stale'
        ? ' sw-tb-run-stale'
        : (runHealth.buttonVariant === 'idle' ? ' sw-tb-run-idle' : '')))
  const runAlertAttr = runHealth.buttonVariant === 'blocked' || runHealth.buttonVariant === 'stale'
    ? runHealth.buttonVariant
    : undefined
  const projectRunActionsNode = [
    !running0
      ? h('button', {
        key: 'run-go',
        type: 'button',
        className: runBtnCls,
        ...(runAlertAttr != null ? { 'data-run-alert': runAlertAttr } : {}),
        disabled: pending['run'] === true || !runHealth.canOpenRunModal,
        onClick: () => setRunScopeOpen(true),
        title: runHealth.buttonTitle,
      },
        tbIcon(['M4.5 3.2l8 4.8-8 4.8z']),
        h('span', { className: 'sw-run-lbl' }, pending['run'] ? '…' : runHealth.buttonLabel),
        !pending['run'] && runAlertAttr != null && runHealth.alertBadgeCount > 0
          ? h('span', { className: 'sw-run-cnt', 'aria-label': String(runHealth.alertBadgeCount) + ' 个异常节点' }, String(runHealth.alertBadgeCount))
          : null,
      )
      : null,
    running0
      ? h('button', {
        key: 'run-pause',
        type: 'button',
        className: 'sw-mini danger solid',
        disabled: state?.pausing === true,
        title: '暂停：停止派发新节点，等待当前正在生成的完成后自动停下；之后点「开工」继续。'
          + '要立刻停并打断在飞的，用「中止」。',
        onClick: () => setPauseAsk(true),
      }, tbIcon(['M5.5 3.5v9', 'M10.5 3.5v9']), state?.pausing === true ? '暂停中…' : '暂停')
      : null,
    running0
      ? h('button', {
        key: 'run-abort',
        type: 'button',
        className: 'sw-mini danger solid',
        title: '中止本轮：停派新节点，并请求打断正在生成的节点',
        onClick: () => setAborting(true),
      }, tbIcon(['M4.2 4.2h7.6v7.6H4.2z']), '中止')
      : null,
  ].filter((x) => x != null)

  const workOverlayCovering = asmPreviewOpen || versionsOpen || revisionOpen || delivOpen || depsModalOpen

  const { affectedIds, allModules, assembling, blockingIds, bodyDockStyle, compactCtrl, costSummaryText, costTitle, detailEl, editUnit, navIcon, onBackToTree, openOne, openOutlineDrawer, pausedUnits, running, selNode, showOutlineDrawerBtn, shownMods, shownNodes } = buildWorkDerivedViewState({ activeSearch, all, audit, auditErr, busyAny, complete, coverRevSeq, detailExpanded, detailRef, detailW, docFormat, filter, gen, imDockSide, imDockWidth, inlineDirtyRef, isMobileViewport, lastSelId, layoutMode, mediaRevSeq, mods, narrow, nodes, onCoverChanged: handleProjectCoverChanged, onManageChapterKnowledge: openChapterKb, onOpenAssemblePreview: openAssemblePreviewFromCover, onOpenDepsConfig: openDepsConfig, openIm, openSessionApi, openVersionsModal, outlineOpen, path, pending, pickSel, post, previewSuspended: workOverlayCovering, projectRunActions: projectRunActionsNode, props, refresh, refreshAfterLocalMutation, refreshRevisionCount, regenBy, reject, reloadAudit, run, sel, setActiveSearch, setCollapsed, setDelivInitId, setDelivOpen, setDetailExpanded, setMobilePane, setOutlineOpen, setSearchOpen, setSel, sign, state, units, usage })

  // Prompt 710：目录树浮岛顶部直白运行异常 / 前置表单卡点提醒条（正常态零占位，出现新异常自动重显）
  const runBanner = runHealth.banner
  const runBarSig = runBanner == null
    ? ''
    : [
      path,
      runBanner.kind,
      runHealth.blockedNodes.map((b) => b.id + ':' + b.reason).join(','),
      runHealth.staleDoingNodes.map((s) => s.id).join(','),
      runBanner.formNodes.map((f) => f.id).join(','),
    ].join('|')
  const runAlertBarNode = runBanner == null || runBarSig === '' || runBarDismissSig === runBarSig
    ? null
    : h('div', {
      className: 'sw-runbar ' + (runBanner.kind === 'form' ? 'is-form' : (runBanner.kind === 'stale' ? 'is-stale' : 'is-blocked')),
      role: 'status',
      'aria-live': runBanner.kind === 'form' ? 'polite' : 'assertive',
    },
      h('div', { className: 'sw-runbar-top' },
        h('svg', {
          className: 'sw-runbar-ico',
          width: 15,
          height: 15,
          viewBox: '0 0 16 16',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.6,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': true,
        },
          runBanner.kind === 'form'
            ? [
              h('circle', { key: 'c', cx: 8, cy: 8, r: 6.5 }),
              h('line', { key: 'l', x1: 8, y1: 7.2, x2: 8, y2: 11 }),
              h('circle', { key: 'd', cx: 8, cy: 4.8, r: 0.7, fill: 'currentColor', stroke: 'none' }),
            ]
            : [
              h('path', { key: 't', d: 'M8 2.2 14.2 13H1.8L8 2.2z' }),
              h('line', { key: 'l', x1: 8, y1: 6.2, x2: 8, y2: 9.6 }),
              h('circle', { key: 'd', cx: 8, cy: 11.6, r: 0.65, fill: 'currentColor', stroke: 'none' }),
            ],
        ),
        h('span', {
          className: 'sw-runbar-main',
          title: runBanner.summary + (runBanner.detailReason != null && runBanner.detailReason !== '' && !runBanner.summary.includes(runBanner.detailReason) ? '\n' + runBanner.detailReason : ''),
        }, runBanner.summary),
        h('button', {
          type: 'button',
          className: 'sw-runbar-x',
          title: '暂时收起这条提醒',
          'aria-label': '暂时收起这条提醒',
          onClick: () => setRunBarDismissSig(runBarSig),
        }, '×'),
      ),
      h('div', { className: 'sw-runbar-acts' },
        runBanner.kind === 'form'
          ? h('button', {
            type: 'button',
            className: 'sw-runbar-pri',
            onClick: () => {
              if (runBanner.targetNodeId != null && runBanner.targetNodeId !== '') {
                focusUnitInTree(runBanner.targetNodeId)
              }
            },
          }, '去填写')
          : [
            h('button', {
              key: 'view',
              type: 'button',
              className: 'sw-runbar-btn',
              onClick: () => {
                if (runBanner.blockedCount > 0) {
                  setFilter('blocked')
                  setCollapsed({})
                  if (runBanner.targetNodeId != null && runBanner.targetNodeId !== '') {
                    pickSel(runBanner.targetNodeId)
                  }
                } else if (runBanner.targetNodeId != null && runBanner.targetNodeId !== '') {
                  focusUnitInTree(runBanner.targetNodeId)
                }
              },
            }, '查看'),
            !running0 && runHealth.canOpenRunModal
              ? h('button', {
                key: 'continue',
                type: 'button',
                className: 'sw-runbar-pri',
                disabled: pending['run'] === true,
                onClick: () => setRunScopeOpen(true),
              }, '继续开工')
              : null,
          ],
      ),
    )

  // Prompt 595：上游更新轻提醒横幅迁入下方目录树浮岛顶部，保持上方控制台浮岛纯净双层齐平
  const depsBarNode = depsBarClosed || blockingIds.size === 0
    ? null
    : h('div', { className: 'sw-depsbar' },
      h('div', { className: 'sw-depsbar-top' },
        h('svg', {
          className: 'sw-depsbar-ico',
          width: 15,
          height: 15,
          viewBox: '0 0 16 16',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.6,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': true,
        },
          h('circle', { cx: 8, cy: 8, r: 6.5 }),
          h('line', { x1: 8, y1: 7.2, x2: 8, y2: 11 }),
          h('circle', { cx: 8, cy: 4.8, r: 0.7, fill: 'currentColor', stroke: 'none' }),
        ),
        h('span', { className: 'sw-depsbar-main' }, '有 ' + String(blockingIds.size) + ' 个节点上游已更新，可选是否重新生成'),
        h('button', {
          className: 'sw-depsbar-x',
          title: '暂时收起这条提醒',
          'aria-label': '暂时收起这条提醒',
          onClick: () => { setDepsBarClosed(true); if (filter === 'upstream') setFilter('') },
        }, '×'),
      ),
      h('div', { className: 'sw-depsbar-acts' },
        h('button', {
          className: 'sw-depsbar-btn' + (filter === 'upstream' ? ' on' : ''),
          'aria-pressed': filter === 'upstream',
          title: filter === 'upstream'
            ? '当前正在只看上游内容已更新的节点，再点一次恢复全部'
            : '只看这 ' + String(blockingIds.size) + ' 个上游内容已更新的节点，再点一次恢复全部',
          onClick: () => { setFilter(filter === 'upstream' ? '' : 'upstream'); setCollapsed({}) },
        }, filter === 'upstream' ? '恢复全部' : '查看'),
        h('button', {
          className: 'sw-depsbar-pri',
          disabled: pending['deps'],
          title: '退回后自动开跑',
          onClick: () => { void regenDeps() },
        }, '重新生成'),
      ),
    )

  return h('div', {
    className: 'sw-body' + (narrow ? ' sw-narrow' : '') + bodyModeCls + (imDockWidth > 0 ? ' sw-im-docked' : ''),
    style: bodyDockStyle,
  },
    h('div', { className: 'sw-top-island' },
    h('div', { className: 'sw-head' },
      h('div', { className: 'sw-h1 sw-h1-proj' },
        // Prompt 596：极简单行顶栏悬浮岛 —— 左侧为 ‹ 返回 + 内嵌多项目页签条，右侧仅保留「更多 ▾ / 配套材料 / 合稿预览」
        h('div', { className: 'sw-h1-tabs-zone', 'data-sw-no-swipe-back': '1' },
          h('button', {
            type: 'button',
            className: 'sw-btn sw-h1-nav',
            onClick: handleBack,
            title: '返回项目列表（换场景 / 换项目）\n场景：' + (state?.scenario?.name ?? '未绑定') + ' · 节点表 v' + String(state?.version ?? '?') + '\n路径：' + path,
          }, navIcon(['M10 3.5L5.5 8 10 12.5']), h('span', { className: 'sw-h1-nav-lbl' }, '返回')),
          props.tabsbar != null ? h('span', { className: 'sw-h1-sep', 'aria-hidden': 'true' }) : null,
          props.tabsbar == null ? null : props.tabsbar,
        ),
        h('div', { className: 'sw-h1-right-acts' },
          h(WorkTopbarMoreMenu, {
            busyAny,
            revisionOpenCount,
            kbRevisedCount,
            canSwapPane: !narrow && !detailExpanded,
            paneSwapped,
            themePref: props.themePref,
            themeMode: props.themeMode,
            onChangeThemePref: props.onChangeThemePref,
            cloudConnected: cloudAuto.connected,
            cloudSyncing: cloudAuto.syncing,
            cloudTone: cloudToneOfAutoState(cloudAuto),
            cloudDotCls: cloudDotClass(cloudToneOfAutoState(cloudAuto)),
            cloudPendingCount: cloudAuto.pendingProjects.length + (cloudAuto.pendingAssets ? 1 : 0),
            cloudConflictCount: cloudAuto.conflicts.length,
            cloudButtonTitle: formatCloudButtonTitle({
              provider: cloudAuto.provider,
              connected: cloudAuto.connected,
              tone: cloudToneOfAutoState(cloudAuto),
              lastSyncAt: cloudAuto.lastSyncAt ? fmtLocalFull(cloudAuto.lastSyncAt) : null,
              autoSync: cloudAuto.autoSync,
              currentAction: cloudAuto.currentAction,
              pendingCount: cloudAuto.pendingProjects.length + (cloudAuto.pendingAssets ? 1 : 0),
              conflictCount: cloudAuto.conflicts.length,
              lastError: cloudAuto.lastError,
            }),
            onSearch: () => { setSearchReplaceMode(false); setSearchOpen(true) },
            onReplace: () => { setSearchReplaceMode(true); setSearchOpen(true) },
            onOpenRevision: () => setRevisionOpen(true),
            onOpenBatch: () => { setBatchSel({}); setBatchQ(''); setBatching(true) },
            onOpenVersions: () => openVersionsModal(''),
            onOpenKb: () => { setKbFocusId(''); setKbProjOpen(true) },
            onOpenOriginals: () => { setOrigFocusId(''); setOrigLibOpen(true) },
            onTogglePaneSwap: () => {
              const next = !paneSwapped
              setPaneSwapped(next)
              savePaneSwapped(next)
              props.toast(next ? '已切换为：左目录丨右详情' : '已切换为：左详情丨右目录')
            },
            onOpenCloud: () => setCloudOpen(true),
            onOpenDeliverables: () => setDelivOpen(true),
          }),
          h('button', {
            type: 'button',
            className: 'sw-btn sw-h1-sub',
            title: '配套材料管理（独立出稿节点：导入 Word / 可视化编辑 / AI段落 + 一键导出 Word / PDF）',
            onClick: () => setDelivOpen(true),
          }, navIcon(['M3 3h7l3 3v7H3z', 'M10 3v3h3', 'M5.5 8.5h5', 'M5.5 10.8h3.5']), h('span', { className: 'sw-h1-sub-lbl' }, '配套材料')),
          h('div', { className: 'sw-h1-pri-dock' },
            h('button', {
              type: 'button',
              className: 'sw-btn pri sw-h1-pri',
              disabled: pending['assemble'] === true,
              title: assembling
                ? '合稿进行中…点开看进度 / 成品文件'
                : (state?.lastAssemble?.finishedAt != null
                  ? (state.lastAssemble.ok === true ? '上次合稿成功：' + String(state.lastAssemble.output ?? '') : '上次合稿失败：' + String(state.lastAssemble.error ?? ''))
                  : '按场景排版合成整册（需全部节点已确认）'),
              onMouseEnter: scheduleAsmPreviewPrefetch,
              onMouseLeave: clearAsmPrefetchTimer,
              onFocus: triggerAsmPreviewPrefetchNow,
              onMouseDown: triggerAsmPreviewPrefetchNow,
              onClick: () => { clearAsmPrefetchTimer(); if (assembling) { setAsmMode('assemble'); setAsmOpen(true) } else setAsmPreviewOpen(true) },
            }, navIcon(['M3 3.5h10v9H3z', 'M5.5 6.5h5', 'M5.5 9h5', 'M5.5 11.5h3']), assembling ? '合稿中…' : '合稿预览'),
          ),
        ),
      ),
      state != null && state.errors.length > 0 ? h('div', { className: 'sw-warn', style: { marginTop: '6px' } }, '校验：' + state.errors.slice(0, 3).join('；')) : null,
      // 2026-11-25（老板：合稿提醒统一到合稿弹窗里）：项目面板不再挂合稿提醒条
      state != null && state.lastRun != null && typeof state.lastRun.error === 'string' && state.lastRun.error !== ''
        ? h('div', { className: 'sw-err', style: { marginTop: '6px' } }, '上一轮：' + state.lastRun.error)
        : null,
      cloudAuto.connected && cloudAuto.conflicts.length > 0 && cloudConflictDismissSig !== conflictSignatureOf(cloudAuto.conflicts)
        ? h('div', { className: 'sw-cs-conflict-bar', role: 'status' },
          h('span', { className: 'sw-cs-conflict-bar-txt' },
            formatConflictSummary(cloudAuto.conflicts, dialogName(path)),
          ),
          h('div', { className: 'sw-cs-conflict-bar-acts' },
            h('button', {
              type: 'button',
              className: 'sw-mini',
              onClick: () => setCloudOpen(true),
            }, '打开云同步处理'),
            h('button', {
              type: 'button',
              className: 'sw-cs-conflict-bar-x',
              title: '暂时收起提醒（自动同步遇到冲突已自动跳过）',
              'aria-label': '关闭提醒',
              onClick: () => setCloudConflictDismissSig(conflictSignatureOf(cloudAuto.conflicts)),
            }, '×'),
          ),
        )
        : null,
    ),
    ),
    h('div', { className: 'sw-mid' + (paneSwapped ? ' is-swapped' : ''), ref: midRef },
      // v0.16.2：先详情（左）、再模块树/项目（右，占满剩余宽度）；窄屏详情走 .sw-main 里的抽屉
      detailEl,
      detailEl == null ? null : h('div', {
        className: 'sw-dragh',
        role: 'separator',
        'aria-orientation': 'vertical',
        title: '拖动调整详情栏宽度；双击恢复默认',
        onPointerDown: startDetailDrag,
        onMouseDown: (e: { preventDefault(): void; clientX: number; button?: number; currentTarget?: EventTarget | null }) => {
          if (typeof PointerEvent === 'undefined') startDetailDrag(e)
        },
        onDoubleClick: resetDetailWidth,
      }),
      h('div', { className: 'sw-left' },
        h('div', { className: 'sw-main' },
            h('div', { className: 'sw-left-ctrl-island' },
              h(Stats, {
                nodes: all,
                warnings: state?.warnings.length ?? 0,
                filter,
                onFilter: (k: FilterKey) => { setFilter(k); setCollapsed({}) },
                onWarn: () => { setSheetFocusWarn(true); setSheet('log') },
                onLog: () => { setSheetFocusWarn(false); setSheet('log') },
              }),
              // 左侧工具栏（Prompt 605）：桌面端精简为 [按模块 | 按依赖] · 展开 · 收起 · 节点管理 · 打开会话 · 收起目录；窄屏/移动端兜底保留「开工」入口
              h('div', { className: 'sw-workhead' },
                h(HScrollBar, { className: 'sw-workhead-hs', size: 'none', fadeBg: 'var(--sw-pane-main, #ffffff)' },
                  h('div', { className: 'sw-toolbar' + (compactCtrl ? ' compact' : '') },
                    h('div', { className: 'sw-toolbar-r1' },
                      (narrow || layoutMode === 'mobile')
                        ? h('div', { className: 'sw-toolbar-pri' },
                          projectRunActionsNode,
                          filter === '' ? null : h('span', { className: 'sw-filter-n' }, '筛出 ' + String(shownNodes.length) + ' 个'),
                        )
                        : (filter === '' ? null : h('span', { className: 'sw-filter-n' }, '筛出 ' + String(shownNodes.length) + ' 个')),
                      h('div', { className: 'sw-seg', role: 'group', 'aria-label': '视图' },
                        h('button', { className: mode === 'module' ? 'on' : undefined, onClick: () => setMode('module') }, '按模块'),
                        h('button', { className: mode === 'dep' ? 'on' : undefined, onClick: () => setMode('dep'), title: '按依赖分层：第 1 层没有上游，同层互不依赖可并行开工' }, '按依赖'),
                      ),
                    ),
                    h('div', { className: 'sw-toolbar-r2' },
                      h('div', { className: 'sw-toolbar-aux' },
                        (() => {
                          const foldState = computeModTreeFoldState(mods, collapsed)
                          const foldLabels = getModTreeFoldLabels(foldState, {
                            filtering: filter !== '',
                            inactiveReason: mode !== 'module' ? '仅在「按模块」视图下可用' : undefined,
                          })
                          return h('div', { className: 'sw-tb-fold-grp', role: 'group', 'aria-label': '目录逐级展开与收起' },
                            h('button', {
                              type: 'button',
                              className: 'sw-mini sw-tb-fold-btn',
                              disabled: foldLabels.expandDisabled,
                              title: foldLabels.expandTitle,
                              onClick: () => setCollapsed((cur) => stepExpandModTree(mods, cur)),
                            }, '展开'),
                            h('button', {
                              type: 'button',
                              className: 'sw-mini sw-tb-fold-btn',
                              disabled: foldLabels.collapseDisabled,
                              title: foldLabels.collapseTitle,
                              onClick: () => setCollapsed((cur) => stepCollapseModTree(mods, cur)),
                            }, '收起'),
                          )
                        })(),
                        h('span', { className: 'sw-tb-sep', 'aria-hidden': 'true' }),
                        h('button', {
                          type: 'button',
                          className: 'sw-mini',
                          disabled: busy || state == null || all.length === 0,
                          title: '打开项目「节点管理」工作台：配置节点与表单、编排前置依赖或与节点库同步',
                          onClick: () => openDepsConfig(selNode?.id ?? all[0]?.id ?? '', 'config'),
                        }, h(UiIcon, { name: 'settings' }), '节点管理'),
                        h('button', {
                          type: 'button',
                          className: 'sw-mini',
                          title: selNode != null
                            ? ('在工作台助手打开「' + selNode.title + '」会话（支持查看实时进度、纠偏与补充材料）')
                            : '打开当前项目工作台助手会话',
                          'aria-label': '打开会话',
                          onClick: () => openIm(selNode != null ? ('unit:' + selNode.id) : undefined),
                        },
                          tbIcon(['M2.5 3.5h11a1 1 0 0 1 1 1v6.5a1 1 0 0 1-1 1H6l-3 2v-2h-.5a1 1 0 0 1-1-1V4.5a1 1 0 0 1 1-1z']),
                          '打开会话',
                        ),
                        // 布局诊断：只在 sw-debug=1 / ?swdebug=1 时出现，正常使用看不到
                        debugOn() ? h(LayoutProbe, { key: 'diag' }) : null,
                      ),
                      !narrow && layoutMode !== 'mobile'
                        ? h('button', {
                          type: 'button',
                          className: 'sw-mini sw-tb-collapse-tree',
                          title: '收起目录（全宽阅读）',
                          'aria-label': '收起目录',
                          onClick: () => setDetailExpanded(true),
                        },
                          tbIcon(['M2.5 3h11a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z', 'M5.5 3v10', 'M10.2 6L8.2 8l2 2']),
                        )
                        : null,
                    ),
                  ),
                ),
              ),
            ),
            ...renderWorkCanvasAndMobileDrawer({ activeSearch, all, audit, auditErr, busyAny, changedUpstreamMap, closeSel, collapsed, complete, costSummaryText, costTitle, coverRevSeq, depsBar: depsBarNode, docFormat, editUnit, filter, gen, hasDeps, inlineDirtyRef, layoutMode, mediaRevSeq, mobilePane, mode, mods, narrow, nodes, onBackToTree, onCoverChanged: handleProjectCoverChanged, onManageChapterKnowledge: openChapterKb, onOpenAssemblePreview: openAssemblePreviewFromCover, onOpenDepsConfig: openDepsConfig, openIm, openOne, openOutlineDrawer, openVersionsModal, outlineOpen, path, pickSel, post, previewSuspended: workOverlayCovering, projectCoverSummary, projectRunActions: projectRunActionsNode, props, refreshAfterLocalMutation, refreshRevisionCount, regenBy, reject, reloadAudit, renameReq, runAlertBar: runAlertBarNode, sel, selNode, setActiveSearch, setAdding, setCollapsed, setCtxMenu, setDelivInitId, setDelivOpen, setSearchOpen, showOutlineDrawerBtn, shownMods, shownNodes, sign, state, titleById, units }),
        ),
      ),
      ...renderWorkOutlineDrawerNode({ collapsed, coverSummary: projectCoverSummary, mods, onBackToTree, outlineOpen, pickSel, sel, setCollapsed, setOutlineOpen, showOutlineDrawerBtn, state }),
    ),
    depsModalOpen
      ? h(ProjectDepsModal, {
        key: 'proj-deps-modal',
        dir: path,
        projectName: state?.plan?.name ?? props.name,
        mods,
        nodes: all,
        allNodes: nodes,
        headingNums: state?.headingNums,
        initialUnitId: depsModalInitId,
        initialTab: depsModalInitTab,
        busy: busyAny,
        toast: props.toast,
        onEditUnit: editUnit,
        onManageChapterKnowledge: openChapterKb,
        onSaved: async () => {
          await refreshAfterLocalMutation()
          await reloadAudit()
        },
        onClose: () => { setDepsModalOpen(false); setDepsModalInitId(null); setDepsModalInitTab('config') },
      })
      : null,
    ...renderWorkOverlaysPart1({ aborting, addInit, adding, affectedIds, all, allModules, audit, batchCollapsed, batchQ, batchSel, batching, blockingIds, cloudOpen, ctxMenu, ctxMenuRef, delivInitId, delivOpen, doBatchRegen, doBatchRegenPicked, doBatchSign, mods, moduleOptions, moving, onManageChapterKnowledge: openChapterKb, onOpenDepsConfig: openDepsConfig, onReplaceChapterFromKnowledge: openChapterKbReplace, onReplaceUnitFromKnowledge: openUnitKbReplace, path, pausedUnits, pending, pickSel, pollCloudAutoState, props, reclaiming, refresh, refreshAfterLocalMutation, removeEmptyMod, removeInit, removing, retrying, running, selNode, setAborting, setAddInit, setAdding, setBatchCollapsed, setBatchQ, setBatchSel, setBatching, setCloudOpen, setCtxMenu, setDelivInitId, setDelivOpen, setMoving, setReclaiming, setRemoveInit, setRemoving, setRenameReq, setRetrying, setSel, setSheet, setSheetFocusWarn, setTransferOpen, sheet, sheetFocusWarn, state, transferOpen, units }),
    asmPreviewOpen
      ? h(AssemblePreviewModal, {
        key: 'asm-preview',
        dir: path,
        projectName: state?.plan?.name ?? props.name,
        toast: props.toast,
        externalRev: mediaRevSeq,
        jumpTarget: asmPreviewJumpTarget,
        suspended: asmOpen,
        initialOutline: previewInitialOutline,
        onOpenFiles: () => { setAsmDefaultTrackChanges(false); setAsmMode('history'); setAsmOpen(true) },
        onOpenCoverVersions: () => openVersionsModal(WORK_COVER_SEL_ID),
        onProceedAssemble: (opts) => { setAsmDefaultTrackChanges(opts?.trackChanges === true); setAsmMode('assemble'); setAsmOpen(true) },
        onJumpToNode: (nodeId: string) => {
          focusUnitInTree(nodeId)
          setAsmPreviewOpen(false)
        },
        onRefresh: () => { void refreshAfterLocalMutation(); refreshRevisionCount() },
        onRevisionChanged: refreshRevisionCount,
        onDraftsChange: setAsmPreviewDrafts,
        onClose: () => { setAsmPreviewOpen(false); setAsmPreviewDrafts({}); setAsmPreviewJumpTarget(null) },
        renderTableModal: (opts) => h(MdTableModal, opts),
      })
      : null,
    asmOpen
      ? h(AssembleSheet, {
        key: 'asm',
        dir: path,
        projectName: state?.plan?.name ?? props.name,
        asm: state?.lastAssemble ?? null,
        assembling,
        busy: pending['assemble'] === true,
        overPreview: asmPreviewOpen,
        mode: asmMode,
        defaultTrackChanges: asmDefaultTrackChanges,
        previewDrafts: asmPreviewOpen ? asmPreviewDrafts : undefined,
        units,
        mods,
        nodes: state?.nodes,
        headingNums: state?.headingNums?.detail,
        retryErr: asmReqErr,
        onClearRetryErr: () => setAsmReqErr(''),
        onRefresh: refresh,
        onJumpToNode: (nodeId: string) => {
          if (asmPreviewOpen) {
            setAsmOpen(false)
            setAsmReqErr('')
            setAsmPreviewJumpTarget((prev) => ({ nodeId, seq: (prev?.seq ?? 0) + 1 }))
            return
          }
          focusUnitInTree(nodeId)
          setAsmOpen(false)
          setAsmReqErr('')
        },
        onClose: () => { setAsmOpen(false); setAsmReqErr('') },
        onRetry: (opts) => {
          const isPartialExport = Array.isArray(opts.includeIds) && opts.includeIds.length > 0
          const previewHints = !isPartialExport && Object.keys(asmPreviewDrafts).length === 0
            ? getPreviewTocPageHints(path, opts.formatId || docFormat?.id || '')
            : null
          void post('/assemble', {
            withPdf: opts.withPdf,
            ...(opts.refreshToc === true ? { refreshToc: true } : {}),
            ...(opts.formatId ? { formatId: opts.formatId } : {}),
            ...(opts.trackChanges === true ? { trackChanges: true, baseline: opts.baseline ?? 'last_merge' } : {}),
            ...(isPartialExport ? {
              includeIds: opts.includeIds,
              includeCover: opts.includeCover !== false,
              includeToc: opts.includeToc !== false,
            } : {}),
            ...(previewHints != null ? {
              tocPageHints: {
                headings: previewHints.headings,
                figures: previewHints.figures,
                tables: previewHints.tables,
              },
            } : {}),
          })
        },
        toast: props.toast,
      })
      : null,
    pauseAsk
      ? h(PauseModal, {
        key: 'pause',
        dir: path,
        inFlight: units.filter((u) => u.status === 'doing').map((u) => u.id),
        onDone: refresh,
        onClose: () => setPauseAsk(false),
        toast: props.toast,
      })
      : null,
    ...renderWorkOverlaysPart2({ closeVersionsModal, closedRef, docFormat, inlineDirtyRef, mods, nodeById, path, pendingSwitchSel, pickSearchHit, props, refreshAfterLocalMutation, revisionOpen, searchBusy, searchCase, searchContentOnly, searchErr, searchFocusTrigger, searchIncludeSvg, searchOpen, searchQuery, searchReplaceMode, searchRes, setPendingSwitchSel, setRevisionOpen, setRevisionOpenCount, setSearchBusy, setSearchCase, setSearchContentOnly, setSearchErr, setSearchFocusTrigger, setSearchIncludeSvg, setSearchOpen, setSearchQuery, setSearchReplaceMode, setSearchRes, setSel, setVersionsDirectCompare, setVersionsOpen, state, toggleVersionsFullscreen, units, versionsCompareReq, versionsDirectCompare, versionsFullscreen, versionsInitialNodeId, versionsOpen }),
    kbProjOpen
      ? h(ProjectKnowledgeModal, {
        key: 'proj-kb-modal:' + kbFocusId,
        dir: path,
        projectName: state?.plan?.name ?? '',
        nodes: all,
        chapters: allModules.map((m) => ({ id: m.id, title: m.title })),
        initialKbId: kbFocusId || undefined,
        onOpenOriginal: (origId: string) => {
          setKbProjOpen(false)
          setKbFocusId('')
          setOrigFocusId(origId)
          setOrigLibOpen(true)
        },
        toast: props.toast,
        onRefreshState: () => { void refreshAfterLocalMutation(); refreshKbRevisedCount() },
        onJumpUnit: (uid: string) => { setKbProjOpen(false); setKbFocusId(''); setSel(uid) },
        onClose: () => { setKbProjOpen(false); setKbFocusId(''); refreshKbRevisedCount() },
      })
      : null,
    origLibOpen
      ? h(OriginalsManagerModal, {
        key: 'proj-orig-modal:' + origFocusId,
        overSheet: true,
        initialOriginalId: origFocusId || undefined,
        onOpenKnowledge: (kbId: string) => {
          setOrigLibOpen(false)
          setOrigFocusId('')
          setKbFocusId(kbId)
          setKbProjOpen(true)
        },
        onClose: () => { setOrigLibOpen(false); setOrigFocusId('') },
        toast: props.toast,
      })
      : null,
    chapterKbTarget != null
      ? h(ChapterKnowledgeModal, {
        key: 'chap-kb-' + chapterKbTarget.id,
        dir: path,
        chapterId: chapterKbTarget.id,
        chapterTitle: chapterKbTarget.title,
        toast: props.toast,
        onSaved: () => { void refreshAfterLocalMutation(); refreshKbRevisedCount() },
        onClose: () => setChapterKbTarget(null),
      })
      : null,
    kbReplaceTarget != null
      ? h(KnowledgeReplaceUnitModal, {
        key: 'kb-rep-' + (kbReplaceTarget.targetUnit?.id ?? kbReplaceTarget.chapterTitle ?? 'chapter'),
        dir: path,
        targetUnit: kbReplaceTarget.targetUnit,
        chapterTitle: kbReplaceTarget.chapterTitle,
        candidateUnits: kbReplaceTarget.candidateUnits,
        toast: props.toast,
        onReplaced: (res) => {
          setKbReplaceTarget(null)
          void refreshAfterLocalMutation()
          pickSel(res.unitId)
          const rebaseTip = typeof res.rebasedHeadings === 'number' && res.rebasedHeadings > 0
            ? ` · 已适配 ${String(res.rebasedHeadings)} 处子标题`
            : ''
          props.toast(`已用知识库「${res.kbTitle}」替换「${res.unitTitle}」（v${String(res.n)} · 已设为待确认${rebaseTip}）`)
        },
        onClose: () => setKbReplaceTarget(null),
      })
      : null,
    runScopeOpen
      ? h(RunScopeModal, {
        key: 'run-scope-modal',
        mods,
        allNodes: all,
        canceledModIds: new Set((state?.nodes ?? []).filter((n) => n.type === 'module' && n.status === 'canceled').map((n) => n.id)),
        headingNums: state?.headingNums?.detail,
        running: running0,
        busy: pending['run'] === true,
        onConfirm: (selectedIds, isAll, extra) => {
          setRunScopeOpen(false)
          const unblockIds = extra?.unblockIds ?? []
          const reclaimIds = extra?.reclaimIds ?? []
          const payload: Record<string, unknown> = {}
          if (!isAll) payload.ids = selectedIds
          if (unblockIds.length > 0) payload.unblockIds = unblockIds
          if (reclaimIds.length > 0) payload.reclaimIds = reclaimIds
          void post('/run', payload)
        },
        onClose: () => setRunScopeOpen(false),
      })
      : null,
  )
}

/** 顶层两态：dialog（当前对话目录）为空 → 入口屏；有值 → 项目屏（带项目页签条）。 */
function Dock(props?: { sessionId?: string }): unknown {
  const rootRef = useRef<HTMLDivElement | null>(null)
  const [themePref, setThemePref] = useState<SwThemePref>(() => readStoredThemePref())
  const [lightPalette, setLightPalette] = useState<SwLightPalette>(() => readStoredLightPalette())
  const [hostDark, setHostDark] = useState<boolean>(() => detectHostDarkTheme())
  const themeMode: SwThemeMode = themePref === 'auto' ? (hostDark ? 'dark' : 'light') : themePref
  useEffect(() => {
    mountedThemeDockCount += 1
    const onExternalTheme = (ev: Event): void => {
      const detail = (ev as CustomEvent<SwThemePref>).detail
      if (detail === 'auto' || detail === 'light' || detail === 'dark') {
        setThemePref(detail)
        if (detail === 'auto') setHostDark(detectHostDarkTheme())
      }
    }
    const onExternalPalette = (ev: Event): void => {
      const detail = (ev as CustomEvent<SwLightPalette>).detail
      if (isSwLightPalette(detail)) setLightPalette(detail)
    }
    const syncHost = (): void => {
      setHostDark(detectHostDarkTheme())
    }
    if (typeof window !== 'undefined') {
      window.addEventListener(SW_THEME_CHANGE_EVENT, onExternalTheme)
      window.addEventListener(SW_PALETTE_CHANGE_EVENT, onExternalPalette)
      window.addEventListener('sw-host-theme-sync', syncHost)
    }
    let hostObs: MutationObserver | null = null
    try {
      if (typeof MutationObserver === 'function' && typeof document !== 'undefined') {
        hostObs = new MutationObserver(syncHost)
        const obsOpts: MutationObserverInit = {
          attributes: true,
          attributeFilter: ['class', 'data-theme', 'data-color-scheme', 'data-mode', 'data-ds-dark-theme', 'data-ds-theme-source', 'style'],
        }
        if (document.documentElement != null) hostObs.observe(document.documentElement, obsOpts)
        if (document.body != null) hostObs.observe(document.body, obsOpts)
      }
    } catch { /* 忽略宿主观察器异常 */ }
    let mediaQuery: MediaQueryList | null = null
    try {
      if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
        mediaQuery = window.matchMedia('(prefers-color-scheme: dark)')
        mediaQuery?.addEventListener?.('change', syncHost)
      }
    } catch { /* 忽略 */ }
    return () => {
      if (typeof window !== 'undefined') {
        window.removeEventListener(SW_THEME_CHANGE_EVENT, onExternalTheme)
        window.removeEventListener(SW_PALETTE_CHANGE_EVENT, onExternalPalette)
        window.removeEventListener('sw-host-theme-sync', syncHost)
      }
      try { hostObs?.disconnect() } catch { /* 忽略 */ }
      try { mediaQuery?.removeEventListener?.('change', syncHost) } catch { /* 忽略 */ }
      mountedThemeDockCount = Math.max(0, mountedThemeDockCount - 1)
      if (mountedThemeDockCount === 0) {
        syncDocumentTheme('light')
        syncDocumentLightPalette(null)
      }
    }
  }, [])
  useEffect(() => {
    syncDocumentTheme(themeMode)
  }, [themeMode])
  useEffect(() => {
    syncDocumentLightPalette(lightPalette)
  }, [lightPalette])
  // Prompt 187 / Prompt 193：仅在主列 main 槽位（props?.sessionId == null）首次挂载时尝试收起宿主左侧对话栏，右侧停靠栏绝不触发
  useEffect(() => {
    if (props?.sessionId != null) return
    const c = (window as unknown as { __swCtx?: SlotsCtx }).__swCtx
    if (c?.layout == null) return
    let cancelled = false
    const attempt = (): void => {
      if (cancelled) return
      tryCollapseHostLeftSidebar(c.layout, rootRef.current)
    }
    if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
      const rafId = window.requestAnimationFrame(attempt)
      return () => {
        cancelled = true
        try { window.cancelAnimationFrame?.(rafId) } catch { /* 忽略 */ }
      }
    }
    attempt()
    return () => { cancelled = true }
  }, [])

  const pendingHealDirRef = useRef<string | null>(null)
  const [dialog, setDialog] = useState<string | null>(() => {
    const cur = readCurrent()
    if (cur != null && isForeignOsPath(cur)) {
      pendingHealDirRef.current = cur
      return null
    }
    return cur
  })
  /** 手动关闭隐藏的页签目录（持久化在本机，避免下次自动弹出） */
  const [hiddenDirs, setHiddenDirs] = useState<string[]>(() => readHiddenTabs())
  const hiddenRef = useRef<string[]>(hiddenDirs)
  useEffect(() => { hiddenRef.current = hiddenDirs; writeHiddenTabs(hiddenDirs) }, [hiddenDirs])
  /** 服务端全部项目（按 updatedAt 倒序，供「全部项目 ▾」速切与初始页签同步） */
  const [allProjects, setAllProjects] = useState<ProjTab[]>([])
  /** 顶部展示的项目页签（初始按最新修改时间倒序，点选切换时不跳序） */
  const [tabs, setTabs] = useState<ProjTab[]>(() => {
    const list = readTabs().filter((t) => !isForeignOsPath(t.dir))
    const cur = readCurrent()
    if (cur != null && !isForeignOsPath(cur) && !list.some((t) => t.dir === cur)) {
      list.unshift({ dir: cur, name: dialogName(cur) })
    }
    return list
  })
  /** 只看在跑的项目（当前页签始终保留），随本机记忆 */
  const [onlyRunning, setOnlyRunning] = useState<boolean>(() => readOnlyRunning())
  /** 页签上的「在跑 / 完成数」：/unit/summary 5 秒一轮，只解析板子 */
  const [sum, setSum] = useState<Record<string, TabSummary>>({})
  /** 当前页签（给摘要轮询与列表同步用） */
  const dialogRef = useRef<string | null>(dialog)
  useEffect(() => { dialogRef.current = dialog }, [dialog])
  /** 记录上次是否为项目屏：仅在挂载与从首页进入项目屏时同步排序，点页签切换时不跳序 */
  const inProj = dialog != null
  const [startDeliverableId, setStartDeliverableId] = useState('')
  const [startUnitId, setStartUnitId] = useState('')
  const [startView, setStartView] = useState<'project' | 'deliverables' | 'versions' | 'assemble' | 'assemble_history' | ''>('')
  const [startCompareReq, setStartCompareReq] = useState<VersionsInitialCompareReq | null>(null)
  const [startViewSeq, setStartViewSeq] = useState(0)
  const compareReqSeqRef = useRef(0)
  /** Prompt 202：全工作台唯一「工作台助手」顶层状态（跨首页 ↔ 项目不断线，仅主列工作台挂载） */
  const [imOpen, setImOpen] = useState(false)
  const [imThreadId, setImThreadId] = useState('')
  const [imOpenSeq, setImOpenSeq] = useState(0)
  const [imDraftReq, setImDraftReq] = useState<{
    seq: number
    text: string
    createNewThread?: boolean
    threadTitle?: string
  } | null>(null)
  const [pendingApprovals, setPendingApprovals] = useState<Array<{ project: string; threadId: string; count: number; earliestAt: number }>>([])
  const [liveRunningProjects, setLiveRunningProjects] = useState(0)
  const [liveRunningUnits, setLiveRunningUnits] = useState(0)
  const [approvalRefreshSeq, setApprovalRefreshSeq] = useState(0)
  const [workIm, setWorkIm] = useState<WorkImBridge | null>(null)
  const [homeRefreshSeq, setHomeRefreshSeq] = useState(0)
  const [openManagerReq, setOpenManagerReq] = useState<EntryOpenManagerReq | null>(null)
  const mgrReqSeqRef = useRef(0)
  const [toastMsg, setToastMsg] = useState('')
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const toast = (s: string): void => {
    setToastMsg(s)
    if (timer.current != null) clearTimeout(timer.current)
    timer.current = setTimeout(() => setToastMsg(''), 2600)
  }

  const activeProjNameForVoice = dialog != null
    ? (allProjects.find((p) => p.dir === dialog)?.name || dialogName(dialog))
    : ''
  const voiceCtrl = useVoiceMemoController({
    projectDir: dialog,
    projectName: activeProjNameForVoice,
    toast,
  })

  const onChangeThemePref = (next: SwThemePref): void => {
    setThemePref(next)
    writeThemePref(next)
    if (next === 'auto') setHostDark(detectHostDarkTheme())
    try {
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent(SW_THEME_CHANGE_EVENT, { detail: next }))
      }
    } catch { /* 忽略 */ }
    toast('外观已设为：' + (next === 'auto' ? '跟随 DSH' : (next === 'dark' ? '深色模式' : '浅色模式')))
  }

  /** 页签列表变了就记住（下次打开还在） */
  useEffect(() => { writeTabs(tabs) }, [tabs])

  const lastDialogsSyncAtRef = useRef(0)
  const allProjectsCountRef = useRef(0)
  allProjectsCountRef.current = allProjects.length

  /** 将项目列表同步到页签条：严格保留用户已排好的页签顺序，仅刷新元数据/删失效项/末尾补新增 */
  const applySyncedDialogs = (raw: readonly DialogListResponse['dialogs'][number][]): void => {
    lastDialogsSyncAtRef.current = Date.now()
    const sorted: ProjTab[] = [...raw]
      .sort((a, b) => {
        const ta = Date.parse(a.updatedAt || '')
        const tb = Date.parse(b.updatedAt || '')
        return (Number.isNaN(tb) ? 0 : tb) - (Number.isNaN(ta) ? 0 : ta)
      })
      .map((d) => ({
        dir: d.dir,
        name: d.name !== '' ? d.name : dialogName(d.dir),
        updatedAt: d.updatedAt,
        done: d.done,
        total: d.tasks,
        running: d.running === true,
      }))
    let cur = dialogRef.current
    const pendingHeal = pendingHealDirRef.current
    pendingHealDirRef.current = null
    const candidateCur = cur ?? pendingHeal
    if (candidateCur != null && !sorted.some((p) => sameProjDir(p.dir, candidateCur))) {
      const healedDir = resolveLocalProjectDir(candidateCur, { projects: sorted })
      const matchedHealed = healedDir !== '' ? sorted.find((p) => sameProjDir(p.dir, healedDir)) : undefined
      if (matchedHealed != null) {
        cur = matchedHealed.dir
        dialogRef.current = matchedHealed.dir
        writeCurrent(matchedHealed.dir)
        setDialog(matchedHealed.dir)
      } else if (isForeignOsPath(candidateCur, { projects: sorted })) {
        cur = null
        dialogRef.current = null
        writeCurrent(null)
        setOpenManagerReq(null)
        setProjManagerReq(null)
        setDialog(null)
      } else if (cur != null) {
        sorted.unshift({ dir: cur, name: dialogName(cur) })
      }
    } else if (candidateCur != null) {
      const matched = sorted.find((p) => sameProjDir(p.dir, candidateCur))
      if (matched != null && (cur == null || matched.dir !== cur)) {
        cur = matched.dir
        dialogRef.current = matched.dir
        writeCurrent(matched.dir)
        setDialog(matched.dir)
      }
    }
    setAllProjects(sorted)
    setTabs((prev) => {
      const cleanedPrev = prev.filter((t) => !isForeignOsPath(t.dir, { projects: sorted }))
      return mergeSyncedProjTabs(cleanedPrev, sorted, hiddenRef.current, cur)
    })
  }

  const syncDialogsToTabs = async (): Promise<void> => {
    try {
      const j = await apiGet<DialogListResponse & { ok?: boolean }>(API + '/dialogs')
      const raw = Array.isArray(j.dialogs) ? j.dialogs : []
      applySyncedDialogs(raw)
    } catch { /* 接口失败时沿用本地缓存页签 */ }
  }

  /** 手动拖动排序项目页签，写入 state 后由 useEffect 持久化到 localStorage */
  const reorderTabs = (fromDir: string, toDir: string, place: 'before' | 'after'): void => {
    setTabs((prev) => reorderProjTabs(prev, fromDir, toDir, place))
  }

  useEffect(() => {
    // 首页已挂载 Entry 时由 Entry.load() 统一拉取 /dialogs 并回调 applySyncedDialogs，消除同毫秒双发
    if (!inProj && pendingHealDirRef.current == null) return
    // 从首页点进项目且 5s 内刚同步过项目列表时跳过冗余 /dialogs 请求
    if (inProj && allProjectsCountRef.current > 0 && Date.now() - lastDialogsSyncAtRef.current < 5000) return
    void syncDialogsToTabs()
  }, [inProj])

  /** 汇总页签与全量最近活跃项目目录（去重上限 64），确保收起页签与首页卡片均能获得实时状态 */
  const summaryTargetDirs = useMemo(() => {
    const out: string[] = []
    const seen: string[] = []
    const pushDir = (raw: string): void => {
      if (raw === '' || out.length >= 64) return
      if (seen.some((existing) => sameProjDir(existing, raw))) return
      seen.push(raw)
      out.push(raw)
    }
    for (const t of tabs) pushDir(t.dir)
    for (const p of allProjects) pushDir(p.dir)
    return out
  }, [tabs, allProjects])
  const summaryTargetKey = summaryTargetDirs.join('|')

  /** 多项目摘要：页签条、全部项目下拉与首页卡片的「在跑 / 完成数」，只问板子计数，不拉 /state */
  useEffect(() => {
    if (summaryTargetDirs.length === 0) return
    let stop = false
    const load = async (): Promise<void> => {
      if (typeof document !== 'undefined' && document.hidden) return
      const q = summaryTargetDirs.map((dir) => 'dialog=' + encodeURIComponent(dir)).join('&')
      try {
        const r = await fetch(API + '/unit/summary?' + q)
        const j = await bodyOf<{ ok?: boolean; items?: TabSummary[] }>(r)
        if (!r.ok || j.ok !== true || !Array.isArray(j.items)) return
        const m: Record<string, TabSummary> = {}
        for (const it of j.items) m[it.dir] = it
        if (!stop) {
          setSum((prev) => {
            const prevKeys = Object.keys(prev)
            const nextKeys = Object.keys(m)
            if (prevKeys.length !== nextKeys.length) return m
            for (const k of nextKeys) {
              const a = prev[k]
              const b = m[k]
              if (
                a == null
                || b == null
                || a.dir !== b.dir
                || a.name !== b.name
                || a.running !== b.running
                || (a.doing ?? 0) !== (b.doing ?? 0)
                || a.total !== b.total
                || a.done !== b.done
                || a.blocked !== b.blocked
                || a.exists !== b.exists
              ) return m
            }
            return prev
          })
        }
        /**
         * v0.25.0：页签对应的项目目录被删（清空旧项目/手动删目录）→ 自动收掉这个页签。
         * 之前只标 error，页签永远留在那儿，点开就是"未读到节点表"。
         * 当前页签被收掉时落到剩下的第一个；一个不剩就回入口屏。
         */
        const dead = j.items.filter((it) => it.exists === false).map((it) => it.dir)
        if (!stop && dead.length > 0) {
          const remaining = tabs.filter((t) => !dead.includes(t.dir))
          const cur = dialogRef.current
          if (cur != null && dead.includes(cur)) {
            const fb = remaining[0] ?? null
            writeCurrent(fb?.dir ?? null)
            setOpenManagerReq(null)
            setProjManagerReq(null)
            setDialog(fb?.dir ?? null)
          }
          setTabs(remaining)
          setAllProjects((prev) => prev.filter((p) => !dead.includes(p.dir)))
        }
      } catch { /* 摘要失败不影响面板；下一轮再试 */ }
    }
    void load()
    const onVis = (): void => {
      if (typeof document !== 'undefined' && !document.hidden) void load()
    }
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVis)
    const t = setInterval(() => { void load() }, 5000)
    return () => {
      stop = true
      clearInterval(t)
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVis)
    }
  }, [summaryTargetKey])

  /** 打开一个对话（从首页或「全部项目 ▾」）：自动从隐藏列表移出并恢复显示在页签条里 */
  const open = (dir: string, name: string): void => {
    if (dir === '') return
    writeCurrent(dir)
    setHiddenDirs((prev) => (prev.includes(dir) ? prev.filter((d) => d !== dir) : prev))
    const meta = allProjects.find((p) => p.dir === dir)
    setTabs((prev) => (prev.some((t) => t.dir === dir) ? prev : [meta ?? { dir, name }, ...prev]))
    setOpenManagerReq(null)
    setProjManagerReq(null)
    setDialog(dir)
    if (dir !== dialog) {
      toast('已打开「' + name + '」')
    }
  }

  /** Prompt 198 / Prompt 202 / Prompt 245 / Prompt 517：支持从工作台助手携带目标交付物、节点、视图或版本对比请求直达项目工作台 */
  const openFromEntry = (
    dir: string,
    name: string,
    opts?: {
      deliverableId?: string
      unitId?: string
      view?: 'project' | 'deliverables' | 'versions' | 'assemble' | 'assemble_history'
      compareReq?: VersionsInitialCompareReq | null
    },
  ): void => {
    setOpenManagerReq(null)
    setProjManagerReq(null)
    setStartDeliverableId(opts?.deliverableId ?? '')
    setStartUnitId(opts?.unitId ?? '')
    setStartView(opts?.compareReq != null ? 'versions' : (opts?.view ?? ''))
    setStartCompareReq(opts?.compareReq ?? null)
    if (
      (opts?.deliverableId ?? '') !== ''
      || (opts?.unitId ?? '') !== ''
      || (opts?.view ?? '') !== ''
      || opts?.compareReq != null
    ) {
      setStartViewSeq((s) => s + 1)
    }
    open(dir, name)
  }

  /** Prompt 202：顶层统一打开「工作台助手」（首页与项目屏共用） */
  const openIm = (threadId = ''): void => {
    setImThreadId(threadId)
    setImOpenSeq((s) => s + 1)
    setImOpen(true)
  }

  /** Prompt 460 / Prompt 467：脚本编辑器「AI 生成代码」一键呼出右侧并排工作台助手并新建专属会话 */
  useEffect(() => {
    if (typeof window === 'undefined') return
    const onScriptAssist = (ev: Event): void => {
      const detail = (ev as CustomEvent<OpenImScriptAssistDetail>).detail
      const clean = typeof detail?.prompt === 'string' ? detail.prompt.trim() : ''
      if (clean !== '') {
        const cleanTitle = typeof detail?.threadTitle === 'string' ? detail.threadTitle.trim() : ''
        setImDraftReq((prev) => ({
          seq: (prev?.seq ?? 0) + 1,
          text: clean,
          ...(detail?.createNewThread === true ? { createNewThread: true } : {}),
          ...(cleanTitle !== '' ? { threadTitle: cleanTitle } : {}),
        }))
      }
      openIm('')
    }
    window.addEventListener(SW_OPEN_IM_SCRIPT_ASSIST_EVENT, onScriptAssist as EventListener)
    return () => window.removeEventListener(SW_OPEN_IM_SCRIPT_ASSIST_EVENT, onScriptAssist as EventListener)
  }, [])

  /** 轮询全工作台待审批会话与实时运行聚合，驱动侧栏入口图标、助手悬浮球与项目栏闪动提醒 */
  useEffect(() => {
    if (props?.sessionId != null) return
    let alive = true
    const loadApprovals = async (): Promise<void> => {
      try {
        const j = await apiGet<{
          ok?: boolean
          items?: Array<{ project: string; threadId: string; count: number; earliestAt: number }>
          runningProjects?: number
          runningUnits?: number
          runningProjectKeys?: string[]
        }>(
          API + '/im/pending-approvals?_t=' + String(Date.now()),
        )
        if (!alive || j.ok !== true || !Array.isArray(j.items)) return
        const nextItems = j.items
        const nextRunningProjects = typeof j.runningProjects === 'number' && Number.isFinite(j.runningProjects) && j.runningProjects > 0
          ? Math.floor(j.runningProjects)
          : 0
        const nextRunningUnits = typeof j.runningUnits === 'number' && Number.isFinite(j.runningUnits) && j.runningUnits > 0
          ? Math.floor(j.runningUnits)
          : 0
        setLiveRunningProjects((prev) => (prev === nextRunningProjects ? prev : nextRunningProjects))
        setLiveRunningUnits((prev) => (prev === nextRunningUnits ? prev : nextRunningUnits))
        setPendingApprovals((prev) => {
          if (prev.length === 0 && nextItems.length === 0) return prev
          if (prev.length !== nextItems.length) return nextItems
          for (let i = 0; i < nextItems.length; i += 1) {
            const a = prev[i]
            const b = nextItems[i]
            if (
              a.project !== b.project
              || a.threadId !== b.threadId
              || a.count !== b.count
              || a.earliestAt !== b.earliestAt
            ) return nextItems
          }
          return prev
        })
        const nextPendingTotal = nextItems.reduce((acc, it) => acc + it.count, 0)
        try {
          if (typeof window !== 'undefined' && typeof CustomEvent === 'function') {
            window.dispatchEvent(new CustomEvent('sw-workbench-live-status', {
              detail: {
                runningProjects: nextRunningProjects,
                runningUnits: nextRunningUnits,
                pendingApprovals: nextPendingTotal,
              },
            }))
          }
        } catch { /* 忽略非浏览器环境异常 */ }
      } catch { /* ignore */ }
    }
    void loadApprovals()
    const timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
      void loadApprovals()
    }, 2500)
    return () => {
      alive = false
      clearInterval(timer)
    }
  }, [props?.sessionId, approvalRefreshSeq])

  /** Prompt 253 + 全场景并排升级：顶层统一维护右贴边分栏宽度，同步驱动 .sw-root、首页、全站 Sheet 与 Portal 顶层弹层 */
  const imDockLayoutRef = useRef<ImDockLayoutState>({ active: false, width: 0 })
  const [projManagerReq, setProjManagerReq] = useState<EntryOpenManagerReq | null>(null)
  const [openXlsxReq, setOpenXlsxReq] = useState<{ dir: string; fileRel: string; title: string } | null>(null)
  const applyRootDockLayout = (next: ImDockLayoutState): void => {
    const side: ImDockSide = next.side === 'left' ? 'left' : 'right'
    const normalized: ImDockLayoutState = next.active && next.width > 0
      ? { active: true, width: Math.round(next.width), side }
      : { active: false, width: 0 }
    imDockLayoutRef.current = normalized
    syncDocumentImDock(normalized)
  }
  useEffect(() => () => {
    syncDocumentImDock({ active: false, width: 0 })
  }, [])
  const imOpenRef = useRef(imOpen)
  imOpenRef.current = imOpen
  const handleImBridge = (bridge: WorkImBridge | null): void => {
    setWorkIm(bridge)
    if (bridge != null && imOpenRef.current && imDockLayoutRef.current.active) {
      bridge.onDockLayoutChange(imDockLayoutRef.current)
    }
  }

  /** Prompt 202 / Prompt 245 / Prompt 253 / Prompt 514：统一处理「工作台助手」返回的 uiActions 一键跳转（含跨设备路径自适应解析） */
  const resolveUiActionProjDir = (action: ChatUiActionView): string | null => {
    const rawProj = (action.project ?? '').trim()
    const resolved = resolveLocalProjectDir(rawProj, {
      currentDir: dialogRef.current,
      isHome: dialogRef.current == null,
      projects: allProjects,
      hintName: action.name,
    })
    if (rawProj !== '' && resolved === '') {
      const label = (action.name ?? '').trim() || dialogName(rawProj) || rawProj
      toast(`当前设备未找到同步项目《${label}》，请先完成云同步`)
      return null
    }
    return resolved
  }

  const handleUiAction = (action: ChatUiActionView): void => {
    if (action.kind === 'open_xlsx') {
      const projDir = resolveUiActionProjDir(action)
      const fileRel = (action.fileRel ?? '').trim().replace(/\\/g, '/')
      if (projDir == null || projDir === '' || fileRel === '') return
      setHomeRefreshSeq((s) => s + 1)
      void syncDialogsToTabs()
      if (!sameProjDir(dialogRef.current, projDir)) {
        const matched = allProjects.find((p) => sameProjDir(p.dir, projDir))
        const projName = (action.name ?? '').trim() || matched?.name || dialogName(projDir)
        openFromEntry(projDir, projName)
      }
      const fileName = fileRel.split('/').pop() || fileRel
      setOpenXlsxReq({ dir: projDir, fileRel, title: fileName })
      return
    }
    if (action.kind === 'open_unit') {
      setProjManagerReq(null)
      setOpenXlsxReq(null)
      const projDir = resolveUiActionProjDir(action)
      const unitId = (action.unitId ?? '').trim()
      if (projDir == null || projDir === '') return
      setHomeRefreshSeq((s) => s + 1)
      void syncDialogsToTabs()
      const compareReq: VersionsInitialCompareReq | null = action.openDiff === true && unitId !== ''
        ? (() => {
          compareReqSeqRef.current += 1
          const fromVersion = typeof action.fromVersion === 'number' && Number.isInteger(action.fromVersion) && action.fromVersion >= 1
            ? action.fromVersion
            : undefined
          const toVersion = typeof action.toVersion === 'number' && Number.isInteger(action.toVersion) && action.toVersion >= 1
            ? action.toVersion
            : undefined
          const changedUnits = Array.isArray(action.changedUnits) && action.changedUnits.length > 0
            ? action.changedUnits
              .filter((u) => u != null && typeof u.unitId === 'string' && u.unitId.trim() !== '')
              .map((u) => ({
                unitId: u.unitId.trim(),
                ...(typeof u.fromVersion === 'number' && Number.isInteger(u.fromVersion) && u.fromVersion >= 1 ? { fromVersion: u.fromVersion } : {}),
                ...(typeof u.toVersion === 'number' && Number.isInteger(u.toVersion) && u.toVersion >= 1 ? { toVersion: u.toVersion } : {}),
              }))
            : undefined
          return {
            seq: compareReqSeqRef.current,
            nodeId: unitId,
            ...(fromVersion != null ? { fromVersion } : {}),
            ...(toVersion != null ? { toVersion } : {}),
            ...(changedUnits != null && changedUnits.length > 0 ? { changedUnits } : {}),
          }
        })()
        : null
      if (sameProjDir(dialogRef.current, projDir)) {
        activeWorkIm?.onRefreshState()
        if (compareReq != null) {
          activeWorkIm?.onOpenVersionsCompare(compareReq)
        } else if (unitId !== '') {
          activeWorkIm?.onFocusUnit(unitId, true)
        }
        return
      }
      const matched = allProjects.find((p) => sameProjDir(p.dir, projDir))
      const projName = (action.name ?? '').trim() || matched?.name || dialogName(projDir)
      if (compareReq != null) {
        openFromEntry(projDir, projName, { unitId, compareReq })
      } else {
        openFromEntry(projDir, projName, unitId !== '' ? { unitId } : undefined)
      }
      return
    }
    if (action.kind === 'open_project' || action.kind === 'open_deliverable' || action.kind === 'open_view') {
      setProjManagerReq(null)
      setOpenXlsxReq(null)
      const projDir = resolveUiActionProjDir(action)
      if (projDir == null || projDir === '') return
      setHomeRefreshSeq((s) => s + 1)
      void syncDialogsToTabs()
      const matched = allProjects.find((p) => sameProjDir(p.dir, projDir))
      const projName = (action.name ?? '').trim() || matched?.name || dialogName(projDir)
      if (action.kind === 'open_deliverable') {
        openFromEntry(projDir, projName, { deliverableId: action.deliverableId, view: 'deliverables' })
      } else if (action.kind === 'open_view') {
        openFromEntry(projDir, projName, { view: action.view })
      } else {
        openFromEntry(projDir, projName, { view: 'project' })
      }
      return
    }
    if (action.kind === 'open_manager') {
      setHomeRefreshSeq((s) => s + 1)
      notifyLibraryMutated()
      const nextReq: EntryOpenManagerReq = {
        seq: ++mgrReqSeqRef.current,
        manager: action.manager ?? 'scenarios',
        scenario: action.scenario,
        nodeKey: action.nodeKey,
        coverId: action.coverId,
      }
      if (dialogRef.current != null) {
        setProjManagerReq(nextReq)
      } else {
        setOpenManagerReq(nextReq)
      }
    }
  }

  /** 点页签：只换当前项目，保持当前展示顺序稳定不跳序 */
  const pickTab = (t: ProjTab): void => {
    if (t.dir === dialog) return
    writeCurrent(t.dir)
    setStartDeliverableId('')
    setStartUnitId('')
    setStartView('')
    setStartCompareReq(null)
    setOpenManagerReq(null)
    setProjManagerReq(null)
    setDialog(t.dir)
  }

  /** 关页签：记入本机隐藏列表并从页签条收起（不动项目数据）。关的是当前页签就落到右边/左边，都没有回首页。 */
  const closeTab = (dir: string): void => {
    setHiddenDirs((prev) => (prev.includes(dir) ? prev : [...prev, dir]))
    const idx = tabs.findIndex((t) => t.dir === dir)
    const next = tabs.filter((t) => t.dir !== dir)
    setTabs(next)
    if (dir !== dialog) return
    const fallback = next[idx] ?? next[idx - 1] ?? null
    if (fallback == null) {
      writeCurrent(null)
      setStartDeliverableId('')
      setStartUnitId('')
      setStartView('')
      setStartCompareReq(null)
      setOpenManagerReq(null)
      setProjManagerReq(null)
      setDialog(null)
      return
    }
    writeCurrent(fallback.dir)
    setStartDeliverableId('')
    setStartUnitId('')
    setStartView('')
    setStartCompareReq(null)
    setOpenManagerReq(null)
    setProjManagerReq(null)
    setDialog(fallback.dir)
  }

  /** 回入口屏：清掉当前对话（下次启动就落在入口屏）。页签保留，回来点一下就能进。 */
  const back = (): void => {
    writeCurrent(null)
    setStartDeliverableId('')
    setStartUnitId('')
    setStartView('')
    setStartCompareReq(null)
    setOpenManagerReq(null)
    setProjManagerReq(null)
    setDialog(null)
  }

  const toggleOnly = (): void => {
    const v = !onlyRunning
    setOnlyRunning(v)
    writeOnlyRunning(v)
  }

  const isMainWorkbench = props?.sessionId == null
  const activeWorkIm = dialog != null && workIm != null && workIm.dir === dialog ? workIm : null
  const pendingApprovalByDir = useMemo(() => {
    const m: Record<string, number> = {}
    if (pendingApprovals.length === 0) return m
    const knownDirs: string[] = []
    for (const p of allProjects) {
      if (p.dir !== '' && !knownDirs.includes(p.dir)) knownDirs.push(p.dir)
    }
    for (const t of tabs) {
      if (t.dir !== '' && !knownDirs.includes(t.dir)) knownDirs.push(t.dir)
    }
    for (const dir of knownDirs) {
      let cnt = 0
      for (const ap of pendingApprovals) {
        if (ap.project !== HOME_IM_SCOPE && sameProjDir(ap.project, dir)) cnt += ap.count
      }
      if (cnt > 0) m[dir] = cnt
    }
    for (const ap of pendingApprovals) {
      if (ap.project === HOME_IM_SCOPE || ap.project === '') continue
      if (!knownDirs.some((dir) => sameProjDir(dir, ap.project))) {
        m[ap.project] = (m[ap.project] ?? 0) + ap.count
      }
    }
    return m
  }, [allProjects, tabs, pendingApprovals])
  const totalPendingCount = pendingApprovals.reduce((acc, it) => acc + it.count, 0)
  const sumRunningProjects = Object.values(sum).filter((s) => s.running).length
  const sumRunningUnits = Object.values(sum).reduce(
    (acc, s) => acc + (typeof s.doing === 'number' && Number.isFinite(s.doing) && s.doing > 0 ? Math.floor(s.doing) : 0),
    0,
  )
  const effectiveRunningProjects = Math.max(
    liveRunningProjects,
    sumRunningProjects,
    (activeWorkIm?.runningCount ?? 0) > 0 ? 1 : 0,
  )
  const effectiveRunningUnits = Math.max(
    activeWorkIm?.runningCount ?? 0,
    liveRunningUnits,
    sumRunningUnits,
  )
  const globalRunningCount = Math.max(
    activeWorkIm?.runningCount ?? 0,
    liveRunningUnits,
    liveRunningProjects,
    sumRunningProjects,
  )
  useEffect(() => {
    if (!isMainWorkbench || typeof window === 'undefined' || typeof CustomEvent !== 'function') return
    try {
      window.dispatchEvent(new CustomEvent('sw-workbench-live-status', {
        detail: {
          runningProjects: effectiveRunningProjects,
          runningUnits: effectiveRunningUnits,
          pendingApprovals: totalPendingCount,
        },
      }))
    } catch { /* 忽略非浏览器环境异常 */ }
  }, [isMainWorkbench, effectiveRunningProjects, effectiveRunningUnits, totalPendingCount])
  const closeImModal = (): void => {
    applyRootDockLayout({ active: false, width: 0 })
    activeWorkIm?.onDockLayoutChange({ active: false, width: 0 })
    setImOpen(false)
  }
  useEffect(() => installMobileSwipeBackGesture(), [])
  useEffect(() => installMobileKeyboardGuard(), [])
  useEffect(() => installPillMarqueeGuard(), [])
  useMobileBackHandler(dialog != null && dialog !== '', back, '返回首页', MOBILE_BACK_PRIORITY.PAGE)
  useMobileBackHandler(isMainWorkbench && imOpen, closeImModal, '关闭助手', MOBILE_BACK_PRIORITY.MODAL)

  return h('div', {
    className: 'sw-root' + (themeMode === 'dark' ? ' sw-dark' : ''),
    'data-sw-theme': themeMode,
    ref: rootRef,
    'data-sw-palette': lightPalette,
  },
    h('div', { className: 'sw-rel' },
      dialog == null
        ? h(Entry, {
          onOpen: openFromEntry,
          toast,
          onDialogsLoaded: applySyncedDialogs,
          openManagerReq,
          onConsumeOpenManagerReq: (seq) => setOpenManagerReq((cur) => (cur != null && cur.seq === seq ? null : cur)),
          refreshSeq: homeRefreshSeq,
          liveSummaryByDir: sum,
          pendingApprovalByDir,
          themeMode,
          themePref,
          hostDark,
          onChangeThemePref,
        })
        : h('div', { className: 'sw-proj' },
          // key = 项目目录：切页签必须整块重挂，否则 Work 的 state 还是上一个项目的
          h(Work, {
            key: dialog, dir: dialog, name: dialogName(dialog), toast, onBack: back,
            startDeliverableId, startUnitId, startView, startCompareReq, startViewSeq, onOpenIm: openIm, onImBridge: handleImBridge,
            themeMode, themePref, hostDark, onChangeThemePref,
            // v0.24.3：页签条交给 Work 渲染在标题下方（不再压在标题上方）
            tabsbar: h(TabBar, {
              tabs,
              allProjects,
              hiddenDirs,
              active: dialog,
              sum,
              onlyRunning,
              onPick: pickTab,
              onOpenProject: (t: ProjTab) => open(t.dir, t.name),
              onClose: closeTab,
              onToggleOnly: toggleOnly,
              onReorderTabs: reorderTabs,
              pendingApprovalByDir,
              onOpenApproval: (dir: string) => {
                const hit = pendingApprovals.find((ap) => ap.project !== HOME_IM_SCOPE && sameProjDir(ap.project, dir))
                const proj = allProjects.find((p) => sameProjDir(p.dir, dir))
                if (proj != null) open(proj.dir, proj.name)
                openIm(hit?.threadId ?? '')
              },
            }),
          }),
          projManagerReq != null
            ? h(GlobalManagerOverlayHost, {
              req: projManagerReq,
              projectDir: dialog,
              toast,
              onClose: () => setProjManagerReq(null),
              onMutated: () => {
                activeWorkIm?.onRefreshState()
                notifyLibraryMutated()
              },
            })
            : null,
        ),
      isMainWorkbench
        ? h(ImFloatingBall, {
          anomalyCount: activeWorkIm?.anomalyCount ?? 0,
          runningCount: globalRunningCount,
          runningProjectCount: effectiveRunningProjects,
          pendingApprovalCount: totalPendingCount,
          pendingApprovalThreads: pendingApprovals.length,
          hidden: imOpen,
          voiceRecording: voiceCtrl.recording,
          onVoicePressStart: voiceCtrl.startVoicePress,
          onVoiceSlideCancelChange: voiceCtrl.setSlideCancel,
          onVoicePressEnd: voiceCtrl.endVoicePress,
          onClick: () => {
            const earliest = pendingApprovals[0]
            if (earliest != null) {
              if (earliest.project === HOME_IM_SCOPE) {
                if (dialog != null) {
                  writeCurrent('')
                  setOpenManagerReq(null)
                  setProjManagerReq(null)
                  setDialog(null)
                }
                openIm(earliest.threadId)
                return
              }
              const proj = allProjects.find((p) => sameProjDir(p.dir, earliest.project))
              open(proj?.dir ?? earliest.project, proj?.name || dialogName(earliest.project))
              openIm(earliest.threadId)
              return
            }
            if ((activeWorkIm?.anomalyCount ?? 0) > 0 && (activeWorkIm?.firstAnomalyUnitId ?? '') !== '') {
              openIm('unit:' + activeWorkIm!.firstAnomalyUnitId!)
              return
            }
            openIm('')
          },
        })
        : null,
      isMainWorkbench && imOpen
        ? h(ImCenterModal, {
          dir: dialog ?? HOME_IM_SCOPE,
          isHome: dialog == null,
          projectName: dialog != null ? (allProjects.find((p) => p.dir === dialog)?.name || dialogName(dialog)) : undefined,
          nodes: activeWorkIm?.nodes ?? [],
          selectedUnitId: activeWorkIm?.selectedUnitId ?? '',
          initialThreadId: imThreadId,
          openSeq: imOpenSeq,
          initialDraftReq: imDraftReq,
          toast,
          onClose: () => {
            applyRootDockLayout({ active: false, width: 0 })
            activeWorkIm?.onDockLayoutChange({ active: false, width: 0 })
            setImOpen(false)
          },
          onDockLayoutChange: (next) => {
            applyRootDockLayout(next)
            activeWorkIm?.onDockLayoutChange(next)
          },
          onFocusUnit: (uid: string, keepOpen?: boolean) => {
            setProjManagerReq(null)
            setOpenXlsxReq(null)
            if (keepOpen !== true) {
              applyRootDockLayout({ active: false, width: 0 })
              activeWorkIm?.onDockLayoutChange({ active: false, width: 0 })
              setImOpen(false)
            }
            activeWorkIm?.onFocusUnit(uid, keepOpen)
          },
          onRunUnit: (uid: string) => activeWorkIm?.onRunUnit(uid),
          onRerunUnit: (uid: string) => activeWorkIm?.onRerunUnit(uid),
          onRefreshState: () => {
            activeWorkIm?.onRefreshState()
            setHomeRefreshSeq((s) => s + 1)
            setApprovalRefreshSeq((s) => s + 1)
            notifyLibraryMutated()
          },
          onApprovalChange: () => {
            setApprovalRefreshSeq((s) => s + 1)
          },
          onUiAction: handleUiAction,
          onHomeRefresh: () => {
            setHomeRefreshSeq((s) => s + 1)
            void syncDialogsToTabs()
            notifyLibraryMutated()
          },
          projects: allProjects,
          onSwitchScope: (nextDir: string, nextName?: string) => {
            setImThreadId('')
            if (nextDir === HOME_IM_SCOPE) {
              if (dialog != null) {
                writeCurrent('')
                setOpenManagerReq(null)
                setProjManagerReq(null)
                setDialog(null)
              }
              return
            }
            const meta = allProjects.find((item) => item.dir === nextDir)
            open(nextDir, nextName || meta?.name || dialogName(nextDir))
          },
        })
        : null,
      isMainWorkbench
        ? h(VoiceMemoOverlay, {
          ctrl: voiceCtrl,
          toast,
          onViewMemo: (memoId: string) => {
            if (dialog != null) {
              back()
              setTimeout(() => requestFocusMemo(memoId), 90)
            } else {
              requestFocusMemo(memoId)
            }
          },
          onSendToAssistant: (text: string) => {
            const clean = text.trim()
            if (clean !== '') {
              setImDraftReq((prev) => ({ seq: (prev?.seq ?? 0) + 1, text: clean }))
            }
            openIm('')
          },
        })
        : null,
      openXlsxReq != null
        ? h(XlsxEditorModal, {
          dir: openXlsxReq.dir,
          fileRel: openXlsxReq.fileRel,
          outputRel: openXlsxReq.fileRel,
          title: openXlsxReq.title,
          toast,
          onSaved: () => {
            activeWorkIm?.onRefreshState()
          },
          onClose: () => setOpenXlsxReq(null),
        })
        : null,
      toastMsg === '' ? null : h('div', { className: 'sw-toast' }, toastMsg),
    ),
  )
}

/* ---------------- 注册 ---------------- */
/** F-25：CSS 改为 apply() 单例注入 <style>，避免每个 Dock 实例/重渲染重复解析大段样式 */
const STYLE_ID = 'dsh-plugin-solution-css'
function ensureStyleInjected(): () => void {
  if (typeof document === 'undefined' || document.head == null) return () => {}
  let el = document.getElementById(STYLE_ID) as HTMLStyleElement | null
  if (el == null) {
    el = document.createElement('style')
    el.id = STYLE_ID
    document.head.appendChild(el)
  }
  el.setAttribute('data-rev', UI_REV)
  if (el.textContent !== CSS) {
    el.textContent = CSS
    clearLayoutMeasureCaches()
  }
  return () => {
    try {
      const cur = document.getElementById(STYLE_ID)
      if (cur != null && cur.getAttribute('data-rev') === UI_REV) cur.remove()
    } catch { /* 卸载幂等 */ }
  }
}


export function apply(ctx: SlotsCtx): void {
  // 主列面板（Redirect）要拿到 ctx 才能开右侧 dock；ctx 不能在组件 props 里传，挂到 window 上。
  ;(window as unknown as { __swCtx?: SlotsCtx }).__swCtx = ctx

  // F-25：单例注入样式表（随插件卸载清理）
  ctx.effect(() => ensureStyleInjected(), NS + ':css')

  // 软依赖：拿不到 uiWorkspace 也不影响插件加载，只是少了"打开会话 / 选目录"能力
  try {
    ;(ctx as unknown as { inject?: (names: string[], cb: (s: unknown) => unknown) => void }).inject?.(['uiWorkspace'], (s) => {
      const svc = (s as {
        uiWorkspace?: {
          openSession?: (t: unknown) => void
          pickDirectory?: () => Promise<string | null>
          listDirectory?: (p: string, signal?: unknown) => Promise<{ entries?: Array<Record<string, unknown>>; path?: string; parent?: string }>
          createDirectory?: (p: string, name: string) => Promise<string>
        }
      }).uiWorkspace
      // SessionTarget = SessionId | SubagentAddress：直接传 id 字符串，不要包对象
      openSessionApi = svc?.openSession != null ? (id: string) => { svc.openSession?.(id as never) } : null
      return () => { openSessionApi = null }
    })
  } catch { /* 旧 version 无 inject 时忽略 */ }

  // DSH 0.4.0-rc.2：软注入宿主 `ctx.theme` 服务并订阅 `theme/change`，精准同步亮/暗色外观（旧宿主静默退回 DOM 探测）
  try {
    const syncHostScheme = (scheme: SwThemeMode | null): void => {
      const g = globalThis as { __swHostThemeScheme?: SwThemeMode | null }
      if (g.__swHostThemeScheme === scheme) return
      g.__swHostThemeScheme = scheme
      try {
        if (typeof window !== 'undefined' && typeof CustomEvent === 'function') {
          window.dispatchEvent(new CustomEvent('sw-host-theme-sync', { detail: scheme }))
        }
      } catch { /* 忽略非浏览器环境异常 */ }
    }
    ;(ctx as unknown as {
      inject?: (names: string[], cb: (s: unknown) => unknown) => void
    }).inject?.(['theme'], (tSub) => {
      const sub = tSub as {
        theme?: {
          getTheme?: () => { active?: { colorScheme?: unknown } }
          snapshot?: () => { active?: { colorScheme?: unknown } }
        }
        on?: (event: string, listener: (snap: { active?: { colorScheme?: unknown } }) => void) => (() => void) | void
      }
      const applySnap = (snap: { active?: { colorScheme?: unknown } } | null | undefined): void => {
        const cs = snap?.active?.colorScheme
        if (cs === 'dark' || cs === 'light') {
          syncHostScheme(cs)
        }
      }
      try {
        applySnap(sub.theme?.getTheme?.() ?? sub.theme?.snapshot?.())
      } catch { /* 静默降级 */ }
      let offChange: (() => void) | void
      try {
        offChange = sub.on?.('theme/change', (snap) => { applySnap(snap) })
      } catch { /* 静默降级 */ }
      return () => {
        if (typeof offChange === 'function') {
          try { offChange() } catch { /* 卸载幂等 */ }
        }
        syncHostScheme(null)
      }
    })
  } catch { /* 旧版本无 theme 服务或无 inject 时忽略 */ }

  // 侧栏入口不再改宿主样式：shell 的 panellist 行自己负责高度、对齐、选中与图钉。
  // （旧实现注入过一条 :has(...) 覆盖把整行变成大按钮，是本次错位的根因，已删除。）

  // 右侧栏 tab 类型（DSH 0.4.0-rc.2：开启 keepMounted 保活状态并贡献右侧引导页卡片）
  ctx.effect(() => {
    if (ctx.sidebarRightTabs == null) return
    const off = ctx.sidebarRightTabs.register({
      id: TAB_ID,
      kind: TAB_KIND,
      keepMounted: true,
      title: () => '方案工作台',
      guide: [{
        id: 'solution-workbench',
        order: 20,
        title: () => '方案工作台',
        description: () => '在当前会话右侧并排查看项目进度、章节成稿与一键合稿',
        icon: IconSolution,
      }],
    })
    return () => { try { off() } catch { /* 幂等 */ } }
  }, NS + ':tab')

  ctx.effect(() => {
    // 右侧 dock 内容（会话级 slot：上下文带 sessionId，P2 用来记"对话背景"的来源会话）
    ctx.slots.inject('sidebar.right.pane.tab', () =>
      ctx.slots.register({ name: 'sidebar.right.pane.tab', key: TAB_ID }, (p: { sessionId?: string }) =>
        h(Boundary, null, h(Dock, { sessionId: p?.sessionId }))),
    )
    // 侧栏入口
    ctx.slots.inject('sidebar.panellist', () =>
      ctx.slots.register({ name: 'sidebar.panellist', id: PANEL_ID, order: -10, label: () => '方案工作台' }, IconSolution),
    )
    // DSH 0.4.0-rc.2：侧栏展开态尾部实时状态计数（运行中节点 / 待审批）
    ctx.slots.inject('sidebar.panellist.trailing', () =>
      ctx.slots.register({ name: 'sidebar.panellist.trailing', id: PANEL_ID }, SidebarPanelTrailingBadge),
    )
    // 主列：项目台（无会话也能用；定项目、看汇总、预览可视化）
    ctx.slots.inject('main', () =>
      ctx.slots.register({ name: 'main', key: PANEL_ID }, () => h(Boundary, null, h(Dock))),
    )
    // 会话头入口：有会话时点它 → 右侧并排（右侧栏是 session 级，只能在这里开）
    ctx.slots.inject('conversation.session.header.utilities', () =>
      ctx.slots.register({ name: 'conversation.session.header.utilities', id: NS + ':entry', order: -0.5 }, () => h(HeaderButton)),
    )
  }, NS + ':ui')
}

function SidebarPanelTrailingBadge(props: { wide?: boolean; active?: boolean }): unknown {
  type LiveSnap = { runningProjects: number; runningUnits: number; pendingApprovals: number }
  const readInitial = (): LiveSnap => {
    const raw = (globalThis as { __swLiveStatus?: Partial<LiveSnap> }).__swLiveStatus
    return {
      runningProjects: typeof raw?.runningProjects === 'number' && raw.runningProjects > 0 ? Math.floor(raw.runningProjects) : 0,
      runningUnits: typeof raw?.runningUnits === 'number' && raw.runningUnits > 0 ? Math.floor(raw.runningUnits) : 0,
      pendingApprovals: typeof raw?.pendingApprovals === 'number' && raw.pendingApprovals > 0 ? Math.floor(raw.pendingApprovals) : 0,
    }
  }
  const [live, setLive] = useState<LiveSnap>(readInitial)
  useEffect(() => {
    const onStatus = (ev: Event): void => {
      const d = (ev as CustomEvent<Partial<LiveSnap> | null> | null)?.detail
      if (d == null || typeof d !== 'object') return
      setLive({
        runningProjects: typeof d.runningProjects === 'number' && d.runningProjects > 0 ? Math.floor(d.runningProjects) : 0,
        runningUnits: typeof d.runningUnits === 'number' && d.runningUnits > 0 ? Math.floor(d.runningUnits) : 0,
        pendingApprovals: typeof d.pendingApprovals === 'number' && d.pendingApprovals > 0 ? Math.floor(d.pendingApprovals) : 0,
      })
    }
    if (typeof window === 'undefined') return
    window.addEventListener('sw-workbench-live-status', onStatus)
    window.addEventListener('sw-workbench-live-sync', onStatus)
    return () => {
      window.removeEventListener('sw-workbench-live-status', onStatus)
      window.removeEventListener('sw-workbench-live-sync', onStatus)
    }
  }, [])
  if (props?.wide !== true) return null
  const hasApproval = live.pendingApprovals > 0
  const runCount = Math.max(live.runningUnits, live.runningProjects)
  if (!hasApproval && runCount === 0) return null
  const count = hasApproval ? live.pendingApprovals : runCount
  return h('span', {
    className: 'sw-nav-trail ' + (hasApproval ? 'is-approval' : 'is-run'),
    'aria-hidden': 'true',
  }, count > 99 ? '99+' : String(count))
}

/** 会话头入口：会话存在时它才挂载。
 *  · v0.34.6：**不再自动打开右侧工作台**（老板：新增对话不要默认打开方案工作台）——
 *    只在用户点这个图标时才停靠；新会话保持普通聊天视图。
 *  · 想用工作台：点图标，或从侧栏「方案工作台」进入。 */
function HeaderButton(): unknown {
  return h('button', {
    className: 'sw-hbtn',
    title: '方案工作台 · 在右侧打开',
    'aria-label': '方案工作台',
    onClick: () => {
      const c = (window as unknown as { __swCtx?: SlotsCtx }).__swCtx
      try { c?.layout?.openRightbar?.(true, false) } catch { /* 老版本无此方法 */ }
      setTimeout(() => { try { c?.sidebarRight?.openTab?.(TAB_KIND) } catch { /* 无会话时静默 */ } }, 60)
    },
  }, h(IconSolution, { size: 16 }))
}
