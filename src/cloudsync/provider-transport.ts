/**
 * 多云会话解析与统一远端原语分发层（adapter 层）：
 * 透明路由 Microsoft OneDrive（Graph API）与华为云 OBS（REST API + V2 签名）。
 */
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { safeNamePart } from '../cover.js'
import { writeFileAtomic } from '../fsretry.js'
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
  SYNC_MANIFEST_SCHEMA,
  type SyncManifest,
  type SyncStatus,
  toPublicStatus,
  uploadFile,
  validateObsBucket,
  validateProjectName,
  writeAuthFile,
} from './auth-transport.js'
import {
  encodeObsObjectKey,
  obsDeleteFile,
  obsDeletePrefix,
  obsDownloadFile,
  obsDownloadFileConditional,
  obsListFolder,
  obsRenamePrefix,
  type ObsRequestOptions,
  obsUploadFile,
  verifyObsConnection,
} from './obs-transport.js'
import {
  HWDRIVE_DEFAULT_DOMAIN,
  hwDriveDeleteFile,
  hwDriveDownloadFile,
  hwDriveListFolder,
  hwDriveRenameFolder,
  hwDriveUploadFile,
  refreshHwDriveAccessToken,
} from './hwdrive-transport.js'
import { recordObsTraffic } from './obs-billing.js'

/** 华为云 OBS `.sync-manifest.json` ETag 缓存上限（超出按最老条目逐出） */
export const OBS_MANIFEST_CACHE_MAX = 512

/** 华为云 OBS manifest ETag 持久化缓存文件名（位于 `<stateDir>/obs-manifest-cache.json`） */
export const OBS_MANIFEST_CACHE_FILE = 'obs-manifest-cache.json'

const OBS_MANIFEST_CACHE_SCHEMA = 1
const OBS_MANIFEST_CACHE_FLUSH_MS = 300

interface ObsManifestCacheEntry {
  etag: string
  manifest: SyncManifest
}

interface ObsManifestCacheStore {
  dir: string
  loaded: boolean
  dirty: boolean
  entries: Map<string, ObsManifestCacheEntry>
  timer: ReturnType<typeof setTimeout> | null
}

const obsManifestCacheStores = new Map<string, ObsManifestCacheStore>()
let obsManifestCacheBeforeExitHooked = false

function obsManifestStoreKey(stateDir: string | undefined): { key: string; dir: string } {
  const dir = typeof stateDir === 'string' ? stateDir.trim() : ''
  if (dir === '') return { key: '', dir: '' }
  const abs = resolve(dir)
  return { key: process.platform === 'win32' ? abs.toLowerCase() : abs, dir }
}

function isValidCachedManifest(raw: unknown): raw is SyncManifest {
  if (raw == null || typeof raw !== 'object' || Array.isArray(raw)) return false
  const obj = raw as Record<string, unknown>
  if (obj.schema !== SYNC_MANIFEST_SCHEMA) return false
  if (typeof obj.boardVersion !== 'number' || !Number.isFinite(obj.boardVersion)) return false
  if (typeof obj.updatedAt !== 'string') return false
  if (obj.files == null || typeof obj.files !== 'object' || Array.isArray(obj.files)) return false
  return true
}

function cloneSyncManifest(m: SyncManifest): SyncManifest {
  const files: SyncManifest['files'] = {}
  for (const [k, v] of Object.entries(m.files)) {
    files[k] = { ...v }
  }
  return { ...m, files }
}

function ensureObsManifestCacheBeforeExitHook(): void {
  if (obsManifestCacheBeforeExitHooked) return
  obsManifestCacheBeforeExitHooked = true
  try {
    process.once('beforeExit', () => {
      flushObsManifestCache()
    })
  } catch { /* ignore */ }
}

function ensureObsManifestStore(stateDir: string | undefined): ObsManifestCacheStore {
  const { key, dir } = obsManifestStoreKey(stateDir)
  let store = obsManifestCacheStores.get(key)
  if (store == null) {
    store = { dir, loaded: dir === '', dirty: false, entries: new Map(), timer: null }
    obsManifestCacheStores.set(key, store)
  }
  if (!store.loaded && store.dir !== '') {
    store.loaded = true
    try {
      const file = join(store.dir, OBS_MANIFEST_CACHE_FILE)
      if (existsSync(file)) {
        const raw: unknown = JSON.parse(readFileSync(file, 'utf8'))
        if (raw != null && typeof raw === 'object' && !Array.isArray(raw)) {
          const obj = raw as { schema?: unknown; entries?: unknown }
          if (obj.schema === OBS_MANIFEST_CACHE_SCHEMA && obj.entries != null && typeof obj.entries === 'object' && !Array.isArray(obj.entries)) {
            for (const [k, v] of Object.entries(obj.entries as Record<string, unknown>)) {
              if (k === '' || v == null || typeof v !== 'object' || Array.isArray(v)) continue
              const rec = v as { etag?: unknown; manifest?: unknown }
              const etag = typeof rec.etag === 'string' ? rec.etag.trim() : ''
              if (etag === '' || !isValidCachedManifest(rec.manifest)) continue
              while (store.entries.size >= OBS_MANIFEST_CACHE_MAX) {
                const oldest = store.entries.keys().next().value
                if (oldest === undefined) break
                store.entries.delete(oldest)
              }
              store.entries.set(k, { etag, manifest: cloneSyncManifest(rec.manifest) })
            }
          }
        }
      }
    } catch { /* 磁盘缓存损坏或读取失败静默忽略 */ }
  }
  return store
}

