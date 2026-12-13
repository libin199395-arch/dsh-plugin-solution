/**
 * 首页待办事项（Todo）HTTP 路由：
 *  - `GET /todos`：读取 `<dataRoot>/shared/todos.json` 全局待办列表；
 *  - `POST /todos`：执行新增（add）、修改/勾选/置顶/改期（update）、删除（delete）与清空已完成（clear-done）。
 */
import {
  addHomeTodo,
  clearDoneHomeTodos,
  deleteHomeTodo,
  homeTodosFile,
  readHomeTodos,
  updateHomeTodo,
  writeHomeTodos,
} from '../todos.js'
import {
  assetRootOf,
  errText,
  readBody,
  sameOrigin,
  sendErr,
  sendJson,
  type RouteDeps,
  type RouteHandler,
} from './shared.js'

export function createTodosHandlers(deps: RouteDeps): RouteHandler[] {
  const assetRoot = assetRootOf(deps)
  return [
    {
      match: (method, sub) => method === 'GET' && sub === '/todos',
      run: async (_req, res) => {
        try {
          const items = readHomeTodos(assetRoot)
          sendJson(res, 200, { ok: true, items, file: homeTodosFile(assetRoot) })
        } catch (e) {
          sendErr(res, 500, '读取待办事项失败：' + errText(e))
        }
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/todos',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const action = typeof body.action === 'string' ? body.action.trim() : ''
        const file = homeTodosFile(assetRoot)
        try {
          if (action === 'add') {
            const { item, items } = addHomeTodo(assetRoot, {
              text: typeof body.text === 'string' ? body.text : '',
              projectDir: typeof body.projectDir === 'string' ? body.projectDir : undefined,
              projectName: typeof body.projectName === 'string' ? body.projectName : undefined,
              dueDate: typeof body.dueDate === 'string' ? body.dueDate : undefined,
              dueTime: typeof body.dueTime === 'string' ? body.dueTime : undefined,
              pinned: body.pinned === true,
            })
            return sendJson(res, 200, { ok: true, item, items, file })
          }
          if (action === 'update') {
            const id = typeof body.id === 'string' ? body.id : ''
            const { item, items } = updateHomeTodo(assetRoot, id, {
              ...(typeof body.text === 'string' ? { text: body.text } : {}),
              ...(typeof body.projectDir === 'string' ? { projectDir: body.projectDir } : {}),
              ...(typeof body.projectName === 'string' ? { projectName: body.projectName } : {}),
              ...(typeof body.dueDate === 'string' ? { dueDate: body.dueDate } : {}),
              ...(typeof body.dueTime === 'string' ? { dueTime: body.dueTime } : {}),
              ...(typeof body.pinned === 'boolean' ? { pinned: body.pinned } : {}),
              ...(typeof body.done === 'boolean' ? { done: body.done } : {}),
            })
            return sendJson(res, 200, { ok: true, item, items, file })
          }
          if (action === 'delete') {
            const id = typeof body.id === 'string' ? body.id : ''
            const { removed, items } = deleteHomeTodo(assetRoot, id)
            return sendJson(res, 200, { ok: true, removed, items, file })
          }
          if (action === 'clear-done') {
            const { cleared, items } = clearDoneHomeTodos(assetRoot)
            return sendJson(res, 200, { ok: true, cleared, items, file })
          }
          if (action === 'replace' || Array.isArray(body.items)) {
            const items = writeHomeTodos(assetRoot, body.items)
            return sendJson(res, 200, { ok: true, items, file })
          }
          return sendErr(res, 400, '未知的待办操作类型：' + (action || '(空)'))
        } catch (e) {
          return sendErr(res, 400, errText(e))
        }
      },
    },
  ]
}
