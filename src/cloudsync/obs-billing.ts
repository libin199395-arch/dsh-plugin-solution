/**
 * 华为云 OBS 费用估算与轻量用量账本（adapter 层，纯 TypeScript + Node 内置库）。
 *
 * 职责边界：
 *  - 计价配置：`<stateDir>/obs-billing-config.json`（原子写盘，非负有限数校验）；
 *  - 按日流量/请求账本与存储快照：`<stateDir>/obs-billing-ledger.json`（仅存北京时间日期、桶名与数字指标，不存项目名或文件路径）；
 *  - 纯函数费用折算引擎 `calculateObsBillingSummary`（按标准单/多 AZ 存储、自然月重置公网流出流量包、读写请求万次单价折算）；
 *  - 云端容量精准校准 `refreshObsStorageSnapshot`（列举当前 `remoteRoot` 前缀下全部对象并汇总字节与对象数）。
 */
import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { billingDeviceIdOf, bjDateKey, rangeStartMs, sharedBillingDir, type BillingRange } from '../billing.js'
import { writeFileAtomic } from '../fsretry.js'
import {
  CloudSyncError,
  type FetchFn,
  getCloudStatus,
  normalizeRemoteRoot,
  readAuthConfig,
  type SyncManifest,
} from './auth-transport.js'
import { obsListAllObjectsByPrefix } from './obs-transport.js'

export type ObsStorageTier = 'single-az' | 'multi-az'

export interface ObsBillingConfig {
  storageTier: ObsStorageTier
  storagePricePerGbMonth: number
  egressPricePerGb: number
  readReqPricePer10k: number
  writeReqPricePer10k: number
  storagePackGb: number
  egressPackGbPerMonth: number
  /** 最近保存 ISO 时间戳（多端同步最新优先合并依据） */
  updatedAt?: string
}

export interface ObsDailyBucketMetrics {
  readReqs: number
  writeReqs: number
  egressBytes: number
  ingressBytes: number
}

export interface ObsStorageSnapshot {
  bucket: string
  remoteRoot: string
  totalBytes: number
  objectCount: number
  updatedAt: string
}

export interface ObsBillingLedger {
  schema: 1
  daily: Record<string, Record<string, ObsDailyBucketMetrics>>
  storageSnapshots: Record<string, ObsStorageSnapshot>
}

export interface ObsTrafficEvent {
  bucket: string
  reqClass?: 'read' | 'write'
  requests?: number
  readReqs?: number
  writeReqs?: number
  egressBytes?: number
  ingressBytes?: number
  at?: number
}

export interface ObsBillingStorageSummary {
  bytes: number
  gb: number
  objectCount: number
  billableGb: number
  packGb: number
  packUsagePct: number
  cost: number
  hasSnapshot: boolean
  updatedAt: string | null
}

export interface ObsBillingTrafficSummary {
  egressBytes: number
  egressGb: number
  billableEgressGb: number
  egressPackGbPerMonth: number
  egressCost: number
  ingressBytes: number
  ingressGb: number
}

export interface ObsBillingRequestsSummary {
  readReqs: number
  writeReqs: number
  totalReqs: number
  cost: number
}

export interface ObsBillingSummary {
  provider: 'huawei-obs'
  bucket: string
  endpoint: string
  remoteRoot: string
  range: BillingRange
  totalCost: number
  monthlyStorageCost: number
  storage: ObsBillingStorageSummary
  traffic: ObsBillingTrafficSummary
  requests: ObsBillingRequestsSummary
  config: ObsBillingConfig
  disclaimer: string
}

export interface CalculateObsBillingInput {
  range: BillingRange
  bucket: string
  endpoint: string
  remoteRoot: string
  ledger: ObsBillingLedger
  config: ObsBillingConfig
  now?: number
}

/** 1 GiB = 1024^3 字节（与对象存储容量口径一致） */
export const BYTES_PER_GB = 1024 * 1024 * 1024

/** 云端存储容量快照缓存有效期（12 小时） */
export const OBS_STORAGE_SNAPSHOT_TTL_MS = 12 * 60 * 60 * 1000

export const OBS_BILLING_CONFIG_FILE = 'obs-billing-config.json'
export const OBS_BILLING_LEDGER_FILE = 'obs-billing-ledger.json'

export const OBS_STORAGE_TIER_DEFAULT_PRICES: Readonly<Record<ObsStorageTier, number>> = {
  'single-az': 0.099,
  'multi-az': 0.12,
}

export const DEFAULT_OBS_PRICING: Readonly<ObsBillingConfig> = {
  storageTier: 'single-az',
  storagePricePerGbMonth: 0.099,
  egressPricePerGb: 0.5,
  readReqPricePer10k: 0.01,
  writeReqPricePer10k: 0.01,
  storagePackGb: 0,
  egressPackGbPerMonth: 0,
}

export const OBS_BILLING_DISCLAIMER =
  '按华为云 OBS 标准存储与公网流出/请求参考单价估算，公网上传免费；实际扣费以华为云官方账单为准'

const DATE_KEY_RE = /^\d{4}-\d{2}-\d{2}$/

const roundMoney = (v: number): number => Math.round(v * 1e6) / 1e6

function isValidNonNegNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0
}

function nonNegInt(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.round(v) : 0
}

function normalizeTier(raw: unknown): ObsStorageTier | null {
  if (raw === 'single-az' || raw === 'multi-az') return raw
  return null
}

function normalizeSnapshotRoot(remoteRoot: string): string {
  return String(remoteRoot ?? '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
}

export function obsBillingConfigPath(stateDir: string): string {
  return join(stateDir, OBS_BILLING_CONFIG_FILE)
}

export function obsBillingLedgerPath(stateDir: string): string {
  return join(stateDir, OBS_BILLING_LEDGER_FILE)
}

/** 共享华为云 OBS 计费配置文件路径：`<dataRoot>/shared/billing/obs-billing-config.json` */
export function sharedObsBillingConfigPath(dataRoot: string): string {
  return join(sharedBillingDir(dataRoot), OBS_BILLING_CONFIG_FILE)
}

/** 多设备华为云 OBS 流量/快照共享目录：`<dataRoot>/shared/billing/obs-devices` */
export function sharedObsBillingDevicesDir(dataRoot: string): string {
  return join(sharedBillingDir(dataRoot), 'obs-devices')
}

/** 指定设备在共享目录中的 OBS 账本镜像路径 */
export function sharedObsDeviceLedgerPath(dataRoot: string, deviceId: string): string {
  return join(sharedObsBillingDevicesDir(dataRoot), `${deviceId}.json`)
}

export function obsStorageSnapshotKey(bucket: string, remoteRoot: string): string {
  return `${String(bucket ?? '').trim()}::${normalizeSnapshotRoot(remoteRoot)}`
}

function parseIsoMsSafe(iso: unknown): number {
  if (typeof iso !== 'string' || iso.trim() === '') return 0
  const t = Date.parse(iso.trim())
  return Number.isFinite(t) && t > 0 ? t : 0
}

function normalizeConfig(raw: unknown): ObsBillingConfig {
  const obj = raw != null && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const storageTier = normalizeTier(obj.storageTier) ?? DEFAULT_OBS_PRICING.storageTier
  const defaultStoragePrice = OBS_STORAGE_TIER_DEFAULT_PRICES[storageTier]
  const updatedAt = typeof obj.updatedAt === 'string' && obj.updatedAt.trim() !== ''
    ? obj.updatedAt.trim()
    : undefined
  return {
    storageTier,
    storagePricePerGbMonth: isValidNonNegNum(obj.storagePricePerGbMonth)
      ? obj.storagePricePerGbMonth
      : defaultStoragePrice,
    egressPricePerGb: isValidNonNegNum(obj.egressPricePerGb)
      ? obj.egressPricePerGb
      : DEFAULT_OBS_PRICING.egressPricePerGb,
    readReqPricePer10k: isValidNonNegNum(obj.readReqPricePer10k)
      ? obj.readReqPricePer10k
      : DEFAULT_OBS_PRICING.readReqPricePer10k,
    writeReqPricePer10k: isValidNonNegNum(obj.writeReqPricePer10k)
      ? obj.writeReqPricePer10k
      : DEFAULT_OBS_PRICING.writeReqPricePer10k,
    storagePackGb: isValidNonNegNum(obj.storagePackGb)
      ? obj.storagePackGb
      : DEFAULT_OBS_PRICING.storagePackGb,
    egressPackGbPerMonth: isValidNonNegNum(obj.egressPackGbPerMonth)
      ? obj.egressPackGbPerMonth
      : DEFAULT_OBS_PRICING.egressPackGbPerMonth,
    ...(updatedAt != null ? { updatedAt } : {}),
  }
}

function readObsBillingConfigFile(file: string): ObsBillingConfig | null {
  if (!existsSync(file)) return null
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as unknown
    if (parsed == null || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    return normalizeConfig(parsed)
  } catch {
    return null
  }
}

function pickNewerObsConfig(
  localCfg: ObsBillingConfig | null,
  sharedCfg: ObsBillingConfig | null,
): ObsBillingConfig | null {
  if (localCfg == null) return sharedCfg
  if (sharedCfg == null) return localCfg
  const localTs = parseIsoMsSafe(localCfg.updatedAt)
  const sharedTs = parseIsoMsSafe(sharedCfg.updatedAt)
  return sharedTs > localTs ? sharedCfg : localCfg
}

/**
 * 读取华为云 OBS 计费配置（不存在或损坏时回退 `DEFAULT_OBS_PRICING`）。
 * 当传入 `dataRoot` 时，自动与 `<dataRoot>/shared/billing/obs-billing-config.json` 按 `updatedAt` 最新优先合并。
 */
export function readObsBillingConfig(stateDir: string, dataRoot?: string): ObsBillingConfig {
  const dir = typeof stateDir === 'string' ? stateDir.trim() : ''
  const dRoot = typeof dataRoot === 'string' ? dataRoot.trim() : ''
  const localCfg = dir !== '' ? readObsBillingConfigFile(obsBillingConfigPath(dir)) : null
  const sharedCfg = dRoot !== '' ? readObsBillingConfigFile(sharedObsBillingConfigPath(dRoot)) : null
  return pickNewerObsConfig(localCfg, sharedCfg) ?? { ...DEFAULT_OBS_PRICING }
}

/**
 * 局部更新并原子落盘华为云 OBS 计费配置（非法数值自动忽略，不污染既有有效配置）。
 * 当传入 `dataRoot` 时同步原子写入 `<dataRoot>/shared/billing/obs-billing-config.json`。
 */
export function saveObsBillingConfig(
  stateDir: string,
  patch: Partial<ObsBillingConfig>,
  dataRoot?: string,
): ObsBillingConfig {
  const prev = readObsBillingConfig(stateDir, dataRoot)
  const p = patch != null && typeof patch === 'object' ? patch : {}
  const nextTier = normalizeTier(p.storageTier) ?? prev.storageTier

  let nextStoragePrice = prev.storagePricePerGbMonth
  if (isValidNonNegNum(p.storagePricePerGbMonth)) {
    nextStoragePrice = p.storagePricePerGbMonth
  } else if (
    p.storagePricePerGbMonth === undefined
    && nextTier !== prev.storageTier
    && prev.storagePricePerGbMonth === OBS_STORAGE_TIER_DEFAULT_PRICES[prev.storageTier]
  ) {
    nextStoragePrice = OBS_STORAGE_TIER_DEFAULT_PRICES[nextTier]
  }

  const nextUpdatedAt = typeof p.updatedAt === 'string' && parseIsoMsSafe(p.updatedAt) > 0
    ? p.updatedAt.trim()
    : new Date().toISOString()

  const next: ObsBillingConfig = {
    storageTier: nextTier,
    storagePricePerGbMonth: nextStoragePrice,
    egressPricePerGb: isValidNonNegNum(p.egressPricePerGb)
      ? p.egressPricePerGb
      : prev.egressPricePerGb,
    readReqPricePer10k: isValidNonNegNum(p.readReqPricePer10k)
      ? p.readReqPricePer10k
      : prev.readReqPricePer10k,
    writeReqPricePer10k: isValidNonNegNum(p.writeReqPricePer10k)
      ? p.writeReqPricePer10k
      : prev.writeReqPricePer10k,
    storagePackGb: isValidNonNegNum(p.storagePackGb)
      ? p.storagePackGb
      : prev.storagePackGb,
    egressPackGbPerMonth: isValidNonNegNum(p.egressPackGbPerMonth)
      ? p.egressPackGbPerMonth
      : prev.egressPackGbPerMonth,
    updatedAt: nextUpdatedAt,
  }

  const text = JSON.stringify(next, null, 2) + '\n'
  const dir = typeof stateDir === 'string' ? stateDir.trim() : ''
  if (dir !== '') {
    mkdirSync(dir, { recursive: true })
    writeFileAtomic(obsBillingConfigPath(dir), text, 'utf8')
  }
  const dRoot = typeof dataRoot === 'string' ? dataRoot.trim() : ''
  if (dRoot !== '') {
    const sharedDir = sharedBillingDir(dRoot)
    mkdirSync(sharedDir, { recursive: true })
    writeFileAtomic(sharedObsBillingConfigPath(dRoot), text, 'utf8')
  }
  return next
}

/** 拉取资产库后：若共享 OBS 计费配置存在且较本机更新，原子回写至本机 `obs-billing-config.json` */
export function syncObsBillingConfigFromShared(stateDir: string, dataRoot: string): boolean {
  try {
    const dir = typeof stateDir === 'string' ? stateDir.trim() : ''
    const dRoot = typeof dataRoot === 'string' ? dataRoot.trim() : ''
    if (dir === '' || dRoot === '') return false
    const sharedCfg = readObsBillingConfigFile(sharedObsBillingConfigPath(dRoot))
    if (sharedCfg == null) return false
    const localFile = obsBillingConfigPath(dir)
    const localCfg = readObsBillingConfigFile(localFile)
    if (localCfg != null) {
      const localTs = parseIsoMsSafe(localCfg.updatedAt)
      const sharedTs = parseIsoMsSafe(sharedCfg.updatedAt)
      if (sharedTs <= localTs) return false
    }
    const text = JSON.stringify(sharedCfg, null, 2) + '\n'
    mkdirSync(dir, { recursive: true })
    writeFileAtomic(localFile, text, 'utf8')
    return true
  } catch {
    return false
  }
}

function emptyLedger(): ObsBillingLedger {
  return { schema: 1, daily: {}, storageSnapshots: {} }
}

function readObsBillingLedgerFile(file: string): ObsBillingLedger {
  if (!existsSync(file)) return emptyLedger()
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown> | null
    if (raw == null || typeof raw !== 'object') return emptyLedger()
    const out = emptyLedger()
    if (raw.daily != null && typeof raw.daily === 'object' && !Array.isArray(raw.daily)) {
      for (const [dateKey, bucketsObj] of Object.entries(raw.daily as Record<string, unknown>)) {
        if (!DATE_KEY_RE.test(dateKey) || bucketsObj == null || typeof bucketsObj !== 'object' || Array.isArray(bucketsObj)) {
          continue
        }
        const dayMap: Record<string, ObsDailyBucketMetrics> = {}
        for (const [bucket, metricsRaw] of Object.entries(bucketsObj as Record<string, unknown>)) {
          const b = bucket.trim()
          if (b === '' || metricsRaw == null || typeof metricsRaw !== 'object') continue
          const m = metricsRaw as Record<string, unknown>
          dayMap[b] = {
            readReqs: nonNegInt(m.readReqs),
            writeReqs: nonNegInt(m.writeReqs),
            egressBytes: nonNegInt(m.egressBytes),
            ingressBytes: nonNegInt(m.ingressBytes),
          }
        }
        if (Object.keys(dayMap).length > 0) out.daily[dateKey] = dayMap
      }
    }
    if (raw.storageSnapshots != null && typeof raw.storageSnapshots === 'object' && !Array.isArray(raw.storageSnapshots)) {
      for (const [key, snapRaw] of Object.entries(raw.storageSnapshots as Record<string, unknown>)) {
        if (snapRaw == null || typeof snapRaw !== 'object') continue
        const s = snapRaw as Record<string, unknown>
        const bucket = typeof s.bucket === 'string' ? s.bucket.trim() : ''
        if (bucket === '') continue
        const remoteRoot = typeof s.remoteRoot === 'string' ? normalizeSnapshotRoot(s.remoteRoot) : ''
        const updatedAt = typeof s.updatedAt === 'string' && s.updatedAt.trim() !== ''
          ? s.updatedAt.trim()
          : new Date(0).toISOString()
        const normKey = key.includes('::') ? key : obsStorageSnapshotKey(bucket, remoteRoot)
        out.storageSnapshots[normKey] = {
          bucket,
          remoteRoot,
          totalBytes: nonNegInt(s.totalBytes),
          objectCount: nonNegInt(s.objectCount),
          updatedAt,
        }
      }
    }
    return out
  } catch {
    return emptyLedger()
  }
}

