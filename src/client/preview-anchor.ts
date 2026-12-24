/**
 * 合稿全文预览 DOM 级精准锚点采集、还原与 1.2s 光标位置脉冲回显工具模块。
 *
 * 与 `preview-virtual-layout.ts` 中的纯数学锚点及候选选择器配合：
 *  - 采集时严格按「活跃内联编辑器 > 浏览器选区/光标 > 视口内严格可见块」优先级提取
 *    `pageNum`、`nodeId`、`blockIdx`、`relTopInCanvas`（相对画布顶边，不受 40px 工具条显隐影响）；
 *  - 还原时严禁裸用全画布 `querySelector('[data-node-id="..."]')`，仅在同页/近邻页候选中由
 *    `selectBestExitAnchorCandidate` 匹配并施加防猛跳护栏；
 *  - 切回浏览态前若存在光标或内联聚焦，自动为原光标所在具体块/页播放 1.2s 柔和淡蓝脉冲。
 */
import {
  captureViewportPageAnchor,
  findMultiPageRowWindow,
  findSinglePageVirtualWindow,
  selectBestExitAnchorCandidate,
  type ExitAnchorCandidate,
  type ExitScrollAnchor,
  type MultiPageRowLayout,
  type PreviewViewportAnchor,
  type SinglePageVirtualLayout,
} from './preview-virtual-layout.ts'

export type ViewportAnchorReason = 'layout' | 'zoom' | 'toc' | 'fullscreen' | 'pagesetup' | 'mode'

export interface PendingViewportAnchorEntry {
  anchor: PreviewViewportAnchor
  reason: ViewportAnchorReason
  keepUntilMs: number
}

export interface PreviewVirtualLayoutSnapshot {
  effectiveLayout: 'single' | 'double' | 'multi'
  totalPages: number
  singleLayout: SinglePageVirtualLayout
  multiLayout: MultiPageRowLayout
  pinnedIndices: ReadonlySet<number>
  overscanPages: number
  overscanRows: number
}

export interface AppliedAnchorScrollSnapshot {
  scrollTop: number
  viewportHeight: number
  pageNum: number
  renderStart: number
  renderEnd: number
}

export interface CursorAnchorHint {
  pageNum: number | null
  nodeId?: string
  blockIdx?: number | null
  hasCursor: boolean
}

export interface CaptureDomExitAnchorOptions {
  preferredNodeId?: string
  activeEditBlock?: { nodeId: string; blockIdx: number } | null
  fallbackPageNum?: number
}

export interface RestoreDomExitAnchorOptions {
  maxPageHeightPx?: number
  fallbackScrollTop?: number | null
}

export interface RestoreDomExitAnchorResult {
  restoredScrollTop: number
  targetPageNum: number
  pulsed: boolean
}

export interface PendingInlineScrollAnchor {
  nodeId: string
  scrollTop: number
  origClientY: number
  query: string
  tableHint?: unknown
  capturedAtMs?: number
}

/** 判断直编滚动锚点是否已超过有效期（默认 600ms） */
export function isInlineScrollAnchorExpired(
  saved: Pick<PendingInlineScrollAnchor, 'capturedAtMs'> | null | undefined,
  nowMs = Date.now(),
  ttlMs = 600,
): boolean {
  if (saved == null) return true
  if (saved.capturedAtMs == null || !Number.isFinite(saved.capturedAtMs)) return false
  const safeTtl = Number.isFinite(ttlMs) && ttlMs >= 0 ? ttlMs : 600
  return nowMs - saved.capturedAtMs > safeTtl
}

function pickInlineAnchorEl(host: HTMLElement, qNorm: string): HTMLElement {
  const activeTbl = host.querySelector<HTMLElement>('[data-tbl-active="1"]')
  if (activeTbl != null) return activeTbl
  const activeItem = host.querySelector<HTMLElement>('.sw-be-item.active, .sw-be-item.hl-hit')
  if (activeItem != null) return activeItem
  if (qNorm !== '') {
    const items = host.querySelectorAll<HTMLElement>('.sw-be-item')
    for (let i = 0; i < items.length; i += 1) {
      const t = (items[i].textContent ?? '').replace(/\s+/g, '')
      if (t.includes(qNorm)) return items[i]
    }
  }
  return host
}

