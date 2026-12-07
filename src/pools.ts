/**
 * 调度四池（R6）：生成池 / 脚本池 / 审核池 / 人工队列。纯函数、无 IO。
 *
 * 取舍：
 *  - 只从 `to-write`（且未暂停、无有效租约、依赖全部了结）里取生成/脚本/人工候选；
 *    `to-check` 进脚本池（跑检查脚本）；`to-review` 进审核池；`to-confirm` 进人工队列；
 *  - **不看 `unit.batch`**：batch 已移出场景，调度按依赖与池容量决定；
 *  - 依赖"了结"只看 confirmed / canceled；`done` 未确认（to-confirm）仍挡下游；
 *  - 生成池受 `params.generate - running.generating` 限制（V1.0 起没有 `maxPerWave`）；
 *    审核池受 `params.audit - running.auditing` 限制；脚本池/人工队列不占 agent 名额；
 *  - 被容量/依赖/租约/暂停挡住的进 `blocked` 并给原因；纯函数，不改入参。
 */

import { isDeliverableNode, type Board, type Unit } from './schema.js'
import type { DispatchParams } from './dispatch.js'
import { resolveNodeType, type NodeTypeState } from './nodetype.js'
import { blocksDownstream, fromUnit, isUnitPaused, type UnitState } from './statemachine.js'
import { isLeaseValid } from './lease.js'

export type PoolId = 'generate' | 'script' | 'audit' | 'human'

/** 节点类型 → 池子：text/figure=生成；script=脚本；form/manual/undefined=人工 */
export function poolOfUnit(_unit: Unit, nodeType: NodeTypeState): PoolId {
  if (nodeType === 'script') return 'script'
  if (nodeType === 'form' || nodeType === 'manual' || nodeType === 'undefined') return 'human'
  return 'generate'
}

export interface DispatchRunning {
  /** 正在生成（占生成池名额） */
  generating?: string[]
  /** 正在审核（占审核池名额） */
  auditing?: string[]
}

export interface DispatchPlanInput {
  board: Board
  params: DispatchParams
  now: string
  running?: DispatchRunning
}

export interface BlockedUnit {
  id: string
  reason: string
}

export interface DispatchStats {
  toWrite: number
  generating: number
  toCheck: number
  toReview: number
  toConfirm: number
  confirmed: number
  paused: number
}

export interface DispatchPlan {
  generate: string[]
  script: string[]
  audit: string[]
  human: string[]
  blocked: BlockedUnit[]
  stats: DispatchStats
}

/** 依赖深度：没依赖=0；记忆化 + 活动递归栈 visiting（修菱形 DAG 算错深度，成环/过深截断） */
function depthOf(
  unit: Unit,
  byId: ReadonlyMap<string, Unit>,
  memo: Map<string, number> = new Map(),
  visiting: Set<string> = new Set(),
): number {
  const cached = memo.get(unit.id)
  if (cached !== undefined) return cached
  if (visiting.has(unit.id) || visiting.size > 100) return 0
  visiting.add(unit.id)
  const deps = (unit.deps ?? []).map((id) => byId.get(id)).filter((x): x is Unit => x != null)
  let d = 0
  for (const dep of deps) {
    const sub = depthOf(dep, byId, memo, visiting)
    if (sub + 1 > d) d = sub + 1
  }
  visiting.delete(unit.id)
  memo.set(unit.id, d)
  return d
}

const byDepthThenId = (byId: ReadonlyMap<string, Unit>) => {
  const memo = new Map<string, number>()
  return (a: Unit, b: Unit): number =>
    depthOf(a, byId, memo) - depthOf(b, byId, memo) || a.id.localeCompare(b.id, 'zh-Hans-CN')
}

/**
 * 依赖里还没了结的节 id（R12：`done` 有内容就算 settled，不等人签；只有还没内容的档、悬空才算没 settled）。
 * 口径唯一来源是 `statemachine.blocksDownstream`。
 */
function unresolvedDeps(unit: Unit, byId: ReadonlyMap<string, Unit>): string[] {
  const out: string[] = []
  for (const dep of unit.deps ?? []) {
    const target = byId.get(dep)
    if (target == null || blocksDownstream(fromUnit(target))) out.push(dep)
  }
  return out
}

/**
 * 计算一波调度计划（只读板子）。
 *
 * 真实板（R6 时点）预期：generate=["q10"]；script/audit/human 空；blocked 147 条（依赖未完成）。
 */
