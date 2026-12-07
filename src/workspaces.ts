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
import type { WorkspaceSummary } from './api.js'

/** 宿主 registry 的最小形状（只声明这里用到的成员） */
interface RegistryWorkspace {
  readonly id: unknown
  readonly path: string
  readonly title: string
}

interface Registry {
  list(): RegistryWorkspace[]
  create(path: string, title?: string): Promise<RegistryWorkspace>
}

/** routes 侧使用的工作区接口 */
export interface WorkspaceBridge {
  list(): WorkspaceSummary[]
  /** 把已存在的目录注册成工作区（已注册则原样返回），标题 = 目录末段 */
  create(path: string): Promise<WorkspaceSummary>
  get(id: string): WorkspaceSummary | undefined
}

/** 宿主没装配工作区服务（例如 headless/sdk profile）时抛这个，routes 转 503 而不是 500 */
export class WorkspaceUnavailableError extends Error {}

const summaryOf = (w: RegistryWorkspace): WorkspaceSummary => ({ id: String(w.id), path: w.path, title: w.title })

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
    list: () => registry().list().map(summaryOf),
    create: async (path: string) => summaryOf(await registry().create(path)),
    get: (id: string) => registry().list().map(summaryOf).find((w) => w.id === id),
  }
}
