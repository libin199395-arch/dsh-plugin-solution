/**
 * 工作台助手全场景右侧并排停靠状态同步、宿主标题栏偏移探测、活跃弹层探测与全局资产库热刷新事件（零外部依赖纯模块）。
 */

/** 工作台助手右侧并排停靠状态变更事件 */
export const SW_IM_DOCK_CHANGE_EVENT = 'sw-im-dock-change'

/** 全局资产库（场景 / 节点库 / 封面库 / 格式库 / 配套材料模板）变更热刷新事件 */
export const SW_LIBRARY_MUTATED_EVENT = 'sw-library-mutated'

/** 读取当前桌面端工作台助手右侧停靠预留宽度（未停靠时返回 0） */
export function getActiveImDockWidth(
  docEl?: Pick<HTMLElement, 'getAttribute'> | null,
): number {
  try {
    const el = docEl === undefined ? (typeof document !== 'undefined' ? document.documentElement : null) : docEl
    if (el == null) return 0
    const raw = el.getAttribute('data-sw-im-dock-w')
    if (raw == null || raw === '') return 0
    const n = Number(raw)
    return Number.isFinite(n) && n > 0 ? Math.round(n) : 0
  } catch {
    return 0
  }
}

/** 返回左侧工作区当前可用视口宽度（右侧并排停靠时自动扣除工作台助手停靠宽度，最低 320px） */
export function getWorkspaceAvailWidth(
  winW?: number,
  docEl?: Pick<HTMLElement, 'getAttribute'> | null,
): number {
  const baseW = typeof winW === 'number' && Number.isFinite(winW) && winW > 0
    ? winW
    : (typeof window !== 'undefined' && Number.isFinite(window.innerWidth) && window.innerWidth > 0 ? window.innerWidth : 1280)
  return Math.max(320, baseW - getActiveImDockWidth(docEl))
}

/** 判断当前是否处于桌面宽屏且非移动端/鸿蒙独立 WebView 环境（用于极端挂载时机保护 44px 宿主顶栏安全区） */
function isDesktopNonMobileHostViewport(): boolean {
  try {
    if (typeof window === 'undefined' || !Number.isFinite(window.innerWidth) || window.innerWidth <= 768) {
      return false
    }
    if ((globalThis as { __DSHM_BRIDGES__?: unknown }).__DSHM_BRIDGES__ != null) return false
    const ua = typeof navigator !== 'undefined' && typeof navigator.userAgent === 'string' ? navigator.userAgent : ''
    if (ua !== '' && !/Windows NT/i.test(ua)) {
      if (/\b(?:OpenHarmony|HarmonyOS|ArkWeb|Android|iPhone|iPad|iPod|Mobile)\b/i.test(ua)) return false
      const mtp = typeof navigator !== 'undefined' && typeof navigator.maxTouchPoints === 'number' ? navigator.maxTouchPoints : 0
      if (/Macintosh/i.test(ua) && mtp > 1) return false
    }
    return true
  } catch {
    return false
  }
}

/**
 * 测量 .sw-root 相对浏览器视口顶部的偏移量（如 DSH 桌面端原生自定义标题栏高度 ~36–44px，移动端独立 WebView 为 0），
 * 供右侧并排助手与左侧全屏管理工作台对齐上沿，避免下沉错位或遮罩染暗宿主标题栏。
 */
export function measureWorkspaceTopOffset(
  doc?: Pick<Document, 'querySelector'> | null,
): number {
  try {
    const d = doc === undefined ? (typeof document !== 'undefined' ? document : null) : doc
    if (d == null || typeof d.querySelector !== 'function') return 0
    const root = d.querySelector('.sw-root')
    if (root != null && typeof root.getBoundingClientRect === 'function') {
      const top = root.getBoundingClientRect().top
      if (Number.isFinite(top) && top > 0) return Math.min(120, Math.round(top))
    }
    if (doc === undefined && isDesktopNonMobileHostViewport()) {
      const fallback = d.querySelector('.sw-home, .sw-work')
      if (fallback != null && typeof fallback.getBoundingClientRect === 'function') {
        const top = fallback.getBoundingClientRect().top
        if (Number.isFinite(top) && top > 0) return Math.min(120, Math.round(top))
      }
    }
    return 0
  } catch {
    return 0
  }
}

/** 测量 .sw-root 相对视口左侧的偏移量（当用户手动展开 DSH 左侧宿主栏时同步避让） */
export function measureWorkspaceLeftOffset(
  doc?: Pick<Document, 'querySelector'> | null,
): number {
  try {
    const d = doc === undefined ? (typeof document !== 'undefined' ? document : null) : doc
    if (d == null || typeof d.querySelector !== 'function') return 0
    const root = d.querySelector('.sw-root')
    if (root == null || typeof root.getBoundingClientRect !== 'function') return 0
    const left = root.getBoundingClientRect().left
    return Number.isFinite(left) && left > 0 ? Math.min(480, Math.round(left)) : 0
  } catch {
    return 0
  }
}

let activeRootObserver: ResizeObserver | null = null
let activeObservedRoot: Element | null = null

