/**
 * DeepSeek 官方 ASR 语音转文字引擎与双位置配置存储：
 *  - 多端云同步位置（默认）：`<dataRoot>/shared/asr-config.json`（随个人 OneDrive 私有资产目录在 PC / 平板 / 手机间同步，绝不进入对外交接包）；
 *  - 仅本机位置（兼容旧配置及用户关闭云同步）：`<stateDir>/asr-config.json`；
 *  - 凭据优先级：显式 `syncToCloud: false` 仅读本机 > `shared/asr-config.json`（缺失时自动无感迁移旧本机有效密钥）> `process.env.DEEPSEEK_API_KEY`；
 *  - 对外状态接口仅返回掩码提示（如 `sk-****1234`），绝不返回明文 API Key；
 *  - 调用 `POST https://api.deepseek.com/v1/tools/asr`（multipart/form-data，字段名 `file`），零第三方依赖。
 */
import { existsSync, mkdirSync, readFileSync, unlinkSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { writeFileAtomic } from './fsretry.js'

export const ASR_CONFIG_SCHEMA = 'dsh-asr-config/1'
export const DEFAULT_DEEPSEEK_ASR_ENDPOINT = 'https://api.deepseek.com/v1/tools/asr'
export const MAX_ASR_AUDIO_BYTES = 8 * 1024 * 1024
export const DEFAULT_ASR_TIMEOUT_MS = 60_000
export const MAX_HOST_STT_DURATION_SEC = 125

export type AsrConfigSource = 'config' | 'env' | 'none'
export type QuickCaptureMode = 'ime' | 'asr'

/** 归一化长按速记模式（仅 'ime' | 'asr' 合法，其余返回 undefined） */
export function normalizeQuickCaptureMode(raw: unknown): QuickCaptureMode | undefined {
  return raw === 'ime' || raw === 'asr' ? raw : undefined
}

export interface AsrConfigDisk {
  schema: typeof ASR_CONFIG_SCHEMA
  apiKey?: string
  endpoint?: string
  syncToCloud?: boolean
  quickCaptureMode?: QuickCaptureMode
  updatedAt: string
}

export interface AsrConfigStatus {
  configured: boolean
  source: AsrConfigSource
  endpoint: string
  keyHint: string
  syncToCloud: boolean
  quickCaptureMode: QuickCaptureMode
}

export interface AsrDetectedAudio {
  ext: '.wav' | '.ogg'
  mime: 'audio/wav' | 'audio/ogg'
  fileName: 'voice.wav' | 'voice.ogg'
}

export interface DeepSeekAsrResult {
  text: string
  requestId?: string
  durationMs?: number
}

export type AsrFetchFn = (input: string, init?: RequestInit) => Promise<Response>

export type HostSpeechToTextResult =
  | { ok: true; text: string; durationMs: number; language?: string }
  | { ok: false; unavailable?: boolean; message: string }

export interface HostSpeechToTextBridge {
  isAvailable: () => boolean
  diagnose?: () => string
  transcribe: (opts: {
    audio: Buffer | Uint8Array
    language?: string
    timeoutMs?: number
    signal?: AbortSignal
  }) => Promise<HostSpeechToTextResult>
}

/** DSH 0.4.0-rc.2 `ctx.deepseekAuth` 零密钥 ASR 鉴权结果 */
export interface HostDeepSeekAuthAsrAuthorization {
  kind: 'account' | 'api-key'
  endpoint: string
  headers: Readonly<Record<string, string>>
  reject?: () => Promise<void>
  revoked?: AbortSignal
}

/** DSH 0.4.0-rc.2 `ctx.deepseekAuth` 零密钥语音转写桥接 */
export interface HostDeepSeekAuthAsrBridge {
  isConfigured: () => Promise<boolean>
  resolve: (signal?: AbortSignal) => Promise<HostDeepSeekAuthAsrAuthorization | null>
}

/** 仅本机 ASR 配置文件路径：`<stateDir>/asr-config.json` */
export function asrConfigFile(stateDir: string): string {
  return join(stateDir, 'asr-config.json')
}

/** OneDrive 多端云同步 ASR 配置文件路径：`<dataRoot>/shared/asr-config.json` */
export function sharedAsrConfigFile(dataRoot: string): string {
  return join(dataRoot, 'shared', 'asr-config.json')
}

/** 校验自定义 ASR 接口地址：仅允许 http:// 或 https:// */
export function isValidAsrEndpoint(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false
  const s = raw.trim()
  if (s === '' || s.length > 500) return false
  try {
    const u = new URL(s)
    return u.protocol === 'http:' || u.protocol === 'https:'
  } catch {
    return false
  }
}

/** 自动清洗粘贴的 API Key：剥离首尾引号及误带前缀 `Bearer `（不区分大小写） */
export function cleanAsrApiKey(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  let s = raw.trim()
  while (s.length >= 2 && ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'")) || (s.startsWith('`') && s.endsWith('`')))) {
    s = s.slice(1, -1).trim()
  }
  s = s.replace(/^(?:bearer\s+)+/i, '').trim()
  while (s.length >= 2 && ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'")) || (s.startsWith('`') && s.endsWith('`')))) {
    s = s.slice(1, -1).trim()
  }
  return s
}

/** 脱敏错误信息中的潜在密钥片段，防止任何 sk- / Bearer 片段暴露 */
function sanitizeAsrErrorDetail(detail: string): string {
  return detail
    .replace(/bearer\s+\S+/gi, 'Bearer ***')
    .replace(/sk-[a-zA-Z0-9_-]{3,}/g, 'sk-****')
    .replace(/[\r\n\t]+/g, ' ')
    .trim()
    .slice(0, 120)
}

/** 脱敏掩码（绝不回传明文 Key） */
export function maskApiKey(rawKey: string): string {
  const k = cleanAsrApiKey(rawKey)
  if (k === '') return ''
  if (k.length <= 8) return '*'.repeat(Math.max(4, k.length))
  if (k.startsWith('sk-')) return `sk-****${k.slice(-4)}`
  return `${k.slice(0, 3)}****${k.slice(-4)}`
}

function readAsrConfigFile(file: string): AsrConfigDisk | null {
  if (!existsSync(file)) return null
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown> | null
    if (parsed == null || typeof parsed !== 'object') return null
    const apiKey = typeof parsed.apiKey === 'string' ? parsed.apiKey.trim() : ''
    const endpoint = typeof parsed.endpoint === 'string' && isValidAsrEndpoint(parsed.endpoint)
      ? parsed.endpoint.trim()
      : ''
    const syncToCloud = typeof parsed.syncToCloud === 'boolean' ? parsed.syncToCloud : undefined
    const quickCaptureMode = normalizeQuickCaptureMode(parsed.quickCaptureMode)
    return {
      schema: ASR_CONFIG_SCHEMA,
      ...(apiKey !== '' ? { apiKey } : {}),
      ...(endpoint !== '' ? { endpoint } : {}),
      ...(syncToCloud !== undefined ? { syncToCloud } : {}),
      ...(quickCaptureMode !== undefined ? { quickCaptureMode } : {}),
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : '',
    }
  } catch {
    return null
  }
}

