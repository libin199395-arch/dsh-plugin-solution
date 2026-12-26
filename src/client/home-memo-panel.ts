/**
 * 首页右侧实体便签备忘录（HomeMemoColumn）与状态控制 Hook（useHomeMemosController）。
 * 与待办事项栏共用右侧停靠槽位与抽屉，支持极速贴条、就地编辑、5 色纸面切换、置顶、转待办与语音播放。
 */
import { createElement as h, useEffect, useMemo, useRef, useState } from 'react'
import type { DialogView, HomeMemoItem, HomeMemosResponse, HomeTodoItem, MemoColor } from '../api.js'
import {
  HOME_MEMO_COLLAPSED_KEY,
  MEMO_COLOR_OPTIONS,
  SW_MEMO_MUTATED_EVENT,
  filterAndSortHomeMemos,
  formatMemoAudioDuration,
  formatMemoUpdatedAt,
  todoToMemoContent,
} from './home-memo-logic.js'
import {
  isHomeSideAutoCompacted,
  matchTodoDialog,
  shortProjectLabel,
  type HomeTodoSide,
} from './home-todo-logic.js'
import { API, apiGet, apiPost } from './http.js'
import { hasDshmTextShareBridge, invokeDshmTextShare } from './dshm-file.js'
import { UiEmptyState } from './ui-primitives.js'
import { UiIcon } from './ui-shared-base.js'
import { SW_FOCUS_MEMO_EVENT, requestOpenAsrConfig } from './voice-memo-hud.js'

export * from './home-memo-logic.js'

export function readSavedMemoCollapsed(): boolean {
  try {
    if (typeof localStorage === 'undefined') return false
    return localStorage.getItem(HOME_MEMO_COLLAPSED_KEY) === '1'
  } catch {
    return false
  }
}

export function writeSavedMemoCollapsed(collapsed: boolean): void {
  try {
    if (typeof localStorage === 'undefined') return
    if (collapsed) localStorage.setItem(HOME_MEMO_COLLAPSED_KEY, '1')
    else localStorage.removeItem(HOME_MEMO_COLLAPSED_KEY)
  } catch { /* ignore */ }
}

export interface FocusMemoRequest {
  seq: number
  memoId: string
}

export interface HomeMemosController {
  memos: HomeMemoItem[]
  memoCount: number
  memoSide: HomeTodoSide
  memoCollapsed: boolean
  memoDrawerOpen: boolean
  focusMemoReq: FocusMemoRequest | null
  retranscribingIds: Record<string, boolean>
  loadMemos: () => Promise<void>
  collapseSideMemo: () => void
  toggleOrOpenMemoPanel: () => void
  openAndFocusMemo: (memoId?: string) => void
  closeMemoDrawer: () => void
  handleAddMemo: (input: {
    title?: string
    content: string
    color?: MemoColor
    pinned?: boolean
    projectDir?: string
    projectName?: string
  }) => Promise<boolean>
  handleUpdateMemo: (id: string, patch: {
    title?: string
    content?: string
    color?: MemoColor
    pinned?: boolean
    projectDir?: string
    projectName?: string
  }) => Promise<void>
  handleDeleteMemo: (id: string) => Promise<void>
  handleConvertMemoToTodo: (memo: HomeMemoItem) => Promise<boolean>
  handleSaveTodoAsMemo: (todo: HomeTodoItem) => Promise<boolean>
  handleRetranscribeMemo: (memo: HomeMemoItem) => Promise<void>
  toast: (s: string) => void
}

