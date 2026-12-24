/**
 * 工作台助手（IM 会话浮窗）会话加载、消息发送、附件上传与批量确认动作模块（零 Hook，从 ImCenterModal 拆出）。
 */
import { createElement as h } from 'react'
import { createPortal } from 'react-dom'
import type { OriginalItemMeta, OriginalListResponse } from '../api.js'
import { API, apiGet, apiPost } from './http.js'
import { formatOriginalBytes, originalKindBadgeMeta } from './originals-logic.js'
import { DSHM_SHARE_SUCCESS_TOAST, hasDshmFileLocationBridge, hasDshmFilePreviewBridge, invokeDshmFileLocation, invokeDshmFilePreview, invokeDshmFileShare, isMobileOrTabletShareEnv } from './dshm-file.js'
import { stampName } from './unit-content.js'
import { formatBatchConfirmToast, reconcileIncomingImDetail } from './im-transcript.js'
import { computeImResizeFrame, setDocumentImDockWidthFast, setDocumentImResizing } from './im-dock-state.js'
import { resolveLocalProjectDir } from './ui-shared.js'
import type { ChatUiActionView, ConfirmAutoReceiptOption, ConfirmLocalEntry, ImAttachmentView, ImCenterModalProps, ImDockSide, ImMessagesResp, ImResizeDir, ImTab, ImThreadView, PendingConfirmReceiptEntry, SerialConfirmItemOutcome } from './im-center.js'

const IM_DETAIL_CACHE_MAX = 20

export function buildImCenterActionsBlock1(ctx: { activeId: string; activeIdRef: any; imDetailCacheRef: { current: Map<string, ImMessagesResp> }; imLastThreadByDir: any; imThreadCacheKey: (dir: string, tid: string) => string; loadMsgsSeqRef: { current: Map<string, number> }; modelPickSeqRef: { current: number }; pickDefaultActiveThreadId: any; props: ImCenterModalProps; scopeDirRef: any; setActiveId: (value: (string) | ((prev: string) => string)) => void; setCounts: any; setDetail: (value: (ImMessagesResp | null) | ((prev: ImMessagesResp | null) => ImMessagesResp | null)) => void; setLoadingMsgs: (value: (boolean) | ((prev: boolean) => boolean)) => void; setStreamError: (value: (string) | ((prev: string) => string)) => void; setThreads: (value: (ImThreadView[]) | ((prev: ImThreadView[]) => ImThreadView[])) => void; tabRef: { current: ImTab }; userPickedModelThreadRef: { current: { key: string; provider: string; model: string; effort: string; seq: number } | null } }) {
  const { activeId, activeIdRef, imDetailCacheRef, imLastThreadByDir, imThreadCacheKey, loadMsgsSeqRef, modelPickSeqRef, pickDefaultActiveThreadId, props, scopeDirRef, setActiveId, setCounts, setDetail, setLoadingMsgs, setStreamError, setThreads, tabRef, userPickedModelThreadRef } = ctx
activeIdRef.current = activeId

  const getCachedDetail = (dir: string, tid: string): ImMessagesResp | undefined => {
    if (tid === '') return undefined
    const k = imThreadCacheKey(dir, tid)
    const m = imDetailCacheRef.current
    const hit = m.get(k)
    if (hit !== undefined) {
      m.delete(k)
      m.set(k, hit)
    }
    return hit
  }

  const putCachedDetail = (dir: string, tid: string, val: ImMessagesResp): void => {
    if (tid === '') return
    const k = imThreadCacheKey(dir, tid)
    const m = imDetailCacheRef.current
    if (m.has(k)) {
      m.delete(k)
    } else if (m.size >= IM_DETAIL_CACHE_MAX) {
      const oldest = m.keys().next().value
      if (oldest !== undefined) m.delete(oldest)
    }
    m.set(k, val)
  }

  const loadThreads = async (dirOverride?: string): Promise<ImThreadView[]> => {
    const reqDir = dirOverride ?? scopeDirRef.current
    try {
      const j = await apiGet<{
        ok?: boolean
        threads?: ImThreadView[]
        counts?: { total: number; ideas: number; units?: number; running: number; alerts: number }
      }>(API + '/im/threads?project=' + encodeURIComponent(reqDir))
      if (scopeDirRef.current !== reqDir) return []
      if (j.ok === true && Array.isArray(j.threads)) {
        setThreads(j.threads)
        if (j.counts != null) {
          setCounts({
            total: j.counts.total,
            ideas: j.counts.ideas,
            units: j.counts.units ?? j.threads.filter((t) => t.kind === 'unit').length,
            running: j.counts.running,
            alerts: j.counts.alerts,
          })
        }
        setActiveId((cur) => pickDefaultActiveThreadId({
          scopeDir: reqDir,
          tab: tabRef.current,
          currentId: cur,
          lastSavedId: imLastThreadByDir.get(reqDir) ?? '',
          initialThreadId: props.initialThreadId ?? '',
          threads: j.threads!,
        }))
        return j.threads
      }
    } catch { /* 静默容错，下次轮询重试 */ }
    return []
  }

  const loadMessages = async (tid: string, quiet = false, dirOverride?: string): Promise<void> => {
    const reqDir = dirOverride ?? scopeDirRef.current
    if (tid === '') {
      setDetail(null)
      setLoadingMsgs(false)
      return
    }
    const cacheKey = imThreadCacheKey(reqDir, tid)
    const nextSeq = (loadMsgsSeqRef.current.get(cacheKey) ?? 0) + 1
    loadMsgsSeqRef.current.set(cacheKey, nextSeq)
    let effectiveQuiet = quiet
    if (!quiet) {
      const cached = getCachedDetail(reqDir, tid)
      if (cached != null && cached.threadId === tid) {
        setDetail(cached)
        setLoadingMsgs(false)
        effectiveQuiet = true
      } else {
        setDetail((prev) => (prev?.threadId === tid ? prev : null))
        setLoadingMsgs(true)
      }
    }
    const reqModelSeq = modelPickSeqRef.current
    try {
      let j = await apiGet<ImMessagesResp>(
        API + '/im/messages?project=' + encodeURIComponent(reqDir) + '&threadId=' + encodeURIComponent(tid),
      )
      if ((loadMsgsSeqRef.current.get(cacheKey) ?? 0) !== nextSeq) {
        return
      }
      const picked = userPickedModelThreadRef.current
      if (
        j.ok === true
        && j.threadId === tid
        && picked != null
        && picked.key === cacheKey
        && picked.seq > reqModelSeq
      ) {
        j = {
          ...j,
          llmProvider: picked.provider || null,
          model: picked.model || null,
          reasoningEffort: picked.effort || null,
        }
      }
      if (j.ok === true && j.threadId === tid) {
        const cachedBefore = getCachedDetail(reqDir, tid) ?? null
        const reconciledForCache = reconcileIncomingImDetail(cachedBefore, j)
        putCachedDetail(reqDir, tid, reconciledForCache)
        if (scopeDirRef.current === reqDir && activeIdRef.current === tid) {
          setDetail((prev) => {
            const base = prev != null && prev.threadId === tid ? prev : cachedBefore
            const nextDetail = reconcileIncomingImDetail(base, reconciledForCache)
            putCachedDetail(reqDir, tid, nextDetail)
            return nextDetail
          })
          if (typeof reconciledForCache.lastError === 'string' && reconciledForCache.lastError !== '') {
            setStreamError(reconciledForCache.lastError)
          } else if (reconciledForCache.status !== 'doing') {
            setStreamError('')
          }
        }
      }
    } catch { /* 静默降级 */ } finally {
      if (!effectiveQuiet && activeIdRef.current === tid) setLoadingMsgs(false)
    }
  }
  return { loadMessages, loadThreads }
}

