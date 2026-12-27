/**
 * 统一编辑工具栏能力原语（正文直编 / 封面与配套材料直编 / 统一表格编辑器唯一真源）：
 *  - 彻底统一交互范式：
 *    1. 高频单态格式按钮（B/I/U/S、左/中/右/齐、首行缩进）；
 *    2. 颜色类控件统一用 `ColorSwatchDropdown`（带当前色块指示的弹出色板 + 自定义 `<input type="color">` + 清除/无色），
 *       同时服务于文本「字体颜色 A▾」与表格「底纹色 ▾」；
 *    3. 结构类操作统一用 `ToolbarDropdown`（`+ 插入 ▾`、`行列 ▾`、`更多 ▾`）；
 *  - 居中定位 + 动态边界夹紧（`useFloatingBarClamp`），绝不超出纸张/视口范围或遮挡上方表注。
 */
import { createElement as h, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { FormatPainterButton } from './format-painter-state.js'
import { getMobileKeyboardSnapshot, subscribeMobileKeyboard } from './mobile-keyboard-guard.js'
import { computeFloatingBarFlip, type FormatPainterSample } from './editor-format-painter-core.js'
import {
  classifyColorSwatchTone,
  DEFAULT_FONT_SIZE_LADDER,
  detectExplicitSelectionColorHex,
  formatHexWithRgbTitle,
  formatWordFontSizeLabel,
  getFontSizeStepBounds,
  normalizeToolbarColorHex,
  parseColorInputToHex,
  pushRecentColor,
  resolveFontSizeStep,
  WORD_ALL_FONT_OPTIONS,
  WORD_FONT_SIZE_OPTIONS,
} from './editor-shortcuts.js'

export { classifyColorSwatchTone, detectExplicitSelectionColorHex, formatHexWithRgbTitle, normalizeToolbarColorHex, parseColorInputToHex, pushRecentColor }

const RECENT_COLORS_STORAGE_KEY = 'sw:recent-colors:v1'
const RECENT_COLORS_CAP = 8
const recentColorListeners = new Set<(colors: string[]) => void>()

function notifyRecentColors(colors: string[]): void {
  for (const fn of recentColorListeners) {
    try { fn(colors) } catch { /* ignore */ }
  }
}

/** 读取全站持久化「最近使用颜色」（安全容错 `localStorage` 不可用/坏数据） */
export function readRecentColors(): string[] {
  if (typeof localStorage === 'undefined') return []
  try {
    const raw = localStorage.getItem(RECENT_COLORS_STORAGE_KEY)
    if (raw == null || raw === '') return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    const out: string[] = []
    for (const item of parsed) {
      if (typeof item !== 'string') continue
      const norm = parseColorInputToHex(item)
      if (norm != null && !out.includes(norm)) {
        out.push(norm)
        if (out.length >= RECENT_COLORS_CAP) break
      }
    }
    return out
  } catch {
    return []
  }
}

/** 记录一个最近使用颜色并广播给全站所有取色器实例 */
export function recordRecentColor(raw: string): string[] {
  const cur = readRecentColors()
  const hex = parseColorInputToHex(raw)
  if (hex == null) return cur
  const next = pushRecentColor(cur, hex, RECENT_COLORS_CAP)
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(RECENT_COLORS_STORAGE_KEY, JSON.stringify(next))
    } catch { /* ignore */ }
  }
  notifyRecentColors(next)
  return next
}

/** 清空全站「最近使用颜色」并通知所有订阅实例 */
export function clearRecentColors(): void {
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.removeItem(RECENT_COLORS_STORAGE_KEY)
    } catch { /* ignore */ }
  }
  notifyRecentColors([])
}

/** React Hook：订阅全站「最近使用颜色」（模块内广播 + 跨标签页 `storage` 事件实时同步） */
export function useRecentColors(): string[] {
  const [colors, setColors] = useState<string[]>(() => readRecentColors())
  useEffect(() => {
    const onUpdate = (next: string[]): void => setColors(next)
    recentColorListeners.add(onUpdate)
    setColors(readRecentColors())
    const onStorage = (e: StorageEvent): void => {
      if (e.key == null || e.key === RECENT_COLORS_STORAGE_KEY) {
        setColors(readRecentColors())
      }
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('storage', onStorage)
    }
    return () => {
      recentColorListeners.delete(onUpdate)
      if (typeof window !== 'undefined') {
        window.removeEventListener('storage', onStorage)
      }
    }
  }, [])
  return colors
}

function renderInBodyPortal(node: unknown): unknown {
  if (typeof document !== 'undefined' && document.body != null) {
    return createPortal(node, document.body)
  }
  return node
}

export interface ColorSwatch {
  hex: string
  label: string
}

export const FONT_COLOR_SWATCHES: readonly ColorSwatch[] = [
  { hex: '#111827', label: '默认黑' },
  { hex: '#4B5563', label: '深灰' },
  { hex: '#DC2626', label: '红色' },
  { hex: '#1D4ED8', label: '蓝色' },
  { hex: '#15803D', label: '绿色' },
  { hex: '#D97706', label: '橙色' },
]

export const TABLE_SHADING_SWATCHES: readonly ColorSwatch[] = [
  { hex: '#F3F4F6', label: '浅灰' },
  { hex: '#EFF6FF', label: '浅蓝' },
  { hex: '#FEF9C3', label: '浅黄' },
  { hex: '#ECFDF5', label: '浅绿' },
  { hex: '#FEF2F2', label: '浅红' },
  { hex: '#F5F3FF', label: '浅紫' },
]

export const COMMON_SIZE_OPTIONS: ReadonlyArray<{ pt: number; label: string }> = WORD_FONT_SIZE_OPTIONS

const DEFAULT_HOST_SEL = '.sw-ap-canvas, .sw-edpane-prev, .sw-vrender, .sw-rl-edit-scroll, .sw-cov-split-r, .sw-covlib-right, .sw-sheet-bd'

/**
 * 动态测量悬浮工具条位置：
 *  - 相对激活块水平居中，若超出容器/视口左右边界则计算 `--sw-bar-shift` 向内贴边；
 *  - 顶部空间不足（或 `preferFlipBelow`）时自动切 `flipBelow = true`。
 */
