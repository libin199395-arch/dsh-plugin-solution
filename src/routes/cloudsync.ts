/**
 * 多云增量云同步 HTTP 路由（支持 Microsoft OneDrive、华为云 OBS 与华为云空间）：
 *  - GET  /cloud/status               查看当前配置与登录状态（严禁返回 accessToken / refreshToken / secretAccessKey / clientSecret）
 *  - GET  /cloud/auto-state           查看后端常驻自动同步服务状态快照（状态灯/冲突/最近推拉）
 *  - POST /cloud/config               保存 provider / clientId / obs / hwDrive / remoteRoot / proxyUrl / autoSync
 *  - POST /cloud/obs/connect          校验并连接华为云 OBS
 *  - POST /cloud/hwdrive/auth/start   发起华为云空间 OAuth 2.0 授权并启动可选本机回环回调监听
 *  - POST /cloud/hwdrive/auth/exchange 使用授权码或回调链接换取华为云空间访问令牌
 *  - POST /cloud/auth/start           启动 OneDrive Device Code Flow 登录
 *  - POST /cloud/auth/poll            轮询一次 OneDrive 授权结果
 *  - POST /cloud/auth/logout          断开当前云存储连接
 *  - GET  /cloud/overview             本地与云端项目及全局资产库同步状态对比
 *  - GET  /cloud/progress             查看当前活动同步任务实时进度快照
 *  - POST /cloud/sync-now             立即触发一轮后台自动同步
 *  - POST /cloud/cancel               中止当前活动同步任务
 *  - POST /cloud/project/push         增量推送单个项目（冲突返回 409）
 *  - POST /cloud/project/pull         增量拉取单个项目到 projectRoot（冲突返回 409；成功登记项目并清快照）
 *  - POST /cloud/project/delete       删除云端单个项目备份
 *  - POST /cloud/assets/push          增量推送全局资产库（冲突返回 409）
 *  - POST /cloud/assets/pull          增量拉取全局资产库（冲突返回 409）
 */
import { randomBytes } from 'node:crypto'
import { basename, isAbsolute, join, resolve } from 'node:path'

import {
  buildHwDriveAuthorizeUrl,
  type CloudProviderId,
  CloudSyncError,
  type CloudOverviewResult,
  checkProjectCloudStatus,
  connectHuaweiObs,
  deleteRemoteProject,
  disconnectCloud,
  exchangeHwDriveAuthCode,
  formatNetworkError,
  getCloudOverview,
  getCloudStatus,
  isInsideDir,
  normalizeHwDriveRedirectUri,
  type OneDrivePublicStatus,
  pollDeviceLogin,
  pullAssets,
  pullProject,
  pushAssets,
  pushProject,
  readAuthConfig,
  saveCloudConfig,
  startDeviceLogin,
  startHwDriveLoopbackListener,
  type SyncConflictResult,
  type SyncProgressEvent,
  type SyncProgressPhase,
} from '../cloudsync.js'
import { invalidateDialogsCache, rememberProject } from './dialogs.js'
import { invalidateScenariosCache } from './scenarios.js'
import {
  assetRootOf,
  isUncPath,
  readBody,
  sameOrigin,
  sendErr,
  sendJson,
  type Res,
  type RouteDeps,
  type RouteHandler,
} from './shared.js'
import { invalidateStateSnapshot } from './state.js'

function sendCloudError(res: Res, e: unknown, prefix: string): void {
  if (e instanceof CloudSyncError) {
    const status = e.status != null && e.status >= 400 && e.status < 600
      ? e.status
      : (e.code === 'CLOUD_NOT_CONNECTED' || e.code === 'CLOUD_AUTH_EXPIRED' ? 401 : 400)
    const msg = e.code === 'NETWORK_ERROR' ? `${prefix}：${e.message}` : e.message
    sendErr(res, status, msg, { code: e.code })
    return
  }
  sendErr(res, 502, `${prefix}：${formatNetworkError(e)}`, { code: 'NETWORK_ERROR' })
}

