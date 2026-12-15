/**
 * 移动端双通道返回上一级核心引擎（零第三方依赖、零 React 依赖，可被原生 Node 单测直接导入）：
 *  - 通道 A：系统边缘侧滑 / 物理返回键（history.pushState 哨兵 + popstate LIFO 栈式接管 + 安全回收防幽灵栈）
 *  - 通道 B：页内全双向水平滑屏返回（左右滑均触发 + 边缘禁区防双重触发 + 防误触白名单 + 轻量胶囊提示）
 */

export const SWIPE_BACK_EDGE_GUARD_PX = 18
export const SWIPE_BACK_TRIGGER_PX = 76
export const SWIPE_BACK_SLOW_TRIGGER_PX = 104
export const SWIPE_BACK_HINT_PX = 28
export const SWIPE_BACK_AXIS_RATIO = 1.8
export const SWIPE_BACK_MAX_MS = 750

/** 移动端返回栈层级优先级（数值越大越优先退栈；同级按压栈顺序后进先出 LIFO） */
export const MOBILE_BACK_PRIORITY = {
  PAGE: 10,       // 页面根级（如项目工作台 → 返回首页）
  PANE: 20,       // 页内次级视图/抽屉（如节点详情 → 返回目录、首页待办/便签抽屉、大纲抽屉）
  MODAL: 30,      // 一级弹窗/全屏工作台（Sheet、版本管理、合稿预览、意见修订、导入方案、助手、账单）
  MODAL_PANE: 40, // 弹窗内部详情切回列表（知识库/节点管理/原件管理/版本管理/意见修订/导入比对/助手详情）
  SUBMODAL: 50,   // 叠加在弹窗之上的二级子弹窗/对比层（差异对比、合稿对比、overSheet、速记、语音设置）
  LIGHTBOX: 60,   // 最顶层全屏看图/双图对比灯箱
} as const

const BACK_DEBOUNCE_MS = 220
const BACK_TOKEN_KEY = '__swBackToken'

export interface SwipeBackGestureInput {
  startX: number
  viewportWidth: number
  dx: number
  dy: number
  elapsedMs: number
}

export interface SwipeBackGestureResult {
  allowed: boolean
  triggered: boolean
  direction: 'left' | 'right' | null
  progress: number
}

export interface MobileBackEntry {
  label?: string
  priority?: number
  onBack: () => void
}

interface BackStackItem {
  token: string
  label: string
  priority: number
  onBack: () => void
  hasHistoryEntry: boolean
}

const IGNORE_TAG_NAMES = new Set(['INPUT', 'TEXTAREA', 'SELECT'])

const IGNORE_SELECTORS = [
  '[contenteditable="true"]',
  '[data-sw-no-swipe-back="1"]',
  '.sw-md-tblwrap',
  '.sw-tbl-body',
  'pre',
  '.sw-vc-svg-stage',
  '.sw-im-imgbox',
  '.sw-svg-ed',
  '.sw-ppt-canvas',
  '.sw-im-fab',
  '.sw-voice-hud',
  '[role="slider"]',
].join(',')

const backStack: BackStackItem[] = []
let tokenSeq = 0
let pendingProgrammaticBacks = 0
let lastSwipeTriggerAt = 0
let lastPopstateAt = 0
let popstateInstalled = false
let gestureInstallCount = 0
let activePillEl: HTMLDivElement | null = null
let activeGestureCleanup: (() => void) | null = null

/**
 * 纯函数手势判定：
 *  - 起点位于左右边缘禁区（< 18px 或 > viewportWidth - 18px）时返回 allowed: false，让位给系统边缘侧滑通道 A；
 *  - 主轴水平占比需满足 |dx| > |dy| * 1.8；
 *  - 全双向触发：左滑与右滑满足 |dx| >= 76（慢拖 > 750ms 时需 >= 104）即触发返回。
 */