function safeRemoveFile(file: string): void {
  try {
    if (existsSync(file)) unlinkSync(file)
  } catch { /* ignore */ }
}

/**
 * 将旧本机 `<stateDir>/asr-config.json` 中的有效密钥平滑迁移到 `<dataRoot>/shared/asr-config.json`：
 * - 若本机配置显式标记 `syncToCloud: false`，或 `shared/asr-config.json` 已存在，或无有效 apiKey，则不执行迁移；
 * - 采用原子写入，任意异常静默返回 false，绝不丢失或破坏原有本机密钥。
 */
export function mirrorLegacyAsrConfigToShared(stateDir: string, dataRoot: string): boolean {
  const sd = String(stateDir ?? '').trim()
  const dr = String(dataRoot ?? '').trim()
  if (sd === '' || dr === '') return false
  const sharedFile = sharedAsrConfigFile(dr)
  if (existsSync(sharedFile)) return false
  const local = readAsrConfigFile(asrConfigFile(sd))
  if (local == null || local.syncToCloud === false) return false
  const cleanedKey = cleanAsrApiKey(local.apiKey)
  if (cleanedKey === '') return false
  try {
    mkdirSync(dirname(sharedFile), { recursive: true })
    const payload: AsrConfigDisk = {
      schema: ASR_CONFIG_SCHEMA,
      apiKey: cleanedKey,
      ...(local.endpoint && isValidAsrEndpoint(local.endpoint) && local.endpoint !== DEFAULT_DEEPSEEK_ASR_ENDPOINT
        ? { endpoint: local.endpoint }
        : {}),
      ...(local.quickCaptureMode !== undefined ? { quickCaptureMode: local.quickCaptureMode } : {}),
      syncToCloud: true,
      updatedAt: local.updatedAt || new Date().toISOString(),
    }
    writeFileAtomic(sharedFile, JSON.stringify(payload, null, 2) + '\n', 'utf8')
    return true
  } catch {
    return false
  }
}

