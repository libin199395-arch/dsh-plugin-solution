/**
 * 全局唯一文档编辑外壳模块（Prompt 483）：
 *  - `UnifiedDocRibbon`：统一承载 4 档工具栏位置（top / bottom / follow / float）、水平拖滚槽、
 *    清爽自由悬浮格式卡与标准化右侧动作区（撤销 / 重做 / 未保存胶囊 / 放弃修改 / 保存修改 / 工具栏位置 ▾）；
 *  - `UnifiedPaperZoomBar` + `usePaperWheelZoom`：全局统一的 A4 纸面缩放控件与 Ctrl+滚轮缩放 Hook；
 *  - `a4PaperClassName`：为全站所有仿真纸页统一挂载唯一根类名 `.sw-a4-paper`。
 *
 * 供合稿全文预览、单节点编辑、封面管理/项目封面、配套材料工作台与知识库编辑器共同复用。
 */
import { createElement as h, useEffect, useRef, useState } from 'react'
import {
  FloatingFormatCard,
  RibbonScrollSlot,
  ToolbarLayoutSwitcher,
  resolveEffectiveToolbarMode,
  useEditorToolbarLayout,
  useFloatingRibbonDrag,
  type EditorToolbarMode,
} from './editor-format-painter.js'
import { shouldRenderToolbarLayoutSwitcher } from './editor-format-painter-core.js'
import { ToolbarSelect, type ToolbarSelectOption } from './unified-toolbar.js'

/* ================================ 1. 唯一 A4 白纸根类名辅助 ================================ */

export interface A4PaperClassOptions {
  landscape?: boolean
  paperSize?: 'A4' | 'A3'
  standaloneImage?: boolean
}

/**
 * 为任意仿真纸页统一输出包含唯一契约类 `.sw-a4-paper` 的类名串，
 * 同时保留宿主场景原有类名（如 `sw-ap-page` / `sw-be-sheet` / `sw-covpage` / `sw-docpreview-paper`）与纸张方向/幅面修饰符。
 */
export function a4PaperClassName(extra?: string, opts?: A4PaperClassOptions): string {
  const parts: string[] = ['sw-a4-paper']
  const extraTrim = (extra ?? '').trim()
  if (extraTrim !== '') {
    for (const tok of extraTrim.split(/\s+/)) {
      if (tok !== '' && !parts.includes(tok)) parts.push(tok)
    }
  }
  if (opts?.paperSize === 'A3' && !parts.includes('a3')) parts.push('a3')
  if (opts?.landscape === true && !parts.includes('landscape')) parts.push('landscape')
  if (opts?.standaloneImage === true && !parts.includes('standalone-img')) parts.push('standalone-img')
  return parts.join(' ')
}

/* ================================ 2. 全局统一纸面缩放控件与滚轮 Hook ================================ */

export const UNIFIED_PAPER_ZOOM_STEPS = [0.5, 0.65, 0.75, 0.85, 1, 1.15, 1.25, 1.5, 1.75] as const
export const UNIFIED_PAPER_ZOOM_MIN = 0.5
export const UNIFIED_PAPER_ZOOM_MAX = 1.75

export function clampPaperZoom(
  z: number,
  min = UNIFIED_PAPER_ZOOM_MIN,
  max = UNIFIED_PAPER_ZOOM_MAX,
): number {
  if (!Number.isFinite(z)) return 1
  return Math.max(min, Math.min(max, Math.round(z * 100) / 100))
}

export interface UnifiedPaperZoomBarProps {
  zoom: number
  onChangeZoom: (nextZoom: number) => void
  /** 是否处于「适合宽度」自适应态 */
  fitWidthActive?: boolean
  /** 选中「适合宽度」时的回调（传入后下拉首项展示「适合宽度」） */
  onFitWidth?: () => void
  fitWidthLabel?: string
  steps?: readonly number[]
  min?: number
  max?: number
  step?: number
  ariaLabel?: string
  selectAriaLabel?: string
  className?: string
}

