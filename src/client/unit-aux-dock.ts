/**
 * 节点详情动态辅助胶囊与点击放大浮窗模块（Prompt 595 / Prompt 597）：
 * 统一承接单节点的「AI审查」「AI建议」「节点批注」状态计算、右侧锚点对齐定位、
 * 紧凑胶囊触发条与支持钉住、自由拖拽移动、四向边角自由缩放的 Portal 动态浮窗。
 */
import { createElement as h, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { API, apiPost } from './http.js'
import { fmtStamp, type Node } from './ui-shared.js'
import {
  addProjectComment,
  commentSourceKey,
  commentSourceLabel,
  deleteProjectComment,
  fetchProjectComments,
  formatCommentDate,
  updateProjectCommentStatus,
  type ProjectCommentView,
} from './comments-shared.js'
import { isModKey, shortcutKeyOf } from './editor-shortcuts.js'
import { splitPendingTips } from '../pendingtips.js'

export type AuxPillTone = 'ok' | 'warn' | 'info' | 'muted'
export type AuxTabKey = 'review' | 'tips' | 'comments'
export type AuxResizeEdge = 'left' | 'bottom' | 'bottom-left' | 'bottom-right'

export interface AuxPillState {
  key: AuxTabKey
  visible: boolean
  tone: AuxPillTone
  label: string
  badge: string
  count: number
  hasDetails: boolean
  summary: string
}

export interface AuxPillStatesResult {
  review: AuxPillState
  tips: AuxPillState
  comments: AuxPillState
  list: AuxPillState[]
  visibleList: AuxPillState[]
}

export interface ResolveAuxPillStatesInput {
  isForm: boolean
  review?: Node['review']
  ai?: string | null
  tips?: string[]
  comments?: ProjectCommentView[]
  dir?: string
  nodeId?: string
}

export interface AuxAnchorRect {
  left: number
  right: number
  top: number
  bottom: number
  width?: number
  height?: number
}

export interface AuxViewportSize {
  width: number
  height: number
}

export interface AuxPopoverRectOpts {
  isMobile?: boolean
  preferredWidth?: number
  preferredMaxHeightCap?: number
  preferredMaxHeightRatio?: number
}

export interface AuxPopoverContentSizingInput {
  tab: AuxTabKey
  itemCount: number
  charCount: number
}

export interface AuxPopoverContentSizing {
  preferredWidth: number
  preferredMaxHeightRatio: number
  preferredMaxHeightCap: number
}

export interface AuxPopoverRect {
  left: number
  top: number
  width: number
  maxHeight: number
  originX: string
  originY: string
}

export interface AuxPopoverBox {
  left: number
  top: number
  width: number
  height: number
}

const REVIEW_SKIP_REASON_TEXT: Record<string, string> = {
  'no-points': '无需审核',
  'host-full': '名额不足',
  disabled: '审核未开启',
  timeout: '审核超时',
  error: '审核失败',
  stale: '审核结果已过期',
  upload: '产物上传（未审）',
}

/**
 * 纯函数：根据当前节点状态解析「AI审查 / AI建议 / 节点批注」三项紧凑胶囊的可见性、色调、标签与角标。
 */
export function resolveAuxPillStates(input: ResolveAuxPillStatesInput): AuxPillStatesResult {
  const rv = input.review ?? null
  const st = rv?.state
  const items = Array.isArray(rv?.items) ? rv.items : []
  const aiText = typeof input.ai === 'string' ? input.ai : ''
  const hasAiText = aiText.trim() !== ''

  let reviewState: AuxPillState
  if (input.isForm || (st == null && items.length === 0 && !hasAiText)) {
    reviewState = {
      key: 'review',
      visible: false,
      tone: 'muted',
      label: 'AI审查',
      badge: '',
      count: 0,
      hasDetails: false,
      summary: '',
    }
  } else {
    const hasDetails = items.length > 0 || (hasAiText && st !== 'passed')
    let tone: AuxPillTone = 'muted'
    let badge = ''
    let count = 0
    let summary = '通过'

    if (st === 'running') {
      tone = 'info'
      badge = '审核中'
      summary = '审核中…'
    } else if (st === 'error') {
      tone = 'warn'
      badge = items.length > 0 ? String(items.length) : '失败'
      count = items.length
      summary = rv?.error != null && rv.error.trim() !== ''
        ? '审核失败：' + rv.error.trim()
        : '审核失败'
    } else if (st === 'skipped') {
      tone = 'muted'
      summary = rv?.reason === 'no-points'
        ? '无需审核'
        : '未审核（' + (REVIEW_SKIP_REASON_TEXT[String(rv?.reason)] ?? '未跑') + '）'
    } else if (rv?.pass === false) {
      tone = 'warn'
      badge = items.length > 0 ? String(items.length) : '未通过'
      count = items.length
      summary = items.length > 0 ? '提出 ' + String(items.length) + ' 条意见' : '审核未通过'
    } else if (items.length > 0) {
      tone = 'ok'
      badge = String(items.length)
      count = items.length
      summary = '通过 · 附 ' + String(items.length) + ' 条建议'
    } else if (st === 'passed') {
      tone = 'muted'
      summary = '通过'
    } else {
      tone = 'warn'
      badge = '1'
      count = 1
      summary = '审核意见'
    }

    reviewState = {
      key: 'review',
      visible: true,
      tone,
      label: 'AI审查',
      badge,
      count,
      hasDetails,
      summary,
    }
  }

  const tips = Array.isArray(input.tips) ? input.tips : []
  const tipsState: AuxPillState = tips.length === 0
    ? {
      key: 'tips',
      visible: false,
      tone: 'muted',
      label: 'AI建议',
      badge: '',
      count: 0,
      hasDetails: false,
      summary: '',
    }
    : {
      key: 'tips',
      visible: true,
      tone: 'warn',
      label: 'AI建议',
      badge: String(tips.length),
      count: tips.length,
      hasDetails: true,
      summary: String(tips.length) + ' 条待确认',
    }

  const comments = Array.isArray(input.comments) ? input.comments : []
  const commentsVisible = (input.dir ?? '') !== '' && (input.nodeId ?? '') !== ''
  const totalCount = comments.length
  const openCount = comments.filter((c) => c.status !== 'closed').length
  let commentsState: AuxPillState
  if (!commentsVisible) {
    commentsState = {
      key: 'comments',
      visible: false,
      tone: 'muted',
      label: '节点批注',
      badge: '',
      count: 0,
      hasDetails: false,
      summary: '',
    }
  } else if (openCount > 0) {
    commentsState = {
      key: 'comments',
      visible: true,
      tone: 'warn',
      label: '节点批注',
      badge: String(openCount),
      count: openCount,
      hasDetails: true,
      summary: '未处理 ' + String(openCount) + ' / 共 ' + String(totalCount),
    }
  } else if (totalCount > 0) {
    commentsState = {
      key: 'comments',
      visible: true,
      tone: 'ok',
      label: '节点批注',
      badge: String(totalCount),
      count: totalCount,
      hasDetails: true,
      summary: '已全部处理（共 ' + String(totalCount) + ' 条）',
    }
  } else {
    commentsState = {
      key: 'comments',
      visible: true,
      tone: 'muted',
      label: '节点批注',
      badge: '',
      count: 0,
      hasDetails: false,
      summary: '暂无批注',
    }
  }

  const list = [reviewState, tipsState, commentsState]
  return {
    review: reviewState,
    tips: tipsState,
    comments: commentsState,
    list,
    visibleList: list.filter((x) => x.visible),
  }
}

const LEADING_REVIEW_ORDINAL_RE = /^(?:[（(]\s*\d{1,3}\s*[）)]|\d{1,3}(?:[.．](?!\d)|[、)）]))\s*/

