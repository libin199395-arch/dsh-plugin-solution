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
import { createHash, randomBytes } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { writeFileAtomic } from './fsretry.js'
import {
  PRICES,
  TOOL_CALL_PRICE,
  costOf,
  isPeak,
  parseUsageCache,
  priceTierOf,
  usageFileOf,
  type UsageEntry,
} from './usage.js'
import { findSessionLog, parseFrames } from './sessionlog.js'
import { HOME_IM_SCOPE, homeImThreadsFile, readIdeaThreads } from './imstore.js'
import { load, readSessions } from './store.js'
import { isDeliverableNode, type Board, type Unit } from './schema.js'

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

export const BILLING_CATEGORIES: readonly BillingCategory[] = [
  'write',
  'review',
  'chat',
  'polish',
  'ppt',
  'deliverable',
  'title',
  'asr',
] as const

export const BILLING_CATEGORY_LABELS: Readonly<Record<BillingCategory, string>> = {
  write: '章节生成与重跑',
  review: 'AI 审查',
  chat: '项目会话与助手',
  polish: 'AI 润色与改写',
  ppt: 'PPT 生成与拆页',
  deliverable: '配套材料 AI 块',
  title: '主题总结等后台',
  asr: '语音转文字 (ASR)',
}

/** DeepSeek ASR 参考折算单价（元/分钟，按音频时长折算进 toolCost，实际扣费以官方账单为准） */
export const ASR_PRICE_PER_MINUTE = 0.03

export function asrCostOf(durationMs: number): number {
  if (typeof durationMs !== 'number' || !Number.isFinite(durationMs) || durationMs <= 0) return 0
  return roundMoney((durationMs / 60_000) * ASR_PRICE_PER_MINUTE)
}

export const HOME_BILLING_PROJECT = HOME_IM_SCOPE
export const HOME_BILLING_PROJECT_NAME = '首页工作台助手 / 全局'
export const BILLING_DISCLAIMER = '按模型官方高低峰单价逐次折算的参考值（法定节假日未单独扣减），实际扣费以官方账单为准'

export interface NormalizedTokenUsage {
  in: number
  cacheRead: number
  cacheWrite: number
  out: number
  total: number
}

export interface BillingRecord {
  at: number
  category: BillingCategory
  project: string
  projectName: string
  label: string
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

export const BILLING_LEDGER_MAX_BYTES = 4 * 1024 * 1024
export const BILLING_LEDGER_MAX_LINES = 20_000
export const BILLING_LEDGER_KEEP_RECENT = 12_000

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
}

const VALID_CATEGORIES = new Set<string>(BILLING_CATEGORIES)

const posInt = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.round(v) : 0)
const posNum = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0)
const roundMoney = (v: number): number => Math.round(v * 1e6) / 1e6

function normDirLocal(p: string): string {
  const s = String(p ?? '').trim()
  if (s === '') return ''
  const r = resolve(s)
  return r.length > 1 ? r.replace(/[\\/]+$/, '') : r
}

function dirKeyLocal(p: string): string {
  const n = normDirLocal(p)
  return process.platform === 'win32' ? n.toLowerCase() : n
}

export function normalizeBillingRange(raw: unknown): BillingRange {
  const s = typeof raw === 'string' ? raw.trim().toLowerCase() : ''
  if (s === 'today' || s === '7d' || s === 'month' || s === 'all') return s
  return 'month'
}

export function isBillingCategory(raw: unknown): raw is BillingCategory {
  return typeof raw === 'string' && VALID_CATEGORIES.has(raw)
}

/** 轻量直连 JSONL 账本路径：`<stateDir>/ai-billing.jsonl` */
export function billingFileOf(stateDir: string): string {
  return join(stateDir, 'ai-billing.jsonl')
}

const BILLING_DEVICE_ID_FILE = 'billing-device-id'
const BILLING_DEVICE_ID_RE = /^dev-[0-9a-f]{12}$/i

/**
 * 匿名稳定设备标识（`dev-<12hex>`），持久化于 `<stateDir>/billing-device-id`。
 * 不含主机名、用户名或路径等任何隐私信息；只读或写盘异常时退化为 stateDir 路径的 SHA-256 前 12 位。
 */
export function billingDeviceIdOf(stateDir: string): string {
  const dir = typeof stateDir === 'string' ? stateDir.trim() : ''
  const fallback = (): string =>
    'dev-' + createHash('sha256').update(resolve(dir || '.')).digest('hex').slice(0, 12)
  if (dir === '') return fallback()
  const file = join(dir, BILLING_DEVICE_ID_FILE)
  try {
    if (existsSync(file)) {
      const saved = readFileSync(file, 'utf8').trim().toLowerCase()
      if (BILLING_DEVICE_ID_RE.test(saved)) return saved
    }
    const fresh = 'dev-' + randomBytes(6).toString('hex')
    mkdirSync(dir, { recursive: true })
    writeFileAtomic(file, fresh + '\n', 'utf8')
    return fresh
  } catch {
    return fallback()
  }
}

/** 共享账单根目录：`<dataRoot>/shared/billing`（随全局资产库云同步） */
export function sharedBillingDir(dataRoot: string): string {
  return join(resolve(dataRoot), 'shared', 'billing')
}

/** 多设备 AI 轻量直连流水共享目录：`<dataRoot>/shared/billing/ai-devices` */
export function sharedAiBillingDevicesDir(dataRoot: string): string {
  return join(sharedBillingDir(dataRoot), 'ai-devices')
}

/** 多设备 IM 会话费用快照共享目录：`<dataRoot>/shared/billing/im-sessions` */
export function sharedImBillingDevicesDir(dataRoot: string): string {
  return join(sharedBillingDir(dataRoot), 'im-sessions')
}

/**
 * 归一化模型用量对象（兼容 `@deepseek-ai/dsh-llm` 的 `inputTokens/cacheReadTokens/cacheWriteTokens/outputTokens/totalTokens`
 * 以及简写字段 `in/input/cacheRead/cacheWrite/out/output/total`）。
 */
