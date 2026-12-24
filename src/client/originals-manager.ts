/**
 * 全局原件管理（Global Originals Archive）全端工作台组件：
 *  - 与「全局知识库」设计语言完全统一：左栏检索/类型快筛/标签快筛/原件列表 + 右栏吸顶详情头/备注/多格式在线预览；
 *  - 支持拖拽批量上传（50MB 上限与危险后缀前置拦截）、二合一标签与快捷分类管理、一键转入知识库并双向溯源；
 *  - 全端适配：桌面可全屏、平板 248px 窄左栏、手机竖屏与横屏矮屏 100dvh 列表↔详情切页 + 滑屏返回 + 底部 84px 安全留白。
 */
import { createElement as h, useEffect, useMemo, useRef, useState } from 'react'
import type { OriginalExportsListResponse, OriginalItemMeta, OriginalListResponse, OriginalPreviewResponse, ProjectExportedFileItem } from '../api.js'
import type { DocFormatRecord } from '../formatlib.js'
import { FORMAT_CHANGED_EVENT, loadEffectiveFormat } from './doc-render.js'
import { UnifiedPaperZoomBar, a4PaperClassName, clampPaperZoom, usePaperWheelZoom } from './unified-doc-shell.js'
import {
  DSHM_SHARE_SUCCESS_TOAST,
  hasDshmDirectFileShareBridge,
  hasDshmFilePreviewBridge,
  invokeDshmFilePreview,
  invokeDshmFileShare,
  isMobileOrTabletShareEnv,
} from './dshm-file.js'
import { API, apiGet, apiPost } from './http.js'
import { kbPinyinInitialsSequenceOf, splitKnowledgeSearchTerms } from './knowledge-logic.js'
import { ArtPreview } from './mdview.js'
import { MOBILE_BACK_PRIORITY, useMobileBackHandler } from './mobile-back-nav.js'
import { CompactTagsRow, compareTextByPinyin } from './node-manager-dialogs.js'
import { OriginalsExportsView } from './originals-exports-view.js'
import { SpreadsheetPreview } from './spreadsheet-preview.js'
import {
  ORIGINAL_KIND_FILTER_OPTIONS,
  canConvertOriginalToKb,
  formatOriginalBytes,
  isBlockedOriginalUploadName,
  matchesOriginalKindFilter,
  originalKindBadgeMeta,
  originalKindLabel,
  validateOriginalUploadFile,
} from './originals-logic.js'
import {
  HScrollBar,
  ImageLightbox,
  InfoHelpButton,
  SW_LIBRARY_MUTATED_EVENT,
  Sheet,
  fileDataUrl,
  fmtLocalFull,
} from './ui-shared.js'

export {
  ORIGINAL_KIND_FILTER_OPTIONS,
  canConvertOriginalToKb,
  formatOriginalBytes,
  isBlockedOriginalUploadName,
  matchesOriginalKindFilter,
  originalKindBadgeMeta,
  originalKindLabel,
  validateOriginalUploadFile,
}

const CM_PX = 96 / 2.54

function broadcastAssetsMutated(): void {
  if (typeof window !== 'undefined') {
    try { window.dispatchEvent(new CustomEvent(SW_LIBRARY_MUTATED_EVENT)) } catch { /* ignore */ }
  }
}

function useCompactOrigViewport(): boolean {
  const check = (): boolean => {
    if (typeof window === 'undefined') return false
    const w = window.innerWidth
    const hh = window.innerHeight
    return w <= 768 || (w <= 960 && hh <= 520)
  }
  const [compact, setCompact] = useState<boolean>(check)
  useEffect(() => {
    if (typeof window === 'undefined') return
    const onResize = (): void => setCompact(check())
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])
  return compact
}

/* ---------------- 二合一标签与快捷分类管理弹窗 ---------------- */