export function useFloatingBarClamp(
  barRef: { current: HTMLDivElement | null },
  activeKey: string | number | null | undefined,
  opts?: { hostSelector?: string; disabled?: boolean; preferFlipBelow?: boolean },
): { flipBelow: boolean; shiftX: number } {
  const [flipBelow, setFlipBelow] = useState(false)
  const [shiftX, setShiftX] = useState(0)

  useEffect(() => {
    if (opts?.disabled === true || activeKey == null) {
      setFlipBelow(false)
      setShiftX(0)
      return
    }
    const measure = (): void => {
      const bar = barRef.current
      if (bar == null) return
      const anchor = bar.parentElement
      if (anchor == null) return
      const aRect = anchor.getBoundingClientRect()
      const bRect = bar.getBoundingClientRect()
      const barW = bRect.width > 0 ? bRect.width : 420
      const barH = bRect.height > 0 ? bRect.height : 36
      const host = anchor.closest(opts?.hostSelector ?? DEFAULT_HOST_SEL)
      const hRect = host != null ? host.getBoundingClientRect() : null
      const vv = typeof window !== 'undefined' ? window.visualViewport : null
      const vw = vv != null && vv.width > 0 ? vv.width : (typeof window !== 'undefined' ? window.innerWidth : 1280)
      const vvTop = vv != null ? Math.max(0, vv.offsetTop) : 0
      const vvH = vv != null && vv.height > 0 ? vv.height : (typeof window !== 'undefined' ? window.innerHeight : 800)
      const vvBottom = vvTop + vvH
      const boundL = Math.max(8, hRect != null ? hRect.left + 8 : 8)
      const boundR = Math.min(vw - 8, hRect != null ? hRect.right - 8 : vw - 8)
      const boundT = Math.max(vvTop + 6, hRect != null ? hRect.top + 6 : 6)
      const boundB = Math.min(vvBottom - 8, hRect != null ? hRect.bottom - 8 : vvBottom - 8)

      const centerX = aRect.left + aRect.width / 2
      const natL = centerX - barW / 2
      const natR = centerX + barW / 2
      let dx = 0
      if (natL < boundL) dx = boundL - natL
      else if (natR > boundR) dx = boundR - natR
      if (natL + dx < boundL) dx = boundL - natL
      setShiftX(Math.round(dx))

      const needFlip = computeFloatingBarFlip({
        anchorTop: aRect.top,
        anchorBottom: aRect.bottom,
        barHeight: barH,
        boundTop: boundT,
        boundBottom: boundB,
        preferFlipBelow: opts?.preferFlipBelow,
      })
      setFlipBelow(needFlip)
    }

    const raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame(measure) : 0
    measure()
    const anchor = barRef.current?.parentElement ?? null
    const host = anchor?.closest(opts?.hostSelector ?? DEFAULT_HOST_SEL) ?? null
    const vv = typeof window !== 'undefined' ? window.visualViewport : null
    const unsubKb = subscribeMobileKeyboard(measure)
    host?.addEventListener('scroll', measure, { passive: true })
    if (typeof window !== 'undefined') window.addEventListener('resize', measure, { passive: true })
    vv?.addEventListener('resize', measure)
    vv?.addEventListener('scroll', measure)
    return () => {
      if (raf && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(raf)
      unsubKb()
      host?.removeEventListener('scroll', measure)
      if (typeof window !== 'undefined') window.removeEventListener('resize', measure)
      vv?.removeEventListener('resize', measure)
      vv?.removeEventListener('scroll', measure)
    }
  }, [activeKey, opts?.disabled, opts?.hostSelector, opts?.preferFlipBelow])

  return { flipBelow, shiftX }
}

/** 轻量 14px 单色 stroke SVG 图标（供 unified-toolbar 零循环依赖复用，与 ui-shared.UiIcon 同口径） */
function toolbarIconSvg(paths: readonly string[], size = 14, strokeWidth = 1.65): unknown {
  return h('svg', {
    className: 'sw-ui-ico',
    width: size,
    height: size,
    viewBox: '0 0 16 16',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    'aria-hidden': 'true',
  }, ...paths.map((d, i) => h('path', { key: i, d })))
}

const ALIGN_ICON_PATHS: Readonly<Record<'left' | 'center' | 'right' | 'justify', readonly string[]>> = {
  left: ['M2.5 3.5h11', 'M2.5 6.5h7.5', 'M2.5 9.5h11', 'M2.5 12.5h7.5'],
  center: ['M2.5 3.5h11', 'M4.25 6.5h7.5', 'M2.5 9.5h11', 'M4.25 12.5h7.5'],
  right: ['M2.5 3.5h11', 'M6 6.5h7.5', 'M2.5 9.5h11', 'M6 12.5h7.5'],
  justify: ['M2.5 3.5h11', 'M2.5 6.5h11', 'M2.5 9.5h11', 'M2.5 12.5h11'],
}

/** 14px 单色线条对齐 SVG 图标（左对齐 / 居中对齐 / 右对齐 / 两端对齐） */
export function toolbarAlignIconSvg(align: 'left' | 'center' | 'right' | 'justify', size = 14): unknown {
  return toolbarIconSvg(ALIGN_ICON_PATHS[align], size, 1.55)
}

/** 14px 单色「行距/缩进」SVG 图标 */
export function toolbarParaLayoutIconSvg(size = 14): unknown {
  return toolbarIconSvg(['M3.8 3v10', 'M2.2 4.6L3.8 3l1.6 1.6', 'M2.2 11.4L3.8 13l1.6-1.6', 'M7.8 4h5.7', 'M7.8 8h5.7', 'M7.8 12h5.7'], size, 1.5)
}

/** 14px 单色双星芒 SVG 图标（供全站「AI 润色」按钮统一使用，取代彩色 Emoji ✨） */
export function toolbarSparkleIconSvg(size = 14): unknown {
  return toolbarIconSvg([
    'M6.5 2.4L7.8 6.7L12 8L7.8 9.3L6.5 13.6L5.2 9.3L1 8L5.2 6.7Z',
    'M12.4 1.6L13 3.1L14.5 3.7L13 4.3L12.4 5.8L11.8 4.3L10.3 3.7L11.8 3.1Z',
  ], size, 1.35)
}

/** 14px 单色对话气泡 SVG 图标（供全站「批注」按钮统一使用，取代彩色 Emoji 💬） */
export function toolbarCommentIconSvg(size = 14): unknown {
  return toolbarIconSvg([
    'M2.5 3.5h11a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1H6.5L3.6 14v-2.5H2.5a1 1 0 0 1-1-1v-6a1 1 0 0 1 1-1Z',
  ], size, 1.45)
}

/** 14px 单色水平三点 `⋯` SVG 图标（供全站统一「更多操作」按钮使用） */
export function toolbarMoreDotsIconSvg(size = 14): unknown {
  return h('svg', {
    className: 'sw-ui-ico',
    width: size,
    height: size,
    viewBox: '0 0 16 16',
    fill: 'currentColor',
    'aria-hidden': 'true',
  },
    h('circle', { key: 'c1', cx: 3.5, cy: 8, r: 1.25 }),
    h('circle', { key: 'c2', cx: 8, cy: 8, r: 1.25 }),
    h('circle', { key: 'c3', cx: 12.5, cy: 8, r: 1.25 }),
  )
}

/** 14px 单色「清除格式」SVG 图标（斜体 T + 右下角小 × 擦除标） */
export function toolbarClearFormatIconSvg(size = 14): unknown {
  return toolbarIconSvg([
    'M3 3h8.5',
    'M7.25 3L5.2 12.6',
    'M9.6 9.6L13.4 13.4',
    'M13.4 9.6L9.6 13.4',
  ], size, 1.5)
}

/** 统一弹出式下拉菜单（用于 `[图标+插入]`、`行列 ▾`、`更多 ▾`、`ToolbarSelect`；支持自动 fixed 防裁切、视口避让翻转与内部滚动） */
export interface ToolbarDropdownProps {
  label: unknown
  title?: string
  ariaLabel?: string
  btnClassName?: string
  btnStyle?: Record<string, string | number>
  menuClassName?: string
  menuStyle?: Record<string, string | number>
  alignRight?: boolean
  disabled?: boolean
  closeOnContentClick?: boolean
  open?: boolean
  onOpenChange?: (open: boolean) => void
  children?: unknown
}

export function ToolbarDropdown(props: ToolbarDropdownProps): unknown {
  const [innerOpen, setInnerOpen] = useState(false)
  const isControlled = props.open !== undefined
  const open = isControlled ? props.open === true : innerOpen
  const setOpen = (next: boolean | ((cur: boolean) => boolean)): void => {
    const val = typeof next === 'function' ? next(open) : next
    if (!isControlled) setInnerOpen(val)
    props.onOpenChange?.(val)
  }
  const [menuPos, setMenuPos] = useState<{ top: number; left?: number; right?: number; maxHeight: number } | null>(null)
  const wrapRef = useRef<HTMLDivElement | null>(null)
  const menuRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (!open || typeof document === 'undefined') {
      setMenuPos(null)
      return
    }
    const syncPos = (): void => {
      const wrap = wrapRef.current
      if (wrap == null) return
      const rect = wrap.getBoundingClientRect()
      if (rect.width === 0 && rect.height === 0) return
      const vw = typeof window !== 'undefined' ? window.innerWidth : 1280
      const snap = getMobileKeyboardSnapshot()
      const vvTop = snap.open ? snap.vvTop : (typeof window !== 'undefined' ? Math.max(0, Math.round(window.visualViewport?.offsetTop ?? 0)) : 0)
      const vh = snap.vvHeight > 0
        ? snap.vvHeight
        : (typeof window !== 'undefined' ? (window.visualViewport?.height ?? window.innerHeight) : 800)
      const vvBottom = vvTop + vh
      const menuEl = menuRef.current
      const mw = menuEl != null && menuEl.offsetWidth > 0 ? menuEl.offsetWidth : 180
      const capH = Math.max(140, Math.min(360, Math.floor(vh * 0.6)))
      const naturalH = menuEl != null && menuEl.scrollHeight > 0
        ? Math.min(menuEl.scrollHeight + 4, capH)
        : Math.min(240, capH)
      const spaceBelow = Math.max(0, vvBottom - rect.bottom - 10)
      const spaceAbove = Math.max(0, rect.top - vvTop - 10)
      const flipUp = naturalH > spaceBelow && spaceAbove > spaceBelow
      const availH = flipUp ? spaceAbove : spaceBelow
      const maxHeight = Math.max(120, Math.min(capH, Math.floor(availH)))
      const effH = Math.min(naturalH, maxHeight)
      const minTop = vvTop + 8
      const maxTop = Math.max(minTop, vvBottom - effH - 8)
      const top = flipUp
        ? Math.max(minTop, rect.top - 4 - effH)
        : Math.max(minTop, Math.min(rect.bottom + 4, maxTop))
      if (props.alignRight === true) {
        const right = Math.max(8, Math.min(vw - rect.right, Math.max(8, vw - mw - 8)))
        setMenuPos({ top: Math.round(top), right: Math.round(right), maxHeight })
      } else {
        const left = Math.max(8, Math.min(rect.left, Math.max(8, vw - mw - 8)))
        setMenuPos({ top: Math.round(top), left: Math.round(left), maxHeight })
      }
    }
    syncPos()
    const raf = typeof requestAnimationFrame === 'function'
      ? requestAnimationFrame(() => {
        syncPos()
        const activeEl = menuRef.current?.querySelector('.sw-tb-selopt.on') as HTMLElement | null
        activeEl?.scrollIntoView?.({ block: 'nearest' })
      })
      : 0
    const onDown = (e: MouseEvent): void => {
      const t = e.target as Node | null
      if (t != null && (wrapRef.current?.contains(t) || menuRef.current?.contains(t))) return
      setOpen(false)
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setOpen(false)
    }
    const onScroll = (e: Event): void => {
      const t = e.target as Node | null
      if (t != null && menuRef.current != null && (t === menuRef.current || menuRef.current.contains(t))) return
      syncPos()
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('resize', syncPos)
      window.addEventListener('scroll', onScroll, true)
    }
    const unsubKb = subscribeMobileKeyboard(() => syncPos())
    document.addEventListener('mousedown', onDown, true)
    document.addEventListener('keydown', onKey, true)
    return () => {
      if (raf !== 0 && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(raf)
      unsubKb()
      if (typeof window !== 'undefined') {
        window.removeEventListener('resize', syncPos)
        window.removeEventListener('scroll', onScroll, true)
      }
      document.removeEventListener('mousedown', onDown, true)
      document.removeEventListener('keydown', onKey, true)
    }
  }, [open, props.alignRight])

  const cls = (props.btnClassName ?? 'sw-flt-btn') + (open ? ' on' : '')
  const menuCls = 'sw-flt-dropmenu'
    + (props.alignRight === true ? ' right' : '')
    + (props.menuClassName != null && props.menuClassName !== '' ? ' ' + props.menuClassName : '')
  const closeOnClick = props.closeOnContentClick !== false
  return h('div', {
    ref: wrapRef,
    className: 'sw-flt-dropwrap',
  },
    h('button', {
      type: 'button',
      className: cls,
      style: props.btnStyle,
      disabled: props.disabled === true,
      title: props.title,
      'aria-label': props.ariaLabel,
      'aria-haspopup': 'menu',
      'aria-expanded': open,
      onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(),
      onClick: (e: { stopPropagation(): void }) => {
        e.stopPropagation()
        if (props.disabled !== true) setOpen((v) => !v)
      },
    }, props.label),
    open
      ? renderInBodyPortal(h('div', {
        ref: menuRef,
        className: menuCls,
        role: 'menu',
        style: menuPos == null
          ? { position: 'fixed', top: '-9999px', left: '-9999px', zIndex: 10020, ...(props.menuStyle ?? {}) }
          : {
            position: 'fixed',
            top: String(menuPos.top) + 'px',
            maxHeight: String(menuPos.maxHeight) + 'px',
            ...(menuPos.left != null ? { left: String(menuPos.left) + 'px', right: 'auto' } : {}),
            ...(menuPos.right != null ? { right: String(menuPos.right) + 'px', left: 'auto' } : {}),
            zIndex: 10020,
            ...(props.menuStyle ?? {}),
          },
        onClick: (e: { stopPropagation(): void }) => {
          e.stopPropagation()
          if (closeOnClick) setOpen(false)
        },
      }, props.children))
      : null,
  )
}

export interface ToolbarSelectOption {
  value: string
  label: string
  subLabel?: string
  title?: string
  group?: string
  disabled?: boolean
}

export interface ToolbarSelectProps {
  value: string
  options: ReadonlyArray<ToolbarSelectOption>
  onChange: (value: string) => void
  displayLabel?: string
  ariaLabel?: string
  title?: string
  btnClassName?: string
  style?: Record<string, string | number>
  menuMinWidth?: number
  menuMaxWidth?: number
  alignRight?: boolean
  disabled?: boolean
  compact?: boolean
  searchable?: boolean
  searchPlaceholder?: string
  emptyText?: string
}