/**
 * 纯函数：剥离 AI 审查条目开头自带的冗余序号前缀（如 `1.`、`2、`、`1)`、`（3）`、`01.`），
 * 同时严格保留多级章节号（如 `1.2.3 总体设计`）与年份（如 `2026 年政策文件`）；
 * 若剥离后为空串，则回退原修剪文本避免吞掉有效内容。
 */
export function stripLeadingReviewOrdinal(raw: string): string {
  const trimmed = String(raw ?? '').trim()
  if (trimmed === '') return ''
  const stripped = trimmed.replace(LEADING_REVIEW_ORDINAL_RE, '').trim()
  return stripped === '' ? trimmed : stripped
}

/**
 * 纯函数：根据当前激活页签的条目数与总字符体量，自动计算紧凑 / 标准 / 舒展 / 宽适四档推荐尺寸。
 */
export function resolveAuxPopoverContentSizing(input: AuxPopoverContentSizingInput): AuxPopoverContentSizing {
  const items = Math.max(0, Math.floor(Number(input.itemCount) || 0))
  const chars = Math.max(0, Math.floor(Number(input.charCount) || 0))
  if (items === 0 && chars <= 40) {
    return { preferredWidth: 420, preferredMaxHeightCap: 420, preferredMaxHeightRatio: 0.60 }
  }
  if (items >= 4 || chars > 520) {
    return { preferredWidth: 680, preferredMaxHeightCap: 720, preferredMaxHeightRatio: 0.80 }
  }
  if (items >= 3 || chars > 220) {
    return { preferredWidth: 580, preferredMaxHeightCap: 640, preferredMaxHeightRatio: 0.75 }
  }
  return { preferredWidth: 500, preferredMaxHeightCap: 540, preferredMaxHeightRatio: 0.68 }
}

/**
 * 纯函数：根据右侧胶囊区锚点、视口尺寸与内容推荐尺寸计算浮窗默认靠右安全定位与缩放原点。
 */
export function computeAuxPopoverRect(
  anchorRect: AuxAnchorRect,
  viewport: AuxViewportSize,
  opts?: AuxPopoverRectOpts,
): AuxPopoverRect {
  const vw = Math.max(240, Math.round(Number.isFinite(viewport.width) ? viewport.width : 1280))
  const vh = Math.max(240, Math.round(Number.isFinite(viewport.height) ? viewport.height : 800))
  const mobile = opts?.isMobile === true || vw <= 640
  const prefW = opts?.preferredWidth != null && Number.isFinite(opts.preferredWidth)
    ? Math.round(opts.preferredWidth)
    : 480
  const prefMaxHCap = opts?.preferredMaxHeightCap != null && Number.isFinite(opts.preferredMaxHeightCap)
    ? Math.round(opts.preferredMaxHeightCap)
    : 460
  const prefMaxHRatio = opts?.preferredMaxHeightRatio != null && Number.isFinite(opts.preferredMaxHeightRatio)
    ? opts.preferredMaxHeightRatio
    : 0.62

  let width: number
  let left: number
  if (mobile) {
    const margin = 10
    width = Math.max(220, vw - margin * 2)
    left = Math.max(margin, Math.round((vw - width) / 2))
  } else {
    const margin = 12
    const targetW = Math.max(320, prefW)
    width = Math.max(260, Math.min(targetW, vw - margin * 2))
    const rawLeft = Math.round(anchorRect.right - width)
    left = Math.max(margin, Math.min(rawLeft, vw - margin - width))
  }

  const gap = 6
  const topMargin = 12
  const bottomMargin = 14
  const belowTop = Math.round(anchorRect.bottom + gap)
  const availBelow = vh - belowTop - bottomMargin
  const availAbove = Math.round(anchorRect.top - gap) - topMargin
  const idealMaxH = Math.min(prefMaxHCap, Math.round(vh * prefMaxHRatio))

  let top: number
  let maxHeight: number
  let originY: string
  if (availBelow >= 220 || availBelow >= availAbove) {
    top = Math.max(topMargin, Math.min(belowTop, vh - bottomMargin - 140))
    maxHeight = Math.max(140, Math.min(idealMaxH, vh - top - bottomMargin))
    originY = 'top'
  } else {
    maxHeight = Math.max(140, Math.min(idealMaxH, Math.max(140, availAbove)))
    top = Math.max(topMargin, Math.round(anchorRect.top - gap - maxHeight))
    originY = 'bottom'
  }

  // 缩放原点默认贴近右侧胶囊基准线，避免切不同胶囊时动画起点跳动
  const relX = Math.max(16, Math.min(width - 16, Math.round(anchorRect.right - 24 - left)))
  const originX = String(relX) + 'px'

  return { left, top, width, maxHeight, originX, originY }
}

