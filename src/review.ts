/**
 * 人审：确认 / 打回 / 回收 —— 纯内存逻辑。
 *
 * 规则来源：REQ §5.4（唯一权威）。这里只做状态与证据的搬运，不碰路由、不碰宿主服务、不落盘。
 *
 * 约定（别改）：
 *  1. 入参和出参都是内存里的 Board：直接改 `board.nodes`，由调用方决定何时落盘。
 *  2. 无 I/O、无随机、无模块级可变状态；时间可注入（now），缺省才读当前时钟。
 *  3. `done` 只代表机器判过，`confirmed` 才是人签过 —— 两者不能互相代替。
 *  4. 「生成节 vs 人工节点/门」按 `nodetype.resolveNodeType` 判定（唯一口径）：
 *     form / manual / 未定义算人工，text / figure / script 算生成类；理由见 isHumanNode。
 */

import { hasFreezeEvidence, isFormUnit, isScriptedUnit, type Board, type Reject, type Unit, type UnitSnapshot } from './schema.js'
import { resolveNodeType } from './nodetype.js'

/** 一个没被处理的 id 及原因（面板与日志直接展示给人看）。 */
export interface ReviewSkip {
  id: string
  reason: string
}

/** 三个函数统一的返回：动过的 id 与没动的原因。 */
export interface ReviewResult {
  changed: string[]
  skipped: ReviewSkip[]
}

export interface SignOptions {
  note?: string
  now?: string
  /** 确认人（留底的 by 用；缺省由调用方给 human） */
  by?: string
  /**
   * R5 留底：id → 确认时自动保存的当前内容快照。
   * 只对**实际确认**的节点写入；缺省/该 id 没有快照 = 不写 retain，不影响确认。
   */
  retainBy?: Record<string, UnitSnapshot>
}

export interface RejectOptions {
  now?: string
  by?: string
}

/** 当前 ISO 时间：注入了就用注入值，保证测试可复现。 */
function stampOf(now?: string): string {
  return now ?? new Date().toISOString()
}

/** 同一批 id 里重复出现的只处理一次（重复确认会给出一条假的「已经签过」）。 */
function uniqueIds(ids: string[]): string[] {
  return [...new Set(ids)]
}

function findUnit(board: Board, id: string): Unit | undefined {
  return board.nodes.find((n) => n.id === id)
}

/**
 * 生成节还是人工节点/门？
 *
 * 唯一口径是 `nodetype.resolveNodeType`（表单优先、fixed+cmd 脚本、generated 生成、空 mode 未定义）：
 *  - form / manual / undefined → 人工（`undefined` = 未定义，不派工，也不按生成节救）；
 *  - text / figure / script → 生成类（脚本段可重跑，见 rejectUnits 的 B2）。
 * waitsHuman 只是类型判定派生出来的派工开关（schema.applyCardModes 维护），
 * 「mode 未写看 waitsHuman」的旧兜底已由「空 mode = undefined = 人工」覆盖，不再单独读它。
 */
function isHumanNode(n: Unit): boolean {
  const type = resolveNodeType(n)
  return type === 'form' || type === 'manual' || type === 'undefined'
}

/** 打回理由存进 lastReject 的副本：每个节点各一份，调用方事后改数组也不会串味。 */
function rejectOf(at: string, by: string, reasons: string[]): Reject {
  return { at, by, level: 'human', reasons: [...reasons] }
}

/**
 * 确认：人看过当前节点（或决定按现状/留空收卷），认定可参与合稿。
 *
 *  - 只收 task；模块是不收卷的容器（`模块不收卷`）。
 *  - 仅拦截 `canceled`（已取消）与 `doing`（正在生成中，等跑完再确认）；
 *    放开 `planned` / `blocked` / `done` 节点，允许人工直接接管确认（无需先跑生成）。
 *  - 已经 signed 且没有待重确认（reconfirm 为空/none）→ `已经签过`，避免重复追加证据。
 *  - 通过：confirmed=true、reconfirm='none'、evidence 追加一条 { note }、updatedAt=now。
 */
