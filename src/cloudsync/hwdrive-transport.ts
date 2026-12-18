/**
 * 华为云空间（HUAWEI Drive Kit RESTful API）纯 TypeScript 协议传输与 OAuth 2.0 授权实现（adapter 层，零第三方依赖）。
 *
 * 严格对齐华为帐号 OAuth 2.0 与 HMS Core Drive Kit RESTful API 规范：
 *  - 应用数据隔离容器固定为 `applicationData`；
 *  - 深层业务文件通过 `mapHwDriveRemotePath` 扁平映射至 `<= 4` 层目录，避免触碰 Drive Kit `folderLevel: 10` 目录深度上限；
 *  - `<= 16 MiB` 走 `multipart`（新建）或 `content`（原地覆盖更新）；`> 16 MiB` 走 `uploadType=resume` 4 MiB 断点分片上传；
 *  - 全部 HTTP 请求统一复用 `auth-transport.ts` 的 `requestWithRetry`（Keep-Alive、代理隧道、429/5xx 退避重试与 AbortSignal）。
 */
import { randomBytes } from 'node:crypto'
import * as http from 'node:http'
import { resolve } from 'node:path'
import {
  assertNotAborted,
  CloudSyncError,
  type FetchFn,
  normalizeProxyUrl,
  normalizeRemoteRoot,
  type OneDriveAccount,
  type OneDriveAuthConfig,
  type OneDrivePublicStatus,
  readAuthConfig,
  type RemoteDriveItem,
  requestWithRetry,
  sha256OfBuffer,
  TOKEN_REFRESH_MARGIN_MS,
  toPublicStatus,
  writeAuthFile,
} from './auth-transport.js'

/* ============================================================================
 * 常量与类型定义
 * ============================================================================ */

export const HWDRIVE_AUTH_URL = 'https://oauth-login.cloud.huawei.com/oauth2/v3/authorize'
export const HWDRIVE_TOKEN_URL = 'https://oauth-login.cloud.huawei.com/oauth2/v3/token'
export const HWDRIVE_DEFAULT_DOMAIN = 'driveapis.cloud.huawei.com.cn'
export const HWDRIVE_SCOPE = 'openid profile https://www.huawei.com/auth/drive.appdata'
export const HWDRIVE_FOLDER_MIME = 'application/vnd.huawei-apps.folder'
export const HWDRIVE_DEFAULT_REDIRECT_URI = 'http://127.0.0.1:53682/callback'
/** `<= 16 MiB` 走 multipart / content 直传（安全低于 Drive Kit 20 MB 单次上传上限）；超出走 resume 断点分片上传 */
export const HWDRIVE_MULTIPART_LIMIT = 16 * 1024 * 1024
/** 断点分片上传默认分片大小（4 MiB） */
export const HWDRIVE_RESUME_CHUNK_SIZE = 4 * 1024 * 1024

const HWDRIVE_ROOT_CONTAINER = 'applicationData'
const HWDRIVE_MAX_FLAT_NAME_BYTES = 180
const HWDRIVE_LOOPBACK_TIMEOUT_MS = 5 * 60 * 1000
const HWDRIVE_LIST_FIELDS = 'nextCursor,files(id,fileName,mimeType,size,editedTime,recycled)'

export interface HwDriveStorageQuota {
  usedSpace: number
  userCapacity: number
}

export interface HwDriveAuthConfig {
  clientId: string
  clientSecret: string
  redirectUri: string
  domain?: string
  accessToken?: string
  refreshToken?: string
  expiresAt?: number
  account?: OneDriveAccount
  storageQuota?: HwDriveStorageQuota
  updatedAt?: string
}

export interface HwDrivePublicConfig {
  clientId: string
  hasClientSecret: boolean
  redirectUri: string
  domain: string
  connected: boolean
  account: OneDriveAccount | null
  storageQuota: HwDriveStorageQuota | null
  updatedAt: string | null
}

export interface HwDriveRequestOptions {
  fetchFn?: FetchFn
  proxyUrl?: string
  baseDelayMs?: number
  signal?: AbortSignal
  /** 仅用于单测覆盖单次上传上限（默认 HWDRIVE_MULTIPART_LIMIT = 16 MiB） */
  multipartLimit?: number
  /** 仅用于单测覆盖断点分片大小（默认 HWDRIVE_RESUME_CHUNK_SIZE = 4 MiB） */
  chunkSize?: number
}

export interface HwDriveAboutResult {
  domain: string
  account: OneDriveAccount
  storageQuota: HwDriveStorageQuota | null
}

export interface HwDriveFileItem {
  id: string
  fileName: string
  mimeType: string
  size: number
  editedTime?: string
  recycled?: boolean
}

export interface HwDriveRenameFolderResult {
  ok: boolean
  renamed?: boolean
  skipped?: boolean
  reason?: 'remote_not_found'
  conflict?: boolean
  error?: string
}

export interface HwDriveLoopbackListenerOptions {
  redirectUri: string
  expectedState: string
  onCode: (code: string) => Promise<void>
  timeoutMs?: number
}

export interface HwDriveLoopbackListenerResult {
  active: boolean
  port?: number
  close: () => void
}

/* ============================================================================
 * 内部辅助函数
 * ============================================================================ */

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

function toBuffer(buf: Buffer | Uint8Array | string): Buffer {
  if (Buffer.isBuffer(buf)) return buf
  if (buf instanceof Uint8Array) return Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength)
  return Buffer.from(buf, 'utf8')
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

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function escapeQueryLiteral(s: string): string {
  return s.replace(/\\/g, '\\\\').replace(/'/g, "\\'")
}

function parseOptionalNonNegNumber(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v) && v >= 0) return v
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v.trim())
    if (Number.isFinite(n) && n >= 0) return n
  }
  return null
}