/** 进入原地直编后，在首帧 paint 前与后续 rAF 对齐被点击块位置，带取消令牌、超时过期与用户滚动抢占保护 */
export function restoreInlineEditScrollAnchor(
  canvasRef: { current: HTMLDivElement | null },
  saved: PendingInlineScrollAnchor,
  isCanceled?: () => boolean,
): boolean {
  if (isCanceled?.() === true) return false
  if (isInlineScrollAnchorExpired(saved, Date.now())) return false
  const canvas = canvasRef.current
  const safeNid = escapeAttrVal(saved.nodeId)
  const host = canvas?.querySelector<HTMLElement>('[data-inline-node-id="' + safeNid + '"]') ?? null
  if (canvas == null || host == null) return false
  const qNorm = saved.query.replace(/\s+/g, '')
  const hasTableHint = saved.tableHint != null
  const syncAnchor = pickInlineAnchorEl(host, qNorm)
  const syncDelta = syncAnchor.getBoundingClientRect().top - saved.origClientY
  if (Math.abs(syncDelta) > 1) {
    canvas.scrollTop = Math.max(0, canvas.scrollTop + syncDelta)
  }
  let lastAppliedScrollTop = canvas.scrollTop
  if (typeof requestAnimationFrame === 'function') {
    const maxTries = 16
    let tries = 0
    const fineTune = (): void => {
      tries += 1
      if (isCanceled?.() === true) return
      if (isInlineScrollAnchorExpired(saved, Date.now())) return
      const curCanvas = canvasRef.current
      if (curCanvas == null) return
      if (Math.abs(curCanvas.scrollTop - lastAppliedScrollTop) > 12) return
      const curHost = curCanvas.querySelector<HTMLElement>('[data-inline-node-id="' + safeNid + '"]')
      if (curHost == null) return
      const tblActive = hasTableHint ? curHost.querySelector<HTMLElement>('[data-tbl-active="1"]') : null
      if (hasTableHint && tblActive == null && tries < maxTries) {
        requestAnimationFrame(fineTune)
        return
      }
      const curAnchor = tblActive ?? pickInlineAnchorEl(curHost, qNorm)
      if (curAnchor.isConnected) {
        const d2 = curAnchor.getBoundingClientRect().top - saved.origClientY
        if (Math.abs(d2) > 1) {
          curCanvas.scrollTop = Math.max(0, curCanvas.scrollTop + d2)
          lastAppliedScrollTop = curCanvas.scrollTop
        }
      }
    }
    requestAnimationFrame(fineTune)
  }
  return true
}

const PULSE_CLASS = 'sw-ap-anchor-pulse'
const PULSE_DURATION_MS = 1250

const pulseStateByCanvas = new WeakMap<HTMLElement, { el: HTMLElement | null; timer: ReturnType<typeof setTimeout> | null }>()

function escapeAttrVal(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
}

function readPositiveIntAttr(el: HTMLElement | null, attr: string): number {
  if (el == null) return 0
  const raw = el.getAttribute(attr)
  if (raw == null || !/^\d+$/.test(raw)) return 0
  const n = Number(raw)
  return Number.isFinite(n) && n > 0 ? n : 0
}

function readBlockIdxAttr(el: HTMLElement | null): number | null {
  if (el == null) return null
  const raw = el.getAttribute('data-inline-block-idx') ?? el.getAttribute('data-block-idx')
  if (raw == null || !/^\d+$/.test(raw)) return null
  const n = Number(raw)
  return Number.isFinite(n) && n >= 0 ? n : null
}

function readElementPageNum(el: HTMLElement | null): number {
  if (el == null) return 0
  const pageHost = el.closest<HTMLElement>('[data-page-num]')
  return readPositiveIntAttr(pageHost, 'data-page-num')
}

function isRectVisibleInCanvas(r: DOMRect, cRect: DOMRect): boolean {
  return r.bottom > cRect.top && r.top < cRect.bottom
}

/** 清理指定画布上正在进行的锚点脉冲高亮 */
export function clearAnchorPulse(canvas: HTMLElement | null): void {
  if (canvas == null) return
  const prev = pulseStateByCanvas.get(canvas)
  if (prev != null) {
    if (prev.timer != null) clearTimeout(prev.timer)
    if (prev.el != null) prev.el.classList.remove(PULSE_CLASS)
    pulseStateByCanvas.delete(canvas)
  }
}

