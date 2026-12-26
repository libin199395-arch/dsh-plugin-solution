/**
 * 全站「悬浮岛分栏弹窗」共享底座（零第三方依赖，供知识库/文件管理/节点/场景/封面/格式/版本/评审等大型分栏弹窗复用）：
 *  - `SplitModalFrame`：全站唯一两栏/三栏悬浮岛布局容器（左浮岛 + 可选中浮岛 + 右上轻控条浮岛 + 右下纯净内容浮岛与右下角悬浮槽位，标题后严禁数字胶囊，空态不隐身）；
 *  - `SplitAddMenuButton`：全站唯一蓝底「+ 新增…」复合入口按钮 + Portal 防裁切下拉菜单（内置开关、加载禁用态、外部点击与 Esc 收起）；
 *  - `SplitModalWinControls`：右上角固定统一窗口控制组（细竖线 + 可选帮助按钮 + 标准 `.sw-imp-fsbtn` 全屏 + `.sw-x` 关闭）；
 *  - `SplitModalMoreMenu`：轻量 `···` 更多菜单（外部点击与 Esc 自动关闭，收纳低频/破坏性动作）；
 *  - `SplitActionMenuButton`：受控主/次按钮触发的 Portal 下拉菜单（`createPortal(..., document.body)` 锚定在按钮下方，避免被左栏 `overflow: hidden` 裁切）；
 *  - `SplitRowMoreMenu`：列表行尾悬停 `···` Portal 菜单（`createPortal(..., document.body)` + 视口坐标防裁切与底部自动上翻）；
 *  - `SplitModalSearchInput`：全站统一紧凑搜索框（内置放大镜图标、透明内嵌 `<input>`、一键清空 `×` 与可选右侧槽位）；
 *  - `groupItemsByInitial` / `SplitModalAzRail`：全站统一首字母拼音归组与右侧 `A–Z #` 快速定位栏（支持点击、滑动与 HUD 字母浮标）；
 *  - `FloatingHoverPill`：画布右下角半透明悬停浮岛胶囊（默认 0.48 不打扰阅读，悬停/聚焦/触屏立即提亮至 1）。
 */
import { createElement as h, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { getWorkspaceHorizontalBounds } from './im-dock-state.js'
import { AZ_INDEX_LETTERS, compareTextByPinyin, pinyinInitialOf } from './node-manager-dialogs.js'

export interface SplitModalWinControlsProps {
  help?: unknown
  fullscreen?: boolean
  onToggleFullscreen?: () => void
  hideFullscreen?: boolean
  onClose: () => void
}

/**
 * 悬浮岛分栏弹窗右上角固定窗口锚点：`细竖线 | ? | ⛶ | ×`。
 */
export function SplitModalWinControls(props: SplitModalWinControlsProps): unknown {
  const isFullscreen = props.fullscreen === true
  const showFullscreen = props.hideFullscreen !== true && props.onToggleFullscreen != null

  return h('div', { className: 'sw-split-winctls' },
    h('span', { className: 'sw-split-winsep', 'aria-hidden': 'true' }),
    props.help == null ? null : props.help,
    showFullscreen
      ? h('button', {
        type: 'button',
        className: 'sw-imp-fsbtn' + (isFullscreen ? ' on' : ''),
        title: isFullscreen ? '退出全屏' : '全屏展开',
        'aria-label': isFullscreen ? '退出全屏' : '全屏展开',
        'aria-pressed': isFullscreen,
        onClick: props.onToggleFullscreen,
      },
        isFullscreen
          ? h('svg', { width: 15, height: 15, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, 'aria-hidden': 'true' },
            h('path', { d: 'M6 2.5v3.5H2.5M10 2.5v3.5h3.5M6 13.5V10H2.5M10 13.5V10h3.5' }))
          : h('svg', { width: 15, height: 15, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, 'aria-hidden': 'true' },
            h('path', { d: 'M2.5 6V2.5H6M13.5 6V2.5H10M2.5 10v3.5H6M13.5 10v3.5H10' })),
      )
      : null,
    h('button', {
      type: 'button',
      className: 'sw-x',
      title: '关闭',
      'aria-label': '关闭弹层',
      onClick: props.onClose,
    }, '×'),
  )
}

export interface SplitModalMoreMenuProps {
  open: boolean
  onToggle: () => void
  onClose: () => void
  ariaLabel?: string
  title?: string
  children?: unknown
}

/**
 * 悬浮岛轻控条通用 `···` 更多下拉菜单（支持点击外部与 Esc 自动收起）。
 */
export function SplitModalMoreMenu(props: SplitModalMoreMenuProps): unknown {
  const wrapRef = useRef<HTMLDivElement | null>(null)
  const onCloseRef = useRef(props.onClose)
  onCloseRef.current = props.onClose

  useEffect(() => {
    if (!props.open || typeof document === 'undefined') return
    const onPointerDown = (e: Event): void => {
      const target = e.target as globalThis.Node | null
      if (target != null && wrapRef.current?.contains(target)) return
      onCloseRef.current()
    }
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      onCloseRef.current()
    }
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown, true)
    }
  }, [props.open])

  const label = props.ariaLabel ?? '更多操作'
  return h('div', { ref: wrapRef, className: 'sw-split-more-wrap' },
    h('button', {
      type: 'button',
      className: 'sw-mini sw-split-more-btn' + (props.open ? ' on' : ''),
      'aria-haspopup': 'menu',
      'aria-expanded': props.open,
      'aria-label': label,
      title: props.title ?? label,
      onClick: (e: { stopPropagation?: () => void }) => {
        e.stopPropagation?.()
        props.onToggle()
      },
    }, '···'),
    props.open
      ? h('div', {
        className: 'sw-split-more-menu',
        role: 'menu',
        'aria-label': label,
        onClick: (e: { stopPropagation?: () => void }) => e.stopPropagation?.(),
      }, props.children)
      : null,
  )
}

