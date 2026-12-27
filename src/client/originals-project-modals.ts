/**
 * 项目节点侧全局原件关联组件（阶段三：零拷贝挂载 `orig:<id>`）：
 *  1. OriginalMultiPickerSheet：紧凑型全局原件多选弹窗（支持关键词/拼音首字母搜索、类型胶囊快筛、标签快筛与多选勾选）；
 *  2. UnitOriginalRefsSection：章节「节点配置 → 本地文件」内参考原件关联区（与 UnitKnowledgeRefsSection 视觉完全对齐，
 *     支持彩色类型徽章 + 标题 + 原文件名 + 体积 + 点击预览/下载原件 + × 一键解绑 + 从全局原件库选择）。
 */
import { createElement as h, useEffect, useMemo, useRef, useState } from 'react'
import type { OriginalItemMeta, OriginalListResponse, OriginalPreviewResponse } from '../api.js'
import { API, apiGet, apiPost } from './http.js'
import { kbPinyinInitialsSequenceOf, splitKnowledgeSearchTerms } from './knowledge-logic.js'
import { OriginalCoverDocPreview, OriginalSlideDeckPreview } from './original-rich-preview.js'
import { OriginalPdfPreview } from './originals-pdf-preview.js'
import { SpreadsheetPreview } from './spreadsheet-preview.js'
import { compareTextByPinyin } from './node-manager-dialogs.js'
import {
  ORIGINAL_KIND_FILTER_OPTIONS,
  formatOriginalBytes,
  matchesOriginalKindFilter,
  originalKindBadgeMeta,
} from './originals-logic.js'
import { UiBadge } from './ui-primitives.js'
import { UnifiedPaperZoomBar, clampPaperZoom, usePaperWheelZoom } from './unified-doc-shell.js'
import { UnifiedPaperDocumentPreview, useEffectiveDocFormat } from './unified-paper-preview.js'
import {
  ImageLightbox,
  InfoHelpButton,
  SW_LIBRARY_MUTATED_EVENT,
  Sheet,
  useMobileNarrow,
  type MaterialCard,
} from './ui-shared.js'

function matchesOriginalSearchTerms(it: OriginalItemMeta, terms: readonly string[]): boolean {
  if (terms.length === 0) return true
  const rawHay = [it.title, it.fileName, it.note, ...(it.tags ?? [])].join(' ').toLowerCase()
  const pyHay = [
    kbPinyinInitialsSequenceOf(it.title),
    kbPinyinInitialsSequenceOf(it.fileName),
    ...(it.tags ?? []).map((tg) => kbPinyinInitialsSequenceOf(tg)),
  ].join(' ')
  for (const t of terms) {
    if (!rawHay.includes(t) && !pyHay.includes(t)) return false
  }
  return true
}

function compareOriginalsByPinyin(a: OriginalItemMeta, b: OriginalItemMeta): number {
  return compareTextByPinyin(a.title, b.title) || a.id.localeCompare(b.id)
}

/* ---------------- 轻量原件在线预览弹窗（从节点原件列表直达预览/下载） ---------------- */