/** 为指定 DOM 块或纸页触发一次 1.2s 柔和淡蓝脉冲提示（不改变任何布局尺寸） */
export function triggerAnchorPulse(canvas: HTMLElement | null, targetEl: HTMLElement | null): boolean {
  if (canvas == null || targetEl == null || !targetEl.isConnected) return false
  clearAnchorPulse(canvas)
  targetEl.classList.remove(PULSE_CLASS)
  // 触发一次轻量样式重算以确保连续切换时关键帧动画可重新起播
  void targetEl.offsetWidth
  targetEl.classList.add(PULSE_CLASS)
  const timer = setTimeout(() => {
    targetEl.classList.remove(PULSE_CLASS)
    const cur = pulseStateByCanvas.get(canvas)
    if (cur != null && cur.el === targetEl) {
      pulseStateByCanvas.delete(canvas)
    }
  }, PULSE_DURATION_MS)
  pulseStateByCanvas.set(canvas, { el: targetEl, timer })
  return true
}

/**
 * 探测当前画布内光标/单块聚焦/浏览器选区所在的具体页码与块标识（严格限定在视口可见区内）。
 * 供切单页↔多页、调缩放、收放目录、全屏与切 A3/横向时优先锁定光标所在页使用。
 */
export function detectPreferredCursorAnchor(
  canvas: HTMLElement | null,
  activeEditBlock?: { nodeId: string; blockIdx: number } | null,
): CursorAnchorHint {
  if (canvas == null) return { pageNum: null, hasCursor: false }
  const cRect = canvas.getBoundingClientRect()

  // 1) 当前可见的内联编辑容器
  let inlineEl: HTMLElement | null = null
  if (activeEditBlock != null && activeEditBlock.nodeId !== '') {
    const safeNid = escapeAttrVal(activeEditBlock.nodeId)
    inlineEl = canvas.querySelector<HTMLElement>(
      '[data-inline-node-id="' + safeNid + '"][data-inline-block-idx="' + String(activeEditBlock.blockIdx) + '"]',
    ) ?? canvas.querySelector<HTMLElement>('[data-inline-node-id="' + safeNid + '"]')
  }
  if (inlineEl == null) {
    inlineEl = canvas.querySelector<HTMLElement>('.sw-ap-inline-node.active[data-inline-node-id]')
      ?? canvas.querySelector<HTMLElement>('[data-inline-node-id]')
  }
  if (inlineEl != null) {
    const r = inlineEl.getBoundingClientRect()
    if (isRectVisibleInCanvas(r, cRect)) {
      const pn = readElementPageNum(inlineEl)
      const nid = inlineEl.getAttribute('data-inline-node-id') ?? ''
      const bi = readBlockIdxAttr(inlineEl) ?? (activeEditBlock?.nodeId === nid ? activeEditBlock.blockIdx : null)
      if (pn > 0) {
        return {
          pageNum: pn,
          ...(nid !== '' && nid !== '__cover__' ? { nodeId: nid } : {}),
          blockIdx: bi,
          hasCursor: true,
        }
      }
    }
  }

  // 2) 浏览器当前选区/光标
  if (typeof window !== 'undefined') {
    const sel = window.getSelection?.()
    if (sel != null && sel.rangeCount > 0 && sel.anchorNode != null) {
      const anchorNode = sel.anchorNode
      const rawEl = anchorNode.nodeType === 1 ? (anchorNode as HTMLElement) : anchorNode.parentElement
      if (rawEl != null && canvas.contains(rawEl)) {
        const blkEl = rawEl.closest<HTMLElement>('[data-block-idx]')
        const nodeEl = rawEl.closest<HTMLElement>('[data-inline-node-id], [data-node-id]')
        const probeEl = (blkEl != null && canvas.contains(blkEl))
          ? blkEl
          : ((nodeEl != null && canvas.contains(nodeEl)) ? nodeEl : rawEl)
        const r = probeEl.getBoundingClientRect()
        if (isRectVisibleInCanvas(r, cRect)) {
          const pn = readElementPageNum(probeEl)
          const nid = probeEl.getAttribute('data-inline-node-id')
            || probeEl.getAttribute('data-node-id')
            || nodeEl?.getAttribute('data-node-id')
            || ''
          const bi = readBlockIdxAttr(probeEl)
          if (pn > 0) {
            return {
              pageNum: pn,
              ...(nid !== '' && nid !== '__cover__' ? { nodeId: nid } : {}),
              blockIdx: bi,
              hasCursor: true,
            }
          }
        }
      }
    }
  }

  // 3) 当前画布内获得焦点的输入/可编辑元素（如章节标题输入框）
  if (typeof document !== 'undefined') {
    const actEl = document.activeElement as HTMLElement | null
    if (actEl != null && actEl !== canvas && canvas.contains(actEl)) {
      const r = actEl.getBoundingClientRect()
      if (isRectVisibleInCanvas(r, cRect)) {
        const pn = readElementPageNum(actEl)
        const nodeEl = actEl.closest<HTMLElement>('[data-inline-node-id], [data-node-id]')
        const blkEl = actEl.closest<HTMLElement>('[data-block-idx]')
        const nid = nodeEl?.getAttribute('data-inline-node-id') ?? nodeEl?.getAttribute('data-node-id') ?? ''
        const bi = readBlockIdxAttr(blkEl ?? nodeEl)
        if (pn > 0) {
          return {
            pageNum: pn,
            ...(nid !== '' && nid !== '__cover__' ? { nodeId: nid } : {}),
            blockIdx: bi,
            hasCursor: true,
          }
        }
      }
    }
  }

  return { pageNum: null, hasCursor: false }
}

