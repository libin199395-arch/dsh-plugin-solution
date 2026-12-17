/**
 * 项目级「依赖配置」纯函数引擎（零 React / DOM / Node 依赖）。
 *
 * 供 ProjectDepsModal 交互与真实行为单测共同复用：
 * - buildMergedDepsMap：叠加未保存草稿生成全图依赖邻接表
 * - wouldCreateDepCycle：全图 BFS 实时判环
 * - computeReverseDependents：反向查询下游依赖节点
 * - computeDepWavesPreview：Kahn 拓扑分层计算并行开工波次（含残环安全兜底）
 * - diffProjectDepsDraft：仅提取有实质改动的节点列表
 * - applyChapterBatchDep：整章批量增删依赖（自动跳过自身、已包含与成环项）
 */

export interface DepsNodeLike {
  id: string
  deps?: readonly string[]
  status?: string
}

export interface DepWaveGroup {
  wave: number
  nodeIds: string[]
}

export interface ChapterBatchDepResult {
  nextDraft: Record<string, string[]>
  added: string[]
  removed: string[]
  skippedCycle: string[]
  skippedExisting: string[]
}

function normalizeDepsList(raw: readonly string[] | undefined): string[] {
  if (!Array.isArray(raw) || raw.length === 0) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of raw) {
    const id = typeof item === 'string' ? item.trim() : String(item ?? '').trim()
    if (id === '' || seen.has(id)) continue
    seen.add(id)
    out.push(id)
  }
  return out
}

function sameDepSet(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false
  const setB = new Set(b)
  for (const x of a) {
    if (!setB.has(x)) return false
  }
  return true
}

/**
 * 基于项目非取消任务节点与未保存草稿构建全图依赖邻接表 Map<unitId, deps[]>。
 */
export function buildMergedDepsMap(
  nodes: readonly DepsNodeLike[],
  draftDepsById: Readonly<Record<string, readonly string[]>>,
): Map<string, string[]> {
  const map = new Map<string, string[]>()
  for (const n of nodes) {
    if (n == null || typeof n.id !== 'string' || n.id === '') continue
    if (n.status === 'canceled') continue
    const hasDraft = Object.prototype.hasOwnProperty.call(draftDepsById, n.id)
    const raw = hasDraft ? draftDepsById[n.id] : n.deps
    map.set(n.id, normalizeDepsList(raw))
  }
  return map
}

/**
 * 基于全图草稿邻接表 BFS 判定把 candidateDepId 加入 targetId 的前置依赖后是否成环。
 * 成环条件：candidateDepId === targetId，或从 candidateDepId 沿上游依赖可达 targetId。
 */
export function wouldCreateDepCycle(
  targetId: string,
  candidateDepId: string,
  mergedDepsMap: ReadonlyMap<string, readonly string[]>,
): boolean {
  const target = targetId.trim()
  const cand = candidateDepId.trim()
  if (target === '' || cand === '') return false
  if (cand === target) return true

  const visited = new Set<string>()
  const queue: string[] = [cand]
  let head = 0
  while (head < queue.length) {
    const cur = queue[head++]
    if (cur === target) return true
    if (visited.has(cur)) continue
    visited.add(cur)
    const upstream = mergedDepsMap.get(cur)
    if (upstream == null) continue
    for (const d of upstream) {
      if (d === target) return true
      if (!visited.has(d)) queue.push(d)
    }
  }
  return false
}

/**
 * 返回当前依赖 targetId 的全部下游节点 ID 列表（按 mergedDepsMap 顺序）。
 */
export function computeReverseDependents(
  targetId: string,
  mergedDepsMap: ReadonlyMap<string, readonly string[]>,
): string[] {
  const target = targetId.trim()
  if (target === '') return []
  const out: string[] = []
  for (const [id, deps] of mergedDepsMap.entries()) {
    if (id === target) continue
    if (deps.includes(target)) out.push(id)
  }
  return out
}

/**
 * 基于 Kahn 拓扑分层算法实时计算开工并行波次：
 * - 第 1 波：无图内上游依赖，可最先并行开工；
 * - 后续波次：上游全部归入前序波次后入队；
 * - 若历史数据残留环路，则将无法解开的剩余节点安全归入末尾兜底组，绝不死循环。
 */
