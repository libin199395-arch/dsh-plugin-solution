/**
 * 首页右侧轻量常驻待办栏（方案 A · 四重水平基准线对齐）、状态控制 Hook 与完整迷你日历 + 快捷日期 + 具体时刻选择器。
 */
import { createElement as h, useEffect, useMemo, useRef, useState } from 'react'
import type { DialogView, HomeTodoItem, HomeTodosResponse } from '../api.js'
import {
  CAL_WEEKDAY_HEADS,
  HOME_TODO_COLLAPSED_KEY,
  HOME_TODO_SIDE_KEY,
  HOME_TODO_SUGGEST_DISMISS_KEY,
  QUICK_TIME_CHIPS,
  buildDuePresets,
  buildMonthGridDays,
  countActiveTodosByDialog,
  dueToneOf,
  formatDueBadge,
  isHomeSideAutoCompacted,
  matchTodoDialog,
  normalizeTodoSide,
  oppositeHomeSide,
  parseDismissedSuggestDirs,
  parseLocalIsoDate,
  shortProjectLabel,
  todayLocalIso,
  type HomeTodoSide,
} from './home-todo-logic.js'
import { API, apiGet, apiPost } from './http.js'
import { UiEmptyState } from './ui-primitives.js'
import { UiIcon } from './ui-shared-base.js'
import { SW_TODO_MUTATED_EVENT } from './voice-memo-hud.js'

export * from './home-todo-logic.js'

export function readSavedTodoCollapsed(): boolean {
  try {
    if (typeof localStorage === 'undefined') return false
    return localStorage.getItem(HOME_TODO_COLLAPSED_KEY) === '1'
  } catch {
    return false
  }
}

export function writeSavedTodoCollapsed(collapsed: boolean): void {
  try {
    if (typeof localStorage === 'undefined') return
    if (collapsed) localStorage.setItem(HOME_TODO_COLLAPSED_KEY, '1')
    else localStorage.removeItem(HOME_TODO_COLLAPSED_KEY)
  } catch { /* ignore */ }
}

export function readSavedTodoSide(): HomeTodoSide {
  try {
    if (typeof localStorage === 'undefined') return 'left'
    return normalizeTodoSide(localStorage.getItem(HOME_TODO_SIDE_KEY))
  } catch {
    return 'left'
  }
}

export function writeSavedTodoSide(side: HomeTodoSide): void {
  try {
    if (typeof localStorage === 'undefined') return
    localStorage.setItem(HOME_TODO_SIDE_KEY, side)
  } catch { /* ignore */ }
}

export interface QuickLinkTodoRequest {
  seq: number
  dlg: DialogView
}

export interface HomeTodosController {
  todos: HomeTodoItem[]
  todoSide: HomeTodoSide
  memoSide: HomeTodoSide
  todoCollapsed: boolean
  todoDrawerOpen: boolean
  quickTodoReq: QuickLinkTodoRequest | null
  activeTodoCount: number
  todoCountByDir: Map<string, number>
  todoDirsSet: Set<string>
  loadTodos: () => Promise<void>
  syncTodos: (items: HomeTodoItem[]) => void
  handleAddTodo: (input: {
    text: string
    projectDir?: string
    projectName?: string
    dueDate?: string
    dueTime?: string
  }) => Promise<boolean>
  handleUpdateTodo: (id: string, patch: {
    text?: string
    projectDir?: string
    projectName?: string
    dueDate?: string
    dueTime?: string
    pinned?: boolean
    done?: boolean
  }) => Promise<void>
  handleDeleteTodo: (id: string) => Promise<void>
  handleClearDoneTodos: () => Promise<void>
  toggleTodoSide: () => void
  toggleOrOpenTodoPanel: () => void
  triggerQuickAddForDialog: (dlg: DialogView) => void
  collapseSideTodo: () => void
  closeTodoDrawer: () => void
}

