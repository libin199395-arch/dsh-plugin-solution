/**
 * 全站移动端软键盘统一守卫与安全可视区对齐引擎（零 React / 零外部依赖，可被 Node 24 原生单测直接导入）：
 *  - 双内核模式状态机：统一识别 Overlay（iOS / 浮层键盘，含 visualViewport.offsetTop > 0）与 adjustResize（鸿蒙 / 安卓视口缩高，按方向维护基线高度）；
 *  - 聚焦输入区安全带对齐：计算 [safeTop, safeBottom]（自动避让顶栏、固定底栏与软键盘），支持单行输入框、高多行 textarea 与 contenteditable 光标行精准定位；
 *  - 防破坏与 100% 复原：仅滚动真实纵向滚动容器，发现 overflow:hidden 祖先被浏览器隐式滚出 scrollTop/scrollLeft 时即时归零复位；必要时临时挂载底部安全留白，键盘收起或失焦后零残留清除；
 *  - 共享快照订阅：向 ArtifactEditModal / XlsxEditorModal / QuickCaptureSheet / PolishPopover / ToolbarDropdown 提供单一真源视口状态。
 */

export const MOBILE_KB_OVERLAY_THRESHOLD_PX = 80
export const MOBILE_KB_RESIZE_THRESHOLD_PX = 120
export const MOBILE_KB_CLOSE_RECOVERY_PX = 40
export const MOBILE_KB_MIN_VV_HEIGHT_PX = 220
export const MOBILE_KB_MAX_WIDTH_PX = 960
export const MOBILE_KB_WIDTH_RESET_DELTA_PX = 40
export const MOBILE_KB_SAFE_TOP_GAP_PX = 8
export const MOBILE_KB_SAFE_BOTTOM_GAP_PX = 12
export const MOBILE_KB_TARGET_BAND_RATIO = 0.35
export const MOBILE_KB_FOCUSOUT_DELAY_MS = 140

export type MobileKeyboardMode = 'none' | 'overlay' | 'resize'
export type ScreenOrientationBucket = 'portrait' | 'landscape'

export interface MobileKeyboardBaselines {
  portrait: number
  landscape: number
  lastWidth: number
  lastOrientation: ScreenOrientationBucket | null
}

export interface MobileKeyboardComputeInput {
  innerWidth: number
  innerHeight: number
  vvHeight: number
  vvOffsetTop: number
  vvScale?: number
  coarsePointer: boolean
  imDocked: boolean
  hasEditableFocus: boolean
  baselines?: MobileKeyboardBaselines
}

export interface MobileKeyboardSnapshot {
  eligible: boolean
  open: boolean
  mode: MobileKeyboardMode
  vvTop: number
  vvHeight: number
  kbHeight: number
  kbBottom: number
}

export interface MobileKeyboardState extends MobileKeyboardSnapshot {
  baselines: MobileKeyboardBaselines
}

export interface SafeBandRect {
  top: number
  bottom: number
  height?: number
}

export interface SafeBandScrollInput {
  targetRect: SafeBandRect
  isMultiline?: boolean
  caretRect?: SafeBandRect | null
  vvTop: number
  vvHeight: number
  containerRect: SafeBandRect
  stickyHeaderBottom?: number | null
  fixedFooterTop?: number | null
  scrollTop: number
  maxScrollTop: number
  topGap?: number
  bottomGap?: number
}

export interface SafeBandScrollResult {
  safeTop: number
  safeBottom: number
  delta: number
  desiredScrollTop: number
  clampedScrollTop: number
  extraBottomPad: number
  alreadyVisible: boolean
}

const NON_TEXT_INPUT_TYPES = new Set([
  'button',
  'submit',
  'reset',
  'checkbox',
  'radio',
  'file',
  'range',
  'color',
  'image',
  'hidden',
])

const SCOPE_ROOT_SELECTORS = [
  '.sw-aux-pop',
  '.sw-ap-hf-pop',
  '.sw-cov-ai-pop',
  '.sw-regen-pop',
  '.sw-ap-polish',
  '.sw-qc-sheet',
  '.sw-vnote-box',
  '.sw-asr-modal',
  '.sw-tbl-xlsx-box',
  '.sw-tbl-box',
  '.sw-rev-import-box',
  '.sw-rev-diff-box',
  '.sw-rev-modal',
  '.sw-vc-modal',
  '.sw-ap-editbox',
  '.sw-ap-dialog',
  '.sw-im-modal',
  '.sw-ppt-shell',
  '.sw-bill-shell',
  '.sw-todo-drawer',
  '.sw-outline-drawer',
  '.sw-sheet',
  '.sw-root',
].join(',')

const HEADER_SELECTORS = [
  '.sw-sheet-h',
  '.sw-im-hd',
  '.sw-ap-top',
  '.sw-ap-draftbar',
  '.sw-ap-ribbon',
  '.sw-ap-findbar',
  '.sw-vc-head',
  '.sw-rev-head',
  '.sw-rev-dhead',
  '.sw-ppt-top',
  '.sw-ppt-topbar',
  '.sw-bill-head',
  '.sw-todo-head',
  '.sw-memo-head',
  '.sw-home-topbar',
  '.sw-top-island',
  '.sw-head',
  '.sw-panel-h',
  '.sw-panel-subh',
  '.sw-ed-ribbon',
  '.sw-edbar',
  '.sw-be-dock',
  '.sw-nlm-sticky',
  '.sw-scned-sticky',
  '.sw-pdeps-sticky',
  '.sw-orig-sticky',
  '.sw-aux-pop-h',
  '.sw-regen-pop-h',
  '.sw-cov-ai-pop-hd',
  '.sw-ap-polish-hd',
  '.sw-qc-hd',
  '.sw-vnote-hd',
  '.sw-asr-hd',
  '.sw-outline-hd',
  '.sw-outline-flt',
  '.sw-fmt-mobtabs',
  '.sw-pcfg-tabbar',
  '.sw-xlsx-tabs',
  '.sw-block-art > .sw-block-h',
].join(',')