export function computeDepWavesPreview(
  nodes: readonly DepsNodeLike[],
  mergedDepsMap: ReadonlyMap<string, readonly string[]>,
): DepWaveGroup[] {
  const activeIds: string[] = []
  const activeSet = new Set<string>()
  for (const n of nodes) {
    if (n == null || typeof n.id !== 'string' || n.id === '') continue
    if (n.status === 'canceled') continue
    if (activeSet.has(n.id)) continue
    activeSet.add(n.id)
    activeIds.push(n.id)
  }
  if (activeIds.length === 0) return []

  const inDegree = new Map<string, number>()
  const dependents = new Map<string, string[]>()
  for (const id of activeIds) {
    inDegree.set(id, 0)
    dependents.set(id, [])
  }

  for (const id of activeIds) {
    const rawDeps = mergedDepsMap.get(id) ?? []
    const validDeps = normalizeDepsList(rawDeps).filter((d) => activeSet.has(d))
    inDegree.set(id, validDeps.length)
    for (const d of validDeps) {
      dependents.get(d)?.push(id)
    }
  }

  const remaining = new Set<string>(activeIds)
  const waves: DepWaveGroup[] = []
  let waveNum = 1

  while (remaining.size > 0) {
    const ready: string[] = []
    for (const id of activeIds) {
      if (remaining.has(id) && (inDegree.get(id) ?? 0) === 0) {
        ready.push(id)
      }
    }

    if (ready.length === 0) {
      // 历史残留环路安全兜底：剩余节点一次性归入末波，绝不死循环
      const fallback = activeIds.filter((id) => remaining.has(id))
      waves.push({ wave: waveNum, nodeIds: fallback })
      break
    }

    waves.push({ wave: waveNum, nodeIds: ready })
    for (const id of ready) {
      remaining.delete(id)
      for (const down of dependents.get(id) ?? []) {
        if (!remaining.has(down)) continue
        inDegree.set(down, Math.max(0, (inDegree.get(down) ?? 1) - 1))
      }
    }
    waveNum += 1
  }

  return waves
}

/**
 * 仅输出相对初始基线有实质改动的节点列表（改完又改回原值不计脏）。
 */
export function diffProjectDepsDraft(
  nodes: readonly DepsNodeLike[],
  draftDepsById: Readonly<Record<string, readonly string[]>>,
): Array<{ id: string; deps: string[] }> {
  const diff: Array<{ id: string; deps: string[] }> = []
  for (const n of nodes) {
    if (n == null || typeof n.id !== 'string' || n.id === '') continue
    if (n.status === 'canceled') continue
    if (!Object.prototype.hasOwnProperty.call(draftDepsById, n.id)) continue
    const orig = normalizeDepsList(n.deps)
    const next = normalizeDepsList(draftDepsById[n.id])
    if (sameDepSet(orig, next)) continue
    diff.push({ id: n.id, deps: next })
  }
  return diff
}

/**
 * 为指定章下全部有效子节批量添加或移除某个上游依赖：
 * - 添加时自动跳过自身、已包含及会成环的节点；
 * - 移除时仅修改原本包含该依赖的节点；
 * - 返回新的草稿字典（不原地污染输入对象）及逐项统计清单。
 */
export function applyChapterBatchDep(
  chapterTaskIds: readonly string[],
  depId: string,
  action: 'add' | 'remove',
  mergedDepsMap: ReadonlyMap<string, readonly string[]>,
  draftDepsById: Readonly<Record<string, readonly string[]>>,
): ChapterBatchDepResult {
  const nextDraft: Record<string, string[]> = {}
  for (const [k, v] of Object.entries(draftDepsById)) {
    nextDraft[k] = normalizeDepsList(v)
  }

  const workingMap = new Map<string, string[]>()
  for (const [k, v] of mergedDepsMap.entries()) {
    workingMap.set(k, normalizeDepsList(v))
  }

  const cleanDep = depId.trim()
  const added: string[] = []
  const removed: string[] = []
  const skippedCycle: string[] = []
  const skippedExisting: string[] = []

  if (cleanDep === '') {
    return { nextDraft, added, removed, skippedCycle, skippedExisting }
  }

  const uniqueTargets = normalizeDepsList(chapterTaskIds)
  for (const tid of uniqueTargets) {
    const cur = workingMap.get(tid) ?? normalizeDepsList(nextDraft[tid])
    if (action === 'add') {
      if (tid === cleanDep) continue
      if (cur.includes(cleanDep)) {
        skippedExisting.push(tid)
        continue
      }
      if (wouldCreateDepCycle(tid, cleanDep, workingMap)) {
        skippedCycle.push(tid)
        continue
      }
      const updated = [...cur, cleanDep]
      nextDraft[tid] = updated
      workingMap.set(tid, updated)
      added.push(tid)
    } else {
      if (!cur.includes(cleanDep)) continue
      const updated = cur.filter((d) => d !== cleanDep)
      nextDraft[tid] = updated
      workingMap.set(tid, updated)
      removed.push(tid)
    }
  }

  return { nextDraft, added, removed, skippedCycle, skippedExisting }
}
