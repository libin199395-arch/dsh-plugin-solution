/**
 * 多云会话解析与统一远端原语分发层（adapter 层）：
 * 透明路由 Microsoft OneDrive（Graph API）与华为云 OBS（REST API + V2 签名）。
 */
import { existsSync, statSync } from 'node:fs'
import { basename, resolve } from 'node:path'
import { safeNamePart } from '../cover.js'
import {
  assertNotAborted,
  type CloudProviderId,
  CloudSyncError,
  deleteRemoteFile,
  downloadFile,
  encodeGraphPath,
  ensureValidAccessToken,
  type FetchFn,
  formatGraphError,
  GRAPH_BASE,
  listRemoteFolder,
  type LocalSyncState,
  normalizeObsEndpoint,
  normalizeProxyUrl,
  normalizeRemoteRoot,
  type ObsAuthConfig,
  type OneDriveAuthConfig,
  type OneDrivePublicStatus,
  parseSyncManifestBuffer,
  type ProjectCloudCheckResult,
  projectSyncStatePath,
  readAuthConfig,
  readBoardVersionOf,
  readLocalSyncStateFile,
  type RemoteDriveItem,
  requestWithRetry,
  SYNC_MANIFEST_NAME,
  type SyncManifest,
  type SyncStatus,
  toPublicStatus,
  uploadFile,
  validateObsBucket,
  validateProjectName,
  writeAuthFile,
} from './auth-transport.js'
import {
  obsDeleteFile,
  obsDeletePrefix,
  obsDownloadFile,
  obsListFolder,
  obsRenamePrefix,
  obsUploadFile,
  verifyObsConnection,
} from './obs-transport.js'

export type CloudSession =
  | { provider: 'onedrive'; token: string; remoteRoot: string; proxyUrl?: string }
  | { provider: 'huawei-obs'; obs: ObsAuthConfig; remoteRoot: string; proxyUrl?: string }

export interface CloudTargetDescriptor {
  provider: CloudProviderId
  obsBucket?: string
}

export interface ConnectHuaweiObsInput {
  endpoint?: string
  bucket?: string
  accessKeyId?: string
  secretAccessKey?: string
  remoteRoot?: string
  proxyUrl?: string
  retryDelayMs?: number
}

export interface CloudRenameFolderResult {
  ok: boolean
  renamed?: boolean
  skipped?: boolean
  reason?: 'remote_not_found'
  conflict?: boolean
  error?: string
}

export function sessionTargetOf(session: CloudSession): CloudTargetDescriptor {
  return session.provider === 'huawei-obs'
    ? { provider: 'huawei-obs', obsBucket: session.obs.bucket }
    : { provider: 'onedrive' }
}

/** 校验本地 sync-state.json 基线是否属于当前激活的云目标（防跨云盘 / 跨桶基线串台） */
export function isLocalSyncStateForTarget(
  state: LocalSyncState | null,
  target: { provider: CloudProviderId; obsBucket?: string },
): boolean {
  if (state == null) return false
  const stateProvider: CloudProviderId = state.provider === 'huawei-obs' ? 'huawei-obs' : 'onedrive'
  const stateBucket = stateProvider === 'huawei-obs' ? (state.obsBucket ?? '') : ''
  const targetBucket = target.provider === 'huawei-obs' ? (target.obsBucket ?? '') : ''
  return stateProvider === target.provider && stateBucket === targetBucket
}

export function readLocalSyncStateForTarget(
  file: string,
  target: { provider: CloudProviderId; obsBucket?: string },
): LocalSyncState | null {
  const state = readLocalSyncStateFile(file)
  return isLocalSyncStateForTarget(state, target) ? state : null
}

