/**
 * 统一预设模板文档工作台（`TemplateDocWorkbench`）：
 * 供「封面管理（CoverLibraryModal）」与「配套材料管理（DeliverableModal）」共用。
 *
 * 统一规范：
 *  1. 左侧模板列表：顶部通栏主按钮（新建/导入 Word），列表项行内直接「改名」「删除」（二次确认）；
 *     彻底消除主编辑区上方浪费整行的「名称」输入条与顶栏孤立「删除」按钮；
 *  2. 彻底移除多余的「实值态 / 占位态」「显示：实值 / 配置」全局开关，全程所见即所得
 *     （非编辑态渲染实值 / 〔未填：xxx〕，点击激活块自然编辑 {{变量}} 与 AI 块提示词）；
 *  3. 统一顶栏：视图切换（可视化编辑 | 分栏源码 | 仅源码）、缩放（适合单页 | 适合宽度）、
 *     状态徽章（已保存 / 有未保存修改）、保存 (Ctrl+S) 与未保存切换/关闭守卫；
 *  4. 内嵌统一的 CoverInteractivePreview + MdTableModal，业务差异仅通过扩展插槽挂载。
 */
import { createElement as h, useEffect, useRef, useState } from 'react'
import type { DocFormatRecord } from '../formatlib.js'
import { CoverPreview, type CoverPreviewLine } from './cover-render.js'
import {
  CoverInteractivePreview,
  coverMdToPreviewLines,
  replaceCoverBlockSlice,
  serializeCoverBlock,
  type CoverEditorCommandHandle,
  type CoverTableBlock,
  type CoverTableStyle,
  type CoverChapterOptionLite,
  type ProjectFormCatalogLite,
} from './coverblock.js'
import {
  hasLiveCoverValues,
  insertCoverBlockAfter,
  parseCoverBlocks,
  serializeAiSlotToken,
} from './coverparse.js'
import { DocInsertToolbar } from './unified-toolbar.js'
import { isModKey, shortcutKeyOf } from './editor-shortcuts.js'
import {
  UnifiedDocRibbon,
  UnifiedPaperZoomBar,
  clampPaperZoom,
  usePaperWheelZoom,
} from './unified-doc-shell.js'
import { MdTableModal } from './md-table-modal.js'
import {
  FloatingHoverPill,
  SplitAddMenuButton,
  SplitModalAzRail,
  SplitModalFrame,
  SplitModalSearchInput,
  SplitModalWinControls,
  SplitRowMoreMenu,
  groupItemsByInitial,
  type SplitAddMenuItem,
} from './split-modal-shell.js'
import { UiBadge, UiButton, UiEmptyState, UiSegmented } from './ui-primitives.js'
import { MOBILE_BACK_PRIORITY, useMobileBackHandler } from './mobile-back-nav.js'
import { HScrollBar, InfoHelpButton, Sheet, SideDrawer, UiIcon, useCompactMobile, useMobileNarrow, type InfoHelpItem } from './ui-shared-base.js'
import {
  createTemplateHistory,
  pushTemplateHistory,
  redoTemplateHistory,
  undoTemplateHistory,
  type TemplateUndoHistory,
} from './workbench-history.js'
export {
  TEMPLATE_UNDO_LIMIT,
  createTemplateHistory,
  pushTemplateHistory,
  redoTemplateHistory,
  undoTemplateHistory,
  type TemplateUndoHistory,
} from './workbench-history.js'

export interface TemplateDocItem {
  id: string
  name: string
  sub?: string
  badge?: string
  badgeTone?: 'default' | 'ok' | 'warn'
}

export type TemplateViewMode = 'view' | 'edit'
export type TemplateFitMode = 'page' | 'width'

/** 计算模板工作台画布容器类名，精准区分文档纸桌舞台、覆盖表单/嵌入工作台（is-overlay）与空态（is-empty） */
export function templateCanvasClassName(opts: {
  replaceCanvasWithOverlay?: boolean
  selectedId: string
}): string {
  if (opts.replaceCanvasWithOverlay === true) return 'sw-covlib-canvas is-overlay'
  if (opts.selectedId === '') return 'sw-covlib-canvas is-empty'
  return 'sw-covlib-canvas'
}

export interface TemplateDocWorkbenchProps {
  title: string
  entityLabel: string
  onClose: () => void

  /* ---- 左侧列表 ---- */
  items: TemplateDocItem[]
  selectedId: string
  listLoading?: boolean
  listError?: string
  onRetryList?: () => void
  onSelect: (id: string) => void
  primaryActionLabel: string
  primaryActionTitle?: string
  primaryActionDisabled?: boolean
  onPrimaryAction: () => void
  /** 可选：将多个创建/导入来源合并为单一蓝底 `SplitAddMenuButton` 下拉菜单 */
  primaryActionItems?: ReadonlyArray<SplitAddMenuItem>
  /** 行内改名提交（可选：不传时隐藏「改名」操作与双击改名） */
  onRename?: (id: string, nextName: string) => void
  /** 当前选中项的实时展示名（未保存改名时优先展示） */
  activeDisplayName?: string
  /** 可选：删除回调（不传时隐藏「删除」操作） */
  onDelete?: (item: TemplateDocItem) => Promise<void> | void
  deleteConfirmDesc?: (item: TemplateDocItem) => string
  deleting?: boolean
  deleteError?: string
  /** 可选：列表项低频「存入模板库」回调（配套材料 / 项目封面传入，收纳至行尾 `SplitRowMoreMenu`） */
  onSaveToLibrary?: (item: TemplateDocItem) => void
  saveToLibraryBusy?: boolean
  saveToLibraryTitle?: string
  /** 可选：左侧卡片行尾 `SplitRowMoreMenu` 扩展菜单项（如项目封面的「拉取最新模板」） */
  renderItemMenuItems?: (item: TemplateDocItem, close: () => void) => unknown
  /** 兼容保留：旧版卡片操作区扩展按钮（优先使用 `renderItemMenuItems`） */
  renderItemExtraActions?: (item: TemplateDocItem) => unknown
  emptyListText?: string
  emptyCanvasText?: string

  /* ---- 当前编辑态 ---- */
  md: string
  onMdChange: (nextMd: string) => void
  dirty: boolean
  saving: boolean
  saveDisabled?: boolean
  /** 顶栏主保存按钮文案（默认「保存」，如项目封面可传「保存到本项目」） */
  saveLabel?: string
  /** 顶栏标题旁位于保存状态胶囊之前的前置状态胶囊（如「项目副本」「来自封面管理」） */
  subMetaPrefix?: unknown
  onSave: () => Promise<boolean>
  onDiscard?: () => void
  saveError?: string
  detailLoading?: boolean
  detailError?: string
  onRetryDetail?: () => void
  warnings?: string[]
  rawPlaceholder?: string
  defaultFitMode?: TemplateFitMode

  /* ---- 预览与可视化直编 ---- */
  previewLines: CoverPreviewLine[]
  previewBusy?: boolean
  onRequestPreview?: (md: string) => void
  format?: DocFormatRecord | null
  formCatalog?: ProjectFormCatalogLite | null
  /** 可选：实值态 | 占位态 变量渲染模式（传入 onRenderModeChange 时在画布副栏显示切换控件） */
  renderMode?: 'values' | 'placeholder'
  onRenderModeChange?: (mode: 'values' | 'placeholder') => void
  chapters?: CoverChapterOptionLite[]
  /** 是否在顶部插入菜单中启用「✨ AI 生成块」（配套材料传 true，封面管理默认 false） */
  enableAiBlock?: boolean
  aiSlotValues?: Record<string, string>
  aiGeneratingKeys?: string[]
  onRegenerateAiSlot?: (slot: { key: string; prompt: string; deps: string[] }) => void
  onUpdateAiSlotValue?: (key: string, value: string) => void
  onToast?: (msg: string) => void
  /** 可选：项目目录（传入后图片工具栏支持「替换图」直传项目媒体目录） */
  projectDir?: string
  /** 可选：上传图片命名分组前缀（默认 'cover'） */
  uploadId?: string
  /** 可选：用于隔离不同模板/版本画布实例的额外 key（切换模板时强制重置内部预览与直编状态） */
  canvasKey?: string
  /** 可选：自定义图片上传回调 */
  onUploadImage?: (file: File) => Promise<string | null>

