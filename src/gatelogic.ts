/**
 * 建设内容闸门（§⑦ 顺序网关）/ 口径旧（§⑥ 失效传播）的**纯逻辑**（v0.13.x 前端 C-4）。
 *
 * 为什么单独一个文件：
 *  - `src/client/index.ts` 会被 tsdown 打成一个浏览器包，里面**不能**出现 node: 内置模块；
 *    这个文件零依赖，所以可以安全地从客户端 import（`../gatelogic.js`）；
 *  - 客户端逻辑没法在 node 里直接跑（React + 浏览器），但"gate 怎么判、409 的 values 怎么回填、
 *    freeze 的 changed 怎么翻成人话"是纯函数 —— 放这里就能被 `test/gatelogic.mjs` 直接测。
 *
 * 对外只做三件事：
 *  1. 特性探测：老后端的 GET/POST 响应里没有 `gate` / `baseline` 字段时，返回 null，调用方按"放行"处理
 *     但**必须**在控制台留一条 warn（不静默 —— 否则"闸门没生效"会被当成"闸门放行了"）；
 *  2. 回填：提交被 409 挡回来时，服务端回给的值合并进本地表单，**本地多出来的键一个不删**；
 *  3. 文案：blocked / changed.kind 翻成中文（口径统一在这里，组件里不各写一套）。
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

/* ---------------- §⑥ 失效传播（冻结 / 口径旧） ---------------- */

/** 冻结返回的变更单：kind + 四类受影响 id（后端只填 kind 对应的那一类，其余为空数组） */
export type FreezeChanged = {
  kind: string
  value: string[]
  structure: string[]
  label: string[]
  nature: string[]
}

/** POST /unit/freeze 的成功体（后端没给的字段一律留空，不编） */
export type FreezeResult = {
  version: number
  sha: string
  /** sha 前 8 位（toast 里只露这么长） */
  sha8: string
  /** 清单条目数（baseline.items） */
  items: number
  changed: FreezeChanged
  /**
   * 冻结时**已自动退回待生成**的 id（`stale.planned`，structure 时是 27 那一档）；
   * 也兼容后端直接把这两个数组放在顶层的写法。
   */
  retreated: string[]
  /** 仍标 `reconfirm='content'`、要人点「重生成受影响项」才退的 id（`stale.reconfirm`，47 那一档） */
  reconfirm: string[]
}

/** 任意值 → string[]：接受 'id' 或 {id:'…'} 两种元素（后端口径未定时都能吃） */
export function idList(v: unknown): string[] {
  if (!Array.isArray(v)) return []
  const out: string[] = []
  for (const it of v) {
    const id = typeof it === 'string'
      ? it
      : (it != null && typeof it === 'object' ? (it as { id?: unknown }).id : '')
    if (typeof id === 'string' && id !== '') out.push(id)
  }
  return out
}

/** 解析冻结成功体；没有 `baseline` 对象 → null（调用方按"后端没给版本"处理） */
export function parseFreeze(j: unknown): FreezeResult | null {
  if (j == null || typeof j !== 'object') return null
  const o = j as { baseline?: unknown; changed?: unknown; retreated?: unknown; reconfirm?: unknown; stale?: unknown }
  if (o.baseline == null || typeof o.baseline !== 'object') return null
  const b = o.baseline as { version?: unknown; sha?: unknown; items?: unknown }
  const raw = (o.changed != null && typeof o.changed === 'object' ? o.changed : {}) as Record<string, unknown>
  const changed: FreezeChanged = {
    kind: typeof raw.kind === 'string' ? raw.kind : '',
    value: idList(raw.value),
    structure: idList(raw.structure),
    label: idList(raw.label),
    nature: idList(raw.nature),
  }
  // 分档 id：后端放在 `stale.planned` / `stale.reconfirm`（v0.13.0 的实际形状）；
  // 顶层同名数组是兼容写法（早期草稿/别家实现），两者都认。
  const st = (o.stale != null && typeof o.stale === 'object' ? o.stale : {}) as { planned?: unknown; reconfirm?: unknown }
  const retreated = idList(st.planned).length > 0 ? idList(st.planned) : idList(o.retreated)
  const reconfirm = idList(st.reconfirm).length > 0 ? idList(st.reconfirm) : idList(o.reconfirm)
  const sha = typeof b.sha === 'string' ? b.sha : ''
  return {
    version: typeof b.version === 'number' ? b.version : 0,
    sha,
    sha8: sha.slice(0, 8),
    items: typeof b.items === 'number' ? b.items : 0,
    changed,
    retreated,
    reconfirm,
  }
}

