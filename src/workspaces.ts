/**
 * 工作区桥（v0.26.0）：把宿主 dsh-workspace 的 `workspaceRegistry` 包成 routes 能用的小接口。
 *
 * 只做三件事：
 *  - list：给「新建项目」的下拉列出现有工作区；
 *  - create：新建项目时把新目录注册成工作区（标题取目录末段 = 项目名）；
 *  - get：关联已有工作区时按 id 换回目录路径。
 *
 * 为什么走 registry 而不是自己写注册表：dsh-workspace 的 `follow` 监听 `domain/changed`，
 * registry 一写侧栏就实时出现，不用刷新页面。服务没装配时**如实报错**，不静默降级成
 * 「建在对话根目录」——否则用户以为绑了工作区，会话却还堆在「日常」下。
 */
import { existsSync, statSync } from 'node:fs'
import { isAbsolute, resolve } from 'node:path'
import type { WorkspaceSummary } from './api.js'

/** Prompt 186：收拢全部项目父锚点的唯一统一工作区名称 */
export const UNIFIED_WORKSPACE_TITLE = '方案工作台'

/** 宿主 registry 的最小形状（兼容旧版 `Workspace.path` 与 0.4.0-rc.2 `environments.mainDirectory(defaultEnvironmentId)`） */
interface RegistryWorkspace {
  readonly id: unknown
  readonly path?: string
  readonly defaultEnvironmentId?: unknown
  readonly title: string
  readonly sessionIds?: unknown
  attachSession?: (sessionId: string) => Promise<unknown> | unknown
}

interface RegistryEnvironmentStore {
  mainDirectory?: (id: unknown) => string
  get?: (id: unknown) => {
    readonly resources?: ReadonlyArray<{ readonly kind?: string; readonly path?: string }>
  } | undefined
}

interface Registry {
  list(): RegistryWorkspace[]
  create(path: string, title?: string): Promise<RegistryWorkspace>
  readonly environments?: RegistryEnvironmentStore
}

/** 运行期安全探测宿主 workspaceRegistry 公开会话挂接方法名（按优先级顺序） */
const WORKSPACE_ATTACH_METHODS = [
  'addSession',
  'attachSession',
  'bindSession',
  'registerSession',
  'linkSession',
  'appendSession',
  'moveSession',
] as const

/** routes 侧使用的工作区接口 */
export interface WorkspaceBridge {
  list(): WorkspaceSummary[]
  /** 把已存在的目录注册成工作区（已注册则原样返回），支持透传可选自定义标题 */
  create(path: string, title?: string): Promise<WorkspaceSummary>
  get(id: string): WorkspaceSummary | undefined
  /** Prompt 301：尝试通过宿主公开方法把会话挂接到指定工作区（不支持或异常时安全返回 false） */
  attachSession?(workspaceId: string, sessionId: string): Promise<boolean>
}

/** 宿主没装配工作区服务（例如 headless/sdk profile）时抛这个，routes 转 503 而不是 500 */
export class WorkspaceUnavailableError extends Error {}

function resolveWorkspacePath(reg: Registry, w: RegistryWorkspace): string {
  if (typeof w.path === 'string' && w.path.trim() !== '') return w.path
  const envId = w.defaultEnvironmentId
  const envs = reg.environments
  if (envId != null && envs != null) {
    if (typeof envs.mainDirectory === 'function') {
      try {
        const dir = envs.mainDirectory(envId)
        if (typeof dir === 'string' && dir.trim() !== '') return dir
      } catch { /* 环境记录缺失时静默降级 */ }
    }
    if (typeof envs.get === 'function') {
      try {
        const env = envs.get(envId)
        const firstDir = env?.resources?.find((r) => r?.kind === 'dir' && typeof r.path === 'string' && r.path.trim() !== '')
        if (firstDir?.path != null) return firstDir.path
      } catch { /* 静默降级 */ }
    }
  }
  return ''
}