const OBS_LEDGER_FLUSH_DEBOUNCE_MS = 500

interface PendingObsLedgerBuffer {
  dir: string
  daily: Record<string, Record<string, ObsDailyBucketMetrics>>
  timer: ReturnType<typeof setTimeout> | null
}

const pendingObsLedgerBuffers = new Map<string, PendingObsLedgerBuffer>()
let obsLedgerBeforeExitHooked = false

function ledgerBufferKey(stateDir: string): string {
  const norm = resolve(stateDir.trim())
  return process.platform === 'win32' ? norm.toLowerCase() : norm
}

function ensureObsLedgerBeforeExitHook(): void {
  if (obsLedgerBeforeExitHooked) return
  obsLedgerBeforeExitHooked = true
  try {
    process.once('beforeExit', () => {
      flushObsBillingLedger()
    })
  } catch { /* ignore */ }
}

/**
 * 将内存中按 `stateDir` 暂存的 OBS 流量/请求增量批量合并原子落盘。
 * 传入 `stateDir` 时仅刷新该目录，省略时刷新全部待落盘目录。
 */
export function flushObsBillingLedger(stateDir?: string): void {
  try {
    const flushOne = (buf: PendingObsLedgerBuffer): void => {
      if (buf.timer != null) {
        clearTimeout(buf.timer)
        buf.timer = null
      }
      const dates = Object.keys(buf.daily)
      if (dates.length === 0) return
      const ledger = readObsBillingLedgerFile(obsBillingLedgerPath(buf.dir))
      for (const dateKey of dates) {
        const dayDelta = buf.daily[dateKey]
        if (dayDelta == null) continue
        const targetDay = ledger.daily[dateKey] ?? {}
        for (const [bucket, delta] of Object.entries(dayDelta)) {
          const prev = targetDay[bucket] ?? { readReqs: 0, writeReqs: 0, egressBytes: 0, ingressBytes: 0 }
          targetDay[bucket] = {
            readReqs: prev.readReqs + delta.readReqs,
            writeReqs: prev.writeReqs + delta.writeReqs,
            egressBytes: prev.egressBytes + delta.egressBytes,
            ingressBytes: prev.ingressBytes + delta.ingressBytes,
          }
        }
        ledger.daily[dateKey] = targetDay
      }
      writeLedgerAtomic(buf.dir, ledger)
    }

    if (typeof stateDir === 'string') {
      const dir = stateDir.trim()
      if (dir === '') return
      const key = ledgerBufferKey(dir)
      const buf = pendingObsLedgerBuffers.get(key)
      if (buf == null) return
      pendingObsLedgerBuffers.delete(key)
      flushOne(buf)
      return
    }

    const all = [...pendingObsLedgerBuffers.values()]
    pendingObsLedgerBuffers.clear()
    for (const buf of all) {
      flushOne(buf)
    }
  } catch {
    // 记账落盘异常绝不阻断云同步主链路
  }
}