export function evaluateSwipeBackGesture(input: SwipeBackGestureInput): SwipeBackGestureResult {
  const { startX, viewportWidth, dx, dy, elapsedMs } = input
  if (
    !Number.isFinite(startX) ||
    !Number.isFinite(viewportWidth) ||
    viewportWidth <= 0 ||
    startX < SWIPE_BACK_EDGE_GUARD_PX ||
    startX > viewportWidth - SWIPE_BACK_EDGE_GUARD_PX
  ) {
    return { allowed: false, triggered: false, direction: null, progress: 0 }
  }
  const absX = Math.abs(dx)
  const absY = Math.abs(dy)
  const direction: 'left' | 'right' | null = dx > 0 ? 'right' : (dx < 0 ? 'left' : null)
  if (direction == null || !(absX > absY * SWIPE_BACK_AXIS_RATIO)) {
    return { allowed: true, triggered: false, direction: null, progress: 0 }
  }
  const progress = Math.min(1, absX / SWIPE_BACK_TRIGGER_PX)
  const threshold = elapsedMs > SWIPE_BACK_MAX_MS ? SWIPE_BACK_SLOW_TRIGGER_PX : SWIPE_BACK_TRIGGER_PX
  return {
    allowed: true,
    triggered: absX >= threshold,
    direction,
    progress,
  }
}

interface LikeElement {
  nodeType?: number
  tagName?: string
  parentElement?: LikeElement | null
  scrollWidth?: number
  clientWidth?: number
  getAttribute?: (name: string) => string | null
  matches?: (selector: string) => boolean
}

/**
 * 判断触摸起点是否命中防误触白名单（表单输入、显式禁用标记、特殊交互区或具备真实横向滚动余量的容器）。
 */
export function shouldIgnoreSwipeTarget(target: EventTarget | null): boolean {
  if (target == null || typeof target !== 'object') return false
  let cur: LikeElement | null = target as LikeElement
  if (cur.nodeType === 3) cur = cur.parentElement ?? null

  const docEl = typeof document !== 'undefined' ? document.documentElement : null
  const bodyEl = typeof document !== 'undefined' ? document.body : null

  while (cur != null) {
    const tag = typeof cur.tagName === 'string' ? cur.tagName.toUpperCase() : ''
    if (tag !== '' && IGNORE_TAG_NAMES.has(tag)) return true

    if (typeof cur.getAttribute === 'function') {
      if (cur.getAttribute('contenteditable') === 'true') return true
      if (cur.getAttribute('data-sw-no-swipe-back') === '1') return true
      if (cur.getAttribute('role') === 'slider') return true
    }

    if (typeof cur.matches === 'function') {
      try {
        if (cur.matches(IGNORE_SELECTORS)) return true
      } catch {
        /* 忽略异常选择器 */
      }
    }

    if (tag !== 'HTML' && tag !== 'BODY' && cur !== (docEl as unknown) && cur !== (bodyEl as unknown)) {
      const sw = typeof cur.scrollWidth === 'number' ? cur.scrollWidth : 0
      const cw = typeof cur.clientWidth === 'number' ? cur.clientWidth : 0
      if (sw > cw + 4 && typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
        try {
          const ox = window.getComputedStyle(cur as unknown as Element).overflowX
          if (ox === 'auto' || ox === 'scroll') return true
        } catch {
          /* 忽略非标准节点 */
        }
      }
    }

    cur = cur.parentElement ?? null
  }
  return false
}

function isCoarseTouchDevice(): boolean {
  if (typeof window === 'undefined') return false
  try {
    if (typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches) {
      return true
    }
  } catch {
    /* ignore */
  }
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.maxTouchPoints === 'number' && navigator.maxTouchPoints > 0) {
      return true
    }
  } catch {
    /* ignore */
  }
  return false
}

function shouldUseHistoryStack(): boolean {
  if (typeof window === 'undefined' || typeof window.history === 'undefined') return false
  const innerW = typeof window.innerWidth === 'number' ? window.innerWidth : 1280
  if (innerW <= 1024) return true
  return isCoarseTouchDevice()
}

