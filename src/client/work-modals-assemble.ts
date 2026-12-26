/**
 * 项目工作台合稿出稿、补全、阻塞重试与移动节点弹窗（从 work-modals.ts 拆出）。
 */
import { createElement as h, useEffect, useMemo, useRef, useState } from 'react'
import { API, apiGet, apiPost, bodyOf } from './http.js'
import { DSHM_SHARE_SUCCESS_TOAST, hasDshmDirectFileShareBridge, hasDshmFileLocationBridge, hasDshmFilePreviewBridge, invokeDshmFileLocation, invokeDshmFilePreview, invokeDshmFileShare, isMobileOrTabletShareEnv } from './dshm-file.js'
import { FORMAT_CHANGED_EVENT, notifyFormatChanged } from './doc-render.js'
import { HISTORY_PRUNE_KEEP_COUNT, pickPrunableHistoryFiles } from './history-prune.js'
import { AssembleXlsxTab } from './assemble-xlsx-tab.js'
import { AssembleChapterPicker, buildAssemblableChapterTree, collectAssemblableLeafIds } from './assemble-chapter-picker.js'
import { FormatLibraryModal } from './format-manager.js'
import { SplitRowMoreMenu } from './split-modal-shell.js'
import { UiBadge, UiEmptyState, UiSectionCard, UiSegmented } from './ui-primitives.js'
import { ConfirmDialog, Sheet, fmtMin, fmtStamp, type Mod, type RState, type RUnit } from './ui-shared.js'
import { UiSelectMenu } from './ui-select-menu.js'
import { formatAssembleWarningDisplay, matchWarningChapter, summarizeAssembleWarnings } from '../warnmatch.js'

const ASM_WITH_PDF_KEY = 'sw-asm-with-pdf'
function readAsmWithPdf(): boolean {
  try { return localStorage.getItem(ASM_WITH_PDF_KEY) === '1' } catch { return false }
}
function writeAsmWithPdf(v: boolean): void {
  try { localStorage.setItem(ASM_WITH_PDF_KEY, v ? '1' : '0') } catch { /* ignore */ }
}

const ASM_REFRESH_TOC_KEY = 'sw-asm-refresh-toc'
function readAsmRefreshToc(): boolean {
  try { return localStorage.getItem(ASM_REFRESH_TOC_KEY) === '1' } catch { return false }
}
function writeAsmRefreshToc(v: boolean): void {
  try { localStorage.setItem(ASM_REFRESH_TOC_KEY, v ? '1' : '0') } catch { /* ignore */ }
}