export function normalizeTokenUsage(raw: unknown): NormalizedTokenUsage | null {
  if (raw == null || typeof raw !== 'object') return null
  const u = raw as Record<string, unknown>
  let input = posInt(u.inputTokens ?? u.input ?? u.in)
  const cacheRead = posInt(u.cacheReadTokens ?? u.cacheRead)
  const cacheWrite = posInt(u.cacheWriteTokens ?? u.cacheWrite)
  const out = posInt(u.outputTokens ?? u.output ?? u.out)
  const rawTotal = posInt(u.totalTokens ?? u.total)
  if (input + cacheRead + cacheWrite + out === 0 && rawTotal > 0) {
    input = rawTotal
  }
  const total = input + cacheRead + cacheWrite + out
  if (total === 0) return null
  return { in: input, cacheRead, cacheWrite, out, total }
}

/** 计算 KV 缓存命中节省金额（元）：`cacheRead * (未命中单价 - 命中单价) / 1e6` */
export function savedByCacheOf(cacheRead: number, tier: 'flash' | 'pro', peak: boolean): number {
  const c = posInt(cacheRead)
  if (c === 0) return 0
  const p = PRICES[tier]
  const i = peak ? 1 : 0
  return (c * Math.max(0, p.miss[i] - p.hit[i])) / 1e6
}

/** 根据时间戳（epoch ms）取北京时间自然日 00:00:00 的 epoch ms（与 `usage.ts` `isPeak` 口径一致：UTC+8） */
export function bjDayStartMs(ms: number): number {
  const d = new Date(ms + 8 * 3600_000)
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - 8 * 3600_000
}

/** 根据时间戳（epoch ms）取北京时间自然日字符串 `YYYY-MM-DD` */
export function bjDateKey(ms: number): string {
  const d = new Date(ms + 8 * 3600_000)
  const y = d.getUTCFullYear()
  const m = String(d.getUTCMonth() + 1).padStart(2, '0')
  const day = String(d.getUTCDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

/** 按范围计算起始时间戳（`all` 为 0） */
export function rangeStartMs(range: BillingRange, nowMs: number): number {
  if (range === 'all') return 0
  const todayStart = bjDayStartMs(nowMs)
  if (range === 'today') return todayStart
  if (range === '7d') return todayStart - 6 * 86_400_000
  const d = new Date(nowMs + 8 * 3600_000)
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1) - 8 * 3600_000
}

function inRange(at: number, range: BillingRange, startMs: number): boolean {
  if (range === 'all') return true
  return at >= startMs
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

  const tier = priceTierOf(model)
  const peak = isPeak(at)
  const cost = typeof input.cost === 'number' && Number.isFinite(input.cost) && input.cost >= 0
    ? roundMoney(input.cost)
    : roundMoney(costOf({ input: inTok, cacheRead, cacheWrite, output: out }, tier, peak))
  const savedByCache = typeof input.savedByCache === 'number' && Number.isFinite(input.savedByCache) && input.savedByCache >= 0
    ? roundMoney(input.savedByCache)
    : roundMoney(savedByCacheOf(cacheRead, tier, peak))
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
    return record
  } catch {
    return null
  }
}

interface LedgerCacheEntry {
  mtimeMs: number
  size: number
  records: BillingRecord[]
}

const ledgerCache = new Map<string, LedgerCacheEntry>()
const MAX_LEDGER_CACHE = 512

function parseBillingRecordLine(line: string): BillingRecord | null {
  const s = line.trim()
  if (s === '') return null
  try {
    const o = JSON.parse(s) as Record<string, unknown>
    const at = posInt(o.at)
    const category: BillingCategory = isBillingCategory(o.category) ? o.category : 'chat'
    const rawProject = typeof o.project === 'string' ? o.project.trim() : ''
    const isHome = rawProject === '' || rawProject === HOME_BILLING_PROJECT
    const project = isHome ? HOME_BILLING_PROJECT : normDirLocal(rawProject)
    const projectName = isHome
      ? HOME_BILLING_PROJECT_NAME
      : (typeof o.projectName === 'string' && o.projectName.trim() !== ''
        ? o.projectName.trim()
        : remoteBaseName(rawProject || project))
    const label = typeof o.label === 'string' && o.label.trim() !== ''
      ? o.label.trim()
      : BILLING_CATEGORY_LABELS[category]
    const model = typeof o.model === 'string' ? o.model.trim() : ''
    let inTok = posInt(o.in)
    const cacheRead = posInt(o.cacheRead)
    const cacheWrite = posInt(o.cacheWrite)
    const outTok = posInt(o.out)
    const rawTotal = posInt(o.total)
    if (inTok + cacheRead + cacheWrite + outTok === 0 && rawTotal > 0) inTok = rawTotal
    const total = inTok + cacheRead + cacheWrite + outTok
    const searches = posInt(o.searches)
    const fetches = posInt(o.fetches)
    const audioMs = posInt(o.audioMs)
    const hasToolCost = typeof o.toolCost === 'number' && Number.isFinite(o.toolCost) && o.toolCost > 0
    if (total === 0 && searches === 0 && fetches === 0 && audioMs === 0 && !hasToolCost) return null
    const tier = priceTierOf(model)
    const peak = isPeak(at)
    const cost = typeof o.cost === 'number' && Number.isFinite(o.cost) && o.cost >= 0
      ? o.cost
      : costOf({ input: inTok, cacheRead, cacheWrite, output: outTok }, tier, peak)
    const savedByCache = typeof o.savedByCache === 'number' && Number.isFinite(o.savedByCache) && o.savedByCache >= 0
      ? o.savedByCache
      : savedByCacheOf(cacheRead, tier, peak)
    const toolCost = typeof o.toolCost === 'number' && Number.isFinite(o.toolCost) && o.toolCost >= 0
      ? o.toolCost
      : searches * TOOL_CALL_PRICE.search + fetches * TOOL_CALL_PRICE.fetch + (category === 'asr' ? asrCostOf(audioMs) : 0)
    const sourceSessionId = typeof o.sourceSessionId === 'string' ? o.sourceSessionId.trim() : ''
    const calls = posInt(o.calls)
    return {
      at,
      category,
      project,
      projectName,
      label,
      model,
      in: inTok,
      cacheRead,
      cacheWrite,
      out: outTok,
      total,
      cost,
      savedByCache,
      searches,
      fetches,
      toolCost,
      ...(audioMs > 0 ? { audioMs } : {}),
      ...(sourceSessionId !== '' ? { sourceSessionId } : {}),
      ...(calls > 1 ? { calls } : {}),
    }
  } catch {
    return null
  }
}

