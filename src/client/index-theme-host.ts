/**
 * 客户端宿主侧栏折叠、亮暗色主题同步、分栏宽度持久化与工作台属性类型辅助（从 index.ts 拆出）。
 */
import { Component, createElement as h, useEffect, useRef, useState } from 'react'
import type { ImDockLayoutState, ImDockSide } from './im-center.js'
import type { Node, RUnit, Stage } from './ui-shared.js'
import type { VersionsInitialCompareReq } from './versions.js'
import { resolveNodeToastTitle, type NodeToastBodyLike, type NodeToastRespLike } from './material-source-label.js'

export { resolveNodeToastTitle, type NodeToastBodyLike, type NodeToastRespLike }

export interface ImDockWorkbenchSnapshot {
  detailExpanded: boolean
  detailW: number | null
}

/** Prompt 561：工作台助手并排时保留常驻目录树的最小主工作区可用宽度 */
export const IM_DOCK_KEEP_OUTLINE_MIN_AVAIL_W = 820
/** Prompt 561：三栏并排（目录 + 正文 + 助手）时目录树保底宽度 */
export const IM_DOCK_MIN_OUTLINE_W = 260
/** Prompt 561：三栏并排（目录 + 正文 + 助手）时正文详情保底宽度 */
export const IM_DOCK_MIN_DETAIL_W = 480

/** Prompt 560：工作台互斥主弹窗目标态，确保从助手或快捷入口切换时自动收起其他遮挡弹窗 */
export type WorkExclusiveModalView = 'none' | 'assemble' | 'assemble_history' | 'versions' | 'deliverables'

export interface WorkExclusiveModalState {
  asmPreviewOpen: boolean
  asmOpen: boolean
  versionsOpen: boolean
  delivOpen: boolean
  closeSecondaryOverlays: true
}

/**
 * 计算工作台主视图互斥切换后的目标开关态：
 * 仅开启 `target` 对应的主视图（`'none'` 时全关），并恒定指示同步收起所有辅助遮挡弹层。
 */
export function resolveWorkExclusiveModalState(target: WorkExclusiveModalView): WorkExclusiveModalState {
  return {
    asmPreviewOpen: target === 'assemble',
    asmOpen: target === 'assemble_history',
    versionsOpen: target === 'versions',
    delivOpen: target === 'deliverables',
    closeSecondaryOverlays: true,
  }
}

/**
 * Prompt 194 / Prompt 561：工作台与消息浮窗并排定位的状态跃迁纯函数（支持宽窄自适应三栏决策）。
 * - 进入或调整并排（active=true 且 width > 0）：首次进入保存进入前快照 `{ detailExpanded, detailW }`；
 *   - 主工作区扣除助手停靠宽度后的可用宽度 `availW >= 820px` 时，若用户进入前未手动隐藏目录，保持常驻目录树并安全钳制 `detailW`，确保目录与正文均清晰可读；
 *   - `availW < 820px`（或未传 `availW` 安全降级）时自动折叠目录树（`detailExpanded = true`）并由抽屉按钮唤出；
 * - 退出并排（!active 或 width <= 0）：清零 `imDockWidth` 并完整恢复进入前保存的 `detailExpanded` 与 `detailW`。
 */
export function applyImDockWorkbenchTransition(
  current: { detailExpanded: boolean; detailW: number | null },
  snapshot: ImDockWorkbenchSnapshot | null,
  next: ImDockLayoutState,
  opts?: { availW?: number },
): {
  imDockWidth: number
  imDockSide: ImDockSide | null
  detailExpanded: boolean
  detailW: number | null
  snapshot: ImDockWorkbenchSnapshot | null
} {
  const width = next.active ? Math.max(0, Math.round(next.width || 0)) : 0
  if (next.active && width > 0) {
    const saved = snapshot ?? {
      detailExpanded: current.detailExpanded,
      detailW: current.detailW,
    }
    const side: ImDockSide = next.side === 'left' ? 'left' : 'right'
    const availW = opts?.availW
    const canKeepOutline = typeof availW === 'number' && Number.isFinite(availW) && availW >= IM_DOCK_KEEP_OUTLINE_MIN_AVAIL_W
    if (canKeepOutline) {
      const nextExpanded = saved.detailExpanded === true
      if (!nextExpanded) {
        const maxDetailW = Math.max(IM_DOCK_MIN_DETAIL_W, Math.round(availW - IM_DOCK_MIN_OUTLINE_W))
        const baseDetailW = current.detailW ?? saved.detailW ?? Math.round(availW * 0.64)
        const clampedDetailW = Math.max(IM_DOCK_MIN_DETAIL_W, Math.min(Math.round(baseDetailW), maxDetailW))
        return {
          imDockWidth: width,
          imDockSide: side,
          detailExpanded: false,
          detailW: clampedDetailW,
          snapshot: saved,
        }
      }
      return {
        imDockWidth: width,
        imDockSide: side,
        detailExpanded: true,
        detailW: current.detailW,
        snapshot: saved,
      }
    }
    return {
      imDockWidth: width,
      imDockSide: side,
      detailExpanded: true,
      detailW: current.detailW,
      snapshot: saved,
    }
  }
  if (snapshot != null) {
    return {
      imDockWidth: 0,
      imDockSide: null,
      detailExpanded: snapshot.detailExpanded,
      detailW: snapshot.detailW,
      snapshot: null,
    }
  }
  return {
    imDockWidth: 0,
    imDockSide: null,
    detailExpanded: current.detailExpanded,
    detailW: current.detailW,
    snapshot: null,
  }
}