/** 读取本机按日聚合的 OBS 流量/请求账本与存储快照（容错回退空账本，读取前自动刷新内存缓冲） */
export function readObsBillingLedger(stateDir: string): ObsBillingLedger {
  const dir = typeof stateDir === 'string' ? stateDir.trim() : ''
  if (dir === '') return emptyLedger()
  flushObsBillingLedger(dir)
  return readObsBillingLedgerFile(obsBillingLedgerPath(dir))
}

/**
 * 推送资产库前调用：
 *  1. 将更新的本机 `obs-billing-config.json` 镜像到 `<dataRoot>/shared/billing/obs-billing-config.json`；
 *  2. 将本机 `<stateDir>/obs-billing-ledger.json` 镜像到 `<dataRoot>/shared/billing/obs-devices/<deviceId>.json`；
 * 仅在内容实际变化时写盘，避免无效变更触发同步。
 */
export function mirrorObsBillingToShared(stateDir: string, dataRoot: string): boolean {
  try {
    const dir = typeof stateDir === 'string' ? stateDir.trim() : ''
    const dRoot = typeof dataRoot === 'string' ? dataRoot.trim() : ''
    if (dir === '' || dRoot === '') return false

    let changed = false

    // 1) 镜像计费配置（仅当本机存在且比共享新或共享不存在时）
    const localCfg = readObsBillingConfigFile(obsBillingConfigPath(dir))
    if (localCfg != null) {
      const sharedCfgPath = sharedObsBillingConfigPath(dRoot)
      const sharedCfg = readObsBillingConfigFile(sharedCfgPath)
      const shouldWriteCfg = sharedCfg == null
        || parseIsoMsSafe(localCfg.updatedAt) > parseIsoMsSafe(sharedCfg.updatedAt)
      if (shouldWriteCfg) {
        const nextText = JSON.stringify(localCfg, null, 2) + '\n'
        let same = false
        if (existsSync(sharedCfgPath)) {
          try { same = readFileSync(sharedCfgPath, 'utf8') === nextText } catch { same = false }
        }
        if (!same) {
          mkdirSync(sharedBillingDir(dRoot), { recursive: true })
          writeFileAtomic(sharedCfgPath, nextText, 'utf8')
          changed = true
        }
      }
    }

    // 2) 镜像本机流量/请求与快照账本至 obs-devices/<deviceId>.json（镜像前先刷新待落盘内存缓冲）
    flushObsBillingLedger(dir)
    const localLedgerFile = obsBillingLedgerPath(dir)
    if (existsSync(localLedgerFile)) {
      const ledger = readObsBillingLedger(dir)
      const hasContent = Object.keys(ledger.daily).length > 0 || Object.keys(ledger.storageSnapshots).length > 0
      if (hasContent) {
        const devDir = sharedObsBillingDevicesDir(dRoot)
        const dst = sharedObsDeviceLedgerPath(dRoot, billingDeviceIdOf(dir))
        const nextText = JSON.stringify(ledger, null, 2) + '\n'
        let same = false
        if (existsSync(dst)) {
          try { same = readFileSync(dst, 'utf8') === nextText } catch { same = false }
        }
        if (!same) {
          mkdirSync(devDir, { recursive: true })
          writeFileAtomic(dst, nextText, 'utf8')
          changed = true
        }
      }
    }

    return changed
  } catch {
    return false
  }
}

