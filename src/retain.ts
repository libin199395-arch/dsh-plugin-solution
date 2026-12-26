/**
 * 留底与依赖指纹（R5，纯函数，无 IO）。
 *
 * 两件事：
 *  1. `upstreamRefsOf(board, deps)`：生成某节前，按 `node.deps` 抄下上游"哪一节、哪一版、什么指纹"；
 *     上游没有版本链（历史板/还没归档）时记 `n=0` / `sha1=''`，表示"未登记版本"。
 *  2. `affectedUnits(board)`：按记下的 `outputVersion.upstream` 与上游**当前**版本比对，
 *     列出受影响的节与处置（重新生成 / 修依赖 / 人确认）。
 *
 * 口径：
 *  - `outputVersion.upstream` 为空/缺省 = 没登记过依赖指纹 → 不列（旧数据零变化）；
 *  - 上游节点不存在或已取消 → `missing` / 「修依赖」；
 *  - 记下的 `n=0` → `unregistered` / 「人确认」（当时上游就没有登记版本，不能自动判内容变了）；
 *  - 记下的 n/sha1 与上游当前指针不同（或上游现在没有版本）→ `content` / 「重新生成」；
 *  - 相同 → 不列。
 */

import { isDeliverableNode, type Board, type Unit, type UpstreamRef } from './schema.js'

/** 受影响的一条：哪一节、哪个上游、记了什么、现在是什么、怎么处置 */
export interface AffectedUnit {
  /** 下游节 id（板内 node.id） */
  id: string
  /** 上游节 id */
  upstream: string
  /** 生成时记下的上游版本 */
  recorded: UpstreamRef
  /** 上游当前版本指针；上游不存在/无版本时 null */
  current: { n: number; sha1: string } | null
  kind: 'content' | 'missing' | 'unregistered'
  disposition: '重新生成' | '修依赖' | '人确认'
}

const isRecord = (x: unknown): x is Record<string, unknown> =>
  typeof x === 'object' && x !== null && !Array.isArray(x)

function refsOf(node: Unit): UpstreamRef[] {
  const raw = node.outputVersion?.upstream
  if (!Array.isArray(raw)) return []
  const out: UpstreamRef[] = []
  for (const item of raw) {
    if (!isRecord(item)) continue
    if (typeof item.id !== 'string' || item.id === '') continue
    if (typeof item.n !== 'number' || !Number.isInteger(item.n) || item.n < 0) continue
    if (typeof item.sha1 !== 'string') continue
    out.push({ id: item.id, n: item.n, sha1: item.sha1 })
  }
  return out
}

/**
 * 按 `node.deps`（节 id）构造上游指纹：
 *  - 上游有 `outputVersion` → `{id, n, sha1}`；
 *  - 没有版本链 → `{id, n:0, sha1:''}`（未登记，不编版本）；
 *  - 悬空依赖也保留一条（n=0），交给 affectedUnits 报 `missing`；
 *  - 同一 id 只记第一条，顺序与 deps 一致。
 */
export function upstreamRefsOf(board: Board, deps: readonly string[]): UpstreamRef[] {
  const byId = new Map<string, Unit>()
  for (const node of board.nodes) if (!byId.has(node.id)) byId.set(node.id, node)
  const out: UpstreamRef[] = []
  const seen = new Set<string>()
  for (const dep of deps) {
    if (typeof dep !== 'string' || dep === '' || seen.has(dep)) continue
    seen.add(dep)
    const upstream = byId.get(dep)
    out.push({
      id: dep,
      n: upstream?.outputVersion?.n ?? 0,
      sha1: upstream?.outputVersion?.sha1 ?? '',
    })
  }
  return out
}

/**
 * 受影响的下游节：按 `outputVersion.upstream` 与上游当前版本比对。
 * 顺序：板内节点顺序 → 每个节点记录的 upstream 顺序；同一节可能因多个上游产生多条。
 */
export function affectedUnits(board: Board): AffectedUnit[] {
  const byId = new Map<string, Unit>()
  for (const node of board.nodes) if (!byId.has(node.id)) byId.set(node.id, node)
  const out: AffectedUnit[] = []

  for (const node of board.nodes) {
    if (node.status === 'canceled') continue
    if (isDeliverableNode(board.nodes, node)) continue
    const refs = refsOf(node)
    if (refs.length === 0) continue
    for (const recorded of refs) {
      const upstream = byId.get(recorded.id)
      if (upstream === undefined || upstream.status === 'canceled') {
        out.push({
          id: node.id,
          upstream: recorded.id,
          recorded,
          current: null,
          kind: 'missing',
          disposition: '修依赖',
        })
        continue
      }
      const current = upstream.outputVersion !== undefined
        ? { n: upstream.outputVersion.n, sha1: upstream.outputVersion.sha1 }
        : null
      if (recorded.n === 0) {
        out.push({
          id: node.id,
          upstream: recorded.id,
          recorded,
          current,
          kind: 'unregistered',
          disposition: '人确认',
        })
        continue
      }
      if (current === null || current.n !== recorded.n || current.sha1 !== recorded.sha1) {
        out.push({
          id: node.id,
          upstream: recorded.id,
          recorded,
          current,
          kind: 'content',
          disposition: '重新生成',
        })
      }
    }
  }
  return out
}

/** 有没有受影响的下游节（test/retain.mjs 与合稿前置用） */
export function hasAffected(board: Board): boolean {
  return affectedUnits(board).length > 0
}
