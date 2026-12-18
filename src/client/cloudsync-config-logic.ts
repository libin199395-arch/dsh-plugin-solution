/**
 * 多云同步配置纯逻辑模块（零 DOM / 零 React 依赖）：
 * 提供云服务元数据、华为云 OBS 常用区域预设、表单即时校验、缓存隔离键与动态中文文案。
 */

export type CloudProviderId = 'onedrive' | 'huawei-obs' | 'huawei-drive'

export const HWDRIVE_DEFAULT_REDIRECT_URI = 'http://127.0.0.1:53682/callback'

export interface ObsEndpointPreset {
  value: string
  label: string
}

export const HUAWEI_OBS_ENDPOINT_PRESETS: readonly ObsEndpointPreset[] = [
  { value: 'obs.cn-north-4.myhuaweicloud.com', label: '华北-北京四（obs.cn-north-4.myhuaweicloud.com）' },
  { value: 'obs.cn-north-1.myhuaweicloud.com', label: '华北-北京一（obs.cn-north-1.myhuaweicloud.com）' },
  { value: 'obs.cn-east-3.myhuaweicloud.com', label: '华东-上海一（obs.cn-east-3.myhuaweicloud.com）' },
  { value: 'obs.cn-east-2.myhuaweicloud.com', label: '华东-上海二（obs.cn-east-2.myhuaweicloud.com）' },
  { value: 'obs.cn-south-1.myhuaweicloud.com', label: '华南-广州（obs.cn-south-1.myhuaweicloud.com）' },
  { value: 'obs.cn-southwest-2.myhuaweicloud.com', label: '西南-贵阳一（obs.cn-southwest-2.myhuaweicloud.com）' },
  { value: 'obs.ap-southeast-1.myhuaweicloud.com', label: '中国-香港（obs.ap-southeast-1.myhuaweicloud.com）' },
  { value: 'obs.ap-southeast-3.myhuaweicloud.com', label: '亚太-新加坡（obs.ap-southeast-3.myhuaweicloud.com）' },
  { value: 'custom', label: '自定义访问域名' },
] as const

export function normalizeCloudProvider(raw: unknown): CloudProviderId {
  if (raw === 'huawei-obs') return 'huawei-obs'
  if (raw === 'huawei-drive') return 'huawei-drive'
  return 'onedrive'
}

/** 短名称：'OneDrive' / '华为云 OBS' / '华为云空间' */
export function cloudProviderLabel(provider?: CloudProviderId | null): string {
  if (provider === 'huawei-obs') return '华为云 OBS'
  if (provider === 'huawei-drive') return '华为云空间'
  return 'OneDrive'
}

/** 完整名称：'Microsoft OneDrive' / '华为云 OBS' / '华为云空间' */
export function cloudProviderFullLabel(provider?: CloudProviderId | null): string {
  if (provider === 'huawei-obs') return '华为云 OBS'
  if (provider === 'huawei-drive') return '华为云空间'
  return 'Microsoft OneDrive'
}

/** 云端根目录展示文案 */
export function formatCloudRootDisplay(
  provider: CloudProviderId,
  remoteRoot: string,
  obsBucket?: string | null,
): string {
  const root = (remoteRoot ?? '').trim() || 'DSH-方案工作台'
  if (provider === 'huawei-obs') {
    const bucket = (obsBucket ?? '').trim()
    return bucket !== '' ? `华为云 OBS · ${bucket} / ${root}` : `华为云 OBS / ${root}`
  }
  if (provider === 'huawei-drive') {
    return `华为云空间（应用数据区） / ${root}`
  }
  return `OneDrive / ${root}`
}

