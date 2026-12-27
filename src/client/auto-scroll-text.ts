/**
 * 零依赖单行超长文本自动平滑往返滚动组件与纯计算模块：
 *  - 未溢出时零动画、零额外层叠开销；
 *  - 溢出时自动计算恒定舒适阅读速度对应的偏移量与往返周期，配合右端透明渐隐遮罩自然适配任意亮/暗色与彩色胶囊底色；
 *  - 仅渲染单份真实文本（不复制双份 DOM），支持悬停/按住暂停与 prefers-reduced-motion 静态省略降级。
 */
import { createElement as h, useEffect, useRef, useState } from 'react'

export interface AutoScrollMetricsOptions {
  speedPxPerSec?: number
  pauseRatio?: number
  minDurationSec?: number
  maxDurationSec?: number
  extraGapPx?: number
  thresholdPx?: number
}

export interface AutoScrollMetrics {
  overflow: boolean
  distancePx: number
  durationSec: number
}

const EMPTY_METRICS: AutoScrollMetrics = {
  overflow: false,
  distancePx: 0,
  durationSec: 0,
}

function clampNum(min: number, val: number, max: number): number {
  if (val < min) return min
  if (val > max) return max
  return val
}

/**
 * 纯函数计算单行文本是否需要自动滚动及其位移与周期：
 *  - containerWidth <= 0 或 contentWidth <= containerWidth + thresholdPx（默认 3px）时不触发动画；
 *  - 溢出时保留 extraGapPx（默认 8px）尾部呼吸余量，按 speedPxPerSec（默认 32px/s）计算往返周期并夹紧到 [4.5s, 18s]。
 */
export function computeAutoScrollMetrics(
  containerWidth: number,
  contentWidth: number,
  opts?: AutoScrollMetricsOptions,
): AutoScrollMetrics {
  const thresholdPx = typeof opts?.thresholdPx === 'number' && Number.isFinite(opts.thresholdPx) && opts.thresholdPx >= 0
    ? opts.thresholdPx
    : 3
  if (
    !Number.isFinite(containerWidth)
    || !Number.isFinite(contentWidth)
    || containerWidth <= 0
    || contentWidth <= containerWidth + thresholdPx
  ) {
    return { overflow: false, distancePx: 0, durationSec: 0 }
  }

  const extraGapPx = typeof opts?.extraGapPx === 'number' && Number.isFinite(opts.extraGapPx) && opts.extraGapPx >= 0
    ? opts.extraGapPx
    : 8
  const speedPxPerSec = typeof opts?.speedPxPerSec === 'number' && Number.isFinite(opts.speedPxPerSec) && opts.speedPxPerSec > 0
    ? opts.speedPxPerSec
    : 32
  const minDurationSec = typeof opts?.minDurationSec === 'number' && Number.isFinite(opts.minDurationSec) && opts.minDurationSec > 0
    ? opts.minDurationSec
    : 4.5
  const maxDurationSec = typeof opts?.maxDurationSec === 'number' && Number.isFinite(opts.maxDurationSec) && opts.maxDurationSec >= minDurationSec
    ? opts.maxDurationSec
    : Math.max(minDurationSec, 18)

  const distancePx = Math.ceil(contentWidth - containerWidth + extraGapPx)
  const travelSec = (distancePx / speedPxPerSec) * 2
  const pauseRatio = opts?.pauseRatio
  const rawDuration = typeof pauseRatio === 'number' && Number.isFinite(pauseRatio) && pauseRatio > 0 && pauseRatio < 0.85
    ? travelSec / (1 - pauseRatio)
    : travelSec + 2.6
  const clamped = clampNum(minDurationSec, rawDuration, maxDurationSec)
  const durationSec = Math.round(clamped * 100) / 100

  return {
    overflow: true,
    distancePx,
    durationSec,
  }
}

export interface AutoScrollTextProps {
  text: string
  className?: string
  title?: string
  as?: 'span' | 'div'
  speedPxPerSec?: number
  active?: boolean
  /** 离开可视区自动挂 `.is-offscreen` 暂停动画并释放合成层（默认 true） */
  pauseOffscreen?: boolean
  /** 紧凑胶囊模式：附加 `.sw-pill-mq`，自动套用全站 6 字文字槽上限与紧凑渐隐遮罩（默认 false） */
  pill?: boolean
}

interface SharedResizePool {
  ctor: typeof ResizeObserver
  obs: ResizeObserver
  listeners: Map<Element, Set<() => void>>
}

interface SharedIntersectionPool {
  ctor: typeof IntersectionObserver
  obs: IntersectionObserver
  listeners: Map<Element, Set<(entry: IntersectionObserverEntry) => void>>
}

let sharedResizePool: SharedResizePool | null = null
let sharedIntersectionPool: SharedIntersectionPool | null = null

function observeSharedResize(el: Element, cb: () => void): (() => void) | null {
  if (typeof ResizeObserver !== 'function') return null
  if (sharedResizePool == null || sharedResizePool.ctor !== ResizeObserver) {
    const listeners = new Map<Element, Set<() => void>>()
    const obs = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const set = listeners.get(entry.target)
        if (set == null) continue
        for (const fn of set) fn()
      }
    })
    sharedResizePool = { ctor: ResizeObserver, obs, listeners }
  }
  const pool = sharedResizePool
  let set = pool.listeners.get(el)
  if (set == null) {
    set = new Set()
    pool.listeners.set(el, set)
    pool.obs.observe(el)
  }
  set.add(cb)
  return () => {
    const cur = pool.listeners.get(el)
    if (cur == null) return
    cur.delete(cb)
    if (cur.size === 0) {
      pool.listeners.delete(el)
      pool.obs.unobserve?.(el)
    }
    if (pool.listeners.size === 0) {
      pool.obs.disconnect()
      if (sharedResizePool === pool) sharedResizePool = null
    }
  }
}