// 只允许 type-only：api.ts 是服务端契约层，运行时导入会把 node:fs 一类拖进客户端包

// 纯逻辑（§⑦ 闸门 / §⑥ 口径旧）：零 node: 依赖，所以可以运行时 import 进浏览器包；
// 同时 tsc 会把它编到 lib/gatelogic.js，`test/gatelogic.mjs` 直接测这几个纯函数。


/** 详情栏拖拽宽度的本地记忆（2026-12-01 升级 key 版本号，启用更宽的默认阅读宽度） */
export const DETAIL_W_KEY = 'sw-detail-w-v2'
export function readDetailWidth(): number | null {
  try {
    const raw = localStorage.getItem(DETAIL_W_KEY)
    if (raw == null || raw === '') return null
    const n = Number(raw)
    return Number.isFinite(n) && n >= 280 ? Math.round(n) : null
  } catch { return null }
}
export function saveDetailWidth(w: number): void {
  try { localStorage.setItem(DETAIL_W_KEY, String(Math.round(w))) } catch { /* 忽略 */ }
}

/** Prompt 182：工作台双栏左右布局互换记忆（false = 左详情/右目录，true = 左目录/右详情） */
const PANE_SWAP_KEY = 'sw-pane-swapped'
export function readPaneSwapped(): boolean {
  try { return localStorage.getItem(PANE_SWAP_KEY) === '1' } catch { return false }
}
export function savePaneSwapped(swapped: boolean): void {
  try { localStorage.setItem(PANE_SWAP_KEY, swapped ? '1' : '0') } catch { /* 忽略 */ }
}

/** Prompt 220 / Prompt 222 / Prompt 228：全工作台 3 态外观偏好（跟随 DSH / 浅色 / 深色）、只读宿主主题探测与 Portal 根属性同步（严格不污染 DSH 宿主） */
export type SwThemeMode = 'light' | 'dark'
export type SwThemePref = 'auto' | 'light' | 'dark'
export const SW_THEME_STORAGE_KEY = 'sw-theme-mode'
export const SW_THEME_CHANGE_EVENT = 'sw-theme-change'
export const SW_HOST_THEME_SYNC_EVENT = 'sw-host-theme-sync'

/** DSH 0.4.0-rc.2 `ctx.theme` 服务实时同步的宿主明暗态（`null` 表示未注入或使用 DOM 探测） */
export function setHostThemeSchemeFromService(scheme: SwThemeMode | null): void {
  const next: SwThemeMode | null = scheme === 'dark' || scheme === 'light' ? scheme : null
  const g = globalThis as { __swHostThemeScheme?: SwThemeMode | null }
  if (g.__swHostThemeScheme === next) return
  g.__swHostThemeScheme = next
  try {
    if (typeof window !== 'undefined' && typeof CustomEvent === 'function') {
      window.dispatchEvent(new CustomEvent(SW_HOST_THEME_SYNC_EVENT, { detail: next }))
    }
  } catch { /* 忽略非浏览器环境异常 */ }
}

export function getHostThemeSchemeFromService(): SwThemeMode | null {
  const v = (globalThis as { __swHostThemeScheme?: unknown }).__swHostThemeScheme
  return v === 'dark' || v === 'light' ? v : null
}