/**
 * 轻量直连账本无损按日滚动折叠：
 *  - 当文件超过 `maxBytes`（默认 4 MB）或 `maxLines`（默认 20,000 行）时，保留尾部 `keepRecent`（默认 12,000）条原始明细；
 *  - 将早于保留窗口且不含 `sourceSessionId` 的旧记录按 `(bjDateKey(at), project, category, model)` 无损聚合为单条汇总记录；
 *  - 含 `sourceSessionId` 的独立归档去重记录原样保留，确保防双算护栏不失效；
 *  - 常规未超限场景下仅做一次 `statSync` O(1) 短路返回，不读全文件。
 */
export function compactBillingLedgerIfNeeded(
  file: string,
  opts: CompactBillingLedgerOptions = {},
): CompactBillingLedgerResult {
  const empty: CompactBillingLedgerResult = {
    compacted: false,
    beforeLines: 0,
    afterLines: 0,
    beforeBytes: 0,
    afterBytes: 0,
  }
  if (typeof file !== 'string' || file.trim() === '' || !existsSync(file)) return empty
  const maxBytes = typeof opts.maxBytes === 'number' && Number.isFinite(opts.maxBytes) && opts.maxBytes > 0
    ? Math.trunc(opts.maxBytes)
    : BILLING_LEDGER_MAX_BYTES
  const maxLines = typeof opts.maxLines === 'number' && Number.isFinite(opts.maxLines) && opts.maxLines > 0
    ? Math.trunc(opts.maxLines)
    : BILLING_LEDGER_MAX_LINES
  const keepRecent = typeof opts.keepRecent === 'number' && Number.isFinite(opts.keepRecent) && opts.keepRecent >= 0
    ? Math.trunc(opts.keepRecent)
    : BILLING_LEDGER_KEEP_RECENT

  try {
    const st = statSync(file)
    const beforeBytes = st.size
    // 默认调用在文件远小于 maxBytes 且按最小单行估算不可能超 maxLines 时直接 O(1) 短路
    const hasCustomMaxLines = opts.maxLines != null
    if (!hasCustomMaxLines && beforeBytes <= maxBytes && beforeBytes < maxLines * 64) {
      return { compacted: false, beforeLines: 0, afterLines: 0, beforeBytes, afterBytes: beforeBytes }
    }

    const raw = readFileSync(file, 'utf8')
    const rawLines = raw.split('\n').filter((l) => l.trim() !== '')
    const beforeLines = rawLines.length
    if (beforeBytes <= maxBytes && beforeLines <= maxLines) {
      return { compacted: false, beforeLines, afterLines: beforeLines, beforeBytes, afterBytes: beforeBytes }
    }

    const records: BillingRecord[] = []
    for (const line of rawLines) {
      const rec = parseBillingRecordLine(line)
      if (rec != null) records.push(rec)
    }

    const keepCount = Math.min(records.length, keepRecent)
    const cut = Math.max(0, records.length - keepCount)
    if (cut === 0) {
      return { compacted: false, beforeLines, afterLines: beforeLines, beforeBytes, afterBytes: beforeBytes }
    }

    const older = records.slice(0, cut)
    const recent = records.slice(cut)

    const preservedWithSourceSid: BillingRecord[] = []
    interface FoldBucket {
      at: number
      category: BillingCategory
      project: string
      projectName: string
      model: string
      firstRecord: BillingRecord
      count: number
      calls: number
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
      audioMs: number
    }
    const buckets = new Map<string, FoldBucket>()

    for (const rec of older) {
      const srcSid = typeof rec.sourceSessionId === 'string' ? rec.sourceSessionId.trim() : ''
      if (srcSid !== '') {
        preservedWithSourceSid.push(rec)
        continue
      }
      const dayKey = bjDateKey(rec.at)
      const projKey = rec.project === HOME_BILLING_PROJECT ? HOME_BILLING_PROJECT : dirKeyLocal(rec.project)
      const key = `${dayKey}|${projKey}|${rec.category}|${rec.model}`
      const recCalls = posInt(rec.calls) || 1
      let b = buckets.get(key)
      if (b == null) {
        b = {
          at: bjDayStartMs(rec.at),
          category: rec.category,
          project: rec.project,
          projectName: rec.projectName,
          model: rec.model,
          firstRecord: rec,
          count: 0,
          calls: 0,
          in: 0,
          cacheRead: 0,
          cacheWrite: 0,
          out: 0,
          total: 0,
          cost: 0,
          savedByCache: 0,
          searches: 0,
          fetches: 0,
          toolCost: 0,
          audioMs: 0,
        }
        buckets.set(key, b)
      } else if (
        rec.project !== HOME_BILLING_PROJECT
        && rec.projectName.trim() !== ''
        && (b.projectName === '' || b.projectName === remoteBaseName(b.project))
      ) {
        b.projectName = rec.projectName.trim()
      }
      b.count += 1
      b.calls += recCalls
      b.in += rec.in
      b.cacheRead += rec.cacheRead
      b.cacheWrite += rec.cacheWrite
      b.out += rec.out
      b.total += rec.total
      b.cost += rec.cost
      b.savedByCache += rec.savedByCache
      b.searches += rec.searches
      b.fetches += rec.fetches
      b.toolCost += rec.toolCost
      b.audioMs += posInt(rec.audioMs)
    }

    const foldedOlder: BillingRecord[] = []
    for (const b of buckets.values()) {
      if (b.count === 1) {
        foldedOlder.push(b.firstRecord)
      } else {
        foldedOlder.push({
          at: b.at,
          category: b.category,
          project: b.project,
          projectName: b.projectName,
          label: `${BILLING_CATEGORY_LABELS[b.category]}（按日汇总 ${b.calls} 笔）`,
          model: b.model,
          in: b.in,
          cacheRead: b.cacheRead,
          cacheWrite: b.cacheWrite,
          out: b.out,
          total: b.total,
          cost: roundMoney(b.cost),
          savedByCache: roundMoney(b.savedByCache),
          searches: b.searches,
          fetches: b.fetches,
          toolCost: roundMoney(b.toolCost),
          ...(b.audioMs > 0 ? { audioMs: b.audioMs } : {}),
          ...(b.calls > 1 ? { calls: b.calls } : {}),
        })
      }
    }
    foldedOlder.sort((a, b) => a.at - b.at)

    const nextRecords = [...foldedOlder, ...preservedWithSourceSid, ...recent]
    const nextText = nextRecords.map((r) => JSON.stringify(r)).join('\n') + (nextRecords.length > 0 ? '\n' : '')
    const afterBytes = Buffer.byteLength(nextText, 'utf8')
    if (nextRecords.length >= beforeLines && afterBytes >= beforeBytes) {
      return { compacted: false, beforeLines, afterLines: beforeLines, beforeBytes, afterBytes: beforeBytes }
    }

    writeFileAtomic(file, nextText, 'utf8')
    ledgerCache.delete(dirKeyLocal(file))
    if (
      typeof opts.stateDir === 'string' && opts.stateDir.trim() !== ''
      && typeof opts.dataRoot === 'string' && opts.dataRoot.trim() !== ''
    ) {
      mirrorLocalAiBillingToShared(opts.stateDir, opts.dataRoot)
    }
    return {
      compacted: true,
      beforeLines,
      afterLines: nextRecords.length,
      beforeBytes,
      afterBytes,
    }
  } catch {
    return empty
  }
}