export function useHomeMemosController(opts: {
  homeMainRef: { current: HTMLElement | null }
  memoSide: HomeTodoSide
  toast: (s: string) => void
  onTodosUpdated?: (todos: HomeTodoItem[]) => void
}): HomeMemosController {
  const [memos, setMemos] = useState<HomeMemoItem[]>([])
  const [memoCollapsed, setMemoCollapsed] = useState<boolean>(() => readSavedMemoCollapsed())
  const [memoDrawerOpen, setMemoDrawerOpen] = useState(false)
  const [focusMemoReq, setFocusMemoReq] = useState<FocusMemoRequest | null>(null)
  const [retranscribingIds, setRetranscribingIds] = useState<Record<string, boolean>>({})
  const memoSideRef = useRef<HomeTodoSide>(opts.memoSide)
  memoSideRef.current = opts.memoSide

  const loadMemos = async (): Promise<void> => {
    try {
      const jm = await apiGet<Partial<HomeMemosResponse> & { error?: string }>(API + '/memos')
      if (jm.ok === true && Array.isArray(jm.items)) {
        setMemos(jm.items)
      }
    } catch { /* 便签加载异常不阻塞首页项目列表 */ }
  }

  const isAutoCompactedMemo = (): boolean => {
    const w = opts.homeMainRef.current?.clientWidth ?? (typeof window !== 'undefined' ? window.innerWidth : 1440)
    return isHomeSideAutoCompacted(memoSideRef.current, w)
  }

  const openAndFocusMemo = (memoId?: string): void => {
    if (isAutoCompactedMemo()) {
      setMemoDrawerOpen(true)
    } else {
      setMemoCollapsed(false)
      writeSavedMemoCollapsed(false)
    }
    const cleanId = String(memoId ?? '').trim()
    if (cleanId !== '') {
      setFocusMemoReq((prev) => ({ seq: (prev?.seq ?? 0) + 1, memoId: cleanId }))
    }
  }

  useEffect(() => {
    if (typeof window === 'undefined') return
    const onMutated = (): void => { void loadMemos() }
    const onFocusMemo = (ev: Event): void => {
      const detail = (ev as CustomEvent<{ memoId?: string }>).detail
      const mid = typeof detail?.memoId === 'string' ? detail.memoId.trim() : ''
      openAndFocusMemo(mid)
    }
    window.addEventListener(SW_MEMO_MUTATED_EVENT, onMutated)
    window.addEventListener(SW_FOCUS_MEMO_EVENT, onFocusMemo)
    return () => {
      window.removeEventListener(SW_MEMO_MUTATED_EVENT, onMutated)
      window.removeEventListener(SW_FOCUS_MEMO_EVENT, onFocusMemo)
    }
  }, [])

  const handleAddMemo: HomeMemosController['handleAddMemo'] = async (input) => {
    try {
      const j = await apiPost<{ ok?: boolean; items?: HomeMemoItem[]; error?: string }>(API + '/memos', {
        action: 'add',
        ...input,
      })
      if (j.ok !== true) {
        opts.toast(String(j.error ?? '保存便签失败'))
        return false
      }
      if (Array.isArray(j.items)) setMemos(j.items)
      return true
    } catch (e) {
      opts.toast('保存便签失败：' + (e instanceof Error ? e.message : String(e)))
      return false
    }
  }

  const handleUpdateMemo: HomeMemosController['handleUpdateMemo'] = async (id, patch) => {
    const prevMemos = memos
    const nowIso = new Date().toISOString()
    setMemos((cur) => cur.map((item) => {
      if (item.id !== id) return item
      return {
        ...item,
        ...(patch.title !== undefined ? { title: patch.title || undefined } : {}),
        ...(patch.content !== undefined ? { content: patch.content } : {}),
        ...(patch.color !== undefined ? { color: patch.color } : {}),
        ...(patch.pinned !== undefined ? { pinned: patch.pinned ? true : undefined } : {}),
        ...(patch.projectDir !== undefined ? { projectDir: patch.projectDir || undefined } : {}),
        ...(patch.projectName !== undefined ? { projectName: patch.projectName || undefined } : {}),
        updatedAt: nowIso,
      }
    }))
    try {
      const j = await apiPost<{ ok?: boolean; items?: HomeMemoItem[]; error?: string }>(API + '/memos', {
        action: 'update',
        id,
        ...patch,
      })
      if (j.ok !== true) {
        setMemos(prevMemos)
        opts.toast(String(j.error ?? '更新便签失败'))
        return
      }
      if (Array.isArray(j.items)) setMemos(j.items)
    } catch (e) {
      setMemos(prevMemos)
      opts.toast('更新便签失败：' + (e instanceof Error ? e.message : String(e)))
    }
  }

  const handleDeleteMemo = async (id: string): Promise<void> => {
    const prevMemos = memos
    setMemos((cur) => cur.filter((x) => x.id !== id))
    try {
      const j = await apiPost<{ ok?: boolean; items?: HomeMemoItem[]; error?: string }>(API + '/memos', {
        action: 'delete',
        id,
      })
      if (j.ok !== true) {
        setMemos(prevMemos)
        opts.toast(String(j.error ?? '删除便签失败'))
        return
      }
      if (Array.isArray(j.items)) setMemos(j.items)
    } catch (e) {
      setMemos(prevMemos)
      opts.toast('删除便签失败：' + (e instanceof Error ? e.message : String(e)))
    }
  }

  const handleConvertMemoToTodo = async (memo: HomeMemoItem): Promise<boolean> => {
    try {
      const j = await apiPost<{ ok?: boolean; todos?: HomeTodoItem[]; error?: string }>(API + '/memos', {
        action: 'to-todo',
        id: memo.id,
      })
      if (j.ok !== true) {
        opts.toast(String(j.error ?? '转为待办失败'))
        return false
      }
      if (Array.isArray(j.todos)) {
        opts.onTodosUpdated?.(j.todos)
      }
      opts.toast('已转为待办事项')
      return true
    } catch (e) {
      opts.toast('转为待办失败：' + (e instanceof Error ? e.message : String(e)))
      return false
    }
  }

  const handleSaveTodoAsMemo = async (todo: HomeTodoItem): Promise<boolean> => {
    const content = todoToMemoContent(todo)
    if (content === '') {
      opts.toast('待办内容为空，无法存为便签')
      return false
    }
    const ok = await handleAddMemo({
      content,
      color: 'paper',
      ...(todo.projectDir ? { projectDir: todo.projectDir } : {}),
      ...(todo.projectName ? { projectName: todo.projectName } : {}),
    })
    if (ok) {
      opts.toast('已存为备忘便签')
    }
    return ok
  }

  const handleRetranscribeMemo = async (memo: HomeMemoItem): Promise<void> => {
    if (!memo.audioFile || retranscribingIds[memo.id]) return
    setRetranscribingIds((cur) => ({ ...cur, [memo.id]: true }))
    try {
      const j = await apiPost<{
        ok?: boolean
        items?: HomeMemoItem[]
        transcribed?: boolean
        transcribeError?: string
        needConfig?: boolean
        error?: string
      }>(API + '/memos/transcribe', { memoId: memo.id })
      if (j.needConfig === true) {
        opts.toast('请先配置 DeepSeek 语音转文字 API Key')
        requestOpenAsrConfig()
        return
      }
      if (j.ok !== true) {
        opts.toast(String(j.error ?? '语音转写失败'))
        return
      }
      if (Array.isArray(j.items)) setMemos(j.items)
      if (j.transcribed === true) {
        opts.toast('语音已转写为文字')
      } else if (j.transcribeError) {
        opts.toast(j.transcribeError)
      }
    } catch (e) {
      opts.toast('语音转写失败：' + (e instanceof Error ? e.message : String(e)))
    } finally {
      setRetranscribingIds((cur) => {
        const next = { ...cur }
        delete next[memo.id]
        return next
      })
    }
  }

  const collapseSideMemo = (): void => {
    setMemoCollapsed(true)
    writeSavedMemoCollapsed(true)
  }

  const closeMemoDrawer = (): void => setMemoDrawerOpen(false)

  const toggleOrOpenMemoPanel = (): void => {
    if (isAutoCompactedMemo()) {
      setMemoDrawerOpen((v) => !v)
      return
    }
    setMemoCollapsed((cur) => {
      const nextVal = !cur
      writeSavedMemoCollapsed(nextVal)
      return nextVal
    })
  }

  return {
    memos,
    memoCount: memos.length,
    memoSide: opts.memoSide,
    memoCollapsed,
    memoDrawerOpen,
    focusMemoReq,
    retranscribingIds,
    loadMemos,
    collapseSideMemo,
    toggleOrOpenMemoPanel,
    openAndFocusMemo,
    closeMemoDrawer,
    handleAddMemo,
    handleUpdateMemo,
    handleDeleteMemo,
    handleConvertMemoToTodo,
    handleSaveTodoAsMemo,
    handleRetranscribeMemo,
    toast: opts.toast,
  }
}