const FOOTER_SELECTORS = [
  '.sw-sheet-fo',
  '.sw-sheet-foot',
  '.sw-sheet-f',
  '.sw-im-comp-wrap',
  '.sw-pdeps-foot',
  '.sw-ap-editft',
  '.sw-vnote-ft',
  '.sw-asr-ft',
  '.sw-qc-ft',
  '.sw-cov-ai-pop-ft',
  '.sw-ap-polish-ft',
  '.sw-regen-pop-f',
  '.sw-bill-ft',
  '.sw-tbl-xlsx-ft',
  '.sw-tbl-statsbar',
].join(',')

interface LikeDomNode {
  nodeType?: number
  tagName?: string
  type?: string
  disabled?: boolean
  readOnly?: boolean
  isContentEditable?: boolean
  parentElement?: LikeDomNode | null
  scrollTop?: number
  scrollLeft?: number
  getAttribute?: (name: string) => string | null
}

/** 创建空的横竖屏基线状态对象 */
export function createInitialBaselines(): MobileKeyboardBaselines {
  return {
    portrait: 0,
    landscape: 0,
    lastWidth: 0,
    lastOrientation: null,
  }
}

/**
 * 精准识别可唤起系统软键盘的可编辑目标：
 *  - 未禁用、非只读的 `<textarea>`；
 *  - 未禁用、非只读且类型不属于按钮/勾选/文件/滑块/颜色/隐藏域的 `<input>`；
 *  - `[contenteditable="true"]`（及 `""` / `"plaintext-only"`）元素或其内部子节点/文本节点。
 */
export function isEditableTarget(el: unknown): boolean {
  if (el == null || typeof el !== 'object') return false
  let cur: LikeDomNode | null = el as LikeDomNode
  if (cur.nodeType === 3) cur = cur.parentElement ?? null
  if (cur == null) return false

  const tag = typeof cur.tagName === 'string' ? cur.tagName.toUpperCase() : ''
  if (tag === 'TEXTAREA') {
    if (cur.disabled === true || cur.readOnly === true) return false
    if (typeof cur.getAttribute === 'function') {
      if (cur.getAttribute('disabled') != null || cur.getAttribute('readonly') != null) return false
    }
    return true
  }
  if (tag === 'INPUT') {
    if (cur.disabled === true || cur.readOnly === true) return false
    if (typeof cur.getAttribute === 'function') {
      if (cur.getAttribute('disabled') != null || cur.getAttribute('readonly') != null) return false
    }
    const rawType = typeof cur.type === 'string' && cur.type !== ''
      ? cur.type
      : (typeof cur.getAttribute === 'function' ? (cur.getAttribute('type') ?? 'text') : 'text')
    const normType = String(rawType).trim().toLowerCase() || 'text'
    return !NON_TEXT_INPUT_TYPES.has(normType)
  }

  let walk: LikeDomNode | null = cur
  while (walk != null) {
    if (typeof walk.getAttribute === 'function') {
      const ce = walk.getAttribute('contenteditable')
      if (ce != null) {
        const norm = ce.trim().toLowerCase()
        if (norm === 'false') return false
        if (norm === 'true' || norm === '' || norm === 'plaintext-only') return true
      }
    }
    if (walk.isContentEditable === true) return true
    walk = walk.parentElement ?? null
  }
  return false
}

/**
 * 双内核模式软键盘状态机（纯函数）：
 *  - Overlay 模式（模式 B）：`vvHeight < innerHeight - 80`（且非双指缩放 `vvScale > 1.05`）；
 *  - adjustResize 模式（模式 A）：按屏幕方向维护未聚焦时的全屏基线高度（宽变化 > 40px 或方向切换重置），
 *    仅在 `hasEditableFocus === true` 且 `baselineHeight - vvHeight >= 120` 时判定激活。
 */
