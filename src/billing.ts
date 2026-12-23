/**
 * 全域 AI 账单聚合与轻量直连账本（project 层）。
 *
 * 双源合一汇总（严格复用 `src/usage.ts` 官方高低峰单价 `costOf` / `priceTierOf` / `isPeak` / `TOOL_CALL_PRICE`）：
 *  - 来源 A（全项目会话账本）：汇总全部已登记项目的 `.plan-board/usage.json`（按 `owner` / `sessions.ndjson` / 节点属性区分
 *    `write` / `review` / `deliverable` / `ppt`）+ 各项目 `im-threads.json` 的项目会话日志 + `<stateDir>/home-im-threads.json`
 *    的首页工作台助手会话日志（带会话级 mtime/size 缓存，避免重复解压）；
 *  - 来源 B（轻量直连流水 `<stateDir>/ai-billing.jsonl`）：追加式 JSONL 账本，记录不产生独立 DSH 会话文件的轻量调用
 *    （`quickllm` AI 润色、PPT 生成/拆页、自动总结对话主题及补充子代理调用等）。
 *
 * 同步计算 KV 缓存节省估算 `savedByCache`（按 `cacheRead` 的未命中价与命中价之差折算）。
 */
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { writeFileAtomic } from './fsretry.js'
import {
  TOOL_CALL_PRICE,
  estimateCallCost,
  normalizeModelRoute,
  parseUsageCache,
  priceTierOf,
  usageFileOf,
  type NormalizedModelRoute,
  type PricingMode,
} from './usage.js'
import {
  AI_MODEL_PRICING_FILE,
  ASR_PRICE_PER_MINUTE,
  BILLING_CATEGORIES,
  BILLING_CATEGORY_LABELS,
  BILLING_FOLD_CACHE_FILE,
  BILLING_LEDGER_KEEP_RECENT,
  BILLING_LEDGER_MAX_BYTES,
  BILLING_LEDGER_MAX_LINES,
  HOME_BILLING_PROJECT,
  HOME_BILLING_PROJECT_NAME,
  MAX_DISK_FOLD_CACHE_ENTRIES,
  asrCostOf,
  billingDeviceIdOf,
  billingFileOf,
  bjDateKey,
  bjDayStartMs,
  buildDailySeries,
  bumpBillingSummaryEpoch,
  classifyUsageSession,
  clearBillingLedgerCacheForTest,
  compactBillingLedgerIfNeeded,
  createBillingFilterMatcher,
  createModelAggregator,
  dirKeyLocal,
  findCustomRuleForRoute,
  foldSessionEventsDetailed,
  formatBillingCsv,
  getBillingSummaryEpoch,
  groupFoldedCallsByModel,
  inRange,
  isBillingCategory,
  mirrorLocalAiBillingToShared,
  modelPricingConfigPath,
  normDirLocal,
  normalizeBillingRange,
  normalizeFoldedCallEvent,
  normalizeModelPriceRule,
  normalizeModelPricingTargetKey,
  normalizeTokenUsage,
  parseIsoMs,
  posInt,
  posNum,
  pricingModeLabel,
  rangeStartMs,
  readBillingLedger,
  readCachedFileParse,
  readDiskSessionFoldCache,
  readModelPricingConfig,
  readRegisteredProjects,
  readSharedBillingLedgers,
  remoteBaseName,
  roundMoney,
  saveModelPricingRule,
  savedByCacheOf,
  sharedAiBillingDevicesDir,
  sharedBillingDir,
  sharedImBillingDevicesDir,
  sharedModelPricingConfigPath,
  writeDiskSessionFoldCache,
  type BillingModelRow,
  type BillingProviderRow,
  type DailyAcc,
  type DiskFoldCacheEntry,
  type FoldedCallEvent,
  type ModelPricingConfigFile,
  type NormalizedTokenUsage,
} from './billing-models.js'
import {
  clearSessionLogIndexForTest,
  findSessionLog,
  hasSessionLogInIndex,
  parseFrames,
  withSessionLogLookupBatch,
} from './sessionlog.js'
import { HOME_IM_SCOPE, homeImThreadsFile, readIdeaThreads, type ImIdeaThread } from './imstore.js'
import { boardFile, load, readSessions, sessionsFile } from './store.js'
import type { Board, Unit } from './schema.js'

export {
  AI_MODEL_PRICING_FILE,
  ASR_PRICE_PER_MINUTE,
  BILLING_CATEGORIES,
  BILLING_CATEGORY_LABELS,
  BILLING_LEDGER_KEEP_RECENT,
  BILLING_LEDGER_MAX_BYTES,
  BILLING_LEDGER_MAX_LINES,
  HOME_BILLING_PROJECT,
  HOME_BILLING_PROJECT_NAME,
  asrCostOf,
  billingDeviceIdOf,
  billingFileOf,
  bjDateKey,
  bjDayStartMs,
  compactBillingLedgerIfNeeded,
  foldSessionEventsDetailed,
  formatBillingCsv,
  isBillingCategory,
  mirrorLocalAiBillingToShared,
  modelPricingConfigPath,
  normalizeBillingRange,
  normalizeModelPriceRule,
  normalizeModelPricingTargetKey,
  normalizeTokenUsage,
  pricingModeLabel,
  rangeStartMs,
  readBillingLedger,
  readModelPricingConfig,
  readSharedBillingLedgers,
  saveModelPricingRule,
  savedByCacheOf,
  sharedAiBillingDevicesDir,
  sharedBillingDir,
  sharedImBillingDevicesDir,
  sharedModelPricingConfigPath,
  type BillingModelRow,
  type BillingProviderRow,
  type FoldedCallEvent,
  type ModelPricingConfigFile,
  type NormalizedTokenUsage,
}

export type BillingCategory =
  | 'write'
  | 'review'
  | 'chat'
  | 'polish'
  | 'ppt'
  | 'deliverable'
  | 'title'
  | 'asr'

export type BillingRange = 'today' | '7d' | 'month' | 'all'

export const BILLING_DISCLAIMER = 'DeepSeek 官方模型按高低峰单价逐次折算（法定节假日未单独扣减），外接渠道默认按套餐不计价或依自定义单价估算，实际扣费以官方账单为准'

export interface BillingRecord {
  at: number
  category: BillingCategory
  project: string
  projectName: string
  label: string
  /** 可选：LLM 渠道标识（如 deepseek / workbuddy / qwenwork；老记录缺失时按模型归属） */
  provider?: string
  model: string
  in: number
  cacheRead: number
  cacheWrite: number
  out: number
  total: number
  cost: number
  savedByCache: number
  searches: number
  fetches: number
  toolCost: number
  /** 语音转文字（ASR）音频时长（毫秒，非语音记录省略或为 0） */
  audioMs?: number
  /** 删除对话/项目归档时的原始会话 ID（用于幂等归档与防双算护栏） */
  sourceSessionId?: string
  /** 按日无损折叠汇总时记录的原始调用次数（未折叠明细省略，默认按 1 计） */
  calls?: number
}

export interface CompactBillingLedgerOptions {
  maxBytes?: number
  maxLines?: number
  keepRecent?: number
  /** 可选：折叠落盘后若传入 stateDir 与 dataRoot，自动刷新共享镜像 */
  stateDir?: string
  dataRoot?: string
}

export interface CompactBillingLedgerResult {
  compacted: boolean
  beforeLines: number
  afterLines: number
  beforeBytes: number
  afterBytes: number
}

export interface AppendBillingInput {
  at?: number
  category: BillingCategory
  project?: string
  projectName?: string
  label?: string
  provider?: string
  model?: string
  in?: number
  cacheRead?: number
  cacheWrite?: number
  out?: number
  total?: number
  cost?: number
  savedByCache?: number
  searches?: number
  fetches?: number
  toolCost?: number
  audioMs?: number
  sourceSessionId?: string
}

export interface BillingTotals {
  /** 总折算费用（元）= tokenCost + toolCost */
  totalCost: number
  /** 模型 Token 折算费用（元） */
  tokenCost: number
  /** 联网搜索、网页抓取及语音转写工具费（元） */
  toolCost: number
  in: number
  cacheRead: number
  cacheWrite: number
  out: number
  total: number
  /** 缓存命中率（0–100，按 cacheRead / (in + cacheRead + cacheWrite) 计算） */
  cacheHitRate: number
  /** 缓存节省估算（元） */
  savedByCache: number
  searches: number
  fetches: number
  calls: number
  audioMs?: number
}

export interface BillingCategoryRow {
  category: BillingCategory
  label: string
  cost: number
  tokenCost: number
  toolCost: number
  total: number
  in: number
  cacheRead: number
  cacheWrite: number
  out: number
  savedByCache: number
  searches: number
  fetches: number
  calls: number
  audioMs?: number
  /** 占总费用百分比（0–100） */
  share: number
}

