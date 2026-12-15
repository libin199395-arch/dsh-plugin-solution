/**
 * 首页待办日期日历计算、人性化截止标签与跨设备项目匹配纯函数（零 React/DOM 依赖，供组件与单测共用）。
 */
import type { DialogView, HomeTodoItem } from '../api.js'

export const HOME_TODO_COLLAPSED_KEY = 'sw-home-todo-collapsed'
export const HOME_TODO_SIDE_KEY = 'sw-home-todo-side'
export const HOME_TODO_SUGGEST_DISMISS_KEY = 'sw-home-todo-suggest-dismiss'

export type HomeTodoSide = 'right' | 'left'

/** 规范化待办栏停靠侧：未设置偏好时默认位于左侧（左待办 · 中项目 · 右便签） */
export function normalizeTodoSide(raw: unknown): HomeTodoSide {
  return raw === 'right' ? 'right' : 'left'
}

/** 返回对侧停靠方向（待办与便签互为对侧） */
export function oppositeHomeSide(side: HomeTodoSide): HomeTodoSide {
  return side === 'left' ? 'right' : 'left'
}

/** 分级响应式自动收纳判定：右侧栏 <=840px 退入抽屉，左侧栏 <=680px 退入抽屉（与 styles/managers.ts 的 @container sw-homemain 断点像素级一致） */
export function isHomeSideAutoCompacted(side: HomeTodoSide, containerWidth: number): boolean {
  return side === 'right' ? containerWidth <= 840 : containerWidth <= 680
}

/** 解析已忽略收尾提醒的项目路径集合（兼容旧版单字符串与新版 JSON 数组） */
export function parseDismissedSuggestDirs(raw: string | null | undefined): string[] {
  const trimmed = String(raw ?? '').trim()
  if (trimmed === '') return []
  if (trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed)
      if (Array.isArray(parsed)) {
        return Array.from(new Set(parsed.map((x) => String(x ?? '').trim()).filter((x) => x !== '')))
      }
    } catch { /* fall through */ }
  }
  return [trimmed]
}

export const WEEKDAY_CN: readonly string[] = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']
export const CAL_WEEKDAY_HEADS: readonly string[] = ['一', '二', '三', '四', '五', '六', '日']
export const QUICK_TIME_CHIPS: ReadonlyArray<readonly [string, string]> = [
  ['', '全天'],
  ['09:30', '09:30'],
  ['12:00', '12:00'],
  ['14:30', '14:30'],
  ['17:30', '17:30'],
]

export interface DuePresetOption {
  label: string
  iso: string
}

export interface CalendarGridCell {
  iso: string
  day: number
  isOtherMonth: boolean
}

export function toLocalIsoDate(dt: Date): string {
  const y = dt.getFullYear()
  const m = String(dt.getMonth() + 1).padStart(2, '0')
  const d = String(dt.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

export function todayLocalIso(now = new Date()): string {
  return toLocalIsoDate(now)
}

export function parseLocalIsoDate(iso: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso ?? '').trim())
  if (m == null) return null
  const y = Number(m[1])
  const mo = Number(m[2])
  const d = Number(m[3])
  const dt = new Date(y, mo - 1, d)
  if (dt.getFullYear() !== y || dt.getMonth() + 1 !== mo || dt.getDate() !== d) return null
  return dt
}

export function addDaysIso(baseIso: string, offsetDays: number): string {
  const dt = parseLocalIsoDate(baseIso)
  if (dt == null) return baseIso
  dt.setDate(dt.getDate() + offsetDays)
  return toLocalIsoDate(dt)
}

export function nextWeekdayIso(baseIso: string, targetDow: number, forceNextWeek = false): string {
  const dt = parseLocalIsoDate(baseIso)
  if (dt == null) return baseIso
  const curDow = dt.getDay()
  let diff = targetDow - curDow
  if (diff <= 0) diff += 7
  if (forceNextWeek && diff < 7) diff += 7
  dt.setDate(dt.getDate() + diff)
  return toLocalIsoDate(dt)
}

export function endOfMonthIso(baseIso: string): string {
  const dt = parseLocalIsoDate(baseIso)
  if (dt == null) return baseIso
  const eom = new Date(dt.getFullYear(), dt.getMonth() + 1, 0)
  return toLocalIsoDate(eom)
}

/** 生成 8 项快捷截止日期预设 */
export function buildDuePresets(todayIso: string): DuePresetOption[] {
  return [
    { label: '今天', iso: todayIso },
    { label: '明天', iso: addDaysIso(todayIso, 1) },
    { label: '后天', iso: addDaysIso(todayIso, 2) },
    { label: '本周五', iso: nextWeekdayIso(todayIso, 5, false) },
    { label: '下周一', iso: nextWeekdayIso(todayIso, 1, false) },
    { label: '下周五', iso: nextWeekdayIso(todayIso, 5, true) },
    { label: '本月底', iso: endOfMonthIso(todayIso) },
    { label: '不设截止', iso: '' },
  ]
}