  /* ---- 业务差异扩展插槽 ---- */
  /** 最顶栏右上角主蓝「保存」按钮紧左侧插槽（如「✨ AI 一键生成 (N)」，与「保存」等高 32px，间距 6px） */
  headerBeforeSaveSlot?: unknown
  toolbarPrefixSlot?: unknown
  /** 画布二级工具栏右侧高频操作插槽（如「历史成稿」「导出」） */
  subbarSuffixSlot?: unknown
  /** 兼容别名：同样挂载在画布二级工具栏右侧 */
  toolbarSuffixSlot?: unknown
  /** 顶栏右上角 `?` 信息帮助气泡内容（紧贴 `×` 左侧） */
  helpItems?: ReadonlyArray<InfoHelpItem>
  helpTitle?: string
  emptyHeaderSlot?: unknown
  overlayPanel?: unknown
  replaceCanvasWithOverlay?: boolean
  /** 搭配 overlayPanel / replaceCanvasWithOverlay 使用：移动端返回手势与 Esc 优先关闭该内联覆层 */
  onCloseOverlay?: () => void
  /** 搭配 replaceCanvasWithOverlay 使用：去除画布内边距与外层滚动，供嵌入子工作台（如 PptEditor）铺满右侧 */
  overlayFlush?: boolean
  /** 搭配 overlayFlush 使用：嵌入子工作台仍复用最顶栏的「已保存/未保存」状态胶囊与主蓝「保存」按钮（支持 Ctrl+S） */
  keepHeaderSaveInOverlay?: boolean
  rightDrawerSlot?: unknown

  /* ---- 窗口全屏展开与左侧抽屉化 ---- */
  /** 是否在右上角显示「全屏展开 / 退出全屏」按钮（默认开启；偏好持久化至 localStorage 'sw-twb-maximized'） */
  allowMaximize?: boolean
  /** 首次未存偏好时是否默认全屏展开 */
  defaultMaximized?: boolean
  /** 桌面端也允许左侧列表收起为按需滑出抽屉（释放 272px 给主编辑区/PPT 画布） */
  collapsibleSidebar?: boolean
  /** 点选左侧任意项或初次已有选中项时自动收起左侧列表；列表为空时自动保持展开 */
  autoCollapseSidebarOnSelect?: boolean
}

const TWB_MAXIMIZED_STORAGE_KEY = 'sw-twb-maximized'

function readTwbMaximizedPref(fallback: boolean): boolean {
  try {
    if (typeof window === 'undefined' || window.localStorage == null) return fallback
    const raw = window.localStorage.getItem(TWB_MAXIMIZED_STORAGE_KEY)
    if (raw === '1' || raw === 'true') return true
    if (raw === '0' || raw === 'false') return false
  } catch { /* ignore */ }
  return fallback
}

