/**
 * 纯 Node 内置 OneDrive 增量云同步引擎（Microsoft Graph API + Device Code Flow）。
 *
 * 设计约束：
 *  - 零外部依赖：仅使用 Node 内置 fetch / node:crypto / node:fs / node:os / node:path 及仓内原子写原语；
 *  - 凭据与数据严格隔离：OAuth 配置与 Token 只写 `<stateDir>/onedrive-auth.json`（POSIX 0o600），
 *    本地基线记在 `<project>/.plan-board/sync-state.json` 与 `<stateDir>/assets-sync-state.json` 且永不上传；
 *  - 零硬编码：不在源码中预置任何私有 Client ID 或账号；
 *  - 全离线可测：所有网络请求支持注入 `fetchFn`（默认 `globalThis.fetch`）。
 */
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import * as http from 'node:http'
import * as https from 'node:https'
import { homedir, hostname } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import * as tls from 'node:tls'

import { safeNamePart } from './cover.js'
import { writeFileAtomic, writeFileSyncRetry } from './fsretry.js'
import {
  mirrorHomeThreadsToShared,
  projectImHistoryDir,
  readImHistorySnapshot,
  sharedHomeImHistoryDir,
  sharedHomeImThreadsFile,
  syncHomeThreadsFromShared,
  writeImHistorySnapshot,
} from './imhistory.js'
import { HOME_IM_SCOPE, homeImThreadsFile, readIdeaThreads } from './imstore.js'
import type { Board } from './schema.js'
import { extractChatMessagesFromEvents } from './session-diag.js'
import { readSessionLog } from './sessionlog.js'
import { buildZip, parseZip } from './zip.js'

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
/** 大文件并发上传度 */
export const SYNC_UPLOAD_CONCURRENCY = 8
/** 大文件并发下载度 */
export const SYNC_DOWNLOAD_CONCURRENCY = 12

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

export const ASSET_SYNC_DIRS = ['scenarios', 'library', 'formats', 'covers', 'deliverables', 'ppt-themes', 'shared'] as const

const OAUTH_SCOPE = 'Files.ReadWrite offline_access User.Read'
const OAUTH_DEVICE_CODE_URL = 'https://login.microsoftonline.com/common/oauth2/v2.0/devicecode'
const OAUTH_TOKEN_URL = 'https://login.microsoftonline.com/common/oauth2/v2.0/token'
const GRAPH_BASE = 'https://graph.microsoft.com/v1.0'

const MAX_RETRIES = 3
/** 纯 Node HTTPS/代理连接与响应超时（30s，绕开 undici 默认 10s connectTimeout） */
export const NODE_REQUEST_TIMEOUT_MS = 30_000
const DEFAULT_RETRY_DELAYS_MS = [300, 800, 1600] as const
const MAX_REDIRECTS = 5

/* ============================================================================
 * 类型定义
 * ============================================================================ */

export interface OneDriveAccount {
  displayName?: string
  email?: string
}

export interface OneDriveAuthConfig {
  clientId: string
  remoteRoot: string
  proxyUrl?: string
  autoSync: boolean
  accessToken?: string
  refreshToken?: string
  expiresAt?: number
  account?: OneDriveAccount
  updatedAt?: string
}

/** 对外公开的云同步配置状态（严禁包含 accessToken / refreshToken） */
export interface OneDrivePublicStatus {
  clientId: string
  remoteRoot: string
  proxyUrl: string
  autoSync: boolean
  connected: boolean
  account: OneDriveAccount | null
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

export interface ProjectOverviewItem {
  projectName: string
  displayName: string
  projectDir: string | null
  status: SyncStatus
  localVersion: number | null
  remoteVersion: number | null
  baseVersion: number | null
  lastSyncAt: string | null
  remoteUpdatedAt: string | null
  remoteDeviceName: string | null
  pendingRemoteRenameFrom?: string
}

export interface AssetsOverview {
  status: SyncStatus
  localFileCount: number
  remoteFileCount: number
  localVersion: number | null
  remoteVersion: number | null
  lastSyncAt: string | null
  remoteUpdatedAt: string | null
  remoteDeviceName: string | null
}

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

export interface CloudOverviewResult {
  remoteRoot: string
  projects: ProjectOverviewItem[]
  assets: AssetsOverview
}

export interface SyncConflictResult {
  ok: false
  conflict: true
  reason: 'remote_newer' | 'local_newer'
  localVersion: number
  remoteVersion: number
  baseVersion: number
}

export interface PushProjectSuccess {
  ok: true
  projectDir: string
  projectName: string
  uploaded: number
  deleted: number
  skipped: number
  uploadedFiles: string[]
  deletedFiles: string[]
  boardVersion: number
  updatedAt: string
}

export type PushProjectResult = PushProjectSuccess | SyncConflictResult

export interface PullProjectSuccess {
  ok: true
  projectDir: string
  projectName: string
  downloaded: number
  deleted: number
  skipped: number
  downloadedFiles: string[]
  deletedFiles: string[]
  boardVersion: number
}

export type PullProjectResult = PullProjectSuccess | SyncConflictResult

export interface PushAssetsSuccess {
  ok: true
  uploaded: number
  deleted: number
  skipped: number
  uploadedFiles: string[]
  deletedFiles: string[]
  boardVersion: number
  updatedAt: string
}

export type PushAssetsResult = PushAssetsSuccess | SyncConflictResult

export interface PullAssetsSuccess {
  ok: true
  downloaded: number
  deleted: number
  skipped: number
  downloadedFiles: string[]
  deletedFiles: string[]
  boardVersion: number
}

export type PullAssetsResult = PullAssetsSuccess | SyncConflictResult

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

function assertNotAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new CloudSyncError('已取消本次同步', 'SYNC_ABORTED', 499)
  }
}

function isAbortLikeError(err: unknown): boolean {
  if (err instanceof CloudSyncError && err.code === 'SYNC_ABORTED') return true
  if (err instanceof Error && err.name === 'AbortError') return true
  return false
}