/** 校验并规范化华为云空间 API 域名（剥离协议头与尾斜杠，留空回落默认域名） */
export function normalizeHwDriveDomain(raw?: string): string {
  const trimmed = typeof raw === 'string' ? raw.trim() : ''
  if (trimmed === '') return HWDRIVE_DEFAULT_DOMAIN
  const stripped = trimmed.replace(/^https?:\/\//i, '').replace(/\/+$/, '')
  if (stripped === '') return HWDRIVE_DEFAULT_DOMAIN
  if (/[\s/?#@\\\u0000-\u001f]/.test(stripped)) {
    throw new CloudSyncError('华为云空间服务域名格式非法：' + raw, 'INVALID_HWDRIVE_CONFIG', 400)
  }
  return stripped.toLowerCase()
}

async function formatHwDriveError(res: Response, action: string): Promise<CloudSyncError> {
  let detail = `HTTP ${res.status}`
  try {
    const text = await res.text()
    if (text.trim() !== '') {
      try {
        const parsed = JSON.parse(text) as Record<string, unknown>
        const errObj = isPlainObject(parsed.error) ? parsed.error : null
        if (errObj != null) {
          const code = errObj.code != null ? String(errObj.code) : String(res.status)
          const msg = typeof errObj.description === 'string' && errObj.description.trim() !== ''
            ? errObj.description.trim()
            : (typeof errObj.message === 'string' && errObj.message.trim() !== ''
              ? errObj.message.trim()
              : '')
          detail = msg !== '' ? `${code}: ${msg}` : `${code}: ${text.slice(0, 200)}`
        } else if (typeof parsed.error_description === 'string' && parsed.error_description.trim() !== '') {
          detail = parsed.error_description.trim()
        } else if (typeof parsed.error === 'string' && parsed.error.trim() !== '') {
          detail = parsed.error.trim()
        } else {
          detail = text.slice(0, 240)
        }
      } catch {
        detail = text.slice(0, 240)
      }
    }
  } catch { /* ignore */ }
  const code = res.status === 401 ? 'CLOUD_AUTH_EXPIRED' : 'HWDRIVE_ERROR'
  return new CloudSyncError(`${action}失败（${detail}）`, code, res.status)
}

/* ============================================================================
 * OAuth 2.0 授权码纯函数、Token 生命周期与可选回环回调监听
 * ============================================================================ */

/** 校验并规范化华为帐号 OAuth 回调地址（留空返回默认本机回调地址，必须为 http:// 或 https://） */
export function normalizeHwDriveRedirectUri(raw?: string): string {
  const trimmed = typeof raw === 'string' ? raw.trim() : ''
  if (trimmed === '') return HWDRIVE_DEFAULT_REDIRECT_URI
  let u: URL
  try {
    u = new URL(trimmed)
  } catch {
    throw new CloudSyncError(
      '华为云空间回调地址格式非法（必须以 http:// 或 https:// 开头）：' + trimmed,
      'INVALID_HWDRIVE_CONFIG',
      400,
    )
  }
  if ((u.protocol !== 'http:' && u.protocol !== 'https:') || u.hostname.trim() === '') {
    throw new CloudSyncError(
      '华为云空间回调地址仅支持 http:// 或 https:// 协议：' + trimmed,
      'INVALID_HWDRIVE_CONFIG',
      400,
    )
  }
  return u.toString()
}

/** 构造华为帐号 OAuth 2.0 授权跳转 URL（申请 appdata 权限与离线刷新令牌） */
export function buildHwDriveAuthorizeUrl(opts: {
  clientId: string
  redirectUri?: string
  state: string
}): string {
  const clientId = String(opts.clientId ?? '').trim()
  if (clientId === '') {
    throw new CloudSyncError('请先填写华为云空间应用 Client ID', 'INVALID_HWDRIVE_CONFIG', 400)
  }
  const state = String(opts.state ?? '').trim()
  if (state === '') {
    throw new CloudSyncError('缺少 OAuth state 参数', 'INVALID_HWDRIVE_CONFIG', 400)
  }
  const redirectUri = normalizeHwDriveRedirectUri(opts.redirectUri)
  const u = new URL(HWDRIVE_AUTH_URL)
  u.searchParams.set('response_type', 'code')
  u.searchParams.set('client_id', clientId)
  u.searchParams.set('redirect_uri', redirectUri)
  u.searchParams.set('scope', HWDRIVE_SCOPE)
  u.searchParams.set('access_type', 'offline')
  u.searchParams.set('state', state)
  return u.toString()
}

/**
 * 从用户输入中提取授权码与可选 state：
 *  - 支持粘贴完整回调 URL（如 `http://127.0.0.1:53682/callback?code=xxx&state=yyy`）；
 *  - 支持直接粘贴裸授权码 `code`；
 *  - 空值、缺少 code 或回调含 error 时抛 `CloudSyncError`。
 */
export function extractHwDriveAuthCode(rawInput: string): { code: string; state?: string } {
  const trimmed = typeof rawInput === 'string' ? rawInput.trim() : ''
  if (trimmed === '') {
    throw new CloudSyncError('请粘贴授权回调链接或授权码', 'MISSING_AUTH_CODE', 400)
  }

  const looksLikeUrl = /^https?:\/\//i.test(trimmed)
    || (trimmed.includes('?') && /(?:^|[?&])(?:code|error|state)=/i.test(trimmed))
    || /^(?:code|error)=/i.test(trimmed)

  if (looksLikeUrl) {
    let params: URLSearchParams
    try {
      if (/^https?:\/\//i.test(trimmed)) {
        params = new URL(trimmed).searchParams
      } else if (trimmed.includes('?')) {
        params = new URL(trimmed, 'http://127.0.0.1').searchParams
      } else {
        params = new URLSearchParams(trimmed)
      }
    } catch {
      throw new CloudSyncError('回调链接格式非法，请检查后重试', 'MISSING_AUTH_CODE', 400)
    }
    const err = params.get('error')?.trim() ?? ''
    const code = params.get('code')?.trim() ?? ''
    const state = params.get('state')?.trim() ?? ''
    if (err !== '' && code === '') {
      const desc = params.get('error_description')?.trim() || err
      throw new CloudSyncError('华为帐号授权未通过：' + desc, 'OAUTH_DENIED', 400)
    }
    if (code === '') {
      throw new CloudSyncError('回调链接中缺少授权码 code 参数', 'MISSING_AUTH_CODE', 400)
    }
    return { code, ...(state !== '' ? { state } : {}) }
  }

  if (/\s/.test(trimmed)) {
    throw new CloudSyncError('授权码不能包含空白字符，请粘贴完整回调链接或纯授权码', 'MISSING_AUTH_CODE', 400)
  }
  return { code: trimmed }
}

/** 调用 Drive Kit `About:get` 查询账号归属服务域名、用户信息与云空间配额 */
export async function fetchHwDriveAbout(
  token: string,
  domain?: string,
  opts: HwDriveRequestOptions = {},
): Promise<HwDriveAboutResult> {
  assertNotAborted(opts.signal)
  const reqDomain = normalizeHwDriveDomain(domain)
  const url = `https://${reqDomain}/drive/v1/about?fields=*`
  const res = await requestWithRetry(
    url,
    {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}` },
    },
    opts.fetchFn,
    opts.baseDelayMs,
    opts.proxyUrl,
    opts.signal,
  )
  if (!res.ok) {
    throw await formatHwDriveError(res, '获取华为云空间账号信息')
  }
  const data = await readJsonSafe(res)
  const resolvedDomain = typeof data.domain === 'string' && data.domain.trim() !== ''
    ? normalizeHwDriveDomain(data.domain)
    : reqDomain

  const userRaw = isPlainObject(data.user) ? data.user : null
  const displayName = userRaw != null && typeof userRaw.displayName === 'string' && userRaw.displayName.trim() !== ''
    ? userRaw.displayName.trim()
    : '华为云空间'
  const emailCandidate = userRaw != null
    ? (typeof userRaw.userAccount === 'string' && userRaw.userAccount.trim() !== ''
      ? userRaw.userAccount.trim()
      : (typeof userRaw.emailAddress === 'string' && userRaw.emailAddress.trim() !== ''
        ? userRaw.emailAddress.trim()
        : ''))
    : ''
  const account: OneDriveAccount = {
    displayName,
    ...(emailCandidate !== '' ? { email: emailCandidate } : {}),
  }

  let storageQuota: HwDriveStorageQuota | null = null
  if (isPlainObject(data.storageQuota)) {
    const usedSpace = parseOptionalNonNegNumber(data.storageQuota.usedSpace)
    const userCapacity = parseOptionalNonNegNumber(data.storageQuota.userCapacity)
    if (usedSpace != null && userCapacity != null) {
      storageQuota = { usedSpace, userCapacity }
    }
  }

  return { domain: resolvedDomain, account, storageQuota }
}

/**
 * 使用授权码（或完整回调链接）换取华为帐号 Access/Refresh Token，
 * 随后自动调用 `About:get` 获取归属域名与空间配额，并原子落盘切换为 `huawei-drive`。
 */
export async function exchangeHwDriveAuthCode(
  stateDir: string,
  opts: {
    codeOrUrl?: string
    code?: string
    expectedState?: string
    clientId?: string
    clientSecret?: string
    redirectUri?: string
    remoteRoot?: string
    proxyUrl?: string
    retryDelayMs?: number
  },
  fetchFn?: FetchFn,
): Promise<OneDrivePublicStatus> {
  const { code, state: extractedState } = extractHwDriveAuthCode(opts.codeOrUrl ?? opts.code ?? '')
  const expectedState = typeof opts.expectedState === 'string' ? opts.expectedState.trim() : ''
  if (expectedState !== '' && extractedState != null && extractedState !== expectedState) {
    throw new CloudSyncError('授权 state 校验不匹配，请重新发起授权', 'OAUTH_STATE_MISMATCH', 400)
  }

  const prev = readAuthConfig(stateDir)
  const clientId = (opts.clientId !== undefined ? String(opts.clientId) : (prev.hwDrive?.clientId ?? '')).trim()
  if (clientId === '') {
    throw new CloudSyncError('请先填写华为云空间应用 Client ID', 'INVALID_HWDRIVE_CONFIG', 400)
  }
  const clientSecret = opts.clientSecret !== undefined && opts.clientSecret !== ''
    ? String(opts.clientSecret)
    : (prev.hwDrive?.clientSecret ?? '')
  if (clientSecret === '') {
    throw new CloudSyncError('请先填写华为云空间应用 Client Secret', 'INVALID_HWDRIVE_CONFIG', 400)
  }
  const redirectUri = normalizeHwDriveRedirectUri(opts.redirectUri ?? prev.hwDrive?.redirectUri)
  const remoteRoot = opts.remoteRoot !== undefined ? normalizeRemoteRoot(opts.remoteRoot) : prev.remoteRoot
  const proxyUrl = opts.proxyUrl !== undefined ? normalizeProxyUrl(opts.proxyUrl) : (prev.proxyUrl ?? '')
  const baseDelayMs = opts.retryDelayMs ?? (fetchFn != null ? 0 : undefined)

  const form = new URLSearchParams({
    grant_type: 'authorization_code',
    client_id: clientId,
    client_secret: clientSecret,
    code,
    redirect_uri: redirectUri,
  })
  const tokenRes = await requestWithRetry(
    HWDRIVE_TOKEN_URL,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
    },
    fetchFn,
    baseDelayMs,
    proxyUrl,
  )
  const tokenData = await readJsonSafe(tokenRes)
  if (!tokenRes.ok) {
    const desc = String(tokenData.error_description ?? tokenData.sub_error ?? tokenData.error ?? `HTTP ${tokenRes.status}`)
    throw new CloudSyncError('华为云空间换取访问令牌失败：' + desc, 'OAUTH_EXCHANGE_FAILED', tokenRes.status)
  }
  const accessToken = typeof tokenData.access_token === 'string' ? tokenData.access_token : ''
  const refreshToken = typeof tokenData.refresh_token === 'string' && tokenData.refresh_token !== ''
    ? tokenData.refresh_token
    : undefined
  if (accessToken === '') {
    throw new CloudSyncError('华为云空间令牌响应缺少 access_token', 'OAUTH_INVALID_RESPONSE', 502)
  }
  const expiresInSec = Number(tokenData.expires_in ?? 3600)
  const expiresAt = Date.now() + (Number.isFinite(expiresInSec) && expiresInSec > 0 ? expiresInSec : 3600) * 1000

  const about = await fetchHwDriveAbout(accessToken, prev.hwDrive?.domain || HWDRIVE_DEFAULT_DOMAIN, {
    fetchFn,
    proxyUrl,
    baseDelayMs,
  })

  const nowIso = new Date().toISOString()
  const next: OneDriveAuthConfig = {
    ...prev,
    provider: 'huawei-drive',
    remoteRoot,
    ...(proxyUrl !== '' ? { proxyUrl } : { proxyUrl: undefined }),
    hwDrive: {
      clientId,
      clientSecret,
      redirectUri,
      domain: about.domain,
      accessToken,
      ...(refreshToken ? { refreshToken } : {}),
      expiresAt,
      account: about.account,
      ...(about.storageQuota != null ? { storageQuota: about.storageQuota } : {}),
      updatedAt: nowIso,
    },
    updatedAt: nowIso,
  }
  writeAuthFile(stateDir, next)
  return toPublicStatus(next)
}

const hwDriveInflightRefresh = new Map<string, Promise<string>>()

/** 获取有效华为云空间 Access Token；若距到期 <= 120s 则单飞使用 refresh_token 静默续期并原子回写 */
export async function refreshHwDriveAccessToken(
  stateDir: string,
  fetchFn?: FetchFn,
  retryDelayMs?: number,
  signal?: AbortSignal,
): Promise<string> {
  assertNotAborted(signal)
  const cfg = readAuthConfig(stateDir)
  const hw = cfg.hwDrive
  if (hw == null || (!hw.accessToken && !hw.refreshToken)) {
    throw new CloudSyncError('尚未连接华为云空间，请先完成授权登录', 'CLOUD_NOT_CONNECTED', 401)
  }
  const now = Date.now()
  if (hw.accessToken && (hw.expiresAt == null || hw.expiresAt - now > TOKEN_REFRESH_MARGIN_MS)) {
    return hw.accessToken
  }
  if (!hw.refreshToken || !hw.clientId || !hw.clientSecret) {
    throw new CloudSyncError('华为云空间授权已过期且缺少 refresh_token，请重新授权', 'CLOUD_AUTH_EXPIRED', 401)
  }

  const key = resolve(stateDir)
  const existing = hwDriveInflightRefresh.get(key)
  if (existing != null) return existing

  const task = (async (): Promise<string> => {
    const form = new URLSearchParams({
      grant_type: 'refresh_token',
      client_id: hw.clientId,
      client_secret: hw.clientSecret,
      refresh_token: hw.refreshToken as string,
    })
    const res = await requestWithRetry(
      HWDRIVE_TOKEN_URL,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: form.toString(),
      },
      fetchFn,
      retryDelayMs,
      cfg.proxyUrl,
      signal,
    )
    const data = await readJsonSafe(res)
    if (!res.ok) {
      const desc = String(data.error_description ?? data.sub_error ?? data.error ?? `HTTP ${res.status}`)
      throw new CloudSyncError('华为云空间令牌刷新失败，请重新授权：' + desc, 'CLOUD_AUTH_EXPIRED', 401)
    }
    const nextAccess = typeof data.access_token === 'string' ? data.access_token : ''
    if (nextAccess === '') {
      throw new CloudSyncError('华为云空间令牌刷新响应缺少 access_token', 'CLOUD_AUTH_EXPIRED', 401)
    }
    const nextRefresh = typeof data.refresh_token === 'string' && data.refresh_token !== ''
      ? data.refresh_token
      : hw.refreshToken
    const expiresInSec = Number(data.expires_in ?? 3600)
    const nextExpiresAt = Date.now() + (Number.isFinite(expiresInSec) && expiresInSec > 0 ? expiresInSec : 3600) * 1000

    const latest = readAuthConfig(stateDir)
    const latestHw = latest.hwDrive ?? hw
    const nowIso = new Date().toISOString()
    writeAuthFile(stateDir, {
      ...latest,
      hwDrive: {
        ...latestHw,
        accessToken: nextAccess,
        ...(nextRefresh ? { refreshToken: nextRefresh } : {}),
        expiresAt: nextExpiresAt,
        updatedAt: nowIso,
      },
      updatedAt: nowIso,
    })
    return nextAccess
  })()

  hwDriveInflightRefresh.set(key, task)
  try {
    return await task
  } finally {
    hwDriveInflightRefresh.delete(key)
  }
}

/* ============================================================================
 * 可选本机临时回环回调服务器（127.0.0.1 / localhost）
 * ============================================================================ */

interface ActiveLoopbackEntry {
  server: http.Server
  close: () => void
  closeAsync: () => Promise<void>
}

const activeLoopbackListeners = new Set<ActiveLoopbackEntry>()

/** 关闭所有仍在监听的华为云空间临时回调服务器（用于测试清理或服务退出） */
export function stopAllHwDriveLoopbackListeners(): void {
  for (const entry of [...activeLoopbackListeners]) {
    entry.close()
  }
}

function renderCallbackHtml(title: string, heading: string, detail: string, ok: boolean): string {
  const accent = ok ? '#15803d' : '#b91c1c'
  return `<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><title>${escapeHtml(title)}</title>
<style>body{font-family:system-ui,-apple-system,sans-serif;background:#f8fafc;color:#0f172a;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0}
.card{background:#fff;border:1px solid #e2e8f0;border-radius:12px;padding:28px 32px;max-width:460px;box-shadow:0 8px 24px rgba(15,23,42,.08);text-align:center}
h1{font-size:18px;margin:0 0 10px;color:${accent}}p{font-size:14px;line-height:1.6;margin:0;color:#334155}</style></head>
<body><div class="card"><h1>${escapeHtml(heading)}</h1><p>${escapeHtml(detail)}</p></div></body></html>`
}

/**
 * 尝试在本机回环地址（127.0.0.1 / localhost）启动临时回调监听：
 *  - 先关闭已有旧监听器防止端口泄漏；
 *  - 5 分钟无回调自动 `close()` 并 `unref()`；
 *  - 端口被占用或环境不支持监听时静默降级返回 `{ active: false }`。
 */
export async function startHwDriveLoopbackListener(
  opts: HwDriveLoopbackListenerOptions,
): Promise<HwDriveLoopbackListenerResult> {
  let u: URL
  try {
    u = new URL(normalizeHwDriveRedirectUri(opts.redirectUri))
  } catch {
    return { active: false, close: () => {} }
  }
  const hostLower = u.hostname.toLowerCase()
  if (u.protocol !== 'http:' || (hostLower !== '127.0.0.1' && hostLower !== 'localhost')) {
    return { active: false, close: () => {} }
  }
  const listenPort = u.port !== '' ? Number(u.port) : 80
  if (!Number.isInteger(listenPort) || listenPort < 0 || listenPort > 65535) {
    return { active: false, close: () => {} }
  }
  const expectedPathname = u.pathname || '/'
  const timeoutMs = opts.timeoutMs ?? HWDRIVE_LOOPBACK_TIMEOUT_MS

  // 关闭旧监听器并等待释放端口，防止反复点击授权引发端口占用泄漏
  await Promise.all([...activeLoopbackListeners].map((e) => e.closeAsync()))

  let closed = false
  let handled = false
  let timer: ReturnType<typeof setTimeout> | null = null

  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url ?? '/', `http://${hostLower}:${listenPort || 80}`)
    if ((req.method ?? 'GET').toUpperCase() !== 'GET' || reqUrl.pathname !== expectedPathname) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end('Not Found')
      return
    }
    const errParam = reqUrl.searchParams.get('error')?.trim() ?? ''
    const code = reqUrl.searchParams.get('code')?.trim() ?? ''
    const state = reqUrl.searchParams.get('state')?.trim() ?? ''
    if (errParam !== '' && code === '') {
      const desc = reqUrl.searchParams.get('error_description')?.trim() || errParam
      res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end(renderCallbackHtml('授权未完成', '华为云空间授权未通过', desc, false))
      close()
      return
    }
    if (state !== opts.expectedState) {
      res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end(renderCallbackHtml('授权校验失败', '授权 state 校验失败', '请返回方案工作台重新发起授权。', false))
      return
    }
    if (code === '') {
      res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end(renderCallbackHtml('缺少授权码', '回调缺少授权码', '请返回方案工作台重新发起授权。', false))
      return
    }
    if (handled) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end(renderCallbackHtml('授权成功', '华为云空间授权成功', '华为云空间授权成功，请关闭本标签页返回方案工作台', true))
      return
    }
    handled = true
    void opts.onCode(code).then(
      () => {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
        res.end(renderCallbackHtml('授权成功', '华为云空间授权成功', '华为云空间授权成功，请关闭本标签页返回方案工作台', true))
        close()
      },
      (err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err)
        res.writeHead(500, { 'Content-Type': 'text/html; charset=utf-8' })
        res.end(renderCallbackHtml('授权失败', '华为云空间授权换取令牌失败', msg, false))
        close()
      },
    )
  })

  let closeResolveQueue: Array<() => void> = []
  const finishClose = (): void => {
    const q = closeResolveQueue
    closeResolveQueue = []
    for (const fn of q) fn()
  }

  const close = (): void => {
    if (closed) return
    closed = true
    if (timer != null) {
      clearTimeout(timer)
      timer = null
    }
    activeLoopbackListeners.delete(entry)
    try {
      server.close(() => finishClose())
      server.closeAllConnections?.()
    } catch {
      finishClose()
    }
  }

  const closeAsync = (): Promise<void> => {
    if (closed) return Promise.resolve()
    return new Promise((resolveClose) => {
      closeResolveQueue.push(resolveClose)
      close()
    })
  }

  const entry: ActiveLoopbackEntry = { server, close, closeAsync }

  return new Promise<HwDriveLoopbackListenerResult>((resolveListen) => {
    let settled = false
    const onError = (): void => {
      if (settled) return
      settled = true
      close()
      resolveListen({ active: false, close: () => {} })
    }
    server.once('error', onError)
    try {
      server.listen(listenPort, hostLower === 'localhost' ? '127.0.0.1' : hostLower, () => {
        if (settled) return
        settled = true
        server.off('error', onError)
        server.unref()
        activeLoopbackListeners.add(entry)
        timer = setTimeout(() => close(), Math.max(1_000, timeoutMs))
        timer.unref?.()
        const addr = server.address()
        const actualPort = addr != null && typeof addr === 'object' ? addr.port : listenPort
        resolveListen({ active: true, port: actualPort, close })
      })
    } catch {
      onError()
    }
  })
}

/* ============================================================================
 * 扁平化对象路径映射（防触碰 Drive Kit folderLevel: 10 目录深度上限）
 * ============================================================================ */

function splitValidatedRemotePath(remotePath: string): string[] {
  const clean = String(remotePath ?? '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
  if (clean === '') return []
  const segs = clean.split('/').filter((s) => s !== '')
  for (const seg of segs) {
    if (seg === '.' || seg === '..' || seg.includes('\0')) {
      throw new CloudSyncError('非法远端路径段：' + remotePath, 'INVALID_REMOTE_PATH', 400)
    }
  }
  return segs
}

function encodeFlatFileName(relPosix: string): string {
  const encoded = encodeURIComponent(relPosix)
  if (Buffer.byteLength(encoded, 'utf8') <= HWDRIVE_MAX_FLAT_NAME_BYTES) {
    return encoded
  }
  const hash = sha256OfBuffer(Buffer.from(relPosix, 'utf8')).slice(0, 16)
  // `encoded` 仅含 ASCII 字符；截断前缀时剥离尾部残缺 `%X`，保证总长度 <= 180 字节且确定性可复现
  const maxPrefixLen = HWDRIVE_MAX_FLAT_NAME_BYTES - 1 - hash.length
  const prefix = encoded.slice(0, maxPrefixLen).replace(/%[0-9A-Fa-f]?$/, '')
  return `${prefix}_${hash}`
}

/**
 * 将逻辑远端路径映射为华为云空间 `applicationData` 下的父目录段数组与单层文件名：
 *  - `<root>/projects/<projectName>/files/<rel...>` -> 父目录保持 `[<root>, 'projects', <projectName>, 'files']`（深度 <= 4），`<rel...>` 编码为单层安全文件名；
 *  - `<root>/assets/files/<rel...>` -> 父目录保持 `[<root>, 'assets', 'files']`（深度 <= 3），`<rel...>` 编码为单层安全文件名；
 *  - 其余路径（如 `.sync-manifest.json`、`small-bundle.zip`、项目目录）按正常层级拆分为父目录段与末段名。
 */
export function mapHwDriveRemotePath(remotePath: string): { folderSegments: string[]; fileName: string } {
  const segs = splitValidatedRemotePath(remotePath)
  if (segs.length === 0) {
    throw new CloudSyncError('远端路径不能为空', 'INVALID_REMOTE_PATH', 400)
  }

  for (let i = 2; i < segs.length - 1; i += 1) {
    if (segs[i] !== 'files') continue
    const isProjectsFiles = i >= 3 && segs[i - 2] === 'projects'
    const isAssetsFiles = segs[i - 1] === 'assets'
    if (isProjectsFiles || isAssetsFiles) {
      const folderSegments = segs.slice(0, i + 1)
      const rel = segs.slice(i + 1).join('/')
      return { folderSegments, fileName: encodeFlatFileName(rel) }
    }
  }

  return {
    folderSegments: segs.slice(0, -1),
    fileName: segs[segs.length - 1],
  }
}

/* ============================================================================
 * 内部目录/文件 fileId 缓存与单飞建目录防重复
 * ============================================================================ */

interface CachedDriveNode {
  id: string
  isFolder: boolean
}

const idCache = new Map<string, CachedDriveNode>()
const inflightFolderCreate = new Map<string, Promise<string>>()

function idCacheKey(domain: string, parentId: string, name: string): string {
  return `${domain}::${parentId}::${name}`
}

function cacheSet(domain: string, parentId: string, name: string, node: CachedDriveNode): void {
  idCache.set(idCacheKey(domain, parentId, name), node)
}

function cacheGet(domain: string, parentId: string, name: string): CachedDriveNode | undefined {
  return idCache.get(idCacheKey(domain, parentId, name))
}

function invalidateSubtreeById(domain: string, nodeId: string): void {
  const queue: string[] = [nodeId]
  const visited = new Set<string>(queue)
  while (queue.length > 0) {
    const curId = queue.shift() as string
    const parentPrefix = `${domain}::${curId}::`
    for (const [k, v] of [...idCache.entries()]) {
      if (k.startsWith(parentPrefix)) {
        idCache.delete(k)
        if (v.isFolder && !visited.has(v.id)) {
          visited.add(v.id)
          queue.push(v.id)
        }
      }
    }
  }
}

function cacheInvalidateEntry(domain: string, parentId: string, name: string): void {
  const key = idCacheKey(domain, parentId, name)
  const hit = idCache.get(key)
  idCache.delete(key)
  if (hit != null && hit.isFolder) {
    invalidateSubtreeById(domain, hit.id)
  }
}

function cacheSyncParentChildren(domain: string, parentId: string, children: HwDriveFileItem[]): void {
  const prefix = `${domain}::${parentId}::`
  const activeKeys = new Set<string>()
  for (const child of children) {
    const key = idCacheKey(domain, parentId, child.fileName)
    activeKeys.add(key)
    idCache.set(key, { id: child.id, isFolder: child.mimeType === HWDRIVE_FOLDER_MIME })
  }
  for (const [k, v] of [...idCache.entries()]) {
    if (k.startsWith(prefix) && !activeKeys.has(k)) {
      idCache.delete(k)
      if (v.isFolder) invalidateSubtreeById(domain, v.id)
    }
  }
}

/** 清空华为云空间内部 fileId 缓存（供单测隔离使用） */
export function clearHwDriveIdCacheForTest(): void {
  idCache.clear()
  inflightFolderCreate.clear()
}

/* ============================================================================
 * Drive Kit 文件操作原语（目标容器固定 applicationData）
 * ============================================================================ */

/**
 * 列举指定父目录 `parentId` 下的全部未回收直接子项：
 *  - `queryParam` 仅使用 `'${parentId}' in parentFolder`（严禁混入 `recycled` 条件）；
 *  - 在客户端过滤 `f.recycled !== true` 并自动跟随 `nextCursor` 分页。
 */
export async function hwDriveListChildren(
  token: string,
  domain: string,
  parentId: string,
  opts: HwDriveRequestOptions = {},
): Promise<HwDriveFileItem[]> {
  assertNotAborted(opts.signal)
  const cleanDomain = normalizeHwDriveDomain(domain)
  const queryParam = `'${escapeQueryLiteral(parentId)}' in parentFolder`
  const items: HwDriveFileItem[] = []
  let cursor = ''

  for (;;) {
    assertNotAborted(opts.signal)
    const u = new URL(`https://${cleanDomain}/drive/v1/files`)
    u.searchParams.set('containers', HWDRIVE_ROOT_CONTAINER)
    u.searchParams.set('pageSize', '100')
    u.searchParams.set('fields', HWDRIVE_LIST_FIELDS)
    u.searchParams.set('queryParam', queryParam)
    if (cursor !== '') {
      u.searchParams.set('cursor', cursor)
    }

    const res = await requestWithRetry(
      u.toString(),
      {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}` },
      },
      opts.fetchFn,
      opts.baseDelayMs,
      opts.proxyUrl,
      opts.signal,
    )
    if (!res.ok) {
      throw await formatHwDriveError(res, `列举华为云空间目录 (${parentId})`)
    }
    const data = await readJsonSafe(res)
    const files = Array.isArray(data.files) ? data.files : []
    for (const raw of files) {
      if (!isPlainObject(raw)) continue
      if (raw.recycled === true) continue
      const id = typeof raw.id === 'string' ? raw.id : ''
      const fileName = typeof raw.fileName === 'string' ? raw.fileName : ''
      if (id === '' || fileName === '') continue
      const mimeType = typeof raw.mimeType === 'string' ? raw.mimeType : 'application/octet-stream'
      const size = parseOptionalNonNegNumber(raw.size) ?? 0
      const editedTime = typeof raw.editedTime === 'string' && raw.editedTime !== '' ? raw.editedTime : undefined
      items.push({
        id,
        fileName,
        mimeType,
        size,
        ...(editedTime != null ? { editedTime } : {}),
        recycled: false,
      })
    }
    const nextCursor = typeof data.nextCursor === 'string' ? data.nextCursor.trim() : ''
    if (nextCursor === '' || nextCursor === cursor) break
    cursor = nextCursor
  }

  cacheSyncParentChildren(cleanDomain, parentId, items)
  return items
}

async function hwDriveFindChild(
  token: string,
  domain: string,
  parentId: string,
  name: string,
  opts: HwDriveRequestOptions & { preferFolder?: boolean; bypassCache?: boolean } = {},
): Promise<{ node: CachedDriveNode; fromCache: boolean } | null> {
  if (!opts.bypassCache) {
    const cached = cacheGet(domain, parentId, name)
    if (cached != null) {
      if (opts.preferFolder === undefined || cached.isFolder === opts.preferFolder) {
        return { node: cached, fromCache: true }
      }
    }
  }
  const children = await hwDriveListChildren(token, domain, parentId, opts)
  const hit = children.find((c) => {
    if (c.fileName !== name) return false
    if (opts.preferFolder === true) return c.mimeType === HWDRIVE_FOLDER_MIME
    if (opts.preferFolder === false) return c.mimeType !== HWDRIVE_FOLDER_MIME
    return true
  })
  if (hit == null) return null
  return {
    node: { id: hit.id, isFolder: hit.mimeType === HWDRIVE_FOLDER_MIME },
    fromCache: false,
  }
}

async function hwDriveResolveFolderPath(
  token: string,
  domain: string,
  segments: string[],
  opts: HwDriveRequestOptions & { bypassCache?: boolean } = {},
): Promise<string | null> {
  let parentId = HWDRIVE_ROOT_CONTAINER
  for (const seg of segments) {
    assertNotAborted(opts.signal)
    const found = await hwDriveFindChild(token, domain, parentId, seg, {
      ...opts,
      preferFolder: true,
    })
    if (found == null) return null
    parentId = found.node.id
  }
  return parentId
}

/** 从 `applicationData` 根起逐级查找或创建目录（带单飞去重防止并发上传建出同名重复目录） */
export async function hwDriveEnsureFolderPath(
  token: string,
  domain: string,
  segments: string[],
  opts: HwDriveRequestOptions = {},
): Promise<string> {
  const cleanDomain = normalizeHwDriveDomain(domain)
  let parentId = HWDRIVE_ROOT_CONTAINER

  for (const seg of segments) {
    assertNotAborted(opts.signal)
    const cached = cacheGet(cleanDomain, parentId, seg)
    if (cached != null && cached.isFolder) {
      parentId = cached.id
      continue
    }

    const flightKey = idCacheKey(cleanDomain, parentId, seg)
    const existingFlight = inflightFolderCreate.get(flightKey)
    if (existingFlight != null) {
      parentId = await existingFlight
      continue
    }

    const curParent = parentId
    const task = (async (): Promise<string> => {
      const found = await hwDriveFindChild(token, cleanDomain, curParent, seg, {
        ...opts,
        preferFolder: true,
        bypassCache: true,
      })
      if (found != null) return found.node.id

      const createUrl = `https://${cleanDomain}/drive/v1/files?fields=id,fileName,mimeType`
      const res = await requestWithRetry(
        createUrl,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json; charset=UTF-8',
          },
          body: JSON.stringify({
            fileName: seg,
            mimeType: HWDRIVE_FOLDER_MIME,
            parentFolder: [curParent],
          }),
        },
        opts.fetchFn,
        opts.baseDelayMs,
        opts.proxyUrl,
        opts.signal,
      )
      if (!res.ok) {
        throw await formatHwDriveError(res, `创建华为云空间目录 ${seg}`)
      }
      const created = await readJsonSafe(res)
      const id = typeof created.id === 'string' ? created.id : ''
      if (id === '') {
        throw new CloudSyncError(`创建华为云空间目录 ${seg} 未返回 fileId`, 'HWDRIVE_ERROR', 502)
      }
      cacheSet(cleanDomain, curParent, seg, { id, isFolder: true })
      return id
    })()

    inflightFolderCreate.set(flightKey, task)
    try {
      parentId = await task
    } finally {
      inflightFolderCreate.delete(flightKey)
    }
  }

  return parentId
}

