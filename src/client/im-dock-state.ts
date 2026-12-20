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
    if (root == null || typeof root.getBoundingClientRect !== 'function') return 0
    const top = root.getBoundingClientRect().top
    return Number.isFinite(top) && top > 0 ? Math.min(120, Math.round(top)) : 0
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
  el: { style?: Pick<CSSStyleDeclaration, 'setProperty'> },
  doc?: Pick<Document, 'querySelector'> | null,
): void {
  const topPx = measureWorkspaceTopOffset(doc)
  const leftPx = measureWorkspaceLeftOffset(doc)
  el.style?.setProperty('--sw-im-dock-top', String(topPx) + 'px')
  el.style?.setProperty('--sw-im-dock-left', String(leftPx) + 'px')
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
      '.sw-covlib-sheet,.sw-nlm-sheet,.sw-scned-sheet,.sw-fmt-sheet,.sw-fdm-sheet,.sw-ap-mask,.sw-ppt-mask,.sw-imp-overlay,.sw-bill-mask,.sw-sheet-artedit,.sw-xlsx-sheet,.sw-sheet.cfg',
    ) != null
  } catch {
    return false
  }
}