function emitProgress(onProgress: ((p: SyncProgressEvent) => void) | undefined, ev: SyncProgressEvent): void {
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
    if (!isRedirect || hop === MAX_REDIRECTS) {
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

function sha256OfBuffer(buf: Buffer | Uint8Array): string {
  return createHash('sha256').update(buf).digest('hex')
}

function hashManifestFiles(files: Record<string, SyncFileEntry>): string {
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

function defaultDeviceName(): string {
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

function validateSafeScopeRelPath(relPosix: string): string[] | null {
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

function validateProjectName(name: string): string {
  const trimmed = String(name ?? '').trim()
  if (trimmed === '' || trimmed === '.' || trimmed === '..' || trimmed.includes('..') || /[\\/]/.test(trimmed) || /[\u0000-\u001f]/.test(trimmed)) {
    throw new CloudSyncError('项目名称非法：' + name, 'INVALID_PROJECT_NAME', 400)
  }
  return trimmed
}

async function runWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
  signal?: AbortSignal,
): Promise<R[]> {
  assertNotAborted(signal)
  if (items.length === 0) return []
  const limit = Math.max(1, Math.min(concurrency, items.length))
  const results = new Array<R>(items.length)
  let nextIdx = 0
  const runners = Array.from({ length: limit }, async () => {
    while (nextIdx < items.length) {
      assertNotAborted(signal)
      const idx = nextIdx
      nextIdx += 1
      results[idx] = await worker(items[idx], idx)
    }
  })
  await Promise.all(runners)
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

function writeAuthFile(stateDir: string, cfg: OneDriveAuthConfig): void {
  mkdirSync(stateDir, { recursive: true })
  const file = authFilePath(stateDir)
  const proxyUrl = normalizeProxyUrl(cfg.proxyUrl)
  const payload: OneDriveAuthConfig = {
    clientId: cfg.clientId,
    remoteRoot: normalizeRemoteRoot(cfg.remoteRoot),
    ...(proxyUrl !== '' ? { proxyUrl } : {}),
    autoSync: cfg.autoSync !== false,
    ...(cfg.accessToken ? { accessToken: cfg.accessToken } : {}),
    ...(cfg.refreshToken ? { refreshToken: cfg.refreshToken } : {}),
    ...(typeof cfg.expiresAt === 'number' && Number.isFinite(cfg.expiresAt) ? { expiresAt: cfg.expiresAt } : {}),
    ...(cfg.account != null ? { account: cfg.account } : {}),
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
    return {
      clientId,
      remoteRoot,
      ...(proxyUrl !== '' ? { proxyUrl } : {}),
      autoSync,
      ...(typeof raw.accessToken === 'string' && raw.accessToken !== '' ? { accessToken: raw.accessToken } : {}),
      ...(typeof raw.refreshToken === 'string' && raw.refreshToken !== '' ? { refreshToken: raw.refreshToken } : {}),
      ...(typeof raw.expiresAt === 'number' && Number.isFinite(raw.expiresAt) ? { expiresAt: raw.expiresAt } : {}),
      ...(account != null ? { account } : {}),
      ...(typeof raw.updatedAt === 'string' ? { updatedAt: raw.updatedAt } : {}),
    }
  } catch {
    return { clientId: '', remoteRoot: DEFAULT_REMOTE_ROOT, autoSync: true }
  }
}

function toPublicStatus(cfg: OneDriveAuthConfig): OneDrivePublicStatus {
  const hasToken = Boolean(cfg.refreshToken)
    || Boolean(cfg.accessToken && (cfg.expiresAt == null || cfg.expiresAt > Date.now()))
  return {
    clientId: cfg.clientId,
    remoteRoot: cfg.remoteRoot,
    proxyUrl: cfg.proxyUrl ?? '',
    autoSync: cfg.autoSync !== false,
    connected: hasToken,
    account: cfg.account ?? null,
    updatedAt: cfg.updatedAt ?? null,
  }
}

/** 读取公开配置与连接状态（严禁暴露 accessToken / refreshToken） */
export function getCloudStatus(stateDir: string): OneDrivePublicStatus {
  return toPublicStatus(readAuthConfig(stateDir))
}

/** 保存 clientId、remoteRoot、可选 proxyUrl 与 autoSync（clientId 变更时自动清理旧 Token） */
export function saveCloudConfig(
  stateDir: string,
  input: { clientId?: string; remoteRoot?: string; proxyUrl?: string; autoSync?: boolean },
): OneDrivePublicStatus {
  const prev = readAuthConfig(stateDir)
  const nextClientId = input.clientId !== undefined ? String(input.clientId).trim() : prev.clientId
  const nextRemoteRoot = input.remoteRoot !== undefined
    ? normalizeRemoteRoot(input.remoteRoot)
    : prev.remoteRoot
  const nextProxyUrl = input.proxyUrl !== undefined
    ? normalizeProxyUrl(input.proxyUrl)
    : (prev.proxyUrl ?? '')
  const nextAutoSync = typeof input.autoSync === 'boolean' ? input.autoSync : prev.autoSync
  const clientChanged = prev.clientId !== '' && nextClientId !== prev.clientId
  const next: OneDriveAuthConfig = {
    clientId: nextClientId,
    remoteRoot: nextRemoteRoot,
    ...(nextProxyUrl !== '' ? { proxyUrl: nextProxyUrl } : {}),
    autoSync: nextAutoSync,
    ...(!clientChanged && prev.accessToken ? { accessToken: prev.accessToken } : {}),
    ...(!clientChanged && prev.refreshToken ? { refreshToken: prev.refreshToken } : {}),
    ...(!clientChanged && prev.expiresAt != null ? { expiresAt: prev.expiresAt } : {}),
    ...(!clientChanged && prev.account != null ? { account: prev.account } : {}),
    updatedAt: new Date().toISOString(),
  }
  writeAuthFile(stateDir, next)
  return toPublicStatus(next)
}

/** 断开 OneDrive 连接：清除 Token 与账号信息，保留 clientId、remoteRoot、proxyUrl 与 autoSync 以便重新登录 */
export function disconnectOneDrive(stateDir: string): OneDrivePublicStatus {
  const prev = readAuthConfig(stateDir)
  const next: OneDriveAuthConfig = {
    clientId: prev.clientId,
    remoteRoot: prev.remoteRoot,
    ...(prev.proxyUrl ? { proxyUrl: prev.proxyUrl } : {}),
    autoSync: prev.autoSync,
    updatedAt: new Date().toISOString(),
  }
  writeAuthFile(stateDir, next)
  return toPublicStatus(next)
}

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
    clientId,
    remoteRoot,
    ...(proxyUrl !== '' ? { proxyUrl } : {}),
    autoSync: prev.autoSync,
    accessToken,
    ...(refreshToken ? { refreshToken } : {}),
    expiresAt,
    account,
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

async function formatGraphError(res: Response, action: string): Promise<CloudSyncError> {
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

const PROJECT_SKIP_DIR_NAMES = new Set([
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
      if (PROJECT_SKIP_DIR_NAMES.has(seg) || PROJECT_SKIP_REL_DIRS.has(prefix)) return true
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
    if (ASSETS_SKIP_NAMES.has(seg)) return true
    const isSegFile = !isDir && i === parts.length - 1
    if (isSegFile && (seg.includes('.tmp.') || seg.includes('.bak'))) return true
  }
  return false
}

function collectProjectFiles(projectDir: string): Record<string, SyncFileEntry> {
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
        const buf = readFileSync(full)
        out[relPosix] = { size: buf.length, sha256: sha256OfBuffer(buf) }
      }
    }
  }
  walk(projectDir, '')
  return out
}

function collectAssetFiles(dataRoot: string): Record<string, SyncFileEntry> {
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
        const buf = readFileSync(full)
        out[relPosix] = { size: buf.length, sha256: sha256OfBuffer(buf) }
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

function readBoardJsonOf(projectDir: string): { path: string; board: Board } | null {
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

function readBoardVersionOf(projectDir: string): { version: number; displayName: string; hasBoard: boolean } {
  const hit = readBoardJsonOf(projectDir)
  if (hit == null) return { version: 0, displayName: basename(resolve(projectDir)), hasBoard: false }
  const ver = typeof hit.board.version === 'number' && Number.isFinite(hit.board.version) ? hit.board.version : 0
  const displayName = typeof hit.board.plan?.name === 'string' && hit.board.plan.name.trim() !== ''
    ? hit.board.plan.name.trim()
    : basename(resolve(projectDir))
  return { version: ver, displayName, hasBoard: true }
}

function readLocalSyncStateFile(file: string): LocalSyncState | null {
  if (!existsSync(file)) return null
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) as unknown
    if (!isPlainObject(raw)) return null
    return {
      schema: LOCAL_SYNC_STATE_SCHEMA,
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

function writeLocalSyncStateFile(file: string, state: LocalSyncState): void {
  mkdirSync(dirname(file), { recursive: true })
  writeFileAtomic(file, JSON.stringify(state, null, 2) + '\n', 'utf8')
}

function projectSyncStatePath(projectDir: string): string {
  return join(projectDir, '.plan-board', 'sync-state.json')
}

function assetsSyncStatePath(stateDir: string): string {
  return join(stateDir, ASSETS_SYNC_STATE_FILE)
}

async function fetchRemoteManifest(
  token: string,
  scopeRemotePath: string,
  fetchFn?: FetchFn,
  proxyUrl?: string,
  signal?: AbortSignal,
): Promise<SyncManifest | null> {
  const buf = await downloadFile(token, `${scopeRemotePath}/${SYNC_MANIFEST_NAME}`, fetchFn, proxyUrl, undefined, signal)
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

/* ============================================================================
 * 状态总览 / 增量推送 / 增量拉取
 * ============================================================================ */

function computeProjectSyncStatus(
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
 * 极轻量单项目云端状态检查：仅发起 1 次 GET 读取远端 `<remoteRoot>/projects/<项目名>/.sync-manifest.json`，
 * 不扫描其他项目与资产库，对比本地 board.version 与 sync-state.json 的 baseBoardVersion。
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
  const localState = localDirExists ? readLocalSyncStateFile(projectSyncStatePath(dir)) : null

  const rawName = (projectNameOverride ?? '').trim() || basename(dir)
  const projectName = validateProjectName(safeNamePart(rawName) || rawName)

  const token = await ensureValidAccessToken(stateDir, fetchFn)
  const cfg = readAuthConfig(stateDir)
  const scopeRemotePath = `${cfg.remoteRoot}/projects/${projectName}`
  const remoteManifest = await fetchRemoteManifest(token, scopeRemotePath, fetchFn, cfg.proxyUrl)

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

/** 汇总本地项目、云端项目与全局资产库的同步状态总览 */
export async function getCloudOverview(opts: {
  stateDir: string
  dataRoot: string
  projectRoot: string
  fetchFn?: FetchFn
}): Promise<CloudOverviewResult> {
  const token = await ensureValidAccessToken(opts.stateDir, opts.fetchFn)
  const cfg = readAuthConfig(opts.stateDir)
  const remoteRoot = cfg.remoteRoot
  const proxyUrl = cfg.proxyUrl

  // 1. 扫描本地 projectRoot 下的项目目录
  const localMap = new Map<string, {
    projectName: string
    displayName: string
    projectDir: string
    version: number
    syncState: LocalSyncState | null
  }>()
  if (opts.projectRoot !== '' && existsSync(opts.projectRoot)) {
    for (const ent of readdirSync(opts.projectRoot, { withFileTypes: true })) {
      if (!ent.isDirectory()) continue
      if (PROJECT_SKIP_DIR_NAMES.has(ent.name)) continue
      const dir = join(opts.projectRoot, ent.name)
      const info = readBoardVersionOf(dir)
      if (!info.hasBoard) continue
      localMap.set(ent.name, {
        projectName: ent.name,
        displayName: info.displayName,
        projectDir: resolve(dir),
        version: info.version,
        syncState: readLocalSyncStateFile(projectSyncStatePath(dir)),
      })
    }
  }

  // 2. 扫描远端 <remoteRoot>/projects 子目录并并发拉取各项目 manifest
  const remoteProjectsDir = `${remoteRoot}/projects`
  const remoteEntries = await listRemoteFolder(token, remoteProjectsDir, opts.fetchFn, proxyUrl)
  const remoteFolderNames = (remoteEntries ?? []).filter((e) => e.isFolder).map((e) => e.name)
  const remoteMap = new Map<string, SyncManifest>()
  await runWithConcurrency(remoteFolderNames, SYNC_CONCURRENCY, async (name) => {
    const manifest = await fetchRemoteManifest(token, `${remoteProjectsDir}/${name}`, opts.fetchFn, proxyUrl)
    if (manifest != null) remoteMap.set(name, manifest)
  })

  // 3. 合并计算项目状态
  const allNames = [...new Set([...localMap.keys(), ...remoteMap.keys()])].sort((a, b) => a.localeCompare(b, 'zh-CN'))
  const projects: ProjectOverviewItem[] = allNames.map((projectName) => {
    const local = localMap.get(projectName) ?? null
    const remote = remoteMap.get(projectName) ?? null
    const status = computeProjectSyncStatus(
      local != null,
      remote != null,
      local?.version ?? 0,
      remote,
      local?.syncState ?? null,
    )
    return {
      projectName,
      displayName: local?.displayName ?? remote?.displayName ?? projectName,
      projectDir: local?.projectDir ?? null,
      status,
      localVersion: local != null ? local.version : null,
      remoteVersion: remote != null ? remote.boardVersion : null,
      baseVersion: local?.syncState?.baseBoardVersion ?? null,
      lastSyncAt: local?.syncState?.lastSyncAt || null,
      remoteUpdatedAt: remote?.updatedAt || null,
      remoteDeviceName: remote?.deviceName || null,
      ...(local?.syncState?.pendingRemoteRenameFrom ? { pendingRemoteRenameFrom: local.syncState.pendingRemoteRenameFrom } : {}),
    }
  })

  // 4. 汇总全局资产库状态
  const localAssetFiles = collectAssetFiles(opts.dataRoot)
  const localAssetCount = Object.keys(localAssetFiles).length
  const localAssetsHash = hashManifestFiles(localAssetFiles)
  const assetsState = readLocalSyncStateFile(assetsSyncStatePath(opts.stateDir))
  const remoteAssetsManifest = await fetchRemoteManifest(token, `${remoteRoot}/assets`, opts.fetchFn, proxyUrl)

  let assetsStatus: SyncStatus
  if (remoteAssetsManifest == null) {
    assetsStatus = localAssetCount > 0 ? 'local_only' : 'synced'
  } else if (assetsState == null) {
    if (localAssetCount === 0) assetsStatus = 'remote_only'
    else if (localAssetsHash === hashManifestFiles(remoteAssetsManifest.files)) assetsStatus = 'synced'
    else assetsStatus = 'conflict'
  } else {
    const localChanged = assetsState.filesHash != null && localAssetsHash !== assetsState.filesHash
    const remoteChanged = remoteAssetsManifest.boardVersion > assetsState.baseBoardVersion
      || (remoteAssetsManifest.updatedAt !== '' && remoteAssetsManifest.updatedAt !== assetsState.remoteUpdatedAt)
    if (localChanged && remoteChanged) assetsStatus = 'conflict'
    else if (localChanged) assetsStatus = 'local_ahead'
    else if (remoteChanged) assetsStatus = 'remote_ahead'
    else assetsStatus = 'synced'
  }

  return {
    remoteRoot,
    projects,
    assets: {
      status: assetsStatus,
      localFileCount: localAssetCount,
      remoteFileCount: remoteAssetsManifest != null ? Object.keys(remoteAssetsManifest.files).length : 0,
      localVersion: assetsState?.baseBoardVersion ?? null,
      remoteVersion: remoteAssetsManifest?.boardVersion ?? null,
      lastSyncAt: assetsState?.lastSyncAt || null,
      remoteUpdatedAt: remoteAssetsManifest?.updatedAt || null,
      remoteDeviceName: remoteAssetsManifest?.deviceName || null,
    },
  }
}

interface HybridPushPlanResult {
  manifestFiles: Record<string, SyncFileEntry>
  bundleSha256?: string
  bundleSize: number
  bundleFileCount: number
  uploadedFiles: string[]
  deletedFiles: string[]
  skipped: number
}

async function executeHybridPush(opts: {
  token: string
  scopeRemotePath: string
  baseDir: string
  localFiles: Record<string, SyncFileEntry>
  remoteManifest: SyncManifest | null
  fetchFn?: FetchFn
  proxyUrl?: string
  onProgress?: (p: SyncProgressEvent) => void
  signal?: AbortSignal
}): Promise<HybridPushPlanResult> {
  const { token, scopeRemotePath, baseDir, localFiles, remoteManifest, fetchFn, proxyUrl, onProgress, signal } = opts
  assertNotAborted(signal)

  const remoteFiles = remoteManifest?.files ?? {}
  const isRemoteHybrid = remoteManifest?.mode === 'hybrid-zip'

  // 1. 按 256 KiB 阈值拆分小文件（bundle）与大文件（blob），并统计真实业务文件变更数
  const smallFiles: Record<string, SyncFileEntry> = {}
  const largeFiles: Record<string, SyncFileEntry> = {}
  const manifestFiles: Record<string, SyncFileEntry> = {}
  const uploadedFiles: string[] = []
  let skipped = 0

  for (const [rel, entry] of Object.entries(localFiles)) {
    const storage: SyncFileStorage = entry.size < SMALL_FILE_THRESHOLD ? 'bundle' : 'blob'
    const tagged: SyncFileEntry = { size: entry.size, sha256: entry.sha256, storage }
    manifestFiles[rel] = tagged
    if (storage === 'bundle') smallFiles[rel] = tagged
    else largeFiles[rel] = tagged

    const remoteEntry = remoteFiles[rel]
    if (remoteEntry != null && remoteEntry.sha256 === entry.sha256) {
      skipped += 1
    } else {
      uploadedFiles.push(rel)
    }
  }
  uploadedFiles.sort()

  const deletedFiles = Object.keys(remoteFiles)
    .filter((rel) => !Object.prototype.hasOwnProperty.call(localFiles, rel))
    .sort()

  // 2. 对比 smallFiles 与远端 storage === 'bundle' 集合，决定是否需要打包并上传 small-bundle.zip
  const smallKeys = Object.keys(smallFiles).sort()
  const remoteBundleMap: Record<string, SyncFileEntry> = {}
  const remoteBlobMap: Record<string, SyncFileEntry> = {}
  if (isRemoteHybrid) {
    for (const [rel, entry] of Object.entries(remoteFiles)) {
      if (entry.storage === 'bundle') remoteBundleMap[rel] = entry
      else if (entry.storage === 'blob') remoteBlobMap[rel] = entry
    }
  }
  const remoteBundleKeys = Object.keys(remoteBundleMap)

  let needsBundleUpload = false
  let needDeleteOldBundle = false
  let bundleBuf: Buffer | null = null
  let bundleSha256: string | undefined
  let bundleSize = 0

  if (smallKeys.length === 0) {
    needDeleteOldBundle = isRemoteHybrid && ((remoteManifest?.bundleFileCount ?? 0) > 0 || Boolean(remoteManifest?.bundleSha256))
  } else {
    const smallChanged = !isRemoteHybrid
      || !remoteManifest?.bundleSha256
      || remoteBundleKeys.length !== smallKeys.length
      || smallKeys.some((rel) => remoteBundleMap[rel]?.sha256 !== smallFiles[rel].sha256)

    if (smallChanged) {
      needsBundleUpload = true
      emitProgress(onProgress, {
        phase: 'packing',
        done: 0,
        total: smallKeys.length,
        detail: `正在打包 ${smallKeys.length} 个小文件…`,
      })
      const zipEntries: Array<{ name: string; data: Buffer }> = []
      for (let i = 0; i < smallKeys.length; i += 1) {
        assertNotAborted(signal)
        const rel = smallKeys[i]
        const full = join(baseDir, ...rel.split('/'))
        zipEntries.push({ name: rel, data: readFileSync(full) })
      }
      assertNotAborted(signal)
      bundleBuf = buildZip(zipEntries)
      bundleSha256 = sha256OfBuffer(bundleBuf)
      bundleSize = bundleBuf.length
      emitProgress(onProgress, {
        phase: 'packing',
        done: smallKeys.length,
        total: smallKeys.length,
        detail: `已打包 ${smallKeys.length} 个小文件`,
      })
    } else {
      bundleSha256 = remoteManifest?.bundleSha256
      bundleSize = remoteManifest?.bundleSize ?? 0
    }
  }

  // 3. 对比 largeFiles 与远端 storage === 'blob' 集合
  const largeKeys = Object.keys(largeFiles).sort()
  const largeToUpload = largeKeys.filter((rel) => remoteBlobMap[rel]?.sha256 !== largeFiles[rel].sha256)
  const largeToDelete = Object.keys(remoteBlobMap)
    .filter((rel) => !Object.prototype.hasOwnProperty.call(largeFiles, rel))
    .sort()

  // 4. 执行传输：先传小文件合包（单次请求），再并发传大文件并清理远端移除的大文件
  const totalTasks = (needsBundleUpload ? 1 : 0)
    + largeToUpload.length
    + largeToDelete.length
    + (needDeleteOldBundle ? 1 : 0)
  const bytesTotal = (needsBundleUpload && bundleBuf != null ? bundleBuf.length : 0)
    + largeToUpload.reduce((sum, rel) => sum + largeFiles[rel].size, 0)
  let doneTasks = 0
  let bytesDone = 0

  if (totalTasks > 0) {
    emitProgress(onProgress, {
      phase: 'transferring',
      done: 0,
      total: totalTasks,
      detail: needsBundleUpload ? SMALL_BUNDLE_NAME : (largeToUpload[0] ?? largeToDelete[0] ?? ''),
      bytesDone: 0,
      bytesTotal,
    })
  }

  if (needsBundleUpload && bundleBuf != null) {
    assertNotAborted(signal)
    await uploadFile(token, `${scopeRemotePath}/${SMALL_BUNDLE_NAME}`, bundleBuf, fetchFn, proxyUrl, undefined, signal)
    doneTasks += 1
    bytesDone += bundleBuf.length
    emitProgress(onProgress, {
      phase: 'transferring',
      done: doneTasks,
      total: totalTasks,
      detail: SMALL_BUNDLE_NAME,
      bytesDone,
      bytesTotal,
    })
  }

  await runWithConcurrency(largeToUpload, SYNC_UPLOAD_CONCURRENCY, async (rel) => {
    assertNotAborted(signal)
    const full = join(baseDir, ...rel.split('/'))
    const buf = readFileSync(full)
    await uploadFile(token, `${scopeRemotePath}/files/${rel}`, buf, fetchFn, proxyUrl, undefined, signal)
    doneTasks += 1
    bytesDone += buf.length
    emitProgress(onProgress, {
      phase: 'transferring',
      done: doneTasks,
      total: totalTasks,
      detail: rel,
      bytesDone,
      bytesTotal,
    })
  }, signal)

  await runWithConcurrency(largeToDelete, SYNC_UPLOAD_CONCURRENCY, async (rel) => {
    assertNotAborted(signal)
    await deleteRemoteFile(token, `${scopeRemotePath}/files/${rel}`, fetchFn, proxyUrl, undefined, signal)
    doneTasks += 1
    emitProgress(onProgress, {
      phase: 'transferring',
      done: doneTasks,
      total: totalTasks,
      detail: `清理 ${rel}`,
      bytesDone,
      bytesTotal,
    })
  }, signal)

  if (needDeleteOldBundle) {
    assertNotAborted(signal)
    await deleteRemoteFile(token, `${scopeRemotePath}/${SMALL_BUNDLE_NAME}`, fetchFn, proxyUrl, undefined, signal)
    doneTasks += 1
    emitProgress(onProgress, {
      phase: 'transferring',
      done: doneTasks,
      total: totalTasks,
      detail: `清理 ${SMALL_BUNDLE_NAME}`,
      bytesDone,
      bytesTotal,
    })
  }

  return {
    manifestFiles,
    ...(bundleSha256 ? { bundleSha256 } : {}),
    bundleSize,
    bundleFileCount: smallKeys.length,
    uploadedFiles,
    deletedFiles,
    skipped,
  }
}

interface HybridPullResult {
  downloadedFiles: string[]
  deletedFiles: string[]
  skipped: number
}

async function executeHybridPull(opts: {
  token: string
  scopeRemotePath: string
  baseDir: string
  localFiles: Record<string, SyncFileEntry>
  remoteManifest: SyncManifest
  shouldSkipFile: (relPosix: string, isDir: boolean) => boolean
  missingLabel: string
  fetchFn?: FetchFn
  proxyUrl?: string
  onProgress?: (p: SyncProgressEvent) => void
  signal?: AbortSignal
}): Promise<HybridPullResult> {
  const {
    token,
    scopeRemotePath,
    baseDir,
    localFiles,
    remoteManifest,
    shouldSkipFile,
    missingLabel,
    fetchFn,
    proxyUrl,
    onProgress,
    signal,
  } = opts
  assertNotAborted(signal)

  // 过滤远端清单中的安全且可同步条目（绝不覆盖 workbench.json / workspace.json / sync-state.json 等）
  const validRemoteFiles: Record<string, SyncFileEntry> = {}
  const toDownload: string[] = []
  let skipped = 0

  for (const [rawRel, entry] of Object.entries(remoteManifest.files)) {
    const parts = validateSafeScopeRelPath(rawRel)
    if (parts == null) continue
    const rel = parts.join('/')
    if (shouldSkipFile(rel, false)) continue
    const destAbs = resolve(baseDir, ...parts)
    if (!isInsideDir(baseDir, destAbs)) continue
    validRemoteFiles[rel] = entry
    const localEntry = localFiles[rel]
    if (localEntry != null && localEntry.sha256 === entry.sha256) {
      skipped += 1
    } else {
      toDownload.push(rel)
    }
  }
  toDownload.sort()

  const toDelete = Object.keys(localFiles)
    .filter((rel) => !Object.prototype.hasOwnProperty.call(validRemoteFiles, rel))
    .sort()

  if (remoteManifest.mode === 'hybrid-zip') {
    const bundleToApply = toDownload.filter((rel) => validRemoteFiles[rel].storage === 'bundle')
    const blobsToDownload = toDownload.filter((rel) => validRemoteFiles[rel].storage !== 'bundle')
    const needsBundleDownload = bundleToApply.length > 0

    const totalTasks = (needsBundleDownload ? 1 : 0) + blobsToDownload.length
    const bytesTotal = (needsBundleDownload ? (remoteManifest.bundleSize ?? 0) : 0)
      + blobsToDownload.reduce((sum, rel) => sum + validRemoteFiles[rel].size, 0)
    let doneTasks = 0
    let bytesDone = 0

    if (totalTasks > 0) {
      emitProgress(onProgress, {
        phase: 'transferring',
        done: 0,
        total: totalTasks,
        detail: needsBundleDownload ? SMALL_BUNDLE_NAME : (blobsToDownload[0] ?? ''),
        bytesDone: 0,
        bytesTotal,
      })
    }

    let bundleBuf: Buffer | null = null
    if (needsBundleDownload) {
      assertNotAborted(signal)
      bundleBuf = await downloadFile(token, `${scopeRemotePath}/${SMALL_BUNDLE_NAME}`, fetchFn, proxyUrl, undefined, signal)
      if (bundleBuf == null) {
        throw new CloudSyncError(`云端缺少小文件合包：${SMALL_BUNDLE_NAME}`, 'REMOTE_FILE_MISSING', 502)
      }
      doneTasks += 1
      bytesDone += bundleBuf.length
      emitProgress(onProgress, {
        phase: 'transferring',
        done: doneTasks,
        total: totalTasks,
        detail: SMALL_BUNDLE_NAME,
        bytesDone,
        bytesTotal: Math.max(bytesTotal, bytesDone),
      })
    }

    await runWithConcurrency(blobsToDownload, SYNC_DOWNLOAD_CONCURRENCY, async (rel) => {
      assertNotAborted(signal)
      const parts = rel.split('/')
      const destAbs = resolve(baseDir, ...parts)
      if (!isInsideDir(baseDir, destAbs)) {
        throw new CloudSyncError('拒绝写入越界路径：' + rel, 'PATH_TRAVERSAL', 400)
      }
      const remoteObjPath = validRemoteFiles[rel].storage === 'blob'
        ? `${scopeRemotePath}/files/${rel}`
        : `${scopeRemotePath}/${rel}`
      const buf = await downloadFile(token, remoteObjPath, fetchFn, proxyUrl, undefined, signal)
      if (buf == null) {
        throw new CloudSyncError(`${missingLabel}：${rel}`, 'REMOTE_FILE_MISSING', 502)
      }
      mkdirSync(dirname(destAbs), { recursive: true })
      writeFileAtomic(destAbs, buf)
      doneTasks += 1
      bytesDone += buf.length
      emitProgress(onProgress, {
        phase: 'transferring',
        done: doneTasks,
        total: totalTasks,
        detail: rel,
        bytesDone,
        bytesTotal: Math.max(bytesTotal, bytesDone),
      })
    }, signal)

    if (needsBundleDownload && bundleBuf != null) {
      assertNotAborted(signal)
      emitProgress(onProgress, {
        phase: 'extracting',
        done: 0,
        total: bundleToApply.length,
        detail: `正在解包 ${bundleToApply.length} 个小文件…`,
      })
      const zipMap = parseZip(bundleBuf)
      for (let i = 0; i < bundleToApply.length; i += 1) {
        assertNotAborted(signal)
        const rel = bundleToApply[i]
        const parts = validateSafeScopeRelPath(rel)
        if (parts == null || shouldSkipFile(rel, false)) continue
        const destAbs = resolve(baseDir, ...parts)
        if (!isInsideDir(baseDir, destAbs)) {
          throw new CloudSyncError('拒绝写入越界路径：' + rel, 'PATH_TRAVERSAL', 400)
        }
        const buf = zipMap.get(rel)
        if (buf == null) {
          throw new CloudSyncError(`小文件合包缺少清单声明的文件：${rel}`, 'REMOTE_FILE_MISSING', 502)
        }
        mkdirSync(dirname(destAbs), { recursive: true })
        writeFileAtomic(destAbs, buf)
        if ((i + 1) % 25 === 0 || i + 1 === bundleToApply.length) {
          emitProgress(onProgress, {
            phase: 'extracting',
            done: i + 1,
            total: bundleToApply.length,
            detail: rel,
          })
        }
      }
    }
  } else {
    // 兼容旧版逐文件远端 manifest
    const totalTasks = toDownload.length
    const bytesTotal = toDownload.reduce((sum, rel) => sum + validRemoteFiles[rel].size, 0)
    let doneTasks = 0
    let bytesDone = 0
    if (totalTasks > 0) {
      emitProgress(onProgress, {
        phase: 'transferring',
        done: 0,
        total: totalTasks,
        detail: toDownload[0] ?? '',
        bytesDone: 0,
        bytesTotal,
      })
    }
    await runWithConcurrency(toDownload, SYNC_DOWNLOAD_CONCURRENCY, async (rel) => {
      assertNotAborted(signal)
      const parts = rel.split('/')
      const destAbs = resolve(baseDir, ...parts)
      if (!isInsideDir(baseDir, destAbs)) {
        throw new CloudSyncError('拒绝写入越界路径：' + rel, 'PATH_TRAVERSAL', 400)
      }
      const buf = await downloadFile(token, `${scopeRemotePath}/${rel}`, fetchFn, proxyUrl, undefined, signal)
      if (buf == null) {
        throw new CloudSyncError(`${missingLabel}：${rel}`, 'REMOTE_FILE_MISSING', 502)
      }
      mkdirSync(dirname(destAbs), { recursive: true })
      writeFileAtomic(destAbs, buf)
      doneTasks += 1
      bytesDone += buf.length
      emitProgress(onProgress, {
        phase: 'transferring',
        done: doneTasks,
        total: totalTasks,
        detail: rel,
        bytesDone,
        bytesTotal: Math.max(bytesTotal, bytesDone),
      })
    }, signal)
  }

  for (const rel of toDelete) {
    assertNotAborted(signal)
    if (shouldSkipFile(rel, false)) continue
    const abs = resolve(baseDir, ...rel.split('/'))
    if (!isInsideDir(baseDir, abs)) continue
    try { rmSync(abs, { force: true }) } catch { /* ignore */ }
  }

  return {
    downloadedFiles: toDownload,
    deletedFiles: toDelete,
    skipped,
  }
}

/**
 * 轻量同步重命名 OneDrive 云盘上的单个项目目录（单次 Graph `PATCH`，零文件重传）：
 *  - 未连接 OneDrive：静默跳过；
 *  - 新旧安全名一致：静默跳过；
 *  - 200 OK：清除本地 `sync-state.json` 中的 `pendingRemoteRenameFrom`（如有）；
 *  - 404 Not Found：云盘尚无旧目录（`local_only`），清除残留 `pendingRemoteRenameFrom` 并静默跳过；
 *  - 409 Conflict：云盘已存在同名目标目录，返回冲突告警（绝不覆盖）；
 *  - 网络/服务异常：若传入 `projectDir` 且本地已有 `sync-state.json`，写入 `pendingRemoteRenameFrom` 待下次推送自动补救。
 */
export async function renameRemoteProject(opts: {
  stateDir: string
  oldProjectName: string
  newProjectName: string
  projectDir?: string
  fetchFn?: FetchFn
  signal?: AbortSignal
}): Promise<{
  ok: boolean
  renamed?: boolean
  skipped?: boolean
  reason?: 'not_connected' | 'same_name' | 'remote_not_found'
  conflict?: boolean
  error?: string
}> {
  if (getCloudStatus(opts.stateDir).connected !== true) {
    return { ok: true, skipped: true, reason: 'not_connected' }
  }

  let oldSafe: string
  let newSafe: string
  try {
    const oldRaw = String(opts.oldProjectName ?? '').trim()
    const newRaw = String(opts.newProjectName ?? '').trim()
    oldSafe = validateProjectName(safeNamePart(oldRaw) || oldRaw)
    newSafe = validateProjectName(safeNamePart(newRaw) || newRaw)
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }

  if (oldSafe === newSafe) {
    return { ok: true, skipped: true, reason: 'same_name' }
  }

  const clearPendingFlag = (): void => {
    if (opts.projectDir == null || opts.projectDir.trim() === '') return
    try {
      const syncFile = projectSyncStatePath(resolve(opts.projectDir))
      const existing = readLocalSyncStateFile(syncFile)
      if (existing != null && existing.pendingRemoteRenameFrom != null) {
        const { pendingRemoteRenameFrom: _drop, ...rest } = existing
        writeLocalSyncStateFile(syncFile, rest)
      }
    } catch { /* 清理离线标记失败不阻断 */ }
  }

  const markPendingFlag = (): void => {
    if (opts.projectDir == null || opts.projectDir.trim() === '') return
    try {
      const syncFile = projectSyncStatePath(resolve(opts.projectDir))
      const existing = readLocalSyncStateFile(syncFile)
      if (existing == null) return
      const originOld = existing.pendingRemoteRenameFrom || oldSafe
      if (originOld === newSafe) {
        const { pendingRemoteRenameFrom: _drop, ...rest } = existing
        writeLocalSyncStateFile(syncFile, rest)
      } else {
        writeLocalSyncStateFile(syncFile, { ...existing, pendingRemoteRenameFrom: originOld })
      }
    } catch { /* 写离线标记失败不阻断 */ }
  }

  try {
    assertNotAborted(opts.signal)
    const token = await ensureValidAccessToken(
      opts.stateDir,
      opts.fetchFn,
      opts.fetchFn != null ? 0 : undefined,
      opts.signal,
    )
    const cfg = readAuthConfig(opts.stateDir)
    const oldRemotePath = `${cfg.remoteRoot}/projects/${oldSafe}`
    const encodedOldRemotePath = encodeGraphPath(oldRemotePath)
    const url = `${GRAPH_BASE}/me/drive/root:/${encodedOldRemotePath}`
    const res = await requestWithRetry(
      url,
      {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ name: newSafe }),
      },
      opts.fetchFn,
      opts.fetchFn != null ? 0 : undefined,
      cfg.proxyUrl,
      opts.signal,
    )
    if (res.status === 200 || res.ok) {
      clearPendingFlag()
      return { ok: true, renamed: true }
    }
    if (res.status === 404) {
      clearPendingFlag()
      return { ok: true, skipped: true, reason: 'remote_not_found' }
    }
    if (res.status === 409) {
      return { ok: false, conflict: true, error: '云盘中已存在同名目录，请前往云同步检查' }
    }
    const err = await formatGraphError(res, '云盘目录重命名')
    markPendingFlag()
    return { ok: false, error: err.message }
  } catch (e) {
    markPendingFlag()
    const msg = e instanceof CloudSyncError
      ? e.message
      : (e instanceof Error ? formatNetworkError(e) : String(e))
    return { ok: false, error: msg }
  }
}

/** 推送项目前补齐存量本机历史日志到 `.plan-board/im-history/`（失败静默跳过，绝不阻塞同步） */
function backfillProjectImHistorySnapshots(projectDir: string, dshHome?: string): void {
  try {
    const home = (dshHome ?? '').trim() || (process.env.DSH_HOME ?? join(homedir(), '.dsh'))
    const historyDir = projectImHistoryDir(projectDir)
    const candidates: Array<{ threadId: string; sessionId: string }> = []

    for (const t of readIdeaThreads(projectDir)) {
      if (t.sessionId !== '') candidates.push({ threadId: t.id, sessionId: t.sessionId })
    }

    const boardPath = join(projectDir, '.plan-board', 'plan.board.json')
    if (existsSync(boardPath)) {
      try {
        const board = JSON.parse(readFileSync(boardPath, 'utf8')) as Partial<Board> | null
        const nodes = Array.isArray(board?.nodes) ? board.nodes : []
        for (const n of nodes) {
          if (n == null || typeof n !== 'object') continue
          const nid = typeof n.id === 'string' ? n.id.trim() : ''
          if (nid === '') continue
          const cid = typeof n.childId === 'string' ? n.childId.trim() : ''
          if (cid !== '') candidates.push({ threadId: 'unit:' + nid, sessionId: cid })
          const rcid = typeof n.review?.childId === 'string' ? n.review.childId.trim() : ''
          if (rcid !== '') candidates.push({ threadId: 'review:' + nid, sessionId: rcid })
        }
      } catch { /* 坏板子静默跳过 */ }
    }

    for (const c of candidates) {
      try {
        const evs = readSessionLog(home, c.sessionId)
        if (evs.length === 0) continue
        const extracted = extractChatMessagesFromEvents(evs, { projectDir })
        if (extracted.messages.length === 0) continue
        const existing = readImHistorySnapshot(historyDir, c.threadId)
        if (
          existing == null
          || existing.sessionId !== c.sessionId
          || extracted.messages.length > existing.messages.length
        ) {
          writeImHistorySnapshot(historyDir, {
            threadId: c.threadId,
            sessionId: c.sessionId,
            messages: extracted.messages,
            metrics: extracted.metrics,
          })
        }
      } catch { /* 单条补齐失败静默跳过 */ }
    }
  } catch { /* 整体失败静默跳过 */ }
}

/** 推送全局资产库前补齐存量首页会话清单与本机历史日志到 `<dataRoot>/shared/im-home/`（失败静默跳过） */
function backfillHomeImHistorySnapshots(stateDir: string, dataRoot: string, dshHome?: string): void {
  try {
    const sd = String(stateDir ?? '').trim()
    const dr = String(dataRoot ?? '').trim()
    if (sd === '' || dr === '') return
    const threads = readIdeaThreads(HOME_IM_SCOPE, homeImThreadsFile(sd))
    if (threads.length > 0) {
      mirrorHomeThreadsToShared(sd, dr)
    }
    const home = (dshHome ?? '').trim() || (process.env.DSH_HOME ?? join(homedir(), '.dsh'))
    const historyDir = sharedHomeImHistoryDir(dr)
    for (const t of threads) {
      if (t.sessionId === '') continue
      try {
        const evs = readSessionLog(home, t.sessionId)
        if (evs.length === 0) continue
        const extracted = extractChatMessagesFromEvents(evs)
        if (extracted.messages.length === 0) continue
        const existing = readImHistorySnapshot(historyDir, t.id)
        if (
          existing == null
          || existing.sessionId !== t.sessionId
          || extracted.messages.length > existing.messages.length
        ) {
          writeImHistorySnapshot(historyDir, {
            threadId: t.id,
            sessionId: t.sessionId,
            messages: extracted.messages,
            metrics: extracted.metrics,
          })
        }
      } catch { /* 单条补齐失败静默跳过 */ }
    }
  } catch { /* 整体失败静默跳过 */ }
}

/** 增量推送单个项目到 OneDrive（小文件合包 + 大文件独立增量 + 防覆盖版本闸门 + 最后写 manifest） */
export async function pushProject(opts: {
  stateDir: string
  projectDir: string
  projectName?: string
  force?: boolean
  deviceName?: string
  dshHome?: string
  fetchFn?: FetchFn
  onProgress?: (p: SyncProgressEvent) => void
  signal?: AbortSignal
}): Promise<PushProjectResult> {
  assertNotAborted(opts.signal)
  const projectDir = resolve(opts.projectDir)
  if (!existsSync(projectDir) || !statSync(projectDir).isDirectory()) {
    throw new CloudSyncError('找不到本地项目目录：' + projectDir, 'PROJECT_NOT_FOUND', 404)
  }
  const rawName = (opts.projectName ?? '').trim() || basename(projectDir)
  const projectName = validateProjectName(safeNamePart(rawName) || rawName)

  emitProgress(opts.onProgress, { phase: 'scanning', done: 0, total: 1, detail: '正在扫描并比对指纹…' })
  const token = await ensureValidAccessToken(opts.stateDir, opts.fetchFn, undefined, opts.signal)
  const cfg = readAuthConfig(opts.stateDir)
  const remoteRoot = cfg.remoteRoot
  const proxyUrl = cfg.proxyUrl
  const scopeRemotePath = `${remoteRoot}/projects/${projectName}`

  const { version: localVersion, displayName: localDisplayName } = readBoardVersionOf(projectDir)
  let localState = readLocalSyncStateFile(projectSyncStatePath(projectDir))
  const pendingFrom = localState?.pendingRemoteRenameFrom?.trim() ?? ''
  if (pendingFrom !== '' && pendingFrom !== projectName) {
    const renameRes = await renameRemoteProject({
      stateDir: opts.stateDir,
      oldProjectName: pendingFrom,
      newProjectName: projectName,
      projectDir,
      fetchFn: opts.fetchFn,
      signal: opts.signal,
    })
    assertNotAborted(opts.signal)
    if (renameRes.ok) {
      localState = readLocalSyncStateFile(projectSyncStatePath(projectDir))
    }
  }
  const baseVersion = localState?.baseBoardVersion ?? 0
  const remoteManifest = await fetchRemoteManifest(token, scopeRemotePath, opts.fetchFn, proxyUrl, opts.signal)

  if (!opts.force && remoteManifest != null) {
    const remoteUpdatedChanged = localState == null || localState.remoteUpdatedAt !== remoteManifest.updatedAt
    if (remoteManifest.boardVersion > baseVersion && remoteUpdatedChanged) {
      return {
        ok: false,
        conflict: true,
        reason: 'remote_newer',
        localVersion,
        remoteVersion: remoteManifest.boardVersion,
        baseVersion,
      }
    }
  }

  assertNotAborted(opts.signal)
  backfillProjectImHistorySnapshots(projectDir, opts.dshHome)
  const localFiles = collectProjectFiles(projectDir)
  const pushed = await executeHybridPush({
    token,
    scopeRemotePath,
    baseDir: projectDir,
    localFiles,
    remoteManifest,
    fetchFn: opts.fetchFn,
    proxyUrl,
    onProgress: opts.onProgress,
    signal: opts.signal,
  })

  // 最后一步才上传 .sync-manifest.json，确保半截中断或取消不破坏远端一致性
  assertNotAborted(opts.signal)
  emitProgress(opts.onProgress, { phase: 'manifest', done: 0, total: 1, detail: '正在确认同步清单…' })
  const updatedAt = new Date().toISOString()
  const manifest: SyncManifest = {
    schema: SYNC_MANIFEST_SCHEMA,
    mode: 'hybrid-zip',
    ...(localDisplayName !== '' ? { displayName: localDisplayName } : {}),
    boardVersion: localVersion,
    updatedAt,
    deviceName: opts.deviceName?.trim() || defaultDeviceName(),
    ...(pushed.bundleSha256 ? { bundleSha256: pushed.bundleSha256 } : {}),
    bundleSize: pushed.bundleSize,
    bundleFileCount: pushed.bundleFileCount,
    files: pushed.manifestFiles,
  }
  await uploadFile(
    token,
    `${scopeRemotePath}/${SYNC_MANIFEST_NAME}`,
    Buffer.from(JSON.stringify(manifest, null, 2) + '\n', 'utf8'),
    opts.fetchFn,
    proxyUrl,
    undefined,
    opts.signal,
  )

  writeLocalSyncStateFile(projectSyncStatePath(projectDir), {
    schema: LOCAL_SYNC_STATE_SCHEMA,
    baseBoardVersion: localVersion,
    remoteUpdatedAt: updatedAt,
    lastSyncAt: updatedAt,
    remoteRoot,
    filesHash: hashManifestFiles(pushed.manifestFiles),
  })

  emitProgress(opts.onProgress, { phase: 'done', done: 1, total: 1, detail: '同步完成' })
  return {
    ok: true,
    projectDir,
    projectName,
    uploaded: pushed.uploadedFiles.length,
    deleted: pushed.deletedFiles.length,
    skipped: pushed.skipped,
    uploadedFiles: pushed.uploadedFiles,
    deletedFiles: pushed.deletedFiles,
    boardVersion: localVersion,
    updatedAt,
  }
}

/** 增量拉取单个云端项目到 `<projectRoot>/<projectName>`（hybrid-zip 极速解包 + 旧版兼容 + 版本闸门 + 路径穿越校验 + 清理跨机 scenario.dir） */
export async function pullProject(opts: {
  stateDir: string
  projectRoot: string
  projectName: string
  projectDir?: string
  force?: boolean
  fetchFn?: FetchFn
  onProgress?: (p: SyncProgressEvent) => void
  signal?: AbortSignal
}): Promise<PullProjectResult> {
  assertNotAborted(opts.signal)
  const projectName = validateProjectName(opts.projectName)
  const projectRoot = resolve(opts.projectRoot)
  const targetDir = opts.projectDir != null && opts.projectDir.trim() !== ''
    ? resolve(opts.projectDir)
    : resolve(projectRoot, projectName)

  if (opts.projectDir == null && !isInsideDir(projectRoot, targetDir)) {
    throw new CloudSyncError('目标项目目录越界：' + projectName, 'PATH_TRAVERSAL', 400)
  }

  emitProgress(opts.onProgress, { phase: 'scanning', done: 0, total: 1, detail: '正在扫描并比对指纹…' })
  const token = await ensureValidAccessToken(opts.stateDir, opts.fetchFn, undefined, opts.signal)
  const cfg = readAuthConfig(opts.stateDir)
  const remoteRoot = cfg.remoteRoot
  const proxyUrl = cfg.proxyUrl
  const scopeRemotePath = `${remoteRoot}/projects/${projectName}`

  const remoteManifest = await fetchRemoteManifest(token, scopeRemotePath, opts.fetchFn, proxyUrl, opts.signal)
  if (remoteManifest == null) {
    throw new CloudSyncError(`云端找不到项目「${projectName}」的同步清单`, 'REMOTE_NOT_FOUND', 404)
  }

  const localExists = existsSync(targetDir) && statSync(targetDir).isDirectory()
  if (localExists && !opts.force) {
    const { version: localVersion, hasBoard } = readBoardVersionOf(targetDir)
    const localState = readLocalSyncStateFile(projectSyncStatePath(targetDir))
    const baseVersion = localState?.baseBoardVersion ?? 0
    if (hasBoard && localVersion > baseVersion) {
      return {
        ok: false,
        conflict: true,
        reason: 'local_newer',
        localVersion,
        remoteVersion: remoteManifest.boardVersion,
        baseVersion,
      }
    }
  }

  assertNotAborted(opts.signal)
  mkdirSync(targetDir, { recursive: true })
  const localFiles = collectProjectFiles(targetDir)

  const pulled = await executeHybridPull({
    token,
    scopeRemotePath,
    baseDir: targetDir,
    localFiles,
    remoteManifest,
    shouldSkipFile: shouldSkipProjectEntry,
    missingLabel: '云端缺少清单声明的文件',
    fetchFn: opts.fetchFn,
    proxyUrl,
    onProgress: opts.onProgress,
    signal: opts.signal,
  })

  // 清理拉取下来的 plan.board.json 中的跨机绝对路径 scenario.dir（保留 scenario.id 与 scenario.name）
  assertNotAborted(opts.signal)
  emitProgress(opts.onProgress, { phase: 'manifest', done: 0, total: 1, detail: '正在确认同步清单…' })
  const boardHit = readBoardJsonOf(targetDir)
  if (boardHit != null && boardHit.board.scenario != null && 'dir' in boardHit.board.scenario) {
    delete boardHit.board.scenario.dir
    writeFileSyncRetry(boardHit.path, JSON.stringify(boardHit.board, null, 2), 'utf8')
  }

  const finalBoardVersion = boardHit != null && typeof boardHit.board.version === 'number'
    ? boardHit.board.version
    : remoteManifest.boardVersion

  const finalFiles = collectProjectFiles(targetDir)
  writeLocalSyncStateFile(projectSyncStatePath(targetDir), {
    schema: LOCAL_SYNC_STATE_SCHEMA,
    baseBoardVersion: finalBoardVersion,
    remoteUpdatedAt: remoteManifest.updatedAt,
    lastSyncAt: new Date().toISOString(),
    remoteRoot,
    filesHash: hashManifestFiles(finalFiles),
  })

  emitProgress(opts.onProgress, { phase: 'done', done: 1, total: 1, detail: '同步完成' })
  return {
    ok: true,
    projectDir: targetDir,
    projectName,
    downloaded: pulled.downloadedFiles.length,
    deleted: pulled.deletedFiles.length,
    skipped: pulled.skipped,
    downloadedFiles: pulled.downloadedFiles,
    deletedFiles: pulled.deletedFiles,
    boardVersion: finalBoardVersion,
  }
}

/** 增量推送全局资产库（scenarios / library / formats / covers / deliverables / shared） */
export async function pushAssets(opts: {
  stateDir: string
  dataRoot: string
  force?: boolean
  deviceName?: string
  dshHome?: string
  fetchFn?: FetchFn
  onProgress?: (p: SyncProgressEvent) => void
  signal?: AbortSignal
}): Promise<PushAssetsResult> {
  assertNotAborted(opts.signal)
  const dataRoot = resolve(opts.dataRoot)
  emitProgress(opts.onProgress, { phase: 'scanning', done: 0, total: 1, detail: '正在扫描并比对指纹…' })
  const token = await ensureValidAccessToken(opts.stateDir, opts.fetchFn, undefined, opts.signal)
  const cfg = readAuthConfig(opts.stateDir)
  const remoteRoot = cfg.remoteRoot
  const proxyUrl = cfg.proxyUrl
  const scopeRemotePath = `${remoteRoot}/assets`

  const stateFile = assetsSyncStatePath(opts.stateDir)
  const localState = readLocalSyncStateFile(stateFile)
  const baseVersion = localState?.baseBoardVersion ?? 0
  const remoteManifest = await fetchRemoteManifest(token, scopeRemotePath, opts.fetchFn, proxyUrl, opts.signal)

  if (!opts.force && remoteManifest != null) {
    const remoteUpdatedChanged = localState == null || localState.remoteUpdatedAt !== remoteManifest.updatedAt
    if (remoteManifest.boardVersion > baseVersion && remoteUpdatedChanged) {
      return {
        ok: false,
        conflict: true,
        reason: 'remote_newer',
        localVersion: baseVersion,
        remoteVersion: remoteManifest.boardVersion,
        baseVersion,
      }
    }
  }

  assertNotAborted(opts.signal)
  backfillHomeImHistorySnapshots(opts.stateDir, dataRoot, opts.dshHome)
  const localFiles = collectAssetFiles(dataRoot)
  const pushed = await executeHybridPush({
    token,
    scopeRemotePath,
    baseDir: dataRoot,
    localFiles,
    remoteManifest,
    fetchFn: opts.fetchFn,
    proxyUrl,
    onProgress: opts.onProgress,
    signal: opts.signal,
  })

  assertNotAborted(opts.signal)
  emitProgress(opts.onProgress, { phase: 'manifest', done: 0, total: 1, detail: '正在确认同步清单…' })
  const changed = pushed.uploadedFiles.length > 0 || pushed.deletedFiles.length > 0 || remoteManifest == null
  const nextVersion = changed
    ? Math.max(remoteManifest?.boardVersion ?? 0, baseVersion) + 1
    : (remoteManifest?.boardVersion ?? baseVersion)
  const updatedAt = new Date().toISOString()

  const manifest: SyncManifest = {
    schema: SYNC_MANIFEST_SCHEMA,
    mode: 'hybrid-zip',
    boardVersion: nextVersion,
    updatedAt,
    deviceName: opts.deviceName?.trim() || defaultDeviceName(),
    ...(pushed.bundleSha256 ? { bundleSha256: pushed.bundleSha256 } : {}),
    bundleSize: pushed.bundleSize,
    bundleFileCount: pushed.bundleFileCount,
    files: pushed.manifestFiles,
  }
  await uploadFile(
    token,
    `${scopeRemotePath}/${SYNC_MANIFEST_NAME}`,
    Buffer.from(JSON.stringify(manifest, null, 2) + '\n', 'utf8'),
    opts.fetchFn,
    proxyUrl,
    undefined,
    opts.signal,
  )

  writeLocalSyncStateFile(stateFile, {
    schema: LOCAL_SYNC_STATE_SCHEMA,
    baseBoardVersion: nextVersion,
    remoteUpdatedAt: updatedAt,
    lastSyncAt: updatedAt,
    remoteRoot,
    filesHash: hashManifestFiles(pushed.manifestFiles),
  })

  emitProgress(opts.onProgress, { phase: 'done', done: 1, total: 1, detail: '同步完成' })
  return {
    ok: true,
    uploaded: pushed.uploadedFiles.length,
    deleted: pushed.deletedFiles.length,
    skipped: pushed.skipped,
    uploadedFiles: pushed.uploadedFiles,
    deletedFiles: pushed.deletedFiles,
    boardVersion: nextVersion,
    updatedAt,
  }
}

/** 增量拉取全局资产库到 `<dataRoot>` */
export async function pullAssets(opts: {
  stateDir: string
  dataRoot: string
  force?: boolean
  fetchFn?: FetchFn
  onProgress?: (p: SyncProgressEvent) => void
  signal?: AbortSignal
}): Promise<PullAssetsResult> {
  assertNotAborted(opts.signal)
  const dataRoot = resolve(opts.dataRoot)
  emitProgress(opts.onProgress, { phase: 'scanning', done: 0, total: 1, detail: '正在扫描并比对指纹…' })
  const token = await ensureValidAccessToken(opts.stateDir, opts.fetchFn, undefined, opts.signal)
  const cfg = readAuthConfig(opts.stateDir)
  const remoteRoot = cfg.remoteRoot
  const proxyUrl = cfg.proxyUrl
  const scopeRemotePath = `${remoteRoot}/assets`

  const remoteManifest = await fetchRemoteManifest(token, scopeRemotePath, opts.fetchFn, proxyUrl, opts.signal)
  if (remoteManifest == null) {
    throw new CloudSyncError('云端尚无全局资产库同步清单', 'REMOTE_NOT_FOUND', 404)
  }

  const stateFile = assetsSyncStatePath(opts.stateDir)
  const localState = readLocalSyncStateFile(stateFile)
  const localFiles = collectAssetFiles(dataRoot)
  const localHash = hashManifestFiles(localFiles)

  if (!opts.force) {
    if (localState != null) {
      const localChanged = localState.filesHash != null && localHash !== localState.filesHash
      if (localChanged) {
        return {
          ok: false,
          conflict: true,
          reason: 'local_newer',
          localVersion: localState.baseBoardVersion,
          remoteVersion: remoteManifest.boardVersion,
          baseVersion: localState.baseBoardVersion,
        }
      }
    } else if (Object.keys(localFiles).length > 0 && localHash !== hashManifestFiles(remoteManifest.files)) {
      return {
        ok: false,
        conflict: true,
        reason: 'local_newer',
        localVersion: 1,
        remoteVersion: remoteManifest.boardVersion,
        baseVersion: 0,
      }
    }
  }

  assertNotAborted(opts.signal)
  mkdirSync(dataRoot, { recursive: true })

  const pulled = await executeHybridPull({
    token,
    scopeRemotePath,
    baseDir: dataRoot,
    localFiles,
    remoteManifest,
    shouldSkipFile: shouldSkipAssetEntry,
    missingLabel: '云端缺少资产文件',
    fetchFn: opts.fetchFn,
    proxyUrl,
    onProgress: opts.onProgress,
    signal: opts.signal,
  })

  assertNotAborted(opts.signal)
  if (opts.stateDir.trim() !== '' && existsSync(sharedHomeImThreadsFile(dataRoot))) {
    try { syncHomeThreadsFromShared(opts.stateDir, dataRoot) } catch { /* 首页会话合并失败不阻塞资产拉取 */ }
  }
  emitProgress(opts.onProgress, { phase: 'manifest', done: 0, total: 1, detail: '正在确认同步清单…' })
  const finalFiles = collectAssetFiles(dataRoot)
  writeLocalSyncStateFile(stateFile, {
    schema: LOCAL_SYNC_STATE_SCHEMA,
    baseBoardVersion: remoteManifest.boardVersion,
    remoteUpdatedAt: remoteManifest.updatedAt,
    lastSyncAt: new Date().toISOString(),
    remoteRoot,
    filesHash: hashManifestFiles(finalFiles),
  })

  emitProgress(opts.onProgress, { phase: 'done', done: 1, total: 1, detail: '同步完成' })
  return {
    ok: true,
    downloaded: pulled.downloadedFiles.length,
    deleted: pulled.deletedFiles.length,
    skipped: pulled.skipped,
    downloadedFiles: pulled.downloadedFiles,
    deletedFiles: pulled.deletedFiles,
    boardVersion: remoteManifest.boardVersion,
  }
}