export interface SplitModalSearchInputProps {
  value: string
  onChange: (v: string) => void
  placeholder: string
  ariaLabel: string
  className?: string
  inputClassName?: string
  clearLabel?: string
  rightSlot?: unknown
}

/**
 * 全站统一紧凑搜索框（放大镜图标 + 透明内嵌输入框 + 一键清空 `×` + 可选右侧微钮槽）。
 */
export function SplitModalSearchInput(props: SplitModalSearchInputProps): unknown {
  const clearText = props.clearLabel ?? '清空搜索'
  return h('div', {
    className: 'sw-split-search' + (props.className != null && props.className !== '' ? ' ' + props.className : ''),
  },
    h('svg', {
      className: 'sw-split-search-ico',
      width: 14,
      height: 14,
      viewBox: '0 0 16 16',
      fill: 'none',
      stroke: 'currentColor',
      strokeWidth: 1.6,
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
      'aria-hidden': 'true',
    },
      h('circle', { cx: 7, cy: 7, r: 4.75 }),
      h('path', { d: 'M10.6 10.6L14 14' }),
    ),
    h('input', {
      type: 'text',
      className: 'sw-split-search-in' + (props.inputClassName != null && props.inputClassName !== '' ? ' ' + props.inputClassName : ''),
      value: props.value,
      placeholder: props.placeholder,
      'aria-label': props.ariaLabel,
      onChange: (e: { target: { value: string } }) => props.onChange(e.target.value),
    }),
    props.value !== ''
      ? h('button', {
        type: 'button',
        className: 'sw-split-search-clr',
        title: clearText,
        'aria-label': clearText,
        onClick: () => props.onChange(''),
      }, '×')
      : null,
    props.rightSlot != null
      ? h('span', { className: 'sw-split-search-right' }, props.rightSlot)
      : null,
  )
}

export interface FloatingHoverPillProps {
  className?: string
  ariaLabel?: string
  children?: unknown
}

/**
 * 画布右下角半透明悬停浮岛胶囊（默认 `opacity: 0.48`，悬停/聚焦/触屏设备自动提亮至 `1`）。
 */
export function FloatingHoverPill(props: FloatingHoverPillProps): unknown {
  return h('div', {
    className: 'sw-canvas-floatpill' + (props.className != null && props.className !== '' ? ' ' + props.className : ''),
    role: props.ariaLabel != null && props.ariaLabel !== '' ? 'group' : undefined,
    'aria-label': props.ariaLabel,
  }, props.children)
}

/**
 * 按中文拼音首字母（A–Z）与符号/数字（#）将条目分组并稳定排序，仅返回非空分组。
 */
export function groupItemsByInitial<T>(
  items: readonly T[],
  getTitle: (item: T) => string,
): Array<{ letter: string; items: T[] }> {
  const map = new Map<string, T[]>()
  for (const it of items) {
    const raw = pinyinInitialOf(getTitle(it))
    const letter = AZ_INDEX_LETTERS.includes(raw) ? raw : '#'
    const bucket = map.get(letter)
    if (bucket != null) bucket.push(it)
    else map.set(letter, [it])
  }
  const out: Array<{ letter: string; items: T[] }> = []
  for (const letter of AZ_INDEX_LETTERS) {
    const list = map.get(letter)
    if (list == null || list.length === 0) continue
    out.push({
      letter,
      items: [...list].sort((a, b) => compareTextByPinyin(getTitle(a), getTitle(b))),
    })
  }
  return out
}