/**
 * 采集退出编辑态（或切回浏览态）前的精准页/块级 DOM 锚点。
 */
export function captureDomExitAnchor(
  canvas: HTMLElement | null,
  opts?: CaptureDomExitAnchorOptions,
): ExitScrollAnchor | null {
  if (canvas == null) return null
  const cRect = canvas.getBoundingClientRect()
  const scrollTop = Math.max(0, canvas.scrollTop)
  const fallbackPage = opts?.fallbackPageNum != null && opts.fallbackPageNum > 0 ? Math.floor(opts.fallbackPageNum) : 0
  const hasAnyInlineHost = canvas.querySelector('[data-inline-node-id], .sw-ap-inline-cover-slot') != null
  const preferId = (opts?.preferredNodeId ?? '').trim()

  // 优先级 1：当前内联编辑容器（单块或整节）
  let inlineEl: HTMLElement | null = null
  if (preferId !== '' && preferId !== '__cover__') {
    const safePrefer = escapeAttrVal(preferId)
    if (opts?.activeEditBlock != null && opts.activeEditBlock.nodeId === preferId) {
      inlineEl = canvas.querySelector<HTMLElement>(
        '[data-inline-node-id="' + safePrefer + '"][data-inline-block-idx="' + String(opts.activeEditBlock.blockIdx) + '"]',
      )
    }
    if (inlineEl == null) {
      inlineEl = canvas.querySelector<HTMLElement>('[data-inline-node-id="' + safePrefer + '"]')
    }
  }
  if (inlineEl == null) {
    inlineEl = canvas.querySelector<HTMLElement>('.sw-ap-inline-node.active[data-inline-node-id]')
      ?? canvas.querySelector<HTMLElement>('[data-inline-node-id]')
  }
  if (inlineEl != null) {
    const r = inlineEl.getBoundingClientRect()
    if (isRectVisibleInCanvas(r, cRect)) {
      const nid = inlineEl.getAttribute('data-inline-node-id') || preferId
      const pn = readElementPageNum(inlineEl) || fallbackPage
      const bi = readBlockIdxAttr(inlineEl)
        ?? (opts?.activeEditBlock?.nodeId === nid ? opts.activeEditBlock.blockIdx : null)
      if (nid !== '' && nid !== '__cover__') {
        return {
          pageNum: pn,
          nodeId: nid,
          blockIdx: bi,
          relTopInCanvas: r.top - cRect.top,
          scrollTop,
          hadInlineHost: true,
          pulseAnchor: true,
        }
      }
    }
  }

  // 优先级 2：浏览器当前选区/光标
  if (typeof window !== 'undefined') {
    const sel = window.getSelection?.()
    if (sel != null && sel.rangeCount > 0 && sel.anchorNode != null) {
      const anchorNode = sel.anchorNode
      const rawEl = anchorNode.nodeType === 1 ? (anchorNode as HTMLElement) : anchorNode.parentElement
      if (rawEl != null && canvas.contains(rawEl)) {
        const blkEl = rawEl.closest<HTMLElement>('[data-block-idx]')
        const nodeEl = rawEl.closest<HTMLElement>('[data-inline-node-id], [data-node-id]')
        const el = (blkEl != null && canvas.contains(blkEl)) ? blkEl : nodeEl
        if (el != null && canvas.contains(el)) {
          const r = el.getBoundingClientRect()
          if (isRectVisibleInCanvas(r, cRect)) {
            const nid = el.getAttribute('data-inline-node-id')
              || el.getAttribute('data-node-id')
              || nodeEl?.getAttribute('data-node-id')
              || ''
            if (nid !== '' && nid !== '__cover__') {
              const pn = readElementPageNum(el) || fallbackPage
              return {
                pageNum: pn,
                nodeId: nid,
                blockIdx: readBlockIdxAttr(el),
                relTopInCanvas: r.top - cRect.top,
                scrollTop,
                hadInlineHost: hasAnyInlineHost,
                pulseAnchor: true,
              }
            }
          }
        }
      }
    }
  }

  // 优先级 3：严格位于视口可见区内且最靠近视口顶部的具体块/节点元素
  const allNodes = canvas.querySelectorAll<HTMLElement>('[data-node-id]')
  let bestBlk: { pageNum: number; nodeId: string; blockIdx: number | null; relTop: number; score: number } | null = null
  let bestAny: { pageNum: number; nodeId: string; blockIdx: number | null; relTop: number; score: number } | null = null
  for (let i = 0; i < allNodes.length; i += 1) {
    const el = allNodes[i]
    const nid = el.getAttribute('data-node-id') ?? ''
    if (nid === '' || nid === '__cover__') continue
    const r = el.getBoundingClientRect()
    if (!isRectVisibleInCanvas(r, cRect)) continue
    const relTop = r.top - cRect.top
    // 优先选择顶边在视口内（relTop >= -4）且靠顶的元素，其次取与视口顶边距离最近的元素
    const score = relTop >= -4 ? relTop : Math.abs(relTop) + 10000
    const bi = readBlockIdxAttr(el)
    const pn = readElementPageNum(el) || fallbackPage
    if (bi != null) {
      if (bestBlk == null || score < bestBlk.score) {
        bestBlk = { pageNum: pn, nodeId: nid, blockIdx: bi, relTop, score }
      }
    }
    if (bestAny == null || score < bestAny.score) {
      bestAny = { pageNum: pn, nodeId: nid, blockIdx: bi, relTop, score }
    }
  }
  const picked = bestBlk ?? bestAny
  if (picked != null) {
    return {
      pageNum: picked.pageNum,
      nodeId: picked.nodeId,
      blockIdx: picked.blockIdx,
      relTopInCanvas: picked.relTop,
      scrollTop,
      hadInlineHost: hasAnyInlineHost,
      pulseAnchor: false,
    }
  }

  // 兜底：无正文节点的封面/目录页
  let visiblePage = fallbackPage
  const pageSlots = canvas.querySelectorAll<HTMLElement>('[data-page-num]')
  let bestPageDist = Number.POSITIVE_INFINITY
  for (let i = 0; i < pageSlots.length; i += 1) {
    const slot = pageSlots[i]
    const r = slot.getBoundingClientRect()
    if (!isRectVisibleInCanvas(r, cRect)) continue
    const dist = Math.abs(r.top - cRect.top)
    if (dist < bestPageDist) {
      bestPageDist = dist
      visiblePage = readPositiveIntAttr(slot, 'data-page-num') || visiblePage
    }
  }
  return {
    pageNum: visiblePage,
    nodeId: '',
    blockIdx: null,
    relTopInCanvas: 0,
    scrollTop,
    hadInlineHost: hasAnyInlineHost,
    pulseAnchor: false,
  }
}

