/**
 * 首页全局待办事项（Todo）持久化读写与校验（落盘于 `<dataRoot>/shared/todos.json`，随全局资产库自动支持 OneDrive 云同步）。
 */
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { HomeTodoItem } from './api.js'
import { writeFileAtomic } from './fsretry.js'

export const HOME_TODOS_SCHEMA = 'dsh-home-todos/1'
export const MAX_HOME_TODOS = 500
export const MAX_HOME_TODO_TEXT_LEN = 500

export interface HomeTodosEnvelope {
  schema: typeof HOME_TODOS_SCHEMA
  updatedAt: string
  items: HomeTodoItem[]
}

/** 待办存储文件路径：`<dataRoot>/shared/todos.json` */
export function homeTodosFile(dataRoot: string): string {
  return join(dataRoot, 'shared', 'todos.json')
}

/** 校验 YYYY-MM-DD 自然日合法性 */
export function isValidTodoDate(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false
  const s = raw.trim()
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s)
  if (m == null) return false
  const year = Number(m[1])
  const month = Number(m[2])
  const day = Number(m[3])
  if (year < 1970 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) return false
  const dt = new Date(Date.UTC(year, month - 1, day))
  return dt.getUTCFullYear() === year && (dt.getUTCMonth() + 1) === month && dt.getUTCDate() === day
}

/** 校验 HH:MM 24 小时制时刻合法性 */
export function isValidTodoTime(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false
  return /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(raw.trim())
}

function cleanTodoText(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  return raw.replace(/[\r\n\t]+/g, ' ').trim().slice(0, MAX_HOME_TODO_TEXT_LEN)
}

function cleanOptionalStr(raw: unknown, maxLen = 260): string {
  if (typeof raw !== 'string') return ''
  return raw.trim().slice(0, maxLen)
}

function newTodoId(): string {
  return 'td_' + Date.now().toString(36) + '_' + randomBytes(3).toString('hex')
}

export function normalizeHomeTodoItems(raw: unknown, fallbackNow = new Date().toISOString()): HomeTodoItem[] {
  const arr = Array.isArray(raw)
    ? raw
    : (raw != null && typeof raw === 'object' && Array.isArray((raw as { items?: unknown }).items)
      ? (raw as { items: unknown[] }).items
      : [])
  const out: HomeTodoItem[] = []
  const seen = new Set<string>()
  for (let i = 0; i < arr.length && out.length < MAX_HOME_TODOS; i += 1) {
    const entry = arr[i]
    if (entry == null || typeof entry !== 'object') continue
    const rec = entry as Record<string, unknown>
    const text = cleanTodoText(rec.text)
    if (text === '') continue
    let id = cleanOptionalStr(rec.id, 64).replace(/[^\w-]/g, '')
    if (id === '' || seen.has(id)) {
      id = newTodoId() + '_' + String(i)
    }
    seen.add(id)
    const projectDir = cleanOptionalStr(rec.projectDir, 520)
    const projectName = cleanOptionalStr(rec.projectName, 160)
    const rawDate = cleanOptionalStr(rec.dueDate, 16)
    const dueDate = isValidTodoDate(rawDate) ? rawDate : ''
    const rawTime = cleanOptionalStr(rec.dueTime, 16)
    const dueTime = dueDate !== '' && isValidTodoTime(rawTime) ? rawTime : ''
    const done = rec.done === true
    const pinned = !done && rec.pinned === true
    const createdAt = cleanOptionalStr(rec.createdAt, 40) || fallbackNow
    const updatedAt = cleanOptionalStr(rec.updatedAt, 40) || createdAt
    const completedAt = done ? (cleanOptionalStr(rec.completedAt, 40) || updatedAt) : ''

    const item: HomeTodoItem = {
      id,
      text,
      ...(projectDir !== '' ? { projectDir } : {}),
      ...(projectName !== '' ? { projectName } : {}),
      ...(dueDate !== '' ? { dueDate } : {}),
      ...(dueTime !== '' ? { dueTime } : {}),
      ...(pinned ? { pinned: true } : {}),
      done,
      createdAt,
      updatedAt,
      ...(completedAt !== '' ? { completedAt } : {}),
    }
    out.push(item)
  }
  return out
}

/** 读取待办列表（文件尚未创建时返回空数组，不写入假样本） */
export function readHomeTodos(dataRoot: string): HomeTodoItem[] {
  const file = homeTodosFile(dataRoot)
  if (!existsSync(file)) return []
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as unknown
    return normalizeHomeTodoItems(parsed)
  } catch {
    return []
  }
}

/** 原子写入完整待办列表并返回规范化后的数组 */
export function writeHomeTodos(
  dataRoot: string,
  items: unknown,
  now = new Date().toISOString(),
): HomeTodoItem[] {
  const normalized = normalizeHomeTodoItems(items, now)
  const file = homeTodosFile(dataRoot)
  mkdirSync(dirname(file), { recursive: true })
  const payload: HomeTodosEnvelope = {
    schema: HOME_TODOS_SCHEMA,
    updatedAt: now,
    items: normalized,
  }
  writeFileAtomic(file, JSON.stringify(payload, null, 2) + '\n', 'utf8')
  return normalized
}

export interface AddHomeTodoInput {
  text: string
  projectDir?: string
  projectName?: string
  dueDate?: string
  dueTime?: string
  pinned?: boolean
}

