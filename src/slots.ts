/**
 * 两池调度 + LLM 初审：纯逻辑（REQ §10-P5）。
 *
 * 生成池（写手，会改文件）与审稿池（只读复核）各有并发上限，互不阻塞：
 *  - 派写手只看写池还剩几个槽，与审稿池在跑多少无关；
 *  - 起审稿只看审稿池还剩几个槽，与写池在跑多少无关；
 *  - 初审只给意见不拦：意见写进单元的 review 字段，不改 status。
 *
 * 约定（别改）：
 *  1. 无 I/O、无随机、无模块级可变状态，落盘由调用的地方决定；
 *  2. 入参一概不改（ready 只读，回执只读），出参都是新数组/新对象；
 *  3. 槽位数只认「几个」：负数、小数、NaN 一律按 0 或向下取整处理，不把异常抛给调度层。
 */

import { notesSection, type RenderNote } from './render.js'

export interface PoolSlots {
  write: number
  review: number
  /**
   * 宿主子代理名额（Settings → 插件 → Subagent → 子智能体并行数量上限，即 `subagent.maxActiveSubagents`）。
   *
   * 这是**宿主**的硬上限，不是本插件的策略额度：DSH 按整棵子代理树共用一个名额池，
   * 根不计，满了以后 `startActivation` 直接抛 `ACTIVATION_LIMIT_REACHED`（不排队）。
   * 本插件派出的写手和审稿子代理都挂在同一个锚点下，所以两者加起来不能超过它。
   * 缺省按宿主出厂值 8（`HOST_DEFAULT`）；调大时要和宿主设置一起改。
   */
  host?: number
}

/**
 * 宿主 `subagent.maxActiveSubagents` 的出厂默认值。
 * 与 DSH 0.2.x 的默认一致：插件没显式配 `host` 时按它算余额，宁可少派也不撞上限。
 */
export const HOST_DEFAULT = 8

/** 非负整数化：调用方偶尔会传来小数/负数，槽位只能是整数。 */
function slotCount(n: number): number {
  if (!Number.isFinite(n)) return 0
  return Math.max(0, Math.floor(n))
}

/** 宿主名额：非有限值/非正数一律回落出厂默认（别把 0 当成"不限"或"全禁"）。 */
export function hostLimitOf(slots?: PoolSlots | null): number {
  const n = slots?.host
  return typeof n === 'number' && Number.isFinite(n) && n > 0 ? slotCount(n) : HOST_DEFAULT
}

/**
 * 宿主名额还剩几个：`host - (写手 + 审稿)`。
 *
 * 写手与审稿子代理**共用**宿主这一个池（同锚点、同一棵树），所以两边都要算进去；
 * 等人确认的子代理同样是 live Activation，也会占名额 —— 一旦 R2 上线，`reviewing` 的
 * 口径要一并加上 waiting 数（见 docs/运行中确认-设计.md §④d-3）。
 */
export function hostFree(input: { slots?: PoolSlots | null; writing: number; reviewing: number }): number {
  const used = slotCount(input.writing) + slotCount(input.reviewing)
  return Math.max(0, hostLimitOf(input.slots) - used)
}

/**
 * 本波最多还能起几个写手：`min(写池剩余, 宿主剩余)`。
 *
 * 写池剩余 = `slots.write - 已在跑的写手`；宿主剩余 = `host - 写手 - 审稿`。
 * V1.0 起不再有 `maxPerWave`（"每波额度"与 `slots.write` 重复）。
 */
export function waveCapacity(input: {
  slots: PoolSlots
  writing: number
  reviewing: number
}): number {
  const writeFree = slotCount(input.slots.write) - slotCount(input.writing)
  const free = hostFree({ slots: input.slots, writing: input.writing, reviewing: input.reviewing })
  return Math.max(0, Math.min(writeFree, free))
}

/**
 * 审稿池还能起几个。
 *
 * 只由审稿池自己决定：max(0, slots.review - reviewing)，与写池在跑多少无关（两池互不阻塞）。
 * 没给审稿配槽（<=0）就是这一轮不初审，而不是「不限」。
 */