export function QuickOriginalPreviewSheet(props: {
  item: OriginalItemMeta
  projectDir?: string
  onClose: () => void
}): unknown {
  const isCompactMobile = useMobileNarrow(768)
  const [preview, setPreview] = useState<OriginalPreviewResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [err, setErr] = useState('')
  const [lightboxUrl, setLightboxUrl] = useState('')
  const [paperZoom, setPaperZoom] = useState<number>(1)
  const mdPaperCanvasRef = useRef<HTMLDivElement | null>(null)
  const { docFormat, padStyle } = useEffectiveDocFormat(props.projectDir ?? '')

  usePaperWheelZoom(mdPaperCanvasRef, {
    enabled: !isCompactMobile && preview?.kind === 'markdown',
    onZoomDelta: (delta) => setPaperZoom((z) => clampPaperZoom(z + delta)),
    deps: [props.item.id, preview?.kind, isCompactMobile],
  })

  useEffect(() => {
    let alive = true
    setLoading(true)
    setErr('')
    void apiGet<OriginalPreviewResponse & { error?: string }>(
      `${API}/originals/preview?id=${encodeURIComponent(props.item.id)}`,
    ).then((j) => {
      if (!alive) return
      if (j.ok === true) setPreview(j)
      else setErr(String(j.error ?? '加载文件预览失败'))
    }).catch((e: unknown) => {
      if (alive) setErr(e instanceof Error ? e.message : String(e))
    }).finally(() => {
      if (alive) setLoading(false)
    })
    return () => { alive = false }
  }, [props.item.id])

  const badge = originalKindBadgeMeta(props.item.kind)
  const downloadUrl = `${API}/originals/file?id=${encodeURIComponent(props.item.id)}&download=1`
  const mdTruncBarEl = preview?.kind === 'markdown' && preview.truncated === true
    ? h('div', {
      className: 'sw-orig-trunc-bar' + (isCompactMobile ? '' : ' sw-orig-paper-trunc'),
      role: 'status',
    }, preview.note || '原文档内容较长，在线预览已展示前段内容，查看完整版可点击右上角「下载文件」。')
    : null

  return h(Sheet, {
    title: props.item.title,
    sub: `${props.item.fileName} · ${formatOriginalBytes(props.item.bytes)}`,
    wide: true,
    wrapClassName: 'sw-asm-over',
    onClose: props.onClose,
    headAction: h('div', { style: { display: 'inline-flex', alignItems: 'center', gap: '8px' } },
      !isCompactMobile && preview?.kind === 'markdown'
        ? h(UnifiedPaperZoomBar, {
          zoom: paperZoom,
          onChangeZoom: (next) => setPaperZoom(clampPaperZoom(next)),
          ariaLabel: '纸面缩放控制',
          selectAriaLabel: '纸面缩放比例',
        })
        : null,
      h('a', {
        href: downloadUrl,
        download: props.item.fileName,
        className: 'sw-uip-btn is-soft is-sm',
      }, '下载文件'),
    ),
  },
    h('div', { style: { padding: '14px 18px', display: 'flex', flexDirection: 'column', gap: '12px', maxHeight: '76vh', overflow: 'auto' } },
      h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', fontSize: '12.5px' } },
        h('span', { className: 'sw-orig-badge ' + badge.cls }, badge.label),
        h('span', { className: 'sw-dim' }, props.item.fileName),
        h('span', { className: 'sw-dim' }, formatOriginalBytes(props.item.bytes)),
        ...(props.item.tags ?? []).map((tg) => h(UiBadge, { key: 'ptg-' + tg, tone: 'blue', size: 'xs' }, tg)),
      ),
      loading
        ? h('div', { className: 'sw-dim', style: { padding: '24px', textAlign: 'center' } }, '正在加载文件预览…')
        : err !== ''
          ? h('div', { className: 'sw-err', role: 'alert' }, err)
          : preview == null
            ? null
            : preview.kind === 'image'
              ? h('div', {
                className: 'sw-orig-img-stage is-checker',
                onClick: () => setLightboxUrl(preview.previewImageUrl ?? preview.fileUrl),
              },
                h('img', {
                  src: preview.previewImageUrl ?? preview.fileUrl,
                  alt: props.item.title,
                }),
              )
              : preview.kind === 'pdf'
                ? h(OriginalPdfPreview, {
                  fileUrl: preview.fileUrl,
                  inlineUrl: `${API}/originals/file?id=${encodeURIComponent(props.item.id)}`,
                  downloadUrl,
                  fileName: props.item.fileName,
                  title: props.item.title,
                  isCompactMobile,
                  wrapped: false,
                })
                : preview.kind === 'spreadsheet'
                  ? h(SpreadsheetPreview, {
                    sheets: preview.sheets ?? [],
                    fileName: props.item.fileName,
                    downloadUrl,
                  })
                  : preview.kind === 'coverdoc'
                    ? h(OriginalCoverDocPreview, {
                      lines: preview.coverLines ?? [],
                      docFormat: preview.extractedFormat ?? docFormat,
                      isCompactMobile,
                      className: 'is-quick',
                    })
                    : preview.kind === 'slide' && preview.slideDeck != null
                      ? h(OriginalSlideDeckPreview, {
                        deck: preview.slideDeck,
                        mediaHash: preview.slideMediaHash,
                        warnings: preview.slideWarnings,
                        isCompactMobile,
                        className: 'is-quick',
                      })
                      : preview.kind === 'markdown'
                        ? h(UnifiedPaperDocumentPreview, {
                          markdown: preview.markdown ?? '',
                          onPreviewImage: (src) => setLightboxUrl(src),
                          docFormat: preview.extractedFormat ?? docFormat,
                          padStyle: preview.extractedFormat != null ? undefined : padStyle,
                          frontCoverLines: preview.coverLines,
                          isCompactMobile,
                          zoom: paperZoom,
                          dir: '',
                          headerNode: mdTruncBarEl,
                          canvasRef: mdPaperCanvasRef,
                          className: 'is-quick',
                        })
                    : preview.kind === 'text'
                      ? h('pre', { className: 'sw-orig-text-pre' }, preview.text ?? '')
                      : h('div', { className: 'sw-orig-unsup-card' },
                        h('div', { className: 'sw-orig-unsup-title' }, props.item.fileName),
                        h('div', { className: 'sw-orig-unsup-tip' }, preview.note ?? '该文件格式暂不支持在线预览，请点击右上角「下载文件」查看。'),
                      ),
    ),
    lightboxUrl !== ''
      ? h(ImageLightbox, {
        src: lightboxUrl,
        alt: props.item.fileName,
        onClose: () => setLightboxUrl(''),
      })
      : null,
  )
}