function buildMultipartRelatedBody(
  metadata: Record<string, unknown>,
  data: Buffer,
): { boundary: string; body: Buffer } {
  const boundary = `----dsh-hwdrive-${randomBytes(12).toString('hex')}`
  const metaJson = JSON.stringify(metadata)
  const head = Buffer.from(
    `--${boundary}\r\n`
      + `Content-Type: application/json; charset=UTF-8\r\n\r\n`
      + `${metaJson}\r\n`
      + `--${boundary}\r\n`
      + `Content-Type: application/octet-stream\r\n\r\n`,
    'utf8',
  )
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8')
  return { boundary, body: Buffer.concat([head, data, tail]) }
}

const HWDRIVE_TRUSTED_UPLOAD_SUFFIXES = [
  'cloud.huawei.com',
  'cloud.huawei.com.cn',
  'dbankcloud.cn',
  'dbankcloud.com',
  'hicloud.com',
] as const

/**
 * 校验断点分片上传目标 `uploadUrl` 是否可安全携带华为云空间 Bearer Token：
 *  - 允许与 `initUrl` 同协议同源（兼容单测本地地址）；
 *  - 允许 `https:` 且主机名归属华为云空间官方传输域（`cloud.huawei.com` / `cloud.huawei.com.cn` / `dbankcloud.cn` / `dbankcloud.com` / `hicloud.com` 及其子域名）；
 *  - 其余一律拒绝，防止向非华为第三方域名或明文 HTTP 节点泄露访问令牌。
 */
