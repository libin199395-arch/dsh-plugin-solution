/**
 * 面板路由分发入口（薄装配层：安全门禁 + 各领域路由组按原匹配顺序分派 + 统一错误兜底）。
 *
 * 边界：这里只做 loopback 鉴权、上下文装配与路由分发；具体领域处理已拆入 `src/routes/*.ts`。
 * 安全：loopback 对端 + 变更类 POST 追加同源校验（与 plan-board 同口径）。
 */
import { isAbsolute, join } from 'node:path'
import { load } from './store.js'
import { affectedUnits } from './retain.js'
import { isRunning } from './driver.js'
import { createCloudSyncDaemon, type CloudSyncDaemon } from './cloudsync-daemon.js'
import {
  ROUTE_PREFIX, assetRootOf, lastParsedBodyOf, loopback, projectOf, sameOrigin, sendErr, sendJson, storeStatus,
  type AssembleState, type Req, type Res, type RouteDeps, type RouteHandler, type RunState,
} from './routes/shared.js'
export { ROUTE_PREFIX, type RouteDeps } from './routes/shared.js'
import { handleState, invalidateStateSnapshot, type StateCtx } from './routes/state.js'
import { createMaterialsHandlers, type MaterialsCtx } from './routes/materials.js'
import { handleRevisionRoute, type RevisionRouteCtx } from './routes/revision.js'
import { createScenariosHandlers } from './routes/scenarios.js'
import { createDialogsHandlers, rememberProject } from './routes/dialogs.js'
import { createAssembleHandlers } from './routes/assemble.js'
import { createCoversHandlers } from './routes/covers.js'
import { createDeliverablesHandlers } from './routes/deliverables.js'
import { createTransferHandlers } from './routes/transfer.js'
import { createCloudSyncHandlers } from './routes/cloudsync.js'
import { createFormatsHandlers } from './routes/formats.js'
import { createPolishHandlers } from './routes/polish.js'
import { createTodosHandlers } from './routes/todos.js'
import { createMemosHandlers } from './routes/memos.js'
import { createKnowledgeHandlers } from './routes/knowledge.js'
import { createOriginalsHandlers } from './routes/originals.js'
import { createLibraryHandlers } from './routes/library.js'
import { createVersionsHandlers } from './routes/versions.js'
import { createSearchHandlers } from './routes/search.js'
import { createUnitsExecHandlers } from './routes/units-exec.js'
import { createUnitsConfigHandlers } from './routes/units-config.js'
import { createUnitScriptHandlers } from './routes/unit-script.js'
import { createUnitsFormFilesHandlers } from './routes/units-form-files.js'
import { createTableXlsxHandlers } from './routes/table-xlsx.js'
import { createImHandlers } from './routes/im.js'
import { createBillingHandlers } from './routes/billing.js'
import { createHostIsolationHandlers } from './routes/host-isolation.js'
import { createAiModelsHandlers } from './routes/ai-models.js'

/** DSH 0.4.0-rc.2 WebServer 传入的对端身份作用域最小形状（旧宿主缺省不传） */
export interface WebServerPeerScope {
  readonly principal?: { readonly kind?: string }
}

interface WebServer {
  register(route: {
    kind: 'exact' | 'prefix'
    path: string
    auth?: 'anonymous' | 'required' | 'deny'
    handler: (req: Req, res: Res, peer?: WebServerPeerScope) => void | Promise<void>
  }): () => void
}

/** 不触发后端自动推送的只读/控制/自排除 POST 路由 */
const SKIP_AUTO_SYNC_POST = new Set([
  '/dialog/delete',
  '/unit/open-dir',
  '/unit/open-file',
  '/unit/version/open',
  '/cover/preview',
  '/deliverable-templates/preview',
  '/deliverable-templates/export-pptx',
  '/unit/template/preview',
  '/unit/script/test',
  '/library/scenario-node/script-test',
  '/project/import-preview',
  '/project/match-library',
  '/transfer/scenario/dry-run',
  '/library/scenario-nodes/batch-preview',
  '/library/scenario-nodes/batch-delete-preview',
  '/formats/sample-docx',
  '/pause',
  '/abort',
  '/unit/abort',
  '/assemble/to-pdf/cancel',
  '/table/export-xlsx',
  '/table/import-xlsx',
  '/im/send',
  '/im/abort',
  '/im/attachment/open',
  '/im/alert/clear',
  '/polish',
  '/editor/ai-block-generate',
  '/knowledge/rewrite',
  '/originals/open-file',
  '/originals/export-open-file',
  '/host-isolation',
  '/ai-models',
])

