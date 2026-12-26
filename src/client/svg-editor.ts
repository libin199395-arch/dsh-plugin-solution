/**
 * 内置轻量原生 SVG 架构图编辑器（原生 DOMParser 保真渲染 + XMLSerializer 无损回写）。
 *
 * 能力：
 *  - 保真渲染：通过 `DOMParser('image/svg+xml')` 直接挂载原 SVG DOM，100% 保留 `<defs>`、`<style>`、嵌套 `<g>`、
 *    `transform`、`text-anchor`、`dominant-baseline`、`font-*`、`opacity`、`stroke="none"`、百分比宽高等全部属性；
 *  - 精准选框与 8 控制点缩放：点击或框选任意图元（含嵌套 `<g>` 内部节点），矩形/容器支持 4 角 + 4 边中点 8 控制柄；
 *  - 矩形形态与复制粘贴：支持新增直角/圆角矩形、调整 `rx` 圆角（含 `0` 直角一键切换），支持 `Ctrl+C`/`Ctrl+V` 批量复制粘贴；
 *  - 文字原地直编与完整排版：双击画布文字原地叠加贴合输入框编辑，属性栏支持中文字体、中文字号对照（复用 `COMMON_SIZE_OPTIONS`）与加粗切换；
 *  - 自动提取「本图配色」色板：置顶于填充/描边/文字色选择器中，一键保持整图风格统一；
 *  - 多选与对齐分布：支持 `Shift+点击` 与空白处拖拽框选，≥2 个图元支持六向对齐，≥3 个图元支持横/纵向等距分布。
 */
import { createElement as h, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { API, apiPost } from './http.js'
import { contentMediaUrl } from './mdview.js'
import {
  COMMON_SIZE_OPTIONS,
  clearRecentColors,
  formatHexWithRgbTitle,
  parseColorInputToHex,
  recordRecentColor,
  useRecentColors,
} from './unified-toolbar.js'
import { ImageLightbox, Sheet } from './ui-shared.js'
import { UiSelectMenu } from './ui-select-menu.js'
import { getWorkspaceAvailWidth, getWorkspaceHorizontalBounds } from './im-dock-state.js'
import { cssFontFamily, suggestMediaDownloadFilename, triggerFileDownload } from './doc-render.js'
import { isModKey, shortcutKeyOf, WORD_ALL_FONT_OPTIONS } from './editor-shortcuts.js'
import {
  SVG_MAX_ZOOM,
  SVG_MIN_ZOOM,
  SW_EDITING_ATTR,
  SW_UID_ATTR,
  alignSvgDomNodes,
  appendSvgDomElement,
  assignStableSvgUids,
  computeOverlayBoxInSvgCoords,
  computePinchTransform,
  createHistory,
  extractSvgPalette,
  findSelectableSvgNode,
  getSvgCanvasMetrics,
  parseSvgDom,
  pasteSvgDomSnippets,
  pushHistory,
  readSvgDomText,
  redoHistory,
  reflowSvgDomTextToWidth,
  resizeSvgDomNode,
  serializeSvgDom,
  serializeSvgNodeSnippets,
  translateSvgDomNode,
  undoHistory,
  unwrapSvgTextLines,
  updateSvgDomText,
  type AppendSvgElementOpts,
  type PinchTransformInput,
  type PinchTransformResult,
  type ResizeCorner,
  type SvgAlignOp,
  type SvgBBox,
  type SvgCanvasMetrics,
  type UndoHistory,
} from './svg-ops.js'

export { computePinchTransform, SVG_MAX_ZOOM, SVG_MIN_ZOOM }
export type { PinchTransformInput, PinchTransformResult }

const SVG_FONT_OPTIONS: ReadonlyArray<{ label: string; value: string }> = [
  { label: '微软雅黑', value: cssFontFamily('微软雅黑') },
  ...WORD_ALL_FONT_OPTIONS
    .filter((name) => name !== '微软雅黑')
    .map((name) => ({ label: name, value: cssFontFamily(name) })),
]

const SVG_DEFAULT_SWATCHES: readonly string[] = [
  '#0F172A', '#334155', '#64748B', '#FFFFFF',
  '#2563EB', '#EFF6FF', '#15803D', '#DCFCE7',
  '#D97706', '#FEF3C7', '#DC2626', '#FEE2E2',
]

function utf8ToBase64(str: string): string {
  const bytes = new TextEncoder().encode(str)
  let bin = ''
  for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i])
  return btoa(bin)
}

function toHexColor(raw: string | null | undefined, fallback: string): string {
  const s = (raw ?? '').trim()
  if (/^#[0-9a-f]{6}$/i.test(s)) return s.toUpperCase()
  const hex3 = /^#([0-9a-f]{3})$/i.exec(s)
  if (hex3 != null) {
    const h3 = hex3[1].toUpperCase()
    return '#' + h3[0] + h3[0] + h3[1] + h3[1] + h3[2] + h3[2]
  }
  const rgb = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})/i.exec(s)
  if (rgb != null) {
    const ch = (v: string): string => Math.max(0, Math.min(255, Number(v) || 0)).toString(16).padStart(2, '0').toUpperCase()
    return '#' + ch(rgb[1]) + ch(rgb[2]) + ch(rgb[3])
  }
  return fallback
}

function matchFontPreset(raw: string): string {
  const trimmed = (raw ?? '').trim()
  if (trimmed === '') return ''
  const exact = SVG_FONT_OPTIONS.find((opt) => opt.value === trimmed || opt.label === trimmed)
  if (exact != null) return exact.value
  const s = trimmed.toLowerCase()
  const pick = (label: string): string => SVG_FONT_OPTIONS.find((opt) => opt.label === label)?.value ?? ''
  // 具体变体优先于泛化基类
  if (s.includes('仿宋_gb2312') || s.includes('fangsong_gb2312')) return pick('仿宋_GB2312')
  if (s.includes('方正仿宋') || s.includes('fzfangsong')) return pick('方正仿宋_GBK')
  if (s.includes('华文仿宋') || s.includes('stfangsong')) return pick('华文仿宋')
  if (s.includes('fangsong') || s.includes('仿宋')) return pick('仿宋')
  if (s.includes('楷体_gb2312') || s.includes('kaiti_gb2312')) return pick('楷体_GB2312')
  if (s.includes('方正楷体') || s.includes('fzkai')) return pick('方正楷体_GBK')
  if (s.includes('华文楷体') || s.includes('stkaiti')) return pick('华文楷体')
  if (s.includes('kaiti') || s.includes('楷体')) return pick('楷体')
  if (s.includes('方正小标宋_gbk') || s.includes('fzxbs_gbk')) return pick('方正小标宋_GBK')
  if (s.includes('方正小标宋') || s.includes('xiaobiaosong') || s.includes('fzxbs')) return pick('方正小标宋简体')
  if (s.includes('华文中宋') || s.includes('stzhongsong')) return pick('华文中宋')
  if (s.includes('华文宋体') || s.includes('stsong')) return pick('华文宋体')
  if (s.includes('思源宋体') || s.includes('source han serif') || s.includes('noto serif')) return pick('思源宋体')
  if (s.includes('simsun') || s.includes('songti') || s.includes('宋体')) return pick('宋体')
  if (s.includes('方正黑体') || s.includes('fzhei')) return pick('方正黑体_GBK')
  if (s.includes('思源黑体') || s.includes('source han sans') || s.includes('noto sans')) return pick('思源黑体')
  if (s.includes('simhei') || s.includes('heiti') || s.includes('黑体')) return pick('黑体')
  if (s.includes('yahei') || s.includes('微软雅黑')) return pick('微软雅黑')
  if (s.includes('dengxian') || s.includes('等线')) return pick('等线')
  if (s.includes('lisu') || s.includes('隶书')) return pick('隶书')
  if (s.includes('youyuan') || s.includes('幼圆')) return pick('幼圆')
  if (s.includes('times new roman')) return pick('Times New Roman')
  if (s.includes('arial')) return pick('Arial')
  if (s.includes('calibri')) return pick('Calibri')
  if (s.includes('cambria')) return pick('Cambria')
  if (s.includes('consolas')) return pick('Consolas')
  return ''
}

function isBoldWeight(raw: string): boolean {
  const s = raw.trim().toLowerCase()
  if (s === 'bold' || s === 'bolder') return true
  const n = Number(s)
  return Number.isFinite(n) && n >= 600
}

function boxesIntersect(a: SvgBBox, b: SvgBBox): boolean {
  return a.x <= b.x + b.width && a.x + a.width >= b.x && a.y <= b.y + b.height && a.y + a.height >= b.y
}

function isLightHexColor(color: string): boolean {
  const hex = toHexColor(color, '#0F172A')
  const r = Number.parseInt(hex.slice(1, 3), 16)
  const g = Number.parseInt(hex.slice(3, 5), 16)
  const b = Number.parseInt(hex.slice(5, 7), 16)
  return (0.299 * r + 0.587 * g + 0.114 * b) > 180
}

function isCompactTouchViewport(): boolean {
  if (typeof window === 'undefined') return false
  if (window.innerWidth <= 768) return true
  return typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches
}

function getDragSlop(pointerType: string): number {
  return pointerType === 'touch' ? 6 : 3
}

function isPrimaryPointerDown(e: { pointerType?: string; button: number; isPrimary?: boolean }): boolean {
  if (e.pointerType === 'mouse' || e.pointerType == null) return e.button === 0
  return e.isPrimary !== false
}

type PlacingKind = 'rect' | 'round-rect' | 'text' | 'arrow'

const PLACING_LABELS: Record<PlacingKind, string> = {
  rect: '直角矩形',
  'round-rect': '圆角矩形',
  text: '文本框',
  arrow: '连接箭头',
}

function formatSvgDisplayTitle(rel: string): string {
  const normalized = rel.replace(/\\/g, '/').trim()
  const base = normalized.replace(/^.*\/+/, '').replace(/\.svg$/i, '').trim()
  return base || normalized || '架构图'
}

function svgTagLabel(tag: string): string {
  switch (tag) {
    case 'text': return '文字'
    case 'rect': return '矩形'
    case 'line':
    case 'polyline': return '箭头/线条'
    case 'circle':
    case 'ellipse': return '圆形'
    case 'image': return '图片'
    default: return '图形'
  }
}

type SvgIconSpec = ReadonlyArray<Record<string, unknown>>

function renderSvgToolIcon(spec: SvgIconSpec): unknown {
  return h('svg', {
    width: 13,
    height: 13,
    viewBox: '0 0 16 16',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.5,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    'aria-hidden': 'true',
    style: { flexShrink: 0, display: 'block' },
  }, ...spec.map((item, idx) => {
    const { tag, ...attrs } = item
    return h(String(tag), { key: idx, ...attrs })
  }))
}

const TOOL_ICONS = {
  select: [{ tag: 'path', d: 'M3.5 2.5L12.5 8L8.2 9.1L6.5 13.5Z' }],
  multiselect: [
    { tag: 'rect', x: 2.5, y: 2.5, width: 7.5, height: 7.5, rx: 1, strokeDasharray: '2 1.5' },
    { tag: 'rect', x: 6, y: 6, width: 7.5, height: 7.5, rx: 1 },
  ],
  pan: [{ tag: 'path', d: 'M8 2v12M2 8h12M6 4l2-2 2 2M6 12l2 2 2-2M4 6L2 8l2 2M12 6l2 2-2 2' }],
  rect: [{ tag: 'rect', x: 2.5, y: 3.5, width: 11, height: 9 }],
  'round-rect': [{ tag: 'rect', x: 2.5, y: 3.5, width: 11, height: 9, rx: 3 }],
  text: [{ tag: 'path', d: 'M3.5 4h9M8 4v9M6 13h4' }],
  arrow: [{ tag: 'path', d: 'M3 13L13 3M8 3h5v5' }],
  left: [{ tag: 'path', d: 'M3 2.5v11' }, { tag: 'rect', x: 5.5, y: 4, width: 7.5, height: 3, rx: 0.5 }, { tag: 'rect', x: 5.5, y: 9, width: 5, height: 3, rx: 0.5 }],
  'center-x': [{ tag: 'path', d: 'M8 2v12' }, { tag: 'rect', x: 3, y: 4, width: 10, height: 3, rx: 0.5 }, { tag: 'rect', x: 4.5, y: 9, width: 7, height: 3, rx: 0.5 }],
  right: [{ tag: 'path', d: 'M13 2.5v11' }, { tag: 'rect', x: 3, y: 4, width: 7.5, height: 3, rx: 0.5 }, { tag: 'rect', x: 5.5, y: 9, width: 5, height: 3, rx: 0.5 }],
  top: [{ tag: 'path', d: 'M2.5 3h11' }, { tag: 'rect', x: 4, y: 5.5, width: 3, height: 7.5, rx: 0.5 }, { tag: 'rect', x: 9, y: 5.5, width: 3, height: 5, rx: 0.5 }],
  'center-y': [{ tag: 'path', d: 'M2 8h12' }, { tag: 'rect', x: 4, y: 3, width: 3, height: 10, rx: 0.5 }, { tag: 'rect', x: 9, y: 4.5, width: 3, height: 7, rx: 0.5 }],
  bottom: [{ tag: 'path', d: 'M2.5 13h11' }, { tag: 'rect', x: 4, y: 3, width: 3, height: 7.5, rx: 0.5 }, { tag: 'rect', x: 9, y: 5.5, width: 3, height: 5, rx: 0.5 }],
  'distribute-h': [{ tag: 'path', d: 'M2.5 2.5v11M13.5 2.5v11' }, { tag: 'rect', x: 6.2, y: 4.5, width: 3.6, height: 7, rx: 0.5 }],
  'distribute-v': [{ tag: 'path', d: 'M2.5 2.5h11M2.5 13.5h11' }, { tag: 'rect', x: 4.5, y: 6.2, width: 7, height: 3.6, rx: 0.5 }],
} as const

