/**
 * 版本管理历史 SVG / 图片可视化预览与统一对比画布模块（独立小模块，确保 versions.ts 严格 < 2,500 行）。
 *
 * 包含：
 *  1. 历史媒体快照解析与指纹工具（`collectVersionMediaMap`、`buildVersionMediaSha1Map`、`createVersionImageResolver`、`hasImageMediaSha1Diff`）；
 *  2. 纯粹的单版画布预览 `VersionSvgPreview`（棋盘/纯白底切换、自适应与缩放、点击放大看原图）；
 *  3. 融合进统一宽对比弹窗（`sw-sheet-cmp`）的独立图片/SVG 并排视觉对比面板 `VersionSvgComparePanel`。
 */
import { createElement as h, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { FloatingHoverPill } from './split-modal-shell.js'
import { UiButton, UiSegmented } from './ui-primitives.js'
import { UiSelectMenu } from './ui-select-menu.js'
import { AlertBanner } from './ui-shared.js'
import {
  computeFittedImageSize,
  computeSharedCurtainBoxSize,
  isSvgOutput,
  versionMediaUrl,
  type NaturalImageSize,
  type StageBoxSize,
  type VersionPreviewRow,
} from './version-media-logic.js'

export {
  buildVersionMediaSha1Map,
  collectVersionMediaMap,
  computeFittedImageSize,
  computeSharedCurtainBoxSize,
  createVersionImageResolver,
  findUnarchivedImageRels,
  hasImageMediaSha1Diff,
  isPreviewableImageOutput,
  isSvgOutput,
  normalizeClientMediaRel,
  versionMediaUrl,
  type NaturalImageSize,
  type StageBoxSize,
  type VersionMediaSnapItem,
  type VersionPreviewRow,
} from './version-media-logic.js'

export function fmtVersionBytes(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0 B'
  if (n < 1024) return String(n) + ' B'
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB'
  return (n / 1024 / 1024).toFixed(1) + ' MB'
}

export function fmtVersionAt(iso: string): string {
  if (iso === '') return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso.slice(0, 16)
  const p = (x: number): string => String(x).padStart(2, '0')
  return String(d.getFullYear()).slice(2) + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes())
}

function baseFileName(rel: string): string {
  const parts = String(rel ?? '').replace(/\\/g, '/').split('/')
  return parts[parts.length - 1] || rel
}

const OUTCOME_LABEL: Record<string, string> = {
  ok: 'AI生成', ai: 'AI改', manual: '人工改', import: '导入', restore: '回滚', check: '判定',
  init: '初始快照', save: '保存', switch: '切换模板',
}

export function versionOutcomeText(o: string): string {
  return OUTCOME_LABEL[o] ?? (o === '' ? '' : o)
}

/** 构造统一对比弹窗的版本下拉选项列表 */
export function buildCompareVersionOptions(
  versions: VersionPreviewRow[],
  currentN?: number,
  confirmedN?: number | null,
): Array<{ n: number; label: string }> {
  return [...versions]
    .sort((x, y) => y.n - x.n)
    .map((v) => ({
      n: v.n,
      label: 'v' + String(v.n)
        + ' · ' + fmtVersionAt(v.at)
        + ' · ' + versionOutcomeText(v.outcome)
        + (v.n === (currentN ?? 0) ? ' · 当前' : '')
        + (v.n === confirmedN ? ' · 已确认' : ''),
    }))
}