/** 读取单个 JSONL 账本文件（带 mtime/size 缓存，坏行静默跳过） */
function readBillingJsonlFile(file: string): BillingRecord[] {
  if (!existsSync(file)) return []
  try {
    const st = statSync(file)
    const key = dirKeyLocal(file)
    const hit = ledgerCache.get(key)
    if (hit != null && hit.mtimeMs === st.mtimeMs && hit.size === st.size) {
      return hit.records
    }
    const raw = readFileSync(file, 'utf8')
    const out: BillingRecord[] = []
    for (const line of raw.split('\n')) {
      const rec = parseBillingRecordLine(line)
      if (rec != null) out.push(rec)
    }
    if (!ledgerCache.has(key) && ledgerCache.size >= MAX_LEDGER_CACHE) {
      const oldestKey = ledgerCache.keys().next().value
      if (oldestKey != null) ledgerCache.delete(oldestKey)
    }
    ledgerCache.set(key, { mtimeMs: st.mtimeMs, size: st.size, records: out })
    return out
  } catch {
    return []
  }
}

/** 提取跨平台路径（兼容 `\` 与 `/`）的末段目录名 */
function remoteBaseName(rawPath: string): string {
  const cleaned = String(rawPath ?? '').trim().replace(/[\\/]+$/, '')
  if (cleaned === '') return ''
  const parts = cleaned.split(/[\\/]/).filter((p) => p !== '')
  return parts.length > 0 ? parts[parts.length - 1] : ''
}

/** 读取 `<stateDir>/ai-billing.jsonl`（带 mtime/size 缓存，坏行静默跳过） */
export function readBillingLedger(stateDir: string): BillingRecord[] {
  const dir = typeof stateDir === 'string' ? stateDir.trim() : ''
  if (dir === '') return []
  return readBillingJsonlFile(billingFileOf(dir))
}

/**
 * 将本机 `<stateDir>/ai-billing.jsonl` 按需原子镜像到 `<dataRoot>/shared/billing/ai-devices/<deviceId>.jsonl`。
 * 源文件不存在/为空或与目标字节完全一致时跳过写盘（先比对 size，大小不同直接原子覆盖省去读盘），避免无效变更触发云同步。
 */
export function mirrorLocalAiBillingToShared(stateDir: string, dataRoot: string): boolean {
  try {
    const sDir = typeof stateDir === 'string' ? stateDir.trim() : ''
    const dRoot = typeof dataRoot === 'string' ? dataRoot.trim() : ''
    if (sDir === '' || dRoot === '') return false
    const src = billingFileOf(sDir)
    if (!existsSync(src)) return false
    const srcStat = statSync(src)
    if (srcStat.size === 0) return false
    const srcBuf = readFileSync(src)
    if (srcBuf.length === 0) return false
    const dstDir = sharedAiBillingDevicesDir(dRoot)
    const dst = join(dstDir, `${billingDeviceIdOf(sDir)}.jsonl`)
    if (existsSync(dst)) {
      try {
        const dstStat = statSync(dst)
        if (dstStat.size === srcBuf.length && readFileSync(dst).equals(srcBuf)) {
          return false
        }
      } catch { /* 读目标失败时重写 */ }
    }
    mkdirSync(dstDir, { recursive: true })
    writeFileAtomic(dst, srcBuf)
    return true
  } catch {
    return false
  }
}

/** 扫描 `<dataRoot>/shared/billing/ai-devices/*.jsonl` 汇总全部设备直连记录（坏文件/坏行静默跳过） */
export function readSharedBillingLedgers(dataRoot: string): BillingRecord[] {
  const dRoot = typeof dataRoot === 'string' ? dataRoot.trim() : ''
  if (dRoot === '') return []
  const dir = sharedAiBillingDevicesDir(dRoot)
  if (!existsSync(dir)) return []
  try {
    const files = readdirSync(dir)
      .filter((f) => f.endsWith('.jsonl'))
      .sort()
    const out: BillingRecord[] = []
    for (const f of files) {
      const records = readBillingJsonlFile(join(dir, f))
      if (records.length > 0) out.push(...records)
    }
    return out
  } catch {
    return []
  }
}

