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
import { ArtPreview } from './mdview.js'
import {
  formatOriginalBytes,
  originalKindBadgeMeta,
  originalKindLabel,
} from './originals-logic.js'
import { HScrollBar, fmtLocalFull } from './ui-shared.js'
import { SpreadsheetPreview } from './spreadsheet-preview.js'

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
  const [confirmDel, setConfirmDel] = useState(false)
  const [openingSystem, setOpeningSystem] = useState(false)
  const openCoolTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => () => {
    if (openCoolTimerRef.current != null) clearTimeout(openCoolTimerRef.current)
  }, [])

  const terms = useMemo(() => splitKnowledgeSearchTerms(q), [q])
  const filteredItems = useMemo(() => {
    return props.items.filter((it) => {
      if (projFilter !== '' && it.projectDir !== projFilter) return false
      if (!matchesExportFilter(it, filterKey)) return false
      return matchesExportSearch(it, terms)
    })
  }, [props.items, projFilter, filterKey, terms])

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
        props.toast(String(j.error ?? '归档到原件库失败'))
        return
      }
      props.onArchivedToOriginals(j.item)
      props.toast(
        j.duplicateOf != null
          ? `已归档至原件库（提示：原件库中已有相同内容文件「${j.duplicateOf.title}」）`
          : `已归档至原件库：「${j.item.title}」`,
      )
    } catch (e) {
      props.toast('归档失败：' + (e instanceof Error ? e.message : String(e)))
    } finally {
      setArchiving(false)
    }
  }

  const handleDelete = async (): Promise<void> => {
    if (activeItem == null || deleting) return
    setDeleting(true)
    try {
      const victim = activeItem
      const j = await apiPost<{ ok?: boolean; deleted?: string; error?: string }>(
        API + '/originals/export-delete',
        { dialog: victim.projectDir, rel: victim.rel },
      )
      if (j.ok !== true) {
        props.toast(String(j.error ?? '删除成稿失败'))
        return
      }
      setConfirmDel(false)
      await props.onReloadExports()
      if (props.isCompactMobile) props.onMobilePaneChange('list')
      props.toast(`已删除项目成稿「${victim.fileName}」`)
    } catch (e) {
      props.toast('删除成稿失败：' + (e instanceof Error ? e.message : String(e)))
    } finally {
      setDeleting(false)
    }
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
      return h('div', { className: 'sw-nlm-empty' }, '从左侧选择一份项目成稿即可在线预览、下载或一键归档到原件库')
    }
    if (previewLoading) {
      return h('div', { className: 'sw-nlm-empty' }, '正在加载成稿在线预览…')
    }
    if (previewErr !== '') {
      return h('div', { className: 'sw-orig-prev-wrap' },
        h('div', { className: 'sw-err', role: 'alert' }, previewErr),
      )
    }
    if (preview == null) return null

    if (preview.kind === 'pdf') {
      return h('div', { className: 'sw-orig-prev-wrap' },
        h('div', { className: 'sw-orig-pdf-wrap' },
          h('div', { className: 'sw-orig-prev-bar' },
            h('span', null, '如浏览器内无法直接显示 PDF，可点右侧新标签打开或下载查看'),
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
            title: activeItem.fileName,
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
      return h('div', { className: 'sw-orig-prev-wrap sw-orig-paper-canvas' },
        preview.truncated === true
          ? h('div', { className: 'sw-orig-trunc-bar sw-orig-paper-trunc' },
            h('span', null, '成稿正文较长，在线预览已截断展示前段内容，完整版请使用系统打开或下载查看。'),
            h('div', { className: 'sw-orig-trunc-acts' },
              hasAnyBridge
                ? h('button', {
                  type: 'button',
                  className: 'sw-mini pri',
                  disabled: openingSystem,
                  onClick: () => { void openExportWithSystem('share') },
                }, openingSystem ? '打开中…' : '系统预览 / 分享')
                : (!isMobileShareEnv
                  ? h('button', {
                    type: 'button',
                    className: 'sw-mini pri',
                    disabled: openingSystem,
                    onClick: () => { void openExportWithSystem('preview') },
                  }, openingSystem ? '打开中…' : '用本机程序打开')
                  : null),
              h('a', { className: 'sw-mini', href: downloadUrl, download: activeItem.fileName }, '下载成稿'),
            ),
          )
          : null,
        h('div', { className: 'sw-orig-paper-card sw-orig-md-paper' },
          h(ArtPreview, {
            text: preview.markdown ?? '',
            dir: '',
            onPreview: props.onPreviewImage == null ? undefined : (src) => props.onPreviewImage?.(src),
          }),
        ),
      )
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
            ? h('button', {
              type: 'button',
              className: 'sw-btn pri',
              disabled: openingSystem,
              onClick: () => { void openExportWithSystem('share') },
            }, openingSystem ? '正在打开…' : '系统预览 / 分享')
            : (!isMobileShareEnv
              ? h('button', {
                type: 'button',
                className: 'sw-btn pri',
                disabled: openingSystem,
                onClick: () => { void openExportWithSystem('preview') },
              }, openingSystem ? '正在打开…' : '用本机程序打开')
              : null),
          h('a', {
            className: hasAnyBridge || !isMobileShareEnv ? 'sw-btn' : 'sw-btn pri',
            href: downloadUrl,
            download: activeItem.fileName,
          }, '下载成稿查看'),
        ),
      ),
    )
  }

  return h('div', { className: 'sw-nlm' },
    props.err !== '' ? h('div', { className: 'sw-err', style: { margin: '8px 14px' } }, props.err) : null,
    h('div', { className: 'sw-nlm-body' },
      (!props.isCompactMobile || props.mobilePane === 'list')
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
                placeholder: '搜索成稿名或项目名…',
                'aria-label': '搜索项目成稿',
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
            h('select', {
              className: 'sw-orig-exp-sel',
              value: projFilter,
              'aria-label': '按项目筛选成稿',
              onChange: (e: { target: { value: string } }) => setProjFilter(e.target.value),
            },
              h('option', { value: '' }, `全部项目 (${String(props.projects.length)})`),
              ...props.projects.map((p) => h('option', { key: p.dir, value: p.dir }, `${p.name} (${String(p.count)})`)),
            ),
            h(HScrollBar, {
              className: 'sw-orig-kinds-hs',
              innerClassName: 'sw-orig-kinds-in',
              size: 'none',
              fadeBg: 'var(--sw-card, #ffffff)',
              role: 'tablist',
              'aria-label': '按成稿来源与格式筛选',
            },
              ...EXPORT_FILTER_OPTIONS.map((opt) => h('button', {
                key: 'ef-' + opt.key,
                type: 'button',
                role: 'tab',
                'aria-selected': filterKey === opt.key,
                className: 'sw-orig-kind-pill' + (filterKey === opt.key ? ' on' : ''),
                onClick: () => setFilterKey(opt.key),
              }, opt.label)),
            ),
          ),
          h('div', { className: 'sw-nlm-list' },
            props.loading
              ? h('div', { className: 'sw-dim', style: { padding: '24px', textAlign: 'center' } }, '正在汇总各项目导出成稿…')
              : filteredItems.length === 0
                ? h('div', { className: 'sw-dim', style: { padding: '24px 14px', textAlign: 'center', lineHeight: 1.6 } },
                  props.items.length === 0
                    ? '暂无项目导出成稿。在任意项目执行合稿导出或生成配套材料后，成品会自动汇总于此。'
                    : '暂无匹配筛选条件的项目成稿',
                )
                : filteredItems.map((it) => {
                  const badge = originalKindBadgeMeta(it.kind)
                  const catLabel = it.category === 'assemble' ? '合稿' : '配套材料'
                  return h('button', {
                    key: it.key,
                    type: 'button',
                    className: 'sw-nlm-row sw-orig-row' + (activeKey === it.key ? ' on' : ''),
                    onClick: () => {
                      setActiveKey(it.key)
                      if (props.isCompactMobile) props.onMobilePaneChange('detail')
                    },
                  },
                    h('span', { className: 'sw-orig-badge ' + badge.cls }, badge.label),
                    h('span', { className: 'sw-orig-row-body' },
                      h('span', { className: 'sw-orig-row-top' },
                        h('span', { className: 'sw-orig-row-title', title: it.fileName }, it.fileName),
                      ),
                      h('span', { className: 'sw-orig-row-sub' },
                        h('span', { className: 'sw-orig-proj-pill', title: it.projectName }, it.projectName),
                        h('span', { className: 'sw-orig-cat-pill' + (it.category === 'deliverable' ? ' is-deliv' : '') }, catLabel),
                        h('span', null, formatOriginalBytes(it.bytes)),
                        h('span', null, fmtLocalFull(it.mtime)),
                      ),
                    ),
                  )
                }),
          ),
        )
        : null,

      (!props.isCompactMobile || props.mobilePane === 'detail')
        ? h('div', { className: 'sw-nlm-edit' },
          activeItem != null
            ? h('div', { className: 'sw-nlm-sticky sw-orig-sticky' },
              h('div', { className: 'sw-nlm-sticky-l' },
                h('div', { className: 'sw-orig-sticky-top' },
                  h('span', { className: 'sw-orig-badge ' + originalKindBadgeMeta(activeItem.kind).cls }, originalKindBadgeMeta(activeItem.kind).label),
                  h('span', { className: 'sw-orig-exp-title', title: activeItem.fileName }, activeItem.fileName),
                  h('span', { className: 'sw-orig-proj-pill', title: activeItem.projectName }, activeItem.projectName),
                  h('span', { className: 'sw-orig-cat-pill' + (activeItem.category === 'deliverable' ? ' is-deliv' : '') },
                    activeItem.category === 'assemble' ? '方案合稿' : '配套材料'),
                ),
                h('div', { className: 'sw-orig-meta-row' },
                  h('span', {
                    className: 'sw-orig-meta-txt',
                    title: `${activeItem.rel} · ${originalKindLabel(activeItem.kind)} · ${formatOriginalBytes(activeItem.bytes)} · 导出于 ${fmtLocalFull(activeItem.mtime)}`,
                  }, `${activeItem.rel} · ${originalKindLabel(activeItem.kind)} · ${formatOriginalBytes(activeItem.bytes)} · 导出于 ${fmtLocalFull(activeItem.mtime)}`),
                ),
              ),
              h('div', { className: 'sw-orig-det-acts' },
                hasDirectShare && hasPreviewBridge
                  ? [
                    h('button', {
                      key: 'exp-sys-preview',
                      type: 'button',
                      className: 'sw-btn',
                      disabled: openingSystem,
                      title: '使用系统文档预览打开完整成稿',
                      onClick: () => { void openExportWithSystem('preview') },
                    }, openingSystem ? '打开中…' : '系统预览'),
                    h('button', {
                      key: 'exp-sys-share',
                      type: 'button',
                      className: 'sw-btn',
                      disabled: openingSystem,
                      title: '通过系统分享面板转发该成稿',
                      onClick: () => { void openExportWithSystem('share') },
                    }, '分享'),
                  ]
                  : (hasAnyBridge
                    ? h('button', {
                      type: 'button',
                      className: 'sw-btn',
                      disabled: openingSystem,
                      title: '使用系统文档预览查看完整成稿，并可在预览窗左下角直接分享',
                      onClick: () => { void openExportWithSystem('share') },
                    }, openingSystem ? '打开中…' : '预览 / 分享')
                    : (!isMobileShareEnv
                      ? h('button', {
                        type: 'button',
                        className: 'sw-btn',
                        disabled: openingSystem,
                        title: '使用本机默认程序打开成稿',
                        onClick: () => { void openExportWithSystem('preview') },
                      }, openingSystem ? '打开中…' : '打开')
                      : null)),
                h('a', {
                  className: 'sw-btn',
                  href: downloadUrl,
                  download: activeItem.fileName,
                }, '下载'),
                h('button', {
                  type: 'button',
                  className: 'sw-btn pri',
                  disabled: archiving,
                  title: '将该导出成稿复制一份归档到全局原件库，便于跨项目节点挂载与工作台助手引用',
                  onClick: () => { void handleArchive() },
                }, archiving ? '归档中…' : '归档到原件库'),
                confirmDel
                  ? h('span', { className: 'sw-inline-confirm' },
                    h('button', {
                      type: 'button',
                      className: 'sw-mini danger',
                      disabled: deleting,
                      onClick: () => { void handleDelete() },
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
                    className: 'sw-mini sw-orig-del-btn',
                    disabled: deleting,
                    onClick: () => setConfirmDel(true),
                  }, '删除'),
              ),
            )
            : null,

          renderPreviewArea(),
        )
        : null,
    ),
  )
}
