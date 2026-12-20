/**
 * OneDrive Device Code OAuth 认证续期、HTTP/HTTPS 代理传输、Graph API 3.2MiB 分片上传与远端清单读写底座（adapter 层）。
 */
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs'
import * as http from 'node:http'
import * as https from 'node:https'
import { hostname } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import * as tls from 'node:tls'
import { writeFileAtomic } from '../fsretry.js'
import type { Board } from '../schema.js'
import type { HwDriveAuthConfig, HwDrivePublicConfig, HwDriveStorageQuota } from './hwdrive-transport.js'

export type FetchFn = (url: string, init?: RequestInit) => Promise<Response>

export const DEFAULT_REMOTE_ROOT = 'DSH-方案工作台'
export const SYNC_MANIFEST_NAME = '.sync-manifest.json'
export const SYNC_MANIFEST_SCHEMA = 'dsh-cloud-sync/1'
export const LOCAL_SYNC_STATE_SCHEMA = 'dsh-cloud-sync-state/1'
export const AUTH_FILE_NAME = 'onedrive-auth.json'
export const ASSETS_SYNC_STATE_FILE = 'assets-sync-state.json'
export const PROJECT_SYNC_STATE_REL = '.plan-board/sync-state.json'

/** Microsoft Graph 单次 PUT 直传上限（4 MiB）；超出则走 createUploadSession 分片上传 */
export const SIMPLE_UPLOAD_LIMIT = 4 * 1024 * 1024
/** 分片大小：320 KiB × 10 = 3.2 MiB（Graph API 要求必须为 320 KiB 整数倍） */
export const UPLOAD_CHUNK_SIZE = 327680 * 10
/** Access Token 到期前 120 秒自动静默续期 */
export const TOKEN_REFRESH_MARGIN_MS = 120 * 1000
/** 增量上传/下载默认并发度（保留导出以兼容旧调用与测试） */
export const SYNC_CONCURRENCY = 4
/** 小文件合包阈值（256 KiB）：< 256 KiB 打包进 small-bundle.zip，>= 256 KiB 走大文件独立增量存储 */
export const SMALL_FILE_THRESHOLD = 256 * 1024
/** 小文件合包远端文件名 */
export const SMALL_BUNDLE_NAME = 'small-bundle.zip'
/** 拉取暂存隐藏目录前缀（同盘暂存校验后原子提交，严禁被纳入本地同步清单） */
export const SYNC_PULL_TMP_PREFIX = '.sync-pull-tmp-'
/** 大文件并发上传度 */
export const SYNC_UPLOAD_CONCURRENCY = 8
/** 大文件并发下载度 */
export const SYNC_DOWNLOAD_CONCURRENCY = 12
/** 总览盘点时并发拉取轻量远端 manifest 的并发度 */
export const OVERVIEW_MANIFEST_CONCURRENCY = 8

/** 直连模式模块级 HTTP/HTTPS Keep-Alive 连接池，复用 TCP/TLS 减少握手开销 */
const directHttpsAgent = new https.Agent({
  keepAlive: true,
  maxSockets: 20,
  keepAliveMsecs: 15_000,
})
const directHttpAgent = new http.Agent({
  keepAlive: true,
  maxSockets: 20,
})

export const ASSET_SYNC_DIRS = ['scenarios', 'library', 'formats', 'covers', 'deliverables', 'ppt-themes', 'knowledge', 'originals', 'shared', 'skills'] as const

const OAUTH_SCOPE = 'Files.ReadWrite offline_access User.Read'
const OAUTH_DEVICE_CODE_URL = 'https://login.microsoftonline.com/common/oauth2/v2.0/devicecode'
const OAUTH_TOKEN_URL = 'https://login.microsoftonline.com/common/oauth2/v2.0/token'
export const GRAPH_BASE = 'https://graph.microsoft.com/v1.0'

const MAX_RETRIES = 3
/** 纯 Node HTTPS/代理连接与响应超时（30s，绕开 undici 默认 10s connectTimeout） */
export const NODE_REQUEST_TIMEOUT_MS = 30_000
const DEFAULT_RETRY_DELAYS_MS = [300, 800, 1600] as const
const MAX_REDIRECTS = 5

/* ============================================================================
 * 类型定义
 * ============================================================================ */

export type CloudProviderId = 'onedrive' | 'huawei-obs' | 'huawei-drive'

const HWDRIVE_DEFAULT_DOMAIN_FALLBACK = 'driveapis.cloud.huawei.com.cn'
const HWDRIVE_DEFAULT_REDIRECT_FALLBACK = 'http://127.0.0.1:53682/callback'

export interface ObsAuthConfig {
  endpoint: string
  bucket: string
  accessKeyId: string
  secretAccessKey: string
  verifiedAt?: string
}

export interface ObsPublicConfig {
  endpoint: string
  bucket: string
  accessKeyId: string
  hasSecretKey: boolean
  verifiedAt: string | null
}

export interface OneDriveAccount {
  displayName?: string
  email?: string
}

export interface OneDriveAuthConfig {
  provider?: CloudProviderId
  clientId: string
  remoteRoot: string
  proxyUrl?: string
  autoSync: boolean
  accessToken?: string
  refreshToken?: string
  expiresAt?: number
  account?: OneDriveAccount
  obs?: ObsAuthConfig
  hwDrive?: HwDriveAuthConfig
  updatedAt?: string
}

/** 对外公开的云同步配置状态（严禁包含 accessToken / refreshToken / secretAccessKey / clientSecret） */
export interface OneDrivePublicStatus {
  provider: CloudProviderId
  clientId: string
  remoteRoot: string
  proxyUrl: string
  autoSync: boolean
  connected: boolean
  account: OneDriveAccount | null
  obs: ObsPublicConfig | null
  hwDrive: HwDrivePublicConfig | null
  updatedAt: string | null
}

export interface DeviceLoginStartResult {
  deviceCode: string
  userCode: string
  verificationUri: string
  expiresIn: number
  interval: number
  message: string
}

export type DeviceLoginPollResult =
  | { status: 'pending' }
  | { status: 'slow_down' }
  | { status: 'connected'; account: OneDriveAccount }

export interface RemoteDriveItem {
  name: string
  id?: string
  isFolder: boolean
  size: number
  lastModifiedDateTime?: string
}

export type SyncFileStorage = 'bundle' | 'blob'

export interface SyncFileEntry {
  size: number
  sha256: string
  storage?: SyncFileStorage
}

export interface SyncManifest {
  schema: typeof SYNC_MANIFEST_SCHEMA
  mode?: 'hybrid-zip'
  displayName?: string
  boardVersion: number
  updatedAt: string
  deviceName: string
  bundleSha256?: string
  bundleSize?: number
  bundleFileCount?: number
  files: Record<string, SyncFileEntry>
}

export type SyncProgressPhase =
  | 'scanning'
  | 'packing'
  | 'transferring'
  | 'extracting'
  | 'manifest'
  | 'done'

export interface SyncProgressEvent {
  phase: SyncProgressPhase
  done: number
  total: number
  detail?: string
  bytesDone?: number
  bytesTotal?: number
}

export interface LocalSyncState {
  schema: typeof LOCAL_SYNC_STATE_SCHEMA
  provider?: CloudProviderId
  obsBucket?: string
  baseBoardVersion: number
  remoteUpdatedAt: string
  lastSyncAt: string
  remoteRoot: string
  filesHash?: string
  pendingRemoteRenameFrom?: string
}

export type SyncStatus =
  | 'synced'
  | 'local_ahead'
  | 'remote_ahead'
  | 'conflict'
  | 'local_only'
  | 'remote_only'

export interface ProjectCloudCheckResult {
  projectName: string
  status: SyncStatus
  localVersion: number | null
  remoteVersion: number | null
  baseVersion: number | null
  lastSyncAt: string | null
  remoteUpdatedAt: string | null
  remoteDeviceName: string | null
}

export class CloudSyncError extends Error {
  code: string
  status?: number
  constructor(message: string, code: string, status?: number, cause?: unknown) {
    super(message, cause !== undefined ? { cause } : undefined)
    this.name = 'CloudSyncError'
    this.code = code
    this.status = status
  }
}

/* ============================================================================
 * 通用辅助函数与网络错误诊断
 * ============================================================================ */

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

const RETRYABLE_NET_CODES = new Set([
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
  'UND_ERR_SOCKET',
  'ECONNRESET',
  'ETIMEDOUT',
  'EAI_AGAIN',
  'ENOTFOUND',
  'ECONNABORTED',
  'EPIPE',
  'ERR_STREAM_PREMATURE_CLOSE',
  'ECONNREFUSED',
  'EHOSTUNREACH',
  'ENETUNREACH',
])

function collectErrorChain(err: unknown): { codes: string[]; messages: string[] } {
  const codes: string[] = []
  const messages: string[] = []
  const seen = new Set<unknown>()
  let cur: unknown = err
  for (let depth = 0; cur != null && depth < 8 && !seen.has(cur); depth += 1) {
    seen.add(cur)
    if (typeof cur === 'object') {
      const rec = cur as Record<string, unknown>
      if (typeof rec.code === 'string' && rec.code.trim() !== '' && !codes.includes(rec.code.trim())) {
        codes.push(rec.code.trim())
      }
      if (typeof rec.errno === 'string' && rec.errno.trim() !== '' && !codes.includes(rec.errno.trim())) {
        codes.push(rec.errno.trim())
      }
      if (typeof rec.message === 'string' && rec.message.trim() !== '' && !messages.includes(rec.message.trim())) {
        messages.push(rec.message.trim())
      }
      cur = rec.cause
    } else {
      const s = String(cur).trim()
      if (s !== '' && !messages.includes(s)) messages.push(s)
      break
    }
  }
  return { codes, messages }
}

/**
 * 递归提取 err.cause 中的底层错误码（如 UND_ERR_CONNECT_TIMEOUT / ECONNRESET / ETIMEDOUT /
 * ENOTFOUND / ECONNREFUSED）与 message，并附加面向用户的简明中文诊断提示，告别黑盒 `fetch failed`。
 */
export function formatNetworkError(err: unknown): string {
  if (err instanceof CloudSyncError && err.code !== 'NETWORK_ERROR') {
    return err.message
  }
  const { codes, messages } = collectErrorChain(err)
  const rootMsg = messages[0] ?? (err instanceof Error ? err.message : String(err))
  const extraMsgs = messages.slice(1).filter((m) => m !== rootMsg)
  const codePart = codes.length > 0 ? `[${codes.join('/')}]` : ''

  let detail = rootMsg || '网络请求失败'
  if (codePart !== '' && !detail.includes(codes[0])) {
    detail = `${detail} ${codePart}`
  }
  if (extraMsgs.length > 0 && !detail.includes(extraMsgs[0])) {
    detail = `${detail}（${extraMsgs.join(' -> ')}）`
  }

  const allText = `${codes.join(' ')} ${messages.join(' ')}`
  let hint = ''
  if (codes.includes('ECONNREFUSED') || /ECONNREFUSED/i.test(allText)) {
    hint = '（连接被拒绝，请检查代理服务是否已启动及端口是否正确）'
  } else if (codes.includes('ENOTFOUND') || /ENOTFOUND/i.test(allText)) {
    hint = '（域名解析失败，请检查网络连接或配置 HTTP 代理）'
  } else if (
    codes.some((c) => /CERT_|UNABLE_TO_VERIFY|SELF_SIGNED|ERR_TLS_/i.test(c))
    || /certificate|ERR_TLS_/i.test(allText)
  ) {
    hint = '（TLS 证书校验失败，请检查系统时间或代理证书配置）'
  } else if (
    codes.some((c) => RETRYABLE_NET_CODES.has(c))
    || /fetch failed|socket hang up|timed?\s*out|ECONNRESET|ETIMEDOUT|EAI_AGAIN|EPIPE|connect timeout/i.test(allText)
  ) {
    hint = '（网络或代理连接微软服务器波动，请稍后重试或配置代理）'
  }

  return hint !== '' && !detail.includes(hint) ? `${detail}${hint}` : detail
}