function parseCssColorLuminance(raw: string | null | undefined): number | null {
  if (typeof raw !== 'string') return null
  const s = raw.trim().toLowerCase()
  if (s === '' || s === 'transparent') return null
  const rgb = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/.exec(s)
  if (rgb != null) {
    const a = rgb[4] != null ? Number(rgb[4]) : 1
    if (!Number.isFinite(a) || a <= 0) return null
    const r = Number(rgb[1])
    const g = Number(rgb[2])
    const b = Number(rgb[3])
    if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) return null
    return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255
  }
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/.exec(s)
  if (hex != null) {
    const h = hex[1]
    const r = parseInt(h.length === 3 ? h[0] + h[0] : h.slice(0, 2), 16)
    const g = parseInt(h.length === 3 ? h[1] + h[1] : h.slice(2, 4), 16)
    const b = parseInt(h.length === 3 ? h[2] + h[2] : h.slice(4, 6), 16)
    return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255
  }
  return null
}

function readHostThemeSignal(el: {
  className?: string
  getAttribute?: (name: string) => string | null
} | null | undefined): SwThemeMode | null {
  if (el == null) return null
  // DSH 0.4.0-rc.2 `ThemePresenter`：暗色在 body 上写入空属性 `data-ds-dark-theme=""`，亮色移除该属性
  if (el.getAttribute?.('data-ds-dark-theme') != null) return 'dark'
  // DSH 0.4.0-rc.2 `ThemePresenter`：在 documentElement 上写入 `data-ds-theme-source="light"|"dark"|"system"`
  const dsSource = el.getAttribute?.('data-ds-theme-source')?.trim().toLowerCase()
  if (dsSource === 'dark') return 'dark'
  if (dsSource === 'light') return 'light'
  for (const attr of ['data-theme', 'data-color-scheme', 'data-mode']) {
    const v = el.getAttribute?.(attr)?.trim().toLowerCase()
    if (v != null && v !== '') {
      if (v === 'dark' || v.startsWith('dark-') || v.endsWith('-dark')) return 'dark'
      if (v === 'light' || v.startsWith('light-') || v.endsWith('-light')) return 'light'
    }
  }
  const cls = typeof el.className === 'string' ? el.className : ''
  if (cls !== '') {
    const tokens = cls.split(/\s+/).filter((t) => t !== '' && t !== 'sw-dark')
    if (tokens.some((t) => /(?:^|[-_])dark(?:$|[-_])/i.test(t))) return 'dark'
    if (tokens.some((t) => /(?:^|[-_])light(?:$|[-_])/i.test(t))) return 'light'
  }
  return null
}

export interface HostThemeDetectEnv {
  doc?: {
    documentElement?: { className?: string; getAttribute?: (name: string) => string | null } | null
    body?: { className?: string; getAttribute?: (name: string) => string | null } | null
  } | null
  win?: {
    getComputedStyle?: (el: unknown) => { backgroundColor?: string; colorScheme?: string } | null
    matchMedia?: (query: string) => { matches?: boolean } | null
  } | null
}

/** 只读探测 DSH 宿主当前亮/暗外观（优先使用 0.4.0-rc.2 `ctx.theme`，再查 DOM 属性/样式，绝不修改宿主 DOM） */
export function detectHostDarkTheme(env?: HostThemeDetectEnv): boolean {
  try {
    if (env === undefined) {
      const fromSvc = getHostThemeSchemeFromService()
      if (fromSvc != null) return fromSvc === 'dark'
    }
    const doc = env?.doc !== undefined ? env.doc : (typeof document !== 'undefined' ? document : null)
    const win = env?.win !== undefined ? env.win : (typeof window !== 'undefined' ? window : null)
    const rootSig = readHostThemeSignal(doc?.documentElement)
    if (rootSig != null) return rootSig === 'dark'
    const bodySig = readHostThemeSignal(doc?.body)
    if (bodySig != null) return bodySig === 'dark'
    if (win != null && typeof win.getComputedStyle === 'function') {
      if (doc?.documentElement != null) {
        const cs = String(win.getComputedStyle(doc.documentElement as Element)?.colorScheme ?? '').trim().toLowerCase()
        if (cs === 'dark') return true
        if (cs === 'light') return false
      }
      for (const el of [doc?.body, doc?.documentElement]) {
        if (el == null) continue
        const bg = win.getComputedStyle(el as Element)?.backgroundColor
        const lum = parseCssColorLuminance(bg)
        if (lum != null) return lum < 0.35
      }
    }
    if (win != null && typeof win.matchMedia === 'function') {
      return win.matchMedia('(prefers-color-scheme: dark)')?.matches === true
    }
    return false
  } catch {
    return false
  }
}

