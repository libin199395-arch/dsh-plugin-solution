/**
 * 开工生成范围弹窗纯逻辑（零外部依赖，便于浏览器打包与 Node 原生单测直接导入）：
 *  - 过滤可派工待生成节点（status === 'planned' 且非表单、非人工、非配套材料、非已取消）；
 *  - 递归检测已选节点遗漏的待生成上游依赖（支持多级传递依赖，已完成上游不误报）。
 */

export interface RunnableNodeLike {
  id: string
  title: string
  status?: string
  human?: boolean
  form?: unknown
  deliverable?: boolean
  deps?: readonly string[]
  readonly boardOrder?: number
}

export interface RunnableModLike<N extends RunnableNodeLike = RunnableNodeLike> {
  id: string
  title: string
  readonly boardOrder?: number
  nodes: readonly N[]
  children: readonly RunnableModLike<N>[]
}

export interface RunnableChapterMod<N extends RunnableNodeLike = RunnableNodeLike> {
  id: string
  title: string
  readonly boardOrder?: number
  nodes: N[]
  children: RunnableChapterMod<N>[]
  leafIds: string[]
}

/** 与 headingnum.orderedModChildren 同口径（本模块保持零外部依赖，便于 Node 原生直导单测） */
function mergeRunnableLeafIds<N extends RunnableNodeLike>(
  nodes: readonly N[],
  children: readonly RunnableChapterMod<N>[],
): string[] {
  const hasOrder = nodes.some((n) => typeof n.boardOrder === 'number' && Number.isFinite(n.boardOrder))
    || children.some((c) => typeof c.boardOrder === 'number' && Number.isFinite(c.boardOrder))
  if (!hasOrder) {
    return [
      ...nodes.map((n) => n.id),
      ...children.flatMap((c) => c.leafIds),
    ]
  }
  const tagged: Array<{ ids: string[]; order: number; groupRank: number; idx: number }> = []
  for (let i = 0; i < nodes.length; i += 1) {
    const n = nodes[i]
    const ord = typeof n.boardOrder === 'number' && Number.isFinite(n.boardOrder) ? n.boardOrder : Number.POSITIVE_INFINITY
    tagged.push({ ids: [n.id], order: ord, groupRank: 0, idx: i })
  }
  for (let i = 0; i < children.length; i += 1) {
    const c = children[i]
    const ord = typeof c.boardOrder === 'number' && Number.isFinite(c.boardOrder) ? c.boardOrder : Number.POSITIVE_INFINITY
    tagged.push({ ids: c.leafIds, order: ord, groupRank: 1, idx: i })
  }
  tagged.sort((a, b) => {
    if (a.order !== b.order) return a.order < b.order ? -1 : 1
    if (a.groupRank !== b.groupRank) return a.groupRank - b.groupRank
    return a.idx - b.idx
  })
  return tagged.flatMap((t) => t.ids)
}

export type RunnableLeafReadiness = 'ready' | 'wait_dep' | 'blocked_dep'

/** 判定节点是否属于「开工」可派工的待生成节点 */
export function isRunnablePlannedNode(n: RunnableNodeLike): boolean {
  return n.status === 'planned'
    && n.form == null
    && n.human !== true
    && n.deliverable !== true
}

/** 从项目模块树构建仅含可派工待生成节点的章节树（自动裁剪空章与已取消章） */
export function buildRunnableChapterTree<N extends RunnableNodeLike>(
  mods: ReadonlyArray<RunnableModLike<N>>,
  canceledModIds?: ReadonlySet<string>,
): RunnableChapterMod<N>[] {
  const out: RunnableChapterMod<N>[] = []
  for (const m of mods) {
    if (canceledModIds != null && canceledModIds.has(m.id)) continue
    const nodes = m.nodes.filter((n) => isRunnablePlannedNode(n))
    const children = buildRunnableChapterTree(m.children, canceledModIds)
    const leafIds = mergeRunnableLeafIds(nodes, children)
    if (leafIds.length === 0) continue
    out.push({
      id: m.id,
      title: m.title,
      ...(m.boardOrder != null ? { boardOrder: m.boardOrder } : {}),
      nodes,
      children,
      leafIds,
    })
  }
  return out
}

