/**
 * 全局合稿格式管理弹层（Prompt 116 重构：全局默认样式兜底 + 自定义格式按 7 大模块可选覆写）：
 * - 左栏：顶置「+ 新建 / 从 Word 提取」内联入口，默认样式置顶并标「默认样式」，自定义项中文显示覆写摘要；
 * - 中栏：编辑默认样式时展开全部 7 大模块；编辑自定义格式时未覆写模块折叠为「沿用默认」摘要，按需开启自定义；
 * - 右栏：A4 实时预览（统一渲染内核 `DocPagePreview`），始终传入 `resolveEffectiveFormat(draft, defaultFormat)`。
 */
import { createElement as h, useEffect, useMemo, useRef, useState } from 'react'
import { API, apiGet, apiPost } from './http.js'
import { isLatestRequest, shouldCommitSaveResult } from './async-request-guard.js'
import { SW_LIBRARY_MUTATED_EVENT } from './im-dock-state.js'
import {
  FloatingHoverPill,
  SplitAddMenuButton,
  SplitModalAzRail,
  SplitModalFrame,
  SplitModalSearchInput,
  SplitModalWinControls,
  SplitRowMoreMenu,
  groupItemsByInitial,
} from './split-modal-shell.js'
import { UiBadge, UiButton, UiEmptyState, UiSegmented } from './ui-primitives.js'
import { UiSelectMenu, type UiSelectOption } from './ui-select-menu.js'
import { InfoHelpButton, Sheet, UiIcon, useCompactMobile } from './ui-shared.js'
import { MOBILE_BACK_PRIORITY, useMobileBackHandler } from './mobile-back-nav.js'
import {
  HeaderFieldInsertMenu,
  ToolbarSelect,
  clearRecentColors,
  formatHexWithRgbTitle,
  parseColorInputToHex,
  recordRecentColor,
  useRecentColors,
  type FormVarMenuField,
} from './unified-toolbar.js'
import { DOC_PAGE_SAMPLE, DOC_PX_PER_CM, DocPagePreview, notifyFormatChanged } from './doc-render.js'
import {
  diffFormatOverrides,
  FORMAT_SECTION_KEYS,
  FORMAT_SECTION_LABELS,
  hasUnsavedFormatChanges,
  resolveEffectiveFormat,
  type FormatSectionKey,
} from '../formatmerge.js'
import {
  buildProjectSavePayload,
  renderProjectLeftSidebar,
  renderProjectResetBanner,
  renderSaveAsGlobalPanel,
  resolveProjectDraftPreview,
  type ProjectFormatApiResponse,
} from './format-manager-project.js'
import { formatWordFontSizeLabel, WORD_CN_FONT_OPTIONS, WORD_FONT_SIZE_OPTIONS, WORD_WEST_FONT_OPTIONS } from './editor-shortcuts.js'
import type { DocFormatCaption, DocFormatMeta, DocFormatRecord } from '../formatlib.js'
import type {
  OoxmlTableOfFiguresStyle,
  OoxmlTocFooterStyle,
  OoxmlTocLevelStyle,
  OoxmlTocPageNumberStyle,
  PageNumberFormat,
  TextAlign,
  TocTabLeader,
} from '../ooxml.js'

const CN_FONTS: readonly string[] = WORD_CN_FONT_OPTIONS
const WEST_FONTS: readonly string[] = WORD_WEST_FONT_OPTIONS
const WORD_SIZES: ReadonlyArray<{ label: string; pt: number }> = WORD_FONT_SIZE_OPTIONS

const TABLE_STYLE_LABEL: Record<string, string> = {
  doubleOuter: '外双内单',
  grid: '全网格',
  threeLine: '三线表',
  borderless: '无边框',
}

const HEADING_NUM_LABEL: Record<string, string> = {
  chapter: '章编号',
  numeric: '全数字',
  official: '公文编号',
  chapterMixed: '章混合',
  chapterNumeric: '章数字',
  none: '无编号',
}

const MARGIN_PRESETS: Array<{ label: string; margins: { top: number; bottom: number; left: number; right: number } }> = [
  { label: '常规 2.54/3.17', margins: { top: 2.54, bottom: 2.54, left: 3.17, right: 3.17 } },
  { label: '窄 1.27', margins: { top: 1.27, bottom: 1.27, left: 1.27, right: 1.27 } },
  { label: '适中 2.54/1.91', margins: { top: 2.54, bottom: 2.54, left: 1.91, right: 1.91 } },
  { label: '公文 3.7/3.5/2.8/2.6', margins: { top: 3.7, bottom: 3.5, left: 2.8, right: 2.6 } },
]

const GROUPS: Array<{ id: string; sec: FormatSectionKey; label: string; shortLabel: string }> = [
  { id: 'grp-page', sec: 'page', label: '基础与页面', shortLabel: '基础' },
  { id: 'grp-body', sec: 'body', label: '正文', shortLabel: '正文' },
  { id: 'grp-headings', sec: 'headings', label: '标题', shortLabel: '标题' },
  { id: 'grp-table', sec: 'table', label: '表格', shortLabel: '表格' },
  { id: 'grp-media', sec: 'media', label: '图片与标注', shortLabel: '图片' },
  { id: 'grp-hf', sec: 'hf', label: '页眉页脚', shortLabel: '页眉页脚' },
  { id: 'grp-toc', sec: 'toc', label: '目录', shortLabel: '目录' },
]

/** 统一自绘下拉选择辅助（全部 33 处格式排版属性均复用 UiSelectMenu，选项数 > 8 自动开启检索） */
function renderFmtSelect(opts: {
  ariaLabel: string
  value: string
  options: readonly UiSelectOption[]
  onChange: (value: string) => void
  disabled?: boolean
  searchable?: boolean
  align?: 'left' | 'right'
  menuMinWidth?: number
  className?: string
}): unknown {
  return h(UiSelectMenu, {
    ariaLabel: opts.ariaLabel,
    value: opts.value,
    options: opts.options,
    onChange: opts.onChange,
    disabled: opts.disabled,
    block: true,
    searchable: opts.searchable ?? opts.options.length > 8,
    className: 'sw-fmt-uisel' + (opts.className != null && opts.className !== '' ? ' ' + opts.className : ''),
    align: opts.align,
    menuMinWidth: opts.menuMinWidth,
  })
}

function fontOptions(current: string, presets: readonly string[]): readonly string[] {
  return current && !presets.includes(current) ? [current, ...presets] : presets
}

function sizeOptions(current: number): ReadonlyArray<{ label: string; pt: number }> {
  return WORD_SIZES.some((s) => Math.abs(s.pt - current) < 1e-6)
    ? WORD_SIZES
    : [{ label: formatWordFontSizeLabel(current), pt: current }, ...WORD_SIZES]
}

function fileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '')
    reader.onerror = () => reject(new Error('读取 Word 文件失败'))
    reader.readAsDataURL(file)
  })
}

function sectionSummaryText(sec: FormatSectionKey, base: DocFormatRecord): string {
  switch (sec) {
    case 'page':
      return `${base.page.size} ${base.page.orientation === 'landscape' ? '横向' : '纵向'} · 边距 ${base.page.margins.top}/${base.page.margins.left}cm`
    case 'body':
      return `${base.body.font} ${base.body.size}pt · ${base.body.lineSpacingRule === 'exact' ? `固定 ${base.body.lineSpacing ?? 20}pt` : `${base.body.lineSpacing ?? 1.5}倍行距`}`
    case 'headings': {
      const h1 = base.headings[0]
      return `${HEADING_NUM_LABEL[base.headingNumbering] ?? base.headingNumbering}${h1 ? ` · H1 ${h1.font} ${h1.size}pt` : ''}`
    }
    case 'table':
      return `${TABLE_STYLE_LABEL[base.table.style] ?? base.table.style} · ${base.table.font ?? '宋体'} ${base.table.size ?? 10.5}pt`
    case 'media':
      return `图宽 ${base.image.widthPct ?? 85}% · 图注 ${base.figureCaption.font ?? '黑体'} ${base.figureCaption.size ?? 10.5}pt`
    case 'hf': {
      const tocPnLabel = base.toc.pageNumber === 'none'
        ? '目录无页码'
        : base.toc.pageNumber === 'upperRoman'
          ? '目录大写罗马'
          : base.toc.pageNumber === 'decimal'
            ? '目录阿拉伯数字'
            : '目录小写罗马'
      return `${base.header.enabled !== false ? '含页眉' : '无页眉'} · ${base.footer.pageNumber !== false ? '含页码' : '无页码'} · ${tocPnLabel}`
    }
    case 'toc':
      return base.toc.enabled !== false ? `生成 1–${base.toc.maxLevel ?? 3} 级目录` : '不生成目录'
  }
}

function listRowSubtitle(it: DocFormatMeta): string {
  const tbl = TABLE_STYLE_LABEL[it.tableStyle] ?? it.tableStyle
  if (it.isDefault) {
    return `全局兜底基线 · ${it.pageSize} · ${tbl}`
  }
  if (Array.isArray(it.overrides)) {
    if (it.overrides.length === 0) return '沿用默认'
    const names = it.overrides.slice(0, 2).map((k) => FORMAT_SECTION_LABELS[k] ?? k).join('、')
    return `自定义 ${it.overrides.length} 项 · ${names}${it.overrides.length > 2 ? '…' : ''}`
  }
  return `全量配置 · ${it.pageSize} · ${tbl}`
}

interface ExtractedDocxDraft {
  fileName: string
  name: string
  format: Omit<DocFormatRecord, 'id' | 'createdAt' | 'updatedAt'>
  summary: string[]
  overrides: FormatSectionKey[]
}

const FMT_MID_WIDTH_KEY = 'sw-fmt-mid-width'
const FMT_FULLSCREEN_KEY = 'sw-fmt-fullscreen'
const FMT_MID_MIN = 360
const FMT_PREV_MIN = 180
const FMT_DRAG_W = 6
const FMT_ZOOM_MIN = 0.25
const FMT_ZOOM_MAX = 1.5
const FMT_ZOOM_STEP = 0.1

/** 将拖拽/持久化的中栏宽度夹紧在安全边界内（中栏 >= 360px、右栏 >= 180px） */
export function clampFormatMidWidth(rawWidth: number, bodyWidth: number, leftWidth: number): number {
  const maxMid = Math.max(FMT_MID_MIN, Math.floor(bodyWidth - leftWidth - FMT_DRAG_W - FMT_PREV_MIN))
  return Math.round(Math.max(FMT_MID_MIN, Math.min(maxMid, rawWidth)))
}

/** 根据各分区相对滚动容器顶部的偏移与触底状态，计算当前应高亮的顶部锚点分组 ID */
export function pickActiveFormatGroup(
  items: ReadonlyArray<{ id: string; top: number }>,
  opts?: { scrollTop?: number; scrollHeight?: number; clientHeight?: number; anchorOffset?: number; bottomThreshold?: number },
): string {
  if (items.length === 0) return ''
  const scrollTop = opts?.scrollTop
  const scrollHeight = opts?.scrollHeight
  const clientHeight = opts?.clientHeight
  const bottomThreshold = opts?.bottomThreshold ?? 16
  if (
    typeof scrollTop === 'number'
    && typeof scrollHeight === 'number'
    && typeof clientHeight === 'number'
    && Number.isFinite(scrollTop)
    && Number.isFinite(scrollHeight)
    && Number.isFinite(clientHeight)
    && scrollHeight > clientHeight + 2
    && scrollTop + clientHeight >= scrollHeight - bottomThreshold
  ) {
    return items[items.length - 1].id
  }
  const threshold = opts?.anchorOffset ?? 48
  let current = items[0].id
  for (const item of items) {
    if (Number.isFinite(item.top) && item.top <= threshold) {
      current = item.id
    }
  }
  return current
}

