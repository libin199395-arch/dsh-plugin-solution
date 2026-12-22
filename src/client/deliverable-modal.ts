/**
 * 配套材料管理弹窗（统一复合模板 + 导入 Word 解析直编 + 自由排版默认 + 成品抽屉原生打开）：
 *  - 新建入口三选一（移除强制绑定格式，默认自由排版）：导入 Word（.docx） / 空白文档 / AI 全文生成；
 *  - 顶栏精简为「版式（可选自由排版/格式库） | 可视化编辑 / 源码 | 保存 | AI 生成内容（按需） | 导出 Word | 导出 PDF | 成品文件 (N) | 删除」；
 *  - 内嵌 CoverInteractivePreview（A4 所见即所得可视化直编），支持导入图片渲染、表单变量、动态表格与 AI 生成块；
 *  - 导出 Word / PDF 统一落盘至 `成果/配套材料/`，导 PDF 不残留 Word，并复用与合稿一致的「导出成品」抽屉（系统原生打开 / 文件夹定位）。
 */
import { createElement as h, useEffect, useMemo, useRef, useState } from 'react'
import { API, apiGet, apiPost } from './http.js'
import { isLatestRequest, shouldCommitSaveResult } from './async-request-guard.js'
import { SW_LIBRARY_MUTATED_EVENT, getActiveImDockWidth } from './im-dock-state.js'
import {
  DSHM_SHARE_SUCCESS_TOAST,
  hasDshmDirectFileShareBridge,
  hasDshmFileLocationBridge,
  hasDshmFilePreviewBridge,
  invokeDshmFileLocation,
  invokeDshmFilePreview,
  invokeDshmFileShare,
  isMobileOrTabletShareEnv,
} from './dshm-file.js'
import {
  parseCoverBlocks,
  type CoverPreviewLineLite,
  type ProjectFormCatalogLite,
} from './coverblock.js'
import { contentMediaUrl } from './mdview.js'
import { ConfirmDialog, SideDrawer, UiIcon, fmtMin, useMobileNarrow } from './ui-shared.js'
import { TemplateDocWorkbench, type TemplateDocItem } from './template-workbench.js'
import { PptEditor } from './ppt-editor.js'
import { PPT_ASPECT_RATIOS, PPT_ASPECT_SPECS, PPT_THEME_LIST, type PptAspectRatio, type PptThemeId } from '../pptschema.js'

interface DeliverableAiSlotLite {
  key: string
  guide: string
  deps?: string[]
  raw: string
}

interface DeliverableItemLite {
  id: string
  kind?: 'doc' | 'ppt'
  title: string
  status: string
  output: string
  deps?: string[]
  prompt?: string
  deliverableMode: 'ai' | 'template'
  formatId: string
  formatName: string
  hasArtifact: boolean
  updatedAt: string
  template: string
  aiSlots: DeliverableAiSlotLite[]
  aiSlotValues: Record<string, string>
  slideCount?: number
  themeId?: PptThemeId
}

interface ChapterCandidateLite {
  id: string
  title: string
  parentTitle: string
  groupTitle?: string
  headingNum?: string
  hasContent?: boolean
}

interface DeliverablePreviewData {
  id: string
  title: string
  deliverableMode: 'ai' | 'template'
  md: string
  aiSlots: DeliverableAiSlotLite[]
  aiSlotValues: Record<string, string>
  unfilledAiSlots: string[]
  warnings: string[]
}

interface DeliverableFileItem {
  name: string
  ext: '.docx' | '.pdf' | '.pptx'
  rel: string
  abs: string
  bytes: number
  mtime: string
}

interface DeliverableTemplateLite {
  id: string
  name: string
  kind?: 'doc' | 'ppt'
  themeId?: PptThemeId
  slideCount?: number
  description?: string
  formatId?: string
  createdAt?: string
  updatedAt?: string
}

type StarterChoice = 'import-docx' | 'from-template' | 'blank' | 'full-ai'
type PptStarterChoice = 'theme' | 'import-pptx' | 'from-template'

function fmtBytes(n: number): string {
  if (!Number.isFinite(n) || n < 0) return ''
  if (n < 1024) return String(n) + ' B'
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB'
  return (n / (1024 * 1024)).toFixed(2) + ' MB'
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result ?? ''))
    reader.onerror = () => reject(reader.error ?? new Error('读取文件失败'))
    reader.readAsDataURL(file)
  })
}

