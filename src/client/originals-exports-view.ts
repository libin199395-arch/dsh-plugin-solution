/**
 * 全局原件管理「项目成稿」聚合视图子组件（从 originals-manager.ts 拆出，严守单文件 < 2,500 行）：
 *  - 跨项目只读聚合所有已知项目的 `成果/`（方案合稿）与 `成果/配套材料/`（配套材料）导出成品；
 *  - 支持按项目下拉筛选、关键词/拼音首字母搜索、来源/格式胶囊快筛、多格式在线预览、下载、一键归档到原件库与安全删除；
 *  - 全端适配：桌面/平板双栏 + 手机/横屏矮屏列表↔详情切页 + useMobileBackHandler 返回栈。
 */
import { createElement as h, useEffect, useMemo, useRef, useState } from 'react'
import type { OriginalItemMeta, OriginalPreviewResponse, ProjectExportedFileItem } from '../api.js'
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
import {
  formatOriginalBytes,
  originalKindBadgeMeta,
  originalKindLabel,
} from './originals-logic.js'
import { fmtLocalFull } from './ui-shared.js'
import { FloatingHoverPill, SplitModalAzRail, SplitModalFrame, SplitModalSearchInput, SplitRowMoreMenu, groupItemsByInitial } from './split-modal-shell.js'
import { AutoScrollText } from './auto-scroll-text.js'
import { OriginalCoverDocPreview, OriginalSlideDeckPreview } from './original-rich-preview.js'
import { OriginalPdfPreview } from './originals-pdf-preview.js'
import { SpreadsheetPreview } from './spreadsheet-preview.js'
import { UiButton, UiEmptyState, UiFilterPills } from './ui-primitives.js'
import { UiSelectMenu } from './ui-select-menu.js'
import { UnifiedPaperZoomBar, clampPaperZoom, usePaperWheelZoom } from './unified-doc-shell.js'
import { UnifiedPaperDocumentPreview, useEffectiveDocFormat } from './unified-paper-preview.js'

type ExportFilterKey = 'all' | 'assemble' | 'deliverable' | 'doc' | 'pdf' | 'sheet' | 'slide'

const EXPORT_FILTER_OPTIONS: ReadonlyArray<{ key: ExportFilterKey; label: string }> = [
  { key: 'all', label: '全部' },
  { key: 'assemble', label: '方案合稿' },
  { key: 'deliverable', label: '配套材料' },
  { key: 'doc', label: 'Word' },
  { key: 'pdf', label: 'PDF' },
  { key: 'sheet', label: '表格' },
  { key: 'slide', label: 'PPT' },
]

function matchesExportFilter(it: ProjectExportedFileItem, f: ExportFilterKey): boolean {
  if (f === 'all') return true
  if (f === 'assemble' || f === 'deliverable') return it.category === f
  return it.kind === f
}

function matchesExportSearch(it: ProjectExportedFileItem, terms: readonly string[]): boolean {
  if (terms.length === 0) return true
  const rawHay = `${it.fileName} ${it.projectName} ${it.rel}`.toLowerCase()
  const pyHay = `${kbPinyinInitialsSequenceOf(it.fileName)} ${kbPinyinInitialsSequenceOf(it.projectName)}`
  for (const t of terms) {
    if (!rawHay.includes(t) && !pyHay.includes(t)) return false
  }
  return true
}

