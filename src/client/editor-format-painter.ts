/**
 * 格式刷共享状态 Hook/按钮组件 + 编辑工具栏 4 档位置持久化 Hook/切换器/自由浮动拖拽手柄。
 * 供单节点正文编辑器（artifact-edit）、块编辑器（blockeditor）、统一表格编辑器（table-editor）与全局预览（assemblepreview）共用。
 */
import { createElement as h, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ToolbarDropdown } from './unified-toolbar.js'
import { useHorizontalScrollEnhancer } from './ui-shared-base.js'
import { getWorkspaceAvailWidth, SW_IM_DOCK_CHANGE_EVENT } from './im-dock-state.js'
import {
  clampFloatingToolbarPos,
  DEFAULT_EDITOR_TOOLBAR_LAYOUT,
  EDITOR_TOOLBAR_LAYOUT_STORAGE_KEY,
  EDITOR_TOOLBAR_MODE_OPTIONS,
  parseEditorToolbarLayoutPref,
  serializeEditorToolbarLayoutPref,
  shouldRenderToolbarLayoutSwitcher,
  shouldStartFloatContainerDrag,
  type EditorToolbarFloatPos,
  type EditorToolbarLayoutPref,
  type EditorToolbarMode,
} from './editor-format-painter-core.js'

export * from './editor-format-painter-core.js'
export * from './format-painter-state.js'

/* ================================ 1. 工具栏多位置偏好共享 Store & Hook ================================ */

function readLayoutPrefFromStorage(): EditorToolbarLayoutPref {
  if (typeof window === 'undefined') return DEFAULT_EDITOR_TOOLBAR_LAYOUT
  try {
    return parseEditorToolbarLayoutPref(window.localStorage.getItem(EDITOR_TOOLBAR_LAYOUT_STORAGE_KEY))
  } catch {
    return DEFAULT_EDITOR_TOOLBAR_LAYOUT
  }
}

function writeLayoutPrefToStorage(pref: EditorToolbarLayoutPref): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(EDITOR_TOOLBAR_LAYOUT_STORAGE_KEY, serializeEditorToolbarLayoutPref(pref))
  } catch { /* ignore quota/private mode */ }
}

let sharedLayoutPref: EditorToolbarLayoutPref | null = null
const layoutListeners = new Set<(pref: EditorToolbarLayoutPref) => void>()

function getSharedLayoutPref(): EditorToolbarLayoutPref {
  if (sharedLayoutPref == null) sharedLayoutPref = readLayoutPrefFromStorage()
  return sharedLayoutPref
}

function updateSharedLayoutPref(updater: (prev: EditorToolbarLayoutPref) => EditorToolbarLayoutPref): void {
  const prev = getSharedLayoutPref()
  const next = updater(prev)
  sharedLayoutPref = next
  writeLayoutPrefToStorage(next)
  for (const fn of layoutListeners) fn(next)
}

export function useEditorToolbarLayout(): {
  layout: EditorToolbarLayoutPref
  setMode: (mode: EditorToolbarMode) => void
  setFloatPos: (pos: EditorToolbarFloatPos) => void
  resetToTop: () => void
} {
  const [layout, setLayout] = useState<EditorToolbarLayoutPref>(() => getSharedLayoutPref())
  useEffect(() => {
    setLayout(getSharedLayoutPref())
    const listener = (next: EditorToolbarLayoutPref): void => setLayout(next)
    layoutListeners.add(listener)
    const onStorage = (e: StorageEvent): void => {
      if (e.key === EDITOR_TOOLBAR_LAYOUT_STORAGE_KEY) {
        const parsed = parseEditorToolbarLayoutPref(e.newValue)
        sharedLayoutPref = parsed
        setLayout(parsed)
      }
    }
    if (typeof window !== 'undefined') window.addEventListener('storage', onStorage)
    return () => {
      layoutListeners.delete(listener)
      if (typeof window !== 'undefined') window.removeEventListener('storage', onStorage)
    }
  }, [])

  return {
    layout,
    setMode: (mode) => updateSharedLayoutPref((prev) => ({ ...prev, mode })),
    setFloatPos: (floatPos) => updateSharedLayoutPref((prev) => ({ ...prev, floatPos })),
    resetToTop: () => updateSharedLayoutPref((prev) => ({ ...prev, mode: 'top' })),
  }
}