export function assertNotAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new CloudSyncError('已取消本次同步', 'SYNC_ABORTED', 499)
  }
}

function isAbortLikeError(err: unknown): boolean {
  if (err instanceof CloudSyncError && err.code === 'SYNC_ABORTED') return true
  if (err instanceof Error && err.name === 'AbortError') return true
  return false
}

export function emitProgress(onProgress: ((p: SyncProgressEvent) => void) | undefined, ev: SyncProgressEvent): void {
  if (typeof onProgress !== 'function') return
  try { onProgress(ev) } catch { /* 忽略进度回调异常，避免中断同步 */ }
}

function isRetryableNetworkError(err: unknown): boolean {
  if (isAbortLikeError(err)) return false
  if (err instanceof CloudSyncError) {
    if (err.code === 'NETWORK_ERROR') return true
    if (err.status != null && err.status >= 400 && err.status < 500) return false
  }
  const { codes, messages } = collectErrorChain(err)
  if (codes.some((c) => RETRYABLE_NET_CODES.has(c))) return true
  const joined = messages.join(' ')
  return /fetch failed|socket hang up|timed?\s*out|ECONNRESET|ETIMEDOUT|UND_ERR_CONNECT_TIMEOUT|EAI_AGAIN|EPIPE|network|connection reset|premature close/i.test(joined)
}

/** 校验并规范化可选 HTTP 代理地址（留空 = 自动检测环境变量或直连；仅允许 http:// / https://） */
export function normalizeProxyUrl(raw?: string): string {
  const trimmed = typeof raw === 'string' ? raw.trim() : ''
  if (trimmed === '') return ''
  let u: URL
  try {
    u = new URL(trimmed)
  } catch {
    throw new CloudSyncError('HTTP 代理地址格式非法（示例：http://127.0.0.1:7890）：' + trimmed, 'INVALID_PROXY_URL', 400)
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    throw new CloudSyncError('HTTP 代理仅支持 http:// 或 https:// 协议：' + trimmed, 'INVALID_PROXY_URL', 400)
  }
  if (u.hostname.trim() === '') {
    throw new CloudSyncError('HTTP 代理缺少主机名：' + trimmed, 'INVALID_PROXY_URL', 400)
  }
  const normalized = u.toString()
  return (u.pathname === '/' && u.search === '' && u.hash === '')
    ? normalized.replace(/\/$/, '')
    : normalized
}

function resolveEffectiveProxyUrl(configured?: string): string {
  if (typeof configured === 'string' && configured.trim() !== '') {
    return normalizeProxyUrl(configured)
  }
  const envCandidates = [
    process.env.HTTPS_PROXY,
    process.env.https_proxy,
    process.env.HTTP_PROXY,
    process.env.http_proxy,
    process.env.ALL_PROXY,
    process.env.all_proxy,
  ]
  for (const cand of envCandidates) {
    const s = typeof cand === 'string' ? cand.trim() : ''
    if (s === '') continue
    try {
      const u = new URL(s)
      if ((u.protocol === 'http:' || u.protocol === 'https:') && u.hostname !== '') {
        return s
      }
    } catch { /* 忽略非 http(s) 或非法环境变量 */ }
  }
  return ''
}

function toRequestBuffer(body: RequestInit['body']): Buffer | null {
  if (body == null) return null
  if (typeof body === 'string') return Buffer.from(body, 'utf8')
  if (Buffer.isBuffer(body)) return body
  if (body instanceof Uint8Array) return Buffer.from(body.buffer, body.byteOffset, body.byteLength)
  if (body instanceof ArrayBuffer) return Buffer.from(body)
  if (body instanceof URLSearchParams) return Buffer.from(body.toString(), 'utf8')
  return Buffer.from(String(body), 'utf8')
}

function normalizeHeadersRecord(initHeaders?: RequestInit['headers']): Record<string, string> {
  const out: Record<string, string> = {}
  if (initHeaders == null) return out
  const h = new Headers(initHeaders)
  h.forEach((v, k) => { out[k] = v })
  return out
}

function makeStandardResponse(status: number, statusText: string, rawHeaders: http.IncomingHttpHeaders, body: Buffer): Response {
  const headers = new Headers()
  for (const [k, v] of Object.entries(rawHeaders)) {
    if (v === undefined) continue
    if (Array.isArray(v)) {
      for (const item of v) headers.append(k, item)
    } else {
      headers.set(k, v)
    }
  }
  const nullBody = status === 204 || status === 205 || status === 304
  return new Response(nullBody ? null : new Uint8Array(body), { status, statusText, headers })
}

function sendSingleNodeHttpRequest(
  targetUrl: string,
  method: string,
  headers: Record<string, string>,
  bodyBuf: Buffer | null,
  proxyUrl: string,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<{ status: number; statusText: string; headers: http.IncomingHttpHeaders; body: Buffer }> {
  if (signal?.aborted) {
    return Promise.reject(new CloudSyncError('已取消本次同步', 'SYNC_ABORTED', 499))
  }
  const target = new URL(targetUrl)
  const isHttps = target.protocol === 'https:'
  const targetPort = target.port !== '' ? Number(target.port) : (isHttps ? 443 : 80)
  const reqHeaders: Record<string, string> = { ...headers }
  if (bodyBuf != null && !Object.keys(reqHeaders).some((k) => k.toLowerCase() === 'content-length')) {
    reqHeaders['content-length'] = String(bodyBuf.length)
  }

  const executeOnOptions = (
    mod: typeof http | typeof https,
    options: http.RequestOptions | https.RequestOptions,
  ): Promise<{ status: number; statusText: string; headers: http.IncomingHttpHeaders; body: Buffer }> => new Promise((resolveReq, rejectReq) => {
    if (signal?.aborted) {
      rejectReq(new CloudSyncError('已取消本次同步', 'SYNC_ABORTED', 499))
      return
    }
    let settled = false
    let reqRef: http.ClientRequest | null = null
    const onAbort = (): void => {
      const err = new CloudSyncError('已取消本次同步', 'SYNC_ABORTED', 499)
      reqRef?.destroy(err)
      doneErr(err)
    }
    const cleanup = (): void => {
      signal?.removeEventListener('abort', onAbort)
    }
    const doneOk = (v: { status: number; statusText: string; headers: http.IncomingHttpHeaders; body: Buffer }): void => {
      if (!settled) { settled = true; cleanup(); resolveReq(v) }
    }
    const doneErr = (e: unknown): void => {
      if (!settled) { settled = true; cleanup(); rejectReq(e) }
    }

    const req = mod.request(options, (res) => {
      const chunks: Buffer[] = []
      res.on('data', (chunk: Buffer | string) => {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
      })
      res.on('end', () => {
        doneOk({
          status: res.statusCode ?? 0,
          statusText: res.statusMessage ?? '',
          headers: res.headers,
          body: Buffer.concat(chunks),
        })
      })
      res.on('error', doneErr)
    })
    reqRef = req
    signal?.addEventListener('abort', onAbort, { once: true })

    req.setTimeout(timeoutMs, () => {
      const err = Object.assign(new Error(`连接或响应超时（>${Math.round(timeoutMs / 1000)}s）：${target.host}`), { code: 'ETIMEDOUT' })
      req.destroy(err)
      doneErr(err)
    })
    req.on('error', doneErr)
    if (bodyBuf != null && bodyBuf.length > 0) req.write(bodyBuf)
    req.end()
  })

  if (proxyUrl === '') {
    const mod = isHttps ? https : http
    return executeOnOptions(mod, {
      protocol: target.protocol,
      hostname: target.hostname,
      port: targetPort,
      path: `${target.pathname}${target.search}`,
      method,
      headers: reqHeaders,
      agent: isHttps ? directHttpsAgent : directHttpAgent,
      timeout: timeoutMs,
    })
  }

  const proxy = new URL(proxyUrl)
  const proxyIsHttps = proxy.protocol === 'https:'
  const proxyPort = proxy.port !== '' ? Number(proxy.port) : (proxyIsHttps ? 443 : 80)
  const proxyAuth = (proxy.username !== '' || proxy.password !== '')
    ? 'Basic ' + Buffer.from(`${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`).toString('base64')
    : ''

  if (!isHttps) {
    const proxyHeaders: Record<string, string> = {
      ...reqHeaders,
      host: target.host,
      ...(proxyAuth !== '' ? { 'proxy-authorization': proxyAuth } : {}),
    }
    return executeOnOptions(proxyIsHttps ? https : http, {
      protocol: proxy.protocol,
      hostname: proxy.hostname,
      port: proxyPort,
      path: target.toString(),
      method,
      headers: proxyHeaders,
      timeout: timeoutMs,
    })
  }

  // HTTPS 目标走 HTTP 代理 CONNECT 隧道 → tls.connect → https.request
  return new Promise((resolveTunnel, rejectTunnel) => {
    if (signal?.aborted) {
      rejectTunnel(new CloudSyncError('已取消本次同步', 'SYNC_ABORTED', 499))
      return
    }
    let settled = false
    let connectReqRef: http.ClientRequest | null = null
    let tlsSocketRef: tls.TLSSocket | null = null
    const onAbort = (): void => {
      const err = new CloudSyncError('已取消本次同步', 'SYNC_ABORTED', 499)
      connectReqRef?.destroy(err)
      tlsSocketRef?.destroy(err)
      doneErr(err)
    }
    const cleanup = (): void => {
      signal?.removeEventListener('abort', onAbort)
    }
    const doneOk = (v: { status: number; statusText: string; headers: http.IncomingHttpHeaders; body: Buffer }): void => {
      if (!settled) { settled = true; cleanup(); resolveTunnel(v) }
    }
    const doneErr = (e: unknown): void => {
      if (!settled) { settled = true; cleanup(); rejectTunnel(e) }
    }

    const authority = `${target.hostname}:${targetPort}`
    const connectHeaders: Record<string, string> = {
      Host: authority,
      ...(proxyAuth !== '' ? { 'Proxy-Authorization': proxyAuth } : {}),
    }
    const proxyMod = proxyIsHttps ? https : http
    const connectReq = proxyMod.request({
      protocol: proxy.protocol,
      hostname: proxy.hostname,
      port: proxyPort,
      method: 'CONNECT',
      path: authority,
      headers: connectHeaders,
      timeout: timeoutMs,
    })
    connectReqRef = connectReq
    signal?.addEventListener('abort', onAbort, { once: true })

    connectReq.setTimeout(timeoutMs, () => {
      const err = Object.assign(new Error(`代理隧道连接超时（>${Math.round(timeoutMs / 1000)}s）：${proxy.host}`), { code: 'ETIMEDOUT' })
      connectReq.destroy(err)
      doneErr(err)
    })

    connectReq.on('connect', (proxyRes, socket, head) => {
      if (signal?.aborted) {
        socket.destroy()
        doneErr(new CloudSyncError('已取消本次同步', 'SYNC_ABORTED', 499))
        return
      }
      if (proxyRes.statusCode !== 200) {
        socket.destroy()
        doneErr(Object.assign(
          new Error(`HTTP 代理 CONNECT 建立失败（HTTP ${proxyRes.statusCode ?? 0} ${proxyRes.statusMessage ?? ''}）`),
          { code: 'ECONNRESET' },
        ))
        return
      }
      if (head.length > 0) socket.unshift(head)
      const tlsSocket = tls.connect({
        socket,
        servername: target.hostname,
      })
      tlsSocketRef = tlsSocket
      tlsSocket.on('error', (tlsErr) => {
        tlsSocket.destroy()
        doneErr(tlsErr)
      })
      void executeOnOptions(https, {
        protocol: 'https:',
        hostname: target.hostname,
        port: targetPort,
        path: `${target.pathname}${target.search}`,
        method,
        headers: reqHeaders,
        agent: false,
        createConnection: () => tlsSocket,
        timeout: timeoutMs,
      }).then(doneOk, (reqErr) => {
        tlsSocket.destroy()
        doneErr(reqErr)
      })
    })

    connectReq.on('error', doneErr)
    connectReq.end()
  })
}

/**
 * 纯 Node 长超时（30s）+ HTTP Keep-Alive 复用 + HTTP 代理隧道传输实现（零外部依赖）：
 *  - 彻底绕开 undici 默认 10s connectTimeout；
 *  - 直连模式下复用模块级 Keep-Alive Agent，减少重复 TLS 握手开销；
 *  - 自动支持显式 proxyUrl 或环境变量 HTTPS_PROXY / HTTP_PROXY / ALL_PROXY；
 *  - 支持 301/302/303/307/308 重定向（跨源跳转如 OneDrive 302 下载链接自动剥离 Authorization 头）。
 */
export async function defaultNodeFetch(
  url: string,
  init: RequestInit = {},
  proxyUrl?: string,
): Promise<Response> {
  const effectiveProxy = resolveEffectiveProxyUrl(proxyUrl)
  const signal = init.signal ?? undefined
  const manualRedirect = init.redirect === 'manual'
  let currentUrl = url
  let method = (init.method ?? 'GET').toUpperCase()
  let headers = normalizeHeadersRecord(init.headers)
  let bodyBuf = toRequestBuffer(init.body)

  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    assertNotAborted(signal)
    const res = await sendSingleNodeHttpRequest(
      currentUrl,
      method,
      headers,
      bodyBuf,
      effectiveProxy,
      NODE_REQUEST_TIMEOUT_MS,
      signal,
    )
    const loc = typeof res.headers.location === 'string' ? res.headers.location.trim() : ''
    const isRedirect = (res.status === 301 || res.status === 302 || res.status === 303 || res.status === 307 || res.status === 308) && loc !== ''
    if (!isRedirect || manualRedirect || hop === MAX_REDIRECTS) {
      return makeStandardResponse(res.status, res.statusText, res.headers, res.body)
    }

    const prevOrigin = new URL(currentUrl).origin
    const nextUrlObj = new URL(loc, currentUrl)
    currentUrl = nextUrlObj.toString()
    if (nextUrlObj.origin !== prevOrigin) {
      const cleaned: Record<string, string> = {}
      for (const [k, v] of Object.entries(headers)) {
        if (k.toLowerCase() !== 'authorization') cleaned[k] = v
      }
      headers = cleaned
    }
    if (res.status === 303 || ((res.status === 301 || res.status === 302) && method !== 'GET' && method !== 'HEAD')) {
      method = 'GET'
      bodyBuf = null
      const cleaned: Record<string, string> = {}
      for (const [k, v] of Object.entries(headers)) {
        const lk = k.toLowerCase()
        if (lk !== 'content-length' && lk !== 'content-type') cleaned[k] = v
      }
      headers = cleaned
    }
  }

  throw new CloudSyncError('重定向次数超过上限：' + url, 'NETWORK_ERROR', 502)
}