export function computeProjectSyncStatus(
  hasLocal: boolean,
  hasRemote: boolean,
  localVersion: number,
  remoteManifest: SyncManifest | null,
  localState: LocalSyncState | null,
): SyncStatus {
  if (hasLocal && !hasRemote) return 'local_only'
  if (!hasLocal && hasRemote) return 'remote_only'
  if (!hasLocal && !hasRemote) return 'synced'
  const remoteVersion = remoteManifest?.boardVersion ?? 0
  const remoteUpdatedAt = remoteManifest?.updatedAt ?? ''
  if (localState == null) return 'conflict'
  const localAhead = localVersion > localState.baseBoardVersion
  const remoteAhead = remoteVersion > localState.baseBoardVersion
    || (remoteUpdatedAt !== '' && localState.remoteUpdatedAt !== '' && remoteUpdatedAt !== localState.remoteUpdatedAt)
  if (localAhead && remoteAhead) return 'conflict'
  if (localAhead) return 'local_ahead'
  if (remoteAhead) return 'remote_ahead'
  return 'synced'
}

/**
 * 校验并连接华为云 OBS：
 *  - 校验 endpoint / bucket / accessKeyId / secretAccessKey（支持复用已保存 secretAccessKey）；
 *  - 可选同时保存 remoteRoot / proxyUrl；
 *  - 发起实时连通测试 `verifyObsConnection`，通过后原子落盘 `provider: 'huawei-obs'` 与 `obs.verifiedAt`（保留 OneDrive 配置）。
 */
export async function connectHuaweiObs(
  stateDir: string,
  input: ConnectHuaweiObsInput,
  fetchFn?: FetchFn,
): Promise<OneDrivePublicStatus> {
  const prev = readAuthConfig(stateDir)
  const rawEndpoint = input.endpoint !== undefined ? input.endpoint : (prev.obs?.endpoint ?? '')
  const rawBucket = input.bucket !== undefined ? input.bucket : (prev.obs?.bucket ?? '')
  const endpoint = normalizeObsEndpoint(rawEndpoint)
  const bucket = validateObsBucket(rawBucket)
  const accessKeyId = (input.accessKeyId !== undefined ? String(input.accessKeyId) : (prev.obs?.accessKeyId ?? '')).trim()
  if (accessKeyId === '') {
    throw new CloudSyncError('请填写华为云 OBS Access Key ID', 'INVALID_OBS_CONFIG', 400)
  }
  const secretAccessKey = input.secretAccessKey !== undefined && input.secretAccessKey !== ''
    ? String(input.secretAccessKey)
    : (prev.obs?.secretAccessKey ?? '')
  if (secretAccessKey === '') {
    throw new CloudSyncError('请填写华为云 OBS Secret Access Key', 'INVALID_OBS_CONFIG', 400)
  }

  const remoteRoot = input.remoteRoot !== undefined ? normalizeRemoteRoot(input.remoteRoot) : prev.remoteRoot
  const proxyUrl = input.proxyUrl !== undefined ? normalizeProxyUrl(input.proxyUrl) : (prev.proxyUrl ?? '')
  const candidateObs: ObsAuthConfig = {
    endpoint,
    bucket,
    accessKeyId,
    secretAccessKey,
  }

  await verifyObsConnection(candidateObs, {
    fetchFn,
    proxyUrl,
    baseDelayMs: input.retryDelayMs ?? (fetchFn != null ? 0 : undefined),
  })

  const nowIso = new Date().toISOString()
  const next: OneDriveAuthConfig = {
    ...prev,
    provider: 'huawei-obs',
    remoteRoot,
    ...(proxyUrl !== '' ? { proxyUrl } : { proxyUrl: undefined }),
    obs: {
      ...candidateObs,
      verifiedAt: nowIso,
    },
    updatedAt: nowIso,
  }
  writeAuthFile(stateDir, next)
  return toPublicStatus(next)
}