/** 解析生效的 ASR 凭据（仅供服务端内部发起请求使用，严禁直接序列化回前端） */
export function resolveAsrCredentials(
  stateDir: string,
  env: NodeJS.ProcessEnv = process.env,
  dataRoot?: string,
): { apiKey: string; source: AsrConfigSource; endpoint: string; syncToCloud: boolean; quickCaptureMode: QuickCaptureMode } {
  const sd = String(stateDir ?? '').trim()
  const dr = typeof dataRoot === 'string' ? dataRoot.trim() : ''
  const localDisk = sd !== '' ? readAsrConfigFile(asrConfigFile(sd)) : null

  let activeDisk: AsrConfigDisk | null = localDisk
  let syncToCloud = false

  if (dr !== '') {
    if (localDisk?.syncToCloud === false) {
      activeDisk = localDisk
      syncToCloud = false
    } else {
      let sharedDisk = readAsrConfigFile(sharedAsrConfigFile(dr))
      if (sharedDisk == null && localDisk != null && cleanAsrApiKey(localDisk.apiKey) !== '') {
        if (mirrorLegacyAsrConfigToShared(sd, dr)) {
          sharedDisk = readAsrConfigFile(sharedAsrConfigFile(dr))
        }
      }
      activeDisk = sharedDisk ?? localDisk
      syncToCloud = true
    }
  }

  const endpoint = activeDisk?.endpoint && isValidAsrEndpoint(activeDisk.endpoint)
    ? activeDisk.endpoint
    : DEFAULT_DEEPSEEK_ASR_ENDPOINT
  const explicitMode = activeDisk?.quickCaptureMode
  const diskKey = cleanAsrApiKey(activeDisk?.apiKey)
  if (diskKey !== '') {
    return {
      apiKey: diskKey,
      source: 'config',
      endpoint,
      syncToCloud,
      quickCaptureMode: explicitMode ?? 'asr',
    }
  }
  const envKey = cleanAsrApiKey(env.DEEPSEEK_API_KEY)
  if (envKey !== '') {
    return {
      apiKey: envKey,
      source: 'env',
      endpoint,
      syncToCloud,
      quickCaptureMode: explicitMode ?? 'asr',
    }
  }
  return {
    apiKey: '',
    source: 'none',
    endpoint,
    syncToCloud,
    quickCaptureMode: explicitMode ?? 'ime',
  }
}