export interface BillingProjectRow {
  project: string
  projectName: string
  isHome: boolean
  exists: boolean
  cost: number
  tokenCost: number
  toolCost: number
  total: number
  in: number
  cacheRead: number
  cacheWrite: number
  out: number
  cacheHitRate: number
  savedByCache: number
  searches: number
  fetches: number
  calls: number
  lastAt: number
}

export interface BillingDailyPoint {
  date: string
  cost: number
  tokenCost: number
  toolCost: number
  total: number
  calls: number
  savedByCache: number
}

export interface BillingRecentItem {
  at: number
  category: BillingCategory
  categoryLabel: string
  project: string
  projectName: string
  isHome: boolean
  label: string
  provider?: string
  providerLabel?: string
  pricingMode?: PricingMode
  model: string
  in: number
  cacheRead: number
  cacheWrite: number
  out: number
  total: number
  cost: number
  toolCost: number
  totalCost: number
  savedByCache: number
  searches: number
  fetches: number
  audioMs?: number
  source: 'usage' | 'im' | 'home-im' | 'direct'
}

export interface BillingSummary {
  range: BillingRange
  generatedAt: number
  disclaimer: string
  totals: BillingTotals
  byCategory: BillingCategoryRow[]
  byProject: BillingProjectRow[]
  byModel: BillingModelRow[]
  byProvider: BillingProviderRow[]
  daily: BillingDailyPoint[]
  recent: BillingRecentItem[]
}

export interface BuildBillingSummaryOptions {
  stateDir: string
  /** 全局业务数据根（传入时启用 `<dataRoot>/shared/billing/` 多设备合账与跨电脑项目归并） */
  dataRoot?: string
  range?: BillingRange
  /** 宿主 DSH_HOME 目录（用于定位并带 mtime/size 缓存读取会话日志） */
  dshHome?: string
  /** 可选会话事件直读注入（单测隔离/兜底） */
  readSessionEvents?: (sessionId: string) => unknown[]
  /** 额外纳入汇总的项目清单（单测或未入 projects.json 的场景） */
  extraProjects?: Array<{ path: string; name?: string }>
  /** 当前时间毫秒（单测可控时间窗口） */
  now?: number
  /** 返回 recent 明细条数上限（默认 50） */
  maxRecent?: number
  /** 按渠道筛选（作用于 totals / byCategory / byProject / daily / recent；byModel 与 byProvider 保持全量） */
  providerFilter?: string
  /** 按单个规范模型键 `provider::model` 筛选 */
  modelKeyFilter?: string
  /** 可选：宿主注册渠道 ID（小写）→ 展示名称映射 */
  providerNames?: Readonly<Record<string, string>>
}

/** 追加一条轻量直连账单流水至 `<stateDir>/ai-billing.jsonl`（失败静默降级，绝不阻断主业务） */
export function appendBillingRecord(
  stateDir: string,
  input: AppendBillingInput,
  dataRoot?: string,
): BillingRecord | null {
  const dir = typeof stateDir === 'string' ? stateDir.trim() : ''
  if (dir === '') return null
  const at = typeof input.at === 'number' && Number.isFinite(input.at) && input.at > 0 ? Math.round(input.at) : Date.now()
  const category: BillingCategory = isBillingCategory(input.category) ? input.category : 'chat'
  const rawProject = typeof input.project === 'string' ? input.project.trim() : ''
  const isHome = rawProject === '' || rawProject === HOME_BILLING_PROJECT
  const project = isHome ? HOME_BILLING_PROJECT : normDirLocal(rawProject)
  const projectName = isHome
    ? HOME_BILLING_PROJECT_NAME
    : (typeof input.projectName === 'string' && input.projectName.trim() !== ''
      ? input.projectName.trim()
      : basename(project))
  const label = typeof input.label === 'string' && input.label.trim() !== ''
    ? input.label.trim().slice(0, 160)
    : BILLING_CATEGORY_LABELS[category]
  const provider = typeof input.provider === 'string' ? input.provider.trim() : ''
  const model = typeof input.model === 'string' ? input.model.trim() : ''

  let inTok = posInt(input.in)
  const cacheRead = posInt(input.cacheRead)
  const cacheWrite = posInt(input.cacheWrite)
  const out = posInt(input.out)
  const rawTotal = posInt(input.total)
  if (inTok + cacheRead + cacheWrite + out === 0 && rawTotal > 0) inTok = rawTotal
  const total = inTok + cacheRead + cacheWrite + out
  const searches = posInt(input.searches)
  const fetches = posInt(input.fetches)
  const audioMs = posInt(input.audioMs)
  const hasExplicitToolCost = typeof input.toolCost === 'number' && Number.isFinite(input.toolCost) && input.toolCost > 0
  if (total === 0 && searches === 0 && fetches === 0 && audioMs === 0 && !hasExplicitToolCost) return null

  const customRules = readModelPricingConfig(dir, dataRoot)
  const est = estimateCallCost(
    { input: inTok, cacheRead, cacheWrite, output: out },
    { provider, model },
    at,
    customRules,
  )
  const cost = typeof input.cost === 'number' && Number.isFinite(input.cost) && input.cost >= 0
    ? roundMoney(input.cost)
    : roundMoney(est.cost)
  const savedByCache = typeof input.savedByCache === 'number' && Number.isFinite(input.savedByCache) && input.savedByCache >= 0
    ? roundMoney(input.savedByCache)
    : roundMoney(est.savedByCache)
  const toolCost = typeof input.toolCost === 'number' && Number.isFinite(input.toolCost) && input.toolCost >= 0
    ? roundMoney(input.toolCost)
    : roundMoney(searches * TOOL_CALL_PRICE.search + fetches * TOOL_CALL_PRICE.fetch + (category === 'asr' ? asrCostOf(audioMs) : 0))
  const sourceSessionId = typeof input.sourceSessionId === 'string' ? input.sourceSessionId.trim() : ''

  const record: BillingRecord = {
    at,
    category,
    project,
    projectName,
    label,
    ...(provider !== '' ? { provider } : {}),
    model,
    in: inTok,
    cacheRead,
    cacheWrite,
    out,
    total,
    cost,
    savedByCache,
    searches,
    fetches,
    toolCost,
    ...(audioMs > 0 ? { audioMs } : {}),
    ...(sourceSessionId !== '' ? { sourceSessionId } : {}),
  }
  try {
    const file = billingFileOf(dir)
    mkdirSync(dirname(file), { recursive: true })
    let prevSrcSize = 0
    try {
      if (existsSync(file)) prevSrcSize = statSync(file).size
    } catch {
      prevSrcSize = 0
    }
    const lineBuf = Buffer.from(JSON.stringify(record) + '\n', 'utf8')
    appendFileSync(file, lineBuf)

    const compactRes = compactBillingLedgerIfNeeded(file)
    const dRoot = typeof dataRoot === 'string' ? dataRoot.trim() : ''
    if (dRoot !== '') {
      if (compactRes.compacted) {
        mirrorLocalAiBillingToShared(dir, dRoot)
      } else {
        let incrementalDone = false
        if (prevSrcSize > 0) {
          try {
            const dstDir = sharedAiBillingDevicesDir(dRoot)
            const dst = join(dstDir, `${billingDeviceIdOf(dir)}.jsonl`)
            if (existsSync(dst) && statSync(dst).size === prevSrcSize) {
              appendFileSync(dst, lineBuf)
              incrementalDone = true
            }
          } catch {
            incrementalDone = false
          }
        }
        if (!incrementalDone) {
          mirrorLocalAiBillingToShared(dir, dRoot)
        }
      }
    }
    bumpBillingSummaryEpoch()
    return record
  } catch {
    return null
  }
}

/* ---------------- 来源 A：会话事件日志逐次折叠 + mtime/size 缓存 ---------------- */

export interface SharedImBillingSnapshot {
  schema: 1
  updatedAt: string
  sessions: Record<string, FoldedCallEvent[]>
}

interface SessionFoldCacheEntry {
  file: string
  mtimeMs: number
  size: number
  calls: FoldedCallEvent[]
  /** 上次校验 `statSync` 的时间戳（2000ms 内直接复用内存结果） */
  checkedAt: number
}

const sessionFoldCache = new Map<string, SessionFoldCacheEntry>()
const diskFoldEntriesByStateDir = new Map<string, Map<string, DiskFoldCacheEntry>>()
const hydratedFoldCacheStateDirs = new Set<string>()
const dirtyFoldCacheStateDirs = new Set<string>()
const MAX_SESSION_FOLD_CACHE = 2048
const SESSION_FOLD_STAT_RECHECK_MS = 2000
const MAX_COLD_USAGE_DECOMPRESSIONS = 4

interface BillingSummaryCacheEntry {
  at: number
  epoch: number
  summary: BillingSummary
}

