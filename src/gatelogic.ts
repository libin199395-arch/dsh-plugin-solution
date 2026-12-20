/**
 * 顺序网关（FormGate）、重生成理由、通用依赖变更动作（retain.ts）、确认按钮状态与节点处理方式映射的**纯逻辑**。
 *
 * 为什么单独一个文件：
 *  - `src/client/index.ts` 会被打包成浏览器包，里面**不能**出现 node: 内置模块；
 *    这个文件零 node 依赖，可安全从客户端与服务端共用，并由 `test/gatelogic.mjs` 直接单测。
 */

import { resolveNodeType } from './nodetype.js'

/* ---------------- §⑦ 顺序网关 ---------------- */

/** 被前置挡住的节点（后端 gate.blocked / 409 的 blocked 同一形状） */
export type BlockedUnit = { id: string; title: string; stage: string }

/** GET /unit/form 的 gate：ok=false 时 blocked 至少一条（后端契约如此） */
export type FormGate = { ok: boolean; blocked: BlockedUnit[] }

/** 任意数组 → BlockedUnit[]：缺 id 的丢掉，title 缺失退回 id，stage 缺失留空串（不编） */
/**
 * 「重新生成」的理由前缀（v0.45.8 起）：打回接口 `/unit/reject` 也承担"反悔重做"，
 * 靠理由前缀区分"人判定这版不合格"与"只是要再跑一版"。客户端 `regenBy` 的文案必须以此开头。
 *
 * v0.48.0 加 `人工重新生成`：已确认的节点一键「重新生成」（自动撤回确认）。
 * driver 据此决定新开对话还是续用原对话（重新生成 = 新对话），packet 据此不写「打回重做」段。
 */
export const REGEN_REASON_PREFIXES = ['按节点配置重生成', '依赖发生变化', '人工重新生成'] as const

/** 「重新生成」的统一理由（详情栏一键反悔 / 批处理勾选共用）——前缀必须在 REGEN_REASON_PREFIXES 里 */
export const REGEN_REASON_MANUAL = '人工重新生成：撤回确认，按当前要求重做'

/** 这组理由是不是「重新生成」（不是人打回）。空理由按打回处理（更保守）。 */
export function isRegenReasons(reasons: readonly unknown[] | null | undefined): boolean {
  const list = (reasons ?? []).map((x) => String(x ?? '').trim()).filter((x) => x !== '')
  if (list.length === 0) return false
  return list.every((r) => REGEN_REASON_PREFIXES.some((p) => r.startsWith(p)))
}

export function parseBlocked(v: unknown): BlockedUnit[] {
  if (!Array.isArray(v)) return []
  const out: BlockedUnit[] = []
  for (const it of v) {
    if (it == null || typeof it !== 'object') continue
    const o = it as { id?: unknown; title?: unknown; stage?: unknown }
    const id = typeof o.id === 'string' ? o.id : ''
    if (id === '') continue
    out.push({
      id,
      title: typeof o.title === 'string' && o.title !== '' ? o.title : id,
      stage: typeof o.stage === 'string' ? o.stage : '',
    })
  }
  return out
}

/**
 * 特性探测：`gate` 不是对象、或 `ok` 不是布尔 → 返回 null（= 后端未就绪）。
 * 调用方必须把 null 当 `{ok:true}` 继续，但要在控制台 warn。
 */
export function parseGate(v: unknown): FormGate | null {
  if (v == null || typeof v !== 'object') return null
  const o = v as { ok?: unknown; blocked?: unknown }
  if (typeof o.ok !== 'boolean') return null
  return { ok: o.ok, blocked: parseBlocked(o.blocked) }
}

/** 顶部黄条正文：一条说清"为什么被挡、已填内容会不会丢" */
export function gateBarText(blocked: BlockedUnit[]): string {
  const b = blocked[0]
  if (b == null) {
    return '前置节点还没完成。顺序反了会让口径不一致；你已填的内容会保留，但建议先完成前置再提交。'
  }
  const stage = b.stage === '' ? '待生成' : b.stage
  return b.title + '（' + b.id + '）还没完成（当前：' + stage + '）。'
    + '顺序反了会让口径不一致；你已填的内容会保留，但建议先完成 ' + b.id + ' 再提交。'
}

/** blocked → 「q10《建设内容整理》（当前：待生成）」一行（黄条的明细行） */
export function blockedLine(blocked: BlockedUnit[]): string {
  return blocked.map((b) => b.id + '《' + b.title + '》' + (b.stage === '' ? '' : '（当前：' + b.stage + '）')).join('、')
}

/**
 * 409 回填：服务端回给的值覆盖同名键；本地有、服务端没回的键**保留**。
 * 这条是硬要求（"绝不丢已填内容"）：宁可显示一份旧值，也不许把人刚敲的字段清空。
 */
export function mergeValues(cur: Record<string, string> | null, incoming: unknown): Record<string, string> {
  const base: Record<string, string> = { ...(cur ?? {}) }
  if (incoming == null || typeof incoming !== 'object') return base
  for (const [k, v] of Object.entries(incoming as Record<string, unknown>)) {
    if (typeof v === 'string') base[k] = v
    else if (typeof v === 'number' && Number.isFinite(v)) base[k] = String(v)
  }
  return base
}

/* ---------------- 通用依赖变化动作（retain.ts） ---------------- */

