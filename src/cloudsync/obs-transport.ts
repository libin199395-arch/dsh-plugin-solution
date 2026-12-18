/**
 * 华为云 OBS 纯 TypeScript REST API 与 OBS V2 签名传输实现（adapter 层，零第三方依赖）。
 *
 * 严格对齐华为云 OBS 原生 REST API 与 `huaweicloud-sdk-nodejs-obs` 签名规范：
 *  - Virtual-Hosted-Style：`https://<bucket>.<endpoint>/<encodedKey>`；
 *  - `Authorization: OBS <AccessKeyId>:<HMAC-SHA1-Base64>`；
 *  - 全部 HTTP 请求复用 `auth-transport.ts` 的 `requestWithRetry`（Keep-Alive、代理隧道、429/5xx 退避重试与 AbortSignal）。
 */
import { createHash, createHmac } from 'node:crypto'
import {
  assertNotAborted,
  CloudSyncError,
  type FetchFn,
  normalizeObsEndpoint,
  type ObsAuthConfig,
  type RemoteDriveItem,
  requestWithRetry,
  runWithConcurrency,
  validateObsBucket,
} from './auth-transport.js'

export { normalizeObsEndpoint, type ObsAuthConfig, validateObsBucket }

/** 华为云 OBS 单次 PUT 直传上限（32 MiB）；超出则走三步 Multipart Upload */
export const OBS_SIMPLE_UPLOAD_LIMIT = 32 * 1024 * 1024
/** 华为云 OBS 分片上传默认分片大小（16 MiB） */
export const OBS_PART_SIZE = 16 * 1024 * 1024

const OBS_DELETE_BATCH_LIMIT = 1000
const OBS_COPY_CONCURRENCY = 8

/** 华为云 OBS V2 签名子资源白名单（严禁将 prefix/delimiter/marker/max-keys 等非子资源纳入 CanonicalizedResource） */
const OBS_SUBRESOURCES = new Set<string>([
  'CDNNotifyConfiguration',
  'acl',
  'append',
  'attname',
  'backtosource',
  'cors',
  'customdomain',
  'delete',
  'deletebucket',
  'directcoldaccess',
  'encryption',
  'inventory',
  'length',
  'lifecycle',
  'location',
  'logging',
  'metadata',
  'mirrorBackToSource',
  'modify',
  'name',
  'notification',
  'orchestration',
  'partNumber',
  'policy',
  'position',
  'quota',
  'rename',
  'replication',
  'response-cache-control',
  'response-content-disposition',
  'response-content-encoding',
  'response-content-language',
  'response-content-type',
  'response-expires',
  'restore',
  'storageClass',
  'storagePolicy',
  'storageinfo',
  'tagging',
  'torrent',
  'truncate',
  'uploadId',
  'uploads',
  'versionId',
  'versioning',
  'versions',
  'website',
  'x-image-process',
  'x-image-save-bucket',
  'x-image-save-object',
  'x-obs-security-token',
])

const OBS_ERROR_HINTS: Record<string, string> = {
  InvalidAccessKeyId: '华为云 OBS Access Key ID 无效或不存在，请检查凭据配置',
  SignatureDoesNotMatch: '华为云 OBS 签名校验失败，请检查 Secret Access Key 是否正确',
  AccessDenied: '无权访问该华为云 OBS 桶或对象，请检查 IAM 权限或桶策略',
  NoSuchBucket: '指定的华为云 OBS 桶不存在，请检查桶名与区域 Endpoint 是否匹配',
  RequestTimeTooSkewed: '本机系统时间与华为云 OBS 服务器偏差过大，请校准系统时间后重试',
}

/* ============================================================================
 * 类型定义
 * ============================================================================ */

export interface ObsMetricsEvent {
  op: 'upload' | 'download' | 'list' | 'delete' | 'copy' | 'verify'
  reqClass: 'read' | 'write'
  requests: number
  egressBytes: number
  ingressBytes: number
}

export interface ObsRequestOptions {
  fetchFn?: FetchFn
  proxyUrl?: string
  baseDelayMs?: number
  signal?: AbortSignal
  /** 仅用于单测覆盖分片大小（默认 OBS_PART_SIZE = 16 MiB） */
  partSize?: number
  /** 仅用于单测覆盖直传上限（默认 OBS_SIMPLE_UPLOAD_LIMIT = 32 MiB） */
  simpleUploadLimit?: number
  /** 可选流量与请求指标回调（收到真实 HTTP 响应后触发，内部异常静默忽略） */
  onMetrics?: (ev: ObsMetricsEvent) => void
}

export interface SignObsRequestInput {
  method: string
  bucket: string
  endpoint: string
  accessKeyId: string
  secretAccessKey: string
  objectKey?: string
  encodedObjectKey?: string
  query?: Record<string, string | number | boolean | null | undefined>
  headers?: Record<string, string | string[]>
  date?: string
}

export interface SignedObsRequest {
  url: string
  headers: Record<string, string>
  stringToSign: string
  canonicalizedHeaders: string
  canonicalizedResource: string
  authorization: string
  date: string
}

export interface ParsedObsError {
  obsCode: string
  obsMessage: string
  message: string
  errorCode: 'CLOUD_AUTH_EXPIRED' | 'OBS_ERROR'
  status: number
}

export interface ObsListObjectItem {
  key: string
  size: number
  lastModified?: string
}

export interface ObsCommonPrefixItem {
  prefix: string
}