export function planDispatch(input: DispatchPlanInput): DispatchPlan {
  const { board, params, now } = input
  const running = input.running ?? {}
  const runningGenerating = new Set(running.generating ?? [])
  const runningAuditing = new Set(running.auditing ?? [])

  const byId = new Map<string, Unit>()
  for (const node of board.nodes) if (!byId.has(node.id)) byId.set(node.id, node)
  const tasks = board.nodes.filter((node) => node.type === 'task' && !isDeliverableNode(board.nodes, node))
  const sort = byDepthThenId(byId)

  const stats: DispatchStats = {
    toWrite: 0, generating: 0, toCheck: 0, toReview: 0, toConfirm: 0, confirmed: 0, paused: 0,
  }
  const stateOf = new Map<string, UnitState>()
  for (const unit of tasks) {
    const state = fromUnit(unit)
    stateOf.set(unit.id, state)
    if (state === 'to-write') stats.toWrite += 1
    else if (state === 'generating') stats.generating += 1
    else if (state === 'to-check') stats.toCheck += 1
    else if (state === 'to-review') stats.toReview += 1
    else if (state === 'to-confirm') stats.toConfirm += 1
    else if (state === 'confirmed') stats.confirmed += 1
    if (isUnitPaused(unit)) stats.paused += 1
  }

  const blocked: BlockedUnit[] = []
  const readyGenerate: Unit[] = []
  const readyScript: Unit[] = []
  const readyHuman: Unit[] = []
  const auditReady: Unit[] = []

  for (const unit of tasks) {
    const state = stateOf.get(unit.id) as UnitState
    if (state === 'to-review') {
      auditReady.push(unit)
      continue
    }
    if (state === 'to-confirm') {
      readyHuman.push(unit)
      continue
    }
    if (state !== 'to-write') continue // generating / to-check / confirmed / canceled 不进池

    if (runningGenerating.has(unit.id) || runningAuditing.has(unit.id)) {
      blocked.push({ id: unit.id, reason: '已在运行（避免重复派工）' })
      continue
    }
    if (isUnitPaused(unit)) {
      blocked.push({ id: unit.id, reason: '已暂停（失败只提醒，等待人重新生成）' })
      continue
    }
    if (isLeaseValid(unit.lease, now)) {
      blocked.push({ id: unit.id, reason: '已有有效租约' })
      continue
    }
    const unresolved = unresolvedDeps(unit, byId)
    if (unresolved.length > 0) {
      blocked.push({ id: unit.id, reason: '依赖未完成：' + unresolved.join('、') })
      continue
    }
    if ((unit.output ?? '') === '') {
      blocked.push({ id: unit.id, reason: '缺产物路径（output）' })
      continue
    }

    const type = resolveNodeType(unit)
    const pool = poolOfUnit(unit, type)
    if (pool === 'generate') readyGenerate.push(unit)
    else if (pool === 'script') readyScript.push(unit)
    else readyHuman.push(unit)
  }

  readyGenerate.sort(sort)
  readyScript.sort(sort)
  auditReady.sort(sort)
  readyHuman.sort(sort)

  // 生成池：只受 slots.write（params.generate）与在跑数限制（V1.0 起没有"每波额度"）
  const generateCap = Math.max(0, Math.trunc(params.generate) - runningGenerating.size)
  const generate: string[] = []
  for (const unit of readyGenerate) {
    if (generate.length < generateCap) generate.push(unit.id)
    else blocked.push({ id: unit.id, reason: '生成池已满（并发 ' + String(generateCap) + '）' })
  }

  // 脚本池：全部就绪脚本（to-write + script 类型），不占 agent 名额、不设上限。
  // to-check 是内部瞬态（live 板没有独立桥接，见 docs/调度四池与状态机.md §2），
  // 检查脚本由结算链路跑（R3），不在这里重复排。
  const script = readyScript.map((unit) => unit.id)

  // 审核池：to-review，容量 = params.audit - running.auditing
  const auditCap = Math.max(0, Math.trunc(params.audit) - runningAuditing.size)
  const audit: string[] = []
  for (const unit of auditReady) {
    if (audit.length < auditCap) audit.push(unit.id)
    else blocked.push({ id: unit.id, reason: '审核池已满（并发 ' + String(auditCap) + '）' })
  }

  // 人工队列：to-confirm + human 类型且 to-write（不占并发）
  const human = readyHuman.map((unit) => unit.id)

  return { generate, script, audit, human, blocked, stats }
}