export function isTrustedHwDriveUploadUrl(uploadUrl: string, initUrl: string): boolean {
  try {
    const up = new URL(uploadUrl)
    const init = new URL(initUrl)
    if (up.origin === init.origin && up.protocol === init.protocol) {
      return up.protocol === 'https:' || up.protocol === 'http:'
    }
    if (up.protocol !== 'https:') return false
    const host = up.hostname.toLowerCase()
    return HWDRIVE_TRUSTED_UPLOAD_SUFFIXES.some(
      (suffix) => host === suffix || host.endsWith('.' + suffix),
    )
  } catch {
    return false
  }
}

const HWDRIVE_MAX_FINALIZE_POLLS = 30
const HWDRIVE_MIN_PROCESS_TIME_MS = 200
const HWDRIVE_DEFAULT_PROCESS_TIME_MS = 1000
const HWDRIVE_MAX_PROCESS_TIME_MS = 5000
const HWDRIVE_MIN_SLICE_SIZE = 256 * 1024
const HWDRIVE_MAX_SLICE_SIZE = 16 * 1024 * 1024

export interface HwDriveResume308Info {
  processTimeMs: number
  sliceSize?: number
  completeRange: boolean
}

function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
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

/**
 * 解析华为云空间断点分片上传 `HTTP 308` 响应体（如 `{"sliceSize":10485760,"rangeList":["0-21044891"],"processTime":1000}`）：
 *  - `processTimeMs` 钳位在 `200..5000` 毫秒（缺省 `1000`）；
 *  - `sliceSize` 仅采纳 `256 KiB..16 MiB` 范围内的合法正整数；
 *  - `completeRange` 判断 `rangeList` 是否已覆盖完整区间 `0..(totalBytes - 1)`（未提供 `rangeList` 时默认 `true`）。
 */
