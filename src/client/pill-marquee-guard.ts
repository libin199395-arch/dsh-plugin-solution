/**
 * 全站共享胶囊与单行文本自动滚动守卫引擎（零 React / 零第三方依赖，单例挂载）：
 *  - 严格只读写 `[data-sw-mq-auto="1"]` 的状态属性与 CSS 自定义变量，绝不增删或搬运 React 托管 DOM 节点；
 *  - 全站唯一共享 `MutationObserver` + `ResizeObserver` + `IntersectionObserver`，结合 `requestAnimationFrame` 合并批量测宽；
 *  - 复用 `auto-scroll-text.ts` 的 `computeAutoScrollMetrics` 统一算法：溢出挂 `data-sw-mq-state="overflow"` 与 `--sw-mq-dist` / `--sw-mq-dur`，
 *    未溢出自动清除零动画，离开可视区挂 `data-sw-mq-offscreen="1"` 暂停动画释放合成层，重回视口立即恢复并复测。
 */
import {
  computeAutoScrollMetrics,
  type AutoScrollMetrics,
  type AutoScrollMetricsOptions,
} from './auto-scroll-text.js'

export const MARQUEE_AUTO_ATTR = 'data-sw-mq-auto'
export const MARQUEE_STATE_ATTR = 'data-sw-mq-state'
export const MARQUEE_OFFSCREEN_ATTR = 'data-sw-mq-offscreen'
export const MARQUEE_IGNORE_ATTR = 'data-sw-mq-ignore'
export const MARQUEE_HOST_SELECTOR = '[data-sw-mq-auto="1"]'

const MEASURE_HOST_CLASS = 'sw-layout-measure-host'

const EMPTY_METRICS: AutoScrollMetrics = {
  overflow: false,
  distancePx: 0,
  durationSec: 0,
}

function hasClass(el: Element | null | undefined, cls: string): boolean {
  if (el == null) return false
  if (el.classList != null && typeof el.classList.contains === 'function') {
    return el.classList.contains(cls)
  }
  const raw = typeof (el as { className?: unknown }).className === 'string'
    ? (el as { className: string }).className
    : ''
  return raw !== '' && raw.split(/\s+/).includes(cls)
}

function isIgnoredContainer(node: unknown): boolean {
  if (node == null || typeof node !== 'object') return false
  const el = node as {
    nodeType?: number
    getAttribute?: (k: string) => string | null
  }
  if (el.nodeType !== 1) return false
  if (typeof el.getAttribute === 'function' && el.getAttribute(MARQUEE_IGNORE_ATTR) === '1') {
    return true
  }
  return hasClass(el as Element, MEASURE_HOST_CLASS)
}

/** O(深度) 判定节点自身或其祖先是否位于忽略子树内（`data-sw-mq-ignore="1"` 或 `.sw-layout-measure-host`） */
export function isInsideIgnoredSubtree(node: unknown): boolean {
  let cur = node as { nodeType?: number; parentElement?: Element | null; parentNode?: Node | null } | null
  while (cur != null) {
    if (isIgnoredContainer(cur)) return true
    cur = (cur.parentElement ?? cur.parentNode ?? null) as typeof cur
  }
  return false
}

export function isMarqueeHost(node: unknown): node is HTMLElement {
  if (node == null || typeof node !== 'object') return false
  const el = node as { nodeType?: number; getAttribute?: (k: string) => string | null }
  return el.nodeType === 1
    && typeof el.getAttribute === 'function'
    && el.getAttribute(MARQUEE_AUTO_ATTR) === '1'
}

export function findMarqueeInner(host: HTMLElement): HTMLElement | null {
  const children = (host as { children?: ArrayLike<Element> }).children
  if (children != null && typeof children.length === 'number') {
    for (let i = 0; i < children.length; i += 1) {
      const child = children[i] as HTMLElement | undefined
      if (child != null && hasClass(child, 'sw-mq-inner')) return child
    }
  }
  if (typeof host.querySelector === 'function') {
    return host.querySelector('.sw-mq-inner') as HTMLElement | null
  }
  return null
}

