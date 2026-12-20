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
import type { DocFormatRecord } from '../formatlib.js'
import { API, apiGet, apiPost } from './http.js'
import { FORMAT_CHANGED_EVENT, loadEffectiveFormat } from './doc-render.js'
import { ArtPreview, type HighlightSpec } from './mdview.js'
import { createEmptyMdTable, serializeMdTable, type MdTable } from './mdtable.js'
import { RenderedBlockEditor, insertBlockAfter, replaceBlockSlice, type BlockImageUploadTarget, type EditableBlock } from './blockeditor.js'
import { HScrollBar, InfoHelpButton, MdTableModal, Sheet, UiIcon, useMobileNarrow } from './ui-shared.js'
import { findAllMatchOffsets, replaceAllLiteral } from './search-modal.js'
import { SvgEditorModal } from './svg-editor.js'
import { VersionNoteModal } from './version-note.js'
import { KnowledgeInsertModal } from './knowledge-project-modals.js'
import { isModKey, shortcutKeyOf } from './editor-shortcuts.js'
import { resolveExternalArtifactSync } from './preview-draft-reconcile.js'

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

export interface ArtifactEditModalProps {
  dir: string
  nodeId: string
  title: string
  sub?: string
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
    const vv = window.visualViewport
    const sync = (): void => {
      if (vv == null) {
        setVvRect(null)
        return
      }
      const h = Math.max(240, Math.round(vv.height))
      const top = Math.max(0, Math.round(vv.offsetTop))
      const kbOpen = vv.height < window.innerHeight - 80
      setVvRect((prev) => (prev != null && prev.h === h && prev.top === top && prev.kbOpen === kbOpen ? prev : { h, top, kbOpen }))
    }
    sync()
    vv?.addEventListener('resize', sync)
    vv?.addEventListener('scroll', sync)
    window.addEventListener('resize', sync)
    return () => {
      vv?.removeEventListener('resize', sync)
      vv?.removeEventListener('scroll', sync)
      window.removeEventListener('resize', sync)
    }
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
  const [imgBusy, setImgBusy] = useState(false)
  const [localMediaRev, setLocalMediaRev] = useState(0)
  const mediaRev = (props.mediaRev ?? 0) + localMediaRev
  const [svgEditRel, setSvgEditRel] = useState('')
  const [kbInsertOpen, setKbInsertOpen] = useState(false)
  const [tableModal, setTableModal] = useState<{
    initial: MdTable
    range: { start: number; end: number } | null
    insertAfterBlock?: EditableBlock | null
  } | null>(null)
  const [, setHistTick] = useState(0)
  const [ribbonSlotEl, setRibbonSlotEl] = useState<HTMLDivElement | null>(null)

