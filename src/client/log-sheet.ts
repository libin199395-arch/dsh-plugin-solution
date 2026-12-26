/**
 * 运行日志弹层与日志树/耗时/评审原因格式化辅助函数（从 src/client/index.ts 第二阶段拆出）。
 */
import { createElement as h, useEffect, useMemo, useRef, useState } from 'react'
import { API, apiGet } from './http.js'
import { AlertBanner, fmtStamp, fmtStampSec, type AuditAffected, type AuditUnit } from './ui-shared.js'

/** outcome → 配色类：done 绿 / rework 琥珀 / blocked·aborted·timeout 红 / 其它灰 */
export function outcomeClass(outcome?: string): string {
  if (outcome === 'done') return 'done'
  if (outcome === 'rework') return 'rework'
  if (outcome === 'blocked' || outcome === 'aborted' || outcome === 'timeout') return 'blocked'
  return ''
}

/** 结果徽标文案：通过 / 退回重做 / 待人工处理 / 已中止 / 运行超时；没派过工 → 未派工 */
export const OUTCOME_TEXT: Record<string, string> = {
  done: '通过', rework: '退回重做', blocked: '待人工处理', aborted: '已中止', timeout: '运行超时',
}
export function outcomeText(outcome?: string): string {
  const k = String(outcome ?? '')
  return k === '' ? '未派工' : (OUTCOME_TEXT[k] ?? k)
}

/**
 * 行内时间：紧凑单时间格式（本地 MM-DD HH:mm），避免被截断；
 * 完整起止时间（带秒）放进 full 作为 title 悬停提示。
 */
export function stampRange(startIso?: string | null, endIso?: string | null): { text: string; full: string } {
  const start = fmtStampSec(startIso)
  const end = fmtStampSec(endIso)
  if (start === '') return { text: '', full: '' }
  const compact = start.slice(0, 11)
  if (end === '' || end === start) return { text: compact, full: start }
  const sameDay = start.slice(0, 5) === end.slice(0, 5)
  return { text: compact, full: start + '–' + (sameDay ? end.slice(6) : end) }
}

/** 耗时：<60s 显示 x.xs，≥60s 显示 x m；没有 ms 返回空串 */
export function fmtDur(ms?: number | null): string {
  if (ms == null) return ''
  const n = Number(ms)
  if (!Number.isFinite(n) || n < 0) return ''
  return n >= 60000 ? (n / 60000).toFixed(1) + ' m' : (n / 1000).toFixed(1) + 's'
}

const LOG_REVIEW_ORDINAL_RE = /^(?:[（(]\s*\d{1,3}\s*[）)]|\d{1,3}(?:[.．](?!\d)|[、)）]))\s*/

function stripLeadingLogReviewOrdinal(raw: string): string {
  const trimmed = String(raw ?? '').trim()
  if (trimmed === '') return ''
  const stripped = trimmed.replace(LOG_REVIEW_ORDINAL_RE, '').trim()
  return stripped === '' ? trimmed : stripped
}

/** 理由截断（默认 60 字；日志行头/展开区放宽） */
export function cutReason(s?: string, max = 60): string {
  const t = String(s ?? '')
  return t.length > max ? t.slice(0, max) + '…' : t
}

/** 状态徽章配色：确认绿 / 待处理黄 / 进行中蓝 / 阻塞·中止红 / 取消·未开工灰 */
export const STAGE_TONE: Record<string, string> = {
  已确认: 'green', 待确认: 'yellow', 待生成: 'gray', 生成中: 'blue', 审稿中: 'blue',
  待审: 'yellow', 待重新生成: 'yellow', 待人给值: 'yellow', 待人处理: 'yellow', 待人填写: 'yellow',
  阻塞: 'red', 已中止: 'red', 已取消: 'gray',
}
/** 结果徽章配色：绿=判过 / 黄=重新生成 / 红=中止·超时·阻塞 / 灰=未派工·取消 */
export const OUTCOME_TONE: Record<string, string> = {
  done: 'green', rework: 'yellow', blocked: 'red', aborted: 'red', timeout: 'red', canceled: 'gray',
}
export const stageTone = (s: string): string => STAGE_TONE[s] ?? 'gray'
export const outcomeTone = (o?: string): string => OUTCOME_TONE[String(o ?? '')] ?? 'gray'

/**
 * 去掉"跟徽章说同一件事"的理由回声：
 * 结果徽章已经写着「中止」，理由再来一句「已中止」就是一行三个词说一件事。
 */
export function cleanReasons(reasons: string[] | undefined, outcome?: string): string[] {
  const out: string[] = []
  for (const raw of reasons ?? []) {
    const s = String(raw ?? '').trim()
    if (s === '') continue
    const flat = s.replace(/[\s。；;：:，,]/g, '')
    if (outcome === 'aborted' && (flat === '已中止' || flat === '中止')) continue
    if (outcome === 'done' && (flat === '判定通过' || flat === '通过' || flat === '判过' || flat === '审核通过')) continue
    if (outcome === 'rework' && (flat === '判定未过' || flat === '未过' || flat === '重新生成' || flat === '退回重做')) continue
    if (outcome === 'blocked' && (flat === '阻塞' || flat === '待人工处理')) continue
    if (outcome === 'timeout' && (flat === '超时' || flat === '运行超时')) continue
    out.push(s)
  }
  return out
}

/** 理由列：第一条 + 其余条数（全量放 title）；没有理由就是空 */
export function reasonCell(reasons: string[], outcome?: string): { text: string; full: string } {
  const keep = cleanReasons(reasons, outcome)
  if (keep.length === 0) return { text: '', full: '' }
  const full = keep.join('；')
  return { text: keep.length > 1 ? cutReason(keep[0], 80) + ' +' + String(keep.length - 1) : cutReason(full, 90), full }
}

/** 建议拆条：换行/分号分隔的多条建议 → 有序列表；只有一条原样显示 */
export function fixParts(fix?: string | null): string[] {
  const s = String(fix ?? '').trim()
  if (s === '') return []
  const parts = s.split(/\n+|[；;]\s*/)
    .map((x) => x.replace(/^\s*(?:\d+[.、)]|[-·•])\s*/, '').trim())
    .filter((x) => x !== '')
  return parts.length > 0 ? parts : [s]
}

/** 警告文本里的节点 id（s001 / k10 / …）：警告只说"14 个没有写作要求"时，至少给出可点的补救对象 */
export function warningIds(text: string, cap = 8): string[] {
  const s = String(text ?? '')
  const at = s.indexOf('：')
  const tail = at >= 0 ? s.slice(at + 1) : s
  const out: string[] = []
  for (const m of tail.matchAll(/[A-Za-z]{1,3}\d{2,}/g)) {
    if (out.includes(m[0])) continue
    out.push(m[0])
    if (out.length >= cap) break
  }
  return out
}