/**
 * 与合稿全文预览完全同款的紧凑纸面缩放控件（`− | 缩放比例下拉（含“适合宽度”与 50%～175% 档位） | +`）。
 */
export function UnifiedPaperZoomBar(props: UnifiedPaperZoomBarProps): unknown {
  const steps = props.steps ?? UNIFIED_PAPER_ZOOM_STEPS
  const min = props.min ?? UNIFIED_PAPER_ZOOM_MIN
  const max = props.max ?? UNIFIED_PAPER_ZOOM_MAX
  const step = props.step ?? 0.1
  const nearest = steps.reduce((a, b) => (Math.abs(b - props.zoom) < Math.abs(a - props.zoom) ? b : a), steps[0] ?? 1)
  const selectVal = props.fitWidthActive === true && props.onFitWidth != null ? '__fit__' : String(nearest)
  const zoomOpts: ToolbarSelectOption[] = [
    ...(props.onFitWidth != null ? [{ value: '__fit__', label: props.fitWidthLabel ?? '适合宽度' }] : []),
    ...steps.map((z) => ({ value: String(z), label: String(Math.round(z * 100)) + '%' })),
  ]

  return h('div', {
    className: 'sw-ap-zoom' + (props.className != null && props.className !== '' ? ' ' + props.className : ''),
    role: 'group',
    'aria-label': props.ariaLabel ?? '纸面缩放控制',
  },
    h('button', {
      type: 'button',
      className: 'sw-ap-ghost sw-ap-iconbtn',
      title: '缩小（Ctrl+滚轮）',
      'aria-label': '缩小',
      onClick: () => props.onChangeZoom(clampPaperZoom(props.zoom - step, min, max)),
    }, '−'),
    h(ToolbarSelect, {
      btnClassName: 'sw-ap-zsel-bare',
      value: selectVal,
      options: zoomOpts,
      ariaLabel: props.selectAriaLabel ?? '缩放比例',
      menuMinWidth: 118,
      onChange: (val) => {
        if (val === '__fit__') {
          props.onFitWidth?.()
          return
        }
        props.onChangeZoom(clampPaperZoom(Number(val) || 1, min, max))
      },
    }),
    h('button', {
      type: 'button',
      className: 'sw-ap-ghost sw-ap-iconbtn',
      title: '放大（Ctrl+滚轮）',
      'aria-label': '放大',
      onClick: () => props.onChangeZoom(clampPaperZoom(props.zoom + step, min, max)),
    }, '+'),
  )
}

export interface UsePaperWheelZoomOptions {
  enabled?: boolean
  step?: number
  onZoomDelta: (delta: number) => void
  /** 附加重绑依赖（如 loading / editView 切换导致画布节点重新挂载时） */
  deps?: readonly unknown[]
}

/**
 * 画布容器 `Ctrl / Cmd + 鼠标滚轮` 平滑缩放 Hook。
 */
