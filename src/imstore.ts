/**
 * 日常会话（kind: 'idea'）清单持久化（project 层）。
 *
 * 落盘路径：
 *  - 项目级：`<project>/.plan-board/im-threads.json`
 *  - 全局级（`__home__`）：`<stateDir>/home-im-threads.json`
 * 设计原则：
 *  - 文件不存在时不主动写盘，均返回 `[]`（不再强行注入占位 `home:assistant`）；
 *  - 向后兼容既有项目中的 `idea:project-overview` 与历史 `home:assistant`：从未发过消息的静默过滤，已有真实对话的保留为普通平级条目（`pinned: false`）；
 *  - 用户可自由新建（首页 `home:*` / 项目内 `idea:*`）、重命名、删除任意日常会话，支持主题自动总结与手动改名锁定。
 */
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { writeFileAtomic } from './fsretry.js'
import { parseModelField, parseReasoningEffort, type ReasoningEffort } from './schema.js'

export const HOME_IM_SCOPE = '__home__'
export const HOME_ASSISTANT_THREAD_ID = 'home:assistant'
export const HOME_ASSISTANT_THREAD_TITLE = '工作台助手'
export const DEFAULT_IDEA_THREAD_ID = 'idea:project-overview'
export const DEFAULT_IDEA_THREAD_TITLE = '项目整体思路'
export const DEFAULT_NEW_IDEA_TITLE = '新日常会话'
export const DEFAULT_NEW_HOME_IDEA_TITLE = '新日常会话'

/** 判断 threadId 是否属于全局工作台助手域（历史 `home:assistant` 或首页新建 `home:*`） */
export function isGlobalImThreadId(threadId: string): boolean {
  const id = String(threadId ?? '').trim()
  return id === HOME_ASSISTANT_THREAD_ID || id.startsWith('home:')
}

/** 判断 threadId 是否属于日常会话（全局 `home:*` 或项目内 `idea:*`） */
export function isIdeaOrHomeThreadId(threadId: string): boolean {
  const id = String(threadId ?? '').trim()
  return id.startsWith('idea:') || id.startsWith('home:')
}

export interface ImIdeaThread {
  id: string
  kind: 'idea'
  title: string
  sessionId: string
  pinned: boolean
  createdAt: string
  updatedAt: string
  lastPreview: string
  model: string | null
  llmProvider: string | null
  reasoningEffort: ReasoningEffort | null
  /** 未显式传标题新建时为 true，允许首条消息触发主题自动总结 */
  titleAuto?: boolean
  /** 用户手动重命名后置为 true，禁止后续自动覆盖 */
  titleLocked?: boolean
}

export interface ImThreadsStoreFile {
  version: 1
  threads: ImIdeaThread[]
}

export const imThreadsFile = (project: string): string => join(project, '.plan-board', 'im-threads.json')
export const homeImThreadsFile = (stateDir: string): string => join(stateDir, 'home-im-threads.json')

function resolveThreadsFile(project: string, filePath?: string): string {
  const custom = typeof filePath === 'string' ? filePath.trim() : ''
  return custom !== '' ? custom : imThreadsFile(project)
}

const AUTO_PLACEHOLDER_TITLE_RE = /^(?:新日常会话|新项目会话|新工作台对话|新内容整理|(?:日常会话|项目会话|工作台助手|内容整理|思路讨论)(?:\s+\d+)?)$/

/** 判断一条日常会话是否处于允许自动总结主题的状态 */
export function isIdeaTitleAutoCandidate(
  thread: Pick<ImIdeaThread, 'title' | 'titleAuto' | 'titleLocked'> & { id?: string; sessionId?: string },
): boolean {
  if (thread.id === HOME_ASSISTANT_THREAD_ID) return false
  if (typeof thread.sessionId === 'string' && thread.sessionId.trim() !== '') return false
  if (thread.titleLocked === true) return false
  if (thread.titleAuto === true) return true
  return AUTO_PLACEHOLDER_TITLE_RE.test(String(thread.title ?? '').trim())
}