/** 读取脱敏配置状态（绝不返回明文 API Key） */
export function readAsrConfigStatus(
  stateDir: string,
  env: NodeJS.ProcessEnv = process.env,
  dataRoot?: string,
): AsrConfigStatus {
  const creds = resolveAsrCredentials(stateDir, env, dataRoot)
  return {
    configured: creds.apiKey !== '',
    source: creds.source,
    endpoint: creds.endpoint,
    keyHint: creds.apiKey !== '' ? maskApiKey(creds.apiKey) : '',
    syncToCloud: creds.syncToCloud,
    quickCaptureMode: creds.quickCaptureMode,
  }
}

export interface SaveAsrConfigPatch {
  apiKey?: string | null
  clearKey?: boolean
  endpoint?: string | null
  syncToCloud?: boolean
  quickCaptureMode?: QuickCaptureMode
}

/** 原子保存/更新 ASR 配置（支持多端 OneDrive 同步与仅本机模式切换、更新/清空 Key、自定义 endpoint） */
export function saveAsrConfig(
  stateDir: string,
  patch: SaveAsrConfigPatch,
  env: NodeJS.ProcessEnv = process.env,
  dataRoot?: string,
): AsrConfigStatus {
  const sd = String(stateDir ?? '').trim()
  const dr = typeof dataRoot === 'string' ? dataRoot.trim() : ''
  const localFile = asrConfigFile(sd)
  const sharedFile = dr !== '' ? sharedAsrConfigFile(dr) : ''
  const localPrev = sd !== '' ? readAsrConfigFile(localFile) : null
  const sharedPrev = sharedFile !== '' ? readAsrConfigFile(sharedFile) : null
  const prev = dr !== ''
    ? (localPrev?.syncToCloud === false ? (localPrev ?? sharedPrev) : (sharedPrev ?? localPrev))
    : localPrev

  const defaultCloud = dr !== '' && localPrev?.syncToCloud !== false
  const wantCloud = dr !== '' && (typeof patch.syncToCloud === 'boolean' ? patch.syncToCloud : defaultCloud)

  let nextKey = prev?.apiKey ?? ''
  if (patch.clearKey === true || patch.apiKey === null) {
    nextKey = ''
  } else if (typeof patch.apiKey === 'string') {
    const trimmed = cleanAsrApiKey(patch.apiKey)
    if (trimmed === '') {
      nextKey = ''
    } else {
      if (trimmed.length > 256 || /[\r\n\0]/.test(trimmed)) {
        throw new Error('API Key 格式非法')
      }
      nextKey = trimmed
    }
  }

  let nextEndpoint = prev?.endpoint ?? ''
  if (patch.endpoint !== undefined) {
    if (patch.endpoint === null || patch.endpoint.trim() === '') {
      nextEndpoint = ''
    } else {
      const ep = patch.endpoint.trim()
      if (!isValidAsrEndpoint(ep)) {
        throw new Error('ASR 接口地址非法（仅允许 http:// 或 https://）')
      }
      nextEndpoint = ep === DEFAULT_DEEPSEEK_ASR_ENDPOINT ? '' : ep
    }
  }

  let nextQuickCaptureMode: QuickCaptureMode | undefined = prev?.quickCaptureMode
  if (patch.quickCaptureMode !== undefined) {
    const norm = normalizeQuickCaptureMode(patch.quickCaptureMode)
    if (norm === undefined) {
      throw new Error('速记模式非法（仅允许 ime 或 asr）')
    }
    nextQuickCaptureMode = norm
  }

  const payload: AsrConfigDisk = {
    schema: ASR_CONFIG_SCHEMA,
    ...(nextKey !== '' ? { apiKey: nextKey } : {}),
    ...(nextEndpoint !== '' ? { endpoint: nextEndpoint } : {}),
    ...(nextQuickCaptureMode !== undefined ? { quickCaptureMode: nextQuickCaptureMode } : {}),
    syncToCloud: wantCloud,
    updatedAt: new Date().toISOString(),
  }

  if (wantCloud && sharedFile !== '') {
    mkdirSync(dirname(sharedFile), { recursive: true })
    writeFileAtomic(sharedFile, JSON.stringify(payload, null, 2) + '\n', 'utf8')
    safeRemoveFile(localFile)
  } else {
    mkdirSync(dirname(localFile), { recursive: true })
    writeFileAtomic(localFile, JSON.stringify(payload, null, 2) + '\n', 'utf8')
    if (sharedFile !== '') {
      safeRemoveFile(sharedFile)
    }
  }
  return readAsrConfigStatus(stateDir, env, dr !== '' ? dr : undefined)
}