function isSwipeBackViewport(): boolean {
  if (typeof window === 'undefined') return false
  const innerW = typeof window.innerWidth === 'number' ? window.innerWidth : 1280
  if (innerW <= 768) return true
  return innerW <= 1024 && isCoarseTouchDevice()
}

function currentHistoryToken(): string {
  if (typeof window === 'undefined' || typeof window.history === 'undefined') return ''
  const st = window.history.state as Record<string, unknown> | null | undefined
  return st != null && typeof st === 'object' && typeof st[BACK_TOKEN_KEY] === 'string'
    ? String(st[BACK_TOKEN_KEY])
    : ''
}

function recycleHistoryToken(item: BackStackItem): void {
  if (!item.hasHistoryEntry) return
  item.hasHistoryEntry = false
  if (typeof window === 'undefined' || typeof window.history === 'undefined') return
  if (currentHistoryToken() !== item.token) return
  pendingProgrammaticBacks += 1
  try {
    window.history.back()
  } catch {
    pendingProgrammaticBacks = Math.max(0, pendingProgrammaticBacks - 1)
  }
}

/**
 * 选取当前返回栈应最先响应的条目索引：
 * 始终返回 priority 最大且同级中最后压栈（索引最大）的条目，彻底根除 React 子先父后 useEffect 导致的越级直退。
 */
export function pickTopBackIndex(): number {
  if (backStack.length === 0) return -1
  let bestIdx = 0
  let bestPriority = backStack[0].priority
  for (let i = 1; i < backStack.length; i += 1) {
    const p = backStack[i].priority
    if (p >= bestPriority) {
      bestPriority = p
      bestIdx = i
    }
  }
  return bestIdx
}

function handlePopState(): void {
  if (pendingProgrammaticBacks > 0) {
    pendingProgrammaticBacks -= 1
    return
  }
  const now = Date.now()
  if (lastSwipeTriggerAt > 0 && now - lastSwipeTriggerAt < BACK_DEBOUNCE_MS) {
    return
  }
  const idx = pickTopBackIndex()
  if (idx < 0) return
  const [top] = backStack.splice(idx, 1)
  if (top == null) return
  // 浏览器本次 popstate 已弹出栈顶历史记录，回收标记置为 false 防止卸载时二次 history.back()
  top.hasHistoryEntry = false
  lastPopstateAt = now
  top.onBack()
}

function ensurePopstateListener(): void {
  if (popstateInstalled || typeof window === 'undefined' || typeof window.addEventListener !== 'function') return
  window.addEventListener('popstate', handlePopState)
  popstateInstalled = true
}

/**
 * 向全局移动端返回栈压入一层回调，返回幂等清理函数（组件主动关闭或卸载时自动安全回收哨兵历史）。
 */
export function registerMobileBackHandler(entry: MobileBackEntry): () => void {
  ensurePopstateListener()
  tokenSeq += 1
  const token = 'sw-back-' + String(tokenSeq)
  const label = (entry.label ?? '').trim() || '返回上一级'
  let hasHistoryEntry = false

  if (shouldUseHistoryStack() && typeof window.history.pushState === 'function') {
    try {
      const prev = window.history.state
      const nextState = prev != null && typeof prev === 'object'
        ? { ...(prev as Record<string, unknown>), [BACK_TOKEN_KEY]: token }
        : { [BACK_TOKEN_KEY]: token }
      window.history.pushState(nextState, '')
      hasHistoryEntry = true
    } catch {
      /* 沙箱或受限环境下降级为纯内存栈，通道 B 页内手势仍完全可用 */
      hasHistoryEntry = false
    }
  }

  const item: BackStackItem = {
    token,
    label,
    priority: typeof entry.priority === 'number' && Number.isFinite(entry.priority)
      ? entry.priority
      : MOBILE_BACK_PRIORITY.MODAL,
    onBack: entry.onBack,
    hasHistoryEntry,
  }
  backStack.push(item)

  let removed = false
  return () => {
    if (removed) return
    removed = true
    const idx = backStack.indexOf(item)
    if (idx >= 0) {
      backStack.splice(idx, 1)
      recycleHistoryToken(item)
    }
  }
}

