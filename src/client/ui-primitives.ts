/**
 * 全站高频原子 UI 小组件库（零第三方依赖，纯语义 CSS 变量 `.sw-uip-*` 驱动，亮暗双色与三套浅色调色板自动协调）：
 *  - `UiButton`：无硬框柔底次钮（soft）、蓝底主钮（primary）、柔和危险钮（danger）与透明微钮（ghost）；
 *  - `UiSegmented`：无硬框柔和凹槽 + 浮起激活块分段切换（支持 `sm`/`md`、`block` 与 `tablist`/`group` 语义）；
 *  - `UiFilterPills`：无硬框柔和筛选胶囊条（支持可选计数、`muted` 弱化态与 `scrollable` 内嵌 `HScrollBar` 自动融底渐隐）；
 *  - `UiBadge`：6 色半透明无硬框语义徽标（neutral / blue / green / amber / red / purple，支持只读或可点）；
 *  - `UiSectionCard`：浮起表面配置卡片（暗 `#353538` / 亮 `#ffffff` + `10px` 圆角 + `var(--sw-hairline)` 细边）；
 *  - `UiCheckRow`：亮暗自适应表单勾选行（`topDivider` 走 `var(--sw-hairline)`，零内联硬编码浅色）；
 *  - `UiEmptyState`：居中柔和空态占位（支持标题、描述、动作插槽与紧凑态）。
 */
import { createElement as h } from 'react'
import { HScrollBar } from './ui-shared-base.js'

export type UiButtonVariant = 'soft' | 'primary' | 'danger' | 'ghost'
export type UiButtonSize = 'sm' | 'md'

export interface UiButtonProps {
  variant?: UiButtonVariant
  size?: UiButtonSize
  active?: boolean
  disabled?: boolean
  title?: string
  ariaLabel?: string
  ariaHasPopup?: string
  ariaExpanded?: boolean
  className?: string
  onClick?: (e: unknown) => void
  children?: unknown
}

export function UiButton(props: UiButtonProps): unknown {
  const variant: UiButtonVariant = props.variant ?? 'soft'
  const size: UiButtonSize = props.size ?? 'md'
  const disabled = props.disabled === true
  const cls = 'sw-uip-btn is-' + variant + ' is-' + size
    + (props.active === true ? ' on' : '')
    + (props.className != null && props.className !== '' ? ' ' + props.className : '')

  return h('button', {
    type: 'button',
    className: cls,
    disabled,
    title: props.title,
    'aria-label': props.ariaLabel,
    'aria-haspopup': props.ariaHasPopup,
    'aria-expanded': props.ariaExpanded,
    'aria-pressed': props.active !== undefined && props.ariaExpanded === undefined ? props.active : undefined,
    onClick: (e: unknown) => {
      if (disabled) return
      props.onClick?.(e)
    },
  }, props.children)
}

export interface UiSegmentedOption<T extends string = string> {
  value: T
  label: string
  title?: string
  disabled?: boolean
}

export interface UiSegmentedProps<T extends string = string> {
  value: T
  options: ReadonlyArray<UiSegmentedOption<T>>
  onChange: (next: T) => void
  size?: 'sm' | 'md'
  block?: boolean
  role?: 'tablist' | 'group'
  ariaLabel: string
  className?: string
}

export function UiSegmented<T extends string>(props: UiSegmentedProps<T>): unknown {
  const size = props.size ?? 'md'
  const role = props.role ?? 'tablist'
  const cls = 'sw-uip-seg is-' + size
    + (props.block === true ? ' is-block' : '')
    + (props.className != null && props.className !== '' ? ' ' + props.className : '')

  return h('div', {
    className: cls,
    role,
    'aria-label': props.ariaLabel,
    'data-sw-no-swipe-back': '1',
  },
    ...props.options.map((opt) => {
      const active = opt.value === props.value
      const disabled = opt.disabled === true
      return h('button', {
        key: 'seg-' + opt.value,
        type: 'button',
        role: role === 'tablist' ? 'tab' : undefined,
        'aria-selected': role === 'tablist' ? active : undefined,
        'aria-pressed': role === 'group' ? active : undefined,
        disabled,
        title: opt.title,
        className: 'sw-uip-seg-btn' + (active ? ' on' : ''),
        onClick: () => {
          if (disabled) return
          props.onChange(opt.value)
        },
      }, opt.label)
    }),
  )
}

export interface UiFilterPillOption<T extends string = string> {
  value: T
  label: string
  count?: number
  title?: string
  tone?: 'default' | 'muted'
}

export interface UiFilterPillsProps<T extends string = string> {
  value: T
  options: ReadonlyArray<UiFilterPillOption<T>>
  onChange: (next: T) => void
  scrollable?: boolean
  fadeBg?: string
  ariaLabel: string
  className?: string
}

