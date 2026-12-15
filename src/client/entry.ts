/**
 * 首页入口组件与导入项目弹窗（从 src/client/index.ts 第二阶段拆出）。
 */
import { createElement as h, useEffect, useMemo, useRef, useState } from 'react'
import { API, apiGet, apiPost, bodyOf } from './http.js'
import { CoverLibraryModal } from './cover-manager.js'
import { DeliverableLibraryModal } from './deliverable-lib-manager.js'
import { FormatLibraryModal } from './format-manager.js'
import { TransferModal } from './transfer-modal.js'
import { CloudSyncModal, cloudIconSvg } from './cloudsync-modal.js'
import { BillingModal } from './billing-modal.js'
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
import { NewScenarioModal, ScenarioEditor } from './scenario-editor.js'
import { NodeLibManager } from './node-manager.js'
import { KnowledgeBaseModal } from './knowledge-manager.js'
import { OriginalsManagerModal } from './originals-manager.js'
import { HOME_UNCATEGORIZED_KEY, buildCategoryFilterSummary, buildScenarioFilterOptions, filterAndSortHomeDialogs, groupHomeDialogsByCategory, normalizeHomeCategory, type HomeSortMode } from './home-filter.js'
import { HomeCategoryManageModal, renderHomeCategorySections, type HomeCategoryModalState } from './home-category-view.js'
import { renderHomeTodoDrawerMount, renderHomeTodoRestoreBtn, renderHomeTodoSideMount, useHomeTodosController } from './home-todo-panel.js'
import { renderHomeMemoDrawerMount, renderHomeMemoRestoreBtn, renderHomeMemoSideMount, useHomeMemosController } from './home-memo-panel.js'
import { HomeTopbarMobileQuick, HomeTopbarMoreMenu, type HomeTopbarMoreItem } from './home-topbar-more.js'
import { InfoHelpButton, Sheet, ThemeModePicker, UiIcon, fmtLocalFull, type RState, type ThemePref } from './ui-shared.js'
import { MOBILE_BACK_PRIORITY, useMobileBackHandler } from './mobile-back-nav.js'
import { readCurrent, readTabs, writeCurrent, writeTabs } from './work-tree.js'
import type {
  DialogCreateResponse, DialogListResponse, DialogView,
  ScenarioListResponse, ScenarioView, WorkspaceListResponse,
} from '../api.js'

/** 构建标记：胶囊只显示紧凑版本号 `v0.62.x`，完整构建时间放 title tooltip */
export function buildMark(b?: { version: string; at: string; clientAt: string }): { text: string; title: string } | null {
  if (b == null) return null
  const iso = b.clientAt !== '' ? b.clientAt : b.at
  const at = iso === '' ? '' : fmtLocalFull(iso)
  // buildinfo 的 version 来自 git describe，本身就带 v；别再拼一个 → vv0.45.3
  const ver = b.version.replace(/^v/i, '').trim()
  return {
    text: 'v' + (ver === '' ? '?' : ver),
    title: '构建：服务端 ' + (b.at === '' ? '未知' : fmtLocalFull(b.at))
      + ' · 前端 ' + (b.clientAt === '' ? '未知' : fmtLocalFull(b.clientAt))
      + (at === '' ? '' : '（最近 ' + at + '）')
      + '（版本 ' + (b.version === '' ? '未知' : b.version) + '）。'
      + '改了没生效时先看这行：时间没变=没构建（tsdown 没跑），变了还看不到=浏览器缓存。',
  }
}

export { ImportProjectModal, type ImportPreviewData, type ImportPreviewSection, type ImportRowState } from './entry-import.js'
import { ImportProjectModal } from './entry-import.js'

/** 入口屏：选场景 → 建项目；或打开已有项目。没有当前项目时显示。 */
export interface OpenProjectOpts {
  lib?: boolean
  deliverableId?: string
  view?: 'project' | 'deliverables' | 'versions' | 'assemble'
}

export interface EntryOpenManagerReq {
  seq: number
  manager: 'scenarios' | 'nodes' | 'covers' | 'formats' | 'deliverables'
  scenario?: string
  nodeKey?: string
  coverId?: string
}