/** 统一纯白自定义下拉选择器（替代格式工具栏原生 <select>，全端一致白底浅灰框 + 浅蓝选中态 + 内部滚动 + 不抢焦点） */
export function ToolbarSelect(props: ToolbarSelectProps): unknown {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const activeOpt = props.options.find((o) => o.value === props.value)
  const triggerText = props.displayLabel ?? activeOpt?.label ?? props.value
  const q = query.trim().toLowerCase()
  const filtered = q === ''
    ? props.options
    : props.options.filter((o) => (
      o.label.toLowerCase().includes(q)
      || (o.subLabel ?? '').toLowerCase().includes(q)
      || o.value.toLowerCase().includes(q)
      || (o.group ?? '').toLowerCase().includes(q)
    ))

  const btnCls = 'sw-tb-selbtn'
    + (props.compact === true ? ' is-compact' : '')
    + (props.btnClassName != null && props.btnClassName !== '' ? ' ' + props.btnClassName : '')

  const menuStyle: Record<string, string | number> = {
    minWidth: String(props.menuMinWidth ?? 132) + 'px',
    ...(props.menuMaxWidth != null ? { maxWidth: String(props.menuMaxWidth) + 'px' } : {}),
  }

  const rows: unknown[] = []
  let lastGroup: string | undefined = undefined
  for (let i = 0; i < filtered.length; i += 1) {
    const opt = filtered[i]
    const g = opt.group ?? ''
    if (g !== '' && g !== lastGroup) {
      if (rows.length > 0) rows.push(h('div', { key: 'sep-' + g + '-' + String(i), className: 'sw-flt-drop-sep' }))
      rows.push(h('div', { key: 'grp-' + g + '-' + String(i), className: 'sw-flt-drop-sec' }, g))
      lastGroup = g
    } else if (g === '' && lastGroup != null && lastGroup !== '') {
      rows.push(h('div', { key: 'sep-end-' + String(i), className: 'sw-flt-drop-sep' }))
      lastGroup = ''
    }
    const isOn = opt.value === props.value
    rows.push(h('button', {
      key: 'opt-' + opt.value + '-' + String(i),
      type: 'button',
      role: 'menuitemradio',
      'aria-checked': isOn,
      className: 'sw-tb-selopt' + (isOn ? ' on' : ''),
      disabled: opt.disabled === true,
      title: opt.title ?? (opt.subLabel != null && opt.subLabel !== '' ? (opt.label + ' · ' + opt.subLabel) : opt.label),
      onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(),
      onClick: (e: { stopPropagation(): void }) => {
        e.stopPropagation()
        if (opt.disabled === true) return
        setOpen(false)
        setQuery('')
        props.onChange(opt.value)
      },
    },
      h('span', { className: 'sw-tb-selopt-chk', 'aria-hidden': 'true' }, isOn ? '✓' : ''),
      h('span', { className: 'sw-tb-selopt-main' }, opt.label),
      opt.subLabel != null && opt.subLabel !== ''
        ? h('span', { className: 'sw-tb-selopt-sub' }, opt.subLabel)
        : null,
    ))
  }

  return h(ToolbarDropdown, {
    open,
    onOpenChange: (v) => {
      setOpen(v)
      if (!v) setQuery('')
    },
    closeOnContentClick: false,
    disabled: props.disabled === true,
    alignRight: props.alignRight === true,
    title: props.title,
    ariaLabel: props.ariaLabel,
    btnClassName: btnCls,
    btnStyle: props.style,
    menuClassName: 'sw-tb-selmenu',
    menuStyle,
    label: [
      h('span', { key: 'lbl', className: 'sw-tb-selbtn-lbl' }, triggerText),
      h('span', { key: 'caret', className: 'sw-tb-selbtn-caret' }, toolbarIconSvg(['M4.2 6.2L8 10l3.8-3.8'], 11)),
    ],
  },
    props.searchable === true
      ? h('div', { className: 'sw-drop-search-wrap', onClick: (e: { stopPropagation(): void }) => e.stopPropagation() },
        h('input', {
          type: 'text',
          className: 'sw-drop-search',
          value: query,
          placeholder: props.searchPlaceholder ?? '筛选选项…',
          onInput: (e: { target: { value: string } }) => setQuery(e.target.value),
          onClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
        }),
      )
      : null,
    rows.length > 0
      ? rows
      : h('div', { className: 'sw-drop-empty' }, props.emptyText ?? '没有匹配的选项'),
  )
}

/** 统一弹出式色板下拉控件（文本「字体颜色 A▾」与表格「底纹色 ▾」共用同一交互范式，Portal 挂载防裁切） */
export function ColorSwatchDropdown(props: {
  mode: 'text' | 'shading'
  color?: string
  title?: string
  btnClassName?: string
  swatches?: readonly ColorSwatch[]
  onBeforeOpen?: () => void
  onSelectColor: (hex: string) => void
  onClearColor: () => void
}): unknown {
  const [open, setOpen] = useState(false)
  const [popPos, setPopPos] = useState<{ top: number; left: number } | null>(null)
  const wrapRef = useRef<HTMLDivElement | null>(null)
  const popRef = useRef<HTMLDivElement | null>(null)
  const prevOpenRef = useRef(false)
  const dirtyCustomHexRef = useRef<string | null>(null)
  const recentColors = useRecentColors()
  const normHex = normalizeToolbarColorHex(props.color)
  const displayHex = normHex !== '' ? normHex : 'transparent'
  const fallbackHex = props.mode === 'text' ? '#111827' : '#F3F4F6'
  const [draftHex, setDraftHex] = useState<string>(() => parseColorInputToHex(normHex) ?? fallbackHex)
  const [textVal, setTextVal] = useState<string>(() => parseColorInputToHex(normHex) ?? fallbackHex)
  const swatches = props.swatches ?? (props.mode === 'text' ? FONT_COLOR_SWATCHES : TABLE_SHADING_SWATCHES)

  const flushDirtyRecent = (): void => {
    if (dirtyCustomHexRef.current != null) {
      const hex = dirtyCustomHexRef.current
      dirtyCustomHexRef.current = null
      recordRecentColor(hex)
    }
  }

  const closePopover = (): void => {
    flushDirtyRecent()
    setOpen(false)
  }

  useEffect(() => {
    if (open && !prevOpenRef.current) {
      const initHex = parseColorInputToHex(normHex) ?? fallbackHex
      setDraftHex(initHex)
      setTextVal(initHex)
      dirtyCustomHexRef.current = null
    } else if (!open && prevOpenRef.current) {
      flushDirtyRecent()
    }
    prevOpenRef.current = open
  }, [open])

  useEffect(() => () => flushDirtyRecent(), [])

  useEffect(() => {
    if (!open || typeof document === 'undefined') return
    const syncPos = (): void => {
      const wrap = wrapRef.current
      if (wrap == null) return
      const rect = wrap.getBoundingClientRect()
      if (rect.width === 0 && rect.height === 0) return
      const vw = typeof window !== 'undefined' ? window.innerWidth : 1280
      const vh = typeof window !== 'undefined' ? window.innerHeight : 800
      const pw = popRef.current != null && popRef.current.offsetWidth > 0 ? popRef.current.offsetWidth : 212
      const ph = popRef.current != null && popRef.current.offsetHeight > 0 ? popRef.current.offsetHeight : 132
      let top = rect.bottom + 5
      if (top + ph > vh - 8 && rect.top - 5 - ph >= 8) {
        top = Math.max(8, rect.top - 5 - ph)
      } else {
        top = Math.max(8, Math.min(top, Math.max(8, vh - ph - 8)))
      }
      const centerLeft = rect.left + rect.width / 2 - pw / 2
      const left = Math.max(8, Math.min(centerLeft, Math.max(8, vw - pw - 8)))
      setPopPos({ top: Math.round(top), left: Math.round(left) })
    }
    syncPos()
    const raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame(syncPos) : 0
    const onDown = (e: MouseEvent): void => {
      const t = e.target as Node | null
      if (t != null && (wrapRef.current?.contains(t) || popRef.current?.contains(t))) return
      closePopover()
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        closePopover()
      }
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('resize', syncPos)
      window.addEventListener('scroll', syncPos, true)
    }
    document.addEventListener('mousedown', onDown, true)
    document.addEventListener('keydown', onKey, true)
    return () => {
      if (raf !== 0 && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(raf)
      if (typeof window !== 'undefined') {
        window.removeEventListener('resize', syncPos)
        window.removeEventListener('scroll', syncPos, true)
      }
      document.removeEventListener('mousedown', onDown, true)
      document.removeEventListener('keydown', onKey, true)
    }
  }, [open])

  const handleNativeColorChange = (rawVal: string): void => {
    const hex = parseColorInputToHex(rawVal) ?? rawVal.toUpperCase()
    setDraftHex(hex)
    setTextVal(hex)
    if (props.mode === 'shading') {
      dirtyCustomHexRef.current = hex
      props.onSelectColor(hex)
    }
  }

  const handleTextChange = (rawVal: string): void => {
    setTextVal(rawVal)
    const parsed = parseColorInputToHex(rawVal)
    if (parsed != null) {
      setDraftHex(parsed)
    }
  }

  const parsedTextHex = parseColorInputToHex(textVal)
  const resolvedApplyHex = parsedTextHex ?? (textVal.trim() === '' ? parseColorInputToHex(draftHex) : null)
  const isTextInvalid = textVal.trim() !== '' && parsedTextHex == null

  const applyCustomColor = (): void => {
    if (resolvedApplyHex == null) return
    dirtyCustomHexRef.current = null
    setDraftHex(resolvedApplyHex)
    setTextVal(resolvedApplyHex)
    props.onSelectColor(resolvedApplyHex)
    recordRecentColor(resolvedApplyHex)
    setOpen(false)
  }

  const cls = (props.btnClassName ?? 'sw-flt-btn') + (open ? ' on' : '')
  return h('div', {
    ref: wrapRef,
    className: 'sw-flt-dropwrap',
  },
    h('button', {
      type: 'button',
      className: cls + (props.mode === 'text' ? ' sw-flt-colorbtn' : ''),
      style: props.mode === 'shading' ? { gap: '4px', padding: '0 6px' } : undefined,
      title: props.title ?? (props.mode === 'text' ? '字体颜色' : '单元格底纹色'),
      onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(),
      onClick: () => {
        if (!open) {
          props.onBeforeOpen?.()
          const initHex = parseColorInputToHex(normHex) ?? fallbackHex
          setDraftHex(initHex)
          setTextVal(initHex)
          dirtyCustomHexRef.current = null
          setOpen(true)
        } else {
          closePopover()
        }
      },
    },
      props.mode === 'text'
        ? h('span', { key: 'glyph', className: 'sw-flt-color-glyph' },
          h('span', { key: 'a', className: 'sw-flt-color-a' }, 'A'),
          h('span', {
            key: 'b',
            className: 'sw-flt-color-bar'
              + (normHex === '' ? ' is-default' : (' is-' + classifyColorSwatchTone(normHex) + '-tone')),
            style: normHex !== '' ? { backgroundColor: normHex } : undefined,
          }),
        )
        : [
          h('span', {
            key: 'chip',
            style: {
              display: 'inline-block',
              width: '12px',
              height: '12px',
              borderRadius: '3px',
              border: '1px solid #94a3b8',
              /* 色块预览底色：透明态白底配斜线 */
              backgroundColor: displayHex === 'transparent' ? '#fff' : displayHex,
              backgroundImage: displayHex === 'transparent'
                ? 'linear-gradient(135deg, transparent 45%, #ef4444 45%, #ef4444 55%, transparent 55%)'
                : undefined,
            },
          }),
          h('span', { key: 'lbl' }, '底纹▾'),
        ],
    ),
    open
      ? renderInBodyPortal(h('div', {
        ref: popRef,
        className: 'sw-flt-color-pop',
        style: popPos == null
          ? { position: 'fixed', top: '-9999px', left: '-9999px', transform: 'none', zIndex: 10020 }
          : {
            position: 'fixed',
            top: String(popPos.top) + 'px',
            left: String(popPos.left) + 'px',
            transform: 'none',
            zIndex: 10020,
          },
        onClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
      },
        h('div', { className: 'sw-flt-swatches' },
          ...swatches.map((sw) => h('button', {
            key: sw.hex,
            type: 'button',
            className: 'sw-flt-swatch is-' + classifyColorSwatchTone(sw.hex) + '-tone' + (normHex === sw.hex ? ' on' : ''),
            title: sw.label + ' · ' + formatHexWithRgbTitle(sw.hex),
            style: { backgroundColor: sw.hex },
            onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(),
            onClick: () => {
              dirtyCustomHexRef.current = null
              props.onSelectColor(sw.hex)
              recordRecentColor(sw.hex)
              setOpen(false)
            },
          })),
        ),
        recentColors.length > 0
          ? h('div', { className: 'sw-flt-recent-sec' },
            h('div', { className: 'sw-flt-recent-head' },
              h('span', { className: 'sw-flt-recent-lbl' }, '最近使用'),
              h('button', {
                type: 'button',
                className: 'sw-flt-recent-clr',
                onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(),
                onClick: () => clearRecentColors(),
              }, '清空'),
            ),
            h('div', { className: 'sw-flt-swatches sw-flt-recent-swatches' },
              ...recentColors.map((hex) => h('button', {
                key: 'rec-' + hex,
                type: 'button',
                className: 'sw-flt-swatch is-' + classifyColorSwatchTone(hex) + '-tone' + (normHex === hex ? ' on' : ''),
                title: formatHexWithRgbTitle(hex),
                style: { backgroundColor: hex },
                onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(),
                onClick: () => {
                  dirtyCustomHexRef.current = null
                  props.onSelectColor(hex)
                  recordRecentColor(hex)
                  setOpen(false)
                },
              })),
            ),
          )
          : null,
        h('div', { className: 'sw-flt-color-custom-row' },
          h('label', { className: 'sw-flt-color-custom', title: '打开系统取色器' },
            h('input', {
              type: 'color',
              className: 'sw-flt-color-native',
              value: draftHex,
              onInput: (e: { target: { value: string } }) => handleNativeColorChange(e.target.value),
              onChange: (e: { target: { value: string } }) => handleNativeColorChange(e.target.value),
            }),
          ),
          h('input', {
            type: 'text',
            className: 'sw-flt-color-input' + (isTextInvalid ? ' is-invalid' : ''),
            placeholder: '#RRGGBB 或 R,G,B',
            title: '支持 #RRGGBB、#RGB、rgb(r,g,b) 或 r,g,b，回车应用',
            value: textVal,
            onInput: (e: { target: { value: string } }) => handleTextChange(e.target.value),
            onChange: (e: { target: { value: string } }) => handleTextChange(e.target.value),
            onKeyDown: (e: { key: string; preventDefault(): void; stopPropagation(): void }) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                e.stopPropagation()
                applyCustomColor()
              } else if (e.key === 'Escape') {
                e.preventDefault()
                e.stopPropagation()
                closePopover()
              }
            },
          }),
        ),
        h('div', { className: 'sw-flt-color-ft' },
          h('button', {
            type: 'button',
            className: 'sw-flt-btn pri sw-flt-color-apply',
            disabled: resolvedApplyHex == null,
            onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(),
            onClick: applyCustomColor,
          }, '应用'),
          h('button', {
            type: 'button',
            className: 'sw-flt-btn',
            onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(),
            onClick: () => {
              dirtyCustomHexRef.current = null
              props.onClearColor()
              setOpen(false)
            },
          }, props.mode === 'shading' ? '无底纹' : '清除'),
        ),
      ))
      : null,
  )
}

