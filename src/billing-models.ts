/**
 * AI 账单模型维度拆分、外接模型自定义单价配置持久化、会话事件逐次折叠与脱敏 CSV 导出（project 层）。
 *
 * 与 `src/billing.ts` 协同职责划分：
 *  - 本模块聚焦 `(provider, model)` 路由归一化聚合、自定义单价多端读写（`ai-model-pricing.json`）、
 *    会话事件逐次折叠（含 `provider` 提取与多模型分组）及 CSV 导出；
 *  - `src/billing.ts` 负责账本文件读写、压缩、多端镜像、跨源聚合主流程与删除归档。
 */
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { writeFileAtomic } from './fsretry.js'
import {
  PRICES,
  TOOL_CALL_PRICE,
  estimateCallCost,
  isOfficialDeepSeekRoute,
  normalizeModelRoute,
  type ModelPriceRule,
  type NormalizedModelRoute,
  type PricingMode,
} from './usage.js'
import { HOME_IM_SCOPE } from './imstore.js'
import { isDeliverableNode, type Unit } from './schema.js'
import type {
  BillingCategory,
  BillingDailyPoint,
  BillingRange,
  BillingRecord,
  BillingSummary,
  CompactBillingLedgerOptions,
  CompactBillingLedgerResult,
} from './billing.js'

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
  deliverable: '配套材料 AI段落',
  title: '主题总结等后台',
  asr: '语音转文字 (ASR)',
}

export const HOME_BILLING_PROJECT = HOME_IM_SCOPE
export const HOME_BILLING_PROJECT_NAME = '首页工作台助手 / 全局'
export const BILLING_LEDGER_MAX_BYTES = 4 * 1024 * 1024
export const BILLING_LEDGER_MAX_LINES = 20_000
export const BILLING_LEDGER_KEEP_RECENT = 12_000

const VALID_CATEGORIES = new Set<string>(BILLING_CATEGORIES)

export function normDirLocal(p: string): string {
  const s = String(p ?? '').trim()
  if (s === '') return ''
  const r = resolve(s)
  return r.length > 1 ? r.replace(/[\\/]+$/, '') : r
}

export function dirKeyLocal(p: string): string {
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

/** 提取跨平台路径（兼容 `\` 与 `/`）的末段目录名 */
export function remoteBaseName(rawPath: string): string {
  const cleaned = String(rawPath ?? '').trim().replace(/[\\/]+$/, '')
  if (cleaned === '') return ''
  const parts = cleaned.split(/[\\/]/).filter((p) => p !== '')
  return parts.length > 0 ? parts[parts.length - 1] : ''
}

export const AI_MODEL_PRICING_FILE = 'ai-model-pricing.json'

/** DeepSeek ASR 参考折算单价（元/分钟，按音频时长折算进 toolCost，实际扣费以官方账单为准） */
export const ASR_PRICE_PER_MINUTE = 0.03

export const posInt = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.round(v) : 0)
export const posNum = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0)
export const roundMoney = (v: number): number => Math.round(v * 1e6) / 1e6

export function asrCostOf(durationMs: number): number {
  if (typeof durationMs !== 'number' || !Number.isFinite(durationMs) || durationMs <= 0) return 0
  return roundMoney((durationMs / 60_000) * ASR_PRICE_PER_MINUTE)
}

