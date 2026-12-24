/**
 * 全场景通用图片拖拽缩放包裹组件（正文内嵌图 / 合稿预览独立图节点 / 封面图片共用）。
 *
 * 特性：
 *  - 未启用时零开销直出 `renderImage(null)`；
 *  - 选中态在图片外框四角（nw/ne/sw/se）与宽 >= 80px 时的左右中点（w/e）渲染抓手；
 *  - 通过 `getBoundingClientRect().width / offsetWidth` 自动适配画布 `transform: scale(zoom)`；
 *  - 拖拽期间 60fps 实时刷新预览与尺寸浮标（如 `11.4 cm · 76%`），仅在松手且变化 >= 0.05cm 时单次落盘，
 *    按 Esc 取消并恢复原宽，松手后短时屏蔽误触发的 click 冒泡避免取消选中或误弹大图。
 */
import { createElement as h, useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  cmToPx,
  computeImageDragWidthCm,
  DEFAULT_MAX_IMAGE_WIDTH_CM,
  DEFAULT_MIN_IMAGE_WIDTH_CM,
  pxToCm,
  type ImageResizeAlign,
  type ImageResizeHandle,
} from './image-resize-math.js'

export interface ResizableImageFrameProps {
  /** 是否启用拖拽缩放手柄（仅在编辑且选中态为 true；false 时直接透传子内容） */
  enabled: boolean
  align: ImageResizeAlign
  currentWidthCm?: number
  /** 未显式设置宽度（cm）且非拖拽态时，外框按格式库占比（如 85 / 100）保持原视觉宽度不跳动 */
  defaultWidthPct?: number
  minWidthCm?: number
  maxWidthCm?: number
  onCommitWidthCm: (nextWidthCm: number) => void
  renderImage: (liveWidthCm: number | null) => unknown
}

const CORNER_HANDLES: readonly ImageResizeHandle[] = ['nw', 'ne', 'sw', 'se']
const SIDE_HANDLES: readonly ImageResizeHandle[] = ['w', 'e']

const HANDLE_LABELS: Record<ImageResizeHandle, string> = {
  nw: '拖动左上角等比缩放图片',
  ne: '拖动右上角等比缩放图片',
  sw: '拖动左下角等比缩放图片',
  se: '拖动右下角等比缩放图片',
  w: '拖动左侧中点调整图片宽度',
  e: '拖动右侧中点调整图片宽度',
}

const HANDLE_CURSORS: Record<ImageResizeHandle, string> = {
  nw: 'nwse-resize',
  se: 'nwse-resize',
  ne: 'nesw-resize',
  sw: 'nesw-resize',
  w: 'ew-resize',
  e: 'ew-resize',
}

interface ActiveDragState {
  pointerId: number
  captureEl: HTMLElement | null
  handle: ImageResizeHandle
  startX: number
  startY: number
  startWidthPx: number
  startHeightPx: number
  baselineCm: number
  cssScale: number
  minWidthCm: number
  maxWidthCm: number
  latestWidthCm: number
  moved: boolean
  prevUserSelect: string
  prevCursor: string
}

