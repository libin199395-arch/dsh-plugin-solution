/**
 * 场景结构编辑与新建场景弹窗（从 src/client/index.ts 迁出，纯搬运）。
 */
import { createElement as h, useEffect, useMemo, useRef, useState } from 'react'
import { API, apiGet, apiPost } from './http.js'
import { SW_LIBRARY_MUTATED_EVENT } from './im-dock-state.js'
import type {
  KnowledgeItemMeta,
  ScenarioKnowledgeBindings,
  ScenarioSlotView, ScenarioStructureResponse,
  ScenarioStructureSaveResponse, ScenarioSyncProjectView, ScenarioSyncResponse,
  ScenarioSyncResultView, ScenarioSyncTargetsResponse, ScenarioView,
} from '../api.js'
import { InfoHelpButton, Sheet, UiIcon, useCompactMobile } from './ui-shared.js'
import { MOBILE_BACK_PRIORITY, useMobileBackHandler } from './mobile-back-nav.js'
import { UiSelectMenu, type UiSelectOption } from './ui-select-menu.js'
import {
  SplitActionMenuButton, SplitAddMenuButton, SplitModalFrame, SplitModalSearchInput,
  SplitModalWinControls, SplitRowMoreMenu,
} from './split-modal-shell.js'
import { UiBadge, UiButton, UiEmptyState } from './ui-primitives.js'
import { isModKey, shortcutKeyOf } from './editor-shortcuts.js'
import {
  KnowledgeMultiPickerSheet,
  ScenarioBaselineKnowledgeControl,
  ScenarioSlotKnowledgeCard,
} from './scenario-knowledge-picker.js'
import {
  computeScenarioTreeNumbers,
  formatScenarioTreeDisplayParts,
  formatScenarioTreeNumPrefix,
  isScenarioPreludeModule,
  type ScenarioTreeNumberNode,
} from './scenario-tree-num.js'
import {
  canDropScenarioSlot,
  reorderScenarioSlots,
  type ScenarioDropPlacement,
} from './scenario-tree-dnd.js'
export {
  computeScenarioTreeNumbers,
  formatScenarioTreeDisplayParts,
  formatScenarioTreeNumPrefix,
  isScenarioPreludeModule,
  type ScenarioTreeNumberNode,
}

/* ---------------- v0.45.0：场景结构编辑（参考项目面板：左详情 + 右树 + 工具条） ---------------- */
/** 场景槽位在界面里的稳定 key（章/节 id 可能同名，用类型区分） */
function edKeyOf(s: ScenarioSlotView): string {
  return s.type + ':' + s.id
}

/** 场景树节点：章 + 直属节 + 子章 */
type EdNode = { mod: ScenarioSlotView; tasks: ScenarioSlotView[]; children: EdNode[] }

/** 章下（含子章）的节数 */
function edCount(n: EdNode): number {
  return n.tasks.length + n.children.reduce((sum, c) => sum + edCount(c), 0)
}

/**
 * 场景结构编辑器（v0.45.0；2026-11-24 按老板截图精简）。
 *
 * 为什么是「结构」而不是整包编辑：场景 = 关系层（本页）+ 节点库（作用层，独立目录）+ 排版/检查等文件。
 * 这里只改关系层（章/节/父子/顺序/依赖/可选）。节点库正文仍按原流程改。
 *
 * 2026-11-24 改口径：
 *  - 去掉「基本信息」页（老板：没有实际作用）：场景名/描述/版本不在这里改；
 *  - 「可选」从左侧详情挪进工具条，开启时提醒「新建项目默认不生成」；
 *  - 左侧详情不再重复「删除这个章/节」——统一走工具条「删除选中」；
 *  - 树行右侧不再显示 id/key（c1s01 这类编号影响阅读），改成显示依赖；
 *  - 新增「同步到项目」：选项目 → 只把结构差异同步过去（可勾是否带上可选章/节）。
 */
/**
 * 2026-11-24（老板：同步功能要改为可选的，不能一同步，什么都同步到项目里）：
 * 结构组五类 —— 弹窗里逐项勾，勾哪类才同步哪类；key 与 POST /scenario/sync 的 `structure`
 * 数组一一对应（服务端 fail-closed：未知项 400、一项不勾 400）。
 */
type SyncGroupKey = 'added' | 'canceled' | 'moved' | 'retitled' | 'deps'

const SYNC_GROUPS_UI: Array<{ key: SyncGroupKey; label: string; hint: string }> = [
  { key: 'added', label: '新增', hint: '框架里有、板子里没有的章/节 → 建出来（未开工）' },
  { key: 'canceled', label: '取消', hint: '框架里删掉的章/节 → 标「已取消」，产物不删' },
  { key: 'moved', label: '换父', hint: '父模块换了的节点 → 挪到新章下' },
  { key: 'retitled', label: '改标题', hint: '章标题改了的 → 按框架改（节标题归节点库，不在这里）' },
  { key: 'deps', label: '改依赖', hint: '框架里给这个节点写了 deps 才同步；没写的一律不动' },
]

/** 计算单个项目在指定同步分类下的有效差异数（未勾「包含可选」时排除可选新增） */
function effectiveSyncGroupCount(
  p: ScenarioSyncProjectView,
  key: SyncGroupKey,
  syncIncludeOptional: boolean,
): number {
  const st = p.structure
  if (st == null) return 0
  if (key === 'added') {
    return syncIncludeOptional
      ? st.added.length
      : st.added.filter((x) => x.optional !== true).length
  }
  return st[key].length
}

/** 计算单个项目当前有效差异总数（严格按勾选的分类 + 是否包含可选章/节口径） */
function effectiveSyncCount(
  p: ScenarioSyncProjectView,
  syncGroups: Record<string, boolean>,
  syncIncludeOptional: boolean,
): number {
  let total = 0
  for (const g of SYNC_GROUPS_UI) {
    if (syncGroups[g.key] === true) total += effectiveSyncGroupCount(p, g.key, syncIncludeOptional)
  }
  return total
}

function syncBadgeClassOf(key: SyncGroupKey): string {
  if (key === 'added') return 'sw-sync-b sw-sync-b-add'
  if (key === 'canceled') return 'sw-sync-b sw-sync-b-cancel'
  if (key === 'deps') return 'sw-sync-b sw-sync-b-deps'
  return 'sw-sync-b sw-sync-b-meta'
}

function formatSyncResultSummary(r: ScenarioSyncResultView): { kind: 'ok' | 'same' | 'err'; text: string } {
  if (r.ok !== true) {
    return { kind: 'err', text: '✗ 同步失败：' + String(r.error ?? '失败') }
  }
  const parts: string[] = []
  if ((r.added ?? 0) > 0) parts.push('新增 ' + String(r.added))
  if ((r.canceled ?? 0) > 0) parts.push('取消 ' + String(r.canceled))
  if ((r.moved ?? 0) > 0) parts.push('换父 ' + String(r.moved))
  if ((r.retitled ?? 0) > 0) parts.push('改标题 ' + String(r.retitled))
  if ((r.deps ?? 0) > 0) parts.push('改依赖 ' + String(r.deps))
  const skip = (r.skippedOptional ?? 0) > 0 ? '（跳过可选 ' + String(r.skippedOptional) + ' 个）' : ''
  if (r.changed === false || parts.length === 0) {
    const note = r.note != null && r.note !== '' ? r.note : '结构已是最新'
    return { kind: 'same', text: '✓ 刚刚同步：' + note + skip }
  }
  return { kind: 'ok', text: '✓ 刚刚同步：' + parts.join(' · ') + skip }
}