function normalizeThread(raw: unknown): ImIdeaThread | null {
  if (raw == null || typeof raw !== 'object') return null
  const o = raw as Record<string, unknown>
  const id = typeof o.id === 'string' ? o.id.trim() : ''
  if (id === '') return null
  const isLegacyDefault = id === DEFAULT_IDEA_THREAD_ID
  const isHomeAssistant = id === HOME_ASSISTANT_THREAD_ID
  const title = typeof o.title === 'string' && o.title.trim() !== ''
    ? o.title.trim().slice(0, 120)
    : (isHomeAssistant ? HOME_ASSISTANT_THREAD_TITLE : (isLegacyDefault ? DEFAULT_IDEA_THREAD_TITLE : DEFAULT_NEW_IDEA_TITLE))
  const sessionId = typeof o.sessionId === 'string' ? o.sessionId.trim() : ''
  const lastPreview = typeof o.lastPreview === 'string' ? o.lastPreview.slice(0, 300) : ''
  return {
    id,
    kind: 'idea',
    title,
    sessionId,
    // 既有 legacy 默认项（idea:project-overview 与历史 home:assistant）降级为普通平级条目，允许重命名与删除
    pinned: (isLegacyDefault || isHomeAssistant) ? false : o.pinned === true,
    createdAt: typeof o.createdAt === 'string' ? o.createdAt : '',
    updatedAt: typeof o.updatedAt === 'string' ? o.updatedAt : '',
    lastPreview,
    model: parseModelField(o.model),
    llmProvider: parseModelField(o.llmProvider),
    reasoningEffort: parseReasoningEffort(o.reasoningEffort),
    ...(typeof o.titleAuto === 'boolean' ? { titleAuto: o.titleAuto } : {}),
    ...(typeof o.titleLocked === 'boolean' ? { titleLocked: o.titleLocked } : {}),
  }
}

/** 读取「日常会话」列表；文件不存在时不写盘，直接返回 `[]` */
export function readIdeaThreads(project: string, filePath?: string): ImIdeaThread[] {
  const file = resolveThreadsFile(project, filePath)
  if (!existsSync(file)) return []
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as { threads?: unknown }
    const arr = Array.isArray(raw?.threads) ? raw.threads : []
    const seen = new Set<string>()
    const out: ImIdeaThread[] = []
    for (const item of arr) {
      const t = normalizeThread(item)
      if (t == null || seen.has(t.id)) continue
      // 向后兼容：旧默认「项目整体思路」与历史「工作台助手」从未发过消息时静默过滤；已有真实对话则保留为普通平级条目（pinned: false）
      if (
        (t.id === DEFAULT_IDEA_THREAD_ID || t.id === HOME_ASSISTANT_THREAD_ID)
        && t.sessionId === ''
        && t.lastPreview === ''
      ) continue
      seen.add(t.id)
      out.push(t)
    }
    return out
  } catch {
    return []
  }
}

/** 原子写入会话清单文件（项目级 `.plan-board/im-threads.json` 或首页 `<stateDir>/home-im-threads.json`） */
export function writeIdeaThreads(project: string, threads: ImIdeaThread[], filePath?: string): void {
  const file = resolveThreadsFile(project, filePath)
  mkdirSync(dirname(file), { recursive: true })
  const payload: ImThreadsStoreFile = { version: 1, threads }
  writeFileAtomic(file, JSON.stringify(payload, null, 2) + '\n', 'utf8')
}

export interface CreateIdeaThreadOpts {
  title?: string
  model?: string | null
  llmProvider?: string | null
  reasoningEffort?: ReasoningEffort | null
}