export function addHomeTodo(
  dataRoot: string,
  input: AddHomeTodoInput,
  now = new Date().toISOString(),
): { item: HomeTodoItem; items: HomeTodoItem[] } {
  const text = cleanTodoText(input.text)
  if (text === '') throw new Error('待办内容不能为空')
  const cur = readHomeTodos(dataRoot)
  if (cur.length >= MAX_HOME_TODOS) {
    throw new Error(`待办事项数量已达上限（${MAX_HOME_TODOS} 条），请先清理已完成项`)
  }
  const projectDir = cleanOptionalStr(input.projectDir, 520)
  const projectName = cleanOptionalStr(input.projectName, 160)
  const rawDate = cleanOptionalStr(input.dueDate, 16)
  if (rawDate !== '' && !isValidTodoDate(rawDate)) {
    throw new Error('截止日期格式非法（需为 YYYY-MM-DD）')
  }
  const rawTime = cleanOptionalStr(input.dueTime, 16)
  if (rawTime !== '' && !isValidTodoTime(rawTime)) {
    throw new Error('提醒时刻格式非法（需为 HH:MM）')
  }
  const effDate = rawDate !== '' ? rawDate : ''
  const effTime = effDate !== '' && rawTime !== '' ? rawTime : ''
  let id = newTodoId()
  const existingIds = new Set(cur.map((x) => x.id))
  while (existingIds.has(id)) id = newTodoId()

  const item: HomeTodoItem = {
    id,
    text,
    ...(projectDir !== '' ? { projectDir } : {}),
    ...(projectName !== '' ? { projectName } : {}),
    ...(effDate !== '' ? { dueDate: effDate } : {}),
    ...(effTime !== '' ? { dueTime: effTime } : {}),
    ...(input.pinned === true ? { pinned: true } : {}),
    done: false,
    createdAt: now,
    updatedAt: now,
  }
  const items = writeHomeTodos(dataRoot, [item, ...cur], now)
  return { item, items }
}

export interface UpdateHomeTodoPatch {
  text?: string
  projectDir?: string
  projectName?: string
  dueDate?: string
  dueTime?: string
  pinned?: boolean
  done?: boolean
}

export function updateHomeTodo(
  dataRoot: string,
  idRaw: string,
  patch: UpdateHomeTodoPatch,
  now = new Date().toISOString(),
): { item: HomeTodoItem; items: HomeTodoItem[] } {
  const id = cleanOptionalStr(idRaw, 64)
  if (id === '') throw new Error('缺少待办 ID')
  const cur = readHomeTodos(dataRoot)
  const idx = cur.findIndex((x) => x.id === id)
  if (idx < 0) throw new Error('未找到对应的待办事项')
  const prev = cur[idx]

  let nextText = prev.text
  if (patch.text !== undefined) {
    nextText = cleanTodoText(patch.text)
    if (nextText === '') throw new Error('待办内容不能为空')
  }

  const nextProjectDir = patch.projectDir !== undefined ? cleanOptionalStr(patch.projectDir, 520) : (prev.projectDir ?? '')
  const nextProjectName = patch.projectName !== undefined
    ? cleanOptionalStr(patch.projectName, 160)
    : (nextProjectDir === '' ? '' : (prev.projectName ?? ''))

  let nextDueDate = prev.dueDate ?? ''
  if (patch.dueDate !== undefined) {
    const d = cleanOptionalStr(patch.dueDate, 16)
    if (d !== '' && !isValidTodoDate(d)) throw new Error('截止日期格式非法（需为 YYYY-MM-DD）')
    nextDueDate = d
  }

  let nextDueTime = prev.dueTime ?? ''
  if (patch.dueTime !== undefined) {
    const t = cleanOptionalStr(patch.dueTime, 16)
    if (t !== '' && !isValidTodoTime(t)) throw new Error('提醒时刻格式非法（需为 HH:MM）')
    nextDueTime = t
  }
  if (nextDueDate === '') nextDueTime = ''

  const nextDone = patch.done !== undefined ? Boolean(patch.done) : prev.done
  const nextPinned = nextDone
    ? false
    : (patch.pinned !== undefined ? Boolean(patch.pinned) : Boolean(prev.pinned))
  const nextCompletedAt = nextDone
    ? (prev.done && prev.completedAt ? prev.completedAt : now)
    : ''

  const updated: HomeTodoItem = {
    id: prev.id,
    text: nextText,
    ...(nextProjectDir !== '' ? { projectDir: nextProjectDir } : {}),
    ...(nextProjectName !== '' ? { projectName: nextProjectName } : {}),
    ...(nextDueDate !== '' ? { dueDate: nextDueDate } : {}),
    ...(nextDueTime !== '' ? { dueTime: nextDueTime } : {}),
    ...(nextPinned ? { pinned: true } : {}),
    done: nextDone,
    createdAt: prev.createdAt,
    updatedAt: now,
    ...(nextCompletedAt !== '' ? { completedAt: nextCompletedAt } : {}),
  }

  const nextList = [...cur]
  nextList[idx] = updated
  const items = writeHomeTodos(dataRoot, nextList, now)
  return { item: updated, items }
}

export function deleteHomeTodo(
  dataRoot: string,
  idRaw: string,
  now = new Date().toISOString(),
): { removed: boolean; items: HomeTodoItem[] } {
  const id = cleanOptionalStr(idRaw, 64)
  if (id === '') throw new Error('缺少待办 ID')
  const cur = readHomeTodos(dataRoot)
  const filtered = cur.filter((x) => x.id !== id)
  if (filtered.length === cur.length) {
    return { removed: false, items: cur }
  }
  const items = writeHomeTodos(dataRoot, filtered, now)
  return { removed: true, items }
}

export function clearDoneHomeTodos(
  dataRoot: string,
  now = new Date().toISOString(),
): { cleared: number; items: HomeTodoItem[] } {
  const cur = readHomeTodos(dataRoot)
  const active = cur.filter((x) => !x.done)
  const cleared = cur.length - active.length
  if (cleared === 0) return { cleared: 0, items: cur }
  const items = writeHomeTodos(dataRoot, active, now)
  return { cleared, items }
}