export function ScenarioEditor(props: {
  scn: ScenarioView
  /** 全部可用场景（传入后在顶栏左侧提供场景切换下拉框） */
  scenarios?: ScenarioView[]
  onSelectScenario?: (scn: ScenarioView) => void
  onCreateScenario?: () => void
  onDeleteScenario?: (scn: ScenarioView) => void
  toast: (s: string) => void
  onBack: () => void
  onSaved?: () => void
  /** v0.45.1：作为弹窗内容渲染（外面套 .sw-sheetwrap/.sw-sheet），不再整页替换入口屏 */
  modal?: boolean
}): unknown {
  type PendingAction =
    | { kind: 'close' }
    | { kind: 'switch'; scn: ScenarioView }
    | { kind: 'create' }
    | { kind: 'delete'; scn: ScenarioView }
  const isMobile = useCompactMobile(768)
  const [fullscreen, setFullscreen] = useState<boolean>(() => {
    try { return typeof localStorage !== 'undefined' && localStorage.getItem('sw-scned-fullscreen') === '1' } catch { return false }
  })
  useEffect(() => {
    try { if (typeof localStorage !== 'undefined') localStorage.setItem('sw-scned-fullscreen', fullscreen ? '1' : '0') } catch { /* ignore */ }
  }, [fullscreen])
  const isFullscreen = props.modal === true && !isMobile && fullscreen
  const [mobilePane, setMobilePane] = useState<'tree' | 'detail'>('tree')
  const inMobileDetail = isMobile && mobilePane === 'detail'
  useMobileBackHandler(inMobileDetail, () => setMobilePane('tree'), '返回场景目录', MOBILE_BACK_PRIORITY.MODAL_PANE)
  const [data, setData] = useState<ScenarioStructureResponse | null>(null)
  const [slots, setSlots] = useState<ScenarioSlotView[]>([])
  const [sel, setSel] = useState('')
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({})
  const [dragKey, setDragKey] = useState('')
  const [dropTarget, setDropTarget] = useState<{ key: string; placement: ScenarioDropPlacement } | null>(null)
  const dragExpandTimerRef = useRef<{ modId: string; timer: ReturnType<typeof setTimeout> } | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [dirty, setDirty] = useState(false)
  /** 场景默认合稿格式（写入 scenario.json 的 docFormatId；留空 '' 表示跟随全局默认样式） */
  const [docFormatId, setDocFormatId] = useState('')
  const [formatList, setFormatList] = useState<Array<{ id: string; name: string; isDefault?: boolean }>>([])
  const [defaultFormatId, setDefaultFormatId] = useState('')
  const defaultFormatName = formatList.find((f) => f.id === defaultFormatId || f.isDefault)?.name ?? formatList[0]?.name ?? '默认样式'
  /** 场景级与章/节级知识库绑定（写入 scenario.json 的 knowledge 字段） */
  const [kbBaseline, setKbBaseline] = useState<string[]>([])
  const [kbSlots, setKbSlots] = useState<Record<string, string[]>>({})
  const [kbItems, setKbItems] = useState<KnowledgeItemMeta[]>([])
  const [kbPicker, setKbPicker] = useState<
    | { kind: 'baseline' }
    | { kind: 'slot'; slotId: string; slotType: 'module' | 'task'; title: string }
    | null
  >(null)
  const kbMap = useMemo(() => new Map(kbItems.map((it) => [it.id, it])), [kbItems])
  /** 依赖搜索与过滤 */
  const [depQ, setDepQ] = useState('')
  const [depOnlySel, setDepOnlySel] = useState(false)
  /** 左侧大纲树搜索 */
  const [treeQ, setTreeQ] = useState('')
  /** 左栏场景级「···」操作菜单与大纲行尾「···」菜单 */
  const [scnMenuOpen, setScnMenuOpen] = useState(false)
  const [mobDetailMenuOpen, setMobDetailMenuOpen] = useState(false)
  const [rowMenuKey, setRowMenuKey] = useState('')
  const [delTargetKey, setDelTargetKey] = useState('')
  /** 未保存离开/切换/新建/删除确认条（固定在顶栏下方，不随内容滚动） */
  const [pendingAct, setPendingAct] = useState<PendingAction | null>(null)
  const [sheet, setSheet] = useState<'' | 'addModule' | 'addTask' | 'del' | 'sync' | 'rename' | 'format' | 'help'>('')
  const [renameVal, setRenameVal] = useState('')
  const [renameBusy, setRenameBusy] = useState(false)
  const [renameErr, setRenameErr] = useState('')
  const renameInputRef = useRef<HTMLInputElement | null>(null)
  const [addTitle, setAddTitle] = useState('')
  const [addParent, setAddParent] = useState('')
  const [addKey, setAddKey] = useState('')
  const [addTaskQ, setAddTaskQ] = useState('')
  const [addTaskTag, setAddTaskTag] = useState('')
  const [addErr, setAddErr] = useState('')
  /** 2026-11-24：同步到项目（候选 + 勾选 + 是否带可选章/节 + 结果） */
  const [syncBusy, setSyncBusy] = useState(false)
  const [syncLoading, setSyncLoading] = useState(false)
  const [syncErr, setSyncErr] = useState('')
  const [syncFw, setSyncFw] = useState('')
  const [syncProjects, setSyncProjects] = useState<ScenarioSyncProjectView[]>([])
  const [syncSel, setSyncSel] = useState<Record<string, boolean>>({})
  const [syncIncludeOptional, setSyncIncludeOptional] = useState(false)
  /**
   * 2026-11-24（老板：同步功能要改为可选的，不能一同步什么都同步到项目里）：
   * 结构组五类各自一个勾；默认全勾（行为与以前一致），但可以只勾其中一类。
   */
  const [syncGroups, setSyncGroups] = useState<Record<string, boolean>>(() => {
    const init: Record<string, boolean> = {}
    for (const g of SYNC_GROUPS_UI) init[g.key] = true
    return init
  })
  const [syncResults, setSyncResults] = useState<ScenarioSyncResultView[] | null>(null)

  const load = async (fw?: string): Promise<void> => {
    setLoading(true)
    setErr('')
    try {
      const q = '?dir=' + encodeURIComponent(props.scn.dir)
        + (fw != null && fw !== '' ? '&framework=' + encodeURIComponent(fw) : '')
      const j = await apiGet<ScenarioStructureResponse & { error?: string }>(API + '/scenario/structure' + q)
      if (j.ok !== true) { setErr(String(j.error ?? '读取场景结构失败')); return }
      const list = Array.isArray(j.slots) ? j.slots : []
      setData(j)
      setSlots(list)
      setDocFormatId(typeof j.docFormatId === 'string' ? j.docFormatId : '')
      setKbBaseline(Array.isArray(j.knowledge?.baseline) ? j.knowledge!.baseline : [])
      setKbSlots(j.knowledge?.slots != null ? { ...j.knowledge.slots } : {})
      const first = list.find((s) => s.type === 'module') ?? list[0]
      setSel(first == null ? '' : edKeyOf(first))
      setCollapsed({})
      setDirty(false)
      setPendingAct(null)
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => { void load() }, [props.scn.dir])
  const scnLiveRef = useRef({ dirty: false, busy: false })
  scnLiveRef.current = { dirty, busy }
  useEffect(() => {
    if (typeof window === 'undefined') return
    const onMutated = (): void => {
      if (scnLiveRef.current.dirty || scnLiveRef.current.busy) return
      void load()
    }
    window.addEventListener(SW_LIBRARY_MUTATED_EVENT, onMutated)
    return () => window.removeEventListener(SW_LIBRARY_MUTATED_EVENT, onMutated)
  }, [props.scn.dir])

  useEffect(() => {
    let alive = true
    const loadKb = (): void => {
      void apiGet<{ ok?: boolean; items?: KnowledgeItemMeta[] }>(API + '/knowledge/list')
        .then((r) => {
          if (alive && r.ok === true && Array.isArray(r.items)) setKbItems(r.items)
        })
        .catch(() => {})
    }
    loadKb()
    if (typeof window !== 'undefined') window.addEventListener(SW_LIBRARY_MUTATED_EVENT, loadKb)
    return () => {
      alive = false
      if (typeof window !== 'undefined') window.removeEventListener(SW_LIBRARY_MUTATED_EVENT, loadKb)
    }
  }, [])

  useEffect(() => {
    let alive = true
    void apiGet<{ ok?: boolean; defaultId?: string; items?: Array<{ id: string; name: string; isDefault?: boolean }> }>(API + '/formats')
      .then((r) => {
        if (!alive) return
        if (Array.isArray(r.items)) setFormatList(r.items)
        if (typeof r.defaultId === 'string') setDefaultFormatId(r.defaultId)
      })
      .catch(() => {})
    return () => { alive = false }
  }, [])

  useEffect(() => {
    if (sheet !== 'rename') return
    const t = setTimeout(() => {
      renameInputRef.current?.focus()
      renameInputRef.current?.select()
    }, 0)
    return () => clearTimeout(t)
  }, [sheet])

  const selSlot: ScenarioSlotView | null = slots.find((s) => edKeyOf(s) === sel) ?? null

  const tree = useMemo(() => {
    const byParent = new Map<string | null, ScenarioSlotView[]>()
    for (const s of slots) {
      const key = s.parent
      const arr = byParent.get(key) ?? []
      arr.push(s)
      byParent.set(key, arr)
    }
    const build = (parent: string | null): EdNode[] => (byParent.get(parent) ?? [])
      .filter((s) => s.type === 'module')
      .map((m) => ({
        mod: m,
        tasks: (byParent.get(m.id) ?? []).filter((s) => s.type === 'task'),
        children: build(m.id),
      }))
    return build(null)
  }, [slots])

  const moduleSlots = slots.filter((s) => s.type === 'module')
  const taskSlots = slots.filter((s) => s.type === 'task')
  const allExpanded = moduleSlots.length === 0 || moduleSlots.every((m) => collapsed[m.id] !== true)

  const moduleById = useMemo(() => {
    const m = new Map<string, ScenarioSlotView>()
    for (const s of slots) {
      if (s.type === 'module') m.set(s.id, s)
    }
    return m
  }, [slots])

  const edNodeById = useMemo(() => {
    const map = new Map<string, EdNode>()
    const walk = (nodes: EdNode[]): void => {
      for (const n of nodes) {
        map.set(n.mod.id, n)
        walk(n.children)
      }
    }
    walk(tree)
    return map
  }, [tree])

  /** 切换选中项时重置依赖搜索与仅看已选 */
  useEffect(() => {
    setDepQ('')
    setDepOnlySel(false)
  }, [sel])

  /** 切换场景或打开子弹窗时收起菜单 */
  useEffect(() => {
    setScnMenuOpen(false)
    setMobDetailMenuOpen(false)
    setRowMenuKey('')
  }, [props.scn.dir, sheet])

  useEffect(() => {
    setMobilePane('tree')
  }, [props.scn.dir])

  /**
   * 依赖候选（v0.45.16）：本框架里**除自己以外的节**（章不参与依赖），按框架顺序排 ——
   * 和树里的顺序一致，选的时候不用去记 id。标题缺失时退回 key/id。
   */
  const depSelected = selSlot != null && selSlot.type === 'task' ? (selSlot.deps ?? []) : []
  const depSlotOf = (id: string): ScenarioSlotView | null => taskSlots.find((s) => s.id === id) ?? null
  const depTitleOf = (id: string): string => {
    const hit = depSlotOf(id)
    if (hit == null) return id
    return (hit.title ?? '').trim() !== '' ? hit.title : (hit.key ?? hit.id)
  }
  const depAllCands = taskSlots.filter((s) => selSlot == null || s.id !== selSlot.id)
  const depCands = depAllCands
    .filter((s) => (!depOnlySel || depSelected.includes(s.id)))
    .filter((s) => {
      const q = depQ.trim().toLowerCase()
      if (q === '') return true
      const parentTitle = s.parent != null ? (moduleById.get(s.parent)?.title ?? '') : ''
      return s.id.toLowerCase().includes(q)
        || (s.title ?? '').toLowerCase().includes(q)
        || (s.key ?? '').toLowerCase().includes(q)
        || parentTitle.toLowerCase().includes(q)
    })
  /** 勾上/取消一个依赖：顺序保留（新增接在末尾，改动只在保存时提交） */
  const toggleTaskDep = (id: string): void => {
    if (selSlot == null) return
    const cur = selSlot.deps ?? []
    patchSel({ deps: cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id] })
  }

  const patchSel = (patch: Partial<ScenarioSlotView>): void => {
    if (selSlot == null) return
    setSlots((cur) => cur.map((s) => (edKeyOf(s) === sel ? { ...s, ...patch } : s)))
    setDirty(true)
    setErr('')
  }

  const descendantsOf = (id: string): Set<string> => {
    const out = new Set<string>([id])
    let grew = true
    while (grew) {
      grew = false
      for (const s of slots) {
        if (s.type !== 'module' || s.parent == null) continue
        if (out.has(s.parent) && !out.has(s.id)) { out.add(s.id); grew = true }
      }
    }
    return out
  }

  /** 父章候选：编辑章时排除自己和后代（防成环）；编辑节时全部章 */
  const parentOptions = (excludeModule: string | null): ScenarioSlotView[] => {
    const bad = excludeModule == null ? new Set<string>() : descendantsOf(excludeModule)
    return moduleSlots.filter((m) => !bad.has(m.id))
  }

  const nextModuleId = (): string => {
    const used = new Set(slots.map((s) => s.id))
    for (let i = 1; i < 10000; i += 1) {
      const id = 'm' + String(i)
      if (!used.has(id)) return id
    }
    return 'm' + String(Date.now())
  }

  const usedKeys = new Set(taskSlots.map((s) => s.key ?? ''))
  const unusedNodes = (data?.nodes ?? []).filter((n) => !usedKeys.has(n.key))
  const firstModuleId = moduleSlots[0]?.id ?? ''

  const openAddModule = (presetParent?: string): void => {
    setAddTitle('')
    setAddParent(presetParent !== undefined ? presetParent : (selSlot?.type === 'module' ? selSlot.id : ''))
    setAddErr('')
    setSheet('addModule')
  }

  const openAddTask = (presetParent?: string): void => {
    const first = unusedNodes[0]
    setAddParent(presetParent !== undefined
      ? presetParent
      : (selSlot?.type === 'module' ? selSlot.id : (selSlot?.parent ?? firstModuleId)))
    setAddKey(first?.key ?? '')
    setAddTaskQ('')
    setAddTaskTag('')
    setAddErr('')
    setSheet('addTask')
  }

  const submitAddModule = (): void => {
    const title = addTitle.trim()
    if (title === '') { setAddErr('先填章标题'); return }
    if (addParent !== '' && !moduleSlots.some((m) => m.id === addParent)) { setAddErr('父章不存在'); return }
    const id = nextModuleId()
    const next: ScenarioSlotView = { type: 'module', id, title, parent: addParent === '' ? null : addParent, deps: [], optional: false }
    setSlots((cur) => [...cur, next])
    setSel(edKeyOf(next))
    setDirty(true)
    setSheet('')
  }

  const submitAddTask = (): void => {
    const node = (data?.nodes ?? []).find((n) => n.key === addKey)
    if (node == null) { setAddErr('先选一个节点'); return }
    if (addParent === '' || !moduleSlots.some((m) => m.id === addParent)) { setAddErr('先选一个所属章'); return }
    if (usedKeys.has(node.key)) { setAddErr('这个节点已经被别的节用了'); return }
    if (slots.some((s) => s.id === node.id)) { setAddErr('节点 id「' + node.id + '」已被别的章/节占用'); return }
    const next: ScenarioSlotView = {
      type: 'task', id: node.id, title: node.title, parent: addParent, key: node.key, deps: [], optional: false,
    }
    setSlots((cur) => [...cur, next])
    setSel(edKeyOf(next))
    setDirty(true)
    setSheet('')
  }

  /** 卸载时清理拖拽悬停展开定时器 */
  useEffect(() => () => {
    if (dragExpandTimerRef.current != null) {
      clearTimeout(dragExpandTimerRef.current.timer)
      dragExpandTimerRef.current = null
    }
  }, [])

  /** 工具条「可选」勾选切换：勾上 = 这一章/节默认不生成。 */
  const toggleOptional = (): void => {
    if (selSlot == null) return
    const next = selSlot.optional !== true
    patchSel({ optional: next })
    props.toast(next
      ? '已设为可选：新建项目时默认不生成这一' + (selSlot.type === 'module' ? '章' : '节')
        + '（需要时在「同步到项目」或项目的「采纳库变更 → 开关」里启用）'
      : '已取消可选：新建项目会生成这一' + (selSlot.type === 'module' ? '章' : '节'))
  }

  const delTargetSlot: ScenarioSlotView | null = (delTargetKey !== ''
    ? slots.find((s) => edKeyOf(s) === delTargetKey)
    : selSlot) ?? null

  /** 删除目标章/节（章会连同整棵子树）；同时把其它节里指向被删节的依赖摘掉 */
  const removeTarget = (): void => {
    const target = delTargetSlot
    if (target == null) return
    const removed = new Set<string>()
    if (target.type === 'module') {
      const mods = descendantsOf(target.id)
      for (const s of slots) {
        if (s.type === 'module') { if (mods.has(s.id)) removed.add(edKeyOf(s)) }
        else if (s.parent != null && mods.has(s.parent)) removed.add(edKeyOf(s))
      }
    } else {
      removed.add(edKeyOf(target))
    }
    const removedIds = new Set<string>()
    for (const key of removed) removedIds.add(key.slice(key.indexOf(':') + 1))
    setSlots((cur) => cur
      .filter((s) => !removed.has(edKeyOf(s)))
      .map((s) => ({ ...s, deps: (s.deps ?? []).filter((d) => !removedIds.has(d)) })))
    setKbSlots((cur) => {
      const next = { ...cur }
      for (const id of removedIds) delete next[id]
      return next
    })
    if (removed.has(sel)) {
      setSel(target.type === 'module'
        ? (target.parent == null ? '' : 'module:' + target.parent)
        : (target.parent == null ? '' : 'module:' + target.parent))
    }
    setDirty(true)
    setDelTargetKey('')
    setSheet('')
  }

  /** 删除确认里要显示的影响面 */
  const removeCount = (): number => {
    const target = delTargetSlot
    if (target == null) return 0
    if (target.type !== 'module') return 1
    const mods = descendantsOf(target.id)
    return slots.filter((s) => (s.type === 'module' ? mods.has(s.id) : (s.parent != null && mods.has(s.parent)))).length
  }

  const clearDragExpandTimer = (): void => {
    if (dragExpandTimerRef.current != null) {
      clearTimeout(dragExpandTimerRef.current.timer)
      dragExpandTimerRef.current = null
    }
  }

  const clearDragState = (): void => {
    clearDragExpandTimer()
    setDragKey('')
    setDropTarget(null)
  }

  const scheduleAutoExpand = (modId: string): void => {
    if (dragExpandTimerRef.current?.modId === modId) return
    clearDragExpandTimer()
    const timer = setTimeout(() => {
      dragExpandTimerRef.current = null
      setCollapsed((c) => (c[modId] === true ? { ...c, [modId]: false } : c))
    }, 450)
    dragExpandTimerRef.current = { modId, timer }
  }

  const computeDropPlacement = (
    dragSlot: ScenarioSlotView,
    targetSlot: ScenarioSlotView,
    clientY: number,
    rect: { top: number; height: number } | null | undefined,
  ): ScenarioDropPlacement | null => {
    const ratio = rect != null && rect.height > 0 ? (clientY - rect.top) / rect.height : 0.5
    if (targetSlot.type === 'task') {
      if (dragSlot.type === 'module') return null
      return ratio < 0.5 ? 'before' : 'after'
    }
    if (dragSlot.type === 'task') {
      return 'inside'
    }
    if (ratio < 0.25) return 'before'
    if (ratio > 0.75) return 'after'
    return 'inside'
  }

  type RowDragEvent = {
    clientY: number
    currentTarget: { getBoundingClientRect?: () => { top: number; height: number }; contains?: (n: unknown) => boolean }
    relatedTarget?: unknown
    dataTransfer?: { effectAllowed?: string; dropEffect?: string; setData?: (t: string, v: string) => void; getData?: (t: string) => string }
    preventDefault: () => void
    stopPropagation: () => void
  }

  const handleRowDragStart = (e: RowDragEvent, slot: ScenarioSlotView): void => {
    if (hasTreeSearch) { e.preventDefault(); return }
    const k = edKeyOf(slot)
    setDragKey(k)
    setDropTarget(null)
    try {
      e.dataTransfer?.setData?.('text/plain', k)
      if (e.dataTransfer != null) e.dataTransfer.effectAllowed = 'move'
    } catch { /* ignore */ }
  }

  const handleRowDragOver = (e: RowDragEvent, targetSlot: ScenarioSlotView): void => {
    if (hasTreeSearch || dragKey === '') return
    const dragSlot = slots.find((s) => edKeyOf(s) === dragKey)
    if (dragSlot == null) return
    const targetKey = edKeyOf(targetSlot)
    const placement = computeDropPlacement(dragSlot, targetSlot, e.clientY, e.currentTarget?.getBoundingClientRect?.())
    if (placement == null || !canDropScenarioSlot(slots, dragKey, targetKey, placement)) {
      clearDragExpandTimer()
      if (dropTarget != null) setDropTarget(null)
      return
    }
    e.preventDefault()
    if (e.dataTransfer != null) e.dataTransfer.dropEffect = 'move'
    if (dropTarget == null || dropTarget.key !== targetKey || dropTarget.placement !== placement) {
      setDropTarget({ key: targetKey, placement })
    }
    if (targetSlot.type === 'module' && placement === 'inside' && collapsed[targetSlot.id] === true) {
      scheduleAutoExpand(targetSlot.id)
    } else {
      clearDragExpandTimer()
    }
  }

  const handleRowDragLeave = (e: RowDragEvent, targetKey: string): void => {
    if (e.currentTarget?.contains?.(e.relatedTarget) === true) return
    if (dropTarget?.key === targetKey) setDropTarget(null)
    clearDragExpandTimer()
  }

  const handleRowDrop = (e: RowDragEvent, targetSlot: ScenarioSlotView): void => {
    e.preventDefault()
    e.stopPropagation()
    const srcKey = dragKey !== '' ? dragKey : (e.dataTransfer?.getData?.('text/plain') ?? '')
    const targetKey = edKeyOf(targetSlot)
    const dragSlot = slots.find((s) => edKeyOf(s) === srcKey)
    const placement: ScenarioDropPlacement | null = dropTarget?.key === targetKey
      ? dropTarget.placement
      : (dragSlot != null ? computeDropPlacement(dragSlot, targetSlot, e.clientY, e.currentTarget?.getBoundingClientRect?.()) : null)
    clearDragState()
    if (srcKey === '' || placement == null) return
    const res = reorderScenarioSlots(slots, srcKey, targetKey, placement)
    if (!res.changed) return
    setSlots(res.slots)
    setDirty(true)
    setSel(srcKey)
    const destParent = placement === 'inside' ? targetSlot.id : targetSlot.parent
    if (destParent != null && destParent !== '') {
      setCollapsed((c) => (c[destParent] === true ? { ...c, [destParent]: false } : c))
    }
  }

  const changeTaskKey = (key: string): void => {
    if (selSlot == null || selSlot.type !== 'task') return
    const node = (data?.nodes ?? []).find((n) => n.key === key)
    if (node == null) return
    if (slots.some((s) => s.type === 'task' && s.key === key && s.id !== selSlot.id)) {
      setErr('这个节点已经被别的节用了')
      return
    }
    if (slots.some((s) => s.id === node.id && edKeyOf(s) !== sel)) {
      setErr('节点 id「' + node.id + '」已被别的章/节占用')
      return
    }
    const next: ScenarioSlotView = { ...selSlot, id: node.id, key: node.key, title: node.title, missing: false }
    const oldId = selSlot.id
    setSlots((cur) => cur.map((s) => {
      const base = edKeyOf(s) === sel ? next : s
      // 换节点会换 id：其它节里指向旧 id 的依赖跟着改，避免保存时被判悬空
      return { ...base, deps: (base.deps ?? []).map((d) => (d === oldId ? node.id : d)) }
    }))
    if (oldId !== node.id && kbSlots[oldId] != null) {
      setKbSlots((cur) => {
        const nextMap = { ...cur }
        nextMap[node.id] = nextMap[oldId]
        delete nextMap[oldId]
        return nextMap
      })
    }
    setSel(edKeyOf(next))
    setDirty(true)
    setErr('')
  }

  /**
   * 打开「同步到项目」（2026-11-24）：只列**绑定了这个场景**的项目，并预先算好结构差异。
   * 同步用的是磁盘上已保存的框架，所以有未保存改动时按钮就是禁用的。
   */
  const openSync = async (): Promise<void> => {
    if (dirty) { props.toast('先保存场景结构，再同步到项目'); return }
    setSheet('sync')
    setSyncErr('')
    setSyncResults(null)
    setSyncProjects([])
    setSyncSel({})
    setSyncIncludeOptional(false)
    setSyncFw(data?.framework.name ?? '')
    setSyncLoading(true)
    try {
      const q = '?dir=' + encodeURIComponent(props.scn.dir)
        + '&framework=' + encodeURIComponent(data?.framework.name ?? '')
      const j = await apiGet<ScenarioSyncTargetsResponse & { error?: string }>(API + '/scenario/projects' + q)
      if (j.ok !== true) { setSyncErr(String(j.error ?? '读取项目列表失败')); return }
      const list = Array.isArray(j.projects) ? j.projects : []
      setSyncFw(j.framework.name)
      setSyncProjects(list)
      // 默认勾上「有有效结构差异、能同步」的项目（按当前分类勾选 + 默认不含可选口径）
      const sel: Record<string, boolean> = {}
      for (const p of list) {
        if (p.error === '' && p.running !== true && effectiveSyncCount(p, syncGroups, false) > 0) sel[p.dir] = true
      }
      setSyncSel(sel)
    } catch (e) {
      setSyncErr(e instanceof Error ? e.message : String(e))
    } finally {
      setSyncLoading(false)
    }
  }

  const submitSync = async (): Promise<void> => {
    if (syncBusy) return
    const dirs = syncProjects
      .filter((p) => p.error === '' && p.running !== true && effectiveSyncCount(p, syncGroups, syncIncludeOptional) > 0 && syncSel[p.dir] === true)
      .map((p) => p.dir)
    if (dirs.length === 0) { setSyncErr('先勾选要同步的项目'); return }
    // 2026-11-24（老板：同步要可选）：只把勾选的几类发过去
    const groups = SYNC_GROUPS_UI.filter((g) => syncGroups[g.key] === true).map((g) => g.key)
    if (groups.length === 0) { setSyncErr('至少勾选一项要同步的内容（新增/取消/换父/改标题/改依赖）'); return }
    setSyncBusy(true)
    setSyncErr('')
    try {
      const j = await apiPost<ScenarioSyncResponse & { error?: string }>(API + '/scenario/sync', {
        dir: props.scn.dir,
        framework: data?.framework.name ?? '',
        projects: dirs,
        structure: groups,
        includeOptional: syncIncludeOptional,
      })
      if (j.ok !== true) { setSyncErr(String(j.error ?? '同步失败')); return }
      const results = Array.isArray(j.results) ? j.results : []
      setSyncResults(results)
      const ok = results.filter((x) => x.ok === true).length
      props.toast('同步到项目：成功 ' + String(ok) + ' 个 / 失败 ' + String(results.length - ok) + ' 个')
      // 刷候选：成功的项目差异应清零；失败项保留原因
      const q = '?dir=' + encodeURIComponent(props.scn.dir)
        + '&framework=' + encodeURIComponent(data?.framework.name ?? '')
      const again = await apiGet<ScenarioSyncTargetsResponse & { error?: string }>(API + '/scenario/projects' + q)
      if (again.ok === true && Array.isArray(again.projects)) {
        setSyncProjects(again.projects)
        // 差异清零的项目不再保持勾选（否则「开始同步」还能点，但实际无事可做）
        setSyncSel((s) => {
          const next: Record<string, boolean> = {}
          for (const p of again.projects) {
            if (s[p.dir] === true && p.error === '' && p.running !== true && effectiveSyncCount(p, syncGroups, syncIncludeOptional) > 0) next[p.dir] = true
          }
          return next
        })
      }
    } catch (e) {
      setSyncErr(e instanceof Error ? e.message : String(e))
    } finally {
      setSyncBusy(false)
    }
  }

  const activeDataName = data != null && data.dir === props.scn.dir ? data.name : null
  const currentScenarioName = activeDataName ?? props.scn.name
  const renameTrimmed = renameVal.trim()
  const renameUnchanged = renameTrimmed === currentScenarioName.trim()
  const canSubmitRename = !renameBusy && renameTrimmed !== '' && !renameUnchanged

  /** 打开重命名弹窗：仅改 scenario.json 的 name，不动框架文件，即使结构有未保存修改也可直接改名 */
  const openRename = (): void => {
    if (busy || renameBusy || loading || data == null) return
    setRenameVal(currentScenarioName)
    setRenameErr('')
    setSheet('rename')
  }

  const submitRename = async (): Promise<void> => {
    if (renameBusy || data == null) return
    const nextName = renameVal.trim()
    const curName = currentScenarioName.trim()
    if (nextName === '') { setRenameErr('场景名称不能为空'); return }
    if (nextName === curName) { setRenameErr('新名称与当前名称相同'); return }
    setRenameBusy(true)
    setRenameErr('')
    try {
      const j = await apiPost<{ ok?: boolean; name?: string; error?: string }>(API + '/scenario/update', {
        dir: props.scn.dir,
        name: nextName,
      })
      if (j.ok !== true) { setRenameErr(String(j.error ?? '重命名失败')); return }
      const finalName = typeof j.name === 'string' && j.name.trim() !== '' ? j.name : nextName
      setData((cur) => (cur == null ? cur : { ...cur, name: finalName }))
      setSheet('')
      props.toast('已重命名为「' + finalName + '」')
      props.onSaved?.()
    } catch (e) {
      setRenameErr(e instanceof Error ? e.message : String(e))
    } finally {
      setRenameBusy(false)
    }
  }

  const save = async (): Promise<boolean> => {
    if (data == null) return false
    setBusy(true)
    setErr('')
    try {
      const knowledgePayload: ScenarioKnowledgeBindings = {
        ...(kbBaseline.length > 0 ? { baseline: kbBaseline } : {}),
        ...(Object.keys(kbSlots).length > 0 ? { slots: kbSlots } : {}),
      }
      const j = await apiPost<ScenarioStructureSaveResponse & { error?: string }>(API + '/scenario/save', {
        dir: props.scn.dir,
        framework: data.framework.name,
        baseSha1: data.framework.sha1,
        docFormatId,
        knowledge: knowledgePayload,
        // 2026-11-24：场景名/描述/版本不再在这个弹窗里改（「基本信息」页已删）。
        // 不传 = 服务端保留原值；只把结构、默认合稿格式与场景知识库绑定写回去。
        slots: slots.map((s) => ({
          type: s.type,
          id: s.id,
          ...(s.type === 'module' ? { title: s.title } : { key: s.key }),
          parent: s.parent,
          deps: s.deps ?? [],
          optional: s.optional === true,
          // 三态：只有读到的框架真写了才带回去；开启独立评审材料时强制写 doc: false + deliverable: true
          ...(s.deliverable === true
            ? {
              doc: false,
              deliverable: true,
              ...(s.type === 'task' && s.deliverableMode !== undefined ? { deliverableMode: s.deliverableMode } : {}),
              ...(s.type === 'task' && s.formatId != null && s.formatId !== '' ? { formatId: s.formatId } : {}),
              ...(s.type === 'task' && s.deliverableTemplate != null && s.deliverableTemplate !== '' ? { deliverableTemplate: s.deliverableTemplate } : {}),
            }
            : (s.doc === undefined ? {} : { doc: s.doc })),
        })),
      })
      if (j.ok !== true) { setErr(String(j.error ?? '保存失败')); return false }
      const savedFmtId = typeof j.docFormatId === 'string' ? j.docFormatId : ''
      setDocFormatId(savedFmtId)
      setKbBaseline(Array.isArray(j.knowledge?.baseline) ? j.knowledge!.baseline : [])
      setKbSlots(j.knowledge?.slots != null ? { ...j.knowledge.slots } : {})
      setData((cur) => (cur == null ? cur : {
        ...cur,
        name: j.name,
        version: j.version,
        description: j.description,
        docFormatId: savedFmtId,
        knowledge: j.knowledge,
        framework: j.framework,
      }))
      setDirty(false)
      setPendingAct(null)
      props.toast('已保存场景结构「' + j.name + '」')
      props.onSaved?.()
      return true
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
      return false
    } finally {
      setBusy(false)
    }
  }

  /** 绑定 Ctrl+S / Cmd+S 直接触发保存（子弹窗打开时不误触） */
  useEffect(() => {
    if (typeof document === 'undefined') return
    const onKey = (e: KeyboardEvent): void => {
      if (sheet !== '') return
      if (isModKey(e) && !e.shiftKey && shortcutKeyOf(e) === 's') {
        e.preventDefault()
        e.stopPropagation()
        if (!busy && !loading && data != null && dirty) void save()
      }
    }
    document.addEventListener('keydown', onKey, true)
    return () => { document.removeEventListener('keydown', onKey, true) }
  })

  const runPendingAction = (act: PendingAction): void => {
    if (act.kind === 'close') { props.onBack(); return }
    if (act.kind === 'switch') { props.onSelectScenario?.(act.scn); return }
    if (act.kind === 'create') { props.onCreateScenario?.(); return }
    props.onDeleteScenario?.(act.scn)
  }

  const requestAction = (act: PendingAction): void => {
    if (dirty) setPendingAct(act)
    else runPendingAction(act)
  }

  const back = (): void => {
    requestAction({ kind: 'close' })
  }

  /** 搜索关键字高亮片段 */
  const hlText = (text: string, q: string): unknown => {
    const trimmed = q.trim()
    if (trimmed === '' || text === '') return text
    const lower = text.toLowerCase()
    const qLower = trimmed.toLowerCase()
    const parts: unknown[] = []
    let pos = 0
    let idx = lower.indexOf(qLower, pos)
    let k = 0
    while (idx >= 0) {
      if (idx > pos) parts.push(text.slice(pos, idx))
      parts.push(h('mark', { key: 'hl-' + String(k++), className: 'sw-scned-hl' }, text.slice(idx, idx + trimmed.length)))
      pos = idx + trimmed.length
      idx = lower.indexOf(qLower, pos)
    }
    if (pos < text.length) parts.push(text.slice(pos))
    return parts.length === 0 ? text : parts
  }

  /** 左侧大纲树即时搜索过滤（命中章则保留其分支，命中节/依赖则自动展开祖先分支） */
  const treeQTrim = treeQ.trim()
  const hasTreeSearch = treeQTrim !== ''
  const filteredTree = useMemo(() => {
    if (!hasTreeSearch) return tree
    const qLower = treeQTrim.toLowerCase()
    const taskMatches = (t: ScenarioSlotView): boolean => {
      if ((t.title ?? '').toLowerCase().includes(qLower)) return true
      if ((t.key ?? '').toLowerCase().includes(qLower)) return true
      if (t.id.toLowerCase().includes(qLower)) return true
      for (const d of (t.deps ?? [])) {
        if (depTitleOf(d).toLowerCase().includes(qLower)) return true
      }
      return false
    }
    const filterNodes = (nodes: EdNode[]): EdNode[] => {
      const out: EdNode[] = []
      for (const n of nodes) {
        const modHit = n.mod.title.toLowerCase().includes(qLower)
        if (modHit) {
          out.push(n)
          continue
        }
        const tasks = n.tasks.filter(taskMatches)
        const children = filterNodes(n.children)
        if (tasks.length > 0 || children.length > 0) {
          out.push({ mod: n.mod, tasks, children })
        }
      }
      return out
    }
    return filterNodes(tree)
  }, [tree, hasTreeSearch, treeQTrim, taskSlots])

  /** 父章面包屑路径（根 → 直接父章） */
  const breadcrumbsOf = (slot: ScenarioSlotView | null): ScenarioSlotView[] => {
    if (slot == null) return []
    const chain: ScenarioSlotView[] = []
    const seen = new Set<string>([slot.id])
    let cur = slot.parent
    while (cur != null && !seen.has(cur)) {
      seen.add(cur)
      const parentMod = moduleById.get(cur)
      if (parentMod == null) break
      chain.unshift(parentMod)
      cur = parentMod.parent
    }
    return chain
  }

  /** 树行右侧的依赖紧凑摘要（悬停看完整依赖列表） */
  const depMetaOf = (t: ScenarioSlotView): { count: number; miss: boolean; tip: string } => {
    const deps = t.deps ?? []
    if (deps.length === 0) return { count: 0, miss: false, tip: '无依赖' }
    const titles = deps.map((id) => depTitleOf(id))
    const miss = deps.some((id) => depSlotOf(id) == null)
    return {
      count: deps.length,
      miss,
      tip: '依赖（' + String(deps.length) + '）：' + titles.join('、') + (miss ? '（含悬空依赖）' : ''),
    }
  }

  const modNumMap = useMemo(() => computeScenarioTreeNumbers(tree), [tree])

  const renderDragGrip = (): unknown => hasTreeSearch
    ? null
    : h('span', { className: 'sw-scned-draggrip', 'aria-hidden': 'true', title: '按住拖拽排序或跨章移动' },
      h('svg', { width: 10, height: 14, viewBox: '0 0 10 14', fill: 'currentColor' },
        h('circle', { cx: 3, cy: 3, r: 1.1 }),
        h('circle', { cx: 7, cy: 3, r: 1.1 }),
        h('circle', { cx: 3, cy: 7, r: 1.1 }),
        h('circle', { cx: 7, cy: 7, r: 1.1 }),
        h('circle', { cx: 3, cy: 11, r: 1.1 }),
        h('circle', { cx: 7, cy: 11, r: 1.1 }),
      ),
    )

  const dropClassOf = (rowKey: string): string => {
    let cls = ''
    if (dragKey === rowKey) cls += ' is-dragging'
    if (dropTarget?.key === rowKey) cls += ' is-drop-' + dropTarget.placement
    return cls
  }

  const renderTask = (t: ScenarioSlotView): unknown => {
    const dep = depMetaOf(t)
    const kbCnt = (kbSlots[t.id] ?? []).length
    const displayTitle = t.title === '' ? '（节点库缺失：' + (t.key ?? '') + '）' : t.title
    const rowKey = edKeyOf(t)
    return h('div', {
      className: 'sw-scned-row is-task' + (sel === rowKey ? ' on' : '') + dropClassOf(rowKey),
      key: 't:' + t.id,
      role: 'button',
      tabIndex: 0,
      draggable: !hasTreeSearch,
      title: displayTitle + '；' + dep.tip + (kbCnt > 0 ? '；已绑知识库 ' + String(kbCnt) + ' 条' : '') + (hasTreeSearch ? '' : '；可拖拽排序或跨章移动'),
      onClick: () => { setSel(rowKey); if (isMobile) setMobilePane('detail') },
      onKeyDown: (e: KeyboardEvent) => {
        if (e.target !== e.currentTarget) return
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          setSel(rowKey)
          if (isMobile) setMobilePane('detail')
        }
      },
      onDragStart: (e: RowDragEvent) => handleRowDragStart(e, t),
      onDragOver: (e: RowDragEvent) => handleRowDragOver(e, t),
      onDragLeave: (e: RowDragEvent) => handleRowDragLeave(e, rowKey),
      onDrop: (e: RowDragEvent) => handleRowDrop(e, t),
      onDragEnd: clearDragState,
    },
      renderDragGrip(),
      h('span', { className: 'sw-scned-dot', 'aria-hidden': 'true' }),
      h('span', { className: 'sw-scned-rt' }, hasTreeSearch ? hlText(displayTitle, treeQTrim) : displayTitle),
      t.missing === true ? h('span', { className: 'sw-scned-missbadge' }, '库缺失') : null,
      t.optional === true ? h('span', { className: 'sw-ed-opt sw-scned-opt', title: '可选：新建项目默认不生成' }, '可选') : null,
      kbCnt > 0 ? h('span', { className: 'sw-scn-kb-badge', title: '已绑定 ' + String(kbCnt) + ' 条知识库资料' }, '知 ' + String(kbCnt)) : null,
      dep.count === 0
        ? null
        : h('span', {
          className: 'sw-scned-dep' + (dep.miss ? ' miss' : ' has'),
          title: dep.tip,
        }, dep.miss ? '悬空 ' + String(dep.count) : '↳ ' + String(dep.count)),
      h(SplitRowMoreMenu, {
        open: rowMenuKey === rowKey,
        ariaLabel: `更多操作：${displayTitle}`,
        title: '更多操作',
        onToggle: () => setRowMenuKey((cur) => (cur === rowKey ? '' : rowKey)),
        onClose: () => setRowMenuKey(''),
      },
        h('button', {
          type: 'button',
          role: 'menuitem',
          className: 'sw-split-more-item danger',
          title: '从框架中删除本节',
          onClick: () => {
            setRowMenuKey('')
            setDelTargetKey(rowKey)
            setSheet('del')
          },
        }, '删除'),
      ),
    )
  }

  const renderMods = (nodes: EdNode[], level: number): unknown[] => nodes.flatMap((n) => {
    const m = n.mod
    const isCollapsed = !hasTreeSearch && collapsed[m.id] === true
    const cnt = edCount(n)
    const isRoot = level === 0
    const isDeliv = m.deliverable === true
    const isPre = isScenarioPreludeModule(m)
    const { numPrefix, displayTitle } = formatScenarioTreeDisplayParts(m.title, modNumMap.get(m.id))
    const kbCnt = (kbSlots[m.id] ?? []).length
    const rowKey = edKeyOf(m)
    return [
      h('div', { className: 'sw-scned-mod' + (isRoot ? ' lv-0' : ' lv-sub'), key: 'm:' + m.id },
        h('div', {
          className: 'sw-scned-row is-mod ' + (isRoot ? 'lv-0' : 'lv-sub') + (sel === rowKey ? ' on' : '') + dropClassOf(rowKey),
          role: 'button',
          tabIndex: 0,
          draggable: !hasTreeSearch,
          title: (numPrefix !== '' ? numPrefix + ' ' : '') + displayTitle + '（' + String(cnt) + ' 节）'
            + (kbCnt > 0 ? '；已绑章级知识库 ' + String(kbCnt) + ' 条（向下自动继承）' : '')
            + (m.optional === true ? '；可选：新建项目默认不生成' : '')
            + (hasTreeSearch ? '' : '；可拖拽排序或调整层级'),
          onClick: () => { setSel(rowKey); if (isMobile) setMobilePane('detail') },
          onKeyDown: (e: KeyboardEvent) => {
            if (e.target !== e.currentTarget) return
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault()
              setSel(rowKey)
              if (isMobile) setMobilePane('detail')
            }
          },
          onDragStart: (e: RowDragEvent) => handleRowDragStart(e, m),
          onDragOver: (e: RowDragEvent) => handleRowDragOver(e, m),
          onDragLeave: (e: RowDragEvent) => handleRowDragLeave(e, rowKey),
          onDrop: (e: RowDragEvent) => handleRowDrop(e, m),
          onDragEnd: clearDragState,
        },
          renderDragGrip(),
          h('span', {
            className: 'sw-scned-caret',
            title: isCollapsed ? '展开' : '折叠',
            onClick: (e: { stopPropagation(): void }) => {
              e.stopPropagation()
              if (hasTreeSearch) return
              setCollapsed((c) => ({ ...c, [m.id]: !isCollapsed }))
            },
          }, isCollapsed ? '▸' : '▾'),
          numPrefix !== ''
            ? h('span', { className: 'sw-scned-num' + (isRoot ? ' lv-0' : '') }, numPrefix)
            : null,
          h('span', { className: 'sw-scned-rt mod' }, hasTreeSearch ? hlText(displayTitle, treeQTrim) : displayTitle),
          isPre ? h('span', { className: 'sw-scned-kind is-pre', title: '前置环节（不编入正文目录编号）' }, '前置') : null,
          isDeliv ? h('span', { className: 'sw-scned-kind is-deliv', title: '独立配套材料模块（不编入正文目录）' }, '配套') : null,
          m.optional === true ? h('span', { className: 'sw-ed-opt sw-scned-opt', title: '可选：新建项目默认不生成' }, '可选') : null,
          kbCnt > 0 ? h('span', { className: 'sw-scn-kb-badge', title: '本章绑定 ' + String(kbCnt) + ' 条知识库资料（章下子节自动继承）' }, '知 ' + String(kbCnt)) : null,
          isRoot || cnt > 1
            ? h('span', { className: 'sw-scned-cnt' + (isRoot ? '' : ' sub'), title: '包含 ' + String(cnt) + ' 节' }, String(cnt))
            : null,
          h(SplitRowMoreMenu, {
            open: rowMenuKey === rowKey,
            ariaLabel: `更多操作：${displayTitle}`,
            title: '更多操作',
            onToggle: () => setRowMenuKey((cur) => (cur === rowKey ? '' : rowKey)),
            onClose: () => setRowMenuKey(''),
          },
            h('button', {
              type: 'button',
              role: 'menuitem',
              className: 'sw-split-more-item danger',
              title: '删除本章及其子项',
              onClick: () => {
                setRowMenuKey('')
                setDelTargetKey(rowKey)
                setSheet('del')
              },
            }, '删除'),
          ),
        ),
        isCollapsed ? null : h('div', { className: 'sw-scned-kids' + (isRoot ? ' lv-0' : '') },
          ...n.tasks.map((t) => renderTask(t)),
          ...renderMods(n.children, level + 1),
        ),
      ),
    ]
  })

  const crumbs = breadcrumbsOf(selSlot)
  const inheritedScenarioKb = useMemo(() => {
    const out: Array<{ kbId: string; chapterId: string; chapterTitle: string }> = []
    const seen = new Set<string>()
    for (const c of crumbs) {
      for (const kbId of kbSlots[c.id] ?? []) {
        if (seen.has(kbId)) continue
        seen.add(kbId)
        out.push({ kbId, chapterId: c.id, chapterTitle: c.title || c.id })
      }
    }
    return out
  }, [crumbs, kbSlots])
  const updateSlotKb = (slotId: string, nextIds: string[]): void => {
    setKbSlots((cur) => {
      const next = { ...cur }
      if (nextIds.length > 0) next[slotId] = [...new Set(nextIds)]
      else delete next[slotId]
      return next
    })
    setDirty(true)
  }
  const selModNode = selSlot?.type === 'module' ? (edNodeById.get(selSlot.id) ?? null) : null
  const selDirectItems: ScenarioSlotView[] = selModNode == null
    ? []
    : [...selModNode.tasks, ...selModNode.children.map((c) => c.mod)]

  const mainHeaderLeftEl = selSlot == null
    ? (dirty
      ? h('div', { className: 'sw-scned-sticky-top' },
        h('span', { className: 'sw-scned-sticky-t' }, '未选中章节'),
        h(UiBadge, { tone: 'amber', size: 'xs', title: '存在未保存改动（Ctrl+S 保存）' }, '未保存'),
      )
      : undefined)
    : [
      h('div', { key: 'scn-top', className: 'sw-scned-sticky-top' },
        h(UiBadge, {
          tone: selSlot.type === 'module' ? 'blue' : 'neutral',
          size: 'xs',
          className: 'sw-ed-tag' + (selSlot.type === 'task' ? ' task' : ''),
        }, selSlot.type === 'module' ? '章' : '节'),
        h('span', { className: 'sw-scned-sticky-t' }, selSlot.type === 'module'
          ? (selSlot.title || '（未命名章）')
          : (selSlot.title === '' ? '（节点库缺失）' : selSlot.title)),
        selSlot.optional === true
          ? h(UiBadge, { tone: 'amber', size: 'xs', className: 'sw-ed-opt', title: '可选：新建项目默认不生成' }, '可选')
          : null,
        dirty
          ? h(UiBadge, { tone: 'amber', size: 'xs', title: '存在未保存改动（Ctrl+S 保存）' }, '未保存')
          : null,
      ),
      h('div', { key: 'scn-path', className: 'sw-scned-sticky-path' },
        crumbs.length === 0
          ? h('span', null, selSlot.type === 'module' ? '根章 · 顶层目录' : '未归属章')
          : crumbs.flatMap((c, idx) => [
            idx > 0 ? h('span', { key: 'sep-' + c.id, className: 'sw-scned-crumb-sep' }, '/') : null,
            h('button', {
              key: 'cr-' + c.id,
              type: 'button',
              className: 'sw-scned-crumb',
              title: '跳转到「' + c.title + '」',
              onClick: () => setSel(edKeyOf(c)),
            }, c.title),
          ]),
      ),
    ]

  const rightCanvasEl = selSlot == null
    ? h(UiEmptyState, { title: '从左侧大纲选择一个章或节进行编辑' })
    : selSlot.type === 'module'
      ? h('div', { className: 'sw-scned-canvas' },
        // 卡片 1 · 章配置
        h('div', { className: 'sw-block' },
          h('div', { className: 'sw-block-h' },
            h('span', {
              title: '章只维护标题与层级，节写什么由节点库决定；左侧大纲可直接拖拽排序或调整归属。勾选下方「设为可选」后，新建项目默认不生成这一章；已有项目可通过「同步到项目」或项目内开关启用。',
            }, '章配置'),
          ),
          h('div', { className: 'sw-block-b' },
            h('div', { className: 'sw-scned-grid2' },
              h('div', { className: 'sw-field' },
                h('label', { htmlFor: 'sw-ed-mod-title' }, '章标题'),
                h('input', {
                  id: 'sw-ed-mod-title',
                  className: 'sw-input',
                  value: selSlot.title,
                  placeholder: '输入章标题…',
                  onInput: (e: { target: { value: string } }) => patchSel({ title: e.target.value }),
                }),
              ),
              h('div', { className: 'sw-field' },
                h('label', { htmlFor: 'sw-ed-mod-parent' }, '父章'),
                h(UiSelectMenu, {
                  id: 'sw-ed-mod-parent',
                  block: true,
                  ariaLabel: '父章',
                  value: selSlot.parent ?? '',
                  searchable: parentOptions(selSlot.id).length > 8,
                  options: [
                    { value: '', label: '（根章：直接挂在顶层目录）' },
                    ...parentOptions(selSlot.id).map((m) => ({ value: m.id, label: m.title })),
                  ],
                  onChange: (val: string) => patchSel({ parent: val === '' ? null : val }),
                }),
              ),
            ),
            h('div', { className: 'sw-scned-optrow' },
              h('label', { className: 'sw-scned-optchk' },
                h('input', {
                  type: 'checkbox',
                  checked: selSlot.optional === true,
                  onChange: toggleOptional,
                }),
                h('span', null, '设为可选（新建项目默认不生成，可按需开启）'),
              ),
            ),
          ),
        ),
        // 卡片 1.5 · 本章关联知识库（章下全部小节自动继承）
        h(ScenarioSlotKnowledgeCard, {
          slotType: 'module',
          slotId: selSlot.id,
          boundIds: kbSlots[selSlot.id] ?? [],
          inheritedFromAncestors: inheritedScenarioKb,
          kbMap,
          disabled: busy || loading || data == null,
          onPick: () => setKbPicker({ kind: 'slot', slotId: selSlot.id, slotType: 'module', title: selSlot.title || selSlot.id }),
          onRemove: (kbId) => updateSlotKb(selSlot.id, (kbSlots[selSlot.id] ?? []).filter((x) => x !== kbId)),
        }),
        // 卡片 2 · 本章内容一览
        h('div', { className: 'sw-block' },
          h('div', { className: 'sw-block-h' },
            h('span', null, '本章内容一览'),
            h(UiBadge, { tone: 'neutral', size: 'xs' },
              selModNode == null
                ? '0 项'
                : (selModNode.children.length > 0
                  ? String(selModNode.children.length) + ' 子章 · ' + String(selModNode.tasks.length) + ' 直属节'
                  : String(selModNode.tasks.length) + ' 节')),
            h('span', { className: 'sw-grow' }),
            h('button', {
              type: 'button',
              className: 'sw-mini',
              disabled: loading || data == null,
              title: '直接在本章下添加一个节',
              onClick: () => openAddTask(selSlot.id),
            }, '+ 在本章添加节'),
            h('button', {
              type: 'button',
              className: 'sw-mini',
              disabled: loading || data == null,
              title: '直接在本章下添加一个子章',
              onClick: () => openAddModule(selSlot.id),
            }, '+ 添加子章'),
          ),
          h('div', { className: 'sw-block-b sw-scned-listb' },
            selDirectItems.length === 0
              ? h('div', { className: 'sw-scned-subempty' }, '本章下暂无子章或节，点击右上角「+ 在本章添加节」或「+ 添加子章」快速添加。')
              : h('div', { className: 'sw-scned-sublist' },
                ...selDirectItems.map((item, idx) => {
                  const isMod = item.type === 'module'
                  const childNode = isMod ? edNodeById.get(item.id) : null
                  const dep = isMod ? null : depMetaOf(item)
                  const titleText = item.title === '' ? '（节点库缺失：' + (item.key ?? '') + '）' : item.title
                  return h('button', {
                    key: edKeyOf(item),
                    type: 'button',
                    className: 'sw-scned-subrow',
                    title: '点击跳转到「' + titleText + '」编辑' + (dep != null ? '；' + dep.tip : ''),
                    onClick: () => setSel(edKeyOf(item)),
                  },
                    h('span', { className: 'sw-scned-subidx' }, String(idx + 1)),
                    h('span', { className: 'sw-ed-tag' + (isMod ? '' : ' task') }, isMod ? '章' : '节'),
                    h('span', { className: 'sw-scned-subt' }, titleText),
                    item.missing === true ? h('span', { className: 'sw-scned-missbadge' }, '库缺失') : null,
                    item.deliverable === true ? h('span', { className: 'sw-ed-opt' }, '配套材料') : null,
                    item.optional === true ? h('span', { className: 'sw-ed-opt' }, '可选') : null,
                    isMod
                      ? h('span', { className: 'sw-scned-cnt' }, String(childNode == null ? 0 : edCount(childNode)) + ' 节')
                      : dep != null && dep.count > 0
                        ? h('span', { className: 'sw-scned-dep' + (dep.miss ? ' miss' : ' has'), title: dep.tip }, dep.miss ? '悬空 ' + String(dep.count) : '↳ ' + String(dep.count))
                        : null,
                    h('span', { className: 'sw-scned-subarr', 'aria-hidden': 'true' }, '›'),
                  )
                }),
              ),
          ),
        ),
      )
      : h('div', { className: 'sw-scned-canvas' },
        selSlot.missing === true
          ? h('div', { className: 'sw-ed-banner', role: 'alert' }, '节点库缺这个 key：「' + (selSlot.key ?? '') + '」。保存会被拒绝；请先补库或在下方更换节点。')
          : null,
        // 卡片 1 · 节归属
        h('div', { className: 'sw-block' },
          h('div', { className: 'sw-block-h' },
            h('span', {
              title: '节标题、正文与提示词归「节点管理」维护，这里只管目录位置与前置依赖；左侧大纲可直接拖拽排序或跨章移动，勾选下方「设为可选」后新建项目默认不生成这一节。',
            }, '节归属'),
            selSlot.key != null && selSlot.key !== ''
              ? h('span', { className: 'sw-scned-keypill', title: '对应节点库 key' }, selSlot.key)
              : null,
          ),
          h('div', { className: 'sw-block-b' },
            h('div', { className: 'sw-scned-grid2' },
              h('div', { className: 'sw-field' },
                h('label', { htmlFor: 'sw-ed-task-parent' }, '所属章'),
                h(UiSelectMenu, {
                  id: 'sw-ed-task-parent',
                  block: true,
                  ariaLabel: '所属章',
                  value: selSlot.parent ?? '',
                  searchable: moduleSlots.length > 8,
                  options: moduleSlots.map((m) => ({ value: m.id, label: m.title })),
                  onChange: (val: string) => patchSel({ parent: val }),
                }),
              ),
              h('div', { className: 'sw-field' },
                h('label', { htmlFor: 'sw-ed-task-key' }, '对应节点（来自节点库）'),
                h(UiSelectMenu, {
                  id: 'sw-ed-task-key',
                  block: true,
                  ariaLabel: '对应节点（来自节点库）',
                  searchable: true,
                  searchPlaceholder: '搜索节点名称或 key…',
                  menuMaxWidth: 420,
                  value: selSlot.key ?? '',
                  options: (data?.nodes ?? [])
                    .filter((n) => n.key === selSlot.key || !usedKeys.has(n.key))
                    .map((n) => ({ value: n.key, label: n.title, badge: n.key, title: n.title + '（' + n.key + '）' })),
                  onChange: (val: string) => changeTaskKey(val),
                }),
              ),
            ),
            h('div', { className: 'sw-scned-optrow' },
              h('label', { className: 'sw-scned-optchk' },
                h('input', {
                  type: 'checkbox',
                  checked: selSlot.optional === true,
                  onChange: toggleOptional,
                }),
                h('span', null, '设为可选（新建项目默认不生成，可按需开启）'),
              ),
            ),
          ),
        ),
        // 卡片 1.5 · 本节关联知识库（含所属章自动继承展示）
        h(ScenarioSlotKnowledgeCard, {
          slotType: 'task',
          slotId: selSlot.id,
          boundIds: kbSlots[selSlot.id] ?? [],
          inheritedFromAncestors: inheritedScenarioKb,
          kbMap,
          disabled: busy || loading || data == null,
          onPick: () => setKbPicker({ kind: 'slot', slotId: selSlot.id, slotType: 'task', title: selSlot.title || selSlot.key || selSlot.id }),
          onRemove: (kbId) => updateSlotKb(selSlot.id, (kbSlots[selSlot.id] ?? []).filter((x) => x !== kbId)),
        }),
        // 卡片 2 · 前置依赖
        h('div', { className: 'sw-block' },
          h('div', { className: 'sw-block-h' },
            h('span', {
              title: '只能选本框架里已有的节；上游节会先生成完成，本节生成时可读取其产物。保存时服务端会校验悬空或指向自己。',
            }, '前置依赖'),
            h(UiBadge, { tone: 'neutral', size: 'xs' },
              depSelected.length === 0 ? '无依赖' : '已选 ' + String(depSelected.length) + ' 项'),
          ),
          h('div', { className: 'sw-block-b sw-scned-depbody' },
            depSelected.length === 0
              ? h('div', { className: 'sw-scned-depempty' }, '无前置依赖：这一节生成时不读取上游产物')
              : h('div', { className: 'sw-dep-chips' }, ...depSelected.map((id) => {
                const slotHit = depSlotOf(id)
                const parentTitle = slotHit?.parent != null ? (moduleById.get(slotHit.parent)?.title ?? '') : ''
                return h('span', {
                  key: 'dep-' + id,
                  className: 'sw-dep-chip' + (slotHit == null ? ' miss' : ''),
                  title: (parentTitle !== '' ? parentTitle + ' / ' : '') + depTitleOf(id) + '（' + id + '）',
                },
                  h('span', {
                    className: 'sw-dep-chip-t sw-mq-wrap is-inline sw-pill-mq',
                    'data-sw-mq-auto': '1',
                  }, h('span', { className: 'sw-mq-inner' }, depTitleOf(id))),
                  h('button', {
                    className: 'sw-dep-x', type: 'button',
                    'aria-label': '移除依赖 ' + depTitleOf(id),
                    title: '移除这个依赖（保存后生效）',
                    onClick: () => toggleTaskDep(id),
                  }, '×'))
              })),
            h('div', { className: 'sw-scned-deppick' },
              h('div', { className: 'sw-scned-deptools' },
                h('div', { className: 'sw-scned-searchbox' },
                  h('input', {
                    className: 'sw-input sw-scned-q',
                    value: depQ,
                    placeholder: '按节名称、所属章或 key 搜索候选依赖…',
                    'aria-label': '过滤依赖候选',
                    onInput: (e: { target: { value: string } }) => setDepQ(e.target.value),
                  }),
                  depQ !== ''
                    ? h('button', {
                      type: 'button',
                      className: 'sw-scned-qclr',
                      'aria-label': '清空依赖搜索',
                      onClick: () => setDepQ(''),
                    }, '×')
                    : null,
                ),
                depSelected.length > 0
                  ? h('button', {
                    type: 'button',
                    className: 'sw-mini' + (depOnlySel ? ' on' : ''),
                    onClick: () => setDepOnlySel((v) => !v),
                  }, depOnlySel ? '显示全部' : '仅看已选')
                  : null,
                h('span', { className: 'sw-scned-depcnt' },
                  String(depCands.length) + ' / ' + String(depAllCands.length) + ' 节'),
              ),
              depCands.length === 0
                ? h('div', { className: 'sw-scned-subempty' },
                  taskSlots.length <= 1 ? '框架里还没有其它节可选' : '没有匹配的节')
                : h('div', { className: 'sw-scned-deplist' }, ...depCands.map((s) => {
                  const checked = depSelected.includes(s.id)
                  const pTitle = s.parent != null ? (moduleById.get(s.parent)?.title ?? '') : ''
                  const sTitle = (s.title ?? '').trim() !== '' ? s.title : (s.key ?? '（节点库缺失）')
                  return h('label', {
                    key: 'cand-' + s.id,
                    className: 'sw-scned-depitem' + (checked ? ' on' : ''),
                    title: (pTitle !== '' ? pTitle + ' / ' : '') + sTitle + '（' + (s.key ?? s.id) + '）',
                  },
                    h('input', {
                      type: 'checkbox',
                      checked,
                      onChange: () => toggleTaskDep(s.id),
                    }),
                    h('span', { className: 'sw-scned-depitem-t' }, sTitle),
                    pTitle !== ''
                      ? h('span', { className: 'sw-scned-depitem-m', title: pTitle },
                        h('span', { className: 'sw-mq-wrap is-inline sw-pill-mq', 'data-sw-mq-auto': '1' },
                          h('span', { className: 'sw-mq-inner' }, pTitle),
                        ),
                      )
                      : null,
                  )
                })),
            ),
          ),
        ),
      )

  const warnSummary = data != null && data.warnings.length > 0
    ? '\n场景提醒：' + data.warnings.slice(0, 3).join('；')
    : ''

  const scenarioList = props.scenarios ?? []
  const lastSceneLocked = scenarioList.length <= 1
  const scenarioOptions: UiSelectOption[] = scenarioList.map((s) => {
    const label = s.dir === props.scn.dir && activeDataName != null ? activeDataName : s.name
    return { value: s.dir, label, title: label + '（' + s.dir + '）' }
  })
  const frameworkOptions: UiSelectOption[] = data != null
    ? data.frameworks.map((f) => ({ value: f.name, label: f.name }))
    : []
  const formatOptions: UiSelectOption[] = [
    { value: '', label: '跟随全局默认（当前：' + defaultFormatName + '）' },
    ...(docFormatId !== '' && !formatList.some((f) => f.id === docFormatId)
      ? [{ value: docFormatId, label: docFormatId + '（已删除）' }]
      : []),
    ...formatList.map((f) => ({
      value: f.id,
      label: f.name,
      badge: f.isDefault ? '默认' : undefined,
      title: f.name + (f.isDefault ? '（默认）' : ''),
    })),
  ]

  const selectedFormatName = docFormatId === ''
    ? defaultFormatName
    : (formatList.find((f) => f.id === docFormatId)?.name ?? (docFormatId + '（已删除）'))
  const formatTriggerLabel = '格式：' + selectedFormatName
  const formatTriggerTitle = docFormatId === ''
    ? '默认合稿格式：跟随全局默认（当前：' + defaultFormatName + '）'
    : '默认合稿格式：' + selectedFormatName

  const renderMobileExtraMenuItems = (closeMenu: () => void): unknown[] => [
    h('button', {
      key: 'mob-act-fmt',
      type: 'button',
      role: 'menuitem',
      className: 'sw-split-more-item is-rich',
      disabled: busy || loading || data == null,
      title: formatTriggerTitle,
      onClick: () => { closeMenu(); setSheet('format') },
    },
      h('span', { className: 'sw-split-more-item-t' }, '排版格式选择'),
      h('span', { className: 'sw-split-more-item-sub' }, selectedFormatName),
    ),
    h('button', {
      key: 'mob-act-kb',
      type: 'button',
      role: 'menuitem',
      className: 'sw-split-more-item' + (kbBaseline.length > 0 ? ' is-rich' : ''),
      disabled: busy || loading || data == null,
      title: '配置场景通用知识（注入新建项目所有章节底座）',
      onClick: () => { closeMenu(); setKbPicker({ kind: 'baseline' }) },
    }, kbBaseline.length > 0
      ? [
        h('span', { key: 't', className: 'sw-split-more-item-t' }, '通用知识'),
        h('span', { key: 's', className: 'sw-split-more-item-sub' }, '已关联 ' + String(kbBaseline.length) + ' 条'),
      ]
      : '通用知识'),
    h('button', {
      key: 'mob-act-sync',
      type: 'button',
      role: 'menuitem',
      className: 'sw-split-more-item',
      disabled: loading || data == null || dirty,
      title: dirty
        ? '先保存场景结构，再同步到项目（同步用的是已保存的框架）'
        : '把这里的章/节结构同步给已有项目',
      onClick: () => { closeMenu(); void openSync() },
    }, '同步到项目'),
    h('div', { key: 'mob-act-sep', className: 'sw-split-more-sep', role: 'separator' }),
    h('button', {
      key: 'mob-act-help',
      type: 'button',
      role: 'menuitem',
      className: 'sw-split-more-item',
      title: '查看场景结构与同步规则说明',
      onClick: () => { closeMenu(); setSheet('help') },
    }, '说明'),
  ]

  const scnSideTitleEl = h('div', { className: 'sw-scned-sidehead sw-scned-headl' },
    scenarioList.length > 0 && props.onSelectScenario != null
      ? h(UiSelectMenu, {
        className: 'sw-scned-scnsel',
        ariaLabel: '切换场景',
        value: props.scn.dir,
        disabled: busy,
        title: '切换当前编辑的场景（' + props.scn.dir + '）',
        menuMinWidth: 200,
        options: scenarioOptions,
        onChange: (nextDir) => {
          const target = scenarioList.find((s) => s.dir === nextDir)
          if (target != null && target.dir !== props.scn.dir) {
            requestAction({ kind: 'switch', scn: target })
          }
        },
      })
      : h(UiBadge, { tone: 'blue', size: 'sm', className: 'sw-scned-namepill', title: props.scn.dir }, currentScenarioName),
    data != null && data.frameworks.length > 1
      ? h(UiSelectMenu, {
        className: 'sw-scned-fwsel',
        ariaLabel: '切换框架',
        value: data.framework.name,
        disabled: dirty || busy,
        title: dirty ? '先保存或放弃改动再换框架' : '切换要编辑的框架',
        menuMinWidth: 180,
        options: frameworkOptions,
        onChange: (nextFw) => { void load(nextFw) },
      })
      : null,
    h(SplitActionMenuButton, {
      open: scnMenuOpen,
      onToggle: () => setScnMenuOpen((v) => !v),
      onClose: () => setScnMenuOpen(false),
      label: '···',
      buttonClassName: 'sw-mini sw-split-more-btn sw-scned-more-btn',
      ariaLabel: '场景更多操作',
      title: '场景操作（重命名 / 新建 / 删除）',
      menuAriaLabel: '场景更多操作',
    },
      h('button', {
        type: 'button',
        role: 'menuitem',
        className: 'sw-split-more-item',
        disabled: busy || renameBusy || loading || data == null,
        title: '修改当前场景的显示名称（不影响目录与已有项目绑定）',
        onClick: () => { setScnMenuOpen(false); openRename() },
      }, '重命名当前场景'),
      props.onCreateScenario != null
        ? h('button', {
          type: 'button',
          role: 'menuitem',
          className: 'sw-split-more-item',
          disabled: busy || loading,
          title: '复制现有场景包或空白新建一个场景',
          onClick: () => { setScnMenuOpen(false); requestAction({ kind: 'create' }) },
        }, '+ 新建场景')
        : null,
      props.onDeleteScenario != null
        ? h('div', { className: 'sw-split-more-sep', role: 'separator' })
        : null,
      props.onDeleteScenario != null
        ? h('button', {
          type: 'button',
          role: 'menuitem',
          className: 'sw-split-more-item danger',
          disabled: busy || loading || lastSceneLocked,
          title: lastSceneLocked
            ? '至少要保留一个场景：这是最后一个，不能删除'
            : '删除当前场景包（整个目录删除，不可恢复）',
          onClick: () => { setScnMenuOpen(false); requestAction({ kind: 'delete', scn: props.scn }) },
        }, '删除当前场景')
        : null,
      ...(isMobile
        ? [
          h('div', { key: 'scn-mob-sep', className: 'sw-split-more-sep', role: 'separator' }),
          ...renderMobileExtraMenuItems(() => setScnMenuOpen(false)),
        ]
        : []),
    ),
  )

  const addOutlineMenuBtnEl = h(SplitAddMenuButton, {
    label: '+ 新增',
    disabled: loading || data == null,
    ariaLabel: '新增章或节',
    title: '向场景框架添加章或节',
    items: [
      {
        key: 'add-module',
        label: '添加章',
        desc: '向场景框架添加新章或子章',
        disabled: loading || data == null,
        onSelect: () => openAddModule(),
      },
      {
        key: 'add-task',
        label: '添加节',
        desc: moduleSlots.length === 0 ? '请先添加一个章' : '从节点库挑一个节点加到章下',
        disabled: loading || data == null || moduleSlots.length === 0,
        onSelect: () => openAddTask(),
      },
    ],
  })

  const scnHelpItems: Array<{ label: string; value: string } | string> = [
    { label: '目录规模', value: String(moduleSlots.length) + ' 章 · ' + String(taskSlots.length) + ' 节' },
    { label: '场景目录', value: props.scn.dir },
    '章只维护标题、层级与可选开关；节标题、正文与提示词归「节点管理」维护，左侧大纲支持直接拖拽排序或跨章调整归属。',
    '前置依赖只能选择本框架内已有的节，上游节先生成完成供本节读取产物；保存后影响后续新建项目，已有项目请点「同步到项目」。',
    ...(warnSummary !== '' ? [warnSummary.trim()] : []),
  ]

  const scnHelpBtn = h(InfoHelpButton, {
    title: '场景结构说明',
    items: scnHelpItems,
  })

  const desktopWinControlsEl = props.modal === true
    ? h(SplitModalWinControls, {
      fullscreen: isFullscreen,
      onToggleFullscreen: () => setFullscreen((v) => !v),
      onClose: back,
      help: scnHelpBtn,
    })
    : scnHelpBtn

  const scnMainActsEl = [
    h(UiSelectMenu, {
      key: 'scn-act-fmt',
      className: 'sw-scned-fmtsel',
      ariaLabel: '默认合稿格式',
      title: formatTriggerTitle,
      triggerLabel: formatTriggerLabel,
      value: docFormatId,
      disabled: busy || loading || data == null,
      align: 'right',
      menuMinWidth: 240,
      options: formatOptions,
      onChange: (next) => {
        setDocFormatId(next)
        setDirty(true)
      },
    }),
    h(ScenarioBaselineKnowledgeControl, {
      key: 'scn-act-kb',
      baselineIds: kbBaseline,
      kbMap,
      disabled: busy || loading || data == null,
      onOpen: () => setKbPicker({ kind: 'baseline' }),
    }),
    h(UiButton, {
      key: 'scn-act-sync',
      variant: 'soft',
      size: 'sm',
      disabled: loading || data == null || dirty,
      title: dirty
        ? '先保存场景结构，再同步到项目（同步用的是已保存的框架）'
        : '把这里的章/节结构同步给已有项目：新增/取消/换父/改标题/改依赖；产物与确认状态保留',
      onClick: () => { void openSync() },
    }, '同步到项目'),
    h(UiButton, {
      key: 'scn-act-save',
      variant: 'primary',
      size: 'sm',
      disabled: busy || loading || data == null || !dirty,
      title: dirty ? '保存场景结构到场景包（Ctrl+S）' : '没有未保存的改动（Ctrl+S）',
      onClick: () => { void save() },
    }, h(UiIcon, { name: 'save' }), busy ? '保存中…' : '保存'),
    props.modal !== true
      ? h(UiButton, { key: 'scn-act-back', variant: 'soft', size: 'sm', onClick: back }, '返回')
      : null,
  ]

  const mobileDetailTitle = selSlot == null
    ? '场景详情'
    : (selSlot.type === 'module'
      ? (selSlot.title || '（未命名章）')
      : (selSlot.title === '' ? '（节点库缺失）' : selSlot.title))

  const mobileTreeHeadRightEl = h('div', { className: 'sw-scned-mob-treeacts', 'data-sw-no-swipe-back': '1' },
    dirty
      ? h(UiButton, {
        variant: 'primary',
        size: 'sm',
        disabled: busy || loading || data == null,
        title: '保存场景结构到场景包（Ctrl+S）',
        onClick: () => { void save() },
      }, busy ? '保存中…' : '保存')
      : null,
    addOutlineMenuBtnEl,
  )

  const mobileDetailHeadLeftEl = h('div', { className: 'sw-scned-mob-headl', 'data-sw-no-swipe-back': '1' },
    h('button', {
      type: 'button',
      className: 'sw-mob-backbtn',
      onClick: () => { setMobDetailMenuOpen(false); setMobilePane('tree') },
    }, '‹ 目录'),
    selSlot != null
      ? h(UiBadge, {
        tone: selSlot.type === 'module' ? 'blue' : 'neutral',
        size: 'xs',
        className: 'sw-ed-tag' + (selSlot.type === 'task' ? ' task' : ''),
      }, selSlot.type === 'module' ? '章' : '节')
      : null,
  )

  const mobileDetailHeadRightEl = h('div', { className: 'sw-scned-mob-detacts', 'data-sw-no-swipe-back': '1' },
    h(UiButton, {
      variant: 'primary',
      size: 'sm',
      disabled: busy || loading || data == null || !dirty,
      title: dirty ? '保存场景结构到场景包（Ctrl+S）' : '没有未保存的改动（Ctrl+S）',
      onClick: () => { void save() },
    }, h(UiIcon, { name: 'save' }), busy ? '保存中…' : '保存'),
    h(SplitActionMenuButton, {
      open: mobDetailMenuOpen,
      onToggle: () => setMobDetailMenuOpen((v) => !v),
      onClose: () => setMobDetailMenuOpen(false),
      label: '···',
      buttonClassName: 'sw-uip-btn is-soft is-sm sw-scned-more-btn',
      ariaLabel: '场景更多操作',
      title: '排版格式 / 通用知识 / 同步到项目 / 说明',
      menuAriaLabel: '场景更多操作',
      align: 'right',
    }, ...renderMobileExtraMenuItems(() => setMobDetailMenuOpen(false))),
  )

  const pendingMsg = pendingAct == null
    ? ''
    : pendingAct.kind === 'close'
      ? '当前场景结构有未保存的改动：' + (props.modal === true ? '关闭后改动会丢失' : '返回后改动会丢失') + '，也可以先保存再离开。'
      : pendingAct.kind === 'switch'
        ? '当前场景结构有未保存的改动：切换到「' + pendingAct.scn.name + '」前，请先保存或放弃当前修改。'
        : pendingAct.kind === 'create'
          ? '当前场景结构有未保存的改动：新建场景前，请先保存或放弃当前修改。'
          : '当前场景结构有未保存的改动：删除场景前，请先保存或放弃当前修改。'

  const pendingSaveLabel = pendingAct == null
    ? '保存'
    : pendingAct.kind === 'close'
      ? (props.modal === true ? '保存并关闭' : '保存并返回')
      : pendingAct.kind === 'switch'
        ? '保存并切换'
        : '保存并继续'

  const pendingDiscardLabel = pendingAct == null
    ? '放弃'
    : pendingAct.kind === 'close'
      ? (props.modal === true ? '放弃并关闭' : '放弃并返回')
      : pendingAct.kind === 'switch'
        ? '放弃并切换'
        : '放弃并继续'

  const fixedBannersEl = (pendingAct != null && dirty) || (data != null && data.warnings.length > 0) || err !== ''
    ? h('div', { className: 'sw-scned-banners' },
      pendingAct != null && dirty
        ? h('div', { className: 'sw-closeguard', role: 'alert' },
          h('span', null, pendingMsg),
          h('span', { className: 'sw-grow' }),
          h('button', {
            type: 'button',
            className: 'sw-btn pri',
            disabled: busy,
            onClick: () => {
              const act = pendingAct
              void (async () => {
                if (await save()) {
                  setPendingAct(null)
                  runPendingAction(act)
                }
              })()
            },
          }, busy ? '保存中…' : pendingSaveLabel),
          h('button', {
            type: 'button',
            className: 'sw-btn',
            onClick: () => {
              const act = pendingAct
              setPendingAct(null)
              runPendingAction(act)
            },
          }, pendingDiscardLabel),
          h('button', {
            type: 'button',
            className: 'sw-btn',
            onClick: () => setPendingAct(null),
          }, '继续编辑'),
        )
        : null,
      data != null && data.warnings.length > 0
        ? h('div', { className: 'sw-warn', role: 'status' },
          '场景提醒：' + data.warnings.slice(0, 3).join('；') + (data.warnings.length > 3 ? '…（共 ' + String(data.warnings.length) + ' 条）' : ''))
        : null,
      err !== ''
        ? h('div', { className: 'sw-create-err sw-ed-err', role: 'alert' }, err)
        : null,
    )
    : null

  const scnSideTopEl = h('div', { className: 'sw-scned-ltop' },
    h(SplitModalSearchInput, {
      value: treeQ,
      onChange: setTreeQ,
      placeholder: '搜索章/节…',
      ariaLabel: '搜索章或节',
      inputClassName: 'sw-scned-q',
      clearLabel: '清空搜索',
    }),
    h(UiButton, {
      variant: 'soft',
      size: 'sm',
      className: 'sw-scned-foldbtn',
      disabled: moduleSlots.length === 0 || hasTreeSearch,
      title: hasTreeSearch ? '搜索时已自动展开命中分支；清空搜索恢复原折叠态' : (allExpanded ? '折叠全部章节，仅看根章总览' : '展开全部章与节'),
      onClick: () => {
        const next: Record<string, boolean> = {}
        if (allExpanded) for (const m of moduleSlots) next[m.id] = true
        setCollapsed(next)
      },
    }, allExpanded ? '收起' : '展开'),
  )

  const scnSideBodyEl = h('div', { className: 'sw-scned-tree' },
    loading
      ? h(UiEmptyState, { compact: true, title: '正在读取场景结构…' })
      : slots.length === 0
        ? h(UiEmptyState, {
          compact: true,
          title: '这个框架还没有章/节',
          description: '点击上方「+ 新增」添加第一个章，再在章下添加节。',
        })
        : filteredTree.length === 0
          ? h(UiEmptyState, { compact: true, title: '没有匹配的章或节，换个关键词试试' })
          : renderMods(filteredTree, 0),
  )

  const workbenchEl = h('div', { className: 'sw-scned' },
    isMobile ? fixedBannersEl : null,
    h(SplitModalFrame, {
      isMobile,
      mobilePane: mobilePane === 'tree' ? 'list' : 'detail',
      sideClassName: 'sw-scned-left',
      rightClassName: 'sw-scned-main',
      sideTitle: scnSideTitleEl,
      sideActions: addOutlineMenuBtnEl,
      sideTop: scnSideTopEl,
      sideBody: scnSideBodyEl,
      mainEmpty: selSlot == null && !dirty,
      mainHeaderLeft: !isMobile ? mainHeaderLeftEl : undefined,
      mainHeaderLeftClassName: 'sw-scned-sticky-l',
      mainHeaderActions: !isMobile ? scnMainActsEl : undefined,
      winControls: desktopWinControlsEl,
      body: [
        !isMobile ? fixedBannersEl : null,
        rightCanvasEl,
      ],
    }),
    sheet === 'format'
      ? h(Sheet, {
        key: 'ed-fmt',
        title: '排版格式选择',
        sub: '为当前场景指定默认合稿格式（保存场景后生效）',
        onClose: () => setSheet(''),
        footer: h('div', { className: 'sw-sheet-f' },
          h('span', { className: 'sw-grow' }),
          h(UiButton, { variant: 'primary', size: 'md', onClick: () => setSheet('') }, '完成'),
        ),
      },
        h('div', { className: 'sw-form' },
          h('div', { className: 'sw-field' },
            h('label', null, '默认合稿格式'),
            h(UiSelectMenu, {
              block: true,
              ariaLabel: '默认合稿格式',
              value: docFormatId,
              disabled: busy || loading || data == null,
              searchable: formatOptions.length > 8,
              options: formatOptions,
              onChange: (next) => {
                setDocFormatId(next)
                setDirty(true)
              },
            }),
          ),
          h('div', { className: 'sw-form-hint' }, '当前选择：' + formatTriggerTitle + '。修改后请点击顶栏「保存」写入场景配置。'),
        ),
      )
      : null,
    sheet === 'help'
      ? h(Sheet, {
        key: 'ed-help',
        title: '场景结构说明',
        onClose: () => setSheet(''),
        footer: h('div', { className: 'sw-sheet-f' },
          h('span', { className: 'sw-grow' }),
          h(UiButton, { variant: 'primary', size: 'md', onClick: () => setSheet('') }, '知道了'),
        ),
      },
        h('div', { className: 'sw-form' },
          ...scnHelpItems.map((it, idx) => typeof it === 'string'
            ? h('div', { key: 'sh-' + String(idx), className: 'sw-form-hint' }, it)
            : h('div', { key: 'sh-' + String(idx), className: 'sw-scned-helprow' },
              h('span', { className: 'sw-scned-helplbl' }, it.label),
              h('span', { className: 'sw-scned-helpval' }, it.value),
            )),
        ),
      )
      : null,
    sheet === 'rename'
      ? h(Sheet, {
        key: 'ed-rename',
        title: '重命名场景',
        sub: currentScenarioName,
        onClose: () => { if (!renameBusy) setSheet('') },
        footer: h('div', { className: 'sw-sheet-f' },
          h('span', { className: 'sw-footl' }, 'Enter 提交 · Esc 关闭'),
          h('span', { className: 'sw-grow' }),
          h('button', {
            type: 'button',
            className: 'sw-btn',
            disabled: renameBusy,
            onClick: () => setSheet(''),
          }, '取消'),
          h('button', {
            type: 'button',
            className: 'sw-btn pri',
            disabled: !canSubmitRename,
            onClick: () => { void submitRename() },
          }, renameBusy ? '保存中…' : '确认重命名'),
        ),
      },
        h('div', { className: 'sw-form' },
          h('div', { className: 'sw-field' },
            h('label', { htmlFor: 'sw-ed-rename-input' }, '场景名称'),
            h('input', {
              ref: renameInputRef,
              id: 'sw-ed-rename-input',
              className: 'sw-input',
              value: renameVal,
              disabled: renameBusy,
              placeholder: '输入新的场景显示名称',
              onInput: (e: { target: { value: string } }) => {
                setRenameVal(e.target.value)
                if (renameErr !== '') setRenameErr('')
              },
              onKeyDown: (e: { key: string; preventDefault(): void }) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  void submitRename()
                }
              },
            }),
          ),
          h('div', { className: 'sw-form-hint' }, '仅修改场景显示名称，不影响场景目录、节点库及已有项目绑定。'),
          renameErr === '' ? null : h('div', { className: 'sw-create-err sw-ed-err', role: 'alert' }, renameErr),
        ),
      )
      : null,
    sheet === 'addModule'
      ? h(Sheet, {
        key: 'ed-addmod',
        title: '添加章',
        onClose: () => setSheet(''),
        footer: h('div', { className: 'sw-sheet-f' },
          h('span', { className: 'sw-grow' }),
          h('button', { className: 'sw-btn', onClick: () => setSheet('') }, '取消'),
          h('button', { className: 'sw-btn pri', onClick: submitAddModule }, '添加章'),
        ),
      },
        h('div', { className: 'sw-form' },
          h('div', { className: 'sw-field' },
            h('label', { htmlFor: 'sw-ed-newmod-title' }, '章标题'),
            h('input', {
              id: 'sw-ed-newmod-title', className: 'sw-input', value: addTitle,
              placeholder: '如：第5章 安全保障方案',
              onInput: (e: { target: { value: string } }) => setAddTitle(e.target.value),
            }),
          ),
          h('div', { className: 'sw-field' },
            h('label', { htmlFor: 'sw-ed-newmod-parent' }, '父章'),
            (() => {
              const opts = [
                { value: '', label: '（根章）' },
                ...parentOptions(null).map((m) => ({ value: m.id, label: m.title })),
              ]
              return h(UiSelectMenu, {
                id: 'sw-ed-newmod-parent',
                block: true,
                ariaLabel: '父章',
                value: addParent,
                searchable: opts.length > 8,
                searchPlaceholder: '搜索父章…',
                options: opts,
                onChange: (v: string) => setAddParent(v),
              })
            })(),
          ),
          addErr === '' ? null : h('div', { className: 'sw-create-err sw-ed-err', role: 'alert' }, addErr),
        ),
      )
      : null,
    sheet === 'addTask'
      ? h(Sheet, {
        key: 'ed-addtask',
        title: '添加节',
        onClose: () => setSheet(''),
        footer: h('div', { className: 'sw-sheet-f' },
          h('span', { className: 'sw-grow' }),
          h('button', { className: 'sw-btn', onClick: () => setSheet('') }, '取消'),
          h('button', { className: 'sw-btn pri', disabled: usedKeys.size >= (data?.nodes.length ?? 0), onClick: submitAddTask }, '添加节'),
        ),
      },
        h('div', { className: 'sw-form' },
          h('div', { className: 'sw-field' },
            h('label', { htmlFor: 'sw-ed-newtask-parent' }, '所属章'),
            h(UiSelectMenu, {
              id: 'sw-ed-newtask-parent',
              block: true,
              ariaLabel: '所属章',
              value: addParent,
              searchable: moduleSlots.length > 8,
              searchPlaceholder: '搜索所属章…',
              options: moduleSlots.map((m) => ({ value: m.id, label: m.title })),
              onChange: (v: string) => setAddParent(v),
            }),
          ),
          h('div', { className: 'sw-field' },
            h('label', null, '节点'),
            (() => {
              const tagCountMap = new Map<string, number>()
              for (const n of unusedNodes) {
                for (const tg of n.tags ?? []) tagCountMap.set(tg, (tagCountMap.get(tg) ?? 0) + 1)
              }
              const availTags = [...tagCountMap.entries()]
                .map(([name, count]) => ({ name, count }))
                .sort((a, b) => (b.count !== a.count ? b.count - a.count : a.name.localeCompare(b.name, 'zh-Hans-CN')))
              const qLow = addTaskQ.trim().toLowerCase()
              const matchedUnused = unusedNodes.filter((n) => {
                if (addTaskTag !== '' && !(Array.isArray(n.tags) && n.tags.includes(addTaskTag))) return false
                if (qLow === '') return true
                const tagStr = Array.isArray(n.tags) ? n.tags.join(' ') : ''
                return (n.title + ' ' + tagStr + ' ' + n.key).toLowerCase().includes(qLow)
              })
              const totalLibNodes = data?.nodes.length ?? 0
              const emptyPickText = totalLibNodes === 0
                ? '节点库暂无节点，请先前往顶栏「节点管理」新建节点后再加入章节'
                : (unusedNodes.length === 0 ? '节点库已无未使用的节点' : '没有匹配的未使用节点')
              return h('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px' } },
                h('div', { className: 'sw-scned-pickbar' },
                  h(SplitModalSearchInput, {
                    className: 'sw-scned-picksearch',
                    value: addTaskQ,
                    onChange: setAddTaskQ,
                    placeholder: '搜索节点名称或标签…',
                    ariaLabel: '搜索可选节点',
                  }),
                  availTags.length > 0
                    ? h(UiSelectMenu, {
                      block: true,
                      style: { width: '148px', flex: 'none' },
                      ariaLabel: '按自定义标签筛选可选节点',
                      value: addTaskTag,
                      searchable: availTags.length + 1 > 8,
                      searchPlaceholder: '搜索标签…',
                      options: [
                        { value: '', label: '全部标签' },
                        ...availTags.map((t) => ({ value: t.name, label: t.name, badge: String(t.count) })),
                      ],
                      onChange: (v: string) => setAddTaskTag(v),
                    })
                    : null,
                ),
                h('div', {
                  role: 'listbox',
                  'aria-label': '可选节点列表',
                  className: 'sw-scned-picklist',
                },
                  matchedUnused.length === 0
                    ? h('div', { className: 'sw-dim sw-scned-pickempty' }, emptyPickText)
                    : matchedUnused.map((n) => h('button', {
                      key: n.key,
                      type: 'button',
                      role: 'option',
                      'aria-selected': addKey === n.key,
                      className: 'sw-nlm-row sw-scned-pickrow' + (addKey === n.key ? ' on' : ''),
                      onClick: () => setAddKey(n.key),
                    },
                      h('span', { className: 'sw-nlm-rowmain' },
                        h('span', { className: 'sw-nlm-rowt', title: n.title }, n.title),
                      ),
                      Array.isArray(n.tags) && n.tags.length > 0
                        ? h('span', { className: 'sw-scned-picktags' },
                          ...n.tags.map((tg) => h('span', { key: 'snt-' + tg, className: 'sw-nlm-tag', title: tg },
                            h('span', { className: 'sw-mq-wrap is-inline sw-pill-mq', 'data-sw-mq-auto': '1' },
                              h('span', { className: 'sw-mq-inner' }, tg),
                            ),
                          )),
                        )
                        : null,
                    )),
                ),
              )
            })(),
          ),
          addErr === '' ? null : h('div', { className: 'sw-create-err sw-ed-err', role: 'alert' }, addErr),
        ),
      )
      : null,
    sheet === 'sync'
      ? (() => {
        const canOf = (p: ScenarioSyncProjectView): boolean => p.error === '' && p.running !== true
        const effOf = (p: ScenarioSyncProjectView): number => effectiveSyncCount(p, syncGroups, syncIncludeOptional)
        const pendingProjects = syncProjects.filter((p) => canOf(p) && effOf(p) > 0)
        const selectedDirs = syncProjects
          .filter((p) => canOf(p) && effOf(p) > 0 && syncSel[p.dir] === true)
          .map((p) => p.dir)
        const totalOptAdded = syncProjects.reduce(
          (s, p) => s + (p.structure?.added ?? []).filter((x) => x.optional === true).length,
          0,
        )
        const rankOf = (p: ScenarioSyncProjectView): number => {
          const can = canOf(p)
          if (can && effOf(p) > 0) return 0
          if (!can) return 1
          return 2
        }
        const sortedProjects = [...syncProjects].sort((a, b) => rankOf(a) - rankOf(b))
        const resultMap = new Map<string, ScenarioSyncResultView>()
        for (const r of (syncResults ?? [])) resultMap.set(r.dir, r)
        const projDirSet = new Set(syncProjects.map((p) => p.dir))
        const orphanResults = (syncResults ?? []).filter((r) => !projDirSet.has(r.dir))
        const okCount = (syncResults ?? []).filter((r) => r.ok === true).length
        const failCount = (syncResults ?? []).length - okCount

        return h(Sheet, {
          key: 'ed-sync',
          title: '同步到项目',
          sub: (data?.name ?? props.scn.name) + (syncFw === '' ? '' : ' · 框架 ' + syncFw),
          wide: true,
          onClose: () => { if (!syncBusy) setSheet('') },
          footer: h('div', { className: 'sw-sheet-f' },
            h('span', { className: 'sw-footl' }, '仅同步结构，不改已有产物与确认状态；取消只标状态，不删产物。'),
            h('button', { className: 'sw-btn', disabled: syncBusy, onClick: () => setSheet('') }, '关闭'),
            h('button', {
              className: 'sw-btn pri',
              disabled: syncBusy || syncLoading || selectedDirs.length === 0,
              title: '把结构差异写进选中的项目（服务端会按项目 lock 再算一次）',
              onClick: () => { void submitSync() },
            }, syncBusy ? '同步中…' : (selectedDirs.length > 0 ? '开始同步（' + String(selectedDirs.length) + '）' : '开始同步')),
          ),
        },
          h('div', { className: 'sw-form' },
            h('div', { className: 'sw-sync-cfg' },
              h('div', { className: 'sw-sync-groups' },
                h('span', { className: 'sw-sync-groups-l' }, '同步类型：'),
                ...SYNC_GROUPS_UI.map((g) => {
                  const n = syncProjects.reduce((s, p) => s + effectiveSyncGroupCount(p, g.key, syncIncludeOptional), 0)
                  return h('label', { key: g.key, className: 'sw-sync-g' + (n === 0 ? ' zero' : ''), title: g.hint },
                    h('input', {
                      type: 'checkbox',
                      checked: syncGroups[g.key] === true,
                      disabled: syncBusy,
                      onChange: (e: { target: { checked: boolean } }) => setSyncGroups((s) => ({ ...s, [g.key]: e.target.checked })),
                    }),
                    g.label,
                    '（',
                    n > 0 ? h('span', { className: 'sw-sync-cnt' }, String(n)) : '0',
                    '）',
                  )
                }),
              ),
              h('label', { className: 'sw-sync-opt' + (syncBusy || syncGroups.added !== true ? ' dis' : '') },
                h('input', {
                  type: 'checkbox',
                  checked: syncIncludeOptional,
                  disabled: syncBusy || syncGroups.added !== true,
                  onChange: (e: { target: { checked: boolean } }) => setSyncIncludeOptional(e.target.checked),
                }),
                '包含新增的可选章/节（默认跳过，与新建项目一致）',
                !syncIncludeOptional && totalOptAdded > 0
                  ? h('span', { className: 'sw-sync-opt-n' }, ' · 另有 ' + String(totalOptAdded) + ' 个可选新增')
                  : null,
              ),
            ),
            syncResults != null && syncResults.length > 0
              ? h('div', {
                className: 'sw-sync-banner ' + (failCount === 0 ? 'ok' : (okCount === 0 ? 'err' : 'warn')),
                role: 'status',
              }, failCount === 0
                ? '✓ 本次同步完成：成功 ' + String(okCount) + ' 个'
                : (okCount === 0 ? '✗ ' : '') + '本次同步完成：成功 ' + String(okCount) + ' 个 / 失败 ' + String(failCount) + ' 个')
              : null,
            orphanResults.length > 0
              ? h('div', { className: 'sw-sync-orphans' },
                ...orphanResults.map((r) => {
                  const sum = formatSyncResultSummary(r)
                  const label = r.name != null && r.name !== '' ? r.name : r.dir
                  return h('div', { key: 'orphan-' + r.dir, className: 'sw-sync-res ' + sum.kind }, label + ' — ' + sum.text)
                }),
              )
              : null,
            syncLoading
              ? h('div', { className: 'sw-hint' }, '正在读项目与结构差异…')
              : syncProjects.length === 0
                ? h('div', { className: 'sw-hint' }, '还没有用这个场景建的项目。新建项目后，结构改动可以随时同步过去。')
                : h('div', { className: 'sw-form' },
                  h('div', { className: 'sw-sync-list-h' },
                    h('span', { className: 'sw-sync-list-c' },
                      '关联项目（共 ', h('b', null, String(syncProjects.length)), ' 个 · ',
                      h('b', null, String(pendingProjects.length)), ' 个待同步）'),
                    h('div', { className: 'sw-sync-list-acts' },
                      h('button', {
                        type: 'button',
                        className: 'sw-sync-act',
                        disabled: pendingProjects.length === 0 || syncBusy,
                        onClick: () => {
                          const next: Record<string, boolean> = {}
                          for (const p of pendingProjects) next[p.dir] = true
                          setSyncSel(next)
                        },
                      }, '全选待同步'),
                      h('button', {
                        type: 'button',
                        className: 'sw-sync-act',
                        disabled: pendingProjects.length === 0 || syncBusy,
                        onClick: () => setSyncSel({}),
                      }, '清空选择'),
                    ),
                  ),
                  h('div', { className: 'sw-cmp-list' },
                    ...sortedProjects.map((p) => {
                      const st = p.structure
                      const can = canOf(p)
                      const effCount = effOf(p)
                      const isUpToDate = can && effCount === 0
                      const checked = can && effCount > 0 && syncSel[p.dir] === true
                      const optAdded = (st?.added ?? []).filter((x) => x.optional === true).length
                      const effAddedList = st == null
                        ? []
                        : (syncIncludeOptional ? st.added : st.added.filter((x) => x.optional !== true))
                      const res = resultMap.get(p.dir)
                      const resSum = res == null ? null : formatSyncResultSummary(res)

                      const summaryLines: Array<{ key: string; text: string }> = []
                      if (st != null && effCount > 0) {
                        if (syncGroups.added === true && effAddedList.length > 0) {
                          summaryLines.push({
                            key: 'added',
                            text: '新增：' + effAddedList.slice(0, 5).map((x) => x.title !== '' ? x.title : x.id).join('、')
                              + (effAddedList.length > 5 ? ' 等 ' + String(effAddedList.length) + ' 个' : ''),
                          })
                        }
                        if (syncGroups.canceled === true && st.canceled.length > 0) {
                          summaryLines.push({
                            key: 'canceled',
                            text: '取消：' + st.canceled.slice(0, 5).map((x) => x.title !== '' ? x.title : x.id).join('、')
                              + (st.canceled.length > 5 ? ' 等 ' + String(st.canceled.length) + ' 个' : ''),
                          })
                        }
                        if (syncGroups.moved === true && st.moved.length > 0) {
                          summaryLines.push({
                            key: 'moved',
                            text: '换父：' + st.moved.slice(0, 5).map((x) => x.title !== '' ? x.title : x.id).join('、')
                              + (st.moved.length > 5 ? ' 等 ' + String(st.moved.length) + ' 个' : ''),
                          })
                        }
                        if (syncGroups.retitled === true && st.retitled.length > 0) {
                          summaryLines.push({
                            key: 'retitled',
                            text: '改标题：' + st.retitled.slice(0, 5).map((x) => x.to !== '' ? x.to : x.id).join('、')
                              + (st.retitled.length > 5 ? ' 等 ' + String(st.retitled.length) + ' 个' : ''),
                          })
                        }
                        if (syncGroups.deps === true && st.deps.length > 0) {
                          summaryLines.push({
                            key: 'deps',
                            text: '改依赖：' + st.deps.slice(0, 5).map((x) => x.title !== '' ? x.title : x.id).join('、')
                              + (st.deps.length > 5 ? ' 等 ' + String(st.deps.length) + ' 个' : ''),
                          })
                        }
                      }

                      const rowTag = isUpToDate ? 'div' : 'label'
                      return h(rowTag, {
                        key: p.dir,
                        className: 'sw-sync-row' + (checked ? ' sel' : '') + (isUpToDate || !can ? ' idle' : ''),
                      },
                        isUpToDate
                          ? h('span', { className: 'sw-sync-done-ic', title: '已是最新（无差异）', 'aria-hidden': 'true' }, '✓')
                          : h('input', {
                            type: 'checkbox',
                            checked,
                            disabled: !can || syncBusy || effCount === 0,
                            onChange: () => setSyncSel((s) => ({ ...s, [p.dir]: !checked })),
                          }),
                        h('div', { className: 'sw-cmp-main' },
                          h('div', { className: 'sw-sync-head' },
                            h('span', { className: 'sw-sync-pname' }, p.name),
                            p.version > 0 ? h('span', { className: 'sw-sync-ver' }, 'v' + String(p.version)) : null,
                            p.running === true ? h('span', { className: 'sw-sync-run' }, '运行中，暂不可同步') : null,
                          ),
                          h('div', { className: 'sw-sync-dir', title: p.dir }, p.dir),
                          p.error !== ''
                            ? h('div', { className: 'sw-create-err', role: 'alert' }, p.error)
                            : isUpToDate
                              ? h('div', { className: 'sw-sync-badges' },
                                h('span', { className: 'sw-sync-uptodate' }, '已是最新（无差异）'),
                                !syncIncludeOptional && optAdded > 0
                                  ? h('span', { className: 'sw-sync-skip-hint' }, '另有 ' + String(optAdded) + ' 个可选章/节已跳过')
                                  : null,
                              )
                              : st == null
                                ? null
                                : h('div', { className: 'sw-sync-badges' },
                                  ...SYNC_GROUPS_UI.map((g) => {
                                    if (syncGroups[g.key] !== true) return null
                                    const cnt = effectiveSyncGroupCount(p, g.key, syncIncludeOptional)
                                    if (cnt <= 0) return null
                                    const label = g.key === 'added' && syncIncludeOptional && optAdded > 0
                                      ? g.label + ' ' + String(cnt) + '（含可选 ' + String(optAdded) + '）'
                                      : g.label + ' ' + String(cnt)
                                    return h('span', { key: g.key, className: syncBadgeClassOf(g.key) }, label)
                                  }),
                                  syncGroups.added === true && !syncIncludeOptional && optAdded > 0
                                    ? h('span', { className: 'sw-sync-skip-hint' }, '另有 ' + String(optAdded) + ' 个可选章/节已跳过')
                                    : null,
                                ),
                          summaryLines.length > 0
                            ? h('div', { className: 'sw-sync-subs' },
                              ...summaryLines.map((ln) => h('div', { key: ln.key, className: 'sw-sync-sub' }, ln.text)),
                            )
                            : null,
                          resSum == null
                            ? null
                            : h('div', { className: 'sw-sync-res ' + resSum.kind }, resSum.text),
                        ),
                      )
                    }),
                  ),
                ),
            syncErr === '' ? null : h('div', { className: 'sw-create-err sw-ed-err', role: 'alert' }, syncErr),
          ),
        )
      })()
      : null,
    sheet === 'del' && delTargetSlot != null
      ? h(Sheet, {
        key: 'ed-del',
        title: delTargetSlot.type === 'module' ? '删除章' : '删除节',
        sub: delTargetSlot.title,
        onClose: () => { setDelTargetKey(''); setSheet('') },
        footer: h('div', { className: 'sw-sheet-f' },
          h('span', { className: 'sw-footl' }, '保存前都可以返回；保存后不可撤销'),
          h('span', { className: 'sw-grow' }),
          h('button', { className: 'sw-btn', onClick: () => { setDelTargetKey(''); setSheet('') } }, '取消'),
          h('button', { className: 'sw-btn danger', onClick: removeTarget }, '确认删除'),
        ),
      },
        h('div', { className: 'sw-form' },
          h('div', { className: 'sw-form-warn' },
            delTargetSlot.type === 'module'
              ? '这会从框架里删掉「' + delTargetSlot.title + '」及其下 ' + String(removeCount() - 1) + ' 个子项；其它节里指向被删节的依赖也会一起摘掉。'
              : '这会从框架里删掉「' + (delTargetSlot.title === '' ? delTargetSlot.key : delTargetSlot.title) + '」；其它节里指向它的依赖也会一起摘掉。',
            h('br'),
            '节点库、节点正文、历史项目都不动。',
          ),
        ),
      )
      : null,
    kbPicker != null
      ? h(KnowledgeMultiPickerSheet, {
        title: kbPicker.kind === 'baseline'
          ? '配置场景通用知识'
          : (kbPicker.slotType === 'module'
            ? `本章关联知识库 · ${kbPicker.title}`
            : `本节关联知识库 · ${kbPicker.title}`),
        sub: kbPicker.kind === 'baseline'
          ? '使用本场景新建项目时，自动设为全项目基准知识（注入所有章节公共底座）；保存场景后生效'
          : (kbPicker.slotType === 'module'
            ? '新建项目自动继承，且本章下所有子章与小节在派工时自动获得这些只读参考知识；保存场景后生效'
            : '新建项目时自动绑定到该节；若整章共用推荐直接绑定在所属章上；保存场景后生效'),
        selectedIds: kbPicker.kind === 'baseline' ? kbBaseline : (kbSlots[kbPicker.slotId] ?? []),
        items: kbItems,
        confirmText: '应用到场景',
        onConfirm: (nextIds: string[]) => {
          if (kbPicker.kind === 'baseline') {
            setKbBaseline([...new Set(nextIds)])
            setDirty(true)
          } else {
            updateSlotKb(kbPicker.slotId, nextIds)
          }
          setKbPicker(null)
        },
        onClose: () => setKbPicker(null),
      })
      : null,
  )

  if (props.modal !== true) return workbenchEl
  return h(Sheet, {
    bare: !isMobile,
    title: inMobileDetail ? mobileDetailTitle : '场景管理',
    className: 'sw-scned-sheet' + (isFullscreen ? ' is-fullscreen' : '') + (inMobileDetail ? ' is-mob-detail' : '') + (!isMobile ? ' sw-split-sheet' : ''),
    wrapClassName: 'sw-mgr-fullwrap' + (isFullscreen ? ' is-fullscreen' : ''),
    subMeta: isMobile && dirty
      ? h(UiBadge, { key: 'dirty', tone: 'amber', size: 'xs', title: '存在未保存改动（Ctrl+S 保存）' }, '未保存')
      : undefined,
    headLeft: isMobile ? (inMobileDetail ? mobileDetailHeadLeftEl : scnSideTitleEl) : undefined,
    headAction: isMobile ? (inMobileDetail ? mobileDetailHeadRightEl : mobileTreeHeadRightEl) : undefined,
    onClose: back,
    onEscape: () => {
      if (rowMenuKey !== '') { setRowMenuKey(''); return }
      if (mobDetailMenuOpen) { setMobDetailMenuOpen(false); return }
      if (scnMenuOpen) { setScnMenuOpen(false); return }
      if (inMobileDetail && sheet === '') { setMobilePane('tree'); return }
      if (sheet === '' && isFullscreen) { setFullscreen(false); return }
      if (sheet === '') back()
    },
  }, workbenchEl)
}