export function AssembleSheet(props: {
  dir: string
  projectName?: string
  asm: RState['lastAssemble']
  assembling: boolean
  busy: boolean
  overPreview?: boolean
  mode?: 'assemble' | 'history'
  defaultTrackChanges?: boolean
  previewDrafts?: Record<string, string>
  units?: RUnit[]
  mods?: Mod[]
  nodes?: Array<{ id: string; title: string; status?: string }>
  headingNums?: Record<string, string>
  retryErr?: string
  onClearRetryErr?: () => void
  onRefresh?: () => Promise<void>
  onJumpToNode?: (id: string) => void
  onClose: () => void
  onRetry: (opts: {
    withPdf: boolean
    refreshToc?: boolean
    formatId?: string
    trackChanges?: boolean
    baseline?: string
    includeIds?: string[]
    includeCover?: boolean
    includeToc?: boolean
  }) => void
  toast: (s: string) => void
}): unknown {
  type AssembleFileItem = { name: string; rel: string; abs: string; ext?: '.docx' | '.pdf' | '.xlsx'; bytes: number; mtime: string }
  const [activeTab, setActiveTab] = useState<'doc' | 'xlsx'>('doc')
  const [highlightedRel, setHighlightedRel] = useState('')
  const [highlightedLabel, setHighlightedLabel] = useState('刚刚导出')
  const [openErr, setOpenErr] = useState('')
  const [openingPath, setOpeningPath] = useState('')
  const openCoolTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => () => {
    if (openCoolTimerRef.current != null) {
      clearTimeout(openCoolTimerRef.current)
      openCoolTimerRef.current = null
    }
  }, [])
  const [files, setFiles] = useState<AssembleFileItem[]>([])
  const [filesDir, setFilesDir] = useState('')
  const [dirExists, setDirExists] = useState(false)
  const [loadingFiles, setLoadingFiles] = useState(true)
  const [filesErr, setFilesErr] = useState('')
  const [fileFilter, setFileFilter] = useState<'all' | 'word' | 'pdf' | 'xlsx'>('all')
  const [cfgOpen, setCfgOpen] = useState<boolean>(() => props.mode !== 'history')
  useEffect(() => {
    if (props.assembling || props.mode === 'assemble') setCfgOpen(true)
    else if (props.mode === 'history') {
      setCfgOpen(false)
      setActiveTab('doc')
    }
  }, [props.mode, props.assembling])
  const [withPdf, setWithPdf] = useState<boolean>(() => readAsmWithPdf())
  const [refreshToc, setRefreshToc] = useState<boolean>(() => readAsmRefreshToc())
  const [trackChanges, setTrackChanges] = useState<boolean>(() => props.defaultTrackChanges === true)
  useEffect(() => {
    if (props.defaultTrackChanges === true) {
      setTrackChanges(true)
      setCfgOpen(true)
    }
  }, [props.defaultTrackChanges])
  const [baseline, setBaseline] = useState<string>('last_merge')
  const [mergeVersions, setMergeVersions] = useState<Array<{ n: number; createdAt: string; note?: string }>>([])
  const [formatId, setFormatId] = useState<string>('')
  const [formatList, setFormatList] = useState<Array<{ id: string; name: string }>>([])
  const [formatBusy, setFormatBusy] = useState<boolean>(false)
  const [hasCustomFormat, setHasCustomFormat] = useState<boolean>(false)
  const [formatModalOpen, setFormatModalOpen] = useState<boolean>(false)
  const [chapCustomized, setChapCustomized] = useState<boolean>(false)
  const [chapSelectedIds, setChapSelectedIds] = useState<Set<string>>(() => new Set())
  const [includeCover, setIncludeCover] = useState<boolean>(true)
  const [includeToc, setIncludeToc] = useState<boolean>(true)
  useEffect(() => {
    setChapCustomized(false)
    setChapSelectedIds(new Set())
    setIncludeCover(true)
    setIncludeToc(true)
  }, [props.dir])
  const canceledModIds = useMemo(() => {
    const s = new Set<string>()
    for (const n of props.nodes ?? []) {
      if (n.status === 'canceled') s.add(n.id)
    }
    return s
  }, [props.nodes])
  const eligibleLeafIds = useMemo(() => {
    if (!Array.isArray(props.mods) || props.mods.length === 0) return []
    return collectAssemblableLeafIds(buildAssemblableChapterTree(props.mods, canceledModIds))
  }, [props.mods, canceledModIds])
  const effectiveSelectedIds = useMemo(() => {
    if (!chapCustomized) return new Set(eligibleLeafIds)
    const next = new Set<string>()
    for (const id of eligibleLeafIds) {
      if (chapSelectedIds.has(id)) next.add(id)
    }
    return next
  }, [chapCustomized, eligibleLeafIds, chapSelectedIds])
  const totalChapters = eligibleLeafIds.length
  const selectedChapterCount = effectiveSelectedIds.size
  const isPartialChapters = totalChapters > 0 && selectedChapterCount > 0 && selectedChapterCount < totalChapters
  const isNoneChaptersSelected = totalChapters > 0 && selectedChapterCount === 0
  const onChangeChapterSelection = (next: Set<string>): void => {
    const clean = new Set<string>()
    for (const id of eligibleLeafIds) {
      if (next.has(id)) clean.add(id)
    }
    if (clean.size === totalChapters) {
      setChapCustomized(false)
      setChapSelectedIds(clean)
    } else {
      setChapCustomized(true)
      setChapSelectedIds(clean)
    }
  }
  useEffect(() => {
    let alive = true
    void apiGet<{ ok?: boolean; versions?: Array<{ n: number; createdAt: string; note?: string }> }>(
      API + '/merge/versions?dialog=' + encodeURIComponent(props.dir),
    )
      .then((r) => { if (alive && Array.isArray(r.versions)) setMergeVersions(r.versions) })
      .catch(() => {})
    return () => { alive = false }
  }, [props.dir, props.asm?.finishedAt])
  useEffect(() => {
    let alive = true
    const loadFormatMeta = (): void => {
      void apiGet<{ ok?: boolean; items?: Array<{ id: string; name: string }> }>(API + '/formats')
        .then((r) => { if (alive && Array.isArray(r.items)) setFormatList(r.items) })
        .catch(() => {})
      void apiGet<{ ok?: boolean; effectiveFormatId?: string; hasCustomOverrides?: boolean }>(API + '/assemble/format?dialog=' + encodeURIComponent(props.dir))
        .then((r) => {
          if (!alive) return
          if (r.effectiveFormatId) setFormatId(r.effectiveFormatId)
          setHasCustomFormat(r.hasCustomOverrides === true)
        })
        .catch(() => {})
    }
    loadFormatMeta()
    if (typeof window !== 'undefined') window.addEventListener(FORMAT_CHANGED_EVENT, loadFormatMeta)
    return () => {
      alive = false
      if (typeof window !== 'undefined') window.removeEventListener(FORMAT_CHANGED_EVENT, loadFormatMeta)
    }
  }, [props.dir])
  const onChangeFormat = async (nextId: string): Promise<void> => {
    setFormatId(nextId)
    if (nextId === '' || formatBusy) return
    setFormatBusy(true)
    try {
      const j = await apiPost<{ ok?: boolean; effectiveFormatName?: string; error?: string }>(
        API + '/assemble/format',
        { dialog: props.dir, formatId: nextId },
      )
      if (j.ok !== true) {
        props.toast('切换项目格式失败：' + String(j.error ?? '未知错误'))
        return
      }
      notifyFormatChanged(props.dir)
      props.toast('已切换项目合稿格式：' + String(j.effectiveFormatName ?? nextId))
    } catch (e) {
      props.toast('切换项目格式失败：' + (e instanceof Error ? e.message : String(e)))
    } finally {
      setFormatBusy(false)
    }
  }
  interface PdfJobSnapshot {
    status: 'running' | 'done' | 'failed' | 'cancelled'
    file: string
    fileName: string
    pdfOutput: string
    pdfAbs?: string
    startedAt?: string
    finishedAt?: string
    elapsedSec?: number
    stage?: string
    engine?: string
    docxSaved?: boolean
    docxSaveWarning?: string
    timings?: Record<string, number>
    error?: string
    reason?: string
  }
  const [pdfJob, setPdfJob] = useState<PdfJobSnapshot | null>(null)
  const [cancellingPdf, setCancellingPdf] = useState(false)
  const pdfPollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const pdfJobActiveRef = useRef(false)
  const pdfJobRunning = pdfJob?.status === 'running'
  const convertingFile = pdfJobRunning ? (pdfJob?.file ?? '') : ''
  const [convertErr, setConvertErr] = useState('')
  const [liveNow, setLiveNow] = useState<number>(() => Date.now())
  useEffect(() => {
    if (!props.assembling && !pdfJobRunning) return
    setLiveNow(Date.now())
    const id = setInterval(() => setLiveNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [props.assembling, pdfJobRunning])
  const [confirmingAll, setConfirmingAll] = useState(false)
  const [confirmErr, setConfirmErr] = useState('')
  const [batchMode, setBatchMode] = useState(false)
  const [selectedRels, setSelectedRels] = useState<string[]>([])
  const [delConfirmTargets, setDelConfirmTargets] = useState<AssembleFileItem[] | null>(null)
  const [delConfirmPruneInfo, setDelConfirmPruneInfo] = useState<{ keepCount: number; totalBytes: number } | null>(null)
  const [deletingFiles, setDeletingFiles] = useState(false)
  const [renamingRel, setRenamingRel] = useState('')
  const [renameDraft, setRenameDraft] = useState('')
  const [renameExt, setRenameExt] = useState('')
  const [renameErr, setRenameErr] = useState('')
  const [renamingBusy, setRenamingBusy] = useState(false)
  const [rowMenuRel, setRowMenuRel] = useState('')
  const renameInputRef = useRef<HTMLInputElement | null>(null)
  useEffect(() => {
    if (renamingRel === '') return
    const el = renameInputRef.current
    if (el != null) {
      el.focus()
      el.select()
    }
  }, [renamingRel])
  useEffect(() => {
    if (batchMode || props.assembling || pdfJobRunning) {
      setRenamingRel('')
      setRenameErr('')
    }
    if (renamingRel !== '' || props.assembling || activeTab === 'xlsx') {
      setRowMenuRel('')
    }
  }, [batchMode, props.assembling, pdfJobRunning, renamingRel, activeTab])
  const asm = props.asm
  const rel = String(asm?.output ?? '')
  const pdfRel = String(asm?.pdfOutput ?? '')
  const fallbackOutDir = props.dir.replace(/[\\/]+$/, '') + '\\成果'
  const outDir = filesDir !== '' ? filesDir : fallbackOutDir
  const fmtBytes = (n: number): string => {
    if (!Number.isFinite(n) || n < 0) return ''
    if (n < 1024) return String(n) + ' B'
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB'
    return (n / (1024 * 1024)).toFixed(2) + ' MB'
  }
  const loadFiles = async (): Promise<void> => {
    setLoadingFiles(true)
    setFilesErr('')
    try {
      const j = await apiGet<{
        ok?: boolean
        dir?: string
        exists?: boolean
        files?: AssembleFileItem[]
        error?: string
      }>(API + '/assemble/files?dialog=' + encodeURIComponent(props.dir))
      if (j.ok !== true) {
        setFilesErr(String(j.error ?? '读取成品目录失败'))
        return
      }
      setFilesDir(typeof j.dir === 'string' ? j.dir : fallbackOutDir)
      setDirExists(j.exists === true)
      const nextFiles = Array.isArray(j.files) ? j.files : []
      setFiles(nextFiles)
      const validRels = new Set(nextFiles.map((f) => f.rel))
      setSelectedRels((prev) => prev.filter((r) => validRels.has(r)))
      setRenamingRel((prev) => (prev !== '' && !validRels.has(prev) ? '' : prev))
      if (nextFiles.length <= 1) setBatchMode(false)
    } catch (e) {
      setFilesErr(e instanceof Error ? e.message : String(e))
    } finally {
      setLoadingFiles(false)
    }
  }
  useEffect(() => {
    void loadFiles()
  }, [props.dir, props.assembling, asm?.finishedAt, asm?.pdfStatus])
  const secs = (() => {
    if (asm == null) return null
    const a = Date.parse(asm.startedAt)
    const b = asm.finishedAt != null ? Date.parse(asm.finishedAt) : liveNow
    if (!Number.isFinite(a) || !Number.isFinite(b) || b < a) return null
    return Math.max(1, Math.round((b - a) / 1000))
  })()
  const pdfJobSecs = (() => {
    if (!pdfJobRunning || pdfJob == null) return null
    if (pdfJob.startedAt != null) {
      const a = Date.parse(pdfJob.startedAt)
      if (Number.isFinite(a) && liveNow >= a) return Math.max(1, Math.round((liveNow - a) / 1000))
    }
    return typeof pdfJob.elapsedSec === 'number' ? Math.max(1, Math.round(pdfJob.elapsedSec)) : null
  })()
  const formatPdfTimingsHint = (t: Record<string, number> | undefined): string => {
    if (t == null) return ''
    const items: string[] = []
    const pushIf = (key: string, label: string): void => {
      const v = t[key]
      if (typeof v === 'number' && Number.isFinite(v) && v > 0) {
        items.push(`${label} ${Math.round(v)}s`)
      }
    }
    pushIf('open', '打开')
    pushIf('toc', '目录')
    pushIf('save', '回存')
    pushIf('export', '导 PDF')
    return items.length > 0 ? 'PDF 耗时：' + items.join(' · ') : ''
  }
  const asmPdfTimingsHint = !props.assembling && asm?.pdfStatus === 'ok' ? formatPdfTimingsHint(asm.pdfTimings) : ''
  const downloadRelFile = (relPath: string, fileName: string): void => {
    const url = API + '/unit/download-file?dialog=' + encodeURIComponent(props.dir) + '&rel=' + encodeURIComponent(relPath.replace(/\\/g, '/'))
    const a = document.createElement('a')
    a.href = url
    a.download = fileName
    a.style.display = 'none'
    document.body.appendChild(a)
    a.click()
    a.remove()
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
      }>(API + sub, { dialog: props.dir, ...body, ...(clientBridge ? { clientBridge: true } : {}) })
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
            props.toast('成果目录尚未创建，已在系统文件管理中定位项目根目录')
          } else {
            props.toast('已在系统文件管理中定位')
          }
        }
      } else {
        keepCooldown = filePath !== ''
        if (j.fallbackRoot === true) {
          props.toast('成果目录尚未创建，已打开项目根目录')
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
  const stopPdfPoll = (): void => {
    if (pdfPollTimerRef.current != null) {
      clearInterval(pdfPollTimerRef.current)
      pdfPollTimerRef.current = null
    }
  }
  const pollPdfStatus = async (expectActive: boolean): Promise<void> => {
    try {
      const j = await apiGet<{ ok?: boolean; job?: PdfJobSnapshot | null }>(
        API + '/assemble/to-pdf/status?dialog=' + encodeURIComponent(props.dir),
      )
      if (j.ok !== true) return
      const job = j.job ?? null
      if (job != null && job.status === 'running') {
        pdfJobActiveRef.current = true
        setPdfJob(job)
        setConvertErr('')
        if (pdfPollTimerRef.current == null) {
          pdfPollTimerRef.current = setInterval(() => { void pollPdfStatus(true) }, 1000)
        }
        return
      }
      if (expectActive || pdfJobActiveRef.current) {
        pdfJobActiveRef.current = false
        stopPdfPoll()
        setCancellingPdf(false)
        setPdfJob(job)
        if (job?.status === 'done') {
          setConvertErr('')
          await loadFiles()
          const secTail = typeof job.elapsedSec === 'number' ? `（耗时 ${job.elapsedSec} 秒）` : ''
          const savedTail = job.docxSaved === true ? '（已同步回存精确目录页码）' : ''
          props.toast('已生成 PDF：' + String(job.pdfOutput || job.fileName.replace(/\.docx$/i, '.pdf')) + secTail + savedTail)
        } else if (job?.status === 'failed') {
          const msg = String(job.error ?? '转为 PDF 失败')
          setConvertErr(msg)
          props.toast('转为 PDF 失败：' + msg)
        } else if (job?.status === 'cancelled') {
          setConvertErr('')
        }
      }
    } catch { /* 轮询偶发失败时下次继续 */ }
  }
  useEffect(() => {
    void pollPdfStatus(false)
    return () => { stopPdfPoll() }
  }, [props.dir])
  const convertToPdf = async (f: AssembleFileItem): Promise<void> => {
    if (pdfJobRunning || props.assembling) return
    setConvertErr('')
    setOpenErr('')
    setCancellingPdf(false)
    try {
      const j = await apiPost<{
        ok?: boolean
        started?: boolean
        file?: string
        fileName?: string
        pdfOutput?: string
        status?: PdfJobSnapshot['status']
        stage?: string
        error?: string
        reason?: string
      }>(
        API + '/assemble/to-pdf',
        { dialog: props.dir, file: f.rel },
      )
      if (j.ok !== true) {
        const msg = String(j.error ?? '转为 PDF 失败')
        setConvertErr(msg)
        props.toast('转为 PDF 失败：' + msg)
        return
      }
      pdfJobActiveRef.current = true
      setPdfJob({
        status: 'running',
        file: j.file ?? f.rel,
        fileName: j.fileName ?? f.name,
        pdfOutput: j.pdfOutput ?? f.rel.replace(/\.docx$/i, '.pdf'),
        startedAt: new Date().toISOString(),
        stage: j.stage ?? '正在启动 Word 引擎',
      })
      stopPdfPoll()
      pdfPollTimerRef.current = setInterval(() => { void pollPdfStatus(true) }, 1000)
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      setConvertErr(msg)
      props.toast('转为 PDF 失败：' + msg)
    }
  }
  const cancelPdfConvert = async (): Promise<void> => {
    if (!pdfJobRunning || cancellingPdf) return
    setCancellingPdf(true)
    try {
      const j = await apiPost<{ ok?: boolean; cancelled?: boolean; error?: string }>(
        API + '/assemble/to-pdf/cancel',
        { dialog: props.dir },
      )
      stopPdfPoll()
      pdfJobActiveRef.current = false
      setPdfJob(null)
      if (j.ok === true && j.cancelled === true) {
        props.toast('已取消 PDF 转换')
      } else if (j.ok !== true) {
        props.toast('取消失败：' + String(j.error ?? '未知错误'))
      }
    } catch (e) {
      props.toast('取消失败：' + (e instanceof Error ? e.message : String(e)))
    } finally {
      setCancellingPdf(false)
    }
  }
  const toggleSelectRel = (targetRel: string): void => {
    setSelectedRels((prev) => (prev.includes(targetRel) ? prev.filter((r) => r !== targetRel) : [...prev, targetRel]))
  }
  const splitFileNameExt = (name: string): { stem: string; ext: string } => {
    const m = /\.(docx|pdf|xlsx)$/i.exec(name)
    if (m == null) return { stem: name, ext: '' }
    return { stem: name.slice(0, m.index), ext: m[0] }
  }
  const startRename = (f: AssembleFileItem): void => {
    if (batchMode || props.assembling || pdfJobRunning || deletingFiles || renamingBusy) return
    const { stem, ext } = splitFileNameExt(f.name)
    setRenamingRel(f.rel)
    setRenameDraft(stem)
    setRenameExt(ext)
    setRenameErr('')
    setOpenErr('')
  }
  const cancelRename = (): void => {
    if (renamingBusy) return
    setRenamingRel('')
    setRenameDraft('')
    setRenameExt('')
    setRenameErr('')
  }
  const submitRename = async (f: AssembleFileItem): Promise<void> => {
    if (renamingBusy) return
    const trimmed = renameDraft.trim()
    if (trimmed === '') {
      setRenameErr('新文件名不能为空')
      return
    }
    if (/[\\/:*?"<>|\u0000-\u001f]/.test(trimmed)) {
      setRenameErr('文件名不能包含 \\ / : * ? " < > | 或控制字符')
      return
    }
    if (trimmed.includes('..')) {
      setRenameErr('文件名不能包含连续点号 ".."')
      return
    }
    if (trimmed.startsWith('.') || trimmed.endsWith('.')) {
      setRenameErr('文件名不能以点号 "." 开头或结尾')
      return
    }
    const { stem: origStem } = splitFileNameExt(f.name)
    const extLower = renameExt.toLowerCase()
    const normStem = extLower !== '' && trimmed.toLowerCase().endsWith(extLower)
      ? trimmed.slice(0, trimmed.length - extLower.length).trim()
      : trimmed
    if (normStem === '') {
      setRenameErr('主文件名不能为空')
      return
    }
    if (normStem.length > 160) {
      setRenameErr('文件名过长，主文件名不能超过 160 个字符')
      return
    }
    if (/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i.test(normStem.split('.')[0].trim())) {
      setRenameErr('不能使用系统保留文件名')
      return
    }
    if (normStem === origStem) {
      cancelRename()
      return
    }
    setRenamingBusy(true)
    setRenameErr('')
    try {
      const j = await apiPost<{
        ok?: boolean
        unchanged?: boolean
        oldName?: string
        newName?: string
        oldRel?: string
        newRel?: string
        error?: string
      }>(API + '/assemble/files/rename', {
        dialog: props.dir,
        file: f.rel,
        newName: trimmed,
      })
      if (j.ok !== true) {
        setRenameErr(String(j.error ?? '重命名失败'))
        return
      }
      setRenamingRel('')
      setRenameDraft('')
      setRenameExt('')
      setRenameErr('')
      if (j.unchanged !== true) {
        const nextRel = typeof j.newRel === 'string' ? j.newRel : ''
        if (nextRel !== '') {
          setHighlightedRel(nextRel)
          setHighlightedLabel('已重命名')
        }
        await loadFiles()
        props.toast('已重命名为：' + String(j.newName ?? ''))
      }
    } catch (e) {
      setRenameErr(e instanceof Error ? e.message : String(e))
    } finally {
      setRenamingBusy(false)
    }
  }
  const execDeleteFiles = async (
    targets: AssembleFileItem[],
    pruneInfo: { keepCount: number; totalBytes: number } | null = null,
  ): Promise<void> => {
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
      }>(API + '/assemble/files/delete', payload)
      const deleted = Array.isArray(j.deleted) ? j.deleted : []
      const failed = Array.isArray(j.failed) ? j.failed : []
      if (j.ok !== true && deleted.length === 0) {
        const msg = String(j.error ?? failed[0]?.error ?? '删除成稿失败')
        setOpenErr(msg)
        props.toast(msg)
        return
      }
      const deletedSet = new Set(deleted)
      if (failed.length > 0) {
        const firstErr = failed[0]?.error ?? '部分文件删除失败'
        setOpenErr('部分成稿删除失败（' + String(failed.length) + ' 份）：' + firstErr)
        props.toast('已删除 ' + String(deleted.length) + ' 份，失败 ' + String(failed.length) + ' 份')
      } else if (pruneInfo != null) {
        const freedBytes = targets.reduce((sum, f) => sum + (deletedSet.has(f.rel) ? Math.max(0, f.bytes) : 0), 0)
        const freedHint = fmtBytes(freedBytes > 0 ? freedBytes : pruneInfo.totalBytes)
        props.toast('已清理 ' + String(deleted.length) + ' 份旧版历史成稿' + (freedHint !== '' ? '，释放约 ' + freedHint : ''))
      } else {
        props.toast(deleted.length === 1 ? ('已删除成稿：' + targets[0].name) : ('已删除 ' + String(deleted.length) + ' 份历史成稿'))
      }
      setSelectedRels((prev) => prev.filter((r) => !deletedSet.has(r)))
      setDelConfirmTargets(null)
      setDelConfirmPruneInfo(null)
      await loadFiles()
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      setOpenErr(msg)
      props.toast('删除成稿失败：' + msg)
    } finally {
      setDeletingFiles(false)
    }
  }
  const pdfRunning = props.assembling && asm?.pdfStatus === 'running'
  const pdfFailed = asm?.pdfStatus === 'failed' && (asm?.pdfError ?? '') !== ''
  const otherWarnings = (asm?.warnings ?? []).filter((w) => !(pdfFailed && w.startsWith('PDF 生成失败')))
  const allLiveUnits = (props.units ?? []).filter((u) => u.status !== 'canceled')
  const liveUnits = isNoneChaptersSelected
    ? []
    : (isPartialChapters
      ? allLiveUnits.filter((u) => effectiveSelectedIds.has(u.id) || u.form != null)
      : allLiveUnits)
  const doingUnits = liveUnits.filter((u) => u.status === 'doing')
  const unconfirmedUnits = liveUnits.filter((u) => u.confirmed !== true || (u.reconfirm != null && u.reconfirm !== 'none'))
  const confirmableUnits = unconfirmedUnits.filter((u) => u.status !== 'doing')
  const blockingUnits = liveUnits.filter(
    (u) => u.status === 'doing' || u.confirmed !== true || (u.reconfirm != null && u.reconfirm !== 'none'),
  )
  const buildAssembleOpts = (): Parameters<typeof props.onRetry>[0] => ({
    withPdf,
    refreshToc: withPdf ? true : refreshToc,
    formatId: formatId || undefined,
    trackChanges,
    baseline: trackChanges ? baseline : undefined,
    ...(isPartialChapters ? {
      includeIds: [...effectiveSelectedIds],
      includeCover,
      includeToc,
    } : {}),
  })
  const retryErr = (props.retryErr ?? '').trim()
  const chapterLabel = (u: RUnit): string => {
    const num = props.headingNums?.[u.id] ?? ''
    const title = u.title.trim() !== '' ? u.title.trim() : u.id
    return num !== '' ? num + ' ' + title : title
  }
  const unitTagText = (u: RUnit): string => {
    if (u.status !== 'done') {
      if (u.status === 'doing') return '生成中'
      if (u.status === 'blocked') return '阻塞'
      return '未生成'
    }
    return u.confirmed === true ? '待重确认' : '未确认'
  }
  const confirmAllAndAssemble = async (): Promise<void> => {
    if (confirmingAll || props.busy || props.assembling || confirmableUnits.length === 0) return
    setConfirmingAll(true)
    setConfirmErr('')
    props.onClearRetryErr?.()
    try {
      const ids = confirmableUnits.map((u) => u.id)
      const j = await apiPost<{ ok?: boolean; signed?: string[]; skipped?: Array<{ id: string; reason: string }>; error?: string }>(
        API + '/unit/sign',
        { dialog: props.dir, ids },
      )
      if (j.ok !== true) {
        const msg = String(j.error ?? '批量确认失败')
        setConfirmErr(msg)
        props.toast(msg)
        return
      }
      const signedCount = Array.isArray(j.signed) ? j.signed.length : ids.length
      if (props.onRefresh != null) await props.onRefresh()
      if (doingUnits.length === 0) {
        props.toast('已确认 ' + String(signedCount) + ' 个章节，正在开始合稿…')
        props.onRetry(buildAssembleOpts())
      } else {
        props.toast('已确认 ' + String(signedCount) + ' 个已就绪章节，另有 ' + String(doingUnits.length) + ' 个正在生成中')
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      setConfirmErr(msg)
      props.toast('批量确认失败：' + msg)
    } finally {
      setConfirmingAll(false)
    }
  }
  const retryErrIsUnconfDup = retryErr !== '' && (retryErr.includes('个节点未确认') || retryErr.includes('待重确认') || retryErr.includes('在生成中'))
  const blockerBanner = (() => {
    if (props.assembling) return null
    if (blockingUnits.length > 0) {
      const headline = doingUnits.length === 0
        ? '还有 ' + String(confirmableUnits.length) + ' 个章节未确认，合稿前需先确认：'
        : confirmableUnits.length === 0
          ? '还有 ' + String(doingUnits.length) + ' 个章节正在生成中，请等跑完后再合稿：'
          : '还有 ' + String(doingUnits.length) + ' 个章节正在生成中，请等跑完后再合稿（另有 ' + String(confirmableUnits.length) + ' 个待确认章节可先确认）：'
      const extraErr = confirmErr !== '' ? confirmErr : (retryErr !== '' && !retryErrIsUnconfDup ? retryErr : '')
      return h('div', { className: 'sw-asm-blocker', role: 'alert' },
        h('div', { className: 'sw-asm-blocker-body' },
          h('div', { className: 'sw-asm-blocker-h' }, headline),
          h('div', { className: 'sw-asm-blocker-chips' },
            ...blockingUnits.map((u) => {
              const label = chapterLabel(u)
              const tag = unitTagText(u)
              const isDoing = u.status === 'doing'
              const chipCls = 'sw-asm-blocker-chip' + (isDoing ? ' unfinished' : '')
              const tip = label + '（' + tag + '）' + (props.onJumpToNode != null ? ' — 点击跳转查看并确认' : '')
              return props.onJumpToNode != null
                ? h('button', {
                  key: u.id,
                  type: 'button',
                  className: chipCls,
                  title: tip,
                  onClick: () => props.onJumpToNode?.(u.id),
                },
                  h('span', null, label),
                  h('span', { className: 'sw-asm-blocker-chip-tag' }, tag),
                )
                : h('span', { key: u.id, className: chipCls, title: tip },
                  h('span', null, label),
                  h('span', { className: 'sw-asm-blocker-chip-tag' }, tag),
                )
            }),
          ),
          extraErr === '' ? null : h('div', { className: 'sw-asm-blocker-err' }, extraErr),
        ),
        h('div', { className: 'sw-asm-blocker-acts' },
          confirmableUnits.length > 0
            ? h('button', {
              type: 'button',
              className: 'sw-btn pri',
              disabled: confirmingAll || props.busy || props.assembling || convertingFile !== '',
              title: doingUnits.length === 0
                ? '批量确认全部未确认章节并立即开始合稿'
                : '先批量确认已就绪的 ' + String(confirmableUnits.length) + ' 个章节',
              onClick: () => { void confirmAllAndAssemble() },
            }, confirmingAll
              ? '确认中…'
              : (doingUnits.length === 0 ? '一键全部确认并合稿' : '确认已就绪（' + String(confirmableUnits.length) + '）'))
            : null,
        ),
      )
    }
    const errMsg = confirmErr !== '' ? confirmErr : retryErr
    if (errMsg === '') return null
    return h('div', { className: 'sw-asm-blocker err', role: 'alert' },
      h('div', { className: 'sw-asm-blocker-body' },
        h('div', { className: 'sw-asm-blocker-h' }, '合稿被拦截：' + errMsg),
      ),
      h('div', { className: 'sw-asm-blocker-acts' },
        h('button', {
          type: 'button',
          className: 'sw-x',
          title: '关闭提示',
          'aria-label': '关闭提示',
          onClick: () => { setConfirmErr(''); props.onClearRetryErr?.() },
        }, '×'),
      ),
    )
  })()
  const pdfStageText = (asm?.pdfStage ?? '').trim()
  const isHistoryMode = props.mode === 'history'
  const showCfgExpanded = cfgOpen || props.assembling
  const showStatus = isHistoryMode
    ? (props.assembling || pdfRunning)
    : (props.assembling || pdfRunning || asm != null)
  const status = pdfRunning
    ? { cls: 'running', text: pdfStageText !== '' ? pdfStageText : '转 PDF 中…' }
    : props.assembling
      ? { cls: 'running', text: '合稿中…' }
      : asm != null
        ? (asm.ok === true ? { cls: 'ok', text: '合稿成功' } : { cls: 'bad', text: '合稿失败' })
        : null
  const sheetTitle = isHistoryMode ? '历史成稿' : '合稿'
  const sheetSub = (props.assembling || pdfRunning) && status != null
    ? status.text
    : (!isHistoryMode && asm != null && asm.ok === false ? '合稿失败' : '')
  const curFmtName = formatList.find((f) => f.id === formatId)?.name ?? (formatId !== '' ? formatId : '默认格式')
  const cfgSummaryParts = [curFmtName]
  if (isPartialChapters) cfgSummaryParts.push('选章（' + String(selectedChapterCount) + '/' + String(totalChapters) + '节）')
  if (withPdf) cfgSummaryParts.push('同步生成 PDF')
  else if (refreshToc) cfgSummaryParts.push('Word 校准精确目录页码')
  if (trackChanges) cfgSummaryParts.push('含修订留痕')
  const cfgSummaryText = '当前配置：' + cfgSummaryParts.join(' · ')
  const isPdfFile = (f: AssembleFileItem): boolean => (f.ext ?? '').toLowerCase() === '.pdf' || f.name.toLowerCase().endsWith('.pdf')
  const isXlsxFile = (f: AssembleFileItem): boolean => (f.ext ?? '').toLowerCase() === '.xlsx' || f.name.toLowerCase().endsWith('.xlsx')
  const pdfCount = files.filter((f) => isPdfFile(f)).length
  const xlsxCount = files.filter((f) => isXlsxFile(f)).length
  const wordCount = files.length - pdfCount - xlsxCount
  const latestAbs = files[0]?.abs ?? ''
  const showFilter = files.length > 3 || (xlsxCount > 0 && files.length > 1)
  const visibleFiles = !showFilter || fileFilter === 'all'
    ? files
    : files.filter((f) => {
      if (fileFilter === 'pdf') return isPdfFile(f)
      if (fileFilter === 'xlsx') return isXlsxFile(f)
      return !isPdfFile(f) && !isXlsxFile(f)
    })
  const selectedSet = new Set(selectedRels)
  const visibleSelectedCount = visibleFiles.filter((f) => selectedSet.has(f.rel)).length
  const allVisibleSelected = visibleFiles.length > 0 && visibleSelectedCount === visibleFiles.length
  const selectOldFiles = (): void => {
    const latestStem = (files[0]?.name ?? '').replace(/\.(docx|pdf|xlsx)$/i, '')
    const olderByBatch = visibleFiles.filter((f) => {
      if (f.abs === latestAbs) return false
      const stem = f.name.replace(/\.(docx|pdf|xlsx)$/i, '')
      return stem !== latestStem
    })
    const picked = olderByBatch.length > 0
      ? olderByBatch
      : visibleFiles.filter((f) => f.abs !== latestAbs)
    setSelectedRels(picked.map((f) => f.rel))
  }
  const toggleSelectAllVisible = (): void => {
    if (allVisibleSelected) {
      const visSet = new Set(visibleFiles.map((f) => f.rel))
      setSelectedRels((prev) => prev.filter((r) => !visSet.has(r)))
    } else {
      const next = new Set(selectedRels)
      for (const f of visibleFiles) next.add(f.rel)
      setSelectedRels([...next])
    }
  }
  const selectedFileItems = files.filter((f) => selectedSet.has(f.rel))
  const prunePlan = pickPrunableHistoryFiles(files, HISTORY_PRUNE_KEEP_COUNT)
  const pdfOptDisabled = props.busy || props.assembling || confirmingAll
  const tocChecked = withPdf || refreshToc
  const tocDisabled = withPdf || props.busy || props.assembling || confirmingAll
  const tcDisabled = props.busy || props.assembling
  const isXlsxTab = !isHistoryMode && activeTab === 'xlsx'
  const filterOptions: Array<{ value: 'all' | 'word' | 'pdf' | 'xlsx'; label: string }> = [
    { value: 'all', label: '全部 (' + String(files.length) + ')' },
    { value: 'word', label: 'Word (' + String(wordCount) + ')' },
    { value: 'pdf', label: 'PDF (' + String(pdfCount) + ')' },
    ...(xlsxCount > 0 ? [{ value: 'xlsx' as const, label: 'Excel (' + String(xlsxCount) + ')' }] : []),
  ]
  const filterGroupEl = showFilter
    ? h(UiSegmented<'all' | 'word' | 'pdf' | 'xlsx'>, {
      size: 'sm',
      role: 'group',
      ariaLabel: '成稿类型筛选',
      className: 'sw-asm-filter-seg',
      value: fileFilter,
      options: filterOptions,
      onChange: (next) => setFileFilter(next),
    })
    : null
  const historyActionButtons = [
    h('button', {
      key: 'refresh',
      type: 'button',
      className: 'sw-mini',
      disabled: loadingFiles,
      title: '重新扫描成果目录（手动修改或另存 Word / PDF 后点此刷新）',
      onClick: () => { void loadFiles() },
    }, loadingFiles ? '扫描中…' : '刷新'),
    isShareEnv
      ? null
      : h('button', {
        key: 'opendir',
        type: 'button',
        className: 'sw-mini',
        disabled: props.assembling,
        title: dirExists ? '打开成果目录：' + outDir : '成果目录尚未创建，点击将打开项目根目录：' + outDir,
        onClick: () => { void openIt('/unit/open-dir', { dir: outDir, fallbackRoot: true }) },
      }, '打开目录'),
    prunePlan.files.length > 0
      ? h('button', {
        key: 'prune',
        type: 'button',
        className: 'sw-mini',
        disabled: props.assembling || deletingFiles || convertingFile !== '',
        title: '仅保留最近 5 版历史成稿，清理更早的历史文件释放磁盘空间',
        onClick: () => {
          setDelConfirmPruneInfo({ keepCount: HISTORY_PRUNE_KEEP_COUNT, totalBytes: prunePlan.totalBytes })
          setDelConfirmTargets(prunePlan.files)
        },
      }, '清理旧版')
      : null,
    files.length > 1
      ? h('button', {
        key: 'batch',
        type: 'button',
        className: 'sw-mini',
        disabled: props.assembling || deletingFiles,
        title: batchMode ? '退出批量管理模式' : '批量勾选并清理旧版历史成稿',
        onClick: () => {
          if (batchMode) {
            setBatchMode(false)
            setSelectedRels([])
          } else {
            setBatchMode(true)
          }
        },
      }, batchMode ? '退出管理' : '批量管理')
      : null,
  ]
  return h('div', { style: { display: 'contents' } }, h(Sheet, {
    title: sheetTitle,
    sub: sheetSub,
    className: 'sw-asm-sheet',
    wrapClassName: props.overPreview ? 'sw-asm-over' : undefined,
    headAction: isHistoryMode
      ? h('div', { className: 'sw-asm-headact' }, ...historyActionButtons)
      : h('div', { className: 'sw-asm-headact sw-asm-mode-wrap sw-asm-headseg' },
        h(UiSegmented<'doc' | 'xlsx'>, {
          size: 'sm',
          role: 'tablist',
          ariaLabel: '合稿导出类型',
          className: 'sw-asm-mode-seg',
          value: activeTab,
          options: [
            { value: 'doc', label: '整册文档（Word / PDF）' },
            { value: 'xlsx', label: '表格合集（Excel）' },
          ],
          onChange: (next) => setActiveTab(next),
        }),
      ),
    onClose: props.onClose,
    onEscape: () => {
      if (rowMenuRel !== '') {
        setRowMenuRel('')
        return
      }
      if (renamingRel !== '') {
        cancelRename()
        return
      }
      if (!formatModalOpen) props.onClose()
    },
    footer: (isHistoryMode || isXlsxTab)
      ? undefined
      : h('div', { className: 'sw-asm-fo' },
        blockerBanner,
        h('div', { className: 'sw-sheet-f' },
          isNoneChaptersSelected
            ? h('span', { className: 'sw-asm-chap-warn', role: 'status' }, '请至少选择 1 个章节')
            : null,
          h('span', { className: 'sw-grow' }),
          h('button', { className: 'sw-btn', onClick: props.onClose }, '关闭'),
          h('button', {
            className: 'sw-btn pri',
            disabled: props.busy || props.assembling || confirmingAll || convertingFile !== '' || isNoneChaptersSelected,
            title: isNoneChaptersSelected
              ? '请至少选择 1 个章节'
              : (props.assembling
                ? '正在进行中'
                : (convertingFile !== ''
                  ? '正在转换 PDF，请稍候'
                  : (isPartialChapters
                    ? '仅合成已选的 ' + String(selectedChapterCount) + ' 个章节并生成独立 _选章 文件（不覆盖整册成品与历史版本链）'
                    : '确认后按模板排版合成整册（同名成品会被覆盖，旧版自动归档为合稿版本）'))),
            onClick: () => props.onRetry(buildAssembleOpts()),
          }, pdfRunning
            ? '转 PDF 中…'
            : (props.assembling
              ? '合稿中…'
              : (isPartialChapters
                ? '合稿所选章节（' + String(selectedChapterCount) + ' / ' + String(totalChapters) + ' 节）'
                : (asm == null && files.length === 0 ? '开始合稿' : '重新合稿')))),
        ),
      ),
  },
    h('div', { className: 'sw-form sw-asm-body' },
      isXlsxTab
        ? h(AssembleXlsxTab, {
          dir: props.dir,
          previewDrafts: props.previewDrafts,
          busy: props.busy || props.assembling,
          toast: props.toast,
          onSavedToOutput: (info) => {
            setHighlightedRel(info.rel)
            setHighlightedLabel('刚刚导出')
            void loadFiles()
          },
          onOpenOutputRel: (savedRel) => {
            setHighlightedRel(savedRel)
            setHighlightedLabel('刚刚导出')
            setFileFilter('all')
            setActiveTab('doc')
            void loadFiles()
          },
        })
        : null,
      isXlsxTab
        ? null
        : h('div', { style: { display: 'contents' } },
      showStatus && status != null
        ? h('div', { className: 'sw-asm-status sw-asm-' + status.cls },
          h('span', { className: 'sw-asm-dot' }),
          h('b', null, status.text),
          secs == null ? null : h('span', { className: 'sw-hint' }, '耗时 ' + String(secs) + ' 秒'),
          asmPdfTimingsHint === '' ? null : h('span', { className: 'sw-dim' }, asmPdfTimingsHint),
          (asm?.startedAt ?? '') === '' ? null : h('span', { className: 'sw-dim' }, '开始 ' + fmtStamp(asm?.startedAt ?? '')),
        )
        : null,
      pdfRunning
        ? h('div', { className: 'sw-form-hint' },
          pdfStageText !== ''
            ? 'Word 已生成，正在' + pdfStageText.replace(/^正在/, '') + '…' + (secs != null ? `（已用 ${secs} 秒）` : '')
            : 'Word 已生成，正在转为 PDF（同步更新目录页码）…',
        )
        : props.assembling
          ? h('div', { className: 'sw-form-hint' }, '正在生成 Word：转换器在跑（大文档可能几分钟）。可以关掉这个弹窗，按钮会一直显示「合稿中…」，再点开还能看进度。')
          : null,
      isHistoryMode
        ? null
        : (!showCfgExpanded
          ? h('div', { className: 'sw-asm-cfg sw-asm-cfg-collapsed' },
            h('span', { className: 'sw-asm-cfg-sum', title: cfgSummaryText }, cfgSummaryText),
            h('button', {
              type: 'button',
              className: 'sw-mini',
              onClick: () => setCfgOpen(true),
            }, '展开设置'),
          )
          : h(UiSectionCard, {
            title: '合稿设置',
            className: 'sw-asm-cfg-card',
            bodyClassName: 'sw-asm-cfg sw-asm-cfg-in',
            titleRight: isPartialChapters
              ? h(UiBadge, { tone: 'blue', size: 'xs' }, '选章 ' + String(selectedChapterCount) + '/' + String(totalChapters))
              : undefined,
          },
            formatList.length > 0 || (isHistoryMode && !props.assembling)
              ? h('div', { className: 'sw-asm-cfg-row' },
                formatList.length > 0
                  ? h('span', { className: 'sw-asm-cfg-lbl' }, '排版格式')
                  : null,
                formatList.length > 0
                  ? (() => {
                    const fmtOpts = [
                      ...(formatId !== '' && !formatList.some((f) => f.id === formatId)
                        ? [{ value: formatId, label: formatId }]
                        : []),
                      ...formatList.map((f) => ({ value: f.id, label: f.name })),
                    ]
                    return h(UiSelectMenu, {
                      className: 'sw-asm-sel',
                      block: true,
                      ariaLabel: '排版格式',
                      title: '切换当前项目的正文排版与合稿格式',
                      value: formatId,
                      disabled: props.busy || props.assembling || formatBusy,
                      searchable: fmtOpts.length > 8,
                      searchPlaceholder: '搜索排版格式…',
                      options: fmtOpts,
                      onChange: (v: string) => { void onChangeFormat(v) },
                    })
                  })()
                  : null,
                formatList.length > 0
                  ? h('button', {
                    type: 'button',
                    className: 'sw-mini sw-asm-fmtcust' + (hasCustomFormat ? ' has-custom' : ''),
                    title: '调整本项目专属排版格式，仅影响本项目，不改动全局格式库',
                    disabled: props.busy || props.assembling || formatBusy,
                    onClick: () => setFormatModalOpen(true),
                  }, '定制', hasCustomFormat ? h('span', { className: 'sw-ap-fmtdot', 'aria-hidden': 'true' }) : null)
                  : null,
                isHistoryMode && !props.assembling
                  ? h('button', {
                    type: 'button',
                    className: 'sw-mini sw-asm-cfg-fold',
                    onClick: () => setCfgOpen(false),
                  }, '收起')
                  : null,
              )
              : null,
            h('div', { className: 'sw-asm-cfg-row sw-asm-cfg-row-opts' },
              h('span', { className: 'sw-asm-cfg-lbl' }, '导出选项'),
              h('div', { className: 'sw-asm-opt-group' },
                h('label', {
                  className: 'sw-asm-opt-card' + (withPdf ? ' checked' : '') + (pdfOptDisabled ? ' disabled' : ''),
                  title: 'Word 合稿完成后同步由 Word / WPS 引擎转为同名 PDF（含目录页码，与 Word 逐页一致）',
                },
                  h('input', {
                    type: 'checkbox',
                    checked: withPdf,
                    disabled: pdfOptDisabled,
                    onChange: (e: { target: { checked: boolean } }) => {
                      const next = e.target.checked
                      setWithPdf(next)
                      writeAsmWithPdf(next)
                    },
                  }),
                  h('span', null, '同时生成 PDF'),
                ),
                h('label', {
                  className: 'sw-asm-opt-card' + (tocChecked ? ' checked' : '') + (tocDisabled ? ' disabled' : ''),
                  title: withPdf
                    ? '转 PDF 时自动同步校准并回存 Word 页码'
                    : '默认已原生预填可点击目录与估算页码（2 秒极速出稿）；勾选后将额外调用本机 Word 校准 100% 精确页码并回存',
                },
                  h('input', {
                    type: 'checkbox',
                    checked: tocChecked,
                    disabled: tocDisabled,
                    onChange: (e: { target: { checked: boolean } }) => {
                      const next = e.target.checked
                      setRefreshToc(next)
                      writeAsmRefreshToc(next)
                    },
                  }),
                  h('span', null, '用 Word 校准精确目录页码'),
                  withPdf
                    ? h('span', { className: 'sw-asm-opt-tag' }, '自动')
                    : null,
                ),
                h('label', {
                  className: 'sw-asm-opt-card' + (trackChanges ? ' checked' : '') + (tcDisabled ? ' disabled' : ''),
                  title: '对照历史基线生成标准 Word Track Changes（<w:ins>/<w:del>）修订留痕版，标红增删且不覆盖净稿',
                },
                  h('input', {
                    type: 'checkbox',
                    checked: trackChanges,
                    disabled: tcDisabled,
                    onChange: (e: { target: { checked: boolean } }) => setTrackChanges(e.target.checked),
                  }),
                  h('span', null, '生成 Word 修订留痕版'),
                ),
              ),
            ),
            trackChanges
              ? h('div', { className: 'sw-asm-cfg-row' },
                h('span', { className: 'sw-asm-cfg-lbl' }, '对比基准'),
                (() => {
                  const baseOpts = [
                    { value: 'last_merge', label: '上一次合稿' },
                    { value: 'node_prev', label: '各节点上一版本' },
                    ...[...mergeVersions].sort((a, b) => b.n - a.n).map((v) => {
                      const lbl = '历史合稿 v' + String(v.n) + '（' + fmtMin(v.createdAt) + (v.note ? ' · ' + v.note : '') + '）'
                      return { value: 'merge:' + String(v.n), label: lbl, title: lbl }
                    }),
                  ]
                  return h(UiSelectMenu, {
                    className: 'sw-asm-sel sw-asm-sel-base',
                    block: true,
                    ariaLabel: '修订对比基准',
                    title: '将同时生成正常净稿与带 _修订版.docx 后缀的修订留痕版（Word / WPS 审阅模式可直接逐条接受或拒绝）',
                    value: baseline,
                    disabled: tcDisabled,
                    searchable: baseOpts.length > 8,
                    searchPlaceholder: '搜索对比基准…',
                    options: baseOpts,
                    onChange: (v: string) => setBaseline(v),
                  })
                })(),
              )
              : null,
            totalChapters > 0 && Array.isArray(props.mods)
              ? h('div', { className: 'sw-asm-chap-sec' },
                h(AssembleChapterPicker, {
                  mods: props.mods,
                  canceledModIds,
                  headingNums: props.headingNums,
                  units: props.units,
                  selectedIds: effectiveSelectedIds,
                  onChange: onChangeChapterSelection,
                  includeCover,
                  onIncludeCoverChange: setIncludeCover,
                  includeToc,
                  onIncludeTocChange: setIncludeToc,
                  disabled: props.busy || props.assembling || confirmingAll,
                  toast: props.toast,
                }),
              )
              : null,
          )),
      h('div', { className: isHistoryMode ? 'sw-field sw-asm-hist-plain' : 'sw-field sw-uip-card sw-asm-hist-card' },
        isHistoryMode
          ? (showFilter
            ? h('div', { className: 'sw-asm-head sw-asm-filter-bar' }, filterGroupEl)
            : null)
          : h('div', { className: 'sw-asm-head sw-asm-hist-head' },
            h('label', null, '历史成稿'),
            filterGroupEl,
            h('span', { className: 'sw-grow' }),
            h('div', { className: 'sw-asm-hist-acts' }, ...historyActionButtons),
          ),
        batchMode && files.length > 1
          ? h('div', { className: 'sw-asm-batch' },
            h('span', { className: 'sw-asm-batch-cnt' }, '已选 ' + String(selectedFileItems.length) + ' 份'),
            h('button', {
              type: 'button',
              className: 'sw-mini',
              disabled: deletingFiles,
              title: '勾选除最新批次外的历史旧稿',
              onClick: selectOldFiles,
            }, '选中旧稿'),
            h('button', {
              type: 'button',
              className: 'sw-mini',
              disabled: deletingFiles,
              onClick: toggleSelectAllVisible,
            }, allVisibleSelected ? '清空' : '全选'),
            h('span', { className: 'sw-grow' }),
            h('button', {
              type: 'button',
              className: 'sw-mini danger solid',
              disabled: selectedFileItems.length === 0 || deletingFiles || props.assembling || convertingFile !== '',
              onClick: () => {
                setDelConfirmPruneInfo(null)
                setDelConfirmTargets(selectedFileItems)
              },
            }, '删除选中 (' + String(selectedFileItems.length) + ')'),
          )
          : null,
        pdfJobRunning && pdfJob != null
          ? h('div', {
            className: 'sw-asm-status sw-asm-running sw-asm-pdfjob-bar',
            role: 'status',
          },
            h('span', { className: 'sw-asm-pdfjob-txt' },
              h('span', { className: 'sw-spin', 'aria-hidden': 'true' }),
              h('span', { className: 'sw-asm-pdfjob-lbl' },
                '正在转 PDF（' + pdfJob.fileName + '）：' + (pdfJob.stage || '正在转换') + (pdfJobSecs != null ? `（已用 ${pdfJobSecs} 秒）` : '…'),
              ),
            ),
            h('button', {
              type: 'button',
              className: 'sw-mini',
              disabled: cancellingPdf,
              onClick: () => { void cancelPdfConvert() },
            }, cancellingPdf ? '取消中…' : '取消转换'),
          )
          : null,
        convertErr !== ''
          ? h('div', { className: 'sw-create-err sw-asm-inline-err', role: 'alert' }, '转为 PDF 失败：' + convertErr)
          : null,
        filesErr !== ''
          ? h('div', { className: 'sw-create-err sw-asm-inline-err', role: 'alert' }, filesErr)
          : loadingFiles && files.length === 0
            ? h(UiEmptyState, { compact: true, title: '正在扫描成果目录…' })
            : files.length === 0
              ? h(UiEmptyState, {
                compact: true,
                title: isHistoryMode ? '暂无成稿文件' : '暂无历史成稿',
                description: isHistoryMode
                  ? '请先点击「合稿」生成成品'
                  : (dirExists ? '成果目录下暂无 .docx / .pdf / .xlsx 成品文件。' : '成果目录尚未创建，点击下方「开始合稿」生成 Word 成品。'),
              })
              : visibleFiles.length === 0
                ? h(UiEmptyState, { compact: true, title: '当前筛选下暂无成稿' })
                : h('div', { className: 'sw-asm-list' },
                  ...visibleFiles.map((f) => {
                    const isPdf = isPdfFile(f)
                    const isXlsx = isXlsxFile(f)
                    const isCurrentAsm = asm?.ok === true && ((rel !== '' && f.rel === rel) || (pdfRel !== '' && f.rel === pdfRel))
                    const isHighlighted = highlightedRel !== '' && f.rel === highlightedRel
                    const tag = isHighlighted ? highlightedLabel : (isCurrentAsm ? '本次合稿' : (f.abs === latestAbs ? '最新' : ''))
                    const checked = batchMode && selectedSet.has(f.rel)
                    const extCls = isPdf ? 'sw-asm-ext-pdf' : (isXlsx ? 'sw-asm-ext-xlsx' : 'sw-asm-ext-word')
                    const extLabel = isPdf ? 'PDF' : (isXlsx ? 'Excel' : 'Word')
                    const isRenamingThis = renamingRel !== '' && renamingRel === f.rel
                    const canRename = !batchMode && !props.assembling && !pdfJobRunning && !deletingFiles && !renamingBusy
                    const menuOpen = rowMenuRel === f.rel
                    return h('div', {
                      key: f.abs,
                      className: 'sw-asm-row' + (checked ? ' selected' : '') + (isHighlighted ? ' hl' : '') + (isRenamingThis ? ' sw-asm-row-renaming' : ''),
                      title: isRenamingThis ? undefined : f.abs,
                    },
                      batchMode
                        ? h('input', {
                          type: 'checkbox',
                          className: 'sw-asm-chk',
                          checked,
                          disabled: deletingFiles,
                          'aria-label': '选中 ' + f.name,
                          onChange: () => toggleSelectRel(f.rel),
                        })
                        : null,
                      isRenamingThis
                        ? h('div', { className: 'sw-asm-row-main' },
                          h('div', { className: 'sw-asm-rename-box' },
                            h('span', { className: 'sw-asm-ext ' + extCls }, extLabel),
                            h('div', { className: 'sw-asm-rename-field' + (renameErr !== '' ? ' err' : '') },
                              h('input', {
                                ref: renameInputRef,
                                type: 'text',
                                className: 'sw-input sw-asm-rename-in',
                                value: renameDraft,
                                disabled: renamingBusy,
                                'aria-label': '新文件名',
                                placeholder: '输入新文件名（不含扩展名）',
                                onChange: (e: { target: { value: string } }) => {
                                  setRenameDraft(e.target.value)
                                  if (renameErr !== '') setRenameErr('')
                                },
                                onKeyDown: (e: { key: string; preventDefault: () => void; stopPropagation: () => void }) => {
                                  if (e.key === 'Enter') {
                                    e.preventDefault()
                                    e.stopPropagation()
                                    void submitRename(f)
                                  } else if (e.key === 'Escape') {
                                    e.preventDefault()
                                    e.stopPropagation()
                                    cancelRename()
                                  }
                                },
                              }),
                              renameExt !== ''
                                ? h('span', { className: 'sw-asm-rename-ext', title: '扩展名已锁定，不可更改' }, renameExt)
                                : null,
                            ),
                            h('div', { className: 'sw-asm-rename-acts' },
                              h('button', {
                                type: 'button',
                                className: 'sw-mini pri',
                                disabled: renamingBusy,
                                onClick: () => { void submitRename(f) },
                              }, renamingBusy ? '保存中…' : '保存'),
                              h('button', {
                                type: 'button',
                                className: 'sw-mini',
                                disabled: renamingBusy,
                                onClick: () => cancelRename(),
                              }, '取消'),
                            ),
                          ),
                          renameErr !== ''
                            ? h('div', { className: 'sw-asm-rename-err', role: 'alert' }, renameErr)
                            : h('div', { className: 'sw-asm-meta' }, fmtMin(f.mtime) + ' · ' + fmtBytes(f.bytes)),
                        )
                        : h('div', { className: 'sw-asm-row-main' },
                          h('div', { className: 'sw-asm-row-top' },
                            h('span', { className: 'sw-asm-ext ' + extCls }, extLabel),
                            h('span', {
                              className: 'sw-asm-name' + (canRename ? ' can-rename' : ''),
                              title: canRename ? (f.name + '（双击重命名）') : f.name,
                              onDoubleClick: () => { if (canRename) startRename(f) },
                            }, f.name),
                            tag === '' ? null : h('span', { className: 'sw-asm-tag' }, tag),
                          ),
                          h('div', { className: 'sw-asm-meta' }, fmtMin(f.mtime) + ' · ' + fmtBytes(f.bytes)),
                        ),
                      isRenamingThis
                        ? null
                        : h('div', { className: 'sw-asm-acts' },
                          h('button', {
                            type: 'button',
                            className: 'sw-mini sw-asm-open-btn',
                            disabled: props.assembling || openingPath === f.abs,
                            title: isPdf ? '用系统默认程序打开这份 PDF' : (isXlsx ? '用系统默认程序打开这份 Excel' : '用系统默认程序打开这份 Word'),
                            onClick: () => { void openIt('/unit/open-file', { path: f.abs }) },
                          }, openingPath === f.abs ? '打开中…' : '打开'),
                          h('button', {
                            type: 'button',
                            className: 'sw-mini',
                            disabled: props.assembling,
                            title: isPdf ? '下载这份 PDF 到本地' : (isXlsx ? '下载这份 Excel 到本地' : '下载这份 Word 到本地'),
                            onClick: () => downloadRelFile(f.rel, f.name),
                          }, '下载'),
                          h(SplitRowMoreMenu, {
                            open: menuOpen,
                            ariaLabel: '更多操作：' + f.name,
                            title: '更多操作',
                            onToggle: () => setRowMenuRel((cur) => (cur === f.rel ? '' : f.rel)),
                            onClose: () => setRowMenuRel(''),
                          },
                            !isPdf && !isXlsx
                              ? h('button', {
                                type: 'button',
                                role: 'menuitem',
                                className: 'sw-split-more-item',
                                disabled: props.assembling || pdfJobRunning,
                                title: '将这份 Word 成品转为同名 PDF（同步更新目录与图表目录页码）',
                                onClick: () => {
                                  setRowMenuRel('')
                                  void convertToPdf(f)
                                },
                              }, convertingFile === f.rel ? '转换中…' : '转 PDF')
                              : null,
                            !batchMode
                              ? h('button', {
                                type: 'button',
                                role: 'menuitem',
                                className: 'sw-split-more-item',
                                disabled: props.assembling || pdfJobRunning || deletingFiles || renamingBusy,
                                title: '重命名这份历史成稿（保留原扩展名，不覆盖已有文件）',
                                onClick: () => {
                                  setRowMenuRel('')
                                  startRename(f)
                                },
                              }, '重命名')
                              : null,
                            h('button', {
                              type: 'button',
                              role: 'menuitem',
                              className: 'sw-split-more-item',
                              disabled: props.assembling || (isShareEnv && openingPath === f.abs),
                              title: isShareEnv
                                ? '调起系统预览窗，点预览窗左下角「分享」即可发送'
                                : '在文件夹中显示',
                              onClick: () => {
                                setRowMenuRel('')
                                if (isShareEnv) {
                                  void openIt('/unit/open-file', { path: f.abs, share: true })
                                } else {
                                  void openIt('/unit/open-dir', { select: f.abs })
                                }
                              },
                            }, isShareEnv ? '分享' : '在文件夹中定位'),
                            h('div', { className: 'sw-split-more-sep', role: 'separator' }),
                            h('button', {
                              type: 'button',
                              role: 'menuitem',
                              className: 'sw-split-more-item danger',
                              disabled: props.assembling || convertingFile !== '' || deletingFiles || renamingBusy,
                              title: '从磁盘删除这份历史成稿',
                              onClick: () => {
                                setRowMenuRel('')
                                setDelConfirmPruneInfo(null)
                                setDelConfirmTargets([f])
                              },
                            }, '删除'),
                          ),
                        ),
                    )
                  }),
                ),
      ),
      openErr === '' ? null : h('div', { className: 'sw-create-err', role: 'alert' }, openErr),
      asm?.error == null || asm.error === ''
        ? null
        : h('div', { className: 'sw-err', role: 'alert', style: { whiteSpace: 'pre-wrap' } }, '合稿失败：' + asm.error),
      pdfFailed
        ? h('div', { className: 'sw-asm-pdf-err', role: 'alert' },
          h('b', null, 'PDF 生成失败（Word 成品已保留，可正常打开）：'),
          String(asm?.pdfError ?? ''),
        )
        : null,
      isHistoryMode || otherWarnings.length === 0
        ? null
        : (() => {
          const warnSummary = summarizeAssembleWarnings(otherWarnings)
          const sumParts: string[] = []
          if (warnSummary.missingTable > 0) sumParts.push('缺表注 ' + String(warnSummary.missingTable))
          if (warnSummary.missingFigure > 0) sumParts.push('缺图注 ' + String(warnSummary.missingFigure))
          if (sumParts.length > 0 && warnSummary.other > 0) sumParts.push('其他 ' + String(warnSummary.other))
          const unitCandidates = (props.units ?? []).map((u) => ({
            id: u.id,
            title: u.title,
            headingNum: props.headingNums?.[u.id] ?? '',
          }))
          const unitIdSet = new Set(unitCandidates.map((u) => u.id))
          const extraCandidates = (props.nodes ?? [])
            .filter((u) => !unitIdSet.has(u.id))
            .map((u) => ({
              id: u.id,
              title: u.title,
              headingNum: props.headingNums?.[u.id] ?? '',
            }))
          const warningCandidates = unitCandidates.concat(extraCandidates)
          return h('div', { className: 'sw-asm-warns' },
            h('div', { className: 'sw-asm-warns-h' },
              h('span', null, '合稿提醒（' + String(otherWarnings.length) + ' 条，不挡出稿）'),
              sumParts.length > 0 ? h('span', { className: 'sw-asm-warns-sum' }, sumParts.join(' · ')) : null,
            ),
            h('ul', { className: 'sw-asm-warns-list' }, ...otherWarnings.map((w, i) => {
              const hit = props.onJumpToNode != null ? matchWarningChapter(w, warningCandidates) : null
              return h('li', { key: 'w' + String(i), className: 'sw-asm-warn-li' },
                h('span', { className: 'sw-asm-warn-txt', title: w }, formatAssembleWarningDisplay(w)),
                hit != null && props.onJumpToNode != null
                  ? h('button', {
                    type: 'button',
                    className: 'sw-asm-warn-jump',
                    title: '关闭弹窗并定位到章节：' + (hit.headingNum ? hit.headingNum + ' ' : '') + hit.title,
                    onClick: () => props.onJumpToNode?.(hit.id),
                  }, '定位 →')
                  : null,
              )
            })),
          )
        })(),
      isHistoryMode || ((asm?.stdout ?? '') === '' && (asm?.stderr ?? '') === '')
        ? null
        : h('details', { className: 'sw-asm-log' },
          h('summary', null, '转换器输出'),
          h('pre', null, (asm?.stdout ?? '') + (asm?.stderr == null || asm.stderr === '' ? '' : '\n' + asm.stderr))),
      ),
    ),
  ),
    delConfirmTargets != null && delConfirmTargets.length > 0
      ? h(ConfirmDialog, {
        title: delConfirmPruneInfo != null
          ? '清理旧版历史成稿？'
          : (delConfirmTargets.length === 1
            ? '删除历史成稿？'
            : ('删除选中的 ' + String(delConfirmTargets.length) + ' 份历史成稿？')),
        tone: 'danger',
        busy: deletingFiles,
        cancelLabel: '取消',
        confirmLabel: delConfirmPruneInfo != null
          ? ('确认清理 (' + String(delConfirmTargets.length) + ')')
          : (delConfirmTargets.length === 1 ? '确认删除' : ('确认删除 (' + String(delConfirmTargets.length) + ')')),
        body: h('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px' } },
          delConfirmPruneInfo != null
            ? h('div', { className: 'sw-del-confirm-note' },
              '将清理 ' + String(delConfirmTargets.length) + ' 份较早的历史成稿，保留最近 ' + String(delConfirmPruneInfo.keepCount) + ' 版，预计释放约 ' + (fmtBytes(delConfirmPruneInfo.totalBytes) || '0 B') + '，不影响项目节点数据。')
            : null,
          h('ul', { className: 'sw-del-confirm-list' },
            ...delConfirmTargets.map((f) => h('li', { key: f.abs }, f.name)),
          ),
          h('div', { className: 'sw-del-confirm-note' },
            delConfirmPruneInfo != null
              ? '仅删除磁盘上的这些较早成稿文件，不影响项目节点与历史版本记录，删除后不可恢复。'
              : (delConfirmTargets.length === 1
                ? '仅删除磁盘上的这份成稿文件，不影响项目节点与历史版本记录，删除后不可恢复。'
                : '仅删除磁盘上的这些成稿文件，不影响项目节点与历史版本记录，删除后不可恢复。')),
        ),
        onCancel: () => {
          if (!deletingFiles) {
            setDelConfirmTargets(null)
            setDelConfirmPruneInfo(null)
          }
        },
        onConfirm: () => { void execDeleteFiles(delConfirmTargets, delConfirmPruneInfo) },
      })
      : null,
    formatModalOpen
      ? h(FormatLibraryModal, {
        mode: 'project',
        projectDir: props.dir,
        projectName: props.projectName,
        onClose: () => setFormatModalOpen(false),
      })
      : null,
  )
}

