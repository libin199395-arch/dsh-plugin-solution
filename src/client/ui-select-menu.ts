/**
 * 全站通用自绘 Portal 下拉选择组件（UiSelectMenu）与视口钳制纯定位函数（computeSelectMenuPos）。
 *
 * 设计约束：
 * - 100% 纯 TypeScript + React（React.createElement），零第三方运行时依赖；
 * - 触发按钮采用全站统一无硬框柔底材质（.sw-uisel-btn），文本单行平滑省略号截断，不出现半字硬切；
 * - 弹出面板经 createPortal 挂载至 document.body（.sw-uisel-menu），严禁使用 backdrop-filter，
 *   支持自动左右/上下边界钳制翻折、点外部/Esc 关闭与 ArrowUp/ArrowDown/Home/End/Enter 键盘选择。
 */
import { createElement as h, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

export interface SelectMenuAnchorRect {
  left: number
  right: number
  top: number
  bottom: number
  width: number
  height: number
}

export interface SelectMenuViewport {
  width: number
  height: number
}

export interface SelectMenuPosOptions {
  minWidth?: number
  maxWidth?: number
  align?: 'left' | 'right'
  gap?: number
  margin?: number
  estimatedHeight?: number
}

export interface SelectMenuPos {
  top: number
  left: number
  minWidth: number
  maxWidth: number
  maxHeight: number
  placement: 'bottom' | 'top'
}

export interface UiSelectOption {
  value: string
  label: string
  title?: string
  badge?: string
  disabled?: boolean
}

export interface UiSelectMenuProps {
  options: readonly UiSelectOption[]
  value: string
  onChange: (value: string) => void
  ariaLabel: string
  id?: string
  title?: string
  triggerLabel?: string
  disabled?: boolean
  className?: string
  menuClassName?: string
  style?: Record<string, string | number>
  block?: boolean
  searchable?: boolean
  searchPlaceholder?: string
  align?: 'left' | 'right'
  menuMinWidth?: number
  menuMaxWidth?: number
  placeholder?: string
  buttonRef?: (el: HTMLButtonElement | null) => void
  onBlur?: () => void
}

/** 轻量选项过滤纯函数：按 label / title / badge / value 做大小写不敏感子串匹配 */
export function filterSelectOptions(options: readonly UiSelectOption[], query: string): readonly UiSelectOption[] {
  const kw = query.trim().toLowerCase()
  if (kw === '') return options
  return options.filter((o) => {
    if (o.label.toLowerCase().includes(kw)) return true
    if (o.title != null && o.title.toLowerCase().includes(kw)) return true
    if (o.badge != null && o.badge.toLowerCase().includes(kw)) return true
    if (o.value.toLowerCase().includes(kw)) return true
    return false
  })
}

/**
 * 纯定位函数：根据触发钮矩形与视口尺寸计算 Portal 下拉面板的 fixed 坐标与尺寸。
 * - 优先在触发钮正下方 4px 展开，宽度至少与按钮同宽（并兼容 minWidth / maxWidth）；
 * - 靠近视口右/左边缘自动钳制，靠近视口底边空间不足时自动向上翻折，确保绝不越出视口。
 */
export function computeSelectMenuPos(
  anchorRect: SelectMenuAnchorRect,
  viewport: SelectMenuViewport,
  opts?: SelectMenuPosOptions,
): SelectMenuPos {
  const margin = opts?.margin ?? 8
  const gap = opts?.gap ?? 4
  const vw = Math.max(240, Number.isFinite(viewport.width) ? viewport.width : 1280)
  const vh = Math.max(160, Number.isFinite(viewport.height) ? viewport.height : 800)

  const availW = Math.max(120, vw - margin * 2)
  const rawMaxW = opts?.maxWidth ?? 360
  const maxWidthCap = Math.max(120, Math.min(rawMaxW, availW))
  const anchorW = Math.max(0, anchorRect.width || (anchorRect.right - anchorRect.left))
  const desiredMinW = Math.max(anchorW, opts?.minWidth ?? 0)
  const minWidth = Math.min(Math.round(maxWidthCap), Math.max(120, Math.round(desiredMinW)))

  const align = opts?.align === 'right' ? 'right' : 'left'
  const rawLeft = align === 'right' ? anchorRect.right - minWidth : anchorRect.left
  const left = Math.round(Math.max(margin, Math.min(rawLeft, vw - minWidth - margin)))
  const maxWidth = Math.max(minWidth, Math.min(Math.round(maxWidthCap), Math.round(vw - left - margin)))

  const capHeight = Math.max(96, Math.min(320, Math.round(vh * 0.6)))
  const estH = Math.max(44, Math.min(opts?.estimatedHeight ?? 240, capHeight))
  const spaceBelow = Math.max(0, vh - anchorRect.bottom - gap - margin)
  const spaceAbove = Math.max(0, anchorRect.top - gap - margin)

  if (spaceBelow >= estH || spaceBelow >= spaceAbove) {
    const maxHeight = Math.max(96, Math.min(capHeight, Math.floor(spaceBelow)))
    const usedH = Math.min(estH, maxHeight)
    const top = Math.round(Math.max(margin, Math.min(anchorRect.bottom + gap, vh - margin - usedH)))
    return { top, left, minWidth, maxWidth, maxHeight, placement: 'bottom' }
  }

  const maxHeight = Math.max(96, Math.min(capHeight, Math.floor(spaceAbove)))
  const usedH = Math.min(estH, maxHeight)
  const top = Math.round(Math.max(margin, anchorRect.top - gap - usedH))
  return { top, left, minWidth, maxWidth, maxHeight, placement: 'top' }
}

function findNextEnabledIndex(options: readonly UiSelectOption[], from: number, step: 1 | -1): number {
  const n = options.length
  if (n === 0) return -1
  let idx = from
  for (let i = 0; i < n; i += 1) {
    idx = (idx + step + n) % n
    if (options[idx]?.disabled !== true) return idx
  }
  return -1
}

function findEdgeEnabledIndex(options: readonly UiSelectOption[], fromEnd: boolean): number {
  if (!fromEnd) {
    for (let i = 0; i < options.length; i += 1) {
      if (options[i]?.disabled !== true) return i
    }
    return -1
  }
  for (let i = options.length - 1; i >= 0; i -= 1) {
    if (options[i]?.disabled !== true) return i
  }
  return -1
}

export function UiSelectMenu(props: UiSelectMenuProps): unknown {
  const {
    options,
    value,
    onChange,
    ariaLabel,
    id,
    title,
    triggerLabel,
    disabled = false,
    className,
    menuClassName,
    style,
    block = false,
    searchable = false,
    searchPlaceholder = '筛选选项…',
    align = 'left',
    menuMinWidth,
    menuMaxWidth,
    placeholder = '',
    buttonRef,
    onBlur,
  } = props

  const [open, setOpen] = useState(false)
  const [pos, setPos] = useState<SelectMenuPos | null>(null)
  const [activeIndex, setActiveIndex] = useState(-1)
  const [searchQuery, setSearchQuery] = useState('')
  const btnRef = useRef<HTMLButtonElement | null>(null)
  const menuRef = useRef<HTMLDivElement | null>(null)
  const searchInputRef = useRef<HTMLInputElement | null>(null)

  const selectedIndex = options.findIndex((o) => o.value === value)
  const selectedOpt = selectedIndex >= 0 ? options[selectedIndex] : undefined
  const optionLabel = selectedOpt != null ? selectedOpt.label : placeholder
  const displayLabel = triggerLabel != null && triggerLabel !== '' ? triggerLabel : optionLabel
  const btnTitle = title != null && title !== '' ? title : (selectedOpt?.title ?? optionLabel)
  const visibleOptions = searchable && searchQuery.trim() !== ''
    ? filterSelectOptions(options, searchQuery)
    : options
  const visibleSelectedIndex = visibleOptions.findIndex((o) => o.value === value)

  const measurePos = (): SelectMenuPos => {
    const rect: SelectMenuAnchorRect = btnRef.current != null && typeof btnRef.current.getBoundingClientRect === 'function'
      ? btnRef.current.getBoundingClientRect()
      : { left: 0, right: 160, top: 0, bottom: 28, width: 160, height: 28 }
    const viewport: SelectMenuViewport = {
      width: typeof window !== 'undefined' && typeof window.innerWidth === 'number' ? window.innerWidth : 1280,
      height: typeof window !== 'undefined' && typeof window.innerHeight === 'number' ? window.innerHeight : 800,
    }
    const extraSearchH = searchable ? 42 : 0
    const estimatedHeight = Math.min(320, Math.max(44, options.length * 32 + 10 + extraSearchH))
    return computeSelectMenuPos(rect, viewport, {
      minWidth: menuMinWidth,
      maxWidth: menuMaxWidth,
      align,
      estimatedHeight,
    })
  }

  useEffect(() => {
    if ((disabled || options.length === 0) && open) {
      setOpen(false)
      setSearchQuery('')
    }
  }, [disabled, options.length, open])

  useEffect(() => {
    if (!open || !searchable) return
    const t = setTimeout(() => { searchInputRef.current?.focus?.() }, 0)
    return () => clearTimeout(t)
  }, [open, searchable])

  useEffect(() => {
    if (!open || typeof window === 'undefined') return
    const updatePos = (): void => {
      const btn = btnRef.current
      if (btn != null && typeof btn.getBoundingClientRect === 'function') {
        const rect = btn.getBoundingClientRect()
        if (rect.width === 0 && rect.height === 0) {
          setOpen(false)
          setSearchQuery('')
          return
        }
      }
      setPos(measurePos())
    }
    updatePos()

    const onMouseDown = (ev: MouseEvent): void => {
      const target = ev.target as Node | null
      if (target != null && (btnRef.current?.contains(target) || menuRef.current?.contains(target))) return
      setOpen(false)
      setSearchQuery('')
    }
    const onScroll = (ev: Event): void => {
      const target = ev.target as Node | null
      if (target != null && menuRef.current != null && menuRef.current.contains(target)) return
      updatePos()
    }
    const onKeyDown = (ev: KeyboardEvent): void => {
      const inSearchInput = searchable && searchInputRef.current != null && ev.target === searchInputRef.current
      if (ev.key === 'Escape') {
        ev.preventDefault()
        ev.stopPropagation()
        if (typeof ev.stopImmediatePropagation === 'function') ev.stopImmediatePropagation()
        setOpen(false)
        setSearchQuery('')
        btnRef.current?.focus?.()
        return
      }
      if (ev.key === 'Tab') {
        setOpen(false)
        setSearchQuery('')
        return
      }
      if (ev.key === 'ArrowDown') {
        ev.preventDefault()
        ev.stopPropagation()
        setActiveIndex((cur) => findNextEnabledIndex(visibleOptions, cur < 0 ? visibleSelectedIndex : cur, 1))
        return
      }
      if (ev.key === 'ArrowUp') {
        ev.preventDefault()
        ev.stopPropagation()
        setActiveIndex((cur) => findNextEnabledIndex(visibleOptions, cur < 0 ? visibleSelectedIndex : cur, -1))
        return
      }
      if (ev.key === 'Home' && !inSearchInput) {
        ev.preventDefault()
        ev.stopPropagation()
        setActiveIndex(findEdgeEnabledIndex(visibleOptions, false))
        return
      }
      if (ev.key === 'End' && !inSearchInput) {
        ev.preventDefault()
        ev.stopPropagation()
        setActiveIndex(findEdgeEnabledIndex(visibleOptions, true))
        return
      }
      if (ev.key === 'Enter' || (ev.key === ' ' && !inSearchInput)) {
        ev.preventDefault()
        ev.stopPropagation()
        const idx = activeIndex >= 0 ? activeIndex : visibleSelectedIndex
        const opt = idx >= 0 ? visibleOptions[idx] : undefined
        if (opt != null && opt.disabled !== true) {
          setOpen(false)
          setSearchQuery('')
          if (opt.value !== value) onChange(opt.value)
          btnRef.current?.focus?.()
        }
      }
    }

    window.addEventListener('mousedown', onMouseDown, true)
    window.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('resize', updatePos)
    window.addEventListener('scroll', onScroll, true)
    return () => {
      window.removeEventListener('mousedown', onMouseDown, true)
      window.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('resize', updatePos)
      window.removeEventListener('scroll', onScroll, true)
    }
  }, [open, options, visibleOptions, activeIndex, visibleSelectedIndex, value, onChange, align, menuMinWidth, menuMaxWidth, searchable])

  const openMenu = (): void => {
    if (disabled || options.length === 0) return
    setSearchQuery('')
    setPos(measurePos())
    setActiveIndex(selectedIndex >= 0 && options[selectedIndex]?.disabled !== true
      ? selectedIndex
      : findEdgeEnabledIndex(options, false))
    setOpen(true)
  }

  const toggleOpen = (): void => {
    if (disabled || options.length === 0) return
    if (open) {
      setOpen(false)
      setSearchQuery('')
      return
    }
    openMenu()
  }

  const onTriggerKeyDown = (ev: { key: string; preventDefault?: () => void }): void => {
    if (disabled || open) return
    if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp' || ev.key === 'Enter' || ev.key === ' ') {
      ev.preventDefault?.()
      openMenu()
    }
  }

  const btnCls = 'sw-uisel-btn'
    + (block ? ' is-block' : '')
    + (open ? ' is-open' : '')
    + (className != null && className !== '' ? ' ' + className : '')

  const triggerBtn = h('button', {
    key: 'trigger',
    id,
    ref: buttonRef != null
      ? (el: HTMLButtonElement | null) => {
        btnRef.current = el
        buttonRef(el)
      }
      : btnRef,
    type: 'button',
    className: btnCls,
    style,
    'aria-haspopup': 'listbox',
    'aria-expanded': open,
    'aria-label': ariaLabel,
    title: btnTitle,
    disabled,
    onClick: toggleOpen,
    onKeyDown: onTriggerKeyDown,
    onBlur: onBlur != null ? () => { if (!open) onBlur() } : undefined,
  },
    h('span', { className: 'sw-uisel-lbl' }, displayLabel),
    h('svg', {
      className: 'sw-uisel-caret',
      width: 11,
      height: 11,
      viewBox: '0 0 12 12',
      fill: 'none',
      stroke: 'currentColor',
      strokeWidth: 1.6,
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
      'aria-hidden': 'true',
    },
      h('path', { d: 'M3 4.5L6 7.5L9 4.5' }),
    ),
  )

  const optionButtons = visibleOptions.map((opt, idx) => {
    const isSel = opt.value === value
    const isActive = idx === activeIndex
    const optCls = 'sw-uisel-opt'
      + (isSel ? ' on' : '')
      + (isActive ? ' is-active' : '')
    return h('button', {
      key: opt.value === '' ? '__empty__' : opt.value,
      type: 'button',
      role: 'option',
      'aria-selected': isSel,
      disabled: opt.disabled === true,
      className: optCls,
      title: opt.title ?? opt.label,
      onMouseEnter: () => { if (opt.disabled !== true) setActiveIndex(idx) },
      onClick: () => {
        if (opt.disabled === true) return
        setOpen(false)
        setSearchQuery('')
        if (opt.value !== value) onChange(opt.value)
      },
    },
      h('span', { className: 'sw-uisel-opt-lbl' }, opt.label),
      opt.badge != null && opt.badge !== ''
        ? h('span', { className: 'sw-uisel-opt-badge' }, opt.badge)
        : null,
      isSel
        ? h('span', { className: 'sw-uisel-chk', 'aria-hidden': 'true' },
          h('svg', {
            width: 13,
            height: 13,
            viewBox: '0 0 16 16',
            fill: 'none',
            stroke: 'currentColor',
            strokeWidth: 2,
            strokeLinecap: 'round',
            strokeLinejoin: 'round',
          },
            h('path', { d: 'M3.5 8.5L6.5 11.5L12.5 5' }),
          ),
        )
        : null,
    )
  })

  const portalEl = open
    && !disabled
    && options.length > 0
    && pos != null
    && typeof document !== 'undefined'
    && document.body != null
    ? createPortal(
      h('div', {
        ref: menuRef,
        className: 'sw-uisel-menu'
          + (searchable ? ' is-searchable' : '')
          + (menuClassName != null && menuClassName !== '' ? ' ' + menuClassName : ''),
        role: 'listbox',
        'aria-label': ariaLabel,
        style: {
          top: String(pos.top) + 'px',
          left: String(pos.left) + 'px',
          minWidth: String(pos.minWidth) + 'px',
          maxWidth: String(pos.maxWidth) + 'px',
          maxHeight: String(pos.maxHeight) + 'px',
        },
        onMouseDown: (e: { stopPropagation?: () => void }) => e.stopPropagation?.(),
        onClick: (e: { stopPropagation?: () => void }) => e.stopPropagation?.(),
      },
        searchable
          ? h('div', { className: 'sw-uisel-searchwrap' },
            h('input', {
              ref: searchInputRef,
              type: 'text',
              className: 'sw-uisel-search',
              placeholder: searchPlaceholder,
              'aria-label': searchPlaceholder,
              value: searchQuery,
              onChange: (e: { target: { value: string } }) => {
                const nextQ = e.target.value
                setSearchQuery(nextQ)
                const nextList = filterSelectOptions(options, nextQ)
                setActiveIndex(findEdgeEnabledIndex(nextList, false))
              },
            }),
          )
          : null,
        searchable
          ? h('div', { className: 'sw-uisel-list' },
            optionButtons.length > 0
              ? optionButtons
              : h('div', { className: 'sw-uisel-empty' }, '无匹配选项'),
          )
          : optionButtons,
      ) as any,
      document.body,
      'menu',
    )
    : null

  return [triggerBtn, portalEl]
}