export function FormatLibraryModal(props: {
  onClose: () => void
  projectDir?: string
  mode?: 'library' | 'project'
  projectName?: string
}) {
  const isMobile = useCompactMobile(768)
  const canProjectMode = Boolean(props.projectDir)
  const [editorMode, setEditorMode] = useState<'library' | 'project'>(() =>
    props.mode === 'project' && canProjectMode ? 'project' : 'library',
  )
  const isProjectMode = editorMode === 'project' && canProjectMode
  const [projectBaseFormat, setProjectBaseFormat] = useState<DocFormatRecord | null>(null)
  const [saveGlobalOpen, setSaveGlobalOpen] = useState(false)
  const [saveGlobalName, setSaveGlobalName] = useState('')
  const [resetProjectConfirm, setResetProjectConfirm] = useState(false)
  const [isFullscreen, setIsFullscreen] = useState<boolean>(() => {
    try {
      return typeof localStorage !== 'undefined' && localStorage.getItem(FMT_FULLSCREEN_KEY) === '1'
    } catch {
      return false
    }
  })
  const toggleFullscreen = (): void => {
    setIsFullscreen((prev) => {
      const next = !prev
      try {
        if (typeof localStorage !== 'undefined') localStorage.setItem(FMT_FULLSCREEN_KEY, next ? '1' : '0')
      } catch { /* ignore */ }
      return next
    })
  }
  const headerInputRef = useRef<HTMLInputElement | null>(null)
  const headerSelRef = useRef<{ start: number; end: number } | null>(null)
  const [headerFormFields, setHeaderFormFields] = useState<FormVarMenuField[]>([])
  useEffect(() => {
    let alive = true
    const url = props.projectDir
      ? API + '/cover/form-catalog?dialog=' + encodeURIComponent(props.projectDir)
      : API + '/cover/form-catalog'
    void apiGet<{ ok?: boolean; fields?: FormVarMenuField[] }>(url).then((res) => {
      if (alive && res.ok === true && Array.isArray(res.fields)) setHeaderFormFields(res.fields)
    }).catch(() => { /* 忽略表单目录读取异常 */ })
    return () => { alive = false }
  }, [props.projectDir])
  const [mobileTab, setMobileTab] = useState<'list' | 'params' | 'preview'>(() =>
    props.mode === 'project' && Boolean(props.projectDir) ? 'params' : 'list',
  )
  useMobileBackHandler(isMobile && mobileTab !== 'list', () => setMobileTab('list'), '返回格式列表', MOBILE_BACK_PRIORITY.MODAL_PANE)
  const [items, setItems] = useState<DocFormatMeta[]>([])
  const [defaultId, setDefaultId] = useState<string>('')
  const [defaultFormat, setDefaultFormat] = useState<DocFormatRecord | null>(null)
  const [selectedId, setSelectedId] = useState<string>('')
  const [draft, setDraft] = useState<DocFormatRecord | null>(null)
  const [baselineDraft, setBaselineDraft] = useState<DocFormatRecord | null>(null)
  const [showAllHeadings, setShowAllHeadings] = useState(false)
  const [expandedHeadings, setExpandedHeadings] = useState<Record<number, boolean>>({})
  const [tocStylesOpen, setTocStylesOpen] = useState(false)
  const [activeGroup, setActiveGroup] = useState('grp-page')
  const [zoom, setZoom] = useState<'auto' | number>('auto')
  const bodyRef = useRef<HTMLDivElement | null>(null)
  const leftRef = useRef<HTMLDivElement | null>(null)
  const midRef = useRef<HTMLDivElement | null>(null)
  const prevRef = useRef<HTMLDivElement | null>(null)
  const prevWrapRef = useRef<HTMLDivElement | null>(null)
  const headerBgPickerRef = useRef<string>('#D9E2F3')
  const headerBgDirtyRef = useRef<string | null>(null)
  const recentColors = useRecentColors()
  const [paneWidth, setPaneWidth] = useState(0)
  const [bodyWidth, setBodyWidth] = useState(0)
  const [customMidW, setCustomMidW] = useState<number | null>(() => {
    try {
      const raw = localStorage.getItem(FMT_MID_WIDTH_KEY)
      const n = raw != null ? Number(raw) : NaN
      return Number.isFinite(n) && n >= FMT_MID_MIN ? Math.round(n) : null
    } catch {
      return null
    }
  })
  const [draggingSplit, setDraggingSplit] = useState(false)
  const [renamingId, setRenamingId] = useState('')
  const [renameVal, setRenameVal] = useState('')
  /** 内联新建 / Word 提取面板（彻底取代嵌套 Sheet） */
  const [creatorOpen, setCreatorOpen] = useState(false)
  const [creatorTab, setCreatorTab] = useState<'new' | 'docx'>('new')
  const [createName, setCreateName] = useState('自定义格式')
  const [createMode, setCreateMode] = useState<'inherit' | 'copy'>('inherit')
  const [copySourceId, setCopySourceId] = useState('')
  const [docxBusy, setDocxBusy] = useState(false)
  const [docxDraft, setDocxDraft] = useState<ExtractedDocxDraft | null>(null)
  const [docxErr, setDocxErr] = useState('')
  const [deleteTarget, setDeleteTarget] = useState<{ id: string; name: string } | null>(null)
  const [pendingAction, setPendingAction] = useState<(() => void) | null>(null)
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState<{ tone: 'ok' | 'err' | 'info'; text: string } | null>(null)
  const isEditingDefault = !isProjectMode && draft != null && draft.id === defaultId
  const dirty = useMemo<boolean>(() => hasUnsavedFormatChanges({
    draft,
    baseline: baselineDraft,
    isProjectMode,
    projectBaseFormat,
    defaultFormat,
    isEditingDefault,
  }), [draft, baselineDraft, isProjectMode, projectBaseFormat, defaultFormat, isEditingDefault])
  useEffect(() => {
    if (!dirty && pendingAction != null) setPendingAction(null)
  }, [dirty, pendingAction])
  const [listSearch, setListSearch] = useState('')
  const [rowMenuId, setRowMenuId] = useState('')
  const [rowDelConfirmId, setRowDelConfirmId] = useState('')
  const [activeAzLetter, setActiveAzLetter] = useState('')
  const [azHudLetter, setAzHudLetter] = useState('')
  const listScrollRef = useRef<HTMLDivElement | null>(null)
  const azHudTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const itemReqSeqRef = useRef(0)
  const listReqSeqRef = useRef(0)
  const selectedIdRef = useRef(selectedId)
  selectedIdRef.current = selectedId
  const formScrollRef = useRef<HTMLDivElement | null>(null)
  const anchorBarRef = useRef<HTMLDivElement | null>(null)
  const anchorLockUntilRef = useRef<number>(0)
  const scrollSyncRafRef = useRef<number>(0)
  useEffect(() => () => {
    if (scrollSyncRafRef.current && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(scrollSyncRafRef.current)
      scrollSyncRafRef.current = 0
    }
  }, [])
  useEffect(() => {
    setActiveGroup('grp-page')
    if (formScrollRef.current != null) formScrollRef.current.scrollTop = 0
  }, [selectedId, editorMode])
  useEffect(() => {
    const bar = anchorBarRef.current
    if (bar == null) return
    const btn = bar.querySelector<HTMLElement>('.sw-fmt-anchor-btn.on')
    if (btn == null) return
    const bLeft = btn.offsetLeft
    const bRight = bLeft + btn.offsetWidth
    const vLeft = bar.scrollLeft
    const vRight = vLeft + bar.clientWidth
    if (bLeft < vLeft + 12) {
      bar.scrollLeft = Math.max(0, bLeft - 12)
    } else if (bRight > vRight - 12) {
      bar.scrollLeft = Math.max(0, bRight - bar.clientWidth + 12)
    }
  }, [activeGroup, mobileTab, isMobile])
  const draftEditVerRef = useRef(0)
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      itemReqSeqRef.current += 1
      listReqSeqRef.current += 1
      if (azHudTimerRef.current != null) clearTimeout(azHudTimerRef.current)
    }
  }, [])

  const setMsg = (text: string, tone: 'ok' | 'err' | 'info' = 'ok'): void => {
    setFeedback(text ? { tone, text } : null)
  }

  async function loadItem(id: string, curDefaultId?: string) {
    const seq = ++itemReqSeqRef.current
    selectedIdRef.current = id
    setSelectedId(id)
    if (!id) {
      if (mountedRef.current) {
        setDraft(null)
        setBaselineDraft(null)
      }
      return
    }
    try {
      const r = await apiGet<{ ok: boolean; item: DocFormatRecord; defaultId?: string }>(
        API + `/formats/item?id=${encodeURIComponent(id)}`,
      )
      if (!isLatestRequest({ mounted: mountedRef.current, latestSeq: itemReqSeqRef.current, currentId: selectedIdRef.current }, seq, id)) {
        return
      }
      setDraft(r.item)
      setBaselineDraft(r.item)
      const defId = r.defaultId || curDefaultId || defaultId
      if (defId && r.item.id === defId) setDefaultFormat(r.item)
    } catch (e) {
      if (!isLatestRequest({ mounted: mountedRef.current, latestSeq: itemReqSeqRef.current, currentId: selectedIdRef.current }, seq, id)) {
        return
      }
      setMsg('加载格式详情失败：' + (e instanceof Error ? e.message : String(e)), 'err')
    }
  }

  async function loadDefaultRecord(defId: string) {
    if (!defId) return
    try {
      const r = await apiGet<{ ok: boolean; item: DocFormatRecord }>(
        API + `/formats/item?id=${encodeURIComponent(defId)}`,
      )
      if (mountedRef.current) setDefaultFormat(r.item)
    } catch { /* ignore */ }
  }

  async function loadList(pickId?: string) {
    const listSeq = ++listReqSeqRef.current
    const itemSeqAtStart = itemReqSeqRef.current
    try {
      const r = await apiGet<{ ok: boolean; defaultId?: string; items: DocFormatMeta[] }>(API + '/formats')
      if (!isLatestRequest({ mounted: mountedRef.current, latestSeq: listReqSeqRef.current }, listSeq)) {
        return
      }
      const list = Array.isArray(r.items) ? r.items : []
      const defId = typeof r.defaultId === 'string' && r.defaultId !== ''
        ? r.defaultId
        : (list.find((x) => x.isDefault)?.id ?? list[0]?.id ?? '')
      setItems(list)
      setDefaultId(defId)
      if (!copySourceId && defId) setCopySourceId(defId)
      if (!pickId && itemReqSeqRef.current !== itemSeqAtStart) {
        if (defId) void loadDefaultRecord(defId)
        return
      }
      const curSel = selectedIdRef.current
      const target = (pickId && list.some((x) => x.id === pickId) ? pickId : '')
        || (curSel && list.some((x) => x.id === curSel) ? curSel : '')
        || defId
        || list[0]?.id
        || ''
      if (defId && defId !== target) void loadDefaultRecord(defId)
      if (target) await loadItem(target, defId)
      else {
        itemReqSeqRef.current += 1
        selectedIdRef.current = ''
        setSelectedId('')
        setDraft(null)
        setBaselineDraft(null)
      }
    } catch (e) {
      if (!isLatestRequest({ mounted: mountedRef.current, latestSeq: listReqSeqRef.current }, listSeq)) {
        return
      }
      setMsg('加载格式列表失败：' + (e instanceof Error ? e.message : String(e)), 'err')
    }
  }

  async function loadProjectFormat() {
    if (!props.projectDir) return
    const listSeq = ++listReqSeqRef.current
    const itemSeq = ++itemReqSeqRef.current
    try {
      const [listRes, projRes] = await Promise.all([
        apiGet<{ ok: boolean; defaultId?: string; items: DocFormatMeta[] }>(API + '/formats'),
        apiGet<ProjectFormatApiResponse>(API + '/assemble/format?dialog=' + encodeURIComponent(props.projectDir)),
      ])
      if (!isLatestRequest({ mounted: mountedRef.current, latestSeq: listReqSeqRef.current }, listSeq)) {
        return
      }
      if (!isLatestRequest({ mounted: mountedRef.current, latestSeq: itemReqSeqRef.current }, itemSeq)) {
        return
      }
      const list = Array.isArray(listRes.items) ? listRes.items : []
      const defId = typeof listRes.defaultId === 'string' && listRes.defaultId !== ''
        ? listRes.defaultId
        : (list.find((x) => x.isDefault)?.id ?? list[0]?.id ?? '')
      setItems(list)
      setDefaultId(defId)
      if (defId) void loadDefaultRecord(defId)
      if (projRes.ok === true && projRes.effectiveFormat != null) {
        const base = projRes.baseFormat ?? projRes.effectiveFormat
        const customSecs = Array.isArray(projRes.customSections) ? projRes.customSections : []
        const nextDraft: DocFormatRecord = { ...projRes.effectiveFormat, overrides: [...customSecs] }
        setProjectBaseFormat(base)
        selectedIdRef.current = base.id
        setSelectedId(base.id)
        setDraft(nextDraft)
        setBaselineDraft(nextDraft)
      } else {
        setMsg('加载本项目排版格式失败：' + String(projRes.error ?? '未知错误'), 'err')
      }
    } catch (e) {
      if (!isLatestRequest({ mounted: mountedRef.current, latestSeq: itemReqSeqRef.current }, itemSeq)) {
        return
      }
      setMsg('加载本项目排版格式失败：' + (e instanceof Error ? e.message : String(e)), 'err')
    }
  }

  useEffect(() => {
    if (isProjectMode) void loadProjectFormat()
    else void loadList()
  }, [isProjectMode, props.projectDir])
  const fmtLiveRef = useRef({ dirty: false, busy: false, selectedId: '', isProjectMode: false })
  fmtLiveRef.current = { dirty, busy, selectedId, isProjectMode }
  useEffect(() => {
    if (typeof window === 'undefined') return
    const onMutated = (): void => {
      if (fmtLiveRef.current.dirty || fmtLiveRef.current.busy) return
      if (fmtLiveRef.current.isProjectMode) void loadProjectFormat()
      else void loadList(fmtLiveRef.current.selectedId)
    }
    window.addEventListener(SW_LIBRARY_MUTATED_EVENT, onMutated)
    return () => window.removeEventListener(SW_LIBRARY_MUTATED_EVENT, onMutated)
  }, [])

  useEffect(() => {
    const el = prevRef.current
    if (el == null) return
    const measure = () => {
      const w = el.clientWidth
      if (w > 0) setPaneWidth((prev) => (prev === w ? prev : w))
    }
    measure()
    const rafId = typeof requestAnimationFrame === 'function' ? requestAnimationFrame(measure) : 0
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', measure)
      return () => {
        if (rafId !== 0 && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId)
        window.removeEventListener('resize', measure)
      }
    }
    const ro = new ResizeObserver(() => measure())
    ro.observe(el)
    return () => {
      if (rafId !== 0 && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId)
      ro.disconnect()
    }
  }, [isMobile, mobileTab])

  useEffect(() => {
    const el = bodyRef.current
    if (el == null) return
    const measure = () => {
      const w = el.clientWidth
      if (w > 0) setBodyWidth((prev) => (prev === w ? prev : w))
    }
    measure()
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', measure)
      return () => window.removeEventListener('resize', measure)
    }
    const ro = new ResizeObserver(() => measure())
    ro.observe(el)
    return () => ro.disconnect()
  }, [isMobile])

  function guardUnsaved(action: () => void) {
    if (!dirty) {
      action()
      return
    }
    setPendingAction(() => action)
  }

  function handleClose() {
    guardUnsaved(() => props.onClose())
  }

  const effectiveDraft = useMemo<DocFormatRecord | null>(() => {
    if (draft == null) return null
    if (isProjectMode) return resolveProjectDraftPreview(draft, projectBaseFormat)
    if (defaultFormat == null || isEditingDefault) return draft
    return resolveEffectiveFormat(draft, defaultFormat)
  }, [draft, defaultFormat, isEditingDefault, isProjectMode, projectBaseFormat])
  const activeProjectCustomSections = useMemo<FormatSectionKey[]>(() => {
    if (!isProjectMode || effectiveDraft == null || projectBaseFormat == null) return []
    return diffFormatOverrides(effectiveDraft, projectBaseFormat)
  }, [isProjectMode, effectiveDraft, projectBaseFormat])
  const activeGlobalDiffSections = useMemo<FormatSectionKey[]>(() => {
    if (isProjectMode || isEditingDefault || effectiveDraft == null || defaultFormat == null) return []
    return diffFormatOverrides(effectiveDraft, defaultFormat)
  }, [isProjectMode, isEditingDefault, effectiveDraft, defaultFormat])

  const isSectionOverridden = (sec: FormatSectionKey): boolean => {
    if (draft == null) return false
    if (isEditingDefault || draft.overrides == null) return true
    return draft.overrides.includes(sec)
  }

  const isSectionEffectivelyCustomized = (sec: FormatSectionKey): boolean => {
    if (draft == null || isEditingDefault) return false
    if (isProjectMode) return activeProjectCustomSections.includes(sec)
    if (defaultFormat != null && effectiveDraft != null) {
      const persistedOvr = baselineDraft != null
        && (baselineDraft.overrides == null || baselineDraft.overrides.includes(sec))
      return activeGlobalDiffSections.includes(sec) || (persistedOvr && isSectionOverridden(sec))
    }
    return isSectionOverridden(sec)
  }

  function patchDraft(updater: (prev: DocFormatRecord) => DocFormatRecord) {
    draftEditVerRef.current += 1
    setDraft((prev) => (prev ? updater(prev) : prev))
  }

  function enableSectionOverride(sec: FormatSectionKey) {
    if (draft == null) return
    const eff = effectiveDraft ?? draft
    patchDraft((p) => {
      const nextOverrides = p.overrides == null
        ? undefined
        : FORMAT_SECTION_KEYS.filter((k) => k === sec || p.overrides!.includes(k))
      let basePatch: Partial<DocFormatRecord>
      if (sec === 'page') {
        basePatch = { page: { ...eff.page, margins: { ...eff.page.margins } } }
      } else if (sec === 'body') {
        basePatch = { body: { ...eff.body } }
      } else if (sec === 'headings') {
        basePatch = { headings: eff.headings.map((x) => ({ ...x })), headingNumbering: eff.headingNumbering }
      } else if (sec === 'table') {
        basePatch = { table: { ...eff.table } }
      } else if (sec === 'media') {
        basePatch = {
          image: { ...eff.image, ...(eff.image.pageRules ? { pageRules: eff.image.pageRules.map((r) => ({ ...r })) } : {}) },
          figureCaption: { ...eff.figureCaption },
          tableCaption: { ...eff.tableCaption },
        }
      } else if (sec === 'hf') {
        const nextToc: DocFormatRecord['toc'] = { ...p.toc }
        if (eff.toc.pageNumber !== undefined) nextToc.pageNumber = eff.toc.pageNumber
        else delete nextToc.pageNumber
        if (eff.toc.pageNumberStart !== undefined) nextToc.pageNumberStart = eff.toc.pageNumberStart
        else delete nextToc.pageNumberStart
        if (eff.toc.footer !== undefined) nextToc.footer = { ...eff.toc.footer }
        else delete nextToc.footer
        basePatch = { header: { ...eff.header }, footer: { ...eff.footer }, toc: nextToc }
      } else {
        const nextToc: DocFormatRecord['toc'] = {
          ...eff.toc,
          ...(eff.toc.footer != null ? { footer: { ...eff.toc.footer } } : {}),
          ...(eff.toc.styles != null
            ? {
              styles: {
                ...(eff.toc.styles.heading != null ? { heading: { ...eff.toc.styles.heading } } : {}),
                ...(Array.isArray(eff.toc.styles.levels) ? { levels: eff.toc.styles.levels.map((l) => ({ ...l })) } : {}),
                ...(eff.toc.styles.figureTable != null ? { figureTable: { ...eff.toc.styles.figureTable } } : {}),
                ...(eff.toc.styles.pageNumber != null ? { pageNumber: { ...eff.toc.styles.pageNumber } } : {}),
              },
            }
            : {}),
        }
        basePatch = { toc: nextToc }
      }
      return { ...p, ...basePatch, ...(nextOverrides !== undefined ? { overrides: nextOverrides } : {}) }
    })
  }

  function resetSectionOverride(sec: FormatSectionKey) {
    if (draft == null || isEditingDefault) return
    patchDraft((p) => {
      const curList = p.overrides == null ? [...FORMAT_SECTION_KEYS] : p.overrides
      const nextOverrides = curList.filter((k) => k !== sec)
      return { ...p, overrides: nextOverrides }
    })
  }

  async function onCreateSubmit() {
    const name = createName.trim()
    if (!name) {
      setMsg('请输入格式名称', 'err')
      return
    }
    setBusy(true)
    try {
      const payload = createMode === 'copy' && copySourceId
        ? { duplicateFrom: copySourceId, name }
        : { name, overrides: [] as FormatSectionKey[] }
      const r = await apiPost<{ ok: boolean; item: DocFormatRecord }>(API + '/formats', payload)
      setCreatorOpen(false)
      await loadList(r.item.id)
      setMsg(
        createMode === 'copy'
          ? `已创建副本「${r.item.name}」`
          : `已新建自定义格式「${r.item.name}」（默认沿用全局样式，按需开启覆写）`,
        'ok',
      )
      notifyFormatChanged()
    } catch (e) {
      setMsg('创建失败：' + (e instanceof Error ? e.message : String(e)), 'err')
    } finally {
      setBusy(false)
    }
  }

  async function onDuplicateItem(it: DocFormatMeta) {
    setBusy(true)
    try {
      const r = await apiPost<{ ok: boolean; item: DocFormatRecord }>(API + '/formats', {
        duplicateFrom: it.id,
        name: `${it.name}（副本）`,
      })
      await loadList(r.item.id)
      setMsg(`已另存副本「${r.item.name}」`, 'ok')
      notifyFormatChanged()
    } catch (e) {
      setMsg('复制失败：' + (e instanceof Error ? e.message : String(e)), 'err')
    } finally {
      setBusy(false)
    }
  }

  async function onSetDefault(it: DocFormatMeta) {
    setBusy(true)
    try {
      const r = await apiPost<{ ok: boolean; defaultId: string; item: DocFormatRecord; items: DocFormatMeta[] }>(
        API + '/formats/set-default',
        { id: it.id },
      )
      setDefaultId(r.defaultId)
      setDefaultFormat(r.item)
      setItems(r.items)
      if (draft?.id === r.item.id) {
        setDraft(r.item)
        setBaselineDraft(r.item)
      }
      setMsg(`已将「${r.item.name}」设为全局默认样式`, 'ok')
      notifyFormatChanged()
    } catch (e) {
      setMsg('设为默认失败：' + (e instanceof Error ? e.message : String(e)), 'err')
    } finally {
      setBusy(false)
    }
  }

  async function onRenameSubmit(id: string) {
    const name = renameVal.trim()
    setRenamingId('')
    if (!name) return
    setBusy(true)
    try {
      const r = await apiPost<{ ok: boolean; item: DocFormatRecord }>(API + '/formats/update', { id, name })
      if (draft?.id === id) {
        setDraft((p) => (p ? { ...p, name: r.item.name } : p))
        setBaselineDraft((p) => (p && p.id === id ? { ...p, name: r.item.name } : p))
      }
      if (defaultFormat?.id === id) setDefaultFormat((p) => (p ? { ...p, name: r.item.name } : p))
      await loadList(id)
      setMsg(`已重命名为「${r.item.name}」`, 'ok')
      notifyFormatChanged()
    } catch (e) {
      setMsg('重命名失败：' + (e instanceof Error ? e.message : String(e)), 'err')
    } finally {
      setBusy(false)
    }
  }

  async function onDeleteConfirm(explicitTarget?: { id: string; name: string }) {
    const target = explicitTarget ?? deleteTarget
    if (!target) return
    setDeleteTarget(null)
    setRowMenuId('')
    setRowDelConfirmId('')
    setBusy(true)
    try {
      await apiPost(API + '/formats/delete', { id: target.id })
      await loadList(selectedId === target.id ? defaultId : selectedId)
      setMsg(`已删除格式「${target.name}」`, 'ok')
      notifyFormatChanged()
    } catch (e) {
      setMsg('删除失败：' + (e instanceof Error ? e.message : String(e)), 'err')
    } finally {
      setBusy(false)
    }
  }

  async function onSave() {
    if (!draft) return
    const savingId = draft.id
    const savingEditVer = draftEditVerRef.current
    const savingItemSeq = itemReqSeqRef.current
    if (headerBgDirtyRef.current != null) {
      recordRecentColor(headerBgDirtyRef.current)
      headerBgDirtyRef.current = null
    } else {
      const savedBg = parseColorInputToHex(draft.table.headerBg ?? '')
      if (savedBg != null) recordRecentColor(savedBg)
    }
    setBusy(true)
    try {
      if (isProjectMode && props.projectDir && projectBaseFormat != null) {
        const effToSave = effectiveDraft ?? draft
        const payload = buildProjectSavePayload(props.projectDir, effToSave, projectBaseFormat)
        const r = await apiPost<ProjectFormatApiResponse>(API + '/assemble/format', payload)
        if (!mountedRef.current) return
        if (r.ok !== true || r.effectiveFormat == null) {
          setMsg('保存本项目格式失败：' + String(r.error ?? '未知错误'), 'err')
          return
        }
        const nextBase = r.baseFormat ?? projectBaseFormat
        const nextCustomSecs = Array.isArray(r.customSections) ? r.customSections : []
        const commit = shouldCommitSaveResult({
          mounted: mountedRef.current,
          savingId,
          currentId: selectedIdRef.current,
          savedEditVer: savingEditVer,
          currentEditVer: draftEditVerRef.current,
        })
        if (commit.canApplyMeta && itemReqSeqRef.current === savingItemSeq) {
          setProjectBaseFormat(nextBase)
          const savedDraft: DocFormatRecord = { ...r.effectiveFormat, overrides: [...nextCustomSecs] }
          if (commit.canOverwriteDraft) {
            setDraft(savedDraft)
            setBaselineDraft(savedDraft)
          } else {
            setBaselineDraft(savedDraft)
          }
        }
        setMsg(
          nextCustomSecs.length > 0
            ? `已保存本项目专属格式（定制 ${nextCustomSecs.length} 项，仅影响本项目）`
            : `已保存本项目格式（当前与基准《${nextBase.name}》一致）`,
          'ok',
        )
        notifyFormatChanged(props.projectDir)
        return
      }
      let draftToSave: DocFormatRecord = draft
      if (!isEditingDefault && draft.overrides != null && defaultFormat != null) {
        const eff = effectiveDraft ?? draft
        const diffSecs = new Set<FormatSectionKey>(diffFormatOverrides(eff, defaultFormat))
        const baseOvr = baselineDraft == null
          ? new Set<FormatSectionKey>()
          : (baselineDraft.overrides == null
            ? new Set<FormatSectionKey>(FORMAT_SECTION_KEYS)
            : new Set<FormatSectionKey>(baselineDraft.overrides))
        const cleanedOverrides = draft.overrides.filter((sec) => baseOvr.has(sec) || diffSecs.has(sec))
        if (cleanedOverrides.length !== draft.overrides.length) {
          draftToSave = { ...draft, overrides: cleanedOverrides }
        }
      }
      const r = await apiPost<{ ok: boolean; item: DocFormatRecord }>(API + '/formats/update', draftToSave)
      if (!mountedRef.current) return
      if (r.item.id === defaultId) setDefaultFormat(r.item)
      const commit = shouldCommitSaveResult({
        mounted: mountedRef.current,
        savingId,
        currentId: selectedIdRef.current,
        savedEditVer: savingEditVer,
        currentEditVer: draftEditVerRef.current,
      })
      if (commit.canOverwriteDraft && itemReqSeqRef.current === savingItemSeq) {
        setDraft(r.item)
        setBaselineDraft(r.item)
        await loadList(r.item.id)
      } else if (commit.canApplyMeta && itemReqSeqRef.current === savingItemSeq) {
        setBaselineDraft(r.item)
      }
      setMsg(`已保存「${r.item.name}」`, 'ok')
      // 三处预览共用同一份生效格式：保存后广播，节点正文/合稿预览不用刷新页面也能重拉
      notifyFormatChanged()
    } catch (e) {
      if (mountedRef.current) {
        setMsg('保存失败：' + (e instanceof Error ? e.message : String(e)), 'err')
      }
    } finally {
      if (mountedRef.current) {
        setBusy(false)
      }
    }
  }

  async function onSwitchProjectBase(nextFormatId: string) {
    if (!props.projectDir || !nextFormatId || busy) return
    const itemSeq = ++itemReqSeqRef.current
    setBusy(true)
    try {
      const r = await apiPost<ProjectFormatApiResponse>(API + '/assemble/format', {
        dialog: props.projectDir,
        formatId: nextFormatId,
      })
      if (!isLatestRequest({ mounted: mountedRef.current, latestSeq: itemReqSeqRef.current }, itemSeq)) {
        return
      }
      if (r.ok !== true || r.effectiveFormat == null) {
        setMsg('切换基准格式失败：' + String(r.error ?? '未知错误'), 'err')
        return
      }
      const nextBase = r.baseFormat ?? r.effectiveFormat
      const nextCustomSecs = Array.isArray(r.customSections) ? r.customSections : []
      const nextDraft: DocFormatRecord = { ...r.effectiveFormat, overrides: [...nextCustomSecs] }
      setProjectBaseFormat(nextBase)
      selectedIdRef.current = nextBase.id
      setSelectedId(nextBase.id)
      setDraft(nextDraft)
      setBaselineDraft(nextDraft)
      setResetProjectConfirm(false)
      setMsg(`已切换本项目基准格式为《${nextBase.name}》`, 'ok')
      notifyFormatChanged(props.projectDir)
    } catch (e) {
      if (mountedRef.current) {
        setMsg('切换基准格式失败：' + (e instanceof Error ? e.message : String(e)), 'err')
      }
    } finally {
      if (mountedRef.current) {
        setBusy(false)
      }
    }
  }

  async function onConfirmResetProjectOverrides() {
    if (!props.projectDir || busy) return
    setResetProjectConfirm(false)
    setBusy(true)
    try {
      const r = await apiPost<ProjectFormatApiResponse>(API + '/assemble/format', {
        dialog: props.projectDir,
        resetOverrides: true,
      })
      if (r.ok !== true || r.effectiveFormat == null) {
        setMsg('恢复继承基准失败：' + String(r.error ?? '未知错误'), 'err')
        return
      }
      const nextBase = r.baseFormat ?? r.effectiveFormat
      const nextDraft: DocFormatRecord = { ...r.effectiveFormat, overrides: [] }
      setProjectBaseFormat(nextBase)
      setDraft(nextDraft)
      setBaselineDraft(nextDraft)
      setMsg(`已恢复完全继承基准格式《${nextBase.name}》`, 'ok')
      notifyFormatChanged(props.projectDir)
    } catch (e) {
      setMsg('恢复继承基准失败：' + (e instanceof Error ? e.message : String(e)), 'err')
    } finally {
      setBusy(false)
    }
  }

  async function onSubmitSaveAsGlobal() {
    const name = saveGlobalName.trim()
    if (!name || !effectiveDraft || busy) return
    setBusy(true)
    try {
      const baseForDiff = defaultFormat ?? projectBaseFormat ?? effectiveDraft
      const nextOverrides = diffFormatOverrides(effectiveDraft, baseForDiff)
      const { id: _id, createdAt: _c, updatedAt: _u, builtin: _b, ...bodyFields } = effectiveDraft
      const r = await apiPost<{ ok: boolean; item: DocFormatRecord }>(API + '/formats', {
        ...bodyFields,
        name,
        overrides: nextOverrides,
      })
      setSaveGlobalOpen(false)
      setSaveGlobalName('')
      const listRes = await apiGet<{ ok: boolean; items: DocFormatMeta[] }>(API + '/formats')
      if (Array.isArray(listRes.items)) setItems(listRes.items)
      setMsg(`已另存为全局格式预设「${r.item.name}」（其他项目可直接选用）`, 'ok')
      notifyFormatChanged()
    } catch (e) {
      setMsg('另存为全局格式失败：' + (e instanceof Error ? e.message : String(e)), 'err')
    } finally {
      setBusy(false)
    }
  }

  async function onExtractDocxFile(file: File) {
    if (file.size > 45 * 1024 * 1024) {
      setDocxErr('文件超过 45MB 上限，请精简图片或改用较小样章')
      return
    }
    setDocxBusy(true)
    setDocxErr('')
    setDocxDraft(null)
    try {
      const dataUrl = await fileToDataUrl(file)
      const comma = dataUrl.indexOf(',')
      const base64 = comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl
      const r = await apiPost<{
        ok: boolean
        format: Omit<DocFormatRecord, 'id' | 'createdAt' | 'updatedAt'>
        summary: string[]
        overrides?: FormatSectionKey[]
      }>(API + '/formats/import-docx', { base64, fileName: file.name })
      const baseName = file.name.replace(/\.docx$/i, '').trim() || '提取自 Word'
      setDocxDraft({
        fileName: file.name,
        name: r.format.name || baseName,
        format: r.format,
        summary: Array.isArray(r.summary) ? r.summary : [],
        overrides: Array.isArray(r.overrides) ? r.overrides : [...FORMAT_SECTION_KEYS],
      })
    } catch (e) {
      setDocxErr('提取失败：' + (e instanceof Error ? e.message : String(e)))
    } finally {
      setDocxBusy(false)
    }
  }

  async function onConfirmCreateFromDocx() {
    if (!docxDraft) return
    const name = docxDraft.name.trim()
    if (!name) { setDocxErr('请输入格式名称'); return }
    setBusy(true)
    try {
      const created = await apiPost<{ ok: boolean; item: DocFormatRecord }>(API + '/formats', {
        ...docxDraft.format,
        name,
        overrides: docxDraft.overrides,
      })
      setCreatorOpen(false)
      setDocxDraft(null)
      setDocxErr('')
      await loadList(created.item.id)
      setMsg(`已从 Word 创建格式「${created.item.name}」（覆写 ${docxDraft.overrides.length} 项）`, 'ok')
      notifyFormatChanged()
    } catch (e) {
      setDocxErr('创建失败：' + (e instanceof Error ? e.message : String(e)))
    } finally {
      setBusy(false)
    }
  }

  const inputStyle = { width: '100%', height: '30px', boxSizing: 'border-box' as const }
  const labelStyle = { display: 'flex', flexDirection: 'column' as const, gap: '3px', minWidth: 0, fontSize: '12px', color: 'var(--sw-mut, #334155)' }

  const previewFormat = effectiveDraft ?? draft
  const pageWcm = previewFormat == null
    ? 21
    : (previewFormat.page.orientation === 'landscape'
      ? (previewFormat.page.size === 'A3' ? 42 : 29.7)
      : (previewFormat.page.size === 'A3' ? 29.7 : 21))
  const pageWidthPx = Math.round(pageWcm * DOC_PX_PER_CM)
  const effectiveZoom = zoom === 'auto'
    ? (paneWidth > 0 ? Math.min(1, Math.max(FMT_ZOOM_MIN, (paneWidth - 36) / pageWidthPx)) : 0.72)
    : Math.min(FMT_ZOOM_MAX, Math.max(FMT_ZOOM_MIN, zoom))

  const zoomStateRef = useRef({ zoom, effectiveZoom })
  zoomStateRef.current = { zoom, effectiveZoom }

  const stepZoom = (delta: number): void => {
    const cur = zoomStateRef.current.zoom === 'auto' ? zoomStateRef.current.effectiveZoom : zoomStateRef.current.zoom
    const next = Math.round(Math.min(FMT_ZOOM_MAX, Math.max(FMT_ZOOM_MIN, cur + delta)) * 100) / 100
    setZoom(next)
  }

  useEffect(() => {
    const el = prevWrapRef.current
    if (el == null) return
    const onWheel = (e: WheelEvent): void => {
      if (!e.ctrlKey && !e.metaKey) return
      e.preventDefault()
      stepZoom(e.deltaY < 0 ? FMT_ZOOM_STEP : -FMT_ZOOM_STEP)
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [isMobile, mobileTab])

  const clampedMidW = (() => {
    if (isMobile || customMidW == null) return null
    if (bodyWidth <= 0) return Math.max(FMT_MID_MIN, customMidW)
    const leftW = leftRef.current?.getBoundingClientRect().width ?? (bodyWidth >= 1440 ? 200 : bodyWidth >= 1024 ? 176 : 156)
    return clampFormatMidWidth(customMidW, bodyWidth, leftW)
  })()

  const onSplitPointerDown = (e: PointerEvent): void => {
    if (isMobile || e.button !== 0) return
    const bodyEl = bodyRef.current
    const midEl = midRef.current
    if (bodyEl == null || midEl == null) return
    e.preventDefault()
    const startX = e.clientX
    const startMidW = midEl.getBoundingClientRect().width
    const totalW = bodyEl.getBoundingClientRect().width
    const leftW = leftRef.current?.getBoundingClientRect().width ?? 176
    let lastW = clampFormatMidWidth(startMidW, totalW, leftW)
    setDraggingSplit(true)
    const prevUserSelect = document.body.style.userSelect
    const prevCursor = document.body.style.cursor
    document.body.style.userSelect = 'none'
    document.body.style.cursor = 'col-resize'
    const onMove = (ev: PointerEvent): void => {
      lastW = clampFormatMidWidth(startMidW + (ev.clientX - startX), totalW, leftW)
      setCustomMidW(lastW)
    }
    const onEnd = (): void => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onEnd)
      window.removeEventListener('pointercancel', onEnd)
      document.body.style.userSelect = prevUserSelect
      document.body.style.cursor = prevCursor
      setDraggingSplit(false)
      try { localStorage.setItem(FMT_MID_WIDTH_KEY, String(lastW)) } catch { /* ignore */ }
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onEnd)
    window.addEventListener('pointercancel', onEnd)
  }

  const onSplitDoubleClick = (): void => {
    setCustomMidW(null)
    try { localStorage.removeItem(FMT_MID_WIDTH_KEY) } catch { /* ignore */ }
  }

  const scrollPreviewForGroup = (groupId: string): void => {
    const root = prevRef.current
    if (root == null) return
    let selector = '[data-fmt-page-role="body-1"]'
    if (groupId === 'grp-toc') {
      selector = '[data-fmt-page-role="toc"]'
    } else if (groupId === 'grp-table') {
      selector = '[data-fmt-has-table="1"]'
    } else if (groupId === 'grp-media') {
      selector = '[data-fmt-has-media="1"]'
    } else if (groupId === 'grp-hf') {
      selector = previewFormat?.toc.enabled !== false && previewFormat?.header.showOnToc === true
        ? '[data-fmt-page-role="toc"]'
        : '[data-fmt-page-role="body-1"]'
    }
    const target = root.querySelector(selector) ?? root.querySelector('[data-fmt-page-role="body-1"]')
    if (target != null && typeof (target as HTMLElement).scrollIntoView === 'function') {
      ;(target as HTMLElement).scrollIntoView({ behavior: 'smooth', block: 'start' })
    }
  }

  const jumpToGroup = (groupId: string): void => {
    anchorLockUntilRef.current = Date.now() + 600
    setActiveGroup(groupId)
    const scroller = formScrollRef.current
    const targetEl = scroller?.querySelector<HTMLElement>('#' + groupId) ?? document.getElementById(groupId)
    if (targetEl != null && typeof targetEl.scrollIntoView === 'function') {
      targetEl.scrollIntoView({ behavior: 'smooth', block: 'start' })
    }
    scrollPreviewForGroup(groupId)
  }

  const syncActiveGroupFromScroll = (): void => {
    const container = formScrollRef.current
    if (container == null) return
    if (Date.now() < anchorLockUntilRef.current) return
    const cRect = container.getBoundingClientRect()
    const metrics: Array<{ id: string; top: number }> = []
    for (const g of GROUPS) {
      const el = container.querySelector<HTMLElement>('#' + g.id) ?? document.getElementById(g.id)
      if (el == null) continue
      metrics.push({ id: g.id, top: el.getBoundingClientRect().top - cRect.top })
    }
    const next = pickActiveFormatGroup(metrics, {
      scrollTop: container.scrollTop,
      scrollHeight: container.scrollHeight,
      clientHeight: container.clientHeight,
      anchorOffset: 48,
    })
    if (next !== '') setActiveGroup((prev) => (prev === next ? prev : next))
  }

  const handleFormScroll = (): void => {
    if (Date.now() < anchorLockUntilRef.current) return
    if (typeof requestAnimationFrame !== 'function') {
      syncActiveGroupFromScroll()
      return
    }
    if (scrollSyncRafRef.current) return
    scrollSyncRafRef.current = requestAnimationFrame(() => {
      scrollSyncRafRef.current = 0
      syncActiveGroupFromScroll()
    })
  }

  const unsavedBannerEl = pendingAction && dirty
    ? h('div', { className: 'sw-covlib-dirtybar', role: 'alert', style: { margin: '8px 10px 0' } },
      h('div', null, '当前格式有未保存修改：先「保存格式」或「放弃修改」。'),
      h('div', { className: 'sw-covlib-delacts' },
        h('button', { type: 'button', className: 'sw-btn', disabled: busy, onClick: () => setPendingAction(null) }, '继续编辑'),
        h('button', {
          type: 'button',
          className: 'sw-btn danger',
          disabled: busy,
          onClick: () => {
            const act = pendingAction
            headerBgDirtyRef.current = null
            if (baselineDraft != null) setDraft(baselineDraft)
            setPendingAction(null)
            act?.()
          },
        }, '放弃修改'),
        h('button', { type: 'button', className: 'sw-btn pri', disabled: busy || !draft, onClick: () => { const act = pendingAction; setPendingAction(null); void onSave().then(() => act?.()) } }, '保存格式'),
      ),
    )
    : null

  const deleteBannerEl = deleteTarget
    ? h('div', { className: 'sw-covlib-delbar', role: 'alert', style: { margin: '8px 10px 0' } },
      h('div', null, `确定删除格式「${deleteTarget.name}」？`),
      h('div', { className: 'sw-covlib-delacts' },
        h('button', { type: 'button', className: 'sw-btn', disabled: busy, onClick: () => setDeleteTarget(null) }, '取消'),
        h('button', { type: 'button', className: 'sw-btn danger solid', disabled: busy, onClick: () => void onDeleteConfirm() }, '确认删除'),
      ),
    )
    : null

  const feedbackBannerEl = feedback != null
    ? h('div', { className: 'sw-fmt-msgbar is-' + feedback.tone, role: feedback.tone === 'err' ? 'alert' : 'status' },
      h('span', { className: 'sw-fmt-msgbar-t' }, feedback.text),
      h('button', { type: 'button', className: 'sw-fmt-msgbar-x', 'aria-label': '关闭提示', onClick: () => setFeedback(null) }, '×'),
    )
    : null

  const creatorPanelEl = creatorOpen
    ? h('div', { className: 'sw-fmt-creator' },
      h('div', { className: 'sw-fmt-creator-h' },
        h('div', { className: 'sw-nlm-vseg', role: 'tablist', 'aria-label': '创建方式' },
          h('button', {
            type: 'button',
            role: 'tab',
            'aria-selected': creatorTab === 'new',
            className: creatorTab === 'new' ? 'on' : undefined,
            onClick: () => setCreatorTab('new'),
          }, '新建自定义格式'),
          h('button', {
            type: 'button',
            role: 'tab',
            'aria-selected': creatorTab === 'docx',
            className: creatorTab === 'docx' ? 'on' : undefined,
            onClick: () => setCreatorTab('docx'),
          }, '从 Word (.docx) 提取'),
        ),
        h('button', { type: 'button', className: 'sw-x', 'aria-label': '收起创建面板', onClick: () => setCreatorOpen(false) }, '×'),
      ),
      creatorTab === 'new'
        ? h('div', { className: 'sw-fmt-creator-b' },
          h('label', { style: labelStyle }, '格式名称',
            h('input', {
              autoFocus: true,
              style: inputStyle,
              value: createName,
              placeholder: '输入格式名称，如「可研精简版」',
              onChange: (e: Event) => setCreateName((e.target as HTMLInputElement).value),
              onKeyDown: (e: KeyboardEvent) => { if (e.key === 'Enter') void onCreateSubmit() },
            }),
          ),
          h('div', { className: 'sw-fmt-creator-modes' },
            h('label', { className: 'sw-fmt-radio' + (createMode === 'inherit' ? ' on' : '') },
              h('input', { type: 'radio', name: 'sw-fmt-cmode', checked: createMode === 'inherit', onChange: () => setCreateMode('inherit') }),
              h('span', null, '基于全局默认按需覆写（推荐：仅展开需要个性化的模块）'),
            ),
            h('label', { className: 'sw-fmt-radio' + (createMode === 'copy' ? ' on' : '') },
              h('input', { type: 'radio', name: 'sw-fmt-cmode', checked: createMode === 'copy', onChange: () => setCreateMode('copy') }),
              h('span', null, '复制已有格式作为完整副本'),
            ),
          ),
          createMode === 'copy'
            ? h('label', { style: labelStyle }, '复制来源',
              renderFmtSelect({
                ariaLabel: '复制来源',
                value: copySourceId || defaultId,
                options: items.map((x) => ({ value: x.id, label: x.name + (x.isDefault ? '（默认样式）' : '') })),
                onChange: (v) => setCopySourceId(v),
              }),
            )
            : null,
          h('div', { className: 'sw-fmt-creator-f' },
            h('button', { type: 'button', className: 'sw-mini', disabled: busy, onClick: () => setCreatorOpen(false) }, '取消'),
            h('button', { type: 'button', className: 'sw-btn pri', disabled: busy || !createName.trim(), onClick: () => void onCreateSubmit() }, busy ? '创建中…' : '立即创建'),
          ),
        )
        : h('div', { className: 'sw-fmt-creator-b' },
          h('label', { className: 'sw-fmt-drop' },
            h('span', { className: 'sw-fmt-drop-t' }, docxBusy ? '正在解析 Word 样式参数…' : '点击选择 .docx 样章文件（最大 45MB）'),
            h('span', { className: 'sw-fmt-drop-s' }, '自动识别页边距、正文字体字号、各级标题、表格边框、页眉页脚与目录，并对比全局默认自动标出差异模块'),
            h('input', {
              type: 'file',
              accept: '.docx',
              disabled: docxBusy || busy,
              style: { display: 'none' },
              onChange: (e: Event) => {
                const input = e.target as HTMLInputElement
                const f = input.files?.[0]
                input.value = ''
                if (f) void onExtractDocxFile(f)
              },
            }),
          ),
          docxErr !== '' ? h('div', { className: 'sw-warn', role: 'alert' }, docxErr) : null,
          docxDraft != null
            ? h('div', { className: 'sw-fmt-docxres' },
              h('div', { className: 'sw-fmt-docxsum' },
                h('div', { className: 'sw-fmt-docxsum-t' }, `已解析「${docxDraft.fileName}」`),
                docxDraft.summary.length > 0
                  ? h('div', { className: 'sw-fmt-docxsum-s' }, docxDraft.summary.join('；'))
                  : null,
                h('div', { className: 'sw-fmt-diffpills' },
                  h('span', { className: 'sw-fmt-docxsum-lbl' }, '检测到差异模块：'),
                  docxDraft.overrides.length === 0
                    ? h(UiBadge, { tone: 'neutral', size: 'xs', noCap: true }, '与当前默认一致（沿用默认）')
                    : docxDraft.overrides.map((k) => h(UiBadge, { key: k, tone: 'blue', size: 'xs' }, FORMAT_SECTION_LABELS[k])),
                ),
              ),
              h('label', { style: labelStyle }, '新格式名称',
                h('input', {
                  style: inputStyle,
                  value: docxDraft.name,
                  onChange: (e: Event) => setDocxDraft((prev) => (prev ? { ...prev, name: (e.target as HTMLInputElement).value } : prev)),
                }),
              ),
              h('div', { className: 'sw-fmt-creator-f' },
                h('button', { type: 'button', className: 'sw-mini', disabled: busy, onClick: () => setDocxDraft(null) }, '重新选择'),
                h('button', { type: 'button', className: 'sw-btn pri', disabled: busy || !docxDraft.name.trim(), onClick: () => void onConfirmCreateFromDocx() }, busy ? '创建中…' : '一键创建'),
              ),
            )
            : null,
        ),
    )
    : null

  const renderSectionCard = (
    id: string,
    sec: FormatSectionKey,
    title: string,
    bodyFn: (d: DocFormatRecord) => unknown,
    headerExtra?: unknown,
  ): unknown => {
    if (draft == null) return null
    const baseRef = isProjectMode ? (projectBaseFormat ?? draft) : (defaultFormat ?? draft)
    const inheritLabel = isProjectMode ? '沿用基准' : '沿用默认'
    const overridden = isSectionOverridden(sec)
    if (!overridden) {
      return h('div', { id, key: id, className: 'sw-fmt-card is-inherited' },
        h('div', { className: 'sw-fmt-inh-l' },
          h('span', { className: 'sw-fmt-card-t' }, title),
          h('span', { className: 'sw-fmt-inh-s' }, `${inheritLabel}（${sectionSummaryText(sec, baseRef)}）`),
        ),
        h('button', {
          type: 'button',
          className: 'sw-mini',
          onClick: () => enableSectionOverride(sec),
        }, '自定义'),
      )
    }
    const customized = !isEditingDefault && isSectionEffectivelyCustomized(sec)
    return h('div', { id, key: id, className: 'sw-fmt-card' },
      h('div', { className: 'sw-fmt-card-h' },
        h('span', { className: 'sw-fmt-card-t' }, title),
        customized ? h('span', { className: 'sw-fmt-ovr-tag' }, isProjectMode ? '本项目定制' : '已自定义') : null,
        h('span', { className: 'sw-grow' }),
        headerExtra ?? null,
        !isEditingDefault
          ? h('button', {
            type: 'button',
            className: 'sw-mini',
            title: customized
              ? (isProjectMode
                ? '放弃本项目在此模块的定制，恢复继承基准格式'
                : '放弃本模块的自定义设置，恢复实时继承全局默认样式')
              : (isProjectMode
                ? '收起参数卡片，保持沿用基准格式'
                : '收起参数卡片，保持沿用全局默认样式'),
            onClick: () => resetSectionOverride(sec),
          }, customized ? (isProjectMode ? '恢复沿用基准' : '恢复沿用默认') : '收起')
          : null,
      ),
      bodyFn(draft),
    )
  }

  const renderCaptionEditor = (
    capLabel: string,
    cap: DocFormatCaption,
    defaultBold: boolean,
    onPatch: (patch: Partial<DocFormatCaption>) => void,
  ): unknown => h('div', { className: 'sw-fmt-subbox' },
    h('div', { className: 'sw-fmt-subbox-h' }, capLabel),
    h('div', { className: 'sw-fmt-caprow' },
      renderFmtSelect({
        ariaLabel: capLabel + '字体',
        value: cap.font ?? '黑体',
        options: fontOptions(cap.font ?? '黑体', CN_FONTS).map((f) => ({ value: f, label: f })),
        onChange: (v) => onPatch({ font: v }),
        menuMinWidth: 156,
      }),
      renderFmtSelect({
        ariaLabel: capLabel + '字号',
        value: String(cap.size ?? 10.5),
        options: sizeOptions(cap.size ?? 10.5).map((s) => ({ value: String(s.pt), label: s.label })),
        onChange: (v) => onPatch({ size: Number(v) }),
        menuMinWidth: 144,
      }),
      h('button', {
        type: 'button',
        className: 'sw-fmt-boldbtn' + ((cap.bold ?? defaultBold) ? ' on' : ''),
        title: capLabel + '加粗',
        'aria-pressed': cap.bold ?? defaultBold,
        onClick: () => onPatch({ bold: !(cap.bold ?? defaultBold) }),
      }, 'B'),
      renderFmtSelect({
        ariaLabel: capLabel + '对齐',
        value: cap.align ?? 'center',
        options: [
          { value: 'left', label: '左' },
          { value: 'center', label: '中' },
          { value: 'right', label: '右' },
        ],
        onChange: (v) => onPatch({ align: v as TextAlign }),
        align: 'right',
        menuMinWidth: 96,
      }),
    ),
    h('div', { style: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '6px' } },
      h('label', { style: labelStyle }, '段前(pt)',
        h('input', {
          type: 'number',
          step: '1',
          style: inputStyle,
          value: cap.spaceBefore ?? (capLabel === '表注' ? 8 : 4),
          onChange: (e: Event) => onPatch({ spaceBefore: Number((e.target as HTMLInputElement).value) }),
        }),
      ),
      h('label', { style: labelStyle }, '段后(pt)',
        h('input', {
          type: 'number',
          step: '1',
          style: inputStyle,
          value: cap.spaceAfter ?? (capLabel === '表注' ? 4 : 8),
          onChange: (e: Event) => onPatch({ spaceAfter: Number((e.target as HTMLInputElement).value) }),
        }),
      ),
    ),
  )

  const selectedMeta = items.find((x) => x.id === selectedId) ?? null
  const fsCls = !isMobile && isFullscreen ? ' is-fullscreen' : ''
  const overCls = props.mode === 'project' ? ' sw-fmt-over' : ''
  const projectResetBannerEl = isProjectMode
    ? renderProjectResetBanner({
      open: resetProjectConfirm,
      baseName: projectBaseFormat?.name ?? '基准格式',
      busy,
      onCancel: () => setResetProjectConfirm(false),
      onConfirm: () => { void onConfirmResetProjectOverrides() },
    })
    : null
  const saveAsGlobalPanelEl = isProjectMode
    ? renderSaveAsGlobalPanel({
      open: saveGlobalOpen,
      name: saveGlobalName,
      busy,
      inputStyle,
      labelStyle,
      onNameChange: setSaveGlobalName,
      onCancel: () => setSaveGlobalOpen(false),
      onSubmit: () => { void onSubmitSaveAsGlobal() },
    })
    : null

  const openCreatorWithTab = (tab: 'new' | 'docx'): void => {
    guardUnsaved(() => {
      setCreateName('自定义格式')
      setCreateMode('inherit')
      setCopySourceId(defaultId || items[0]?.id || '')
      setDocxDraft(null)
      setDocxErr('')
      setCreatorTab(tab)
      setCreatorOpen(true)
      if (isMobile) setMobileTab('params')
    })
  }

  const closeRowMenu = (): void => {
    setRowMenuId('')
    setRowDelConfirmId('')
  }

  const searchKw = listSearch.trim().toLowerCase()
  const filteredItems = searchKw === ''
    ? items
    : items.filter((it) => it.name.toLowerCase().includes(searchKw) || listRowSubtitle(it).toLowerCase().includes(searchKw))
  const azGroups = groupItemsByInitial(filteredItems, (it) => it.name)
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

  const helpBtnEl = h(InfoHelpButton, {
    title: '合稿格式说明',
    items: [
      { label: '格式数量', value: '共 ' + String(items.length) + ' 套格式' },
      '全局格式作用于正文、各级标题、目录、页眉页脚与正文表格；封面与扉页采用独立排版（在「封面管理」维护），默认不继承正文首行缩进。',
      '自定义格式默认实时继承「默认样式」，仅需按模块开启需要覆写的项。',
      '独立分页规则：按图注/图片文件名或表注为大图或宽表拆出独立 A3/A4 纸页（逗号、竖线或分号分隔，首条命中生效）。支持 * / XXX / ? 占位符做前缀、后缀或中间精准匹配（如 XXX系统功能架构图 或 *系统功能架构图 匹配所有以「系统功能架构图」结尾的题注）；不带占位符则按包含匹配。',
    ],
  })

  const renderFormatRow = (it: DocFormatMeta): unknown => {
    const isSel = it.id === selectedId
    const isRenaming = renamingId === it.id
    const canDelete = !it.isDefault && items.length > 1
    const menuOpen = rowMenuId === it.id
    const selectRow = (): void => {
      if (isRenaming) return
      if (it.id === selectedId) {
        if (isMobile) setMobileTab('params')
      } else {
        guardUnsaved(() => {
          setCreatorOpen(false)
          void loadItem(it.id)
          if (isMobile) setMobileTab('params')
        })
      }
    }
    return h('div', {
      key: it.id,
      role: 'button',
      tabIndex: 0,
      className: 'sw-fmt-row' + (isSel ? ' on' : ''),
      onClick: selectRow,
      onKeyDown: (e: KeyboardEvent) => {
        if (!isRenaming && (e.key === 'Enter' || e.key === ' ')) {
          e.preventDefault()
          selectRow()
        }
      },
      onDoubleClick: () => { setRenamingId(it.id); setRenameVal(it.name) },
    },
      h('div', { className: 'sw-fmt-row-main' },
        isRenaming
          ? h('input', {
            autoFocus: true,
            style: inputStyle,
            value: renameVal,
            onClick: (e: Event) => e.stopPropagation(),
            onChange: (e: Event) => setRenameVal((e.target as HTMLInputElement).value),
            onBlur: () => void onRenameSubmit(it.id),
            onKeyDown: (e: KeyboardEvent) => {
              e.stopPropagation()
              if (e.key === 'Enter') void onRenameSubmit(it.id)
              if (e.key === 'Escape') setRenamingId('')
            },
          })
          : h('div', { className: 'sw-fmt-row-top' },
            h('span', { className: 'sw-fmt-rt', title: it.name }, it.name),
            it.isDefault
              ? h(UiBadge, { tone: 'blue', size: 'xs' }, '默认')
              : it.builtin
                ? h(UiBadge, { tone: 'neutral', size: 'xs' }, '内置')
                : null,
          ),
        h('div', { className: 'sw-fmt-row-sub' }, listRowSubtitle(it)),
      ),
      !isRenaming
        ? h(SplitRowMoreMenu, {
          open: menuOpen,
          ariaLabel: it.name + ' 更多操作',
          title: '更多操作',
          onToggle: () => {
            setRowDelConfirmId('')
            setRowMenuId((cur) => (cur === it.id ? '' : it.id))
          },
          onClose: closeRowMenu,
        },
          h('button', {
            type: 'button',
            role: 'menuitem',
            className: 'sw-split-more-item',
            disabled: busy,
            onClick: () => {
              closeRowMenu()
              setRenamingId(it.id)
              setRenameVal(it.name)
            },
          }, '重命名'),
          !it.isDefault
            ? h('button', {
              type: 'button',
              role: 'menuitem',
              className: 'sw-split-more-item',
              disabled: busy,
              onClick: () => {
                closeRowMenu()
                guardUnsaved(() => void onSetDefault(it))
              },
            }, '设为默认')
            : null,
          h('button', {
            type: 'button',
            role: 'menuitem',
            className: 'sw-split-more-item',
            disabled: busy,
            onClick: () => {
              closeRowMenu()
              guardUnsaved(() => void onDuplicateItem(it))
            },
          }, '另存副本'),
          canDelete ? h('div', { className: 'sw-split-more-sep', role: 'separator' }) : null,
          canDelete
            ? (rowDelConfirmId === it.id
              ? h('div', { className: 'sw-split-more-confirm', role: 'alert' },
                h('div', { className: 'sw-split-more-confirm-t' }, `确定删除格式「${it.name}」？`),
                h('div', { className: 'sw-split-more-confirm-acts' },
                  h(UiButton, { variant: 'soft', size: 'sm', disabled: busy, onClick: () => setRowDelConfirmId('') }, '取消'),
                  h(UiButton, { variant: 'danger', size: 'sm', active: true, disabled: busy, onClick: () => void onDeleteConfirm({ id: it.id, name: it.name }) }, '确认删除'),
                ),
              )
              : h('button', {
                type: 'button',
                role: 'menuitem',
                className: 'sw-split-more-item danger',
                disabled: busy,
                onClick: () => setRowDelConfirmId(it.id),
              }, '删除'))
            : null,
        )
        : null,
    )
  }

  const globalListSearchEl = h('div', { className: 'sw-fmt-ltop' },
    h(SplitModalSearchInput, {
      value: listSearch,
      onChange: setListSearch,
      placeholder: '搜索格式名称…',
      ariaLabel: '搜索格式名称',
    }),
  )

  const globalListBodyEl = h('div', { className: 'sw-nlm-listwrap' },
    h('div', { ref: listScrollRef, className: 'sw-fmt-list' },
      items.length === 0
        ? h(UiEmptyState, { compact: true, title: '暂无格式配置' })
        : filteredItems.length === 0
          ? h(UiEmptyState, {
            compact: true,
            title: '没有匹配的格式',
            action: h(UiButton, { variant: 'soft', size: 'sm', onClick: () => setListSearch('') }, '清空搜索'),
          })
          : azGroups.map((grp) => h('div', { key: 'az-' + grp.letter, 'data-az-sec': grp.letter, className: 'sw-nlm-azsec' },
            azGroups.length > 1 ? h('div', { className: 'sw-nlm-azsec-h' }, grp.letter) : null,
            ...grp.items.map((it) => renderFormatRow(it)),
          )),
    ),
    filteredItems.length > 0
      ? h(SplitModalAzRail, {
        availableLetters: availableAzLetters,
        activeLetter: activeAzLetter,
        hudLetter: azHudLetter,
        ariaLabel: '格式首字母快速索引',
        onSelectLetter: jumpToAzLetter,
      })
      : null,
  )

  const addFormatBtnEl = h(SplitAddMenuButton, {
    label: '+ 新增格式',
    disabled: busy,
    title: '新建空白样式或从 Word 文档提取排版格式',
    items: [
      {
        key: 'new',
        label: '新建空白样式',
        desc: '基于全局默认按需覆写或复制已有样式',
        disabled: busy,
        onSelect: () => openCreatorWithTab('new'),
      },
      {
        key: 'docx',
        label: '从 Word 提取',
        desc: '解析 .docx 页边距、字体、标题、表格与目录',
        disabled: busy,
        onSelect: () => openCreatorWithTab('docx'),
      },
    ],
  })

  const formCardsEl = draft ? h('div', { ref: formScrollRef, className: 'sw-fmt-form-scroll', onScroll: handleFormScroll },
            // 1. 基础与页面
            renderSectionCard('grp-page', 'page', '基础与页面', (d) => h('div', { className: 'sw-fmt-card-b' },
              h('div', { style: { display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '6px' } },
                h('label', { style: labelStyle }, '纸张',
                  renderFmtSelect({
                    ariaLabel: '纸张',
                    value: d.page.size,
                    options: [
                      { value: 'A4', label: 'A4' },
                      { value: 'A3', label: 'A3' },
                    ],
                    onChange: (v) => patchDraft((p) => ({ ...p, page: { ...p.page, size: v as 'A4' | 'A3' } })),
                  }),
                ),
                h('label', { style: labelStyle }, '方向',
                  renderFmtSelect({
                    ariaLabel: '方向',
                    value: d.page.orientation,
                    options: [
                      { value: 'portrait', label: '纵向' },
                      { value: 'landscape', label: '横向' },
                    ],
                    onChange: (v) => patchDraft((p) => ({ ...p, page: { ...p.page, orientation: v as 'portrait' | 'landscape' } })),
                  }),
                ),
                h('label', { style: labelStyle }, '页码',
                  renderFmtSelect({
                    ariaLabel: '页码',
                    value: d.page.pageNumber,
                    options: [
                      { value: 'decimal', label: '1, 2, 3' },
                      { value: 'lowerRoman', label: 'i, ii, iii' },
                      { value: 'none', label: '无' },
                    ],
                    onChange: (v) => patchDraft((p) => ({ ...p, page: { ...p.page, pageNumber: v as DocFormatRecord['page']['pageNumber'] } })),
                  }),
                ),
              ),
              h('div', { className: 'sw-fmt-presets' },
                h('span', { className: 'sw-fmt-presets-l' }, '页边距预设：'),
                ...MARGIN_PRESETS.map((mp) => {
                  const active = Math.abs(d.page.margins.top - mp.margins.top) < 0.02
                    && Math.abs(d.page.margins.bottom - mp.margins.bottom) < 0.02
                    && Math.abs(d.page.margins.left - mp.margins.left) < 0.02
                    && Math.abs(d.page.margins.right - mp.margins.right) < 0.02
                  return h('button', {
                    key: mp.label,
                    type: 'button',
                    className: 'sw-fmt-presetbtn' + (active ? ' on' : ''),
                    onClick: () => patchDraft((p) => ({ ...p, page: { ...p.page, margins: { ...mp.margins } } })),
                  }, mp.label)
                }),
              ),
              h('div', { className: 'sw-fmt-grid4' },
                h('label', { style: labelStyle }, '上(cm)', h('input', { type: 'number', step: '0.1', style: inputStyle, value: d.page.margins.top, onChange: (e: Event) => patchDraft((p) => ({ ...p, page: { ...p.page, margins: { ...p.page.margins, top: Number((e.target as HTMLInputElement).value) } } })) })),
                h('label', { style: labelStyle }, '下(cm)', h('input', { type: 'number', step: '0.1', style: inputStyle, value: d.page.margins.bottom, onChange: (e: Event) => patchDraft((p) => ({ ...p, page: { ...p.page, margins: { ...p.page.margins, bottom: Number((e.target as HTMLInputElement).value) } } })) })),
                h('label', { style: labelStyle }, '左(cm)', h('input', { type: 'number', step: '0.1', style: inputStyle, value: d.page.margins.left, onChange: (e: Event) => patchDraft((p) => ({ ...p, page: { ...p.page, margins: { ...p.page.margins, left: Number((e.target as HTMLInputElement).value) } } })) })),
                h('label', { style: labelStyle }, '右(cm)', h('input', { type: 'number', step: '0.1', style: inputStyle, value: d.page.margins.right, onChange: (e: Event) => patchDraft((p) => ({ ...p, page: { ...p.page, margins: { ...p.page.margins, right: Number((e.target as HTMLInputElement).value) } } })) })),
              ),
            )),
            // 2. 正文
            renderSectionCard('grp-body', 'body', '正文', (d) => h('div', { className: 'sw-fmt-card-b' },
              h('div', { style: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '6px' } },
                h('label', { style: labelStyle }, '中文字体',
                  renderFmtSelect({
                    ariaLabel: '正文中文字体',
                    value: d.body.font,
                    options: fontOptions(d.body.font, CN_FONTS).map((f) => ({ value: f, label: f })),
                    onChange: (v) => patchDraft((p) => ({ ...p, body: { ...p.body, font: v } })),
                  }),
                ),
                h('label', { style: labelStyle }, '西文字体',
                  renderFmtSelect({
                    ariaLabel: '正文西文字体',
                    value: d.body.westFont ?? 'Times New Roman',
                    options: fontOptions(d.body.westFont ?? 'Times New Roman', WEST_FONTS).map((f) => ({ value: f, label: f })),
                    onChange: (v) => patchDraft((p) => ({ ...p, body: { ...p.body, westFont: v } })),
                  }),
                ),
              ),
              h('div', { style: { display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '6px' } },
                h('label', { style: labelStyle }, '字号',
                  renderFmtSelect({
                    ariaLabel: '正文字号',
                    value: String(d.body.size),
                    options: sizeOptions(d.body.size).map((s) => ({ value: String(s.pt), label: s.label })),
                    onChange: (v) => patchDraft((p) => ({ ...p, body: { ...p.body, size: Number(v) } })),
                  }),
                ),
                h('label', { style: labelStyle }, '对齐方式',
                  renderFmtSelect({
                    ariaLabel: '正文对齐方式',
                    value: d.body.align ?? 'both',
                    options: [
                      { value: 'both', label: '两端对齐' },
                      { value: 'left', label: '左对齐' },
                      { value: 'center', label: '居中' },
                      { value: 'right', label: '右对齐' },
                    ],
                    onChange: (v) => patchDraft((p) => ({ ...p, body: { ...p.body, align: v as TextAlign } })),
                  }),
                ),
                h('label', { style: labelStyle }, '缩进(字)', h('input', { type: 'number', step: '0.5', style: inputStyle, value: d.body.firstLineIndent ?? 0, onChange: (e: Event) => patchDraft((p) => ({ ...p, body: { ...p.body, firstLineIndent: Number((e.target as HTMLInputElement).value) } })) })),
              ),
              h('div', { className: 'sw-fmt-grid4 is-wide-first' },
                h('label', { style: labelStyle }, '行距规则',
                  renderFmtSelect({
                    ariaLabel: '行距规则',
                    value: d.body.lineSpacingRule ?? 'auto',
                    options: [
                      { value: 'auto', label: '多倍行距' },
                      { value: 'exact', label: '固定值(pt)' },
                    ],
                    onChange: (v) => {
                      const nextRule = v as 'auto' | 'exact'
                      patchDraft((p) => ({
                        ...p,
                        body: {
                          ...p.body,
                          lineSpacingRule: nextRule,
                          lineSpacing: nextRule === 'exact'
                            ? ((p.body.lineSpacing ?? 1.5) < 6 ? 24 : p.body.lineSpacing)
                            : ((p.body.lineSpacing ?? 24) >= 6 ? 1.5 : p.body.lineSpacing),
                        },
                      }))
                    },
                  }),
                ),
                h('label', { style: labelStyle }, d.body.lineSpacingRule === 'exact' ? '固定值(pt)' : '行距(倍)',
                  h('input', {
                    type: 'number',
                    step: d.body.lineSpacingRule === 'exact' ? '1' : '0.05',
                    style: inputStyle,
                    value: d.body.lineSpacing ?? (d.body.lineSpacingRule === 'exact' ? 24 : 1.5),
                    onChange: (e: Event) => patchDraft((p) => ({ ...p, body: { ...p.body, lineSpacing: Number((e.target as HTMLInputElement).value) } })),
                  }),
                ),
                h('label', { style: labelStyle }, '段前(pt)', h('input', { type: 'number', step: '1', style: inputStyle, value: d.body.spaceBefore ?? 0, onChange: (e: Event) => patchDraft((p) => ({ ...p, body: { ...p.body, spaceBefore: Number((e.target as HTMLInputElement).value) } })) })),
                h('label', { style: labelStyle }, '段后(pt)', h('input', { type: 'number', step: '1', style: inputStyle, value: d.body.spaceAfter ?? 0, onChange: (e: Event) => patchDraft((p) => ({ ...p, body: { ...p.body, spaceAfter: Number((e.target as HTMLInputElement).value) } })) })),
              ),
            )),
            // 3. 标题 1–9 级
            renderSectionCard('grp-headings', 'headings', '标题 1–9 级', (d) => h('div', { className: 'sw-fmt-card-b' },
              h('label', { style: labelStyle }, '标题编号预设',
                renderFmtSelect({
                  ariaLabel: '标题编号预设',
                  value: d.headingNumbering,
                  options: [
                    { value: 'chapter', label: '章编号 (第1章 / 1.1)' },
                    { value: 'numeric', label: '全数字 (1 / 1.1)' },
                    { value: 'official', label: '公文编号 (一、/（一）)' },
                    { value: 'none', label: '无自动编号' },
                  ],
                  onChange: (v) => patchDraft((p) => ({ ...p, headingNumbering: v as DocFormatRecord['headingNumbering'] })),
                }),
              ),
              h('label', { className: 'sw-fmt-chk' },
                h('input', {
                  type: 'checkbox',
                  checked: d.headings[0]?.pageBreakBefore !== false,
                  onChange: (e: Event) => patchDraft((p) => {
                    const next = [...p.headings]
                    if (next[0] != null) next[0] = { ...next[0], pageBreakBefore: (e.target as HTMLInputElement).checked }
                    return { ...p, headings: next }
                  }),
                }),
                '章前分页 / 章间分节（第 1 章之后每章独立成节并从新页开始）',
              ),
              ...(showAllHeadings ? d.headings : d.headings.slice(0, 5)).map((hd, idx) => {
                const isExp = expandedHeadings[hd.level] === true
                const updateHd = (patch: Partial<DocFormatRecord['headings'][number]>) => {
                  patchDraft((p) => {
                    const next = [...p.headings]
                    next[idx] = { ...next[idx], ...patch }
                    return { ...p, headings: next }
                  })
                }
                return h('div', { key: hd.level, className: 'sw-fmt-hitem' },
                  h('div', { className: 'sw-fmt-hrow' },
                    h('button', {
                      type: 'button',
                      className: 'sw-fmt-hexp',
                      title: isExp ? '收起段距/行距/西文字体' : '展开微调段前/段后/行距/西文字体',
                      onClick: () => setExpandedHeadings((prev) => ({ ...prev, [hd.level]: !isExp })),
                    }, isExp ? '▾' : '▸'),
                    h('span', { className: 'sw-fmt-hlv' }, `H${hd.level}`),
                    renderFmtSelect({
                      ariaLabel: `H${hd.level} 中文字体`,
                      value: hd.font,
                      options: fontOptions(hd.font, CN_FONTS).map((f) => ({ value: f, label: f })),
                      onChange: (v) => updateHd({ font: v }),
                      menuMinWidth: 156,
                    }),
                    renderFmtSelect({
                      ariaLabel: `H${hd.level} 字号`,
                      value: String(hd.size),
                      options: sizeOptions(hd.size).map((s) => ({ value: String(s.pt), label: s.label })),
                      onChange: (v) => updateHd({ size: Number(v) }),
                      menuMinWidth: 144,
                    }),
                    h('button', {
                      type: 'button',
                      className: 'sw-fmt-boldbtn' + (hd.bold !== false ? ' on' : ''),
                      title: `H${hd.level} 加粗`,
                      'aria-pressed': hd.bold !== false,
                      onClick: () => updateHd({ bold: hd.bold === false }),
                    }, 'B'),
                    renderFmtSelect({
                      ariaLabel: `H${hd.level} 对齐`,
                      value: hd.align ?? 'left',
                      options: [
                        { value: 'left', label: '左' },
                        { value: 'center', label: '中' },
                        { value: 'right', label: '右' },
                      ],
                      onChange: (v) => updateHd({ align: v as 'left' | 'center' | 'right' }),
                      align: 'right',
                      menuMinWidth: 96,
                    }),
                  ),
                  isExp
                    ? h('div', { className: 'sw-fmt-hdet' },
                      h('label', { style: labelStyle }, '段前(pt)',
                        h('input', { type: 'number', step: '1', style: inputStyle, value: hd.spaceBefore ?? (hd.level === 1 ? 18 : 12), onChange: (e: Event) => updateHd({ spaceBefore: Number((e.target as HTMLInputElement).value) }) }),
                      ),
                      h('label', { style: labelStyle }, '段后(pt)',
                        h('input', { type: 'number', step: '1', style: inputStyle, value: hd.spaceAfter ?? (hd.level === 1 ? 12 : 6), onChange: (e: Event) => updateHd({ spaceAfter: Number((e.target as HTMLInputElement).value) }) }),
                      ),
                      h('label', { style: labelStyle }, '行距(倍)',
                        h('input', { type: 'number', step: '0.05', style: inputStyle, value: hd.lineSpacing ?? 1.5, onChange: (e: Event) => updateHd({ lineSpacing: Number((e.target as HTMLInputElement).value) }) }),
                      ),
                      h('label', { style: labelStyle }, '西文字体',
                        renderFmtSelect({
                          ariaLabel: `H${hd.level} 西文字体`,
                          value: hd.westFont ?? 'Arial',
                          options: fontOptions(hd.westFont ?? 'Arial', WEST_FONTS).map((f) => ({ value: f, label: f })),
                          onChange: (v) => updateHd({ westFont: v }),
                          menuMinWidth: 168,
                        }),
                      ),
                    )
                    : null,
                )
              }),
            ), h('button', { type: 'button', className: 'sw-mini', onClick: () => setShowAllHeadings((v) => !v) }, showAllHeadings ? '收起 H6–H9' : '展开 H6–H9')),
            // 4. 表格
            renderSectionCard('grp-table', 'table', '表格', (d) => h('div', { className: 'sw-fmt-card-b' },
              h('div', { style: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '6px' } },
                h('label', { style: labelStyle }, '边框预设',
                  renderFmtSelect({
                    ariaLabel: '表格边框预设',
                    value: d.table.style,
                    options: [
                      { value: 'doubleOuter', label: '外双内单' },
                      { value: 'grid', label: '全网格' },
                      { value: 'threeLine', label: '三线表' },
                      { value: 'borderless', label: '无边框' },
                    ],
                    onChange: (v) => patchDraft((p) => ({ ...p, table: { ...p.table, style: v as DocFormatRecord['table']['style'] } })),
                  }),
                ),
                h('label', { style: labelStyle }, '表内字号',
                  renderFmtSelect({
                    ariaLabel: '表内字号',
                    value: String(d.table.size ?? 10.5),
                    options: sizeOptions(d.table.size ?? 10.5).map((s) => ({ value: String(s.pt), label: s.label })),
                    onChange: (v) => patchDraft((p) => ({ ...p, table: { ...p.table, size: Number(v) } })),
                  }),
                ),
              ),
              h('div', { style: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '6px' } },
                h('label', { style: labelStyle }, '表内中文字体',
                  renderFmtSelect({
                    ariaLabel: '表内中文字体',
                    value: d.table.font ?? '宋体',
                    options: fontOptions(d.table.font ?? '宋体', CN_FONTS).map((f) => ({ value: f, label: f })),
                    onChange: (v) => patchDraft((p) => ({ ...p, table: { ...p.table, font: v } })),
                  }),
                ),
                h('label', { style: labelStyle }, '表内西文字体',
                  renderFmtSelect({
                    ariaLabel: '表内西文字体',
                    value: d.table.westFont ?? 'Times New Roman',
                    options: fontOptions(d.table.westFont ?? 'Times New Roman', WEST_FONTS).map((f) => ({ value: f, label: f })),
                    onChange: (v) => patchDraft((p) => ({ ...p, table: { ...p.table, westFont: v } })),
                  }),
                ),
              ),
              h('div', { style: { display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '6px' } },
                h('label', { style: labelStyle }, '表头对齐',
                  renderFmtSelect({
                    ariaLabel: '表头对齐',
                    value: d.table.headerAlign ?? 'center',
                    options: [
                      { value: 'left', label: '左' },
                      { value: 'center', label: '中' },
                      { value: 'right', label: '右' },
                    ],
                    onChange: (v) => patchDraft((p) => ({ ...p, table: { ...p.table, headerAlign: v as 'left' | 'center' | 'right' } })),
                  }),
                ),
                h('label', { style: labelStyle }, '表体对齐',
                  renderFmtSelect({
                    ariaLabel: '表体对齐',
                    value: d.table.align ?? 'left',
                    options: [
                      { value: 'left', label: '左' },
                      { value: 'center', label: '中' },
                      { value: 'right', label: '右' },
                      { value: 'both', label: '两端' },
                    ],
                    onChange: (v) => patchDraft((p) => ({ ...p, table: { ...p.table, align: v as 'left' | 'center' | 'right' | 'both' } })),
                  }),
                ),
                h('label', { style: labelStyle }, '表内行距',
                  renderFmtSelect({
                    ariaLabel: '表内行距',
                    value: String(d.table.lineSpacing ?? 1.15),
                    options: [
                      { value: '1', label: '1.0' },
                      { value: '1.15', label: '1.15' },
                      { value: '1.25', label: '1.25' },
                      { value: '1.5', label: '1.5' },
                    ],
                    onChange: (v) => patchDraft((p) => ({ ...p, table: { ...p.table, lineSpacing: Number(v) } })),
                    align: 'right',
                  }),
                ),
              ),
              h('label', { style: labelStyle }, '表头底纹',
                (() => {
                  const rawBg = d.table.headerBg ?? ''
                  const parsedBg = parseColorInputToHex(rawBg)
                  if (parsedBg != null) headerBgPickerRef.current = parsedBg
                  const pickerBg = parsedBg ?? headerBgPickerRef.current
                  const applyPickerBg = (v: string): void => {
                    const hex = parseColorInputToHex(v)
                    if (hex != null) {
                      headerBgDirtyRef.current = hex
                      patchDraft((p) => ({ ...p, table: { ...p.table, headerBg: hex } }))
                    }
                  }
                  const flushHeaderBgRecent = (): void => {
                    if (headerBgDirtyRef.current != null) {
                      const hex = headerBgDirtyRef.current
                      headerBgDirtyRef.current = null
                      recordRecentColor(hex)
                    }
                  }
                  const normalizeHeaderBg = (v: string): void => {
                    const hex = parseColorInputToHex(v)
                    if (hex != null) {
                      headerBgDirtyRef.current = null
                      recordRecentColor(hex)
                      if (hex.toLowerCase() !== v.trim().toLowerCase()) {
                        patchDraft((p) => ({ ...p, table: { ...p.table, headerBg: hex } }))
                      }
                    }
                  }
                  return h('div', { style: { display: 'flex', gap: '6px', alignItems: 'center' } },
                    h('input', {
                      type: 'color',
                      value: pickerBg,
                      onInput: (e: Event) => applyPickerBg((e.target as HTMLInputElement).value),
                      onChange: (e: Event) => applyPickerBg((e.target as HTMLInputElement).value),
                      onBlur: flushHeaderBgRecent,
                      style: { width: '32px', height: '30px', padding: '1px', border: '1px solid var(--sw-hairline, #d1d5db)', borderRadius: '4px', cursor: 'pointer' },
                    }),
                    h('input', {
                      style: inputStyle,
                      placeholder: '#D9E2F3 或 R,G,B',
                      value: rawBg,
                      onChange: (e: Event) => patchDraft((p) => ({ ...p, table: { ...p.table, headerBg: (e.target as HTMLInputElement).value } })),
                      onBlur: (e: Event) => normalizeHeaderBg((e.target as HTMLInputElement).value),
                      onKeyDown: (e: KeyboardEvent) => {
                        if (e.key === 'Enter') {
                          e.preventDefault()
                          normalizeHeaderBg((e.target as HTMLInputElement).value)
                        }
                      },
                    }),
                  )
                })(),
              ),
              h('div', { style: { display: 'flex', gap: '4px', flexWrap: 'wrap' } },
                ...[
                  { label: '浅蓝', val: '#D9E2F3' },
                  { label: '浅灰', val: '#F2F2F2' },
                  { label: '浅绿', val: '#E2EFDA' },
                  { label: '浅黄', val: '#FFF2CC' },
                  { label: '无底纹', val: '' },
                ].map((c) =>
                  h('button', {
                    key: c.label,
                    type: 'button',
                    className: 'sw-fmt-swatchbtn' + ((d.table.headerBg ?? '').trim().toUpperCase() === c.val ? ' on' : ''),
                    onClick: () => {
                      headerBgDirtyRef.current = null
                      if (c.val !== '') recordRecentColor(c.val)
                      patchDraft((p) => ({ ...p, table: { ...p.table, headerBg: c.val } }))
                    },
                  }, c.label),
                ),
              ),
              recentColors.length > 0
                ? h('div', { className: 'sw-flt-recent-sec sw-flt-recent-inline' },
                  h('div', { className: 'sw-flt-recent-head' },
                    h('span', { className: 'sw-flt-recent-lbl' }, '最近使用'),
                    h('button', {
                      type: 'button',
                      className: 'sw-flt-recent-clr',
                      onClick: () => clearRecentColors(),
                    }, '清空'),
                  ),
                  h('div', { className: 'sw-flt-recent-row' },
                    ...recentColors.map((hex) => h('button', {
                      key: 'fmt-rec-' + hex,
                      type: 'button',
                      className: 'sw-flt-swatch' + (parseColorInputToHex(d.table.headerBg ?? '') === hex ? ' on' : ''),
                      title: formatHexWithRgbTitle(hex),
                      style: { width: '18px', height: '18px', backgroundColor: hex },
                      onClick: () => {
                        headerBgDirtyRef.current = null
                        recordRecentColor(hex)
                        patchDraft((p) => ({ ...p, table: { ...p.table, headerBg: hex } }))
                      },
                    })),
                  ),
                )
                : null,
            ), h('label', { className: 'sw-fmt-chk', style: { marginRight: '4px' } },
              h('input', { type: 'checkbox', checked: draft.table.headerBold !== false, onChange: (e: Event) => patchDraft((p) => ({ ...p, table: { ...p.table, headerBold: (e.target as HTMLInputElement).checked } })) }),
              '表头加粗',
            )),
            // 5. 图片与标注
            renderSectionCard('grp-media', 'media', '图片与标注', (d) => h('div', { className: 'sw-fmt-card-b' },
              h('div', { className: 'sw-fmt-grid4' },
                h('label', { style: labelStyle }, '缩放模式',
                  renderFmtSelect({
                    ariaLabel: '图片缩放模式',
                    value: (d.image.widthPct ?? 85) >= 100 ? 'fill' : 'keep',
                    options: [
                      { value: 'keep', label: '等比缩放' },
                      { value: 'fill', label: '铺满版心' },
                    ],
                    onChange: (mode) => patchDraft((p) => ({ ...p, image: { ...p.image, widthPct: mode === 'fill' ? 100 : 85 } })),
                  }),
                ),
                h('label', { style: labelStyle }, '图宽(%)', h('input', { type: 'number', min: 10, max: 100, style: inputStyle, value: d.image.widthPct ?? 85, onChange: (e: Event) => patchDraft((p) => ({ ...p, image: { ...p.image, widthPct: Number((e.target as HTMLInputElement).value) } })) })),
                h('label', { style: labelStyle, title: '0 表示不限高（自动按单页版心高度适配）' }, '限高(cm)', h('input', { type: 'number', min: 0, max: 25, step: '0.5', title: '0 表示不限高（自动按单页版心高度适配）', style: inputStyle, value: d.image.maxHeight ?? 14, onChange: (e: Event) => patchDraft((p) => ({ ...p, image: { ...p.image, maxHeight: Math.max(0, Number((e.target as HTMLInputElement).value) || 0) } })) })),
                h('label', { style: labelStyle }, '图片对齐',
                  renderFmtSelect({
                    ariaLabel: '图片对齐',
                    value: d.image.align ?? 'center',
                    options: [
                      { value: 'left', label: '左' },
                      { value: 'center', label: '居中' },
                      { value: 'right', label: '右' },
                    ],
                    onChange: (v) => patchDraft((p) => ({ ...p, image: { ...p.image, align: v as 'left' | 'center' | 'right' } })),
                    align: 'right',
                  }),
                ),
              ),
              renderCaptionEditor('图注', d.figureCaption, false, (patch) => patchDraft((p) => ({ ...p, figureCaption: { ...p.figureCaption, ...patch } }))),
              renderCaptionEditor('表注', d.tableCaption, true, (patch) => patchDraft((p) => ({ ...p, tableCaption: { ...p.tableCaption, ...patch } }))),
              h('div', { style: { marginTop: '4px', paddingTop: '8px', borderTop: '1px dashed var(--sw-hairline, var(--sw-line))', display: 'flex', flexDirection: 'column', gap: '6px' } },
                h('div', { style: { fontSize: '12px', lineHeight: '1.5', color: 'var(--sw-mut)' } },
                  '个别宽表或大图需横向/A3 排版时，直接在章节编辑器工具栏切换横向页面，或让工作台助手将该表设为横向即可'),
                (d.image.pageRules?.length ?? 0) > 0
                  ? h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap', padding: '5px 8px', borderRadius: '6px', background: 'var(--sw-soft)', border: '1px solid var(--sw-hairline, var(--sw-line))', fontSize: '12px', color: 'var(--sw-ink)' } },
                    h('span', null, `当前格式含 ${String(d.image.pageRules?.length ?? 0)} 条历史图表自动分幅规则（渲染与导出仍生效）`),
                    h('button', {
                      type: 'button',
                      className: 'sw-mini',
                      onClick: () => patchDraft((p) => ({
                        ...p,
                        image: { ...p.image, pageRules: [] },
                      })),
                    }, '清空历史规则'),
                  )
                  : null,
              ),
            )),
            // 6. 页眉页脚
            renderSectionCard('grp-hf', 'hf', '页眉页脚', (d) => {
              const tocFooter: OoxmlTocFooterStyle = d.toc.footer ?? {}
              const tocPageNum: PageNumberFormat = d.toc.pageNumber ?? 'lowerRoman'
              const patchTocFooter = (patch: Partial<OoxmlTocFooterStyle>) => {
                patchDraft((p) => {
                  const nextF: OoxmlTocFooterStyle = { ...(p.toc.footer ?? {}), ...patch }
                  if (!nextF.font) delete nextF.font
                  if (!nextF.westFont) delete nextF.westFont
                  if (nextF.size == null) delete nextF.size
                  if (!nextF.align) delete nextF.align
                  return {
                    ...p,
                    toc: {
                      ...p.toc,
                      ...(Object.keys(nextF).length > 0 ? { footer: nextF } : { footer: undefined }),
                    },
                  }
                })
              }
              const followFontOpts = (cur: string, followLabel: string) => [
                { value: '', label: followLabel },
                ...fontOptions(cur, [...CN_FONTS, ...WEST_FONTS]).map((f) => ({ value: f, label: f })),
              ]
              const followSizeOpts = (cur: number | undefined, followLabel: string) => [
                { value: '', label: followLabel },
                ...(cur != null ? sizeOptions(cur) : WORD_SIZES).map((s) => ({ value: String(s.pt), label: s.label })),
              ]
              const tocSelBtnCls = 'sw-mini'

              return h('div', { className: 'sw-fmt-card-b' },
                h('div', { style: { display: 'flex', gap: '12px', flexWrap: 'wrap' } },
                  h('label', { className: 'sw-fmt-chk' },
                    h('input', { type: 'checkbox', checked: d.header.enabled !== false, onChange: (e: Event) => patchDraft((p) => ({ ...p, header: { ...p.header, enabled: (e.target as HTMLInputElement).checked } })) }),
                    '启用页眉',
                  ),
                  h('label', { className: 'sw-fmt-chk' },
                    h('input', { type: 'checkbox', checked: d.header.underline !== false, onChange: (e: Event) => patchDraft((p) => ({ ...p, header: { ...p.header, underline: (e.target as HTMLInputElement).checked } })) }),
                    '页眉底线',
                  ),
                  h('label', { className: 'sw-fmt-chk' },
                    h('input', { type: 'checkbox', checked: d.header.showOnToc === true, onChange: (e: Event) => patchDraft((p) => ({ ...p, header: { ...p.header, showOnToc: (e.target as HTMLInputElement).checked } })) }),
                    '目录页显示页眉',
                  ),
                ),
                h('div', { style: { display: 'grid', gridTemplateColumns: '1fr 1fr 68px', gap: '6px' } },
                  h('label', { style: labelStyle }, '页眉字体',
                    renderFmtSelect({
                      ariaLabel: '页眉字体',
                      value: d.header.font ?? '宋体',
                      options: fontOptions(d.header.font ?? '宋体', CN_FONTS).map((f) => ({ value: f, label: f })),
                      onChange: (v) => patchDraft((p) => ({ ...p, header: { ...p.header, font: v } })),
                    }),
                  ),
                  h('label', { style: labelStyle }, '页眉字号',
                    renderFmtSelect({
                      ariaLabel: '页眉字号',
                      value: String(d.header.size ?? 9),
                      options: sizeOptions(d.header.size ?? 9).map((s) => ({ value: String(s.pt), label: s.label })),
                      onChange: (v) => patchDraft((p) => ({ ...p, header: { ...p.header, size: Number(v) } })),
                    }),
                  ),
                  h('label', { style: labelStyle }, '对齐',
                    renderFmtSelect({
                      ariaLabel: '页眉对齐',
                      value: d.header.align ?? 'right',
                      options: [
                        { value: 'left', label: '左' },
                        { value: 'center', label: '中' },
                        { value: 'right', label: '右' },
                      ],
                      onChange: (v) => patchDraft((p) => ({ ...p, header: { ...p.header, align: v as 'left' | 'center' | 'right' } })),
                      align: 'right',
                      menuMinWidth: 96,
                    }),
                  ),
                ),
                h('div', { style: { display: 'grid', gridTemplateColumns: '1fr auto', gap: '6px', alignItems: 'end' } },
                  h('label', { style: labelStyle }, '页眉模板',
                    h('input', {
                      ref: headerInputRef,
                      style: inputStyle,
                      placeholder: '留空默认用项目名称，支持 {{...}}',
                      value: d.header.text ?? '',
                      onSelect: (e: Event) => {
                        const el = e.target as HTMLInputElement
                        if (typeof el.selectionStart === 'number' && typeof el.selectionEnd === 'number') {
                          headerSelRef.current = { start: el.selectionStart, end: el.selectionEnd }
                        }
                      },
                      onKeyUp: (e: Event) => {
                        const el = e.target as HTMLInputElement
                        if (typeof el.selectionStart === 'number' && typeof el.selectionEnd === 'number') {
                          headerSelRef.current = { start: el.selectionStart, end: el.selectionEnd }
                        }
                      },
                      onClick: (e: Event) => {
                        const el = e.target as HTMLInputElement
                        if (typeof el.selectionStart === 'number' && typeof el.selectionEnd === 'number') {
                          headerSelRef.current = { start: el.selectionStart, end: el.selectionEnd }
                        }
                      },
                      onChange: (e: Event) => {
                        const el = e.target as HTMLInputElement
                        if (typeof el.selectionStart === 'number' && typeof el.selectionEnd === 'number') {
                          headerSelRef.current = { start: el.selectionStart, end: el.selectionEnd }
                        }
                        patchDraft((p) => ({ ...p, header: { ...p.header, enabled: true, text: el.value } }))
                      },
                    }),
                  ),
                  h(HeaderFieldInsertMenu, {
                    formFields: headerFormFields,
                    label: '插入字段',
                    title: '插入表单变量字段',
                    onInsert: (token) => {
                      const el = headerInputRef.current
                      const curText = d.header.text ?? ''
                      const hasLiveSel = el != null && typeof el.selectionStart === 'number' && typeof el.selectionEnd === 'number' && document.activeElement === el
                      const s = hasLiveSel
                        ? (el.selectionStart as number)
                        : (headerSelRef.current != null ? Math.min(headerSelRef.current.start, curText.length) : curText.length)
                      const e = hasLiveSel
                        ? (el.selectionEnd as number)
                        : (headerSelRef.current != null ? Math.min(headerSelRef.current.end, curText.length) : curText.length)
                      const nextPos = s + token.length
                      headerSelRef.current = { start: nextPos, end: nextPos }
                      patchDraft((p) => {
                        const prev = p.header.text ?? ''
                        const start = Math.max(0, Math.min(s, prev.length))
                        const end = Math.max(start, Math.min(e, prev.length))
                        return {
                          ...p,
                          header: { ...p.header, enabled: true, text: prev.slice(0, start) + token + prev.slice(end) },
                        }
                      })
                      if (el != null && typeof requestAnimationFrame === 'function') {
                        requestAnimationFrame(() => {
                          el.focus({ preventScroll: true })
                          try { el.setSelectionRange(nextPos, nextPos) } catch { /* ignore */ }
                        })
                      }
                    },
                  }),
                ),
                h('div', { style: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '6px' } },
                  h('label', { style: labelStyle }, '页码起始',
                    renderFmtSelect({
                      ariaLabel: '页码起始',
                      value: d.page.pageNumberStart === 1 ? '1' : 'continue',
                      options: [
                        { value: '1', label: '从 1 开始' },
                        { value: 'continue', label: '接上节续编' },
                      ],
                      onChange: (v) => patchDraft((p) => ({ ...p, page: { ...p.page, pageNumberStart: v === '1' ? 1 : undefined } })),
                    }),
                  ),
                  h('label', { style: labelStyle }, '页脚文字',
                    h('input', { style: inputStyle, value: d.footer.text ?? '', onChange: (e: Event) => patchDraft((p) => ({ ...p, footer: { ...p.footer, enabled: true, text: (e.target as HTMLInputElement).value } })) }),
                  ),
                ),
                h('div', { style: { display: 'grid', gridTemplateColumns: '1fr 1fr 68px', gap: '6px' } },
                  h('label', { style: labelStyle }, '页脚字体',
                    renderFmtSelect({
                      ariaLabel: '页脚字体',
                      value: d.footer.font ?? '宋体',
                      options: fontOptions(d.footer.font ?? '宋体', CN_FONTS).map((f) => ({ value: f, label: f })),
                      onChange: (v) => patchDraft((p) => ({ ...p, footer: { ...p.footer, font: v } })),
                    }),
                  ),
                  h('label', { style: labelStyle }, '页脚字号',
                    renderFmtSelect({
                      ariaLabel: '页脚字号',
                      value: String(d.footer.size ?? 9),
                      options: sizeOptions(d.footer.size ?? 9).map((s) => ({ value: String(s.pt), label: s.label })),
                      onChange: (v) => patchDraft((p) => ({ ...p, footer: { ...p.footer, size: Number(v) } })),
                    }),
                  ),
                  h('label', { style: labelStyle }, '页脚对齐',
                    renderFmtSelect({
                      ariaLabel: '页脚对齐',
                      value: d.footer.align ?? 'center',
                      options: [
                        { value: 'left', label: '左' },
                        { value: 'center', label: '中' },
                        { value: 'right', label: '右' },
                      ],
                      onChange: (v) => patchDraft((p) => ({ ...p, footer: { ...p.footer, align: v as 'left' | 'center' | 'right' } })),
                      align: 'right',
                      menuMinWidth: 96,
                    }),
                  ),
                ),
                // 目录页码（目录页自身页脚）
                h('div', { className: 'sw-fmt-subbox', style: { gap: '6px' } },
                  h('div', { className: 'sw-fmt-subbox-h' }, '目录页码（目录页自身页脚）'),
                  h('div', { style: { display: 'grid', gridTemplateColumns: tocPageNum === 'none' ? '1fr' : '1.35fr 1fr', gap: '6px', alignItems: 'end' } },
                    h('label', { style: labelStyle }, '页码格式',
                      h(ToolbarSelect, {
                        btnClassName: tocSelBtnCls,
                        compact: true,
                        ariaLabel: '目录页码格式',
                        value: tocPageNum,
                        options: [
                          { value: 'none', label: '不显示' },
                          { value: 'lowerRoman', label: '小写罗马 i, ii' },
                          { value: 'upperRoman', label: '大写罗马 I, II' },
                          { value: 'decimal', label: '阿拉伯数字 1, 2' },
                        ],
                        onChange: (v) => patchDraft((p) => ({ ...p, toc: { ...p.toc, pageNumber: v as PageNumberFormat } })),
                      }),
                    ),
                    tocPageNum !== 'none'
                      ? h('label', { style: labelStyle }, '对齐',
                        h(ToolbarSelect, {
                          btnClassName: tocSelBtnCls,
                          compact: true,
                          ariaLabel: '目录页脚对齐',
                          value: tocFooter.align ?? '',
                          options: [
                            { value: '', label: '跟随全局' },
                            { value: 'left', label: '左对齐' },
                            { value: 'center', label: '居中' },
                            { value: 'right', label: '右对齐' },
                          ],
                          onChange: (v) => patchTocFooter({ align: (v || undefined) as OoxmlTocFooterStyle['align'] }),
                        }),
                      )
                      : null,
                  ),
                  tocPageNum !== 'none'
                    ? h('div', { style: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '6px', alignItems: 'end' } },
                      h('label', { style: labelStyle }, '页脚字体',
                        h(ToolbarSelect, {
                          btnClassName: tocSelBtnCls,
                          compact: true,
                          ariaLabel: '目录页脚字体',
                          value: tocFooter.font ?? '',
                          options: followFontOpts(tocFooter.font ?? '', '跟随全局'),
                          onChange: (v) => patchTocFooter({ font: v || undefined }),
                        }),
                      ),
                      h('label', { style: labelStyle }, '页脚字号',
                        h(ToolbarSelect, {
                          btnClassName: tocSelBtnCls,
                          compact: true,
                          ariaLabel: '目录页脚字号',
                          value: tocFooter.size != null ? String(tocFooter.size) : '',
                          options: followSizeOpts(tocFooter.size, '跟随全局'),
                          onChange: (v) => patchTocFooter({ size: v ? Number(v) : undefined }),
                        }),
                      ),
                    )
                    : null,
                ),
              )
            }),
            // 7. 目录
            renderSectionCard('grp-toc', 'toc', '目录', (d) => {
              const tocHead = d.toc.styles?.heading ?? {}
              const tocLevels = d.toc.styles?.levels ?? []
              const tocFt: OoxmlTableOfFiguresStyle = d.toc.styles?.figureTable ?? {}
              const tocEntryPn: OoxmlTocPageNumberStyle = d.toc.styles?.pageNumber ?? {}
              const showEntryPageNums = d.toc.showPageNumbers !== false
              const tocTabLeader: TocTabLeader = d.toc.tabLeader ?? 'dot'
              const maxStyleLevel = Math.min(4, Math.max(3, d.toc.maxLevel ?? 3))
              const styleLevels = Array.from({ length: maxStyleLevel }, (_, i) => i + 1)

              const patchTocHead = (patch: Partial<NonNullable<NonNullable<DocFormatRecord['toc']['styles']>['heading']>>) => {
                patchDraft((p) => ({
                  ...p,
                  toc: {
                    ...p.toc,
                    styles: {
                      ...(p.toc.styles ?? {}),
                      heading: { ...(p.toc.styles?.heading ?? {}), ...patch },
                    },
                  },
                }))
              }
              const patchTocLevel = (lv: number, patch: Partial<OoxmlTocLevelStyle>) => {
                patchDraft((p) => {
                  const baseArr = Array.isArray(p.toc.styles?.levels) ? p.toc.styles!.levels.map((x) => ({ ...x })) : []
                  while (baseArr.length < maxStyleLevel) {
                    const idx = baseArr.length + 1
                    baseArr.push({ level: idx, font: idx === 1 ? '黑体' : '宋体', size: idx === 1 ? 12 : 10.5, bold: idx === 1, lineSpacing: 1.3 })
                  }
                  const targetIdx = baseArr.findIndex((x) => x.level === lv)
                  const realIdx = targetIdx >= 0 ? targetIdx : lv - 1
                  baseArr[realIdx] = { ...baseArr[realIdx], level: lv, ...patch }
                  return {
                    ...p,
                    toc: {
                      ...p.toc,
                      styles: { ...(p.toc.styles ?? {}), levels: baseArr },
                    },
                  }
                })
              }
              const patchTocFigureTable = (patch: Partial<OoxmlTableOfFiguresStyle>) => {
                patchDraft((p) => ({
                  ...p,
                  toc: {
                    ...p.toc,
                    styles: {
                      ...(p.toc.styles ?? {}),
                      figureTable: { ...(p.toc.styles?.figureTable ?? {}), ...patch },
                    },
                  },
                }))
              }
              const patchTocEntryPn = (patch: Partial<OoxmlTocPageNumberStyle>) => {
                patchDraft((p) => {
                  const nextPn: OoxmlTocPageNumberStyle = { ...(p.toc.styles?.pageNumber ?? {}), ...patch }
                  if (!nextPn.font) delete nextPn.font
                  if (!nextPn.westFont) delete nextPn.westFont
                  if (nextPn.size == null) delete nextPn.size
                  if (nextPn.bold === undefined) delete nextPn.bold
                  return {
                    ...p,
                    toc: {
                      ...p.toc,
                      styles: {
                        ...(p.toc.styles ?? {}),
                        ...(Object.keys(nextPn).length > 0 ? { pageNumber: nextPn } : { pageNumber: undefined }),
                      },
                    },
                  }
                })
              }

              const cnFontOpts = (cur: string) => fontOptions(cur, CN_FONTS).map((f) => ({ value: f, label: f }))
              const westFontOpts = (cur: string) => [
                { value: '', label: '跟随正文' },
                ...fontOptions(cur, WEST_FONTS).map((f) => ({ value: f, label: f })),
              ]
              const sizeOpts = (cur: number) => sizeOptions(cur).map((s) => ({ value: String(s.pt), label: s.label }))
              const followFontOpts = (cur: string, followLabel: string) => [
                { value: '', label: followLabel },
                ...fontOptions(cur, [...CN_FONTS, ...WEST_FONTS]).map((f) => ({ value: f, label: f })),
              ]
              const followSizeOpts = (cur: number | undefined, followLabel: string) => [
                { value: '', label: followLabel },
                ...(cur != null ? sizeOptions(cur) : WORD_SIZES).map((s) => ({ value: String(s.pt), label: s.label })),
              ]
              const tocSelBtnCls = 'sw-mini'

              return h('div', { className: 'sw-fmt-card-b' },
                h('div', { style: { display: 'flex', gap: '12px', flexWrap: 'wrap' } },
                  h('label', { className: 'sw-fmt-chk' },
                    h('input', { type: 'checkbox', checked: d.toc.enabled !== false, onChange: (e: Event) => patchDraft((p) => ({ ...p, toc: { ...p.toc, enabled: (e.target as HTMLInputElement).checked } })) }),
                    '生成目录',
                  ),
                  h('label', { className: 'sw-fmt-chk' },
                    h('input', { type: 'checkbox', checked: d.toc.listOfFigures === true, onChange: (e: Event) => patchDraft((p) => ({ ...p, toc: { ...p.toc, listOfFigures: (e.target as HTMLInputElement).checked } })) }),
                    '附带图目录',
                  ),
                  h('label', { className: 'sw-fmt-chk' },
                    h('input', { type: 'checkbox', checked: d.toc.listOfTables === true, onChange: (e: Event) => patchDraft((p) => ({ ...p, toc: { ...p.toc, listOfTables: (e.target as HTMLInputElement).checked } })) }),
                    '附带表目录',
                  ),
                ),
                h('div', { style: { display: 'grid', gridTemplateColumns: '1fr 80px', gap: '6px' } },
                  h('label', { style: labelStyle }, '目录标题', h('input', { style: inputStyle, value: d.toc.title ?? '目  录', onChange: (e: Event) => patchDraft((p) => ({ ...p, toc: { ...p.toc, title: (e.target as HTMLInputElement).value } })) })),
                  h('label', { style: labelStyle }, '最大层级', h('input', { type: 'number', min: 1, max: 9, style: inputStyle, value: d.toc.maxLevel ?? 3, onChange: (e: Event) => patchDraft((p) => ({ ...p, toc: { ...p.toc, maxLevel: Number((e.target as HTMLInputElement).value) } })) })),
                ),
                (d.toc.listOfFigures === true || d.toc.listOfTables === true)
                  ? h('div', { style: { display: 'grid', gridTemplateColumns: d.toc.listOfFigures === true && d.toc.listOfTables === true ? '1fr 1fr' : '1fr', gap: '6px' } },
                    d.toc.listOfFigures === true
                      ? h('label', { style: labelStyle }, '图目录标题', h('input', {
                        style: inputStyle,
                        placeholder: '默认：图目录',
                        value: d.toc.listOfFiguresTitle ?? '图目录',
                        onChange: (e: Event) => patchDraft((p) => ({ ...p, toc: { ...p.toc, listOfFiguresTitle: (e.target as HTMLInputElement).value } })),
                      }))
                      : null,
                    d.toc.listOfTables === true
                      ? h('label', { style: labelStyle }, '表目录标题', h('input', {
                        style: inputStyle,
                        placeholder: '默认：表目录',
                        value: d.toc.listOfTablesTitle ?? '表目录',
                        onChange: (e: Event) => patchDraft((p) => ({ ...p, toc: { ...p.toc, listOfTablesTitle: (e.target as HTMLInputElement).value } })),
                      }))
                      : null,
                  )
                  : null,
                // 目录条目页码与前导符
                h('div', { className: 'sw-fmt-subbox', style: { gap: '6px' } },
                  h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' } },
                    h('span', { className: 'sw-fmt-subbox-h' }, '目录条目页码与前导符'),
                    h('label', { className: 'sw-fmt-chk' },
                      h('input', {
                        type: 'checkbox',
                        checked: showEntryPageNums,
                        onChange: (e: Event) => patchDraft((p) => ({ ...p, toc: { ...p.toc, showPageNumbers: (e.target as HTMLInputElement).checked } })),
                      }),
                      '显示条目页码',
                    ),
                  ),
                  showEntryPageNums
                    ? [
                      h('div', { key: 'epn-r1', style: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '6px', alignItems: 'end' } },
                        h('label', { style: labelStyle }, '前导符',
                          h(ToolbarSelect, {
                            btnClassName: tocSelBtnCls,
                            compact: true,
                            ariaLabel: '目录前导符',
                            value: tocTabLeader,
                            options: [
                              { value: 'dot', label: '点线 ......' },
                              { value: 'hyphen', label: '短横线 ------' },
                              { value: 'underscore', label: '下划线 ______' },
                              { value: 'none', label: '无' },
                            ],
                            onChange: (v) => patchDraft((p) => ({ ...p, toc: { ...p.toc, tabLeader: v as TocTabLeader } })),
                          }),
                        ),
                        h('label', { style: labelStyle }, '条目页码字体',
                          h(ToolbarSelect, {
                            btnClassName: tocSelBtnCls,
                            compact: true,
                            ariaLabel: '条目页码字体',
                            value: tocEntryPn.font ?? '',
                            options: followFontOpts(tocEntryPn.font ?? '', '跟随条目'),
                            onChange: (v) => patchTocEntryPn({ font: v || undefined, westFont: v || undefined }),
                          }),
                        ),
                      ),
                      h('div', { key: 'epn-r2', style: { display: 'grid', gridTemplateColumns: '1fr 30px', gap: '6px', alignItems: 'end' } },
                        h('label', { style: labelStyle }, '条目页码字号',
                          h(ToolbarSelect, {
                            btnClassName: tocSelBtnCls,
                            compact: true,
                            ariaLabel: '条目页码字号',
                            value: tocEntryPn.size != null ? String(tocEntryPn.size) : '',
                            options: followSizeOpts(tocEntryPn.size, '跟随条目'),
                            onChange: (v) => patchTocEntryPn({ size: v ? Number(v) : undefined }),
                          }),
                        ),
                        h('button', {
                          type: 'button',
                          className: 'sw-fmt-boldbtn' + (tocEntryPn.bold === true ? ' on' : ''),
                          title: '条目页码加粗',
                          onClick: () => patchTocEntryPn({ bold: tocEntryPn.bold === true ? undefined : true }),
                        }, 'B'),
                      ),
                    ]
                    : null,
                ),
                h('button', {
                  type: 'button',
                  className: 'sw-fmt-subtoggle' + (tocStylesOpen ? ' is-open' : ''),
                  'aria-expanded': tocStylesOpen,
                  onClick: () => setTocStylesOpen((v) => !v),
                }, (tocStylesOpen ? '▾ ' : '▸ ') + `目录标题、1–${maxStyleLevel} 级条目与图/表目录样式`),
                tocStylesOpen
                  ? h('div', { className: 'sw-fmt-subbox' },
                    h('div', { className: 'sw-fmt-subbox-h' }, '目录标题样式'),
                    h('div', { className: 'sw-fmt-toc-item' },
                      h('div', { className: 'sw-fmt-toc-r1 no-badge' },
                        h(ToolbarSelect, {
                          btnClassName: tocSelBtnCls,
                          compact: true,
                          ariaLabel: '目录标题中文字体',
                          value: tocHead.font ?? '黑体',
                          options: cnFontOpts(tocHead.font ?? '黑体'),
                          onChange: (v) => patchTocHead({ font: v }),
                        }),
                        h(ToolbarSelect, {
                          btnClassName: tocSelBtnCls,
                          compact: true,
                          ariaLabel: '目录标题西文字体',
                          value: tocHead.westFont ?? '',
                          options: westFontOpts(tocHead.westFont ?? ''),
                          onChange: (v) => patchTocHead({ westFont: v || undefined }),
                        }),
                        h(ToolbarSelect, {
                          btnClassName: tocSelBtnCls,
                          compact: true,
                          ariaLabel: '目录标题字号',
                          value: String(tocHead.size ?? 16),
                          options: sizeOpts(tocHead.size ?? 16),
                          onChange: (v) => patchTocHead({ size: Number(v) }),
                        }),
                        h('button', {
                          type: 'button',
                          className: 'sw-fmt-boldbtn' + (tocHead.bold !== false ? ' on' : ''),
                          title: '目录标题加粗',
                          onClick: () => patchTocHead({ bold: tocHead.bold === false }),
                        }, 'B'),
                      ),
                      h('div', { className: 'sw-fmt-toc-r2' },
                        h('label', { className: 'sw-fmt-toc-field' },
                          h('span', null, '对齐'),
                          h(ToolbarSelect, {
                            btnClassName: tocSelBtnCls,
                            compact: true,
                            ariaLabel: '目录标题对齐',
                            value: tocHead.align ?? 'center',
                            options: [
                              { value: 'left', label: '左对齐' },
                              { value: 'center', label: '居中' },
                              { value: 'right', label: '右对齐' },
                            ],
                            onChange: (v) => patchTocHead({ align: v as TextAlign }),
                          }),
                        ),
                        h('label', { className: 'sw-fmt-toc-field' },
                          h('span', null, '行距 (倍)'),
                          h('input', {
                            type: 'number',
                            step: '0.05',
                            style: inputStyle,
                            title: '目录标题行距(倍)',
                            value: tocHead.lineSpacing ?? 1.5,
                            onChange: (e: Event) => patchTocHead({ lineSpacing: Number((e.target as HTMLInputElement).value) }),
                          }),
                        ),
                      ),
                    ),
                    h('div', { className: 'sw-fmt-subbox-h', style: { marginTop: '4px' } }, `1–${maxStyleLevel} 级目录条目样式`),
                    ...styleLevels.map((lv) => {
                      const ls = tocLevels.find((x) => x.level === lv) ?? tocLevels[lv - 1] ?? {
                        level: lv, font: lv === 1 ? '黑体' : '宋体', size: lv === 1 ? 12 : 10.5, bold: lv === 1, lineSpacing: 1.3,
                      }
                      const defIndent = Number(((lv - 1) * 0.42).toFixed(2))
                      return h('div', { key: 'toclv-' + String(lv), className: 'sw-fmt-toc-item' },
                        h('div', { className: 'sw-fmt-toc-r1' },
                          h('span', { className: 'sw-fmt-hlv' }, `L${lv}`),
                          h(ToolbarSelect, {
                            btnClassName: tocSelBtnCls,
                            compact: true,
                            ariaLabel: `${lv} 级目录中文字体`,
                            value: ls.font ?? (lv === 1 ? '黑体' : '宋体'),
                            options: cnFontOpts(ls.font ?? (lv === 1 ? '黑体' : '宋体')),
                            onChange: (v) => patchTocLevel(lv, { font: v }),
                          }),
                          h(ToolbarSelect, {
                            btnClassName: tocSelBtnCls,
                            compact: true,
                            ariaLabel: `${lv} 级目录西文字体`,
                            value: ls.westFont ?? '',
                            options: westFontOpts(ls.westFont ?? ''),
                            onChange: (v) => patchTocLevel(lv, { westFont: v || undefined }),
                          }),
                          h(ToolbarSelect, {
                            btnClassName: tocSelBtnCls,
                            compact: true,
                            ariaLabel: `${lv} 级目录字号`,
                            value: String(ls.size ?? (lv === 1 ? 12 : 10.5)),
                            options: sizeOpts(ls.size ?? (lv === 1 ? 12 : 10.5)),
                            onChange: (v) => patchTocLevel(lv, { size: Number(v) }),
                          }),
                          h('button', {
                            type: 'button',
                            className: 'sw-fmt-boldbtn' + (ls.bold === true ? ' on' : ''),
                            title: `${lv} 级目录加粗`,
                            onClick: () => patchTocLevel(lv, { bold: ls.bold !== true }),
                          }, 'B'),
                        ),
                        h('div', { className: 'sw-fmt-toc-r2 with-badge' },
                          h('label', { className: 'sw-fmt-toc-field' },
                            h('span', null, '左缩进 (cm)'),
                            h('input', {
                              type: 'number',
                              step: '0.1',
                              min: 0,
                              max: 6,
                              style: inputStyle,
                              title: `${lv} 级目录左缩进（cm）`,
                              value: ls.leftIndentCm ?? defIndent,
                              onChange: (e: Event) => patchTocLevel(lv, { leftIndentCm: Number((e.target as HTMLInputElement).value) }),
                            }),
                          ),
                          h('label', { className: 'sw-fmt-toc-field' },
                            h('span', null, '行距 (倍)'),
                            h('input', {
                              type: 'number',
                              step: '0.05',
                              style: inputStyle,
                              title: `${lv} 级目录行距（倍）`,
                              value: ls.lineSpacing ?? 1.3,
                              onChange: (e: Event) => patchTocLevel(lv, { lineSpacing: Number((e.target as HTMLInputElement).value) }),
                            }),
                          ),
                        ),
                      )
                    }),
                    h('div', { className: 'sw-fmt-subbox-h', style: { marginTop: '4px' } }, '图/表目录条目样式'),
                    h('div', { className: 'sw-fmt-toc-item' },
                      h('div', { className: 'sw-fmt-toc-r1' },
                        h('span', { className: 'sw-fmt-hlv' }, '图表'),
                        h(ToolbarSelect, {
                          btnClassName: tocSelBtnCls,
                          compact: true,
                          ariaLabel: '图/表目录中文字体',
                          value: tocFt.font ?? '宋体',
                          options: cnFontOpts(tocFt.font ?? '宋体'),
                          onChange: (v) => patchTocFigureTable({ font: v }),
                        }),
                        h(ToolbarSelect, {
                          btnClassName: tocSelBtnCls,
                          compact: true,
                          ariaLabel: '图/表目录西文字体',
                          value: tocFt.westFont ?? '',
                          options: westFontOpts(tocFt.westFont ?? ''),
                          onChange: (v) => patchTocFigureTable({ westFont: v || undefined }),
                        }),
                        h(ToolbarSelect, {
                          btnClassName: tocSelBtnCls,
                          compact: true,
                          ariaLabel: '图/表目录字号',
                          value: String(tocFt.size ?? 10.5),
                          options: sizeOpts(tocFt.size ?? 10.5),
                          onChange: (v) => patchTocFigureTable({ size: Number(v) }),
                        }),
                        h('button', {
                          type: 'button',
                          className: 'sw-fmt-boldbtn' + (tocFt.bold === true ? ' on' : ''),
                          title: '图/表目录条目加粗',
                          onClick: () => patchTocFigureTable({ bold: tocFt.bold !== true }),
                        }, 'B'),
                      ),
                      h('div', { className: 'sw-fmt-toc-r2 with-badge' },
                        h('label', { className: 'sw-fmt-toc-field' },
                          h('span', null, '左缩进 (cm)'),
                          h('input', {
                            type: 'number',
                            step: '0.1',
                            min: 0,
                            max: 6,
                            style: inputStyle,
                            title: '图/表目录左缩进（cm）',
                            value: tocFt.leftIndentCm ?? 0,
                            onChange: (e: Event) => patchTocFigureTable({ leftIndentCm: Number((e.target as HTMLInputElement).value) }),
                          }),
                        ),
                        h('label', { className: 'sw-fmt-toc-field' },
                          h('span', null, '行距 (倍)'),
                          h('input', {
                            type: 'number',
                            step: '0.05',
                            style: inputStyle,
                            title: '图/表目录行距（倍）',
                            value: tocFt.lineSpacing ?? 1.25,
                            onChange: (e: Event) => patchTocFigureTable({ lineSpacing: Number((e.target as HTMLInputElement).value) }),
                          }),
                        ),
                      ),
                    ),
                  )
                  : null,
              )
            }),
          ) : null

  const zoomOptions = [
    {
      value: 'auto',
      label: '自适应',
      title: `自适应宽度（当前约 ${Math.round(effectiveZoom * 100)}%，支持 Ctrl+滚轮自由缩放）`,
    },
    { value: '0.6', label: '60%', title: '固定缩放 60%' },
    { value: '0.85', label: '85%', title: '固定缩放 85%' },
    { value: '1', label: '100%', title: '固定缩放 100%' },
  ]

  const desktopWinControlsEl = h(SplitModalWinControls, {
    fullscreen: isFullscreen,
    help: helpBtnEl,
    onToggleFullscreen: toggleFullscreen,
    onClose: handleClose,
  })

  const desktopMainEmpty = !isProjectMode && draft == null && !creatorOpen
  const desktopActiveTitle = isProjectMode
    ? (projectBaseFormat?.name ?? '本项目排版格式')
    : (draft?.name ?? selectedMeta?.name ?? (creatorOpen ? '新建格式' : '格式管理'))

  const desktopMainHeaderLeftEl = [
    !isProjectMode && props.mode === 'project' && canProjectMode
      ? h(UiButton, {
        key: 'back-proj',
        variant: 'soft',
        size: 'sm',
        disabled: busy,
        onClick: () => guardUnsaved(() => {
          setCreatorOpen(false)
          setEditorMode('project')
        }),
      }, '← 本项目')
      : null,
    h('span', { key: 'fmt-t', className: 'sw-fmt-main-title', title: desktopActiveTitle }, desktopActiveTitle),
    dirty
      ? h(UiBadge, { key: 'st', tone: 'amber', size: 'sm' }, '未保存')
      : draft
        ? h(UiBadge, { key: 'st', tone: 'green', size: 'sm' }, '已保存')
        : null,
    isProjectMode
      ? (activeProjectCustomSections.length > 0
        ? h(UiBadge, { key: 'cnt', tone: 'blue', size: 'sm' }, `已定制 ${activeProjectCustomSections.length} 项`)
        : null)
      : (isEditingDefault
        ? h(UiBadge, { key: 'def', tone: 'blue', size: 'sm' }, '默认样式')
        : selectedMeta?.builtin === true
          ? h(UiBadge, { key: 'bi', tone: 'neutral', size: 'sm' }, '内置')
          : null),
    draft != null
      ? h('div', { key: 'anchors', ref: anchorBarRef, className: 'sw-fmt-main-anchors', role: 'navigation', 'aria-label': '排版分区快捷跳转' },
        ...GROUPS.map((g) => {
          const activeOvr = !isEditingDefault && isSectionEffectivelyCustomized(g.sec)
          return h('button', {
            key: g.id,
            type: 'button',
            className: 'sw-fmt-anchor-btn' + (activeGroup === g.id ? ' on' : '') + (activeOvr ? ' is-ovr' : ''),
            title: g.label,
            onClick: () => jumpToGroup(g.id),
          }, g.shortLabel + (activeOvr ? ' •' : ''))
        }),
      )
      : null,
  ]

  const desktopMainHeaderActionsEl = h(UiButton, {
    variant: 'primary',
    size: 'sm',
    disabled: busy || !draft,
    onClick: () => void onSave(),
  }, h(UiIcon, { name: 'save' }), busy ? '保存中…' : (isProjectMode ? '保存（仅本项目）' : '保存'))

  const desktopDualBodyEl = h('div', {
    className: 'sw-fmt-body sw-fmt-dual',
    style: clampedMidW != null ? ({ '--sw-fmt-mid-w': String(clampedMidW) + 'px' } as Record<string, string>) : undefined,
  },
    h('div', { ref: midRef, className: 'sw-fmt-mid' },
      feedbackBannerEl,
      unsavedBannerEl,
      deleteBannerEl,
      projectResetBannerEl,
      saveAsGlobalPanelEl,
      !isProjectMode ? creatorPanelEl : null,
      formCardsEl ?? (!creatorOpen ? h(UiEmptyState, { title: '从左侧选择一套格式开始查看或编辑' }) : null),
    ),
    h('div', {
      className: 'sw-fmt-dragh' + (draggingSplit ? ' dragging' : ''),
      role: 'separator',
      'aria-orientation': 'vertical',
      'aria-label': '拖拽调整参数配置区与实时预览区宽度（双击恢复默认）',
      title: '左右拖拽调整配置区与预览区宽度，双击恢复默认',
      onPointerDown: onSplitPointerDown,
      onDoubleClick: onSplitDoubleClick,
    }),
    h('div', { ref: prevRef, className: 'sw-fmt-prev' },
      h('div', { ref: prevWrapRef, style: { flex: 1, minHeight: 0, overflow: 'hidden', display: 'flex', flexDirection: 'column' } },
        previewFormat
          ? h(DocPagePreview, { format: previewFormat, scale: effectiveZoom, baseWidthPx: pageWidthPx, sample: DOC_PAGE_SAMPLE, headerFormFields })
          : h(UiEmptyState, { title: '选择格式后在此实时预览 A4 排版效果' }),
      ),
      previewFormat
        ? h(FloatingHoverPill, { ariaLabel: '预览缩放控制' },
          h(UiSegmented<string>, {
            size: 'sm',
            role: 'group',
            ariaLabel: '预览缩放',
            value: String(zoom),
            options: zoomOptions,
            onChange: (v) => setZoom(v === 'auto' ? 'auto' : Number(v)),
          }),
        )
        : null,
    ),
  )

  return h(Sheet, {
    bare: !isMobile,
    title: isProjectMode ? '本项目排版格式' : '全局格式管理',
    className: 'sw-covlib-sheet sw-fmt-sheet' + fsCls + (!isMobile ? ' sw-split-sheet' : ''),
    wrapClassName: 'sw-mgr-fullwrap' + fsCls + overCls,
    onClose: handleClose,
    subMeta: isMobile
      ? (isProjectMode
        ? [
          dirty
            ? h(UiBadge, { key: 'st', tone: 'amber', size: 'sm' }, '未保存')
            : draft
              ? h(UiBadge, { key: 'st', tone: 'green', size: 'sm' }, '已保存')
              : null,
          activeProjectCustomSections.length > 0
            ? h(UiBadge, { key: 'cnt', tone: 'blue', size: 'sm' }, `已定制 ${activeProjectCustomSections.length} 项`)
            : null,
        ]
        : [
          dirty
            ? h(UiBadge, { key: 'st', tone: 'amber', size: 'sm' }, '未保存')
            : draft
              ? h(UiBadge, { key: 'st', tone: 'green', size: 'sm' }, '已保存')
              : null,
          isEditingDefault
            ? h(UiBadge, { key: 'def', tone: 'blue', size: 'sm' }, '默认样式')
            : selectedMeta?.builtin === true
              ? h(UiBadge, { key: 'bi', tone: 'neutral', size: 'sm' }, '内置')
              : null,
        ])
      : undefined,
    onEscape: () => { if (pendingAction != null) { setPendingAction(null); return } if (saveGlobalOpen) { setSaveGlobalOpen(false); return } if (creatorOpen) { setCreatorOpen(false); return } if (renamingId !== '') { setRenamingId(''); return } if (isMobile && mobileTab !== 'list') { setMobileTab('list'); return } if (!isMobile && isFullscreen) { toggleFullscreen(); return } handleClose() },
    headAction: isMobile
      ? h('div', { className: 'sw-covlib-headr' },
        !isProjectMode && props.mode === 'project' && canProjectMode
          ? h(UiButton, {
            variant: 'soft',
            size: 'sm',
            disabled: busy,
            onClick: () => guardUnsaved(() => {
              setCreatorOpen(false)
              setEditorMode('project')
            }),
          }, '← 本项目')
          : null,
        h(UiButton, {
          variant: 'primary',
          size: 'sm',
          disabled: busy || !draft,
          onClick: () => void onSave(),
        }, h(UiIcon, { name: 'save' }), busy ? '保存中…' : (isProjectMode ? '保存（仅本项目）' : '保存')),
        helpBtnEl,
      )
      : undefined,
  },
    !isMobile
      ? h('div', { ref: bodyRef, className: 'sw-fmt-wrap' },
        h(SplitModalFrame, {
          isMobile: false,
          sideRef: leftRef,
          sideTitle: isProjectMode ? '本项目格式' : '格式管理',
          sideActions: isProjectMode
            ? h(UiButton, {
              variant: 'soft',
              size: 'sm',
              disabled: busy,
              title: '原地切换到全局格式库管理（不退回首页）',
              onClick: () => guardUnsaved(() => {
                setSaveGlobalOpen(false)
                setResetProjectConfirm(false)
                setEditorMode('library')
              }),
            }, '全局库 →')
            : addFormatBtnEl,
          sideTop: isProjectMode ? undefined : globalListSearchEl,
          sideBody: isProjectMode
            ? renderProjectLeftSidebar({
              leftRef,
              projectName: props.projectName,
              baseFormat: projectBaseFormat,
              activeCustomSections: activeProjectCustomSections,
              items,
              busy,
              dirty,
              isMobile: false,
              hideTopBar: true,
              onResetAll: () => setResetProjectConfirm(true),
              onOpenSaveGlobal: () => {
                setSaveGlobalName((props.projectName ? props.projectName + '专属格式' : (projectBaseFormat?.name ?? '自定义') + '（定制版）'))
                setSaveGlobalOpen(true)
              },
              onSwitchToLibrary: () => guardUnsaved(() => {
                setSaveGlobalOpen(false)
                setResetProjectConfirm(false)
                setEditorMode('library')
              }),
              onSelectBaseFormat: (fid) => guardUnsaved(() => { void onSwitchProjectBase(fid) }),
              onSelectMobileParams: () => setMobileTab('params'),
            })
            : globalListBodyEl,
          sideClassName: 'sw-fmt-left' + (isProjectMode ? ' sw-fmt-proj-left' : ''),
          mainEmpty: desktopMainEmpty,
          mainHeaderLeft: desktopMainEmpty ? undefined : desktopMainHeaderLeftEl,
          mainHeaderLeftClassName: 'sw-fmt-main-hl',
          mainHeaderActions: desktopMainEmpty ? undefined : desktopMainHeaderActionsEl,
          winControls: desktopWinControlsEl,
          body: desktopDualBodyEl,
          bodyClassName: 'sw-fmt-dual-island',
        }),
      )
      : [
        h('div', { key: 'mob-tabs', className: 'sw-fmt-mobtabs' },
          h(UiSegmented<'list' | 'params' | 'preview'>, {
            value: mobileTab,
            size: 'md',
            block: true,
            role: 'tablist',
            ariaLabel: '格式管理视图切换',
            options: [
              { value: 'list', label: '格式列表' },
              { value: 'params', label: '参数设置' },
              { value: 'preview', label: '实时预览' },
            ],
            onChange: setMobileTab,
          }),
        ),
        feedbackBannerEl,
        unsavedBannerEl,
        deleteBannerEl,
        projectResetBannerEl,
        h('div', {
          key: 'mob-body',
          ref: bodyRef,
          className: 'sw-fmt-body sw-mob-single',
        },
          mobileTab === 'list'
            ? (isProjectMode
              ? renderProjectLeftSidebar({
                leftRef,
                projectName: props.projectName,
                baseFormat: projectBaseFormat,
                activeCustomSections: activeProjectCustomSections,
                items,
                busy,
                dirty,
                isMobile: true,
                onResetAll: () => setResetProjectConfirm(true),
                onOpenSaveGlobal: () => {
                  setSaveGlobalName((props.projectName ? props.projectName + '专属格式' : (projectBaseFormat?.name ?? '自定义') + '（定制版）'))
                  setSaveGlobalOpen(true)
                  setMobileTab('params')
                },
                onSwitchToLibrary: () => guardUnsaved(() => {
                  setSaveGlobalOpen(false)
                  setResetProjectConfirm(false)
                  setEditorMode('library')
                }),
                onSelectBaseFormat: (fid) => guardUnsaved(() => {
                  void onSwitchProjectBase(fid)
                  setMobileTab('params')
                }),
                onSelectMobileParams: () => setMobileTab('params'),
              })
              : h('div', { ref: leftRef, className: 'sw-fmt-left', style: { display: 'flex', flexDirection: 'column', minHeight: 0 } },
                h('div', { className: 'sw-fmt-left-top' }, addFormatBtnEl),
                globalListSearchEl,
                globalListBodyEl,
              ))
            : null,
          mobileTab === 'params'
            ? h('div', { ref: midRef, className: 'sw-fmt-mid', style: { display: 'flex', flexDirection: 'column', minHeight: 0 } },
              h('div', { ref: anchorBarRef, className: 'sw-fmt-anchors' },
                ...GROUPS.map((g) => {
                  const activeOvr = !isEditingDefault && isSectionEffectivelyCustomized(g.sec)
                  return h('button', {
                    key: g.id,
                    type: 'button',
                    className: 'sw-fmt-anchor-btn' + (activeGroup === g.id ? ' on' : '') + (activeOvr ? ' is-ovr' : ''),
                    onClick: () => jumpToGroup(g.id),
                  }, g.label + (activeOvr ? ' •' : ''))
                }),
              ),
              saveAsGlobalPanelEl,
              !isProjectMode ? creatorPanelEl : null,
              formCardsEl,
            )
            : null,
          mobileTab === 'preview'
            ? h('div', { ref: prevRef, className: 'sw-fmt-prev', style: { display: 'flex', flexDirection: 'column', minHeight: 0, minWidth: 0, overflow: 'hidden' } },
              h('div', { className: 'sw-fmt-prev-hd' },
                h('div', { className: 'sw-fmt-prev-hdl' },
                  h('span', { className: 'sw-fmt-prev-t' }, '实时预览'),
                  previewFormat
                    ? h(UiBadge, { tone: 'neutral', size: 'xs' },
                      previewFormat.page.size + ' · ' + (previewFormat.page.orientation === 'landscape' ? '横向' : '纵向'),
                    )
                    : null,
                ),
                h('div', { className: 'sw-fmt-prev-zoom' },
                  h(UiSegmented<string>, {
                    size: 'sm',
                    role: 'group',
                    ariaLabel: '预览缩放',
                    value: String(zoom),
                    options: zoomOptions,
                    onChange: (v) => setZoom(v === 'auto' ? 'auto' : Number(v)),
                  }),
                ),
              ),
              h('div', { ref: prevWrapRef, style: { flex: 1, minHeight: 0, overflow: 'hidden', display: 'flex', flexDirection: 'column' } },
                previewFormat ? h(DocPagePreview, { format: previewFormat, scale: effectiveZoom, baseWidthPx: pageWidthPx, sample: DOC_PAGE_SAMPLE, headerFormFields }) : null,
              ),
            )
            : null,
        ),
      ],
  )
}
