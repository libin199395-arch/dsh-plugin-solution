/**
 * 16:9 PPT 汇报工作台（极简克制白底灰框/主蓝/分段切换风格，复用 --sw-font-sans）：
 *  - 子工具栏：嵌入态左侧提供「+ 内容页 / + 过渡 / 智能拆页」，右侧对齐 Word 为「历史成稿 / 导出」；
 *  - 左栏：汇报页目录树（增/删/上移/下移页、源章节变更轻提示点）；
 *  - 中栏：画布上方工具条（一排直点配色主题 + 自定义主题「+」、14 种图示版式 + 字号调节、单页/连页 + 页面缩放 + 页码翻页）+ 16:9 预览画布 + 可折叠演讲备注；
 *  - 右栏：精简聚焦 3 块高价值编辑区（本页 AI 生成 / 配图与图注 / 页面内容微调）。
 */
import { createElement as h, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { API, apiGet, apiPost } from './http.js'
import { ConfirmDialog, UiIcon, useMobileNarrow } from './ui-shared.js'
import {
  clearRecentColors,
  formatHexWithRgbTitle,
  parseColorInputToHex,
  recordRecentColor,
  useRecentColors,
} from './unified-toolbar.js'
import { PptCanvas } from './ppt-canvas.js'
import {
  buildTocEntries,
  clampPptFontScale,
  computeAutoSlideFontScale,
  createBlankSlide,
  defaultItemsForLayout,
  getPptTheme,
  interpolatePptVars,
  isVisualPptLayout,
  PPT_FONT_SCALE_MAX,
  PPT_FONT_SCALE_MIN,
  PPT_LAYOUTS,
  PPT_THEME_LIST,
  type PptContentLogoAlign,
  type PptCoverStyle,
  type PptDeck,
  type PptLayoutId,
  type PptSlide,
  type PptSlideItem,
  type PptSlideKind,
  type PptThemeId,
  type PptThemeSpec,
} from '../pptschema.js'

/** 解析 PPT 汇报页标题/目录中的 {{变量|默认值}} 占位符，避免原始模板语法裸露 */
export function resolvePptTemplateText(
  raw: string | undefined,
  vars: Readonly<Record<string, string>>,
): string {
  return interpolatePptVars(raw ?? '', vars, { keepUnresolved: false }).trim()
}

export interface PptChapterCandidate {
  id: string
  title: string
  parentTitle: string
  groupId?: string
  groupTitle?: string
  headingNum?: string
  hasContent?: boolean
  imageCount?: number
}

export interface PptProjectImage {
  rel: string
  name: string
  ext: string
  unitId?: string
}

type PptPlanDensity = 'auto' | 'compact' | 'detailed'

interface PptPlannedDraftItem {
  key: string
  selected: boolean
  kind: 'section' | 'content'
  sectionTitle: string
  title: string
  subtitle?: string
  aiPrompt: string
  recommendedLayout: PptLayoutId
  sourceUnitIds: string[]
  image?: { rel: string; caption?: string }
}

export interface PptEditorDeliverableRef {
  id: string
  title: string
  kind?: 'doc' | 'ppt'
}

export interface PptEditorProps {
  dir?: string
  deliverableId: string
  deliverables?: readonly PptEditorDeliverableRef[]
  onSelectDeliverable?: (id: string) => void
  onOpenCreate?: () => void
  onDeleteDeliverable?: (id: string) => Promise<void> | void
  onBackToList?: () => void
  onOpenFiles?: (highlightRel?: string) => void
  onClose?: () => void
  toast: (s: string) => void
  onUpdated?: () => void
  /** 为 true 时不使用 createPortal 铺满全屏，直接嵌入父工作台右侧并隐藏重复外壳按钮 */
  embedded?: boolean
  /** 为 true 时对接全局 PPT 模板库接口（/deliverable-templates/*），隐藏项目专属章节与 AI 按钮 */
  templateMode?: boolean
  /** 项目模式下「存入模板库」成功后的回调 */
  onSavedToTemplateLib?: () => void
  /** 嵌入态向父工作台同步脏状态、保存/导出/批量生成忙碌态与未生成页数（供外层最顶栏统一展示状态胶囊、AI 一键生成与保存按钮） */
  onStateChange?: (st: {
    dirty: boolean
    saving: boolean
    exporting: boolean
    ungeneratedCount: number
    generatingAll: boolean
  }) => void
  /** 嵌入态供父工作台最顶栏「保存」按钮与 Ctrl+S 调用的保存触发器 */
  saveTriggerRef?: { current: (() => Promise<boolean>) | null }
  /** 嵌入态供父工作台最顶栏「✨ AI 一键生成」按钮调用的一键生成未生成页触发器 */
  generateAllTriggerRef?: { current: (() => Promise<void>) | null }
  /** 嵌入态子工具栏「导出」按钮紧左侧插槽（例如项目配套材料复用「历史成稿 (N)」入口，与 Word 对齐） */
  subbarRightExtra?: unknown
}

const PPT_ZOOM_MIN = 0.6
const PPT_ZOOM_MAX = 1.6
const PPT_ZOOM_STEP = 0.1
const PPT_NOTES_HEIGHT_KEY = 'sw-ppt-notes-h'
const PPT_NOTES_AUTO_MIN_H = 92
const PPT_NOTES_AUTO_MAX_H = 280
const PPT_NOTES_MANUAL_MIN_H = 84

function readStoredNotesHeight(): number | null {
  try {
    if (typeof window === 'undefined' || window.localStorage == null) return null
    const raw = window.localStorage.getItem(PPT_NOTES_HEIGHT_KEY)
    if (raw == null || raw.trim() === '') return null
    const n = Number(raw)
    if (!Number.isFinite(n) || n < PPT_NOTES_MANUAL_MIN_H) return null
    return Math.round(n)
  } catch {
    return null
  }
}

function saveStoredNotesHeight(hPx: number | null): void {
  try {
    if (typeof window === 'undefined' || window.localStorage == null) return
    if (hPx == null) window.localStorage.removeItem(PPT_NOTES_HEIGHT_KEY)
    else window.localStorage.setItem(PPT_NOTES_HEIGHT_KEY, String(Math.round(hPx)))
  } catch { /* ignore */ }
}

const KIND_LABELS: Record<PptSlideKind, string> = {
  cover: '封面',
  toc: '目录',
  section: '过渡',
  content: '内容',
  ending: '结束',
}

function nextSlideId(slides: readonly PptSlide[]): string {
  const used = new Set(slides.map((s) => s.id))
  for (let i = 1; i < 1000; i += 1) {
    const id = 's_' + String(i)
    if (!used.has(id)) return id
  }
  return 's_' + Date.now().toString(36)
}

export function PptEditor(props: PptEditorProps): unknown {
  const isEmbedded = props.embedded === true
  const isTemplateMode = props.templateMode === true
  const projectDir = props.dir ?? ''
  const isMobile = useMobileNarrow(768)
  const [mobileTab, setMobileTab] = useState<'nav' | 'canvas' | 'edit'>('canvas')

  const [loading, setLoading] = useState(true)
  const [err, setErr] = useState('')
  const [deck, setDeck] = useState<PptDeck | null>(null)
  const [origJson, setOrigJson] = useState('')
  const [activeSlideId, setActiveSlideId] = useState('')
  const [staleSlideIds, setStaleSlideIds] = useState<string[]>([])
  const [formVars, setFormVars] = useState<Record<string, string>>({})
  const [chapters, setChapters] = useState<PptChapterCandidate[]>([])
  const [projectImages, setProjectImages] = useState<PptProjectImage[]>([])
  const [uploadingImage, setUploadingImage] = useState(false)
  const [saving, setSaving] = useState(false)
  const [savingToLib, setSavingToLib] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [generatingSlideId, setGeneratingSlideId] = useState('')
  const [generatingBatch, setGeneratingBatch] = useState(false)
  const [lockLayout, setLockLayout] = useState(false)
  const [notesOpen, setNotesOpen] = useState(true)
  // Prompt 236：演讲备注默认按内容自动调高，支持顶部全宽分隔条拖拽固定高度（持久化至 sw-ppt-notes-h）与双击恢复自动
  const [manualNotesHeight, setManualNotesHeight] = useState<number | null>(() => readStoredNotesHeight())
  const [autoNotesHeight, setAutoNotesHeight] = useState<number>(112)
  const [notesDragging, setNotesDragging] = useState(false)
  const [stageColH, setStageColH] = useState(0)
  const [chapterPickerOpen, setChapterPickerOpen] = useState(false)
  const [chapterSearch, setChapterSearch] = useState('')
  const [delConfirmOpen, setDelConfirmOpen] = useState(false)
  const [deleting, setDeleting] = useState(false)
  // Prompt 217 / 234 / 235：单页/连页视图、画布缩放（适页/适宽/60%–160%）与版式下拉（右侧属性栏常驻展示）
  const [viewMode, setViewMode] = useState<'single' | 'continuous'>('single')
  const [canvasFit, setCanvasFit] = useState<'page' | 'width' | 'manual'>('page')
  const [canvasZoom, setCanvasZoom] = useState(1)
  const [zoomBaseMode, setZoomBaseMode] = useState<'page' | 'width'>('page')
  const [stageBox, setStageBox] = useState<{ w: number; h: number }>({ w: 0, h: 0 })
  const [layoutMenuOpen, setLayoutMenuOpen] = useState(false)
  // Prompt 225 / 238：私有自定义 PPT 主题与三处独立 Logo 弹层状态
  const [customThemes, setCustomThemes] = useState<PptThemeSpec[]>([])
  const [themeModalOpen, setThemeModalOpen] = useState(false)
  const [themeEditId, setThemeEditId] = useState('')
  const [themeName, setThemeName] = useState('')
  const [themePrimary, setThemePrimary] = useState('#c81e2b')
  const [themeAccent, setThemeAccent] = useState('#c81e2b')
  const themePrimaryPickerRef = useRef('#C81E2B')
  const themeAccentPickerRef = useRef('#C81E2B')
  const themePrimaryDirtyRef = useRef<string | null>(null)
  const themeAccentDirtyRef = useRef<string | null>(null)
  const recentColors = useRecentColors()
  const [themeCoverStyle, setThemeCoverStyle] = useState<PptCoverStyle>('light')
  const [themeCoverLogoDataUrl, setThemeCoverLogoDataUrl] = useState('')
  const [themeCoverLogoFileName, setThemeCoverLogoFileName] = useState('')
  const [themeExistingCoverLogoUrl, setThemeExistingCoverLogoUrl] = useState('')
  const [themeClearCoverLogo, setThemeClearCoverLogo] = useState(false)
  const [themeEndingSameAsCover, setThemeEndingSameAsCover] = useState(true)
  const [themeEndingLogoDataUrl, setThemeEndingLogoDataUrl] = useState('')
  const [themeEndingLogoFileName, setThemeEndingLogoFileName] = useState('')
  const [themeExistingEndingLogoUrl, setThemeExistingEndingLogoUrl] = useState('')
  const [themeClearEndingLogo, setThemeClearEndingLogo] = useState(false)
  const [themeContentLogoDataUrl, setThemeContentLogoDataUrl] = useState('')
  const [themeContentLogoFileName, setThemeContentLogoFileName] = useState('')
  const [themeExistingContentLogoUrl, setThemeExistingContentLogoUrl] = useState('')
  const [themeClearContentLogo, setThemeClearContentLogo] = useState(false)
  const [themeContentLogoAlign, setThemeContentLogoAlign] = useState<PptContentLogoAlign>('right')
  const [themeBusy, setThemeBusy] = useState(false)
  const [themeErr, setThemeErr] = useState('')
  const [delThemeTarget, setDelThemeTarget] = useState<PptThemeSpec | null>(null)
  // Prompt 200：按章节智能拆页规划弹层状态
  const [planModalOpen, setPlanModalOpen] = useState(false)
  const [planStep, setPlanStep] = useState<1 | 2>(1)
  const [planUnitIds, setPlanUnitIds] = useState<string[]>([])
  const [planSearch, setPlanSearch] = useState('')
  const [planDensity, setPlanDensity] = useState<PptPlanDensity>('auto')
  const [planIncludeDivider, setPlanIncludeDivider] = useState(true)
  const [planInsertPos, setPlanInsertPos] = useState<'before-ending' | 'after-current'>('before-ending')
  const [planLoading, setPlanLoading] = useState(false)
  const [planSubmitting, setPlanSubmitting] = useState(false)
  const [planErr, setPlanErr] = useState('')
  const [planDrafts, setPlanDrafts] = useState<PptPlannedDraftItem[]>([])
  const [planMeta, setPlanMeta] = useState<{ totalChars: number; imageCount: number } | null>(null)

  const saveRef = useRef<() => Promise<boolean>>(async () => false)
  const generateAllRef = useRef<() => Promise<void>>(async () => {})
  const imgFileInputRef = useRef<HTMLInputElement | null>(null)
  const coverLogoInputRef = useRef<HTMLInputElement | null>(null)
  const endingLogoInputRef = useRef<HTMLInputElement | null>(null)
  const contentLogoInputRef = useRef<HTMLInputElement | null>(null)
  const layoutPopRef = useRef<HTMLDivElement | null>(null)
  const stageColRef = useRef<HTMLDivElement | null>(null)
  const singleStageRef = useRef<HTMLDivElement | null>(null)
  const notesHeadRef = useRef<HTMLButtonElement | null>(null)
  const notesTextareaRef = useRef<HTMLTextAreaElement | null>(null)
  const notesDragCleanupRef = useRef<(() => void) | null>(null)
  const wheelLastTsRef = useRef(0)
  const contScrollRef = useRef<HTMLDivElement | null>(null)
  const contCardElsRef = useRef<Map<string, HTMLDivElement>>(new Map())
  const contScrollSuppressUntilRef = useRef(0)
  const contScrollRafRef = useRef(0)
  const navItemElsRef = useRef<Map<string, HTMLDivElement>>(new Map())

  const loadCustomThemes = async (): Promise<void> => {
    try {
      const j = await apiGet<{ ok?: boolean; custom?: PptThemeSpec[] }>(API + '/ppt-themes')
      if (j.ok === true && Array.isArray(j.custom)) {
        setCustomThemes(j.custom)
      }
    } catch { /* ignore */ }
  }

  useEffect(() => {
    void loadCustomThemes()
  }, [])

  const allThemes = useMemo<readonly PptThemeSpec[]>(
    () => [...PPT_THEME_LIST, ...customThemes],
    [customThemes],
  )

  const curTheme = useMemo<PptThemeSpec>(
    () => allThemes.find((t) => t.id === deck?.themeId) ?? getPptTheme(deck?.themeId),
    [allThemes, deck?.themeId],
  )

  const openThemeModal = (editing?: PptThemeSpec): void => {
    setLayoutMenuOpen(false)
    setThemeErr('')
    if (editing != null && editing.isCustom === true) {
      const sameAsCover = editing.endingSameAsCover !== false
      setThemeEditId(editing.id)
      setThemeName(editing.name)
      setThemePrimary(editing.primary)
      setThemeAccent(editing.accent)
      setThemeCoverStyle(editing.coverStyle === 'light' ? 'light' : 'dark')
      setThemeExistingCoverLogoUrl(editing.coverLogoUrl ?? editing.logoUrl ?? '')
      setThemeCoverLogoDataUrl('')
      setThemeCoverLogoFileName('')
      setThemeClearCoverLogo(false)
      setThemeEndingSameAsCover(sameAsCover)
      setThemeExistingEndingLogoUrl(!sameAsCover ? (editing.endingLogoUrl ?? '') : '')
      setThemeEndingLogoDataUrl('')
      setThemeEndingLogoFileName('')
      setThemeClearEndingLogo(false)
      setThemeExistingContentLogoUrl(editing.contentLogoUrl ?? '')
      setThemeContentLogoDataUrl('')
      setThemeContentLogoFileName('')
      setThemeClearContentLogo(false)
      setThemeContentLogoAlign(editing.contentLogoAlign === 'left' ? 'left' : 'right')
    } else {
      setThemeEditId('')
      setThemeName('')
      setThemePrimary('#c81e2b')
      setThemeAccent('#c81e2b')
      setThemeCoverStyle('light')
      setThemeExistingCoverLogoUrl('')
      setThemeCoverLogoDataUrl('')
      setThemeCoverLogoFileName('')
      setThemeClearCoverLogo(false)
      setThemeEndingSameAsCover(true)
      setThemeExistingEndingLogoUrl('')
      setThemeEndingLogoDataUrl('')
      setThemeEndingLogoFileName('')
      setThemeClearEndingLogo(false)
      setThemeExistingContentLogoUrl('')
      setThemeContentLogoDataUrl('')
      setThemeContentLogoFileName('')
      setThemeClearContentLogo(false)
      setThemeContentLogoAlign('right')
    }
    setThemeModalOpen(true)
  }

  const readFileDataUrl = (file: File): Promise<string> => new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result ?? ''))
    reader.onerror = () => reject(reader.error ?? new Error('读取文件失败'))
    reader.readAsDataURL(file)
  })

  const handlePickThemeLogo = async (
    slot: 'cover' | 'ending' | 'content',
    file: File | null,
  ): Promise<void> => {
    if (file == null) return
    setThemeErr('')
    if (file.size === 0) {
      setThemeErr('所选 Logo 图片内容为空，请重新选择')
      return
    }
    if (file.size > 10 * 1024 * 1024) {
      setThemeErr('Logo 图片超过 10MB 上限，请压缩后再上传')
      return
    }
    try {
      const dataUrl = await readFileDataUrl(file)
      if (dataUrl === '') {
        setThemeErr('读取 Logo 图片失败，请重试')
        return
      }
      if (slot === 'cover') {
        setThemeCoverLogoDataUrl(dataUrl)
        setThemeCoverLogoFileName(file.name)
        setThemeClearCoverLogo(false)
      } else if (slot === 'ending') {
        setThemeEndingLogoDataUrl(dataUrl)
        setThemeEndingLogoFileName(file.name)
        setThemeClearEndingLogo(false)
      } else {
        setThemeContentLogoDataUrl(dataUrl)
        setThemeContentLogoFileName(file.name)
        setThemeClearContentLogo(false)
      }
    } catch (e) {
      setThemeErr('读取 Logo 图片失败：' + (e instanceof Error ? e.message : String(e)))
    }
  }

  const doSaveCustomTheme = async (): Promise<void> => {
    const cleanName = themeName.trim()
    if (cleanName === '') {
      setThemeErr('请填写主题名称')
      return
    }
    if (themeBusy) return
    const normPrimary = parseColorInputToHex(themePrimary)
    const normAccent = parseColorInputToHex(themeAccent)
    if (themePrimaryDirtyRef.current != null) {
      recordRecentColor(themePrimaryDirtyRef.current)
      themePrimaryDirtyRef.current = null
    } else if (normPrimary != null) {
      recordRecentColor(normPrimary)
    }
    if (themeAccentDirtyRef.current != null) {
      recordRecentColor(themeAccentDirtyRef.current)
      themeAccentDirtyRef.current = null
    } else if (normAccent != null) {
      recordRecentColor(normAccent)
    }
    setThemeBusy(true)
    setThemeErr('')
    try {
      const j = await apiPost<{
        ok?: boolean
        error?: string
        theme?: PptThemeSpec
        custom?: PptThemeSpec[]
      }>(API + '/ppt-themes/save', {
        ...(themeEditId !== '' ? { id: themeEditId } : {}),
        name: cleanName,
        primary: normPrimary ?? themePrimary,
        accent: normAccent ?? themeAccent,
        coverStyle: themeCoverStyle,
        logoPlacement: 'cover-ending',
        endingSameAsCover: themeEndingSameAsCover,
        contentLogoAlign: themeContentLogoAlign,
        ...(themeCoverLogoDataUrl !== '' ? { coverLogoDataUrl: themeCoverLogoDataUrl, coverLogoFileName: themeCoverLogoFileName } : {}),
        ...(themeClearCoverLogo ? { clearCoverLogo: true } : {}),
        ...(!themeEndingSameAsCover && themeEndingLogoDataUrl !== '' ? { endingLogoDataUrl: themeEndingLogoDataUrl, endingLogoFileName: themeEndingLogoFileName } : {}),
        ...(!themeEndingSameAsCover && themeClearEndingLogo ? { clearEndingLogo: true } : {}),
        ...(themeContentLogoDataUrl !== '' ? { contentLogoDataUrl: themeContentLogoDataUrl, contentLogoFileName: themeContentLogoFileName } : {}),
        ...(themeClearContentLogo ? { clearContentLogo: true } : {}),
      })
      if (j.ok !== true || j.theme == null) {
        setThemeErr(String(j.error ?? '保存自定义主题失败'))
        return
      }
      const assetPrefix = API + '/ppt-themes/asset'
      const uploadedCover = themeCoverLogoDataUrl !== ''
      const uploadedEnding = !themeEndingSameAsCover && themeEndingLogoDataUrl !== ''
      const uploadedContent = themeContentLogoDataUrl !== ''
      const missingPersistedLogo =
        (uploadedCover && !(j.theme.coverLogoUrl ?? '').startsWith(assetPrefix))
        || (uploadedEnding && !(j.theme.endingLogoUrl ?? '').startsWith(assetPrefix))
        || (uploadedContent && !(j.theme.contentLogoUrl ?? '').startsWith(assetPrefix))
      if (missingPersistedLogo) {
        setThemeErr('Logo 未写入后端：当前 DSH 后端进程仍在使用重启前的旧插件缓存，请完全重启 DSH（或重载插件）后再保存。')
        return
      }
      if (Array.isArray(j.custom)) setCustomThemes(j.custom)
      else await loadCustomThemes()
      updateDeck((cur) => ({ ...cur, themeId: j.theme!.id as PptThemeId }))
      setThemeModalOpen(false)
      props.toast(`已保存并应用自定义主题「${j.theme.name}」`)
    } catch (e) {
      setThemeErr(e instanceof Error ? e.message : String(e))
    } finally {
      setThemeBusy(false)
    }
  }

  const doDeleteCustomTheme = async (target: PptThemeSpec): Promise<void> => {
    if (themeBusy) return
    setThemeBusy(true)
    try {
      const j = await apiPost<{ ok?: boolean; error?: string; custom?: PptThemeSpec[] }>(
        API + '/ppt-themes/delete',
        { id: target.id },
      )
      if (j.ok !== true) {
        props.toast(String(j.error ?? '删除自定义主题失败'))
        return
      }
      if (Array.isArray(j.custom)) setCustomThemes(j.custom)
      else setCustomThemes((prev) => prev.filter((x) => x.id !== target.id))
      if (themeEditId === target.id) {
        openThemeModal()
      }
      if (deck?.themeId === target.id) {
        updateDeck((cur) => ({ ...cur, themeId: 'gov-blue' }))
      }
      setDelThemeTarget(null)
      props.toast(`已删除自定义主题「${target.name}」`)
    } catch (e) {
      props.toast(e instanceof Error ? e.message : String(e))
    } finally {
      setThemeBusy(false)
    }
  }

  const dirty = useMemo(() => {
    if (deck == null || origJson === '') return false
    return JSON.stringify(deck) !== origJson
  }, [deck, origJson])

  const ungeneratedCount = useMemo(() => {
    if (deck == null) return 0
    return deck.slides.filter((s) => s.kind === 'content' && (s.generatedAt ?? '').trim() === '').length
  }, [deck])

  const onStateChangeRef = useRef(props.onStateChange)
  onStateChangeRef.current = props.onStateChange

  useEffect(() => {
    onStateChangeRef.current?.({
      dirty,
      saving,
      exporting,
      ungeneratedCount,
      generatingAll: generatingBatch || generatingSlideId !== '',
    })
  }, [dirty, saving, exporting, ungeneratedCount, generatingBatch, generatingSlideId])

  useEffect(() => {
    const ref = props.saveTriggerRef
    if (ref == null) return
    ref.current = () => saveRef.current()
    return () => {
      ref.current = null
    }
  }, [props.saveTriggerRef])

  useEffect(() => {
    const ref = props.generateAllTriggerRef
    if (ref == null) return
    ref.current = () => generateAllRef.current()
    return () => {
      ref.current = null
    }
  }, [props.generateAllTriggerRef])

  useEffect(() => {
    const el = viewMode === 'single' ? singleStageRef.current : contScrollRef.current
    if (el == null) return
    const sync = (): void => {
      const w = el.clientWidth
      const hPx = el.clientHeight
      if (w > 0 && hPx > 0) {
        setStageBox((prev) => (prev.w === w && prev.h === hPx ? prev : { w, h: hPx }))
      }
    }
    sync()
    if (typeof ResizeObserver !== 'function') return
    const ro = new ResizeObserver(() => sync())
    ro.observe(el)
    return () => { ro.disconnect() }
  }, [loading, deck != null, viewMode, isMobile, mobileTab])

  useEffect(() => {
    const colEl = stageColRef.current
    if (colEl == null) return
    const syncCol = (): void => {
      const hPx = colEl.clientHeight
      if (hPx > 0) setStageColH((prev) => (prev === hPx ? prev : hPx))
    }
    syncCol()
    if (typeof ResizeObserver !== 'function') return
    const ro = new ResizeObserver(() => syncCol())
    ro.observe(colEl)
    return () => { ro.disconnect() }
  }, [loading, deck != null, isMobile, mobileTab])

  useEffect(() => () => {
    notesDragCleanupRef.current?.()
    notesDragCleanupRef.current = null
  }, [])

  const staleSet = useMemo(() => new Set(staleSlideIds), [staleSlideIds])

  const activeSlideIndex = useMemo(() => {
    if (deck == null || deck.slides.length === 0) return -1
    const idx = deck.slides.findIndex((s) => s.id === activeSlideId)
    return idx >= 0 ? idx : 0
  }, [deck, activeSlideId])

  const activeSlide: PptSlide | null = useMemo(() => {
    if (deck == null || activeSlideIndex < 0) return null
    return deck.slides[activeSlideIndex] ?? null
  }, [deck, activeSlideIndex])

  // Prompt 236：演讲备注自动高度测量（notesOpen && manualNotesHeight == null 时按内容 scrollHeight 自动伸缩）
  useEffect(() => {
    if (!notesOpen || manualNotesHeight != null) return
    const ta = notesTextareaRef.current
    if (ta == null) return
    const measure = (): void => {
      const prevHeight = ta.style.height
      const prevFlex = ta.style.flex
      ta.style.flex = '0 0 auto'
      ta.style.height = 'auto'
      const contentH = ta.scrollHeight
      ta.style.height = prevHeight
      ta.style.flex = prevFlex
      const headH = notesHeadRef.current?.offsetHeight || 32
      const colH = stageColRef.current?.clientHeight || stageColH
      const maxAutoH = colH > 0
        ? Math.max(PPT_NOTES_AUTO_MIN_H, Math.min(PPT_NOTES_AUTO_MAX_H, Math.round(colH * 0.42)))
        : PPT_NOTES_AUTO_MAX_H
      // 6px 分隔条 + 标题栏高度 + textarea 内容高度 + 底部留白 12px
      const rawTotal = 6 + headH + contentH + 12
      const nextH = Math.max(PPT_NOTES_AUTO_MIN_H, Math.min(maxAutoH, Math.ceil(rawTotal)))
      setAutoNotesHeight((prev) => (prev === nextH ? prev : nextH))
    }
    measure()
  }, [notesOpen, manualNotesHeight, activeSlide?.id, activeSlide?.speakerNotes, stageColH, stageBox.w, loading])

  const filteredChapters = useMemo(() => {
    const q = chapterSearch.trim().toLowerCase()
    if (q === '') return chapters
    return chapters.filter((c) => (
      c.title.toLowerCase().includes(q)
      || (c.headingNum ?? '').toLowerCase().includes(q)
      || (c.parentTitle ?? '').toLowerCase().includes(q)
      || c.id.toLowerCase().includes(q)
    ))
  }, [chapters, chapterSearch])

  const chapterMap = useMemo(() => {
    const m = new Map<string, PptChapterCandidate>()
    for (const c of chapters) m.set(c.id, c)
    return m
  }, [chapters])

  const loadDeck = async (): Promise<void> => {
    setLoading(true)
    setErr('')
    try {
      if (isTemplateMode) {
        const q = '?id=' + encodeURIComponent(props.deliverableId)
          + (projectDir !== '' ? '&dialog=' + encodeURIComponent(projectDir) : '')
        const j = await apiGet<{
          ok?: boolean
          error?: string
          name?: string
          deck?: PptDeck
          assets?: string[]
        }>(API + '/deliverable-templates/item' + q)
        if (j.ok !== true || j.deck == null) {
          setErr(String(j.error ?? '读取全局 PPT 模板失败'))
          return
        }
        setDeck(j.deck)
        setOrigJson(JSON.stringify(j.deck))
        setStaleSlideIds([])
        setFormVars({})
        setChapters([])
        const tplAssets = Array.isArray(j.assets) ? j.assets : []
        setProjectImages(tplAssets.map((f) => {
          const m = /\.([^.]+)$/.exec(f)
          return { rel: 'assets/' + f, name: f, ext: (m?.[1] ?? 'img').toLowerCase() }
        }))
        setActiveSlideId((prev) => (
          prev !== '' && j.deck!.slides.some((s) => s.id === prev)
            ? prev
            : (j.deck!.slides[0]?.id ?? '')
        ))
        return
      }
      const j = await apiGet<{
        ok?: boolean
        error?: string
        deck?: PptDeck
        staleSlideIds?: string[]
        formVars?: Record<string, string>
        chapters?: PptChapterCandidate[]
        projectImages?: PptProjectImage[]
      }>(API + '/deliverable/ppt?dialog=' + encodeURIComponent(projectDir) + '&id=' + encodeURIComponent(props.deliverableId))
      if (j.ok !== true || j.deck == null) {
        setErr(String(j.error ?? '读取 PPT 汇报数据失败'))
        return
      }
      setDeck(j.deck)
      setOrigJson(JSON.stringify(j.deck))
      setStaleSlideIds(Array.isArray(j.staleSlideIds) ? j.staleSlideIds : [])
      setFormVars(j.formVars ?? {})
      setChapters(Array.isArray(j.chapters) ? j.chapters : [])
      setProjectImages(Array.isArray(j.projectImages) ? j.projectImages : [])
      setActiveSlideId((prev) => (
        prev !== '' && j.deck!.slides.some((s) => s.id === prev)
          ? prev
          : (j.deck!.slides[0]?.id ?? '')
      ))
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    setActiveSlideId('')
    setChapterPickerOpen(false)
    void loadDeck()
  }, [projectDir, props.deliverableId, isTemplateMode])

  const doSave = async (opts: { silent?: boolean; deckOverride?: PptDeck } = {}): Promise<boolean> => {
    const targetDeck = opts.deckOverride ?? deck
    if (targetDeck == null || saving) return false
    setSaving(true)
    setErr('')
    try {
      if (isTemplateMode) {
        const nextName = targetDeck.title.trim() || 'PPT 模板'
        const j = await apiPost<{
          ok?: boolean
          error?: string
          deck?: PptDeck
        }>(API + '/deliverable-templates/update', {
          id: props.deliverableId,
          name: nextName,
          deck: { ...targetDeck, title: nextName },
        })
        if (j.ok !== true) {
          setErr(String(j.error ?? '保存 PPT 模板失败'))
          return false
        }
        const savedDeck = j.deck ?? { ...targetDeck, title: nextName }
        setDeck(savedDeck)
        setOrigJson(JSON.stringify(savedDeck))
        if (opts.silent !== true) props.toast('已保存全局 PPT 模板')
        props.onUpdated?.()
        return true
      }
      const j = await apiPost<{
        ok?: boolean
        error?: string
        deck?: PptDeck
        staleSlideIds?: string[]
      }>(API + '/deliverable/ppt/save', {
        dialog: projectDir,
        id: props.deliverableId,
        title: targetDeck.title,
        deck: targetDeck,
      })
      if (j.ok !== true || j.deck == null) {
        setErr(String(j.error ?? '保存 PPT 失败'))
        return false
      }
      setDeck(j.deck)
      setOrigJson(JSON.stringify(j.deck))
      setStaleSlideIds(Array.isArray(j.staleSlideIds) ? j.staleSlideIds : [])
      if (opts.silent !== true) props.toast('已保存 PPT 汇报')
      props.onUpdated?.()
      return true
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
      return false
    } finally {
      setSaving(false)
    }
  }

  const doSaveToTemplateLib = async (): Promise<void> => {
    if (isTemplateMode || deck == null || savingToLib || saving) return
    setSavingToLib(true)
    setErr('')
    try {
      const j = await apiPost<{
        ok?: boolean
        error?: string
        template?: { id: string; name: string }
      }>(API + '/deliverable-templates/save-from-project', {
        dialog: projectDir,
        id: props.deliverableId,
        name: deck.title.trim() || undefined,
        deck,
      })
      if (j.ok !== true || j.template == null) {
        setErr(String(j.error ?? '存入全局模板库失败'))
        return
      }
      props.toast('已存入全局模板库：「' + j.template.name + '」（已剥离项目专属章节绑定）')
      props.onSavedToTemplateLib?.()
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      setSavingToLib(false)
    }
  }

  saveRef.current = () => doSave()

  const selectSlideById = (slideId: string, opts: { scrollContinuous?: boolean } = {}): void => {
    setActiveSlideId(slideId)
    setLayoutMenuOpen(false)
    if (viewMode === 'continuous' && opts.scrollContinuous !== false) {
      contScrollSuppressUntilRef.current = Date.now() + 480
      const el = contCardElsRef.current.get(slideId)
      if (el != null) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' })
      }
    }
  }

  const goToSlideIndex = (nextIdx: number, opts: { scrollContinuous?: boolean } = {}): void => {
    if (deck == null || deck.slides.length === 0) return
    const clamped = Math.max(0, Math.min(deck.slides.length - 1, nextIdx))
    const target = deck.slides[clamped]
    if (target != null) selectSlideById(target.id, opts)
  }

  useEffect(() => {
    if (!layoutMenuOpen) return
    if (typeof document === 'undefined') return
    const onDown = (e: MouseEvent): void => {
      const t = e.target as Node | null
      if (layoutPopRef.current != null && t != null && !layoutPopRef.current.contains(t)) {
        setLayoutMenuOpen(false)
      }
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [layoutMenuOpen])

  useEffect(() => {
    if (viewMode !== 'continuous' || activeSlideId === '') return
    contScrollSuppressUntilRef.current = Date.now() + 360
    const id = typeof requestAnimationFrame === 'function'
      ? requestAnimationFrame(() => {
        contCardElsRef.current.get(activeSlideId)?.scrollIntoView({ behavior: 'auto', block: 'center' })
      })
      : (setTimeout(() => {
        contCardElsRef.current.get(activeSlideId)?.scrollIntoView({ behavior: 'auto', block: 'center' })
      }, 0) as unknown as number)
    return () => {
      if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(id)
      else clearTimeout(id)
    }
  }, [viewMode])

  useEffect(() => {
    if (activeSlideId === '') return
    const el = navItemElsRef.current.get(activeSlideId)
    if (el != null && typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ block: 'nearest' })
    }
  }, [activeSlideId])

  useEffect(() => {
    if (typeof document === 'undefined') return
    const isEditableTarget = (el: EventTarget | null): boolean => {
      if (el == null || !(el instanceof HTMLElement)) return false
      const tag = el.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true
      if (el.isContentEditable) return true
      return el.closest('input,textarea,select,[contenteditable="true"]') != null
    }
    const onKey = (e: KeyboardEvent): void => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's' && !e.shiftKey) {
        if (isEmbedded && props.saveTriggerRef != null) return
        e.preventDefault()
        e.stopPropagation()
        if (dirty && !saving) void saveRef.current()
        return
      }
      if (e.key === 'Escape') {
        if (layoutMenuOpen) {
          e.preventDefault()
          e.stopPropagation()
          setLayoutMenuOpen(false)
          return
        }
        if (themeModalOpen) {
          e.preventDefault()
          e.stopPropagation()
          if (!themeBusy) setThemeModalOpen(false)
          return
        }
        if (delThemeTarget != null) {
          e.preventDefault()
          e.stopPropagation()
          if (!themeBusy) setDelThemeTarget(null)
          return
        }
        if (planModalOpen) {
          e.preventDefault()
          e.stopPropagation()
          if (!planLoading && !planSubmitting) setPlanModalOpen(false)
          return
        }
        if (delConfirmOpen) {
          e.preventDefault()
          e.stopPropagation()
          if (!deleting) setDelConfirmOpen(false)
          return
        }
        if (!isEmbedded && props.onClose != null) {
          e.preventDefault()
          e.stopPropagation()
          props.onClose()
        }
        return
      }
      if (
        !e.ctrlKey && !e.metaKey && !e.altKey
        && !planModalOpen && !themeModalOpen && delThemeTarget == null && !delConfirmOpen && !layoutMenuOpen
        && deck != null && deck.slides.length > 1
        && !isEditableTarget(e.target)
      ) {
        if (e.key === 'ArrowDown' || e.key === 'PageDown') {
          if (viewMode === 'single') {
            e.preventDefault()
            goToSlideIndex(activeSlideIndex + 1, { scrollContinuous: false })
          }
        } else if (e.key === 'ArrowUp' || e.key === 'PageUp') {
          if (viewMode === 'single') {
            e.preventDefault()
            goToSlideIndex(activeSlideIndex - 1, { scrollContinuous: false })
          }
        }
      }
    }
    document.addEventListener('keydown', onKey, true)
    return () => document.removeEventListener('keydown', onKey, true)
  }, [
    dirty, saving, isEmbedded, props.saveTriggerRef, layoutMenuOpen, themeModalOpen, themeBusy, delThemeTarget, planModalOpen, planLoading, planSubmitting,
    delConfirmOpen, deleting, props.onClose, deck, activeSlideIndex, viewMode,
  ])

  const handleSingleStageWheel = (e: { deltaY: number; deltaX: number; ctrlKey?: boolean; metaKey?: boolean; preventDefault: () => void }): void => {
    if (viewMode !== 'single' || deck == null || deck.slides.length <= 1) return
    if (e.ctrlKey || e.metaKey) return
    const stageEl = singleStageRef.current
    if (stageEl != null && stageEl.scrollHeight > stageEl.clientHeight + 4) return
    const dy = e.deltaY
    if (Math.abs(dy) < 24 || Math.abs(dy) < Math.abs(e.deltaX)) return
    const now = Date.now()
    if (now - wheelLastTsRef.current < 180) {
      e.preventDefault()
      return
    }
    const nextIdx = activeSlideIndex + (dy > 0 ? 1 : -1)
    if (nextIdx >= 0 && nextIdx < deck.slides.length) {
      e.preventDefault()
      wheelLastTsRef.current = now
      goToSlideIndex(nextIdx, { scrollContinuous: false })
    }
  }

  const handleContinuousScroll = (): void => {
    if (viewMode !== 'continuous' || deck == null || deck.slides.length === 0) return
    if (Date.now() < contScrollSuppressUntilRef.current) return
    if (contScrollRafRef.current !== 0 && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(contScrollRafRef.current)
    }
    const run = (): void => {
      contScrollRafRef.current = 0
      const box = contScrollRef.current
      if (box == null) return
      const boxRect = box.getBoundingClientRect()
      const anchorY = boxRect.top + boxRect.height * 0.42
      let bestId = ''
      let bestDist = Infinity
      for (const s of deck.slides) {
        const el = contCardElsRef.current.get(s.id)
        if (el == null) continue
        const r = el.getBoundingClientRect()
        const centerY = r.top + r.height * 0.5
        const dist = Math.abs(centerY - anchorY)
        if (dist < bestDist) {
          bestDist = dist
          bestId = s.id
        }
      }
      if (bestId !== '' && bestId !== activeSlideId) {
        setActiveSlideId(bestId)
      }
    }
    if (typeof requestAnimationFrame === 'function') {
      contScrollRafRef.current = requestAnimationFrame(run)
    } else {
      run()
    }
  }

  const stepActiveFontScale = (delta: number): void => {
    if (activeSlide == null || (activeSlide.kind !== 'content' && activeSlide.kind !== 'toc')) return
    updateActiveSlide((s) => {
      const base = s.fontScale ?? (s.kind === 'content' ? computeAutoSlideFontScale(s) : 1)
      let next = Math.round((base + delta) * 20) / 20
      if (Math.abs(next - base) < 0.001) {
        next = Math.round((base + (delta > 0 ? 0.05 : -0.05)) * 20) / 20
      }
      return { ...s, fontScale: clampPptFontScale(next) }
    })
  }

  const resetActiveFontScale = (): void => {
    if (activeSlide == null || (activeSlide.kind !== 'content' && activeSlide.kind !== 'toc') || activeSlide.fontScale == null) return
    updateActiveSlide((s) => {
      const next = { ...s }
      delete next.fontScale
      return next
    })
  }

  const updateDeck = (updater: (cur: PptDeck) => PptDeck): void => {
    setDeck((cur) => (cur == null ? null : updater(cur)))
  }

  const updateActiveSlide = (updater: (s: PptSlide) => PptSlide): void => {
    if (activeSlide == null) return
    const sid = activeSlide.id
    updateDeck((cur) => ({
      ...cur,
      slides: cur.slides.map((s) => (s.id === sid ? updater(s) : s)),
    }))
  }

  const addSlide = (kind: PptSlideKind): void => {
    if (deck == null) return
    const newId = nextSlideId(deck.slides)
    const curSec = activeSlide?.sectionTitle ?? (activeSlide?.kind === 'section' ? activeSlide.title : '汇报要点')
    const created = createBlankSlide(kind, newId, {
      sectionTitle: curSec,
      title: kind === 'section' ? '新汇报章节' : '新内容页',
    })
    // 默认插在当前选中页之后，结束页之前
    const endingIdx = deck.slides.findIndex((s) => s.kind === 'ending')
    let insertAt = activeSlideIndex >= 0 ? activeSlideIndex + 1 : deck.slides.length
    if (endingIdx >= 0 && insertAt > endingIdx && kind !== 'ending') insertAt = endingIdx
    const nextSlides = [...deck.slides]
    nextSlides.splice(insertAt, 0, created)
    updateDeck((cur) => ({ ...cur, slides: nextSlides }))
    setActiveSlideId(newId)
  }

  const moveSlide = (index: number, delta: -1 | 1): void => {
    if (deck == null) return
    const target = index + delta
    if (target < 0 || target >= deck.slides.length) return
    const nextSlides = [...deck.slides]
    const [picked] = nextSlides.splice(index, 1)
    nextSlides.splice(target, 0, picked)
    updateDeck((cur) => ({ ...cur, slides: nextSlides }))
  }

  const deleteSlide = (id: string): void => {
    if (deck == null || deck.slides.length <= 1) return
    const idx = deck.slides.findIndex((s) => s.id === id)
    if (idx < 0) return
    const nextSlides = deck.slides.filter((s) => s.id !== id)
    updateDeck((cur) => ({ ...cur, slides: nextSlides }))
    if (activeSlideId === id) {
      const nextActive = nextSlides[Math.min(idx, nextSlides.length - 1)]
      setActiveSlideId(nextActive?.id ?? '')
    }
  }

  const doGenerateSingle = async (slideId: string): Promise<void> => {
    if (deck == null || generatingSlideId !== '' || generatingBatch) return
    setGeneratingSlideId(slideId)
    setErr('')
    try {
      const j = await apiPost<{
        ok?: boolean
        error?: string
        deck?: PptDeck
        generatedIds?: string[]
        errors?: Array<{ slideId: string; error: string }>
        staleSlideIds?: string[]
      }>(API + '/deliverable/ppt/generate-slide', {
        dialog: projectDir,
        id: props.deliverableId,
        slideId,
        lockLayout,
        deck,
      })
      if (j.deck != null) {
        setDeck(j.deck)
        setOrigJson(JSON.stringify(j.deck))
      }
      if (Array.isArray(j.staleSlideIds)) setStaleSlideIds(j.staleSlideIds)
      if (j.ok !== true) {
        setErr(String(j.error ?? j.errors?.[0]?.error ?? 'AI 生成该页失败'))
        return
      }
      props.toast('已完成本页 PPT 内容生成')
      props.onUpdated?.()
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      setGeneratingSlideId('')
    }
  }

  const doGenerateMissing = async (): Promise<void> => {
    if (deck == null || generatingBatch || generatingSlideId !== '') return
    setGeneratingBatch(true)
    setErr('')
    try {
      const j = await apiPost<{
        ok?: boolean
        error?: string
        deck?: PptDeck
        generatedIds?: string[]
        errors?: Array<{ slideId: string; error: string }>
        staleSlideIds?: string[]
      }>(API + '/deliverable/ppt/generate-slide', {
        dialog: projectDir,
        id: props.deliverableId,
        mode: 'missing',
        lockLayout,
        deck,
      })
      if (j.deck != null) {
        setDeck(j.deck)
        setOrigJson(JSON.stringify(j.deck))
      }
      if (Array.isArray(j.staleSlideIds)) setStaleSlideIds(j.staleSlideIds)
      const okCnt = Array.isArray(j.generatedIds) ? j.generatedIds.length : 0
      const errCnt = Array.isArray(j.errors) ? j.errors.length : 0
      if (j.ok !== true && okCnt === 0) {
        setErr(String(j.error ?? '批量生成未生成页失败'))
        return
      }
      if (okCnt === 0) props.toast('当前所有内容页均已生成')
      else if (errCnt > 0) props.toast(`已生成 ${okCnt} 页，${errCnt} 页失败`)
      else props.toast(`已一键生成 ${okCnt} 页 PPT 内容`)
      props.onUpdated?.()
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      setGeneratingBatch(false)
    }
  }

  generateAllRef.current = () => doGenerateMissing()

  const applyCanvasFit = (mode: 'page' | 'width'): void => {
    setCanvasFit(mode)
    setZoomBaseMode(mode)
    setCanvasZoom(1)
  }

  const stepCanvasZoom = (delta: number): void => {
    setCanvasFit('manual')
    setCanvasZoom((prev) => {
      const base = canvasFit === 'manual' ? prev : 1
      const next = Math.round((base + delta) * 10) / 10
      return Math.max(PPT_ZOOM_MIN, Math.min(PPT_ZOOM_MAX, next))
    })
  }

  const resetNotesAutoHeight = (): void => {
    saveStoredNotesHeight(null)
    setManualNotesHeight(null)
    props.toast('演讲备注已恢复自动高度')
  }

  const startNotesDrag = (e: {
    button?: number
    clientY: number
    pointerId?: number
    preventDefault: () => void
    currentTarget?: { setPointerCapture?: (id: number) => void; releasePointerCapture?: (id: number) => void } | null
  }): void => {
    if (e.button != null && e.button !== 0) return
    e.preventDefault()
    notesDragCleanupRef.current?.()
    const targetEl = e.currentTarget ?? null
    const pointerId = e.pointerId
    if (pointerId != null) {
      try { targetEl?.setPointerCapture?.(pointerId) } catch { /* ignore */ }
    }
    const startY = e.clientY
    const wasOpen = notesOpen
    const colH = stageColRef.current?.clientHeight || stageColH || 600
    const maxManualH = Math.max(PPT_NOTES_MANUAL_MIN_H, Math.round(colH * 0.55))
    const curShownH = manualNotesHeight != null
      ? Math.max(PPT_NOTES_MANUAL_MIN_H, Math.min(maxManualH, manualNotesHeight))
      : autoNotesHeight
    const startH = wasOpen ? curShownH : ((notesHeadRef.current?.offsetHeight || 32) + 6)
    let openedDuringDrag = wasOpen
    let lastManualH: number | null = null
    setNotesDragging(true)

    const onMove = (ev: PointerEvent): void => {
      const deltaUp = startY - ev.clientY
      if (!openedDuringDrag) {
        if (deltaUp <= 12) return
        openedDuringDrag = true
        setNotesOpen(true)
      }
      const rawH = startH + deltaUp
      const clampedH = Math.max(PPT_NOTES_MANUAL_MIN_H, Math.min(maxManualH, Math.round(rawH)))
      lastManualH = clampedH
      setManualNotesHeight(clampedH)
    }

    const cleanup = (): void => {
      if (typeof window !== 'undefined') {
        window.removeEventListener('pointermove', onMove)
        window.removeEventListener('pointerup', onUp)
        window.removeEventListener('pointercancel', onUp)
      }
      if (pointerId != null) {
        try { targetEl?.releasePointerCapture?.(pointerId) } catch { /* ignore */ }
      }
      notesDragCleanupRef.current = null
      setNotesDragging(false)
    }

    const onUp = (): void => {
      cleanup()
      if (lastManualH != null) saveStoredNotesHeight(lastManualH)
    }

    notesDragCleanupRef.current = cleanup
    if (typeof window !== 'undefined') {
      window.addEventListener('pointermove', onMove)
      window.addEventListener('pointerup', onUp)
      window.addEventListener('pointercancel', onUp)
    }
  }

  const toggleSourceChapter = (unitId: string): void => {
    if (activeSlide == null || activeSlide.kind !== 'content') return
    updateActiveSlide((s) => {
      const cur = Array.isArray(s.sourceUnitIds) ? s.sourceUnitIds : []
      const next = cur.includes(unitId) ? cur.filter((x) => x !== unitId) : [...cur, unitId]
      return { ...s, sourceUnitIds: next }
    })
  }

  const switchLayout = (nextLayout: PptLayoutId): void => {
    if (activeSlide == null || activeSlide.kind !== 'content') return
    updateActiveSlide((s) => {
      const next: PptSlide = { ...s, layout: nextLayout }
      if (nextLayout === 'table' && (s.table == null || s.table.headers.length === 0)) {
        next.table = {
          headers: ['项目/维度', '关键指标', '说明'],
          rows: [
            ['指标项 1', '待补充', '—'],
            ['指标项 2', '待补充', '—'],
          ],
        }
      } else if (nextLayout !== 'table' && (!Array.isArray(s.items) || s.items.length === 0)) {
        next.items = defaultItemsForLayout(nextLayout)
      }
      return next
    })
  }

  const updateItemField = (idx: number, patch: Partial<PptSlideItem>): void => {
    updateActiveSlide((s) => {
      const items = [...(s.items ?? [])]
      if (items[idx] == null) return s
      items[idx] = { ...items[idx], ...patch }
      return { ...s, items }
    })
  }

  const addSlideItem = (): void => {
    updateActiveSlide((s) => {
      const items = [...(s.items ?? [])]
      items.push({ title: '新要点 ' + String(items.length + 1), detail: '' })
      return { ...s, items }
    })
  }

  const removeSlideItem = (idx: number): void => {
    updateActiveSlide((s) => {
      const items = (s.items ?? []).filter((_, i) => i !== idx)
      return { ...s, items }
    })
  }

  const updateTableHeader = (colIdx: number, val: string): void => {
    updateActiveSlide((s) => {
      const tbl = s.table ?? { headers: ['列 1', '列 2'], rows: [['', '']] }
      const headers = [...tbl.headers]
      headers[colIdx] = val
      return { ...s, table: { ...tbl, headers } }
    })
  }

  const updateTableCell = (rowIdx: number, colIdx: number, val: string): void => {
    updateActiveSlide((s) => {
      const tbl = s.table ?? { headers: ['列 1', '列 2'], rows: [['', '']] }
      const rows = tbl.rows.map((r, ri) => (ri === rowIdx ? r.map((c, ci) => (ci === colIdx ? val : c)) : r))
      return { ...s, table: { ...tbl, rows } }
    })
  }

  const addTableRow = (): void => {
    updateActiveSlide((s) => {
      const tbl = s.table ?? { headers: ['维度', '指标', '说明'], rows: [] }
      return { ...s, table: { ...tbl, rows: [...tbl.rows, tbl.headers.map(() => '')] } }
    })
  }

  const removeTableRow = (rowIdx: number): void => {
    updateActiveSlide((s) => {
      if (s.table == null) return s
      return { ...s, table: { ...s.table, rows: s.table.rows.filter((_, i) => i !== rowIdx) } }
    })
  }

  const doExportPptx = async (): Promise<void> => {
    if (isTemplateMode || deck == null || exporting || saving) return
    setExporting(true)
    setErr('')
    try {
      const j = await apiPost<{
        ok?: boolean
        error?: string
        relPath?: string
        fileName?: string
        size?: number
        deck?: PptDeck
      }>(API + '/deliverable/export-pptx', {
        dialog: projectDir,
        id: props.deliverableId,
        ...(dirty ? { deck } : {}),
      })
      if (j.ok !== true || !j.relPath) {
        setErr(String(j.error ?? '导出 PPTX 失败'))
        return
      }
      if (j.deck != null) {
        setDeck(j.deck)
        setOrigJson(JSON.stringify(j.deck))
      }
      props.toast('已导出 PPTX：' + j.relPath)
      props.onOpenFiles?.(j.relPath)
      props.onUpdated?.()
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      setExporting(false)
    }
  }

  const resolveImageUrl = (rel: string): string => {
    const clean = rel.replace(/\\/g, '/')
    if (isTemplateMode) {
      const file = clean.replace(/^assets\//, '')
      return API + '/deliverable-templates/asset?id=' + encodeURIComponent(props.deliverableId) + '&file=' + encodeURIComponent(file)
    }
    return API + '/deliverable/ppt/asset?dialog=' + encodeURIComponent(projectDir) + '&rel=' + encodeURIComponent(clean)
  }

  const handleUploadLocalImage = async (file: File): Promise<void> => {
    if (activeSlide == null || activeSlide.kind !== 'content' || uploadingImage) return
    setUploadingImage(true)
    setErr('')
    try {
      const dataUrl = await new Promise<string>((resolveRead, rejectRead) => {
        const reader = new FileReader()
        reader.onload = () => resolveRead(typeof reader.result === 'string' ? reader.result : '')
        reader.onerror = () => rejectRead(new Error('读取本地图片失败'))
        reader.readAsDataURL(file)
      })
      const endpoint = isTemplateMode ? (API + '/deliverable-templates/upload-image') : (API + '/deliverable/ppt/upload-image')
      const payload = isTemplateMode
        ? { id: props.deliverableId, name: file.name, data: dataUrl }
        : { dialog: projectDir, id: props.deliverableId, name: file.name, data: dataUrl }
      const j = await apiPost<{
        ok?: boolean
        error?: string
        image?: PptProjectImage
        rel?: string
        name?: string
        ext?: string
      }>(endpoint, payload)
      if (j.ok !== true || !j.rel) {
        setErr(String(j.error ?? '上传图片失败'))
        return
      }
      const uploaded: PptProjectImage = j.image ?? { rel: j.rel, name: j.name ?? file.name, ext: j.ext ?? '' }
      setProjectImages((prev) => [uploaded, ...prev.filter((x) => x.rel !== uploaded.rel)])
      updateActiveSlide((s) => ({
        ...s,
        image: {
          rel: uploaded.rel,
          caption: s.image?.caption || uploaded.name.replace(/\.[^.]+$/, ''),
        },
      }))
      props.toast('已上传并绑定图件：' + uploaded.name)
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      setUploadingImage(false)
      if (imgFileInputRef.current != null) imgFileInputRef.current.value = ''
    }
  }

  const busy = saving || savingToLib || exporting || uploadingImage || generatingBatch || generatingSlideId !== ''
  const isCurrentStale = activeSlide != null && staleSet.has(activeSlide.id)
  const diagramLayouts = useMemo(() => PPT_LAYOUTS.filter((l) => l.group === 'diagram'), [])
  const visualLayouts = useMemo(() => PPT_LAYOUTS.filter((l) => l.group === 'visual'), [])
  const sortedProjectImages = useMemo(() => {
    const bound = new Set(activeSlide?.sourceUnitIds ?? [])
    return [...projectImages].sort((a, b) => {
      const aHit = a.unitId != null && bound.has(a.unitId) ? 1 : 0
      const bHit = b.unitId != null && bound.has(b.unitId) ? 1 : 0
      if (aHit !== bHit) return bHit - aHit
      return a.rel.localeCompare(b.rel)
    })
  }, [projectImages, activeSlide?.sourceUnitIds])

  const chapterImgCounts = useMemo(() => {
    const m = new Map<string, number>()
    for (const img of projectImages) {
      if (img.unitId) m.set(img.unitId, (m.get(img.unitId) ?? 0) + 1)
    }
    for (const c of chapters) {
      if (typeof c.imageCount === 'number' && c.imageCount > (m.get(c.id) ?? 0)) {
        m.set(c.id, c.imageCount)
      }
    }
    return m
  }, [chapters, projectImages])

  const planChapterGroups = useMemo(() => {
    const q = planSearch.trim().toLowerCase()
    const filtered = q === ''
      ? chapters
      : chapters.filter((c) => (
        c.title.toLowerCase().includes(q)
        || (c.groupTitle ?? '').toLowerCase().includes(q)
        || (c.headingNum ?? '').toLowerCase().includes(q)
        || c.id.toLowerCase().includes(q)
      ))
    const groups: Array<{
      groupKey: string
      groupTitle: string
      items: PptChapterCandidate[]
      contentCount: number
      imageCount: number
    }> = []
    const byKey = new Map<string, (typeof groups)[number]>()
    for (const c of filtered) {
      const key = (c.groupId ?? '').trim() || (c.groupTitle ?? '').trim() || '__ungrouped__'
      const title = (c.groupTitle ?? '').trim() || '方案章节'
      let g = byKey.get(key)
      if (g == null) {
        g = { groupKey: key, groupTitle: title, items: [], contentCount: 0, imageCount: 0 }
        byKey.set(key, g)
        groups.push(g)
      }
      g.items.push(c)
      if (c.hasContent) g.contentCount += 1
      g.imageCount += chapterImgCounts.get(c.id) ?? 0
    }
    return groups
  }, [chapters, planSearch, chapterImgCounts])

  const openPlanModal = (): void => {
    setPlanStep(1)
    setPlanErr('')
    setPlanSearch('')
    setPlanDrafts([])
    setPlanMeta(null)
    setPlanInsertPos('before-ending')
    setPlanModalOpen(true)
  }

  const togglePlanUnit = (unitId: string): void => {
    setPlanUnitIds((prev) => (prev.includes(unitId) ? prev.filter((x) => x !== unitId) : [...prev, unitId]))
  }

  const togglePlanGroup = (ids: readonly string[]): void => {
    setPlanUnitIds((prev) => {
      const allIn = ids.length > 0 && ids.every((id) => prev.includes(id))
      if (allIn) return prev.filter((id) => !ids.includes(id))
      const next = [...prev]
      for (const id of ids) {
        if (!next.includes(id)) next.push(id)
      }
      return next
    })
  }

  const doRunPlanChapters = async (): Promise<void> => {
    if (planUnitIds.length === 0 || planLoading) return
    setPlanLoading(true)
    setPlanErr('')
    try {
      const j = await apiPost<{
        ok?: boolean
        error?: string
        plannedSlides?: Array<{
          kind: 'section' | 'content'
          sectionTitle: string
          title: string
          subtitle?: string
          aiPrompt: string
          recommendedLayout: PptLayoutId
          sourceUnitIds: string[]
          image?: { rel: string; caption?: string }
        }>
        totalChars?: number
        imageCount?: number
      }>(API + '/deliverable/ppt/plan-chapters', {
        dialog: projectDir,
        id: props.deliverableId,
        unitIds: planUnitIds,
        density: planDensity,
        includeSectionDivider: planIncludeDivider,
      })
      if (j.ok !== true || !Array.isArray(j.plannedSlides) || j.plannedSlides.length === 0) {
        setPlanErr(String(j.error ?? 'AI 智能拆页规划失败，请重试'))
        return
      }
      setPlanDrafts(j.plannedSlides.map((d, idx) => ({
        key: 'plan_' + String(Date.now()) + '_' + String(idx),
        selected: true,
        kind: d.kind === 'section' ? 'section' : 'content',
        sectionTitle: d.sectionTitle || '汇报要点',
        title: d.title || '未命名页面',
        ...(d.subtitle ? { subtitle: d.subtitle } : {}),
        aiPrompt: d.aiPrompt || '',
        recommendedLayout: d.recommendedLayout || 'cards',
        sourceUnitIds: Array.isArray(d.sourceUnitIds) ? d.sourceUnitIds : [...planUnitIds],
        ...(d.image?.rel ? { image: d.image } : {}),
      })))
      setPlanMeta({ totalChars: j.totalChars ?? 0, imageCount: j.imageCount ?? 0 })
      setPlanStep(2)
    } catch (e) {
      setPlanErr(e instanceof Error ? e.message : String(e))
    } finally {
      setPlanLoading(false)
    }
  }

  const doApplyPlanDrafts = async (generateAfter: boolean): Promise<void> => {
    if (deck == null || planSubmitting) return
    const chosen = planDrafts.filter((d) => d.selected)
    if (chosen.length === 0) {
      setPlanErr('请至少勾选 1 页分镜')
      return
    }
    setPlanSubmitting(true)
    setPlanErr('')
    try {
      const accSlides: PptSlide[] = [...deck.slides]
      const inserted: PptSlide[] = []
      for (const d of chosen) {
        const sid = nextSlideId([...accSlides, ...inserted])
        if (d.kind === 'section') {
          const sec = createBlankSlide('section', sid, {
            sectionTitle: d.sectionTitle,
            title: d.title.trim() || d.sectionTitle,
          })
          if (d.subtitle) sec.subtitle = d.subtitle
          inserted.push(sec)
        } else {
          const sl = createBlankSlide('content', sid, {
            sectionTitle: d.sectionTitle,
            title: d.title.trim() || '新内容页',
            layout: d.recommendedLayout,
          })
          sl.sourceUnitIds = [...d.sourceUnitIds]
          sl.aiPrompt = d.aiPrompt
          if (d.image?.rel) sl.image = { ...d.image }
          inserted.push(sl)
        }
      }

      const endingIdx = accSlides.findIndex((s) => s.kind === 'ending')
      let insertAt = endingIdx >= 0 ? endingIdx : accSlides.length
      if (planInsertPos === 'after-current') {
        insertAt = activeSlideIndex >= 0 ? activeSlideIndex + 1 : accSlides.length
      }
      accSlides.splice(insertAt, 0, ...inserted)
      const nextDeck: PptDeck = { ...deck, slides: accSlides }

      const savedOk = await doSave({ silent: true, deckOverride: nextDeck })
      if (!savedOk) {
        setPlanErr('保存拆页目录失败，请重试')
        return
      }
      setActiveSlideId(inserted[0].id)
      setPlanModalOpen(false)

      const contentIds = inserted.filter((s) => s.kind === 'content').map((s) => s.id)
      if (!generateAfter || contentIds.length === 0) {
        props.toast(`已加入 ${inserted.length} 页分镜到汇报目录`)
        return
      }

      setGeneratingBatch(true)
      try {
        const j = await apiPost<{
          ok?: boolean
          error?: string
          deck?: PptDeck
          generatedIds?: string[]
          errors?: Array<{ slideId: string; error: string }>
          staleSlideIds?: string[]
        }>(API + '/deliverable/ppt/generate-slide', {
          dialog: projectDir,
          id: props.deliverableId,
          slideIds: contentIds,
          lockLayout: true,
          deck: nextDeck,
        })
        if (j.deck != null) {
          setDeck(j.deck)
          setOrigJson(JSON.stringify(j.deck))
        }
        if (Array.isArray(j.staleSlideIds)) setStaleSlideIds(j.staleSlideIds)
        const okCnt = Array.isArray(j.generatedIds) ? j.generatedIds.length : 0
        const errCnt = Array.isArray(j.errors) ? j.errors.length : 0
        if (j.ok !== true && okCnt === 0) {
          setErr(String(j.error ?? '批量生成拆页内容失败'))
        } else if (errCnt > 0) {
          props.toast(`已加入 ${inserted.length} 页并生成 ${okCnt} 页（${errCnt} 页失败）`)
        } else {
          props.toast(`已加入 ${inserted.length} 页并完成 ${okCnt} 页内容生成`)
        }
        props.onUpdated?.()
      } finally {
        setGeneratingBatch(false)
      }
    } catch (e) {
      setPlanErr(e instanceof Error ? e.message : String(e))
    } finally {
      setPlanSubmitting(false)
    }
  }

  const renderRightInspector = (): unknown => {
    if (deck == null || activeSlide == null) return null
    const takeawayLen = (activeSlide.takeaway ?? '').length
    const autoTocEntries = activeSlide.kind === 'toc' ? buildTocEntries(deck) : []
    const tocMode: 'auto' | 'custom' = activeSlide.kind === 'toc'
      ? (activeSlide.tocMode === 'auto' || activeSlide.tocMode === 'custom'
        ? activeSlide.tocMode
        : ((activeSlide.items?.length ?? 0) > 0 ? 'custom' : 'auto'))
      : 'auto'
    const buildSeedTocItems = (): PptSlideItem[] => {
      if (autoTocEntries.length > 0) {
        return autoTocEntries.slice(0, 10).map((e) => ({
          title: e.title,
          ...(e.slideCount > 0 ? { detail: `${e.slideCount} 页核心内容` } : {}),
        }))
      }
      return [
        { title: '章节一' },
        { title: '章节二' },
        { title: '章节三' },
        { title: '章节四' },
      ]
    }
    const tocLabelForIndex = (idx1: number): string => {
      const cn = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十']
      return idx1 >= 1 && idx1 <= cn.length ? ('章节' + cn[idx1 - 1]) : ('目录项 ' + String(idx1))
    }
    const setCustomTocCount = (targetCount: number): void => {
      const clamped = Math.min(10, Math.max(1, targetCount))
      updateActiveSlide((s) => {
        const cur = [...(s.items ?? [])]
        while (cur.length < clamped) {
          cur.push({ title: tocLabelForIndex(cur.length + 1) })
        }
        return { ...s, tocMode: 'custom', items: cur.slice(0, clamped) }
      })
    }
    const moveTocItem = (idx: number, delta: -1 | 1): void => {
      updateActiveSlide((s) => {
        const cur = [...(s.items ?? [])]
        const nextIdx = idx + delta
        if (nextIdx < 0 || nextIdx >= cur.length) return s
        const [picked] = cur.splice(idx, 1)
        cur.splice(nextIdx, 0, picked)
        return { ...s, tocMode: 'custom', items: cur }
      })
    }
    const customTocItems = activeSlide.items ?? []
    const hasTopInspectorBlock = (!isTemplateMode && activeSlide.kind === 'content')
      || (activeSlide.kind === 'content' && isVisualPptLayout(activeSlide.layout))
      || activeSlide.kind === 'toc'

    return h('div', { className: 'sw-ppt-inspector' + (isMobile ? ' is-mobile' : '') },
      // 0. 目录页配置（仅 kind === 'toc' 展示：自动汇总 / 自定义目录双模式）
      activeSlide.kind === 'toc'
        ? h('div', {
          style: {
            display: 'flex',
            flexDirection: 'column',
            gap: '9px',
            padding: '10px',
            borderRadius: '8px',
            background: '#f8fafc',
            border: '1px solid #e2e8f0',
            minWidth: 0,
            boxSizing: 'border-box',
          },
        },
          h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '6px' } },
            h('span', { style: { fontSize: '12px', fontWeight: 700, color: '#0f172a' } }, '目录配置'),
            h('div', {
              role: 'tablist',
              'aria-label': '目录生成模式',
              style: {
                display: 'inline-flex',
                background: '#e2e8f0',
                padding: '2px',
                borderRadius: '6px',
                gap: '2px',
              },
            },
              h('button', {
                type: 'button',
                role: 'tab',
                'aria-selected': tocMode === 'auto',
                onClick: () => updateActiveSlide((s) => ({ ...s, tocMode: 'auto' })),
                style: {
                  border: 'none',
                  borderRadius: '4px',
                  padding: '3px 8px',
                  fontSize: '11px',
                  fontWeight: tocMode === 'auto' ? 700 : 500,
                  cursor: 'pointer',
                  background: tocMode === 'auto' ? '#ffffff' : 'transparent',
                  color: tocMode === 'auto' ? '#0f172a' : '#475569',
                },
              }, '自动汇总'),
              h('button', {
                type: 'button',
                role: 'tab',
                'aria-selected': tocMode === 'custom',
                onClick: () => updateActiveSlide((s) => ({
                  ...s,
                  tocMode: 'custom',
                  items: (s.items != null && s.items.length > 0) ? s.items : buildSeedTocItems(),
                })),
                style: {
                  border: 'none',
                  borderRadius: '4px',
                  padding: '3px 8px',
                  fontSize: '11px',
                  fontWeight: tocMode === 'custom' ? 700 : 500,
                  cursor: 'pointer',
                  background: tocMode === 'custom' ? '#ffffff' : 'transparent',
                  color: tocMode === 'custom' ? '#1d4ed8' : '#475569',
                },
              }, '自定义目录'),
            ),
          ),
          tocMode === 'auto'
            ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: '7px' } },
              h('div', { style: { fontSize: '11.5px', color: '#475569', lineHeight: 1.45 } },
                `当前自动识别到 ${autoTocEntries.length} 个汇报章节（支持按上限截取前 N 项）。`),
              h('div', { style: { display: 'flex', flexDirection: 'column', gap: '5px' } },
                h('span', { style: { fontSize: '11px', fontWeight: 600, color: '#64748b' } }, '展示个数'),
                h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '5px' } },
                  ...([undefined, 3, 4, 5, 6, 8] as const).map((cap) => {
                    const active = activeSlide.tocMaxItems === cap
                    return h('button', {
                      key: cap == null ? 'all' : String(cap),
                      type: 'button',
                      className: 'sw-mini' + (active ? ' on' : ''),
                      onClick: () => updateActiveSlide((s) => {
                        const next = { ...s, tocMode: 'auto' as const }
                        if (cap == null) delete next.tocMaxItems
                        else next.tocMaxItems = cap
                        return next
                      }),
                    }, cap == null ? '全部' : (String(cap) + ' 项'))
                  }),
                ),
              ),
            )
            : h('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px', minWidth: 0 } },
              h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '6px', flexWrap: 'wrap' } },
                h('div', { style: { display: 'inline-flex', alignItems: 'center', gap: '5px' } },
                  h('span', { style: { fontSize: '11.5px', fontWeight: 600, color: '#475569' } }, '目录个数'),
                  h('div', { className: 'sw-ppt-fontctl' },
                    h('button', {
                      type: 'button',
                      className: 'sw-ppt-fontctl-btn',
                      title: '减少 1 个目录项',
                      disabled: customTocItems.length <= 1,
                      onClick: () => setCustomTocCount(customTocItems.length - 1),
                    }, '−'),
                    h('span', {
                      style: {
                        minWidth: '34px',
                        textAlign: 'center',
                        fontSize: '11.5px',
                        fontWeight: 600,
                        color: '#0f172a',
                      },
                    }, String(customTocItems.length)),
                    h('button', {
                      type: 'button',
                      className: 'sw-ppt-fontctl-btn',
                      title: '增加 1 个目录项（最多 10 项）',
                      disabled: customTocItems.length >= 10,
                      onClick: () => setCustomTocCount(customTocItems.length + 1),
                    }, '+'),
                  ),
                ),
                h('button', {
                  type: 'button',
                  className: 'sw-mini',
                  title: '从当前幻灯片过渡页与章节自动刷新目录列表',
                  onClick: () => {
                    if (autoTocEntries.length === 0) {
                      props.toast('当前尚未识别到章节，已保留自定义目录')
                      return
                    }
                    updateActiveSlide((s) => ({ ...s, tocMode: 'custom', items: buildSeedTocItems() }))
                    props.toast(`已同步当前 ${Math.min(10, autoTocEntries.length)} 个章节到目录`)
                  },
                }, '同步当前章节'),
              ),
              h('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px', minWidth: 0 } },
                ...customTocItems.map((it, idx) => h('div', {
                  key: 'toc-item-' + String(idx),
                  style: {
                    border: '1px solid #e2e8f0',
                    borderRadius: '6px',
                    padding: '6px 7px',
                    background: '#ffffff',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '4px',
                    minWidth: 0,
                    boxSizing: 'border-box',
                    overflow: 'hidden',
                  },
                },
                  h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '4px', minWidth: 0 } },
                    h('span', {
                      style: {
                        fontSize: '10.5px',
                        fontWeight: 700,
                        color: '#1d4ed8',
                        background: '#eff6ff',
                        borderRadius: '4px',
                        padding: '1px 5px',
                        flexShrink: 0,
                      },
                    }, String(idx + 1).padStart(2, '0')),
                    h('div', { style: { display: 'inline-flex', alignItems: 'center', gap: '3px', flexShrink: 0 } },
                      h('button', {
                        type: 'button',
                        className: 'sw-mini',
                        title: '上移',
                        disabled: idx === 0,
                        style: { width: '22px', minWidth: '22px', height: '22px', minHeight: '22px', padding: 0, fontSize: '11px' },
                        onClick: () => moveTocItem(idx, -1),
                      }, '↑'),
                      h('button', {
                        type: 'button',
                        className: 'sw-mini',
                        title: '下移',
                        disabled: idx === customTocItems.length - 1,
                        style: { width: '22px', minWidth: '22px', height: '22px', minHeight: '22px', padding: 0, fontSize: '11px' },
                        onClick: () => moveTocItem(idx, 1),
                      }, '↓'),
                      h('button', {
                        type: 'button',
                        className: 'sw-mini',
                        title: '删除此目录项',
                        disabled: customTocItems.length <= 1,
                        style: { width: '22px', minWidth: '22px', height: '22px', minHeight: '22px', padding: 0, fontSize: '11px' },
                        onClick: () => removeSlideItem(idx),
                      }, '×'),
                    ),
                  ),
                  h('input', {
                    className: 'sw-input',
                    style: { width: '100%', minWidth: 0, boxSizing: 'border-box', fontSize: '11.5px', padding: '3px 6px', fontWeight: 600 },
                    placeholder: '目录标题',
                    value: it.title,
                    onInput: (e: { target: { value: string } }) => updateItemField(idx, { title: e.target.value }),
                  }),
                  h('input', {
                    className: 'sw-input',
                    style: { width: '100%', minWidth: 0, boxSizing: 'border-box', fontSize: '11px', padding: '3px 6px' },
                    placeholder: '可选副说明（如：3 页核心内容，留空不显示）',
                    value: it.detail ?? '',
                    onInput: (e: { target: { value: string } }) => updateItemField(idx, { detail: e.target.value }),
                  }),
                )),
              ),
            ),
        )
        : null,
      // 1. 本页 AI 生成（仅项目内内容页展示；模板库模式隐藏项目专属章节与生成操作）
      !isTemplateMode && activeSlide.kind === 'content'
        ? h('div', {
          style: {
            display: 'flex',
            flexDirection: 'column',
            gap: '8px',
            padding: '10px',
            borderRadius: '8px',
            background: '#f8fafc',
            border: '1px solid #e2e8f0',
            minWidth: 0,
            boxSizing: 'border-box',
          },
        },
          h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between' } },
            h('span', { style: { fontSize: '12px', fontWeight: 700, color: '#0f172a' } }, '本页 AI 生成'),
            h('button', {
              type: 'button',
              className: 'sw-mini',
              onClick: () => setChapterPickerOpen((v) => !v),
            }, chapterPickerOpen ? '收起章节' : ('绑定章节 (' + String((activeSlide.sourceUnitIds ?? []).length) + ')')),
          ),
          (activeSlide.sourceUnitIds ?? []).length > 0
            ? h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '4px' } },
              ...(activeSlide.sourceUnitIds ?? []).map((uid) => {
                const ch = chapterMap.get(uid)
                const label = ch != null ? ((ch.headingNum ? ch.headingNum + ' ' : '') + ch.title) : uid
                return h('span', {
                  key: uid,
                  style: {
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '4px',
                    fontSize: '11px',
                    padding: '2px 7px',
                    borderRadius: '999px',
                    background: '#eff6ff',
                    border: '1px solid #bfdbfe',
                    color: '#1e3a8a',
                  },
                },
                  h('span', { style: { maxWidth: '170px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, label),
                  h('button', {
                    type: 'button',
                    onClick: () => toggleSourceChapter(uid),
                    style: { border: 'none', background: 'transparent', cursor: 'pointer', color: '#64748b', padding: 0, fontSize: '12px', lineHeight: 1 },
                    title: '移除绑定',
                  }, '×'),
                )
              }),
            )
            : h('div', { className: 'sw-dim', style: { fontSize: '11.5px' } }, '未绑定来源章节（生成时仅参考项目表单与本页要求）'),
          chapterPickerOpen
            ? h('div', {
              style: {
                display: 'flex',
                flexDirection: 'column',
                gap: '6px',
                background: '#ffffff',
                border: '1px solid #cbd5e1',
                borderRadius: '6px',
                padding: '6px',
                minWidth: 0,
              },
            },
              h('input', {
                className: 'sw-input',
                style: { width: '100%', minWidth: 0, boxSizing: 'border-box', fontSize: '12px', padding: '4px 8px' },
                placeholder: '搜索方案章节…',
                value: chapterSearch,
                onInput: (e: { target: { value: string } }) => setChapterSearch(e.target.value),
              }),
              h('div', { style: { maxHeight: '140px', overflow: 'auto', display: 'flex', flexDirection: 'column', gap: '3px' } },
                filteredChapters.length === 0
                  ? h('div', { className: 'sw-dim', style: { fontSize: '11.5px', padding: '4px' } }, '无匹配章节')
                  : filteredChapters.map((c) => {
                    const checked = (activeSlide.sourceUnitIds ?? []).includes(c.id)
                    return h('label', {
                      key: c.id,
                      style: {
                        display: 'flex',
                        alignItems: 'center',
                        gap: '6px',
                        fontSize: '11.5px',
                        padding: '3px 4px',
                        borderRadius: '4px',
                        cursor: 'pointer',
                        background: checked ? '#eff6ff' : 'transparent',
                      },
                    },
                      h('input', {
                        type: 'checkbox',
                        checked,
                        onChange: () => toggleSourceChapter(c.id),
                      }),
                      h('span', { style: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: '#0f172a' } },
                        (c.headingNum ? c.headingNum + ' ' : '') + c.title),
                      c.hasContent
                        ? h('span', { style: { fontSize: '10px', color: '#059669', flexShrink: 0 } }, '有稿')
                        : h('span', { style: { fontSize: '10px', color: '#94a3b8', flexShrink: 0 } }, '空'),
                    )
                  }),
              ),
            )
            : null,
          h('div', { style: { display: 'flex', flexDirection: 'column', gap: '4px', minWidth: 0 } },
            h('label', { style: { fontSize: '11.5px', fontWeight: 600, color: '#475569' } }, '本页汇报要求'),
            h('textarea', {
              className: 'sw-input',
              rows: 3,
              style: { width: '100%', minWidth: 0, boxSizing: 'border-box', fontSize: '12px', resize: 'vertical', lineHeight: 1.45 },
              placeholder: '例如：提炼 3 个核心建设目标与量化成效指标，语气适合评审专家快速审阅',
              value: activeSlide.aiPrompt ?? '',
              onInput: (e: { target: { value: string } }) => updateActiveSlide((s) => ({ ...s, aiPrompt: e.target.value })),
            }),
          ),
          h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' } },
            h('label', { style: { display: 'inline-flex', alignItems: 'center', gap: '5px', fontSize: '11.5px', color: '#475569', cursor: 'pointer' } },
              h('input', {
                type: 'checkbox',
                checked: lockLayout,
                onChange: (e: { target: { checked: boolean } }) => setLockLayout(e.target.checked),
              }),
              '锁定当前图示',
            ),
            h('button', {
              type: 'button',
              className: 'sw-btn pri',
              disabled: busy,
              onClick: () => { void doGenerateSingle(activeSlide.id) },
            }, generatingSlideId === activeSlide.id ? '生成中…' : '✨ AI 生成本页'),
          ),
        )
        : null,

      // 2. 配图与图注（仅图文版式展示）
      activeSlide.kind === 'content' && isVisualPptLayout(activeSlide.layout)
        ? h('div', {
          style: {
            display: 'flex',
            flexDirection: 'column',
            gap: '7px',
            padding: '9px',
            borderRadius: '8px',
            background: '#f8fafc',
            border: '1px solid #e2e8f0',
            minWidth: 0,
            boxSizing: 'border-box',
          },
        },
          h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '6px' } },
            h('span', { style: { fontSize: '11.5px', fontWeight: 700, color: '#0f172a' } }, '配图与图注'),
            h('div', { style: { display: 'flex', gap: '4px' } },
              h('input', {
                ref: imgFileInputRef,
                type: 'file',
                accept: '.svg,.png,.jpg,.jpeg,image/svg+xml,image/png,image/jpeg',
                style: { display: 'none' },
                onChange: (e: { target: { files?: FileList | null } }) => {
                  const f = e.target.files?.[0]
                  if (f != null) void handleUploadLocalImage(f)
                },
              }),
              h('button', {
                type: 'button',
                className: 'sw-mini',
                disabled: uploadingImage,
                onClick: () => imgFileInputRef.current?.click(),
              }, uploadingImage ? '上传中…' : '上传图片/SVG'),
              activeSlide.image?.rel
                ? h('button', {
                  type: 'button',
                  className: 'sw-mini',
                  onClick: () => updateActiveSlide((s) => {
                    const next = { ...s }
                    delete next.image
                    return next
                  }),
                }, '清除')
                : null,
            ),
          ),
          activeSlide.image?.rel
            ? h('div', {
              style: {
                fontSize: '11px',
                color: '#1e3a8a',
                background: '#eff6ff',
                border: '1px solid #bfdbfe',
                borderRadius: '5px',
                padding: '4px 7px',
                wordBreak: 'break-all',
              },
            }, '已选图件：' + activeSlide.image.rel)
            : h('div', { className: 'sw-dim', style: { fontSize: '11px' } }, '尚未选择图件，可从下方项目图件快选或上传本地图片/SVG'),
          h('div', { style: { display: 'flex', flexDirection: 'column', gap: '3px' } },
            h('span', { style: { fontSize: '11px', fontWeight: 600, color: '#475569' } },
              '选择项目图件（' + String(sortedProjectImages.length) + '）'),
            sortedProjectImages.length === 0
              ? h('div', { className: 'sw-dim', style: { fontSize: '11px' } }, '暂未扫描到项目图件，可点击上方「上传图片/SVG」')
              : h('div', { style: { maxHeight: '124px', overflow: 'auto', display: 'flex', flexDirection: 'column', gap: '3px' } },
                ...sortedProjectImages.map((img) => {
                  const picked = activeSlide.image?.rel === img.rel
                  const isBoundChapter = img.unitId != null && (activeSlide.sourceUnitIds ?? []).includes(img.unitId)
                  return h('button', {
                    key: img.rel,
                    type: 'button',
                    title: img.rel,
                    onClick: () => updateActiveSlide((s) => ({
                      ...s,
                      image: {
                        rel: img.rel,
                        caption: s.image?.caption || img.name.replace(/\.[^.]+$/, ''),
                      },
                    })),
                    style: {
                      display: 'flex',
                      alignItems: 'center',
                      gap: '6px',
                      padding: '4px 6px',
                      borderRadius: '5px',
                      border: picked ? '1.5px solid #2563eb' : '1px solid #e2e8f0',
                      background: picked ? '#eff6ff' : '#ffffff',
                      cursor: 'pointer',
                      textAlign: 'left',
                      fontSize: '11px',
                      color: '#0f172a',
                    },
                  },
                    h('span', {
                      style: {
                        fontSize: '9.5px',
                        fontWeight: 700,
                        padding: '1px 4px',
                        borderRadius: '3px',
                        background: img.ext === 'svg' ? '#ecfdf5' : '#f1f5f9',
                        color: img.ext === 'svg' ? '#047857' : '#475569',
                        textTransform: 'uppercase',
                        flexShrink: 0,
                      },
                    }, img.ext || 'IMG'),
                    h('span', { style: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, img.name),
                    isBoundChapter
                      ? h('span', {
                        style: {
                          fontSize: '9.5px',
                          padding: '1px 5px',
                          borderRadius: '999px',
                          background: '#fef3c7',
                          color: '#92400e',
                          flexShrink: 0,
                        },
                      }, '本页章节')
                      : null,
                  )
                }),
              ),
          ),
          h('div', { style: { display: 'flex', flexDirection: 'column', gap: '3px', minWidth: 0 } },
            h('label', { style: { fontSize: '11px', color: '#475569' } }, '图注（可选）'),
            h('input', {
              className: 'sw-input',
              style: { width: '100%', minWidth: 0, boxSizing: 'border-box', fontSize: '11.5px', padding: '4px 7px' },
              placeholder: '例如：图 1 总体网络拓扑与安全分区示意',
              value: activeSlide.image?.caption ?? '',
              onInput: (e: { target: { value: string } }) => updateActiveSlide((s) => ({
                ...s,
                image: {
                  rel: s.image?.rel ?? '',
                  caption: e.target.value,
                },
              })),
            }),
          ),
        )
        : null,

      // 3. 页面内容微调
      h('div', {
        style: {
          display: 'flex',
          flexDirection: 'column',
          gap: '8px',
          borderTop: hasTopInspectorBlock ? '1px solid #e2e8f0' : undefined,
          paddingTop: hasTopInspectorBlock ? '10px' : '0',
          minWidth: 0,
        },
      },
        h('div', { style: { fontSize: '12px', fontWeight: 700, color: '#334155' } }, '页面内容微调'),
        activeSlide.kind === 'content'
          ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: '3px', minWidth: 0 } },
            h('label', { style: { fontSize: '11.5px', color: '#475569' } }, '所属汇报章节'),
            h('input', {
              className: 'sw-input',
              style: { width: '100%', minWidth: 0, boxSizing: 'border-box', fontSize: '12px' },
              value: activeSlide.sectionTitle ?? '',
              onInput: (e: { target: { value: string } }) => updateActiveSlide((s) => ({ ...s, sectionTitle: e.target.value })),
            }),
          )
          : null,
        h('div', { style: { display: 'flex', flexDirection: 'column', gap: '3px', minWidth: 0 } },
          h('label', { style: { fontSize: '11.5px', color: '#475569' } }, '页面标题'),
          h('input', {
            className: 'sw-input',
            style: { width: '100%', minWidth: 0, boxSizing: 'border-box', fontSize: '12px' },
            value: activeSlide.title,
            onInput: (e: { target: { value: string } }) => updateActiveSlide((s) => ({ ...s, title: e.target.value })),
          }),
        ),
        activeSlide.kind !== 'content'
          ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px', minWidth: 0 } },
            h('div', { style: { display: 'flex', flexDirection: 'column', gap: '3px', minWidth: 0 } },
              h('label', { style: { fontSize: '11.5px', color: '#475569' } }, '副标题'),
              h('input', {
                className: 'sw-input',
                style: { width: '100%', minWidth: 0, boxSizing: 'border-box', fontSize: '12px' },
                value: activeSlide.subtitle ?? '',
                onInput: (e: { target: { value: string } }) => updateActiveSlide((s) => ({ ...s, subtitle: e.target.value })),
              }),
            ),
            activeSlide.kind === 'cover' || activeSlide.kind === 'ending'
              ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: '3px', minWidth: 0 } },
                h('label', { style: { fontSize: '11.5px', color: '#475569' } }, '落款 / 元信息行'),
                h('input', {
                  className: 'sw-input',
                  style: { width: '100%', minWidth: 0, boxSizing: 'border-box', fontSize: '12px' },
                  value: activeSlide.metaLine ?? '',
                  onInput: (e: { target: { value: string } }) => updateActiveSlide((s) => ({ ...s, metaLine: e.target.value })),
                }),
                h('div', { className: 'sw-dim', style: { fontSize: '11px' } }, '支持 {{项目名称}} / {{建设单位}} / {{编制日期}} 本地自动替换'),
              )
              : null,
          )
          : null,
        activeSlide.kind === 'content'
          ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: '3px', minWidth: 0 } },
            h('div', { style: { display: 'flex', justifyContent: 'space-between', fontSize: '11.5px', color: '#475569' } },
              h('label', null, '一句话主结论（建议 <= 30 字）'),
              h('span', { style: { color: takeawayLen > 30 ? '#d97706' : '#64748b' } }, String(takeawayLen) + '/30'),
            ),
            h('input', {
              className: 'sw-input',
              style: { width: '100%', minWidth: 0, boxSizing: 'border-box', fontSize: '12px' },
              value: activeSlide.takeaway ?? '',
              onInput: (e: { target: { value: string } }) => updateActiveSlide((s) => ({ ...s, takeaway: e.target.value })),
            }),
          )
          : null,

        // 内容页要点或表格细粒度编辑器
        activeSlide.kind === 'content' && activeSlide.layout === 'table'
          ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px', minWidth: 0 } },
            h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between' } },
              h('span', { style: { fontSize: '11.5px', fontWeight: 600, color: '#475569' } }, '精简表格数据'),
              h('button', { type: 'button', className: 'sw-mini', onClick: addTableRow }, '+ 加一行'),
            ),
            activeSlide.table != null
              ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px', minWidth: 0 } },
                h('div', { style: { display: 'grid', gridTemplateColumns: `repeat(${activeSlide.table.headers.length}, minmax(0, 1fr))`, gap: '4px', minWidth: 0 } },
                  ...activeSlide.table.headers.map((hd, ci) => h('input', {
                    key: 'h-' + String(ci),
                    className: 'sw-input',
                    style: { width: '100%', minWidth: 0, boxSizing: 'border-box', fontSize: '11px', padding: '4px 6px', fontWeight: 600, background: '#f8fafc' },
                    value: hd,
                    onInput: (e: { target: { value: string } }) => updateTableHeader(ci, e.target.value),
                  })),
                ),
                ...activeSlide.table.rows.map((row, ri) => h('div', {
                  key: 'r-' + String(ri),
                  style: { display: 'flex', gap: '4px', alignItems: 'center', minWidth: 0 },
                },
                  h('div', { style: { flex: 1, minWidth: 0, display: 'grid', gridTemplateColumns: `repeat(${activeSlide.table!.headers.length}, minmax(0, 1fr))`, gap: '4px' } },
                    ...activeSlide.table!.headers.map((_, ci) => h('input', {
                      key: 'c-' + String(ci),
                      className: 'sw-input',
                      style: { width: '100%', minWidth: 0, boxSizing: 'border-box', fontSize: '11px', padding: '4px 6px' },
                      value: row[ci] ?? '',
                      onInput: (e: { target: { value: string } }) => updateTableCell(ri, ci, e.target.value),
                    })),
                  ),
                  h('button', {
                    type: 'button',
                    className: 'sw-mini',
                    title: '删除此行',
                    style: { flexShrink: 0 },
                    onClick: () => removeTableRow(ri),
                  }, '×'),
                )),
              )
              : null,
          )
          : activeSlide.kind === 'content'
            ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px', minWidth: 0 } },
              h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between' } },
                h('span', { style: { fontSize: '11.5px', fontWeight: 600, color: '#475569' } },
                  '图示要点（' + String((activeSlide.items ?? []).length) + '）'),
                h('button', { type: 'button', className: 'sw-mini', onClick: addSlideItem }, '+ 加一项'),
              ),
              ...(activeSlide.items ?? []).map((it, idx) => h('div', {
                key: String(idx),
                style: {
                  border: '1px solid #e2e8f0',
                  borderRadius: '6px',
                  padding: '7px 8px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '5px',
                  background: '#ffffff',
                  minWidth: 0,
                  boxSizing: 'border-box',
                  overflow: 'hidden',
                },
              },
                h('div', { style: { display: 'flex', gap: '4px', alignItems: 'center', minWidth: 0 } },
                  activeSlide.layout === 'kpi' || activeSlide.layout === 'process' || activeSlide.layout === 'timeline' || activeSlide.layout === 'chart-bar'
                    ? h('input', {
                      className: 'sw-input',
                      style: { width: '72px', minWidth: 0, boxSizing: 'border-box', flexShrink: 0, fontSize: '11px', padding: '3px 6px' },
                      placeholder: activeSlide.layout === 'chart-bar' ? '数值/占比' : '数字/阶段',
                      value: it.metric ?? '',
                      onInput: (e: { target: { value: string } }) => updateItemField(idx, { metric: e.target.value }),
                    })
                    : activeSlide.layout === 'layers' || activeSlide.layout === 'matrix' || activeSlide.layout === 'pillars' || activeSlide.layout === 'hub-spoke'
                      ? h('input', {
                        className: 'sw-input',
                        style: { width: '72px', minWidth: 0, boxSizing: 'border-box', flexShrink: 0, fontSize: '11px', padding: '3px 6px' },
                        placeholder: activeSlide.layout === 'pillars' ? 'top/pillar/base' : (activeSlide.layout === 'hub-spoke' ? 'hub/节点' : '层/象限'),
                        value: it.tag ?? '',
                        onInput: (e: { target: { value: string } }) => updateItemField(idx, { tag: e.target.value }),
                      })
                      : null,
                  h('input', {
                    className: 'sw-input',
                    style: { flex: 1, minWidth: 0, boxSizing: 'border-box', fontSize: '11.5px', padding: '3px 6px', fontWeight: 600 },
                    placeholder: '要点标题',
                    value: it.title,
                    onInput: (e: { target: { value: string } }) => updateItemField(idx, { title: e.target.value }),
                  }),
                  h('button', {
                    type: 'button',
                    className: 'sw-mini',
                    title: '删除此项',
                    style: { flexShrink: 0 },
                    onClick: () => removeSlideItem(idx),
                  }, '×'),
                ),
                h('input', {
                  className: 'sw-input',
                  style: { width: '100%', minWidth: 0, boxSizing: 'border-box', fontSize: '11.5px', padding: '3px 6px' },
                  placeholder: '精简说明（可选）',
                  value: it.detail ?? '',
                  onInput: (e: { target: { value: string } }) => updateItemField(idx, { detail: e.target.value }),
                }),
                activeSlide.layout === 'compare' || activeSlide.layout === 'layers' || activeSlide.layout === 'pillars' || (it.bullets != null && it.bullets.length > 0)
                  ? h('textarea', {
                    className: 'sw-input',
                    rows: 2,
                    style: { width: '100%', minWidth: 0, boxSizing: 'border-box', fontSize: '11px', padding: '4px 6px', resize: 'vertical' },
                    placeholder: '子要点（每行一条）',
                    value: (it.bullets ?? []).join('\n'),
                    onInput: (e: { target: { value: string } }) => {
                      const lines = e.target.value.split('\n').map((x) => x.trim()).filter((x) => x !== '')
                      updateItemField(idx, { bullets: lines })
                    },
                  })
                  : null,
              )),
            )
            : null,
      ),
    )
  }

  const curLayoutMeta = activeSlide?.kind === 'content'
    ? (PPT_LAYOUTS.find((l) => l.id === (activeSlide.layout ?? 'cards')) ?? PPT_LAYOUTS[0])
    : null
  const activeAutoScale = activeSlide?.kind === 'content' ? computeAutoSlideFontScale(activeSlide) : 1
  const activeEffScale = activeSlide?.kind === 'content' || activeSlide?.kind === 'toc'
    ? (activeSlide.fontScale ?? activeAutoScale)
    : 1
  const fallbackStageW = 940
  const availStageW = stageBox.w > 0 ? Math.max(320, stageBox.w - 48) : fallbackStageW
  const availStageH = stageBox.h > 0 ? Math.max(200, stageBox.h - 36) : Math.round(fallbackStageW * 9 / 16)
  const fitPageW = viewMode === 'single'
    ? Math.max(320, Math.min(availStageW, Math.floor(availStageH * (16 / 9))))
    : Math.max(320, Math.min(availStageW, Math.max(540, Math.floor((availStageH - 42) * (16 / 9)))))
  const fitWidthW = Math.max(320, availStageW)
  const manualBaseW = zoomBaseMode === 'width' ? fitWidthW : fitPageW
  const slideDisplayW = canvasFit === 'page'
    ? Math.round(fitPageW)
    : (canvasFit === 'width'
      ? Math.round(fitWidthW)
      : Math.round(manualBaseW * canvasZoom))
  const zoomPct = Math.round(canvasZoom * 100)
  const maxManualNotesH = stageColH > 0
    ? Math.max(PPT_NOTES_MANUAL_MIN_H, Math.round(stageColH * 0.55))
    : 420
  const resolvedNotesH = manualNotesHeight != null
    ? Math.max(PPT_NOTES_MANUAL_MIN_H, Math.min(maxManualNotesH, manualNotesHeight))
    : autoNotesHeight

  const deliverablesList = props.deliverables ?? []
  const embeddedCreateControls = deck != null
    ? [
      h('button', {
        key: 'add-content',
        type: 'button',
        className: 'sw-mini',
        onClick: () => addSlide('content'),
        title: '新增内容页',
      }, '+ 内容页'),
      h('button', {
        key: 'add-section',
        type: 'button',
        className: 'sw-mini',
        onClick: () => addSlide('section'),
        title: '新增章节过渡页',
      }, '+ 过渡'),
      !isTemplateMode
        ? h('button', {
          key: 'plan-chapters',
          type: 'button',
          className: 'sw-mini',
          disabled: busy,
          onClick: openPlanModal,
          title: '根据所选章节体量与自带图件，智能规划多页分镜并批量生成',
        }, '✨ 智能拆页')
        : null,
    ]
    : []

  const embeddedTopbar = h('div', { className: 'sw-ppt-topbar is-embedded' },
    h('div', { className: 'sw-ppt-topbar-l' },
      ...embeddedCreateControls,
    ),
    h('div', { className: 'sw-ppt-topbar-r' },
      props.subbarRightExtra ?? null,
      !isTemplateMode
        ? h('button', {
          type: 'button',
          className: 'sw-mini',
          disabled: exporting || saving || deck == null,
          title: '导出为 .pptx 演示文稿',
          onClick: () => { void doExportPptx() },
        }, h(UiIcon, { name: 'export' }), exporting ? '导出中…' : '导出')
        : null,
    ),
  )

  const standaloneTopbar = h('div', { className: 'sw-ppt-topbar' },
    props.onBackToList != null
      ? h('button', {
        type: 'button',
        className: 'sw-mini',
        onClick: props.onBackToList,
        title: '返回配套材料列表',
      }, '← 配套材料')
      : null,
    deliverablesList.length > 1 && props.onSelectDeliverable != null
      ? h('select', {
        className: 'sw-input',
        style: { width: 'auto', maxWidth: '160px', fontSize: '12px', padding: '3px 8px', height: '28px' },
        value: props.deliverableId,
        onChange: (e: { target: { value: string } }) => props.onSelectDeliverable?.(e.target.value),
      },
        ...deliverablesList.map((d) => h('option', { key: d.id, value: d.id },
          (d.kind === 'ppt' ? '[PPT] ' : '[Word] ') + d.title)),
      )
      : null,
    h('span', {
      style: {
        fontSize: '11px',
        fontWeight: 700,
        padding: '2px 7px',
        borderRadius: '999px',
        background: '#eff6ff',
        color: '#1d4ed8',
        border: '1px solid #bfdbfe',
        flexShrink: 0,
      },
    }, isTemplateMode ? 'PPT 模板' : 'PPT 16:9'),
    deck != null
      ? h('input', {
        className: 'sw-input',
        style: { width: '210px', maxWidth: '22vw', fontSize: '13px', fontWeight: 600, padding: '4px 8px', height: '30px' },
        value: deck.title,
        placeholder: isTemplateMode ? 'PPT 模板名称' : '汇报材料名称',
        onInput: (e: { target: { value: string } }) => updateDeck((cur) => ({ ...cur, title: e.target.value })),
      })
      : h('span', { style: { fontSize: '13px', fontWeight: 600, color: '#0f172a' } }, '加载中…'),
    dirty
      ? h('span', { style: { fontSize: '11.5px', color: '#d97706', flexShrink: 0 } }, '未保存')
      : null,
    h('span', { style: { flex: 1, minWidth: '8px' } }),
    props.onOpenCreate != null
      ? h('button', {
        type: 'button',
        className: 'sw-mini',
        onClick: props.onOpenCreate,
      }, '+ 新建')
      : null,
    !isTemplateMode && (ungeneratedCount > 0 || generatingBatch)
      ? h('button', {
        type: 'button',
        className: 'sw-btn sw-btn-ai',
        disabled: busy || ungeneratedCount === 0,
        title: '并发 AI 生成全部尚未生成的 PPT 内容页',
        onClick: () => { void doGenerateMissing() },
      }, generatingBatch ? '✨ 生成中…' : ('✨ AI 一键生成 (' + String(ungeneratedCount) + ')'))
      : null,
    h('button', {
      type: 'button',
      className: 'sw-btn',
      disabled: !dirty || saving || exporting || deck == null,
      onClick: () => { void doSave() },
    }, saving ? '保存中…' : '保存'),
    !isTemplateMode
      ? h('button', {
        type: 'button',
        className: 'sw-mini',
        disabled: busy || deck == null,
        title: '将当前 PPT 剥离项目章节绑定后存入跨项目全局模板库',
        onClick: () => { void doSaveToTemplateLib() },
      }, savingToLib ? '存入中…' : '存入模板库')
      : null,
    !isTemplateMode
      ? h('button', {
        type: 'button',
        className: 'sw-btn pri',
        disabled: exporting || saving || deck == null,
        title: '导出为 .pptx 演示文稿',
        onClick: () => { void doExportPptx() },
      }, h(UiIcon, { name: 'export' }), exporting ? '导出中…' : '导出')
      : null,
    props.onDeleteDeliverable != null
      ? h('button', {
        type: 'button',
        className: 'sw-mini danger',
        disabled: busy || deleting,
        onClick: () => setDelConfirmOpen(true),
      }, '删除')
      : null,
    props.onClose != null
      ? h('button', {
        type: 'button',
        className: 'sw-mini',
        onClick: props.onClose,
      }, '关闭')
      : null,
  )

  const shellChildren: unknown[] = [
      // 顶栏（嵌入态对齐 Word 极简子工具栏：左侧新建/拆页，右侧历史成稿+导出；独立全屏态保持完整顶栏）
      isEmbedded ? embeddedTopbar : standaloneTopbar,

      err !== ''
        ? h('div', {
          className: 'sw-ferr',
          role: 'alert',
          style: { margin: '8px 14px 0', flexShrink: 0 },
        }, err)
        : null,

      // 手机/窄屏三段视图切换（对齐全局格式管理 .sw-fmt-mobtabs）
      isMobile && !loading && deck != null
        ? h('div', { className: 'sw-ppt-mobtabs', role: 'tablist', 'aria-label': 'PPT 编辑视图切换' },
          ...([
            ['nav', '汇报目录（' + String(deck.slides.length) + '）'],
            ['canvas', '画布预览'],
            ['edit', '页面编辑'],
          ] as const).map(([key, label]) =>
            h('button', {
              key,
              type: 'button',
              role: 'tab',
              'aria-selected': mobileTab === key,
              className: 'sw-ppt-mobtab' + (mobileTab === key ? ' on' : ''),
              onClick: () => setMobileTab(key),
            }, label),
          ),
        )
        : null,

      // 三栏主工作区
      loading || deck == null
        ? h('div', { style: { flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#64748b', fontSize: '13px' } },
          loading ? '正在读取 16:9 PPT 汇报数据…' : '无法读取 PPT 数据')
        : h('div', { style: { flex: 1, minHeight: 0, display: 'flex', overflow: 'hidden' } },
          // 左栏：汇报页目录树
          !isMobile || mobileTab === 'nav'
            ? h('div', { className: 'sw-ppt-nav' + (isMobile ? ' is-mobile' : '') },
            h('div', { className: 'sw-ppt-nav-hd' },
              h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '4px' } },
                h('span', { style: { fontSize: '12px', fontWeight: 700, color: '#334155' } },
                  '汇报页目录（' + String(deck.slides.length) + '）'),
              ),
              !isEmbedded
                ? h('div', { style: { display: 'flex', gap: '4px', flexWrap: 'wrap' } },
                  h('button', { type: 'button', className: 'sw-mini', onClick: () => addSlide('content'), title: '新增内容页' }, '+ 内容页'),
                  h('button', { type: 'button', className: 'sw-mini', onClick: () => addSlide('section'), title: '新增章节过渡页' }, '+ 过渡'),
                  !isTemplateMode
                    ? h('button', {
                      type: 'button',
                      className: 'sw-mini',
                      disabled: busy,
                      onClick: openPlanModal,
                      title: '根据所选章节体量与自带图件，智能规划多页分镜并批量生成',
                    }, '✨ 智能拆页')
                    : null,
                )
                : null,
            ),
            h('div', { style: { flex: 1, overflow: 'auto', padding: '8px', display: 'flex', flexDirection: 'column', gap: '5px' } },
              ...deck.slides.map((s, idx) => {
                const selected = activeSlide?.id === s.id
                const stale = staleSet.has(s.id)
                const isGen = (s.generatedAt ?? '').trim() !== ''
                const isRunning = generatingSlideId === s.id
                const displayTitle = resolvePptTemplateText(s.title, formVars) || s.title
                const displaySectionTitle = resolvePptTemplateText(s.sectionTitle, formVars)
                return h('div', {
                  key: s.id,
                  className: 'sw-ppt-nav-item' + (selected ? ' on' : ''),
                  ref: (el: HTMLDivElement | null) => {
                    if (el != null) navItemElsRef.current.set(s.id, el)
                    else navItemElsRef.current.delete(s.id)
                  },
                  onClick: () => {
                    selectSlideById(s.id)
                    if (isMobile) setMobileTab('canvas')
                  },
                },
                  h('div', { style: { display: 'flex', alignItems: 'center', gap: '6px', minWidth: 0 } },
                    h('span', { className: 'sw-ppt-nav-idx' },
                      String(idx + 1).padStart(2, '0')),
                    h('span', {
                      className: 'sw-ppt-nav-kind' + (s.kind !== 'content' ? ' is-special' : ''),
                    }, KIND_LABELS[s.kind]),
                    h('span', {
                      title: displayTitle,
                      className: 'sw-ppt-nav-title',
                    }, displayTitle),
                    stale
                      ? h('span', {
                        title: '绑定来源章节正文已更新，建议重新生成本页',
                        style: { width: '7px', height: '7px', borderRadius: '50%', background: '#f59e0b', flexShrink: 0 },
                      })
                      : isGen
                        ? h('span', {
                          title: '已由 AI 生成',
                          style: { width: '6px', height: '6px', borderRadius: '50%', background: '#10b981', flexShrink: 0 },
                        })
                        : null,
                  ),
                  h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '6px', paddingLeft: '26px', minWidth: 0 } },
                    h('span', { className: 'sw-ppt-nav-sub' },
                      isRunning
                        ? 'AI 生成中…'
                        : (s.kind === 'content'
                          ? (PPT_LAYOUTS.find((l) => l.id === s.layout)?.label ?? '卡片')
                          : displaySectionTitle)),
                    h('div', {
                      style: { display: 'flex', gap: '3px', flexShrink: 0 },
                      onClick: (e: { stopPropagation: () => void }) => e.stopPropagation(),
                    },
                      h('button', {
                        type: 'button',
                        className: 'sw-mini',
                        disabled: idx === 0,
                        title: '上移',
                        style: { padding: '0 4px', fontSize: '10.5px' },
                        onClick: () => moveSlide(idx, -1),
                      }, '↑'),
                      h('button', {
                        type: 'button',
                        className: 'sw-mini',
                        disabled: idx === deck.slides.length - 1,
                        title: '下移',
                        style: { padding: '0 4px', fontSize: '10.5px' },
                        onClick: () => moveSlide(idx, 1),
                      }, '↓'),
                      h('button', {
                        type: 'button',
                        className: 'sw-mini',
                        disabled: deck.slides.length <= 1,
                        title: '删除页',
                        style: { padding: '0 4px', fontSize: '10.5px' },
                        onClick: () => deleteSlide(s.id),
                      }, '×'),
                    ),
                  ),
                )
              }),
            ),
          )
            : null,

          // 中栏：画布上方工具条（一排直点配色主题 + 图示版式/字号 + 单页/连页 + 页面缩放 + 页码）+ 16:9 实时预览画布 + 底部可折叠演讲备注
          !isMobile || mobileTab === 'canvas'
            ? h('div', {
              ref: stageColRef,
            style: {
              flex: 1,
              minWidth: 0,
              display: 'flex',
              flexDirection: 'column',
              background: '#f1f5f9',
              overflow: 'hidden',
            },
          },
            // 画布上方工具条（.sw-ppt-canvasbar）
            activeSlide != null
              ? h('div', { className: 'sw-ppt-canvasbar' },
                // 一排直点配色切换 + 末尾「+」打开自定义主题与 Logo 管理
                h('div', { className: 'sw-ppt-themes', role: 'group', 'aria-label': '汇报配色主题' },
                  ...allThemes.map((t) => {
                    const active = deck.themeId === t.id
                    return h('button', {
                      key: t.id,
                      type: 'button',
                      className: 'sw-ppt-theme-pill' + (active ? ' on' : ''),
                      'aria-pressed': active,
                      title: t.name + (t.desc ? (' · ' + t.desc) : '') + (t.isCustom === true ? '（自定义主题，点末尾 + 可管理编辑）' : ''),
                      onClick: () => updateDeck((cur) => ({ ...cur, themeId: t.id as PptThemeId })),
                    },
                      h('span', { className: 'sw-ppt-theme-dots' },
                        h('span', { className: 'sw-ppt-dot-lg', style: { background: t.coverBg, border: '1px solid rgba(15,23,42,0.18)' } }),
                        h('span', { className: 'sw-ppt-dot-sm', style: { background: t.coverAccent ?? t.accent } }),
                      ),
                      h('span', { className: 'sw-ppt-theme-name' }, t.name),
                    )
                  }),
                  h('button', {
                    type: 'button',
                    className: 'sw-ppt-theme-add',
                    title: '自定义主题与 Logo',
                    'aria-label': '自定义主题与 Logo',
                    onClick: () => openThemeModal(),
                  }, '+'),
                ),
                h('div', { className: 'sw-ppt-canvasbar-row' },
                  h('div', { className: 'sw-ppt-subbar-l' },
                    activeSlide.kind === 'content' && curLayoutMeta != null
                      ? [
                        h('div', { key: 'layout-pop', className: 'sw-ppt-pop-wrap', ref: layoutPopRef },
                          h('button', {
                            type: 'button',
                            className: 'sw-ppt-trigger sw-ppt-trigger-sm' + (layoutMenuOpen ? ' on' : ''),
                            title: '切换本页图示版式（14 种）',
                            onClick: () => setLayoutMenuOpen((v) => !v),
                          },
                            h('span', { className: 'sw-ppt-ctl-lbl', style: { fontWeight: 500 } }, '图示版式'),
                            h('span', { style: { fontWeight: 700 } }, curLayoutMeta.label),
                            h('span', { className: 'sw-ppt-ctl-lbl', style: { fontSize: '10px' } }, '▾'),
                          ),
                          layoutMenuOpen
                            ? h('div', { className: 'sw-ppt-popover sw-ppt-layout-pop', role: 'menu' },
                              h('div', null,
                                h('div', { className: 'sw-ppt-layout-grp-t' }, '矢量图示（11 种）'),
                                h('div', { className: 'sw-ppt-layout-grid4' },
                                  ...diagramLayouts.map((l) => {
                                    const on = (activeSlide.layout ?? 'cards') === l.id
                                    return h('button', {
                                      key: l.id,
                                      type: 'button',
                                      title: l.desc,
                                      className: 'sw-ppt-layout-chip' + (on ? ' on' : ''),
                                      onClick: () => {
                                        switchLayout(l.id)
                                        setLayoutMenuOpen(false)
                                      },
                                    }, l.label)
                                  }),
                                ),
                              ),
                              h('div', null,
                                h('div', { className: 'sw-ppt-layout-grp-t' }, '图文大图（3 种）'),
                                h('div', { className: 'sw-ppt-layout-grid3' },
                                  ...visualLayouts.map((l) => {
                                    const on = (activeSlide.layout ?? 'cards') === l.id
                                    return h('button', {
                                      key: l.id,
                                      type: 'button',
                                      title: l.desc,
                                      className: 'sw-ppt-layout-chip' + (on ? ' on' : ''),
                                      onClick: () => {
                                        switchLayout(l.id)
                                        setLayoutMenuOpen(false)
                                      },
                                    }, l.label)
                                  }),
                                ),
                              ),
                            )
                            : null,
                        ),
                        h('div', {
                          key: 'font-ctl',
                          style: { display: 'inline-flex', alignItems: 'center', gap: '5px' },
                        },
                          h('span', { className: 'sw-ppt-ctl-lbl', style: { fontSize: '11.5px', whiteSpace: 'nowrap' } }, '字号'),
                          h('div', { className: 'sw-ppt-fontctl' },
                            h('button', {
                              type: 'button',
                              className: 'sw-ppt-fontctl-btn',
                              title: '缩小本页字号 (-5%)',
                              disabled: activeEffScale <= PPT_FONT_SCALE_MIN + 0.001,
                              onClick: () => stepActiveFontScale(-0.05),
                            }, '−'),
                            h('button', {
                              type: 'button',
                              className: 'sw-ppt-fontctl-val' + (activeSlide.fontScale != null ? ' manual' : ''),
                              title: activeSlide.fontScale != null
                                ? `当前手动 ${Math.round(activeSlide.fontScale * 100)}%，点击恢复自动自适应（${Math.round(activeAutoScale * 100)}%）`
                                : `自动自适应字号（当前 ${Math.round(activeAutoScale * 100)}%）`,
                              onClick: resetActiveFontScale,
                            }, activeSlide.fontScale != null ? `${Math.round(activeSlide.fontScale * 100)}%` : '自动'),
                            h('button', {
                              type: 'button',
                              className: 'sw-ppt-fontctl-btn',
                              title: '放大本页字号 (+5%)',
                              disabled: activeEffScale >= PPT_FONT_SCALE_MAX - 0.001,
                              onClick: () => stepActiveFontScale(0.05),
                            }, '+'),
                          ),
                        ),
                      ]
                      : [
                        h('span', {
                          key: 'kind-badge',
                          style: {
                            fontSize: '11.5px',
                            color: '#64748b',
                            background: '#f1f5f9',
                            padding: '2px 8px',
                            borderRadius: '999px',
                          },
                        }, KIND_LABELS[activeSlide.kind] + '页'),
                        activeSlide.kind === 'toc'
                          ? h('div', {
                            key: 'toc-font-ctl',
                            style: { display: 'inline-flex', alignItems: 'center', gap: '5px' },
                          },
                            h('span', { className: 'sw-ppt-ctl-lbl', style: { fontSize: '11.5px', whiteSpace: 'nowrap' } }, '字号'),
                            h('div', { className: 'sw-ppt-fontctl' },
                              h('button', {
                                type: 'button',
                                className: 'sw-ppt-fontctl-btn',
                                title: '缩小目录字号 (-5%)',
                                disabled: activeEffScale <= PPT_FONT_SCALE_MIN + 0.001,
                                onClick: () => stepActiveFontScale(-0.05),
                              }, '−'),
                              h('button', {
                                type: 'button',
                                className: 'sw-ppt-fontctl-val' + (activeSlide.fontScale != null ? ' manual' : ''),
                                title: activeSlide.fontScale != null
                                  ? `当前手动 ${Math.round(activeSlide.fontScale * 100)}%，点击恢复默认`
                                  : '默认自适应字号',
                                onClick: resetActiveFontScale,
                              }, activeSlide.fontScale != null ? `${Math.round(activeSlide.fontScale * 100)}%` : '自动'),
                              h('button', {
                                type: 'button',
                                className: 'sw-ppt-fontctl-btn',
                                title: '放大目录字号 (+5%)',
                                disabled: activeEffScale >= PPT_FONT_SCALE_MAX - 0.001,
                                onClick: () => stepActiveFontScale(0.05),
                              }, '+'),
                            ),
                          )
                          : null,
                      ],
                  ),
                  h('div', { className: 'sw-ppt-subbar-r' },
                    h('div', { className: 'sw-ppt-seg', role: 'tablist', 'aria-label': '预览视图模式' },
                      h('button', {
                        type: 'button',
                        role: 'tab',
                        'aria-selected': viewMode === 'single',
                        className: 'sw-ppt-seg-btn' + (viewMode === 'single' ? ' on' : ''),
                        title: '单页聚焦预览（支持滚轮与方向键翻页）',
                        onClick: () => setViewMode('single'),
                      }, '单页'),
                      h('button', {
                        type: 'button',
                        role: 'tab',
                        'aria-selected': viewMode === 'continuous',
                        className: 'sw-ppt-seg-btn' + (viewMode === 'continuous' ? ' on' : ''),
                        title: '连页滚动浏览全部幻灯片',
                        onClick: () => setViewMode('continuous'),
                      }, '连页'),
                    ),
                    h('div', { className: 'sw-ppt-zoom', role: 'group', 'aria-label': '页面缩放' },
                      h('div', { className: 'sw-ppt-seg' },
                        h('button', {
                          type: 'button',
                          className: 'sw-ppt-seg-btn' + (canvasFit === 'page' ? ' on' : ''),
                          'aria-pressed': canvasFit === 'page',
                          title: '按画布高度缩放，一屏完整预览当前幻灯片',
                          onClick: () => applyCanvasFit('page'),
                        }, '适页'),
                        h('button', {
                          type: 'button',
                          className: 'sw-ppt-seg-btn' + (canvasFit === 'width' ? ' on' : ''),
                          'aria-pressed': canvasFit === 'width',
                          title: '按画布宽度撑满显示，便于查看排版与文字细节',
                          onClick: () => applyCanvasFit('width'),
                        }, '适宽'),
                      ),
                      h('div', { className: 'sw-ppt-fontctl' },
                        h('button', {
                          type: 'button',
                          className: 'sw-ppt-fontctl-btn',
                          title: '缩小画布显示比例 (-10%)',
                          disabled: canvasFit === 'manual' && canvasZoom <= PPT_ZOOM_MIN + 0.001,
                          onClick: () => stepCanvasZoom(-PPT_ZOOM_STEP),
                        }, '−'),
                        h('button', {
                          type: 'button',
                          className: 'sw-ppt-fontctl-val' + (canvasFit === 'manual' ? ' manual' : ''),
                          title: canvasFit === 'manual'
                            ? `当前画布缩放 ${zoomPct}%（不影响导出尺寸），点击恢复适页 (100%)`
                            : '点击重置为适页 (100%)',
                          onClick: () => applyCanvasFit('page'),
                        }, String(zoomPct) + '%'),
                        h('button', {
                          type: 'button',
                          className: 'sw-ppt-fontctl-btn',
                          title: '放大画布显示比例 (+10%)',
                          disabled: canvasFit === 'manual' && canvasZoom >= PPT_ZOOM_MAX - 0.001,
                          onClick: () => stepCanvasZoom(PPT_ZOOM_STEP),
                        }, '+'),
                      ),
                    ),
                    h('div', { className: 'sw-ppt-pager' },
                      h('button', {
                        type: 'button',
                        className: 'sw-ppt-pager-btn',
                        title: '上一页',
                        disabled: activeSlideIndex <= 0,
                        onClick: () => goToSlideIndex(activeSlideIndex - 1),
                      }, '‹'),
                      h('span', { style: { minWidth: '46px', textAlign: 'center', fontWeight: 600 } },
                        String(activeSlideIndex + 1) + ' / ' + String(deck.slides.length)),
                      h('button', {
                        type: 'button',
                        className: 'sw-ppt-pager-btn',
                        title: '下一页',
                        disabled: activeSlideIndex >= deck.slides.length - 1,
                        onClick: () => goToSlideIndex(activeSlideIndex + 1),
                      }, '›'),
                    ),
                  ),
                ),
              )
              : null,
            isCurrentStale && activeSlide != null
              ? h('div', { className: 'sw-ppt-stalebar' },
                h('span', null, '绑定的方案来源章节正文已更新，本页内容可能已滞后。'),
                h('button', {
                  type: 'button',
                  className: 'sw-mini',
                  disabled: busy,
                  onClick: () => { void doGenerateSingle(activeSlide.id) },
                }, '重新生成同步'),
              )
              : null,
            viewMode === 'single'
              ? h('div', {
                ref: singleStageRef,
                className: 'sw-ppt-stage-single',
                onWheel: handleSingleStageWheel,
              },
                activeSlide != null
                  ? h('div', {
                    style: {
                      width: String(slideDisplayW) + 'px',
                      maxWidth: canvasFit === 'manual' ? 'none' : '100%',
                      flexShrink: 0,
                      margin: 'auto',
                    },
                  },
                    h(PptCanvas, {
                      deck,
                      slide: activeSlide,
                      slideIndex: activeSlideIndex,
                      totalSlides: deck.slides.length,
                      formVars,
                      themeSpec: curTheme,
                      resolveImageUrl,
                    }),
                  )
                  : null,
              )
              : h('div', {
                ref: contScrollRef,
                className: 'sw-ppt-stage-cont',
                onScroll: handleContinuousScroll,
              },
                ...deck.slides.map((s, idx) => {
                  const selected = activeSlide?.id === s.id
                  const displayTitle = resolvePptTemplateText(s.title, formVars) || s.title
                  return h('div', {
                    key: s.id,
                    ref: (el: HTMLDivElement | null) => {
                      if (el != null) contCardElsRef.current.set(s.id, el)
                      else contCardElsRef.current.delete(s.id)
                    },
                    className: 'sw-ppt-cont-item' + (selected ? ' on' : ''),
                    style: {
                      width: String(slideDisplayW) + 'px',
                      maxWidth: canvasFit === 'manual' ? 'none' : '100%',
                      flexShrink: 0,
                      margin: '0 auto',
                    },
                    onClick: () => selectSlideById(s.id, { scrollContinuous: false }),
                  },
                    h('div', { className: 'sw-ppt-cont-meta' },
                      h('span', { className: 'sw-ppt-cont-badge' },
                        String(idx + 1).padStart(2, '0') + ' · ' + KIND_LABELS[s.kind],
                        s.kind === 'content'
                          ? h('span', { style: { fontWeight: 500, color: '#64748b' } },
                            '· ' + (PPT_LAYOUTS.find((l) => l.id === s.layout)?.label ?? '卡片'))
                          : null,
                      ),
                      h('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '65%', color: '#64748b' } },
                        displayTitle),
                    ),
                    h(PptCanvas, {
                      deck,
                      slide: s,
                      slideIndex: idx,
                      totalSlides: deck.slides.length,
                      formVars,
                      themeSpec: curTheme,
                      resolveImageUrl,
                    }),
                  )
                }),
              ),
            // 底部可折叠演讲备注（默认按内容自动调高，顶部全宽分隔条支持上下拖拽固定高度与双击恢复自动高度）
            activeSlide != null
              ? h('div', {
                style: {
                  background: '#ffffff',
                  borderTop: '1px solid #e2e8f0',
                  flexShrink: 0,
                  display: 'flex',
                  flexDirection: 'column',
                  height: notesOpen ? (String(resolvedNotesH) + 'px') : undefined,
                  boxSizing: 'border-box',
                  overflow: 'hidden',
                },
              },
                h('div', {
                  className: 'sw-ppt-notes-resizer' + (notesDragging ? ' is-dragging' : ''),
                  role: 'separator',
                  'aria-orientation': 'horizontal',
                  'aria-label': '调整演讲备注高度',
                  title: '上下拖动调整演讲备注高度；双击恢复自动高度',
                  onPointerDown: startNotesDrag,
                  onDoubleClick: resetNotesAutoHeight,
                }),
                h('button', {
                  ref: notesHeadRef,
                  type: 'button',
                  onClick: () => setNotesOpen((v) => !v),
                  style: {
                    width: '100%',
                    border: 'none',
                    background: 'transparent',
                    padding: '4px 14px 6px',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    cursor: 'pointer',
                    fontSize: '12px',
                    fontWeight: 600,
                    color: '#334155',
                    flexShrink: 0,
                  },
                },
                  h('span', null, '演讲备注（Speaker Notes）'),
                  h('span', { style: { fontSize: '11px', color: '#64748b' } }, notesOpen ? '收起 ▾' : '展开 ▴'),
                ),
                notesOpen
                  ? h('div', {
                    style: {
                      padding: '0 14px 10px',
                      flex: 1,
                      minHeight: 0,
                      display: 'flex',
                      flexDirection: 'column',
                      boxSizing: 'border-box',
                    },
                  },
                    h('textarea', {
                      ref: notesTextareaRef,
                      className: 'sw-input',
                      rows: 2,
                      style: {
                        width: '100%',
                        flex: 1,
                        minHeight: 0,
                        fontSize: '12.5px',
                        lineHeight: 1.5,
                        resize: 'none',
                        boxSizing: 'border-box',
                        overflowY: 'auto',
                      },
                      placeholder: '在此填写本页口语化汇报词与讲解提示（AI 生成内容页时也会自动同步生成演讲备注）',
                      value: activeSlide.speakerNotes ?? '',
                      onInput: (e: { target: { value: string } }) => updateActiveSlide((s) => ({ ...s, speakerNotes: e.target.value })),
                    }),
                  )
                  : null,
              )
              : null,
            )
            : null,

          // 右栏：属性与 AI 控制面板
          !isMobile || mobileTab === 'edit' ? renderRightInspector() : null,
        ),
    planModalOpen && deck != null
      ? h('div', {
        role: 'dialog',
        'aria-modal': 'true',
        'aria-label': '按章节智能拆页规划',
        onClick: (e: { target: unknown; currentTarget: unknown }) => {
          if (e.target === e.currentTarget && !planLoading && !planSubmitting) setPlanModalOpen(false)
        },
        style: {
          position: 'fixed',
          inset: 0,
          zIndex: 62,
          background: 'rgba(15, 23, 42, 0.42)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: '24px',
        },
      },
        h('div', {
          style: {
            width: 'min(680px, 100%)',
            maxHeight: '86vh',
            background: '#ffffff',
            borderRadius: '12px',
            border: '1px solid #e2e8f0',
            boxShadow: '0 20px 50px rgba(15,23,42,0.18)',
            display: 'flex',
            flexDirection: 'column',
            overflow: 'hidden',
          },
        },
          // 弹层顶栏
          h('div', {
            style: {
              padding: '14px 18px',
              borderBottom: '1px solid #e2e8f0',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '10px',
              flexShrink: 0,
            },
          },
            h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px' } },
              h('span', { style: { fontSize: '15px', fontWeight: 700, color: '#0f172a' } }, '✨ 按章节智能拆页规划'),
              h('span', {
                style: {
                  fontSize: '11px',
                  padding: '2px 7px',
                  borderRadius: '999px',
                  background: '#f1f5f9',
                  color: '#475569',
                },
              }, planStep === 1 ? '步骤 1/2 · 选章节与密度' : '步骤 2/2 · 确认分镜草案'),
            ),
            h('button', {
              type: 'button',
              className: 'sw-mini',
              disabled: planLoading || planSubmitting,
              onClick: () => setPlanModalOpen(false),
            }, '×'),
          ),

          planErr !== ''
            ? h('div', { className: 'sw-ferr', role: 'alert', style: { margin: '10px 18px 0', flexShrink: 0 } }, planErr)
            : null,

          // 弹层主体
          planStep === 1
            ? h('div', { style: { flex: 1, minHeight: 0, overflow: 'auto', padding: '14px 18px', display: 'flex', flexDirection: 'column', gap: '12px' } },
              h('div', { style: { fontSize: '12px', color: '#475569', lineHeight: 1.5 } },
                '勾选 1 个或多个方案章节（或整章模块），AI 将根据真实正文体量、小节条目数与已有图件，自动规划合理的页数、推荐版式与页间不重复的分工。'),
              h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px' } },
                h('input', {
                  className: 'sw-input',
                  style: { flex: 1, fontSize: '12.5px', padding: '5px 9px' },
                  placeholder: '搜索章节或模块名称…',
                  value: planSearch,
                  onInput: (e: { target: { value: string } }) => setPlanSearch(e.target.value),
                }),
                h('span', { style: { fontSize: '12px', color: '#475569', flexShrink: 0 } },
                  '已选 ' + String(planUnitIds.length) + ' 节'),
                planUnitIds.length > 0
                  ? h('button', { type: 'button', className: 'sw-mini', onClick: () => setPlanUnitIds([]) }, '清空')
                  : null,
              ),
              // 方案目录树
              h('div', {
                style: {
                  border: '1px solid #e2e8f0',
                  borderRadius: '8px',
                  maxHeight: '260px',
                  overflow: 'auto',
                  padding: '8px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '8px',
                  background: '#f8fafc',
                },
              },
                planChapterGroups.length === 0
                  ? h('div', { className: 'sw-dim', style: { fontSize: '12px', padding: '12px', textAlign: 'center' } }, '未找到匹配的方案章节')
                  : planChapterGroups.map((g) => {
                    const ids = g.items.map((x) => x.id)
                    const allChecked = ids.length > 0 && ids.every((id) => planUnitIds.includes(id))
                    const someChecked = !allChecked && ids.some((id) => planUnitIds.includes(id))
                    return h('div', {
                      key: g.groupKey,
                      style: {
                        background: '#ffffff',
                        border: '1px solid #e2e8f0',
                        borderRadius: '7px',
                        padding: '7px 9px',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '4px',
                      },
                    },
                      h('label', {
                        style: {
                          display: 'flex',
                          alignItems: 'center',
                          gap: '7px',
                          cursor: 'pointer',
                          fontSize: '12.5px',
                          fontWeight: 700,
                          color: '#0f172a',
                          paddingBottom: '4px',
                          borderBottom: '1px solid #f1f5f9',
                        },
                      },
                        h('input', {
                          type: 'checkbox',
                          checked: allChecked,
                          ref: (el: HTMLInputElement | null) => { if (el != null) el.indeterminate = someChecked },
                          onChange: () => togglePlanGroup(ids),
                        }),
                        h('span', { style: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, g.groupTitle),
                        h('span', { style: { fontSize: '10.5px', fontWeight: 500, color: '#059669', flexShrink: 0 } },
                          `有稿 ${g.contentCount}/${g.items.length}`),
                        g.imageCount > 0
                          ? h('span', {
                            style: {
                              fontSize: '10.5px',
                              fontWeight: 600,
                              padding: '1px 6px',
                              borderRadius: '999px',
                              background: '#eff6ff',
                              color: '#1d4ed8',
                              flexShrink: 0,
                            },
                          }, `含图 ${g.imageCount}`)
                          : null,
                      ),
                      ...g.items.map((c) => {
                        const checked = planUnitIds.includes(c.id)
                        const imgCnt = chapterImgCounts.get(c.id) ?? 0
                        return h('label', {
                          key: c.id,
                          style: {
                            display: 'flex',
                            alignItems: 'center',
                            gap: '7px',
                            padding: '3px 4px 3px 20px',
                            borderRadius: '5px',
                            cursor: 'pointer',
                            fontSize: '12px',
                            background: checked ? '#eff6ff' : 'transparent',
                          },
                        },
                          h('input', {
                            type: 'checkbox',
                            checked,
                            onChange: () => togglePlanUnit(c.id),
                          }),
                          h('span', { style: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: '#1e293b' } },
                            (c.headingNum ? c.headingNum + ' ' : '') + c.title),
                          imgCnt > 0
                            ? h('span', {
                              style: {
                                fontSize: '10px',
                                padding: '1px 5px',
                                borderRadius: '4px',
                                background: '#fef3c7',
                                color: '#92400e',
                                flexShrink: 0,
                              },
                            }, `含图 ${imgCnt}`)
                            : null,
                          c.hasContent
                            ? h('span', { style: { fontSize: '10.5px', color: '#059669', flexShrink: 0 } }, '有稿')
                            : h('span', { style: { fontSize: '10.5px', color: '#94a3b8', flexShrink: 0 } }, '空'),
                        )
                      }),
                    )
                  }),
              ),
              // 密度偏好 + 章首过渡页
              h('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px' } },
                h('div', { style: { fontSize: '12px', fontWeight: 700, color: '#334155' } }, '拆页密度'),
                h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: '8px' } },
                  ...([
                    { id: 'auto' as const, label: '自动按体量', desc: '推荐 · 按字数与图件拆 2–6 页' },
                    { id: 'compact' as const, label: '精简 (1–3 页)', desc: '高层概览 · 合并次要子项' },
                    { id: 'detailed' as const, label: '详尽 (4–8 页)', desc: '充分展开各子系统与专题' },
                  ]).map((opt) => {
                    const on = planDensity === opt.id
                    return h('button', {
                      key: opt.id,
                      type: 'button',
                      onClick: () => setPlanDensity(opt.id),
                      style: {
                        textAlign: 'left',
                        padding: '8px 10px',
                        borderRadius: '7px',
                        cursor: 'pointer',
                        border: on ? '1.5px solid #2563eb' : '1px solid #cbd5e1',
                        background: on ? '#eff6ff' : '#ffffff',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '2px',
                      },
                    },
                      h('span', { style: { fontSize: '12px', fontWeight: 700, color: on ? '#1d4ed8' : '#0f172a' } }, opt.label),
                      h('span', { style: { fontSize: '11px', color: '#64748b' } }, opt.desc),
                    )
                  }),
                ),
                h('label', { style: { display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '12px', color: '#334155', cursor: 'pointer', marginTop: '2px' } },
                  h('input', {
                    type: 'checkbox',
                    checked: planIncludeDivider,
                    onChange: (e: { target: { checked: boolean } }) => setPlanIncludeDivider(e.target.checked),
                  }),
                  '章首插入过渡页（自动在所选大章前配 1 页深色章节过渡页）',
                ),
              ),
            )
            : h('div', { style: { flex: 1, minHeight: 0, overflow: 'auto', padding: '14px 18px', display: 'flex', flexDirection: 'column', gap: '10px' } },
              h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' } },
                h('div', { style: { fontSize: '12.5px', color: '#334155', fontWeight: 600 } },
                  `已规划 ${planDrafts.length} 页分镜（已勾选 ${planDrafts.filter((d) => d.selected).length} 页`
                  + (planMeta != null ? ` · 来源 ${planMeta.totalChars} 字 / ${planMeta.imageCount} 图` : '') + '）'),
                h('button', {
                  type: 'button',
                  className: 'sw-mini',
                  disabled: planSubmitting,
                  onClick: () => { setPlanStep(1); setPlanErr('') },
                }, '← 返回重选'),
              ),
              h('div', { style: { display: 'flex', flexDirection: 'column', gap: '7px' } },
                ...planDrafts.map((d, idx) => {
                  const layoutLabel = PPT_LAYOUTS.find((l) => l.id === d.recommendedLayout)?.label ?? d.recommendedLayout
                  const imgName = d.image?.rel ? (d.image.rel.split('/').pop() ?? d.image.rel) : ''
                  return h('div', {
                    key: d.key,
                    style: {
                      border: d.selected ? '1px solid #cbd5e1' : '1px dashed #e2e8f0',
                      borderRadius: '8px',
                      padding: '9px 10px',
                      background: d.selected ? '#ffffff' : '#f8fafc',
                      opacity: d.selected ? 1 : 0.6,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '6px',
                    },
                  },
                    h('div', { style: { display: 'flex', alignItems: 'center', gap: '6px' } },
                      h('input', {
                        type: 'checkbox',
                        checked: d.selected,
                        onChange: (e: { target: { checked: boolean } }) => setPlanDrafts((prev) => prev.map((x) => (
                          x.key === d.key ? { ...x, selected: e.target.checked } : x
                        ))),
                      }),
                      h('span', { style: { fontSize: '11px', fontWeight: 700, color: '#64748b', minWidth: '20px' } },
                        String(idx + 1).padStart(2, '0')),
                      h('span', {
                        style: {
                          fontSize: '10.5px',
                          padding: '1px 6px',
                          borderRadius: '4px',
                          background: d.kind === 'section' ? '#e2e8f0' : '#eff6ff',
                          color: d.kind === 'section' ? '#334155' : '#1d4ed8',
                          fontWeight: 600,
                          flexShrink: 0,
                        },
                      }, d.kind === 'section' ? '过渡页' : layoutLabel),
                      h('input', {
                        className: 'sw-input',
                        style: { flex: 1, fontSize: '12.5px', fontWeight: 600, padding: '3px 7px' },
                        value: d.title,
                        onInput: (e: { target: { value: string } }) => setPlanDrafts((prev) => prev.map((x) => (
                          x.key === d.key ? { ...x, title: e.target.value } : x
                        ))),
                      }),
                      h('button', {
                        type: 'button',
                        className: 'sw-mini',
                        title: '移除此页草案',
                        onClick: () => setPlanDrafts((prev) => prev.filter((x) => x.key !== d.key)),
                      }, '×'),
                    ),
                    d.kind === 'content'
                      ? h('div', { style: { paddingLeft: '24px', display: 'flex', flexDirection: 'column', gap: '4px' } },
                        h('div', { style: { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' } },
                          h('span', { style: { fontSize: '11px', color: '#64748b' } }, '章节：' + d.sectionTitle),
                          imgName !== ''
                            ? h('span', {
                              title: d.image?.rel,
                              style: {
                                fontSize: '10.5px',
                                padding: '1px 6px',
                                borderRadius: '999px',
                                background: '#ecfdf5',
                                border: '1px solid #a7f3d0',
                                color: '#047857',
                                fontWeight: 600,
                              },
                            }, '已匹配图件：' + imgName)
                            : null,
                        ),
                        h('div', { style: { fontSize: '11.5px', color: '#475569', lineHeight: 1.45 } }, d.aiPrompt),
                      )
                      : null,
                  )
                }),
              ),
              // 插入位置选择
              h('div', {
                style: {
                  display: 'flex',
                  alignItems: 'center',
                  gap: '14px',
                  paddingTop: '6px',
                  borderTop: '1px solid #f1f5f9',
                  fontSize: '12px',
                  color: '#334155',
                },
              },
                h('span', { style: { fontWeight: 600 } }, '插入位置：'),
                h('label', { style: { display: 'inline-flex', alignItems: 'center', gap: '5px', cursor: 'pointer' } },
                  h('input', {
                    type: 'radio',
                    name: 'sw-ppt-plan-insert',
                    checked: planInsertPos === 'before-ending',
                    onChange: () => setPlanInsertPos('before-ending'),
                  }),
                  '致谢页之前（默认）',
                ),
                h('label', { style: { display: 'inline-flex', alignItems: 'center', gap: '5px', cursor: 'pointer' } },
                  h('input', {
                    type: 'radio',
                    name: 'sw-ppt-plan-insert',
                    checked: planInsertPos === 'after-current',
                    onChange: () => setPlanInsertPos('after-current'),
                  }),
                  '当前页之后',
                ),
              ),
            ),

          // 弹层底栏按钮
          h('div', {
            style: {
              padding: '12px 18px',
              borderTop: '1px solid #e2e8f0',
              background: '#f8fafc',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'flex-end',
              gap: '8px',
              flexShrink: 0,
            },
          },
            h('button', {
              type: 'button',
              className: 'sw-btn',
              disabled: planLoading || planSubmitting,
              onClick: () => setPlanModalOpen(false),
            }, '取消'),
            planStep === 1
              ? h('button', {
                type: 'button',
                className: 'sw-btn pri',
                disabled: planUnitIds.length === 0 || planLoading,
                onClick: () => { void doRunPlanChapters() },
              }, planLoading ? 'AI 正在分析章节体量…' : '✨ 智能规划页数')
              : h('div', { style: { display: 'flex', gap: '8px' } },
                h('button', {
                  type: 'button',
                  className: 'sw-btn',
                  disabled: planSubmitting || planDrafts.every((d) => !d.selected),
                  onClick: () => { void doApplyPlanDrafts(false) },
                }, planSubmitting ? '加入中…' : '仅加入目录'),
                h('button', {
                  type: 'button',
                  className: 'sw-btn pri',
                  disabled: planSubmitting || planDrafts.every((d) => !d.selected),
                  onClick: () => { void doApplyPlanDrafts(true) },
                }, planSubmitting ? '正在加入并生成…' : '加入目录并生成全部'),
              ),
          ),
        ),
      )
      : null,
    themeModalOpen
      ? (() => {
        const coverPreviewUrl = themeCoverLogoDataUrl !== ''
          ? themeCoverLogoDataUrl
          : (!themeClearCoverLogo ? themeExistingCoverLogoUrl : '')
        const endingPreviewUrl = themeEndingLogoDataUrl !== ''
          ? themeEndingLogoDataUrl
          : (!themeClearEndingLogo ? themeExistingEndingLogoUrl : '')
        const contentPreviewUrl = themeContentLogoDataUrl !== ''
          ? themeContentLogoDataUrl
          : (!themeClearContentLogo ? themeExistingContentLogoUrl : '')
        return h('div', {
          role: 'dialog',
          'aria-modal': 'true',
          'aria-label': '自定义主题与 Logo',
          onClick: (e: { target: unknown; currentTarget: unknown }) => {
            if (e.target === e.currentTarget && !themeBusy) setThemeModalOpen(false)
          },
          style: {
            position: 'fixed',
            inset: 0,
            zIndex: 64,
            background: 'rgba(15, 23, 42, 0.42)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '24px',
          },
        },
          h('div', {
            style: {
              width: 'min(560px, 100%)',
              maxHeight: '88vh',
              background: '#ffffff',
              borderRadius: '12px',
              border: '1px solid #e2e8f0',
              boxShadow: '0 20px 50px rgba(15,23,42,0.18)',
              display: 'flex',
              flexDirection: 'column',
              overflow: 'hidden',
            },
          },
            h('div', {
              style: {
                padding: '13px 16px',
                borderBottom: '1px solid #e2e8f0',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '8px',
              },
            },
              h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px' } },
                h('span', { style: { fontSize: '14px', fontWeight: 700, color: '#0f172a' } },
                  themeEditId !== '' ? '编辑自定义主题' : '自定义主题与 Logo'),
                themeEditId !== ''
                  ? h('button', {
                    type: 'button',
                    className: 'sw-mini',
                    disabled: themeBusy,
                    onClick: () => openThemeModal(),
                  }, '+ 新建主题')
                  : null,
              ),
              h('button', {
                type: 'button',
                className: 'sw-mini',
                disabled: themeBusy,
                'aria-label': '关闭',
                onClick: () => setThemeModalOpen(false),
              }, '×'),
            ),
            h('div', { style: { padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: '12px', overflow: 'auto' } },
              h('div', { style: { display: 'flex', flexDirection: 'column', gap: '4px' } },
                h('label', { style: { fontSize: '12px', fontWeight: 600, color: '#334155' } }, '主题名称 *'),
                h('input', {
                  className: 'sw-input',
                  placeholder: '例如：白底雅红专属汇报主题',
                  value: themeName,
                  onInput: (e: { target: { value: string } }) => setThemeName(e.target.value),
                }),
              ),
              h('div', { style: { display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' } },
                h('span', { style: { fontSize: '12px', fontWeight: 600, color: '#334155' } }, '封面风格'),
                h('div', { style: { display: 'inline-flex', background: '#f1f5f9', padding: '2px', borderRadius: '6px', gap: '2px' } },
                  h('button', {
                    type: 'button',
                    onClick: () => setThemeCoverStyle('light'),
                    style: {
                      border: 'none',
                      borderRadius: '4px',
                      padding: '4px 10px',
                      fontSize: '11.5px',
                      fontWeight: themeCoverStyle === 'light' ? 700 : 500,
                      cursor: 'pointer',
                      background: themeCoverStyle === 'light' ? '#ffffff' : 'transparent',
                      color: themeCoverStyle === 'light' ? '#0f172a' : '#64748b',
                    },
                  }, '白底浅色封面'),
                  h('button', {
                    type: 'button',
                    onClick: () => setThemeCoverStyle('dark'),
                    style: {
                      border: 'none',
                      borderRadius: '4px',
                      padding: '4px 10px',
                      fontSize: '11.5px',
                      fontWeight: themeCoverStyle === 'dark' ? 700 : 500,
                      cursor: 'pointer',
                      background: themeCoverStyle === 'dark' ? '#ffffff' : 'transparent',
                      color: themeCoverStyle === 'dark' ? '#0f172a' : '#64748b',
                    },
                  }, '深色背景封面'),
                ),
              ),
              h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: '10px' } },
                (() => {
                  const parsedPrimary = parseColorInputToHex(themePrimary)
                  if (parsedPrimary != null) themePrimaryPickerRef.current = parsedPrimary
                  const pickerPrimary = parsedPrimary ?? themePrimaryPickerRef.current
                  const applyPrimaryPicker = (v: string): void => {
                    const hex = parseColorInputToHex(v)
                    if (hex != null) {
                      themePrimaryDirtyRef.current = hex
                      setThemePrimary(hex)
                    }
                  }
                  const flushPrimaryRecent = (): void => {
                    if (themePrimaryDirtyRef.current != null) {
                      const hex = themePrimaryDirtyRef.current
                      themePrimaryDirtyRef.current = null
                      recordRecentColor(hex)
                    }
                  }
                  const normalizePrimary = (v: string): void => {
                    const hex = parseColorInputToHex(v)
                    if (hex != null) {
                      themePrimaryDirtyRef.current = null
                      recordRecentColor(hex)
                      if (hex !== v) setThemePrimary(hex)
                    }
                  }
                  return h('div', { style: { display: 'flex', flexDirection: 'column', gap: '4px' } },
                    h('label', { style: { fontSize: '11.5px', color: '#475569' } }, '主品牌色'),
                    h('div', { style: { display: 'flex', alignItems: 'center', gap: '6px' } },
                      h('input', {
                        type: 'color',
                        value: pickerPrimary,
                        onInput: (e: { target: { value: string } }) => applyPrimaryPicker(e.target.value),
                        onChange: (e: { target: { value: string } }) => applyPrimaryPicker(e.target.value),
                        onBlur: flushPrimaryRecent,
                        style: { width: '32px', height: '28px', border: '1px solid #cbd5e1', borderRadius: '4px', padding: '1px', cursor: 'pointer' },
                      }),
                      h('input', {
                        className: 'sw-input',
                        style: { flex: 1, fontSize: '12px' },
                        placeholder: '#RRGGBB 或 R,G,B',
                        value: themePrimary,
                        onInput: (e: { target: { value: string } }) => setThemePrimary(e.target.value),
                        onChange: (e: { target: { value: string } }) => setThemePrimary(e.target.value),
                        onBlur: (e: { target: { value: string } }) => normalizePrimary(e.target.value),
                        onKeyDown: (e: { key: string; preventDefault(): void; target: { value: string } }) => {
                          if (e.key === 'Enter') {
                            e.preventDefault()
                            normalizePrimary(e.target.value)
                          }
                        },
                      }),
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
                            key: 'ppt-p-' + hex,
                            type: 'button',
                            className: 'sw-flt-swatch' + (parsedPrimary === hex ? ' on' : ''),
                            title: formatHexWithRgbTitle(hex),
                            style: { width: '18px', height: '18px', backgroundColor: hex },
                            onClick: () => {
                              themePrimaryDirtyRef.current = null
                              setThemePrimary(hex)
                              recordRecentColor(hex)
                            },
                          })),
                        ),
                      )
                      : null,
                  )
                })(),
                (() => {
                  const parsedAccent = parseColorInputToHex(themeAccent)
                  if (parsedAccent != null) themeAccentPickerRef.current = parsedAccent
                  const pickerAccent = parsedAccent ?? themeAccentPickerRef.current
                  const applyAccentPicker = (v: string): void => {
                    const hex = parseColorInputToHex(v)
                    if (hex != null) {
                      themeAccentDirtyRef.current = hex
                      setThemeAccent(hex)
                    }
                  }
                  const flushAccentRecent = (): void => {
                    if (themeAccentDirtyRef.current != null) {
                      const hex = themeAccentDirtyRef.current
                      themeAccentDirtyRef.current = null
                      recordRecentColor(hex)
                    }
                  }
                  const normalizeAccent = (v: string): void => {
                    const hex = parseColorInputToHex(v)
                    if (hex != null) {
                      themeAccentDirtyRef.current = null
                      recordRecentColor(hex)
                      if (hex !== v) setThemeAccent(hex)
                    }
                  }
                  return h('div', { style: { display: 'flex', flexDirection: 'column', gap: '4px' } },
                    h('label', { style: { fontSize: '11.5px', color: '#475569' } }, '强调辅色'),
                    h('div', { style: { display: 'flex', alignItems: 'center', gap: '6px' } },
                      h('input', {
                        type: 'color',
                        value: pickerAccent,
                        onInput: (e: { target: { value: string } }) => applyAccentPicker(e.target.value),
                        onChange: (e: { target: { value: string } }) => applyAccentPicker(e.target.value),
                        onBlur: flushAccentRecent,
                        style: { width: '32px', height: '28px', border: '1px solid #cbd5e1', borderRadius: '4px', padding: '1px', cursor: 'pointer' },
                      }),
                      h('input', {
                        className: 'sw-input',
                        style: { flex: 1, fontSize: '12px' },
                        placeholder: '#RRGGBB 或 R,G,B',
                        value: themeAccent,
                        onInput: (e: { target: { value: string } }) => setThemeAccent(e.target.value),
                        onChange: (e: { target: { value: string } }) => setThemeAccent(e.target.value),
                        onBlur: (e: { target: { value: string } }) => normalizeAccent(e.target.value),
                        onKeyDown: (e: { key: string; preventDefault(): void; target: { value: string } }) => {
                          if (e.key === 'Enter') {
                            e.preventDefault()
                            normalizeAccent(e.target.value)
                          }
                        },
                      }),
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
                            key: 'ppt-a-' + hex,
                            type: 'button',
                            className: 'sw-flt-swatch' + (parsedAccent === hex ? ' on' : ''),
                            title: formatHexWithRgbTitle(hex),
                            style: { width: '18px', height: '18px', backgroundColor: hex },
                            onClick: () => {
                              themeAccentDirtyRef.current = null
                              setThemeAccent(hex)
                              recordRecentColor(hex)
                            },
                          })),
                        ),
                      )
                      : null,
                  )
                })(),
              ),
              // 3 处独立 Logo 上传区（全部使用显式 useRef + button onClick，杜绝 label 隐式触发失效）
              h('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px' } },
                // 1. 封面页 Logo
                h('div', {
                  style: {
                    border: '1px solid #e2e8f0',
                    borderRadius: '8px',
                    padding: '9px 11px',
                    background: '#f8fafc',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '7px',
                  },
                },
                  h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' } },
                    h('span', { style: { fontSize: '12px', fontWeight: 600, color: '#0f172a' } }, '1. 封面页 Logo'),
                    h('span', { className: 'sw-dim', style: { fontSize: '11px' } }, '支持 PNG / JPG / SVG'),
                  ),
                  h('input', {
                    ref: coverLogoInputRef,
                    type: 'file',
                    accept: '.png,.jpg,.jpeg,.svg,image/png,image/jpeg,image/svg+xml',
                    style: { display: 'none' },
                    disabled: themeBusy,
                    onChange: (e: { target: { files: FileList | null; value: string } }) => {
                      const f = e.target.files?.[0] ?? null
                      if (f != null) void handlePickThemeLogo('cover', f)
                      e.target.value = ''
                    },
                  }),
                  h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
                    h('button', {
                      type: 'button',
                      className: 'sw-mini',
                      disabled: themeBusy,
                      onClick: () => coverLogoInputRef.current?.click(),
                    }, coverPreviewUrl !== '' ? '更换封面 Logo' : '上传封面 Logo'),
                    coverPreviewUrl !== ''
                      ? h('button', {
                        type: 'button',
                        className: 'sw-mini danger',
                        disabled: themeBusy,
                        onClick: () => {
                          setThemeCoverLogoDataUrl('')
                          setThemeCoverLogoFileName('')
                          setThemeClearCoverLogo(true)
                        },
                      }, '清除')
                      : null,
                    coverPreviewUrl !== ''
                      ? h('img', {
                        src: coverPreviewUrl,
                        alt: '封面页 Logo 预览',
                        style: { maxHeight: '32px', maxWidth: '150px', objectFit: 'contain', border: '1px solid #e2e8f0', borderRadius: '4px', padding: '2px 5px', background: '#ffffff' },
                      })
                      : h('span', { className: 'sw-dim', style: { fontSize: '11.5px' } }, '未设置'),
                  ),
                ),
                // 2. 末页（结束页）Logo
                h('div', {
                  style: {
                    border: '1px solid #e2e8f0',
                    borderRadius: '8px',
                    padding: '9px 11px',
                    background: '#f8fafc',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '7px',
                  },
                },
                  h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' } },
                    h('span', { style: { fontSize: '12px', fontWeight: 600, color: '#0f172a' } }, '2. 末页（结束页）Logo'),
                    h('label', { style: { display: 'inline-flex', alignItems: 'center', gap: '5px', fontSize: '11.5px', color: '#334155', cursor: 'pointer', userSelect: 'none' } },
                      h('input', {
                        type: 'checkbox',
                        checked: themeEndingSameAsCover,
                        disabled: themeBusy,
                        onChange: (e: { target: { checked: boolean } }) => {
                          setThemeEndingSameAsCover(e.target.checked)
                          setThemeErr('')
                        },
                      }),
                      '与封面共用 Logo',
                    ),
                  ),
                  h('input', {
                    ref: endingLogoInputRef,
                    type: 'file',
                    accept: '.png,.jpg,.jpeg,.svg,image/png,image/jpeg,image/svg+xml',
                    style: { display: 'none' },
                    disabled: themeBusy,
                    onChange: (e: { target: { files: FileList | null; value: string } }) => {
                      const f = e.target.files?.[0] ?? null
                      if (f != null) void handlePickThemeLogo('ending', f)
                      e.target.value = ''
                    },
                  }),
                  themeEndingSameAsCover
                    ? h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px' } },
                      h('span', { className: 'sw-dim', style: { fontSize: '11.5px' } },
                        coverPreviewUrl !== '' ? '末页将自动复用封面页 Logo' : '已设为与封面共用（上传封面 Logo 后自动生效）'),
                      coverPreviewUrl !== ''
                        ? h('img', {
                          src: coverPreviewUrl,
                          alt: '末页复用封面 Logo 预览',
                          style: { maxHeight: '24px', maxWidth: '110px', objectFit: 'contain', border: '1px solid #e2e8f0', borderRadius: '4px', padding: '1px 4px', background: '#ffffff', opacity: 0.85 },
                        })
                        : null,
                    )
                    : h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
                      h('button', {
                        type: 'button',
                        className: 'sw-mini',
                        disabled: themeBusy,
                        onClick: () => endingLogoInputRef.current?.click(),
                      }, endingPreviewUrl !== '' ? '更换末页 Logo' : '上传末页 Logo'),
                      endingPreviewUrl !== ''
                        ? h('button', {
                          type: 'button',
                          className: 'sw-mini danger',
                          disabled: themeBusy,
                          onClick: () => {
                            setThemeEndingLogoDataUrl('')
                            setThemeEndingLogoFileName('')
                            setThemeClearEndingLogo(true)
                          },
                        }, '清除')
                        : null,
                      endingPreviewUrl !== ''
                        ? h('img', {
                          src: endingPreviewUrl,
                          alt: '末页 Logo 预览',
                          style: { maxHeight: '32px', maxWidth: '150px', objectFit: 'contain', border: '1px solid #e2e8f0', borderRadius: '4px', padding: '2px 5px', background: '#ffffff' },
                        })
                        : h('span', { className: 'sw-dim', style: { fontSize: '11.5px' } }, '未设置（末页不显示 Logo）'),
                    ),
                ),
                // 3. 内容页角标 Logo（目录 / 过渡 / 内容页）
                h('div', {
                  style: {
                    border: '1px solid #e2e8f0',
                    borderRadius: '8px',
                    padding: '9px 11px',
                    background: '#f8fafc',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '7px',
                  },
                },
                  h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' } },
                    h('span', { style: { fontSize: '12px', fontWeight: 600, color: '#0f172a' } }, '3. 内容页角标 Logo（目录 / 过渡 / 内容页）'),
                    h('div', { style: { display: 'inline-flex', background: '#e2e8f0', padding: '2px', borderRadius: '6px', gap: '2px' } },
                      h('button', {
                        type: 'button',
                        disabled: themeBusy,
                        onClick: () => setThemeContentLogoAlign('right'),
                        style: {
                          border: 'none',
                          borderRadius: '4px',
                          padding: '2px 8px',
                          fontSize: '11px',
                          fontWeight: themeContentLogoAlign === 'right' ? 700 : 500,
                          cursor: 'pointer',
                          background: themeContentLogoAlign === 'right' ? '#ffffff' : 'transparent',
                          color: themeContentLogoAlign === 'right' ? '#0f172a' : '#64748b',
                        },
                      }, '右上角'),
                      h('button', {
                        type: 'button',
                        disabled: themeBusy,
                        onClick: () => setThemeContentLogoAlign('left'),
                        style: {
                          border: 'none',
                          borderRadius: '4px',
                          padding: '2px 8px',
                          fontSize: '11px',
                          fontWeight: themeContentLogoAlign === 'left' ? 700 : 500,
                          cursor: 'pointer',
                          background: themeContentLogoAlign === 'left' ? '#ffffff' : 'transparent',
                          color: themeContentLogoAlign === 'left' ? '#0f172a' : '#64748b',
                        },
                      }, '左上角'),
                    ),
                  ),
                  h('input', {
                    ref: contentLogoInputRef,
                    type: 'file',
                    accept: '.png,.jpg,.jpeg,.svg,image/png,image/jpeg,image/svg+xml',
                    style: { display: 'none' },
                    disabled: themeBusy,
                    onChange: (e: { target: { files: FileList | null; value: string } }) => {
                      const f = e.target.files?.[0] ?? null
                      if (f != null) void handlePickThemeLogo('content', f)
                      e.target.value = ''
                    },
                  }),
                  h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
                    h('button', {
                      type: 'button',
                      className: 'sw-mini',
                      disabled: themeBusy,
                      onClick: () => contentLogoInputRef.current?.click(),
                    }, contentPreviewUrl !== '' ? '更换角标 Logo' : '上传角标 Logo'),
                    contentPreviewUrl !== ''
                      ? h('button', {
                        type: 'button',
                        className: 'sw-mini danger',
                        disabled: themeBusy,
                        onClick: () => {
                          setThemeContentLogoDataUrl('')
                          setThemeContentLogoFileName('')
                          setThemeClearContentLogo(true)
                        },
                      }, '清除')
                      : null,
                    contentPreviewUrl !== ''
                      ? h('img', {
                        src: contentPreviewUrl,
                        alt: '内容页角标 Logo 预览',
                        style: { maxHeight: '28px', maxWidth: '140px', objectFit: 'contain', border: '1px solid #e2e8f0', borderRadius: '4px', padding: '2px 5px', background: '#ffffff' },
                      })
                      : h('span', { className: 'sw-dim', style: { fontSize: '11.5px' } }, '未设置（建议使用横版小角标）'),
                  ),
                ),
              ),
              themeErr !== '' ? h('div', { className: 'sw-ferr', role: 'alert' }, themeErr) : null,
              // 弹窗底部：已保存的自定义主题列表（随时回填编辑或删除）
              customThemes.length > 0
                ? h('div', {
                  style: {
                    border: '1px solid #e2e8f0',
                    borderRadius: '8px',
                    padding: '9px 11px',
                    background: '#f8fafc',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '6px',
                  },
                },
                  h('div', { style: { fontSize: '11.5px', fontWeight: 700, color: '#334155' } },
                    '已保存的自定义主题（' + String(customThemes.length) + '）'),
                  ...customThemes.map((t) => {
                    const active = deck?.themeId === t.id
                    const isEditing = themeEditId === t.id
                    const hasCover = Boolean(t.coverLogoUrl || t.logoUrl)
                    const hasEnding = Boolean(t.endingLogoUrl)
                    const hasContent = Boolean(t.contentLogoUrl)
                    const logoCount = (hasCover ? 1 : 0) + (hasEnding && t.endingSameAsCover === false ? 1 : 0) + (hasContent ? 1 : 0)
                    return h('div', {
                      key: t.id,
                      style: {
                        display: 'flex',
                        alignItems: 'center',
                        gap: '6px',
                        padding: '5px 7px',
                        borderRadius: '6px',
                        background: '#ffffff',
                        border: isEditing ? '1px solid #2563eb' : (active ? '1px solid #93c5fd' : '1px solid #e2e8f0'),
                      },
                    },
                      h('span', { className: 'sw-ppt-theme-dots' },
                        h('span', { className: 'sw-ppt-dot-lg', style: { background: t.coverBg, border: '1px solid rgba(15,23,42,0.18)' } }),
                        h('span', { className: 'sw-ppt-dot-sm', style: { background: t.coverAccent ?? t.accent } }),
                      ),
                      h('span', { style: { flex: 1, minWidth: 0, fontSize: '12px', fontWeight: 600, color: '#0f172a', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } },
                        t.name),
                      logoCount > 0
                        ? h('span', { style: { fontSize: '10px', padding: '0 5px', borderRadius: '4px', background: '#eff6ff', color: '#1d4ed8', fontWeight: 600, flexShrink: 0 } },
                          logoCount > 1 ? `Logo×${logoCount}` : 'Logo')
                        : null,
                      h('button', {
                        type: 'button',
                        className: 'sw-mini' + (active ? ' on' : ''),
                        disabled: themeBusy,
                        onClick: () => {
                          updateDeck((cur) => ({ ...cur, themeId: t.id as PptThemeId }))
                          setThemeModalOpen(false)
                        },
                      }, active ? '已应用' : '应用'),
                      h('button', {
                        type: 'button',
                        className: 'sw-mini' + (isEditing ? ' on' : ''),
                        disabled: themeBusy,
                        title: '编辑配色与 Logo',
                        onClick: () => openThemeModal(t),
                      }, isEditing ? '编辑中' : '编辑'),
                      h('button', {
                        type: 'button',
                        className: 'sw-mini danger',
                        disabled: themeBusy,
                        title: '删除此自定义主题',
                        onClick: () => setDelThemeTarget(t),
                      }, '删除'),
                    )
                  }),
                )
                : null,
            ),
            h('div', {
              style: {
                padding: '11px 16px',
                borderTop: '1px solid #e2e8f0',
                background: '#f8fafc',
                display: 'flex',
                justifyContent: 'flex-end',
                gap: '8px',
              },
            },
              h('button', {
                type: 'button',
                className: 'sw-btn',
                disabled: themeBusy,
                onClick: () => setThemeModalOpen(false),
              }, '取消'),
              h('button', {
                type: 'button',
                className: 'sw-btn pri',
                disabled: themeBusy || themeName.trim() === '',
                onClick: () => { void doSaveCustomTheme() },
              }, themeBusy ? '保存中…' : '保存并应用'),
            ),
          ),
        )
      })()
      : null,
    delThemeTarget != null
      ? h(ConfirmDialog, {
        title: '删除自定义 PPT 主题？',
        tone: 'danger',
        busy: themeBusy,
        cancelLabel: '取消',
        confirmLabel: '确认删除',
        body: h('div', { style: { fontSize: '13px', color: '#334155', lineHeight: 1.6 } },
          `确定删除自定义主题「${delThemeTarget.name}」？若当前 PPT 正在使用该主题，将自动回退为「政务深蓝」。`),
        onCancel: () => { if (!themeBusy) setDelThemeTarget(null) },
        onConfirm: () => { void doDeleteCustomTheme(delThemeTarget) },
      })
      : null,
    delConfirmOpen && deck != null
      ? h(ConfirmDialog, {
        title: isTemplateMode ? '删除全局 PPT 模板？' : '删除 PPT 汇报材料？',
        tone: 'danger',
        busy: deleting,
        cancelLabel: '取消',
        confirmLabel: '确认删除',
        body: h('div', { style: { fontSize: '13px', color: '#334155', lineHeight: 1.6 } },
          isTemplateMode
            ? `确定删除全局 PPT 模板「${deck.title}」？仅删全局模板库，不影响已有项目里的配套材料副本。`
            : `确定删除 PPT 汇报「${deck.title}」？将同时删除其全部页面数据（deck.json）与独立出稿节点。`),
        onCancel: () => { if (!deleting) setDelConfirmOpen(false) },
        onConfirm: () => {
          setDeleting(true)
          void Promise.resolve(props.onDeleteDeliverable?.(props.deliverableId))
            .finally(() => {
              setDeleting(false)
              setDelConfirmOpen(false)
            })
        },
      })
      : null,
  ]

  if (isEmbedded) {
    return h('div', {
      className: 'sw-ppt-embedded',
      style: { fontFamily: 'var(--sw-font-sans, "PingFang SC", "Microsoft YaHei", system-ui, sans-serif)' },
    }, ...shellChildren)
  }

  const modal = h('div', {
    className: 'sw-ppt-mask',
    role: 'dialog',
    'aria-modal': 'true',
    'aria-label': 'PPT 汇报工作台',
    style: { fontFamily: 'var(--sw-font-sans, "PingFang SC", "Microsoft YaHei", system-ui, sans-serif)' },
  }, h('div', { className: 'sw-ppt-shell' }, ...shellChildren))
  return typeof document !== 'undefined' && document.body != null ? createPortal(modal, document.body) : modal
}