/** 回收：二次确认弹层（误点一下就把在跑的节点放回待办，代价太大） */
export function ReclaimModal(props: {
  dir: string
  running: boolean
  /** R10：项目里「阻塞（失败暂停）」的节点数 —— 回收按定义不碰它们，但必须说清，否则人以为回收坏了 */
  blockedCount: number
  onRetryBlocked: () => void
  onDone: () => Promise<void> | void
  onClose: () => void
  toast: (s: string) => void
}): unknown {
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [done, setDone] = useState<number | null>(null)
  const [skipMsg, setSkipMsg] = useState('')
  const submit = async (): Promise<void> => {
    setBusy(true); setErr(''); setSkipMsg('')
    try {
      const j = await apiPost<{ ok?: boolean; error?: string; reclaimed?: string[]; skipped?: Array<{ id: string; reason: string }> }>(API + '/unit/reclaim', { dialog: props.dir, project: props.dir })
      if (j.ok !== true) { setErr(String(j.error ?? '请求失败')); return }
      const reclaimed = Array.isArray(j.reclaimed) ? j.reclaimed : []
      const n = reclaimed.length
      const skip = Array.isArray(j.skipped) ? j.skipped : []
      setDone(n)
      setSkipMsg(skip.length === 0 ? '' : skip.map((s) => s.id + '：' + s.reason).join('；'))
      props.toast(n === 0 ? (skip.length > 0 ? '没有可重置的：' + skip[0].reason : '没有卡住的节点') : '已重置 ' + n + ' 个节点：' + reclaimed.join('、'))
      await props.onDone()
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }
  return h(Sheet, { title: '节点出错重试', sub: '把卡在「生成中」的放回「待生成」', onClose: props.onClose },
    h('div', { className: 'sw-form' },
      h('div', { className: 'sw-form-warn' },
        '这里只清掉卡住的占用，不会自动重跑，也不算节点的失败次数。',
        h('br'),
        '用在：进程崩了、断网、超时没结算，节点一直显示「生成中」、开工被挡住的时候。',
        h('br'),
        '正在跑的节点不会被清（那要停下来请用「中止」）。'),
      // R10：失败暂停（阻塞）的节点不在重置范围内 —— 这是最容易被误解的一条，写在弹层里并给出正确入口。
      props.blockedCount === 0
        ? null
        : h('div', { className: 'sw-form-hint' },
          '另有 ' + String(props.blockedCount) + ' 个节点是「阻塞（失败暂停）」，这里不处理它们（没有占用可清）。要重新生成请用工具条的「节点阻塞重试」。',
          h('button', {
            className: 'sw-mini', style: { marginLeft: '8px' },
            onClick: () => { props.onRetryBlocked() },
          }, '去节点阻塞重试')),
      props.running
        ? h('div', { className: 'sw-form-hint', style: { color: '#b45309' } }, '注意：当前这一轮还在跑。重置会把正在写的节点放回待办，那个子代理的产出可能被丢弃。')
        : null,
      done == null ? null : h('div', { className: 'sw-form-hint' }, done === 0
        ? (props.blockedCount > 0
          ? '没有可重置的节点（当前没有卡在「生成中」的；' + String(props.blockedCount) + ' 个是阻塞，见上一行）。'
          : '没有可重置的节点（当前没有卡住的）。')
        : ('已重置 ' + done + ' 个节点，可以重新开工了。')),
      skipMsg === '' ? null : h('div', { className: 'sw-form-hint', style: { color: '#b45309' } }, '跳过：' + skipMsg),
      err === '' ? null : h('div', { className: 'sw-create-err', role: 'alert' }, err),
      h('div', { className: 'sw-form-f' },
        h('button', { className: 'sw-btn', onClick: props.onClose }, done == null ? '取消' : '关闭'),
        done != null
          ? null
          : h('button', { className: 'sw-btn pri', disabled: busy, onClick: () => { void submit() } }, busy ? '处理中…' : '确认重置'),
      ),
    ),
  )
}

/**
 * R10：重试阻塞（失败暂停）的节点。
 *
 * 为什么单列一个入口：R9 起"失败不自动重试"，判不过/超时/产物没落地都直接停成 `blocked`；
 * 而「开工」只派就绪节点（blocked 不在四池计划里）、「回收」按定义只收卡在「生成中」的。
 * 于是工具条上没有任何出口（只能在详情栏一个个点「重新开工」）。这里一次列清楚并批量重派：
 * 调 `/unit/run` 带 `ids`（服务端把 blocked 清回 to-write 再走四池计划）。
 */
export function RetryBlockedModal(props: {
  dir: string
  blocked: Array<{ id: string; title: string; reason: string }>
  onDone: () => Promise<void> | void
  onClose: () => void
  toast: (s: string) => void
}): unknown {
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [done, setDone] = useState<{ ids: string[]; skipped: Array<{ id: string; reason: string }> } | null>(null)
  const submit = async (): Promise<void> => {
    setBusy(true); setErr('')
    try {
      const r = await fetch(API + '/unit/run', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ dialog: props.dir, project: props.dir, ids: props.blocked.map((b) => b.id) }),
      })
      const j = await bodyOf<{ ok?: boolean; error?: string; ids?: string[]; queued?: boolean; skipped?: Array<{ id: string; reason: string }> }>(r)
      if (!r.ok || j.ok !== true) { setErr(String(j.error ?? ('HTTP ' + String(r.status)))); return }
      const ids = Array.isArray(j.ids) ? j.ids.map(String) : []
      const skip = Array.isArray(j.skipped) ? j.skipped : []
      setDone({ ids, skipped: skip })
      if (j.queued === true) {
        props.toast('当前并发槽位已满，已加入队列，空闲后自动开跑')
      } else {
        props.toast('已重新生成 ' + String(ids.length) + ' 个' + (skip.length === 0 ? '' : '，跳过 ' + String(skip.length) + ' 个'))
      }
      await props.onDone()
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }
  return h(Sheet, {
    title: '节点阻塞重试 ' + String(props.blocked.length),
    sub: '抛开失败历史、新开干净对话重新生成',
    onClose: props.onClose,
  },
    h('div', { className: 'sw-form' },
      h('div', { className: 'sw-form-warn' },
        '失败不会自动重试：节点判不过 / 超时 / 产物没落地就停在「阻塞」，「开工」也捡不到它，所以要有这一步。',
        h('br'),
        '重试将抛开失败历史、新开干净对话重新生成（不续用旧对话、不读旧失败记录）；attempts 照记、不动产物路径；结算通过后会变成「待确认」，要人再签一次。'),
      h('div', { className: 'sw-block' },
        h('div', { className: 'sw-block-h' }, '将重新生成 ' + String(props.blocked.length) + ' 个'),
        h('div', { className: 'sw-block-b' },
          props.blocked.map((b) => h('div', { key: b.id, className: 'sw-audit-l', title: b.reason },
            h('b', null, b.id + ' ' + b.title),
            b.reason === '' ? null : h('span', { className: 'sw-hint' }, ' · ' + b.reason),
          )),
        ),
      ),
      done == null
        ? null
        : h('div', { className: 'sw-form-hint' },
          '已重新生成 ' + String(done.ids.length) + ' 个：' + done.ids.join('、')
          + (done.skipped.length === 0 ? '' : '；跳过 ' + done.skipped.map((s) => s.id + '（' + s.reason + '）').join('；'))),
      err === '' ? null : h('div', { className: 'sw-create-err', role: 'alert' }, err),
      h('div', { className: 'sw-form-f' },
        h('button', { className: 'sw-btn', onClick: props.onClose }, done == null ? '取消' : '关闭'),
        done != null
          ? null
          : h('button', {
            className: 'sw-btn pri',
            disabled: busy || props.blocked.length === 0,
            onClick: () => { void submit() },
          }, busy ? '重新生成中…' : ('确认重新生成 ' + String(props.blocked.length) + ' 个')),
      ),
    ),
  )
}

