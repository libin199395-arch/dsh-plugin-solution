/**
 * 全局 AI 模型路由配置 HTTP 路由（adapter 层）：
 *  - `GET /ai-models`：返回持久化配置、插件启动基线与 4 类 AI 角色当前生效模型；
 *  - `POST /ai-models`：同源校验 + 入参校验 + 原子落盘 `<stateDir>/ai-models.json` + 立即热生效（支持 `{ reset: true }` 一键恢复初始默认）。
 */
import {
  buildGlobalAiModelConfigResponse,
  saveGlobalAiModelConfig,
  validateAiModelConfigPatch,
} from '../driver.js'
import {
  errText,
  readBody,
  sameOrigin,
  sendErr,
  sendJson,
  type RouteDeps,
  type RouteHandler,
} from './shared.js'

function aiModelsDepsOf(deps: RouteDeps): { llmProvider: string; model: string; stateDir: string } {
  const stateDir = String(deps.stateDir || deps.driver.stateDir || '').trim()
  return {
    llmProvider: String(deps.driver.llmProvider ?? '').trim(),
    model: String(deps.driver.model ?? '').trim(),
    stateDir,
  }
}

export function createAiModelsHandlers(deps: RouteDeps): RouteHandler[] {
  return [
    {
      match: (method, sub) => method === 'GET' && sub === '/ai-models',
      run: async (_req, res) => {
        try {
          sendJson(res, 200, buildGlobalAiModelConfigResponse(aiModelsDepsOf(deps)))
        } catch (e) {
          sendErr(res, 500, '读取全局 AI 模型配置失败：' + errText(e))
        }
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/ai-models',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null || typeof body !== 'object' || Array.isArray(body)) {
          return sendErr(res, 400, 'JSON 体非法')
        }
        const parsed = validateAiModelConfigPatch(body)
        if (!parsed.ok) return sendErr(res, 400, parsed.error)
        const modelDeps = aiModelsDepsOf(deps)
        if (modelDeps.stateDir === '') {
          return sendErr(res, 500, '缺少插件状态目录，无法保存 AI 模型配置')
        }
        try {
          const saved = saveGlobalAiModelConfig(modelDeps.stateDir, parsed.patch, {
            reset: parsed.reset,
          })
          sendJson(res, 200, buildGlobalAiModelConfigResponse(modelDeps, saved))
        } catch (e) {
          sendErr(res, 500, '保存全局 AI 模型配置失败：' + errText(e))
        }
      },
    },
  ]
}