export function parseHwDriveResume308Body(
  data: Record<string, unknown>,
  totalBytes: number,
): HwDriveResume308Info {
  let processTimeMs = HWDRIVE_DEFAULT_PROCESS_TIME_MS
  if (
    typeof data.processTime === 'number'
    || (typeof data.processTime === 'string' && data.processTime.trim() !== '')
  ) {
    const parsed = Number(data.processTime)
    if (Number.isFinite(parsed)) {
      processTimeMs = Math.max(
        HWDRIVE_MIN_PROCESS_TIME_MS,
        Math.min(HWDRIVE_MAX_PROCESS_TIME_MS, Math.round(parsed)),
      )
    }
  }

  let sliceSize: number | undefined
  if (
    typeof data.sliceSize === 'number'
    || (typeof data.sliceSize === 'string' && data.sliceSize.trim() !== '')
  ) {
    const parsed = Number(data.sliceSize)
    if (Number.isInteger(parsed) && parsed >= HWDRIVE_MIN_SLICE_SIZE && parsed <= HWDRIVE_MAX_SLICE_SIZE) {
      sliceSize = parsed
    }
  }

  let completeRange = true
  if (Array.isArray(data.rangeList) && data.rangeList.length > 0 && totalBytes > 0) {
    const intervals: Array<[number, number]> = []
    for (const raw of data.rangeList) {
      if (typeof raw !== 'string') continue
      const m = /^(\d+)\s*-\s*(\d+)$/.exec(raw.trim())
      if (m == null) continue
      const start = Number(m[1])
      const end = Number(m[2])
      if (Number.isFinite(start) && Number.isFinite(end) && end >= start) {
        intervals.push([start, end])
      }
    }
    if (intervals.length === 0) {
      completeRange = false
    } else {
      intervals.sort((a, b) => a[0] - b[0] || a[1] - b[1])
      let coveredEnd = -1
      for (const [start, end] of intervals) {
        if (start > coveredEnd + 1) break
        if (end > coveredEnd) coveredEnd = end
      }
      completeRange = coveredEnd >= totalBytes - 1
    }
  }

  return {
    processTimeMs,
    ...(sliceSize !== undefined ? { sliceSize } : {}),
    completeRange,
  }
}