const CREATE_PROJECT_ROUTES = new Set([
  '/dialog/create',
  '/project/import-create',
  '/transfer/project/import',
  '/workspace/link',
])

function isAssetsWriteRoute(sub: string): boolean {
  if (sub.startsWith('/scenario/')) return true
  if (sub.startsWith('/library/') && sub !== '/library/sync' && sub !== '/library/scenario-nodes/batch-preview' && sub !== '/library/scenario-nodes/batch-delete-preview' && sub !== '/library/scenario-node/script-test') return true
  if (sub === '/formats' || (sub.startsWith('/formats/') && sub !== '/formats/sample-docx')) return true
  if (sub.startsWith('/format/')) return true
  if (sub.startsWith('/cover/lib/') || sub === '/cover/import' || sub === '/cover/update' || sub === '/cover/delete' || sub === '/cover/save-from-project') return true
  if (sub.startsWith('/deliverables/lib/') || (sub.startsWith('/deliverable-templates/') && sub !== '/deliverable-templates/preview' && sub !== '/deliverable-templates/export-pptx')) return true
  if (sub === '/ppt-themes/save' || sub === '/ppt-themes/delete' || sub === '/ppt-themes/import-pptx') return true
  if (sub === '/polish/presets' || sub === '/todos' || sub.startsWith('/todos/')) return true
  if (sub === '/memos' || sub === '/memos/asr-config' || (sub.startsWith('/memos/') && sub !== '/memos/audio')) return true
  if (
    sub === '/knowledge/save'
    || sub === '/knowledge/upload-asset'
    || sub === '/knowledge/delete'
    || sub === '/knowledge/tags/manage'
    || sub === '/knowledge/import-file'
    || sub === '/knowledge/deposit-unit'
  ) return true
  if (sub.startsWith('/originals/') && sub !== '/originals/unit-refs' && sub !== '/originals/export-delete') return true
  if (sub === '/transfer/scenario/import' || sub === '/transfer/format/import' || sub === '/transfer/cover/import' || sub === '/transfer/deliverable/import') return true
  return false
}

function pickAbsolutePath(...cands: unknown[]): string {
  for (const c of cands) {
    if (typeof c === 'string') {
      const s = c.trim()
      if (s !== '' && isAbsolute(s)) return s
    }
  }
  return ''
}

function notifyWriteToDaemon(
  daemon: CloudSyncDaemon,
  sub: string,
  u: URL,
  req: Req,
  resBody: string | Buffer | undefined,
): void {
  if (sub.startsWith('/cloud/') || SKIP_AUTO_SYNC_POST.has(sub)) return
  let resJson: Record<string, unknown> | null = null
  if (typeof resBody === 'string' && resBody.startsWith('{')) {
    try {
      const parsed: unknown = JSON.parse(resBody)
      if (parsed != null && typeof parsed === 'object' && !Array.isArray(parsed)) {
        resJson = parsed as Record<string, unknown>
      }
    } catch { /* 非 JSON 响应忽略 */ }
  }
  if (resJson != null && resJson.ok === false) return

  const reqBody = lastParsedBodyOf(req)
  if (sub === '/dialog/meta' && resJson?.renamedDir === true) return

  if (isAssetsWriteRoute(sub)) {
    daemon.notifyLocalAssetsWrite()
    return
  }

  const projectDir = pickAbsolutePath(
    sub === '/dialog/meta' ? resJson?.dir : undefined,
    u.searchParams.get('project'),
    u.searchParams.get('dialog'),
    reqBody?.project,
    reqBody?.dialog,
    CREATE_PROJECT_ROUTES.has(sub) ? resJson?.projectDir : undefined,
    CREATE_PROJECT_ROUTES.has(sub) ? resJson?.dir : undefined,
  )
  if (projectDir !== '') {
    daemon.notifyLocalProjectWrite(projectDir)
  }
}