export function buildImCenterActionsBlock2(ctx: { activeId: string; activeIdRef: any; clipboardImageExtOf: any; deletingThreadId: string; detail: ImMessagesResp | null; displayAttachFileName: any; dragOver: boolean; editingTitle: boolean; extractClipboardUploadFiles: any; imDetailCacheRef: { current: Map<string, ImMessagesResp> }; imDraftByThread: any; imFreshUploadsByThread: any; imLastThreadByDir: any; imStagedByThread: any; imThreadCacheKey: any; isAnonymousClipboardImage: any; isPreviewableImageExt: any; loadThreads: (dirOverride?: string) => Promise<ImThreadView[]>; plusBtnRef: { current: HTMLButtonElement | null }; plusPos: { bottom: number; left: number } | null; props: ImCenterModalProps; readAsDataUrl: any; renamingTitle: boolean; scopeDirRef: any; selModelSpecRef: { current: { provider: string; model: string; effort: string } }; setActiveId: (value: (string) | ((prev: string) => string)) => void; setConfirmDeleteId: (value: (string) | ((prev: string) => string)) => void; setDeletingThreadId: (value: (string) | ((prev: string) => string)) => void; setDetail: (value: (ImMessagesResp | null) | ((prev: ImMessagesResp | null) => ImMessagesResp | null)) => void; setDraft: (value: (string) | ((prev: string) => string)) => void; setDragOver: (value: (boolean) | ((prev: boolean) => boolean)) => void; setEditingTitle: (value: (boolean) | ((prev: boolean) => boolean)) => void; setLibFiles: (value: (Array<{ name: string; bytes: number }>) | ((prev: Array<{ name: string; bytes: number }>) => Array<{ name: string; bytes: number }>)) => void; setLibLoading: (value: (boolean) | ((prev: boolean) => boolean)) => void; setLibPopOpen: (value: (boolean) | ((prev: boolean) => boolean)) => void; setLibSearch: (value: (string) | ((prev: string) => string)) => void; setMobileView: (value: ('list' | 'chat') | ((prev: 'list' | 'chat') => 'list' | 'chat')) => void; setOrigItems: (value: (OriginalItemMeta[]) | ((prev: OriginalItemMeta[]) => OriginalItemMeta[])) => void; setOrigLoading: (value: (boolean) | ((prev: boolean) => boolean)) => void; setOrigPopOpen: (value: (boolean) | ((prev: boolean) => boolean)) => void; setOrigSearch: (value: (string) | ((prev: string) => string)) => void; setPlusOpen: (value: (boolean) | ((prev: boolean) => boolean)) => void; setPlusPos: (value: ({ bottom: number; left: number } | null) | ((prev: { bottom: number; left: number } | null) => { bottom: number; left: number } | null)) => void; setPreviewImg: (value: ({
    name: string
    ref?: string
    bytes?: number
    url: string
  } | null) | ((prev: {
    name: string
    ref?: string
    bytes?: number
    url: string
  } | null) => {
    name: string
    ref?: string
    bytes?: number
    url: string
  } | null)) => void; setPreviewImgErr: (value: (boolean) | ((prev: boolean) => boolean)) => void; setRenamingTitle: (value: (boolean) | ((prev: boolean) => boolean)) => void; setStagedFiles: (value: (string[]) | ((prev: string[]) => string[])) => void; setTab: (value: (ImTab) | ((prev: ImTab) => ImTab)) => void; setTitleDraft: (value: (string) | ((prev: string) => string)) => void; setUploading: (value: (boolean) | ((prev: boolean) => boolean)) => void; stagedBytesRef: { current: Map<string, number> }; taRef: { current: HTMLTextAreaElement | null }; titleDraft: string }) {
  const { activeId, activeIdRef, clipboardImageExtOf, deletingThreadId, detail, displayAttachFileName, dragOver, editingTitle, extractClipboardUploadFiles, imDetailCacheRef, imDraftByThread, imFreshUploadsByThread, imLastThreadByDir, imStagedByThread, imThreadCacheKey, isAnonymousClipboardImage, isPreviewableImageExt, loadThreads, plusBtnRef, plusPos, props, readAsDataUrl, renamingTitle, scopeDirRef, selModelSpecRef, setActiveId, setConfirmDeleteId, setDeletingThreadId, setDetail, setDraft, setDragOver, setEditingTitle, setLibFiles, setLibLoading, setLibPopOpen, setLibSearch, setMobileView, setOrigItems, setOrigLoading, setOrigPopOpen, setOrigSearch, setPlusOpen, setPlusPos, setPreviewImg, setPreviewImgErr, setRenamingTitle, setStagedFiles, setTab, setTitleDraft, setUploading, stagedBytesRef, taRef, titleDraft } = ctx
const createNewIdea = async (successToast?: string): Promise<void> => {
    const reqDir = scopeDirRef.current
    const curModelSpec = selModelSpecRef.current
    try {
      const j = await apiPost<{ ok?: boolean; thread?: ImThreadView; error?: string }>(
        API + '/im/thread/create',
        {
          project: reqDir,
          llmProvider: curModelSpec.provider || null,
          model: curModelSpec.model || null,
          reasoningEffort: curModelSpec.effort || null,
        },
      )
      if (j.ok !== true || j.thread == null) {
        props.toast(j.error ?? '新建日常会话失败')
        return
      }
      setTab('idea')
      await loadThreads(reqDir)
      setActiveId(j.thread.id)
      setMobileView('chat')
      if (typeof successToast === 'string' && successToast !== '') {
        props.toast(successToast)
      }
    } catch (e) {
      props.toast(e instanceof Error ? e.message : '新建日常会话失败')
    }
  }

  const startRenameIdea = (): void => {
    if (detail?.kind !== 'idea') return
    setTitleDraft(detail?.title ?? '')
    setEditingTitle(true)
  }

  const commitRenameIdea = async (): Promise<void> => {
    if (!editingTitle || renamingTitle) return
    const nextTitle = titleDraft.trim()
    setEditingTitle(false)
    if (detail?.kind !== 'idea' || nextTitle === '' || nextTitle === detail.title) return
    const reqDir = scopeDirRef.current
    setRenamingTitle(true)
    try {
      const j = await apiPost<{ ok?: boolean; thread?: { title?: string }; error?: string }>(
        API + '/im/thread/rename',
        { project: reqDir, threadId: detail.threadId, title: nextTitle },
      )
      if (j.ok !== true) {
        props.toast(j.error ?? '重命名失败')
        return
      }
      const applied = j.thread?.title ?? nextTitle
      const ck = imThreadCacheKey(reqDir, detail.threadId)
      const cached = imDetailCacheRef.current.get(ck)
      if (cached != null) imDetailCacheRef.current.set(ck, { ...cached, title: applied })
      setDetail((cur) => (cur != null && cur.threadId === detail.threadId ? { ...cur, title: applied } : cur))
      void loadThreads(reqDir)
    } catch (e) {
      props.toast(e instanceof Error ? e.message : '重命名失败')
    } finally {
      setRenamingTitle(false)
    }
  }

  const deleteIdea = async (t: ImThreadView): Promise<void> => {
    if (t.kind !== 'idea' || deletingThreadId !== '') return
    const reqDir = scopeDirRef.current
    setDeletingThreadId(t.id)
    try {
      const j = await apiPost<{ ok?: boolean; error?: string }>(
        API + '/im/thread/delete',
        { project: reqDir, threadId: t.id },
      )
      if (j.ok !== true) {
        props.toast(j.error ?? '删除失败')
        return
      }
      setConfirmDeleteId('')
      props.toast('已删除日常会话')
      imDraftByThread.delete(imThreadCacheKey(reqDir, t.id))
      imStagedByThread.delete(imThreadCacheKey(reqDir, t.id))
      imFreshUploadsByThread.delete(imThreadCacheKey(reqDir, t.id))
      imDetailCacheRef.current.delete(imThreadCacheKey(reqDir, t.id))
      if (imLastThreadByDir.get(reqDir) === t.id) imLastThreadByDir.delete(reqDir)
      props.onApprovalChange?.()
      const next = await loadThreads(reqDir)
      if (activeId === t.id) {
        const nextId = next.find((x) => x.kind === 'idea')?.id ?? ''
        setActiveId(nextId)
        if (nextId === '') {
          setDraft('')
          setStagedFiles([])
          if (taRef.current != null) taRef.current.style.height = ''
        }
      }
    } catch (e) {
      props.toast(e instanceof Error ? e.message : '删除失败')
    } finally {
      setDeletingThreadId('')
    }
  }

  const stageUploadFiles = async (files: File[]): Promise<void> => {
    if (files.length === 0) return
    const reqDir = scopeDirRef.current
    const curTid = activeIdRef.current
    const targetUnitId = detail?.kind === 'unit' && detail.unitId != null ? detail.unitId : ''
    setUploading(true)
    const added: string[] = []
    try {
      const ck = imThreadCacheKey(reqDir, curTid)
      for (const f of files) {
        const dataUrl = await readAsDataUrl(f)
        const baseName = f.name && !isAnonymousClipboardImage(f)
          ? f.name
          : `剪贴板-${stampName()}${clipboardImageExtOf(f)}`
        const r = await apiPost<{ ok?: boolean; name?: string; bytes?: number; duplicate?: boolean; error?: string }>(
          API + '/im/upload',
          {
            project: reqDir,
            ...(curTid !== '' ? { threadId: curTid } : {}),
            name: baseName,
            data: dataUrl,
            ...(targetUnitId !== '' ? { unitId: targetUnitId } : {}),
          },
        )
        if (r.ok === true && typeof r.name === 'string' && r.name !== '') {
          if (typeof r.bytes === 'number' && Number.isFinite(r.bytes) && r.bytes > 0) {
            stagedBytesRef.current.set(r.name, r.bytes)
          }
          if (r.duplicate !== true) {
            let freshSet = imFreshUploadsByThread.get(ck)
            if (freshSet == null) {
              freshSet = new Set<string>()
              imFreshUploadsByThread.set(ck, freshSet)
            }
            freshSet.add(r.name)
          }
          added.push(r.name)
        } else {
          props.toast(r.error ?? ('上传失败：' + baseName))
        }
      }
      if (added.length > 0) {
        setStagedFiles((prev) => [...new Set([...prev, ...added])])
      }
    } catch (e) {
      props.toast(e instanceof Error ? e.message : '上传文件失败')
    } finally {
      setUploading(false)
    }
  }

  const buildImAttachmentFileUrl = (
    att: { name: string; ref?: string },
    download = false,
  ): string => {
    const reqDir = scopeDirRef.current
    const curTid = detail?.threadId || activeIdRef.current
    const qs = new URLSearchParams()
    qs.set('project', reqDir)
    if (curTid !== '') qs.set('threadId', curTid)
    qs.set('name', displayAttachFileName(att.name) || att.name)
    if (att.ref != null && att.ref !== '') qs.set('ref', att.ref)
    if (download) qs.set('download', '1')
    return API + '/im/attachment/file?' + qs.toString()
  }

  const triggerImAttachmentDownload = (att: { name: string; ref?: string }): void => {
    if (typeof document === 'undefined' || document.body == null) return
    const url = buildImAttachmentFileUrl(att, true)
    const fileName = displayAttachFileName(att.name) || 'attachment'
    const a = document.createElement('a')
    a.href = url
    a.download = fileName
    a.style.display = 'none'
    document.body.appendChild(a)
    a.click()
    a.remove()
  }

  const openOrLocateImAttachment = async (
    att: { name: string; ref?: string; bytes?: number },
    action: 'open' | 'locate' | 'share',
  ): Promise<void> => {
    const reqDir = scopeDirRef.current
    const curTid = detail?.threadId || activeIdRef.current
    const cleanName = displayAttachFileName(att.name) || att.name
    const clientBridge = action === 'locate' ? hasDshmFileLocationBridge() : hasDshmFilePreviewBridge()
    if (action === 'share' && !clientBridge) {
      props.toast('当前环境未提供系统预览分享桥，已开始下载以便分享：' + cleanName)
      triggerImAttachmentDownload(att)
      return
    }
    const failFallback = action === 'share' ? '分享附件失败' : (action === 'locate' ? '定位附件失败' : '打开附件失败')
    try {
      const resp = await fetch(API + '/im/attachment/open', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          project: reqDir,
          ...(curTid !== '' ? { threadId: curTid } : {}),
          name: cleanName,
          ...(att.ref != null && att.ref !== '' ? { ref: att.ref } : {}),
          action,
          clientBridge,
        }),
      })
      let data: { ok?: boolean; error?: string; via?: string; path?: string } = {}
      try {
        data = (await resp.json()) as { ok?: boolean; error?: string; via?: string; path?: string }
      } catch {
        data = { ok: false, error: 'HTTP ' + String(resp.status) }
      }
      if (resp.ok && data.ok === true) {
        if (data.via === 'dshm-bridge') {
          const bridgePath = typeof data.path === 'string' ? data.path : ''
          if (action === 'share') {
            const r = invokeDshmFileShare(bridgePath)
            if (r.ok) {
              props.toast(DSHM_SHARE_SUCCESS_TOAST)
            } else {
              props.toast(r.error + '，已自动开始下载：' + cleanName)
              triggerImAttachmentDownload(att)
            }
            return
          }
          if (action === 'open') {
            const r = invokeDshmFilePreview(bridgePath)
            if (r.ok) {
              props.toast('正在打开系统预览：' + cleanName)
            } else {
              props.toast(r.error + '，已自动开始下载：' + cleanName)
              triggerImAttachmentDownload(att)
            }
            return
          }
          const r = invokeDshmFileLocation(bridgePath)
          if (r.ok) {
            props.toast('已在系统文件管理中定位：' + cleanName)
          } else {
            props.toast(r.error)
          }
          return
        }
        props.toast(
          action === 'locate'
            ? '已在文件夹中定位：' + cleanName
            : '正在用系统程序打开：' + cleanName,
        )
        return
      }
      if ((action === 'open' || action === 'share') && resp.status === 501) {
        props.toast(
          (action === 'share'
            ? '当前设备不支持调起系统预览窗，已开始下载以便分享：'
            : '当前设备不支持系统程序打开，已开始下载：') + cleanName,
        )
        triggerImAttachmentDownload(att)
        return
      }
      props.toast(data.error ?? failFallback)
    } catch (e) {
      props.toast(e instanceof Error ? e.message : failFallback)
    }
  }

  const handleAttachmentPrimaryClick = (att: ImAttachmentView): void => {
    if (att.exists === false) return
    const cleanName = displayAttachFileName(att.name) || att.name
    if (isPreviewableImageExt(cleanName)) {
      setPreviewImgErr(false)
      setPreviewImg({
        name: cleanName,
        ...(att.ref != null && att.ref !== '' ? { ref: att.ref } : {}),
        ...(typeof att.bytes === 'number' && Number.isFinite(att.bytes) && att.bytes > 0 ? { bytes: att.bytes } : {}),
        url: buildImAttachmentFileUrl(att, false),
      })
      return
    }
    void openOrLocateImAttachment(att, 'open')
  }

  const removeStagedFile = (fname: string): void => {
    const reqDir = scopeDirRef.current
    const curTid = activeIdRef.current
    const ck = imThreadCacheKey(reqDir, curTid)
    setStagedFiles((prev) => prev.filter((x) => x !== fname))
    setPreviewImg((cur) => (cur != null && (cur.ref === fname || cur.name === fname) ? null : cur))
    const freshSet = imFreshUploadsByThread.get(ck)
    if (freshSet != null && freshSet.has(fname)) {
      freshSet.delete(fname)
      if (freshSet.size === 0) imFreshUploadsByThread.delete(ck)
      void apiPost<{ ok?: boolean; removed?: boolean }>(API + '/im/upload/discard', {
        project: reqDir,
        ...(curTid !== '' ? { threadId: curTid } : {}),
        name: fname,
      }).catch(() => { /* 静默清理失败不打扰编辑 */ })
    }
  }

  const handlePaste = (e: { clipboardData?: DataTransfer | null; preventDefault?: () => void }): void => {
    if (detail?.kind === 'review') return
    const pastedFiles = extractClipboardUploadFiles(e.clipboardData)
    if (pastedFiles.length > 0) {
      e.preventDefault?.()
      void stageUploadFiles(pastedFiles)
    }
  }

  const handleCompDragOver = (e: { dataTransfer?: DataTransfer | null; preventDefault?: () => void; stopPropagation?: () => void }): void => {
    const types = e.dataTransfer?.types
    const hasFiles = types != null && Array.from(types).includes('Files')
    if (!hasFiles) return
    e.preventDefault?.()
    e.stopPropagation?.()
    if (!dragOver) setDragOver(true)
  }

  const handleCompDragLeave = (e: { currentTarget?: HTMLElement | null; relatedTarget?: unknown }): void => {
    const cur = e.currentTarget
    const rel = e.relatedTarget as globalThis.Node | null
    if (cur != null && rel != null && cur.contains(rel)) return
    setDragOver(false)
  }

  const handleCompDrop = (e: { dataTransfer?: DataTransfer | null; preventDefault?: () => void; stopPropagation?: () => void }): void => {
    e.preventDefault?.()
    e.stopPropagation?.()
    setDragOver(false)
    const files = e.dataTransfer?.files != null ? Array.from(e.dataTransfer.files) : []
    if (files.length > 0) void stageUploadFiles(files)
  }

  const openLibraryQuickPicker = async (): Promise<void> => {
    if (plusPos == null && plusBtnRef.current != null && typeof window !== 'undefined') {
      const r = plusBtnRef.current.getBoundingClientRect()
      setPlusPos({
        bottom: Math.max(12, window.innerHeight - r.top + 8),
        left: Math.max(8, Math.min(r.left, window.innerWidth - 350)),
      })
    }
    setPlusOpen(false)
    setOrigPopOpen(false)
    setLibSearch('')
    setLibPopOpen(true)
    setLibLoading(true)
    try {
      const j = await apiGet<{
        ok?: boolean
        items?: Array<{ name: string; bytes?: number }>
        files?: Array<{ name: string; bytes?: number }>
      }>(
        API + '/unit/materials?dialog=' + encodeURIComponent(props.dir),
      )
      const rawList = Array.isArray(j.items) ? j.items : (Array.isArray(j.files) ? j.files : [])
      setLibFiles(rawList.map((f) => ({ name: String(f.name ?? ''), bytes: Number(f.bytes ?? 0) || 0 })).filter((f) => f.name !== ''))
    } catch {
      setLibFiles([])
    } finally {
      setLibLoading(false)
    }
  }

  const openOriginalsQuickPicker = async (): Promise<void> => {
    if (plusBtnRef.current != null && typeof window !== 'undefined') {
      const r = plusBtnRef.current.getBoundingClientRect()
      setPlusPos({
        bottom: Math.max(12, window.innerHeight - r.top + 8),
        left: Math.max(8, Math.min(r.left, window.innerWidth - 350)),
      })
    }
    setPlusOpen(false)
    setLibPopOpen(false)
    setOrigSearch('')
    setOrigPopOpen(true)
    setOrigLoading(true)
    try {
      const j = await apiGet<OriginalListResponse>(API + '/originals/list')
      setOrigItems(j.ok === true && Array.isArray(j.items) ? j.items : [])
    } catch {
      setOrigItems([])
    } finally {
      setOrigLoading(false)
    }
  }

  // Prompt 183：AI 思考/运行态启用 1.2s 短轮询兜底，即使 SSE 暂断也能稳稳刷出回复与报错
  const isThinking = detail?.status === 'doing' || detail?.status === 'review'
  return { commitRenameIdea, createNewIdea, deleteIdea, handleAttachmentPrimaryClick, handleCompDragLeave, handleCompDragOver, handleCompDrop, handlePaste, isThinking, openLibraryQuickPicker, openOriginalsQuickPicker, openOrLocateImAttachment, removeStagedFile, stageUploadFiles, startRenameIdea, triggerImAttachmentDownload }
}