const summaryOf = (reg: Registry, w: RegistryWorkspace): WorkspaceSummary => ({
  id: String(w.id),
  path: resolveWorkspacePath(reg, w),
  title: w.title,
})

function hasSessionId(sessionIds: unknown, sessionId: string): boolean {
  if (Array.isArray(sessionIds)) {
    return sessionIds.some((x) => typeof x === 'string' && x.trim() === sessionId)
  }
  if (typeof sessionIds === 'string' && sessionIds.trim() !== '') {
    return sessionIds.trim().split(/\s+/).includes(sessionId)
  }
  return false
}

async function tryInvokeAttach(
  reg: Record<string, unknown>,
  fn: (...args: unknown[]) => unknown,
  workspaceId: string,
  sessionId: string,
): Promise<boolean> {
  const attempts: Array<() => unknown> = fn.length === 1
    ? [
      () => fn.call(reg, { workspaceId, sessionId }),
      () => fn.call(reg, workspaceId, sessionId),
    ]
    : [
      () => fn.call(reg, workspaceId, sessionId),
      () => fn.call(reg, { workspaceId, sessionId }),
    ]
  for (const run of attempts) {
    try {
      const res = await run()
      return res !== false
    } catch {
      /* 尝试下一种参数签名，绝不阻断主流程 */
    }
  }
  return false
}

/**
 * 用 `resolve(name)` 做懒解析：apply 阶段 registry 可能还没挂上，请求到来时才取。
 * @param resolve - 取宿主服务的函数（index.ts 里对 ctx.get / ctx[name] 的封装）
 */
export function workspaceBridge(resolve: (name: string) => unknown): WorkspaceBridge {
  const registry = (): Registry => {
    let found: unknown
    try { found = resolve('workspaceRegistry') } catch { found = undefined }
    const r = found as Registry | undefined
    if (r == null || typeof r.list !== 'function' || typeof r.create !== 'function') {
      throw new WorkspaceUnavailableError('宿主没有可用的 workspaceRegistry（dsh-workspace 未装配？）')
    }
    return r
  }
  return {
    list: () => {
      const reg = registry()
      return reg.list().map((w) => summaryOf(reg, w))
    },
    create: async (path: string, title?: string) => {
      const reg = registry()
      const created = title !== undefined ? await reg.create(path, title) : await reg.create(path)
      return summaryOf(reg, created)
    },
    get: (id: string) => {
      const reg = registry()
      const found = reg.list().find((w) => String(w.id) === id)
      return found != null ? summaryOf(reg, found) : undefined
    },
    attachSession: async (workspaceId: string, sessionId: string): Promise<boolean> => {
      const wsId = String(workspaceId ?? '').trim()
      const sid = String(sessionId ?? '').trim()
      if (wsId === '' || sid === '') return false
      try {
        const reg = registry()
        const existing = reg.list().find((w) => String(w.id) === wsId)
        if (existing != null && hasSessionId(existing.sessionIds, sid)) return true
        // DSH 0.4.0-rc.2：`attachSession(sessionId)` 挂载在 Workspace 实体上
        if (existing != null && typeof existing.attachSession === 'function') {
          try {
            const res = await existing.attachSession(sid)
            if (res !== false) return true
          } catch { /* 实体方法拒绝或异常时继续尝试旧版 registry 兜底 */ }
        }
        const rec = reg as unknown as Record<string, unknown>
        for (const methodName of WORKSPACE_ATTACH_METHODS) {
          const fn = rec[methodName]
          if (typeof fn !== 'function') continue
          const ok = await tryInvokeAttach(rec, fn as (...args: unknown[]) => unknown, wsId, sid)
          if (ok) return true
        }
        return false
      } catch {
        return false
      }
    },
  }
}

/**
 * Prompt 301：只读收集宿主 `workspaceRegistry` 实例及原型链上的公开可调用方法名
 * （排除 `constructor` 与 `_` 开头内部属性），用于启动诊断日志（不含任何用户路径或敏感数据）。
 */
