/**
 * 全站唯一单节点正文编辑弹窗（节点信息页「编辑」、合稿全文预览「编辑本节」、版本对比「编辑」共用）。
 *
 * 支持：
 *  - 与全局预览一致的 `[浏览 | 编辑]` 双态分段切换（默认 `'edit'` 渲染直编；切至 `'view'` 看纯净渲染成品）；
 *  - 撤销/重做栈（Ctrl+Z / Ctrl+Y / Ctrl+Shift+Z）；
 *  - 页内查找与替换（Ctrl+F / Ctrl+H / Enter / Shift+Enter，直接在渲染态内高亮定位，不切源码）；
 *  - Ctrl+S 保存与未保存关闭守卫；
 *  - 可视化表格编辑（复用 mdtable.ts + MdTableModal）、本地插图（POST /unit/editor-image）与 SVG 编辑器；
 *  - 两种数据接入：直接传入 initialText（零等待）或 autoLoad: true（GET /artifact?...&full=1，含截断校验）。
 */
import { createElement as h, useEffect, useMemo, useRef, useState } from 'react'
import { normalizeDocOrientation, normalizeDocPaperSize, resolvePaperSizePx } from '../doc-metrics.js'
import type { DocFormatRecord } from '../formatlib.js'
import { stripLeadingHeadingNumber } from '../headingnum.js'
import { matchStandalonePageRule } from '../imagepagerule.js'
import { API, apiGet, apiPost } from './http.js'
import { FORMAT_CHANGED_EVENT, headingPrefixOf, loadEffectiveFormat } from './doc-render.js'
import { ArtPreview, type HighlightSpec } from './mdview.js'
import { createEmptyMdTable, serializeMdTable, type MdTable } from './mdtable.js'
import { RenderedBlockEditor, insertBlockAfter, replaceBlockSlice, type BlockImageUploadTarget, type EditableBlock } from './blockeditor.js'
import { headingStyleOf } from './blockeditor-inline.js'
import { parseEditableBlocks, splitEditableBlocksIntoSheets, type SheetSeg } from './blockparse.js'
import { applyTableEditToNodeMd } from './preview-block-lookup.js'
import { HScrollBar, InfoHelpButton, MdTableModal, Sheet, UiIcon, useMobileNarrow } from './ui-shared.js'
import { FloatingHoverPill } from './split-modal-shell.js'
import { UiButton, UiSegmented } from './ui-primitives.js'
import { findAllMatchOffsets, replaceAllLiteral } from './search-modal.js'
import { SvgEditorModal } from './svg-editor.js'
import { VersionNoteModal } from './version-note.js'
import { KnowledgeInsertModal } from './knowledge-project-modals.js'
import { isModKey, shortcutKeyOf } from './editor-shortcuts.js'
import { UnifiedDocRibbon, UnifiedPaperZoomBar, a4PaperClassName, usePaperWheelZoom } from './unified-doc-shell.js'
import type { AiBlockChapterOption } from './ai-block-popover.js'
import { resolveExternalArtifactSync } from './preview-draft-reconcile.js'
import { getMobileKeyboardSnapshot, nudgeMobileKeyboardAlignment, subscribeMobileKeyboard } from './mobile-keyboard-guard.js'

export type ArtifactEditViewMode = 'view' | 'edit'

export const ARTEDIT_FULLSCREEN_KEY = 'sw-artedit-fullscreen'

export function readArtEditFullscreenPref(
  storage?: { getItem(key: string): string | null } | null,
): boolean {
  try {
    const st = storage !== undefined ? storage : (typeof localStorage !== 'undefined' ? localStorage : null)
    return st?.getItem(ARTEDIT_FULLSCREEN_KEY) === '1'
  } catch {
    return false
  }
}

export function writeArtEditFullscreenPref(
  on: boolean,
  storage?: { setItem(key: string, value: string): void } | null,
): void {
  try {
    const st = storage !== undefined ? storage : (typeof localStorage !== 'undefined' ? localStorage : null)
    st?.setItem(ARTEDIT_FULLSCREEN_KEY, on ? '1' : '0')
  } catch {
    /* 隐私模式忽略 */
  }
}

/** 与合稿预览（assemblepreview.ts）一致的 cm → px 换算比例（96dpi 下 1cm ≈ 37.795px） */
const CM_PX = 37.795
const ART_ZOOM_STEPS = [0.5, 0.65, 0.75, 0.85, 1, 1.15, 1.25, 1.5]
const ART_ZOOM_MIN = 0.5
const ART_ZOOM_MAX = 1.5

function clampArtZoom(z: number): number {
  if (!Number.isFinite(z)) return 1
  return Math.max(ART_ZOOM_MIN, Math.min(ART_ZOOM_MAX, Math.round(z * 100) / 100))
}

function computeSectionHeadingPrefix(fmt: DocFormatRecord | null, level: number, rawNum: string): string {
  const numStr = rawNum.trim()
  if (numStr === '') return ''
  if (fmt?.headingNumbering === 'none') return ''
  if (fmt?.headingNumbering != null && /^\d+(?:\.\d+)*$/.test(numStr)) {
    const parts = numStr.split('.').map((x) => Math.max(1, Number(x) || 1))
    return headingPrefixOf(fmt.headingNumbering, Math.max(1, Math.min(9, level)), parts)
  }
  return numStr + ' '
}

/**
 * 拼装「编辑节点内容」弹窗桌面端标题下方副信息行：`1.1.2 建设目标 · v2 · 904 字`。
 * 自动去除标题中重复的章节号前缀，无编号或无版本时自动省略对应分段。
 */
export function formatArtEditDesktopSubMeta(opts: {
  headingNum?: string
  nodeTitle?: string
  sub?: string
  charCount: number
}): string {
  const rawSub = (opts.sub ?? '').trim()
  const subParts = rawSub !== ''
    ? rawSub.split('·').map((s) => s.trim()).filter((s) => s !== '')
    : []
  const rawTitle = (opts.nodeTitle ?? '').trim() !== ''
    ? (opts.nodeTitle ?? '').trim()
    : (subParts[0] ?? '')
  const cleanTitle = stripLeadingHeadingNumber(rawTitle).trim()
  const num = (opts.headingNum ?? '').trim()
  const headPart = num !== ''
    ? (cleanTitle !== '' ? num + ' ' + cleanTitle : num)
    : cleanTitle
  const extraParts = subParts.slice(1)
  const segments: string[] = []
  if (headPart !== '') segments.push(headPart)
  for (const ep of extraParts) segments.push(ep)
  segments.push(String(Math.max(0, Math.floor(opts.charCount))) + ' 字')
  return segments.join(' · ')
}

export interface ArtifactEditModalProps {
  dir: string
  nodeId: string
  title: string
  sub?: string
  /** 可选：当前节点的真实章节编号（如 "3.2.1"，优先级高于 chapterNum） */
  headingNum?: string
  /** 可选：当前节点的标题层级 1..9（缺省由 GET /artifact 或 headingNum 段数推断） */
  headingLevel?: number
  /** 可选：当前节点标题原文（用于首张 A4 纸顶节标题头展示与原地改名） */
  nodeTitle?: string
  /** 可选：原地修改节点标题成功后的回调（用于父组件同步刷新树与详情栏） */
  onNodeTitleSaved?: (nextTitle: string) => void
  /** 可选：当前节点的真实章节编号（如 "3.2.1"，缺省由 GET /artifact 元数据补充） */
  chapterNum?: string
  /** 可选：当前节点所在顶层章内在它之前的图数量偏移（缺省由 GET /artifact 元数据补充） */
  figureOffset?: number
  /** 可选：当前节点所在顶层章内在它之前的表数量偏移（缺省由 GET /artifact 元数据补充） */
  tableOffset?: number
  /** 可选：图表编号模式（'seq' 全文顺序编号；其余按章编号，缺省由 GET /artifact 元数据补充） */
  captionNumbering?: 'seq' | 'chapter' | 'field'
  /** 方式 1：直接传入已有正文（零等待） */
  initialText?: string
  /** 可选：与 initialText 对应的磁盘基线 SHA-1（未传时不强传 expectedSha1 以保兼容） */
  initialSha1?: string
  /** 可选：脏检测基线文本（未传时默认等于 initialText） */
  initialOrig?: string
  /** 方式 2：弹窗自行 GET /artifact?dialog=...&unit=...&full=1 加载完整正文（带截断校验） */
  autoLoad?: boolean
  /** 默认视图模式（未传时默认为 'edit' 渲染直编） */
  defaultView?: ArtifactEditViewMode
  /** 初始搜索/拖选词（非空时自动定位高亮） */
  initialQuery?: string
  initialCaseSensitive?: boolean
  initialOccurrence?: number
  /** 保存按钮文案 */
  saveLabel?: string
  /** 底部左侧提示文案 */
  footerHint?: string
  /** 保存成功后的 toast 文案 */
  savedToastText?: (res: { unchanged?: boolean; n?: number }) => string
  /** 弹层壳样式：默认 'sheet'（Sheet 壳）；'preview' 用于顶层遮罩（如合稿预览 / 版本对比） */
  variant?: 'sheet' | 'preview'
  /** 外部媒体修订号（图片上传后同步刷新预览） */
  mediaRev?: number
  onMediaRevChange?: () => void
  onPreviewImage?: (src: string) => void
  onBackfill?: (rel: string, file: File | null) => void
  toast: (s: string) => void
  /** 保存成功回调（带最新正文与新版本号，供版本对比等调用方刷新） */
  onSavedResult?: (res: { text: string; n?: number; unchanged?: boolean }) => void
  onSaved: () => void
  onClose: () => void
}