function clearOverflowState(host: HTMLElement): void {
  if (host.getAttribute?.(MARQUEE_STATE_ATTR) != null) {
    host.removeAttribute?.(MARQUEE_STATE_ATTR)
  }
  const st = host.style
  if (st != null && typeof st.removeProperty === 'function') {
    if (st.getPropertyValue?.('--sw-mq-dist') !== '') st.removeProperty('--sw-mq-dist')
    if (st.getPropertyValue?.('--sw-mq-dur') !== '') st.removeProperty('--sw-mq-dur')
  }
}

/**
 * 同步单个声明式滚动宿主 `[data-sw-mq-auto="1"]` 的溢出状态与 CSS 动画变量：
 *  - 仅操作 `data-sw-mq-state`、`--sw-mq-dist`、`--sw-mq-dur`；
 *  - 未溢出或缺少 `.sw-mq-inner` 时自动清理状态属性与内联变量。
 */
export function syncMarqueeHost(
  host: HTMLElement,
  opts?: AutoScrollMetricsOptions,
): AutoScrollMetrics {
  const inner = findMarqueeInner(host)
  if (inner == null) {
    clearOverflowState(host)
    return EMPTY_METRICS
  }

  const cw = Number(host.clientWidth) || 0
  const sw = Math.max(Number(inner.scrollWidth) || 0, Number(inner.offsetWidth) || 0)
  const metrics = computeAutoScrollMetrics(cw, sw, opts)

  if (!metrics.overflow) {
    clearOverflowState(host)
    return metrics
  }

  if (host.getAttribute?.(MARQUEE_STATE_ATTR) !== 'overflow') {
    host.setAttribute?.(MARQUEE_STATE_ATTR, 'overflow')
  }
  const st = host.style
  if (st != null && typeof st.setProperty === 'function') {
    const nextDist = `-${String(metrics.distancePx)}px`
    const nextDur = `${String(metrics.durationSec)}s`
    if (st.getPropertyValue?.('--sw-mq-dist') !== nextDist) st.setProperty('--sw-mq-dist', nextDist)
    if (st.getPropertyValue?.('--sw-mq-dur') !== nextDur) st.setProperty('--sw-mq-dur', nextDur)
  }
  return metrics
}

function collectMarqueeHosts(node: unknown, out: HTMLElement[]): void {
  if (node == null || typeof node !== 'object') return
  if (isIgnoredContainer(node)) return
  const stack: unknown[] = [node]
  while (stack.length > 0) {
    const cur = stack.pop()
    if (cur == null || typeof cur !== 'object') continue
    if (isIgnoredContainer(cur)) continue
    if (isMarqueeHost(cur)) out.push(cur)
    const el = cur as {
      firstElementChild?: Element | null
      children?: ArrayLike<Element>
      querySelectorAll?: (sel: string) => ArrayLike<Element>
    }
    if ('firstElementChild' in el) {
      let child = el.firstElementChild
      if (child != null) {
        const kids: Element[] = []
        while (child != null) {
          kids.push(child)
          child = (child as { nextElementSibling?: Element | null }).nextElementSibling ?? null
        }
        for (let i = kids.length - 1; i >= 0; i -= 1) stack.push(kids[i])
      }
      continue
    }
    const children = el.children
    if (children != null && typeof children.length === 'number') {
      for (let i = children.length - 1; i >= 0; i -= 1) {
        stack.push(children[i])
      }
      continue
    }
    if (typeof el.querySelectorAll === 'function') {
      const found = el.querySelectorAll(MARQUEE_HOST_SELECTOR)
      for (let i = 0; i < found.length; i += 1) {
        const item = found[i]
        if (isMarqueeHost(item) && !isInsideIgnoredSubtree(item)) out.push(item)
      }
    }
  }
}

