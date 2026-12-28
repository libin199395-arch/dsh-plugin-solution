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
  validateOriginalUploadFile,
} from './originals-logic.js'
import { UiBadge } from './ui-primitives.js'
import { UnifiedPaperZoomBar, clampPaperZoom, usePaperWheelZoom } from './unified-doc-shell.js'
import { UnifiedPaperDocumentPreview, useEffectiveDocFormat } from './unified-paper-preview.js'
import {
  ImageLightbox,
  InfoHelpButton,
  SW_LIBRARY_MUTATED_EVENT,
  Sheet,
  fileDataUrl,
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

/* ---------------- 1. 紧凑型全局原件多选与原地上传弹窗 ---------------- */

export function OriginalMultiPickerSheet(props: {
  title?: string
  sub?: string
  selectedIds: string[]
  items?: OriginalItemMeta[]
  confirmText?: string
  busy?: boolean
  toast?: (s: string) => void
  onConfirm: (nextIds: string[]) => void | Promise<void>
  onClose: () => void
}): unknown {
  const [loadedItems, setLoadedItems] = useState<OriginalItemMeta[]>(props.items ?? [])
  const [loading, setLoading] = useState(props.items == null)
  const [draftIds, setDraftIds] = useState<string[]>(() => [...new Set(props.selectedIds)])
  const [q, setQ] = useState('')
  const [kindFilter, setKindFilter] = useState('all')
  const [tagFilter, setTagFilter] = useState('')
  const [uploading, setUploading] = useState(false)
  const [uploadProgress, setUploadProgress] = useState('')
  const [uploadError, setUploadError] = useState('')
  const [uploadNotice, setUploadNotice] = useState('')
  const [dragOver, setDragOver] = useState(false)

  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const dragDepthRef = useRef(0)
  const selfBroadcastRef = useRef(false)
  const hasLoadedRef = useRef(props.items != null)

  useEffect(() => {
    if (props.items != null) {
      setLoadedItems(props.items)
      hasLoadedRef.current = true
      setLoading(false)
      return
    }
    let alive = true
    const fetchList = (silent: boolean): void => {
      if (!silent && !hasLoadedRef.current) setLoading(true)
      void apiGet<OriginalListResponse & { error?: string }>(API + '/originals/list')
        .then((j) => {
          if (!alive) return
          if (j.ok === true && Array.isArray(j.items)) {
            setLoadedItems(j.items)
            hasLoadedRef.current = true
          }
        })
        .catch(() => {})
        .finally(() => { if (alive) setLoading(false) })
    }
    fetchList(false)
    const onMutated = (): void => {
      if (selfBroadcastRef.current) return
      fetchList(true)
    }
    if (typeof window !== 'undefined') window.addEventListener(SW_LIBRARY_MUTATED_EVENT, onMutated)
    return () => {
      alive = false
      if (typeof window !== 'undefined') window.removeEventListener(SW_LIBRARY_MUTATED_EVENT, onMutated)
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

  const busyAll = props.busy === true || uploading

  const toggle = (id: string): void => {
    if (busyAll) return
    setDraftIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))
  }

  const handleUploadFiles = async (rawList: FileList | File[] | null): Promise<void> => {
    const arr = rawList == null ? [] : Array.from(rawList)
    if (arr.length === 0 || busyAll) return
    setUploadError('')
    setUploadNotice('')

    const validFiles: File[] = []
    const preErrors: string[] = []
    for (const f of arr) {
      const errMsg = validateOriginalUploadFile(f)
      if (errMsg != null) {
        preErrors.push(errMsg)
        props.toast?.(errMsg)
      } else {
        validFiles.push(f)
      }
    }
    if (preErrors.length > 0) setUploadError(preErrors.join('；'))
    if (validFiles.length === 0) return

    setUploading(true)
    let newCount = 0
    let dupCount = 0
    const failErrors: string[] = []
    try {
      for (let i = 0; i < validFiles.length; i += 1) {
        const f = validFiles[i]
        setUploadProgress(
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
          deduplicate: true,
          ...(tagFilter !== '' ? { tags: [tagFilter] } : {}),
        })
        if (j.ok !== true || j.item == null) {
          const msg = `上传「${f.name}」失败：${String(j.error ?? '未知错误')}`
          failErrors.push(msg)
          props.toast?.(msg)
          continue
        }
        const saved = j.item
        if (j.duplicateOf != null) dupCount += 1
        else newCount += 1
        hasLoadedRef.current = true
        setLoading(false)
        setLoadedItems((prev) => {
          const idx = prev.findIndex((x) => x.id === saved.id)
          if (idx >= 0) {
            const next = prev.slice()
            next[idx] = saved
            return next
          }
          return [saved, ...prev]
        })
        setDraftIds((prev) => (prev.includes(saved.id) ? prev : [...prev, saved.id]))
      }

      const combinedErrors = [...preErrors, ...failErrors]
      if (combinedErrors.length > 0) setUploadError(combinedErrors.join('；'))

      const totalOk = newCount + dupCount
      if (totalOk > 0) {
        const okMsg = newCount > 0 && dupCount === 0
          ? `已上传 ${String(newCount)} 份文件并自动勾选`
          : newCount === 0 && dupCount === 1
            ? '已复用文件管理中同内容文件并自动勾选'
            : newCount === 0
              ? `已复用文件管理中 ${String(dupCount)} 份同内容文件并自动勾选`
              : `已上传 ${String(newCount)} 份新文件、复用 ${String(dupCount)} 份同内容文件并自动勾选`
        setUploadNotice(okMsg)
        props.toast?.(okMsg)
        if (typeof window !== 'undefined') {
          selfBroadcastRef.current = true
          try {
            window.dispatchEvent(new CustomEvent(SW_LIBRARY_MUTATED_EVENT))
          } finally {
            selfBroadcastRef.current = false
          }
        }
      }
    } catch (e) {
      const msg = '上传文件失败：' + (e instanceof Error ? e.message : String(e))
      setUploadError([...preErrors, ...failErrors, msg].join('；'))
      props.toast?.(msg)
    } finally {
      setUploading(false)
      setUploadProgress('')
    }
  }

  const isFileDrag = (dt: DataTransfer | null | undefined): boolean => {
    if (dt == null) return false
    if (dt.types != null) {
      const list = Array.from(dt.types)
      if (list.includes('Files')) return true
    }
    return (dt.files?.length ?? 0) > 0
  }

  const onDragEnter = (e: { preventDefault?: () => void; stopPropagation?: () => void; dataTransfer?: DataTransfer | null }): void => {
    if (busyAll || !isFileDrag(e.dataTransfer)) return
    e.preventDefault?.()
    e.stopPropagation?.()
    dragDepthRef.current += 1
    setDragOver(true)
  }

  const onDragOver = (e: { preventDefault?: () => void; stopPropagation?: () => void; dataTransfer?: DataTransfer | null }): void => {
    if (busyAll || !isFileDrag(e.dataTransfer)) return
    e.preventDefault?.()
    e.stopPropagation?.()
    if (e.dataTransfer != null) {
      try { e.dataTransfer.dropEffect = 'copy' } catch { /* ignore */ }
    }
    if (!dragOver) setDragOver(true)
  }

  const onDragLeave = (e: { preventDefault?: () => void; stopPropagation?: () => void }): void => {
    e.preventDefault?.()
    e.stopPropagation?.()
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1)
    if (dragDepthRef.current === 0) setDragOver(false)
  }

  const onDrop = (e: { preventDefault?: () => void; stopPropagation?: () => void; dataTransfer?: DataTransfer | null }): void => {
    e.preventDefault?.()
    e.stopPropagation?.()
    dragDepthRef.current = 0
    setDragOver(false)
    if (busyAll) return
    const files = e.dataTransfer?.files
    if (files != null && files.length > 0) void handleUploadFiles(files)
  }

  const sheetTitle = props.title ?? '选择或上传参考文件（文件管理）'
  const helpSub = props.sub ?? '勾选已有文件或直接上传/拖拽本地文件存入全局「文件管理」，以只读引用（orig:<id>）挂载到当前节点；派工时自动放行给写手读取（含高清原图直接复用）。'

  return h(Sheet, {
    title: sheetTitle,
    wrapClassName: 'sw-asm-over',
    onClose: () => { if (!busyAll) props.onClose() },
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
          disabled: busyAll,
          onClick: () => setDraftIds([]),
        }, '清空已选')
        : null,
      h('span', { className: 'sw-grow' }),
      h('button', {
        type: 'button',
        className: 'sw-btn',
        disabled: busyAll,
        onClick: props.onClose,
      }, '取消'),
      h('button', {
        type: 'button',
        className: 'sw-btn pri',
        disabled: busyAll,
        onClick: () => { void props.onConfirm(draftIds) },
      }, props.busy === true ? '保存中…' : (props.confirmText ?? '确认关联')),
    ),
  },
    h('div', {
      className: 'sw-orig-pick-body',
      onDragEnter,
      onDragOver,
      onDragLeave,
      onDrop,
    },
      h('input', {
        ref: fileInputRef,
        type: 'file',
        multiple: true,
        style: { display: 'none' },
        onChange: (e: { target: { files?: FileList | null; value: string } }) => {
          const files = e.target.files != null ? Array.from(e.target.files) : []
          e.target.value = ''
          if (files.length > 0) void handleUploadFiles(files)
        },
      }),
      h('div', { className: 'sw-orig-pick-toolbar' },
        h('input', {
          className: 'sw-input sw-orig-pick-search',
          value: q,
          placeholder: '搜索文件标题 / 文件名 / 标签 / 拼音首字母…',
          'aria-label': '搜索文件库',
          onChange: (e: { target: { value: string } }) => setQ(e.target.value),
        }),
        h('button', {
          type: 'button',
          className: 'sw-btn pri sw-orig-pick-upbtn',
          disabled: busyAll,
          onClick: () => fileInputRef.current?.click(),
        }, uploading ? (uploadProgress || '上传中…') : '上传本地文件'),
      ),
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
      uploadError !== ''
        ? h('div', { className: 'sw-orig-pick-notice is-err', role: 'alert' }, uploadError)
        : null,
      uploadNotice !== ''
        ? h('div', { className: 'sw-orig-pick-notice is-ok', role: 'status', 'aria-live': 'polite' }, uploadNotice)
        : null,
      loadedItems.length > 0
        ? h('div', { className: 'sw-orig-pick-dropbar' },
          '支持将本地文件拖拽到弹窗任意位置直接上传至「文件管理」并自动勾选（单文件上限 50MB）')
        : null,
      h('div', { className: 'sw-orig-pick-list' },
        loading && loadedItems.length === 0
          ? h('div', { className: 'sw-dim', style: { padding: '18px', textAlign: 'center' } }, '正在读取文件库…')
          : filtered.length === 0
            ? (loadedItems.length === 0
              ? h('button', {
                type: 'button',
                className: 'sw-orig-pick-empty-drop',
                disabled: busyAll,
                onClick: () => fileInputRef.current?.click(),
              },
                h('span', { className: 'sw-orig-pick-empty-title' }, '点击上传或拖拽本地文件至此'),
                h('span', { className: 'sw-orig-pick-empty-sub' },
                  '文件管理暂无文件，点击此处或将本地文件拖拽至此，上传后自动归档到『文件管理』并勾选关联（单文件上限 50MB）'),
              )
              : h('div', { className: 'sw-dim', style: { padding: '18px', textAlign: 'center' } }, '没有匹配的文件'))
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
      dragOver
        ? h('div', { className: 'sw-orig-dropmask', 'aria-live': 'polite' },
          h('div', { className: 'sw-orig-dropmask-box' }, '松开鼠标，上传文件到『文件管理』并自动勾选关联'),
        )
        : null,
    ),
  )
}

