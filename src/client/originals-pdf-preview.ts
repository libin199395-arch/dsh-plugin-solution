/**
 * 文件管理统一 PDF 在线预览与应用内全屏查看组件（供上传文件、项目成稿与节点快捷预览三处入口复用）：
 *  - 自动为 PDF 预览地址合并 `#navpanes=0&view=FitH`，默认收起左侧缩略图栏并按页宽清晰铺满渲染；
 *  - 移动端、平板与嵌入式应用单窗 WebView 下彻底移除会导致顶层文档被替换而困死的 `<a target="_blank">`，
 *    改为应用内全屏查看弹层（Portal 挂载 + 常驻 `‹ 返回` / `×` 顶栏 + Escape + 移动端返回栈 `MOBILE_BACK_PRIORITY.LIGHTBOX`）；
 *  - 纯桌面多标签浏览器同时提供「全屏查看」与「新标签打开 ↗」。
 */
import { createElement as h, useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { AutoScrollText } from './auto-scroll-text.js'
import {
  hasDshmDirectFileShareBridge,
  hasDshmFilePreviewBridge,
  isMobileOrTabletShareEnv,
} from './dshm-file.js'
import { MOBILE_BACK_PRIORITY, useMobileBackHandler } from './mobile-back-nav.js'
import { UiButton } from './ui-primitives.js'

export interface PdfViewerUrlOptions {
  hideNavPanes?: boolean
  fitWidth?: boolean
}

/**
 * 为 PDF 预览 URL 安全合并 `#navpanes=0&view=FitH` 视图参数：
 *  - 无 hash 时直接追加；
 *  - 已有 `#page=2` 等参数时保留原参数且不重复追加 `navpanes` / `view`（忽略键名大小写）。
 */
export function buildPdfViewerUrl(rawUrl: string, opts?: PdfViewerUrlOptions): string {
  if (typeof rawUrl !== 'string') return ''
  const trimmed = rawUrl.trim()
  if (trimmed === '') return ''

  const hideNavPanes = opts?.hideNavPanes !== false
  const fitWidth = opts?.fitWidth !== false
  const hashIdx = trimmed.indexOf('#')
  const base = hashIdx >= 0 ? trimmed.slice(0, hashIdx) : trimmed
  const rawHash = hashIdx >= 0 ? trimmed.slice(hashIdx + 1) : ''

  const parts: string[] = []
  const seenKeys = new Set<string>()
  if (rawHash !== '') {
    for (const seg of rawHash.split('&')) {
      const part = seg.trim()
      if (part === '') continue
      parts.push(part)
      const eq = part.indexOf('=')
      const key = (eq >= 0 ? part.slice(0, eq) : part).trim().toLowerCase()
      if (key !== '') seenKeys.add(key)
    }
  }

  if (hideNavPanes && !seenKeys.has('navpanes')) {
    parts.push('navpanes=0')
    seenKeys.add('navpanes')
  }
  if (fitWidth && !seenKeys.has('view')) {
    parts.push('view=FitH')
    seenKeys.add('view')
  }

  return parts.length > 0 ? `${base}#${parts.join('&')}` : base
}

export interface PdfOpenStrategyInput {
  isCompactMobile: boolean
  isMobileOrTabletEnv: boolean
  hasNativeBridge: boolean
}

export interface PdfOpenStrategy {
  allowNewTabLink: boolean
  preferInAppFullscreen: boolean
  showNativePreviewAction: boolean
}

/**
 * 按当前运行形态解析 PDF 预览打开策略：
 *  - 手机、宽屏手机、平板或具备原生桥接的嵌入式应用单窗 WebView：禁止渲染 `target="_blank"` 新标签链接，优先应用内全屏查看；
 *  - 纯桌面多标签浏览器：同时支持应用内全屏查看与新标签打开。
 */
export function resolvePdfOpenStrategy(opts: PdfOpenStrategyInput): PdfOpenStrategy {
  const isSingleWindowEnv = Boolean(opts.isCompactMobile || opts.isMobileOrTabletEnv || opts.hasNativeBridge)
  return {
    allowNewTabLink: !isSingleWindowEnv,
    preferInAppFullscreen: true,
    showNativePreviewAction: Boolean(opts.hasNativeBridge),
  }
}

export interface OriginalPdfPreviewProps {
  fileUrl: string
  inlineUrl?: string
  downloadUrl?: string
  fileName: string
  title?: string
  isCompactMobile?: boolean
  onNativePreview?: () => void
  nativePreviewLabel?: string
  nativePreviewBusy?: boolean
  wrapped?: boolean
  className?: string
}

export function OriginalPdfPreview(props: OriginalPdfPreviewProps): unknown {
  const [fullscreenOpen, setFullscreenOpen] = useState(false)

  useEffect(() => {
    setFullscreenOpen(false)
  }, [props.fileUrl])

  useEffect(() => {
    if (!fullscreenOpen || typeof window === 'undefined') return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopImmediatePropagation()
      setFullscreenOpen(false)
    }
    window.addEventListener('keydown', onKey, true)
    return () => { window.removeEventListener('keydown', onKey, true) }
  }, [fullscreenOpen])

  useMobileBackHandler(
    fullscreenOpen,
    () => setFullscreenOpen(false),
    '退出全屏预览',
    MOBILE_BACK_PRIORITY.LIGHTBOX ?? 60,
  )

  const hasNativeBridge = hasDshmFilePreviewBridge() || hasDshmDirectFileShareBridge()
  const isMobileOrTabletEnv = isMobileOrTabletShareEnv()
  const isCompactMobile = props.isCompactMobile === true
  const strategy = resolvePdfOpenStrategy({
    isCompactMobile,
    isMobileOrTabletEnv,
    hasNativeBridge,
  })

  const viewerUrl = buildPdfViewerUrl(props.fileUrl)
  const rawOpenUrl = props.inlineUrl != null && props.inlineUrl !== '' ? props.inlineUrl : props.fileUrl
  const displayTitle = props.title != null && props.title !== '' ? props.title : props.fileName
  const nativeBtnLabel = props.nativePreviewLabel != null && props.nativePreviewLabel !== ''
    ? props.nativePreviewLabel
    : '系统预览'

  const pdfWrap = h('div', {
    className: 'sw-orig-pdf-wrap' + (props.className != null && props.className !== '' ? ' ' + props.className : ''),
  },
    h('div', { className: 'sw-orig-prev-bar' },
      h('span', { className: 'sw-orig-pdf-bar-hint' },
        strategy.allowNewTabLink
          ? '支持全屏阅读，也可新标签打开或下载查看'
          : '默认按页宽展示，可全屏阅读或下载查看',
      ),
      h('div', { className: 'sw-orig-pdf-bar-acts' },
        h(UiButton, {
          variant: strategy.allowNewTabLink ? 'soft' : 'primary',
          size: 'sm',
          onClick: () => setFullscreenOpen(true),
        }, '全屏查看'),
        strategy.showNativePreviewAction && props.onNativePreview != null
          ? h(UiButton, {
            variant: 'soft',
            size: 'sm',
            disabled: props.nativePreviewBusy === true,
            onClick: props.onNativePreview,
          }, props.nativePreviewBusy === true ? '打开中…' : nativeBtnLabel)
          : null,
        !strategy.allowNewTabLink && props.downloadUrl != null && props.downloadUrl !== ''
          ? h('a', {
            className: 'sw-uip-btn is-soft is-sm',
            href: props.downloadUrl,
            download: props.fileName,
          }, '下载')
          : null,
        strategy.allowNewTabLink
          ? h('a', {
            className: 'sw-uip-btn is-soft is-sm',
            href: rawOpenUrl,
            target: '_blank',
            rel: 'noopener noreferrer',
          }, '新标签打开 ↗')
          : null,
      ),
    ),
    h('iframe', {
      className: 'sw-orig-pdf-frame',
      src: viewerUrl,
      title: displayTitle,
    }),
  )

  const fsOverlay = fullscreenOpen
    ? h('div', {
      className: 'sw-orig-pdf-fs-mask',
      role: 'dialog',
      'aria-modal': 'true',
      'aria-label': `全屏预览：${displayTitle}`,
    },
      h('div', { className: 'sw-orig-pdf-fs-hd' },
        h('button', {
          type: 'button',
          className: 'sw-uip-btn is-soft is-sm sw-orig-pdf-fs-back',
          'data-sw-no-swipe-back': '1',
          onClick: () => setFullscreenOpen(false),
        }, '‹ 返回'),
        h(AutoScrollText, {
          as: 'div',
          className: 'sw-orig-pdf-fs-title',
          text: displayTitle,
          title: props.fileName,
        }),
        h('div', { className: 'sw-orig-pdf-fs-acts' },
          strategy.showNativePreviewAction && props.onNativePreview != null
            ? h(UiButton, {
              variant: 'soft',
              size: 'sm',
              disabled: props.nativePreviewBusy === true,
              onClick: props.onNativePreview,
            }, props.nativePreviewBusy === true ? '打开中…' : nativeBtnLabel)
            : null,
          props.downloadUrl != null && props.downloadUrl !== ''
            ? h('a', {
              className: 'sw-uip-btn is-soft is-sm',
              href: props.downloadUrl,
              download: props.fileName,
            }, '下载')
            : null,
          h('button', {
            type: 'button',
            className: 'sw-x sw-orig-pdf-fs-close',
            title: '关闭全屏预览 (Esc)',
            'aria-label': '关闭全屏预览',
            onClick: () => setFullscreenOpen(false),
          }, '×'),
        ),
      ),
      h('div', { className: 'sw-orig-pdf-fs-body' },
        h('iframe', {
          className: 'sw-orig-pdf-fs-frame',
          src: viewerUrl,
          title: displayTitle,
        }),
      ),
    )
    : null

  const portalOverlay = fsOverlay != null
    ? (typeof document !== 'undefined' && document.body != null
      ? createPortal(fsOverlay, document.body)
      : fsOverlay)
    : null

  if (props.wrapped === false) {
    return h('div', { className: 'sw-orig-pdf-host' }, pdfWrap, portalOverlay)
  }

  return h('div', { className: 'sw-orig-prev-wrap' }, pdfWrap, portalOverlay)
}