export function computeMobileKeyboardState(input: MobileKeyboardComputeInput): MobileKeyboardState {
  const innerWidth = Number.isFinite(input.innerWidth) && input.innerWidth > 0 ? input.innerWidth : 0
  const innerHeight = Number.isFinite(input.innerHeight) && input.innerHeight > 0 ? input.innerHeight : 0
  const rawVvH = Number.isFinite(input.vvHeight) && input.vvHeight > 0 ? input.vvHeight : innerHeight
  const rawVvTop = Number.isFinite(input.vvOffsetTop) ? Math.max(0, input.vvOffsetTop) : 0
  const vvScale = typeof input.vvScale === 'number' && Number.isFinite(input.vvScale) ? input.vvScale : 1
  const prev = input.baselines ?? createInitialBaselines()
  const nextBaselines: MobileKeyboardBaselines = {
    portrait: prev.portrait,
    landscape: prev.landscape,
    lastWidth: prev.lastWidth,
    lastOrientation: prev.lastOrientation,
  }

  const eligible = !input.imDocked && (innerWidth <= MOBILE_KB_MAX_WIDTH_PX || input.coarsePointer)
  if (!eligible || innerWidth <= 0 || innerHeight <= 0) {
    return {
      eligible: false,
      open: false,
      mode: 'none',
      vvTop: 0,
      vvHeight: Math.max(0, Math.round(rawVvH)),
      kbHeight: 0,
      kbBottom: 0,
      baselines: nextBaselines,
    }
  }

  const rawOrientation: ScreenOrientationBucket = innerWidth >= innerHeight ? 'landscape' : 'portrait'
  const widthChangedSignificantly = prev.lastWidth > 0 && Math.abs(innerWidth - prev.lastWidth) > MOBILE_KB_WIDTH_RESET_DELTA_PX
  // 宽屏手机竖屏（如 421×616，1264×1848 比例）弹出 adjustResize 软键盘变为 421×320 时，
  // 宽未变化但高小于宽导致 rawOrientation 假翻转为 landscape——必须识别为同宽缩高并保持原 portrait 方向桶。
  const isKeyboardAspectFlip = !widthChangedSignificantly
    && prev.lastOrientation === 'portrait'
    && rawOrientation === 'landscape'
    && prev.portrait > innerWidth
    && prev.portrait - rawVvH >= MOBILE_KB_RESIZE_THRESHOLD_PX
  const orientation: ScreenOrientationBucket = isKeyboardAspectFlip ? 'portrait' : rawOrientation
  const orientationChanged = prev.lastOrientation != null && prev.lastOrientation !== orientation
  const maxNowH = Math.max(innerHeight, rawVvH)

  if (orientationChanged || widthChangedSignificantly) {
    nextBaselines[orientation] = maxNowH
  } else if (!input.hasEditableFocus) {
    // 非编辑态下若未处于 Overlay 缩高，则在初始化/变高/普通小幅高度变更（<120px，非键盘回弹残帧）时刷新基线
    if (rawVvH >= innerHeight - MOBILE_KB_CLOSE_RECOVERY_PX) {
      const curBase = nextBaselines[orientation]
      if (curBase <= 0 || innerHeight >= curBase || (curBase - innerHeight) < MOBILE_KB_RESIZE_THRESHOLD_PX) {
        nextBaselines[orientation] = innerHeight
      }
    }
  } else {
    const curBase = nextBaselines[orientation]
    if (curBase <= 0 || maxNowH > curBase) {
      nextBaselines[orientation] = maxNowH
    }
  }
  nextBaselines.lastWidth = innerWidth
  nextBaselines.lastOrientation = orientation

  const baselineHeight = nextBaselines[orientation] > 0 ? nextBaselines[orientation] : innerHeight
  const isPinchZoomed = vvScale > 1.05

  // 模式 B：Overlay（visualViewport 相对 layout viewport 明显缩高）
  if (!isPinchZoomed && rawVvH < innerHeight - MOBILE_KB_OVERLAY_THRESHOLD_PX) {
    const vvTop = Math.max(0, Math.round(rawVvTop))
    const vvHeight = Math.max(MOBILE_KB_MIN_VV_HEIGHT_PX, Math.round(rawVvH))
    const kbHeight = Math.max(0, Math.round(innerHeight - rawVvH - rawVvTop))
    return {
      eligible: true,
      open: true,
      mode: 'overlay',
      vvTop,
      vvHeight,
      kbHeight,
      kbBottom: kbHeight,
      baselines: nextBaselines,
    }
  }

  // 模式 A：adjustResize（布局视口随键盘一起缩高，必须有聚焦可编辑元素且缩高 >= 120px）
  if (input.hasEditableFocus && baselineHeight - rawVvH >= MOBILE_KB_RESIZE_THRESHOLD_PX) {
    const vvTop = Math.max(0, Math.round(rawVvTop))
    const vvHeight = Math.max(MOBILE_KB_MIN_VV_HEIGHT_PX, Math.round(rawVvH))
    const kbHeight = Math.max(0, Math.round(baselineHeight - rawVvH))
    const kbBottom = Math.max(0, Math.round(innerHeight - rawVvH - rawVvTop))
    return {
      eligible: true,
      open: true,
      mode: 'resize',
      vvTop,
      vvHeight,
      kbHeight,
      kbBottom,
      baselines: nextBaselines,
    }
  }

  return {
    eligible: true,
    open: false,
    mode: 'none',
    vvTop: Math.max(0, Math.round(rawVvTop)),
    vvHeight: Math.max(0, Math.round(rawVvH)),
    kbHeight: 0,
    kbBottom: 0,
    baselines: nextBaselines,
  }
}

/**
 * 计算将当前聚焦输入框（或高多行编辑器光标行）滚入可视安全纵带 [safeTop, safeBottom] 所需的最小舒适增量：
 *  - 已完整位于安全带内时返回 delta = 0（零抖动）；
 *  - 需滚入时尽量落在安全带中偏上位置（约 35% 处），硬约束滚后 top >= safeTop 且 bottom <= safeBottom；
 *  - 若滚动容器滑到底仍不足以把目标抬升至 safeBottom 之上，返回需要临时追加的底部安全留白 extraBottomPad。
 */