export interface SplitModalAzRailProps {
  availableLetters: ReadonlySet<string>
  activeLetter?: string
  hudLetter?: string
  ariaLabel?: string
  onSelectLetter: (letter: string, showHud: boolean) => void
}

/**
 * 全站统一列表右侧 `A–Z #` 首字母快速定位栏（支持点击、指针按住滑动连续定位及中心字母 HUD 浮标）。
 */
export function SplitModalAzRail(props: SplitModalAzRailProps): unknown {
  const scrubbingRef = useRef(false)
  const selectIfAvailable = (letter: string): void => {
    if (letter === '' || !props.availableLetters.has(letter)) return
    props.onSelectLetter(letter, true)
  }

  const navEl = h('nav', {
    key: 'azrail',
    className: 'sw-nlm-azrail',
    'aria-label': props.ariaLabel ?? '首字母快速索引',
    onPointerDown: (e: PointerEvent & { currentTarget: HTMLElement; target: EventTarget | null }) => {
      const btn = (e.target as HTMLElement | null)?.closest?.('[data-az-btn]') as HTMLElement | null
      const letter = btn?.getAttribute('data-az-btn') ?? ''
      scrubbingRef.current = true
      try { e.currentTarget.setPointerCapture(e.pointerId) } catch { /* ignore */ }
      selectIfAvailable(letter)
    },
    onPointerMove: (e: PointerEvent) => {
      if (!scrubbingRef.current || typeof document === 'undefined') return
      const hit = document.elementFromPoint(e.clientX, e.clientY) as HTMLElement | null
      const btn = hit?.closest?.('[data-az-btn]') as HTMLElement | null
      const letter = btn?.getAttribute('data-az-btn') ?? hit?.getAttribute?.('data-az-btn') ?? ''
      selectIfAvailable(letter)
    },
    onPointerUp: (e: PointerEvent & { currentTarget: HTMLElement }) => {
      scrubbingRef.current = false
      try { e.currentTarget.releasePointerCapture(e.pointerId) } catch { /* ignore */ }
    },
    onPointerCancel: () => { scrubbingRef.current = false },
  },
    ...AZ_INDEX_LETTERS.map((letter) => {
      const has = props.availableLetters.has(letter)
      return h('button', {
        key: 'az-' + letter,
        type: 'button',
        tabIndex: has ? 0 : -1,
        'data-az-btn': letter,
        'aria-disabled': !has,
        className: 'sw-nlm-azbtn' + (has ? '' : ' is-empty') + (has && props.activeLetter === letter ? ' on' : ''),
        onClick: () => selectIfAvailable(letter),
      }, letter)
    }),
  )

  if (props.hudLetter != null && props.hudLetter !== '') {
    return [
      navEl,
      h('div', { key: 'azhud', className: 'sw-nlm-azhud', 'aria-hidden': 'true' }, props.hudLetter),
    ]
  }
  return navEl
}

/**
 * 计算行尾 `···` Portal 菜单视口坐标（自动防右侧/底部溢出，底部空间不足时向上翻折）。
 */
export function computeSplitRowMenuPos(
  rect: { top: number; bottom: number; left: number; right: number },
  viewportW: number,
  viewportH: number,
  menuW: number,
  menuH: number,
): { top: number; left: number; flippedUp: boolean } {
  const margin = 8
  const gap = 4
  const maxLeft = Math.max(margin, viewportW - menuW - margin)
  const left = Math.max(margin, Math.min(rect.right - menuW, maxLeft))
  const belowTop = rect.bottom + gap
  const spaceBelow = viewportH - rect.bottom - margin
  const spaceAbove = rect.top - margin
  let top = belowTop
  let flippedUp = false
  if (belowTop + menuH > viewportH - margin && spaceAbove > spaceBelow) {
    top = Math.max(margin, rect.top - gap - menuH)
    flippedUp = true
  } else {
    top = Math.max(margin, Math.min(belowTop, Math.max(margin, viewportH - menuH - margin)))
  }
  return { top: Math.round(top), left: Math.round(left), flippedUp }
}

export interface SplitRowMoreMenuProps {
  open: boolean
  onToggle: () => void
  onClose: () => void
  ariaLabel?: string
  title?: string
  children?: unknown
}

/**
 * 列表行尾悬停 `···` Portal 菜单：
 * - 平时随行隐藏，悬停/聚焦/触屏或菜单展开（`.is-open`）时可见；
 * - 弹层通过 `createPortal(..., document.body)` 挂载并按触发按钮视口坐标定位，彻底避免被列表滚动容器裁切。
 */
