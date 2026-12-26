/**
 * 文件管理富媒体在线预览共享组件（供上传文件、项目成稿与项目关联文件快捷预览三处入口复用）：
 *  - `OriginalCoverDocPreview`：复用 `CoverPreview`（`cover-render.ts`）高保真还原自由排版 Word（居中标题、字体字号、页边距、页眉页脚、表格与插图），配套右下角 `FloatingHoverPill` 适宽/整页切换；
 *  - `OriginalSlideDeckPreview`：复用 `PptCanvas`（`ppt-canvas.ts`）在线浏览 `.pptx` 演示文稿，支持单页/连续模式、翻页与方向键切换、自适应等比缩放、缩放浮岛与可折叠演讲备注。
 */
import { createElement as h, useEffect, useMemo, useState } from 'react'
import type { DocFormatRecord } from '../formatlib.js'
import { resolvePptAspectSpec, type PptDeck, type PptSlide } from '../pptschema.js'
import { CoverPreview, type CoverPreviewLine } from './cover-render.js'
import { API } from './http.js'
import { PptCanvas } from './ppt-canvas.js'
import { FloatingHoverPill } from './split-modal-shell.js'
import { UiBadge, UiButton, UiEmptyState, UiSegmented } from './ui-primitives.js'

const EMPTY_PPT_VARS: Readonly<Record<string, string>> = Object.freeze({})

/** 钳制幻灯片预览缩放倍率（0.6–1.5，步进保留两位小数） */
export function clampSlidePreviewZoom(raw: number): number {
  if (!Number.isFinite(raw)) return 1
  return Math.round(Math.max(0.6, Math.min(1.5, raw)) * 100) / 100
}