/** 兼容别名：字体颜色选择器 */
export function FontColorPickerButton(props: {
  color?: string
  title?: string
  btnClassName?: string
  onBeforeOpen?: () => void
  onSelectColor: (hex: string) => void
  onClearColor: () => void
}): unknown {
  return h(ColorSwatchDropdown, { ...props, mode: 'text' })
}

export interface FontSizeOption {
  pt: number
  label: string
}

export interface FontSizeSelectProps {
  value?: number
  /** 当前值为「默认/undefined」时，首次点 A+ / A− 的基准字号（如正文 12、表格 10.5、标题当前级默认字号） */
  defaultSizePt?: number
  options?: ReadonlyArray<FontSizeOption>
  defaultLabel?: string
  ariaLabel?: string
  title?: string
  className?: string
  style?: Record<string, string | number>
  compact?: boolean
  stepDisabled?: boolean
  ladder?: readonly number[]
  onChange: (next: number | undefined) => void
}

/** 共用一体式字号步进控件：`[ A− | 字号 ▾ | A+ ]`（保留自定义白底下拉精准选号与「默认」复位，点击不丢失焦点或选区） */
export function FontSizeSelect(props: FontSizeSelectProps): unknown {
  const options = props.options ?? COMMON_SIZE_OPTIONS
  const ladder = props.ladder ?? DEFAULT_FONT_SIZE_LADDER
  const custom = props.value != null && !options.some((o) => Math.abs(o.pt - props.value!) < 1e-6) ? props.value : null
  const { canDecrease, canIncrease } = getFontSizeStepBounds(props.value, props.defaultSizePt, ladder)
  const decDisabled = props.stepDisabled === true || !canDecrease
  const incDisabled = props.stepDisabled === true || !canIncrease
  const groupCls = 'sw-fs-group'
    + (props.compact === true ? ' is-compact' : '')
    + (props.className != null && props.className !== '' ? ' ' + props.className : '')
  const preventFocusLoss = (e: { preventDefault(): void }): void => { e.preventDefault() }

  const defaultTriggerLabel = (props.defaultLabel ?? '默认').replace(/^字号[:：]\s*/, '') || '默认'
  const selectOpts: ToolbarSelectOption[] = [
    { value: '', label: '跟随格式（默认）' },
    ...(custom != null ? [{ value: String(custom), label: formatWordFontSizeLabel(custom) }] : []),
    ...options.map((opt) => ({ value: String(opt.pt), label: opt.label })),
  ]
  const activeOpt = props.value != null ? selectOpts.find((o) => o.value === String(props.value)) : undefined
  const triggerDisplay = props.value == null
    ? defaultTriggerLabel
    : (activeOpt?.label.replace(/\s*\([^)]*\)$/, '') ?? formatWordFontSizeLabel(props.value).replace(/\s*\([^)]*\)$/, ''))

  return h('div', {
    className: groupCls,
    style: props.style,
    role: 'group',
    'aria-label': (props.ariaLabel ?? '字号') + '步进组',
  },
    h('button', {
      type: 'button',
      className: 'sw-fs-step sw-fs-step-dec',
      disabled: decDisabled,
      title: '减小字号 (Ctrl+[)',
      'aria-label': '减小字号',
      onMouseDown: preventFocusLoss,
      onClick: () => props.onChange(resolveFontSizeStep(props.value, props.defaultSizePt, -1, ladder)),
    }, 'A−'),
    h(ToolbarSelect, {
      btnClassName: 'sw-fs-sel',
      compact: props.compact,
      ariaLabel: props.ariaLabel ?? '字号',
      title: props.title ?? '选择字号（默认跟随格式库，Ctrl+[ / Ctrl+] 步进）',
      value: props.value != null ? String(props.value) : '',
      displayLabel: triggerDisplay,
      options: selectOpts,
      menuMinWidth: 136,
      onChange: (v) => {
        const n = Number(v)
        props.onChange(Number.isFinite(n) && n > 0 ? n : undefined)
      },
    }),
    h('button', {
      type: 'button',
      className: 'sw-fs-step sw-fs-step-inc',
      disabled: incDisabled,
      title: '增大字号 (Ctrl+])',
      'aria-label': '增大字号',
      onMouseDown: preventFocusLoss,
      onClick: () => props.onChange(resolveFontSizeStep(props.value, props.defaultSizePt, 1, ladder)),
    }, 'A+'),
  )
}

export interface ParagraphLayoutPopoverProps {
  firstLineIndent?: {
    value?: number
    defaultChars: number
    onChange: (next: number | undefined) => void
  }
  lineSpacing?: {
    value?: number
    onChange: (next: number | undefined) => void
  }
  btnClassName?: string
}

const PARA_LINE_SPACING_PRESETS = [1, 1.15, 1.25, 1.5, 2] as const

/** 共用「段落缩进与行距」二合一紧凑图标浮层控件（存在非默认块级覆盖时自动高亮 `.on`） */
export function ParagraphLayoutPopover(props: ParagraphLayoutPopoverProps): unknown {
  const [open, setOpen] = useState(false)
  const ind = props.firstLineIndent
  const ls = props.lineSpacing
  if (ind == null && ls == null) return null
  const hasOverride = ind?.value != null || ls?.value != null
  const baseCls = props.btnClassName ?? 'sw-be-btn'
  const btnCls = baseCls + ' sw-para-layout-btn' + (hasOverride && !open ? ' on' : '')
  const onDown = (e: { preventDefault(): void }): void => e.preventDefault()

  const defChars = ind != null && Number.isFinite(ind.defaultChars) ? ind.defaultChars : 0
  const followIndentLabel = defChars > 0
    ? ('跟随格式（默认 ' + String(defChars) + '字）')
    : '跟随格式（默认 无）'
  const customIndent = ind?.value != null && ind.value !== 0 && ind.value !== 2 ? ind.value : null
  const customLs = ls?.value != null && !PARA_LINE_SPACING_PRESETS.some((p) => Math.abs(p - ls.value!) < 1e-6)
    ? ls.value
    : null

  return h(ToolbarDropdown, {
    open,
    onOpenChange: setOpen,
    closeOnContentClick: false,
    btnClassName: btnCls,
    menuClassName: 'sw-para-layout-pop',
    title: '段落缩进与行距',
    ariaLabel: '段落缩进与行距',
    label: [
      h('span', { key: 'ic', style: { display: 'inline-flex', alignItems: 'center' } }, toolbarParaLayoutIconSvg(14)),
      h('span', { key: 'caret', className: 'sw-tb-selbtn-caret' }, toolbarIconSvg(['M4.2 6.2L8 10l3.8-3.8'], 10)),
    ],
  },
    ind != null
      ? h('div', { key: 'pl-indent', className: 'sw-para-layout-grp' },
        h('div', { className: 'sw-para-layout-sec' }, '首行缩进'),
        h('div', { className: 'sw-para-layout-pills' },
          h('button', {
            key: 'ind-def',
            type: 'button',
            className: 'sw-para-layout-pill' + (ind.value == null ? ' on' : ''),
            onMouseDown: onDown,
            onClick: () => ind.onChange(undefined),
          }, followIndentLabel),
          h('button', {
            key: 'ind-0',
            type: 'button',
            className: 'sw-para-layout-pill' + (ind.value === 0 ? ' on' : ''),
            onMouseDown: onDown,
            onClick: () => ind.onChange(0),
          }, '无缩进'),
          h('button', {
            key: 'ind-2',
            type: 'button',
            className: 'sw-para-layout-pill' + (ind.value === 2 ? ' on' : ''),
            onMouseDown: onDown,
            onClick: () => ind.onChange(2),
          }, '缩进 2 字符'),
          customIndent != null
            ? h('button', {
              key: 'ind-custom',
              type: 'button',
              className: 'sw-para-layout-pill on',
              onMouseDown: onDown,
              onClick: () => ind.onChange(customIndent),
            }, '缩进 ' + String(customIndent) + ' 字符')
            : null,
        ),
      )
      : null,
    ind != null && ls != null ? h('div', { key: 'pl-sep', className: 'sw-flt-drop-sep' }) : null,
    ls != null
      ? h('div', { key: 'pl-ls', className: 'sw-para-layout-grp' },
        h('div', { className: 'sw-para-layout-sec' }, '行距'),
        h('div', { className: 'sw-para-layout-pills' },
          h('button', {
            key: 'ls-def',
            type: 'button',
            className: 'sw-para-layout-pill' + (ls.value == null ? ' on' : ''),
            onMouseDown: onDown,
            onClick: () => ls.onChange(undefined),
          }, '跟随格式（默认）'),
          ...PARA_LINE_SPACING_PRESETS.map((v) => {
            const isOn = ls.value != null && Math.abs(ls.value - v) < 1e-6
            const lbl = v === 1 ? '1.0' : (v === 2 ? '2.0' : String(v))
            return h('button', {
              key: 'ls-' + lbl,
              type: 'button',
              className: 'sw-para-layout-pill' + (isOn ? ' on' : ''),
              onMouseDown: onDown,
              onClick: () => ls.onChange(v),
            }, lbl)
          }),
          customLs != null
            ? h('button', {
              key: 'ls-custom',
              type: 'button',
              className: 'sw-para-layout-pill on',
              onMouseDown: onDown,
              onClick: () => ls.onChange(customLs),
            }, String(customLs) + '×')
            : null,
        ),
      )
      : null,
  )
}