export function ArtifactEditModal(props: ArtifactEditModalProps): unknown {
  const autoLoad = props.autoLoad === true
  const initText = props.initialText ?? ''
  const [loading, setLoading] = useState(autoLoad)
  const [loadErr, setLoadErr] = useState('')
  const [truncated, setTruncated] = useState(false)

  const resolvedDefaultView: ArtifactEditViewMode = props.defaultView === 'view' ? 'view' : 'edit'
  const isMobile = useMobileNarrow(768)
  const [fullscreen, setFullscreen] = useState<boolean>(() => readArtEditFullscreenPref())
  useEffect(() => { writeArtEditFullscreenPref(fullscreen) }, [fullscreen])
  const isFullscreen = !isMobile && fullscreen
  const [vvRect, setVvRect] = useState<{ h: number; top: number; kbOpen: boolean } | null>(null)
  useEffect(() => {
    if (typeof window === 'undefined') return
    const applySnap = (snap: { open: boolean; vvHeight: number; vvTop: number }): void => {
      const rawH = snap.vvHeight > 0 ? snap.vvHeight : (window.visualViewport?.height ?? window.innerHeight)
      const h = Math.max(220, Math.round(rawH))
      const top = Math.max(0, Math.round(snap.vvTop))
      const kbOpen = snap.open
      setVvRect((prev) => (prev != null && prev.h === h && prev.top === top && prev.kbOpen === kbOpen ? prev : { h, top, kbOpen }))
      if (kbOpen) nudgeMobileKeyboardAlignment()
    }
    applySnap(getMobileKeyboardSnapshot())
    return subscribeMobileKeyboard((snap) => applySnap(snap))
  }, [])
  const vvKbOpen = vvRect?.kbOpen === true
  const vvWrapStyle: Record<string, string> | undefined = (isMobile || vvKbOpen) && vvRect != null
    ? { '--sw-vv-h': String(vvRect.h) + 'px', '--sw-vv-top': String(vvRect.top) + 'px' }
    : undefined
  const [draft, setDraft] = useState(() => (autoLoad ? '' : initText))
  const [editOrig, setEditOrig] = useState(() => (autoLoad ? '' : (props.initialOrig ?? initText)))
  const [editView, setEditView] = useState<ArtifactEditViewMode>(() => resolvedDefaultView)

  const [saveBusy, setSaveBusy] = useState(false)
  const [saveErr, setSaveErr] = useState('')
  const [conflictState, setConflictState] = useState<{ message: string; note: string; currentSha1?: string } | null>(null)
  const [reloadBusy, setReloadBusy] = useState(false)
  const [askCancel, setAskCancel] = useState(false)
  const [noteModalOpen, setNoteModalOpen] = useState(false)

  const initQ = (props.initialQuery ?? '').trim()
  const initCs = props.initialCaseSensitive === true
  const [blockFocusSeq, setBlockFocusSeq] = useState<number>(() => (!autoLoad && initQ !== '' ? 1 : 0))
  const [editFindOpen, setEditFindOpen] = useState(() => !autoLoad && initQ !== '')
  const [editFindRepOpen, setEditFindRepOpen] = useState(false)
  const [editFindQ, setEditFindQ] = useState(() => (!autoLoad ? initQ : ''))
  const [editRepText, setEditRepText] = useState('')
  const [editFindCase, setEditFindCase] = useState(initCs)
  const [editFindIdx, setEditFindIdx] = useState(() => {
    if (autoLoad || initQ === '') return 0
    const hits = findAllMatchOffsets(initText, initQ, initCs)
    const want = props.initialOccurrence ?? 0
    return want >= 0 && want < hits.length ? want : 0
  })

  const [docFormat, setDocFormat] = useState<DocFormatRecord | null>(null)
  const [chapters, setChapters] = useState<AiBlockChapterOption[]>([])
  const [loadedCapMeta, setLoadedCapMeta] = useState<{
    headingNum?: string
    headingLevel?: number
    nodeTitle?: string
    figureOffset?: number
    tableOffset?: number
    captionNumbering?: 'seq' | 'chapter' | 'field'
  } | null>(null)
  const normalizeCleanTitle = (raw: string): string => {
    const trimmed = raw.trim()
    if (trimmed === '') return ''
    return stripLeadingHeadingNumber(trimmed).trim() || trimmed
  }
  const fallbackTitleFromSub = useMemo(() => {
    const rawSub = (props.sub ?? '').trim()
    if (rawSub === '') return ''
    return (rawSub.split('·')[0] ?? '').trim()
  }, [props.sub])
  const serverRawNodeTitle = (props.nodeTitle ?? '').trim() !== ''
    ? props.nodeTitle!.trim()
    : ((loadedCapMeta?.nodeTitle ?? '').trim() !== '' ? loadedCapMeta!.nodeTitle!.trim() : fallbackTitleFromSub)
  const serverCleanNodeTitle = normalizeCleanTitle(serverRawNodeTitle)
  const [origNodeTitle, setOrigNodeTitle] = useState<string>(() => serverCleanNodeTitle)
  const [draftNodeTitle, setDraftNodeTitle] = useState<string>(() => serverCleanNodeTitle)
  const origNodeTitleRef = useRef<string>(origNodeTitle)
  origNodeTitleRef.current = origNodeTitle
  const draftNodeTitleRef = useRef<string>(draftNodeTitle)
  draftNodeTitleRef.current = draftNodeTitle
  const [editingTitle, setEditingTitle] = useState<{ origTitle: string; draft: string } | null>(null)
  const editingTitleRef = useRef<{ origTitle: string; draft: string } | null>(editingTitle)
  editingTitleRef.current = editingTitle
  const titleInputRef = useRef<HTMLInputElement | null>(null)
  const [paperZoom, setPaperZoom] = useState<number>(1)
  const [fitWidthMode, setFitWidthMode] = useState<boolean>(false)
  const canvasRef = useRef<HTMLDivElement | null>(null)
  const [imgBusy, setImgBusy] = useState(false)
  const [localMediaRev, setLocalMediaRev] = useState(0)
  const mediaRev = (props.mediaRev ?? 0) + localMediaRev
  const [svgEditRel, setSvgEditRel] = useState('')
  const [kbInsertOpen, setKbInsertOpen] = useState(false)
  const [tableModal, setTableModal] = useState<{
    initial: MdTable
    range: { start: number; end: number } | null
    blockIdx?: number
    insertAfterBlock?: EditableBlock | null
  } | null>(null)
  const [, setHistTick] = useState(0)

  const workRef = useRef<HTMLDivElement | null>(null)
  const editFindInRef = useRef<HTMLInputElement | null>(null)
  const editRepInRef = useRef<HTMLInputElement | null>(null)
  const undoStackRef = useRef<Array<{ md: string; title: string }>>([])
  const redoStackRef = useRef<Array<{ md: string; title: string }>>([])
  const lastTypingUndoRef = useRef<{ at: number; title: string } | null>(null)
  const draftRef = useRef<string>(draft)
  draftRef.current = draft
  const baseSha1Ref = useRef<string | undefined>(autoLoad ? undefined : props.initialSha1)
  const editorFlushRef = useRef<(() => void) | null>(null)

  // 加载当前项目生效格式库记录，并监听格式变更广播实时同步
  useEffect(() => {
    let alive = true
    if (props.dir === '') {
      setDocFormat(null)
      return () => { alive = false }
    }
    void loadEffectiveFormat(props.dir).then((f) => { if (alive) setDocFormat(f) })
    const onChanged = (): void => {
      void loadEffectiveFormat(props.dir, true).then((f) => { if (alive) setDocFormat(f) })
    }
    if (typeof window !== 'undefined') window.addEventListener(FORMAT_CHANGED_EVENT, onChanged)
    void apiGet<{ ok?: boolean; chapters?: AiBlockChapterOption[] }>(
      API + '/deliverables?project=' + encodeURIComponent(props.dir),
    ).then((j) => {
      if (alive && j.ok === true && Array.isArray(j.chapters)) setChapters(j.chapters)
    }).catch(() => { /* ignore */ })
    return () => {
      alive = false
      if (typeof window !== 'undefined') window.removeEventListener(FORMAT_CHANGED_EVENT, onChanged)
    }
  }, [props.dir])

  // 按 docFormat.page.margins（默认 2.54 / 2.54 / 3.17 / 3.17 cm）计算真实 A4 纸面内边距
  const padStyle = useMemo<Record<string, string | number>>(() => {
    const m = docFormat?.page?.margins
    const mTop = Math.round((m?.top ?? 2.54) * CM_PX)
    const mBot = Math.round((m?.bottom ?? 2.54) * CM_PX)
    const mLeft = Math.round((m?.left ?? 3.17) * CM_PX)
    const mRight = Math.round((m?.right ?? 3.17) * CM_PX)
    return { padding: `${mTop}px ${mRight}px ${mBot}px ${mLeft}px` }
  }, [docFormat])

  // 方式 2：autoLoad 时通过 GET /artifact?...&full=1 加载完整正文并校验截断
  useEffect(() => {
    if (!autoLoad) return
    let alive = true
    setLoading(true)
    setLoadErr('')
    setTruncated(false)
    setConflictState(null)
    void apiGet<{
      ok?: boolean
      text?: string
      sha1?: string
      truncated?: boolean
      error?: string
      headingNum?: string
      headingLevel?: number
      nodeTitle?: string
      chapterFigureOffset?: number
      chapterTableOffset?: number
      captionNumbering?: 'seq' | 'chapter' | 'field'
    }>(
      API + '/artifact?dialog=' + encodeURIComponent(props.dir) + '&unit=' + encodeURIComponent(props.nodeId) + '&full=1',
    )
      .then((j) => {
        if (!alive) return
        if (j.headingNum != null || j.headingLevel != null || j.nodeTitle != null || j.chapterFigureOffset != null || j.chapterTableOffset != null || j.captionNumbering != null) {
          setLoadedCapMeta({
            ...(typeof j.headingNum === 'string' && j.headingNum !== '' ? { headingNum: j.headingNum } : {}),
            ...(typeof j.headingLevel === 'number' && Number.isFinite(j.headingLevel) ? { headingLevel: Math.max(1, Math.min(9, Math.floor(j.headingLevel))) } : {}),
            ...(typeof j.nodeTitle === 'string' && j.nodeTitle.trim() !== '' ? { nodeTitle: j.nodeTitle.trim() } : {}),
            ...(typeof j.chapterFigureOffset === 'number' && Number.isFinite(j.chapterFigureOffset) ? { figureOffset: Math.max(0, Math.floor(j.chapterFigureOffset)) } : {}),
            ...(typeof j.chapterTableOffset === 'number' && Number.isFinite(j.chapterTableOffset) ? { tableOffset: Math.max(0, Math.floor(j.chapterTableOffset)) } : {}),
            ...(j.captionNumbering === 'seq' || j.captionNumbering === 'chapter' || j.captionNumbering === 'field' ? { captionNumbering: j.captionNumbering } : {}),
          })
        }
        if (j.ok !== true || typeof j.text !== 'string') {
          setLoadErr(String(j.error ?? '读不到该节正文'))
          return
        }
        if (j.truncated === true) {
          setTruncated(true)
          setLoadErr('该节正文体积过大已被截断，为防止覆盖丢失，禁止在预览弹窗中直接保存，请跳转节点或在原文件编辑。')
          return
        }
        const loadedText = j.text
        baseSha1Ref.current = typeof j.sha1 === 'string' ? j.sha1 : ''
        draftRef.current = loadedText
        setDraft(loadedText)
        setEditOrig(loadedText)
        if (typeof j.nodeTitle === 'string' && j.nodeTitle.trim() !== '') {
          const cleanT = normalizeCleanTitle(j.nodeTitle)
          origNodeTitleRef.current = cleanT
          draftNodeTitleRef.current = cleanT
          setOrigNodeTitle(cleanT)
          setDraftNodeTitle(cleanT)
        }
        editingTitleRef.current = null
        setEditingTitle(null)
        undoStackRef.current = []
        redoStackRef.current = []
        lastTypingUndoRef.current = null
        const q = (props.initialQuery ?? '').trim()
        if (q !== '') {
          setBlockFocusSeq((n) => n + 1)
          setEditFindQ(q)
          setEditFindOpen(true)
          const hits = findAllMatchOffsets(loadedText, q, props.initialCaseSensitive === true)
          if (hits.length > 0) {
            const want = props.initialOccurrence ?? 0
            setEditFindIdx(want >= 0 && want < hits.length ? want : 0)
          }
        }
      })
      .catch((e: unknown) => {
        if (alive) setLoadErr(e instanceof Error ? e.message : String(e))
      })
      .finally(() => {
        if (alive) setLoading(false)
      })
    return () => { alive = false }
  }, [autoLoad, props.dir, props.nodeId])

  // 方式 1（直传 initialText）且未显式提供偏移元数据时，轻量拉取一次本节真实章节号与同章前序图表计数
  useEffect(() => {
    if (autoLoad) return
    if (props.dir === '' || props.nodeId === '') return
    const hasHeading = ((props.headingNum ?? props.chapterNum ?? '').trim() !== '')
    const hasTitle = (props.nodeTitle ?? '').trim() !== ''
    if (props.figureOffset != null && props.tableOffset != null && hasHeading && hasTitle && props.headingLevel != null) return
    let alive = true
    void apiGet<{
      ok?: boolean
      headingNum?: string
      headingLevel?: number
      nodeTitle?: string
      chapterFigureOffset?: number
      chapterTableOffset?: number
      captionNumbering?: 'seq' | 'chapter' | 'field'
    }>(
      API + '/artifact?dialog=' + encodeURIComponent(props.dir) + '&unit=' + encodeURIComponent(props.nodeId) + '&meta=1',
    )
      .then((j) => {
        if (!alive || j.ok !== true) return
        setLoadedCapMeta({
          ...(typeof j.headingNum === 'string' && j.headingNum !== '' ? { headingNum: j.headingNum } : {}),
          ...(typeof j.headingLevel === 'number' && Number.isFinite(j.headingLevel) ? { headingLevel: Math.max(1, Math.min(9, Math.floor(j.headingLevel))) } : {}),
          ...(typeof j.nodeTitle === 'string' && j.nodeTitle.trim() !== '' ? { nodeTitle: j.nodeTitle.trim() } : {}),
          ...(typeof j.chapterFigureOffset === 'number' && Number.isFinite(j.chapterFigureOffset) ? { figureOffset: Math.max(0, Math.floor(j.chapterFigureOffset)) } : {}),
          ...(typeof j.chapterTableOffset === 'number' && Number.isFinite(j.chapterTableOffset) ? { tableOffset: Math.max(0, Math.floor(j.chapterTableOffset)) } : {}),
          ...(j.captionNumbering === 'seq' || j.captionNumbering === 'chapter' || j.captionNumbering === 'field' ? { captionNumbering: j.captionNumbering } : {}),
        })
      })
      .catch(() => { /* 元数据缺失时安全降级 */ })
    return () => { alive = false }
  }, [autoLoad, props.dir, props.nodeId, props.headingNum, props.chapterNum, props.headingLevel, props.nodeTitle, props.figureOffset, props.tableOffset])

  const effectiveChapterNum = (props.headingNum ?? '').trim() !== ''
    ? props.headingNum
    : ((props.chapterNum ?? '').trim() !== '' ? props.chapterNum : loadedCapMeta?.headingNum)
  const effectiveFigureOffset = props.figureOffset ?? loadedCapMeta?.figureOffset ?? 0
  const effectiveTableOffset = props.tableOffset ?? loadedCapMeta?.tableOffset ?? 0
  const effectiveCaptionNumbering = props.captionNumbering ?? loadedCapMeta?.captionNumbering
  const effectiveHeadingLevel = props.headingLevel
    ?? loadedCapMeta?.headingLevel
    ?? ((effectiveChapterNum ?? '').trim() !== '' && /^\d+(?:\.\d+)*$/.test(String(effectiveChapterNum).trim())
      ? Math.max(1, Math.min(9, String(effectiveChapterNum).trim().split('.').length))
      : 1)
  useEffect(() => {
    if (saveBusy) return
    if (serverCleanNodeTitle === '') return
    if (draftNodeTitleRef.current === origNodeTitleRef.current && serverCleanNodeTitle !== origNodeTitleRef.current) {
      origNodeTitleRef.current = serverCleanNodeTitle
      draftNodeTitleRef.current = serverCleanNodeTitle
      setOrigNodeTitle(serverCleanNodeTitle)
      setDraftNodeTitle(serverCleanNodeTitle)
    }
  }, [serverCleanNodeTitle, saveBusy])
  const effectiveNodeTitle = draftNodeTitle !== '' ? draftNodeTitle : serverCleanNodeTitle

  const effPaperSize = normalizeDocPaperSize(docFormat?.page?.size)
  const effOrientation = normalizeDocOrientation(docFormat?.page?.orientation)

  const allSheetSegs = useMemo(() => {
    if (isMobile || editView === 'edit') return [] as SheetSeg<EditableBlock>[]
    const blocks = parseEditableBlocks(draft)
    const rules = docFormat?.image?.pageRules
    return splitEditableBlocksIntoSheets(blocks, {
      initialPaperSize: effPaperSize,
      initialOrientation: effOrientation,
      matchRule: (cap, p) => matchStandalonePageRule('image', cap, p, rules),
      matchTableRule: (cap) => matchStandalonePageRule('table', cap, undefined, rules),
      mapItem: (blk) => blk,
    })
  }, [isMobile, editView, draft, docFormat, effPaperSize, effOrientation])

  const estimateEditMaxSheetWidthPx = (md: string): number => {
    let maxW = resolvePaperSizePx(effPaperSize, effOrientation).widthPx
    const oriRe = /<!--\s*orientation\s*:\s*(portrait|landscape)(?:\s*;\s*size\s*=\s*(A3|A4))?\s*-->/gi
    let m: RegExpExecArray | null
    while ((m = oriRe.exec(md)) != null) {
      const o = normalizeDocOrientation(m[1])
      const s = m[2] != null ? normalizeDocPaperSize(m[2]) : effPaperSize
      const w = resolvePaperSizePx(s, o).widthPx
      if (w > maxW) maxW = w
    }
    const rules = docFormat?.image?.pageRules
    if (Array.isArray(rules) && rules.length > 0) {
      for (const rule of rules) {
        if (rule == null) continue
        const s = normalizeDocPaperSize(rule.size)
        const o = normalizeDocOrientation(rule.orientation)
        const w = resolvePaperSizePx(s, o).widthPx
        if (w > maxW) maxW = w
      }
    }
    return maxW
  }

  const viewSheets = useMemo(() => {
    if (isMobile || editView !== 'view') return [] as Array<{
      seg: SheetSeg<EditableBlock>
      md: string
      figOffset: number
      tblOffset: number
    }>
    let runningFig = effectiveFigureOffset
    let runningTbl = effectiveTableOffset
    return allSheetSegs.map((seg) => {
      const figOffset = runningFig
      const tblOffset = runningTbl
      for (const blk of seg.items) {
        if (blk.kind === 'caption') {
          if (blk.tag === '图') runningFig += 1
          else runningTbl += 1
        }
      }
      return {
        seg,
        md: seg.items.map((blk) => blk.raw).join('\n\n'),
        figOffset,
        tblOffset,
      }
    })
  }, [isMobile, editView, allSheetSegs, effectiveFigureOffset, effectiveTableOffset])

  const maxSheetWidthPx = useMemo(() => {
    let maxW = resolvePaperSizePx(effPaperSize, effOrientation).widthPx
    if (editView === 'edit') {
      const rules = docFormat?.image?.pageRules
      if (Array.isArray(rules) && rules.length > 0) {
        for (const rule of rules) {
          if (rule == null) continue
          const w = resolvePaperSizePx(normalizeDocPaperSize(rule.size), normalizeDocOrientation(rule.orientation)).widthPx
          if (w > maxW) maxW = w
        }
      }
      return maxW
    }
    for (const seg of allSheetSegs) {
      const w = resolvePaperSizePx(seg.paperSize, seg.orientation).widthPx
      if (w > maxW) maxW = w
    }
    return maxW
  }, [editView, allSheetSegs, docFormat?.image?.pageRules, effPaperSize, effOrientation])

  const computeFitWidthZoom = (): number => {
    const el = canvasRef.current
    const availW = el != null && el.clientWidth > 120 ? el.clientWidth - 48 : 820
    let targetMaxW = maxSheetWidthPx
    if (allSheetSegs.length === 0) {
      let domMaxW = 0
      if (el != null && typeof el.querySelectorAll === 'function') {
        const sheets = el.querySelectorAll('.sw-be-sheet')
        for (let i = 0; i < sheets.length; i += 1) {
          const sw = (sheets[i] as HTMLElement).offsetWidth
          if (Number.isFinite(sw) && sw > domMaxW) domMaxW = sw
        }
      }
      if (domMaxW > 120) {
        targetMaxW = domMaxW
      } else if (editView === 'edit') {
        targetMaxW = estimateEditMaxSheetWidthPx(draftRef.current)
      }
    }
    return clampArtZoom(availW / targetMaxW)
  }

  useEffect(() => {
    if (!fitWidthMode || isMobile || typeof window === 'undefined') return
    const sync = (): void => setPaperZoom(computeFitWidthZoom())
    sync()
    window.addEventListener('resize', sync)
    return () => { window.removeEventListener('resize', sync) }
  }, [fitWidthMode, isMobile, isFullscreen, maxSheetWidthPx])

  // Ctrl + 鼠标滚轮平滑缩放 A4 纸面（桌面端，复用全局统一 Hook）
  usePaperWheelZoom(canvasRef, {
    enabled: !isMobile,
    onZoomDelta: (delta) => {
      setFitWidthMode(false)
      setPaperZoom((z) => clampArtZoom(z + delta))
    },
    deps: [loading, editView],
  })

  // 方式 1（!autoLoad）：用户尚未手改时，若外部 initialText / initialSha1 因助手落盘刷新则静默同步；
  // 若用户已有未保存手改，保留草稿与原 baseSha1Ref.current，由保存时触发 409 ARTIFACT_CONFLICT 冲突栏。
  useEffect(() => {
    if (autoLoad) return
    editorFlushRef.current?.()
    const res = resolveExternalArtifactSync({
      draft: draftRef.current,
      orig: editOrig,
      baseSha1: baseSha1Ref.current,
      saveBusy,
      nextInitialText: props.initialText,
      nextInitialOrig: props.initialOrig,
      nextInitialSha1: props.initialSha1,
    })
    if (!res.shouldSync) return
    baseSha1Ref.current = res.nextBaseSha1
    if (res.nextDraft !== draftRef.current || res.nextOrig !== editOrig) {
      draftRef.current = res.nextDraft
      setDraft(res.nextDraft)
      setEditOrig(res.nextOrig)
    }
  }, [autoLoad, saveBusy, props.initialText, props.initialOrig, props.initialSha1, editOrig])

  const editMatches = useMemo(
    () => (editFindOpen && editFindQ !== '' ? findAllMatchOffsets(draft, editFindQ, editFindCase) : []),
    [editFindOpen, editFindQ, editFindCase, draft],
  )
  const editSafeIdx = editMatches.length > 0 ? Math.min(Math.max(0, editFindIdx), editMatches.length - 1) : 0
  const activeHlSpec: HighlightSpec | null = editFindOpen && editFindQ !== ''
    ? { query: editFindQ, caseSensitive: editFindCase, activeIndex: editSafeIdx }
    : null

  // 查找词或命中索引变化时，直接在渲染画布中滚动定位当前高亮项（不切换视图模式）
  useEffect(() => {
    if (activeHlSpec == null || loading) return
    const scrollCur = (): void => {
      const box = workRef.current
      if (box == null) return
      const cur = box.querySelector('mark.sw-hit.cur') as HTMLElement | null
      if (cur != null && typeof cur.scrollIntoView === 'function') {
        cur.scrollIntoView({ behavior: 'smooth', block: 'center' })
      }
    }
    if (typeof requestAnimationFrame === 'function') {
      const raf = requestAnimationFrame(scrollCur)
      return () => { if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(raf) }
    }
    scrollCur()
  }, [activeHlSpec?.query, activeHlSpec?.caseSensitive, activeHlSpec?.activeIndex, editView, loading, draft])

  const jumpEditMatch = (delta: number): void => {
    editorFlushRef.current?.()
    const curDraft = draftRef.current
    const matches = findAllMatchOffsets(curDraft, editFindQ, editFindCase)
    if (matches.length === 0) return
    const baseIdx = Math.min(Math.max(0, editFindIdx), matches.length - 1)
    const nextIdx = ((baseIdx + delta) % matches.length + matches.length) % matches.length
    setEditFindIdx(nextIdx)
  }

  const pushUndoSnapshot = (snap: { md: string; title: string }): void => {
    const stack = undoStackRef.current
    const top = stack[stack.length - 1]
    if (top != null && top.md === snap.md && top.title === snap.title) return
    stack.push(snap)
    if (stack.length > 80) stack.shift()
    redoStackRef.current = []
    setHistTick((t) => t + 1)
  }

  const commitNodeTitleEdit = (cur: { origTitle: string; draft: string } | null = editingTitleRef.current): boolean => {
    if (cur == null) return false
    editingTitleRef.current = null
    setEditingTitle(null)
    if (cur.draft === cur.origTitle) return false
    const nextTitle = normalizeCleanTitle(cur.draft)
    if (nextTitle === '') return false
    const curNodeTitle = draftNodeTitleRef.current
    if (nextTitle === curNodeTitle) return false
    pushUndoSnapshot({ md: draftRef.current, title: curNodeTitle })
    lastTypingUndoRef.current = null
    draftNodeTitleRef.current = nextTitle
    setDraftNodeTitle(nextTitle)
    setSaveErr('')
    return true
  }

  const flushEditingTitleSync = (): boolean => commitNodeTitleEdit(editingTitleRef.current)

  const applyDraftEdit = (nextText: string, opts?: { structural?: boolean }): void => {
    const cur = draftRef.current
    if (nextText === cur) return
    const now = Date.now()
    const curTitle = draftNodeTitleRef.current
    const prev = lastTypingUndoRef.current
    const canCoalesce = opts?.structural !== true
      && prev != null
      && undoStackRef.current.length > 0
      && (now - prev.at) <= 600
      && prev.title === curTitle
      && Math.abs(nextText.length - cur.length) <= 64
    if (canCoalesce) {
      if (redoStackRef.current.length > 0) {
        redoStackRef.current = []
        setHistTick((t) => t + 1)
      }
      lastTypingUndoRef.current = { at: now, title: curTitle }
    } else {
      pushUndoSnapshot({ md: cur, title: curTitle })
      lastTypingUndoRef.current = opts?.structural === true ? null : { at: now, title: curTitle }
    }
    draftRef.current = nextText
    setDraft(nextText)
  }

  const undoEdit = (): void => {
    editorFlushRef.current?.()
    flushEditingTitleSync()
    lastTypingUndoRef.current = null
    const stack = undoStackRef.current
    if (stack.length === 0) return
    const prev = stack.pop()!
    redoStackRef.current.push({ md: draftRef.current, title: draftNodeTitleRef.current })
    draftRef.current = prev.md
    setDraft(prev.md)
    draftNodeTitleRef.current = prev.title
    setDraftNodeTitle(prev.title)
    setHistTick((t) => t + 1)
  }

  const redoEdit = (): void => {
    editorFlushRef.current?.()
    flushEditingTitleSync()
    lastTypingUndoRef.current = null
    const stack = redoStackRef.current
    if (stack.length === 0) return
    const next = stack.pop()!
    undoStackRef.current.push({ md: draftRef.current, title: draftNodeTitleRef.current })
    draftRef.current = next.md
    setDraft(next.md)
    draftNodeTitleRef.current = next.title
    setDraftNodeTitle(next.title)
    setHistTick((t) => t + 1)
  }

  const replaceEditCurrent = (): void => {
    if (editFindQ === '') return
    editorFlushRef.current?.()
    const curDraft = draftRef.current
    const matches = findAllMatchOffsets(curDraft, editFindQ, editFindCase)
    if (matches.length === 0) return
    const idx = Math.min(Math.max(0, editFindIdx), matches.length - 1)
    const [start, end] = matches[idx]
    const nextDraft = curDraft.slice(0, start) + editRepText + curDraft.slice(end)
    lastTypingUndoRef.current = null
    pushUndoSnapshot({ md: curDraft, title: draftNodeTitleRef.current })
    draftRef.current = nextDraft
    setDraft(nextDraft)
    const nextMatches = findAllMatchOffsets(nextDraft, editFindQ, editFindCase)
    if (nextMatches.length === 0) {
      setEditFindIdx(0)
      return
    }
    const afterPos = start + editRepText.length
    let nextIdx = nextMatches.findIndex(([s]) => s >= afterPos)
    if (nextIdx === -1) nextIdx = 0
    setEditFindIdx(nextIdx)
  }

  const replaceEditAll = (): void => {
    if (editFindQ === '') return
    editorFlushRef.current?.()
    const curDraft = draftRef.current
    const { next, count } = replaceAllLiteral(curDraft, editFindQ, editRepText, editFindCase)
    if (count === 0) return
    lastTypingUndoRef.current = null
    pushUndoSnapshot({ md: curDraft, title: draftNodeTitleRef.current })
    draftRef.current = next
    setDraft(next)
    setEditFindIdx(0)
    props.toast('本节已替换 ' + String(count) + ' 处（保存后生效）')
  }

  const applyTableModal = (tbl: MdTable): void => {
    const md = serializeMdTable(tbl)
    const cur = tableModal
    setTableModal(null)
    if (cur == null) return
    const latestMd = draftRef.current
    if (cur.range != null || cur.blockIdx != null) {
      const next = applyTableEditToNodeMd(latestMd, md, { blockIdx: cur.blockIdx, range: cur.range })
      applyDraftEdit(next, { structural: true })
      return
    }
    if (cur.insertAfterBlock !== undefined) {
      const next = insertBlockAfter(latestMd, cur.insertAfterBlock, md)
      applyDraftEdit(next, { structural: true })
    }
  }

  const uploadImageToServer = async (file: File): Promise<{ relPath: string; alt: string; markdown?: string; extractedCount?: number } | null> => {
    if (imgBusy) return null
    const isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name)
    const maxBytes = isPdf ? 30 * 1024 * 1024 : 10 * 1024 * 1024
    if (file.size > maxBytes) {
      props.toast(isPdf ? 'PDF 超过 30MB 上限，请压缩后再插入' : '图片超过 10MB 上限，请压缩后再插入')
      return null
    }
    setImgBusy(true)
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(String(reader.result ?? ''))
        reader.onerror = () => reject(new Error(isPdf ? '读取 PDF 文件失败' : '读取图片文件失败'))
        reader.readAsDataURL(file)
      })
      if (isPdf) {
        const j = await apiPost<{ ok?: boolean; relPaths?: string[]; markdown?: string; error?: string }>(API + '/unit/editor-pdf-images', {
          dialog: props.dir,
          data: dataUrl,
          name: file.name,
        })
        if (j.ok !== true || typeof j.markdown !== 'string' || j.markdown.trim() === '') {
          props.toast('提取 PDF 图片失败：' + String(j.error ?? '未知错误'))
          return null
        }
        setLocalMediaRev((x) => x + 1)
        props.onMediaRevChange?.()
        return {
          relPath: j.relPaths?.[0] ?? '',
          alt: '',
          markdown: j.markdown,
          extractedCount: Array.isArray(j.relPaths) ? j.relPaths.length : 1,
        }
      }
      const j = await apiPost<{ ok?: boolean; relPath?: string; error?: string }>(API + '/unit/editor-image', {
        dialog: props.dir,
        id: props.nodeId,
        data: dataUrl,
        name: file.name,
      })
      if (j.ok !== true || typeof j.relPath !== 'string' || j.relPath === '') {
        props.toast('插入图片失败：' + String(j.error ?? '未知错误'))
        return null
      }
      // 插入图片默认不自动把文件名（如 1.png / 剪贴板-xxx.png）或占位文案填进图注，需要图注时由用户手动填写
      const alt = ''
      setLocalMediaRev((x) => x + 1)
      props.onMediaRevChange?.()
      return { relPath: j.relPath, alt }
    } catch (e) {
      props.toast('插入图片失败：' + (e instanceof Error ? e.message : String(e)))
      return null
    } finally {
      setImgBusy(false)
    }
  }

  const uploadBlockImage = async (file: File, target: BlockImageUploadTarget): Promise<void> => {
    const res = await uploadImageToServer(file)
    if (res == null) return
    const latestMd = draftRef.current
    if (typeof res.markdown === 'string' && res.markdown.trim() !== '') {
      const nextMd = target.mode === 'replace'
        ? replaceBlockSlice(latestMd, target.block, res.markdown)
        : insertBlockAfter(latestMd, target.block, res.markdown)
      applyDraftEdit(nextMd, { structural: true })
      props.toast(`已从 PDF 提取并插入 ${res.extractedCount ?? 1} 张页面图片`)
      return
    }
    if (target.mode === 'replace') {
      const nextAlt = target.block.alt !== '' ? target.block.alt : res.alt
      const md = '![' + nextAlt + '](' + res.relPath + ')'
      applyDraftEdit(replaceBlockSlice(latestMd, target.block, md), { structural: true })
      props.toast('已替换图片：' + res.relPath)
      return
    }
    const md = '![' + res.alt + '](' + res.relPath + ')'
    applyDraftEdit(insertBlockAfter(latestMd, target.block, md), { structural: true })
    props.toast('已插入图片：' + res.relPath)
  }

  const requestClose = (): void => {
    if (saveBusy) return
    editorFlushRef.current?.()
    flushEditingTitleSync()
    if (askCancel) { setAskCancel(false); return }
    const dirtyBody = draftRef.current !== editOrig
    const dirtyTitle = props.nodeId !== '' && draftNodeTitleRef.current !== origNodeTitleRef.current
    if (dirtyBody || dirtyTitle) { setAskCancel(true); return }
    props.onClose()
  }

  const reloadLatestFromServer = async (): Promise<void> => {
    if (reloadBusy || saveBusy) return
    setReloadBusy(true)
    setSaveErr('')
    try {
      const j = await apiGet<{ ok?: boolean; text?: string; sha1?: string; truncated?: boolean; error?: string }>(
        API + '/artifact?dialog=' + encodeURIComponent(props.dir) + '&unit=' + encodeURIComponent(props.nodeId) + '&full=1',
      )
      if (j.ok !== true || typeof j.text !== 'string') {
        setSaveErr(String(j.error ?? '重新加载最新正文失败'))
        return
      }
      if (j.truncated === true) {
        setTruncated(true)
        setLoadErr('该节正文体积过大已被截断，为防止覆盖丢失，禁止在预览弹窗中直接保存，请跳转节点或在原文件编辑。')
        setConflictState(null)
        return
      }
      const loadedText = j.text
      baseSha1Ref.current = typeof j.sha1 === 'string' ? j.sha1 : ''
      draftRef.current = loadedText
      setDraft(loadedText)
      setEditOrig(loadedText)
      undoStackRef.current = []
      redoStackRef.current = []
      lastTypingUndoRef.current = null
      setHistTick((t) => t + 1)
      setConflictState(null)
      props.toast('已重新加载该节最新正文')
    } catch (e) {
      setSaveErr(e instanceof Error ? e.message : String(e))
    } finally {
      setReloadBusy(false)
    }
  }

  const saveNodeTitleToServer = async (nextTitle: string): Promise<boolean> => {
    try {
      const j = await apiPost<{ ok?: boolean; error?: string }>(API + '/unit/edit', {
        dialog: props.dir,
        id: props.nodeId,
        fields: { title: nextTitle },
        syncMergedParent: true,
      })
      if (j.ok !== true) {
        setSaveErr('修改标题失败：' + String(j.error ?? '未知错误'))
        return false
      }
      origNodeTitleRef.current = nextTitle
      setOrigNodeTitle(nextTitle)
      props.onNodeTitleSaved?.(nextTitle)
      return true
    } catch (e: unknown) {
      setSaveErr('修改标题失败：' + (e instanceof Error ? e.message : String(e)))
      return false
    }
  }

  const commitSaveContent = async (note: string, opts?: { forceOverwrite?: boolean }): Promise<boolean> => {
    if (saveBusy || loading || truncated || loadErr !== '') return false
    editorFlushRef.current?.()
    flushEditingTitleSync()
    const latestDraft = draftRef.current
    if (latestDraft.trim() === '') { setSaveErr('内容为空，不能保存（空白产物等于未产出）'); return false }
    setSaveBusy(true)
    setSaveErr('')
    try {
      const latestTitle = draftNodeTitleRef.current
      const titleDirty = props.nodeId !== '' && latestTitle !== origNodeTitleRef.current
      if (titleDirty) {
        const titleOk = await saveNodeTitleToServer(latestTitle)
        if (!titleOk) {
          setNoteModalOpen(false)
          return false
        }
      }
      const trimmedNote = note.trim()
      const expectedSha1 = baseSha1Ref.current
      const j = await apiPost<{
        ok?: boolean
        unchanged?: boolean
        n?: number
        sha1?: string
        code?: string
        currentSha1?: string
        error?: string
      }>(API + '/unit/artifact', {
        dialog: props.dir,
        id: props.nodeId,
        text: latestDraft,
        ...(trimmedNote !== '' ? { note: trimmedNote } : {}),
        ...(expectedSha1 !== undefined ? { expectedSha1 } : {}),
        ...(opts?.forceOverwrite === true ? { forceOverwrite: true } : {}),
      })
      if (j.ok !== true) {
        setNoteModalOpen(false)
        if (j.code === 'ARTIFACT_CONFLICT') {
          setConflictState({
            message: String(j.error ?? '该节内容已在外部更新，为防止覆盖最新内容已暂停保存'),
            note: trimmedNote,
            ...(typeof j.currentSha1 === 'string' ? { currentSha1: j.currentSha1 } : {}),
          })
          setSaveErr('')
          return false
        }
        setConflictState(null)
        setSaveErr(String(j.error ?? '保存失败'))
        return false
      }
      if (typeof j.sha1 === 'string') {
        baseSha1Ref.current = j.sha1
      }
      setConflictState(null)
      setEditOrig(latestDraft)
      undoStackRef.current = []
      redoStackRef.current = []
      lastTypingUndoRef.current = null
      setHistTick((t) => t + 1)
      setAskCancel(false)
      setNoteModalOpen(false)
      const msg = props.savedToastText != null
        ? props.savedToastText(j)
        : (j.unchanged === true
          ? (titleDirty ? '已更新标题' : '内容没有变化，未新建版本')
          : '已保存为 v' + String(j.n) + '（新版本，确认已取消）')
      props.toast(msg)
      props.onSavedResult?.({ text: latestDraft, n: j.n, unchanged: j.unchanged })
      props.onSaved()
      return true
    } catch (e) {
      setNoteModalOpen(false)
      setSaveErr(e instanceof Error ? e.message : String(e))
      return false
    } finally {
      setSaveBusy(false)
    }
  }

  const saveContent = (): void => {
    if (saveBusy || loading || truncated || loadErr !== '') return
    editorFlushRef.current?.()
    flushEditingTitleSync()
    const latestDraft = draftRef.current
    const latestTitle = draftNodeTitleRef.current
    const titleDirty = props.nodeId !== '' && latestTitle !== origNodeTitleRef.current
    const bodyDirty = latestDraft !== editOrig
    if (!bodyDirty && !titleDirty) {
      props.toast('内容没有变化，未新建版本')
      return
    }
    if (titleDirty && !bodyDirty) {
      setSaveBusy(true)
      setSaveErr('')
      setConflictState(null)
      void (async () => {
        try {
          const ok = await saveNodeTitleToServer(latestTitle)
          if (!ok) return
          undoStackRef.current = []
          redoStackRef.current = []
          lastTypingUndoRef.current = null
          setHistTick((t) => t + 1)
          setAskCancel(false)
          props.toast('已更新标题')
          props.onSaved()
        } finally {
          setSaveBusy(false)
        }
      })()
      return
    }
    if (latestDraft.trim() === '') { setSaveErr('内容为空，不能保存（空白产物等于未产出）'); return }
    setSaveErr('')
    setConflictState(null)
    setNoteModalOpen(true)
  }

  const handleEscape = (): void => {
    if (typeof document !== 'undefined' && document.querySelector('.sw-be-ctx') != null) return
    if (svgEditRel !== '') return
    if (noteModalOpen) { if (!saveBusy) setNoteModalOpen(false); return }
    if (editingTitleRef.current != null) {
      editingTitleRef.current = null
      setEditingTitle(null)
      return
    }
    if (tableModal != null) { setTableModal(null); return }
    if (editFindOpen) {
      setEditFindOpen(false)
      setEditFindRepOpen(false)
      return
    }
    if (isFullscreen) {
      setFullscreen(false)
      return
    }
    requestClose()
  }

  // 全局快捷键：Ctrl+F / Ctrl+H 直接在渲染态呼出查找/替换、Ctrl+S 保存、Ctrl+Z/Y 撤销重做；preview 模式下同步接管 Esc
  const keydownHandlerRef = useRef<(e: KeyboardEvent) => void>(() => {})
  keydownHandlerRef.current = (e: KeyboardEvent): void => {
    const targetEl = e.target as HTMLElement | null
    const inImPortal = targetEl != null && typeof targetEl.closest === 'function' && targetEl.closest('.sw-im-modal, .sw-im-portal, .sw-im-libpop, .sw-im-imgbox') != null
    if (inImPortal) return
    if (noteModalOpen || svgEditRel !== '') return
    const k = shortcutKeyOf(e)
    if (props.variant === 'preview' && k === 'escape') {
      if (e.defaultPrevented) return
      if (document.querySelector('.sw-be-ctx') != null) return
      e.preventDefault()
      e.stopPropagation()
      if (typeof e.stopImmediatePropagation === 'function') e.stopImmediatePropagation()
      handleEscape()
      return
    }
    if (!isModKey(e)) return
    if (!e.shiftKey && k === 's') {
      e.preventDefault()
      e.stopPropagation()
      editorFlushRef.current?.()
      saveContent()
      return
    }
    const tag = (targetEl?.tagName ?? '').toUpperCase()
    if (tag !== 'INPUT' && tag !== 'TEXTAREA' && tag !== 'SELECT' && tableModal == null) {
      if (!e.shiftKey && k === 'z') {
        e.preventDefault()
        e.stopPropagation()
        editorFlushRef.current?.()
        if (undoStackRef.current.length > 0) undoEdit()
        return
      }
      if ((k === 'y' && !e.shiftKey) || (e.shiftKey && k === 'z')) {
        e.preventDefault()
        e.stopPropagation()
        if (redoStackRef.current.length > 0) redoEdit()
        return
      }
    }
    if (!e.shiftKey && (k === 'f' || k === 'h')) {
      e.preventDefault()
      e.stopPropagation()
      let nextQ = editFindQ
      const sel = typeof window !== 'undefined' ? (window.getSelection?.()?.toString() ?? '').trim() : ''
      if (sel.length > 0 && sel.length <= 200 && !sel.includes('\n')) {
        nextQ = sel
        setEditFindQ(sel)
        setEditFindIdx(0)
      }
      if (k === 'h') {
        if (editView === 'view') setEditView('edit')
        setEditFindOpen(true)
        setEditFindRepOpen(true)
      } else {
        setEditFindOpen(true)
        setEditFindRepOpen(false)
      }
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(() => {
          if (k === 'h' && nextQ !== '' && editRepInRef.current != null) {
            editRepInRef.current.focus()
            editRepInRef.current.select()
          } else {
            editFindInRef.current?.focus()
            editFindInRef.current?.select()
          }
        })
      }
    }
  }
  useEffect(() => {
    if (typeof document === 'undefined') return
    const onKey = (e: KeyboardEvent): void => keydownHandlerRef.current(e)
    document.addEventListener('keydown', onKey, true)
    return () => { document.removeEventListener('keydown', onKey, true) }
  }, [])

  const toggleFindOnly = (): void => {
    if (editFindOpen && !editFindRepOpen) {
      setEditFindOpen(false)
      return
    }
    setEditFindOpen(true)
    setEditFindRepOpen(false)
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => { editFindInRef.current?.focus(); editFindInRef.current?.select() })
    }
  }

  const toggleReplacePanel = (): void => {
    if (editFindOpen && editFindRepOpen) {
      setEditFindOpen(false)
      setEditFindRepOpen(false)
      return
    }
    if (editView === 'view') setEditView('edit')
    setEditFindOpen(true)
    setEditFindRepOpen(true)
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => {
        if (editFindQ !== '' && editRepInRef.current != null) {
          editRepInRef.current.focus()
          editRepInRef.current.select()
        } else {
          editFindInRef.current?.focus()
          editFindInRef.current?.select()
        }
      })
    }
  }

  const helpBtnEl = h(InfoHelpButton, {
    title: '编辑与保存说明',
    items: [
      props.footerHint != null && props.footerHint.trim() !== ''
        ? props.footerHint.trim()
        : '保存将写回本节正文、归档新版本并取消确认状态；空白内容不可保存。',
      '快捷键：Ctrl+S 保存 · Ctrl+F 查找 · Ctrl+H 替换 · Ctrl+Z/Y 撤销与重做。',
    ],
  })

  const isTitleDirty = props.nodeId !== '' && draftNodeTitle !== origNodeTitle
  const isBodyDirty = draft !== editOrig
  const isDirty = isBodyDirty || isTitleDirty
  const canDiscard = isDirty || undoStackRef.current.length > 0 || redoStackRef.current.length > 0
  const saveBtnLabel = props.saveLabel ?? '保存修改'

  const discardChanges = (): void => {
    if (saveBusy) return
    editorFlushRef.current?.()
    flushEditingTitleSync()
    draftRef.current = editOrig
    setDraft(editOrig)
    draftNodeTitleRef.current = origNodeTitleRef.current
    setDraftNodeTitle(origNodeTitleRef.current)
    undoStackRef.current = []
    redoStackRef.current = []
    lastTypingUndoRef.current = null
    setHistTick((t) => t + 1)
    setSaveErr('')
    setAskCancel(false)
    setConflictState(null)
    props.toast('已放弃未保存修改')
  }

  const canRenderSectionHeading = props.dir !== '' && props.nodeId !== '' && effectiveNodeTitle !== ''
  const sectionHeadingEl = (() => {
    if (!canRenderSectionHeading) return null
    const lv = Math.max(1, Math.min(9, effectiveHeadingLevel))
    const pfx = computeSectionHeadingPrefix(docFormat, lv, String(effectiveChapterNum ?? ''))
    const displayTxt = pfx !== '' ? stripLeadingHeadingNumber(effectiveNodeTitle) : effectiveNodeTitle
    const hStyle = headingStyleOf(docFormat, lv) ?? {
      fontSize: String(Math.max(12, 22 - (lv - 1) * 2)) + 'pt',
      fontWeight: 700,
      marginTop: '8pt',
      marginBottom: '6pt',
    }
    const canEditHeading = editView === 'edit' && props.dir !== '' && props.nodeId !== ''
    const isEditingNow = canEditHeading && editingTitle != null
    const hAlign = (hStyle.textAlign as 'left' | 'center' | 'right' | 'justify' | undefined) ?? (lv === 1 ? 'center' : 'left')
    return h('div', {
      className: 'sw-ap-h sw-ap-h' + String(Math.min(6, lv))
        + (canEditHeading && !isEditingNow ? ' sw-ap-h-editable' : '')
        + (isEditingNow ? ' sw-ap-h-editing' : ''),
      'data-node-heading': '1',
      style: { ...hStyle, marginTop: 0 },
      title: canEditHeading && !isEditingNow ? '点击原地修改本节标题名称' : undefined,
      onClick: canEditHeading && !isEditingNow
        ? (e: { stopPropagation(): void }) => {
          if (typeof window !== 'undefined' && (window.getSelection?.()?.toString().trim() ?? '') !== '') return
          e.stopPropagation()
          editorFlushRef.current?.()
          const nextEdit = { origTitle: displayTxt, draft: displayTxt }
          editingTitleRef.current = nextEdit
          setEditingTitle(nextEdit)
          if (typeof requestAnimationFrame === 'function') {
            requestAnimationFrame(() => { titleInputRef.current?.focus(); titleInputRef.current?.select() })
          }
        }
        : (isEditingNow ? (e: { stopPropagation(): void }) => e.stopPropagation() : undefined),
    },
      pfx !== '' ? h('span', { key: 'hp', className: 'sw-ap-h-num', 'data-be-prefix': 'true' }, pfx) : null,
      isEditingNow
        ? h('input', {
          key: 'ht-in',
          ref: titleInputRef,
          type: 'text',
          className: 'sw-ap-h-input',
          value: editingTitle.draft,
          'aria-label': '修改本节标题名称',
          style: { textAlign: hAlign },
          onClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
          onInput: (e: { target: { value: string } }) => {
            const v = e.target.value
            if (editingTitleRef.current != null) {
              editingTitleRef.current = { ...editingTitleRef.current, draft: v }
            }
            setEditingTitle((prev) => (prev != null ? { ...prev, draft: v } : prev))
          },
          onBlur: () => { commitNodeTitleEdit() },
          onKeyDown: (e: KeyboardEvent) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              e.stopPropagation()
              commitNodeTitleEdit()
            } else if (e.key === 'Escape') {
              e.preventDefault()
              e.stopPropagation()
              editingTitleRef.current = null
              setEditingTitle(null)
            }
          },
        })
        : h('span', { key: 'ht' }, displayTxt),
    )
  })()

  const paperZoomStyle: Record<string, string | number> | undefined = !isMobile && paperZoom !== 1
    ? { zoom: paperZoom }
    : undefined

  const viewModeSeg = h(UiSegmented<ArtifactEditViewMode>, {
    value: editView,
    size: 'sm',
    role: 'group',
    ariaLabel: '视图模式',
    options: [
      {
        value: 'view',
        label: '浏览',
        title: isMobile ? '纯净渲染成品浏览态' : '切换为纯净渲染成品浏览态（隐藏编辑框与悬浮条）',
      },
      {
        value: 'edit',
        label: '编辑',
        title: isMobile ? '所见即所得渲染直编' : '在渲染态直接点击段落、标题、题注、表格与图片进行编辑',
      },
    ],
    onChange: (next) => {
      if (next === 'view') flushEditingTitleSync()
      setEditView(next)
    },
  })

  const desktopZoomPillEl = !isMobile && !loading && loadErr === ''
    ? h(FloatingHoverPill, { ariaLabel: '纸面缩放控制' },
      h(UiButton, {
        variant: 'ghost',
        size: 'sm',
        active: fitWidthMode,
        className: 'sw-artedit-fitbtn',
        title: '按画布宽度自适应缩放纸面',
        onClick: () => {
          setFitWidthMode(true)
          setPaperZoom(computeFitWidthZoom())
        },
      }, '适宽'),
      h('span', { className: 'sw-covlib-pillsep', 'aria-hidden': 'true' }),
      h(UnifiedPaperZoomBar, {
        zoom: paperZoom,
        fitWidthActive: fitWidthMode,
        steps: ART_ZOOM_STEPS,
        min: ART_ZOOM_MIN,
        max: ART_ZOOM_MAX,
        onFitWidth: () => {
          setFitWidthMode(true)
          setPaperZoom(computeFitWidthZoom())
        },
        onChangeZoom: (next) => {
          setFitWidthMode(false)
          setPaperZoom(clampArtZoom(next))
        },
        ariaLabel: '纸面缩放控制',
        selectAriaLabel: '纸面缩放比例',
      }),
    )
    : null

  const headControls = isMobile
    ? h(HScrollBar, { className: 'sw-edhead-acts-hs', innerClassName: 'sw-edhead-acts is-mobile', size: 'sub', fadeBg: 'var(--sw-pane-main, #ffffff)' },
      viewModeSeg,
      h('button', {
        type: 'button',
        className: 'sw-mini',
        title: '从全局知识库选择段落直接插入，或由 AI 按当前项目信息改写后插入',
        onClick: () => { if (editView === 'view') setEditView('edit'); setKbInsertOpen(true) },
      },
        h('svg', { width: 13.5, height: 13.5, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.55, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true' },
          h('path', { d: 'M3.5 2.5h9v11h-9zM5.8 5.5h4.5M5.8 8h4.5M5.8 10.5h3' }),
        ),
        '知识库',
      ),
      h('button', {
        type: 'button',
        className: 'sw-mini sw-artedit-mob-find' + (editFindOpen && !editFindRepOpen ? ' on' : ''),
        title: '本节查找（Ctrl+F）',
        onClick: toggleFindOnly,
      }, h(UiIcon, { name: 'search' }), '查找'),
      h('button', {
        type: 'button',
        className: 'sw-mini sw-artedit-mob-rep' + (editFindOpen && editFindRepOpen ? ' on' : ''),
        title: '本节替换（Ctrl+H）',
        onClick: toggleReplacePanel,
      }, h(UiIcon, { name: 'replace' }), '替换'),
      h('button', {
        type: 'button',
        className: 'sw-btn pri sw-artedit-mob-save',
        disabled: saveBusy || loading || loadErr !== '',
        onClick: () => { void saveContent() },
      }, h(UiIcon, { name: 'save' }), saveBusy ? '保存中…' : '保存'),
      helpBtnEl,
    )
    : h('div', { className: 'sw-edhead-acts' },
      viewModeSeg,
      editView === 'view' && (isDirty || saveErr !== '')
        ? [
          h('button', {
            key: 'view-discard',
            type: 'button',
            className: 'sw-mini',
            disabled: !canDiscard || saveBusy,
            title: '放弃所有未保存改动并恢复为打开时的基线版本',
            onClick: discardChanges,
          }, '放弃修改'),
          h('button', {
            key: 'view-save',
            type: 'button',
            className: 'sw-btn pri',
            disabled: saveBusy || loading || loadErr !== '',
            title: saveBtnLabel + '（Ctrl+S）',
            onClick: () => { void saveContent() },
          }, h(UiIcon, { name: 'save' }), saveBusy ? '保存中…' : saveBtnLabel),
        ]
        : null,
      h('button', {
        type: 'button',
        className: 'sw-mini',
        title: '从全局知识库选择段落直接插入本节，或由 AI 按当前项目信息自动改写后插入',
        onClick: () => { if (editView === 'view') setEditView('edit'); setKbInsertOpen(true) },
      },
        h('svg', { width: 13.5, height: 13.5, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.55, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true' },
          h('path', { d: 'M3.5 2.5h9v11h-9zM5.8 5.5h4.5M5.8 8h4.5M5.8 10.5h3' }),
        ),
        '引用知识库',
      ),
      h('button', {
        type: 'button',
        className: 'sw-mini' + (editFindOpen && !editFindRepOpen ? ' on' : ''),
        title: '本节查找（Ctrl+F）',
        onClick: toggleFindOnly,
      }, h(UiIcon, { name: 'search' }), '查找'),
      h('button', {
        type: 'button',
        className: 'sw-mini' + (editFindOpen && editFindRepOpen ? ' on' : ''),
        title: '本节替换（Ctrl+H）',
        onClick: toggleReplacePanel,
      }, h(UiIcon, { name: 'replace' }), '替换'),
      helpBtnEl,
      h('button', {
        type: 'button',
        className: 'sw-imp-fsbtn' + (isFullscreen ? ' on' : ''),
        title: isFullscreen ? '退出全屏 (Esc)' : '全屏编辑',
        'aria-label': isFullscreen ? '退出全屏 (Esc)' : '全屏编辑',
        'aria-pressed': isFullscreen,
        onClick: () => setFullscreen((v) => !v),
      },
        isFullscreen
          ? h('svg', { width: 15, height: 15, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true' },
            h('path', { d: 'M6 2.5v3.5H2.5M10 2.5v3.5h3.5M6 13.5V10H2.5M10 13.5V10h3.5' }),
          )
          : h('svg', { width: 15, height: 15, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true' },
            h('path', { d: 'M2.5 6V2.5H6M13.5 6V2.5H10M2.5 10v3.5H6M13.5 10v3.5H10' }),
          ),
      ),
    )

  const editorBody = h(UnifiedDocRibbon, {
    active: !loading && loadErr === '' && editView === 'edit',
    isMobile,
    variant: 'editor',
    canUndo: undoStackRef.current.length > 0,
    canRedo: redoStackRef.current.length > 0,
    onUndo: undoEdit,
    onRedo: redoEdit,
    discard: !isMobile
      ? {
        key: 'ribbon-discard',
        disabled: !canDiscard || saveBusy,
        title: '放弃未保存改动并恢复到初始基线',
        onClick: discardChanges,
      }
      : undefined,
    save: !isMobile
      ? {
        key: 'ribbon-save',
        label: saveBusy ? '保存中…' : saveBtnLabel,
        icon: h(UiIcon, { name: 'save' }),
        disabled: saveBusy || loading || loadErr !== '',
        title: saveBtnLabel + '（Ctrl+S）',
        onClick: () => { void saveContent() },
      }
      : undefined,
    ariaLabel: '正文与表格格式工具栏',
    slotAriaLabel: '正文与表格格式按钮区',
    floatAriaLabel: '自由悬浮格式工具栏',
    render: (ribbon) => h('div', { className: 'sw-art-editmodal' },
    saveErr !== ''
      ? h('div', { className: 'sw-artedit-moberr', role: 'alert' }, saveErr)
      : null,
    conflictState != null
      ? h('div', { className: 'sw-closeguard', role: 'alert' },
        h('span', null, '该节内容已在外部更新：' + conflictState.message),
        h('span', { className: 'sw-grow' }),
        h('button', {
          type: 'button',
          className: 'sw-btn pri',
          disabled: saveBusy || reloadBusy,
          onClick: () => { void reloadLatestFromServer() },
        }, reloadBusy ? '加载中…' : '重新加载最新内容'),
        h('button', {
          type: 'button',
          className: 'sw-btn danger',
          disabled: saveBusy || reloadBusy,
          onClick: () => { void commitSaveContent(conflictState.note, { forceOverwrite: true }) },
        }, saveBusy ? '保存中…' : '仍以当前编辑覆盖保存'),
        h('button', {
          type: 'button',
          className: 'sw-btn',
          disabled: saveBusy || reloadBusy,
          onClick: () => setConflictState(null),
        }, '关闭提示'))
      : null,
    askCancel
      ? h('div', { className: 'sw-closeguard', role: 'alert' },
        h('span', null, '节点内容有改动未保存，关闭会丢掉。'),
        h('span', { className: 'sw-grow' }),
        h('button', { className: 'sw-btn pri', disabled: saveBusy, onClick: () => { void saveContent() } },
          saveBusy ? '保存中…' : '保存'),
        h('button', { className: 'sw-btn danger', disabled: saveBusy, onClick: props.onClose }, '放弃'))
      : null,
    ribbon.topRibbonEl,
    loading
      ? h('div', { className: 'sw-vempty', style: { padding: '24px', textAlign: 'center' } }, '正在加载正文…')
      : loadErr !== ''
        ? h('div', { className: 'sw-warn', style: { margin: '14px' } }, loadErr)
        : h('div', { className: 'sw-edwork', ref: workRef },
          editFindOpen
            ? h('div', {
              className: 'sw-ap-findbar',
              role: 'search',
              'aria-label': editFindRepOpen ? '本节内容替换' : '本节内容查找',
            },
              h('div', { className: 'sw-ap-findrow' },
                h('input', {
                  ref: editFindInRef,
                  type: 'text',
                  className: 'sw-ap-findin',
                  value: editFindQ,
                  placeholder: '查找本节…',
                  'aria-label': '查找本节内容',
                  onInput: (e: { target: { value: string } }) => {
                    const q = e.target.value
                    setEditFindQ(q)
                    setEditFindIdx(0)
                  },
                  onKeyDown: (e: { key: string; shiftKey: boolean; preventDefault(): void }) => {
                    if (e.key === 'Enter') {
                      e.preventDefault()
                      jumpEditMatch(e.shiftKey ? -1 : 1)
                    }
                  },
                }),
                h('span', { className: 'sw-ap-findcnt' + (editFindQ !== '' && editMatches.length === 0 ? ' none' : '') },
                  editMatches.length > 0 ? String(editSafeIdx + 1) + ' / ' + String(editMatches.length) : '0 / 0',
                ),
                h('button', {
                  type: 'button',
                  className: 'sw-mini' + (editFindCase ? ' on' : ''),
                  title: '区分大小写',
                  'aria-label': '区分大小写',
                  'aria-pressed': editFindCase,
                  onClick: () => {
                    setEditFindCase((c) => !c)
                    setEditFindIdx(0)
                  },
                }, 'Aa'),
                h('button', {
                  type: 'button',
                  className: 'sw-mini',
                  disabled: editMatches.length === 0,
                  title: '上一处（Shift+Enter）',
                  'aria-label': '上一处',
                  onClick: () => jumpEditMatch(-1),
                }, '上一处'),
                h('button', {
                  type: 'button',
                  className: 'sw-mini',
                  disabled: editMatches.length === 0,
                  title: '下一处（Enter）',
                  'aria-label': '下一处',
                  onClick: () => jumpEditMatch(1),
                }, '下一处'),
                h('button', {
                  type: 'button',
                  className: 'sw-x',
                  title: '关闭查找（Esc）',
                  'aria-label': '关闭查找',
                  onClick: () => { setEditFindOpen(false); setEditFindRepOpen(false) },
                }, '×'),
              ),
              editFindRepOpen
                ? h('div', { className: 'sw-ap-findrow' },
                  h('input', {
                    ref: editRepInRef,
                    type: 'text',
                    className: 'sw-ap-findin',
                    value: editRepText,
                    placeholder: '替换为…',
                    'aria-label': '替换为',
                    onInput: (e: { target: { value: string } }) => setEditRepText(e.target.value),
                    onKeyDown: (e: { key: string; preventDefault(): void }) => {
                      if (e.key === 'Enter') {
                        e.preventDefault()
                        replaceEditCurrent()
                      }
                    },
                  }),
                  h('button', {
                    type: 'button',
                    className: 'sw-mini',
                    disabled: editFindQ === '' || editMatches.length === 0,
                    title: '仅替换当前高亮的这一处匹配（Enter）',
                    onClick: replaceEditCurrent,
                  }, '替换本处'),
                  h('button', {
                    type: 'button',
                    className: 'sw-mini pri',
                    disabled: editFindQ === '' || editMatches.length === 0,
                    title: '替换本节正文中全部匹配（共 ' + String(editMatches.length) + ' 处，可 Ctrl+Z 撤回）',
                    onClick: replaceEditAll,
                  }, '全部替换'),
                )
                : null,
            )
            : null,
          editView === 'edit'
            ? h('div', { className: 'sw-edpane-prev is-paper-canvas', 'data-sw-mq-ignore': '1', ref: canvasRef },
              h('div', { style: paperZoomStyle },
                h(RenderedBlockEditor, {
                  value: draft,
                  onChange: (next: string) => applyDraftEdit(next),
                  flushRef: editorFlushRef,
                  dir: props.dir,
                  rev: mediaRev,
                  format: docFormat,
                  chapterNum: effectiveChapterNum,
                  chapters,
                  figureOffset: effectiveFigureOffset,
                  tableOffset: effectiveTableOffset,
                  captionNumbering: effectiveCaptionNumbering,
                  highlight: activeHlSpec,
                  toolbarPortalTarget: ribbon.portalTarget,
                  ...(isMobile
                    ? {}
                    : {
                      paperVisual: {
                        enabled: true,
                        initialPaperSize: effPaperSize,
                        initialOrientation: effOrientation,
                        alwaysSheet: true,
                        standalone: true,
                        padStyle,
                        firstSheetHeader: sectionHeadingEl,
                      },
                    }),
                  focusQuery: initQ !== '' ? initQ : undefined,
                  focusSeq: blockFocusSeq,
                  toast: props.toast,
                  onSave: () => { void saveContent() },
                  onPreview: props.onPreviewImage,
                  onEditTable: (tbl: MdTable, range: { start: number; end: number }, blockIdx?: number) => {
                    const latestMd = draftRef.current
                    const latestBlk = blockIdx != null ? parseEditableBlocks(latestMd)[blockIdx] : undefined
                    const resolvedTbl: MdTable = latestBlk?.kind === 'table'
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
                      : tbl
                    const resolvedRange = latestBlk?.kind === 'table'
                      ? { start: latestBlk.start, end: latestBlk.end }
                      : range
                    setTableModal({ initial: resolvedTbl, range: resolvedRange, blockIdx })
                  },
                  onInsertTableAfter: (block: EditableBlock | null) => {
                    setTableModal({ initial: createEmptyMdTable(3, 4), range: null, insertAfterBlock: block })
                  },
                  onUploadImage: (file: File, target: BlockImageUploadTarget) => uploadBlockImage(file, target),
                  onEditSvg: (rel: string) => setSvgEditRel(rel),
                  imgBusy,
                  onBackfill: props.onBackfill,
                }),
              ),
            )
            : h('div', { className: 'sw-edpane-prev' + (isMobile ? '' : ' is-paper-canvas'), 'data-sw-mq-ignore': '1', ref: canvasRef },
              draft.trim() === ''
                ? (isMobile
                  ? h('div', { className: 'sw-edpane-prev-empty' }, '当前正文为空，切换至「编辑」开始撰写')
                  : h('div', { className: 'sw-be-sheets standalone', style: paperZoomStyle },
                    h('div', { className: a4PaperClassName('sw-be-sheet', { paperSize: effPaperSize, landscape: effOrientation === 'landscape' }), style: padStyle },
                      sectionHeadingEl,
                      h('div', { className: 'sw-edpane-prev-empty' }, '当前正文为空，切换至「编辑」开始撰写'),
                    ),
                  ))
                : isMobile
                  ? h(ArtPreview, {
                    text: draft,
                    dir: props.dir,
                    docFormat,
                    chapterNum: effectiveChapterNum,
                    figureOffset: effectiveFigureOffset,
                    tableOffset: effectiveTableOffset,
                    captionNumbering: effectiveCaptionNumbering,
                    onPreview: props.onPreviewImage,
                    rev: mediaRev,
                    highlight: activeHlSpec,
                  })
                  : h('div', { className: 'sw-be-sheets standalone', style: paperZoomStyle },
                    ...(() => {
                      const nodes: unknown[] = []
                      for (let si = 0; si < viewSheets.length; si += 1) {
                        const item = viewSheets[si]
                        const seg = item.seg
                        if (seg.divider != null) {
                          const divBlk = seg.divider
                          const isPb = divBlk.kind === 'pagebreak'
                          const gapLabel = divBlk.kind === 'pagebreak'
                            ? '分页符'
                            : (divBlk.orientation === 'landscape'
                              ? '分节 · 切换横向 (' + seg.paperSize + ' 横)'
                              : '分节 · 切换纵向 (' + seg.paperSize + ' 纵)')
                          nodes.push(h('div', {
                            key: 'vgap-' + divBlk.id,
                            className: 'sw-be-pagegap' + (isPb ? '' : ' is-section'),
                          },
                            h('div', { className: 'sw-be-pagegap-pill' },
                              h('span', { className: 'sw-be-pagegap-lbl' }, gapLabel),
                            ),
                          ))
                        } else if (si > 0 && seg.items.length > 0) {
                          const autoLabel = seg.standaloneImage === true
                            ? '自动分页 · ' + (seg.ruleLabel ?? '独立分页')
                            : '自动恢复 · ' + (seg.paperSize === 'A3' ? 'A3 ' : 'A4 ') + (seg.orientation === 'landscape' ? '横向' : '纵向')
                          nodes.push(h('div', {
                            key: 'vgap-auto-' + String(si),
                            className: 'sw-be-pagegap is-auto-rule' + (seg.standaloneImage === true ? ' is-section' : ''),
                          },
                            h('div', { className: 'sw-be-pagegap-pill' },
                              h('span', { className: 'sw-be-pagegap-lbl' }, autoLabel),
                            ),
                          ))
                        }
                        if (seg.items.length === 0 && viewSheets.length > 1) continue
                        nodes.push(h('div', {
                          key: 'vsheet-' + String(si),
                          className: a4PaperClassName('sw-be-sheet', {
                            paperSize: seg.paperSize,
                            landscape: seg.orientation === 'landscape',
                            standaloneImage: seg.standaloneImage === true,
                          }),
                          style: padStyle,
                        },
                          si === 0 ? sectionHeadingEl : null,
                          seg.standaloneImage === true && seg.ruleLabel != null
                            ? h('div', { className: 'sw-be-sheet-badge' }, seg.ruleLabel)
                            : null,
                          item.md.trim() !== ''
                            ? h(ArtPreview, {
                              text: item.md,
                              dir: props.dir,
                              docFormat,
                              chapterNum: effectiveChapterNum,
                              figureOffset: item.figOffset,
                              tableOffset: item.tblOffset,
                              captionNumbering: effectiveCaptionNumbering,
                              density: 'paper',
                              onPreview: props.onPreviewImage,
                              rev: mediaRev,
                              highlight: activeHlSpec,
                            })
                            : null,
                        ))
                      }
                      return nodes
                    })(),
                  ),
            ),
          desktopZoomPillEl,
        ),
    ribbon.bottomRibbonEl,
    ribbon.floatingCardEl,
    tableModal != null
      ? h(MdTableModal, {
        initial: tableModal.initial,
        isEdit: tableModal.range != null,
        format: docFormat,
        onApply: applyTableModal,
        onClose: () => setTableModal(null),
      })
      : null,
    noteModalOpen
      ? h(VersionNoteModal, {
        title: '保存为新版本',
        sub: (props.sub != null && props.sub !== '' ? props.sub : props.title) + ' · 将保存为新版本并取消确认',
        busy: saveBusy,
        onConfirm: (note: string) => { void commitSaveContent(note) },
        onCancel: () => { if (!saveBusy) setNoteModalOpen(false) },
      })
      : null,
    kbInsertOpen
      ? h(KnowledgeInsertModal, {
        dir: props.dir,
        unitId: props.nodeId,
        unitTitle: effectiveNodeTitle || props.sub || props.title,
        unitLevel: effectiveHeadingLevel,
        toast: props.toast,
        onInsert: (snippetMd: string, meta?: { rebasedHeadings?: number }) => {
          editorFlushRef.current?.()
          const base = draftRef.current
          const sep = base.trim() === '' ? '' : (base.endsWith('\n\n') ? '' : (base.endsWith('\n') ? '\n' : '\n\n'))
          applyDraftEdit(base + sep + snippetMd.trim() + '\n', { structural: true })
          const rebaseTip = meta?.rebasedHeadings != null && meta.rebasedHeadings > 0
            ? `（已自动适配 ${String(meta.rebasedHeadings)} 处子标题，Ctrl+Z 可撤销）`
            : '（Ctrl+Z 可撤销）'
          props.toast('已插入知识库片段' + rebaseTip)
        },
        onClose: () => setKbInsertOpen(false),
      })
      : null,
    svgEditRel !== ''
      ? h(SvgEditorModal, {
        dir: props.dir,
        rel: svgEditRel,
        nodeId: props.nodeId,
        rev: mediaRev,
        toast: props.toast,
        onSaved: () => {
          setLocalMediaRev((v) => v + 1)
          props.onMediaRevChange?.()
          setSvgEditRel('')
        },
        onClose: () => setSvgEditRel(''),
      })
      : null,
  ),
  })

  const desktopHeadingNum = computeSectionHeadingPrefix(docFormat, effectiveHeadingLevel, effectiveChapterNum ?? '').trim()
  const desktopSubMeta = formatArtEditDesktopSubMeta({
    headingNum: desktopHeadingNum,
    nodeTitle: effectiveNodeTitle,
    sub: props.sub,
    charCount: draft.length,
  })
  const mobileTitle = (() => {
    const rawSub = (props.sub ?? '').trim()
    if (rawSub !== '') {
      const firstPart = rawSub.split('·')[0]?.trim() ?? ''
      if (firstPart !== '') return firstPart
    }
    const stripped = props.title.replace(/^编辑(?:生成|节点|本节)内容\s*[·:：-]?\s*/, '').trim()
    return stripped !== '' ? stripped : props.title
  })()
  const mobileVerPart = (() => {
    const rawSub = (props.sub ?? '').trim()
    const parts = rawSub.split('·').map((s) => s.trim()).filter((s) => s !== '')
    return parts.length > 1 ? parts.slice(1).join(' · ') : ''
  })()
  const mobileSubMeta = (mobileVerPart !== '' ? mobileVerPart + ' · ' : '') + String(draft.length) + ' 字'
  const resolvedSubMeta = isMobile ? mobileSubMeta : desktopSubMeta

  return h(Sheet, {
    key: 'art-edit',
    title: isMobile ? mobileTitle : props.title,
    sub: undefined,
    subMeta: h('span', { className: 'sw-artedit-submeta', title: resolvedSubMeta }, resolvedSubMeta),
    wide: true,
    className: 'sw-sheet-artedit' + (isFullscreen ? ' is-fullscreen' : ''),
    wrapClassName: 'sw-artedit-fullwrap'
      + (props.variant === 'preview' ? ' sw-artedit-over' : '')
      + (vvKbOpen ? ' is-vv-kb' : '')
      + (isFullscreen ? ' is-fullscreen' : ''),
    wrapStyle: vvWrapStyle,
    onClose: requestClose,
    onEscape: handleEscape,
    headAction: headControls,
  }, editorBody)
}