/** 新建一条日常会话（首页 `home:*` / 项目内 `idea:*`）并原子持久化 */
export function createIdeaThread(project: string, opts: CreateIdeaThreadOpts = {}, filePath?: string): ImIdeaThread {
  const now = new Date().toISOString()
  const isHome = project === HOME_IM_SCOPE
  const list = readIdeaThreads(project, filePath)
  const rawTitle = typeof opts.title === 'string' ? opts.title.trim().slice(0, 120) : ''
  const hasExplicitTitle = rawTitle !== ''
  const fallbackTitle = isHome ? DEFAULT_NEW_HOME_IDEA_TITLE : DEFAULT_NEW_IDEA_TITLE
  const title = hasExplicitTitle ? rawTitle : fallbackTitle
  const idPrefix = isHome ? 'home:' : 'idea:'
  const thread: ImIdeaThread = {
    id: idPrefix + Date.now().toString(36) + '-' + randomBytes(3).toString('hex'),
    kind: 'idea',
    title,
    sessionId: '',
    pinned: false,
    createdAt: now,
    updatedAt: now,
    lastPreview: '',
    model: parseModelField(opts.model),
    llmProvider: parseModelField(opts.llmProvider),
    reasoningEffort: parseReasoningEffort(opts.reasoningEffort),
    ...(hasExplicitTitle ? { titleAuto: false } : { titleAuto: true }),
  }
  const next = [thread, ...list]
  writeIdeaThreads(project, next, filePath)
  return thread
}

export type IdeaThreadPatch = Partial<Pick<
  ImIdeaThread,
  'title' | 'sessionId' | 'updatedAt' | 'lastPreview' | 'model' | 'llmProvider' | 'reasoningEffort' | 'titleAuto' | 'titleLocked'
>>

/** 更新指定日常会话条目并持久化 */
export function updateIdeaThread(
  project: string,
  id: string,
  patch: IdeaThreadPatch,
  filePath?: string,
): ImIdeaThread | null {
  const list = readIdeaThreads(project, filePath)
  const idx = list.findIndex((t) => t.id === id)
  if (idx < 0) return null
  const cur = list[idx]
  const now = new Date().toISOString()
  const updated: ImIdeaThread = {
    ...cur,
    ...(patch.title !== undefined && patch.title.trim() !== '' ? { title: patch.title.trim().slice(0, 120) } : {}),
    ...(patch.sessionId !== undefined ? { sessionId: String(patch.sessionId).trim() } : {}),
    ...(patch.lastPreview !== undefined ? { lastPreview: String(patch.lastPreview).slice(0, 300) } : {}),
    ...(patch.model !== undefined ? { model: parseModelField(patch.model) } : {}),
    ...(patch.llmProvider !== undefined ? { llmProvider: parseModelField(patch.llmProvider) } : {}),
    ...(patch.reasoningEffort !== undefined ? { reasoningEffort: parseReasoningEffort(patch.reasoningEffort) } : {}),
    ...(patch.titleAuto !== undefined ? { titleAuto: patch.titleAuto } : {}),
    ...(patch.titleLocked !== undefined ? { titleLocked: patch.titleLocked } : {}),
    pinned: cur.pinned,
    createdAt: cur.createdAt !== '' ? cur.createdAt : now,
    updatedAt: patch.updatedAt ?? now,
  }
  list[idx] = updated
  writeIdeaThreads(project, list, filePath)
  return updated
}

/** 重命名日常会话条目（自动锁定标题，防止后续自动总结覆盖） */
export function renameIdeaThread(project: string, id: string, title: string, filePath?: string): ImIdeaThread | null {
  const clean = String(title ?? '').trim().slice(0, 120)
  if (clean === '') return null
  return updateIdeaThread(project, id, { title: clean, titleLocked: true, titleAuto: false }, filePath)
}

/** 删除日常会话条目（所有日常会话含历史 `home:assistant` 均可正常删除） */
export function deleteIdeaThread(
  project: string,
  id: string,
  filePath?: string,
): { ok: true } | { ok: false; code: 'NOT_FOUND' | 'FORBIDDEN'; error: string } {
  const list = readIdeaThreads(project, filePath)
  const hit = list.find((t) => t.id === id)
  if (hit == null) return { ok: false, code: 'NOT_FOUND', error: '日常会话不存在：' + id }
  const next = list.filter((t) => t.id !== id)
  writeIdeaThreads(project, next, filePath)
  return { ok: true }
}