export interface FormVarMenuField {
  key: string
  label: string
  unitTitle?: string
  value?: string
}

/**
 * 可复用的「按表单分组 + 关键词过滤 + 折叠 + 全量可滚动」表单变量菜单区块：
 * 供 `DocInsertToolbar` 的 `+ 插入` 与 `coverblock.ts` 的 `+ 表单变量` 共享，彻底取消 20 条上限。
 */
export function renderFormVarMenuItems(opts: {
  fields: ReadonlyArray<FormVarMenuField>
  query: string
  onQueryChange: (q: string) => void
  collapsedGroups: Record<string, boolean>
  onToggleGroup: (groupName: string) => void
  onSelectField: (field: FormVarMenuField) => void
  showEmptyHint?: boolean
}): unknown[] {
  const { fields, query, onQueryChange, collapsedGroups, onToggleGroup, onSelectField, showEmptyHint } = opts
  const onDown = (e: { preventDefault(): void }): void => e.preventDefault()
  const out: unknown[] = []
  if (fields.length === 0) {
    if (showEmptyHint === true) {
      out.push(h('div', { key: 'fv-empty-all', className: 'sw-drop-empty' }, '暂无表单变量（请先在项目或场景中配置表单节点）'))
    }
    return out
  }
  if (fields.length > 8) {
    out.push(h('div', {
      key: 'fv-search',
      className: 'sw-drop-search-wrap',
      onClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
    },
      h('input', {
        type: 'text',
        className: 'sw-drop-search',
        value: query,
        placeholder: '筛选表单变量（名称 / 表单 / 预览值）…',
        onInput: (e: { target: { value: string } }) => onQueryChange(e.target.value),
        onClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
      }),
    ))
  }
  const q = query.trim().toLowerCase()
  const filtered = q === ''
    ? fields
    : fields.filter((f) => (
      f.label.toLowerCase().includes(q)
      || f.key.toLowerCase().includes(q)
      || (f.unitTitle ?? '').toLowerCase().includes(q)
      || (f.value ?? '').toLowerCase().includes(q)
    ))
  if (filtered.length === 0) {
    out.push(h('div', { key: 'fv-empty-match', className: 'sw-drop-empty' }, '未找到匹配「' + query.trim() + '」的变量'))
    return out
  }
  const groups = new Map<string, FormVarMenuField[]>()
  for (const f of filtered) {
    const g = (f.unitTitle ?? '').trim() || '表单变量'
    const arr = groups.get(g) ?? []
    arr.push(f)
    groups.set(g, arr)
  }
  const canCollapse = groups.size > 1 || filtered.length > 8
  for (const [gName, list] of groups.entries()) {
    const isCollapsed = canCollapse && q === '' && collapsedGroups[gName] === true
    if (canCollapse) {
      out.push(h('button', {
        key: 'fv-grp-' + gName,
        type: 'button',
        className: 'sw-drop-grp-hd',
        onMouseDown: onDown,
        onClick: (e: { stopPropagation(): void }) => {
          e.stopPropagation()
          onToggleGroup(gName)
        },
      },
        h('span', { className: 'sw-drop-grp-l' }, (isCollapsed ? '▸ ' : '▾ ') + gName),
        h('span', { className: 'sw-drop-grp-cnt' }, String(list.length)),
      ))
    } else {
      out.push(h('div', { key: 'fv-grp-lbl-' + gName, className: 'sw-flt-drop-sec' }, gName))
    }
    if (isCollapsed) continue
    for (const ff of list) {
      const valText = (ff.value ?? '').trim()
      const subText = valText !== ''
        ? (valText.length > 18 ? valText.slice(0, 18) + '…' : valText)
        : ('{{' + ff.key + '}}')
      out.push(h('button', {
        key: 'fv-item-' + ff.key,
        type: 'button',
        role: 'menuitem',
        className: 'sw-tb-selopt',
        title: ff.label + ' ({{' + ff.key + '}})' + (valText !== '' ? ' = ' + valText : ''),
        onMouseDown: onDown,
        onClick: (e: { stopPropagation(): void }) => {
          e.stopPropagation()
          onSelectField(ff)
        },
      },
        h('span', { className: 'sw-tb-selopt-main' }, ff.label),
        h('span', { className: 'sw-tb-selopt-sub' }, subText),
      ))
    }
  }
  return out
}

export interface DocInsertToolbarProps {
  btnClassName?: string
  disabled?: boolean
  /** + 插入 ▾ 基础项（仅展示调用方传入回调的项） */
  onInsertParagraph?: () => void
  onInsertHeading?: () => void
  onInsertTable?: () => void
  onUploadImage?: () => void
  onInsertBlank?: () => void
  /** + 插入 ▾ 扩展项（细分隔线后按需展示） */
  onInsertFigureCaption?: () => void
  onInsertTableCaption?: () => void
  formFields?: ReadonlyArray<FormVarMenuField>
  onInsertFormField?: (fieldKey: string, label: string) => void
  formTables?: ReadonlyArray<{ key: string; label: string; unitTitle?: string }>
  onInsertFormTable?: (tableKey: string) => void
  onInsertAiBlock?: () => void
  /** 页面与分节 ▾（三端全站统一；单节点编辑可传 hidePageDirectives: true 隐藏分节项） */
  hidePageDirectives?: boolean
  onInsertPageBreak?: () => void
  onInsertLandscape?: () => void
  onInsertPortrait?: () => void
}

/**
 * 全站统一「插入」下拉菜单工具条（将「内容块」「表单变量」「动态表单表格」「AI 生成块」「页面与分节」清晰分组收拢在唯一入口内）：
 * 供封面管理、配套材料管理、全文预览直编态与节点正文独立编辑器共用。
 */
export function DocInsertToolbar(props: DocInsertToolbarProps): unknown {
  const [open, setOpen] = useState(false)
  const [varQuery, setVarQuery] = useState('')
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({})
  const btnCls = props.btnClassName ?? 'sw-mini'
  const itemCls = 'sw-be-btn'
  const disabled = props.disabled === true
  const onDown = (e: { preventDefault(): void }): void => e.preventDefault()
  const runAndClose = (fn?: () => void) => (e: { stopPropagation(): void }): void => {
    e.stopPropagation()
    setOpen(false)
    setVarQuery('')
    fn?.()
  }

  const contentItems: unknown[] = []
  if (props.onInsertParagraph != null) {
    contentItems.push(h('button', { key: 'ins-p', type: 'button', className: itemCls, onMouseDown: onDown, onClick: runAndClose(props.onInsertParagraph) }, '正文段落'))
  }
  if (props.onInsertHeading != null) {
    contentItems.push(h('button', { key: 'ins-h', type: 'button', className: itemCls, onMouseDown: onDown, onClick: runAndClose(props.onInsertHeading) }, '章节标题'))
  }
  if (props.onInsertBlank != null) {
    contentItems.push(h('button', { key: 'ins-blk', type: 'button', className: itemCls, onMouseDown: onDown, onClick: runAndClose(props.onInsertBlank) }, '空行'))
  }
  if (props.onInsertTable != null) {
    contentItems.push(h('button', { key: 'ins-tbl', type: 'button', className: itemCls, onMouseDown: onDown, onClick: runAndClose(props.onInsertTable) }, '数据表格'))
  }
  if (props.onUploadImage != null) {
    contentItems.push(h('button', { key: 'ins-img', type: 'button', className: itemCls, onMouseDown: onDown, onClick: runAndClose(props.onUploadImage) }, '上传图片'))
  }
  if (props.onInsertFigureCaption != null) {
    contentItems.push(h('button', { key: 'ins-fcap', type: 'button', className: itemCls, onMouseDown: onDown, onClick: runAndClose(props.onInsertFigureCaption) }, '图注'))
  }
  if (props.onInsertTableCaption != null) {
    contentItems.push(h('button', { key: 'ins-tcap', type: 'button', className: itemCls, onMouseDown: onDown, onClick: runAndClose(props.onInsertTableCaption) }, '表注'))
  }

  const formFields = props.formFields ?? []
  const hasFormVars = props.onInsertFormField != null && formFields.length > 0
  const formVarItems = hasFormVars
    ? renderFormVarMenuItems({
      fields: formFields,
      query: varQuery,
      onQueryChange: setVarQuery,
      collapsedGroups,
      onToggleGroup: (g) => setCollapsedGroups((cur) => ({ ...cur, [g]: !cur[g] })),
      onSelectField: (ff) => {
        setOpen(false)
        setVarQuery('')
        props.onInsertFormField?.(ff.key, ff.label)
      },
    })
    : []

  const formTables = props.formTables ?? []
  const hasFormTables = props.onInsertFormTable != null && formTables.length > 0
  const formTableItems = hasFormTables
    ? formTables.map((ft) => h('button', {
      key: 'ins-ft-' + ft.key,
      type: 'button',
      role: 'menuitem',
      className: 'sw-tb-selopt',
      title: ft.label + ' ({{table:' + ft.key + '}})',
      onMouseDown: onDown,
      onClick: (e: { stopPropagation(): void }) => {
        e.stopPropagation()
        setOpen(false)
        setVarQuery('')
        props.onInsertFormTable?.(ft.key)
      },
    },
      h('span', { className: 'sw-tb-selopt-main' }, ft.label),
      h('span', { className: 'sw-tb-selopt-sub' }, ft.unitTitle || ('{{table:' + ft.key + '}}')),
    ))
    : []

  const hasAiBlock = props.onInsertAiBlock != null
  const pageItems: unknown[] = []
  if (props.hidePageDirectives !== true) {
    if (props.onInsertPageBreak != null) {
      pageItems.push(h('button', { key: 'pg-brk', type: 'button', className: itemCls, onMouseDown: onDown, onClick: runAndClose(props.onInsertPageBreak) }, '分页符'))
    }
    if (props.onInsertLandscape != null) {
      pageItems.push(h('button', { key: 'pg-land', type: 'button', className: itemCls, onMouseDown: onDown, onClick: runAndClose(props.onInsertLandscape) }, '横向新页'))
    }
    if (props.onInsertPortrait != null) {
      pageItems.push(h('button', { key: 'pg-port', type: 'button', className: itemCls, onMouseDown: onDown, onClick: runAndClose(props.onInsertPortrait) }, '纵向新页'))
    }
  }

  const sections: unknown[][] = []
  if (contentItems.length > 0) {
    sections.push([h('div', { key: 'sec-content', className: 'sw-flt-drop-sec' }, '内容块'), ...contentItems])
  }
  if (hasFormVars) {
    sections.push([h('div', { key: 'sec-vars', className: 'sw-flt-drop-sec' }, '表单变量（' + String(formFields.length) + '）'), ...formVarItems])
  }
  if (hasFormTables) {
    sections.push([h('div', { key: 'sec-ftbl', className: 'sw-flt-drop-sec' }, '动态表单表格'), ...formTableItems])
  }
  if (hasAiBlock) {
    sections.push([
      h('div', { key: 'sec-ai', className: 'sw-flt-drop-sec' }, 'AI段落'),
      h('button', {
        key: 'ins-ai',
        type: 'button',
        className: itemCls,
        style: { color: '#0369a1', fontWeight: 600 },
        onMouseDown: onDown,
        onClick: runAndClose(props.onInsertAiBlock),
      }, '✨ 插入 AI段落'),
    ])
  }
  if (pageItems.length > 0) {
    sections.push([h('div', { key: 'sec-page', className: 'sw-flt-drop-sec' }, '页面与分节'), ...pageItems])
  }

  if (sections.length === 0) return null
  const menuChildren: unknown[] = []
  sections.forEach((sec, idx) => {
    if (idx > 0) menuChildren.push(h('div', { key: 'sec-sep-' + String(idx), className: 'sw-flt-drop-sep' }))
    menuChildren.push(...sec)
  })
  const hasPage = pageItems.length > 0

  return h('div', {
    className: 'sw-docins-bar',
    style: { display: 'inline-flex', alignItems: 'center', gap: '6px' },
  },
    h(ToolbarDropdown, {
      key: 'doc-ins',
      open,
      onOpenChange: (v) => {
        setOpen(v)
        if (!v) setVarQuery('')
      },
      closeOnContentClick: false,
      menuStyle: { minWidth: hasFormVars ? '268px' : '168px' },
      label: [
        h('span', { key: 'ic-p', style: { display: 'inline-flex', alignItems: 'center' } }, toolbarIconSvg(['M8 3.2v9.6', 'M3.2 8h9.6'])),
        h('span', { key: 'lbl' }, '插入'),
        h('span', { key: 'ic-d', style: { display: 'inline-flex', alignItems: 'center' } }, toolbarIconSvg(['M4.2 6.2L8 10l3.8-3.8'], 12)),
      ],
      title: hasPage
        ? '插入内容块（段落、空行、表格、图片、表单变量、AI段落）或页面与分节（分页符、横向/纵向新页）'
        : '插入内容块（段落、小节标题、表格、图片）',
      btnClassName: btnCls,
      disabled,
    }, ...menuChildren),
  )
}