export interface NormalizedTokenUsage {
  in: number
  cacheRead: number
  cacheWrite: number
  out: number
  total: number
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

export function inRange(at: number, range: BillingRange, startMs: number): boolean {
  if (range === 'all') return true
  return at >= startMs
}

/* ---------------- 外接模型自定义单价配置持久化（多端最新优先合并） ---------------- */

export interface ModelPricingConfigFile {
  schema: 1
  updatedAt?: string
  rules: Record<string, ModelPriceRule>
}

export function modelPricingConfigPath(stateDir: string): string {
  return join(stateDir, AI_MODEL_PRICING_FILE)
}

export function sharedModelPricingConfigPath(dataRoot: string): string {
  return join(resolve(dataRoot), 'shared', 'billing', AI_MODEL_PRICING_FILE)
}

function parseIsoMsSafe(iso: unknown): number {
  if (typeof iso !== 'string' || iso.trim() === '') return 0
  const t = Date.parse(iso.trim())
  return Number.isFinite(t) && t > 0 ? t : 0
}

function isNonNegFinite(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0
}

/** 规范化单价配置目标键：`provider::model` 或 `provider::*`（渠道部分自动小写） */
export function normalizeModelPricingTargetKey(raw: unknown): string {
  const s = typeof raw === 'string' ? raw.trim() : ''
  if (s === '') return ''
  const sep = s.indexOf('::')
  if (sep <= 0) return ''
  const provRaw = s.slice(0, sep).trim()
  const modRaw = s.slice(sep + 2).trim()
  if (provRaw === '' || modRaw === '') return ''
  if (modRaw === '*') {
    const provLower = provRaw.toLowerCase()
    const provKey = provLower === 'deepseek-account' ? 'deepseek' : provLower
    return `${provKey}::*`
  }
  return normalizeModelRoute(provRaw, modRaw).modelKey
}

export function normalizeModelPriceRule(raw: unknown): ModelPriceRule | null {
  if (raw == null || typeof raw !== 'object' || Array.isArray(raw)) return null
  const o = raw as Record<string, unknown>
  if (o.mode === 'unpriced') {
    return { mode: 'unpriced' }
  }
  if (o.mode === 'custom') {
    const inputPerM = isNonNegFinite(o.inputPerM) ? roundMoney(o.inputPerM) : 0
    const cacheHitPerM = isNonNegFinite(o.cacheHitPerM) ? roundMoney(o.cacheHitPerM) : 0
    const outputPerM = isNonNegFinite(o.outputPerM) ? roundMoney(o.outputPerM) : 0
    return { mode: 'custom', inputPerM, cacheHitPerM, outputPerM }
  }
  return null
}

function readModelPricingFile(file: string): ModelPricingConfigFile | null {
  return readCachedFileParse<ModelPricingConfigFile | null>('model-pricing', file, () => {
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8')) as unknown
      if (parsed == null || typeof parsed !== 'object' || Array.isArray(parsed)) return null
      const o = parsed as { updatedAt?: unknown; rules?: unknown }
      const rulesObj = o.rules != null && typeof o.rules === 'object' && !Array.isArray(o.rules)
        ? (o.rules as Record<string, unknown>)
        : {}
      const rules: Record<string, ModelPriceRule> = {}
      for (const [k, v] of Object.entries(rulesObj)) {
        const key = normalizeModelPricingTargetKey(k)
        const rule = normalizeModelPriceRule(v)
        if (key !== '' && rule != null) rules[key] = rule
      }
      const updatedAt = typeof o.updatedAt === 'string' && o.updatedAt.trim() !== '' ? o.updatedAt.trim() : undefined
      return { schema: 1, ...(updatedAt != null ? { updatedAt } : {}), rules }
    } catch {
      return null
    }
  }, null)
}

/**
 * 读取外接模型自定义单价规则表（文件不存在或损坏时静默返回 `{}`）。
 * 传入 `dataRoot` 时与 `<dataRoot>/shared/billing/ai-model-pricing.json` 按 `updatedAt` 最新优先合并。
 */
export function readModelPricingConfig(stateDir: string, dataRoot?: string): Record<string, ModelPriceRule> {
  const sDir = typeof stateDir === 'string' ? stateDir.trim() : ''
  const dRoot = typeof dataRoot === 'string' ? dataRoot.trim() : ''
  const local = sDir !== '' ? readModelPricingFile(modelPricingConfigPath(sDir)) : null
  const shared = dRoot !== '' ? readModelPricingFile(sharedModelPricingConfigPath(dRoot)) : null
  if (local == null && shared == null) return {}
  if (local == null) return { ...shared!.rules }
  if (shared == null) return { ...local.rules }
  return parseIsoMsSafe(shared.updatedAt) > parseIsoMsSafe(local.updatedAt)
    ? { ...shared.rules }
    : { ...local.rules }
}

/**
 * 更新或删除单条模型/渠道自定义单价规则（`rule: null` 表示恢复默认口径），
 * 并原子落盘至 `<stateDir>/ai-model-pricing.json` 与共享镜像 `<dataRoot>/shared/billing/ai-model-pricing.json`。
 */
export function saveModelPricingRule(
  stateDir: string,
  patch: { targetKey: string; rule: ModelPriceRule | null },
  dataRoot?: string,
): Record<string, ModelPriceRule> {
  const sDir = typeof stateDir === 'string' ? stateDir.trim() : ''
  const dRoot = typeof dataRoot === 'string' ? dataRoot.trim() : ''
  const key = normalizeModelPricingTargetKey(patch.targetKey)
  if (key === '') throw new Error('无效的模型或渠道标识（需形如 provider::model 或 provider::*）')

  const nextRules = readModelPricingConfig(sDir, dRoot)
  if (patch.rule == null) {
    delete nextRules[key]
  } else {
    const clean = normalizeModelPriceRule(patch.rule)
    if (clean == null) throw new Error('无效的单价规则配置')
    nextRules[key] = clean
  }

  const payload: ModelPricingConfigFile = {
    schema: 1,
    updatedAt: new Date().toISOString(),
    rules: nextRules,
  }
  const text = JSON.stringify(payload, null, 2) + '\n'
  if (sDir !== '') {
    const localFile = modelPricingConfigPath(sDir)
    mkdirSync(dirname(localFile), { recursive: true })
    writeFileAtomic(localFile, text, 'utf8')
  }
  if (dRoot !== '') {
    const sharedFile = sharedModelPricingConfigPath(dRoot)
    mkdirSync(dirname(sharedFile), { recursive: true })
    writeFileAtomic(sharedFile, text, 'utf8')
  }
  bumpBillingSummaryEpoch()
  return nextRules
}

