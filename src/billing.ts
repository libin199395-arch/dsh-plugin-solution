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
import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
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
export function appendBillingRecord(stateDir: string, input: AppendBillingInput): BillingRecord | null {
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
  }
  try {
    const file = billingFileOf(dir)
    mkdirSync(dirname(file), { recursive: true })
    appendFileSync(file, JSON.stringify(record) + '\n', 'utf8')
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

/** 读取 `<stateDir>/ai-billing.jsonl`（带 mtime/size 缓存，坏行静默跳过） */
export function readBillingLedger(stateDir: string): BillingRecord[] {
  const dir = typeof stateDir === 'string' ? stateDir.trim() : ''
  if (dir === '') return []
  const file = billingFileOf(dir)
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
      const s = line.trim()
      if (s === '') continue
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
            : basename(project))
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
        if (total === 0 && searches === 0 && fetches === 0 && audioMs === 0 && !hasToolCost) continue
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
        out.push({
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
        })
      } catch { /* 坏行跳过 */ }
    }
    if (ledgerCache.size > 32) ledgerCache.clear()
    ledgerCache.set(key, { mtimeMs: st.mtimeMs, size: st.size, records: out })
    return out
  } catch {
    return []
  }
}

/* ---------------- 来源 A：会话事件日志逐次折叠 + mtime/size 缓存 ---------------- */

interface FoldedCallEvent {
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
      const calls = readFoldedSessionCalls(sid, fallbackAt, opts.dshHome, opts.readSessionEvents)
      if (calls.length === 0) continue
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
    const calls = readFoldedSessionCalls(sid, fallbackAt, opts.dshHome, opts.readSessionEvents)
    if (calls.length === 0) continue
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

  // 3) 来源 B：<stateDir>/ai-billing.jsonl（轻量直连调用流水）
  for (const rec of readBillingLedger(opts.stateDir)) {
    if (!inRange(rec.at, range, startMs)) continue
    const isHome = rec.project === '' || rec.project === HOME_BILLING_PROJECT
    const reg = isHome ? undefined : projectMap.get(dirKeyLocal(rec.project))
    const projectName = isHome
      ? HOME_BILLING_PROJECT_NAME
      : ((reg?.name && reg.name.trim() !== '' ? reg.name.trim() : '') || rec.projectName)
    addItem({
      at: rec.at,
      category: rec.category,
      project: isHome ? HOME_BILLING_PROJECT : rec.project,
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
    })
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