/* ---------------- 来源 A：会话事件日志逐次折叠 + mtime/size 缓存 ---------------- */

export interface FoldedCallEvent {
  at: number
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
}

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
}

const sessionFoldCache = new Map<string, SessionFoldCacheEntry>()
const MAX_SESSION_FOLD_CACHE = 2048

/** 单测用：清空内存 mtime/size 缓存 */
export function clearBillingCacheForTest(): void {
  sessionFoldCache.clear()
  ledgerCache.clear()
}

/** 将会话原始事件逐条折算为带时间戳的用量记录（与 `usage.ts` `foldEvents` 单价口径完全一致） */
export function foldSessionEventsDetailed(events: readonly unknown[], fallbackAt = 0): FoldedCallEvent[] {
  const out: FoldedCallEvent[] = []
  let lastTs = posInt(fallbackAt)
  for (const raw of events) {
    if (raw == null || typeof raw !== 'object') continue
    const e = raw as {
      type?: unknown
      time?: unknown
      data?: { usage?: Record<string, unknown>; name?: unknown; message?: { source?: { model?: unknown } } }
    }
    const ts = posInt(e.time)
    if (ts > 0) lastTs = ts
    const at = ts > 0 ? ts : lastTs

    if (e.type === 'tool/call') {
      const name = typeof e.data?.name === 'string' ? e.data.name : ''
      if (name === 'web_search') {
        out.push({
          at,
          model: '',
          in: 0,
          cacheRead: 0,
          cacheWrite: 0,
          out: 0,
          total: 0,
          cost: 0,
          savedByCache: 0,
          searches: 1,
          fetches: 0,
          toolCost: TOOL_CALL_PRICE.search,
        })
      } else if (name === 'web_fetch') {
        out.push({
          at,
          model: '',
          in: 0,
          cacheRead: 0,
          cacheWrite: 0,
          out: 0,
          total: 0,
          cost: 0,
          savedByCache: 0,
          searches: 0,
          fetches: 1,
          toolCost: TOOL_CALL_PRICE.fetch,
        })
      }
      continue
    }

    if (e.type !== 'assistant/message') continue
    const norm = normalizeTokenUsage(e.data?.usage)
    if (norm == null) continue
    const model = typeof e.data?.message?.source?.model === 'string' ? e.data.message.source.model.trim() : ''
    const tier = priceTierOf(model)
    const peak = isPeak(at)
    const cost = costOf({ input: norm.in, cacheRead: norm.cacheRead, cacheWrite: norm.cacheWrite, output: norm.out }, tier, peak)
    const savedByCache = savedByCacheOf(norm.cacheRead, tier, peak)
    out.push({
      at,
      model,
      in: norm.in,
      cacheRead: norm.cacheRead,
      cacheWrite: norm.cacheWrite,
      out: norm.out,
      total: norm.total,
      cost,
      savedByCache,
      searches: 0,
      fetches: 0,
      toolCost: 0,
    })
  }
  return out
}

function readFoldedSessionCalls(
  sessionId: string,
  fallbackAt: number,
  dshHome?: string,
  readSessionEvents?: (sid: string) => unknown[],
): FoldedCallEvent[] {
  const sid = sessionId.trim()
  if (sid === '') return []
  const home = typeof dshHome === 'string' ? dshHome.trim() : ''
  if (home !== '') {
    const file = findSessionLog(home, sid)
    if (file != null) {
      try {
        const st = statSync(file)
        const hit = sessionFoldCache.get(sid)
        if (hit != null && hit.file === file && hit.mtimeMs === st.mtimeMs && hit.size === st.size) {
          return hit.calls
        }
        const events = parseFrames(readFileSync(file))
        const calls = foldSessionEventsDetailed(events, fallbackAt || st.mtimeMs)
        if (sessionFoldCache.size >= MAX_SESSION_FOLD_CACHE) {
          const oldestKey = sessionFoldCache.keys().next().value
          if (oldestKey != null) sessionFoldCache.delete(oldestKey)
        }
        sessionFoldCache.set(sid, { file, mtimeMs: st.mtimeMs, size: st.size, calls })
        return calls
      } catch {
        // 读盘异常时尝试回落到注入读取器
      }
    }
  }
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

function normalizeFoldedCallEvent(raw: unknown): FoldedCallEvent | null {
  if (raw == null || typeof raw !== 'object') return null
  const o = raw as Record<string, unknown>
  const at = posInt(o.at)
  const model = typeof o.model === 'string' ? o.model.trim() : ''
  const inTok = posInt(o.in)
  const cacheRead = posInt(o.cacheRead)
  const cacheWrite = posInt(o.cacheWrite)
  const outTok = posInt(o.out)
  const total = inTok + cacheRead + cacheWrite + outTok || posInt(o.total)
  const searches = posInt(o.searches)
  const fetches = posInt(o.fetches)
  const cost = posNum(o.cost)
  const savedByCache = posNum(o.savedByCache)
  const toolCost = posNum(o.toolCost)
  if (total === 0 && searches === 0 && fetches === 0 && cost === 0 && toolCost === 0) return null
  return {
    at,
    model,
    in: inTok,
    cacheRead,
    cacheWrite,
    out: outTok,
    total,
    cost,
    savedByCache,
    searches,
    fetches,
    toolCost,
  }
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
    for (const sid of sortedIds) {
      const calls = readFoldedSessionCalls(sid, sessionMeta.get(sid) ?? 0, opts?.dshHome, opts?.readSessionEvents)
      if (calls.length > 0) {
        sessions[sid] = calls
        count += 1
      }
    }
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
  } catch {
    return false
  }
}