/* ---------------- 1. 紧凑型全局原件多选弹窗 ---------------- */

export function OriginalMultiPickerSheet(props: {
  title?: string
  sub?: string
  selectedIds: string[]
  items?: OriginalItemMeta[]
  confirmText?: string
  busy?: boolean
  onConfirm: (nextIds: string[]) => void | Promise<void>
  onClose: () => void
}): unknown {
  const [loadedItems, setLoadedItems] = useState<OriginalItemMeta[]>(props.items ?? [])
  const [loading, setLoading] = useState(props.items == null)
  const [draftIds, setDraftIds] = useState<string[]>(() => [...new Set(props.selectedIds)])
  const [q, setQ] = useState('')
  const [kindFilter, setKindFilter] = useState('all')
  const [tagFilter, setTagFilter] = useState('')

  useEffect(() => {
    if (props.items != null) {
      setLoadedItems(props.items)
      setLoading(false)
      return
    }
    let alive = true
    const fetchList = (): void => {
      setLoading(true)
      void apiGet<OriginalListResponse & { error?: string }>(API + '/originals/list')
        .then((j) => {
          if (!alive) return
          if (j.ok === true && Array.isArray(j.items)) setLoadedItems(j.items)
        })
        .catch(() => {})
        .finally(() => { if (alive) setLoading(false) })
    }
    fetchList()
    if (typeof window !== 'undefined') window.addEventListener(SW_LIBRARY_MUTATED_EVENT, fetchList)
    return () => {
      alive = false
      if (typeof window !== 'undefined') window.removeEventListener(SW_LIBRARY_MUTATED_EVENT, fetchList)
    }
  }, [props.items])

  const allTags = useMemo(() => {
    const counts = new Map<string, number>()
    for (const it of loadedItems) {
      for (const tg of it.tags ?? []) counts.set(tg, (counts.get(tg) ?? 0) + 1)
    }
    return [...counts.entries()].sort((a, b) => compareTextByPinyin(a[0], b[0]))
  }, [loadedItems])

  const terms = useMemo(() => splitKnowledgeSearchTerms(q), [q])
  const filtered = useMemo(() => {
    return loadedItems
      .filter((it) => {
        if (!matchesOriginalKindFilter(it.kind, kindFilter)) return false
        if (tagFilter !== '' && !(it.tags ?? []).includes(tagFilter)) return false
        return matchesOriginalSearchTerms(it, terms)
      })
      .sort(compareOriginalsByPinyin)
  }, [loadedItems, kindFilter, tagFilter, terms])

  const toggle = (id: string): void => {
    setDraftIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))
  }

  const sheetTitle = props.title ?? '从文件库选择（零拷贝只读关联）'
  const helpSub = props.sub ?? '勾选后将文件库中的文件以只读引用（orig:<id>）挂载到当前节点，不复制文件；派工时自动放行给写手读取（含高清原图直接复用）。'

  return h(Sheet, {
    title: sheetTitle,
    wrapClassName: 'sw-asm-over',
    onClose: () => { if (props.busy !== true) props.onClose() },
    headAction: h(InfoHelpButton, {
      title: sheetTitle + '说明',
      align: 'right',
      items: [helpSub],
    }),
    footer: h('div', { className: 'sw-sheet-f' },
      h('span', { className: 'sw-hint' }, `已选 ${String(draftIds.length)} 份文件`),
      draftIds.length > 0
        ? h('button', {
          type: 'button',
          className: 'sw-mini',
          disabled: props.busy === true,
          onClick: () => setDraftIds([]),
        }, '清空已选')
        : null,
      h('span', { className: 'sw-grow' }),
      h('button', {
        type: 'button',
        className: 'sw-btn',
        disabled: props.busy === true,
        onClick: props.onClose,
      }, '取消'),
      h('button', {
        type: 'button',
        className: 'sw-btn pri',
        disabled: props.busy === true,
        onClick: () => { void props.onConfirm(draftIds) },
      }, props.busy === true ? '保存中…' : (props.confirmText ?? '确认关联')),
    ),
  },
    h('div', { style: { padding: '14px 18px', display: 'flex', flexDirection: 'column', gap: '10px', maxHeight: '66vh', overflow: 'auto' } },
      h('input', {
        className: 'sw-input',
        value: q,
        placeholder: '搜索文件标题 / 文件名 / 标签 / 拼音首字母…',
        'aria-label': '搜索文件库',
        onChange: (e: { target: { value: string } }) => setQ(e.target.value),
      }),
      h('div', { className: 'sw-orig-pick-kinds', role: 'tablist', 'aria-label': '按文件类型筛选' },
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
        ? h('div', { className: 'sw-kb-sec-pills', role: 'tablist', 'aria-label': '按标签快筛' },
          h('button', {
            key: '__all__',
            type: 'button',
            className: 'sw-kb-sec-pill' + (tagFilter === '' ? ' on' : ''),
            onClick: () => setTagFilter(''),
          }, `全部标签 (${String(loadedItems.length)})`),
          ...allTags.map(([tg, cnt]) => h('button', {
            key: 'oftg-' + tg,
            type: 'button',
            className: 'sw-kb-sec-pill' + (tagFilter === tg ? ' on' : ''),
            onClick: () => setTagFilter(tagFilter === tg ? '' : tg),
          }, `${tg} (${String(cnt)})`)),
        )
        : null,
      loading
        ? h('div', { className: 'sw-dim', style: { padding: '18px', textAlign: 'center' } }, '正在读取文件库…')
        : filtered.length === 0
          ? h('div', { className: 'sw-dim', style: { padding: '18px', textAlign: 'center' } },
            loadedItems.length === 0
              ? '文件库暂无文件，请先前往『文件管理』上传文件。'
              : '没有匹配的文件')
          : filtered.map((it) => {
            const on = draftIds.includes(it.id)
            const badge = originalKindBadgeMeta(it.kind)
            return h('div', {
              key: 'omp-' + it.id,
              className: 'sw-kb-pickcard' + (on ? ' on' : ''),
              onClick: () => toggle(it.id),
            },
              h('div', { className: 'sw-kb-pickcard-h' },
                h('input', { type: 'checkbox', checked: on, onChange: () => {} }),
                h('span', { className: 'sw-orig-badge ' + badge.cls }, badge.label),
                h('span', {
                  className: 'sw-orig-pick-title sw-mq-wrap is-inline',
                  'data-sw-mq-auto': '1',
                  title: it.title,
                }, h('span', { className: 'sw-mq-inner' }, it.title)),
                h('span', { className: 'sw-dim' }, formatOriginalBytes(it.bytes)),
              ),
              h('div', { className: 'sw-kb-pickcard-sum' },
                it.note !== '' ? `${it.fileName} · ${it.note}` : it.fileName,
              ),
              (it.tags?.length ?? 0) > 0
                ? h('div', { className: 'sw-kb-pickcard-meta' },
                  ...(it.tags ?? []).map((tg) => h('span', { key: tg, className: 'sw-nlm-tag', title: tg },
                    h('span', { className: 'sw-mq-wrap is-inline sw-pill-mq', 'data-sw-mq-auto': '1' },
                      h('span', { className: 'sw-mq-inner' }, tg),
                    ),
                  )))
                : null,
            )
          }),
    ),
  )
}