/** 区分回收站、对象直删与应用数据区移除语义的云端删除二次确认提示 */
export function formatDeleteRemoteNotice(
  provider: CloudProviderId,
  remoteRoot: string,
  projectName: string,
  hasLocalDir: boolean,
  obsBucket?: string | null,
): string {
  const rootDisplay = formatCloudRootDisplay(provider, remoteRoot, obsBucket)
  const fullPath = `${rootDisplay}/projects/${projectName}`
  if (provider === 'huawei-obs') {
    if (hasLocalDir) {
      return `将直接删除华为云 OBS 桶内对应前缀（${fullPath}）下的云端备份对象（若桶未开启多版本控制则无法恢复）。本机项目文件与编排进度均完整保留，不受影响。`
    }
    return `该项目当前仅保存在华为云 OBS 云端（${fullPath}）。确认后将直接删除桶内对应前缀下的云端备份对象（若桶未开启多版本控制则无法恢复），本机项目文件不受影响。`
  }
  if (provider === 'huawei-drive') {
    if (hasLocalDir) {
      return `将从华为云空间应用数据区（${fullPath}）移除该项目的云端备份（云端删除后不可在常规网盘目录找回）。本机项目文件与编排进度均完整保留，不受影响。`
    }
    return `该项目当前仅保存在华为云空间应用数据区（${fullPath}）。确认后将从华为云空间应用数据区移除该项目的云端备份（云端删除后不可在常规网盘目录找回），本机项目文件不受影响。`
  }
  if (hasLocalDir) {
    return `将从 OneDrive 云盘（${fullPath}）移除该项目的云端备份（移入 OneDrive 回收站，可找回）。本机项目文件与编排进度均完整保留，不受影响。`
  }
  return `该项目当前仅保存在 OneDrive 云端（${fullPath}）。确认后将从云盘移除该备份（移入 OneDrive 回收站，可找回），本机项目文件不受影响。`
}

/** 归一化 OBS Endpoint 字符串（去首尾空白、去协议头、去尾斜杠、域名小写） */
export function normalizeObsEndpointText(raw: string): string {
  const trimmed = typeof raw === 'string' ? raw.trim() : ''
  const stripped = trimmed.replace(/^https?:\/\//i, '').replace(/\/+$/, '')
  if (stripped === '') return ''
  const m = /^([^:]+)(?::(\d+))?$/.exec(stripped)
  if (m == null) return stripped.toLowerCase()
  return m[2] !== undefined ? `${m[1].toLowerCase()}:${m[2]}` : m[1].toLowerCase()
}

/** 匹配华为云 OBS 常用区域预设；不匹配时返回 `'custom'` */
export function matchObsPreset(endpoint: string): string {
  const norm = normalizeObsEndpointText(endpoint)
  if (norm === '') return 'custom'
  const hit = HUAWEI_OBS_ENDPOINT_PRESETS.find((p) => p.value !== 'custom' && p.value === norm)
  return hit != null ? hit.value : 'custom'
}

export interface ObsFormInput {
  endpoint: string
  bucket: string
  accessKeyId: string
  secretAccessKey: string
  hasSavedSecret?: boolean
}

export type ObsFormValidationResult = { ok: true } | { ok: false; error: string }

/** 华为云 OBS 连接表单即时校验 */
export function validateObsFormInput(input: ObsFormInput): ObsFormValidationResult {
  const rawEp = typeof input.endpoint === 'string' ? input.endpoint.trim() : ''
  const strippedEp = rawEp.replace(/^https?:\/\//i, '').replace(/\/+$/, '')
  if (strippedEp === '') {
    return { ok: false, error: '请填写华为云 OBS 访问域名（Endpoint）' }
  }
  if (/[\s/?#@\\\u0000-\u001f]/.test(strippedEp)) {
    return { ok: false, error: '访问域名不能包含路径、空格或非法字符（示例：obs.cn-north-4.myhuaweicloud.com）' }
  }
  const epMatch = /^([a-zA-Z0-9.-]+)(?::(\d{1,5}))?$/.exec(strippedEp)
  if (epMatch == null) {
    return { ok: false, error: '访问域名格式不正确（示例：obs.cn-north-4.myhuaweicloud.com）' }
  }
  const host = epMatch[1].toLowerCase()
  const portStr = epMatch[2]
  if (host.length > 253 || host.startsWith('.') || host.endsWith('.') || host.includes('..')) {
    return { ok: false, error: '访问域名格式不正确，请检查是否包含多余点号' }
  }
  for (const label of host.split('.')) {
    if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) {
      return { ok: false, error: '访问域名格式不正确（示例：obs.cn-north-4.myhuaweicloud.com）' }
    }
  }
  if (portStr !== undefined) {
    const port = Number(portStr)
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      return { ok: false, error: '访问域名端口号无效（有效范围 1–65535）' }
    }
  }

  const bucket = typeof input.bucket === 'string' ? input.bucket.trim() : ''
  if (bucket === '') {
    return { ok: false, error: '请填写华为云 OBS 桶名称（Bucket）' }
  }
  if (
    bucket.length < 3
    || bucket.length > 63
    || !/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket)
    || bucket.includes('..')
    || /^\d+(?:\.\d+){3}$/.test(bucket)
  ) {
    return {
      ok: false,
      error: '桶名称不合法（需 3–63 位小写字母、数字、- 或 .，首尾为字母或数字，不能含连续 .. 或为 IPv4）',
    }
  }

  const ak = typeof input.accessKeyId === 'string' ? input.accessKeyId.trim() : ''
  if (ak === '') {
    return { ok: false, error: '请填写华为云 OBS Access Key ID（AK）' }
  }

  const sk = typeof input.secretAccessKey === 'string' ? input.secretAccessKey : ''
  if (sk.trim() === '' && input.hasSavedSecret !== true) {
    return { ok: false, error: '请填写华为云 OBS Secret Access Key（SK）' }
  }

  return { ok: true }
}