function resolveFetch(fetchFn?: FetchFn, proxyUrl?: string): FetchFn {
  if (typeof fetchFn === 'function') return fetchFn
  return (url, init) => defaultNodeFetch(url, init, proxyUrl)
}

export function sha256OfBuffer(buf: Buffer | Uint8Array): string {
  return createHash('sha256').update(buf).digest('hex')
}

const FILE_HASH_CACHE_MAX = 20_000
interface CachedFileFingerprint {
  size: number
  mtimeMs: number
  sha256: string
}
const fileHashCache = new Map<string, CachedFileFingerprint>()

/** 清空本地文件 SHA-256 增量指纹缓存（供单测隔离使用） */
export function clearFileHashCacheForTest(): void {
  fileHashCache.clear()
}

/**
 * 基于 (size, mtimeMs) 的本地文件 SHA-256 增量指纹计算：
 * 命中缓存时跳过 readFileSync 与加密哈希重算；文件新增或 size/mtimeMs 变化时实时重算并刷新缓存。
 */
export function hashFileCached(absPath: string): SyncFileEntry {
  const key = resolve(absPath)
  const st = statSync(key)
  const hit = fileHashCache.get(key)
  if (hit != null && hit.size === st.size && hit.mtimeMs === st.mtimeMs) {
    return { size: hit.size, sha256: hit.sha256 }
  }
  const buf = readFileSync(key)
  const sha256 = sha256OfBuffer(buf)
  if (fileHashCache.size >= FILE_HASH_CACHE_MAX) {
    let toDrop = Math.floor(FILE_HASH_CACHE_MAX * 0.2)
    for (const k of fileHashCache.keys()) {
      fileHashCache.delete(k)
      toDrop -= 1
      if (toDrop <= 0) break
    }
  }
  fileHashCache.set(key, { size: buf.length, mtimeMs: st.mtimeMs, sha256 })
  return { size: buf.length, sha256 }
}

export function hashManifestFiles(files: Record<string, SyncFileEntry>): string {
  const h = createHash('sha256')
  const keys = Object.keys(files).sort()
  for (const k of keys) {
    const e = files[k]
    h.update(k)
    h.update('\0')
    h.update(e.sha256)
    h.update(':')
    h.update(String(e.size))
    h.update('\n')
  }
  return h.digest('hex')
}

export function defaultDeviceName(): string {
  try {
    const h = hostname().trim()
    if (h !== '') return h
  } catch { /* ignore */ }
  return 'unknown-device'
}

export function isInsideDir(baseDir: string, targetPath: string): boolean {
  const rel = relative(resolve(baseDir), resolve(targetPath))
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)
}

/** 规范化远端根目录：去除首尾斜杠、统一 POSIX 斜杠、禁止 `..` 与非法控制字符 */
export function normalizeRemoteRoot(raw?: string): string {
  const s = typeof raw === 'string' ? raw.trim().replace(/\\/g, '/') : ''
  if (s === '') return DEFAULT_REMOTE_ROOT
  const trimmed = s.replace(/^\/+|\/+$/g, '')
  if (trimmed === '') return DEFAULT_REMOTE_ROOT
  const segs = trimmed.split('/').filter((seg) => seg !== '')
  for (const seg of segs) {
    if (seg === '.' || seg === '..' || seg.includes('..') || /[\u0000-\u001f]/.test(seg)) {
      throw new CloudSyncError('远端根目录路径非法（禁止包含 .. 或控制字符）：' + raw, 'INVALID_REMOTE_ROOT', 400)
    }
  }
  return segs.join('/')
}

/**
 * 编码 OneDrive Graph API 相对路径：按 `/` 分段逐段 `encodeURIComponent`，
 * 正确支持中文名、中文引号、空格与特殊字符，并阻断 `..` 路径穿越。
 */
export function encodeGraphPath(relPosix: string): string {
  const clean = String(relPosix ?? '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
  if (clean === '') return ''
  const segs = clean.split('/').filter((s) => s !== '')
  const encoded: string[] = []
  for (const seg of segs) {
    if (seg === '.' || seg === '..' || seg.includes('\0')) {
      throw new CloudSyncError('非法远端路径段：' + relPosix, 'INVALID_REMOTE_PATH', 400)
    }
    encoded.push(encodeURIComponent(seg))
  }
  return encoded.join('/')
}

export function validateSafeScopeRelPath(relPosix: string): string[] | null {
  const norm = String(relPosix ?? '').replace(/\\/g, '/').replace(/^\/+/, '')
  if (norm === '' || norm.endsWith('/')) return null
  const parts = norm.split('/')
  for (const seg of parts) {
    if (seg === '' || seg === '.' || seg === '..' || seg.includes(':') || seg.includes('\0')) {
      return null
    }
  }
  return parts
}

export function validateProjectName(name: string): string {
  const trimmed = String(name ?? '').trim()
  if (trimmed === '' || trimmed === '.' || trimmed === '..' || trimmed.includes('..') || /[\\/]/.test(trimmed) || /[\u0000-\u001f]/.test(trimmed)) {
    throw new CloudSyncError('项目名称非法：' + name, 'INVALID_PROJECT_NAME', 400)
  }
  return trimmed
}

export async function runWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
  signal?: AbortSignal,
): Promise<R[]> {
  assertNotAborted(signal)
  if (items.length === 0) return []
  const limit = Math.max(1, Math.min(concurrency, items.length))
  const results = new Array<R>(items.length)
  const firstError: { has: boolean; err: unknown } = { has: false, err: undefined }
  let nextIdx = 0
  const runners = Array.from({ length: limit }, async () => {
    while (nextIdx < items.length && !firstError.has) {
      try {
        assertNotAborted(signal)
        const idx = nextIdx
        nextIdx += 1
        results[idx] = await worker(items[idx], idx)
      } catch (err) {
        if (!firstError.has) {
          firstError.has = true
          firstError.err = err
        }
        return
      }
    }
  })
  await Promise.allSettled(runners)
  if (firstError.has) {
    throw firstError.err
  }
  return results
}