function findClosestMarqueeHost(node: unknown): HTMLElement | null {
  let cur = node as { nodeType?: number; parentElement?: Element | null; parentNode?: Node | null } | null
  while (cur != null) {
    if (isMarqueeHost(cur)) return cur
    cur = (cur.parentElement ?? cur.parentNode ?? null) as typeof cur
  }
  return null
}

/** 立即同步指定根节点下的全部 `[data-sw-mq-auto="1"]` 宿主，返回同步数量 */
export function syncAllMarqueeHosts(root?: ParentNode | null): number {
  const scope = root ?? (typeof document !== 'undefined' ? document : null)
  if (scope == null) return 0
  const hosts: HTMLElement[] = []
  collectMarqueeHosts(scope, hosts)
  const seen = new Set<HTMLElement>()
  for (const host of hosts) {
    if (seen.has(host)) continue
    seen.add(host)
    syncMarqueeHost(host)
  }
  return seen.size
}

/**
 * 安装全站唯一共享胶囊滚动守卫，返回彻底清理全部观察器与调度的卸载函数。
 */
export function installPillMarqueeGuard(root?: ParentNode | null): () => void {
  const targetRoot = root
    ?? (typeof document !== 'undefined' ? (document.body ?? document.documentElement) : null)
  if (targetRoot == null) return () => {}
  const rootNodeType = (targetRoot as { nodeType?: unknown }).nodeType
  if (rootNodeType !== 1 && rootNodeType !== 9 && rootNodeType !== 11) return () => {}

  let disposed = false
  let needsPrune = false
  const tracked = new Set<HTMLElement>()
  const innerToHost = new WeakMap<Element, HTMLElement>()
  const hostToInner = new WeakMap<HTMLElement, Element>()
  const pending = new Set<HTMLElement>()

  let rafId: number | null = null
  let timerId: ReturnType<typeof setTimeout> | null = null

  const flush = (): void => {
    rafId = null
    timerId = null
    if (disposed) {
      needsPrune = false
      pending.clear()
      return
    }
    if (needsPrune) {
      needsPrune = false
      if (tracked.size > 0) {
        for (const host of Array.from(tracked)) {
          if ((host as { isConnected?: boolean }).isConnected === false) {
            untrackHost(host)
          }
        }
      }
    }
    if (pending.size === 0) return
    const batch = Array.from(pending)
    pending.clear()
    for (const host of batch) {
      if (!tracked.has(host)) continue
      if ((host as { isConnected?: boolean }).isConnected === false) {
        untrackHost(host)
        continue
      }
      syncMarqueeHost(host)
    }
  }

  const scheduleFlush = (): void => {
    if (disposed || rafId != null || timerId != null) return
    if (typeof requestAnimationFrame === 'function') {
      rafId = requestAnimationFrame(flush)
    } else {
      timerId = setTimeout(flush, 0)
    }
  }

  const scheduleHost = (host: HTMLElement): void => {
    if (disposed) return
    pending.add(host)
    scheduleFlush()
  }

  const scheduleAll = (): void => {
    if (disposed || tracked.size === 0) return
    for (const host of tracked) pending.add(host)
    scheduleFlush()
  }

  const ro = typeof ResizeObserver === 'function'
    ? new ResizeObserver((entries) => {
      if (disposed) return
      for (const entry of entries) {
        const target = entry.target
        const host = isMarqueeHost(target) ? target : innerToHost.get(target)
        if (host != null && tracked.has(host)) {
          scheduleHost(host)
        }
      }
    })
    : null

  const io = typeof IntersectionObserver === 'function'
    ? new IntersectionObserver((entries) => {
      if (disposed) return
      for (const entry of entries) {
        const host = entry.target as HTMLElement
        if (!tracked.has(host)) continue
        if (entry.isIntersecting === false) {
          if (host.getAttribute?.(MARQUEE_OFFSCREEN_ATTR) !== '1') {
            host.setAttribute?.(MARQUEE_OFFSCREEN_ATTR, '1')
          }
        } else {
          if (host.getAttribute?.(MARQUEE_OFFSCREEN_ATTR) != null) {
            host.removeAttribute?.(MARQUEE_OFFSCREEN_ATTR)
          }
          scheduleHost(host)
        }
      }
    }, { threshold: 0 })
    : null

  const bindHostInner = (host: HTMLElement): void => {
    const prevInner = hostToInner.get(host)
    const nextInner = findMarqueeInner(host)
    if (prevInner === nextInner) return
    if (prevInner != null) {
      ro?.unobserve?.(prevInner)
      innerToHost.delete(prevInner)
      hostToInner.delete(host)
    }
    if (nextInner != null) {
      innerToHost.set(nextInner, host)
      hostToInner.set(host, nextInner)
      ro?.observe(nextInner)
    }
  }

  const trackHost = (host: HTMLElement): void => {
    if (disposed) return
    if (tracked.has(host)) {
      bindHostInner(host)
      scheduleHost(host)
      return
    }
    tracked.add(host)
    ro?.observe(host)
    bindHostInner(host)
    io?.observe(host)
    scheduleHost(host)
  }

  const untrackHost = (host: HTMLElement): void => {
    if (!tracked.has(host)) return
    tracked.delete(host)
    pending.delete(host)
    ro?.unobserve?.(host)
    const prevInner = hostToInner.get(host)
    if (prevInner != null) {
      ro?.unobserve?.(prevInner)
      innerToHost.delete(prevInner)
      hostToInner.delete(host)
    }
    io?.unobserve?.(host)
  }

  const scanAddedNode = (node: unknown): void => {
    if (isIgnoredContainer(node)) return
    const hosts: HTMLElement[] = []
    collectMarqueeHosts(node, hosts)
    for (const host of hosts) {
      trackHost(host)
    }
  }

  const mo = typeof MutationObserver === 'function'
    ? new MutationObserver((mutations) => {
      if (disposed) return
      for (const m of mutations) {
        if (isInsideIgnoredSubtree(m.target)) continue
        if (m.type === 'characterData') {
          const host = findClosestMarqueeHost(m.target)
          if (host != null) trackHost(host)
          continue
        }
        if (m.type === 'childList') {
          const removed = m.removedNodes
          if (removed != null && removed.length > 0 && tracked.size > 0) {
            needsPrune = true
            scheduleFlush()
          }
          const added = m.addedNodes
          if (added != null && added.length > 0) {
            for (let i = 0; i < added.length; i += 1) {
              const node = added[i] as { nodeType?: number } | null | undefined
              if (node == null || (node.nodeType !== 1 && node.nodeType !== 11)) continue
              if (isIgnoredContainer(node)) continue
              scanAddedNode(node)
            }
          }
          const enclosing = findClosestMarqueeHost(m.target)
          if (enclosing != null) trackHost(enclosing)
        }
      }
    })
    : null

  if (mo != null) {
    mo.observe(targetRoot as Node, {
      childList: true,
      subtree: true,
      characterData: true,
    })
  }

  const onWindowResize = (): void => { scheduleAll() }
  const useWindowResizeFallback = ro == null
    && typeof window !== 'undefined'
    && typeof window.addEventListener === 'function'
  if (useWindowResizeFallback) {
    window.addEventListener('resize', onWindowResize)
  }

  if (typeof document !== 'undefined' && document.fonts != null && typeof document.fonts.ready?.then === 'function') {
    void document.fonts.ready.then(() => {
      if (!disposed) scheduleAll()
    })
  }

  scanAddedNode(targetRoot)

  return () => {
    if (disposed) return
    disposed = true
    needsPrune = false
    if (rafId != null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(rafId)
      rafId = null
    }
    if (timerId != null) {
      clearTimeout(timerId)
      timerId = null
    }
    mo?.disconnect()
    ro?.disconnect()
    io?.disconnect()
    if (useWindowResizeFallback && typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      window.removeEventListener('resize', onWindowResize)
    }
    tracked.clear()
    pending.clear()
  }
}
