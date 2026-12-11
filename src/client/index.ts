/**
 * dsh-plugin-solution 客户端（数据一律走 /state 真接口；2026-11-17 起已删掉 MOCK 假数据）
 *
 * 交互主线（用户定的三条）：
 *  1. 进入先「定项目」：填项目名 → 建项目 + 绑一个新会话（骨架里只做界面）；
 *  2. 定完进入分屏：左会话、右面板（面板挂在右侧栏 tab，不占主列）；
 *  3. 面板 = 汇总数字栏 + 可视化画布（点节点弹详情）+ 运行日志（弹层：按节 / 按时间）。
 *
 * 关键实现：侧栏入口被 shell 派发到 main 面板；main 面板挂载时**立刻**
 * 打开右侧 tab 并把主列切回 conversation —— 于是用户点一下就是分屏态。
 */
import { Component, createElement as h, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { API, apiGet, apiPost, bodyOf } from './http.js'
import { VersionsPage, readVersionsFullscreenPref, writeVersionsFullscreenPref } from './versions.js'
import { ImportPage } from './import.js'
import { RevisionCenterModal } from './revision.js'
import { AssemblePreviewModal } from './assemblepreview.js'
import { DeliverableModal } from './deliverable-modal.js'
import { TransferModal } from './transfer-modal.js'
import { CloudSyncModal, cloudIconSvg } from './cloudsync-modal.js'
import {
  CLOUD_AUTO_STATE_POLL_MS,
  cloudDotClass,
  cloudToneOfAutoState,
  conflictSignatureOf,
  createEmptyCloudAutoState,
  formatCloudButtonTitle,
  formatConflictSummary,
  parseCloudAutoState,
  type CloudAutoStateSnapshot,
} from './cloudsync-auto.js'
import { CSS } from './styles/index.js'
import { Entry, type EntryOpenManagerReq } from './entry.js'
import {
  DepView, OutlineDrawer, Stats, TabBar, Tree, clampCtxMenuPos, computeModTreeFoldState,
  countSubtree, dialogName, findModById, getModTreeFoldLabels, hasDoingInMod,
  mergeSyncedProjTabs, readCurrent, readHiddenTabs, readOnlyRunning, readTabs, reorderProjTabs,
  stepCollapseModTree, stepExpandModTree, writeCurrent, writeHiddenTabs, writeOnlyRunning, writeTabs,
  type CtxMenuState, type FilterKey, type ProjTab, type TabSummary,
} from './work-tree.js'
import { ContentLinkSheet, ProjectSearchModal, type ActiveSearch } from './search-modal.js'
import { isModKey, shortcutKeyOf } from './editor-shortcuts.js'
import { LogSheet, SEL_KEY, readSel, writeSel } from './log-sheet.js'
import { DetailEmpty, Drawer, UnitPanel, nodeKindOf } from './unit-panel.js'
import { parseInlineRichRuns } from './doc-render.js'
import { stampName } from './unit-content.js'
import {
  HOME_IM_SCOPE,
  IM_MODAL_MARGIN,
  IM_MODAL_TOP_SAFE,
  ImCenterModal,
  ImFloatingBall,
  clampImModalOffset,
  clampImModalSize,
  computeImDockBox,
  displayAttachFileName,
  extractClipboardUploadFiles,
  filterImThreadsForTab,
  fmtAttachBytes,
  formatImTranscriptMarkdown,
  getAttachFileBadge,
  groupImMessages,
  groupImMessagesForRender,
  isAnonymousClipboardImage,
  isPreviewableImageExt,
  isThreadInScope,
  normalizeTabForScope,
  pickDefaultActiveThreadId,
  type ChatUiActionView,
  type ImDockLayoutState,
} from './im-center.js'

export {
  IM_MODAL_MARGIN,
  IM_MODAL_TOP_SAFE,
  clampImModalOffset,
  clampImModalSize,
  computeImDockBox,
  displayAttachFileName,
  extractClipboardUploadFiles,
  filterImThreadsForTab,
  fmtAttachBytes,
  formatImTranscriptMarkdown,
  getAttachFileBadge,
  groupImMessages,
  groupImMessagesForRender,
  isAnonymousClipboardImage,
  isPreviewableImageExt,
  isThreadInScope,
  normalizeTabForScope,
  pickDefaultActiveThreadId,
  parseInlineRichRuns,
  stampName,
}

export interface ImDockWorkbenchSnapshot {
  detailExpanded: boolean
  detailW: number | null
}

/**
 * Prompt 194：工作台与消息浮窗并排定位的状态跃迁纯函数。
 * - 进入并排（active=true）：首次进入保存进入前快照 `{ detailExpanded, detailW }`，切入聚焦正文并设置右侧避让宽度；
 * - 拖拽调宽（active=true，已处于并排）：保留首次快照，仅实时同步 `imDockWidth`；
 * - 退出并排（active=false）：清零 `imDockWidth` 并完整恢复进入前保存的 `detailExpanded` 与 `detailW`。
 */
export function applyImDockWorkbenchTransition(
  current: { detailExpanded: boolean; detailW: number | null },
  snapshot: ImDockWorkbenchSnapshot | null,
  next: ImDockLayoutState,
): {
  imDockWidth: number
  detailExpanded: boolean
  detailW: number | null
  snapshot: ImDockWorkbenchSnapshot | null
} {
  if (next.active) {
    const saved = snapshot ?? {
      detailExpanded: current.detailExpanded,
      detailW: current.detailW,
    }
    return {
      imDockWidth: Math.max(0, Math.round(next.width || 0)),
      detailExpanded: true,
      detailW: current.detailW,
      snapshot: saved,
    }
  }
  if (snapshot != null) {
    return {
      imDockWidth: 0,
      detailExpanded: snapshot.detailExpanded,
      detailW: snapshot.detailW,
      snapshot: null,
    }
  }
  return {
    imDockWidth: 0,
    detailExpanded: current.detailExpanded,
    detailW: current.detailW,
    snapshot: null,
  }
}
import { FORMAT_CHANGED_EVENT, invalidateEffectiveFormatCache, loadEffectiveFormat } from './doc-render.js'
import type { DocFormatRecord } from '../formatlib.js'
import {
  AbortModal, AddUnitModal, AssembleSheet, MoveUnitModal, PauseModal, PickFilesModal,
  ReclaimModal, RemoveModal, RetryBlockedModal,
} from './work-modals.js'
import {
  HScrollBar, InfoHelpButton, MdTableModal, STAGE_TEXT, Sheet, ThemeModePicker, UiIcon, fmtCny, fmtLocalFull, fmtNum, fmtTok, useMobileNarrow,
  type AuditData, type MaterialCard, type Mod, type Node, type RNode, type RState, type RUnit,
  type Stage, type TokUsage, type UploadResult,
} from './ui-shared.js'
import type { SearchResult, SearchResultItem } from '../search.js'
// 只允许 type-only：api.ts 是服务端契约层，运行时导入会把 node:fs 一类拖进客户端包
import type { DialogListResponse, UnitPatch, UpgradePlanView } from '../api.js'
// 纯逻辑（§⑦ 闸门 / §⑥ 口径旧）：零 node: 依赖，所以可以运行时 import 进浏览器包；
// 同时 tsc 会把它编到 lib/gatelogic.js，`test/gatelogic.mjs` 直接测这几个纯函数。
import {
  currentBaselineVersion, depsActionOf, freezeHint, freezeKind, idList,
  isRegenReasons, parseFreeze, REGEN_REASON_MANUAL, splitAffected, staleTip,
  type FreezeSummary,
} from '../gatelogic.js'

/** 详情栏拖拽宽度的本地记忆（2026-12-01 升级 key 版本号，启用更宽的默认阅读宽度） */
const DETAIL_W_KEY = 'sw-detail-w-v2'
function readDetailWidth(): number | null {
  try {
    const raw = localStorage.getItem(DETAIL_W_KEY)
    if (raw == null || raw === '') return null
    const n = Number(raw)
    return Number.isFinite(n) && n >= 280 ? Math.round(n) : null
  } catch { return null }
}
function saveDetailWidth(w: number): void {
  try { localStorage.setItem(DETAIL_W_KEY, String(Math.round(w))) } catch { /* 忽略 */ }
}

/** Prompt 182：工作台双栏左右布局互换记忆（false = 左详情/右目录，true = 左目录/右详情） */
const PANE_SWAP_KEY = 'sw-pane-swapped'
function readPaneSwapped(): boolean {
  try { return localStorage.getItem(PANE_SWAP_KEY) === '1' } catch { return false }
}
function savePaneSwapped(swapped: boolean): void {
  try { localStorage.setItem(PANE_SWAP_KEY, swapped ? '1' : '0') } catch { /* 忽略 */ }
}

/** Prompt 220 / Prompt 222 / Prompt 228：全工作台 3 态外观偏好（跟随 DSH / 浅色 / 深色）、只读宿主主题探测与 Portal 根属性同步（严格不污染 DSH 宿主） */
export type SwThemeMode = 'light' | 'dark'
export type SwThemePref = 'auto' | 'light' | 'dark'
export const SW_THEME_STORAGE_KEY = 'sw-theme-mode'
const SW_THEME_CHANGE_EVENT = 'sw-theme-change'
let mountedThemeDockCount = 0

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

/** 只读探测 DSH 宿主当前亮/暗外观（绝不修改宿主 DOM） */
export function detectHostDarkTheme(env?: HostThemeDetectEnv): boolean {
  try {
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

/** 渲染兜底：崩了就把错误画出来，别白屏。 */
class Boundary extends Component<{ children?: unknown }, { err: string }> {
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

const NS = 'dsh-plugin-solution'
const UI_REV = 'r45'
const PANEL_ID = 'solution'
const TAB_ID = 'dsh-plugin-solution'
const TAB_KIND = 'solution'

type SlotsCtx = {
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

/** 侧栏入口图标：只交图标本身，行高/内边距/对齐/选中态全部由 shell 的
 *  `sidebar.panellist` 行负责 —— 与「插件」「自动化任务」这些同级入口同一个外观。
 *  早期版本在插件里把整行改写成「新会话」那种大按钮（居中文案 + 边框 + 灰底），
 *  宿主换成了带标签、图钉、hover 底色的导航行之后，那套 `!important` 就成了
 *  「大卡片压在行上、图钉被挤到边上」的双层错位。别再拿 CSS 去改宿主行。 */
function IconSolution(props: { size?: number; active?: boolean }): unknown {
  return h('svg', { ...svgBox(props), strokeWidth: 1.8 },
    h('rect', { x: 3, y: 3.5, width: 18, height: 17, rx: 3 }),
    h('path', { d: 'M9.2 3.5v17M9.2 12h11.8' }),
  )
}

/** 由 apply 里 ctx.inject(['uiWorkspace']) 填上；拿不到就为 null（不阻塞插件加载）。 */
let openSessionApi: ((sessionId: string) => void) | null = null
/**
 * 宿主目录能力（调研 §4.3：这三个方法真实存在，以前是我们自己没赋值）：
 *  · pickDirectory()  —— native 后端才有的真 Windows 文件夹对话框（browse 后端会拒绝）
 *  · listDirectory()  —— browse 后端的逐层浏览（**只给子目录**，文件清单由 /unit/dir 给）
 *  · createDirectory()—— 建子目录（选目录时顺手新建）
 */
let pickDirApi: (() => Promise<string | null>) | null = null
let listDirApi: ((path: string) => Promise<{ entries?: Array<Record<string, unknown>>; path?: string; parent?: string }>) | null = null
let createDirApi: ((path: string, name: string) => Promise<string>) | null = null

/* ---------------- 全项目节点内容搜索（仅当前版本） ---------------- */


/* ---------------- 表单节点弹窗（v0.12.0：分组 + 两列 + 页脚常驻） ---------------- */

/* ---------------- 真实数据 ---------------- */


/**
 * 「采纳库变更（已冻结）」的计划（D 批 v0.25.0：按 lock 逐项升级）。
 *
 * 服务端出**四组**差异（结构 / 节点版本 / 内容 / 开关），客户端只负责：
 * 把要采纳的项勾出来 → 带 `apply` 发回去；**不自己算差异**（口径一律以服务端为准）。
 * `content` 组只读：有项目覆盖的节点要去「节点库变更总览」逐段采纳，升级不覆盖它。
 */
type PresetPlan = UpgradePlanView
/** 弹层里"这次要采纳什么"的勾选态（slots 初始 = 当前生效值，改动才提交） */
type PresetSel = { structure: boolean; keys: Record<string, boolean>; slots: Record<string, boolean> }

/** 本地阶段键：只用于分组、配色、只看问题；展示文案一律优先 units[].stage */
const stageOf = (u: RUnit): Stage => {
  if (u.status === 'done') return 'done'
  if (u.status === 'blocked') return 'blocked'
  if (u.status === 'doing') return u.phase === 'review' ? 'review' : 'writing'
  return u.phase === 'rework' ? 'rework' : 'pending'
}

/** 数组长度（接口字段缺失时按 0 算） */
function listLen(v: unknown): number { return Array.isArray(v) ? v.length : 0 }

/** 「跳过：id（原因）」尾巴，没有跳过项时为空串 */
function skippedTail(v: unknown): string {
  if (!Array.isArray(v) || v.length === 0) return ''
  return '；跳过：' + v.map((x) => {
    const o = (x ?? {}) as { id?: unknown; reason?: unknown }
    return String(o.id ?? '') + (o.reason != null && o.reason !== '' ? '（' + String(o.reason) + '）' : '')
  }).join('、')
}

/** 响应里的节 id：edit/add 在 node.id，remove 在 removed（可能是 id / 对象 / id 数组），给 toast 文案用 */
function respId(j: Record<string, unknown>): string {
  const node = (j.node ?? {}) as { id?: unknown }
  const r = j.removed
  const fromRemoved = Array.isArray(r) ? r[0] : (r != null && typeof r === 'object' ? (r as { id?: unknown }).id : r)
  const v = j.id ?? node.id ?? fromRemoved
  return typeof v === 'string' || typeof v === 'number' ? String(v) : ''
}


/** 诊断开关：默认关；localStorage['sw-debug']='1' 或 URL 带 ?swdebug=1 才显示 */
function debugOn(): boolean {
  try { if (window.localStorage.getItem('sw-debug') === '1') return true } catch { /* 隐私模式：当没开 */ }
  try { return new URLSearchParams(window.location.search).get('swdebug') === '1' } catch { return false }
}

/**
 * 布局诊断徽标（v0.15.0，临时定位工具）：老板窗口很宽、右侧却留一片白，
 * 靠肉眼分不清是"某个 flex 层没 grow"还是"宿主给的容器就窄"。这里直接把每一层的
 * getBoundingClientRect().width 打出来：window / .sw-root / .sw-mid / .sw-left / .sw-main / .sw-detail，
 * 外加 **.sw-root 的父元素宽度**(= 宿主容器) 与 dpr。点一下折叠，再点展开。
 */
function LayoutProbe(): unknown {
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
interface WorkImBridge {
  dir: string
  nodes: Node[]
  selectedUnitId: string
  anomalyCount: number
  runningCount: number
  onDockLayoutChange: (next: ImDockLayoutState) => void
  onFocusUnit: (uid: string, keepOpen?: boolean) => void
  onPickFiles: (uid: string) => void
  onRunUnit: (uid: string) => void
  onRerunUnit: (uid: string) => void
  onRefreshState: () => void
}

/** 项目屏：dir 就是当前对话目录（与 /dialogs[].dir 同一个字符串，不做增删斜杠）。 */
function Work(props: {
  dir: string
  name: string
  toast: (s: string) => void
  onBack: () => void
  startLib?: boolean
  startDeliverableId?: string
  startUnitId?: string
  startView?: 'project' | 'deliverables' | 'versions' | 'assemble' | ''
  startViewSeq?: number
  onOpenIm?: (threadId?: string) => void
  onImBridge?: (bridge: WorkImBridge | null) => void
  tabsbar?: unknown
  themeMode?: SwThemeMode
  themePref?: SwThemePref
  hostDark?: boolean
  onChangeThemePref?: (next: SwThemePref) => void
}): unknown {
  const path = props.dir
  const [state, setState] = useState<RState | null>(null)
  /**
   * 当前项目「生效的全局格式」（2026-12-03，方案 A）：节点正文预览按它渲染字体/字号/行距/首行缩进/
   * 表格边框与表头底纹，与格式管理 A4 预览、合稿全文预览同一口径。
   *
   * 加载口径：`doc-render.loadEffectiveFormat` 按项目目录缓存 —— 项目切换才重新拉；
   * 格式管理保存/删除后广播 `FORMAT_CHANGED_EVENT` → 清本项目缓存并重拉，不用刷新页面。
   * 宿主还没重启到带格式接口的版本时返回 null，ArtPreview 回落原有默认阅读样式。
   */
  const [docFormat, setDocFormat] = useState<DocFormatRecord | null>(null)
  const [formatRev, setFormatRev] = useState(0)
  useEffect(() => {
    const onFormatChanged = (): void => {
      invalidateEffectiveFormatCache(path)
      setFormatRev((x) => x + 1)
    }
    window.addEventListener(FORMAT_CHANGED_EVENT, onFormatChanged)
    return () => window.removeEventListener(FORMAT_CHANGED_EVENT, onFormatChanged)
  }, [path])
  useEffect(() => {
    let alive = true
    void loadEffectiveFormat(path).then((f) => { if (alive) setDocFormat(f) })
    return () => { alive = false }
  }, [path, formatRev])
  const [err, setErr] = useState('')
  /**
   * 动作级在飞态：每个动作一个 key。原来只有一个全局 busy —— 并发时先结束的那个把 busy 置 false，
   * 别的按钮就提前解锁（可重复提交）；反过来 if (busy) return 又让"另一个操作点了没反应"。
   */
  const [pending, setPending] = useState<Record<string, boolean>>({})
  /**
   * 同步的"在飞 key"登记（2026-11-17 修正）：不能只靠 `setPending` 的 updater 判重入 ——
   * React 的 updater 是渲染期才执行的，`if (skip) return` 读到的可能是旧值，
   * 同一 tick 连点两次仍能进两次。用 ref 记真值，state 只负责驱动 UI。
   */
  const inflightRef = useRef<Set<string>>(new Set())
  /** 同一 key 在飞时直接忽略（原来 if (busy) return 的替代） */
  async function run(key: string, fn: () => Promise<void> | void): Promise<void> {
    if (inflightRef.current.has(key)) return
    inflightRef.current.add(key)
    setPending((p) => ({ ...p, [key]: true }))
    try { await fn() } finally {
      inflightRef.current.delete(key)
      setPending((p) => { const n = { ...p }; delete n[key]; return n })
    }
  }
  /** 任一动作在飞：给"只能整体禁用"的地方用（详情栏/弹层入口分不清具体动作） */
  const busyAny = Object.values(pending).some(Boolean)
  /** 跨组件仍是布尔（UnitPanel/Drawer 只收到一个布尔值），恒等于 busyAny */
  const busy = busyAny
  const [mode, setMode] = useState<'module' | 'dep'>('module')
  const [filter, setFilter] = useState<FilterKey>('')
  const [sel, setSel] = useState<string | null>(null)
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({})
  // 详情左栏（v0.16.2 从右移到左）：容器宽度 < 720px 才重新生成抽屉（不用视口宽度，右侧 dock 里也不会被挤扁）。
  // v0.15.0：阈值从 900 下调到 720 —— 正常窗口下详情栏必须常驻成侧栏，不能一点就变浮层。
  const [narrow, setNarrow] = useState(false)
  const [layoutMode, setLayoutMode] = useState<'desktop' | 'tablet' | 'mobile'>('desktop')
  const [detailExpanded, setDetailExpanded] = useState(false)
  const [mobilePane, setMobilePane] = useState<'tree' | 'detail'>('tree')
  const isMobileViewport = useMobileNarrow(768)
  const [outlineOpen, setOutlineOpen] = useState(false)
  /**
   * 2026-11-25（老板：左侧详情栏能放大到约 750px）：详情栏宽度可拖拽，宽度记在 localStorage。
   * null = 用 CSS 默认 clamp；拖过之后用内联 width，并在 resize 时由 max-width 兜住。
   */
  const [detailW, setDetailW] = useState<number | null>(() => readDetailWidth())
  const [paneSwapped, setPaneSwapped] = useState<boolean>(() => readPaneSwapped())
  const detailRef = useRef<HTMLDivElement | null>(null)
  const detailDrag = useRef<{ startX: number; startW: number; lastW: number } | null>(null)
  const startDetailDrag = (e: {
    preventDefault(): void
    clientX: number
    pointerId?: number
    button?: number
    currentTarget?: EventTarget | null
  }): void => {
    if (typeof e.button === 'number' && e.button !== 0) return
    if (detailDrag.current != null) return
    const el = detailRef.current
    if (el == null) return
    e.preventDefault()
    const swappedAtStart = paneSwapped
    const startW = el.getBoundingClientRect().width
    detailDrag.current = { startX: e.clientX, startW, lastW: startW }
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'
    const minW = Math.min(360, Math.max(280, Math.floor((midRef.current?.clientWidth ?? 1200) * 0.28)))
    const maxW = Math.max(minW, (midRef.current?.clientWidth ?? 1200) - minW)
    const usePointer = typeof PointerEvent !== 'undefined' && typeof e.pointerId === 'number'
    const pointerId = usePointer ? e.pointerId : null
    const captureTarget = e.currentTarget instanceof Element ? e.currentTarget : null
    if (usePointer && pointerId != null && captureTarget != null && typeof captureTarget.setPointerCapture === 'function') {
      try { captureTarget.setPointerCapture(pointerId) } catch { /* 忽略不支持或非活动指针 */ }
    }
    const move = (ev: MouseEvent | PointerEvent): void => {
      if (pointerId != null && 'pointerId' in ev && ev.pointerId !== pointerId) return
      const d = detailDrag.current
      if (d == null) return
      const delta = swappedAtStart ? (d.startX - ev.clientX) : (ev.clientX - d.startX)
      const w = Math.round(Math.min(maxW, Math.max(minW, d.startW + delta)))
      d.lastW = w
      setDetailW(w)
    }
    const up = (ev?: MouseEvent | PointerEvent): void => {
      if (pointerId != null && ev != null && 'pointerId' in ev && ev.pointerId !== pointerId) return
      if (usePointer) {
        document.removeEventListener('pointermove', move)
        document.removeEventListener('pointerup', up)
        document.removeEventListener('pointercancel', up)
        if (pointerId != null && captureTarget != null && typeof captureTarget.releasePointerCapture === 'function') {
          try { captureTarget.releasePointerCapture(pointerId) } catch { /* 忽略 */ }
        }
      } else {
        document.removeEventListener('mousemove', move)
        document.removeEventListener('mouseup', up)
      }
      document.body.style.cursor = ''
      document.body.style.userSelect = ''
      const d = detailDrag.current
      detailDrag.current = null
      if (d != null) saveDetailWidth(d.lastW)
    }
    if (usePointer) {
      document.addEventListener('pointermove', move)
      document.addEventListener('pointerup', up)
      document.addEventListener('pointercancel', up)
    } else {
      document.addEventListener('mousemove', move)
      document.addEventListener('mouseup', up)
    }
  }
  const resetDetailWidth = (): void => {
    setDetailW(null)
    try { localStorage.removeItem(DETAIL_W_KEY) } catch { /* 忽略 */ }
  }
  // 运行日志弹层：数据由 LogSheet 自己按页签/页码拉 /log（不再预取 /runs）
  const [sheet, setSheet] = useState<'none' | 'log'>('none')
  /** v0.17.5：从统计条右侧「警告」数点进来 —— 打开日志并锁定到告警条（高亮） */
  const [sheetFocusWarn, setSheetFocusWarn] = useState(false)
  /** 2026-11-26：统一添加弹窗（内部顶部 .sw-seg 切换「添加节点 | 添加章」） */
  const [adding, setAdding] = useState(false)
  /** 2026-11-26：右键菜单直达添加弹窗时的预填项（关闭时清空） */
  const [addInit, setAddInit] = useState<{ kind?: 'task' | 'unit' | 'module'; parent?: string } | null>(null)
  /** 2026-11-26：统一删除弹窗（内部顶部 .sw-seg 切换「删除节点 | 删除章」） */
  const [removing, setRemoving] = useState(false)
  /** 2026-11-26：右键菜单直达删除弹窗时的预填项（关闭时清空） */
  const [removeInit, setRemoveInit] = useState<{ kind?: 'unit' | 'module'; unitId?: string; modId?: string } | null>(null)
  /** 2026-11-26：目录树右键快捷菜单状态 + DOM 引用 */
  const [ctxMenu, setCtxMenu] = useState<CtxMenuState | null>(null)
  const ctxMenuRef = useRef<HTMLDivElement | null>(null)
  /** 2026-11-26：右键「重命名」触发信号（透传给 Tree / NodeRow 激活行内改名） */
  const [renameReq, setRenameReq] = useState<{ kind: 'module' | 'unit'; id: string; tick: number } | null>(null)
  /** 回收确认弹层 */
  const [reclaiming, setReclaiming] = useState(false)
  /** R10：重试阻塞弹层（失败暂停的节点批量清 paused 再派工） */
  const [retrying, setRetrying] = useState(false)
  const [batching, setBatching] = useState(false)
  /**
   * v0.48.0 批处理 ③「重新生成已生成的节」：勾选态 + 关键词筛选。
   * 默认一个都不勾（141 节的项目全勾上 = 一大笔额度，必须人自己挑）。
   */
  const [batchSel, setBatchSel] = useState<Record<string, boolean>>({})
  const [batchQ, setBatchQ] = useState('')
  /** 中止确认弹层 */
  const [aborting, setAborting] = useState(false)
  /** v0.45.18：暂停确认弹层（与「中止」同一套抽屉式，先说清后果再点） */
  const [pauseAsk, setPauseAsk] = useState(false)
  /** v0.45.21：合稿进度弹窗（进度取自轮询到的 state.lastAssemble） */
  const [asmOpen, setAsmOpen] = useState(false)
  const [asmMode, setAsmMode] = useState<'assemble' | 'history'>('assemble')
  const [asmDefaultTrackChanges, setAsmDefaultTrackChanges] = useState(false)
  const [asmReqErr, setAsmReqErr] = useState('')
  const [asmPreviewOpen, setAsmPreviewOpen] = useState(() => props.startView === 'assemble')
  const [asmPreviewDrafts, setAsmPreviewDrafts] = useState<Record<string, string>>({})
  const [delivOpen, setDelivOpen] = useState(() => props.startView === 'deliverables' || (props.startDeliverableId ?? '') !== '')
  const [delivInitId, setDelivInitId] = useState(() => props.startDeliverableId ?? '')
  const [transferOpen, setTransferOpen] = useState(false)
  const [cloudOpen, setCloudOpen] = useState(false)
  const [imDockWidth, setImDockWidth] = useState(0)
  const imDockSnapshotRef = useRef<ImDockWorkbenchSnapshot | null>(null)
  const detailExpandedRef = useRef(detailExpanded)
  detailExpandedRef.current = detailExpanded
  const detailWRef = useRef(detailW)
  detailWRef.current = detailW
  const handleImDockLayoutChange = (next: ImDockLayoutState): void => {
    const res = applyImDockWorkbenchTransition(
      { detailExpanded: detailExpandedRef.current, detailW: detailWRef.current },
      imDockSnapshotRef.current,
      next,
    )
    imDockSnapshotRef.current = res.snapshot
    setImDockWidth(res.imDockWidth)
    if (res.detailExpanded !== detailExpandedRef.current) setDetailExpanded(res.detailExpanded)
    if (res.detailW !== detailWRef.current) setDetailW(res.detailW)
  }
  const openIm = (threadId = ''): void => {
    props.onOpenIm?.(threadId)
  }
  const [cloudAuto, setCloudAuto] = useState<CloudAutoStateSnapshot>(() => createEmptyCloudAutoState())
  const [cloudConflictDismissSig, setCloudConflictDismissSig] = useState('')
  const cloudPullSeqInitRef = useRef<number | null>(null)
  const cloudPushAtInitRef = useRef<string | null | undefined>(undefined)
  const cloudUnmountedRef = useRef(false)
  /** 移动节点弹层：存要移动的节点 id */
  const [moving, setMoving] = useState<string | null>(null)
  /**
   * 「素材库」弹层：存目标节点 + 打开它的那一刻是否该显示"粘贴没反应"的降级提示。
   * v0.16.1：旧的「选材 / 管理」两个页签与「按路径导入」独立弹层都已并入这一个页面。
   */
  const [picking, setPicking] = useState<{ id: string; title: string; materials?: MaterialCard[]; inputs?: string[]; pasteHint?: boolean } | null>(null)
  /** §⑦/§⑥：上一轮留底的结论（面板按钮 / 顶部提示条 / 重生成清单都吃它） */
  const [freezeInfo, setFreezeInfo] = useState<FreezeSummary | null>(null)
  /** 上游依赖变更轻提醒条：用户点 × 临时收起 */
  const [depsBarClosed, setDepsBarClosed] = useState(false)
  /** 「重生成受影响项」确认弹层 */
  const [regen, setRegen] = useState(false)
  /** B2「节点库变更总览」弹层：全板库内容 ↔ 项目覆盖总览 + 批量按节点库重置 */
  const [contentLink, setContentLink] = useState(false)
  /** Prompt 247 / Prompt 252：存量项目一键按同名补匹配节点库 + 无损补齐前置环节 */
  const [matchLibOpen, setMatchLibOpen] = useState(false)
  const [matchLibLoading, setMatchLibLoading] = useState(false)
  const [matchLibApplying, setMatchLibApplying] = useState(false)
  const [matchLibOverwrite, setMatchLibOverwrite] = useState(false)
  const [matchLibAddPrereqs, setMatchLibAddPrereqs] = useState(true)
  const [matchLibErr, setMatchLibErr] = useState('')
  const [matchLibPreview, setMatchLibPreview] = useState<{
    scanned: number
    matched: number
    willApply: number
    skippedCustom: number
    unmatched: number
    missingPrereqs?: boolean
    prereqPreview?: {
      willAdd: number
      source: 'scenario' | 'default'
      scenarioName?: string
      titles: string[]
    }
    items: Array<{
      unitId: string
      title: string
      libKey: string
      libTitle: string
      hasCustomInstruction: boolean
      willApply: boolean
      skillsCount: number
      acceptanceCount: number
    }>
  } | null>(null)
  /** 库维护（已冻结）：从首页项目行的「库维护」进来时直接弹开（startLib） */
  const [libOpen, setLibOpen] = useState(props.startLib === true)
  /** R8：/audit 只读数据（缓存一次，详情切换不重复拉） */
  const [audit, setAudit] = useState<AuditData | null>(null)
  const [auditErr, setAuditErr] = useState('')
  /** R14：逐节 token 消耗（节点 id → 用量）；接口自己带会话级缓存，没读到的下一轮补 */
  const [usage, setUsage] = useState<Record<string, TokUsage>>({})
  const auditLoaded = useRef(false)
  /** P4「采纳库变更（已冻结）」：dryRun 拿到的计划（非 null = 弹层打开）；确认失败的原因留在弹层里 */
  const [presetPlan, setPresetPlan] = useState<PresetPlan | null>(null)
  const [presetErr, setPresetErr] = useState('')
  /** D 批：弹层里的勾选态（`structure` / 每个 key / 每个 optional slot） */
  const [presetSel, setPresetSel] = useState<PresetSel>({ structure: false, keys: {}, slots: {} })
  const midRef = useRef<HTMLDivElement | null>(null)
  /** 用户主动关掉了详情（窄屏抽屉的 ×）：本轮不再自动选中，免得关了又弹回来 */
  const closedRef = useRef(false)
  /** v0.29.0：整页视图（版本中心 / 导入比对都是整页，不叠 Sheet） */
  const [versionsOpen, setVersionsOpen] = useState(false)
  const [versionsFullscreen, setVersionsFullscreenState] = useState<boolean>(() => readVersionsFullscreenPref())
  const toggleVersionsFullscreen = (): void => {
    setVersionsFullscreenState((prev) => {
      const next = !prev
      writeVersionsFullscreenPref(next)
      return next
    })
  }
  useEffect(() => {
    if (props.startView === 'versions') setVersionsOpen(true)
    else if (props.startView === 'assemble') setAsmPreviewOpen(true)
    else if (props.startView === 'deliverables' || (props.startDeliverableId ?? '') !== '') {
      if ((props.startDeliverableId ?? '') !== '') setDelivInitId(props.startDeliverableId!)
      setDelivOpen(true)
    }
  }, [props.startView, props.startDeliverableId, props.startViewSeq])
  const [versionsInitialNodeId, setVersionsInitialNodeId] = useState('')
  const openVersionsModal = (nodeId = ''): void => {
    setVersionsInitialNodeId(nodeId)
    setVersionsOpen(true)
  }
  /** v0.32.0：导入方案改成弹窗，不再整页替换工作台 */
  const [importOpen, setImportOpen] = useState(false)
  /** 意见修订中心（MVP）：弹窗开关 + 未闭环意见数角标 */
  const [revisionOpen, setRevisionOpen] = useState(false)
  const [revisionOpenCount, setRevisionOpenCount] = useState(0)
  /** 竖屏（<=720px）顶栏「⋯」更多工具浮层菜单 */
  const [headMoreOpen, setHeadMoreOpen] = useState(false)
  const headMoreRef = useRef<HTMLDivElement | null>(null)
  /** 全项目节点内容搜索（仅当前版本）：弹窗开闭与保留的搜索词/选项/结果/正文高亮态 */
  const [searchOpen, setSearchOpen] = useState(false)
  const [searchReplaceMode, setSearchReplaceMode] = useState(false)
  const [searchFocusTrigger, setSearchFocusTrigger] = useState<{ mode: 'search' | 'replace'; seq: number }>({ mode: 'search', seq: 0 })
  const [searchQuery, setSearchQuery] = useState('')
  const [searchCase, setSearchCase] = useState(false)
  const [searchContentOnly, setSearchContentOnly] = useState(false)
  const [searchIncludeSvg, setSearchIncludeSvg] = useState(true)
  const [searchRes, setSearchRes] = useState<SearchResult | null>(null)
  const [searchBusy, setSearchBusy] = useState(false)
  const [searchErr, setSearchErr] = useState('')
  const [activeSearch, setActiveSearch] = useState<ActiveSearch | null>(null)
  const searchSeqRef = useRef(0)

  // 切换项目页签（path 变化）时清空搜索词、结果与高亮状态
  useEffect(() => {
    setSearchOpen(false)
    setSearchReplaceMode(false)
    setSearchQuery('')
    setSearchRes(null)
    setSearchBusy(false)
    setSearchErr('')
    setActiveSearch(null)
    setRevisionOpen(false)
    setHeadMoreOpen(false)
    handleImDockLayoutChange({ active: false, width: 0 })
    let alive = true
    void apiGet<{ ok?: boolean; openTotal?: number }>(API + '/revision/rounds?dialog=' + encodeURIComponent(path))
      .then((j) => { if (alive && j.ok === true) setRevisionOpenCount(Number(j.openTotal ?? 0)) })
      .catch(() => { if (alive) setRevisionOpenCount(0) })
    return () => { alive = false }
  }, [path])

  const refreshRevisionCount = (): void => {
    if (path === '') return
    void apiGet<{ ok?: boolean; openTotal?: number }>(API + '/revision/rounds?dialog=' + encodeURIComponent(path))
      .then((j) => { if (j.ok === true) setRevisionOpenCount(Number(j.openTotal ?? 0)) })
      .catch(() => {})
  }

  useEffect(() => {
    setOutlineOpen(false)
  }, [path])
  useEffect(() => {
    if (imDockWidth > 0) return
    if (mobilePane === 'tree' || (!narrow && layoutMode !== 'mobile' && !isMobileViewport)) {
      setOutlineOpen(false)
    }
  }, [mobilePane, narrow, layoutMode, isMobileViewport, imDockWidth])

  // 项目工作台激活时监听 Ctrl+F / Cmd+F（搜索）、Ctrl+H / Cmd+H（搜索并替换），保留 Ctrl+K / Ctrl+Shift+F 兼容
  useEffect(() => {
    if (!headMoreOpen || typeof document === 'undefined') return
    const onDown = (e: Event): void => {
      const target = e.target as HTMLElement | null
      if (headMoreRef.current != null && target != null && headMoreRef.current.contains(target)) return
      setHeadMoreOpen(false)
    }
    const onKey = (e: KeyboardEvent): void => {
      if (shortcutKeyOf(e) === 'escape') setHeadMoreOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('touchstart', onDown, { passive: true })
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('touchstart', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [headMoreOpen])

  useEffect(() => {
    if (typeof document === 'undefined') return
    const onKey = (e: KeyboardEvent): void => {
      if (!isModKey(e)) return
      const k = shortcutKeyOf(e)
      // 「编辑生成内容」「合稿全文预览」及封面/配套材料/格式管理等上层模态打开时，由上层接管快捷键
      if (document.querySelector('.sw-art-editmodal, .sw-ap-mask, .sw-covlib-sheet, .sw-fmt-sheet') != null) return
      if ((k === 'k' && !e.shiftKey) || (k === 'f' && e.shiftKey)) {
        e.preventDefault()
        e.stopPropagation()
        setSearchReplaceMode(false)
        setSearchOpen(true)
        setSearchFocusTrigger((t) => ({ mode: 'search', seq: t.seq + 1 }))
        return
      }
      if (!e.shiftKey && (k === 'f' || k === 'h')) {
        const el = (e.target as HTMLElement | null) ?? (document.activeElement as HTMLElement | null)
        const inSearchModal = el != null && typeof el.closest === 'function' && el.closest('.sw-search-wrap') != null
        const tag = el?.tagName?.toUpperCase() ?? ''
        const isEditable = tag === 'INPUT' || tag === 'TEXTAREA' || el?.isContentEditable === true
        // 焦点位于其他普通输入框（如对话框、表单字段、标题内联编辑等）时不拦截，避免干扰常规输入
        if (isEditable && !inSearchModal) return
        e.preventDefault()
        e.stopPropagation()
        if (k === 'h') {
          setSearchReplaceMode(true)
          setSearchOpen(true)
          setSearchFocusTrigger((t) => ({ mode: 'replace', seq: t.seq + 1 }))
        } else {
          setSearchReplaceMode(false)
          setSearchOpen(true)
          setSearchFocusTrigger((t) => ({ mode: 'search', seq: t.seq + 1 }))
        }
      }
    }
    document.addEventListener('keydown', onKey, true)
    return () => { document.removeEventListener('keydown', onKey, true) }
  }, [])

  const lastStateTextRef = useRef('')
  const stateRef = useRef<RState | null>(null)
  const runningRef = useRef(false)
  const usagePendingRef = useRef(0)

  // 2026-11-26：右键快捷菜单全局关闭监听（点外部 / Esc / 滚动 / 缩放）+ 真实尺寸防溢出微调
  useEffect(() => {
    if (ctxMenu == null) return
    const el = ctxMenuRef.current
    if (el != null) {
      const r = el.getBoundingClientRect()
      const pos = clampCtxMenuPos(ctxMenu.x, ctxMenu.y, Math.ceil(r.width), Math.ceil(r.height))
      el.style.left = String(pos.left) + 'px'
      el.style.top = String(pos.top) + 'px'
    }
    const onDown = (e: MouseEvent): void => {
      if (ctxMenuRef.current != null && e.target != null && ctxMenuRef.current.contains(e.target as globalThis.Node)) return
      setCtxMenu(null)
    }
    const onKey = (e: KeyboardEvent): void => {
      if (shortcutKeyOf(e) === 'escape') setCtxMenu(null)
    }
    const onDismiss = (): void => setCtxMenu(null)
    document.addEventListener('mousedown', onDown, true)
    document.addEventListener('keydown', onKey)
    window.addEventListener('scroll', onDismiss, true)
    window.addEventListener('resize', onDismiss)
    return () => {
      document.removeEventListener('mousedown', onDown, true)
      document.removeEventListener('keydown', onKey)
      window.removeEventListener('scroll', onDismiss, true)
      window.removeEventListener('resize', onDismiss)
    }
  }, [ctxMenu])

  /** 2026-11-26：右键空章一键删除（直接调 POST /unit/remove，无需再弹确认框或下拉选择） */
  const removeEmptyMod = async (id: string, title: string): Promise<void> => {
    await run('rmEmptyMod', async () => {
      try {
        const j = await apiPost<{ ok?: boolean; error?: string }>(API + '/unit/remove', {
          dialog: path, project: path, id, force: true,
        })
        if (j.ok !== true) { props.toast('删除失败：' + String(j.error ?? '请求失败')); return }
        await refresh()
        props.toast('已删除空章 ' + title)
      } catch (e) {
        props.toast('删除失败：' + (e instanceof Error ? e.message : String(e)))
      }
    })
  }

  /** 拉一次 /state：返回解析后的数据（留底后要立刻按新状态分档，所以必须能拿到返回值） */
  const loadState = async (): Promise<RState | null> => {
    try {
      const r = await fetch(API + '/state?project=' + encodeURIComponent(path))
      // F-32：先判 404/409 再解析响应，避免非 JSON 响应跳过项目失效回退
      if (r.status === 404 || r.status === 409) { writeCurrent(null); props.onBack(); return null }
      const rawText = await r.text()
      // F-25：状态原文未变时跳过 JSON 解析与 setState，避免轮询无意义重渲染
      if (r.ok && rawText === lastStateTextRef.current && stateRef.current != null) {
        return stateRef.current
      }
      let j: RState & { error?: string }
      try {
        j = JSON.parse(rawText) as RState & { error?: string }
      } catch {
        setErr('HTTP ' + r.status + '：' + (rawText.trim() === '' ? '（空响应）' : rawText.slice(0, 120)))
        return null
      }
      if (!r.ok || j.ok !== true) { setErr(j.error ?? ('HTTP ' + r.status)); return null }
      lastStateTextRef.current = rawText
      stateRef.current = j
      runningRef.current = j.running === true
      setState(j); setErr('')
      return j
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); return null }
  }

  const refresh = async (): Promise<void> => { await loadState() }

  useEffect(() => {
    lastStateTextRef.current = ''
    stateRef.current = null
    void refresh()
    const tick = (): void => {
      if (typeof document !== 'undefined' && document.hidden) return
      void refresh()
    }
    const onVis = (): void => {
      if (typeof document !== 'undefined' && !document.hidden) void refresh()
    }
    const t = setInterval(tick, 2500)
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVis)
    return () => {
      clearInterval(t)
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVis)
    }
  }, [path])

  /**
   * R8：留底/依赖指纹只读视图。
   * T-23（2026-11-17）：抽成 reloadAudit() —— 写操作（留底 / 依赖重生成 / 批量重生成 / 采纳库变更）之后要重拉，
   * 否则顶部「N 个节点依赖发生变化」要刷新页面才变。
   * v0.34.7：失败不再留一条永久横幅 —— 退避重试 3 次（1.2s / 2.4s / 3.6s），
   * 插件热重载/宿主重启那几百毫秒里的 404 会自动消掉；仍失败就给手动「重试」。
   */
  const auditTries = useRef(0)
  const auditTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const scheduleAuditRetry = (): void => {
    if (auditTries.current >= 3) return
    auditTries.current += 1
    if (auditTimer.current != null) clearTimeout(auditTimer.current)
    auditTimer.current = setTimeout(() => {
      auditTimer.current = null
      void reloadAudit()
    }, 1200 * auditTries.current)
  }
  const reloadAudit = async (): Promise<void> => {
    if (auditTimer.current != null) { clearTimeout(auditTimer.current); auditTimer.current = null }
    try {
      const j = await apiGet<AuditData & { ok?: boolean; error?: string }>(API + '/audit?project=' + encodeURIComponent(path))
      if (j.ok === true) { setAudit(j); setAuditErr(''); auditTries.current = 0; return }
      setAuditErr(String(j.error ?? '读取审计数据失败'))
      scheduleAuditRetry()
    } catch (e) {
      setAuditErr(e instanceof Error ? e.message : String(e))
      scheduleAuditRetry()
    }
  }

  // 首次进项目拉一次（缓存：详情切换不重复拉；写操作后由 reloadAudit 主动刷新）
  useEffect(() => {
    if (auditLoaded.current) return
    auditLoaded.current = true
    void reloadAudit()
  }, [path])

  // v0.34.7：卸载时别让 /audit 的退避重试继续跑
  useEffect(() => () => { if (auditTimer.current != null) clearTimeout(auditTimer.current) }, [])

  /**
   * R14：逐节 token 消耗。
   * /unit/usage 按子代理会话缓存（读完的会话不再重读），第一次可能 pending>0 —— 连问几轮补上；
   * F-25：后台页签暂停轮询，空闲且无待补读会话时停止 6 秒轮询，开工/收工时再触发补读。
   */
  const loadUsage = async (): Promise<number> => {
    try {
      const r = await fetch(API + '/unit/usage?dialog=' + encodeURIComponent(path))
      const j = await bodyOf<{ ok?: boolean; units?: Record<string, TokUsage>; pending?: number }>(r)
      if (r.ok && j.ok === true && j.units != null) setUsage(j.units)
      const p = typeof j.pending === 'number' ? j.pending : 0
      usagePendingRef.current = p
      return p
    } catch { return 0 }
  }

  const stateRunning = state?.running === true

  // 后端常驻自动同步状态轻量轮询（页面可见每 5 秒一次，隐藏暂停，切回立即拉一次）
  const pollCloudAutoState = async (): Promise<void> => {
    try {
      const raw = await apiGet<Record<string, unknown>>(API + '/cloud/auto-state')
      if (cloudUnmountedRef.current || raw.ok !== true) return
      const next = parseCloudAutoState(raw)
      setCloudAuto(next)

      const normPath = (p: string): string => p.replace(/[\\/]+$/, '').replace(/\\/g, '/').toLowerCase()
      const curDirName = dialogName(path).toLowerCase()
      const curDisplayName = props.name.trim().toLowerCase()
      const curNormPath = normPath(path)

      if (cloudPullSeqInitRef.current === null) {
        cloudPullSeqInitRef.current = next.lastPullSeq
      } else if (next.lastPullSeq > cloudPullSeqInitRef.current) {
        cloudPullSeqInitRef.current = next.lastPullSeq
        const hitCur = next.lastPulledProjects.some((p) => {
          const low = p.trim().toLowerCase()
          return low === curDirName || (curDisplayName !== '' && low === curDisplayName) || normPath(p) === curNormPath
        })
        if (hitCur) {
          void refresh()
          props.toast('☁ 已自动从 OneDrive 同步当前项目最新内容')
        }
      }

      if (cloudPushAtInitRef.current === undefined) {
        cloudPushAtInitRef.current = next.lastPushAt
      } else if (next.lastPushAt != null && next.lastPushAt !== cloudPushAtInitRef.current) {
        cloudPushAtInitRef.current = next.lastPushAt
        props.toast(next.lastPushedSummary
          ? `☁ 已自动同步到 OneDrive（${next.lastPushedSummary}）`
          : '☁ 已自动同步到 OneDrive')
      }
    } catch { /* 离线或网络波动时静默跳过 */ }
  }

  const [mediaRevSeq, setMediaRevSeq] = useState(0)
  const [asmPreviewJumpTarget, setAsmPreviewJumpTarget] = useState<{ nodeId: string; seq: number } | null>(null)

  const refreshAfterLocalMutation = (): Promise<void> => {
    setMediaRevSeq((n) => n + 1)
    void pollCloudAutoState()
    return refresh()
  }

  useEffect(() => {
    cloudUnmountedRef.current = false
    cloudPullSeqInitRef.current = null
    cloudPushAtInitRef.current = undefined
    void pollCloudAutoState()
    const timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
      void pollCloudAutoState()
    }, CLOUD_AUTO_STATE_POLL_MS)
    const onVis = (): void => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        void pollCloudAutoState()
      }
    }
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVis)
    return () => {
      cloudUnmountedRef.current = true
      clearInterval(timer)
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVis)
    }
  }, [path])
  useEffect(() => {
    let stop = false
    let timer: ReturnType<typeof setTimeout> | null = null
    const fill = async (round: number): Promise<void> => {
      if (stop) return
      if (typeof document !== 'undefined' && document.hidden) return
      const pending = await loadUsage()
      if (stop || pending <= 0 || round >= 20) return
      timer = setTimeout(() => { void fill(round + 1) }, 1200)
    }
    void fill(0)
    const onVis = (): void => {
      if (typeof document !== 'undefined' && !document.hidden && (runningRef.current || usagePendingRef.current > 0)) {
        void fill(0)
      }
    }
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVis)
    const t = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return
      if (!runningRef.current && usagePendingRef.current <= 0) return
      void loadUsage()
    }, 6000)
    return () => {
      stop = true
      clearInterval(t)
      if (timer != null) clearTimeout(timer)
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVis)
    }
  }, [path, stateRunning])
  // state 为空时主区还没挂载（没有 .sw-mid），所以依赖「state 有没有到」再量一次
  useLayoutEffect(() => {
    const el = midRef.current
    if (el == null) return
    const measure = (): void => {
      const w = el.clientWidth
      setNarrow(w > 0 && w < 720)
      setLayoutMode(w > 0 && w < 768 ? 'mobile' : (w >= 768 && w <= 1024 ? 'tablet' : 'desktop'))
    }
    measure()
    if (typeof ResizeObserver === 'function') {
      const ro = new ResizeObserver(measure)
      ro.observe(el)
      return () => { ro.disconnect() }
    }
    window.addEventListener('resize', measure)
    return () => { window.removeEventListener('resize', measure) }
  }, [state != null])

  /**
   * 写操作按接口归一个动作 key：按钮的禁用/转圈据此分粒度。
   * 有几个调用点（批量确认 / 批量重生成 / 单节打回 / 拖动）的源码形状被静态测试锁了，
   * 不能加第三个参数传 key，所以 key 在这里按 sub 归类。
   */
  const postKey = (sub: string): string => {
    if (sub === '/unit/sign') return 'sign'
    if (sub === '/unit/complete') return 'form'
    if (sub === '/unit/run') return 'gen'
    if (sub === '/unit/reject') return 'reject'
    if (sub === '/unit/edit') return 'edit'
    if (sub === '/unit/move' || sub === '/unit/batch/swap') return 'move'
    if (sub === '/unit/note') return 'note'
    if (sub === '/unit/input/remove') return 'attach'
    if (sub === '/assemble') return 'assemble'
    if (sub === '/run') return 'run'
    if (sub === '/slots') return 'slots'
    if (sub === '/pause') return 'pause'
    if (sub === '/fill') return 'fill'
    return 'post'
  }

  /** 落一个写操作：返回是否成功（编辑区据此决定收不收） */
  const post = async (sub: string, body: Record<string, unknown> = {}): Promise<boolean> => {
    let ok = false
    if (sub === '/assemble') setAsmReqErr('')
    await run(postKey(sub), async () => {
      try {
        const j = await apiPost<Record<string, unknown>>(API + sub, {
          // dialog 是新口径（REQ §6）；project 保留给旧路由，targetOf 两个都认
          dialog: path, project: path, ...body,
        })
        // T-11：409 + BOARD_CONFLICT = 另一个窗口/实例刚写过这块板子（本页的 version 已过期）。
        // 别显示成 "HTTP 409"，直接告诉人「刷新后再试」。
        if (j.code === 'BOARD_CONFLICT') {
          const conflictMsg = '别人改过这块板子，刷新后再试'
          if (sub === '/assemble') setAsmReqErr(conflictMsg)
          props.toast(conflictMsg)
          return
        }
        if (j.ok !== true) {
          const msg = String(j.error ?? '请求失败')
          // v0.45.18：宿主没重启时服务端没有新路由，别把「未知路径 /xxx」原样丢给老板
          const shown = msg.includes('未知路径 /pause') || msg.includes('未知路径 /run-settings')
            ? '服务端还是旧版本：重启 DSH 之后这个按钮才生效。'
            : msg
          if (sub === '/assemble') setAsmReqErr(shown)
          props.toast(shown)
          return
        }
        if (sub === '/fill') props.toast('已补全：生成内容路径 +' + String(j.filled ?? 0) + '，写作要求 +' + String(j.cards ?? 0) + '，转人审 +' + String(j.human ?? 0))
        if (sub === '/run') {
          const n = String(j.count ?? '')
          props.toast(j.auto === false
            ? '开工：这一轮每波最多 ' + n + ' 个（指定上限），跑完自动接下一波'
            : '开工：每波按当前并发 ' + n + ' 个自动派，跑完自动接下一波')
        }
        if (sub === '/pause') props.toast('已暂停派工：这一波跑完就停；点「开工」继续')
        if (sub === '/slots') {
          const s = j.slots as { write?: number; review?: number; host?: number } | undefined
          props.toast('并发已更新：写手 ' + String(s?.write ?? '?') + ' / 审稿 ' + String(s?.review ?? '?') + ' / 宿主 ' + String(s?.host ?? '?') + '（下一波生效）')
        }
        if (sub === '/unit/sign') props.toast('已确认 ' + listLen(j.signed) + ' 个' + skippedTail(j.skipped))
        if (sub === '/unit/run') {
          const ids = Array.isArray(j.ids) ? j.ids.map(String) : []
          if (j.queued === true) {
            props.toast('当前并发槽位已满，已加入队列，空闲后自动开跑')
          } else {
            props.toast(ids.length > 1
              ? '已重新生成 ' + String(ids.length) + ' 个：' + ids.join('、') + '，跑完会自动刷新'
              : '已派工 ' + String(ids[0] ?? j.id ?? '') + '，跑完会自动刷新')
          }
        }
        if (sub === '/unit/complete') props.toast('已完成人工节点 ' + listLen(j.completed) + ' 个' + skippedTail(j.skipped))
        if (sub === '/assemble') props.toast((body.withPdf === true ? '已开始合稿（同时生成 PDF）：' : '已开始合稿：') + String(j.output ?? '') + '（进度与成品在合稿弹窗里）')
        if (sub === '/unit/reject') {
          const auto = Array.isArray(j.autoRun) ? j.autoRun.map(String) : []
          // v0.48.0：同一个接口两档语义（打回 / 反悔重新生成），提示词跟着请求里的理由走，别把重生成说成"打回"
          const regen = body.regen === true || isRegenReasons(Array.isArray(body.reasons) ? body.reasons : null)
          if (j.queued === true) {
            props.toast('当前并发槽位已满，已加入队列，空闲后自动开跑')
          } else {
            props.toast((regen ? '已撤回确认并退回重生成 ' : '已打回 ') + listLen(j.rejected) + ' 个'
              + (auto.length > 0 ? (regen ? '，已自动开跑 ' : '，已自动重跑 ') + String(auto.length) + ' 个' : '')
              + skippedTail(j.skipped))
          }
        }
        if (sub === '/unit/edit') props.toast('已保存 ' + respId(j))
        if (sub === '/unit/move') props.toast('已移动 ' + respId(j))
        if (sub === '/unit/add') props.toast('已添加 ' + respId(j))
        if (sub === '/unit/remove') props.toast('已删除 ' + respId(j))
        if (sub === '/unit/reclaim') {
          const rec = Array.isArray(j.reclaimed) ? j.reclaimed.map(String) : []
          props.toast(rec.length === 0 ? '没有超租约的节' : '已重置 ' + rec.length + ' 个：' + rec.join('、'))
        }
        await refresh()
        ok = true
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e)
        if (sub === '/assemble') setAsmReqErr(msg)
        props.toast(msg)
      }
    })
    return ok
  }

  /** 确认 / 打回 / 单节生成：成功后 post 内部已 refresh，面板会就地更新 */
  const sign = (id: string): void => { void post('/unit/sign', { ids: [id] }) }
  /**
   * 「依赖发生变化」重生成的理由：详情栏、待确认批量入口、批处理三处共用一句。
   * v0.33.5 之前这句话在三个地方各写一遍，改口径时容易漏。
   */
  const DEPS_REGEN_REASON = '依赖发生变化：按新上游重生成'
  /** 人工节点的「确认完成」：走既有 /unit/complete 带 ids（服务端只完成待办的人工节点） */
  const complete = (id: string): void => { void post('/unit/complete', { ids: [id] }) }
  const gen = (id: string): void => { void post('/unit/run', { id }) }
  /** 依赖变化重生成的理由（同一句话只写一次，面板/批处理共用） */
  const reject = (id: string, reason: string): void => {
    const r = reason.trim()
    if (r === '') { props.toast('打回必须填理由'); return }
    // autoRun：打回即进生成队列，服务端直接开跑（不用再点「开工」）
    void post('/unit/reject', { ids: [id], reasons: [r], autoRun: true })
  }
  /**
   * v0.33.2/3：重生成 = 打回 + autoRun（唯一能对 done 节点生效的路径，/unit/run 会 409）。
   * 理由分行写进 lastReject，AI 下一轮看得到"为什么重跑"。
   * v0.48.0：`by='manual'` = 已确认后的「反悔」——理由走 `REGEN_REASON_MANUAL`（服务端按前缀判"重新生成"，
   * 不写「打回重做」段、重新开对话），并带 `regen:true` 让服务端顺带撤回确认锁定的版本。
   */
  const regenBy = (id: string, by: 'config' | 'deps' | 'manual'): void => {
    const reason = by === 'config'
      ? '按节点配置重生成：本节内容要求/依赖改过了'
      : by === 'deps' ? DEPS_REGEN_REASON : REGEN_REASON_MANUAL
    void post('/unit/reject', { ids: [id], reasons: [reason], autoRun: true, regen: true })
  }

  /**
   * §⑦ 确认（自动留底）（q10）：POST /unit/freeze。
   * 后端没就绪（404/405）时如实说明，不假装成功；成功后按 changed.kind 给一句下一步提示。
   */
  const freezeUnit = async (id: string): Promise<void> => {
    if (pending['freeze']) return
    await run('freeze', async () => {
      try {
        const r = await fetch(API + '/unit/freeze', {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ dialog: path, project: path, id }),
        })
        const txt = await r.text()
        let j: Record<string, unknown> = {}
        try { j = JSON.parse(txt) as Record<string, unknown> } catch { j = {} }
        if (r.status === 404 || r.status === 405) {
          console.warn('[solution] POST /unit/freeze 不可用（HTTP ' + r.status + '）：后端还没实现留底路由，清单暂时留底不了')
          props.toast('后端还没有留底接口（HTTP ' + r.status + '），清单暂时留底不了')
          return
        }
        // 留底失败必须说清原因（门禁不过 / 清单校验不过 / 清单文件不在），不能只弹个 HTTP 码
        if (!r.ok || j.ok !== true) { props.toast('不能留底：' + String(j.error ?? ('HTTP ' + r.status))); return }
        // 幂等：内容没变时后端回 {noop:true, version}
        if (j.noop === true) {
          props.toast('内容未变，不升版（仍是基线 v' + String(typeof j.version === 'number' ? j.version : '?') + '）')
          return
        }
        const res = parseFreeze(j)
        if (res == null) { props.toast('留底返回里没有 baseline，版本没记上'); return }
        // 留底在服务端已经把"自动退"的那一档置了 planned（stale.planned），"待确认"那一档只标 reconfirm；
        // ⚠️ changed.structure 里是清单行键，不是节点 id —— 受影响节点只认 stale.planned / stale.reconfirm。
        const after = (await loadState()) ?? state
        const ids = [...new Set([...res.retreated, ...res.reconfirm])]
        const candidate = res.reconfirm.length > 0 ? res.reconfirm : ids
        const split = splitAffected(candidate, after?.units ?? [])
        const counts = (res.retreated.length + res.reconfirm.length > 0)
          ? { retreated: res.retreated.length, reconfirm: res.reconfirm.length }
          : (split.retreated.length > 0
            ? { retreated: split.retreated.length, reconfirm: split.todo.length + split.skip.length }
            : undefined)
        const hint = freezeKind(res.changed) === 'none' && res.version <= 1
          ? '已建立首版基线（v' + String(res.version) + '，' + String(res.items) + ' 行）'
          : freezeHint(res, counts)
        const head = res.version > 0
          ? '基线 v' + String(res.version) + ' 已留底（' + (res.sha8 === '' ? 'sha 未知' : res.sha8) + '）'
          : '清单已留底'
        props.toast(head + ' · ' + hint)
        setFreezeInfo({
          version: res.version,
          sha8: res.sha8,
          hint,
          ids,
          todo: split.todo,
          retreated: counts?.retreated ?? split.retreated.length,
          skip: split.skip.length,
          skipIds: split.skip,
          items: res.items,
        })
        // T-23：留底会改一批节点的基线/待重确认 → 审计数据立刻重拉（顶部数字与详情一起更新）
        await reloadAudit()
      } catch (e) {
        props.toast(e instanceof Error ? e.message : String(e))
      }
    })
  }

  /**
   * §⑥/§⑦「重生成受影响项」：把还没重新生成的**普通节点实例**批量重新生成待生成。
   * 现有接口里唯一能"批量退 planned + phase=rework + reconfirm=content"的是 POST /unit/reject（打回）——
   * 就调它，不另造 /unit/retreat；人工/表单节点不走这条（打回会把它们置 blocked），列为"需逐项点"。
   */
  const regenAffected = async (): Promise<void> => {
    const info = freezeInfo
    if (info == null || info.todo.length === 0 || pending['regen']) return
    await run('regen', async () => {
      try {
        const reason = '建设内容清单口径变更：按留底后的新基线重跑（structure）'
        const j = await apiPost<Record<string, unknown>>(API + '/unit/reject', { dialog: path, project: path, ids: info.todo, reasons: [reason] })
        if (j.ok !== true) { props.toast(String(j.error ?? '请求失败')); return }
        const done = idList(j.rejected)
        props.toast('已重新生成 ' + String(done.length) + ' 个节点待重生成；用顶部「开工」按批派工'
          + (info.skip > 0 ? '；另有 ' + String(info.skip) + ' 个（人工/表单）需逐项点' : ''))
        setRegen(false)
        setFreezeInfo(null)
        await refresh()
      } catch (e) {
        props.toast(e instanceof Error ? e.message : String(e))
      }
    })
  }

  /**
   * v0.24.6：依赖发生变化（上游版本过期）的节批量退回待生成 —— 与「待确认」同一档处理。
   * 复用 /unit/reject（现有唯一能批量 planned+rework+reconfirm 的接口），不新造接口。
   */
  const regenDeps = async (): Promise<void> => {
    const ids = Object.entries(audit?.units ?? {})
      .filter(([, u]) => depsActionOf(u.affected).blocking)
      .map(([id]) => id)
    if (ids.length === 0 || pending['deps']) return
    await run('deps', async () => {
      try {
        const j = await apiPost<Record<string, unknown>>(API + '/unit/reject', { dialog: path, project: path, ids, reasons: [DEPS_REGEN_REASON], autoRun: true, regen: true })
        if (j.ok !== true) { props.toast(String(j.error ?? '请求失败')); return }
        const done = idList(j.rejected)
        const auto = Array.isArray(j.autoRun) ? j.autoRun.map(String) : []
        props.toast(j.queued === true
          ? '当前并发槽位已满，已加入队列，空闲后自动开跑'
          : '已把 ' + String(done.length) + ' 个（依赖发生变化）退回待生成'
            + (auto.length > 0 ? '，已自动开跑 ' + String(auto.length) + ' 个' : '；当前不可派工（依赖未满足或缺产物）'))
        await refresh()
        await reloadAudit() // T-23：退回后受影响记录变了，顶部数字要跟着走
        setFilter((cur) => (cur === 'upstream' ? '' : cur))
      } catch (e) {
        props.toast(e instanceof Error ? e.message : String(e))
      }
    })
  }

  /**
   * v0.24.8 批处理：
   *  ① 批量确认「待确认」（所有未确认且非 doing/canceled 的任务节点，含未生成/阻塞及待重确认）—— 走 /unit/sign，一次签一批；
   *  ② 批量重生成「依赖发生变化」—— 走 /unit/reject（唯一能批量退 planned 的接口），退回后再开工。
   * 只做这两件"批量"，其余仍逐节点处理。
   */
  const doBatchSign = async (ids: string[]): Promise<void> => {
    if (ids.length === 0 || pending['sign']) return
    if (await post('/unit/sign', { ids })) setBatching(false)
  }
  const doBatchRegen = async (ids: string[]): Promise<void> => {
    // 批量重生成走服务端唯一的批量退 planned 接口 /unit/reject，在飞 key 与单节打回同一个（'reject'）
    if (ids.length === 0 || pending['reject']) return
    if (await post('/unit/reject', { ids, reasons: [DEPS_REGEN_REASON], autoRun: true, regen: true })) {
      setBatching(false)
      await reloadAudit() // T-23：批量退回同样会改变受影响记录
    }
  }
  /**
   * v0.48.0 批处理 ③：勾选「已生成的节」（含已确认的）批量撤回确认并重新生成。
   * 老板原话：「节点确定之后，没办法反悔重新生成以及批量重新生成」。
   * 走 /unit/reject + autoRun（服务端唯一能批量退 planned 的口子），理由用 REGEN_REASON_MANUAL。
   */
  const doBatchRegenPicked = async (ids: string[]): Promise<void> => {
    if (ids.length === 0 || pending['regenAny']) return
    await run('regenAny', async () => {
      try {
        const j = await apiPost<Record<string, unknown>>(API + '/unit/reject', {
          dialog: path, project: path, ids, reasons: [REGEN_REASON_MANUAL], autoRun: true, regen: true,
        })
        if (j.ok !== true) { props.toast(String(j.error ?? '请求失败')); return }
        const done = idList(j.rejected)
        const auto = Array.isArray(j.autoRun) ? j.autoRun.map(String) : []
        const skipped = Array.isArray(j.skipped) ? j.skipped.length : 0
        props.toast(j.queued === true
          ? '当前并发槽位已满，已加入队列，空闲后自动开跑'
          : '已撤回确认并退回重生成 ' + String(done.length) + ' 个'
            + (auto.length > 0 ? '，已自动开跑 ' + String(auto.length) + ' 个' : '；当前不能自动开跑，等下一轮「开工」')
            + (skipped > 0 ? '；跳过 ' + String(skipped) + ' 个（看节点状态）' : ''))
        setBatchSel({})
        setBatching(false)
        await refresh()
        await reloadAudit() // T-23：退回后受影响记录变了，顶部数字要跟着走
        setFilter((cur) => (cur === 'upstream' ? '' : cur))
      } catch (e) {
        props.toast(e instanceof Error ? e.message : String(e))
      }
    })
  }

  // ⚠️ 所有 hooks 必须在任何 return 之前 —— 否则 React #310（hooks 数量不一致）
  const units = state?.units ?? []
  const nodes = state?.nodes ?? []
  // ⚠️ 服务端新加的字段必须在这里映射进 Node，否则界面读到的永远是 undefined 兜底值
  //    （已经踩过两次：materials → 详情栏「补充内容（文件）」全空；note → 「节点备注」全空）
  const mods: Mod[] = useMemo(() => {
    // T-05：空板 / 还在加载一律返回空数组。以前这里回落 MOCK：
    // 新建的空项目会显示一套「第1章 项目概述 已确认」的假进度，还能对它点确认（服务端 404）。
    // 空态由渲染层统一给（见下方 sw-empty 分支）。
    if (units.length === 0) return []
    /** 当前基线版本：stats 给了就用 stats，否则取各节点 baseline 的最大值（拿不到 = 0，tooltip 不编数） */
    const curVer = currentBaselineVersion(units, state?.stats ?? null)
    const nodeDocById = new Map<string, boolean>()
    for (const n of nodes) {
      if (n.doc === false) nodeDocById.set(n.id, false)
    }
    const toNode = (u: RUnit): Node => ({
      id: u.id, title: u.title, stage: stageOf(u), stageText: u.stage !== '' ? u.stage : undefined,
      status: u.status, mode: u.mode, confirmed: u.confirmed,
      // 编辑区回填用；老服务端不返回这几个字段时保持 undefined（draftOf 会给空）
      acceptance: u.acceptance, config: u.config ?? undefined,
      note: u.note ?? '',
      // v0.33.2：配置比产物新（服务端算好）；老服务端没有 → undefined
      cfgNewer: u.cfgNewer === true,
      // F-28：补映射 chatCtx 与 figure，避免配置/新建产物目录/默认角色失真
      chatCtx: u.chatCtx !== false,
      figure: u.figure === true,
      // Prompt 159：节点级默认模型与供应商（老服务端不返回 → null，节点配置里显示"跟随默认"）
      llmProvider: u.llmProvider ?? null,
      model: u.model ?? null,
      // v0.49.0：节点级思考深度（老服务端不返回 → null，节点配置里显示"跟随默认"）
      reasoningEffort: u.reasoningEffort ?? null,
      action: u.action ?? 'build',
      actionText: u.actionText ?? '',
      skills: u.skills ?? [],
      // 表单节点：声明给弹窗，answer 给信息页（老服务端不返回时保持 undefined）
      form: u.form ?? undefined, answer: u.answer ?? null,
      // §⑥ 失效传播：老服务端没有 stale / baseline → false / null，徽标一律不显示（旧行为不变）
      stale: u.stale === true,
      staleTip: u.stale === true ? staleTip(u.baseline ?? null, curVer) : undefined,
      baseline: u.baseline ?? null,
      // 生成内容版本（v0.21.0）：标题行徽标直接吃这两个字段（不额外请求；老服务端没有 → 0/null）
      outputVersion: u.outputVersion ?? null,
      confirmedVersion: u.confirmedVersion ?? null,
      owner: u.owner ?? undefined, attempts: u.attempts, since: u.leaseAt ?? undefined, human: u.waitsHuman || undefined, childId: u.childId ?? undefined,
      livePhase: typeof u.livePhase === 'string' && u.livePhase !== '' ? u.livePhase : undefined,
      liveAlert: u.liveAlert ?? null,
      scripted: u.scripted === true,
      deliverable: u.deliverable === true,
      ...(nodeDocById.get(u.id) === false ? { doc: false } : {}),
      // X10 / X2：待重确认 + 处理方式一律吃服务端字段（老服务端没有 → 按 none / undefined 兜底）
      reconfirm: u.reconfirm ?? 'none',
      handler: u.handler,
      output: u.output, card: u.card, deps: u.deps,
      // v0.22.3：悬空依赖直接吃服务端字段（老服务端没有 → 空数组，关系段不显示提示）
      depsMissing: u.depsMissing ?? [],
      // 补充内容（文件）必须映射进来：以前漏了这一行 → 详情栏的「补充内容（文件）」区永远是空的（老板说的"页面没显示"）
      materials: u.materials ?? [],
      inputs: u.inputs ?? [],
      // 附加产物（2026-11-25）：漏映射会让节点配置回填成空，再点「添加产物」就把已有条目整组覆盖掉
      products: u.products ?? [],
      reject: u.lastReject != null ? u.lastReject.reasons.join('；') : undefined,
      // v0.48.0：上次是「重新生成」还是「打回」——同一口径（理由前缀），面板据此换提示词
      rejectRegen: u.lastReject != null && isRegenReasons(u.lastReject.reasons),
      // 2026-11-23：失败来源（human / solution:driver / solution:scripted…），面板据此换标题
      rejectBy: u.lastReject != null ? u.lastReject.by : undefined,
      ai: u.review != null && u.review.items.length > 0 ? u.review.items[0].issue : undefined,
      review: u.review ?? null,
      // R14：生成消耗（/unit/usage 按子代理会话统计；没有就不显示，不编 0）
      usage: usage[u.id],
    })
    const tasks = units.filter((u) => u.status !== 'canceled')
    const mods0 = nodes.filter((n) => n.type === 'module')
    // F-25：用 Map 预索引 parent 关系，模块树构建 O(N)（原每层线性 nodes.find + tasks.filter 为 O(N²)）
    const parentById = new Map<string, string | null>()
    for (const n of nodes) parentById.set(n.id, n.parent ?? null)
    const modIdSet = new Set<string>(mods0.map((m) => m.id))
    const tasksByParent = new Map<string, RUnit[]>()
    const stray: RUnit[] = []
    for (const t of tasks) {
      const p = parentById.get(t.id) ?? null
      if (p == null || !modIdSet.has(p)) { stray.push(t); continue }
      const list = tasksByParent.get(p)
      if (list != null) list.push(t)
      else tasksByParent.set(p, [t])
    }
    const modsByParent = new Map<string | null, RNode[]>()
    for (const m of mods0) {
      const p = parentById.get(m.id) ?? null
      const list = modsByParent.get(p)
      if (list != null) list.push(m)
      else modsByParent.set(p, [m])
    }
    /** 递归建树：模块可以套模块（章 → 节 → 小节），挂错到任务下的节点进"未分组" */
    const buildMod = (m: RNode): Mod => ({
      id: m.id,
      title: m.title,
      ...(m.doc === false ? { doc: false } : {}),
      nodes: (tasksByParent.get(m.id) ?? []).map(toNode),
      children: (modsByParent.get(m.id) ?? []).map((c) => buildMod(c)),
    })
    const out: Mod[] = (modsByParent.get(null) ?? []).map((m) => buildMod(m))
    // 空模块也保留：节/章是模板的一部分，把唯一一个节点拖走不该让这一级消失
    // （筛选时另算：pruneMod 只留命中的，空模块自然不显示）
    const tidy = out
    if (stray.length > 0) tidy.push({ id: '__other', title: '未分组', nodes: stray.map(toNode), children: [] })
    return tidy
  }, [units, nodes, usage])

  /** 全部节点（含子模块） */
  const flatten = (ms: Mod[]): Node[] => ms.flatMap((m) => [...m.nodes, ...flatten(m.children)])
  const all = useMemo(() => flatten(mods), [mods])
  /** 2026-11-24：节点 id → 标题（行内「依赖节点：…」用；state 里是含模块的全量） */
  const titleById = useMemo(() => new Map((state?.nodes ?? []).map((n) => [n.id, n.title])), [state?.nodes])
  /** 2026-11-24：整块项目有依赖才显示行尾依赖列（没有就不占宽度） */
  const hasDeps = useMemo(() => all.some((n) => (n.deps ?? []).length > 0), [all])
  /**
   * 列表行「依赖节点：…」标红高亮：nodeId → { upstreamId: 版本变化原因 }。
   * Task N-5：严格对齐顶部横幅 blockingIds 与运行日志 affBlocking 口径，
   * 仅对真正的上游内容变更/缺失（a.kind === 'content' || a.kind === 'missing'）标红，不再把 unregistered 标红。
   */
  const changedUpstreamMap = useMemo<Record<string, Record<string, string>>>(() => {
    const out: Record<string, Record<string, string>> = {}
    const unitsMap = audit?.units
    if (unitsMap == null) return out
    const ver = (r: { n: number } | null): string => (r == null ? '不存在' : (r.n === 0 ? '未登记' : 'v' + String(r.n)))
    for (const [nodeId, u] of Object.entries(unitsMap)) {
      if (!depsActionOf(u.affected).blocking) continue
      const upMap: Record<string, string> = {}
      for (const a of u.affected) {
        if (a.kind !== 'content' && a.kind !== 'missing') continue
        upMap[a.upstream] = a.kind === 'missing'
          ? '上游节点已不存在（' + ver(a.recorded) + ' → 不存在）'
          : '上游内容已更新（' + ver(a.recorded) + ' → ' + ver(a.current) + '）'
      }
      if (Object.keys(upMap).length > 0) out[nodeId] = upMap
    }
    return out
  }, [audit])

  /**
   * 详情栏常驻后要"打开就有内容"：没选中时自动挑一个。
   * 优先级：① localStorage 里上次看的（还在项目里）② 第一个待重新生成 ③ 第一个节点。
   * 用户手选的不会被抢：sel 还在 all 里就直接返回（只有节点被删才重新挑）。
   */
  useEffect(() => {
    if (all.length === 0) return
    if (sel != null && all.some((n) => n.id === sel)) return
    if (sel == null && closedRef.current) return
    const targetStart = (props.startUnitId ?? '').trim()
    if (targetStart !== '' && all.some((n) => n.id === targetStart)) return
    const last = readSel(SEL_KEY + path)
    const hit = last === '' ? null : (all.find((n) => n.id === last) ?? null)
    const pick = hit ?? all.find((n) => n.stage === 'rework') ?? all[0]
    if (pick == null) return
    setSel(pick.id)
    writeSel(SEL_KEY + path, pick.id)
  }, [all, sel, path, props.startUnitId])

  const inlineDirtyRef = useRef(false)
  const [pendingSwitchSel, setPendingSwitchSel] = useState<{ kind: 'sel'; id: string | null } | { kind: 'back' } | null>(null)
  const canLeaveInline = (nextId: string | null): boolean => {
    if (nextId === sel || !inlineDirtyRef.current) return true
    setPendingSwitchSel({ kind: 'sel', id: nextId })
    return false
  }
  const handleBack = (): void => {
    if (inlineDirtyRef.current) {
      setPendingSwitchSel({ kind: 'back' })
      return
    }
    props.onBack()
  }

  /** 选中节点：顺手记进 localStorage（下次进项目 / 重载直接回到这个节点） */
  const pickSel = (id: string | null): void => {
    if (!canLeaveInline(id)) return
    closedRef.current = false
    setSel(id)
    if (id != null) {
      writeSel(SEL_KEY + path, id)
      if (layoutMode === 'mobile') setMobilePane('detail')
    }
  }
  /** 若目标 ID 指向章节/模块容器节点，则沿树向下解析到其第一个可选中的叶子节点 */
  const resolveSelectableUnitId = (targetId: string): string | null => {
    if (targetId === '') return null
    if (all.some((n) => n.id === targetId)) return targetId
    const rawNodes = state?.nodes ?? []
    if (rawNodes.length === 0) return null
    const allSet = new Set(all.map((n) => n.id))
    const childrenByParent = new Map<string, string[]>()
    for (const n of rawNodes) {
      const p = n.parent ?? ''
      if (p === '') continue
      let list = childrenByParent.get(p)
      if (list == null) { list = []; childrenByParent.set(p, list) }
      list.push(n.id)
    }
    const queue: string[] = [targetId]
    const visited = new Set<string>([targetId])
    while (queue.length > 0) {
      const cur = queue.shift()!
      const kids = childrenByParent.get(cur)
      if (kids == null) continue
      for (const kid of kids) {
        if (visited.has(kid)) continue
        visited.add(kid)
        if (allSet.has(kid)) return kid
        queue.push(kid)
      }
    }
    return null
  }
  /** 定位到指定节点：若为模块容器则落到其首个叶子节点，自动展开祖先章节、清空筛选、选中并滚入视野 */
  const focusUnitInTree = (uid: string): void => {
    const resolvedId = resolveSelectableUnitId(uid)
    if (resolvedId == null) return
    const rawById = new Map((state?.nodes ?? []).map((n) => [n.id, n]))
    const ancestors: string[] = []
    let cur = rawById.get(resolvedId)?.parent ?? null
    const seen = new Set<string>()
    while (cur != null && cur !== '' && !seen.has(cur)) {
      seen.add(cur)
      ancestors.push(cur)
      cur = rawById.get(cur)?.parent ?? null
    }
    if (ancestors.length > 0) {
      setCollapsed((prev) => {
        const next = { ...prev }
        let changed = false
        for (const mid of ancestors) {
          if (next[mid] === true) { delete next[mid]; changed = true }
        }
        return changed ? next : prev
      })
    }
    if (filter !== '') setFilter('')
    pickSel(resolvedId)
    if (layoutMode === 'mobile') setMobilePane('detail')
    if (typeof window !== 'undefined' && typeof document !== 'undefined') {
      window.requestAnimationFrame(() => {
        window.requestAnimationFrame(() => {
          const el = document.querySelector('.sw-tree .sw-node.on')
          if (el != null && typeof (el as HTMLElement).scrollIntoView === 'function') {
            ;(el as HTMLElement).scrollIntoView({ block: 'center', behavior: 'smooth' })
          }
        })
      })
    }
  }
  const appliedStartUnitRef = useRef('')
  useEffect(() => {
    const targetId = (props.startUnitId ?? '').trim()
    if (targetId === '' || all.length === 0) return
    const key = targetId + '#' + String(props.startViewSeq ?? 0)
    if (appliedStartUnitRef.current === key) return
    if (!all.some((n) => n.id === targetId)) return
    appliedStartUnitRef.current = key
    focusUnitInTree(targetId)
  }, [all, props.startUnitId, props.startViewSeq])
  const nodeById = useMemo(() => new Map(all.map((n) => [n.id, n])), [all])
  /** 从全项目搜索结果跳转到目标节点：展开右侧大纲对应祖先模块、选中节点、临时收起弹窗并下发高亮词 */
  const pickSearchHit = (item: SearchResultItem, occurrence: number): void => {
    const rawById = new Map((state?.nodes ?? []).map((n) => [n.id, n]))
    const ancestors: string[] = []
    let cur = rawById.get(item.id)?.parent ?? (item.moduleId !== '' ? item.moduleId : null)
    const seen = new Set<string>()
    while (cur != null && cur !== '' && !seen.has(cur)) {
      seen.add(cur)
      ancestors.push(cur)
      cur = rawById.get(cur)?.parent ?? null
    }
    if (ancestors.length > 0) {
      setCollapsed((prev) => {
        const next = { ...prev }
        let changed = false
        for (const mid of ancestors) {
          if (next[mid] === true) { delete next[mid]; changed = true }
        }
        return changed ? next : prev
      })
    }
    if (filter !== '') setFilter('')
    pickSel(item.id)
    setSearchOpen(false)
    searchSeqRef.current += 1
    const q = (searchRes?.query ?? searchQuery).trim()
    if (q !== '') {
      setActiveSearch({
        query: q,
        caseSensitive: searchCase,
        targetOccurrence: Math.max(0, occurrence),
        seq: searchSeqRef.current,
      })
    }
  }
  /** 关掉详情（窄屏抽屉的 ×）：记一笔"用户主动关的"，别被自动选中立刻弹回来 */
  const closeSel = (): void => {
    closedRef.current = true
    setSel(null)
  }
  /** 上次看的节点（空态里的「上次看的」入口用） */
  const lastSelId: string = readSel(SEL_KEY + path)

  /** 可选父模块（带层级深度，弹层里用全角空格缩进） */
  const moduleOptions = (() => {
    const byId = new Map((state?.nodes ?? []).map((n) => [n.id, n]))
    const depthOf = (id: string): number => {
      let d = 0
      let cur = byId.get(id)?.parent ?? null
      while (cur != null && byId.has(cur)) { d += 1; cur = byId.get(cur)?.parent ?? null }
      return d
    }
    return (state?.nodes ?? []).filter((n) => n.type === 'module').map((n) => ({ id: n.id, title: n.title, depth: depthOf(n.id) }))
  })()

  /** 打开「素材库」弹层：带上这个节点的补充内容（文件）明细（版本/来源）与全部 inputs */
  const openPick = (id: string, pasteHint?: boolean): void => {
    const node = all.find((x) => x.id === id)
    if (node == null) return
    setPicking({ id: node.id, title: node.title, materials: node.materials ?? [], inputs: node.inputs ?? [], pasteHint })
  }

  // Prompt 202 / Prompt 203：将当前项目屏状态与操作回调实时桥接给顶层 Dock 的「工作台助手」（必须位于所有早退 return 之前，杜绝 React #310）
  const imBridgeCbRef = useRef({
    onDockLayoutChange: handleImDockLayoutChange,
    onFocusUnit: (uid: string) => focusUnitInTree(uid),
    onPickFiles: (uid: string) => openPick(uid, false),
    onRunUnit: (uid: string) => { void gen(uid) },
    onRerunUnit: (uid: string) => { void regenBy(uid, 'manual') },
    onRefreshState: () => { void refreshAfterLocalMutation() },
  })
  imBridgeCbRef.current = {
    onDockLayoutChange: handleImDockLayoutChange,
    onFocusUnit: (uid: string) => focusUnitInTree(uid),
    onPickFiles: (uid: string) => openPick(uid, false),
    onRunUnit: (uid: string) => { void gen(uid) },
    onRerunUnit: (uid: string) => { void regenBy(uid, 'manual') },
    onRefreshState: () => { void refreshAfterLocalMutation() },
  }
  const onImBridgeRef = useRef(props.onImBridge)
  onImBridgeRef.current = props.onImBridge
  const imReady = state != null
  const imAnomalyCount = state?.stats?.anomalyCount ?? 0
  const imRunningCount = imReady ? all.filter((n) => n.status === 'doing' || n.stage === 'writing').length : 0
  useEffect(() => {
    onImBridgeRef.current?.({
      dir: path,
      nodes: imReady ? all : [],
      selectedUnitId: sel ?? '',
      anomalyCount: imAnomalyCount,
      runningCount: imRunningCount,
      onDockLayoutChange: (next) => imBridgeCbRef.current.onDockLayoutChange(next),
      onFocusUnit: (uid) => imBridgeCbRef.current.onFocusUnit(uid),
      onPickFiles: (uid) => imBridgeCbRef.current.onPickFiles(uid),
      onRunUnit: (uid) => imBridgeCbRef.current.onRunUnit(uid),
      onRerunUnit: (uid) => imBridgeCbRef.current.onRerunUnit(uid),
      onRefreshState: () => imBridgeCbRef.current.onRefreshState(),
    })
  }, [path, imReady, all, sel, imAnomalyCount, imRunningCount])
  useEffect(() => () => {
    onImBridgeRef.current?.(null)
  }, [])

  if (state == null && err === '') {
    return h('div', { className: 'sw-root' },
      h('div', { style: { padding: '24px', fontSize: '14.5px', color: '#6b7280' } },
        '正在读取项目数据…',
        h('div', { style: { marginTop: '6px', fontSize: '13px', color: '#9ca3af' } }, path),
      ),
    )
  }

  const bodyModeCls = ' sw-mode-' + layoutMode
    + (layoutMode !== 'mobile' && detailExpanded ? ' sw-detail-expanded sw-tablet-expanded' : '')
    + (layoutMode === 'mobile' ? ' sw-mobile-' + mobilePane : '')

  if (state == null && err !== '') {
    return h('div', { className: 'sw-body' + (narrow ? ' sw-narrow' : '') + bodyModeCls },
      h('div', { className: 'sw-head' },
        h('div', { className: 'sw-h1' },
          h('div', { className: 'sw-h1-acts' }),
          h('div', { className: 'sw-h1-mid' },
            h('button', {
              type: 'button',
              className: 'sw-title sw-title-btn',
              onClick: handleBack,
              title: '场景：未绑定 · 节点表 v?\n路径：' + path + '\n点击返回首页',
            }, '方案工作台'),
            h('span', { className: 'sw-badge' }, '未读到节点表'),
          ),
          h('div', { className: 'sw-h1-end' },
            h('button', { className: 'sw-btn', onClick: handleBack, title: '返回对话列表' }, '返回'),
          ),
        ),
      ),
      h('div', { className: 'sw-scroll' },
        h('div', { className: 'sw-setup' },
          h('div', { className: 'sw-setup-t' }, '这个对话还没有节点表'),
          h('div', { className: 'sw-setup-d' }, err),
          h('div', { className: 'sw-hint' }, '节点表文件应为：' + path + '\\.plan-board\\plan.board.json'),
          h('button', { className: 'sw-btn', onClick: () => { void refresh() } }, '重试'),
          h('button', { className: 'sw-btn', onClick: props.onBack }, '返回入口'),
        ),
      ),
    )
  }

  const selNode = all.find((n) => n.id === sel) ?? null
  /**
   * 会挡合稿的受影响节（只算 content/missing，按节去重）。
   * unregistered（生成时上游还没有版本）不算——它不挡合稿，只在运行日志的「受上游影响」里当记录看。
   * ⚠️ 必须定义在 matchFilter / pruneMod 之前：筛选时会同步调用它们，
   *    放在后面会踩 TDZ（实测 `Cannot access 'blockingIds' before initialization`，点「待确认」整块面板崩）。
   */
  const blockingIds = new Set(
    Object.entries(audit?.units ?? {})
      .filter(([, u]) => depsActionOf(u.affected).blocking)
      .map(([id]) => id),
  )
  /**
   * v0.33.3：批处理 ② 的名单与详情栏口径对齐 —— 只算"真的变了"的（`gatelogic.depsActionOf.changed`）。
   * 以前把"上游至今仍没版本"的 unregistered 也算进来，会出现"列表里 32 个、点开每个都没有红标签"。
   */
  const affectedIds = Object.entries(audit?.units ?? {})
    .filter(([, u]) => depsActionOf(u.affected).changed)
    .map(([id]) => id)
  /** 按状态筛：'' = 全部；其余键 = 统计条上那几格（点格子设，再点一次清）＋ 上游内容已更新提示条 */
  const matchFilter = (n: Node): boolean => {
    switch (filter) {
      case 'pending': return n.stage === 'pending' || n.stage === 'rework'
      case 'writing': return n.stage === 'writing'
      // 统计格叫「待审核」、数字 = 待 AI 审核 + 人工节点，点进去必须跟数字对得上，所以带上 human
      case 'review': return n.stage === 'review' || n.human === true
      // 待确认 / 已确认只按 confirmed 区分；上游版本更新改为可选提醒，不强行归入「待确认」
      case 'toSign': return n.stage === 'done' && n.human !== true && n.confirmed === false
      case 'signed': return n.stage === 'done' && n.confirmed === true
      case 'blocked': return n.stage === 'blocked'
      case 'upstream': return blockingIds.has(n.id)
      default: return true
    }
  }
  const pruneMod = (m: Mod): Mod | null => {
    const children = m.children.map(pruneMod).filter((x): x is Mod => x != null)
    const nodes = m.nodes.filter(matchFilter)
    if (nodes.length === 0 && children.length === 0) return null
    return { ...m, nodes, children }
  }
  const shownMods = filter === '' ? mods : mods.map(pruneMod).filter((x): x is Mod => x != null)
  const shownNodes = filter === '' ? all : all.filter(matchFilter)
  // 筛选时在 onChange 里清空一次 collapsed（自动展开），之后用户仍可单独折叠
  /** R14：已统计的生成消耗合计（只算已读到数据的节；正在生成的那几节会继续涨） */
  const tokenTotal = Object.values(usage).reduce((s, u) => s + (Number.isFinite(u.total) ? u.total : 0), 0)
  /** R22：折算金额合计（元）—— 单价只在服务端 usage.ts 一处，这里只求和 */
  const costTotal = Object.values(usage).reduce((s, u) => s + (Number.isFinite(u.cost) ? u.cost : 0), 0)
  /** v0.24.4：按次计费（联网搜索 / 网页抓取）的次数与折算工具费 —— 同样只在这里求和 */
  const searchesTotal = Object.values(usage).reduce((s, u) => s + (Number.isFinite(u.searches) ? (u.searches ?? 0) : 0), 0)
  const fetchesTotal = Object.values(usage).reduce((s, u) => s + (Number.isFinite(u.fetches) ? (u.fetches ?? 0) : 0), 0)
  const toolTotal = Object.values(usage).reduce((s, u) => s + (Number.isFinite(u.toolCost) ? (u.toolCost ?? 0) : 0), 0)
  /**
   * 开工前必须先补的节点（v0.45.2）：缺产物路径，或**正文节**缺卡。
   * 卡只对 `s###` 正文节是必需的；q12 这类生成的工序节点没有节卡，
   * 服务端四池只要求 output —— 以前按「所有节点缺卡都算」会把开工按钮锁死。
   */
  const needFill = units.filter((u) => u.status !== 'done' && u.status !== 'canceled' && !u.waitsHuman
    && (u.output === '' || (u.card === '' && /^s\d+$/.test(u.id)))).length
  const ready = state?.ready ?? []
  /** R12：开工一次跑到底，按钮上的数字是"还有多少节能派"，不是"这一波派几个" */
  const dispatchable = Math.max(ready.length, state?.dispatchable ?? 0)
  /**
   * 开工一次跑到底；`limits.slots.write` 是当前并发（三个槽决定，不再有项目级 perWave）。
   */
  const running = state?.running === true
  /**
   * R10：阻塞（失败暂停）的节点。开工的 ready 口径来自四池计划，blocked 恒被排除；
   * 回收也只收 doing。所以这一档必须有独立入口，否则节点会卡死在「阻塞」上（用户实测就是这么卡住的）。
   */
  const pausedUnits = all.filter((n) => n.status === 'blocked')
  /** 头部对话名：优先项目里的 plan.name，读不到再用目录名推出来的 */

  const openOne = (id: string): void => {
    if (openSessionApi == null) { props.toast('当前 shell 未暴露打开会话的能力'); return }
    try {
      openSessionApi(id)
    } catch (e) {
      props.toast(e instanceof Error ? e.message : String(e))
      return
    }
    // 2026-12-01：打开子代理会话后自动将方案工作台停靠到宿主右侧栏（与主列会话三列并排不关闭）；
    // 宿主切换会话会异步挂载 session 级右侧 Tab，在 80ms 与 280ms 触发以确保稳定停靠并激活。
    const c = (window as unknown as { __swCtx?: SlotsCtx }).__swCtx
    const dockWorkbench = (): void => {
      try { c?.layout?.openRightbar?.(true, false) } catch { /* 忽略 */ }
      try { c?.sidebarRight?.openTab?.(TAB_KIND) } catch { /* 忽略 */ }
    }
    setTimeout(dockWorkbench, 80)
    setTimeout(dockWorkbench, 280)
  }

  /** R8：场景属于全局配置（首页的场景区：列表 / ＋新建 / 刷新），项目里不再放场景管理入口 */

  /** 保存编辑：fields 已经是「只含改过字段」的差集；返回值决定编辑区收不收 */
  const editUnit = (id: string, fields: UnitPatch): Promise<boolean> => post('/unit/edit', { id, fields })

  /**
   * 上传补充内容（文件）文件（data 为 data URL）→ 落素材库，**先进暂存区**（stage=true），
   * 等一次"发送"才和文字一起登记到节点（v0.16.0 的聊天软件形态）。
   * 失败把服务端原因原样交回调用方。
   */
  const uploadFile = async (id: string, name: string, data: string): Promise<UploadResult> => {
    try {
      const r = await fetch(API + '/unit/upload', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ dialog: path, project: path, id, name, data, stage: true }),
      })
      const txt = await r.text()
      let j: { ok?: boolean; error?: string; name?: string; bytes?: number; sha1?: string } = {}
      try { j = JSON.parse(txt) as typeof j } catch { return { error: 'HTTP ' + r.status + '：' + txt.slice(0, 120) } }
      if (!r.ok || j.ok !== true) return { error: String(j.error ?? ('HTTP ' + r.status)) }
      return { name: String(j.name ?? name), bytes: Number(j.bytes ?? 0), sha1: String(j.sha1 ?? '') }
    } catch (e) {
      return { error: e instanceof Error ? e.message : String(e) }
    }
  }
  /** 移除补充内容（文件）：V1.0 材料在「素材库」，由调用处从 m.rel 提取真实相对键直接传，兼容根目录 / <unitId>/<file> / 跨节点共享 */
  const removeInput = (libKey: string): Promise<boolean> => post('/unit/material/delete', { name: libKey })
  /** 保存一条补充内容（说明）（文字 + 附件文件名一起提交；附件会登记进节点补充内容（文件）） */
  const saveNote = (id: string, note: string, files: string[]): Promise<boolean> => post('/unit/note', { id, note, files })

  /** 新增节点：弹层表单（Electron 里 window.prompt 不可用，之前点了没反应就是这个原因） */
  const allModules = (state?.nodes ?? []).filter((n) => n.type === 'module').map((n) => ({ id: n.id, title: n.title, parent: n.parent ?? null, doc: n.doc }))

  /** 合稿是否在跑（服务端 finishedAt 为空即视为进行中） */
  const assembling = state?.lastAssemble != null && state.lastAssemble.finishedAt == null

  /** 「重生成受影响项」清单里的一行：点一下选中该节点并收起弹层（清单不是只读的摆设） */
  const regenRow = (id: string): unknown => {
    const n = all.find((x) => x.id === id) ?? null
    return h('button', {
      className: 'sw-regen-row',
      key: id,
      title: n == null ? '项目里已经没有这个节点' : n.title + '（点一下跳到它）',
      onClick: () => { setSel(id); setRegen(false) },
    },
      h('span', { className: 'i' }, id),
      h('span', { className: 't' }, n?.title ?? '（项目里没有这个节点）'),
      h('span', { className: 's' }, n == null ? '—' : (n.stageText ?? n.stage)),
    )
  }

  /**
   * 「采纳库变更（已冻结）」第一步：POST /preset/refresh { dryRun:true } 只拿**四组计划**（不写盘）。
   * 没变化就直接说清（不弹一个没内容可确认的弹层）；旧项目/无场景模式把原因一并说掉。
   */
  const planPresetRefresh = async (): Promise<void> => {
    if (pending['preset']) return
    await run('preset', async () => {
      try {
        const r = await fetch(API + '/preset/refresh', {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ dialog: path, project: path, dryRun: true }),
        })
        const txt = await r.text()
        let j: PresetPlan & { error?: string; errors?: string[]; version?: number } = {} as PresetPlan & { error?: string; errors?: string[] }
        try { j = JSON.parse(txt) as typeof j } catch { props.toast('HTTP ' + r.status + '：' + txt.slice(0, 140)); return }
        if (!r.ok || j.ok !== true) {
          props.toast('不能采纳库变更（已冻结）：' + String(j.error ?? ('HTTP ' + r.status)))
          return
        }
        if (j.changed === 0) {
          const extra = j.mode === 'no-lock' ? '（旧项目没有 lock，版本/内容差异判断不了；先 /lock/migrate）' : ''
          props.toast('没有可升级的项：结构 0 / 版本 0 / 内容 0 / 开关 0' + extra)
          return
        }
        setPresetErr('')
        setPresetPlan(j)
        setPresetSel(presetSelOf(j))
      } catch (e) {
        props.toast(e instanceof Error ? e.message : String(e))
      }
    })
  }

  /** 弹层初始勾选：结构有差异就勾、每个版本 key 都勾、开关按**当前生效值**（改了就提交） */
  function presetSelOf(plan: PresetPlan): PresetSel {
    const keys: Record<string, boolean> = {}
    for (const v of plan.versions) keys[v.key] = true
    const slots: Record<string, boolean> = {}
    for (const s of plan.slots) slots[s.id] = s.enabled
    return { structure: plan.structure.count > 0, keys, slots }
  }

  /** 这次要点名采纳哪些项（空 = 什么都没选） */
  const presetApplyOf = (plan: PresetPlan, sel: PresetSel): { structure?: true; keys?: string[]; slots?: Record<string, boolean> } => {
    const apply: { structure?: true; keys?: string[]; slots?: Record<string, boolean> } = {}
    if (sel.structure && plan.structure.count > 0) apply.structure = true
    const keys = plan.versions.filter((v) => sel.keys[v.key] === true).map((v) => v.key)
    if (keys.length > 0) apply.keys = keys
    const slots: Record<string, boolean> = {}
    for (const s of plan.slots) {
      const want = sel.slots[s.id]
      if (want === undefined || want === s.enabled) continue
      slots[s.id] = want
    }
    if (Object.keys(slots).length > 0) apply.slots = slots
    return apply
  }

  /**
   * 「采纳库变更（已冻结）」第二步：把勾选的点名项发回去（`apply`）。
   * 服务端重算一遍再落盘（计划与确认之间项目可能变过）；`remaining` 告诉人还剩多少没处理。
   */
  const applyPresetUpgrade = async (): Promise<void> => {
    if (pending['presetApply'] || presetPlan == null) return
    const apply = presetApplyOf(presetPlan, presetSel)
    if (Object.keys(apply).length === 0) { props.toast('先勾选要采纳的项'); return }
    await run('presetApply', async () => {
      setPresetErr('')
      try {
        const r = await fetch(API + '/preset/refresh', {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ dialog: path, project: path, apply }),
        })
        const txt = await r.text()
        let j: Partial<PresetPlan> & { ok?: boolean; error?: string; errors?: string[]; changed?: number; remaining?: number; versions?: string[]; skipped?: Array<{ key: string }>; reconfirm?: string[] } = {}
        try { j = JSON.parse(txt) as typeof j } catch { setPresetErr('HTTP ' + r.status + '：' + txt.slice(0, 140)); return }
        if (!r.ok || j.ok !== true) {
          const errs = Array.isArray(j.errors) && j.errors.length > 0 ? '\n- ' + j.errors.join('\n- ') : ''
          setPresetErr(String(j.error ?? ('HTTP ' + r.status)) + errs)
          return
        }
        const n = j.changed ?? 0
        const left = j.remaining ?? 0
        const skipped = Array.isArray(j.skipped) && j.skipped.length > 0 ? '；跳过 ' + String(j.skipped.length) + ' 个 key（已升过）' : ''
        const rec = Array.isArray(j.reconfirm) && j.reconfirm.length > 0 ? '；' + String(j.reconfirm.length) + ' 个已完成节点标为待重新确认' : ''
        props.toast(n === 0
          ? '没有变化：选中的项都已经升过了' + skipped
          : '已采纳 ' + String(n) + ' 项' + (left > 0 ? '，还剩 ' + String(left) + ' 项' : '，已全部处理') + skipped + rec)
        setPresetPlan(null)
        setPresetSel({ structure: false, keys: {}, slots: {} })
        await refresh()
        // T-23：采纳库变更会改依赖指纹 → 顶部「N 个节点依赖发生变化」立刻重算，不用刷新页面
        await reloadAudit()
      } catch (e) {
        setPresetErr(e instanceof Error ? e.message : String(e))
      }
    })
  }

  /**
   * 「采纳库变更（已冻结）」弹层（D 批，v0.25.0）：**四组差异一目了然，勾哪项才改哪项**。
   *
   * - 结构组：一个总勾选（新增/取消/换父/改标题的清单都列出来）；
   * - 节点版本组：一个 key 一行（`a → b` + 等级 + 影响的节点 + 会变的字段），默认全勾；
   * - 内容组：**只读**——有项目覆盖的节点去「节点库变更总览」逐段采纳，升级不覆盖项目覆盖；
   * - 开关组：optional slot 的启用勾选（预置当前生效值，改动才提交）。
   *
   * 没有可勾的组就不渲染那一段（空态在 `planPresetRefresh` 里已经 toast 说清）。
   */
  const presetSheet = presetPlan == null ? null : (() => {
    const plan = presetPlan
    const apply = presetApplyOf(plan, presetSel)
    const pickedStructure = apply.structure === true ? plan.structure.count : 0
    const pickedKeys = apply.keys?.length ?? 0
    const pickedSlots = Object.keys(apply.slots ?? {}).length
    const picked = pickedStructure + pickedKeys + pickedSlots
    const ids = (arr: string[], max = 8): string => arr.length <= max
      ? arr.join('、')
      : arr.slice(0, max).join('、') + ' 等 ' + String(arr.length) + ' 个'
    const badge = (text: string, cls?: string): unknown =>
      h('span', { className: 'sw-cmp-badge' + (cls != null && cls !== '' ? ' ' + cls : '') }, text)
    const hint = (text: string): unknown => h('div', { className: 'sw-cmp-note' }, text)
    const modeLine = plan.mode === 'lock'
      ? h('div', { className: 'sw-form-hint' },
        '按项目内 lock 逐项升级：场景 ' + (plan.framework.boardVersion === '' ? '未记' : 'v' + plan.framework.boardVersion)
        + ' → v' + plan.framework.currentVersion
        + (plan.library.counts.defs > 0 ? '；节点库 ' + String(plan.library.counts.defs) + ' 个节点 / ' + String(plan.library.counts.md) + ' 份正文' : ''))
      : plan.mode === 'no-lock'
        ? h('div', { className: 'sw-warn', role: 'alert' },
          '这份项目没有 lock：版本与内容差异判断不了，只能处理结构组。要按版本/内容升级，先 POST /lock/migrate（先 dryRun）。')
        : h('div', { className: 'sw-form-hint' }, '这个场景没有可用的实例：只按旧场景整表比对结构（版本组/内容组/开关组不适用）。')
    const structureBox = plan.structure.count === 0 ? null : h('div', null,
      h('label', { className: 'sw-cmp-ck' },
        h('input', {
          type: 'checkbox',
          checked: presetSel.structure,
          disabled: pending['presetApply'],
          onChange: () => setPresetSel((s) => ({ ...s, structure: !s.structure })),
        }),
        h('span', { className: 'sw-cmp-op' }, '采纳结构改动（' + String(plan.structure.count) + ' 项）'),
      ),
      plan.structure.added.length === 0 ? null : hint('新增：' + ids(plan.structure.added.map((x) => x.id + ' ' + (x.title === '' ? x.type : x.title)))),
      plan.structure.canceled.length === 0 ? null : hint('取消（保留生成内容与运行记录）：' + ids(plan.structure.canceled.map((x) => x.id + ' ' + x.title))),
      plan.structure.moved.length === 0 ? null : hint('换父：' + ids(plan.structure.moved.map((x) => x.id + ' ' + (x.from ?? '根') + ' → ' + (x.to ?? '根')))),
      plan.structure.retitled.length === 0 ? null : hint('改标题：' + ids(plan.structure.retitled.map((x) => x.id + ' ' + x.from + ' → ' + x.to))),
    )
    const versionBox = plan.versions.length === 0 ? null : h('div', null,
      h('div', { className: 'sw-form-hint' }, '节点版本（勾选的 key 会按库里当前定义刷新作用层字段；运行态与生成内容不动）：'),
      h('div', { className: 'sw-cmp-list' },
        ...plan.versions.map((v) => h('div', { className: 'sw-cmp-row', key: v.key },
          h('input', {
            type: 'checkbox',
            checked: presetSel.keys[v.key] === true,
            disabled: pending['presetApply'],
            'aria-label': '升级 ' + v.key,
            onChange: () => setPresetSel((s) => ({ ...s, keys: { ...s.keys, [v.key]: !(s.keys[v.key] === true) } })),
          }),
          h('div', { className: 'sw-cmp-main' },
            h('span', { className: 'sw-cmp-title' }, v.key + '：' + (v.from === '' ? '未记' : v.from) + ' → ' + v.to),
            h('div', { className: 'sw-cmp-tags' },
              badge(v.level === 'major' ? 'major（大版本）' : v.level === 'minor' ? 'minor（小版本）' : v.level === 'patch' ? 'patch（补丁）' : v.level === 'unknown' ? '版本未知' : '只换了内容指纹', v.level === 'major' ? 'new' : ''),
              badge('影响 ' + String(v.ids.length) + ' 个节点'),
              v.jsonChanged ? badge('库定义改过') : null,
            ),
            v.fields.length === 0
              ? null
              : h('span', { className: 'sw-cmp-sub' }, '字段：' + v.fields.map((f) => f.id + '（' + f.fields.join('/') + '）').join('；')),
          ),
        )),
      ))
    const contentBox = plan.content.length === 0 ? null : h('div', null,
      h('div', { className: 'sw-form-hint' }, '内容（md 指纹变了）——只报告，不在这一步覆盖：'),
      h('div', { className: 'sw-cmp-list' },
        ...plan.content.slice(0, 20).map((c) => h('div', { className: 'sw-cmp-row', key: c.key },
          h('div', { className: 'sw-cmp-main' },
            h('span', { className: 'sw-cmp-title' }, c.key),
            h('div', { className: 'sw-cmp-tags' },
              ...c.ids.map((x) => badge(x.id + (x.override ? ' 有项目覆盖' : ' 跟随库'), x.override ? 'new' : '')),
              c.manifestStale ? badge('清单没重生', 'new') : null,
            ),
            h('span', { className: 'sw-cmp-sub' },
              c.ids.some((x) => x.override)
                ? '有项目覆盖的节点去「本项目节点变更总览」逐个打开对比采纳；升级不会覆盖项目覆盖。'
                : '这些节点没有项目覆盖：派工时自然用库里的新正文，不需要在这里操作。'),
          ),
        )),
        plan.content.length > 20 ? hint('还有 ' + String(plan.content.length - 20) + ' 个 key 未列出（去「本项目节点变更总览」看全量）') : null,
      ))
    const slotBox = plan.slots.length === 0 ? null : h('div', null,
      h('div', { className: 'sw-form-hint' }, '可选节开关（新建项目默认不含可选章/节；打开 = 按框架补建或复活成待生成，关闭 = 该节与子树标已取消）：'),
      ...plan.slots.map((s) => h('label', { className: 'sw-cmp-ck', key: s.id },
        h('input', {
          type: 'checkbox',
          checked: presetSel.slots[s.id] === true,
          disabled: pending['presetApply'],
          onChange: () => setPresetSel((st) => ({ ...st, slots: { ...st.slots, [s.id]: !(st.slots[s.id] === true) } })),
        }),
        h('span', { className: 'sw-cmp-op' }, s.title + '（' + s.id + '）'),
        h('span', { className: 'sw-hint' },
          (s.enabled ? '当前开' : '当前关') + (s.canceled ? ' · 项目内已取消' : '') + (s.attention ? ' · 建议处理' : '')),
      )),
    )
    return h(Sheet, {
      key: 'preset-refresh',
      title: '采纳库变更（已冻结）',
      sub: '按 lock 逐项升级（不再整包覆盖）',
      wide: true,
      onClose: () => { if (!pending['presetApply']) { setPresetPlan(null); setPresetErr(''); setPresetSel({ structure: false, keys: {}, slots: {} }) } },
      footer: h('div', { className: 'sw-sheet-f' },
        h('span', { className: 'sw-footl' },
          '将采纳：结构 ' + String(pickedStructure) + ' · 版本 ' + String(pickedKeys) + ' · 开关 ' + String(pickedSlots)
          + (plan.summary.content > 0 ? '；内容 ' + String(plan.summary.content) + ' 个 key 走「本项目节点变更总览」' : '')
          + '。已产出的内容与确认状态不会丢，被取消的节点只标已取消、不删生成内容。'),
        h('span', { className: 'sw-grow' }),
        h('button', {
          className: 'sw-btn',
          disabled: pending['presetApply'],
          onClick: () => { setPresetPlan(null); setPresetErr(''); setPresetSel({ structure: false, keys: {}, slots: {} }) },
        }, '取消'),
        h('button', {
          className: 'sw-btn pri',
          disabled: pending['presetApply'] || picked === 0,
          title: picked === 0 ? '先勾选要采纳的项' : '只落勾选的项（服务端会重算一遍再写盘）',
          onClick: () => { void applyPresetUpgrade() },
        }, pending['presetApply'] ? '应用中…' : '应用选中 ' + String(picked) + ' 项'),
      ),
    },
      h('div', { className: 'sw-form2' },
        modeLine,
        ...plan.warnings.map((w, i) => h('div', { className: 'sw-warn', role: 'status', key: 'warn' + String(i) }, w)),
        structureBox,
        versionBox,
        contentBox,
        slotBox,
        presetErr === '' ? null : h('div', { className: 'sw-create-err', role: 'alert' }, presetErr),
      ),
    )
  })()

  /**
   * P8：补充内容（文件）弹层的目标节点每次渲染都取当前 /state 的数据（不是打开那一刻的快照）——
   * 关联成功后徽标立刻变「已关联」，不用关掉重开。
   */
  const pickUnit = picking == null
    ? null
    : (() => {
      const live = all.find((n) => n.id === picking.id)
      return { ...picking, materials: live?.materials ?? picking.materials, inputs: live?.inputs ?? picking.inputs }
    })()

  /**
   * 详情栏（v0.16.2 移到最左）：宽屏常驻，没选中给空态；窄屏不渲染它，改用 .sw-main 里的抽屉。
   * 节点会话跳转只走既有通道：onWatch → openOne → 宿主 openSessionApi（不新造跳转方式）。
   */
  const tabletExpandBtn = layoutMode !== 'mobile'
    ? { expanded: detailExpanded, onToggle: () => setDetailExpanded((v) => !v) }
    : undefined
  const onBackToTree = layoutMode === 'mobile' ? () => setMobilePane('tree') : undefined
  const showOutlineDrawerBtn = narrow || layoutMode === 'mobile' || isMobileViewport || imDockWidth > 0
  const openOutlineDrawer = (): void => {
    if (sel != null) {
      const rawById = new Map((state?.nodes ?? []).map((n) => [n.id, n]))
      const ancestors: string[] = []
      let cur = rawById.get(sel)?.parent ?? null
      const seen = new Set<string>()
      while (cur != null && cur !== '' && !seen.has(cur)) {
        seen.add(cur)
        ancestors.push(cur)
        cur = rawById.get(cur)?.parent ?? null
      }
      if (ancestors.length > 0) {
        setCollapsed((prev) => {
          const next = { ...prev }
          let changed = false
          for (const mid of ancestors) {
            if (next[mid] === true) { delete next[mid]; changed = true }
          }
          return changed ? next : prev
        })
      }
    }
    setOutlineOpen(true)
  }

  const detailEl = narrow
    ? null
    : h('div', {
      className: 'sw-detail' + (detailExpanded || detailW == null || detailW >= 620 ? ' wide' : ''),
      ref: detailRef,
      style: detailW != null ? { width: String(detailW) + 'px' } : undefined,
    },
      selNode == null
        ? h(DetailEmpty, { nodes: all, last: lastSelId, onPick: pickSel })
        : h(UnitPanel, { key: path + ':' + selNode.id, n: selNode, headingNum: state?.headingNums?.detail?.[selNode.id], nodes, depsPool: all, busy: busyAny, toast: props.toast, onWatch: openOne, onOpenIm: (uid: string) => openIm('unit:' + uid), onOpenImReview: (uid: string) => openIm('review:' + uid), onSign: sign, onFreeze: (id: string) => { void freezeUnit(id) }, onGen: gen, onReject: reject, onRegen: regenBy, onComplete: complete, onEdit: editUnit, onRemoveInput: removeInput, dir: path, docFormat, externalMediaRev: mediaRevSeq, activeSearch, onReopenSearch: () => setSearchOpen(true), onClearSearch: () => setActiveSearch(null), onInlineDirtyChange: (d: boolean) => { inlineDirtyRef.current = d }, onPickFiles: (o?: { pasteHint?: boolean }) => { openPick(selNode.id, o?.pasteHint === true) }, onOpenVersions: (id: string) => openVersionsModal(id), onOpenDeliverable: (id: string) => { setDelivInitId(id); setDelivOpen(true) }, onDone: refreshAfterLocalMutation, onRevisionChanged: refreshRevisionCount, audit: audit?.units[selNode.id] ?? null, auditErr, onAuditRetry: () => { void reloadAudit() }, tabletExpandBtn, onBackToTree, onOpenOutline: showOutlineDrawerBtn ? openOutlineDrawer : undefined, outlineOpen }),
    )

  const navIcon = (paths: string[]): unknown => h('svg', {
    className: 'sw-h1-ico',
    width: 16,
    height: 16,
    viewBox: '0 0 16 16',
    'aria-hidden': 'true',
  }, ...paths.map((d, i) => h('path', { key: i, d })))

  const reclaimable = !running && all.some((n) => n.status === 'doing')
  const compactCtrl = !running && pausedUnits.length === 0 && !reclaimable && needFill === 0 && filter === ''
  const costTitle = '累计耗费（折算值，不是账单）'
    + '\n模型 token：' + fmtNum(tokenTotal) + ' Tokens（输入 + 缓存命中 + 缓存写 + 输出），按 DeepSeek 官方价逐次折算 = ¥' + fmtCny(costTotal)
    + '\n按次工具：搜索 ' + fmtNum(searchesTotal) + ' 次 · 抓取 ' + fmtNum(fetchesTotal) + ' 次（各 5 元/千次）= ¥' + fmtCny(toolTotal)
    + '\n合计 ¥' + fmtCny(costTotal + toolTotal)
    + '\n口径：按节累加该节用过的**全部**子代理会话（重新生成 / 打回 / 审稿都算），换会话不会把之前的数抹掉'
    + '\n注意：法定节假日按空闲价、未单独扣除；OCR / 语音这条流水线不调用，不计费'
  const costSummaryText = fmtTok(tokenTotal) + ' · ¥' + fmtCny(costTotal + toolTotal)

  const bodyDockStyle: Record<string, string> | undefined = imDockWidth > 0
    ? { '--sw-im-dock-w': String(imDockWidth) + 'px' }
    : undefined

  return h('div', {
    className: 'sw-body' + (narrow ? ' sw-narrow' : '') + bodyModeCls + (imDockWidth > 0 ? ' sw-im-docked' : ''),
    style: bodyDockStyle,
  },
    h('div', { className: 'sw-head' },
      h('div', { className: 'sw-h1 sw-h1-proj' },
        // 左：导航层 ← 返回 | 工具层 搜索·意见修订·批处理·版本管理·导入方案（<=720px 零横滚，次高频工具收拢至 ⋯ 更多菜单）
        h('div', { className: 'sw-h1-acts' },
          h('button', {
            className: 'sw-btn sw-h1-nav',
            onClick: handleBack,
            title: '返回对话列表（换场景 / 换对话）',
          }, navIcon(['M10 3.5L5.5 8 10 12.5']), '返回'),
          h('span', { className: 'sw-h1-sep', 'aria-hidden': 'true' }),
          h('button', {
            className: 'sw-btn sw-h1-tool sw-h1-search',
            title: '查找当前项目内容（Ctrl+F）',
            'aria-label': '查找',
            onClick: () => { setSearchReplaceMode(false); setSearchOpen(true) },
          },
            navIcon(['M7 12a5 5 0 1 1 0-10 5 5 0 0 1 0 10z', 'M14 14l-3.2-3.2']),
            h('span', { className: 'sw-h1-search-lbl' }, '查找'),
          ),
          h('button', {
            className: 'sw-btn sw-h1-tool sw-h1-desktool sw-h1-replace',
            title: '替换当前项目内容（Ctrl+H）',
            'aria-label': '替换',
            onClick: () => { setSearchReplaceMode(true); setSearchOpen(true) },
          },
            navIcon(['M3 6h9.2', 'M9.8 3.6L12.2 6 9.8 8.4', 'M13 10.2H3.8', 'M6.2 7.8L3.8 10.2 6.2 12.6']),
            '替换',
          ),
          h('button', {
            className: 'sw-btn sw-h1-tool sw-h1-desktool',
            title: '意见修订中心：导入评审修改意见 → AI 拆解映射 → 口径拍板 → 按依赖顺序定向修订 → 红线对比验收',
            onClick: () => setRevisionOpen(true),
          },
            navIcon(['M2.5 3.5h11v7.5H6.5L3.5 13.5V11H2.5z', 'M5.5 6.5h5', 'M5.5 8.8h3.2']),
            '意见修订',
            revisionOpenCount > 0
              ? h('span', { className: 'sw-rev-btn-badge' }, String(revisionOpenCount))
              : null,
          ),
          h('button', {
            className: 'sw-btn sw-h1-tool sw-h1-desktool',
            disabled: busyAny,
            title: '批处理：批量确认待确认的节 / 重新生成依赖发生变化的节 / 勾选已生成的节重新生成（含已确认的）',
            onClick: () => { setBatchSel({}); setBatchQ(''); setBatching(true) },
          }, navIcon(['M2.5 4.5h11', 'M2.5 8h11', 'M2.5 11.5h7', 'M11.5 10.5l1.5 1.5 2-2.5']), '批处理'),
          h('button', {
            className: 'sw-btn sw-h1-tool sw-h1-desktool',
            title: '版本管理：节点版本链（对比/回滚）与合稿版本（整册快照/重出/整册回退）',
            onClick: () => openVersionsModal(''),
          }, navIcon(['M8 3.5v4.5l3 1.8', 'M3.2 8a4.8 4.8 0 1 0 1.2-3.2', 'M3.2 2.8v2.2h2.2']), '版本管理'),
          h('button', {
            className: 'sw-btn sw-h1-tool sw-h1-desktool',
            title: '导入方案：解析 docx 过程稿，与当前内容/某版合稿比对后逐节点采纳',
            onClick: () => setImportOpen(true),
          }, navIcon(['M8 2.5v7.2', 'M5.2 7l2.8 2.8L10.8 7', 'M3 11.5v1.8h10v-1.8']), '导入方案'),
          // 竖屏（<=720px）更多菜单：收拢意见修订 / 批处理 / 版本管理 / 导入方案，带未闭环角标点
          h('div', { className: 'sw-h1-more-wrap', ref: headMoreRef },
            h('button', {
              type: 'button',
              className: 'sw-btn sw-h1-tool sw-h1-more-btn' + (headMoreOpen ? ' on' : ''),
              'aria-haspopup': 'menu',
              'aria-expanded': headMoreOpen,
              'aria-label': '更多工具',
              title: '更多工具（意见修订 / 批处理 / 版本管理 / 导入方案）',
              onClick: () => setHeadMoreOpen((v) => !v),
            },
              h('svg', { className: 'sw-h1-ico', width: 16, height: 16, viewBox: '0 0 16 16', 'aria-hidden': 'true' },
                h('circle', { cx: 3.5, cy: 8, r: 1.35, fill: 'currentColor', stroke: 'none' }),
                h('circle', { cx: 8, cy: 8, r: 1.35, fill: 'currentColor', stroke: 'none' }),
                h('circle', { cx: 12.5, cy: 8, r: 1.35, fill: 'currentColor', stroke: 'none' }),
              ),
              h('span', { className: 'sw-h1-more-lbl' }, '更多'),
              revisionOpenCount > 0 ? h('span', { className: 'sw-h1-more-dot', 'aria-hidden': 'true' }) : null,
            ),
            headMoreOpen
              ? h('div', { className: 'sw-h1-more-menu', role: 'menu' },
                h('button', {
                  type: 'button',
                  role: 'menuitem',
                  className: 'sw-h1-more-item',
                  onClick: () => { setHeadMoreOpen(false); setSearchReplaceMode(true); setSearchOpen(true) },
                },
                  navIcon(['M3 6h9.2', 'M9.8 3.6L12.2 6 9.8 8.4', 'M13 10.2H3.8', 'M6.2 7.8L3.8 10.2 6.2 12.6']),
                  h('span', { className: 'sw-h1-more-item-lbl' }, '替换'),
                ),
                h('button', {
                  type: 'button',
                  role: 'menuitem',
                  className: 'sw-h1-more-item',
                  onClick: () => { setHeadMoreOpen(false); setRevisionOpen(true) },
                },
                  navIcon(['M2.5 3.5h11v7.5H6.5L3.5 13.5V11H2.5z', 'M5.5 6.5h5', 'M5.5 8.8h3.2']),
                  h('span', { className: 'sw-h1-more-item-lbl' }, '意见修订'),
                  revisionOpenCount > 0
                    ? h('span', { className: 'sw-rev-btn-badge' }, String(revisionOpenCount))
                    : null,
                ),
                h('button', {
                  type: 'button',
                  role: 'menuitem',
                  className: 'sw-h1-more-item',
                  disabled: busyAny,
                  onClick: () => { setHeadMoreOpen(false); setBatchSel({}); setBatchQ(''); setBatching(true) },
                },
                  navIcon(['M2.5 4.5h11', 'M2.5 8h11', 'M2.5 11.5h7', 'M11.5 10.5l1.5 1.5 2-2.5']),
                  h('span', { className: 'sw-h1-more-item-lbl' }, '批处理'),
                ),
                h('button', {
                  type: 'button',
                  role: 'menuitem',
                  className: 'sw-h1-more-item',
                  onClick: () => { setHeadMoreOpen(false); openVersionsModal('') },
                },
                  navIcon(['M8 3.5v4.5l3 1.8', 'M3.2 8a4.8 4.8 0 1 0 1.2-3.2', 'M3.2 2.8v2.2h2.2']),
                  h('span', { className: 'sw-h1-more-item-lbl' }, '版本管理'),
                ),
                h('button', {
                  type: 'button',
                  role: 'menuitem',
                  className: 'sw-h1-more-item',
                  onClick: () => { setHeadMoreOpen(false); setImportOpen(true) },
                },
                  navIcon(['M8 2.5v7.2', 'M5.2 7l2.8 2.8L10.8 7', 'M3 11.5v1.8h10v-1.8']),
                  h('span', { className: 'sw-h1-more-item-lbl' }, '导入方案'),
                ),
              )
              : null,
          ),
        ),
        // 出稿层：切换布局 · 深色模式 · 云同步 · 配套材料 · 合稿（窄屏固定常驻顶栏右侧，绝不被横向滚动遮挡）
        h('div', { className: 'sw-h1-out' },
          !narrow && !detailExpanded
            ? h('button', {
              type: 'button',
              className: 'sw-btn sw-h1-tool sw-h1-desktool sw-h1-swap',
              title: paneSwapped ? '当前：左目录 · 右详情（点击切换为左详情 · 右目录）' : '当前：左详情 · 右目录（点击切换为左目录 · 右详情）',
              'aria-label': paneSwapped ? '切换布局：改为左详情右目录' : '切换布局：改为左目录右详情',
              onClick: () => {
                const next = !paneSwapped
                setPaneSwapped(next)
                savePaneSwapped(next)
                props.toast(next ? '已切换为：左目录 · 右详情' : '已切换为：左详情 · 右目录')
              },
            },
              navIcon(['M2.5 5.2h11', 'M10.5 2.4l3 2.8-3 2.8', 'M13.5 10.8h-11', 'M5.5 8l-3 2.8 3 2.8']),
              h('span', { className: 'sw-h1-swap-lbl' }, '切换布局'),
            )
            : null,
          props.onChangeThemePref != null
            ? h(ThemeModePicker, {
              pref: props.themePref ?? 'auto',
              effectiveMode: props.themeMode ?? 'light',
              hostDark: props.hostDark,
              variant: 'proj-tool',
              onChange: props.onChangeThemePref,
            })
            : null,
          h('button', {
            className: 'sw-btn sw-h1-tool sw-h1-cloud',
            title: formatCloudButtonTitle({
              connected: cloudAuto.connected,
              tone: cloudToneOfAutoState(cloudAuto),
              lastSyncAt: cloudAuto.lastSyncAt ? fmtLocalFull(cloudAuto.lastSyncAt) : null,
              autoSync: cloudAuto.autoSync,
              currentAction: cloudAuto.currentAction,
              pendingCount: cloudAuto.pendingProjects.length + (cloudAuto.pendingAssets ? 1 : 0),
              conflictCount: cloudAuto.conflicts.length,
              lastError: cloudAuto.lastError,
            }),
            onClick: () => setCloudOpen(true),
          },
            h('span', { className: 'sw-h1-cloud-ic', 'aria-hidden': 'true' },
              cloudIconSvg(16, 'sw-h1-ico'),
              cloudAuto.connected ? h('span', { className: cloudDotClass(cloudToneOfAutoState(cloudAuto)) }) : null,
            ),
            h('span', { className: 'sw-h1-cloud-lbl' }, cloudAuto.syncing ? '同步中…' : '云同步'),
          ),
          h('span', { className: 'sw-h1-sep', 'aria-hidden': 'true' }),
          h('button', {
            className: 'sw-btn sw-h1-sub',
            title: '配套材料管理（独立出稿节点：导入 Word / 可视化编辑 / AI 生成块 + 一键导出 Word / PDF）',
            onClick: () => setDelivOpen(true),
          }, navIcon(['M3 3h7l3 3v7H3z', 'M10 3v3h3', 'M5.5 8.5h5', 'M5.5 10.8h3.5']), '配套材料'),
          h('button', {
            className: 'sw-btn pri sw-h1-pri',
            disabled: pending['assemble'] === true,
            title: assembling
              ? '合稿进行中…点开看进度 / 成品文件'
              : (state?.lastAssemble?.finishedAt != null
                ? (state.lastAssemble.ok === true ? '上次合稿成功：' + String(state.lastAssemble.output ?? '') : '上次合稿失败：' + String(state.lastAssemble.error ?? ''))
                : '按场景排版合成整册（需全部节点已确认）'),
            onClick: () => { if (assembling) { setAsmMode('assemble'); setAsmOpen(true) } else setAsmPreviewOpen(true) },
          }, navIcon(['M3 3.5h10v9H3z', 'M5.5 6.5h5', 'M5.5 9h5', 'M5.5 11.5h3']), assembling ? '合稿中…' : '合稿预览'),
        ),
        // 右：项目台标识（宽/窄屏均不与左侧按钮重叠；点击与「返回」按钮同走回首页守卫）
        h('div', { className: 'sw-h1-mid' },
          h('button', {
            type: 'button',
            className: 'sw-title sw-title-btn',
            onClick: handleBack,
            title: '场景：' + (state?.scenario?.name ?? '未绑定') + ' · 节点表 v' + String(state?.version ?? '?') + '\n路径：' + path + '\n点击返回首页',
          }, '方案工作台'),
        ),
      ),
      state != null && state.errors.length > 0 ? h('div', { className: 'sw-warn', style: { marginTop: '6px' } }, '校验：' + state.errors.slice(0, 3).join('；')) : null,
      // 2026-11-25（老板：合稿提醒统一到合稿弹窗里）：项目面板不再挂合稿提醒条
      state != null && state.lastRun != null && typeof state.lastRun.error === 'string' && state.lastRun.error !== ''
        ? h('div', { className: 'sw-err', style: { marginTop: '6px' } }, '上一轮：' + state.lastRun.error)
        : null,
      cloudAuto.connected && cloudAuto.conflicts.length > 0 && cloudConflictDismissSig !== conflictSignatureOf(cloudAuto.conflicts)
        ? h('div', { className: 'sw-cs-conflict-bar', role: 'status' },
          h('span', { className: 'sw-cs-conflict-bar-txt' },
            formatConflictSummary(cloudAuto.conflicts, dialogName(path)),
          ),
          h('div', { className: 'sw-cs-conflict-bar-acts' },
            h('button', {
              type: 'button',
              className: 'sw-mini',
              onClick: () => setCloudOpen(true),
            }, '打开云同步处理'),
            h('button', {
              type: 'button',
              className: 'sw-cs-conflict-bar-x',
              title: '暂时收起提醒（自动同步遇到冲突已自动跳过）',
              'aria-label': '关闭提醒',
              onClick: () => setCloudConflictDismissSig(conflictSignatureOf(cloudAuto.conflicts)),
            }, '×'),
          ),
        )
        : null,
    ),
    // v0.24.3：项目页签条从"标题上方"挪到"标题下方"（老板：放到工作台下方；标签行自带底色太抢眼）。
    props.tabsbar == null ? null : props.tabsbar,
    h('div', { className: 'sw-mid' + (paneSwapped ? ' is-swapped' : ''), ref: midRef },
      // v0.16.2：先详情（左）、再模块树/项目（右，占满剩余宽度）；窄屏详情走 .sw-main 里的抽屉
      detailEl,
      detailEl == null ? null : h('div', {
        className: 'sw-dragh',
        role: 'separator',
        'aria-orientation': 'vertical',
        title: '拖动调整详情栏宽度；双击恢复默认',
        onPointerDown: startDetailDrag,
        onMouseDown: (e: { preventDefault(): void; clientX: number; button?: number; currentTarget?: EventTarget | null }) => {
          if (typeof PointerEvent === 'undefined') startDetailDrag(e)
        },
        onDoubleClick: resetDetailWidth,
      }),
      h('div', { className: 'sw-left' },
        h('div', { className: 'sw-main' },
            h(Stats, {
              nodes: all,
              warnings: state?.warnings.length ?? 0,
              filter,
              onFilter: (k: FilterKey) => { setFilter(k); setCollapsed({}) },
              onWarn: () => { setSheetFocusWarn(true); setSheet('log') },
              onLog: () => { setSheetFocusWarn(false); setSheet('log') },
            }),
            // §⑦ 留底结论：toast 会消失，这句"下一步做什么"留在顶部（structure 时带「重生成受影响项」）
            freezeInfo == null
              ? null
              : h('div', { className: 'sw-freezebar' },
                h('span', null, (freezeInfo.version > 0 ? '清单基线 v' + String(freezeInfo.version) + '：' : '清单：') + freezeInfo.hint),
                freezeInfo.todo.length > 0
                  ? h('button', { className: 'sw-mini', disabled: pending['regen'], onClick: () => setRegen(true) }, '重生成受影响项')
                  : null,
                h('span', { className: 'sw-grow' }),
                h('button', { className: 'sw-x', title: '知道了（不再显示这条）', onClick: () => setFreezeInfo(null) }, '×'),
              ),
            // 轻提醒可选条：上下两行紧凑结构（第 1 行：图标 + 精简文案 + 右上角关闭；第 2 行：两个操作按钮并排）
            depsBarClosed || blockingIds.size === 0
              ? null
              : h('div', { className: 'sw-depsbar' },
                h('div', { className: 'sw-depsbar-top' },
                  h('svg', {
                    className: 'sw-depsbar-ico',
                    width: 15,
                    height: 15,
                    viewBox: '0 0 16 16',
                    fill: 'none',
                    stroke: 'currentColor',
                    strokeWidth: 1.6,
                    strokeLinecap: 'round',
                    strokeLinejoin: 'round',
                    'aria-hidden': true,
                  },
                    h('circle', { cx: 8, cy: 8, r: 6.5 }),
                    h('line', { x1: 8, y1: 7.2, x2: 8, y2: 11 }),
                    h('circle', { cx: 8, cy: 4.8, r: 0.7, fill: 'currentColor', stroke: 'none' }),
                  ),
                  h('span', { className: 'sw-depsbar-main' }, '有 ' + String(blockingIds.size) + ' 个节点上游已更新，可选是否重新生成'),
                  h('button', {
                    className: 'sw-depsbar-x',
                    title: '暂时收起这条提醒',
                    'aria-label': '暂时收起这条提醒',
                    onClick: () => { setDepsBarClosed(true); if (filter === 'upstream') setFilter('') },
                  }, '×'),
                ),
                h('div', { className: 'sw-depsbar-acts' },
                  h('button', {
                    className: 'sw-depsbar-btn' + (filter === 'upstream' ? ' on' : ''),
                    'aria-pressed': filter === 'upstream',
                    title: filter === 'upstream'
                      ? '当前正在只看上游内容已更新的节点，再点一次恢复全部'
                      : '只看这 ' + String(blockingIds.size) + ' 个上游内容已更新的节点，再点一次恢复全部',
                    onClick: () => { setFilter(filter === 'upstream' ? '' : 'upstream'); setCollapsed({}) },
                  }, filter === 'upstream' ? '恢复全部' : '查看'),
                  h('button', {
                    className: 'sw-depsbar-pri',
                    disabled: pending['deps'],
                    title: '退回后自动开跑',
                    onClick: () => { void regenDeps() },
                  }, '重新生成'),
                ),
              ),
            // 右侧控制条：空闲且无额外动作按钮时将轻量累计耗费收紧到第 1 行「开工」右侧，释放垂直空间；窄屏由 HScrollBar 承接横滑与渐隐引导
            h('div', { className: 'sw-workhead' },
              h(HScrollBar, { className: 'sw-workhead-hs', size: 'none', fadeBg: 'var(--sw-bg, #ffffff)' },
                h('div', { className: 'sw-toolbar' + (compactCtrl ? ' compact' : '') },
                // 第 1 行（主控行）：左主操作（空闲「开工」/ 运行中直接切换为「暂停」+「中止」，无置灰「进行中」假按钮）+ 右 [按模块 | 按依赖]
                h('div', { className: 'sw-toolbar-r1' },
                  h('div', { className: 'sw-toolbar-pri' },
                    !running
                      ? h('button', {
                        className: 'sw-mini pri' + (dispatchable === 0 && needFill === 0 ? ' sw-tb-run-idle' : ''),
                        disabled: pending['run'] || needFill > 0 || dispatchable === 0,
                        // v0.45.14：不传 count —— 服务端按写池给每波上限，driver 每波现算余量。
                        onClick: () => { void post('/run', {}) },
                        title: needFill > 0
                          ? '有 ' + String(needFill) + ' 个节点缺产物路径：先点右边「补全生成内容」'
                          : (ready.length === 0
                            ? (pausedUnits.length > 0
                              ? '没有可派工的节点：' + String(pausedUnits.length) + ' 个阻塞（失败暂停）不会被开工捡到，点右边的「节点阻塞重试」'
                              : '没有可派工的节点（都在跑/已完成/问答型）')
                            : '一路派到底：一波最多 ' + String(ready.length) + ' 个（写池并发），跑完自动接下一波，直到没有可派节点'),
                      }, pending['run'] ? '…' : '开工')
                      : null,
                    running ? h('button', {
                      className: 'sw-mini danger solid',
                      disabled: state?.pausing === true,
                      title: '暂停：这一波跑完就停，不再派新节（不打断正在跑的）；之后点「开工」继续。'
                        + '要立刻停并打断在飞的，用「中止」。',
                      onClick: () => setPauseAsk(true),
                    }, state?.pausing === true ? '暂停中…' : '暂停') : null,
                    running ? h('button', {
                      className: 'sw-mini danger solid',
                      title: '中止本轮：停派新节点，并请求打断正在跑的（与「节点出错重试」不同）',
                      onClick: () => setAborting(true),
                    }, '中止') : null,
                    pausedUnits.length === 0
                      ? null
                      : h('button', {
                        className: 'sw-mini danger solid',
                        disabled: busy || running,
                        title: running
                          ? '本轮还在跑，等结算后再重试'
                          : '把这 ' + String(pausedUnits.length) + ' 个失败暂停（阻塞）的节点放回「待生成」，抛开失败历史、新开干净对话重新生成',
                        onClick: () => setRetrying(true),
                      }, '节点阻塞重试'),
                    !running && all.some((n) => n.status === 'doing')
                      ? h('button', {
                        className: 'sw-mini',
                        disabled: busyAny,
                        title: '有节点卡在「生成中」但没人跑了：把它们放回「待生成」再开工（失败暂停的节点不归这里，用「节点阻塞重试」）',
                        onClick: () => setReclaiming(true),
                      }, '节点出错重试')
                      : null,
                    needFill > 0 ? h('button', { className: 'sw-mini', disabled: pending['fill'], title: '给缺生成内容路径/写作要求的节点补上', onClick: () => { void post('/fill', { apply: true }) } }, '补全生成内容') : null,
                    filter === '' ? null : h('span', { className: 'sw-filter-n' }, '筛出 ' + String(shownNodes.length) + ' 个'),
                  ),
                  h('div', { className: 'sw-seg', role: 'group', 'aria-label': '视图' },
                    h('button', { className: mode === 'module' ? 'on' : undefined, onClick: () => setMode('module') }, '按模块'),
                    h('button', { className: mode === 'dep' ? 'on' : undefined, onClick: () => setMode('dep'), title: '按依赖分层：第 1 层没有上游，同层互不依赖可并行开工' }, '按依赖'),
                  ),
                ),
                // 第 2 行（辅助操作行）：右对齐「展开 / 收起」「+ 添加」「删除」「匹配节点库」（累计消耗已移至列表首行右对齐节点用量列）
                h('div', { className: 'sw-toolbar-r2' },
                  h('div', { className: 'sw-toolbar-aux' },
                    (() => {
                      const foldState = computeModTreeFoldState(mods, collapsed)
                      const foldLabels = getModTreeFoldLabels(foldState, {
                        filtering: filter !== '',
                        inactiveReason: mode !== 'module' ? '仅在「按模块」视图下可用' : undefined,
                      })
                      return h('div', { className: 'sw-tb-fold-grp', role: 'group', 'aria-label': '目录逐级展开与收起' },
                        h('button', {
                          type: 'button',
                          className: 'sw-mini sw-tb-fold-btn',
                          disabled: foldLabels.expandDisabled,
                          title: foldLabels.expandTitle,
                          onClick: () => setCollapsed((cur) => stepExpandModTree(mods, cur)),
                        }, '展开'),
                        h('button', {
                          type: 'button',
                          className: 'sw-mini sw-tb-fold-btn',
                          disabled: foldLabels.collapseDisabled,
                          title: foldLabels.collapseTitle,
                          onClick: () => setCollapsed((cur) => stepCollapseModTree(mods, cur)),
                        }, '收起'),
                      )
                    })(),
                    h('button', {
                      className: 'sw-mini',
                      disabled: state == null,
                      title: '添加节点或添加章',
                      onClick: () => setAdding(true),
                    }, h(UiIcon, { name: 'plus' }), '添加'),
                    h('button', {
                      className: 'sw-mini danger sw-tb-del',
                      disabled: busy || state == null || (all.length === 0 && allModules.length === 0),
                      title: selNode != null
                        ? '从项目移除节点（当前选中 ' + selNode.id + '）或移除章'
                        : (all.length > 0 || allModules.length > 0 ? '从项目移除节点或章' : '没有可移除的节点或章'),
                      onClick: () => setRemoving(true),
                    }, h(UiIcon, { name: 'trash' }), '删除'),
                    h('button', {
                      className: 'sw-mini',
                      disabled: busy || state == null || all.length === 0 || matchLibLoading,
                      title: '按章节同名一键匹配节点库写作指令、技能与验收标准（本地直接执行，不影响已有正文与确认状态）',
                      onClick: () => {
                        setMatchLibOpen(true)
                        setMatchLibOverwrite(false)
                        setMatchLibAddPrereqs(true)
                        setMatchLibErr('')
                        setMatchLibPreview(null)
                        setMatchLibLoading(true)
                        void apiPost<{
                          ok?: boolean
                          error?: string
                          scanned?: number
                          matched?: number
                          willApply?: number
                          skippedCustom?: number
                          unmatched?: number
                          missingPrereqs?: boolean
                          prereqPreview?: {
                            willAdd: number
                            source: 'scenario' | 'default'
                            scenarioName?: string
                            titles: string[]
                          }
                          items?: Array<{
                            unitId: string
                            title: string
                            libKey: string
                            libTitle: string
                            hasCustomInstruction: boolean
                            willApply: boolean
                            skillsCount: number
                            acceptanceCount: number
                          }>
                        }>(API + '/project/match-library', { dialog: path, dryRun: true, overwriteCustom: false, addPrereqs: true }).then((b) => {
                          setMatchLibLoading(false)
                          if (b?.ok !== true) {
                            setMatchLibErr(String(b?.error ?? '扫描节点库失败'))
                            return
                          }
                          setMatchLibPreview({
                            scanned: Number(b.scanned ?? 0),
                            matched: Number(b.matched ?? 0),
                            willApply: Number(b.willApply ?? 0),
                            skippedCustom: Number(b.skippedCustom ?? 0),
                            unmatched: Number(b.unmatched ?? 0),
                            missingPrereqs: b.missingPrereqs === true,
                            prereqPreview: b.prereqPreview,
                            items: Array.isArray(b.items) ? b.items : [],
                          })
                        }).catch((e: unknown) => {
                          setMatchLibLoading(false)
                          setMatchLibErr('扫描节点库失败：' + (e instanceof Error ? e.message : String(e)))
                        })
                      },
                    }, h(UiIcon, { name: 'refresh' }), matchLibLoading ? '匹配中…' : '匹配节点库'),
                    // 布局诊断：只在 sw-debug=1 / ?swdebug=1 时出现，正常使用看不到
                    debugOn() ? h(LayoutProbe, { key: 'diag' }) : null,
                  ),
                ),
              ),
              ),
            ),
            h('div', { className: 'sw-scroll' },
              h('div', { className: 'sw-canvas' },
                // T-05：加载中 / 真空项目给明确空态 —— 不再拿 MOCK 画一套假进度
                state == null
                  ? h('div', { className: 'sw-empty' }, '正在读取…')
                  : units.length === 0
                    ? h('div', { className: 'sw-empty' },
                      h('div', { className: 'sw-empty-t' }, '这个项目还没有节点'),
                      h('div', { className: 'sw-empty-b' }, '点上面的「添加」建第一个节点；也可以先按场景模板导入节点。'))
                    : mode === 'module'
                      ? h(Tree, {
                        mods: shownMods,
                        sel,
                        onPick: pickSel,
                        collapsed,
                        headingNums: state?.headingNums?.tree,
                        titleOf: (id: string) => titleById.get(id) ?? id,
                        showDeps: hasDeps,
                        changedUpstreamMap,
                        onRename: (id: string, title: string) => editUnit(id, { title }),
                        renameReq,
                        onModContextMenu: (m: Mod, x: number, y: number) => {
                          const full = findModById(mods, m.id) ?? m
                          const parent = (state?.nodes ?? []).find((u) => u.id === m.id)?.parent ?? null
                          setCtxMenu({
                            kind: 'module',
                            id: m.id,
                            title: m.title,
                            parent,
                            x,
                            y,
                            childCount: countSubtree(full),
                            doing: hasDoingInMod(full),
                          })
                        },
                        onNodeContextMenu: (n: Node, parentId: string | null, x: number, y: number) => {
                          pickSel(n.id)
                          const parent = parentId ?? (state?.nodes ?? []).find((u) => u.id === n.id)?.parent ?? null
                          setCtxMenu({
                            kind: 'unit',
                            id: n.id,
                            title: n.title,
                            parent,
                            x,
                            y,
                            human: n.human === true,
                            doing: n.status === 'doing',
                          })
                        },
                        toggle: (id: string) => setCollapsed((c) => ({ ...c, [id]: !(c[id] === true) })),
                        onMove: (id: string, parent: string) => { void post('/unit/move', { id, parent }) },
                        onReorder: (id: string, before: string) => { void post('/unit/move', { id, before }) },
                        totalCostText: costSummaryText,
                        totalCostTitle: costTitle,
                      })
                      : h(DepView, { nodes: shownNodes, all, onPick: pickSel, headingNums: state?.headingNums?.detail, totalCostText: costSummaryText, totalCostTitle: costTitle }),
              ),
            ),
            narrow && selNode != null && (layoutMode !== 'mobile' || mobilePane === 'detail')
              ? h(Drawer, { key: path + ':' + selNode.id, n: selNode, headingNum: state?.headingNums?.detail?.[selNode.id], nodes, depsPool: all, busy: busyAny, toast: props.toast, onWatch: openOne, onOpenIm: (uid: string) => openIm('unit:' + uid), onOpenImReview: (uid: string) => openIm('review:' + uid), onSign: sign, onFreeze: (id: string) => { void freezeUnit(id) }, onGen: gen, onReject: reject, onRegen: regenBy, onComplete: complete, onEdit: editUnit, onRemoveInput: removeInput, dir: path, docFormat, externalMediaRev: mediaRevSeq, activeSearch, onReopenSearch: () => setSearchOpen(true), onClearSearch: () => setActiveSearch(null), onInlineDirtyChange: (d: boolean) => { inlineDirtyRef.current = d }, onPickFiles: (o?: { pasteHint?: boolean }) => { openPick(selNode.id, o?.pasteHint === true) }, onOpenVersions: (id: string) => openVersionsModal(id), onOpenDeliverable: (id: string) => { setDelivInitId(id); setDelivOpen(true) }, onDone: refreshAfterLocalMutation, onRevisionChanged: refreshRevisionCount, audit: audit?.units[selNode.id] ?? null, auditErr, onAuditRetry: () => { void reloadAudit() }, onBackToTree, onOpenOutline: showOutlineDrawerBtn ? openOutlineDrawer : undefined, outlineOpen, onClose: closeSel })
              : null,
        ),
      ),
      outlineOpen && showOutlineDrawerBtn
        ? h(OutlineDrawer, {
          mods,
          sel,
          collapsed,
          headingNums: state?.headingNums?.tree,
          onToggle: (id: string) => setCollapsed((c) => ({ ...c, [id]: !(c[id] === true) })),
          onStepExpand: () => setCollapsed((cur) => stepExpandModTree(mods, cur)),
          onStepCollapse: () => setCollapsed((cur) => stepCollapseModTree(mods, cur)),
          onPick: pickSel,
          onClose: () => setOutlineOpen(false),
        })
        : null,
    ),
    // Prompt 247 / Prompt 252：存量项目一键按同名补匹配节点库 + 无损补齐前置环节确认弹层
    matchLibOpen
      ? (() => {
        const willApplyCount = matchLibPreview?.willApply ?? 0
        const willAddPrereqs = matchLibPreview?.missingPrereqs === true && matchLibAddPrereqs && (matchLibPreview?.prereqPreview?.willAdd ?? 0) > 0
        const canConfirm = !matchLibLoading && !matchLibApplying && (willApplyCount > 0 || willAddPrereqs)
        const confirmLabel = matchLibApplying
          ? '写入中…'
          : (willApplyCount > 0 && willAddPrereqs
            ? '确认补齐（含前置环节）'
            : (willApplyCount === 0 && willAddPrereqs
              ? '确认补齐前置环节'
              : '确认补齐（' + String(willApplyCount) + ' 个节点）'))
        return h(Sheet, {
          key: 'match-lib',
          title: '匹配节点库',
          sub: '按章节同名补齐写作指令、技能与验收标准',
          wide: true,
          onClose: () => { if (!matchLibApplying) setMatchLibOpen(false) },
          footer: h('div', { className: 'sw-sheet-f' },
            h('span', { className: 'sw-footl' }, '本地匹配，不影响已有正文与确认状态'),
            h('button', {
              type: 'button',
              className: 'sw-btn',
              disabled: matchLibApplying,
              onClick: () => setMatchLibOpen(false),
            }, '取消'),
            h('button', {
              type: 'button',
              className: 'sw-btn pri',
              disabled: !canConfirm,
              onClick: () => {
                if (matchLibApplying) return
                setMatchLibApplying(true)
                setMatchLibErr('')
                void apiPost<{ ok?: boolean; error?: string; applied?: number; skippedCustom?: number; prereqsAdded?: number }>(
                  API + '/project/match-library',
                  { dialog: path, dryRun: false, overwriteCustom: matchLibOverwrite, addPrereqs: matchLibAddPrereqs },
                ).then((b) => {
                  setMatchLibApplying(false)
                  if (b?.ok !== true) {
                    setMatchLibErr(String(b?.error ?? '写入节点库指令失败'))
                    return
                  }
                  const applied = Number(b.applied ?? 0)
                  const prereqsAdded = Number(b.prereqsAdded ?? 0)
                  setMatchLibOpen(false)
                  if (applied > 0 && prereqsAdded > 0) {
                    props.toast(`已为 ${applied} 个节点补齐节点库指令，并补齐前置环节 ${prereqsAdded} 项`)
                  } else if (prereqsAdded > 0) {
                    props.toast(`已为当前项目补齐前置环节 ${prereqsAdded} 项（不进正文合稿）`)
                  } else {
                    props.toast('已为 ' + String(applied) + ' 个节点补齐同名节点库写作指令与验收标准')
                  }
                  void refreshAfterLocalMutation()
                }).catch((e: unknown) => {
                  setMatchLibApplying(false)
                  setMatchLibErr('写入节点库指令失败：' + (e instanceof Error ? e.message : String(e)))
                })
              },
            }, confirmLabel),
          ),
        },
        h('div', { className: 'sw-form' },
          matchLibLoading
            ? h('div', { className: 'sw-pi-stats' }, '正在本地扫描项目章节与全局节点库…')
            : matchLibPreview != null
              ? [
                h('div', { key: 'sum', className: 'sw-pi-stats' },
                  '共扫描正文节点 ' + String(matchLibPreview.scanned) + ' 个 · '
                  + '命中同名节点库 ' + String(matchLibPreview.matched) + ' 个 · '
                  + '本次将补齐 ' + String(matchLibPreview.willApply) + ' 个'
                  + (matchLibPreview.skippedCustom > 0 ? ' · 跳过自定义指令 ' + String(matchLibPreview.skippedCustom) + ' 个' : ''),
                ),
                matchLibPreview.missingPrereqs === true && (matchLibPreview.prereqPreview?.willAdd ?? 0) > 0
                  ? h('label', { key: 'prereq', className: 'sw-pi-lib', style: { fontSize: '12.5px' } },
                    h('input', {
                      type: 'checkbox',
                      checked: matchLibAddPrereqs,
                      disabled: matchLibApplying,
                      onChange: (e: { target: { checked: boolean } }) => setMatchLibAddPrereqs(e.target.checked),
                    }),
                    '同时补齐前置环节（将新增 ' + String(matchLibPreview.prereqPreview?.willAdd ?? 0) + ' 项：'
                    + ((matchLibPreview.prereqPreview?.titles ?? []).join('、') || '项目关键信息确认')
                    + '，不进正文合稿）',
                  )
                  : null,
                matchLibPreview.skippedCustom > 0 || matchLibOverwrite
                  ? h('label', { key: 'ov', className: 'sw-pi-lib', style: { fontSize: '12.5px' } },
                    h('input', {
                      type: 'checkbox',
                      checked: matchLibOverwrite,
                      disabled: matchLibApplying,
                      onChange: (e: { target: { checked: boolean } }) => {
                        const nextOv = e.target.checked
                        setMatchLibOverwrite(nextOv)
                        setMatchLibLoading(true)
                        setMatchLibErr('')
                        void apiPost<{
                          ok?: boolean
                          error?: string
                          scanned?: number
                          matched?: number
                          willApply?: number
                          skippedCustom?: number
                          unmatched?: number
                          missingPrereqs?: boolean
                          prereqPreview?: {
                            willAdd: number
                            source: 'scenario' | 'default'
                            scenarioName?: string
                            titles: string[]
                          }
                          items?: Array<{
                            unitId: string
                            title: string
                            libKey: string
                            libTitle: string
                            hasCustomInstruction: boolean
                            willApply: boolean
                            skillsCount: number
                            acceptanceCount: number
                          }>
                        }>(API + '/project/match-library', { dialog: path, dryRun: true, overwriteCustom: nextOv, addPrereqs: matchLibAddPrereqs }).then((b) => {
                          setMatchLibLoading(false)
                          if (b?.ok !== true) {
                            setMatchLibErr(String(b?.error ?? '重新扫描失败'))
                            return
                          }
                          setMatchLibPreview({
                            scanned: Number(b.scanned ?? 0),
                            matched: Number(b.matched ?? 0),
                            willApply: Number(b.willApply ?? 0),
                            skippedCustom: Number(b.skippedCustom ?? 0),
                            unmatched: Number(b.unmatched ?? 0),
                            missingPrereqs: b.missingPrereqs === true,
                            prereqPreview: b.prereqPreview,
                            items: Array.isArray(b.items) ? b.items : [],
                          })
                        }).catch((e: unknown) => {
                          setMatchLibLoading(false)
                          setMatchLibErr('重新扫描失败：' + (e instanceof Error ? e.message : String(e)))
                        })
                      },
                    }),
                    '同时覆盖已有手工定制写作指令的节点',
                  )
                  : null,
                matchLibPreview.items.length === 0
                  ? h('div', { key: 'empty', className: 'sw-hint' },
                    willAddPrereqs
                      ? '当前项目中未找到与节点库同名的正文章节，但可直接点击下方按钮无损补齐缺失的前置环节。'
                      : '当前项目中未找到与节点库同名的正文章节，无需修改。',
                  )
                  : h('div', { key: 'list', className: 'sw-ml-list' },
                    ...matchLibPreview.items.map((it) => h('div', { key: it.unitId, className: 'sw-ml-row' + (it.willApply ? '' : ' skip') },
                      h('span', { className: 'sw-pi-pill' }, it.unitId),
                      h('span', { className: 'sw-ml-title', title: it.title }, it.title),
                      h('span', { className: 'sw-ml-key', title: it.libKey }, '→ ' + it.libKey),
                      it.willApply
                        ? h('span', { className: 'sw-pi-tag ok' },
                          '将补齐'
                          + (it.skillsCount > 0 ? ' · ' + String(it.skillsCount) + '技能' : '')
                          + (it.acceptanceCount > 0 ? ' · ' + String(it.acceptanceCount) + '验收' : ''),
                        )
                        : h('span', { className: 'sw-pi-tag blank', title: '该节点已有手工定制指令，默认保留' }, '已有自定义·跳过'),
                    )),
                  ),
              ]
              : null,
          matchLibErr === '' ? null : h('div', { className: 'sw-create-err', role: 'alert' }, matchLibErr),
        ),
        )
      })()
      : null,
    // v0.24.8 批处理：批量确认「待确认」 / 批量重生成「依赖发生变化」
    batching
      ? (() => {
        const signIds = units.filter((u) => u.status !== 'doing' && u.status !== 'canceled' && (u.confirmed !== true || (u.reconfirm != null && u.reconfirm !== 'none'))).map((u) => u.id)
        // ② 依赖发生变化：用外层 `affectedIds`（v0.33.3 起 = depsActionOf.changed，排除"上游至今仍没版本"）
        const blockingList = [...blockingIds]
        const blockingN = blockingList.length
        const recordedN = affectedIds.length - blockingN
        /**
         * ③ v0.48.0：可重新生成的节 = 已生成的正文 / 脚本段（含已确认的）。
         * 人工 / 表单节点不进这个名单（打回接口对它们只会置 blocked，救不回来）；图类节点已下线。
         */
        const regenCand = all.filter((n) => n.status === 'done'
          && (nodeKindOf(n) === 'text' || nodeKindOf(n) === 'script'))
        const q = batchQ.trim().toLowerCase()
        const hit = (n: Node): boolean => q === '' || (n.id + ' ' + n.title).toLowerCase().includes(q)
        const candIds = new Set(regenCand.map((n) => n.id))
        const visible = regenCand.filter(hit)
        const pickedIds = regenCand.filter((n) => batchSel[n.id] === true).map((n) => n.id)
        const allPicked = visible.length > 0 && visible.every((n) => batchSel[n.id] === true)
        /** 一行一个节：勾选框 + 标题 + 当前状态（已确认的会写"会撤回确认"） */
        const row = (n: Node): unknown => h('label', {
          key: 'br-' + n.id, className: 'sw-batch-row',
          title: n.title + ' · ' + (n.stageText ?? STAGE_TEXT[n.stage]) + (n.confirmed === true ? ' · 会撤回确认' : ''),
        },
          h('input', {
            type: 'checkbox', checked: batchSel[n.id] === true, disabled: pending['regenAny'],
            onChange: () => setBatchSel((s) => ({ ...s, [n.id]: !(s[n.id] === true) })),
          }),
          h('span', { className: 'sw-batch-t' }, n.title),
          h('span', { className: 'sw-batch-s' }, n.stageText ?? STAGE_TEXT[n.stage]),
        )
        /** 按模块树渲染（老板要「按章节树勾选」）：空组不出，节点按筛选命中 */
        const walk = (ms: Mod[], depth: number): unknown[] => {
          const out: unknown[] = []
          for (const m of ms) {
            const kids = m.nodes.filter((x) => candIds.has(x.id) && hit(x))
            const sub = walk(m.children, depth + 1)
            if (kids.length === 0 && sub.length === 0) continue
            out.push(h('div', {
              key: 'bm-' + m.id, className: 'sw-batch-mod',
              style: { paddingLeft: String(depth * 12) + 'px' },
            }, m.title))
            for (const x of kids) out.push(row(x))
            out.push(...sub)
          }
          return out
        }
        const tree = walk(mods, 0)
        return h(Sheet, {
          key: 'batch',
          title: '批处理',
          subMeta: [
            h('span', { key: 'sign', className: 'sw-badge' + (signIds.length > 0 ? ' sw-badge-warn' : '') }, '待确认 ' + String(signIds.length)),
            h('span', { key: 'aff', className: 'sw-badge' + (affectedIds.length > 0 ? ' sw-badge-warn' : '') }, '依赖变化 ' + String(affectedIds.length)),
            h('span', { key: 'regen', className: 'sw-badge' }, '可重做 ' + String(regenCand.length)),
          ],
          headAction: h(InfoHelpButton, {
            title: '批处理说明',
            items: [
              { label: '批量确认', value: '一次性标记所有未确认节点（含未生成章节）为已确认' },
              { label: '依赖发生变化', value: '上游版本变化不挡合稿，可按需重跑（会消耗额度），退回后自动开跑无需再点「开工」' },
              { label: '重新生成已生成的节', value: '撤回确认并退回待重生成后自动开跑，旧版均完整保留在「版本记录」中' },
            ],
          }),
          onClose: () => setBatching(false),
          footer: h('div', { className: 'sw-sheet-f' },
            h('span', { className: 'sw-footl' },
              pickedIds.length > 0
                ? '已选 ' + String(pickedIds.length) + ' 个节点，旧版将保留在版本记录中'
                : '勾选需要重做的节后即可执行',
            ),
            h('button', { type: 'button', className: 'sw-btn', onClick: () => setBatching(false) }, '关闭'),
            h('button', {
              type: 'button',
              className: 'sw-btn danger',
              disabled: pending['regenAny'] || pickedIds.length === 0,
              title: pickedIds.length === 0 ? '先勾选要重做的节' : '撤回确认并退回重生成这些节（会自动开跑；旧版留在版本记录里）',
              onClick: () => { void doBatchRegenPicked(pickedIds) },
            },
              h(UiIcon, { name: 'refresh' }),
              pending['regenAny'] ? '提交中…' : '撤回确认并重新生成 (' + String(pickedIds.length) + ')',
            ),
          ),
        },
          h('div', { className: 'sw-batch' },
            h('div', { className: 'sw-batch-quick' },
              h('div', { className: 'sw-batch-quick-l' },
                h('span', { className: 'sw-batch-quick-t' }, '批量确认「待确认」'),
                h('span', { className: 'sw-badge' + (signIds.length > 0 ? ' sw-badge-warn' : '') }, String(signIds.length) + ' 个'),
              ),
              h('div', { className: 'sw-batch-quick-r' },
                h('button', {
                  type: 'button',
                  className: 'sw-btn pri',
                  disabled: pending['sign'] || signIds.length === 0,
                  onClick: () => { void doBatchSign(signIds) },
                }, h(UiIcon, { name: 'check' }), '全部确认 (' + String(signIds.length) + ')'),
              ),
            ),
            h('div', { className: 'sw-batch-quick' },
              h('div', { className: 'sw-batch-quick-l' },
                h('span', { className: 'sw-batch-quick-t' }, '重新生成「依赖发生变化」'),
                h('span', { className: 'sw-badge' + (blockingN > 0 ? ' sw-badge-warn' : '') }, '上游更新 ' + String(blockingN)),
                h('span', { className: 'sw-badge' }, '仅记录 ' + String(recordedN)),
              ),
              h('div', { className: 'sw-batch-quick-r' },
                blockingN > 0 && recordedN > 0
                  ? [
                    h('button', {
                      key: 'blk',
                      type: 'button',
                      className: 'sw-btn',
                      disabled: pending['reject'] || blockingN === 0,
                      title: '只重跑真正受上游内容更新影响的节点',
                      onClick: () => { void doBatchRegen(blockingList) },
                    }, h(UiIcon, { name: 'refresh' }), '仅重跑上游更新 (' + String(blockingN) + ')'),
                    h('button', {
                      key: 'all',
                      type: 'button',
                      className: 'sw-btn danger',
                      disabled: pending['reject'] || affectedIds.length === 0,
                      onClick: () => { void doBatchRegen(affectedIds) },
                    }, h(UiIcon, { name: 'refresh' }), '全部重跑 (' + String(affectedIds.length) + ')'),
                  ]
                  : h('button', {
                    type: 'button',
                    className: 'sw-btn danger',
                    disabled: pending['reject'] || affectedIds.length === 0,
                    onClick: () => { void doBatchRegen(affectedIds) },
                  }, h(UiIcon, { name: 'refresh' }), '退回并重跑 (' + String(affectedIds.length) + ')'),
              ),
            ),
            h('div', { className: 'sw-block sw-batch-main' },
              h('div', { className: 'sw-block-h' }, '重新生成已生成的节'),
              h('div', { className: 'sw-block-b sw-batch-sec' },
                h('div', { className: 'sw-batch-tools' },
                  h('input', {
                    className: 'sw-input sw-batch-q', value: batchQ, placeholder: '按标题 / 编号筛选',
                    onInput: (e: { target: { value: string } }) => setBatchQ(e.target.value),
                  }),
                  h('button', {
                    type: 'button',
                    className: 'sw-btn',
                    disabled: pending['regenAny'] || visible.length === 0,
                    title: '勾选当前筛选出来的 ' + String(visible.length) + ' 个',
                    onClick: () => setBatchSel((s) => { const next = { ...s }; for (const x of visible) next[x.id] = true; return next }),
                  }, h(UiIcon, { name: 'check' }), allPicked ? '当前已全选' : '全选当前 (' + String(visible.length) + ')'),
                  h('button', {
                    type: 'button',
                    className: 'sw-btn',
                    disabled: pending['regenAny'] || pickedIds.length === 0,
                    onClick: () => setBatchSel({}),
                  }, h(UiIcon, { name: 'close' }), '清空'),
                  h('span', { className: 'sw-batch-cnt' }, '已选 ' + String(pickedIds.length) + ' / ' + String(visible.length)),
                ),
                h('div', { className: 'sw-batch-list' },
                  tree.length === 0
                    ? h('div', { className: 'sw-hint', key: 'none' }, regenCand.length === 0 ? '没有已生成的节可重生成。' : '没有匹配的节。')
                    : tree),
              ),
            ),
          ),
        )
      })()
      : null,
    sheet === 'none'
      ? null
      : h(Sheet, { title: '运行日志', wide: true, onClose: () => { setSheet('none'); setSheetFocusWarn(false) } },
        // 节页签要按项目的模块树分组：/log 的 UnitLog 没有 parent，父子链只能从 /state 的 nodes 拿
        // v0.17.5：focusWarn 进 key —— 从「警告」数点进来会重新挂载，高亮动画每次都从零开始
        h(LogSheet, {
          key: path + (sheetFocusWarn ? ':warn' : ''),
          dir: path,
          warnings: state?.warnings ?? [],
          nodes: state?.nodes ?? [],
          focusWarn: sheetFocusWarn,
          audit: audit?.units ?? {},
          onSelectNode: (id: string) => {
            pickSel(id)
            setSheet('none')
            setSheetFocusWarn(false)
          },
        }),
      ),
    ctxMenu == null
      ? null
      : (() => {
        const pos = clampCtxMenuPos(ctxMenu.x, ctxMenu.y)
        const closeCtx = (): void => setCtxMenu(null)
        return h('div', {
          key: 'ctxmenu',
          ref: ctxMenuRef,
          className: 'sw-ctxmenu',
          role: 'menu',
          style: { left: String(pos.left) + 'px', top: String(pos.top) + 'px' },
          onContextMenu: (e: { preventDefault(): void; stopPropagation(): void }) => { e.preventDefault(); e.stopPropagation() },
        },
          ctxMenu.kind === 'module'
            ? [
              h('button', {
                key: 'add-unit',
                type: 'button',
                role: 'menuitem',
                className: 'sw-ctxitem',
                onClick: () => {
                  const modId = ctxMenu.id
                  closeCtx()
                  setAddInit({ kind: 'unit', parent: modId })
                  setAdding(true)
                },
              }, '在此章下添加节点'),
              h('button', {
                key: 'add-mod',
                type: 'button',
                role: 'menuitem',
                className: 'sw-ctxitem',
                onClick: () => {
                  const modId = ctxMenu.id
                  closeCtx()
                  setAddInit({ kind: 'module', parent: modId })
                  setAdding(true)
                },
              }, '在此章下添加子章'),
              h('button', {
                key: 'rename',
                type: 'button',
                role: 'menuitem',
                className: 'sw-ctxitem',
                onClick: () => {
                  const modId = ctxMenu.id
                  closeCtx()
                  setRenameReq((r) => ({ kind: 'module', id: modId, tick: (r?.tick ?? 0) + 1 }))
                },
              }, '重命名'),
              h('div', { key: 'sep', className: 'sw-ctxsep', role: 'separator' }),
              h('button', {
                key: 'rm',
                type: 'button',
                role: 'menuitem',
                className: 'sw-ctxitem danger',
                disabled: ctxMenu.doing === true,
                onClick: () => {
                  const target = ctxMenu
                  closeCtx()
                  if (target.doing === true) {
                    props.toast('该章下有正在生成中的节点，请先中止或等待完成后再删除')
                    return
                  }
                  if ((target.childCount ?? 0) === 0) {
                    void removeEmptyMod(target.id, target.title)
                    return
                  }
                  setRemoveInit({ kind: 'module', modId: target.id })
                  setRemoving(true)
                },
              }, ctxMenu.doing === true ? '删除此章（有节点生成中）' : '删除此章'),
            ]
            : [
              h('button', {
                key: 'rename',
                type: 'button',
                role: 'menuitem',
                className: 'sw-ctxitem',
                onClick: () => {
                  const unitId = ctxMenu.id
                  closeCtx()
                  setRenameReq((r) => ({ kind: 'unit', id: unitId, tick: (r?.tick ?? 0) + 1 }))
                },
              }, '重命名'),
              ctxMenu.parent != null && ctxMenu.parent !== ''
                ? h('button', {
                  key: 'add-sibling',
                  type: 'button',
                  role: 'menuitem',
                  className: 'sw-ctxitem',
                  onClick: () => {
                    const p = ctxMenu.parent!
                    closeCtx()
                    setAddInit({ kind: 'unit', parent: p })
                    setAdding(true)
                  },
                }, '在同章下添加节点')
                : null,
              h('div', { key: 'sep', className: 'sw-ctxsep', role: 'separator' }),
              h('button', {
                key: 'rm',
                type: 'button',
                role: 'menuitem',
                className: 'sw-ctxitem danger',
                disabled: ctxMenu.doing === true,
                onClick: () => {
                  const target = ctxMenu
                  closeCtx()
                  if (target.doing === true) return
                  setRemoveInit({ kind: 'unit', unitId: target.id })
                  setRemoving(true)
                },
              }, ctxMenu.doing === true ? '删除此节点（生成中不可删）' : '删除此节点'),
            ],
        )
      })(),
    adding
      ? h(AddUnitModal, {
        key: 'add',
        dir: path,
        modules: allModules,
        units: (state?.nodes ?? []).map((n) => ({ id: n.id, parent: n.parent, type: n.type })),
        initialKind: addInit?.kind,
        initialParent: addInit?.parent,
        onDone: refresh,
        onClose: () => { setAdding(false); setAddInit(null) },
        toast: props.toast,
      })
      : null,
    picking == null
      ? null
      : h(PickFilesModal, {
        key: 'pick',
        dir: path,
        unit: pickUnit ?? picking,
        pasteHint: picking.pasteHint === true,
        onDone: refresh,
        onClose: () => setPicking(null),
        toast: props.toast,
      }),
    removing
      ? h(RemoveModal, {
        key: 'rm',
        dir: path,
        selectedUnit: selNode != null ? { id: selNode.id, title: selNode.title } : null,
        deletableUnits: all.map((n) => ({ id: n.id, title: n.title })),
        modules: allModules,
        nodes: state?.nodes ?? [],
        units: state?.units ?? [],
        headingNums: state?.headingNums?.detail,
        initialKind: removeInit?.kind,
        initialUnitId: removeInit?.unitId,
        initialModId: removeInit?.modId,
        onDone: refresh,
        onClose: () => { setRemoving(false); setRemoveInit(null) },
        toast: props.toast,
      })
      : null,
    reclaiming
      ? h(ReclaimModal, {
        key: 'rc',
        dir: path,
        running,
        blockedCount: pausedUnits.length,
        onRetryBlocked: () => { setReclaiming(false); setRetrying(true) },
        onDone: refresh,
        onClose: () => setReclaiming(false),
        toast: props.toast,
      })
      : null,
    // R10：重试阻塞（失败暂停）—— 批量清 paused 再派工，回收/开工都不处理这一档
    retrying
      ? h(RetryBlockedModal, {
        key: 'rt',
        dir: path,
        blocked: pausedUnits.map((n) => ({ id: n.id, title: n.title, reason: n.reject ?? '' })),
        onDone: refresh,
        onClose: () => setRetrying(false),
        toast: props.toast,
      })
      : null,
    // 库维护（已冻结）：这个项目的节点表 ↔ 节点库对齐。
    // R13：入口挪到首页项目行的「库维护」，项目顶栏不再常驻；逐节对比/重置在节点内容区。
    libOpen
      ? h(Sheet, {
        key: 'libmgr',
        title: '库维护（已冻结）',
        sub: '这个项目的节点表与节点库对齐（同步与版本入口）',
        onClose: () => setLibOpen(false),
      },
        h('div', { className: 'sw-form' },
          h('div', { className: 'sw-field' },
            h('button', {
              className: 'sw-btn pri',
              disabled: pending['preset'] || state == null,
              title: '按项目绑定的节点库同步节点表：新增缺失、更新结构、把多出来的标为已取消（不动已产出内容与确认状态）',
              onClick: () => { setLibOpen(false); void planPresetRefresh() },
            }, '采纳库变更（已冻结）'),
          ),
          h('div', { className: 'sw-field' },
            h('button', {
              className: 'sw-btn',
              disabled: state == null,
              title: '看全项目：哪些节点有项目覆盖、哪些节点的库内容变了；可批量按节点库重置',
              onClick: () => { setLibOpen(false); setContentLink(true) },
            }, '本项目节点变更总览'),
          ),
          h('div', { className: 'sw-hint' },
            '「采纳库变更」只改节点表结构/开关，不动已产出内容；「本项目节点变更总览」看哪些节被本项目改过、哪些节的库内容更新了。',
            '逐节的「对比节点库 / 按节点库重置」在节点内容区里（点节点即见），这里不再重复放。'),
        ),
      )
      : null,
    // B2「节点库变更总览」：全板总览 + 批量按节点库重置（弹层自己拉 /content/status，不占 /state）
    contentLink
      ? h(ContentLinkSheet, {
        key: 'contentlink',
        dir: path,
        onClose: () => setContentLink(false),
        toast: props.toast,
      })
      : null,
    // §⑥/§⑦「重生成受影响项」：先列清单 + 说清会发生什么，再点确认（不做静默全量重跑）
    regen && freezeInfo != null
      ? h(Sheet, {
        key: 'regen',
        title: '重生成受影响项',
        sub: String(freezeInfo.ids.length) + ' 个受影响',
        onClose: () => setRegen(false),
        footer: h('div', { className: 'sw-sheet-f' },
          h('span', { className: 'sw-footl' },
            freezeInfo.todo.length === 0
              ? '没有可直接批量重新生成的节点：人工/表单节点点下面一行，逐项处理'
              : '批量重新生成用现有「打回」接口（理由写：清单口径变更）；点任一行可跳到该节点'),
          h('span', { className: 'sw-grow' }),
          h('button', { className: 'sw-btn', disabled: pending['regen'], onClick: () => setRegen(false) }, '取消'),
          h('button', {
            className: 'sw-btn pri',
            disabled: pending['regen'] || freezeInfo.todo.length === 0,
            title: freezeInfo.todo.length === 0
              ? '没有可批量重新生成的节点（人工/表单节点需逐项点）'
              : '把 ' + String(freezeInfo.todo.length) + ' 个节点重新生成「待生成/重新生成」，下一轮派工挑中',
            onClick: () => { void regenAffected() },
          }, pending['regen'] ? '重新生成中…' : '重新生成 ' + String(freezeInfo.todo.length) + ' 个待重生成'),
        ),
      },
        h('div', { className: 'sw-form2' },
          h('div', { className: 'sw-form-hint' },
            '变更类型 structure：按新基线重跑的节点先重新生成「待生成」（下一轮派工挑中）；确认口径不受影响的可以不动。'),
          h('div', { className: 'sw-sect-h' }, '将重新生成 ' + String(freezeInfo.todo.length) + ' 个'),
          freezeInfo.todo.length === 0
            ? h('div', { className: 'sw-hint' }, '没有普通节点实例可批量重新生成。')
            : h('div', { className: 'sw-regen' }, ...freezeInfo.todo.map((id) => regenRow(id))),
          freezeInfo.retreated === 0 ? null : h('div', { className: 'sw-sect-h' }, '已重新生成待生成 ' + String(freezeInfo.retreated) + ' 个（跳过）'),
          freezeInfo.skipIds.length === 0
            ? null
            : h('div', { className: 'sw-sect-h' }, '需逐项点 ' + String(freezeInfo.skipIds.length) + ' 个（人工/表单节点，批量重新生成会把它们置阻塞）'),
          freezeInfo.skipIds.length === 0
            ? null
            : h('div', { className: 'sw-regen' }, ...freezeInfo.skipIds.map((id) => regenRow(id))),
        ),
      )
      : null,
    // 「采纳库变更（已冻结）」= 按 lock 逐项升级（D 批）：四组差异 + 点名采纳，不再整包覆盖
    presetSheet,
    moving == null
      ? null
      : h(MoveUnitModal, {
        key: 'mv',
        dir: path,
        unit: { id: moving, title: all.find((x) => x.id === moving)?.title ?? '' },
        modules: moduleOptions,
        onDone: refresh,
        onClose: () => setMoving(null),
        toast: props.toast,
      }),
    aborting
      ? h(AbortModal, {
        key: 'ab',
        dir: path,
        inFlight: units.filter((u) => u.status === 'doing').map((u) => u.id),
        onDone: refresh,
        onClose: () => setAborting(false),
        toast: props.toast,
      })
      : null,
    transferOpen
      ? h(TransferModal, {
        key: 'transfer-proj',
        projectDir: path,
        projectName: props.name,
        defaultTab: 'project',
        onClose: () => setTransferOpen(false),
        toast: props.toast,
      })
      : null,
    cloudOpen
      ? h(CloudSyncModal, {
        key: 'cloudsync-proj',
        currentProjectDir: path,
        currentProjectName: props.name,
        onClose: () => {
          setCloudOpen(false)
          void pollCloudAutoState()
        },
        toast: props.toast,
        onStatusChange: () => { void pollCloudAutoState() },
        onAutoSyncChange: () => { void pollCloudAutoState() },
        onSynced: (info) => {
          void pollCloudAutoState()
          if (info.action === 'pull') void refresh()
        },
      })
      : null,
    delivOpen
      ? h(DeliverableModal, {
        key: 'deliverables',
        dir: path,
        initialId: delivInitId,
        toast: props.toast,
        onClose: () => { setDelivOpen(false); setDelivInitId('') },
        onJumpToNode: (id: string) => { setDelivOpen(false); setDelivInitId(''); setSel(id) },
        onBoardChanged: () => { void refreshAfterLocalMutation() },
      })
      : null,
    asmPreviewOpen
      ? h(AssemblePreviewModal, {
        key: 'asm-preview',
        dir: path,
        toast: props.toast,
        externalRev: mediaRevSeq,
        jumpTarget: asmPreviewJumpTarget,
        suspended: asmOpen,
        onOpenFiles: () => { setAsmDefaultTrackChanges(false); setAsmMode('history'); setAsmOpen(true) },
        onProceedAssemble: (opts) => { setAsmDefaultTrackChanges(opts?.trackChanges === true); setAsmMode('assemble'); setAsmOpen(true) },
        onJumpToNode: (nodeId: string) => {
          focusUnitInTree(nodeId)
          setAsmPreviewOpen(false)
        },
        onRefresh: () => { void refreshAfterLocalMutation(); refreshRevisionCount() },
        onRevisionChanged: refreshRevisionCount,
        onDraftsChange: setAsmPreviewDrafts,
        onClose: () => { setAsmPreviewOpen(false); setAsmPreviewDrafts({}); setAsmPreviewJumpTarget(null) },
        renderTableModal: (opts) => h(MdTableModal, opts),
      })
      : null,
    asmOpen
      ? h(AssembleSheet, {
        key: 'asm',
        dir: path,
        asm: state?.lastAssemble ?? null,
        assembling,
        busy: pending['assemble'] === true,
        overPreview: asmPreviewOpen,
        mode: asmMode,
        defaultTrackChanges: asmDefaultTrackChanges,
        previewDrafts: asmPreviewOpen ? asmPreviewDrafts : undefined,
        units,
        nodes: state?.nodes,
        headingNums: state?.headingNums?.detail,
        retryErr: asmReqErr,
        onClearRetryErr: () => setAsmReqErr(''),
        onRefresh: refresh,
        onJumpToNode: (nodeId: string) => {
          if (asmPreviewOpen) {
            setAsmOpen(false)
            setAsmReqErr('')
            setAsmPreviewJumpTarget((prev) => ({ nodeId, seq: (prev?.seq ?? 0) + 1 }))
            return
          }
          focusUnitInTree(nodeId)
          setAsmOpen(false)
          setAsmReqErr('')
        },
        onClose: () => { setAsmOpen(false); setAsmReqErr('') },
        onRetry: (opts) => {
          void post('/assemble', {
            withPdf: opts.withPdf,
            ...(opts.refreshToc === true ? { refreshToc: true } : {}),
            ...(opts.formatId ? { formatId: opts.formatId } : {}),
            ...(opts.trackChanges === true ? { trackChanges: true, baseline: opts.baseline ?? 'last_merge' } : {}),
          })
        },
        toast: props.toast,
      })
      : null,
    pauseAsk
      ? h(PauseModal, {
        key: 'pause',
        dir: path,
        inFlight: units.filter((u) => u.status === 'doing').map((u) => u.id),
        onDone: refresh,
        onClose: () => setPauseAsk(false),
        toast: props.toast,
      })
      : null,
    pendingSwitchSel != null
      ? h('div', {
        key: 'inline-switch-guard',
        className: 'sw-vnote-mask',
        onClick: (e: { target: unknown; currentTarget: unknown; stopPropagation?: () => void }) => {
          e.stopPropagation?.()
          if (e.target === e.currentTarget) setPendingSwitchSel(null)
        },
      },
        h('div', {
          className: 'sw-vnote-box',
          role: 'dialog',
          'aria-modal': 'true',
          'aria-label': '未保存的就地编辑改动',
          onClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
        },
          h('div', { className: 'sw-vnote-hd' },
            h('div', { className: 'sw-vnote-hd-main' },
              h('div', { className: 'sw-vnote-title' }, '当前节点有未保存改动'),
              h('div', { className: 'sw-vnote-sub' }, pendingSwitchSel.kind === 'back'
                ? '返回首页将丢弃当前就地编辑的未保存修改，请选择继续编辑或放弃修改。'
                : '切换节点将丢弃当前就地编辑的未保存修改，请选择继续编辑或放弃修改。'),
            ),
            h('button', { type: 'button', className: 'sw-x', title: '继续编辑', onClick: () => setPendingSwitchSel(null) }, '×'),
          ),
          h('div', { className: 'sw-vnote-ft' },
            h('button', {
              type: 'button',
              className: 'sw-btn',
              onClick: () => {
                const pending = pendingSwitchSel
                inlineDirtyRef.current = false
                setPendingSwitchSel(null)
                if (pending.kind === 'back') {
                  props.onBack()
                  return
                }
                closedRef.current = false
                setSel(pending.id)
                if (pending.id != null) writeSel(SEL_KEY + path, pending.id)
              },
            }, '放弃修改'),
            h('span', { className: 'sw-grow' }),
            h('button', {
              type: 'button',
              className: 'sw-btn pri',
              onClick: () => setPendingSwitchSel(null),
            }, '继续编辑'),
          ),
        ),
      )
      : null,
    searchOpen
      ? h(ProjectSearchModal, {
        key: 'search-modal-' + path,
        dir: path,
        query: searchQuery,
        caseSensitive: searchCase,
        contentOnly: searchContentOnly,
        includeSvg: searchIncludeSvg,
        replaceMode: searchReplaceMode,
        focusTrigger: searchFocusTrigger,
        result: searchRes,
        busy: searchBusy,
        err: searchErr,
        nodeById,
        headingNums: state?.headingNums?.detail,
        onQueryChange: setSearchQuery,
        onCaseChange: setSearchCase,
        onContentOnlyChange: setSearchContentOnly,
        onIncludeSvgChange: setSearchIncludeSvg,
        onReplaceModeChange: setSearchReplaceMode,
        onResult: (r, e, b) => { setSearchRes(r); setSearchErr(e); setSearchBusy(b) },
        onAfterReplace: () => { void refreshAfterLocalMutation() },
        toast: props.toast,
        onPick: pickSearchHit,
        onClose: () => setSearchOpen(false),
      })
      : null,
    revisionOpen
      ? h(RevisionCenterModal, {
        key: 'revision-modal-' + path,
        dir: path,
        nodes: units.map((n) => ({
          id: n.id,
          title: n.title,
          type: 'task',
          status: n.status,
          confirmed: n.confirmed,
          output: n.output,
        })),
        headingNums: state?.headingNums?.detail,
        toast: props.toast,
        onClose: () => setRevisionOpen(false),
        onBoardChanged: () => { void refreshAfterLocalMutation() },
        onOpenCountChange: (c: number) => setRevisionOpenCount(c),
        onOpenGlobalReplace: (kw: string) => {
          setRevisionOpen(false)
          if (kw.trim() !== '') setSearchQuery(kw.trim())
          setSearchReplaceMode(true)
          setSearchOpen(true)
          setSearchFocusTrigger((prev) => ({ mode: 'replace', seq: prev.seq + 1 }))
        },
      })
      : null,
    importOpen
      ? h(ImportPage, { key: 'import-modal', dir: path, toast: props.toast, onBack: () => setImportOpen(false) })
      : null,
    versionsOpen
      ? h('div', {
        className: 'sw-imp-overlay sw-vc-overlay' + (versionsFullscreen ? ' is-fullscreen' : ''),
        onMouseDown: (e: { target: unknown; currentTarget: unknown }) => { if (e.target === e.currentTarget) setVersionsOpen(false) },
      },
        h('div', {
          className: 'sw-vc-modal' + (versionsFullscreen ? ' is-fullscreen' : ''),
          onMouseDown: (e: { stopPropagation(): void }) => e.stopPropagation(),
        },
          h(VersionsPage, {
            key: 'versions-modal',
            dir: path,
            docFormat,
            mods,
            headingNums: state?.headingNums,
            initialNodeId: versionsInitialNodeId || undefined,
            fullscreen: versionsFullscreen,
            onToggleFullscreen: toggleVersionsFullscreen,
            toast: props.toast,
            onContentChanged: () => { void refreshAfterLocalMutation() },
            onBack: () => setVersionsOpen(false),
          }),
        ),
      )
      : null,
  )
}