function sleepMs(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(new CloudSyncError('已取消本次同步', 'SYNC_ABORTED', 499))
  }
  if (ms <= 0) return Promise.resolve()
  return new Promise((resolveTimer, rejectTimer) => {
    const onAbort = (): void => {
      clearTimeout(timer)
      rejectTimer(new CloudSyncError('已取消本次同步', 'SYNC_ABORTED', 499))
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolveTimer()
    }, ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

/* ============================================================================
 * 认证与凭据存储（严格隔离在 <stateDir>/onedrive-auth.json）
 * ============================================================================ */

function authFilePath(stateDir: string): string {
  return join(stateDir, AUTH_FILE_NAME)
}

export function writeAuthFile(stateDir: string, cfg: OneDriveAuthConfig): void {
  mkdirSync(stateDir, { recursive: true })
  const file = authFilePath(stateDir)
  const proxyUrl = normalizeProxyUrl(cfg.proxyUrl)
  const hasObs = cfg.obs != null && (
    cfg.obs.endpoint !== ''
    || cfg.obs.bucket !== ''
    || cfg.obs.accessKeyId !== ''
    || cfg.obs.secretAccessKey !== ''
    || Boolean(cfg.obs.verifiedAt)
  )
  const obsPayload: ObsAuthConfig | undefined = hasObs && cfg.obs != null
    ? {
        endpoint: cfg.obs.endpoint,
        bucket: cfg.obs.bucket,
        accessKeyId: cfg.obs.accessKeyId,
        secretAccessKey: cfg.obs.secretAccessKey,
        ...(cfg.obs.verifiedAt ? { verifiedAt: cfg.obs.verifiedAt } : {}),
      }
    : undefined
  const hasHwDrive = cfg.hwDrive != null && (
    cfg.hwDrive.clientId !== ''
    || cfg.hwDrive.clientSecret !== ''
    || cfg.hwDrive.redirectUri !== ''
    || Boolean(cfg.hwDrive.accessToken)
    || Boolean(cfg.hwDrive.refreshToken)
  )
  const hwDrivePayload: HwDriveAuthConfig | undefined = hasHwDrive && cfg.hwDrive != null
    ? {
        clientId: cfg.hwDrive.clientId,
        clientSecret: cfg.hwDrive.clientSecret,
        redirectUri: cfg.hwDrive.redirectUri || HWDRIVE_DEFAULT_REDIRECT_FALLBACK,
        ...(cfg.hwDrive.domain ? { domain: cfg.hwDrive.domain } : {}),
        ...(cfg.hwDrive.accessToken ? { accessToken: cfg.hwDrive.accessToken } : {}),
        ...(cfg.hwDrive.refreshToken ? { refreshToken: cfg.hwDrive.refreshToken } : {}),
        ...(typeof cfg.hwDrive.expiresAt === 'number' && Number.isFinite(cfg.hwDrive.expiresAt) ? { expiresAt: cfg.hwDrive.expiresAt } : {}),
        ...(cfg.hwDrive.account != null ? { account: cfg.hwDrive.account } : {}),
        ...(cfg.hwDrive.storageQuota != null ? { storageQuota: cfg.hwDrive.storageQuota } : {}),
        ...(cfg.hwDrive.updatedAt ? { updatedAt: cfg.hwDrive.updatedAt } : {}),
      }
    : undefined
  const payload: OneDriveAuthConfig = {
    ...(cfg.provider != null ? { provider: cfg.provider } : {}),
    clientId: cfg.clientId,
    remoteRoot: normalizeRemoteRoot(cfg.remoteRoot),
    ...(proxyUrl !== '' ? { proxyUrl } : {}),
    autoSync: cfg.autoSync !== false,
    ...(cfg.accessToken ? { accessToken: cfg.accessToken } : {}),
    ...(cfg.refreshToken ? { refreshToken: cfg.refreshToken } : {}),
    ...(typeof cfg.expiresAt === 'number' && Number.isFinite(cfg.expiresAt) ? { expiresAt: cfg.expiresAt } : {}),
    ...(cfg.account != null ? { account: cfg.account } : {}),
    ...(obsPayload != null ? { obs: obsPayload } : {}),
    ...(hwDrivePayload != null ? { hwDrive: hwDrivePayload } : {}),
    updatedAt: cfg.updatedAt ?? new Date().toISOString(),
  }
  writeFileAtomic(file, JSON.stringify(payload, null, 2) + '\n', 'utf8')
  if (process.platform !== 'win32') {
    try { chmodSync(file, 0o600) } catch { /* ignore on virtual/readonly fs */ }
  }
}

export function readAuthConfig(stateDir: string): OneDriveAuthConfig {
  const file = authFilePath(stateDir)
  if (!existsSync(file)) {
    return { clientId: '', remoteRoot: DEFAULT_REMOTE_ROOT, autoSync: true }
  }
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) as unknown
    if (!isPlainObject(raw)) return { clientId: '', remoteRoot: DEFAULT_REMOTE_ROOT, autoSync: true }
    const provider: CloudProviderId | undefined = raw.provider === 'huawei-obs'
      ? 'huawei-obs'
      : (raw.provider === 'huawei-drive'
        ? 'huawei-drive'
        : (raw.provider === 'onedrive' ? 'onedrive' : undefined))
    const clientId = typeof raw.clientId === 'string' ? raw.clientId.trim() : ''
    let remoteRoot = DEFAULT_REMOTE_ROOT
    if (typeof raw.remoteRoot === 'string' && raw.remoteRoot.trim() !== '') {
      try { remoteRoot = normalizeRemoteRoot(raw.remoteRoot) } catch { remoteRoot = DEFAULT_REMOTE_ROOT }
    }
    let proxyUrl = ''
    if (typeof raw.proxyUrl === 'string' && raw.proxyUrl.trim() !== '') {
      try { proxyUrl = normalizeProxyUrl(raw.proxyUrl) } catch { proxyUrl = '' }
    }
    const autoSync = typeof raw.autoSync === 'boolean' ? raw.autoSync : true
    const accountRaw = isPlainObject(raw.account) ? raw.account : null
    const account: OneDriveAccount | undefined = accountRaw != null
      ? {
          ...(typeof accountRaw.displayName === 'string' && accountRaw.displayName.trim() !== '' ? { displayName: accountRaw.displayName.trim() } : {}),
          ...(typeof accountRaw.email === 'string' && accountRaw.email.trim() !== '' ? { email: accountRaw.email.trim() } : {}),
        }
      : undefined
    let obs: ObsAuthConfig | undefined
    if (isPlainObject(raw.obs)) {
      let endpoint = ''
      if (typeof raw.obs.endpoint === 'string' && raw.obs.endpoint.trim() !== '') {
        try { endpoint = normalizeObsEndpoint(raw.obs.endpoint) } catch { endpoint = raw.obs.endpoint.trim() }
      }
      const bucket = typeof raw.obs.bucket === 'string' ? raw.obs.bucket.trim() : ''
      const accessKeyId = typeof raw.obs.accessKeyId === 'string' ? raw.obs.accessKeyId.trim() : ''
      const secretAccessKey = typeof raw.obs.secretAccessKey === 'string' ? raw.obs.secretAccessKey : ''
      const verifiedAt = typeof raw.obs.verifiedAt === 'string' && raw.obs.verifiedAt.trim() !== ''
        ? raw.obs.verifiedAt.trim()
        : undefined
      if (endpoint !== '' || bucket !== '' || accessKeyId !== '' || secretAccessKey !== '' || verifiedAt != null) {
        obs = {
          endpoint,
          bucket,
          accessKeyId,
          secretAccessKey,
          ...(verifiedAt != null ? { verifiedAt } : {}),
        }
      }
    }
    let hwDrive: HwDriveAuthConfig | undefined
    if (isPlainObject(raw.hwDrive)) {
      const h = raw.hwDrive
      const hwClientId = typeof h.clientId === 'string' ? h.clientId.trim() : ''
      const hwClientSecret = typeof h.clientSecret === 'string' ? h.clientSecret : ''
      const hwRedirectUri = typeof h.redirectUri === 'string' && h.redirectUri.trim() !== ''
        ? h.redirectUri.trim()
        : HWDRIVE_DEFAULT_REDIRECT_FALLBACK
      const hwDomain = typeof h.domain === 'string' && h.domain.trim() !== '' ? h.domain.trim() : undefined
      const hwAccess = typeof h.accessToken === 'string' && h.accessToken !== '' ? h.accessToken : undefined
      const hwRefresh = typeof h.refreshToken === 'string' && h.refreshToken !== '' ? h.refreshToken : undefined
      const hwExpires = typeof h.expiresAt === 'number' && Number.isFinite(h.expiresAt) ? h.expiresAt : undefined
      const hwAccRaw = isPlainObject(h.account) ? h.account : null
      const hwAccount: OneDriveAccount | undefined = hwAccRaw != null
        ? {
            ...(typeof hwAccRaw.displayName === 'string' && hwAccRaw.displayName.trim() !== '' ? { displayName: hwAccRaw.displayName.trim() } : {}),
            ...(typeof hwAccRaw.email === 'string' && hwAccRaw.email.trim() !== '' ? { email: hwAccRaw.email.trim() } : {}),
          }
        : undefined
      let hwQuota: HwDriveStorageQuota | undefined
      if (isPlainObject(h.storageQuota)) {
        const usedSpace = Number(h.storageQuota.usedSpace)
        const userCapacity = Number(h.storageQuota.userCapacity)
        if (Number.isFinite(usedSpace) && usedSpace >= 0 && Number.isFinite(userCapacity) && userCapacity >= 0) {
          hwQuota = { usedSpace, userCapacity }
        }
      }
      const hwUpdatedAt = typeof h.updatedAt === 'string' && h.updatedAt.trim() !== '' ? h.updatedAt.trim() : undefined
      if (hwClientId !== '' || hwClientSecret !== '' || hwAccess != null || hwRefresh != null || typeof h.redirectUri === 'string') {
        hwDrive = {
          clientId: hwClientId,
          clientSecret: hwClientSecret,
          redirectUri: hwRedirectUri,
          ...(hwDomain != null ? { domain: hwDomain } : {}),
          ...(hwAccess != null ? { accessToken: hwAccess } : {}),
          ...(hwRefresh != null ? { refreshToken: hwRefresh } : {}),
          ...(hwExpires != null ? { expiresAt: hwExpires } : {}),
          ...(hwAccount != null ? { account: hwAccount } : {}),
          ...(hwQuota != null ? { storageQuota: hwQuota } : {}),
          ...(hwUpdatedAt != null ? { updatedAt: hwUpdatedAt } : {}),
        }
      }
    }
    return {
      ...(provider != null ? { provider } : {}),
      clientId,
      remoteRoot,
      ...(proxyUrl !== '' ? { proxyUrl } : {}),
      autoSync,
      ...(typeof raw.accessToken === 'string' && raw.accessToken !== '' ? { accessToken: raw.accessToken } : {}),
      ...(typeof raw.refreshToken === 'string' && raw.refreshToken !== '' ? { refreshToken: raw.refreshToken } : {}),
      ...(typeof raw.expiresAt === 'number' && Number.isFinite(raw.expiresAt) ? { expiresAt: raw.expiresAt } : {}),
      ...(account != null ? { account } : {}),
      ...(obs != null ? { obs } : {}),
      ...(hwDrive != null ? { hwDrive } : {}),
      ...(typeof raw.updatedAt === 'string' ? { updatedAt: raw.updatedAt } : {}),
    }
  } catch {
    return { clientId: '', remoteRoot: DEFAULT_REMOTE_ROOT, autoSync: true }
  }
}

function normalizeHwRedirectInline(raw?: string): string {
  const trimmed = typeof raw === 'string' ? raw.trim() : ''
  if (trimmed === '') return HWDRIVE_DEFAULT_REDIRECT_FALLBACK
  let u: URL
  try {
    u = new URL(trimmed)
  } catch {
    throw new CloudSyncError('华为云空间回调地址格式非法（必须以 http:// 或 https:// 开头）：' + trimmed, 'INVALID_HWDRIVE_CONFIG', 400)
  }
  if ((u.protocol !== 'http:' && u.protocol !== 'https:') || u.hostname.trim() === '') {
    throw new CloudSyncError('华为云空间回调地址仅支持 http:// 或 https:// 协议：' + trimmed, 'INVALID_HWDRIVE_CONFIG', 400)
  }
  return u.toString()
}