export function signUnits(board: Board, ids: string[], opts: SignOptions = {}): ReviewResult {
  const changed: string[] = []
  const skipped: ReviewSkip[] = []
  if (ids.length === 0) return { changed, skipped }

  const at = stampOf(opts.now)
  // 缺省证据固定带日期，事后对账不用去翻日志；显式 note 原样入库。
  const note = opts.note != null && opts.note !== '' ? opts.note : '人工确认 · ' + at.slice(0, 10)

  for (const id of uniqueIds(ids)) {
    const n = findUnit(board, id)
    if (n == null) {
      skipped.push({ id, reason: '节点不存在' })
      continue
    }
    if (n.type !== 'task') {
      skipped.push({ id, reason: '模块不收卷' })
      continue
    }
    if (n.status === 'canceled') {
      skipped.push({ id, reason: '已取消，不能确认' })
      continue
    }
    if (n.status === 'doing') {
      skipped.push({ id, reason: '正在生成中，等跑完再确认' })
      continue
    }
    if (n.confirmed === true && (n.reconfirm == null || n.reconfirm === 'none')) {
      skipped.push({ id, reason: '已经签过' })
      continue
    }
    n.confirmed = true
    n.reconfirm = 'none'
    // R5 留底：确认时自动保存当前内容快照（路由已经读好文件算好 sha1/bytes）；
    // 没有快照（文件读不到/历史节点）就不写，确认照常，不阻塞。
    const retain = opts.retainBy?.[id]
    if (retain !== undefined) n.retain = { ...retain, by: opts.by ?? retain.by ?? 'human' }
    // 确认 = 锁定**当前这一版**（v0.21.0）：之后内容一变（新版本）就清空，重生成必须重新确认。
    // 没有版本链的历史节点（outputVersion 缺省）不编版本号，保持 undefined。
    n.confirmedVersion = n.outputVersion?.n
    n.evidence = [...(Array.isArray(n.evidence) ? n.evidence : []), { note }]
    n.updatedAt = at
    changed.push(id)
  }
  return { changed, skipped }
}

/**
 * 打回：人判定产物不合格，退回重做。
 *
 * 三种落法（§5.4），区别在「重做谁」：
 *  - 生成节：退回写手重写 → planned + phase=rework + reconfirm='content'，
 *    并且 **attempts 归零**（人打回不该吃掉自动重试次数，否则改两轮就撞上限）；
 *  - 脚本段（fixed + cmd，B2）：服务端脚本能重跑，同样走 planned + rework + attempts=0，
 *    **不能走 blocked** —— 一次脚本失败会被永久判死（旧实现就是这么卡住的）；
 *  - 人工节点/门：写手救不了，只能等人重给值/重填 → blocked，理由写进 note。
 * 三路都清 owner/lease（原来的租约属于上一轮，不能顺手替新工作占坑）。
 * 已取消的不复活，直接跳过；原因数组为空是调用方违约，当场抛错而不是静默退化成「空理由打回」。
 */
export function rejectUnits(board: Board, ids: string[], reasons: string[], opts: RejectOptions = {}): ReviewResult {
  const changed: string[] = []
  const skipped: ReviewSkip[] = []
  const list = Array.isArray(reasons) ? reasons : []
  if (list.length === 0 || list.every((r) => String(r).trim() === '')) throw new Error('reasons 不能为空')

  const at = stampOf(opts.now)
  const by = opts.by ?? 'human'

  for (const id of uniqueIds(ids)) {
    const n = findUnit(board, id)
    if (n == null) {
      skipped.push({ id, reason: '节点不存在' })
      continue
    }
    if (n.type !== 'task') {
      skipped.push({ id, reason: '模块不处理' })
      continue
    }
    if (n.status === 'canceled') {
      skipped.push({ id, reason: '已取消，不处理' })
      continue
    }
    // B1：正在生成中的节点不许打回 —— 子代理还在写，理由会被随后的结算覆盖、租约被清成"无主"，
    // 结果就是同一产物两个写手（双写）。与 reclaim 的 liveIds 同口径：要停请用「中止」。
    if (n.status === 'doing') {
      skipped.push({ id, reason: '正在生成中，先中止或等结算' })
      continue
    }
    // B2：脚本段不是"人工节点"—— mode 虽然是 fixed，但服务端能重跑，走 planned + rework；
    // 判在 isHumanNode 之前，否则会被当成"写手救不了"永久 blocked。
    if (!isScriptedUnit(n) && isHumanNode(n)) {
      n.status = 'blocked'
      n.note = '打回：' + list.join('；')
      n.confirmed = false
      n.lastReject = rejectOf(at, by, list)
      n.owner = null
      n.lease = null
    } else {
      n.status = 'planned'
      n.phase = 'rework'
      n.lastReject = rejectOf(at, by, list)
      n.reconfirm = 'content'
      n.attempts = 0
      n.confirmed = false
      n.owner = null
      n.lease = null
    }
    // 退回未完成状态时同步清掉非冻结节点的基线指纹，避免触发「未完成却带基线指纹」自检警告；
    // 冻结节点（带 check==='freeze' 证据）保留 baseline，避免触发「有 freeze 证据却没有 baseline」硬校验错误。
    if (!hasFreezeEvidence(n)) delete n.baseline
    changed.push(id)
  }
  return { changed, skipped }
}

/**
 * 回收：把还挂在 doing 的单元收回待办（进程挂了、租约过期、人点了「回收」）。
 *
 * 只动 task 的 doing；attempts **故意不变** —— 回收是环境事故，不算单元自己的失败次数，
 * 否则一次断线就把重试预算吃掉一半。没在跑的单元一个字段都不碰。
 */