export function readStoredThemePref(storage?: Pick<Storage, 'getItem'> | null): SwThemePref {
  try {
    const store = storage === undefined ? (typeof localStorage !== 'undefined' ? localStorage : null) : storage
    const v = store?.getItem(SW_THEME_STORAGE_KEY)
    if (v === 'auto' || v === 'light' || v === 'dark') return v
    return 'auto'
  } catch {
    return 'auto'
  }
}

export function writeThemePref(pref: SwThemePref, storage?: Pick<Storage, 'setItem'> | null): void {
  try {
    const store = storage === undefined ? (typeof localStorage !== 'undefined' ? localStorage : null) : storage
    store?.setItem(SW_THEME_STORAGE_KEY, pref)
  } catch { /* 忽略 */ }
}

export function readStoredThemeMode(storage?: Pick<Storage, 'getItem'> | null): SwThemeMode | null {
  const pref = readStoredThemePref(storage)
  return pref === 'auto' ? null : pref
}

export function readThemeMode(storage?: Pick<Storage, 'getItem'> | null, env?: HostThemeDetectEnv): SwThemeMode {
  const pref = readStoredThemePref(storage)
  if (pref !== 'auto') return pref
  return detectHostDarkTheme(env) ? 'dark' : 'light'
}

export function saveThemeMode(mode: SwThemeMode, storage?: Pick<Storage, 'setItem'> | null): void {
  writeThemePref(mode, storage)
}

export function syncDocumentTheme(
  mode: SwThemeMode,
  docEl?: Pick<HTMLElement, 'setAttribute' | 'removeAttribute'> | null,
): void {
  try {
    const el = docEl === undefined ? (typeof document !== 'undefined' ? document.documentElement : null) : docEl
    if (el == null) return
    if (mode === 'dark') el.setAttribute('data-sw-theme', 'dark')
    else el.removeAttribute('data-sw-theme')
  } catch { /* 忽略 */ }
}

export {
  LIGHT_PALETTE_OPTIONS,
  SW_LIGHT_PALETTE_KEY,
  SW_PALETTE_CHANGE_EVENT,
  isSwLightPalette,
  readStoredLightPalette,
  syncDocumentLightPalette,
  writeLightPalette,
  type LightPaletteOption,
  type SwLightPalette,
} from './light-palette.js'

/** 渲染兜底：崩了就把错误画出来，别白屏。 */
export class Boundary extends Component<{ children?: unknown }, { err: string }> {
  constructor(props: { children?: unknown }) {
    super(props)
    this.state = { err: '' }
  }
  static getDerivedStateFromError(e: unknown): { err: string } {
    return { err: e instanceof Error ? (e.stack ?? e.message) : String(e) }
  }
  render(): unknown {
    if (this.state.err !== '') {
      return h('div', { style: { padding: '18px 20px', font: '12px/1.7 var(--sw-font-mono)', color: '#991b1b', background: '#fef2f2', height: '100%', overflow: 'auto', whiteSpace: 'pre-wrap' } },
        '方案工作台：面板渲染出错\n\n' + this.state.err,
      )
    }
    return this.props.children
  }
}

export const NS = 'dsh-plugin-solution'
export const UI_REV = 'r45'
export const PANEL_ID = 'solution'
export const TAB_ID = 'dsh-plugin-solution'
export const TAB_KIND = 'solution'

export type SlotsCtx = {
  slots: {
    inject(slot: string, register: () => unknown): void
    register(meta: Record<string, unknown>, component?: unknown): unknown
  }
  effect(fn: () => unknown, label?: string): void
  layout?: {
    panelInfo?: { getSnapshot?(): { activePanelId: string | null } }
    sidebarInfo?: {
      getSnapshot?():
        | boolean
        | {
            open?: boolean
            isOpen?: boolean
            expanded?: boolean
            visible?: boolean
            collapsed?: boolean
          }
    }
    selectPanel(panelId: string | null): void
    beginNavigation?(): AbortSignal
    toggleSidebar?(): void
    closeSidebar?(): void
    closeLeftbar?(): void
    setSidebarOpen?(open: boolean): void
    isSidebarOpen?(): boolean
    sidebarOpen?: boolean
    sidebarCollapsed?: boolean
    openRightbar?(track: boolean, fullscreen: boolean): void
    closeRightbar?(): void
  }
  sidebarRight?: { openTab(kind: string, options?: unknown): void }
  sidebarRightTabs?: { register(def: Record<string, unknown>): () => void }
}