/**
 * 纯函数：将自由拖拽移动中的浮窗坐标钳制在安全可视区内（左右保留 ≥8px，顶部 ≥8px，底部至少露出 44px 顶栏）。
 */
export function clampAuxPopoverDragPos(
  left: number,
  top: number,
  size: { width: number; height: number },
  viewport: AuxViewportSize,
): { left: number; top: number } {
  const vw = Math.max(240, Math.round(Number.isFinite(viewport.width) ? viewport.width : 1280))
  const vh = Math.max(240, Math.round(Number.isFinite(viewport.height) ? viewport.height : 800))
  const margin = 8
  const minVisibleHeader = 44
  const w = Math.max(120, Math.round(Number.isFinite(size.width) ? size.width : 480))
  const maxLeft = Math.max(margin, vw - margin - w)
  const clampedLeft = w <= vw - margin * 2
    ? Math.max(margin, Math.min(Math.round(left), maxLeft))
    : Math.max(vw - margin - w, Math.min(Math.round(left), margin))
  const maxTop = Math.max(margin, vh - minVisibleHeader)
  const clampedTop = Math.max(margin, Math.min(Math.round(top), maxTop))
  return { left: clampedLeft, top: clampedTop }
}

/**
 * 纯函数：沿左/下/左下/右下四向自由缩放浮窗尺寸并严守对边锚定与视口边界约束。
 */
export function clampAuxPopoverResize(
  startRect: AuxPopoverBox,
  delta: { dx: number; dy: number },
  edge: AuxResizeEdge,
  viewport: AuxViewportSize,
): AuxPopoverBox {
  const vw = Math.max(340, Math.round(Number.isFinite(viewport.width) ? viewport.width : 1280))
  const vh = Math.max(260, Math.round(Number.isFinite(viewport.height) ? viewport.height : 800))
  const margin = 8
  const minW = 320
  const maxW = Math.max(minW, Math.min(920, vw - 20))
  const minH = 140
  const maxH = Math.max(minH, Math.min(Math.round(vh * 0.86), vh - 24))

  let left = Math.round(startRect.left)
  let top = Math.round(startRect.top)
  let width = Math.round(startRect.width)
  let height = Math.round(startRect.height)

  if (edge === 'left' || edge === 'bottom-left') {
    const rightEdge = Math.round(startRect.left + startRect.width)
    const maxAllowedW = Math.min(maxW, Math.max(minW, rightEdge - margin))
    width = Math.max(minW, Math.min(maxAllowedW, Math.round(startRect.width - delta.dx)))
    left = Math.max(margin, rightEdge - width)
  } else if (edge === 'bottom-right') {
    const maxAllowedW = Math.min(maxW, Math.max(minW, vw - margin - left))
    width = Math.max(minW, Math.min(maxAllowedW, Math.round(startRect.width + delta.dx)))
  } else {
    width = Math.max(minW, Math.min(maxW, width))
    left = Math.max(margin, Math.min(left, Math.max(margin, vw - margin - width)))
  }

  if (edge === 'bottom' || edge === 'bottom-left' || edge === 'bottom-right') {
    const maxAllowedH = Math.min(maxH, Math.max(minH, vh - margin - top))
    height = Math.max(minH, Math.min(maxAllowedH, Math.round(startRect.height + delta.dy)))
  } else {
    // 仅横向拉宽左边缘时保持当前高度不被强行撑大或压缩
    top = Math.max(margin, Math.min(top, Math.max(margin, vh - 44)))
  }

  return { left, top, width, height }
}

/** V1.0：手动重试一次审稿（只对 skipped / error 的节点）。 */
export function RetryReviewButton(props: { dir: string; id: string; toast: (s: string) => void; onDone?: () => void }): unknown {
  const [busy, setBusy] = useState(false)
  const onClick = (): void => {
    if (busy) return
    setBusy(true)
    void apiPost<{ ok?: boolean; error?: string }>(API + '/unit/review', { dialog: props.dir, id: props.id })
      .then((j) => {
        if (j.ok !== true) throw new Error(j.error ?? '重试失败')
        props.toast('已重新发起审核')
        props.onDone?.()
      })
      .catch((err: unknown) => props.toast('重试失败：' + (err instanceof Error ? err.message : String(err))))
      .finally(() => setBusy(false))
  }
  return h('button', {
    type: 'button',
    className: 'sw-mini sw-infobar-btn',
    disabled: busy,
    title: '重新跑一次这一节的 AI 审核（只对「无需审核 / 审核失败」的节点）',
    onClick,
  }, busy ? '提交中…' : '重试审核')
}

export interface UnitAuxDockProps {
  dir: string
  n: Node
  isForm: boolean
  art: string | null
  sectionTitle: string
  refreshSeq: number
  toast: (s: string) => void
  onOpenImReview?: (uid: string) => void
  onWatch?: (childId: string) => void
  onDone?: () => void
  onRevisionChanged?: () => void
  isMobile?: boolean
}