export interface RibbonPlaceholderBarProps {
  /** 可选：未聚焦时仍可用的全局操作（例如单节点编辑器的 + 插入 ▾） */
  extraActions?: unknown
  /** 可选：置灰区右侧轻提示文案 */
  hint?: string
  /** 可选：隐藏正文专有的 AI 润色 / 批注 / 更多选项占位（供封面与配套材料工作台使用） */
  hideDocActions?: boolean
}

/**
 * 顶部固定功能区未聚焦占位骨架（单行紧凑 4 区结构，与真实编辑工具条 1:1 像素级等高，避免画布上下跳动）。
 */
export function RibbonPlaceholderBar(props: RibbonPlaceholderBarProps): unknown {
  const caret = h('span', { className: 'sw-tb-selbtn-caret' }, toolbarIconSvg(['M4.2 6.2L8 10l3.8-3.8'], 11))
  return h('div', {
    className: 'sw-ribbon-bar is-placeholder',
    role: 'toolbar',
    'aria-label': '格式工具栏（未选中编辑块）',
  },
    // 第 1 区：样式与字体
    h('button', { type: 'button', className: 'sw-tb-selbtn sw-be-sel', disabled: true, style: { maxWidth: '78px' }, 'aria-label': '样式' },
      h('span', { className: 'sw-tb-selbtn-lbl' }, '正文'),
      caret,
    ),
    h('button', { type: 'button', className: 'sw-tb-selbtn sw-be-sel', disabled: true, style: { maxWidth: '90px' }, 'aria-label': '字体' },
      h('span', { className: 'sw-tb-selbtn-lbl' }, '跟随格式'),
      caret,
    ),
    h('button', { type: 'button', className: 'sw-tb-selbtn sw-be-sel', disabled: true, style: { minWidth: '48px' }, 'aria-label': '字号' },
      h('span', { className: 'sw-tb-selbtn-lbl' }, '默认'),
      caret,
    ),
    h('span', { className: 'sw-be-sep' }),
    // 第 2 区：字形、对齐、段落间距、格式刷与清除格式
    h('button', { type: 'button', className: 'sw-be-btn', disabled: true, style: { fontWeight: 700 }, 'aria-label': '加粗' }, 'B'),
    h('button', { type: 'button', className: 'sw-be-btn', disabled: true, style: { fontStyle: 'italic' }, 'aria-label': '斜体' }, 'I'),
    h('button', { type: 'button', className: 'sw-be-btn', disabled: true, style: { textDecoration: 'underline' }, 'aria-label': '下划线' }, 'U'),
    h('button', { type: 'button', className: 'sw-be-btn', disabled: true, style: { textDecoration: 'line-through' }, 'aria-label': '删除线' }, 'S'),
    h('button', { type: 'button', className: 'sw-be-btn sw-flt-colorbtn', disabled: true, 'aria-label': '字体颜色' },
      h('span', { className: 'sw-flt-color-glyph' },
        h('span', { className: 'sw-flt-color-a' }, 'A'),
        h('span', { className: 'sw-flt-color-bar is-default' }),
      ),
    ),
    h('span', { className: 'sw-be-sep' }),
    h('button', { type: 'button', className: 'sw-be-btn sw-tb-iconbtn', disabled: true, 'aria-label': '左对齐' }, toolbarAlignIconSvg('left', 14)),
    h('button', { type: 'button', className: 'sw-be-btn sw-tb-iconbtn', disabled: true, 'aria-label': '居中对齐' }, toolbarAlignIconSvg('center', 14)),
    h('button', { type: 'button', className: 'sw-be-btn sw-tb-iconbtn', disabled: true, 'aria-label': '右对齐' }, toolbarAlignIconSvg('right', 14)),
    h('button', { type: 'button', className: 'sw-be-btn sw-tb-iconbtn', disabled: true, 'aria-label': '两端对齐' }, toolbarAlignIconSvg('justify', 14)),
    h('button', { type: 'button', className: 'sw-be-btn sw-para-layout-btn', disabled: true, 'aria-label': '段落缩进与行距' },
      toolbarParaLayoutIconSvg(14),
      h('span', { className: 'sw-tb-selbtn-caret' }, toolbarIconSvg(['M4.2 6.2L8 10l3.8-3.8'], 10)),
    ),
    h('button', { type: 'button', className: 'sw-be-btn sw-fp-btn', disabled: true },
      h('span', { className: 'sw-fp-ic' }, toolbarIconSvg(['M3 2.5h9v3.8H3z', 'M12 4.4h1.3c.6 0 1 .4 1 1v1.2c0 .6-.4 1-1 1H8.4c-.5 0-.9.4-.9.9v1.5', 'M6.3 10h2.4v3.8H6.3z'], 13)),
      h('span', { className: 'sw-fp-lbl' }, '格式刷'),
    ),
    h('button', { type: 'button', className: 'sw-be-btn sw-tb-iconbtn', disabled: true, 'aria-label': '清除格式' }, toolbarClearFormatIconSvg(14)),
    // 第 3 区：创作与插入
    props.extraActions != null || props.hideDocActions !== true ? h('span', { className: 'sw-be-sep' }) : null,
    props.extraActions ?? null,
    props.hideDocActions === true
      ? null
      : [
        h('button', { key: 'ph-ai', type: 'button', className: 'sw-be-btn pri sw-be-polish-btn', disabled: true },
          toolbarSparkleIconSvg(14),
          h('span', null, 'AI 润色'),
        ),
        h('button', { key: 'ph-cmt', type: 'button', className: 'sw-be-btn sw-tb-cmt-btn', disabled: true },
          toolbarCommentIconSvg(14),
          h('span', null, '批注'),
        ),
      ],
    // 第 4 区：统一更多菜单
    h('span', { className: 'sw-be-sep' }),
    h('button', { key: 'ph-more', type: 'button', className: 'sw-be-btn sw-be-more-btn sw-tb-iconbtn', disabled: true, 'aria-label': '更多操作' },
      toolbarMoreDotsIconSvg(14),
    ),
    h('span', { className: 'sw-ribbon-hint' }, props.hint ?? '点击下方正文或表格开始编辑'),
  )
}

export interface HeaderFieldInsertMenuProps {
  formFields?: ReadonlyArray<FormVarMenuField>
  label?: string
  title?: string
  btnClassName?: string
  disabled?: boolean
  onInsert: (token: string) => void
}

/**
 * 页眉「插入字段」自定义纯白可滚动分组下拉（与封面/配套材料编辑器统一复用 renderFormVarMenuItems），
 * 供 FormatLibraryModal 与 AssemblePreviewModal 就地页眉编辑共用。
 */
export function HeaderFieldInsertMenu(props: HeaderFieldInsertMenuProps): unknown {
  const [open, setOpen] = useState(false)
  const [menuPos, setMenuPos] = useState<{ left: number; top: number; minWidth: number } | null>(null)
  const [query, setQuery] = useState('')
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({})
  const btnRef = useRef<HTMLButtonElement | null>(null)
  const menuRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (!open) return
    const syncPos = (): void => {
      const btn = btnRef.current
      if (btn == null) return
      const r = btn.getBoundingClientRect()
      const minW = Math.max(240, Math.round(r.width))
      const maxLeft = Math.max(8, (typeof window !== 'undefined' ? window.innerWidth : 1024) - minW - 12)
      const left = Math.max(8, Math.min(Math.round(r.left), maxLeft))
      const top = Math.min(Math.round(r.bottom) + 4, Math.max(12, (typeof window !== 'undefined' ? window.innerHeight : 768) - 260))
      setMenuPos({ left, top, minWidth: minW })
    }
    syncPos()
    const onDown = (e: MouseEvent): void => {
      const t = e.target as Node | null
      if (t != null && (btnRef.current?.contains(t) || menuRef.current?.contains(t))) return
      setOpen(false)
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onDown, true)
    document.addEventListener('keydown', onKey, true)
    window.addEventListener('resize', syncPos)
    window.addEventListener('scroll', syncPos, true)
    return () => {
      document.removeEventListener('mousedown', onDown, true)
      document.removeEventListener('keydown', onKey, true)
      window.removeEventListener('resize', syncPos)
      window.removeEventListener('scroll', syncPos, true)
    }
  }, [open])

  const fields = props.formFields ?? []
  const onDownPrevent = (e: { preventDefault(): void }): void => e.preventDefault()

  return h('span', { className: 'sw-tb-selwrap' },
    h('button', {
      ref: btnRef,
      type: 'button',
      className: 'sw-tb-selbtn ' + (props.btnClassName ?? 'sw-mini') + (open ? ' on' : ''),
      disabled: props.disabled === true,
      title: props.title ?? '插入表单变量字段',
      'aria-haspopup': 'listbox',
      'aria-expanded': open,
      onMouseDown: onDownPrevent,
      onClick: () => {
        setQuery('')
        setOpen((v) => !v)
      },
    },
      h('span', { className: 'sw-tb-selbtn-lbl' }, props.label ?? '插入字段'),
      h('span', { className: 'sw-tb-selbtn-caret' }, toolbarIconSvg(['M4.2 6.2L8 10l3.8-3.8'], 11)),
    ),
    open && menuPos != null
      ? renderInBodyPortal(
        h('div', {
          ref: menuRef,
          className: 'sw-flt-dropmenu sw-tb-selmenu',
          role: 'listbox',
          'aria-label': '插入页眉字段',
          style: {
            position: 'fixed',
            left: String(menuPos.left) + 'px',
            top: String(menuPos.top) + 'px',
            minWidth: String(menuPos.minWidth) + 'px',
            maxWidth: '340px',
            maxHeight: '320px',
            overflowY: 'auto',
            zIndex: 10040,
          },
        },
          ...renderFormVarMenuItems({
            fields,
            query,
            onQueryChange: setQuery,
            collapsedGroups: collapsed,
            onToggleGroup: (g) => setCollapsed((p) => ({ ...p, [g]: p[g] !== true })),
            onSelectField: (f) => {
              props.onInsert('{{' + f.key + '}}')
              setOpen(false)
            },
            showEmptyHint: true,
          }),
        ),
      )
      : null,
  )
}

