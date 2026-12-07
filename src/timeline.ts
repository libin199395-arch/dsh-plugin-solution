/**
 * 运行日志：把"事件流水 + 板子状态"整理成两种给人看的视图。
 *
 *  - 按单元（units）：每个节点一条，最近一次派工的起止/耗时/结果/原因 + 历史尝试；
 *  - 按时间（events）：一次派工合成一条（claim+settle 配对），保存类事件默认隐藏。
 *
 * 纯函数：输入事件数组与板子节点，输出可序列化结构；不读盘、不碰时间以外的东西。
 * 术语映射也在这里做（settle→判定通过/未过，claim→派工），前端只负责渲染。
 */

import { isRegenReasons } from './gatelogic.js'

export type Outcome = 'done' | 'rework' | 'blocked' | 'aborted' | 'timeout'

export interface Attempt {
  /** 派工开始（claim 的 ts） */
  start?: string
  /** 结算时间（settle 的 ts） */
  end?: string
  /** 毫秒；只有 start 与 end 都有才算得出 */
  ms?: number
  outcome: Outcome
  reasons: string[]
  runId?: string
}

export interface ReviewItemView { where?: string; issue: string; fix?: string }

export interface UnitLog {
  id: string
  title: string
  status: string
  stage: string
  mode: string | null
  confirmed: boolean
  attempts: number
  last: Attempt | null
  history: Attempt[]
  review: { at?: string; items: ReviewItemView[] } | null
  humanAt: string | null
  /** 运行态（2026-11-17 从节点配置的「技术信息」挪到运行日志）：谁占着 / 派工的子代理会话 */
  owner: string | null
  childId: string | null
}

export type EventKindLog =
  | 'dispatch' | 'sign' | 'reject' | 'abort' | 'review' | 'assemble'
  | 'edit' | 'add' | 'remove' | 'bind' | 'create' | 'noise'

export interface EventLog {
  at: string
  kind: EventKindLog
  label: string
  id?: string
  title?: string
  ms?: number
  outcome?: Outcome
  reasons?: string[]
  runId?: string
}

export interface Summary {
  runs: number
  done: number
  rework: number
  blocked: number
  aborted: number
  timeout: number
  successRate: number
}

/** 事件里可能出现的最小形状（events.jsonl 一行一条） */
export interface RawEvent {
  ts?: string
  kind?: string
  id?: string
  ids?: unknown
  ok?: boolean
  reasons?: unknown
  runId?: string
  count?: number
  mode?: string
  version?: number
  units?: unknown
  [k: string]: unknown
}

export interface NodeLike {
  id: string
  type?: string
  title: string
  status: string
  mode?: string | null
  confirmed?: boolean
  attempts?: number
  review?: unknown
  deps?: string[]
  owner?: string | null
  childId?: string | null
}

const strList = (v: unknown): string[] =>
  Array.isArray(v) ? v.map((x) => String(x)).filter((x) => x !== '') : []

/** 从 reasons 猜结局：中止 / 超时 / 其余算返工 */
export function outcomeOf(ok: boolean, reasons: string[]): Outcome {
  if (ok) return 'done'
  const joined = reasons.join(' ')
  if (joined.includes('已中止')) return 'aborted'
  if (/TIMEOUT/i.test(joined)) return 'timeout'
  return 'rework'
}

const OUTCOME_LABEL: Record<Outcome, string> = {
  done: '判定通过',
  rework: '判定未过',
  blocked: '阻塞',
  aborted: '已中止',
  timeout: '超时',
}

export const outcomeLabel = (o: Outcome | undefined): string => (o == null ? '' : OUTCOME_LABEL[o])

/**
 * 按 (runId, id) 把 claim / settle 配对成一条派工记录。
 * 只有 settle 没有 claim（事件被截断、老数据）也算一条，start 缺失。
 */
export function pairDispatches(events: RawEvent[]): Map<string, { id: string; runId: string; start?: string; end?: string; outcome: Outcome; reasons: string[] }> {
  const byKey = new Map<string, { id: string; runId: string; start?: string; end?: string; outcome: Outcome; reasons: string[] }>()
  const opens = new Map<string, string>()
  for (const e of events) {
    const id = typeof e.id === 'string' ? e.id : ''
    const runId = typeof e.runId === 'string' ? e.runId : ''
    if (id === '') continue
    const key = runId + ':' + id
    if (e.kind === 'claim') {
      opens.set(key, String(e.ts ?? ''))
      const cur = byKey.get(key) ?? { id, runId, outcome: 'rework' as Outcome, reasons: [] }
      cur.start = String(e.ts ?? '')
      byKey.set(key, cur)
      continue
    }
    if (e.kind !== 'settle') continue
    const reasons = strList(e.reasons)
    const cur = byKey.get(key) ?? { id, runId, outcome: 'rework' as Outcome, reasons: [] }
    if (cur.start == null && opens.has(key)) cur.start = opens.get(key)
    cur.end = String(e.ts ?? '')
    cur.outcome = outcomeOf(e.ok === true, reasons)
    cur.reasons = reasons
    byKey.set(key, cur)
  }
  return byKey
}