export function SplitRowMoreMenu(props: SplitRowMoreMenuProps): unknown {
  const wrapRef = useRef<HTMLSpanElement | null>(null)
  const btnRef = useRef<HTMLButtonElement | null>(null)
  const menuRef = useRef<HTMLDivElement | null>(null)
  const onCloseRef = useRef(props.onClose)
  onCloseRef.current = props.onClose
  const repositionRef = useRef<(() => void) | null>(null)
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null)

  useEffect(() => {
    if (!props.open) {
      setPos(null)
      repositionRef.current = null
      return
    }
    if (typeof window === 'undefined' || typeof document === 'undefined') return
    const updatePos = (): void => {
      const btn = btnRef.current
      if (btn == null) return
      const rect = btn.getBoundingClientRect()
      if (rect.width === 0 && rect.height === 0) return
      const menu = menuRef.current
      const menuW = menu != null && menu.offsetWidth > 0 ? menu.offsetWidth : 184
      const menuH = menu != null && menu.offsetHeight > 0 ? menu.offsetHeight : 96
      const next = computeSplitRowMenuPos(rect, window.innerWidth, window.innerHeight, menuW, menuH)
      setPos((prev) => (prev != null && prev.top === next.top && prev.left === next.left ? prev : { top: next.top, left: next.left }))
    }
    let raf = 0
    const scheduleUpdate = (): void => {
      if (raf !== 0 && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(raf)
      if (typeof requestAnimationFrame === 'function') raf = requestAnimationFrame(updatePos)
      else updatePos()
    }
    repositionRef.current = scheduleUpdate
    updatePos()
    scheduleUpdate()

    const onPointerDown = (e: Event): void => {
      const target = e.target as globalThis.Node | null
      if (target != null && (wrapRef.current?.contains(target) || menuRef.current?.contains(target))) return
      onCloseRef.current()
    }
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      onCloseRef.current()
    }
    window.addEventListener('resize', updatePos)
    window.addEventListener('scroll', updatePos, true)
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKeyDown, true)
    return () => {
      if (raf !== 0 && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(raf)
      repositionRef.current = null
      window.removeEventListener('resize', updatePos)
      window.removeEventListener('scroll', updatePos, true)
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown, true)
    }
  }, [props.open])

  const label = props.ariaLabel ?? '更多操作'
  const hasPortalTarget = typeof document !== 'undefined' && document.body != null
  const fallbackPos = props.open && pos == null && btnRef.current != null && typeof window !== 'undefined'
    ? (() => {
      const r = btnRef.current!.getBoundingClientRect()
      if (r.width === 0 && r.height === 0) return null
      const c = computeSplitRowMenuPos(r, window.innerWidth, window.innerHeight, 184, 96)
      return { top: c.top, left: c.left }
    })()
    : null
  const activePos = pos ?? fallbackPos

  const menuEl = props.open
    ? h('div', {
      ref: menuRef,
      className: 'sw-split-more-menu is-portal',
      role: 'menu',
      'aria-label': label,
      style: activePos != null
        ? { top: String(activePos.top) + 'px', left: String(activePos.left) + 'px', right: 'auto' }
        : undefined,
      onClick: (e: { stopPropagation?: () => void }) => {
        e.stopPropagation?.()
        repositionRef.current?.()
      },
      onKeyDown: (e: { stopPropagation?: () => void }) => e.stopPropagation?.(),
    }, props.children)
    : null

  return h('span', {
    ref: wrapRef,
    className: 'sw-split-row-hoveracts' + (props.open ? ' is-open' : ''),
    onClick: (e: { stopPropagation?: () => void }) => e.stopPropagation?.(),
    onKeyDown: (e: { stopPropagation?: () => void }) => e.stopPropagation?.(),
  },
    h('button', {
      ref: btnRef,
      type: 'button',
      className: 'sw-split-row-morebtn' + (props.open ? ' on' : ''),
      'aria-haspopup': 'menu',
      'aria-expanded': props.open,
      'aria-label': label,
      title: props.title ?? label,
      onClick: (e: { stopPropagation?: () => void }) => {
        e.stopPropagation?.()
        props.onToggle()
      },
    }, '···'),
    menuEl != null ? (hasPortalTarget ? createPortal(menuEl, document.body) : menuEl) : null,
  )
}

export interface SplitAnchorMenuBounds {
  left: number
  right: number
  viewportHeight: number
}