/** 通用全屏切换 SVG 图标（版本管理主顶栏与统一对比弹窗复用） */
export function renderFullscreenSvgIcon(isFullscreen: boolean): unknown {
  return isFullscreen
    ? h('svg', { width: 15, height: 15, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true' },
      h('path', { d: 'M6 2.5v3.5H2.5M10 2.5v3.5h3.5M6 13.5V10H2.5M10 13.5V10h3.5' }),
    )
    : h('svg', { width: 15, height: 15, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true' },
      h('path', { d: 'M2.5 6V2.5H6M13.5 6V2.5H10M2.5 10v3.5H6M13.5 10v3.5H10' }),
    )
}

export interface VersionSvgPreviewProps {
  dir: string
  unitId: string
  output: string
  selectedN: number
  versions: VersionPreviewRow[]
  onZoom: (src: string) => void
  compact?: boolean
}

/** 独立 .svg / 图片节点纯粹单版画布预览（棋盘/纯白底切换、自适应与缩放、点击放大看原图） */
export function VersionSvgPreview(props: VersionSvgPreviewProps): unknown {
  const [bgMode, setBgMode] = useState<'checker' | 'white'>('checker')
  const [zoomPct, setZoomPct] = useState<number>(0) // 0 = 自适应 fit
  const [failedUrl, setFailedUrl] = useState<string>('')

  const curRow = useMemo(
    () => props.versions.find((v) => v.n === props.selectedN) ?? null,
    [props.versions, props.selectedN],
  )

  useEffect(() => {
    setFailedUrl('')
  }, [props.dir, props.unitId, props.selectedN])

  if (props.selectedN <= 0 || curRow == null) {
    return h('div', { className: 'sw-vc-empty' }, '点选版本即可预览历史图像')
  }

  const curUrl = versionMediaUrl(props.dir, props.unitId, curRow.n, undefined, curRow.sha1)
  const isSvg = isSvgOutput(props.output)
  const stageBgCls = bgMode === 'checker' ? ' is-checker' : ' is-white'
  const fileLabel = baseFileName(props.output)
  const failed = failedUrl === curUrl
  const imgStyle = zoomPct > 0
    ? { width: String(zoomPct) + '%', maxWidth: 'none', maxHeight: 'none', cursor: 'zoom-in' }
    : { cursor: 'zoom-in' }

  const zoomControls = [
    h(UiButton, {
      key: 'fit',
      size: 'sm',
      variant: 'ghost',
      active: zoomPct === 0,
      onClick: () => setZoomPct(0),
    }, '自适应'),
    h(UiButton, {
      key: 'out',
      size: 'sm',
      variant: 'ghost',
      title: '缩小',
      ariaLabel: '缩小预览',
      onClick: () => setZoomPct((z) => Math.max(25, (z === 0 ? 100 : z) - 25)),
    }, '−'),
    h(UiButton, {
      key: 'pct',
      size: 'sm',
      variant: 'ghost',
      active: zoomPct === 100,
      onClick: () => setZoomPct(100),
    }, zoomPct === 0 ? '100%' : String(zoomPct) + '%'),
    h(UiButton, {
      key: 'in',
      size: 'sm',
      variant: 'ghost',
      title: '放大',
      ariaLabel: '放大预览',
      onClick: () => setZoomPct((z) => Math.min(300, (z === 0 ? 100 : z) + 25)),
    }, '+'),
  ]

  const bgSeg = h(UiSegmented<'checker' | 'white'>, {
    size: 'sm',
    role: 'group',
    ariaLabel: '画布背景',
    value: bgMode,
    options: [
      { value: 'checker', label: '棋盘底' },
      { value: 'white', label: '纯白底' },
    ],
    onChange: setBgMode,
  })

  return h('div', { className: 'sw-vc-svg-wrap' + (props.compact === true ? ' is-compact' : '') },
    props.compact === true
      ? h('div', { className: 'sw-vc-svg-bar' },
        h('span', { className: 'sw-hint' }, isSvg ? 'SVG 单版预览' : '图片单版预览'),
        h('span', { className: 'sw-grow' }),
        h('div', { className: 'sw-vc-svg-zoom', role: 'group', 'aria-label': '预览缩放' }, ...zoomControls),
        bgSeg,
      )
      : null,
    h('div', { className: 'sw-vc-svg-card is-single' },
      h('div', { className: 'sw-vc-svg-stage' + stageBgCls + (zoomPct > 0 ? ' is-zoomed' : '') },
        failed
          ? h('div', { className: 'sw-vc-svg-err' }, '图像加载失败，可点击上方「打开文件」查看原件')
          : h('img', {
            className: 'sw-vc-svg-img',
            src: curUrl,
            alt: fileLabel + ' v' + String(curRow.n),
            title: '点击放大查看原图',
            style: imgStyle,
            onClick: () => props.onZoom(curUrl),
            onError: () => setFailedUrl(curUrl),
          }),
      ),
      props.compact !== true
        ? h(FloatingHoverPill, { ariaLabel: '预览缩放与画布背景' },
          ...zoomControls,
          h('span', { className: 'sw-covlib-pillsep', 'aria-hidden': 'true' }),
          bgSeg,
        )
        : null,
      h('div', { className: 'sw-vc-svg-foot' },
        h('span', { className: 'sw-vc-svg-fname', title: props.output }, fileLabel + (isSvg ? '（SVG 矢量图）' : '')),
        h('span', { className: 'sw-hint' }, 'v' + String(curRow.n) + ' · ' + fmtVersionBytes(curRow.bytes) + ' · 点击图像放大'),
      ),
    ),
  )
}

export interface ImageComparePair {
  leftSrc: string
  rightSrc: string
  leftLabel: string
  rightLabel: string
  title?: string
  changed?: boolean
}

export interface VersionSvgComparePanelProps {
  dir: string
  unitId: string
  output: string
  title?: string
  leftVersion: number
  rightVersion: number
  versions: VersionPreviewRow[]
  versionOptions: Array<{ n: number; label: string }>
  onChangeLeft: (n: number) => void
  onChangeRight: (n: number) => void
  onSwap: () => void
  onZoom: (src: string) => void
  onComparePair?: (pair: ImageComparePair) => void
  onClose: () => void
  fullscreen?: boolean
  onToggleFullscreen?: () => void
  compact?: boolean
  compareNotice?: string
  headerExtra?: unknown
}

/** 独立 .svg / 图片节点统一宽对比弹窗面板（嵌入 sw-sheet-cmp，与正文 RedlineView 共用同一弹窗与顶栏交互） */
export function VersionSvgComparePanel(props: VersionSvgComparePanelProps): unknown {
  const [bgMode, setBgMode] = useState<'checker' | 'white'>('checker')
  const [failedUrls, setFailedUrls] = useState<Record<string, boolean>>({})

  const leftRow = useMemo(
    () => props.versions.find((v) => v.n === props.leftVersion) ?? null,
    [props.versions, props.leftVersion],
  )
  const rightRow = useMemo(
    () => props.versions.find((v) => v.n === props.rightVersion) ?? null,
    [props.versions, props.rightVersion],
  )

  useEffect(() => {
    setFailedUrls({})
  }, [props.dir, props.unitId])

  const fileLabel = baseFileName(props.output)
  const leftUrl = leftRow != null ? versionMediaUrl(props.dir, props.unitId, leftRow.n, undefined, leftRow.sha1) : ''
  const rightUrl = rightRow != null ? versionMediaUrl(props.dir, props.unitId, rightRow.n, undefined, rightRow.sha1) : ''
  const sameContent = leftRow != null && rightRow != null && leftRow.sha1 === rightRow.sha1
  const stageBgCls = bgMode === 'checker' ? ' is-checker' : ' is-white'
  const modalTitle = 'v' + String(props.leftVersion) + ' → v' + String(props.rightVersion) + ' 差异'
    + (props.title != null && props.title !== '' ? ' · ' + props.title : '')

  const canOpenPair = props.onComparePair != null && leftRow != null && rightRow != null && leftUrl !== '' && rightUrl !== ''
  const openComparePair = (): void => {
    if (!canOpenPair || leftRow == null || rightRow == null) return
    props.onComparePair!({
      leftSrc: leftUrl,
      rightSrc: rightUrl,
      leftLabel: 'v' + String(leftRow.n),
      rightLabel: 'v' + String(rightRow.n),
      title: fileLabel,
      changed: leftRow.sha1 !== rightRow.sha1,
    })
  }

  const renderSide = (row: VersionPreviewRow | null, url: string, tag: string): unknown => {
    if (row == null || url === '') {
      return h('div', { className: 'sw-vc-svg-card' },
        h('div', { className: 'sw-vc-svg-err' }, '未找到该版本图像'),
      )
    }
    const failed = failedUrls[url] === true
    return h('div', { className: 'sw-vc-svg-card' },
      h('div', { className: 'sw-vc-svg-card-h' },
        h('span', { className: 'sw-vc-svg-tag' }, tag),
        h('b', null, 'v' + String(row.n)),
        versionOutcomeText(row.outcome) !== '' ? h('span', { className: 'sw-hint' }, versionOutcomeText(row.outcome)) : null,
        row.at !== '' ? h('span', { className: 'sw-hint' }, fmtVersionAt(row.at)) : null,
        h('span', { className: 'sw-grow' }),
        h('span', { className: 'sw-hint' }, fmtVersionBytes(row.bytes)),
      ),
      h('div', { className: 'sw-vc-svg-stage' + stageBgCls },
        failed
          ? h('div', { className: 'sw-vc-svg-err' }, '图像加载失败')
          : h('img', {
            className: 'sw-vc-svg-img',
            src: url,
            alt: fileLabel + ' v' + String(row.n),
            title: canOpenPair ? '点击双图同步放大对比' : '点击放大查看原图',
            style: { cursor: 'zoom-in' },
            onClick: () => { if (canOpenPair) openComparePair(); else props.onZoom(url) },
            onError: () => setFailedUrls((prev) => (prev[url] ? prev : { ...prev, [url]: true })),
          }),
      ),
      row.note != null && row.note !== ''
        ? h('div', { className: 'sw-vc-svg-foot' }, h('span', { className: 'sw-hint' }, '备注：' + row.note))
        : null,
    )
  }

  return h('div', { className: 'sw-rl sw-vc-svg-wrap' + (props.compact === true ? ' is-compact' : '') },
    h('div', { className: 'sw-sheet-h sw-rl-compact-h' },
      h('span', { className: 'sw-sheet-t' }, modalTitle),
      h('span', { className: 'sw-grow' }),
      h('span', { className: 'sw-badge ' + (sameContent ? 'sw-badge-ok' : 'sw-badge-warn') },
        sameContent ? '两版完全一致' : '图面有变化'),
      h('div', { className: 'sw-nlm-vseg sw-vc-svg-bgseg', role: 'group', 'aria-label': '画布背景' },
        h('button', {
          type: 'button',
          className: bgMode === 'checker' ? 'on' : undefined,
          onClick: () => setBgMode('checker'),
        }, '棋盘底'),
        h('button', {
          type: 'button',
          className: bgMode === 'white' ? 'on' : undefined,
          onClick: () => setBgMode('white'),
        }, '纯白底'),
      ),
      props.headerExtra ?? null,
      props.onToggleFullscreen != null
        ? h('button', {
          type: 'button',
          className: 'sw-imp-fsbtn' + (props.fullscreen === true ? ' on' : ''),
          title: props.fullscreen === true ? '退出全屏 (Esc)' : '全屏对比',
          'aria-label': props.fullscreen === true ? '退出全屏 (Esc)' : '全屏对比',
          'aria-pressed': props.fullscreen === true,
          onClick: props.onToggleFullscreen,
        }, renderFullscreenSvgIcon(props.fullscreen === true))
        : null,
      h('button', {
        type: 'button',
        className: 'sw-x',
        title: '关闭',
        'aria-label': '关闭',
        onClick: props.onClose,
      }, '×'),
    ),
    props.compareNotice != null && props.compareNotice !== ''
      ? h(AlertBanner, { tone: 'warning', className: 'sw-rl-cmp-notice' }, props.compareNotice)
      : null,
    h('div', { className: 'sw-rl-grid sw-vc-svg-cmp-heads' },
      (() => {
        const versionSelectOptions = props.versionOptions.map((opt) => ({ value: String(opt.n), label: opt.label }))
        const searchableVersions = versionSelectOptions.length > 8
        return [
          h('div', { key: 'left', className: 'sw-rl-head left' },
            h('div', { className: 'sw-rl-head-pick' },
              h('span', { className: 'sw-rl-head-lbl' }, '基准'),
              h(UiSelectMenu, {
                className: 'sw-cmp-sel',
                ariaLabel: '基准版（左列）',
                value: String(props.leftVersion),
                options: versionSelectOptions,
                searchable: searchableVersions,
                searchPlaceholder: '搜索版本…',
                menuMinWidth: 180,
                onChange: (v: string) => {
                  const n = Number(v)
                  if (Number.isFinite(n) && n > 0) props.onChangeLeft(n)
                },
              }),
              h('button', {
                type: 'button',
                className: 'sw-mini sw-rl-swap',
                title: '互换左右两版',
                onClick: props.onSwap,
              }, '互换'),
            ),
          ),
          h('div', { key: 'right', className: 'sw-rl-head' },
            h('div', { className: 'sw-rl-head-pick' },
              h('span', { className: 'sw-rl-head-lbl' }, '对比'),
              h(UiSelectMenu, {
                className: 'sw-cmp-sel',
                ariaLabel: '对比版（右列）',
                value: String(props.rightVersion),
                options: versionSelectOptions,
                searchable: searchableVersions,
                searchPlaceholder: '搜索版本…',
                menuMinWidth: 180,
                onChange: (v: string) => {
                  const n = Number(v)
                  if (Number.isFinite(n) && n > 0) props.onChangeRight(n)
                },
              }),
            ),
          ),
        ]
      })(),
    ),
    h('div', { className: 'sw-vc-svg-cmp' },
      renderSide(leftRow, leftUrl, '基准版'),
      renderSide(rightRow, rightUrl, '对比版'),
    ),
  )
}

export interface ImageCompareLightboxProps {
  pair: ImageComparePair | null
  onClose: () => void
}

const IMGCMP_MIN_ZOOM = 25
const IMGCMP_MAX_ZOOM = 400
const IMGCMP_STEP = 25
const IMGCMP_PRESETS = [75, 150, 200] as const

function readImgNaturalSize(
  img: HTMLImageElement | null,
  prev: NaturalImageSize | null,
): NaturalImageSize | null {
  if (img == null) return prev
  const natW = img.naturalWidth
  const natH = img.naturalHeight
  if (Number.isFinite(natW) && Number.isFinite(natH) && natW > 0 && natH > 0) {
    return { width: natW, height: natH }
  }
  if (prev != null) return prev
  const w = img.width
  const h = img.height
  if (Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0) {
    return { width: w, height: h }
  }
  return null
}

/**
 * 全屏「双图同步对比灯箱」：
 *  - 模式 1（默认）：并排同步对比（50%/50% 等大视口，双向同步滚动 + 鼠标拖拽平移 + 基于自适应基准的等比缩放）；
 *  - 模式 2：卷帘叠图对比（两图在公共外接画布内等比重合叠放 + 可鼠标/触摸/键盘左右拖动的竖向对比滑竿）。
 */
export function ImageCompareLightbox(props: ImageCompareLightboxProps): unknown {
  const [mode, setMode] = useState<'split' | 'curtain'>('split')
  const [zoomPct, setZoomPct] = useState<number>(0) // 0 = 自适应 fit（100% 基准）
  const [bgMode, setBgMode] = useState<'white' | 'checker'>('white')
  const [splitPct, setSplitPct] = useState<number>(50)
  const [draggingPan, setDraggingPan] = useState<boolean>(false)
  const [draggingCurtain, setDraggingCurtain] = useState<boolean>(false)
  const [leftNat, setLeftNat] = useState<NaturalImageSize | null>(null)
  const [rightNat, setRightNat] = useState<NaturalImageSize | null>(null)
  const [stageInner, setStageInner] = useState<StageBoxSize | null>(null)

  const onCloseRef = useRef(props.onClose)
  onCloseRef.current = props.onClose
  const modeRef = useRef(mode)
  modeRef.current = mode
  const maskDownRef = useRef(false)
  const leftStageRef = useRef<HTMLDivElement | null>(null)
  const rightStageRef = useRef<HTMLDivElement | null>(null)
  const curtainStageRef = useRef<HTMLDivElement | null>(null)
  const curtainBoxRef = useRef<HTMLDivElement | null>(null)
  const syncingRef = useRef(false)
  const panRef = useRef<{
    active: boolean
    source: HTMLDivElement | null
    peer: HTMLDivElement | null
    startX: number
    startY: number
    startLeft: number
    startTop: number
  }>({ active: false, source: null, peer: null, startX: 0, startY: 0, startLeft: 0, startTop: 0 })
  const curtainDragRef = useRef(false)

  useEffect(() => {
    if (props.pair == null) return
    setMode('split')
    setZoomPct(0)
    setBgMode('white')
    setSplitPct(50)
    setDraggingPan(false)
    setDraggingCurtain(false)
    setLeftNat(null)
    setRightNat(null)
  }, [props.pair?.leftSrc, props.pair?.rightSrc])

  useEffect(() => {
    if (props.pair == null) {
      setStageInner(null)
      return
    }
    const el = mode === 'split' ? leftStageRef.current : curtainStageRef.current
    if (el == null) return
    const measure = (): void => {
      let padX = 40
      let padY = 58
      if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
        const cs = window.getComputedStyle(el)
        const pl = Number.parseFloat(cs.paddingLeft)
        const pr = Number.parseFloat(cs.paddingRight)
        const pt = Number.parseFloat(cs.paddingTop)
        const pb = Number.parseFloat(cs.paddingBottom)
        if (Number.isFinite(pl) && Number.isFinite(pr) && (pl > 0 || pr > 0)) padX = pl + pr
        if (Number.isFinite(pt) && Number.isFinite(pb) && (pt > 0 || pb > 0)) padY = pt + pb
      }
      const width = Math.max(0, Math.floor(el.clientWidth - padX))
      const height = Math.max(0, Math.floor(el.clientHeight - padY))
      setStageInner((prev) => (prev != null && prev.width === width && prev.height === height ? prev : { width, height }))
    }
    measure()
    let ro: ResizeObserver | null = null
    if (typeof ResizeObserver === 'function') {
      ro = new ResizeObserver(() => measure())
      ro.observe(el)
    }
    const onResize = (): void => measure()
    if (typeof window !== 'undefined') window.addEventListener('resize', onResize)
    return () => {
      if (ro != null) ro.disconnect()
      if (typeof window !== 'undefined') window.removeEventListener('resize', onResize)
    }
  }, [props.pair != null, mode])

  useEffect(() => {
    if (props.pair == null || typeof window === 'undefined') return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopImmediatePropagation()
        onCloseRef.current()
        return
      }
      if (modeRef.current === 'curtain') {
        if (e.key === 'ArrowLeft') {
          e.preventDefault()
          setSplitPct((p) => Math.max(0, p - (e.shiftKey ? 5 : 2)))
        } else if (e.key === 'ArrowRight') {
          e.preventDefault()
          setSplitPct((p) => Math.min(100, p + (e.shiftKey ? 5 : 2)))
        }
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => { window.removeEventListener('keydown', onKey, true) }
  }, [props.pair != null])

  const syncScroll = (src: HTMLDivElement | null, dst: HTMLDivElement | null): void => {
    if (src == null || dst == null || syncingRef.current) return
    syncingRef.current = true
    const maxSrcX = src.scrollWidth - src.clientWidth
    const maxDstX = dst.scrollWidth - dst.clientWidth
    const maxSrcY = src.scrollHeight - src.clientHeight
    const maxDstY = dst.scrollHeight - dst.clientHeight
    dst.scrollLeft = maxSrcX > 0 && maxDstX > 0
      ? (maxSrcX === maxDstX ? src.scrollLeft : Math.round((src.scrollLeft / maxSrcX) * maxDstX))
      : 0
    dst.scrollTop = maxSrcY > 0 && maxDstY > 0
      ? (maxSrcY === maxDstY ? src.scrollTop : Math.round((src.scrollTop / maxSrcY) * maxDstY))
      : 0
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => { syncingRef.current = false })
    } else {
      syncingRef.current = false
    }
  }

  const updateCurtainFromClientX = (clientX: number): void => {
    const box = curtainBoxRef.current
    if (box == null) return
    const rect = box.getBoundingClientRect()
    if (rect.width <= 0) return
    const pct = ((clientX - rect.left) / rect.width) * 100
    setSplitPct(Math.max(0, Math.min(100, Math.round(pct * 10) / 10)))
  }

  useEffect(() => {
    if (props.pair == null || typeof window === 'undefined') return
    const onMove = (e: MouseEvent): void => {
      if (curtainDragRef.current) {
        updateCurtainFromClientX(e.clientX)
        return
      }
      const pan = panRef.current
      if (!pan.active || pan.source == null) return
      pan.source.scrollLeft = pan.startLeft - (e.clientX - pan.startX)
      pan.source.scrollTop = pan.startTop - (e.clientY - pan.startY)
      if (pan.peer != null) syncScroll(pan.source, pan.peer)
    }
    const onTouchMove = (e: TouchEvent): void => {
      if (!curtainDragRef.current || e.touches.length === 0) return
      e.preventDefault()
      updateCurtainFromClientX(e.touches[0].clientX)
    }
    const onUp = (): void => {
      if (curtainDragRef.current) {
        curtainDragRef.current = false
        setDraggingCurtain(false)
      }
      if (panRef.current.active) {
        panRef.current.active = false
        panRef.current.source = null
        panRef.current.peer = null
        setDraggingPan(false)
      }
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
    window.addEventListener('touchmove', onTouchMove, { passive: false })
    window.addEventListener('touchend', onUp)
    return () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
      window.removeEventListener('touchmove', onTouchMove)
      window.removeEventListener('touchend', onUp)
    }
  }, [props.pair != null])

  if (props.pair == null) return null

  const pair = props.pair
  const stepZoom = (delta: number): void => {
    setZoomPct((cur) => {
      const base = cur <= 0 ? 100 : cur
      const next = Math.max(IMGCMP_MIN_ZOOM, Math.min(IMGCMP_MAX_ZOOM, base + delta))
      return next === 100 ? 0 : next
    })
  }
  const onStageWheel = (e: { ctrlKey: boolean; metaKey: boolean; deltaY: number; preventDefault(): void }): void => {
    if (!e.ctrlKey && !e.metaKey) return
    e.preventDefault()
    stepZoom(e.deltaY < 0 ? IMGCMP_STEP : -IMGCMP_STEP)
  }
  const beginPan = (
    e: { button: number; clientX: number; clientY: number; preventDefault(): void },
    source: HTMLDivElement | null,
    peer: HTMLDivElement | null,
  ): void => {
    if (e.button !== 0 || source == null) return
    if (source.scrollWidth <= source.clientWidth && source.scrollHeight <= source.clientHeight) return
    e.preventDefault()
    panRef.current = {
      active: true,
      source,
      peer,
      startX: e.clientX,
      startY: e.clientY,
      startLeft: source.scrollLeft,
      startTop: source.scrollTop,
    }
    setDraggingPan(true)
  }

  const handleLeftImgLoad = (e: { currentTarget: HTMLImageElement }): void => {
    const img = e.currentTarget
    setLeftNat((prev) => {
      const next = readImgNaturalSize(img, prev)
      if (next == null) return prev
      return prev != null && prev.width === next.width && prev.height === next.height ? prev : next
    })
  }
  const handleRightImgLoad = (e: { currentTarget: HTMLImageElement }): void => {
    const img = e.currentTarget
    setRightNat((prev) => {
      const next = readImgNaturalSize(img, prev)
      if (next == null) return prev
      return prev != null && prev.width === next.width && prev.height === next.height ? prev : next
    })
  }

  const stageBgCls = bgMode === 'checker' ? ' is-checker' : ' is-white'
  const dragCls = draggingPan ? ' is-dragging' : ''
  const leftSize = mode === 'split' && stageInner != null
    ? computeFittedImageSize(stageInner, leftNat, zoomPct)
    : null
  const rightSize = mode === 'split' && stageInner != null
    ? computeFittedImageSize(stageInner, rightNat, zoomPct)
    : null
  const curtainBoxSize = mode === 'curtain' && stageInner != null
    ? computeSharedCurtainBoxSize(stageInner, leftNat, rightNat, zoomPct)
    : null
  const isSizePannable = (size: { width: number; height: number } | null): boolean =>
    size != null && stageInner != null && (size.width > stageInner.width || size.height > stageInner.height)
  const leftPannableCls = isSizePannable(leftSize) ? ' is-pannable' : ''
  const rightPannableCls = isSizePannable(rightSize) ? ' is-pannable' : ''
  const curtainPannableCls = isSizePannable(curtainBoxSize) ? ' is-pannable' : ''
  const leftImgStyle = leftSize != null
    ? { width: String(leftSize.width) + 'px', height: String(leftSize.height) + 'px', maxWidth: 'none', maxHeight: 'none' }
    : undefined
  const rightImgStyle = rightSize != null
    ? { width: String(rightSize.width) + 'px', height: String(rightSize.height) + 'px', maxWidth: 'none', maxHeight: 'none' }
    : undefined
  const curtainBoxStyle = curtainBoxSize != null
    ? { width: String(curtainBoxSize.width) + 'px', height: String(curtainBoxSize.height) + 'px', maxWidth: 'none', maxHeight: 'none' }
    : undefined

  const maskEl = h('div', {
    className: 'sw-vc-imgcmp-mask',
    role: 'dialog',
    'aria-modal': 'true',
    'aria-label': (pair.title ? pair.title + ' · ' : '') + pair.leftLabel + ' → ' + pair.rightLabel + ' 双图同步对比',
    onMouseDown: (e: { target: unknown; currentTarget: unknown }) => {
      maskDownRef.current = e.target === e.currentTarget
    },
    onClick: (e: { target: unknown; currentTarget: unknown }) => {
      const hit = maskDownRef.current && e.target === e.currentTarget
      maskDownRef.current = false
      if (hit) props.onClose()
    },
  },
    h('div', {
      className: 'sw-vc-imgcmp-box',
      onClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
    },
      h('div', { className: 'sw-vc-imgcmp-bar' },
        h('div', { className: 'sw-vc-imgcmp-titlewrap' },
          h('span', { className: 'sw-vc-imgcmp-title', title: pair.title ?? '' }, pair.title || '双图同步对比'),
          h('span', { className: 'sw-vc-imgcmp-ver' }, pair.leftLabel + ' → ' + pair.rightLabel),
          pair.changed !== undefined
            ? h('span', { className: 'sw-vc-imgcmp-badge ' + (pair.changed ? 'is-changed' : 'is-same') },
              pair.changed ? '图面有变化' : '两版一致')
            : null,
        ),
        h('div', { className: 'sw-vc-imgcmp-tools' },
          h('div', { className: 'sw-vc-imgcmp-seg', role: 'group', 'aria-label': '双图对比模式' },
            h('button', {
              type: 'button',
              className: mode === 'split' ? 'on' : undefined,
              onClick: () => setMode('split'),
            }, '并排同步'),
            h('button', {
              type: 'button',
              className: mode === 'curtain' ? 'on' : undefined,
              onClick: () => setMode('curtain'),
            }, '卷帘叠图'),
          ),
          h('div', { className: 'sw-vc-imgcmp-zoom', role: 'group', 'aria-label': '同步缩放' },
            h('button', {
              type: 'button',
              className: 'sw-vc-imgcmp-btn' + (zoomPct === 0 ? ' on' : ''),
              title: '自适应（100% 基准）',
              onClick: () => setZoomPct(0),
            }, '自适应'),
            h('button', {
              type: 'button',
              className: 'sw-vc-imgcmp-btn',
              title: '缩小 25%',
              onClick: () => stepZoom(-IMGCMP_STEP),
            }, '−'),
            ...IMGCMP_PRESETS.map((pct) => h('button', {
              key: 'z' + String(pct),
              type: 'button',
              className: 'sw-vc-imgcmp-btn' + (zoomPct === pct ? ' on' : ''),
              onClick: () => setZoomPct(pct),
            }, String(pct) + '%')),
            h('button', {
              type: 'button',
              className: 'sw-vc-imgcmp-btn',
              title: '放大 25%',
              onClick: () => stepZoom(IMGCMP_STEP),
            }, '+'),
            zoomPct > 0 && !IMGCMP_PRESETS.includes(zoomPct as (typeof IMGCMP_PRESETS)[number])
              ? h('span', { className: 'sw-vc-imgcmp-zval' }, String(zoomPct) + '%')
              : null,
          ),
          h('div', { className: 'sw-vc-imgcmp-seg', role: 'group', 'aria-label': '画布底色' },
            h('button', {
              type: 'button',
              className: bgMode === 'white' ? 'on' : undefined,
              onClick: () => setBgMode('white'),
            }, '白底'),
            h('button', {
              type: 'button',
              className: bgMode === 'checker' ? 'on' : undefined,
              onClick: () => setBgMode('checker'),
            }, '棋盘底'),
          ),
          h('button', {
            type: 'button',
            className: 'sw-vc-imgcmp-close',
            title: '关闭双图对比 (Esc)',
            'aria-label': '关闭双图对比',
            onClick: () => props.onClose(),
          }, '×'),
        ),
      ),
      mode === 'split'
        ? h('div', { className: 'sw-vc-imgcmp-split' },
          h('div', { className: 'sw-vc-imgcmp-pane' },
            h('div', { className: 'sw-vc-imgcmp-corner is-left' }, '旧版 · ' + pair.leftLabel),
            h('div', {
              ref: leftStageRef,
              className: 'sw-vc-imgcmp-stage' + stageBgCls + leftPannableCls + dragCls,
              onScroll: () => syncScroll(leftStageRef.current, rightStageRef.current),
              onWheel: onStageWheel,
              onMouseDown: (e: { button: number; clientX: number; clientY: number; preventDefault(): void }) =>
                beginPan(e, leftStageRef.current, rightStageRef.current),
            },
              h('img', {
                className: 'sw-vc-imgcmp-img',
                src: pair.leftSrc,
                alt: (pair.title || '旧版图像') + ' ' + pair.leftLabel,
                draggable: false,
                style: leftImgStyle,
                onLoad: handleLeftImgLoad,
              }),
            ),
          ),
          h('div', { className: 'sw-vc-imgcmp-pane' },
            h('div', { className: 'sw-vc-imgcmp-corner is-right' }, '新版 · ' + pair.rightLabel),
            h('div', {
              ref: rightStageRef,
              className: 'sw-vc-imgcmp-stage' + stageBgCls + rightPannableCls + dragCls,
              onScroll: () => syncScroll(rightStageRef.current, leftStageRef.current),
              onWheel: onStageWheel,
              onMouseDown: (e: { button: number; clientX: number; clientY: number; preventDefault(): void }) =>
                beginPan(e, rightStageRef.current, leftStageRef.current),
            },
              h('img', {
                className: 'sw-vc-imgcmp-img',
                src: pair.rightSrc,
                alt: (pair.title || '新版图像') + ' ' + pair.rightLabel,
                draggable: false,
                style: rightImgStyle,
                onLoad: handleRightImgLoad,
              }),
            ),
          ),
        )
        : h('div', { className: 'sw-vc-imgcmp-curtain-wrap' },
          h('div', { className: 'sw-vc-imgcmp-corner is-left' }, '旧版 · ' + pair.leftLabel),
          h('div', { className: 'sw-vc-imgcmp-corner is-right' }, '新版 · ' + pair.rightLabel),
          h('div', {
            ref: curtainStageRef,
            className: 'sw-vc-imgcmp-stage sw-vc-imgcmp-curtain-stage' + stageBgCls + curtainPannableCls + dragCls,
            onWheel: onStageWheel,
            onMouseDown: (e: { button: number; clientX: number; clientY: number; preventDefault(): void }) =>
              beginPan(e, curtainStageRef.current, null),
          },
            h('div', {
              ref: curtainBoxRef,
              className: 'sw-vc-imgcmp-curtain-box'
                + (curtainBoxSize != null ? ' has-size' : '')
                + (draggingCurtain ? ' is-dragging' : ''),
              style: curtainBoxStyle,
            },
              h('img', {
                className: 'sw-vc-imgcmp-curtain-img is-base',
                src: pair.leftSrc,
                alt: (pair.title || '旧版图像') + ' ' + pair.leftLabel,
                draggable: false,
                onLoad: handleLeftImgLoad,
              }),
              h('img', {
                className: 'sw-vc-imgcmp-curtain-img is-overlay' + stageBgCls,
                src: pair.rightSrc,
                alt: (pair.title || '新版图像') + ' ' + pair.rightLabel,
                draggable: false,
                style: { clipPath: 'inset(0 0 0 ' + String(splitPct) + '%)' },
                onLoad: handleRightImgLoad,
              }),
              h('div', {
                className: 'sw-vc-imgcmp-divider',
                style: { left: String(splitPct) + '%' },
                role: 'slider',
                tabIndex: 0,
                'aria-label': '拖动对比滑竿（左旧版 / 右新版）',
                'aria-valuemin': 0,
                'aria-valuemax': 100,
                'aria-valuenow': Math.round(splitPct),
                onMouseDown: (e: { stopPropagation(): void; preventDefault(): void; clientX: number }) => {
                  e.stopPropagation()
                  e.preventDefault()
                  curtainDragRef.current = true
                  setDraggingCurtain(true)
                  updateCurtainFromClientX(e.clientX)
                },
                onTouchStart: (e: { stopPropagation(): void; touches: { length: number; [0]: { clientX: number } } }) => {
                  e.stopPropagation()
                  if (e.touches.length === 0) return
                  curtainDragRef.current = true
                  setDraggingCurtain(true)
                  updateCurtainFromClientX(e.touches[0].clientX)
                },
              },
                h('span', { className: 'sw-vc-imgcmp-handle', 'aria-hidden': 'true' }, '⇄'),
              ),
            ),
          ),
        ),
      h('div', { className: 'sw-vc-imgcmp-foot' },
        mode === 'split'
          ? '提示：放大后可在任意一侧滚轮或鼠标拖拽平移，左右视口自动同步对齐 · Ctrl/Cmd + 滚轮同步缩放 · Esc 关闭'
          : '提示：左右拖动中间滑竿或按 ← / → 键对比两版叠图差异（左旧版 / 右新版）· Ctrl/Cmd + 滚轮缩放 · Esc 关闭',
      ),
    ),
  )
  return typeof document !== 'undefined' && document.body != null
    ? createPortal(maskEl, document.body)
    : maskEl
}
