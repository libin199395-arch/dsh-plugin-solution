/**
 * 全局共享格式刷状态 Store、Hook 与按钮组件（零循环依赖叶子 UI 模块）。
 * 由 `unified-toolbar.ts` 直接调用，并经 `editor-format-painter.ts` 统一对外再导出。
 */
import { createElement as h, useEffect, useRef, useState } from 'react'
import {
  consumeFormatPainter,
  INITIAL_FORMAT_PAINTER_STATE,
  startFormatPainter,
  stopFormatPainter,
  toggleFormatPainterClick,
  type FormatPainterSample,
  type FormatPainterState,
} from './editor-format-painter-core.js'

let sharedPainterState: FormatPainterState = INITIAL_FORMAT_PAINTER_STATE
const painterListeners = new Set<(next: FormatPainterState) => void>()

export function getFormatPainterState(): FormatPainterState {
  return sharedPainterState
}

export function setFormatPainterState(next: FormatPainterState): void {
  if (
    sharedPainterState.mode === next.mode
    && sharedPainterState.sample === next.sample
  ) return
  sharedPainterState = next
  for (const fn of painterListeners) fn(next)
}

export function activateFormatPainter(sample: FormatPainterSample, mode: 'once' | 'locked' = 'once'): void {
  setFormatPainterState(startFormatPainter(sample, mode))
}

export function consumeSharedFormatPainter(): void {
  setFormatPainterState(consumeFormatPainter(sharedPainterState))
}

export function clearSharedFormatPainter(): void {
  setFormatPainterState(stopFormatPainter())
}

let escListenerRefs = 0
let escHandlerBound: ((e: KeyboardEvent) => void) | null = null

function retainGlobalEscExit(): () => void {
  escListenerRefs += 1
  if (escListenerRefs === 1 && typeof document !== 'undefined') {
    escHandlerBound = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && sharedPainterState.mode !== 'off') {
        e.preventDefault()
        e.stopPropagation()
        clearSharedFormatPainter()
      }
    }
    document.addEventListener('keydown', escHandlerBound, true)
  }
  return () => {
    escListenerRefs = Math.max(0, escListenerRefs - 1)
    if (escListenerRefs === 0 && escHandlerBound != null && typeof document !== 'undefined') {
      document.removeEventListener('keydown', escHandlerBound, true)
      escHandlerBound = null
    }
  }
}

export function useFormatPainter(): FormatPainterState {
  const [state, setState] = useState<FormatPainterState>(() => sharedPainterState)
  useEffect(() => {
    setState(sharedPainterState)
    const listener = (next: FormatPainterState): void => setState(next)
    painterListeners.add(listener)
    const releaseEsc = retainGlobalEscExit()
    return () => {
      painterListeners.delete(listener)
      releaseEsc()
    }
  }, [])
  return state
}

/** 线性刷子图标 SVG（对齐工具栏 14px 线性视觉规范） */
export function formatPainterIconSvg(size = 14): unknown {
  return h('svg', {
    width: size,
    height: size,
    viewBox: '0 0 16 16',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.45,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    'aria-hidden': 'true',
  },
    h('rect', { x: 2.5, y: 2, width: 9.5, height: 4, rx: 1.1 }),
    h('path', { d: 'M12 4h1.3c.7 0 1.2.5 1.2 1.2v1.2c0 .7-.5 1.2-1.2 1.2H8.5c-.6 0-1 .4-1 1V10' }),
    h('rect', { x: 6.2, y: 10, width: 2.6, height: 4, rx: 0.9 }),
  )
}

function formatPainterLockSvg(size = 10): unknown {
  return h('svg', {
    className: 'sw-ui-ico',
    width: size,
    height: size,
    viewBox: '0 0 16 16',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.7,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    'aria-hidden': 'true',
  },
    h('rect', { x: 3.5, y: 7, width: 9, height: 6.5, rx: 1.5 }),
    h('path', { d: 'M5.5 7V5.2a2.5 2.5 0 0 1 5 0V7' }),
  )
}