/**
 * 计算锚定在触发按钮上的 Portal 下拉菜单视口坐标（仅返回 `{ top, left }`）：
 * - `align === 'right'` 时优先右对齐触发按钮（`anchorRect.right - menuW`），否则优先左对齐（`anchorRect.left`）；
 * - 水平方向严格钳制在 `[bounds.left + 8, Math.max(bounds.left + 8, bounds.right - menuW - 8)]`（兼容未停靠、左侧停靠与右侧停靠）；
 * - 垂直方向优先展开在 `anchorRect.bottom + 4`，底部空间不足时自动翻折至 `anchorRect.top - menuH - 4`，并钳制在 `[8, Math.max(8, bounds.viewportHeight - menuH - 8)]`。
 */
export function computeSplitAnchorMenuPos(
  anchorRect: { top: number; bottom: number; left: number; right: number },
  bounds: SplitAnchorMenuBounds,
  menuW: number,
  menuH: number,
  align: 'left' | 'right' = 'left',
): { top: number; left: number } {
  const margin = 8
  const gap = 4
  const rawLeft = align === 'right' ? anchorRect.right - menuW : anchorRect.left
  const minLeft = bounds.left + margin
  const maxLeft = Math.max(minLeft, bounds.right - menuW - margin)
  const left = Math.max(minLeft, Math.min(rawLeft, maxLeft))

  const belowTop = anchorRect.bottom + gap
  const maxTop = Math.max(margin, bounds.viewportHeight - menuH - margin)
  const top = belowTop + menuH > bounds.viewportHeight - margin
    ? Math.max(margin, Math.min(anchorRect.top - menuH - gap, maxTop))
    : Math.max(margin, Math.min(belowTop, maxTop))
  return { top: Math.round(top), left: Math.round(left) }
}

export interface SplitActionMenuButtonProps {
  open: boolean
  onToggle: () => void
  onClose: () => void
  label: string
  buttonContent?: unknown
  buttonClassName?: string
  menuClassName?: string
  disabled?: boolean
  ariaLabel?: string
  title?: string
  menuAriaLabel?: string
  align?: 'left' | 'right'
  defaultMenuWidth?: number
  defaultMenuHeight?: number
  children?: unknown
}

/**
 * 顶栏/左栏按钮触发的 Portal 下拉菜单（挂载至 `document.body` 避免被圆角浮岛裁切，同步计算双侧停靠安全坐标杜绝首帧闪动）。
 */
export function SplitActionMenuButton(props: SplitActionMenuButtonProps): unknown {
  const wrapRef = useRef<HTMLSpanElement | null>(null)
  const btnRef = useRef<HTMLButtonElement | null>(null)
  const menuRef = useRef<HTMLDivElement | null>(null)
  const onCloseRef = useRef(props.onClose)
  onCloseRef.current = props.onClose
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null)

  const align: 'left' | 'right' = props.align ?? 'right'
  const estW = props.defaultMenuWidth ?? 232
  const estH = props.defaultMenuHeight ?? 112

  const measurePos = (
    anchorEl?: { getBoundingClientRect?: () => { top: number; bottom: number; left: number; right: number; width?: number; height?: number } } | null,
  ): { top: number; left: number } | null => {
    if (typeof window === 'undefined') return null
    const el = anchorEl ?? btnRef.current
    if (el == null || typeof el.getBoundingClientRect !== 'function') return null
    const rect = el.getBoundingClientRect()
    const rw = typeof rect.width === 'number' ? rect.width : (rect.right - rect.left)
    const rh = typeof rect.height === 'number' ? rect.height : (rect.bottom - rect.top)
    if (rw === 0 && rh === 0) return null
    const menu = menuRef.current
    const menuW = menu != null && menu.offsetWidth > 0 ? menu.offsetWidth : estW
    const menuH = menu != null && menu.offsetHeight > 0 ? menu.offsetHeight : estH
    const hb = getWorkspaceHorizontalBounds(window.innerWidth)
    return computeSplitAnchorMenuPos(
      rect,
      { left: hb.minX, right: hb.maxX, viewportHeight: window.innerHeight },
      menuW,
      menuH,
      align,
    )
  }

  useEffect(() => {
    if (!props.open) {
      setPos(null)
      return
    }
    if (typeof window === 'undefined' || typeof document === 'undefined') return
    const updatePos = (): void => {
      const next = measurePos(btnRef.current)
      if (next == null) return
      setPos((prev) => (prev != null && prev.top === next.top && prev.left === next.left ? prev : next))
    }
    updatePos()
    const raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame(updatePos) : 0
    const onPointerDown = (e: Event): void => {
      const target = e.target as globalThis.Node | null
      if (target != null && (wrapRef.current?.contains(target) || menuRef.current?.contains(target))) return
      onCloseRef.current()
    }
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      onCloseRef.current()
    }
    window.addEventListener('resize', updatePos)
    window.addEventListener('scroll', updatePos, true)
    window.addEventListener('sw-im-dock-change', updatePos)
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKeyDown, true)
    return () => {
      if (raf !== 0 && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(raf)
      window.removeEventListener('resize', updatePos)
      window.removeEventListener('scroll', updatePos, true)
      window.removeEventListener('sw-im-dock-change', updatePos)
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown, true)
    }
  }, [props.open, align, estW, estH])

  const hasPortalTarget = typeof document !== 'undefined' && document.body != null
  const fallbackPos = props.open && pos == null ? measurePos(btnRef.current) : null
  const activePos = pos ?? fallbackPos

  const menuEl = props.open
    ? h('div', {
      ref: menuRef,
      className: 'sw-split-more-menu is-portal' + (props.menuClassName != null && props.menuClassName !== '' ? ' ' + props.menuClassName : ''),
      role: 'menu',
      'aria-label': props.menuAriaLabel ?? props.ariaLabel ?? props.label,
      style: activePos != null
        ? { top: String(activePos.top) + 'px', left: String(activePos.left) + 'px', right: 'auto' }
        : undefined,
      onClick: (e: { stopPropagation?: () => void }) => e.stopPropagation?.(),
    }, props.children)
    : null

  return h('span', { ref: wrapRef, className: 'sw-split-more-wrap' },
    h('button', {
      ref: btnRef,
      type: 'button',
      className: (props.buttonClassName ?? 'sw-btn pri') + (props.open ? ' on' : ''),
      disabled: props.disabled,
      'aria-haspopup': 'menu',
      'aria-expanded': props.open,
      'aria-label': props.ariaLabel ?? props.label,
      title: props.title ?? props.label,
      onClick: (e: { stopPropagation?: () => void; currentTarget?: HTMLButtonElement | null }) => {
        e?.stopPropagation?.()
        if (props.disabled === true) return
        const clickEl = e?.currentTarget ?? null
        if (clickEl != null && btnRef.current == null) btnRef.current = clickEl
        if (!props.open) {
          const initial = measurePos(btnRef.current ?? clickEl)
          if (initial != null) setPos(initial)
        } else {
          setPos(null)
        }
        props.onToggle()
      },
    }, props.buttonContent ?? props.label),
    menuEl != null ? (hasPortalTarget ? createPortal(menuEl, document.body) : menuEl) : null,
  )
}