async function hwDriveUploadResumable(
  token: string,
  initUrl: string,
  method: 'POST' | 'PATCH',
  metadata: Record<string, unknown>,
  data: Buffer,
  remotePath: string,
  chunkSize: number,
  opts: HwDriveRequestOptions,
): Promise<{ status: number; id?: string }> {
  assertNotAborted(opts.signal)
  const initRes = await requestWithRetry(
    initUrl,
    {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json; charset=UTF-8',
        'X-Upload-Content-Type': 'application/octet-stream',
        'X-Upload-Content-Length': String(data.length),
      },
      body: JSON.stringify(metadata),
      redirect: 'manual',
    },
    opts.fetchFn,
    opts.baseDelayMs,
    opts.proxyUrl,
    opts.signal,
  )
  if (method === 'PATCH' && initRes.status === 404) {
    return { status: 404 }
  }
  if (!initRes.ok) {
    throw await formatHwDriveError(initRes, `初始化断点分片上传 ${remotePath}`)
  }
  const rawLocation = initRes.headers.get('location')?.trim() ?? ''
  if (rawLocation === '') {
    throw new CloudSyncError(`断点分片上传未返回 Location 地址：${remotePath}`, 'HWDRIVE_ERROR', 502)
  }
  const uploadUrl = new URL(rawLocation, initUrl).toString()
  const uploadHost = new URL(uploadUrl).host
  const sendAuth = isTrustedHwDriveUploadUrl(uploadUrl, initUrl)
  const total = data.length
  const hasExplicitChunkSize = opts.chunkSize != null && opts.chunkSize > 0
  let effectiveChunk = Math.max(1, Math.floor(chunkSize))
  if (!hasExplicitChunkSize) {
    const initMeta = parseHwDriveResume308Body(await readJsonSafe(initRes), total)
    if (initMeta.sliceSize != null) effectiveChunk = initMeta.sliceSize
  }
  let finalId: string | undefined

  let offset = 0
  while (offset < total) {
    assertNotAborted(opts.signal)
    const end = Math.min(offset + effectiveChunk, total) - 1
    const chunk = data.subarray(offset, end + 1)
    const putHeaders: Record<string, string> = {
      'Content-Type': 'application/octet-stream',
      'Content-Length': String(chunk.length),
      'Content-Range': `bytes ${offset}-${end}/${total}`,
      ...(sendAuth ? { Authorization: `Bearer ${token}` } : {}),
    }
    const putRes = await requestWithRetry(
      uploadUrl,
      {
        method: 'PUT',
        headers: putHeaders,
        body: new Uint8Array(chunk),
        redirect: 'manual',
      },
      opts.fetchFn,
      opts.baseDelayMs,
      opts.proxyUrl,
      opts.signal,
    )
    const isFinal = end === total - 1
    if (isFinal) {
      if (putRes.ok) {
        const meta = await readJsonSafe(putRes)
        if (typeof meta.id === 'string' && meta.id !== '') finalId = meta.id
      } else if (putRes.status === 308) {
        // 最后一片收到 308（服务端正在异步合片）：按 processTime 轮询 `Content-Range: bytes */<total>` 直至返回 2xx
        let pollInfo = parseHwDriveResume308Body(await readJsonSafe(putRes), total)
        let finalized = false
        for (let poll = 0; poll < HWDRIVE_MAX_FINALIZE_POLLS; poll += 1) {
          assertNotAborted(opts.signal)
          const waitMs = opts.baseDelayMs === 0 ? 0 : pollInfo.processTimeMs
          await sleepAbortable(waitMs, opts.signal)
          assertNotAborted(opts.signal)
          const statusRes = await requestWithRetry(
            uploadUrl,
            {
              method: 'PUT',
              headers: {
                'Content-Length': '0',
                'Content-Range': `bytes */${total}`,
                ...(sendAuth ? { Authorization: `Bearer ${token}` } : {}),
              },
              redirect: 'manual',
            },
            opts.fetchFn,
            opts.baseDelayMs,
            opts.proxyUrl,
            opts.signal,
          )
          if (statusRes.ok) {
            const meta = await readJsonSafe(statusRes)
            if (typeof meta.id === 'string' && meta.id !== '') finalId = meta.id
            finalized = true
            break
          }
          if (statusRes.status === 308) {
            pollInfo = parseHwDriveResume308Body(await readJsonSafe(statusRes), total)
            continue
          }
          throw await formatHwDriveError(statusRes, `分片合片确认 ${remotePath} [${uploadHost}]`)
        }
        if (!finalized) {
          throw new CloudSyncError('华为云空间分片合片等待超时，请稍后重试', 'HWDRIVE_ERROR', 504)
        }
      } else {
        throw await formatHwDriveError(putRes, `分片上传完成阶段 ${remotePath} [${uploadHost}] (${offset}-${end}/${total})`)
      }
    } else if (putRes.status === 308) {
      if (!hasExplicitChunkSize) {
        const stepInfo = parseHwDriveResume308Body(await readJsonSafe(putRes), total)
        if (stepInfo.sliceSize != null) effectiveChunk = stepInfo.sliceSize
      }
    } else if (!putRes.ok) {
      throw await formatHwDriveError(putRes, `分片上传 ${remotePath} [${uploadHost}] (${offset}-${end}/${total})`)
    }
    offset = end + 1
  }

  return { status: 200, ...(finalId ? { id: finalId } : {}) }
}