export interface HwDriveFormInput {
  clientId: string
  clientSecret: string
  redirectUri?: string
  hasSavedSecret?: boolean
}

/** 华为云空间授权表单即时校验 */
export function validateHwDriveFormInput(input: HwDriveFormInput): ObsFormValidationResult {
  const cid = typeof input.clientId === 'string' ? input.clientId.trim() : ''
  if (cid === '') {
    return { ok: false, error: '请填写华为云空间应用 Client ID' }
  }
  const secret = typeof input.clientSecret === 'string' ? input.clientSecret : ''
  if (secret.trim() === '' && input.hasSavedSecret !== true) {
    return { ok: false, error: '请填写华为云空间应用 Client Secret' }
  }
  const rawRedirect = input.redirectUri === undefined
    ? HWDRIVE_DEFAULT_REDIRECT_URI
    : (typeof input.redirectUri === 'string' ? input.redirectUri.trim() : '')
  if (rawRedirect === '') {
    return { ok: false, error: '请填写回调地址 redirect_uri（需以 http:// 或 https:// 开头）' }
  }
  let parsed: URL
  try {
    parsed = new URL(rawRedirect)
  } catch {
    return { ok: false, error: '回调地址格式不正确（需以 http:// 或 https:// 开头，例如 http://127.0.0.1:53682/callback）' }
  }
  if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || parsed.hostname.trim() === '') {
    return { ok: false, error: '回调地址仅支持 http:// 或 https:// 协议' }
  }
  return { ok: true }
}

function formatQuotaSizeBytes(bytes: number): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'] as const
  let val = bytes
  let idx = 0
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024
    idx += 1
  }
  if (idx === 0) return `${Math.round(val)} B`
  return `${Number(val.toFixed(1))} ${units[idx]}`
}

/** 格式化华为云空间容量配额（如 `'已用 12.4 GB / 200 GB'`，无有效数据时返回 `''`） */
export function formatHwDriveQuota(quota?: { usedSpace?: number; userCapacity?: number } | null): string {
  if (quota == null) return ''
  const used = Number(quota.usedSpace)
  const cap = Number(quota.userCapacity)
  if (!Number.isFinite(used) || used < 0 || !Number.isFinite(cap) || cap <= 0) {
    return ''
  }
  return `已用 ${formatQuotaSizeBytes(used)} / ${formatQuotaSizeBytes(cap)}`
}

/** 生成云同步弹窗轻缓存隔离键（切换云服务 / 桶 / 域名 / 华为应用 ID / 根目录时自动隔离） */
export function cloudModalCacheKey(opts: {
  provider?: CloudProviderId | null
  remoteRoot?: string | null
  obsEndpoint?: string | null
  obsBucket?: string | null
  hwDriveClientId?: string | null
}): string {
  const provider = normalizeCloudProvider(opts.provider)
  const root = (opts.remoteRoot ?? '').trim() || 'DSH-方案工作台'
  const ep = provider === 'huawei-obs' ? normalizeObsEndpointText(opts.obsEndpoint ?? '') : ''
  const bucket = provider === 'huawei-obs' ? (opts.obsBucket ?? '').trim() : ''
  const hwCid = provider === 'huawei-drive' ? (opts.hwDriveClientId ?? '').trim() : ''
  return `${provider}|${ep}|${bucket}|${hwCid}|${root}`
}