const billingSummaryResultCache = new Map<string, BillingSummaryCacheEntry>()
const BILLING_SUMMARY_TTL_MS = 1500
const MAX_BILLING_SUMMARY_CACHE = 32

function foldCacheKeyOf(dshHome: string, sid: string): string {
  return `${dirKeyLocal(dshHome)}\0${sid}`
}

function hydrateDiskFoldCacheIfNeeded(stateDir: string | undefined, dshHome: string | undefined): void {
  const sDir = typeof stateDir === 'string' ? stateDir.trim() : ''
  const home = typeof dshHome === 'string' ? dshHome.trim() : ''
  if (sDir === '' || home === '') return
  const sKey = dirKeyLocal(sDir)
  let diskMap = diskFoldEntriesByStateDir.get(sKey)
  if (!hydratedFoldCacheStateDirs.has(sKey)) {
    hydratedFoldCacheStateDirs.add(sKey)
    diskMap = readDiskSessionFoldCache(sDir)
    diskFoldEntriesByStateDir.set(sKey, diskMap)
  }
  if (diskMap == null || diskMap.size === 0) return
  const homePrefix = dirKeyLocal(home)
  for (const [sid, entry] of diskMap.entries()) {
    const fileKey = dirKeyLocal(entry.file)
    if (!fileKey.startsWith(homePrefix)) continue
    const ck = foldCacheKeyOf(home, sid)
    if (!sessionFoldCache.has(ck)) {
      sessionFoldCache.set(ck, {
        file: entry.file,
        mtimeMs: entry.mtimeMs,
        size: entry.size,
        calls: entry.calls,
        checkedAt: 0,
      })
    }
  }
}

function recordDiskFoldEntry(stateDir: string | undefined, sid: string, entry: DiskFoldCacheEntry): void {
  const sDir = typeof stateDir === 'string' ? stateDir.trim() : ''
  if (sDir === '') return
  const sKey = dirKeyLocal(sDir)
  let diskMap = diskFoldEntriesByStateDir.get(sKey)
  if (diskMap == null) {
    diskMap = hydratedFoldCacheStateDirs.has(sKey) ? new Map() : readDiskSessionFoldCache(sDir)
    hydratedFoldCacheStateDirs.add(sKey)
    diskFoldEntriesByStateDir.set(sKey, diskMap)
  }
  diskMap.delete(sid)
  diskMap.set(sid, entry)
  if (diskMap.size > MAX_DISK_FOLD_CACHE_ENTRIES) {
    const oldest = diskMap.keys().next().value
    if (oldest !== undefined) diskMap.delete(oldest)
  }
  dirtyFoldCacheStateDirs.add(sKey)
}

function flushDiskFoldCacheIfDirty(stateDir: string | undefined): void {
  const sDir = typeof stateDir === 'string' ? stateDir.trim() : ''
  if (sDir === '') return
  const sKey = dirKeyLocal(sDir)
  if (!dirtyFoldCacheStateDirs.has(sKey)) return
  dirtyFoldCacheStateDirs.delete(sKey)
  const diskMap = diskFoldEntriesByStateDir.get(sKey)
  if (diskMap != null && diskMap.size > 0) {
    writeDiskSessionFoldCache(sDir, diskMap)
  }
}

/** 单测用：清空内存 mtime/size 缓存、折叠磁盘加载态、会话索引与账单结果 TTL 缓存 */
export function clearBillingCacheForTest(): void {
  sessionFoldCache.clear()
  diskFoldEntriesByStateDir.clear()
  hydratedFoldCacheStateDirs.clear()
  dirtyFoldCacheStateDirs.clear()
  billingSummaryResultCache.clear()
  clearBillingLedgerCacheForTest()
  clearSessionLogIndexForTest()
}

interface ReadFoldedOptions {
  nowMs?: number
  stateDir?: string
  cacheOnly?: boolean
  onColdDecompress?: () => void
}

function readFoldedSessionCalls(
  sessionId: string,
  fallbackAt: number,
  dshHome?: string,
  readSessionEvents?: (sid: string) => unknown[],
  readOpts?: ReadFoldedOptions,
): FoldedCallEvent[] {
  const sid = sessionId.trim()
  if (sid === '') return []
  const home = typeof dshHome === 'string' ? dshHome.trim() : ''
  const checkNow = typeof readOpts?.nowMs === 'number' && Number.isFinite(readOpts.nowMs)
    ? readOpts.nowMs
    : Date.now()

  if (home !== '') {
    const ck = foldCacheKeyOf(home, sid)
    const hit = sessionFoldCache.get(ck)
    if (hit != null) {
      if (hit.checkedAt > 0 && checkNow >= hit.checkedAt && checkNow - hit.checkedAt < SESSION_FOLD_STAT_RECHECK_MS) {
        return hit.calls
      }
      try {
        const st = statSync(hit.file)
        if (st.mtimeMs === hit.mtimeMs && st.size === hit.size) {
          hit.checkedAt = checkNow
          return hit.calls
        }
        if (readOpts?.cacheOnly === true) return []
        const events = parseFrames(readFileSync(hit.file))
        const calls = foldSessionEventsDetailed(events, fallbackAt || st.mtimeMs)
        const updated: SessionFoldCacheEntry = {
          file: hit.file,
          mtimeMs: st.mtimeMs,
          size: st.size,
          calls,
          checkedAt: checkNow,
        }
        sessionFoldCache.delete(ck)
        sessionFoldCache.set(ck, updated)
        recordDiskFoldEntry(readOpts?.stateDir, sid, { file: hit.file, mtimeMs: st.mtimeMs, size: st.size, calls })
        readOpts?.onColdDecompress?.()
        return calls
      } catch {
        sessionFoldCache.delete(ck)
      }
    }

    if (readOpts?.cacheOnly === true) return []

    const file = findSessionLog(home, sid)
    if (file != null) {
      try {
        const st = statSync(file)
        const events = parseFrames(readFileSync(file))
        const calls = foldSessionEventsDetailed(events, fallbackAt || st.mtimeMs)
        if (sessionFoldCache.size >= MAX_SESSION_FOLD_CACHE) {
          const oldestKey = sessionFoldCache.keys().next().value
          if (oldestKey != null) sessionFoldCache.delete(oldestKey)
        }
        sessionFoldCache.set(ck, { file, mtimeMs: st.mtimeMs, size: st.size, calls, checkedAt: checkNow })
        recordDiskFoldEntry(readOpts?.stateDir, sid, { file, mtimeMs: st.mtimeMs, size: st.size, calls })
        readOpts?.onColdDecompress?.()
        return calls
      } catch {
        // 读盘异常时尝试回落到注入读取器
      }
    }
  }
  if (readOpts?.cacheOnly === true) return []
  if (typeof readSessionEvents === 'function') {
    try {
      const events = readSessionEvents(sid)
      if (Array.isArray(events) && events.length > 0) {
        return foldSessionEventsDetailed(events, fallbackAt)
      }
    } catch { /* ignore */ }
  }
  return []
}

function sumCallsTokens(calls: readonly FoldedCallEvent[]): number {
  let sum = 0
  for (const c of calls) sum += c.total
  return sum
}

function isMoreCompleteCalls(candidate: readonly FoldedCallEvent[], current: readonly FoldedCallEvent[]): boolean {
  if (candidate.length !== current.length) return candidate.length > current.length
  return sumCallsTokens(candidate) > sumCallsTokens(current)
}

/**
 * 将本机全部已登记项目会话及首页工作台助手会话的折叠费用快照镜像至
 * `<dataRoot>/shared/billing/im-sessions/<deviceId>.json`（内容未变化时跳过写盘）。
 */