/**
 * Prompt 187 / Prompt 193：进入主列「方案工作台」时安全尝试收起宿主左侧对话栏（仅走公开 layout API，严禁 hack 宿主 DOM/CSS）。
 * 1. 优先调用显式关闭方法（closeSidebar / closeLeftbar / setSidebarOpen(false)）；
 * 2. 若宿主仅暴露官方 toggleSidebar（对应 Ctrl+B），按以下顺序判定是否处于展开态：
 *    - 先查公开状态字段或快照（isSidebarOpen / sidebarOpen / sidebarCollapsed / sidebarInfo.getSnapshot）；
 *    - 若宿主未提供状态字段，则在桌面宽屏（window.innerWidth >= 900）下通过工作台根容器 rect.left >= 160 判定左侧栏已展开，
 *      此时调用一次官方 toggleSidebar()；rect.left < 160 表明已收起，绝不误开。
 */
export function tryCollapseHostLeftSidebar(
  layout?: SlotsCtx['layout'],
  containerEl?: { getBoundingClientRect(): { left: number } } | null,
): boolean {
  if (layout == null) return false
  try {
    if (typeof layout.closeSidebar === 'function') {
      layout.closeSidebar()
      return true
    }
    if (typeof layout.closeLeftbar === 'function') {
      layout.closeLeftbar()
      return true
    }
    if (typeof layout.setSidebarOpen === 'function') {
      layout.setSidebarOpen(false)
      return true
    }
    if (typeof layout.toggleSidebar === 'function') {
      let explicitExpanded: boolean | null = null
      if (typeof layout.isSidebarOpen === 'function') {
        const v = layout.isSidebarOpen()
        if (typeof v === 'boolean') explicitExpanded = v
      } else if (typeof layout.sidebarOpen === 'boolean') {
        explicitExpanded = layout.sidebarOpen
      } else if (typeof layout.sidebarCollapsed === 'boolean') {
        explicitExpanded = !layout.sidebarCollapsed
      } else if (typeof layout.sidebarInfo?.getSnapshot === 'function') {
        const snap = layout.sidebarInfo.getSnapshot()
        if (typeof snap === 'boolean') {
          explicitExpanded = snap
        } else if (snap != null && typeof snap === 'object') {
          if (typeof snap.open === 'boolean') explicitExpanded = snap.open
          else if (typeof snap.isOpen === 'boolean') explicitExpanded = snap.isOpen
          else if (typeof snap.expanded === 'boolean') explicitExpanded = snap.expanded
          else if (typeof snap.visible === 'boolean') explicitExpanded = snap.visible
          else if (typeof snap.collapsed === 'boolean') explicitExpanded = !snap.collapsed
        }
      }
      if (explicitExpanded === true) {
        layout.toggleSidebar()
        return true
      }
      if (explicitExpanded === false) {
        return false
      }
      if (containerEl != null && typeof containerEl.getBoundingClientRect === 'function') {
        const vw = typeof window !== 'undefined' && typeof window.innerWidth === 'number'
          ? window.innerWidth
          : 0
        const rect = containerEl.getBoundingClientRect()
        if (vw >= 900 && typeof rect?.left === 'number' && Number.isFinite(rect.left) && rect.left >= 160) {
          layout.toggleSidebar()
          return true
        }
      }
    }
  } catch { /* 宿主版本兼容静默降级 */ }
  return false
}

export const inject = ['slots', 'layout', 'sidebarRightTabs', 'sidebarRight']

/* ---------------- 图标 ---------------- */
function svgBox(props: { size?: number; active?: boolean }): Record<string, unknown> {
  const s = Math.max(12, Math.round(props.size ?? 18))
  return {
    width: s, height: s, viewBox: '0 0 24 24', fill: 'none',
    stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round',
    'aria-hidden': 'true', focusable: 'false',
  }
}

interface WorkbenchLiveStatusSnapshot {
  runningProjects: number
  runningUnits: number
  pendingApprovals: number
}

const WORKBENCH_LIVE_STATUS_EVENT = 'sw-workbench-live-status'
const WORKBENCH_LIVE_POLL_URL = '/_dsh/dsh-plugin-solution/im/pending-approvals'
const WORKBENCH_LIVE_POLL_MS = 4000
const WORKBENCH_LIVE_STALE_MS = 5000