function OriginalTagManagerModal(props: {
  items: OriginalItemMeta[]
  presetTags: string[]
  currentItem: OriginalItemMeta | null
  onUpdateCurrentTags: (next: string[]) => Promise<void>
  onReload: (opts?: { renamedFrom?: string; renamedTo?: string; deletedTag?: string }) => Promise<void>
  onClose: () => void
  toast: (s: string) => void
}): unknown {
  const presetSet = useMemo(() => new Set(props.presetTags), [props.presetTags])
  const rows = useMemo(() => {
    const m = new Map<string, number>()
    for (const it of props.items) {
      for (const tg of it.tags ?? []) m.set(tg, (m.get(tg) ?? 0) + 1)
    }
    for (const pt of props.presetTags) {
      if (!m.has(pt)) m.set(pt, 0)
    }
    return [...m.entries()].sort((a, b) => compareTextByPinyin(a[0], b[0]))
  }, [props.items, props.presetTags])

  const allTagEntries = useMemo(() => rows.map(([name, count]) => ({ name, count })), [rows])
  const curTags = props.currentItem?.tags ?? []
  const [newPresetVal, setNewPresetVal] = useState('')
  const [renamingTag, setRenamingTag] = useState('')
  const [renameVal, setRenameVal] = useState('')
  const [confirmDeleteTag, setConfirmDeleteTag] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')

  const toggleCurrentTag = (tg: string): void => {
    if (props.currentItem == null || busy) return
    const next = curTags.includes(tg) ? curTags.filter((x) => x !== tg) : [...curTags, tg]
    void props.onUpdateCurrentTags(next)
  }

  const runManage = async (
    action: 'add-preset' | 'remove-preset' | 'rename' | 'delete',
    fromTag: string,
    toTag?: string,
  ): Promise<void> => {
    const clean = fromTag.trim()
    if (clean === '') return
    setBusy(true)
    setErr('')
    try {
      const j = await apiPost<{ ok?: boolean; affected?: number; error?: string }>(API + '/originals/tags', {
        action,
        tag: clean,
        fromTag: clean,
        ...(toTag != null ? { toTag: toTag.trim() } : {}),
      })
      if (j.ok !== true) {
        setErr(String(j.error ?? '标签操作失败'))
        return
      }
      setRenamingTag('')
      setRenameVal('')
      setConfirmDeleteTag('')
      if (action === 'add-preset') setNewPresetVal('')
      if (action === 'add-preset') props.toast(`已添加快捷分类「${clean}」`)
      else if (action === 'remove-preset') props.toast(`已移出快捷分类「${clean}」`)
      else if (action === 'rename') props.toast(`已将标签「${clean}」重命名为「${String(toTag ?? '').trim()}」`)
      else props.toast(`已彻底移除标签「${clean}」（更新 ${String(j.affected ?? 0)} 份原件）`)
      await props.onReload({
        ...(action === 'delete' ? { deletedTag: clean } : {}),
        ...(action === 'rename' ? { renamedFrom: clean, renamedTo: String(toTag ?? '').trim() } : {}),
      })
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  return h(Sheet, {
    title: props.currentItem != null ? '原件标签与分类管理' : '原件分类标签管理',
    wrapClassName: 'sw-asm-over',
    onClose: props.onClose,
    headAction: h(InfoHelpButton, {
      title: '原件标签与分类管理说明',
      align: 'right',
      items: [
        { label: '标签统计', value: `共 ${String(rows.length)} 个标签（含 ${String(props.presetTags.length)} 个快捷分类）` },
        ...(props.currentItem != null ? ['上半区可直接为当前选中原件增删或点选标签，改动立即保存。'] : []),
        '下半区可增删快捷分类、重命名合并或从全部原件中彻底移除标签。',
      ],
    }),
    footer: h('div', { className: 'sw-sheet-f' },
      h('span', { className: 'sw-grow' }),
      h('button', { type: 'button', className: 'sw-btn pri', onClick: props.onClose }, '完成'),
    ),
  },
    h('div', { className: 'sw-kb-tmgr-body' },
      err !== '' ? h('div', { className: 'sw-err', role: 'alert' }, err) : null,
      props.currentItem != null
        ? h('div', { className: 'sw-kb-tmgr-sec is-current' },
          h('div', { className: 'sw-kb-tmgr-sech' },
            h('span', { className: 'sw-kb-tmgr-sect' }, '当前原件'),
            h('span', { className: 'sw-kb-tmgr-cur', title: props.currentItem.title }, props.currentItem.title),
            h('span', { className: 'sw-grow' }),
            h('span', { className: 'sw-kb-tmgr-hint' }, '修改后自动保存'),
          ),
          h(CompactTagsRow, {
            value: curTags,
            allTags: allTagEntries,
            onChange: (next) => { void props.onUpdateCurrentTags(next) },
            resetKey: props.currentItem.id,
          }),
          props.presetTags.length > 0
            ? h('div', { className: 'sw-kb-quicktags' },
              h('span', null, '快捷点选：'),
              ...props.presetTags.map((preset) => {
                const has = curTags.includes(preset)
                return h('button', {
                  key: 'orig-cur-pt-' + preset,
                  type: 'button',
                  className: 'sw-kb-qtag is-btn' + (has ? ' on' : ''),
                  onClick: () => toggleCurrentTag(preset),
                }, (has ? '✓ ' : '+ ') + preset)
              }),
            )
            : null,
        )
        : null,

      h('div', { className: 'sw-kb-tmgr-sec' },
        h('div', { className: 'sw-kb-tmgr-sech' },
          h('span', { className: 'sw-kb-tmgr-sect' }, '管理全部分类标签'),
          h('span', { className: 'sw-kb-tmgr-hint' }, `共 ${String(rows.length)} 个`),
        ),
        h('div', { className: 'sw-kb-tmgr-add' },
          h('input', {
            className: 'sw-input',
            value: newPresetVal,
            disabled: busy,
            placeholder: '输入新快捷分类名，如：合同协议、安全测评…',
            'aria-label': '新增原件快捷分类',
            onChange: (e: { target: { value: string } }) => setNewPresetVal(e.target.value),
            onKeyDown: (e: { key: string }) => {
              if (e.key === 'Enter' && newPresetVal.trim() !== '') void runManage('add-preset', newPresetVal)
            },
          }),
          h('button', {
            type: 'button',
            className: 'sw-btn pri',
            disabled: busy || newPresetVal.trim() === '',
            onClick: () => { void runManage('add-preset', newPresetVal) },
          }, '+ 新增快捷分类'),
        ),
        rows.length === 0
          ? h('div', { className: 'sw-dim', style: { padding: '14px 0', textAlign: 'center' } }, '尚未设置任何原件标签或快捷分类')
          : h('div', { className: 'sw-kb-tmgr-list' },
            ...rows.map(([tag, cnt]) => {
              const isPreset = presetSet.has(tag)
              return h('div', { key: 'otm-' + tag, className: 'sw-kb-tmgr-row' },
                renamingTag === tag
                  ? [
                    h('div', { key: 'rn-info', className: 'sw-kb-tmgr-info' },
                      h('input', {
                        className: 'sw-input sw-kb-tmgr-rin',
                        value: renameVal,
                        autoFocus: true,
                        onChange: (e: { target: { value: string } }) => setRenameVal(e.target.value),
                        onKeyDown: (e: { key: string }) => {
                          if (e.key === 'Enter' && renameVal.trim() !== '') void runManage('rename', tag, renameVal)
                          if (e.key === 'Escape') { setRenamingTag(''); setRenameVal('') }
                        },
                      }),
                    ),
                    h('div', { key: 'rn-acts', className: 'sw-kb-tmgr-acts' },
                      h('button', {
                        type: 'button',
                        className: 'sw-mini pri',
                        disabled: busy || renameVal.trim() === '' || renameVal.trim() === tag,
                        onClick: () => { void runManage('rename', tag, renameVal) },
                      }, '确定'),
                      h('button', {
                        type: 'button',
                        className: 'sw-mini',
                        onClick: () => { setRenamingTag(''); setRenameVal('') },
                      }, '取消'),
                    ),
                  ]
                  : confirmDeleteTag === tag
                    ? [
                      h('div', { key: 'cf-info', className: 'sw-kb-tmgr-info' },
                        h('span', { className: 'sw-kb-tmgr-ask' },
                          `确定移除标签「${tag}」？（从 ${String(cnt)} 份原件${isPreset ? '及快捷分类' : ''}中移除，原件保留）`),
                      ),
                      h('div', { key: 'cf-acts', className: 'sw-kb-tmgr-acts' },
                        h('button', {
                          type: 'button',
                          className: 'sw-mini danger',
                          disabled: busy,
                          onClick: () => { void runManage('delete', tag) },
                        }, '确认删除'),
                        h('button', {
                          type: 'button',
                          className: 'sw-mini',
                          disabled: busy,
                          onClick: () => setConfirmDeleteTag(''),
                        }, '取消'),
                      ),
                    ]
                    : [
                      h('div', { key: 'info', className: 'sw-kb-tmgr-info' },
                        h('span', { className: 'sw-kb-tmgr-name', title: tag }, tag),
                        isPreset ? h('span', { className: 'sw-kb-preset-badge' }, '快捷') : null,
                        h('span', { className: 'sw-kb-tmgr-cnt' }, `${String(cnt)} 份`),
                      ),
                      h('div', { key: 'acts', className: 'sw-kb-tmgr-acts' },
                        h('button', {
                          type: 'button',
                          className: 'sw-mini',
                          disabled: busy,
                          onClick: () => { void runManage(isPreset ? 'remove-preset' : 'add-preset', tag) },
                        }, isPreset ? '移出快捷' : '设为快捷'),
                        h('button', {
                          type: 'button',
                          className: 'sw-mini',
                          disabled: busy,
                          onClick: () => { setRenamingTag(tag); setRenameVal(tag); setConfirmDeleteTag('') },
                        }, '重命名'),
                        h('button', {
                          type: 'button',
                          className: 'sw-mini sw-kb-tmgr-del',
                          disabled: busy,
                          onClick: () => { setConfirmDeleteTag(tag); setRenamingTag('') },
                        }, '删除'),
                      ),
                    ],
              )
            }),
          ),
      ),
    ),
  )
}

/* ---------------- 全局原件管理主工作台 ---------------- */

export function OriginalsManagerModal(props: {
  onClose: () => void
  toast: (s: string) => void
  overSheet?: boolean
  onConvertedToKnowledge?: (kbId: string) => void
}): unknown {
  const isCompactMobile = useCompactOrigViewport()
  const [viewMode, setViewMode] = useState<'originals' | 'exports'>('originals')
  const [fullscreen, setFullscreen] = useState<boolean>(() => {
    try { return typeof localStorage !== 'undefined' && localStorage.getItem('sw-orig-fullscreen') === '1' } catch { return false }
  })
  useEffect(() => {
    try { if (typeof localStorage !== 'undefined') localStorage.setItem('sw-orig-fullscreen', fullscreen ? '1' : '0') } catch { /* ignore */ }
  }, [fullscreen])
  const isFullscreen = !isCompactMobile && fullscreen
  const [mobilePane, setMobilePane] = useState<'list' | 'detail'>('list')

  const [items, setItems] = useState<OriginalItemMeta[]>([])
  const [presetTags, setPresetTags] = useState<string[]>([])
  const [allTags, setAllTags] = useState<Array<{ name: string; count: number }>>([])
  const [loading, setLoading] = useState(true)
  const [listErr, setListErr] = useState('')

  const [exportItems, setExportItems] = useState<ProjectExportedFileItem[]>([])
  const [exportProjects, setExportProjects] = useState<Array<{ dir: string; name: string; count: number }>>([])
  const [exportsLoading, setExportsLoading] = useState(true)
  const [exportsErr, setExportsErr] = useState('')

  const [q, setQ] = useState('')
  const [kindFilter, setKindFilter] = useState('all')
  const [tagFilter, setTagFilter] = useState('')
  const [activeId, setActiveId] = useState('')

  const [preview, setPreview] = useState<OriginalPreviewResponse | null>(null)
  const [previewLoading, setPreviewLoading] = useState(false)
  const [previewErr, setPreviewErr] = useState('')
  const [imgBg, setImgBg] = useState<'checker' | 'white'>('checker')
  const [zoomSrc, setZoomSrc] = useState('')
  const [docFormat, setDocFormat] = useState<DocFormatRecord | null>(null)
  const [paperZoom, setPaperZoom] = useState<number>(1)
  const mdPaperCanvasRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    let alive = true
    const loadFmt = (force = false): void => {
      void loadEffectiveFormat('', force).then((f) => { if (alive) setDocFormat(f) })
    }
    loadFmt(false)
    const onChanged = (): void => loadFmt(true)
    if (typeof window !== 'undefined') window.addEventListener(FORMAT_CHANGED_EVENT, onChanged)
    return () => {
      alive = false
      if (typeof window !== 'undefined') window.removeEventListener(FORMAT_CHANGED_EVENT, onChanged)
    }
  }, [])

  const padStyle = useMemo<Record<string, string | number>>(() => {
    const m = docFormat?.page?.margins
    const mTop = Math.round((m?.top ?? 2.54) * CM_PX)
    const mBot = Math.round((m?.bottom ?? 2.54) * CM_PX)
    const mLeft = Math.round((m?.left ?? 3.17) * CM_PX)
    const mRight = Math.round((m?.right ?? 3.17) * CM_PX)
    return { padding: `${mTop}px ${mRight}px ${mBot}px ${mLeft}px` }
  }, [docFormat])

  usePaperWheelZoom(mdPaperCanvasRef, {
    enabled: !isCompactMobile && preview?.kind === 'markdown',
    onZoomDelta: (delta) => setPaperZoom((z) => clampPaperZoom(z + delta)),
    deps: [activeId, preview?.kind, isCompactMobile],
  })

  const [renamingTitle, setRenamingTitle] = useState(false)
  const [titleDraft, setTitleDraft] = useState('')
  const [editingNote, setEditingNote] = useState(false)
  const [noteDraft, setNoteDraft] = useState('')

  const [uploading, setUploading] = useState(false)
  const [uploadProgressText, setUploadProgressText] = useState('')
  const [converting, setConverting] = useState(false)
  const [confirmDel, setConfirmDel] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [openingSystem, setOpeningSystem] = useState(false)
  const [tagMgrOpen, setTagMgrOpen] = useState(false)
  const [dragOver, setDragOver] = useState(false)

  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const openCoolTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const dragDepthRef = useRef(0)
  const inMobileDetail = isCompactMobile && mobilePane === 'detail'

  useEffect(() => () => {
    if (openCoolTimerRef.current != null) clearTimeout(openCoolTimerRef.current)
  }, [])

  useEffect(() => {
    setMobilePane('list')
  }, [viewMode])

  useEffect(() => {
    if (mobilePane === 'list') {
      setEditingNote(false)
      setRenamingTitle(false)
    }
  }, [mobilePane])

  useMobileBackHandler(
    inMobileDetail,
    () => setMobilePane('list'),
    viewMode === 'exports' ? '返回项目成稿列表' : '返回原件列表',
    MOBILE_BACK_PRIORITY.MODAL_PANE,
  )

  const loadList = async (keepId?: string): Promise<OriginalItemMeta[]> => {
    setLoading(true)
    setListErr('')
    try {
      const j = await apiGet<OriginalListResponse & { error?: string }>(API + '/originals/list')
      if (j.ok !== true) {
        setListErr(String(j.error ?? '读取全局原件列表失败'))
        return []
      }
      const nextItems = Array.isArray(j.items) ? j.items : []
      setItems(nextItems)
      setPresetTags(Array.isArray(j.presetTags) ? j.presetTags : [])
      setAllTags(Array.isArray(j.allTags) ? j.allTags : [])
      const want = keepId !== undefined ? keepId : activeId
      if (want !== '' && nextItems.some((x) => x.id === want)) {
        setActiveId(want)
      } else if (nextItems.length > 0) {
        setActiveId(nextItems[0].id)
      } else {
        setActiveId('')
      }
      return nextItems
    } catch (e) {
      setListErr(e instanceof Error ? e.message : String(e))
      return []
    } finally {
      setLoading(false)
    }
  }

  const loadExports = async (): Promise<void> => {
    setExportsLoading(true)
    setExportsErr('')
    try {
      const j = await apiGet<OriginalExportsListResponse & { error?: string }>(API + '/originals/exports')
      if (j.ok !== true) {
        setExportsErr(String(j.error ?? '读取项目导出成稿失败'))
        return
      }
      setExportItems(Array.isArray(j.items) ? j.items : [])
      setExportProjects(Array.isArray(j.projects) ? j.projects : [])
    } catch (e) {
      setExportsErr(e instanceof Error ? e.message : String(e))
    } finally {
      setExportsLoading(false)
    }
  }

  useEffect(() => {
    void loadList('')
    void loadExports()
  }, [])

  const activeItem = useMemo(
    () => items.find((x) => x.id === activeId) ?? null,
    [items, activeId],
  )

  useEffect(() => {
    setRenamingTitle(false)
    setEditingNote(false)
    setConfirmDel(false)
    setTitleDraft(activeItem?.title ?? '')
    setNoteDraft(activeItem?.note ?? '')
  }, [activeItem?.id])

  useEffect(() => {
    if (activeId === '') {
      setPreview(null)
      setPreviewErr('')
      return
    }
    let alive = true
    setPreviewLoading(true)
    setPreviewErr('')
    void apiGet<OriginalPreviewResponse & { error?: string }>(
      API + '/originals/preview?id=' + encodeURIComponent(activeId),
    ).then((j) => {
      if (!alive) return
      if (j.ok !== true) {
        setPreview(null)
        setPreviewErr(String(j.error ?? '加载原件预览失败'))
        return
      }
      setPreview(j)
    }).catch((e) => {
      if (alive) {
        setPreview(null)
        setPreviewErr(e instanceof Error ? e.message : String(e))
      }
    }).finally(() => {
      if (alive) setPreviewLoading(false)
    })
    return () => { alive = false }
  }, [activeId])

  const terms = useMemo(() => splitKnowledgeSearchTerms(q), [q])
  const filteredItems = useMemo(() => {
    return items.filter((it) => {
      if (!matchesOriginalKindFilter(it.kind, kindFilter)) return false
      if (tagFilter !== '' && !(it.tags ?? []).includes(tagFilter)) return false
      if (terms.length > 0) {
        const py = kbPinyinInitialsSequenceOf(it.title)
        const hay = [it.title, py, it.fileName, it.note, ...(it.tags ?? [])].join(' ').toLowerCase()
        if (!terms.every((tk) => hay.includes(tk))) return false
      }
      return true
    })
  }, [items, kindFilter, tagFilter, terms])

  const uploadFiles = async (rawList: FileList | File[] | null): Promise<void> => {
    const arr = rawList == null ? [] : Array.from(rawList)
    if (arr.length === 0 || uploading) return
    const validFiles: File[] = []
    for (const f of arr) {
      const errMsg = validateOriginalUploadFile(f)
      if (errMsg != null) {
        props.toast(errMsg)
      } else {
        validFiles.push(f)
      }
    }
    if (validFiles.length === 0) return

    setUploading(true)
    let uploadedCount = 0
    let duplicateCount = 0
    let lastId = activeId
    try {
      for (let i = 0; i < validFiles.length; i += 1) {
        const f = validFiles[i]
        setUploadProgressText(
          validFiles.length > 1
            ? `上传中 (${String(i + 1)}/${String(validFiles.length)})…`
            : '上传中…',
        )
        const dataUrl = await fileDataUrl(f)
        const j = await apiPost<{
          ok?: boolean
          item?: OriginalItemMeta
          duplicateOf?: { id: string; title: string }
          error?: string
        }>(API + '/originals/upload', {
          fileName: f.name,
          data: dataUrl,
          ...(tagFilter !== '' ? { tags: [tagFilter] } : {}),
        })
        if (j.ok !== true || j.item == null) {
          props.toast(`上传「${f.name}」失败：${String(j.error ?? '未知错误')}`)
          continue
        }
        uploadedCount += 1
        lastId = j.item.id
        if (j.duplicateOf != null) duplicateCount += 1
      }
      if (uploadedCount > 0) {
        broadcastAssetsMutated()
        await loadList(lastId)
        if (isCompactMobile) setMobilePane('detail')
        const dupHint = duplicateCount > 0 ? `（其中 ${String(duplicateCount)} 份与已有原件内容一致）` : ''
        props.toast(`已上传 ${String(uploadedCount)} 份原件${dupHint}`)
      }
    } catch (e) {
      props.toast('上传原件失败：' + (e instanceof Error ? e.message : String(e)))
    } finally {
      setUploading(false)
      setUploadProgressText('')
      if (fileInputRef.current != null) fileInputRef.current.value = ''
    }
  }

  const saveMetaPatch = async (
    id: string,
    patch: { title?: string; tags?: string[]; note?: string },
    successMsg?: string,
  ): Promise<void> => {
    try {
      const j = await apiPost<{ ok?: boolean; item?: OriginalItemMeta; error?: string }>(
        API + '/originals/update',
        { id, ...patch },
      )
      if (j.ok !== true || j.item == null) {
        props.toast(String(j.error ?? '更新原件信息失败'))
        return
      }
      const updated = j.item
      setItems((prev) => prev.map((x) => (x.id === updated.id ? updated : x)))
      if (patch.tags !== undefined) {
        await loadList(updated.id)
      }
      if (successMsg) props.toast(successMsg)
    } catch (e) {
      props.toast('保存失败：' + (e instanceof Error ? e.message : String(e)))
    }
  }

  const commitTitleRename = async (): Promise<void> => {
    setRenamingTitle(false)
    if (activeItem == null) return
    const next = titleDraft.trim()
    if (next === '' || next === activeItem.title) {
      setTitleDraft(activeItem.title)
      return
    }
    await saveMetaPatch(activeItem.id, { title: next }, '已更新原件标题')
  }

  const commitNoteEdit = async (): Promise<void> => {
    setEditingNote(false)
    if (activeItem == null) return
    const next = noteDraft.trim()
    if (next === activeItem.note.trim()) return
    await saveMetaPatch(activeItem.id, { note: next }, next === '' ? '已清空原件备注' : '已保存原件备注')
  }

  const handleConvertToKnowledge = async (): Promise<void> => {
    if (activeItem == null || converting) return
    setConverting(true)
    try {
      const j = await apiPost<{
        ok?: boolean
        kbItem?: { meta: { id: string; title: string } }
        original?: OriginalItemMeta
        error?: string
      }>(API + '/originals/to-knowledge', { id: activeItem.id })
      if (j.ok !== true || j.kbItem == null) {
        props.toast(String(j.error ?? '转入知识库失败'))
        return
      }
      broadcastAssetsMutated()
      await loadList(activeItem.id)
      props.onConvertedToKnowledge?.(j.kbItem.meta.id)
      props.toast(`已转入全局知识库：「${j.kbItem.meta.title}」`)
    } catch (e) {
      props.toast('转入知识库失败：' + (e instanceof Error ? e.message : String(e)))
    } finally {
      setConverting(false)
    }
  }

  const handleDeleteCurrent = async (): Promise<void> => {
    if (activeItem == null || deleting) return
    setDeleting(true)
    try {
      const victim = activeItem
      const j = await apiPost<{ ok?: boolean; error?: string }>(API + '/originals/delete', { id: victim.id })
      if (j.ok !== true) {
        props.toast(String(j.error ?? '删除原件失败'))
        return
      }
      setConfirmDel(false)
      broadcastAssetsMutated()
      const nextList = await loadList('')
      if (isCompactMobile && nextList.length === 0) setMobilePane('list')
      props.toast(`已删除原件「${victim.title}」`)
    } catch (e) {
      props.toast('删除原件失败：' + (e instanceof Error ? e.message : String(e)))
    } finally {
      setDeleting(false)
    }
  }

  const copyPreviewText = async (): Promise<void> => {
    const txt = preview?.text ?? ''
    if (txt === '') return
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(txt)
        props.toast('已复制原件文本内容')
        return
      }
    } catch { /* fallback */ }
    props.toast('当前环境不支持自动剪贴板，请手动选中复制')
  }

  const openOriginalWithSystem = async (mode: 'preview' | 'share'): Promise<void> => {
    if (activeItem == null || openingSystem) return
    const hasDirectShare = hasDshmDirectFileShareBridge()
    const hasPreview = hasDshmFilePreviewBridge()
    const clientBridge = mode === 'share' ? (hasDirectShare || hasPreview) : hasPreview
    if (openCoolTimerRef.current != null) {
      clearTimeout(openCoolTimerRef.current)
      openCoolTimerRef.current = null
    }
    const startedAt = Date.now()
    setOpeningSystem(true)
    if (!clientBridge) {
      props.toast('正在调用系统程序打开…')
    }
    let keepCooldown = false
    try {
      const j = await apiPost<{
        ok?: boolean
        via?: string
        path?: string
        published?: boolean
        error?: string
      }>(API + '/originals/open-file', {
        id: activeItem.id,
        ...(clientBridge ? { clientBridge: true } : {}),
        ...(mode === 'share' ? { share: true } : {}),
      })
      if (j.ok !== true) {
        props.toast(String(j.error ?? (mode === 'share' ? '系统预览/分享失败' : '打开原件失败')))
        return
      }
      if (j.via === 'dshm-bridge' && typeof j.path === 'string' && j.path !== '') {
        const r = mode === 'share' ? invokeDshmFileShare(j.path) : invokeDshmFilePreview(j.path)
        if (!r.ok) {
          props.toast(r.error)
          return
        }
        keepCooldown = true
        if (mode === 'share') {
          props.toast(r.direct === true ? '已调起系统分享' : DSHM_SHARE_SUCCESS_TOAST)
        } else {
          props.toast('已调起系统文档预览')
        }
        return
      }
      keepCooldown = true
    } catch (e) {
      props.toast('打开失败：' + (e instanceof Error ? e.message : String(e)))
    } finally {
      if (keepCooldown) {
        const remain = Math.max(0, 1500 - (Date.now() - startedAt))
        if (remain > 0) {
          openCoolTimerRef.current = setTimeout(() => {
            setOpeningSystem(false)
            openCoolTimerRef.current = null
          }, remain)
        } else {
          setOpeningSystem(false)
        }
      } else {
        setOpeningSystem(false)
      }
    }
  }

  const onDragEnter = (e: { preventDefault(): void; dataTransfer?: { types?: readonly string[] } }): void => {
    if (e.dataTransfer?.types && !Array.from(e.dataTransfer.types).includes('Files')) return
    e.preventDefault()
    dragDepthRef.current += 1
    setDragOver(true)
  }

  const onDragOver = (e: { preventDefault(): void }): void => {
    e.preventDefault()
  }

  const onDragLeave = (e: { preventDefault(): void }): void => {
    e.preventDefault()
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1)
    if (dragDepthRef.current === 0) setDragOver(false)
  }

  const onDrop = (e: { preventDefault(): void; dataTransfer?: { files?: FileList } }): void => {
    e.preventDefault()
    dragDepthRef.current = 0
    setDragOver(false)
    if (e.dataTransfer?.files && e.dataTransfer.files.length > 0) {
      void uploadFiles(e.dataTransfer.files)
    }
  }

  const downloadUrl = activeItem != null
    ? `${API}/originals/file?id=${encodeURIComponent(activeItem.id)}&download=1`
    : ''
  const inlineUrl = activeItem != null
    ? `${API}/originals/file?id=${encodeURIComponent(activeItem.id)}`
    : ''
  const convertible = activeItem != null && canConvertOriginalToKb(activeItem.ext)
  const origFileStem = activeItem != null ? activeItem.fileName.replace(/\.[^./\\]+$/, '').trim() : ''
  const origMetaBrief = activeItem != null
    ? (origFileStem !== '' && origFileStem !== activeItem.title.trim()
      ? `${activeItem.fileName} · ${formatOriginalBytes(activeItem.bytes)} · ${fmtLocalFull(activeItem.updatedAt)}`
      : `${formatOriginalBytes(activeItem.bytes)} · ${fmtLocalFull(activeItem.updatedAt)}`)
    : ''
  const hasDirectShare = hasDshmDirectFileShareBridge()
  const hasPreviewBridge = hasDshmFilePreviewBridge()
  const hasAnyBridge = hasPreviewBridge || hasDirectShare
  const isMobileShareEnv = isMobileOrTabletShareEnv()
  const hasNote = activeItem != null && activeItem.note.trim() !== ''
  const mobileNoteInScroll = inMobileDetail && hasNote && !editingNote
    && preview != null && preview.kind !== 'pdf' && preview.kind !== 'spreadsheet'

  const renderMobileInlineNote = (extraClass = ''): unknown => {
    if (!mobileNoteInScroll || activeItem == null) return null
    return h('div', { className: 'sw-orig-note-inline' + (extraClass !== '' ? ' ' + extraClass : '') },
      h('span', { className: 'sw-orig-note-lbl' }, '备注'),
      h('span', { className: 'sw-orig-note-inline-txt' }, activeItem.note),
      h('button', {
        type: 'button',
        className: 'sw-mini',
        onClick: () => { setNoteDraft(activeItem.note); setEditingNote(true) },
      }, '编辑'),
    )
  }

  const renderPreviewArea = (): unknown => {
    if (activeItem == null) {
      return h('div', { className: 'sw-nlm-empty' }, '从左侧选择一份原件即可在线预览，或将本地文件直接拖入本窗口批量上传')
    }
    if (previewLoading) {
      return h('div', { className: 'sw-nlm-empty' }, '正在加载原件预览…')
    }
    if (previewErr !== '') {
      return h('div', { className: 'sw-orig-prev-wrap' },
        h('div', { className: 'sw-err', role: 'alert' }, previewErr),
      )
    }
    if (preview == null) return null

    if (preview.kind === 'image') {
      const imgUrl = preview.previewImageUrl || preview.fileUrl
      return h('div', { className: 'sw-orig-prev-wrap' },
        renderMobileInlineNote(),
        h('div', { className: 'sw-orig-img-box' },
          h('div', { className: 'sw-orig-prev-bar' },
            h('span', null, '点击图片可全屏缩放查看原图'),
            h('div', { className: 'sw-edseg' },
              h('button', {
                type: 'button',
                className: 'sw-edseg-b' + (imgBg === 'checker' ? ' on' : ''),
                onClick: () => setImgBg('checker'),
              }, '棋盘格底'),
              h('button', {
                type: 'button',
                className: 'sw-edseg-b' + (imgBg === 'white' ? ' on' : ''),
                onClick: () => setImgBg('white'),
              }, '纯白底'),
            ),
          ),
          h('div', {
            className: 'sw-orig-img-stage ' + (imgBg === 'white' ? 'is-white' : 'is-checker'),
            title: '点击放大查看',
            onClick: () => setZoomSrc(imgUrl),
          },
            h('img', { src: imgUrl, alt: activeItem.title }),
          ),
        ),
      )
    }

    if (preview.kind === 'pdf') {
      return h('div', { className: 'sw-orig-prev-wrap' },
        h('div', { className: 'sw-orig-pdf-wrap' },
          h('div', { className: 'sw-orig-prev-bar' },
            h('span', null, '如浏览器内无法直接显示 PDF，可点右侧新标签打开或下载原件查看'),
            h('a', {
              className: 'sw-mini',
              href: inlineUrl,
              target: '_blank',
              rel: 'noopener',
            }, '新标签打开 ↗'),
          ),
          h('iframe', {
            className: 'sw-orig-pdf-frame',
            src: preview.fileUrl,
            title: activeItem.title,
          }),
        ),
      )
    }

    if (preview.kind === 'spreadsheet') {
      return h('div', { className: 'sw-orig-prev-wrap sw-orig-sheet-wrap' },
        h(SpreadsheetPreview, {
          sheets: preview.sheets ?? [],
          fileName: activeItem.fileName,
          downloadUrl,
        }),
      )
    }

    if (preview.kind === 'markdown') {
      const truncFootEl = preview.truncated === true
        ? h('div', { className: 'sw-orig-trunc-foot' },
          hasAnyBridge
            ? '— 已展示前段内容，点击顶部「预览 / 分享」查看完整版 —'
            : '— 已展示前段内容，点击顶部「打开」或「下载」查看完整版 —',
        )
        : null
      return h('div', { className: 'sw-orig-prev-wrap sw-orig-paper-canvas', ref: mdPaperCanvasRef },
        renderMobileInlineNote('sw-orig-paper-trunc'),
        isCompactMobile
          ? h('div', { className: 'sw-orig-paper-card sw-orig-md-paper' },
            h(ArtPreview, {
              text: preview.markdown ?? '',
              dir: '',
              docFormat,
              onPreview: (src) => setZoomSrc(src),
            }),
            truncFootEl,
          )
          : h('div', {
            className: 'sw-be-sheets standalone',
            style: paperZoom !== 1 ? { zoom: paperZoom } : undefined,
          },
            h('div', {
              className: a4PaperClassName('sw-be-sheet', {
                paperSize: docFormat?.page?.size === 'A3' ? 'A3' : 'A4',
                landscape: docFormat?.page?.orientation === 'landscape',
              }),
              style: padStyle,
            },
              h(ArtPreview, {
                text: preview.markdown ?? '',
                dir: '',
                docFormat,
                density: 'paper',
                onPreview: (src) => setZoomSrc(src),
              }),
              truncFootEl,
            ),
          ),
      )
    }

    if (preview.kind === 'text') {
      return h('div', { className: 'sw-orig-prev-wrap' },
        renderMobileInlineNote(),
        h('div', { className: 'sw-orig-text-wrap' },
          h('div', { className: 'sw-orig-prev-bar' },
            h('span', null, `${activeItem.fileName} · ${formatOriginalBytes(activeItem.bytes)}`),
            h('button', {
              type: 'button',
              className: 'sw-mini',
              onClick: () => { void copyPreviewText() },
            }, '复制文本'),
          ),
          h('div', { className: 'sw-orig-text-box' },
            h('pre', { className: 'sw-orig-text-pre' }, preview.text ?? ''),
            preview.truncated === true
              ? h('div', { className: 'sw-orig-trunc-foot' },
                hasAnyBridge
                  ? '— 已展示前段内容，点击顶部「预览 / 分享」查看完整版 —'
                  : '— 已展示前段内容，点击顶部「打开」或「下载」查看完整版 —',
              )
              : null,
          ),
        ),
      )
    }

    const badge = originalKindBadgeMeta(activeItem.kind)
    return h('div', { className: 'sw-orig-prev-wrap' },
      renderMobileInlineNote(),
      h('div', { className: 'sw-orig-unsup-card' },
        h('span', { className: 'sw-orig-badge ' + badge.cls }, badge.label),
        h('div', { className: 'sw-orig-unsup-title' }, activeItem.fileName),
        h('div', { className: 'sw-orig-unsup-meta' }, `${originalKindLabel(activeItem.kind)} · ${formatOriginalBytes(activeItem.bytes)}`),
        h('div', { className: 'sw-orig-unsup-tip' }, preview.note || '该原件格式暂不支持在线正文预览，请下载原件查看完整内容。'),
        h('div', { className: 'sw-orig-unsup-acts' },
          hasAnyBridge
            ? h('button', {
              type: 'button',
              className: 'sw-btn pri',
              disabled: openingSystem,
              onClick: () => { void openOriginalWithSystem('share') },
            }, openingSystem ? '正在打开…' : '系统预览 / 分享')
            : (!isMobileShareEnv
              ? h('button', {
                type: 'button',
                className: 'sw-btn pri',
                disabled: openingSystem,
                onClick: () => { void openOriginalWithSystem('preview') },
              }, openingSystem ? '正在打开…' : '用本机程序打开')
              : null),
          h('a', {
            className: hasAnyBridge || !isMobileShareEnv ? 'sw-btn' : 'sw-btn pri',
            href: downloadUrl,
            download: activeItem.fileName,
          }, '下载原件查看'),
        ),
      ),
    )
  }

  return h('div', null,
    h(Sheet, {
      title: inMobileDetail ? (viewMode === 'exports' ? '成稿详情' : '原件详情') : '全局原件管理',
      headLeft: inMobileDetail
        ? h('button', {
          type: 'button',
          className: 'sw-mini sw-orig-mob-back',
          'data-sw-no-swipe-back': '1',
          onClick: () => setMobilePane('list'),
        }, viewMode === 'exports' ? '‹ 成稿列表' : '‹ 原件列表')
        : h('div', {
          className: 'sw-nlm-vseg sw-orig-viewseg',
          role: 'tablist',
          'aria-label': '全局原件管理视图切换',
          'data-sw-no-swipe-back': '1',
        },
          h('button', {
            type: 'button',
            role: 'tab',
            'aria-selected': viewMode === 'originals',
            className: viewMode === 'originals' ? 'on' : '',
            onClick: () => { setViewMode('originals'); setMobilePane('list') },
          }, `上传原件 (${String(items.length)})`),
          h('button', {
            type: 'button',
            role: 'tab',
            'aria-selected': viewMode === 'exports',
            className: viewMode === 'exports' ? 'on' : '',
            onClick: () => { setViewMode('exports'); setMobilePane('list') },
          }, `项目成稿 (${String(exportItems.length)})`),
        ),
      wide: true,
      className: 'sw-nlm-sheet sw-orig-sheet'
        + (isFullscreen ? ' is-fullscreen' : '')
        + (inMobileDetail ? ' is-mob-detail' : ''),
      wrapClassName: 'sw-mgr-fullwrap'
        + (props.overSheet === true ? ' sw-asm-over' : '')
        + (isFullscreen ? ' is-fullscreen' : ''),
      onClose: props.onClose,
      onEscape: () => {
        if (zoomSrc !== '' || tagMgrOpen) return
        if (renamingTitle) { setRenamingTitle(false); return }
        if (editingNote) { setEditingNote(false); return }
        if (isFullscreen) { setFullscreen(false); return }
        props.onClose()
      },
      headAction: h('div', { className: 'sw-nlm-hacts sw-kb-headacts' },
        inMobileDetail
          ? null
          : (viewMode === 'originals'
            ? h('div', { className: 'sw-kb-headtools', 'data-sw-no-swipe-back': '1' },
              h('input', {
                ref: fileInputRef,
                type: 'file',
                multiple: true,
                style: { display: 'none' },
                onChange: (e: { target: { files: FileList | null } }) => { void uploadFiles(e.target.files) },
              }),
              h('button', {
                type: 'button',
                className: 'sw-btn',
                onClick: () => setTagMgrOpen(true),
              }, '标签管理'),
              h('button', {
                type: 'button',
                className: 'sw-btn pri',
                disabled: uploading,
                title: '上传任意原件（PDF、资质扫描件、Word/Excel/PPT、高清架构图/SVG/EMF 等，单文件上限 50MB）',
                onClick: () => fileInputRef.current?.click(),
              }, uploading ? (uploadProgressText || '上传中…') : '+ 上传原件'),
            )
            : h('div', { className: 'sw-kb-headtools is-single', 'data-sw-no-swipe-back': '1' },
              h('button', {
                type: 'button',
                className: 'sw-btn',
                disabled: exportsLoading,
                title: '重新扫描所有项目的导出成稿',
                onClick: () => { void loadExports() },
              }, isCompactMobile
                ? (exportsLoading ? '刷新…' : '刷新')
                : (exportsLoading ? '刷新中…' : '刷新列表')),
            )),
        h(InfoHelpButton, {
          title: viewMode === 'exports' ? '项目成稿聚合视图说明' : '全局原件管理说明',
          align: 'right',
          items: viewMode === 'exports'
            ? [
              { label: '跨项目只读聚合', value: '实时汇总所有已知项目的方案合稿（成果/）与配套材料成品（成果/配套材料/），零文件复制、零额外云同步流量。' },
              { label: '归档到原件库', value: '可将任意项目成稿一键归档复制至全局原件库，便于跨项目节点挂载或工作台助手引用。' },
              { label: '安全删除旧稿', value: '删除操作仅清理对应项目成果目录下的单个导出成品，不影响项目正文源码与历史版本。' },
            ]
            : [
              { label: '与知识库的分工', value: '原件管理按原始二进制字节无损留存 PDF 红头文件、资质扫描件、高清拓扑图、Excel/PPT 原件等；全局知识库则承载可编辑纸面与 AI 改写知识。' },
              { label: '格式与上限', value: '支持拖拽或点击批量上传各类文档、表格、图片与矢量图（单文件上限 50MB，自动拦截可执行危险后缀）。' },
              { label: '一键转入知识库与云同步', value: '对 Word / PDF / Excel / CSV / 文本原件可一键解析转入全局知识库并保留双向溯源；全部原件自动随 OneDrive 资产库双向云同步。' },
            ],
        }),
        !isCompactMobile
          ? h('button', {
            type: 'button',
            className: 'sw-imp-fsbtn' + (isFullscreen ? ' on' : ''),
            title: isFullscreen ? '退出全屏' : '全屏展开',
            'aria-label': isFullscreen ? '退出全屏' : '全屏展开',
            'aria-pressed': isFullscreen,
            onClick: () => setFullscreen((v) => !v),
          },
            isFullscreen
              ? h('svg', { width: 15, height: 15, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.5 },
                h('path', { d: 'M6 2.5v3.5H2.5M10 2.5v3.5h3.5M6 13.5V10H2.5M10 13.5V10h3.5' }))
              : h('svg', { width: 15, height: 15, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.5 },
                h('path', { d: 'M2.5 6V2.5H6M13.5 6V2.5H10M2.5 10v3.5H6M13.5 10v3.5H10' })),
          )
          : null,
      ),
    },
      viewMode === 'exports'
        ? h(OriginalsExportsView, {
          items: exportItems,
          projects: exportProjects,
          loading: exportsLoading,
          err: exportsErr,
          isCompactMobile,
          mobilePane,
          onMobilePaneChange: setMobilePane,
          toast: props.toast,
          onReloadExports: loadExports,
          onArchivedToOriginals: (archivedItem) => {
            broadcastAssetsMutated()
            void loadList(archivedItem.id)
          },
          onPreviewImage: (src) => setZoomSrc(src),
        })
        : h('div', {
          className: 'sw-nlm',
          onDragEnter,
          onDragOver,
          onDragLeave,
          onDrop,
        },
        dragOver
          ? h('div', { className: 'sw-orig-dropmask' },
            h('div', { className: 'sw-orig-dropmask-box' }, '松手即可批量上传原件（单文件上限 50MB）'),
          )
          : null,
        listErr !== '' ? h('div', { className: 'sw-err', style: { margin: '8px 14px' } }, listErr) : null,

        h('div', { className: 'sw-nlm-body' + (isCompactMobile ? ' sw-mob-single' : '') },
          (!isCompactMobile || mobilePane === 'list')
            ? h('div', { className: 'sw-nlm-left' },
              h('div', { className: 'sw-orig-ltop' },
                h('div', { className: 'sw-orig-search-box' },
                  h('svg', {
                    className: 'sw-orig-search-ico',
                    width: 14,
                    height: 14,
                    viewBox: '0 0 16 16',
                    fill: 'none',
                    stroke: 'currentColor',
                    strokeWidth: 1.6,
                    strokeLinecap: 'round',
                    strokeLinejoin: 'round',
                    'aria-hidden': 'true',
                  },
                    h('circle', { cx: 7, cy: 7, r: 4.75 }),
                    h('path', { d: 'M10.6 10.6L14 14' }),
                  ),
                  h('input', {
                    className: 'sw-orig-search-in',
                    value: q,
                    placeholder: '搜索标题、文件名或标签…',
                    'aria-label': '搜索原件',
                    onChange: (e: { target: { value: string } }) => setQ(e.target.value),
                  }),
                  q !== ''
                    ? h('button', {
                      type: 'button',
                      className: 'sw-orig-search-clr',
                      title: '清空搜索',
                      'aria-label': '清空搜索',
                      onClick: () => setQ(''),
                    }, '×')
                    : null,
                ),
                h(HScrollBar, {
                  className: 'sw-orig-kinds-hs',
                  innerClassName: 'sw-orig-kinds-in',
                  size: 'none',
                  fadeBg: 'var(--sw-card, #ffffff)',
                  role: 'tablist',
                  'aria-label': '按文件类型筛选',
                },
                  ...ORIGINAL_KIND_FILTER_OPTIONS.map((opt) => h('button', {
                    key: 'ok-' + opt.key,
                    type: 'button',
                    role: 'tab',
                    'aria-selected': kindFilter === opt.key,
                    className: 'sw-orig-kind-pill' + (kindFilter === opt.key ? ' on' : ''),
                    onClick: () => setKindFilter(opt.key),
                  }, opt.label)),
                ),
                allTags.length > 0
                  ? h(HScrollBar, {
                    className: 'sw-orig-kinds-hs sw-orig-tags-hs',
                    innerClassName: 'sw-orig-kinds-in',
                    size: 'none',
                    fadeBg: 'var(--sw-card, #ffffff)',
                    role: 'tablist',
                    'aria-label': '按标签筛选',
                  },
                    h('button', {
                      type: 'button',
                      role: 'tab',
                      'aria-selected': tagFilter === '',
                      className: 'sw-orig-tag-pill' + (tagFilter === '' ? ' on' : ''),
                      onClick: () => setTagFilter(''),
                    }, h('span', { className: 'sw-orig-tag-pill-t' }, '全部标签')),
                    ...allTags.map((tg) => h('button', {
                      key: 'otg-' + tg.name,
                      type: 'button',
                      role: 'tab',
                      'aria-selected': tagFilter === tg.name,
                      className: 'sw-orig-tag-pill' + (tagFilter === tg.name ? ' on' : ''),
                      onClick: () => setTagFilter(tagFilter === tg.name ? '' : tg.name),
                    },
                      h('span', { className: 'sw-orig-tag-pill-t' }, tg.name),
                      h('span', { className: 'sw-orig-tag-pill-c' }, String(tg.count)),
                    )),
                  )
                  : null,
              ),
              h('div', { className: 'sw-nlm-list' },
                loading
                  ? h('div', { className: 'sw-dim', style: { padding: '24px', textAlign: 'center' } }, '正在读取原件库…')
                  : filteredItems.length === 0
                    ? h('div', { className: 'sw-dim', style: { padding: '24px 14px', textAlign: 'center', lineHeight: 1.6 } },
                      items.length === 0
                        ? '原件库为空。点击右上角「+ 上传原件」或直接拖入文件即可归档。'
                        : '暂无匹配筛选条件的原件',
                    )
                    : filteredItems.map((it) => {
                      const badge = originalKindBadgeMeta(it.kind)
                      return h('button', {
                        key: it.id,
                        type: 'button',
                        className: 'sw-nlm-row sw-orig-row' + (activeId === it.id ? ' on' : ''),
                        onClick: () => {
                          setActiveId(it.id)
                          if (isCompactMobile) setMobilePane('detail')
                        },
                      },
                        h('span', { className: 'sw-orig-badge ' + badge.cls }, badge.label),
                        h('span', { className: 'sw-orig-row-body' },
                          h('span', { className: 'sw-orig-row-top' },
                            h('span', { className: 'sw-orig-row-title', title: it.title }, it.title),
                            it.convertedKbId ? h('span', { className: 'sw-orig-kb-badge' }, '已入知识库') : null,
                          ),
                          h('span', { className: 'sw-orig-row-sub' },
                            h('span', { className: 'sw-orig-row-fname', title: it.fileName }, it.fileName),
                            h('span', null, formatOriginalBytes(it.bytes)),
                            ...(it.tags ?? []).slice(0, 2).map((tg) => h('span', { key: it.id + ':' + tg, className: 'sw-nlm-tag' }, tg)),
                          ),
                        ),
                      )
                    }),
              ),
            )
            : null,

          (!isCompactMobile || mobilePane === 'detail')
            ? h('div', { className: 'sw-nlm-edit' },
              activeItem != null
                ? [
                  h('div', { key: 'sticky', className: 'sw-nlm-sticky sw-orig-sticky' },
                    h('div', { className: 'sw-nlm-sticky-l' },
                      h('div', { className: 'sw-orig-title-line' },
                        h('span', { className: 'sw-orig-badge ' + originalKindBadgeMeta(activeItem.kind).cls }, originalKindBadgeMeta(activeItem.kind).label),
                        renamingTitle
                          ? h('input', {
                            className: 'sw-input sw-orig-title-in',
                            value: titleDraft,
                            autoFocus: true,
                            onChange: (e: { target: { value: string } }) => setTitleDraft(e.target.value),
                            onBlur: () => { void commitTitleRename() },
                            onKeyDown: (e: { key: string }) => {
                              if (e.key === 'Enter') void commitTitleRename()
                              if (e.key === 'Escape') { setRenamingTitle(false); setTitleDraft(activeItem.title) }
                            },
                          })
                          : h('button', {
                            type: 'button',
                            className: 'sw-orig-title-btn',
                            title: `${activeItem.fileName}（点击重命名原件标题）`,
                            onClick: () => { setTitleDraft(activeItem.title); setRenamingTitle(true) },
                          }, h('span', { className: 'sw-orig-title-clamp' }, activeItem.title)),
                      ),
                      h('div', { className: 'sw-orig-tags-meta' },
                        ...(activeItem.tags ?? []).map((tg) => h('button', {
                          key: 'det-tg-' + tg,
                          type: 'button',
                          className: 'sw-nlm-tag sw-orig-tag-btn',
                          title: '点击管理当前原件标签',
                          onClick: () => setTagMgrOpen(true),
                        }, tg)),
                        (activeItem.tags ?? []).length === 0
                          ? h('button', {
                            type: 'button',
                            className: 'sw-nlm-belong sw-orig-tag-btn',
                            title: '点击为当前原件添加标签',
                            onClick: () => setTagMgrOpen(true),
                          }, '+ 标签')
                          : null,
                        activeItem.convertedKbId
                          ? h('span', {
                            className: 'sw-orig-kb-badge',
                            title: activeItem.convertedKbTitle ? '知识库条目：' + activeItem.convertedKbTitle : '已转入全局知识库',
                          }, '已入知识库')
                          : null,
                        h('span', {
                          className: 'sw-orig-meta-txt',
                          title: `${activeItem.fileName} · ${originalKindLabel(activeItem.kind)} · ${formatOriginalBytes(activeItem.bytes)} · 更新于 ${fmtLocalFull(activeItem.updatedAt)}`,
                        }, origMetaBrief),
                        !hasNote && !editingNote
                          ? h('button', {
                            type: 'button',
                            className: 'sw-orig-note-add-btn',
                            title: '为当前原件添加备注（可记录文号、资质有效期或用途说明）',
                            onClick: () => { setNoteDraft(activeItem.note); setEditingNote(true) },
                          }, '+ 备注')
                          : (inMobileDetail && hasNote && !editingNote && !mobileNoteInScroll
                            ? h('button', {
                              type: 'button',
                              className: 'sw-orig-note-add-btn is-has-note',
                              title: activeItem.note,
                              onClick: () => { setNoteDraft(activeItem.note); setEditingNote(true) },
                            }, '备注')
                            : null),
                      ),
                    ),
                    h('div', { className: 'sw-orig-det-acts' },
                      !isCompactMobile && preview?.kind === 'markdown'
                        ? h(UnifiedPaperZoomBar, {
                          zoom: paperZoom,
                          onChangeZoom: (next) => setPaperZoom(clampPaperZoom(next)),
                          ariaLabel: '纸面缩放控制',
                          selectAriaLabel: '纸面缩放比例',
                        })
                        : null,
                      hasDirectShare && hasPreviewBridge
                        ? [
                          h('button', {
                            key: 'orig-sys-share',
                            type: 'button',
                            className: 'sw-btn pri',
                            disabled: openingSystem,
                            title: '通过系统分享面板转发该原件',
                            onClick: () => { void openOriginalWithSystem('share') },
                          }, '分享'),
                          h('button', {
                            key: 'orig-sys-preview',
                            type: 'button',
                            className: 'sw-btn',
                            disabled: openingSystem,
                            title: '使用系统文档预览打开完整原件',
                            onClick: () => { void openOriginalWithSystem('preview') },
                          }, openingSystem ? '打开中…' : '系统预览'),
                        ]
                        : (hasAnyBridge
                          ? h('button', {
                            type: 'button',
                            className: 'sw-btn pri',
                            disabled: openingSystem,
                            title: '使用系统文档预览查看完整版，并可在预览窗左下角直接分享',
                            onClick: () => { void openOriginalWithSystem('share') },
                          }, openingSystem ? '打开中…' : '预览 / 分享')
                          : (!isMobileShareEnv
                            ? h('button', {
                              type: 'button',
                              className: 'sw-btn',
                              disabled: openingSystem,
                              title: '使用本机默认程序打开原件',
                              onClick: () => { void openOriginalWithSystem('preview') },
                            }, openingSystem ? '打开中…' : '打开')
                            : null)),
                      h('a', {
                        className: 'sw-btn',
                        href: downloadUrl,
                        download: activeItem.fileName,
                      }, isCompactMobile ? '下载' : '下载原件'),
                      convertible
                        ? h('button', {
                          type: 'button',
                          className: 'sw-btn',
                          disabled: converting,
                          title: '解析原件正文与表格并生成全局知识库条目，同时保留原件附件与双向溯源',
                          onClick: () => { void handleConvertToKnowledge() },
                        }, converting ? '转入中…' : (isCompactMobile ? '转知识库' : (activeItem.convertedKbId ? '再次转入知识库' : '转入知识库')))
                        : null,
                      confirmDel
                        ? h('span', { className: 'sw-inline-confirm' },
                          h('button', {
                            type: 'button',
                            className: 'sw-mini danger',
                            disabled: deleting,
                            onClick: () => { void handleDeleteCurrent() },
                          }, deleting ? '删除中…' : '确认'),
                          h('button', {
                            type: 'button',
                            className: 'sw-mini',
                            disabled: deleting,
                            onClick: () => setConfirmDel(false),
                          }, '取消'),
                        )
                        : h('button', {
                          type: 'button',
                          className: 'sw-btn',
                          disabled: deleting,
                          onClick: () => setConfirmDel(true),
                        }, '删除'),
                    ),
                  ),

                  (!inMobileDetail || editingNote) && (hasNote || editingNote)
                    ? h('div', { key: 'notebar', className: 'sw-orig-note-bar' },
                      h('span', { className: 'sw-orig-note-lbl' }, '备注说明'),
                      editingNote
                        ? [
                          h('input', {
                            key: 'note-in',
                            className: 'sw-input sw-orig-note-in',
                            value: noteDraft,
                            autoFocus: true,
                            placeholder: '记录文件来源文号、资质有效期或使用说明…',
                            onChange: (e: { target: { value: string } }) => setNoteDraft(e.target.value),
                            onKeyDown: (e: { key: string }) => {
                              if (e.key === 'Enter') void commitNoteEdit()
                              if (e.key === 'Escape') { setEditingNote(false); setNoteDraft(activeItem.note) }
                            },
                          }),
                          h('button', {
                            key: 'note-ok',
                            type: 'button',
                            className: 'sw-mini pri',
                            onClick: () => { void commitNoteEdit() },
                          }, '保存'),
                          h('button', {
                            key: 'note-cancel',
                            type: 'button',
                            className: 'sw-mini',
                            onClick: () => { setEditingNote(false); setNoteDraft(activeItem.note) },
                          }, '取消'),
                        ]
                        : [
                          h('span', {
                            key: 'note-txt',
                            className: 'sw-orig-note-txt',
                            title: activeItem.note,
                          }, activeItem.note),
                          h('button', {
                            key: 'note-edit',
                            type: 'button',
                            className: 'sw-mini',
                            onClick: () => { setNoteDraft(activeItem.note); setEditingNote(true) },
                          }, '编辑备注'),
                        ],
                    )
                    : null,
                ]
                : null,

              renderPreviewArea(),
            )
            : null,
        ),
      ),
    ),

    h(ImageLightbox, { src: zoomSrc, alt: viewMode === 'exports' ? undefined : activeItem?.title, onClose: () => setZoomSrc('') }),

    tagMgrOpen
      ? h(OriginalTagManagerModal, {
        items,
        presetTags,
        currentItem: activeItem,
        onUpdateCurrentTags: async (next) => {
          if (activeItem == null) return
          await saveMetaPatch(activeItem.id, { tags: next })
        },
        onReload: async (opts) => {
          if (opts?.deletedTag && tagFilter === opts.deletedTag) setTagFilter('')
          else if (opts?.renamedFrom && opts.renamedTo && tagFilter === opts.renamedFrom) setTagFilter(opts.renamedTo)
          await loadList(activeId)
        },
        onClose: () => setTagMgrOpen(false),
        toast: props.toast,
      })
      : null,
  )
}