/** 带「本图配色」快捷色板的紧凑颜色选择器（Portal 挂载至 document.body，自动避开底部条裁剪与视口边界） */
export function SvgColorDropdown(props: {
  label: string
  value: string
  allowNone?: boolean
  palette: readonly string[]
  onChange: (color: string) => void
}): unknown {
  const [open, setOpen] = useState(false)
  const [popStyle, setPopStyle] = useState<Record<string, string | number>>({})
  const wrapRef = useRef<HTMLDivElement | null>(null)
  const btnRef = useRef<HTMLButtonElement | null>(null)
  const popRef = useRef<HTMLDivElement | null>(null)
  const prevOpenRef = useRef(false)
  const dirtyCustomHexRef = useRef<string | null>(null)
  const recentColors = useRecentColors()
  const isNone = props.value === 'none' || props.value === ''
  const norm = isNone ? '' : toHexColor(props.value, '#2563EB')
  const [draftHex, setDraftHex] = useState<string>(() => (norm !== '' ? norm : '#2563EB'))
  const [textVal, setTextVal] = useState<string>(() => (norm !== '' ? norm : '#2563EB'))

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

  const computePopStyle = (
    anchorEl?: { getBoundingClientRect?: () => { top: number; bottom: number; left: number; right: number; width?: number; height?: number } } | null,
  ): Record<string, string | number> => {
    const zIndex = 10075
    const popW = 224
    const estH = 310
    if (typeof window === 'undefined') {
      return { position: 'fixed', left: '8px', top: '48px', zIndex }
    }
    const el = anchorEl ?? btnRef.current
    if (el == null || typeof el.getBoundingClientRect !== 'function') {
      return { position: 'fixed', left: '8px', top: '48px', zIndex }
    }
    const rect = el.getBoundingClientRect()
    const hb = getWorkspaceHorizontalBounds(window.innerWidth)
    const minLeft = hb.minX + 8
    const maxLeft = Math.max(minLeft, hb.maxX - popW - 8)
    const left = Math.max(minLeft, Math.min(rect.left, maxLeft))
    const spaceBelow = window.innerHeight - rect.bottom - 8
    const spaceAbove = rect.top - 8
    const openUp = spaceBelow < estH && spaceAbove > spaceBelow
    if (openUp) {
      const bottom = Math.max(8, Math.round(window.innerHeight - rect.top + 6))
      return { position: 'fixed', left: String(Math.round(left)) + 'px', bottom: String(bottom) + 'px', zIndex }
    }
    const top = Math.max(8, Math.min(Math.round(rect.bottom + 4), Math.max(8, window.innerHeight - estH - 8)))
    return { position: 'fixed', left: String(Math.round(left)) + 'px', top: String(top) + 'px', zIndex }
  }

  useEffect(() => {
    if (open && !prevOpenRef.current) {
      const initHex = norm !== '' ? norm : '#2563EB'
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
    const onDown = (e: PointerEvent): void => {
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
    const onReposition = (): void => {
      if (btnRef.current != null) setPopStyle(computePopStyle(btnRef.current))
    }
    document.addEventListener('pointerdown', onDown, true)
    document.addEventListener('keydown', onKey, true)
    if (typeof window !== 'undefined') {
      window.addEventListener('resize', onReposition)
      window.addEventListener('scroll', onReposition, true)
    }
    return () => {
      document.removeEventListener('pointerdown', onDown, true)
      document.removeEventListener('keydown', onKey, true)
      if (typeof window !== 'undefined') {
        window.removeEventListener('resize', onReposition)
        window.removeEventListener('scroll', onReposition, true)
      }
    }
  }, [open])

  const handleNativeColorChange = (rawVal: string): void => {
    const hex = parseColorInputToHex(rawVal) ?? rawVal.toUpperCase()
    setDraftHex(hex)
    setTextVal(hex)
    dirtyCustomHexRef.current = hex
    props.onChange(hex)
  }

  const handleTextChange = (rawVal: string): void => {
    setTextVal(rawVal)
    const parsed = parseColorInputToHex(rawVal)
    if (parsed != null) {
      setDraftHex(parsed)
      dirtyCustomHexRef.current = parsed
      props.onChange(parsed)
    }
  }

  const parsedTextHex = parseColorInputToHex(textVal)
  const resolvedApplyHex = parsedTextHex ?? (textVal.trim() === '' ? parseColorInputToHex(draftHex) : null)
  const isTextInvalid = textVal.trim() !== '' && parsedTextHex == null

  const applyCustomAndClose = (): void => {
    dirtyCustomHexRef.current = null
    if (resolvedApplyHex != null) {
      setDraftHex(resolvedApplyHex)
      setTextVal(resolvedApplyHex)
      props.onChange(resolvedApplyHex)
      recordRecentColor(resolvedApplyHex)
    }
    setOpen(false)
  }

  const toggleOpen = (e?: { currentTarget?: HTMLButtonElement | null }): void => {
    if (open) {
      closePopover()
      return
    }
    const initHex = norm !== '' ? norm : '#2563EB'
    setDraftHex(initHex)
    setTextVal(initHex)
    dirtyCustomHexRef.current = null
    const clickEl = e?.currentTarget ?? null
    if (clickEl != null && btnRef.current == null) btnRef.current = clickEl
    setPopStyle(computePopStyle(btnRef.current ?? clickEl))
    setOpen(true)
  }

  const hasPortalTarget = typeof document !== 'undefined' && document.body != null

  return h('div', {
    ref: wrapRef,
    style: { position: 'relative', display: 'inline-flex', alignItems: 'center' },
  },
    h('button', {
      ref: btnRef,
      type: 'button',
      className: 'sw-mini' + (open ? ' on' : ''),
      style: { display: 'inline-flex', alignItems: 'center', gap: '4px' },
      onClick: toggleOpen,
    },
      h('span', {
        style: {
          display: 'inline-block',
          width: '12px',
          height: '12px',
          borderRadius: '3px',
          border: '1px solid #94a3b8',
          backgroundColor: isNone ? '#fff' : norm,
          backgroundImage: isNone
            ? 'linear-gradient(135deg, transparent 45%, #ef4444 45%, #ef4444 55%, transparent 55%)'
            : undefined,
        },
      }),
      props.label + '▾',
    ),
    open
      ? ((popEl) => (hasPortalTarget ? createPortal(popEl, document.body) : popEl))(h('div', {
        ref: popRef,
        className: 'sw-flt-color-pop sw-svg-color-pop',
        style: {
          position: 'fixed',
          transform: 'none',
          zIndex: 10075,
          ...popStyle,
          width: '224px',
        },
        onPointerDown: (e: { stopPropagation(): void }) => e.stopPropagation(),
      },
        props.palette.length > 0
          ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: '4px' } },
            h('div', { className: 'sw-svg-color-sec' }, '本图配色（一键统一风格）'),
            h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '4px' } },
              ...props.palette.map((hex) => h('button', {
                key: 'p-' + hex,
                type: 'button',
                className: 'sw-flt-swatch' + (norm === hex ? ' on' : ''),
                title: '本图配色 · ' + formatHexWithRgbTitle(hex),
                style: { backgroundColor: hex },
                onClick: () => { dirtyCustomHexRef.current = null; props.onChange(hex); recordRecentColor(hex); setOpen(false) },
              })),
            ),
          )
          : null,
        h('div', { style: { display: 'flex', flexDirection: 'column', gap: '4px' } },
          h('div', { className: 'sw-svg-color-sec' }, '常用色'),
          h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '4px' } },
            ...SVG_DEFAULT_SWATCHES.map((hex) => h('button', {
              key: 'd-' + hex,
              type: 'button',
              className: 'sw-flt-swatch' + (norm === hex ? ' on' : ''),
              title: formatHexWithRgbTitle(hex),
              style: { width: '18px', height: '18px', backgroundColor: hex },
              onClick: () => { dirtyCustomHexRef.current = null; props.onChange(hex); recordRecentColor(hex); setOpen(false) },
            })),
          ),
        ),
        recentColors.length > 0
          ? h('div', { className: 'sw-flt-recent-sec' },
            h('div', { className: 'sw-flt-recent-head' },
              h('span', { className: 'sw-flt-recent-lbl' }, '最近使用'),
              h('button', {
                type: 'button',
                className: 'sw-flt-recent-clr',
                onClick: () => clearRecentColors(),
              }, '清空'),
            ),
            h('div', { className: 'sw-flt-swatches sw-flt-recent-swatches' },
              ...recentColors.map((hex) => h('button', {
                key: 'rec-' + hex,
                type: 'button',
                className: 'sw-flt-swatch' + (norm === hex ? ' on' : ''),
                title: formatHexWithRgbTitle(hex),
                style: { width: '18px', height: '18px', backgroundColor: hex },
                onClick: () => { dirtyCustomHexRef.current = null; props.onChange(hex); recordRecentColor(hex); setOpen(false) },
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
                if (resolvedApplyHex != null) applyCustomAndClose()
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
            onClick: applyCustomAndClose,
          }, '确定'),
          props.allowNone === true
            ? h('button', {
              type: 'button',
              className: 'sw-flt-btn',
              onClick: () => { dirtyCustomHexRef.current = null; props.onChange('none'); setOpen(false) },
            }, '无色')
            : h('button', {
              type: 'button',
              className: 'sw-flt-btn',
              onClick: closePopover,
            }, '关闭'),
        ),
      ))
      : null,
  )
}

interface SelInspect {
  uid: string
  tag: string
  label: string
  fill: string
  stroke: string
  strokeWidth: number
  rx: number
  fontSize: number
  fontFamily: string
  fontWeight: string
  textAnchor: string
  box: SvgBBox | null
  linePts?: { x1: number; y1: number; x2: number; y2: number }
}