let workbenchLiveState: WorkbenchLiveStatusSnapshot = {
  runningProjects: 0,
  runningUnits: 0,
  pendingApprovals: 0,
}
let workbenchLiveLastEventAt = 0
const workbenchLiveListeners = new Set<(snap: WorkbenchLiveStatusSnapshot) => void>()
let workbenchLivePollTimer: ReturnType<typeof setInterval> | null = null
let workbenchLiveWindowBound = false
let workbenchLiveInflight = false

function normalizeLiveCount(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0
}

function applyWorkbenchLiveSnapshot(next: WorkbenchLiveStatusSnapshot): void {
  if (
    workbenchLiveState.runningProjects === next.runningProjects
    && workbenchLiveState.runningUnits === next.runningUnits
    && workbenchLiveState.pendingApprovals === next.pendingApprovals
  ) {
    return
  }
  workbenchLiveState = next
  ;(globalThis as { __swLiveStatus?: WorkbenchLiveStatusSnapshot }).__swLiveStatus = next
  try {
    if (typeof window !== 'undefined' && typeof CustomEvent === 'function') {
      window.dispatchEvent(new CustomEvent('sw-workbench-live-sync', { detail: next }))
    }
  } catch { /* 忽略非浏览器环境异常 */ }
  for (const fn of workbenchLiveListeners) {
    try { fn(next) } catch { /* 忽略单个订阅方异常 */ }
  }
}

function onWorkbenchLiveStatusEvent(ev: Event): void {
  const detail = (ev as CustomEvent<Partial<WorkbenchLiveStatusSnapshot> | null> | null)?.detail
  if (detail == null || typeof detail !== 'object') return
  workbenchLiveLastEventAt = Date.now()
  applyWorkbenchLiveSnapshot({
    runningProjects: normalizeLiveCount(detail.runningProjects),
    runningUnits: normalizeLiveCount(detail.runningUnits),
    pendingApprovals: normalizeLiveCount(detail.pendingApprovals),
  })
}

async function pollWorkbenchLiveFallback(): Promise<void> {
  if (workbenchLiveListeners.size === 0 || workbenchLiveInflight) return
  if (workbenchLiveLastEventAt > 0 && Date.now() - workbenchLiveLastEventAt <= WORKBENCH_LIVE_STALE_MS) return
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
  if (typeof fetch !== 'function') return
  workbenchLiveInflight = true
  try {
    const r = await fetch(WORKBENCH_LIVE_POLL_URL + '?_t=' + String(Date.now()), { cache: 'no-store' })
    if (!r.ok) return
    const j = (await r.json()) as {
      ok?: boolean
      totalActions?: unknown
      runningProjects?: unknown
      runningUnits?: unknown
      items?: Array<{ count?: unknown }>
    }
    if (j == null || j.ok !== true) return
    if (workbenchLiveLastEventAt > 0 && Date.now() - workbenchLiveLastEventAt <= WORKBENCH_LIVE_STALE_MS) return
    let pending = normalizeLiveCount(j.totalActions)
    if (pending === 0 && Array.isArray(j.items)) {
      for (const it of j.items) pending += normalizeLiveCount(it?.count)
    }
    applyWorkbenchLiveSnapshot({
      runningProjects: normalizeLiveCount(j.runningProjects),
      runningUnits: normalizeLiveCount(j.runningUnits),
      pendingApprovals: pending,
    })
  } catch { /* 网络或离线环境静默降级 */ } finally {
    workbenchLiveInflight = false
  }
}

function onWorkbenchLiveVisibilityChange(): void {
  if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
    void pollWorkbenchLiveFallback()
  }
}

function subscribeWorkbenchLiveStatus(listener: (snap: WorkbenchLiveStatusSnapshot) => void): () => void {
  workbenchLiveListeners.add(listener)
  if (!workbenchLiveWindowBound && typeof window !== 'undefined') {
    workbenchLiveWindowBound = true
    try { window.addEventListener(WORKBENCH_LIVE_STATUS_EVENT, onWorkbenchLiveStatusEvent as EventListener) } catch { /* ignore */ }
    try {
      if (typeof document !== 'undefined') {
        document.addEventListener('visibilitychange', onWorkbenchLiveVisibilityChange)
      }
    } catch { /* ignore */ }
  }
  if (workbenchLivePollTimer == null && typeof setInterval === 'function') {
    const timer = setInterval(() => {
      void pollWorkbenchLiveFallback()
    }, WORKBENCH_LIVE_POLL_MS)
    if (timer != null && typeof (timer as unknown as { unref?: () => void }).unref === 'function') {
      ;(timer as unknown as { unref: () => void }).unref()
    }
    workbenchLivePollTimer = timer
  }
  return () => {
    workbenchLiveListeners.delete(listener)
    if (workbenchLiveListeners.size === 0) {
      if (workbenchLivePollTimer != null) {
        clearInterval(workbenchLivePollTimer)
        workbenchLivePollTimer = null
      }
      if (workbenchLiveWindowBound && typeof window !== 'undefined') {
        workbenchLiveWindowBound = false
        try { window.removeEventListener(WORKBENCH_LIVE_STATUS_EVENT, onWorkbenchLiveStatusEvent as EventListener) } catch { /* ignore */ }
        try {
          if (typeof document !== 'undefined') {
            document.removeEventListener('visibilitychange', onWorkbenchLiveVisibilityChange)
          }
        } catch { /* ignore */ }
      }
    }
  }
}