export function mirrorLocalImBillingSnapshotsToShared(
  stateDir: string,
  dataRoot: string,
  opts?: {
    dshHome?: string
    extraProjects?: Array<{ path: string; name?: string }>
    readSessionEvents?: (sessionId: string) => unknown[]
  },
): boolean {
  try {
    const sDir = typeof stateDir === 'string' ? stateDir.trim() : ''
    const dRoot = typeof dataRoot === 'string' ? dataRoot.trim() : ''
    if (sDir === '' || dRoot === '') return false

    return withSessionLogLookupBatch(opts?.dshHome, () => {
      hydrateDiskFoldCacheIfNeeded(sDir, opts?.dshHome)
      const projectDirs = new Map<string, string>()
      for (const p of readRegisteredProjects(sDir)) {
        projectDirs.set(dirKeyLocal(p.path), p.path)
      }
      for (const extra of opts?.extraProjects ?? []) {
        const norm = normDirLocal(extra.path)
        if (norm !== '' && !projectDirs.has(dirKeyLocal(norm))) {
          projectDirs.set(dirKeyLocal(norm), norm)
        }
      }

      const sessionMeta = new Map<string, number>()
      for (const project of projectDirs.values()) {
        if (!existsSync(project)) continue
        for (const th of readIdeaThreads(project)) {
          const sid = th.sessionId.trim()
          if (sid === '') continue
          const fallbackAt = parseIsoMs(th.updatedAt) || parseIsoMs(th.createdAt)
          const prev = sessionMeta.get(sid) ?? 0
          if (fallbackAt >= prev) sessionMeta.set(sid, fallbackAt)
        }
      }
      const homeThreads = readIdeaThreads(HOME_IM_SCOPE, homeImThreadsFile(sDir))
      for (const th of homeThreads) {
        const sid = th.sessionId.trim()
        if (sid === '') continue
        const fallbackAt = parseIsoMs(th.updatedAt) || parseIsoMs(th.createdAt)
        const prev = sessionMeta.get(sid) ?? 0
        if (fallbackAt >= prev) sessionMeta.set(sid, fallbackAt)
      }

      const sortedIds = [...sessionMeta.keys()].sort()
      const sessions: Record<string, FoldedCallEvent[]> = {}
      let count = 0
      const nowMs = Date.now()
      for (const sid of sortedIds) {
        const calls = readFoldedSessionCalls(sid, sessionMeta.get(sid) ?? 0, opts?.dshHome, opts?.readSessionEvents, {
          nowMs,
          stateDir: sDir,
        })
        if (calls.length > 0) {
          sessions[sid] = calls
          count += 1
        }
      }
      flushDiskFoldCacheIfDirty(sDir)
      if (count === 0) return false

      const dstDir = sharedImBillingDevicesDir(dRoot)
      const dst = join(dstDir, `${billingDeviceIdOf(sDir)}.json`)
      const nextSessionsJson = JSON.stringify(sessions)
      if (existsSync(dst)) {
        try {
          const prev = JSON.parse(readFileSync(dst, 'utf8')) as { sessions?: unknown } | null
          if (prev?.sessions != null && JSON.stringify(prev.sessions) === nextSessionsJson) {
            return false
          }
        } catch { /* 旧文件损坏时重写 */ }
      }

      const payload: SharedImBillingSnapshot = {
        schema: 1,
        updatedAt: new Date().toISOString(),
        sessions,
      }
      mkdirSync(dstDir, { recursive: true })
      writeFileAtomic(dst, JSON.stringify(payload, null, 2) + '\n', 'utf8')
      return true
    })
  } catch {
    return false
  }
}

/**
 * 读取 `<dataRoot>/shared/billing/im-sessions/*.json` 合并各设备 IM 会话费用快照（按文件 `mtimeMs + size` 缓存解析）。
 * 同一 `sessionId` 若存在于多设备快照中，优先保留事件条数更多（相同则总 Token 更大）的一份。
 */
export function readSharedImSessionCallsMap(dataRoot: string): Map<string, FoldedCallEvent[]> {
  const out = new Map<string, FoldedCallEvent[]>()
  const dRoot = typeof dataRoot === 'string' ? dataRoot.trim() : ''
  if (dRoot === '') return out
  const dir = sharedImBillingDevicesDir(dRoot)
  if (!existsSync(dir)) return out
  try {
    const files = readdirSync(dir)
      .filter((f) => f.endsWith('.json'))
      .sort()
    for (const f of files) {
      const fullPath = join(dir, f)
      const entries = readCachedFileParse<Array<[string, FoldedCallEvent[]]>>('shared-im', fullPath, () => {
        try {
          const parsed = JSON.parse(readFileSync(fullPath, 'utf8')) as { sessions?: unknown } | null
          const sessionsObj = parsed?.sessions
          if (sessionsObj == null || typeof sessionsObj !== 'object' || Array.isArray(sessionsObj)) return []
          const rows: Array<[string, FoldedCallEvent[]]> = []
          for (const [rawSid, rawCalls] of Object.entries(sessionsObj as Record<string, unknown>)) {
            const sid = rawSid.trim()
            if (sid === '' || !Array.isArray(rawCalls)) continue
            const calls: FoldedCallEvent[] = []
            for (const item of rawCalls) {
              const norm = normalizeFoldedCallEvent(item)
              if (norm != null) calls.push(norm)
            }
            if (calls.length > 0) rows.push([sid, calls])
          }
          return rows
        } catch {
          return []
        }
      }, [])
      for (const [sid, calls] of entries) {
        const existing = out.get(sid)
        if (existing == null || isMoreCompleteCalls(calls, existing)) {
          out.set(sid, calls)
        }
      }
    }
  } catch { /* ignore */ }
  return out
}

function primaryModelOf(models: readonly string[]): string {
  for (const m of models) {
    if (priceTierOf(m) === 'pro') return m
  }
  return models[0] ?? ''
}

interface CatAcc {
  cost: number
  tokenCost: number
  toolCost: number
  total: number
  in: number
  cacheRead: number
  cacheWrite: number
  out: number
  savedByCache: number
  searches: number
  fetches: number
  calls: number
  audioMs: number
}

interface ProjAcc {
  project: string
  projectName: string
  isHome: boolean
  exists: boolean
  cost: number
  tokenCost: number
  toolCost: number
  total: number
  in: number
  cacheRead: number
  cacheWrite: number
  out: number
  savedByCache: number
  searches: number
  fetches: number
  calls: number
  lastAt: number
}

