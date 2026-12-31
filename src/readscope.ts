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
import { canRead, canWrite, canonicalScopePath, isDeniedWriteFile, resolvePrivateSkillMd, scopeOf, type ScopeSpec } from './scope.js'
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
  /** 已中止/超时回收封锁态（Fail-Closed）：一旦置位，`denialOf` 对任何工具调用一律首行直接拒绝 */
  aborted?: boolean
  /** 中止封锁态拒绝文案 */
  abortedReason?: string
}

export const DEFAULT_ABORTED_SCOPE_REASON =
  '[工作台/沙箱] 当前子代理任务已中止或超时回收，禁止继续执行任何工具操作'

/** childId → 范围；没登记 = 不拦（主代理等） */
const scopes = new Map<string, ReadScope>()

export function setReadScope(childId: string, scope: ReadScope): void {
  if (childId === '') return
  scopes.set(childId, scope)
}

export function markReadScopeAborted(childId: string, reason?: string): void {
  const id = String(childId ?? '').trim()
  if (id === '') return
  const scope = scopes.get(id)
  if (scope == null) return
  const cleanReason = String(reason ?? '').trim()
  scopes.set(id, {
    ...scope,
    aborted: true,
    abortedReason: cleanReason !== '' ? cleanReason : DEFAULT_ABORTED_SCOPE_REASON,
  })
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
  unit: Pick<Unit, 'id' | 'output' | 'figures' | 'products' | 'deps' | 'externalDeps' | 'skills' | 'lastReject'>
  nodes: ReadonlyArray<Pick<Unit, 'id' | 'output' | 'type' | 'form'> & Partial<Pick<Unit, 'figures' | 'products'>>>
  /** 本节材料（绝对路径，已解析） */
  materials?: readonly string[]
  /** true = 打回重做（上一版进必读；审稿等不需要） */
  redo?: boolean
  /** false = 不给上游（审稿只读产物 + 材料） */
  includeUpstreams?: boolean
  /** F-13：true = 只读模式（审稿子代理：清空写范围与技能，禁写与 shell） */
  readOnly?: boolean
  /** 私有工作台数据根目录（可选；用于放行 `<dataRoot>/skills/<name>`） */
  dataRoot?: string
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
      dataRoot: input.dataRoot,
    }),
    targetMdPaths: [...mdSet.values()],
    draftLintHints: 0,
  }
}

/* ---------------- 工具入参判定 ---------------- */

/** 读类工具（read_image 也要拦） */
const READ_TOOLS: ReadonlySet<string> = new Set(['read', 'read_image', 'glob', 'grep', 'list', 'ls'])
/** 写类工具（含 write_file / edit_file 别名与 apply_patch 补丁写入工具） */
const WRITE_TOOLS: ReadonlySet<string> = new Set(['write', 'edit', 'write_file', 'edit_file', 'apply_patch'])
/** shell 类：只做路径预检，不做沙箱 */
const SHELL_TOOLS: ReadonlySet<string> = new Set(['pwsh', 'bash', 'shell'])
/** 代码执行类工具（Prompt 390）：与 shell 同口径拦截只读审稿执行并做写手/IM 路径预检 */
const CODE_EXEC_TOOLS: ReadonlySet<string> = new Set([
  'cua_run_code',
  'run_code',
  'execute_code',
  'code_interpreter',
])
const CODE_EXEC_SCRIPT_KEYS = ['code', 'script', 'command', 'source'] as const

function isCuaTool(name: string): boolean {
  return name.startsWith('cua_')
}