function readViewport(): AuxViewportSize {
  if (typeof window === 'undefined') return { width: 1280, height: 800 }
  return {
    width: window.innerWidth || 1280,
    height: window.innerHeight || 800,
  }
}

function auxIcon(kind: 'review' | 'tips' | 'comments' | 'pin'): unknown {
  const common = {
    className: 'sw-aux-ico',
    width: 13,
    height: 13,
    viewBox: '0 0 16 16',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.6,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    'aria-hidden': 'true' as const,
  }
  if (kind === 'review') {
    return h('svg', common,
      h('path', { d: 'M8 2.2l4.8 2v3.4c0 3-2 5.2-4.8 6.2-2.8-1-4.8-3.2-4.8-6.2V4.2L8 2.2z' }),
      h('path', { d: 'M5.9 8.1l1.5 1.5 2.8-3' }),
    )
  }
  if (kind === 'tips') {
    return h('svg', common,
      h('path', { d: 'M8 2.2a4.3 4.3 0 0 0-2.4 7.9c.5.4.8 1 .8 1.6h3.2c0-.6.3-1.2.8-1.6A4.3 4.3 0 0 0 8 2.2z' }),
      h('path', { d: 'M6.5 13.6h3' }),
    )
  }
  if (kind === 'comments') {
    return h('svg', common,
      h('path', { d: 'M3 3.5h10a1 1 0 0 1 1 1v6.2a1 1 0 0 1-1 1H6.5L3.4 14v-2.3H3a1 1 0 0 1-1-1V4.5a1 1 0 0 1 1-1z' }),
    )
  }
  return h('svg', common,
    h('path', { d: 'M9.8 2.5l3.7 3.7-1.4 1.4-1.3-.3-2.5 2.5.4 1.8-1.2 1.2-2.2-2.2-2.8 2.8' }),
    h('path', { d: 'M5.3 10.6L3.1 8.4l1.2-1.2 1.8.4 2.5-2.5-.3-1.3 1.5-1.3' }),
  )
}

/**
 * 节点详情第 2 行动态辅助胶囊组 + 始终靠右对齐、支持自由拖拽与边角缩放的 Portal 动态浮窗。
 */