export function toPublicStatus(cfg: OneDriveAuthConfig): OneDrivePublicStatus {
  const provider: CloudProviderId = cfg.provider === 'huawei-obs'
    ? 'huawei-obs'
    : (cfg.provider === 'huawei-drive' ? 'huawei-drive' : 'onedrive')
  const obsPublic: ObsPublicConfig | null = cfg.obs != null
    ? {
        endpoint: cfg.obs.endpoint,
        bucket: cfg.obs.bucket,
        accessKeyId: cfg.obs.accessKeyId,
        hasSecretKey: Boolean(cfg.obs.secretAccessKey),
        verifiedAt: cfg.obs.verifiedAt ?? null,
      }
    : null
  const hwConnected = Boolean(
    cfg.hwDrive?.clientId
    && cfg.hwDrive?.clientSecret
    && (cfg.hwDrive?.refreshToken
      || (cfg.hwDrive?.accessToken && (cfg.hwDrive.expiresAt == null || cfg.hwDrive.expiresAt > Date.now()))),
  )
  const hwDrivePublic: HwDrivePublicConfig | null = cfg.hwDrive != null
    ? {
        clientId: cfg.hwDrive.clientId,
        hasClientSecret: Boolean(cfg.hwDrive.clientSecret),
        redirectUri: cfg.hwDrive.redirectUri || HWDRIVE_DEFAULT_REDIRECT_FALLBACK,
        domain: cfg.hwDrive.domain || HWDRIVE_DEFAULT_DOMAIN_FALLBACK,
        connected: hwConnected,
        account: hwConnected ? (cfg.hwDrive.account ?? { displayName: '华为云空间' }) : null,
        storageQuota: hwConnected ? (cfg.hwDrive.storageQuota ?? null) : null,
        updatedAt: cfg.hwDrive.updatedAt ?? null,
      }
    : null
  if (provider === 'huawei-obs') {
    const connected = Boolean(
      cfg.obs?.endpoint
      && cfg.obs?.bucket
      && cfg.obs?.accessKeyId
      && cfg.obs?.secretAccessKey
      && cfg.obs?.verifiedAt,
    )
    return {
      provider,
      clientId: cfg.clientId,
      remoteRoot: cfg.remoteRoot,
      proxyUrl: cfg.proxyUrl ?? '',
      autoSync: cfg.autoSync !== false,
      connected,
      account: connected
        ? { displayName: '华为云 OBS · ' + cfg.obs!.bucket, email: cfg.obs!.endpoint }
        : null,
      obs: obsPublic,
      hwDrive: hwDrivePublic,
      updatedAt: cfg.updatedAt ?? null,
    }
  }
  if (provider === 'huawei-drive') {
    return {
      provider,
      clientId: cfg.clientId,
      remoteRoot: cfg.remoteRoot,
      proxyUrl: cfg.proxyUrl ?? '',
      autoSync: cfg.autoSync !== false,
      connected: hwConnected,
      account: hwConnected ? (cfg.hwDrive?.account ?? { displayName: '华为云空间' }) : null,
      obs: obsPublic,
      hwDrive: hwDrivePublic,
      updatedAt: cfg.updatedAt ?? null,
    }
  }
  const hasToken = Boolean(cfg.refreshToken)
    || Boolean(cfg.accessToken && (cfg.expiresAt == null || cfg.expiresAt > Date.now()))
  return {
    provider,
    clientId: cfg.clientId,
    remoteRoot: cfg.remoteRoot,
    proxyUrl: cfg.proxyUrl ?? '',
    autoSync: cfg.autoSync !== false,
    connected: hasToken,
    account: cfg.account ?? null,
    obs: obsPublic,
    hwDrive: hwDrivePublic,
    updatedAt: cfg.updatedAt ?? null,
  }
}

/** 读取公开配置与连接状态（严禁暴露 accessToken / refreshToken / secretAccessKey） */
export function getCloudStatus(stateDir: string): OneDrivePublicStatus {
  return toPublicStatus(readAuthConfig(stateDir))
}

/** 保存多云配置（切换 provider 时保留另一厂商已保存字段；变更核心凭据时自动失效旧认证状态） */
export function saveCloudConfig(
  stateDir: string,
  input: {
    provider?: CloudProviderId
    clientId?: string
    remoteRoot?: string
    proxyUrl?: string
    autoSync?: boolean
    obs?: {
      endpoint?: string
      bucket?: string
      accessKeyId?: string
      secretAccessKey?: string
    }
    hwDrive?: {
      clientId?: string
      clientSecret?: string
      redirectUri?: string
      domain?: string
    }
  },
): OneDrivePublicStatus {
  const prev = readAuthConfig(stateDir)
  let nextProvider = prev.provider
  if (input.provider !== undefined) {
    if (input.provider !== 'onedrive' && input.provider !== 'huawei-obs' && input.provider !== 'huawei-drive') {
      throw new CloudSyncError('不支持的云存储类型：' + String(input.provider), 'INVALID_PROVIDER', 400)
    }
    nextProvider = input.provider
  }
  const nextClientId = input.clientId !== undefined ? String(input.clientId).trim() : prev.clientId
  const nextRemoteRoot = input.remoteRoot !== undefined
    ? normalizeRemoteRoot(input.remoteRoot)
    : prev.remoteRoot
  const nextProxyUrl = input.proxyUrl !== undefined
    ? normalizeProxyUrl(input.proxyUrl)
    : (prev.proxyUrl ?? '')
  const nextAutoSync = typeof input.autoSync === 'boolean' ? input.autoSync : prev.autoSync
  const clientChanged = prev.clientId !== '' && nextClientId !== prev.clientId

  let nextObs: ObsAuthConfig | undefined = prev.obs
  if (input.obs !== undefined) {
    const prevObs = prev.obs
    const nextEndpoint = input.obs.endpoint !== undefined
      ? (input.obs.endpoint.trim() === '' ? '' : normalizeObsEndpoint(input.obs.endpoint))
      : (prevObs?.endpoint ?? '')
    const nextBucket = input.obs.bucket !== undefined
      ? (input.obs.bucket.trim() === '' ? '' : validateObsBucket(input.obs.bucket))
      : (prevObs?.bucket ?? '')
    const nextAccessKeyId = input.obs.accessKeyId !== undefined
      ? String(input.obs.accessKeyId).trim()
      : (prevObs?.accessKeyId ?? '')
    const nextSecretAccessKey = input.obs.secretAccessKey !== undefined
      ? String(input.obs.secretAccessKey)
      : (prevObs?.secretAccessKey ?? '')
    const obsChanged = nextEndpoint !== (prevObs?.endpoint ?? '')
      || nextBucket !== (prevObs?.bucket ?? '')
      || nextAccessKeyId !== (prevObs?.accessKeyId ?? '')
      || nextSecretAccessKey !== (prevObs?.secretAccessKey ?? '')
    const nextVerifiedAt = (!obsChanged && nextSecretAccessKey !== '') ? prevObs?.verifiedAt : undefined
    if (nextEndpoint !== '' || nextBucket !== '' || nextAccessKeyId !== '' || nextSecretAccessKey !== '' || nextVerifiedAt != null) {
      nextObs = {
        endpoint: nextEndpoint,
        bucket: nextBucket,
        accessKeyId: nextAccessKeyId,
        secretAccessKey: nextSecretAccessKey,
        ...(nextVerifiedAt != null ? { verifiedAt: nextVerifiedAt } : {}),
      }
    } else {
      nextObs = undefined
    }
  }

  let nextHwDrive: HwDriveAuthConfig | undefined = prev.hwDrive
  if (input.hwDrive !== undefined) {
    const prevHw = prev.hwDrive
    const nextHwClientId = input.hwDrive.clientId !== undefined
      ? String(input.hwDrive.clientId).trim()
      : (prevHw?.clientId ?? '')
    const nextHwClientSecret = input.hwDrive.clientSecret !== undefined && input.hwDrive.clientSecret !== ''
      ? String(input.hwDrive.clientSecret)
      : (prevHw?.clientSecret ?? '')
    const nextHwRedirectUri = input.hwDrive.redirectUri !== undefined
      ? normalizeHwRedirectInline(input.hwDrive.redirectUri)
      : (prevHw?.redirectUri || HWDRIVE_DEFAULT_REDIRECT_FALLBACK)
    const nextHwDomain = input.hwDrive.domain !== undefined
      ? String(input.hwDrive.domain).trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '').toLowerCase()
      : (prevHw?.domain ?? '')
    const hwClientChanged = (prevHw?.clientId ?? '') !== '' && nextHwClientId !== (prevHw?.clientId ?? '')
    if (nextHwClientId !== '' || nextHwClientSecret !== '' || input.hwDrive.redirectUri !== undefined || prevHw != null) {
      nextHwDrive = {
        clientId: nextHwClientId,
        clientSecret: nextHwClientSecret,
        redirectUri: nextHwRedirectUri,
        ...(!hwClientChanged && nextHwDomain !== '' ? { domain: nextHwDomain } : {}),
        ...(!hwClientChanged && prevHw?.accessToken ? { accessToken: prevHw.accessToken } : {}),
        ...(!hwClientChanged && prevHw?.refreshToken ? { refreshToken: prevHw.refreshToken } : {}),
        ...(!hwClientChanged && prevHw?.expiresAt != null ? { expiresAt: prevHw.expiresAt } : {}),
        ...(!hwClientChanged && prevHw?.account != null ? { account: prevHw.account } : {}),
        ...(!hwClientChanged && prevHw?.storageQuota != null ? { storageQuota: prevHw.storageQuota } : {}),
        ...(!hwClientChanged && prevHw?.updatedAt ? { updatedAt: prevHw.updatedAt } : {}),
      }
    } else {
      nextHwDrive = undefined
    }
  }

  const next: OneDriveAuthConfig = {
    ...(nextProvider != null ? { provider: nextProvider } : {}),
    clientId: nextClientId,
    remoteRoot: nextRemoteRoot,
    ...(nextProxyUrl !== '' ? { proxyUrl: nextProxyUrl } : {}),
    autoSync: nextAutoSync,
    ...(!clientChanged && prev.accessToken ? { accessToken: prev.accessToken } : {}),
    ...(!clientChanged && prev.refreshToken ? { refreshToken: prev.refreshToken } : {}),
    ...(!clientChanged && prev.expiresAt != null ? { expiresAt: prev.expiresAt } : {}),
    ...(!clientChanged && prev.account != null ? { account: prev.account } : {}),
    ...(nextObs != null ? { obs: nextObs } : {}),
    ...(nextHwDrive != null ? { hwDrive: nextHwDrive } : {}),
    updatedAt: new Date().toISOString(),
  }
  writeAuthFile(stateDir, next)
  return toPublicStatus(next)
}

/** 按当前激活 provider 断开云端连接（保留非敏感配置与另一厂商凭据） */
export function disconnectOneDrive(stateDir: string): OneDrivePublicStatus {
  const prev = readAuthConfig(stateDir)
  const activeProvider: CloudProviderId = prev.provider === 'huawei-obs'
    ? 'huawei-obs'
    : (prev.provider === 'huawei-drive' ? 'huawei-drive' : 'onedrive')
  if (activeProvider === 'huawei-obs') {
    const nextObs: ObsAuthConfig | undefined = prev.obs != null
      ? {
          endpoint: prev.obs.endpoint,
          bucket: prev.obs.bucket,
          accessKeyId: prev.obs.accessKeyId,
          secretAccessKey: '',
        }
      : undefined
    const next: OneDriveAuthConfig = {
      ...prev,
      provider: 'huawei-obs',
      ...(nextObs != null ? { obs: nextObs } : {}),
      updatedAt: new Date().toISOString(),
    }
    writeAuthFile(stateDir, next)
    return toPublicStatus(next)
  }
  if (activeProvider === 'huawei-drive') {
    const nextHwDrive: HwDriveAuthConfig | undefined = prev.hwDrive != null
      ? {
          clientId: prev.hwDrive.clientId,
          clientSecret: prev.hwDrive.clientSecret,
          redirectUri: prev.hwDrive.redirectUri || HWDRIVE_DEFAULT_REDIRECT_FALLBACK,
        }
      : undefined
    const next: OneDriveAuthConfig = {
      ...prev,
      provider: 'huawei-drive',
      ...(nextHwDrive != null ? { hwDrive: nextHwDrive } : { hwDrive: undefined }),
      updatedAt: new Date().toISOString(),
    }
    writeAuthFile(stateDir, next)
    return toPublicStatus(next)
  }
  const next: OneDriveAuthConfig = {
    ...(prev.provider != null ? { provider: prev.provider } : {}),
    clientId: prev.clientId,
    remoteRoot: prev.remoteRoot,
    ...(prev.proxyUrl ? { proxyUrl: prev.proxyUrl } : {}),
    autoSync: prev.autoSync,
    ...(prev.obs != null ? { obs: prev.obs } : {}),
    ...(prev.hwDrive != null ? { hwDrive: prev.hwDrive } : {}),
    updatedAt: new Date().toISOString(),
  }
  writeAuthFile(stateDir, next)
  return toPublicStatus(next)
}

/** `disconnectOneDrive` 的多云语义别名 */
export const disconnectCloud = disconnectOneDrive

