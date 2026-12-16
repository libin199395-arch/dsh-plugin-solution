/**
 * 子代理「取材范围」闸门（V1.0）：范围由 `scope.ts` 唯一计算，这里只做判定。
 *
 * 为什么拆开：范围同时被"闸门"和"派工包段 3"消费；两边各写一份是漂移的根源
 * （2026-11-22 的包里写 5 类、闸门放 8 类就是这么来的）。现在：
 *   - `scopeOf()` 算 allow（读/写）与必读顺序；
 *   - 本文件把 allow 拍平成判定 + 拒绝文案；
 *   - `packet.ts` 用同一份 must 渲染段 3。
 *
 * 边界（2026-11-23 定）：
 *  - 拦 `read/read_image/glob/grep/list/write/edit`、`skill` 工具、`pwsh` 命令里的越界路径；
 *  - 脚本里 `open()` 仍拦不住——这是应用层闸门，不是 OS 沙箱（审计兜底在 driver）。
 *
 * 纯逻辑 + 一张进程内 Map：不落盘、不碰网络，测试可离线跑。
 */
import { isAbsolute, posix as pathPosix, resolve, win32 as pathWin32 } from 'node:path'

import { outputAbs, projectKey } from './artifact.js'
import { canRead, canWrite, scopeOf, type ScopeSpec } from './scope.js'
import type { Unit } from './schema.js'

/** 单会话写后即时自检提示上限（防止模型反复修稿陷入死循环） */
export const MAX_DRAFT_LINT_HINTS = 2

export interface ReadScope {
  /** 对话/项目目录（绝对） */
  project: string
  /** 节点的 id（拒绝理由里给人看） */
  unitId: string
  /** 唯一范围 */
  spec: ScopeSpec
  /** 本节主产物与附属 .md 目标绝对路径（供 tools/post-execute 写后即时自检匹配） */
  targetMdPaths?: string[]
  /** 本会话已下发的写后自检提示次数（上限 MAX_DRAFT_LINT_HINTS） */
  draftLintHints?: number
}

/** childId → 范围；没登记 = 不拦（主代理等） */
const scopes = new Map<string, ReadScope>()

export function setReadScope(childId: string, scope: ReadScope): void {
  if (childId === '') return
  scopes.set(childId, scope)
}

export function clearReadScope(childId: string): void {
  if (childId === '') return
  scopes.delete(childId)
}

export function readScopeOf(childId: string | undefined | null): ReadScope | null {
  const id = String(childId ?? '').trim()
  return id === '' ? null : (scopes.get(id) ?? null)
}

/** 判 `absPath` 是否属于当前写手会话登记的主/附属 `.md` 目标文件 */
export function isScopeTargetMdPath(scope: ReadScope, absPath: string): boolean {
  const clean = String(absPath ?? '').trim()
  if (clean === '' || !/\.md$/i.test(clean)) return false
  const targets = scope.targetMdPaths ?? []
  if (targets.length === 0) return false
  const key = projectKey(clean)
  return targets.some((t) => projectKey(t) === key)
}

/** 消耗一次写后即时自检提示额度；达到单会话上限返回 false，防止死循环 */
export function tryConsumeDraftLintHint(childId: string, maxHints = MAX_DRAFT_LINT_HINTS): boolean {
  const id = String(childId ?? '').trim()
  if (id === '') return false
  const scope = scopes.get(id)
  if (scope == null) return false
  const used = scope.draftLintHints ?? 0
  if (used >= maxHints) return false
  scope.draftLintHints = used + 1
  return true
}

/** 允许读的绝对路径（兼容旧调用/测试） */
export function readAllowed(scope: ReadScope, abs: string): boolean {
  return canRead(scope.spec, abs)
}

export interface BuildScopeInput {
  project: string
  unit: Pick<Unit, 'id' | 'output' | 'figures' | 'products' | 'deps' | 'skills' | 'lastReject'>
  nodes: ReadonlyArray<Pick<Unit, 'id' | 'output' | 'type' | 'form'>>
  /** 本节材料（绝对路径，已解析） */
  materials?: readonly string[]
  /** true = 打回重做（上一版进必读；审稿等不需要） */
  redo?: boolean
  /** false = 不给上游（审稿只读产物 + 材料） */
  includeUpstreams?: boolean
  /** F-13：true = 只读模式（审稿子代理：清空写范围与技能，禁写与 shell） */
  readOnly?: boolean
}

