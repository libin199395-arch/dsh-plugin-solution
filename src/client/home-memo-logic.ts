/**
 * 首页备忘便签纯函数（零 React/DOM Hook 依赖，供组件与单测共用）：
 *  - 便签排序（置顶优先，其次按 updatedAt 倒序）；
 *  - 多维筛选（关键词 + 颜色 + 关联项目）；
 *  - 5 套实体便签配色元信息；
 *  - 便签 ⇄ 待办双向文本清洗与全局刷新事件。
 */
import type { DialogView, HomeMemoItem, HomeTodoItem, MemoColor } from '../api.js'

export const HOME_MEMO_COLLAPSED_KEY = 'sw-home-memo-collapsed'
export const HOME_SIDE_TAB_KEY = 'sw-home-side-tab'
export const SW_MEMO_MUTATED_EVENT = 'sw-memo-mutated'
export const SW_TODO_MUTATED_EVENT = 'sw-todo-mutated'

export type HomeSideTab = 'todo' | 'memo'

export function normalizeHomeSideTab(raw: unknown): HomeSideTab {
  return raw === 'memo' ? 'memo' : 'todo'
}

export function readSavedHomeSideTab(): HomeSideTab {
  try {
    if (typeof localStorage === 'undefined') return 'todo'
    return normalizeHomeSideTab(localStorage.getItem(HOME_SIDE_TAB_KEY))
  } catch {
    return 'todo'
  }
}

export function writeSavedHomeSideTab(tab: HomeSideTab): void {
  try {
    if (typeof localStorage === 'undefined') return
    localStorage.setItem(HOME_SIDE_TAB_KEY, tab)
  } catch { /* ignore */ }
}

/** 任意位置新增/修改/删除便签后派发，驱动首页便签栏实时无感刷新 */
export function notifyMemoMutated(): void {
  try {
    if (typeof window !== 'undefined' && typeof CustomEvent === 'function') {
      window.dispatchEvent(new CustomEvent(SW_MEMO_MUTATED_EVENT))
    }
  } catch { /* ignore */ }
}

/** 任意位置新增/修改/删除待办后派发，驱动首页待办栏实时无感刷新 */
export function notifyTodoMutated(): void {
  try {
    if (typeof window !== 'undefined' && typeof CustomEvent === 'function') {
      window.dispatchEvent(new CustomEvent(SW_TODO_MUTATED_EVENT))
    }
  } catch { /* ignore */ }
}

export interface MemoColorMeta {
  id: MemoColor
  name: string
  swatch: string
  bar: string
}

/** 5 套低饱和莫兰迪便签纸元信息（默认白纸） */
export const MEMO_COLOR_OPTIONS: readonly MemoColorMeta[] = [
  { id: 'paper', name: '白纸', swatch: '#e2e0da', bar: '#cbd5e1' },
  { id: 'butter', name: '暖米', swatch: '#e2cb8b', bar: '#d6b872' },
  { id: 'mint', name: '青灰绿', swatch: '#8ec1aa', bar: '#7eb59d' },
  { id: 'sky', name: '雾霾蓝', swatch: '#8fb4de', bar: '#7fa6d4' },
  { id: 'peach', name: '淡粉陶', swatch: '#dfa29b', bar: '#d9968e' },
]

export function memoColorMetaOf(color: MemoColor | string | undefined): MemoColorMeta {
  return MEMO_COLOR_OPTIONS.find((c) => c.id === color) ?? MEMO_COLOR_OPTIONS[0]
}

/** 便签排序：图钉置顶优先，其次按 updatedAt 倒序（再按 createdAt 倒序） */
export function sortHomeMemos(items: readonly HomeMemoItem[]): HomeMemoItem[] {
  return [...items].sort((a, b) => {
    const pa = a.pinned === true ? 1 : 0
    const pb = b.pinned === true ? 1 : 0
    if (pa !== pb) return pb - pa
    const ua = a.updatedAt || a.createdAt || ''
    const ub = b.updatedAt || b.createdAt || ''
    if (ua !== ub) return ua < ub ? 1 : -1
    const ca = a.createdAt || ''
    const cb = b.createdAt || ''
    if (ca !== cb) return ca < cb ? 1 : -1
    return 0
  })
}

export interface MemoFilterOptions {
  query?: string
  color?: MemoColor | ''
  projectDir?: string
  dialogs?: readonly Pick<DialogView, 'dir' | 'name'>[]
}

function normPath(p: string | undefined): string {
  return String(p ?? '').trim().replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
}

function baseSegmentOf(p: string | undefined): string {
  const norm = normPath(p)
  if (norm === '') return ''
  const idx = norm.lastIndexOf('/')
  return idx >= 0 ? norm.slice(idx + 1) : norm
}