/** 首页待办状态与后端持久化交互 Hook（保持 entry.ts 轻量清晰） */
export function useHomeTodosController(opts: {
  dialogs: readonly DialogView[]
  homeMainRef: { current: HTMLElement | null }
  toast: (s: string) => void
}): HomeTodosController {
  const [todos, setTodos] = useState<HomeTodoItem[]>([])
  const [todoSide, setTodoSide] = useState<HomeTodoSide>(() => readSavedTodoSide())
  const [todoCollapsed, setTodoCollapsed] = useState<boolean>(() => readSavedTodoCollapsed())
  const [todoDrawerOpen, setTodoDrawerOpen] = useState(false)
  const [quickTodoReq, setQuickTodoReq] = useState<QuickLinkTodoRequest | null>(null)

  const syncTodos = (items: HomeTodoItem[]): void => {
    setTodos(items)
  }

  useEffect(() => {
    if (typeof window === 'undefined') return
    const onTodoMut = (): void => { void loadTodos() }
    window.addEventListener(SW_TODO_MUTATED_EVENT, onTodoMut)
    return () => window.removeEventListener(SW_TODO_MUTATED_EVENT, onTodoMut)
  }, [])

  const loadTodos = async (): Promise<void> => {
    try {
      const jt = await apiGet<Partial<HomeTodosResponse> & { error?: string }>(API + '/todos')
      if (jt.ok === true && Array.isArray(jt.items)) {
        setTodos(jt.items)
      }
    } catch { /* 待办加载异常不阻塞首页项目列表 */ }
  }

  const handleAddTodo: HomeTodosController['handleAddTodo'] = async (input) => {
    try {
      const j = await apiPost<{ ok?: boolean; items?: HomeTodoItem[]; error?: string }>(API + '/todos', {
        action: 'add',
        ...input,
      })
      if (j.ok !== true) {
        opts.toast(String(j.error ?? '添加待办失败'))
        return false
      }
      if (Array.isArray(j.items)) setTodos(j.items)
      return true
    } catch (e) {
      opts.toast('添加待办失败：' + (e instanceof Error ? e.message : String(e)))
      return false
    }
  }

  const handleUpdateTodo: HomeTodosController['handleUpdateTodo'] = async (id, patch) => {
    const prevTodos = todos
    setTodos((cur) => cur.map((item) => {
      if (item.id !== id) return item
      const nextDone = patch.done !== undefined ? patch.done : item.done
      const nextDate = patch.dueDate !== undefined ? patch.dueDate : (item.dueDate ?? '')
      const nextTime = nextDate === '' ? '' : (patch.dueTime !== undefined ? patch.dueTime : (item.dueTime ?? ''))
      return {
        ...item,
        ...(patch.text !== undefined ? { text: patch.text } : {}),
        ...(patch.projectDir !== undefined ? { projectDir: patch.projectDir || undefined } : {}),
        ...(patch.projectName !== undefined ? { projectName: patch.projectName || undefined } : {}),
        dueDate: nextDate || undefined,
        dueTime: nextTime || undefined,
        pinned: nextDone ? undefined : ((patch.pinned !== undefined ? patch.pinned : item.pinned) ? true : undefined),
        done: nextDone,
      }
    }))
    try {
      const j = await apiPost<{ ok?: boolean; items?: HomeTodoItem[]; error?: string }>(API + '/todos', {
        action: 'update',
        id,
        ...patch,
      })
      if (j.ok !== true) {
        setTodos(prevTodos)
        opts.toast(String(j.error ?? '更新待办失败'))
        return
      }
      if (Array.isArray(j.items)) setTodos(j.items)
    } catch (e) {
      setTodos(prevTodos)
      opts.toast('更新待办失败：' + (e instanceof Error ? e.message : String(e)))
    }
  }

  const handleDeleteTodo = async (id: string): Promise<void> => {
    const prevTodos = todos
    setTodos((cur) => cur.filter((x) => x.id !== id))
    try {
      const j = await apiPost<{ ok?: boolean; items?: HomeTodoItem[]; error?: string }>(API + '/todos', {
        action: 'delete',
        id,
      })
      if (j.ok !== true) {
        setTodos(prevTodos)
        opts.toast(String(j.error ?? '删除待办失败'))
        return
      }
      if (Array.isArray(j.items)) setTodos(j.items)
    } catch (e) {
      setTodos(prevTodos)
      opts.toast('删除待办失败：' + (e instanceof Error ? e.message : String(e)))
    }
  }

  const handleClearDoneTodos = async (): Promise<void> => {
    const prevTodos = todos
    setTodos((cur) => cur.filter((x) => !x.done))
    try {
      const j = await apiPost<{ ok?: boolean; items?: HomeTodoItem[]; error?: string }>(API + '/todos', {
        action: 'clear-done',
      })
      if (j.ok !== true) {
        setTodos(prevTodos)
        opts.toast(String(j.error ?? '清空已完成待办失败'))
        return
      }
      if (Array.isArray(j.items)) setTodos(j.items)
      opts.toast('已清空已完成待办')
    } catch (e) {
      setTodos(prevTodos)
      opts.toast('清空已完成待办失败：' + (e instanceof Error ? e.message : String(e)))
    }
  }

  const isAutoCompactedTodo = (): boolean => {
    const w = opts.homeMainRef.current?.clientWidth ?? (typeof window !== 'undefined' ? window.innerWidth : 1440)
    return isHomeSideAutoCompacted(todoSide, w)
  }

  const toggleOrOpenTodoPanel = (): void => {
    if (isAutoCompactedTodo()) {
      setTodoDrawerOpen((v) => !v)
      return
    }
    setTodoCollapsed((cur) => {
      const nextVal = !cur
      writeSavedTodoCollapsed(nextVal)
      return nextVal
    })
  }

  const triggerQuickAddForDialog = (dlg: DialogView): void => {
    if (isAutoCompactedTodo()) {
      setTodoDrawerOpen(true)
    } else if (todoCollapsed) {
      setTodoCollapsed(false)
      writeSavedTodoCollapsed(false)
    }
    setQuickTodoReq((prev) => ({ seq: (prev?.seq ?? 0) + 1, dlg }))
  }

  const toggleTodoSide = (): void => {
    const next: HomeTodoSide = oppositeHomeSide(todoSide)
    setTodoSide(next)
    writeSavedTodoSide(next)
    opts.toast(next === 'left' ? '已互换：左待办 · 中项目 · 右便签' : '已互换：左便签 · 中项目 · 右待办')
  }

  const collapseSideTodo = (): void => {
    setTodoCollapsed(true)
    writeSavedTodoCollapsed(true)
  }

  const closeTodoDrawer = (): void => setTodoDrawerOpen(false)

  const activeTodoCount = useMemo(() => todos.filter((t) => !t.done).length, [todos])
  const todoCountByDir = useMemo(() => countActiveTodosByDialog(todos, opts.dialogs), [todos, opts.dialogs])
  const todoDirsSet = useMemo(() => new Set<string>(todoCountByDir.keys()), [todoCountByDir])

  return {
    todos,
    todoSide,
    memoSide: oppositeHomeSide(todoSide),
    todoCollapsed,
    todoDrawerOpen,
    quickTodoReq,
    activeTodoCount,
    todoCountByDir,
    todoDirsSet,
    loadTodos,
    syncTodos,
    handleAddTodo,
    handleUpdateTodo,
    handleDeleteTodo,
    handleClearDoneTodos,
    toggleTodoSide,
    toggleOrOpenTodoPanel,
    triggerQuickAddForDialog,
    collapseSideTodo,
    closeTodoDrawer,
  }
}

function swapSideIconSvg(): unknown {
  return h('svg', {
    width: 13,
    height: 13,
    viewBox: '0 0 16 16',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.65,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    'aria-hidden': true,
  },
    h('path', { d: 'M2.5 5.2h11' }),
    h('path', { d: 'M10.5 2.4l3 2.8-3 2.8' }),
    h('path', { d: 'M13.5 10.8h-11' }),
    h('path', { d: 'M5.5 8l-3 2.8 3 2.8' }),
  )
}

