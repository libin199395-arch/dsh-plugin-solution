/**
 * 全局原件管理（Global Originals Archive）全端工作台组件：
 *  - 与「全局知识库」设计语言完全统一：左栏检索/类型快筛/标签快筛/原件列表 + 右栏吸顶详情头/备注/多格式在线预览；
 *  - 支持拖拽批量上传（50MB 上限与危险后缀前置拦截）、二合一标签与快捷分类管理、一键转入知识库并双向溯源；
 *  - 全端适配：桌面可全屏、平板 248px 窄左栏、手机竖屏与横屏矮屏 100dvh 列表↔详情切页 + 滑屏返回 + 底部 84px 安全留白。
 */
import { createElement as h, useEffect, useMemo, useRef, useState } from 'react'
import type { OriginalExportsListResponse, OriginalItemMeta, OriginalListResponse, OriginalPreviewResponse, ProjectExportedFileItem } from '../api.js'
import { UnifiedPaperZoomBar, clampPaperZoom, usePaperWheelZoom } from './unified-doc-shell.js'
import { UnifiedPaperDocumentPreview, useEffectiveDocFormat } from './unified-paper-preview.js'
import { FloatingHoverPill, SplitModalAzRail, SplitModalFrame, SplitModalSearchInput, SplitModalWinControls, SplitRowMoreMenu, groupItemsByInitial } from './split-modal-shell.js'
import { UiBadge, UiButton, UiEmptyState, UiFilterPills, UiSegmented } from './ui-primitives.js'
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
import { MOBILE_BACK_PRIORITY, useMobileBackHandler } from './mobile-back-nav.js'
import { CompactTagsRow, compareTextByPinyin } from './node-manager-dialogs.js'
import { AutoScrollText } from './auto-scroll-text.js'
import { OriginalsExportsView } from './originals-exports-view.js'
import { OriginalCoverDocPreview, OriginalSlideDeckPreview } from './original-rich-preview.js'
import { OriginalPdfPreview } from './originals-pdf-preview.js'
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

let selfOriginalsBroadcastDepth = 0