function memoPinIconSvg(): unknown {
  return h('svg', {
    width: 13,
    height: 13,
    viewBox: '0 0 16 16',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.55,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    'aria-hidden': true,
  },
    h('path', { d: 'M9.5 2.5l4 4-2.5 1.5-2 3.5-4.5-4.5 3.5-2z' }),
    h('path', { d: 'M3 13l3.2-3.2' }),
  )
}

function memoToTodoIconSvg(): unknown {
  return h('svg', {
    width: 13,
    height: 13,
    viewBox: '0 0 16 16',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.55,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    'aria-hidden': true,
  },
    h('rect', { x: 2.2, y: 2.6, width: 11.6, height: 10.8, rx: 2 }),
    h('path', { d: 'M5.2 8.2l1.9 1.9 3.8-4' }),
  )
}

function memoShareIconSvg(): unknown {
  return h('svg', {
    width: 13,
    height: 13,
    viewBox: '0 0 16 16',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.55,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    'aria-hidden': true,
  },
    h('circle', { cx: 11.8, cy: 3.4, r: 1.8 }),
    h('circle', { cx: 4.2, cy: 8, r: 1.8 }),
    h('circle', { cx: 11.8, cy: 12.6, r: 1.8 }),
    h('path', { d: 'M5.8 7.1l4.4-2.7M5.8 8.9l4.4 2.7' }),
  )
}

function memoMicIconSvg(): unknown {
  return h('svg', {
    width: 13,
    height: 13,
    viewBox: '0 0 16 16',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.55,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    'aria-hidden': true,
  },
    h('rect', { x: 5.5, y: 2, width: 5, height: 7.5, rx: 2.5 }),
    h('path', { d: 'M3.5 7.5a4.5 4.5 0 0 0 9 0M8 12v2.2M5.8 14.2h4.4' }),
  )
}