/**
 * 读取多设备零冲突合账后的 OBS 账本：
 *  - 始终以本机 `<stateDir>/obs-billing-ledger.json` 为本设备权威数据；
 *  - 若传入 `dataRoot`，扫描 `<dataRoot>/shared/billing/obs-devices/*.json` 并跳过当前设备的 `<deviceId>.json`；
 *  - 各设备 `daily[dateKey][bucket]` 逐项相加；`storageSnapshots` 对同一 `bucket::remoteRoot` 取 `updatedAt` 最新的一份。
 */
export function readMergedObsBillingLedger(stateDir: string, dataRoot?: string): ObsBillingLedger {
  flushObsBillingLedger(stateDir)
  const merged = readObsBillingLedger(stateDir)
  const dRoot = typeof dataRoot === 'string' ? dataRoot.trim() : ''
  if (dRoot === '') return merged
  const devDir = sharedObsBillingDevicesDir(dRoot)
  if (!existsSync(devDir)) return merged

  const selfFile = `${billingDeviceIdOf(stateDir)}.json`
  try {
    const files = readdirSync(devDir)
      .filter((f) => f.endsWith('.json') && f !== selfFile)
      .sort()
    for (const f of files) {
      const remote = readObsBillingLedgerFile(join(devDir, f))
      for (const [dateKey, dayMap] of Object.entries(remote.daily)) {
        const targetDay = merged.daily[dateKey] ?? {}
        for (const [bucket, m] of Object.entries(dayMap)) {
          const prev = targetDay[bucket] ?? { readReqs: 0, writeReqs: 0, egressBytes: 0, ingressBytes: 0 }
          targetDay[bucket] = {
            readReqs: prev.readReqs + m.readReqs,
            writeReqs: prev.writeReqs + m.writeReqs,
            egressBytes: prev.egressBytes + m.egressBytes,
            ingressBytes: prev.ingressBytes + m.ingressBytes,
          }
        }
        if (Object.keys(targetDay).length > 0) merged.daily[dateKey] = targetDay
      }
      for (const [snapKey, remoteSnap] of Object.entries(remote.storageSnapshots)) {
        const cur = merged.storageSnapshots[snapKey]
        if (cur == null || parseIsoMsSafe(remoteSnap.updatedAt) > parseIsoMsSafe(cur.updatedAt)) {
          merged.storageSnapshots[snapKey] = remoteSnap
        }
      }
    }
  } catch { /* ignore */ }
  return merged
}