  const workRef = useRef<HTMLDivElement | null>(null)
  const editFindInRef = useRef<HTMLInputElement | null>(null)
  const editRepInRef = useRef<HTMLInputElement | null>(null)
  const undoStackRef = useRef<string[]>([])
  const redoStackRef = useRef<string[]>([])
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
    void apiGet<{ ok?: boolean; text?: string; sha1?: string; truncated?: boolean; error?: string }>(
      API + '/artifact?dialog=' + encodeURIComponent(props.dir) + '&unit=' + encodeURIComponent(props.nodeId) + '&full=1',
    )
      .then((j) => {
        if (!alive) return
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
        undoStackRef.current = []
        redoStackRef.current = []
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

  const editMatches = editFindOpen && editFindQ !== ''
    ? findAllMatchOffsets(draft, editFindQ, editFindCase)
    : []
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
    const matches = findAllMatchOffsets(draft, editFindQ, editFindCase)
    if (matches.length === 0) return
    const nextIdx = ((editSafeIdx + delta) % matches.length + matches.length) % matches.length
    setEditFindIdx(nextIdx)
  }

  const pushUndoSnapshot = (text: string): void => {
    const stack = undoStackRef.current
    const top = stack[stack.length - 1]
    if (top != null && top === text) return
    stack.push(text)
    if (stack.length > 80) stack.shift()
    redoStackRef.current = []
    setHistTick((t) => t + 1)
  }

  const applyDraftEdit = (nextText: string): void => {
    const cur = draftRef.current
    if (nextText === cur) return
    pushUndoSnapshot(cur)
    draftRef.current = nextText
    setDraft(nextText)
  }

  const undoEdit = (): void => {
    editorFlushRef.current?.()
    const stack = undoStackRef.current
    if (stack.length === 0) return
    const prev = stack.pop()!
    redoStackRef.current.push(draftRef.current)
    draftRef.current = prev
    setDraft(prev)
    setHistTick((t) => t + 1)
  }

  const redoEdit = (): void => {
    editorFlushRef.current?.()
    const stack = redoStackRef.current
    if (stack.length === 0) return
    const next = stack.pop()!
    undoStackRef.current.push(draftRef.current)
    draftRef.current = next
    setDraft(next)
    setHistTick((t) => t + 1)
  }

  const replaceEditCurrent = (): void => {
    const matches = findAllMatchOffsets(draft, editFindQ, editFindCase)
    if (matches.length === 0) return
    const idx = editSafeIdx
    const [start, end] = matches[idx]
    const nextDraft = draft.slice(0, start) + editRepText + draft.slice(end)
    pushUndoSnapshot(draft)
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
    const { next, count } = replaceAllLiteral(draft, editFindQ, editRepText, editFindCase)
    if (count === 0) return
    pushUndoSnapshot(draft)
    setDraft(next)
    setEditFindIdx(0)
    props.toast('本节已替换 ' + String(count) + ' 处（保存后生效）')
  }

  const applyTableModal = (tbl: MdTable): void => {
    const md = serializeMdTable(tbl)
    const cur = tableModal
    setTableModal(null)
    if (cur == null) return
    if (cur.range != null) {
      const next = draft.slice(0, cur.range.start) + md + draft.slice(cur.range.end)
      applyDraftEdit(next)
      return
    }
    if (cur.insertAfterBlock !== undefined) {
      const next = insertBlockAfter(draft, cur.insertAfterBlock, md)
      applyDraftEdit(next)
    }
  }

  const uploadImageToServer = async (file: File): Promise<{ relPath: string; alt: string } | null> => {
    if (imgBusy) return null
    if (file.size > 10 * 1024 * 1024) {
      props.toast('图片超过 10MB 上限，请压缩后再插入')
      return null
    }
    setImgBusy(true)
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(String(reader.result ?? ''))
        reader.onerror = () => reject(new Error('读取图片文件失败'))
        reader.readAsDataURL(file)
      })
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
    if (target.mode === 'replace') {
      const nextAlt = target.block.alt !== '' ? target.block.alt : res.alt
      const md = '![' + nextAlt + '](' + res.relPath + ')'
      applyDraftEdit(replaceBlockSlice(draft, target.block, md))
      props.toast('已替换图片：' + res.relPath)
      return
    }
    const md = '![' + res.alt + '](' + res.relPath + ')'
    applyDraftEdit(insertBlockAfter(draft, target.block, md))
    props.toast('已插入图片：' + res.relPath)
  }

  const requestClose = (): void => {
    if (saveBusy) return
    editorFlushRef.current?.()
    if (askCancel) { setAskCancel(false); return }
    if (draftRef.current !== editOrig) { setAskCancel(true); return }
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
      setHistTick((t) => t + 1)
      setConflictState(null)
      props.toast('已重新加载该节最新正文')
    } catch (e) {
      setSaveErr(e instanceof Error ? e.message : String(e))
    } finally {
      setReloadBusy(false)
    }
  }

  const commitSaveContent = async (note: string, opts?: { forceOverwrite?: boolean }): Promise<boolean> => {
    if (saveBusy || loading || truncated || loadErr !== '') return false
    editorFlushRef.current?.()
    const latestDraft = draftRef.current
    if (latestDraft.trim() === '') { setSaveErr('内容为空，不能保存（空白产物等于未产出）'); return false }
    setSaveBusy(true)
    setSaveErr('')
    try {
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
      setNoteModalOpen(false)
      const msg = props.savedToastText != null
        ? props.savedToastText(j)
        : (j.unchanged === true ? '内容没有变化，未新建版本' : '已保存为 v' + String(j.n) + '（新版本，确认已取消）')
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
    const latestDraft = draftRef.current
    if (latestDraft.trim() === '') { setSaveErr('内容为空，不能保存（空白产物等于未产出）'); return }
    if (latestDraft === editOrig) {
      props.toast('内容没有变化，未新建版本')
      return
    }
    setSaveErr('')
    setConflictState(null)
    setNoteModalOpen(true)
  }

  const handleEscape = (): void => {
    if (typeof document !== 'undefined' && document.querySelector('.sw-be-ctx') != null) return
    if (svgEditRel !== '') return
    if (noteModalOpen) { if (!saveBusy) setNoteModalOpen(false); return }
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
  useEffect(() => {
    if (typeof document === 'undefined') return
    const onKey = (e: KeyboardEvent): void => {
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
      const tag = ((e.target as HTMLElement | null)?.tagName ?? '').toUpperCase()
      if (tag !== 'INPUT' && tag !== 'TEXTAREA' && tableModal == null) {
        if (!e.shiftKey && k === 'z') {
          editorFlushRef.current?.()
          if (undoStackRef.current.length > 0) {
            e.preventDefault()
            e.stopPropagation()
            undoEdit()
            return
          }
        }
        if (((k === 'y' && !e.shiftKey) || (e.shiftKey && k === 'z')) && redoStackRef.current.length > 0) {
          e.preventDefault()
          e.stopPropagation()
          redoEdit()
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
    document.addEventListener('keydown', onKey, true)
    return () => { document.removeEventListener('keydown', onKey, true) }
  }, [editFindQ, editView, draft, editOrig, saveBusy, askCancel, tableModal, editFindOpen, loading, truncated, loadErr, props.variant, noteModalOpen, svgEditRel, isFullscreen])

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

  const headControls = isMobile
    ? h(HScrollBar, { className: 'sw-edhead-acts-hs', innerClassName: 'sw-edhead-acts is-mobile', size: 'sub', fadeBg: '#ffffff' },
      h('div', { className: 'sw-edseg', role: 'group', 'aria-label': '视图模式' },
        h('button', {
          type: 'button',
          className: 'sw-edseg-b' + (editView === 'view' ? ' on' : ''),
          title: '纯净渲染成品浏览态',
          onClick: () => setEditView('view'),
        }, '浏览'),
        h('button', {
          type: 'button',
          className: 'sw-edseg-b' + (editView === 'edit' ? ' on' : ''),
          title: '所见即所得渲染直编',
          onClick: () => setEditView('edit'),
        }, '编辑'),
      ),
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
      h('div', { className: 'sw-edseg', role: 'group', 'aria-label': '视图模式' },
        h('button', {
          type: 'button',
          className: 'sw-edseg-b' + (editView === 'view' ? ' on' : ''),
          title: '切换为纯净渲染成品浏览态（隐藏编辑框与悬浮条）',
          onClick: () => setEditView('view'),
        }, '浏览'),
        h('button', {
          type: 'button',
          className: 'sw-edseg-b' + (editView === 'edit' ? ' on' : ''),
          title: '在渲染态直接点击段落、标题、题注、表格与图片进行编辑',
          onClick: () => setEditView('edit'),
        }, '编辑'),
      ),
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

  const editorBody = h('div', { className: 'sw-art-editmodal' },
    isMobile && saveErr !== ''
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
        h('span', null, '生成内容有改动未保存，关闭会丢掉。'),
        h('span', { className: 'sw-grow' }),
        h('button', { className: 'sw-btn pri', disabled: saveBusy, onClick: () => { void saveContent() } },
          saveBusy ? '保存中…' : '保存'),
        h('button', { className: 'sw-btn danger', disabled: saveBusy, onClick: props.onClose }, '放弃'))
      : null,
    !loading && loadErr === '' && editFindOpen
      ? h('div', { className: 'sw-edfind', role: 'search' },
        h('div', { className: 'sw-edfind-row' },
          h('input', {
            ref: editFindInRef,
            type: 'text',
            className: 'sw-edfind-in',
            value: editFindQ,
            placeholder: '本节查找…（Enter 下一处，Shift+Enter 上一处）',
            'aria-label': '本节查找',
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
          h('span', { className: 'sw-edfind-cnt' + (editFindQ !== '' && editMatches.length === 0 ? ' none' : '') },
            editFindQ === ''
              ? '0/0'
              : editMatches.length === 0
                ? '第 0/0 处'
                : '第 ' + String(editSafeIdx + 1) + '/' + String(editMatches.length) + ' 处',
          ),
          h('button', {
            type: 'button',
            className: 'sw-mini',
            disabled: editMatches.length === 0,
            title: '上一处（Shift+Enter）',
            onClick: () => jumpEditMatch(-1),
          }, '上一处'),
          h('button', {
            type: 'button',
            className: 'sw-mini',
            disabled: editMatches.length === 0,
            title: '下一处（Enter）',
            onClick: () => jumpEditMatch(1),
          }, '下一处'),
          h('label', { className: 'sw-search-opt', title: '区分字母大小写' },
            h('input', {
              type: 'checkbox',
              checked: editFindCase,
              onChange: () => {
                setEditFindCase((c) => !c)
                setEditFindIdx(0)
              },
            }),
            '区分大小写',
          ),
          h('button', {
            type: 'button',
            className: 'sw-x',
            title: '关闭查找条（Esc）',
            'aria-label': '关闭查找条',
            onClick: () => { setEditFindOpen(false); setEditFindRepOpen(false) },
          }, '×'),
        ),
        editFindRepOpen
          ? h('div', { className: 'sw-edfind-row' },
            h('input', {
              ref: editRepInRef,
              type: 'text',
              className: 'sw-edfind-in',
              value: editRepText,
              placeholder: '替换为…（留空表示删除，按字面量替换）',
              'aria-label': '本节替换为',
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
              disabled: editMatches.length === 0,
              title: '仅替换当前高亮的这一处',
              onClick: replaceEditCurrent,
            }, '替换当前'),
            h('button', {
              type: 'button',
              className: 'sw-mini',
              disabled: editMatches.length === 0,
              title: '替换本节正文中所有命中处（共 ' + String(editMatches.length) + ' 处）',
              onClick: replaceEditAll,
            }, '全部替换（' + String(editMatches.length) + '）'),
          )
          : null,
      )
      : null,
    !loading && loadErr === '' && editView === 'edit'
      ? h('div', { className: 'sw-ed-ribbon', role: 'region', 'aria-label': '正文与表格格式工具栏' },
        h('div', { className: 'sw-ribbon-slot', ref: setRibbonSlotEl }),
        h('span', { className: 'sw-ribbon-div' }),
        h('div', { className: 'sw-ribbon-fixed-r' },
          h('button', {
            type: 'button',
            className: 'sw-mini',
            disabled: undoStackRef.current.length === 0,
            title: '撤销上一步编辑（Ctrl+Z）',
            onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(),
            onClick: undoEdit,
          }, '↶ 撤销'),
          h('button', {
            type: 'button',
            className: 'sw-mini',
            disabled: redoStackRef.current.length === 0,
            title: '重做（Ctrl+Y / Ctrl+Shift+Z）',
            onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(),
            onClick: redoEdit,
          }, '↷ 重做'),
        ),
      )
      : null,
    loading
      ? h('div', { className: 'sw-vempty', style: { padding: '24px', textAlign: 'center' } }, '正在加载正文…')
      : loadErr !== ''
        ? h('div', { className: 'sw-warn', style: { margin: '14px' } }, loadErr)
        : h('div', { className: 'sw-edwork', ref: workRef },
          editView === 'edit'
            ? h('div', { className: 'sw-edpane-prev is-paper-canvas' },
              h(RenderedBlockEditor, {
                value: draft,
                onChange: (next: string) => applyDraftEdit(next),
                flushRef: editorFlushRef,
                dir: props.dir,
                rev: mediaRev,
                format: docFormat,
                highlight: activeHlSpec,
                toolbarPortalTarget: ribbonSlotEl,
                ...(isMobile
                  ? {}
                  : {
                    paperVisual: {
                      enabled: true,
                      initialOrientation: 'portrait',
                      alwaysSheet: true,
                      standalone: true,
                      padStyle,
                    },
                  }),
                focusQuery: initQ !== '' ? initQ : undefined,
                focusSeq: blockFocusSeq,
                toast: props.toast,
                onSave: () => { void saveContent() },
                onPreview: props.onPreviewImage,
                onEditTable: (tbl: MdTable, range: { start: number; end: number }) => {
                  setTableModal({ initial: tbl, range })
                },
                onInsertTableAfter: (block: EditableBlock | null) => {
                  setTableModal({ initial: createEmptyMdTable(3, 4), range: null, insertAfterBlock: block })
                },
                onUploadImage: (file: File, target: BlockImageUploadTarget) => uploadBlockImage(file, target),
                onEditSvg: (rel: string) => setSvgEditRel(rel),
                imgBusy,
                onBackfill: props.onBackfill,
              }),
            )
            : h('div', { className: 'sw-edpane-prev' + (isMobile ? '' : ' is-paper-canvas') },
              draft.trim() === ''
                ? h('div', { className: 'sw-edpane-prev-empty' }, '当前正文为空，切换至「编辑」开始撰写')
                : isMobile
                  ? h(ArtPreview, {
                    text: draft,
                    dir: props.dir,
                    docFormat,
                    onPreview: props.onPreviewImage,
                    rev: mediaRev,
                    highlight: activeHlSpec,
                  })
                  : h('div', { className: 'sw-be-sheets standalone' },
                    h('div', { className: 'sw-be-sheet', style: padStyle },
                      h(ArtPreview, {
                        text: draft,
                        dir: props.dir,
                        docFormat,
                        density: 'paper',
                        onPreview: props.onPreviewImage,
                        rev: mediaRev,
                        highlight: activeHlSpec,
                      }),
                    ),
                  ),
            ),
        ),
    tableModal != null
      ? h(MdTableModal, {
        initial: tableModal.initial,
        isEdit: tableModal.range != null,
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
        unitTitle: props.sub ?? props.title,
        toast: props.toast,
        onInsert: (snippetMd: string) => {
          editorFlushRef.current?.()
          const base = draftRef.current
          const sep = base.trim() === '' ? '' : (base.endsWith('\n\n') ? '' : (base.endsWith('\n') ? '\n' : '\n\n'))
          applyDraftEdit(base + sep + snippetMd.trim() + '\n')
          props.toast('已插入知识库片段（Ctrl+Z 可撤销）')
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
  )

  const footerWordCount = '当前 ' + String(draft.length) + ' 字'
  const saveBtnLabel = props.saveLabel ?? '保存为新版本'
  const mobileTitle = (() => {
    const rawSub = (props.sub ?? '').trim()
    if (rawSub !== '') {
      const firstPart = rawSub.split('·')[0]?.trim() ?? ''
      if (firstPart !== '') return firstPart
    }
    const stripped = props.title.replace(/^编辑(?:生成|本节)内容\s*[·:：-]?\s*/, '').trim()
    return stripped !== '' ? stripped : props.title
  })()
  const mobileVerPart = (() => {
    const rawSub = (props.sub ?? '').trim()
    const parts = rawSub.split('·').map((s) => s.trim()).filter((s) => s !== '')
    return parts.length > 1 ? parts.slice(1).join(' · ') : ''
  })()
  const mobileSubMeta = (mobileVerPart !== '' ? mobileVerPart + ' · ' : '') + String(draft.length) + ' 字'

  return h(Sheet, {
    key: 'art-edit',
    title: isMobile ? mobileTitle : props.title,
    sub: isMobile ? undefined : props.sub,
    subMeta: isMobile ? h('span', null, mobileSubMeta) : undefined,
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
    footer: isMobile
      ? undefined
      : h('div', { className: 'sw-sheet-f' },
        h('span', { className: 'sw-hint' }, footerWordCount),
        h('span', { className: 'sw-grow' }),
        saveErr !== '' ? h('span', { className: 'sw-warn' }, saveErr) : null,
        h('button', { type: 'button', className: 'sw-btn', disabled: saveBusy, onClick: requestClose }, '取消'),
        h('button', { type: 'button', className: 'sw-btn pri', disabled: saveBusy || loading || loadErr !== '', onClick: () => { void saveContent() } },
          h(UiIcon, { name: 'save' }), saveBusy ? '保存中…' : saveBtnLabel),
      ),
  }, editorBody)
}