export function computeScrollIntoSafeBand(params: SafeBandScrollInput): SafeBandScrollResult {
  const topGap = params.topGap ?? MOBILE_KB_SAFE_TOP_GAP_PX
  const bottomGap = params.bottomGap ?? MOBILE_KB_SAFE_BOTTOM_GAP_PX
  const vvTop = Number.isFinite(params.vvTop) ? params.vvTop : 0
  const vvHeight = Number.isFinite(params.vvHeight) && params.vvHeight > 0 ? params.vvHeight : 400
  const vvBottom = vvTop + vvHeight
  const scrollTop = Math.max(0, Number.isFinite(params.scrollTop) ? params.scrollTop : 0)
  const maxScrollTop = Math.max(0, Number.isFinite(params.maxScrollTop) ? params.maxScrollTop : 0)

  const headerFloor = params.stickyHeaderBottom != null && Number.isFinite(params.stickyHeaderBottom)
    ? params.stickyHeaderBottom + topGap
    : -Infinity
  const footerCeil = params.fixedFooterTop != null && Number.isFinite(params.fixedFooterTop)
    ? params.fixedFooterTop - bottomGap
    : Infinity

  const safeTop = Math.max(vvTop + topGap, params.containerRect.top + topGap, headerFloor)
  const safeBottom = Math.min(vvBottom - bottomGap, params.containerRect.bottom - bottomGap, footerCeil)

  const rawTargetH = Math.max(1, params.targetRect.bottom - params.targetRect.top)
  let effTop = params.targetRect.top
  let effBottom = params.targetRect.bottom
  if (params.isMultiline === true) {
    const cr = params.caretRect
    if (cr != null && Number.isFinite(cr.top) && Number.isFinite(cr.bottom) && cr.bottom > cr.top) {
      effTop = cr.top
      effBottom = cr.bottom
    } else if (rawTargetH > 120) {
      effTop = params.targetRect.top
      effBottom = Math.min(params.targetRect.bottom, params.targetRect.top + 48)
    }
  }
  const effHeight = Math.max(1, effBottom - effTop)

  if (effTop >= safeTop && effBottom <= safeBottom) {
    return {
      safeTop,
      safeBottom,
      delta: 0,
      desiredScrollTop: scrollTop,
      clampedScrollTop: scrollTop,
      extraBottomPad: 0,
      alreadyVisible: true,
    }
  }

  const bandH = safeBottom - safeTop
  let goalTop: number
  if (bandH <= effHeight) {
    // 安全带比目标本身窄时，优先保住顶沿/光标不被顶栏裁掉
    goalTop = safeTop
  } else {
    const comfortTop = safeTop + bandH * MOBILE_KB_TARGET_BAND_RATIO
    goalTop = Math.max(safeTop, Math.min(comfortTop, safeBottom - effHeight))
  }

  const rawDelta = Math.round(effTop - goalTop)
  const desiredScrollTop = Math.max(0, scrollTop + rawDelta)
  const clampedScrollTop = Math.min(desiredScrollTop, maxScrollTop)

  // 判断仅靠当前最大可滚距离是否已能把目标底沿抬到 safeBottom 之上
  const availDownDelta = Math.max(0, maxScrollTop - scrollTop)
  const afterBottomAtMax = effBottom - availDownDelta
  let extraBottomPad = 0
  let effectiveTargetScrollTop = clampedScrollTop

  if (desiredScrollTop > maxScrollTop && afterBottomAtMax > safeBottom) {
    const shortfall = Math.ceil(afterBottomAtMax - safeBottom)
    const padGoalScrollTop = Math.min(desiredScrollTop, maxScrollTop + shortfall + 80)
    extraBottomPad = Math.max(shortfall + 16, Math.ceil(padGoalScrollTop - maxScrollTop) + 16)
    effectiveTargetScrollTop = padGoalScrollTop
  } else if (desiredScrollTop <= maxScrollTop) {
    effectiveTargetScrollTop = desiredScrollTop
  }

  return {
    safeTop,
    safeBottom,
    delta: Math.round(effectiveTargetScrollTop - scrollTop),
    desiredScrollTop: Math.round(desiredScrollTop),
    clampedScrollTop: Math.round(clampedScrollTop),
    extraBottomPad: Math.max(0, Math.round(extraBottomPad)),
    alreadyVisible: false,
  }
}

/**
 * 扫描并归零复位任意被浏览器隐式滚出 scrollTop/scrollLeft 的 overflow:hidden / clip 祖先节点，
 * 彻底杜绝聚焦底栏输入框后外层内容卡片标题栏被切飞或卡死。
 */
export function resetHiddenOverflowAncestors(
  el: unknown,
  getStyle?: (node: unknown) => { overflowY?: string; overflowX?: string } | null | undefined,
): number {
  if (el == null || typeof el !== 'object') return 0
  const styleReader = getStyle ?? ((node: unknown) => {
    if (typeof window === 'undefined' || typeof window.getComputedStyle !== 'function') return null
    try {
      return window.getComputedStyle(node as Element)
    } catch {
      return null
    }
  })

  let cur: LikeDomNode | null = el as LikeDomNode
  if (cur.nodeType === 3) cur = cur.parentElement ?? null
  cur = cur?.parentElement ?? null

  const docEl = typeof document !== 'undefined' ? document.documentElement : null
  const bodyEl = typeof document !== 'undefined' ? document.body : null
  let resetCount = 0

  while (cur != null) {
    const tag = typeof cur.tagName === 'string' ? cur.tagName.toUpperCase() : ''
    if (tag === 'HTML' || tag === 'BODY' || cur === (docEl as unknown) || cur === (bodyEl as unknown)) {
      break
    }
    const cs = styleReader(cur)
    const oy = String(cs?.overflowY ?? '').toLowerCase()
    const ox = String(cs?.overflowX ?? '').toLowerCase()
    let touched = false
    if ((oy === 'hidden' || oy === 'clip') && typeof cur.scrollTop === 'number' && cur.scrollTop !== 0) {
      cur.scrollTop = 0
      touched = true
    }
    if ((ox === 'hidden' || ox === 'clip') && typeof cur.scrollLeft === 'number' && cur.scrollLeft !== 0) {
      cur.scrollLeft = 0
      touched = true
    }
    if (touched) resetCount += 1
    cur = cur.parentElement ?? null
  }
  return resetCount
}

/* ---------------- 全局运行时控制器与共享快照 ---------------- */

type MobileKeyboardListener = (snap: MobileKeyboardSnapshot) => void

let installCount = 0
let activeCleanup: (() => void) | null = null
let baselines: MobileKeyboardBaselines = createInitialBaselines()
let currentSnapshot: MobileKeyboardSnapshot = {
  eligible: false,
  open: false,
  mode: 'none',
  vvTop: 0,
  vvHeight: 0,
  kbHeight: 0,
  kbBottom: 0,
}