function toolbarDockIconSvg(mode: EditorToolbarMode): unknown {
  return h('svg', {
    width: 13,
    height: 13,
    viewBox: '0 0 16 16',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.4,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    'aria-hidden': 'true',
  },
    h('rect', { x: 2, y: 2.5, width: 12, height: 11, rx: 1.6 }),
    mode === 'bottom'
      ? h('path', { d: 'M2.5 10.5h11' })
      : mode === 'follow'
        ? h('path', { d: 'M5 8h6M8 5.5v5' })
        : mode === 'float'
          ? h('rect', { x: 5, y: 5.5, width: 6, height: 3.5, rx: 0.8 })
          : h('path', { d: 'M2.5 5.8h11' }),
  )
}

export interface ToolbarLayoutSwitcherProps {
  mode: EditorToolbarMode
  isMobile?: boolean
  hideFollow?: boolean
  btnClassName?: string
  onSelectMode: (mode: EditorToolbarMode) => void
}

/** 紧凑型「工具栏位置 ▾」下拉切换器（支持 顶部固定 / 底部停靠 / 跟随编辑块 / 自由拖动悬浮） */
export function ToolbarLayoutSwitcher(props: ToolbarLayoutSwitcherProps): unknown {
  if (!shouldRenderToolbarLayoutSwitcher(props.isMobile === true, props.hideFollow === true)) return null
  const btnCls = (props.btnClassName ?? 'sw-mini') + ' sw-tblayout-btn' + (props.mode !== 'top' ? ' on' : '')
  const curOpt = EDITOR_TOOLBAR_MODE_OPTIONS.find((o) => o.value === props.mode) ?? EDITOR_TOOLBAR_MODE_OPTIONS[0]
  const visibleOpts = EDITOR_TOOLBAR_MODE_OPTIONS.filter((o) => {
    if (props.isMobile === true && o.value === 'float') return false
    if (props.hideFollow === true && o.value === 'follow') return false
    return true
  })

  return h(ToolbarDropdown, {
    label: [
      h('span', { key: 'ic', className: 'sw-tblayout-ic' }, toolbarDockIconSvg(props.mode)),
      h('span', { key: 'lbl' }, props.mode === 'top' ? '工具栏位置 ▾' : ('位置:' + curOpt.shortLabel + ' ▾')),
    ],
    title: '切换编辑工具栏停靠位置（当前：' + curOpt.label + '，跨全局预览与单节点编辑自动记忆）',
    btnClassName: btnCls,
    menuStyle: { minWidth: '176px' },
  },
    h('div', { className: 'sw-flt-drop-sec' }, '编辑工具栏位置'),
    ...visibleOpts.map((opt) => h('button', {
      key: 'pos-' + opt.value,
      type: 'button',
      className: 'sw-be-btn sw-tblayout-opt' + (props.mode === opt.value ? ' on' : ''),
      title: opt.desc,
      onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(),
      onClick: () => props.onSelectMode(opt.value),
    },
      h('span', { className: 'sw-tblayout-chk' }, props.mode === opt.value ? '✓' : ''),
      h('span', { className: 'sw-tblayout-txt' }, opt.label),
    )),
  )
}

/* ================================ 3. 共用水平拖滚插槽 RibbonScrollSlot ================================ */

export interface RibbonScrollSlotProps {
  /** Portal 挂载宿主 ref（指向内部 .sw-ribbon-slot） */
  slotRef: (el: HTMLDivElement | null) => void
  /** 可选：附加到 .sw-ribbon-slot 的类名（如 sw-ap-ribbon-slot） */
  slotClassName?: string
  /** 是否显示 Portal 宿主（默认 true；false 时展示 fallback） */
  slotVisible?: boolean
  /** slotVisible === false 时的后备内容（如章节标题快捷条或 RibbonPlaceholderBar） */
  fallback?: unknown
  className?: string
  ariaLabel?: string
}

/**
 * 顶部/底部固定格式工具栏共用横向滚动插槽：
 * 复用 `useHorizontalScrollEnhancer`，支持鼠标左键横向拖滚（>5px 拦截误触 click）、
 * 滚轮纵向转横向滚动，以及左右溢出渐变与 `‹ / ›` 步进翻页箭头（不抢占正文焦点）。
 */