/** 警告正文：去掉尾部的 id 清单（id 改成下面的可点徽标了） */
export function warningHead(text: string): string {
  const s = String(text ?? '').trim()
  const at = s.indexOf('：')
  return at >= 0 ? s.slice(0, at) : s
}

/** AI审核条目是否超过 3 行（按约 72 字符/行估，不为此加 DOM 测量） */
export function reviewIsLong(it: { issue?: string; fix?: string }): boolean {
  const issueLen = String(it.issue ?? '').length
  return issueLen > 150 || issueLen + String(it.fix ?? '').length > 210
}

/* ---------------- 运行日志（/log 弹层） ---------------- */
/**
 * GET /log?dialog=<绝对路径>&view=units|events&offset=0&limit=20&noise=0
 * 服务端已分页并给出 total，这里的翻页/页签就是改 offset/view 重新拉，不缓存全量。
 */
export type LogAttempt = {
  start?: string | null; end?: string | null; ms?: number | null
  outcome?: string; reasons?: string[]; runId?: string
}
export type LogUnit = {
  id: string; title: string; status?: string; stage?: string; mode?: string | null
  confirmed?: boolean; attempts?: number
  /** 运行态（2026-11-17 从节点配置挪来）：谁占着 / 派工的子代理会话 */
  owner?: string | null; childId?: string | null
  /** 最近一次派工；从没派过工为 null */
  last?: LogAttempt | null
  /** 派工历史，最近在前；服务端最多给 10 条 */
  history?: LogAttempt[]
  review?: { at?: string | null; items?: Array<{ where?: string; issue?: string; fix?: string }> } | null
  humanAt?: string | null
}
export type LogEvent = {
  at: string; kind?: string; label?: string; id?: string; title?: string
  ms?: number | null; outcome?: string; reasons?: string[]; runId?: string
}
export type LogSummary = {
  runs: number; done: number; rework: number; blocked: number
  aborted: number; timeout: number; successRate: number
}
export type LogResponse = {
  ok: boolean; view?: string; total?: number; offset?: number; limit?: number
  summary?: LogSummary | null
  units?: LogUnit[]; events?: LogEvent[]; error?: string
}

/** 一次取回多少条日志（v0.17.9：不再分页；服务端上限也是这个数） */
export const LOG_FETCH_LIMIT = 5000

/* #region log-tree */
// 运行日志的树构建与计数（纯函数）。
// test/log-tree.mjs 会把这两个标记之间的代码切出来写成临时 .mts 直接跑，
// 所以区间里不许出现 h()、React hook、window/localStorage 这些带运行时依赖的东西。

/** /state 的 nodes 里建树只关心这五个字段（type 缺省当任务，与 timeline.ts 的过滤同口径） */
export type LogNode = { id: string; type?: string; parent?: string | null; title: string; status?: string }

/** 日志树的分组行：章 / 节（可再套）/ 未分组。units 只放本页的行，total/done 是整个项目口径 */
export type LogGroup = {
  id: string
  title: string
  level: number
  kind: 'module' | 'orphan'
  units: LogUnit[]
  groups: LogGroup[]
  /** 本页该分组（含子分组）的节数 */
  page: number
  /** 整个项目该分组下的任务数（含已取消，与 /log 的 total 同口径） */
  total: number
  /** 整个项目已确认数 */
  done: number
  /** 有失败 / 还没完事：决定默认展开 */
  bad: boolean
}

/** 未分组的键（是分组键，不是节点 id；节点 id 碰巧叫 __other 也不会串） */
export const LOG_ORPHAN = '__other'

/**
 * id 自然序：c2 排在 c10 前面。纯 localeCompare 会把 c1、c10、c2 排在一起，
 * 树序（章 → 节 → 节点）要的是人眼顺序。
 */
export function logIdCompare(a: string, b: string): number {
  const ma = /^(.*?)(\d+)$/.exec(a)
  const mb = /^(.*?)(\d+)$/.exec(b)
  if (ma != null && mb != null && ma[1] === mb[1]) {
    const na = Number(ma[2])
    const nb = Number(mb[2])
    if (na !== nb) return na - nb
  }
  if (a === b) return 0
  return a < b ? -1 : 1
}

/** 这个节"还没完事"：已确认的节不再标告警（即使历史上曾退回重做）；否则最近一次没通过或状态不是 done/canceled 才默认展开 */
export function logUnitBad(u: LogUnit): boolean {
  if (u.confirmed === true || u.stage === '已确认') return false
  const o = u.last?.outcome
  if (o != null && o !== '' && o !== 'done') return true
  const s = String(u.status ?? '')
  return s !== 'done' && s !== 'canceled'
}

/**
 * 建日志树：/log 的 UnitLog 只有 id/title，**没有 parent**，父子链在项目里（/state 的 nodes）。
 *  · 章 = 父不是模块的 module；节 = 父是模块的 module；节点 = 父是模块的 unit；
 *  · 找不到父模块（父为空 / 父被删 / 父不是模块）的 unit 一律进「未分组」，行数守恒不丢；
 *  · 本页没有行的分组剪掉 —— 分组只对当前页做，跨页的两个数交给 logGroupCount 说清楚。
 */