/**
 * 读取 `<dataRoot>/shared/billing/im-sessions/*.json` 合并各设备 IM 会话费用快照。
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
      try {
        const parsed = JSON.parse(readFileSync(join(dir, f), 'utf8')) as { sessions?: unknown } | null
        const sessionsObj = parsed?.sessions
        if (sessionsObj == null || typeof sessionsObj !== 'object' || Array.isArray(sessionsObj)) continue
        for (const [rawSid, rawCalls] of Object.entries(sessionsObj as Record<string, unknown>)) {
          const sid = rawSid.trim()
          if (sid === '' || !Array.isArray(rawCalls)) continue
          const calls: FoldedCallEvent[] = []
          for (const item of rawCalls) {
            const norm = normalizeFoldedCallEvent(item)
            if (norm != null) calls.push(norm)
          }
          if (calls.length === 0) continue
          const existing = out.get(sid)
          if (existing == null || isMoreCompleteCalls(calls, existing)) {
            out.set(sid, calls)
          }
        }
      } catch { /* 坏文件静默跳过 */ }
    }
  } catch { /* ignore */ }
  return out
}

function readRegisteredProjects(stateDir: string): Array<{ path: string; name: string; at: string }> {
  try {
    const f = join(stateDir, 'projects.json')
    if (!existsSync(f)) return []
    const o = JSON.parse(readFileSync(f, 'utf8')) as Record<string, { name?: string; at?: string }>
    const byKey = new Map<string, { path: string; name: string; at: string }>()
    for (const [rawPath, v] of Object.entries(o)) {
      const path = normDirLocal(rawPath)
      if (path === '') continue
      const entry = { path, name: typeof v?.name === 'string' ? v.name : '', at: typeof v?.at === 'string' ? v.at : '' }
      const key = dirKeyLocal(path)
      const prev = byKey.get(key)
      if (prev == null || prev.at < entry.at) byKey.set(key, entry)
    }
    return [...byKey.values()].sort((a, b) => (a.at < b.at ? 1 : -1))
  } catch {
    return []
  }
}

function parseIsoMs(iso: string | undefined): number {
  if (typeof iso !== 'string' || iso.trim() === '') return 0
  const t = Date.parse(iso)
  return Number.isFinite(t) && t > 0 ? Math.round(t) : 0
}

function classifyUsageSession(
  sid: string,
  ownerRaw: string,
  sessionRole: 'write' | 'review' | undefined,
  reviewChildIds: ReadonlySet<string>,
  nodes: readonly Unit[],
  unitById: ReadonlyMap<string, Unit>,
): { category: BillingCategory; unitId: string } {
  const owner = ownerRaw.trim()
  if (owner.startsWith('rv-')) {
    return { category: 'review', unitId: owner.slice(3).trim() }
  }
  if (owner.startsWith('ppt-')) {
    return { category: 'ppt', unitId: owner.slice(4).trim() }
  }
  if (owner.startsWith('deliv-') || owner.startsWith('deliverable-')) {
    const rest = owner.startsWith('deliv-') ? owner.slice(6).trim() : owner.slice(12).trim()
    return { category: 'deliverable', unitId: rest }
  }
  if (owner.startsWith('ai-polish') || owner.startsWith('polish-')) {
    return { category: 'polish', unitId: owner }
  }
  const cleanUnitId = owner.startsWith('wb-') ? owner.slice(3).trim() : owner
  if (sessionRole === 'review' || reviewChildIds.has(sid)) {
    return { category: 'review', unitId: cleanUnitId }
  }
  const unit = cleanUnitId !== '' ? unitById.get(cleanUnitId) : undefined
  if (unit != null && isDeliverableNode(nodes, unit)) {
    return { category: unit.deliverableKind === 'ppt' ? 'ppt' : 'deliverable', unitId: cleanUnitId }
  }
  return { category: 'write', unitId: cleanUnitId }
}

function primaryModelOf(models: readonly string[]): string {
  for (const m of models) {
    if (priceTierOf(m) === 'pro') return m
  }
  return models[0] ?? ''
}

function entrySavedByCache(entry: UsageEntry): number {
  if (entry.cacheRead <= 0) return 0
  const tier = priceTierOf(primaryModelOf(entry.models))
  return savedByCacheOf(entry.cacheRead, tier, isPeak(entry.at))
}