export function DeliverableModal(props: {
  dir: string
  initialId?: string
  onClose: () => void
  toast: (s: string) => void
  onJumpToNode?: (id: string) => void
  onBoardChanged?: () => void
}): unknown {
  const [items, setItems] = useState<DeliverableItemLite[]>([])
  const [chapters, setChapters] = useState<ChapterCandidateLite[]>([])
  const [formCatalog, setFormCatalog] = useState<ProjectFormCatalogLite | null>(null)
  const [loading, setLoading] = useState(true)
  const [err, setErr] = useState('')
  const [selId, setSelId] = useState('')
  const previewReqSeqRef = useRef(0)
  const listReqSeqRef = useRef(0)
  const selIdRef = useRef(selId)
  selIdRef.current = selId
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      previewReqSeqRef.current += 1
      listReqSeqRef.current += 1
    }
  }, [])
  useEffect(() => {
    if (selId === '') {
      previewReqSeqRef.current += 1
    }
  }, [selId])
  const [preview, setPreview] = useState<DeliverablePreviewData | null>(null)
  const [saving, setSaving] = useState(false)
  const [generatingAll, setGeneratingAll] = useState(false)
  const [generatingKeys, setGeneratingKeys] = useState<string[]>([])
  const [exporting, setExporting] = useState<'docx' | 'pdf' | ''>('')
  const [exportMenuOpen, setExportMenuOpen] = useState(false)
  const [exportMenuPos, setExportMenuPos] = useState<{ top: number; right: number } | null>(null)
  const exportWrapRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (!exportMenuOpen) return
    const syncPos = (): void => {
      const wrap = exportWrapRef.current
      if (wrap == null) return
      const rect = wrap.getBoundingClientRect()
      if (rect.width === 0 && rect.height === 0) return
      const vw = typeof window !== 'undefined' ? Math.max(320, window.innerWidth - getActiveImDockWidth()) : 1280
      const vh = typeof window !== 'undefined' ? window.innerHeight : 800
      const top = Math.max(8, Math.min(rect.bottom + 4, Math.max(8, vh - 110)))
      const right = Math.max(8, Math.min(vw - rect.right, Math.max(8, vw - 180)))
      setExportMenuPos({ top: Math.round(top), right: Math.round(right) })
    }
    syncPos()
    const onDocDown = (e: MouseEvent): void => {
      const wrap = exportWrapRef.current
      if (wrap != null && e.target instanceof Node && !wrap.contains(e.target)) {
        setExportMenuOpen(false)
      }
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        setExportMenuOpen(false)
      }
    }
    window.addEventListener('resize', syncPos)
    window.addEventListener('scroll', syncPos, true)
    document.addEventListener('mousedown', onDocDown)
    window.addEventListener('keydown', onKey, true)
    return () => {
      window.removeEventListener('resize', syncPos)
      window.removeEventListener('scroll', syncPos, true)
      document.removeEventListener('mousedown', onDocDown)
      window.removeEventListener('keydown', onKey, true)
    }
  }, [exportMenuOpen])

  // 成品文件抽屉（与合稿弹窗一致；<=1199px 改为右侧浮层 SideDrawer 不挤压画布）
  const isCompact = useMobileNarrow(1199)
  const fallbackOutDir = props.dir.replace(/[\\/]+$/, '') + '\\成果\\配套材料'
  const [filesOpen, setFilesOpen] = useState(false)
  const [files, setFiles] = useState<DeliverableFileItem[]>([])
  const [filesDir, setFilesDir] = useState(fallbackOutDir)
  const [dirExists, setDirExists] = useState(false)
  const [filesLoading, setFilesLoading] = useState(false)
  const [filesErr, setFilesErr] = useState('')
  const [openErr, setOpenErr] = useState('')
  const [openingPath, setOpeningPath] = useState('')
  const openCoolTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => () => {
    if (openCoolTimerRef.current != null) {
      clearTimeout(openCoolTimerRef.current)
      openCoolTimerRef.current = null
    }
  }, [])
  const [highlightRel, setHighlightRel] = useState('')
  const [filesBatchMode, setFilesBatchMode] = useState(false)
  const [selectedFileRels, setSelectedFileRels] = useState<string[]>([])
  const [delFileTargets, setDelFileTargets] = useState<DeliverableFileItem[] | null>(null)
  const [deletingFiles, setDeletingFiles] = useState(false)

  // 编辑态
  const [editTitle, setEditTitle] = useState('')
  const [origTitle, setOrigTitle] = useState('')
  const [editTemplate, setEditTemplate] = useState('')
  const [origTemplate, setOrigTemplate] = useState('')
  const [editAiSlots, setEditAiSlots] = useState<Record<string, string>>({})
  const [origAiSlots, setOrigAiSlots] = useState<Record<string, string>>({})

  // 新建表单状态（Word 文档 / PPT 汇报）
  const [createOpen, setCreateOpen] = useState(false)
  const [newKind, setNewKind] = useState<'doc' | 'ppt'>('doc')
  const [newPptStarter, setNewPptStarter] = useState<PptStarterChoice>('theme')
  const [newPptTheme, setNewPptTheme] = useState<PptThemeId>('gov-blue')
  const [newPptAspect, setNewPptAspect] = useState<PptAspectRatio>('16:9')
  const [newTitle, setNewTitle] = useState('')
  const [newStarter, setNewStarter] = useState<StarterChoice>('import-docx')
  const [importFile, setImportFile] = useState<File | null>(null)
  const [importPptxFile, setImportPptxFile] = useState<File | null>(null)
  const [creating, setCreating] = useState(false)
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const pptxFileInputRef = useRef<HTMLInputElement | null>(null)

  // 全局配套材料模板库状态
  const [globalTemplates, setGlobalTemplates] = useState<DeliverableTemplateLite[]>([])
  const [tplLoading, setTplLoading] = useState(false)
  const [savingToTpl, setSavingToTpl] = useState(false)
  const [deletingTplId, setDeletingTplId] = useState('')
  // Prompt 227 / 234：嵌入 PPT 保存态、未生成页计数与触发器桥接（统一回收到最顶栏状态胶囊、「AI 一键生成」与「保存」按钮）
  const [pptEditorState, setPptEditorState] = useState<{
    dirty: boolean
    saving: boolean
    exporting: boolean
    ungeneratedCount: number
    generatingAll: boolean
  }>({ dirty: false, saving: false, exporting: false, ungeneratedCount: 0, generatingAll: false })
  const pptSaveRef = useRef<(() => Promise<boolean>) | null>(null)
  const pptGenerateAllRef = useRef<(() => Promise<void>) | null>(null)
  useEffect(() => {
    setPptEditorState({ dirty: false, saving: false, exporting: false, ungeneratedCount: 0, generatingAll: false })
  }, [selId])

  const docTemplates = useMemo(
    () => globalTemplates.filter((t) => t.kind !== 'ppt'),
    [globalTemplates],
  )
  const pptTemplates = useMemo(
    () => globalTemplates.filter((t) => t.kind === 'ppt'),
    [globalTemplates],
  )

  const selectedItem = items.find((it) => it.id === selId) ?? null
  const dirty = selId !== '' && selectedItem?.kind !== 'ppt' && (
    editTitle !== origTitle
    || editTemplate !== origTemplate
    || JSON.stringify(editAiSlots) !== JSON.stringify(origAiSlots)
  )

  // 实时解析当前模板块（用于统计 AI 块数 & 生成导入图片预览 URL）
  const parsedBlocks = useMemo(() => parseCoverBlocks(editTemplate), [editTemplate])
  const aiSlotCount = useMemo(
    () => parsedBlocks.filter((b) => b.kind === 'ai').length,
    [parsedBlocks],
  )
  const imagePreviewLines = useMemo<CoverPreviewLineLite[]>(() => {
    const out: CoverPreviewLineLite[] = []
    for (const b of parsedBlocks) {
      if (b.kind !== 'image' || !b.path) continue
      const p = b.path.trim().replace(/\\/g, '/')
      if (p === '') continue
      const rel = p.startsWith('assets/') && selId !== ''
        ? '_源/配套材料/assets/' + selId + '/' + p.slice('assets/'.length)
        : p
      out.push({
        kind: 'image',
        image: b.path,
        imageUrl: contentMediaUrl(props.dir, rel),
      })
    }
    return out
  }, [parsedBlocks, props.dir, selId])

  const syncEditFromItem = (hit: DeliverableItemLite | undefined): void => {
    if (hit == null) return
    setEditTitle(hit.title)
    setOrigTitle(hit.title)
    setEditTemplate(hit.template ?? '')
    setOrigTemplate(hit.template ?? '')
    setEditAiSlots(hit.aiSlotValues ?? {})
    setOrigAiSlots(hit.aiSlotValues ?? {})
  }

  const loadFiles = async (): Promise<void> => {
    setFilesLoading(true)
    setFilesErr('')
    try {
      const j = await apiGet<{
        ok?: boolean
        outDir?: string
        dirExists?: boolean
        dir?: string
        exists?: boolean
        files?: DeliverableFileItem[]
        error?: string
      }>(API + '/deliverable/files?dialog=' + encodeURIComponent(props.dir))
      if (j.ok !== true) {
        setFilesErr(String(j.error ?? '读取成品目录失败'))
        return
      }
      setFilesDir(typeof j.outDir === 'string' ? j.outDir : (typeof j.dir === 'string' ? j.dir : fallbackOutDir))
      setDirExists(j.dirExists === true || j.exists === true)
      const nextFiles = Array.isArray(j.files) ? j.files : []
      setFiles(nextFiles)
      const validRels = new Set(nextFiles.map((f) => f.rel))
      setSelectedFileRels((prev) => prev.filter((r) => validRels.has(r)))
      if (nextFiles.length <= 1) setFilesBatchMode(false)
      setHighlightRel((prev) => (prev !== '' && !validRels.has(prev) ? '' : prev))
    } catch (e) {
      setFilesErr(e instanceof Error ? e.message : String(e))
    } finally {
      setFilesLoading(false)
    }
  }

  const isShareEnv = isMobileOrTabletShareEnv()
  const openIt = async (sub: string, body: Record<string, unknown>): Promise<void> => {
    const isOpenFile = sub === '/unit/open-file'
    const isShare = isOpenFile && body.share === true
    const isOpenDir = sub === '/unit/open-dir'
    const filePath = isOpenFile && typeof body.path === 'string' ? body.path : ''
    if (filePath !== '' && openingPath === filePath) return
    setOpenErr('')
    const startedAt = Date.now()
    const clientBridge = isOpenFile
      ? (isShare ? (hasDshmDirectFileShareBridge() || hasDshmFilePreviewBridge()) : hasDshmFilePreviewBridge())
      : (isOpenDir ? hasDshmFileLocationBridge() : false)
    if (isShare && !clientBridge) {
      const r = invokeDshmFileShare(filePath)
      if (!r.ok) setOpenErr(r.error)
      return
    }
    if (filePath !== '') {
      if (openCoolTimerRef.current != null) {
        clearTimeout(openCoolTimerRef.current)
        openCoolTimerRef.current = null
      }
      setOpeningPath(filePath)
      props.toast(
        clientBridge
          ? (isShare ? '正在打开系统预览以供分享，请稍候…' : '正在调用系统预览，请稍候…')
          : '正在调用系统程序打开，请稍候…',
      )
    }
    let keepCooldown = false
    try {
      const j = await apiPost<{
        ok?: boolean
        error?: string
        fallbackRoot?: boolean
        via?: string
        path?: string
      }>(
        API + sub,
        { dialog: props.dir, ...body, ...(clientBridge ? { clientBridge: true } : {}) },
      )
      if (j.ok !== true) {
        setOpenErr(String(j.error ?? (isShare ? '分享失败' : '打开失败')))
      } else if (j.via === 'dshm-bridge') {
        const bridgePath = typeof j.path === 'string' && j.path !== ''
          ? j.path
          : (isOpenFile ? filePath : String(body.select ?? body.dir ?? ''))
        if (isOpenFile) {
          const r = isShare ? invokeDshmFileShare(bridgePath) : invokeDshmFilePreview(bridgePath)
          if (!r.ok) {
            setOpenErr(r.error)
          } else {
            keepCooldown = filePath !== ''
            props.toast(isShare ? (r.direct === true ? '已调起系统分享' : DSHM_SHARE_SUCCESS_TOAST) : '已调起系统文档预览')
          }
        } else if (isOpenDir) {
          const r = invokeDshmFileLocation(bridgePath)
          if (!r.ok) {
            setOpenErr(r.error)
          } else if (j.fallbackRoot === true) {
            props.toast('配套材料成品目录尚未创建，已在系统文件管理中定位项目根目录')
          } else {
            props.toast('已在系统文件管理中定位')
          }
        }
      } else {
        keepCooldown = filePath !== ''
        if (j.fallbackRoot === true) {
          props.toast('配套材料成品目录尚未创建，已打开项目根目录')
        }
      }
    } catch (e) {
      setOpenErr(e instanceof Error ? e.message : String(e))
    } finally {
      if (filePath !== '') {
        if (keepCooldown) {
          const remain = Math.max(0, 2000 - (Date.now() - startedAt))
          if (remain > 0) {
            openCoolTimerRef.current = setTimeout(() => {
              setOpeningPath((cur) => (cur === filePath ? '' : cur))
              openCoolTimerRef.current = null
            }, remain)
          } else {
            setOpeningPath((cur) => (cur === filePath ? '' : cur))
          }
        } else {
          setOpeningPath((cur) => (cur === filePath ? '' : cur))
        }
      }
    }
  }

  const toggleSelectFileRel = (targetRel: string): void => {
    setSelectedFileRels((prev) => (prev.includes(targetRel) ? prev.filter((r) => r !== targetRel) : [...prev, targetRel]))
  }

  const execDeleteExportFiles = async (targets: DeliverableFileItem[]): Promise<void> => {
    if (deletingFiles || targets.length === 0) return
    setDeletingFiles(true)
    setOpenErr('')
    try {
      const payload = targets.length === 1
        ? { dialog: props.dir, file: targets[0].rel }
        : { dialog: props.dir, files: targets.map((f) => f.rel) }
      const j = await apiPost<{
        ok?: boolean
        deleted?: string[]
        failed?: Array<{ file: string; error: string }>
        error?: string
      }>(API + '/deliverable/files/delete', payload)
      const deleted = Array.isArray(j.deleted) ? j.deleted : []
      const failed = Array.isArray(j.failed) ? j.failed : []
      if (j.ok !== true && deleted.length === 0) {
        const msg = String(j.error ?? failed[0]?.error ?? '删除成品文件失败')
        setOpenErr(msg)
        props.toast(msg)
        return
      }
      if (failed.length > 0) {
        const firstErr = failed[0]?.error ?? '部分文件删除失败'
        setOpenErr('部分成品删除失败（' + String(failed.length) + ' 份）：' + firstErr)
        props.toast('已删除 ' + String(deleted.length) + ' 份，失败 ' + String(failed.length) + ' 份')
      } else {
        props.toast(deleted.length === 1 ? ('已删除成品：' + targets[0].name) : ('已删除 ' + String(deleted.length) + ' 份配套材料成品'))
      }
      const deletedSet = new Set(deleted)
      setSelectedFileRels((prev) => prev.filter((r) => !deletedSet.has(r)))
      if (highlightRel !== '' && deletedSet.has(highlightRel)) setHighlightRel('')
      setDelFileTargets(null)
      await loadFiles()
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      setOpenErr(msg)
      props.toast('删除成品文件失败：' + msg)
    } finally {
      setDeletingFiles(false)
    }
  }

  const loadPreview = async (id: string, listSnapshot?: DeliverableItemLite[]): Promise<void> => {
    const seq = ++previewReqSeqRef.current
    if (id === '') {
      if (mountedRef.current) setPreview(null)
      return
    }
    try {
      const j = await apiGet<DeliverablePreviewData & { ok?: boolean; error?: string }>(
        API + '/deliverable/preview?dialog=' + encodeURIComponent(props.dir) + '&id=' + encodeURIComponent(id),
      )
      if (!isLatestRequest({ mounted: mountedRef.current, latestSeq: previewReqSeqRef.current, currentId: selIdRef.current }, seq, id)) {
        return
      }
      if (j.ok !== true) {
        setErr(String(j.error ?? '读取配套材料预览失败'))
        return
      }
      setPreview(j)
      setEditAiSlots(j.aiSlotValues ?? {})
      setOrigAiSlots(j.aiSlotValues ?? {})
      const src = listSnapshot ?? items
      const hit = src.find((x) => x.id === id)
      if (hit != null) {
        setEditTitle(hit.title)
        setOrigTitle(hit.title)
        setEditTemplate(hit.template ?? '')
        setOrigTemplate(hit.template ?? '')
      }
    } catch (e) {
      if (!isLatestRequest({ mounted: mountedRef.current, latestSeq: previewReqSeqRef.current, currentId: selIdRef.current }, seq, id)) {
        return
      }
      setErr(e instanceof Error ? e.message : String(e))
    }
  }

  const loadFormCatalog = async (): Promise<void> => {
    try {
      const r = await apiGet<ProjectFormCatalogLite & { ok?: boolean }>(
        API + '/cover/form-catalog?dialog=' + encodeURIComponent(props.dir),
      )
      if (r.ok === true) {
        setFormCatalog({
          fields: Array.isArray(r.fields) ? r.fields : [],
          tables: Array.isArray(r.tables) ? r.tables : [],
        })
      }
    } catch { /* ignore */ }
  }

  const loadList = async (preferId = ''): Promise<void> => {
    const listSeq = ++listReqSeqRef.current
    setLoading(true)
    setErr('')
    try {
      const j = await apiGet<{
        ok?: boolean
        error?: string
        items?: DeliverableItemLite[]
        chapters?: ChapterCandidateLite[]
      }>(API + '/deliverables?dialog=' + encodeURIComponent(props.dir))
      if (!isLatestRequest({ mounted: mountedRef.current, latestSeq: listReqSeqRef.current }, listSeq)) {
        return
      }
      if (j.ok !== true) {
        setErr(String(j.error ?? '读取配套材料列表失败'))
        return
      }
      const nextItems = Array.isArray(j.items) ? j.items : []
      setItems(nextItems)
      setChapters(Array.isArray(j.chapters) ? j.chapters : [])
      const pick = preferId !== '' && nextItems.some((x) => x.id === preferId)
        ? preferId
        : (nextItems.find((x) => x.kind !== 'ppt')?.id ?? nextItems[0]?.id ?? '')
      selIdRef.current = pick
      setSelId(pick)
      const hit = nextItems.find((x) => x.id === pick)
      syncEditFromItem(hit)
      if (hit?.kind === 'ppt') {
        previewReqSeqRef.current += 1
        setPreview(null)
      } else if (pick !== '') {
        void loadPreview(pick, nextItems)
      } else {
        previewReqSeqRef.current += 1
        setPreview(null)
      }
    } catch (e) {
      if (!isLatestRequest({ mounted: mountedRef.current, latestSeq: listReqSeqRef.current }, listSeq)) {
        return
      }
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      if (isLatestRequest({ mounted: mountedRef.current, latestSeq: listReqSeqRef.current }, listSeq)) {
        setLoading(false)
      }
    }
  }

  const loadGlobalTemplates = async (): Promise<void> => {
    setTplLoading(true)
    try {
      const r = await apiGet<{ ok?: boolean; items?: DeliverableTemplateLite[] }>(API + '/deliverable-templates')
      if (r.ok === true && Array.isArray(r.items)) {
        setGlobalTemplates(r.items)
      }
    } catch { /* ignore */ } finally {
      setTplLoading(false)
    }
  }

  useEffect(() => {
    void loadFormCatalog()
    void loadList(props.initialId ?? '')
    void loadFiles()
    void loadGlobalTemplates()
  }, [props.dir, props.initialId])
  const delivModLiveRef = useRef({ dirty: false, saving: false, selId: '' })
  delivModLiveRef.current = { dirty, saving, selId }
  useEffect(() => {
    if (typeof window === 'undefined') return
    const onMutated = (): void => {
      if (delivModLiveRef.current.dirty || delivModLiveRef.current.saving) return
      void loadList(delivModLiveRef.current.selId)
      void loadFiles()
      void loadGlobalTemplates()
    }
    window.addEventListener(SW_LIBRARY_MUTATED_EVENT, onMutated)
    return () => window.removeEventListener(SW_LIBRARY_MUTATED_EVENT, onMutated)
  }, [props.dir])

  const openCreateForm = (): void => {
    setErr('')
    setNewKind('doc')
    setNewPptStarter('theme')
    setNewPptTheme('gov-blue')
    setNewPptAspect('16:9')
    setNewTitle('')
    setNewStarter('import-docx')
    setImportFile(null)
    setImportPptxFile(null)
    if (fileInputRef.current != null) fileInputRef.current.value = ''
    if (pptxFileInputRef.current != null) pptxFileInputRef.current.value = ''
    setCreateOpen(true)
    void loadGlobalTemplates()
  }

  const doInstantiateTemplate = async (tpl: DeliverableTemplateLite): Promise<void> => {
    if (creating) return
    setCreating(true)
    setErr('')
    try {
      const customTitle = newTitle.trim()
      const j = await apiPost<{ ok?: boolean; error?: string; id?: string }>(
        API + '/deliverables/create',
        {
          dialog: props.dir,
          templateId: tpl.id,
          ...(customTitle !== '' ? { title: customTitle } : {}),
        },
      )
      if (j.ok !== true || !j.id) {
        setErr(String(j.error ?? '从模板库选用失败'))
        return
      }
      setCreateOpen(false)
      props.toast('已从模板库创建配套材料「' + (customTitle || tpl.name) + '」')
      props.onBoardChanged?.()
      await loadList(j.id)
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      setCreating(false)
    }
  }

  const doDeleteGlobalTemplate = async (tpl: DeliverableTemplateLite): Promise<void> => {
    if (deletingTplId !== '') return
    setDeletingTplId(tpl.id)
    setErr('')
    try {
      const j = await apiPost<{ ok?: boolean; error?: string; items?: DeliverableTemplateLite[] }>(
        API + '/deliverable-templates/delete',
        { id: tpl.id },
      )
      if (j.ok !== true) {
        setErr(String(j.error ?? '删除全局模板失败'))
        return
      }
      if (Array.isArray(j.items)) setGlobalTemplates(j.items)
      else setGlobalTemplates((prev) => prev.filter((x) => x.id !== tpl.id))
      props.toast('已删除全局模板「' + tpl.name + '」')
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      setDeletingTplId('')
    }
  }

  const doSaveToTemplateLib = async (target?: TemplateDocItem): Promise<void> => {
    const targetId = target?.id ?? selId
    if (targetId === '' || savingToTpl) return
    const matched = items.find((it) => it.id === targetId)
    const targetName = targetId === selId ? (editTitle.trim() || matched?.title) : (target?.name || matched?.title)
    const targetTemplate = targetId === selId ? editTemplate : (matched?.template ?? '')
    setSavingToTpl(true)
    setErr('')
    try {
      const payload: Record<string, unknown> = {
        dialog: props.dir,
        id: targetId,
        name: targetName || undefined,
      }
      if (matched?.kind !== 'ppt') {
        payload.template = targetTemplate
      }
      const j = await apiPost<{
        ok?: boolean
        error?: string
        template?: DeliverableTemplateLite
      }>(API + '/deliverable-templates/save-from-project', payload)
      if (j.ok !== true || j.template == null) {
        setErr(String(j.error ?? '存入全局模板库失败'))
        return
      }
      props.toast('已存入全局模板库：「' + j.template.name + '」（已剥离项目专属数据）')
      void loadGlobalTemplates()
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      setSavingToTpl(false)
    }
  }

  const doCreate = async (): Promise<void> => {
    const title = newTitle.trim()
    if (title === '') {
      setErr('请填写材料名称')
      return
    }
    if (newKind === 'doc' && newStarter === 'import-docx' && importFile == null) {
      setErr('请先选择要导入的 Word（.docx）文件')
      return
    }
    if (newKind === 'ppt' && newPptStarter === 'import-pptx' && importPptxFile == null) {
      setErr('请先选择要导入的 PPT（.pptx）文件')
      return
    }
    if (creating) return
    setCreating(true)
    setErr('')
    try {
      if (newKind === 'ppt' && newPptStarter === 'import-pptx' && importPptxFile != null) {
        const dataUrl = await readFileAsDataUrl(importPptxFile)
        const j = await apiPost<{
          ok?: boolean
          error?: string
          id?: string
          deck?: { slides?: unknown[] }
          warnings?: string[]
        }>(API + '/deliverables/import-pptx', {
          dialog: props.dir,
          title,
          fileName: importPptxFile.name,
          data: dataUrl,
        })
        if (j.ok !== true || !j.id) {
          setErr(String(j.error ?? '导入 PPT（.pptx）失败'))
          return
        }
        setCreateOpen(false)
        const slideCnt = Array.isArray(j.deck?.slides) ? j.deck!.slides.length : 0
        const warns = Array.isArray(j.warnings) ? j.warnings : []
        const suffix = (slideCnt > 0 ? `（${slideCnt} 页）` : '') + (warns.length > 0 ? `；${warns[0]}` : '')
        props.toast('已导入 PPT 汇报「' + title + '」' + suffix)
        props.onBoardChanged?.()
        await loadList(j.id)
        return
      }

      if (newKind === 'ppt') {
        const j = await apiPost<{ ok?: boolean; error?: string; id?: string }>(
          API + '/deliverables/create',
          {
            dialog: props.dir,
            title,
            kind: 'ppt',
            themeId: newPptTheme,
            aspect: newPptAspect,
          },
        )
        if (j.ok !== true || !j.id) {
          setErr(String(j.error ?? '新建 PPT 汇报材料失败'))
          return
        }
        setCreateOpen(false)
        props.toast('已新建 PPT 汇报「' + title + '」')
        props.onBoardChanged?.()
        await loadList(j.id)
        return
      }

      if (newStarter === 'import-docx' && importFile != null) {
        const dataUrl = await readFileAsDataUrl(importFile)
        const j = await apiPost<{
          ok?: boolean
          error?: string
          id?: string
          stats?: { paragraphs?: number; tables?: number; images?: number }
        }>(API + '/deliverables/import', {
          dialog: props.dir,
          title,
          filename: importFile.name,
          data: dataUrl,
        })
        if (j.ok !== true || !j.id) {
          setErr(String(j.error ?? '导入 Word 配套材料失败'))
          return
        }
        setCreateOpen(false)
        const st = j.stats
        const statHint = st != null
          ? `（${st.paragraphs ?? 0} 段 / ${st.tables ?? 0} 表 / ${st.images ?? 0} 图）`
          : ''
        props.toast('已导入配套材料「' + title + '」' + statHint)
        props.onBoardChanged?.()
        await loadList(j.id)
        return
      }

      const j = await apiPost<{
        ok?: boolean
        error?: string
        id?: string
      }>(API + '/deliverables/create', {
        dialog: props.dir,
        title,
        starter: newStarter === 'full-ai' ? 'full-ai' : 'blank',
      })
      if (j.ok !== true || !j.id) {
        setErr(String(j.error ?? '新建配套材料失败'))
        return
      }
      setCreateOpen(false)
      props.toast('已新建配套材料「' + title + '」')
      props.onBoardChanged?.()
      await loadList(j.id)
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      setCreating(false)
    }
  }

  const saveConfig = async (overrides?: { title?: string; silent?: boolean }): Promise<boolean> => {
    if (selId === '' || saving) return false
    const savingId = selId
    const submittedTemplate = editTemplate
    const submittedAiSlots = editAiSlots
    const nextTitle = (overrides?.title !== undefined ? overrides.title : editTitle).trim()
    const finalTitle = nextTitle || origTitle
    setSaving(true)
    setErr('')
    try {
      const j = await apiPost<{ ok?: boolean; error?: string; item?: DeliverableItemLite; preview?: DeliverablePreviewData }>(
        API + '/deliverables/update',
        {
          dialog: props.dir,
          id: savingId,
          title: nextTitle || undefined,
          mode: 'template',
          template: submittedTemplate,
          aiSlots: submittedAiSlots,
        },
      )
      if (!mountedRef.current) return j.ok === true
      if (j.ok !== true) {
        setErr(String(j.error ?? '保存配套材料失败'))
        return false
      }
      if (j.item != null) {
        setItems((prev) => prev.map((it) => (it.id === savingId ? j.item! : it)))
      }
      const commit = shouldCommitSaveResult({
        mounted: mountedRef.current,
        savingId,
        currentId: selIdRef.current,
      })
      if (commit.canApplyMeta) {
        if (j.preview != null) setPreview(j.preview)
        setEditTitle(finalTitle)
        setOrigTitle(finalTitle)
        setOrigTemplate(submittedTemplate)
        setOrigAiSlots(submittedAiSlots)
      }
      if (overrides?.silent !== true) {
        props.toast('已保存配套材料')
      }
      props.onBoardChanged?.()
      return true
    } catch (e) {
      if (mountedRef.current) {
        setErr(e instanceof Error ? e.message : String(e))
      }
      return false
    } finally {
      if (mountedRef.current) {
        setSaving(false)
      }
    }
  }

  const doGenerate = async (slotKey = ''): Promise<void> => {
    if (selId === '') return
    if (slotKey === '' && generatingAll) return
    if (slotKey !== '' && generatingKeys.includes(slotKey)) return
    setErr('')
    if (slotKey === '') setGeneratingAll(true)
    else setGeneratingKeys((prev) => [...prev, slotKey])
    try {
      const j = await apiPost<{
        ok?: boolean
        error?: string
        generatedKeys?: string[]
        errors?: Array<{ key: string; error: string }>
        aiSlotValues?: Record<string, string>
        item?: DeliverableItemLite
        preview?: DeliverablePreviewData
      }>(API + '/deliverable/generate', {
        dialog: props.dir,
        id: selId,
        title: editTitle.trim() || undefined,
        template: editTemplate,
        ...(slotKey !== '' ? { slotKey } : {}),
      })
      if (j.preview != null) setPreview(j.preview)
      if (j.aiSlotValues != null) {
        setEditAiSlots(j.aiSlotValues)
        setOrigAiSlots(j.aiSlotValues)
      }
      if (j.item != null) {
        setItems((prev) => prev.map((it) => (it.id === selId ? j.item! : it)))
      }
      setOrigTitle(editTitle.trim() || origTitle)
      setOrigTemplate(editTemplate)
      if (j.ok !== true) {
        setErr(String(j.error ?? 'AI 生成内容失败'))
        return
      }
      const genCount = Array.isArray(j.generatedKeys) ? j.generatedKeys.length : 0
      if (slotKey !== '') {
        props.toast('已完成 AI段落「' + slotKey + '」重新生成')
      } else {
        props.toast('已完成 AI 生成内容（' + String(genCount) + ' 块）')
      }
      props.onBoardChanged?.()
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      if (slotKey === '') setGeneratingAll(false)
      else setGeneratingKeys((prev) => prev.filter((k) => k !== slotKey))
    }
  }

  const doDelete = async (id: string): Promise<void> => {
    if (id === '' || saving) return
    setSaving(true)
    setErr('')
    try {
      const j = await apiPost<{ ok?: boolean; error?: string }>(
        API + '/deliverables/delete',
        { dialog: props.dir, id, force: true },
      )
      if (j.ok !== true) {
        setErr(String(j.error ?? '删除配套材料失败'))
        return
      }
      props.toast('已删除配套材料')
      props.onBoardChanged?.()
      await loadList()
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      setSaving(false)
    }
  }

  const doExportDocx = async (): Promise<void> => {
    if (selId === '' || exporting !== '') return
    if (dirty) await saveConfig({ silent: true })
    setExporting('docx')
    setErr('')
    try {
      const j = await apiPost<{ ok?: boolean; error?: string; relPath?: string }>(
        API + '/deliverable/export-docx',
        { dialog: props.dir, id: selId },
      )
      if (j.ok !== true || !j.relPath) {
        setErr(String(j.error ?? '导出 Word 失败'))
        return
      }
      setHighlightRel(j.relPath)
      props.toast('已导出 Word：' + j.relPath)
      await loadFiles()
      setFilesOpen(true)
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      setExporting('')
    }
  }

  const doExportPdf = async (): Promise<void> => {
    if (selId === '' || exporting !== '') return
    if (dirty) await saveConfig({ silent: true })
    setExporting('pdf')
    setErr('')
    try {
      const j = await apiPost<{ ok?: boolean; error?: string; relPdf?: string }>(
        API + '/deliverable/export-pdf',
        { dialog: props.dir, id: selId },
      )
      if (j.ok !== true || !j.relPdf) {
        setErr(String(j.error ?? '导出 PDF 失败（请确认本机已安装 Word / WPS / LibreOffice）'))
        return
      }
      setHighlightRel(j.relPdf)
      props.toast('已导出 PDF：' + j.relPdf)
      await loadFiles()
      setFilesOpen(true)
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      setExporting('')
    }
  }

  const renderCreateForm = (): unknown => h('div', {
    style: {
      maxWidth: '720px',
      width: '100%',
      margin: '16px auto',
      background: '#fff',
      border: '1px solid #e2e8f0',
      borderRadius: '10px',
      padding: '20px 22px',
      display: 'flex',
      flexDirection: 'column',
      gap: '16px',
      boxShadow: '0 2px 10px rgba(15,23,42,.04)',
    },
  },
    h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between' } },
      h('div', null,
        h('div', { style: { fontSize: '15px', fontWeight: 700, color: '#0f172a' } }, '新建配套材料'),
        h('div', { className: 'sw-dim', style: { fontSize: '12px', marginTop: '2px' } },
          newKind === 'ppt'
            ? '支持 16:9 / 16:10 / 4:3 画面比例与多套内置及自定义品牌主题，可按关联章节智能拆页生成或导入现有 PPT 在线编辑。'
            : '默认走「自由排版（沿用文档自身格式）」，支持导入 Word 直编并随时插入表单变量、动态表格与 AI段落。'),
      ),
      items.length > 0
        ? h('button', { type: 'button', className: 'sw-btn', onClick: () => setCreateOpen(false) }, '返回列表')
        : null,
    ),
    // 交付物形态分段切换：Word 文档 | PPT 汇报
    h('div', { style: { display: 'flex', alignItems: 'center', gap: '10px' } },
      h('span', { style: { fontSize: '12px', fontWeight: 600, color: '#334155' } }, '材料类型'),
      h('div', {
        role: 'tablist',
        'aria-label': '配套材料类型',
        style: {
          display: 'inline-flex',
          background: '#f1f5f9',
          padding: '3px',
          borderRadius: '8px',
          border: '1px solid #e2e8f0',
          gap: '3px',
        },
      },
        h('button', {
          type: 'button',
          role: 'tab',
          'aria-selected': newKind === 'doc',
          onClick: () => { setNewKind('doc'); setErr('') },
          style: {
            padding: '5px 14px',
            borderRadius: '6px',
            border: 'none',
            cursor: 'pointer',
            fontSize: '12.5px',
            fontWeight: newKind === 'doc' ? 700 : 500,
            background: newKind === 'doc' ? '#ffffff' : 'transparent',
            color: newKind === 'doc' ? '#0f172a' : '#64748b',
            boxShadow: newKind === 'doc' ? '0 1px 2px rgba(15,23,42,0.08)' : 'none',
          },
        }, 'Word 文档'),
        h('button', {
          type: 'button',
          role: 'tab',
          'aria-selected': newKind === 'ppt',
          onClick: () => { setNewKind('ppt'); setErr('') },
          style: {
            padding: '5px 14px',
            borderRadius: '6px',
            border: 'none',
            cursor: 'pointer',
            fontSize: '12.5px',
            fontWeight: newKind === 'ppt' ? 700 : 500,
            background: newKind === 'ppt' ? '#ffffff' : 'transparent',
            color: newKind === 'ppt' ? '#0f172a' : '#64748b',
            boxShadow: newKind === 'ppt' ? '0 1px 2px rgba(15,23,42,0.08)' : 'none',
          },
        }, 'PPT 汇报'),
      ),
    ),
    newKind === 'ppt'
      ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: '12px' } },
        h('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px' } },
          h('label', { style: { fontSize: '12px', fontWeight: 600, color: '#334155' } }, '起步方式'),
          h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: '10px' } },
            h('button', {
              type: 'button',
              onClick: () => { setNewPptStarter('theme'); setErr('') },
              style: {
                textAlign: 'left',
                padding: '12px',
                borderRadius: '8px',
                cursor: 'pointer',
                border: newPptStarter === 'theme' ? '1.5px solid #2563eb' : '1px solid #cbd5e1',
                background: newPptStarter === 'theme' ? '#eff6ff' : '#fff',
              },
            },
              h('div', { style: { fontWeight: 600, fontSize: '13px', color: '#0f172a' } }, '选主题新建'),
              h('div', { className: 'sw-dim', style: { fontSize: '11.5px', marginTop: '4px', lineHeight: 1.5 } },
                '选定画面比例与风格主题快速起步，支持按章节智能拆页与单页 AI 生成。'),
            ),
            h('button', {
              type: 'button',
              onClick: () => { setNewPptStarter('import-pptx'); setErr('') },
              style: {
                textAlign: 'left',
                padding: '12px',
                borderRadius: '8px',
                cursor: 'pointer',
                border: newPptStarter === 'import-pptx' ? '1.5px solid #2563eb' : '1px solid #cbd5e1',
                background: newPptStarter === 'import-pptx' ? '#eff6ff' : '#fff',
              },
            },
              h('div', { style: { fontWeight: 600, fontSize: '13px', color: '#0f172a' } }, '导入 PPT（.pptx）'),
              h('div', { className: 'sw-dim', style: { fontSize: '11.5px', marginTop: '4px', lineHeight: 1.5 } },
                '导入现有 .pptx 汇报稿，自动识别画面比例、页面结构、表格与配图并直接在线编辑。'),
            ),
            h('button', {
              type: 'button',
              onClick: () => { setNewPptStarter('from-template'); setErr(''); void loadGlobalTemplates() },
              style: {
                textAlign: 'left',
                padding: '12px',
                borderRadius: '8px',
                cursor: 'pointer',
                border: newPptStarter === 'from-template' ? '1.5px solid #2563eb' : '1px solid #cbd5e1',
                background: newPptStarter === 'from-template' ? '#eff6ff' : '#fff',
              },
            },
              h('div', { style: { fontWeight: 600, fontSize: '13px', color: '#0f172a' } },
                '从模板库选用' + (pptTemplates.length > 0 ? '（' + String(pptTemplates.length) + '）' : '')),
              h('div', { className: 'sw-dim', style: { fontSize: '11.5px', marginTop: '4px', lineHeight: 1.5 } },
                '从跨项目全局 PPT 模板库一键选用，自动继承模板比例、页面骨架与配图。'),
            ),
          ),
        ),
        newPptStarter === 'theme'
          ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: '10px' } },
            h('div', { style: { display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' } },
              h('span', { style: { fontSize: '12px', fontWeight: 600, color: '#334155' } }, '画面比例'),
              h('div', {
                role: 'radiogroup',
                'aria-label': 'PPT 画面比例',
                style: { display: 'inline-flex', background: '#f1f5f9', padding: '3px', borderRadius: '8px', border: '1px solid #e2e8f0', gap: '3px' },
              },
                ...PPT_ASPECT_RATIOS.map((ar) => {
                  const on = newPptAspect === ar
                  const sp = PPT_ASPECT_SPECS[ar]
                  return h('button', {
                    key: ar,
                    type: 'button',
                    role: 'radio',
                    'aria-checked': on,
                    title: sp.desc,
                    onClick: () => setNewPptAspect(ar),
                    style: {
                      padding: '4px 12px',
                      borderRadius: '6px',
                      border: 'none',
                      cursor: 'pointer',
                      fontSize: '12px',
                      fontWeight: on ? 700 : 500,
                      background: on ? '#ffffff' : 'transparent',
                      color: on ? '#0f172a' : '#64748b',
                      boxShadow: on ? '0 1px 2px rgba(15,23,42,0.08)' : 'none',
                    },
                  }, sp.label)
                }),
              ),
              h('span', { className: 'sw-dim', style: { fontSize: '11.5px' } }, PPT_ASPECT_SPECS[newPptAspect].desc),
            ),
            h('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px' } },
              h('label', { style: { fontSize: '12px', fontWeight: 600, color: '#334155' } }, '选择初始风格主题（后续可随时一键换肤）'),
              h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: '10px' } },
              ...PPT_THEME_LIST.map((t) => {
                const on = newPptTheme === t.id
                return h('button', {
                  key: t.id,
                  type: 'button',
                  onClick: () => setNewPptTheme(t.id),
                  style: {
                    textAlign: 'left',
                    padding: '12px',
                    borderRadius: '8px',
                    cursor: 'pointer',
                    border: on ? '1.5px solid #2563eb' : '1px solid #cbd5e1',
                    background: on ? '#eff6ff' : '#ffffff',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '6px',
                  },
                },
                  h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px' } },
                    h('span', { style: { width: '16px', height: '16px', borderRadius: '4px', background: t.primary, display: 'inline-block' } }),
                    h('span', { style: { width: '10px', height: '10px', borderRadius: '50%', background: t.accent, display: 'inline-block' } }),
                    h('span', { style: { fontWeight: 700, fontSize: '13px', color: '#0f172a' } }, t.name),
                  ),
                  h('div', { className: 'sw-dim', style: { fontSize: '11.5px', lineHeight: 1.45 } }, t.desc),
                )
              }),
              ),
            ),
          )
          : newPptStarter === 'import-pptx'
            ? h('div', {
              style: {
                display: 'flex',
                flexDirection: 'column',
                gap: '8px',
                padding: '12px 14px',
                border: '1px dashed #93c5fd',
                borderRadius: '8px',
                background: '#f8fafc',
              },
            },
              h('div', { style: { display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' } },
                h('label', {
                  className: 'sw-btn',
                  style: { cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: '6px' },
                },
                  importPptxFile == null ? '选择 .pptx 文件' : '更换 .pptx 文件',
                  h('input', {
                    ref: pptxFileInputRef,
                    type: 'file',
                    accept: '.pptx',
                    style: { display: 'none' },
                    onChange: (e: { target: { files: FileList | null } }) => {
                      const f = e.target.files?.[0] ?? null
                      setImportPptxFile(f)
                      setErr('')
                      if (f != null && newTitle.trim() === '') {
                        setNewTitle(f.name.replace(/\.pptx$/i, ''))
                      }
                    },
                  }),
                ),
                importPptxFile != null
                  ? h('span', { style: { fontSize: '12.5px', color: '#0f172a', fontWeight: 500 } },
                    importPptxFile.name + '（' + fmtBytes(importPptxFile.size) + '）')
                  : h('span', { className: 'sw-dim', style: { fontSize: '12px' } },
                    '选择本地 .pptx 汇报文件，将自动用文件名预填材料名称'),
              ),
            )
            : h('div', {
              style: {
                display: 'flex',
                flexDirection: 'column',
                gap: '8px',
                padding: '12px 14px',
                border: '1px solid #cbd5e1',
                borderRadius: '8px',
                background: '#f8fafc',
              },
            },
              h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between' } },
                h('span', { style: { fontSize: '12px', fontWeight: 600, color: '#334155' } },
                  '全局 PPT 模板库（点击即实例化到本项目）'),
                h('button', {
                  type: 'button',
                  className: 'sw-mini',
                  disabled: tplLoading,
                  onClick: () => { void loadGlobalTemplates() },
                }, tplLoading ? '刷新中…' : '刷新'),
              ),
              tplLoading && pptTemplates.length === 0
                ? h('div', { className: 'sw-dim', style: { fontSize: '12px', padding: '8px 0' } }, '正在读取全局模板库…')
                : pptTemplates.length === 0
                  ? h('div', { className: 'sw-dim', style: { fontSize: '12px', lineHeight: 1.6, padding: '6px 0' } },
                    '全局模板库暂无 PPT 模板。可在首页「配套材料」导入 .pptx / 新建 PPT 模板，或在项目内 PPT 顶栏点击「存入模板库」。')
                  : h('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px', maxHeight: '220px', overflow: 'auto' } },
                    ...pptTemplates.map((tpl) => h('div', {
                      key: tpl.id,
                      style: {
                        display: 'flex',
                        alignItems: 'center',
                        gap: '8px',
                        padding: '8px 10px',
                        borderRadius: '6px',
                        background: '#fff',
                        border: '1px solid #e2e8f0',
                      },
                    },
                      h('div', {
                        style: { flex: 1, minWidth: 0, cursor: creating ? 'default' : 'pointer' },
                        onClick: () => { if (!creating) void doInstantiateTemplate(tpl) },
                      },
                        h('div', { style: { display: 'flex', alignItems: 'center', gap: '6px' } },
                          h('span', { style: { fontSize: '13px', fontWeight: 600, color: '#0f172a' } }, tpl.name),
                          h('span', { className: 'sw-badge' }, String(tpl.slideCount ?? 0) + ' 页'),
                        ),
                        tpl.description
                          ? h('div', { className: 'sw-dim', style: { fontSize: '11.5px', marginTop: '2px' } }, tpl.description)
                          : null,
                      ),
                      h('button', {
                        type: 'button',
                        className: 'sw-mini',
                        disabled: creating,
                        onClick: () => { void doInstantiateTemplate(tpl) },
                      }, creating ? '创建中…' : '选用'),
                      h('button', {
                        type: 'button',
                        className: 'sw-mini danger',
                        disabled: deletingTplId === tpl.id || creating,
                        title: '从全局模板库删除此模板（不影响已有项目副本）',
                        onClick: () => { void doDeleteGlobalTemplate(tpl) },
                      }, deletingTplId === tpl.id ? '删除中…' : '删除'),
                    )),
                  ),
            ),
      )
      : h('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px' } },
      h('label', { style: { fontSize: '12px', fontWeight: 600, color: '#334155' } }, '起步方式'),
      h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: '10px' } },
        h('button', {
          type: 'button',
          onClick: () => setNewStarter('import-docx'),
          style: {
            textAlign: 'left',
            padding: '12px',
            borderRadius: '8px',
            cursor: 'pointer',
            border: newStarter === 'import-docx' ? '1.5px solid #2563eb' : '1px solid #cbd5e1',
            background: newStarter === 'import-docx' ? '#eff6ff' : '#fff',
          },
        },
          h('div', { style: { fontWeight: 600, fontSize: '13px', color: '#0f172a' } }, '导入 Word（.docx）'),
          h('div', { className: 'sw-dim', style: { fontSize: '11.5px', marginTop: '4px', lineHeight: 1.5 } },
            '完整保留原文档字体、字号、对齐、表格、分页与图片，导入后直接可视化编辑。'),
        ),
        h('button', {
          type: 'button',
          onClick: () => { setNewStarter('from-template'); void loadGlobalTemplates() },
          style: {
            textAlign: 'left',
            padding: '12px',
            borderRadius: '8px',
            cursor: 'pointer',
            border: newStarter === 'from-template' ? '1.5px solid #2563eb' : '1px solid #cbd5e1',
            background: newStarter === 'from-template' ? '#eff6ff' : '#fff',
          },
        },
          h('div', { style: { fontWeight: 600, fontSize: '13px', color: '#0f172a' } },
            '从模板库选用' + (docTemplates.length > 0 ? '（' + String(docTemplates.length) + '）' : '')),
          h('div', { className: 'sw-dim', style: { fontSize: '11.5px', marginTop: '4px', lineHeight: 1.5 } },
            '从跨项目全局配套材料模板库一键实例化（自动复制图片与版式）。'),
        ),
        h('button', {
          type: 'button',
          onClick: () => setNewStarter('blank'),
          style: {
            textAlign: 'left',
            padding: '12px',
            borderRadius: '8px',
            cursor: 'pointer',
            border: newStarter === 'blank' ? '1.5px solid #2563eb' : '1px solid #cbd5e1',
            background: newStarter === 'blank' ? '#eff6ff' : '#fff',
          },
        },
          h('div', { style: { fontWeight: 600, fontSize: '13px', color: '#0f172a' } }, '空白文档'),
          h('div', { className: 'sw-dim', style: { fontSize: '11.5px', marginTop: '4px', lineHeight: 1.5 } },
            '从简洁的标题与正文起步，不强套章节编号，随时插入表单变量、表格与 AI段落。'),
        ),
        h('button', {
          type: 'button',
          onClick: () => setNewStarter('full-ai'),
          style: {
            textAlign: 'left',
            padding: '12px',
            borderRadius: '8px',
            cursor: 'pointer',
            border: newStarter === 'full-ai' ? '1.5px solid #2563eb' : '1px solid #cbd5e1',
            background: newStarter === 'full-ai' ? '#eff6ff' : '#fff',
          },
        },
          h('div', { style: { fontWeight: 600, fontSize: '13px', color: '#0f172a' } }, 'AI 全文生成'),
          h('div', { className: 'sw-dim', style: { fontSize: '11.5px', marginTop: '4px', lineHeight: 1.5 } },
            '预置 1 个覆盖全文的 AI段落，可直接填写提示词与依赖章节并一键生成。'),
        ),
      ),
    ),
    newKind === 'doc' && newStarter === 'from-template'
      ? h('div', {
        style: {
          display: 'flex',
          flexDirection: 'column',
          gap: '8px',
          padding: '12px 14px',
          border: '1px solid #cbd5e1',
          borderRadius: '8px',
          background: '#f8fafc',
        },
      },
        h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between' } },
          h('span', { style: { fontSize: '12px', fontWeight: 600, color: '#334155' } },
            '全局配套材料模板库（点击即实例化到本项目）'),
          h('button', {
            type: 'button',
            className: 'sw-mini',
            disabled: tplLoading,
            onClick: () => { void loadGlobalTemplates() },
          }, tplLoading ? '刷新中…' : '刷新'),
        ),
        tplLoading && docTemplates.length === 0
          ? h('div', { className: 'sw-dim', style: { fontSize: '12px', padding: '8px 0' } }, '正在读取全局模板库…')
          : docTemplates.length === 0
            ? h('div', { className: 'sw-dim', style: { fontSize: '12px', lineHeight: 1.6, padding: '6px 0' } },
              '全局模板库暂无 Word 模板。可在已有配套材料顶部点击「存入模板库」沉淀模板，或在首页「配套材料」导入 .docx 模板。')
            : h('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px', maxHeight: '220px', overflow: 'auto' } },
              ...docTemplates.map((tpl) => {
                return h('div', {
                  key: tpl.id,
                  style: {
                    display: 'flex',
                    alignItems: 'center',
                    gap: '8px',
                    padding: '8px 10px',
                    borderRadius: '6px',
                    background: '#fff',
                    border: '1px solid #e2e8f0',
                  },
                },
                  h('div', {
                    style: { flex: 1, minWidth: 0, cursor: creating ? 'default' : 'pointer' },
                    onClick: () => { if (!creating) void doInstantiateTemplate(tpl) },
                  },
                    h('div', { style: { fontSize: '13px', fontWeight: 600, color: '#0f172a' } }, tpl.name),
                    tpl.description
                      ? h('div', { className: 'sw-dim', style: { fontSize: '11.5px', marginTop: '2px' } }, tpl.description)
                      : null,
                  ),
                  h('button', {
                    type: 'button',
                    className: 'sw-mini',
                    disabled: creating,
                    onClick: () => { void doInstantiateTemplate(tpl) },
                  }, creating ? '创建中…' : '选用'),
                  h('button', {
                    type: 'button',
                    className: 'sw-mini danger',
                    disabled: deletingTplId === tpl.id || creating,
                    title: '从全局模板库删除此模板（不影响已有项目副本）',
                    onClick: () => { void doDeleteGlobalTemplate(tpl) },
                  }, deletingTplId === tpl.id ? '删除中…' : '删除'),
                )
              }),
            ),
      )
      : null,
    newKind === 'doc' && newStarter === 'import-docx'
      ? h('div', {
        style: {
          display: 'flex',
          flexDirection: 'column',
          gap: '8px',
          padding: '12px 14px',
          border: '1px dashed #93c5fd',
          borderRadius: '8px',
          background: '#f8fafc',
        },
      },
        h('div', { style: { display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' } },
          h('label', {
            className: 'sw-btn',
            style: { cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: '6px' },
          },
            importFile == null ? '选择 .docx 文件' : '更换 .docx 文件',
            h('input', {
              ref: fileInputRef,
              type: 'file',
              accept: '.docx',
              style: { display: 'none' },
              onChange: (e: { target: { files: FileList | null } }) => {
                const f = e.target.files?.[0] ?? null
                setImportFile(f)
                setErr('')
                if (f != null && newTitle.trim() === '') {
                  setNewTitle(f.name.replace(/\.docx$/i, ''))
                }
              },
            }),
          ),
          importFile != null
            ? h('span', { style: { fontSize: '12.5px', color: '#0f172a', fontWeight: 500 } },
              importFile.name + '（' + fmtBytes(importFile.size) + '）')
            : h('span', { className: 'sw-dim', style: { fontSize: '12px' } },
              '选择本地 .docx 文档，将自动用文件名预填材料名称'),
        ),
      )
      : null,
    h('div', { style: { display: 'flex', flexDirection: 'column', gap: '5px' } },
      h('label', { style: { fontSize: '12px', fontWeight: 600, color: '#334155' } },
        ((newKind === 'doc' && newStarter === 'from-template') || (newKind === 'ppt' && newPptStarter === 'from-template'))
          ? '材料名称（可选，留空沿用模板名）'
          : '材料名称 *'),
      h('input', {
        className: 'sw-input',
        value: newTitle,
        placeholder: ((newKind === 'doc' && newStarter === 'from-template') || (newKind === 'ppt' && newPptStarter === 'from-template'))
          ? '留空则直接使用所选模板名称'
          : (newKind === 'ppt'
            ? '例如：专家评审汇报 PPT、立项论证汇报材料'
            : '例如：专家评审汇报材料、立项申请表、投资概算摘要'),
        onInput: (e: { target: { value: string } }) => setNewTitle(e.target.value),
      }),
    ),
    h('div', { style: { display: 'flex', justifyContent: 'flex-end', gap: '8px', paddingTop: '4px' } },
      items.length > 0
        ? h('button', { type: 'button', className: 'sw-btn', disabled: creating, onClick: () => setCreateOpen(false) }, '取消')
        : null,
      ((newKind === 'doc' && newStarter === 'from-template') || (newKind === 'ppt' && newPptStarter === 'from-template'))
        ? null
        : h('button', {
          type: 'button',
          className: 'sw-btn pri',
          disabled: creating
            || newTitle.trim() === ''
            || (newKind === 'doc' && newStarter === 'import-docx' && importFile == null)
            || (newKind === 'ppt' && newPptStarter === 'import-pptx' && importPptxFile == null),
          onClick: () => { void doCreate() },
        }, creating
          ? (newKind === 'ppt'
            ? (newPptStarter === 'import-pptx' ? '正在解析 PPTX…' : '创建中…')
            : (newStarter === 'import-docx' ? '正在解析 Word…' : '创建中…'))
          : (newKind === 'ppt'
            ? (newPptStarter === 'import-pptx' ? '导入并进入 PPT 编辑' : '创建并进入 PPT 编辑')
            : (newStarter === 'import-docx' ? '导入并进入编辑' : '创建配套材料'))),
    ),
  )

  const renderFilesDrawer = (): unknown => {
    if (!filesOpen) return null
    const selectedSet = new Set(selectedFileRels)
    const selectedItems = files.filter((f) => selectedSet.has(f.rel))
    const allSelected = files.length > 0 && selectedItems.length === files.length
    const latestAbs = files[0]?.abs ?? ''
    const selectOldFiles = (): void => {
      const latestStem = (files[0]?.name ?? '').replace(/\.(docx|pdf|pptx)$/i, '')
      const olderByBatch = files.filter((f) => {
        if (f.abs === latestAbs) return false
        const stem = f.name.replace(/\.(docx|pdf|pptx)$/i, '')
        return stem !== latestStem
      })
      const picked = olderByBatch.length > 0
        ? olderByBatch
        : files.filter((f) => f.abs !== latestAbs)
      setSelectedFileRels(picked.map((f) => f.rel))
    }
    const toggleSelectAll = (): void => {
      if (allSelected) setSelectedFileRels([])
      else setSelectedFileRels(files.map((f) => f.rel))
    }
    const drawerPanel = h('div', {
      className: 'sw-deliv-drawer' + (isCompact ? ' is-overlay' : ''),
      'aria-label': '导出成品抽屉',
    },
      h('div', { className: 'sw-asm-head' },
        h('label', null, '导出成品（' + String(files.length) + '）'),
        h('span', { className: 'sw-grow' }),
        isShareEnv
          ? null
          : h('button', {
            type: 'button',
            className: 'sw-mini',
            title: dirExists ? '打开配套材料成品目录：' + filesDir : '成品目录尚未创建，点击将打开项目根目录：' + filesDir,
            onClick: () => { void openIt('/unit/open-dir', { dir: filesDir, fallbackRoot: true }) },
          }, '打开目录'),
        files.length > 1
          ? h('button', {
            type: 'button',
            className: 'sw-mini',
            disabled: deletingFiles,
            title: filesBatchMode ? '退出批量管理模式' : '批量勾选并清理旧版配套材料成品',
            onClick: () => {
              if (filesBatchMode) {
                setFilesBatchMode(false)
                setSelectedFileRels([])
              } else {
                setFilesBatchMode(true)
              }
            },
          }, filesBatchMode ? '退出管理' : '批量管理')
          : null,
        h('button', {
          type: 'button',
          className: 'sw-mini',
          title: '收起导出成品面板',
          onClick: () => setFilesOpen(false),
        }, '收起'),
      ),
      h('div', { className: 'sw-deliv-drawer-body' },
        filesBatchMode && files.length > 1
        ? h('div', { className: 'sw-asm-batch' },
          h('span', { className: 'sw-asm-batch-cnt' }, '已选 ' + String(selectedItems.length) + ' 份'),
          h('button', {
            type: 'button',
            className: 'sw-mini',
            disabled: deletingFiles,
            title: '勾选除最新批次外的旧成品',
            onClick: selectOldFiles,
          }, '选中旧稿'),
          h('button', {
            type: 'button',
            className: 'sw-mini',
            disabled: deletingFiles,
            onClick: toggleSelectAll,
          }, allSelected ? '清空' : '全选'),
          h('span', { className: 'sw-grow' }),
          h('button', {
            type: 'button',
            className: 'sw-mini danger solid',
            disabled: selectedItems.length === 0 || deletingFiles,
            onClick: () => setDelFileTargets(selectedItems),
          }, '删除选中 (' + String(selectedItems.length) + ')'),
        )
        : null,
      filesErr !== '' ? h('div', { className: 'sw-create-err', role: 'alert' }, filesErr) : null,
      openErr !== '' ? h('div', { className: 'sw-create-err', role: 'alert' }, openErr) : null,
      filesLoading && files.length === 0
        ? h('div', { className: 'sw-form-hint' }, '正在扫描成品目录…')
        : files.length === 0
          ? h('div', { className: 'sw-form-hint', style: { lineHeight: 1.6 } },
            dirExists
              ? '成果/配套材料 目录下暂无 .docx / .pdf / .pptx 成品文件。'
              : '成品目录尚未创建，点击「导出 Word / PDF / PPTX」即可生成。')
          : h('div', { className: 'sw-asm-list', style: { maxHeight: 'none', flex: 1 } },
            ...files.map((f, idx) => {
              const lower = f.name.toLowerCase()
              const isPdf = f.ext.toLowerCase() === '.pdf' || lower.endsWith('.pdf')
              const isPptx = f.ext.toLowerCase() === '.pptx' || lower.endsWith('.pptx')
              const extLabel = isPdf ? 'PDF' : (isPptx ? 'PPTX' : 'Word')
              const extCls = isPdf ? 'sw-asm-ext-pdf' : 'sw-asm-ext-word'
              const isHighlighted = highlightRel !== '' && f.rel === highlightRel
              const tag = isHighlighted ? '本次导出' : (idx === 0 ? '最新' : '')
              const checked = filesBatchMode && selectedSet.has(f.rel)
              const rowCls = 'sw-asm-row' + (checked ? ' selected' : (isHighlighted ? ' hl' : ''))
              return h('div', {
                key: f.abs,
                className: rowCls,
                title: f.rel,
              },
                filesBatchMode
                  ? h('input', {
                    type: 'checkbox',
                    className: 'sw-asm-chk',
                    checked,
                    disabled: deletingFiles,
                    'aria-label': '选中 ' + f.name,
                    onChange: () => toggleSelectFileRel(f.rel),
                  })
                  : null,
                h('div', { className: 'sw-asm-row-main' },
                  h('div', { className: 'sw-asm-row-top' },
                    h('span', { className: 'sw-asm-ext ' + extCls }, extLabel),
                    h('span', { className: 'sw-asm-name' }, f.name),
                    tag === '' ? null : h('span', { className: 'sw-asm-tag' }, tag),
                  ),
                  h('div', { className: 'sw-asm-meta' }, fmtMin(f.mtime) + ' · ' + fmtBytes(f.bytes)),
                ),
                h('div', { className: 'sw-asm-acts' },
                  h('button', {
                    type: 'button',
                    className: 'sw-mini',
                    disabled: openingPath === f.abs,
                    title: '用系统默认程序打开这份 ' + extLabel,
                    onClick: () => { void openIt('/unit/open-file', { path: f.abs }) },
                  }, openingPath === f.abs ? '打开中…' : '打开'),
                  h('button', {
                    type: 'button',
                    className: 'sw-mini',
                    title: '下载这份 ' + extLabel + ' 到本地',
                    onClick: () => {
                      const url = API + '/unit/download-file?dialog=' + encodeURIComponent(props.dir) + '&rel=' + encodeURIComponent(f.rel.replace(/\\/g, '/'))
                      const a = document.createElement('a')
                      a.href = url
                      a.download = f.name
                      a.style.display = 'none'
                      document.body.appendChild(a)
                      a.click()
                      a.remove()
                    },
                  }, '下载'),
                  h('button', {
                    type: 'button',
                    className: 'sw-mini',
                    disabled: isShareEnv && openingPath === f.abs,
                    ...(isShareEnv
                      ? { title: '调起系统预览窗，点预览窗左下角「分享」即可发送' }
                      : { title: '在文件夹中显示' }),
                    onClick: () => {
                      if (isShareEnv) {
                        void openIt('/unit/open-file', { path: f.abs, share: true })
                      } else {
                        void openIt('/unit/open-dir', { select: f.abs })
                      }
                    },
                  }, isShareEnv ? '分享' : '定位'),
                  h('button', {
                    type: 'button',
                    className: 'sw-mini sw-asm-del',
                    disabled: deletingFiles,
                    title: '从磁盘删除这份配套材料成品',
                    onClick: () => setDelFileTargets([f]),
                  }, '删除'),
                ),
              )
            }),
          ),
      ),
    )
    if (isCompact) {
      return h(SideDrawer, {
        open: filesOpen,
        side: 'right',
        width: 'min(88vw, 380px)',
        ariaLabel: '导出成品抽屉',
        onClose: () => setFilesOpen(false),
      }, drawerPanel)
    }
    return drawerPanel
  }

  const doRename = (id: string, nextName: string): void => {
    const target = items.find((it) => it.id === id)
    if (target == null) return
    if (id === selId && target.kind !== 'ppt') {
      setEditTitle(nextName)
      void saveConfig({ title: nextName })
      return
    }
    void (async () => {
      try {
        const body: Record<string, unknown> = target.kind === 'ppt'
          ? { dialog: props.dir, id, title: nextName }
          : {
            dialog: props.dir,
            id,
            title: nextName,
            mode: 'template',
            formatId: target.formatId,
            template: target.template,
            aiSlots: target.aiSlotValues,
          }
        const j = await apiPost<{ ok?: boolean; item?: DeliverableItemLite }>(
          API + '/deliverables/update',
          body,
        )
        if (j.ok === true && j.item != null) {
          setItems((prev) => prev.map((it) => (it.id === id ? j.item! : it)))
          if (id === selId) {
            setEditTitle(nextName)
            setOrigTitle(nextName)
          }
          props.toast('已重命名配套材料为「' + nextName + '」')
          props.onBoardChanged?.()
        }
      } catch { /* ignore */ }
    })()
  }

  const isPptSelected = !createOpen && selectedItem?.kind === 'ppt'
  const workbenchItems: TemplateDocItem[] = items.map((it) => ({
    id: it.id,
    name: it.title,
    badge: it.kind === 'ppt' ? 'PPT' : 'Word',
    sub: it.kind === 'ppt'
      ? ('PPT · ' + String(it.slideCount ?? 0) + ' 页')
      : (it.aiSlots.length > 0 ? String(it.aiSlots.length) + ' 个 AI段落' : '自由排版'),
  }))

  const filesBtn = h('button', {
    type: 'button',
    className: filesOpen ? 'sw-mini on' : 'sw-mini',
    onClick: () => {
      const next = !filesOpen
      setFilesOpen(next)
      if (next) void loadFiles()
    },
  }, h(UiIcon, { name: 'history' }), '历史成稿 (' + String(files.length) + ')')

  const doGenerateAll = (): Promise<void> => doGenerate()

  const headerBeforeSaveSlot = isPptSelected
    ? ((pptEditorState.ungeneratedCount > 0 || pptEditorState.generatingAll)
      ? h('button', {
        type: 'button',
        className: 'sw-btn sw-btn-ai',
        disabled: pptEditorState.generatingAll || pptEditorState.saving || pptEditorState.exporting,
        title: '并发 AI 生成全部尚未生成的 PPT 内容页',
        onClick: () => { void pptGenerateAllRef.current?.() },
      }, pptEditorState.generatingAll
        ? '✨ 生成中…'
        : ('✨ AI 一键生成 (' + String(pptEditorState.ungeneratedCount) + ')'))
      : null)
    : (aiSlotCount > 0
      ? h('button', {
        type: 'button',
        className: 'sw-btn sw-btn-ai',
        disabled: generatingAll || saving,
        title: '按块执行 AI 生成并回填到模板（表单变量与动态表格自动实时取数）',
        onClick: () => { void doGenerateAll() },
      }, generatingAll ? '✨ 生成中…' : ('✨ AI 一键生成 (' + String(aiSlotCount) + ')'))
      : null)

  const subbarSuffixSlot = h('div', { style: { display: 'inline-flex', alignItems: 'center', gap: '6px' } },
    filesBtn,
    h('div', { className: 'sw-deliv-expwrap', ref: exportWrapRef },
      h('button', {
        type: 'button',
        className: 'sw-mini' + (exportMenuOpen ? ' on' : ''),
        disabled: exporting !== '',
        'aria-haspopup': 'menu',
        'aria-expanded': exportMenuOpen,
        onClick: () => setExportMenuOpen((v) => !v),
      },
        h(UiIcon, { name: 'export' }),
        exporting !== '' ? '导出中…' : '导出',
        h(UiIcon, { name: 'chevronDown', size: 12 }),
      ),
      exportMenuOpen
        ? h('div', {
          className: 'sw-deliv-expmenu',
          role: 'menu',
          style: exportMenuPos == null ? undefined : {
            top: String(exportMenuPos.top) + 'px',
            right: String(exportMenuPos.right) + 'px',
          },
        },
          h('button', {
            type: 'button',
            role: 'menuitem',
            className: 'sw-deliv-expitem',
            disabled: exporting !== '',
            onClick: () => {
              setExportMenuOpen(false)
              void doExportDocx()
            },
          }, '导出 Word (.docx)'),
          h('button', {
            type: 'button',
            role: 'menuitem',
            className: 'sw-deliv-expitem',
            disabled: exporting !== '',
            onClick: () => {
              setExportMenuOpen(false)
              void doExportPdf()
            },
          }, '导出 PDF (.pdf)'),
        )
        : null,
    ),
  )

  return h('div', { style: { display: 'contents' } }, h(TemplateDocWorkbench, {
    title: '配套材料管理',
    entityLabel: '配套材料',
    projectDir: props.dir,
    uploadId: selId !== '' ? selId : 'deliverable',
    onClose: props.onClose,
    onToast: props.toast,
    items: workbenchItems,
    selectedId: selId,
    listLoading: loading,
    onSelect: (id) => {
      const it = items.find((x) => x.id === id)
      setCreateOpen(false)
      selIdRef.current = id
      setSelId(id)
      if (it != null) syncEditFromItem(it)
      if (id === '' || it?.kind === 'ppt') {
        previewReqSeqRef.current += 1
        setPreview(null)
        return
      }
      void loadPreview(id)
    },
    primaryActionLabel: '+ 新建配套材料',
    primaryActionTitle: '新建 Word 文档、导入 Word（.docx）模板、新建或导入 PPT（.pptx）汇报',
    onPrimaryAction: openCreateForm,
    onRename: doRename,
    activeDisplayName: editTitle,
    onDelete: (victim) => doDelete(victim.id),
    deleteConfirmDesc: (victim) => '确定删除配套材料「' + victim.name + '」？将同时移除该独立出稿节点。',
    deleting: saving,
    onSaveToLibrary: (item) => { void doSaveToTemplateLib(item) },
    saveToLibraryBusy: savingToTpl,
    saveToLibraryTitle: '将此配套材料存为跨项目全局模板（自动剥离已生成的项目正文与依赖章节）',
    emptyListText: '当前项目暂无配套材料，点击上方「+ 新建配套材料」即可导入或新建 Word / PPT。',
    emptyCanvasText: '还没有配套材料，点击左侧「+ 新建配套材料」即可导入或新建 Word / PPT 配套材料。',
    md: editTemplate,
    onMdChange: setEditTemplate,
    dirty: isPptSelected ? pptEditorState.dirty : dirty,
    saving: isPptSelected ? pptEditorState.saving : saving,
    saveDisabled: isPptSelected ? (!pptEditorState.dirty || pptEditorState.saving || pptEditorState.exporting || pptEditorState.generatingAll) : !dirty,
    onSave: () => (isPptSelected ? (pptSaveRef.current?.() ?? Promise.resolve(false)) : saveConfig()),
    onDiscard: () => { setEditTitle(origTitle); setEditTemplate(origTemplate); setEditAiSlots(origAiSlots) },
    saveError: err,
    warnings: preview?.warnings ?? [],
    rawPlaceholder: '【段落|字号=16pt|加粗|居中】{{project.name}} 配套材料\n\n【段落】建设单位：{{project.owner}}\n\n{{ai: 核心结论 | 总结建设必要性与投资效益 | deps=s1}}\n\n{{table:equip.list}}',
    defaultFitMode: 'width',
    previewLines: imagePreviewLines,
    format: null,
    formCatalog,
    chapters,
    enableAiBlock: true,
    aiSlotValues: editAiSlots,
    aiGeneratingKeys: generatingKeys,
    onRegenerateAiSlot: (slot) => { void doGenerate(slot.key) },
    onUpdateAiSlotValue: (key, val) => setEditAiSlots((prev) => ({ ...prev, [key]: val })),
    headerBeforeSaveSlot,
    subbarSuffixSlot,
    helpTitle: '配套材料管理说明',
    helpItems: [
      { label: '当前材料数', value: String(items.length) + ' 份' },
      { label: '历史成稿', value: String(files.length) + ' 份' },
      '统一管理 Word 文档与 PPT 汇报：支持导入 .docx / .pptx、所见即所得直编、按块/按页 AI 生成与一键导出。',
      '左侧卡片中的「存入模板库」可将当前配套材料剥离项目数据后沉淀为跨项目复用模板。',
    ],
    emptyHeaderSlot: !isPptSelected && (items.length > 0 || files.length > 0) ? filesBtn : undefined,
    overlayPanel: createOpen
      ? renderCreateForm()
      : (isPptSelected && selectedItem != null
        ? h(PptEditor, {
          key: selectedItem.id,
          embedded: true,
          dir: props.dir,
          deliverableId: selectedItem.id,
          onStateChange: setPptEditorState,
          saveTriggerRef: pptSaveRef,
          generateAllTriggerRef: pptGenerateAllRef,
          subbarRightExtra: filesBtn,
          onDeleteDeliverable: async (id) => {
            await doDelete(id)
          },
          onOpenFiles: (hlRel) => {
            if (hlRel) setHighlightRel(hlRel)
            setFilesOpen(true)
            void loadFiles()
          },
          onSavedToTemplateLib: () => { void loadGlobalTemplates() },
          toast: props.toast,
          onUpdated: () => {
            props.onBoardChanged?.()
            void loadFiles()
            void loadList(selectedItem.id)
          },
        })
        : null),
    replaceCanvasWithOverlay: createOpen || isPptSelected,
    overlayFlush: isPptSelected,
    keepHeaderSaveInOverlay: isPptSelected,
    allowMaximize: true,
    defaultMaximized: true,
    collapsibleSidebar: true,
    autoCollapseSidebarOnSelect: true,
    rightDrawerSlot: renderFilesDrawer(),
  }),
    delFileTargets != null && delFileTargets.length > 0
      ? h(ConfirmDialog, {
        title: delFileTargets.length === 1
          ? '删除配套材料成品？'
          : ('删除选中的 ' + String(delFileTargets.length) + ' 份配套材料成品？'),
        tone: 'danger',
        busy: deletingFiles,
        cancelLabel: '取消',
        confirmLabel: delFileTargets.length === 1 ? '确认删除' : ('确认删除 (' + String(delFileTargets.length) + ')'),
        body: h('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px' } },
          h('ul', { className: 'sw-del-confirm-list' },
            ...delFileTargets.map((f) => h('li', { key: f.abs }, f.name)),
          ),
          h('div', { className: 'sw-del-confirm-note' },
            delFileTargets.length === 1
              ? '仅删除磁盘上的这份成品文件，不影响配套材料模板与项目节点，删除后不可恢复。'
              : '仅删除磁盘上的这些成品文件，不影响配套材料模板与项目节点，删除后不可恢复。'),
        ),
        onCancel: () => { if (!deletingFiles) setDelFileTargets(null) },
        onConfirm: () => { void execDeleteExportFiles(delFileTargets) },
      })
      : null,
  )
}