function broadcastAssetsMutated(): void {
  if (typeof window !== 'undefined') {
    selfOriginalsBroadcastDepth += 1
    try { window.dispatchEvent(new CustomEvent(SW_LIBRARY_MUTATED_EVENT)) } catch { /* ignore */ } finally {
      selfOriginalsBroadcastDepth = Math.max(0, selfOriginalsBroadcastDepth - 1)
    }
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
      else props.toast(`已彻底移除标签「${clean}」（更新 ${String(j.affected ?? 0)} 份文件）`)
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
    title: props.currentItem != null ? '文件标签与分类管理' : '文件分类标签管理',
    wrapClassName: 'sw-asm-over',
    onClose: props.onClose,
    headAction: h(InfoHelpButton, {
      title: '文件标签与分类管理说明',
      align: 'right',
      items: [
        { label: '标签统计', value: `共 ${String(rows.length)} 个标签（含 ${String(props.presetTags.length)} 个快捷分类）` },
        ...(props.currentItem != null ? ['上半区可直接为当前选中文件增删或点选标签，改动立即保存。'] : []),
        '下半区可增删快捷分类、重命名合并或从全部文件中彻底移除标签。',
      ],
    }),
  },
    h('div', { className: 'sw-kb-tmgr-body' },
      err !== '' ? h('div', { className: 'sw-err', role: 'alert' }, err) : null,
      props.currentItem != null
        ? h('div', { className: 'sw-kb-tmgr-sec is-current' },
          h('div', { className: 'sw-kb-tmgr-sech' },
            h('span', { className: 'sw-kb-tmgr-sect' }, '当前文件'),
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
            'aria-label': '新增文件快捷分类',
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
          ? h('div', { className: 'sw-dim', style: { padding: '14px 0', textAlign: 'center' } }, '尚未设置任何文件标签或快捷分类')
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
                          `确定移除标签「${tag}」？（从 ${String(cnt)} 份文件${isPreset ? '及快捷分类' : ''}中移除，文件保留）`),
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
  initialOriginalId?: string
  onOpenKnowledge?: (kbId: string) => void
  onConvertedToKnowledge?: (kbId: string) => void
}): unknown {
  const isCompactMobile = useCompactOrigViewport()
  const initOrigId = (props.initialOriginalId ?? '').trim()
  const [viewMode, setViewMode] = useState<'originals' | 'exports'>('originals')
  const [fullscreen, setFullscreen] = useState<boolean>(() => {
    try { return typeof localStorage !== 'undefined' && localStorage.getItem('sw-orig-fullscreen') === '1' } catch { return false }
  })
  useEffect(() => {
    try { if (typeof localStorage !== 'undefined') localStorage.setItem('sw-orig-fullscreen', fullscreen ? '1' : '0') } catch { /* ignore */ }
  }, [fullscreen])
  const isFullscreen = !isCompactMobile && fullscreen
  const [mobilePane, setMobilePane] = useState<'list' | 'detail'>(() => (initOrigId !== '' && isCompactMobile ? 'detail' : 'list'))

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
  const [activeId, setActiveId] = useState(initOrigId)

  const [preview, setPreview] = useState<OriginalPreviewResponse | null>(null)
  const [previewLoading, setPreviewLoading] = useState(false)
  const [previewErr, setPreviewErr] = useState('')
  const [imgBg, setImgBg] = useState<'checker' | 'white'>('checker')
  const [zoomSrc, setZoomSrc] = useState('')
  const { docFormat, padStyle } = useEffectiveDocFormat('')
  const [paperZoom, setPaperZoom] = useState<number>(1)
  const mdPaperCanvasRef = useRef<HTMLDivElement | null>(null)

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
  const [detailMenuOpen, setDetailMenuOpen] = useState(false)
  const [confirmDel, setConfirmDel] = useState(false)
  const [rowMenuId, setRowMenuId] = useState('')
  const [rowDeleteConfirmId, setRowDeleteConfirmId] = useState('')
  const [activeLetter, setActiveLetter] = useState('')
  const [azHudLetter, setAzHudLetter] = useState('')
  const [deleting, setDeleting] = useState(false)
  const [openingSystem, setOpeningSystem] = useState(false)
  const [tagMgrOpen, setTagMgrOpen] = useState(false)
  const [dragOver, setDragOver] = useState(false)

  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const listRef = useRef<HTMLDivElement | null>(null)
  const azHudTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const openCoolTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const dragDepthRef = useRef(0)
  const inMobileDetail = isCompactMobile && mobilePane === 'detail'

  useEffect(() => () => {
    if (openCoolTimerRef.current != null) clearTimeout(openCoolTimerRef.current)
    if (azHudTimerRef.current != null) clearTimeout(azHudTimerRef.current)
  }, [])

  const prevViewModeRef = useRef<'originals' | 'exports'>(viewMode)
  useEffect(() => {
    if (prevViewModeRef.current === viewMode) return
    prevViewModeRef.current = viewMode
    setMobilePane('list')
    setRowMenuId('')
    setRowDeleteConfirmId('')
    setDetailMenuOpen(false)
    setConfirmDel(false)
  }, [viewMode])

  useEffect(() => {
    if (mobilePane === 'list') {
      setEditingNote(false)
      setRenamingTitle(false)
      setDetailMenuOpen(false)
      setConfirmDel(false)
    }
  }, [mobilePane])

  useMobileBackHandler(
    inMobileDetail,
    () => setMobilePane('list'),
    viewMode === 'exports' ? '返回项目成稿列表' : '返回文件列表',
    MOBILE_BACK_PRIORITY.MODAL_PANE,
  )

  const loadList = async (keepId?: string): Promise<OriginalItemMeta[]> => {
    setLoading(true)
    setListErr('')
    try {
      const j = await apiGet<OriginalListResponse & { error?: string }>(API + '/originals/list')
      if (j.ok !== true) {
        setListErr(String(j.error ?? '读取文件列表失败'))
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
    if (initOrigId !== '') {
      prevViewModeRef.current = 'originals'
      setViewMode('originals')
      setActiveId(initOrigId)
      if (isCompactMobile) setMobilePane('detail')
    }
    void loadList(initOrigId).then((nextItems) => {
      if (initOrigId !== '' && isCompactMobile) {
        setMobilePane(nextItems.some((x) => x.id === initOrigId) ? 'detail' : 'list')
      }
    })
    void loadExports()
  }, [initOrigId])

  const origLiveRef = useRef({ activeId: '', uploading: false, converting: false, deleting: false })
  origLiveRef.current = { activeId, uploading, converting, deleting }
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return
    const onMutated = (): void => {
      if (selfOriginalsBroadcastDepth > 0) return
      const cur = origLiveRef.current
      if (cur.uploading || cur.converting || cur.deleting) return
      void loadList(cur.activeId)
    }
    window.addEventListener(SW_LIBRARY_MUTATED_EVENT, onMutated)
    return () => window.removeEventListener(SW_LIBRARY_MUTATED_EVENT, onMutated)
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
        setPreviewErr(String(j.error ?? '加载文件预览失败'))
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

  const letterBuckets = useMemo(
    () => groupItemsByInitial(filteredItems, (it) => it.title || it.fileName),
    [filteredItems],
  )
  const availableLetterSet = useMemo(() => new Set(letterBuckets.map((b) => b.letter)), [letterBuckets])

  const jumpToLetter = (letter: string, showHud = false): void => {
    if (!availableLetterSet.has(letter)) return
    setActiveLetter(letter)
    if (showHud) {
      setAzHudLetter(letter)
      if (azHudTimerRef.current != null) clearTimeout(azHudTimerRef.current)
      azHudTimerRef.current = setTimeout(() => setAzHudLetter(''), 520)
    }
    const container = listRef.current
    if (container == null) return
    const sec = container.querySelector(`[data-orig-az="${letter}"]`) as HTMLElement | null
    if (sec != null) container.scrollTop = sec.offsetTop
  }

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
        const dupHint = duplicateCount > 0 ? `（其中 ${String(duplicateCount)} 份与已有文件内容一致）` : ''
        props.toast(`已上传 ${String(uploadedCount)} 份文件${dupHint}`)
      }
    } catch (e) {
      props.toast('上传文件失败：' + (e instanceof Error ? e.message : String(e)))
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
        props.toast(String(j.error ?? '更新文件信息失败'))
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
    await saveMetaPatch(activeItem.id, { title: next }, '已更新文件标题')
  }

  const commitNoteEdit = async (): Promise<void> => {
    setEditingNote(false)
    if (activeItem == null) return
    const next = noteDraft.trim()
    if (next === activeItem.note.trim()) return
    await saveMetaPatch(activeItem.id, { note: next }, next === '' ? '已清空文件备注' : '已保存文件备注')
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

  const handleDeleteItem = async (victim: OriginalItemMeta): Promise<void> => {
    if (deleting) return
    setDeleting(true)
    try {
      const deletingSelected = victim.id === activeId
      let nextKeepId = deletingSelected ? '' : activeId
      if (deletingSelected) {
        const idx = filteredItems.findIndex((x) => x.id === victim.id)
        if (idx >= 0) {
          const adjacent = filteredItems[idx + 1] ?? filteredItems[idx - 1]
          if (adjacent != null) nextKeepId = adjacent.id
        }
      }
      const j = await apiPost<{ ok?: boolean; error?: string }>(API + '/originals/delete', { id: victim.id })
      if (j.ok !== true) {
        props.toast(String(j.error ?? '删除文件失败'))
        return
      }
      setConfirmDel(false)
      setRowMenuId('')
      setRowDeleteConfirmId('')
      broadcastAssetsMutated()
      const nextList = await loadList(nextKeepId)
      if (isCompactMobile && nextList.length === 0) setMobilePane('list')
      props.toast(`已删除文件「${victim.title}」`)
    } catch (e) {
      props.toast('删除文件失败：' + (e instanceof Error ? e.message : String(e)))
    } finally {
      setDeleting(false)
    }
  }

  const handleDeleteCurrent = async (): Promise<void> => {
    if (activeItem == null) return
    await handleDeleteItem(activeItem)
  }

  const copyPreviewText = async (): Promise<void> => {
    const txt = preview?.text ?? ''
    if (txt === '') return
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(txt)
        props.toast('已复制文件文本内容')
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
        props.toast(String(j.error ?? (mode === 'share' ? '系统预览/分享失败' : '打开文件失败')))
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
      h(UiButton, {
        variant: 'soft',
        size: 'sm',
        onClick: () => { setNoteDraft(activeItem.note); setEditingNote(true) },
      }, '编辑'),
    )
  }

  const renderPreviewArea = (): unknown => {
    if (activeItem == null) {
      return h(UiEmptyState, {
        title: '未选择文件',
        description: '从左侧选择一份文件即可在线预览，或将本地文件直接拖入本窗口批量上传',
      })
    }
    if (previewLoading) {
      return h(UiEmptyState, { title: '正在加载文件预览…' })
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
            h(UiSegmented<'checker' | 'white'>, {
              value: imgBg,
              size: 'sm',
              role: 'group',
              ariaLabel: '图片背景切换',
              options: [
                { value: 'checker', label: '棋盘格底' },
                { value: 'white', label: '纯白底' },
              ],
              onChange: setImgBg,
            }),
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
      return h(OriginalPdfPreview, {
        fileUrl: preview.fileUrl,
        inlineUrl,
        downloadUrl,
        fileName: activeItem.fileName,
        title: activeItem.title,
        isCompactMobile,
        onNativePreview: hasAnyBridge
          ? () => { void openOriginalWithSystem(hasPreviewBridge ? 'preview' : 'share') }
          : undefined,
        nativePreviewLabel: hasDirectShare && hasPreviewBridge ? '系统预览' : '预览 / 分享',
        nativePreviewBusy: openingSystem,
      })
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

    if (preview.kind === 'coverdoc') {
      return h(OriginalCoverDocPreview, {
        lines: preview.coverLines ?? [],
        docFormat: preview.extractedFormat ?? docFormat,
        isCompactMobile,
        headerNode: renderMobileInlineNote(isCompactMobile ? '' : 'sw-orig-paper-trunc'),
      })
    }

    if (preview.kind === 'slide' && preview.slideDeck != null) {
      return h(OriginalSlideDeckPreview, {
        deck: preview.slideDeck,
        mediaHash: preview.slideMediaHash,
        warnings: preview.slideWarnings,
        isCompactMobile,
        headerNode: renderMobileInlineNote(isCompactMobile ? '' : 'sw-orig-paper-trunc'),
      })
    }

    if (preview.kind === 'markdown') {
      const truncBarEl = preview.truncated === true
        ? h('div', {
          key: 'orig-trunc-bar',
          className: 'sw-orig-trunc-bar' + (isCompactMobile ? '' : ' sw-orig-paper-trunc'),
          role: 'status',
        },
          preview.note || (hasAnyBridge
            ? '原文档内容较长，在线预览已展示前段内容，查看完整版可点击顶部「预览 / 分享」或「下载」。'
            : '原文档内容较长，在线预览已展示前段内容，查看完整版可点击顶部「打开」或「下载」。'),
        )
        : null
      const mobileNoteEl = renderMobileInlineNote(isCompactMobile ? '' : 'sw-orig-paper-trunc')
      const mdHeaderNode = mobileNoteEl != null && truncBarEl != null
        ? [mobileNoteEl, truncBarEl]
        : (truncBarEl ?? mobileNoteEl)
      const truncFootEl = preview.truncated === true
        ? h('div', { className: 'sw-orig-trunc-foot' },
          hasAnyBridge
            ? '— 已展示前段内容，点击顶部「预览 / 分享」查看完整版 —'
            : '— 已展示前段内容，点击顶部「打开」或「下载」查看完整版 —',
        )
        : null
      const effectiveDocFormat = preview.extractedFormat ?? docFormat
      return h(UnifiedPaperDocumentPreview, {
        markdown: preview.markdown ?? '',
        onPreviewImage: (src) => setZoomSrc(src),
        docFormat: effectiveDocFormat,
        padStyle: preview.extractedFormat != null ? undefined : padStyle,
        frontCoverLines: preview.coverLines,
        isCompactMobile,
        zoom: paperZoom,
        dir: '',
        headerNode: mdHeaderNode,
        footerNode: truncFootEl,
        canvasRef: mdPaperCanvasRef,
      })
    }

    if (preview.kind === 'text') {
      return h('div', { className: 'sw-orig-prev-wrap' },
        renderMobileInlineNote(),
        h('div', { className: 'sw-orig-text-wrap' },
          h('div', { className: 'sw-orig-prev-bar' },
            h('span', null, `${activeItem.fileName} · ${formatOriginalBytes(activeItem.bytes)}`),
            h(UiButton, {
              variant: 'soft',
              size: 'sm',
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
        h('div', { className: 'sw-orig-unsup-tip' }, preview.note || '该文件格式暂不支持在线正文预览，请下载文件查看完整内容。'),
        h('div', { className: 'sw-orig-unsup-acts' },
          hasAnyBridge
            ? h(UiButton, {
              variant: 'primary',
              size: 'sm',
              disabled: openingSystem,
              onClick: () => { void openOriginalWithSystem('share') },
            }, openingSystem ? '正在打开…' : '系统预览 / 分享')
            : (!isMobileShareEnv
              ? h(UiButton, {
                variant: 'primary',
                size: 'sm',
                disabled: openingSystem,
                onClick: () => { void openOriginalWithSystem('preview') },
              }, openingSystem ? '正在打开…' : '用本机程序打开')
              : null),
          h('a', {
            className: hasAnyBridge || !isMobileShareEnv ? 'sw-uip-btn is-soft is-sm' : 'sw-uip-btn is-primary is-sm',
            href: downloadUrl,
            download: activeItem.fileName,
          }, '下载文件查看'),
        ),
      ),
    )
  }

  const origHelpButton = h(InfoHelpButton, {
    title: viewMode === 'exports' ? '项目成稿聚合视图说明' : '文件管理说明',
    align: 'right',
    items: viewMode === 'exports'
      ? [
        { label: '跨项目只读聚合', value: '实时汇总所有已知项目的方案合稿（成果/）与配套材料成品（成果/配套材料/），零文件复制、零额外云同步流量。' },
        { label: '归档到文件库', value: '可将任意项目成稿一键归档复制至文件库，便于跨项目节点挂载或工作台助手引用。' },
        { label: '安全删除旧稿', value: '删除操作仅清理对应项目成果目录下的单个导出成品，不影响项目正文源码与历史版本。' },
      ]
      : [
        { label: '与知识库的分工', value: '文件管理按原始二进制字节无损留存 PDF 红头文件、资质扫描件、高清拓扑图、Excel/PPT 等原始文件；全局知识库则承载可编辑纸面与 AI 改写知识。' },
        { label: '格式与上限', value: '支持拖拽或点击批量上传各类文档、表格、图片与矢量图（单文件上限 50MB，自动拦截可执行危险后缀）。' },
        { label: '一键转入知识库与云同步', value: '对 Word / PDF / Excel / CSV / 文本文件可一键解析转入全局知识库并保留双向溯源；全部文件自动随 OneDrive 资产库双向云同步。' },
      ],
  })

  const desktopWinControlsEl = !isCompactMobile
    ? h(SplitModalWinControls, {
      help: origHelpButton,
      fullscreen: isFullscreen,
      onToggleFullscreen: () => setFullscreen((v) => !v),
      onClose: props.onClose,
    })
    : null

  const desktopSideActionsEl = !isCompactMobile
    ? (viewMode === 'originals'
      ? [
        h(UiButton, {
          key: 'orig-side-tag',
          variant: 'soft',
          size: 'sm',
          active: tagMgrOpen,
          title: '管理文件分类标签',
          onClick: () => setTagMgrOpen(true),
        }, '标签管理'),
        h(UiButton, {
          key: 'orig-side-upload',
          variant: 'primary',
          size: 'sm',
          disabled: uploading,
          title: '上传任意文件（PDF、资质扫描件、Word/Excel/PPT、高清架构图/SVG/EMF 等，单文件上限 50MB）',
          onClick: () => fileInputRef.current?.click(),
        }, uploading ? (uploadProgressText || '上传中…') : '+ 上传'),
      ]
      : h(UiButton, {
        variant: 'soft',
        size: 'sm',
        disabled: exportsLoading,
        title: '重新扫描所有项目的导出成稿',
        onClick: () => { void loadExports() },
      }, exportsLoading ? '刷新…' : '刷新'))
    : undefined

  const desktopSideSegEl = !isCompactMobile
    ? h('div', { key: 'orig-side-seg', className: 'sw-orig-side-segwrap' },
      h(UiSegmented<'originals' | 'exports'>, {
        value: viewMode,
        size: 'md',
        block: true,
        role: 'tablist',
        ariaLabel: '文件管理视图切换',
        className: 'sw-orig-side-seg',
        options: [
          { value: 'originals', label: `上传文件 (${String(items.length)})` },
          { value: 'exports', label: `项目成稿 (${String(exportItems.length)})` },
        ],
        onChange: (next) => { setViewMode(next); setMobilePane('list') },
      }),
    )
    : undefined

  const renderDetailTitleMetaContent = (): unknown => activeItem == null
    ? null
    : [
      h('div', { key: 'orig-tline', className: 'sw-orig-title-line' },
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
            title: `${activeItem.fileName}（点击重命名文件标题）`,
            onClick: () => {
              setTitleDraft(activeItem.title)
              setRenamingTitle(true)
            },
          }, h(AutoScrollText, {
            as: 'span',
            className: 'sw-orig-title-text',
            text: activeItem.title,
            title: `${activeItem.fileName}（点击重命名文件标题）`,
          })),
      ),
      h('div', { key: 'orig-tmeta', className: 'sw-orig-tags-meta' },
        ...(activeItem.tags ?? []).map((tg) => h(UiBadge, {
          key: 'det-tg-' + tg,
          tone: 'blue',
          size: 'xs',
          className: 'sw-orig-det-tag',
          title: `${tg}（点击管理当前文件标签）`,
          onClick: () => setTagMgrOpen(true),
        }, h(AutoScrollText, {
          as: 'span',
          pill: true,
          text: tg,
          title: `${tg}（点击管理当前文件标签）`,
        }))),
        (activeItem.tags ?? []).length === 0
          ? h(UiBadge, {
            tone: 'neutral',
            size: 'xs',
            title: '点击为当前文件添加标签',
            onClick: () => setTagMgrOpen(true),
          }, '+ 标签')
          : null,
        activeItem.convertedKbId
          ? h(UiBadge, {
            tone: 'green',
            size: 'xs',
            title: props.onOpenKnowledge != null
              ? (activeItem.convertedKbTitle ? `点击打开知识库条目：${activeItem.convertedKbTitle}` : '点击在知识库中查看对应条目')
              : (activeItem.convertedKbTitle ? '知识库条目：' + activeItem.convertedKbTitle : '已转入全局知识库'),
            onClick: props.onOpenKnowledge != null
              ? () => { props.onOpenKnowledge?.(activeItem.convertedKbId!) }
              : undefined,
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
            title: '为当前文件添加备注（可记录文号、资质有效期或用途说明）',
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
    ]

  const renderPrimaryDetActs = (): unknown => activeItem == null
    ? null
    : [
      hasDirectShare && hasPreviewBridge
        ? [
          h(UiButton, {
            key: 'orig-sys-share',
            variant: 'primary',
            size: 'sm',
            disabled: openingSystem,
            title: '通过系统分享面板转发该文件',
            onClick: () => { void openOriginalWithSystem('share') },
          }, '分享'),
          h(UiButton, {
            key: 'orig-sys-preview',
            variant: 'soft',
            size: 'sm',
            disabled: openingSystem,
            title: '使用系统文档预览打开完整文件',
            onClick: () => { void openOriginalWithSystem('preview') },
          }, openingSystem ? '打开中…' : '系统预览'),
        ]
        : (hasAnyBridge
          ? h(UiButton, {
            key: 'orig-sys-any',
            variant: 'primary',
            size: 'sm',
            disabled: openingSystem,
            title: '使用系统文档预览查看完整版，并可在预览窗左下角直接分享',
            onClick: () => { void openOriginalWithSystem('share') },
          }, openingSystem ? '打开中…' : '预览 / 分享')
          : (!isMobileShareEnv
            ? h(UiButton, {
              key: 'orig-sys-open',
              variant: 'soft',
              size: 'sm',
              disabled: openingSystem,
              title: '使用本机默认程序打开文件',
              onClick: () => { void openOriginalWithSystem('preview') },
            }, openingSystem ? '打开中…' : '打开')
            : null)),
      h('a', {
        key: 'orig-dl',
        className: 'sw-uip-btn is-soft is-sm',
        href: downloadUrl,
        download: activeItem.fileName,
      }, '下载'),
      convertible
        ? h(UiButton, {
          key: 'orig-to-kb',
          variant: 'soft',
          size: 'sm',
          disabled: converting,
          title: '解析文件正文与表格并生成全局知识库条目，同时保留原始文件与双向溯源',
          onClick: () => { void handleConvertToKnowledge() },
        }, converting ? '转入中…' : (isCompactMobile ? '转知识库' : (activeItem.convertedKbId ? '再次转入知识库' : '转入知识库')))
        : null,
    ]

  const noteBarEl = activeItem != null && (!inMobileDetail || editingNote) && (hasNote || editingNote)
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
          h(UiButton, {
            key: 'note-ok',
            variant: 'primary',
            size: 'sm',
            onClick: () => { void commitNoteEdit() },
          }, '保存'),
          h(UiButton, {
            key: 'note-cancel',
            variant: 'soft',
            size: 'sm',
            onClick: () => { setEditingNote(false); setNoteDraft(activeItem.note) },
          }, '取消'),
        ]
        : [
          h('span', {
            key: 'note-txt',
            className: 'sw-orig-note-txt',
            title: activeItem.note,
          }, activeItem.note),
          h(UiButton, {
            key: 'note-edit',
            variant: 'soft',
            size: 'sm',
            onClick: () => { setNoteDraft(activeItem.note); setEditingNote(true) },
          }, '编辑备注'),
        ],
    )
    : null

  return h('div', null,
    h('input', {
      ref: fileInputRef,
      type: 'file',
      multiple: true,
      style: { display: 'none' },
      onChange: (e: { target: { files: FileList | null } }) => { void uploadFiles(e.target.files) },
    }),
    h(Sheet, {
      title: inMobileDetail ? (viewMode === 'exports' ? '成稿详情' : '文件详情') : '文件管理',
      bare: !isCompactMobile,
      headLeft: isCompactMobile
        ? (inMobileDetail
          ? h('button', {
            type: 'button',
            className: 'sw-mob-backbtn sw-orig-mob-back',
            'data-sw-no-swipe-back': '1',
            onClick: () => {
              setDetailMenuOpen(false)
              setConfirmDel(false)
              setMobilePane('list')
            },
          }, viewMode === 'exports' ? '‹ 成稿列表' : '‹ 文件列表')
          : h(UiSegmented<'originals' | 'exports'>, {
            value: viewMode,
            size: 'md',
            block: true,
            role: 'tablist',
            ariaLabel: '文件管理视图切换',
            className: 'sw-orig-viewseg',
            options: [
              { value: 'originals', label: `上传文件 (${String(items.length)})` },
              { value: 'exports', label: `项目成稿 (${String(exportItems.length)})` },
            ],
            onChange: (next) => { setViewMode(next); setMobilePane('list') },
          }))
        : undefined,
      wide: true,
      className: 'sw-nlm-sheet sw-orig-sheet'
        + (isFullscreen ? ' is-fullscreen' : '')
        + (inMobileDetail ? ' is-mob-detail' : '')
        + (!isCompactMobile ? ' sw-split-sheet' : ''),
      wrapClassName: 'sw-mgr-fullwrap'
        + (props.overSheet === true ? ' sw-asm-over' : '')
        + (isFullscreen ? ' is-fullscreen' : ''),
      onClose: props.onClose,
      onEscape: () => {
        if (zoomSrc !== '' || tagMgrOpen) return
        if (detailMenuOpen) { setDetailMenuOpen(false); setConfirmDel(false); return }
        if (rowMenuId !== '') { setRowMenuId(''); setRowDeleteConfirmId(''); return }
        if (renamingTitle) { setRenamingTitle(false); return }
        if (editingNote) { setEditingNote(false); return }
        if (inMobileDetail) { setMobilePane('list'); return }
        if (isFullscreen) { setFullscreen(false); return }
        props.onClose()
      },
      headAction: isCompactMobile
        ? h('div', { className: 'sw-nlm-hacts sw-kb-headacts' },
          inMobileDetail
            ? null
            : (viewMode === 'originals'
              ? h('div', { className: 'sw-kb-headtools', 'data-sw-no-swipe-back': '1' },
                h(UiButton, {
                  variant: 'soft',
                  size: 'md',
                  onClick: () => setTagMgrOpen(true),
                }, '标签管理'),
                h(UiButton, {
                  variant: 'primary',
                  size: 'md',
                  disabled: uploading,
                  title: '上传任意文件（PDF、资质扫描件、Word/Excel/PPT、高清架构图/SVG/EMF 等，单文件上限 50MB）',
                  onClick: () => fileInputRef.current?.click(),
                }, uploading ? (uploadProgressText || '上传中…') : '+ 上传文件'),
              )
              : h('div', { className: 'sw-kb-headtools is-single', 'data-sw-no-swipe-back': '1' },
                h(UiButton, {
                  variant: 'soft',
                  size: 'sm',
                  disabled: exportsLoading,
                  title: '重新扫描所有项目的导出成稿',
                  onClick: () => { void loadExports() },
                }, isCompactMobile
                  ? (exportsLoading ? '刷新…' : '刷新')
                  : (exportsLoading ? '刷新中…' : '刷新列表')),
              )),
          origHelpButton,
        )
        : undefined,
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
          desktopSideTitle: '文件管理',
          desktopSideActions: desktopSideActionsEl,
          desktopSideSeg: desktopSideSegEl,
          desktopWinControls: desktopWinControlsEl,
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
            h('div', { className: 'sw-orig-dropmask-box' }, '松手即可批量上传文件（单文件上限 50MB）'),
          )
          : null,
        listErr !== '' ? h('div', { className: 'sw-err', style: { margin: isCompactMobile ? '8px 14px' : '0' } }, listErr) : null,

        (() => {
          const origFiltersEl = h('div', { key: 'orig-ltop', className: 'sw-orig-ltop' },
            h(SplitModalSearchInput, {
              value: q,
              onChange: setQ,
              placeholder: '搜索标题、文件名或标签…',
              ariaLabel: '搜索文件',
              className: 'sw-orig-search-box',
              inputClassName: 'sw-orig-search-in',
              clearLabel: '清空搜索',
            }),
            h(UiFilterPills<string>, {
              value: kindFilter,
              scrollable: true,
              ariaLabel: '按文件类型筛选',
              className: 'sw-orig-kinds-hs',
              options: ORIGINAL_KIND_FILTER_OPTIONS.map((opt) => ({
                value: opt.key,
                label: opt.label,
              })),
              onChange: setKindFilter,
            }),
            allTags.length > 0
              ? h(UiFilterPills<string>, {
                value: tagFilter,
                scrollable: true,
                ariaLabel: '按标签筛选',
                className: 'sw-orig-kinds-hs sw-orig-tags-hs',
                options: [
                  { value: '', label: '全部标签' },
                  ...allTags.map((tg) => ({
                    value: tg.name,
                    label: tg.name,
                    count: tg.count,
                  })),
                ],
                onChange: (next) => setTagFilter(next !== '' && next === tagFilter ? '' : next),
              })
              : null,
          )

          const origListWrapEl = h('div', { className: 'sw-nlm-listwrap' },
            h('div', { ref: listRef, className: 'sw-nlm-list' },
              loading
                ? h(UiEmptyState, { compact: true, title: '正在读取文件库…' })
                : filteredItems.length === 0
                  ? h(UiEmptyState, {
                    compact: true,
                    title: items.length === 0 ? '文件库为空' : '暂无匹配筛选条件的文件',
                    description: items.length === 0 ? '点击「+ 上传」或直接拖入文件即可归档。' : undefined,
                  })
                  : letterBuckets.map((b) => h('div', { key: 'origaz-' + b.letter, className: 'sw-nlm-azsec' },
                    h('div', { className: 'sw-nlm-azsec-h', 'data-orig-az': b.letter },
                      h('span', { className: 'sw-nlm-azsec-l' }, b.letter),
                      h('span', { className: 'sw-nlm-azsec-c' }, String(b.items.length)),
                    ),
                    ...b.items.map((it) => {
                      const badge = originalKindBadgeMeta(it.kind)
                      const rowMenuOpen = rowMenuId === it.id
                      const rowConfirmDel = rowDeleteConfirmId === it.id
                      const selectRow = (): void => {
                        setActiveId(it.id)
                        if (isCompactMobile) setMobilePane('detail')
                      }
                      return h('div', {
                        key: it.id,
                        role: 'button',
                        tabIndex: 0,
                        className: 'sw-nlm-row sw-orig-row' + (activeId === it.id ? ' on' : ''),
                        onClick: selectRow,
                        onKeyDown: (e: { key: string; preventDefault: () => void }) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault()
                            selectRow()
                          }
                        },
                      },
                        h('span', { className: 'sw-orig-badge ' + badge.cls }, badge.label),
                        h('span', { className: 'sw-orig-row-body' },
                          h('span', { className: 'sw-orig-row-top' },
                            h(AutoScrollText, {
                              as: 'span',
                              className: 'sw-orig-row-title',
                              text: it.title,
                              title: it.title,
                            }),
                            it.convertedKbId ? h(UiBadge, { tone: 'green', size: 'xs' }, '已入知识库') : null,
                          ),
                          h('span', { className: 'sw-orig-row-sub' },
                            h(AutoScrollText, {
                              as: 'span',
                              className: 'sw-orig-row-fname',
                              text: it.fileName,
                              title: it.fileName,
                            }),
                            h('span', null, formatOriginalBytes(it.bytes)),
                            ...(it.tags ?? []).slice(0, 2).map((tg) => h(UiBadge, {
                              key: it.id + ':' + tg,
                              tone: 'blue',
                              size: 'xs',
                              className: 'sw-orig-row-tag',
                            }, tg)),
                          ),
                        ),
                        h(SplitRowMoreMenu, {
                          open: rowMenuOpen,
                          onToggle: () => {
                            setRowDeleteConfirmId('')
                            setRowMenuId((cur) => (cur === it.id ? '' : it.id))
                          },
                          onClose: () => { setRowMenuId(''); setRowDeleteConfirmId('') },
                          ariaLabel: '更多文件操作',
                          title: '更多操作',
                        },
                          !rowConfirmDel
                            ? h('button', {
                              type: 'button',
                              role: 'menuitem',
                              className: 'sw-split-more-item danger',
                              disabled: deleting,
                              onClick: () => setRowDeleteConfirmId(it.id),
                            }, '删除')
                            : h('div', { className: 'sw-split-more-confirm', role: 'alert' },
                              h('div', { className: 'sw-split-more-confirm-t' }, '确认从文件库删除该文件？'),
                              h('div', { className: 'sw-split-more-confirm-acts' },
                                h('button', {
                                  type: 'button',
                                  className: 'sw-mini danger',
                                  disabled: deleting,
                                  onClick: () => { void handleDeleteItem(it) },
                                }, deleting ? '删除中…' : '确认'),
                                h('button', {
                                  type: 'button',
                                  className: 'sw-mini',
                                  disabled: deleting,
                                  onClick: () => setRowDeleteConfirmId(''),
                                }, '取消'),
                              ),
                            ),
                        ),
                      )
                    }),
                  )),
            ),
            filteredItems.length > 0 && !loading
              ? h(SplitModalAzRail, {
                availableLetters: availableLetterSet,
                activeLetter,
                hudLetter: azHudLetter,
                ariaLabel: '文件首字母快速索引',
                onSelectLetter: jumpToLetter,
              })
              : null,
          )

          if (!isCompactMobile) {
            return h(SplitModalFrame, {
              sideTitle: '文件管理',
              sideActions: desktopSideActionsEl,
              sideTop: [desktopSideSegEl, origFiltersEl],
              sideBody: origListWrapEl,
              mainEmpty: activeItem == null,
              mainHeaderLeft: activeItem != null ? renderDetailTitleMetaContent() : undefined,
              mainHeaderLeftClassName: 'sw-nlm-sticky-l',
              mainHeaderActions: activeItem != null ? renderPrimaryDetActs() : undefined,
              mainHeaderActionsClassName: 'sw-orig-det-acts',
              winControls: desktopWinControlsEl,
              body: [noteBarEl, renderPreviewArea()],
              bodyOverlay: activeItem != null && preview?.kind === 'markdown'
                ? h(FloatingHoverPill, { key: 'orig-zoom-pill', ariaLabel: '纸面缩放控制' },
                  h(UnifiedPaperZoomBar, {
                    zoom: paperZoom,
                    onChangeZoom: (next) => setPaperZoom(clampPaperZoom(next)),
                    ariaLabel: '纸面缩放控制',
                    selectAriaLabel: '纸面缩放比例',
                  }),
                )
                : undefined,
            })
          }

          return h('div', { className: 'sw-nlm-body' + (isCompactMobile ? ' sw-mob-single' : '') },
            mobilePane === 'list'
              ? h('div', { className: 'sw-nlm-left' }, origFiltersEl, origListWrapEl)
              : h('div', { className: 'sw-nlm-edit' },
                activeItem != null
                  ? [
                    h('div', { key: 'sticky', className: 'sw-nlm-sticky sw-orig-sticky' },
                      h('div', { className: 'sw-nlm-sticky-l' }, renderDetailTitleMetaContent()),
                      h('div', { className: 'sw-orig-det-acts' },
                        renderPrimaryDetActs(),
                        h(SplitRowMoreMenu, {
                          open: detailMenuOpen,
                          onToggle: () => {
                            setConfirmDel(false)
                            setDetailMenuOpen((v) => !v)
                          },
                          onClose: () => {
                            setDetailMenuOpen(false)
                            setConfirmDel(false)
                          },
                          ariaLabel: '更多文件操作',
                          title: '更多操作',
                        },
                          !confirmDel
                            ? [
                              h('button', {
                                key: 'mob-rename',
                                type: 'button',
                                role: 'menuitem',
                                className: 'sw-split-more-item',
                                disabled: deleting,
                                onClick: () => {
                                  setDetailMenuOpen(false)
                                  setTitleDraft(activeItem.title)
                                  setRenamingTitle(true)
                                },
                              }, '重命名标题'),
                              h('button', {
                                key: 'mob-del',
                                type: 'button',
                                role: 'menuitem',
                                className: 'sw-split-more-item danger',
                                disabled: deleting,
                                onClick: () => setConfirmDel(true),
                              }, '删除文件'),
                            ]
                            : h('div', { className: 'sw-split-more-confirm', role: 'alert' },
                              h('div', { className: 'sw-split-more-confirm-t' }, '确认从文件库删除该文件？'),
                              h('div', { className: 'sw-split-more-confirm-acts' },
                                h('button', {
                                  type: 'button',
                                  className: 'sw-mini danger',
                                  disabled: deleting,
                                  onClick: () => {
                                    setDetailMenuOpen(false)
                                    void handleDeleteCurrent()
                                  },
                                }, deleting ? '删除中…' : '确认删除'),
                                h('button', {
                                  type: 'button',
                                  className: 'sw-mini',
                                  disabled: deleting,
                                  onClick: () => setConfirmDel(false),
                                }, '取消'),
                              ),
                            ),
                        ),
                      ),
                    ),
                    noteBarEl,
                  ]
                  : null,
                renderPreviewArea(),
              ),
          )
        })(),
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