/** 移动节点：选一个父模块（拖放不灵时的替代入口） */
export function MoveUnitModal(props: {
  dir: string
  unit: { id: string; title: string }
  modules: Array<{ id: string; title: string; depth: number }>
  onDone: () => Promise<void> | void
  onClose: () => void
  toast: (s: string) => void
}): unknown {
  const [parent, setParent] = useState(props.modules[0]?.id ?? '')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const submit = async (): Promise<void> => {
    if (parent === '') { setErr('先选一个目标模块'); return }
    setBusy(true); setErr('')
    try {
      const j = await apiPost<{ ok?: boolean; error?: string }>(API + '/unit/edit', { dialog: props.dir, project: props.dir, id: props.unit.id, fields: { parent } })
      if (j.ok !== true) { setErr(String(j.error ?? '请求失败')); return }
      await props.onDone()
      props.toast('已移动「' + props.unit.title + '」')
      props.onClose()
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }
  return h(Sheet, { title: '移动节点', sub: props.unit.title, onClose: props.onClose },
    h('div', { className: 'sw-form' },
      h('label', { className: 'sw-form-row' }, h('span', null, '移到哪个模块下'),
        h(UiSelectMenu, {
          block: true,
          ariaLabel: '移到哪个模块下',
          value: parent,
          searchable: props.modules.length > 8,
          searchPlaceholder: '搜索目标模块…',
          options: props.modules.map((m) => ({
            value: m.id,
            label: '　'.repeat(m.depth) + m.title,
            title: m.title,
          })),
          onChange: (v: string) => setParent(v),
        }),
      ),
      h('div', { className: 'sw-form-hint' }, '只改归属，不动生成内容路径和依赖；拖放不灵时用这里。'),
      err === '' ? null : h('div', { className: 'sw-create-err', role: 'alert' }, err),
      h('div', { className: 'sw-form-f' },
        h('button', { className: 'sw-btn', onClick: props.onClose }, '取消'),
        h('button', { className: 'sw-btn pri', disabled: busy, onClick: () => { void submit() } }, busy ? '移动中…' : '移动'),
      ),
    ),
  )
}