export function buildLogTree(units: LogUnit[], nodes: LogNode[]): LogGroup[] {
  const mods = nodes.filter((n) => n.type === 'module')
  const tasks = nodes.filter((n) => n.type !== 'module')
  const modIds = new Set(mods.map((m) => m.id))
  const parentOf = new Map<string, string | null>()
  for (const n of nodes) parentOf.set(n.id, n.parent ?? null)
  const kids = (id: string): LogNode[] => mods.filter((m) => (parentOf.get(m.id) ?? null) === id)
  // 节落在哪个模块下（父不是模块 → 未分组）
  const under = new Map<string, LogUnit[]>()
  const put = (key: string, u: LogUnit): void => {
    const arr = under.get(key)
    if (arr == null) under.set(key, [u])
    else arr.push(u)
  }
  for (const u of units) {
    const p = parentOf.get(u.id) ?? null
    put(p != null && modIds.has(p) ? p : LOG_ORPHAN, u)
  }
  // 整个项目完成/总数：/log 的 UnitLog 只给本页，整个项目口径只能从 nodes 数
  const cache = new Map<string, { total: number; done: number }>()
  const counts = (id: string): { total: number; done: number } => {
    const hit = cache.get(id)
    if (hit != null) return hit
    const acc = { total: 0, done: 0 }
    cache.set(id, acc) // 先占位：模块树万一成环也不会无限递归
    for (const t of tasks) {
      if ((parentOf.get(t.id) ?? null) !== id) continue
      acc.total += 1
      if (t.status === 'done') acc.done += 1
    }
    for (const k of kids(id)) {
      const c = counts(k.id)
      acc.total += c.total
      acc.done += c.done
    }
    return acc
  }
  const ownOf = (id: string): LogUnit[] => (under.get(id) ?? []).slice().sort((a, b) => logIdCompare(a.id, b.id))
  const make = (mod: LogNode, level: number): LogGroup => {
    const c = counts(mod.id)
    const mine = ownOf(mod.id)
    const children = kids(mod.id).slice().sort((a, b) => logIdCompare(a.id, b.id)).map((m) => make(m, level + 1))
    let page = mine.length
    let bad = mine.some(logUnitBad)
    for (const g of children) { page += g.page; if (g.bad) bad = true }
    return { id: mod.id, title: mod.title, level, kind: 'module', units: mine, groups: children, page, total: c.total, done: c.done, bad }
  }
  const roots = mods.filter((m) => { const p = parentOf.get(m.id) ?? null; return p == null || !modIds.has(p) })
  const out = roots.slice().sort((a, b) => logIdCompare(a.id, b.id)).map((m) => make(m, 0))
  const orphan = ownOf(LOG_ORPHAN)
  if (orphan.length > 0) {
    out.push({
      id: LOG_ORPHAN, title: '未分组', level: 0, kind: 'orphan', units: orphan, groups: [],
      page: orphan.length, total: orphan.length,
      done: orphan.filter((u) => u.status === 'done').length, bad: orphan.some(logUnitBad),
    })
  }
  // 本页没有行的分组不占位（父分组的 page 含子分组，所以不会连带剪错）
  const prune = (g: LogGroup): LogGroup | null => {
    if (g.page === 0) return null
    const groups: LogGroup[] = []
    for (const c of g.groups) { const k = prune(c); if (k != null) groups.push(k) }
    return { ...g, groups }
  }
  const kept: LogGroup[] = []
  for (const g of out) { const k = prune(g); if (k != null) kept.push(k) }
  return kept
}

/**
 * 分组行右侧的计数：完成/总数；这一页没把整组放下时补「本页 n / 共 m」——
 * 分页在服务端（每页 20 条），前端只对当前页分组，不能拿本页条数冒充整组总数。
 */
export function logGroupCount(g: LogGroup): string {
  const base = '完成 ' + String(g.done) + '/' + String(g.total)
  if (g.total <= g.page) return base
  return base + ' · 本页 ' + String(g.page) + ' / 共 ' + String(g.total)
}

/**
 * 折叠态：点过的按用户记录来，没点过的按「有问题就展开、全完成就折起来」。
 * overrides 记的是「是否展开」，存 localStorage（LOG_OPEN_KEY），重载后还记得。
 */
export function logGroupOpen(g: LogGroup, overrides: Record<string, boolean>): boolean {
  const v = overrides[g.id]
  return v == null ? g.bad : v
}
/* #endregion log-tree */

/** 折叠态存这里（按对话目录分开）；读不到 / 写不进就当没记住，不影响看日志 */
export const LOG_OPEN_KEY = 'sw-log-open:'
export function readOpenMap(key: string): Record<string, boolean> {
  try {
    const raw = window.localStorage.getItem(key)
    if (raw == null || raw === '') return {}
    const o = JSON.parse(raw) as Record<string, unknown>
    const out: Record<string, boolean> = {}
    for (const k of Object.keys(o)) if (typeof o[k] === 'boolean') out[k] = o[k] === true
    return out
  } catch { return {} }
}
export function writeOpenMap(key: string, m: Record<string, boolean>): void {
  try { window.localStorage.setItem(key, JSON.stringify(m)) } catch { /* 隐私模式 / 配额满：记不住就记不住 */ }
}

/**
 * 详情栏「上次看的节点」存这里（按对话目录分开）：重进项目 / 重载页面时直接回到那一个，
 * 不用每次再从树里点一遍。读不到 / 写不进就当没记过。
 */
export const SEL_KEY = 'sw-sel:'
export function readSel(key: string): string {
  try { return window.localStorage.getItem(key) ?? '' } catch { return '' }
}
export function writeSel(key: string, id: string): void {
  try { window.localStorage.setItem(key, id) } catch { /* 记不住就记不住 */ }
}

/**
 * 摘要行：已生成 11 节 · 审核通过 7 · 退回重做 2 · 通过率 64%
 * 分母写在前面（已生成 = 审核通过+退回重做+待人工处理+已中止+运行超时，每节按最近一次记录计），
 * 0 的分项不占位置；hover 用 title 解释口径。
 */
export function summaryText(s?: LogSummary | null): { text: string; title: string } {
  if (s == null) return { text: '', title: '' }
  const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0)
  const n = (v: unknown): string => (typeof v === 'number' && Number.isFinite(v) ? String(v) : '—')
  const done = num(s.done)
  const rework = num(s.rework)
  const blocked = num(s.blocked)
  const aborted = num(s.aborted)
  const timeout = num(s.timeout)
  const settled = typeof s.runs === 'number' && Number.isFinite(s.runs) ? s.runs : done + rework + blocked + aborted + timeout
  const rate = typeof s.successRate === 'number' && Number.isFinite(s.successRate)
    ? String(Math.round(s.successRate * 100)) + '%'
    : '—'
  const parts = ['已生成 ' + n(settled) + ' 节', '审核通过 ' + n(done)]
  if (rework > 0) parts.push('退回重做 ' + n(rework))
  if (blocked > 0) parts.push('待人工处理 ' + n(blocked))
  if (aborted > 0) parts.push('已中止 ' + n(aborted))
  if (timeout > 0) parts.push('运行超时 ' + n(timeout))
  parts.push('通过率 ' + rate)
  return {
    text: parts.join(' · '),
    title: '已生成 = 审核通过 + 退回重做 + 待人工处理 + 已中止 + 运行超时（每个节按最近一次记录统计）\n通过率 = 审核通过 ÷ 已生成'
      + (settled > 0 ? '\n当前：' + n(done) + ' ÷ ' + n(settled) + ' = ' + rate : ''),
  }
}

/** 事件圆点：有 outcome 按结果配色，没有就按事件类型兜底 */
export function dotOfEvent(e: LogEvent): string {
  if (e.outcome != null && e.outcome !== '') return outcomeClass(e.outcome)
  const k = String(e.kind ?? '')
  if (k === 'sign' || k === 'assemble') return 'done'
  if (k === 'dispatch') return 'writing'
  if (k === 'reject' || k === 'abort') return 'blocked'
  if (k === 'review') return 'review'
  return ''
}

