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

function readWorkspaceAvailWidthForCtx(fullW: number): number {
  try {
    const raw = typeof document !== 'undefined' ? document.documentElement?.getAttribute('data-sw-im-dock-w') : null
    if (raw == null || raw === '') return fullW
    const dockW = Number(raw)
    return Number.isFinite(dockW) && dockW > 0 ? Math.max(320, fullW - Math.round(dockW)) : fullW
  } catch {
    return fullW
  }
}

/** 计算右键/弹出菜单坐标：自动 clamp 在视口安全区内，确保桌面与平板端永不溢出右侧或底部 */
export function clampCtxMenuPos(x: number, y: number, menuW = 220, menuH = 180, viewportW?: number, viewportH?: number): { left: number; top: number } {
  const safeX = Number.isFinite(x) ? x : CTX_MENU_EDGE_PAD_PX
  const safeY = Number.isFinite(y) ? y : CTX_MENU_EDGE_PAD_PX
  const vw = typeof viewportW === 'number' && Number.isFinite(viewportW) && viewportW > 0
    ? viewportW
    : (() => {
        const fullW = typeof window !== 'undefined' ? window.innerWidth : 1280
        const availW = readWorkspaceAvailWidthForCtx(fullW)
        return safeX < availW ? availW : fullW
      })()
  const vh = typeof viewportH === 'number' && Number.isFinite(viewportH) && viewportH > 0
    ? viewportH
    : (typeof window !== 'undefined' ? window.innerHeight : 800)
  const safeW = Number.isFinite(menuW) && menuW > 0 ? menuW : 220
  const safeH = Number.isFinite(menuH) && menuH > 0 ? menuH : 180
  const pad = CTX_MENU_EDGE_PAD_PX
  const maxLeft = Math.max(pad, vw - safeW - pad)
  const maxTop = Math.max(pad, vh - safeH - pad)
  const left = Math.max(pad, Math.min(safeX, maxLeft))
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