export function OriginalsExportsView(props: {
  items: ProjectExportedFileItem[]
  projects: Array<{ dir: string; name: string; count: number }>
  loading: boolean
  err: string
  isCompactMobile: boolean
  mobilePane: 'list' | 'detail'
  onMobilePaneChange: (pane: 'list' | 'detail') => void
  desktopSideTitle?: unknown
  desktopSideActions?: unknown
  desktopSideSeg?: unknown
  desktopSideTop?: unknown
  desktopWinControls?: unknown
  toast: (s: string) => void
  onReloadExports: () => Promise<void>
  onArchivedToOriginals: (item: OriginalItemMeta) => void
  onPreviewImage?: (src: string) => void
}): unknown {
  const [activeKey, setActiveKey] = useState('')
  const [q, setQ] = useState('')
  const [projFilter, setProjFilter] = useState('')
  const [filterKey, setFilterKey] = useState<ExportFilterKey>('all')

  const [preview, setPreview] = useState<OriginalPreviewResponse | null>(null)
  const [previewLoading, setPreviewLoading] = useState(false)
  const [previewErr, setPreviewErr] = useState('')
  const [archiving, setArchiving] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [detailMenuOpen, setDetailMenuOpen] = useState(false)
  const [confirmDel, setConfirmDel] = useState(false)
  const [rowMenuKey, setRowMenuKey] = useState('')
  const [rowDeleteConfirmKey, setRowDeleteConfirmKey] = useState('')
  const [activeLetter, setActiveLetter] = useState('')
  const [azHudLetter, setAzHudLetter] = useState('')
  const [openingSystem, setOpeningSystem] = useState(false)
  const [paperZoom, setPaperZoom] = useState<number>(1)
  const mdPaperCanvasRef = useRef<HTMLDivElement | null>(null)
  const listRef = useRef<HTMLDivElement | null>(null)
  const azHudTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const openCoolTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => () => {
    if (openCoolTimerRef.current != null) clearTimeout(openCoolTimerRef.current)
    if (azHudTimerRef.current != null) clearTimeout(azHudTimerRef.current)
  }, [])

  const terms = useMemo(() => splitKnowledgeSearchTerms(q), [q])
  const filteredItems = useMemo(() => {
    return props.items.filter((it) => {
      if (projFilter !== '' && it.projectDir !== projFilter) return false
      if (!matchesExportFilter(it, filterKey)) return false
      return matchesExportSearch(it, terms)
    })
  }, [props.items, projFilter, filterKey, terms])

  const letterBuckets = useMemo(
    () => groupItemsByInitial(filteredItems, (it) => it.fileName),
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
    const sec = container.querySelector(`[data-exp-az="${letter}"]`) as HTMLElement | null
    if (sec != null) container.scrollTop = sec.offsetTop
  }

  useEffect(() => {
    setDetailMenuOpen(false)
    setConfirmDel(false)
  }, [activeKey, props.mobilePane])

  useEffect(() => {
    if (filteredItems.length === 0) {
      if (activeKey !== '') setActiveKey('')
      return
    }
    if (!filteredItems.some((x) => x.key === activeKey)) {
      setActiveKey(filteredItems[0].key)
    }
  }, [filteredItems, activeKey])

  const activeItem = useMemo(
    () => filteredItems.find((x) => x.key === activeKey) ?? null,
    [filteredItems, activeKey],
  )

  const { docFormat, padStyle } = useEffectiveDocFormat(activeItem?.projectDir ?? '')

  usePaperWheelZoom(mdPaperCanvasRef, {
    enabled: !props.isCompactMobile && preview?.kind === 'markdown',
    onZoomDelta: (delta) => setPaperZoom((z) => clampPaperZoom(z + delta)),
    deps: [activeItem?.key, preview?.kind, props.isCompactMobile],
  })

  useEffect(() => {
    setConfirmDel(false)
    if (activeItem == null) {
      setPreview(null)
      setPreviewErr('')
      setPreviewLoading(false)
      return
    }
    let alive = true
    setPreviewLoading(true)
    setPreviewErr('')
    void apiGet<OriginalPreviewResponse & { error?: string }>(
      `${API}/originals/export-preview?dialog=${encodeURIComponent(activeItem.projectDir)}&rel=${encodeURIComponent(activeItem.rel)}`,
    ).then((j) => {
      if (!alive) return
      if (j.ok === true) setPreview(j)
      else {
        setPreview(null)
        setPreviewErr(String(j.error ?? '加载项目成稿预览失败'))
      }
    }).catch((e: unknown) => {
      if (alive) {
        setPreview(null)
        setPreviewErr(e instanceof Error ? e.message : String(e))
      }
    }).finally(() => {
      if (alive) setPreviewLoading(false)
    })
    return () => { alive = false }
  }, [activeItem?.key, activeItem?.mtime])

  const handleArchive = async (): Promise<void> => {
    if (activeItem == null || archiving) return
    setArchiving(true)
    try {
      const j = await apiPost<{
        ok?: boolean
        item?: OriginalItemMeta
        duplicateOf?: { id: string; title: string }
        error?: string
      }>(API + '/originals/export-archive', {
        dialog: activeItem.projectDir,
        rel: activeItem.rel,
      })
      if (j.ok !== true || j.item == null) {
        props.toast(String(j.error ?? '归档到文件库失败'))
        return
      }
      props.onArchivedToOriginals(j.item)
      props.toast(
        j.duplicateOf != null
          ? `已归档至文件库（提示：文件库中已有相同内容文件「${j.duplicateOf.title}」）`
          : `已归档至文件库：「${j.item.title}」`,
      )
    } catch (e) {
      props.toast('归档失败：' + (e instanceof Error ? e.message : String(e)))
    } finally {
      setArchiving(false)
    }
  }

  const handleDeleteItem = async (victim: ProjectExportedFileItem): Promise<void> => {
    if (deleting) return
    setDeleting(true)
    try {
      const deletingSelected = victim.key === activeKey
      let nextKey = deletingSelected ? '' : activeKey
      if (deletingSelected) {
        const idx = filteredItems.findIndex((x) => x.key === victim.key)
        if (idx >= 0) {
          const adjacent = filteredItems[idx + 1] ?? filteredItems[idx - 1]
          if (adjacent != null) nextKey = adjacent.key
        }
      }
      const j = await apiPost<{ ok?: boolean; deleted?: string; error?: string }>(
        API + '/originals/export-delete',
        { dialog: victim.projectDir, rel: victim.rel },
      )
      if (j.ok !== true) {
        props.toast(String(j.error ?? '删除成稿失败'))
        return
      }
      setConfirmDel(false)
      setRowMenuKey('')
      setRowDeleteConfirmKey('')
      if (deletingSelected) setActiveKey(nextKey)
      await props.onReloadExports()
      if (props.isCompactMobile && deletingSelected) props.onMobilePaneChange('list')
      props.toast(`已删除项目成稿「${victim.fileName}」`)
    } catch (e) {
      props.toast('删除成稿失败：' + (e instanceof Error ? e.message : String(e)))
    } finally {
      setDeleting(false)
    }
  }

  const handleDelete = async (): Promise<void> => {
    if (activeItem == null) return
    await handleDeleteItem(activeItem)
  }

  const openExportWithSystem = async (mode: 'preview' | 'share'): Promise<void> => {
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
      }>(API + '/originals/export-open-file', {
        dialog: activeItem.projectDir,
        rel: activeItem.rel,
        ...(clientBridge ? { clientBridge: true } : {}),
        ...(mode === 'share' ? { share: true } : {}),
      })
      if (j.ok !== true) {
        props.toast(String(j.error ?? (mode === 'share' ? '系统预览/分享失败' : '打开成稿失败')))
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

  const inlineUrl = activeItem != null
    ? `${API}/originals/export-file?dialog=${encodeURIComponent(activeItem.projectDir)}&rel=${encodeURIComponent(activeItem.rel)}`
    : ''
  const downloadUrl = inlineUrl !== '' ? inlineUrl + '&download=1' : ''
  const hasDirectShare = hasDshmDirectFileShareBridge()
  const hasPreviewBridge = hasDshmFilePreviewBridge()
  const hasAnyBridge = hasPreviewBridge || hasDirectShare
  const isMobileShareEnv = isMobileOrTabletShareEnv()

  const renderPreviewArea = (): unknown => {
    if (activeItem == null) {
      return h(UiEmptyState, {
        title: '未选择项目成稿',
        description: '从左侧选择一份项目成稿即可在线预览、下载或一键归档到文件库',
      })
    }
    if (previewLoading) {
      return h(UiEmptyState, { title: '正在加载成稿在线预览…' })
    }
    if (previewErr !== '') {
      return h('div', { className: 'sw-orig-prev-wrap' },
        h('div', { className: 'sw-err', role: 'alert' }, previewErr),
      )
    }
    if (preview == null) return null

    if (preview.kind === 'pdf') {
      return h(OriginalPdfPreview, {
        fileUrl: preview.fileUrl,
        inlineUrl,
        downloadUrl,
        fileName: activeItem.fileName,
        title: activeItem.fileName,
        isCompactMobile: props.isCompactMobile,
        onNativePreview: hasAnyBridge
          ? () => { void openExportWithSystem(hasPreviewBridge ? 'preview' : 'share') }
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
        isCompactMobile: props.isCompactMobile,
      })
    }

    if (preview.kind === 'slide' && preview.slideDeck != null) {
      return h(OriginalSlideDeckPreview, {
        deck: preview.slideDeck,
        mediaHash: preview.slideMediaHash,
        warnings: preview.slideWarnings,
        isCompactMobile: props.isCompactMobile,
      })
    }

    if (preview.kind === 'markdown') {
      const truncBarEl = preview.truncated === true
        ? h('div', {
          className: 'sw-orig-trunc-bar' + (props.isCompactMobile ? '' : ' sw-orig-paper-trunc'),
          role: 'status',
        },
          preview.note || (hasAnyBridge
            ? '成稿内容较长，在线预览已展示前段内容，查看完整版可点击顶部「预览 / 分享」或「下载」。'
            : '成稿内容较长，在线预览已展示前段内容，查看完整版可点击顶部「打开」或「下载」。'),
        )
        : null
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
        onPreviewImage: props.onPreviewImage == null ? undefined : (src) => props.onPreviewImage?.(src),
        docFormat: effectiveDocFormat,
        padStyle: preview.extractedFormat != null ? undefined : padStyle,
        frontCoverLines: preview.coverLines,
        isCompactMobile: props.isCompactMobile,
        zoom: paperZoom,
        dir: '',
        headerNode: truncBarEl,
        footerNode: truncFootEl,
        canvasRef: mdPaperCanvasRef,
      })
    }

    const badge = originalKindBadgeMeta(activeItem.kind)
    return h('div', { className: 'sw-orig-prev-wrap' },
      h('div', { className: 'sw-orig-unsup-card' },
        h('span', { className: 'sw-orig-badge ' + badge.cls }, badge.label),
        h('div', { className: 'sw-orig-unsup-title' }, activeItem.fileName),
        h('div', { className: 'sw-orig-unsup-meta' }, `${activeItem.projectName} · ${originalKindLabel(activeItem.kind)} · ${formatOriginalBytes(activeItem.bytes)}`),
        h('div', { className: 'sw-orig-unsup-tip' }, preview.note || '该成稿格式暂不支持在线正文预览，请下载后使用系统默认应用查看完整效果。'),
        h('div', { className: 'sw-orig-unsup-acts' },
          hasAnyBridge
            ? h(UiButton, {
              variant: 'primary',
              size: 'sm',
              disabled: openingSystem,
              onClick: () => { void openExportWithSystem('share') },
            }, openingSystem ? '正在打开…' : '系统预览 / 分享')
            : (!isMobileShareEnv
              ? h(UiButton, {
                variant: 'primary',
                size: 'sm',
                disabled: openingSystem,
                onClick: () => { void openExportWithSystem('preview') },
              }, openingSystem ? '正在打开…' : '用本机程序打开')
              : null),
          h('a', {
            className: hasAnyBridge || !isMobileShareEnv ? 'sw-uip-btn is-soft is-sm' : 'sw-uip-btn is-primary is-sm',
            href: downloadUrl,
            download: activeItem.fileName,
          }, '下载成稿查看'),
        ),
      ),
    )
  }

  const renderExportTitleMetaContent = (): unknown => activeItem == null
    ? null
    : [
      h('div', { key: 'exp-tline', className: 'sw-orig-title-line' },
        h('span', { className: 'sw-orig-badge ' + originalKindBadgeMeta(activeItem.kind).cls }, originalKindBadgeMeta(activeItem.kind).label),
        h(AutoScrollText, {
          as: 'div',
          className: 'sw-orig-exp-title',
          text: activeItem.fileName,
          title: activeItem.rel || activeItem.fileName,
        }),
      ),
      h('div', { key: 'exp-tmeta', className: 'sw-orig-tags-meta' },
        h('span', { className: 'sw-orig-proj-pill', title: activeItem.projectName },
          h(AutoScrollText, {
            as: 'span',
            pill: true,
            text: activeItem.projectName,
            title: activeItem.projectName,
          }),
        ),
        h('span', { className: 'sw-orig-cat-pill' + (activeItem.category === 'deliverable' ? ' is-deliv' : '') },
          activeItem.category === 'assemble' ? '方案合稿' : '配套材料'),
        h('span', {
          className: 'sw-orig-meta-txt',
          title: `${activeItem.rel} · ${originalKindLabel(activeItem.kind)} · ${formatOriginalBytes(activeItem.bytes)} · 导出于 ${fmtLocalFull(activeItem.mtime)}`,
        }, `${formatOriginalBytes(activeItem.bytes)} · ${fmtLocalFull(activeItem.mtime)}`),
      ),
    ]

  const renderExportPrimaryActs = (): unknown => activeItem == null
    ? null
    : [
      hasDirectShare && hasPreviewBridge
        ? [
          h(UiButton, {
            key: 'exp-sys-share',
            variant: 'primary',
            size: 'sm',
            disabled: openingSystem,
            title: '通过系统分享面板转发该成稿',
            onClick: () => { void openExportWithSystem('share') },
          }, '分享'),
          h(UiButton, {
            key: 'exp-sys-preview',
            variant: 'soft',
            size: 'sm',
            disabled: openingSystem,
            title: '使用系统文档预览打开完整成稿',
            onClick: () => { void openExportWithSystem('preview') },
          }, openingSystem ? '打开中…' : '系统预览'),
        ]
        : (hasAnyBridge
          ? h(UiButton, {
            key: 'exp-sys-any',
            variant: 'primary',
            size: 'sm',
            disabled: openingSystem,
            title: '使用系统文档预览查看完整成稿，并可在预览窗左下角直接分享',
            onClick: () => { void openExportWithSystem('share') },
          }, openingSystem ? '打开中…' : '预览 / 分享')
          : (!isMobileShareEnv
            ? h(UiButton, {
              key: 'exp-sys-open',
              variant: 'soft',
              size: 'sm',
              disabled: openingSystem,
              title: '使用本机默认程序打开成稿',
              onClick: () => { void openExportWithSystem('preview') },
            }, openingSystem ? '打开中…' : '打开')
            : null)),
      h('a', {
        key: 'exp-dl',
        className: 'sw-uip-btn is-soft is-sm',
        href: downloadUrl,
        download: activeItem.fileName,
      }, '下载'),
      h(UiButton, {
        key: 'exp-archive',
        variant: 'soft',
        size: 'sm',
        disabled: archiving,
        title: '将该导出成稿复制一份归档到文件库，便于跨项目节点挂载与工作台助手引用',
        onClick: () => { void handleArchive() },
      }, archiving ? '归档中…' : (props.isCompactMobile ? '归档文件' : '归档到文件库')),
    ]

  const expFiltersEl = h('div', { key: 'exp-ltop', className: 'sw-orig-ltop' },
    h('div', { className: 'sw-orig-exp-toprow' },
      h(SplitModalSearchInput, {
        value: q,
        onChange: setQ,
        placeholder: '搜索成稿名或项目名…',
        ariaLabel: '搜索项目成稿',
        className: 'sw-orig-search-box',
        inputClassName: 'sw-orig-search-in',
        clearLabel: '清空搜索',
      }),
      h(UiSelectMenu, {
        className: 'sw-orig-exp-sel',
        block: true,
        value: projFilter,
        ariaLabel: '按项目筛选成稿',
        searchable: props.projects.length > 6,
        searchPlaceholder: '搜索项目名称…',
        options: [
          { value: '', label: `全部项目 (${String(props.projects.length)})` },
          ...props.projects.map((p) => ({
            value: p.dir,
            label: p.name,
            title: `${p.name}（${String(p.count)} 份成稿）`,
            badge: String(p.count),
          })),
        ],
        onChange: (v: string) => setProjFilter(v),
      }),
    ),
    h(UiFilterPills<ExportFilterKey>, {
      value: filterKey,
      scrollable: true,
      ariaLabel: '按成稿来源与格式筛选',
      className: 'sw-orig-kinds-hs',
      options: EXPORT_FILTER_OPTIONS.map((opt) => ({
        value: opt.key,
        label: opt.label,
      })),
      onChange: setFilterKey,
    }),
  )

  const expListWrapEl = h('div', { className: 'sw-nlm-listwrap' },
    h('div', { ref: listRef, className: 'sw-nlm-list' },
      props.loading
        ? h(UiEmptyState, { compact: true, title: '正在汇总各项目导出成稿…' })
        : filteredItems.length === 0
          ? h(UiEmptyState, {
            compact: true,
            title: props.items.length === 0 ? '暂无项目导出成稿' : '暂无匹配筛选条件的项目成稿',
            description: props.items.length === 0
              ? '在任意项目执行合稿导出或生成配套材料后，成品会自动汇总于此。'
              : undefined,
          })
          : letterBuckets.map((b) => h('div', { key: 'expaz-' + b.letter, className: 'sw-nlm-azsec' },
            h('div', { className: 'sw-nlm-azsec-h', 'data-exp-az': b.letter },
              h('span', { className: 'sw-nlm-azsec-l' }, b.letter),
              h('span', { className: 'sw-nlm-azsec-c' }, String(b.items.length)),
            ),
            ...b.items.map((it) => {
              const badge = originalKindBadgeMeta(it.kind)
              const catLabel = it.category === 'assemble' ? '合稿' : '配套材料'
              const rowMenuOpen = rowMenuKey === it.key
              const rowConfirmDel = rowDeleteConfirmKey === it.key
              const selectRow = (): void => {
                setActiveKey(it.key)
                if (props.isCompactMobile) props.onMobilePaneChange('detail')
              }
              return h('div', {
                key: it.key,
                role: 'button',
                tabIndex: 0,
                className: 'sw-nlm-row sw-orig-row' + (activeKey === it.key ? ' on' : ''),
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
                      text: it.fileName,
                      title: it.fileName,
                    }),
                  ),
                  h('span', { className: 'sw-orig-row-sub' },
                    h('span', { className: 'sw-orig-proj-pill', title: it.projectName },
                      h(AutoScrollText, {
                        as: 'span',
                        pill: true,
                        text: it.projectName,
                        title: it.projectName,
                      }),
                    ),
                    h('span', { className: 'sw-orig-cat-pill' + (it.category === 'deliverable' ? ' is-deliv' : '') }, catLabel),
                    h('span', null, formatOriginalBytes(it.bytes)),
                    h('span', null, fmtLocalFull(it.mtime)),
                  ),
                ),
                h(SplitRowMoreMenu, {
                  open: rowMenuOpen,
                  onToggle: () => {
                    setRowDeleteConfirmKey('')
                    setRowMenuKey((cur) => (cur === it.key ? '' : it.key))
                  },
                  onClose: () => { setRowMenuKey(''); setRowDeleteConfirmKey('') },
                  ariaLabel: '更多成稿操作',
                  title: '更多操作',
                },
                  !rowConfirmDel
                    ? h('button', {
                      type: 'button',
                      role: 'menuitem',
                      className: 'sw-split-more-item danger',
                      disabled: deleting,
                      onClick: () => setRowDeleteConfirmKey(it.key),
                    }, '删除成稿')
                    : h('div', { className: 'sw-split-more-confirm', role: 'alert' },
                      h('div', { className: 'sw-split-more-confirm-t' }, '确认删除该导出成稿？'),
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
                          onClick: () => setRowDeleteConfirmKey(''),
                        }, '取消'),
                      ),
                    ),
                ),
              )
            }),
          )),
    ),
    filteredItems.length > 0 && !props.loading
      ? h(SplitModalAzRail, {
        availableLetters: availableLetterSet,
        activeLetter,
        hudLetter: azHudLetter,
        ariaLabel: '项目成稿首字母快速索引',
        onSelectLetter: jumpToLetter,
      })
      : null,
  )

  return h('div', { className: 'sw-nlm' },
    props.err !== '' ? h('div', { className: 'sw-err', style: { margin: props.isCompactMobile ? '8px 14px' : '0' } }, props.err) : null,
    !props.isCompactMobile
      ? h(SplitModalFrame, {
        sideTitle: props.desktopSideTitle,
        sideActions: props.desktopSideActions,
        sideTop: [props.desktopSideSeg ?? props.desktopSideTop, expFiltersEl],
        sideBody: expListWrapEl,
        mainEmpty: activeItem == null,
        mainHeaderLeft: activeItem != null ? renderExportTitleMetaContent() : undefined,
        mainHeaderLeftClassName: 'sw-nlm-sticky-l',
        mainHeaderActions: activeItem != null ? renderExportPrimaryActs() : undefined,
        mainHeaderActionsClassName: 'sw-orig-det-acts',
        winControls: props.desktopWinControls,
        body: renderPreviewArea(),
        bodyOverlay: activeItem != null && preview?.kind === 'markdown'
          ? h(FloatingHoverPill, { key: 'exp-zoom-pill', ariaLabel: '纸面缩放控制' },
            h(UnifiedPaperZoomBar, {
              zoom: paperZoom,
              onChangeZoom: (next) => setPaperZoom(clampPaperZoom(next)),
              ariaLabel: '纸面缩放控制',
              selectAriaLabel: '纸面缩放比例',
            }),
          )
          : undefined,
      })
      : h('div', { className: 'sw-nlm-body' + (props.isCompactMobile ? ' sw-mob-single' : '') },
        props.mobilePane === 'list'
          ? h('div', { className: 'sw-nlm-left' }, expFiltersEl, expListWrapEl)
          : h('div', { className: 'sw-nlm-edit' },
            activeItem != null
              ? h('div', { key: 'sticky', className: 'sw-nlm-sticky sw-orig-sticky' },
                h('div', { className: 'sw-nlm-sticky-l' }, renderExportTitleMetaContent()),
                h('div', { className: 'sw-orig-det-acts' },
                  renderExportPrimaryActs(),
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
                    ariaLabel: '更多成稿操作',
                    title: '更多操作',
                  },
                    !confirmDel
                      ? h('button', {
                        type: 'button',
                        role: 'menuitem',
                        className: 'sw-split-more-item danger',
                        disabled: deleting,
                        onClick: () => setConfirmDel(true),
                      }, '删除成稿')
                      : h('div', { className: 'sw-split-more-confirm', role: 'alert' },
                        h('div', { className: 'sw-split-more-confirm-t' }, '确认删除该导出成稿？'),
                        h('div', { className: 'sw-split-more-confirm-acts' },
                          h('button', {
                            type: 'button',
                            className: 'sw-mini danger',
                            disabled: deleting,
                            onClick: () => {
                              setDetailMenuOpen(false)
                              void handleDelete()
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
              )
              : null,
            renderPreviewArea(),
          ),
      ),
  )
}