function collapsePanelIconSvg(side: HomeTodoSide): unknown {
  return h('svg', {
    width: 13,
    height: 13,
    viewBox: '0 0 16 16',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.6,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    'aria-hidden': true,
  },
    h('rect', { x: 2, y: 2.5, width: 12, height: 11, rx: 2 }),
    side === 'left'
      ? h('path', { d: 'M6 2.5v11M10.8 6l-2 2 2 2' })
      : h('path', { d: 'M10 2.5v11M5.2 6l2 2-2 2' }),
  )
}

function checkIconSvg(): unknown {
  return h('svg', {
    width: 11,
    height: 11,
    viewBox: '0 0 16 16',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 2.2,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    'aria-hidden': true,
  }, h('path', { d: 'M3.2 8.4l3.1 3.1 6.5-6.8' }))
}

function pinIconSvg(): unknown {
  return h('svg', {
    width: 12,
    height: 12,
    viewBox: '0 0 16 16',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.5,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    'aria-hidden': true,
  },
    h('path', { d: 'M9.5 2.5l4 4-2.5 1.5-2 3.5-4.5-4.5 3.5-2z' }),
    h('path', { d: 'M3 13l3.2-3.2' }),
  )
}

function calIconSvg(): unknown {
  return h('svg', {
    width: 12,
    height: 12,
    viewBox: '0 0 16 16',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.5,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    'aria-hidden': true,
  },
    h('rect', { x: 2.2, y: 3.2, width: 11.6, height: 10.4, rx: 1.8 }),
    h('path', { d: 'M5.2 1.8v2.4M10.8 1.8v2.4M2.2 6.6h11.6' }),
  )
}

function linkProjIconSvg(): unknown {
  return h('svg', {
    width: 12,
    height: 12,
    viewBox: '0 0 16 16',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.55,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    'aria-hidden': true,
  },
    h('path', { d: 'M6.6 9.4l2.8-2.8' }),
    h('path', { d: 'M8.8 4.6l1.3-1.3a2.3 2.3 0 0 1 3.2 3.2L12 7.8' }),
    h('path', { d: 'M7.2 11.4l-1.3 1.3a2.3 2.3 0 0 1-3.2-3.2L4 8.2' }),
  )
}

function stickyNoteIconSvg(): unknown {
  return h('svg', {
    width: 12,
    height: 12,
    viewBox: '0 0 16 16',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.5,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    'aria-hidden': true,
  },
    h('path', { d: 'M3 2.5h10v7.8L10.3 13H3z' }),
    h('path', { d: 'M10 13v-2.7h2.8' }),
  )
}

interface DateTimePickerPopoverProps {
  dueDate: string
  dueTime: string
  todayIso: string
  onChange: (nextDate: string, nextTime: string) => void
  onClose: () => void
}

function DateTimePickerPopover(props: DateTimePickerPopoverProps): unknown {
  const initBase = parseLocalIsoDate(props.dueDate || props.todayIso) ?? new Date()
  const [calYear, setCalYear] = useState<number>(initBase.getFullYear())
  const [calMonth, setCalMonth] = useState<number>(initBase.getMonth() + 1)

  const presets = useMemo(() => buildDuePresets(props.todayIso), [props.todayIso])
  const gridCells = useMemo(() => buildMonthGridDays(calYear, calMonth), [calYear, calMonth])

  const pickDate = (iso: string): void => {
    if (iso === '') {
      props.onChange('', '')
      return
    }
    const dt = parseLocalIsoDate(iso)
    if (dt != null) {
      setCalYear(dt.getFullYear())
      setCalMonth(dt.getMonth() + 1)
    }
    props.onChange(iso, props.dueTime)
  }

  const pickTime = (timeStr: string): void => {
    const clean = timeStr.trim()
    const baseDate = props.dueDate !== '' ? props.dueDate : (clean !== '' ? props.todayIso : '')
    if (baseDate !== '' && props.dueDate === '') {
      const dt = parseLocalIsoDate(baseDate)
      if (dt != null) {
        setCalYear(dt.getFullYear())
        setCalMonth(dt.getMonth() + 1)
      }
    }
    props.onChange(baseDate, clean)
  }

  const stepMonth = (delta: -1 | 0 | 1): void => {
    if (delta === 0) {
      const t = parseLocalIsoDate(props.todayIso) ?? new Date()
      setCalYear(t.getFullYear())
      setCalMonth(t.getMonth() + 1)
      return
    }
    const d = new Date(calYear, calMonth - 1 + delta, 1)
    setCalYear(d.getFullYear())
    setCalMonth(d.getMonth() + 1)
  }

  const summaryTxt = props.dueDate !== ''
    ? '已选：' + formatDueBadge(props.dueDate, props.dueTime, props.todayIso)
    : '未设置截止时间'

  return h('div', {
    className: 'sw-dt-pop',
    role: 'dialog',
    'aria-label': '选择截止日期与具体时刻',
    onClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
  },
    h('div', { className: 'sw-dt-presets' },
      ...presets.map((pr) => {
        const isOn = pr.iso === '' ? props.dueDate === '' : props.dueDate === pr.iso
        return h('button', {
          key: 'pr-' + pr.label,
          type: 'button',
          className: 'sw-dt-preset' + (isOn ? ' on' : ''),
          onClick: () => pickDate(pr.iso),
        }, pr.label)
      }),
    ),
    h('div', { className: 'sw-dt-nav' },
      h('span', { className: 'sw-dt-title' }, `${calYear}年 ${calMonth}月`),
      h('div', { className: 'sw-dt-arrows' },
        h('button', { type: 'button', className: 'sw-dt-navbtn', title: '上个月', onClick: () => stepMonth(-1) }, '‹'),
        h('button', { type: 'button', className: 'sw-dt-navbtn', title: '回到本月', onClick: () => stepMonth(0) }, '本月'),
        h('button', { type: 'button', className: 'sw-dt-navbtn', title: '下个月', onClick: () => stepMonth(1) }, '›'),
      ),
    ),
    h('div', { className: 'sw-dt-weekdays' },
      ...CAL_WEEKDAY_HEADS.map((w) => h('span', { key: 'w-' + w }, w)),
    ),
    h('div', { className: 'sw-dt-days' },
      ...gridCells.map((cell) => {
        const cls = 'sw-dt-day'
          + (cell.isOtherMonth ? ' is-other' : '')
          + (cell.iso === props.todayIso ? ' is-today' : '')
          + (cell.iso === props.dueDate ? ' is-sel' : '')
        return h('button', {
          key: cell.iso,
          type: 'button',
          className: cls,
          onClick: () => pickDate(cell.iso),
        }, String(cell.day))
      }),
    ),
    h('div', { className: 'sw-dt-timesec' },
      h('div', { className: 'sw-dt-timetop' },
        h('span', { className: 'sw-dt-timelbl' }, '具体时刻（可选）'),
        h('input', {
          type: 'time',
          className: 'sw-dt-timein',
          value: props.dueTime,
          'aria-label': '自定义时刻',
          onChange: (e: { target: { value: string } }) => pickTime(e.target.value),
        }),
      ),
      h('div', { className: 'sw-dt-timechips' },
        ...QUICK_TIME_CHIPS.map(([val, lbl]) => h('button', {
          key: 'tc-' + (val || 'allday'),
          type: 'button',
          className: 'sw-dt-timechip' + (props.dueTime === val ? ' on' : ''),
          onClick: () => pickTime(val),
        }, lbl)),
      ),
    ),
    h('div', { className: 'sw-dt-foot' },
      h('span', { className: 'sw-dt-sum' }, summaryTxt),
      h('button', {
        type: 'button',
        className: 'sw-todo-sugbtn',
        onClick: () => props.onClose(),
      }, '确定'),
    ),
  )
}

