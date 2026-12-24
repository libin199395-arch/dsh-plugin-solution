/**
 * 首页顶栏分组下拉导航（桌面/平板端）与手机端首行常驻快捷栏 / 全量网格菜单。
 *
 * - 桌面与平板端（> 768px）：
 *   - 3 颗高频直达（场景管理 / 节点管理 / 知识库）；
 *   - 2 颗分组下拉菜单（模板与资产：封面/格式/配套材料/原件/技能；系统与运维：迁移交接/AI 账单/插件配置）；
 *   - 右侧状态区常驻「云同步 + 外观切换」；
 *   - 浮层定位统一调用 `computeInfoHelpPopoverPos` + `getWorkspaceHorizontalBounds()`，左/右侧并排打开工作台助手时绝不裁切或侵入。
 * - 手机端（<= 768px）：
 *   - 顶栏单行右侧常驻「云同步 + 外观切换 + 更多」，点击「更多」展开全量 11 项管理入口 3 列网格菜单。
 */
import { createElement as h, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { cloudIconSvg } from './cloudsync-modal.js'
import { ThemeModePicker, type ThemePref } from './ui-shared.js'
import { SW_IM_DOCK_CHANGE_EVENT, computeInfoHelpPopoverPos, getWorkspaceHorizontalBounds } from './ui-shared-base.js'
import {
  HOME_TOPBAR_DIRECT_IDS,
  HOME_TOPBAR_GROUPS,
  partitionHomeTopbarItems,
  type HomeTopbarGroupDef,
  type HomeTopbarGroupItemLike,
  type HomeTopbarPartition,
} from './home-topbar-groups.js'

export { HOME_TOPBAR_DIRECT_IDS, HOME_TOPBAR_GROUPS, partitionHomeTopbarItems, type HomeTopbarGroupDef, type HomeTopbarPartition }
export type HomeTopbarMoreItem = HomeTopbarGroupItemLike

export interface HomeTopbarGroupMenuProps {
  label: string
  title?: string
  iconPath: string
  items: ReadonlyArray<HomeTopbarMoreItem>
  open: boolean
  onToggle: () => void
  onClose: () => void
}

export interface HomeTopbarMoreMenuProps {
  items: ReadonlyArray<HomeTopbarMoreItem>
  /** 'mobile' 展示全量管理入口网格菜单；'tablet' 保留向后兼容列表菜单 */
  mode: 'tablet' | 'mobile'
  buttonClassName?: string
  wrapClassName?: string
}

function moreDotsIconSvg(): unknown {
  return h('svg', {
    width: 16,
    height: 16,
    viewBox: '0 0 16 16',
    fill: 'currentColor',
    'aria-hidden': true,
  },
    h('circle', { cx: 3.4, cy: 8, r: 1.35 }),
    h('circle', { cx: 8, cy: 8, r: 1.35 }),
    h('circle', { cx: 12.6, cy: 8, r: 1.35 }),
  )
}

function caretDownSvg(): unknown {
  return h('svg', {
    width: 11,
    height: 11,
    viewBox: '0 0 12 12',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.6,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    'aria-hidden': true,
  }, h('path', { d: 'M3 4.5 6 7.5 9 4.5' }))
}

export function itemIconSvg(pathD: string): unknown {
  return h('svg', {
    width: 16,
    height: 16,
    viewBox: '0 0 16 16',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.5,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    'aria-hidden': true,
  }, h('path', { d: pathD }))
}

/** 桌面/平板端首页顶栏受控分组下拉菜单（点击外部 / Esc 关闭，自动避让右侧停靠的工作台助手） */
export function HomeTopbarGroupMenu(props: HomeTopbarGroupMenuProps): unknown {
  const [pos, setPos] = useState<{ top: number; left?: number; right?: number } | null>(null)
  const wrapRef = useRef<HTMLSpanElement | null>(null)
  const btnRef = useRef<HTMLButtonElement | null>(null)
  const menuRef = useRef<HTMLDivElement | null>(null)
  const onCloseRef = useRef(props.onClose)
  onCloseRef.current = props.onClose

  useEffect(() => {
    if (!props.open) {
      setPos(null)
      return
    }
    if (typeof window === 'undefined' || typeof document === 'undefined') return
    const updatePos = (): void => {
      const btn = btnRef.current
      if (btn == null) return
      const rect = btn.getBoundingClientRect()
      if (rect.width === 0 && rect.height === 0) return
      const menu = menuRef.current
      const menuW = menu != null && menu.offsetWidth > 0 ? menu.offsetWidth : 196
      const menuH = menu != null && menu.offsetHeight > 0 ? menu.offsetHeight : (props.items.length * 38 + 16)
      const bounds = getWorkspaceHorizontalBounds(window.innerWidth)
      setPos(computeInfoHelpPopoverPos(rect, 'right', bounds.maxX, window.innerHeight, menuW, menuH, bounds.minX))
    }
    updatePos()
    const raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame(updatePos) : 0
    const onDown = (e: MouseEvent): void => {
      const t = e.target as globalThis.Node | null
      if (t != null && (wrapRef.current?.contains(t) || menuRef.current?.contains(t))) return
      onCloseRef.current()
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      onCloseRef.current()
    }
    window.addEventListener('resize', updatePos)
    window.addEventListener('scroll', updatePos, true)
    window.addEventListener(SW_IM_DOCK_CHANGE_EVENT, updatePos)
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey, true)
    return () => {
      if (raf !== 0 && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(raf)
      window.removeEventListener('resize', updatePos)
      window.removeEventListener('scroll', updatePos, true)
      window.removeEventListener(SW_IM_DOCK_CHANGE_EVENT, updatePos)
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey, true)
    }
  }, [props.open, props.items.length])

  const hasPortalTarget = typeof document !== 'undefined' && document.body != null
  const menuEl = props.open
    ? h('div', {
      ref: menuRef,
      className: 'sw-home-more-menu sw-home-grp-menu',
      role: 'menu',
      'aria-label': props.label,
      style: pos == null
        ? (hasPortalTarget ? { top: '-9999px', left: '-9999px', visibility: 'hidden', pointerEvents: 'none' } : undefined)
        : {
          top: String(pos.top) + 'px',
          ...(pos.left != null ? { left: String(pos.left) + 'px', right: 'auto' } : {}),
          ...(pos.right != null ? { right: String(pos.right) + 'px', left: 'auto' } : {}),
        },
      onClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
    },
      h('div', { className: 'sw-home-more-list' },
        ...props.items.map((it) => h('button', {
          key: it.id,
          type: 'button',
          role: 'menuitem',
          disabled: it.disabled === true,
          title: it.title,
          className: 'sw-home-more-item',
          onClick: () => {
            if (it.disabled === true) return
            props.onClose()
            it.onClick()
          },
        },
          h('span', { className: 'sw-home-ic sw-home-more-ic', 'aria-hidden': true }, itemIconSvg(it.iconPath)),
          h('span', { className: 'sw-home-more-lbl' }, it.label),
          it.badge != null && it.badge !== ''
            ? h('span', { className: 'sw-home-cnt sw-home-more-cnt' }, it.badge)
            : null,
        )),
      ),
    )
    : null

  return h('span', {
    ref: wrapRef,
    className: 'sw-home-grp-wrap' + (props.open ? ' is-open' : ''),
  },
    h('button', {
      ref: btnRef,
      type: 'button',
      className: 'sw-home-navbtn sw-home-grp-btn' + (props.open ? ' on' : ''),
      title: props.title ?? props.label,
      'aria-haspopup': 'menu',
      'aria-expanded': props.open,
      onClick: (e: { stopPropagation(): void }) => {
        e.stopPropagation()
        props.onToggle()
      },
    },
      h('span', { className: 'sw-home-ic', 'aria-hidden': true }, itemIconSvg(props.iconPath)),
      h('span', null, props.label),
      h('span', { className: 'sw-home-grp-caret', 'aria-hidden': true }, caretDownSvg()),
    ),
    menuEl != null ? (hasPortalTarget ? createPortal(menuEl, document.body) : menuEl) : null,
  )
}