/**
 * P3：新建场景（复制一个现有场景包）。
 * 「复制自」必须选一个（默认第一个现有场景）：A/B 对比要有同一个起点。
 * 成功后把新场景的 dir 交回入口屏（刷新列表并选中它）。
 */
export function NewScenarioModal(props: {
  scenarios: ScenarioView[]
  onClose: () => void
  onCreated: (dir: string, name: string, copied: number, skipped: number) => Promise<void> | void
}): unknown {
  const hasExisting = props.scenarios.length > 0
  const [mode, setMode] = useState<'blank' | 'copy'>(hasExisting ? 'copy' : 'blank')
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [from, setFrom] = useState(props.scenarios[0]?.dir ?? '')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')

  const submit = async (): Promise<void> => {
    const n = name.trim()
    if (n === '') { setErr('先给新场景起个名字'); return }
    if (mode === 'copy' && from === '') { setErr('必须选一个要复制的场景（用它作起点，方便 A/B 对比）'); return }
    setBusy(true); setErr('')
    try {
      const payload = mode === 'blank'
        ? { name: n, description: description.trim(), mode: 'blank' }
        : { name: n, from }
      const r = await fetch(API + '/scenario/create', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      })
      const txt = await r.text()
      let j: {
        ok?: boolean; dir?: string; name?: string; copied?: number
        skipped?: Array<{ path: string; reason: string }>; error?: string
      } = {}
      try { j = JSON.parse(txt) as typeof j } catch { setErr('HTTP ' + r.status + '：' + txt.slice(0, 160)); return }
      if (!r.ok || j.ok !== true) { setErr(String(j.error ?? ('HTTP ' + r.status))); return }
      await props.onCreated(
        String(j.dir ?? ''), String(j.name ?? n), Number(j.copied ?? 0),
        Array.isArray(j.skipped) ? j.skipped.length : 0,
      )
      props.onClose()
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally { setBusy(false) }
  }

  return h(Sheet, {
    title: '新建场景',
    sub: mode === 'blank' ? '从空白框架起步，按需向章节添加节点' : '复制一个现有场景包，再改这一份',
    onClose: props.onClose,
    footer: h('div', { className: 'sw-sheet-f' },
      h('span', { className: 'sw-footl' }, mode === 'blank' ? '将自动初始化默认框架与通用排版配置；创建后直接进入结构编辑' : '新场景建在来源场景所在目录下；创建后直接进入结构编辑'),
      h('span', { className: 'sw-grow' }),
      h('button', { className: 'sw-btn', disabled: busy, onClick: props.onClose }, '取消'),
      h('button', { className: 'sw-btn pri', disabled: busy, onClick: () => { void submit() } }, busy ? '创建中…' : '新建场景'),
    ),
  },
    h('div', { className: 'sw-form' },
      hasExisting
        ? h('div', { className: 'sw-field' },
          h('label', null, '创建方式'),
          h('div', { className: 'sw-seg sw-modal-seg', role: 'group', 'aria-label': '场景创建方式' },
            h('button', {
              type: 'button',
              className: mode === 'blank' ? 'on' : undefined,
              disabled: busy,
              onClick: () => { setMode('blank'); setErr('') },
            }, '空白新建'),
            h('button', {
              type: 'button',
              className: mode === 'copy' ? 'on' : undefined,
              disabled: busy,
              onClick: () => { setMode('copy'); setErr('') },
            }, '复制现有场景'),
          ),
        )
        : null,
      h('div', { className: 'sw-field' },
        h('label', { htmlFor: 'sw-newscn-name' }, '场景名（必填）'),
        h('input', {
          id: 'sw-newscn-name',
          className: 'sw-input', value: name, placeholder: mode === 'blank' ? '如：通用可研方案' : '如：市级初设（A 版）',
          onInput: (e: { target: { value: string } }) => setName(e.target.value),
          onKeyDown: (e: { key: string }) => { if (e.key === 'Enter' && !busy) void submit() },
        }),
      ),
      mode === 'blank'
        ? h('div', { className: 'sw-field' },
          h('label', { htmlFor: 'sw-newscn-desc' }, '场景简介（可选）'),
          h('input', {
            id: 'sw-newscn-desc',
            className: 'sw-input', value: description, placeholder: '一句话说明适用范围与出稿特点',
            onInput: (e: { target: { value: string } }) => setDescription(e.target.value),
            onKeyDown: (e: { key: string }) => { if (e.key === 'Enter' && !busy) void submit() },
          }),
        )
        : h('div', { className: 'sw-field' },
          h('label', { htmlFor: 'sw-newscn-from' }, '复制自（必须选一个）'),
          h(UiSelectMenu, {
            id: 'sw-newscn-from',
            block: true,
            ariaLabel: '复制自场景',
            value: from,
            searchable: props.scenarios.length > 8,
            searchPlaceholder: '搜索场景名称…',
            options: props.scenarios.map((s) => ({
              value: s.dir,
              label: s.name,
              badge: s.dir,
              title: s.name + '（' + s.dir + '）',
            })),
            onChange: (v: string) => setFrom(v),
          }),
        ),
      h('div', { className: 'sw-form-hint' },
        mode === 'blank'
          ? '将自动创建默认框架（含起始章「第1章 概述」）并关联全局节点库与默认 A4 排版配置，不覆盖已有共享文件。'
          : ('新场景是来源场景的完整副本（scenario.json、frameworks/、nodes.manifest.json 等，'
            + '单文件超过 20MB 的会跳过）；新 scenario.json 里的 name 会改成上面填的场景名。')),
      err === '' ? null : h('div', { className: 'sw-create-err', role: 'alert' }, err),
    ),
  )
}