export interface SplitAddMenuItem {
  key: string
  label: string
  desc?: string
  disabled?: boolean
  separatorBefore?: boolean
  /** 可选：在该条目上方渲染一条轻分组小标题（非首项时自动配细分隔线自然分区） */
  groupLabel?: string
  /** 可选：前置轻线图标（在富文本项左侧渲染紧凑的 26×26 柔和圆角图标槽，未传时不占位） */
  icon?: unknown
  onSelect: () => void
}

export interface SplitAddMenuButtonProps {
  label: string
  busyLabel?: string
  busy?: boolean
  disabled?: boolean
  title?: string
  ariaLabel?: string
  menuAriaLabel?: string
  variant?: 'primary' | 'soft'
  size?: 'sm' | 'md'
  icon?: unknown
  showCaret?: boolean
  align?: 'left' | 'right'
  items: ReadonlyArray<SplitAddMenuItem>
}

/**
 * 全站统一复合操作入口按钮与 Portal 防裁切下拉菜单：
 * - 默认渲染蓝底主钮（`variant: 'primary'`），也支持柔和次钮（`variant: 'soft'`，对接 `UiButton` 同源 `.sw-uip-btn` 语义样式与 28px/32px 高度）；
 * - 自管理开关状态，支持 `busy` + `busyLabel` 加载禁用态、可选前置图标 `icon` 与下拉箭头 `showCaret`；
 * - 点击展开时同步读取按钮视口坐标并结合 `getWorkspaceHorizontalBounds()` 钳制左/右并排边界，经 `createPortal(..., document.body)` 挂载 `.sw-split-more-menu.is-portal`，杜绝首帧闪动与并排遮挡。
 */