export function HomeTopbarMoreMenu(props: HomeTopbarMoreMenuProps): unknown {
  const [open, setOpen] = useState(false)
  const [pos, setPos] = useState<{ top: number; left?: number; right?: number } | null>(null)
  const wrapRef = useRef<HTMLSpanElement | null>(null)
  const btnRef = useRef<HTMLButtonElement | null>(null)
  const menuRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (!open) {
      setPos(null)
      return
    }
    if (typeof window === 'undefined' || typeof document === 'undefined') return
    const updatePos = (): void => {
      const btn = btnRef.current
      if (btn == null) return
      const rect = btn.getBoundingClientRect()
      if (rect.width === 0 && rect.height === 0) return
      if (props.mode === 'mobile') {
        setPos({ top: Math.round(rect.bottom + 8), left: 10, right: 10 })
        return
      }
      const menu = menuRef.current
      const menuW = menu != null && menu.offsetWidth > 0 ? menu.offsetWidth : 196
      const menuH = menu != null && menu.offsetHeight > 0 ? menu.offsetHeight : 190
      const bounds = getWorkspaceHorizontalBounds(window.innerWidth)
      setPos(computeInfoHelpPopoverPos(rect, 'right', bounds.maxX, window.innerHeight, menuW, menuH, bounds.minX))
    }
    updatePos()
    const raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame(updatePos) : 0
    const onDown = (e: MouseEvent): void => {
      const t = e.target as globalThis.Node | null
      if (t != null && (wrapRef.current?.contains(t) || menuRef.current?.contains(t))) return
      setOpen(false)
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      setOpen(false)
    }
    window.addEventListener('resize', updatePos)
    window.addEventListener('scroll', updatePos, true)
    window.addEventListener(SW_IM_DOCK_CHANGE_EVENT, updatePos)
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey, true)
    return () => {
      if (raf !== 0 && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(raf)
      window.removeEventListener('resize', updatePos)
      window.removeEventListener('scroll', updatePos, true)
      window.removeEventListener(SW_IM_DOCK_CHANGE_EVENT, updatePos)
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey, true)
    }
  }, [open, props.mode])

  const isMobileGrid = props.mode === 'mobile'
  const hasPortalTarget = typeof document !== 'undefined' && document.body != null
  const menuEl = open
    ? h('div', {
      ref: menuRef,
      className: 'sw-home-more-menu' + (isMobileGrid ? ' is-mobile-grid' : ''),
      role: 'menu',
      'aria-label': isMobileGrid ? '全部管理入口' : '更多配置入口',
      style: pos == null
        ? (hasPortalTarget ? { top: '-9999px', left: '-9999px', visibility: 'hidden', pointerEvents: 'none' } : undefined)
        : (
          isMobileGrid
            ? { top: String(pos.top) + 'px', left: '10px', right: '10px' }
            : {
              top: String(pos.top) + 'px',
              ...(pos.left != null ? { left: String(pos.left) + 'px', right: 'auto' } : {}),
              ...(pos.right != null ? { right: String(pos.right) + 'px', left: 'auto' } : {}),
            }
        ),
      onClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
    },
      isMobileGrid
        ? h('div', { className: 'sw-home-more-hd' }, '全部管理入口')
        : null,
      h('div', { className: isMobileGrid ? 'sw-home-more-grid' : 'sw-home-more-list' },
        ...props.items.map((it) => h('button', {
          key: it.id,
          type: 'button',
          role: 'menuitem',
          disabled: it.disabled === true,
          title: it.title,
          className: isMobileGrid ? 'sw-home-more-grid-item' : 'sw-home-more-item',
          onClick: () => {
            if (it.disabled === true) return
            setOpen(false)
            it.onClick()
          },
        },
          h('span', { className: 'sw-home-ic sw-home-more-ic', 'aria-hidden': true }, itemIconSvg(it.iconPath)),
          h('span', { className: 'sw-home-more-lbl' }, it.label),
          it.badge != null && it.badge !== ''
            ? h('span', { className: 'sw-home-cnt sw-home-more-cnt' }, it.badge)
            : null,
        )),
      ),
    )
    : null

  return h('span', {
    ref: wrapRef,
    className: (props.wrapClassName ?? 'sw-home-more-wrap') + (open ? ' is-open' : ''),
  },
    h('button', {
      ref: btnRef,
      type: 'button',
      className: (props.buttonClassName ?? 'sw-home-navbtn sw-home-more-btn') + (open ? ' on' : ''),
      title: isMobileGrid ? '打开全部全局管理入口' : '更多全局配置入口',
      'aria-label': isMobileGrid ? '更多管理入口' : '更多配置',
      'aria-haspopup': 'menu',
      'aria-expanded': open,
      onClick: (e: { stopPropagation(): void }) => {
        e.stopPropagation()
        setOpen((v) => !v)
      },
    },
      h('span', { className: 'sw-home-ic', 'aria-hidden': true }, moreDotsIconSvg()),
      h('span', null, '更多'),
    ),
    menuEl != null ? (hasPortalTarget ? createPortal(menuEl, document.body) : menuEl) : null,
  )
}

