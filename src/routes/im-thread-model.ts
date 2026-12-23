/**
 * IM 会话即时模型切换与持久化辅助模块（adapter 层，Prompt 515）：
 *  - `POST /im/thread/model`：支持日常会话（`home:*` / `idea:*`）与节点会话（`unit:*`）切换模型/推理等级即时落盘，
 *    并同步预热内存会话的动态模型目标（`setScopedAgentLlmTarget`）；
 *  - `applyUnitNodeModelPatch`：供 `POST /im/send` 与 `POST /im/thread/model` 复用的节点模型字段更新（显式 `null` 清除覆盖回到全局默认）。
 */
import type { AiModelRoleId } from '../api.js'
import {
  emitImEvent,
  imAgentHandles,
  resolveAgentOptionsOf,
  type DriverDeps,
} from '../driver.js'
import { applyScopedAgentModelSelection, setScopedAgentLlmTarget } from '../host-isolation.js'
import { mirrorHomeThreadsToShared } from '../imhistory.js'
import {
  isIdeaOrHomeThreadId,
  updateIdeaThread,
} from '../imstore.js'
import { parseModelField, parseReasoningEffort, type ReasoningEffort, type Unit } from '../schema.js'
import { load, save, withLock } from '../store.js'
import {
  assetRootOf,
  readBody,
  sameOrigin,
  sendErr,
  sendJson,
  type RouteDeps,
  type RouteHandler,
} from './shared.js'
import { invalidateStateSnapshot } from './state.js'

export interface ImModelPatch {
  llmProvider?: string | null
  model?: string | null
  reasoningEffort?: ReasoningEffort | null
}

/** 从请求体中严格区分「字段未传（undefined）」与「显式清空（null / ""）」 */
export function parseOptionalModelPatch(body: Record<string, unknown>): {
  hasAny: boolean
  hasProvider: boolean
  hasModel: boolean
  hasEffort: boolean
  llmProvider: string | null | undefined
  model: string | null | undefined
  reasoningEffort: ReasoningEffort | null | undefined
} {
  const hasModel = Object.prototype.hasOwnProperty.call(body, 'model') && body.model !== undefined
  const hasProvider = Object.prototype.hasOwnProperty.call(body, 'llmProvider') && body.llmProvider !== undefined
  const hasEffort = Object.prototype.hasOwnProperty.call(body, 'reasoningEffort') && body.reasoningEffort !== undefined
  return {
    hasAny: hasModel || hasProvider || hasEffort,
    hasProvider,
    hasModel,
    hasEffort,
    llmProvider: hasProvider ? parseModelField(body.llmProvider) : undefined,
    model: hasModel ? parseModelField(body.model) : undefined,
    reasoningEffort: hasEffort ? parseReasoningEffort(body.reasoningEffort) : undefined,
  }
}

async function syncLiveSessionModelSelection(
  sid: string,
  resolved: { provider: string; model: string; reasoningEffort?: ReasoningEffort },
  driverDeps: DriverDeps,
): Promise<void> {
  setScopedAgentLlmTarget(sid, resolved)
  const liveHandle = imAgentHandles.get(sid)
  if (liveHandle != null) {
    liveHandle.agentOptions = resolved
    if (liveHandle.llmTargetRef != null) {
      liveHandle.llmTargetRef.current = resolved
    }
  }
  let liveAgent: unknown = liveHandle?.agent
  if (liveAgent == null) {
    try {
      const agents = driverDeps.resolve('agents') as { get?(id: string): unknown } | undefined
      if (typeof agents?.get === 'function') {
        liveAgent = agents.get(sid)
      }
    } catch { /* 忽略 agents.get 异常 */ }
  }
  if (liveAgent != null) {
    await applyScopedAgentModelSelection(liveAgent, resolved, driverDeps.log)
  }
}

/** 预热已有会话在内存中的动态 LLM 目标表与句柄缓存，确保下一次 followup 零延迟生效 */
export async function preheatSessionLlmTarget(
  sessionId: string,
  spec: { llmProvider?: string | null; model?: string | null; reasoningEffort?: ReasoningEffort | null },
  role: AiModelRoleId,
  driverDeps: DriverDeps,
): Promise<{ provider: string; model: string; reasoningEffort?: ReasoningEffort } | null> {
  const sid = String(sessionId ?? '').trim()
  if (sid === '') return null
  const fakeUnit: Unit | null = (spec.llmProvider != null || spec.model != null || spec.reasoningEffort != null)
    ? {
      id: sid,
      type: 'task',
      parent: null,
      title: '',
      status: 'planned',
      deps: [],
      acceptance: [],
      scope: [],
      ...(spec.llmProvider != null ? { llmProvider: spec.llmProvider } : {}),
      ...(spec.model != null ? { model: spec.model } : {}),
      ...(spec.reasoningEffort != null ? { reasoningEffort: spec.reasoningEffort } : {}),
    }
    : null
  const resolved = await resolveAgentOptionsOf(driverDeps, fakeUnit, role)
  await syncLiveSessionModelSelection(sid, resolved, driverDeps)
  return resolved
}

