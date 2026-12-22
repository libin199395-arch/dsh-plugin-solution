/**
 * PPT 汇报工作台（支持 16:9 / 16:10 / 4:3，极简克制白底灰框/主蓝/分段切换风格，复用 --sw-font-sans）：
 *  - 子工具栏：嵌入态左侧提供「+ 内容页 / + 过渡 / 智能拆页」，右侧对齐 Word 为「历史成稿 / 导出」；
 *  - 左栏：汇报页目录树（增/删页防呆确认、上下拖拽自由调序、源章节变更轻提示点）；
 *  - 中栏：画布上方工具条（一排直点配色主题 + 自定义主题「+」、14 种图示版式 + 字号调节、画面比例 + 单页/连页 + 页面缩放 + 页码翻页）+ 实时预览画布 + 可折叠演讲备注；
 *  - 右栏：精简聚焦 3 块高价值编辑区（本页 AI 生成 / 配图与图注 / 页面内容微调）。
 */
import { createElement as h, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { API, apiGet, apiPost } from './http.js'
import { isImeComposing, isModKey, shortcutKeyOf } from './editor-shortcuts.js'
import { UiIcon, useMobileNarrow } from './ui-shared.js'
import { parseColorInputToHex, recordRecentColor, useRecentColors } from './unified-toolbar.js'
import { clampPptFontScale, computeAutoSlideFontScale, createBlankSlide, defaultItemsForLayout, getPptTheme, PPT_LAYOUTS, PPT_THEME_LIST, resolvePptAspectSpec, type PptContentLogoAlign, type PptCoverStyle, type PptDeck, type PptLayoutId, type PptSlide, type PptSlideItem, type PptSlideKind, type PptThemeId, type PptThemeSpec } from '../pptschema.js'
import { buildPptRightInspectorRenderer, nextSlideId, PPT_NOTES_AUTO_MAX_H, PPT_NOTES_AUTO_MIN_H, PPT_NOTES_MANUAL_MIN_H, PPT_ZOOM_MAX, PPT_ZOOM_MIN, type PptChapterCandidate, type PptEditorProps, type PptPlanDensity, type PptPlannedDraftItem, type PptProjectImage, readStoredNotesHeight, resolvePptTemplateText, saveStoredNotesHeight } from './ppt-editor-inspector.js'
import { renderPptShellChildren } from './ppt-editor-shell.js'
import { createPptHistory, isPptReorderEffective, PPT_HISTORY_COALESCE_MS, PPT_HISTORY_MAX_STEPS, pushPptHistory, redoPptHistory, reorderPptList, resolvePptDropTarget, undoPptHistory, type PptDropPosition, type PptHistoryEntry, type PptHistoryState, type PptListDragKind, type PptListDragState, type PptPointerDownLike } from './ppt-reorder.js'
export {
  resolvePptTemplateText,
} from './ppt-editor-inspector.js'
export {
  createPptHistory,
  isPptReorderEffective,
  PPT_HISTORY_COALESCE_MS,
  PPT_HISTORY_MAX_STEPS,
  pushPptHistory,
  redoPptHistory,
  reorderPptList,
  resolvePptDropTarget,
  undoPptHistory,
} from './ppt-reorder.js'
export type {
  PptDropPosition,
  PptHistoryEntry,
  PptHistoryState,
  PptListDragKind,
  PptListDragState,
  PptPointerDownLike,
} from './ppt-reorder.js'
export type {
  PptChapterCandidate,
  PptEditorDeliverableRef,
  PptEditorProps,
  PptProjectImage,
} from './ppt-editor-inspector.js'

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
  const [listDrag, setListDrag] = useState<PptListDragState | null>(null)
  const [confirmDeleteSlideId, setConfirmDeleteSlideId] = useState('')
  const [historyMeta, setHistoryMeta] = useState<{ canUndo: boolean; canRedo: boolean }>({ canUndo: false, canRedo: false })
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
  const undoRef = useRef<() => void>(() => {})
  const redoRef = useRef<() => void>(() => {})
  const deckRef = useRef<PptDeck | null>(null)
  const activeSlideIdRef = useRef('')
  const historyRef = useRef<PptHistoryState>(createPptHistory())
  deckRef.current = deck
  activeSlideIdRef.current = activeSlideId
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
  const listDragCleanupRef = useRef<(() => void) | null>(null)
  const suppressNavClickUntilRef = useRef(0)
  const wheelLastTsRef = useRef(0)
  const contScrollRef = useRef<HTMLDivElement | null>(null)
  const contCardElsRef = useRef<Map<string, HTMLDivElement>>(new Map())
  const contScrollSuppressUntilRef = useRef(0)
  const contScrollRafRef = useRef(0)
  const navListRef = useRef<HTMLDivElement | null>(null)
  const navItemElsRef = useRef<Map<string, HTMLDivElement>>(new Map())
  const inspectorScrollRef = useRef<HTMLDivElement | null>(null)
  const inspectorItemElsRef = useRef<Map<number, HTMLDivElement>>(new Map())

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
    listDragCleanupRef.current?.()
    listDragCleanupRef.current = null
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

  const syncHistoryMeta = (hState: PptHistoryState): void => {
    const canUndo = hState.past.length > 0
    const canRedo = hState.future.length > 0
    setHistoryMeta((prev) => (
      prev.canUndo === canUndo && prev.canRedo === canRedo
        ? prev
        : { canUndo, canRedo }
    ))
  }

  const resetHistory = (nextDeck: PptDeck, nextActiveSlideId: string): void => {
    const nextState = createPptHistory({
      deckJson: JSON.stringify(nextDeck),
      activeSlideId: nextActiveSlideId,
    })
    historyRef.current = nextState
    syncHistoryMeta(nextState)
  }

  const pushDeckHistory = (
    nextDeck: PptDeck,
    opts: { nextActiveSlideId?: string; coalesceKey?: string } = {},
  ): void => {
    const prevActive = activeSlideIdRef.current || deckRef.current?.slides[0]?.id || ''
    const nextActive = opts.nextActiveSlideId ?? prevActive
    const nextState = pushPptHistory(
      historyRef.current,
      { deckJson: JSON.stringify(nextDeck), activeSlideId: nextActive },
      { prevActiveSlideId: prevActive, coalesceKey: opts.coalesceKey },
    )
    historyRef.current = nextState
    syncHistoryMeta(nextState)
  }

  const syncSavedDeck = (savedDeck: PptDeck): void => {
    const savedJson = JSON.stringify(savedDeck)
    deckRef.current = savedDeck
    setDeck(savedDeck)
    setOrigJson(savedJson)
    if (historyRef.current.present == null) {
      resetHistory(savedDeck, activeSlideIdRef.current || savedDeck.slides[0]?.id || '')
    } else if (historyRef.current.present.deckJson !== savedJson) {
      historyRef.current = {
        ...historyRef.current,
        present: { ...historyRef.current.present, deckJson: savedJson },
      }
    }
  }

  const applyServerGeneratedDeck = (nextDeck: PptDeck, nextActiveSlideId?: string): void => {
    const resolvedActive = nextActiveSlideId
      ?? (activeSlideIdRef.current !== '' && nextDeck.slides.some((s) => s.id === activeSlideIdRef.current)
        ? activeSlideIdRef.current
        : (nextDeck.slides[0]?.id ?? ''))
    pushDeckHistory(nextDeck, { nextActiveSlideId: resolvedActive })
    deckRef.current = nextDeck
    setDeck(nextDeck)
    setOrigJson(JSON.stringify(nextDeck))
    if (resolvedActive !== activeSlideIdRef.current) {
      activeSlideIdRef.current = resolvedActive
      setActiveSlideId(resolvedActive)
    }
    setConfirmDeleteSlideId('')
  }

  const loadDeck = async (): Promise<void> => {
    setLoading(true)
    setErr('')
    setConfirmDeleteSlideId('')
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
        const nextActive = activeSlideIdRef.current !== '' && j.deck.slides.some((s) => s.id === activeSlideIdRef.current)
          ? activeSlideIdRef.current
          : (j.deck.slides[0]?.id ?? '')
        deckRef.current = j.deck
        activeSlideIdRef.current = nextActive
        setDeck(j.deck)
        setOrigJson(JSON.stringify(j.deck))
        resetHistory(j.deck, nextActive)
        setStaleSlideIds([])
        setFormVars({})
        setChapters([])
        const tplAssets = Array.isArray(j.assets) ? j.assets : []
        setProjectImages(tplAssets.map((f) => {
          const m = /\.([^.]+)$/.exec(f)
          return { rel: 'assets/' + f, name: f, ext: (m?.[1] ?? 'img').toLowerCase() }
        }))
        setActiveSlideId(nextActive)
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
      const nextActive = activeSlideIdRef.current !== '' && j.deck.slides.some((s) => s.id === activeSlideIdRef.current)
        ? activeSlideIdRef.current
        : (j.deck.slides[0]?.id ?? '')
      deckRef.current = j.deck
      activeSlideIdRef.current = nextActive
      setDeck(j.deck)
      setOrigJson(JSON.stringify(j.deck))
      resetHistory(j.deck, nextActive)
      setStaleSlideIds(Array.isArray(j.staleSlideIds) ? j.staleSlideIds : [])
      setFormVars(j.formVars ?? {})
      setChapters(Array.isArray(j.chapters) ? j.chapters : [])
      setProjectImages(Array.isArray(j.projectImages) ? j.projectImages : [])
      setActiveSlideId(nextActive)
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
        syncSavedDeck(savedDeck)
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
      syncSavedDeck(j.deck)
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
    activeSlideIdRef.current = slideId
    setActiveSlideId(slideId)
    setLayoutMenuOpen(false)
    setConfirmDeleteSlideId((prev) => (prev === slideId ? prev : ''))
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
    setConfirmDeleteSlideId('')
  }, [viewMode, mobileTab])

  useEffect(() => {
    if (confirmDeleteSlideId === '' || typeof document === 'undefined') return
    const onOutsidePointerDown = (e: PointerEvent): void => {
      const target = e.target as Node | null
      const rowEl = navItemElsRef.current.get(confirmDeleteSlideId)
      if (rowEl != null && target != null && rowEl.contains(target)) return
      setConfirmDeleteSlideId('')
    }
    document.addEventListener('pointerdown', onOutsidePointerDown, true)
    return () => document.removeEventListener('pointerdown', onOutsidePointerDown, true)
  }, [confirmDeleteSlideId])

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
      const mod = isModKey(e)
      const key = shortcutKeyOf(e)
      if (mod && !isImeComposing(e)) {
        if (key === 's' && !e.shiftKey) {
          if (isEmbedded && props.saveTriggerRef != null) return
          e.preventDefault()
          e.stopPropagation()
          if (dirty && !saving) void saveRef.current()
          return
        }
        if (!isEditableTarget(e.target) && !planModalOpen && !themeModalOpen && delThemeTarget == null && !delConfirmOpen) {
          if (key === 'z' && !e.shiftKey) {
            e.preventDefault()
            e.stopPropagation()
            undoRef.current()
            return
          }
          if ((key === 'z' && e.shiftKey) || (key === 'y' && !e.shiftKey)) {
            e.preventDefault()
            e.stopPropagation()
            redoRef.current()
            return
          }
        }
      }
      if (key === 'escape' || e.key === 'Escape') {
        if (confirmDeleteSlideId !== '') {
          e.preventDefault()
          e.stopPropagation()
          setConfirmDeleteSlideId('')
          return
        }
        if (listDragCleanupRef.current != null) {
          e.preventDefault()
          e.stopPropagation()
          listDragCleanupRef.current()
          return
        }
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
    dirty, saving, isEmbedded, props.saveTriggerRef, confirmDeleteSlideId, layoutMenuOpen, themeModalOpen, themeBusy, delThemeTarget, planModalOpen, planLoading, planSubmitting,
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

  const updateDeck = (
    updater: (cur: PptDeck) => PptDeck,
    opts: { coalesceKey?: string; nextActiveSlideId?: string } = {},
  ): void => {
    const cur = deckRef.current
    if (cur == null) return
    const next = updater(cur)
    if (next === cur) return
    deckRef.current = next
    pushDeckHistory(next, opts)
    setDeck(next)
    if (opts.nextActiveSlideId != null) {
      activeSlideIdRef.current = opts.nextActiveSlideId
      setActiveSlideId(opts.nextActiveSlideId)
    }
  }

  const updateActiveSlide = (
    updater: (s: PptSlide) => PptSlide,
    opts: { coalesceKey?: string } = {},
  ): void => {
    const cur = deckRef.current
    if (cur == null) return
    const sid = activeSlideIdRef.current || cur.slides[0]?.id || ''
    if (sid === '') return
    let changed = false
    updateDeck((d) => {
      const nextSlides = d.slides.map((s) => {
        if (s.id !== sid) return s
        const updated = updater(s)
        if (updated !== s) changed = true
        return updated
      })
      return changed ? { ...d, slides: nextSlides } : d
    }, opts)
  }

  const restoreHistoryEntry = (entry: PptHistoryEntry): void => {
    try {
      const parsed = JSON.parse(entry.deckJson) as PptDeck
      if (parsed == null || !Array.isArray(parsed.slides)) return
      deckRef.current = parsed
      setDeck(parsed)
      const targetId = entry.activeSlideId !== '' && parsed.slides.some((s) => s.id === entry.activeSlideId)
        ? entry.activeSlideId
        : (parsed.slides[0]?.id ?? '')
      activeSlideIdRef.current = targetId
      setActiveSlideId(targetId)
      setConfirmDeleteSlideId('')
      setLayoutMenuOpen(false)
    } catch { /* ignore */ }
  }

  const undoDeck = (): void => {
    if (busy) return
    const nextState = undoPptHistory(historyRef.current)
    if (nextState === historyRef.current || nextState.present == null) return
    historyRef.current = nextState
    syncHistoryMeta(nextState)
    restoreHistoryEntry(nextState.present)
  }

  const redoDeck = (): void => {
    if (busy) return
    const nextState = redoPptHistory(historyRef.current)
    if (nextState === historyRef.current || nextState.present == null) return
    historyRef.current = nextState
    syncHistoryMeta(nextState)
    restoreHistoryEntry(nextState.present)
  }

  undoRef.current = undoDeck
  redoRef.current = redoDeck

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
    setConfirmDeleteSlideId('')
    updateDeck((cur) => ({ ...cur, slides: nextSlides }), { nextActiveSlideId: newId })
  }

  const reorderSlide = (fromIndex: number, targetIndex: number, position: PptDropPosition): void => {
    if (deck == null) return
    const previewNext = reorderPptList(deck.slides, fromIndex, targetIndex, position)
    if (previewNext === deck.slides) return
    updateDeck((cur) => {
      const nextSlides = reorderPptList(cur.slides, fromIndex, targetIndex, position)
      return nextSlides === cur.slides ? cur : { ...cur, slides: nextSlides }
    })
    const keepId = activeSlideId || deck.slides[0]?.id || ''
    if (keepId !== '') {
      const keepVisible = (): void => {
        const navEl = navItemElsRef.current.get(keepId)
        if (navEl != null && typeof navEl.scrollIntoView === 'function') {
          navEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
        }
        if (viewMode === 'continuous') {
          contScrollSuppressUntilRef.current = Date.now() + 480
          const cardEl = contCardElsRef.current.get(keepId)
          if (cardEl != null && typeof cardEl.scrollIntoView === 'function') {
            cardEl.scrollIntoView({ behavior: 'smooth', block: 'center' })
          }
        }
      }
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(keepVisible)
      } else {
        keepVisible()
      }
    }
  }

  const reorderInspectorItems = (
    kind: 'toc-items' | 'slide-items',
    fromIndex: number,
    targetIndex: number,
    position: PptDropPosition,
  ): void => {
    updateActiveSlide((s) => {
      const cur = s.items ?? []
      const next = reorderPptList(cur, fromIndex, targetIndex, position)
      if (next === cur) return s
      return kind === 'toc-items'
        ? { ...s, tocMode: 'custom', items: next }
        : { ...s, items: next }
    })
  }

  const beginListPointerDrag = (opts: {
    kind: PptListDragKind
    fromIndex: number
    itemCount: number
    thresholdPx: number
    scrollEl: HTMLDivElement | null
    readRects: () => Array<{ top: number; bottom: number } | null>
    onCommit: (fromIndex: number, targetIndex: number, position: PptDropPosition) => void
    event: PptPointerDownLike
  }): void => {
    if (opts.itemCount <= 1) return
    setConfirmDeleteSlideId('')
    listDragCleanupRef.current?.()

    const { kind, fromIndex, itemCount, thresholdPx, scrollEl, readRects, onCommit, event } = opts
    const pointerId = event.pointerId
    const captureEl = event.currentTarget ?? null
    const startX = event.clientX
    const startY = event.clientY
    let dragging = thresholdPx <= 0
    let lastClientY = startY
    let rafId = 0
    let prevBodyCursor: string | null = null
    let curState: PptListDragState | null = null
    let cleaned = false

    const applyState = (next: PptListDragState | null): void => {
      if (
        curState != null && next != null
        && curState.kind === next.kind
        && curState.fromIndex === next.fromIndex
        && curState.targetIndex === next.targetIndex
        && curState.position === next.position
        && curState.effective === next.effective
      ) {
        return
      }
      curState = next
      setListDrag(next)
    }

    const updateHoverTarget = (clientY: number): void => {
      const hit = resolvePptDropTarget(readRects(), clientY, fromIndex)
      if (hit == null) return
      const effective = isPptReorderEffective(itemCount, fromIndex, hit.targetIndex, hit.position)
      applyState({
        kind,
        fromIndex,
        targetIndex: hit.targetIndex,
        position: hit.position,
        effective,
      })
    }

    const stopAutoScroll = (): void => {
      if (rafId !== 0 && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rafId)
      }
      rafId = 0
    }

    const EDGE_PX = 36
    const MAX_STEP_PX = 10
    const tickAutoScroll = (): void => {
      rafId = 0
      if (!dragging || cleaned) return
      if (scrollEl != null && scrollEl.scrollHeight > scrollEl.clientHeight + 1) {
        const r = scrollEl.getBoundingClientRect()
        let delta = 0
        if (lastClientY < r.top + EDGE_PX) {
          const ratio = Math.min(1, Math.max(0.18, (r.top + EDGE_PX - lastClientY) / EDGE_PX))
          delta = -Math.ceil(ratio * MAX_STEP_PX)
        } else if (lastClientY > r.bottom - EDGE_PX) {
          const ratio = Math.min(1, Math.max(0.18, (lastClientY - (r.bottom - EDGE_PX)) / EDGE_PX))
          delta = Math.ceil(ratio * MAX_STEP_PX)
        }
        if (delta !== 0) {
          const prevTop = scrollEl.scrollTop
          scrollEl.scrollTop = prevTop + delta
          if (scrollEl.scrollTop !== prevTop) {
            updateHoverTarget(lastClientY)
          }
        }
      }
      if (dragging && !cleaned && typeof requestAnimationFrame === 'function') {
        rafId = requestAnimationFrame(tickAutoScroll)
      }
    }

    const engageDrag = (clientY: number): void => {
      dragging = true
      if (typeof window !== 'undefined') {
        try { window.getSelection?.()?.removeAllRanges?.() } catch { /* ignore */ }
      }
      if (typeof document !== 'undefined' && document.body != null && prevBodyCursor == null) {
        prevBodyCursor = document.body.style.cursor
        document.body.style.cursor = 'grabbing'
      }
      if (pointerId != null) {
        try { captureEl?.setPointerCapture?.(pointerId) } catch { /* ignore */ }
      }
      updateHoverTarget(clientY)
      if (curState == null) {
        applyState({ kind, fromIndex, targetIndex: fromIndex, position: 'before', effective: false })
      }
      if (rafId === 0 && typeof requestAnimationFrame === 'function') {
        rafId = requestAnimationFrame(tickAutoScroll)
      }
    }

    const cleanup = (): void => {
      if (cleaned) return
      cleaned = true
      dragging = false
      stopAutoScroll()
      if (typeof window !== 'undefined') {
        window.removeEventListener('pointermove', onMove)
        window.removeEventListener('pointerup', onUp)
        window.removeEventListener('pointercancel', onCancel)
        window.removeEventListener('keydown', onKeyDown, true)
      }
      if (pointerId != null) {
        try { captureEl?.releasePointerCapture?.(pointerId) } catch { /* ignore */ }
      }
      if (typeof document !== 'undefined' && document.body != null && prevBodyCursor != null) {
        document.body.style.cursor = prevBodyCursor
        prevBodyCursor = null
      }
      if (listDragCleanupRef.current === cleanup) {
        listDragCleanupRef.current = null
      }
      curState = null
      setListDrag(null)
    }

    const onMove = (ev: PointerEvent): void => {
      if (pointerId != null && ev.pointerId !== pointerId) return
      lastClientY = ev.clientY
      if (!dragging) {
        if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < thresholdPx) return
        engageDrag(ev.clientY)
        return
      }
      updateHoverTarget(ev.clientY)
    }

    const onUp = (ev: PointerEvent): void => {
      if (pointerId != null && ev.pointerId !== pointerId) return
      const wasDragging = dragging
      const finalState = curState
      cleanup()
      if (wasDragging) {
        suppressNavClickUntilRef.current = Date.now() + 320
        if (finalState != null && finalState.effective) {
          onCommit(finalState.fromIndex, finalState.targetIndex, finalState.position)
        }
      }
    }

    const onCancel = (ev: PointerEvent): void => {
      if (pointerId != null && ev.pointerId !== pointerId) return
      const wasDragging = dragging
      cleanup()
      if (wasDragging) {
        suppressNavClickUntilRef.current = Date.now() + 320
      }
    }

    const onKeyDown = (ev: KeyboardEvent): void => {
      if (ev.key !== 'Escape') return
      ev.preventDefault()
      ev.stopPropagation()
      const wasDragging = dragging
      cleanup()
      if (wasDragging) {
        suppressNavClickUntilRef.current = Date.now() + 320
      }
    }

    listDragCleanupRef.current = cleanup
    if (dragging) {
      engageDrag(startY)
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('pointermove', onMove)
      window.addEventListener('pointerup', onUp)
      window.addEventListener('pointercancel', onCancel)
      window.addEventListener('keydown', onKeyDown, true)
    }
  }

  const startSlideDrag = (index: number, e: PptPointerDownLike): void => {
    if (deck == null || deck.slides.length <= 1) return
    const targetEl = e.target instanceof Element ? e.target : null
    const fromGrip = targetEl?.closest('.sw-ppt-drag-grip') != null
    const isMouse = e.pointerType === 'mouse'
    if (isMouse) {
      if (e.button != null && e.button !== 0) return
      if (!fromGrip && targetEl?.closest('button,input,textarea,select,a') != null) return
    } else {
      if (!fromGrip) return
      e.preventDefault()
      e.stopPropagation()
    }
    const slideIds = deck.slides.map((s) => s.id)
    beginListPointerDrag({
      kind: 'slides',
      fromIndex: index,
      itemCount: slideIds.length,
      thresholdPx: isMouse ? 5 : 0,
      scrollEl: navListRef.current,
      readRects: () => slideIds.map((id) => {
        const el = navItemElsRef.current.get(id)
        if (el == null) return null
        const r = el.getBoundingClientRect()
        return { top: r.top, bottom: r.bottom }
      }),
      onCommit: (fromIdx, targetIdx, pos) => reorderSlide(fromIdx, targetIdx, pos),
      event: e,
    })
  }

  const startInspectorItemDrag = (kind: 'toc-items' | 'slide-items', index: number, e: PptPointerDownLike): void => {
    if (activeSlide == null) return
    const itemCount = (activeSlide.items ?? []).length
    if (itemCount <= 1) return
    if (e.pointerType === 'mouse' && e.button != null && e.button !== 0) return
    e.preventDefault()
    e.stopPropagation()
    beginListPointerDrag({
      kind,
      fromIndex: index,
      itemCount,
      thresholdPx: 0,
      scrollEl: inspectorScrollRef.current,
      readRects: () => Array.from({ length: itemCount }, (_, i) => {
        const el = inspectorItemElsRef.current.get(i)
        if (el == null) return null
        const r = el.getBoundingClientRect()
        return { top: r.top, bottom: r.bottom }
      }),
      onCommit: (fromIdx, targetIdx, pos) => reorderInspectorItems(kind, fromIdx, targetIdx, pos),
      event: e,
    })
  }

  const deleteSlide = (id: string): void => {
    const curDeck = deckRef.current
    if (curDeck == null || curDeck.slides.length <= 1) return
    const idx = curDeck.slides.findIndex((s) => s.id === id)
    if (idx < 0) return
    const deletedSlide = curDeck.slides[idx]
    const nextSlides = curDeck.slides.filter((s) => s.id !== id)
    const nextActive = activeSlideIdRef.current === id
      ? (nextSlides[Math.min(idx, nextSlides.length - 1)]?.id ?? '')
      : activeSlideIdRef.current
    setConfirmDeleteSlideId('')
    updateDeck((cur) => ({ ...cur, slides: nextSlides }), { nextActiveSlideId: nextActive })
    const displayTitle = resolvePptTemplateText(deletedSlide.title, formVars) || deletedSlide.title || '未命名页面'
    props.toast(`已删除第 ${idx + 1} 页「${displayTitle}」（Ctrl+Z 可恢复）`)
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
        applyServerGeneratedDeck(j.deck, slideId)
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
        applyServerGeneratedDeck(j.deck)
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
    const sid = activeSlideIdRef.current || deckRef.current?.slides[0]?.id || ''
    updateActiveSlide((s) => {
      const items = [...(s.items ?? [])]
      if (items[idx] == null) return s
      items[idx] = { ...items[idx], ...patch }
      return { ...s, items }
    }, { coalesceKey: 'text:' + sid })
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
    const sid = activeSlideIdRef.current || deckRef.current?.slides[0]?.id || ''
    updateActiveSlide((s) => {
      const tbl = s.table ?? { headers: ['列 1', '列 2'], rows: [['', '']] }
      const headers = [...tbl.headers]
      headers[colIdx] = val
      return { ...s, table: { ...tbl, headers } }
    }, { coalesceKey: 'text:' + sid })
  }

  const updateTableCell = (rowIdx: number, colIdx: number, val: string): void => {
    const sid = activeSlideIdRef.current || deckRef.current?.slides[0]?.id || ''
    updateActiveSlide((s) => {
      const tbl = s.table ?? { headers: ['列 1', '列 2'], rows: [['', '']] }
      const rows = tbl.rows.map((r, ri) => (ri === rowIdx ? r.map((c, ci) => (ci === colIdx ? val : c)) : r))
      return { ...s, table: { ...tbl, rows } }
    }, { coalesceKey: 'text:' + sid })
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
        syncSavedDeck(j.deck)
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
      pushDeckHistory(deckRef.current ?? nextDeck, { nextActiveSlideId: inserted[0].id })
      activeSlideIdRef.current = inserted[0].id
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
          applyServerGeneratedDeck(j.deck, inserted[0].id)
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

  const renderRightInspector = buildPptRightInspectorRenderer({ activeSlide, addSlideItem, addTableRow, busy, chapterMap, chapterPickerOpen, chapterSearch, deck, doGenerateSingle, filteredChapters, generatingSlideId, handleUploadLocalImage, imgFileInputRef, inspectorItemElsRef, inspectorScrollRef, isMobile, isTemplateMode, listDrag, lockLayout, props, removeSlideItem, removeTableRow, setChapterPickerOpen, setChapterSearch, setLockLayout, sortedProjectImages, startInspectorItemDrag, toggleSourceChapter, updateActiveSlide, updateItemField, updateTableCell, updateTableHeader, uploadingImage })

  const curLayoutMeta = activeSlide?.kind === 'content'
    ? (PPT_LAYOUTS.find((l) => l.id === (activeSlide.layout ?? 'cards')) ?? PPT_LAYOUTS[0])
    : null
  const activeAutoScale = activeSlide?.kind === 'content' ? computeAutoSlideFontScale(activeSlide) : 1
  const activeEffScale = activeSlide?.kind === 'content' || activeSlide?.kind === 'toc'
    ? (activeSlide.fontScale ?? activeAutoScale)
    : 1
  const deckAspectSpec = resolvePptAspectSpec(deck?.aspect)
  const aspectRatioNum = deckAspectSpec.stageW / deckAspectSpec.stageH
  const fallbackStageW = 940
  const availStageW = stageBox.w > 0 ? Math.max(320, stageBox.w - 48) : fallbackStageW
  const availStageH = stageBox.h > 0 ? Math.max(200, stageBox.h - 36) : Math.round(fallbackStageW / aspectRatioNum)
  const fitPageW = viewMode === 'single'
    ? Math.max(320, Math.min(availStageW, Math.floor(availStageH * aspectRatioNum)))
    : Math.max(320, Math.min(availStageW, Math.max(540, Math.floor((availStageH - 42) * aspectRatioNum))))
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

  const undoRedoControls = deck != null
    ? [
      h('button', {
        key: 'ppt-undo',
        type: 'button',
        className: 'sw-mini',
        disabled: !historyMeta.canUndo || busy,
        title: '撤销上一步操作（Ctrl+Z）',
        onClick: undoDeck,
      }, '↶ 撤销'),
      h('button', {
        key: 'ppt-redo',
        type: 'button',
        className: 'sw-mini',
        disabled: !historyMeta.canRedo || busy,
        title: '重做（Ctrl+Y / Ctrl+Shift+Z）',
        onClick: redoDeck,
      }, '↷ 重做'),
    ]
    : []

  const embeddedTopbar = h('div', { className: 'sw-ppt-topbar is-embedded' },
    h('div', { className: 'sw-ppt-topbar-l' },
      ...embeddedCreateControls,
      ...undoRedoControls,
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
    }, isTemplateMode ? 'PPT 模板' : ('PPT ' + (deck?.aspect ?? '16:9'))),
    deck != null
      ? h('input', {
        className: 'sw-input',
        style: { width: '210px', maxWidth: '22vw', fontSize: '13px', fontWeight: 600, padding: '4px 8px', height: '30px' },
        value: deck.title,
        placeholder: isTemplateMode ? 'PPT 模板名称' : '汇报材料名称',
        onInput: (e: { target: { value: string } }) => updateDeck((cur) => ({ ...cur, title: e.target.value }), { coalesceKey: 'text:deck-title' }),
      })
      : h('span', { style: { fontSize: '13px', fontWeight: 600, color: '#0f172a' } }, '加载中…'),
    dirty
      ? h('span', { style: { fontSize: '11.5px', color: '#d97706', flexShrink: 0 } }, '未保存')
      : null,
    h('span', { style: { flex: 1, minWidth: '8px' } }),
    ...undoRedoControls,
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

  const shellChildren: unknown[] = renderPptShellChildren({ activeAutoScale, activeEffScale, activeSlide, activeSlideIndex, addSlide, allThemes, applyCanvasFit, busy, canvasFit, canvasZoom, chapterImgCounts, confirmDeleteSlideId, contCardElsRef, contScrollRef, contentLogoInputRef, coverLogoInputRef, curLayoutMeta, curTheme, customThemes, deck, delConfirmOpen, delThemeTarget, deleteSlide, deleting, diagramLayouts, doApplyPlanDrafts, doDeleteCustomTheme, doGenerateSingle, doRunPlanChapters, doSaveCustomTheme, embeddedTopbar, endingLogoInputRef, err, formVars, generatingSlideId, goToSlideIndex, handleContinuousScroll, handlePickThemeLogo, handleSingleStageWheel, isCurrentStale, isEmbedded, isMobile, isTemplateMode, layoutMenuOpen, layoutPopRef, listDrag, loading, mobileTab, navItemElsRef, navListRef, notesDragging, notesHeadRef, notesOpen, notesTextareaRef, openPlanModal, openThemeModal, planChapterGroups, planDensity, planDrafts, planErr, planIncludeDivider, planInsertPos, planLoading, planMeta, planModalOpen, planSearch, planStep, planSubmitting, planUnitIds, props, recentColors, renderRightInspector, resetActiveFontScale, resetNotesAutoHeight, resolveImageUrl, resolvedNotesH, selectSlideById, setConfirmDeleteSlideId, setDelConfirmOpen, setDelThemeTarget, setDeleting, setLayoutMenuOpen, setMobileTab, setNotesOpen, setPlanDensity, setPlanDrafts, setPlanErr, setPlanIncludeDivider, setPlanInsertPos, setPlanModalOpen, setPlanSearch, setPlanStep, setPlanUnitIds, setThemeAccent, setThemeClearContentLogo, setThemeClearCoverLogo, setThemeClearEndingLogo, setThemeContentLogoAlign, setThemeContentLogoDataUrl, setThemeContentLogoFileName, setThemeCoverLogoDataUrl, setThemeCoverLogoFileName, setThemeCoverStyle, setThemeEndingLogoDataUrl, setThemeEndingLogoFileName, setThemeEndingSameAsCover, setThemeErr, setThemeModalOpen, setThemeName, setThemePrimary, setViewMode, singleStageRef, slideDisplayW, stageColRef, staleSet, standaloneTopbar, startNotesDrag, startSlideDrag, stepActiveFontScale, stepCanvasZoom, suppressNavClickUntilRef, switchLayout, themeAccent, themeAccentDirtyRef, themeAccentPickerRef, themeBusy, themeClearContentLogo, themeClearCoverLogo, themeClearEndingLogo, themeContentLogoAlign, themeContentLogoDataUrl, themeCoverLogoDataUrl, themeCoverStyle, themeEditId, themeEndingLogoDataUrl, themeEndingSameAsCover, themeErr, themeExistingContentLogoUrl, themeExistingCoverLogoUrl, themeExistingEndingLogoUrl, themeModalOpen, themeName, themePrimary, themePrimaryDirtyRef, themePrimaryPickerRef, togglePlanGroup, togglePlanUnit, updateActiveSlide, updateDeck, viewMode, visualLayouts, zoomPct })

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