/**
 * 精准还原退出编辑态后的滚动位置（带防猛跳护栏），并按需播放 1.2s 光标位置脉冲提示。
 */
export function restoreDomExitAnchor(
  canvas: HTMLElement | null,
  anchor: ExitScrollAnchor,
  opts?: RestoreDomExitAnchorOptions,
): RestoreDomExitAnchorResult {
  if (canvas == null) {
    return { restoredScrollTop: anchor.scrollTop, targetPageNum: anchor.pageNum || 1, pulsed: false }
  }
  const cRect = canvas.getBoundingClientRect()
  const domCandidates: Array<{ el: HTMLElement; info: ExitAnchorCandidate }> = []

  if (anchor.nodeId !== '') {
    const safeNid = escapeAttrVal(anchor.nodeId)
    const seen = new Set<HTMLElement>()
    const collectFrom = (root: ParentNode): void => {
      const els = root.querySelectorAll<HTMLElement>('[data-node-id="' + safeNid + '"]')
      for (let i = 0; i < els.length; i += 1) {
        const el = els[i]
        if (seen.has(el)) continue
        seen.add(el)
        const r = el.getBoundingClientRect()
        const pn = readElementPageNum(el)
        domCandidates.push({
          el,
          info: {
            pageNum: pn > 0 ? pn : null,
            nodeId: anchor.nodeId,
            blockIdx: readBlockIdxAttr(el),
            relTopInCanvas: r.top - cRect.top,
          },
        })
      }
    }
    // 优先精准限定在同页容器内采集，避免被上方缓冲页干扰
    if (anchor.pageNum > 0) {
      const samePageSlot = canvas.querySelector<HTMLElement>('.sw-ap-page-slot[data-page-num="' + String(anchor.pageNum) + '"]')
        ?? canvas.querySelector<HTMLElement>('[data-page-num="' + String(anchor.pageNum) + '"]')
      if (samePageSlot != null) collectFrom(samePageSlot)
    }
    // 若同页未命中（例如刚删块导致跨页回流），再采集全画布候选交由 `selectBestExitAnchorCandidate` 做页距过滤与护栏校验
    if (domCandidates.length === 0) {
      collectFrom(canvas)
    }
  }

  const sel = selectBestExitAnchorCandidate(
    anchor,
    domCandidates.map((d) => d.info),
    { maxPageHeightPx: opts?.maxPageHeightPx },
  )
  const matched = sel.candidateIndex >= 0 ? domCandidates[sel.candidateIndex] : null

  if (!anchor.hadInlineHost) {
    if (Math.abs(canvas.scrollTop - anchor.scrollTop) > 1) {
      canvas.scrollTop = anchor.scrollTop
    }
  } else if (matched != null && !sel.clampedByGuard) {
    if (Math.abs(sel.delta) > 1) {
      canvas.scrollTop = Math.max(0, canvas.scrollTop + sel.delta)
    }
  } else {
    const fallback = opts?.fallbackScrollTop != null && Number.isFinite(opts.fallbackScrollTop)
      ? Math.max(0, opts.fallbackScrollTop)
      : anchor.scrollTop
    if (Math.abs(canvas.scrollTop - fallback) > 1) {
      canvas.scrollTop = fallback
    }
  }

  let pulsed = false
  if (anchor.pulseAnchor === true) {
    let pulseTarget: HTMLElement | null = matched?.el ?? null
    if (pulseTarget == null && anchor.pageNum > 0) {
      pulseTarget = canvas.querySelector<HTMLElement>('.sw-ap-page[data-page-num="' + String(anchor.pageNum) + '"]')
        ?? canvas.querySelector<HTMLElement>('[data-page-num="' + String(anchor.pageNum) + '"]')
    }
    pulsed = triggerAnchorPulse(canvas, pulseTarget)
  }

  return {
    restoredScrollTop: canvas.scrollTop,
    targetPageNum: matched?.info.pageNum ?? (anchor.pageNum > 0 ? anchor.pageNum : 1),
    pulsed,
  }
}