/** kind 兜底：后端没给 kind 时按"哪个列表非空"推（与 §⑥ 变更单同序） */
export function freezeKind(c: FreezeChanged): 'structure' | 'value' | 'label' | 'nature' | 'none' {
  if (c.kind === 'structure' || c.kind === 'value' || c.kind === 'label' || c.kind === 'nature' || c.kind === 'none') {
    return c.kind
  }
  if (c.structure.length > 0) return 'structure'
  if (c.value.length > 0) return 'value'
  if (c.label.length > 0) return 'label'
  if (c.nature.length > 0) return 'nature'
  return 'none'
}

/**
 * 冻结成功后的下一步提示（一句中文，直接进 toast / 面板）。
 * `counts` 只在"确实能分出已退回 / 待确认"时才传：能分就报两个数（27/47 那种），
 * 分不出来就只报总数 —— 不许把所有受影响节点都说成"已退回"（那是说谎）。
 */
export function freezeHint(res: FreezeResult, counts?: { retreated?: number; reconfirm?: number }): string {
  const kind = freezeKind(res.changed)
  const n = (a: string[]): number => a.length
  switch (kind) {
    case 'value':
      return '已自动重生成 ' + String(n(res.changed.value)) + ' 个数量相关节点'
    case 'structure': {
      // ⚠️ changed.structure 里是**清单行键**（`编号|名称|二级模块`；旧 13 列即 `项号|建设内容项|二级模块`），不是节点 id；
      // 真正的受影响节点是 stale.planned / stale.reconfirm（节点 id）。所以总数优先用分档的和。
      const r1 = counts?.retreated ?? (res.retreated.length > 0 ? res.retreated.length : undefined)
      const r2 = counts?.reconfirm ?? (res.reconfirm.length > 0 ? res.reconfirm.length : undefined)
      const total = (r1 ?? 0) + (r2 ?? 0)
      if (total > 0) {
        const parts: string[] = []
        if ((r1 ?? 0) > 0) parts.push(String(r1) + ' 个已退回待生成')
        if ((r2 ?? 0) > 0) parts.push(String(r2) + ' 个待你确认')
        // 有"待确认"那档才让人点「重生成受影响项」；全已退回时该按钮不会出现，就让去按「开工」
        const tail = (r2 ?? 0) > 0 ? '；点「重生成受影响项」开始' : '；用顶部「开工」按批派工'
        return total + ' 个节点受影响，其中 ' + parts.join('、') + tail
      }
      // 没算出受影响节点（例如卡片目录缺失时 ring 为空）：只说清"清单变了几行"，不编节点数
      const rows = n(res.changed.structure)
      return rows > 0
        ? '清单有 ' + rows + ' 行结构性变化，没算出受影响节点（检查卡片目录后可再冻结一次）'
        : '内容未变，不升版'
    }
    case 'label':
      return n(res.changed.label) + ' 个引用改名条目的节点按引用退回待生成'
    case 'nature':
      return n(res.changed.nature) + ' 个图/表节点受影响（建设性质变了，需重画）'
    default:
      return '内容未变，不升版'
  }
}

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

/**
 * 受影响节点分档（「重生成受影响项」要用的）：
 *  - retreated：已经退到 planned/ready（冻结时后端退过的，跳过）；
 *  - todo：仍是 done/doing/blocked 的普通节点 —— 可以用现有批量接口退回待生成；
 *  - skip：人工节点 / 表单节点 / 已取消（退回语义不对，必须逐项点）；
 *  - missing：板子里已经找不到的 id。
 */
export function splitAffected(
  ids: string[],
  units: Array<{ id: string; status?: string; waitsHuman?: boolean; form?: unknown }>,
): { retreated: string[]; todo: string[]; skip: string[]; missing: string[] } {
  const byId = new Map(units.map((u) => [u.id, u]))
  const out = { retreated: [] as string[], todo: [] as string[], skip: [] as string[], missing: [] as string[] }
  for (const id of ids) {
    const u = byId.get(id)
    if (u == null) { out.missing.push(id); continue }
    if (u.status === 'planned' || u.status === 'ready') { out.retreated.push(id); continue }
    if (u.waitsHuman === true || u.form != null || u.status === 'canceled') { out.skip.push(id); continue }
    out.todo.push(id)
  }
  return out
}