export interface FormatPainterButtonProps {
  btnClassName?: string
  compact?: boolean
  disabled?: boolean
  /** 当前按钮匹配的格式刷域（可选，用于区分文本/表格高亮提示） */
  expectedKind?: 'text-block' | 'table-cell'
  onSample: () => FormatPainterSample | null
  toast?: (msg: string) => void
}

/**
 * 统一「格式刷」按钮：
 *  - 单击：采样当前格式并进入单次刷（`once`）；若已激活则退出；
 *  - 双击：采样并锁定连续刷（`locked`），支持连续刷多个块/单元格，按 `Esc` 或再次点击退出。
 *  - `compact: true`（悬浮/跟随模式）：仅显示单色刷子 SVG 图标，激活取样态 `.on` 时呈现高亮胶囊，大幅节省悬浮条宽度。
 */
export function FormatPainterButton(props: FormatPainterButtonProps): unknown {
  const painter = useFormatPainter()
  const cachedSampleRef = useRef<FormatPainterSample | null>(null)
  const isActive = painter.mode !== 'off' && (props.expectedKind == null || painter.sample?.kind === props.expectedKind)
  const isLocked = isActive && painter.mode === 'locked'
  const compact = props.compact === true
  const baseCls = props.btnClassName ?? 'sw-be-btn'
  const cls = baseCls
    + ' sw-fp-btn'
    + (compact ? ' is-compact' : '')
    + (isActive ? ' on is-painter' : '')
    + (isLocked ? ' is-locked' : '')

  const title = isLocked
    ? '格式刷已锁定（连续刷模式）：点击或拖选目标区域刷写，按 Esc 或再次点击退出'
    : isActive
      ? '格式刷已激活（单次刷）：点击或拖选目标区域刷写，双击可锁定连续刷，按 Esc 退出'
      : '格式刷：单击刷一次，双击锁定连续刷（按 Esc 退出）'

  return h('button', {
    type: 'button',
    className: cls,
    disabled: props.disabled === true,
    'aria-label': isLocked ? '格式刷（连续刷已锁定）' : '格式刷',
    'aria-pressed': isActive,
    title,
    onMouseDown: (e: { preventDefault(): void }) => {
      e.preventDefault()
      if (props.disabled !== true) {
        const s = props.onSample()
        if (s != null) cachedSampleRef.current = s
      }
    },
    onClick: (e: { stopPropagation(): void }) => {
      e.stopPropagation()
      if (props.disabled === true) return
      const cur = getFormatPainterState()
      const fresh = props.onSample() ?? cachedSampleRef.current
      if (fresh != null) cachedSampleRef.current = fresh
      const next = toggleFormatPainterClick(cur, fresh, false)
      setFormatPainterState(next)
      if (next.mode === 'once') {
        props.toast?.('已复制格式：点击或选区刷写，双击「格式刷」可连续刷')
      }
    },
    onDoubleClick: (e: { stopPropagation(): void; preventDefault(): void }) => {
      e.stopPropagation()
      e.preventDefault()
      if (props.disabled === true) return
      const fresh = props.onSample() ?? cachedSampleRef.current
      if (fresh == null) return
      cachedSampleRef.current = fresh
      setFormatPainterState(toggleFormatPainterClick(getFormatPainterState(), fresh, true))
      props.toast?.('已锁定格式刷，按 Esc 或再次点击退出')
    },
  },
    h('span', { className: 'sw-fp-ic' }, formatPainterIconSvg(compact ? 14 : 13)),
    compact ? null : h('span', { className: 'sw-fp-lbl' }, '格式刷'),
    isLocked ? h('span', { className: 'sw-fp-lock', 'aria-label': '已锁定' }, formatPainterLockSvg(10)) : null,
  )
}