function isPcm16WavBuffer(buf: Uint8Array): boolean {
  if (buf.byteLength < 44) return false
  if (
    buf[0] !== 0x52 || buf[1] !== 0x49 || buf[2] !== 0x46 || buf[3] !== 0x46 // RIFF
    || buf[8] !== 0x57 || buf[9] !== 0x41 || buf[10] !== 0x56 || buf[11] !== 0x45 // WAVE
  ) {
    return false
  }
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
  let offset = 12
  while (offset + 8 <= buf.byteLength) {
    const id0 = buf[offset]
    const id1 = buf[offset + 1]
    const id2 = buf[offset + 2]
    const id3 = buf[offset + 3]
    const chunkSize = view.getUint32(offset + 4, true)
    if (id0 === 0x66 && id1 === 0x6d && id2 === 0x74 && id3 === 0x20) { // "fmt "
      if (chunkSize < 16 || offset + 8 + 16 > buf.byteLength) return false
      const audioFormat = view.getUint16(offset + 8, true)
      const bitsPerSample = view.getUint16(offset + 22, true)
      return audioFormat === 1 && bitsPerSample === 16
    }
    const step = 8 + chunkSize + (chunkSize % 2)
    if (step <= 8) break
    offset += step
  }
  return false
}

function isOggBuffer(buf: Uint8Array): boolean {
  return buf.byteLength >= 28
    && buf[0] === 0x4f && buf[1] === 0x67 && buf[2] === 0x67 && buf[3] === 0x53 // OggS
}

/**
 * 校验并规范化 16kHz 单声道 16-bit PCM WAV（供 DSHM 宿主 `ctx.speechToText` 使用）：
 *  - 校验非空且 <= 8 MiB、RIFF....WAVE 魔数、PCM(1) / 单声道 / 16000Hz / 16-bit、dataBytes > 0 且为偶数；
 *  - 若含 JUNK/LIST 等扩展 chunk 或非标准 44 字节头，自动重封装为标准 44 字节头 canonical WAV；
 *  - 按 32000 B/s 推算时长，超过 MAX_HOST_STT_DURATION_SEC（125s）拒绝。
 */