/* ---------------- 2. 节点配置面板内「参考文件（文件管理）」 ---------------- */

export function UnitOriginalRefsSection(props: {
  dir: string
  unitId: string
  inputs?: string[]
  mats: MaterialCard[]
  isFirst?: boolean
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

  return h('div', { className: props.isFirst === true ? 'sw-cfg-lf-sec' : 'sw-cfg-lf-sec sw-cfg-lf-sep' },
    h('div', { className: 'sw-cfg-lf-row' },
      h('div', { className: 'sw-cfg-lf-meta' },
        h('div', { className: 'sw-cfg-lf-title' },
          '参考文件（文件管理）',
          boundIds.length > 0
            ? h('span', { className: 'sw-cfg-lf-cnt' }, `已关联 ${String(boundIds.length)} 份`)
            : null,
        ),
        h('div', { className: 'sw-form-hint sw-cfg-lf-hint' },
          '从全局「文件管理」勾选或直接上传本地文件（表格、政策文档、高清图等），以只读引用挂载到本节；点击 × 仅解除本节关联，不删除文件管理原文件。'),
      ),
      h('button', {
        type: 'button',
        className: 'sw-btn',
        disabled: saving,
        onClick: () => setPickerOpen(true),
      }, '选择 / 上传参考文件'),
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
                title: '解除本节对该文件的关联（不删除文件管理原文件）',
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
        title: '选择或上传参考文件（文件管理）',
        selectedIds: boundIds,
        confirmText: '确认关联',
        busy: saving,
        toast: props.toast,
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
