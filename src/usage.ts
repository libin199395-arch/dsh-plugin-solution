/**
 * 逐节 token 消耗与折算金额（纯计算 + 小缓存文件）。
 *
 * 数据来源：子代理会话的完整事件日志（由 index.ts 直读注入），
 * 只认 `assistant/message` 事件里的 `data.usage`（provider 实际回报的用量，不是估算），
 * 金额按**每次调用**当时的模型 + 事件时间（高峰/空闲）逐条折算，再累加 —— 不拿总量乘平均单价。
 *
 * 口径（与费单一致）：输入 + 缓存命中读取 + 缓存写入 + 输出 = 合计。
 * `inputTokens` 不含缓存命中时，两者相加才是这次调用真正吃掉的 prompt token。
 *
 * **会话 → 节点的归属一次认定、永久记账**（`UsageCache.owner`，2026-11-25）：
 * 某个会话第一次被算到哪一节头上，就写进 `owner`；之后重新生成换会话、台账丢行、
 * 甚至 host 重启，这一笔都不会从那节身上掉下来。缓存里的 `sessions` 只是"会话值多少钱"，
 * `owner` 才是账本 —— 只按「当前 childId + 台账」归属会在重新生成那一下把上一版的钱抹掉
 * （老板实测：100.3M 一次 regen 之后掉回 8x M）。
 *
 * 价格来源：https://api-docs.deepseek.com/zh-cn/quick_start/pricing/（2026-11 抓取）
 *   deepseek-flash   缓存命中 0.02/0.04，未命中 1/2，输出 4/8（元 / 百万 token，[空闲, 高峰]）
 *   deepseek-v4-pro  缓存命中 0.15/0.30，未命中 4.5/9，输出 13.5/27
 * 高峰 = 北京时间周一至周五 09:00–12:00、14:00–18:00；其余时段（含周末）空闲。
 * **法定节假日未扣除**（需要更新节日表），所以高峰计价可能略高估；金额是折算值，不是账单。
 */

import { join } from 'node:path'

/** 单个 `(provider, model)` 维度切片（逐次调用累计，用于多模型/多渠道精准拆分） */
export interface UsageModelSlice {
  provider: string
  model: string
  in: number
  cacheRead: number
  cacheWrite: number
  out: number
  total: number
  cost: number
  searches?: number
  fetches?: number
  toolCost?: number
  calls: number
}

/** 一次或多次模型调用折出来的用量（时间是折叠时的本机毫秒，仅用于缓存失效判断） */
export interface UsageEntry {
  /** 输入（不含缓存命中） */
  in: number
  /** 缓存命中读取 */
  cacheRead: number
  /** 缓存写入 */
  cacheWrite: number
  /** 输出 */
  out: number
  /** 合计 = 上四项之和 */
  total: number
  /** 按官方价折算的 token 金额（元）；外接未设价渠道为 0 */
  cost: number
  /** 联网搜索调用次数（tool/call: web_search） */
  searches: number
  /** 网页抓取调用次数（tool/call: web_fetch） */
  fetches: number
  /** 按次计费的工具费（元）：搜索/抓取各 5 元 / 1,000 次 */
  toolCost: number
  /** 逐次调用里出现过的模型（去重；空 = 老日志没记模型） */
  models: string[]
  /** 可选：按 `(provider, model)` 精准拆分的逐次切片（旧缓存缺失时不补空数组以保持向后兼容） */
  byModel?: UsageModelSlice[]
  at: number
}

/** 逐会话缓存：key = 子代理会话 id（不是节点 id，重生成会换会话）；归属另记在 owner */
export interface UsageCache {
  /**
   * v4（2026-11-25）：加了 owner / partial / anchors。
   * v3 缓存仍可读（会话值不变，只是补三个空表）——不整份作废，免得一次重读上百个会话。
   */
  v: 4
  sessions: Record<string, UsageEntry>
  /**
   * 会话 → 节点（一次认定、永久记账）。这是**账本**：重新生成把 childId 换成新会话后，
   * 旧会话仍在它那一节名下，合计不会掉。value 是节点 id（节点后来被删也留着，钱真的花了）。
   */
  owner: Record<string, string>
  /**
   * 还没定稿的会话（在生成中读过、之后可能还在追加）。结束后必须再读一次补尾巴，
   * 否则每节都停在"跑到一半那一刻"的数字上（最后一轮输出经常是整篇正文）。
   */
  partial: Record<string, 1>
  /** 已补过账的锚点会话 id（历史 run 记 1；驻留锚点记日志大小/run 签名串，变化时自动重扫） */
  anchors: Record<string, 1 | string>
  /** 读失败的次数：>=2 就按 0 记账，不再反复读坏会话 */
  tried: Record<string, number>
}