function writeObsManifestStoreToDisk(store: ObsManifestCacheStore): void {
  if (store.dir === '' || !store.dirty) return
  store.dirty = false
  try {
    const entries: Record<string, ObsManifestCacheEntry> = {}
    for (const [k, v] of store.entries.entries()) {
      entries[k] = v
    }
    mkdirSync(store.dir, { recursive: true })
    writeFileAtomic(
      join(store.dir, OBS_MANIFEST_CACHE_FILE),
      JSON.stringify({ schema: OBS_MANIFEST_CACHE_SCHEMA, entries }),
      'utf8',
    )
  } catch { /* 持久化缓存失败不影响云同步主链路 */ }
}

function scheduleObsManifestCacheFlush(store: ObsManifestCacheStore): void {
  if (store.dir === '') return
  store.dirty = true
  ensureObsManifestCacheBeforeExitHook()
  if (store.timer != null) clearTimeout(store.timer)
  store.timer = setTimeout(() => {
    store.timer = null
    writeObsManifestStoreToDisk(store)
  }, OBS_MANIFEST_CACHE_FLUSH_MS)
  store.timer.unref?.()
}

function obsManifestCacheKey(obs: ObsAuthConfig, remotePath: string): string {
  return `${normalizeObsEndpoint(obs.endpoint)}::${obs.bucket}::${encodeObsObjectKey(remotePath)}`
}

function obsManifestPrefixKey(obs: ObsAuthConfig, remoteDirPath: string): string {
  const encodedDir = encodeObsObjectKey(remoteDirPath)
  const ep = normalizeObsEndpoint(obs.endpoint)
  return encodedDir === '' ? `${ep}::${obs.bucket}::` : `${ep}::${obs.bucket}::${encodedDir}/`
}