/** 聚合全局双源 AI 账单：项目 usage.json + 项目会话 + 首页工作台助手 + 轻量直连 JSONL */
export function buildBillingSummary(opts: BuildBillingSummaryOptions): BillingSummary {
  const nowMs = typeof opts.now === 'number' && Number.isFinite(opts.now) ? opts.now : Date.now()
  const range = normalizeBillingRange(opts.range)
  const startMs = rangeStartMs(range, nowMs)
  const maxRecent = Math.max(1, Math.min(5000, Math.floor(opts.maxRecent ?? 50)))

  const extraKey = Array.isArray(opts.extraProjects) && opts.extraProjects.length > 0
    ? opts.extraProjects.map((e) => `${dirKeyLocal(e.path)}:${e.name ?? ''}`).sort().join('|')
    : ''
  const provNamesKey = opts.providerNames != null
    ? Object.entries(opts.providerNames).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, v]) => `${k}=${v}`).join('|')
    : ''
  const summaryCacheKey = [
    dirKeyLocal(opts.stateDir),
    dirKeyLocal(opts.dataRoot ?? ''),
    dirKeyLocal(opts.dshHome ?? ''),
    range,
    String(opts.providerFilter ?? '').trim().toLowerCase(),
    String(opts.modelKeyFilter ?? '').trim().toLowerCase(),
    String(maxRecent),
    extraKey,
    provNamesKey,
    typeof opts.readSessionEvents === 'function' ? '1' : '0',
  ].join('\0')
  const curEpoch = getBillingSummaryEpoch()
  const cachedSummary = billingSummaryResultCache.get(summaryCacheKey)
  if (
    cachedSummary != null
    && cachedSummary.epoch === curEpoch
    && nowMs >= cachedSummary.at
    && nowMs - cachedSummary.at < BILLING_SUMMARY_TTL_MS
  ) {
    return cachedSummary.summary
  }

  return withSessionLogLookupBatch(opts.dshHome, () => {
    hydrateDiskFoldCacheIfNeeded(opts.stateDir, opts.dshHome)
    const registered = readRegisteredProjects(opts.stateDir)
  const projectMap = new Map<string, { path: string; name: string }>()
  for (const p of registered) {
    projectMap.set(dirKeyLocal(p.path), { path: p.path, name: p.name })
  }
  for (const extra of opts.extraProjects ?? []) {
    const norm = normDirLocal(extra.path)
    if (norm === '') continue
    const key = dirKeyLocal(norm)
    if (!projectMap.has(key)) {
      projectMap.set(key, { path: norm, name: typeof extra.name === 'string' ? extra.name : '' })
    }
  }

  const catMap = new Map<BillingCategory, CatAcc>()
  for (const c of BILLING_CATEGORIES) {
    catMap.set(c, {
      cost: 0, tokenCost: 0, toolCost: 0, total: 0,
      in: 0, cacheRead: 0, cacheWrite: 0, out: 0,
      savedByCache: 0, searches: 0, fetches: 0, calls: 0, audioMs: 0,
    })
  }
  const projMap = new Map<string, ProjAcc>()
  const dailyMap = new Map<string, DailyAcc>()
  const recentAll: BillingRecentItem[] = []

  const getProjAcc = (project: string, projectName: string, isHome: boolean): ProjAcc => {
    const key = isHome ? HOME_BILLING_PROJECT : dirKeyLocal(project)
    let acc = projMap.get(key)
    if (acc == null) {
      const canonical = isHome ? HOME_BILLING_PROJECT : normDirLocal(project)
      const reg = isHome ? undefined : projectMap.get(key)
      const displayName = isHome
        ? HOME_BILLING_PROJECT_NAME
        : ((projectName && projectName.trim() !== '' ? projectName.trim() : '')
          || (reg?.name && reg.name.trim() !== '' ? reg.name.trim() : '')
          || basename(canonical))
      acc = {
        project: canonical,
        projectName: displayName,
        isHome,
        exists: isHome ? true : existsSync(canonical),
        cost: 0,
        tokenCost: 0,
        toolCost: 0,
        total: 0,
        in: 0,
        cacheRead: 0,
        cacheWrite: 0,
        out: 0,
        savedByCache: 0,
        searches: 0,
        fetches: 0,
        calls: 0,
        lastAt: 0,
      }
      projMap.set(key, acc)
    } else if (!isHome && projectName.trim() !== '' && (acc.projectName === '' || acc.projectName === basename(acc.project))) {
      acc.projectName = projectName.trim()
    }
    return acc
  }

  const addDaily = (at: number, tokenCost: number, toolCost: number, total: number, calls: number, savedByCache: number): void => {
    if (at <= 0) return
    const key = bjDateKey(at)
    const d = dailyMap.get(key) ?? { cost: 0, tokenCost: 0, toolCost: 0, total: 0, calls: 0, savedByCache: 0 }
    d.tokenCost += tokenCost
    d.toolCost += toolCost
    d.cost += tokenCost + toolCost
    d.total += total
    d.calls += calls
    d.savedByCache += savedByCache
    dailyMap.set(key, d)
  }

  const customRules = readModelPricingConfig(opts.stateDir, opts.dataRoot)
  const modelAgg = createModelAggregator(customRules)
  const matchesFilter = createBillingFilterMatcher(opts.providerFilter, opts.modelKeyFilter)

  const addItem = (
    item: Omit<BillingRecentItem, 'categoryLabel' | 'totalCost' | 'provider' | 'providerLabel' | 'pricingMode'>,
    route: NormalizedModelRoute,
    pricingMode: PricingMode,
    optsAdd?: { skipDaily?: boolean; callWeight?: number },
  ): void => {
    const totalCost = item.cost + item.toolCost
    const callWeight = optsAdd?.callWeight ?? 1

    modelAgg.add({
      route,
      pricingMode,
      tokenCost: item.cost,
      toolCost: item.toolCost,
      in: item.in,
      cacheRead: item.cacheRead,
      cacheWrite: item.cacheWrite,
      out: item.out,
      total: item.total,
      savedByCache: item.savedByCache,
      searches: item.searches,
      fetches: item.fetches,
      calls: callWeight,
      ...(posInt(item.audioMs) > 0 ? { audioMs: posInt(item.audioMs) } : {}),
    })

    if (!matchesFilter(route)) return

    const c = catMap.get(item.category)!
    c.tokenCost += item.cost
    c.toolCost += item.toolCost
    c.cost += totalCost
    c.in += item.in
    c.cacheRead += item.cacheRead
    c.cacheWrite += item.cacheWrite
    c.out += item.out
    c.total += item.total
    c.savedByCache += item.savedByCache
    c.searches += item.searches
    c.fetches += item.fetches
    c.calls += callWeight
    c.audioMs += posInt(item.audioMs)

    const p = getProjAcc(item.project, item.projectName, item.isHome)
    p.tokenCost += item.cost
    p.toolCost += item.toolCost
    p.cost += totalCost
    p.in += item.in
    p.cacheRead += item.cacheRead
    p.cacheWrite += item.cacheWrite
    p.out += item.out
    p.total += item.total
    p.savedByCache += item.savedByCache
    p.searches += item.searches
    p.fetches += item.fetches
    p.calls += callWeight
    if (item.at > p.lastAt) p.lastAt = item.at

    if (optsAdd?.skipDaily !== true) {
      addDaily(item.at, item.cost, item.toolCost, item.total, callWeight, item.savedByCache)
    }

    recentAll.push({
      ...item,
      provider: route.providerKey,
      providerLabel: route.providerLabel,
      pricingMode,
      model: route.modelId,
      categoryLabel: BILLING_CATEGORY_LABELS[item.category],
      cost: roundMoney(item.cost),
      toolCost: roundMoney(item.toolCost),
      totalCost: roundMoney(totalCost),
      savedByCache: roundMoney(item.savedByCache),
    })
  }

  const seenImSessions = new Set<string>()
  const countedSessionIds = new Set<string>()
  const sharedImCalls = typeof opts.dataRoot === 'string' && opts.dataRoot.trim() !== ''
    ? readSharedImSessionCallsMap(opts.dataRoot)
    : new Map<string, FoldedCallEvent[]>()

  const resolveImSessionCalls = (sid: string, fallbackAt: number): FoldedCallEvent[] => {
    const localCalls = readFoldedSessionCalls(sid, fallbackAt, opts.dshHome, opts.readSessionEvents, {
      nowMs,
      stateDir: opts.stateDir,
    })
    const sharedCalls = sharedImCalls.get(sid)
    if (sharedCalls != null && sharedCalls.length > 0 && isMoreCompleteCalls(sharedCalls, localCalls)) {
      return sharedCalls
    }
    return localCalls
  }

  const emitGroupedCalls = (
    filtered: readonly FoldedCallEvent[],
    meta: {
      fallbackAt: number
      fallbackProvider: unknown
      fallbackModel: unknown
      category: BillingCategory
      project: string
      projectName: string
      isHome: boolean
      label: string
      source: 'usage' | 'im' | 'home-im'
    },
  ): void => {
    const groups = groupFoldedCallsByModel(
      filtered,
      meta.fallbackProvider,
      meta.fallbackModel,
      customRules,
      opts.providerNames,
    )
    for (const g of groups) {
      if (g.total === 0 && g.searches === 0 && g.fetches === 0) continue
      if (matchesFilter(g.route)) {
        for (const d of g.dailyCalls) {
          addDaily(d.at, d.cost, d.toolCost, d.total, d.calls, d.savedByCache)
        }
      }
      addItem({
        at: g.lastAt || meta.fallbackAt,
        category: meta.category,
        project: meta.project,
        projectName: meta.projectName,
        isHome: meta.isHome,
        label: meta.label,
        model: g.route.modelId,
        in: g.in,
        cacheRead: g.cacheRead,
        cacheWrite: g.cacheWrite,
        out: g.out,
        total: g.total,
        cost: g.cost,
        toolCost: g.toolCost,
        savedByCache: g.savedByCache,
        searches: g.searches,
        fetches: g.fetches,
        source: meta.source,
      }, g.route, g.pricingMode, { skipDaily: true, callWeight: Math.max(1, g.tokenCalls) })
    }
  }

  const processImThreads = (
    threads: readonly ImIdeaThread[],
    project: string,
    projectName: string,
    isHome: boolean,
    source: 'im' | 'home-im',
    fallbackTitle: string,
  ): void => {
    for (const th of threads) {
      const sid = th.sessionId.trim()
      if (sid === '' || seenImSessions.has(sid)) continue
      seenImSessions.add(sid)
      const fallbackAt = parseIsoMs(th.updatedAt) || parseIsoMs(th.createdAt)
      // 时间窗剪枝：非 `all` 范围下，最后活跃时间早于统计起点 5 分钟以上的旧线程跳过解压与读盘
      if (range !== 'all' && fallbackAt > 0 && fallbackAt + 300_000 < startMs) {
        if (sharedImCalls.has(sid) || hasSessionLogInIndex(opts.dshHome, sid)) {
          countedSessionIds.add(sid)
        }
        continue
      }
      const calls = resolveImSessionCalls(sid, fallbackAt)
      if (calls.length === 0) continue
      if (calls.some((c) => c.total > 0 || c.searches > 0 || c.fetches > 0)) {
        countedSessionIds.add(sid)
      }
      const filtered = calls.filter((c) => inRange(c.at, range, startMs))
      if (filtered.length === 0) continue
      emitGroupedCalls(filtered, {
        fallbackAt,
        fallbackProvider: th.llmProvider ?? '',
        fallbackModel: th.model ?? '',
        category: 'chat',
        project,
        projectName,
        isHome,
        label: th.title || fallbackTitle,
        source,
      })
    }
  }

  let coldUsageDecompressions = 0

  // 1) 来源 A-1：全部已登记项目的 .plan-board/usage.json + im-threads.json
  for (const reg of projectMap.values()) {
    const project = reg.path
    if (!existsSync(project)) continue

    const board = readCachedFileParse<Board | null>('board', boardFile(project), () => {
      try { return load(project).board } catch { return null }
    }, null)
    const projectName = (board?.plan?.name ?? '').trim() || reg.name.trim() || basename(project)
    reg.name = projectName

    const unitById = new Map<string, Unit>()
    const reviewChildIds = new Set<string>()
    if (board != null) {
      for (const n of board.nodes) {
        unitById.set(n.id, n)
        const rcid = typeof n.review?.childId === 'string' ? n.review.childId.trim() : ''
        if (rcid !== '') reviewChildIds.add(rcid)
      }
    }

    const sessionMetaById = readCachedFileParse<Map<string, { role: 'write' | 'review'; unitId: string; at: number }>>(
      'sessions',
      sessionsFile(project),
      () => {
        const m = new Map<string, { role: 'write' | 'review'; unitId: string; at: number }>()
        for (const s of readSessions(project)) {
          m.set(s.childId, { role: s.role, unitId: s.id, at: parseIsoMs(s.at) })
        }
        return m
      },
      new Map(),
    )

    const uFile = usageFileOf(project)
    const cache = readCachedFileParse<ReturnType<typeof parseUsageCache> | null>(
      'usage',
      uFile,
      () => {
        try { return parseUsageCache(readFileSync(uFile, 'utf8')) } catch { return null }
      },
      null,
    )
    if (cache != null) {
      try {
        for (const [sid, entry] of Object.entries(cache.sessions)) {
          if (entry.total <= 0 && entry.searches <= 0 && entry.fetches <= 0) continue
          countedSessionIds.add(sid)
          const meta = sessionMetaById.get(sid)
          const at = entry.at > 0 ? entry.at : (meta?.at ?? 0)
          // 先做时间范围过滤，时间窗外历史记录直接跳过模型归属与对象构造
          if (!inRange(at, range, startMs)) continue

          const ownerRaw = cache.owner[sid] ?? meta?.unitId ?? ''
          const { category, unitId } = classifyUsageSession(sid, ownerRaw, meta?.role, reviewChildIds, board?.nodes ?? [], unitById)
          const unit = unitId !== '' ? unitById.get(unitId) : undefined
          const unitLabel = unit != null && unit.title.trim() !== '' ? `${unit.title.trim()} (${unitId})` : (unitId || sid)

          if (Array.isArray(entry.byModel) && entry.byModel.length > 0) {
            for (const sl of entry.byModel) {
              const slSearches = posInt(sl.searches)
              const slFetches = posInt(sl.fetches)
              if (sl.total <= 0 && slSearches <= 0 && slFetches <= 0) continue
              const route = normalizeModelRoute(sl.provider, sl.model, opts.providerNames)
              const est = estimateCallCost(
                { input: sl.in, cacheRead: sl.cacheRead, cacheWrite: sl.cacheWrite, output: sl.out },
                { provider: route.providerKey, model: route.modelId },
                at,
                customRules,
              )
              const hasCustom = findCustomRuleForRoute(customRules, route) != null
              const effCost = (est.pricingMode === 'deepseek-official' && !hasCustom && sl.cost > 0) ? sl.cost : est.cost
              const slToolCost = posNum(sl.toolCost) || (slSearches * TOOL_CALL_PRICE.search + slFetches * TOOL_CALL_PRICE.fetch)
              addItem({
                at,
                category,
                project,
                projectName,
                isHome: false,
                label: unitLabel,
                model: route.modelId,
                in: sl.in,
                cacheRead: sl.cacheRead,
                cacheWrite: sl.cacheWrite,
                out: sl.out,
                total: sl.total,
                cost: effCost,
                toolCost: slToolCost,
                savedByCache: est.savedByCache,
                searches: slSearches,
                fetches: slFetches,
                source: 'usage',
              }, route, est.pricingMode, { callWeight: Math.max(1, posInt(sl.calls)) })
            }
            continue
          }

          // 存量无 byModel 条目：多模型（models.length > 1）仅在命中缓存或预算（<=4）内才读 .zstd；单模型严禁解压 .zstd
          if (Array.isArray(entry.models) && entry.models.length > 1) {
            const allowCold = coldUsageDecompressions < MAX_COLD_USAGE_DECOMPRESSIONS
            const rawCalls = readFoldedSessionCalls(sid, at, opts.dshHome, opts.readSessionEvents, {
              nowMs,
              stateDir: opts.stateDir,
              cacheOnly: !allowCold,
              onColdDecompress: () => { coldUsageDecompressions += 1 },
            })
            if (rawCalls.length > 0) {
              const filtered = rawCalls.filter((c) => inRange(c.at, range, startMs))
              if (filtered.length === 0) continue
              emitGroupedCalls(filtered, {
                fallbackAt: at,
                fallbackProvider: unit?.llmProvider ?? '',
                fallbackModel: primaryModelOf(entry.models),
                category,
                project,
                projectName,
                isHome: false,
                label: unitLabel,
                source: 'usage',
              })
              continue
            }
          }

          const fallbackModel = (Array.isArray(entry.models) && entry.models.length <= 1)
            ? ((entry.models[0] ?? '') || (unit?.model ?? ''))
            : primaryModelOf(entry.models)
          const route = normalizeModelRoute(unit?.llmProvider ?? '', fallbackModel, opts.providerNames)
          const est = estimateCallCost(
            { input: entry.in, cacheRead: entry.cacheRead, cacheWrite: entry.cacheWrite, output: entry.out },
            { provider: route.providerKey, model: route.modelId },
            at,
            customRules,
          )
          const hasCustom = findCustomRuleForRoute(customRules, route) != null
          const effCost = (est.pricingMode === 'deepseek-official' && !hasCustom && entry.cost > 0) ? entry.cost : est.cost
          addItem({
            at,
            category,
            project,
            projectName,
            isHome: false,
            label: unitLabel,
            model: route.modelId,
            in: entry.in,
            cacheRead: entry.cacheRead,
            cacheWrite: entry.cacheWrite,
            out: entry.out,
            total: entry.total,
            cost: effCost,
            toolCost: entry.toolCost,
            savedByCache: est.savedByCache,
            searches: entry.searches,
            fetches: entry.fetches,
            source: 'usage',
          }, route, est.pricingMode)
        }
      } catch { /* usage.json 损坏时静默跳过 */ }
    }

    // 1.2) 项目级 im-threads.json（项目会话，按 mtime/size 缓存）
    const projThreads = readCachedFileParse<ImIdeaThread[]>(
      'im-threads',
      join(project, '.plan-board', 'im-threads.json'),
      () => readIdeaThreads(project),
      [],
    )
    processImThreads(projThreads, project, projectName, false, 'im', '项目会话')
  }

  // 2) 来源 A-2：<stateDir>/home-im-threads.json（首页工作台助手会话，按 mtime/size 缓存）
  const homeThreadsPath = homeImThreadsFile(opts.stateDir)
  const homeThreads = readCachedFileParse<ImIdeaThread[]>(
    'home-im-threads',
    homeThreadsPath,
    () => readIdeaThreads(HOME_IM_SCOPE, homeThreadsPath),
    [],
  )
  processImThreads(homeThreads, HOME_BILLING_PROJECT, HOME_BILLING_PROJECT_NAME, true, 'home-im', '工作台助手对话')

  // 3) 来源 B：<stateDir>/ai-billing.jsonl + <dataRoot>/shared/billing/ai-devices/*.jsonl（轻量直连调用流水多端合账）
  const localProjectByName = new Map<string, { path: string; name: string }>()
  for (const reg of projectMap.values()) {
    const exists = existsSync(reg.path)
    const keys = [reg.name.trim().toLowerCase(), basename(reg.path).trim().toLowerCase()].filter((k) => k !== '')
    for (const k of keys) {
      const prev = localProjectByName.get(k)
      if (prev == null || (!existsSync(prev.path) && exists)) {
        localProjectByName.set(k, reg)
      }
    }
  }

  const localDirectRecords: BillingRecord[] = readBillingLedger(opts.stateDir)
  const sharedDirectRecords: BillingRecord[] = typeof opts.dataRoot === 'string' && opts.dataRoot.trim() !== ''
    ? readSharedBillingLedgers(opts.dataRoot)
    : []
  const directKeyOf = (rec: BillingRecord): string =>
    `${rec.at}|${rec.category}|${rec.projectName}|${rec.label}|${rec.provider ?? ''}|${rec.model}|${rec.total}|${roundMoney(rec.cost)}|${roundMoney(rec.toolCost)}|${posInt(rec.audioMs)}`

  const localKeyCounts = new Map<string, number>()
  const directRecords: BillingRecord[] = []
  for (const rec of localDirectRecords) {
    const k = directKeyOf(rec)
    localKeyCounts.set(k, (localKeyCounts.get(k) ?? 0) + 1)
    directRecords.push(rec)
  }
  const seenSharedOnlyKeys = new Set<string>()
  for (const rec of sharedDirectRecords) {
    const k = directKeyOf(rec)
    const rem = localKeyCounts.get(k) ?? 0
    if (rem > 0) {
      localKeyCounts.set(k, rem - 1)
      continue
    }
    if (seenSharedOnlyKeys.has(k)) continue
    seenSharedOnlyKeys.add(k)
    directRecords.push(rec)
  }

  for (const rec of directRecords) {
    const srcSid = typeof rec.sourceSessionId === 'string' ? rec.sourceSessionId.trim() : ''
    if (srcSid !== '' && countedSessionIds.has(srcSid)) continue

    if (!inRange(rec.at, range, startMs)) continue
    const isHome = rec.project === '' || rec.project === HOME_BILLING_PROJECT
    let targetProject = isHome ? HOME_BILLING_PROJECT : rec.project
    let reg = isHome ? undefined : projectMap.get(dirKeyLocal(targetProject))
    if (!isHome && reg == null && !existsSync(targetProject)) {
      const byDisplay = localProjectByName.get(rec.projectName.trim().toLowerCase())
      const byBase = localProjectByName.get(remoteBaseName(rec.project).toLowerCase())
      const mapped = byDisplay ?? byBase
      if (mapped != null) {
        reg = mapped
        targetProject = mapped.path
      }
    }
    const projectName = isHome
      ? HOME_BILLING_PROJECT_NAME
      : ((reg?.name && reg.name.trim() !== '' ? reg.name.trim() : '') || rec.projectName)
    const route = normalizeModelRoute(rec.provider, rec.model, opts.providerNames)
    const est = estimateCallCost(
      { input: rec.in, cacheRead: rec.cacheRead, cacheWrite: rec.cacheWrite, output: rec.out },
      { provider: route.providerKey, model: route.modelId },
      rec.at,
      customRules,
    )
    const hasCustom = findCustomRuleForRoute(customRules, route) != null
    let effCost = est.cost
    let effSaved = est.savedByCache
    if (rec.category === 'asr') {
      effCost = 0
      effSaved = 0
    } else if (est.pricingMode === 'deepseek-official' && !hasCustom) {
      effCost = rec.cost
      effSaved = rec.savedByCache
    }
    addItem({
      at: rec.at,
      category: rec.category,
      project: targetProject,
      projectName,
      isHome,
      label: rec.label,
      model: route.modelId,
      in: rec.in,
      cacheRead: rec.cacheRead,
      cacheWrite: rec.cacheWrite,
      out: rec.out,
      total: rec.total,
      cost: effCost,
      toolCost: rec.toolCost,
      savedByCache: effSaved,
      searches: rec.searches,
      fetches: rec.fetches,
      ...(posInt(rec.audioMs) > 0 ? { audioMs: posInt(rec.audioMs) } : {}),
      source: 'direct',
    }, route, est.pricingMode, { callWeight: posInt(rec.calls) || 1 })
  }

  // 汇总 Totals
  let tokenCost = 0; let toolCost = 0
  let inTok = 0; let cacheRead = 0; let cacheWrite = 0; let outTok = 0; let total = 0
  let savedByCache = 0; let searches = 0; let fetches = 0; let calls = 0; let audioMs = 0
  for (const c of catMap.values()) {
    tokenCost += c.tokenCost
    toolCost += c.toolCost
    inTok += c.in
    cacheRead += c.cacheRead
    cacheWrite += c.cacheWrite
    outTok += c.out
    total += c.total
    savedByCache += c.savedByCache
    searches += c.searches
    fetches += c.fetches
    calls += c.calls
    audioMs += c.audioMs
  }
  const totalCost = tokenCost + toolCost
  const promptTotal = inTok + cacheRead + cacheWrite
  const cacheHitRate = promptTotal > 0 ? Math.round((cacheRead / promptTotal) * 1000) / 10 : 0

  const byCategory: BillingCategoryRow[] = BILLING_CATEGORIES.map((category) => {
    const c = catMap.get(category)!
    const share = totalCost > 0
      ? Math.round((c.cost / totalCost) * 1000) / 10
      : (total > 0 ? Math.round((c.total / total) * 1000) / 10 : 0)
    return {
      category,
      label: BILLING_CATEGORY_LABELS[category],
      cost: roundMoney(c.cost),
      tokenCost: roundMoney(c.tokenCost),
      toolCost: roundMoney(c.toolCost),
      total: c.total,
      in: c.in,
      cacheRead: c.cacheRead,
      cacheWrite: c.cacheWrite,
      out: c.out,
      savedByCache: roundMoney(c.savedByCache),
      searches: c.searches,
      fetches: c.fetches,
      calls: c.calls,
      ...(c.audioMs > 0 ? { audioMs: c.audioMs } : {}),
      share,
    }
  }).sort((a, b) => (b.cost !== a.cost ? b.cost - a.cost : (b.total !== a.total ? b.total - a.total : b.calls - a.calls)))

  const byProject: BillingProjectRow[] = [...projMap.values()]
    .map((p) => {
      const pPrompt = p.in + p.cacheRead + p.cacheWrite
      return {
        project: p.project,
        projectName: p.projectName,
        isHome: p.isHome,
        exists: p.exists,
        cost: roundMoney(p.cost),
        tokenCost: roundMoney(p.tokenCost),
        toolCost: roundMoney(p.toolCost),
        total: p.total,
        in: p.in,
        cacheRead: p.cacheRead,
        cacheWrite: p.cacheWrite,
        out: p.out,
        cacheHitRate: pPrompt > 0 ? Math.round((p.cacheRead / pPrompt) * 1000) / 10 : 0,
        savedByCache: roundMoney(p.savedByCache),
        searches: p.searches,
        fetches: p.fetches,
        calls: p.calls,
        lastAt: p.lastAt,
      }
    })
    .sort((a, b) => (b.cost !== a.cost ? b.cost - a.cost : b.total - a.total))

  recentAll.sort((a, b) => b.at - a.at)
  const recent = recentAll.slice(0, maxRecent)
  const daily = buildDailySeries(range, nowMs, dailyMap)
  const { byModel, byProvider } = modelAgg.finalize()

  const summary: BillingSummary = {
    range,
    generatedAt: nowMs,
    disclaimer: BILLING_DISCLAIMER,
    totals: {
      totalCost: roundMoney(totalCost),
      tokenCost: roundMoney(tokenCost),
      toolCost: roundMoney(toolCost),
      in: inTok,
      cacheRead,
      cacheWrite,
      out: outTok,
      total,
      cacheHitRate,
      savedByCache: roundMoney(savedByCache),
      searches,
      fetches,
      calls,
      ...(audioMs > 0 ? { audioMs } : {}),
    },
    byCategory,
    byProject,
    byModel,
    byProvider,
    daily,
    recent,
  }

  flushDiskFoldCacheIfDirty(opts.stateDir)
  if (!billingSummaryResultCache.has(summaryCacheKey) && billingSummaryResultCache.size >= MAX_BILLING_SUMMARY_CACHE) {
    const oldest = billingSummaryResultCache.keys().next().value
    if (oldest !== undefined) billingSummaryResultCache.delete(oldest)
  }
  billingSummaryResultCache.set(summaryCacheKey, {
    at: nowMs,
    epoch: getBillingSummaryEpoch(),
    summary,
  })
  return summary
  })
}