/**
 * 回收：把**已经没有人在跑**的 doing 收回待办（进程崩了、断网、超时没结算）。
 *
 * 两个必须跳过的：
 *  1. `opts.liveIds` 里的——本轮真的在跑（driver 持有激活），回收碰它等于"假中止"：
 *     节点显示回待生成，子代理还在写，产出变孤儿。要停下来请用中止。
 *  2. 租约还没过期的——刚派出去就点回收，会把正在写的节点误判成僵死。
 *
 * attempts 故意不变：回收是环境事故，不算节点自己的失败次数。
 */
export function reclaimUnits(
  board: Board,
  opts: { now?: string; liveIds?: string[]; leaseGraceMs?: number; ids?: string[]; ignoreLease?: boolean } = {},
): ReviewResult {
  const atMs = opts.now != null ? Date.parse(opts.now) : Date.now()
  const at = stampOf(opts.now)
  const live = new Set((opts.liveIds ?? []).filter((x) => x !== ''))
  const want = opts.ids != null && opts.ids.length > 0 ? new Set(uniqueIds(opts.ids)) : null
  const ignoreLease = opts.ignoreLease === true
  const grace = opts.leaseGraceMs ?? 0
  const changed: string[] = []
  const skipped: ReviewSkip[] = []
  for (const n of board.nodes) {
    if (n.type !== 'task') continue
    if (n.status !== 'doing') continue
    if (want != null && !want.has(n.id)) continue
    if (live.has(n.id)) {
      skipped.push({ id: n.id, reason: '正在跑（要停下来请用中止）' })
      continue
    }
    if (!ignoreLease) {
      const leaseAt = n.lease?.at != null ? Date.parse(String(n.lease.at)) : NaN
      const leaseMs = typeof n.lease?.ms === 'number' ? n.lease.ms : 0
      if (Number.isFinite(leaseAt) && Number.isFinite(atMs) && leaseAt + leaseMs + grace > atMs) {
        skipped.push({ id: n.id, reason: '租约还没过期（' + Math.max(0, Math.round((leaseAt + leaseMs - atMs) / 1000)) + ' 秒后再说）' })
        continue
      }
    }
    n.status = 'planned'
    n.phase = 'rework'
    n.owner = null
    n.lease = null
    n.updatedAt = at
    changed.push(n.id)
  }
  return { changed, skipped }
}

/**
 * 人工节点批量完成：`waitsHuman=true` 的 task（k##/b##/t## 这类没有卡、本来就不该派写手的节点）
 * 一次性置 `done + confirmed`，让"所有未取消单元已确认"这个合稿前置能真正满足。
 *
 * - 不传 ids = 处理全部符合条件的人工节点；传 ids 只处理点名且符合条件的；
 * - 表单节点（有 form）一律跳过：它必须走 `/unit/form`（写清单 + 落 confirmed），不许从这里绕过；
 * - 只动 `planned` 状态；已完成/已取消/在跑的都跳过并给原因；
 * - 写一条 `{check:'text', ok:true}` 证据（plan-board 的证据门要求 done 必须有证据）。
 */
export function completeHumanUnits(board: Board, ids?: string[], opts: { now?: string; note?: string } = {}): ReviewResult {
  const at = stampOf(opts.now)
  const note = opts.note ?? '人工确认完成'
  const want = ids != null && ids.length > 0 ? new Set(uniqueIds(ids)) : null
  const changed: string[] = []
  const skipped: ReviewSkip[] = []
  for (const n of board.nodes) {
    if (want != null && !want.has(n.id)) continue
    // B3：表单节点必须走表单提交（`/unit/form` 会写《项目信息清单》并落 confirmed）。
    // 从这里批量置 done 等于绕过表单：没有清单也能把 q20 收卷，下游 200 节全解锁。
    if (isFormUnit(n)) {
      if (want != null) skipped.push({ id: n.id, reason: '表单节点请走表单提交' })
      continue
    }
    if (n.type !== 'task') {
      if (want != null && want.has(n.id)) skipped.push({ id: n.id, reason: '模块不收卷' })
      continue
    }
    if (n.waitsHuman !== true) {
      if (want != null) skipped.push({ id: n.id, reason: '不是人工节点（该由写手生成）' })
      continue
    }
    if (n.status !== 'planned') {
      skipped.push({ id: n.id, reason: '状态是 ' + n.status + '，只处理待办' })
      continue
    }
    n.status = 'done'
    n.phase = undefined
    n.confirmed = true
    n.reconfirm = 'none'
    n.owner = null
    n.lease = null
    n.updatedAt = at
    n.evidence = [...(Array.isArray(n.evidence) ? n.evidence : []), { check: 'text', ok: true, at, note }]
    changed.push(n.id)
  }
  return { changed, skipped }
}