export function buildReadScope(input: BuildScopeInput): ReadScope {
  const mdSet = new Map<string, string>()
  const addMd = (rel: string | undefined): void => {
    const r = String(rel ?? '').trim()
    if (r === '' || !/\.md$/i.test(r)) return
    const abs = outputAbs(input.project, r)
    if (abs !== '') mdSet.set(projectKey(abs), abs)
  }
  addMd(input.unit.output)
  for (const p of input.unit.products ?? []) addMd(p)
  return {
    project: input.project,
    unitId: String(input.unit.id),
    spec: scopeOf({
      project: input.project,
      unit: input.unit,
      nodes: input.nodes,
      materials: input.materials,
      redo: input.redo,
      includeUpstreams: input.includeUpstreams,
      readOnly: input.readOnly,
    }),
    targetMdPaths: [...mdSet.values()],
    draftLintHints: 0,
  }
}

/* ---------------- 工具入参判定 ---------------- */

/** 读类工具（read_image 也要拦） */
const READ_TOOLS: ReadonlySet<string> = new Set(['read', 'read_image', 'glob', 'grep', 'list', 'ls'])
/** 写类工具 */
const WRITE_TOOLS: ReadonlySet<string> = new Set(['write', 'edit'])
/** shell 类：只做路径预检，不做沙箱 */
const SHELL_TOOLS: ReadonlySet<string> = new Set(['pwsh', 'bash', 'shell'])
/** 跨项目工作台聊天工具（共 16 个）：仅面向「项目会话 / 工作台助手」与普通聊天，禁止在飞写手/审稿受控子代理调用 */
const SOLUTION_CHAT_TOOLS: ReadonlySet<string> = new Set([
  'solution_list_projects',
  'solution_project_snapshot',
  'solution_read_unit',
  'solution_edit_unit',
  'solution_edit_xlsx',
  'solution_edit_svg',
  'solution_read_skill',
  'solution_personal_notes',
  'solution_add_unit_note',
  'solution_check_table_formulas',
  'solution_library_query',
  'solution_create_project',
  'solution_project_action',
  'solution_library_action',
  'solution_read_attachment',
  'solution_import_project',
])

function pickPath(args: Record<string, unknown>): string {
  for (const k of ['file_path', 'path']) {
    const v = args[k]
    if (typeof v === 'string' && v.trim() !== '') return v.trim()
  }
  return ''
}