/* ---------------- 删除对话/项目前永久归档账单（幂等 + 绝不阻断主删除） ---------------- */

export interface ArchiveImThreadBillingOptions {
  stateDir: string
  dataRoot?: string
  thread: {
    id: string
    sessionId: string
    title?: string | null
    model?: string | null
    llmProvider?: string | null
    createdAt?: string | null
    updatedAt?: string | null
  }
  project: string
  projectName: string
  isHome: boolean
  dshHome?: string
  readSessionEvents?: (sessionId: string) => unknown[]
}

export interface ArchiveProjectBillingOptions {
  stateDir: string
  dataRoot?: string
  projectDir: string
  projectName?: string
  dshHome?: string
  readSessionEvents?: (sessionId: string) => unknown[]
}

function collectArchivedSourceSessionIds(stateDir: string): Set<string> {
  const out = new Set<string>()
  for (const r of readBillingLedger(stateDir)) {
    const sid = typeof r.sourceSessionId === 'string' ? r.sourceSessionId.trim() : ''
    if (sid !== '') out.add(sid)
  }
  return out
}

/**
 * 删除 IM 对话前永久归档该会话的真实 AI 消费至 `<stateDir>/ai-billing.jsonl`：
 *  - 优先读本机原始会话日志，缺失时自动回退共享 `shared/billing/im-sessions/` 快照；
 *  - 按每条调用的原始时间戳归档，保证日柱状图与 `today / 7d / month / all` 口径精确一致；
 *  - 严格按 `sourceSessionId` 幂等跳过，异常全程兜底绝不阻断对话删除。
 */