/** 生成周一为首列的迷你月历网格（35 或 42 格，紧凑无多余空行） */
export function buildMonthGridDays(year: number, month: number): CalendarGridCell[] {
  const firstOfMonth = new Date(year, month - 1, 1)
  const startOffset = (firstOfMonth.getDay() + 6) % 7
  const gridStart = new Date(year, month - 1, 1 - startOffset)
  const cells: CalendarGridCell[] = []
  for (let i = 0; i < 42; i += 1) {
    const cellDate = new Date(gridStart.getFullYear(), gridStart.getMonth(), gridStart.getDate() + i)
    const isOtherMonth = cellDate.getMonth() !== (month - 1)
    if (i >= 35 && isOtherMonth && i % 7 === 0) break
    cells.push({
      iso: toLocalIsoDate(cellDate),
      day: cellDate.getDate(),
      isOtherMonth,
    })
  }
  return cells
}

/** 人性化截止日期与时刻展示（今天 17:30 / 明天 / 12-18 周五 14:30 / 2027-01-05） */
export function formatDueBadge(
  dueDate: string | undefined,
  dueTime: string | undefined,
  todayIso = todayLocalIso(),
): string {
  const dStr = String(dueDate ?? '').trim()
  if (dStr === '') return ''
  const today = parseLocalIsoDate(todayIso)
  const target = parseLocalIsoDate(dStr)
  if (today == null || target == null) return dStr
  const diffDays = Math.round((target.getTime() - today.getTime()) / 86_400_000)
  const wd = WEEKDAY_CN[target.getDay()] ?? ''
  let datePart = ''
  if (diffDays === 0) datePart = '今天'
  else if (diffDays === 1) datePart = '明天'
  else if (diffDays === 2) datePart = '后天'
  else if (diffDays === -1) datePart = '昨天'
  else if (target.getFullYear() === today.getFullYear()) {
    const mm = String(target.getMonth() + 1).padStart(2, '0')
    const dd = String(target.getDate()).padStart(2, '0')
    datePart = `${mm}-${dd} ${wd}`.trim()
  } else {
    datePart = dStr
  }
  const tStr = String(dueTime ?? '').trim()
  return tStr !== '' ? `${datePart} ${tStr}` : datePart
}

export function dueToneOf(
  dueDate: string | undefined,
  todayIso = todayLocalIso(),
): '' | 'today' | 'overdue' {
  const dStr = String(dueDate ?? '').trim()
  if (dStr === '') return ''
  if (dStr < todayIso) return 'overdue'
  if (dStr === todayIso) return 'today'
  return ''
}

function normPathKey(p: string | undefined): string {
  return String(p ?? '').trim().replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
}

function baseSegmentOf(p: string | undefined): string {
  const norm = normPathKey(p)
  if (norm === '') return ''
  const idx = norm.lastIndexOf('/')
  return idx >= 0 ? norm.slice(idx + 1) : norm
}

/** 跨设备同步友好的项目匹配：优先完整路径 -> 目录末段名 -> 项目显示名称 */
export function matchTodoDialog<T extends Pick<DialogView, 'dir' | 'name'>>(
  item: Pick<HomeTodoItem, 'projectDir' | 'projectName'>,
  dialogs: readonly T[],
): T | undefined {
  const pDir = normPathKey(item.projectDir)
  const pName = String(item.projectName ?? '').trim()
  if (pDir === '' && pName === '') return undefined
  if (pDir !== '') {
    const exact = dialogs.find((d) => normPathKey(d.dir) === pDir)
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

/** 统计每个项目当前未完成的关联待办数（供项目卡片徽章与筛选使用） */
export function countActiveTodosByDialog<T extends Pick<DialogView, 'dir' | 'name'>>(
  items: readonly HomeTodoItem[],
  dialogs: readonly T[],
): Map<string, number> {
  const map = new Map<string, number>()
  if (dialogs.length === 0 || items.length === 0) return map
  for (const item of items) {
    if (item.done) continue
    const hit = matchTodoDialog(item, dialogs)
    if (hit == null) continue
    map.set(hit.dir, (map.get(hit.dir) ?? 0) + 1)
  }
  return map
}

export function shortProjectLabel(name: string, maxChars = 14): string {
  const s = String(name ?? '').trim()
  if (s.length <= maxChars) return s
  return s.slice(0, maxChars - 1) + '…'
}