async function readJsonSafe(res: Response): Promise<Record<string, unknown>> {
  try {
    const text = await res.text()
    if (text.trim() === '') return {}
    const parsed = JSON.parse(text) as unknown
    return isPlainObject(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

/** 启动 Microsoft OAuth2 Device Code Flow 登录（tenant=common，兼容个人与组织账号） */
export async function startDeviceLogin(
  stateDir: string,
  opts: { clientId?: string; remoteRoot?: string; proxyUrl?: string; retryDelayMs?: number } = {},
  fetchFn?: FetchFn,
): Promise<DeviceLoginStartResult> {
  const prev = readAuthConfig(stateDir)
  const clientId = (opts.clientId !== undefined ? String(opts.clientId) : prev.clientId).trim()
  if (clientId === '') {
    throw new CloudSyncError('请先配置 Microsoft Entra 应用 Client ID', 'MISSING_CLIENT_ID', 400)
  }
  const remoteRoot = opts.remoteRoot !== undefined ? normalizeRemoteRoot(opts.remoteRoot) : prev.remoteRoot
  const proxyUrl = opts.proxyUrl !== undefined ? normalizeProxyUrl(opts.proxyUrl) : (prev.proxyUrl ?? '')
  saveCloudConfig(stateDir, { clientId, remoteRoot, proxyUrl })

  const form = new URLSearchParams({
    client_id: clientId,
    scope: OAUTH_SCOPE,
  })
  const res = await requestWithRetry(OAUTH_DEVICE_CODE_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form.toString(),
  }, fetchFn, opts.retryDelayMs, proxyUrl)
  const data = await readJsonSafe(res)
  if (!res.ok) {
    const desc = String(data.error_description ?? data.error ?? `HTTP ${res.status}`)
    throw new CloudSyncError('启动 OneDrive 设备登录失败：' + desc, 'OAUTH_START_FAILED', res.status)
  }
  const deviceCode = typeof data.device_code === 'string' ? data.device_code : ''
  const userCode = typeof data.user_code === 'string' ? data.user_code : ''
  const verificationUri = typeof data.verification_uri === 'string'
    ? data.verification_uri
    : (typeof data.verification_url === 'string' ? data.verification_url : 'https://microsoft.com/devicelogin')
  if (deviceCode === '' || userCode === '') {
    throw new CloudSyncError('OneDrive 设备登录响应缺少 device_code 或 user_code', 'OAUTH_INVALID_RESPONSE', 502)
  }
  return {
    deviceCode,
    userCode,
    verificationUri,
    expiresIn: Number(data.expires_in ?? 900),
    interval: Number(data.interval ?? 5),
    message: typeof data.message === 'string' ? data.message : '',
  }
}

/** 轮询一次 Device Code 授权状态；成功后拉取 /v1.0/me 并原子落盘凭据 */
export async function pollDeviceLogin(
  stateDir: string,
  opts: { clientId?: string; deviceCode: string; remoteRoot?: string; proxyUrl?: string; retryDelayMs?: number },
  fetchFn?: FetchFn,
): Promise<DeviceLoginPollResult> {
  const prev = readAuthConfig(stateDir)
  const clientId = (opts.clientId !== undefined ? String(opts.clientId) : prev.clientId).trim()
  const deviceCode = String(opts.deviceCode ?? '').trim()
  if (clientId === '') {
    throw new CloudSyncError('缺少 Client ID', 'MISSING_CLIENT_ID', 400)
  }
  if (deviceCode === '') {
    throw new CloudSyncError('缺少 deviceCode', 'MISSING_DEVICE_CODE', 400)
  }
  const remoteRoot = opts.remoteRoot !== undefined ? normalizeRemoteRoot(opts.remoteRoot) : prev.remoteRoot
  const proxyUrl = opts.proxyUrl !== undefined ? normalizeProxyUrl(opts.proxyUrl) : (prev.proxyUrl ?? '')

  const form = new URLSearchParams({
    grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
    client_id: clientId,
    device_code: deviceCode,
  })
  const res = await requestWithRetry(OAUTH_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form.toString(),
  }, fetchFn, opts.retryDelayMs, proxyUrl)
  const data = await readJsonSafe(res)
  if (!res.ok) {
    const errCode = typeof data.error === 'string' ? data.error : ''
    if (errCode === 'authorization_pending') return { status: 'pending' }
    if (errCode === 'slow_down') return { status: 'slow_down' }
    const desc = String(data.error_description ?? errCode ?? `HTTP ${res.status}`)
    throw new CloudSyncError('OneDrive 授权轮询失败：' + desc, errCode === 'expired_token' ? 'OAUTH_EXPIRED' : 'OAUTH_POLL_FAILED', res.status)
  }

  const accessToken = typeof data.access_token === 'string' ? data.access_token : ''
  const refreshToken = typeof data.refresh_token === 'string' ? data.refresh_token : undefined
  if (accessToken === '') {
    throw new CloudSyncError('OneDrive 授权响应缺少 access_token', 'OAUTH_INVALID_RESPONSE', 502)
  }
  const expiresInSec = Number(data.expires_in ?? 3600)
  const expiresAt = Date.now() + (Number.isFinite(expiresInSec) ? expiresInSec : 3600) * 1000

  let account: OneDriveAccount = {}
  try {
    const meRes = await requestWithRetry(`${GRAPH_BASE}/me`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${accessToken}` },
    }, fetchFn, opts.retryDelayMs, proxyUrl)
    if (meRes.ok) {
      const me = await readJsonSafe(meRes)
      const displayName = typeof me.displayName === 'string' && me.displayName.trim() !== '' ? me.displayName.trim() : undefined
      const mail = typeof me.mail === 'string' && me.mail.trim() !== '' ? me.mail.trim() : ''
      const upn = typeof me.userPrincipalName === 'string' && me.userPrincipalName.trim() !== '' ? me.userPrincipalName.trim() : ''
      const email = mail || upn || undefined
      account = {
        ...(displayName ? { displayName } : {}),
        ...(email ? { email } : {}),
      }
    }
  } catch { /* 拉取资料失败不阻断登录成功 */ }

  writeAuthFile(stateDir, {
    provider: 'onedrive',
    clientId,
    remoteRoot,
    ...(proxyUrl !== '' ? { proxyUrl } : {}),
    autoSync: prev.autoSync,
    accessToken,
    ...(refreshToken ? { refreshToken } : {}),
    expiresAt,
    account,
    ...(prev.obs != null ? { obs: prev.obs } : {}),
    ...(prev.hwDrive != null ? { hwDrive: prev.hwDrive } : {}),
    updatedAt: new Date().toISOString(),
  })
  return { status: 'connected', account }
}

const inflightRefresh = new Map<string, Promise<string>>()

/** 获取有效 Access Token；若距到期 <= 120s 则自动使用 refresh_token 静默换新并原子回写 */
export async function ensureValidAccessToken(
  stateDir: string,
  fetchFn?: FetchFn,
  retryDelayMs?: number,
  signal?: AbortSignal,
): Promise<string> {
  assertNotAborted(signal)
  const cfg = readAuthConfig(stateDir)
  if (!cfg.accessToken && !cfg.refreshToken) {
    throw new CloudSyncError('尚未连接 OneDrive，请先完成登录授权', 'CLOUD_NOT_CONNECTED', 401)
  }
  const now = Date.now()
  if (cfg.accessToken && (cfg.expiresAt == null || cfg.expiresAt - now > TOKEN_REFRESH_MARGIN_MS)) {
    return cfg.accessToken
  }
  if (!cfg.refreshToken || !cfg.clientId) {
    throw new CloudSyncError('OneDrive 授权已过期且缺少 refresh_token，请重新登录', 'CLOUD_AUTH_EXPIRED', 401)
  }

  const key = resolve(stateDir)
  const existing = inflightRefresh.get(key)
  if (existing != null) return existing

  const task = (async (): Promise<string> => {
    const form = new URLSearchParams({
      grant_type: 'refresh_token',
      client_id: cfg.clientId,
      refresh_token: cfg.refreshToken as string,
      scope: OAUTH_SCOPE,
    })
    const res = await requestWithRetry(OAUTH_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
    }, fetchFn, retryDelayMs, cfg.proxyUrl, signal)
    const data = await readJsonSafe(res)
    if (!res.ok) {
      const desc = String(data.error_description ?? data.error ?? `HTTP ${res.status}`)
      throw new CloudSyncError('OneDrive Token 刷新失败，请重新登录：' + desc, 'CLOUD_AUTH_EXPIRED', 401)
    }
    const nextAccess = typeof data.access_token === 'string' ? data.access_token : ''
    if (nextAccess === '') {
      throw new CloudSyncError('OneDrive Token 刷新响应缺少 access_token', 'CLOUD_AUTH_EXPIRED', 401)
    }
    const nextRefresh = typeof data.refresh_token === 'string' && data.refresh_token !== ''
      ? data.refresh_token
      : cfg.refreshToken
    const expiresInSec = Number(data.expires_in ?? 3600)
    const nextExpiresAt = Date.now() + (Number.isFinite(expiresInSec) ? expiresInSec : 3600) * 1000
    writeAuthFile(stateDir, {
      ...cfg,
      accessToken: nextAccess,
      refreshToken: nextRefresh,
      expiresAt: nextExpiresAt,
      updatedAt: new Date().toISOString(),
    })
    return nextAccess
  })()

  inflightRefresh.set(key, task)
  try {
    return await task
  } finally {
    inflightRefresh.delete(key)
  }
}

/* ============================================================================
 * 通用网络抖动重试与 OneDrive Microsoft Graph API 传输原语
 * ============================================================================ */

function parseRetryAfterMs(headerVal: string | null): number | null {
  if (!headerVal) return null
  const trimmed = headerVal.trim()
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    return Math.max(0, Math.min(30_000, Math.round(Number(trimmed) * 1000)))
  }
  const ts = Date.parse(trimmed)
  if (Number.isFinite(ts)) {
    return Math.max(0, Math.min(30_000, ts - Date.now()))
  }
  return null
}

function retryDelayForAttempt(attempt: number, baseDelayMs?: number): number {
  const std = DEFAULT_RETRY_DELAYS_MS[Math.min(attempt, DEFAULT_RETRY_DELAYS_MS.length - 1)]
  if (baseDelayMs === undefined) return std
  if (baseDelayMs <= 0) return 0
  return Math.round(baseDelayMs * (std / DEFAULT_RETRY_DELAYS_MS[0]))
}

/**
 * 统一网络抖动重试（覆盖 OAuth 登录/轮询/续期与全部 Graph API）：
 *  - 自动重试 HTTP 429（尊重 Retry-After）与 5xx；
 *  - 自动捕获网络抛错（fetch failed / ECONNRESET / ETIMEDOUT / UND_ERR_CONNECT_TIMEOUT / EAI_AGAIN / socket hang up 等），
 *    按 300ms / 800ms / 1600ms 退避最多重试 3 次；
 *  - 注入 mock fetchFn 时可传 `baseDelayMs = 0` 零等待完成单测。
 */
export async function requestWithRetry(
  url: string,
  init: RequestInit = {},
  fetchFn?: FetchFn,
  baseDelayMs?: number,
  proxyUrl?: string,
  signal?: AbortSignal,
): Promise<Response> {
  const effectiveSignal = signal ?? (init.signal ?? undefined)
  const nextInit: RequestInit = effectiveSignal != null && init.signal == null
    ? { ...init, signal: effectiveSignal }
    : init
  const fn = resolveFetch(fetchFn, proxyUrl)
  let lastRes: Response | null = null
  let lastErr: unknown = null

  for (let attempt = 0; attempt <= MAX_RETRIES; attempt += 1) {
    assertNotAborted(effectiveSignal)
    try {
      const res = await fn(url, nextInit)
      assertNotAborted(effectiveSignal)
      if (res.status !== 429 && !(res.status >= 500 && res.status <= 599)) {
        return res
      }
      lastRes = res
      lastErr = null
      if (attempt >= MAX_RETRIES) break
      const retryAfter = res.status === 429 ? parseRetryAfterMs(res.headers.get('retry-after')) : null
      const delay = retryAfter != null ? retryAfter : retryDelayForAttempt(attempt, baseDelayMs)
      await sleepMs(delay, effectiveSignal)
    } catch (e) {
      if (effectiveSignal?.aborted || isAbortLikeError(e)) {
        throw new CloudSyncError('已取消本次同步', 'SYNC_ABORTED', 499, e)
      }
      lastErr = e
      lastRes = null
      if (!isRetryableNetworkError(e) || attempt >= MAX_RETRIES) {
        if (e instanceof CloudSyncError) throw e
        throw new CloudSyncError(formatNetworkError(e), 'NETWORK_ERROR', 502, e)
      }
      await sleepMs(retryDelayForAttempt(attempt, baseDelayMs), effectiveSignal)
    }
  }

  if (lastRes != null) return lastRes
  throw new CloudSyncError(formatNetworkError(lastErr), 'NETWORK_ERROR', 502, lastErr)
}

export async function formatGraphError(res: Response, action: string): Promise<CloudSyncError> {
  let detail = `HTTP ${res.status}`
  try {
    const text = await res.text()
    if (text.trim() !== '') {
      try {
        const parsed = JSON.parse(text) as { error?: { message?: string; code?: string } }
        if (parsed.error?.message) detail = `${parsed.error.code ?? res.status}: ${parsed.error.message}`
        else detail = text.slice(0, 240)
      } catch {
        detail = text.slice(0, 240)
      }
    }
  } catch { /* ignore */ }
  const code = res.status === 401 ? 'CLOUD_AUTH_EXPIRED' : 'GRAPH_ERROR'
  return new CloudSyncError(`${action}失败（${detail}）`, code, res.status)
}

/**
 * 上传文件到 OneDrive：
 *  - <= 4 MiB：直接 `PUT /me/drive/root:/<encoded>:/content`（自动建父目录）；
 *  - > 4 MiB：走 `createUploadSession`，按 `327680 * 10`（3.2 MiB）分片上传。
 */
export async function uploadFile(
  token: string,
  remotePath: string,
  buf: Buffer | Uint8Array | string,
  fetchFn?: FetchFn,
  proxyUrl?: string,
  baseDelayMs?: number,
  signal?: AbortSignal,
): Promise<{ size: number; id?: string }> {
  assertNotAborted(signal)
  const data = Buffer.isBuffer(buf)
    ? buf
    : (buf instanceof Uint8Array ? Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength) : Buffer.from(buf, 'utf8'))
  const encoded = encodeGraphPath(remotePath)
  if (encoded === '') {
    throw new CloudSyncError('上传路径不能为空', 'INVALID_REMOTE_PATH', 400)
  }

  if (data.length <= SIMPLE_UPLOAD_LIMIT) {
    const url = `${GRAPH_BASE}/me/drive/root:/${encoded}:/content`
    const res = await requestWithRetry(url, {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/octet-stream',
      },
      body: new Uint8Array(data),
    }, fetchFn, baseDelayMs, proxyUrl, signal)
    if (!res.ok) throw await formatGraphError(res, `上传文件 ${remotePath}`)
    const meta = await readJsonSafe(res)
    return {
      size: data.length,
      ...(typeof meta.id === 'string' ? { id: meta.id } : {}),
    }
  }

  // > 4 MiB：创建分片上传会话
  const sessionUrl = `${GRAPH_BASE}/me/drive/root:/${encoded}:/createUploadSession`
  const sessionRes = await requestWithRetry(sessionUrl, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      item: {
        '@microsoft.graph.conflictBehavior': 'replace',
      },
    }),
  }, fetchFn, baseDelayMs, proxyUrl, signal)
  if (!sessionRes.ok) throw await formatGraphError(sessionRes, `创建分片上传会话 ${remotePath}`)
  const sessionData = await readJsonSafe(sessionRes)
  const uploadUrl = typeof sessionData.uploadUrl === 'string' ? sessionData.uploadUrl : ''
  if (uploadUrl === '') {
    throw new CloudSyncError(`创建分片上传会话未返回 uploadUrl：${remotePath}`, 'GRAPH_ERROR', 502)
  }

  const total = data.length
  let finalId: string | undefined
  for (let offset = 0; offset < total; offset += UPLOAD_CHUNK_SIZE) {
    assertNotAborted(signal)
    const end = Math.min(offset + UPLOAD_CHUNK_SIZE, total) - 1
    const chunk = data.subarray(offset, end + 1)
    const putRes = await requestWithRetry(uploadUrl, {
      method: 'PUT',
      headers: {
        'Content-Length': String(chunk.length),
        'Content-Range': `bytes ${offset}-${end}/${total}`,
      },
      body: new Uint8Array(chunk),
    }, fetchFn, baseDelayMs, proxyUrl, signal)
    if (!putRes.ok) throw await formatGraphError(putRes, `分片上传 ${remotePath} (${offset}-${end}/${total})`)
    if (end === total - 1) {
      const meta = await readJsonSafe(putRes)
      if (typeof meta.id === 'string') finalId = meta.id
    }
  }
  return { size: total, ...(finalId ? { id: finalId } : {}) }
}

/** 下载 OneDrive 文件；404 时清晰返回 `null` 表示不存在 */
export async function downloadFile(
  token: string,
  remotePath: string,
  fetchFn?: FetchFn,
  proxyUrl?: string,
  baseDelayMs?: number,
  signal?: AbortSignal,
): Promise<Buffer | null> {
  assertNotAborted(signal)
  const encoded = encodeGraphPath(remotePath)
  if (encoded === '') return null
  const url = `${GRAPH_BASE}/me/drive/root:/${encoded}:/content`
  const res = await requestWithRetry(url, {
    method: 'GET',
    headers: { Authorization: `Bearer ${token}` },
  }, fetchFn, baseDelayMs, proxyUrl, signal)
  if (res.status === 404) return null
  if (!res.ok) throw await formatGraphError(res, `下载文件 ${remotePath}`)
  const ab = await res.arrayBuffer()
  assertNotAborted(signal)
  return Buffer.from(ab)
}

/** 删除 OneDrive 远端文件；404 视为已不存在并返回 `false` */
export async function deleteRemoteFile(
  token: string,
  remotePath: string,
  fetchFn?: FetchFn,
  proxyUrl?: string,
  baseDelayMs?: number,
  signal?: AbortSignal,
): Promise<boolean> {
  assertNotAborted(signal)
  const encoded = encodeGraphPath(remotePath)
  if (encoded === '') return false
  const url = `${GRAPH_BASE}/me/drive/root:/${encoded}`
  const res = await requestWithRetry(url, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${token}` },
  }, fetchFn, baseDelayMs, proxyUrl, signal)
  if (res.status === 404) return false
  if (!res.ok) throw await formatGraphError(res, `删除远端文件 ${remotePath}`)
  return true
}

