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
import { isAbsolute, resolve } from 'node:path'

import { canRead, canWrite, scopeOf, type ScopeSpec } from './scope.js'
import type { Unit } from './schema.js'

export interface ReadScope {
  /** 对话/项目目录（绝对） */
  project: string
  /** 节点的 id（拒绝理由里给人看） */
  unitId: string
  /** 唯一范围 */
  spec: ScopeSpec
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
  }
}

/* ---------------- 工具入参判定 ---------------- */

/** 读类工具（read_image 也要拦） */
const READ_TOOLS: ReadonlySet<string> = new Set(['read', 'read_image', 'glob', 'grep', 'list', 'ls'])
/** 写类工具 */
const WRITE_TOOLS: ReadonlySet<string> = new Set(['write', 'edit'])
/** shell 类：只做路径预检，不做沙箱 */
const SHELL_TOOLS: ReadonlySet<string> = new Set(['pwsh', 'bash', 'shell'])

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
  for (const m of command.matchAll(/[A-Za-z]:[\\/][^\s"'`|&;<>)]*/g)) add(m[0])
  for (const m of command.matchAll(/(?:^|[\s"'=(])(\.\.[\\/][^\s"'`|&;<>)]*)/g)) add(m[1])
  return [...new Set(out)]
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
      if (!canRead(scope.spec, abs) && !canWrite(scope.spec, abs)) {
        return scope.spec.denyText + '（命令里出现）：' + abs
      }
    }
  }
  return undefined
}