function writeLedgerAtomic(stateDir: string, ledger: ObsBillingLedger): void {
  mkdirSync(stateDir, { recursive: true })
  writeFileAtomic(obsBillingLedgerPath(stateDir), JSON.stringify(ledger, null, 2) + '\n', 'utf8')
}

/**
 * 累加记录一次华为云 OBS 流量与请求指标（按北京时间自然日与桶名聚合，先入内存缓冲，500ms 防抖批量原子落盘）。
 * 全部 IO 受 `try/catch` 保护，绝不因记账异常中断云同步主链路；不记录项目名或文件路径。
 */
export function recordObsTraffic(stateDir: string, event: ObsTrafficEvent): void {
  try {
    const dir = typeof stateDir === 'string' ? stateDir.trim() : ''
    const bucket = typeof event?.bucket === 'string' ? event.bucket.trim() : ''
    if (dir === '' || bucket === '') return

    const reqCount = nonNegInt(event.requests)
    let readReqs = nonNegInt(event.readReqs)
    let writeReqs = nonNegInt(event.writeReqs)
    if (event.reqClass === 'read') readReqs += reqCount
    else if (event.reqClass === 'write') writeReqs += reqCount

    const egressBytes = nonNegInt(event.egressBytes)
    const ingressBytes = nonNegInt(event.ingressBytes)
    if (readReqs === 0 && writeReqs === 0 && egressBytes === 0 && ingressBytes === 0) return

    const atMs = typeof event.at === 'number' && Number.isFinite(event.at) && event.at > 0
      ? event.at
      : Date.now()
    const dateKey = bjDateKey(atMs)

    const key = ledgerBufferKey(dir)
    let buf = pendingObsLedgerBuffers.get(key)
    if (buf == null) {
      buf = { dir, daily: {}, timer: null }
      pendingObsLedgerBuffers.set(key, buf)
    }
    const dayMap = buf.daily[dateKey] ?? {}
    const prev = dayMap[bucket] ?? { readReqs: 0, writeReqs: 0, egressBytes: 0, ingressBytes: 0 }
    dayMap[bucket] = {
      readReqs: prev.readReqs + readReqs,
      writeReqs: prev.writeReqs + writeReqs,
      egressBytes: prev.egressBytes + egressBytes,
      ingressBytes: prev.ingressBytes + ingressBytes,
    }
    buf.daily[dateKey] = dayMap

    ensureObsLedgerBeforeExitHook()
    if (buf.timer != null) clearTimeout(buf.timer)
    buf.timer = setTimeout(() => {
      buf.timer = null
      flushObsBillingLedger(buf.dir)
    }, OBS_LEDGER_FLUSH_DEBOUNCE_MS)
    buf.timer.unref?.()
  } catch {
    // 记账异常绝不阻断云同步
  }
}

/** 原子保存指定桶与根目录前缀的存储容量快照 */
export function saveObsStorageSnapshot(
  stateDir: string,
  snapshot: ObsStorageSnapshot,
): ObsStorageSnapshot {
  const norm: ObsStorageSnapshot = {
    bucket: String(snapshot.bucket ?? '').trim(),
    remoteRoot: normalizeSnapshotRoot(snapshot.remoteRoot),
    totalBytes: nonNegInt(snapshot.totalBytes),
    objectCount: nonNegInt(snapshot.objectCount),
    updatedAt: typeof snapshot.updatedAt === 'string' && snapshot.updatedAt.trim() !== ''
      ? snapshot.updatedAt.trim()
      : new Date().toISOString(),
  }
  const dir = typeof stateDir === 'string' ? stateDir.trim() : ''
  if (dir !== '' && norm.bucket !== '') {
    flushObsBillingLedger(dir)
    const ledger = readObsBillingLedger(dir)
    ledger.storageSnapshots[obsStorageSnapshotKey(norm.bucket, norm.remoteRoot)] = norm
    writeLedgerAtomic(dir, ledger)
  }
  return norm
}

/**
 * 基于已获取的全部远端项目与全局资产库 `SyncManifest` 纯本地推导云端存储容量与对象数（0 网络请求、0 流出流量）：
 *  - 累加全部非 `bundle` 文件的 `size`、各 manifest 的 `bundleSize`（如有）及 manifest 本身字节估算；
 *  - 仅更新本机 `<stateDir>/obs-billing-ledger.json` 的 `storageSnapshots`，绝不触碰 `<dataRoot>/shared/billing/`。
 */