/** 列出远端目录子项（自动跟踪 `@odata.nextLink` 分页）；目录不存在（404）返回 `null` */
export async function listRemoteFolder(
  token: string,
  remotePath: string,
  fetchFn?: FetchFn,
  proxyUrl?: string,
  baseDelayMs?: number,
): Promise<RemoteDriveItem[] | null> {
  const encoded = encodeGraphPath(remotePath)
  let nextUrl = encoded === ''
    ? `${GRAPH_BASE}/me/drive/root/children`
    : `${GRAPH_BASE}/me/drive/root:/${encoded}:/children`
  const items: RemoteDriveItem[] = []
  let first = true
  while (nextUrl !== '') {
    const res = await requestWithRetry(nextUrl, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}` },
    }, fetchFn, baseDelayMs, proxyUrl)
    if (res.status === 404) {
      return first ? null : items
    }
    if (!res.ok) throw await formatGraphError(res, `列举远端目录 ${remotePath}`)
    first = false
    const data = await readJsonSafe(res)
    const value = Array.isArray(data.value) ? data.value : []
    for (const raw of value) {
      if (!isPlainObject(raw)) continue
      const name = typeof raw.name === 'string' ? raw.name : ''
      if (name === '') continue
      items.push({
        name,
        ...(typeof raw.id === 'string' ? { id: raw.id } : {}),
        isFolder: raw.folder != null,
        size: Number(raw.size ?? 0),
        ...(typeof raw.lastModifiedDateTime === 'string' ? { lastModifiedDateTime: raw.lastModifiedDateTime } : {}),
      })
    }
    nextUrl = typeof data['@odata.nextLink'] === 'string' ? data['@odata.nextLink'] : ''
  }
  return items
}

/* ============================================================================
 * 洁净文件过滤边界（与项目交接包一致）
 * ============================================================================ */

export const PROJECT_SKIP_DIR_NAMES = new Set([
  '.pnpm-store',
  'node_modules',
  '.git',
  '__pycache__',
  '.work',
  '_作业',
])

const PROJECT_SKIP_REL_DIRS = new Set([
  '.plan-board/svg-cache',
  '90_临时',
  'out',
  '_源/导入方案',
  '_源/合稿版本',
])

const PROJECT_SKIP_FILE_NAMES = new Set([
  '.lock',
  'board.lock',
  'Thumbs.db',
  '.DS_Store',
  '.virtfs_metadata',
  SYNC_MANIFEST_NAME,
])

const PROJECT_SKIP_REL_FILES = new Set([
  '.plan-board/workbench.json',
  '.plan-board/workspace.json',
  '.plan-board/sync-state.json',
  '_源/内容源/00_排版规格.json',
  '_源/内容源/00_合稿.md',
  '_源/内容源/00_目录.md',
])

const ASSETS_SKIP_NAMES = new Set([
  '.lock',
  '.virtfs_metadata',
  'Thumbs.db',
  '.DS_Store',
  'node_modules',
  '.git',
  '__pycache__',
  '.pytest_cache',
  '.venv',
  'venv',
  SYNC_MANIFEST_NAME,
])

/** 判断项目相对路径（POSIX 格式）是否应被同步过滤跳过 */
export function shouldSkipProjectEntry(relPosix: string, isDir = false): boolean {
  const norm = relPosix.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
  if (norm === '') return true
  const parts = norm.split('/')
  const name = parts[parts.length - 1]

  // 检查路径中任意目录段是否命中跳过目录名或相对目录
  for (let i = 0; i < parts.length; i += 1) {
    const seg = parts[i]
    const prefix = parts.slice(0, i + 1).join('/')
    const isSegDir = isDir || i < parts.length - 1
    if (isSegDir) {
      if (
        PROJECT_SKIP_DIR_NAMES.has(seg)
        || PROJECT_SKIP_REL_DIRS.has(prefix)
        || seg.startsWith(SYNC_PULL_TMP_PREFIX)
      ) return true
    }
  }

  if (isDir) return false

  if (PROJECT_SKIP_FILE_NAMES.has(name)) return true
  if (name.startsWith('~$') || name.startsWith('.t2.') || name.includes('.tmp.') || name.includes('.silent.')) return true
  if (PROJECT_SKIP_REL_FILES.has(norm)) return true
  if (norm.startsWith('.plan-board/') && name.includes('.bak')) return true
  if (norm.startsWith('成果/')) {
    const under = norm.slice('成果/'.length)
    if (!under.includes('/') && /\.(?:docx|pdf)$/i.test(name)) return true
  }
  return false
}

/** 判断全局资产库相对路径（如 `scenarios/...`）是否应被跳过 */
export function shouldSkipAssetEntry(relPosix: string, isDir = false): boolean {
  const norm = relPosix.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
  if (norm === '') return true
  const parts = norm.split('/')
  if (!(ASSET_SYNC_DIRS as readonly string[]).includes(parts[0])) return true
  for (let i = 0; i < parts.length; i += 1) {
    const seg = parts[i]
    if (ASSETS_SKIP_NAMES.has(seg) || seg.startsWith(SYNC_PULL_TMP_PREFIX)) return true
    const isSegFile = !isDir && i === parts.length - 1
    if (isSegFile && (seg.includes('.tmp.') || seg.includes('.bak') || /\.(?:pyc|pyo)$/i.test(seg))) return true
  }
  return false
}

export function collectProjectFiles(projectDir: string): Record<string, SyncFileEntry> {
  const out: Record<string, SyncFileEntry> = {}
  if (!existsSync(projectDir)) return out
  const walk = (dir: string, relPrefix: string): void => {
    for (const ent of readdirSync(dir, { withFileTypes: true })) {
      const relPosix = relPrefix === '' ? ent.name : `${relPrefix}/${ent.name}`
      const isDir = ent.isDirectory()
      if (shouldSkipProjectEntry(relPosix, isDir)) continue
      const full = join(dir, ent.name)
      if (isDir) {
        walk(full, relPosix)
      } else if (ent.isFile()) {
        out[relPosix] = hashFileCached(full)
      }
    }
  }
  walk(projectDir, '')
  return out
}

export function collectAssetFiles(dataRoot: string): Record<string, SyncFileEntry> {
  const out: Record<string, SyncFileEntry> = {}
  if (!existsSync(dataRoot)) return out
  const walk = (dir: string, relPrefix: string): void => {
    for (const ent of readdirSync(dir, { withFileTypes: true })) {
      const relPosix = `${relPrefix}/${ent.name}`
      const isDir = ent.isDirectory()
      if (shouldSkipAssetEntry(relPosix, isDir)) continue
      const full = join(dir, ent.name)
      if (isDir) {
        walk(full, relPosix)
      } else if (ent.isFile()) {
        out[relPosix] = hashFileCached(full)
      }
    }
  }
  for (const scope of ASSET_SYNC_DIRS) {
    const scopeDir = join(dataRoot, scope)
    if (!existsSync(scopeDir)) continue
    try {
      if (!statSync(scopeDir).isDirectory()) continue
    } catch { continue }
    walk(scopeDir, scope)
  }
  return out
}

/* ============================================================================
 * 本地 Board 版本与同步基线读写
 * ============================================================================ */

export function readBoardJsonOf(projectDir: string): { path: string; board: Board } | null {
  const candidates = [
    join(projectDir, '.plan-board', 'plan.board.json'),
    join(projectDir, '.plan-board', 'board.json'),
    join(projectDir, 'plan.board.json'),
    join(projectDir, 'board.json'),
  ]
  for (const p of candidates) {
    if (!existsSync(p)) continue
    try {
      const parsed = JSON.parse(readFileSync(p, 'utf8').replace(/^\uFEFF/, '')) as Board
      if (isPlainObject(parsed)) return { path: p, board: parsed }
    } catch { /* ignore */ }
  }
  return null
}

export function readBoardVersionOf(projectDir: string): { version: number; displayName: string; hasBoard: boolean } {
  const hit = readBoardJsonOf(projectDir)
  if (hit == null) return { version: 0, displayName: basename(resolve(projectDir)), hasBoard: false }
  const ver = typeof hit.board.version === 'number' && Number.isFinite(hit.board.version) ? hit.board.version : 0
  const displayName = typeof hit.board.plan?.name === 'string' && hit.board.plan.name.trim() !== ''
    ? hit.board.plan.name.trim()
    : basename(resolve(projectDir))
  return { version: ver, displayName, hasBoard: true }
}

export function readLocalSyncStateFile(file: string): LocalSyncState | null {
  if (!existsSync(file)) return null
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) as unknown
    if (!isPlainObject(raw)) return null
    const provider: CloudProviderId | undefined = raw.provider === 'huawei-obs'
      ? 'huawei-obs'
      : (raw.provider === 'huawei-drive'
        ? 'huawei-drive'
        : (raw.provider === 'onedrive' ? 'onedrive' : undefined))
    const obsBucket = typeof raw.obsBucket === 'string' && raw.obsBucket.trim() !== ''
      ? raw.obsBucket.trim()
      : undefined
    return {
      schema: LOCAL_SYNC_STATE_SCHEMA,
      ...(provider != null ? { provider } : {}),
      ...(obsBucket != null ? { obsBucket } : {}),
      baseBoardVersion: typeof raw.baseBoardVersion === 'number' && Number.isFinite(raw.baseBoardVersion) ? raw.baseBoardVersion : 0,
      remoteUpdatedAt: typeof raw.remoteUpdatedAt === 'string' ? raw.remoteUpdatedAt : '',
      lastSyncAt: typeof raw.lastSyncAt === 'string' ? raw.lastSyncAt : '',
      remoteRoot: typeof raw.remoteRoot === 'string' ? raw.remoteRoot : DEFAULT_REMOTE_ROOT,
      ...(typeof raw.filesHash === 'string' ? { filesHash: raw.filesHash } : {}),
      ...(typeof raw.pendingRemoteRenameFrom === 'string' && raw.pendingRemoteRenameFrom.trim() !== ''
        ? { pendingRemoteRenameFrom: raw.pendingRemoteRenameFrom.trim() }
        : {}),
    }
  } catch {
    return null
  }
}

/**
 * 校验并规范化华为云 OBS Endpoint：
 *  - 去除首尾空白、自动剥离 `https://` 或 `http://` 前缀与尾部 `/`；
 *  - 禁止包含路径、查询串、空格或非法字符；
 *  - 支持公有云标准域名（如 `obs.cn-north-4.myhuaweicloud.com`）与自定义 HTTPS 域名（允许可选 `:port`）。
 */
export function normalizeObsEndpoint(raw: string): string {
  const trimmed = typeof raw === 'string' ? raw.trim() : ''
  const stripped = trimmed.replace(/^https?:\/\//i, '').replace(/\/+$/, '')
  if (stripped === '') {
    throw new CloudSyncError('华为云 OBS Endpoint 不能为空', 'INVALID_OBS_CONFIG', 400)
  }
  if (/[\s/?#@\\\u0000-\u001f]/.test(stripped)) {
    throw new CloudSyncError(
      '华为云 OBS Endpoint 不能包含路径、空格或非法字符（示例：obs.cn-north-4.myhuaweicloud.com）：' + raw,
      'INVALID_OBS_CONFIG',
      400,
    )
  }
  const m = /^([a-zA-Z0-9.-]+)(?::(\d{1,5}))?$/.exec(stripped)
  if (m == null) {
    throw new CloudSyncError(
      '华为云 OBS Endpoint 域名格式非法（示例：obs.cn-north-4.myhuaweicloud.com）：' + raw,
      'INVALID_OBS_CONFIG',
      400,
    )
  }
  const host = m[1].toLowerCase()
  const portStr = m[2]
  if (host.length > 253 || host.startsWith('.') || host.endsWith('.') || host.includes('..')) {
    throw new CloudSyncError('华为云 OBS Endpoint 域名格式非法：' + raw, 'INVALID_OBS_CONFIG', 400)
  }
  for (const label of host.split('.')) {
    if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) {
      throw new CloudSyncError('华为云 OBS Endpoint 域名格式非法：' + raw, 'INVALID_OBS_CONFIG', 400)
    }
  }
  if (portStr !== undefined) {
    const port = Number(portStr)
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new CloudSyncError('华为云 OBS Endpoint 端口号非法（有效范围 1–65535）：' + raw, 'INVALID_OBS_CONFIG', 400)
    }
    return `${host}:${port}`
  }
  return host
}

/** 校验华为云 OBS 桶名规范（3–63 位小写字母、数字、`-`、`.`，首尾为字母或数字，不含 `..` 且非 IPv4） */
export function validateObsBucket(raw: string): string {
  const s = typeof raw === 'string' ? raw.trim() : ''
  if (
    s.length < 3
    || s.length > 63
    || !/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(s)
    || s.includes('..')
    || /^\d+(?:\.\d+){3}$/.test(s)
  ) {
    throw new CloudSyncError(
      '华为云 OBS 桶名不合法（需 3–63 位小写字母、数字、- 或 .，首尾为字母或数字，不能含连续 .. 或为 IPv4）：' + raw,
      'INVALID_OBS_CONFIG',
      400,
    )
  }
  return s
}

export function writeLocalSyncStateFile(file: string, state: LocalSyncState): void {
  mkdirSync(dirname(file), { recursive: true })
  writeFileAtomic(file, JSON.stringify(state, null, 2) + '\n', 'utf8')
}

export function projectSyncStatePath(projectDir: string): string {
  return join(projectDir, '.plan-board', 'sync-state.json')
}

export function assetsSyncStatePath(stateDir: string): string {
  return join(stateDir, ASSETS_SYNC_STATE_FILE)
}

export function parseSyncManifestBuffer(buf: Buffer | null): SyncManifest | null {
  if (buf == null) return null
  try {
    const raw = JSON.parse(buf.toString('utf8').replace(/^\uFEFF/, '')) as unknown
    if (!isPlainObject(raw) || raw.schema !== SYNC_MANIFEST_SCHEMA || !isPlainObject(raw.files)) {
      return null
    }
    const files: Record<string, SyncFileEntry> = {}
    for (const [k, v] of Object.entries(raw.files)) {
      if (!isPlainObject(v)) continue
      if (typeof v.sha256 !== 'string' || typeof v.size !== 'number') continue
      const storage: SyncFileStorage | undefined = v.storage === 'bundle' || v.storage === 'blob'
        ? v.storage
        : undefined
      files[k] = {
        size: v.size,
        sha256: v.sha256,
        ...(storage != null ? { storage } : {}),
      }
    }
    const mode = raw.mode === 'hybrid-zip' ? 'hybrid-zip' : undefined
    return {
      schema: SYNC_MANIFEST_SCHEMA,
      ...(mode != null ? { mode } : {}),
      ...(typeof raw.displayName === 'string' && raw.displayName.trim() !== '' ? { displayName: raw.displayName.trim() } : {}),
      boardVersion: typeof raw.boardVersion === 'number' && Number.isFinite(raw.boardVersion) ? raw.boardVersion : 0,
      updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : '',
      deviceName: typeof raw.deviceName === 'string' ? raw.deviceName : '',
      ...(typeof raw.bundleSha256 === 'string' && raw.bundleSha256 !== '' ? { bundleSha256: raw.bundleSha256 } : {}),
      ...(typeof raw.bundleSize === 'number' && Number.isFinite(raw.bundleSize) ? { bundleSize: raw.bundleSize } : {}),
      ...(typeof raw.bundleFileCount === 'number' && Number.isFinite(raw.bundleFileCount) ? { bundleFileCount: raw.bundleFileCount } : {}),
      files,
    }
  } catch {
    return null
  }
}

export async function fetchRemoteManifest(
  token: string,
  scopeRemotePath: string,
  fetchFn?: FetchFn,
  proxyUrl?: string,
  signal?: AbortSignal,
  baseDelayMs?: number,
): Promise<SyncManifest | null> {
  const buf = await downloadFile(token, `${scopeRemotePath}/${SYNC_MANIFEST_NAME}`, fetchFn, proxyUrl, baseDelayMs, signal)
  return parseSyncManifestBuffer(buf)
}