/* ================================ 9. 全局唯一文字与图片格式控件生成器（Prompt 484） ================================ */

const preventUnifiedBlur = (e: { preventDefault(): void }): void => {
  e.preventDefault()
}

export interface UnifiedTextFormatControlsOptions {
  blockType?: {
    value: string
    options: readonly ToolbarSelectOption[]
    title?: string
    maxWidth?: string
    menuMinWidth?: number
    onChange: (nextType: string) => void
  }
  font?: {
    value: string
    defaultLabel?: string
    options?: readonly string[]
    title?: string
    maxWidth?: string
    menuMinWidth?: number
    onChange: (nextFont: string | undefined) => void
  }
  fontSize?: {
    value?: number
    defaultSizePt: number
    options?: ReadonlyArray<FontSizeOption>
    defaultLabel?: string
    compact?: boolean
    title?: string
    onChange: (nextSize: number | undefined) => void
  }
  inline: {
    boldActive?: boolean
    italicActive?: boolean
    underlineActive?: boolean
    strikeActive?: boolean
    onToggleBold: () => void
    onToggleItalic: () => void
    onToggleUnderline: () => void
    onToggleStrike: () => void
    boldTitle?: string
    italicTitle?: string
    underlineTitle?: string
    strikeTitle?: string
    color?: string
    colorTitle?: string
    onBeforeOpenColor?: () => void
    onSelectColor: (hex: string) => void
    onClearColor: () => void
  }
  formatPainter?: {
    onSample: () => FormatPainterSample | null
    toast?: (msg: string) => void
    compact?: boolean
  }
  align?: {
    value?: 'left' | 'center' | 'right' | 'justify' | 'both'
    toggleOff?: boolean
    justifyValue?: 'justify' | 'both'
    onChange: (nextAlign: 'left' | 'center' | 'right' | 'justify' | 'both' | undefined) => void
  }
  firstLineIndent?: {
    value?: number
    defaultChars: number
    onChange: (nextIndent: number | undefined) => void
  }
  lineSpacing?: {
    value?: number
    onChange: (nextLineSpacing: number | undefined) => void
  }
  clearFormat?: {
    disabled?: boolean
    title?: string
    onClick: () => void
  }
  insertSlot?: unknown
  polish?: {
    disabled?: boolean
    title?: string
    onPrepareSelection?: () => void
    onClick: (btnEl: HTMLElement | null) => void
  }
  extraSlots?: readonly unknown[]
  /** 正文编辑器等自定义 `⋯` 触发器（传入后由调用方自管更多菜单；否则由本生成器内置统一 `⋯` 下拉收拢删除线/清除格式/结构微调/删除） */
  moreSlot?: unknown
  /** 内置 `⋯` 更多菜单中「块结构微调」分组的扩展项（如封面软换行、上下插空行、上下移块） */
  moreMenuItems?: readonly unknown[]
  onDelete?: () => void
  btnClassName?: string
  selectClassName?: string
}

/**
 * 全站唯一文字格式工具栏生成器（4 区清爽单行结构，正文与封面/配套材料文字块共用）：
 *  - 第 1 区（样式与字体）：`块类型 ▾`、`字体 ▾`、`A- 字号 ▾ A+`
 *  - 第 2 区（字形、对齐与间距）：`B I U S A` | `左/中/右/齐 SVG`、`缩进/行距浮层 SVG`、`格式刷`、`清除格式 SVG`
 *  - 第 3 区（创作与插入）：`+ 插入 ▾`、`单色星芒 AI 润色`、`[批注 / AI段落配置]`
 *  - 第 4 区（纯块级更多菜单）：`⋯`（仅承载块结构微调与删除此块）
 */
export function renderUnifiedTextFormatControls(opts: UnifiedTextFormatControlsOptions): unknown[] {
  const btnCls = opts.btnClassName ?? 'sw-be-btn'
  const selCls = opts.selectClassName ?? 'sw-be-sel'
  const nodes: unknown[] = []

  // ---- 第 1 区：样式与字体 ----
  if (opts.blockType != null) {
    nodes.push(h(ToolbarSelect, {
      key: 'utb-type',
      btnClassName: selCls,
      style: { maxWidth: opts.blockType.maxWidth ?? '78px' },
      ariaLabel: '块类型',
      title: opts.blockType.title ?? '切换块类型（正文 / 标题 1–9 / 图注 / 表注）',
      value: opts.blockType.value,
      menuMinWidth: opts.blockType.menuMinWidth ?? 124,
      options: opts.blockType.options,
      onChange: opts.blockType.onChange,
    }))
  }

  if (opts.font != null) {
    const f = opts.font
    const fontOpts = f.options != null && f.options.length > 0 ? f.options : WORD_ALL_FONT_OPTIONS
    const curVal = f.value ?? ''
    const hasCustom = curVal !== '' && !fontOpts.includes(curVal)
    nodes.push(h(ToolbarSelect, {
      key: 'fmt-font',
      btnClassName: selCls,
      style: { maxWidth: f.maxWidth ?? '90px' },
      ariaLabel: '字体',
      title: f.title ?? '选择字体（默认跟随格式库）',
      value: curVal,
      menuMinWidth: f.menuMinWidth ?? 160,
      options: [
        { value: '', label: f.defaultLabel ?? '跟随格式' },
        ...(hasCustom ? [{ value: curVal, label: curVal }] : []),
        ...fontOpts.map((fn) => ({ value: fn, label: fn })),
      ],
      onChange: (v) => {
        const t = v.trim()
        f.onChange(t !== '' ? t : undefined)
      },
    }))
  }

  if (opts.fontSize != null) {
    const fs = opts.fontSize
    nodes.push(h(FontSizeSelect, {
      key: 'fmt-size',
      value: fs.value,
      defaultSizePt: fs.defaultSizePt,
      options: fs.options,
      defaultLabel: fs.defaultLabel,
      compact: fs.compact,
      title: fs.title ?? '选择字号（Ctrl+[ / Ctrl+] 步进）',
      onChange: fs.onChange,
    }))
  }

  if (nodes.length > 0) {
    nodes.push(h('span', { key: 'fmt-sep-inline', className: 'sw-be-sep' }))
  }

  // ---- 第 2 区：字形、对齐、合并段落间距浮层与格式刷 ----
  const inl = opts.inline
  nodes.push(
    h('button', {
      key: 'fmt-bold',
      type: 'button',
      className: btnCls + (inl.boldActive === true ? ' on' : ''),
      title: inl.boldTitle ?? (inl.boldActive === true ? '取消加粗 (Ctrl+B)' : '加粗 (Ctrl+B)'),
      'aria-label': '加粗',
      'aria-pressed': inl.boldActive === true,
      style: { fontWeight: 700 },
      onMouseDown: preventUnifiedBlur,
      onClick: inl.onToggleBold,
    }, 'B'),
    h('button', {
      key: 'fmt-italic',
      type: 'button',
      className: btnCls + (inl.italicActive === true ? ' on' : ''),
      title: inl.italicTitle ?? (inl.italicActive === true ? '取消斜体 (Ctrl+I)' : '斜体 (Ctrl+I)'),
      'aria-label': '斜体',
      'aria-pressed': inl.italicActive === true,
      style: { fontStyle: 'italic' },
      onMouseDown: preventUnifiedBlur,
      onClick: inl.onToggleItalic,
    }, 'I'),
    h('button', {
      key: 'fmt-underline',
      type: 'button',
      className: btnCls + (inl.underlineActive === true ? ' on' : ''),
      title: inl.underlineTitle ?? (inl.underlineActive === true ? '取消下划线 (Ctrl+U)' : '下划线 (Ctrl+U)'),
      'aria-label': '下划线',
      'aria-pressed': inl.underlineActive === true,
      style: { textDecoration: 'underline' },
      onMouseDown: preventUnifiedBlur,
      onClick: inl.onToggleUnderline,
    }, 'U'),
    h('button', {
      key: 'fmt-strike',
      type: 'button',
      className: btnCls + (inl.strikeActive === true ? ' on' : ''),
      title: inl.strikeTitle ?? (inl.strikeActive === true ? '取消删除线' : '删除线'),
      'aria-label': '删除线',
      'aria-pressed': inl.strikeActive === true,
      style: { textDecoration: 'line-through' },
      onMouseDown: preventUnifiedBlur,
      onClick: inl.onToggleStrike,
    }, 'S'),
    h(FontColorPickerButton, {
      key: 'fmt-color',
      color: inl.color,
      btnClassName: btnCls,
      title: inl.colorTitle ?? '设置字体颜色',
      onBeforeOpen: inl.onBeforeOpenColor,
      onSelectColor: inl.onSelectColor,
      onClearColor: inl.onClearColor,
    }),
  )

  const hasParaControls = opts.align != null || opts.firstLineIndent != null || opts.lineSpacing != null || opts.formatPainter != null || opts.clearFormat != null
  if (hasParaControls) {
    nodes.push(h('span', { key: 'fmt-sep-al', className: 'sw-be-sep' }))
  }

  if (opts.align != null) {
    const al = opts.align
    const jVal = al.justifyValue ?? 'justify'
    const alignItems: Array<{ value: 'left' | 'center' | 'right' | 'justify' | 'both'; icon: 'left' | 'center' | 'right' | 'justify'; title: string }> = [
      { value: 'left', icon: 'left', title: '左对齐' },
      { value: 'center', icon: 'center', title: '居中对齐' },
      { value: 'right', icon: 'right', title: '右对齐' },
      { value: jVal, icon: 'justify', title: '两端对齐' },
    ]
    for (const item of alignItems) {
      const isOn = al.value === item.value || (item.value === jVal && (al.value === 'justify' || al.value === 'both'))
      nodes.push(h('button', {
        key: 'fmt-align-' + item.value,
        type: 'button',
        className: btnCls + ' sw-tb-iconbtn' + (isOn ? ' on' : ''),
        title: isOn && al.toggleOff === true ? item.title + '（再次点击恢复默认）' : item.title,
        'aria-label': item.title,
        'aria-pressed': isOn,
        onMouseDown: preventUnifiedBlur,
        onClick: () => al.onChange(isOn && al.toggleOff === true ? undefined : item.value),
      }, toolbarAlignIconSvg(item.icon, 14)))
    }
  }

  if (opts.firstLineIndent != null || opts.lineSpacing != null) {
    nodes.push(h(ParagraphLayoutPopover, {
      key: 'fmt-para-layout',
      firstLineIndent: opts.firstLineIndent,
      lineSpacing: opts.lineSpacing,
      btnClassName: btnCls,
    }))
  }

  if (opts.formatPainter != null) {
    nodes.push(h(FormatPainterButton, {
      key: 'fmt-painter',
      btnClassName: btnCls,
      compact: opts.formatPainter.compact === true,
      expectedKind: 'text-block',
      toast: opts.formatPainter.toast,
      onSample: opts.formatPainter.onSample,
    }))
  }

  if (opts.clearFormat != null) {
    nodes.push(h('button', {
      key: 'fmt-clear',
      type: 'button',
      className: btnCls + ' sw-tb-iconbtn',
      disabled: opts.clearFormat.disabled === true,
      title: opts.clearFormat.title ?? '清除格式 (Ctrl+\\)',
      'aria-label': '清除格式',
      onMouseDown: preventUnifiedBlur,
      onClick: opts.clearFormat.onClick,
    }, toolbarClearFormatIconSvg(14)))
  }

  // ---- 第 3 区：创作与插入 ----
  const validExtraSlots = opts.extraSlots != null ? opts.extraSlots.filter((x) => x != null) : []
  const hasZone3 = opts.insertSlot != null || opts.polish != null || validExtraSlots.length > 0
  if (hasZone3) {
    nodes.push(h('span', { key: 'fmt-sep-act', className: 'sw-be-sep' }))
  }

  if (opts.insertSlot != null) {
    nodes.push(opts.insertSlot)
  }

  if (opts.polish != null) {
    const pol = opts.polish
    nodes.push(h('button', {
      key: 'bar-polish',
      type: 'button',
      className: btnCls + ' pri sw-be-polish-btn',
      disabled: pol.disabled === true,
      title: pol.title ?? 'AI 润色当前文字或选区',
      onMouseDown: (e: { preventDefault(): void }) => {
        e.preventDefault()
        pol.onPrepareSelection?.()
      },
      onTouchStart: () => {
        pol.onPrepareSelection?.()
      },
      onPointerDown: (e: { preventDefault(): void }) => {
        pol.onPrepareSelection?.()
        e.preventDefault()
      },
      onClick: (e: { stopPropagation(): void; currentTarget?: EventTarget | null }) => {
        e.stopPropagation()
        pol.onClick((e.currentTarget as HTMLElement | null) ?? null)
      },
    },
      toolbarSparkleIconSvg(14),
      h('span', null, 'AI 润色'),
    ))
  }

  for (const s of validExtraSlots) {
    nodes.push(s)
  }

  // ---- 第 4 区：纯块级 `⋯` 更多菜单 ----
  let moreNode: unknown = null
  if (opts.moreSlot != null) {
    moreNode = opts.moreSlot
  } else {
    const extraMore = (opts.moreMenuItems ?? []).filter((x) => x != null)
    const menuRows: unknown[] = [...extraMore]
    if (opts.onDelete != null) {
      if (menuRows.length > 0) {
        menuRows.push(h('div', { key: 'more-sep-del', className: 'sw-flt-drop-sep', role: 'separator' }))
      }
      menuRows.push(h('button', {
        key: 'utb-del',
        type: 'button',
        role: 'menuitem',
        className: 'sw-tb-selopt danger',
        onMouseDown: preventUnifiedBlur,
        onClick: opts.onDelete,
      },
        h('span', { className: 'sw-tb-selopt-chk', 'aria-hidden': 'true' }, ''),
        h('span', { className: 'sw-tb-selopt-main' }, '删除此块'),
      ))
    }
    if (menuRows.length > 0) {
      moreNode = h(ToolbarDropdown, {
        key: 'utb-more',
        btnClassName: btnCls + ' sw-tb-iconbtn',
        alignRight: true,
        ariaLabel: '更多块操作',
        title: '更多块操作',
        menuStyle: { minWidth: '180px' },
        label: toolbarMoreDotsIconSvg(14),
      }, ...menuRows)
    }
  }

  if (moreNode != null) {
    nodes.push(h('span', { key: 'fmt-sep-more', className: 'sw-be-sep' }), moreNode)
  }

  return nodes
}