export interface HomeTodoColumnProps {
  mode: 'side' | 'drawer'
  todoSide: HomeTodoSide
  onSaveTodoAsMemo?: (todo: HomeTodoItem) => Promise<boolean>
  todos: readonly HomeTodoItem[]
  dialogs: readonly DialogView[]
  quickLinkReq?: QuickLinkTodoRequest | null
  onAddTodo: HomeTodosController['handleAddTodo']
  onUpdateTodo: HomeTodosController['handleUpdateTodo']
  onDeleteTodo: (id: string) => Promise<void>
  onClearDone: () => Promise<void>
  onOpenProject: (dir: string, name: string) => void
  onToggleSide: () => void
  onCollapseOrClose: () => void
}

type TodoPopMenu =
  | ''
  | 'draft-proj'
  | 'draft-due'
  | `item-due:${string}`
  | `item-proj:${string}`

export function HomeTodoColumn(props: HomeTodoColumnProps): unknown {
  const rootRef = useRef<HTMLDivElement | null>(null)
  const draftInputRef = useRef<HTMLInputElement | null>(null)
  const editInputRef = useRef<HTMLInputElement | null>(null)
  const lastQuickSeqRef = useRef(0)

  const [tab, setTab] = useState<'active' | 'done'>('active')
  const [draftText, setDraftText] = useState('')
  const [draftProjDir, setDraftProjDir] = useState('')
  const [draftDueDate, setDraftDueDate] = useState('')
  const [draftDueTime, setDraftDueTime] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [popMenu, setPopMenu] = useState<TodoPopMenu>('')
  const [editingId, setEditingId] = useState('')
  const [editingText, setEditingText] = useState('')
  const [suggestDismissDirs, setSuggestDismissDirs] = useState<string[]>(() => {
    try {
      return typeof localStorage !== 'undefined'
        ? parseDismissedSuggestDirs(localStorage.getItem(HOME_TODO_SUGGEST_DISMISS_KEY))
        : []
    } catch {
      return []
    }
  })
  const [suggestIdx, setSuggestIdx] = useState(0)

  const todayIso = todayLocalIso()

  useEffect(() => {
    const req = props.quickLinkReq
    if (req == null || req.seq <= lastQuickSeqRef.current) return
    lastQuickSeqRef.current = req.seq
    setTab('active')
    setDraftProjDir(req.dlg.dir)
    setPopMenu('')
    const t = setTimeout(() => { draftInputRef.current?.focus() }, 20)
    return () => clearTimeout(t)
  }, [props.quickLinkReq?.seq])

  useEffect(() => {
    if (editingId === '') return
    const t = setTimeout(() => {
      editInputRef.current?.focus()
      editInputRef.current?.select()
    }, 0)
    return () => clearTimeout(t)
  }, [editingId])

  useEffect(() => {
    if (popMenu === '' || typeof document === 'undefined') return
    const onDown = (e: MouseEvent): void => {
      const tgt = e.target as Node | null
      if (tgt != null && rootRef.current?.contains(tgt)) {
        const el = tgt as HTMLElement
        if (typeof el.closest === 'function' && el.closest('.sw-dt-pop, .sw-todo-pop, [data-todo-pop-trig="1"]') != null) {
          return
        }
      }
      setPopMenu('')
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setPopMenu('')
    }
    document.addEventListener('mousedown', onDown, true)
    document.addEventListener('keydown', onKey, true)
    return () => {
      document.removeEventListener('mousedown', onDown, true)
      document.removeEventListener('keydown', onKey, true)
    }
  }, [popMenu])

  const activeTodos = useMemo(() => {
    return props.todos
      .filter((t) => !t.done)
      .sort((a, b) => {
        const pa = a.pinned === true ? 1 : 0
        const pb = b.pinned === true ? 1 : 0
        if (pa !== pb) return pb - pa
        return 0
      })
  }, [props.todos])

  const doneTodos = useMemo(() => {
    return props.todos
      .filter((t) => t.done)
      .sort((a, b) => {
        const ca = a.completedAt ?? a.updatedAt
        const cb = b.completedAt ?? b.updatedAt
        return ca < cb ? 1 : (ca > cb ? -1 : 0)
      })
  }, [props.todos])

  const draftProj = useMemo(
    () => (draftProjDir === '' ? undefined : props.dialogs.find((d) => d.dir === draftProjDir)),
    [draftProjDir, props.dialogs],
  )

  const almostDoneList = useMemo(() => {
    const dismissed = new Set(suggestDismissDirs)
    const out: Array<{ dlg: DialogView; total: number; done: number; remain: number }> = []
    for (const d of props.dialogs) {
      const total = d.tasks > 0 ? d.tasks : d.nodes
      const done = Math.max(0, Math.min(total, d.done ?? 0))
      if (total <= 0 || done >= total || (total - done) > 2) continue
      if (dismissed.has(d.dir)) continue
      const alreadyLinked = activeTodos.some((t) => matchTodoDialog(t, props.dialogs)?.dir === d.dir)
      if (!alreadyLinked) out.push({ dlg: d, total, done, remain: total - done })
    }
    return out
  }, [props.dialogs, activeTodos, suggestDismissDirs])

  const almostDoneProj = almostDoneList.length > 0
    ? almostDoneList[suggestIdx % almostDoneList.length]
    : null

  const submitDraft = async (): Promise<void> => {
    const clean = draftText.trim()
    if (clean === '' || submitting) return
    setSubmitting(true)
    try {
      const ok = await props.onAddTodo({
        text: clean,
        ...(draftProj != null ? { projectDir: draftProj.dir, projectName: draftProj.name } : {}),
        ...(draftDueDate !== '' ? { dueDate: draftDueDate } : {}),
        ...(draftDueDate !== '' && draftDueTime !== '' ? { dueTime: draftDueTime } : {}),
      })
      if (ok) {
        setDraftText('')
        setDraftDueDate('')
        setDraftDueTime('')
        setPopMenu('')
        setTab('active')
      }
    } finally {
      setSubmitting(false)
    }
  }

  const commitInlineEdit = async (item: HomeTodoItem): Promise<void> => {
    const clean = editingText.trim()
    setEditingId('')
    if (clean === '' || clean === item.text) return
    await props.onUpdateTodo(item.id, { text: clean })
  }

  const showingDone = tab === 'done'
  const visibleList = showingDone ? doneTodos : activeTodos
  const draftDueLabel = formatDueBadge(draftDueDate, draftDueTime, todayIso)

  return h('div', { ref: rootRef, className: 'sw-todo-col-in' },
    h('div', { className: 'sw-home-head sw-todo-head' },
      h('div', { className: 'sw-home-head-l' },
        h('h2', { className: 'sw-home-h1' }, '待办事项'),
      ),
      h('div', { className: 'sw-home-acts' },
        h('button', {
          type: 'button',
          className: 'sw-todo-swap-btn',
          title: '与备忘便签互换左右位置',
          'aria-label': '与备忘便签互换左右位置',
          onClick: props.onToggleSide,
        }, swapSideIconSvg()),
        h('button', {
          type: 'button',
          className: 'sw-todo-collapse-btn',
          title: props.mode === 'side'
            ? '收起待办事项栏（可随时从项目标题栏展开）'
            : '关闭待办抽屉',
          'aria-label': props.mode === 'side' ? '收起待办事项栏' : '关闭待办抽屉',
          onClick: props.onCollapseOrClose,
        }, props.mode === 'side' ? collapsePanelIconSvg(props.todoSide) : h(UiIcon, { name: 'close', size: 13 })),
      ),
    ),

    h('div', { className: 'sw-todo-quickbar-wrap' },
      h('div', { className: 'sw-todo-quickbar' },
        h('span', { className: 'sw-todo-plus-ic', 'aria-hidden': true },
          h('svg', { width: 13, height: 13, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round' },
            h('path', { d: 'M8 3.2v9.6M3.2 8h9.6' }),
          ),
        ),
        h('input', {
          ref: draftInputRef,
          type: 'text',
          className: 'sw-todo-in',
          value: draftText,
          disabled: submitting,
          placeholder: '添加待办…',
          title: '添加待办，回车即建',
          'aria-label': '添加待办事项',
          onInput: (e: { target: { value: string } }) => setDraftText(e.target.value),
          onKeyDown: (e: { key: string; preventDefault(): void }) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              void submitDraft()
            }
          },
        }),
        props.dialogs.length > 0
          ? h('button', {
            type: 'button',
            'data-todo-pop-trig': '1',
            className: 'sw-todo-opt-pill' + (draftProj != null ? ' has-val' : ' is-icon'),
            title: draftProj != null ? ('已关联项目：' + draftProj.name) : '选择关联项目',
            'aria-label': draftProj != null ? ('已关联项目：' + draftProj.name) : '选择关联项目',
            onClick: () => setPopMenu((cur) => (cur === 'draft-proj' ? '' : 'draft-proj')),
          },
            draftProj != null
              ? h('span', { className: 'sw-todo-chip-txt' }, '@' + shortProjectLabel(draftProj.name, 7))
              : h('span', { className: 'sw-todo-at-ic', 'aria-hidden': true }, '@'),
          )
          : null,
        h('button', {
          type: 'button',
          'data-todo-pop-trig': '1',
          className: 'sw-todo-opt-pill' + (draftDueLabel !== '' ? ' has-val' : ' is-icon'),
          title: draftDueLabel !== '' ? ('截止时间：' + draftDueLabel) : '设置截止时间',
          'aria-label': draftDueLabel !== '' ? ('截止时间：' + draftDueLabel) : '设置截止时间',
          onClick: () => setPopMenu((cur) => (cur === 'draft-due' ? '' : 'draft-due')),
        },
          calIconSvg(),
          draftDueLabel !== ''
            ? h('span', { className: 'sw-todo-chip-txt' }, draftDueLabel)
            : null,
        ),
        draftText.trim() !== ''
          ? h('button', {
            type: 'button',
            className: 'sw-todo-enter-btn',
            disabled: submitting,
            onClick: () => { void submitDraft() },
          }, '添加')
          : null,
      ),

      popMenu === 'draft-proj'
        ? h('div', { className: 'sw-todo-pop', role: 'listbox', 'aria-label': '选择关联项目' },
          h('div', { className: 'sw-todo-pop-hd' }, '选择关联项目'),
          h('button', {
            type: 'button',
            className: 'sw-todo-pop-opt' + (draftProjDir === '' ? ' on' : ''),
            onClick: () => { setDraftProjDir(''); setPopMenu('') },
          }, '不关联项目'),
          ...props.dialogs.map((d) => h('button', {
            key: 'dp-' + d.dir,
            type: 'button',
            className: 'sw-todo-pop-opt' + (draftProjDir === d.dir ? ' on' : ''),
            title: d.name,
            onClick: () => { setDraftProjDir(d.dir); setPopMenu('') },
          }, h('span', { className: 'sw-todo-pop-name' }, d.name))),
        )
        : popMenu === 'draft-due'
          ? h(DateTimePickerPopover, {
            dueDate: draftDueDate,
            dueTime: draftDueTime,
            todayIso,
            onChange: (nextDate, nextTime) => {
              setDraftDueDate(nextDate)
              setDraftDueTime(nextTime)
            },
            onClose: () => setPopMenu(''),
          })
          : null,
    ),

    h('section', { className: 'sw-home-catsec sw-todo-sec' },
      h('div', { className: 'sw-home-catsec-hd sw-todo-sec-hd' },
        h('button', {
          type: 'button',
          className: 'sw-home-catsec-tog',
          onClick: () => setTab('active'),
        },
          h('span', { className: 'sw-home-catsec-title' }, showingDone ? '已完成' : '进行中'),
          h('span', { className: 'sw-home-catsec-cnt' }, String(showingDone ? doneTodos.length : activeTodos.length)),
        ),
        h('div', { className: 'sw-home-catsec-acts' },
          showingDone
            ? [
              doneTodos.length > 0
                ? h('button', {
                  key: 'clr-done',
                  type: 'button',
                  className: 'sw-home-catsec-btn is-muted',
                  onClick: () => { void props.onClearDone() },
                }, '清空')
                : null,
              h('button', {
                key: 'back-act',
                type: 'button',
                className: 'sw-home-catsec-btn is-active-link',
                onClick: () => setTab('active'),
              }, `返回进行中 (${activeTodos.length})`),
            ]
            : h('button', {
              type: 'button',
              className: 'sw-todo-done-tog' + (doneTodos.length === 0 ? ' is-zero' : ''),
              title: doneTodos.length > 0 ? '查看已完成事项' : '暂无已完成事项',
              onClick: () => setTab('done'),
            }, `已完成 ${doneTodos.length}`),
        ),
      ),

      h('div', { className: 'sw-home-catsec-body' },
        visibleList.length === 0
          ? h(UiEmptyState, {
            compact: true,
            className: 'sw-home-side-empty',
            title: showingDone ? '暂无已完成' : (doneTodos.length > 0 ? '待办已清零' : '暂无待办'),
          })
          : null,
        visibleList.length > 0 || (!showingDone && almostDoneProj != null)
          ? h('div', { className: 'sw-todo-card' + (visibleList.length === 0 ? ' is-foot-only' : '') },
            ...visibleList.map((item) => {
              const linkedDlg = matchTodoDialog(item, props.dialogs)
              const fallbackProjName = linkedDlg?.name ?? (item.projectName ?? '')
              const dueText = formatDueBadge(item.dueDate, item.dueTime, todayIso)
              const tone = dueToneOf(item.dueDate, todayIso)
              const itemDueKey: TodoPopMenu = `item-due:${item.id}`
              const itemProjKey: TodoPopMenu = `item-proj:${item.id}`
              const isEditingDue = popMenu === itemDueKey
              const isEditingProj = popMenu === itemProjKey
              const isEditingTxt = editingId === item.id

              return h('div', {
                key: item.id,
                className: 'sw-todo-item' + (item.done ? ' is-done' : ''),
              },
                h('button', {
                  type: 'button',
                  className: 'sw-todo-chk',
                  'aria-label': item.done ? '标记为未完成' : '标记为已完成',
                  title: item.done ? '点击恢复为进行中' : '点击完成该事项',
                  onClick: () => { void props.onUpdateTodo(item.id, { done: !item.done }) },
                }, item.done ? checkIconSvg() : null),

                h('div', { className: 'sw-todo-body' },
                  isEditingTxt
                    ? h('input', {
                      ref: editInputRef,
                      type: 'text',
                      className: 'sw-todo-edit-in',
                      value: editingText,
                      onInput: (e: { target: { value: string } }) => setEditingText(e.target.value),
                      onBlur: () => { void commitInlineEdit(item) },
                      onKeyDown: (e: { key: string; preventDefault(): void }) => {
                        if (e.key === 'Enter') {
                          e.preventDefault()
                          void commitInlineEdit(item)
                        } else if (e.key === 'Escape') {
                          e.preventDefault()
                          setEditingId('')
                        }
                      },
                    })
                    : h('div', {
                      className: 'sw-todo-text',
                      title: '双击可编辑文字',
                      onDoubleClick: () => {
                        setEditingId(item.id)
                        setEditingText(item.text)
                      },
                    },
                      !item.done && item.pinned === true
                        ? h('span', { className: 'sw-todo-pin-dot', title: '已置顶' })
                        : null,
                      item.text,
                    ),

                  (fallbackProjName !== '' || (dueText !== '' && !item.done))
                    ? h('div', { className: 'sw-todo-tags' },
                      fallbackProjName !== ''
                        ? h('button', {
                          type: 'button',
                          className: 'sw-todo-proj-chip',
                          disabled: linkedDlg == null,
                          title: linkedDlg != null ? ('点击打开项目：' + linkedDlg.name) : ('关联项目：' + fallbackProjName),
                          onClick: () => {
                            if (linkedDlg != null) props.onOpenProject(linkedDlg.dir, linkedDlg.name)
                          },
                        },
                          h('span', { className: 'sw-todo-proj-arr', 'aria-hidden': true }, '↗'),
                          h('span', { className: 'sw-todo-chip-txt' }, fallbackProjName),
                        )
                        : null,
                      dueText !== '' && !item.done
                        ? h('button', {
                          type: 'button',
                          'data-todo-pop-trig': '1',
                          className: 'sw-todo-due' + (tone === 'today' ? ' is-today' : (tone === 'overdue' ? ' is-overdue' : '')),
                          title: '点击修改截止日期与时刻',
                          onClick: () => setPopMenu((cur) => (cur === itemDueKey ? '' : itemDueKey)),
                        }, dueText)
                        : null,
                    )
                    : null,
                ),

                h('div', {
                  className: 'sw-todo-row-acts' + (!item.done && (isEditingDue || isEditingProj) ? ' is-vis' : ''),
                  role: 'group',
                  'aria-label': '待办操作',
                },
                  !item.done && props.dialogs.length > 0
                    ? h('button', {
                      type: 'button',
                      'data-todo-pop-trig': '1',
                      className: 'sw-todo-icbtn' + (isEditingProj ? ' on' : ''),
                      title: '关联或更换项目',
                      'aria-label': '关联或更换项目',
                      onClick: () => setPopMenu((cur) => (cur === itemProjKey ? '' : itemProjKey)),
                    }, linkProjIconSvg())
                    : null,
                  !item.done
                    ? h('button', {
                      type: 'button',
                      'data-todo-pop-trig': '1',
                      className: 'sw-todo-icbtn' + (isEditingDue ? ' on' : ''),
                      title: '设置截止日期与时刻',
                      'aria-label': '设置截止日期与时刻',
                      onClick: () => setPopMenu((cur) => (cur === itemDueKey ? '' : itemDueKey)),
                    }, calIconSvg())
                    : null,
                  !item.done
                    ? h('button', {
                      type: 'button',
                      className: 'sw-todo-icbtn' + (item.pinned === true ? ' on' : ''),
                      title: item.pinned === true ? '取消置顶' : '置顶该项',
                      'aria-label': item.pinned === true ? '取消置顶' : '置顶该项',
                      onClick: () => { void props.onUpdateTodo(item.id, { pinned: item.pinned !== true }) },
                    }, pinIconSvg())
                    : null,
                  props.onSaveTodoAsMemo != null
                    ? h('button', {
                      type: 'button',
                      className: 'sw-todo-icbtn',
                      title: '存为便签',
                      'aria-label': '存为便签',
                      onClick: () => { void props.onSaveTodoAsMemo?.(item) },
                    }, stickyNoteIconSvg())
                    : null,
                  h('button', {
                    type: 'button',
                    className: 'sw-todo-icbtn is-del',
                    title: '删除',
                    'aria-label': '删除待办',
                    onClick: () => { void props.onDeleteTodo(item.id) },
                  }, '×'),
                ),

                isEditingDue
                  ? h(DateTimePickerPopover, {
                    dueDate: item.dueDate ?? '',
                    dueTime: item.dueTime ?? '',
                    todayIso,
                    onChange: (nextDate, nextTime) => {
                      void props.onUpdateTodo(item.id, { dueDate: nextDate, dueTime: nextTime })
                    },
                    onClose: () => setPopMenu(''),
                  })
                  : isEditingProj
                    ? h('div', {
                      className: 'sw-todo-pop',
                      role: 'listbox',
                      'aria-label': '修改关联项目',
                      onClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
                    },
                      h('div', { className: 'sw-todo-pop-hd' }, '关联项目'),
                      h('button', {
                        type: 'button',
                        className: 'sw-todo-pop-opt' + (linkedDlg == null && (item.projectDir ?? '') === '' ? ' on' : ''),
                        onClick: () => {
                          setPopMenu('')
                          void props.onUpdateTodo(item.id, { projectDir: '', projectName: '' })
                        },
                      }, '不关联项目'),
                      ...props.dialogs.map((d) => h('button', {
                        key: 'ip-' + d.dir,
                        type: 'button',
                        className: 'sw-todo-pop-opt' + (linkedDlg?.dir === d.dir ? ' on' : ''),
                        title: d.name,
                        onClick: () => {
                          setPopMenu('')
                          void props.onUpdateTodo(item.id, { projectDir: d.dir, projectName: d.name })
                        },
                      }, h('span', { className: 'sw-todo-pop-name' }, d.name))),
                    )
                    : null,
              )
            }),

          !showingDone && almostDoneProj != null
            ? h('div', { className: 'sw-todo-foot', role: 'region', 'aria-label': '项目收尾待办建议' },
              h('div', { className: 'sw-todo-foot-hd' },
                h('div', { className: 'sw-todo-foot-meta' },
                  h('span', { className: 'sw-todo-foot-tag' }, '收尾提醒'),
                  h('span', { className: 'sw-todo-foot-stat' },
                    `还剩最后 ${almostDoneProj.remain} 节未完成（已完成 ${almostDoneProj.done}/${almostDoneProj.total} 节）`,
                  ),
                ),
                h('div', { className: 'sw-todo-foot-ctrl' },
                  almostDoneList.length > 1
                    ? h('div', { className: 'sw-todo-foot-pager' },
                      h('button', {
                        type: 'button',
                        className: 'sw-todo-foot-pgbtn',
                        title: '上一个待收尾项目',
                        onClick: () => setSuggestIdx((i) => (i - 1 + almostDoneList.length) % almostDoneList.length),
                      }, '‹'),
                      h('span', { className: 'sw-todo-foot-pgnum' },
                        `${(suggestIdx % almostDoneList.length) + 1}/${almostDoneList.length}`,
                      ),
                      h('button', {
                        type: 'button',
                        className: 'sw-todo-foot-pgbtn',
                        title: '下一个待收尾项目',
                        onClick: () => setSuggestIdx((i) => (i + 1) % almostDoneList.length),
                      }, '›'),
                    )
                    : null,
                  h('button', {
                    type: 'button',
                    className: 'sw-todo-icbtn',
                    title: '忽略该项目的收尾提醒',
                    'aria-label': '忽略该项目的收尾提醒',
                    onClick: () => {
                      const nextDirs = Array.from(new Set([...suggestDismissDirs, almostDoneProj.dlg.dir]))
                      setSuggestDismissDirs(nextDirs)
                      try {
                        if (typeof localStorage !== 'undefined') {
                          localStorage.setItem(HOME_TODO_SUGGEST_DISMISS_KEY, JSON.stringify(nextDirs))
                        }
                      } catch { /* ignore */ }
                    },
                  }, '×'),
                ),
              ),
              h('button', {
                type: 'button',
                className: 'sw-todo-foot-proj',
                title: '点击打开项目：' + almostDoneProj.dlg.name,
                onClick: () => props.onOpenProject(almostDoneProj.dlg.dir, almostDoneProj.dlg.name),
              },
                almostDoneProj.dlg.name,
                h('span', { className: 'sw-todo-foot-arr', 'aria-hidden': true }, ' ↗'),
              ),
              h('div', { className: 'sw-todo-foot-actrow' },
                h('span', { className: 'sw-todo-foot-desc' }, '建议跟进剩余章节核对并导出正式合稿'),
                h('button', {
                  type: 'button',
                  className: 'sw-todo-sugbtn is-pill',
                  onClick: () => {
                    void props.onAddTodo({
                      text: `核对「${almostDoneProj.dlg.name}」剩余 ${almostDoneProj.remain} 节并导出正式合稿`,
                      projectDir: almostDoneProj.dlg.dir,
                      projectName: almostDoneProj.dlg.name,
                      dueDate: todayIso,
                    })
                  },
                }, '+ 记入待办'),
              ),
            )
            : null,
        )
        : null,
      ),
    ),
  )
}