/**
 * 上传文件到华为云空间（`applicationData` 容器）：
 *  - 目标目录已存在同名未回收文件 -> `PATCH` 原地覆盖更新（`<= 16 MiB` 走 `uploadType=content`，`> 16 MiB` 走 `uploadType=resume`）；
 *  - 目标文件不存在 -> `POST` 新建（`<= 16 MiB` 走 `uploadType=multipart`，`> 16 MiB` 走 `uploadType=resume`）。
 */
export async function hwDriveUploadFile(
  token: string,
  domain: string,
  remotePath: string,
  buf: Buffer | Uint8Array | string,
  opts: HwDriveRequestOptions = {},
): Promise<{ size: number; id?: string }> {
  assertNotAborted(opts.signal)
  const cleanDomain = normalizeHwDriveDomain(domain)
  const data = toBuffer(buf)
  const { folderSegments, fileName } = mapHwDriveRemotePath(remotePath)
  const parentId = await hwDriveEnsureFolderPath(token, cleanDomain, folderSegments, opts)
  const multipartLimit = opts.multipartLimit ?? HWDRIVE_MULTIPART_LIMIT
  const chunkSize = opts.chunkSize ?? HWDRIVE_RESUME_CHUNK_SIZE

  const found = await hwDriveFindChild(token, cleanDomain, parentId, fileName, {
    ...opts,
    preferFolder: false,
  })
  let existingId: string | null = found?.node.id ?? null

  if (existingId != null) {
    if (data.length <= multipartLimit) {
      const patchUrl = `https://${cleanDomain}/upload/drive/v1/files/${encodeURIComponent(existingId)}?uploadType=content&fields=id,size`
      const patchRes = await requestWithRetry(
        patchUrl,
        {
          method: 'PATCH',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/octet-stream',
          },
          body: new Uint8Array(data),
        },
        opts.fetchFn,
        opts.baseDelayMs,
        opts.proxyUrl,
        opts.signal,
      )
      if (patchRes.status === 404) {
        cacheInvalidateEntry(cleanDomain, parentId, fileName)
        existingId = null
      } else {
        if (!patchRes.ok) {
          throw await formatHwDriveError(patchRes, `更新文件 ${remotePath}`)
        }
        const meta = await readJsonSafe(patchRes)
        const id = typeof meta.id === 'string' && meta.id !== '' ? meta.id : existingId
        cacheSet(cleanDomain, parentId, fileName, { id, isFolder: false })
        return { size: data.length, id }
      }
    } else {
      const initUrl = `https://${cleanDomain}/upload/drive/v1/files/${encodeURIComponent(existingId)}?uploadType=resume&fields=id,size`
      const res = await hwDriveUploadResumable(token, initUrl, 'PATCH', {}, data, remotePath, chunkSize, opts)
      if (res.status === 404) {
        cacheInvalidateEntry(cleanDomain, parentId, fileName)
        existingId = null
      } else {
        const id = res.id ?? existingId
        cacheSet(cleanDomain, parentId, fileName, { id, isFolder: false })
        return { size: data.length, id }
      }
    }
  }

  // 新建文件
  const metadata = {
    fileName,
    parentFolder: [parentId],
    mimeType: 'application/octet-stream',
  }
  if (data.length <= multipartLimit) {
    const createUrl = `https://${cleanDomain}/upload/drive/v1/files?uploadType=multipart&autoRename=false&fields=id,size`
    const { boundary, body } = buildMultipartRelatedBody(metadata, data)
    const createRes = await requestWithRetry(
      createUrl,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': `multipart/related; boundary=${boundary}`,
        },
        body: new Uint8Array(body),
      },
      opts.fetchFn,
      opts.baseDelayMs,
      opts.proxyUrl,
      opts.signal,
    )
    if (!createRes.ok) {
      throw await formatHwDriveError(createRes, `上传文件 ${remotePath}`)
    }
    const meta = await readJsonSafe(createRes)
    const id = typeof meta.id === 'string' && meta.id !== '' ? meta.id : undefined
    if (id != null) {
      cacheSet(cleanDomain, parentId, fileName, { id, isFolder: false })
    }
    return { size: data.length, ...(id ? { id } : {}) }
  }

  const initUrl = `https://${cleanDomain}/upload/drive/v1/files?uploadType=resume&autoRename=false&fields=id,size`
  const res = await hwDriveUploadResumable(token, initUrl, 'POST', metadata, data, remotePath, chunkSize, opts)
  if (res.id != null) {
    cacheSet(cleanDomain, parentId, fileName, { id: res.id, isFolder: false })
  }
  return { size: data.length, ...(res.id ? { id: res.id } : {}) }
}