export interface UnifiedImageFormatControlsOptions {
  width: {
    value?: number
    defaultDisplayCm?: number
    maxCm?: number
    presets?: readonly number[]
    onChange: (nextWidth: number | undefined) => void
  }
  align: {
    value?: 'left' | 'center' | 'right'
    onChange: (nextAlign: 'left' | 'center' | 'right') => void
  }
  caption?: {
    hasCaption: boolean
    onClick: () => void
  }
  rotate: {
    value?: 0 | 90 | 180 | 270
    onChange: (nextRotate: 0 | 90 | 180 | 270) => void
  }
  replace?: {
    busy?: boolean
    title?: string
    onClick: () => void
  }
  onEditSvg?: () => void
  download?: {
    label?: string
    title?: string
    onClick: () => void
  }
  onBackfill?: () => void
  preview?: {
    title?: string
    onClick: () => void
  }
  insertSlot?: unknown
  moreSlot?: unknown
  onDelete?: () => void
}

/**
 * 全站唯一图片格式工具栏生成器（正文/知识库图片与封面/配套材料图片共用）：
 * `宽(cm) + [4cm | 8cm | 14cm | 默认] | 左 中 右 | 添加图注/编辑图注 | ↺ 左旋 | ↻ 右旋 | [角度复位] | 替换图 | [编辑 SVG] | [回填] | [大图] | [+ 插入 ▾] | [更多选项] | 删除 | 完成`
 */
export function renderUnifiedImageFormatControls(opts: UnifiedImageFormatControlsOptions): unknown[] {
  const maxCm = opts.width.maxCm ?? 24
  const presets = opts.width.presets ?? [4, 8, 14]
  const curW = opts.width.value
  const curAlign = opts.align.value ?? 'center'
  const curRot = (opts.rotate.value ?? 0) as 0 | 90 | 180 | 270
  const nodes: unknown[] = [
    h('span', { key: 'img-lbl', className: 'sw-cov-edlbl' }, '宽(cm)'),
    h('input', {
      key: 'img-w',
      type: 'number',
      min: 0.5,
      max: maxCm,
      step: 0.5,
      className: 'sw-cov-ednum',
      placeholder: '默认',
      value: curW != null ? String(curW) : (opts.width.defaultDisplayCm != null ? String(opts.width.defaultDisplayCm) : ''),
      title: '设置图片宽度（厘米），清空或点「默认」恢复跟随格式库',
      onChange: (e: { target: { value: string } }) => {
        const raw = e.target.value.trim()
        if (raw === '') {
          opts.width.onChange(undefined)
          return
        }
        const n = Number(raw)
        if (Number.isFinite(n) && n >= 0.5) {
          opts.width.onChange(Math.min(maxCm, Math.round(n * 10) / 10))
        }
      },
    }),
    ...presets.map((w) => h('button', {
      key: 'img-w-' + String(w),
      type: 'button',
      className: 'sw-be-btn' + (curW === w ? ' on' : ''),
      onMouseDown: preventUnifiedBlur,
      onClick: () => opts.width.onChange(w),
    }, String(w) + 'cm')),
    h('button', {
      key: 'img-w-default',
      type: 'button',
      className: 'sw-be-btn' + (curW == null ? ' on' : ''),
      title: '恢复默认宽度（跟随格式库）',
      onMouseDown: preventUnifiedBlur,
      onClick: () => opts.width.onChange(undefined),
    }, '默认'),
    h('span', { key: 'img-sep-al', className: 'sw-be-sep' }),
    ...([
      { align: 'left' as const, label: '左', title: '图片左对齐' },
      { align: 'center' as const, label: '中', title: '图片居中对齐' },
      { align: 'right' as const, label: '右', title: '图片右对齐' },
    ]).map((a) => h('button', {
      key: 'img-al-' + a.align,
      type: 'button',
      className: 'sw-be-btn' + (curAlign === a.align ? ' on' : ''),
      title: a.title,
      onMouseDown: preventUnifiedBlur,
      onClick: () => opts.align.onChange(a.align),
    }, a.label)),
  ]

  if (opts.caption != null) {
    nodes.push(
      h('span', { key: 'img-sep-cap', className: 'sw-be-sep' }),
      h('button', {
        key: 'img-figcap',
        type: 'button',
        className: 'sw-be-btn' + (opts.caption.hasCaption ? ' on' : ''),
        title: opts.caption.hasCaption ? '定位并编辑当前图片关联的图注' : '在当前图片正下方插入标准图注',
        onMouseDown: preventUnifiedBlur,
        onClick: opts.caption.onClick,
      }, opts.caption.hasCaption ? '编辑图注' : '添加图注'),
    )
  }

  nodes.push(
    h('span', { key: 'img-sep-rot', className: 'sw-be-sep' }),
    h('button', {
      key: 'img-rot-l',
      type: 'button',
      className: 'sw-be-btn',
      title: '逆时针旋转 90°',
      onMouseDown: preventUnifiedBlur,
      onClick: () => opts.rotate.onChange((((curRot + 270) % 360) as 0 | 90 | 180 | 270)),
    }, '↺ 左旋'),
    h('button', {
      key: 'img-rot-r',
      type: 'button',
      className: 'sw-be-btn',
      title: '顺时针旋转 90°',
      onMouseDown: preventUnifiedBlur,
      onClick: () => opts.rotate.onChange((((curRot + 90) % 360) as 0 | 90 | 180 | 270)),
    }, '↻ 右旋'),
  )

  if (curRot !== 0) {
    nodes.push(h('button', {
      key: 'img-rot-reset',
      type: 'button',
      className: 'sw-be-btn on',
      title: '点击复位 0°',
      onMouseDown: preventUnifiedBlur,
      onClick: () => opts.rotate.onChange(0),
    }, String(curRot) + '°'))
  }

  if (opts.replace != null || opts.onEditSvg != null || opts.download != null || opts.onBackfill != null || opts.preview != null) {
    nodes.push(h('span', { key: 'img-sep-media', className: 'sw-be-sep' }))
  }

  if (opts.replace != null) {
    nodes.push(h('button', {
      key: 'img-replace',
      type: 'button',
      className: 'sw-be-btn pri',
      disabled: opts.replace.busy === true,
      title: opts.replace.title ?? '从本地选择新图片替换当前图片',
      onMouseDown: preventUnifiedBlur,
      onClick: opts.replace.onClick,
    }, opts.replace.busy === true ? '上传中…' : '替换图'))
  }

  if (opts.onEditSvg != null) {
    nodes.push(h('button', {
      key: 'img-edit-svg',
      type: 'button',
      className: 'sw-be-btn pri',
      onMouseDown: preventUnifiedBlur,
      onClick: opts.onEditSvg,
    }, '编辑 SVG'))
  }

  if (opts.download != null) {
    nodes.push(h('button', {
      key: 'img-download',
      type: 'button',
      className: 'sw-be-btn',
      title: opts.download.title ?? '下载图片到本地',
      onMouseDown: preventUnifiedBlur,
      onClick: opts.download.onClick,
    }, opts.download.label ?? '下载'))
  }

  if (opts.onBackfill != null) {
    nodes.push(h('button', {
      key: 'img-backfill',
      type: 'button',
      className: 'sw-be-btn',
      onMouseDown: preventUnifiedBlur,
      onClick: opts.onBackfill,
    }, '回填'))
  }

  if (opts.preview != null) {
    nodes.push(h('button', {
      key: 'img-preview',
      type: 'button',
      className: 'sw-be-btn',
      title: opts.preview.title ?? '查看大图',
      onMouseDown: preventUnifiedBlur,
      onClick: opts.preview.onClick,
    }, '大图'))
  }

  if (opts.insertSlot != null) {
    nodes.push(
      h('span', { key: 'img-sep-ins', className: 'sw-be-sep' }),
      opts.insertSlot,
    )
  }

  if (opts.moreSlot != null) {
    nodes.push(
      h('span', { key: 'img-sep-more', className: 'sw-be-sep' }),
      opts.moreSlot,
    )
  }

  if (opts.onDelete != null) {
    nodes.push(
      h('span', { key: 'img-sep-del', className: 'sw-be-sep' }),
      h('button', {
        key: 'img-del',
        type: 'button',
        className: 'sw-be-btn danger',
        onMouseDown: preventUnifiedBlur,
        onClick: opts.onDelete,
      }, '删除'),
    )
  }

  return nodes
}