export interface ObsListObjectsResult {
  isTruncated: boolean
  nextMarker: string
  contents: ObsListObjectItem[]
  commonPrefixes: ObsCommonPrefixItem[]
}

export interface ObsRenamePrefixResult {
  ok: boolean
  renamed?: boolean
  skipped?: boolean
  reason?: 'remote_not_found'
  conflict?: boolean
  error?: string
}

export type ObsConditionalDownloadResult =
  | { status: 'ok'; data: Buffer; etag?: string }
  | { status: 'not_modified'; etag?: string }
  | { status: 'not_found' }

/* ============================================================================
 * RFC 3986 路径编码纯函数
 * ============================================================================ */

/** 严格按 RFC 3986 编码单个路径段或查询值（补充转义 `! ' ( ) *`） */
export function encodeObsSegment(seg: string): string {
  return encodeURIComponent(seg).replace(
    /[!'()*]/g,
    (ch) => '%' + ch.charCodeAt(0).toString(16).toUpperCase(),
  )
}

/** 归一化 OBS 对象键（反斜杠转 `/`、去首尾 `/`）并逐段按 RFC 3986 编码，保留段间 `/` */
export function encodeObsObjectKey(key: string): string {
  const clean = String(key ?? '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
  if (clean === '') return ''
  const segs = clean.split('/').filter((s) => s !== '')
  const encoded: string[] = []
  for (const seg of segs) {
    if (seg === '.' || seg === '..' || seg.includes('\0')) {
      throw new CloudSyncError('非法远端对象路径段：' + key, 'INVALID_REMOTE_PATH', 400)
    }
    encoded.push(encodeObsSegment(seg))
  }
  return encoded.join('/')
}

function normalizeObsPrefix(raw: string): string {
  const clean = String(raw ?? '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
  if (clean === '') return ''
  const segs = clean.split('/').filter((s) => s !== '')
  for (const seg of segs) {
    if (seg === '.' || seg === '..' || seg.includes('\0')) {
      throw new CloudSyncError('非法远端目录前缀：' + raw, 'INVALID_REMOTE_PATH', 400)
    }
  }
  return segs.join('/') + '/'
}

/* ============================================================================
 * OBS 原生 V2 签名纯函数
 * ============================================================================ */

function asciiCompare(a: string, b: string): number {
  return a < b ? -1 : (a > b ? 1 : 0)
}

/**
 * 构造华为云 OBS V2 签名请求（Virtual-Hosted-Style）：
 *  - `StringToSign = METHOD + "\n" + contentMd5 + "\n" + contentType + "\n" + date + "\n" + canonicalizedHeaders + canonicalizedResource`
 *  - `Authorization: OBS <accessKeyId>:<HMAC-SHA1-Base64>`
 */
export function signObsRequest(input: SignObsRequestInput): SignedObsRequest {
  const method = String(input.method || 'GET').trim().toUpperCase()
  const bucket = validateObsBucket(input.bucket)
  const endpoint = normalizeObsEndpoint(input.endpoint)
  const encodedKey = input.encodedObjectKey !== undefined
    ? input.encodedObjectKey.replace(/^\/+/, '')
    : encodeObsObjectKey(input.objectKey ?? '')

  const date = (input.date ?? '').trim() || new Date().toUTCString()

  const outHeaders: Record<string, string> = {}
  const outHeaderKeyByLower = new Map<string, string>()
  let contentMd5 = ''
  let contentType = ''
  let hasXObsDate = false
  const xObsMap = new Map<string, string[]>()

  if (input.headers != null) {
    for (const [rawKey, rawVal] of Object.entries(input.headers)) {
      const k = rawKey.trim()
      if (k === '') continue
      const lk = k.toLowerCase()
      const vals = (Array.isArray(rawVal) ? rawVal : [rawVal]).map((v) => String(v).trim())
      const joined = vals.join(',')
      if (lk === 'content-md5') contentMd5 = joined
      else if (lk === 'content-type') contentType = joined
      else if (lk === 'x-obs-date') hasXObsDate = true

      if (lk.startsWith('x-obs-')) {
        const list = xObsMap.get(lk)
        if (list != null) list.push(...vals)
        else xObsMap.set(lk, [...vals])
      }

      const existingKey = outHeaderKeyByLower.get(lk)
      if (existingKey !== undefined) {
        outHeaders[existingKey] = `${outHeaders[existingKey]},${joined}`
      } else {
        outHeaderKeyByLower.set(lk, k)
        outHeaders[k] = joined
      }
    }
  }

  const sortedXObsKeys = [...xObsMap.keys()].sort(asciiCompare)
  let canonicalizedHeaders = ''
  for (const k of sortedXObsKeys) {
    const vals = xObsMap.get(k) ?? []
    canonicalizedHeaders += `${k}:${vals.join(',')}\n`
  }

  // CanonicalizedResource：仅拼接 OBS 子资源白名单参数，按参数名 ASCII 升序
  const subresourceEntries: Array<[string, string]> = []
  const queryParts: string[] = []
  if (input.query != null) {
    for (const [k, rawVal] of Object.entries(input.query)) {
      if (rawVal === undefined || rawVal === null) continue
      const strVal = rawVal === true ? '' : (rawVal === false ? 'false' : String(rawVal))
      if (strVal === '') {
        queryParts.push(encodeObsSegment(k))
      } else {
        queryParts.push(`${encodeObsSegment(k)}=${encodeObsSegment(strVal)}`)
      }
      if (OBS_SUBRESOURCES.has(k)) {
        subresourceEntries.push([k, strVal])
      }
    }
  }
  subresourceEntries.sort((a, b) => asciiCompare(a[0], b[0]))

  let canonicalizedResource = `/${bucket}/${encodedKey}`
  if (subresourceEntries.length > 0) {
    const subQuery = subresourceEntries
      .map(([k, v]) => (v === '' ? k : `${k}=${v}`))
      .join('&')
    canonicalizedResource += `?${subQuery}`
  }

  const dateForSign = hasXObsDate ? '' : date
  const stringToSign = `${method}\n${contentMd5}\n${contentType}\n${dateForSign}\n${canonicalizedHeaders}${canonicalizedResource}`
  const signature = createHmac('sha1', input.secretAccessKey)
    .update(stringToSign, 'utf8')
    .digest('base64')
  const authorization = `OBS ${input.accessKeyId}:${signature}`

  if (!hasXObsDate && !Object.keys(outHeaders).some((k) => k.toLowerCase() === 'date')) {
    outHeaders.Date = date
  }
  outHeaders.Authorization = authorization

  const baseUrl = `https://${bucket}.${endpoint}/${encodedKey}`
  const url = queryParts.length > 0 ? `${baseUrl}?${queryParts.join('&')}` : baseUrl

  return {
    url,
    headers: outHeaders,
    stringToSign,
    canonicalizedHeaders,
    canonicalizedResource,
    authorization,
    date,
  }
}

/* ============================================================================
 * 纯 TS XML 编解码与错误解析
 * ============================================================================ */

export function escapeXml(str: string): string {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

/** 单遍解码标准 XML 命名实体与十进制/十六进制数字字符引用，避免二次反转义 */
export function unescapeXml(str: string): string {
  return String(str ?? '').replace(
    /&(?:#(\d+)|#x([0-9a-fA-F]+)|([a-zA-Z]+));/g,
    (match, dec: string | undefined, hex: string | undefined, named: string | undefined) => {
      if (dec !== undefined) {
        const cp = Number.parseInt(dec, 10)
        return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : match
      }
      if (hex !== undefined) {
        const cp = Number.parseInt(hex, 16)
        return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : match
      }
      switch (named) {
        case 'amp': return '&'
        case 'lt': return '<'
        case 'gt': return '>'
        case 'quot': return '"'
        case 'apos': return '\''
        default: return match
      }
    },
  )
}

function extractXmlTag(xml: string, tag: string): string {
  const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, 'i')
  const m = re.exec(xml)
  return m != null ? unescapeXml(m[1]) : ''
}

function hasObsXmlError(xml: string): boolean {
  return /<Error(?:\s[^>]*)?>[\s\S]*?<\/Error>/i.test(xml)
}

/** 解析华为云 OBS 错误响应 XML 并映射常见错误码为中文诊断消息 */
export function parseObsErrorXml(bodyText: string, status: number): ParsedObsError {
  const text = String(bodyText ?? '')
  const errBlockMatch = /<Error(?:\s[^>]*)?>([\s\S]*?)<\/Error>/i.exec(text)
  const scope = errBlockMatch != null ? errBlockMatch[1] : text
  const obsCode = extractXmlTag(scope, 'Code').trim()
  const obsMessage = extractXmlTag(scope, 'Message').trim()
  const errorCode: 'CLOUD_AUTH_EXPIRED' | 'OBS_ERROR' =
    status === 401 || status === 403 ? 'CLOUD_AUTH_EXPIRED' : 'OBS_ERROR'

  const hint = obsCode !== '' ? OBS_ERROR_HINTS[obsCode] : undefined
  let message: string
  if (hint != null) {
    message = `${hint}（${obsCode}）`
  } else if (obsCode !== '' && obsMessage !== '') {
    message = `华为云 OBS 返回错误（${obsCode}: ${obsMessage}）`
  } else if (obsCode !== '') {
    message = `华为云 OBS 返回错误（${obsCode}，HTTP ${status}）`
  } else if (obsMessage !== '') {
    message = `华为云 OBS 返回错误（HTTP ${status}: ${obsMessage}）`
  } else {
    const snippet = text.trim().slice(0, 200)
    message = snippet !== ''
      ? `华为云 OBS 请求失败（HTTP ${status}: ${snippet}）`
      : `华为云 OBS 请求失败（HTTP ${status}）`
  }

  return {
    obsCode,
    obsMessage,
    message,
    errorCode,
    status,
  }
}

function toObsCloudSyncError(bodyText: string, status: number, action: string): CloudSyncError {
  const parsed = parseObsErrorXml(bodyText, status)
  const msg = parsed.obsCode !== '' && OBS_ERROR_HINTS[parsed.obsCode] != null
    ? parsed.message
    : `${action}失败：${parsed.message}`
  return new CloudSyncError(msg, parsed.errorCode, parsed.status)
}

/** 解析 `<ListBucketResult>` XML（不依赖 `encoding-type=url`，完整保留 `+` 等字符） */
export function parseObsListObjectsXml(xml: string): ObsListObjectsResult {
  const text = String(xml ?? '')
  const isTruncated = extractXmlTag(text, 'IsTruncated').trim().toLowerCase() === 'true'
  const nextMarker = extractXmlTag(text, 'NextMarker')

  const contents: ObsListObjectItem[] = []
  const contentsRe = /<Contents(?:\s[^>]*)?>([\s\S]*?)<\/Contents>/gi
  let cm: RegExpExecArray | null
  while ((cm = contentsRe.exec(text)) != null) {
    const block = cm[1]
    const key = extractXmlTag(block, 'Key')
    if (key === '') continue
    const sizeRaw = extractXmlTag(block, 'Size').trim()
    const sizeNum = Number(sizeRaw)
    const lastModified = extractXmlTag(block, 'LastModified').trim()
    contents.push({
      key,
      size: Number.isFinite(sizeNum) ? sizeNum : 0,
      ...(lastModified !== '' ? { lastModified } : {}),
    })
  }

  const commonPrefixes: ObsCommonPrefixItem[] = []
  const cpRe = /<CommonPrefixes(?:\s[^>]*)?>([\s\S]*?)<\/CommonPrefixes>/gi
  let cpm: RegExpExecArray | null
  while ((cpm = cpRe.exec(text)) != null) {
    const block = cpm[1]
    const prefixRe = /<Prefix(?:\s[^>]*)?>([\s\S]*?)<\/Prefix>/gi
    let pm: RegExpExecArray | null
    while ((pm = prefixRe.exec(block)) != null) {
      const prefix = unescapeXml(pm[1])
      if (prefix !== '') commonPrefixes.push({ prefix })
    }
  }

  return {
    isTruncated,
    nextMarker,
    contents,
    commonPrefixes,
  }
}

/** 构造批量删除 `<Delete>` XML 并计算 Base64 `Content-MD5` */
export function buildObsDeleteXml(keys: string[]): { xmlBuf: Buffer; contentMd5: string } {
  const objects = keys
    .map((k) => `<Object><Key>${escapeXml(k)}</Key></Object>`)
    .join('')
  const xml = `<?xml version="1.0" encoding="UTF-8"?><Delete><Quiet>true</Quiet>${objects}</Delete>`
  const xmlBuf = Buffer.from(xml, 'utf8')
  const contentMd5 = createHash('md5').update(xmlBuf).digest('base64')
  return { xmlBuf, contentMd5 }
}

/** 从 InitiateMultipartUpload 响应 XML 中解析 `<UploadId>` */
export function parseObsUploadIdXml(xml: string): string {
  const uploadId = extractXmlTag(String(xml ?? ''), 'UploadId').trim()
  if (uploadId === '') {
    throw new CloudSyncError('华为云 OBS 初始化分片上传响应缺少 UploadId', 'OBS_ERROR', 502)
  }
  return uploadId
}

/** 构造 CompleteMultipartUpload 合并分片 XML */
export function buildObsCompleteMultipartXml(parts: Array<{ partNumber: number; etag: string }>): Buffer {
  const sorted = [...parts].sort((a, b) => a.partNumber - b.partNumber)
  const items = sorted
    .map((p) => `<Part><PartNumber>${p.partNumber}</PartNumber><ETag>${escapeXml(p.etag)}</ETag></Part>`)
    .join('')
  const xml = `<?xml version="1.0" encoding="UTF-8"?><CompleteMultipartUpload>${items}</CompleteMultipartUpload>`
  return Buffer.from(xml, 'utf8')
}

/* ============================================================================
 * 内部签名请求发送封装
 * ============================================================================ */

async function sendSignedObsRequest(
  obs: ObsAuthConfig,
  req: {
    method: string
    objectKey?: string
    encodedObjectKey?: string
    query?: Record<string, string | number | boolean | null | undefined>
    headers?: Record<string, string | string[]>
    body?: Uint8Array | Buffer | string | null
  },
  opts: ObsRequestOptions = {},
): Promise<Response> {
  assertNotAborted(opts.signal)
  const signed = signObsRequest({
    method: req.method,
    bucket: obs.bucket,
    endpoint: obs.endpoint,
    accessKeyId: obs.accessKeyId,
    secretAccessKey: obs.secretAccessKey,
    objectKey: req.objectKey,
    encodedObjectKey: req.encodedObjectKey,
    query: req.query,
    headers: req.headers,
  })
  const init: RequestInit = {
    method: req.method.toUpperCase(),
    headers: signed.headers,
  }
  if (req.body !== undefined && req.body !== null) {
    init.body = typeof req.body === 'string' ? req.body : new Uint8Array(req.body)
  }
  return requestWithRetry(signed.url, init, opts.fetchFn, opts.baseDelayMs, opts.proxyUrl, opts.signal)
}

function emitObsMetrics(opts: ObsRequestOptions, ev: ObsMetricsEvent): void {
  if (typeof opts.onMetrics !== 'function') return
  try {
    opts.onMetrics(ev)
  } catch {
    // 记账回调异常绝不影响云同步主流程
  }
}

/* ============================================================================
 * OBS 远端操作原语
 * ============================================================================ */

/** 连通性测试：发送 `GET https://<bucket>.<endpoint>/?max-keys=1` 验证桶存在、签名有效与读权限 */
export async function verifyObsConnection(
  obs: ObsAuthConfig,
  opts: ObsRequestOptions = {},
): Promise<void> {
  const res = await sendSignedObsRequest(obs, {
    method: 'GET',
    objectKey: '',
    query: { 'max-keys': 1 },
  }, opts)
  const text = await res.text()
  emitObsMetrics(opts, {
    op: 'verify',
    reqClass: 'read',
    requests: 1,
    egressBytes: Buffer.byteLength(text, 'utf8'),
    ingressBytes: 0,
  })
  if (!res.ok || hasObsXmlError(text)) {
    throw toObsCloudSyncError(text, res.ok ? 502 : res.status, '连接华为云 OBS')
  }
}

/**
 * 上传文件到华为云 OBS：
 *  - `<= 32 MiB`：单次 `PUT /<encodedKey>` 直传；
 *  - `> 32 MiB`：三步 Multipart Upload（异常/取消时尽力 `DELETE ?uploadId` 清理残留分片）。
 */
export async function obsUploadFile(
  obs: ObsAuthConfig,
  remotePath: string,
  buf: Buffer | Uint8Array | string,
  opts: ObsRequestOptions = {},
): Promise<{ size: number; etag?: string }> {
  assertNotAborted(opts.signal)
  const data = Buffer.isBuffer(buf)
    ? buf
    : (buf instanceof Uint8Array ? Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength) : Buffer.from(buf, 'utf8'))
  const encodedKey = encodeObsObjectKey(remotePath)
  if (encodedKey === '') {
    throw new CloudSyncError('上传路径不能为空', 'INVALID_REMOTE_PATH', 400)
  }

  const simpleLimit = opts.simpleUploadLimit ?? OBS_SIMPLE_UPLOAD_LIMIT
  if (data.length <= simpleLimit) {
    const headers: Record<string, string> = {
      'Content-Type': 'application/octet-stream',
      ...(data.length === 0 ? { 'Content-Length': '0' } : {}),
    }
    const res = await sendSignedObsRequest(obs, {
      method: 'PUT',
      encodedObjectKey: encodedKey,
      headers,
      body: new Uint8Array(data),
    }, opts)
    if (!res.ok) {
      const errText = await res.text()
      emitObsMetrics(opts, {
        op: 'upload',
        reqClass: 'write',
        requests: 1,
        egressBytes: Buffer.byteLength(errText, 'utf8'),
        ingressBytes: data.length,
      })
      throw toObsCloudSyncError(errText, res.status, `上传对象 ${remotePath}`)
    }
    emitObsMetrics(opts, {
      op: 'upload',
      reqClass: 'write',
      requests: 1,
      egressBytes: 0,
      ingressBytes: data.length,
    })
    const etag = res.headers.get('etag')?.trim()
    return { size: data.length, ...(etag ? { etag } : {}) }
  }

  // > 32 MiB：三步 Multipart Upload
  const partSize = Math.max(1, opts.partSize ?? OBS_PART_SIZE)
  const initRes = await sendSignedObsRequest(obs, {
    method: 'POST',
    encodedObjectKey: encodedKey,
    query: { uploads: '' },
    headers: {
      'Content-Type': 'application/octet-stream',
      'Content-Length': '0',
    },
  }, opts)
  const initText = await initRes.text()
  emitObsMetrics(opts, {
    op: 'upload',
    reqClass: 'write',
    requests: 1,
    egressBytes: Buffer.byteLength(initText, 'utf8'),
    ingressBytes: 0,
  })
  if (!initRes.ok || hasObsXmlError(initText)) {
    throw toObsCloudSyncError(initText, initRes.ok ? 502 : initRes.status, `初始化分片上传 ${remotePath}`)
  }
  const uploadId = parseObsUploadIdXml(initText)

  try {
    const parts: Array<{ partNumber: number; etag: string }> = []
    let partNumber = 1
    for (let offset = 0; offset < data.length; offset += partSize) {
      assertNotAborted(opts.signal)
      const chunk = data.subarray(offset, Math.min(offset + partSize, data.length))
      const putRes = await sendSignedObsRequest(obs, {
        method: 'PUT',
        encodedObjectKey: encodedKey,
        query: { partNumber, uploadId },
        headers: { 'Content-Type': 'application/octet-stream' },
        body: new Uint8Array(chunk),
      }, opts)
      if (!putRes.ok) {
        const errText = await putRes.text()
        emitObsMetrics(opts, {
          op: 'upload',
          reqClass: 'write',
          requests: 1,
          egressBytes: Buffer.byteLength(errText, 'utf8'),
          ingressBytes: chunk.length,
        })
        throw toObsCloudSyncError(errText, putRes.status, `分片上传 ${remotePath} (#${partNumber})`)
      }
      emitObsMetrics(opts, {
        op: 'upload',
        reqClass: 'write',
        requests: 1,
        egressBytes: 0,
        ingressBytes: chunk.length,
      })
      const etag = putRes.headers.get('etag')?.trim() ?? ''
      if (etag === '') {
        throw new CloudSyncError(`华为云 OBS 分片上传响应缺少 ETag：${remotePath} (#${partNumber})`, 'OBS_ERROR', 502)
      }
      parts.push({ partNumber, etag })
      partNumber += 1
    }

    assertNotAborted(opts.signal)
    const completeXml = buildObsCompleteMultipartXml(parts)
    const completeRes = await sendSignedObsRequest(obs, {
      method: 'POST',
      encodedObjectKey: encodedKey,
      query: { uploadId },
      headers: { 'Content-Type': 'application/xml' },
      body: new Uint8Array(completeXml),
    }, opts)
    const completeText = await completeRes.text()
    emitObsMetrics(opts, {
      op: 'upload',
      reqClass: 'write',
      requests: 1,
      egressBytes: Buffer.byteLength(completeText, 'utf8'),
      ingressBytes: completeXml.length,
    })
    if (!completeRes.ok || hasObsXmlError(completeText)) {
      throw toObsCloudSyncError(completeText, completeRes.ok ? 502 : completeRes.status, `合并分片 ${remotePath}`)
    }
    const finalEtag = extractXmlTag(completeText, 'ETag').trim() || completeRes.headers.get('etag')?.trim()
    return { size: data.length, ...(finalEtag ? { etag: finalEtag } : {}) }
  } catch (err) {
    // 尽力清理残留分片，不传已中止的 signal，清理异常不覆盖主错误
    try {
      await sendSignedObsRequest(obs, {
        method: 'DELETE',
        encodedObjectKey: encodedKey,
        query: { uploadId },
      }, { fetchFn: opts.fetchFn, proxyUrl: opts.proxyUrl, baseDelayMs: opts.baseDelayMs })
      emitObsMetrics(opts, {
        op: 'upload',
        reqClass: 'write',
        requests: 1,
        egressBytes: 0,
        ingressBytes: 0,
      })
    } catch { /* ignore cleanup error */ }
    throw err
  }
}

/**
 * 条件下载 OBS 对象（支持标准 HTTP `If-None-Match` / `304 Not Modified`）：
 *  - `304 Not Modified`：记 1 次读请求、0 字节流出流量，返回 `{ status: 'not_modified', etag }`；
 *  - `404 Not Found`：记 1 次读请求、0 字节流出流量，返回 `{ status: 'not_found' }`；
 *  - `2xx`：读取响应体并记录真实流出字节，返回 `{ status: 'ok', data, etag }`。
 */
export async function obsDownloadFileConditional(
  obs: ObsAuthConfig,
  remotePath: string,
  opts: ObsRequestOptions & { ifNoneMatch?: string } = {},
): Promise<ObsConditionalDownloadResult> {
  assertNotAborted(opts.signal)
  const encodedKey = encodeObsObjectKey(remotePath)
  if (encodedKey === '') return { status: 'not_found' }
  const ifNoneMatch = typeof opts.ifNoneMatch === 'string' ? opts.ifNoneMatch.trim() : ''
  const res = await sendSignedObsRequest(obs, {
    method: 'GET',
    encodedObjectKey: encodedKey,
    ...(ifNoneMatch !== '' ? { headers: { 'If-None-Match': ifNoneMatch } } : {}),
  }, opts)
  if (res.status === 304) {
    emitObsMetrics(opts, {
      op: 'download',
      reqClass: 'read',
      requests: 1,
      egressBytes: 0,
      ingressBytes: 0,
    })
    const etag = res.headers.get('etag')?.trim() || ifNoneMatch || undefined
    return { status: 'not_modified', ...(etag ? { etag } : {}) }
  }
  if (res.status === 404) {
    emitObsMetrics(opts, {
      op: 'download',
      reqClass: 'read',
      requests: 1,
      egressBytes: 0,
      ingressBytes: 0,
    })
    return { status: 'not_found' }
  }
  if (!res.ok) {
    const errText = await res.text()
    emitObsMetrics(opts, {
      op: 'download',
      reqClass: 'read',
      requests: 1,
      egressBytes: Buffer.byteLength(errText, 'utf8'),
      ingressBytes: 0,
    })
    throw toObsCloudSyncError(errText, res.status, `下载对象 ${remotePath}`)
  }
  const ab = await res.arrayBuffer()
  const outBuf = Buffer.from(ab)
  emitObsMetrics(opts, {
    op: 'download',
    reqClass: 'read',
    requests: 1,
    egressBytes: outBuf.length,
    ingressBytes: 0,
  })
  assertNotAborted(opts.signal)
  const etag = res.headers.get('etag')?.trim() || undefined
  return { status: 'ok', data: outBuf, ...(etag ? { etag } : {}) }
}

/** 下载 OBS 对象；404 返回 `null` */
export async function obsDownloadFile(
  obs: ObsAuthConfig,
  remotePath: string,
  opts: ObsRequestOptions = {},
): Promise<Buffer | null> {
  const res = await obsDownloadFileConditional(obs, remotePath, opts)
  return res.status === 'ok' ? res.data : null
}

/** 删除单个 OBS 对象；204/200 返回 `true`，404 返回 `false` */
export async function obsDeleteFile(
  obs: ObsAuthConfig,
  remotePath: string,
  opts: ObsRequestOptions = {},
): Promise<boolean> {
  assertNotAborted(opts.signal)
  const encodedKey = encodeObsObjectKey(remotePath)
  if (encodedKey === '') return false
  const res = await sendSignedObsRequest(obs, {
    method: 'DELETE',
    encodedObjectKey: encodedKey,
  }, opts)
  if (res.status === 404) {
    emitObsMetrics(opts, {
      op: 'delete',
      reqClass: 'write',
      requests: 1,
      egressBytes: 0,
      ingressBytes: 0,
    })
    return false
  }
  if (!res.ok) {
    const errText = await res.text()
    emitObsMetrics(opts, {
      op: 'delete',
      reqClass: 'write',
      requests: 1,
      egressBytes: Buffer.byteLength(errText, 'utf8'),
      ingressBytes: 0,
    })
    throw toObsCloudSyncError(errText, res.status, `删除对象 ${remotePath}`)
  }
  emitObsMetrics(opts, {
    op: 'delete',
    reqClass: 'write',
    requests: 1,
    egressBytes: 0,
    ingressBytes: 0,
  })
  return true
}

/** 按目录语义列举 OBS 前缀直接子项（`delimiter=/`、`max-keys=1000` 循环分页） */
export async function obsListFolder(
  obs: ObsAuthConfig,
  remotePath: string,
  opts: ObsRequestOptions = {},
): Promise<RemoteDriveItem[] | null> {
  assertNotAborted(opts.signal)
  const prefix = normalizeObsPrefix(remotePath)
  const items: RemoteDriveItem[] = []
  const seenFolders = new Set<string>()
  let marker = ''
  let first = true

  while (true) {
    assertNotAborted(opts.signal)
    const query: Record<string, string | number> = {
      delimiter: '/',
      'max-keys': 1000,
    }
    if (prefix !== '') query.prefix = prefix
    if (marker !== '') query.marker = marker

    const res = await sendSignedObsRequest(obs, {
      method: 'GET',
      objectKey: '',
      query,
    }, opts)
    if (res.status === 404) {
      emitObsMetrics(opts, {
        op: 'list',
        reqClass: 'read',
        requests: 1,
        egressBytes: 0,
        ingressBytes: 0,
      })
      return first ? null : items
    }
    const text = await res.text()
    emitObsMetrics(opts, {
      op: 'list',
      reqClass: 'read',
      requests: 1,
      egressBytes: Buffer.byteLength(text, 'utf8'),
      ingressBytes: 0,
    })
    if (!res.ok || hasObsXmlError(text)) {
      throw toObsCloudSyncError(text, res.ok ? 502 : res.status, `列举目录 ${remotePath}`)
    }
    first = false

    const parsed = parseObsListObjectsXml(text)
    for (const cp of parsed.commonPrefixes) {
      const stripped = prefix !== '' && cp.prefix.startsWith(prefix) ? cp.prefix.slice(prefix.length) : cp.prefix
      const name = stripped.replace(/\/+$/, '')
      if (name === '' || seenFolders.has(name)) continue
      seenFolders.add(name)
      items.push({ name, isFolder: true, size: 0 })
    }
    for (const obj of parsed.contents) {
      if (obj.key === prefix) continue
      const stripped = prefix !== '' && obj.key.startsWith(prefix) ? obj.key.slice(prefix.length) : obj.key
      if (stripped === '' || stripped.includes('/')) continue
      items.push({
        name: stripped,
        isFolder: false,
        size: obj.size,
        ...(obj.lastModified ? { lastModifiedDateTime: obj.lastModified } : {}),
      })
    }

    if (!parsed.isTruncated) break
    const lastKey = parsed.contents.length > 0 ? parsed.contents[parsed.contents.length - 1].key : ''
    const lastPrefix = parsed.commonPrefixes.length > 0 ? parsed.commonPrefixes[parsed.commonPrefixes.length - 1].prefix : ''
    const fallbackMarker = lastKey >= lastPrefix ? lastKey : lastPrefix
    const nextMarker = parsed.nextMarker || fallbackMarker
    if (nextMarker === '' || nextMarker === marker) break
    marker = nextMarker
  }

  return items
}

/** 不带 `delimiter` 循环列举指定前缀下全部对象条目（含 key 与 size） */
export async function obsListAllObjectsByPrefix(
  obs: ObsAuthConfig,
  prefix: string,
  opts: ObsRequestOptions = {},
): Promise<ObsListObjectItem[]> {
  assertNotAborted(opts.signal)
  const cleanPrefix = String(prefix ?? '').replace(/\\/g, '/').replace(/^\/+/, '')
  const objects: ObsListObjectItem[] = []
  let marker = ''

  while (true) {
    assertNotAborted(opts.signal)
    const query: Record<string, string | number> = { 'max-keys': 1000 }
    if (cleanPrefix !== '') query.prefix = cleanPrefix
    if (marker !== '') query.marker = marker

    const res = await sendSignedObsRequest(obs, {
      method: 'GET',
      objectKey: '',
      query,
    }, opts)
    if (res.status === 404) {
      emitObsMetrics(opts, {
        op: 'list',
        reqClass: 'read',
        requests: 1,
        egressBytes: 0,
        ingressBytes: 0,
      })
      return objects
    }
    const text = await res.text()
    emitObsMetrics(opts, {
      op: 'list',
      reqClass: 'read',
      requests: 1,
      egressBytes: Buffer.byteLength(text, 'utf8'),
      ingressBytes: 0,
    })
    if (!res.ok || hasObsXmlError(text)) {
      throw toObsCloudSyncError(text, res.ok ? 502 : res.status, `列举前缀对象 ${prefix}`)
    }

    const parsed = parseObsListObjectsXml(text)
    for (const item of parsed.contents) {
      objects.push(item)
    }

    if (!parsed.isTruncated) break
    const fallbackMarker = parsed.contents.length > 0 ? parsed.contents[parsed.contents.length - 1].key : ''
    const nextMarker = parsed.nextMarker || fallbackMarker
    if (nextMarker === '' || nextMarker === marker) break
    marker = nextMarker
  }

  return objects
}

/** 不带 `delimiter` 循环列举指定前缀下全部对象键 */
export async function obsListAllKeysByPrefix(
  obs: ObsAuthConfig,
  prefix: string,
  opts: ObsRequestOptions = {},
): Promise<string[]> {
  const objects = await obsListAllObjectsByPrefix(obs, prefix, opts)
  return objects.map((item) => item.key)
}

async function deleteObsKeysInBatches(
  obs: ObsAuthConfig,
  keys: string[],
  action: string,
  opts: ObsRequestOptions = {},
): Promise<void> {
  for (let i = 0; i < keys.length; i += OBS_DELETE_BATCH_LIMIT) {
    assertNotAborted(opts.signal)
    const batch = keys.slice(i, i + OBS_DELETE_BATCH_LIMIT)
    const { xmlBuf, contentMd5 } = buildObsDeleteXml(batch)
    const res = await sendSignedObsRequest(obs, {
      method: 'POST',
      objectKey: '',
      query: { delete: '' },
      headers: {
        'Content-Type': 'application/xml',
        'Content-MD5': contentMd5,
      },
      body: new Uint8Array(xmlBuf),
    }, opts)
    const text = await res.text()
    emitObsMetrics(opts, {
      op: 'delete',
      reqClass: 'write',
      requests: 1,
      egressBytes: Buffer.byteLength(text, 'utf8'),
      ingressBytes: xmlBuf.length,
    })
    if (!res.ok || hasObsXmlError(text)) {
      throw toObsCloudSyncError(text, res.ok ? 502 : res.status, action)
    }
  }
}

/** 批量删除指定目录前缀下全部对象；前缀下无对象返回 `false`，全部删除成功返回 `true` */
export async function obsDeletePrefix(
  obs: ObsAuthConfig,
  remoteDirPath: string,
  opts: ObsRequestOptions = {},
): Promise<boolean> {
  assertNotAborted(opts.signal)
  const prefix = normalizeObsPrefix(remoteDirPath)
  if (prefix === '') return false
  const keys = await obsListAllKeysByPrefix(obs, prefix, opts)
  if (keys.length === 0) return false
  await deleteObsKeysInBatches(obs, keys, `删除远端目录 ${remoteDirPath}`, opts)
  return true
}

/**
 * OBS 目录前缀重命名（先服务端并发拷贝，全部拷贝成功后再批量删旧，任意拷贝失败保留旧对象确保零数据丢失）：
 *  - 旧前缀下无对象：返回 `{ ok: true, skipped: true, reason: 'remote_not_found' }`；
 *  - 新前缀下已有对象：返回 `{ ok: false, conflict: true, error: '云端已存在同名目录，请前往云同步检查' }`。
 */
export async function obsRenamePrefix(
  obs: ObsAuthConfig,
  oldDirPath: string,
  newDirPath: string,
  opts: ObsRequestOptions = {},
): Promise<ObsRenamePrefixResult> {
  assertNotAborted(opts.signal)
  const oldPrefix = normalizeObsPrefix(oldDirPath)
  const newPrefix = normalizeObsPrefix(newDirPath)
  if (oldPrefix === '' || newPrefix === '') {
    throw new CloudSyncError('远端重命名目录路径不能为空', 'INVALID_REMOTE_PATH', 400)
  }

  const oldKeys = await obsListAllKeysByPrefix(obs, oldPrefix, opts)
  if (oldKeys.length === 0) {
    return { ok: true, skipped: true, reason: 'remote_not_found' }
  }

  // 检查目标前缀是否已有对象（max-keys=1）
  const checkRes = await sendSignedObsRequest(obs, {
    method: 'GET',
    objectKey: '',
    query: { prefix: newPrefix, 'max-keys': 1 },
  }, opts)
  const checkText = await checkRes.text()
  emitObsMetrics(opts, {
    op: 'list',
    reqClass: 'read',
    requests: 1,
    egressBytes: Buffer.byteLength(checkText, 'utf8'),
    ingressBytes: 0,
  })
  if (!checkRes.ok || hasObsXmlError(checkText)) {
    throw toObsCloudSyncError(checkText, checkRes.ok ? 502 : checkRes.status, `检查目标目录 ${newDirPath}`)
  }
  const checkParsed = parseObsListObjectsXml(checkText)
  if (checkParsed.contents.length > 0 || checkParsed.commonPrefixes.length > 0) {
    return { ok: false, conflict: true, error: '云端已存在同名目录，请前往云同步检查' }
  }

  // 并发执行服务端拷贝（x-obs-copy-source）
  const bucket = validateObsBucket(obs.bucket)
  await runWithConcurrency(oldKeys, OBS_COPY_CONCURRENCY, async (oldKey) => {
    assertNotAborted(opts.signal)
    const rel = oldKey.startsWith(oldPrefix) ? oldKey.slice(oldPrefix.length) : ''
    const newKey = newPrefix + rel
    const encodedOldKey = encodeObsObjectKey(oldKey)
    const encodedNewKey = encodeObsObjectKey(newKey)
    const copyRes = await sendSignedObsRequest(obs, {
      method: 'PUT',
      encodedObjectKey: encodedNewKey,
      headers: {
        'x-obs-copy-source': `/${bucket}/${encodedOldKey}`,
        'Content-Length': '0',
      },
    }, opts)
    const copyText = await copyRes.text()
    emitObsMetrics(opts, {
      op: 'copy',
      reqClass: 'write',
      requests: 1,
      egressBytes: Buffer.byteLength(copyText, 'utf8'),
      ingressBytes: 0,
    })
    if (!copyRes.ok || hasObsXmlError(copyText)) {
      throw toObsCloudSyncError(copyText, copyRes.ok ? 502 : copyRes.status, `拷贝对象 ${oldKey} -> ${newKey}`)
    }
  }, opts.signal)

  // 仅当全部对象拷贝成功后才批量删除旧前缀对象
  await deleteObsKeysInBatches(obs, oldKeys, `清理旧目录对象 ${oldDirPath}`, opts)
  return { ok: true, renamed: true }
}