interface DailyAcc {
  cost: number
  tokenCost: number
  toolCost: number
  total: number
  calls: number
  savedByCache: number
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

function buildDailySeries(range: BillingRange, nowMs: number, dailyMap: ReadonlyMap<string, DailyAcc>): BillingDailyPoint[] {
  const keys: string[] = []
  const todayStart = bjDayStartMs(nowMs)
  if (range === 'today') {
    keys.push(bjDateKey(todayStart))
  } else if (range === '7d') {
    for (let i = 6; i >= 0; i -= 1) keys.push(bjDateKey(todayStart - i * 86_400_000))
  } else if (range === 'month') {
    const start = rangeStartMs('month', nowMs)
    for (let t = start; t <= todayStart; t += 86_400_000) keys.push(bjDateKey(t))
  } else {
    // all：优先展示近 30 天连续日序列；若仅存在更早的历史记录，则回退展示最近 30 个有数据的自然日
    const recent30: string[] = []
    let hasInRecent30 = false
    for (let i = 29; i >= 0; i -= 1) {
      const k = bjDateKey(todayStart - i * 86_400_000)
      recent30.push(k)
      if (dailyMap.has(k)) hasInRecent30 = true
    }
    if (hasInRecent30 || dailyMap.size === 0) {
      keys.push(...recent30)
    } else {
      const sorted = [...dailyMap.keys()].sort()
      keys.push(...sorted.slice(-30))
    }
  }
  return keys.map((date) => {
    const a = dailyMap.get(date)
    return {
      date,
      cost: roundMoney(a?.cost ?? 0),
      tokenCost: roundMoney(a?.tokenCost ?? 0),
      toolCost: roundMoney(a?.toolCost ?? 0),
      total: a?.total ?? 0,
      calls: a?.calls ?? 0,
      savedByCache: roundMoney(a?.savedByCache ?? 0),
    }
  })
}

/** 聚合全局双源 AI 账单：项目 usage.json + 项目会话 + 首页工作台助手 + 轻量直连 JSONL */
export function buildBillingSummary(opts: BuildBillingSummaryOptions): BillingSummary {
  const nowMs = typeof opts.now === 'number' && Number.isFinite(opts.now) ? opts.now : Date.now()
  const range = normalizeBillingRange(opts.range)
  const startMs = rangeStartMs(range, nowMs)
  const maxRecent = Math.max(1, Math.min(5000, Math.floor(opts.maxRecent ?? 50)))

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

  const addItem = (
    item: Omit<BillingRecentItem, 'categoryLabel' | 'totalCost'>,
    optsAdd?: { skipDaily?: boolean; callWeight?: number },
  ): void => {
    const totalCost = item.cost + item.toolCost
    const callWeight = optsAdd?.callWeight ?? 1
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
    const localCalls = readFoldedSessionCalls(sid, fallbackAt, opts.dshHome, opts.readSessionEvents)
    const sharedCalls = sharedImCalls.get(sid)
    if (sharedCalls != null && sharedCalls.length > 0 && isMoreCompleteCalls(sharedCalls, localCalls)) {
      return sharedCalls
    }
    return localCalls
  }

  // 1) 来源 A-1：全部已登记项目的 .plan-board/usage.json + im-threads.json
  for (const reg of projectMap.values()) {
    const project = reg.path
    if (!existsSync(project)) continue

    let board: Board | null = null
    try { board = load(project).board } catch { board = null }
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

    const sessionMetaById = new Map<string, { role: 'write' | 'review'; unitId: string; at: number }>()
    for (const s of readSessions(project)) {
      sessionMetaById.set(s.childId, { role: s.role, unitId: s.id, at: parseIsoMs(s.at) })
    }

    const uFile = usageFileOf(project)
    if (existsSync(uFile)) {
      try {
        const cache = parseUsageCache(readFileSync(uFile, 'utf8'))
        for (const [sid, entry] of Object.entries(cache.sessions)) {
          if (entry.total <= 0 && entry.searches <= 0 && entry.fetches <= 0) continue
          countedSessionIds.add(sid)
          const meta = sessionMetaById.get(sid)
          const at = entry.at > 0 ? entry.at : (meta?.at ?? 0)
          if (!inRange(at, range, startMs)) continue
          const ownerRaw = cache.owner[sid] ?? meta?.unitId ?? ''
          const { category, unitId } = classifyUsageSession(sid, ownerRaw, meta?.role, reviewChildIds, board?.nodes ?? [], unitById)
          const unit = unitId !== '' ? unitById.get(unitId) : undefined
          const unitLabel = unit != null && unit.title.trim() !== '' ? `${unit.title.trim()} (${unitId})` : (unitId || sid)
          const model = primaryModelOf(entry.models)
          const savedByCache = entrySavedByCache(entry)
          addItem({
            at,
            category,
            project,
            projectName,
            isHome: false,
            label: unitLabel,
            model,
            in: entry.in,
            cacheRead: entry.cacheRead,
            cacheWrite: entry.cacheWrite,
            out: entry.out,
            total: entry.total,
            cost: entry.cost,
            toolCost: entry.toolCost,
            savedByCache,
            searches: entry.searches,
            fetches: entry.fetches,
            source: 'usage',
          })
        }
      } catch { /* usage.json 损坏时静默跳过 */ }
    }

    // 1.2) 项目级 im-threads.json（项目会话）
    const threads = readIdeaThreads(project)
    for (const th of threads) {
      const sid = th.sessionId.trim()
      if (sid === '' || seenImSessions.has(sid)) continue
      seenImSessions.add(sid)
      const fallbackAt = parseIsoMs(th.updatedAt) || parseIsoMs(th.createdAt)
      const calls = resolveImSessionCalls(sid, fallbackAt)
      if (calls.length === 0) continue
      if (calls.some((c) => c.total > 0 || c.searches > 0 || c.fetches > 0)) {
        countedSessionIds.add(sid)
      }
      const filtered = calls.filter((c) => inRange(c.at, range, startMs))
      if (filtered.length === 0) continue
      let inTok = 0; let cacheRead = 0; let cacheWrite = 0; let outTok = 0; let total = 0
      let cost = 0; let toolCost = 0; let savedByCache = 0; let searches = 0; let fetches = 0
      let lastAt = 0
      const models = new Set<string>()
      for (const c of filtered) {
        inTok += c.in; cacheRead += c.cacheRead; cacheWrite += c.cacheWrite; outTok += c.out; total += c.total
        cost += c.cost; toolCost += c.toolCost; savedByCache += c.savedByCache
        searches += c.searches; fetches += c.fetches
        if (c.at > lastAt) lastAt = c.at
        if (c.model !== '') models.add(c.model)
        addDaily(c.at, c.cost, c.toolCost, c.total, c.total > 0 ? 1 : 0, c.savedByCache)
      }
      if (total === 0 && searches === 0 && fetches === 0) continue
      addItem({
        at: lastAt || fallbackAt,
        category: 'chat',
        project,
        projectName,
        isHome: false,
        label: th.title || '项目会话',
        model: primaryModelOf([...models]) || (th.model ?? ''),
        in: inTok,
        cacheRead,
        cacheWrite,
        out: outTok,
        total,
        cost,
        toolCost,
        savedByCache,
        searches,
        fetches,
        source: 'im',
      }, { skipDaily: true, callWeight: Math.max(1, filtered.filter((c) => c.total > 0).length) })
    }
  }

  // 2) 来源 A-2：<stateDir>/home-im-threads.json（首页工作台助手会话）
  const homeThreadsFile = homeImThreadsFile(opts.stateDir)
  const homeThreads = readIdeaThreads(HOME_IM_SCOPE, homeThreadsFile)
  for (const th of homeThreads) {
    const sid = th.sessionId.trim()
    if (sid === '' || seenImSessions.has(sid)) continue
    seenImSessions.add(sid)
    const fallbackAt = parseIsoMs(th.updatedAt) || parseIsoMs(th.createdAt)
    const calls = resolveImSessionCalls(sid, fallbackAt)
    if (calls.length === 0) continue
    if (calls.some((c) => c.total > 0 || c.searches > 0 || c.fetches > 0)) {
      countedSessionIds.add(sid)
    }
    const filtered = calls.filter((c) => inRange(c.at, range, startMs))
    if (filtered.length === 0) continue
    let inTok = 0; let cacheRead = 0; let cacheWrite = 0; let outTok = 0; let total = 0
    let cost = 0; let toolCost = 0; let savedByCache = 0; let searches = 0; let fetches = 0
    let lastAt = 0
    const models = new Set<string>()
    for (const c of filtered) {
      inTok += c.in; cacheRead += c.cacheRead; cacheWrite += c.cacheWrite; outTok += c.out; total += c.total
      cost += c.cost; toolCost += c.toolCost; savedByCache += c.savedByCache
      searches += c.searches; fetches += c.fetches
      if (c.at > lastAt) lastAt = c.at
      if (c.model !== '') models.add(c.model)
      addDaily(c.at, c.cost, c.toolCost, c.total, c.total > 0 ? 1 : 0, c.savedByCache)
    }
    if (total === 0 && searches === 0 && fetches === 0) continue
    addItem({
      at: lastAt || fallbackAt,
      category: 'chat',
      project: HOME_BILLING_PROJECT,
      projectName: HOME_BILLING_PROJECT_NAME,
      isHome: true,
      label: th.title || '工作台助手对话',
      model: primaryModelOf([...models]) || (th.model ?? ''),
      in: inTok,
      cacheRead,
      cacheWrite,
      out: outTok,
      total,
      cost,
      toolCost,
      savedByCache,
      searches,
      fetches,
      source: 'home-im',
    }, { skipDaily: true, callWeight: Math.max(1, filtered.filter((c) => c.total > 0).length) })
  }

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
    `${rec.at}|${rec.category}|${rec.projectName}|${rec.label}|${rec.model}|${rec.total}|${roundMoney(rec.cost)}|${roundMoney(rec.toolCost)}|${posInt(rec.audioMs)}`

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
    addItem({
      at: rec.at,
      category: rec.category,
      project: targetProject,
      projectName,
      isHome,
      label: rec.label,
      model: rec.model,
      in: rec.in,
      cacheRead: rec.cacheRead,
      cacheWrite: rec.cacheWrite,
      out: rec.out,
      total: rec.total,
      cost: rec.cost,
      toolCost: rec.toolCost,
      savedByCache: rec.savedByCache,
      searches: rec.searches,
      fetches: rec.fetches,
      ...(posInt(rec.audioMs) > 0 ? { audioMs: posInt(rec.audioMs) } : {}),
      source: 'direct',
    }, { callWeight: posInt(rec.calls) || 1 })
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

  return {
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
    daily,
    recent,
  }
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
    const fallbackModel = typeof opts.thread.model === 'string' ? opts.thread.model.trim() : ''

    let archived = 0
    for (const c of validCalls) {
      const rec = appendBillingRecord(stateDir, {
        at: c.at > 0 ? c.at : (fallbackAt > 0 ? fallbackAt : Date.now()),
        category: 'chat',
        project: targetProject,
        projectName: resolvedProjectName,
        label,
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
          const model = primaryModelOf(entry.models)
          const savedByCache = entrySavedByCache(entry)
          const rec = appendBillingRecord(stateDir, {
            at: at > 0 ? at : Date.now(),
            category,
            project,
            projectName,
            label,
            model,
            in: entry.in,
            cacheRead: entry.cacheRead,
            cacheWrite: entry.cacheWrite,
            out: entry.out,
            total: entry.total,
            cost: entry.cost,
            toolCost: entry.toolCost,
            savedByCache,
            searches: entry.searches,
            fetches: entry.fetches,
            sourceSessionId: sid,
          })
          if (rec != null) {
            archived += 1
            existingSids.add(sid)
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

/* ---------------- 脱敏 CSV 导出（带 UTF-8 BOM） ---------------- */

function csvCell(raw: unknown): string {
  let s = String(raw ?? '').replace(/\r\n/g, ' ').replace(/[\r\n]/g, ' ')
  // 防止电子表格公式注入
  if (/^[=+\-@\t]/.test(s)) s = "'" + s
  if (s.includes(',') || s.includes('"') || s.includes('\n')) {
    return '"' + s.replace(/"/g, '""') + '"'
  }
  return s
}

function formatBjDateTime(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return ''
  const d = new Date(ms + 8 * 3600_000)
  const y = d.getUTCFullYear()
  const mo = String(d.getUTCMonth() + 1).padStart(2, '0')
  const da = String(d.getUTCDate()).padStart(2, '0')
  const hh = String(d.getUTCHours()).padStart(2, '0')
  const mm = String(d.getUTCMinutes()).padStart(2, '0')
  const ss = String(d.getUTCSeconds()).padStart(2, '0')
  return `${y}-${mo}-${da} ${hh}:${mm}:${ss}`
}

/** 导出脱敏标准 CSV（含 UTF-8 BOM，绝不输出本机绝对路径） */
export function formatBillingCsv(summary: BillingSummary): string {
  const header = [
    '时间',
    '项目',
    '功能场景',
    '说明',
    '模型',
    '输入Token',
    '缓存命中Token',
    '缓存写入Token',
    '输出Token',
    '总Token',
    '缓存节省(元)',
    '搜索次数',
    '抓取次数',
    '工具费(元)',
    '模型费(元)',
    '折算总金额(元)',
  ]
  const lines = [header.map(csvCell).join(',')]
  for (const r of summary.recent) {
    lines.push([
      formatBjDateTime(r.at),
      r.projectName,
      r.categoryLabel,
      r.label,
      r.model || 'default',
      r.in,
      r.cacheRead,
      r.cacheWrite,
      r.out,
      r.total,
      posNum(r.savedByCache).toFixed(4),
      r.searches,
      r.fetches,
      posNum(r.toolCost).toFixed(4),
      posNum(r.cost).toFixed(4),
      posNum(r.totalCost).toFixed(4),
    ].map(csvCell).join(','))
  }
  return '\uFEFF' + lines.join('\r\n') + '\r\n'
}