export function archiveImThreadBilling(opts: ArchiveImThreadBillingOptions): { archived: number } {
  try {
    const stateDir = typeof opts.stateDir === 'string' ? opts.stateDir.trim() : ''
    const sid = String(opts.thread?.sessionId ?? '').trim()
    if (stateDir === '' || sid === '') return { archived: 0 }

    const existingSids = collectArchivedSourceSessionIds(stateDir)
    if (existingSids.has(sid)) return { archived: 0 }

    const fallbackAt = parseIsoMs(opts.thread.updatedAt ?? undefined) || parseIsoMs(opts.thread.createdAt ?? undefined)
    let calls = readFoldedSessionCalls(sid, fallbackAt, opts.dshHome, opts.readSessionEvents)
    const dataRoot = typeof opts.dataRoot === 'string' ? opts.dataRoot.trim() : ''
    if (calls.length === 0 && dataRoot !== '') {
      calls = readSharedImSessionCallsMap(dataRoot).get(sid) ?? []
    }
    const validCalls = calls.filter((c) => c.total > 0 || c.searches > 0 || c.fetches > 0)
    if (validCalls.length === 0) return { archived: 0 }

    const targetProject = opts.isHome ? HOME_BILLING_PROJECT : normDirLocal(opts.project)
    let resolvedProjectName = opts.isHome
      ? HOME_BILLING_PROJECT_NAME
      : (typeof opts.projectName === 'string' ? opts.projectName.trim() : '')
    if (!opts.isHome && targetProject !== '' && existsSync(targetProject)) {
      if (resolvedProjectName === '' || resolvedProjectName === basename(targetProject)) {
        try {
          const bName = (load(targetProject).board?.plan?.name ?? '').trim()
          if (bName !== '') resolvedProjectName = bName
        } catch { /* ignore */ }
      }
    }
    if (!opts.isHome && resolvedProjectName === '') {
      resolvedProjectName = basename(targetProject)
    }

    const baseTitle = String(opts.thread.title ?? '').trim() || (opts.isHome ? '工作台助手对话' : '项目会话')
    const label = baseTitle.endsWith('（已删对话）') ? baseTitle : `${baseTitle}（已删对话）`
    const fallbackProvider = typeof opts.thread.llmProvider === 'string' ? opts.thread.llmProvider.trim() : ''
    const fallbackModel = typeof opts.thread.model === 'string' ? opts.thread.model.trim() : ''

    let archived = 0
    for (const c of validCalls) {
      const cProv = typeof c.provider === 'string' && c.provider.trim() !== '' ? c.provider.trim() : fallbackProvider
      const rec = appendBillingRecord(stateDir, {
        at: c.at > 0 ? c.at : (fallbackAt > 0 ? fallbackAt : Date.now()),
        category: 'chat',
        project: targetProject,
        projectName: resolvedProjectName,
        label,
        ...(cProv !== '' ? { provider: cProv } : {}),
        model: c.model || fallbackModel,
        in: c.in,
        cacheRead: c.cacheRead,
        cacheWrite: c.cacheWrite,
        out: c.out,
        total: c.total,
        cost: c.cost,
        savedByCache: c.savedByCache,
        searches: c.searches,
        fetches: c.fetches,
        toolCost: c.toolCost,
        sourceSessionId: sid,
      })
      if (rec != null) archived += 1
    }

    if (archived > 0 && dataRoot !== '') {
      mirrorLocalAiBillingToShared(stateDir, dataRoot)
    }
    return { archived }
  } catch {
    return { archived: 0 }
  }
}