/**
 * 主动触发栈顶返回（供通道 B 页内滑屏调用，内置 220ms 防抖与历史哨兵回收）。
 */
export function triggerTopMobileBack(): boolean {
  if (backStack.length === 0) return false
  const now = Date.now()
  if (
    (lastSwipeTriggerAt > 0 && now - lastSwipeTriggerAt < BACK_DEBOUNCE_MS) ||
    (lastPopstateAt > 0 && now - lastPopstateAt < BACK_DEBOUNCE_MS)
  ) {
    return false
  }
  const idx = pickTopBackIndex()
  if (idx < 0) return false
  const [top] = backStack.splice(idx, 1)
  if (top == null) return false
  lastSwipeTriggerAt = now
  recycleHistoryToken(top)
  top.onBack()
  return true
}

export function getMobileBackStackDepth(): number {
  return backStack.length
}

function hideSwipePill(): void {
  if (activePillEl == null) return
  activePillEl.className = 'sw-swipe-back-pill'
  activePillEl.style.opacity = '0'
  activePillEl.style.transform = ''
}

function removeSwipePill(): void {
  if (activePillEl == null) return
  try {
    activePillEl.remove()
  } catch {
    /* ignore */
  }
  activePillEl = null
}

function updateSwipePill(direction: 'left' | 'right', progress: number, ready: boolean, label: string): void {
  if (typeof document === 'undefined' || document.body == null) return
  if (activePillEl == null) {
    const el = document.createElement('div')
    el.className = 'sw-swipe-back-pill'
    el.setAttribute('aria-hidden', 'true')
    document.body.appendChild(el)
    activePillEl = el
  }
  const text = direction === 'right' ? `‹ ${label}` : `${label} ›`
  if (activePillEl.textContent !== text) activePillEl.textContent = text
  const sideCls = direction === 'right' ? 'is-left' : 'is-right'
  activePillEl.className = 'sw-swipe-back-pill is-show ' + sideCls + (ready ? ' is-ready' : '')
  const shift = Math.round(progress * 14)
  const tx = direction === 'right' ? shift : -shift
  activePillEl.style.opacity = String(Math.min(1, 0.35 + progress * 0.65).toFixed(2))
  activePillEl.style.transform = `translate3d(${tx}px, -50%, 0)`
}

/**
 * 幂等安装全局页内全双向滑屏返回监听（passive: true 零阻塞垂直滚动），返回卸载函数。
 */