export function mountRoutes(ws: WebServer, deps: RouteDeps): () => void {
  const ownedDaemon = deps.cloudDaemon == null
  const dataRoot = assetRootOf(deps)
  const effProjectRoot = typeof deps.projectRoot === 'string' && deps.projectRoot.trim() !== ''
    ? deps.projectRoot.trim()
    : join(dataRoot, 'projects')
  const cloudDaemon: CloudSyncDaemon = deps.cloudDaemon ?? createCloudSyncDaemon({
    stateDir: deps.stateDir,
    dataRoot,
    projectRoot: effProjectRoot,
    isProjectRunning: (dir) => isRunning(dir),
    isManualSyncBusy: () => false,
    onProjectPulled: (projectDir, projectName) => {
      try { rememberProject(deps.stateDir, projectDir, projectName) } catch { /* ignore */ }
      invalidateStateSnapshot(projectDir)
    },
    log: deps.log,
    fetchFn: deps.cloudFetch,
    autoStart: false,
  })
  const effDeps: RouteDeps = deps.cloudDaemon != null ? deps : { ...deps, cloudDaemon }

  const runs = new Map<string, RunState>()
  /** 最近一次合稿（内存，面板轮询 /state 看） */
  const assembles = new Map<string, AssembleState>()
  const stateCtx: StateCtx = { stateDir: effDeps.stateDir, scenarioRoots: effDeps.scenarioRoots, driver: effDeps.driver, runs, assembles, rememberProject }
  const materialsCtx: MaterialsCtx = {}
  const revisionCtx: RevisionRouteCtx = {
    driver: effDeps.driver,
    spawn: effDeps.spawn,
    scenarioRoots: effDeps.scenarioRoots,
    invalidateState: (project: string) => invalidateStateSnapshot(project),
    log: (msg: string) => effDeps.log(msg),
  }

  /**
   * 按原有匹配顺序装配全部领域路由组：
   * scenarios → dialogs → units-exec → assemble → units-config → materials
   * → covers → library → units-form-files → search → versions。
   * （/audit、GET /state、/revision/* 单独在下方原位分派）
   */
  const handlers: RouteHandler[] = [
    ...createScenariosHandlers({ deps: effDeps }),
    ...createDialogsHandlers({ deps: effDeps }),
    ...createUnitsExecHandlers({ deps: effDeps, runs }),
    ...createAssembleHandlers({ deps: effDeps, assembles }),
    ...createUnitsConfigHandlers({ deps: effDeps }),
    ...createUnitScriptHandlers({ deps: effDeps }),
    ...createMaterialsHandlers(materialsCtx),
    ...createCoversHandlers({ deps: effDeps }),
    ...createDeliverablesHandlers(effDeps),
    ...createTransferHandlers(effDeps),
    ...createCloudSyncHandlers(effDeps),
    ...createFormatsHandlers(effDeps),
    ...createPolishHandlers(effDeps),
    ...createTodosHandlers(effDeps),
    ...createMemosHandlers(effDeps),
    ...createKnowledgeHandlers(effDeps),
    ...createOriginalsHandlers(effDeps),
    ...createLibraryHandlers({ deps: effDeps }),
    ...createUnitsFormFilesHandlers({ deps: effDeps }),
    ...createSearchHandlers({ deps: effDeps }),
    ...createVersionsHandlers({ deps: effDeps }),
    ...createTableXlsxHandlers(),
    ...createImHandlers({ deps: effDeps }),
    ...createBillingHandlers(effDeps),
    ...createHostIsolationHandlers(effDeps),
    ...createAiModelsHandlers(effDeps),
  ]

  const off = ws.register({
    kind: 'prefix',
    path: ROUTE_PREFIX,
    auth: 'required',
    handler: async (req, res, peer) => {
      try {
        // DSH 0.4.0-rc.2：宿主已通过 WebServer 认证并注入 PeerScope（带 principal 字段）时，以 owner 主体为准（拦截非 owner 访客/远端受限对端）；
        // 旧宿主、未注入 PeerScope 或中间件式 next 回调时保留原有本机 loopback 门禁。
        const hasPeerScope = peer != null && typeof peer === 'object' && 'principal' in peer
        if (hasPeerScope) {
          if (peer.principal?.kind !== 'owner') return sendErr(res, 403, '仅限所有者访问')
        } else if (!loopback(req)) {
          return sendErr(res, 403, '仅限本机访问')
        }
        const u = new URL(req.url ?? '/', 'http://localhost')
        const sub = u.pathname.slice(ROUTE_PREFIX.length) || '/'

        // 对写操作 POST/DELETE 路由包一层轻量响应监听器：2xx 成功后自动通知后端云同步服务（15s 防抖）
        let trackedStatus = 0
        const shouldTrackWrite = (req.method === 'POST' || req.method === 'DELETE') && !sub.startsWith('/cloud/') && !SKIP_AUTO_SYNC_POST.has(sub)
        const targetRes: Res = shouldTrackWrite
          ? {
            writeHead(code, headers) {
              trackedStatus = code
              res.writeHead(code, headers)
            },
            end(body) {
              res.end(body)
              if (trackedStatus >= 200 && trackedStatus < 300) {
                try { notifyWriteToDaemon(cloudDaemon, sub, u, req, body) } catch { /* 通知异常不影响主响应 */ }
              }
            },
          }
          : res

        /**
         * R8：留底 / 依赖指纹 / 受影响节的只读视图（面板节点详情用）。
         * 只读：load + R5 affectedUnits，不写盘；不改 /state 字段集。
         */
        if (sub === '/audit') {
          if (req.method !== 'GET') {
            if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
            return sendErr(res, 405, '/audit 只支持 GET')
          }
          const project = projectOf(u)
          if (project === '') return sendErr(res, 400, '需要 project 查询参数（项目根绝对路径）')
          let loaded
          try { loaded = load(project) } catch (e) {
            const code = (e as { code?: string }).code
            return sendErr(res, code === 'BOARD_NOT_FOUND' ? 404 : 500, e instanceof Error ? e.message : String(e))
          }
          const board = loaded.board
          const affected = affectedUnits(board)
          const byId = new Map<string, typeof affected>()
          for (const item of affected) {
            const list = byId.get(item.id) ?? []
            list.push(item)
            byId.set(item.id, list)
          }
          const units: Record<string, unknown> = {}
          for (const node of board.nodes) {
            const upstream = Array.isArray(node.outputVersion?.upstream)
              ? node.outputVersion.upstream.map((ref) => ({ id: ref.id, n: ref.n, sha1: ref.sha1 }))
              : []
            units[node.id] = {
              retain: node.retain ?? null,
              upstream,
              affected: (byId.get(node.id) ?? []).map((item) => ({
                upstream: item.upstream,
                kind: item.kind,
                disposition: item.disposition,
                recorded: { n: item.recorded.n, sha1: item.recorded.sha1 },
                current: item.current,
              })),
            }
          }
          return sendJson(res, 200, { ok: true, affectedCount: affected.length, units })
        }

        if (req.method === 'GET' && sub === '/state') return handleState(stateCtx, res, u)

        if (sub.startsWith('/revision/')) {
          const handled = await handleRevisionRoute(req, targetRes, sub, u, revisionCtx)
          if (handled) return
        }

        const hit = handlers.find((h) => h.match(req.method ?? '', sub))
        if (hit != null) { await hit.run(req, targetRes, u); return }

        return sendErr(res, 404, '未知路径 ' + sub)
      } catch (e) {
        // T-11：存储层错误要落到对的 HTTP 码（并发写冲突 → 409，带机器码给前端分流）
        const code = (e as { code?: string }).code
        const msg = e instanceof Error ? e.message : String(e)
        // T-16：请求体超限 → 413（以前混在"JSON 体非法"的 400 里，前端分不清）
        if (code === 'BODY_TOO_LARGE') return sendErr(res, 413, msg, { code })
        return code === 'BOARD_CONFLICT'
          ? sendErr(res, 409, msg, { code: 'BOARD_CONFLICT' })
          : sendErr(res, storeStatus(e), msg)
      }
    },
  })

  return () => {
    try { off() } catch { /* ignore */ }
    if (ownedDaemon) {
      try { cloudDaemon.stop() } catch { /* ignore */ }
    }
  }
}