export function usePaperWheelZoom(
  containerRef: { current: HTMLElement | null },
  opts: UsePaperWheelZoomOptions,
): void {
  const onDeltaRef = useRef(opts.onZoomDelta)
  onDeltaRef.current = opts.onZoomDelta
  const enabled = opts.enabled !== false
  const step = opts.step ?? 0.1
  const extraDeps = opts.deps ?? []

  useEffect(() => {
    const el = containerRef.current
    if (!enabled || el == null) return
    const onWheel = (e: WheelEvent): void => {
      if (!e.ctrlKey && !e.metaKey) return
      e.preventDefault()
      onDeltaRef.current(e.deltaY < 0 ? step : -step)
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => {
      el.removeEventListener('wheel', onWheel)
    }
  }, [enabled, step, ...extraDeps])
}

/* ================================ 3. 全局唯一文档编辑功能区外壳 UnifiedDocRibbon ================================ */

export interface UnifiedDocRibbonActionSpec {
  label?: string
  icon?: unknown
  disabled?: boolean
  title?: string
  className?: string
  key?: string
  onClick: () => void
}

export interface UnifiedDocRibbonRenderContext {
  effectiveMode: EditorToolbarMode
  portalTarget: HTMLDivElement | null
  topRibbonEl: unknown
  bottomRibbonEl: unknown
  floatingCardEl: unknown
  switcherEl: unknown
  setMode: (mode: EditorToolbarMode) => void
  resetToTop: () => void
}

export interface UnifiedDocRibbonProps {
  /** 当前是否激活编辑功能区（默认 true；false 时自动隐藏功能区与浮窗且 portalTarget 为 null） */
  active?: boolean
  /** 窄屏移动端标记（自动将 float 降级为 top） */
  isMobile?: boolean
  /** 宿主视觉变体：'editor' -> .sw-ed-ribbon | 'preview' -> .sw-ap-ribbon | 'cover' -> .sw-covlib-ribbon */
  variant?: 'editor' | 'preview' | 'cover'
  /** 是否隐藏右侧固定动作区（如封面工作台在二级栏放撤销与位置切换，丝带本身仅放格式槽） */
  hideActionsBar?: boolean
  /** RibbonScrollSlot 的 slotVisible（默认 true） */
  slotVisible?: boolean
  /** slotVisible === false 时在固定丝带内展示的后备元素 */
  fallback?: unknown
  /** follow 模式下固定条左侧展示内容（默认「工具栏跟随当前编辑块悬浮」） */
  followFallback?: unknown
  /** float 模式下固定条左侧提示 */
  floatHint?: string
  /** FloatingFormatCard 在 slotVisible === false 时显示的扩展内容 */
  floatExtraContent?: unknown
  /** FloatingFormatCard 空闲态提示 */
  floatIdleHint?: string
  /** 右侧固定动作区前置插槽 */
  prefixActions?: unknown
  /** 撤销 / 重做 */
  canUndo?: boolean
  canRedo?: boolean
  undoDisabled?: boolean
  redoDisabled?: boolean
  onUndo?: () => void
  onRedo?: () => void
  /** 未保存状态胶囊（可选） */
  dirtyPill?: unknown
  /** 放弃修改按钮（可选） */
  discard?: UnifiedDocRibbonActionSpec | null
  /** 保存修改按钮（可选，Ctrl+S） */
  save?: UnifiedDocRibbonActionSpec | null
  /** 是否隐藏功能区内置的 ToolbarLayoutSwitcher（默认 false） */
  hideLayoutSwitcher?: boolean
  /** 纯网格表格等无块跟随语义的场景隐藏 follow 档（遇到 follow 自动回退 top，不覆盖用户正文偏好） */
  hideFollow?: boolean
  ariaLabel?: string
  slotAriaLabel?: string
  floatAriaLabel?: string
  /** Render Props（推荐通过 `render` 或 `children` prop 传入） */
  render?: (ctx: UnifiedDocRibbonRenderContext) => unknown
  children?: (ctx: UnifiedDocRibbonRenderContext) => unknown
}

const preventBlurMouseDown = (e: { preventDefault(): void }): void => {
  e.preventDefault()
}

/**
 * 全局唯一文档编辑功能区外壳：
 * 统一封装 4 档工具栏位置（top / bottom / follow / float）、横向滚动插槽 `RibbonScrollSlot`、
 * 自由拖动悬浮格式卡 `FloatingFormatCard` 与标准化右侧动作区，
 * 通过 Render Props 向宿主返回 `{ effectiveMode, portalTarget, topRibbonEl, bottomRibbonEl, floatingCardEl, switcherEl }`。
 */
export function UnifiedDocRibbon(props: UnifiedDocRibbonProps): unknown {
  const [ribbonSlotEl, setRibbonSlotEl] = useState<HTMLDivElement | null>(null)
  const floatCardRef = useRef<HTMLDivElement | null>(null)
  const toolbarLayout = useEditorToolbarLayout()
  const isMobile = props.isMobile === true
  const isActive = props.active !== false
  const hideFollow = props.hideFollow === true
  const effectiveMode: EditorToolbarMode = resolveEffectiveToolbarMode(toolbarLayout.layout.mode, isMobile, hideFollow)
  const showSwitcher = shouldRenderToolbarLayoutSwitcher(isMobile, hideFollow)
  const showFloatCard = isActive && effectiveMode === 'float'
  const floatDrag = useFloatingRibbonDrag(
    showFloatCard,
    toolbarLayout.layout.floatPos,
    toolbarLayout.setFloatPos,
    floatCardRef,
  )
  const portalTarget = isActive && effectiveMode !== 'follow' ? ribbonSlotEl : null

  const variant = props.variant ?? 'editor'
  const hideActionsBar = props.hideActionsBar === true || variant === 'cover'
  const slotVisible = props.slotVisible !== false

  const switcherEl = showSwitcher
    ? h(ToolbarLayoutSwitcher, {
      mode: effectiveMode,
      isMobile,
      hideFollow,
      onSelectMode: toolbarLayout.setMode,
    })
    : null

  const floatHintText = props.floatHint ?? '格式工具栏已自由悬浮（双击悬浮栏 ⋮⋮ 可吸回顶部）'

  const buildRibbonEl = (): unknown => {
    if (!isActive) return null
    if (hideActionsBar) {
      if (effectiveMode !== 'top' && effectiveMode !== 'bottom') return null
      const baseCls = variant === 'cover'
        ? 'sw-covlib-ribbon'
        : (variant === 'preview' ? 'sw-ap-ribbon' : 'sw-ed-ribbon')
      return h('div', {
        key: effectiveMode === 'bottom' ? 'unified-ribbon-bottom' : 'unified-ribbon-top',
        className: baseCls + (effectiveMode === 'bottom' ? ' is-bottom' : ''),
        role: 'region',
        'aria-label': props.ariaLabel ?? '格式工具栏',
      },
        h(RibbonScrollSlot, {
          slotRef: setRibbonSlotEl,
          slotClassName: variant === 'preview' ? 'sw-ap-ribbon-slot' : undefined,
          slotVisible,
          fallback: props.fallback,
          ariaLabel: props.slotAriaLabel ?? '格式按钮区',
        }),
      )
    }

    const baseCls = variant === 'preview' ? 'sw-ap-ribbon' : 'sw-ed-ribbon'
    const actsCls = variant === 'preview' ? 'sw-ap-ribbon-acts' : 'sw-ribbon-fixed-r'

    const leftPart = effectiveMode === 'top' || effectiveMode === 'bottom'
      ? (variant === 'preview'
        ? h(RibbonScrollSlot, {
          slotRef: setRibbonSlotEl,
          slotClassName: 'sw-ap-ribbon-slot',
          slotVisible,
          fallback: props.fallback,
          ariaLabel: props.slotAriaLabel ?? '直编格式按钮区',
        })
        : [
          h(RibbonScrollSlot, {
            key: 'rslot',
            slotRef: setRibbonSlotEl,
            slotVisible,
            fallback: props.fallback,
            ariaLabel: props.slotAriaLabel ?? '正文与表格格式按钮区',
          }),
          h('span', { key: 'rdiv', className: 'sw-ribbon-div' }),
        ])
      : (variant === 'preview'
        ? h('div', { className: 'sw-ap-ribbon-scroll' },
          effectiveMode === 'follow'
            ? (props.followFallback ?? h('span', { className: 'sw-ribbon-follow-hint' }, '工具栏跟随当前编辑块悬浮'))
            : h('span', { className: 'sw-ribbon-follow-hint' }, floatHintText),
        )
        : [
          effectiveMode === 'follow'
            ? (props.followFallback ?? h('span', { key: 'rfhint', className: 'sw-ribbon-follow-hint' }, '工具栏跟随当前编辑块悬浮'))
            : h('span', { key: 'rfhint', className: 'sw-ribbon-follow-hint' }, floatHintText),
          h('span', { key: 'rfgrow', className: 'sw-grow' }),
        ])

    return h('div', {
      key: effectiveMode === 'bottom' ? 'unified-ribbon-bottom' : 'unified-ribbon-top',
      className: baseCls
        + (effectiveMode === 'bottom' ? ' is-bottom' : '')
        + (effectiveMode === 'follow' ? ' is-follow' : '')
        + (effectiveMode === 'float' ? ' is-float' : ''),
      role: 'region',
      'aria-label': props.ariaLabel ?? '正文与表格格式工具栏',
    },
      leftPart,
      h('div', { className: actsCls },
        props.prefixActions ?? null,
        props.onUndo != null
          ? h('button', {
            key: 'ribbon-undo',
            type: 'button',
            className: 'sw-mini',
            disabled: props.undoDisabled === true || props.canUndo !== true,
            title: '撤销上一步编辑（Ctrl+Z）',
            onMouseDown: preventBlurMouseDown,
            onClick: props.onUndo,
          }, '↶ 撤销')
          : null,
        props.onRedo != null
          ? h('button', {
            key: 'ribbon-redo',
            type: 'button',
            className: 'sw-mini',
            disabled: props.redoDisabled === true || props.canRedo !== true,
            title: '重做（Ctrl+Y / Ctrl+Shift+Z）',
            onMouseDown: preventBlurMouseDown,
            onClick: props.onRedo,
          }, '↷ 重做')
          : null,
        props.dirtyPill ?? null,
        props.discard != null
          ? h('button', {
            key: props.discard.key ?? 'ribbon-discard',
            type: 'button',
            className: props.discard.className ?? 'sw-mini',
            disabled: props.discard.disabled === true,
            title: props.discard.title ?? '放弃未保存改动',
            onMouseDown: preventBlurMouseDown,
            onClick: props.discard.onClick,
          }, props.discard.icon ?? null, props.discard.label ?? '放弃修改')
          : null,
        props.save != null
          ? h('button', {
            key: props.save.key ?? 'ribbon-save',
            type: 'button',
            className: props.save.className ?? 'sw-btn pri',
            disabled: props.save.disabled === true,
            title: props.save.title ?? '保存修改（Ctrl+S）',
            onMouseDown: preventBlurMouseDown,
            onClick: props.save.onClick,
          }, props.save.icon ?? null, props.save.label ?? '保存修改')
          : null,
        props.hideLayoutSwitcher === true ? null : switcherEl,
      ),
    )
  }

  const ribbonEl = buildRibbonEl()
  const topRibbonEl = effectiveMode !== 'bottom' ? ribbonEl : null
  const bottomRibbonEl = effectiveMode === 'bottom' ? ribbonEl : null

  const floatingCardEl = h(FloatingFormatCard, {
    key: 'unified-float-card',
    visible: showFloatCard,
    cardRef: floatCardRef,
    pos: floatDrag.pos,
    dragging: floatDrag.dragging,
    onHandlePointerDown: floatDrag.onHandlePointerDown,
    onContainerPointerDown: floatDrag.onContainerPointerDown,
    onDoubleClickHandle: toolbarLayout.resetToTop,
    slotRef: setRibbonSlotEl,
    slotVisible,
    extraContent: !slotVisible ? props.floatExtraContent : null,
    idleHint: props.floatIdleHint ?? '点击段落或表格开始编辑',
    ariaLabel: props.floatAriaLabel ?? '自由悬浮格式工具栏',
  })

  const renderFn = props.render ?? props.children
  if (typeof renderFn !== 'function') return null
  return renderFn({
    effectiveMode,
    portalTarget,
    topRibbonEl,
    bottomRibbonEl,
    floatingCardEl,
    switcherEl,
    setMode: toolbarLayout.setMode,
    resetToTop: toolbarLayout.resetToTop,
  })
}