export function Entry(props: {
  onOpen: (dir: string, name: string, opts?: OpenProjectOpts) => void
  toast: (s: string) => void
  openManagerReq?: EntryOpenManagerReq | null
  refreshSeq?: number
  themeMode?: 'light' | 'dark'
  themePref?: ThemePref
  hostDark?: boolean
  onChangeThemePref?: (next: ThemePref) => void
}): unknown {
  const [scenarios, setScenarios] = useState<ScenarioView[]>([])
  const [dialogs, setDialogs] = useState<DialogView[]>([])
  const [scanErrors, setScanErrors] = useState<Array<{ dir: string; error: string }>>([])
  const [sel, setSel] = useState(0)
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [loading, setLoading] = useState(true)
  const [loadErr, setLoadErr] = useState('')
  // 建对话失败：服务端 error 原样显示在弹窗内
  const [createErr, setCreateErr] = useState('')
  /** 新建项目独立弹窗开关 + 输入框自动聚焦引用 */
  const [createOpen, setCreateOpen] = useState(false)
  const createInputRef = useRef<HTMLInputElement | null>(null)
  /** 项目列表实时搜索与场景筛选 */
  const [searchQ, setSearchQ] = useState('')
  const [scnFilter, setScnFilter] = useState<string>('__all__')
  const [scnMenuOpen, setScnMenuOpen] = useState(false)
  const scnWrapRef = useRef<HTMLDivElement | null>(null)
  const [catFilter, setCatFilter] = useState<string>('__all__')
  const [catMenuOpen, setCatMenuOpen] = useState(false)
  const catWrapRef = useRef<HTMLDivElement | null>(null)
  const [sortBy, setSortBy] = useState<HomeSortMode>(() => {
    try {
      const saved = typeof localStorage !== 'undefined' ? localStorage.getItem('sw-home-sort') : null
      if (saved === 'recent' || saved === 'name' || saved === 'progress' || saved === 'starred_recent') return saved
    } catch { /* ignore */ }
    return 'starred_recent'
  })
  const [sortMenuOpen, setSortMenuOpen] = useState(false)
  const sortWrapRef = useRef<HTMLDivElement | null>(null)
  const [createCategory, setCreateCategory] = useState('')
  const [catDlg, setCatDlg] = useState<DialogView | null>(null)
  const [catVal, setCatVal] = useState('')
  const [catBusy, setCatBusy] = useState(false)
  const [catErr, setCatErr] = useState('')
  const catInputRef = useRef<HTMLInputElement | null>(null)
  const [starBusyMap, setStarBusyMap] = useState<Record<string, boolean>>({})
  const [customCats, setCustomCats] = useState<string[]>(() => {
    try {
      const raw = typeof localStorage !== 'undefined' ? localStorage.getItem('sw-home-custom-cats') : null
      if (raw != null && raw !== '') {
        const arr = JSON.parse(raw)
        if (Array.isArray(arr)) {
          return [...new Set(arr.map((x) => normalizeHomeCategory(x)).filter((x) => x !== ''))]
        }
      }
    } catch { /* ignore */ }
    return []
  })
  const [catOrder, setCatOrder] = useState<string[]>(() => {
    try {
      const raw = typeof localStorage !== 'undefined' ? localStorage.getItem('sw-home-cat-order') : null
      if (raw != null && raw !== '') {
        const arr = JSON.parse(raw)
        if (Array.isArray(arr)) {
          return [...new Set(arr.map((x) => normalizeHomeCategory(x)).filter((x) => x !== ''))]
        }
      }
    } catch { /* ignore */ }
    return []
  })
  const [collapsedCats, setCollapsedCats] = useState<Record<string, boolean>>(() => {
    try {
      const raw = typeof localStorage !== 'undefined' ? localStorage.getItem('sw-home-collapsed-cats') : null
      if (raw != null && raw !== '') {
        const obj = JSON.parse(raw)
        if (obj != null && typeof obj === 'object') return obj as Record<string, boolean>
      }
    } catch { /* ignore */ }
    return {}
  })
  const [catMgrModal, setCatMgrModal] = useState<HomeCategoryModalState | null>(null)
  const [draggingDlgDir, setDraggingDlgDir] = useState('')
  const [dropTargetCatKey, setDropTargetCatKey] = useState('')
  // v0.26.2：项目 ↔ 工作区一对一。主按钮「新建项目」= 建目录 + 注册工作区 + 建板一步到位；
  /** v0.26.3：待删除的项目（确认弹层）+ 进行中/失败原因 */
  const [delDlg, setDelDlg] = useState<DialogView | null>(null)
  const [delBusy, setDelBusy] = useState(false)
  const [delErr, setDelErr] = useState('')
  const [delFolder, setDelFolder] = useState(false)
  const [delCloud, setDelCloud] = useState(false)
  /** Prompt 121-6：项目卡片 ⋯ / 右键操作菜单 + 重命名弹窗 + 切换/解绑场景弹窗 */
  const [cardMenu, setCardMenu] = useState<{ dlg: DialogView; x: number; y: number } | null>(null)
  const cardMenuRef = useRef<HTMLDivElement | null>(null)
  const [renameDlg, setRenameDlg] = useState<DialogView | null>(null)
  const [renameVal, setRenameVal] = useState('')
  const [renameBusy, setRenameBusy] = useState(false)
  const [renameErr, setRenameErr] = useState('')
  const renameInputRef = useRef<HTMLInputElement | null>(null)
  const [rebindDlg, setRebindDlg] = useState<DialogView | null>(null)
  const [rebindSid, setRebindSid] = useState('')
  const [rebindBusy, setRebindBusy] = useState(false)
  const [rebindErr, setRebindErr] = useState('')
  const [projectRoot, setProjectRoot] = useState('')
  // P3：新建场景弹层
  const [newScn, setNewScn] = useState(false)
  /** 场景管理工作台（一键直达，不再经过中间列表弹窗）；记住上次编辑的场景目录 */
  const [editingScn, setEditingScn] = useState<ScenarioView | null>(null)
  const lastScnDirRef = useRef('')
  /** v0.46.0：首页「节点库管理」弹层（场景维度，直接改库） */
  const [libMgr, setLibMgr] = useState(false)
  const [kbLibOpen, setKbLibOpen] = useState(false)
  const [origLibOpen, setOrigLibOpen] = useState(false)
  const [libMgrFocusKey, setLibMgrFocusKey] = useState('')
  /** 全局封面库管理弹层（跨所有项目共用） */
  const [coverLib, setCoverLib] = useState(false)
  const [coverLibFocusId, setCoverLibFocusId] = useState('')
  const [formatLib, setFormatLib] = useState(false)
  const [deliverableLib, setDeliverableLib] = useState(false)
  const [transferOpen, setTransferOpen] = useState(false)
  const [billingOpen, setBillingOpen] = useState(false)
  const [cloudOpen, setCloudOpen] = useState(false)
  const [cloudAuto, setCloudAuto] = useState<CloudAutoStateSnapshot>(() => createEmptyCloudAutoState())
  const [cloudConflictDismissSig, setCloudConflictDismissSig] = useState('')
  const cloudPulledRef = useRef(false)
  const cloudPullSeqInitRef = useRef<number | null>(null)
  const cloudPushAtInitRef = useRef<string | null | undefined>(undefined)
  const cloudMountedRef = useRef(true)
  /** 首页「导入已有方案」两步弹窗 */
  const [importProjOpen, setImportProjOpen] = useState(false)
  /**
   * 2026-11-24（老板：池子配置挪到首页）：写手 / 审稿 / 宿主三槽的首页弹窗。
   * 数据仍是项目级 `slots.json`；弹窗一次列全部项目，保存逐项目 POST /slots。
   */
  const [poolOpen, setPoolOpen] = useState(false)
  const [poolLoading, setPoolLoading] = useState(false)
  const [poolBusy, setPoolBusy] = useState(false)
  const [poolErr, setPoolErr] = useState('')
  const [poolDefaults, setPoolDefaults] = useState<{ write: number; review: number; host: number } | null>(null)
  const [poolRows, setPoolRows] = useState<Array<{
    dir: string; name: string; write: string; review: string; host: string
  }>>([])
  /** 打开时的值：保存只提交改过的项目/键，没动的行不写额外覆盖 */
  const [poolBase, setPoolBase] = useState<Record<string, { write: string; review: string; host: string }>>({})
  /** v0.25.0：待删除的场景（二次确认弹层）+ 失败原因 */
  const [scnDel, setScnDel] = useState<ScenarioView | null>(null)
  const [scnDelErr, setScnDelErr] = useState('')
  // v0.17.1：构建标记搬到入口屏最下方（项目顶栏不再显示版本）。入口屏没有 project，走 GET /build
  const [build, setBuild] = useState<RState['build']>(undefined)
  /** Prompt 202：接收来自顶层「工作台助手」uiActions 的受控刷新与管理弹层直达请求 */
  const lastRefreshSeqRef = useRef(props.refreshSeq ?? 0)
  const homeMainRef = useRef<HTMLElement | null>(null)
  const todoCtrl = useHomeTodosController({ dialogs, homeMainRef, toast: props.toast })
  const memoCtrl = useHomeMemosController({ homeMainRef, memoSide: todoCtrl.memoSide, toast: props.toast, onTodosUpdated: todoCtrl.syncTodos })
  useMobileBackHandler(todoCtrl.todoDrawerOpen, todoCtrl.closeTodoDrawer, '关闭待办', MOBILE_BACK_PRIORITY.PANE)
  useMobileBackHandler(memoCtrl.memoDrawerOpen, memoCtrl.closeMemoDrawer, '关闭便签', MOBILE_BACK_PRIORITY.PANE)
  useMobileBackHandler(billingOpen, () => setBillingOpen(false), '关闭账单', MOBILE_BACK_PRIORITY.MODAL)
  const lastHandledMgrSeqRef = useRef(0)

  /**
   * 拉工作区列表（关联已有项目用）。单独成函数：老板在 DSH 里改了工作区名之后，
   * 点开「关联已有项目」时重拉一次，下拉里就是新名字（2026-11-17）。
   */
  const loadWorkspaces = async (): Promise<void> => {
    try {
      const jw = await apiGet<Partial<WorkspaceListResponse> & { error?: string }>(API + '/workspaces')
      if (jw.ok === true) {
        setProjectRoot(typeof jw.projectRoot === 'string' ? jw.projectRoot : '')
      }
    } catch { /* 工作区列表读取失败不阻塞首页 */ }
  }

  /** 拉场景 + 项目列表；返回这次读到的场景数组（新建场景后要按 dir 选中它） */
  const load = async (): Promise<ScenarioView[]> => {
    setLoading(true)
    try {
      const [js, jd, rb] = await Promise.all([
        apiGet<ScenarioListResponse & { error?: string; errors?: Array<{ dir: string; error: string }> }>(API + '/scenarios'),
        apiGet<DialogListResponse & { error?: string }>(API + '/dialogs'),
        fetch(API + '/build'),
      ])
      // v0.26.0：工作区列表拿不到不影响建项目（旧服务端没有这条路由）
      await Promise.all([loadWorkspaces(), todoCtrl.loadTodos(), memoCtrl.loadMemos()])
      // /build 失败不影响入口屏（老服务端没有这条路由 → 只是不显示版本号，不弹错）
      try {
        const jb = await bodyOf<{ ok?: boolean; build?: RState['build'] }>(rb)
        if (rb.ok && jb.ok === true && jb.build != null) setBuild(jb.build)
      } catch { /* 忽略：版本号不是关键路径 */ }
      if (js.ok !== true) { setLoadErr(js.error ?? '请求失败'); return [] }
      const scns = Array.isArray(js.scenarios) ? js.scenarios : []
      setScenarios(scns)
      setScanErrors(Array.isArray(js.errors) ? js.errors : [])
      setSel((k) => (scns.length === 0 ? 0 : Math.min(k, scns.length - 1)))
      setDialogs(jd.ok === true && Array.isArray(jd.dialogs) ? jd.dialogs : [])
      setLoadErr('')
      return scns
    } catch (e) {
      setLoadErr(e instanceof Error ? e.message : String(e))
      return []
    } finally { setLoading(false) }
  }

  const pollHomeCloudAutoState = async (): Promise<void> => {
    try {
      const raw = await apiGet<Record<string, unknown>>(API + '/cloud/auto-state')
      if (!cloudMountedRef.current || raw.ok !== true) return
      const next = parseCloudAutoState(raw)
      setCloudAuto(next)

      if (cloudPullSeqInitRef.current === null) {
        cloudPullSeqInitRef.current = next.lastPullSeq
      } else if (next.lastPullSeq > cloudPullSeqInitRef.current) {
        cloudPullSeqInitRef.current = next.lastPullSeq
        void load()
        if (next.lastPulledProjects.length > 0) {
          props.toast('☁ 已自动从 OneDrive 同步：' + next.lastPulledProjects.join('、'))
        } else if (next.lastPullAssetsAt != null) {
          props.toast('☁ 已自动从 OneDrive 同步全局资产库')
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
    } catch { /* 离线或网络波动时静默跳过，不阻塞首页 */ }
  }

  useEffect(() => { void load() }, [])
  useEffect(() => {
    cloudMountedRef.current = true
    void pollHomeCloudAutoState()
    const timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
      void pollHomeCloudAutoState()
    }, CLOUD_AUTO_STATE_POLL_MS)
    const onVis = (): void => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        void pollHomeCloudAutoState()
      }
    }
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVis)
    return () => {
      cloudMountedRef.current = false
      clearInterval(timer)
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVis)
    }
  }, [])
  useEffect(() => {
    if (!createOpen) return
    const t = setTimeout(() => { createInputRef.current?.focus() }, 0)
    return () => clearTimeout(t)
  }, [createOpen])
  useEffect(() => {
    if (renameDlg == null) return
    const t = setTimeout(() => {
      renameInputRef.current?.focus()
      renameInputRef.current?.select()
    }, 0)
    return () => clearTimeout(t)
  }, [renameDlg])
  useEffect(() => {
    if (cardMenu == null || typeof document === 'undefined') return
    const onDown = (e: MouseEvent): void => {
      const t = e.target as Node | null
      if (t != null && cardMenuRef.current?.contains(t)) return
      setCardMenu(null)
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setCardMenu(null)
    }
    const onScroll = (e: Event): void => {
      const t = e.target as Node | null
      if (t != null && cardMenuRef.current?.contains(t)) return
      setCardMenu(null)
    }
    document.addEventListener('mousedown', onDown, true)
    document.addEventListener('keydown', onKey, true)
    document.addEventListener('scroll', onScroll, true)
    return () => {
      document.removeEventListener('mousedown', onDown, true)
      document.removeEventListener('keydown', onKey, true)
      document.removeEventListener('scroll', onScroll, true)
    }
  }, [cardMenu])

  const normDirKey = (p: string): string => p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
  const scenarioIdFrom = (s: Pick<ScenarioView, 'dir' | 'id'>): string => {
    if (typeof s.id === 'string' && s.id.trim() !== '') return s.id.trim()
    return s.dir.replace(/\\/g, '/').replace(/\/+$/, '').split('/').pop()?.trim() ?? ''
  }
  const boundDialogsOfScenario = (scn: ScenarioView, list: DialogView[]): DialogView[] => {
    const sid = scenarioIdFrom(scn)
    const targetDirKey = normDirKey(scn.dir)
    const aliases = Array.isArray(scn.aliases) ? scn.aliases : []
    return list.filter((entry) => {
      if (sid !== '' && String(entry.scenarioId ?? '').trim() === sid) return true
      const entryDir = String(entry.scenarioDir ?? '').trim()
      if (entryDir !== '' && normDirKey(entryDir) === targetDirKey) return true
      if (scn.name !== '' && entry.scenario === scn.name) return true
      if (entry.scenario !== '' && aliases.includes(entry.scenario)) return true
      return false
    })
  }
  useEffect(() => {
    if (catDlg == null) return
    const t = setTimeout(() => {
      catInputRef.current?.focus()
      catInputRef.current?.select()
    }, 0)
    return () => clearTimeout(t)
  }, [catDlg])
  const openCardMenu = (dlg: DialogView, rawX: number, rawY: number, alignRight = false): void => {
    const menuW = 204
    const menuH = 252
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1280
    const vh = typeof window !== 'undefined' ? window.innerHeight : 800
    const baseX = alignRight ? rawX - menuW : rawX
    const x = Math.max(8, Math.min(baseX, vw - menuW - 8))
    const y = Math.max(8, Math.min(rawY, vh - menuH - 8))
    setCardMenu({ dlg, x, y })
  }
  const openRenameDialog = (dlg: DialogView): void => {
    setCardMenu(null)
    setRenameErr('')
    setRenameVal(dlg.name)
    setRenameDlg(dlg)
  }
  const openRebindDialog = (dlg: DialogView): void => {
    setCardMenu(null)
    setRebindErr('')
    let initSid = ''
    if (dlg.scenarioMissing !== true && (dlg.scenario !== '' || (dlg.scenarioId ?? '') !== '')) {
      const hit = scenarios.find((s) => {
        const sid = scenarioIdFrom(s)
        if (sid !== '' && String(dlg.scenarioId ?? '').trim() === sid) return true
        const ddir = String(dlg.scenarioDir ?? '').trim()
        if (ddir !== '' && normDirKey(ddir) === normDirKey(s.dir)) return true
        if (s.name === dlg.scenario) return true
        if (Array.isArray(s.aliases) && s.aliases.includes(dlg.scenario)) return true
        return false
      })
      initSid = hit != null ? scenarioIdFrom(hit) : ''
    }
    setRebindSid(initSid)
    setRebindDlg(dlg)
  }
  const exportDialogPackage = (dlg: DialogView): void => {
    setCardMenu(null)
    const url = API + '/transfer/project/export?dialog=' + encodeURIComponent(dlg.dir)
    if (typeof document !== 'undefined') {
      const a = document.createElement('a')
      a.href = url
      a.download = ''
      a.style.display = 'none'
      document.body.appendChild(a)
      a.click()
      document.body.removeChild(a)
    }
    props.toast('已开始导出交接包：' + dlg.name)
  }
  const safeFolderNameOf = (name: string): string => String(name)
    .replace(/[\\/:*?"<>|\r\n\t]/g, '_')
    .trim()
    .replace(/^[.\s]+|[.\s]+$/g, '')
  const dirBaseNameOf = (dir: string): string => {
    const clean = String(dir).replace(/[\\/]+$/, '')
    const idx = Math.max(clean.lastIndexOf('/'), clean.lastIndexOf('\\'))
    return idx >= 0 ? clean.slice(idx + 1) : clean
  }
  const submitRename = async (): Promise<void> => {
    const d = renameDlg
    if (d == null || renameBusy) return
    const trimmed = renameVal.trim()
    if (trimmed === '') { setRenameErr('项目名称不能为空'); return }
    const targetFolder = safeFolderNameOf(trimmed)
    const curFolder = dirBaseNameOf(d.dir)
    if (trimmed === d.name && (targetFolder === '' || curFolder === targetFolder)) {
      setRenameDlg(null)
      return
    }
    setRenameBusy(true); setRenameErr('')
    try {
      const j = await apiPost<{
        ok?: boolean
        error?: string
        name?: string
        dir?: string
        oldDir?: string
        renamedDir?: boolean
        cloudRenamed?: boolean
        cloudRenameWarning?: string
        dirRenameSkippedReason?: string
      }>(API + '/dialog/meta', {
        dialog: d.dir,
        name: trimmed,
      })
      if (j.ok !== true) { setRenameErr(String(j.error ?? '重命名失败')); return }
      const finalName = typeof j.name === 'string' && j.name.trim() !== '' ? j.name.trim() : trimmed
      const nextDir = typeof j.dir === 'string' && j.dir.trim() !== '' ? j.dir.trim() : d.dir
      if (nextDir !== d.dir) {
        const curSaved = readCurrent()
        if (curSaved != null && normDirKey(curSaved) === normDirKey(d.dir)) {
          writeCurrent(nextDir)
        }
        const savedTabs = readTabs()
        if (savedTabs.some((t) => normDirKey(t.dir) === normDirKey(d.dir))) {
          writeTabs(savedTabs.map((t) => (
            normDirKey(t.dir) === normDirKey(d.dir) ? { ...t, dir: nextDir, name: finalName } : t
          )))
        }
      }
      setRenameDlg(null)
      if (typeof j.cloudRenameWarning === 'string' && j.cloudRenameWarning.trim() !== '') {
        props.toast('已重命名本地项目，但' + j.cloudRenameWarning.trim())
      } else if (j.renamedDir === true && j.cloudRenamed === true) {
        props.toast('已重命名项目为「' + finalName + '」（已同步本地文件夹与云盘）')
      } else if (j.renamedDir === true) {
        props.toast('已重命名项目为「' + finalName + '」（已同步本地文件夹）')
      } else {
        props.toast('已重命名项目为「' + finalName + '」')
      }
      await load()
    } catch (e) {
      setRenameErr(e instanceof Error ? e.message : String(e))
    } finally { setRenameBusy(false) }
  }
  const submitRebind = async (): Promise<void> => {
    const d = rebindDlg
    if (d == null || rebindBusy) return
    setRebindBusy(true); setRebindErr('')
    try {
      const j = await apiPost<{ ok?: boolean; error?: string; scenario?: string }>(API + '/dialog/meta', {
        dialog: d.dir,
        scenarioId: rebindSid,
      })
      if (j.ok !== true) { setRebindErr(String(j.error ?? '更新场景绑定失败')); return }
      setRebindDlg(null)
      props.toast(rebindSid === ''
        ? '已解除场景绑定（转为独立项目）：' + d.name
        : '已切换场景绑定为「' + String(j.scenario ?? rebindSid) + '」')
      await load()
    } catch (e) {
      setRebindErr(e instanceof Error ? e.message : String(e))
    } finally { setRebindBusy(false) }
  }

  const changeSortBy = (next: HomeSortMode): void => {
    setSortBy(next)
    setSortMenuOpen(false)
    try {
      if (typeof localStorage !== 'undefined') localStorage.setItem('sw-home-sort', next)
    } catch { /* ignore */ }
  }
  const toggleDialogStar = async (dlg: DialogView): Promise<void> => {
    setCardMenu(null)
    if (starBusyMap[dlg.dir]) return
    const nextStarred = dlg.starred !== true
    const optimisticAt = nextStarred ? new Date().toISOString() : undefined
    setStarBusyMap((prev) => ({ ...prev, [dlg.dir]: true }))
    setDialogs((prev) => prev.map((item) => (
      item.dir === dlg.dir
        ? { ...item, starred: nextStarred, ...(optimisticAt != null ? { starredAt: optimisticAt } : { starredAt: undefined }) }
        : item
    )))
    try {
      const j = await apiPost<{ ok?: boolean; error?: string; starred?: boolean; starredAt?: string }>(API + '/dialog/meta', {
        dialog: dlg.dir,
        starred: nextStarred,
      })
      if (j.ok !== true) {
        setDialogs((prev) => prev.map((item) => (item.dir === dlg.dir ? { ...item, starred: dlg.starred, starredAt: dlg.starredAt } : item)))
        props.toast(String(j.error ?? '更新星标状态失败'))
        return
      }
      props.toast(nextStarred ? '★ 已设为星标置顶：' + dlg.name : '已取消星标：' + dlg.name)
    } catch (e) {
      setDialogs((prev) => prev.map((item) => (item.dir === dlg.dir ? { ...item, starred: dlg.starred, starredAt: dlg.starredAt } : item)))
      props.toast('更新星标失败：' + (e instanceof Error ? e.message : String(e)))
    } finally {
      setStarBusyMap((prev) => {
        const next = { ...prev }
        delete next[dlg.dir]
        return next
      })
    }
  }
  const openCategoryDialog = (dlg: DialogView): void => {
    setCardMenu(null)
    setCatErr('')
    setCatVal(normalizeHomeCategory(dlg.category))
    setCatDlg(dlg)
  }
  const submitCategory = async (overrideVal?: string): Promise<void> => {
    const d = catDlg
    if (d == null || catBusy) return
    const norm = normalizeHomeCategory(overrideVal !== undefined ? overrideVal : catVal)
    if (norm === normalizeHomeCategory(d.category)) {
      setCatDlg(null)
      return
    }
    setCatBusy(true)
    setCatErr('')
    try {
      const j = await apiPost<{ ok?: boolean; error?: string; category?: string }>(API + '/dialog/meta', {
        dialog: d.dir,
        category: norm,
      })
      if (j.ok !== true) {
        setCatErr(String(j.error ?? '保存项目分类失败'))
        return
      }
      const savedCat = normalizeHomeCategory(j.category ?? norm)
      setDialogs((prev) => prev.map((item) => (
        item.dir === d.dir ? { ...item, ...(savedCat !== '' ? { category: savedCat } : { category: undefined }) } : item
      )))
      if (catFilter !== '__all__' && catFilter !== '__starred__' && catFilter !== '__uncategorized__' && catFilter !== savedCat) {
        const remaining = dialogs.filter((item) => item.dir !== d.dir && normalizeHomeCategory(item.category) === catFilter).length
        if (remaining === 0) setCatFilter('__all__')
      }
      setCatDlg(null)
      props.toast(savedCat !== '' ? `已将「${d.name}」归入分类「${savedCat}」` : `已清除「${d.name}」的项目分类`)
    } catch (e) {
      setCatErr(e instanceof Error ? e.message : String(e))
    } finally {
      setCatBusy(false)
    }
  }

  const saveCustomCats = (next: string[]): void => {
    const clean = [...new Set(next.map((x) => normalizeHomeCategory(x)).filter((x) => x !== ''))]
    setCustomCats(clean)
    try {
      if (typeof localStorage !== 'undefined') localStorage.setItem('sw-home-custom-cats', JSON.stringify(clean))
    } catch { /* ignore */ }
  }
  const saveCatOrder = (next: string[]): void => {
    const clean = [...new Set(next.map((x) => normalizeHomeCategory(x)).filter((x) => x !== ''))]
    setCatOrder(clean)
    try {
      if (typeof localStorage !== 'undefined') localStorage.setItem('sw-home-cat-order', JSON.stringify(clean))
    } catch { /* ignore */ }
  }
  const toggleCollapseCat = (catKey: string): void => {
    setCollapsedCats((prev) => {
      const next = { ...prev, [catKey]: !prev[catKey] }
      if (!next[catKey]) delete next[catKey]
      try {
        if (typeof localStorage !== 'undefined') localStorage.setItem('sw-home-collapsed-cats', JSON.stringify(next))
      } catch { /* ignore */ }
      return next
    })
  }
  const assignDialogCategoryQuick = async (dlg: DialogView, targetCatRaw: string): Promise<void> => {
    const norm = normalizeHomeCategory(targetCatRaw)
    const prevCat = normalizeHomeCategory(dlg.category)
    if (norm === prevCat) return
    setDialogs((prev) => prev.map((item) => (
      item.dir === dlg.dir ? { ...item, ...(norm !== '' ? { category: norm } : { category: undefined }) } : item
    )))
    try {
      const j = await apiPost<{ ok?: boolean; error?: string; category?: string }>(API + '/dialog/meta', {
        dialog: dlg.dir,
        category: norm,
      })
      if (j.ok !== true) {
        setDialogs((prev) => prev.map((item) => (
          item.dir === dlg.dir ? { ...item, ...(prevCat !== '' ? { category: prevCat } : { category: undefined }) } : item
        )))
        props.toast(String(j.error ?? '更新项目分类失败'))
        return
      }
      props.toast(norm !== '' ? `已将「${dlg.name}」移入「${norm}」分栏` : `已将「${dlg.name}」移回未分类`)
    } catch (e) {
      setDialogs((prev) => prev.map((item) => (
        item.dir === dlg.dir ? { ...item, ...(prevCat !== '' ? { category: prevCat } : { category: undefined }) } : item
      )))
      props.toast('更新项目分类失败：' + (e instanceof Error ? e.message : String(e)))
    }
  }
  const openCreateWithCategory = (prefillCat?: string): void => {
    setCreateErr('')
    const explicit = prefillCat !== undefined ? normalizeHomeCategory(prefillCat) : undefined
    setCreateCategory(
      explicit !== undefined
        ? explicit
        : (catFilter !== '__all__' && catFilter !== '__starred__' && catFilter !== '__uncategorized__' ? catFilter : ''),
    )
    setCreateOpen(true)
  }
  const openCreate = (): void => {
    openCreateWithCategory()
  }

  const cur: ScenarioView | null = scenarios.length === 0 ? null : (scenarios[Math.min(sel, scenarios.length - 1)] ?? null)

  /** 首页点击「场景管理」一键直达 ScenarioEditor 工作台（0 场景时直接打开新建场景弹窗） */
  const openScenarioManager = (preferredScenarioName?: string): void => {
    if (scenarios.length === 0) {
      setNewScn(true)
      return
    }
    const want = String(preferredScenarioName ?? '').trim().toLowerCase()
    const byName = want !== ''
      ? scenarios.find((s) => s.name.trim().toLowerCase() === want || s.name.toLowerCase().includes(want))
      : undefined
    const target = byName ?? scenarios.find((s) => s.dir === lastScnDirRef.current) ?? cur ?? scenarios[0]
    lastScnDirRef.current = target.dir
    setEditingScn(target)
  }

  // Prompt 202：顶层工作台助手完成建项目/改库后自动刷新首页项目列表
  useEffect(() => {
    const seq = props.refreshSeq ?? 0
    if (seq > lastRefreshSeqRef.current) {
      lastRefreshSeqRef.current = seq
      void load()
    }
  }, [props.refreshSeq])

  // Prompt 202：响应来自顶层工作台助手的 open_manager 跳转请求，直达对应全局管理弹层
  useEffect(() => {
    const req = props.openManagerReq
    if (req == null || req.seq <= lastHandledMgrSeqRef.current) return
    if ((req.manager === 'scenarios' || req.manager === 'nodes') && loading) return
    lastHandledMgrSeqRef.current = req.seq
    void load()
    if (req.manager === 'scenarios') {
      openScenarioManager(req.scenario)
    } else if (req.manager === 'nodes') {
      const want = String(req.scenario ?? '').trim().toLowerCase()
      if (want !== '') {
        const idx = scenarios.findIndex((s) => s.name.trim().toLowerCase() === want || s.name.toLowerCase().includes(want))
        if (idx >= 0) setSel(idx)
      }
      setLibMgrFocusKey(String(req.nodeKey ?? '').trim())
      setLibMgr(true)
    } else if (req.manager === 'covers') {
      setCoverLibFocusId(String(req.coverId ?? '').trim())
      setCoverLib(true)
    } else if (req.manager === 'formats') {
      setFormatLib(true)
    } else if (req.manager === 'deliverables') {
      setDeliverableLib(true)
    }
  }, [props.openManagerReq, loading, scenarios])

  /**
   * 2026-11-24：新建项目（只有这一条路）—— 建目录 + 建板，不再碰工作区。
   */
  const create = async (): Promise<void> => {
    const n = name.trim()
    if (cur == null) { setCreateErr('还没有可用场景：先在场景根目录放一个含 scenario.json 的场景包'); return }
    const effective = n
    if (effective === '') { setCreateErr('先给项目起个名字'); return }
    setBusy(true); setCreateErr('')
    try {
      // v0.25.0：不再有"板型"概念 —— 新项目一律走"场景框架 + 节点库"（不传 preset）
      // 2026-11-24：仍传 workspaceMode:'new'（目录 = <projectRoot>/<项目名>），但服务端已不再注册工作区
      const r = await fetch(API + '/dialog/create', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: effective, scenario: cur.name, workspaceMode: 'new', ...(normalizeHomeCategory(createCategory) !== '' ? { category: normalizeHomeCategory(createCategory) } : {}) }),
      })
      const j = await bodyOf<DialogCreateResponse & { error?: string }>(r)
      if (!r.ok || j.ok !== true) { setCreateErr(j.error ?? ('HTTP ' + String(r.status))); return }
      setCreateOpen(false)
      props.onOpen(j.dir, effective)
    } catch (e) {
      setCreateErr(e instanceof Error ? e.message : String(e))
    } finally { setBusy(false) }
  }

  /**
   * v0.26.3：删项目板（不动目录/文件/工作区）。跑着的项目服务端回 409，先把错误原文显示出来。
   */
  const removeDialog = async (): Promise<void> => {
    const d = delDlg
    if (d == null || delBusy) return
    const withFolder = delFolder
    const withCloud = delCloud && cloudAuto.connected
    setDelBusy(true); setDelErr('')
    try {
      const j = await apiPost<{
        ok?: boolean
        error?: string
        deletedFolder?: boolean
        deletedCloud?: boolean
        cloudDeleteWarning?: string
      }>(
        API + '/dialog/delete',
        { dialog: d.dir, deleteFolder: withFolder, ...(withCloud ? { deleteCloud: true } : {}) },
      )
      if (j.ok !== true) { setDelErr(String(j.error ?? '请求失败')); return }
      setDelDlg(null)
      setDelFolder(false)
      setDelCloud(false)
      const cloudNote = j.cloudDeleteWarning
        ? '（' + j.cloudDeleteWarning + '）'
        : (withCloud ? (j.deletedCloud ? '（已同步移除 OneDrive 云端备份）' : '（云端无对应备份）') : '')
      props.toast(
        (j.deletedFolder === true
          ? '已彻底删除项目与本地文件夹：' + d.name
          : '已删除项目：' + d.name + '（本地文件与素材已保留）') + cloudNote,
      )
      await load()
    } catch (e) {
      setDelErr(e instanceof Error ? e.message : String(e))
    } finally { setDelBusy(false) }
  }
  /**
   * 2026-11-24：新建场景后回填选中的场景（原样保留）。
   */
  const onScenarioCreated = async (dir: string, scnName: string, copied: number, skipped: number): Promise<void> => {
    const list = await load()
    const hit = list.find((s) => s.dir === dir)
    const i = list.findIndex((s) => s.dir === dir)
    if (i >= 0) setSel(i)
    props.toast('已新建场景「' + scnName + '」：' + dir
      + '（复制 ' + String(copied) + ' 个文件' + (skipped > 0 ? '，跳过 ' + String(skipped) + ' 个' : '') + '）')
    // v0.45.0：复制完直接进结构编辑 —— 新场景不能只改名，要能把章/节改出来
    if (hit != null) {
      lastScnDirRef.current = hit.dir
      setEditingScn(hit)
    }
  }

  /** v0.25.0：删除场景包（整目录，不可恢复）。只允许删场景根目录内的场景包，服务端已做越界校验。 */
  const deleteScenario = async (): Promise<void> => {
    const s = scnDel
    if (s == null || busy) return
    // 2026-11-24：至少留一个场景（服务端 409 是兜底，这里先拦住，不白跑一次请求）
    if (scenarios.length <= 1) { setScnDelErr('至少要保留一个场景：这是最后一个，不能删除'); return }
    const bound = boundDialogsOfScenario(s, dialogs)
    if (bound.length > 0) {
      setScnDelErr('仍有 ' + String(bound.length) + ' 个项目绑定此场景（' + bound.map((p) => p.name).join('、') + '），请先解绑或删除对应项目')
      return
    }
    setBusy(true); setScnDelErr('')
    try {
      const j = await apiPost<Record<string, unknown>>(API + '/scenario/delete', { dir: s.dir })
      if (j.ok !== true) { setScnDelErr(String(j.error ?? '请求失败')); return }
      setScnDel(null)
      props.toast('已删除场景「' + s.name + '」：' + s.dir)
      const list = await load()
      if (editingScn != null && editingScn.dir === s.dir) {
        const next = list[0] ?? null
        lastScnDirRef.current = next?.dir ?? ''
        setEditingScn(next)
      }
    } catch (e) {
      setScnDelErr(e instanceof Error ? e.message : String(e))
    } finally { setBusy(false) }
  }

  /**
   * 打开首页「池子」弹窗（2026-11-24，老板：这个配置挪到首页）。
   * 一次读全部项目（GET /slots），每行预填生效值；保存逐项目 POST /slots（下一波生效）。
   */
  const openPools = async (): Promise<void> => {
    setPoolOpen(true)
    setPoolLoading(true)
    setPoolBusy(false)
    setPoolErr('')
    setPoolDefaults(null)
    setPoolRows([])
    try {
      const j = await apiGet<{
        ok?: boolean
        defaults?: { write: number; review: number; host: number }
        projects?: Array<{ dir: string; name: string; slots: { write: number; review: number; host: number } }>
        error?: string
      }>(API + '/slots')
      if (j.ok !== true) { setPoolErr(String(j.error ?? '读取并发配置失败')); return }
      setPoolDefaults(j.defaults ?? null)
      const rows = (Array.isArray(j.projects) ? j.projects : []).map((p) => ({
        dir: p.dir,
        name: p.name,
        write: String(p.slots?.write ?? ''),
        review: String(p.slots?.review ?? ''),
        host: String(p.slots?.host ?? ''),
      }))
      setPoolRows(rows)
      const base: Record<string, { write: string; review: string; host: string }> = {}
      for (const r of rows) base[r.dir] = { write: r.write, review: r.review, host: r.host }
      setPoolBase(base)
    } catch (e) {
      setPoolErr(e instanceof Error ? e.message : String(e))
    } finally {
      setPoolLoading(false)
    }
  }

  const savePools = async (): Promise<void> => {
    if (poolBusy) return
    // 先把所有行校验一遍，别写一半再报错
    for (const row of poolRows) {
      for (const key of ['write', 'review', 'host'] as const) {
        const v = row[key].trim()
        if (v === '') continue
        if (!/^\d+$/.test(v) || Number(v) < 1 || Number(v) > 64) {
          setPoolErr('「' + row.name + '」的' + (key === 'write' ? '写手' : key === 'review' ? '审稿' : '宿主') + '槽要填 1–64 的整数（或留空跟随插件配置）')
          return
        }
      }
    }
    setPoolBusy(true)
    setPoolErr('')
    const num = (v: string): number | null => (v.trim() === '' ? null : Number(v))
    let ok = 0
    let failed = 0
    let unchanged = 0
    for (const row of poolRows) {
      const base = poolBase[row.dir] ?? { write: '', review: '', host: '' }
      const patch: Partial<Record<'write' | 'review' | 'host', number | null>> = {}
      for (const key of ['write', 'review', 'host'] as const) {
        if (row[key] === base[key]) continue
        patch[key] = num(row[key])
      }
      if (Object.keys(patch).length === 0) { unchanged += 1; continue }
      try {
        const j = await apiPost<{ ok?: boolean; error?: string }>(API + '/slots', { dialog: row.dir, slots: patch })
        if (j.ok === true) ok += 1
        else failed += 1
      } catch { failed += 1 }
    }
    setPoolBusy(false)
    if (ok === 0 && failed === 0) {
      props.toast('并发设置没有改动')
      setPoolOpen(false)
      return
    }
    props.toast('并发调整已保存 ' + String(ok) + ' 个项目'
      + (failed > 0 ? '，' + String(failed) + ' 个失败' : '')
      + (unchanged > 0 ? '（' + String(unchanged) + ' 个没改）' : '')
      + '，下一波生效')
    if (failed > 0) setPoolErr(String(failed) + ' 个项目保存失败：数字要 1–64；项目被删/挪走也会失败')
    else setPoolOpen(false)
  }

  // v0.45.1：场景编辑改成弹窗（从「场景管理」里点「编辑结构」进入），不再整页替换入口屏

  // 场景筛选选项：基于全量项目统计数量，有项目场景优先、0 项目场景置灰排后
  const scenarioFilterOpts = useMemo(
    () => buildScenarioFilterOptions(scenarios, dialogs),
    [scenarios, dialogs],
  )

  const showScenarioFilter = scenarios.length > 0 || scenarioFilterOpts.length > 1
  const activeScnOpt = scnFilter === '__all__'
    ? null
    : (scenarioFilterOpts.find((o) => o.value === scnFilter) ?? null)

  const catSummary = useMemo(() => buildCategoryFilterSummary(dialogs, customCats), [dialogs, customCats])
  useEffect(() => {
    if ((!scnMenuOpen && !catMenuOpen && !sortMenuOpen) || typeof document === 'undefined') return
    const onDown = (e: MouseEvent): void => {
      const t = e.target as Node | null
      if (scnMenuOpen && !(t != null && scnWrapRef.current?.contains(t))) setScnMenuOpen(false)
      if (catMenuOpen && !(t != null && catWrapRef.current?.contains(t))) setCatMenuOpen(false)
      if (sortMenuOpen && !(t != null && sortWrapRef.current?.contains(t))) setSortMenuOpen(false)
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        setScnMenuOpen(false)
        setCatMenuOpen(false)
        setSortMenuOpen(false)
      }
    }
    document.addEventListener('mousedown', onDown, true)
    document.addEventListener('keydown', onKey, true)
    return () => {
      document.removeEventListener('mousedown', onDown, true)
      document.removeEventListener('keydown', onKey, true)
    }
  }, [scnMenuOpen, catMenuOpen, sortMenuOpen])
  const qNorm = searchQ.trim().toLowerCase()
  const filteredDialogs = useMemo(
    () => filterAndSortHomeDialogs(dialogs, { scnFilter, catFilter, searchQ, sortBy, todoDirs: todoCtrl.todoDirsSet }),
    [dialogs, scnFilter, catFilter, searchQ, sortBy, todoCtrl.todoDirsSet],
  )
  const hasSearchOrScnFilter = qNorm !== '' || scnFilter !== '__all__'
  const hasFilter = hasSearchOrScnFilter || catFilter !== '__all__'
  const categoryGroups = useMemo(
    () => groupHomeDialogsByCategory(filteredDialogs, {
      sortBy,
      customCategories: customCats,
      categoryOrder: catOrder,
      catFilter,
      hasActiveSearchOrScenario: hasSearchOrScnFilter,
    }),
    [filteredDialogs, sortBy, customCats, catOrder, catFilter, hasSearchOrScnFilter],
  )
  const namedGroupKeys = useMemo(
    () => categoryGroups.filter((g) => !g.isUncategorized).map((g) => g.key),
    [categoryGroups],
  )
  const moveCategoryOrder = (catName: string, delta: -1 | 1): void => {
    const base = [...namedGroupKeys]
    for (const c of catSummary.categories) {
      if (!base.includes(c.value)) base.push(c.value)
    }
    const idx = base.indexOf(catName)
    const targetIdx = idx + delta
    if (idx < 0 || targetIdx < 0 || targetIdx >= base.length) return
    const swapped = [...base]
    const tmp = swapped[idx]
    swapped[idx] = swapped[targetIdx]
    swapped[targetIdx] = tmp
    saveCatOrder(swapped)
  }
  const clearFilter = (): void => { setSearchQ(''); setScnFilter('__all__'); setCatFilter('__all__') }
  const activeCatLabel = catFilter === '__all__'
    ? '全部分类'
    : catFilter === '__starred__'
      ? '星标项目'
      : catFilter === '__has_todo__'
        ? '有关联待办'
        : catFilter === '__uncategorized__'
        ? '未分类'
        : catFilter
  const sortLabelMap: Record<HomeSortMode, string> = {
    starred_recent: '星标优先',
    recent: '最近更新',
    name: '项目名称',
    progress: '完成进度',
  }

  // 简洁单色 16px 导航图标
  const navIcon = (pathD: string): unknown => h('span', { className: 'sw-home-ic', 'aria-hidden': true },
    h('svg', { width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round' },
      h('path', { d: pathD }),
    ),
  )

  const mk = buildMark(build)
  const cloudBtnTitle = formatCloudButtonTitle({
    connected: cloudAuto.connected,
    tone: cloudToneOfAutoState(cloudAuto),
    lastSyncAt: cloudAuto.lastSyncAt ? fmtLocalFull(cloudAuto.lastSyncAt) : null,
    autoSync: cloudAuto.autoSync,
    currentAction: cloudAuto.currentAction,
    pendingCount: cloudAuto.pendingProjects.length + (cloudAuto.pendingAssets ? 1 : 0),
    conflictCount: cloudAuto.conflicts.length,
    lastError: cloudAuto.lastError,
  })
  const cloudDotCls = cloudDotClass(cloudToneOfAutoState(cloudAuto))
  const openCloudModal = (): void => { cloudPulledRef.current = false; setCloudOpen(true) }
  const topbarMoreItems: HomeTopbarMoreItem[] = [
    { id: 'scenarios', label: '场景管理', iconPath: 'M2.5 4.5h11M2.5 8h11M2.5 11.5h7', badge: String(scenarios.length), disabled: loading, title: '场景管理：编辑场景章节结构与前置依赖，或新建/删除场景', onClick: () => openScenarioManager() },
    { id: 'nodes', label: '节点管理', iconPath: 'M3 3h4v4H3V3Zm6 0h4v4H9V3ZM3 9h4v4H3V9Zm6 0h4v4H9V9Z', disabled: loading, title: '节点管理：浏览/编辑全局节点配置（影响所有项目）', onClick: () => setLibMgr(true) },
    { id: 'kb', label: '知识库', iconPath: 'M3.5 2.5h8.5a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H3.5a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1Zm2 3h5.5M5.5 8h5.5M5.5 10.5h3.5', title: '全局知识库：跨项目沉淀与管理政务云现状、业主概况、政策依据及台账表格（支持上传 Word/PDF/Excel 解析与云同步）', onClick: () => setKbLibOpen(true) },
    { id: 'originals', label: '原件管理', iconPath: 'M3.5 2.5h6l3 3v8a1 1 0 0 1-1 1h-8a1 1 0 0 1-1-1v-10a1 1 0 0 1 1-1Zm5.5 0v3.5h3.5M5.5 9h5', tabletOverflow: true, title: '全局原件管理：跨项目原样归档 PDF 红头文件、资质扫描件、高清拓扑图与各类原始文件（支持在线预览、一键转入知识库与云同步）', onClick: () => setOrigLibOpen(true) },
    { id: 'covers', label: '封面管理', iconPath: 'M3.5 2.5h9a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1Zm2 3.5h5M5.5 8.5h3.5', tabletOverflow: true, title: '封面管理：导入 Word 封面、渲染直编/分栏编辑模板与删除（跨所有项目共用）', onClick: () => setCoverLib(true) },
    { id: 'formats', label: '格式管理', iconPath: 'M3.5 3h9M8 3v10M5.5 13h5', title: '格式管理：配置全局合稿格式、从 Word 提取参数与实时预览（跨所有项目共用）', onClick: () => setFormatLib(true) },
    { id: 'deliverables', label: '配套材料', iconPath: 'M4 2.5h6l3 3v8a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-10a1 1 0 0 1 1-1Zm5.5 0v3.5H13M5.5 8.5h5M5.5 11h3.5', tabletOverflow: true, title: '配套材料管理：跨项目模板库，支持导入 Word、可视化直编与复用', onClick: () => setDeliverableLib(true) },
    { id: 'transfer', label: '迁移交接', iconPath: 'M3 5.5h9.5M10 3l2.5 2.5L10 8M13 10.5H3.5M6 8l-2.5 2.5L6 13', tabletOverflow: true, title: '场景包与项目交接包 .zip 导入导出（支持 dry-run 红字对比三选一）', onClick: () => setTransferOpen(true) },
    { id: 'billing', label: 'AI 账单', iconPath: 'M3 3.5h10v9H3v-9Zm2.5 3h5M5.5 9h3.5', title: 'AI 账单：查看全工作台章节生成、AI 审查、会话、润色与 PPT 折算费用及缓存节省', onClick: () => setBillingOpen(true) },
    { id: 'pools', label: '并发设置', iconPath: 'M3 4.5h10M3 8h10M3 11.5h10M6 3v3M10.5 6.5v3M7.5 10v3', tabletOverflow: true, disabled: loading || dialogs.length === 0, title: dialogs.length === 0 ? '先建一个项目' : '并发设置：写手 / 审稿 / 宿主三个槽（存各项目设置，下一波生效）', onClick: () => { void openPools() } },
  ]

  return h('div', { className: 'sw-entry' },
    // 顶部单行导航栏（不与宿主左侧栏冲突）
    h('header', { className: 'sw-home-topbar', 'aria-label': '工作台导航' },
      h('div', { className: 'sw-home-topbar-l' },
        h('span', { className: 'sw-home-brand-t' }, '方案工作台'),
        h('span', {
          className: 'sw-home-ver',
          title: mk == null
            ? '改了没生效时先看这里：构建时间变了才算重新打包（tsdown）；时间没变 = 没构建，变了还看不到 = 浏览器缓存（Ctrl+F5）'
            : mk.title,
        }, mk == null ? '构建信息读取中…' : mk.text),
      ),
      h('nav', { className: 'sw-home-topbar-r', 'aria-label': '全局配置' },
        h('button', {
          type: 'button',
          className: 'sw-home-navbtn',
          disabled: loading,
          title: '场景管理：编辑场景章节结构与前置依赖，或新建/删除场景',
          onClick: () => openScenarioManager(),
        },
          navIcon('M2.5 4.5h11M2.5 8h11M2.5 11.5h7'),
          h('span', null, '场景管理'),
          h('span', { className: 'sw-home-cnt' }, String(scenarios.length)),
        ),
        h('button', {
          type: 'button',
          className: 'sw-home-navbtn',
          disabled: loading,
          title: '节点管理：浏览/编辑全局节点配置（影响所有项目）',
          onClick: () => setLibMgr(true),
        },
          navIcon('M3 3h4v4H3V3Zm6 0h4v4H9V3ZM3 9h4v4H3V9Zm6 0h4v4H9V9Z'),
          h('span', null, '节点管理'),
        ),
        h('button', {
          type: 'button',
          className: 'sw-home-navbtn',
          title: '全局知识库：跨项目沉淀与管理政务云现状、业主概况、政策依据及台账表格（支持上传 Word/PDF/Excel 解析与云同步）',
          onClick: () => setKbLibOpen(true),
        },
          navIcon('M3.5 2.5h8.5a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H3.5a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1Zm2 3h5.5M5.5 8h5.5M5.5 10.5h3.5'),
          h('span', null, '知识库'),
        ),
        h('button', {
          type: 'button',
          className: 'sw-home-navbtn is-tablet-overflow',
          title: '全局原件管理：跨项目原样归档 PDF 红头文件、资质扫描件、高清拓扑图与各类原始文件（支持在线预览、一键转入知识库与云同步）',
          onClick: () => setOrigLibOpen(true),
        },
          navIcon('M3.5 2.5h6l3 3v8a1 1 0 0 1-1 1h-8a1 1 0 0 1-1-1v-10a1 1 0 0 1 1-1Zm5.5 0v3.5h3.5M5.5 9h5'),
          h('span', null, '原件管理'),
        ),
        h('button', {
          type: 'button',
          className: 'sw-home-navbtn is-tablet-overflow',
          title: '封面管理：导入 Word 封面、渲染直编/分栏编辑模板与删除（跨所有项目共用）',
          onClick: () => setCoverLib(true),
        },
          navIcon('M3.5 2.5h9a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1Zm2 3.5h5M5.5 8.5h3.5'),
          h('span', null, '封面管理'),
        ),
        h('button', {
          type: 'button',
          className: 'sw-home-navbtn',
          title: '格式管理：配置全局合稿格式、从 Word 提取参数与实时预览（跨所有项目共用）',
          onClick: () => setFormatLib(true),
        },
          navIcon('M3.5 3h9M8 3v10M5.5 13h5'),
          h('span', null, '格式管理'),
        ),
        h('button', {
          type: 'button',
          className: 'sw-home-navbtn is-tablet-overflow',
          title: '配套材料管理：跨项目模板库，支持导入 Word、可视化直编与复用',
          onClick: () => setDeliverableLib(true),
        },
          navIcon('M4 2.5h6l3 3v8a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-10a1 1 0 0 1 1-1Zm5.5 0v3.5H13M5.5 8.5h5M5.5 11h3.5'),
          h('span', null, '配套材料'),
        ),
        h('button', {
          type: 'button',
          className: 'sw-home-navbtn is-tablet-overflow',
          title: '场景包与项目交接包 .zip 导入导出（支持 dry-run 红字对比三选一）',
          onClick: () => setTransferOpen(true),
        },
          navIcon('M3 5.5h9.5M10 3l2.5 2.5L10 8M13 10.5H3.5M6 8l-2.5 2.5L6 13'),
          h('span', null, '迁移交接'),
        ),
        h('button', {
          type: 'button',
          className: 'sw-home-navbtn',
          title: 'AI 账单：查看全工作台章节生成、AI 审查、会话、润色与 PPT 折算费用及缓存节省',
          onClick: () => setBillingOpen(true),
        },
          navIcon('M3 3.5h10v9H3v-9Zm2.5 3h5M5.5 9h3.5'),
          h('span', null, 'AI 账单'),
        ),
        h('button', {
          type: 'button',
          className: 'sw-home-navbtn sw-home-cloudbtn',
          title: cloudBtnTitle,
          onClick: openCloudModal,
        },
          h('span', { className: 'sw-home-ic sw-home-ic-wrap', 'aria-hidden': true },
            cloudIconSvg(16),
            cloudAuto.connected ? h('span', { className: cloudDotCls }) : null,
          ),
          h('span', null, cloudAuto.syncing ? '同步中…' : '云同步'),
        ),
        h('button', {
          type: 'button',
          className: 'sw-home-navbtn is-tablet-overflow',
          disabled: loading || dialogs.length === 0,
          title: dialogs.length === 0
            ? '先建一个项目'
            : '并发设置：写手 / 审稿 / 宿主三个槽（存各项目设置，下一波生效）',
          onClick: () => { void openPools() },
        },
          navIcon('M3 4.5h10M3 8h10M3 11.5h10M6 3v3M10.5 6.5v3M7.5 10v3'),
          h('span', null, '并发设置'),
        ),
        h(HomeTopbarMoreMenu, { items: topbarMoreItems, mode: 'tablet' }),
        props.onChangeThemePref != null
          ? h(ThemeModePicker, {
            pref: props.themePref ?? 'auto',
            effectiveMode: props.themeMode ?? 'light',
            hostDark: props.hostDark,
            variant: 'home-nav',
            onChange: props.onChangeThemePref,
          })
          : null,
      ),
      h(HomeTopbarMobileQuick, {
        cloudConnected: cloudAuto.connected,
        cloudSyncing: cloudAuto.syncing,
        cloudDotCls,
        cloudTitle: cloudBtnTitle,
        onOpenCloud: openCloudModal,
        themePref: props.themePref,
        themeMode: props.themeMode,
        hostDark: props.hostDark,
        onChangeThemePref: props.onChangeThemePref,
        items: topbarMoreItems,
      }),
    ),
    // 主工作区（左待办 · 中项目 · 右便签独立三栏布局，支持左右互换与各自独立收起/抽屉）
    h('main', { ref: homeMainRef, className: 'sw-home-main' },
      (() => {
        const leftOpen = todoCtrl.todoSide === 'left' ? !todoCtrl.todoCollapsed : !memoCtrl.memoCollapsed
        const rightOpen = todoCtrl.todoSide === 'left' ? !memoCtrl.memoCollapsed : !todoCtrl.todoCollapsed
        const mainWidthCls = leftOpen && rightOpen ? ' has-both-sides' : (leftOpen || rightOpen ? ' has-one-side' : '')
        const gridCls = 'sw-home-grid' + (leftOpen ? ' has-left-col' : '') + (rightOpen ? ' has-right-col' : '')
        const openProj = (dir: string, nm: string): void => props.onOpen(dir, nm)
        const leftMount = todoCtrl.todoSide === 'left'
          ? renderHomeTodoSideMount(todoCtrl, dialogs, openProj, memoCtrl.handleSaveTodoAsMemo)
          : renderHomeMemoSideMount(memoCtrl, dialogs, openProj, todoCtrl.toggleTodoSide)
        const rightMount = todoCtrl.todoSide === 'left'
          ? renderHomeMemoSideMount(memoCtrl, dialogs, openProj, todoCtrl.toggleTodoSide)
          : renderHomeTodoSideMount(todoCtrl, dialogs, openProj, memoCtrl.handleSaveTodoAsMemo)
        return h('div', { className: 'sw-home-main-in' + mainWidthCls },
          cloudAuto.connected && cloudAuto.conflicts.length > 0 && cloudConflictDismissSig !== conflictSignatureOf(cloudAuto.conflicts)
            ? h('div', { className: 'sw-cs-conflict-bar', role: 'status', style: { marginTop: 0, marginBottom: '12px' } },
              h('span', { className: 'sw-cs-conflict-bar-txt' }, formatConflictSummary(cloudAuto.conflicts)),
              h('div', { className: 'sw-cs-conflict-bar-acts' },
                h('button', {
                  type: 'button',
                  className: 'sw-mini',
                  onClick: () => { cloudPulledRef.current = false; setCloudOpen(true) },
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
          h('div', { className: gridCls },
            leftMount,
            h('div', { className: 'sw-home-proj-col' },
        h('div', { className: 'sw-home-head' },
          h('div', { className: 'sw-home-head-l' },
            h('h1', { className: 'sw-home-h1' }, '我的项目'),
            h('span', { className: 'sw-home-stat' }, '共 ' + String(dialogs.length) + ' 个项目'),
          ),
          h('div', { className: 'sw-home-acts' },
            renderHomeTodoRestoreBtn(todoCtrl),
            renderHomeMemoRestoreBtn(memoCtrl),
            h('button', {
              type: 'button',
              className: 'sw-btn',
              disabled: busy,
              title: '导入已有 .docx / .md / .txt 方案，按原文档目录直接建项目（不绑场景）',
              onClick: () => setImportProjOpen(true),
            }, h(UiIcon, { name: 'upload' }), h('span', { className: 'sw-home-act-full' }, '导入已有方案'), h('span', { className: 'sw-home-act-short' }, '导入')),
            h('button', {
              type: 'button',
              className: 'sw-btn pri sw-create-go',
              disabled: busy,
              title: projectRoot === '' ? '在项目根目录下新建同名目录' : '目录：' + projectRoot + '\\<项目名>',
              onClick: openCreate,
            }, h(UiIcon, { name: 'plus' }), h('span', { className: 'sw-home-act-full' }, '新建项目'), h('span', { className: 'sw-home-act-short' }, '新建')),
          ),
        ),
        loadErr === '' ? null : h('div', { className: 'sw-warn' }, '读场景 / 项目列表失败：' + loadErr),
        scanErrors.length === 0
          ? null
          : h('div', { className: 'sw-warn' }, '场景扫描告警：' + scanErrors.slice(0, 2).map((x) => x.dir + ' — ' + x.error).join('；')),
        dialogs.length === 0
          ? null
          : h('div', { className: 'sw-home-filterbar' },
            /* 场景 + 分类/星标 合并单一下拉筛选 */
            (() => {
              const hasDropFilter = scnFilter !== '__all__' || catFilter !== '__all__'
              const scnTxt = scnFilter === '__all__'
                ? ''
                : (activeScnOpt?.label ?? (scnFilter === '__standalone__' ? '独立导入' : scnFilter))
              const catTxt = catFilter === '__all__' ? '' : activeCatLabel
              const triggerTxt = !hasDropFilter
                ? '筛选：全部'
                : '筛选：' + [catTxt, scnTxt].filter((x) => x !== '').join(' · ')
              const chkEl = h('span', { className: 'sw-home-scn-chk', 'aria-hidden': true }, h(UiIcon, { name: 'check', size: 13.5 }))
              return h('div', { ref: scnWrapRef, className: 'sw-home-scn-wrap' },
                h('button', {
                  type: 'button',
                  className: 'sw-home-scn-trigger' + (hasDropFilter ? ' active' : '') + (scnMenuOpen ? ' open' : ''),
                  'aria-expanded': scnMenuOpen,
                  'aria-haspopup': 'listbox',
                  title: hasDropFilter ? '当前' + triggerTxt : '按分类、星标或编制场景筛选项目',
                  onClick: () => { setScnMenuOpen((v) => !v); setCatMenuOpen(false); setSortMenuOpen(false) },
                },
                  h('span', { className: 'sw-home-scn-lbl' }, triggerTxt),
                  !hasDropFilter
                    ? h('span', { className: 'sw-home-scn-caret', 'aria-hidden': true },
                      h('svg', { width: 11, height: 11, viewBox: '0 0 12 12', fill: 'none', stroke: 'currentColor', strokeWidth: 1.65, strokeLinecap: 'round', strokeLinejoin: 'round' },
                        h('path', { d: 'M2.75 4.5L6 7.75 9.25 4.5' }),
                      ),
                    )
                    : h('span', {
                      role: 'button',
                      tabIndex: 0,
                      className: 'sw-home-scn-clr',
                      'aria-label': '重置筛选',
                      title: '重置为全部项目',
                      onClick: (e: { stopPropagation(): void }) => {
                        e.stopPropagation()
                        setScnFilter('__all__')
                        setCatFilter('__all__')
                        setScnMenuOpen(false)
                      },
                      onKeyDown: (e: { key: string; preventDefault(): void; stopPropagation(): void }) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault()
                          e.stopPropagation()
                          setScnFilter('__all__')
                          setCatFilter('__all__')
                          setScnMenuOpen(false)
                        }
                      },
                    }, '×'),
                ),
                scnMenuOpen
                  ? h('div', { className: 'sw-home-scn-menu sw-home-unified-menu', role: 'listbox', 'aria-label': '筛选项目' },
                    h('button', {
                      type: 'button',
                      role: 'option',
                      'aria-selected': !hasDropFilter,
                      className: 'sw-home-scn-opt' + (!hasDropFilter ? ' on' : ''),
                      onClick: () => { setScnFilter('__all__'); setCatFilter('__all__'); setScnMenuOpen(false) },
                    },
                      h('span', { className: 'sw-home-scn-opt-l' }, h('span', { className: 'sw-home-scn-opt-name' }, '全部项目')),
                      h('span', { className: 'sw-home-scn-opt-r' },
                        h('span', { className: 'sw-home-scn-opt-cnt' }, String(dialogs.length)),
                        !hasDropFilter ? chkEl : null,
                      ),
                    ),
                    h('div', { className: 'sw-home-menu-sep', role: 'separator' }),
                    h('div', { className: 'sw-home-menu-grp' }, '按分类'),
                    h('button', {
                      type: 'button',
                      role: 'option',
                      'aria-selected': catFilter === '__starred__',
                      className: 'sw-home-scn-opt' + (catFilter === '__starred__' ? ' on' : '') + (catSummary.starredCount === 0 ? ' zero' : ''),
                      onClick: () => {
                        setCatFilter(catFilter === '__starred__' ? '__all__' : '__starred__')
                        setScnMenuOpen(false)
                      },
                    },
                      h('span', { className: 'sw-home-scn-opt-l' }, h('span', { className: 'sw-home-scn-opt-name' }, '星标项目')),
                      h('span', { className: 'sw-home-scn-opt-r' },
                        h('span', { className: 'sw-home-scn-opt-cnt' }, String(catSummary.starredCount)),
                        catFilter === '__starred__' ? chkEl : null,
                      ),
                    ),
                    h('button', {
                      type: 'button',
                      role: 'option',
                      'aria-selected': catFilter === '__has_todo__',
                      className: 'sw-home-scn-opt' + (catFilter === '__has_todo__' ? ' on' : '') + (todoCtrl.todoDirsSet.size === 0 ? ' zero' : ''),
                      onClick: () => { setCatFilter(catFilter === '__has_todo__' ? '__all__' : '__has_todo__'); setScnMenuOpen(false) },
                    },
                      h('span', { className: 'sw-home-scn-opt-l' }, h('span', { className: 'sw-home-scn-opt-name' }, '有关联待办')),
                      h('span', { className: 'sw-home-scn-opt-r' }, h('span', { className: 'sw-home-scn-opt-cnt' }, String(todoCtrl.todoDirsSet.size)), catFilter === '__has_todo__' ? chkEl : null),
                    ),
                    ...catSummary.categories.map((opt) => {
                      const selected = catFilter === opt.value
                      return h('button', {
                        key: 'cf-' + opt.value,
                        type: 'button',
                        role: 'option',
                        'aria-selected': selected,
                        className: 'sw-home-scn-opt' + (selected ? ' on' : ''),
                        onClick: () => {
                          setCatFilter(selected ? '__all__' : opt.value)
                          setScnMenuOpen(false)
                        },
                      },
                        h('span', { className: 'sw-home-scn-opt-l' }, h('span', { className: 'sw-home-scn-opt-name' }, opt.label)),
                        h('span', { className: 'sw-home-scn-opt-r' },
                          h('span', { className: 'sw-home-scn-opt-cnt' }, String(opt.count)),
                          selected ? chkEl : null,
                        ),
                      )
                    }),
                    catSummary.categories.length > 0 && catSummary.uncategorizedCount > 0
                      ? h('button', {
                        type: 'button',
                        role: 'option',
                        'aria-selected': catFilter === '__uncategorized__',
                        className: 'sw-home-scn-opt' + (catFilter === '__uncategorized__' ? ' on' : ''),
                        onClick: () => {
                          setCatFilter(catFilter === '__uncategorized__' ? '__all__' : '__uncategorized__')
                          setScnMenuOpen(false)
                        },
                      },
                        h('span', { className: 'sw-home-scn-opt-l' }, h('span', { className: 'sw-home-scn-opt-name' }, '未分类')),
                        h('span', { className: 'sw-home-scn-opt-r' },
                          h('span', { className: 'sw-home-scn-opt-cnt' }, String(catSummary.uncategorizedCount)),
                          catFilter === '__uncategorized__' ? chkEl : null,
                        ),
                      )
                      : null,
                    ...(showScenarioFilter
                      ? [
                        h('div', { key: 'sep-scn', className: 'sw-home-menu-sep', role: 'separator' }),
                        h('div', { key: 'grp-scn', className: 'sw-home-menu-grp' }, '按场景'),
                        ...scenarioFilterOpts.map((opt) => {
                          const selected = scnFilter === opt.value
                          return h('button', {
                            key: 'sf-' + opt.value,
                            type: 'button',
                            role: 'option',
                            'aria-selected': selected,
                            className: 'sw-home-scn-opt' + (selected ? ' on' : '') + (opt.count === 0 ? ' zero' : ''),
                            title: opt.historical ? '该场景包已不在当前场景库中，仅按项目历史记录筛选' : undefined,
                            onClick: () => {
                              setScnFilter(selected ? '__all__' : opt.value)
                              setScnMenuOpen(false)
                            },
                          },
                            h('span', { className: 'sw-home-scn-opt-l' },
                              h('span', { className: 'sw-home-scn-opt-name' }, opt.label),
                              opt.historical ? h('span', { className: 'sw-home-scn-hist' }, '历史') : null,
                            ),
                            h('span', { className: 'sw-home-scn-opt-r' },
                              h('span', { className: 'sw-home-scn-opt-cnt' }, String(opt.count)),
                              selected ? chkEl : null,
                            ),
                          )
                        }),
                      ]
                      : []),
                  )
                  : null,
              )
            })(),
            h('div', { className: 'sw-home-combosearch' },
              h('div', { className: 'sw-home-combo-in' },
                h('span', { className: 'sw-home-combo-ic', 'aria-hidden': true },
                  h('svg', { width: 14, height: 14, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round' },
                    h('circle', { cx: 7, cy: 7, r: 4.8 }),
                    h('path', { d: 'M10.8 10.8L14 14' }),
                  ),
                ),
                h('input', {
                  className: 'sw-home-combo-input',
                  value: searchQ,
                  placeholder: '搜索项目名称…',
                  title: '支持按项目名称、自定义分类或场景关键词搜索',
                  'aria-label': '搜索项目名称或分类',
                  onInput: (e: { target: { value: string } }) => setSearchQ(e.target.value),
                }),
                searchQ === ''
                  ? null
                  : h('button', {
                    type: 'button',
                    className: 'sw-home-search-clr',
                    'aria-label': '清空搜索',
                    title: '清空搜索',
                    onClick: () => setSearchQ(''),
                  }, '×'),
              ),
            ),
            /* 排序方式下拉（默认星标优先，自动靠右对齐） */
            h('div', { ref: sortWrapRef, className: 'sw-home-scn-wrap sw-home-sort-wrap' },
              h('button', {
                type: 'button',
                className: 'sw-home-scn-trigger' + (sortBy !== 'starred_recent' ? ' active' : '') + (sortMenuOpen ? ' open' : ''),
                'aria-expanded': sortMenuOpen,
                'aria-haspopup': 'listbox',
                title: '分栏内项目卡片排序方式：' + sortLabelMap[sortBy],
                onClick: () => { setSortMenuOpen((v) => !v); setScnMenuOpen(false); setCatMenuOpen(false) },
              },
                h('span', { className: 'sw-home-scn-lbl' }, '排序：' + sortLabelMap[sortBy]),
                h('span', { className: 'sw-home-scn-caret', 'aria-hidden': true },
                  h('svg', { width: 11, height: 11, viewBox: '0 0 12 12', fill: 'none', stroke: 'currentColor', strokeWidth: 1.65, strokeLinecap: 'round', strokeLinejoin: 'round' },
                    h('path', { d: 'M2.75 4.5L6 7.75 9.25 4.5' }),
                  ),
                ),
              ),
              sortMenuOpen
                ? h('div', { className: 'sw-home-scn-menu sw-home-sort-menu', role: 'listbox', 'aria-label': '项目排序方式' },
                  ...([
                    ['starred_recent', '星标置顶 · 最近更新'],
                    ['recent', '仅按最近更新'],
                    ['name', '按项目名称'],
                    ['progress', '按完成进度'],
                  ] as ReadonlyArray<[HomeSortMode, string]>).map(([mode, label]) => {
                    const selected = sortBy === mode
                    return h('button', {
                      key: 'sort-' + mode,
                      type: 'button',
                      role: 'option',
                      'aria-selected': selected,
                      className: 'sw-home-scn-opt' + (selected ? ' on' : ''),
                      onClick: () => changeSortBy(mode),
                    },
                      h('span', { className: 'sw-home-scn-opt-l' }, h('span', { className: 'sw-home-scn-opt-name' }, label)),
                      selected ? h('span', { className: 'sw-home-scn-chk', 'aria-hidden': true }, h(UiIcon, { name: 'check', size: 13.5 })) : null,
                    )
                  }),
                )
                : null,
            ),
          ),
        dialogs.length === 0
          ? (!loading && scenarios.length === 0
            ? h('div', { className: 'sw-home-empty' },
              h('div', { className: 'sw-home-empty-t' }, '欢迎使用方案工作台'),
              h('div', { className: 'sw-home-empty-d' }, '你可以从零自建节点库与场景大纲，也可以直接导入已有的场景包（.scenario.zip）或项目交接包（.project.zip）。'),
              h('div', { className: 'sw-home-empty-acts' },
                h('button', {
                  type: 'button',
                  className: 'sw-btn',
                  disabled: busy,
                  onClick: () => setLibMgr(true),
                }, '新建节点'),
                h('button', {
                  type: 'button',
                  className: 'sw-btn pri sw-create-go',
                  disabled: busy,
                  onClick: () => setNewScn(true),
                }, h(UiIcon, { name: 'plus' }), '新建空白场景'),
                h('button', {
                  type: 'button',
                  className: 'sw-btn',
                  disabled: busy,
                  onClick: () => setTransferOpen(true),
                }, h(UiIcon, { name: 'upload' }), '导入已有资产包'),
              ),
            )
            : h('div', { className: 'sw-home-empty' },
              h('div', { className: 'sw-home-empty-t' }, loading ? '正在加载项目…' : '还没有项目，先建一个'),
              h('div', { className: 'sw-home-empty-d' }, '选择一个场景创建新方案项目，或导入已有的 Word / Markdown 方案文档'),
              loading
                ? null
                : h('div', { className: 'sw-home-empty-acts' },
                  h('button', {
                    type: 'button',
                    className: 'sw-btn pri sw-create-go',
                    disabled: busy,
                    onClick: openCreate,
                  }, h(UiIcon, { name: 'plus' }), '新建项目'),
                  h('button', {
                    type: 'button',
                    className: 'sw-btn',
                    disabled: busy,
                    onClick: () => setImportProjOpen(true),
                  }, h(UiIcon, { name: 'upload' }), '导入已有方案'),
                ),
            ))
          : categoryGroups.length === 0
            ? h('div', { className: 'sw-home-empty' },
              h('div', { className: 'sw-home-empty-t' }, '没有匹配的项目'),
              h('div', { className: 'sw-home-empty-d' }, '当前筛选条件下未找到匹配项目，可更换关键词或切换场景筛选'),
              hasFilter
                ? h('div', { className: 'sw-home-empty-acts' },
                  h('button', { type: 'button', className: 'sw-btn', onClick: clearFilter }, '清除筛选'),
                )
                : null,
            )
            : renderHomeCategorySections({
              groups: categoryGroups,
              namedGroupKeys,
              collapsedCats,
              draggingDlgDir,
              dropTargetCatKey,
              starBusyMap,
              cardMenuDir: cardMenu?.dlg.dir ?? '',
              todoCountByDir: todoCtrl.todoCountByDir,
              onQuickAddTodo: todoCtrl.triggerQuickAddForDialog,
              busy,
              hasFilter,
              props,
              onToggleCollapse: toggleCollapseCat,
              onMoveCategoryOrder: moveCategoryOrder,
              onOpenCreateInCategory: (catName) => openCreateWithCategory(catName),
              onOpenManageCategory: (catName) => setCatMgrModal({ mode: 'manage', category: catName }),
              onOpenRenameCategory: (catName) => setCatMgrModal({ mode: 'rename', category: catName }),
              onRemoveOrDissolveCategory: (grp) => {
                if (grp.dialogs.length === 0) {
                  saveCustomCats(customCats.filter((x) => x !== grp.key))
                  saveCatOrder(catOrder.filter((x) => x !== grp.key))
                  if (catFilter === grp.key) setCatFilter('__all__')
                  props.toast(`已移除空分类分栏「${grp.label}」`)
                } else {
                  setCatMgrModal({ mode: 'dissolve', category: grp.key })
                }
              },
              onOpenCreateCategoryModal: (preselectedDirs) => setCatMgrModal({ mode: 'create', preselectedDirs }),
              onOpenBatchClassifyUncat: () => setCatMgrModal({
                mode: 'create',
                initialName: catSummary.categories[0]?.value ?? '',
              }),
              onOpenCardMenu: (dlg, rawX, rawY, alignRight) => {
                if (alignRight && cardMenu?.dlg.dir === dlg.dir) {
                  setCardMenu(null)
                  return
                }
                openCardMenu(dlg, rawX, rawY, alignRight)
              },
              onToggleDialogStar: toggleDialogStar,
              onOpenRebindDialog: openRebindDialog,
              onOpenCategoryDialog: openCategoryDialog,
              onCardDragStart: (dir) => setDraggingDlgDir(dir),
              onCardDragEnd: () => {
                setDraggingDlgDir('')
                setDropTargetCatKey('')
              },
              onSectionDragOver: (catKey) => setDropTargetCatKey(catKey),
              onSectionDragLeave: (catKey) => setDropTargetCatKey((cur) => (cur === catKey ? '' : cur)),
              onSectionDrop: (catKey, draggedDir) => {
                setDraggingDlgDir('')
                setDropTargetCatKey('')
                const hit = dialogs.find((x) => x.dir === draggedDir)
                if (hit == null) return
                const targetCat = catKey === HOME_UNCATEGORIZED_KEY ? '' : catKey
                if (targetCat !== '' && !customCats.includes(targetCat)) {
                  saveCustomCats([...customCats, targetCat])
                }
                void assignDialogCategoryQuick(hit, targetCat)
              },
            }),
          ),
            rightMount,
          ),
        )
      })(),
      renderHomeTodoDrawerMount(todoCtrl, dialogs, (dir, nm) => props.onOpen(dir, nm), memoCtrl.handleSaveTodoAsMemo),
      renderHomeMemoDrawerMount(memoCtrl, dialogs, (dir, nm) => props.onOpen(dir, nm), todoCtrl.toggleTodoSide),
    ),
    // 「新建项目」独立弹窗（Prompt 121-7 对齐全局 UI 规范：说明收拢至 InfoHelpButton，主按钮统一 sw-btn pri + UiIcon）
    createOpen
      ? h(Sheet, {
        key: 'create-proj',
        title: '新建项目',
        headAction: h(InfoHelpButton, {
          title: '新建项目说明',
          items: [
            '按所选场景自动初始化章节树，创建完成后自动打开项目。',
            {
              label: '项目保存目录',
              value: projectRoot === '' ? '项目根目录下同名目录' : projectRoot + '\\' + (name.trim() || '<项目名>'),
            },
          ],
        }),
        onClose: () => { if (!busy) setCreateOpen(false) },
        footer: h('div', { className: 'sw-sheet-f' },
          h('span', { className: 'sw-grow' }),
          h('button', {
            type: 'button',
            className: 'sw-btn',
            disabled: busy,
            onClick: () => setCreateOpen(false),
          }, '取消'),
          h('button', {
            type: 'button',
            className: 'sw-btn pri',
            disabled: busy || scenarios.length === 0,
            onClick: () => { void create() },
          }, h(UiIcon, { name: 'plus' }), busy ? '正在建项目…' : '创建并打开'),
        ),
      },
        h('div', { className: 'sw-form' },
          h('div', { className: 'sw-field' },
            h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' } },
              h('label', null, '选择场景'),
              h('button', {
                type: 'button',
                className: 'sw-linkbtn',
                onClick: () => {
                  setCreateOpen(false)
                  if (scenarios.length > 0) setNewScn(true)
                  else openScenarioManager()
                },
              }, '去场景管理新建'),
            ),
            scenarios.length === 0
              ? h('div', { className: 'sw-hint' }, loading ? '正在读场景…' : '没读到场景：检查场景根目录里有没有含 scenario.json 的场景包')
              : h('div', { className: 'sw-scn-grid' },
                ...scenarios.map((s, i) => h('button', {
                  type: 'button',
                  key: s.dir,
                  className: 'sw-scn' + (cur != null && s.dir === cur.dir ? ' on' : ''),
                  title: s.dir,
                  onClick: () => setSel(i),
                },
                  h('span', { className: 'sw-scn-t' }, s.name),
                  s.description === '' ? null : h('span', { className: 'sw-scn-d' }, s.description),
                )),
              ),
          ),
          h('div', { className: 'sw-field' },
            h('label', null, '项目名称'),
            h('input', {
              ref: createInputRef,
              className: 'sw-input',
              value: name,
              placeholder: '项目名，如XXX项目',
              'aria-label': '项目名',
              onInput: (e: { target: { value: string } }) => setName(e.target.value),
              onKeyDown: (e: { key: string }) => { if (e.key === 'Enter' && !busy) void create() },
            }),
          ),
          h('div', { className: 'sw-field' },
            h('label', null, '项目分类（选填）'),
            h('input', {
              className: 'sw-input',
              value: createCategory,
              maxLength: 32,
              placeholder: '例如：数联网专项、数据治理、2026重点项目…',
              'aria-label': '项目分类（选填）',
              onInput: (e: { target: { value: string } }) => setCreateCategory(e.target.value),
              onKeyDown: (e: { key: string }) => { if (e.key === 'Enter' && !busy) void create() },
            }),
            catSummary.categories.length > 0
              ? h('div', { className: 'sw-cat-picks' },
                ...catSummary.categories.slice(0, 10).map((c) => h('button', {
                  key: 'cc-' + c.value,
                  type: 'button',
                  className: 'sw-cat-pick' + (normalizeHomeCategory(createCategory) === c.value ? ' on' : ''),
                  onClick: () => setCreateCategory((cur) => (normalizeHomeCategory(cur) === c.value ? '' : c.value)),
                }, c.label)),
              )
              : null,
          ),
          createErr === '' ? null : h('div', { className: 'sw-create-err', role: 'alert' }, createErr),
        ),
      )
      : null,
    // v0.46.0：首页节点管理（默认当前选中的场景，可切换）
    kbLibOpen
      ? h(KnowledgeBaseModal, {
        key: 'home-kb-modal',
        onClose: () => setKbLibOpen(false),
        toast: props.toast,
      })
      : null,
    origLibOpen
      ? h(OriginalsManagerModal, {
        key: 'home-orig-modal',
        onClose: () => setOrigLibOpen(false),
        toast: props.toast,
      })
      : null,
    libMgr
      ? h(NodeLibManager, {
        key: 'node-lib:' + (cur?.dir ?? '') + ':' + libMgrFocusKey,
        scenarios,
        initialDir: cur?.dir ?? '',
        initialNodeKey: libMgrFocusKey,
        onClose: () => { setLibMgr(false); setLibMgrFocusKey('') },
        toast: props.toast,
      })
      : null,
    coverLib
      ? h(CoverLibraryModal, {
        key: 'cover-lib:' + coverLibFocusId,
        initialCoverId: coverLibFocusId,
        onClose: () => { setCoverLib(false); setCoverLibFocusId('') },
        toast: props.toast,
      })
      : null,
    formatLib
      ? h(FormatLibraryModal, {
        key: 'format-lib',
        onClose: () => setFormatLib(false),
      })
      : null,
    deliverableLib
      ? h(DeliverableLibraryModal, {
        key: 'deliverable-lib',
        onClose: () => setDeliverableLib(false),
        toast: props.toast,
      })
      : null,
    transferOpen
      ? h(TransferModal, {
        key: 'transfer-modal',
        scenarios: scenarios.map((s) => ({ dir: s.dir, name: s.name })),
        projects: dialogs.map((d) => ({ dir: d.dir, name: d.name })),
        onClose: () => setTransferOpen(false),
        toast: props.toast,
        onImportedScenario: () => { void load() },
        onImportedProject: (dir, nm) => props.onOpen(dir, nm),
      })
      : null,
    billingOpen
      ? h(BillingModal, {
        key: 'billing-modal',
        onClose: () => setBillingOpen(false),
        onOpenProject: (dir, nm) => props.onOpen(dir, nm),
        toast: props.toast,
      })
      : null,
    cloudOpen
      ? h(CloudSyncModal, {
        key: 'cloudsync-modal',
        onClose: () => {
          setCloudOpen(false)
          if (cloudPulledRef.current) {
            cloudPulledRef.current = false
            void load()
          }
          void pollHomeCloudAutoState()
        },
        toast: props.toast,
        onStatusChange: () => { void pollHomeCloudAutoState() },
        onAutoSyncChange: () => { void pollHomeCloudAutoState() },
        onSynced: (info) => {
          if (info.action === 'pull') cloudPulledRef.current = true
          void pollHomeCloudAutoState()
        },
      })
      : null,
    importProjOpen
      ? h(ImportProjectModal, {
        key: 'import-proj',
        scenarios,
        onClose: () => setImportProjOpen(false),
        onCreated: (dir, nm, stats) => {
          setImportProjOpen(false)
          props.toast(
            '已创建项目：导入 ' + String(stats.doneTasks) + ' 节，' + String(stats.plannedTasks) + ' 节待生成'
            + ((stats.libMatchedTasks ?? 0) > 0 ? '，套用节点库 ' + String(stats.libMatchedTasks) + ' 节' : '')
            + ((stats.prereqNodes ?? 0) > 0 ? '，含前置环节 ' + String(stats.prereqNodes) + ' 项' : ''),
          )
          props.onOpen(dir, nm)
        },
        toast: props.toast,
      })
      : null,
    // 2026-11-24（老板：池子配置挪到首页）：三槽按项目列出来，弹窗里改、逐项目保存
    poolOpen
      ? h(Sheet, {
        key: 'home-pools',
        title: '并发设置',
        sub: '写手 / 审稿 / 宿主三个槽 · 按项目保存，下一波生效',
        wide: true,
        onClose: () => { if (!poolBusy) setPoolOpen(false) },
        footer: h('div', { className: 'sw-sheet-f' },
          h('span', { className: 'sw-footl' }, '留空 = 跟随插件配置；宿主槽要与 DSH 设置里的子代理上限一致。'),
          h('span', { className: 'sw-grow' }),
          h('button', { className: 'sw-btn', disabled: poolBusy, onClick: () => setPoolOpen(false) }, '取消'),
          h('button', {
            className: 'sw-btn pri',
            disabled: poolBusy || poolLoading || poolRows.length === 0,
            title: '逐个写进各项目的 .plan-board/slots.json（下一波生效）',
            onClick: () => { void savePools() },
          }, poolBusy ? '保存中…' : '保存'),
        ),
      },
        h('div', { className: 'sw-form' },
          h('div', { className: 'sw-form-hint' },
            poolDefaults == null
              ? '插件默认值读取中…'
              : '插件默认：写手 ' + String(poolDefaults.write) + ' / 审稿 ' + String(poolDefaults.review)
                + ' / 宿主 ' + String(poolDefaults.host) + '。留空 = 跟随插件配置。'),
          poolLoading
            ? h('div', { className: 'sw-hint' }, '正在读项目…')
            : poolRows.length === 0
              ? h('div', { className: 'sw-hint' }, '还没有项目')
              : h('div', { className: 'sw-pool-list' },
                ...poolRows.map((row) => h('div', { className: 'sw-pool-row', key: row.dir },
                  h('div', { className: 'sw-pool-main' },
                    h('div', { className: 'sw-pool-name', title: row.dir }, row.name),
                    h('div', { className: 'sw-hint', style: { wordBreak: 'break-all' } }, row.dir)),
                  ...(['write', 'review', 'host'] as const).map((key) => h('label', { className: 'sw-pool-f', key },
                    key === 'write' ? '写手' : key === 'review' ? '审稿' : '宿主',
                    h('input', {
                      className: 'sw-input sw-pool-n', type: 'number', min: 1, max: 64,
                      'aria-label': row.name + ' ' + (key === 'write' ? '写手槽' : key === 'review' ? '审稿槽' : '宿主槽'),
                      value: row[key],
                      onInput: (e: { target: { value: string } }) => setPoolRows((cur) => cur.map((x) => (
                        x.dir === row.dir ? { ...x, [key]: e.target.value } : x
                      ))),
                    }),
                  )),
                ))),
          poolErr === '' ? null : h('div', { className: 'sw-create-err', role: 'alert' }, poolErr),
        ),
      )
      : null,
    // Prompt 121-6：项目卡片 ⋯ / 右键上下文菜单（重命名 / 切换解绑场景 / 导出交接包 / 删除项目）
    cardMenu == null
      ? null
      : h('div', {
        ref: cardMenuRef,
        className: 'sw-ctxmenu',
        role: 'menu',
        'aria-label': '项目操作菜单',
        style: { left: String(cardMenu.x) + 'px', top: String(cardMenu.y) + 'px' },
        onClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
      },
        h('button', {
          type: 'button',
          role: 'menuitem',
          className: 'sw-ctxitem',
          onClick: () => { void toggleDialogStar(cardMenu.dlg) },
        }, cardMenu.dlg.starred === true ? '取消星标置顶' : '★ 设为星标置顶'),
        h('button', {
          type: 'button',
          role: 'menuitem',
          className: 'sw-ctxitem',
          onClick: () => openCategoryDialog(cardMenu.dlg),
        }, normalizeHomeCategory(cardMenu.dlg.category) !== '' ? '修改项目分类…' : '设置项目分类…'),
        h('button', {
          type: 'button',
          role: 'menuitem',
          className: 'sw-ctxitem',
          onClick: () => { const dlg = cardMenu.dlg; setCardMenu(null); todoCtrl.triggerQuickAddForDialog(dlg) },
        }, '+ 记一条关联待办'),
        h('div', { className: 'sw-ctxsep', role: 'separator' }),
        h('button', {
          type: 'button',
          role: 'menuitem',
          className: 'sw-ctxitem',
          onClick: () => openRenameDialog(cardMenu.dlg),
        }, '重命名项目'),
        h('button', {
          type: 'button',
          role: 'menuitem',
          className: 'sw-ctxitem',
          onClick: () => openRebindDialog(cardMenu.dlg),
        }, '切换 / 解绑场景'),
        h('button', {
          type: 'button',
          role: 'menuitem',
          className: 'sw-ctxitem',
          onClick: () => exportDialogPackage(cardMenu.dlg),
        }, '导出交接包'),
        h('div', { className: 'sw-ctxsep', role: 'separator' }),
        h('button', {
          type: 'button',
          role: 'menuitem',
          className: 'sw-ctxitem danger',
          onClick: () => {
            const target = cardMenu.dlg
            setCardMenu(null)
            setDelErr('')
            setDelFolder(false)
            setDelCloud(false)
            setDelDlg(target)
          },
        }, '删除项目'),
      ),
    // 项目自定义分类设置弹窗
    catDlg == null
      ? null
      : h(Sheet, {
        key: 'cat-dlg',
        title: '设置项目分类',
        sub: catDlg.name,
        onClose: () => { if (!catBusy) setCatDlg(null) },
        footer: h('div', { className: 'sw-sheet-f' },
          normalizeHomeCategory(catDlg.category) !== ''
            ? h('button', {
              type: 'button',
              className: 'sw-btn',
              disabled: catBusy,
              onClick: () => { void submitCategory('') },
            }, '清除分类')
            : h('span', { className: 'sw-footl' }, '同一分类的项目可在首页一键筛选归组，并随云同步保存'),
          h('span', { className: 'sw-grow' }),
          h('button', { type: 'button', className: 'sw-btn', disabled: catBusy, onClick: () => setCatDlg(null) }, '取消'),
          h('button', {
            type: 'button',
            className: 'sw-btn pri',
            disabled: catBusy,
            onClick: () => { void submitCategory() },
          }, catBusy ? '保存中…' : '保存分类'),
        ),
      },
        h('div', { className: 'sw-form' },
          h('div', { className: 'sw-field' },
            h('label', null, '分类名称'),
            h('input', {
              ref: catInputRef,
              className: 'sw-input',
              value: catVal,
              maxLength: 32,
              placeholder: '输入分类名称（如：数联网专项、数据治理…），留空即未分类',
              disabled: catBusy,
              onInput: (e: { target: { value: string } }) => setCatVal(e.target.value),
              onKeyDown: (e: { key: string; preventDefault(): void }) => {
                if (e.key === 'Enter') { e.preventDefault(); void submitCategory() }
              },
            }),
          ),
          catSummary.categories.length > 0
            ? h('div', { className: 'sw-field' },
              h('label', null, '选择已有分类'),
              h('div', { className: 'sw-cat-picks' },
                ...catSummary.categories.map((c) => h('button', {
                  key: 'pick-' + c.value,
                  type: 'button',
                  disabled: catBusy,
                  className: 'sw-cat-pick' + (normalizeHomeCategory(catVal) === c.value ? ' on' : ''),
                  onClick: () => setCatVal(c.value),
                }, c.label + ' (' + String(c.count) + ')')),
              ),
            )
            : null,
          catErr === '' ? null : h('div', { className: 'sw-create-err', role: 'alert' }, catErr),
        ),
      ),
    h(HomeCategoryManageModal, {
      key: 'home-cat-manage-modal',
      modal: catMgrModal,
      dialogs,
      existingCategories: catSummary.categories,
      onClose: () => setCatMgrModal(null),
      onApplied: (res) => {
        if (Object.keys(res.updatedMap).length > 0) {
          setDialogs((prev) => prev.map((d) => {
            if (!Object.prototype.hasOwnProperty.call(res.updatedMap, d.dir)) return d
            const nextCat = res.updatedMap[d.dir]
            return { ...d, ...(nextCat !== '' ? { category: nextCat } : { category: undefined }) }
          }))
        }
        if (res.addedCustomCategory != null && res.addedCustomCategory !== '') {
          if (!customCats.includes(res.addedCustomCategory)) {
            saveCustomCats([...customCats, res.addedCustomCategory])
          }
          if (collapsedCats[res.addedCustomCategory]) {
            toggleCollapseCat(res.addedCustomCategory)
          }
        }
        if (res.removedCustomCategory != null && res.removedCustomCategory !== '') {
          saveCustomCats(customCats.filter((x) => x !== res.removedCustomCategory))
          saveCatOrder(catOrder.filter((x) => x !== res.removedCustomCategory))
          if (catFilter === res.removedCustomCategory) setCatFilter('__all__')
        }
        if (res.renamedFrom != null && res.renamedTo != null) {
          const fromCat = res.renamedFrom
          const toCat = res.renamedTo
          if (customCats.includes(fromCat)) {
            saveCustomCats(customCats.map((x) => (x === fromCat ? toCat : x)))
          }
          if (catOrder.includes(fromCat)) {
            saveCatOrder(catOrder.map((x) => (x === fromCat ? toCat : x)))
          }
          if (collapsedCats[fromCat]) {
            setCollapsedCats((prev) => {
              const next = { ...prev, [toCat]: true }
              delete next[fromCat]
              try {
                if (typeof localStorage !== 'undefined') localStorage.setItem('sw-home-collapsed-cats', JSON.stringify(next))
              } catch { /* ignore */ }
              return next
            })
          }
          if (catFilter === fromCat) setCatFilter(toCat)
        }
        setCatMgrModal(null)
        props.toast(res.toastText)
      },
    }),
    // Prompt 121-6：重命名项目轻量弹窗
    renameDlg == null
      ? null
      : h(Sheet, {
        key: 'rename-dlg',
        title: '重命名项目',
        sub: renameDlg.name,
        onClose: () => { if (!renameBusy) setRenameDlg(null) },
        footer: h('div', { className: 'sw-sheet-f' },
          h('span', { className: 'sw-footl' }, '将同步修改项目名称、本地文件夹名与已连接的云盘目录（不改动已有内容）'),
          h('span', { className: 'sw-grow' }),
          h('button', { type: 'button', className: 'sw-btn', disabled: renameBusy, onClick: () => setRenameDlg(null) }, '取消'),
          h('button', {
            type: 'button',
            className: 'sw-btn blue',
            disabled: renameBusy || renameVal.trim() === '',
            onClick: () => { void submitRename() },
          }, renameBusy ? '保存中…' : '保存名称'),
        ),
      },
        h('div', { className: 'sw-form' },
          h('div', { className: 'sw-field' },
            h('label', null, '新项目名称'),
            h('input', {
              ref: renameInputRef,
              className: 'sw-input',
              value: renameVal,
              placeholder: '输入新的项目名称',
              disabled: renameBusy,
              onInput: (e: { target: { value: string } }) => setRenameVal(e.target.value),
              onKeyDown: (e: { key: string; preventDefault(): void }) => {
                if (e.key === 'Enter') { e.preventDefault(); void submitRename() }
              },
            }),
          ),
          renameErr === '' ? null : h('div', { className: 'sw-create-err', role: 'alert' }, renameErr),
        ),
      ),
    // Prompt 121-6：切换 / 解绑场景轻量小窗
    rebindDlg == null
      ? null
      : h(Sheet, {
        key: 'rebind-dlg',
        title: '切换 / 解绑场景',
        sub: rebindDlg.name,
        onClose: () => { if (!rebindBusy) setRebindDlg(null) },
        footer: h('div', { className: 'sw-sheet-f' },
          h('span', { className: 'sw-footl' }, rebindSid === '' ? '将解除绑定转为独立项目' : '仅更新场景绑定元数据'),
          h('span', { className: 'sw-grow' }),
          h('button', { type: 'button', className: 'sw-btn', disabled: rebindBusy, onClick: () => setRebindDlg(null) }, '取消'),
          h('button', {
            type: 'button',
            className: 'sw-btn blue',
            disabled: rebindBusy,
            onClick: () => { void submitRebind() },
          }, rebindBusy ? '保存中…' : '确认保存'),
        ),
      },
        h('div', { className: 'sw-form' },
          h('div', { className: 'sw-hint' }, '仅切换场景关联，不影响已有章节内容与进度'),
          h('div', { className: 'sw-rebind-opts', role: 'radiogroup', 'aria-label': '选择绑定场景' },
            ...scenarios.map((s) => {
              const sid = scenarioIdFrom(s)
              const checked = rebindSid === sid
              return h('label', {
                key: 'rb-' + s.dir,
                className: 'sw-rebind-opt' + (checked ? ' on' : ''),
              },
                h('input', {
                  type: 'radio',
                  name: 'rebind-scenario',
                  value: sid,
                  checked,
                  disabled: rebindBusy,
                  onChange: () => setRebindSid(sid),
                }),
                h('span', { className: 'sw-rebind-opt-n', title: s.name }, s.name),
                h('span', { className: 'sw-rebind-opt-s' }, 'v' + s.version),
              )
            }),
            h('label', {
              key: 'rb-none',
              className: 'sw-rebind-opt' + (rebindSid === '' ? ' on' : ''),
            },
              h('input', {
                type: 'radio',
                name: 'rebind-scenario',
                value: '',
                checked: rebindSid === '',
                disabled: rebindBusy,
                onChange: () => setRebindSid(''),
              }),
              h('span', { className: 'sw-rebind-opt-n' }, '不绑定场景（转为独立项目）'),
            ),
          ),
          rebindErr === '' ? null : h('div', { className: 'sw-create-err', role: 'alert' }, rebindErr),
        ),
      ),
    // v0.26.3：删除项目板（只删 .plan-board，目录/文件/工作区保留）
    delDlg == null
      ? null
      : h(Sheet, {
        key: 'del-dlg',
        title: '删除项目',
        sub: delDlg.name,
        onClose: () => { if (!delBusy) { setDelDlg(null); setDelFolder(false); setDelCloud(false) } },
        footer: h('div', { className: 'sw-sheet-f' },
          h('span', { className: 'sw-footl' },
            (delFolder ? '彻底删除本地文件夹' : '本地文件与素材保留')
            + (delCloud && cloudAuto.connected ? ' · 同步移除云盘备份' : ''),
          ),
          h('span', { className: 'sw-grow' }),
          h('button', { className: 'sw-btn', disabled: delBusy, onClick: () => { setDelDlg(null); setDelFolder(false); setDelCloud(false) } }, '取消'),
          h(
            'button',
            { className: 'sw-btn danger', disabled: delBusy, onClick: () => { void removeDialog() } },
            delBusy ? '删除中…' : (delFolder ? '彻底删除项目与文件' : '确认删除'),
          ),
        ),
      },
        h('div', { className: 'sw-form' },
          h('div', { className: 'sw-form-warn' },
            delFolder
              ? '将从工作台移除该项目，并彻底删除下方本地项目文件夹内的全部内容（正文、成品文档、参考素材与进度记录），不可恢复！'
              : '将从工作台移除该项目并清除编排进度与运行记录，不可恢复。',
            h('br'),
            delCloud && cloudAuto.connected
              ? '将同时移除 OneDrive 云盘中的同名项目备份（移入 OneDrive 回收站）。'
              : (delFolder
                ? '未勾选删除云端备份时，OneDrive 云盘备份会保留且不会自动拉回（后续也可在「云同步」中随时删除）。'
                : '本地文件夹中的正文、成品文档与参考素材都会保留；未勾选删除云端备份时，云盘备份会保留且不会自动拉回。'),
          ),
          h('div', { className: 'sw-hint', style: { wordBreak: 'break-all' } }, delDlg.dir),
          h(
            'label',
            { style: { display: 'flex', alignItems: 'center', gap: 8, cursor: delBusy ? 'default' : 'pointer', fontSize: 13, marginTop: 4 } },
            h('input', {
              type: 'checkbox',
              checked: delFolder,
              disabled: delBusy,
              onChange: (e: { target: { checked: boolean } }) => setDelFolder(e.target.checked),
            }),
            h(
              'span',
              { style: delFolder ? { color: 'var(--sw-danger, #dc2626)', fontWeight: 600 } : undefined },
              '同时彻底删除本地项目文件夹（含正文、成品与素材，不可恢复）',
            ),
          ),
          cloudAuto.connected
            ? h(
              'label',
              { style: { display: 'flex', alignItems: 'center', gap: 8, cursor: delBusy ? 'default' : 'pointer', fontSize: 13, marginTop: 4 } },
              h('input', {
                type: 'checkbox',
                checked: delCloud,
                disabled: delBusy,
                onChange: (e: { target: { checked: boolean } }) => setDelCloud(e.target.checked),
              }),
              h(
                'span',
                { style: delCloud ? { color: 'var(--sw-danger, #dc2626)', fontWeight: 600 } : undefined },
                '同时删除 OneDrive 云端项目备份（移入 OneDrive 回收站）',
              ),
            )
            : null,
          delErr === '' ? null : h('div', { className: 'sw-create-err', role: 'alert' }, delErr),
        ),
      ),
    // 场景管理工作台弹窗（首页一键直达；支持顶栏切换/新建/删除场景）
    editingScn == null
      ? null
      : h(ScenarioEditor, {
        key: 'scn-editor:' + editingScn.dir,
        scn: scenarios.find((x) => x.dir === editingScn.dir) ?? editingScn,
        scenarios,
        modal: true,
        toast: props.toast,
        onSelectScenario: (s) => {
          lastScnDirRef.current = s.dir
          setEditingScn(s)
          const idx = scenarios.findIndex((x) => x.dir === s.dir)
          if (idx >= 0) setSel(idx)
        },
        onCreateScenario: () => {
          setNewScn(true)
        },
        onDeleteScenario: (s) => {
          setScnDelErr('')
          setScnDel(s)
        },
        onBack: () => { setEditingScn(null); void load() },
        onSaved: () => { void load() },
      }),
    // 新建场景弹窗（置于 ScenarioEditor 之后，确保从工作台点「+ 新建场景」时叠在最上层）
    newScn
      ? h(NewScenarioModal, {
        key: 'new-scn',
        scenarios,
        onClose: () => setNewScn(false),
        onCreated: async (dir, scnName, copied, skipped) => { await onScenarioCreated(dir, scnName, copied, skipped) },
      })
      : null,
    // 删除场景二次确认弹窗（置于 ScenarioEditor 之后，确保叠在最上层；Prompt 121-6 前置防呆）
    scnDel == null
      ? null
      : (() => {
        const bound = boundDialogsOfScenario(scnDel, dialogs)
        const blocked = bound.length > 0
        return h(Sheet, {
          key: 'scn-del',
          title: '删除场景',
          sub: scnDel.name,
          onClose: () => { if (!busy) setScnDel(null) },
          footer: h('div', { className: 'sw-sheet-f' },
            h('span', { className: 'sw-footl' }, blocked ? '存在绑定项目，暂不可删除' : '删除后不可恢复'),
            h('span', { className: 'sw-grow' }),
            h('button', { type: 'button', className: 'sw-btn', disabled: busy, onClick: () => setScnDel(null) }, '取消'),
            h('button', {
              type: 'button',
              className: 'sw-btn danger',
              disabled: busy || blocked,
              onClick: () => { void deleteScenario() },
            }, busy ? '删除中…' : '确认删除'),
          ),
        },
          h('div', { className: 'sw-form' },
            blocked
              ? h('div', { className: 'sw-scndel-bound', role: 'alert' },
                h('div', { className: 'sw-scndel-bound-t' }, '无法删除：仍有 ' + String(bound.length) + ' 个项目绑定了此场景'),
                h('ul', { className: 'sw-scndel-bound-list' },
                  ...bound.map((p) => h('li', { key: p.dir }, p.name)),
                ),
                h('div', { className: 'sw-scndel-bound-tip' },
                  '为避免项目场景依赖断裂与同步异常，请先在首页项目卡片「⋯ → 切换/解绑场景」或删除对应项目后再删除本场景',
                ),
              )
              : h('div', { className: 'sw-form-warn' },
                '将删除整个场景包目录（含框架、节点清单、文档模板等），不可恢复。',
                h('br'),
                '只删这个场景，不会动其它场景或项目数据。',
              ),
            h('div', { className: 'sw-hint', style: { wordBreak: 'break-all' } }, scnDel.dir),
            scnDelErr === '' ? null : h('div', { className: 'sw-create-err', role: 'alert' }, scnDelErr),
          ),
        )
      })(),
  )
}

/**
 * 顶层全局管理器覆盖宿主（供项目工作台内触发 open_manager 时就地在左半屏弹出，
 * 无需 back() 退回首页卸载当前项目，也不打断右侧并排的项目会话）。
 */
export function GlobalManagerOverlayHost(props: {
  req: EntryOpenManagerReq | null
  projectDir?: string
  toast: (s: string) => void
  onClose: () => void
  onMutated?: () => void
}): unknown {
  const [scenarios, setScenarios] = useState<ScenarioView[]>([])
  const [loaded, setLoaded] = useState(false)
  const [editingScn, setEditingScn] = useState<ScenarioView | null>(null)
  const [newScn, setNewScn] = useState(false)

  const fetchOverlayScnList = async (): Promise<ScenarioView[]> => {
    try {
      const r = await apiGet<ScenarioListResponse>(API + '/scenarios')
      const list = Array.isArray(r.scenarios) ? r.scenarios : []
      setScenarios(list)
      setLoaded(true)
      return list
    } catch {
      setLoaded(true)
      return []
    }
  }

  useEffect(() => {
    if (props.req == null) {
      setEditingScn(null)
      setNewScn(false)
      return
    }
    void fetchOverlayScnList().then((list) => {
      if (props.req?.manager === 'scenarios') {
        if (list.length === 0) {
          setNewScn(true)
          setEditingScn(null)
          return
        }
        const want = String(props.req.scenario ?? '').trim().toLowerCase()
        const hit = want !== ''
          ? list.find((s) => s.name.trim().toLowerCase() === want || s.name.toLowerCase().includes(want))
          : undefined
        setEditingScn(hit ?? list[0] ?? null)
      } else {
        setEditingScn(null)
      }
    })
  }, [props.req?.seq])

  const req = props.req
  if (req == null) return null

  if (req.manager === 'covers') {
    return h(CoverLibraryModal, {
      key: 'proj-cover-lib:' + String(req.seq) + ':' + String(req.coverId ?? ''),
      dir: props.projectDir,
      initialCoverId: String(req.coverId ?? '').trim(),
      onClose: props.onClose,
      onChanged: () => { props.onMutated?.() },
      toast: props.toast,
    })
  }
  if (req.manager === 'formats') {
    return h(FormatLibraryModal, {
      key: 'proj-format-lib:' + String(req.seq),
      projectDir: props.projectDir,
      onClose: props.onClose,
    })
  }
  if (req.manager === 'deliverables') {
    return h(DeliverableLibraryModal, {
      key: 'proj-deliv-lib:' + String(req.seq),
      dir: props.projectDir,
      onClose: props.onClose,
      toast: props.toast,
    })
  }
  if (req.manager === 'nodes') {
    if (!loaded) return null
    const want = String(req.scenario ?? '').trim().toLowerCase()
    const matchedScn = want !== ''
      ? scenarios.find((s) => s.name.trim().toLowerCase() === want || s.name.toLowerCase().includes(want))
      : undefined
    const initDir = (matchedScn ?? scenarios[0])?.dir ?? ''
    return h(NodeLibManager, {
      key: 'proj-node-lib:' + String(req.seq) + ':' + initDir + ':' + String(req.nodeKey ?? ''),
      scenarios,
      initialDir: initDir,
      initialNodeKey: String(req.nodeKey ?? '').trim(),
      onClose: props.onClose,
      toast: props.toast,
    })
  }
  if (req.manager === 'scenarios') {
    if (!loaded) return null
    return h('div', { key: 'proj-scn-mgr:' + String(req.seq) },
      editingScn != null
        ? h(ScenarioEditor, {
          key: 'proj-scn-ed:' + editingScn.dir,
          scn: scenarios.find((x) => x.dir === editingScn.dir) ?? editingScn,
          scenarios,
          modal: true,
          toast: props.toast,
          onSelectScenario: (s) => setEditingScn(s),
          onCreateScenario: () => setNewScn(true),
          onBack: props.onClose,
          onSaved: () => {
            void fetchOverlayScnList()
            props.onMutated?.()
          },
        })
        : null,
      newScn
        ? h(NewScenarioModal, {
          key: 'proj-new-scn',
          scenarios,
          onClose: () => {
            setNewScn(false)
            if (editingScn == null) props.onClose()
          },
          onCreated: async (dir) => {
            setNewScn(false)
            const list = await fetchOverlayScnList()
            const created = list.find((s) => s.dir === dir) ?? list[0] ?? null
            setEditingScn(created)
            props.onMutated?.()
          },
        })
        : null,
    )
  }
  return null
}