const listeners = new Set<MobileKeyboardListener>()
let activeEditableEl: HTMLElement | null = null
let paddedContainerEl: HTMLElement | null = null
let paddedBaseBottomPx = 0
let paddedAddedPx = 0
let focusoutTimer: ReturnType<typeof setTimeout> | null = null
let alignTimers: Array<ReturnType<typeof setTimeout>> = []
let alignRafId = 0

function readCoarsePointer(): boolean {
  if (typeof window === 'undefined') return false
  try {
    if (typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches) return true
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

function readImDocked(): boolean {
  if (typeof document === 'undefined') return false
  const docEl = document.documentElement
  if (docEl?.getAttribute?.('data-sw-im-dock') === '1') return true
  const rootEl = document.querySelector?.('.sw-root')
  if (rootEl?.getAttribute?.('data-sw-im-dock') === '1') return true
  if (rootEl?.classList?.contains?.('sw-has-im-dock')) return true
  return false
}

function resolveEditableHost(raw: unknown): HTMLElement | null {
  if (!isEditableTarget(raw)) return null
  let cur: LikeDomNode | null = raw as LikeDomNode
  if (cur.nodeType === 3) cur = cur.parentElement ?? null
  if (cur == null) return null
  const tag = typeof cur.tagName === 'string' ? cur.tagName.toUpperCase() : ''
  if (tag === 'INPUT' || tag === 'TEXTAREA') return cur as unknown as HTMLElement

  let walk: LikeDomNode | null = cur
  let host: LikeDomNode | null = cur
  while (walk != null) {
    if (typeof walk.getAttribute === 'function') {
      const ce = walk.getAttribute('contenteditable')
      if (ce != null) {
        const norm = ce.trim().toLowerCase()
        if (norm === 'true' || norm === '' || norm === 'plaintext-only') {
          host = walk
        }
      }
    }
    walk = walk.parentElement ?? null
  }
  return host as unknown as HTMLElement
}

function isElementConnected(el: HTMLElement | null): boolean {
  if (el == null) return false
  if (typeof el.isConnected === 'boolean') return el.isConnected
  if (typeof document !== 'undefined' && document.documentElement != null && typeof document.documentElement.contains === 'function') {
    return document.documentElement.contains(el)
  }
  return true
}

function currentActiveEditable(): HTMLElement | null {
  if (typeof document === 'undefined') return null
  const act = document.activeElement
  if (act != null && isEditableTarget(act)) {
    return resolveEditableHost(act)
  }
  if (activeEditableEl != null && isElementConnected(activeEditableEl) && document.activeElement === activeEditableEl) {
    return activeEditableEl
  }
  return null
}

function clearScrollPad(): void {
  if (paddedContainerEl != null) {
    try {
      paddedContainerEl.removeAttribute('data-sw-kb-scrollpad')
      paddedContainerEl.style.removeProperty('--sw-kb-pad')
    } catch {
      /* ignore */
    }
    paddedContainerEl = null
    paddedBaseBottomPx = 0
    paddedAddedPx = 0
  }
}

function applyScrollPad(container: HTMLElement, extraPadPx: number): void {
  if (extraPadPx <= 0) return
  if (paddedContainerEl !== container) {
    clearScrollPad()
    let basePb = 0
    if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
      try {
        basePb = parseFloat(window.getComputedStyle(container).paddingBottom) || 0
      } catch {
        basePb = 0
      }
    }
    paddedContainerEl = container
    paddedBaseBottomPx = Math.max(0, Math.round(basePb))
    paddedAddedPx = 0
  }
  paddedAddedPx += Math.max(0, Math.round(extraPadPx))
  const totalPad = paddedBaseBottomPx + paddedAddedPx
  try {
    container.style.setProperty('--sw-kb-pad', `${totalPad}px`)
    container.setAttribute('data-sw-kb-scrollpad', '1')
  } catch {
    /* ignore */
  }
}

function clearAlignTimers(): void {
  if (alignRafId !== 0 && typeof cancelAnimationFrame === 'function') {
    cancelAnimationFrame(alignRafId)
    alignRafId = 0
  }
  for (const t of alignTimers) clearTimeout(t)
  alignTimers = []
}

function clearFocusoutTimer(): void {
  if (focusoutTimer != null) {
    clearTimeout(focusoutTimer)
    focusoutTimer = null
  }
}

function applyRootAttributes(snap: MobileKeyboardSnapshot): void {
  if (typeof document === 'undefined' || document.documentElement == null) return
  const docEl = document.documentElement
  const st = docEl.style
  if (snap.open) {
    docEl.setAttribute?.('data-sw-kb-open', '1')
    docEl.setAttribute?.('data-sw-kb-mode', snap.mode)
    st?.setProperty?.('--sw-vv-top', `${snap.vvTop}px`)
    st?.setProperty?.('--sw-vv-h', `${snap.vvHeight}px`)
    st?.setProperty?.('--sw-kb-h', `${snap.kbHeight}px`)
    st?.setProperty?.('--sw-kb-bottom', `${snap.kbBottom}px`)
  } else {
    docEl.removeAttribute?.('data-sw-kb-open')
    docEl.removeAttribute?.('data-sw-kb-mode')
    st?.removeProperty?.('--sw-vv-top')
    st?.removeProperty?.('--sw-vv-h')
    st?.removeProperty?.('--sw-kb-h')
    st?.removeProperty?.('--sw-kb-bottom')
  }
}

function snapshotsEqual(a: MobileKeyboardSnapshot, b: MobileKeyboardSnapshot): boolean {
  return (
    a.eligible === b.eligible &&
    a.open === b.open &&
    a.mode === b.mode &&
    a.vvTop === b.vvTop &&
    a.vvHeight === b.vvHeight &&
    a.kbHeight === b.kbHeight &&
    a.kbBottom === b.kbBottom
  )
}

function notifyListeners(snap: MobileKeyboardSnapshot): void {
  for (const cb of [...listeners]) {
    try {
      cb(snap)
    } catch {
      /* ignore subscriber errors */
    }
  }
}

function syncKeyboardState(overrideFocus?: boolean): MobileKeyboardSnapshot {
  if (typeof window === 'undefined') return currentSnapshot
  const vv = window.visualViewport
  const innerWidth = typeof window.innerWidth === 'number' ? window.innerWidth : 0
  const innerHeight = typeof window.innerHeight === 'number' ? window.innerHeight : 0
  const vvHeight = vv != null && typeof vv.height === 'number' && vv.height > 0 ? vv.height : innerHeight
  const vvOffsetTop = vv != null && typeof vv.offsetTop === 'number' ? vv.offsetTop : 0
  const vvScale = vv != null && typeof vv.scale === 'number' ? vv.scale : 1

  const editable = currentActiveEditable()
  if (editable != null) activeEditableEl = editable
  const hasEditableFocus = overrideFocus !== undefined ? overrideFocus : editable != null

  const prevOpen = currentSnapshot.open
  const next = computeMobileKeyboardState({
    innerWidth,
    innerHeight,
    vvHeight,
    vvOffsetTop,
    vvScale,
    coarsePointer: readCoarsePointer(),
    imDocked: readImDocked(),
    hasEditableFocus,
    baselines,
  })
  baselines = next.baselines

  const nextSnap: MobileKeyboardSnapshot = {
    eligible: next.eligible,
    open: next.open,
    mode: next.mode,
    vvTop: next.vvTop,
    vvHeight: next.vvHeight,
    kbHeight: next.kbHeight,
    kbBottom: next.kbBottom,
  }

  const changed = !snapshotsEqual(currentSnapshot, nextSnap)
  currentSnapshot = nextSnap
  applyRootAttributes(nextSnap)

  if (!nextSnap.open) {
    if (prevOpen || paddedContainerEl != null) {
      clearScrollPad()
    }
    if (activeEditableEl != null) {
      resetHiddenOverflowAncestors(activeEditableEl)
    }
    if (!hasEditableFocus) activeEditableEl = null
  }

  if (changed) notifyListeners(nextSnap)
  return nextSnap
}

function findScopeRoot(target: HTMLElement): HTMLElement {
  if (typeof target.closest === 'function') {
    const matched = target.closest(SCOPE_ROOT_SELECTORS) as HTMLElement | null
    if (matched != null) return matched
  }
  return (typeof document !== 'undefined' ? document.body : null) ?? target
}

function findVerticalScrollContainer(target: HTMLElement, scopeRoot: HTMLElement): HTMLElement | null {
  if (typeof window === 'undefined' || typeof window.getComputedStyle !== 'function') return null
  let cur: HTMLElement | null = target.parentElement
  let fallbackScrollable: HTMLElement | null = null

  while (cur != null) {
    const tag = cur.tagName?.toUpperCase?.() ?? ''
    if (tag === 'HTML' || tag === 'BODY') break
    let oy = ''
    try {
      oy = String(window.getComputedStyle(cur).overflowY ?? '').toLowerCase()
    } catch {
      oy = ''
    }
    if (oy === 'auto' || oy === 'scroll' || oy === 'overlay') {
      const ch = cur.clientHeight ?? 0
      const sh = cur.scrollHeight ?? 0
      if (sh > ch + 2 && ch >= 40) {
        return cur
      }
      if (fallbackScrollable == null && ch >= 60) {
        fallbackScrollable = cur
      }
    }
    if (cur === scopeRoot) break
    cur = cur.parentElement
  }

  // 检查 scopeRoot 自身是否为滚动容器（如 .sw-todo-drawer / .sw-ap-polish）
  if (fallbackScrollable == null && scopeRoot !== target) {
    try {
      const oy = String(window.getComputedStyle(scopeRoot).overflowY ?? '').toLowerCase()
      if ((oy === 'auto' || oy === 'scroll' || oy === 'overlay') && (scopeRoot.clientHeight ?? 0) >= 60) {
        fallbackScrollable = scopeRoot
      }
    } catch {
      /* ignore */
    }
  }
  return fallbackScrollable
}

function measureStickyHeaderBottom(
  scopeRoot: HTMLElement,
  scrollContainer: HTMLElement,
  target: HTMLElement,
  containerRect: DOMRect,
  vvTop: number,
  vvHeight: number,
): number | null {
  if (typeof scopeRoot.querySelectorAll !== 'function' || typeof window === 'undefined') return null
  const bars = scopeRoot.querySelectorAll(HEADER_SELECTORS)
  let maxBottom: number | null = null
  const midY = vvTop + vvHeight * 0.68

  for (let i = 0; i < bars.length; i += 1) {
    const bar = bars[i] as HTMLElement
    if (bar == null || bar === target || bar === scrollContainer) continue
    if (bar.contains(target) || target.contains(bar)) continue
    const r = bar.getBoundingClientRect()
    if (r.width <= 0 || r.height <= 0) continue
    if (r.right <= containerRect.left + 2 || r.left >= containerRect.right - 2) continue
    if (r.bottom <= vvTop || r.bottom > midY) continue

    const insideScroller = scrollContainer.contains(bar)
    if (insideScroller) {
      let pos = ''
      try {
        pos = String(window.getComputedStyle(bar).position ?? '').toLowerCase()
      } catch {
        pos = ''
      }
      if (pos !== 'sticky' && pos !== 'fixed') continue
      if (r.top > containerRect.top + 84) continue
    } else {
      if (r.top > containerRect.top + 24) continue
    }
    if (maxBottom == null || r.bottom > maxBottom) {
      maxBottom = r.bottom
    }
  }
  return maxBottom
}

function measureFixedFooterTop(
  scopeRoot: HTMLElement,
  scrollContainer: HTMLElement,
  target: HTMLElement,
  containerRect: DOMRect,
  vvTop: number,
  vvHeight: number,
): number | null {
  if (typeof scopeRoot.querySelectorAll !== 'function' || typeof window === 'undefined') return null
  const bars = scopeRoot.querySelectorAll(FOOTER_SELECTORS)
  let minTop: number | null = null
  const vvBottom = vvTop + vvHeight
  const lowerBound = vvTop + vvHeight * 0.35

  for (let i = 0; i < bars.length; i += 1) {
    const bar = bars[i] as HTMLElement
    if (bar == null || bar === target || bar === scrollContainer) continue
    if (bar.contains(target) || target.contains(bar)) continue
    const r = bar.getBoundingClientRect()
    if (r.width <= 0 || r.height <= 0) continue
    if (r.right <= containerRect.left + 2 || r.left >= containerRect.right - 2) continue
    if (r.top < lowerBound || r.top >= vvBottom) continue

    if (scrollContainer.contains(bar)) {
      let pos = ''
      try {
        pos = String(window.getComputedStyle(bar).position ?? '').toLowerCase()
      } catch {
        pos = ''
      }
      if (pos !== 'sticky' && pos !== 'fixed') continue
    }
    if (minTop == null || r.top < minTop) {
      minTop = r.top
    }
  }
  return minTop
}

function readCaretRect(target: HTMLElement, targetRect: DOMRect): SafeBandRect | null {
  const tag = target.tagName?.toUpperCase?.() ?? ''
  if (tag === 'TEXTAREA') {
    const ta = target as HTMLTextAreaElement
    if (targetRect.height <= 120) return null
    try {
      const cs = window.getComputedStyle(ta)
      const lh = parseFloat(cs.lineHeight) || (parseFloat(cs.fontSize) || 14) * 1.5
      const pt = parseFloat(cs.paddingTop) || 0
      const val = ta.value ?? ''
      const pos = typeof ta.selectionStart === 'number' ? ta.selectionStart : val.length
      const linesBefore = val.slice(0, pos).split('\n').length - 1
      const relTop = pt + linesBefore * lh - (ta.scrollTop ?? 0)
      const clampedRelTop = Math.max(0, Math.min(Math.max(0, targetRect.height - lh), relTop))
      const top = targetRect.top + clampedRelTop
      return { top, bottom: Math.min(targetRect.bottom, top + Math.max(20, lh)) }
    } catch {
      return null
    }
  }

  // contenteditable 光标选区矩形
  if (typeof window !== 'undefined' && typeof window.getSelection === 'function') {
    try {
      const sel = window.getSelection()
      if (sel != null && sel.rangeCount > 0) {
        const range = sel.getRangeAt(0)
        if (target.contains(range.startContainer)) {
          const rects = typeof range.getClientRects === 'function' ? range.getClientRects() : null
          const r = rects != null && rects.length > 0 ? rects[rects.length - 1] : range.getBoundingClientRect()
          if (r != null && (r.height > 0 || r.width > 0) && !(r.top === 0 && r.bottom === 0)) {
            return { top: r.top, bottom: r.bottom }
          }
          // 空行光标（<p><br></p>）回退取光标所在块级元素矩形
          const containerNode = range.startContainer.nodeType === 3
            ? range.startContainer.parentElement
            : (range.startContainer as HTMLElement | null)
          if (containerNode != null && containerNode !== target && target.contains(containerNode)) {
            const cr = containerNode.getBoundingClientRect()
            if (cr.height > 0 && cr.height <= 120 && !(cr.top === 0 && cr.bottom === 0)) {
              return { top: cr.top, bottom: cr.bottom }
            }
          }
        }
      }
    } catch {
      /* ignore */
    }
  }
  return null
}

function alignEditableIntoSafeBand(target: HTMLElement): void {
  if (!isElementConnected(target)) return
  const snap = currentSnapshot
  if (!snap.eligible || !snap.open) return

  // 先复位任意被浏览器原生焦点逻辑隐式滚偏的 overflow:hidden / clip 祖先
  resetHiddenOverflowAncestors(target)

  const scopeRoot = findScopeRoot(target)
  const scroller = findVerticalScrollContainer(target, scopeRoot)
  if (scroller == null) return

  // 若焦点切换到了另一个滚动容器，立即释放旧容器的临时底部留白
  if (paddedContainerEl != null && paddedContainerEl !== scroller) {
    clearScrollPad()
  }

  const targetRect = target.getBoundingClientRect()
  if (targetRect.width <= 0 && targetRect.height <= 0) return

  const containerRect = scroller.getBoundingClientRect()
  const stickyHeaderBottom = measureStickyHeaderBottom(
    scopeRoot, scroller, target, containerRect, snap.vvTop, snap.vvHeight,
  )
  const fixedFooterTop = measureFixedFooterTop(
    scopeRoot, scroller, target, containerRect, snap.vvTop, snap.vvHeight,
  )

  const tag = target.tagName?.toUpperCase?.() ?? ''
  const isMultiline = tag === 'TEXTAREA' || (tag !== 'INPUT')
  const caretRect = isMultiline ? readCaretRect(target, targetRect) : null

  const curScrollTop = Math.max(0, scroller.scrollTop ?? 0)
  const maxScrollTop = Math.max(0, (scroller.scrollHeight ?? 0) - (scroller.clientHeight ?? 0))

  const plan = computeScrollIntoSafeBand({
    targetRect: { top: targetRect.top, bottom: targetRect.bottom },
    isMultiline,
    caretRect,
    vvTop: snap.vvTop,
    vvHeight: snap.vvHeight,
    containerRect: { top: containerRect.top, bottom: containerRect.bottom },
    stickyHeaderBottom,
    fixedFooterTop,
    scrollTop: curScrollTop,
    maxScrollTop,
  })

  if (plan.extraBottomPad > 0) {
    applyScrollPad(scroller, plan.extraBottomPad)
  }

  if (plan.delta !== 0) {
    scroller.scrollTop = Math.max(0, curScrollTop + plan.delta)
  }

  // 二次防御复位，防止任何容器滚动联带触发隐式祖先偏移
  resetHiddenOverflowAncestors(target)
}

function scheduleAlignment(target: HTMLElement | null): void {
  clearAlignTimers()
  if (target == null || !isElementConnected(target)) return

  const run = (): void => {
    const cur = currentActiveEditable() ?? target
    if (cur == null || !isElementConnected(cur)) return
    const snap = syncKeyboardState()
    if (!snap.open) return
    alignEditableIntoSafeBand(cur)
  }

  if (typeof requestAnimationFrame === 'function') {
    alignRafId = requestAnimationFrame(() => {
      alignRafId = 0
      run()
    })
  } else {
    run()
  }
  alignTimers.push(setTimeout(run, 120))
  alignTimers.push(setTimeout(run, 280))
}

/** 读取当前移动端软键盘只读快照（自动同步最新视口尺寸） */
export function getMobileKeyboardSnapshot(): MobileKeyboardSnapshot {
  if (installCount === 0 && typeof window !== 'undefined') {
    return syncKeyboardState()
  }
  return currentSnapshot
}

/** 订阅移动端软键盘状态变化（返回幂等退订函数） */
export function subscribeMobileKeyboard(cb: MobileKeyboardListener): () => void {
  listeners.add(cb)
  let unsub = false
  return () => {
    if (unsub) return
    unsub = true
    listeners.delete(cb)
  }
}

/**
 * 供单节点编辑、全文预览直编、在线表格编辑等在动态聚焦或尺寸变化后显式触发一次安全带对齐。
 */
export function nudgeMobileKeyboardAlignment(target?: Element | null): void {
  if (typeof window === 'undefined') return
  const resolved = target != null ? resolveEditableHost(target) : currentActiveEditable()
  if (resolved != null) activeEditableEl = resolved
  const snap = syncKeyboardState()
  if (snap.open && resolved != null) {
    scheduleAlignment(resolved)
  }
}

/**
 * 幂等全局安装移动端软键盘守卫（在根组件 Dock 内挂载一次即可），返回卸载清理函数。
 */
export function installMobileKeyboardGuard(): () => void {
  installCount += 1

  if (installCount === 1 && typeof window !== 'undefined' && typeof document !== 'undefined') {
    const onFocusIn = (ev: Event): void => {
      clearFocusoutTimer()
      const host = resolveEditableHost(ev.target)
      if (host == null) return
      activeEditableEl = host
      resetHiddenOverflowAncestors(host)
      syncKeyboardState(true)
      scheduleAlignment(host)
    }

    const onFocusOut = (): void => {
      clearAlignTimers()
      clearFocusoutTimer()
      focusoutTimer = setTimeout(() => {
        focusoutTimer = null
        const cur = currentActiveEditable()
        if (cur != null) {
          activeEditableEl = cur
          return
        }
        clearScrollPad()
        if (activeEditableEl != null) {
          resetHiddenOverflowAncestors(activeEditableEl)
        }
        activeEditableEl = null
        syncKeyboardState(false)
      }, MOBILE_KB_FOCUSOUT_DELAY_MS)
    }

    const onViewportChange = (): void => {
      const snap = syncKeyboardState()
      const cur = currentActiveEditable()
      if (cur != null) {
        resetHiddenOverflowAncestors(cur)
        if (snap.open) {
          scheduleAlignment(cur)
        }
      }
    }

    document.addEventListener?.('focusin', onFocusIn, true)
    document.addEventListener?.('focusout', onFocusOut, true)
    window.addEventListener?.('resize', onViewportChange)
    window.addEventListener?.('orientationchange', onViewportChange)
    const vv = window.visualViewport
    vv?.addEventListener?.('resize', onViewportChange)
    vv?.addEventListener?.('scroll', onViewportChange)

    syncKeyboardState()

    activeCleanup = () => {
      clearAlignTimers()
      clearFocusoutTimer()
      clearScrollPad()
      document.removeEventListener?.('focusin', onFocusIn, true)
      document.removeEventListener?.('focusout', onFocusOut, true)
      window.removeEventListener?.('resize', onViewportChange)
      window.removeEventListener?.('orientationchange', onViewportChange)
      vv?.removeEventListener?.('resize', onViewportChange)
      vv?.removeEventListener?.('scroll', onViewportChange)
      applyRootAttributes({
        eligible: false,
        open: false,
        mode: 'none',
        vvTop: 0,
        vvHeight: 0,
        kbHeight: 0,
        kbBottom: 0,
      })
    }
  }

  let released = false
  return () => {
    if (released) return
    released = true
    installCount = Math.max(0, installCount - 1)
    if (installCount === 0 && activeCleanup != null) {
      activeCleanup()
      activeCleanup = null
    }
  }
}

/** 仅供自动化单测清理模块内全局状态，避免跨用例串扰 */
export function resetMobileKeyboardGuardForTest(): void {
  clearAlignTimers()
  clearFocusoutTimer()
  clearScrollPad()
  if (activeCleanup != null) {
    activeCleanup()
    activeCleanup = null
  }
  installCount = 0
  activeEditableEl = null
  baselines = createInitialBaselines()
  listeners.clear()
  currentSnapshot = {
    eligible: false,
    open: false,
    mode: 'none',
    vvTop: 0,
    vvHeight: 0,
    kbHeight: 0,
    kbBottom: 0,
  }
  applyRootAttributes(currentSnapshot)
}