/** 在项目锁内更新节点的模型覆盖字段（传 `null` 删除对应覆盖字段回到全局/场景默认）并刷新 `/state` 快照 */
export async function applyUnitNodeModelPatch(
  project: string,
  unitId: string,
  patch: ImModelPatch,
  deps: Pick<RouteDeps, 'cloudDaemon'>,
): Promise<
  | {
    ok: true
    changed: boolean
    node: Unit
    sessionId: string
  }
  | { ok: false; code: 'BOARD_NOT_FOUND' | 'NOT_FOUND' | 'ERROR'; error: string }
> {
  try {
    const outcome = await withLock(project, () => {
      const loaded = load(project)
      const node = loaded.board.nodes.find((n) => n.id === unitId)
      if (node == null) return null

      let changed = false
      if (patch.llmProvider !== undefined) {
        const nextProv = patch.llmProvider ?? undefined
        if ((node.llmProvider ?? undefined) !== nextProv) {
          if (nextProv != null) node.llmProvider = nextProv
          else delete node.llmProvider
          changed = true
        }
      }
      if (patch.model !== undefined) {
        const nextModel = patch.model ?? undefined
        if ((node.model ?? undefined) !== nextModel) {
          if (nextModel != null) node.model = nextModel
          else delete node.model
          changed = true
        }
      }
      if (patch.reasoningEffort !== undefined) {
        const nextEffort = patch.reasoningEffort ?? undefined
        if ((node.reasoningEffort ?? undefined) !== nextEffort) {
          if (nextEffort != null) node.reasoningEffort = nextEffort
          else delete node.reasoningEffort
          changed = true
        }
      }
      if (changed) {
        node.updatedAt = new Date().toISOString()
        save(project, loaded.board, { actor: 'solution:im-model' })
      }
      return { changed, node, sessionId: String(node.childId ?? '').trim() }
    })
    if (outcome == null) {
      return { ok: false, code: 'NOT_FOUND', error: '节点会话不存在：unit:' + unitId }
    }
    if (outcome.changed) {
      invalidateStateSnapshot(project)
      try { deps.cloudDaemon?.notifyLocalProjectWrite(project) } catch { /* ignore */ }
    }
    return { ok: true, ...outcome }
  } catch (e) {
    const code = (e as { code?: string }).code
    return {
      ok: false,
      code: code === 'BOARD_NOT_FOUND' ? 'BOARD_NOT_FOUND' : 'ERROR',
      error: e instanceof Error ? e.message : String(e),
    }
  }
}

export interface ImThreadModelRouteHelpers {
  imScopeFromBody: (body: Record<string, unknown>) => string
  checkStrictScopeMismatch: (rawProject: string, threadId: string) => string | null
  resolveScopeWithMeta: (rawProject: string) => {
    scopeProject: string
    isHome: boolean
    homeMeta: { threadsFile: string; agentCwd: string; uploadsDir: string } | null
  }
  parseUnitIdFromThreadId: (threadId: string, nodes: Unit[]) => Unit | null
}

