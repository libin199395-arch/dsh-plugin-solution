/**
 * 项目状态机（R6）：R1 六状态 + canceled 终态；板子状态桥接（不改板字段）。
 *
 * 纯函数、无 IO。只描述"状态怎么流转"与"流转回板子时写哪些字段"：
 *  - 失败只提醒、不自动重试：check-fail / review-fail / fail 都回到 `to-write` 并 `paused=true`，
 *    人点"重新生成"（regenerate）才清 paused；
 *  - `to-check` / `to-review` 桥接成 `doing + phase='review'`（板子只有 write/rework/review 三 phase）；
 *  - 非法事件 fail-closed：原状态不变，返回 error。
 */

import type { Phase, NodeStatus, Unit } from './schema.js'

/** R1 六状态（不进 canceled；canceled 是单独终态） */
export const PROJECT_STATES = [
  'to-write',
  'generating',
  'to-check',
  'to-review',
  'to-confirm',
  'confirmed',
] as const
export type ProjectState = (typeof PROJECT_STATES)[number]

/** 板子桥接后的状态：六状态 + canceled */
export type UnitState = ProjectState | 'canceled'

export const STATE_EVENTS = [
  'start',
  'generated',
  'check-pass',
  'check-fail',
  'review-pass',
  'review-fail',
  'confirm',
  'regenerate',
  'fail',
  'cancel',
] as const
export type StateEvent = (typeof STATE_EVENTS)[number]

export interface EventResult {
  state: UnitState
  /** 失败/重新生成时明确写；其它转移不写（undefined） */
  paused?: boolean
  /** 非法事件或已取消再流转 */
  error?: string
}

/** 转移表（定死；改之前先读 docs/交接 §5 R6） */
const TRANSITIONS: Record<ProjectState, Partial<Record<StateEvent, { state: UnitState; paused?: boolean }>>> = {
  'to-write': {
    start: { state: 'generating', paused: false },
  },
  generating: {
    generated: { state: 'to-check' },
    fail: { state: 'to-write', paused: true },
  },
  'to-check': {
    'check-pass': { state: 'to-review' },
    'check-fail': { state: 'to-write', paused: true },
  },
  'to-review': {
    'review-pass': { state: 'to-confirm' },
    'review-fail': { state: 'to-write', paused: true },
  },
  'to-confirm': {
    confirm: { state: 'confirmed' },
  },
  confirmed: {},
}

/**
 * 应用一个状态事件。
 *  - `regenerate` 对除 canceled 外的所有状态有效 → `to-write`（清 paused）；
 *  - `cancel` 对除 canceled 外的所有状态有效 → `canceled`；
 *  - 其它按 TRANSITIONS；非法事件原状态返回 + error。
 */
export function applyEvent(state: UnitState, event: StateEvent): EventResult {
  if (state === 'canceled') return { state, error: '已取消，不能再流转' }
  if (event === 'cancel') return { state: 'canceled', paused: false }
  if (event === 'regenerate') return { state: 'to-write', paused: false }
  const rule = TRANSITIONS[state][event]
  if (rule === undefined) return { state, error: '非法状态转移：' + state + ' --' + event + '-->' }
  const result: EventResult = { state: rule.state }
  if (rule.paused !== undefined) result.paused = rule.paused
  return result
}

/** 事件后的状态；非法事件返回 null（不抛） */
export function nextStateOf(state: UnitState, event: StateEvent): UnitState | null {
  const result = applyEvent(state, event)
  return result.error === undefined ? result.state : null
}

/** confirmed / canceled 是终态 */
export function isTerminal(state: UnitState): boolean {
  return state === 'confirmed' || state === 'canceled'
}

/**
 * 下游能不能开工：看**有没有内容**，不看人签没签（R12）。
 *
 * `done`（含未确认 = to-confirm）已经有产物，下游就能读它继续写；
 * 确认/打回只是人的质检动作：确认 = 收卷，打回 = 重写这一节（下游随之"受影响"）。
 * 挡下游的只有"还没内容"的档：to-write / generating / to-check / to-review。
 */
export function blocksDownstream(state: UnitState): boolean {
  return !isTerminal(state) && state !== 'to-confirm'
}

/** 板子 → 状态（桥接，不改板字段） */
export function fromUnit(unit: Unit): UnitState {
  if (unit.status === 'canceled') return 'canceled'
  if (unit.status === 'planned' || unit.status === 'ready' || unit.status === 'blocked') return 'to-write'
  if (unit.status === 'doing') return unit.phase === 'review' ? 'to-review' : 'generating'
  if (unit.status === 'done') return unit.confirmed === true ? 'confirmed' : 'to-confirm'
  return 'to-write'
}

/** 状态 → 板子补丁（status / phase / confirmed；只写这几个字段） */
export interface BoardStatePatch {
  status: NodeStatus
  phase?: Phase | undefined
  confirmed?: boolean
}

/**
 * 反向桥接：状态 → 板子补丁。
 * `to-write` + paused=true → `blocked`（暂停）；否则 `planned`。
 * `to-check` / `to-review` 都写 `doing + phase='review'`（板子的 review 阶段）。
 */
export function toBoardPatch(state: UnitState, paused = false): BoardStatePatch {
  switch (state) {
    case 'to-write':
      return { status: paused ? 'blocked' : 'planned', phase: undefined, confirmed: false }
    case 'generating':
      return { status: 'doing', phase: 'write', confirmed: false }
    case 'to-check':
    case 'to-review':
      return { status: 'doing', phase: 'review', confirmed: false }
    case 'to-confirm':
      return { status: 'done', phase: undefined, confirmed: false }
    case 'confirmed':
      return { status: 'done', phase: undefined, confirmed: true }
    case 'canceled':
      return { status: 'canceled', phase: undefined }
  }
}

/** 板子上是否处于"失败暂停"（blocked 是 live 板的暂停表示） */
export function isUnitPaused(unit: Unit): boolean {
  return unit.status === 'blocked' || (unit as unknown as { paused?: unknown }).paused === true
}
