/**
 * 华为云 OBS 费用估算卡片纯格式化辅助函数（零 DOM / 零 React 依赖，便于 Node 原生行为单测直调）。
 */

export const OBS_TIER_PRICE_PRESETS = {
  'single-az': 0.099,
  'multi-az': 0.12,
} as const

/** 与服务端 `OBS_STORAGE_SNAPSHOT_TTL_MS` 对齐的 12 小时缓存有效期 */
export const OBS_SNAPSHOT_STALE_MS = 12 * 60 * 60 * 1000

export interface ObsPackProgressInfo {
  active: boolean
  pct: number
  barPct: number
  exceeded: boolean
  label: string
  summary: string
}

/** 字节数人性化格式化（B / KB / MB / GB，采用 1024 进制与 GiB 口径一致） */
export function formatObsBytes(bytes: number): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes <= 0) return '0 B'
  const KB = 1024
  const MB = 1024 * 1024
  const GB = 1024 * 1024 * 1024
  if (bytes < KB) return `${Math.round(bytes)} B`
  if (bytes < MB) return `${(bytes / KB).toFixed(bytes >= 100 * KB ? 0 : 1)} KB`
  if (bytes < GB) return `${(bytes / MB).toFixed(bytes >= 100 * MB ? 1 : 2)} MB`
  return `${(bytes / GB).toFixed(2)} GB`
}

/** GB 数值紧凑展示（去掉多余尾随 0） */
export function formatObsGb(gb: number): string {
  if (typeof gb !== 'number' || !Number.isFinite(gb) || gb <= 0) return '0'
  if (Number.isInteger(gb)) return String(gb)
  const fixed = gb < 0.1 ? gb.toFixed(3) : gb.toFixed(2)
  return fixed.replace(/\.?0+$/, '')
}

/** 计算标准存储资源包余量与紧凑进度条文案 */
export function describeObsPackProgress(usedGb: number, packGb: number): ObsPackProgressInfo {
  if (typeof packGb !== 'number' || !Number.isFinite(packGb) || packGb <= 0) {
    return {
      active: false,
      pct: 0,
      barPct: 0,
      exceeded: false,
      label: '',
      summary: '',
    }
  }
  const safeUsed = typeof usedGb === 'number' && Number.isFinite(usedGb) && usedGb > 0 ? usedGb : 0
  const pct = Math.round((safeUsed / packGb) * 1000) / 10
  const barPct = Math.min(100, Math.max(0, pct))
  const exceeded = safeUsed > packGb
  const label = `已用 ${formatObsGb(safeUsed)} / ${formatObsGb(packGb)} GB`
  const summary = exceeded
    ? `超出资源包 ${formatObsGb(safeUsed - packGb)} GB`
    : '存储全在资源包内'
  return {
    active: true,
    pct,
    barPct,
    exceeded,
    label,
    summary,
  }
}

/** 整数请求数 / 对象数千分位格式化 */
export function formatObsCount(n: number): string {
  if (typeof n !== 'number' || !Number.isFinite(n) || n <= 0) return '0'
  return Math.round(n).toLocaleString('zh-CN')
}

/** 格式化最近校准时间为 `MM-DD HH:mm` */
export function formatObsUpdatedAt(iso: string | null | undefined): string {
  if (typeof iso !== 'string' || iso.trim() === '') return ''
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms)) return ''
  const d = new Date(ms)
  const mo = String(d.getMonth() + 1).padStart(2, '0')
  const da = String(d.getDate()).padStart(2, '0')
  const hh = String(d.getHours()).padStart(2, '0')
  const mm = String(d.getMinutes()).padStart(2, '0')
  return `${mo}-${da} ${hh}:${mm}`
}

/** 判断打开账单时是否需要后台静默校准云端容量（无快照或超过 12 小时） */
export function shouldAutoRefreshObsStorage(
  hasSnapshot: boolean,
  updatedAt: string | null | undefined,
  nowMs = Date.now(),
  ttlMs = OBS_SNAPSHOT_STALE_MS,
): boolean {
  if (!hasSnapshot) return true
  if (typeof updatedAt !== 'string' || updatedAt.trim() === '') return true
  const parsed = Date.parse(updatedAt)
  if (!Number.isFinite(parsed)) return true
  return nowMs - parsed >= ttlMs
}