function msBetween(a?: string, b?: string): number | undefined {
  if (a == null || b == null || a === '' || b === '') return undefined
  const t1 = Date.parse(a)
  const t2 = Date.parse(b)
  if (!Number.isFinite(t1) || !Number.isFinite(t2) || t2 < t1) return undefined
  return t2 - t1
}

/**
 * 派工次数口径（给日志用）：`node.attempts` 是**自动重试计数**——人打回会归零（review.ts）、
 * 中止会把刚派的那次退回（driver.ts），所以它可能比实际派工记录还小，甚至为 0。
 * 面板要的是"这个单元派过几次工"，取两者较大值才不会出现「派工历史 0 次」却列着 3 条记录。
 */
export function attemptCount(node: NodeLike, historyLen: number): number {
  const n = typeof node.attempts === 'number' && Number.isFinite(node.attempts) ? node.attempts : 0
  return Math.max(n, historyLen)
}

/** 每个 task 节点一条：最近一次尝试 + 历史（最近在前，最多 10 条）+ 初审 + 人工处理时间 */
export function buildUnitLogs(nodes: NodeLike[], events: RawEvent[], opts: { stageOf: (n: NodeLike) => string }): UnitLog[] {
  const pairs = pairDispatches(events)
  const perUnit = new Map<string, Attempt[]>()
  for (const p of pairs.values()) {
    const arr = perUnit.get(p.id) ?? []
    arr.push({ start: p.start, end: p.end, ms: msBetween(p.start, p.end), outcome: p.outcome, reasons: p.reasons, runId: p.runId })
    perUnit.set(p.id, arr)
  }
  // 人审/给值时间：取该单元最后一次 human_sign / human_answer
  const humanAt = new Map<string, string>()
  for (const e of events) {
    if (e.kind !== 'human_sign' && e.kind !== 'human_answer') continue
    const ids = e.kind === 'human_answer' ? (typeof e.id === 'string' ? [e.id] : []) : strList(e.ids ?? (typeof e.id === 'string' ? [e.id] : []))
    for (const id of ids) humanAt.set(id, String(e.ts ?? ''))
  }
  const out: UnitLog[] = []
  for (const n of nodes) {
    if (n.type != null && n.type !== 'task') continue
    const hist = (perUnit.get(n.id) ?? []).slice().sort((a, b) => String(b.end ?? b.start ?? '').localeCompare(String(a.end ?? a.start ?? '')))
    const review = (n.review ?? null) as { at?: string; items?: ReviewItemView[] } | null
    out.push({
      id: n.id,
      title: n.title,
      status: n.status,
      stage: opts.stageOf(n),
      mode: n.mode ?? null,
      confirmed: n.confirmed === true,
      attempts: attemptCount(n, hist.length),
      last: hist[0] ?? null,
      history: hist.slice(0, 20),
      review: review == null ? null : { at: review.at, items: Array.isArray(review.items) ? review.items : [] },
      humanAt: humanAt.get(n.id) ?? null,
      owner: n.owner ?? null,
      childId: n.childId ?? null,
    })
  }
  return out.sort(unitOrder)
}

/** 审查视角排序：有问题的在前，已确认/已取消的最后 */
export function unitOrder(a: UnitLog, b: UnitLog): number {
  const rank = (u: UnitLog): number => {
    const o = u.last?.outcome
    if (o === 'timeout' || o === 'aborted' || o === 'blocked') return 0
    if (o === 'rework') return 1
    if (u.status === 'blocked') return 2
    if (u.status === 'done' && !u.confirmed) return 3
    if (u.status === 'planned' || u.status === 'ready') return 4
    if (u.status === 'doing') return 5
    return 6
  }
  const ra = rank(a)
  const rb = rank(b)
  if (ra !== rb) return ra - rb
  return a.id.localeCompare(b.id, 'zh-Hans-CN')
}

/**
 * 按时间视图：一次派工一条（claim+settle 合成），人审/初审/合稿/编辑各一条。
 * `includeNoise` 才带 board_saved / run_done 这类"只说明系统活着"的事件。
 */