/** 顶层两态：dialog（当前对话目录）为空 → 入口屏；有值 → 项目屏（带项目页签条）。 */
function Dock(props?: { sessionId?: string }): unknown {
  const rootRef = useRef<HTMLDivElement | null>(null)
  const [themePref, setThemePref] = useState<SwThemePref>(() => readStoredThemePref())
  const [hostDark, setHostDark] = useState<boolean>(() => detectHostDarkTheme())
  const themeMode: SwThemeMode = themePref === 'auto' ? (hostDark ? 'dark' : 'light') : themePref
  useEffect(() => {
    mountedThemeDockCount += 1
    const onExternalTheme = (ev: Event): void => {
      const detail = (ev as CustomEvent<SwThemePref>).detail
      if (detail === 'auto' || detail === 'light' || detail === 'dark') {
        setThemePref(detail)
        if (detail === 'auto') setHostDark(detectHostDarkTheme())
      }
    }
    if (typeof window !== 'undefined') window.addEventListener(SW_THEME_CHANGE_EVENT, onExternalTheme)
    const syncHost = (): void => {
      setHostDark(detectHostDarkTheme())
    }
    let hostObs: MutationObserver | null = null
    try {
      if (typeof MutationObserver === 'function' && typeof document !== 'undefined') {
        hostObs = new MutationObserver(syncHost)
        const obsOpts: MutationObserverInit = {
          attributes: true,
          attributeFilter: ['class', 'data-theme', 'data-color-scheme', 'data-mode', 'style'],
        }
        if (document.documentElement != null) hostObs.observe(document.documentElement, obsOpts)
        if (document.body != null) hostObs.observe(document.body, obsOpts)
      }
    } catch { /* 忽略宿主观察器异常 */ }
    let mediaQuery: MediaQueryList | null = null
    try {
      if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
        mediaQuery = window.matchMedia('(prefers-color-scheme: dark)')
        mediaQuery?.addEventListener?.('change', syncHost)
      }
    } catch { /* 忽略 */ }
    return () => {
      if (typeof window !== 'undefined') window.removeEventListener(SW_THEME_CHANGE_EVENT, onExternalTheme)
      try { hostObs?.disconnect() } catch { /* 忽略 */ }
      try { mediaQuery?.removeEventListener?.('change', syncHost) } catch { /* 忽略 */ }
      mountedThemeDockCount = Math.max(0, mountedThemeDockCount - 1)
      if (mountedThemeDockCount === 0) syncDocumentTheme('light')
    }
  }, [])
  useEffect(() => {
    syncDocumentTheme(themeMode)
  }, [themeMode])
  // Prompt 187 / Prompt 193：仅在主列 main 槽位（props?.sessionId == null）首次挂载时尝试收起宿主左侧对话栏，右侧停靠栏绝不触发
  useEffect(() => {
    if (props?.sessionId != null) return
    const c = (window as unknown as { __swCtx?: SlotsCtx }).__swCtx
    if (c?.layout == null) return
    let cancelled = false
    const attempt = (): void => {
      if (cancelled) return
      tryCollapseHostLeftSidebar(c.layout, rootRef.current)
    }
    if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
      const rafId = window.requestAnimationFrame(attempt)
      return () => {
        cancelled = true
        try { window.cancelAnimationFrame?.(rafId) } catch { /* 忽略 */ }
      }
    }
    attempt()
    return () => { cancelled = true }
  }, [])

  const [dialog, setDialog] = useState<string | null>(() => readCurrent())
  /** 手动关闭隐藏的页签目录（持久化在本机，避免下次自动弹出） */
  const [hiddenDirs, setHiddenDirs] = useState<string[]>(() => readHiddenTabs())
  const hiddenRef = useRef<string[]>(hiddenDirs)
  useEffect(() => { hiddenRef.current = hiddenDirs; writeHiddenTabs(hiddenDirs) }, [hiddenDirs])
  /** 服务端全部项目（按 updatedAt 倒序，供「全部项目 ▾」速切与初始页签同步） */
  const [allProjects, setAllProjects] = useState<ProjTab[]>([])
  /** 顶部展示的项目页签（初始按最新修改时间倒序，点选切换时不跳序） */
  const [tabs, setTabs] = useState<ProjTab[]>(() => {
    const list = readTabs()
    const cur = readCurrent()
    if (cur != null && !list.some((t) => t.dir === cur)) list.unshift({ dir: cur, name: dialogName(cur) })
    return list
  })
  /** 只看在跑的项目（当前页签始终保留），随本机记忆 */
  const [onlyRunning, setOnlyRunning] = useState<boolean>(() => readOnlyRunning())
  /** 页签上的「在跑 / 完成数」：/unit/summary 5 秒一轮，只解析板子 */
  const [sum, setSum] = useState<Record<string, TabSummary>>({})
  /** 当前页签（给摘要轮询与列表同步用） */
  const dialogRef = useRef<string | null>(dialog)
  useEffect(() => { dialogRef.current = dialog }, [dialog])
  /** 记录上次是否为项目屏：仅在挂载与从首页进入项目屏时同步排序，点页签切换时不跳序 */
  const inProj = dialog != null
  /** 进项目后是否直接把「库维护」弹层打开（首页项目行的「库维护」按钮） */
  const [startLib, setStartLib] = useState(false)
  const [startDeliverableId, setStartDeliverableId] = useState('')
  const [startUnitId, setStartUnitId] = useState('')
  const [startView, setStartView] = useState<'project' | 'deliverables' | 'versions' | 'assemble' | ''>('')
  const [startViewSeq, setStartViewSeq] = useState(0)
  /** Prompt 202：全工作台唯一「工作台助手」顶层状态（跨首页 ↔ 项目不断线，仅主列工作台挂载） */
  const [imOpen, setImOpen] = useState(false)
  const [imThreadId, setImThreadId] = useState('')
  const [imOpenSeq, setImOpenSeq] = useState(0)
  const [pendingApprovals, setPendingApprovals] = useState<Array<{ project: string; threadId: string; count: number; earliestAt: number }>>([])
  const [approvalRefreshSeq, setApprovalRefreshSeq] = useState(0)
  const [workIm, setWorkIm] = useState<WorkImBridge | null>(null)
  const [homeRefreshSeq, setHomeRefreshSeq] = useState(0)
  const [openManagerReq, setOpenManagerReq] = useState<EntryOpenManagerReq | null>(null)
  const [toastMsg, setToastMsg] = useState('')
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const toast = (s: string): void => {
    setToastMsg(s)
    if (timer.current != null) clearTimeout(timer.current)
    timer.current = setTimeout(() => setToastMsg(''), 2600)
  }

  const onChangeThemePref = (next: SwThemePref): void => {
    setThemePref(next)
    writeThemePref(next)
    if (next === 'auto') setHostDark(detectHostDarkTheme())
    try {
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent(SW_THEME_CHANGE_EVENT, { detail: next }))
      }
    } catch { /* 忽略 */ }
    toast('外观已设为：' + (next === 'auto' ? '跟随 DSH' : (next === 'dark' ? '深色模式' : '浅色模式')))
  }

  /** 页签列表变了就记住（下次打开还在） */
  useEffect(() => { writeTabs(tabs) }, [tabs])

  /** 拉取全部项目并同步到页签条：严格保留用户已排好的页签顺序，仅刷新元数据/删失效项/末尾补新增 */
  const syncDialogsToTabs = async (): Promise<void> => {
    try {
      const j = await apiGet<DialogListResponse & { ok?: boolean }>(API + '/dialogs')
      const raw = Array.isArray(j.dialogs) ? j.dialogs : []
      const sorted: ProjTab[] = [...raw]
        .sort((a, b) => {
          const ta = Date.parse(a.updatedAt || '')
          const tb = Date.parse(b.updatedAt || '')
          return (Number.isNaN(tb) ? 0 : tb) - (Number.isNaN(ta) ? 0 : ta)
        })
        .map((d) => ({
          dir: d.dir,
          name: d.name !== '' ? d.name : dialogName(d.dir),
          updatedAt: d.updatedAt,
          done: d.done,
          total: d.tasks,
        }))
      const cur = dialogRef.current
      if (cur != null && !sorted.some((p) => p.dir === cur)) {
        sorted.unshift({ dir: cur, name: dialogName(cur) })
      }
      setAllProjects(sorted)
      setTabs((prev) => mergeSyncedProjTabs(prev, sorted, hiddenRef.current, cur))
    } catch { /* 接口失败时沿用本地缓存页签 */ }
  }

  /** 手动拖动排序项目页签，写入 state 后由 useEffect 持久化到 localStorage */
  const reorderTabs = (fromDir: string, toDir: string, place: 'before' | 'after'): void => {
    setTabs((prev) => reorderProjTabs(prev, fromDir, toDir, place))
  }

  useEffect(() => {
    void syncDialogsToTabs()
  }, [inProj])

  /** 多项目摘要：页签条要显示"哪个在跑、跑到哪了"，只问板子计数，不拉 /state */
  useEffect(() => {
    if (tabs.length === 0) return
    let stop = false
    const load = async (): Promise<void> => {
      if (typeof document !== 'undefined' && document.hidden) return
      const q = tabs.map((t) => 'dialog=' + encodeURIComponent(t.dir)).join('&')
      try {
        const r = await fetch(API + '/unit/summary?' + q)
        const j = await bodyOf<{ ok?: boolean; items?: TabSummary[] }>(r)
        if (!r.ok || j.ok !== true || !Array.isArray(j.items)) return
        const m: Record<string, TabSummary> = {}
        for (const it of j.items) m[it.dir] = it
        if (!stop) setSum(m)
        /**
         * v0.25.0：页签对应的项目目录被删（清空旧项目/手动删目录）→ 自动收掉这个页签。
         * 之前只标 error，页签永远留在那儿，点开就是"未读到节点表"。
         * 当前页签被收掉时落到剩下的第一个；一个不剩就回入口屏。
         */
        const dead = j.items.filter((it) => it.exists === false).map((it) => it.dir)
        if (!stop && dead.length > 0) {
          const remaining = tabs.filter((t) => !dead.includes(t.dir))
          const cur = dialogRef.current
          if (cur != null && dead.includes(cur)) {
            const fb = remaining[0] ?? null
            writeCurrent(fb?.dir ?? null)
            setDialog(fb?.dir ?? null)
            if (fb == null) setStartLib(false)
          }
          setTabs(remaining)
          setAllProjects((prev) => prev.filter((p) => !dead.includes(p.dir)))
        }
      } catch { /* 摘要失败不影响面板；下一轮再试 */ }
    }
    void load()
    const onVis = (): void => {
      if (typeof document !== 'undefined' && !document.hidden) void load()
    }
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVis)
    const t = setInterval(() => { void load() }, 5000)
    return () => {
      stop = true
      clearInterval(t)
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVis)
    }
  }, [tabs.map((t) => t.dir).join('|')])

  /** 打开一个对话（从首页或「全部项目 ▾」）：自动从隐藏列表移出并恢复显示在页签条里 */
  const open = (dir: string, name: string, opts?: { lib?: boolean }): void => {
    if (dir === '') return
    writeCurrent(dir)
    setHiddenDirs((prev) => (prev.includes(dir) ? prev.filter((d) => d !== dir) : prev))
    const meta = allProjects.find((p) => p.dir === dir)
    setTabs((prev) => (prev.some((t) => t.dir === dir) ? prev : [meta ?? { dir, name }, ...prev]))
    setStartLib(opts?.lib === true)
    setDialog(dir)
    if (dir !== dialog) {
      toast(opts?.lib === true ? '已打开「' + name + '」的库维护' : '已打开「' + name + '」')
    }
  }

  /** Prompt 198 / Prompt 202 / Prompt 245：支持从工作台助手携带目标交付物、节点或视图直达项目工作台 */
  const openFromEntry = (
    dir: string,
    name: string,
    opts?: { lib?: boolean; deliverableId?: string; unitId?: string; view?: 'project' | 'deliverables' | 'versions' | 'assemble' },
  ): void => {
    setStartDeliverableId(opts?.deliverableId ?? '')
    setStartUnitId(opts?.unitId ?? '')
    setStartView(opts?.view ?? '')
    if ((opts?.deliverableId ?? '') !== '' || (opts?.unitId ?? '') !== '' || (opts?.view ?? '') !== '') {
      setStartViewSeq((s) => s + 1)
    }
    open(dir, name, opts)
  }

  /** Prompt 202：顶层统一打开「工作台助手」（首页与项目屏共用） */
  const openIm = (threadId = ''): void => {
    setImThreadId(threadId)
    setImOpenSeq((s) => s + 1)
    setImOpen(true)
  }

  /** 轮询全工作台待审批会话（按最早待审批时间升序），驱动悬浮窗与项目栏闪动提醒 */
  useEffect(() => {
    if (props?.sessionId != null) return
    let alive = true
    const loadApprovals = async (): Promise<void> => {
      try {
        const j = await apiGet<{ ok?: boolean; items?: Array<{ project: string; threadId: string; count: number; earliestAt: number }> }>(
          API + '/im/pending-approvals?_t=' + String(Date.now()),
        )
        if (!alive || j.ok !== true || !Array.isArray(j.items)) return
        setPendingApprovals(j.items)
      } catch { /* ignore */ }
    }
    void loadApprovals()
    const timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
      void loadApprovals()
    }, 2500)
    return () => {
      alive = false
      clearInterval(timer)
    }
  }, [props?.sessionId, approvalRefreshSeq, imOpen])

  /** Prompt 253：归一化比较项目目录路径（统一正反斜杠、去末尾斜杠、Windows 盘符大小写无关） */
  const sameProjDir = (a: string | null | undefined, b: string | null | undefined): boolean => {
    const norm = (p: string | null | undefined): string => {
      const raw = String(p ?? '').trim().replace(/\\/g, '/').replace(/\/+$/, '')
      return /^[A-Za-z]:\//.test(raw) ? raw.toLowerCase() : raw
    }
    const na = norm(a)
    const nb = norm(b)
    return na !== '' && na === nb
  }

  /** Prompt 253：缓存最近一次桌面端右贴边分栏留白，切项目后新 Work 挂载时自动续传，避免助手浮窗遮挡工作台 */
  const imDockLayoutRef = useRef<ImDockLayoutState>({ active: false, width: 0 })
  const imOpenRef = useRef(imOpen)
  imOpenRef.current = imOpen
  const handleImBridge = (bridge: WorkImBridge | null): void => {
    setWorkIm(bridge)
    if (bridge != null && imOpenRef.current && imDockLayoutRef.current.active) {
      bridge.onDockLayoutChange(imDockLayoutRef.current)
    }
  }

  /** Prompt 202 / Prompt 245 / Prompt 253：统一处理「工作台助手」返回的 uiActions 一键跳转（建项目 / 节点定位 / 配套材料 / 视图 / 全局管理弹层） */
  const handleUiAction = (action: ChatUiActionView): void => {
    if (action.kind === 'open_unit') {
      const projDir = (action.project ?? '').trim() || (dialogRef.current ?? '')
      const unitId = (action.unitId ?? '').trim()
      if (projDir === '') return
      setHomeRefreshSeq((s) => s + 1)
      void syncDialogsToTabs()
      if (sameProjDir(dialogRef.current, projDir)) {
        activeWorkIm?.onRefreshState()
        if (unitId !== '') activeWorkIm?.onFocusUnit(unitId, true)
        return
      }
      const matched = allProjects.find((p) => sameProjDir(p.dir, projDir))
      const projName = (action.name ?? '').trim() || matched?.name || dialogName(projDir)
      openFromEntry(projDir, projName, unitId !== '' ? { unitId } : undefined)
      return
    }
    if (action.kind === 'open_project' || action.kind === 'open_deliverable' || action.kind === 'open_view') {
      const projDir = (action.project ?? '').trim()
      if (projDir === '') return
      setHomeRefreshSeq((s) => s + 1)
      void syncDialogsToTabs()
      const matched = allProjects.find((p) => sameProjDir(p.dir, projDir))
      const projName = (action.name ?? '').trim() || matched?.name || dialogName(projDir)
      if (action.kind === 'open_deliverable') {
        openFromEntry(projDir, projName, { deliverableId: action.deliverableId, view: 'deliverables' })
      } else if (action.kind === 'open_view') {
        openFromEntry(projDir, projName, { view: action.view })
      } else {
        openFromEntry(projDir, projName)
      }
      return
    }
    if (action.kind === 'open_manager') {
      setHomeRefreshSeq((s) => s + 1)
      setOpenManagerReq((prev) => ({
        seq: (prev?.seq ?? 0) + 1,
        manager: action.manager ?? 'scenarios',
        scenario: action.scenario,
        nodeKey: action.nodeKey,
        coverId: action.coverId,
      }))
      if (dialogRef.current != null) {
        back()
      }
    }
  }

  /** 点页签：只换当前项目，保持当前展示顺序稳定不跳序 */
  const pickTab = (t: ProjTab): void => {
    if (t.dir === dialog) return
    writeCurrent(t.dir)
    setStartLib(false)
    setStartDeliverableId('')
    setStartUnitId('')
    setStartView('')
    setDialog(t.dir)
  }

  /** 关页签：记入本机隐藏列表并从页签条收起（不动项目数据）。关的是当前页签就落到右边/左边，都没有回首页。 */
  const closeTab = (dir: string): void => {
    setHiddenDirs((prev) => (prev.includes(dir) ? prev : [...prev, dir]))
    const idx = tabs.findIndex((t) => t.dir === dir)
    const next = tabs.filter((t) => t.dir !== dir)
    setTabs(next)
    if (dir !== dialog) return
    const fallback = next[idx] ?? next[idx - 1] ?? null
    if (fallback == null) { writeCurrent(null); setStartLib(false); setStartDeliverableId(''); setStartUnitId(''); setStartView(''); setDialog(null); return }
    writeCurrent(fallback.dir)
    setStartLib(false)
    setStartDeliverableId('')
    setStartUnitId('')
    setStartView('')
    setDialog(fallback.dir)
  }

  /** 回入口屏：清掉当前对话（下次启动就落在入口屏）。页签保留，回来点一下就能进。 */
  const back = (): void => {
    writeCurrent(null)
    setStartLib(false)
    setStartDeliverableId('')
    setStartUnitId('')
    setStartView('')
    setDialog(null)
  }

  const toggleOnly = (): void => {
    const v = !onlyRunning
    setOnlyRunning(v)
    writeOnlyRunning(v)
  }

  const isMainWorkbench = props?.sessionId == null
  const activeWorkIm = dialog != null && workIm != null && workIm.dir === dialog ? workIm : null

  return h('div', {
    className: 'sw-root' + (themeMode === 'dark' ? ' sw-dark' : ''),
    'data-sw-theme': themeMode,
    ref: rootRef,
  },
    h('div', { className: 'sw-rel' },
      dialog == null
        ? h(Entry, { onOpen: openFromEntry, toast, openManagerReq, refreshSeq: homeRefreshSeq, themeMode, themePref, hostDark, onChangeThemePref })
        : h('div', { className: 'sw-proj' },
          // key = 项目目录：切页签必须整块重挂，否则 Work 的 state 还是上一个项目的
          h(Work, {
            key: dialog, dir: dialog, name: dialogName(dialog), toast, onBack: back, startLib,
            startDeliverableId, startUnitId, startView, startViewSeq, onOpenIm: openIm, onImBridge: handleImBridge,
            themeMode, themePref, hostDark, onChangeThemePref,
            // v0.24.3：页签条交给 Work 渲染在标题下方（不再压在标题上方）
            tabsbar: h(TabBar, {
              tabs,
              allProjects,
              hiddenDirs,
              active: dialog,
              sum,
              onlyRunning,
              onPick: pickTab,
              onOpenProject: (t: ProjTab) => open(t.dir, t.name),
              onClose: closeTab,
              onToggleOnly: toggleOnly,
              onReorderTabs: reorderTabs,
              pendingApprovalByDir: (() => {
                const m: Record<string, number> = {}
                for (const t of tabs) {
                  let cnt = 0
                  for (const ap of pendingApprovals) {
                    if (ap.project !== HOME_IM_SCOPE && sameProjDir(ap.project, t.dir)) cnt += ap.count
                  }
                  if (cnt > 0) m[t.dir] = cnt
                }
                return m
              })(),
              onOpenApproval: (dir: string) => {
                const hit = pendingApprovals.find((ap) => ap.project !== HOME_IM_SCOPE && sameProjDir(ap.project, dir))
                const proj = allProjects.find((p) => sameProjDir(p.dir, dir))
                if (proj != null) open(proj.dir, proj.name)
                openIm(hit?.threadId ?? '')
              },
            }),
          }),
        ),
      isMainWorkbench
        ? h(ImFloatingBall, {
          anomalyCount: activeWorkIm?.anomalyCount ?? 0,
          runningCount: activeWorkIm?.runningCount ?? 0,
          pendingApprovalCount: pendingApprovals.reduce((acc, it) => acc + it.count, 0),
          pendingApprovalThreads: pendingApprovals.length,
          hidden: imOpen,
          onClick: () => {
            const earliest = pendingApprovals[0]
            if (earliest != null) {
              if (earliest.project === HOME_IM_SCOPE) {
                if (dialog != null) {
                  writeCurrent('')
                  setDialog(null)
                }
                openIm(earliest.threadId)
                return
              }
              const proj = allProjects.find((p) => sameProjDir(p.dir, earliest.project))
              open(proj?.dir ?? earliest.project, proj?.name || dialogName(earliest.project))
              openIm(earliest.threadId)
              return
            }
            openIm('')
          },
        })
        : null,
      isMainWorkbench && imOpen
        ? h(ImCenterModal, {
          dir: dialog ?? HOME_IM_SCOPE,
          isHome: dialog == null,
          projectName: dialog != null ? (allProjects.find((p) => p.dir === dialog)?.name || dialogName(dialog)) : undefined,
          nodes: activeWorkIm?.nodes ?? [],
          selectedUnitId: activeWorkIm?.selectedUnitId ?? '',
          initialThreadId: imThreadId,
          openSeq: imOpenSeq,
          toast,
          onClose: () => {
            imDockLayoutRef.current = { active: false, width: 0 }
            activeWorkIm?.onDockLayoutChange({ active: false, width: 0 })
            setImOpen(false)
          },
          onDockLayoutChange: (next) => {
            imDockLayoutRef.current = next
            activeWorkIm?.onDockLayoutChange(next)
          },
          onFocusUnit: (uid: string, keepOpen?: boolean) => {
            if (keepOpen !== true) {
              imDockLayoutRef.current = { active: false, width: 0 }
              activeWorkIm?.onDockLayoutChange({ active: false, width: 0 })
              setImOpen(false)
            }
            activeWorkIm?.onFocusUnit(uid, keepOpen)
          },
          onPickFiles: (uid: string) => activeWorkIm?.onPickFiles(uid),
          onRunUnit: (uid: string) => activeWorkIm?.onRunUnit(uid),
          onRerunUnit: (uid: string) => activeWorkIm?.onRerunUnit(uid),
          onRefreshState: () => {
            activeWorkIm?.onRefreshState()
            setHomeRefreshSeq((s) => s + 1)
            setApprovalRefreshSeq((s) => s + 1)
          },
          onApprovalChange: () => {
            setApprovalRefreshSeq((s) => s + 1)
          },
          onUiAction: handleUiAction,
          onHomeRefresh: () => {
            setHomeRefreshSeq((s) => s + 1)
            void syncDialogsToTabs()
          },
          projects: allProjects,
          onSwitchScope: (nextDir: string, nextName?: string) => {
            setImThreadId('')
            if (nextDir === HOME_IM_SCOPE) {
              if (dialog != null) {
                writeCurrent('')
                setDialog(null)
              }
              return
            }
            const meta = allProjects.find((item) => item.dir === nextDir)
            open(nextDir, nextName || meta?.name || dialogName(nextDir))
          },
        })
        : null,
      toastMsg === '' ? null : h('div', { className: 'sw-toast' }, toastMsg),
    ),
  )
}