export function inspectCanonicalMono16kWav(
  audio: Buffer | Uint8Array,
): { ok: true; wav: Uint8Array; dataBytes: number; durationMs: number } | { ok: false; reason: string } {
  if (audio.byteLength === 0) {
    return { ok: false, reason: '音频数据为空' }
  }
  if (audio.byteLength > MAX_ASR_AUDIO_BYTES) {
    return { ok: false, reason: '音频体积超过 8 MiB 上限，请缩短录音时长' }
  }
  if (audio.byteLength < 44) {
    return { ok: false, reason: 'WAV 音频头不完整（不足 44 字节）' }
  }
  if (
    audio[0] !== 0x52 || audio[1] !== 0x49 || audio[2] !== 0x46 || audio[3] !== 0x46 // RIFF
    || audio[8] !== 0x57 || audio[9] !== 0x41 || audio[10] !== 0x56 || audio[11] !== 0x45 // WAVE
  ) {
    return { ok: false, reason: '音频不是合法的 RIFF/WAVE 格式' }
  }

  const view = new DataView(audio.buffer, audio.byteOffset, audio.byteLength)
  let offset = 12
  let hasFmt = false
  let fmtOffset = -1
  let fmtSize = 0
  let audioFormat = 0
  let numChannels = 0
  let sampleRate = 0
  let bitsPerSample = 0
  let hasData = false
  let dataChunkOffset = -1
  let dataPayloadOffset = -1
  let dataBytes = 0

  while (offset + 8 <= audio.byteLength) {
    const id0 = audio[offset]
    const id1 = audio[offset + 1]
    const id2 = audio[offset + 2]
    const id3 = audio[offset + 3]
    const chunkSize = view.getUint32(offset + 4, true)
    const payloadOffset = offset + 8
    if (id0 === 0x66 && id1 === 0x6d && id2 === 0x74 && id3 === 0x20) { // "fmt "
      if (chunkSize < 16 || payloadOffset + 16 > audio.byteLength) {
        return { ok: false, reason: 'WAV fmt 块损坏或不完整' }
      }
      hasFmt = true
      fmtOffset = offset
      fmtSize = chunkSize
      audioFormat = view.getUint16(payloadOffset, true)
      numChannels = view.getUint16(payloadOffset + 2, true)
      sampleRate = view.getUint32(payloadOffset + 4, true)
      bitsPerSample = view.getUint16(payloadOffset + 14, true)
    } else if (id0 === 0x64 && id1 === 0x61 && id2 === 0x74 && id3 === 0x61) { // "data"
      if (payloadOffset + chunkSize > audio.byteLength) {
        return { ok: false, reason: 'WAV data 块长度超出文件实际字节数' }
      }
      hasData = true
      dataChunkOffset = offset
      dataPayloadOffset = payloadOffset
      dataBytes = chunkSize
    }
    const step = 8 + chunkSize + (chunkSize % 2)
    if (step < 8 || offset + step > audio.byteLength) break
    offset += step
  }

  if (!hasFmt) {
    return { ok: false, reason: 'WAV 缺少 fmt 块' }
  }
  if (audioFormat !== 1) {
    return { ok: false, reason: `系统语音识别仅支持 PCM 编码 WAV（当前 format=${audioFormat}）` }
  }
  if (numChannels !== 1) {
    return { ok: false, reason: `系统语音识别仅支持单声道 WAV（当前 ${numChannels} 声道）` }
  }
  if (sampleRate !== 16000) {
    return { ok: false, reason: `系统语音识别仅支持 16000 Hz 采样率（当前 ${sampleRate} Hz）` }
  }
  if (bitsPerSample !== 16) {
    return { ok: false, reason: `系统语音识别仅支持 16-bit PCM（当前 ${bitsPerSample}-bit）` }
  }
  if (!hasData) {
    return { ok: false, reason: 'WAV 缺少 data 块' }
  }
  if (dataBytes <= 0) {
    return { ok: false, reason: 'WAV 音频数据为空' }
  }
  if (dataBytes % 2 !== 0) {
    return { ok: false, reason: 'WAV 16-bit PCM 数据字节数必须为偶数' }
  }

  const durationMs = Math.round((dataBytes / 32000) * 1000)
  if (durationMs > MAX_HOST_STT_DURATION_SEC * 1000) {
    return { ok: false, reason: `录音时长超过系统语音识别上限（${MAX_HOST_STT_DURATION_SEC} 秒）` }
  }

  const isAlreadyCanonical = audio.byteLength === 44 + dataBytes
    && fmtOffset === 12
    && fmtSize === 16
    && dataChunkOffset === 36
    && dataPayloadOffset === 44
    && view.getUint32(4, true) === 36 + dataBytes
    && view.getUint32(28, true) === 32000
    && view.getUint16(32, true) === 2
    && view.getUint32(40, true) === dataBytes
  if (isAlreadyCanonical) {
    return {
      ok: true,
      wav: new Uint8Array(audio.buffer, audio.byteOffset, audio.byteLength),
      dataBytes,
      durationMs,
    }
  }

  const out = new Uint8Array(44 + dataBytes)
  const outView = new DataView(out.buffer)
  out[0] = 0x52; out[1] = 0x49; out[2] = 0x46; out[3] = 0x46 // RIFF
  outView.setUint32(4, 36 + dataBytes, true)
  out[8] = 0x57; out[9] = 0x41; out[10] = 0x56; out[11] = 0x45 // WAVE
  out[12] = 0x66; out[13] = 0x6d; out[14] = 0x74; out[15] = 0x20 // fmt 
  outView.setUint32(16, 16, true)
  outView.setUint16(20, 1, true)
  outView.setUint16(22, 1, true)
  outView.setUint32(24, 16000, true)
  outView.setUint32(28, 32000, true)
  outView.setUint16(32, 2, true)
  outView.setUint16(34, 16, true)
  out[36] = 0x64; out[37] = 0x61; out[38] = 0x74; out[39] = 0x61 // data
  outView.setUint32(40, dataBytes, true)
  out.set(audio.subarray(dataPayloadOffset, dataPayloadOffset + dataBytes), 44)
  return { ok: true, wav: out, dataBytes, durationMs }
}