function sendConflict(res: Res, result: SyncConflictResult): void {
  const message = result.reason === 'remote_newer'
    ? `云端已有更新版本（云端 v${result.remoteVersion} > 上次同步基线 v${result.baseVersion}），请先拉取合并或选择强制覆盖`
    : `本地有未推送改动（本地 v${result.localVersion} > 上次同步基线 v${result.baseVersion}），请先推送或选择强制覆盖`
  sendJson(res, 409, {
    ok: false,
    code: 'CLOUD_CONFLICT',
    error: message,
    conflict: true,
    reason: result.reason,
    localVersion: result.localVersion,
    remoteVersion: result.remoteVersion,
    baseVersion: result.baseVersion,
  })
}

interface ActiveSyncTask {
  id: string
  scope: 'project' | 'assets'
  action: 'push' | 'pull'
  targetName: string
  phase: SyncProgressPhase
  done: number
  total: number
  detail: string
  bytesDone?: number
  bytesTotal?: number
  startedAt: number
  updatedAt: number
  cancelling: boolean
  controller: AbortController
}

export function createCloudSyncHandlers(deps: RouteDeps): RouteHandler[] {
  const dataRoot = assetRootOf(deps)
  const projectRootOf = (): string => {
    const raw = typeof deps.projectRoot === 'string' ? deps.projectRoot.trim() : ''
    return raw !== '' ? raw : join(dataRoot, 'projects')
  }
  const fetchFn = deps.cloudFetch
  const daemon = deps.cloudDaemon

  const activeTasks = new Map<string, ActiveSyncTask>()
  let taskSeq = 0

  const OVERVIEW_CACHE_TTL_MS = 60_000
  let overviewCache: { result: CloudOverviewResult; fetchedAt: number; cacheKey: string } | null = null
  let overviewInFlight: {
    cacheKey: string
    promise: Promise<{ result: CloudOverviewResult; fetchedAt: number }>
  } | null = null
  let overviewEpoch = 0

  const overviewCacheKeyOf = (st: OneDrivePublicStatus): string =>
    `${st.provider}|${st.obs?.endpoint ?? ''}|${st.obs?.bucket ?? ''}|${st.hwDrive?.clientId ?? ''}|${st.remoteRoot}`

  const invalidateOverviewCache = (): void => {
    overviewEpoch += 1
    overviewCache = null
    overviewInFlight = null
  }

  const getLatestActiveSnapshot = () => {
    let latest: ActiveSyncTask | null = null
    for (const t of activeTasks.values()) {
      latest = t
    }
    if (latest == null) return null
    return {
      id: latest.id,
      scope: latest.scope,
      action: latest.action,
      targetName: latest.targetName,
      phase: latest.phase,
      done: latest.done,
      total: latest.total,
      detail: latest.detail,
      ...(latest.bytesDone !== undefined ? { bytesDone: latest.bytesDone } : {}),
      ...(latest.bytesTotal !== undefined ? { bytesTotal: latest.bytesTotal } : {}),
      startedAt: latest.startedAt,
      updatedAt: latest.updatedAt,
      cancelling: latest.cancelling,
    }
  }

  const runTrackedSync = async <T>(
    meta: { scope: 'project' | 'assets'; action: 'push' | 'pull'; targetName: string },
    fn: (ctx: { onProgress: (p: SyncProgressEvent) => void; signal: AbortSignal }) => Promise<T>,
  ): Promise<T> => {
    taskSeq += 1
    const now = Date.now()
    const id = `sync-${now}-${taskSeq}`
    const controller = new AbortController()
    const task: ActiveSyncTask = {
      id,
      scope: meta.scope,
      action: meta.action,
      targetName: meta.targetName,
      phase: 'scanning',
      done: 0,
      total: 1,
      detail: '正在扫描并比对指纹…',
      startedAt: now,
      updatedAt: now,
      cancelling: false,
      controller,
    }
    activeTasks.set(id, task)
    daemon?.beginManualSync()
    try {
      return await fn({
        signal: controller.signal,
        onProgress: (p) => {
          task.phase = p.phase
          task.done = p.done
          task.total = p.total
          task.detail = p.detail ?? ''
          task.bytesDone = p.bytesDone
          task.bytesTotal = p.bytesTotal
          task.updatedAt = Date.now()
        },
      })
    } finally {
      activeTasks.delete(id)
      daemon?.endManualSync()
    }
  }

  return [
    {
      match: (method, sub) => method === 'GET' && sub === '/cloud/status',
      run: (_req, res) => {
        const st = getCloudStatus(deps.stateDir)
        return sendJson(res, 200, {
          ok: true,
          provider: st.provider,
          clientId: st.clientId,
          remoteRoot: st.remoteRoot,
          proxyUrl: st.proxyUrl,
          autoSync: st.autoSync,
          connected: st.connected,
          account: st.account,
          obs: st.obs,
          hwDrive: st.hwDrive,
          updatedAt: st.updatedAt,
        })
      },
    },
    {
      match: (method, sub) => method === 'GET' && sub === '/cloud/auto-state',
      run: (_req, res) => {
        const activeSnap = getLatestActiveSnapshot()
        const manualAction = activeSnap != null
          ? `${activeSnap.action === 'push' ? '正在推送' : '正在拉取'}「${activeSnap.targetName}」…`
          : null
        if (daemon != null) {
          const ds = daemon.getState()
          return sendJson(res, 200, {
            ok: true,
            ...ds,
            syncing: ds.syncing || activeSnap != null,
            currentAction: ds.currentAction || manualAction,
          })
        }
        const st = getCloudStatus(deps.stateDir)
        return sendJson(res, 200, {
          ok: true,
          provider: st.provider,
          connected: st.connected,
          autoSync: st.autoSync,
          syncing: activeSnap != null,
          currentAction: manualAction,
          lastSyncAt: null,
          lastError: null,
          pendingProjects: [],
          pendingAssets: false,
          conflicts: [],
          lastPullSeq: 0,
          lastPulledProjects: [],
          lastPullAssetsAt: null,
          lastPushAt: null,
          lastPushedSummary: null,
        })
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/cloud/config',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        try {
          const provider = typeof body.provider === 'string' ? (body.provider as CloudProviderId) : undefined
          const clientId = typeof body.clientId === 'string' ? body.clientId : undefined
          const remoteRoot = typeof body.remoteRoot === 'string' ? body.remoteRoot : undefined
          const proxyUrl = typeof body.proxyUrl === 'string' ? body.proxyUrl : undefined
          const autoSync = typeof body.autoSync === 'boolean' ? body.autoSync : undefined
          const rawObs = body.obs != null && typeof body.obs === 'object' && !Array.isArray(body.obs)
            ? body.obs as Record<string, unknown>
            : undefined
          const obs = rawObs != null
            ? {
                ...(typeof rawObs.endpoint === 'string' ? { endpoint: rawObs.endpoint } : {}),
                ...(typeof rawObs.bucket === 'string' ? { bucket: rawObs.bucket } : {}),
                ...(typeof rawObs.accessKeyId === 'string' ? { accessKeyId: rawObs.accessKeyId } : {}),
                ...(typeof rawObs.secretAccessKey === 'string' ? { secretAccessKey: rawObs.secretAccessKey } : {}),
              }
            : undefined
          const rawHwDrive = body.hwDrive != null && typeof body.hwDrive === 'object' && !Array.isArray(body.hwDrive)
            ? body.hwDrive as Record<string, unknown>
            : undefined
          const hwDrive = rawHwDrive != null
            ? {
                ...(typeof rawHwDrive.clientId === 'string' ? { clientId: rawHwDrive.clientId } : {}),
                ...(typeof rawHwDrive.clientSecret === 'string' ? { clientSecret: rawHwDrive.clientSecret } : {}),
                ...(typeof rawHwDrive.redirectUri === 'string' ? { redirectUri: rawHwDrive.redirectUri } : {}),
                ...(typeof rawHwDrive.domain === 'string' ? { domain: rawHwDrive.domain } : {}),
              }
            : undefined
          const st = saveCloudConfig(deps.stateDir, { provider, clientId, remoteRoot, proxyUrl, autoSync, obs, hwDrive })
          invalidateOverviewCache()
          daemon?.onConfigChanged()
          return sendJson(res, 200, { ok: true, ...st })
        } catch (e) {
          return sendCloudError(res, e, '保存云同步配置失败')
        }
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/cloud/obs/connect',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        try {
          const endpoint = typeof body.endpoint === 'string' ? body.endpoint : undefined
          const bucket = typeof body.bucket === 'string' ? body.bucket : undefined
          const accessKeyId = typeof body.accessKeyId === 'string' ? body.accessKeyId : undefined
          const secretAccessKey = typeof body.secretAccessKey === 'string' ? body.secretAccessKey : undefined
          const remoteRoot = typeof body.remoteRoot === 'string' ? body.remoteRoot : undefined
          const proxyUrl = typeof body.proxyUrl === 'string' ? body.proxyUrl : undefined
          const st = await connectHuaweiObs(
            deps.stateDir,
            { endpoint, bucket, accessKeyId, secretAccessKey, remoteRoot, proxyUrl },
            fetchFn,
          )
          invalidateOverviewCache()
          daemon?.onConfigChanged()
          return sendJson(res, 200, { ok: true, ...st })
        } catch (e) {
          return sendCloudError(res, e, '连接华为云 OBS 失败')
        }
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/cloud/hwdrive/auth/start',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        try {
          const prev = readAuthConfig(deps.stateDir)
          const clientId = (typeof body.clientId === 'string' ? body.clientId : (prev.hwDrive?.clientId ?? '')).trim()
          if (clientId === '') {
            throw new CloudSyncError('请先填写华为云空间应用 Client ID', 'INVALID_HWDRIVE_CONFIG', 400)
          }
          const clientSecret = typeof body.clientSecret === 'string' && body.clientSecret !== ''
            ? body.clientSecret
            : (prev.hwDrive?.clientSecret ?? '')
          if (clientSecret === '') {
            throw new CloudSyncError('请先填写华为云空间应用 Client Secret', 'INVALID_HWDRIVE_CONFIG', 400)
          }
          const redirectUri = normalizeHwDriveRedirectUri(
            typeof body.redirectUri === 'string' ? body.redirectUri : prev.hwDrive?.redirectUri,
          )
          const remoteRoot = typeof body.remoteRoot === 'string' ? body.remoteRoot : undefined
          const proxyUrl = typeof body.proxyUrl === 'string' ? body.proxyUrl : undefined

          saveCloudConfig(deps.stateDir, {
            ...(remoteRoot !== undefined ? { remoteRoot } : {}),
            ...(proxyUrl !== undefined ? { proxyUrl } : {}),
            hwDrive: { clientId, clientSecret, redirectUri },
          })

          const state = randomBytes(16).toString('hex')
          const authUrl = buildHwDriveAuthorizeUrl({ clientId, redirectUri, state })
          const listener = await startHwDriveLoopbackListener({
            redirectUri,
            expectedState: state,
            onCode: async (code) => {
              await exchangeHwDriveAuthCode(deps.stateDir, {
                code,
                clientId,
                clientSecret,
                redirectUri,
                remoteRoot,
                proxyUrl,
              }, fetchFn)
              invalidateOverviewCache()
              daemon?.onConfigChanged()
            },
          })

          return sendJson(res, 200, {
            ok: true,
            authUrl,
            state,
            redirectUri,
            localCallbackActive: listener.active,
          })
        } catch (e) {
          return sendCloudError(res, e, '启动华为云空间授权失败')
        }
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/cloud/hwdrive/auth/exchange',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        try {
          const codeOrUrl = typeof body.codeOrUrl === 'string'
            ? body.codeOrUrl
            : (typeof body.code === 'string' ? body.code : '')
          const expectedState = typeof body.state === 'string' && body.state.trim() !== ''
            ? body.state.trim()
            : undefined
          const clientId = typeof body.clientId === 'string' ? body.clientId : undefined
          const clientSecret = typeof body.clientSecret === 'string' ? body.clientSecret : undefined
          const redirectUri = typeof body.redirectUri === 'string' ? body.redirectUri : undefined
          const remoteRoot = typeof body.remoteRoot === 'string' ? body.remoteRoot : undefined
          const proxyUrl = typeof body.proxyUrl === 'string' ? body.proxyUrl : undefined

          const st = await exchangeHwDriveAuthCode(
            deps.stateDir,
            {
              codeOrUrl,
              expectedState,
              clientId,
              clientSecret,
              redirectUri,
              remoteRoot,
              proxyUrl,
            },
            fetchFn,
          )
          invalidateOverviewCache()
          daemon?.onConfigChanged()
          return sendJson(res, 200, { ok: true, ...st })
        } catch (e) {
          return sendCloudError(res, e, '华为云空间授权换取令牌失败')
        }
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/cloud/auth/start',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        try {
          const clientId = typeof body.clientId === 'string' ? body.clientId : undefined
          const remoteRoot = typeof body.remoteRoot === 'string' ? body.remoteRoot : undefined
          const proxyUrl = typeof body.proxyUrl === 'string' ? body.proxyUrl : undefined
          const result = await startDeviceLogin(deps.stateDir, { clientId, remoteRoot, proxyUrl }, fetchFn)
          return sendJson(res, 200, { ok: true, ...result })
        } catch (e) {
          return sendCloudError(res, e, '启动 OneDrive 登录失败')
        }
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/cloud/auth/poll',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const deviceCode = typeof body.deviceCode === 'string' ? body.deviceCode.trim() : ''
        if (deviceCode === '') return sendErr(res, 400, '缺少 deviceCode')
        try {
          const clientId = typeof body.clientId === 'string' ? body.clientId : undefined
          const remoteRoot = typeof body.remoteRoot === 'string' ? body.remoteRoot : undefined
          const result = await pollDeviceLogin(deps.stateDir, { clientId, deviceCode, remoteRoot }, fetchFn)
          if (result.status === 'connected') {
            invalidateOverviewCache()
            daemon?.onConfigChanged()
          }
          return sendJson(res, 200, { ok: true, ...result })
        } catch (e) {
          return sendCloudError(res, e, '轮询 OneDrive 授权失败')
        }
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/cloud/auth/logout',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        try {
          const st = disconnectCloud(deps.stateDir)
          invalidateOverviewCache()
          daemon?.onConfigChanged()
          return sendJson(res, 200, { ok: true, ...st })
        } catch (e) {
          return sendCloudError(res, e, '断开云端连接失败')
        }
      },
    },
    {
      match: (method, sub) => method === 'GET' && sub === '/cloud/overview',
      run: async (_req, res, u) => {
        try {
          const forceRefresh = u.searchParams.get('refresh') === '1' || u.searchParams.get('refresh') === 'true'
          const curStatus = getCloudStatus(deps.stateDir)
          const cacheKey = overviewCacheKeyOf(curStatus)

          if (
            !forceRefresh
            && overviewCache != null
            && overviewCache.cacheKey === cacheKey
            && (Date.now() - overviewCache.fetchedAt) < OVERVIEW_CACHE_TTL_MS
          ) {
            return sendJson(res, 200, {
              ok: true,
              ...overviewCache.result,
              cached: true,
              fetchedAt: new Date(overviewCache.fetchedAt).toISOString(),
            })
          }

          let flight = overviewInFlight
          if (flight == null || flight.cacheKey !== cacheKey) {
            const startEpoch = overviewEpoch
            const promise = getCloudOverview({
              stateDir: deps.stateDir,
              dataRoot,
              projectRoot: projectRootOf(),
              fetchFn,
            }).then((result) => {
              const fetchedAt = Date.now()
              if (overviewEpoch === startEpoch) {
                overviewCache = { result, fetchedAt, cacheKey }
              }
              return { result, fetchedAt }
            }).finally(() => {
              if (overviewInFlight?.promise === promise) {
                overviewInFlight = null
              }
            })
            flight = { cacheKey, promise }
            overviewInFlight = flight
          }

          const { result, fetchedAt } = await flight.promise
          return sendJson(res, 200, {
            ok: true,
            ...result,
            cached: false,
            fetchedAt: new Date(fetchedAt).toISOString(),
          })
        } catch (e) {
          return sendCloudError(res, e, '获取云同步总览失败')
        }
      },
    },
    {
      match: (method, sub) => method === 'GET' && sub === '/cloud/progress',
      run: (_req, res) => {
        return sendJson(res, 200, { ok: true, active: getLatestActiveSnapshot() })
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/cloud/sync-now',
      run: (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const triggered = daemon != null ? daemon.triggerSyncNow() : false
        return sendJson(res, 200, {
          ok: true,
          triggered,
          state: daemon != null ? daemon.getState() : null,
        })
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/cloud/cancel',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        const taskId = body != null && typeof body.taskId === 'string' ? body.taskId.trim() : ''
        const cancelledIds: string[] = []
        if (taskId !== '') {
          const t = activeTasks.get(taskId)
          if (t != null) {
            t.cancelling = true
            t.detail = '正在取消同步…'
            t.updatedAt = Date.now()
            t.controller.abort()
            cancelledIds.push(t.id)
          }
        } else {
          for (const t of activeTasks.values()) {
            t.cancelling = true
            t.detail = '正在取消同步…'
            t.updatedAt = Date.now()
            t.controller.abort()
            cancelledIds.push(t.id)
          }
        }
        return sendJson(res, 200, {
          ok: true,
          cancelled: cancelledIds.length > 0,
          cancelledIds,
        })
      },
    },
    {
      match: (method, sub) => method === 'GET' && sub === '/cloud/project/check',
      run: async (_req, res, u) => {
        const st = getCloudStatus(deps.stateDir)
        if (!st.connected) {
          return sendJson(res, 200, { ok: true, connected: false, autoSync: st.autoSync })
        }
        const rawProject = (u.searchParams.get('project') ?? u.searchParams.get('dialog') ?? '').trim()
        const rawName = (u.searchParams.get('projectName') ?? '').trim()
        let projectDir = ''
        let projectName = rawName
        if (rawProject !== '') {
          if (isUncPath(rawProject) || !isAbsolute(rawProject)) {
            return sendErr(res, 400, 'project 必须是本地绝对路径')
          }
          projectDir = resolve(rawProject)
          if (projectName === '') projectName = basename(projectDir)
        } else if (rawName !== '') {
          if (rawName === '.' || rawName === '..' || rawName.includes('..') || /[\\/]/.test(rawName)) {
            return sendErr(res, 400, '项目名称非法：' + rawName)
          }
          const root = resolve(projectRootOf())
          projectDir = resolve(root, rawName)
          if (!isInsideDir(root, projectDir)) {
            return sendErr(res, 400, '项目路径越界：' + rawName)
          }
        } else {
          return sendErr(res, 400, '需要 projectName 或 project')
        }

        try {
          const checked = await checkProjectCloudStatus(deps.stateDir, projectDir, fetchFn, projectName)
          return sendJson(res, 200, { ok: true, connected: true, autoSync: st.autoSync, ...checked })
        } catch (e) {
          return sendCloudError(res, e, '检查项目云端同步状态失败')
        }
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/cloud/project/push',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')

        const rawProject = typeof body.project === 'string' && body.project.trim() !== ''
          ? body.project.trim()
          : (typeof body.dialog === 'string' && body.dialog.trim() !== '' ? body.dialog.trim() : '')
        const rawName = typeof body.projectName === 'string' ? body.projectName.trim() : ''

        let projectDir = ''
        let projectName = rawName
        if (rawProject !== '') {
          if (isUncPath(rawProject) || !isAbsolute(rawProject)) {
            return sendErr(res, 400, 'project 必须是本地绝对路径')
          }
          projectDir = resolve(rawProject)
          if (projectName === '') projectName = basename(projectDir)
        } else if (rawName !== '') {
          if (rawName === '.' || rawName === '..' || rawName.includes('..') || /[\\/]/.test(rawName)) {
            return sendErr(res, 400, '项目名称非法：' + rawName)
          }
          const root = resolve(projectRootOf())
          projectDir = resolve(root, rawName)
          if (!isInsideDir(root, projectDir)) {
            return sendErr(res, 400, '项目路径越界：' + rawName)
          }
        } else {
          return sendErr(res, 400, '需要 projectName 或 project')
        }

        try {
          const result = await runTrackedSync(
            { scope: 'project', action: 'push', targetName: projectName },
            ({ onProgress, signal }) => pushProject({
              stateDir: deps.stateDir,
              projectDir,
              projectName,
              force: body.force === true,
              fetchFn,
              onProgress,
              signal,
            }),
          )
          if (!result.ok) return sendConflict(res, result)
          invalidateOverviewCache()
          daemon?.onManualSyncResult({
            scope: 'project',
            action: 'push',
            name: result.projectName,
            projectDir: result.projectDir,
          })
          return sendJson(res, 200, result)
        } catch (e) {
          return sendCloudError(res, e, '推送项目到云端失败')
        }
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/cloud/project/pull',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const projectName = typeof body.projectName === 'string' ? body.projectName.trim() : ''
        if (projectName === '') return sendErr(res, 400, '需要 projectName')
        if (projectName === '.' || projectName === '..' || projectName.includes('..') || /[\\/]/.test(projectName)) {
          return sendErr(res, 400, '项目名称非法：' + projectName)
        }
        try {
          const result = await runTrackedSync(
            { scope: 'project', action: 'pull', targetName: projectName },
            ({ onProgress, signal }) => pullProject({
              stateDir: deps.stateDir,
              projectRoot: projectRootOf(),
              projectName,
              force: body.force === true,
              fetchFn,
              onProgress,
              signal,
            }),
          )
          if (!result.ok) return sendConflict(res, result)
          invalidateOverviewCache()
          try { rememberProject(deps.stateDir, result.projectDir, result.projectName) } catch { /* ignore */ }
          invalidateStateSnapshot(result.projectDir)
          daemon?.onManualSyncResult({
            scope: 'project',
            action: 'pull',
            name: result.projectName,
            projectDir: result.projectDir,
          })
          return sendJson(res, 200, result)
        } catch (e) {
          return sendCloudError(res, e, '从云端拉取项目失败')
        }
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/cloud/project/delete',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const rawProject = typeof body.project === 'string' && body.project.trim() !== ''
          ? body.project.trim()
          : (typeof body.dialog === 'string' && body.dialog.trim() !== '' ? body.dialog.trim() : '')
        const rawName = typeof body.projectName === 'string' ? body.projectName.trim() : ''

        let projectDir = ''
        let projectName = rawName
        if (rawProject !== '') {
          if (isUncPath(rawProject) || !isAbsolute(rawProject)) {
            return sendErr(res, 400, 'project 必须是本地绝对路径')
          }
          projectDir = resolve(rawProject)
          if (projectName === '') projectName = basename(projectDir)
        }
        if (projectName === '') {
          return sendErr(res, 400, '需要 projectName 或 project')
        }
        if (projectName === '.' || projectName === '..' || projectName.includes('..') || /[\\/]/.test(projectName)) {
          return sendErr(res, 400, '项目名称非法：' + projectName)
        }
        if (projectDir === '') {
          const root = resolve(projectRootOf())
          const candidate = resolve(root, projectName)
          if (isInsideDir(root, candidate)) projectDir = candidate
        }

        daemon?.beginManualSync()
        try {
          const result = await deleteRemoteProject({
            stateDir: deps.stateDir,
            projectName,
            ...(projectDir !== '' ? { projectDir } : {}),
            fetchFn,
          })
          invalidateOverviewCache()
          daemon?.onManualSyncResult({
            scope: 'project',
            action: 'delete_remote',
            name: result.projectName,
            ...(projectDir !== '' ? { projectDir } : {}),
          })
          deps.log('cloud project delete ' + result.remotePath + ' deleted=' + String(result.deleted))
          return sendJson(res, 200, result)
        } catch (e) {
          return sendCloudError(res, e, '删除云端项目失败')
        } finally {
          daemon?.endManualSync()
        }
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/cloud/assets/push',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        try {
          const result = await runTrackedSync(
            { scope: 'assets', action: 'push', targetName: '全局资产库' },
            ({ onProgress, signal }) => pushAssets({
              stateDir: deps.stateDir,
              dataRoot,
              force: body.force === true,
              fetchFn,
              onProgress,
              signal,
            }),
          )
          if (!result.ok) return sendConflict(res, result)
          invalidateOverviewCache()
          daemon?.onManualSyncResult({ scope: 'assets', action: 'push' })
          return sendJson(res, 200, result)
        } catch (e) {
          return sendCloudError(res, e, '推送全局资产库失败')
        }
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/cloud/assets/pull',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        try {
          const result = await runTrackedSync(
            { scope: 'assets', action: 'pull', targetName: '全局资产库' },
            ({ onProgress, signal }) => pullAssets({
              stateDir: deps.stateDir,
              dataRoot,
              force: body.force === true,
              fetchFn,
              onProgress,
              signal,
            }),
          )
          if (!result.ok) return sendConflict(res, result)
          invalidateOverviewCache()
          invalidateDialogsCache()
          invalidateScenariosCache()
          daemon?.onManualSyncResult({ scope: 'assets', action: 'pull' })
          return sendJson(res, 200, result)
        } catch (e) {
          return sendCloudError(res, e, '拉取全局资产库失败')
        }
      },
    },
  ]
}