export function buildImCenterActionsBlock3(ctx: { aborting: boolean; activeId: string; activeIdRef: any; batchConfirmState: {
    [msgKey: string]: { decision: 'confirm' | 'cancel'; done: number; total: number } | undefined
  }; buildConfirmReceiptMessage: (results: ReadonlyArray<{ title?: string; message?: string }>) => string; confirmBusyMap: { [token: string]: boolean }; confirmReceiptBusyRef: { current: boolean }; diagDismissKeyOf: (threadId: string, diag: { code?: string; at?: string } | null | undefined) => string; draft: string; enqueuePendingConfirmReceipt: (current: PendingConfirmReceiptEntry | null, next: PendingConfirmReceiptEntry) => PendingConfirmReceiptEntry; imDraftByThread: any; imFreshUploadsByThread: any; imStagedByThread: any; imThreadCacheKey: any; isThinkingRef: { current: boolean }; loadMessages: any; loadThreads: (dirOverride?: string) => Promise<ImThreadView[]>; pendingConfirmReceiptRef: { current: PendingConfirmReceiptEntry | null }; plusBtnRef: { current: HTMLButtonElement | null }; plusOpen: boolean; props: ImCenterModalProps; runSerialConfirmBatch: any; savingNote: boolean; scopeDirRef: any; selEffort: string; selModel: string; selProvider: string; sending: boolean; sendingRef: { current: boolean }; setAborting: (value: (boolean) | ((prev: boolean) => boolean)) => void; setActiveId: (value: (string) | ((prev: string) => string)) => void; setBatchConfirmState: (value: ({
    [msgKey: string]: { decision: 'confirm' | 'cancel'; done: number; total: number } | undefined
  }) | ((prev: {
    [msgKey: string]: { decision: 'confirm' | 'cancel'; done: number; total: number } | undefined
  }) => {
    [msgKey: string]: { decision: 'confirm' | 'cancel'; done: number; total: number } | undefined
  })) => void; setConfirmBusyMap: (value: ({ [token: string]: boolean }) | ((prev: { [token: string]: boolean }) => { [token: string]: boolean })) => void; setConfirmLocalMap: (value: ({
    [token: string]: ConfirmLocalEntry | undefined
  }) | ((prev: {
    [token: string]: ConfirmLocalEntry | undefined
  }) => {
    [token: string]: ConfirmLocalEntry | undefined
  })) => void; setDiagExpanded: (value: (boolean) | ((prev: boolean) => boolean)) => void; setDismissedDiagMap: (value: (Record<string, 1>) | ((prev: Record<string, 1>) => Record<string, 1>)) => void; setDraft: (value: (string) | ((prev: string) => string)) => void; setLibPopOpen: (value: (boolean) | ((prev: boolean) => boolean)) => void; setMobileView: (value: ('list' | 'chat') | ((prev: 'list' | 'chat') => 'list' | 'chat')) => void; setOrigPopOpen: (value: (boolean) | ((prev: boolean) => boolean)) => void; setPlusOpen: (value: (boolean) | ((prev: boolean) => boolean)) => void; setPlusPos: (value: ({ bottom: number; left: number } | null) | ((prev: { bottom: number; left: number } | null) => { bottom: number; left: number } | null)) => void; setSaveTargetMsgId: (value: (string) | ((prev: string) => string)) => void; setSavingNote: (value: (boolean) | ((prev: boolean) => boolean)) => void; setSending: (value: (boolean) | ((prev: boolean) => boolean)) => void; setStagedFiles: (value: (string[]) | ((prev: string[]) => string[])) => void; setStreamError: (value: (string) | ((prev: string) => string)) => void; setTab: (value: (ImTab) | ((prev: ImTab) => ImTab)) => void; stagedFiles: string[]; taRef: { current: HTMLTextAreaElement | null }; writeDismissedDiagMap: (map: Record<string, 1>) => void }) {
  const { aborting, activeId, activeIdRef, batchConfirmState, buildConfirmReceiptMessage, confirmBusyMap, confirmReceiptBusyRef, diagDismissKeyOf, draft, enqueuePendingConfirmReceipt, imDraftByThread, imFreshUploadsByThread, imStagedByThread, imThreadCacheKey, isThinkingRef, loadMessages, loadThreads, pendingConfirmReceiptRef, plusBtnRef, plusOpen, props, runSerialConfirmBatch, savingNote, scopeDirRef, selEffort, selModel, selProvider, sending, sendingRef, setAborting, setActiveId, setBatchConfirmState, setConfirmBusyMap, setConfirmLocalMap, setDiagExpanded, setDismissedDiagMap, setDraft, setLibPopOpen, setMobileView, setOrigPopOpen, setPlusOpen, setPlusPos, setSaveTargetMsgId, setSavingNote, setSending, setStagedFiles, setStreamError, setTab, stagedFiles, taRef, writeDismissedDiagMap } = ctx
const handleSend = async (overrideText?: string, sendOpts?: { ignoreStaged?: boolean; fromAutoReceipt?: boolean }): Promise<void> => {
    if (sending || sendingRef.current) return
    const text = (typeof overrideText === 'string' ? overrideText : draft).trim()
    const filesToSend = sendOpts?.ignoreStaged === true ? [] : [...stagedFiles]
    if (text === '' && filesToSend.length === 0) return
    if (sendOpts?.fromAutoReceipt !== true) {
      pendingConfirmReceiptRef.current = null
    }
    const reqDir = scopeDirRef.current
    let tid = activeIdRef.current
    sendingRef.current = true
    setSending(true)
    setStreamError('')
    try {
      if (tid === '') {
        const created = await apiPost<{ ok?: boolean; thread?: ImThreadView; error?: string }>(
          API + '/im/thread/create',
          {
            project: reqDir,
            llmProvider: selProvider || null,
            model: selModel || null,
            reasoningEffort: selEffort || null,
          },
        )
        if (created.ok !== true || created.thread == null) {
          const msg = created.error ?? '新建日常会话失败'
          setStreamError(msg)
          props.toast(msg)
          return
        }
        tid = created.thread.id
        const ck = imThreadCacheKey(reqDir, tid)
        if (typeof overrideText !== 'string' && draft !== '') imDraftByThread.set(ck, draft)
        if (filesToSend.length > 0) imStagedByThread.set(ck, filesToSend)
        activeIdRef.current = tid
        setTab('idea')
        setActiveId(tid)
        setMobileView('chat')
      }
      const j = await apiPost<{
        ok?: boolean
        mode?: 'note' | 'steer' | 'chat'
        steered?: boolean
        reason?: string
        error?: string
      }>(API + '/im/send', {
        project: reqDir,
        threadId: tid,
        text,
        stagedFiles: filesToSend,
        llmProvider: selProvider || null,
        model: selModel || null,
        reasoningEffort: selEffort || null,
      })
      if (j.ok !== true) {
        const msg = j.error ?? '发送失败'
        setStreamError(msg)
        props.toast(msg)
        return
      }
      if (typeof overrideText !== 'string') {
        setDraft('')
        imDraftByThread.delete(imThreadCacheKey(reqDir, tid))
        if (taRef.current != null) taRef.current.style.height = ''
      }
      if (sendOpts?.ignoreStaged !== true) {
        setStagedFiles([])
        imStagedByThread.delete(imThreadCacheKey(reqDir, tid))
        imFreshUploadsByThread.delete(imThreadCacheKey(reqDir, tid))
        imFreshUploadsByThread.delete(imThreadCacheKey(reqDir, ''))
      }
      if (j.mode === 'note') {
        props.toast('已存入本节补充材料')
        props.onRefreshState()
      } else if (j.mode === 'steer') {
        props.toast(j.steered === true ? '已实时纠偏并同步记录到本节补充' : (j.reason ?? '已保存为本节补充说明'))
        props.onRefreshState()
      }
      props.onApprovalChange?.()
      await loadMessages(tid, true, reqDir)
      await loadThreads(reqDir)
      if (j.mode === 'chat') {
        setTimeout(() => {
          if (scopeDirRef.current === reqDir && activeIdRef.current === tid) {
            void loadMessages(tid, true, reqDir)
            void loadThreads(reqDir)
          }
        }, 450)
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : '发送失败'
      setStreamError(msg)
      props.toast(msg)
    } finally {
      sendingRef.current = false
      setSending(false)
    }
  }

  const handleAbort = async (): Promise<void> => {
    if (aborting) return
    const reqDir = scopeDirRef.current
    const tid = activeIdRef.current
    if (tid === '') return
    pendingConfirmReceiptRef.current = null
    setAborting(true)
    try {
      const j = await apiPost<{ ok?: boolean; error?: string }>(API + '/im/abort', {
        project: reqDir,
        threadId: tid,
      })
      if (j.ok !== true) {
        props.toast(j.error ?? '停止生成失败')
        return
      }
      setStreamError('')
      props.toast('已停止本次生成')
      await loadMessages(tid, true, reqDir)
      await loadThreads(reqDir)
    } catch (e) {
      props.toast(e instanceof Error ? e.message : '停止生成失败')
    } finally {
      setAborting(false)
    }
  }

  const saveReplyToUnitNote = async (targetUnitId: string, text: string): Promise<void> => {
    if (targetUnitId === '' || text.trim() === '' || savingNote) return
    setSavingNote(true)
    try {
      const j = await apiPost<{ ok?: boolean; error?: string }>(API + '/unit/note', {
        dialog: props.dir,
        id: targetUnitId,
        note: text.trim().slice(0, 4000),
      })
      if (j.ok !== true) {
        props.toast(j.error ?? '存入节点补充失败')
        return
      }
      const targetTitle = props.nodes.find((n) => n.id === targetUnitId)?.title ?? targetUnitId
      props.toast('已存入「' + targetTitle + '」节点补充')
      setSaveTargetMsgId('')
      props.onRefreshState()
      void loadThreads()
    } catch (e) {
      props.toast(e instanceof Error ? e.message : '存入节点补充失败')
    } finally {
      setSavingNote(false)
    }
  }

  const handleConfirmUiAction = async (
    token: string,
    decision: 'confirm' | 'cancel',
    opts?: {
      silentToast?: boolean
      skipReload?: boolean
      onConfirmedMessage?: (message: string) => void
      autoReceipt?: ConfirmAutoReceiptOption
    },
  ): Promise<SerialConfirmItemOutcome> => {
    const cleanToken = token.trim()
    if (cleanToken === '' || confirmBusyMap[cleanToken]) return 'error'
    const reqDir = scopeDirRef.current
    const reqTid = activeIdRef.current
    setConfirmBusyMap((prev) => ({ ...prev, [cleanToken]: true }))
    try {
      const resp = await apiPost(API + '/im/confirm-action', {
        token: cleanToken,
        decision,
        project: reqDir,
        threadId: reqTid,
      }) as {
        ok?: boolean
        status?: 'confirmed' | 'cancelled' | 'superseded' | 'expired' | 'error'
        message?: string
        error?: string
        uiAction?: ChatUiActionView
      }
      if (resp.status === 'confirmed' || resp.status === 'cancelled' || resp.status === 'superseded' || resp.status === 'expired') {
        const finalStatus = resp.status
        const confirmedMsg = typeof resp.message === 'string' ? resp.message.trim() : ''
        setConfirmLocalMap((prev) => ({
          ...prev,
          [cleanToken]: {
            status: finalStatus,
            ...(typeof resp.message === 'string' ? { message: resp.message } : {}),
            ...(resp.uiAction != null ? { uiAction: resp.uiAction } : {}),
          },
        }))
        if (finalStatus === 'confirmed') {
          opts?.onConfirmedMessage?.(confirmedMsg)
        }
        if (!opts?.silentToast) {
          if (finalStatus === 'confirmed') {
            props.toast(resp.message || '已确认并执行完成')
          } else if (finalStatus === 'cancelled') {
            props.toast('已取消本次操作')
          } else if (finalStatus === 'superseded') {
            props.toast(resp.message || '该操作已由新方案替代')
          } else {
            props.toast(resp.message || '该确认操作已过期，请重新发起')
          }
        }
        if (finalStatus === 'confirmed' && !opts?.skipReload) {
          props.onRefreshState()
          void loadThreads()
        }
        if (
          decision === 'confirm'
          && finalStatus === 'confirmed'
          && opts?.autoReceipt?.enabled === true
          && opts.autoReceipt.remainingPendingCount === 0
          && scopeDirRef.current === reqDir
          && activeIdRef.current === reqTid
          && reqTid !== ''
        ) {
          const receiptItems = [
            ...(opts.autoReceipt.priorConfirmedItems ?? []),
            { title: opts.autoReceipt.title, message: confirmedMsg },
          ]
          if (!sendingRef.current && !isThinkingRef.current && !confirmReceiptBusyRef.current) {
            const merged = enqueuePendingConfirmReceipt(pendingConfirmReceiptRef.current, {
              dir: reqDir,
              threadId: reqTid,
              items: receiptItems,
            })
            pendingConfirmReceiptRef.current = null
            confirmReceiptBusyRef.current = true
            try {
              const receiptMsg = buildConfirmReceiptMessage(merged.items)
              await handleSend(receiptMsg, { ignoreStaged: true, fromAutoReceipt: true })
            } finally {
              confirmReceiptBusyRef.current = false
            }
          } else {
            pendingConfirmReceiptRef.current = enqueuePendingConfirmReceipt(pendingConfirmReceiptRef.current, {
              dir: reqDir,
              threadId: reqTid,
              items: receiptItems,
            })
          }
        }
        return finalStatus
      }
      const rawRespErr = typeof resp.message === 'string' && resp.message.trim() !== ''
        ? resp.message.trim()
        : (typeof resp.error === 'string' && resp.error.trim() !== '' ? resp.error.trim() : '')
      const errMsg = rawRespErr !== '' ? rawRespErr : '执行失败，请重试'
      setConfirmLocalMap((prev) => ({
        ...prev,
        [cleanToken]: {
          status: 'error',
          message: errMsg,
        },
      }))
      if (!opts?.silentToast) props.toast(errMsg)
      return 'error'
    } catch (e) {
      const rawErr = e instanceof Error ? e.message : String(e)
      const errMsg = rawErr.trim() !== '' ? rawErr.trim() : '执行失败，请重试'
      setConfirmLocalMap((prev) => ({
        ...prev,
        [cleanToken]: {
          status: 'error',
          message: errMsg,
        },
      }))
      if (!opts?.silentToast) props.toast('确认请求失败：' + errMsg)
      return 'error'
    } finally {
      setConfirmBusyMap((prev) => {
        const next = { ...prev }
        delete next[cleanToken]
        return next
      })
    }
  }

  const handleBatchConfirmUiActions = async (
    msgKey: string,
    tokens: readonly string[],
    decision: 'confirm' | 'cancel',
    opts?: {
      autoReceipt?: boolean
      titlesByToken?: Record<string, string>
      priorConfirmedItems?: ReadonlyArray<{ title?: string; message?: string }>
    },
  ): Promise<void> => {
    if (tokens.length === 0 || batchConfirmState[msgKey] != null) return
    const reqDir = scopeDirRef.current
    const reqTid = activeIdRef.current
    const confirmedItems: Array<{ title?: string; message?: string }> = []
    setBatchConfirmState((prev) => ({ ...prev, [msgKey]: { decision, done: 0, total: tokens.length } }))
    try {
      const summary = await runSerialConfirmBatch(
        tokens,
        decision,
        (tok, dec) => handleConfirmUiAction(tok, dec, {
          silentToast: true,
          skipReload: true,
          onConfirmedMessage: (msg) => {
            confirmedItems.push({ title: opts?.titlesByToken?.[tok], message: msg })
          },
        }),
        (done, total) => {
          setBatchConfirmState((prev) => ({ ...prev, [msgKey]: { decision, done, total } }))
        },
      )
      if (decision === 'confirm') {
        if (summary.confirmed > 0) {
          props.onRefreshState()
          void loadThreads()
        }
        props.toast(formatBatchConfirmToast('confirm', summary))
        if (
          opts?.autoReceipt === true
          && summary.confirmed > 0
          && summary.failed === 0
          && summary.expired === 0
          && summary.superseded === 0
          && scopeDirRef.current === reqDir
          && activeIdRef.current === reqTid
          && reqTid !== ''
        ) {
          const receiptItems = [
            ...(opts.priorConfirmedItems ?? []),
            ...confirmedItems,
          ]
          if (!sendingRef.current && !isThinkingRef.current && !confirmReceiptBusyRef.current) {
            const merged = enqueuePendingConfirmReceipt(pendingConfirmReceiptRef.current, {
              dir: reqDir,
              threadId: reqTid,
              items: receiptItems,
            })
            pendingConfirmReceiptRef.current = null
            confirmReceiptBusyRef.current = true
            try {
              const receiptMsg = buildConfirmReceiptMessage(merged.items)
              await handleSend(receiptMsg, { ignoreStaged: true, fromAutoReceipt: true })
            } finally {
              confirmReceiptBusyRef.current = false
            }
          } else {
            pendingConfirmReceiptRef.current = enqueuePendingConfirmReceipt(pendingConfirmReceiptRef.current, {
              dir: reqDir,
              threadId: reqTid,
              items: receiptItems,
            })
          }
        }
      } else {
        props.toast(formatBatchConfirmToast('cancel', summary))
      }
    } finally {
      setBatchConfirmState((prev) => {
        const next = { ...prev }
        delete next[msgKey]
        return next
      })
    }
  }

  const clearAlertAndRerun = async (unitId: string): Promise<void> => {
    try {
      await apiPost(API + '/im/alert/clear', { project: props.dir, unitId })
    } catch { /* 清理失败仍允许触发重跑 */ }
    props.onRerunUnit(unitId)
    props.toast('已清理告警并提交重跑')
    void loadThreads()
    if (activeId !== '') void loadMessages(activeId, true)
  }

  const dismissDiagAlert = async (target: { threadId: string; unitId?: string | null; sessionId?: string | null; code?: string; at?: string }): Promise<void> => {
    const tid = String(target.threadId ?? '').trim()
    if (tid === '') return
    const key = diagDismissKeyOf(tid, { code: target.code, at: target.at })
    setDismissedDiagMap((prev) => {
      const next: Record<string, 1> = { ...prev, [key]: 1 }
      writeDismissedDiagMap(next)
      return next
    })
    setDiagExpanded(false)
    try {
      await apiPost(API + '/im/alert/clear', {
        project: scopeDirRef.current,
        threadId: tid,
        ...(target.unitId ? { unitId: target.unitId } : {}),
        ...(target.sessionId ? { sessionId: target.sessionId } : {}),
      })
    } catch { /* 忽略远端清理失败，本地已记住忽略态 */ }
    void loadThreads()
  }

  const togglePlusMenu = (): void => {
    if (plusOpen) {
      setPlusOpen(false)
      return
    }
    const btn = plusBtnRef.current
    if (btn != null && typeof window !== 'undefined') {
      const r = btn.getBoundingClientRect()
      setPlusPos({
        bottom: Math.max(12, window.innerHeight - r.top + 8),
        left: Math.max(8, Math.min(r.left, window.innerWidth - 200)),
      })
    }
    setLibPopOpen(false)
    setOrigPopOpen(false)
    setPlusOpen(true)
  }
  return { clearAlertAndRerun, dismissDiagAlert, handleAbort, handleBatchConfirmUiActions, handleConfirmUiAction, handleSend, saveReplyToUnitNote, togglePlusMenu }
}

export function buildImCenterActionsBlock4(ctx: { HOME_IM_SCOPE: any; IM_DOCK_MIN_VP_W: number; IM_MOBILE_BP: any; IM_MODAL_MARGIN: any; IM_MODAL_MIN_H: any; IM_MODAL_MIN_W: any; IM_MODAL_NARROW_W: any; IM_MODAL_TOP_SAFE: any; activeId: string; activeThread: any; clampImModalOffset: any; clampImModalSize: any; computeImDockBox: any; customSize: { w: number; h: number } | null; detail: ImMessagesResp | null; dockSide: ImDockSide | null; dockedRight: boolean; dockedUnitId: string; draft: string; fileInputRef: { current: HTMLInputElement | null }; getImViewport: any; handleModalCloseRef: { current: () => void }; imSvg: any; isGlobalImThreadId: any; isHomeDir: boolean; isSameProjectDir: any; maskDownRef: { current: boolean }; maximized: boolean; modalRef: { current: HTMLDivElement | null }; moveStateRef: { current: {
    pointerId: number
    startX: number
    startY: number
    startOx: number
    startOy: number
    curW: number
    curH: number
    moved: boolean
  } | null }; offset: { x: number; y: number }; onDockLayoutChangeRef: any; openLibraryQuickPicker: () => Promise<void>; openOriginalsQuickPicker: () => Promise<void>; pinnedWindow: boolean; plusMenuRef: { current: HTMLDivElement | null }; plusOpen: boolean; plusPos: { bottom: number; left: number } | null; preDockModalSnapRef: { current: {
    customSize: { w: number; h: number } | null
    offset: { x: number; y: number }
    pinnedWindow: boolean
    maximized: boolean
  } | null }; preferredDockSide: ImDockSide; preserveDockOnNextScopeRef: { current: { unitId: string; width: number; side: ImDockSide } | null }; props: ImCenterModalProps; resizeStateRef: { current: {
    dir: ImResizeDir
    pointerId: number
    startX: number
    startY: number
    startW: number
    startH: number
    startOx: number
    startOy: number
    curW: number
    curH: number
    curOx: number
    curOy: number
    vp: { w: number; h: number }
    pendingClientX: number
    pendingClientY: number
    rafId: number | null
    changed: boolean
  } | null }; saveDockSide: (side: ImDockSide) => void; saveModalPinned: any; saveModalSize: any; sending: boolean; setCustomSize: (value: ({ w: number; h: number } | null) | ((prev: { w: number; h: number } | null) => { w: number; h: number } | null)) => void; setDockSide: (value: (ImDockSide | null) | ((prev: ImDockSide | null) => ImDockSide | null)) => void; setDockedUnitId: (value: (string) | ((prev: string) => string)) => void; setInteracting: (value: (boolean) | ((prev: boolean) => boolean)) => void; setMaximized: (value: (boolean) | ((prev: boolean) => boolean)) => void; setMobileView: (value: ('list' | 'chat') | ((prev: 'list' | 'chat') => 'list' | 'chat')) => void; setOffset: (value: ({ x: number; y: number }) | ((prev: { x: number; y: number }) => { x: number; y: number })) => void; setPinnedWindow: (value: (boolean) | ((prev: boolean) => boolean)) => void; setPlusOpen: (value: (boolean) | ((prev: boolean) => boolean)) => void; setPreferredDockSide: (value: ImDockSide | ((prev: ImDockSide) => ImDockSide)) => void; shouldShowHighContextHint: any; stagedFiles: string[]; toggleDockSide: (cur: ImDockSide) => ImDockSide; uploading: boolean; vp: { w: number; h: number } }) {
  const { HOME_IM_SCOPE, IM_DOCK_MIN_VP_W, IM_MOBILE_BP, IM_MODAL_MARGIN, IM_MODAL_MIN_H, IM_MODAL_MIN_W, IM_MODAL_NARROW_W, IM_MODAL_TOP_SAFE, activeId, activeThread, clampImModalOffset, clampImModalSize, computeImDockBox, customSize, detail, dockSide, dockedRight, dockedUnitId, draft, fileInputRef, getImViewport, handleModalCloseRef, imSvg, isGlobalImThreadId, isHomeDir, isSameProjectDir, maskDownRef, maximized, modalRef, moveStateRef, offset, onDockLayoutChangeRef, openLibraryQuickPicker, openOriginalsQuickPicker, pinnedWindow, plusMenuRef, plusOpen, plusPos, preDockModalSnapRef, preferredDockSide, preserveDockOnNextScopeRef, props, resizeStateRef, saveDockSide, saveModalPinned, saveModalSize, sending, setCustomSize, setDockSide, setDockedUnitId, setInteracting, setMaximized, setMobileView, setOffset, setPinnedWindow, setPlusOpen, setPreferredDockSide, shouldShowHighContextHint, stagedFiles, toggleDockSide, uploading, vp } = ctx
  const docked = dockSide != null || dockedRight
  const isDesktop = vp.w > IM_MOBILE_BP
  const canDockRight = isDesktop && vp.w >= IM_DOCK_MIN_VP_W && vp.h >= 500
  const isPinnedActive = isDesktop && pinnedWindow
  const exitDockMode = (opts?: { restoreModal?: boolean }): void => {
    const wasDocked = docked || dockedUnitId !== ''
    const snap = preDockModalSnapRef.current
    preDockModalSnapRef.current = null
    setDockSide(null)
    setDockedUnitId('')
    if (opts?.restoreModal !== false && snap != null) {
      setCustomSize(snap.customSize)
      setOffset(snap.offset)
      setPinnedWindow(snap.pinnedWindow)
      setMaximized(snap.maximized)
    }
    if (wasDocked || snap != null) {
      onDockLayoutChangeRef.current?.({ active: false, width: 0 })
    }
  }
  const handleModalClose = (): void => {
    exitDockMode({ restoreModal: false })
    props.onClose()
  }
  handleModalCloseRef.current = handleModalClose
  const togglePinnedWindow = (): void => {
    const next = !pinnedWindow
    if (!next && docked) {
      exitDockMode({ restoreModal: true })
      setPinnedWindow(false)
      saveModalPinned(false)
      return
    }
    setPinnedWindow(next)
    saveModalPinned(next)
  }
  const toggleMaximized = (): void => {
    const next = !maximized
    if (next && docked) {
      exitDockMode({ restoreModal: false })
    }
    setMaximized(next)
  }
  const activeMinW = docked ? 380 : IM_MODAL_MIN_W
  const availH = Math.max(280, vp.h - IM_MODAL_TOP_SAFE - IM_MODAL_MARGIN)
  const clampedCustom = customSize != null ? clampImModalSize(customSize, vp.w, vp.h, activeMinW) : null
  const effectiveW = maximized
    ? Math.min(1560, Math.round(vp.w * 0.96))
    : (clampedCustom?.w ?? Math.min(1220, Math.round(vp.w * 0.92)))
  const effectiveH = maximized
    ? availH
    : (clampedCustom?.h ?? Math.min(840, availH, Math.round(vp.h * 0.88)))
  const clampedOffset = (!isDesktop || maximized)
    ? { x: 0, y: 0 }
    : clampImModalOffset(offset, effectiveW, effectiveH, vp.w, vp.h)
  const isCompactDock = isDesktop && !maximized && effectiveW < 620
  const isNarrowModal = isDesktop && !maximized && effectiveW < IM_MODAL_NARROW_W
  const canDesktopResize = isDesktop && !maximized

  /** 通用桌面端左/右双侧并排停靠（供节点定位、全局日常会话、管理工作台与全文预览共用） */
  const enterDock = (side?: ImDockSide, unitId = '', preserveScopeSwitch = false): void => {
    if (!canDockRight) return
    const targetSide: ImDockSide = side ?? preferredDockSide
    if (!docked && preDockModalSnapRef.current == null) {
      preDockModalSnapRef.current = {
        customSize: customSize != null ? { ...customSize } : null,
        offset: { ...offset },
        pinnedWindow,
        maximized,
      }
    }
    const box = computeImDockBox(vp, docked ? effectiveW : undefined, targetSide)
    if (preserveScopeSwitch) {
      preserveDockOnNextScopeRef.current = { unitId, width: box.workbenchReserveW, side: targetSide }
    }
    setPreferredDockSide(targetSide)
    saveDockSide(targetSide)
    setPinnedWindow(true)
    setMaximized(false)
    setDockSide(targetSide)
    setDockedUnitId(unitId)
    setCustomSize({ w: box.w, h: box.h })
    setOffset({ x: box.offsetX, y: box.offsetY })
    setMobileView('chat')
    onDockLayoutChangeRef.current?.({ active: true, width: box.workbenchReserveW, side: targetSide })
  }

  /** 向后兼容别名：显式贴靠右侧并排 */
  const enterRightDock = (unitId = '', preserveScopeSwitch = false): void => {
    enterDock('right', unitId, preserveScopeSwitch)
  }

  /** 一键左右互切：保持当前停靠宽度、当前会话与 dockedUnitId 不丢 */
  const switchDockSide = (): void => {
    if (!canDockRight) return
    const curSide: ImDockSide = dockSide ?? preferredDockSide
    const nextSide: ImDockSide = toggleDockSide(curSide)
    if (!docked && preDockModalSnapRef.current == null) {
      preDockModalSnapRef.current = {
        customSize: customSize != null ? { ...customSize } : null,
        offset: { ...offset },
        pinnedWindow,
        maximized,
      }
    }
    const box = computeImDockBox(vp, docked ? effectiveW : undefined, nextSide)
    setPreferredDockSide(nextSide)
    saveDockSide(nextSide)
    setPinnedWindow(true)
    setMaximized(false)
    setDockSide(nextSide)
    setCustomSize({ w: box.w, h: box.h })
    setOffset({ x: box.offsetX, y: box.offsetY })
    onDockLayoutChangeRef.current?.({ active: true, width: box.workbenchReserveW, side: nextSide })
  }

  const focusAndDockUnit = (uid: string): void => {
    if (!canDockRight) {
      props.onFocusUnit(uid, false)
      return
    }
    props.onFocusUnit(uid, true)
    enterDock(dockSide ?? preferredDockSide, uid, false)
  }

  /**
   * Prompt 253 + 全场景并排升级 + Prompt 514 跨设备路径映射与折叠屏视口守卫：
   *  - 统一先通过 resolveLocalProjectDir 将跨设备异构项目路径映射为本机真实项目目录；
   *  - 同项目 open_unit：先刷新正文/版本，再复用 focusAndDockUnit（宽屏贴边分栏，移动/折叠屏窄视口自动收起）；
   *  - 跨项目/首页 open_unit：先切项目并传 startUnitId，移动/折叠屏自动收起，宽屏桌面端沿用偏好侧进入贴边分栏；
   *  - open_manager / open_deliverable / open_view / open_project / open_xlsx：宽屏桌面端自动沿用偏好侧并排分屏，移动/折叠屏自动收起防遮挡。
   */
  const triggerUiAction = (act: ChatUiActionView): void => {
    const isProjAction = act.kind === 'open_unit'
      || act.kind === 'open_project'
      || act.kind === 'open_deliverable'
      || act.kind === 'open_view'
      || act.kind === 'open_xlsx'
    const actProj = isProjAction ? (act.project ?? '').trim() : ''
    const resolvedProj = isProjAction
      ? resolveLocalProjectDir(actProj, {
        currentDir: props.dir,
        isHome: props.isHome,
        projects: props.projects,
        hintName: act.name,
      })
      : ''

    if (act.kind === 'open_unit' && (act.unitId ?? '').trim() !== '') {
      const uid = act.unitId!.trim()
      if (actProj !== '' && resolvedProj === '') {
        props.toast('当前设备尚未同步该项目，请先执行云同步')
        return
      }
      const sameProject = !props.isHome && (actProj === '' || (resolvedProj !== '' && isSameProjectDir(resolvedProj, props.dir)))
      if (sameProject) {
        props.onRefreshState()
        if (act.openDiff === true) {
          const nextAct: ChatUiActionView = resolvedProj !== '' ? { ...act, project: resolvedProj } : act
          props.onUiAction?.(nextAct)
          if (canDockRight) {
            enterDock(dockSide ?? preferredDockSide, uid, false)
          } else {
            props.onClose()
          }
          return
        }
        focusAndDockUnit(uid)
        return
      }
      const nextAct: ChatUiActionView = resolvedProj !== '' ? { ...act, project: resolvedProj } : act
      props.onUiAction?.(nextAct)
      if (!canDockRight) {
        props.onClose()
        return
      }
      enterDock(dockSide ?? preferredDockSide, uid, true)
      return
    }
    if (isProjAction && actProj !== '' && resolvedProj === '') {
      props.toast('当前设备尚未同步该项目，请先执行云同步')
      return
    }
    const nextAct: ChatUiActionView = isProjAction && resolvedProj !== '' ? { ...act, project: resolvedProj } : act
    props.onUiAction?.(nextAct)
    if (
      act.kind === 'open_manager'
      || act.kind === 'open_project'
      || act.kind === 'open_deliverable'
      || act.kind === 'open_view'
      || act.kind === 'open_xlsx'
    ) {
      if (canDockRight) {
        enterDock(dockSide ?? preferredDockSide, '', true)
        return
      }
      props.onClose()
    }
  }

  const applyResizeFrame = (st: NonNullable<typeof resizeStateRef.current>): void => {
    const curVp = st.vp
    const maxW = Math.max(320, curVp.w - IM_MODAL_MARGIN * 2)
    const dockMaxW = docked ? Math.max(400, Math.min(maxW, Math.round(curVp.w * 0.65))) : maxW
    const maxH = Math.max(280, curVp.h - IM_MODAL_TOP_SAFE - IM_MODAL_MARGIN)
    const minW = Math.min(docked ? 380 : IM_MODAL_MIN_W, dockMaxW)
    const minH = Math.min(IM_MODAL_MIN_H, maxH)
    const frame = computeImResizeFrame({
      dir: st.dir,
      docked,
      vp: curVp,
      startX: st.startX,
      startY: st.startY,
      clientX: st.pendingClientX,
      clientY: st.pendingClientY,
      startW: st.startW,
      startH: st.startH,
      startOx: st.startOx,
      startOy: st.startOy,
      minW,
      maxW,
      dockMaxW,
      minH,
      maxH,
      topSafe: IM_MODAL_TOP_SAFE,
      margin: IM_MODAL_MARGIN,
    })
    const clamped = docked
      ? { x: st.curOx, y: st.curOy }
      : clampImModalOffset({ x: frame.nextOx, y: frame.nextOy }, frame.nextW, frame.nextH, curVp.w, curVp.h)
    if (
      frame.nextW === st.curW
      && frame.nextH === st.curH
      && clamped.x === st.curOx
      && clamped.y === st.curOy
    ) {
      return
    }
    st.curW = frame.nextW
    st.curH = frame.nextH
    st.curOx = clamped.x
    st.curOy = clamped.y
    if (frame.nextW !== st.startW || frame.nextH !== st.startH) st.changed = true
    const modalEl = modalRef.current
    if (docked) {
      const dockPaneW = frame.nextW + 16
      if (modalEl != null) {
        modalEl.style.width = String(dockPaneW) + 'px'
        modalEl.classList.toggle('is-narrow', frame.nextW < IM_MODAL_NARROW_W)
        modalEl.classList.toggle('is-compact-dock', frame.nextW < 620)
      }
      if (curVp.w > IM_MOBILE_BP) {
        setDocumentImDockWidthFast(dockPaneW, dockSide ?? 'right')
      }
    } else if (modalEl != null) {
      modalEl.style.width = String(frame.nextW) + 'px'
      modalEl.style.height = String(frame.nextH) + 'px'
      modalEl.style.transform = `translate3d(${clamped.x}px, ${clamped.y}px, 0)`
      modalEl.classList.toggle('is-narrow', frame.nextW < IM_MODAL_NARROW_W)
      modalEl.classList.toggle('is-compact-dock', frame.nextW < 620)
    }
  }

  const onResizePointerDown = (dir: ImResizeDir) => (e: {
    pointerId: number
    pointerType?: string
    button?: number
    clientX: number
    clientY: number
    currentTarget: HTMLElement
    preventDefault(): void
    stopPropagation(): void
  }): void => {
    if (!canDesktopResize) return
    if (e.pointerType === 'mouse' && e.button !== 0) return
    e.preventDefault()
    e.stopPropagation()
    maskDownRef.current = false
    const curVp = getImViewport()
    const rect = modalRef.current?.getBoundingClientRect()
    const startW = docked ? Math.round(clampedCustom?.w ?? effectiveW) : Math.round(rect?.width ?? effectiveW)
    const startH = Math.round(rect?.height ?? effectiveH)
    try { e.currentTarget.setPointerCapture?.(e.pointerId) } catch { /* 静默兼容 */ }
    resizeStateRef.current = {
      dir,
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      startW,
      startH,
      startOx: clampedOffset.x,
      startOy: clampedOffset.y,
      curW: startW,
      curH: startH,
      curOx: clampedOffset.x,
      curOy: clampedOffset.y,
      vp: curVp,
      pendingClientX: e.clientX,
      pendingClientY: e.clientY,
      rafId: null,
      changed: false,
    }
    setDocumentImResizing(true)
    setInteracting(true)
  }

  const onResizePointerMove = (e: { pointerId: number; clientX: number; clientY: number }): void => {
    const st = resizeStateRef.current
    if (st == null || st.pointerId !== e.pointerId) return
    st.pendingClientX = e.clientX
    st.pendingClientY = e.clientY
    if (st.rafId != null) return
    if (typeof requestAnimationFrame === 'function') {
      const pid = st.pointerId
      st.rafId = requestAnimationFrame(() => {
        const active = resizeStateRef.current
        if (active == null || active.pointerId !== pid) return
        active.rafId = null
        applyResizeFrame(active)
      })
    } else {
      applyResizeFrame(st)
    }
  }

  const onResizePointerUp = (e: { pointerId: number; currentTarget: HTMLElement }): void => {
    const st = resizeStateRef.current
    if (st == null || st.pointerId !== e.pointerId) return
    if (st.rafId != null) {
      if (typeof cancelAnimationFrame === 'function') {
        try { cancelAnimationFrame(st.rafId) } catch { /* ignore */ }
      }
      st.rafId = null
      applyResizeFrame(st)
    }
    resizeStateRef.current = null
    try { e.currentTarget.releasePointerCapture?.(e.pointerId) } catch { /* 静默兼容 */ }
    setDocumentImResizing(false)
    setInteracting(false)
    maskDownRef.current = false
    if (st.changed) {
      setCustomSize({ w: st.curW, h: st.curH })
      if (!docked) {
        setOffset({ x: st.curOx, y: st.curOy })
        saveModalSize({ w: st.curW, h: st.curH })
      } else if (st.vp.w > IM_MOBILE_BP) {
        const activeSide: ImDockSide = dockSide ?? 'right'
        onDockLayoutChangeRef.current?.({ active: true, width: st.curW + 16, side: activeSide })
      }
    }
  }

  const onHeaderPointerDown = (e: {
    pointerId: number
    pointerType?: string
    button?: number
    clientX: number
    clientY: number
    target: unknown
    currentTarget: HTMLElement
  }): void => {
    if (!canDesktopResize) return
    if (e.pointerType === 'mouse' && e.button !== 0) return
    const tgt = e.target as HTMLElement | null
    if (tgt != null && typeof tgt.closest === 'function' && tgt.closest('button,a,input,select,textarea') != null) return
    maskDownRef.current = false
    const rect = modalRef.current?.getBoundingClientRect()
    try { e.currentTarget.setPointerCapture?.(e.pointerId) } catch { /* 静默兼容 */ }
    moveStateRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      startOx: clampedOffset.x,
      startOy: clampedOffset.y,
      curW: docked ? Math.round(clampedCustom?.w ?? effectiveW) : Math.round(rect?.width ?? effectiveW),
      curH: Math.round(rect?.height ?? effectiveH),
      moved: false,
    }
  }

  const onHeaderPointerMove = (e: { pointerId: number; clientX: number; clientY: number }): void => {
    const st = moveStateRef.current
    if (st == null || st.pointerId !== e.pointerId) return
    const dx = e.clientX - st.startX
    const dy = e.clientY - st.startY
    if (!st.moved) {
      if (Math.hypot(dx, dy) < 3) return
      st.moved = true
      setInteracting(true)
    }
    const curVp = getImViewport()
    if (docked && Math.abs(dx) > 24) {
      preDockModalSnapRef.current = null
      setDockSide(null)
      setDockedUnitId('')
      onDockLayoutChangeRef.current?.({ active: false, width: 0 })
    }
    setOffset(clampImModalOffset({ x: st.startOx + dx, y: st.startOy + dy }, st.curW, st.curH, curVp.w, curVp.h))
  }

  const onHeaderPointerUp = (e: { pointerId: number; currentTarget: HTMLElement }): void => {
    const st = moveStateRef.current
    if (st == null || st.pointerId !== e.pointerId) return
    moveStateRef.current = null
    try { e.currentTarget.releasePointerCapture?.(e.pointerId) } catch { /* 静默兼容 */ }
    if (st.moved) setInteracting(false)
    maskDownRef.current = false
  }

  const onHeaderDoubleClick = (e: { target: unknown }): void => {
    if (!isDesktop) return
    const tgt = e.target as HTMLElement | null
    if (tgt != null && typeof tgt.closest === 'function' && tgt.closest('button,a,input,select,textarea') != null) return
    toggleMaximized()
  }

  const isReviewView = detail?.kind === 'review'
  const isGlobalActive = isGlobalImThreadId(activeId) || detail?.scope === HOME_IM_SCOPE || activeThread?.scope === HOME_IM_SCOPE
  const canRenameActive = detail?.kind === 'idea'
  const sendActionLabel = detail?.mode === 'doing'
    ? '实时纠偏'
    : detail?.mode === 'pending'
      ? '存入补充'
      : '发送'
  const showStopBtn = !isReviewView
    && detail != null
    && detail.status === 'doing'
    && (detail.kind === 'idea' || detail.mode === 'chat')
  const canSend = !showStopBtn && !isReviewView && !sending && !uploading && (draft.trim() !== '' || stagedFiles.length > 0)

  // 底部极简单行指标栏（无数据时完全不渲染）
  const metrics = detail?.metrics ?? null
  const showTurnStep = metrics != null && (metrics.turns > 0 || metrics.steps > 0)
  const showTokens = metrics != null && metrics.totalTokens > 0
  const showHighContextHint = shouldShowHighContextHint(detail)
  const showUnitMat = detail?.kind === 'unit' && ((detail.attachmentsCount ?? 0) > 0 || (detail.notesCount ?? 0) > 0)
  const hasAnyMetric = showTurnStep || showTokens || showUnitMat

  const plusPortal = plusOpen && plusPos != null && typeof document !== 'undefined' && document.body != null
    ? createPortal(
      h('div', {
        ref: plusMenuRef,
        className: 'sw-im-portal',
        role: 'menu',
        style: { bottom: String(plusPos.bottom) + 'px', left: String(plusPos.left) + 'px' },
      },
        !isHomeDir && !isGlobalActive
          ? h('button', {
            type: 'button',
            role: 'menuitem',
            className: 'sw-im-portal-item',
            onClick: () => { void openLibraryQuickPicker() },
          },
            imSvg(['M13 7.5L7.3 13.2a3.2 3.2 0 0 1-4.5-4.5l6.2-6.2a2.1 2.1 0 0 1 3 3L6.2 11.3a1.1 1.1 0 0 1-1.5-1.5l5.4-5.4'], 14),
            '关联项目附件',
          )
          : null,
        h('button', {
          type: 'button',
          role: 'menuitem',
          className: 'sw-im-portal-item',
          onClick: () => { void openOriginalsQuickPicker() },
        },
          imSvg(['M3 4.5A1.5 1.5 0 0 1 4.5 3h7A1.5 1.5 0 0 1 13 4.5v7A1.5 1.5 0 0 1 11.5 13h-7A1.5 1.5 0 0 1 3 11.5z', 'M5.5 6.2h5', 'M5.5 9h5', 'M5.5 11.5h3'], 14),
          '从全局原件库选取',
        ),
        h('button', {
          type: 'button',
          role: 'menuitem',
          className: 'sw-im-portal-item',
          onClick: () => {
            setPlusOpen(false)
            fileInputRef.current?.click()
          },
        },
          imSvg(['M8 11V3.5', 'M5 6.5L8 3.5l3 3', 'M3 12.5h10'], 14),
          '上传图片或文件',
        ),
        detail?.kind === 'unit' && detail.mode === 'pending' && detail.unitId != null
          ? h('button', {
            type: 'button',
            role: 'menuitem',
            className: 'sw-im-portal-item',
            onClick: () => {
              const uid = detail.unitId!
              setPlusOpen(false)
              props.onRunUnit(uid)
              props.toast('已提交生成本节')
            },
          },
            imSvg(['M5 3.5l8 4.5-8 4.5z'], 14),
            '立即生成本节',
          )
          : null,
      ),
      document.body,
    )
    : null
  return { canDesktopResize, canDockRight, canRenameActive, canSend, clampedCustom, clampedOffset, enterDock, enterRightDock, exitDockMode, focusAndDockUnit, handleModalClose, hasAnyMetric, isCompactDock, isDesktop, isGlobalActive, isNarrowModal, isPinnedActive, isReviewView, metrics, onHeaderDoubleClick, onHeaderPointerDown, onHeaderPointerMove, onHeaderPointerUp, onResizePointerDown, onResizePointerMove, onResizePointerUp, plusPortal, sendActionLabel, showHighContextHint, showStopBtn, showTokens, showTurnStep, showUnitMat, switchDockSide, toggleMaximized, togglePinnedWindow, triggerUiAction }
}