/** 解析当前激活的云同步会话（OneDrive 自动续期 Token，华为云 OBS 校验已验证凭据） */
export async function resolveCloudSession(
  stateDir: string,
  fetchFn?: FetchFn,
  retryDelayMs?: number,
  signal?: AbortSignal,
): Promise<CloudSession> {
  assertNotAborted(signal)
  const cfg = readAuthConfig(stateDir)
  if (cfg.provider === 'huawei-obs') {
    const obs = cfg.obs
    if (!obs?.endpoint || !obs.bucket || !obs.accessKeyId || !obs.secretAccessKey || !obs.verifiedAt) {
      throw new CloudSyncError('尚未连接华为云 OBS，请先配置凭据并完成连接测试', 'CLOUD_NOT_CONNECTED', 401)
    }
    return {
      provider: 'huawei-obs',
      obs,
      remoteRoot: cfg.remoteRoot,
      ...(cfg.proxyUrl ? { proxyUrl: cfg.proxyUrl } : {}),
    }
  }
  const token = await ensureValidAccessToken(stateDir, fetchFn, retryDelayMs, signal)
  const latest = readAuthConfig(stateDir)
  return {
    provider: 'onedrive',
    token,
    remoteRoot: latest.remoteRoot,
    ...(latest.proxyUrl ? { proxyUrl: latest.proxyUrl } : {}),
  }
}

export async function cloudUploadFile(
  session: CloudSession,
  remotePath: string,
  buf: Buffer | Uint8Array | string,
  fetchFn?: FetchFn,
  baseDelayMs?: number,
  signal?: AbortSignal,
): Promise<{ size: number; id?: string; etag?: string }> {
  if (session.provider === 'huawei-obs') {
    return obsUploadFile(session.obs, remotePath, buf, {
      fetchFn,
      proxyUrl: session.proxyUrl,
      baseDelayMs,
      signal,
    })
  }
  return uploadFile(session.token, remotePath, buf, fetchFn, session.proxyUrl, baseDelayMs, signal)
}

export async function cloudDownloadFile(
  session: CloudSession,
  remotePath: string,
  fetchFn?: FetchFn,
  baseDelayMs?: number,
  signal?: AbortSignal,
): Promise<Buffer | null> {
  if (session.provider === 'huawei-obs') {
    return obsDownloadFile(session.obs, remotePath, {
      fetchFn,
      proxyUrl: session.proxyUrl,
      baseDelayMs,
      signal,
    })
  }
  return downloadFile(session.token, remotePath, fetchFn, session.proxyUrl, baseDelayMs, signal)
}

export async function cloudDeleteFile(
  session: CloudSession,
  remotePath: string,
  fetchFn?: FetchFn,
  baseDelayMs?: number,
  signal?: AbortSignal,
): Promise<boolean> {
  if (session.provider === 'huawei-obs') {
    return obsDeleteFile(session.obs, remotePath, {
      fetchFn,
      proxyUrl: session.proxyUrl,
      baseDelayMs,
      signal,
    })
  }
  return deleteRemoteFile(session.token, remotePath, fetchFn, session.proxyUrl, baseDelayMs, signal)
}

export async function cloudListFolder(
  session: CloudSession,
  remotePath: string,
  fetchFn?: FetchFn,
  baseDelayMs?: number,
  signal?: AbortSignal,
): Promise<RemoteDriveItem[] | null> {
  if (session.provider === 'huawei-obs') {
    return obsListFolder(session.obs, remotePath, {
      fetchFn,
      proxyUrl: session.proxyUrl,
      baseDelayMs,
      signal,
    })
  }
  return listRemoteFolder(session.token, remotePath, fetchFn, session.proxyUrl, baseDelayMs)
}

export async function cloudFetchRemoteManifest(
  session: CloudSession,
  scopeRemotePath: string,
  fetchFn?: FetchFn,
  signal?: AbortSignal,
  baseDelayMs?: number,
): Promise<SyncManifest | null> {
  const buf = await cloudDownloadFile(
    session,
    `${scopeRemotePath}/${SYNC_MANIFEST_NAME}`,
    fetchFn,
    baseDelayMs,
    signal,
  )
  return parseSyncManifestBuffer(buf)
}