/** 校验音频 Buffer 为合法 16-bit PCM WAV（RIFF....WAVE）或 Ogg Opus（OggS），且 <= 8 MiB */
export function detectAsrAudioFormat(audio: Buffer | Uint8Array): AsrDetectedAudio {
  if (audio.byteLength === 0) {
    throw new Error('音频数据为空')
  }
  if (audio.byteLength > MAX_ASR_AUDIO_BYTES) {
    throw new Error('音频体积超过 8 MiB 上限，请缩短录音时长')
  }
  if (isPcm16WavBuffer(audio)) {
    return { ext: '.wav', mime: 'audio/wav', fileName: 'voice.wav' }
  }
  if (isOggBuffer(audio)) {
    return { ext: '.ogg', mime: 'audio/ogg', fileName: 'voice.ogg' }
  }
  throw new Error('音频格式不符，仅支持 16-bit PCM WAV 或 Ogg Opus 格式')
}

export function mapDeepSeekAsrHttpError(status: number, detail = ''): string {
  const safeDetail = sanitizeAsrErrorDetail(detail)
  const suffix = safeDetail !== '' ? `（${safeDetail}）` : ''
  if (status === 400) return '音频格式不符，请确认录音为 16-bit PCM WAV 或 Ogg Opus' + suffix
  if (status === 401) return 'DeepSeek API Key 无效或未授权，请检查配置' + suffix
  if (status === 402) return 'DeepSeek 账户余额不足，请前往开放平台充值后重试'
  if (status === 408) return '语音上传超时，请检查网络后重试'
  if (status === 413) return '音频超过 8 MiB 上限，请缩短录音时长'
  if (status === 429) return '语音识别请求并发超限，请稍后重试'
  if (status === 503 || status === 504) return '语音服务繁忙或识别超时，请稍后重试'
  return `语音识别失败（HTTP ${status}）${suffix}`
}

export interface TranscribeDeepSeekAsrOpts {
  audio: Buffer | Uint8Array
  apiKey?: string
  /** DSH 0.4.0-rc.2 `ctx.deepseekAuth` 签发的请求头（传入时免手动配置 apiKey） */
  authHeaders?: Readonly<Record<string, string>>
  endpoint?: string
  timeoutMs?: number
  signal?: AbortSignal
  fetchImpl?: AsrFetchFn
}