export function buildImCenterActionsBlock5(ctx: { filteredLibFiles: any; filteredOrigItems: OriginalItemMeta[]; fmtAttachBytes: any; imOrigNameByRef: Map<string, string>; libFiles: Array<{ name: string; bytes: number }>; libLoading: boolean; libPopOpen: boolean; libPopRef: { current: HTMLDivElement | null }; libSearch: string; openOrLocateImAttachment: (att: { name: string; ref?: string; bytes?: number }, action: 'open' | 'locate' | 'share') => Promise<void>; origItems: OriginalItemMeta[]; origLoading: boolean; origPopOpen: boolean; origPopRef: { current: HTMLDivElement | null }; origSearch: string; plusPos: { bottom: number; left: number } | null; previewImg: {
    name: string
    ref?: string
    bytes?: number
    url: string
  } | null; previewImgErr: boolean; setLibPopOpen: (value: (boolean) | ((prev: boolean) => boolean)) => void; setLibSearch: (value: (string) | ((prev: string) => string)) => void; setOrigPopOpen: (value: (boolean) | ((prev: boolean) => boolean)) => void; setOrigSearch: (value: (string) | ((prev: string) => string)) => void; setPreviewImg: (value: ({
    name: string
    ref?: string
    bytes?: number
    url: string
  } | null) | ((prev: {
    name: string
    ref?: string
    bytes?: number
    url: string
  } | null) => {
    name: string
    ref?: string
    bytes?: number
    url: string
  } | null)) => void; setPreviewImgErr: (value: (boolean) | ((prev: boolean) => boolean)) => void; setStagedFiles: (value: (string[]) | ((prev: string[]) => string[])) => void; stagedBytesRef: { current: Map<string, number> }; stagedFiles: string[]; triggerImAttachmentDownload: (att: { name: string; ref?: string }) => void }) {
  const { filteredLibFiles, filteredOrigItems, fmtAttachBytes, imOrigNameByRef, libFiles, libLoading, libPopOpen, libPopRef, libSearch, openOrLocateImAttachment, origItems, origLoading, origPopOpen, origPopRef, origSearch, plusPos, previewImg, previewImgErr, setLibPopOpen, setLibSearch, setOrigPopOpen, setOrigSearch, setPreviewImg, setPreviewImgErr, setStagedFiles, stagedBytesRef, stagedFiles, triggerImAttachmentDownload } = ctx
const libPortal = libPopOpen && plusPos != null && typeof document !== 'undefined' && document.body != null
    ? createPortal(
      h('div', {
        ref: libPopRef,
        className: 'sw-im-libpop',
        style: { bottom: String(plusPos.bottom) + 'px', left: String(plusPos.left) + 'px' },
      },
        h('div', { className: 'sw-im-libpop-hd' },
          h('span', null, '关联项目附件'),
          h('button', {
            type: 'button',
            className: 'sw-im-hd-x',
            onClick: () => setLibPopOpen(false),
            'aria-label': '关闭',
          }, '×'),
        ),
        h('div', { className: 'sw-im-libpop-srch' },
          h('input', {
            type: 'text',
            value: libSearch,
            placeholder: '搜索项目素材…',
            'aria-label': '搜索项目素材',
            onInput: (e: { target: { value: string } }) => setLibSearch(e.target.value),
          }),
        ),
        h('div', { className: 'sw-im-libpop-list' },
          libLoading
            ? h('div', { className: 'sw-im-empty' }, '正在加载素材库…')
            : filteredLibFiles.length === 0
              ? h('div', { className: 'sw-im-empty' }, libFiles.length === 0 ? '素材库暂无文件' : '未找到匹配素材')
              : filteredLibFiles.map((f) => {
                const checked = stagedFiles.includes(f.name)
                return h('label', { key: f.name, className: 'sw-im-libpop-row' },
                  h('input', {
                    type: 'checkbox',
                    checked,
                    onChange: () => {
                      if (f.bytes > 0) stagedBytesRef.current.set(f.name, f.bytes)
                      setStagedFiles((prev) => (
                        prev.includes(f.name) ? prev.filter((x) => x !== f.name) : [...prev, f.name]
                      ))
                    },
                  }),
                  h('span', { title: f.name }, f.name),
                )
              }),
        ),
      ),
      document.body,
    )
    : null

  const imgLightboxPortal = previewImg != null && typeof document !== 'undefined' && document.body != null
    ? createPortal(
      h('div', {
        className: 'sw-im-imgbox',
        role: 'dialog',
        'aria-modal': 'true',
        'aria-label': '图片预览：' + previewImg.name,
        onClick: (e: { target: unknown; currentTarget: unknown }) => {
          if (e.target === e.currentTarget) setPreviewImg(null)
        },
      },
        h('div', {
          className: 'sw-im-imgbox-bar',
          onClick: (e: { stopPropagation?: () => void }) => e.stopPropagation?.(),
        },
          h('div', { className: 'sw-im-imgbox-meta' },
            h('span', { className: 'sw-im-imgbox-name', title: previewImg.name }, previewImg.name),
            fmtAttachBytes(previewImg.bytes) !== ''
              ? h('span', { className: 'sw-im-imgbox-size' }, fmtAttachBytes(previewImg.bytes))
              : null,
          ),
          h('div', { className: 'sw-im-imgbox-acts' },
            h('button', {
              type: 'button',
              className: 'sw-im-imgbox-btn',
              onClick: () => { void openOrLocateImAttachment(previewImg, 'open') },
            }, '系统打开'),
            (() => {
              const shareEnv = isMobileOrTabletShareEnv()
              return h('button', {
                type: 'button',
                className: 'sw-im-imgbox-btn',
                title: shareEnv ? '调起系统预览窗并分享' : '在文件夹中定位',
                onClick: () => { void openOrLocateImAttachment(previewImg, shareEnv ? 'share' : 'locate') },
              }, shareEnv ? '分享' : '定位')
            })(),
            h('button', {
              type: 'button',
              className: 'sw-im-imgbox-btn',
              onClick: () => { triggerImAttachmentDownload(previewImg) },
            }, '下载'),
            h('button', {
              type: 'button',
              className: 'sw-im-imgbox-btn is-close',
              onClick: () => setPreviewImg(null),
            }, '关闭'),
          ),
        ),
        h('div', {
          className: 'sw-im-imgbox-stage',
          onClick: (e: { target: unknown; currentTarget: unknown }) => {
            if (e.target === e.currentTarget) setPreviewImg(null)
          },
        },
          previewImgErr
            ? h('div', {
              className: 'sw-im-imgbox-err',
              onClick: (e: { stopPropagation?: () => void }) => e.stopPropagation?.(),
            }, '图片预览加载失败，可点击上方「系统打开」或「下载」查看')
            : h('img', {
              className: 'sw-im-imgbox-img',
              src: previewImg.url,
              alt: previewImg.name,
              onClick: (e: { stopPropagation?: () => void }) => e.stopPropagation?.(),
              onError: () => setPreviewImgErr(true),
            }),
        ),
      ),
      document.body,
    )
    : null
  const origPortal = origPopOpen && plusPos != null && typeof document !== 'undefined' && document.body != null
    ? createPortal(
      h('div', {
        ref: origPopRef,
        className: 'sw-im-libpop',
        style: { bottom: String(plusPos.bottom) + 'px', left: String(plusPos.left) + 'px' },
      },
        h('div', { className: 'sw-im-libpop-hd' },
          h('span', null, '从全局原件库选取'),
          h('button', {
            type: 'button',
            className: 'sw-im-hd-x',
            onClick: () => setOrigPopOpen(false),
            'aria-label': '关闭',
          }, '×'),
        ),
        h('div', { className: 'sw-im-libpop-srch' },
          h('input', {
            type: 'text',
            value: origSearch,
            placeholder: '搜索全局原件标题 / 文件名 / 标签…',
            'aria-label': '搜索全局原件',
            onInput: (e: { target: { value: string } }) => setOrigSearch(e.target.value),
          }),
        ),
        h('div', { className: 'sw-im-libpop-list' },
          origLoading
            ? h('div', { className: 'sw-im-empty' }, '正在加载全局原件库…')
            : filteredOrigItems.length === 0
              ? h('div', { className: 'sw-im-empty' }, origItems.length === 0 ? '全局原件库暂无文件' : '未找到匹配原件')
              : filteredOrigItems.map((it) => {
                const refKey = '_orig/' + it.id
                const checked = stagedFiles.includes(refKey)
                const badge = originalKindBadgeMeta(it.kind)
                const subText = `${it.fileName} · ${formatOriginalBytes(it.bytes)}`
                return h('label', { key: refKey, className: 'sw-im-origpop-row', title: `${it.title}（${subText}）` },
                  h('input', {
                    type: 'checkbox',
                    checked,
                    onChange: () => {
                      if (it.bytes > 0) stagedBytesRef.current.set(refKey, it.bytes)
                      imOrigNameByRef.set(refKey, it.fileName)
                      setStagedFiles((prev) => (
                        prev.includes(refKey) ? prev.filter((x) => x !== refKey) : [...prev, refKey]
                      ))
                    },
                  }),
                  h('span', { className: 'sw-orig-badge ' + badge.cls, 'aria-hidden': 'true' }, badge.label),
                  h('span', { className: 'sw-im-origpop-info' },
                    h('span', { className: 'sw-im-origpop-title' }, it.title),
                    h('span', { className: 'sw-im-origpop-sub' }, subText),
                  ),
                )
              }),
        ),
      ),
      document.body,
    )
    : null

  return { imgLightboxPortal, libPortal, origPortal }
}