export function ResizableImageFrame(props: ResizableImageFrameProps): unknown {
  const frameRef = useRef<HTMLSpanElement | null>(null)
  const [liveWidthCm, setLiveWidthCm] = useState<number | null>(null)
  const [dragHud, setDragHud] = useState<{ widthCm: number; pctOfMax: number } | null>(null)
  const [frameWidthPx, setFrameWidthPx] = useState<number>(0)

  const propsRef = useRef(props)
  propsRef.current = props
  const dragRef = useRef<ActiveDragState | null>(null)
  const cleanupDragRef = useRef<(() => void) | null>(null)
  const clickSuppressCleanupRef = useRef<(() => void) | null>(null)

  useLayoutEffect(() => {
    if (!props.enabled) return undefined
    const el = frameRef.current
    if (el == null) return undefined
    const measure = (): void => {
      const w = el.offsetWidth || el.getBoundingClientRect().width
      if (w > 0) setFrameWidthPx((prev) => (Math.abs(prev - w) >= 1 ? w : prev))
    }
    measure()
    if (typeof ResizeObserver === 'function') {
      const ro = new ResizeObserver(measure)
      ro.observe(el)
      return () => ro.disconnect()
    }
    return undefined
  }, [props.enabled, props.currentWidthCm, liveWidthCm])

  useEffect(() => () => {
    cleanupDragRef.current?.()
    cleanupDragRef.current = null
    clickSuppressCleanupRef.current?.()
    clickSuppressCleanupRef.current = null
  }, [])

  useEffect(() => {
    if (!props.enabled && dragRef.current != null) {
      cleanupDragRef.current?.()
      cleanupDragRef.current = null
      setLiveWidthCm(null)
      setDragHud(null)
    }
  }, [props.enabled])

  if (!props.enabled) {
    return props.renderImage(null)
  }

  const armPostDragClickSuppressor = (): void => {
    if (typeof window === 'undefined') return
    clickSuppressCleanupRef.current?.()
    let timer: ReturnType<typeof setTimeout> | null = null
    const cleanup = (): void => {
      if (timer != null) {
        clearTimeout(timer)
        timer = null
      }
      window.removeEventListener('click', onCaptureClick, true)
      if (clickSuppressCleanupRef.current === cleanup) {
        clickSuppressCleanupRef.current = null
      }
    }
    const onCaptureClick = (ev: MouseEvent): void => {
      ev.stopPropagation()
      ev.preventDefault()
      cleanup()
    }
    window.addEventListener('click', onCaptureClick, true)
    timer = setTimeout(cleanup, 260)
    clickSuppressCleanupRef.current = cleanup
  }

  const startDrag = (handle: ImageResizeHandle, e: PointerEvent & { currentTarget: HTMLElement }): void => {
    if (e.button != null && e.button !== 0 && e.pointerType === 'mouse') return
    e.stopPropagation()
    e.preventDefault()
    cleanupDragRef.current?.()
    cleanupDragRef.current = null

    const frameEl = frameRef.current
    if (frameEl == null) return
    const rect = frameEl.getBoundingClientRect()
    const cssScale = frameEl.offsetWidth > 0 ? Math.max(0.1, rect.width / frameEl.offsetWidth) : 1
    const minCm = propsRef.current.minWidthCm != null && Number.isFinite(propsRef.current.minWidthCm) && propsRef.current.minWidthCm > 0
      ? propsRef.current.minWidthCm
      : DEFAULT_MIN_IMAGE_WIDTH_CM

    let resolvedMaxCm: number
    if (propsRef.current.maxWidthCm != null && Number.isFinite(propsRef.current.maxWidthCm) && propsRef.current.maxWidthCm > 0) {
      resolvedMaxCm = Math.max(minCm, Math.min(propsRef.current.maxWidthCm, DEFAULT_MAX_IMAGE_WIDTH_CM))
    } else {
      const parentEl = frameEl.parentElement
      const parentW = parentEl != null && parentEl.clientWidth > 0 ? parentEl.clientWidth : 0
      resolvedMaxCm = parentW > 0
        ? Math.max(minCm, Math.min(pxToCm(parentW), DEFAULT_MAX_IMAGE_WIDTH_CM))
        : 16
    }

    const startWidthPx = frameEl.offsetWidth > 0
      ? frameEl.offsetWidth
      : (propsRef.current.currentWidthCm != null && propsRef.current.currentWidthCm > 0
        ? cmToPx(propsRef.current.currentWidthCm)
        : rect.width / cssScale)
    const startHeightPx = frameEl.offsetHeight > 0 ? frameEl.offsetHeight : rect.height / cssScale
    const baselineCm = propsRef.current.currentWidthCm != null && propsRef.current.currentWidthCm > 0
      ? propsRef.current.currentWidthCm
      : Math.round(pxToCm(startWidthPx) * 10) / 10

    const captureEl = e.currentTarget
    try {
      captureEl.setPointerCapture(e.pointerId)
    } catch { /* ignore */ }

    const bodyStyle = typeof document !== 'undefined' ? document.body?.style : null
    const prevUserSelect = bodyStyle?.userSelect ?? ''
    const prevCursor = bodyStyle?.cursor ?? ''
    if (bodyStyle != null) {
      bodyStyle.userSelect = 'none'
      bodyStyle.cursor = HANDLE_CURSORS[handle]
    }

    const initPct = Math.max(1, Math.min(100, Math.round((baselineCm / resolvedMaxCm) * 100)))
    const state: ActiveDragState = {
      pointerId: e.pointerId,
      captureEl,
      handle,
      startX: e.clientX,
      startY: e.clientY,
      startWidthPx,
      startHeightPx,
      baselineCm,
      cssScale,
      minWidthCm: minCm,
      maxWidthCm: resolvedMaxCm,
      latestWidthCm: baselineCm,
      moved: false,
      prevUserSelect,
      prevCursor,
    }
    dragRef.current = state
    setDragHud({ widthCm: baselineCm, pctOfMax: initPct })

    const teardown = (): void => {
      const cur = dragRef.current
      if (cur == null) return
      dragRef.current = null
      if (typeof window !== 'undefined') {
        window.removeEventListener('pointermove', onPointerMove, true)
        window.removeEventListener('pointerup', onPointerUp, true)
        window.removeEventListener('pointercancel', onPointerCancel, true)
        window.removeEventListener('keydown', onKeyDown, true)
      }
      if (cur.captureEl != null) {
        try {
          if (cur.captureEl.hasPointerCapture?.(cur.pointerId)) {
            cur.captureEl.releasePointerCapture(cur.pointerId)
          }
        } catch { /* ignore */ }
      }
      if (typeof document !== 'undefined' && document.body?.style != null) {
        document.body.style.userSelect = cur.prevUserSelect
        document.body.style.cursor = cur.prevCursor
      }
      cleanupDragRef.current = null
    }

    const onPointerMove = (ev: PointerEvent): void => {
      const cur = dragRef.current
      if (cur == null || ev.pointerId !== cur.pointerId) return
      ev.preventDefault()
      const res = computeImageDragWidthCm({
        handle: cur.handle,
        startWidthPx: cur.startWidthPx,
        startHeightPx: cur.startHeightPx,
        dxScreenPx: ev.clientX - cur.startX,
        dyScreenPx: ev.clientY - cur.startY,
        cssScale: cur.cssScale,
        align: propsRef.current.align,
        minWidthCm: cur.minWidthCm,
        maxWidthCm: cur.maxWidthCm,
      })
      cur.latestWidthCm = res.widthCm
      cur.moved = true
      setLiveWidthCm(res.widthCm)
      setDragHud({ widthCm: res.widthCm, pctOfMax: res.pctOfMax })
    }

    const onPointerUp = (ev: PointerEvent): void => {
      const cur = dragRef.current
      if (cur == null || ev.pointerId !== cur.pointerId) return
      ev.stopPropagation()
      ev.preventDefault()
      const { moved, latestWidthCm, baselineCm: baseCm } = cur
      teardown()
      armPostDragClickSuppressor()
      setLiveWidthCm(null)
      setDragHud(null)
      if (moved && Math.abs(latestWidthCm - baseCm) >= 0.05) {
        propsRef.current.onCommitWidthCm(latestWidthCm)
      }
    }

    const onPointerCancel = (ev: PointerEvent): void => {
      const cur = dragRef.current
      if (cur == null || ev.pointerId !== cur.pointerId) return
      teardown()
      setLiveWidthCm(null)
      setDragHud(null)
    }

    const onKeyDown = (ev: KeyboardEvent): void => {
      if (ev.key !== 'Escape') return
      ev.preventDefault()
      ev.stopPropagation()
      teardown()
      setLiveWidthCm(null)
      setDragHud(null)
    }

    cleanupDragRef.current = teardown
    if (typeof window !== 'undefined') {
      window.addEventListener('pointermove', onPointerMove, true)
      window.addEventListener('pointerup', onPointerUp, true)
      window.addEventListener('pointercancel', onPointerCancel, true)
      window.addEventListener('keydown', onKeyDown, true)
    }
  }

  const stopBubble = (e: { stopPropagation(): void }): void => {
    e.stopPropagation()
  }

  const showSideHandles = frameWidthPx === 0 || frameWidthPx >= 80
  const handles: ImageResizeHandle[] = showSideHandles
    ? [...CORNER_HANDLES, ...SIDE_HANDLES]
    : [...CORNER_HANDLES]
  const isDragging = dragHud != null
  const usePctFrame = liveWidthCm == null
    && (props.currentWidthCm == null || props.currentWidthCm <= 0)
    && props.defaultWidthPct != null
    && props.defaultWidthPct > 0
    && props.defaultWidthPct < 100

  return h('span', {
    ref: frameRef,
    className: 'sw-img-resize-frame' + (isDragging ? ' is-dragging' : ''),
    'data-img-resize-frame': '1',
    style: usePctFrame ? { maxWidth: String(Math.min(100, props.defaultWidthPct!)) + '%' } : undefined,
  },
    props.renderImage(liveWidthCm),
    ...handles.map((handle) => h('span', {
      key: 'h-' + handle,
      className: 'sw-img-resize-handle is-' + handle,
      role: 'slider',
      'aria-label': HANDLE_LABELS[handle],
      'data-resize-handle': handle,
      title: HANDLE_LABELS[handle],
      onPointerDown: (e: PointerEvent & { currentTarget: HTMLElement }) => startDrag(handle, e),
      onClick: stopBubble,
      onDoubleClick: stopBubble,
    })),
    dragHud != null
      ? h('span', {
        className: 'sw-img-resize-hud',
        role: 'status',
        'aria-live': 'polite',
      }, dragHud.widthCm.toFixed(1) + ' cm · ' + String(dragHud.pctOfMax) + '%')
      : null,
  )
}