/** 空缓存（v4） */
export const emptyUsageCache = (): UsageCache => ({ v: 4, sessions: {}, owner: {}, partial: {}, anchors: {}, tried: {} })

/**
 * 派工标签 → 节点 id：driver 派写手用 `wb-<节点>`、审稿用 `rv-<节点>`（driver.ts 的 label）。
 * 锚点会话叫 `wb-run-<runId>`（一轮一个），那不是节点，返回空串。
 */
export function unitOfLabel(label: unknown): string {
  const s = typeof label === 'string' ? label.trim() : ''
  const m = /^(?:wb|rv)-(.+)$/.exec(s)
  if (m == null) return ''
  const unit = m[1].trim()
  if (unit === '' || unit.startsWith('run-') || unit.startsWith('shared-')) return ''
  return unit
}

/** 官方单价：元 / 百万 token，[空闲, 高峰] */
export interface PriceRow { hit: readonly [number, number]; miss: readonly [number, number]; out: readonly [number, number] }

export const PRICES: Readonly<Record<'flash' | 'pro', PriceRow>> = {
  flash: { hit: [0.02, 0.04], miss: [1, 2], out: [4, 8] },
  pro: { hit: [0.15, 0.30], miss: [4.5, 9], out: [13.5, 27] },
}

/**
 * 按次计费的工具（元 / 1,000 次，2026-11 官网价）：
 *  - 联网搜索（web_search）5 元 / 千次
 *  - 网页抓取（web_fetch）5 元 / 千次
 * 文件解析/OCR、语音合成/识别这条流水线不调用，所以不在这里（调用时再加档）。
 */
export const TOOL_PRICE_PER_K = { search: 5, fetch: 5 } as const
/** 一次工具调用折多少钱（元）：搜索/抓取各自 5 元 / 1000 次 */
export const TOOL_CALL_PRICE = { search: TOOL_PRICE_PER_K.search / 1000, fetch: TOOL_PRICE_PER_K.fetch / 1000 } as const

export const emptyUsage = (at = 0): UsageEntry => ({
  in: 0, cacheRead: 0, cacheWrite: 0, out: 0, total: 0, cost: 0, searches: 0, fetches: 0, toolCost: 0, models: [], at,
})

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.round(v) : 0)

/** 模型名 → 价格档：带 pro 的按 v4-pro，其余（含未知/空）按 flash（当前子代理默认就是 flash） */
export function priceTierOf(model: unknown): 'flash' | 'pro' {
  const m = typeof model === 'string' ? model.toLowerCase() : ''
  return m.includes('pro') ? 'pro' : 'flash'
}

/** 事件时间（epoch ms）是否落在北京时间高峰时段：周一至周五 09:00–12:00 / 14:00–18:00 */
export function isPeak(timeMs: unknown): boolean {
  if (typeof timeMs !== 'number' || !Number.isFinite(timeMs)) return false
  // 北京时间没有夏令时：直接按 UTC+8 取「当地」星期与小时，避免依赖宿主时区
  const d = new Date(timeMs + 8 * 3600_000)
  const day = d.getUTCDay() // 0=周日 … 6=周六
  const hour = d.getUTCHours()
  if (day === 0 || day === 6) return false
  return (hour >= 9 && hour < 12) || (hour >= 14 && hour < 18)
}

/** 单次调用的金额（元）：缓存命中按 hit，未命中输入 + 缓存写按 miss，输出按 out */
export function costOf(usage: { input?: number; cacheRead?: number; cacheWrite?: number; output?: number }, tier: 'flash' | 'pro', peak: boolean): number {
  const p = PRICES[tier]
  const i = peak ? 1 : 0
  const miss = (usage.input ?? 0) + (usage.cacheWrite ?? 0)
  const hit = usage.cacheRead ?? 0
  const out = usage.output ?? 0
  return (miss * p.miss[i] + hit * p.hit[i] + out * p.out[i]) / 1e6
}

/** 计费口径：DeepSeek 官方高低峰价 / 外接或覆写自定义单价 / 套餐或未设价（0 元） */
export type PricingMode = 'deepseek-official' | 'custom' | 'unpriced'