export function findCustomRuleForRoute(
  customRules: Readonly<Record<string, ModelPriceRule>>,
  route: NormalizedModelRoute,
): ModelPriceRule | undefined {
  return customRules[route.modelKey] ?? customRules[`${route.providerKey}::*`]
}

/* ---------------- 会话事件逐次折叠（含 provider 提取与多模型分组） ---------------- */

export interface FoldedCallEvent {
  at: number
  /** 原始或规范渠道标识（老快照缺失时为空，按模型与上下文回退） */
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
}

const strTrim = (v: unknown): string => (typeof v === 'string' ? v.trim() : '')

/** 将会话原始事件逐条折算为带时间戳与 `(provider, model)` 的用量记录（与 `usage.ts` `foldEvents` 单价口径完全一致） */
export function foldSessionEventsDetailed(events: readonly unknown[], fallbackAt = 0): FoldedCallEvent[] {
  const out: FoldedCallEvent[] = []
  let lastTs = posInt(fallbackAt)
  let activeProvider = ''
  let activeModel = ''
  let firstMsgProvider = ''
  let firstMsgModel = ''

  for (const raw of events) {
    if (raw == null || typeof raw !== 'object') continue
    const e = raw as {
      type?: unknown
      time?: unknown
      data?: {
        usage?: Record<string, unknown>
        name?: unknown
        agentProvider?: unknown
        agentModel?: unknown
        provider?: unknown
        model?: unknown
        header?: { config?: { provider?: unknown; model?: unknown } }
        message?: { source?: { provider?: unknown; model?: unknown } }
      }
    }
    const ts = posInt(e.time)
    if (ts > 0) lastTs = ts
    const at = ts > 0 ? ts : lastTs

    if (e.type === 'subagent/descriptor') {
      const p = strTrim(e.data?.agentProvider ?? e.data?.provider)
      const m = strTrim(e.data?.agentModel ?? e.data?.model)
      if (p !== '') activeProvider = p
      if (m !== '') activeModel = m
      continue
    }
    if (e.type === 'request/header') {
      const cfg = e.data?.header?.config
      const p = strTrim(cfg?.provider ?? e.data?.provider)
      const m = strTrim(cfg?.model ?? e.data?.model)
      if (p !== '') activeProvider = p
      if (m !== '') activeModel = m
      continue
    }
    if (e.type === 'request/context') {
      const p = strTrim(e.data?.provider)
      const m = strTrim(e.data?.model)
      if (p !== '') activeProvider = p
      if (m !== '') activeModel = m
      continue
    }

    if (e.type === 'tool/call') {
      const name = typeof e.data?.name === 'string' ? e.data.name : ''
      if (name === 'web_search') {
        out.push({
          at,
          ...(activeProvider !== '' ? { provider: activeProvider } : {}),
          model: activeModel,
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
          ...(activeProvider !== '' ? { provider: activeProvider } : {}),
          model: activeModel,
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
    const srcProvider = strTrim(e.data?.message?.source?.provider)
    const srcModel = strTrim(e.data?.message?.source?.model)
    if (srcProvider !== '') activeProvider = srcProvider
    if (srcModel !== '') activeModel = srcModel
    const effProvider = srcProvider || activeProvider
    const effModel = srcModel || activeModel
    if (firstMsgProvider === '' && firstMsgModel === '' && (effProvider !== '' || effModel !== '')) {
      firstMsgProvider = effProvider
      firstMsgModel = effModel
    }

    const est = estimateCallCost(
      { input: norm.in, cacheRead: norm.cacheRead, cacheWrite: norm.cacheWrite, output: norm.out },
      { provider: effProvider, model: effModel },
      at,
    )
    out.push({
      at,
      ...(effProvider !== '' ? { provider: effProvider } : {}),
      model: effModel,
      in: norm.in,
      cacheRead: norm.cacheRead,
      cacheWrite: norm.cacheWrite,
      out: norm.out,
      total: norm.total,
      cost: est.cost,
      savedByCache: est.savedByCache,
      searches: 0,
      fetches: 0,
      toolCost: 0,
    })
  }

  // 若首条 tool/call 先于首条 assistant/message 出现且未携带模型，回填首条消息路由避免分裂出空模型切片
  if (firstMsgProvider !== '' || firstMsgModel !== '') {
    for (const c of out) {
      if (c.total > 0) break
      if ((c.provider == null || c.provider === '') && c.model === '') {
        if (firstMsgProvider !== '') c.provider = firstMsgProvider
        if (firstMsgModel !== '') c.model = firstMsgModel
      }
    }
  }
  return out
}

export function normalizeFoldedCallEvent(raw: unknown): FoldedCallEvent | null {
  if (raw == null || typeof raw !== 'object') return null
  const o = raw as Record<string, unknown>
  const at = posInt(o.at)
  const provider = strTrim(o.provider)
  const model = strTrim(o.model)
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
    ...(provider !== '' ? { provider } : {}),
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
 * 为会话内单条调用推断回退渠道：
 *  - 调用自身已带 `provider` → 直接使用；
 *  - 调用无 `provider` 但显式带 `deepseek*` 模型且线程回退为外接渠道（中途切模型老日志） → 不强套外接渠道，保持 DeepSeek 归属；
 *  - 其余情况安全回退线程/节点配置的 `fallbackProvider`。
 */
export function resolveCallRoute(
  callProvider: unknown,
  callModel: unknown,
  fallbackProvider: unknown,
  fallbackModel: unknown,
  providerNames?: Readonly<Record<string, string>>,
): NormalizedModelRoute {
  const cp = strTrim(callProvider)
  const cm = strTrim(callModel)
  const fp = strTrim(fallbackProvider)
  const fm = strTrim(fallbackModel)
  let effProvider = cp
  const effModel = cm || fm
  if (effProvider === '' && fp !== '') {
    const looksDeepSeek = cm !== '' && cm.toLowerCase().startsWith('deepseek')
    if (!looksDeepSeek || isOfficialDeepSeekRoute(fp, '') || (fm !== '' && cm === fm)) {
      effProvider = fp
    }
  }
  return normalizeModelRoute(effProvider, effModel, providerNames)
}

export interface GroupedModelCalls {
  route: NormalizedModelRoute
  pricingMode: PricingMode
  lastAt: number
  in: number
  cacheRead: number
  cacheWrite: number
  out: number
  total: number
  cost: number
  toolCost: number
  savedByCache: number
  searches: number
  fetches: number
  tokenCalls: number
  dailyCalls: Array<{ at: number; cost: number; toolCost: number; total: number; savedByCache: number; calls: number }>
}

/** 将同一会话在时间窗内的 `FoldedCallEvent` 按规范 `modelKey` 精准分组，并应用最新 `customRules` 重算单价 */
export function groupFoldedCallsByModel(
  calls: readonly FoldedCallEvent[],
  fallbackProvider: unknown,
  fallbackModel: unknown,
  customRules: Readonly<Record<string, ModelPriceRule>>,
  providerNames?: Readonly<Record<string, string>>,
): GroupedModelCalls[] {
  const groups = new Map<string, GroupedModelCalls>()
  for (const c of calls) {
    if (c.total === 0 && c.searches === 0 && c.fetches === 0) continue
    const route = resolveCallRoute(c.provider, c.model, fallbackProvider, fallbackModel, providerNames)
    const est = c.total > 0
      ? estimateCallCost(
        { input: c.in, cacheRead: c.cacheRead, cacheWrite: c.cacheWrite, output: c.out },
        { provider: route.providerKey, model: route.modelId },
        c.at,
        customRules,
      )
      : estimateCallCost(
        { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 },
        { provider: route.providerKey, model: route.modelId },
        c.at,
        customRules,
      )
    let g = groups.get(route.modelKey)
    if (g == null) {
      g = {
        route,
        pricingMode: est.pricingMode,
        lastAt: 0,
        in: 0,
        cacheRead: 0,
        cacheWrite: 0,
        out: 0,
        total: 0,
        cost: 0,
        toolCost: 0,
        savedByCache: 0,
        searches: 0,
        fetches: 0,
        tokenCalls: 0,
        dailyCalls: [],
      }
      groups.set(route.modelKey, g)
    }
    g.in += c.in
    g.cacheRead += c.cacheRead
    g.cacheWrite += c.cacheWrite
    g.out += c.out
    g.total += c.total
    g.cost += est.cost
    g.toolCost += c.toolCost
    g.savedByCache += est.savedByCache
    g.searches += c.searches
    g.fetches += c.fetches
    if (c.total > 0) g.tokenCalls += 1
    if (c.at > g.lastAt) g.lastAt = c.at
    g.dailyCalls.push({
      at: c.at,
      cost: est.cost,
      toolCost: c.toolCost,
      total: c.total,
      savedByCache: est.savedByCache,
      calls: c.total > 0 ? 1 : 0,
    })
  }
  return [...groups.values()]
}

/* ---------------- 模型与渠道维度汇总（byModel / byProvider）与联动筛选 ---------------- */

export interface BillingModelRow {
  modelKey: string
  provider: string
  providerLabel: string
  model: string
  isOfficialDeepSeek: boolean
  pricingMode: PricingMode
  cost: number
  tokenCost: number
  toolCost: number
  in: number
  cacheRead: number
  cacheWrite: number
  out: number
  total: number
  cacheHitRate: number
  savedByCache: number
  searches: number
  fetches: number
  calls: number
  audioMs?: number
  /** 占总费用百分比（0–100） */
  costShare: number
  /** 占总 Token 百分比（0–100） */
  tokenShare: number
  /** 若该模型或其渠道配置了自定义规则，透出给前端内联单价表单回显 */
  customRule?: ModelPriceRule
}

export interface BillingProviderRow {
  provider: string
  providerLabel: string
  isOfficialDeepSeek: boolean
  modelCount: number
  cost: number
  tokenCost: number
  toolCost: number
  in: number
  cacheRead: number
  cacheWrite: number
  out: number
  total: number
  cacheHitRate: number
  savedByCache: number
  searches: number
  fetches: number
  calls: number
  audioMs?: number
  /** 占总费用百分比（0–100） */
  costShare: number
  /** 占总 Token 百分比（0–100） */
  tokenShare: number
}

interface ModelAcc {
  route: NormalizedModelRoute
  pricingMode: PricingMode
  cost: number
  tokenCost: number
  toolCost: number
  in: number
  cacheRead: number
  cacheWrite: number
  out: number
  total: number
  savedByCache: number
  searches: number
  fetches: number
  calls: number
  audioMs: number
}

interface ProviderAcc {
  provider: string
  providerLabel: string
  isOfficialDeepSeek: boolean
  models: Set<string>
  cost: number
  tokenCost: number
  toolCost: number
  in: number
  cacheRead: number
  cacheWrite: number
  out: number
  total: number
  savedByCache: number
  searches: number
  fetches: number
  calls: number
  audioMs: number
}

export interface ModelAggregator {
  add: (entry: {
    route: NormalizedModelRoute
    pricingMode: PricingMode
    tokenCost: number
    toolCost: number
    in: number
    cacheRead: number
    cacheWrite: number
    out: number
    total: number
    savedByCache: number
    searches: number
    fetches: number
    calls: number
    audioMs?: number
  }) => void
  finalize: () => { byModel: BillingModelRow[]; byProvider: BillingProviderRow[] }
}

export function createModelAggregator(
  customRules: Readonly<Record<string, ModelPriceRule>>,
): ModelAggregator {
  const modelMap = new Map<string, ModelAcc>()
  const provMap = new Map<string, ProviderAcc>()

  return {
    add(entry) {
      const totalCost = entry.tokenCost + entry.toolCost
      const mk = entry.route.modelKey
      let m = modelMap.get(mk)
      if (m == null) {
        m = {
          route: entry.route,
          pricingMode: entry.pricingMode,
          cost: 0,
          tokenCost: 0,
          toolCost: 0,
          in: 0,
          cacheRead: 0,
          cacheWrite: 0,
          out: 0,
          total: 0,
          savedByCache: 0,
          searches: 0,
          fetches: 0,
          calls: 0,
          audioMs: 0,
        }
        modelMap.set(mk, m)
      }
      m.tokenCost += entry.tokenCost
      m.toolCost += entry.toolCost
      m.cost += totalCost
      m.in += entry.in
      m.cacheRead += entry.cacheRead
      m.cacheWrite += entry.cacheWrite
      m.out += entry.out
      m.total += entry.total
      m.savedByCache += entry.savedByCache
      m.searches += entry.searches
      m.fetches += entry.fetches
      m.calls += entry.calls
      m.audioMs += posInt(entry.audioMs)

      const pk = entry.route.providerKey
      let p = provMap.get(pk)
      if (p == null) {
        p = {
          provider: pk,
          providerLabel: entry.route.providerLabel,
          isOfficialDeepSeek: pk === 'deepseek',
          models: new Set<string>(),
          cost: 0,
          tokenCost: 0,
          toolCost: 0,
          in: 0,
          cacheRead: 0,
          cacheWrite: 0,
          out: 0,
          total: 0,
          savedByCache: 0,
          searches: 0,
          fetches: 0,
          calls: 0,
          audioMs: 0,
        }
        provMap.set(pk, p)
      }
      p.models.add(mk)
      p.tokenCost += entry.tokenCost
      p.toolCost += entry.toolCost
      p.cost += totalCost
      p.in += entry.in
      p.cacheRead += entry.cacheRead
      p.cacheWrite += entry.cacheWrite
      p.out += entry.out
      p.total += entry.total
      p.savedByCache += entry.savedByCache
      p.searches += entry.searches
      p.fetches += entry.fetches
      p.calls += entry.calls
      p.audioMs += posInt(entry.audioMs)
    },
    finalize() {
      let grandCost = 0
      let grandTokens = 0
      for (const m of modelMap.values()) {
        grandCost += m.cost
        grandTokens += m.total
      }
      const pctOf = (part: number, whole: number): number =>
        whole > 0 ? Math.round((part / whole) * 1000) / 10 : 0

      const byModel: BillingModelRow[] = [...modelMap.values()]
        .map((m) => {
          const promptTotal = m.in + m.cacheRead + m.cacheWrite
          const customRule = findCustomRuleForRoute(customRules, m.route)
          return {
            modelKey: m.route.modelKey,
            provider: m.route.providerKey,
            providerLabel: m.route.providerLabel,
            model: m.route.modelId,
            isOfficialDeepSeek: m.route.isOfficialDeepSeek,
            pricingMode: m.pricingMode,
            cost: roundMoney(m.cost),
            tokenCost: roundMoney(m.tokenCost),
            toolCost: roundMoney(m.toolCost),
            in: m.in,
            cacheRead: m.cacheRead,
            cacheWrite: m.cacheWrite,
            out: m.out,
            total: m.total,
            cacheHitRate: promptTotal > 0 ? Math.round((m.cacheRead / promptTotal) * 1000) / 10 : 0,
            savedByCache: roundMoney(m.savedByCache),
            searches: m.searches,
            fetches: m.fetches,
            calls: m.calls,
            ...(m.audioMs > 0 ? { audioMs: m.audioMs } : {}),
            costShare: pctOf(m.cost, grandCost),
            tokenShare: pctOf(m.total, grandTokens),
            ...(customRule != null ? { customRule } : {}),
          }
        })
        .sort((a, b) => (b.cost !== a.cost ? b.cost - a.cost : (b.total !== a.total ? b.total - a.total : b.calls - a.calls)))

      const byProvider: BillingProviderRow[] = [...provMap.values()]
        .map((p) => {
          const promptTotal = p.in + p.cacheRead + p.cacheWrite
          return {
            provider: p.provider,
            providerLabel: p.providerLabel,
            isOfficialDeepSeek: p.isOfficialDeepSeek,
            modelCount: p.models.size,
            cost: roundMoney(p.cost),
            tokenCost: roundMoney(p.tokenCost),
            toolCost: roundMoney(p.toolCost),
            in: p.in,
            cacheRead: p.cacheRead,
            cacheWrite: p.cacheWrite,
            out: p.out,
            total: p.total,
            cacheHitRate: promptTotal > 0 ? Math.round((p.cacheRead / promptTotal) * 1000) / 10 : 0,
            savedByCache: roundMoney(p.savedByCache),
            searches: p.searches,
            fetches: p.fetches,
            calls: p.calls,
            ...(p.audioMs > 0 ? { audioMs: p.audioMs } : {}),
            costShare: pctOf(p.cost, grandCost),
            tokenShare: pctOf(p.total, grandTokens),
          }
        })
        .sort((a, b) => (b.cost !== a.cost ? b.cost - a.cost : (b.total !== a.total ? b.total - a.total : b.calls - a.calls)))

      return { byModel, byProvider }
    },
  }
}

export function createBillingFilterMatcher(
  providerFilter?: string,
  modelKeyFilter?: string,
): (route: NormalizedModelRoute) => boolean {
  const mkNorm = normalizeModelPricingTargetKey(modelKeyFilter)
  const provRaw = strTrim(providerFilter).toLowerCase()
  const provNorm = provRaw === 'deepseek-account' ? 'deepseek' : provRaw
  if (mkNorm !== '') {
    if (mkNorm.endsWith('::*')) {
      const p = mkNorm.slice(0, -3)
      return (r) => r.providerKey === p
    }
    return (r) => r.modelKey === mkNorm
  }
  if (provNorm !== '') {
    return (r) => r.providerKey === provNorm
  }
  return () => true
}

/* ---------------- 脱敏 CSV 导出（带 UTF-8 BOM，兼容既有前 5 列表头契约） ---------------- */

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

export function pricingModeLabel(mode: PricingMode | undefined, category?: string): string {
  if (category === 'asr') return 'DeepSeek ASR'
  if (mode === 'custom') return '自定义单价'
  if (mode === 'unpriced') return '套餐/未设价'
  return 'DeepSeek官方'
}

/** 导出脱敏标准 CSV（含 UTF-8 BOM，保留前 5 列表头前缀，新增「渠道」与「计费口径」列，绝不输出本机绝对路径） */
export function formatBillingCsv(summary: BillingSummary): string {
  const header = [
    '时间',
    '项目',
    '功能场景',
    '说明',
    '模型',
    '渠道',
    '计费口径',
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
    const route = normalizeModelRoute(r.provider, r.model)
    const provText = (r.providerLabel && r.providerLabel.trim() !== '') ? r.providerLabel.trim() : route.providerLabel
    const modeText = pricingModeLabel(r.pricingMode ?? (route.isOfficialDeepSeek ? 'deepseek-official' : 'unpriced'), r.category)
    lines.push([
      formatBjDateTime(r.at),
      r.projectName,
      r.categoryLabel,
      r.label,
      r.model || 'default',
      provText,
      modeText,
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

/* ---------------- 轻量 JSONL 账本解析、滚动折叠、读取缓存与多端镜像 ---------------- */

interface LedgerCacheEntry {
  mtimeMs: number
  size: number
  records: BillingRecord[]
}

const ledgerCache = new Map<string, LedgerCacheEntry>()
const MAX_LEDGER_CACHE = 512

interface FileParseCacheEntry {
  mtimeMs: number
  size: number
  value: unknown
}

const fileParseCache = new Map<string, FileParseCacheEntry>()
const MAX_FILE_PARSE_CACHE = 1024

let billingSummaryEpoch = 0

/** 返回当前账单聚合结果缓存版本号（每次写账本/改单价/清缓存时递增） */
export function getBillingSummaryEpoch(): number {
  return billingSummaryEpoch
}

/** 主动令 `buildBillingSummary` 短 TTL 缓存失效 */
export function bumpBillingSummaryEpoch(): void {
  billingSummaryEpoch += 1
}

/** 按 `namespace + file + mtimeMs + size` 缓存 JSON/文本文件解析结果，文件未变时零 `readFileSync` / `JSON.parse` */
export function readCachedFileParse<T>(
  namespace: string,
  file: string,
  parser: () => T,
  emptyValue: T,
): T {
  const key = `${namespace}\0${dirKeyLocal(file)}`
  let st: { mtimeMs: number; size: number }
  try {
    const s = statSync(file)
    if (!s.isFile()) {
      fileParseCache.delete(key)
      return emptyValue
    }
    st = { mtimeMs: s.mtimeMs, size: s.size }
  } catch {
    fileParseCache.delete(key)
    return emptyValue
  }
  const hit = fileParseCache.get(key)
  if (hit != null && hit.mtimeMs === st.mtimeMs && hit.size === st.size) {
    return hit.value as T
  }
  const value = parser()
  if (!fileParseCache.has(key) && fileParseCache.size >= MAX_FILE_PARSE_CACHE) {
    const oldest = fileParseCache.keys().next().value
    if (oldest !== undefined) fileParseCache.delete(oldest)
  }
  fileParseCache.set(key, { mtimeMs: st.mtimeMs, size: st.size, value })
  return value
}

export const BILLING_FOLD_CACHE_FILE = 'billing-fold-cache.json'
export const MAX_DISK_FOLD_CACHE_ENTRIES = 2000

export interface DiskFoldCacheEntry {
  file: string
  mtimeMs: number
  size: number
  calls: FoldedCallEvent[]
}

export function billingFoldCachePath(stateDir: string): string {
  return join(stateDir, BILLING_FOLD_CACHE_FILE)
}

/** 读取 `<stateDir>/billing-fold-cache.json` 持久化折叠缓存（文件缺失或损坏静默返回空表） */
export function readDiskSessionFoldCache(stateDir: string): Map<string, DiskFoldCacheEntry> {
  const out = new Map<string, DiskFoldCacheEntry>()
  const dir = typeof stateDir === 'string' ? stateDir.trim() : ''
  if (dir === '') return out
  const file = billingFoldCachePath(dir)
  if (!existsSync(file)) return out
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as { entries?: unknown } | null
    const rawEntries = parsed?.entries
    if (rawEntries == null || typeof rawEntries !== 'object' || Array.isArray(rawEntries)) return out
    for (const [rawSid, rawVal] of Object.entries(rawEntries as Record<string, unknown>)) {
      const sid = rawSid.trim()
      if (sid === '' || rawVal == null || typeof rawVal !== 'object' || Array.isArray(rawVal)) continue
      const o = rawVal as { file?: unknown; mtimeMs?: unknown; size?: unknown; calls?: unknown }
      const f = typeof o.file === 'string' ? o.file.trim() : ''
      const mtimeMs = typeof o.mtimeMs === 'number' && Number.isFinite(o.mtimeMs) ? o.mtimeMs : -1
      const size = typeof o.size === 'number' && Number.isFinite(o.size) && o.size >= 0 ? o.size : -1
      if (f === '' || mtimeMs < 0 || size < 0 || !Array.isArray(o.calls)) continue
      const calls: FoldedCallEvent[] = []
      for (const item of o.calls) {
        const norm = normalizeFoldedCallEvent(item)
        if (norm != null) calls.push(norm)
      }
      out.set(sid, { file: f, mtimeMs, size, calls })
    }
  } catch { /* 损坏缓存文件静默忽略 */ }
  return out
}

/** 原子落盘 `<stateDir>/billing-fold-cache.json`（保留最近 2,000 个会话，异常静默不阻断账单） */
export function writeDiskSessionFoldCache(
  stateDir: string,
  entries: ReadonlyMap<string, DiskFoldCacheEntry>,
): void {
  const dir = typeof stateDir === 'string' ? stateDir.trim() : ''
  if (dir === '') return
  try {
    const all = [...entries.entries()]
    const sliced = all.length > MAX_DISK_FOLD_CACHE_ENTRIES
      ? all.slice(all.length - MAX_DISK_FOLD_CACHE_ENTRIES)
      : all
    const obj: Record<string, DiskFoldCacheEntry> = {}
    for (const [sid, entry] of sliced) {
      obj[sid] = {
        file: entry.file,
        mtimeMs: entry.mtimeMs,
        size: entry.size,
        calls: entry.calls,
      }
    }
    const file = billingFoldCachePath(dir)
    mkdirSync(dirname(file), { recursive: true })
    writeFileAtomic(file, JSON.stringify({ schema: 1, entries: obj }) + '\n', 'utf8')
  } catch { /* 落盘失败静默忽略 */ }
}

export function clearBillingLedgerCacheForTest(): void {
  ledgerCache.clear()
  fileParseCache.clear()
  bumpBillingSummaryEpoch()
}

export function parseBillingRecordLine(line: string): BillingRecord | null {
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
    const provider = typeof o.provider === 'string' ? o.provider.trim() : ''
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
    const est = estimateCallCost({ input: inTok, cacheRead, cacheWrite, output: outTok }, { provider, model }, at)
    const cost = typeof o.cost === 'number' && Number.isFinite(o.cost) && o.cost >= 0
      ? o.cost
      : est.cost
    const savedByCache = typeof o.savedByCache === 'number' && Number.isFinite(o.savedByCache) && o.savedByCache >= 0
      ? o.savedByCache
      : est.savedByCache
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
      ...(provider !== '' ? { provider } : {}),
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
 *  - 将早于保留窗口且不含 `sourceSessionId` 的旧记录按 `(bjDateKey(at), project, category, provider, model)` 无损聚合为单条汇总记录；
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
      provider: string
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
      const recProv = typeof rec.provider === 'string' ? rec.provider.trim() : ''
      const key = `${dayKey}|${projKey}|${rec.category}|${recProv}|${rec.model}`
      const recCalls = posInt(rec.calls) || 1
      let b = buckets.get(key)
      if (b == null) {
        b = {
          at: bjDayStartMs(rec.at),
          category: rec.category,
          project: rec.project,
          projectName: rec.projectName,
          provider: recProv,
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
          ...(b.provider !== '' ? { provider: b.provider } : {}),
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
    bumpBillingSummaryEpoch()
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

/** 读取 `<stateDir>/ai-billing.jsonl`（带 mtime/size 缓存，坏行静默跳过） */
export function readBillingLedger(stateDir: string): BillingRecord[] {
  const dir = typeof stateDir === 'string' ? stateDir.trim() : ''
  if (dir === '') return []
  return readBillingJsonlFile(billingFileOf(dir))
}

/**
 * 将本机 `<stateDir>/ai-billing.jsonl` 按需原子镜像到 `<dataRoot>/shared/billing/ai-devices/<deviceId>.jsonl`。
 * 源文件不存在/为空或与目标字节完全一致时跳过写盘，避免无效变更触发云同步。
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

export function classifyUsageSession(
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

export interface DailyAcc {
  cost: number
  tokenCost: number
  toolCost: number
  total: number
  calls: number
  savedByCache: number
}

export function buildDailySeries(range: BillingRange, nowMs: number, dailyMap: ReadonlyMap<string, DailyAcc>): BillingDailyPoint[] {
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

export function readRegisteredProjects(stateDir: string): Array<{ path: string; name: string; at: string }> {
  const f = join(stateDir, 'projects.json')
  const cached = readCachedFileParse<Array<{ path: string; name: string; at: string }>>('projects-json', f, () => {
    try {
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
  }, [])
  return cached.map((item) => ({ ...item }))
}

export function parseIsoMs(iso: string | undefined): number {
  if (typeof iso !== 'string' || iso.trim() === '') return 0
  const t = Date.parse(iso)
  return Number.isFinite(t) && t > 0 ? Math.round(t) : 0
}