export function UiFilterPills<T extends string>(props: UiFilterPillsProps<T>): unknown {
  const pillNodes = props.options.map((opt) => {
    const active = opt.value === props.value
    const cls = 'sw-uip-pill'
      + (active ? ' on' : '')
      + (opt.tone === 'muted' ? ' is-muted' : '')
    return h('button', {
      key: 'pill-' + opt.value,
      type: 'button',
      role: 'tab',
      'aria-selected': active,
      title: opt.title ?? opt.label,
      className: cls,
      onClick: () => props.onChange(opt.value),
    },
      h('span', {
        className: 'sw-uip-pill-lbl sw-mq-wrap is-inline sw-pill-mq',
        'data-sw-mq-auto': '1',
      }, h('span', { className: 'sw-mq-inner' }, opt.label)),
      opt.count !== undefined
        ? h('span', { className: 'sw-uip-pill-cnt' }, String(opt.count))
        : null,
    )
  })

  if (props.scrollable === true) {
    return h(HScrollBar, {
      className: 'sw-uip-pills-hs' + (props.className != null && props.className !== '' ? ' ' + props.className : ''),
      innerClassName: 'sw-uip-pills-in',
      size: 'none',
      fadeBg: props.fadeBg ?? 'var(--sw-split-side, var(--sw-card))',
      role: 'tablist',
      'aria-label': props.ariaLabel,
    }, ...pillNodes)
  }

  return h('div', {
    className: 'sw-uip-pills' + (props.className != null && props.className !== '' ? ' ' + props.className : ''),
    role: 'tablist',
    'aria-label': props.ariaLabel,
    'data-sw-no-swipe-back': '1',
  }, ...pillNodes)
}

export type UiBadgeTone = 'neutral' | 'blue' | 'green' | 'amber' | 'red' | 'purple'
export type UiBadgeSize = 'xs' | 'sm'

export interface UiBadgeProps {
  tone?: UiBadgeTone
  size?: UiBadgeSize
  title?: string
  className?: string
  /** 为 true 时豁免 6 字槽位上限，完整静态展示系统说明性长徽标（默认 false） */
  noCap?: boolean
  onClick?: () => void
  children?: unknown
}

export function UiBadge(props: UiBadgeProps): unknown {
  const tone: UiBadgeTone = props.tone ?? 'neutral'
  const size: UiBadgeSize = props.size ?? 'sm'
  const clickable = props.onClick != null
  const cls = 'sw-uip-badge is-' + tone + ' is-' + size
    + (clickable ? ' is-clickable' : '')
    + (props.className != null && props.className !== '' ? ' ' + props.className : '')
  const isStringChild = typeof props.children === 'string'
  const resolvedTitle = props.title ?? (isStringChild ? props.children as string : undefined)
  const content = isStringChild && props.noCap !== true
    ? h('span', {
      className: 'sw-mq-wrap is-inline sw-pill-mq',
      'data-sw-mq-auto': '1',
    }, h('span', { className: 'sw-mq-inner' }, props.children))
    : props.children

  if (clickable) {
    return h('button', {
      type: 'button',
      className: cls,
      title: resolvedTitle,
      onClick: props.onClick,
    }, content)
  }

  return h('span', {
    className: cls,
    title: resolvedTitle,
  }, content)
}

export interface UiSectionCardProps {
  title: unknown
  titleRight?: unknown
  subtitle?: unknown
  className?: string
  bodyClassName?: string
  children?: unknown
}

export function UiSectionCard(props: UiSectionCardProps): unknown {
  return h('section', {
    className: 'sw-uip-card' + (props.className != null && props.className !== '' ? ' ' + props.className : ''),
  },
    h('div', { className: 'sw-uip-card-h' },
      h('div', { className: 'sw-uip-card-hl' },
        h('div', { className: 'sw-uip-card-t' }, props.title),
        props.subtitle != null && props.subtitle !== ''
          ? h('div', { className: 'sw-uip-card-sub' }, props.subtitle)
          : null,
      ),
      props.titleRight != null
        ? h('div', { className: 'sw-uip-card-hr' }, props.titleRight)
        : null,
    ),
    h('div', {
      className: 'sw-uip-card-b' + (props.bodyClassName != null && props.bodyClassName !== '' ? ' ' + props.bodyClassName : ''),
    }, props.children),
  )
}

export interface UiCheckRowProps {
  checked: boolean
  onChange: (checked: boolean) => void
  label: string
  description?: string
  disabled?: boolean
  topDivider?: boolean
  className?: string
}

export function UiCheckRow(props: UiCheckRowProps): unknown {
  const disabled = props.disabled === true
  const cls = 'sw-uip-chkrow'
    + (props.topDivider === true ? ' has-topdiv' : '')
    + (disabled ? ' is-disabled' : '')
    + (props.className != null && props.className !== '' ? ' ' + props.className : '')

  return h('label', { className: cls },
    h('input', {
      type: 'checkbox',
      className: 'sw-uip-chkrow-in',
      checked: props.checked,
      disabled,
      onChange: (e: { target: { checked: boolean } }) => {
        if (disabled) return
        props.onChange(Boolean(e.target.checked))
      },
    }),
    h('span', { className: 'sw-uip-chkrow-txt' },
      h('span', { className: 'sw-uip-chkrow-lbl' }, props.label),
      props.description != null && props.description !== ''
        ? h('span', { className: 'sw-uip-chkrow-desc' }, props.description)
        : null,
    ),
  )
}

export interface UiEmptyStateProps {
  title: string
  description?: string
  action?: unknown
  compact?: boolean
  className?: string
}

export function UiEmptyState(props: UiEmptyStateProps): unknown {
  const cls = 'sw-uip-empty'
    + (props.compact === true ? ' is-compact' : '')
    + (props.className != null && props.className !== '' ? ' ' + props.className : '')

  return h('div', { className: cls },
    h('div', { className: 'sw-uip-empty-t' }, props.title),
    props.description != null && props.description !== ''
      ? h('div', { className: 'sw-uip-empty-d' }, props.description)
      : null,
    props.action != null
      ? h('div', { className: 'sw-uip-empty-act' }, props.action)
      : null,
  )
}
