/**
 * 租约（R6）：防重复派工、超时回收。纯函数（只改传入的 Unit），无 IO。
 *
 * 约定：
 *  - `lease.at + lease.ms > now` 才算有效；at 不可解析 / ms 非正数 → 无效（fail-closed）；
 *  - 已有有效租约 → acquire 失败（`已有有效租约`），不覆盖 holder；
 *  - 过期租约可以被新的 acquire 接管；
 *  - reclaim 只回收 `generating`（doing 非 review）且租约无效的单元 → `to-write`（planned，不置 paused）；
 *  - `release` 清 owner/lease，状态不动（由调用方按状态机决定回哪）。
 */

import type { Lease, Unit } from './schema.js'
import { fromUnit } from './statemachine.js'

export type { Lease }

export interface LeaseOperation {
  ok: boolean
  lease?: Lease
  reason?: string
}

/** 造一份租约（runId 可选，缺省不写） */
export function leaseFor(now: string, ms: number, runId?: string): Lease {
  const lease: Lease = { at: now, ms }
  if (runId !== undefined && runId !== '') lease.runId = runId
  return lease
}

/** 租约是否有效：at 可解析、ms 有限正数、at+ms > now */
export function isLeaseValid(lease: Lease | null | undefined, now: string): boolean {
  if (lease == null) return false
  const at = Date.parse(lease.at)
  const nowMs = Date.parse(now)
  if (!Number.isFinite(at) || !Number.isFinite(nowMs)) return false
  if (typeof lease.ms !== 'number' || !Number.isFinite(lease.ms) || lease.ms <= 0) return false
  return at + lease.ms > nowMs
}

/** 单元当前是否有人持有（owner 非空） */
export function ownerHolds(unit: Unit): boolean {
  return typeof unit.owner === 'string' && unit.owner !== ''
}

/**
 * 申请租约：已有有效租约 → 失败；否则写 owner/lease 并返回新租约。
 * （过期租约视为无主，直接接管。）
 */
export function acquireLease(unit: Unit, owner: string, now: string, ms: number, runId?: string): LeaseOperation {
  if (typeof owner !== 'string' || owner === '') return { ok: false, reason: 'owner 不能为空' }
  if (isLeaseValid(unit.lease, now)) return { ok: false, reason: '已有有效租约' }
  const lease = leaseFor(now, ms, runId)
  unit.owner = owner
  unit.lease = lease
  return { ok: true, lease }
}

/** 续租：没有 owner/lease 不能续；否则从 now 起重新计时（保留 runId） */
export function renewLease(unit: Unit, now: string, ms: number): LeaseOperation {
  if (!ownerHolds(unit) && unit.lease == null) return { ok: false, reason: '没有持有者' }
  const runId = unit.lease?.runId
  const lease = leaseFor(now, ms, runId)
  unit.lease = lease
  return { ok: true, lease }
}

/** 释放租约：清 owner/lease（状态不动） */
export function releaseLease(unit: Unit): LeaseOperation {
  unit.owner = null
  unit.lease = null
  return { ok: true }
}

export interface ReclaimResult {
  reclaimed: boolean
  reason?: string
}

/**
 * 过期回收：只对 `generating`（doing 且 phase≠review）生效。
 *  - 租约仍有效 → 不回收（返回 reason）；
 *  - 租约缺失/过期 → 置 `planned`、清 owner/lease/phase（= to-write，不置 paused）。
 */
export function reclaimIfExpired(unit: Unit, now: string): ReclaimResult {
  if (fromUnit(unit) !== 'generating') return { reclaimed: false, reason: '不是生成中' }
  if (isLeaseValid(unit.lease, now)) return { reclaimed: false, reason: '租约仍有效' }
  unit.status = 'planned'
  unit.phase = undefined
  unit.owner = null
  unit.lease = null
  delete (unit as unknown as { paused?: unknown }).paused
  return { reclaimed: true }
}