/* ---------------- 注册 ---------------- */
/** F-25：CSS 改为 apply() 单例注入 <style>，避免每个 Dock 实例/重渲染重复解析大段样式 */
const STYLE_ID = 'dsh-plugin-solution-css'
function ensureStyleInjected(): () => void {
  if (typeof document === 'undefined' || document.head == null) return () => {}
  let el = document.getElementById(STYLE_ID) as HTMLStyleElement | null
  if (el == null) {
    el = document.createElement('style')
    el.id = STYLE_ID
    document.head.appendChild(el)
  }
  el.setAttribute('data-rev', UI_REV)
  if (el.textContent !== CSS) el.textContent = CSS
  return () => {
    try {
      const cur = document.getElementById(STYLE_ID)
      if (cur != null && cur.getAttribute('data-rev') === UI_REV) cur.remove()
    } catch { /* 卸载幂等 */ }
  }
}


export function apply(ctx: SlotsCtx): void {
  // 主列面板（Redirect）要拿到 ctx 才能开右侧 dock；ctx 不能在组件 props 里传，挂到 window 上。
  ;(window as unknown as { __swCtx?: SlotsCtx }).__swCtx = ctx

  // F-25：单例注入样式表（随插件卸载清理）
  ctx.effect(() => ensureStyleInjected(), NS + ':css')

  // 软依赖：拿不到 uiWorkspace 也不影响插件加载，只是少了"打开会话 / 选目录"能力
  try {
    ;(ctx as unknown as { inject?: (names: string[], cb: (s: unknown) => unknown) => void }).inject?.(['uiWorkspace'], (s) => {
      const svc = (s as {
        uiWorkspace?: {
          openSession?: (t: unknown) => void
          pickDirectory?: () => Promise<string | null>
          listDirectory?: (p: string, signal?: unknown) => Promise<{ entries?: Array<Record<string, unknown>>; path?: string; parent?: string }>
          createDirectory?: (p: string, name: string) => Promise<string>
        }
      }).uiWorkspace
      // SessionTarget = SessionId | SubagentAddress：直接传 id 字符串，不要包对象
      openSessionApi = svc?.openSession != null ? (id: string) => { svc.openSession?.(id as never) } : null
      // 目录能力：宿主没暴露就保持 null，弹层自动重新生成"列目录 + 手输路径"（绝不报"不支持"就完事）
      pickDirApi = svc?.pickDirectory != null ? () => svc.pickDirectory!() : null
      listDirApi = svc?.listDirectory != null ? (p: string) => svc.listDirectory!(p) : null
      createDirApi = svc?.createDirectory != null ? (p: string, name: string) => svc.createDirectory!(p, name) : null
      return () => { openSessionApi = null; pickDirApi = null; listDirApi = null; createDirApi = null }
    })
  } catch { /* 旧 version 无 inject 时忽略 */ }

  // 侧栏入口不再改宿主样式：shell 的 panellist 行自己负责高度、对齐、选中与图钉。
  // （旧实现注入过一条 :has(...) 覆盖把整行变成大按钮，是本次错位的根因，已删除。）

  // 右侧栏 tab 类型
  ctx.effect(() => {
    if (ctx.sidebarRightTabs == null) return
    const off = ctx.sidebarRightTabs.register({ id: TAB_ID, kind: TAB_KIND, title: () => '方案工作台' })
    return () => { try { off() } catch { /* 幂等 */ } }
  }, NS + ':tab')

  ctx.effect(() => {
    // 右侧 dock 内容（会话级 slot：上下文带 sessionId，P2 用来记"对话背景"的来源会话）
    ctx.slots.inject('sidebar.right.pane.tab', () =>
      ctx.slots.register({ name: 'sidebar.right.pane.tab', key: TAB_ID }, (p: { sessionId?: string }) =>
        h(Boundary, null, h(Dock, { sessionId: p?.sessionId }))),
    )
    // 侧栏入口
    ctx.slots.inject('sidebar.panellist', () =>
      ctx.slots.register({ name: 'sidebar.panellist', id: PANEL_ID, order: -10, label: () => '方案工作台' }, IconSolution),
    )
    // 主列：项目台（无会话也能用；定项目、看汇总、预览可视化）
    ctx.slots.inject('main', () =>
      ctx.slots.register({ name: 'main', key: PANEL_ID }, () => h(Boundary, null, h(Dock))),
    )
    // 会话头入口：有会话时点它 → 右侧并排（右侧栏是 session 级，只能在这里开）
    ctx.slots.inject('conversation.session.header.utilities', () =>
      ctx.slots.register({ name: 'conversation.session.header.utilities', id: NS + ':entry', order: -0.5 }, () => h(HeaderButton)),
    )
  }, NS + ':ui')
}

/** 会话头入口：会话存在时它才挂载。
 *  · v0.34.6：**不再自动打开右侧工作台**（老板：新增对话不要默认打开方案工作台）——
 *    只在用户点这个图标时才停靠；新会话保持普通聊天视图。
 *  · 想用工作台：点图标，或从侧栏「方案工作台」进入。 */
function HeaderButton(): unknown {
  return h('button', {
    className: 'sw-hbtn',
    title: '方案工作台 · 在右侧打开',
    'aria-label': '方案工作台',
    onClick: () => {
      const c = (window as unknown as { __swCtx?: SlotsCtx }).__swCtx
      try { c?.layout?.openRightbar?.(true, false) } catch { /* 老版本无此方法 */ }
      setTimeout(() => { try { c?.sidebarRight?.openTab?.(TAB_KIND) } catch { /* 无会话时静默 */ } }, 60)
    },
  }, h(IconSolution, { size: 16 }))
}