/* ---------------- 2. 节点配置面板内「关联全局参考原件（零拷贝只读）」 ---------------- */

export function UnitOriginalRefsSection(props: {
  dir: string
  unitId: string
  inputs?: string[]
  mats: MaterialCard[]
  toast: (s: string) => void
  onChanged: () => void
}): unknown {
  const boundIds = useMemo(() => {
    const fromInputs = (props.inputs ?? [])
      .filter((x) => typeof x === 'string' && x.startsWith('orig:'))
      .map((x) => x.slice(5).trim())
      .filter((x) => x !== '')
    if (fromInputs.length > 0) return [...new Set(fromInputs)]
    return [...new Set(
      (props.mats ?? [])
        .filter((m) => (m.rel ?? '').startsWith('orig:'))
        .map((m) => m.rel.slice(5).trim())
        .filter((x) => x !== ''),
    )]
  }, [props.inputs, props.mats])

  const [origItems, setOrigItems] = useState<OriginalItemMeta[]>([])
  const [pickerOpen, setPickerOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const [previewItem, setPreviewItem] = useState<OriginalItemMeta | null>(null)

  const refreshOriginals = (): void => {
    if (boundIds.length === 0) return
    void apiGet<OriginalListResponse>(API + '/originals/list')
      .then((j) => {
        if (j.ok === true && Array.isArray(j.items)) setOrigItems(j.items)
      })
      .catch(() => {})
  }

  useEffect(() => {
    refreshOriginals()
    const onMut = (): void => { refreshOriginals() }
    if (typeof window !== 'undefined') window.addEventListener(SW_LIBRARY_MUTATED_EVENT, onMut)
    return () => {
      if (typeof window !== 'undefined') window.removeEventListener(SW_LIBRARY_MUTATED_EVENT, onMut)
    }
  }, [boundIds.join(',')])

  const metaById = useMemo(() => new Map(origItems.map((it) => [it.id, it])), [origItems])

  const applyRefs = async (nextIds: string[]): Promise<void> => {
    setSaving(true)
    try {
      const j = await apiPost<{ ok?: boolean; ids?: string[]; error?: string }>(
        API + '/originals/unit-refs',
        { dialog: props.dir, unitId: props.unitId, ids: nextIds },
      )
      if (j.ok !== true) {
        props.toast(String(j.error ?? '更新节点文件关联失败'))
        return
      }
      setPickerOpen(false)
      props.onChanged()
      const cnt = Array.isArray(j.ids) ? j.ids.length : nextIds.length
      props.toast(cnt > 0 ? `本节已关联 ${String(cnt)} 份文件` : '已清空本节文件关联')
    } catch (e) {
      props.toast('更新失败：' + (e instanceof Error ? e.message : String(e)))
    } finally {
      setSaving(false)
    }
  }

  return h('div', { className: 'sw-cfg-lf-sec sw-cfg-lf-sep' },
    h('div', { className: 'sw-cfg-lf-row' },
      h('div', { className: 'sw-cfg-lf-meta' },
        h('div', { className: 'sw-cfg-lf-title' },
          '关联文件库参考文件',
          boundIds.length > 0
            ? h('span', { className: 'sw-cfg-lf-cnt' }, `已关联 ${String(boundIds.length)} 份`)
            : null,
        ),
        h('div', { className: 'sw-form-hint sw-cfg-lf-hint' },
          '零拷贝只读挂载文件库文件（资质证明、政策文件、高清架构图等），派工时自动纳入写手只读参考材料范围。'),
      ),
      h('button', {
        type: 'button',
        className: 'sw-btn',
        disabled: saving,
        onClick: () => setPickerOpen(true),
      }, '从文件库选择'),
    ),

    boundIds.length > 0
      ? h('div', { className: 'sw-kb-unit-list' },
        ...boundIds.map((id) => {
          const meta = metaById.get(id) ?? null
          const mat = (props.mats ?? []).find((m) => m.rel === 'orig:' + id)
          const badge = meta != null ? originalKindBadgeMeta(meta.kind) : { label: '文件', cls: 'is-other' }
          const title = meta?.title ?? mat?.name ?? id
          const fileName = meta?.fileName ?? mat?.name ?? ''
          const bytes = meta?.bytes ?? mat?.bytes ?? 0
          const missing = meta == null && mat?.exists === false
          const downloadUrl = `${API}/originals/file?id=${encodeURIComponent(id)}&download=1`

          return h('div', {
            key: 'uorig-' + id,
            className: 'sw-kb-ref-row sw-orig-ref-row',
          },
            h('div', { className: 'sw-kb-ref-main' },
              h('span', { className: 'sw-orig-badge ' + badge.cls }, badge.label),
              h('span', { className: 'sw-kb-ref-title sw-mq-wrap is-inline', 'data-sw-mq-auto': '1', title },
                h('span', { className: 'sw-mq-inner' }, title),
              ),
              fileName !== '' && fileName !== title
                ? h('span', { className: 'sw-kb-ref-meta sw-orig-ref-fname sw-mq-wrap is-inline', 'data-sw-mq-auto': '1', title: fileName },
                  h('span', { className: 'sw-mq-inner' }, fileName),
                )
                : null,
              bytes > 0 ? h('span', { className: 'sw-kb-ref-meta' }, formatOriginalBytes(bytes)) : null,
              missing ? h('span', { className: 'sw-nlm-belong' }, '文件已删除') : null,
            ),
            h('div', { className: 'sw-kb-ref-acts' },
              !missing && meta != null
                ? h('button', {
                  type: 'button',
                  className: 'sw-mini',
                  title: '预览或下载该文件',
                  onClick: () => setPreviewItem(meta),
                }, '下载/预览')
                : (!missing
                  ? h('a', {
                    href: downloadUrl,
                    download: fileName || id,
                    className: 'sw-mini',
                    style: { textDecoration: 'none' },
                    title: '下载该文件',
                  }, '下载/预览')
                  : null),
              h('button', {
                type: 'button',
                className: 'sw-mini sw-orig-ref-unbind',
                disabled: saving,
                title: '解除本节对该文件的关联（不删除文件库文件）',
                'aria-label': '解除关联 ' + title,
                onClick: () => { void applyRefs(boundIds.filter((x) => x !== id)) },
              }, '×'),
            ),
          )
        }),
      )
      : null,

    pickerOpen
      ? h(OriginalMultiPickerSheet, {
        title: '从文件库选择参考文件',
        selectedIds: boundIds,
        confirmText: '确认关联',
        busy: saving,
        onConfirm: applyRefs,
        onClose: () => setPickerOpen(false),
      })
      : null,

    previewItem != null
      ? h(QuickOriginalPreviewSheet, {
        item: previewItem,
        projectDir: props.dir,
        onClose: () => setPreviewItem(null),
      })
      : null,
  )
}