export function SvgEditorModal(props: {
  dir: string
  rel: string
  nodeId?: string
  rev?: number
  onClose: () => void
  onSaved: () => void
  toast: (s: string) => void
}): unknown {
  const [loading, setLoading] = useState(true)
  const [err, setErr] = useState('')
  const [saving, setSaving] = useState(false)
  const [hist, setHist] = useState<UndoHistory<string>>(() => createHistory(''))
  const [metrics, setMetrics] = useState<SvgCanvasMetrics>({ minX: 0, minY: 0, width: 800, height: 500, viewBox: '0 0 800 500' })
  const [selUids, setSelUids] = useState<string[]>([])
  const [selInfos, setSelInfos] = useState<SelInspect[]>([])
  const [zoom, setZoom] = useState(1)
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 24, y: 24 })
  const [navTool, setNavTool] = useState<'select' | 'pan' | 'multiselect'>('select')
  const [compactTouch, setCompactTouch] = useState<boolean>(() => isCompactTouchViewport())
  const [spacePressed, setSpacePressed] = useState(false)
  const [isPanning, setIsPanning] = useState(false)
  const [editingTextUid, setEditingTextUid] = useState<string | null>(null)
  const [editingTextVal, setEditingTextVal] = useState('')
  const [marquee, setMarquee] = useState<SvgBBox | null>(null)
  const [placingKind, setPlacingKind] = useState<PlacingKind | null>(null)
  const [cursorSvg, setCursorSvg] = useState<{ x: number; y: number } | null>(null)
  const [placingDrag, setPlacingDrag] = useState<{ startX: number; startY: number; curX: number; curY: number } | null>(null)
  const [previewUrl, setPreviewUrl] = useState('')
  const previewUrlRef = useRef('')

  const stageRef = useRef<HTMLDivElement | null>(null)
  const svgHostRef = useRef<HTMLDivElement | null>(null)
  const svgElRef = useRef<SVGSVGElement | null>(null)
  const clipboardRef = useRef<{ snippets: string[]; pasteCount: number }>({ snippets: [], pasteCount: 0 })
  const inlineTextRef = useRef<HTMLTextAreaElement | null>(null)
  const selUidsRef = useRef<string[]>(selUids)
  selUidsRef.current = selUids
  const zoomRef = useRef<number>(zoom)
  zoomRef.current = zoom
  const panRef = useRef<{ x: number; y: number }>(pan)
  panRef.current = pan
  const metricsRef = useRef<SvgCanvasMetrics>(metrics)
  metricsRef.current = metrics
  const lastCommittedXmlRef = useRef<string | null>(null)
  const textEditDoneRef = useRef<boolean>(false)
  const activePointersRef = useRef<Map<number, { x: number; y: number }>>(new Map())
  const lastTapRef = useRef<{ uid: string; at: number; x: number; y: number } | null>(null)
  const finishPlaceRef = useRef<(kind: PlacingKind, opts?: AppendSvgElementOpts) => void>(() => {})
  const startEditTextRef = useRef<(uid: string) => void>(() => {})
  const dragRef = useRef<
    | null
    | { mode: 'pan'; pointerId: number; slop: number; startX: number; startY: number; origPanX: number; origPanY: number; moved: boolean; clearSelectionOnClick: boolean }
    | { mode: 'marquee'; pointerId: number; slop: number; startClientX: number; startClientY: number; startSvgX: number; startSvgY: number; curSvgX: number; curSvgY: number; moved: boolean; additive: boolean; baseUids: string[] }
    | { mode: 'move'; pointerId: number; pointerType: string; slop: number; hitUid: string; hitTag: string; fromMultiToggle: boolean; uids: string[]; startX: number; startY: number; lastX: number; lastY: number; beforeXml: string; moved: boolean }
    | { mode: 'resize'; pointerId: number; pointerType: string; slop: number; uid: string; corner: ResizeCorner; startX: number; startY: number; lastX: number; lastY: number; beforeXml: string; moved: boolean }
    | { mode: 'text-resize'; pointerId: number; slop: number; uid: string; side: 'w' | 'e'; startClientX: number; origWidth: number; fontSize: number; textAnchor: string; origFlowText: string; appliedShiftDx: number; beforeXml: string; moved: boolean }
    | { mode: 'place'; pointerId: number; pointerType: string; slop: number; kind: PlacingKind; startClientX: number; startClientY: number; startSvgX: number; startSvgY: number; curSvgX: number; curSvgY: number; moved: boolean }
    | { mode: 'pinch'; startDist: number; startMid: { x: number; y: number }; startZoom: number; startPan: { x: number; y: number }; locked: boolean }
  >(null)

  useEffect(() => {
    if (typeof window === 'undefined') return
    const syncCompact = (): void => setCompactTouch(isCompactTouchViewport())
    window.addEventListener('resize', syncCompact)
    const mq = typeof window.matchMedia === 'function' ? window.matchMedia('(pointer: coarse)') : null
    if (mq != null && typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', syncCompact)
    }
    return () => {
      window.removeEventListener('resize', syncCompact)
      if (mq != null && typeof mq.removeEventListener === 'function') {
        mq.removeEventListener('change', syncCompact)
      }
    }
  }, [])

  const palette = useMemo(() => extractSvgPalette(hist.present), [hist.present])
  const primarySel = selInfos.length === 1 ? selInfos[0] : null

  const findElByUid = (uid: string | null): SVGGraphicsElement | null => {
    const root = svgElRef.current
    if (root == null || uid == null) return null
    return root.querySelector(`[${SW_UID_ATTR}="${uid}"]`) as SVGGraphicsElement | null
  }

  const clientToSvgPoint = (clientX: number, clientY: number): { x: number; y: number } => {
    const stage = stageRef.current
    if (stage == null) return { x: 0, y: 0 }
    const rect = stage.getBoundingClientRect()
    const m = metricsRef.current
    const p = panRef.current
    const z = zoomRef.current
    return {
      x: m.minX + (clientX - rect.left - p.x) / z,
      y: m.minY + (clientY - rect.top - p.y) / z,
    }
  }

  const inspectEl = (root: SVGSVGElement, uid: string): SelInspect | null => {
    const el = root.querySelector(`[${SW_UID_ATTR}="${uid}"]`) as SVGGraphicsElement | null
    if (el == null) return null
    const tag = el.tagName.toLowerCase()
    const cs = typeof getComputedStyle === 'function' ? getComputedStyle(el) : null
    const fillAttr = el.getAttribute('fill') ?? cs?.fill ?? ''
    const strokeAttr = el.getAttribute('stroke') ?? cs?.stroke ?? ''
    const swAttr = el.getAttribute('stroke-width') ?? cs?.strokeWidth ?? '1.5'
    const rxAttr = el.getAttribute('rx') ?? '0'
    const fsAttr = el.getAttribute('font-size') ?? cs?.fontSize ?? '14'
    const ffAttr = el.getAttribute('font-family') ?? cs?.fontFamily ?? ''
    const fwAttr = el.getAttribute('font-weight') ?? cs?.fontWeight ?? '400'
    const anchorAttr = el.getAttribute('text-anchor') ?? cs?.textAnchor ?? 'start'
    const box = computeOverlayBoxInSvgCoords(root, el)
    let linePts: { x1: number; y1: number; x2: number; y2: number } | undefined
    if (tag === 'line' && (el.getAttribute('transform') ?? '').trim() === '') {
      linePts = {
        x1: Number.parseFloat(el.getAttribute('x1') ?? '0') || 0,
        y1: Number.parseFloat(el.getAttribute('y1') ?? '0') || 0,
        x2: Number.parseFloat(el.getAttribute('x2') ?? '0') || 0,
        y2: Number.parseFloat(el.getAttribute('y2') ?? '0') || 0,
      }
    }
    return {
      uid,
      tag,
      label: el.getAttribute('id') || tag,
      fill: fillAttr.trim().toLowerCase() === 'none' ? 'none' : toHexColor(fillAttr, '#EFF6FF'),
      stroke: strokeAttr.trim().toLowerCase() === 'none' ? 'none' : toHexColor(strokeAttr, '#334155'),
      strokeWidth: Number.parseFloat(swAttr) || 1.5,
      rx: Math.max(0, Number.parseFloat(rxAttr) || 0),
      fontSize: Math.round((Number.parseFloat(fsAttr) || 14) * 10) / 10,
      fontFamily: ffAttr,
      fontWeight: fwAttr,
      textAnchor: anchorAttr,
      box,
      linePts,
    }
  }

  const syncSelectionOverlay = (uids: readonly string[]): void => {
    const root = svgElRef.current
    if (root == null || uids.length === 0) {
      setSelInfos([])
      return
    }
    const list: SelInspect[] = []
    for (const uid of uids) {
      const info = inspectEl(root, uid)
      if (info != null) list.push(info)
    }
    setSelInfos(list)
  }

  const zoomAtPoint = (nextZoomRaw: number, anchorX?: number, anchorY?: number): void => {
    const curZ = zoomRef.current
    const nextZ = Math.max(SVG_MIN_ZOOM, Math.min(SVG_MAX_ZOOM, Math.round(nextZoomRaw * 100) / 100))
    if (nextZ === curZ) return
    const stage = stageRef.current
    const ax = anchorX ?? (stage != null ? stage.clientWidth / 2 : 400)
    const ay = anchorY ?? (stage != null ? stage.clientHeight / 2 : 300)
    const ratio = nextZ / curZ
    zoomRef.current = nextZ
    setZoom(nextZ)
    setPan((prev) => {
      const nextPan = {
        x: Math.round((ax - (ax - prev.x) * ratio) * 10) / 10,
        y: Math.round((ay - (ay - prev.y) * ratio) * 10) / 10,
      }
      panRef.current = nextPan
      return nextPan
    })
  }

  const fitCenter = (m: SvgCanvasMetrics): void => {
    const el = stageRef.current
    if (el == null) {
      zoomRef.current = 1
      panRef.current = { x: 24, y: 24 }
      setZoom(1)
      setPan({ x: 24, y: 24 })
      return
    }
    const pad = el.clientWidth <= 768 ? 24 : 48
    const w = Math.max(160, el.clientWidth - pad)
    const hPx = Math.max(160, el.clientHeight - pad)
    const nextZ = Math.max(SVG_MIN_ZOOM, Math.min(2, Math.min(w / Math.max(1, m.width), hPx / Math.max(1, m.height))))
    const roundedZ = Math.round(nextZ * 100) / 100
    const nextPan = {
      x: Math.round((el.clientWidth - m.width * roundedZ) / 2),
      y: Math.round((el.clientHeight - m.height * roundedZ) / 2),
    }
    zoomRef.current = roundedZ
    panRef.current = nextPan
    setZoom(roundedZ)
    setPan(nextPan)
  }

  const restoreDomFromXml = (xml: string): void => {
    const host = svgHostRef.current
    if (host == null || xml === '') return
    try {
      const svgEl = parseSvgDom(xml)
      const m = getSvgCanvasMetrics(svgEl)
      svgEl.setAttribute('width', String(m.width))
      svgEl.setAttribute('height', String(m.height))
      svgEl.style.display = 'block'
      svgEl.style.overflow = 'visible'
      host.replaceChildren(svgEl)
      svgElRef.current = svgEl
      syncSelectionOverlay(selUidsRef.current)
    } catch {
      // 回滚解析异常时忽略，避免阻断手势切换
    }
  }

  const rollbackUncommittedDrag = (): void => {
    const d = dragRef.current
    if (d == null || d.mode === 'pinch') return
    dragRef.current = null
    if (d.mode === 'pan') {
      setIsPanning(false)
      return
    }
    if (d.mode === 'marquee') {
      setMarquee(null)
      return
    }
    if (d.mode === 'place') {
      setPlacingDrag(null)
      setCursorSvg(null)
      return
    }
    if ((d.mode === 'move' || d.mode === 'resize' || d.mode === 'text-resize') && d.moved && d.beforeXml !== '') {
      restoreDomFromXml(d.beforeXml)
    }
  }

  const startPinchFromActivePointers = (): void => {
    const pts = Array.from(activePointersRef.current.values())
    if (pts.length < 2) return
    const rect = stageRef.current?.getBoundingClientRect()
    const left = rect?.left ?? 0
    const top = rect?.top ?? 0
    const startDist = Math.max(1, Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y))
    const startMid = {
      x: (pts[0].x + pts[1].x) / 2 - left,
      y: (pts[0].y + pts[1].y) / 2 - top,
    }
    lastTapRef.current = null
    setIsPanning(false)
    dragRef.current = {
      mode: 'pinch',
      startDist,
      startMid,
      startZoom: zoomRef.current,
      startPan: { ...panRef.current },
      locked: false,
    }
  }

  // 加载远程 SVG
  useEffect(() => {
    let alive = true
    setLoading(true)
    setErr('')
    const url = contentMediaUrl(props.dir, props.rel, props.rev)
    void fetch(url)
      .then(async (res) => {
        if (!res.ok) throw new Error('加载 SVG 失败（HTTP ' + String(res.status) + '）')
        return res.text()
      })
      .then((svgText) => {
        if (!alive) return
        const parsed = parseSvgDom(svgText)
        const m = getSvgCanvasMetrics(parsed)
        setMetrics(m)
        lastCommittedXmlRef.current = null
        setHist(createHistory(svgText))
        setSelUids([])
        setSelInfos([])
        setTimeout(() => { if (alive) fitCenter(m) }, 30)
      })
      .catch((e: unknown) => {
        if (alive) setErr(e instanceof Error ? e.message : String(e))
      })
      .finally(() => {
        if (alive) setLoading(false)
      })
    return () => { alive = false }
  }, [props.dir, props.rel, props.rev])

  // 当 hist.present 变化时：仅当来自初始加载 / 撤销 / 重做时重建 DOM，本地提交直接复用现存 DOM 避免闪烁与选框丢失
  useEffect(() => {
    const host = svgHostRef.current
    if (host == null || hist.present === '') return
    if (svgElRef.current != null && lastCommittedXmlRef.current === hist.present) {
      lastCommittedXmlRef.current = null
      requestAnimationFrame(() => syncSelectionOverlay(selUidsRef.current))
      return
    }
    lastCommittedXmlRef.current = null
    try {
      const svgEl = parseSvgDom(hist.present)
      const m = getSvgCanvasMetrics(svgEl)
      svgEl.setAttribute('width', String(m.width))
      svgEl.setAttribute('height', String(m.height))
      svgEl.style.display = 'block'
      svgEl.style.overflow = 'visible'
      host.replaceChildren(svgEl)
      svgElRef.current = svgEl
      setMetrics(m)
      requestAnimationFrame(() => syncSelectionOverlay(selUidsRef.current))
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    }
  }, [hist.present])

  useEffect(() => {
    syncSelectionOverlay(selUids)
  }, [selUids])

  // 原地编辑文字时仅挂临时 data-sw-editing="1" 属性（由 CSS 隐藏，绝不写 inline visibility:hidden）
  useEffect(() => {
    const root = svgElRef.current
    if (root == null) return
    const el = editingTextUid != null ? findElByUid(editingTextUid) : null
    if (el != null) {
      el.setAttribute(SW_EDITING_ATTR, '1')
      setTimeout(() => {
        inlineTextRef.current?.focus({ preventScroll: true })
        inlineTextRef.current?.select()
      }, 0)
      return () => { el.removeAttribute(SW_EDITING_ATTR) }
    }
    return undefined
  }, [editingTextUid])

  const commitCurrentDom = (): void => {
    const root = svgElRef.current
    if (root == null) return
    const nextXml = serializeSvgDom(root)
    lastCommittedXmlRef.current = nextXml
    setHist((prev) => (prev.present === nextXml ? prev : pushHistory(prev, nextXml)))
  }

  const doUndo = (): void => {
    lastCommittedXmlRef.current = null
    setHist((prev) => undoHistory(prev))
  }

  const doRedo = (): void => {
    lastCommittedXmlRef.current = null
    setHist((prev) => redoHistory(prev))
  }

  const copySelected = (): void => {
    const root = svgElRef.current
    if (root == null || selUids.length === 0) return
    const snippets = serializeSvgNodeSnippets(root, selUids)
    if (snippets.length === 0) return
    clipboardRef.current = { snippets, pasteCount: 0 }
    props.toast('已复制 ' + String(snippets.length) + ' 个图元（Ctrl+V 粘贴）')
  }

  const pasteCopied = (): void => {
    const root = svgElRef.current
    const clip = clipboardRef.current
    if (root == null || clip.snippets.length === 0) return
    clip.pasteCount += 1
    const offset = 16 * clip.pasteCount
    const newUids = pasteSvgDomSnippets(root, clip.snippets, offset, offset)
    if (newUids.length === 0) return
    commitCurrentDom()
    setSelUids(newUids)
  }

  const deleteSelected = (): void => {
    if (selUids.length === 0) return
    let removed = false
    for (const uid of selUids) {
      const el = findElByUid(uid)
      if (el != null && el.parentElement != null) {
        el.parentElement.removeChild(el)
        removed = true
      }
    }
    if (removed) {
      const root = svgElRef.current
      if (root != null) assignStableSvgUids(root, true)
      setSelUids([])
      setSelInfos([])
      commitCurrentDom()
    }
  }

  const applyAlign = (op: SvgAlignOp): void => {
    const root = svgElRef.current
    if (root == null || selUids.length < 2) return
    const changed = alignSvgDomNodes(root, selUids, op)
    if (changed) {
      syncSelectionOverlay(selUids)
      commitCurrentDom()
    }
  }

  // 键盘快捷键：Ctrl+Z / Ctrl+Y / Ctrl+C / Ctrl+V / Delete + 空格键按住抓手平移
  useEffect(() => {
    if (typeof document === 'undefined' || typeof window === 'undefined') return
    const onKey = (e: KeyboardEvent): void => {
      if (previewUrl !== '' || editingTextUid != null) return
      const tag = (e.target as HTMLElement | null)?.tagName?.toLowerCase() ?? ''
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return
      if (e.code === 'Space' || e.key === ' ') {
        e.preventDefault()
        setSpacePressed(true)
        return
      }
      const mod = isModKey(e)
      const key = shortcutKeyOf(e)
      if (mod && key === 'z' && !e.shiftKey) {
        e.preventDefault()
        e.stopPropagation()
        doUndo()
      } else if (mod && ((key === 'y' && !e.shiftKey) || (e.shiftKey && key === 'z'))) {
        e.preventDefault()
        e.stopPropagation()
        doRedo()
      } else if (mod && !e.shiftKey && key === 'c' && selUids.length > 0) {
        e.preventDefault()
        e.stopPropagation()
        copySelected()
      } else if (mod && !e.shiftKey && key === 'v' && clipboardRef.current.snippets.length > 0) {
        e.preventDefault()
        e.stopPropagation()
        pasteCopied()
      } else if ((key === 'delete' || key === 'backspace') && selUids.length > 0) {
        e.preventDefault()
        e.stopPropagation()
        deleteSelected()
      }
    }
    const onKeyUp = (e: KeyboardEvent): void => {
      if (e.code === 'Space' || e.key === ' ') setSpacePressed(false)
    }
    const onBlur = (): void => { setSpacePressed(false) }
    document.addEventListener('keydown', onKey, true)
    window.addEventListener('keyup', onKeyUp)
    window.addEventListener('blur', onBlur)
    return () => {
      document.removeEventListener('keydown', onKey, true)
      window.removeEventListener('keyup', onKeyUp)
      window.removeEventListener('blur', onBlur)
    }
  }, [selUids, editingTextUid, previewUrl])

  // 原生滚轮事件（passive: false）：普通滚轮上下/双指平移，Shift+滚轮左右平移，Ctrl/Cmd+滚轮锚点缩放
  useEffect(() => {
    const stage = stageRef.current
    if (stage == null) return
    const onWheel = (e: WheelEvent): void => {
      e.preventDefault()
      if (e.ctrlKey || e.metaKey) {
        const rect = stage.getBoundingClientRect()
        const ax = e.clientX - rect.left
        const ay = e.clientY - rect.top
        const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12
        zoomAtPoint(zoomRef.current * factor, ax, ay)
        return
      }
      if (e.shiftKey) {
        const delta = e.deltaX !== 0 ? e.deltaX : e.deltaY
        setPan((prev) => {
          const next = { x: prev.x - delta, y: prev.y }
          panRef.current = next
          return next
        })
        return
      }
      setPan((prev) => {
        const next = { x: prev.x - e.deltaX, y: prev.y - e.deltaY }
        panRef.current = next
        return next
      })
    }
    stage.addEventListener('wheel', onWheel, { passive: false })
    return () => stage.removeEventListener('wheel', onWheel)
  }, [])

  // 全局指针拖拽与双指捏合：画布平移 / 捏合缩放 / 框选 / 图元移动 / 8 点缩放 / 文本框左右拖拽换行
  useEffect(() => {
    if (typeof window === 'undefined') return
    const onMove = (e: PointerEvent): void => {
      if (e.pointerType === 'touch' && activePointersRef.current.has(e.pointerId)) {
        activePointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
      }
      const d = dragRef.current
      if (d == null) return
      if (d.mode === 'pinch') {
        if (d.locked || activePointersRef.current.size < 2) return
        const pts = Array.from(activePointersRef.current.values())
        const rect = stageRef.current?.getBoundingClientRect()
        const left = rect?.left ?? 0
        const top = rect?.top ?? 0
        const curDist = Math.max(1, Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y))
        const curMid = {
          x: (pts[0].x + pts[1].x) / 2 - left,
          y: (pts[0].y + pts[1].y) / 2 - top,
        }
        const next = computePinchTransform({
          startDist: d.startDist,
          curDist,
          startMid: d.startMid,
          curMid,
          startZoom: d.startZoom,
          startPan: d.startPan,
          minZoom: SVG_MIN_ZOOM,
          maxZoom: SVG_MAX_ZOOM,
        })
        zoomRef.current = next.zoom
        panRef.current = next.pan
        setZoom(next.zoom)
        setPan(next.pan)
        return
      }
      if (d.pointerId !== e.pointerId) return
      const curZoom = zoomRef.current
      if (d.mode === 'pan') {
        if (!d.moved) {
          if (Math.hypot(e.clientX - d.startX, e.clientY - d.startY) < d.slop) return
          d.moved = true
        }
        const nextPan = { x: d.origPanX + (e.clientX - d.startX), y: d.origPanY + (e.clientY - d.startY) }
        panRef.current = nextPan
        setPan(nextPan)
        return
      }
      if (d.mode === 'marquee') {
        const pt = clientToSvgPoint(e.clientX, e.clientY)
        d.curSvgX = pt.x
        d.curSvgY = pt.y
        if (!d.moved && Math.hypot(e.clientX - d.startClientX, e.clientY - d.startClientY) >= d.slop) {
          d.moved = true
        }
        if (d.moved) {
          setMarquee({
            x: Math.min(d.startSvgX, d.curSvgX),
            y: Math.min(d.startSvgY, d.curSvgY),
            width: Math.abs(d.curSvgX - d.startSvgX),
            height: Math.abs(d.curSvgY - d.startSvgY),
          })
        }
        return
      }
      if (d.mode === 'place') {
        const pt = clientToSvgPoint(e.clientX, e.clientY)
        d.curSvgX = pt.x
        d.curSvgY = pt.y
        if (!d.moved && Math.hypot(e.clientX - d.startClientX, e.clientY - d.startClientY) >= d.slop) {
          d.moved = true
        }
        setCursorSvg(pt)
        setPlacingDrag({ startX: d.startSvgX, startY: d.startSvgY, curX: pt.x, curY: pt.y })
        return
      }
      if (d.mode === 'text-resize') {
        if (!d.moved && Math.abs(e.clientX - d.startClientX) < d.slop) return
        d.moved = true
        const totalDx = (e.clientX - d.startClientX) / curZoom
        const minW = d.fontSize * 2
        let targetWidth: number
        let desiredShiftDx = 0
        if (d.textAnchor === 'middle') {
          targetWidth = Math.max(minW, d.origWidth + (d.side === 'e' ? totalDx * 2 : -totalDx * 2))
          desiredShiftDx = 0
        } else if (d.textAnchor === 'end') {
          if (d.side === 'w') {
            targetWidth = Math.max(minW, d.origWidth - totalDx)
            desiredShiftDx = 0
          } else {
            targetWidth = Math.max(minW, d.origWidth + totalDx)
            desiredShiftDx = targetWidth - d.origWidth
          }
        } else {
          if (d.side === 'e') {
            targetWidth = Math.max(minW, d.origWidth + totalDx)
            desiredShiftDx = 0
          } else {
            targetWidth = Math.max(minW, d.origWidth - totalDx)
            desiredShiftDx = d.origWidth - targetWidth
          }
        }
        const root = svgElRef.current
        const el = findElByUid(d.uid) as unknown as SVGTextElement | null
        if (root != null && el != null) {
          const deltaShift = Math.round((desiredShiftDx - d.appliedShiftDx) * 10) / 10
          reflowSvgDomTextToWidth(
            root,
            el,
            d.origFlowText,
            targetWidth,
            deltaShift !== 0 ? { anchorShiftDx: deltaShift } : undefined,
          )
          d.appliedShiftDx += deltaShift
          syncSelectionOverlay([d.uid])
        }
        return
      }
      if (d.mode === 'move') {
        if (!d.moved) {
          if (Math.hypot(e.clientX - d.startX, e.clientY - d.startY) < d.slop) return
          d.moved = true
        }
        const dx = (e.clientX - d.lastX) / curZoom
        const dy = (e.clientY - d.lastY) / curZoom
        if (dx === 0 && dy === 0) return
        d.lastX = e.clientX
        d.lastY = e.clientY
        const root = svgElRef.current
        if (root == null) return
        for (const uid of d.uids) {
          const el = findElByUid(uid)
          if (el != null) translateSvgDomNode(root, el, dx, dy)
        }
        syncSelectionOverlay(d.uids)
        return
      }
      if (d.mode === 'resize') {
        if (!d.moved && d.slop > 0 && Math.hypot(e.clientX - d.startX, e.clientY - d.startY) < d.slop) {
          return
        }
        const dx = (e.clientX - d.lastX) / curZoom
        const dy = (e.clientY - d.lastY) / curZoom
        if (dx === 0 && dy === 0) return
        d.lastX = e.clientX
        d.lastY = e.clientY
        d.moved = true
        const root = svgElRef.current
        if (root == null) return
        const el = findElByUid(d.uid)
        if (el != null) {
          resizeSvgDomNode(root, el, d.corner, dx, dy)
          syncSelectionOverlay([d.uid])
        }
      }
    }
    const onUp = (e: PointerEvent): void => {
      if (e.pointerType === 'touch') {
        activePointersRef.current.delete(e.pointerId)
      }
      const d = dragRef.current
      if (d == null) return
      if (d.mode === 'pinch') {
        if (activePointersRef.current.size === 0) {
          dragRef.current = null
        } else {
          d.locked = true
        }
        return
      }
      if (d.pointerId !== e.pointerId) return
      dragRef.current = null
      if (d.mode === 'pan') {
        setIsPanning(false)
        lastTapRef.current = null
        if (!d.moved && d.clearSelectionOnClick) {
          setSelUids([])
        }
        return
      }
      if (d.mode === 'place') {
        lastTapRef.current = null
        setPlacingDrag(null)
        setPlacingKind(null)
        setCursorSvg(null)
        if (d.moved) {
          if (d.kind === 'arrow') {
            finishPlaceRef.current('arrow', { x1: d.startSvgX, y1: d.startSvgY, x2: d.curSvgX, y2: d.curSvgY })
          } else if (d.kind === 'text') {
            finishPlaceRef.current('text', {
              x: Math.min(d.startSvgX, d.curSvgX),
              y: Math.min(d.startSvgY, d.curSvgY),
              width: Math.max(28, Math.abs(d.curSvgX - d.startSvgX)),
              height: Math.max(24, Math.abs(d.curSvgY - d.startSvgY)),
            })
          } else {
            finishPlaceRef.current(d.kind, {
              x: Math.min(d.startSvgX, d.curSvgX),
              y: Math.min(d.startSvgY, d.curSvgY),
              width: Math.max(12, Math.abs(d.curSvgX - d.startSvgX)),
              height: Math.max(12, Math.abs(d.curSvgY - d.startSvgY)),
            })
          }
        } else {
          finishPlaceRef.current(d.kind, { x: d.startSvgX, y: d.startSvgY })
        }
        return
      }
      if (d.mode === 'marquee') {
        lastTapRef.current = null
        const box: SvgBBox = {
          x: Math.min(d.startSvgX, d.curSvgX),
          y: Math.min(d.startSvgY, d.curSvgY),
          width: Math.abs(d.curSvgX - d.startSvgX),
          height: Math.abs(d.curSvgY - d.startSvgY),
        }
        setMarquee(null)
        if (!d.moved) {
          if (!d.additive) setSelUids([])
          return
        }
        const root = svgElRef.current
        if (root == null) return
        const hitUids: string[] = []
        root.querySelectorAll('[' + SW_UID_ATTR + ']').forEach((n) => {
          const uid = n.getAttribute(SW_UID_ATTR)
          if (uid == null) return
          const b = computeOverlayBoxInSvgCoords(root, n as unknown as SVGGraphicsElement)
          if (b != null && boxesIntersect(box, b)) hitUids.push(uid)
        })
        setSelUids(d.additive ? Array.from(new Set([...d.baseUids, ...hitUids])) : hitUids)
        return
      }
      if (d.mode === 'move' && !d.moved) {
        if (d.pointerType === 'touch' && !d.fromMultiToggle && d.hitTag === 'text' && d.hitUid !== '') {
          const now = Date.now()
          const prevTap = lastTapRef.current
          if (
            prevTap != null
            && prevTap.uid === d.hitUid
            && (now - prevTap.at) < 320
            && Math.hypot(e.clientX - prevTap.x, e.clientY - prevTap.y) < 24
          ) {
            lastTapRef.current = null
            startEditTextRef.current(d.hitUid)
          } else {
            lastTapRef.current = { uid: d.hitUid, at: now, x: e.clientX, y: e.clientY }
          }
        } else {
          lastTapRef.current = null
        }
        return
      }
      lastTapRef.current = null
      if ((d.mode === 'move' || d.mode === 'resize' || d.mode === 'text-resize') && d.moved) {
        const root = svgElRef.current
        if (root != null) {
          const afterXml = serializeSvgDom(root)
          if (afterXml !== d.beforeXml) {
            lastCommittedXmlRef.current = afterXml
            setHist((prev) => ({
              past: [...prev.past, d.beforeXml].slice(-80),
              present: afterXml,
              future: [],
            }))
          }
        }
      }
    }
    const onCancel = (e: PointerEvent): void => {
      if (e.pointerType === 'touch') {
        activePointersRef.current.delete(e.pointerId)
      }
      const d = dragRef.current
      if (d == null) return
      if (d.mode === 'pinch') {
        if (activePointersRef.current.size === 0) {
          dragRef.current = null
        } else {
          d.locked = true
        }
        return
      }
      if (d.pointerId !== e.pointerId) return
      rollbackUncommittedDrag()
    }
    const onWindowBlur = (): void => {
      activePointersRef.current.clear()
      if (dragRef.current?.mode === 'pinch') {
        dragRef.current = null
      }
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onCancel)
    window.addEventListener('blur', onWindowBlur)
    return () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onCancel)
      window.removeEventListener('blur', onWindowBlur)
    }
  }, [])

  const startEditText = (uid: string): void => {
    const el = findElByUid(uid)
    if (el == null || el.tagName.toLowerCase() !== 'text') return
    textEditDoneRef.current = false
    setSelUids([uid])
    setEditingTextUid(uid)
    setEditingTextVal(readSvgDomText(el as unknown as SVGTextElement))
  }
  startEditTextRef.current = startEditText

  const cancelTextEdit = (): void => {
    if (editingTextUid == null || textEditDoneRef.current) return
    textEditDoneRef.current = true
    const el = findElByUid(editingTextUid)
    if (el != null) el.removeAttribute(SW_EDITING_ATTR)
    setEditingTextUid(null)
  }

  const commitTextEdit = (): void => {
    if (editingTextUid == null || textEditDoneRef.current) return
    textEditDoneRef.current = true
    const uid = editingTextUid
    const el = findElByUid(uid)
    if (el != null && el.tagName.toLowerCase() === 'text') {
      el.removeAttribute(SW_EDITING_ATTR)
      updateSvgDomText(el as unknown as SVGTextElement, editingTextVal, 0)
      syncSelectionOverlay([uid])
      commitCurrentDom()
    }
    setEditingTextUid(null)
  }

  const mutateSelectedStyle = (patch: {
    fill?: string
    stroke?: string
    strokeWidth?: number
    rx?: number
    fontSize?: number
    fontFamily?: string
    fontWeight?: string
    textAnchor?: string
  }): void => {
    if (selUids.length === 0) return
    for (const uid of selUids) {
      const el = findElByUid(uid)
      if (el == null) continue
      const tag = el.tagName.toLowerCase()
      if (patch.fill != null) {
        el.setAttribute('fill', patch.fill)
        if (el.style.fill) el.style.fill = patch.fill
      }
      if (patch.stroke != null) {
        el.setAttribute('stroke', patch.stroke)
        if (el.style.stroke) el.style.stroke = patch.stroke
      }
      if (patch.strokeWidth != null) {
        el.setAttribute('stroke-width', String(Math.max(0, patch.strokeWidth)))
        if (el.style.strokeWidth) el.style.strokeWidth = String(Math.max(0, patch.strokeWidth))
      }
      if (patch.rx != null && tag === 'rect') {
        const clampedRx = Math.max(0, Math.min(120, patch.rx))
        el.setAttribute('rx', String(clampedRx))
        if (clampedRx === 0) el.removeAttribute('ry')
        else if (el.hasAttribute('ry')) el.setAttribute('ry', String(clampedRx))
      }
      if (patch.fontSize != null && tag === 'text') {
        const clamped = Math.max(8, Math.min(72, patch.fontSize))
        el.setAttribute('font-size', String(clamped))
        if (el.style.fontSize) el.style.fontSize = String(clamped) + 'px'
      }
      if (patch.fontFamily != null && tag === 'text') {
        el.setAttribute('font-family', patch.fontFamily)
        if (el.style.fontFamily) el.style.fontFamily = patch.fontFamily
      }
      if (patch.fontWeight != null && tag === 'text') {
        el.setAttribute('font-weight', patch.fontWeight)
        if (el.style.fontWeight) el.style.fontWeight = patch.fontWeight
      }
      if (patch.textAnchor != null && tag === 'text') {
        el.setAttribute('text-anchor', patch.textAnchor)
      }
    }
    syncSelectionOverlay(selUids)
    commitCurrentDom()
  }

  const togglePlacing = (kind: PlacingKind): void => {
    if (editingTextUid != null) commitTextEdit()
    setPlacingDrag(null)
    setNavTool('select')
    setPlacingKind((cur) => (cur === kind ? null : kind))
  }

  const finishPlace = (kind: PlacingKind, opts?: AppendSvgElementOpts): void => {
    const root = svgElRef.current
    if (root == null) return
    const uid = appendSvgDomElement(root, kind, opts)
    commitCurrentDom()
    setSelUids([uid])
    syncSelectionOverlay([uid])
    if (kind === 'text') {
      requestAnimationFrame(() => startEditText(uid))
    }
  }
  finishPlaceRef.current = finishPlace

  const closePreview = (): void => {
    const prev = previewUrlRef.current
    if (prev !== '') {
      URL.revokeObjectURL(prev)
      previewUrlRef.current = ''
    }
    setPreviewUrl('')
  }

  const openPreview = (): void => {
    if (loading) return
    if (editingTextUid != null) commitTextEdit()
    const root = svgElRef.current
    if (root == null) return
    const xml = serializeSvgDom(root)
    const blob = new Blob([xml], { type: 'image/svg+xml;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    if (previewUrlRef.current !== '') {
      URL.revokeObjectURL(previewUrlRef.current)
    }
    previewUrlRef.current = url
    setPreviewUrl(url)
  }

  const resolveCurrentSvgXml = (): string => {
    if (editingTextUid != null) commitTextEdit()
    const root = svgElRef.current
    if (root != null) return serializeSvgDom(root)
    return hist.present
  }

  const doDownloadSvg = (): void => {
    if (loading) return
    const xml = resolveCurrentSvgXml()
    if (xml.trim() === '') {
      props.toast('当前 SVG 内容为空')
      return
    }
    const fileName = suggestMediaDownloadFilename(props.rel, undefined, 'svg')
    const blob = new Blob([xml], { type: 'image/svg+xml;charset=utf-8' })
    triggerFileDownload(blob, fileName)
    props.toast('已下载 SVG：' + fileName)
  }

  const doExportPng = (): void => {
    if (loading) return
    const xml = resolveCurrentSvgXml()
    if (xml.trim() === '') {
      props.toast('当前 SVG 内容为空')
      return
    }
    const baseW = Math.max(1, Math.round(metrics.width || 800))
    const baseH = Math.max(1, Math.round(metrics.height || 500))
    const maxEdge = Math.max(baseW, baseH)
    const scale = maxEdge * 2 > 8192 ? Math.max(1, Math.floor(8192 / maxEdge)) : 2
    let rasterXml = xml
    try {
      const parsed = parseSvgDom(xml)
      if (!parsed.getAttribute('xmlns')) parsed.setAttribute('xmlns', 'http://www.w3.org/2000/svg')
      if (!parsed.getAttribute('viewBox')) parsed.setAttribute('viewBox', metrics.viewBox)
      parsed.setAttribute('width', String(baseW))
      parsed.setAttribute('height', String(baseH))
      rasterXml = new XMLSerializer().serializeToString(parsed)
    } catch { /* fallback to xml directly */ }
    const svgBlob = new Blob([rasterXml], { type: 'image/svg+xml;charset=utf-8' })
    const svgUrl = URL.createObjectURL(svgBlob)
    const pngName = suggestMediaDownloadFilename(props.rel, undefined, 'png')
    const img = new Image()
    img.onload = () => {
      try {
        const canvas = document.createElement('canvas')
        canvas.width = Math.max(1, Math.round(baseW * scale))
        canvas.height = Math.max(1, Math.round(baseH * scale))
        const ctx2d = canvas.getContext('2d')
        if (ctx2d == null) {
          props.toast('导出 PNG 失败：浏览器不支持画布渲染')
          return
        }
        ctx2d.fillStyle = '#ffffff'
        ctx2d.fillRect(0, 0, canvas.width, canvas.height)
        ctx2d.scale(scale, scale)
        ctx2d.drawImage(img, 0, 0, baseW, baseH)
        canvas.toBlob((pngBlob) => {
          if (pngBlob == null) {
            props.toast('导出 PNG 失败，请先尝试下载 SVG')
            return
          }
          triggerFileDownload(pngBlob, pngName)
          props.toast('已导出高清 PNG：' + pngName)
        }, 'image/png')
      } catch {
        props.toast('导出 PNG 失败，请先尝试下载 SVG')
      } finally {
        URL.revokeObjectURL(svgUrl)
      }
    }
    img.onerror = () => {
      URL.revokeObjectURL(svgUrl)
      props.toast('导出 PNG 失败，请先尝试下载 SVG')
    }
    img.src = svgUrl
  }

  useEffect(() => () => {
    if (previewUrlRef.current !== '') {
      URL.revokeObjectURL(previewUrlRef.current)
      previewUrlRef.current = ''
    }
  }, [])

  const doSave = async (): Promise<void> => {
    if (saving || loading) return
    const root = svgElRef.current
    if (root == null) return
    setSaving(true)
    setErr('')
    try {
      const xml = serializeSvgDom(root)
      const dataUrl = 'data:image/svg+xml;base64,' + utf8ToBase64(xml)
      const j = await apiPost<{ ok?: boolean; error?: string; version?: number | null; unchanged?: boolean }>(API + '/unit/replace-media', {
        dialog: props.dir,
        rel: props.rel,
        data: dataUrl,
        ...(props.nodeId != null && props.nodeId !== '' ? { nodeId: props.nodeId } : {}),
      })
      if (j.ok !== true) {
        setErr(String(j.error ?? '保存 SVG 失败'))
        return
      }
      if (j.unchanged === true) {
        props.toast('SVG 内容未变化，未生成新版本')
      } else if (typeof j.version === 'number' && j.version > 0) {
        props.toast('已保存 SVG 并生成新版本 v' + String(j.version))
      } else {
        props.toast('已无损保存 SVG 并刷新预览')
      }
      props.onSaved()
      props.onClose()
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      setSaving(false)
    }
  }

  const renderOverlayHandles = (): unknown => {
    const r = 4.5 / zoom
    const hitR = Math.max(r * 2.2, 18 / zoom)
    const nodes: unknown[] = []

    if (placingKind != null) {
      if (placingDrag != null) {
        if (placingKind === 'arrow') {
          nodes.push(
            h('line', {
              key: 'place-arrow',
              x1: placingDrag.startX,
              y1: placingDrag.startY,
              x2: placingDrag.curX,
              y2: placingDrag.curY,
              stroke: '#2563eb',
              strokeWidth: 2 / zoom,
              strokeDasharray: `${5 / zoom} ${3 / zoom}`,
              pointerEvents: 'none',
            }),
            h('circle', {
              key: 'place-arrow-end',
              cx: placingDrag.curX,
              cy: placingDrag.curY,
              r: 3.5 / zoom,
              fill: '#2563eb',
              pointerEvents: 'none',
            }),
          )
        } else {
          nodes.push(h('rect', {
            key: 'place-rect',
            x: Math.min(placingDrag.startX, placingDrag.curX),
            y: Math.min(placingDrag.startY, placingDrag.curY),
            width: Math.max(4, Math.abs(placingDrag.curX - placingDrag.startX)),
            height: Math.max(4, Math.abs(placingDrag.curY - placingDrag.startY)),
            rx: placingKind === 'round-rect' ? 8 : 0,
            fill: 'rgba(37,99,235,0.12)',
            stroke: '#2563eb',
            strokeWidth: 1.5 / zoom,
            strokeDasharray: `${5 / zoom} ${3 / zoom}`,
            pointerEvents: 'none',
          }))
        }
      } else if (cursorSvg != null) {
        if (placingKind === 'rect' || placingKind === 'round-rect') {
          nodes.push(h('rect', {
            key: 'place-hover-rect',
            x: cursorSvg.x - 80,
            y: cursorSvg.y - 32,
            width: 160,
            height: 64,
            rx: placingKind === 'round-rect' ? 8 : 0,
            fill: 'rgba(37,99,235,0.10)',
            stroke: '#2563eb',
            strokeWidth: 1.5 / zoom,
            strokeDasharray: `${5 / zoom} ${3 / zoom}`,
            pointerEvents: 'none',
          }))
        } else if (placingKind === 'text') {
          nodes.push(
            h('rect', {
              key: 'place-hover-text-box',
              x: cursorSvg.x - 60,
              y: cursorSvg.y - 16,
              width: 120,
              height: 32,
              rx: 4,
              fill: 'rgba(37,99,235,0.08)',
              stroke: '#2563eb',
              strokeWidth: 1.2 / zoom,
              strokeDasharray: `${4 / zoom} ${2 / zoom}`,
              pointerEvents: 'none',
            }),
            h('text', {
              key: 'place-hover-text',
              x: cursorSvg.x,
              y: cursorSvg.y,
              textAnchor: 'middle',
              dominantBaseline: 'central',
              fontSize: 13,
              fill: 'rgba(37,99,235,0.72)',
              pointerEvents: 'none',
            }, '双击编辑文字'),
          )
        } else if (placingKind === 'arrow') {
          nodes.push(
            h('line', {
              key: 'place-hover-arrow',
              x1: cursorSvg.x - 80,
              y1: cursorSvg.y,
              x2: cursorSvg.x + 80,
              y2: cursorSvg.y,
              stroke: '#2563eb',
              strokeWidth: 2 / zoom,
              strokeDasharray: `${5 / zoom} ${3 / zoom}`,
              pointerEvents: 'none',
            }),
            h('circle', {
              key: 'place-hover-arrow-end',
              cx: cursorSvg.x + 80,
              cy: cursorSvg.y,
              r: 3.5 / zoom,
              fill: '#2563eb',
              pointerEvents: 'none',
            }),
          )
        }
      }
    }

    if (marquee != null) {
      nodes.push(h('rect', {
        key: 'marquee',
        x: marquee.x,
        y: marquee.y,
        width: marquee.width,
        height: marquee.height,
        fill: 'rgba(37,99,235,0.10)',
        stroke: '#2563eb',
        strokeWidth: 1.2 / zoom,
        strokeDasharray: `${4 / zoom} ${2 / zoom}`,
        pointerEvents: 'none',
      }))
    }

    if (selInfos.length === 0) return nodes.length > 0 ? h('g', null, ...nodes) : null

    // 多选时为每个图元绘制蓝色选框
    if (selInfos.length > 1) {
      for (const info of selInfos) {
        if (info.box == null) continue
        nodes.push(h('rect', {
          key: 'ms-' + info.uid,
          x: info.box.x - 2 / zoom,
          y: info.box.y - 2 / zoom,
          width: info.box.width + 4 / zoom,
          height: info.box.height + 4 / zoom,
          fill: 'none',
          stroke: '#2563eb',
          strokeWidth: 1.5 / zoom,
          strokeDasharray: `${4 / zoom} ${2 / zoom}`,
          pointerEvents: 'none',
        }))
      }
      return h('g', null, ...nodes)
    }

    const selInfo = selInfos[0]
    if (selInfo.box == null) return nodes.length > 0 ? h('g', null, ...nodes) : null
    const { box, tag, uid, linePts } = selInfo
    const can8PointResize = tag === 'rect' || tag === 'image' || tag === 'circle' || tag === 'ellipse'
    const isTextResize = tag === 'text'
    const startResize = (corner: ResizeCorner) => (e: PointerEvent): void => {
      if (dragRef.current?.mode === 'pinch') return
      if (!isPrimaryPointerDown(e)) return
      e.stopPropagation()
      const root = svgElRef.current
      if (root == null) return
      dragRef.current = {
        mode: 'resize',
        pointerId: e.pointerId,
        pointerType: e.pointerType || 'mouse',
        slop: e.pointerType === 'touch' ? 6 : 0,
        uid,
        corner,
        startX: e.clientX,
        startY: e.clientY,
        lastX: e.clientX,
        lastY: e.clientY,
        beforeXml: serializeSvgDom(root),
        moved: false,
      }
    }
    const startTextResize = (side: 'w' | 'e') => (e: PointerEvent): void => {
      if (dragRef.current?.mode === 'pinch') return
      if (!isPrimaryPointerDown(e)) return
      e.stopPropagation()
      const root = svgElRef.current
      if (root == null) return
      const el = findElByUid(uid) as unknown as SVGTextElement | null
      if (el == null) return
      const curBox = computeOverlayBoxInSvgCoords(root, el as unknown as SVGGraphicsElement)
      const cs = typeof getComputedStyle === 'function' ? getComputedStyle(el) : null
      const fsRaw = el.getAttribute('font-size') ?? cs?.fontSize ?? '14'
      const fontSize = Math.max(8, Number.parseFloat(fsRaw) || 14)
      const anchor = (el.getAttribute('text-anchor') ?? cs?.textAnchor ?? 'start').trim().toLowerCase()
      const origFlowText = unwrapSvgTextLines(readSvgDomText(el).split('\n'))
      dragRef.current = {
        mode: 'text-resize',
        pointerId: e.pointerId,
        slop: getDragSlop(e.pointerType || 'mouse'),
        uid,
        side,
        startClientX: e.clientX,
        origWidth: curBox != null ? curBox.width : Math.max(fontSize * 4, 80),
        fontSize,
        textAnchor: anchor,
        origFlowText,
        appliedShiftDx: 0,
        beforeXml: serializeSvgDom(root),
        moved: false,
      }
    }

    if (tag === 'line' && linePts != null) {
      nodes.push(
        h('circle', {
          key: 'ls',
          cx: linePts.x1,
          cy: linePts.y1,
          r,
          fill: '#fff',
          stroke: '#2563eb',
          strokeWidth: 1.5 / zoom,
          pointerEvents: 'none',
        }),
        h('circle', {
          key: 'ls-hit',
          cx: linePts.x1,
          cy: linePts.y1,
          r: hitR,
          fill: 'transparent',
          stroke: 'none',
          pointerEvents: 'all',
          style: { cursor: 'move', touchAction: 'none' },
          onPointerDown: startResize('start'),
        }),
        h('circle', {
          key: 'le',
          cx: linePts.x2,
          cy: linePts.y2,
          r,
          fill: '#fff',
          stroke: '#2563eb',
          strokeWidth: 1.5 / zoom,
          pointerEvents: 'none',
        }),
        h('circle', {
          key: 'le-hit',
          cx: linePts.x2,
          cy: linePts.y2,
          r: hitR,
          fill: 'transparent',
          stroke: 'none',
          pointerEvents: 'all',
          style: { cursor: 'move', touchAction: 'none' },
          onPointerDown: startResize('end'),
        }),
      )
      return h('g', null, ...nodes)
    }

    const midX = box.x + box.width / 2
    const midY = box.y + box.height / 2
    const handles: Array<{ c: ResizeCorner; x: number; y: number; cur: string }> = [
      { c: 'nw', x: box.x, y: box.y, cur: 'nwse-resize' },
      { c: 'n', x: midX, y: box.y, cur: 'ns-resize' },
      { c: 'ne', x: box.x + box.width, y: box.y, cur: 'nesw-resize' },
      { c: 'e', x: box.x + box.width, y: midY, cur: 'ew-resize' },
      { c: 'se', x: box.x + box.width, y: box.y + box.height, cur: 'nwse-resize' },
      { c: 's', x: midX, y: box.y + box.height, cur: 'ns-resize' },
      { c: 'sw', x: box.x, y: box.y + box.height, cur: 'nesw-resize' },
      { c: 'w', x: box.x, y: midY, cur: 'ew-resize' },
    ]
    nodes.push(
      h('rect', {
        key: 'selbox',
        x: box.x - 2 / zoom,
        y: box.y - 2 / zoom,
        width: box.width + 4 / zoom,
        height: box.height + 4 / zoom,
        fill: 'none',
        stroke: '#2563eb',
        strokeWidth: 1.5 / zoom,
        strokeDasharray: `${4 / zoom} ${2 / zoom}`,
        pointerEvents: 'none',
      }),
      ...(can8PointResize
        ? [
          ...handles.map((p) => h('rect', {
            key: p.c,
            x: p.x - r,
            y: p.y - r,
            width: r * 2,
            height: r * 2,
            fill: '#fff',
            stroke: '#2563eb',
            strokeWidth: 1.5 / zoom,
            pointerEvents: 'none',
          })),
          ...handles.map((p) => h('circle', {
            key: p.c + '-hit',
            cx: p.x,
            cy: p.y,
            r: hitR,
            fill: 'transparent',
            stroke: 'none',
            pointerEvents: 'all',
            style: { cursor: p.cur, touchAction: 'none' },
            onPointerDown: startResize(p.c),
          })),
        ]
        : isTextResize
          ? [
            ...([
              { side: 'w' as const, x: box.x, y: midY },
              { side: 'e' as const, x: box.x + box.width, y: midY },
            ]).map((p) => h('rect', {
              key: 'txt-' + p.side,
              x: p.x - r,
              y: p.y - r,
              width: r * 2,
              height: r * 2,
              fill: '#fff',
              stroke: '#2563eb',
              strokeWidth: 1.5 / zoom,
              pointerEvents: 'none',
            })),
            ...([
              { side: 'w' as const, x: box.x, y: midY },
              { side: 'e' as const, x: box.x + box.width, y: midY },
            ]).map((p) => h('circle', {
              key: 'txt-' + p.side + '-hit',
              cx: p.x,
              cy: p.y,
              r: hitR,
              fill: 'transparent',
              stroke: 'none',
              pointerEvents: 'all',
              style: { cursor: 'ew-resize', touchAction: 'none' },
              onPointerDown: startTextResize(p.side),
            })),
          ]
          : []),
    )
    return h('g', null, ...nodes)
  }

  // 计算文字编辑器：桌面端原地贴合输入，窄屏/触控端画布顶部吸顶卡片防软键盘遮挡
  const editingInfo = editingTextUid != null ? selInfos.find((s) => s.uid === editingTextUid) ?? null : null
  const renderInPlaceTextEditor = (): unknown => {
    if (editingTextUid == null) return null
    if (compactTouch) {
      return h('div', {
        className: 'sw-svge-txtcard',
        onPointerDown: (e: { stopPropagation(): void }) => e.stopPropagation(),
      },
        h('div', { className: 'sw-svge-txtcard-h' },
          h('span', { className: 'sw-svge-txtcard-t' }, '编辑文字'),
          h('span', { className: 'sw-grow' }),
          h('button', {
            type: 'button',
            className: 'sw-mini',
            onClick: cancelTextEdit,
          }, '取消'),
          h('button', {
            type: 'button',
            className: 'sw-btn pri',
            onClick: commitTextEdit,
          }, '完成'),
        ),
        h('textarea', {
          ref: inlineTextRef,
          className: 'sw-svge-txtcard-ta',
          rows: 3,
          value: editingTextVal,
          placeholder: '输入文字（支持换行）',
          onInput: (e: { target: { value: string } }) => setEditingTextVal(e.target.value),
          onKeyDown: (e: KeyboardEvent) => {
            e.stopPropagation()
            if (e.key === 'Escape') {
              e.preventDefault()
              cancelTextEdit()
            } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
              e.preventDefault()
              commitTextEdit()
            }
          },
        }),
      )
    }
    if (editingInfo == null || editingInfo.box == null) return null
    const { box, fontSize, fontFamily, fontWeight, fill, textAnchor } = editingInfo
    const leftPx = pan.x + (box.x - metrics.minX) * zoom - 6
    const topPx = pan.y + (box.y - metrics.minY) * zoom - 4
    const widthPx = Math.max(96, box.width * zoom + 28)
    const heightPx = Math.max(30, box.height * zoom + 16)
    const textAlign = textAnchor === 'middle' ? 'center' : (textAnchor === 'end' ? 'right' : 'left')
    const textColor = fill === 'none' ? '#0f172a' : fill
    const editorBg = isLightHexColor(textColor) ? 'rgba(15,23,42,0.92)' : 'rgba(255,255,255,0.96)'
    return h('textarea', {
      ref: inlineTextRef,
      value: editingTextVal,
      style: {
        position: 'absolute',
        left: String(Math.round(leftPx)) + 'px',
        top: String(Math.round(topPx)) + 'px',
        minWidth: String(Math.round(widthPx)) + 'px',
        minHeight: String(Math.round(heightPx)) + 'px',
        fontSize: String(Math.max(10, Math.round(fontSize * zoom * 10) / 10)) + 'px',
        fontFamily: fontFamily || 'Microsoft YaHei, PingFang SC, sans-serif',
        fontWeight: fontWeight || '400',
        color: textColor,
        textAlign,
        lineHeight: 1.35,
        padding: '3px 5px',
        background: editorBg,
        border: '1.5px solid #2563eb',
        borderRadius: '4px',
        boxShadow: '0 4px 14px rgba(37,99,235,0.22)',
        outline: 'none',
        resize: 'both',
        zIndex: 20,
        boxSizing: 'border-box',
        overflow: 'hidden',
      },
      onPointerDown: (e: { stopPropagation(): void }) => e.stopPropagation(),
      onInput: (e: { target: { value: string } }) => setEditingTextVal(e.target.value),
      onBlur: () => commitTextEdit(),
      onKeyDown: (e: KeyboardEvent) => {
        e.stopPropagation()
        if (e.key === 'Escape') {
          e.preventDefault()
          cancelTextEdit()
        } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
          e.preventDefault()
          commitTextEdit()
        }
      },
    })
  }

  return [
    h(Sheet, {
      key: 'svg-editor-sheet',
      title: formatSvgDisplayTitle(props.rel),
      titleTip: props.rel,
      className: 'sw-covlib-sheet',
      wrapClassName: 'sw-svge-over',
      onClose: props.onClose,
      onEscape: () => {
        if (previewUrl !== '') {
          closePreview()
          return
        }
        if (editingTextUid != null) {
          cancelTextEdit()
          return
        }
        if (placingKind != null) {
          setPlacingKind(null)
          setPlacingDrag(null)
          setCursorSvg(null)
          return
        }
        props.onClose()
      },
      headAction: h('div', { className: 'sw-svge-head' },
        h('button', {
          type: 'button',
          className: 'sw-mini',
          disabled: hist.past.length === 0,
          title: '撤销 Ctrl+Z',
          'aria-label': '撤销',
          onClick: doUndo,
        }, '↶', h('span', { className: 'sw-svge-lbl' }, ' 撤销')),
        h('button', {
          type: 'button',
          className: 'sw-mini',
          disabled: hist.future.length === 0,
          title: '重做 Ctrl+Y',
          'aria-label': '重做',
          onClick: doRedo,
        }, '↷', h('span', { className: 'sw-svge-lbl' }, ' 重做')),
        h('button', {
          type: 'button',
          className: 'sw-mini',
          disabled: loading,
          title: '预览当前修改效果（白底纯净视图，不含网格与选框）',
          onClick: openPreview,
        }, '预览'),
        h('button', {
          type: 'button',
          className: 'sw-mini',
          disabled: loading,
          title: '下载当前画布实时 SVG 文件到本地（未保存的编辑也会一并导出）',
          onClick: doDownloadSvg,
        }, '下载 SVG'),
        h('button', {
          type: 'button',
          className: 'sw-mini',
          disabled: loading,
          title: '将当前 SVG 按 2× 高清白底光栅化并导出为 PNG',
          onClick: doExportPng,
        }, '导出 PNG'),
        h('span', { className: 'sw-edbar-sep' }),
        h('button', {
          type: 'button',
          className: 'sw-btn pri',
          disabled: saving || loading,
          onClick: () => { void doSave() },
        }, saving ? '保存中…' : '保存为新版本'),
      ),
    },
    h('div', { className: 'sw-svge-body' },
      // 第二层：独立画图功能区（浅灰底 + 上下边框，与白底标题栏视觉清晰分区）
      h('div', { className: 'sw-svge-bar' },
        h('div', { className: 'sw-ap-seg', role: 'group', 'aria-label': '画布模式切换' },
          h('button', {
            type: 'button',
            className: 'sw-ap-seg-b' + (navTool === 'select' && placingKind == null ? ' on' : ''),
            style: { gap: '4px' },
            title: '选择工具（点击选图元，空白处拖拽平移画布，Ctrl/Shift+拖拽框选）',
            onClick: () => { setNavTool('select'); setPlacingKind(null); setPlacingDrag(null); setCursorSvg(null) },
          }, renderSvgToolIcon(TOOL_ICONS.select), '选择'),
          h('button', {
            type: 'button',
            className: 'sw-ap-seg-b' + (navTool === 'multiselect' && placingKind == null ? ' on' : ''),
            style: { gap: '4px' },
            title: '多选模式（单击追加/反选图元，空白处拖拽框选，适配无键盘触控多选）',
            onClick: () => { setNavTool('multiselect'); setPlacingKind(null); setPlacingDrag(null); setCursorSvg(null) },
          }, renderSvgToolIcon(TOOL_ICONS.multiselect), '多选'),
          h('button', {
            type: 'button',
            className: 'sw-ap-seg-b' + (navTool === 'pan' && placingKind == null ? ' on' : ''),
            style: { gap: '4px' },
            title: '平移工具（左键在任意位置拖拽平移画布，也可按住空格键临时切换）',
            onClick: () => { setNavTool('pan'); setPlacingKind(null); setPlacingDrag(null); setCursorSvg(null) },
          }, renderSvgToolIcon(TOOL_ICONS.pan), '平移'),
        ),
        h('span', { className: 'sw-edbar-sep' }),
        h('div', { style: { display: 'inline-flex', alignItems: 'center', gap: '4px' } },
          ...([
            ['rect', '直角', '直角矩形'],
            ['round-rect', '圆角', '圆角矩形'],
            ['text', '文字', '文本框'],
            ['arrow', '箭头', '连接箭头'],
          ] as Array<[PlacingKind, string, string]>).map(([kind, shortLabel, fullLabel]) => h('button', {
            key: 'ins-' + kind,
            type: 'button',
            className: 'sw-mini' + (placingKind === kind ? ' on' : ''),
            style: { display: 'inline-flex', alignItems: 'center', gap: '4px', whiteSpace: 'nowrap' },
            title: '放置' + fullLabel,
            onClick: () => togglePlacing(kind),
          }, renderSvgToolIcon(TOOL_ICONS[kind]), shortLabel)),
        ),
        h('span', { className: 'sw-grow' }),
        h('div', { style: { display: 'inline-flex', alignItems: 'center', gap: '4px', flexShrink: 0 } },
          h('button', {
            type: 'button',
            className: 'sw-mini',
            title: '缩小 (Ctrl+滚轮)',
            onClick: () => zoomAtPoint(zoom / 1.2),
          }, '−'),
          h('button', {
            type: 'button',
            className: 'sw-mini',
            style: { minWidth: '46px', textAlign: 'center' },
            title: '当前缩放比例（点击自适应居中）',
            onClick: () => fitCenter(metrics),
          }, String(Math.round(zoom * 100)) + '%'),
          h('button', {
            type: 'button',
            className: 'sw-mini',
            title: '放大 (Ctrl+滚轮)',
            onClick: () => zoomAtPoint(zoom * 1.2),
          }, '+'),
          h('button', {
            type: 'button',
            className: 'sw-mini',
            title: '自适应居中画布',
            onClick: () => fitCenter(metrics),
          }, '自适应'),
        ),
      ),
      err !== '' ? h('div', { className: 'sw-ferr', style: { margin: '8px 12px 0' } }, err) : null,
      // 第三层：轻量上下文属性/对齐条（白底，桌面端紧贴画布上方，手机端固定画布底部单行横滑浮栏）
      placingKind != null
        ? h('div', { className: 'sw-svge-placebar' },
          h('span', null, '点击或拖拽画布放置【' + PLACING_LABELS[placingKind] + '】'),
          h('span', { className: 'sw-grow' }),
          h('button', {
            type: 'button',
            className: 'sw-mini',
            onClick: () => { setPlacingKind(null); setPlacingDrag(null); setCursorSvg(null) },
          }, '取消 (Esc)'),
        )
        : selInfos.length > 0
        ? h('div', { className: 'sw-svge-ctx' },
          selInfos.length >= 2
            ? [
              h('strong', { key: 'mc', style: { color: 'var(--sw-ink, #0f172a)', whiteSpace: 'nowrap' } }, '已选 ' + String(selInfos.length) + ' 项'),
              h('span', { key: 's1', className: 'sw-edbar-sep' }),
              ...([
                ['left', '左对齐'],
                ['center-x', '水平居中'],
                ['right', '右对齐'],
              ] as Array<[SvgAlignOp, string]>).map(([op, label]) => h('button', {
                key: 'al-' + op,
                type: 'button',
                className: 'sw-mini',
                style: { display: 'inline-flex', alignItems: 'center', gap: '4px', whiteSpace: 'nowrap' },
                title: label,
                onClick: () => applyAlign(op),
              }, renderSvgToolIcon(TOOL_ICONS[op]), label)),
              h('span', { key: 's2', className: 'sw-edbar-sep' }),
              ...([
                ['top', '顶对齐'],
                ['center-y', '垂直居中'],
                ['bottom', '底对齐'],
              ] as Array<[SvgAlignOp, string]>).map(([op, label]) => h('button', {
                key: 'al-' + op,
                type: 'button',
                className: 'sw-mini',
                style: { display: 'inline-flex', alignItems: 'center', gap: '4px', whiteSpace: 'nowrap' },
                title: label,
                onClick: () => applyAlign(op),
              }, renderSvgToolIcon(TOOL_ICONS[op]), label)),
              ...(selInfos.length >= 3
                ? [
                  h('span', { key: 's3', className: 'sw-edbar-sep' }),
                  h('button', {
                    key: 'dh',
                    type: 'button',
                    className: 'sw-mini',
                    style: { display: 'inline-flex', alignItems: 'center', gap: '4px', whiteSpace: 'nowrap' },
                    title: '横向等距分布',
                    onClick: () => applyAlign('distribute-h'),
                  }, renderSvgToolIcon(TOOL_ICONS['distribute-h']), '横向等距'),
                  h('button', {
                    key: 'dv',
                    type: 'button',
                    className: 'sw-mini',
                    style: { display: 'inline-flex', alignItems: 'center', gap: '4px', whiteSpace: 'nowrap' },
                    title: '纵向等距分布',
                    onClick: () => applyAlign('distribute-v'),
                  }, renderSvgToolIcon(TOOL_ICONS['distribute-v']), '纵向等距'),
                ]
                : []),
            ]
            : primarySel != null
              ? [
                h('span', {
                  key: 'lbl',
                  style: {
                    fontWeight: 600,
                    color: 'var(--sw-ink, #0f172a)',
                    background: 'var(--sw-seg-bg, #f1f5f9)',
                    padding: '2px 8px',
                    borderRadius: '4px',
                    whiteSpace: 'nowrap',
                  },
                }, svgTagLabel(primarySel.tag)),
                primarySel.tag !== 'line' && primarySel.tag !== 'image'
                  ? h(SvgColorDropdown, {
                    key: 'fill',
                    label: primarySel.tag === 'text' ? '文字色' : '填充色',
                    value: primarySel.fill,
                    allowNone: primarySel.tag !== 'text',
                    palette,
                    onChange: (c) => mutateSelectedStyle({ fill: c }),
                  })
                  : null,
                primarySel.tag !== 'text' && primarySel.tag !== 'image'
                  ? h(SvgColorDropdown, {
                    key: 'stroke',
                    label: '描边色',
                    value: primarySel.stroke,
                    allowNone: true,
                    palette,
                    onChange: (c) => mutateSelectedStyle({ stroke: c }),
                  })
                  : null,
                primarySel.tag !== 'text' && primarySel.tag !== 'image'
                  ? h('label', { key: 'sw', style: { display: 'inline-flex', alignItems: 'center', gap: '4px' } },
                    '线宽',
                    h('input', {
                      type: 'number',
                      min: 0,
                      max: 12,
                      step: 0.5,
                      style: { width: '50px' },
                      value: String(primarySel.strokeWidth),
                      onChange: (e: { target: { value: string } }) => {
                        const n = Number(e.target.value)
                        if (Number.isFinite(n)) mutateSelectedStyle({ strokeWidth: n })
                      },
                    }),
                  )
                  : null,
                primarySel.tag === 'rect'
                  ? h('span', { key: 'rx', style: { display: 'inline-flex', alignItems: 'center', gap: '4px' } },
                    '圆角',
                    h('input', {
                      type: 'number',
                      min: 0,
                      max: 60,
                      step: 1,
                      style: { width: '48px' },
                      title: '圆角半径 rx（0=直角）',
                      value: String(primarySel.rx),
                      onChange: (e: { target: { value: string } }) => {
                        const n = Number(e.target.value)
                        if (Number.isFinite(n)) mutateSelectedStyle({ rx: n })
                      },
                    }),
                    h('button', {
                      type: 'button',
                      className: 'sw-mini' + (primarySel.rx === 0 ? ' on' : ''),
                      title: '一键切换直角 (rx=0) / 圆角 (rx=8)',
                      onClick: () => mutateSelectedStyle({ rx: primarySel.rx === 0 ? 8 : 0 }),
                    }, primarySel.rx === 0 ? '直角' : '设直角'),
                  )
                  : null,
                primarySel.tag === 'text'
                  ? h(UiSelectMenu, {
                    key: 'ff',
                    className: 'sw-svge-sel',
                    ariaLabel: '替换字体',
                    title: '替换字体',
                    value: matchFontPreset(primarySel.fontFamily),
                    options: [
                      { value: '', label: '字体:默认' },
                      ...SVG_FONT_OPTIONS.map((opt) => ({ value: opt.value, label: opt.label })),
                    ],
                    searchable: SVG_FONT_OPTIONS.length + 1 > 8,
                    searchPlaceholder: '搜索字体…',
                    menuMinWidth: 152,
                    onChange: (v: string) => {
                      if (v !== '') mutateSelectedStyle({ fontFamily: v })
                    },
                  })
                  : null,
                primarySel.tag === 'text'
                  ? h('span', { key: 'fs', style: { display: 'inline-flex', alignItems: 'center', gap: '4px' } },
                    h(UiSelectMenu, {
                      className: 'sw-svge-sel',
                      ariaLabel: '中文字号',
                      title: '中文字号对照（复用 COMMON_SIZE_OPTIONS）',
                      value: COMMON_SIZE_OPTIONS.some((o) => o.pt === primarySel.fontSize) ? String(primarySel.fontSize) : '',
                      options: [
                        { value: '', label: '中文字号' },
                        ...COMMON_SIZE_OPTIONS.map((opt) => ({ value: String(opt.pt), label: opt.label })),
                      ],
                      searchable: COMMON_SIZE_OPTIONS.length + 1 > 8,
                      searchPlaceholder: '搜索字号…',
                      menuMinWidth: 140,
                      onChange: (v: string) => {
                        const n = Number(v)
                        if (Number.isFinite(n) && n > 0) mutateSelectedStyle({ fontSize: n })
                      },
                    }),
                    h('input', {
                      type: 'number',
                      min: 8,
                      max: 72,
                      step: 0.5,
                      style: { width: '50px' },
                      title: '自定义字号数值',
                      value: String(primarySel.fontSize),
                      onChange: (e: { target: { value: string } }) => {
                        const n = Number(e.target.value)
                        if (Number.isFinite(n)) mutateSelectedStyle({ fontSize: n })
                      },
                    }),
                  )
                  : null,
                primarySel.tag === 'text'
                  ? h('button', {
                    key: 'fw',
                    type: 'button',
                    className: 'sw-mini' + (isBoldWeight(primarySel.fontWeight) ? ' on' : ''),
                    style: { fontWeight: 700 },
                    title: '加粗 (font-weight)',
                    onClick: () => mutateSelectedStyle({ fontWeight: isBoldWeight(primarySel.fontWeight) ? '400' : '700' }),
                  }, 'B')
                  : null,
                primarySel.tag === 'text'
                  ? h('button', { key: 'edtxt', type: 'button', className: 'sw-mini', onClick: () => startEditText(primarySel.uid) }, '编辑文字')
                  : null,
              ]
              : null,
          h('span', { className: 'sw-grow' }),
          h('button', { type: 'button', className: 'sw-mini', title: '复制选中图元 (Ctrl+C)', onClick: copySelected }, '复制'),
          h('button', {
            type: 'button',
            className: 'sw-mini',
            disabled: clipboardRef.current.snippets.length === 0,
            title: '粘贴图元 (Ctrl+V)',
            onClick: pasteCopied,
          }, '粘贴'),
          h('button', {
            type: 'button',
            className: 'sw-mini danger',
            title: '删除选中图元 (Del)',
            onClick: deleteSelected,
          }, '删除'),
        )
        : h('div', { className: 'sw-svge-hint' },
          '空白拖拽或滚轮平移 · Ctrl+滚轮缩放 · Ctrl+点击多选对齐 · 双击文字编辑 · 拖文字左右控点自动换行'),
      // 画布区
      h('div', {
        ref: stageRef,
        className: 'sw-svge-stage',
        style: {
          flex: 1,
          position: 'relative',
          overflow: 'hidden',
          cursor: isPanning ? 'grabbing' : (placingKind != null || navTool === 'multiselect' ? 'crosshair' : 'grab'),
          userSelect: 'none',
          touchAction: 'none',
        },
        onContextMenu: (e: MouseEvent) => {
          if (placingKind != null) {
            e.preventDefault()
            setPlacingKind(null)
            setPlacingDrag(null)
            setCursorSvg(null)
          }
        },
        onPointerDownCapture: (e: PointerEvent) => {
          const targetEl = e.target as HTMLElement | null
          if (targetEl?.closest?.('.sw-svge-txtcard, textarea') != null) return
          if (e.pointerType !== 'touch') return
          activePointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
          if (activePointersRef.current.size === 2) {
            rollbackUncommittedDrag()
            startPinchFromActivePointers()
            e.preventDefault()
            e.stopPropagation()
            return
          }
          if (activePointersRef.current.size > 2 || dragRef.current?.mode === 'pinch') {
            e.preventDefault()
            e.stopPropagation()
          }
        },
        onPointerMove: (e: PointerEvent) => {
          if (placingKind != null && dragRef.current == null && e.pointerType !== 'touch') {
            setCursorSvg(clientToSvgPoint(e.clientX, e.clientY))
          }
        },
        onPointerLeave: () => {
          if (dragRef.current?.mode !== 'place') setCursorSvg(null)
        },
        onPointerDown: (e: PointerEvent) => {
          const targetEl = e.target as HTMLElement | null
          if (targetEl?.closest?.('.sw-svge-txtcard, textarea') != null) return
          if (dragRef.current?.mode === 'pinch') return
          if (e.pointerType === 'touch' && !e.isPrimary) return
          if (editingTextUid != null) commitTextEdit()
          const isMouse = e.pointerType === 'mouse' || e.pointerType == null
          const isPrimary = isPrimaryPointerDown(e)
          const slop = getDragSlop(e.pointerType || 'mouse')
          if ((isMouse && e.button === 1) || e.altKey || (isPrimary && (navTool === 'pan' || spacePressed))) {
            e.preventDefault()
            setIsPanning(true)
            dragRef.current = {
              mode: 'pan',
              pointerId: e.pointerId,
              slop,
              startX: e.clientX,
              startY: e.clientY,
              origPanX: panRef.current.x,
              origPanY: panRef.current.y,
              moved: false,
              clearSelectionOnClick: false,
            }
            return
          }
          if (placingKind != null && isPrimary) {
            e.preventDefault()
            const pt = clientToSvgPoint(e.clientX, e.clientY)
            dragRef.current = {
              mode: 'place',
              pointerId: e.pointerId,
              pointerType: e.pointerType || 'mouse',
              slop: e.pointerType === 'touch' ? 6 : 5,
              kind: placingKind,
              startClientX: e.clientX,
              startClientY: e.clientY,
              startSvgX: pt.x,
              startSvgY: pt.y,
              curSvgX: pt.x,
              curSvgY: pt.y,
              moved: false,
            }
            setPlacingDrag({ startX: pt.x, startY: pt.y, curX: pt.x, curY: pt.y })
            return
          }
          if (!isPrimary) return
          if (e.shiftKey || e.ctrlKey || e.metaKey || navTool === 'multiselect') {
            e.preventDefault()
            const pt = clientToSvgPoint(e.clientX, e.clientY)
            dragRef.current = {
              mode: 'marquee',
              pointerId: e.pointerId,
              slop,
              startClientX: e.clientX,
              startClientY: e.clientY,
              startSvgX: pt.x,
              startSvgY: pt.y,
              curSvgX: pt.x,
              curSvgY: pt.y,
              moved: false,
              additive: true,
              baseUids: selUids,
            }
            return
          }
          e.preventDefault()
          setIsPanning(true)
          dragRef.current = {
            mode: 'pan',
            pointerId: e.pointerId,
            slop,
            startX: e.clientX,
            startY: e.clientY,
            origPanX: panRef.current.x,
            origPanY: panRef.current.y,
            moved: false,
            clearSelectionOnClick: true,
          }
        },
      },
        loading
          ? h('div', { className: 'sw-dim', style: { padding: '64px', textAlign: 'center' } }, '正在加载 SVG 画布…')
          : h('div', {
            className: 'sw-svge-artboard',
            style: {
              position: 'absolute',
              left: String(pan.x) + 'px',
              top: String(pan.y) + 'px',
              width: String(metrics.width) + 'px',
              height: String(metrics.height) + 'px',
              transform: `scale(${zoom})`,
              transformOrigin: '0 0',
              cursor: isPanning ? 'grabbing' : ((navTool === 'pan' || spacePressed) ? 'grab' : (placingKind != null || navTool === 'multiselect' ? 'crosshair' : 'default')),
            },
            onPointerDown: (e: PointerEvent) => {
              if (dragRef.current?.mode === 'pinch') return
              const isMouse = e.pointerType === 'mouse' || e.pointerType == null
              const isPrimary = isPrimaryPointerDown(e)
              if (placingKind != null || navTool === 'pan' || spacePressed || (isMouse && e.button === 1) || e.altKey || !isPrimary) return
              const root = svgElRef.current
              if (root == null) return
              const hit = findSelectableSvgNode(e.target, root)
              if (hit == null) return
              e.stopPropagation()
              if (editingTextUid != null) commitTextEdit()
              const uid = hit.getAttribute(SW_UID_ATTR)
              if (uid == null) return
              const isMulti = navTool === 'multiselect' || e.shiftKey || e.ctrlKey || e.metaKey
              let nextUids: string[]
              if (isMulti) {
                nextUids = selUids.includes(uid) ? selUids.filter((u) => u !== uid) : [...selUids, uid]
              } else if (selUids.includes(uid) && selUids.length > 1) {
                nextUids = selUids
              } else {
                nextUids = [uid]
              }
              setSelUids(nextUids)
              if (nextUids.length > 0) {
                dragRef.current = {
                  mode: 'move',
                  pointerId: e.pointerId,
                  pointerType: e.pointerType || 'mouse',
                  slop: getDragSlop(e.pointerType || 'mouse'),
                  hitUid: uid,
                  hitTag: hit.tagName.toLowerCase(),
                  fromMultiToggle: isMulti,
                  uids: nextUids,
                  startX: e.clientX,
                  startY: e.clientY,
                  lastX: e.clientX,
                  lastY: e.clientY,
                  beforeXml: serializeSvgDom(root),
                  moved: false,
                }
              }
            },
            onDoubleClick: (e: MouseEvent) => {
              if (placingKind != null || navTool === 'pan' || spacePressed) return
              const root = svgElRef.current
              if (root == null) return
              const hit = findSelectableSvgNode(e.target, root)
              if (hit != null && hit.tagName.toLowerCase() === 'text') {
                e.stopPropagation()
                const uid = hit.getAttribute(SW_UID_ATTR)
                if (uid != null) startEditText(uid)
              }
            },
          },
            // 原生 DOMParser 挂载容器（零 React 改写，100% 像素保真）
            h('div', { ref: svgHostRef, style: { width: '100%', height: '100%' } }),
            // 叠加选框、8 控制点与框选层
            h('svg', {
              width: metrics.width,
              height: metrics.height,
              viewBox: metrics.viewBox,
              style: {
                position: 'absolute',
                left: 0,
                top: 0,
                pointerEvents: 'none',
                overflow: 'visible',
              },
            }, renderOverlayHandles()),
          ),
        // 文字双击原地贴合输入框
        renderInPlaceTextEditor(),
      ),
    ),
    ),
    previewUrl !== ''
      ? h(ImageLightbox, {
        key: 'svg-editor-preview',
        src: previewUrl,
        alt: formatSvgDisplayTitle(props.rel),
        onClose: closePreview,
      })
      : null,
  ]
}