export async function cloudDeleteFolder(
  session: CloudSession,
  remoteDirPath: string,
  fetchFn?: FetchFn,
  baseDelayMs?: number,
  signal?: AbortSignal,
): Promise<boolean> {
  if (session.provider === 'huawei-obs') {
    return obsDeletePrefix(session.obs, remoteDirPath, {
      fetchFn,
      proxyUrl: session.proxyUrl,
      baseDelayMs,
      signal,
    })
  }
  return deleteRemoteFile(session.token, remoteDirPath, fetchFn, session.proxyUrl, baseDelayMs, signal)
}

export async function cloudRenameFolder(
  session: CloudSession,
  oldDirPath: string,
  newDirPath: string,
  fetchFn?: FetchFn,
  baseDelayMs?: number,
  signal?: AbortSignal,
): Promise<CloudRenameFolderResult> {
  if (session.provider === 'huawei-obs') {
    return obsRenamePrefix(session.obs, oldDirPath, newDirPath, {
      fetchFn,
      proxyUrl: session.proxyUrl,
      baseDelayMs,
      signal,
    })
  }
  assertNotAborted(signal)
  const cleanNew = newDirPath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
  const newName = cleanNew.split('/').pop() ?? ''
  if (newName === '') {
    throw new CloudSyncError('目标目录名称不能为空', 'INVALID_REMOTE_PATH', 400)
  }
  const encodedOldRemotePath = encodeGraphPath(oldDirPath)
  const url = `${GRAPH_BASE}/me/drive/root:/${encodedOldRemotePath}`
  const res = await requestWithRetry(
    url,
    {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${session.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ name: newName }),
    },
    fetchFn,
    baseDelayMs,
    session.proxyUrl,
    signal,
  )
  if (res.status === 200 || res.ok) {
    return { ok: true, renamed: true }
  }
  if (res.status === 404) {
    return { ok: true, skipped: true, reason: 'remote_not_found' }
  }
  if (res.status === 409) {
    return { ok: false, conflict: true, error: '云盘中已存在同名目录，请前往云同步检查' }
  }
  throw await formatGraphError(res, '云盘目录重命名')
}

/**
 * 极轻量单项目云端状态检查：仅发起 1 次 GET 读取远端 `<remoteRoot>/projects/<项目名>/.sync-manifest.json`，
 * 不扫描其他项目与资产库，对比本地 board.version 与 sync-state.json 的 baseBoardVersion（按当前激活云目标隔离基线）。
 */
export async function checkProjectCloudStatus(
  stateDir: string,
  projectDir: string,
  fetchFn?: FetchFn,
  projectNameOverride?: string,
): Promise<ProjectCloudCheckResult> {
  const dir = resolve(projectDir)
  const localDirExists = existsSync(dir) && statSync(dir).isDirectory()
  const boardInfo = localDirExists
    ? readBoardVersionOf(dir)
    : { version: 0, displayName: basename(dir), hasBoard: false }
  const hasLocal = localDirExists && boardInfo.hasBoard

  const rawName = (projectNameOverride ?? '').trim() || basename(dir)
  const projectName = validateProjectName(safeNamePart(rawName) || rawName)

  const session = await resolveCloudSession(stateDir, fetchFn)
  const localState = localDirExists
    ? readLocalSyncStateForTarget(projectSyncStatePath(dir), sessionTargetOf(session))
    : null
  const scopeRemotePath = `${session.remoteRoot}/projects/${projectName}`
  const remoteManifest = await cloudFetchRemoteManifest(session, scopeRemotePath, fetchFn)

  const status = computeProjectSyncStatus(
    hasLocal,
    remoteManifest != null,
    boardInfo.version,
    remoteManifest,
    localState,
  )

  return {
    projectName,
    status,
    localVersion: hasLocal ? boardInfo.version : null,
    remoteVersion: remoteManifest != null ? remoteManifest.boardVersion : null,
    baseVersion: localState?.baseBoardVersion ?? null,
    lastSyncAt: localState?.lastSyncAt || null,
    remoteUpdatedAt: remoteManifest?.updatedAt || null,
    remoteDeviceName: remoteManifest?.deviceName || null,
  }
}