/** 自定义模型/渠道单价规则（单位：元 / 百万 Token） */
export interface ModelPriceRule {
  mode: 'unpriced' | 'custom'
  /** 未命中输入（含缓存写入）单价（元 / 百万 Token） */
  inputPerM?: number
  /** 缓存命中读取单价（元 / 百万 Token） */
  cacheHitPerM?: number
  /** 输出单价（元 / 百万 Token） */
  outputPerM?: number
}

/** 归一化后的 `(provider, model)` 路由信息 */
export interface NormalizedModelRoute {
  providerKey: string
  providerLabel: string
  modelId: string
  modelKey: string
  isOfficialDeepSeek: boolean
}

const KNOWN_ROUTE_PREFIXES = new Set([
  'deepseek',
  'deepseek-account',
  'workbuddy',
  'qwenwork',
  'openai',
  'anthropic',
  'google',
  'gemini',
  'openrouter',
  'qwen',
  'dashscope',
  'aliyun',
  'moonshot',
  'kimi',
  'zhipu',
  'glm',
  'minimax',
  'doubao',
  'volcengine',
  'ark',
  'azure',
  'bedrock',
  'vertex',
  'ollama',
  'lmstudio',
  'vllm',
  'siliconflow',
  'together',
  'groq',
  'fireworks',
  'xai',
  'mistral',
  'cohere',
  'perplexity',
  'baichuan',
  'stepfun',
  'yi',
  'hunyuan',
  'spark',
  'tencent',
  'baidu',
  'qianfan',
  'ernie',
  'huawei',
  'modelarts',
  'github',
  'copilot',
  'cursor',
  'custom',
])

const nonNegFinite = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0)

/**
 * 规范化 `(provider, model)` 路由标识：
 *  - 支持 `provider::model` 或常见外接前缀 `prov/model` 自动拆分；
 *  - `deepseek` / `deepseek-account` 以及缺省渠道下的 `deepseek*` 或空模型归一为 `deepseek`（展示名 `DeepSeek`）；
 *  - 外接渠道（如 `workbuddy`、`qwenwork`）原样保留渠道键（小写）与展示名，绝不误归入 DeepSeek。
 */
export function normalizeModelRoute(
  providerRaw: unknown,
  modelRaw: unknown,
  providerNames?: Readonly<Record<string, string>>,
): NormalizedModelRoute {
  let prov = typeof providerRaw === 'string' ? providerRaw.trim() : ''
  let mod = typeof modelRaw === 'string' ? modelRaw.trim() : ''

  if (prov === '' && mod !== '') {
    const sep = mod.indexOf('::')
    if (sep > 0) {
      const p = mod.slice(0, sep).trim()
      const m = mod.slice(sep + 2).trim()
      if (p !== '' && m !== '') {
        prov = p
        mod = m
      }
    } else {
      const slash = mod.indexOf('/')
      if (slash > 0 && slash < mod.length - 1) {
        const prefix = mod.slice(0, slash).trim()
        const rest = mod.slice(slash + 1).trim()
        const prefixLower = prefix.toLowerCase()
        if (
          prefix !== ''
          && rest !== ''
          && (KNOWN_ROUTE_PREFIXES.has(prefixLower) || (providerNames != null && typeof providerNames[prefixLower] === 'string'))
        ) {
          prov = prefix
          mod = rest
        }
      }
    }
  }

  const provLower = prov.toLowerCase()
  const modLower = mod.toLowerCase()
  const isDeepSeekChannel =
    provLower === 'deepseek'
    || provLower === 'deepseek-account'
    || (prov === '' && (mod === '' || modLower === 'deepseek-asr' || modLower.startsWith('deepseek')))

  const providerKey = isDeepSeekChannel ? 'deepseek' : (provLower !== '' ? provLower : 'unknown')
  const mappedName = providerNames != null && typeof providerNames[providerKey] === 'string'
    ? providerNames[providerKey].trim()
    : ''
  const providerLabel = isDeepSeekChannel
    ? 'DeepSeek'
    : (mappedName !== '' ? mappedName : (prov !== '' ? prov : 'unknown'))

  const modelId = mod !== '' ? mod : 'default'
  const modelKey = `${providerKey}::${modelId}`
  const isOfficialDeepSeek = providerKey === 'deepseek' && modelId.toLowerCase() !== 'deepseek-asr'

  return { providerKey, providerLabel, modelId, modelKey, isOfficialDeepSeek }
}

