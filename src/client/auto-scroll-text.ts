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
}

export function AutoScrollText(props: AutoScrollTextProps): unknown {
  const wrapRef = useRef<HTMLElement | null>(null)
  const innerRef = useRef<HTMLSpanElement | null>(null)
  const [metrics, setMetrics] = useState<AutoScrollMetrics>(EMPTY_METRICS)
  const isActive = props.active !== false

  useEffect(() => {
    if (!isActive) {
      setMetrics((prev) => (prev.overflow ? EMPTY_METRICS : prev))
      return
    }
    const measure = (): void => {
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

    let ro: ResizeObserver | null = null
    if (typeof ResizeObserver === 'function') {
      ro = new ResizeObserver(() => measure())
      if (wrapRef.current != null) ro.observe(wrapRef.current)
      if (innerRef.current != null) ro.observe(innerRef.current)
    } else if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('resize', measure)
    }

    return () => {
      if (rafId !== 0 && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rafId)
      }
      if (ro != null) {
        ro.disconnect()
      } else if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
        window.removeEventListener('resize', measure)
      }
    }
  }, [props.text, props.speedPxPerSec, isActive])

  const tag = props.as === 'div' ? 'div' : 'span'
  const cls = 'sw-mq-wrap'
    + (tag === 'span' ? ' is-inline' : '')
    + (metrics.overflow ? ' is-overflow' : '')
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
