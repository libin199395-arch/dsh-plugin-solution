/**
 * 项目工作台单行顶栏「更多 ▾」聚合菜单模块（Prompt 596）：
 * 将低频编辑工具、资料库与视图/同步设置统一收拢至 Portal 分组下拉菜单，
 * 并在触发按钮上自动聚合未处理修订、知识库更新与云同步状态提醒。
 */
import { createElement as h, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { cloudIconSvg } from './cloudsync-modal.js'
import { shortcutKeyOf } from './editor-shortcuts.js'
import type { SwThemeMode, SwThemePref } from './index-theme-host.js'

export interface TopbarMoreIndicatorInput {
  revisionOpenCount: number
  kbRevisedCount: number
  cloudConnected: boolean
  cloudSyncing: boolean
  cloudTone: string
  cloudPendingCount: number
  cloudConflictCount: number
}

export interface TopbarMoreIndicator {
  showDot: boolean
  tone: 'none' | 'warn' | 'info' | 'ok'
  badgeCount: number
  summaryTooltip: string
}

export interface TopbarMenuAnchorRect {
  left: number
  right: number
  top: number
  bottom: number
  width?: number
  height?: number
}

export interface TopbarMenuViewport {
  width: number
  height: number
}

export interface TopbarMenuSize {
  width: number
  height?: number
}

export interface TopbarMenuPos {
  left: number
  top: number
  maxHeight: number
}

/**
 * 纯函数：聚合未处理意见修订、知识库修订提醒与云同步状态，生成「更多 ▾」按钮红点/角标与摘要提示。
 */
export function summarizeTopbarMoreIndicator(input: TopbarMoreIndicatorInput): TopbarMoreIndicator {
  const rev = Math.max(0, Math.floor(Number(input.revisionOpenCount) || 0))
  const kb = Math.max(0, Math.floor(Number(input.kbRevisedCount) || 0))
  const conflict = Math.max(0, Math.floor(Number(input.cloudConflictCount) || 0))
  const pending = Math.max(0, Math.floor(Number(input.cloudPendingCount) || 0))
  const warnCount = rev + kb + conflict

  if (warnCount > 0) {
    const parts: string[] = []
    if (rev > 0) parts.push('意见修订 ' + String(rev) + ' 项未处理')
    if (kb > 0) parts.push('知识库 ' + String(kb) + ' 处修订')
    if (conflict > 0) parts.push('云同步 ' + String(conflict) + ' 项冲突')
    return {
      showDot: true,
      tone: 'warn',
      badgeCount: warnCount,
      summaryTooltip: '更多功能 · ' + parts.join(' · '),
    }
  }

  if (input.cloudSyncing || pending > 0) {
    return {
      showDot: true,
      tone: 'info',
      badgeCount: 0,
      summaryTooltip: input.cloudSyncing
        ? '更多功能 · 云同步正在同步中'
        : '更多功能 · 云同步有 ' + String(pending) + ' 项待同步',
    }
  }

  return {
    showDot: false,
    tone: 'none',
    badgeCount: 0,
    summaryTooltip: '更多项目工具与视图设置',
  }
}

/**
 * 纯函数：根据触发按钮屏幕位置、视口尺寸与菜单尺寸计算 Portal 下拉菜单安全坐标。
 */
export function computeTopbarMenuPos(
  anchorRect: TopbarMenuAnchorRect,
  viewport: TopbarMenuViewport,
  menuSize: TopbarMenuSize,
): TopbarMenuPos {
  const vw = Math.max(240, Math.round(Number.isFinite(viewport.width) ? viewport.width : 1280))
  const vh = Math.max(240, Math.round(Number.isFinite(viewport.height) ? viewport.height : 800))
  const margin = 10
  const width = Math.min(Math.max(220, Math.round(menuSize.width || 272)), vw - margin * 2)
  const rawLeft = Math.round(anchorRect.right - width)
  const left = Math.max(margin, Math.min(rawLeft, vw - margin - width))

  const gap = 6
  const belowTop = Math.round(anchorRect.bottom + gap)
  const availBelow = vh - belowTop - margin
  const availAbove = Math.round(anchorRect.top - gap) - margin
  const estHeight = Math.max(160, Math.round(menuSize.height ?? 420))

  if (availBelow >= Math.min(estHeight, 220) || availBelow >= availAbove) {
    const top = Math.max(margin, Math.min(belowTop, vh - margin - 160))
    const maxHeight = Math.max(160, vh - top - margin)
    return { left, top, maxHeight }
  }

  const maxHeight = Math.max(160, Math.min(estHeight, Math.max(160, availAbove)))
  const top = Math.max(margin, Math.round(anchorRect.top - gap - maxHeight))
  return { left, top, maxHeight }
}

export interface WorkTopbarMoreMenuProps {
  busyAny: boolean
  revisionOpenCount: number
  kbRevisedCount: number
  canSwapPane: boolean
  paneSwapped: boolean
  themePref?: SwThemePref
  themeMode?: SwThemeMode
  onChangeThemePref?: (next: SwThemePref) => void
  cloudConnected: boolean
  cloudSyncing: boolean
  cloudTone: string
  cloudDotCls: string
  cloudPendingCount: number
  cloudConflictCount: number
  cloudButtonTitle: string
  onSearch: () => void
  onReplace: () => void
  onOpenRevision: () => void
  onOpenBatch: () => void
  onOpenVersions: () => void
  onOpenKb: () => void
  onOpenOriginals: () => void
  onTogglePaneSwap: () => void
  onOpenCloud: () => void
  onOpenDeliverables?: () => void
}

const MENU_WIDTH = 276

function readViewport(): TopbarMenuViewport {
  if (typeof window === 'undefined') return { width: 1280, height: 800 }
  return {
    width: window.innerWidth || 1280,
    height: window.innerHeight || 800,
  }
}

function menuIcon(paths: string[]): unknown {
  return h('svg', {
    className: 'sw-h1-more-ico',
    width: 15,
    height: 15,
    viewBox: '0 0 16 16',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.65,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    'aria-hidden': 'true',
  }, ...paths.map((d, i) => h('path', { key: i, d })))
}

/**
 * 项目工作台顶栏「更多 ▾」触发按钮与 Portal 分组下拉菜单。
 */
export function WorkTopbarMoreMenu(props: WorkTopbarMoreMenuProps): unknown {
  const [open, setOpen] = useState(false)
  const [pos, setPos] = useState<TopbarMenuPos>({ left: 12, top: 54, maxHeight: 520 })
  const btnRef = useRef<HTMLButtonElement | null>(null)
  const popRef = useRef<HTMLDivElement | null>(null)

  const indicator = summarizeTopbarMoreIndicator({
    revisionOpenCount: props.revisionOpenCount,
    kbRevisedCount: props.kbRevisedCount,
    cloudConnected: props.cloudConnected,
    cloudSyncing: props.cloudSyncing,
    cloudTone: props.cloudTone,
    cloudPendingCount: props.cloudPendingCount,
    cloudConflictCount: props.cloudConflictCount,
  })

  const measureAndPlace = (): void => {
    const vp = readViewport()
    const el = btnRef.current
    const rect: TopbarMenuAnchorRect = el != null && typeof el.getBoundingClientRect === 'function'
      ? (() => {
        const r = el.getBoundingClientRect()
        return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height }
      })()
      : { left: vp.width - 140, right: vp.width - 70, top: 8, bottom: 42, width: 70, height: 34 }
    setPos(computeTopbarMenuPos(rect, vp, { width: MENU_WIDTH, height: 440 }))
  }

  useEffect(() => {
    if (!open || typeof document === 'undefined' || typeof window === 'undefined') return
    const onPointerDown = (e: Event): void => {
      const target = e.target as globalThis.Node | null
      if (target != null) {
        if (popRef.current?.contains(target)) return
        if (btnRef.current?.contains(target)) return
      }
      setOpen(false)
    }
    const onKeyDown = (e: KeyboardEvent): void => {
      if (shortcutKeyOf(e) !== 'escape') return
      e.preventDefault()
      e.stopPropagation()
      setOpen(false)
    }
    const onResize = (): void => measureAndPlace()
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('resize', onResize)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('resize', onResize)
    }
  }, [open])

  const toggleOpen = (): void => {
    setOpen((prev) => {
      const next = !prev
      if (next) measureAndPlace()
      return next
    })
  }

  const runAndClose = (fn: () => void): void => {
    setOpen(false)
    fn()
  }

  const cloudStatusLabel = props.cloudSyncing
    ? '同步中…'
    : props.cloudConflictCount > 0
      ? '有冲突'
      : props.cloudTone === 'err'
        ? '同步异常'
        : props.cloudConnected
          ? '已连接'
          : '未连接'

  const themePref: SwThemePref = props.themePref ?? 'auto'

  const menuEl = open
    ? h('div', {
      ref: popRef,
      className: 'sw-h1-more-pop',
      role: 'menu',
      'aria-label': '更多项目工具与视图设置',
      style: {
        left: String(pos.left) + 'px',
        top: String(pos.top) + 'px',
        width: String(MENU_WIDTH) + 'px',
        maxHeight: String(pos.maxHeight) + 'px',
      },
      onClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
    },
      // 分组 1 · 编辑与内容
      h('div', { className: 'sw-h1-more-sec' }, '编辑与内容'),
      h('button', {
        type: 'button',
        role: 'menuitem',
        className: 'sw-h1-more-item',
        onClick: () => runAndClose(props.onSearch),
      },
        menuIcon(['M7 12a5 5 0 1 1 0-10 5 5 0 0 1 0 10z', 'M14 14l-3.2-3.2']),
        h('span', { className: 'sw-h1-more-item-lbl' }, '查找'),
        h('span', { className: 'sw-h1-more-kbd' }, 'Ctrl+F'),
      ),
      h('button', {
        type: 'button',
        role: 'menuitem',
        className: 'sw-h1-more-item',
        onClick: () => runAndClose(props.onReplace),
      },
        menuIcon(['M3 6h9.2', 'M9.8 3.6L12.2 6 9.8 8.4', 'M13 10.2H3.8', 'M6.2 7.8L3.8 10.2 6.2 12.6']),
        h('span', { className: 'sw-h1-more-item-lbl' }, '替换'),
        h('span', { className: 'sw-h1-more-kbd' }, 'Ctrl+H'),
      ),
      h('button', {
        type: 'button',
        role: 'menuitem',
        className: 'sw-h1-more-item',
        title: '意见修订中心：导入评审修改意见 → AI 拆解映射 → 口径拍板 → 按依赖顺序定向修订 → 红线对比验收',
        onClick: () => runAndClose(props.onOpenRevision),
      },
        menuIcon(['M2.5 3.5h11v7.5H6.5L3.5 13.5V11H2.5z', 'M5.5 6.5h5', 'M5.5 8.8h3.2']),
        h('span', { className: 'sw-h1-more-item-lbl' }, '意见修订'),
        props.revisionOpenCount > 0
          ? h('span', { className: 'sw-rev-btn-badge' }, String(props.revisionOpenCount))
          : null,
      ),
      h('button', {
        type: 'button',
        role: 'menuitem',
        className: 'sw-h1-more-item',
        disabled: props.busyAny,
        title: '批处理：批量确认待确认的节 / 重新生成依赖发生变化的节 / 勾选已生成的节重新生成（含已确认的）',
        onClick: () => runAndClose(props.onOpenBatch),
      },
        menuIcon(['M2.5 4.5h11', 'M2.5 8h11', 'M2.5 11.5h7', 'M11.5 10.5l1.5 1.5 2-2.5']),
        h('span', { className: 'sw-h1-more-item-lbl' }, '批处理'),
      ),
      h('button', {
        type: 'button',
        role: 'menuitem',
        className: 'sw-h1-more-item',
        title: '版本管理：节点版本链（对比/回滚）与合稿版本（整册快照/重出/整册回退）',
        onClick: () => runAndClose(props.onOpenVersions),
      },
        menuIcon(['M8 3.5v4.5l3 1.8', 'M3.2 8a4.8 4.8 0 1 0 1.2-3.2', 'M3.2 2.8v2.2h2.2']),
        h('span', { className: 'sw-h1-more-item-lbl' }, '版本管理'),
      ),

      h('div', { className: 'sw-h1-more-sep', role: 'separator' }),

      // 分组 2 · 资料与沉淀
      h('div', { className: 'sw-h1-more-sec' }, '资料与沉淀'),
      h('button', {
        type: 'button',
        role: 'menuitem',
        className: 'sw-h1-more-item',
        title: '知识库：绑定本项目基准知识（自动前置 KV 缓存）、查看章节引用修订差异或打开全局知识库',
        onClick: () => runAndClose(props.onOpenKb),
      },
        menuIcon(['M3.5 2.5h9v11h-9z', 'M5.8 5.5h4.5', 'M5.8 8h4.5', 'M5.8 10.5h3']),
        h('span', { className: 'sw-h1-more-item-lbl' }, '知识库'),
        props.kbRevisedCount > 0
          ? h('span', { className: 'sw-h1-kb-dot', title: `有 ${String(props.kbRevisedCount)} 处关联知识条目已修订` }, String(props.kbRevisedCount))
          : null,
      ),
      h('button', {
        type: 'button',
        role: 'menuitem',
        className: 'sw-h1-more-item',
        title: '文件管理：随时查阅、下载、上传跨项目文件或一键转入全局知识库',
        onClick: () => runAndClose(props.onOpenOriginals),
      },
        menuIcon(['M3.5 2.5h6l3 3v8h-9z', 'M9 2.5v3.5h3.5', 'M5.5 9h5']),
        h('span', { className: 'sw-h1-more-item-lbl' }, '文件管理'),
      ),
      props.onOpenDeliverables != null
        ? h('button', {
          type: 'button',
          role: 'menuitem',
          className: 'sw-h1-more-item sw-h1-more-deliv-fallback',
          title: '配套材料管理（独立出稿节点：导入 Word / 可视化编辑 / AI段落 + 一键导出 Word / PDF）',
          onClick: () => runAndClose(props.onOpenDeliverables!),
        },
          menuIcon(['M3 3h7l3 3v7H3z', 'M10 3v3h3', 'M5.5 8.5h5', 'M5.5 10.8h3.5']),
          h('span', { className: 'sw-h1-more-item-lbl' }, '配套材料'),
        )
        : null,

      h('div', { className: 'sw-h1-more-sep', role: 'separator' }),

      // 分组 3 · 视图与同步
      h('div', { className: 'sw-h1-more-sec' }, '视图与同步'),
      props.canSwapPane
        ? h('button', {
          type: 'button',
          role: 'menuitem',
          className: 'sw-h1-more-item',
          title: props.paneSwapped ? '当前：左目录丨右详情（点击切换为左详情丨右目录）' : '当前：左详情丨右目录（点击切换为左目录丨右详情）',
          onClick: () => runAndClose(props.onTogglePaneSwap),
        },
          menuIcon(['M2.5 5.2h11', 'M10.5 2.4l3 2.8-3 2.8', 'M13.5 10.8h-11', 'M5.5 8l-3 2.8 3 2.8']),
          h('span', { className: 'sw-h1-more-item-lbl' }, '切换布局'),
          h('span', { className: 'sw-h1-more-hint' }, props.paneSwapped ? '左目录丨右详情' : '左详情丨右目录'),
        )
        : null,
      props.onChangeThemePref != null
        ? h('div', { className: 'sw-h1-more-theme-row' },
          menuIcon(['M8 3.2v1.2M8 11.6v1.2M3.2 8h1.2M11.6 8h1.2M4.6 4.6l.9.9M10.5 10.5l.9.9M11.4 4.6l-.9.9M5.5 10.5l-.9.9', 'M8 5.6a2.4 2.4 0 1 0 0 4.8 2.4 2.4 0 0 0 0-4.8z']),
          h('span', { className: 'sw-h1-more-item-lbl' }, '外观主题'),
          h('div', { className: 'sw-h1-more-theme-seg', role: 'group', 'aria-label': '外观主题' },
            ...([
              { key: 'auto' as const, label: '跟随' },
              { key: 'light' as const, label: '浅色' },
              { key: 'dark' as const, label: '深色' },
            ]).map((opt) => h('button', {
              key: opt.key,
              type: 'button',
              className: 'sw-h1-more-theme-opt' + (themePref === opt.key ? ' on' : ''),
              'aria-pressed': themePref === opt.key,
              onClick: () => props.onChangeThemePref?.(opt.key),
            }, opt.label)),
          ),
        )
        : null,
      h('button', {
        type: 'button',
        role: 'menuitem',
        className: 'sw-h1-more-item',
        title: props.cloudButtonTitle,
        onClick: () => runAndClose(props.onOpenCloud),
      },
        h('span', { className: 'sw-h1-cloud-ic', 'aria-hidden': 'true' },
          cloudIconSvg(15, 'sw-h1-more-ico'),
          props.cloudConnected ? h('span', { className: props.cloudDotCls }) : null,
        ),
        h('span', { className: 'sw-h1-more-item-lbl' }, '云同步'),
        h('span', {
          className: 'sw-h1-more-hint' + (props.cloudConflictCount > 0 || props.cloudTone === 'err' ? ' is-warn' : (props.cloudSyncing ? ' is-info' : '')),
        }, cloudStatusLabel),
      ),
    )
    : null

  return h('div', { className: 'sw-h1-more-wrap' },
    h('button', {
      ref: btnRef,
      type: 'button',
      className: 'sw-btn sw-h1-tool sw-h1-more-btn' + (open ? ' on' : ''),
      'aria-haspopup': 'menu',
      'aria-expanded': open,
      'aria-label': '更多',
      title: indicator.summaryTooltip,
      onClick: toggleOpen,
    },
      menuIcon(['M3 4.5h10', 'M3 8h10', 'M3 11.5h10']),
      h('span', { className: 'sw-h1-more-lbl' }, '更多'),
      indicator.badgeCount > 0
        ? h('span', { className: 'sw-h1-more-badge' }, String(indicator.badgeCount))
        : (indicator.showDot
          ? h('span', { className: 'sw-h1-more-dot is-' + indicator.tone, 'aria-hidden': 'true' })
          : null),
    ),
    menuEl != null
      ? (typeof document !== 'undefined' && document.body != null
        ? createPortal(menuEl as unknown as Parameters<typeof createPortal>[0], document.body)
        : menuEl)
      : null,
  )
}