/**
 * 判断该次调用是否适用内置 DeepSeek 官方高低峰价格表：
 *  - `providerKey === 'deepseek'` 且 `modelId !== 'deepseek-asr'` 返回 `true`；
 *  - 显式指定外接渠道（如 `workbuddy`、`qwenwork`）严格返回 `false`，即使模型名含 `deepseek` 或 `pro` 也不套用官方扣费。
 */
export function isOfficialDeepSeekRoute(providerRaw: unknown, modelRaw: unknown): boolean {
  return normalizeModelRoute(providerRaw, modelRaw).isOfficialDeepSeek
}

/**
 * 按路由与可选自定义单价规则估算单次调用费用与 KV 缓存节省额：
 *  1. 优先命中 `customRules["${providerKey}::${modelId}"]`，次之 `customRules["${providerKey}::*"]`；
 *  2. 未配置规则且为 DeepSeek 官方渠道 → 沿用内置高低峰官方价；
 *  3. 未配置规则的外接非 DeepSeek 渠道 → 返回 `cost: 0, savedByCache: 0, pricingMode: 'unpriced'`。
 */
export function estimateCallCost(
  usage: { input?: number; cacheRead?: number; cacheWrite?: number; output?: number },
  route: { provider?: unknown; model?: unknown },
  timeMs: unknown,
  customRules?: Readonly<Record<string, ModelPriceRule>>,
): { cost: number; savedByCache: number; pricingMode: PricingMode } {
  const norm = normalizeModelRoute(route?.provider, route?.model)
  const rule = customRules != null
    ? (customRules[norm.modelKey] ?? customRules[`${norm.providerKey}::*`])
    : undefined

  const miss = (usage.input ?? 0) + (usage.cacheWrite ?? 0)
  const hit = usage.cacheRead ?? 0
  const out = usage.output ?? 0

  if (rule != null) {
    if (rule.mode === 'unpriced') {
      return { cost: 0, savedByCache: 0, pricingMode: 'unpriced' }
    }
    if (rule.mode === 'custom') {
      const inP = nonNegFinite(rule.inputPerM)
      const hitP = nonNegFinite(rule.cacheHitPerM)
      const outP = nonNegFinite(rule.outputPerM)
      const cost = (miss * inP + hit * hitP + out * outP) / 1e6
      const savedByCache = hit > 0 ? (hit * Math.max(0, inP - hitP)) / 1e6 : 0
      return { cost, savedByCache, pricingMode: 'custom' }
    }
  }

  if (norm.isOfficialDeepSeek) {
    const tier = priceTierOf(norm.modelId)
    const peak = isPeak(timeMs)
    const cost = costOf(usage, tier, peak)
    const p = PRICES[tier]
    const i = peak ? 1 : 0
    const savedByCache = hit > 0 ? (hit * Math.max(0, p.miss[i] - p.hit[i])) / 1e6 : 0
    return { cost, savedByCache, pricingMode: 'deepseek-official' }
  }

  return { cost: 0, savedByCache: 0, pricingMode: 'unpriced' }
}

const strTrim = (v: unknown): string => (typeof v === 'string' ? v.trim() : '')