function refreshDockHostOffsets(
  el: { style?: Partial<Pick<CSSStyleDeclaration, 'setProperty' | 'removeProperty'>> },
  doc?: Pick<Document, 'querySelector'> | null,
): void {
  const topPx = measureWorkspaceTopOffset(doc)
  const leftPx = measureWorkspaceLeftOffset(doc)
  if (topPx > 0) {
    el.style?.setProperty?.('--sw-im-dock-top', String(topPx) + 'px')
  } else if (doc === undefined && isDesktopNonMobileHostViewport()) {
    // 桌面宽屏极端挂载时机若暂测得 0，不写死 0px，交由 CSS var(--sw-im-dock-top, 44px) 兜底保护宿主 44px 顶栏
    el.style?.removeProperty?.('--sw-im-dock-top')
  } else {
    el.style?.setProperty?.('--sw-im-dock-top', '0px')
  }
  el.style?.setProperty?.('--sw-im-dock-left', String(leftPx) + 'px')
}

/** 同步工作台助手右侧停靠宽度与宿主边界至根文档属性与 CSS 变量（兼容 Portal 顶层弹层，卸载时彻底清理） */
export function syncDocumentImDock(
  layout: { active: boolean; width: number },
  docEl?: (Pick<HTMLElement, 'setAttribute' | 'removeAttribute'> & {
    style?: Pick<CSSStyleDeclaration, 'setProperty' | 'removeProperty'>
  }) | null,
  doc?: Pick<Document, 'querySelector'> | null,
): void {
  try {
    const el = docEl === undefined ? (typeof document !== 'undefined' ? document.documentElement : null) : docEl
    if (el != null) {
      const w = layout.active && Number.isFinite(layout.width) && layout.width > 0 ? Math.round(layout.width) : 0
      if (w > 0) {
        el.setAttribute('data-sw-im-dock', '1')
        el.setAttribute('data-sw-im-dock-w', String(w))
        el.style?.setProperty('--sw-im-dock-w', String(w) + 'px')
        refreshDockHostOffsets(el, doc)
        if (docEl === undefined && typeof document !== 'undefined' && typeof ResizeObserver === 'function') {
          const rootNode = document.querySelector('.sw-root')
          if (rootNode == null) {
            if (activeRootObserver != null) {
              try { activeRootObserver.disconnect() } catch { /* ignore */ }
              activeRootObserver = null
            }
            activeObservedRoot = null
          } else if (rootNode !== activeObservedRoot || activeRootObserver == null) {
            if (activeRootObserver != null) {
              try { activeRootObserver.disconnect() } catch { /* ignore */ }
              activeRootObserver = null
            }
            activeRootObserver = new ResizeObserver(() => {
              if (document.documentElement.getAttribute('data-sw-im-dock') === '1') {
                refreshDockHostOffsets(document.documentElement)
              }
            })
            activeRootObserver.observe(rootNode)
            activeObservedRoot = rootNode
          }
        }
      } else {
        if (activeRootObserver != null) {
          try { activeRootObserver.disconnect() } catch { /* ignore */ }
          activeRootObserver = null
        }
        activeObservedRoot = null
        el.removeAttribute('data-sw-im-dock')
        el.removeAttribute('data-sw-im-dock-w')
        el.style?.removeProperty('--sw-im-dock-w')
        el.style?.removeProperty('--sw-im-dock-top')
        el.style?.removeProperty('--sw-im-dock-left')
      }
    }
    if (docEl === undefined && typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
      window.dispatchEvent(new CustomEvent(SW_IM_DOCK_CHANGE_EVENT))
    }
  } catch { /* 忽略测试环境无 DOM 情况 */ }
}

/** 广播全局资产库已发生变更，通知左侧并排打开的管理器静默热刷新 */
export function notifyLibraryMutated(): void {
  try {
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
      window.dispatchEvent(new CustomEvent(SW_LIBRARY_MUTATED_EVENT))
    }
  } catch { /* ignore */ }
}

/** 检测当前视口中是否已打开全屏管理工作台或预览弹层（桌面端打开工作台助手时自动进入右侧并排分屏，避免遮挡） */
export function hasActiveWorkspaceModalOverlay(
  doc?: Pick<Document, 'querySelector'> | null,
): boolean {
  try {
    const d = doc === undefined ? (typeof document !== 'undefined' ? document : null) : doc
    if (d == null || typeof d.querySelector !== 'function') return false
    return d.querySelector(
      '.sw-covlib-sheet,.sw-nlm-sheet,.sw-scned-sheet,.sw-fmt-sheet,.sw-fdm-sheet,.sw-kb-sheet,.sw-orig-sheet,.sw-skm-sheet,.sw-ap-mask,.sw-ppt-mask,.sw-imp-overlay,.sw-bill-mask,.sw-sheet-artedit,.sw-xlsx-sheet,.sw-sheet-cmp,.sw-vc-imgcmp-mask,.sw-rev-suboverlay,.sw-tbl-mask,.sw-sheet.cfg',
    ) != null
  } catch {
    return false
  }
}