export function SplitAddMenuButton(props: SplitAddMenuButtonProps): unknown {
  const [open, setOpen] = useState(false)
  const isBusy = props.busy === true
  const isDisabled = isBusy || props.disabled === true

  useEffect(() => {
    if (isDisabled && open) setOpen(false)
  }, [isDisabled, open])

  const displayLabel = isBusy ? (props.busyLabel ?? props.label) : props.label
  const ariaLabel = props.ariaLabel ?? props.label
  const variant = props.variant ?? 'primary'
  const size = props.size ?? 'sm'
  const align = props.align ?? 'left'
  const buttonClassName = variant === 'soft'
    ? ('sw-uip-btn is-soft is-' + size)
    : (props.size != null ? ('sw-btn pri sw-uip-btn is-primary is-' + size) : 'sw-btn pri')
  const caretEl = props.showCaret === true
    ? h('svg', {
      key: 'caret',
      className: 'sw-ui-ico',
      width: 12,
      height: 12,
      viewBox: '0 0 16 16',
      fill: 'none',
      stroke: 'currentColor',
      strokeWidth: 1.75,
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
      'aria-hidden': 'true',
    }, h('path', { d: 'M4.2 6.2L8 10l3.8-3.8' }))
    : null
  const buttonContent = props.icon != null || caretEl != null
    ? [props.icon ?? null, displayLabel, caretEl]
    : undefined
  const hasRich = props.items.some((it) => it.desc != null && it.desc !== '')
  const groupCount = props.items.filter((it) => (it.groupLabel ?? '').trim() !== '').length
  const sepCount = props.items.filter((it, idx) => it.separatorBefore === true || (idx > 0 && (it.groupLabel ?? '').trim() !== '')).length
  const defaultMenuWidth = hasRich ? 276 : 180
  const defaultMenuHeight = Math.max(44, props.items.length * (hasRich ? 50 : 34) + groupCount * 22 + sepCount * 7 + 14)

  return h(SplitActionMenuButton, {
    open: !isDisabled && open,
    onToggle: () => {
      if (isDisabled) return
      setOpen((v) => !v)
    },
    onClose: () => setOpen(false),
    label: displayLabel,
    buttonContent,
    buttonClassName,
    menuClassName: hasRich ? 'is-rich-menu' : undefined,
    disabled: isDisabled,
    ariaLabel,
    title: props.title ?? ariaLabel,
    menuAriaLabel: props.menuAriaLabel ?? ariaLabel,
    align,
    defaultMenuWidth,
    defaultMenuHeight,
  },
    ...props.items.flatMap((item, idx) => {
      const nodes: unknown[] = []
      const grp = (item.groupLabel ?? '').trim()
      const needSep = item.separatorBefore === true || (grp !== '' && idx > 0)
      if (needSep) {
        nodes.push(h('div', { key: 'sep-' + item.key, className: 'sw-split-more-sep', role: 'separator' }))
      }
      if (grp !== '') {
        nodes.push(h('div', { key: 'grp-' + item.key, className: 'sw-split-more-grp', role: 'presentation' }, grp))
      }
      const isRich = item.desc != null && item.desc !== ''
      const hasIcon = item.icon != null
      const itemCls = 'sw-split-more-item' + (isRich ? ' is-rich' : '') + (hasIcon ? ' has-icon' : '')
      const content = isRich
        ? (hasIcon
          ? [
            h('span', { key: 'ico', className: 'sw-split-more-ico', 'aria-hidden': 'true' }, item.icon),
            h('span', { key: 'txt', className: 'sw-split-more-txt' },
              h('span', { key: 't', className: 'sw-split-more-item-t' }, item.label),
              h('span', { key: 's', className: 'sw-split-more-item-sub' }, item.desc),
            ),
          ]
          : [
            h('span', { key: 't', className: 'sw-split-more-item-t' }, item.label),
            h('span', { key: 's', className: 'sw-split-more-item-sub' }, item.desc),
          ])
        : (hasIcon
          ? [
            h('span', { key: 'ico', className: 'sw-split-more-ico is-compact', 'aria-hidden': 'true' }, item.icon),
            h('span', { key: 't', className: 'sw-split-more-item-t' }, item.label),
          ]
          : item.label)
      nodes.push(h('button', {
        key: item.key,
        type: 'button',
        role: 'menuitem',
        className: itemCls,
        disabled: item.disabled === true,
        title: item.desc ?? item.label,
        onClick: () => {
          if (item.disabled === true) return
          setOpen(false)
          item.onSelect()
        },
      }, content))
      return nodes
    }),
  )
}

export interface SplitModalFrameProps {
  isMobile?: boolean
  mobilePane?: 'list' | 'detail'
  /** 桌面端按需隐藏左悬浮岛（如配套材料嵌入 PPT 编辑器需要满宽画布并改走抽屉切换时） */
  hideSide?: boolean
  sideTitle?: unknown
  sideActions?: unknown
  sideTop?: unknown
  sideBody: unknown
  sideClassName?: string
  sideRef?: { current: HTMLDivElement | null }
  midPane?: unknown
  mainEmpty?: boolean
  mainHeaderLeft?: unknown
  mainHeaderLeftClassName?: string
  mainHeaderActions?: unknown
  mainHeaderActionsClassName?: string
  winControls?: unknown
  mainHeaderClassName?: string
  body: unknown
  bodyOverlay?: unknown
  bodyClassName?: string
  rightClassName?: string
}