function isSyncManifestRemotePath(remotePath: string): boolean {
  const norm = String(remotePath ?? '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
  return norm === SYNC_MANIFEST_NAME || norm.endsWith('/' + SYNC_MANIFEST_NAME)
}

function getObsManifestCache(stateDir: string | undefined, key: string): ObsManifestCacheEntry | undefined {
  return ensureObsManifestStore(stateDir).entries.get(key)
}

function setObsManifestCache(stateDir: string | undefined, key: string, etag: string, manifest: SyncManifest): void {
  const cleanEtag = etag.trim()
  if (cleanEtag === '') return
  const store = ensureObsManifestStore(stateDir)
  const prev = store.entries.get(key)
  const unchanged = prev != null
    && prev.etag === cleanEtag
    && prev.manifest.updatedAt === manifest.updatedAt
    && prev.manifest.boardVersion === manifest.boardVersion
  if (prev != null) store.entries.delete(key)
  while (store.entries.size >= OBS_MANIFEST_CACHE_MAX) {
    const oldest = store.entries.keys().next().value
    if (oldest === undefined) break
    store.entries.delete(oldest)
  }
  store.entries.set(key, { etag: cleanEtag, manifest: cloneSyncManifest(manifest) })
  if (!unchanged) {
    scheduleObsManifestCacheFlush(store)
  }
}

function deleteObsManifestCacheKey(stateDir: string | undefined, key: string): void {
  const store = ensureObsManifestStore(stateDir)
  if (store.entries.delete(key)) {
    scheduleObsManifestCacheFlush(store)
  }
}

function invalidateObsManifestCacheByPrefix(stateDir: string | undefined, obs: ObsAuthConfig, remoteDirPath: string): void {
  try {
    const store = ensureObsManifestStore(stateDir)
    const prefix = obsManifestPrefixKey(obs, remoteDirPath)
    const exactKey = obsManifestCacheKey(obs, remoteDirPath)
    let removed = false
    for (const key of [...store.entries.keys()]) {
      if (key === exactKey || key.startsWith(prefix)) {
        store.entries.delete(key)
        removed = true
      }
    }
    if (removed) scheduleObsManifestCacheFlush(store)
  } catch { /* 清理阶段忽略非法路径或配置 */ }
}

/** 同步将待落盘的 OBS manifest ETag 缓存原子写入 `<stateDir>/obs-manifest-cache.json` */
export function flushObsManifestCache(stateDir?: string): void {
  if (typeof stateDir === 'string') {
    const { key } = obsManifestStoreKey(stateDir)
    if (key === '') return
    const store = obsManifestCacheStores.get(key)
    if (store == null) return
    if (store.timer != null) {
      clearTimeout(store.timer)
      store.timer = null
    }
    writeObsManifestStoreToDisk(store)
    return
  }
  for (const store of obsManifestCacheStores.values()) {
    if (store.timer != null) {
      clearTimeout(store.timer)
      store.timer = null
    }
    writeObsManifestStoreToDisk(store)
  }
}

/** 清空华为云 OBS manifest ETag 内存缓存与防抖定时器（不删除已落盘文件，供单测隔离与模拟重启使用） */
export function clearObsManifestCacheForTest(): void {
  for (const store of obsManifestCacheStores.values()) {
    if (store.timer != null) {
      clearTimeout(store.timer)
      store.timer = null
    }
  }
  obsManifestCacheStores.clear()
}

export type CloudSession =
  | { provider: 'onedrive'; token: string; remoteRoot: string; proxyUrl?: string }
  | { provider: 'huawei-obs'; obs: ObsAuthConfig; remoteRoot: string; proxyUrl?: string; stateDir?: string }
  | { provider: 'huawei-drive'; token: string; domain: string; remoteRoot: string; proxyUrl?: string }

function obsMetricsHook(stateDir: string | undefined, bucket: string): ObsRequestOptions['onMetrics'] {
  if (typeof stateDir !== 'string' || stateDir.trim() === '') return undefined
  return (ev) => {
    recordObsTraffic(stateDir, {
      bucket,
      reqClass: ev.reqClass,
      requests: ev.requests,
      egressBytes: ev.egressBytes,
      ingressBytes: ev.ingressBytes,
    })
  }
}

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
  if (session.provider === 'huawei-obs') {
    return { provider: 'huawei-obs', obsBucket: session.obs.bucket }
  }
  if (session.provider === 'huawei-drive') {
    return { provider: 'huawei-drive' }
  }
  return { provider: 'onedrive' }
}

