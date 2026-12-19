/**
 * 全局合稿格式管理弹层（Prompt 116 重构：全局默认样式兜底 + 自定义格式按 7 大模块可选覆写）：
 * - 左栏：顶置「+ 新建 / 从 Word 提取」内联入口，默认样式置顶并标「默认样式」，自定义项中文显示覆写摘要；
 * - 中栏：编辑默认样式时展开全部 7 大模块；编辑自定义格式时未覆写模块折叠为「沿用默认」摘要，按需开启自定义；
 * - 右栏：A4 实时预览（统一渲染内核 `DocPagePreview`），始终传入 `resolveEffectiveFormat(draft, defaultFormat)`。
 */
import { createElement as h, useEffect, useMemo, useRef, useState } from 'react'
import { API, apiGet, apiPost } from './http.js'
import { SW_LIBRARY_MUTATED_EVENT } from './im-dock-state.js'
import { InfoHelpButton, Sheet, UiIcon, useMobileNarrow } from './ui-shared.js'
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

const CN_FONTS = ['宋体', '仿宋', '仿宋_GB2312', '黑体', '楷体', '微软雅黑', '方正小标宋简体', '思源黑体']
const WEST_FONTS = ['Times New Roman', 'Arial', 'Calibri', 'Cambria', 'Consolas']
const WORD_SIZES: Array<{ label: string; pt: number }> = [
  { label: '初号 (42pt)', pt: 42 },
  { label: '小初 (36pt)', pt: 36 },
  { label: '一号 (26pt)', pt: 26 },
  { label: '小一 (24pt)', pt: 24 },
  { label: '二号 (22pt)', pt: 22 },
  { label: '20pt', pt: 20 },
  { label: '小二 (18pt)', pt: 18 },
  { label: '三号 (16pt)', pt: 16 },
  { label: '小三 (15pt)', pt: 15 },
  { label: '四号 (14pt)', pt: 14 },
  { label: '小四 (12pt)', pt: 12 },
  { label: '五号 (10.5pt)', pt: 10.5 },
  { label: '小五 (9pt)', pt: 9 },
  { label: '六号 (7.5pt)', pt: 7.5 },
  { label: '小六 (6.5pt)', pt: 6.5 },
]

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

const GROUPS: Array<{ id: string; sec: FormatSectionKey; label: string }> = [
  { id: 'grp-page', sec: 'page', label: '基础与页面' },
  { id: 'grp-body', sec: 'body', label: '正文' },
  { id: 'grp-headings', sec: 'headings', label: '标题' },
  { id: 'grp-table', sec: 'table', label: '表格' },
  { id: 'grp-media', sec: 'media', label: '图片与标注' },
  { id: 'grp-hf', sec: 'hf', label: '页眉页脚' },
  { id: 'grp-toc', sec: 'toc', label: '目录' },
]

function fontOptions(current: string, presets: string[]): string[] {
  return current && !presets.includes(current) ? [current, ...presets] : presets
}