/** 折叠态 / 窄容器自动收纳态下的项目标题栏独立「待办事项」恢复按钮 */
export function renderHomeTodoRestoreBtn(ctrl: HomeTodosController): unknown {
  const sideLabel = ctrl.todoSide === 'left' ? '左侧' : '右侧'
  const autoCls = ctrl.todoSide === 'right' ? ' is-auto-compact-right' : ' is-auto-compact-left'
  return h('button', {
    type: 'button',
    className: 'sw-btn sw-home-todo-restore' + (ctrl.todoCollapsed ? ' is-vis' : autoCls),
    title: `展开${sideLabel}待办事项面板`,
    onClick: ctrl.toggleOrOpenTodoPanel,
  },
    h('span', { className: 'sw-home-act-full' }, '待办事项'),
    h('span', { className: 'sw-home-act-short' }, '待办'),
    ctrl.activeTodoCount > 0
      ? h('span', { className: 'sw-todo-nav-cnt' }, String(ctrl.activeTodoCount))
      : null,
  )
}

/** 独立待办栏挂载点（与便签栏分居「我的项目」两侧，支持一键左右互换） */
export function renderHomeTodoSideMount(
  ctrl: HomeTodosController,
  dialogs: readonly DialogView[],
  onOpenProject: (dir: string, name: string) => void,
  onSaveTodoAsMemo?: (todo: HomeTodoItem) => Promise<boolean>,
): unknown {
  if (ctrl.todoCollapsed) return null
  const sideCls = ctrl.todoSide === 'left' ? 'sw-home-side-left' : 'sw-home-side-right'
  return h('aside', {
    className: `sw-home-todo-col ${sideCls}`,
    'aria-label': '首页待办事项',
  },
    h(HomeTodoColumn, {
      mode: 'side',
      todoSide: ctrl.todoSide,
      onSaveTodoAsMemo,
      todos: ctrl.todos,
      dialogs,
      quickLinkReq: ctrl.quickTodoReq,
      onAddTodo: ctrl.handleAddTodo,
      onUpdateTodo: ctrl.handleUpdateTodo,
      onDeleteTodo: ctrl.handleDeleteTodo,
      onClearDone: ctrl.handleClearDoneTodos,
      onOpenProject,
      onToggleSide: ctrl.toggleTodoSide,
      onCollapseOrClose: ctrl.collapseSideTodo,
    }),
  )
}