/**
 * 切 A3/横向或重排后，按 `nodeId` 与原页码定位最接近的校准页码（1-based）。
 */
export function resolveNearestPageForNode(
  pages: readonly { pageNum: number; kind: string; items?: readonly { sourceNodeId?: string }[] }[],
  nodeId: string | undefined,
  preferredPageNum: number,
): number | null {
  if (nodeId == null || nodeId === '' || pages.length === 0) return null
  const prefIdx = preferredPageNum - 1
  if (prefIdx >= 0 && prefIdx < pages.length) {
    const prefPg = pages[prefIdx]
    if (prefPg.kind === 'body' && prefPg.items != null && prefPg.items.some((it) => it.sourceNodeId === nodeId)) {
      return prefPg.pageNum
    }
  }
  let bestPage: number | null = null
  let bestDist = Number.POSITIVE_INFINITY
  for (let i = 0; i < pages.length; i += 1) {
    const pg = pages[i]
    if (pg.kind !== 'body' || pg.items == null) continue
    if (!pg.items.some((it) => it.sourceNodeId === nodeId)) continue
    const dist = Math.abs(pg.pageNum - preferredPageNum)
    if (dist < bestDist) {
      bestDist = dist
      bestPage = pg.pageNum
    }
  }
  return bestPage
}