export function buildEventLogs(events: RawEvent[], opts: { includeNoise?: boolean; titleOf?: (id: string) => string }): EventLog[] {
  const pairs = pairDispatches(events)
  const titleOf = opts.titleOf ?? (() => '')
  const out: EventLog[] = []
  const settleSeen = new Set<string>()
  for (const e of events) {
    const at = String(e.ts ?? '')
    const id = typeof e.id === 'string' ? e.id : ''
    if (e.kind === 'claim') {
      // 有对应 settle 的话，由 settle 那条统一输出（避免重复）
      if (pairs.has(String(e.runId ?? '') + ':' + id)) continue
      const key = String(e.runId ?? '') + ':' + id
      settleSeen.add(key)
      out.push({ at, kind: 'dispatch', label: '派工（未结算）', id, title: titleOf(id), runId: e.runId })
      continue
    }
    if (e.kind === 'settle') {
      const key = String(e.runId ?? '') + ':' + id
      if (settleSeen.has(key)) continue
      settleSeen.add(key)
      const p = pairs.get(key)
      const reasons = strList(e.reasons)
      const outcome = outcomeOf(e.ok === true, reasons)
      out.push({
        at: p?.end ?? at,
        kind: 'dispatch',
        label: '派工 → ' + outcomeLabel(outcome),
        id,
        title: titleOf(id),
        ms: msBetween(p?.start, p?.end ?? at),
        outcome,
        reasons,
        runId: e.runId,
      })
      continue
    }
    if (e.kind === 'human_sign') {
      const ids = strList(e.ids ?? (id === '' ? [] : [id]))
      const batch = e.mode === 'complete'
      for (const one of ids) out.push({ at, kind: 'sign', label: batch ? '人工完成并确认' : '确认', id: one, title: titleOf(one) })
      continue
    }
    if (e.kind === 'human_reject') {
      const ids = strList(e.ids ?? (id === '' ? [] : [id]))
      const reasons = strList(e.reasons)
      // v0.48.0：同一个接口也承担"反悔重生成"——按理由前缀分开记，日志里才看得懂是人打回还是要重跑一版
      const regen = isRegenReasons(reasons)
      const label = regen ? '重新生成（撤回确认）' : '打回'
      const kind: EventKindLog = regen ? 'edit' : 'reject'
      for (const one of ids) out.push({ at, kind, label, id: one, title: titleOf(one), reasons })
      continue
    }
    if (e.kind === 'abort') {
      const ids = strList(e.units ?? e.ids)
      if (ids.length === 0) out.push({ at, kind: 'abort', label: '中止本轮' })
      for (const one of ids) out.push({ at, kind: 'abort', label: '中止', id: one, title: titleOf(one) })
      continue
    }
    if (e.kind === 'review') {
      const n = typeof e.count === 'number' ? e.count : undefined
      out.push({ at, kind: 'review', label: n == null ? '初审完成' : ('初审完成 ' + n + ' 条意见'), id, title: titleOf(id) })
      continue
    }
    if (e.kind === 'assemble') {
      out.push({ at, kind: 'assemble', label: e.ok === true ? '合稿成功' : ('合稿失败' + (typeof e.code === 'number' ? '（退出码 ' + e.code + '）' : '')) })
      continue
    }
    if (e.kind === 'board_edit') {
      const mode = String(e.mode ?? '')
      const kind: EventKindLog = mode === 'add' ? 'add' : mode === 'remove' ? 'remove' : 'edit'
      out.push({ at, kind, label: mode === 'add' ? '新增节点' : mode === 'remove' ? '删除节点' : '修改节点', id, title: titleOf(id) })
      continue
    }
    if (e.kind === 'unit_form') {
      // 表单提交：不是派工、不是确认，单独一条便于回看"什么时候是谁填的"（kind 复用 edit 的色）
      const n = Array.isArray(e.keys) ? e.keys.length : 0
      out.push({ at, kind: 'edit', label: n > 0 ? ('填写关键信息（' + String(n) + ' 项）') : '填写关键信息', id, title: titleOf(id) })
      continue
    }
    if (e.kind === 'dialog_create') { out.push({ at, kind: 'create', label: '建对话' }); continue }
    if (e.kind === 'scenario_bind') { out.push({ at, kind: 'bind', label: '绑定场景' }); continue }
    if (e.kind === 'dispatch_failed') {
      out.push({ at, kind: 'dispatch', label: '派工失败', reasons: strList(e.ids).length > 0 ? ['涉及 ' + strList(e.ids).join('、')] : [] })
      continue
    }
    if (opts.includeNoise === true) {
      const label = e.kind === 'board_saved' ? ('节点表已保存 v' + String(e.version ?? ''))
        : e.kind === 'run_done' ? '本轮结束'
          : e.kind === 'lease_reclaim' ? '回收租约'
            : e.kind === 'skip_non_writer' ? '非写手形态转人审'
              : String(e.kind ?? '')
      out.push({ at, kind: 'noise', label, id })
    }
  }
  return out.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0))
}

/** 顶部摘要：最近这一批里判过/返工/阻塞/中止/超时的条数 + 成功率 */
export function summarize(unitLogs: UnitLog[]): Summary {
  let done = 0
  let rework = 0
  let blocked = 0
  let aborted = 0
  let timeout = 0
  for (const u of unitLogs) {
    const o = u.last?.outcome
    if (o === 'done') done += 1
    else if (o === 'rework') rework += 1
    else if (o === 'blocked') blocked += 1
    else if (o === 'aborted') aborted += 1
    else if (o === 'timeout') timeout += 1
  }
  const attempted = done + rework + blocked + aborted + timeout
  return { runs: attempted, done, rework, blocked, aborted, timeout, successRate: attempted === 0 ? 0 : done / attempted }
}