function observeSharedIntersection(
  el: Element,
  cb: (entry: IntersectionObserverEntry) => void,
): (() => void) | null {
  if (typeof IntersectionObserver !== 'function') return null
  if (sharedIntersectionPool == null || sharedIntersectionPool.ctor !== IntersectionObserver) {
    const listeners = new Map<Element, Set<(entry: IntersectionObserverEntry) => void>>()
    const obs = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        const set = listeners.get(entry.target)
        if (set == null) continue
        for (const fn of set) fn(entry)
      }
    }, { threshold: 0 })
    sharedIntersectionPool = { ctor: IntersectionObserver, obs, listeners }
  }
  const pool = sharedIntersectionPool
  let set = pool.listeners.get(el)
  if (set == null) {
    set = new Set()
    pool.listeners.set(el, set)
    pool.obs.observe(el)
  }
  set.add(cb)
  return () => {
    const cur = pool.listeners.get(el)
    if (cur == null) return
    cur.delete(cb)
    if (cur.size === 0) {
      pool.listeners.delete(el)
      pool.obs.unobserve?.(el)
    }
    if (pool.listeners.size === 0) {
      pool.obs.disconnect()
      if (sharedIntersectionPool === pool) sharedIntersectionPool = null
    }
  }
}

export function AutoScrollText(props: AutoScrollTextProps): unknown {
  const wrapRef = useRef<HTMLElement | null>(null)
  const innerRef = useRef<HTMLSpanElement | null>(null)
  const [metrics, setMetrics] = useState<AutoScrollMetrics>(EMPTY_METRICS)
  const [offscreen, setOffscreen] = useState(false)
  const isActive = props.active !== false
  const pauseOffscreen = props.pauseOffscreen !== false

  useEffect(() => {
    if (!isActive) {
      setMetrics((prev) => (prev.overflow ? EMPTY_METRICS : prev))
      setOffscreen((prev) => (prev ? false : prev))
      return
    }
    let alive = true
    const measure = (): void => {
      if (!alive) return
      const wrap = wrapRef.current
      const inner = innerRef.current
      if (wrap == null || inner == null) return
      const cw = wrap.clientWidth
      const sw = Math.max(inner.scrollWidth, inner.offsetWidth)
      const next = computeAutoScrollMetrics(cw, sw, { speedPxPerSec: props.speedPxPerSec })
      setMetrics((prev) => (
        prev.overflow === next.overflow
        && prev.distancePx === next.distancePx
        && prev.durationSec === next.durationSec
          ? prev
          : next
      ))
    }

    measure()
    let rafId = 0
    const hasRaf = typeof requestAnimationFrame === 'function'
    if (hasRaf) {
      rafId = requestAnimationFrame(() => {
        rafId = 0
        measure()
      })
    }

    if (typeof document !== 'undefined' && document.fonts != null && typeof document.fonts.ready?.then === 'function') {
      void document.fonts.ready.then(() => {
        if (alive) measure()
      })
    }

    const unobserveFns: Array<() => void> = []
    const wrapEl = wrapRef.current
    const innerEl = innerRef.current
    const hasRo = typeof ResizeObserver === 'function'
    if (hasRo) {
      if (wrapEl != null) {
        const u = observeSharedResize(wrapEl, measure)
        if (u != null) unobserveFns.push(u)
      }
      if (innerEl != null) {
        const u = observeSharedResize(innerEl, measure)
        if (u != null) unobserveFns.push(u)
      }
    } else if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('resize', measure)
      unobserveFns.push(() => {
        window.removeEventListener('resize', measure)
      })
    }

    if (pauseOffscreen && wrapEl != null && typeof IntersectionObserver === 'function') {
      const u = observeSharedIntersection(wrapEl, (entry) => {
        if (!alive) return
        const nextOff = entry.isIntersecting === false
        setOffscreen((prev) => (prev === nextOff ? prev : nextOff))
        if (!nextOff) measure()
      })
      if (u != null) unobserveFns.push(u)
    } else {
      setOffscreen((prev) => (prev ? false : prev))
    }

    return () => {
      alive = false
      if (rafId !== 0 && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rafId)
      }
      for (const fn of unobserveFns) fn()
    }
  }, [props.text, props.speedPxPerSec, isActive, pauseOffscreen])

  const tag = props.as === 'div' ? 'div' : 'span'
  const cls = 'sw-mq-wrap'
    + (tag === 'span' ? ' is-inline' : '')
    + (props.pill === true ? ' sw-pill-mq' : '')
    + (metrics.overflow ? ' is-overflow' : '')
    + (offscreen ? ' is-offscreen' : '')
    + (props.className != null && props.className !== '' ? ' ' + props.className : '')

  const styleVars = metrics.overflow
    ? ({
      '--sw-mq-dist': `-${String(metrics.distancePx)}px`,
      '--sw-mq-dur': `${String(metrics.durationSec)}s`,
    } as Record<string, string>)
    : undefined

  return h(tag, {
    ref: wrapRef,
    className: cls,
    title: props.title ?? props.text,
    style: styleVars,
  }, h('span', { ref: innerRef, className: 'sw-mq-inner' }, props.text))
}