function memoCollapseIconSvg(side: HomeTodoSide): unknown {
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

function memoSwapIconSvg(): unknown {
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

function memoSearchIconSvg(): unknown {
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
    h('circle', { cx: 7, cy: 7, r: 4.5 }),
    h('path', { d: 'M10.4 10.4L13.6 13.6' }),
  )
}

function autoResizeTextarea(el: HTMLTextAreaElement | null, minPx = 54, maxPx = 220): void {
  if (el == null) return
  el.style.height = 'auto'
  const next = Math.max(minPx, Math.min(maxPx, el.scrollHeight))
  el.style.height = `${next}px`
}

export interface HomeMemoColumnProps {
  mode: 'side' | 'drawer'
  memoSide: HomeTodoSide
  memos: readonly HomeMemoItem[]
  dialogs: readonly DialogView[]
  focusMemoReq?: FocusMemoRequest | null
  retranscribingIds?: Record<string, boolean>
  onAddMemo: HomeMemosController['handleAddMemo']
  onUpdateMemo: HomeMemosController['handleUpdateMemo']
  onDeleteMemo: (id: string) => Promise<void>
  onConvertToTodo: (memo: HomeMemoItem) => Promise<boolean>
  onOpenProject: (dir: string, name: string) => void
  onRetryTranscribe?: (memo: HomeMemoItem) => void
  onToggleSide: () => void
  onCollapseOrClose: () => void
  toast?: (s: string) => void
}

type MemoPopMenu = '' | 'draft-proj' | `card-proj:${string}`

export function HomeMemoColumn(props: HomeMemoColumnProps): unknown {
  const rootRef = useRef<HTMLDivElement | null>(null)
  const draftTaRef = useRef<HTMLTextAreaElement | null>(null)
  const editTaRef = useRef<HTMLTextAreaElement | null>(null)

  const [draftContent, setDraftContent] = useState('')
  const [draftColor, setDraftColor] = useState<MemoColor>('paper')
  const [draftProjDir, setDraftProjDir] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [searchQ, setSearchQ] = useState('')
  const [colorFilter, setColorFilter] = useState<MemoColor | ''>('')
  const [projFilterDir, setProjFilterDir] = useState('')
  const [popMenu, setPopMenu] = useState<MemoPopMenu>('')
  const [editingId, setEditingId] = useState('')
  const [editTitle, setEditTitle] = useState('')
  const [editContent, setEditContent] = useState('')
  const [highlightId, setHighlightId] = useState('')
  const lastFocusSeqRef = useRef(0)

  useEffect(() => {
    const req = props.focusMemoReq
    if (req == null || req.seq <= lastFocusSeqRef.current) return
    lastFocusSeqRef.current = req.seq
    const mid = req.memoId.trim()
    if (mid === '') return
    setSearchQ('')
    setColorFilter('')
    setProjFilterDir('')
    setHighlightId(mid)
    const scrollT = setTimeout(() => {
      const el = rootRef.current?.querySelector(`[data-memo-id="${mid}"]`)
      if (el != null && typeof (el as HTMLElement).scrollIntoView === 'function') {
        (el as HTMLElement).scrollIntoView({ behavior: 'smooth', block: 'nearest' })
      }
    }, 60)
    const clearT = setTimeout(() => setHighlightId(''), 3500)
    return () => {
      clearTimeout(scrollT)
      clearTimeout(clearT)
    }
  }, [props.focusMemoReq?.seq])

  useEffect(() => {
    autoResizeTextarea(draftTaRef.current, 54, 180)
  }, [draftContent])

  useEffect(() => {
    if (editingId === '') return
    const t = setTimeout(() => {
      const ta = editTaRef.current
      if (ta != null) {
        autoResizeTextarea(ta, 64, 280)
        ta.focus()
        const len = ta.value.length
        try { ta.setSelectionRange(len, len) } catch { /* ignore */ }
      }
    }, 0)
    return () => clearTimeout(t)
  }, [editingId])

  useEffect(() => {
    if (editingId !== '') {
      autoResizeTextarea(editTaRef.current, 64, 280)
    }
  }, [editContent, editingId])

  useEffect(() => {
    if (popMenu === '' || typeof document === 'undefined') return
    const onDown = (e: MouseEvent): void => {
      const tgt = e.target as Node | null
      if (tgt != null && rootRef.current?.contains(tgt)) {
        const el = tgt as HTMLElement
        if (typeof el.closest === 'function' && el.closest('.sw-todo-pop, [data-memo-pop-trig="1"]') != null) {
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

  const draftProj = useMemo(
    () => (draftProjDir === '' ? undefined : props.dialogs.find((d) => d.dir === draftProjDir)),
    [draftProjDir, props.dialogs],
  )

  const visibleMemos = useMemo(
    () => filterAndSortHomeMemos(props.memos, {
      query: searchQ,
      color: colorFilter,
      projectDir: projFilterDir,
      dialogs: props.dialogs,
    }),
    [props.memos, searchQ, colorFilter, projFilterDir, props.dialogs],
  )

  const hasActiveFilter = searchQ.trim() !== '' || colorFilter !== '' || projFilterDir !== ''
  const showColorFilterDots = colorFilter !== '' || props.memos.some((m) => m.color !== 'paper')

  const submitDraft = async (): Promise<void> => {
    const clean = draftContent.trim()
    if (clean === '' || submitting) return
    setSubmitting(true)
    try {
      const ok = await props.onAddMemo({
        content: clean,
        color: draftColor,
        ...(draftProj != null ? { projectDir: draftProj.dir, projectName: draftProj.name } : {}),
      })
      if (ok) {
        setDraftContent('')
        setPopMenu('')
      }
    } finally {
      setSubmitting(false)
    }
  }

  const startEditing = (item: HomeMemoItem): void => {
    setEditingId(item.id)
    setEditTitle(item.title ?? '')
    setEditContent(item.content)
  }

  const commitEditing = async (item: HomeMemoItem): Promise<void> => {
    const nextTitle = editTitle.trim()
    const nextContent = editContent.trim()
    setEditingId('')
    if (nextContent === '' && (item.audioFile ?? '') === '') return
    if (nextTitle === (item.title ?? '') && nextContent === item.content) return
    await props.onUpdateMemo(item.id, {
      title: nextTitle,
      content: nextContent,
    })
  }

  const canShareText = hasDshmTextShareBridge()

  return h('div', { ref: rootRef, className: 'sw-todo-col-in sw-memo-col-in' },
    h('div', { className: 'sw-home-head sw-memo-head' },
      h('div', { className: 'sw-home-head-l' },
        h('h2', { className: 'sw-home-h1' }, '备忘便签'),
      ),
      h('div', { className: 'sw-home-acts' },
        h('button', {
          type: 'button',
          className: 'sw-memo-head-asr',
          title: '语音与速记设置（配置语音转文字 API Key，仅存本机）',
          'aria-label': '语音设置',
          onClick: () => requestOpenAsrConfig(),
        }, memoMicIconSvg()),
        h('button', {
          type: 'button',
          className: 'sw-todo-swap-btn',
          title: '与待办事项互换左右位置',
          'aria-label': '与待办事项互换左右位置',
          onClick: props.onToggleSide,
        }, memoSwapIconSvg()),
        h('button', {
          type: 'button',
          className: 'sw-todo-collapse-btn',
          title: props.mode === 'side'
            ? '收起备忘便签栏（可随时从项目标题栏展开）'
            : '关闭便签抽屉',
          'aria-label': props.mode === 'side' ? '收起备忘便签栏' : '关闭便签抽屉',
          onClick: props.onCollapseOrClose,
        }, props.mode === 'side' ? memoCollapseIconSvg(props.memoSide) : h(UiIcon, { name: 'close', size: 13 })),
      ),
    ),

    /* 极速贴条输入区（实体便签活色底） */
    h('div', { className: 'sw-memo-composer-wrap' },
      h('div', { className: `sw-memo-composer is-color-${draftColor}` },
        h('textarea', {
          ref: draftTaRef,
          className: 'sw-memo-composer-ta',
          rows: 2,
          maxLength: 4000,
          value: draftContent,
          disabled: submitting,
          placeholder: '记一条便签…',
          'aria-label': '新建备忘便签',
          onInput: (e: { target: { value: string } }) => setDraftContent(e.target.value),
          onKeyDown: (e: { key: string; ctrlKey: boolean; metaKey: boolean; preventDefault(): void }) => {
            if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
              e.preventDefault()
              void submitDraft()
            }
          },
        }),
        h('div', { className: 'sw-memo-composer-bar' },
          h('div', { className: 'sw-memo-composer-l' },
            h('div', { className: 'sw-memo-dot-row', role: 'radiogroup', 'aria-label': '选择便签纸颜色' },
              ...MEMO_COLOR_OPTIONS.map((c) => h('button', {
                key: 'dc-' + c.id,
                type: 'button',
                role: 'radio',
                'aria-checked': draftColor === c.id,
                className: `sw-memo-dot is-color-${c.id}` + (draftColor === c.id ? ' on' : ''),
                title: c.name,
                'aria-label': c.name,
                onClick: () => setDraftColor(c.id),
              })),
            ),
            props.dialogs.length > 0
              ? h('button', {
                type: 'button',
                'data-memo-pop-trig': '1',
                className: 'sw-memo-proj-btn' + (draftProj != null ? ' has-val' : ' is-icon'),
                title: draftProj != null ? ('已关联项目：' + draftProj.name) : '关联项目',
                'aria-label': draftProj != null ? ('已关联项目：' + draftProj.name) : '关联项目',
                onClick: () => setPopMenu((cur) => (cur === 'draft-proj' ? '' : 'draft-proj')),
              },
                draftProj != null
                  ? ('@' + shortProjectLabel(draftProj.name, 7))
                  : h('span', { className: 'sw-memo-at-ic', 'aria-hidden': true }, '@'),
              )
              : null,
          ),
          h('div', { className: 'sw-memo-composer-r' },
            draftContent.length >= 3200
              ? h('span', { className: 'sw-memo-charcnt' }, `${draftContent.length}/4000`)
              : null,
            h('button', {
              type: 'button',
              className: 'sw-memo-add-btn',
              disabled: submitting || draftContent.trim() === '',
              title: '贴一张便签（Ctrl/Cmd+Enter）',
              onClick: () => { void submitDraft() },
            }, '贴一张'),
          ),
        ),
      ),

      popMenu === 'draft-proj'
        ? h('div', { className: 'sw-todo-pop', role: 'listbox', 'aria-label': '选择便签关联项目' },
          h('div', { className: 'sw-todo-pop-hd' }, '关联项目'),
          h('button', {
            type: 'button',
            className: 'sw-todo-pop-opt' + (draftProjDir === '' ? ' on' : ''),
            onClick: () => { setDraftProjDir(''); setPopMenu('') },
          }, '不关联项目'),
          ...props.dialogs.map((d) => h('button', {
            key: 'mdp-' + d.dir,
            type: 'button',
            className: 'sw-todo-pop-opt' + (draftProjDir === d.dir ? ' on' : ''),
            title: d.name,
            onClick: () => { setDraftProjDir(d.dir); setPopMenu('') },
          }, h('span', { className: 'sw-todo-pop-name' }, d.name))),
        )
        : null,
    ),

    /* 轻量搜索 + 5 色快筛条 */
    h('div', { className: 'sw-memo-filterbar' },
      h('div', { className: 'sw-memo-search-wrap' },
        h('span', { className: 'sw-memo-search-ic' }, memoSearchIconSvg()),
        h('input', {
          type: 'text',
          className: 'sw-memo-search-in',
          value: searchQ,
          placeholder: '搜便签或项目…',
          'aria-label': '搜索备忘便签',
          onInput: (e: { target: { value: string } }) => setSearchQ(e.target.value),
        }),
        searchQ !== ''
          ? h('button', {
            type: 'button',
            className: 'sw-memo-search-clr',
            title: '清空搜索',
            'aria-label': '清空搜索',
            onClick: () => setSearchQ(''),
          }, '×')
          : null,
      ),
      showColorFilterDots
        ? h('div', { className: 'sw-memo-fdot-row', role: 'group', 'aria-label': '按便签颜色筛选' },
          h('button', {
            type: 'button',
            className: 'sw-memo-fall-btn' + (colorFilter === '' ? ' on' : ''),
            title: '全部颜色',
            onClick: () => setColorFilter(''),
          }, '全部'),
          ...MEMO_COLOR_OPTIONS.map((c) => h('button', {
            key: 'fc-' + c.id,
            type: 'button',
            className: `sw-memo-dot is-color-${c.id}` + (colorFilter === c.id ? ' on' : ''),
            title: '仅看' + c.name,
            'aria-label': '筛选' + c.name,
            'aria-pressed': colorFilter === c.id,
            onClick: () => setColorFilter((cur) => (cur === c.id ? '' : c.id)),
          })),
        )
        : null,
    ),

    /* 实体便签卡片流 */
    h('div', { className: 'sw-memo-list', role: 'list', 'aria-label': '备忘便签列表' },
      visibleMemos.length === 0
        ? h(UiEmptyState, {
          compact: true,
          className: 'sw-home-side-empty',
          title: hasActiveFilter ? '无匹配便签' : '暂无便签',
          action: hasActiveFilter
            ? h('button', {
              type: 'button',
              className: 'sw-memo-reset-btn',
              onClick: () => { setSearchQ(''); setColorFilter(''); setProjFilterDir('') },
            }, '重置筛选')
            : null,
        })
        : visibleMemos.map((item) => {
          const isEditing = editingId === item.id
          const linkedDlg = matchTodoDialog(item, props.dialogs)
          const projLabel = linkedDlg?.name ?? (item.projectName ?? '')
          const cardProjMenuKey: MemoPopMenu = `card-proj:${item.id}`
          const isPickingProj = popMenu === cardProjMenuKey
          const isVoice = item.source === 'voice' || (item.audioFile ?? '') !== ''
          const durLabel = formatMemoAudioDuration(item.audioDurationSec)
          const timeLabel = formatMemoUpdatedAt(item.updatedAt || item.createdAt)

          return h('article', {
            key: item.id,
            'data-memo-id': item.id,
            role: 'listitem',
            className: `sw-memo-card is-color-${item.color}`
              + (item.pinned === true ? ' is-pinned' : '')
              + (isEditing ? ' is-editing' : '')
              + (highlightId === item.id ? ' is-highlight' : ''),
          },
            h('div', { className: 'sw-memo-card-hd' },
              h('div', { className: 'sw-memo-card-hl' },
                item.pinned === true
                  ? h('span', { className: 'sw-memo-pin-badge', title: '已置顶' }, '置顶')
                  : null,
                isVoice
                  ? h('span', { className: 'sw-memo-voice-tag', title: '语音便签' },
                    memoMicIconSvg(),
                    h('span', null, durLabel !== '' ? `语音 ${durLabel}` : '语音'),
                  )
                  : null,
                h('div', { className: 'sw-memo-card-dots', 'aria-label': '切换便签颜色' },
                  ...MEMO_COLOR_OPTIONS.map((c) => h('button', {
                    key: `${item.id}-${c.id}`,
                    type: 'button',
                    className: `sw-memo-sdot is-color-${c.id}` + (item.color === c.id ? ' on' : ''),
                    title: '换为' + c.name,
                    'aria-label': '切换为' + c.name,
                    onClick: (e: { stopPropagation(): void }) => {
                      e.stopPropagation()
                      if (item.color !== c.id) {
                        void props.onUpdateMemo(item.id, { color: c.id })
                      }
                    },
                  })),
                ),
              ),
              h('div', { className: 'sw-memo-card-acts' + (item.pinned === true || isEditing || isPickingProj ? ' is-vis' : '') },
                h('button', {
                  type: 'button',
                  className: 'sw-memo-icbtn' + (item.pinned === true ? ' on' : ''),
                  title: item.pinned === true ? '取消置顶' : '置顶便签',
                  'aria-label': item.pinned === true ? '取消置顶' : '置顶便签',
                  onClick: () => { void props.onUpdateMemo(item.id, { pinned: item.pinned !== true }) },
                }, memoPinIconSvg()),
                h('button', {
                  type: 'button',
                  className: 'sw-memo-icbtn',
                  title: '转为待办事项',
                  'aria-label': '转为待办事项',
                  onClick: () => { void props.onConvertToTodo(item) },
                }, memoToTodoIconSvg()),
                canShareText && ((item.title ?? '') + (item.content ?? '')).trim() !== ''
                  ? h('button', {
                    type: 'button',
                    className: 'sw-memo-icbtn',
                    title: '分享便签',
                    'aria-label': '分享便签',
                    onClick: () => {
                      const parts = [(item.title ?? '').trim(), (item.content ?? '').trim()].filter((s) => s !== '')
                      const r = invokeDshmTextShare(parts.join('\n'))
                      if (r.ok) props.toast?.('已调起系统分享')
                      else props.toast?.(r.error)
                    },
                  }, memoShareIconSvg())
                  : null,
                h('button', {
                  type: 'button',
                  className: 'sw-memo-icbtn is-del',
                  title: '删除便签',
                  'aria-label': '删除便签',
                  onClick: () => { void props.onDeleteMemo(item.id) },
                }, '×'),
              ),
            ),

            isEditing
              ? h('div', {
                className: 'sw-memo-edit-box',
                onBlur: (e: { currentTarget: HTMLElement; relatedTarget: EventTarget | null }) => {
                  const next = e.relatedTarget as Node | null
                  if (next != null && e.currentTarget.contains(next)) return
                  void commitEditing(item)
                },
              },
                h('input', {
                  type: 'text',
                  className: 'sw-memo-edit-title',
                  value: editTitle,
                  maxLength: 120,
                  placeholder: '标题（可选）',
                  'aria-label': '便签标题',
                  onInput: (e: { target: { value: string } }) => setEditTitle(e.target.value),
                  onKeyDown: (e: { key: string; ctrlKey: boolean; metaKey: boolean; preventDefault(): void }) => {
                    if (((e.ctrlKey || e.metaKey) && (e.key.toLowerCase() === 's' || e.key === 'Enter'))) {
                      e.preventDefault()
                      void commitEditing(item)
                    } else if (e.key === 'Escape') {
                      e.preventDefault()
                      setEditingId('')
                    }
                  },
                }),
                h('textarea', {
                  ref: editTaRef,
                  className: 'sw-memo-edit-ta',
                  rows: 3,
                  maxLength: 4000,
                  value: editContent,
                  'aria-label': '编辑便签正文',
                  onInput: (e: { target: { value: string } }) => setEditContent(e.target.value),
                  onKeyDown: (e: { key: string; ctrlKey: boolean; metaKey: boolean; preventDefault(): void }) => {
                    if ((e.ctrlKey || e.metaKey) && (e.key.toLowerCase() === 's' || e.key === 'Enter')) {
                      e.preventDefault()
                      void commitEditing(item)
                    } else if (e.key === 'Escape') {
                      e.preventDefault()
                      setEditingId('')
                    }
                  },
                }),
                h('div', { className: 'sw-memo-edit-hint' }, '失焦或 Ctrl+S 自动保存 · Esc 取消'),
              )
              : h('div', {
                className: 'sw-memo-card-body',
                title: '点击即可就地编辑',
                onClick: () => startEditing(item),
              },
                item.title
                  ? h('div', { className: 'sw-memo-card-title' }, item.title)
                  : null,
                item.content !== ''
                  ? h('div', { className: 'sw-memo-card-txt' }, item.content)
                  : h('div', { className: 'sw-memo-card-placeholder' }, '点击补充便签文字…'),
              ),

            item.audioFile
              ? h('div', { className: 'sw-memo-audio-wrap' },
                h('audio', {
                  className: 'sw-memo-audio',
                  controls: true,
                  preload: 'metadata',
                  src: `${API}/memos/audio?file=${encodeURIComponent(item.audioFile)}`,
                }),
                props.onRetryTranscribe != null && !item.transcribeError
                  ? h('div', { className: 'sw-memo-retrans-row' },
                    h('button', {
                      type: 'button',
                      className: 'sw-memo-retrans-btn',
                      disabled: props.retranscribingIds?.[item.id] === true,
                      onClick: () => props.onRetryTranscribe?.(item),
                    }, props.retranscribingIds?.[item.id] === true
                      ? '正在转写…'
                      : (item.content === '语音便签（待转写）' || item.content === '' ? '转写文字' : '重新转写')),
                  )
                  : null,
              )
              : null,

            item.transcribeError
              ? h('div', { className: 'sw-memo-tr-err', role: 'status' },
                h('span', { className: 'sw-memo-tr-err-txt' }, `转写提示：${item.transcribeError}`),
                h('div', { className: 'sw-memo-tr-acts' },
                  h('button', {
                    type: 'button',
                    className: 'sw-memo-tr-cfg',
                    onClick: () => requestOpenAsrConfig(),
                  }, '密钥设置'),
                  props.onRetryTranscribe != null
                    ? h('button', {
                      type: 'button',
                      className: 'sw-memo-tr-retry',
                      disabled: props.retranscribingIds?.[item.id] === true,
                      onClick: () => props.onRetryTranscribe?.(item),
                    }, props.retranscribingIds?.[item.id] === true ? '转写中…' : '重新转写')
                    : null,
                ),
              )
              : null,

            h('div', { className: 'sw-memo-card-ft' },
              h('div', { className: 'sw-memo-card-fl' },
                projLabel !== ''
                  ? h('button', {
                    type: 'button',
                    className: 'sw-memo-proj-chip',
                    disabled: linkedDlg == null,
                    title: linkedDlg != null ? ('点击打开项目：' + linkedDlg.name) : ('关联项目：' + projLabel),
                    onClick: () => {
                      if (linkedDlg != null) props.onOpenProject(linkedDlg.dir, linkedDlg.name)
                    },
                  },
                    h('span', { className: 'sw-todo-proj-arr', 'aria-hidden': true }, '↗'),
                    h('span', { className: 'sw-todo-chip-txt' }, projLabel),
                  )
                  : (props.dialogs.length > 0
                    ? h('button', {
                      type: 'button',
                      'data-memo-pop-trig': '1',
                      className: 'sw-memo-link-btn',
                      title: '关联项目',
                      onClick: () => setPopMenu((cur) => (cur === cardProjMenuKey ? '' : cardProjMenuKey)),
                    }, '@项目')
                    : null),
              ),
              timeLabel !== ''
                ? h('span', { className: 'sw-memo-time' }, timeLabel)
                : null,
            ),

            isPickingProj
              ? h('div', {
                className: 'sw-todo-pop',
                role: 'listbox',
                'aria-label': '修改便签关联项目',
                onClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
              },
                h('div', { className: 'sw-todo-pop-hd' }, '关联项目'),
                h('button', {
                  type: 'button',
                  className: 'sw-todo-pop-opt' + (linkedDlg == null && (item.projectDir ?? '') === '' ? ' on' : ''),
                  onClick: () => {
                    setPopMenu('')
                    void props.onUpdateMemo(item.id, { projectDir: '', projectName: '' })
                  },
                }, '不关联项目'),
                ...props.dialogs.map((d) => h('button', {
                  key: `mp-${item.id}-${d.dir}`,
                  type: 'button',
                  className: 'sw-todo-pop-opt' + (linkedDlg?.dir === d.dir ? ' on' : ''),
                  title: d.name,
                  onClick: () => {
                    setPopMenu('')
                    void props.onUpdateMemo(item.id, { projectDir: d.dir, projectName: d.name })
                  },
                }, h('span', { className: 'sw-todo-pop-name' }, d.name))),
              )
              : null,
          )
        }),
    ),
  )
}

/** 折叠态 / 窄容器自动收纳态下的项目标题栏独立「备忘便签」恢复按钮 */
export function renderHomeMemoRestoreBtn(ctrl: HomeMemosController): unknown {
  const sideLabel = ctrl.memoSide === 'left' ? '左侧' : '右侧'
  const autoCls = ctrl.memoSide === 'right' ? ' is-auto-compact-right' : ' is-auto-compact-left'
  return h('button', {
    type: 'button',
    className: 'sw-btn sw-home-memo-restore' + (ctrl.memoCollapsed ? ' is-vis' : autoCls),
    title: `展开${sideLabel}备忘便签面板`,
    onClick: ctrl.toggleOrOpenMemoPanel,
  },
    h('span', { className: 'sw-home-act-full' }, '备忘便签'),
    h('span', { className: 'sw-home-act-short' }, '便签'),
    ctrl.memoCount > 0
      ? h('span', { className: 'sw-memo-nav-cnt' }, String(ctrl.memoCount))
      : null,
  )
}

/** 独立备忘便签栏挂载点（自动停靠于待办栏对侧，支持一键左右互换） */
export function renderHomeMemoSideMount(
  ctrl: HomeMemosController,
  dialogs: readonly DialogView[],
  onOpenProject: (dir: string, name: string) => void,
  onToggleSide: () => void,
): unknown {
  if (ctrl.memoCollapsed) return null
  const sideCls = ctrl.memoSide === 'left' ? 'sw-home-side-left' : 'sw-home-side-right'
  return h('aside', {
    className: `sw-home-memo-col ${sideCls}`,
    'aria-label': '首页备忘便签',
  },
    h(HomeMemoColumn, {
      mode: 'side',
      memoSide: ctrl.memoSide,
      memos: ctrl.memos,
      dialogs,
      focusMemoReq: ctrl.focusMemoReq,
      retranscribingIds: ctrl.retranscribingIds,
      onAddMemo: ctrl.handleAddMemo,
      onUpdateMemo: ctrl.handleUpdateMemo,
      onDeleteMemo: ctrl.handleDeleteMemo,
      onConvertToTodo: ctrl.handleConvertMemoToTodo,
      onRetryTranscribe: ctrl.handleRetranscribeMemo,
      onOpenProject,
      onToggleSide,
      onCollapseOrClose: ctrl.collapseSideMemo,
      toast: ctrl.toast,
    }),
  )
}

/** 窄容器滑出式独立备忘便签抽屉挂载点（滑出方向严格匹配 memoSide） */
export function renderHomeMemoDrawerMount(
  ctrl: HomeMemosController,
  dialogs: readonly DialogView[],
  onOpenProject: (dir: string, name: string) => void,
  onToggleSide: () => void,
): unknown {
  if (!ctrl.memoDrawerOpen) return null
  const openProjAndClose = (dir: string, nm: string): void => {
    ctrl.closeMemoDrawer()
    onOpenProject(dir, nm)
  }
  return h('div', {
    className: 'sw-todo-drawer-mask' + (ctrl.memoSide === 'left' ? ' is-left' : ''),
    onClick: ctrl.closeMemoDrawer,
  },
    h('aside', {
      className: 'sw-todo-drawer sw-memo-drawer',
      'aria-label': '备忘便签抽屉',
      onClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
    },
      h(HomeMemoColumn, {
        mode: 'drawer',
        memoSide: ctrl.memoSide,
        memos: ctrl.memos,
        dialogs,
        focusMemoReq: ctrl.focusMemoReq,
        retranscribingIds: ctrl.retranscribingIds,
        onAddMemo: ctrl.handleAddMemo,
        onUpdateMemo: ctrl.handleUpdateMemo,
        onDeleteMemo: ctrl.handleDeleteMemo,
        onConvertToTodo: ctrl.handleConvertMemoToTodo,
        onRetryTranscribe: ctrl.handleRetranscribeMemo,
        onOpenProject: openProjAndClose,
        onToggleSide,
        onCollapseOrClose: ctrl.closeMemoDrawer,
        toast: ctrl.toast,
      }),
    ),
  )
}