/** 侧栏入口图标：只交图标本身，行高/内边距/对齐/选中态全部由 shell 的
 *  `sidebar.panellist` 行负责 —— 与「插件」「自动化任务」这些同级入口同一个外观。
 *  早期版本在插件里把整行改写成「新会话」那种大按钮（居中文案 + 边框 + 灰底），
 *  宿主换成了带标签、图钉、hover 底色的导航行之后，那套 `!important` 就成了
 *  「大卡片压在行上、图钉被挤到边上」的双层错位。别再拿 CSS 去改宿主行。
 *  有运行中项目或待审批时，仅在等尺寸图标盒右上角叠加微灯，不改变行布局。 */
export function IconSolution(props: { size?: number; active?: boolean }): unknown {
  const [live, setLive] = useState<WorkbenchLiveStatusSnapshot>(() => workbenchLiveState)
  useEffect(() => {
    setLive(workbenchLiveState)
    return subscribeWorkbenchLiveStatus(setLive)
  }, [])
  const svg = h('svg', { ...svgBox(props), strokeWidth: 1.8 },
    h('rect', { x: 3, y: 3.5, width: 18, height: 17, rx: 3 }),
    h('path', { d: 'M9.2 3.5v17M9.2 12h11.8' }),
  )
  const hasApproval = live.pendingApprovals > 0
  const hasRunning = live.runningProjects > 0 || live.runningUnits > 0
  if (!hasApproval && !hasRunning) return svg
  const s = Math.max(12, Math.round(props.size ?? 18))
  return h('span', {
    className: 'sw-nav-ico-wrap',
    style: { width: String(s) + 'px', height: String(s) + 'px' },
  },
    svg,
    h('span', {
      className: 'sw-nav-ico-dot ' + (hasApproval ? 'is-approval' : 'is-run'),
      'aria-hidden': 'true',
    }),
  )
}

/**
 * DSH 0.4.0-rc.2 `sidebar.panellist.trailing` 导航行尾部非交互状态计数：
 *  - 仅在侧栏展开态（`wide === true`）且存在运行中节点或待审批操作时渲染紧凑数字徽标；
 *  - 折叠窄轨（`wide === false`）直接返回 `null`（由上方 `IconSolution` 微灯指示，避免双点叠加）；
 *  - 严格不含任何交互控件，且标记 `aria-hidden="true"` 遵循宿主可访问性契约。
 */
export function SidebarPanelTrailing(props: { wide?: boolean; active?: boolean }): unknown {
  const [live, setLive] = useState<WorkbenchLiveStatusSnapshot>(() => workbenchLiveState)
  useEffect(() => {
    setLive(workbenchLiveState)
    return subscribeWorkbenchLiveStatus(setLive)
  }, [])
  if (props?.wide !== true) return null
  const hasApproval = live.pendingApprovals > 0
  const runCount = Math.max(live.runningUnits, live.runningProjects)
  if (!hasApproval && runCount === 0) return null
  const count = hasApproval ? live.pendingApprovals : runCount
  const text = count > 99 ? '99+' : String(count)
  return h('span', {
    className: 'sw-nav-trail ' + (hasApproval ? 'is-approval' : 'is-run'),
    'aria-hidden': 'true',
  }, text)
}

/* ---------------- 全项目节点内容搜索（仅当前版本） ---------------- */


/* ---------------- 表单节点弹窗（v0.12.0：分组 + 两列 + 页脚常驻） ---------------- */

/* ---------------- 真实数据 ---------------- */