/** 将 PPTX 解析出的相对图件路径（`assets/<file>`）映射为受保护的 `/originals/preview-media` URL */
export function buildOriginalSlideImageUrl(rel: string, mediaHash?: string): string {
  const raw = String(rel ?? '').trim()
  if (raw === '') return ''
  if (/^(?:https?:|data:|\/)/i.test(raw)) return raw
  const hash = String(mediaHash ?? '').trim()
  if (hash === '') return ''
  const cleanName = raw.replace(/\\/g, '/').replace(/^\.?\//, '').replace(/^assets\//i, '').split('/').pop() ?? ''
  if (cleanName === '') return ''
  return `${API}/originals/preview-media?hash=${encodeURIComponent(hash)}&file=${encodeURIComponent(cleanName)}`
}

/** 提取幻灯片只读演讲备注文本（兼容 `speakerNotes` 主字段与轻量 `notes` 字段） */
export function readSlideSpeakerNotes(slide: PptSlide | null | undefined): string {
  if (slide == null) return ''
  const raw = typeof slide.speakerNotes === 'string'
    ? slide.speakerNotes
    : (typeof (slide as { notes?: unknown }).notes === 'string' ? String((slide as { notes?: unknown }).notes) : '')
  return raw.trim()
}

/**
 * 为文件管理高保真封面/前置页预览构造无默认首行缩进的格式浅拷贝（不修改入参对象）：
 * 确保真实 `.docx` 中未显式设置缩进的左对齐封面/单位/日期信息行不再被误加 2 字符假首行缩进，
 * 而原 Word 确实具备首行缩进（`firstLineIndent > 0`）的段落继续保留。
 */
export function buildCoverPreviewFormatForOriginal(
  baseFormat?: DocFormatRecord | null,
): DocFormatRecord | null {
  if (baseFormat == null) return null
  return {
    ...baseFormat,
    body: {
      ...baseFormat.body,
      firstLineIndent: 0,
    },
  }
}

export interface OriginalCoverDocPreviewProps {
  lines: ReadonlyArray<Record<string, unknown>>
  docFormat?: DocFormatRecord | null
  isCompactMobile?: boolean
  headerNode?: unknown
  className?: string
}

/**
 * 自由排版 Word 高保真在线预览（复用 `CoverPreview` 与统一纸桌舞台 `--sw-paper-stage`）。
 */
export function OriginalCoverDocPreview(props: OriginalCoverDocPreviewProps): unknown {
  const [fitMode, setFitMode] = useState<'width' | 'page'>('width')
  const extraCls = typeof props.className === 'string' && props.className.trim() !== ''
    ? ' ' + props.className.trim()
    : ''
  const coverLines = useMemo<CoverPreviewLine[]>(
    () => (Array.isArray(props.lines) ? (props.lines as unknown as CoverPreviewLine[]) : []),
    [props.lines],
  )
  const coverFormat = useMemo(
    () => buildCoverPreviewFormatForOriginal(props.docFormat),
    [props.docFormat],
  )

  return h('div', { className: 'sw-orig-rich-host' + extraCls },
    h('div', {
      className: 'sw-orig-prev-wrap sw-orig-paper-canvas sw-orig-coverdoc-stage' + extraCls,
    },
      props.headerNode ?? null,
      coverLines.length === 0
        ? h(UiEmptyState, { compact: true, title: '未解析出可展示的文档版式内容' })
        : h(CoverPreview, {
          lines: coverLines,
          fitMode,
          format: coverFormat,
          readOnlyPreview: true,
        }),
    ),
    !props.isCompactMobile && coverLines.length > 0
      ? h(FloatingHoverPill, { ariaLabel: '高保真页面显示模式' },
        h(UiSegmented<'width' | 'page'>, {
          value: fitMode,
          size: 'sm',
          role: 'group',
          ariaLabel: '页面缩放适应方式',
          options: [
            { value: 'width', label: '适宽' },
            { value: 'page', label: '整页' },
          ],
          onChange: setFitMode,
        }),
      )
      : null,
  )
}

export interface OriginalSlideDeckPreviewProps {
  deck: PptDeck
  mediaHash?: string
  warnings?: readonly string[]
  isCompactMobile?: boolean
  headerNode?: unknown
  className?: string
}

/**
 * `.pptx` 演示文稿在线翻页 / 连续预览（复用 `PptCanvas` 与统一纸桌舞台 `--sw-paper-stage`）。
 */
export function OriginalSlideDeckPreview(props: OriginalSlideDeckPreviewProps): unknown {
  const [viewMode, setViewMode] = useState<'single' | 'continuous'>('single')
  const [slideIdx, setSlideIdx] = useState<number>(0)
  const [zoom, setZoom] = useState<number>(1)
  const [warningsOpen, setWarningsOpen] = useState<boolean>(false)
  const [notesOpen, setNotesOpen] = useState<boolean>(true)
  const [collapsedContinuousNotes, setCollapsedContinuousNotes] = useState<Record<string, boolean>>({})

  const slides = Array.isArray(props.deck?.slides) ? props.deck.slides : []
  const warnings = Array.isArray(props.warnings) ? props.warnings.filter((w) => String(w ?? '').trim() !== '') : []
  const extraCls = typeof props.className === 'string' && props.className.trim() !== ''
    ? ' ' + props.className.trim()
    : ''

  useEffect(() => {
    setSlideIdx(0)
    setWarningsOpen(false)
    setNotesOpen(true)
    setCollapsedContinuousNotes({})
  }, [props.deck])

  const safeIdx = slides.length > 0 ? Math.max(0, Math.min(slideIdx, slides.length - 1)) : 0
  const activeSlide = slides[safeIdx] ?? null
  const spec = resolvePptAspectSpec(props.deck?.aspect)

  useEffect(() => {
    if (viewMode !== 'single' || slides.length <= 1 || typeof window === 'undefined') return
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.altKey || e.ctrlKey || e.metaKey) return
      const tgt = e.target as HTMLElement | null
      if (tgt != null) {
        const tag = String(tgt.tagName ?? '').toUpperCase()
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tgt.isContentEditable) return
      }
      if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
        e.preventDefault()
        setSlideIdx((cur) => Math.max(0, cur - 1))
      } else if (e.key === 'ArrowRight' || e.key === 'PageDown') {
        e.preventDefault()
        setSlideIdx((cur) => Math.min(slides.length - 1, cur + 1))
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [viewMode, slides.length])

  const resolveImageUrl = useMemo(
    () => (rel: string): string => buildOriginalSlideImageUrl(rel, props.mediaHash),
    [props.mediaHash],
  )

  const baseMaxW = Math.min(spec.stageW, 960)
  const frameStyle: Record<string, string> = {
    width: zoom > 1 ? String(Math.round(zoom * 100)) + '%' : '100%',
    maxWidth: String(Math.round(baseMaxW * zoom)) + 'px',
  }

  const activeNotes = readSlideSpeakerNotes(activeSlide)

  return h('div', { className: 'sw-orig-rich-host' + extraCls },
    h('div', {
      className: 'sw-orig-prev-wrap sw-orig-paper-canvas sw-orig-slide-stage' + extraCls,
      'data-slide-aspect': spec.aspect,
    },
      props.headerNode ?? null,
      h('div', { className: 'sw-orig-slide-bar' },
        h('div', { className: 'sw-orig-slide-bar-l' },
          h('span', { className: 'sw-orig-slide-notice' }, '按标准版式解析预览（查看原版精确版式或动画可点击打开/下载）'),
          warnings.length > 0
            ? h(UiBadge, {
              tone: 'amber',
              size: 'xs',
              className: 'sw-orig-slide-warnbadge',
              title: '点击查看或收起解析提醒',
              onClick: () => setWarningsOpen((v) => !v),
            }, `${String(warnings.length)} 条提醒 ${warningsOpen ? '▴' : '▾'}`)
            : null,
        ),
        h('div', { className: 'sw-orig-slide-bar-r' },
          h(UiSegmented<'single' | 'continuous'>, {
            value: viewMode,
            size: 'sm',
            role: 'tablist',
            ariaLabel: '幻灯片浏览模式',
            options: [
              { value: 'single', label: '单页' },
              { value: 'continuous', label: '连续' },
            ],
            onChange: setViewMode,
          }),
        ),
      ),

      warningsOpen && warnings.length > 0
        ? h('ul', { className: 'sw-orig-slide-warns', role: 'status' },
          ...warnings.map((w, idx) => h('li', { key: 'swarn-' + String(idx) }, w)),
        )
        : null,

      slides.length === 0
        ? h(UiEmptyState, { compact: true, title: '演示文稿中未包含可展示的幻灯片' })
        : viewMode === 'single'
          ? h('div', { className: 'sw-orig-slide-single' },
            h('div', { className: 'sw-orig-slide-frame', style: frameStyle },
              h(PptCanvas, {
                deck: props.deck,
                slide: activeSlide!,
                slideIndex: safeIdx,
                totalSlides: slides.length,
                formVars: EMPTY_PPT_VARS,
                resolveImageUrl,
              }),
            ),
            h('div', { className: 'sw-orig-slide-pager', role: 'navigation', 'aria-label': '幻灯片翻页导航' },
              h(UiButton, {
                variant: 'soft',
                size: 'sm',
                disabled: safeIdx <= 0,
                ariaLabel: '上一页',
                onClick: () => setSlideIdx((cur) => Math.max(0, cur - 1)),
              }, '‹ 上一页'),
              h('span', { className: 'sw-orig-slide-counter', 'aria-live': 'polite' }, `${String(safeIdx + 1)} / ${String(slides.length)}`),
              h(UiButton, {
                variant: 'soft',
                size: 'sm',
                disabled: safeIdx >= slides.length - 1,
                ariaLabel: '下一页',
                onClick: () => setSlideIdx((cur) => Math.min(slides.length - 1, cur + 1)),
              }, '下一页 ›'),
            ),
            activeNotes !== ''
              ? h('div', { className: 'sw-orig-slide-notes' },
                h('button', {
                  type: 'button',
                  className: 'sw-orig-slide-notes-hd',
                  'aria-expanded': notesOpen,
                  onClick: () => setNotesOpen((v) => !v),
                },
                  h('span', { className: 'sw-orig-slide-notes-t' }, '演讲备注'),
                  h('span', { className: 'sw-orig-slide-notes-tog' }, notesOpen ? '收起 ▴' : '展开 ▾'),
                ),
                notesOpen
                  ? h('div', { className: 'sw-orig-slide-notes-body' }, activeNotes)
                  : null,
              )
              : null,
          )
          : h('div', { className: 'sw-orig-slide-list' },
            ...slides.map((sl, idx) => {
              const slNotes = readSlideSpeakerNotes(sl)
              const slKey = sl.id || ('slide-' + String(idx))
              const slNotesExpanded = collapsedContinuousNotes[slKey] !== true
              return h('div', { key: slKey, className: 'sw-orig-slide-item' },
                h('div', { className: 'sw-orig-slide-idx' },
                  `第 ${String(idx + 1)} 页 / 共 ${String(slides.length)} 页`
                    + (sl.title != null && sl.title.trim() !== '' ? ` · ${sl.title.trim()}` : ''),
                ),
                h('div', { className: 'sw-orig-slide-frame', style: frameStyle },
                  h(PptCanvas, {
                    deck: props.deck,
                    slide: sl,
                    slideIndex: idx,
                    totalSlides: slides.length,
                    formVars: EMPTY_PPT_VARS,
                    resolveImageUrl,
                  }),
                ),
                slNotes !== ''
                  ? h('div', { className: 'sw-orig-slide-notes' },
                    h('button', {
                      type: 'button',
                      className: 'sw-orig-slide-notes-hd',
                      'aria-expanded': slNotesExpanded,
                      onClick: () => setCollapsedContinuousNotes((prev) => ({ ...prev, [slKey]: slNotesExpanded })),
                    },
                      h('span', { className: 'sw-orig-slide-notes-t' }, '演讲备注'),
                      h('span', { className: 'sw-orig-slide-notes-tog' }, slNotesExpanded ? '收起 ▴' : '展开 ▾'),
                    ),
                    slNotesExpanded
                      ? h('div', { className: 'sw-orig-slide-notes-body' }, slNotes)
                      : null,
                  )
                  : null,
              )
            }),
          ),
    ),
    !props.isCompactMobile && slides.length > 0
      ? h(FloatingHoverPill, { ariaLabel: '幻灯片缩放控制' },
        h('button', {
          type: 'button',
          className: 'sw-artedit-fitbtn',
          disabled: zoom <= 0.601,
          title: '缩小幻灯片',
          'aria-label': '缩小幻灯片',
          onClick: () => setZoom((z) => clampSlidePreviewZoom(z - 0.1)),
        }, '−'),
        h('button', {
          type: 'button',
          className: 'sw-artedit-fitbtn' + (Math.abs(zoom - 1) < 0.01 ? ' on' : ''),
          title: '重置为 100%',
          'aria-label': '重置幻灯片缩放比例',
          onClick: () => setZoom(1),
        }, String(Math.round(zoom * 100)) + '%'),
        h('button', {
          type: 'button',
          className: 'sw-artedit-fitbtn',
          disabled: zoom >= 1.499,
          title: '放大幻灯片',
          'aria-label': '放大幻灯片',
          onClick: () => setZoom((z) => clampSlidePreviewZoom(z + 0.1)),
        }, '+'),
      )
      : null,
  )
}