/** 一条会话的事件日志 → 用量与金额。只认 assistant/message 的 usage 与 tool/call 的搜索/抓取，并按 `(provider, model)` 记录可选切片。 */
export function foldEvents(events: readonly unknown[], at = 0): UsageEntry {
  const acc = emptyUsage(at)
  const models = new Set<string>()
  const sliceMap = new Map<string, UsageModelSlice>()
  let activeProvider = ''
  let activeModel = ''
  let lastSliceKey = ''
  let pendingSearches = 0
  let pendingFetches = 0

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
    // 按次计费的工具调用：web_search / web_fetch 各算一次（OCR / 语音不在这条流水线里）
    if (e.type === 'tool/call') {
      const name = typeof e.data?.name === 'string' ? e.data.name : ''
      if (name === 'web_search') {
        acc.searches += 1
        const sl = lastSliceKey !== '' ? sliceMap.get(lastSliceKey) : undefined
        if (sl != null) {
          sl.searches = (sl.searches ?? 0) + 1
          sl.toolCost = (sl.toolCost ?? 0) + TOOL_CALL_PRICE.search
        } else {
          pendingSearches += 1
        }
      } else if (name === 'web_fetch') {
        acc.fetches += 1
        const sl = lastSliceKey !== '' ? sliceMap.get(lastSliceKey) : undefined
        if (sl != null) {
          sl.fetches = (sl.fetches ?? 0) + 1
          sl.toolCost = (sl.toolCost ?? 0) + TOOL_CALL_PRICE.fetch
        } else {
          pendingFetches += 1
        }
      }
      continue
    }
    if (e.type !== 'assistant/message') continue
    const u = e.data?.usage
    if (u == null || typeof u !== 'object') continue
    const input = num(u.inputTokens)
    const cacheRead = num(u.cacheReadTokens)
    const cacheWrite = num(u.cacheWriteTokens)
    const out = num(u.outputTokens)
    const total = num(u.totalTokens)
    const stepIn = input + cacheRead + cacheWrite + out === 0 && total > 0 ? total : input
    const stepTotal = stepIn + cacheRead + cacheWrite + out
    acc.in += stepIn
    acc.cacheRead += cacheRead
    acc.cacheWrite += cacheWrite
    acc.out += out

    const srcProvider = strTrim(e.data?.message?.source?.provider)
    const srcModel = strTrim(e.data?.message?.source?.model)
    if (srcProvider !== '') activeProvider = srcProvider
    if (srcModel !== '') activeModel = srcModel
    const effProvider = srcProvider || activeProvider
    const effModel = srcModel || activeModel
    if (effModel !== '') models.add(effModel)

    const est = estimateCallCost(
      { input: stepIn, cacheRead, cacheWrite, output: out },
      { provider: effProvider, model: effModel },
      e.time,
    )
    acc.cost += est.cost

    if (stepTotal > 0) {
      const route = normalizeModelRoute(effProvider, effModel)
      let sl = sliceMap.get(route.modelKey)
      if (sl == null) {
        sl = {
          provider: route.providerKey,
          model: route.modelId,
          in: 0,
          cacheRead: 0,
          cacheWrite: 0,
          out: 0,
          total: 0,
          cost: 0,
          calls: 0,
        }
        sliceMap.set(route.modelKey, sl)
      }
      sl.in += stepIn
      sl.cacheRead += cacheRead
      sl.cacheWrite += cacheWrite
      sl.out += out
      sl.total += stepTotal
      sl.cost += est.cost
      sl.calls += 1
      if (pendingSearches > 0 || pendingFetches > 0) {
        if (pendingSearches > 0) sl.searches = (sl.searches ?? 0) + pendingSearches
        if (pendingFetches > 0) sl.fetches = (sl.fetches ?? 0) + pendingFetches
        sl.toolCost = (sl.toolCost ?? 0) + pendingSearches * TOOL_CALL_PRICE.search + pendingFetches * TOOL_CALL_PRICE.fetch
        pendingSearches = 0
        pendingFetches = 0
      }
      lastSliceKey = route.modelKey
    }
  }
  acc.total = acc.in + acc.cacheRead + acc.cacheWrite + acc.out
  acc.toolCost = acc.searches * TOOL_CALL_PRICE.search + acc.fetches * TOOL_CALL_PRICE.fetch
  acc.models = [...models]
  if (sliceMap.size > 0) {
    acc.byModel = [...sliceMap.values()]
  }
  return acc
}

function sanitizeUsageModelSlices(raw: unknown): UsageModelSlice[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined
  const out: UsageModelSlice[] = []
  for (const item of raw) {
    if (item == null || typeof item !== 'object') continue
    const o = item as Record<string, unknown>
    const provider = strTrim(o.provider)
    const model = strTrim(o.model)
    const inTok = num(o.in)
    const cacheRead = num(o.cacheRead)
    const cacheWrite = num(o.cacheWrite)
    const outTok = num(o.out)
    const total = num(o.total) || (inTok + cacheRead + cacheWrite + outTok)
    const searches = num(o.searches)
    const fetches = num(o.fetches)
    if (total === 0 && searches === 0 && fetches === 0) continue
    const cost = nonNegFinite(o.cost)
    const toolCost = nonNegFinite(o.toolCost) || (searches * TOOL_CALL_PRICE.search + fetches * TOOL_CALL_PRICE.fetch)
    const calls = Math.max(1, num(o.calls))
    const route = normalizeModelRoute(provider, model)
    out.push({
      provider: route.providerKey,
      model: route.modelId,
      in: inTok,
      cacheRead,
      cacheWrite,
      out: outTok,
      total,
      cost,
      ...(searches > 0 ? { searches } : {}),
      ...(fetches > 0 ? { fetches } : {}),
      ...(toolCost > 0 ? { toolCost } : {}),
      calls,
    })
  }
  return out.length > 0 ? out : undefined
}