function sizeOptions(current: number): Array<{ label: string; pt: number }> {
  return WORD_SIZES.some((s) => s.pt === current) ? WORD_SIZES : [{ label: `${current}pt`, pt: current }, ...WORD_SIZES]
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

export function FormatLibraryModal(props: {
  onClose: () => void
  projectDir?: string
  mode?: 'library' | 'project'
  projectName?: string
}) {
  const isMobile = useMobileNarrow(768)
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
  const [items, setItems] = useState<DocFormatMeta[]>([])
  const [defaultId, setDefaultId] = useState<string>('')
  const [defaultFormat, setDefaultFormat] = useState<DocFormatRecord | null>(null)
  const [selectedId, setSelectedId] = useState<string>('')
  const [draft, setDraft] = useState<DocFormatRecord | null>(null)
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
  const [dirty, setDirty] = useState(false)

  const setMsg = (text: string, tone: 'ok' | 'err' | 'info' = 'ok'): void => {
    setFeedback(text ? { tone, text } : null)
  }

  async function loadItem(id: string, curDefaultId?: string) {
    setSelectedId(id)
    try {
      const r = await apiGet<{ ok: boolean; item: DocFormatRecord; defaultId?: string }>(
        API + `/formats/item?id=${encodeURIComponent(id)}`,
      )
      setDraft(r.item)
      setDirty(false)
      const defId = r.defaultId || curDefaultId || defaultId
      if (defId && r.item.id === defId) setDefaultFormat(r.item)
    } catch (e) {
      setMsg('加载格式详情失败：' + (e instanceof Error ? e.message : String(e)), 'err')
    }
  }

  async function loadDefaultRecord(defId: string) {
    if (!defId) return
    try {
      const r = await apiGet<{ ok: boolean; item: DocFormatRecord }>(
        API + `/formats/item?id=${encodeURIComponent(defId)}`,
      )
      setDefaultFormat(r.item)
    } catch { /* ignore */ }
  }

  async function loadList(pickId?: string) {
    try {
      const r = await apiGet<{ ok: boolean; defaultId?: string; items: DocFormatMeta[] }>(API + '/formats')
      const list = Array.isArray(r.items) ? r.items : []
      const defId = typeof r.defaultId === 'string' && r.defaultId !== ''
        ? r.defaultId
        : (list.find((x) => x.isDefault)?.id ?? list[0]?.id ?? '')
      setItems(list)
      setDefaultId(defId)
      if (!copySourceId && defId) setCopySourceId(defId)
      const target = (pickId && list.some((x) => x.id === pickId) ? pickId : '')
        || (selectedId && list.some((x) => x.id === selectedId) ? selectedId : '')
        || defId
        || list[0]?.id
        || ''
      if (defId && defId !== target) void loadDefaultRecord(defId)
      if (target) await loadItem(target, defId)
    } catch (e) {
      setMsg('加载格式列表失败：' + (e instanceof Error ? e.message : String(e)), 'err')
    }
  }

  async function loadProjectFormat() {
    if (!props.projectDir) return
    try {
      const [listRes, projRes] = await Promise.all([
        apiGet<{ ok: boolean; defaultId?: string; items: DocFormatMeta[] }>(API + '/formats'),
        apiGet<ProjectFormatApiResponse>(API + '/assemble/format?dialog=' + encodeURIComponent(props.projectDir)),
      ])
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
        setProjectBaseFormat(base)
        setSelectedId(base.id)
        setDraft({ ...projRes.effectiveFormat, overrides: [...customSecs] })
        setDirty(false)
      } else {
        setMsg('加载本项目排版格式失败：' + String(projRes.error ?? '未知错误'), 'err')
      }
    } catch (e) {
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

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const evtTarget = e.target as HTMLElement | null
      if (evtTarget != null && typeof evtTarget.closest === 'function' && evtTarget.closest('.sw-im-modal,.sw-im-portal,.sw-im-libpop,.sw-im-imgbox') != null) return
      if (e.key === 'Escape') {
        if (creatorOpen) { setCreatorOpen(false); return }
        handleClose()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [dirty, creatorOpen])

  const isEditingDefault = !isProjectMode && draft != null && draft.id === defaultId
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

  const isSectionOverridden = (sec: FormatSectionKey): boolean => {
    if (draft == null) return false
    if (isEditingDefault || draft.overrides == null) return true
    return draft.overrides.includes(sec)
  }

  function patchDraft(updater: (prev: DocFormatRecord) => DocFormatRecord) {
    setDraft((prev) => (prev ? updater(prev) : prev))
    setDirty(true)
  }

  function enableSectionOverride(sec: FormatSectionKey) {
    if (draft == null) return
    const eff = effectiveDraft ?? draft
    patchDraft((p) => {
      const nextOverrides = p.overrides == null
        ? undefined
        : FORMAT_SECTION_KEYS.filter((k) => k === sec || p.overrides!.includes(k))
      const basePatch: Partial<DocFormatRecord> =
        sec === 'page' ? { page: { ...eff.page, margins: { ...eff.page.margins } } }
          : sec === 'body' ? { body: { ...eff.body } }
            : sec === 'headings' ? { headings: eff.headings.map((x) => ({ ...x })), headingNumbering: eff.headingNumbering }
              : sec === 'table' ? { table: { ...eff.table } }
                : sec === 'media' ? {
                  image: { ...eff.image, ...(eff.image.pageRules ? { pageRules: eff.image.pageRules.map((r) => ({ ...r })) } : {}) },
                  figureCaption: { ...eff.figureCaption },
                  tableCaption: { ...eff.tableCaption },
                }
                  : sec === 'hf' ? { header: { ...eff.header }, footer: { ...eff.footer } }
                    : { toc: { ...eff.toc, ...(eff.toc.styles ? { styles: { ...eff.toc.styles } } : {}) } }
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
        setDirty(false)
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
      if (draft?.id === id) setDraft((p) => (p ? { ...p, name: r.item.name } : p))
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

  async function onDeleteConfirm() {
    if (!deleteTarget) return
    const target = deleteTarget
    setDeleteTarget(null)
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
        if (r.ok !== true || r.effectiveFormat == null) {
          setMsg('保存本项目格式失败：' + String(r.error ?? '未知错误'), 'err')
          return
        }
        const nextBase = r.baseFormat ?? projectBaseFormat
        const nextCustomSecs = Array.isArray(r.customSections) ? r.customSections : []
        setProjectBaseFormat(nextBase)
        setDraft({ ...r.effectiveFormat, overrides: [...nextCustomSecs] })
        setDirty(false)
        setMsg(
          nextCustomSecs.length > 0
            ? `已保存本项目专属格式（定制 ${nextCustomSecs.length} 项，仅影响本项目）`
            : `已保存本项目格式（当前与基准《${nextBase.name}》一致）`,
          'ok',
        )
        notifyFormatChanged(props.projectDir)
        return
      }
      const r = await apiPost<{ ok: boolean; item: DocFormatRecord }>(API + '/formats/update', draft)
      setDraft(r.item)
      if (r.item.id === defaultId) setDefaultFormat(r.item)
      setDirty(false)
      await loadList(r.item.id)
      setMsg(`已保存「${r.item.name}」`, 'ok')
      // 三处预览共用同一份生效格式：保存后广播，节点正文/合稿预览不用刷新页面也能重拉
      notifyFormatChanged()
    } catch (e) {
      setMsg('保存失败：' + (e instanceof Error ? e.message : String(e)), 'err')
    } finally {
      setBusy(false)
    }
  }

  async function onSwitchProjectBase(nextFormatId: string) {
    if (!props.projectDir || !nextFormatId || busy) return
    setBusy(true)
    try {
      const r = await apiPost<ProjectFormatApiResponse>(API + '/assemble/format', {
        dialog: props.projectDir,
        formatId: nextFormatId,
      })
      if (r.ok !== true || r.effectiveFormat == null) {
        setMsg('切换基准格式失败：' + String(r.error ?? '未知错误'), 'err')
        return
      }
      const nextBase = r.baseFormat ?? r.effectiveFormat
      const nextCustomSecs = Array.isArray(r.customSections) ? r.customSections : []
      setProjectBaseFormat(nextBase)
      setSelectedId(nextBase.id)
      setDraft({ ...r.effectiveFormat, overrides: [...nextCustomSecs] })
      setDirty(false)
      setResetProjectConfirm(false)
      setMsg(`已切换本项目基准格式为《${nextBase.name}》`, 'ok')
      notifyFormatChanged(props.projectDir)
    } catch (e) {
      setMsg('切换基准格式失败：' + (e instanceof Error ? e.message : String(e)), 'err')
    } finally {
      setBusy(false)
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
      setProjectBaseFormat(nextBase)
      setDraft({ ...r.effectiveFormat, overrides: [] })
      setDirty(false)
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

  const inputStyle = { width: '100%', height: '30px', boxSizing: 'border-box' as const, padding: '4px 6px', border: '1px solid var(--sw-line, #d1d5db)', borderRadius: '5px', fontSize: '12px', background: 'var(--sw-card, #fff)', color: 'var(--sw-ink, #0f172a)' }
  const { width: _omitRuleCtrlW, ...ruleCtrlStyle } = inputStyle
  const labelStyle = { display: 'flex', flexDirection: 'column' as const, gap: '3px', minWidth: 0, fontSize: '12px', color: 'var(--sw-mut, #334155)' }
  const btnStyle = { padding: '4px 8px', border: '1px solid var(--sw-btn-bd, #d1d5db)', borderRadius: '5px', background: 'var(--sw-btn-bg, #fff)', color: 'var(--sw-btn-fg, #334155)', cursor: 'pointer', fontSize: '12px', whiteSpace: 'nowrap' as const }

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

  const unsavedBannerEl = pendingAction && dirty
    ? h('div', { className: 'sw-covlib-dirtybar', role: 'alert', style: { margin: '8px 10px 0' } },
      h('div', null, '当前格式有未保存修改：先「保存格式」或「放弃修改」。'),
      h('div', { className: 'sw-covlib-delacts' },
        h('button', { type: 'button', className: 'sw-btn', disabled: busy, onClick: () => setPendingAction(null) }, '继续编辑'),
        h('button', { type: 'button', className: 'sw-btn danger', disabled: busy, onClick: () => { const act = pendingAction; setPendingAction(null); setDirty(false); act?.() } }, '放弃修改'),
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
              h('select', {
                style: inputStyle,
                value: copySourceId || defaultId,
                onChange: (e: Event) => setCopySourceId((e.target as HTMLSelectElement).value),
              }, items.map((x) => h('option', { key: x.id, value: x.id }, x.name + (x.isDefault ? '（默认样式）' : '')))),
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
                h('div', { style: { fontWeight: 600, fontSize: '12.5px', color: '#0f172a' } }, `已解析「${docxDraft.fileName}」`),
                docxDraft.summary.length > 0
                  ? h('div', { style: { fontSize: '11.5px', color: '#475569', lineHeight: 1.5 } }, docxDraft.summary.join('；'))
                  : null,
                h('div', { className: 'sw-fmt-diffpills' },
                  h('span', { style: { fontSize: '11.5px', color: '#64748b' } }, '检测到差异模块：'),
                  docxDraft.overrides.length === 0
                    ? h('span', { className: 'sw-badge' }, '与当前默认一致（沿用默认）')
                    : docxDraft.overrides.map((k) => h('span', { key: k, className: 'sw-badge sw-badge-cur' }, FORMAT_SECTION_LABELS[k])),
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
    return h('div', { id, key: id, className: 'sw-fmt-card' },
      h('div', { className: 'sw-fmt-card-h' },
        h('span', { className: 'sw-fmt-card-t' }, title),
        !isEditingDefault ? h('span', { className: 'sw-fmt-ovr-tag' }, isProjectMode ? '本项目定制' : '已自定义') : null,
        h('span', { className: 'sw-grow' }),
        headerExtra ?? null,
        !isEditingDefault
          ? h('button', {
            type: 'button',
            className: 'sw-mini',
            title: isProjectMode
              ? '放弃本项目在此模块的定制，恢复继承基准格式'
              : '放弃本模块的自定义设置，恢复实时继承全局默认样式',
            onClick: () => resetSectionOverride(sec),
          }, isProjectMode ? '恢复沿用基准' : '恢复沿用默认')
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
    h('div', { style: { display: 'grid', gridTemplateColumns: '1fr 96px 30px 54px', gap: '5px', alignItems: 'center' } },
      h('select', {
        style: inputStyle,
        'aria-label': capLabel + '字体',
        value: cap.font ?? '黑体',
        onChange: (e: Event) => onPatch({ font: (e.target as HTMLSelectElement).value }),
      }, ...fontOptions(cap.font ?? '黑体', CN_FONTS).map((f) => h('option', { key: f, value: f }, f))),
      h('select', {
        style: inputStyle,
        'aria-label': capLabel + '字号',
        value: cap.size ?? 10.5,
        onChange: (e: Event) => onPatch({ size: Number((e.target as HTMLSelectElement).value) }),
      }, ...sizeOptions(cap.size ?? 10.5).map((s) => h('option', { key: s.pt, value: s.pt }, s.label))),
      h('button', {
        type: 'button',
        className: 'sw-fmt-boldbtn' + ((cap.bold ?? defaultBold) ? ' on' : ''),
        title: capLabel + '加粗',
        'aria-pressed': cap.bold ?? defaultBold,
        onClick: () => onPatch({ bold: !(cap.bold ?? defaultBold) }),
      }, 'B'),
      h('select', {
        style: inputStyle,
        'aria-label': capLabel + '对齐',
        value: cap.align ?? 'center',
        onChange: (e: Event) => onPatch({ align: (e.target as HTMLSelectElement).value as TextAlign }),
      },
        h('option', { value: 'left' }, '左'),
        h('option', { value: 'center' }, '中'),
        h('option', { value: 'right' }, '右'),
      ),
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
  return h(Sheet, {
    title: isProjectMode ? '本项目排版格式' : '全局格式管理',
    className: 'sw-covlib-sheet sw-fmt-sheet' + fsCls,
    wrapClassName: 'sw-mgr-fullwrap' + fsCls + overCls,
    onClose: handleClose,
    subMeta: isProjectMode
      ? [
        dirty
          ? h('span', { key: 'st', className: 'sw-badge sw-badge-warn' }, '未保存')
          : draft
            ? h('span', { key: 'st', className: 'sw-badge sw-badge-ok' }, '已保存')
            : null,
        h('span', { key: 'scope', className: 'sw-badge' },
          `仅影响本项目 · 基于《${projectBaseFormat?.name ?? '默认格式'}》`,
        ),
        activeProjectCustomSections.length > 0
          ? h('span', { key: 'cnt', className: 'sw-badge sw-badge-cur' }, `已定制 ${activeProjectCustomSections.length} 项`)
          : null,
      ]
      : [
        dirty
          ? h('span', { key: 'st', className: 'sw-badge sw-badge-warn' }, '未保存')
          : draft
            ? h('span', { key: 'st', className: 'sw-badge sw-badge-ok' }, '已保存')
            : null,
        isEditingDefault
          ? h('span', { key: 'def', className: 'sw-badge sw-badge-cur' }, '默认样式')
          : selectedMeta?.builtin === true
            ? h('span', { key: 'bi', className: 'sw-badge' }, '内置')
            : null,
      ],
    onEscape: () => {
      if (saveGlobalOpen) { setSaveGlobalOpen(false); return }
      if (!isMobile && isFullscreen) { toggleFullscreen(); return }
      handleClose()
    },
    headAction: h('div', { className: 'sw-covlib-headr' },
      !isProjectMode && props.mode === 'project' && canProjectMode
        ? h('button', {
          type: 'button',
          className: 'sw-btn',
          disabled: busy,
          onClick: () => guardUnsaved(() => {
            setCreatorOpen(false)
            setEditorMode('project')
          }),
        }, '← 返回本项目格式')
        : null,
      h('button', {
        type: 'button',
        className: 'sw-btn pri',
        disabled: busy || !draft,
        onClick: () => void onSave(),
      }, h(UiIcon, { name: 'save' }), busy ? '保存中…' : (isProjectMode ? '保存（仅本项目）' : '保存')),
      h(InfoHelpButton, {
        title: '合稿格式说明',
        items: [
          { label: '格式数量', value: '共 ' + String(items.length) + ' 套格式' },
          '全局格式作用于正文、各级标题、目录、页眉页脚与正文表格；封面与扉页采用独立排版（在「封面管理」维护），默认不继承正文首行缩进。',
          '自定义格式默认实时继承「默认样式」，仅需按模块开启需要覆写的项。',
          '独立分页规则：按图注/图片文件名或表注为大图或宽表拆出独立 A3/A4 纸页（逗号、竖线或分号分隔，首条命中生效）。支持 * / XXX / ? 占位符做前缀、后缀或中间精准匹配（如 XXX系统功能架构图 或 *系统功能架构图 匹配所有以「系统功能架构图」结尾的题注）；不带占位符则按包含匹配。',
        ],
      }),
      !isMobile
        ? h('button', {
          type: 'button',
          className: 'sw-twb-maxbtn' + (isFullscreen ? ' on' : ''),
          title: isFullscreen ? '还原窗口大小' : '全屏放大',
          'aria-label': isFullscreen ? '还原窗口大小' : '全屏放大',
          'aria-pressed': isFullscreen,
          onClick: toggleFullscreen,
        },
          isFullscreen
            ? h('svg', { width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true' },
              h('path', { d: 'M6 2.5V6H2.5' }),
              h('path', { d: 'M10 13.5V10h3.5' }),
              h('path', { d: 'M13.5 6H10V2.5' }),
              h('path', { d: 'M2.5 10H6v3.5' }),
            )
            : h('svg', { width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true' },
              h('path', { d: 'M2.5 6V2.5H6' }),
              h('path', { d: 'M13.5 10v3.5H10' }),
              h('path', { d: 'M10 2.5h3.5V6' }),
              h('path', { d: 'M6 13.5H2.5V10' }),
            ),
        )
        : null,
    ),
  },
    isMobile
      ? h('div', { className: 'sw-fmt-mobtabs', role: 'tablist', 'aria-label': '格式管理视图切换' },
        ...([
          ['list', '格式列表'],
          ['params', '参数设置'],
          ['preview', '实时预览'],
        ] as const).map(([key, label]) =>
          h('button', {
            key,
            type: 'button',
            role: 'tab',
            'aria-selected': mobileTab === key,
            className: 'sw-fmt-mobtab' + (mobileTab === key ? ' on' : ''),
            onClick: () => setMobileTab(key),
          }, label),
        ),
      )
      : null,
    isMobile ? feedbackBannerEl : null,
    isMobile ? unsavedBannerEl : null,
    isMobile ? deleteBannerEl : null,
    isMobile ? projectResetBannerEl : null,
    // 三栏主体（配置区优先 + 弹性压缩右栏 + 可拖拽分隔条，手机竖屏单栏切页）
    h('div', {
      ref: bodyRef,
      className: 'sw-fmt-body' + (isMobile ? ' sw-mob-single' : ''),
      style: clampedMidW != null ? ({ '--sw-fmt-mid-w': String(clampedMidW) + 'px' } as Record<string, string>) : undefined,
    },
      // 左栏：项目专属模式显示项目定制概览 + 基准切换；全局模式显示全局格式列表
      !isMobile || mobileTab === 'list'
        ? (isProjectMode
          ? renderProjectLeftSidebar({
            leftRef,
            projectName: props.projectName,
            baseFormat: projectBaseFormat,
            activeCustomSections: activeProjectCustomSections,
            items,
            busy,
            dirty,
            isMobile,
            onResetAll: () => setResetProjectConfirm(true),
            onOpenSaveGlobal: () => {
              setSaveGlobalName((props.projectName ? props.projectName + '专属格式' : (projectBaseFormat?.name ?? '自定义') + '（定制版）'))
              setSaveGlobalOpen(true)
              if (isMobile) setMobileTab('params')
            },
            onSwitchToLibrary: () => guardUnsaved(() => {
              setSaveGlobalOpen(false)
              setResetProjectConfirm(false)
              setEditorMode('library')
            }),
            onSelectBaseFormat: (fid) => guardUnsaved(() => {
              void onSwitchProjectBase(fid)
              if (isMobile) setMobileTab('params')
            }),
            onSelectMobileParams: () => setMobileTab('params'),
          })
          : h('div', { ref: leftRef, className: 'sw-fmt-left', style: { borderRight: '1px solid var(--border, #e5e7eb)', display: 'flex', flexDirection: 'column', minHeight: 0 } },
          h('div', { className: 'sw-fmt-left-top' },
            h('button', {
              type: 'button',
              className: 'sw-btn pri sw-fmt-createbtn',
              disabled: busy,
              onClick: () => guardUnsaved(() => {
                setCreateName('自定义格式')
                setCreateMode('inherit')
                setCopySourceId(defaultId || items[0]?.id || '')
                setDocxDraft(null)
                setDocxErr('')
                setCreatorTab('new')
                setCreatorOpen(true)
                if (isMobile) setMobileTab('params')
              }),
            }, h(UiIcon, { name: 'plus' }), '新建 / 从 Word 提取'),
          ),
          h('div', { style: { flex: 1, overflowY: 'auto', padding: '8px' } },
            ...items.map((it) =>
              h('div', {
                key: it.id,
                className: 'sw-fmt-row' + (it.id === selectedId ? ' on' : ''),
                onClick: () => {
                  if (it.id === selectedId) {
                    if (isMobile) setMobileTab('params')
                  } else {
                    guardUnsaved(() => {
                      setCreatorOpen(false)
                      void loadItem(it.id)
                      if (isMobile) setMobileTab('params')
                    })
                  }
                },
                onDoubleClick: () => { setRenamingId(it.id); setRenameVal(it.name) },
              },
                renamingId === it.id
                  ? h('input', {
                    autoFocus: true,
                    style: inputStyle,
                    value: renameVal,
                    onClick: (e: Event) => e.stopPropagation(),
                    onChange: (e: Event) => setRenameVal((e.target as HTMLInputElement).value),
                    onBlur: () => void onRenameSubmit(it.id),
                    onKeyDown: (e: KeyboardEvent) => {
                      if (e.key === 'Enter') void onRenameSubmit(it.id)
                      if (e.key === 'Escape') setRenamingId('')
                    },
                  })
                  : h('div', { className: 'sw-fmt-row-top' },
                    h('span', { className: 'sw-fmt-rt', title: it.name }, it.name),
                    it.isDefault
                      ? h('span', { className: 'sw-badge sw-badge-cur' }, '默认样式')
                      : it.builtin
                        ? h('span', { className: 'sw-badge' }, '内置')
                        : null,
                  ),
                h('div', { className: 'sw-fmt-row-sub' }, listRowSubtitle(it)),
                it.id === selectedId && renamingId !== it.id
                  ? h('div', { className: 'sw-fmt-row-acts', onClick: (e: Event) => e.stopPropagation() },
                    h('button', { type: 'button', className: 'sw-fmt-act', disabled: busy, onClick: () => { setRenamingId(it.id); setRenameVal(it.name) } }, '重命名'),
                    !it.isDefault
                      ? h('button', { type: 'button', className: 'sw-fmt-act', disabled: busy, onClick: () => guardUnsaved(() => void onSetDefault(it)) }, '设为默认')
                      : null,
                    h('button', { type: 'button', className: 'sw-fmt-act', disabled: busy, onClick: () => guardUnsaved(() => void onDuplicateItem(it)) }, '另存副本'),
                    !it.isDefault && items.length > 1
                      ? h('button', { type: 'button', className: 'sw-fmt-act danger', disabled: busy, onClick: () => setDeleteTarget({ id: it.id, name: it.name }) }, '删除')
                      : null,
                  )
                  : null,
              ),
            ),
          ),
        ))
        : null,
      // 中栏：内联创建面板 + 7 大可选覆写模块
      !isMobile || mobileTab === 'params'
        ? h('div', { ref: midRef, className: 'sw-fmt-mid', style: { display: 'flex', flexDirection: 'column', minHeight: 0, background: '#f8fafc' } },
          h('div', { className: 'sw-fmt-anchors' },
            ...GROUPS.map((g) => {
              const activeOvr = !isEditingDefault && isSectionOverridden(g.sec)
              return h('button', {
                key: g.id,
                type: 'button',
                onClick: () => {
                  setActiveGroup(g.id)
                  document.getElementById(g.id)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
                  scrollPreviewForGroup(g.id)
                },
                style: {
                  border: 'none',
                  borderRadius: '4px',
                  background: activeGroup === g.id ? '#eff6ff' : 'transparent',
                  cursor: 'pointer',
                  fontWeight: activeGroup === g.id ? 600 : 400,
                  color: activeGroup === g.id ? '#1d4ed8' : (activeOvr ? '#0f172a' : '#64748b'),
                },
              }, g.label + (activeOvr ? ' •' : ''))
            }),
          ),
          !isMobile ? feedbackBannerEl : null,
          !isMobile ? unsavedBannerEl : null,
          !isMobile ? deleteBannerEl : null,
          !isMobile ? projectResetBannerEl : null,
          saveAsGlobalPanelEl,
          !isProjectMode ? creatorPanelEl : null,
          draft ? h('div', { style: { flex: 1, overflowY: 'auto', padding: '10px', display: 'flex', flexDirection: 'column', gap: '8px' } },
            // 1. 基础与页面
            renderSectionCard('grp-page', 'page', '基础与页面', (d) => h('div', { className: 'sw-fmt-card-b' },
              h('div', { style: { display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '6px' } },
                h('label', { style: labelStyle }, '纸张',
                  h('select', { style: inputStyle, value: d.page.size, onChange: (e: Event) => patchDraft((p) => ({ ...p, page: { ...p.page, size: (e.target as HTMLSelectElement).value as 'A4' | 'A3' } })) },
                    h('option', { value: 'A4' }, 'A4'),
                    h('option', { value: 'A3' }, 'A3'),
                  ),
                ),
                h('label', { style: labelStyle }, '方向',
                  h('select', { style: inputStyle, value: d.page.orientation, onChange: (e: Event) => patchDraft((p) => ({ ...p, page: { ...p.page, orientation: (e.target as HTMLSelectElement).value as 'portrait' | 'landscape' } })) },
                    h('option', { value: 'portrait' }, '纵向'),
                    h('option', { value: 'landscape' }, '横向'),
                  ),
                ),
                h('label', { style: labelStyle }, '页码',
                  h('select', { style: inputStyle, value: d.page.pageNumber, onChange: (e: Event) => patchDraft((p) => ({ ...p, page: { ...p.page, pageNumber: (e.target as HTMLSelectElement).value as DocFormatRecord['page']['pageNumber'] } })) },
                    h('option', { value: 'decimal' }, '1, 2, 3'),
                    h('option', { value: 'lowerRoman' }, 'i, ii, iii'),
                    h('option', { value: 'none' }, '无'),
                  ),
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
              h('div', { style: { display: 'grid', gridTemplateColumns: '1fr 1fr 1fr 1fr', gap: '6px' } },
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
                  h('select', { style: inputStyle, value: d.body.font, onChange: (e: Event) => patchDraft((p) => ({ ...p, body: { ...p.body, font: (e.target as HTMLSelectElement).value } })) },
                    ...fontOptions(d.body.font, CN_FONTS).map((f) => h('option', { key: f, value: f }, f)),
                  ),
                ),
                h('label', { style: labelStyle }, '西文字体',
                  h('select', { style: inputStyle, value: d.body.westFont ?? 'Times New Roman', onChange: (e: Event) => patchDraft((p) => ({ ...p, body: { ...p.body, westFont: (e.target as HTMLSelectElement).value } })) },
                    ...fontOptions(d.body.westFont ?? 'Times New Roman', WEST_FONTS).map((f) => h('option', { key: f, value: f }, f)),
                  ),
                ),
              ),
              h('div', { style: { display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '6px' } },
                h('label', { style: labelStyle }, '字号',
                  h('select', { style: inputStyle, value: d.body.size, onChange: (e: Event) => patchDraft((p) => ({ ...p, body: { ...p.body, size: Number((e.target as HTMLSelectElement).value) } })) },
                    ...sizeOptions(d.body.size).map((s) => h('option', { key: s.pt, value: s.pt }, s.label)),
                  ),
                ),
                h('label', { style: labelStyle }, '对齐方式',
                  h('select', { style: inputStyle, value: d.body.align ?? 'both', onChange: (e: Event) => patchDraft((p) => ({ ...p, body: { ...p.body, align: (e.target as HTMLSelectElement).value as TextAlign } })) },
                    h('option', { value: 'both' }, '两端对齐'),
                    h('option', { value: 'left' }, '左对齐'),
                    h('option', { value: 'center' }, '居中'),
                    h('option', { value: 'right' }, '右对齐'),
                  ),
                ),
                h('label', { style: labelStyle }, '缩进(字)', h('input', { type: 'number', step: '0.5', style: inputStyle, value: d.body.firstLineIndent ?? 0, onChange: (e: Event) => patchDraft((p) => ({ ...p, body: { ...p.body, firstLineIndent: Number((e.target as HTMLInputElement).value) } })) })),
              ),
              h('div', { style: { display: 'grid', gridTemplateColumns: 'minmax(88px, 1.35fr) repeat(3, minmax(0, 1fr))', gap: '6px' } },
                h('label', { style: labelStyle }, '行距规则',
                  h('select', {
                    style: inputStyle,
                    value: d.body.lineSpacingRule ?? 'auto',
                    onChange: (e: Event) => {
                      const nextRule = (e.target as HTMLSelectElement).value as 'auto' | 'exact'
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
                  },
                    h('option', { value: 'auto' }, '多倍行距'),
                    h('option', { value: 'exact' }, '固定值(pt)'),
                  ),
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
                h('select', { style: inputStyle, value: d.headingNumbering, onChange: (e: Event) => patchDraft((p) => ({ ...p, headingNumbering: (e.target as HTMLSelectElement).value as DocFormatRecord['headingNumbering'] })) },
                  h('option', { value: 'chapter' }, '章编号 (第1章 / 1.1)'),
                  h('option', { value: 'numeric' }, '全数字 (1 / 1.1)'),
                  h('option', { value: 'official' }, '公文编号 (一、/（一）)'),
                  h('option', { value: 'none' }, '无自动编号'),
                ),
              ),
              h('label', { style: { display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12px', color: '#334155' } },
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
                    h('select', { style: inputStyle, value: hd.font, onChange: (e: Event) => updateHd({ font: (e.target as HTMLSelectElement).value }) },
                      ...fontOptions(hd.font, CN_FONTS).map((f) => h('option', { key: f, value: f }, f)),
                    ),
                    h('select', { style: inputStyle, value: hd.size, onChange: (e: Event) => updateHd({ size: Number((e.target as HTMLSelectElement).value) }) },
                      ...sizeOptions(hd.size).map((s) => h('option', { key: s.pt, value: s.pt }, s.label)),
                    ),
                    h('button', {
                      type: 'button',
                      className: 'sw-fmt-boldbtn' + (hd.bold !== false ? ' on' : ''),
                      title: `H${hd.level} 加粗`,
                      'aria-pressed': hd.bold !== false,
                      onClick: () => updateHd({ bold: hd.bold === false }),
                    }, 'B'),
                    h('select', { style: inputStyle, value: hd.align ?? 'left', onChange: (e: Event) => updateHd({ align: (e.target as HTMLSelectElement).value as 'left' | 'center' | 'right' }) },
                      h('option', { value: 'left' }, '左'),
                      h('option', { value: 'center' }, '中'),
                      h('option', { value: 'right' }, '右'),
                    ),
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
                        h('select', { style: inputStyle, value: hd.westFont ?? 'Arial', onChange: (e: Event) => updateHd({ westFont: (e.target as HTMLSelectElement).value }) },
                          ...fontOptions(hd.westFont ?? 'Arial', WEST_FONTS).map((f) => h('option', { key: f, value: f }, f)),
                        ),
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
                  h('select', { style: inputStyle, value: d.table.style, onChange: (e: Event) => patchDraft((p) => ({ ...p, table: { ...p.table, style: (e.target as HTMLSelectElement).value as DocFormatRecord['table']['style'] } })) },
                    h('option', { value: 'doubleOuter' }, '外双内单'),
                    h('option', { value: 'grid' }, '全网格'),
                    h('option', { value: 'threeLine' }, '三线表'),
                    h('option', { value: 'borderless' }, '无边框'),
                  ),
                ),
                h('label', { style: labelStyle }, '表内字号',
                  h('select', { style: inputStyle, value: d.table.size ?? 10.5, onChange: (e: Event) => patchDraft((p) => ({ ...p, table: { ...p.table, size: Number((e.target as HTMLSelectElement).value) } })) },
                    ...sizeOptions(d.table.size ?? 10.5).map((s) => h('option', { key: s.pt, value: s.pt }, s.label)),
                  ),
                ),
              ),
              h('div', { style: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '6px' } },
                h('label', { style: labelStyle }, '表内中文字体',
                  h('select', { style: inputStyle, value: d.table.font ?? '宋体', onChange: (e: Event) => patchDraft((p) => ({ ...p, table: { ...p.table, font: (e.target as HTMLSelectElement).value } })) },
                    ...fontOptions(d.table.font ?? '宋体', CN_FONTS).map((f) => h('option', { key: f, value: f }, f)),
                  ),
                ),
                h('label', { style: labelStyle }, '表内西文字体',
                  h('select', { style: inputStyle, value: d.table.westFont ?? 'Times New Roman', onChange: (e: Event) => patchDraft((p) => ({ ...p, table: { ...p.table, westFont: (e.target as HTMLSelectElement).value } })) },
                    ...fontOptions(d.table.westFont ?? 'Times New Roman', WEST_FONTS).map((f) => h('option', { key: f, value: f }, f)),
                  ),
                ),
              ),
              h('div', { style: { display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '6px' } },
                h('label', { style: labelStyle }, '表头对齐',
                  h('select', { style: inputStyle, value: d.table.headerAlign ?? 'center', onChange: (e: Event) => patchDraft((p) => ({ ...p, table: { ...p.table, headerAlign: (e.target as HTMLSelectElement).value as 'left' | 'center' | 'right' } })) },
                    h('option', { value: 'left' }, '左'),
                    h('option', { value: 'center' }, '中'),
                    h('option', { value: 'right' }, '右'),
                  ),
                ),
                h('label', { style: labelStyle }, '表体对齐',
                  h('select', { style: inputStyle, value: d.table.align ?? 'left', onChange: (e: Event) => patchDraft((p) => ({ ...p, table: { ...p.table, align: (e.target as HTMLSelectElement).value as 'left' | 'center' | 'right' | 'both' } })) },
                    h('option', { value: 'left' }, '左'),
                    h('option', { value: 'center' }, '中'),
                    h('option', { value: 'right' }, '右'),
                    h('option', { value: 'both' }, '两端'),
                  ),
                ),
                h('label', { style: labelStyle }, '表内行距',
                  h('select', { style: inputStyle, value: d.table.lineSpacing ?? 1.15, onChange: (e: Event) => patchDraft((p) => ({ ...p, table: { ...p.table, lineSpacing: Number((e.target as HTMLSelectElement).value) } })) },
                    h('option', { value: 1 }, '1.0'),
                    h('option', { value: 1.15 }, '1.15'),
                    h('option', { value: 1.25 }, '1.25'),
                    h('option', { value: 1.5 }, '1.5'),
                  ),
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
                      if (hex !== v) patchDraft((p) => ({ ...p, table: { ...p.table, headerBg: hex } }))
                    }
                  }
                  return h('div', { style: { display: 'flex', gap: '6px', alignItems: 'center' } },
                    h('input', {
                      type: 'color',
                      value: pickerBg,
                      onInput: (e: Event) => applyPickerBg((e.target as HTMLInputElement).value),
                      onChange: (e: Event) => applyPickerBg((e.target as HTMLInputElement).value),
                      onBlur: flushHeaderBgRecent,
                      style: { width: '32px', height: '30px', padding: '1px', border: '1px solid #d1d5db', borderRadius: '4px', cursor: 'pointer' },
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
                    onClick: () => {
                      headerBgDirtyRef.current = null
                      if (c.val !== '') recordRecentColor(c.val)
                      patchDraft((p) => ({ ...p, table: { ...p.table, headerBg: c.val } }))
                    },
                    style: { ...btnStyle, padding: '2px 6px', fontSize: '11px', background: (d.table.headerBg ?? '') === c.val ? '#eff6ff' : '#fff' },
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
            ), h('label', { style: { display: 'inline-flex', alignItems: 'center', gap: '4px', fontSize: '12px', color: '#334155', marginRight: '4px' } },
              h('input', { type: 'checkbox', checked: draft.table.headerBold !== false, onChange: (e: Event) => patchDraft((p) => ({ ...p, table: { ...p.table, headerBold: (e.target as HTMLInputElement).checked } })) }),
              '表头加粗',
            )),
            // 5. 图片与标注
            renderSectionCard('grp-media', 'media', '图片与标注', (d) => h('div', { className: 'sw-fmt-card-b' },
              h('div', { style: { display: 'grid', gridTemplateColumns: '1fr 1fr 1fr 1fr', gap: '6px' } },
                h('label', { style: labelStyle }, '缩放模式',
                  h('select', {
                    style: inputStyle,
                    value: (d.image.widthPct ?? 85) >= 100 ? 'fill' : 'keep',
                    onChange: (e: Event) => {
                      const mode = (e.target as HTMLSelectElement).value
                      patchDraft((p) => ({ ...p, image: { ...p.image, widthPct: mode === 'fill' ? 100 : 85 } }))
                    },
                  },
                    h('option', { value: 'keep' }, '等比缩放'),
                    h('option', { value: 'fill' }, '铺满版心'),
                  ),
                ),
                h('label', { style: labelStyle }, '图宽(%)', h('input', { type: 'number', min: 10, max: 100, style: inputStyle, value: d.image.widthPct ?? 85, onChange: (e: Event) => patchDraft((p) => ({ ...p, image: { ...p.image, widthPct: Number((e.target as HTMLInputElement).value) } })) })),
                h('label', { style: labelStyle, title: '0 表示不限高（自动按单页版心高度适配）' }, '限高(cm)', h('input', { type: 'number', min: 0, max: 25, step: '0.5', title: '0 表示不限高（自动按单页版心高度适配）', style: inputStyle, value: d.image.maxHeight ?? 14, onChange: (e: Event) => patchDraft((p) => ({ ...p, image: { ...p.image, maxHeight: Math.max(0, Number((e.target as HTMLInputElement).value) || 0) } })) })),
                h('label', { style: labelStyle }, '图片对齐',
                  h('select', { style: inputStyle, value: d.image.align ?? 'center', onChange: (e: Event) => patchDraft((p) => ({ ...p, image: { ...p.image, align: (e.target as HTMLSelectElement).value as 'left' | 'center' | 'right' } })) },
                    h('option', { value: 'left' }, '左'),
                    h('option', { value: 'center' }, '居中'),
                    h('option', { value: 'right' }, '右'),
                  ),
                ),
              ),
              renderCaptionEditor('图注', d.figureCaption, false, (patch) => patchDraft((p) => ({ ...p, figureCaption: { ...p.figureCaption, ...patch } }))),
              renderCaptionEditor('表注', d.tableCaption, true, (patch) => patchDraft((p) => ({ ...p, tableCaption: { ...p.tableCaption, ...patch } }))),
              h('div', { style: { marginTop: '4px', paddingTop: '8px', borderTop: '1px dashed #e2e8f0', display: 'flex', flexDirection: 'column', gap: '6px' } },
                h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' } },
                  h('span', { style: { fontSize: '12px', fontWeight: 600, color: '#334155' } }, '独立分页规则（按图名 / 表名识别）'),
                  h('button', {
                    type: 'button',
                    style: { ...btnStyle, padding: '2px 8px', fontSize: '11.5px', flex: 'none' },
                    onClick: () => patchDraft((p) => ({
                      ...p,
                      image: {
                        ...p.image,
                        pageRules: [...(p.image.pageRules ?? []), { pattern: '', target: 'both', size: 'A3', orientation: 'landscape', ownPage: true }],
                      },
                    })),
                  }, '+ 添加规则'),
                ),
                ...(d.image.pageRules ?? []).map((rule, ri) => {
                  const updateRule = (patch: Partial<NonNullable<DocFormatRecord['image']['pageRules']>[number]>): void => {
                    patchDraft((p) => {
                      const next = [...(p.image.pageRules ?? [])]
                      next[ri] = { ...next[ri], ...patch }
                      return { ...p, image: { ...p.image, pageRules: next } }
                    })
                  }
                  const moveRule = (delta: number): void => {
                    patchDraft((p) => {
                      const next = [...(p.image.pageRules ?? [])]
                      const to = ri + delta
                      if (to < 0 || to >= next.length) return p
                      const [it] = next.splice(ri, 1)
                      next.splice(to, 0, it)
                      return { ...p, image: { ...p.image, pageRules: next } }
                    })
                  }
                  const removeRule = (): void => {
                    patchDraft((p) => ({
                      ...p,
                      image: { ...p.image, pageRules: (p.image.pageRules ?? []).filter((_, idx) => idx !== ri) },
                    }))
                  }
                  const rulesLen = (d.image.pageRules ?? []).length
                  return h('div', {
                    key: 'img-rule-' + String(ri),
                    className: 'sw-fmt-rulerow',
                  },
                    h('input', {
                      type: 'text',
                      className: 'sw-fmt-rule-pat',
                      style: ruleCtrlStyle,
                      placeholder: '关键词或占位符（如 XXX系统功能架构图|*部署图|概算表）',
                      value: rule.pattern,
                      onChange: (e: Event) => updateRule({ pattern: (e.target as HTMLInputElement).value }),
                    }),
                    h('div', { className: 'sw-fmt-rule-opts' },
                      h('select', {
                        className: 'sw-fmt-rule-target',
                        style: ruleCtrlStyle,
                        'aria-label': '匹配对象',
                        value: rule.target ?? 'image',
                        onChange: (e: Event) => updateRule({ target: (e.target as HTMLSelectElement).value as 'image' | 'table' | 'both' }),
                      },
                        h('option', { value: 'both' }, '图与表'),
                        h('option', { value: 'image' }, '仅图片'),
                        h('option', { value: 'table' }, '仅表格'),
                      ),
                      h('select', {
                        className: 'sw-fmt-rule-size',
                        style: ruleCtrlStyle,
                        'aria-label': '纸张大小',
                        value: rule.size,
                        onChange: (e: Event) => updateRule({ size: (e.target as HTMLSelectElement).value as 'A3' | 'A4' }),
                      },
                        h('option', { value: 'A3' }, 'A3'),
                        h('option', { value: 'A4' }, 'A4'),
                      ),
                      h('select', {
                        className: 'sw-fmt-rule-ori',
                        style: ruleCtrlStyle,
                        'aria-label': '页面方向',
                        value: rule.orientation,
                        onChange: (e: Event) => updateRule({ orientation: (e.target as HTMLSelectElement).value as 'landscape' | 'portrait' }),
                      },
                        h('option', { value: 'landscape' }, '横向'),
                        h('option', { value: 'portrait' }, '纵向'),
                      ),
                      h('label', { className: 'sw-fmt-rule-own' },
                        h('input', {
                          type: 'checkbox',
                          checked: rule.ownPage !== false,
                          onChange: (e: Event) => updateRule({ ownPage: (e.target as HTMLInputElement).checked }),
                        }),
                        '独占页',
                      ),
                      h('div', { className: 'sw-fmt-rule-acts' },
                        h('button', { type: 'button', title: '上移', disabled: ri === 0, style: { ...btnStyle, padding: '1px 5px', fontSize: '11px' }, onClick: () => moveRule(-1) }, '↑'),
                        h('button', { type: 'button', title: '下移', disabled: ri === rulesLen - 1, style: { ...btnStyle, padding: '1px 5px', fontSize: '11px' }, onClick: () => moveRule(1) }, '↓'),
                        h('button', { type: 'button', title: '删除', style: { ...btnStyle, padding: '1px 5px', fontSize: '11px', color: '#dc2626' }, onClick: removeRule }, '×'),
                      ),
                    ),
                  )
                }),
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
                h('div', { style: { display: 'flex', gap: '12px', flexWrap: 'wrap', fontSize: '12px', color: '#334155' } },
                  h('label', { style: { display: 'inline-flex', alignItems: 'center', gap: '4px' } },
                    h('input', { type: 'checkbox', checked: d.header.enabled !== false, onChange: (e: Event) => patchDraft((p) => ({ ...p, header: { ...p.header, enabled: (e.target as HTMLInputElement).checked } })) }),
                    '启用页眉',
                  ),
                  h('label', { style: { display: 'inline-flex', alignItems: 'center', gap: '4px' } },
                    h('input', { type: 'checkbox', checked: d.header.underline !== false, onChange: (e: Event) => patchDraft((p) => ({ ...p, header: { ...p.header, underline: (e.target as HTMLInputElement).checked } })) }),
                    '页眉底线',
                  ),
                  h('label', { style: { display: 'inline-flex', alignItems: 'center', gap: '4px' } },
                    h('input', { type: 'checkbox', checked: d.header.showOnToc === true, onChange: (e: Event) => patchDraft((p) => ({ ...p, header: { ...p.header, showOnToc: (e.target as HTMLInputElement).checked } })) }),
                    '目录页显示页眉',
                  ),
                ),
                h('div', { style: { display: 'grid', gridTemplateColumns: '1fr 1fr 64px', gap: '6px' } },
                  h('label', { style: labelStyle }, '页眉字体',
                    h('select', { style: inputStyle, value: d.header.font ?? '宋体', onChange: (e: Event) => patchDraft((p) => ({ ...p, header: { ...p.header, font: (e.target as HTMLSelectElement).value } })) },
                      ...fontOptions(d.header.font ?? '宋体', CN_FONTS).map((f) => h('option', { key: f, value: f }, f)),
                    ),
                  ),
                  h('label', { style: labelStyle }, '页眉字号',
                    h('select', { style: inputStyle, value: d.header.size ?? 9, onChange: (e: Event) => patchDraft((p) => ({ ...p, header: { ...p.header, size: Number((e.target as HTMLSelectElement).value) } })) },
                      ...sizeOptions(d.header.size ?? 9).map((s) => h('option', { key: s.pt, value: s.pt }, s.label)),
                    ),
                  ),
                  h('label', { style: labelStyle }, '对齐',
                    h('select', { style: inputStyle, value: d.header.align ?? 'right', onChange: (e: Event) => patchDraft((p) => ({ ...p, header: { ...p.header, align: (e.target as HTMLSelectElement).value as 'left' | 'center' | 'right' } })) },
                      h('option', { value: 'left' }, '左'),
                      h('option', { value: 'center' }, '中'),
                      h('option', { value: 'right' }, '右'),
                    ),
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
                    h('select', {
                      style: inputStyle,
                      value: d.page.pageNumberStart === 1 ? '1' : 'continue',
                      onChange: (e: Event) => patchDraft((p) => ({ ...p, page: { ...p.page, pageNumberStart: (e.target as HTMLSelectElement).value === '1' ? 1 : undefined } })),
                    },
                      h('option', { value: '1' }, '从 1 开始'),
                      h('option', { value: 'continue' }, '接上节续编'),
                    ),
                  ),
                  h('label', { style: labelStyle }, '页脚文字',
                    h('input', { style: inputStyle, value: d.footer.text ?? '', onChange: (e: Event) => patchDraft((p) => ({ ...p, footer: { ...p.footer, enabled: true, text: (e.target as HTMLInputElement).value } })) }),
                  ),
                ),
                h('div', { style: { display: 'grid', gridTemplateColumns: '1fr 1fr 64px', gap: '6px' } },
                  h('label', { style: labelStyle }, '页脚字体',
                    h('select', { style: inputStyle, value: d.footer.font ?? '宋体', onChange: (e: Event) => patchDraft((p) => ({ ...p, footer: { ...p.footer, font: (e.target as HTMLSelectElement).value } })) },
                      ...fontOptions(d.footer.font ?? '宋体', CN_FONTS).map((f) => h('option', { key: f, value: f }, f)),
                    ),
                  ),
                  h('label', { style: labelStyle }, '页脚字号',
                    h('select', { style: inputStyle, value: d.footer.size ?? 9, onChange: (e: Event) => patchDraft((p) => ({ ...p, footer: { ...p.footer, size: Number((e.target as HTMLSelectElement).value) } })) },
                      ...sizeOptions(d.footer.size ?? 9).map((s) => h('option', { key: s.pt, value: s.pt }, s.label)),
                    ),
                  ),
                  h('label', { style: labelStyle }, '页脚对齐',
                    h('select', { style: inputStyle, value: d.footer.align ?? 'center', onChange: (e: Event) => patchDraft((p) => ({ ...p, footer: { ...p.footer, align: (e.target as HTMLSelectElement).value as 'left' | 'center' | 'right' } })) },
                      h('option', { value: 'left' }, '左'),
                      h('option', { value: 'center' }, '中'),
                      h('option', { value: 'right' }, '右'),
                    ),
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
                h('div', { style: { display: 'flex', gap: '12px', flexWrap: 'wrap', fontSize: '12px', color: '#334155' } },
                  h('label', { style: { display: 'inline-flex', alignItems: 'center', gap: '4px' } },
                    h('input', { type: 'checkbox', checked: d.toc.enabled !== false, onChange: (e: Event) => patchDraft((p) => ({ ...p, toc: { ...p.toc, enabled: (e.target as HTMLInputElement).checked } })) }),
                    '生成目录',
                  ),
                  h('label', { style: { display: 'inline-flex', alignItems: 'center', gap: '4px' } },
                    h('input', { type: 'checkbox', checked: d.toc.listOfFigures === true, onChange: (e: Event) => patchDraft((p) => ({ ...p, toc: { ...p.toc, listOfFigures: (e.target as HTMLInputElement).checked } })) }),
                    '附带图目录',
                  ),
                  h('label', { style: { display: 'inline-flex', alignItems: 'center', gap: '4px' } },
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
                    h('label', { style: { display: 'inline-flex', alignItems: 'center', gap: '4px', fontSize: '12px', color: '#334155', cursor: 'pointer' } },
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
                  className: 'sw-fmt-subtoggle',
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
          ) : null,
        )
        : null,
      // 中栏与右栏可拖拽分隔条（仅桌面/平板三栏模式）
      !isMobile
        ? h('div', {
          className: 'sw-fmt-dragh' + (draggingSplit ? ' dragging' : ''),
          role: 'separator',
          'aria-orientation': 'vertical',
          'aria-label': '拖拽调整参数配置区与实时预览区宽度（双击恢复默认）',
          title: '左右拖拽调整配置区与预览区宽度，双击恢复默认',
          onPointerDown: onSplitPointerDown,
          onDoubleClick: onSplitDoubleClick,
        })
        : null,
      // 右栏：真实多页纸张实时预览（统一渲染内核：始终传入与全局默认合并后的 effectiveDraft；顶部 48px 栏头与左中栏齐平）
      !isMobile || mobileTab === 'preview'
        ? h('div', { ref: prevRef, className: 'sw-fmt-prev', style: { display: 'flex', flexDirection: 'column', background: 'var(--bg-soft, #eef2f6)', minHeight: 0, minWidth: 0, overflow: 'hidden' } },
          h('div', { className: 'sw-fmt-prev-hd' },
            h('div', { className: 'sw-fmt-prev-hdl' },
              h('span', { className: 'sw-fmt-prev-t' }, '实时预览'),
              previewFormat
                ? h('span', { className: 'sw-badge' },
                  previewFormat.page.size + ' · ' + (previewFormat.page.orientation === 'landscape' ? '横向' : '纵向'),
                )
                : null,
            ),
            h('div', { className: 'sw-fmt-prev-zoom' },
              h('div', { className: 'sw-nlm-vseg', role: 'group', 'aria-label': '预览缩放' },
                ...([
                  { value: 'auto' as const, label: '自适应' },
                  { value: 0.6 as const, label: '60%' },
                  { value: 0.85 as const, label: '85%' },
                  { value: 1 as const, label: '100%' },
                ]).map((opt) =>
                  h('button', {
                    key: String(opt.value),
                    type: 'button',
                    className: zoom === opt.value ? 'on' : undefined,
                    title: opt.value === 'auto'
                      ? `自适应宽度（当前约 ${Math.round(effectiveZoom * 100)}%，支持 Ctrl+滚轮自由缩放）`
                      : `固定缩放 ${opt.label}`,
                    onClick: () => setZoom(opt.value),
                  }, opt.label),
                ),
              ),
            ),
          ),
          h('div', { ref: prevWrapRef, style: { flex: 1, minHeight: 0, overflow: 'hidden', display: 'flex', flexDirection: 'column' } },
            previewFormat ? h(DocPagePreview, { format: previewFormat, scale: effectiveZoom, baseWidthPx: pageWidthPx, sample: DOC_PAGE_SAMPLE, headerFormFields }) : null,
          ),
        )
        : null,
    ),
  )
}