/**
/**
 * 运行日志弹层（v0.17.9）：两个页签（按节 / 按时间）**一次性取回**（服务端上限 5000 条），
 * 不再分页 —— 老板要求"不要限制单页条数，控制页面高度、用滚轮看"。
 * 列表容器 `.sw-logbody` 固定 flex:1 + overflow:auto，条数多就滚，页脚只显示总条数。
 * v0.15.0：节页签按项目的模块树（章 → 节 → 节点）分组显示，nodes 由 Work 从 /state 传进来。
 */
export function LogSheet(props: {
  dir: string
  warnings?: string[]
  nodes?: LogNode[]
  /** 章节编号映射（如 detail 编号），用于「受上游影响」行前缀展示 */
  headingNums?: Record<string, string>
  focusWarn?: boolean
  /** /audit 的 units（受影响记录的唯一来源；本页签不再打 /log） */
  audit?: Record<string, AuditUnit>
  /** 点击「受上游影响」行时直达对应节点 */
  onSelectNode?: (id: string) => void
}): unknown {
  const [tab, setTab] = useState<'units' | 'events' | 'affected'>('units')
  const [noise, setNoise] = useState(false)
  const [data, setData] = useState<LogResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [err, setErr] = useState('')
  /** 按节展开态：id → 是否展开 */
  const [open, setOpen] = useState<Record<string, boolean>>({})
  /** 按时间事件理由展开态：key → 是否展开 */
  const [evOpen, setEvOpen] = useState<Record<string, boolean>>({})
  /** 历史未登记基线折叠区（默认收起不干扰视线） */
  const [unregOpen, setUnregOpen] = useState(false)
  /** 分组（章/节/未分组）展开态：分组 id → 是否展开；存 localStorage，重载后还记得 */
  const [groupOpen, setGroupOpen] = useState<Record<string, boolean>>(() => readOpenMap(LOG_OPEN_KEY + props.dir))
  /** 刚复制过 id 的节：按钮文字暂时变「已复制」 */
  const [copied, setCopied] = useState('')
  /** AI审核条目展开态：`节id:序号` → 是否展开 */
  const [revOpen, setRevOpen] = useState<Record<string, boolean>>({})
  /** 从校验警告点过来的目标节：滚到那一行并高亮一会儿 */
  const [hitId, setHitId] = useState('')
  const [jumpMiss, setJumpMiss] = useState('')
  /** v0.17.5：从统计条右侧「警告」数点进来 → 滚到告警条并高亮（4 秒后恢复） */
  const [warnHl, setWarnHl] = useState(props.focusWarn === true)
  const warnRef = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    if (props.focusWarn !== true) return
    setWarnHl(true)
    const raf = requestAnimationFrame(() => {
      try { warnRef.current?.scrollIntoView({ block: 'start', behavior: 'smooth' }) } catch { /* 老浏览器不支持平滑 */ }
    })
    const t = setTimeout(() => setWarnHl(false), 4000)
    return () => { cancelAnimationFrame(raf); clearTimeout(t) }
  }, [props.focusWarn])
  /** 请求序号：翻页/切页签时丢掉过期响应 */
  const seq = useRef(0)
  /** 列表根：跳转时要 querySelector 找那一行 */
  const rootRef = useRef<HTMLDivElement | null>(null)
  /** 跳转高亮的"强制展开"只做一次：key = 目标 id + 页码（否则 setState 会互相点火） */
  const forcedExpand = useRef('')

  useEffect(() => {
    const my = ++seq.current
    // 「受上游影响」是 /audit 的本地记录，不归 /log 管：不打接口，也不让旧响应把这一页覆盖掉
    if (tab === 'affected') { setLoading(false); return }
    setLoading(true)
    const q = API + '/log?dialog=' + encodeURIComponent(props.dir)
      + '&view=' + tab
      + '&offset=0'
      + '&limit=' + String(LOG_FETCH_LIMIT)
      + '&noise=' + (tab === 'events' && noise ? '1' : '0')
    apiGet<LogResponse>(q)
      .then((j) => {
        if (j.ok !== true) throw new Error(String(j.error ?? '读取日志失败'))
        if (my !== seq.current) return
        setErr('')
        setData(j)
      })
      .catch((e: unknown) => {
        if (my !== seq.current) return
        setErr(e instanceof Error ? e.message : String(e))
      })
      .finally(() => { if (my === seq.current) setLoading(false) })
    // 分页在 v0.17.9 就删了（一次取回 5000 条），deps 里不许再挂 offset —— 挂一个不存在的变量会让整个弹层渲染直接 ReferenceError
  }, [props.dir, tab, noise])

  const units = data?.units ?? []
  const events = data?.events ?? []
  const rows = tab === 'units' ? units : events
  const total = typeof data?.total === 'number' && Number.isFinite(data.total) ? data.total : rows.length
  /** 服务端一次最多给 5000 条：超了就在页脚如实说"只列了前 N 条" */
  const truncated = total > rows.length

  const titleById = useMemo(() => {
    const m = new Map<string, string>()
    for (const n of props.nodes ?? []) {
      const t = (n.title ?? '').trim()
      if (t !== '') m.set(n.id, t)
    }
    return m
  }, [props.nodes])
  const labelOf = (id: string): string => titleById.get(id) ?? id

  /**
   * 「受上游影响」= /audit 的受影响记录（节 × 变动的上游）。
   * 与主界面蓝色横幅保持 100% 一致：只将真正发生上游内容变更或缺失（content / missing）归入主列表，
   * 页签数字显示受影响节数 affBlocking；所有 unregistered 历史未登记基线统一折叠收纳在底部。
   */
  type AffRow = { id: string; title: string; upTitle: string; a: AuditAffected }
  const affRank: Record<AuditAffected['kind'], number> = { content: 0, missing: 1, unregistered: 2 }
  const affChangedRows: AffRow[] = []
  const affUnregRows: AffRow[] = []
  for (const [id, u] of Object.entries(props.audit ?? {})) {
    const title = labelOf(id)
    for (const a of u.affected) {
      const row: AffRow = { id, title, upTitle: labelOf(a.upstream), a }
      if (a.kind === 'content' || a.kind === 'missing') affChangedRows.push(row)
      else affUnregRows.push(row)
    }
  }
  affChangedRows.sort((x, y) => (affRank[x.a.kind] - affRank[y.a.kind]) || x.id.localeCompare(y.id, 'zh-Hans-CN'))
  affUnregRows.sort((x, y) => x.id.localeCompare(y.id, 'zh-Hans-CN'))
  const affTotalCount = affChangedRows.length + affUnregRows.length
  const affBlocking = new Set(affChangedRows.map((r) => r.id)).size
  const verText = (v: { n: number; sha1: string } | null): string =>
    v == null ? '不存在' : (v.n === 0 ? '未登记版本' : 'v' + String(v.n))

  /** 节页签 = 模块树：分页仍由服务端按 20 条切，树只对当前页分组（章 → 节 → 节点） */
  const tree = useMemo(
    () => (tab === 'units' ? buildLogTree(units, props.nodes ?? []) : []),
    [tab, units, props.nodes],
  )

  /** 高亮落地：目标行渲染出来了就滚到中间并 2.6s 后褪色；没渲染出来说明它所在的组默认折着，先整页展开一次 */
  useEffect(() => {
    if (hitId === '' || tab !== 'units') return
    const el = rootRef.current?.querySelector('[data-lrow="' + hitId + '"]')
    if (el == null) {
      const key = hitId
      if (forcedExpand.current === key) return
      forcedExpand.current = key
      const next: Record<string, boolean> = { ...groupOpen }
      const openAll = (gs: LogGroup[]): void => {
        for (const g of gs) { next[g.id] = true; openAll(g.groups) }
      }
      openAll(tree)
      setGroupOpen(next)
      writeOpenMap(LOG_OPEN_KEY + props.dir, next)
      return
    }
    el.scrollIntoView({ block: 'center' })
    const t = window.setTimeout(() => setHitId(''), 2600)
    return () => { window.clearTimeout(t) }
  }, [hitId, tab, data, tree, groupOpen, props.dir])

  /** 切页签（v0.17.9：没有分页了，切页签只换视图） */
  const pick = (t: 'units' | 'events' | 'affected'): void => {
    if (t === tab) return
    setTab(t)
  }

  /** 点分组标题折叠/展开：把最终状态记进 localStorage，下次打开按这个来 */
  const toggleGroup = (g: LogGroup): void => {
    const next = { ...groupOpen, [g.id]: !logGroupOpen(g, groupOpen) }
    setGroupOpen(next)
    writeOpenMap(LOG_OPEN_KEY + props.dir, next)
  }

  /** 展开区的 id 一键复制（选不中也还能手选，CSS 里给了 user-select:all 兜底） */
  const copyId = async (id: string): Promise<void> => {
    try {
      await navigator.clipboard.writeText(id)
      setCopied(id)
      window.setTimeout(() => setCopied((cur) => (cur === id ? '' : cur)), 1600)
    } catch { setCopied('') }
  }

  /** AI审核条目卡片：编号 + 标签 + 正文（3 行截断 / 展开）+ 建议有序列表 */
  const reviewCard = (unitId: string, it: { where?: string; issue?: string; fix?: string }, i: number): unknown => {
    const key = unitId + ':' + String(i)
    const opened = revOpen[key] === true
    const long = reviewIsLong(it)
    const rawWhere = String(it.where ?? '').trim()
    const where = rawWhere !== '' ? stripLeadingLogReviewOrdinal(rawWhere) : ''
    const rawIssue = String(it.issue ?? '').trim()
    const issue = where === '' && rawIssue !== '' ? stripLeadingLogReviewOrdinal(rawIssue) : rawIssue
    const parts = fixParts(it.fix)
    return h('div', { className: 'sw-lrev-i' + (long && !opened ? ' clip' : ''), key },
      h('div', { className: 'sw-lrev-top' },
        h('span', { className: 'sw-lrev-num' }, String(i + 1).padStart(2, '0')),
        where === '' ? null : h('span', { className: 'sw-lrev-w', title: where }, where),
        long
          ? h('button', {
            className: 'sw-lrev-tog',
            onClick: () => setRevOpen((m) => ({ ...m, [key]: !(m[key] === true) })),
          }, opened ? '收起' : '展开')
          : null,
      ),
      h('div', { className: 'sw-lrev-body' },
        issue === '' ? null : h('div', { className: 'sw-lrev-x' }, issue),
        parts.length === 0 ? null : h('div', { className: 'sw-lrev-f' },
          h('div', null, '建议'),
          h('ol', null, ...parts.map((p, k) => h('li', { key: String(k) }, p))),
        ),
      ),
    )
  }

  /** 节行：level 是它在树里的深度（章=0 → 直属节点=1 → 节直属节点=2），只影响缩进 */
  const unitRow = (u: LogUnit, level: number): unknown => {
    const last = u.last ?? null
    const hist = u.history != null && u.history.length > 0 ? u.history : (last != null ? [last] : [])
    /**
     * 口径：服务端 `attempts` 是"自动重试计数"（人打回归零、中止重新生成，见 review.ts/driver.ts），
     * 不等于派工记录条数 —— 所以取 max(attempts, history.length)，否则会出现「派工历史 0 次」却列着 3 条记录。
     */
    const attempts = typeof u.attempts === 'number' && Number.isFinite(u.attempts) ? u.attempts : 0
    const totalAtt = Math.max(attempts, hist.length)
    /** 最近一次已经画在行头，展开区只列更早的（同一件事不说两遍） */
    const earlier = hist.slice(1)
    const isOpen = open[u.id] === true
    const unassigned = last == null || last.start == null || last.start === ''
    const when = stampRange(last?.start, last?.end)
    const dur = fmtDur(last?.ms)
    const why = reasonCell(last?.reasons ?? [], last?.outcome)
    const stage = String(u.stage ?? '')
    const isConfirmed = u.confirmed === true || stage === '已确认'
    const staleRework = isConfirmed && last != null && last.outcome != null && last.outcome !== '' && last.outcome !== 'done'
    const rev = u.review ?? null
    const revItems = rev?.items ?? []
    const revAt = rev?.at != null && rev.at !== '' ? fmtStamp(String(rev.at)) : ''
    return h('div', {
      className: 'sw-lrow' + (hitId === u.id ? ' hit' : ''),
      key: u.id,
      'data-lrow': u.id,
    },
      h('div', {
        className: 'sw-lrow-h sw-lgrid-units',
        title: (u.title === '' ? '（没有标题）' : u.title)
          + (why.full === '' ? '' : '\n说明：' + why.full)
          + '\n点开看完整说明 / 历史记录 / AI审核意见',
        onClick: () => setOpen((m) => ({ ...m, [u.id]: !(m[u.id] === true) })),
      },
        // 行内不再有 id 列（以前 34px 定宽 + 竖排把整行撑高 5 倍）；caret/dot 收进节格，缩进按层级
        h('span', { className: 'sw-lc-unit sw-lunit', style: { '--sw-log-lv': String(level) } },
          h('span', { className: 'sw-caret' }, isOpen ? '▾' : '▸'),
          h('span', { className: 'sw-dot ' + (staleRework ? 'done' : (last == null ? '' : outcomeClass(last.outcome))) }),
          h('span', { className: 'sw-lrow-ti', title: u.title }, u.title),
        ),
        h('span', { className: 'sw-lc-stage' },
          stage === ''
            ? h('span', { className: 'sw-lbd gray' }, '—')
            : h('span', { className: 'sw-lbd ' + stageTone(stage), title: '当前状态：' + stage }, stage),
        ),
        h('span', { className: 'sw-lc-res' },
          last == null
            ? h('span', { className: 'sw-lbd gray', title: '还没有派过工' }, '未派工')
            : staleRework
              ? h('span', {
                className: 'sw-lbd gray muted',
                title: '历史上最近一次结果曾为「' + outcomeText(last.outcome) + '」，现已确认',
              }, last.outcome === 'rework' ? '曾退回 · 现已确认' : '曾' + outcomeText(last.outcome) + ' · 现已确认')
              : h('span', { className: 'sw-lbd ' + outcomeTone(last.outcome), title: '最近一次结果：' + outcomeText(last.outcome) }, outcomeText(last.outcome)),
        ),
        h('span', { className: 'sw-lc-time sw-ltime', title: unassigned ? '还没有派过工' : when.full },
          unassigned || when.text === '' ? '—' : when.text),
        h('span', { className: 'sw-lc-dur sw-ldur', title: last?.ms != null ? String(last.ms) + ' ms' : '' },
          unassigned || dur === '' ? '—' : dur),
        h('span', { className: 'sw-lc-why sw-lwhy' + (staleRework ? ' muted' : ''), title: why.full }, why.text),
      ),
      isOpen
        ? h('div', { className: 'sw-ldet', style: { '--sw-log-lv': String(level) } },
          why.full === ''
            ? null
            : h('div', { className: 'sw-lwhy-box' + (staleRework ? ' muted' : '') },
              h('span', { className: 'sw-lwhy-k' }, staleRework ? '历史退回说明' : '完整说明'),
              h('div', { className: 'sw-lwhy-v' }, why.full),
            ),
          // id 从行内挪到这里：等宽 + 点一下全选 + 复制按钮（节代码看不懂就不占行，看不懂也找得到）
          h('div', { className: 'sw-lid' },
            h('span', { className: 'sw-lid-k' }, '节 id'),
            h('code', { className: 'sw-lid-v', title: '点一下选中，再 Ctrl+C' }, u.id),
            h('button', {
              className: 'sw-lid-c',
              title: '把节 id 复制到剪贴板',
              onClick: () => { void copyId(u.id) },
            }, copied === u.id ? '已复制' : '复制'),
          ),
          // 运行态（2026-11-17 从节点配置的「技术信息」挪来）：谁占着 / 哪个子代理会话
          h('div', { className: 'sw-lmeta' },
            h('span', { className: 'sw-lmeta-k' }, '占用'),
            h('code', { className: 'sw-lmeta-v' }, u.owner == null || u.owner === '' ? '—' : u.owner),
            h('span', { className: 'sw-lmeta-k' }, '子代理'),
            h('code', { className: 'sw-lmeta-v', title: u.childId == null || u.childId === '' ? '还没有派工会话' : String(u.childId) },
              u.childId == null || u.childId === '' ? '—' : String(u.childId)),
          ),
          h('div', { className: 'sw-ldet-h' }, '派工记录 ' + String(totalAtt) + ' 次'
            + (earlier.length === 0
              ? (last == null ? '' : ' · 只派过这一次')
              : ' · 以下为更早的 ' + String(earlier.length) + ' 条（最近一次见上方）')
            + (totalAtt > hist.length ? ' · 服务端只保留最近 ' + String(hist.length) + ' 条' : '')),
          earlier.length === 0
            ? h('div', { className: 'sw-ldet-e' }, last == null ? '还没有派工记录' : '没有更早的尝试')
            : h('div', { className: 'sw-latts' }, ...earlier.map((a, i) => {
              const ad = fmtDur(a.ms)
              const ar = cleanReasons(a.reasons, a.outcome)
              const aw = stampRange(a.start, a.end)
              return h('div', { className: 'sw-latt', key: String(i) },
                h('span', { className: 'sw-latt-t', title: aw.full }, aw.text === '' ? '—' : aw.text),
                h('span', { className: 'sw-latt-d', title: a.ms != null ? String(a.ms) + ' ms' : '' }, ad === '' ? '—' : ad),
                h('span', null, h('span', { className: 'sw-lbd ' + outcomeTone(a.outcome) }, outcomeText(a.outcome))),
                h('span', { className: 'sw-latt-r', title: ar.join('；') }, ar.length === 0 ? '' : cutReason(ar.join('；'), 70)),
              )
            })),
          rev == null || revItems.length === 0
            ? null
            : h('div', { className: 'sw-lrev' },
              h('div', { className: 'sw-lrev-h' },
                h('b', null, 'AI审核意见'),
                h('span', null, '· ' + (revAt === '' ? '时间未知' : revAt)),
                h('span', { className: 'n' }, '· ' + String(revItems.length) + ' 条'),
              ),
              ...revItems.map((it, i) => reviewCard(u.id, it, i)),
            ),
          u.humanAt == null || u.humanAt === ''
            ? null
            : h('div', { className: 'sw-lhuman' }, '人工处理：' + fmtStampSec(u.humanAt)),
        )
        : null,
    )
  }

  const eventRow = (e: LogEvent, i: number): unknown => {
    const why = reasonCell(e.reasons ?? [], e.outcome)
    const label = String(e.label ?? e.kind ?? '')
    const short = label.includes(' → ') ? label.slice(0, label.indexOf(' → ')) : label
    const when = stampRange(e.at)
    const evKey = String(i) + ':' + String(e.at)
    const canExpandWhy = why.full !== '' && why.full !== why.text
    const evExpanded = canExpandWhy && evOpen[evKey] === true
    return h('div', { className: 'sw-lrow', key: evKey },
      h('div', {
        className: 'sw-lrow-h sw-lgrid-events' + (canExpandWhy ? '' : ' static'),
        // 按时间页签同样不占 id 列：id 只进 tooltip（挤成一条竖排字的根源）
        title: (e.id == null || e.id === '' ? '' : '节 ' + e.id + '\n') + label + (why.full === '' ? '' : '\n' + why.full)
          + (canExpandWhy ? '\n点击展开完整说明' : ''),
        onClick: canExpandWhy ? () => setEvOpen((m) => ({ ...m, [evKey]: !(m[evKey] === true) })) : undefined,
      },
        h('span', { className: 'sw-lc-dot' }, h('span', { className: 'sw-dot ' + dotOfEvent(e) })),
        h('span', { className: 'sw-lc-time sw-ltime', title: when.full }, when.text === '' ? '—' : when.text),
        h('span', { className: 'sw-lc-kind' }, h('span', { className: 'sw-lkind', title: label }, short)),
        h('span', { className: 'sw-lc-unit sw-lunit' },
          h('span', { className: 'sw-lrow-ti', title: String(e.title ?? '') + (e.id != null && e.id !== '' ? '（' + e.id + '）' : '') }, String(e.title ?? '')),
        ),
        h('span', { className: 'sw-lc-res' },
          e.outcome == null || e.outcome === ''
            ? null
            : h('span', { className: 'sw-lbd ' + outcomeTone(e.outcome) }, outcomeText(e.outcome))),
        h('span', { className: 'sw-lc-dur sw-ldur', title: e.ms != null ? String(e.ms) + ' ms' : '' },
          fmtDur(e.ms) === '' ? '—' : fmtDur(e.ms)),
        h('span', { className: 'sw-lc-why sw-lwhy', title: why.full }, why.text),
      ),
      evExpanded
        ? h('div', { className: 'sw-ldet sw-ldet-ev' },
          h('div', { className: 'sw-lwhy-box' },
            h('span', { className: 'sw-lwhy-k' }, '完整说明'),
            h('div', { className: 'sw-lwhy-v' }, why.full),
          ),
        )
        : null,
    )
  }

  /**
   * 警告里的 id → 滚到那一行并高亮（v0.17.9：不再分页，全部节都在同一份数据里，
   * 找不到就是真没了；服务端上限 5000 条）。
   */
  const jumpTo = async (id: string): Promise<void> => {
    setJumpMiss('')
    if (tab !== 'units') setTab('units')
    if (!units.some((x) => x.id === id)) {
      // 刚切页签时 units 还是空：等 fetch 回来由 hitId 的 effect 接着滚，不在这里报"找不到"
      if (loading || data == null) { setHitId(id); return }
      setJumpMiss('没找到 ' + id + '（可能已删除，或超出本次加载的 ' + String(LOG_FETCH_LIMIT) + ' 条）')
      return
    }
    setHitId(id)
  }

  const sum = summaryText(data?.summary)
  const warns = props.warnings ?? []
  const headClass = 'sw-lhead ' + (tab === 'units' ? 'sw-lgrid-units' : 'sw-lgrid-events')

  /**
   * 节页签的行：分组行（章/节/未分组，横跨整行）+ 组内节行（与表头共用 .sw-lgrid-units）。
   * 树序 = 章 → 节 → 节点 id（不再"失败优先"打散；失败数量看顶部摘要条）。
   */
  const treeRows: unknown[] = []
  const walk = (g: LogGroup): void => {
    const opened = logGroupOpen(g, groupOpen)
    treeRows.push(h('div', {
      key: 'g:' + g.id,
      className: 'sw-lgrp' + (g.bad ? ' bad' : ''),
      style: { '--sw-log-lv': String(g.level) },
      title: (g.kind === 'orphan' ? '未分组：父模块找不到的节（不丢行）' : g.title + '（' + g.id + '）')
        + '\n本页 ' + String(g.page) + ' 条 · 整个项目 完成 ' + String(g.done) + '/' + String(g.total)
        + '\n点一下' + (opened ? '折叠这一组' : '展开这一组'),
      onClick: () => toggleGroup(g),
    },
      h('span', { className: 'sw-caret' }, opened ? '▾' : '▸'),
      h('span', { className: 'sw-lgrp-t' }, g.title),
      h('span', { className: 'sw-lgrp-n' }, logGroupCount(g)),
    ))
    if (!opened) return
    for (const u of g.units) treeRows.push(unitRow(u, g.level + 1))
    for (const c of g.groups) walk(c)
  }
  if (tab === 'units') for (const g of tree) walk(g)

  const openAffectedNode = (id: string): void => {
    if (props.onSelectNode != null) props.onSelectNode(id)
    else void jumpTo(id)
  }

  const affDispTitle = (kind: AuditAffected['kind']): string => {
    if (kind === 'content') return '上游版本已更新（不挡合稿，可按需重生成）'
    if (kind === 'missing') return '上游章节不存在或已取消（建议检查依赖）'
    return '生成时上游尚未登记版本，重生成后自动补登基线'
  }

  const affRowEl = (r: AffRow): unknown => {
    const rawNum = props.headingNums?.[r.id]
    const num = typeof rawNum === 'string' ? rawNum.trim() : ''
    const showNum = num !== '' && !r.title.startsWith(num)
    const fullTitle = (showNum ? num + ' ' : '') + r.title
    return h('div', {
      className: 'sw-laff-r click',
      key: r.id + ':' + r.a.upstream,
      title: '点击跳转到「' + fullTitle + '」（' + r.id + '）',
      onClick: () => openAffectedNode(r.id),
    },
      h('span', { className: 'sw-laff-ti', title: fullTitle + '（' + r.id + '）' },
        showNum ? h('span', { className: 'sw-laff-num' }, num) : null,
        r.title,
      ),
      h('span', { className: 'sw-laff-up', title: r.upTitle + '（' + r.a.upstream + '）' }, r.upTitle),
      h('span', { className: 'sw-laff-v' }, verText(r.a.recorded) + ' → ' + verText(r.a.current)),
      h('span', { className: 'sw-laff-d sw-laff-k-' + r.a.kind, title: affDispTitle(r.a.kind) }, r.a.disposition),
      h('span', { className: 'sw-laff-go', 'aria-hidden': 'true' }, '›'),
    )
  }

  return h('div', { className: 'sw-log', ref: rootRef },
    h('div', { className: 'sw-logh' },
      h('div', { className: 'sw-tabs' },
        h('button', { className: tab === 'units' ? 'on' : undefined, onClick: () => pick('units') }, '按节'),
        h('button', { className: tab === 'events' ? 'on' : undefined, onClick: () => pick('events') }, '按时间'),
        // 有记录才出这个页签：数字与主界面蓝色横幅 100% 一致（只计 content/missing 受影响节数 affBlocking）
        affTotalCount === 0
          ? null
          : h('button', {
            className: tab === 'affected' ? 'on' : undefined,
            title: '上游版本已更新或缺失的受影响节数（与主界面横幅口径一致）',
            onClick: () => pick('affected'),
          }, affBlocking > 0 ? '受上游影响 ' + String(affBlocking) : '受上游影响'),
      ),
      tab === 'events'
        ? h('label', { className: 'sw-check', title: '默认只看派工/判定/确认等事件；勾上才把保存类噪声事件也列出来' },
          h('input', {
            type: 'checkbox',
            checked: noise,
            onChange: (e: { target: { checked: boolean } }): void => { setNoise(e.target.checked) },
          }),
          '含保存类事件')
        : null,
      h('span', { className: 'sw-grow' }),
      tab === 'affected' && affTotalCount > 0
        ? h('span', { className: 'sw-logh-tip' }, '点击任意行定位章节')
        : null,
    ),
    tab === 'affected'
      ? null
      : h('div', { className: 'sw-logsum', title: sum.title },
        data == null ? '…' : (sum.text === '' ? '暂无摘要' : sum.text)),
    // 校验警告：0 条时完全不占空间；有警告时采用统一 AlertBanner(tone="warning") 简洁呈现
    warns.length === 0
      ? null
      : h(AlertBanner, {
        tone: 'warning',
        title: '校验警告 ' + String(warns.length) + ' 条',
        highlight: warnHl,
        className: 'sw-lwarn',
        boxRef: warnRef,
      },
        ...warns.map((w, i) => {
          const ids = warningIds(w)
          return h('div', { className: 'sw-lwarn-i' + (warnHl ? ' hl' : ''), key: String(i) },
            '· ' + (ids.length > 0 ? warningHead(w) : w),
            ids.length === 0 ? null : h('div', { className: 'sw-lwarn-ids' },
              ...ids.map((id) => h('button', {
                key: id,
                className: 'sw-lwarn-id',
                title: '跳到 ' + labelOf(id) + '（' + id + '）',
                onClick: () => { void jumpTo(id) },
              }, labelOf(id))),
            ),
          )
        }),
        jumpMiss === '' ? null : h('div', { className: 'sw-lwarn-gap' }, jumpMiss),
      ),
    h('div', { className: 'sw-logbody' },
      tab === 'affected'
        ? (affTotalCount === 0
          ? h('div', { className: 'sw-empty' }, '没有受影响记录：每节生成时记下的上游版本都还对得上')
          : h('div', null,
            affChangedRows.length === 0
              ? (unregOpen && affUnregRows.length > 0
                ? null
                : h('div', { className: 'sw-empty' }, '当前没有上游发生实质变更的节'))
              : h('div', null,
                h('div', { className: 'sw-laff-h' },
                  h('span', { key: 'a1' }, '受影响章节'),
                  h('span', { key: 'a2' }, '上游章节'),
                  h('span', { key: 'a3', title: '生成这一节时记下的上游版本 → 上游现在的版本' }, '记录 → 现在'),
                  h('span', { key: 'a4', style: { textAlign: 'center' } }, '处置'),
                  h('span', { key: 'a5', 'aria-hidden': 'true' }),
                ),
                ...affChangedRows.map(affRowEl),
              ),
            unregOpen && affUnregRows.length > 0
              ? h('div', { className: 'sw-laff-unreg-list' },
                h('div', { className: 'sw-laff-h' },
                  h('span', { key: 'u1' }, '历史基线章节'),
                  h('span', { key: 'u2' }, '上游章节'),
                  h('span', { key: 'u3', title: '生成这一节时尚未登记上游版本 → 上游现在的版本' }, '记录 → 现在'),
                  h('span', { key: 'u4', style: { textAlign: 'center' } }, '处置'),
                  h('span', { key: 'u5', 'aria-hidden': 'true' }),
                ),
                ...affUnregRows.map(affRowEl),
              )
              : null,
          ))
        : err !== ''
          ? h('div', { className: 'sw-lerr' }, '读取运行日志失败：' + err)
          : loading
            ? h('div', { className: 'sw-empty' }, '正在读取…')
            : rows.length === 0
              ? h('div', { className: 'sw-empty' }, tab === 'units' ? '还没有派工记录' : '还没有事件')
              : h('div', null,
                h('div', { className: headClass },
                  ...(tab === 'units'
                    ? [
                      // 6 列，与行同一套列模板：节(1fr) / 状态(64) / 最近结果(54) / 时间(148) / 耗时(46) / 理由(1fr)
                      h('span', { key: 'h2' }, '节'),
                      h('span', { key: 'h3', title: '节状态：待生成 / 生成中 / 待重新生成 / 待确认 / 已确认 / 阻塞 / 已取消' }, '状态'),
                      h('span', { key: 'h4', title: '最近一次派工的结果' }, '最近结果'),
                      h('span', { key: 'h5' }, '时间'),
                      h('span', { key: 'h6', style: { textAlign: 'right' } }, '耗时'),
                      h('span', { key: 'h7', title: '最近一次派工的理由' }, '理由'),
                    ]
                    : [
                      h('span', { key: 'h0' }, ''),
                      h('span', { key: 'h1' }, '时间'),
                      h('span', { key: 'h2' }, '事件'),
                      h('span', { key: 'h3' }, '节'),
                      h('span', { key: 'h4' }, '结果'),
                      h('span', { key: 'h5', style: { textAlign: 'right' } }, '耗时'),
                      h('span', { key: 'h6', title: '判定的理由 / 备注' }, '理由'),
                    ]),
                ),
                tab === 'units'
                  ? h('div', null, ...treeRows)
                  : h('div', null, ...events.map(eventRow)),
              ),
    ),
    // 页脚只报总条数（v0.17.9 去掉了分页：条数多就在上面的 .sw-logbody 里滚）
    h('div', { className: 'sw-pager' },
      h('span', { className: 'sw-pager-n' }, tab === 'units'
        ? '共 ' + String(total) + ' 个节'
        : tab === 'events'
          ? '共 ' + String(total) + ' 条事件'
          : (affChangedRows.length === 0
            ? '暂无上游变更影响'
            : '共 ' + String(affChangedRows.length) + ' 条变更受影响记录')),
      h('span', { className: 'sw-grow' }),
      tab === 'affected'
        ? (affUnregRows.length > 0
          ? h('button', {
            type: 'button',
            className: 'sw-laff-unreg-toggle' + (unregOpen ? ' is-open' : ''),
            'aria-expanded': unregOpen,
            title: '查看生成时上游尚未登记版本的历史基线记录',
            onClick: () => setUnregOpen((v) => !v),
          }, unregOpen ? '收起历史基线 ▴' : '历史基线 (' + String(affUnregRows.length) + ') ▾')
          : null)
        : (truncated
          ? h('span', { className: 'sw-pager-n', title: '服务端一次最多返回 ' + String(LOG_FETCH_LIMIT) + ' 条' },
            '只列出前 ' + String(rows.length) + ' 条，用上面的筛选/页签再缩小范围')
          : null),
    ),
  )
}