/** 窄容器滑出式独立待办抽屉挂载点（滑出方向严格匹配 todoSide） */
export function renderHomeTodoDrawerMount(
  ctrl: HomeTodosController,
  dialogs: readonly DialogView[],
  onOpenProject: (dir: string, name: string) => void,
  onSaveTodoAsMemo?: (todo: HomeTodoItem) => Promise<boolean>,
): unknown {
  if (!ctrl.todoDrawerOpen) return null
  const openProjAndClose = (dir: string, nm: string): void => {
    ctrl.closeTodoDrawer()
    onOpenProject(dir, nm)
  }
  return h('div', {
    className: 'sw-todo-drawer-mask' + (ctrl.todoSide === 'left' ? ' is-left' : ''),
    onClick: ctrl.closeTodoDrawer,
  },
    h('aside', {
      className: 'sw-todo-drawer',
      'aria-label': '待办事项抽屉',
      onClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
    },
      h(HomeTodoColumn, {
        mode: 'drawer',
        todoSide: ctrl.todoSide,
        onSaveTodoAsMemo,
        todos: ctrl.todos,
        dialogs,
        quickLinkReq: ctrl.quickTodoReq,
        onAddTodo: ctrl.handleAddTodo,
        onUpdateTodo: ctrl.handleUpdateTodo,
        onDeleteTodo: ctrl.handleDeleteTodo,
        onClearDone: ctrl.handleClearDoneTodos,
        onOpenProject: openProjAndClose,
        onToggleSide: ctrl.toggleTodoSide,
        onCollapseOrClose: ctrl.closeTodoDrawer,
      }),
    ),
  )
}