export function reviewCapacity(input: { reviewing: number; slots: PoolSlots }): number {
  const total = slotCount(input.slots.review)
  if (total <= 0) return 0
  return Math.max(0, total - slotCount(input.reviewing))
}

export interface ReviewItem {
  where?: string
  issue: string
  fix?: string
}

/**
 * 初审派工包：只读复核，不允许改文件。
 *
 * 为什么把「只读」说死：审稿子代理和写手用的是同一套工具，写权限在指令层面收不回来，
 * 一旦它顺手把产物改了，初审就从「给意见」变成「偷偷改稿」，意见对不上产物、也查不出谁改的。
 * 所以第一句就锁边界：只输出意见，不创建、不覆盖、不删除任何文件。
 *
 * 2026-11-23：不再带节卡正文（`cardText` 已删）。初审只按「验收标准 + 人交代」复核，
 * 与写手拿到的六类提示词同一套口径；旧卡里的「输出结构」不再影响判读。
 */
export function buildReviewPacket(input: {
  dialogName: string
  unitId: string
  unitTitle: string
  outputAbs: string
  acceptance: string[]
  /** 该节点全部交代（按时间从早到晚）：初审也要看人交代过什么，与派工同一段格式 */
  notes?: readonly RenderNote[]
}): string {
  const lines: string[] = [
    '你是只读复核员：不许修改任何文件（不创建、不覆盖、不删除），只输出意见。',
    '',
    '【对话】' + input.dialogName,
    '【本节】' + input.unitId + ' ' + input.unitTitle,
    '【产物】' + input.outputAbs + '（先读它，再复核）',
    '',
    '【验收标准】',
  ]
  for (const a of input.acceptance) lines.push('- ' + a)
  lines.push('')
  const notes = notesSection(input.notes ?? []).trim()
  if (notes !== '') lines.push(notes, '')
  lines.push(
    '【输出要求】',
    '调用 structured_output 给出 { "items": [{ "where": "第几段/哪一条", "issue": "具体问题", "fix": "怎么改" }] }：',
    '- 没有问题就给空数组 []；',
    '- 不要客套话，不要复述原文。',
  )
  return lines.join('\n')
}

/** 一条意见最多留多少字；超了截断加省略号，免得一条废话把面板撑爆。 */
const MAX_ISSUE = 300

/** 一次初审最多收多少条意见。 */
const MAX_ITEMS = 20

/**
 * 解析子代理的结构化回执；容错到「怎么歪都返回数组」。
 *
 *  - 不是对象 / 没有 items / items 不是数组 → []（初审不因回执畸形而卡住流程）；
 *  - issue 必须是非空字符串，缺了就丢整条（没有问题的意见是噪音）；
 *  - where / fix 可选：不是字符串就丢字段，是字符串但空白也当没写；
 *  - issue 超过 300 字截断加 `…`；issue 相同只留第一条；最多 20 条。
 */
export function parseReviewOutput(structured: unknown): ReviewItem[] {
  if (typeof structured !== 'object' || structured === null) return []
  const items = (structured as { items?: unknown }).items
  if (!Array.isArray(items)) return []
  const out: ReviewItem[] = []
  const seen = new Set<string>()
  for (const raw of items) {
    if (out.length >= MAX_ITEMS) break
    if (typeof raw !== 'object' || raw === null) continue
    const rec = raw as Record<string, unknown>
    if (typeof rec.issue !== 'string') continue
    const issue = rec.issue.trim()
    if (issue === '') continue
    const text = issue.length > MAX_ISSUE ? issue.slice(0, MAX_ISSUE) + '…' : issue
    if (seen.has(text)) continue
    seen.add(text)
    const item: ReviewItem = { issue: text }
    if (typeof rec.where === 'string' && rec.where.trim() !== '') item.where = rec.where.trim()
    if (typeof rec.fix === 'string' && rec.fix.trim() !== '') item.fix = rec.fix.trim()
    out.push(item)
  }
  return out
}