/** 调用 DeepSeek 官方 ASR 接口（multipart/form-data，字段名 `file`）将语音转写为文字 */
export async function transcribeWithDeepSeekAsr(opts: TranscribeDeepSeekAsrOpts): Promise<DeepSeekAsrResult> {
  const hasAuthHeaders = opts.authHeaders != null && Object.keys(opts.authHeaders).length > 0
  const apiKey = cleanAsrApiKey(opts.apiKey)
  if (!hasAuthHeaders && apiKey === '') {
    throw new Error('尚未配置 DeepSeek API Key')
  }
  const endpoint = opts.endpoint != null && opts.endpoint.trim() !== ''
    ? opts.endpoint.trim()
    : DEFAULT_DEEPSEEK_ASR_ENDPOINT
  if (!isValidAsrEndpoint(endpoint)) {
    throw new Error('ASR 接口地址非法（仅允许 http:// 或 https://）')
  }
  const fmt = detectAsrAudioFormat(opts.audio)
  const fetchFn: AsrFetchFn = opts.fetchImpl ?? ((input, init) => globalThis.fetch(input, init))
  const timeoutMs = typeof opts.timeoutMs === 'number' && Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0
    ? Math.round(opts.timeoutMs)
    : DEFAULT_ASR_TIMEOUT_MS

  const form = new FormData()
  const copy = new Uint8Array(opts.audio.byteLength)
  copy.set(opts.audio)
  const blob = new Blob([copy], { type: fmt.mime })
  form.append('file', blob, fmt.fileName)

  const controller = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => { timedOut = true; controller.abort() }, timeoutMs)
  const onOuterAbort = (): void => { controller.abort() }
  if (opts.signal != null) {
    if (opts.signal.aborted) controller.abort()
    else opts.signal.addEventListener('abort', onOuterAbort, { once: true })
  }
  const headers: Record<string, string> = hasAuthHeaders
    ? { ...opts.authHeaders }
    : { Authorization: `Bearer ${apiKey}` }
  let res: Response
  try {
    res = await fetchFn(endpoint, {
      method: 'POST',
      headers,
      body: form,
      signal: controller.signal,
    })
  } catch (e) {
    const err = e as { name?: string; message?: string }
    if (timedOut) {
      throw new Error('语音转写请求超时，请检查网络后重试')
    }
    if (opts.signal?.aborted) {
      throw new Error('语音转写凭据已失效或请求已取消，请重试')
    }
    if (err?.name === 'AbortError' || controller.signal.aborted) {
      throw new Error('语音转写请求超时，请检查网络后重试')
    }
    throw new Error('连接语音转写服务失败：' + (err?.message || String(e)))
  } finally {
    clearTimeout(timer)
    if (opts.signal != null) opts.signal.removeEventListener('abort', onOuterAbort)
  }

  if (!res.ok) {
    let detail = ''
    try {
      const txt = await res.text()
      if (txt.trim().startsWith('{')) {
        const parsed = JSON.parse(txt) as { error?: { message?: string } | string; message?: string }
        if (typeof parsed.error === 'string') detail = parsed.error
        else if (parsed.error && typeof parsed.error.message === 'string') detail = parsed.error.message
        else if (typeof parsed.message === 'string') detail = parsed.message
      } else {
        detail = txt.trim()
      }
    } catch { /* ignore */ }
    const httpErr = new Error(mapDeepSeekAsrHttpError(res.status, detail)) as Error & { status?: number }
    httpErr.status = res.status
    throw httpErr
  }

  let data: { request_id?: unknown; text?: unknown; duration_ms?: unknown }
  try {
    data = (await res.json()) as { request_id?: unknown; text?: unknown; duration_ms?: unknown }
  } catch {
    throw new Error('语音识别响应解析失败（非合法 JSON）')
  }
  const text = typeof data.text === 'string' ? data.text.trim() : ''
  const requestId = typeof data.request_id === 'string' && data.request_id.trim() !== '' ? data.request_id.trim() : undefined
  const durationMs = typeof data.duration_ms === 'number' && Number.isFinite(data.duration_ms) && data.duration_ms >= 0
    ? data.duration_ms
    : undefined
  return {
    text,
    ...(requestId !== undefined ? { requestId } : {}),
    ...(durationMs !== undefined ? { durationMs } : {}),
  }
}
