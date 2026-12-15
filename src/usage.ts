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
  /** 按官方价折算的 token 金额（元）；未知模型按 flash 计 */
  cost: number
  /** 联网搜索调用次数（tool/call: web_search） */
  searches: number
  /** 网页抓取调用次数（tool/call: web_fetch） */
  fetches: number
  /** 按次计费的工具费（元）：搜索/抓取各 5 元 / 1,000 次 */
  toolCost: number
  /** 逐次调用里出现过的模型（去重；空 = 老日志没记模型） */
  models: string[]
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

/** 一条会话的事件日志 → 用量与金额。只认 assistant/message 的 usage 与 tool/call 的搜索/抓取。 */
export function foldEvents(events: readonly unknown[], at = 0): UsageEntry {
  const acc = emptyUsage(at)
  const models = new Set<string>()
  for (const raw of events) {
    if (raw == null || typeof raw !== 'object') continue
    const e = raw as {
      type?: unknown
      time?: unknown
      data?: { usage?: Record<string, unknown>; name?: unknown; message?: { source?: { model?: unknown } } }
    }
    // 按次计费的工具调用：web_search / web_fetch 各算一次（OCR / 语音不在这条流水线里）
    if (e.type === 'tool/call') {
      const name = typeof e.data?.name === 'string' ? e.data.name : ''
      if (name === 'web_search') acc.searches += 1
      else if (name === 'web_fetch') acc.fetches += 1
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
    acc.in += input
    acc.cacheRead += cacheRead
    acc.cacheWrite += cacheWrite
    acc.out += out
    // 极少数 provider 只给 totalTokens：四个分项都为 0 时把它记到输入，别让合计丢掉
    if (input + cacheRead + cacheWrite + out === 0 && total > 0) acc.in += total
    const model = typeof e.data?.message?.source?.model === 'string' ? e.data.message.source.model : ''
    if (model !== '') models.add(model)
    acc.cost += costOf({ input, cacheRead, cacheWrite, output: out }, priceTierOf(model), isPeak(e.time))
  }
  acc.total = acc.in + acc.cacheRead + acc.cacheWrite + acc.out
  acc.toolCost = acc.searches * TOOL_CALL_PRICE.search + acc.fetches * TOOL_CALL_PRICE.fetch
  acc.models = [...models]
  return acc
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