/**
 * 删除项目（`.plan-board` 或整项目目录）前，将该项目的 `.plan-board/usage.json` 与全部 `im-threads.json`
 * 真实消耗按原始时间戳永久归档至 `<stateDir>/ai-billing.jsonl`（异常兜底绝不阻断删除）。
 */
export function archiveProjectBillingBeforeDelete(opts: ArchiveProjectBillingOptions): { archived: number } {
  try {
    const stateDir = typeof opts.stateDir === 'string' ? opts.stateDir.trim() : ''
    const project = normDirLocal(opts.projectDir)
    if (stateDir === '' || project === '' || !existsSync(project)) return { archived: 0 }

    let board: Board | null = null
    try { board = load(project).board } catch { board = null }
    const projectName = (board?.plan?.name ?? '').trim()
      || (typeof opts.projectName === 'string' ? opts.projectName.trim() : '')
      || basename(project)

    const unitById = new Map<string, Unit>()
    const reviewChildIds = new Set<string>()
    if (board != null) {
      for (const n of board.nodes) {
        unitById.set(n.id, n)
        const rcid = typeof n.review?.childId === 'string' ? n.review.childId.trim() : ''
        if (rcid !== '') reviewChildIds.add(rcid)
      }
    }

    const sessionMetaById = new Map<string, { role: 'write' | 'review'; unitId: string; at: number }>()
    for (const s of readSessions(project)) {
      sessionMetaById.set(s.childId, { role: s.role, unitId: s.id, at: parseIsoMs(s.at) })
    }

    const existingSids = collectArchivedSourceSessionIds(stateDir)
    let archived = 0

    // 1) 归档 .plan-board/usage.json
    const uFile = usageFileOf(project)
    if (existsSync(uFile)) {
      try {
        const cache = parseUsageCache(readFileSync(uFile, 'utf8'))
        for (const [sid, entry] of Object.entries(cache.sessions)) {
          if (entry.total <= 0 && entry.searches <= 0 && entry.fetches <= 0) continue
          if (existingSids.has(sid)) continue
          const meta = sessionMetaById.get(sid)
          const at = entry.at > 0 ? entry.at : (meta?.at ?? 0)
          const ownerRaw = cache.owner[sid] ?? meta?.unitId ?? ''
          const { category, unitId } = classifyUsageSession(
            sid,
            ownerRaw,
            meta?.role,
            reviewChildIds,
            board?.nodes ?? [],
            unitById,
          )
          const unit = unitId !== '' ? unitById.get(unitId) : undefined
          const unitLabel = unit != null && unit.title.trim() !== ''
            ? `${unit.title.trim()} (${unitId})`
            : (unitId || sid)
          const label = unitLabel.endsWith('（已删项目）') ? unitLabel : `${unitLabel}（已删项目）`
          const recAt = at > 0 ? at : Date.now()
          if (Array.isArray(entry.byModel) && entry.byModel.length > 0) {
            let wroteAny = false
            for (const sl of entry.byModel) {
              const slEst = estimateCallCost(
                { input: sl.in, cacheRead: sl.cacheRead, cacheWrite: sl.cacheWrite, output: sl.out },
                { provider: sl.provider, model: sl.model },
                recAt,
              )
              const rec = appendBillingRecord(stateDir, {
                at: recAt,
                category,
                project,
                projectName,
                label,
                provider: sl.provider,
                model: sl.model,
                in: sl.in,
                cacheRead: sl.cacheRead,
                cacheWrite: sl.cacheWrite,
                out: sl.out,
                total: sl.total,
                cost: sl.cost,
                toolCost: posNum(sl.toolCost),
                savedByCache: slEst.savedByCache,
                searches: posInt(sl.searches),
                fetches: posInt(sl.fetches),
                sourceSessionId: sid,
              })
              if (rec != null) {
                archived += 1
                wroteAny = true
              }
            }
            if (wroteAny) existingSids.add(sid)
          } else {
            const unitProv = typeof unit?.llmProvider === 'string' ? unit.llmProvider.trim() : ''
            const model = primaryModelOf(entry.models)
            const est = estimateCallCost(
              { input: entry.in, cacheRead: entry.cacheRead, cacheWrite: entry.cacheWrite, output: entry.out },
              { provider: unitProv, model },
              recAt,
            )
            const rec = appendBillingRecord(stateDir, {
              at: recAt,
              category,
              project,
              projectName,
              label,
              ...(unitProv !== '' ? { provider: unitProv } : {}),
              model,
              in: entry.in,
              cacheRead: entry.cacheRead,
              cacheWrite: entry.cacheWrite,
              out: entry.out,
              total: entry.total,
              cost: entry.cost,
              toolCost: entry.toolCost,
              savedByCache: est.savedByCache,
              searches: entry.searches,
              fetches: entry.fetches,
              sourceSessionId: sid,
            })
            if (rec != null) {
              archived += 1
              existingSids.add(sid)
            }
          }
        }
      } catch { /* usage.json 损坏时静默跳过 */ }
    }

    // 2) 归档项目全部 im-threads.json 会话
    const dataRoot = typeof opts.dataRoot === 'string' ? opts.dataRoot.trim() : ''
    const threads = readIdeaThreads(project)
    for (const th of threads) {
      const r = archiveImThreadBilling({
        stateDir,
        dataRoot: dataRoot !== '' ? dataRoot : undefined,
        thread: th,
        project,
        projectName,
        isHome: false,
        dshHome: opts.dshHome,
        readSessionEvents: opts.readSessionEvents,
      })
      archived += r.archived
    }

    if (archived > 0 && dataRoot !== '') {
      mirrorLocalAiBillingToShared(stateDir, dataRoot)
    }
    return { archived }
  } catch {
    return { archived: 0 }
  }
}