export function updateObsStorageEstimateFromManifests(
  stateDir: string,
  input: {
    bucket: string
    remoteRoot: string
    manifests: readonly SyncManifest[]
    updatedAt?: string
  },
): ObsStorageSnapshot {
  let totalBytes = 0
  let objectCount = 0
  for (const manifest of input.manifests) {
    if (manifest == null) continue
    // .sync-manifest.json 对象本身
    objectCount += 1
    totalBytes += Buffer.byteLength(JSON.stringify(manifest), 'utf8')

    // 若存量旧桶仍有 small-bundle.zip，则计入其字节与 1 个对象
    const bundleBytes = nonNegInt(manifest.bundleSize)
    if (bundleBytes > 0 || Boolean(manifest.bundleSha256)) {
      totalBytes += bundleBytes
      objectCount += 1
    }

    // 全部独立存储对象（storage !== 'bundle'）
    const files = manifest.files
    if (files != null && typeof files === 'object') {
      for (const entry of Object.values(files)) {
        if (entry == null || entry.storage === 'bundle') continue
        totalBytes += nonNegInt(entry.size)
        objectCount += 1
      }
    }
  }
  flushObsBillingLedger(stateDir)
  return saveObsStorageSnapshot(stateDir, {
    bucket: input.bucket,
    remoteRoot: input.remoteRoot,
    totalBytes,
    objectCount,
    updatedAt: input.updatedAt ?? new Date().toISOString(),
  })
}

function parseDateKeyUtcDay(dateKey: string): number {
  const y = Number(dateKey.slice(0, 4))
  const m = Number(dateKey.slice(5, 7))
  const d = Number(dateKey.slice(8, 10))
  return Date.UTC(y, m - 1, d)
}

/**
 * 纯函数华为云 OBS 费用折算引擎：
 *  - 按与 `src/billing.ts` 一致的北京时间自然日边界（`today` / `7d` / `month` / `all`）聚合读/写请求与公网上下行流量；
 *  - 存储费支持标准存储资源包抵扣，按区间天数比例折算；
 *  - 公网流出流量费严格按华为云「自然月重置流量包」规则逐月抵扣后汇总；
 *  - 公网上传流量免费（0 元）。
 */
export function calculateObsBillingSummary(input: CalculateObsBillingInput): ObsBillingSummary {
  const nowMs = typeof input.now === 'number' && Number.isFinite(input.now) && input.now > 0
    ? input.now
    : Date.now()
  const range = input.range
  const bucket = String(input.bucket ?? '').trim()
  const endpoint = String(input.endpoint ?? '').trim()
  const remoteRoot = normalizeSnapshotRoot(input.remoteRoot)
  const config = normalizeConfig(input.config)
  const ledger = input.ledger ?? emptyLedger()

  const todayKey = bjDateKey(nowMs)
  const startKey = range === 'all' ? '' : bjDateKey(rangeStartMs(range, nowMs))

  const bjNow = new Date(nowMs + 8 * 3600_000)
  const bjYear = bjNow.getUTCFullYear()
  const bjMonth = bjNow.getUTCMonth()
  const currentDayOfMonth = bjNow.getUTCDate()
  const daysInCurrentMonth = new Date(Date.UTC(bjYear, bjMonth + 1, 0)).getUTCDate()

  let readReqs = 0
  let writeReqs = 0
  let egressBytes = 0
  let ingressBytes = 0
  const monthlyEgressBytes = new Map<string, number>()

  let minBucketDateKey = ''
  let maxBucketDateKey = ''

  for (const [dateKey, dayMap] of Object.entries(ledger.daily ?? {})) {
    if (!DATE_KEY_RE.test(dateKey) || dayMap == null) continue
    const m = dayMap[bucket]
    if (m == null) continue

    const dayRead = nonNegInt(m.readReqs)
    const dayWrite = nonNegInt(m.writeReqs)
    const dayEgress = nonNegInt(m.egressBytes)
    const dayIngress = nonNegInt(m.ingressBytes)
    const hasActivity = dayRead > 0 || dayWrite > 0 || dayEgress > 0 || dayIngress > 0

    if (hasActivity) {
      if (minBucketDateKey === '' || dateKey < minBucketDateKey) minBucketDateKey = dateKey
      if (maxBucketDateKey === '' || dateKey > maxBucketDateKey) maxBucketDateKey = dateKey
    }

    const included = range === 'all'
      ? true
      : (range === 'today'
        ? dateKey === todayKey
        : dateKey >= startKey && dateKey <= todayKey)
    if (!included) continue

    readReqs += dayRead
    writeReqs += dayWrite
    egressBytes += dayEgress
    ingressBytes += dayIngress

    if (dayEgress > 0) {
      const monthKey = dateKey.slice(0, 7)
      monthlyEgressBytes.set(monthKey, (monthlyEgressBytes.get(monthKey) ?? 0) + dayEgress)
    }
  }

  let trackedDays = 0
  if (minBucketDateKey !== '' && maxBucketDateKey !== '') {
    const diffMs = parseDateKeyUtcDay(maxBucketDateKey) - parseDateKeyUtcDay(minBucketDateKey)
    trackedDays = Math.max(1, Math.round(diffMs / 86_400_000) + 1)
  }

  const snapKey = obsStorageSnapshotKey(bucket, remoteRoot)
  const snapshot = ledger.storageSnapshots?.[snapKey] ?? null
  const hasSnapshot = snapshot != null
  const storageBytes = hasSnapshot ? nonNegInt(snapshot.totalBytes) : 0
  const objectCount = hasSnapshot ? nonNegInt(snapshot.objectCount) : 0
  const storageGb = storageBytes / BYTES_PER_GB
  const packGb = config.storagePackGb
  const billableStorageGb = Math.max(0, storageGb - packGb)
  const packUsagePct = packGb > 0 ? Math.round((storageGb / packGb) * 1000) / 10 : 0
  const monthlyStorageCost = roundMoney(billableStorageGb * config.storagePricePerGbMonth)

  let storageCost = 0
  if (monthlyStorageCost > 0) {
    if (range === 'today') {
      storageCost = roundMoney(monthlyStorageCost * (1 / daysInCurrentMonth))
    } else if (range === '7d') {
      storageCost = roundMoney(monthlyStorageCost * (7 / 30))
    } else if (range === 'month') {
      storageCost = roundMoney(monthlyStorageCost * (currentDayOfMonth / daysInCurrentMonth))
    } else {
      storageCost = roundMoney(monthlyStorageCost * (Math.max(1, trackedDays) / 30))
    }
  }

  let billableEgressGb = 0
  for (const monthBytes of monthlyEgressBytes.values()) {
    const monthGb = monthBytes / BYTES_PER_GB
    billableEgressGb += Math.max(0, monthGb - config.egressPackGbPerMonth)
  }
  const egressGb = egressBytes / BYTES_PER_GB
  const ingressGb = ingressBytes / BYTES_PER_GB
  const egressCost = roundMoney(billableEgressGb * config.egressPricePerGb)

  const requestCost = roundMoney(
    (readReqs / 10_000) * config.readReqPricePer10k
    + (writeReqs / 10_000) * config.writeReqPricePer10k,
  )

  const totalCost = roundMoney(storageCost + egressCost + requestCost)

  return {
    provider: 'huawei-obs',
    bucket,
    endpoint,
    remoteRoot,
    range,
    totalCost,
    monthlyStorageCost,
    storage: {
      bytes: storageBytes,
      gb: storageGb,
      objectCount,
      billableGb: billableStorageGb,
      packGb,
      packUsagePct,
      cost: storageCost,
      hasSnapshot,
      updatedAt: hasSnapshot ? snapshot.updatedAt : null,
    },
    traffic: {
      egressBytes,
      egressGb,
      billableEgressGb,
      egressPackGbPerMonth: config.egressPackGbPerMonth,
      egressCost,
      ingressBytes,
      ingressGb,
    },
    requests: {
      readReqs,
      writeReqs,
      totalReqs: readReqs + writeReqs,
      cost: requestCost,
    },
    config,
    disclaimer: OBS_BILLING_DISCLAIMER,
  }
}