/** 捕获当前画布视口数学锚点记录（结合光标所在页优先探测） */
export function captureCanvasViewportAnchorEntry(
  canvas: HTMLElement | null,
  v: PreviewVirtualLayoutSnapshot,
  fallbackViewportHeight: number,
  activeEditBlock: { nodeId: string; blockIdx: number } | null,
  reason: ViewportAnchorReason,
  opts?: { preferredPageNum?: number; nodeId?: string; keepMs?: number },
): PendingViewportAnchorEntry | null {
  if (canvas == null || v.totalPages === 0) return null
  const cursorHint = detectPreferredCursorAnchor(canvas, activeEditBlock)
  const viewportHeight = canvas.clientHeight > 0 ? canvas.clientHeight : fallbackViewportHeight
  const anchor = captureViewportPageAnchor({
    mode: v.effectiveLayout === 'multi' ? 'multi' : 'single',
    singleLayout: v.singleLayout,
    multiLayout: v.multiLayout,
    scrollTop: canvas.scrollTop,
    viewportHeight,
    preferredPageNum: opts?.preferredPageNum ?? cursorHint.pageNum ?? undefined,
    nodeId: opts?.nodeId ?? cursorHint.nodeId,
    blockIdx: cursorHint.blockIdx,
    pulseAnchor: false,
  })
  const keepMs = opts?.keepMs ?? 0
  return {
    anchor,
    reason,
    keepUntilMs: keepMs > 0 ? Date.now() + keepMs : 0,
  }
}

/** 同步写入目标滚动位置并基于最新虚拟布局返回对齐后的页号与可视窗口快照 */
export function applyCanvasAnchoredScroll(
  canvas: HTMLElement | null,
  v: PreviewVirtualLayoutSnapshot,
  targetScrollTop: number,
  targetPageNum: number,
  fallbackViewportHeight: number,
): AppliedAnchorScrollSnapshot | null {
  if (canvas == null || v.totalPages === 0) return null
  const clampedScroll = Math.max(0, targetScrollTop)
  if (Math.abs(canvas.scrollTop - clampedScroll) > 0.5) canvas.scrollTop = clampedScroll
  const viewportHeight = canvas.clientHeight > 0 ? canvas.clientHeight : fallbackViewportHeight
  const win = v.effectiveLayout === 'multi'
    ? findMultiPageRowWindow(v.multiLayout, clampedScroll, viewportHeight, v.overscanRows, v.pinnedIndices)
    : findSinglePageVirtualWindow(v.singleLayout, clampedScroll, viewportHeight, v.overscanPages, v.pinnedIndices)
  const pageNum = Math.max(1, Math.min(v.totalPages, Math.floor(targetPageNum || win.curPage)))
  return {
    scrollTop: clampedScroll,
    viewportHeight,
    pageNum,
    renderStart: win.renderStart,
    renderEnd: win.renderEnd,
  }
}

/** 绑定用户主动滚动/点击事件监听，立即释放锚点锁定窗口 */
export function bindCanvasAnchorRelease(el: HTMLElement | null, onRelease: () => void): () => void {
  if (el == null) return () => {}
  el.addEventListener('wheel', onRelease, { passive: true })
  el.addEventListener('pointerdown', onRelease, { passive: true })
  el.addEventListener('touchstart', onRelease, { passive: true })
  return () => {
    el.removeEventListener('wheel', onRelease)
    el.removeEventListener('pointerdown', onRelease)
    el.removeEventListener('touchstart', onRelease)
  }
}