export function RibbonScrollSlot(props: RibbonScrollSlotProps): unknown {
  const scrollerRef = useRef<HTMLDivElement | null>(null)
  const { ref: hscrollRef, canLeft, canRight, overflows, scrollByStep } = useHorizontalScrollEnhancer(scrollerRef)
  const showSlot = props.slotVisible !== false

  const preventBlur = (e: { preventDefault(): void; stopPropagation(): void }): void => {
    e.preventDefault()
    e.stopPropagation()
  }

  return h('div', {
    className: 'sw-ribbon-scroll-wrap' + (overflows ? ' has-overflow' : '') + (props.className ? ' ' + props.className : ''),
  },
    h('div', {
      ref: hscrollRef,
      className: 'sw-ribbon-scroller' + (overflows ? ' is-scrollable' : ''),
      'data-sw-no-swipe-back': '1',
      'aria-label': props.ariaLabel,
    },
      h('div', {
        className: 'sw-ribbon-slot' + (props.slotClassName ? ' ' + props.slotClassName : ''),
        ref: props.slotRef,
        style: showSlot ? undefined : { display: 'none' },
      }),
      !showSlot ? (props.fallback ?? null) : null,
    ),
    h('span', { className: 'sw-hscroll-fade left' + (canLeft ? ' on' : '') },
      h('span', {
        role: 'button',
        tabIndex: -1,
        'aria-label': '向左滚动工具栏',
        className: 'sw-hscroll-arrow',
        onMouseDown: preventBlur,
        onClick: (e: { stopPropagation(): void }) => {
          e.stopPropagation()
          scrollByStep(-1)
        },
      }, '‹'),
    ),
    h('span', { className: 'sw-hscroll-fade right' + (canRight ? ' on' : '') },
      h('span', {
        role: 'button',
        tabIndex: -1,
        'aria-label': '向右滚动工具栏',
        className: 'sw-hscroll-arrow',
        onMouseDown: preventBlur,
        onClick: (e: { stopPropagation(): void }) => {
          e.stopPropagation()
          scrollByStep(1)
        },
      }, '›'),
    ),
  )
}

/* ================================ 4. 自由浮动工具栏拖拽 Hook、⋮⋮ 手柄与独立格式浮窗 ================================ */

export function useFloatingRibbonDrag(
  enabled: boolean,
  savedPos: EditorToolbarFloatPos,
  onCommitPos: (pos: EditorToolbarFloatPos) => void,
  barRef: { current: HTMLDivElement | null },
): {
  pos: EditorToolbarFloatPos
  dragging: boolean
  onHandlePointerDown: (e: PointerEvent) => void
  onContainerPointerDown: (e: PointerEvent) => void
} {
  const [livePos, setLivePos] = useState<EditorToolbarFloatPos>(savedPos)
  const livePosRef = useRef<EditorToolbarFloatPos>(livePos)
  livePosRef.current = livePos
  const [dragging, setDragging] = useState(false)
  const dragRef = useRef<{
    pointerId: number
    startX: number
    startY: number
    originX: number
    originY: number
    lastPos: EditorToolbarFloatPos
  } | null>(null)

  useEffect(() => {
    if (!enabled || typeof window === 'undefined') {
      setLivePos(savedPos)
      return
    }
    const clampWithBase = (base: EditorToolbarFloatPos): void => {
      const rect = barRef.current?.getBoundingClientRect()
      const clamped = clampFloatingToolbarPos(
        base,
        rect?.width ?? 420,
        rect?.height ?? 44,
        getWorkspaceAvailWidth(),
        window.innerHeight,
      )
      setLivePos((prev) => (prev.x === clamped.x && prev.y === clamped.y ? prev : clamped))
    }
    const clampFromSaved = (): void => clampWithBase(savedPos)
    const clampFromLive = (): void => {
      if (dragRef.current != null) return
      clampWithBase(livePosRef.current)
    }
    clampFromSaved()
    const rafId = window.requestAnimationFrame(clampFromSaved)
    window.addEventListener('resize', clampFromLive)
    window.addEventListener(SW_IM_DOCK_CHANGE_EVENT, clampFromLive)
    let ro: ResizeObserver | null = null
    if (typeof ResizeObserver === 'function' && barRef.current != null) {
      ro = new ResizeObserver(clampFromLive)
      ro.observe(barRef.current)
    }
    return () => {
      window.cancelAnimationFrame(rafId)
      window.removeEventListener('resize', clampFromLive)
      window.removeEventListener(SW_IM_DOCK_CHANGE_EVENT, clampFromLive)
      ro?.disconnect()
    }
  }, [enabled, savedPos.x, savedPos.y])

  useEffect(() => {
    if (!dragging || typeof window === 'undefined') return
    const onMove = (e: PointerEvent): void => {
      const d = dragRef.current
      if (d == null || e.pointerId !== d.pointerId) return
      const rect = barRef.current?.getBoundingClientRect()
      const next = clampFloatingToolbarPos(
        { x: d.originX + (e.clientX - d.startX), y: d.originY + (e.clientY - d.startY) },
        rect?.width ?? 420,
        rect?.height ?? 44,
        getWorkspaceAvailWidth(),
        window.innerHeight,
      )
      d.lastPos = next
      setLivePos(next)
    }
    const onUp = (e: PointerEvent): void => {
      const d = dragRef.current
      if (d == null || e.pointerId !== d.pointerId) return
      dragRef.current = null
      setDragging(false)
      onCommitPos(d.lastPos)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
    return () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
    }
  }, [dragging, onCommitPos])

  const beginDrag = (e: PointerEvent): void => {
    if (!enabled) return
    e.preventDefault()
    e.stopPropagation()
    try { (e.currentTarget as HTMLElement | null)?.setPointerCapture?.(e.pointerId) } catch { /* ignore */ }
    const origin = livePosRef.current
    dragRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      originX: origin.x,
      originY: origin.y,
      lastPos: origin,
    }
    setDragging(true)
  }

  const onHandlePointerDown = (e: PointerEvent): void => {
    if (e.button !== 0) return
    beginDrag(e)
  }

  const onContainerPointerDown = (e: PointerEvent): void => {
    if (!enabled) return
    if (!shouldStartFloatContainerDrag(e.target as { closest?: (selector: string) => unknown } | null, e.button)) return
    beginDrag(e)
  }

  return { pos: livePos, dragging, onHandlePointerDown, onContainerPointerDown }
}