/** 校验本地 sync-state.json 基线是否属于当前激活的云目标（防跨云盘 / 跨桶基线串台） */
export function isLocalSyncStateForTarget(
  state: LocalSyncState | null,
  target: { provider: CloudProviderId; obsBucket?: string },
): boolean {
  if (state == null) return false
  const stateProvider: CloudProviderId = state.provider === 'huawei-obs'
    ? 'huawei-obs'
    : (state.provider === 'huawei-drive' ? 'huawei-drive' : 'onedrive')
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
    onMetrics: obsMetricsHook(stateDir, candidateObs.bucket),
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

/** 解析当前激活的云同步会话（OneDrive / 华为云空间自动续期 Token，华为云 OBS 校验已验证凭据） */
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
      stateDir,
      ...(cfg.proxyUrl ? { proxyUrl: cfg.proxyUrl } : {}),
    }
  }
  if (cfg.provider === 'huawei-drive') {
    const token = await refreshHwDriveAccessToken(stateDir, fetchFn, retryDelayMs, signal)
    const latest = readAuthConfig(stateDir)
    return {
      provider: 'huawei-drive',
      token,
      domain: latest.hwDrive?.domain || HWDRIVE_DEFAULT_DOMAIN,
      remoteRoot: latest.remoteRoot,
      ...(latest.proxyUrl ? { proxyUrl: latest.proxyUrl } : {}),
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
    const uploaded = await obsUploadFile(session.obs, remotePath, buf, {
      fetchFn,
      proxyUrl: session.proxyUrl,
      baseDelayMs,
      signal,
      onMetrics: obsMetricsHook(session.stateDir, session.obs.bucket),
    })
    if (isSyncManifestRemotePath(remotePath)) {
      const cacheKey = obsManifestCacheKey(session.obs, remotePath)
      const dataBuf = Buffer.isBuffer(buf)
        ? buf
        : (buf instanceof Uint8Array ? Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength) : Buffer.from(buf, 'utf8'))
      const parsed = parseSyncManifestBuffer(dataBuf)
      if (parsed != null && uploaded.etag != null && uploaded.etag.trim() !== '') {
        setObsManifestCache(session.stateDir, cacheKey, uploaded.etag, parsed)
      } else {
        deleteObsManifestCacheKey(session.stateDir, cacheKey)
      }
    }
    return uploaded
  }
  if (session.provider === 'huawei-drive') {
    return hwDriveUploadFile(session.token, session.domain, remotePath, buf, {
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
      onMetrics: obsMetricsHook(session.stateDir, session.obs.bucket),
    })
  }
  if (session.provider === 'huawei-drive') {
    return hwDriveDownloadFile(session.token, session.domain, remotePath, {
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
    const deleted = await obsDeleteFile(session.obs, remotePath, {
      fetchFn,
      proxyUrl: session.proxyUrl,
      baseDelayMs,
      signal,
      onMetrics: obsMetricsHook(session.stateDir, session.obs.bucket),
    })
    try {
      deleteObsManifestCacheKey(session.stateDir, obsManifestCacheKey(session.obs, remotePath))
    } catch { /* ignore */ }
    return deleted
  }
  if (session.provider === 'huawei-drive') {
    return hwDriveDeleteFile(session.token, session.domain, remotePath, {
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
      onMetrics: obsMetricsHook(session.stateDir, session.obs.bucket),
    })
  }
  if (session.provider === 'huawei-drive') {
    return hwDriveListFolder(session.token, session.domain, remotePath, {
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
  const manifestPath = `${scopeRemotePath}/${SYNC_MANIFEST_NAME}`
  if (session.provider !== 'huawei-obs') {
    const buf = await cloudDownloadFile(session, manifestPath, fetchFn, baseDelayMs, signal)
    return parseSyncManifestBuffer(buf)
  }
  const cacheKey = obsManifestCacheKey(session.obs, manifestPath)
  const cached = getObsManifestCache(session.stateDir, cacheKey)
  const res = await obsDownloadFileConditional(session.obs, manifestPath, {
    fetchFn,
    proxyUrl: session.proxyUrl,
    baseDelayMs,
    signal,
    ifNoneMatch: cached?.etag,
    onMetrics: obsMetricsHook(session.stateDir, session.obs.bucket),
  })
  if (res.status === 'not_modified') {
    if (cached != null) {
      const nextEtag = res.etag?.trim() || cached.etag
      setObsManifestCache(session.stateDir, cacheKey, nextEtag, cached.manifest)
      return cloneSyncManifest(cached.manifest)
    }
    const retryBuf = await obsDownloadFile(session.obs, manifestPath, {
      fetchFn,
      proxyUrl: session.proxyUrl,
      baseDelayMs,
      signal,
      onMetrics: obsMetricsHook(session.stateDir, session.obs.bucket),
    })
    return parseSyncManifestBuffer(retryBuf)
  }
  if (res.status === 'not_found') {
    deleteObsManifestCacheKey(session.stateDir, cacheKey)
    return null
  }
  const parsed = parseSyncManifestBuffer(res.data)
  if (parsed == null) {
    deleteObsManifestCacheKey(session.stateDir, cacheKey)
    return null
  }
  if (res.etag != null && res.etag.trim() !== '') {
    setObsManifestCache(session.stateDir, cacheKey, res.etag, parsed)
  } else {
    deleteObsManifestCacheKey(session.stateDir, cacheKey)
  }
  return cloneSyncManifest(parsed)
}

export async function cloudDeleteFolder(
  session: CloudSession,
  remoteDirPath: string,
  fetchFn?: FetchFn,
  baseDelayMs?: number,
  signal?: AbortSignal,
): Promise<boolean> {
  if (session.provider === 'huawei-obs') {
    const deleted = await obsDeletePrefix(session.obs, remoteDirPath, {
      fetchFn,
      proxyUrl: session.proxyUrl,
      baseDelayMs,
      signal,
      onMetrics: obsMetricsHook(session.stateDir, session.obs.bucket),
    })
    invalidateObsManifestCacheByPrefix(session.stateDir, session.obs, remoteDirPath)
    return deleted
  }
  if (session.provider === 'huawei-drive') {
    return hwDriveDeleteFile(session.token, session.domain, remoteDirPath, {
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
    try {
      const res = await obsRenamePrefix(session.obs, oldDirPath, newDirPath, {
        fetchFn,
        proxyUrl: session.proxyUrl,
        baseDelayMs,
        signal,
        onMetrics: obsMetricsHook(session.stateDir, session.obs.bucket),
      })
      if (res.ok) {
        invalidateObsManifestCacheByPrefix(session.stateDir, session.obs, oldDirPath)
        invalidateObsManifestCacheByPrefix(session.stateDir, session.obs, newDirPath)
      }
      return res
    } catch (err) {
      invalidateObsManifestCacheByPrefix(session.stateDir, session.obs, newDirPath)
      throw err
    }
  }
  if (session.provider === 'huawei-drive') {
    return hwDriveRenameFolder(session.token, session.domain, oldDirPath, newDirPath, {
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