export function UnitAuxDock(props: UnitAuxDockProps): unknown {
  const n = props.n
  const [comments, setComments] = useState<ProjectCommentView[]>([])
  const [activeTab, setActiveTab] = useState<AuxTabKey | null>(null)
  const [pinned, setPinned] = useState(false)
  const [anchorRect, setAnchorRect] = useState<AuxAnchorRect | null>(null)
  const [customRect, setCustomRect] = useState<AuxPopoverBox | null>(null)
  const [interacting, setInteracting] = useState<'drag' | 'resize' | null>(null)
  const [viewport, setViewport] = useState<AuxViewportSize>(() => readViewport())
  const [draft, setDraft] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [busyId, setBusyId] = useState('')
  const [confirmDelId, setConfirmDelId] = useState('')

  const pillsRef = useRef<HTMLDivElement | null>(null)
  const pillBtnRefs = useRef<Partial<Record<AuxTabKey, HTMLButtonElement | null>>>({})
  const popRef = useRef<HTMLDivElement | null>(null)
  const inputRef = useRef<HTMLTextAreaElement | null>(null)
  const suppressOutsideCloseRef = useRef(false)

  const curKey = props.dir + '\0' + n.id
  const prevKeyRef = useRef(curKey)

  const closePopover = (): void => {
    setActiveTab(null)
    setCustomRect(null)
    setInteracting(null)
  }

  const measureRightAnchor = (fallbackKey?: AuxTabKey): AuxAnchorRect => {
    const host = pillsRef.current ?? (fallbackKey != null ? pillBtnRefs.current[fallbackKey] : null)
    if (host != null && typeof host.getBoundingClientRect === 'function') {
      const r = host.getBoundingClientRect()
      return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height }
    }
    const vp = readViewport()
    return { left: vp.width - 220, right: vp.width - 20, top: 88, bottom: 114, width: 200, height: 26 }
  }

  const reloadComments = async (): Promise<void> => {
    if (props.dir === '' || n.id === '') return
    try {
      const res = await fetchProjectComments(props.dir, n.id)
      setComments(res.comments)
    } catch {
      // 静默容错，不阻断正文阅读
    }
  }

  useEffect(() => {
    const nodeChanged = prevKeyRef.current !== curKey
    prevKeyRef.current = curKey
    if (nodeChanged) {
      setComments([])
      setActiveTab(null)
      setPinned(false)
      setAnchorRect(null)
      setCustomRect(null)
      setInteracting(null)
      setDraft('')
      setConfirmDelId('')
    }
    let alive = true
    if (props.dir === '' || n.id === '') {
      setComments([])
      return () => { alive = false }
    }
    void fetchProjectComments(props.dir, n.id)
      .then((res) => {
        if (!alive) return
        setComments(res.comments)
      })
      .catch(() => {
        if (alive) setComments([])
      })
    return () => { alive = false }
  }, [props.dir, n.id, props.refreshSeq])

  const tips = props.art == null ? [] : splitPendingTips(props.art).tips
  const states = resolveAuxPillStates({
    isForm: props.isForm,
    review: n.review,
    ai: n.ai,
    tips,
    comments,
    dir: props.dir,
    nodeId: n.id,
  })

  // 若当前打开的页签变为不可见（例如修改后待确认条目归零），自动切换到首个可见页签或收起
  useEffect(() => {
    if (activeTab == null) return
    if (states[activeTab].visible) return
    const first = states.visibleList[0]
    if (first != null) setActiveTab(first.key)
    else closePopover()
  }, [activeTab, states.review.visible, states.tips.visible, states.comments.visible])

  // 点开「节点批注」且暂无批注时自动聚焦输入框
  useEffect(() => {
    if (activeTab !== 'comments' || comments.length > 0) return
    if (typeof requestAnimationFrame === 'function') {
      const raf = requestAnimationFrame(() => inputRef.current?.focus({ preventScroll: true }))
      return () => cancelAnimationFrame(raf)
    }
    inputRef.current?.focus({ preventScroll: true })
    return undefined
  }, [activeTab, comments.length])

  // 点击空白收起（非钉住态且非拖拽释放）+ Esc 收起 + 视口缩放二次钳制防越界
  useEffect(() => {
    if (activeTab == null || typeof document === 'undefined' || typeof window === 'undefined') return
    const onPointerDown = (e: Event): void => {
      if (pinned || suppressOutsideCloseRef.current) return
      const target = e.target as globalThis.Node | null
      if (target != null) {
        if (popRef.current?.contains(target)) return
        if (pillsRef.current?.contains(target)) return
      }
      closePopover()
    }
    const onKeyDown = (e: KeyboardEvent): void => {
      if (shortcutKeyOf(e) !== 'escape') return
      if (document.activeElement === inputRef.current && draft.trim() !== '') {
        e.preventDefault()
        setDraft('')
        return
      }
      e.preventDefault()
      closePopover()
    }
    const onResize = (): void => {
      const vp = readViewport()
      setViewport(vp)
      setAnchorRect(measureRightAnchor(activeTab))
      setCustomRect((cur) => {
        if (cur == null) return null
        const maxW = Math.max(320, Math.min(920, vp.width - 20))
        const maxH = Math.max(140, Math.min(Math.round(vp.height * 0.86), vp.height - 24))
        const width = Math.min(cur.width, maxW)
        const height = Math.min(cur.height, maxH)
        const pos = clampAuxPopoverDragPos(cur.left, cur.top, { width, height }, vp)
        return { left: pos.left, top: pos.top, width, height }
      })
    }
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    window.addEventListener('resize', onResize)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('resize', onResize)
    }
  }, [activeTab, pinned, draft])

  if (states.visibleList.length === 0) return null

  const openOrTogglePill = (key: AuxTabKey): void => {
    if (activeTab === key) {
      closePopover()
      return
    }
    // 统一以右侧胶囊区整体右缘作为基准锚点，确保点不同胶囊浮窗都靠右对齐
    setAnchorRect(measureRightAnchor(key))
    setViewport(readViewport())
    setActiveTab(key)
  }

  const readCurrentPopBox = (): AuxPopoverBox | null => {
    const el = popRef.current
    if (el != null && typeof el.getBoundingClientRect === 'function') {
      const r = el.getBoundingClientRect()
      if (r.width > 0 && r.height > 0) {
        return { left: r.left, top: r.top, width: r.width, height: r.height }
      }
    }
    if (customRect != null) return customRect
    if (anchorRect != null) {
      const fallback = computeAuxPopoverRect(anchorRect, viewport, { isMobile: props.isMobile })
      return { left: fallback.left, top: fallback.top, width: fallback.width, height: Math.min(fallback.maxHeight, 360) }
    }
    return null
  }

  const startHeaderDrag = (e: { button?: number; clientX: number; clientY: number; target: EventTarget | null; preventDefault(): void }): void => {
    if (props.isMobile || (e.button != null && e.button !== 0)) return
    const target = e.target as HTMLElement | null
    if (target?.closest?.('button, a, input, textarea, [role="tab"]') != null) return
    const startBox = readCurrentPopBox()
    if (startBox == null || typeof window === 'undefined') return
    e.preventDefault()
    const startX = e.clientX
    const startY = e.clientY
    suppressOutsideCloseRef.current = true
    setInteracting('drag')
    setCustomRect(startBox)

    const usePtr = typeof PointerEvent !== 'undefined'
    const onMove = (ev: MouseEvent | PointerEvent): void => {
      const pos = clampAuxPopoverDragPos(
        startBox.left + (ev.clientX - startX),
        startBox.top + (ev.clientY - startY),
        { width: startBox.width, height: startBox.height },
        readViewport(),
      )
      setCustomRect({ ...startBox, left: pos.left, top: pos.top })
    }
    const onUp = (): void => {
      if (usePtr) {
        window.removeEventListener('pointermove', onMove)
        window.removeEventListener('pointerup', onUp)
        window.removeEventListener('pointercancel', onUp)
      } else {
        window.removeEventListener('mousemove', onMove)
        window.removeEventListener('mouseup', onUp)
      }
      setInteracting(null)
      setTimeout(() => { suppressOutsideCloseRef.current = false }, 0)
    }
    if (usePtr) {
      window.addEventListener('pointermove', onMove)
      window.addEventListener('pointerup', onUp)
      window.addEventListener('pointercancel', onUp)
    } else {
      window.addEventListener('mousemove', onMove)
      window.addEventListener('mouseup', onUp)
    }
  }

  const startEdgeResize = (edge: AuxResizeEdge) => (e: { button?: number; clientX: number; clientY: number; preventDefault(): void; stopPropagation(): void }): void => {
    if (props.isMobile || (e.button != null && e.button !== 0)) return
    const startBox = readCurrentPopBox()
    if (startBox == null || typeof window === 'undefined') return
    e.preventDefault()
    e.stopPropagation()
    const startX = e.clientX
    const startY = e.clientY
    suppressOutsideCloseRef.current = true
    setInteracting('resize')
    setCustomRect(startBox)

    const usePtr = typeof PointerEvent !== 'undefined'
    const onMove = (ev: MouseEvent | PointerEvent): void => {
      const next = clampAuxPopoverResize(
        startBox,
        { dx: ev.clientX - startX, dy: ev.clientY - startY },
        edge,
        readViewport(),
      )
      setCustomRect(next)
    }
    const onUp = (): void => {
      if (usePtr) {
        window.removeEventListener('pointermove', onMove)
        window.removeEventListener('pointerup', onUp)
        window.removeEventListener('pointercancel', onUp)
      } else {
        window.removeEventListener('mousemove', onMove)
        window.removeEventListener('mouseup', onUp)
      }
      setInteracting(null)
      setTimeout(() => { suppressOutsideCloseRef.current = false }, 0)
    }
    if (usePtr) {
      window.addEventListener('pointermove', onMove)
      window.addEventListener('pointerup', onUp)
      window.addEventListener('pointercancel', onUp)
    } else {
      window.addEventListener('mousemove', onMove)
      window.addEventListener('mouseup', onUp)
    }
  }

  const submitAdd = async (): Promise<void> => {
    if (submitting) return
    const text = draft.trim()
    if (text === '') {
      props.toast('请输入批注内容')
      inputRef.current?.focus({ preventScroll: true })
      return
    }
    setSubmitting(true)
    try {
      await addProjectComment(props.dir, {
        comment: text,
        nodeId: n.id,
        sectionTitle: props.sectionTitle,
      })
      setDraft('')
      await reloadComments()
      props.onRevisionChanged?.()
      props.toast('已添加批注')
    } catch (e) {
      props.toast('添加批注失败：' + (e instanceof Error ? e.message : String(e)))
    } finally {
      setSubmitting(false)
    }
  }

  const toggleStatus = async (c: ProjectCommentView): Promise<void> => {
    if (busyId !== '') return
    const nextStatus: 'open' | 'closed' = c.status === 'closed' ? 'open' : 'closed'
    const key = c.roundId + ':' + c.itemId
    setBusyId(key)
    try {
      await updateProjectCommentStatus(props.dir, c.roundId, c.itemId, nextStatus)
      setComments((prev) => prev.map((x) => (
        x.roundId === c.roundId && x.itemId === c.itemId ? { ...x, status: nextStatus } : x
      )))
      props.onRevisionChanged?.()
      props.toast(nextStatus === 'closed' ? '已标为已处理' : '已重新打开批注')
    } catch (e) {
      props.toast('更新批注失败：' + (e instanceof Error ? e.message : String(e)))
    } finally {
      setBusyId('')
    }
  }

  const removeComment = async (c: ProjectCommentView): Promise<void> => {
    if (busyId !== '') return
    const key = c.roundId + ':' + c.itemId
    setBusyId(key)
    try {
      await deleteProjectComment(props.dir, c.roundId, c.itemId)
      setComments((prev) => prev.filter((x) => !(x.roundId === c.roundId && x.itemId === c.itemId)))
      setConfirmDelId('')
      props.onRevisionChanged?.()
      props.toast('已删除批注')
    } catch (e) {
      props.toast('删除批注失败：' + (e instanceof Error ? e.message : String(e)))
    } finally {
      setBusyId('')
    }
  }

  const tabTitleOf = (key: AuxTabKey): string => (
    key === 'review' ? 'AI审查' : (key === 'tips' ? 'AI建议' : '节点批注')
  )

  const renderReviewBody = (): unknown => {
    const rv = n.review ?? null
    const st = rv?.state
    const items = rv?.items ?? []
    const hasSession = rv?.childId != null && rv.childId !== ''
    const hasRetry = rv != null && (rv.state === 'skipped' || rv.state === 'error')
    return h('div', { className: 'sw-aux-sec' },
      h('div', { className: 'sw-aux-rv-meta' },
        h('span', { className: 'sw-aux-rv-st is-' + states.review.tone }, states.review.summary),
        rv?.at != null && rv.at !== ''
          ? h('span', { className: 'sw-aux-rv-at' }, fmtStamp(String(rv.at)))
          : null,
        h('span', { className: 'sw-grow' }),
        hasSession
          ? h('button', {
            type: 'button',
            className: 'sw-mini sw-infobar-btn',
            title: '在工作台助手查看本节 AI 审查会话',
            onClick: () => {
              if (props.onOpenImReview != null) props.onOpenImReview(n.id)
              else props.onWatch?.(String(rv!.childId))
            },
          }, '打开会话')
          : null,
        hasRetry
          ? h(RetryReviewButton, { dir: props.dir, id: n.id, toast: props.toast, onDone: props.onDone })
          : null,
      ),
      items.length > 0
        ? h('div', { className: 'sw-review sw-aux-rv-body' },
          h('ol', { className: 'sw-review-list' },
            ...items.map((it, i) => {
              const rawWhere = String(it.where ?? '').trim()
              const rawIssue = String(it.issue ?? '').trim()
              const cleanWhere = rawWhere !== '' ? stripLeadingReviewOrdinal(rawWhere) : ''
              const cleanIssue = cleanWhere === '' && rawIssue !== ''
                ? stripLeadingReviewOrdinal(rawIssue)
                : rawIssue
              return h('li', { key: 'rv' + String(i), className: 'sw-aux-rv-item' },
                h('span', { className: 'sw-aux-rv-num' }, String(i + 1) + '.'),
                cleanWhere !== ''
                  ? h('span', { className: 'sw-review-where' }, cleanWhere)
                  : null,
                h('span', null, cleanIssue),
                it.fix != null && it.fix !== ''
                  ? h('div', { className: 'sw-review-fix' }, '怎么改：' + it.fix)
                  : null,
              )
            }),
          ),
        )
        : n.ai != null && n.ai !== '' && st !== 'passed'
          ? h('div', { className: 'sw-review-plain sw-aux-rv-plain' }, n.ai)
          : null,
    )
  }

  const renderTipsBody = (): unknown => (
    h('div', { className: 'sw-aux-sec' },
      h('div', { className: 'sw-tips-lines sw-aux-tips-list' },
        ...tips.map((t, i) => h('div', { key: 'tip' + String(i), className: 'sw-aux-tip-item' },
          tips.length > 1 ? h('span', { className: 'sw-aux-tip-idx' }, String(i + 1) + '.') : null,
          h('span', null, t),
        )),
      ),
    )
  )

  const renderCommentsBody = (): unknown => (
    h('div', { className: 'sw-aux-sec sw-aux-cmt-sec' },
      comments.length === 0
        ? null
        : h('div', { className: 'sw-aux-cmt-list' },
          ...comments.map((c) => {
            const itemKey = c.roundId + ':' + c.itemId
            const isClosed = c.status === 'closed'
            const srcKey = commentSourceKey(c)
            const srcLbl = commentSourceLabel(c)
            const dt = formatCommentDate(c.commentedAt || c.createdAt)
            const isBusy = busyId === itemKey
            return h('div', { key: itemKey, className: 'sw-ucmt-item sw-aux-cmt-item' + (isClosed ? ' closed' : '') },
              h('div', { className: 'sw-ucmt-meta' },
                h('span', { className: 'sw-ucmt-src ' + srcKey }, srcLbl),
                c.author !== '' ? h('span', { className: 'sw-ucmt-author' }, c.author) : null,
                dt !== '' ? h('span', { className: 'sw-ucmt-date' }, dt) : null,
                isClosed ? h('span', { className: 'sw-ucmt-st done' }, '已处理') : null,
                h('span', { className: 'sw-grow' }),
                confirmDelId === itemKey
                  ? h('span', { className: 'sw-ucmt-delask' },
                    h('button', { type: 'button', className: 'sw-mini danger', disabled: isBusy, onClick: () => { void removeComment(c) } }, isBusy ? '删除中…' : '确认删'),
                    h('button', { type: 'button', className: 'sw-mini', disabled: isBusy, onClick: () => setConfirmDelId('') }, '取消'),
                  )
                  : [
                    h('button', {
                      key: 'st',
                      type: 'button',
                      className: 'sw-mini',
                      disabled: isBusy,
                      onClick: () => { void toggleStatus(c) },
                    }, isClosed ? '重开' : '已处理'),
                    h('button', {
                      key: 'del',
                      type: 'button',
                      className: 'sw-mini',
                      disabled: isBusy,
                      onClick: () => setConfirmDelId(itemKey),
                    }, '删除'),
                  ],
              ),
              c.anchorQuote !== ''
                ? h('div', { className: 'sw-ucmt-quote', title: c.anchorQuote }, c.anchorQuote)
                : null,
              h('div', { className: 'sw-ucmt-text' }, c.text),
            )
          }),
        ),
      h('div', { className: 'sw-ucmt-form sw-aux-cmt-form' + (comments.length === 0 ? ' is-only' : '') },
        h('textarea', {
          ref: inputRef,
          className: 'sw-ucmt-ta',
          rows: 2,
          placeholder: '输入本节批注…',
          value: draft,
          disabled: submitting,
          onInput: (e: { target: { value: string } }) => setDraft(e.target.value),
          onKeyDown: (e: { key: string; code?: string; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean; preventDefault(): void; stopPropagation(): void }) => {
            const k = shortcutKeyOf(e)
            if (k === 'enter' && isModKey(e)) {
              e.preventDefault()
              void submitAdd()
            } else if (k === 'escape') {
              e.preventDefault()
              e.stopPropagation()
              if (draft.trim() !== '') setDraft('')
              else closePopover()
            }
          },
        }),
        h('div', { className: 'sw-ucmt-form-acts' },
          draft.trim() !== ''
            ? h('button', { type: 'button', className: 'sw-mini', disabled: submitting, onClick: () => setDraft('') }, '清空')
            : null,
          h('button', {
            type: 'button',
            className: 'sw-mini pri',
            title: '提交批注（Ctrl+Enter）',
            disabled: submitting || draft.trim() === '',
            onClick: () => { void submitAdd() },
          }, submitting ? '提交中…' : '提交批注'),
        ),
      ),
    )
  )

  const contentSizing = activeTab == null
    ? null
    : (() => {
      let itemCount = 0
      let charCount = 0
      if (activeTab === 'review') {
        const rv = n.review ?? null
        const items = rv?.items ?? []
        if (items.length > 0) {
          itemCount = items.length
          for (const it of items) {
            charCount += (it.where?.length ?? 0) + (it.issue?.length ?? 0) + (it.fix?.length ?? 0)
          }
        } else if (n.ai != null && n.ai !== '' && rv?.state !== 'passed') {
          itemCount = 1
          charCount = n.ai.length
        }
      } else if (activeTab === 'tips') {
        itemCount = tips.length
        for (const t of tips) charCount += t.length
      } else {
        itemCount = comments.length
        for (const c of comments) charCount += (c.text?.length ?? 0) + (c.anchorQuote?.length ?? 0)
      }
      return resolveAuxPopoverContentSizing({ tab: activeTab, itemCount, charCount })
    })()

  const popRect = activeTab != null && anchorRect != null
    ? computeAuxPopoverRect(anchorRect, viewport, {
      isMobile: props.isMobile,
      ...(contentSizing ?? {}),
    })
    : null

  const popStyle = customRect != null
    ? {
      left: String(customRect.left) + 'px',
      top: String(customRect.top) + 'px',
      width: String(customRect.width) + 'px',
      height: String(customRect.height) + 'px',
      maxHeight: 'none',
    }
    : (popRect != null
      ? {
        left: String(popRect.left) + 'px',
        top: String(popRect.top) + 'px',
        width: String(popRect.width) + 'px',
        maxHeight: String(popRect.maxHeight) + 'px',
        transformOrigin: popRect.originX + ' ' + popRect.originY,
      }
      : null)

  const popoverNode = activeTab != null && popStyle != null
    ? h('div', {
      ref: popRef,
      className: 'sw-aux-pop'
        + (pinned ? ' is-pinned' : '')
        + (interacting != null ? ' is-interacting' : '')
        + (interacting === 'drag' ? ' is-dragging' : ''),
      role: 'dialog',
      'aria-label': '节点辅助信息',
      style: popStyle,
      onClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
    },
      h('div', {
        className: 'sw-aux-pop-h' + (!props.isMobile ? ' is-draggable' : ''),
        onPointerDown: startHeaderDrag,
        onMouseDown: (e: { button?: number; clientX: number; clientY: number; target: EventTarget | null; preventDefault(): void }) => {
          if (typeof PointerEvent === 'undefined') startHeaderDrag(e)
        },
      },
        h('div', { className: 'sw-aux-tabs', role: 'tablist', 'aria-label': '辅助信息页签' },
          ...states.visibleList.map((pill) => h('button', {
            key: pill.key,
            type: 'button',
            role: 'tab',
            'aria-selected': activeTab === pill.key,
            title: pill.key === 'tips' ? '【待确认】条目仅供核对参考，不进入合稿正文或 Word 导出' : undefined,
            className: 'sw-aux-tab is-' + pill.tone + (activeTab === pill.key ? ' on' : ''),
            onClick: () => setActiveTab(pill.key),
          },
            auxIcon(pill.key),
            h('span', null, tabTitleOf(pill.key)),
            pill.badge !== ''
              ? h('span', { className: 'sw-aux-badge is-' + pill.tone }, pill.badge)
              : null,
          )),
        ),
        h('div', { className: 'sw-aux-pop-ctrls' },
          h('button', {
            type: 'button',
            className: 'sw-aux-ctrl' + (pinned ? ' on' : ''),
            'aria-pressed': pinned,
            'aria-label': pinned ? '取消钉住浮窗' : '钉住浮窗',
            title: pinned ? '已钉住：点击取消（点空白处将自动收起）' : '钉住浮窗：对照正文阅读时不自动收起',
            onClick: () => setPinned((x) => !x),
          }, auxIcon('pin')),
          h('button', {
            type: 'button',
            className: 'sw-aux-ctrl sw-aux-close',
            'aria-label': '关闭浮窗',
            title: '关闭浮窗 (Esc)',
            onClick: closePopover,
          }, '×'),
        ),
      ),
      h('div', { className: 'sw-aux-pop-b' },
        activeTab === 'review'
          ? renderReviewBody()
          : activeTab === 'tips'
            ? renderTipsBody()
            : renderCommentsBody(),
      ),
      !props.isMobile
        ? [
          h('div', { key: 'rz-l', className: 'sw-aux-rz sw-aux-rz-l', 'data-edge': 'left', title: '拖拽调整宽度', onPointerDown: startEdgeResize('left'), onMouseDown: (e: { button?: number; clientX: number; clientY: number; preventDefault(): void; stopPropagation(): void }) => { if (typeof PointerEvent === 'undefined') startEdgeResize('left')(e) } }),
          h('div', { key: 'rz-b', className: 'sw-aux-rz sw-aux-rz-b', 'data-edge': 'bottom', title: '拖拽调整高度', onPointerDown: startEdgeResize('bottom'), onMouseDown: (e: { button?: number; clientX: number; clientY: number; preventDefault(): void; stopPropagation(): void }) => { if (typeof PointerEvent === 'undefined') startEdgeResize('bottom')(e) } }),
          h('div', { key: 'rz-bl', className: 'sw-aux-rz sw-aux-rz-bl', 'data-edge': 'bottom-left', title: '拖拽左下角调整大小', onPointerDown: startEdgeResize('bottom-left'), onMouseDown: (e: { button?: number; clientX: number; clientY: number; preventDefault(): void; stopPropagation(): void }) => { if (typeof PointerEvent === 'undefined') startEdgeResize('bottom-left')(e) } }),
          h('div', { key: 'rz-br', className: 'sw-aux-rz sw-aux-rz-br', 'data-edge': 'bottom-right', title: '拖拽右下角调整大小', onPointerDown: startEdgeResize('bottom-right'), onMouseDown: (e: { button?: number; clientX: number; clientY: number; preventDefault(): void; stopPropagation(): void }) => { if (typeof PointerEvent === 'undefined') startEdgeResize('bottom-right')(e) } }),
        ]
        : null,
    )
    : null

  return h('div', { className: 'sw-aux-pills', ref: pillsRef },
    ...states.visibleList.map((pill) => h('button', {
      key: pill.key,
      ref: (el: HTMLButtonElement | null) => { pillBtnRefs.current[pill.key] = el },
      type: 'button',
      className: 'sw-aux-pill is-' + pill.tone + (activeTab === pill.key ? ' active' : ''),
      'aria-expanded': activeTab === pill.key,
      'aria-haspopup': 'dialog',
      title: pill.summary !== '' ? tabTitleOf(pill.key) + '：' + pill.summary : tabTitleOf(pill.key),
      onClick: () => openOrTogglePill(pill.key),
    },
      auxIcon(pill.key),
      h('span', { className: 'sw-aux-pill-lbl' }, pill.label),
      pill.badge !== ''
        ? h('span', { className: 'sw-aux-badge is-' + pill.tone }, pill.badge)
        : null,
    )),
    popoverNode != null
      ? (typeof document !== 'undefined' && document.body != null
        ? createPortal(popoverNode as unknown as Parameters<typeof createPortal>[0], document.body)
        : popoverNode)
      : null,
  )
}