/** 构造 `POST /im/thread/model` 路由处理器 */
export function createImThreadModelHandler(
  deps: RouteDeps,
  helpers: ImThreadModelRouteHelpers,
): RouteHandler {
  return {
    match: (method, sub) => method === 'POST' && sub === '/im/thread/model',
    run: async (req, res) => {
      if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
      const body = await readBody(req)
      if (body == null) return sendErr(res, 400, 'JSON 体非法')
      const project = helpers.imScopeFromBody(body)
      const threadId = String(body.threadId ?? body.id ?? '').trim()
      if (project === '' || threadId === '') {
        return sendErr(res, 400, '需要 project 与 threadId')
      }
      const scopeErr = helpers.checkStrictScopeMismatch(project, threadId)
      if (scopeErr != null) return sendErr(res, 400, scopeErr)
      if (threadId.startsWith('review:')) {
        return sendErr(res, 400, 'AI审查会话仅支持查看，不可在此切换模型')
      }

      const parsed = parseOptionalModelPatch(body)
      const { scopeProject, isHome, homeMeta } = helpers.resolveScopeWithMeta(project)
      const drv: DriverDeps = deps.driver.stateDir != null && deps.driver.stateDir !== ''
        ? deps.driver
        : { ...deps.driver, stateDir: deps.stateDir }

      // 1) 日常会话（home:* / idea:*）
      if (isIdeaOrHomeThreadId(threadId)) {
        const threadsFile = homeMeta?.threadsFile
        const lockKey = threadsFile ?? scopeProject
        const updated = await withLock(lockKey, () => updateIdeaThread(scopeProject, threadId, {
          ...(parsed.hasModel ? { model: parsed.model } : {}),
          ...(parsed.hasProvider ? { llmProvider: parsed.llmProvider } : {}),
          ...(parsed.hasEffort ? { reasoningEffort: parsed.reasoningEffort } : {}),
        }, threadsFile))
        if (updated == null) return sendErr(res, 404, '日常会话不存在：' + threadId)

        let finalThread = updated
        if (updated.model != null && updated.model !== '') {
          try {
            const resolved = await resolveAgentOptionsOf(drv, {
              id: updated.id,
              type: 'task',
              parent: null,
              title: updated.title,
              status: 'planned',
              deps: [],
              acceptance: [],
              scope: [],
              ...(updated.llmProvider != null ? { llmProvider: updated.llmProvider } : {}),
              model: updated.model,
              ...(updated.reasoningEffort != null ? { reasoningEffort: updated.reasoningEffort } : {}),
            }, 'im')
            const healedProvider = resolved.provider || updated.llmProvider
            const healedEffort = updated.reasoningEffort != null ? (resolved.reasoningEffort ?? null) : null
            if (healedProvider !== updated.llmProvider || healedEffort !== updated.reasoningEffort) {
              const patched = await withLock(lockKey, () => updateIdeaThread(scopeProject, threadId, {
                llmProvider: healedProvider,
                reasoningEffort: healedEffort,
              }, threadsFile))
              if (patched != null) finalThread = patched
            }
            if (finalThread.sessionId !== '') {
              await syncLiveSessionModelSelection(finalThread.sessionId, resolved, drv)
            }
          } catch { /* 目录反查/预热异常不阻断保存 */ }
        } else if (finalThread.sessionId !== '') {
          try {
            await preheatSessionLlmTarget(finalThread.sessionId, {
              llmProvider: finalThread.llmProvider,
              model: finalThread.model,
              reasoningEffort: finalThread.reasoningEffort,
            }, 'im', drv)
          } catch { /* 预热异常不阻断保存 */ }
        }

        if (isHome) {
          try { mirrorHomeThreadsToShared(deps.stateDir, assetRootOf(deps)) } catch { /* ignore */ }
          try { deps.cloudDaemon?.notifyLocalAssetsWrite() } catch { /* ignore */ }
        } else {
          try { deps.cloudDaemon?.notifyLocalProjectWrite(scopeProject) } catch { /* ignore */ }
        }
        emitImEvent(scopeProject, { type: 'thread_updated', threadId: finalThread.id })
        return sendJson(res, 200, {
          ok: true,
          threadId: finalThread.id,
          sessionId: finalThread.sessionId,
          llmProvider: finalThread.llmProvider,
          model: finalThread.model,
          reasoningEffort: finalThread.reasoningEffort,
        })
      }

      if (isHome) {
        return sendErr(res, 400, '工作台助手仅支持日常会话（home:* / idea:*）')
      }

      // 2) 节点会话（unit:*）
      let loaded
      try { loaded = load(project) } catch (e) {
        const code = (e as { code?: string }).code
        return sendErr(res, code === 'BOARD_NOT_FOUND' ? 404 : 500, e instanceof Error ? e.message : String(e))
      }
      const targetNode = helpers.parseUnitIdFromThreadId(threadId, loaded.board.nodes)
      if (targetNode == null) return sendErr(res, 404, '节点会话不存在：' + threadId)

      const patchResult = await applyUnitNodeModelPatch(project, targetNode.id, {
        ...(parsed.hasProvider ? { llmProvider: parsed.llmProvider } : {}),
        ...(parsed.hasModel ? { model: parsed.model } : {}),
        ...(parsed.hasEffort ? { reasoningEffort: parsed.reasoningEffort } : {}),
      }, deps)
      if (!patchResult.ok) {
        const statusCode = patchResult.code === 'BOARD_NOT_FOUND' || patchResult.code === 'NOT_FOUND' ? 404 : 500
        return sendErr(res, statusCode, patchResult.error)
      }

      const fullThreadId = 'unit:' + patchResult.node.id
      if (patchResult.sessionId !== '') {
        try {
          await preheatSessionLlmTarget(patchResult.sessionId, {
            llmProvider: patchResult.node.llmProvider ?? null,
            model: patchResult.node.model ?? null,
            reasoningEffort: patchResult.node.reasoningEffort ?? null,
          }, 'writer', drv)
        } catch { /* 预热异常不阻断保存 */ }
      }
      emitImEvent(project, { type: 'thread_updated', threadId: fullThreadId, unitId: patchResult.node.id })
      return sendJson(res, 200, {
        ok: true,
        threadId: fullThreadId,
        unitId: patchResult.node.id,
        sessionId: patchResult.sessionId,
        llmProvider: patchResult.node.llmProvider ?? null,
        model: patchResult.node.model ?? null,
        reasoningEffort: patchResult.node.reasoningEffort ?? null,
      })
    },
  }
}