/** 本地阶段键：只用于分组、配色、只看问题；展示文案一律优先 units[].stage */
export const stageOf = (u: RUnit): Stage => {
  if (u.status === 'done') return 'done'
  if (u.status === 'blocked') return 'blocked'
  if (u.status === 'doing') return u.phase === 'review' ? 'review' : 'writing'
  return u.phase === 'rework' ? 'rework' : 'pending'
}

/** 数组长度（接口字段缺失时按 0 算） */
export function listLen(v: unknown): number { return Array.isArray(v) ? v.length : 0 }

/** 「跳过：id（原因）」尾巴，没有跳过项时为空串 */
export function skippedTail(v: unknown): string {
  if (!Array.isArray(v) || v.length === 0) return ''
  return '；跳过：' + v.map((x) => {
    const o = (x ?? {}) as { id?: unknown; reason?: unknown }
    return String(o.id ?? '') + (o.reason != null && o.reason !== '' ? '（' + String(o.reason) + '）' : '')
  }).join('、')
}

/** 诊断开关：默认关；localStorage['sw-debug']='1' 或 URL 带 ?swdebug=1 才显示 */
export function debugOn(): boolean {
  try { if (window.localStorage.getItem('sw-debug') === '1') return true } catch { /* 隐私模式：当没开 */ }
  try { return new URLSearchParams(window.location.search).get('swdebug') === '1' } catch { return false }
}

/**
 * 布局诊断徽标（v0.15.0，临时定位工具）：老板窗口很宽、右侧却留一片白，
 * 靠肉眼分不清是"某个 flex 层没 grow"还是"宿主给的容器就窄"。这里直接把每一层的
 * getBoundingClientRect().width 打出来：window / .sw-root / .sw-mid / .sw-left / .sw-main / .sw-detail，
 * 外加 **.sw-root 的父元素宽度**(= 宿主容器) 与 dpr。点一下折叠，再点展开。
 */
export function LayoutProbe(): unknown {
  const [open, setOpen] = useState(true)
  const [txt, setTxt] = useState('diag …')
  const boxRef = useRef<HTMLElement | null>(null)
  useEffect(() => {
    const measure = (): void => {
      const root = (boxRef.current?.closest('.sw-root') ?? null) as HTMLElement | null
      if (root == null) return
      const w = (sel: string): string => {
        const el = root.querySelector(sel)
        return el == null ? '?' : String(Math.round(el.getBoundingClientRect().width))
      }
      const host = root.parentElement
      const dpr = typeof window.devicePixelRatio === 'number' ? window.devicePixelRatio : 1
      setTxt('w=' + String(Math.round(window.innerWidth))
        + ' root=' + String(Math.round(root.getBoundingClientRect().width))
        + ' mid=' + w('.sw-mid') + ' left=' + w('.sw-left') + ' main=' + w('.sw-main')
        + ' detail=' + w('.sw-detail')
        + ' host=' + (host == null ? '?' : String(Math.round(host.getBoundingClientRect().width)))
        + ' (dpr=' + String(dpr) + ')')
    }
    measure()
    // 首帧字体/滚动条落定后再量一次，之后靠 resize + 宿主容器尺寸变化
    const t = window.setTimeout(measure, 60)
    window.addEventListener('resize', measure)
    let ro: ResizeObserver | null = null
    const host = (boxRef.current?.closest('.sw-root')?.parentElement ?? null)
    if (host != null && typeof ResizeObserver === 'function') { ro = new ResizeObserver(measure); ro.observe(host) }
    return () => { window.clearTimeout(t); window.removeEventListener('resize', measure); if (ro != null) ro.disconnect() }
  }, [])
  return h('button', {
    className: 'sw-probe',
    ref: boxRef,
    title: '布局诊断：点一下折叠 / 展开（localStorage 里设 sw-debug=1 或 URL 加 ?swdebug=1 才会出现）',
    onClick: () => setOpen((v) => !v),
  }, open ? txt : 'diag')
}

/** Prompt 202：项目屏向顶层 Dock 暴露的工作台助手桥接句柄（跨屏不断线，且无需重挂浮窗） */
export interface WorkImBridge {
  dir: string
  nodes: Node[]
  selectedUnitId: string
  anomalyCount: number
  firstAnomalyUnitId?: string
  runningCount: number
  onDockLayoutChange: (next: ImDockLayoutState) => void
  onFocusUnit: (uid: string, keepOpen?: boolean) => void
  onOpenVersionsCompare: (req: VersionsInitialCompareReq) => void
  onPickFiles?: (uid: string) => void
  onRunUnit: (uid: string) => void
  onRerunUnit: (uid: string) => void
  onRefreshState: () => void
}