function matchMemoDialog<T extends Pick<DialogView, 'dir' | 'name'>>(
  item: Pick<HomeMemoItem, 'projectDir' | 'projectName'>,
  dialogs: readonly T[],
): T | undefined {
  const pDir = normPath(item.projectDir)
  const pName = String(item.projectName ?? '').trim()
  if (pDir === '' && pName === '') return undefined
  if (pDir !== '') {
    const exact = dialogs.find((d) => normPath(d.dir) === pDir)
    if (exact != null) return exact
    const base = baseSegmentOf(pDir)
    if (base !== '') {
      const byBase = dialogs.find((d) => baseSegmentOf(d.dir) === base)
      if (byBase != null) return byBase
    }
  }
  if (pName !== '') {
    const low = pName.toLowerCase()
    return dialogs.find((d) => d.name.trim().toLowerCase() === low)
  }
  return undefined
}

/** 多维筛选（关键词搜标题/正文/项目名 + 颜色圆点 + 关联项目）并保持置顶优先倒序 */
export function filterAndSortHomeMemos(
  items: readonly HomeMemoItem[],
  opts: MemoFilterOptions = {},
): HomeMemoItem[] {
  const color = opts.color ?? ''
  const q = String(opts.query ?? '').trim().toLowerCase()
  const projDir = normPath(opts.projectDir)
  const dialogs = opts.dialogs ?? []

  const filtered = items.filter((item) => {
    if (color !== '' && item.color !== color) return false
    const matchedDlg = dialogs.length > 0 ? matchMemoDialog(item, dialogs) : undefined
    if (projDir !== '') {
      const itemDir = normPath(matchedDlg?.dir ?? item.projectDir)
      if (itemDir !== projDir) return false
    }
    if (q !== '') {
      const hay = [
        item.title ?? '',
        item.content ?? '',
        item.projectName ?? '',
        matchedDlg?.name ?? '',
      ].join('\n').toLowerCase()
      if (!hay.includes(q)) return false
    }
    return true
  })

  return sortHomeMemos(filtered)
}

/** 便签转待办时的单行文本清洗：优先标题，否则取首条非空行并去除列表前缀 */
export function memoToTodoText(
  memo: Pick<HomeMemoItem, 'title' | 'content'>,
  maxLen = 500,
): string {
  const title = String(memo.title ?? '').replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim()
  if (title !== '') return title.slice(0, maxLen)
  const lines = String(memo.content ?? '').replace(/\r\n?/g, '\n').split('\n')
  for (const line of lines) {
    const cleaned = line
      .replace(/^\s*(?:(?:#{1,6}\s+|[-*•·]\s+|(?:\d+[.)、])\s+|\[[ xX]?\]\s+))+/, '')
      .replace(/\s+/g, ' ')
      .trim()
    if (cleaned !== '') return cleaned.slice(0, maxLen)
  }
  return ''
}

/** 待办存为便签时的正文清洗（保留正文与可选截止信息） */
export function todoToMemoContent(
  todo: Pick<HomeTodoItem, 'text' | 'dueDate' | 'dueTime'>,
): string {
  const base = String(todo.text ?? '').replace(/\r\n?/g, '\n').trim()
  if (base === '') return ''
  const dueDate = String(todo.dueDate ?? '').trim()
  const dueTime = String(todo.dueTime ?? '').trim()
  if (dueDate === '') return base
  return `${base}\n原截止时间：${dueDate}${dueTime !== '' ? ' ' + dueTime : ''}`
}

/** 紧凑展示便签更新时间 */
export function formatMemoUpdatedAt(iso: string | undefined, now = new Date()): string {
  const s = String(iso ?? '').trim()
  if (s === '') return ''
  const dt = new Date(s)
  if (Number.isNaN(dt.getTime())) return ''
  const diffMs = now.getTime() - dt.getTime()
  if (diffMs >= 0 && diffMs < 60_000) return '刚刚'
  const sameDay = dt.getFullYear() === now.getFullYear()
    && dt.getMonth() === now.getMonth()
    && dt.getDate() === now.getDate()
  const hh = String(dt.getHours()).padStart(2, '0')
  const mi = String(dt.getMinutes()).padStart(2, '0')
  if (sameDay) return `${hh}:${mi}`
  const mm = String(dt.getMonth() + 1).padStart(2, '0')
  const dd = String(dt.getDate()).padStart(2, '0')
  if (dt.getFullYear() === now.getFullYear()) return `${mm}-${dd} ${hh}:${mi}`
  return `${dt.getFullYear()}-${mm}-${dd}`
}

/** 格式化语音便签时长（秒 -> m:ss） */
export function formatMemoAudioDuration(sec: number | undefined): string {
  if (typeof sec !== 'number' || !Number.isFinite(sec) || sec <= 0) return ''
  const total = Math.max(1, Math.round(sec))
  const m = Math.floor(total / 60)
  const s = total % 60
  return `${m}:${String(s).padStart(2, '0')}`
}
