/**
 * 后端 `/im/messages` 历史快照 `uiActions[].project` 跨设备（Windows ↔ POSIX/DSHM）路径归一化助手（adapter 层）。
 */
import { existsSync, readdirSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import type { ChatUiAction } from '../session-diag.js'
import { readProjects } from './dialogs.js'

export interface NormalizeCrossDeviceUiActionsOpts {
  scopeProject: string
  isHome: boolean
  stateDir?: string
  dataRoot?: string
  /** 可选复用项目列表读取器，避免单次 /im/messages 内重复读磁盘 */
  getProjects?: () => Array<{ path: string; name: string; at: string }>
}

function normSlash(raw: string): string {
  const s = raw.trim().replace(/\\/g, '/')
  if (s === '' || s === '/') return s
  if (/^[A-Za-z]:\/+$/.test(s)) return s.slice(0, 3)
  return s.replace(/\/+$/, '')
}

function extractProjectsSlug(raw: string): string {
  const norm = normSlash(raw)
  if (norm === '') return ''
  const marker = '/projects/'
  const idx = norm.toLowerCase().lastIndexOf(marker)
  if (idx < 0) return ''
  const rest = norm.slice(idx + marker.length)
  return (rest.split('/')[0] ?? '').trim()
}

function folderBaseOf(raw: string): string {
  const norm = normSlash(raw)
  if (norm === '' || norm === '/' || /^[A-Za-z]:\/$/.test(norm)) return ''
  return (norm.split('/').pop() ?? '').trim()
}

function stripDatePrefix(base: string): string {
  const stripped = base.replace(/^\d{4}-\d{2}-\d{2}_/, '')
  return stripped === '' ? base : stripped
}

function isForeignHostPath(raw: string): boolean {
  const s = raw.trim()
  if (s === '') return false
  if (process.platform === 'win32') {
    return s.startsWith('/') && !s.startsWith('//')
  }
  return /^[A-Za-z]:([\\/]|$)/.test(s) || s.startsWith('\\\\')
}

function isLocalExistingDir(raw: string): boolean {
  if (isForeignHostPath(raw)) return false
  if (!isAbsolute(raw)) return false
  try {
    return existsSync(raw)
  } catch {
    return false
  }
}

function hasBoardJson(dir: string): boolean {
  try {
    return existsSync(join(dir, '.plan-board', 'plan.board.json'))
  } catch {
    return false
  }
}

function findProjectUnderDataRoot(dataRoot: string, slug: string, rawBase: string): string {
  const cleanRoot = dataRoot.trim()
  if (cleanRoot === '') return ''
  const projectsRoot = join(cleanRoot, 'projects')
  const key = slug || rawBase
  if (key === '') return ''
  const direct = join(projectsRoot, key)
  if (hasBoardJson(direct)) return direct
  try {
    if (!existsSync(projectsRoot)) return ''
    const keyLower = key.toLowerCase()
    const hits: string[] = []
    for (const ent of readdirSync(projectsRoot, { withFileTypes: true })) {
      if (!ent.isDirectory()) continue
      if (ent.name.toLowerCase() !== keyLower) continue
      const cand = join(projectsRoot, ent.name)
      if (hasBoardJson(cand)) hits.push(cand)
    }
    if (hits.length === 1) return hits[0]
  } catch { /* ignore */ }
  return ''
}

function findUniqueProjectInRegistry(
  projects: ReadonlyArray<{ path: string; name: string }>,
  slug: string,
  rawBase: string,
  rawDisplayBase: string,
  hintName: string,
): string {
  const existing = projects.filter((p) => p.path !== '' && isLocalExistingDir(p.path))
  if (existing.length === 0) return ''

  const uniquePick = (pred: (p: { path: string; name: string }) => boolean): string => {
    const out: string[] = []
    for (const p of existing) {
      if (!pred(p)) continue
      const norm = normSlash(p.path).toLowerCase()
      if (!out.some((x) => normSlash(x).toLowerCase() === norm)) out.push(p.path)
    }
    return out.length === 1 ? out[0] : ''
  }

  if (slug !== '') {
    const slugLower = slug.toLowerCase()
    const hit = uniquePick((p) => {
      const pSlug = extractProjectsSlug(p.path).toLowerCase()
      const pBase = folderBaseOf(p.path).toLowerCase()
      return pSlug === slugLower || pBase === slugLower
    })
    if (hit !== '') return hit
  }

  if (rawBase !== '') {
    const baseLower = rawBase.toLowerCase()
    const hit = uniquePick((p) => folderBaseOf(p.path).toLowerCase() === baseLower)
    if (hit !== '') return hit
  }

  if (rawDisplayBase !== '') {
    const dispLower = rawDisplayBase.toLowerCase()
    const hit = uniquePick((p) => stripDatePrefix(folderBaseOf(p.path)).toLowerCase() === dispLower)
    if (hit !== '') return hit
  }

  const hint = hintName.trim()
  if (hint !== '') {
    const hit = uniquePick((p) => p.name.trim() === hint)
    if (hit !== '') return hit
  }

  return ''
}

function resolveActionProjectOnHost(
  rawProject: string,
  hintName: string,
  opts: NormalizeCrossDeviceUiActionsOpts,
  getProjects: () => Array<{ path: string; name: string; at: string }>,
): string {
  const raw = rawProject.trim()
  if (raw === '' || isLocalExistingDir(raw)) return rawProject

  const slug = extractProjectsSlug(raw)
  const rawBase = folderBaseOf(raw)
  const rawDisplayBase = stripDatePrefix(rawBase)

  // 1. 项目域会话：与当前 scopeProject 同目录锚点直接改写为本机 scopeProject
  if (!opts.isHome && opts.scopeProject !== '') {
    const scopeSlug = extractProjectsSlug(opts.scopeProject).toLowerCase()
    const scopeBase = folderBaseOf(opts.scopeProject).toLowerCase()
    const scopeDisp = stripDatePrefix(scopeBase).toLowerCase()
    const slugLower = slug.toLowerCase()
    const baseLower = rawBase.toLowerCase()
    const dispLower = rawDisplayBase.toLowerCase()
    const matchedScope = (slugLower !== '' && (slugLower === scopeBase || (scopeSlug !== '' && slugLower === scopeSlug)))
      || (baseLower !== '' && scopeBase !== '' && baseLower === scopeBase)
      || (dispLower !== '' && scopeDisp !== '' && dispLower === scopeDisp)
    if (matchedScope) return opts.scopeProject
  }

  // 2. 跨项目 / 首页全局会话：优先检查 <dataRoot>/projects/<slug>
  if (typeof opts.dataRoot === 'string' && opts.dataRoot.trim() !== '') {
    const hit = findProjectUnderDataRoot(opts.dataRoot, slug, rawBase)
    if (hit !== '') return hit
  }

  // 3. 回退匹配 stateDir 中的已登记本机项目（唯一同名命中）
  const registered = getProjects()
  if (registered.length > 0) {
    const hit = findUniqueProjectInRegistry(registered, slug, rawBase, rawDisplayBase, hintName)
    if (hit !== '') return hit
  }

  return rawProject
}

function normalizeSingleAction(
  act: ChatUiAction,
  opts: NormalizeCrossDeviceUiActionsOpts,
  getProjects: () => Array<{ path: string; name: string; at: string }>,
): ChatUiAction {
  let nextAct = act
  if (typeof act.project === 'string' && act.project.trim() !== '') {
    const mapped = resolveActionProjectOnHost(act.project, String(act.name ?? ''), opts, getProjects)
    if (mapped !== act.project) {
      nextAct = { ...nextAct, project: mapped }
    }
  }
  if (act.followUiAction != null) {
    const nextFollow = normalizeSingleAction(act.followUiAction, opts, getProjects)
    if (nextFollow !== act.followUiAction) {
      nextAct = { ...nextAct, followUiAction: nextFollow }
    }
  }
  return nextAct
}

/**
 * 归一化消息 `uiActions` 中携带的跨设备项目路径：
 * 无变更时返回 `undefined`（零拷贝），有改写时返回新数组。
 */
export function normalizeCrossDeviceUiActions(
  actions: readonly ChatUiAction[] | undefined,
  opts: NormalizeCrossDeviceUiActionsOpts,
): ChatUiAction[] | undefined {
  if (!Array.isArray(actions) || actions.length === 0) return undefined
  let cachedProjects: Array<{ path: string; name: string; at: string }> | null = null
  const getProjects = (): Array<{ path: string; name: string; at: string }> => {
    if (opts.getProjects != null) return opts.getProjects()
    if (cachedProjects != null) return cachedProjects
    const sd = typeof opts.stateDir === 'string' ? opts.stateDir.trim() : ''
    cachedProjects = sd !== '' ? readProjects(sd) : []
    return cachedProjects
  }
  let changed = false
  const out = actions.map((act) => {
    const next = normalizeSingleAction(act, opts, getProjects)
    if (next !== act) changed = true
    return next
  })
  return changed ? out : undefined
}