/** 下载华为云空间文件；目录或文件不存在（或 404）返回 `null` */
export async function hwDriveDownloadFile(
  token: string,
  domain: string,
  remotePath: string,
  opts: HwDriveRequestOptions = {},
): Promise<Buffer | null> {
  assertNotAborted(opts.signal)
  const cleanDomain = normalizeHwDriveDomain(domain)
  const { folderSegments, fileName } = mapHwDriveRemotePath(remotePath)

  const attemptDownload = async (bypassCache: boolean): Promise<{ found: boolean; retryableMiss?: boolean; data: Buffer | null }> => {
    const parentId = await hwDriveResolveFolderPath(token, cleanDomain, folderSegments, { ...opts, bypassCache })
    if (parentId == null) return { found: false, data: null }
    const hit = await hwDriveFindChild(token, cleanDomain, parentId, fileName, {
      ...opts,
      preferFolder: false,
      bypassCache,
    })
    if (hit == null) return { found: false, data: null }

    const url = `https://${cleanDomain}/drive/v1/files/${encodeURIComponent(hit.node.id)}?form=content`
    const res = await requestWithRetry(
      url,
      {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}` },
      },
      opts.fetchFn,
      opts.baseDelayMs,
      opts.proxyUrl,
      opts.signal,
    )
    if (res.status === 404) {
      cacheInvalidateEntry(cleanDomain, parentId, fileName)
      return { found: false, retryableMiss: hit.fromCache, data: null }
    }
    if (!res.ok) {
      throw await formatHwDriveError(res, `下载文件 ${remotePath}`)
    }
    const ab = await res.arrayBuffer()
    assertNotAborted(opts.signal)
    return { found: true, data: Buffer.from(ab) }
  }

  const first = await attemptDownload(false)
  if (first.found) return first.data
  if (first.retryableMiss) {
    const second = await attemptDownload(true)
    return second.data
  }
  return null
}

/** 删除华为云空间文件或目录；不存在（或 404）返回 `false`，删除成功并失效相关缓存返回 `true` */
export async function hwDriveDeleteFile(
  token: string,
  domain: string,
  remotePath: string,
  opts: HwDriveRequestOptions = {},
): Promise<boolean> {
  assertNotAborted(opts.signal)
  const cleanDomain = normalizeHwDriveDomain(domain)
  const { folderSegments, fileName } = mapHwDriveRemotePath(remotePath)
  const parentId = await hwDriveResolveFolderPath(token, cleanDomain, folderSegments, opts)
  if (parentId == null) return false

  const hit = await hwDriveFindChild(token, cleanDomain, parentId, fileName, opts)
  if (hit == null) return false

  const url = `https://${cleanDomain}/drive/v1/files/${encodeURIComponent(hit.node.id)}`
  const res = await requestWithRetry(
    url,
    {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    },
    opts.fetchFn,
    opts.baseDelayMs,
    opts.proxyUrl,
    opts.signal,
  )
  cacheInvalidateEntry(cleanDomain, parentId, fileName)
  if (res.status === 404) return false
  if (!res.ok) {
    throw await formatHwDriveError(res, `删除远端对象 ${remotePath}`)
  }
  return true
}

/** 列举华为云空间目录直接子项并映射为 `RemoteDriveItem[]`；目录不存在返回 `null` */
export async function hwDriveListFolder(
  token: string,
  domain: string,
  remotePath: string,
  opts: HwDriveRequestOptions = {},
): Promise<RemoteDriveItem[] | null> {
  assertNotAborted(opts.signal)
  const cleanDomain = normalizeHwDriveDomain(domain)
  const segments = splitValidatedRemotePath(remotePath)
  const folderId = await hwDriveResolveFolderPath(token, cleanDomain, segments, opts)
  if (folderId == null) return null

  const children = await hwDriveListChildren(token, cleanDomain, folderId, opts)
  return children.map((f): RemoteDriveItem => ({
    name: f.fileName,
    id: f.id,
    isFolder: f.mimeType === HWDRIVE_FOLDER_MIME,
    size: f.size,
    ...(f.editedTime != null ? { lastModifiedDateTime: f.editedTime } : {}),
  }))
}

/**
 * 轻量重命名华为云空间目录（单次 `PATCH /drive/v1/files/{id}`，零文件重传）：
 *  - 旧目录不存在 -> `{ ok: true, skipped: true, reason: 'remote_not_found' }`；
 *  - 同父目录下已存在同名目标 -> `{ ok: false, conflict: true, error: '云端已存在同名目录，请前往云同步检查' }`；
 *  - 改名成功 -> 清理旧缓存并返回 `{ ok: true, renamed: true }`。
 */
export async function hwDriveRenameFolder(
  token: string,
  domain: string,
  oldDirPath: string,
  newDirPath: string,
  opts: HwDriveRequestOptions = {},
): Promise<HwDriveRenameFolderResult> {
  assertNotAborted(opts.signal)
  const cleanDomain = normalizeHwDriveDomain(domain)
  const oldSegs = splitValidatedRemotePath(oldDirPath)
  const newSegs = splitValidatedRemotePath(newDirPath)
  const oldName = oldSegs[oldSegs.length - 1] ?? ''
  const newName = newSegs[newSegs.length - 1] ?? ''
  if (oldName === '' || newName === '') {
    throw new CloudSyncError('目标目录名称不能为空', 'INVALID_REMOTE_PATH', 400)
  }

  const parentId = await hwDriveResolveFolderPath(token, cleanDomain, oldSegs.slice(0, -1), opts)
  if (parentId == null) {
    return { ok: true, skipped: true, reason: 'remote_not_found' }
  }

  const siblings = await hwDriveListChildren(token, cleanDomain, parentId, opts)
  const oldItem = siblings.find((c) => c.fileName === oldName)
  if (oldItem == null) {
    cacheInvalidateEntry(cleanDomain, parentId, oldName)
    return { ok: true, skipped: true, reason: 'remote_not_found' }
  }

  const conflictItem = siblings.find((c) => c.fileName === newName && c.id !== oldItem.id)
  if (conflictItem != null) {
    return { ok: false, conflict: true, error: '云端已存在同名目录，请前往云同步检查' }
  }

  const patchUrl = `https://${cleanDomain}/drive/v1/files/${encodeURIComponent(oldItem.id)}?fields=id,fileName`
  const res = await requestWithRetry(
    patchUrl,
    {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json; charset=UTF-8',
      },
      body: JSON.stringify({ fileName: newName }),
    },
    opts.fetchFn,
    opts.baseDelayMs,
    opts.proxyUrl,
    opts.signal,
  )
  if (res.status === 404) {
    cacheInvalidateEntry(cleanDomain, parentId, oldName)
    return { ok: true, skipped: true, reason: 'remote_not_found' }
  }
  if (res.status === 409) {
    return { ok: false, conflict: true, error: '云端已存在同名目录，请前往云同步检查' }
  }
  if (!res.ok) {
    throw await formatHwDriveError(res, '华为云空间目录重命名')
  }

  // 清除旧名键（保留节点 ID 下子项缓存，避免不必要失效），并写入新名映射
  idCache.delete(idCacheKey(cleanDomain, parentId, oldName))
  cacheSet(cleanDomain, parentId, newName, { id: oldItem.id, isFolder: oldItem.mimeType === HWDRIVE_FOLDER_MIME })
  return { ok: true, renamed: true }
}