export function collectRunnableLeafIds<N extends RunnableNodeLike>(
  tree: ReadonlyArray<RunnableChapterMod<N>>,
): string[] {
  const out: string[] = []
  for (const m of tree) out.push(...m.leafIds)
  return out
}

/** 按章号/章节名关键词过滤可派工章节树 */
export function filterRunnableTreeByQuery<N extends RunnableNodeLike>(
  tree: ReadonlyArray<RunnableChapterMod<N>>,
  queryLower: string,
  headingNums?: Record<string, string>,
): RunnableChapterMod<N>[] {
  if (queryLower === '') return [...tree]
  const hitText = (id: string, title: string): boolean => {
    const num = (headingNums?.[id] ?? '').toLowerCase()
    const hay = (num !== '' ? num + ' ' : '') + title.toLowerCase()
    return hay.includes(queryLower)
  }
  const out: RunnableChapterMod<N>[] = []
  for (const m of tree) {
    if (hitText(m.id, m.title)) {
      out.push(m)
      continue
    }
    const nodes = m.nodes.filter((n) => hitText(n.id, n.title))
    const children = filterRunnableTreeByQuery(m.children, queryLower, headingNums)
    const leafIds = mergeRunnableLeafIds(nodes, children)
    if (leafIds.length === 0) continue
    out.push({
      id: m.id,
      title: m.title,
      ...(m.boardOrder != null ? { boardOrder: m.boardOrder } : {}),
      nodes,
      children,
      leafIds,
    })
  }
  return out
}

/**
 * 递归计算当前已选节点所依赖的所有仍处于 planned（待生成）且尚未被勾选的可派工上游节点。
 * - 已完成（status === 'done'）的上游不误报且不继续向上穿透；
 * - 支持直接上游与多级传递上游，带防环保护，输出按 allNodes 原顺序去重排列。
 */
export function findMissingUpstreamPlannedDeps<N extends RunnableNodeLike>(
  selectedIds: ReadonlySet<string> | readonly string[],
  allNodes: ReadonlyArray<N>,
): N[] {
  const selected = selectedIds instanceof Set ? selectedIds : new Set(selectedIds)
  if (selected.size === 0 || allNodes.length === 0) return []
  const byId = new Map<string, N>()
  for (const n of allNodes) byId.set(n.id, n)

  const visited = new Set<string>()
  const missingIds = new Set<string>()

  const walkDeps = (nodeId: string): void => {
    const cur = byId.get(nodeId)
    const deps = cur?.deps
    if (!Array.isArray(deps) || deps.length === 0) return
    for (const depId of deps) {
      if (typeof depId !== 'string' || depId === '') continue
      if (visited.has(depId)) continue
      visited.add(depId)
      const dep = byId.get(depId)
      if (dep == null) continue
      if (dep.status === 'done') continue
      if (isRunnablePlannedNode(dep)) {
        if (!selected.has(dep.id)) missingIds.add(dep.id)
        walkDeps(dep.id)
      } else if (dep.status === 'planned') {
        walkDeps(dep.id)
      }
    }
  }

  for (const id of selected) walkDeps(id)
  if (missingIds.size === 0) return []
  return allNodes.filter((n) => missingIds.has(n.id))
}

/** 判断单个待生成叶节点当前的依赖就绪提示 */
export function runnableLeafReadiness(
  n: RunnableNodeLike,
  nodeById: ReadonlyMap<string, RunnableNodeLike>,
): RunnableLeafReadiness {
  const deps = n.deps
  if (!Array.isArray(deps) || deps.length === 0) return 'ready'
  let hasBlocked = false
  let hasPending = false
  for (const depId of deps) {
    const dep = nodeById.get(depId)
    if (dep == null || dep.status === 'done') continue
    if (dep.status === 'blocked') hasBlocked = true
    else hasPending = true
  }
  if (hasBlocked) return 'blocked_dep'
  if (hasPending) return 'wait_dep'
  return 'ready'
}