/**
 * 依赖变化的处置口径（v0.33.3，唯一一处）。
 *
 * `affectedUnits` 会给出三种档，但"要不要在面板上显示、要不要给重新生成"并不一样：
 *  - `content`：上游内容真的变了 → 显示 + 建议按需重生成（不挡合稿）；
 *  - `missing`：上游节点没了/取消了 → 显示（不挡合稿），重生成救不了，建议修依赖；
 *  - `unregistered`：生成时上游还没登记版本。**现在有版本了**才值得重生成；
 *    现在仍然没有版本（current == null）＝什么都没变，别在面板上挂「依赖发生变化」，
 *    否则每个"生成早于上游登记"的节都会永久挂着一个红标签和一个永远没用的「重新生成」。
 */
export type AffectedKindLike = 'content' | 'missing' | 'unregistered'
export interface AffectedLike {
  kind: AffectedKindLike
  current?: { n: number; sha1: string } | null
}
export interface DepsAction {
  /** 面板要不要显示「依赖发生变化」 */
  changed: boolean
  /** 面板要不要给「重新生成」（按新上游重跑） */
  regen: boolean
  /** 上游有实质内容变化或已缺失（content / missing；保留字段兼容，代表"建议按需重生成/修依赖"，不再作为合稿硬阻断） */
  blocking: boolean
  /** 该修依赖而不是重生成（上游节点没了/取消） */
  fixDeps: boolean
}
export function depsActionOf(affected: ReadonlyArray<AffectedLike>): DepsAction {
  const list = Array.isArray(affected) ? affected : []
  const blocking = list.some((a) => a.kind === 'content' || a.kind === 'missing')
  const regen = list.some((a) => a.kind === 'content' || (a.kind === 'unregistered' && a.current != null))
  const fixDeps = list.some((a) => a.kind === 'missing')
  return { changed: blocking || regen, regen, blocking, fixDeps }
}

/* ---------------- 「确认」动作 ---------------- */

/** 服务端 status → 中文：只用于「为什么现在不能确认」的 title（别处不要复用，展示态仍以 units[].stage 为准） */
const CONFIRM_STATUS_TEXT: Record<string, string> = {
  planned: '待生成', ready: '待开工', doing: '生成中', blocked: '阻塞', canceled: '已取消',
}

/** 「确认」按钮的状态描述：可点 / 已确认灰字 / 置灰（title 写原因） */
export type ConfirmAction = {
  kind: 'show' | 'signed' | 'disabled'
  /** 按钮文案：可点与置灰都是「确认」，已确认是「已确认」 */
  label: string
  /** 悬浮说明：为什么不能点 / 点了会发生什么 / 已经确认过了 */
  hint: string
  /** 保留兼容字段，统一为 false（所有节点一律走标准 POST /unit/sign） */
  freeze: boolean
}

/**
 * 详情栏「确认」动作：
 *  - `confirmed === true` → 灰字「已确认」：不再给可点按钮（合稿前置已满足）；
 *  - `doing` / `canceled` → 置灰，title 写原因（生成中/已取消不可确认）；
 *  - 其余（`planned` / `blocked` / `done` 等）均可直接点击确认，统一走标准 `POST /unit/sign`（`freeze: false`）。
 */
export function confirmActionOf(n: {
  id?: string; card?: string; title?: string; output?: string; freezeBaseline?: boolean
  status?: string; confirmed?: boolean
}): ConfirmAction {
  const status = n.status ?? ''
  const hasOut = (n.output ?? '').trim() !== ''
  if (n.confirmed === true) {
    return {
      kind: 'signed',
      label: '已确认',
      hint: '这个节点已确认（合稿前置已满足），不用再确认一次',
      freeze: false,
    }
  }
  if (status === 'doing' || status === 'canceled') {
    const now = CONFIRM_STATUS_TEXT[status] ?? status
    const reason = status === 'doing' ? '正在生成中，等跑完再确认' : '已取消，不能确认'
    return { kind: 'disabled', label: '确认', hint: reason + '（当前：' + now + '）', freeze: false }
  }
  if (status === 'done' && hasOut) {
    return {
      kind: 'show',
      label: '确认',
      hint: '确认这一节已完成：写 confirmed（合稿的前置条件）',
      freeze: false,
    }
  }
  return {
    kind: 'show',
    label: '确认',
    hint: '确认该节点（无需先生成，确认后即可参与合稿）',
    freeze: false,
  }
}

/* ---------------- 作用层：处理方式（handler，C3 · 2026-11-12） ---------------- */

/**
 * 节点「作用」到底是什么活（`决策-节点配置三层.md` §1 的唯一口径）。
 * 判定只看节点自身字段，不看卡正文 —— 前端徽标行、节点配置页、报告口径都吃这一份。
 */
export type NodeHandler = 'script' | 'generate' | 'form' | 'dependency' | 'manual'

/** handler → 一句话文案（同一口径只写一次；`manual` 明写"临时"，它是待整改的兜底） */
export const HANDLER_TEXT: Record<NodeHandler, string> = {
  script: '脚本直出',
  generate: '生成',
  form: '表单填写',
  dependency: '文件关联',
  manual: '待人处理（临时，待整改）',
}

/**
 * 处理方式适配器：类型判定唯一口径在 `nodetype.resolveNodeType`，这里只做五值映射
 * （`form` → form、`script` → script、`text`/`figure` → generate、其余含 `undefined` → manual）。
 * 判定顺序、表单优先、空 mode 归未定义都跟着 nodetype 走，这里**不再重复**。
 */
export function handlerOf(n: { mode?: string; cmd?: string; form?: unknown; figure?: boolean }): NodeHandler {
  const type = resolveNodeType({ type: 'task', ...n })
  if (type === 'form') return 'form'
  if (type === 'script') return 'script'
  if (type === 'text' || type === 'figure') return 'generate'
  return 'manual'
}