export function TemplateDocWorkbench(props: TemplateDocWorkbenchProps): unknown {
  const isMobile = useCompactMobile(768)
  const isCompact = useMobileNarrow(1199)
  const hasCloseableOverlay = (props.replaceCanvasWithOverlay === true || props.overlayPanel != null) && props.onCloseOverlay != null
  useMobileBackHandler(hasCloseableOverlay, () => props.onCloseOverlay?.(), '关闭弹层', MOBILE_BACK_PRIORITY.SUBMODAL)
  const isTablet = !isMobile && isCompact
  const desktopCollapseSide = !isMobile && props.collapsibleSidebar === true && props.overlayFlush === true
  const useDrawerSidebar = isMobile || desktopCollapseSide
  const canFullscreen = props.allowMaximize !== false
  const [fullscreen, setFullscreen] = useState<boolean>(() => (
    canFullscreen ? readTwbMaximizedPref(props.defaultMaximized === true) : false
  ))
  useEffect(() => {
    if (!canFullscreen) return
    try {
      if (typeof window !== 'undefined' && window.localStorage != null) {
        window.localStorage.setItem(TWB_MAXIMIZED_STORAGE_KEY, fullscreen ? '1' : '0')
      }
    } catch { /* ignore */ }
  }, [canFullscreen, fullscreen])
  const isFullscreen = !isMobile && canFullscreen && fullscreen
  const toggleFullscreen = (): void => {
    setFullscreen((prev) => !prev)
  }
  const [leftDrawerOpen, setLeftDrawerOpen] = useState(false)
  const [listSearch, setListSearch] = useState('')
  const [rowMenuId, setRowMenuId] = useState('')
  const [rowDelConfirmId, setRowDelConfirmId] = useState('')
  const [headRenaming, setHeadRenaming] = useState(false)
  const [headRenameDraft, setHeadRenameDraft] = useState('')
  const [activeAzLetter, setActiveAzLetter] = useState('')
  const [azHudLetter, setAzHudLetter] = useState('')
  const listScrollRef = useRef<HTMLDivElement | null>(null)
  const azHudTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => () => {
    if (azHudTimerRef.current != null) clearTimeout(azHudTimerRef.current)
  }, [])
  const [mode, setMode] = useState<TemplateViewMode>('edit')
  const [fitMode, setFitMode] = useState<TemplateFitMode>(() => (isMobile ? 'width' : (props.defaultFitMode ?? 'page')))
  const [paperZoom, setPaperZoom] = useState<number>(1)
  const [zoomFitActive, setZoomFitActive] = useState<boolean>(true)
  const canvasRef = useRef<HTMLDivElement | null>(null)
  const canShowEditRibbon = mode === 'edit'
    && props.replaceCanvasWithOverlay !== true
    && props.selectedId !== ''
    && props.detailLoading !== true
    && (props.detailError == null || props.detailError === '')

  usePaperWheelZoom(canvasRef, {
    enabled: !isMobile && props.replaceCanvasWithOverlay !== true,
    onZoomDelta: (delta) => {
      setZoomFitActive(false)
      setPaperZoom((z) => clampPaperZoom(z + delta))
    },
    deps: [props.selectedId, mode],
  })

  // 手机竖屏默认走适宽避免 A4 缩成邮票
  useEffect(() => {
    if (isMobile) setFitMode('width')
  }, [isMobile])
  const [renamingId, setRenamingId] = useState('')
  const [renameDraft, setRenameDraft] = useState('')
  const [delTarget, setDelTarget] = useState<TemplateDocItem | null>(null)
  const [pendingNav, setPendingNav] = useState<{ kind: 'select'; id: string } | { kind: 'close' } | null>(null)
  const [warnOpen, setWarnOpen] = useState(false)
  const [activeBlockId, setActiveBlockId] = useState<string | null>(null)
  const [localRenderMode, setLocalRenderMode] = useState<'values' | 'placeholder'>('values')
  const editorCmdRef = useRef<CoverEditorCommandHandle | null>(null)
  const [tblEdit, setTblEdit] = useState<{
    block: CoverTableBlock
    borderless: boolean
    tableStyle?: CoverTableStyle
  } | null>(null)

  const insertCoverSnippet = (snippet: string): void => {
    const blocks = parseCoverBlocks(props.md)
    const target = activeBlockId != null ? (blocks.find((b) => b.id === activeBlockId) ?? null) : null
    commitMdChange(insertCoverBlockAfter(props.md, target, snippet))
  }

  const nextAiBlockKey = (): string => {
    const blocks = parseCoverBlocks(props.md)
    const used = new Set(blocks.filter((b) => b.kind === 'ai').map((b) => b.aiKey))
    let idx = used.size + 1
    while (used.has('AI段落' + String(idx))) idx += 1
    return 'AI段落' + String(idx)
  }
  const [undoHist, setUndoHist] = useState<TemplateUndoHistory>(() => createTemplateHistory(props.md))

  const saveRef = useRef<() => Promise<boolean>>(props.onSave)
  saveRef.current = props.onSave
  const mdChangeRef = useRef<(nextMd: string) => void>(props.onMdChange)
  mdChangeRef.current = props.onMdChange
  const histRef = useRef<TemplateUndoHistory>(undoHist)
  histRef.current = undoHist
  const prevSelectedIdRef = useRef(props.selectedId)
  const prevDetailLoadingRef = useRef(props.detailLoading === true)

  // 切换模板或重载完成时重置撤销/重做历史栈；外部变更（如 AI 生成回填）入栈同步
  useEffect(() => {
    const selChanged = prevSelectedIdRef.current !== props.selectedId
    const finishedLoad = prevDetailLoadingRef.current && props.detailLoading !== true
    prevSelectedIdRef.current = props.selectedId
    prevDetailLoadingRef.current = props.detailLoading === true
    if (selChanged || finishedLoad) {
      const reset = createTemplateHistory(props.md)
      histRef.current = reset
      setUndoHist(reset)
      return
    }
    if (props.md !== histRef.current.present) {
      // 若尚未有任何历史且原 present 为空（首次异步载入），直接作为基线，不污染撤销栈
      const nextHist = histRef.current.past.length === 0 && histRef.current.present === ''
        ? createTemplateHistory(props.md)
        : pushTemplateHistory(histRef.current, props.md)
      histRef.current = nextHist
      setUndoHist(nextHist)
    }
  }, [props.selectedId, props.detailLoading, props.md])

  const commitMdChange = (nextMd: string): void => {
    if (nextMd === histRef.current.present) return
    const nextHist = pushTemplateHistory(histRef.current, nextMd)
    histRef.current = nextHist
    setUndoHist(nextHist)
    mdChangeRef.current(nextMd)
  }

  const doUndo = (): void => {
    const cur = histRef.current
    if (cur.past.length === 0) return
    const next = undoTemplateHistory(cur)
    histRef.current = next
    setUndoHist(next)
    mdChangeRef.current(next.present)
  }

  const doRedo = (): void => {
    const cur = histRef.current
    if (cur.future.length === 0) return
    const next = redoTemplateHistory(cur)
    histRef.current = next
    setUndoHist(next)
    mdChangeRef.current(next.present)
  }

  // Ctrl+S 保存 + Ctrl+Z / Ctrl+Y / Ctrl+Shift+Z 撤销重做（捕获阶段防 CoverLiveEditable 原生撤销打架或外层截胡）
  useEffect(() => {
    if (typeof document === 'undefined') return
    const onKey = (e: KeyboardEvent): void => {
      const targetEl = e.target as HTMLElement | null
      const inImPortal = targetEl != null && typeof targetEl.closest === 'function' && targetEl.closest('.sw-im-modal, .sw-im-portal, .sw-im-libpop, .sw-im-imgbox') != null
      if (inImPortal) return
      if (!isModKey(e)) return
      const key = shortcutKeyOf(e)
      if (key === 's' && !e.shiftKey) {
        if (tblEdit != null || (props.overlayFlush === true && props.keepHeaderSaveInOverlay !== true)) return
        e.preventDefault()
        e.stopPropagation()
        if (!props.saving && props.selectedId !== '' && (props.replaceCanvasWithOverlay !== true || props.keepHeaderSaveInOverlay === true) && props.saveDisabled !== true) {
          void saveRef.current()
        }
        return
      }
      if (props.selectedId === '' || props.replaceCanvasWithOverlay === true || tblEdit != null || renamingId !== '') return
      // 若焦点在独立原生 <input> / <select> 或非画布 CoverAutoTextarea（.sw-cov-edarea）的外部 <textarea> 内，让浏览器原生撤销生效
      const tag = targetEl?.tagName?.toLowerCase() ?? ''
      const isCoverCanvasTa = tag === 'textarea' && targetEl != null && (
        targetEl.classList?.contains('sw-cov-edarea')
        || targetEl.classList?.contains('sw-cov-ta')
      )
      if (tag === 'input' || tag === 'select' || (tag === 'textarea' && !isCoverCanvasTa)) return
      if (key === 'z' && !e.shiftKey) {
        e.preventDefault()
        e.stopPropagation()
        if (histRef.current.past.length > 0) doUndo()
        return
      }
      if ((key === 'y' && !e.shiftKey) || (key === 'z' && e.shiftKey)) {
        e.preventDefault()
        e.stopPropagation()
        if (histRef.current.future.length > 0) doRedo()
        return
      }
    }
    document.addEventListener('keydown', onKey, true)
    return () => { document.removeEventListener('keydown', onKey, true) }
  }, [props.saving, props.selectedId, props.replaceCanvasWithOverlay, props.overlayFlush, props.keepHeaderSaveInOverlay, props.saveDisabled, tblEdit, renamingId])

  // 切换选中项时清空临时状态
  useEffect(() => {
    setPendingNav(null)
    setTblEdit(null)
    setWarnOpen(false)
    setHeadRenaming(false)
    setRowMenuId('')
    setRowDelConfirmId('')
  }, [props.selectedId])

  // 手机竖屏 / 可折叠桌面抽屉：打开覆盖面板时自动收起；切回非抽屉模式时收起；列表为空自动展开、选中项变更自动收起
  const prevDrawerSelIdRef = useRef(props.selectedId)
  useEffect(() => {
    if (props.replaceCanvasWithOverlay === true) setLeftDrawerOpen(false)
  }, [props.replaceCanvasWithOverlay])
  useEffect(() => {
    if (!useDrawerSidebar) setLeftDrawerOpen(false)
  }, [useDrawerSidebar])
  useEffect(() => {
    if (props.collapsibleSidebar !== true) return
    if (props.listLoading === true) return
    const prevSel = prevDrawerSelIdRef.current
    prevDrawerSelIdRef.current = props.selectedId
    if (props.items.length === 0 && props.replaceCanvasWithOverlay !== true) {
      setLeftDrawerOpen(true)
      return
    }
    if (props.autoCollapseSidebarOnSelect === true && props.selectedId !== '' && prevSel !== props.selectedId) {
      setLeftDrawerOpen(false)
    }
  }, [
    props.collapsibleSidebar,
    props.autoCollapseSidebarOnSelect,
    props.listLoading,
    props.items.length,
    props.selectedId,
    props.replaceCanvasWithOverlay,
  ])
  const mobileEmptyPromptedRef = useRef(false)
  useEffect(() => {
    if (!isMobile || props.collapsibleSidebar === true) { mobileEmptyPromptedRef.current = false; return }
    if (props.listLoading !== true && props.selectedId === '' && props.replaceCanvasWithOverlay !== true && props.items.length > 0 && !mobileEmptyPromptedRef.current) {
      mobileEmptyPromptedRef.current = true
      setLeftDrawerOpen(true)
    }
  }, [isMobile, props.collapsibleSidebar, props.listLoading, props.selectedId, props.replaceCanvasWithOverlay, props.items.length])

  const proceedPending = (act: { kind: 'select'; id: string } | { kind: 'close' }): void => {
    setPendingNav(null)
    props.onDiscard?.()
    if (act.kind === 'close') {
      props.onClose()
      return
    }
    props.onSelect(act.id)
    if (isMobile || props.autoCollapseSidebarOnSelect === true) setLeftDrawerOpen(false)
  }

  const requestSelect = (id: string): void => {
    if (id === props.selectedId && (props.replaceCanvasWithOverlay !== true || props.overlayFlush === true)) {
      if (isMobile || props.autoCollapseSidebarOnSelect === true) setLeftDrawerOpen(false)
      return
    }
    if (props.dirty && props.replaceCanvasWithOverlay !== true) {
      setPendingNav({ kind: 'select', id })
      if (isMobile || props.autoCollapseSidebarOnSelect === true) setLeftDrawerOpen(false)
      return
    }
    props.onSelect(id)
    if (isMobile || props.autoCollapseSidebarOnSelect === true) setLeftDrawerOpen(false)
  }

  const requestClose = (): void => {
    if (props.dirty && props.replaceCanvasWithOverlay !== true) {
      setPendingNav({ kind: 'close' })
      return
    }
    props.onClose()
  }

  const startInlineRename = (item: TemplateDocItem): void => {
    if (props.onRename == null) return
    const curName = item.id === props.selectedId && props.activeDisplayName != null && props.activeDisplayName !== ''
      ? props.activeDisplayName
      : item.name
    setRenamingId(item.id)
    setRenameDraft(curName)
  }

  const commitInlineRename = (item: TemplateDocItem): void => {
    const clean = renameDraft.trim()
    setRenamingId('')
    if (clean !== '' && clean !== item.name) {
      props.onRename?.(item.id, clean)
    }
  }

  const showEditorToolbar = props.selectedId !== '' && props.replaceCanvasWithOverlay !== true
  const showHeaderActions = showEditorToolbar || (props.selectedId !== '' && props.keepHeaderSaveInOverlay === true)
  const warnings = props.warnings ?? []
  const activeItemObj = props.items.find((it) => it.id === props.selectedId) ?? null
  const activeTitleText = props.replaceCanvasWithOverlay === true && props.overlayFlush !== true
    ? ('新建 / 导入' + props.entityLabel)
    : ((props.activeDisplayName != null && props.activeDisplayName !== '') ? props.activeDisplayName : (activeItemObj?.name ?? props.entityLabel))

  const searchKw = listSearch.trim().toLowerCase()
  const filteredItems = searchKw === ''
    ? props.items
    : props.items.filter((it) => {
      const display = it.id === props.selectedId && props.activeDisplayName != null && props.activeDisplayName !== ''
        ? props.activeDisplayName
        : it.name
      return display.toLowerCase().includes(searchKw)
        || (it.sub ?? '').toLowerCase().includes(searchKw)
        || (it.badge ?? '').toLowerCase().includes(searchKw)
    })
  const azGroups = groupItemsByInitial(filteredItems, (it) => (
    it.id === props.selectedId && props.activeDisplayName != null && props.activeDisplayName !== ''
      ? props.activeDisplayName
      : it.name
  ))
  const availableAzLetters = new Set(azGroups.map((g) => g.letter))
  const jumpToAzLetter = (letter: string, showHud: boolean): void => {
    if (!availableAzLetters.has(letter)) return
    setActiveAzLetter(letter)
    if (showHud) {
      setAzHudLetter(letter)
      if (azHudTimerRef.current != null) clearTimeout(azHudTimerRef.current)
      azHudTimerRef.current = setTimeout(() => { setAzHudLetter('') }, 650)
    }
    const scroller = listScrollRef.current
    if (scroller != null) {
      const target = scroller.querySelector('[data-az-sec="' + letter + '"]') as HTMLElement | null
      if (target != null && typeof target.scrollIntoView === 'function') {
        target.scrollIntoView({ block: 'start' })
      }
    }
  }

  const closeRowMenu = (): void => {
    setRowMenuId('')
    setRowDelConfirmId('')
  }

  const delConfirmEl = delTarget == null
    ? null
    : h('div', { className: 'sw-covlib-delbar', role: 'alert' },
      h('div', null, props.deleteConfirmDesc != null
        ? props.deleteConfirmDesc(delTarget)
        : ('确定删除' + props.entityLabel + '「' + delTarget.name + '」？')),
      props.deleteError != null && props.deleteError !== ''
        ? h('div', { className: 'sw-ferr' }, props.deleteError)
        : null,
      h('div', { className: 'sw-covlib-delacts' },
        h(UiButton, {
          variant: 'soft',
          size: 'sm',
          disabled: props.deleting === true,
          onClick: () => setDelTarget(null),
        }, '取消'),
        h(UiButton, {
          variant: 'danger',
          size: 'sm',
          active: true,
          disabled: props.deleting === true,
          onClick: () => {
            const victim = delTarget
            void Promise.resolve(props.onDelete?.(victim)).then(() => setDelTarget(null))
          },
        }, props.deleting === true ? '删除中…' : '确认删除'),
      ),
    )

  const renderPrimaryAction = (fullWidth?: boolean): unknown => {
    if (props.primaryActionItems != null && props.primaryActionItems.length > 0) {
      return h(SplitAddMenuButton, {
        label: props.primaryActionLabel,
        disabled: props.primaryActionDisabled === true,
        title: props.primaryActionTitle ?? props.primaryActionLabel,
        items: props.primaryActionItems.map((it) => ({
          ...it,
          onSelect: () => {
            if (useDrawerSidebar) setLeftDrawerOpen(false)
            it.onSelect()
          },
        })),
      })
    }
    return h(UiButton, {
      variant: 'primary',
      size: 'sm',
      className: fullWidth ? 'sw-covlib-fulladd' : undefined,
      disabled: props.primaryActionDisabled === true,
      title: props.primaryActionTitle ?? props.primaryActionLabel,
      onClick: () => {
        if (useDrawerSidebar) setLeftDrawerOpen(false)
        props.onPrimaryAction()
      },
    }, props.primaryActionLabel)
  }

  const renderListRow = (item: TemplateDocItem): unknown => {
    const isSel = item.id === props.selectedId && (props.replaceCanvasWithOverlay !== true || props.overlayFlush === true)
    const isRenaming = renamingId === item.id
    const displayName = isSel && props.activeDisplayName != null && props.activeDisplayName !== ''
      ? props.activeDisplayName
      : item.name
    const subText = (item.sub ?? '').trim()
    const customMenuEl = !isRenaming && props.renderItemMenuItems != null
      ? props.renderItemMenuItems(item, closeRowMenu)
      : null
    const hasCustomMenu = customMenuEl != null && customMenuEl !== false
      && (!Array.isArray(customMenuEl) || customMenuEl.some((x) => x != null && x !== false))
    const hasRowActs = !isRenaming && (
      props.onRename != null
      || props.onSaveToLibrary != null
      || hasCustomMenu
      || props.onDelete != null
    )
    const hasNonDeleteActs = props.onRename != null || props.onSaveToLibrary != null || hasCustomMenu
    const menuOpen = rowMenuId === item.id
    const badgeTone = item.badgeTone === 'ok' ? 'green' : (item.badgeTone === 'warn' ? 'amber' : 'neutral')

    return h('div', {
      key: item.id,
      role: 'button',
      tabIndex: 0,
      className: 'sw-covlib-row' + (isSel ? ' on' : ''),
      title: subText !== '' ? (displayName + ' · ' + subText) : displayName,
      onClick: () => { if (!isRenaming) requestSelect(item.id) },
      onKeyDown: (e: KeyboardEvent) => {
        if (!isRenaming && (e.key === 'Enter' || e.key === ' ')) {
          e.preventDefault()
          requestSelect(item.id)
        }
      },
    },
      h('span', { className: 'sw-covlib-rmain' },
        h('div', { className: 'sw-covlib-rhead' },
          isRenaming
            ? h('input', {
              className: 'sw-input sw-covlib-rowin',
              value: renameDraft,
              autoFocus: true,
              'aria-label': props.entityLabel + '名称',
              placeholder: props.entityLabel + '名称',
              onClick: (e: MouseEvent) => e.stopPropagation(),
              onInput: (e: { target: { value: string } }) => setRenameDraft(e.target.value),
              onBlur: () => commitInlineRename(item),
              onKeyDown: (e: KeyboardEvent) => {
                e.stopPropagation()
                if (e.key === 'Enter') {
                  e.preventDefault()
                  commitInlineRename(item)
                } else if (e.key === 'Escape') {
                  e.preventDefault()
                  setRenamingId('')
                }
              },
            })
            : h('span', {
              className: 'sw-covlib-rt',
              title: props.onRename != null ? ('双击修改' + props.entityLabel + '名称') : displayName,
              onDoubleClick: props.onRename != null
                ? (e: MouseEvent) => {
                  e.stopPropagation()
                  startInlineRename(item)
                }
                : undefined,
            }, displayName),
          !isRenaming && item.badge != null && item.badge !== ''
            ? h(UiBadge, { tone: badgeTone, size: 'xs', className: 'sw-covlib-rbadge' }, item.badge)
            : null,
        ),
        subText !== '' ? h('span', { className: 'sw-covlib-rsub' }, subText) : null,
      ),
      hasRowActs
        ? h(SplitRowMoreMenu, {
          open: menuOpen,
          ariaLabel: displayName + ' 更多操作',
          title: '更多操作',
          onToggle: () => {
            setRowDelConfirmId('')
            setRowMenuId((cur) => (cur === item.id ? '' : item.id))
          },
          onClose: closeRowMenu,
        },
          props.onRename != null
            ? h('button', {
              type: 'button',
              role: 'menuitem',
              className: 'sw-split-more-item',
              disabled: props.saving,
              onClick: () => {
                closeRowMenu()
                startInlineRename(item)
              },
            }, '改名')
            : null,
          props.onSaveToLibrary != null
            ? h('button', {
              type: 'button',
              role: 'menuitem',
              className: 'sw-split-more-item',
              disabled: props.saving || props.saveToLibraryBusy === true,
              title: props.saveToLibraryTitle ?? '存入全局模板库',
              onClick: () => {
                closeRowMenu()
                props.onSaveToLibrary?.(item)
              },
            }, props.saveToLibraryBusy === true ? '存入中…' : '存入模板库')
            : null,
          hasCustomMenu ? customMenuEl : null,
          props.onDelete != null && hasNonDeleteActs
            ? h('div', { className: 'sw-split-more-sep', role: 'separator' })
            : null,
          props.onDelete != null
            ? (rowDelConfirmId === item.id
              ? h('div', { className: 'sw-split-more-confirm', role: 'alert' },
                h('div', { className: 'sw-split-more-confirm-t' },
                  props.deleteConfirmDesc != null
                    ? props.deleteConfirmDesc(item)
                    : ('确定删除' + props.entityLabel + '「' + item.name + '」？')),
                props.deleteError != null && props.deleteError !== ''
                  ? h('div', { className: 'sw-ferr' }, props.deleteError)
                  : null,
                h('div', { className: 'sw-split-more-confirm-acts' },
                  h(UiButton, {
                    variant: 'soft',
                    size: 'sm',
                    disabled: props.deleting === true,
                    onClick: () => setRowDelConfirmId(''),
                  }, '取消'),
                  h(UiButton, {
                    variant: 'danger',
                    size: 'sm',
                    active: true,
                    disabled: props.deleting === true,
                    onClick: () => {
                      void Promise.resolve(props.onDelete?.(item)).then(() => { closeRowMenu() })
                    },
                  }, props.deleting === true ? '删除中…' : '确认删除'),
                ),
              )
              : h('button', {
                type: 'button',
                role: 'menuitem',
                className: 'sw-split-more-item danger',
                disabled: props.deleting === true || props.saving,
                onClick: () => setRowDelConfirmId(item.id),
              }, '删除'))
            : null,
        )
        : null,
    )
  }

  const sideSearchEl = h('div', { className: 'sw-covlib-ltop' },
    h(SplitModalSearchInput, {
      value: listSearch,
      onChange: setListSearch,
      placeholder: '搜索' + props.entityLabel + '名称…',
      ariaLabel: '搜索' + props.entityLabel,
    }),
  )

  const sideListBodyEl = h('div', { className: 'sw-nlm-listwrap' },
    h('div', { ref: listScrollRef, className: 'sw-covlib-list' },
      props.listLoading === true
        ? h(UiEmptyState, { compact: true, title: '正在读取' + props.entityLabel + '列表…' })
        : props.listError != null && props.listError !== ''
          ? h(UiEmptyState, {
            compact: true,
            title: props.listError,
            action: props.onRetryList != null
              ? h(UiButton, { variant: 'soft', size: 'sm', onClick: props.onRetryList }, '重试')
              : undefined,
          })
          : props.items.length === 0
            ? h(UiEmptyState, { compact: true, title: props.emptyListText ?? ('还没有' + props.entityLabel) })
            : filteredItems.length === 0
              ? h(UiEmptyState, {
                compact: true,
                title: '没有匹配的' + props.entityLabel,
                action: h(UiButton, { variant: 'soft', size: 'sm', onClick: () => setListSearch('') }, '清空搜索'),
              })
              : azGroups.map((grp) => h('div', { key: 'az-' + grp.letter, 'data-az-sec': grp.letter, className: 'sw-nlm-azsec' },
                azGroups.length > 1 ? h('div', { className: 'sw-nlm-azsec-h' }, grp.letter) : null,
                ...grp.items.map((item) => renderListRow(item)),
              )),
    ),
    !props.listLoading && (props.listError == null || props.listError === '') && filteredItems.length > 0
      ? h(SplitModalAzRail, {
        availableLetters: availableAzLetters,
        activeLetter: activeAzLetter,
        hudLetter: azHudLetter,
        ariaLabel: props.entityLabel + '首字母快速索引',
        onSelectLetter: jumpToAzLetter,
      })
      : null,
  )

  const drawerListPanel = h('div', { className: 'sw-covlib-left is-in-drawer' },
    h('div', { className: 'sw-covlib-drawerhd' },
      h('span', { className: 'sw-covlib-drawertitle' }, props.title),
      h('span', { className: 'sw-grow' }),
      renderPrimaryAction(),
      h('button', {
        type: 'button',
        className: 'sw-x',
        title: '收起列表抽屉',
        'aria-label': '收起列表抽屉',
        onClick: () => setLeftDrawerOpen(false),
      }, '×'),
    ),
    sideSearchEl,
    delConfirmEl,
    sideListBodyEl,
  )

  const effRenderMode: 'values' | 'placeholder' = props.renderMode ?? 'values'
  const hasProjectLiveValues = props.onRenderModeChange != null || hasLiveCoverValues(props.formCatalog)
  const activeRenderMode: 'values' | 'placeholder' = props.onRenderModeChange != null
    ? effRenderMode
    : (hasProjectLiveValues ? localRenderMode : 'placeholder')
  const setActiveRenderMode = (next: 'values' | 'placeholder'): void => {
    if (props.onRenderModeChange != null) props.onRenderModeChange(next)
    else setLocalRenderMode(next)
  }
  const saveBtnText = props.saveLabel != null && props.saveLabel !== '' ? props.saveLabel : '保存'
  const rightSubbarExtra = props.subbarSuffixSlot ?? props.toolbarSuffixSlot ?? null
  const helpBtnEl = props.helpItems != null && props.helpItems.length > 0
    ? h(InfoHelpButton, {
      items: props.helpItems,
      title: props.helpTitle ?? (props.title + '说明'),
      align: 'right',
    })
    : null
  const sidebarListLabel = props.entityLabel === '配套材料模板'
    ? '模板列表'
    : (props.entityLabel === '配套材料' ? '材料列表' : (props.entityLabel + '列表'))
  const headLeftEl = isMobile && props.collapsibleSidebar === true
    ? h(UiButton, {
      variant: 'soft',
      size: 'sm',
      active: leftDrawerOpen,
      className: 'sw-covlib-listtog',
      title: leftDrawerOpen ? ('收起' + sidebarListLabel) : ('展开' + sidebarListLabel),
      onClick: () => setLeftDrawerOpen((v) => !v),
    }, '☰ 列表')
    : undefined

  const startHeadRename = (): void => {
    if (props.onRename == null || activeItemObj == null) return
    setHeadRenameDraft(activeTitleText)
    setHeadRenaming(true)
  }
  const commitHeadRename = (): void => {
    if (activeItemObj == null) { setHeadRenaming(false); return }
    const clean = headRenameDraft.trim()
    setHeadRenaming(false)
    if (clean !== '' && clean !== activeItemObj.name) {
      props.onRename?.(activeItemObj.id, clean)
    }
  }

  const showDesktopSubbar = showEditorToolbar && (
    mode === 'edit'
    || props.toolbarPrefixSlot != null
    || props.onRenderModeChange != null
  )
  const mobileHeaderOverflowSlot = isMobile && showHeaderActions ? (props.headerBeforeSaveSlot ?? null) : null
  const hasMobileSubbarExtras = isMobile && (mobileHeaderOverflowSlot != null || helpBtnEl != null)
  const showMobileSubbar = isMobile && (showEditorToolbar || hasMobileSubbarExtras)

  const desktopZoomPillEl = !isMobile
    && showEditorToolbar
    && props.detailLoading !== true
    && (props.detailError == null || props.detailError === '')
    ? h(FloatingHoverPill, { ariaLabel: props.entityLabel + '画布缩放控制' },
      h(UiSegmented<string>, {
        size: 'sm',
        role: 'group',
        value: zoomFitActive ? fitMode : '',
        ariaLabel: '缩放模式',
        options: [
          { value: 'page', label: '单页', title: '按画布高度缩放，一屏完整预览整张 A4 页面' },
          { value: 'width', label: '适宽', title: '按画布宽度缩放，适合精细查看与编辑文字细节' },
        ],
        onChange: (next) => {
          if (next === 'page' || next === 'width') {
            setFitMode(next)
            setZoomFitActive(true)
            setPaperZoom(1)
          }
        },
      }),
      h('span', { className: 'sw-covlib-pillsep', 'aria-hidden': 'true' }),
      h(UnifiedPaperZoomBar, {
        zoom: paperZoom,
        fitWidthActive: zoomFitActive,
        onFitWidth: () => {
          setFitMode('width')
          setZoomFitActive(true)
          setPaperZoom(1)
        },
        onChangeZoom: (next) => {
          setZoomFitActive(false)
          setPaperZoom(next)
        },
        ariaLabel: props.entityLabel + '纸面缩放控制',
        selectAriaLabel: props.entityLabel + '缩放比例',
      }),
    )
    : null

  const mainStageEl = h('div', {
    className: props.rightDrawerSlot != null ? 'sw-covlib-body-split' : 'sw-covlib-col',
  },
    h('div', { className: 'sw-covlib-col' },
      isMobile && props.collapsibleSidebar !== true
        ? h('div', { className: 'sw-mob-backbar' },
          h('button', {
            type: 'button',
            className: 'sw-mob-backbtn sw-mob-drawerbtn' + (leftDrawerOpen ? ' on' : ''),
            'aria-expanded': leftDrawerOpen,
            title: '打开左侧列表抽屉切换文档',
            onClick: () => setLeftDrawerOpen(true),
          }, '☰ 列表'),
          h('span', { className: 'sw-mob-backtitle', title: activeTitleText }, activeTitleText),
        )
        : null,
      h(UnifiedDocRibbon, {
        active: showEditorToolbar && canShowEditRibbon,
        isMobile,
        variant: 'cover',
        hideActionsBar: true,
        ariaLabel: props.entityLabel + '格式工具栏',
        slotAriaLabel: props.entityLabel + '格式按钮区',
        floatAriaLabel: props.entityLabel + '自由悬浮格式工具栏',
        render: (ribbon) => [
          (isMobile ? showMobileSubbar : showDesktopSubbar)
            ? h(HScrollBar, {
              key: 'subbar',
              className: 'sw-covlib-subbar' + (isMobile && !showEditorToolbar ? ' is-compact' : ''),
              innerClassName: 'sw-covlib-subbar-in',
              size: 'sub',
              fadeBg: 'var(--sw-split-body, var(--sw-pane-main, #ffffff))',
            },
              isMobile && !showEditorToolbar
                ? [
                  h('div', { key: 'mob-sub-l', className: 'sw-covlib-subbar-l' }, mobileHeaderOverflowSlot),
                  h('div', { key: 'mob-sub-r', className: 'sw-covlib-subbar-r' }, helpBtnEl),
                ]
                : [
                  h('div', { key: 'sub-l', className: 'sw-covlib-subbar-l' },
                    mobileHeaderOverflowSlot,
                    props.toolbarPrefixSlot ?? null,
                    h(UiButton, {
                      variant: 'ghost',
                      size: 'sm',
                      disabled: props.saving || mode === 'view' || undoHist.past.length === 0,
                      title: '撤销（Ctrl+Z）',
                      onClick: doUndo,
                    }, h(UiIcon, { name: 'undo' }), '撤销'),
                    h(UiButton, {
                      variant: 'ghost',
                      size: 'sm',
                      disabled: props.saving || mode === 'view' || undoHist.future.length === 0,
                      title: '重做（Ctrl+Y / Ctrl+Shift+Z）',
                      onClick: doRedo,
                    }, h(UiIcon, { name: 'redo' }), '重做'),
                    h(DocInsertToolbar, {
                      btnClassName: 'sw-mini',
                      disabled: props.saving || mode === 'view',
                      onInsertParagraph: () => {
                        if (editorCmdRef.current != null) editorCmdRef.current.insertBlock('paragraph')
                        else insertCoverSnippet('【段落】')
                      },
                      onInsertHeading: () => {
                        if (editorCmdRef.current != null) editorCmdRef.current.insertBlock('heading')
                        else insertCoverSnippet('【标题1】新标题')
                      },
                      onInsertTable: () => {
                        if (editorCmdRef.current != null) editorCmdRef.current.insertBlock('table')
                        else insertCoverSnippet('【封面表格|全网格】\n| 列1 | 列2 |\n| :-- | :-- |\n|  |  |')
                      },
                      onInsertBlank: () => {
                        if (editorCmdRef.current != null) editorCmdRef.current.insertBlock('blank')
                        else insertCoverSnippet('【封面空行】')
                      },
                      onInsertFigureCaption: () => {
                        if (editorCmdRef.current != null) editorCmdRef.current.insertBlock('figureCaption')
                        else insertCoverSnippet('【图注】图 1 示例图注')
                      },
                      onInsertTableCaption: () => {
                        if (editorCmdRef.current != null) editorCmdRef.current.insertBlock('tableCaption')
                        else insertCoverSnippet('【表注】表 1 示例表注')
                      },
                      formFields: props.formCatalog?.fields,
                      onInsertFormField: (props.formCatalog?.fields.length ?? 0) > 0
                        ? (k, lbl) => {
                          if (editorCmdRef.current != null) editorCmdRef.current.insertFormField(k, lbl)
                          else insertCoverSnippet('【段落】' + lbl + '：{{' + k + '}}')
                        }
                        : undefined,
                      formTables: props.formCatalog?.tables,
                      onInsertFormTable: (props.formCatalog?.tables.length ?? 0) > 0
                        ? (k) => {
                          if (editorCmdRef.current != null) editorCmdRef.current.insertBlock('formTable', k)
                          else insertCoverSnippet('【动态表格|全网格】' + k)
                        }
                        : undefined,
                      onInsertAiBlock: props.enableAiBlock !== false
                        ? () => {
                          const tok = serializeAiSlotToken(nextAiBlockKey(), '请结合项目资料与依赖章节，撰写本块正文内容。', [])
                          if (editorCmdRef.current != null) editorCmdRef.current.insertBlock('ai', tok)
                          else insertCoverSnippet(tok)
                        }
                        : undefined,
                      onInsertPageBreak: () => {
                        if (editorCmdRef.current != null) editorCmdRef.current.insertPageDirective('【封面分页】')
                        else insertCoverSnippet('【封面分页】')
                      },
                      onInsertLandscape: () => {
                        if (editorCmdRef.current != null) editorCmdRef.current.insertPageDirective('【封面分页|横向】')
                        else insertCoverSnippet('【封面分页|横向】')
                      },
                      onInsertPortrait: () => {
                        if (editorCmdRef.current != null) editorCmdRef.current.insertPageDirective('【封面分页|纵向】')
                        else insertCoverSnippet('【封面分页|纵向】')
                      },
                    }),
                  ),
                  h('div', { key: 'sub-r', className: 'sw-covlib-subbar-r' },
                    isMobile
                      ? h(UiSegmented<TemplateViewMode>, {
                        size: 'sm',
                        value: mode,
                        ariaLabel: '视图模式切换',
                        options: [
                          { value: 'view', label: '浏览', disabled: props.saving },
                          { value: 'edit', label: '编辑', disabled: props.saving },
                        ],
                        onChange: (next) => {
                          setMode(next)
                          props.onRequestPreview?.(props.md)
                        },
                      })
                      : null,
                    isMobile
                      ? h(UiSegmented<TemplateFitMode>, {
                        size: 'sm',
                        role: 'group',
                        value: fitMode,
                        ariaLabel: '缩放模式',
                        options: [
                          { value: 'page', label: '单页' },
                          { value: 'width', label: '适宽' },
                        ],
                        onChange: (next) => { setFitMode(next); setZoomFitActive(true); setPaperZoom(1) },
                      })
                      : null,
                    (mode === 'edit' && hasProjectLiveValues) || (mode === 'view' && props.onRenderModeChange != null)
                      ? h(UiSegmented<'values' | 'placeholder'>, {
                        size: 'sm',
                        role: 'group',
                        value: activeRenderMode,
                        ariaLabel: '变量显示模式',
                        options: [
                          {
                            value: 'values',
                            label: mode === 'edit' ? '实值调版' : '实值态',
                            title: mode === 'edit'
                              ? '实值调版：所见即所得真实项目文字排版，支持真光标直编、Shift+Enter 换行与 Enter 拆段，变量自动受保护'
                              : '实值态：使用当前项目表单字段实时渲染内容',
                          },
                          {
                            value: 'placeholder',
                            label: mode === 'edit' ? '编辑占位符' : '占位态',
                            title: mode === 'edit'
                              ? '编辑占位符：点选即直接展开原始文案与 {{...}} 变量占位符'
                              : '占位态：直接展示 {{...}} 变量占位符，便于直观核对模板字段',
                          },
                        ],
                        onChange: setActiveRenderMode,
                      })
                      : null,
                    mode === 'edit' ? ribbon.switcherEl : null,
                    isMobile ? rightSubbarExtra : null,
                    isMobile ? helpBtnEl : null,
                  ),
                ],
            )
            : null,
          ribbon.topRibbonEl,
          h('div', {
            key: 'canvas',
            ref: canvasRef,
            className: templateCanvasClassName({
              replaceCanvasWithOverlay: props.replaceCanvasWithOverlay,
              selectedId: props.selectedId,
            }),
            style: props.replaceCanvasWithOverlay === true && props.overlayFlush === true
              ? { flex: 1, minWidth: 0, minHeight: 0, overflow: 'hidden', padding: 0, display: 'flex', flexDirection: 'column' }
              : (props.rightDrawerSlot != null ? { flex: 1, minWidth: 0, overflow: 'auto', padding: '14px 14px 56px' } : undefined),
          },
            props.overlayPanel != null && props.replaceCanvasWithOverlay !== true ? props.overlayPanel : null,
            props.saveError != null && props.saveError !== ''
              ? h('div', { className: 'sw-ferr', role: 'alert' }, props.saveError)
              : null,
            !useDrawerSidebar ? delConfirmEl : null,
            props.replaceCanvasWithOverlay === true
              ? props.overlayPanel
              : props.selectedId === ''
                ? h(UiEmptyState, {
                  title: props.emptyCanvasText ?? ('从左侧选择一个' + props.entityLabel + '查看或编辑'),
                  action: useDrawerSidebar
                    ? [
                      h(UiButton, { key: 'open', variant: 'soft', size: 'sm', onClick: () => setLeftDrawerOpen(true) }, '☰ 打开列表'),
                      h('span', { key: 'add' }, renderPrimaryAction()),
                    ]
                    : undefined,
                })
                : props.detailError != null && props.detailError !== ''
                  ? h(UiEmptyState, {
                    title: props.detailError,
                    action: props.onRetryDetail != null
                      ? h(UiButton, { variant: 'soft', size: 'sm', onClick: props.onRetryDetail }, '重试')
                      : undefined,
                  })
                  : props.detailLoading === true
                    ? h(UiEmptyState, { title: '正在读取' + props.entityLabel + '…' })
                    : h('div', { style: { display: 'flex', flexDirection: 'column', gap: '10px', minWidth: 0 } },
                      pendingNav != null && props.dirty
                        ? h('div', { className: 'sw-covlib-dirtybar', role: 'alert' },
                          h('div', null, props.saveLabel != null && props.saveLabel !== ''
                            ? ('当前' + props.entityLabel + '有未保存修改：先「' + props.saveLabel + '」或「放弃修改」。')
                            : ('当前' + props.entityLabel + '有未保存修改：先「保存」或「放弃修改」。')),
                          h('div', { className: 'sw-covlib-delacts' },
                            h(UiButton, { variant: 'soft', size: 'sm', disabled: props.saving, onClick: () => setPendingNav(null) }, '继续编辑'),
                            h(UiButton, {
                              variant: 'danger',
                              size: 'sm',
                              disabled: props.saving,
                              onClick: () => proceedPending(pendingNav),
                            }, '放弃修改'),
                            h(UiButton, {
                              variant: 'primary',
                              size: 'sm',
                              disabled: props.saving || props.saveDisabled === true,
                              onClick: () => {
                                const act = pendingNav
                                void props.onSave().then((ok) => { if (ok) proceedPending(act) })
                              },
                            }, props.saving ? '保存中…' : '保存并继续'),
                          ),
                        )
                        : null,
                      warnings.length === 0
                        ? null
                        : h('div', { className: 'sw-twb-warnbar' + (warnings.length > 1 && warnOpen ? ' is-open' : ''), role: 'status' },
                          h('div', {
                            className: 'sw-twb-warnbar-h' + (warnings.length > 1 ? ' clickable' : ''),
                            onClick: warnings.length > 1 ? () => setWarnOpen((v) => !v) : undefined,
                          },
                            h('span', {
                              className: 'sw-twb-warnbar-sum',
                              title: warnings.length === 1 ? warnings[0] : warnings.join('\n'),
                            }, warnings.length === 1
                              ? ('⚠ ' + warnings[0])
                              : ('⚠ ' + String(warnings.length) + ' 项变量/格式提醒：' + warnings[0] + ' 等')),
                            warnings.length > 1
                              ? h('button', {
                                type: 'button',
                                className: 'sw-twb-warnbar-tog',
                                'aria-expanded': warnOpen,
                                onClick: (e: { stopPropagation(): void }) => {
                                  e.stopPropagation()
                                  setWarnOpen((v) => !v)
                                },
                              }, warnOpen ? '收起 ▴' : '展开 ▾')
                              : null,
                          ),
                          warnings.length > 1 && warnOpen
                            ? h('div', { className: 'sw-twb-warnbar-b' },
                              ...warnings.map((w, i) => h('div', { key: i, className: 'sw-twb-warnbar-item' }, '· ' + w)),
                            )
                            : null,
                        ),
                      h('div', {
                        style: !isMobile && paperZoom !== 1 ? { zoom: paperZoom } : undefined,
                      },
                        (() => {
                          const previewIsolationKey = props.selectedId
                            + ':' + (props.uploadId ?? '')
                            + (props.canvasKey != null && props.canvasKey !== '' ? ':' + props.canvasKey : '')
                          return mode === 'view'
                            ? h(CoverPreview, {
                              key: 'cov-view-' + previewIsolationKey,
                              lines: coverMdToPreviewLines(props.md, props.previewLines, props.formCatalog, props.aiSlotValues, activeRenderMode),
                              fitMode,
                              format: props.format ?? null,
                            })
                            : h(CoverInteractivePreview, {
                              key: 'cov-edit-' + previewIsolationKey,
                              md: props.md,
                              onChange: commitMdChange,
                              onActiveBlockChange: setActiveBlockId,
                              editorCmdRef,
                              toolbarPortalTarget: ribbon.portalTarget,
                              dir: props.projectDir,
                              uploadId: props.uploadId,
                              onUploadImage: props.onUploadImage,
                              previewLines: props.previewLines,
                              fitMode,
                              format: props.format ?? null,
                              formCatalog: props.formCatalog ?? null,
                              renderMode: activeRenderMode,
                              chapters: props.chapters,
                              aiSlotValues: props.aiSlotValues,
                              aiGeneratingKeys: props.aiGeneratingKeys,
                              enableAiBlock: props.enableAiBlock !== false,
                              onRegenerateAiSlot: props.onRegenerateAiSlot,
                              onUpdateAiSlotValue: props.onUpdateAiSlotValue,
                              onToast: props.onToast,
                              onEditTable: (block) => setTblEdit({
                                block,
                                borderless: block.borderless,
                                tableStyle: block.tableStyle,
                              }),
                            })
                        })(),
                      ),
                    ),
          ),
          ribbon.bottomRibbonEl,
          ribbon.floatingCardEl,
        ],
      }),
      props.rightDrawerSlot != null ? desktopZoomPillEl : null,
    ),
    props.rightDrawerSlot ?? null,
  )

  const desktopWinControlsEl = h(SplitModalWinControls, {
    fullscreen: isFullscreen,
    help: helpBtnEl,
    hideFullscreen: !canFullscreen,
    onToggleFullscreen: toggleFullscreen,
    onClose: requestClose,
  })

  const isDesktopMainEmpty = !showHeaderActions
    && props.replaceCanvasWithOverlay !== true
    && props.emptyHeaderSlot == null
    && !desktopCollapseSide

  const desktopMainHeaderLeftEl = [
    desktopCollapseSide
      ? h(UiButton, {
        key: 'list-tog',
        variant: 'soft',
        size: 'sm',
        active: leftDrawerOpen,
        className: 'sw-covlib-listtog',
        title: leftDrawerOpen ? ('收起' + sidebarListLabel) : ('展开' + sidebarListLabel),
        onClick: () => setLeftDrawerOpen((v) => !v),
      }, '☰ ' + sidebarListLabel)
      : null,
    headRenaming && activeItemObj != null && props.onRename != null
      ? h('input', {
        key: 'title-in',
        className: 'sw-input sw-covlib-title-in',
        value: headRenameDraft,
        autoFocus: true,
        'aria-label': props.entityLabel + '名称',
        onInput: (e: { target: { value: string } }) => setHeadRenameDraft(e.target.value),
        onBlur: commitHeadRename,
        onKeyDown: (e: KeyboardEvent) => {
          e.stopPropagation()
          if (e.key === 'Enter') {
            e.preventDefault()
            commitHeadRename()
          } else if (e.key === 'Escape') {
            e.preventDefault()
            setHeadRenaming(false)
          }
        },
      })
      : (props.onRename != null && activeItemObj != null && props.replaceCanvasWithOverlay !== true
        ? h('button', {
          key: 'title-btn',
          type: 'button',
          className: 'sw-covlib-title-btn',
          title: '点击修改' + props.entityLabel + '名称',
          onClick: startHeadRename,
        }, activeTitleText)
        : h('span', { key: 'title-txt', className: 'sw-covlib-title-txt', title: activeTitleText }, activeTitleText)),
    props.subMetaPrefix != null ? h('span', { key: 'sub-pre' }, props.subMetaPrefix) : null,
    showHeaderActions
      ? h(UiBadge, {
        key: 'save-st',
        tone: props.saving ? 'neutral' : (props.dirty ? 'amber' : 'green'),
        size: 'sm',
        title: props.saving ? '正在保存改动…' : (props.dirty ? '当前文档存在未保存改动' : '所有改动已保存'),
      }, props.saving ? '保存中…' : (props.dirty ? '未保存' : '已保存'))
      : null,
  ]

  const desktopMainHeaderActionsEl = [
    showEditorToolbar
      ? h(UiSegmented<TemplateViewMode>, {
        key: 'mode-seg',
        size: 'sm',
        value: mode,
        ariaLabel: '视图模式切换',
        options: [
          { value: 'view', label: '浏览', disabled: props.saving, title: '纯净只读成品浏览态' },
          { value: 'edit', label: '编辑', disabled: props.saving, title: '在 A4 渲染界面直接点选修改文字、样式、表格与图片' },
        ],
        onChange: (next) => {
          setMode(next)
          props.onRequestPreview?.(props.md)
        },
      })
      : null,
    showHeaderActions ? (props.headerBeforeSaveSlot ?? null) : null,
    showHeaderActions
      ? h(UiButton, {
        key: 'save-btn',
        variant: 'primary',
        size: 'sm',
        disabled: props.saving || props.saveDisabled === true,
        title: saveBtnText + '（Ctrl+S）',
        onClick: () => { void props.onSave() },
      }, h(UiIcon, { name: 'save' }), props.saving ? '保存中…' : saveBtnText)
      : null,
    showEditorToolbar ? rightSubbarExtra : null,
    !showHeaderActions && props.emptyHeaderSlot != null ? props.emptyHeaderSlot : null,
  ]

  return h(Sheet, {
    bare: !isMobile,
    title: props.title,
    className: 'sw-covlib-sheet' + (isFullscreen ? ' is-fullscreen' : '') + (!isMobile ? ' sw-split-sheet' : ''),
    wrapClassName: 'sw-mgr-fullwrap' + (isFullscreen ? ' is-fullscreen' : ''),
    onClose: requestClose,
    onEscape: () => {
      if (tblEdit != null || delTarget != null || pendingNav != null) return
      if (headRenaming) { setHeadRenaming(false); return }
      if (hasCloseableOverlay) { props.onCloseOverlay?.(); return }
      if (leftDrawerOpen) { setLeftDrawerOpen(false); return }
      if (isFullscreen) { setFullscreen(false); return }
      requestClose()
    },
    headLeft: isMobile ? headLeftEl : undefined,
    subMeta: isMobile
      ? (showHeaderActions
        ? h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: '6px' } },
          props.subMetaPrefix ?? null,
          h(UiBadge, {
            tone: props.saving ? 'neutral' : (props.dirty ? 'amber' : 'green'),
            size: 'sm',
          }, props.saving ? '保存中…' : (props.dirty ? '未保存' : '已保存')),
        )
        : (props.subMetaPrefix != null ? props.subMetaPrefix : undefined))
      : undefined,
    headAction: isMobile
      ? (showHeaderActions
        ? h('div', { className: 'sw-covlib-hacts' },
          h(UiButton, {
            variant: 'primary',
            size: 'sm',
            disabled: props.saving || props.saveDisabled === true,
            title: saveBtnText + '（Ctrl+S）',
            onClick: () => { void props.onSave() },
          }, h(UiIcon, { name: 'save' }), props.saving ? '保存中…' : saveBtnText),
        )
        : (props.emptyHeaderSlot != null
          ? h('div', { className: 'sw-covlib-hacts' }, props.emptyHeaderSlot)
          : undefined))
      : undefined,
  },
    !isMobile
      ? h('div', { className: 'sw-covlib' },
        h(SplitModalFrame, {
          isMobile: false,
          hideSide: desktopCollapseSide,
          sideTitle: props.title,
          sideActions: renderPrimaryAction(),
          sideTop: sideSearchEl,
          sideBody: sideListBodyEl,
          sideClassName: 'sw-covlib-left',
          mainEmpty: isDesktopMainEmpty,
          mainHeaderLeft: isDesktopMainEmpty ? undefined : desktopMainHeaderLeftEl,
          mainHeaderLeftClassName: 'sw-covlib-main-hl',
          mainHeaderActions: isDesktopMainEmpty ? undefined : desktopMainHeaderActionsEl,
          winControls: desktopWinControlsEl,
          body: mainStageEl,
          bodyOverlay: props.rightDrawerSlot != null ? null : desktopZoomPillEl,
          rightClassName: 'sw-covlib-main',
        }),
        desktopCollapseSide
          ? h(SideDrawer, {
            open: leftDrawerOpen,
            side: 'left',
            width: isTablet ? '268px' : '288px',
            ariaLabel: props.entityLabel + '列表',
            onClose: () => setLeftDrawerOpen(false),
          }, drawerListPanel)
          : null,
      )
      : h('div', { className: 'sw-covlib sw-mob-single' },
        h('div', {
          className: 'sw-covlib-main',
          style: props.rightDrawerSlot != null ? { display: 'flex', flexDirection: 'row', overflow: 'hidden', padding: 0 } : undefined,
        }, mainStageEl),
        h(SideDrawer, {
          open: leftDrawerOpen,
          side: 'left',
          width: 'min(84vw, 340px)',
          ariaLabel: props.entityLabel + '列表',
          onClose: () => setLeftDrawerOpen(false),
        }, drawerListPanel),
      ),
    tblEdit == null
      ? null
      : h(MdTableModal, {
        initial: {
          headers: tblEdit.block.headers,
          aligns: tblEdit.block.aligns,
          rows: tblEdit.block.rows,
          ...(tblEdit.block.tableStyle != null ? { tableStyle: tblEdit.block.tableStyle } : {}),
          ...(tblEdit.block.fontSize != null ? { fontSize: tblEdit.block.fontSize } : {}),
          ...(tblEdit.block.colWidths != null ? { colWidths: tblEdit.block.colWidths } : {}),
          ...(tblEdit.block.rowHeights != null ? { rowHeights: tblEdit.block.rowHeights } : {}),
        },
        isEdit: true,
        formFields: props.formCatalog?.fields,
        borderless: tblEdit.borderless,
        onBorderlessChange: (v) => setTblEdit((cur) => (cur == null ? cur : { ...cur, borderless: v })),
        tableStyle: tblEdit.tableStyle,
        onTableStyleChange: (v) => setTblEdit((cur) => (cur == null ? cur : { ...cur, tableStyle: v, borderless: v === 'borderless' })),
        applyLabel: '应用到' + props.entityLabel,
        onClose: () => setTblEdit(null),
        onApply: (nextTbl) => {
          const effStyle = nextTbl.tableStyle ?? tblEdit.tableStyle
          const updated = serializeCoverBlock({
            ...tblEdit.block,
            borderless: effStyle === 'borderless' || (effStyle == null && tblEdit.borderless),
            tableStyle: effStyle,
            fontSize: nextTbl.fontSize,
            headers: nextTbl.headers,
            aligns: nextTbl.aligns.map((a): 'left' | 'center' | 'right' => (a === 'default' ? 'left' : a)),
            rows: nextTbl.rows,
            colWidths: nextTbl.colWidths,
            rowHeights: nextTbl.rowHeights,
          })
          commitMdChange(replaceCoverBlockSlice(props.md, tblEdit.block, updated))
          setTblEdit(null)
        },
      }),
  )
}