/**
 * 全站唯一悬浮岛分栏布局容器（覆盖两栏与三栏大弹窗）：
 * - 通顶左悬浮岛（`.sw-nlm-left` + `.sw-split-side-h`，接口层不提供数字计数胶囊位）；
 * - 可选中悬浮岛（`midPane`，供版本管理/格式管理三栏复用）；
 * - 右栏双悬浮岛（右上轻控条 `.sw-split-main-h`，空态固定保留 `.is-empty` 完整浮岛与 `winControls`；右下内容岛 `.sw-split-body-island` 承接正文与可选右下角悬浮槽 `bodyOverlay`）。
 */
export function SplitModalFrame(props: SplitModalFrameProps): unknown {
  const isMobile = props.isMobile === true
  const mobilePane = props.mobilePane ?? 'list'
  const showSide = props.hideSide !== true && (!isMobile || mobilePane === 'list')
  const showMain = !isMobile || mobilePane === 'detail'
  const showSideHead = !isMobile && (props.sideTitle != null || props.sideActions != null)

  return h('div', { className: 'sw-nlm-body' + (isMobile ? ' sw-mob-single' : '') },
    showSide
      ? h('div', {
        ref: props.sideRef,
        className: 'sw-nlm-left' + (props.sideClassName != null && props.sideClassName !== '' ? ' ' + props.sideClassName : ''),
      },
        showSideHead
          ? h('div', { className: 'sw-split-side-h' },
            h('div', { className: 'sw-split-side-hl' },
              typeof props.sideTitle === 'string'
                ? h('span', { className: 'sw-split-side-t' }, props.sideTitle)
                : props.sideTitle,
            ),
            props.sideActions != null
              ? h('div', { className: 'sw-split-side-acts' }, props.sideActions)
              : null,
          )
          : null,
        props.sideTop,
        props.sideBody,
      )
      : null,

    !isMobile && props.midPane != null ? props.midPane : null,

    showMain
      ? h('div', {
        className: 'sw-nlm-edit' + (props.rightClassName != null && props.rightClassName !== '' ? ' ' + props.rightClassName : ''),
      },
        !isMobile
          ? [
            props.mainEmpty === true
              ? h('div', {
                key: 'split-main-h-empty',
                className: 'sw-split-main-h is-empty' + (props.mainHeaderClassName != null && props.mainHeaderClassName !== '' ? ' ' + props.mainHeaderClassName : ''),
              }, props.winControls)
              : h('div', {
                key: 'split-main-h',
                className: 'sw-split-main-h' + (props.mainHeaderClassName != null && props.mainHeaderClassName !== '' ? ' ' + props.mainHeaderClassName : ''),
              },
                props.mainHeaderLeft != null
                  ? h('div', {
                    className: 'sw-split-main-hl' + (props.mainHeaderLeftClassName != null && props.mainHeaderLeftClassName !== '' ? ' ' + props.mainHeaderLeftClassName : ''),
                  }, props.mainHeaderLeft)
                  : null,
                h('div', {
                  className: 'sw-split-main-hr' + (props.mainHeaderActionsClassName != null && props.mainHeaderActionsClassName !== '' ? ' ' + props.mainHeaderActionsClassName : ''),
                },
                  props.mainHeaderActions,
                  props.winControls,
                ),
              ),
            h('div', {
              key: 'split-body-island',
              className: 'sw-split-body-island' + (props.bodyClassName != null && props.bodyClassName !== '' ? ' ' + props.bodyClassName : ''),
            },
              props.body,
              props.bodyOverlay,
            ),
          ]
          : [
            props.mainEmpty !== true && (props.mainHeaderLeft != null || props.mainHeaderActions != null)
              ? h('div', {
                key: 'split-mob-sticky',
                className: 'sw-nlm-sticky' + (props.mainHeaderClassName != null && props.mainHeaderClassName !== '' ? ' ' + props.mainHeaderClassName : ''),
              },
                props.mainHeaderLeft != null
                  ? h('div', {
                    className: props.mainHeaderLeftClassName != null && props.mainHeaderLeftClassName !== '' ? props.mainHeaderLeftClassName : 'sw-nlm-sticky-l',
                  }, props.mainHeaderLeft)
                  : null,
                props.mainHeaderActions != null
                  ? h('div', { className: props.mainHeaderActionsClassName }, props.mainHeaderActions)
                  : null,
              )
              : null,
            props.body,
          ],
      )
      : null,
  )
}
