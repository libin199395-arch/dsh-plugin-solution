/**
 * 右键/弹出菜单视口安全区夹紧与触控长按判定纯函数（零 React/DOM 依赖，供多处菜单与 Node 单测共用）。
 */

export const CTX_MENU_EDGE_PAD_PX = 8
export const LONG_PRESS_DELAY_MS = 500
export const LONG_PRESS_MOVE_TOL_PX = 8
export const SELECTION_CACHE_TTL_MS = 15000

export type CachedTextSelection = {
  text: string
  scopeId: string
  at: number
}

/**
 * 解析 AI 润色目标文本：
 *  - 优先采用实时选区 `liveSel.trim()`；
 *  - 若实时选区为空（例如移动端触摸按钮导致失焦清空），且缓存选区 `cachedSel` 归属同一 `scopeId`、非空且未超过 `ttlMs`，则使用缓存选区；
 *  - 否则回退到整块/整节全文 `fallbackFullText.trim()`；
 *  - 当最终文本非空且不等于全文时 `isPartial = true`。
 */
export function resolvePolishTargetText(
  liveSel: string,
  cachedSel: CachedTextSelection | null,
  scopeId: string,
  fallbackFullText: string,
  nowMs: number = Date.now(),
  ttlMs: number = SELECTION_CACHE_TTL_MS,
): { text: string; isPartial: boolean } {
  const full = fallbackFullText.trim()
  const live = liveSel.trim()
  if (live !== '') {
    return { text: live, isPartial: live !== full }
  }
  if (
    cachedSel != null
    && scopeId !== ''
    && cachedSel.scopeId === scopeId
  ) {
    const cached = cachedSel.text.trim()
    const validTtl = Number.isFinite(ttlMs) && ttlMs >= 0 ? ttlMs : SELECTION_CACHE_TTL_MS
    if (
      cached !== ''
      && Number.isFinite(cachedSel.at)
      && Number.isFinite(nowMs)
      && (nowMs - cachedSel.at) <= validTtl
    ) {
      return { text: cached, isPartial: cached !== full }
    }
  }
  return { text: full, isPartial: false }
}

function readActiveDockForCtx(): { dockW: number; side: 'left' | 'right' } {
  try {
    const docEl = typeof document !== 'undefined' ? document.documentElement : null
    const raw = docEl?.getAttribute('data-sw-im-dock-w')
    if (raw == null || raw === '') return { dockW: 0, side: 'right' }
    const dockW = Number(raw)
    if (!Number.isFinite(dockW) || dockW <= 0) return { dockW: 0, side: 'right' }
    const rawSide = docEl?.getAttribute('data-sw-im-dock-side')
    return { dockW: Math.round(dockW), side: rawSide === 'left' ? 'left' : 'right' }
  } catch {
    return { dockW: 0, side: 'right' }
  }
}

/** 计算右键/弹出菜单坐标：自动 clamp 在视口安全区内，确保桌面与平板端永不溢出双侧并排助手边界或底部 */
export function clampCtxMenuPos(x: number, y: number, menuW = 220, menuH = 180, viewportW?: number, viewportH?: number): { left: number; top: number } {
  const safeX = Number.isFinite(x) ? x : CTX_MENU_EDGE_PAD_PX
  const safeY = Number.isFinite(y) ? y : CTX_MENU_EDGE_PAD_PX
  const pad = CTX_MENU_EDGE_PAD_PX
  let minBound = pad
  let vw: number
  if (typeof viewportW === 'number' && Number.isFinite(viewportW) && viewportW > 0) {
    vw = viewportW
  } else {
    const fullW = typeof window !== 'undefined' ? window.innerWidth : 1280
    const { dockW, side } = readActiveDockForCtx()
    if (dockW > 0) {
      if (side === 'left') {
        if (safeX >= dockW) {
          minBound = dockW + pad
          vw = fullW
        } else {
          vw = Math.max(320, dockW)
        }
      } else {
        const availW = Math.max(320, fullW - dockW)
        vw = safeX < availW ? availW : fullW
      }
    } else {
      vw = fullW
    }
  }
  const vh = typeof viewportH === 'number' && Number.isFinite(viewportH) && viewportH > 0
    ? viewportH
    : (typeof window !== 'undefined' ? window.innerHeight : 800)
  const safeW = Number.isFinite(menuW) && menuW > 0 ? menuW : 220
  const safeH = Number.isFinite(menuH) && menuH > 0 ? menuH : 180
  const maxLeft = Math.max(minBound, vw - safeW - pad)
  const maxTop = Math.max(pad, vh - safeH - pad)
  const left = Math.max(minBound, Math.min(safeX, maxLeft))
  const top = Math.max(pad, Math.min(safeY, maxTop))
  return { left: Math.round(left), top: Math.round(top) }
}

/** 触控长按防误触位移判断：移动距离 >= 8px 即取消长按，避免干扰正常滚动与选字 */
export function isLongPressMoveExceeded(
  startX: number,
  startY: number,
  curX: number,
  curY: number,
  tolPx = LONG_PRESS_MOVE_TOL_PX,
): boolean {
  if (!Number.isFinite(startX) || !Number.isFinite(startY) || !Number.isFinite(curX) || !Number.isFinite(curY)) {
    return true
  }
  return Math.hypot(curX - startX, curY - startY) >= tolPx
}