/** Work 里记的"上一轮冻结结论"：面板按钮 / 顶部提示条 / 重生成清单都吃这一份 */
export type FreezeSummary = {
  version: number
  sha8: string
  /** 一句话结论（下一步做什么） */
  hint: string
  /** changed.structure 的全部受影响 id（清单按它列，按钮上的数字也是它） */
  ids: string[]
  /** 还能批量退回的（已退回/人工/表单/已取消都剔掉） */
  todo: string[]
  retreated: number
  skip: number
  /** 需逐项点的 id（人工/表单/已取消）—— 弹层里点一行就跳到那个节点 */
  skipIds: string[]
  /** 清单条目数（后端给了就有） */
  items: number
}

/** 口径旧的悬浮说明：「它消费的是建设内容清单 v2，当前基线 v3」 */
export function staleTip(consumed: { version?: number } | null | undefined, current: number): string {
  const v = consumed != null && typeof consumed.version === 'number' && consumed.version > 0 ? consumed.version : 0
  const from = v > 0 ? 'v' + String(v) : '更早的版本'
  const to = current > 0 ? 'v' + String(current) : '新版本'
  return '它消费的是建设内容清单 ' + from + '，当前基线 ' + to
}

/**
 * 当前基线版本：优先 `/state` 的 stats.baselineVersion（后端可选给），
 * 否则取所有节点 baseline.version 的最大值（冻结后 q10 自己的 baseline 就是当前版）。
 * 拿不到就返回 0（tooltip 退回"新版本"，不编一个数）。
 */
export function currentBaselineVersion(
  units: Array<{ baseline?: { version?: number } | null }>,
  stats?: { baselineVersion?: number } | null,
): number {
  const s = stats?.baselineVersion
  if (typeof s === 'number' && s > 0) return s
  let max = 0
  for (const u of units) {
    const v = u.baseline?.version
    if (typeof v === 'number' && v > max) max = v
  }
  return max
}

/**
 * 「冻结清单」按钮落在哪个节点：预设里是 q10（card=建设内容整理 / output 指向清单），
 * 但存量板子的 q10 还可能是旧 title/card —— 五个特征任一命中即可，不硬编码 id。
 */
export function isFreezeUnit(n: { id?: string; card?: string; title?: string; output?: string; freezeBaseline?: boolean }): boolean {
  return n.freezeBaseline === true
    || (n.id ?? '') === 'q10'
    || (n.card ?? '') === '建设内容整理'
    || (n.card ?? '') === '建设内容清单'
    || /建设内容整理/.test(n.title ?? '')
    || /建设内容清单/.test(n.output ?? '')
}

/* ---------------- 「确认」次要动作（v0.16.3：与「冻结清单」合并成一个动作） ---------------- */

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
  /** 清单节点（q10）：点「确认」= 冻结基线（POST /unit/freeze），不是 /unit/sign */
  freeze: boolean
}

/**
 * 详情栏「确认」次要动作（与「冻结清单」合并成一个动作）：
 *  - `confirmed === true` → 灰字「已确认」：不再给可点按钮（合稿前置已满足）；
 *  - `doing` / `canceled` → 置灰，title 写原因（生成中/已取消不可确认）；
 *  - 其余（`planned` / `blocked` / `done` 等）均可直接点击确认：
 *    - 清单冻结节点仅当 `status === 'done'` 且已有 `output` 时走 `freeze: true`（`/unit/freeze`）；
 *    - 若 `planned` / `blocked` 或无产物，设 `freeze: false` 走普通 `/unit/sign`，不阻断导入/自建项目合稿。
 */
export function confirmActionOf(n: {
  id?: string; card?: string; title?: string; output?: string; freezeBaseline?: boolean
  status?: string; confirmed?: boolean
}): ConfirmAction {
  const isFreeze = isFreezeUnit(n)
  const status = n.status ?? ''
  const hasOut = (n.output ?? '').trim() !== ''
  const canFreeze = isFreeze && status === 'done' && hasOut
  if (n.confirmed === true) {
    return {
      kind: 'signed',
      label: '已确认',
      hint: isFreeze
        ? '这份清单已确认并冻结成基线；改完清单再点「确认」会升一版'
        : '这个节点已确认（合稿前置已满足），不用再确认一次',
      freeze: isFreeze,
    }
  }
  if (status === 'doing' || status === 'canceled') {
    const now = CONFIRM_STATUS_TEXT[status] ?? status
    const reason = status === 'doing' ? '正在生成中，等跑完再确认' : '已取消，不能确认'
    return { kind: 'disabled', label: '确认', hint: reason + '（当前：' + now + '）', freeze: false }
  }
  if (canFreeze) {
    return {
      kind: 'show',
      label: '确认',
      hint: '确认这份《建设内容清单》：校验 → 算 sha → 冻结成基线并记变更单（内容没变不升版）；冻结不通过会显示原因',
      freeze: true,
    }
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