function extractCodeExecText(args: Record<string, unknown>): string {
  const parts: string[] = []
  for (const k of CODE_EXEC_SCRIPT_KEYS) {
    const v = args[k]
    if (typeof v === 'string' && v.trim() !== '') parts.push(v)
  }
  return parts.join('\n')
}
/** 跨项目工作台聊天工具（共 22 个）：仅面向「项目会话 / 工作台助手」与普通聊天，禁止在飞写手/审稿受控子代理调用 */
const SOLUTION_CHAT_TOOLS: ReadonlySet<string> = new Set([
  'solution_list_projects',
  'solution_project_snapshot',
  'solution_read_unit',
  'solution_search_units',
  'solution_eval_calc',
  'solution_versions',
  'solution_revisions',
  'solution_knowledge',
  'solution_originals',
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
/** 多代理协同/等待工具（Prompt 396）：禁止受控写手与只读审稿子代理调用，防止等待兄弟节点挂起空耗 */
const FORBIDDEN_SUBAGENT_COORD_TOOLS: ReadonlySet<string> = new Set([
  'wait_agent',
  'list_agents',
  'spawn_agent',
  'create_agent',
  'close_agent',
  'kill_agent',
  'interrupt_agent',
  'read_agent',
  'get_agent',
  'agent_status',
  'delegate',
  'subagent',
])

const WRITE_PATH_KEYS = ['file_path', 'path', 'Path', 'TargetFile', 'filePath'] as const
const PATCH_TEXT_KEYS = ['input', 'patch', 'patchText', 'diff'] as const
const CODEX_PATCH_HEADER_RE = /^\*\*\*\s+(?:Update File|Add File|Delete File|Move to):\s*(.+?)\s*$/i
const CODEX_PATCH_MARKER_RE = /^\*\*\*\s+(?:Begin Patch|End Patch|Update File:|Add File:|Delete File:|Move to:)/i
const UNIFIED_MINUS_RE = /^---\s+(.+?)\s*$/
const UNIFIED_PLUS_RE = /^\+\+\+\s+(.+?)\s*$/
const DIFF_BOUNDARY_RE = /^(?:diff\s+--git\s+|Index:\s+|={10,})/

function cleanExtractedWritePath(raw: string, stripDiffPrefix = false): string {
  let s = String(raw ?? '').trim()
  if (stripDiffPrefix) {
    const tabIdx = s.indexOf('\t')
    if (tabIdx >= 0) s = s.slice(0, tabIdx).trim()
  }
  s = s.replace(/^["']|["']$/g, '').trim()
  if (s === '' || s === '/dev/null') return ''
  if (stripDiffPrefix) {
    s = s.replace(/^[ab][\\/]/, '').trim()
  }
  return s === '' || s === '/dev/null' ? '' : s
}

function collectPatchTexts(args: Record<string, unknown>): string[] {
  const out: string[] = []
  for (const k of PATCH_TEXT_KEYS) {
    const v = args[k]
    if (typeof v === 'string' && v.trim() !== '') out.push(v)
  }
  return out
}

/**
 * 从 `apply_patch`（及常规写工具）入参中提取全部受影响的目标文件路径（去空白、去引号、去重）：
 *  - 支持常规路径字段：`file_path` / `path` / `Path` / `TargetFile` / `filePath`；
 *  - 支持补丁文本字段：`input` / `patch` / `patchText` / `diff`；
 *  - 识别 Codex / DSH 补丁头（`*** Update File:` / `Add File:` / `Delete File:` / `Move to:`）
 *    以及标准 unified diff 头（`--- a/<path>` / `+++ b/<path>`，自动剥离 `a/`/`b/` 与制表符时间戳，忽略 `/dev/null`）。
 */
export function extractPatchTargetPaths(args: Record<string, unknown>): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  const push = (raw: string, stripDiffPrefix = false): void => {
    const clean = cleanExtractedWritePath(raw, stripDiffPrefix)
    if (clean === '') return
    const key = clean.replace(/\\/g, '/').toLowerCase()
    if (seen.has(key)) return
    seen.add(key)
    out.push(clean)
  }

  for (const k of WRITE_PATH_KEYS) {
    const v = args[k]
    if (typeof v === 'string' && v.trim() !== '') push(v, false)
  }

  for (const text of collectPatchTexts(args)) {
    const lines = text.split(/\r?\n/)
    const isCodexPatch = lines.some((l) => CODEX_PATCH_MARKER_RE.test(l.trim()))
    let inHunk = false
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i]
      const codex = CODEX_PATCH_HEADER_RE.exec(line.trim())
      if (codex != null) {
        push(codex[1], false)
        inHunk = false
        continue
      }
      if (DIFF_BOUNDARY_RE.test(line)) {
        inHunk = false
        continue
      }
      if (line.startsWith('@@')) {
        inHunk = true
        continue
      }
      if (isCodexPatch) continue
      const minus = UNIFIED_MINUS_RE.exec(line)
      if (minus != null) {
        const nextLine = i + 1 < lines.length ? lines[i + 1] : ''
        const nextPlus = UNIFIED_PLUS_RE.exec(nextLine)
        if (!inHunk || nextPlus != null) {
          push(minus[1], true)
          if (nextPlus != null) {
            push(nextPlus[1], true)
            i += 1
          }
          inHunk = false
        }
        continue
      }
      if (!inHunk) {
        const plus = UNIFIED_PLUS_RE.exec(line)
        if (plus != null) {
          push(plus[1], true)
        }
      }
    }
  }

  return out
}

/** 统一提取写工具本次调用触及的全部目标路径（`apply_patch` 解析补丁正文；常规写工具提取路径字段） */
export function extractWriteToolPaths(toolName: string, args: Record<string, unknown>): string[] {
  const norm = String(toolName ?? '').trim().toLowerCase()
  if (norm === 'apply_patch') {
    return extractPatchTargetPaths(args)
  }
  const out: string[] = []
  const seen = new Set<string>()
  for (const k of WRITE_PATH_KEYS) {
    const v = args[k]
    if (typeof v !== 'string') continue
    const clean = cleanExtractedWritePath(v, false)
    if (clean === '') continue
    const key = clean.replace(/\\/g, '/').toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(clean)
  }
  return out
}

function pickPath(args: Record<string, unknown>): string {
  for (const k of ['file_path', 'path']) {
    const v = args[k]
    if (typeof v === 'string' && v.trim() !== '') return v.trim()
  }
  return ''
}

const UNC_PATH_PREFIX_RE = /^(?:\\\\|\/\/)[^\\/]+[\\/][^\\/]+/

/** 命令串里的绝对路径（含 Windows/POSIX UNC 路径）+ `..` 越界片段（只做"挡随手"级别的预检） */
export function shellPathsOf(command: string, cwd: string): string[] {
  const out: string[] = []
  const add = (p: string): void => {
    const clean = p.trim().replace(/[),.;"'`]+$/, '')
    if (clean === '') return
    out.push(isAbsolute(clean) || UNC_PATH_PREFIX_RE.test(clean) ? clean : resolve(cwd, clean))
  }
  // 优先抽取引号包裹的 Windows 绝对路径、UNC 路径与 `..` 路径，避免误吃含空格路径或 URL 协议（://）
  const rest = command
    .replace(
      /(?:"([A-Za-z]:(?!\/\/)[\\/][^"'`|&;<>:]+)"|'([A-Za-z]:(?!\/\/)[\\/][^"'`|&;<>:]+)')/g,
      (_m, dq: string | undefined, sq: string | undefined) => {
        add(dq ?? sq ?? '')
        return ' '
      },
    )
    .replace(
      /(?:"(\\\\[^\\/\s"'`|&;<>]+[\\/][^"'`|&;<>]+)"|'(\\\\[^\\/\s"'`|&;<>]+[\\/][^"'`|&;<>]+)')/g,
      (_m, dq: string | undefined, sq: string | undefined) => {
        add(dq ?? sq ?? '')
        return ' '
      },
    )
    .replace(
      /(?:"(\/\/[^\\/\s"'`|&;<>:]+[\\/][^"'`|&;<>]+)"|'(\/\/[^\\/\s"'`|&;<>:]+[\\/][^"'`|&;<>]+)')/g,
      (_m, dq: string | undefined, sq: string | undefined) => {
        add(dq ?? sq ?? '')
        return ' '
      },
    )
    .replace(
      /(?:"(\.\.[\\/][^"'`|&;<>]*)"|'(\.\.[\\/][^"'`|&;<>]*)')/g,
      (_m, dq: string | undefined, sq: string | undefined) => {
        add(dq ?? sq ?? '')
        return ' '
      },
    )
  // 前置非字母数字边界 + 排除 `://` URL 协议（避免从 file:/// / http:// / https:// / ws:// 误截 e:///、p://、s://，同时保留 file:///E:/secret/a.txt 中的真实盘符路径 E:/secret/a.txt）
  for (const m of rest.matchAll(/(?<![A-Za-z0-9_])[A-Za-z]:(?!\/\/)[\\/][^\s"'`|&;<>)]*/g)) add(m[0])
  // Windows 反斜杠 UNC 路径（\\server\share...）与正斜杠 UNC 路径（//server/share...，前导字符排除 `:` 与 `/` 防误伤 http:// / https:// / file:///）
  for (const m of rest.matchAll(/(?:^|[\s"'=(,:>])(\\\\[^\\/\s"'`|&;<>]+[\\/][^\s"'`|&;<>),]+)/g)) add(m[1])
  for (const m of rest.matchAll(/(?:^|[\s"'=(,>])(\/\/[^\\/\s"'`|&;<>:]+[\\/][^\s"'`|&;<>),]+)/g)) add(m[1])
  if (cwd.startsWith('/')) {
    for (const m of rest.matchAll(/(?:^|[\s"'=(,:>])(\/[^\s"'`|&;<>),]+)/g)) {
      if (!m[1].startsWith('//')) add(m[1])
    }
  }
  for (const m of rest.matchAll(/(?:^|[\s"'=(,:])(\.\.[\\/][^\s"'`|&;<>),]*)/g)) add(m[1])
  for (const m of rest.matchAll(/(?:^|[\s"'=(,:])(\.\.)(?=$|[\s"'`|&;<>),])/g)) {
    out.push(resolve(cwd, m[1]))
  }
  return [...new Set(out)]
}

/** 典型只读列目录命令（无路径参数时默认列 cwd） */
const SHELL_DIR_LIST_CMDS: ReadonlySet<string> = new Set([
  'get-childitem',
  'gci',
  'ls',
  'dir',
  'tree',
])

/** 典型只读查文件/搜索内容/查路径命令 */
const SHELL_READ_FILE_CMDS: ReadonlySet<string> = new Set([
  'get-content',
  'gc',
  'cat',
  'type',
  'head',
  'tail',
  'more',
  'less',
  'select-string',
  'sls',
  'findstr',
  'grep',
  'rg',
  'get-item',
  'gi',
  'test-path',
  'resolve-path',
])

/** 参数位置出现 `.` / `./` / `.\` 明确指向目录路径（非正则 pattern）的命令 */
const SHELL_DOT_PATH_CMDS: ReadonlySet<string> = new Set([
  ...SHELL_DIR_LIST_CMDS,
  'get-item',
  'gi',
  'test-path',
  'resolve-path',
])

interface ShellClauseItem {
  text: string
  piped: boolean
}

/**
 * 引号感知地拆分 shell 子句与管道段（支持 `;`、`|`、`&&`、`||`、换行），
 * 并递归收集未加引号的 `$(...)` / `(...)` 子表达式，避免拆断 `python -c "a; b"` 内的字符串。
 */
function collectShellClauses(command: string): ShellClauseItem[] {
  const out: ShellClauseItem[] = []
  let inSingle = false
  let inDouble = false
  let doubleIsWinPath = false
  let start = 0
  let nextPiped = false

  const pushSlice = (raw: string, piped: boolean): void => {
    const trimmed = raw.trim()
    if (trimmed !== '') out.push({ text: trimmed, piped })
  }

  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i]
    if (inSingle) {
      if (ch === "'") inSingle = false
      continue
    }
    if (inDouble) {
      if (!doubleIsWinPath && ch === '\\' && i + 1 < command.length) {
        i += 1
        continue
      }
      if (ch === '"') {
        inDouble = false
        doubleIsWinPath = false
      }
      continue
    }
    if (ch === "'") {
      inSingle = true
      continue
    }
    if (ch === '"') {
      inDouble = true
      const ahead = command.slice(i + 1)
      doubleIsWinPath = /^(?:[A-Za-z]:[\\/]|\\\\|\.{1,2}[\\/]|(?:\.plan-board|素材库|_源|成果)(?:[\\/]|"))/.test(ahead)
      continue
    }
    if (ch === ';' || ch === '\n' || ch === '\r') {
      pushSlice(command.slice(start, i), nextPiped)
      start = i + 1
      nextPiped = false
      continue
    }
    if (ch === '|') {
      const isOr = command[i + 1] === '|'
      pushSlice(command.slice(start, i), nextPiped)
      if (isOr) i += 1
      start = i + 1
      nextPiped = !isOr
      continue
    }
    if (ch === '&' && command[i + 1] === '&') {
      pushSlice(command.slice(start, i), nextPiped)
      i += 1
      start = i + 1
      nextPiped = false
      continue
    }
    // 识别未加引号的子表达式 $(...) / @(...) / (...)（排除紧跟标识符的函数调用 foo(...)）
    if (ch === '(') {
      const prev = i > 0 ? command[i - 1] : ''
      const isGroupOpener = prev === '' || /[\s$@=;|&(]/.test(prev)
      if (isGroupOpener) {
        let depth = 1
        let subSingle = false
        let subDouble = false
        let j = i + 1
        for (; j < command.length && depth > 0; j += 1) {
          const c = command[j]
          if (subSingle) {
            if (c === "'") subSingle = false
            continue
          }
          if (subDouble) {
            if (c === '\\' && j + 1 < command.length) {
              j += 1
              continue
            }
            if (c === '"') subDouble = false
            continue
          }
          if (c === "'") subSingle = true
          else if (c === '"') subDouble = true
          else if (c === '(') depth += 1
          else if (c === ')') depth -= 1
        }
        if (depth === 0) {
          const inner = command.slice(i + 1, j - 1)
          for (const sub of collectShellClauses(inner)) out.push(sub)
          i = j - 1
        }
      }
    }
  }
  pushSlice(command.slice(start), nextPiped)
  return out
}

function extractClauseCommand(clause: string): { cmd: string; rest: string } | null {
  let s = clause.trim()
  if (s === '') return null
  s = s.replace(/^\$[A-Za-z_][A-Za-z0-9_]*\s*=\s*/, '').trim()
  while (/^(?:\$\(|@\(|[({&!])/.test(s)) {
    s = s.replace(/^(?:\$\(|@\(|[({&!])\s*/, '')
  }
  while (/^[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|[^\s]*)\s+/.test(s)) {
    s = s.replace(/^[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|[^\s]*)\s+/, '')
  }
  const m = /^(?:"([^"]+)"|'([^']+)'|([^\s;|&()]+))([\s\S]*)$/.exec(s)
  if (m == null) return null
  const token = (m[1] ?? m[2] ?? m[3] ?? '').trim().toLowerCase()
  if (token === '') return null
  return { cmd: token, rest: m[4] ?? '' }
}

/**
 * 提取 shell 命令中指向项目受控区的相对路径片段（支持带引号/不带引号、正/反斜杠、可选前导 `./`），
 * 包括 `.plan-board/...`、`素材库/...`、`_源`、`_源/...`、`成果`、`成果/...`，以及列目录/查路径命令参数位置的 `./` 或 `.`。
 * 解析为基于 `cwd` 的绝对路径并去重。
 */
export function shellProjectRelPathsOf(command: string, cwd: string): string[] {
  const src = String(command ?? '')
  if (src.trim() === '') return []
  const out: string[] = []
  const add = (p: string): void => {
    const clean = p.trim().replace(/[),.;"'`]+$/, '').replace(/[\\/]+$/, '')
    if (clean === '') return
    out.push(isAbsolute(clean) ? clean : resolve(cwd, clean))
  }
  // 1) 引号包裹的项目受控相对路径（支持含空格文件名，兼容 python -c "open('_源/...')" 嵌套引号）
  const masked = src
    .replace(
      /"((?:\.[\\/])?(?:\.plan-board|素材库|_源|成果)(?:[\\/][^"'`|&;<>]*)?)"/g,
      (_m, p: string) => {
        add(p)
        return ' '
      },
    )
    .replace(
      /'((?:\.[\\/])?(?:\.plan-board|素材库|_源|成果)(?:[\\/][^"'`|&;<>]*)?)'/g,
      (_m, p: string) => {
        add(p)
        return ' '
      },
    )
  // 2) 未加引号（或转义引号内）的项目受控相对路径
  for (const m of masked.matchAll(
    /(?:^|[\s"'=(,:>])((?:\.[\\/])?(?:\.plan-board|素材库|_源|成果)(?:[\\/][^\s"'`|&;<>),]*)?)(?=$|[\s"'`|&;<>),])/g,
  )) {
    add(m[1])
  }
  // 3) 列目录/查路径命令参数位置的 `./` / `.\` / `.`
  for (const clause of collectShellClauses(src)) {
    const parsed = extractClauseCommand(clause.text)
    if (parsed == null || !SHELL_DOT_PATH_CMDS.has(parsed.cmd)) continue
    if (/(?:^|[\s=:,])(?:"\.[\\/]?"|'\.[\\/]?')|(?<=^|[\s=:,])\.[\\/]?(?=$|[\s,)])/.test(parsed.rest)) {
      out.push(resolve(cwd))
    }
  }
  return [...new Set(out)]
}

function isInsideOrEqual(rootDir: string, targetPath: string): boolean {
  const rootRaw = String(rootDir ?? '').trim()
  const targetRaw = String(targetPath ?? '').trim()
  if (rootRaw === '' || targetRaw === '') return false
  const root = canonicalScopePath(rootRaw)
  const target = canonicalScopePath(targetRaw)
  if (root === '' || target === '') return false
  return target === root || target.startsWith(root + '/')
}

/**
 * 判 `absPath` 是否属于受控项目内禁止被 shell 旁路偷读的受保护读源：
 *  1. `_源/项目信息清单.md` 与 `_源/表单_*.md`（表单产物）；
 *  2. `_源/内容源/节/*.md`（及兼容 `_源/节/*.md`，不含 `.work/` 的章节正文）；
 *  3. `.plan-board/` 与 `素材库/` 下任意文件或目录。
 */
export function isProtectedProjectReadSource(project: string, absPath: string): boolean {
  const projRaw = String(project ?? '').trim()
  const absRaw = String(absPath ?? '').trim()
  if (projRaw === '' || absRaw === '') return false
  const matchesRel = (root: string, target: string): boolean => {
    if (root === '' || target === '' || !target.startsWith(root + '/')) return false
    const rel = target.slice(root.length + 1)
    if (rel === '_源/项目信息清单.md' || /^_源\/表单_[^/]+\.md$/.test(rel)) return true
    if (/^_源\/(?:内容源\/)?节\/[^/]+\.md$/.test(rel)) return true
    if (rel === '.plan-board' || rel.startsWith('.plan-board/')) return true
    if (rel === '素材库' || rel.startsWith('素材库/')) return true
    return false
  }
  const norm = (p: string): string => resolve(p).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
  return matchesRel(norm(projRaw), norm(absRaw)) || matchesRel(canonicalScopePath(projRaw), canonicalScopePath(absRaw))
}

const SHELL_NON_PATH_VALUE_FLAGS: ReadonlySet<string> = new Set([
  '-filter',
  '-pattern',
  '-include',
  '-exclude',
  '-depth',
  '-encoding',
  '-totalcount',
  '-tail',
  '-first',
  '-last',
  '-head',
  '-context',
  '-attributes',
  '-delimiter',
  '-readcount',
  '-n',
  '-c',
  '-m',
  '-a',
  '-b',
  '-e',
  '-f',
])

const SHELL_BUILTIN_IGNORE_VARS: ReadonlySet<string> = new Set([
  '_',
  'psitem',
  'null',
  'true',
  'false',
])

const SHELL_PATH_POSITIONAL_READ_CMDS: ReadonlySet<string> = new Set([
  ...SHELL_DIR_LIST_CMDS,
  'get-content',
  'gc',
  'cat',
  'type',
  'get-item',
  'gi',
  'test-path',
  'resolve-path',
])

const SHELL_VAR_MUTATION_CMDS: ReadonlySet<string> = new Set([
  'set-variable',
  'sv',
  'set',
  'remove-variable',
  'rv',
  'clear-variable',
  'clv',
])

function resolveShellVarLiteralPath(raw: string, cwd: string): string {
  const clean = raw.trim()
  if (clean === '') return ''
  if (UNC_PATH_PREFIX_RE.test(clean)) return clean
  return isAbsolute(clean) ? resolve(clean) : resolve(cwd, clean)
}

function joinShellVarBaseAndChild(basePath: string, childLiteral: string): string {
  const child = childLiteral.trim().replace(/\\/g, '/')
  if (basePath === '' || child === '') return ''
  if (UNC_PATH_PREFIX_RE.test(basePath)) {
    return `${basePath.replace(/[\\/]+$/, '')}\\${child.replace(/\//g, '\\')}`
  }
  return resolve(basePath, child)
}

function tryMatchSimpleJoinPath(
  rhs: string,
  varMap: ReadonlyMap<string, string>,
): { matched: true; resolved: string | null } | { matched: false } {
  const s = rhs.trim()
  let inner = s
  if (s.startsWith('$(') && s.endsWith(')')) {
    inner = s.slice(2, -1).trim()
  } else if (s.startsWith('(') && s.endsWith(')')) {
    inner = s.slice(1, -1).trim()
  }
  const m = /^join-path\s+(?:-(?:path|literalpath)\s+)?(?:\$([A-Za-z_][A-Za-z0-9_]*)|\$\{([A-Za-z_][A-Za-z0-9_]*)\})\s+(?:-childpath\s+)?(?:'([^']*)'|"([^"$`]*)")$/i.exec(inner)
  if (m == null) return { matched: false }
  const baseKey = (m[1] ?? m[2] ?? '').toLowerCase()
  const base = varMap.get(baseKey)
  const child = m[3] ?? m[4] ?? ''
  if (base == null || child.trim() === '') return { matched: true, resolved: null }
  const joined = joinShellVarBaseAndChild(base, child)
  return { matched: true, resolved: joined !== '' ? joined : null }
}

/**
 * 顺序遍历 shell 子句，按 fail-closed 原则收集每个子句执行前有效的 PowerShell 字面路径变量快照：
 *  - 仅采信显式单/双引号纯字面赋值（不含 `$` / `` ` `` 变量展开，不采信 `$env:...`）与简单 `Join-Path $var 'literal'`；
 *  - 同一变量被非字面量表达式重赋值、追加赋值或经变量修改 cmdlet 变更时立即失效。
 */
function collectShellLiteralVarPaths(
  clauses: readonly ShellClauseItem[],
  cwd: string,
): { snapshots: ReadonlyArray<ReadonlyMap<string, string>>; pureAssignIdx: ReadonlySet<number> } {
  const varMap = new Map<string, string>()
  const snapshots: Array<ReadonlyMap<string, string>> = []
  const pureAssignIdx = new Set<number>()

  for (let i = 0; i < clauses.length; i += 1) {
    snapshots.push(new Map(varMap))
    const text = clauses[i].text.trim()
    const assignMatch = /^\$([A-Za-z_][A-Za-z0-9_]*)\s*(\+=|=(?!=))([\s\S]*)$/.exec(text)
    if (assignMatch != null) {
      const varKey = assignMatch[1].toLowerCase()
      const op = assignMatch[2]
      const rhs = assignMatch[3].trim()
      if (op === '=') {
        const litMatch = /^(?:'([^']*)'|"([^"$`]*)")$/.exec(rhs)
        if (litMatch != null) {
          pureAssignIdx.add(i)
          const resolved = resolveShellVarLiteralPath(litMatch[1] ?? litMatch[2] ?? '', cwd)
          if (resolved !== '') varMap.set(varKey, resolved)
          else varMap.delete(varKey)
          continue
        }
        const jp = tryMatchSimpleJoinPath(rhs, varMap)
        if (jp.matched) {
          pureAssignIdx.add(i)
          if (jp.resolved != null) varMap.set(varKey, jp.resolved)
          else varMap.delete(varKey)
          continue
        }
      }
      varMap.delete(varKey)
    }

    const stripped = text.replace(/'[^']*'/g, ' ').replace(/"[^"]*"/g, ' ')
    for (const emb of stripped.matchAll(/\$([A-Za-z_][A-Za-z0-9_]*)\s*(?:\+=|=(?!=))/g)) {
      varMap.delete(emb[1].toLowerCase())
    }
    const parsed = extractClauseCommand(text)
    if (parsed != null && SHELL_VAR_MUTATION_CMDS.has(parsed.cmd)) {
      varMap.clear()
    }
  }

  return { snapshots, pureAssignIdx }
}

/** 从只读子句参数段解析已绑定的 PowerShell 路径变量（直接 `$var` 与简单 `Join-Path $var 'child'`），未绑定路径变量记入 fail-closed 清单 */
function resolveClauseVarPaths(
  rest: string,
  varMap: ReadonlyMap<string, string>,
  cwd: string,
): { paths: string[]; unresolvedPathVars: string[] } {
  const paths: string[] = []
  const unresolvedPathVars: string[] = []
  if (rest.trim() === '') return { paths, unresolvedPathVars }

  const afterJoinPath = rest.replace(
    /\bjoin-path\s+(?:-(?:path|literalpath)\s+)?(?:\$([A-Za-z_][A-Za-z0-9_]*)|\$\{([A-Za-z_][A-Za-z0-9_]*)\})\s+(?:-childpath\s+)?(?:'([^']*)'|"([^"$`]*)")/gi,
    (_m, v1: string | undefined, v2: string | undefined, sq: string | undefined, dq: string | undefined) => {
      const varName = (v1 ?? v2 ?? '').trim()
      const key = varName.toLowerCase()
      const base = varMap.get(key)
      const child = (sq ?? dq ?? '').trim()
      if (base != null && child !== '') {
        const joined = joinShellVarBaseAndChild(base, child)
        if (joined !== '') paths.push(joined)
      } else if (varName !== '' && !SHELL_BUILTIN_IGNORE_VARS.has(key)) {
        unresolvedPathVars.push('$' + varName)
      }
      return ' '
    },
  )

  const cleaned = afterJoinPath
    .replace(/'[^']*'/g, ' ')
    .replace(/"(?:\$([A-Za-z_][A-Za-z0-9_]*)|\$\{([A-Za-z_][A-Za-z0-9_]*)\})"/g, (_m, v1: string | undefined, v2: string | undefined) => {
      const v = (v1 ?? v2 ?? '').trim()
      return v !== '' ? '$' + v : ' '
    })
    .replace(/"[^"]*"/g, ' ')

  for (const m of cleaned.matchAll(/(?:^|[\s=,:(\[@])(?:\$([A-Za-z_][A-Za-z0-9_]*)|\$\{([A-Za-z_][A-Za-z0-9_]*)\})(?=$|[\s,;)@\]])/g)) {
    const varName = (m[1] ?? m[2] ?? '').trim()
    const key = varName.toLowerCase()
    if (varName === '' || SHELL_BUILTIN_IGNORE_VARS.has(key)) continue
    const matchIdx = m.index ?? 0
    const prefixLen = m[0].startsWith('$') ? 0 : 1
    const before = cleaned.slice(0, matchIdx + prefixLen).trimEnd().replace(/[:=]+$/, '').trimEnd()
    const prevFlag = /(?:^|\s)(-[A-Za-z][A-Za-z0-9_-]*)$/.exec(before)?.[1]?.toLowerCase() ?? ''
    if (prevFlag !== '' && SHELL_NON_PATH_VALUE_FLAGS.has(prevFlag)) continue
    const resolved = varMap.get(key)
    if (resolved != null) {
      paths.push(isAbsolute(resolved) || UNC_PATH_PREFIX_RE.test(resolved) ? resolved : resolve(cwd, resolved))
    } else {
      unresolvedPathVars.push('$' + varName)
    }
  }

  return {
    paths: [...new Set(paths)],
    unresolvedPathVars: [...new Set(unresolvedPathVars)],
  }
}

/** 规则 A：校验命令中命中的只读列举/读取子句，所有路径严格要求命中 `canRead`（不因 `canWrite(projectRoot)` 豁免） */
function shellReadCommandDenialOf(scope: ReadScope, command: string, cwd: string): string | undefined {
  const clauses = collectShellClauses(command)
  const { snapshots, pureAssignIdx } = collectShellLiteralVarPaths(clauses, cwd)
  for (let i = 0; i < clauses.length; i += 1) {
    if (pureAssignIdx.has(i)) continue
    const clause = clauses[i]
    const parsed = extractClauseCommand(clause.text)
    if (parsed == null) continue
    const isDirList = SHELL_DIR_LIST_CMDS.has(parsed.cmd)
    const isReadFile = SHELL_READ_FILE_CMDS.has(parsed.cmd)
    if (!isDirList && !isReadFile) continue
    const varResolved = resolveClauseVarPaths(parsed.rest, snapshots[i] ?? new Map(), cwd)
    const clausePaths = [
      ...new Set([
        ...shellPathsOf(clause.text, cwd),
        ...shellProjectRelPathsOf(clause.text, cwd),
        ...varResolved.paths,
      ]),
    ]
    if (isDirList && clausePaths.length === 0) {
      const cwdAbs = resolve(cwd)
      if (!canRead(scope.spec, cwdAbs)) {
        return scope.spec.denyText + '（禁止列举工作目录）：' + cwdAbs
      }
      continue
    }
    if (!clause.piped && parsed.cmd === 'rg' && clausePaths.length === 0) {
      const cwdAbs = resolve(cwd)
      if (!canRead(scope.spec, cwdAbs)) {
        return scope.spec.denyText + '（禁止搜索工作目录）：' + cwdAbs
      }
      continue
    }
    if (
      varResolved.unresolvedPathVars.length > 0
      && (isDirList || (!clause.piped && SHELL_PATH_POSITIONAL_READ_CMDS.has(parsed.cmd)))
    ) {
      return scope.spec.denyText + '（只读命令含未绑定路径变量）：' + varResolved.unresolvedPathVars[0]
    }
    for (const abs of clausePaths) {
      if (isTrustedRuntimeExecutable(abs)) continue
      if (!canRead(scope.spec, abs)) {
        return scope.spec.denyText + '（只读命令越界）：' + abs
      }
    }
  }
  return undefined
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
  if (raw === '' || raw.startsWith('\\\\') || raw.startsWith('//')) return false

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

function shellOrCodeCommandDenialOf(scope: ReadScope, command: string, cwd: string): string | undefined {
  // 规则 A：只读列举/读取命令严格按 canRead 校验，不再因 canWrite(projectRoot) 放行
  const readCmdDenial = shellReadCommandDenialOf(scope, command, cwd)
  if (readCmdDenial != null) return readCmdDenial
  // 规则 B + 常规路径预检（绝对路径 + .. 路径 + 项目受控区相对路径）
  const allPaths = [...new Set([...shellPathsOf(command, cwd), ...shellProjectRelPathsOf(command, cwd)])]
  for (const abs of allPaths) {
    if (isTrustedRuntimeExecutable(abs)) continue
    if (isProtectedProjectReadSource(scope.project, abs) && !canRead(scope.spec, abs)) {
      return scope.spec.denyText + '（命令里出现未授权受保护读源）：' + abs
    }
    if (!canRead(scope.spec, abs) && !canWrite(scope.spec, abs)) {
      return scope.spec.denyText + '（命令里出现）：' + abs
    }
  }
  return undefined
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
  if (scope.aborted === true) {
    const r = String(scope.abortedReason ?? '').trim()
    return r !== '' ? r : DEFAULT_ABORTED_SCOPE_REASON
  }
  const name = String(input.name ?? '').trim().toLowerCase()
  const args = input.args != null && typeof input.args === 'object' && !Array.isArray(input.args)
    ? input.args as Record<string, unknown>
    : {}
  const cwd = String(input.cwd ?? '').trim() === '' ? scope.project : String(input.cwd)

  if (FORBIDDEN_SUBAGENT_COORD_TOOLS.has(name)) {
    const submitTool = scope.spec.readOnly === true ? 'structured_output_reviewer' : 'structured_output_writer'
    return '受控写手/审稿子代理禁止调用多代理协同/等待工具（' + name + '）；请勿等待其他节点，直接基于当前已授权素材与上游产物完成本节（缺失项写入【待确认】）并尽快通过 ' + submitTool + ' 提交'
  }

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
    const privMd = scope.spec.privateSkillFiles?.[skill]
    if (typeof privMd === 'string' && privMd !== '') {
      return `技能「${skill}」已存在工作台私有版本，禁止调用全局 skill 工具加载旧副本；请直接使用 read 工具读取：${privMd}`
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
    const paths = extractWriteToolPaths(name, args)
    if (paths.length === 0) {
      if (name === 'apply_patch' && collectPatchTexts(args).length > 0) {
        return '写范围外：apply_patch 补丁未解析出合法目标文件路径，已拒绝执行（防畸形补丁头绕过写范围校验）'
      }
      return undefined
    }
    const targetHint = (scope.targetMdPaths ?? [])[0] ?? ''
    for (const raw of paths) {
      const abs = isAbsolute(raw) ? raw : resolve(cwd, raw)
      if (!canWrite(scope.spec, abs)) {
        if (isDeniedWriteFile(scope.spec, abs)) {
          return '写范围外：禁止覆盖其他节点的产物文件'
            + (targetHint !== '' ? '（本节目标产物为 ' + targetHint + '）' : '')
            + '：' + abs
        }
        return '写范围外：本节只允许写项目目录内（且禁止写 .plan-board/、素材库/ 及其他节点产物）：' + abs
      }
    }
    return undefined
  }

  if (SHELL_TOOLS.has(name)) {
    if (scope.spec.readOnly === true) return '只读审稿模式禁止执行 shell 命令（' + name + '）'
    const command = typeof args.command === 'string' ? args.command : ''
    const workdirArg = typeof args.workdir === 'string' ? args.workdir.trim() : ''
    const cwdArg = typeof args.cwd === 'string' ? args.cwd.trim() : ''
    const rawWorkdir = workdirArg !== '' ? workdirArg : cwdArg
    if (rawWorkdir !== '') {
      const effectiveCwd = isAbsolute(rawWorkdir) ? resolve(rawWorkdir) : resolve(cwd, rawWorkdir)
      const outsideProjectAndScope = !isInsideOrEqual(scope.project, effectiveCwd)
        && !canRead(scope.spec, effectiveCwd)
        && !canWrite(scope.spec, effectiveCwd)
      const protectedUnread = isProtectedProjectReadSource(scope.project, effectiveCwd)
        && !canRead(scope.spec, effectiveCwd)
      if (outsideProjectAndScope || protectedUnread) {
        return scope.spec.denyText + '（工作目录越界）：' + effectiveCwd
      }
      return shellOrCodeCommandDenialOf(scope, command, effectiveCwd)
    }
    return shellOrCodeCommandDenialOf(scope, command, cwd)
  }

  if (CODE_EXEC_TOOLS.has(name) || isCuaTool(name)) {
    if (scope.spec.readOnly === true) {
      return '只读审稿模式禁止执行代码/命令行工具（' + name + '），请直接使用 read 读取产物与预解析参考文本'
    }
    if (!CODE_EXEC_TOOLS.has(name)) {
      return '受控写手子代理禁止调用桌面/GUI 工具（' + name + '），请仅使用派工范围内的读写与命令工具'
    }
    const script = extractCodeExecText(args)
    if (script === '') return undefined
    return shellOrCodeCommandDenialOf(scope, script, cwd)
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
  /** 工作台私有数据根目录（存在私有技能时拦截全局 skill 工具并引导改用 solution_read_skill） */
  dataRoot?: string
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

/** 清理单条 IM 会话线程被删除后的线程轮次、活跃会话与旧 session 轮次状态残留 */
export function clearImThreadTurnState(scopeProject: string, threadId: string, sessionId?: string): void {
  const tk = imThreadTurnKey(scopeProject, threadId)
  const activeSid = tk !== '' ? String(imThreadSessions[tk] ?? '').trim() : ''
  if (tk !== '') {
    delete imThreadTurns[tk]
    delete imThreadSessions[tk]
  }
  const sids = new Set<string>()
  const passedSid = String(sessionId ?? '').trim()
  if (passedSid !== '') sids.add(passedSid)
  if (activeSid !== '') sids.add(activeSid)
  for (const sid of sids) {
    delete imChatTurns[sid]
    imChatGuards.delete(sid)
  }
}

/** 清理指定项目关联的 IM 线程轮次与活跃会话索引残留（项目重命名或删除时调用，绝不触碰 __home__ 与其他项目） */
export function clearImThreadStateForProject(scopeProject: string): number {
  const raw = String(scopeProject ?? '').trim()
  if (raw === '' || raw === '__home__') return 0
  const targetP = projectKey(raw).replace(/\\/g, '/').replace(/\/+$/, '')
  if (targetP === '') return 0
  const matchesKey = (tk: string): boolean => {
    const nl = tk.indexOf('\n')
    const p = nl >= 0 ? tk.slice(0, nl) : tk
    return p === targetP || p.startsWith(targetP + '/')
  }
  const seen = new Set<string>()
  for (const k of Object.keys(imThreadTurns)) {
    if (matchesKey(k)) {
      delete imThreadTurns[k]
      seen.add(k)
    }
  }
  for (const k of Object.keys(imThreadSessions)) {
    if (matchesKey(k)) {
      delete imThreadSessions[k]
      seen.add(k)
    }
  }
  return seen.size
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
  for (const m of command.matchAll(/"((?:\.[\\/])?(?:\.plan-board|_源|成果)(?:[\\/][^"'`|&;<>]*)?)"/g)) {
    add(m[1])
  }
  for (const m of command.matchAll(/'((?:\.[\\/])?(?:\.plan-board|_源|成果)(?:[\\/][^"'`|&;<>]*)?)'/g)) {
    add(m[1])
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
  const name = String(input.name ?? '').trim().toLowerCase()
  if (name === '' || name.startsWith('solution_') || READ_TOOLS.has(name)) {
    return undefined
  }

  const args = input.args != null && typeof input.args === 'object' && !Array.isArray(input.args)
    ? input.args as Record<string, unknown>
    : {}

  if (name === 'skill') {
    const skill = typeof args.name === 'string' ? args.name.trim() : ''
    if (skill !== '' && typeof guard.dataRoot === 'string' && guard.dataRoot.trim() !== '') {
      const privMd = resolvePrivateSkillMd(skill, guard.dataRoot)
      if (privMd !== '') {
        return `技能「${skill}」在方案工作台私有目录中已有最新版本，请改用 solution_read_skill(name="${skill}") 读取，禁止通过全局 skill 工具加载旧副本`
      }
    }
    return undefined
  }

  const isCodeExec = CODE_EXEC_TOOLS.has(name) || isCuaTool(name)
  if (!WRITE_TOOLS.has(name) && !SHELL_TOOLS.has(name) && !isCodeExec) {
    return undefined
  }

  const cwd = String(input.cwd ?? '').trim() || String(guard.sessionCwd ?? '').trim()

  if (WRITE_TOOLS.has(name)) {
    const paths = extractWriteToolPaths(name, args)
    if (paths.length === 0) return undefined
    for (const raw of paths) {
      const abs = isAbsolute(raw) ? raw : (cwd !== '' ? resolve(cwd, raw) : resolve(raw))
      const hit = matchProtectedPath(guard, abs)
      if (hit != null) return formatImGuardDenial(hit)
    }
    return undefined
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

  if (isCodeExec) {
    const script = extractCodeExecText(args)
    if (script === '') return undefined
    const baseCwd = cwd !== '' ? cwd : process.cwd()
    for (const abs of imShellPathsOf(script, baseCwd)) {
      const hit = matchProtectedPath(guard, abs)
      if (hit != null) return formatImGuardDenial(hit)
    }
  }

  return undefined
}