/** 命令串里的绝对路径 + `..` 越界片段（只做"挡随手"级别的预检） */
export function shellPathsOf(command: string, cwd: string): string[] {
  const out: string[] = []
  const add = (p: string): void => {
    const clean = p.trim().replace(/[),.;"'`]+$/, '')
    if (clean === '') return
    out.push(isAbsolute(clean) ? clean : resolve(cwd, clean))
  }
  // 优先抽取引号包裹的 Windows 绝对路径（兼容含空格目录如 "C:\Program Files\...\python.exe"），并禁止跨越第二个盘符冒号
  const rest = command.replace(
    /(?:"([A-Za-z]:[\\/][^"'`|&;<>:]+)"|'([A-Za-z]:[\\/][^"'`|&;<>:]+)')/g,
    (_m, dq: string | undefined, sq: string | undefined) => {
      add(dq ?? sq ?? '')
      return ' '
    },
  )
  for (const m of rest.matchAll(/[A-Za-z]:[\\/][^\s"'`|&;<>)]*/g)) add(m[0])
  for (const m of rest.matchAll(/(?:^|[\s"'=(])(\.\.[\\/][^\s"'`|&;<>)]*)/g)) add(m[1])
  return [...new Set(out)]
}

/** Windows 受信任运行时/系统可执行扩展名 */
const WIN_EXEC_EXT_RE = /\.(?:exe|cmd|bat)$/i
/** Unix 常见 bin 可执行文件名（不含文档/数据扩展名，允许版本号后缀如 python3.11） */
const UNIX_BIN_NAME_RE = /^[A-Za-z0-9_+-]+(?:\.\d+)*$/
/** 非 bin 子目录下允许的 Unix 解释器文件名 */
const UNIX_RUNTIME_INTERPRETER_RE = /^(?:python(?:\d+(?:\.\d+)*)?|pypy\d*|pip(?:\d+(?:\.\d+)*)?|node|npm|npx|uv|deno|bun)$/

/**
 * 判 `absPath` 是否为受信任的宿主运行时解释器或系统标准命令行可执行文件。
 *
 * 仅用于 `SHELL_TOOLS`（`pwsh`/`bash`/`shell`）路径预检豁免，不影响 `READ_TOOLS`/`WRITE_TOOLS`：
 * - 放行 `<dshHome>/dsh-runtimes/` 下及 Windows（`Windows/System32`、`Program Files`、`Program Files (x86)`）
 *   / Unix（`/usr/bin/`、`/usr/local/bin/`、`/bin/`）标准程序目录内的可执行文件；
 * - 严禁放行 `.plan-board/`、普通数据/文档文件或非可执行文件路径。
 */
export function isTrustedRuntimeExecutable(absPath: string): boolean {
  const raw = String(absPath ?? '').trim()
  if (raw === '') return false

  if (/^[A-Za-z]:[\\/]/.test(raw)) {
    const norm = pathWin32.normalize(raw).replace(/\\/g, '/')
    if (norm.endsWith('/') || /(?:^|\/)\.plan-board(?:\/|$)/i.test(norm)) return false
    const idx = norm.lastIndexOf('/')
    if (idx < 0) return false
    const dir = norm.slice(0, idx + 1)
    const base = norm.slice(idx + 1)
    if (base === '' || base === '.' || base === '..') return false
    if (!WIN_EXEC_EXT_RE.test(base)) return false
    const isDshRuntime = /(?:^|\/)dsh-runtimes\//i.test(dir)
    const isWinSystemDir = /^[a-z]:\/(?:windows\/system32|program files(?: \(x86\))?)\//i.test(dir)
    return isDshRuntime || isWinSystemDir
  }

  if (raw.startsWith('/')) {
    const norm = pathPosix.normalize(raw)
    if (norm.endsWith('/') || /(?:^|\/)\.plan-board(?:\/|$)/i.test(norm)) return false
    const idx = norm.lastIndexOf('/')
    if (idx < 0) return false
    const dir = norm.slice(0, idx + 1)
    const base = norm.slice(idx + 1)
    if (base === '' || base === '.' || base === '..') return false
    const isUnixSystemBin = /^\/(?:usr\/local\/bin|usr\/bin|bin)\//.test(dir)
    if (isUnixSystemBin) {
      return UNIX_BIN_NAME_RE.test(base)
    }
    const isDshRuntime = /(?:^|\/)dsh-runtimes\//.test(dir)
    if (isDshRuntime) {
      if (WIN_EXEC_EXT_RE.test(base)) return true
      if (/\/bin\/$/.test(dir) && UNIX_BIN_NAME_RE.test(base)) return true
      return UNIX_RUNTIME_INTERPRETER_RE.test(base)
    }
    return false
  }

  return false
}

export interface DenialInput {
  name: string
  args: unknown
  /** 子代理的 cwd（缺省 = 项目目录） */
  cwd?: string
}

/**
 * 返回拒绝理由；`undefined` = 放行。
 *
 * 规则：
 *  1. `skill`：只允许 `spec.skills` 里的名字；
 *  2. 读工具：路径必须在 allow 里；`glob/grep/list` 不给 path 直接拒；
 *  3. 写工具：路径必须在 write allow 里；
 *  4. `pwsh`：命令里出现范围外路径就拒（脚本内部仍拦不住）。
 */
export function denialOf(scope: ReadScope, input: DenialInput): string | undefined {
  const name = String(input.name ?? '')
  const args = input.args != null && typeof input.args === 'object' && !Array.isArray(input.args)
    ? input.args as Record<string, unknown>
    : {}
  const cwd = String(input.cwd ?? '').trim() === '' ? scope.project : String(input.cwd)

  if (SOLUTION_CHAT_TOOLS.has(name)) {
    return '受控写手/审稿子代理禁止调用跨项目工作台聊天工具（' + name + '），请仅使用派工范围内的读写工具'
  }

  if (name === 'skill') {
    if (scope.spec.readOnly === true) return '只读审稿模式禁止调用技能'
    const skill = typeof args.name === 'string' ? args.name.trim() : ''
    if (skill === '') return undefined
    if (!scope.spec.skills.includes(skill)) {
      return '技能不在本节白名单：' + skill + '（本节只允许：' + (scope.spec.skills.join('、') || '（无）') + '）'
    }
    return undefined
  }

  if (READ_TOOLS.has(name)) {
    const raw = pickPath(args)
    if (raw === '') {
      if (name === 'read' || name === 'read_image') return undefined // 交给工具自己报"缺参数"
      return '「' + name + '」必须给 path（只许搜本节与上游范围内的目录）'
    }
    const abs = isAbsolute(raw) ? raw : resolve(cwd, raw)
    if (!canRead(scope.spec, abs)) return scope.spec.denyText + '：' + abs
    return undefined
  }

  if (WRITE_TOOLS.has(name)) {
    if (scope.spec.readOnly === true) return '只读审稿模式禁止写入（' + name + '）'
    const raw = pickPath(args)
    if (raw === '') return undefined
    const abs = isAbsolute(raw) ? raw : resolve(cwd, raw)
    if (!canWrite(scope.spec, abs)) {
      return '写范围外：本节只允许写项目目录内（且禁止写 .plan-board/、素材库/）：' + abs
    }
    return undefined
  }

  if (SHELL_TOOLS.has(name)) {
    if (scope.spec.readOnly === true) return '只读审稿模式禁止执行 shell 命令（' + name + '）'
    const command = typeof args.command === 'string' ? args.command : ''
    // 2026-11-26：技能引擎（Copy-Item / python）要写项目内目录或图 → 可读或可写任一放行
    for (const abs of shellPathsOf(command, cwd)) {
      if (isTrustedRuntimeExecutable(abs)) continue
      if (!canRead(scope.spec, abs) && !canWrite(scope.spec, abs)) {
        return scope.spec.denyText + '（命令里出现）：' + abs
      }
    }
  }
  return undefined
}

/* ---------------- Prompt 268：工作台助手（IM）轻量安全护栏 ---------------- */

export interface ImChatGuard {
  /** 已登记及当前会话的项目根目录（保护其下 .plan-board/、_源/、成果/） */
  protectedProjectRoots: string[]
  /** 全局工作台资产库受保护目录根（如 scenarios/、nodes/、covers/、formats/、deliverables/、ppt-themes/、im-history/） */
  protectedAssetRoots: string[]
  /** 会话默认工作目录（解析相对路径用） */
  sessionCwd?: string
  /** 当前 IM 会话归属作用域（项目根目录或 '__home__'） */
  scopeProject?: string
  /** 当前 IM 会话线程 ID（如 idea:xxx / home:xxx / unit:xxx） */
  threadId?: string
}

/** sessionId → IM 助手轻护栏；未登记 = 普通对话，完全不拦 */
const imChatGuards = new Map<string, ImChatGuard>()
/** sessionId → 单调递增的 IM 用户轮次号（每次进入新一轮用户对话时自增，用于禁止同轮自批） */
const imChatTurns: { [sessionId: string]: number | undefined } = Object.create(null)
/** (scopeProject, threadId) → 单调递增的 IM 线程轮次号（跨新建会话/sessionId 轮换仍可精准失效旧待确认令牌） */
const imThreadTurns: { [threadKey: string]: number | undefined } = Object.create(null)
/** (scopeProject, threadId) → 当前线程最新活跃 sessionId（会话轮换到新 sessionId 时立即失效旧会话残留令牌） */
const imThreadSessions: { [threadKey: string]: string | undefined } = Object.create(null)

function imThreadTurnKey(scopeProject: string | undefined | null, threadId: string | undefined | null): string {
  const p = String(scopeProject ?? '').trim()
  const t = String(threadId ?? '').trim()
  if (p === '' || t === '') return ''
  const normP = p === '__home__' ? '__home__' : projectKey(p).replace(/\\/g, '/').replace(/\/+$/, '')
  return normP + '\n' + t
}

export function setImChatGuard(sessionId: string, guard: ImChatGuard): void {
  const id = String(sessionId ?? '').trim()
  if (id === '') return
  imChatGuards.set(id, guard)
  imChatTurns[id] = (imChatTurns[id] ?? 0) + 1
  const tk = imThreadTurnKey(guard.scopeProject, guard.threadId)
  if (tk !== '') {
    imThreadTurns[tk] = (imThreadTurns[tk] ?? 0) + 1
    imThreadSessions[tk] = id
  }
}

export function clearImChatGuard(sessionId: string): void {
  const id = String(sessionId ?? '').trim()
  if (id === '') return
  imChatGuards.delete(id)
}

export function imChatGuardOf(sessionId: string | undefined | null): ImChatGuard | null {
  const id = String(sessionId ?? '').trim()
  return id === '' ? null : (imChatGuards.get(id) ?? null)
}

export function imChatTurnOf(sessionId: string | undefined | null): number {
  const id = String(sessionId ?? '').trim()
  return id === '' ? 0 : (imChatTurns[id] ?? 0)
}

export function imThreadTurnOf(scopeProject: string | undefined | null, threadId: string | undefined | null): number {
  const tk = imThreadTurnKey(scopeProject, threadId)
  return tk === '' ? 0 : (imThreadTurns[tk] ?? 0)
}

export function imThreadActiveSessionOf(scopeProject: string | undefined | null, threadId: string | undefined | null): string {
  const tk = imThreadTurnKey(scopeProject, threadId)
  return tk === '' ? '' : (imThreadSessions[tk] ?? '')
}

function isInsideProtectedDir(absPath: string, rootDir: string): boolean {
  const p = projectKey(absPath).replace(/\\/g, '/').replace(/\/+$/, '')
  const r = projectKey(rootDir).replace(/\\/g, '/').replace(/\/+$/, '')
  if (p === '' || r === '') return false
  return p === r || p.startsWith(r + '/')
}

type ProtectedHitKind = 'unit-md' | 'xlsx' | 'svg' | 'source-other' | 'board' | 'output' | 'asset'

function matchProtectedPath(guard: ImChatGuard, absPath: string): { kind: ProtectedHitKind; abs: string } | null {
  for (const rawProj of guard.protectedProjectRoots) {
    const proj = String(rawProj ?? '').trim()
    if (proj === '') continue
    if (isInsideProtectedDir(absPath, resolve(proj, '.plan-board'))) {
      return { kind: 'board', abs: absPath }
    }
    if (isInsideProtectedDir(absPath, resolve(proj, '_源'))) {
      if (/\.md$/i.test(absPath)) return { kind: 'unit-md', abs: absPath }
      if (/\.xlsx$/i.test(absPath)) return { kind: 'xlsx', abs: absPath }
      if (/\.svg$/i.test(absPath)) return { kind: 'svg', abs: absPath }
      return { kind: 'source-other', abs: absPath }
    }
    if (isInsideProtectedDir(absPath, resolve(proj, '成果'))) {
      return { kind: 'output', abs: absPath }
    }
  }
  for (const rawAsset of guard.protectedAssetRoots) {
    const asset = String(rawAsset ?? '').trim()
    if (asset === '') continue
    if (isInsideProtectedDir(absPath, asset)) {
      return { kind: 'asset', abs: absPath }
    }
  }
  return null
}

function formatImGuardDenial(hit: { kind: ProtectedHitKind; abs: string }): string {
  switch (hit.kind) {
    case 'unit-md':
      return '工作台安全护栏：禁止绕过工作台直接修改项目节点 Markdown 产物（' + hit.abs + '），请改用 solution_edit_unit（自动留存版本快照、重算表格公式并触发云同步）'
    case 'xlsx':
      return '工作台安全护栏：禁止绕过工作台直接修改项目 Excel 产物（' + hit.abs + '），请改用 solution_edit_xlsx（或通过工作台表格编辑接口操作）'
    case 'svg':
      return '工作台安全护栏：禁止绕过工作台直接修改项目 SVG 矢量图（' + hit.abs + '），请改用 solution_edit_svg（支持读取、局部 patch、整图创建/替换与版本归档）'
    case 'source-other':
      return '工作台安全护栏：禁止绕过工作台直接修改项目 _源/ 数据目录（' + hit.abs + '），请改用 solution_edit_unit / solution_edit_xlsx / solution_project_action 或由用户在工作台界面操作'
    case 'board':
      return '工作台安全护栏：禁止直接修改项目板与版本目录 .plan-board/（' + hit.abs + '），请改用 solution_project_action 或由用户在工作台界面操作'
    case 'output':
      return '工作台安全护栏：禁止直接修改合稿成品目录 成果/（' + hit.abs + '），请改用 solution_project_action 或由用户在工作台界面操作'
    case 'asset':
      return '工作台安全护栏：禁止直接修改全局工作台资产库（' + hit.abs + '），请改用 solution_library_action 或由用户在工作台界面操作'
  }
}

/** Shell 破坏性/写入/覆盖特征：仅在与受保护路径同时命中时拦截，纯只读命令放行 */
const IM_SHELL_WRITE_RE = new RegExp(
  [
    '\\b(?:Remove-Item|Move-Item|Rename-Item|Set-Content|Add-Content|Out-File|Copy-Item|Clear-Content|New-Item)\\b',
    '(?:^|[\\s;&|()])(?:rm|del|erase|rmdir|rd|mv|move|ren|rename|cp|copy|tee|touch|truncate)\\b',
    '\\bsed\\s+-i\\b',
    '\\bperl\\s+-[a-z]*i\\b',
    '\\b(?:python3?|py)\\b',
    '\\bnode\\s+(?:-e|--eval)\\b',
    '(?:^|[^-])(?:1|2|\\*)?>>?(?!&)',
  ].join('|'),
  'i',
)

/** 提取命令中的受检路径（复用 shellPathsOf，并补齐相对 .plan-board/_源/成果 片段与 POSIX 绝对路径） */
function imShellPathsOf(command: string, cwd: string): string[] {
  const out = shellPathsOf(command, cwd)
  const add = (p: string): void => {
    const clean = p.trim().replace(/[),.;"'`]+$/, '')
    if (clean === '') return
    out.push(isAbsolute(clean) ? clean : resolve(cwd, clean))
  }
  for (const m of command.matchAll(/(?:^|[\s"'=(>])((?:\.[\\/])?(?:\.plan-board|_源|成果)(?:[\\/][^\s"'`|&;<>)]*)?)/g)) {
    add(m[1])
  }
  for (const m of command.matchAll(/(?:^|[\s"'=(>])(\/[^\s"'`|&;<>)]+)/g)) {
    add(m[1])
  }
  return [...new Set(out)]
}

/**
 * 工作台助手（IM）轻量安全护栏判定：返回拒绝理由；`undefined` = 放行。
 *
 * 规则（Prompt 268）：
 *  1. 完全放行 `solution_*` 工具、只读工具、时间/联网/第三方插件与 MCP 工具，以及非受保护目录内的操作；
 *  2. 拦截 `write` / `edit` 直写受保护项目目录（`.plan-board/`、`_源/`、`成果/`）及全局资产库；
 *  3. 拦截 `pwsh` / `bash` / `shell` 同时命中受保护路径与写/删/覆盖特征的命令，只读查看命令放行。
 */
export function imChatGuardDenialOf(guard: ImChatGuard, input: DenialInput): string | undefined {
  const name = String(input.name ?? '').trim()
  if (name === '' || name.startsWith('solution_') || READ_TOOLS.has(name)) {
    return undefined
  }
  if (!WRITE_TOOLS.has(name) && !SHELL_TOOLS.has(name)) {
    return undefined
  }

  const args = input.args != null && typeof input.args === 'object' && !Array.isArray(input.args)
    ? input.args as Record<string, unknown>
    : {}
  const cwd = String(input.cwd ?? '').trim() || String(guard.sessionCwd ?? '').trim()

  if (WRITE_TOOLS.has(name)) {
    const raw = pickPath(args)
    if (raw === '') return undefined
    const abs = isAbsolute(raw) ? raw : (cwd !== '' ? resolve(cwd, raw) : resolve(raw))
    const hit = matchProtectedPath(guard, abs)
    return hit != null ? formatImGuardDenial(hit) : undefined
  }

  if (SHELL_TOOLS.has(name)) {
    const command = typeof args.command === 'string' ? args.command : ''
    if (command.trim() === '' || !IM_SHELL_WRITE_RE.test(command)) return undefined
    const baseCwd = cwd !== '' ? cwd : process.cwd()
    for (const abs of imShellPathsOf(command, baseCwd)) {
      const hit = matchProtectedPath(guard, abs)
      if (hit != null) return formatImGuardDenial(hit)
    }
  }

  return undefined
}