/**
 * 精准校准华为云 OBS 当前同步根目录的云端容量与对象数，仅写入本机存储快照并返回最新快照
 * （不自动改写 `<dataRoot>/shared/billing/`，避免手动校准触发连锁全局资产库推送）。
 * 仅当当前云同步已连接华为云 OBS 时可执行。
 */
export async function refreshObsStorageSnapshot(
  stateDir: string,
  fetchFn?: FetchFn,
  signal?: AbortSignal,
  _dataRoot?: string,
): Promise<ObsStorageSnapshot> {
  const status = getCloudStatus(stateDir)
  const cfg = readAuthConfig(stateDir)
  if (status.provider !== 'huawei-obs' || !status.connected || cfg.obs == null) {
    throw new CloudSyncError('尚未连接华为云 OBS，无法校准云端容量', 'CLOUD_NOT_CONNECTED', 400)
  }
  const obs = cfg.obs
  const normRoot = normalizeRemoteRoot(cfg.remoteRoot)
  const prefix = normRoot !== '' ? `${normRoot}/` : ''
  const objects = await obsListAllObjectsByPrefix(obs, prefix, {
    fetchFn,
    proxyUrl: cfg.proxyUrl,
    baseDelayMs: fetchFn != null ? 0 : undefined,
    signal,
    onMetrics: (ev) => {
      recordObsTraffic(stateDir, {
        bucket: obs.bucket,
        reqClass: ev.reqClass,
        requests: ev.requests,
        egressBytes: ev.egressBytes,
        ingressBytes: ev.ingressBytes,
      })
    },
  })

  let totalBytes = 0
  for (const obj of objects) {
    totalBytes += nonNegInt(obj.size)
  }
  return saveObsStorageSnapshot(stateDir, {
    bucket: obs.bucket,
    remoteRoot: normRoot,
    totalBytes,
    objectCount: objects.length,
    updatedAt: new Date().toISOString(),
  })
}

/** 便捷汇总：仅当当前已连接华为云 OBS 时返回估算摘要（传入 `dataRoot` 时启用多设备合账与最新配置合并），否则返回 `null` */
export function buildObsBillingSummaryForState(
  stateDir: string,
  range: BillingRange,
  now?: number,
  dataRoot?: string,
): ObsBillingSummary | null {
  const status = getCloudStatus(stateDir)
  if (status.provider !== 'huawei-obs' || status.connected !== true || status.obs == null) {
    return null
  }
  const ledger = readMergedObsBillingLedger(stateDir, dataRoot)
  const config = readObsBillingConfig(stateDir, dataRoot)
  return calculateObsBillingSummary({
    range,
    bucket: status.obs.bucket,
    endpoint: status.obs.endpoint,
    remoteRoot: status.remoteRoot,
    ledger,
    config,
    now,
  })
}