/** 自由浮动模式左侧 `⋮⋮` 拖动手柄（支持 PointerEvent 拖拽移动，双击快捷吸回顶部） */
export function FloatingRibbonDragHandle(props: {
  dragging: boolean
  onPointerDown: (e: PointerEvent) => void
  onDoubleClick: () => void
}): unknown {
  return h('button', {
    type: 'button',
    className: 'sw-ribbon-drag' + (props.dragging ? ' is-dragging' : ''),
    title: '按住拖动移动工具栏位置，双击快捷吸回顶部',
    'aria-label': '拖动工具栏位置',
    onPointerDown: props.onPointerDown,
    onDoubleClick: (e: { stopPropagation(): void }) => {
      e.stopPropagation()
      props.onDoubleClick()
    },
  }, '⋮⋮')
}

export interface FloatingFormatCardProps {
  visible: boolean
  cardRef: { current: HTMLDivElement | null }
  pos: EditorToolbarFloatPos
  dragging: boolean
  onHandlePointerDown: (e: PointerEvent) => void
  onContainerPointerDown: (e: PointerEvent) => void
  onDoubleClickHandle: () => void
  slotRef: (el: HTMLDivElement | null) => void
  slotVisible?: boolean
  extraContent?: unknown
  idleHint?: string
  ariaLabel?: string
}

/**
 * 自由拖动纯净格式浮窗（经 `createPortal(..., document.body)` 挂载）：
 *  - 彻底规避外层弹窗 `transform` / `overflow` 干扰，确保 `left / top` 与视口 1:1 对齐；
 *  - 仅承载格式按钮（自动 1～2 行紧凑折行、零按钮截断），空闲态收拢为轻量胶囊提示。
 */
export function FloatingFormatCard(props: FloatingFormatCardProps): unknown {
  if (!props.visible || typeof document === 'undefined' || document.body == null) return null
  const showSlot = props.slotVisible !== false
  return createPortal(
    h('div', {
      ref: props.cardRef,
      className: 'sw-float-fmt-card' + (props.dragging ? ' is-dragging' : '') + (!showSlot && props.extraContent == null ? ' is-idle' : ''),
      style: {
        left: String(props.pos.x) + 'px',
        top: String(props.pos.y) + 'px',
      },
      role: 'toolbar',
      'aria-label': props.ariaLabel ?? '自由悬浮格式工具栏',
      onPointerDown: props.onContainerPointerDown,
    },
      h(FloatingRibbonDragHandle, {
        dragging: props.dragging,
        onPointerDown: props.onHandlePointerDown,
        onDoubleClick: props.onDoubleClickHandle,
      }),
      h('div', {
        className: 'sw-ribbon-slot',
        ref: props.slotRef,
        style: showSlot ? undefined : { display: 'none' },
      }),
      !showSlot
        ? (props.extraContent ?? h('span', { className: 'sw-float-idle-pill' }, props.idleHint ?? '点击段落或表格开始编辑'))
        : null,
    ),
    document.body,
  )
}