const isEntry = (x: unknown): x is UsageEntry =>
  typeof x === 'object' && x !== null &&
  typeof (x as UsageEntry).total === 'number' &&
  typeof (x as UsageEntry).in === 'number'

/** 解析缓存文件：坏 JSON / 结构不对 / 太旧 → 空缓存（缓存只是加速，宁可重算）；v3 → v4 原地升级 */
export function parseUsageCache(raw: string): UsageCache {
  const empty = emptyUsageCache()
  let j: unknown
  try { j = JSON.parse(raw) } catch { return empty }
  if (j == null || typeof j !== 'object') return empty
  const o = j as { v?: unknown; sessions?: unknown; tried?: unknown; owner?: unknown; partial?: unknown; anchors?: unknown }
  // v3 的会话值仍然有效（只是没有归属表），照读；v1/v2 缺金额，整份作废
  if (o.v !== 3 && o.v !== 4) return empty
  const sessions: Record<string, UsageEntry> = {}
  if (o.sessions != null && typeof o.sessions === 'object') {
    for (const [k, v] of Object.entries(o.sessions as Record<string, unknown>)) {
      if (!isEntry(v)) continue
      const searches = typeof v.searches === 'number' && Number.isFinite(v.searches) && v.searches > 0 ? Math.round(v.searches) : 0
      const fetches = typeof v.fetches === 'number' && Number.isFinite(v.fetches) && v.fetches > 0 ? Math.round(v.fetches) : 0
      const toolCost = typeof v.toolCost === 'number' && Number.isFinite(v.toolCost) && v.toolCost > 0
        ? v.toolCost
        : searches * TOOL_CALL_PRICE.search + fetches * TOOL_CALL_PRICE.fetch
      const byModel = sanitizeUsageModelSlices((v as { byModel?: unknown }).byModel)
      sessions[k] = {
        in: v.in,
        cacheRead: v.cacheRead,
        cacheWrite: v.cacheWrite,
        out: v.out,
        total: v.total,
        cost: typeof v.cost === 'number' && Number.isFinite(v.cost) && v.cost > 0 ? v.cost : 0,
        searches,
        fetches,
        toolCost,
        models: Array.isArray(v.models) ? v.models.filter((m): m is string => typeof m === 'string') : [],
        ...(byModel != null ? { byModel } : {}),
        at: typeof v.at === 'number' ? v.at : 0,
      }
    }
  }
  const tried: Record<string, number> = {}
  if (o.tried != null && typeof o.tried === 'object') {
    for (const [k, v] of Object.entries(o.tried as Record<string, unknown>)) {
      if (typeof v === 'number' && Number.isFinite(v) && v > 0) tried[k] = Math.min(Math.round(v), 9)
    }
  }
  /**
   * owner 是账本，**不按 sessions 有没有值来筛**：补账那一轮可能先把归属记下来、
   * 会话用量下一轮才读到（预算 24 个/次），筛掉就等于刚补的账又丢了。
   */
  const owner: Record<string, string> = {}
  if (o.owner != null && typeof o.owner === 'object') {
    for (const [sid, unit] of Object.entries(o.owner as Record<string, unknown>)) {
      if (typeof unit !== 'string' || unit.trim() === '') continue
      owner[sid] = unit.trim()
    }
  }
  const partial: Record<string, 1> = {}
  if (o.partial != null && typeof o.partial === 'object') {
    for (const k of Object.keys(o.partial as Record<string, unknown>)) if (sessions[k] != null) partial[k] = 1
  }
  const anchors: Record<string, 1 | string> = {}
  if (o.anchors != null && typeof o.anchors === 'object') {
    for (const [k, v] of Object.entries(o.anchors as Record<string, unknown>)) {
      if (k === '') continue
      if (v === 1 || (typeof v === 'string' && v !== '')) anchors[k] = v
    }
  }
  return { v: 4, sessions, owner, partial, anchors, tried }
}

/** 缓存文件路径：跟板子放一起（`<对话>/.plan-board/usage.json`），随项目走、删项目即清 */
export function usageFileOf(project: string): string {
  return join(project, '.plan-board', 'usage.json')
}