export function inspectWorkspaceRegistryMethods(resolve: (name: string) => unknown): string[] {
  let found: unknown
  try { found = resolve('workspaceRegistry') } catch { return [] }
  if (found == null || (typeof found !== 'object' && typeof found !== 'function')) return []
  const methods = new Set<string>()
  const rec = found as Record<string, unknown>
  let cur: unknown = found
  while (cur != null && cur !== Object.prototype) {
    let keys: string[]
    try { keys = Object.getOwnPropertyNames(cur) } catch { break }
    for (const k of keys) {
      if (k === 'constructor' || k.startsWith('_')) continue
      try {
        if (typeof rec[k] === 'function') methods.add(k)
      } catch { /* 忽略不可读 getter */ }
    }
    try { cur = Object.getPrototypeOf(cur) } catch { break }
  }
  return [...methods].sort()
}

/** 规范化工作区路径用于幂等去重（统一斜杠、去尾斜杠；Windows 大小写不敏感） */
export function normalizeWorkspacePath(p: string): string {
  const trimmed = String(p ?? '').trim()
  if (trimmed === '') return ''
  const resolved = isAbsolute(trimmed) ? resolve(trimmed) : trimmed
  const unified = resolved.replace(/\\/g, '/').replace(/\/+$/, '')
  return (process.platform === 'win32' || /^[A-Za-z]:\//.test(unified)) ? unified.toLowerCase() : unified
}

/**
 * 幂等确保唯一统一工作区已注册：
 *  - 先调用 `bridge.list()` 按规范化路径判断是否已存在同路径工作区（存在则直接返回，绝不重复创建）；
 *  - 不存在且目标目录真实存在时，调用 `bridge.create(dirPath, title)` 注册；
 *  - 宿主未装配 `workspaceRegistry` 或调用异常时静默返回 null，绝不阻断启动或派工。
 */
export async function ensureUnifiedWorkspace(
  bridge: WorkspaceBridge,
  dirPath: string,
  title: string = UNIFIED_WORKSPACE_TITLE,
): Promise<WorkspaceSummary | null> {
  const trimmed = String(dirPath ?? '').trim()
  if (trimmed === '') return null
  const target = resolve(trimmed)
  const targetNorm = normalizeWorkspacePath(target)
  if (targetNorm === '') return null
  try {
    const existing = bridge.list().find((w) => normalizeWorkspacePath(w.path) === targetNorm)
    if (existing != null) return existing
    if (!existsSync(target) || !statSync(target).isDirectory()) return null
    return await bridge.create(target, title)
  } catch {
    return null
  }
}

/**
 * Prompt 301：确保统一工作区已注册并尝试将指定会话挂接入该工作区。
 *  - 先调用 `ensureUnifiedWorkspace` 幂等取得工作区摘要；
 *  - 再调用 `bridge.attachSession(ws.id, sessionId)`；
 *  - 宿主未暴露挂接能力或任何异常时静默降级返回 `false`，绝不阻断主流程。
 */
export async function attachSessionToUnifiedWorkspace(
  bridge: WorkspaceBridge,
  dirPath: string,
  sessionId: string,
  title: string = UNIFIED_WORKSPACE_TITLE,
  log?: (msg: string, data?: Record<string, unknown>) => void,
): Promise<boolean> {
  const sid = String(sessionId ?? '').trim()
  if (sid === '') return false
  const ws = await ensureUnifiedWorkspace(bridge, dirPath, title)
  if (ws == null) return false
  if (typeof bridge.attachSession !== 'function') return false
  try {
    return await bridge.attachSession(ws.id, sid)
  } catch (e) {
    log?.('workspace attachSession failed', {
      workspaceId: ws.id,
      sessionId: sid,
      error: e instanceof Error ? e.message : String(e),
    })
    return false
  }
}