export function installMobileSwipeBackGesture(): () => void {
  ensurePopstateListener()
  gestureInstallCount += 1

  if (gestureInstallCount === 1 && typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    let tracking: {
      id: number
      startX: number
      startY: number
      startAt: number
      lastX: number
      lastY: number
      lockedAxis: 'none' | 'h' | 'v'
    } | null = null

    const findTouch = (list: TouchList, id: number): Touch | null => {
      for (let i = 0; i < list.length; i += 1) {
        const t = list[i]
        if (t != null && t.identifier === id) return t
      }
      return list.length > 0 ? list[0] : null
    }

    const onTouchStart = (e: TouchEvent): void => {
      if (!isSwipeBackViewport() || backStack.length === 0) return
      if (e.touches == null || e.touches.length !== 1) {
        tracking = null
        hideSwipePill()
        return
      }
      if (shouldIgnoreSwipeTarget(e.target)) {
        tracking = null
        return
      }
      const t = e.touches[0]
      if (t == null) return
      const vw = typeof window.innerWidth === 'number' ? window.innerWidth : 0
      if (t.clientX < SWIPE_BACK_EDGE_GUARD_PX || t.clientX > vw - SWIPE_BACK_EDGE_GUARD_PX) {
        tracking = null
        return
      }
      tracking = {
        id: t.identifier,
        startX: t.clientX,
        startY: t.clientY,
        startAt: Date.now(),
        lastX: t.clientX,
        lastY: t.clientY,
        lockedAxis: 'none',
      }
    }

    const onTouchMove = (e: TouchEvent): void => {
      if (tracking == null) return
      if (e.touches == null || e.touches.length !== 1) {
        tracking = null
        hideSwipePill()
        return
      }
      const t = findTouch(e.touches, tracking.id)
      if (t == null) return
      tracking.lastX = t.clientX
      tracking.lastY = t.clientY
      const dx = t.clientX - tracking.startX
      const dy = t.clientY - tracking.startY
      const absX = Math.abs(dx)
      const absY = Math.abs(dy)

      if (tracking.lockedAxis === 'none' && (absX >= 12 || absY >= 12)) {
        if (absY > absX && absX <= absY * SWIPE_BACK_AXIS_RATIO) {
          tracking.lockedAxis = 'v'
          hideSwipePill()
          return
        }
        if (absX > absY * SWIPE_BACK_AXIS_RATIO) {
          tracking.lockedAxis = 'h'
        }
      }
      if (tracking.lockedAxis === 'v') return

      const res = evaluateSwipeBackGesture({
        startX: tracking.startX,
        viewportWidth: window.innerWidth,
        dx,
        dy,
        elapsedMs: Date.now() - tracking.startAt,
      })
      if (res.allowed && res.direction != null && absX >= SWIPE_BACK_HINT_PX) {
        const topIdx = pickTopBackIndex()
        const topLabel = (topIdx >= 0 ? backStack[topIdx]?.label : undefined) ?? '返回上一级'
        updateSwipePill(res.direction, res.progress, res.triggered, topLabel)
      } else {
        hideSwipePill()
      }
    }

    const onTouchEnd = (e: TouchEvent): void => {
      if (tracking == null) return
      const tr = tracking
      tracking = null
      hideSwipePill()
      if (tr.lockedAxis === 'v') return
      const changed = e.changedTouches != null ? findTouch(e.changedTouches, tr.id) : null
      const endX = changed != null ? changed.clientX : tr.lastX
      const endY = changed != null ? changed.clientY : tr.lastY
      const res = evaluateSwipeBackGesture({
        startX: tr.startX,
        viewportWidth: window.innerWidth,
        dx: endX - tr.startX,
        dy: endY - tr.startY,
        elapsedMs: Date.now() - tr.startAt,
      })
      if (res.allowed && res.triggered) {
        triggerTopMobileBack()
      }
    }

    const onTouchCancel = (): void => {
      tracking = null
      hideSwipePill()
    }

    window.addEventListener('touchstart', onTouchStart, { passive: true })
    window.addEventListener('touchmove', onTouchMove, { passive: true })
    window.addEventListener('touchend', onTouchEnd, { passive: true })
    window.addEventListener('touchcancel', onTouchCancel, { passive: true })

    activeGestureCleanup = () => {
      window.removeEventListener('touchstart', onTouchStart)
      window.removeEventListener('touchmove', onTouchMove)
      window.removeEventListener('touchend', onTouchEnd)
      window.removeEventListener('touchcancel', onTouchCancel)
      removeSwipePill()
    }
  }

  let released = false
  return () => {
    if (released) return
    released = true
    gestureInstallCount = Math.max(0, gestureInstallCount - 1)
    if (gestureInstallCount === 0 && activeGestureCleanup != null) {
      activeGestureCleanup()
      activeGestureCleanup = null
    }
  }
}

/** 仅供自动化单测清理模块内全局状态，避免跨用例串扰 */
export function resetMobileBackNavForTest(): void {
  backStack.length = 0
  tokenSeq = 0
  pendingProgrammaticBacks = 0
  lastSwipeTriggerAt = 0
  lastPopstateAt = 0
  if (activeGestureCleanup != null) {
    activeGestureCleanup()
    activeGestureCleanup = null
  }
  gestureInstallCount = 0
  if (popstateInstalled && typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
    window.removeEventListener('popstate', handlePopState)
  }
  popstateInstalled = false
  removeSwipePill()
}
