/**
 * 宿主工具权限与双向沙箱隔离配置 HTTP 路由（adapter 层）：
 *  - `GET /host-isolation`：返回当前生效策略、默认基线及实时探测/观测到的外部宿主工具清单；
 *  - `POST /host-isolation`：同源校验 + 入参校验 + 原子落盘 `<stateDir>/host-isolation.json` + 立即热生效（支持 `{ reset: true }` 一键恢复默认）。
 */
import type {
  HostIsolationConfigurableRole,
  HostIsolationPolicyPatch,
  HostIsolationResponse,
} from '../api.js'
import {
  HOST_ISOLATION_ROLES,
  collectAvailableHostTools,
  getHostIsolationDiagnostics,
  getHostIsolationPolicy,
  normalizeHostIsolationPolicy,
  saveHostIsolationPolicyToDisk,
} from '../host-isolation.js'
import {
  errText,
  readBody,
  sameOrigin,
  sendErr,
  sendJson,
  type RouteDeps,
  type RouteHandler,
} from './shared.js'

const VALID_ROLES = new Set<string>(HOST_ISOLATION_ROLES)

async function safeListHostTools(deps: RouteDeps): Promise<Array<{ name: string; description?: string }>> {
  if (typeof deps.listHostTools !== 'function') return []
  try {
    const raw = await deps.listHostTools()
    return Array.isArray(raw) ? raw : []
  } catch {
    return []
  }
}

function safeListToolsServiceMethods(deps: RouteDeps): string[] {
  if (typeof deps.listToolsServiceMethods !== 'function') return []
  try {
    const raw = deps.listToolsServiceMethods()
    return Array.isArray(raw) ? raw.filter((s): s is string => typeof s === 'string' && s !== '') : []
  } catch {
    return []
  }
}

async function buildResponse(deps: RouteDeps, policy = getHostIsolationPolicy()): Promise<HostIsolationResponse> {
  const defaults = normalizeHostIsolationPolicy(deps.hostIsolationDefaultsOverride)
  const availableHostTools = collectAvailableHostTools(await safeListHostTools(deps))
  const diagnostics = getHostIsolationDiagnostics({
    toolsServiceMethods: safeListToolsServiceMethods(deps),
  })
  return {
    ok: true,
    policy,
    defaults,
    availableHostTools,
    diagnostics,
  }
}

function parsePolicyPatch(
  body: Record<string, unknown>,
): { ok: true; reset: boolean; patch: HostIsolationPolicyPatch } | { ok: false; error: string } {
  if (body.reset !== undefined && typeof body.reset !== 'boolean') {
    return { ok: false, error: 'reset 必须为布尔值' }
  }
  if (body.reset === true) {
    return { ok: true, reset: true, patch: {} }
  }

  const patch: HostIsolationPolicyPatch = {}
  if (body.hideSolutionToolsInHostChat !== undefined) {
    if (typeof body.hideSolutionToolsInHostChat !== 'boolean') {
      return { ok: false, error: 'hideSolutionToolsInHostChat 必须为布尔值' }
    }
    patch.hideSolutionToolsInHostChat = body.hideSolutionToolsInHostChat
  }
  if (body.stripHostGlobalInstructions !== undefined) {
    if (typeof body.stripHostGlobalInstructions !== 'boolean') {
      return { ok: false, error: 'stripHostGlobalInstructions 必须为布尔值' }
    }
    patch.stripHostGlobalInstructions = body.stripHostGlobalInstructions
  }
  if (body.allowedHostTools !== undefined) {
    if (
      body.allowedHostTools == null
      || typeof body.allowedHostTools !== 'object'
      || Array.isArray(body.allowedHostTools)
    ) {
      return { ok: false, error: 'allowedHostTools 必须为按角色映射的对象' }
    }
    const allowed: Partial<Record<HostIsolationConfigurableRole, string[]>> = {}
    for (const [role, value] of Object.entries(body.allowedHostTools as Record<string, unknown>)) {
      if (!VALID_ROLES.has(role)) {
        return { ok: false, error: `allowedHostTools 包含不支持的角色：${role}` }
      }
      if (!Array.isArray(value) || !value.every((item) => typeof item === 'string')) {
        return { ok: false, error: `allowedHostTools.${role} 必须为字符串数组` }
      }
      allowed[role as HostIsolationConfigurableRole] = value
    }
    patch.allowedHostTools = allowed
  }

  return { ok: true, reset: false, patch }
}

export function createHostIsolationHandlers(deps: RouteDeps): RouteHandler[] {
  return [
    {
      match: (method, sub) => method === 'GET' && sub === '/host-isolation',
      run: async (_req, res) => {
        try {
          sendJson(res, 200, await buildResponse(deps))
        } catch (e) {
          sendErr(res, 500, '读取宿主工具权限配置失败：' + errText(e))
        }
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/host-isolation',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null || typeof body !== 'object' || Array.isArray(body)) {
          return sendErr(res, 400, 'JSON 体非法')
        }
        const parsed = parsePolicyPatch(body)
        if (!parsed.ok) return sendErr(res, 400, parsed.error)
        try {
          const policy = saveHostIsolationPolicyToDisk(deps.stateDir, parsed.patch, {
            reset: parsed.reset,
            staticOverride: deps.hostIsolationDefaultsOverride,
          })
          sendJson(res, 200, await buildResponse(deps, policy))
        } catch (e) {
          sendErr(res, 500, '保存宿主工具权限配置失败：' + errText(e))
        }
      },
    },
  ]
}