export interface HomeTopbarMobileQuickProps {
  cloudConnected: boolean
  cloudSyncing: boolean
  cloudDotCls: string
  cloudTitle: string
  onOpenCloud: () => void
  themePref?: ThemePref
  themeMode?: 'light' | 'dark'
  hostDark?: boolean
  onChangeThemePref?: (next: ThemePref) => void
  items: ReadonlyArray<HomeTopbarMoreItem>
}

/** 手机端（<= 768px）单行顶栏右侧常驻快捷栏：云同步 + 外观主题 + 更多网格菜单（无重复第二行） */
export function HomeTopbarMobileQuick(props: HomeTopbarMobileQuickProps): unknown {
  return h('div', { className: 'sw-home-topbar-mobquick', 'aria-label': '快捷状态与更多入口' },
    h('button', {
      type: 'button',
      className: 'sw-home-mobqbtn sw-home-cloudbtn',
      title: props.cloudTitle,
      onClick: props.onOpenCloud,
    },
      h('span', { className: 'sw-home-ic sw-home-ic-wrap', 'aria-hidden': true },
        cloudIconSvg(16),
        props.cloudConnected ? h('span', { className: props.cloudDotCls }) : null,
      ),
      h('span', null, props.cloudSyncing ? '同步中…' : '云同步'),
    ),
    props.onChangeThemePref != null
      ? h(ThemeModePicker, {
        pref: props.themePref ?? 'auto',
        effectiveMode: props.themeMode ?? 'light',
        hostDark: props.hostDark,
        variant: 'home-nav',
        onChange: props.onChangeThemePref,
      })
      : null,
    h(HomeTopbarMoreMenu, {
      items: props.items,
      mode: 'mobile',
      wrapClassName: 'sw-home-mobmore-wrap',
      buttonClassName: 'sw-home-mobqbtn sw-home-more-btn',
    }),
  )
}
