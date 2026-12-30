/**
 * 开工生成范围弹窗与顶栏统一运行状态纯逻辑（零外部依赖，便于浏览器打包与 Node 原生单测直接导入）：
 *  - 过滤可派工待生成节点、可恢复阻塞节点与非运行态中断卡死节点；
 *  - 递归检测已选节点遗漏的上游可执行依赖（含待生成/阻塞/卡死）与阻断前置表单；
 *  - 计算顶栏唯一「开工 / 继续开工」按钮态与目录树顶部直白异常提醒条。
 */

export interface RunnableNodeLike {
  id: string
  title: string
  status?: string
  human?: boolean
  waitsHuman?: boolean
  form?: unknown
  deliverable?: boolean
  deps?: readonly string[]
  reject?: string | null
  rejectBy?: string | null
  lastReject?: { reasons?: readonly string[]; by?: string } | null
  liveAlert?: { summary?: string; code?: string; shouldAbort?: boolean } | null
  stage?: string
  stageText?: string
  readonly boardOrder?: number
}

export interface RunnableTreeOptions {
  includeBlocked?: boolean
  includeStaleDoing?: boolean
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

export type RunnableLeafReadiness = 'ready' | 'wait_dep' | 'blocked_dep' | 'form_dep' | 'self_blocked' | 'self_stale'

function isHumanOrFormNode(n: RunnableNodeLike): boolean {
  return n.form != null || n.human === true || n.waitsHuman === true
}

/** 判定节点是否属于「开工」可派工的待生成节点 */
export function isRunnablePlannedNode(n: RunnableNodeLike): boolean {
  return n.status === 'planned'
    && n.form == null
    && n.human !== true
    && n.waitsHuman !== true
    && n.deliverable !== true
}

/** 判定节点是否属于可通过「继续开工」干净重试的阻塞节点 */
export function isRecoverableBlockedNode(n: RunnableNodeLike): boolean {
  return n.status === 'blocked'
    && n.form == null
    && n.human !== true
    && n.waitsHuman !== true
    && n.deliverable !== true
}

/** 判定节点是否属于非运行态残留的中断卡死（doing）节点 */
export function isStaleDoingNode(n: RunnableNodeLike, running: boolean): boolean {
  return !running
    && n.status === 'doing'
    && n.form == null
    && n.human !== true
    && n.waitsHuman !== true
    && n.deliverable !== true
}

/** 按选项判定节点是否应纳入统一「开工 / 继续开工」章节树 */
export function isRunnableNodeWithOpts(n: RunnableNodeLike, opts?: RunnableTreeOptions): boolean {
  if (isRunnablePlannedNode(n)) return true
  if (opts?.includeBlocked === true && isRecoverableBlockedNode(n)) return true
  if (opts?.includeStaleDoing === true && isStaleDoingNode(n, false)) return true
  return false
}

/** 从项目模块树构建可派工/可恢复章节树（不传 opts 时严格保持仅含 planned 节点的原行为） */
export function buildRunnableChapterTree<N extends RunnableNodeLike>(
  mods: ReadonlyArray<RunnableModLike<N>>,
  canceledModIds?: ReadonlySet<string>,
  opts?: RunnableTreeOptions,
): RunnableChapterMod<N>[] {
  const out: RunnableChapterMod<N>[] = []
  for (const m of mods) {
    if (canceledModIds != null && canceledModIds.has(m.id)) continue
    const nodes = opts == null
      ? m.nodes.filter((n) => isRunnablePlannedNode(n))
      : m.nodes.filter((n) => isRunnableNodeWithOpts(n, opts))
    const children = buildRunnableChapterTree(m.children, canceledModIds, opts)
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

/**
 * 递归找出当前已选节点依赖但尚未勾选的可执行上游（含 planned / blocked / 卡死 doing）
 * 以及尚未完成的前置表单/人工阻断节点清单（按 allNodes 原顺序去重）。
 */
export function findMissingUpstreamRunnableDeps<N extends RunnableNodeLike>(
  selectedIds: ReadonlySet<string> | readonly string[],
  allNodes: ReadonlyArray<N>,
  opts?: RunnableTreeOptions,
): { missing: N[]; blockingForms: N[] } {
  const selected = selectedIds instanceof Set ? selectedIds : new Set(selectedIds)
  if (selected.size === 0 || allNodes.length === 0) return { missing: [], blockingForms: [] }
  const effOpts: RunnableTreeOptions = {
    includeBlocked: opts?.includeBlocked ?? true,
    includeStaleDoing: opts?.includeStaleDoing ?? true,
  }
  const byId = new Map<string, N>()
  for (const n of allNodes) byId.set(n.id, n)

  const visited = new Set<string>()
  const missingIds = new Set<string>()
  const blockingFormIds = new Set<string>()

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
      if (dep.status === 'done' || dep.status === 'canceled') continue
      if (isHumanOrFormNode(dep)) {
        blockingFormIds.add(dep.id)
        continue
      }
      if (isRunnableNodeWithOpts(dep, effOpts)) {
        if (!selected.has(dep.id)) missingIds.add(dep.id)
        walkDeps(dep.id)
      } else if (dep.status === 'planned' || dep.status === 'blocked' || dep.status === 'doing') {
        walkDeps(dep.id)
      }
    }
  }

  for (const id of selected) walkDeps(id)
  return {
    missing: missingIds.size > 0 ? allNodes.filter((n) => missingIds.has(n.id)) : [],
    blockingForms: blockingFormIds.size > 0 ? allNodes.filter((n) => blockingFormIds.has(n.id)) : [],
  }
}

/** 判断单个叶节点当前的就绪状态标签（不传 opts 时对 planned 节点严格保持原三态兼容） */
export function runnableLeafReadiness(
  n: RunnableNodeLike,
  nodeById: ReadonlyMap<string, RunnableNodeLike>,
  opts?: RunnableTreeOptions & { running?: boolean },
): RunnableLeafReadiness {
  if (opts != null) {
    if (opts.includeBlocked === true && isRecoverableBlockedNode(n)) return 'self_blocked'
    if ((opts.includeStaleDoing === true || opts.running === false) && isStaleDoingNode(n, opts.running === true)) {
      return 'self_stale'
    }
  }
  const deps = n.deps
  if (!Array.isArray(deps) || deps.length === 0) return 'ready'
  let hasBlocked = false
  let hasForm = false
  let hasPending = false
  for (const depId of deps) {
    const dep = nodeById.get(depId)
    if (dep == null || dep.status === 'done' || dep.status === 'canceled') continue
    if (dep.status === 'blocked') hasBlocked = true
    else if (opts != null && isHumanOrFormNode(dep)) hasForm = true
    else hasPending = true
  }
  if (hasBlocked) return 'blocked_dep'
  if (hasForm) return 'form_dep'
  if (hasPending) return 'wait_dep'
  return 'ready'
}

/** 清洗用户可见的失败/阻塞摘要：剥离本机绝对路径、去除技术尾缀并做长度收口 */
export function sanitizeRunReasonText(raw: string | null | undefined, maxLen = 72): string {
  let s = String(raw ?? '').replace(/\s+/g, ' ').trim()
  if (s === '') return ''
  // 剥离 Windows 盘符路径（保留文件名）
  s = s.replace(/(?<![A-Za-z0-9_])[A-Za-z]:(?!\/\/)(?:\\\\|\\|\/)[^\s"'`<>|)\],;，；）]+/g, (m) => {
    const segs = m.split(/[\\/]+/).filter(Boolean)
    const last = segs.length > 1 ? segs[segs.length - 1] : ''
    return last !== '' && !/^[A-Za-z]:$/.test(last) ? last : '本地文件'
  })
  // 剥离常见 Unix 绝对路径（保留文件名）
  s = s.replace(/(^|[\s"'`(=:（])(\/(?:Users|home|var|tmp|opt|etc|mnt|private|Volumes|root|usr)\/[^\s"'`<>|)\],;，；）]+)/g, (_m, pfx: string, full: string) => {
    const segs = full.split('/').filter(Boolean)
    const last = segs.length > 1 ? segs[segs.length - 1] : ''
    return pfx + (last !== '' ? last : '本地文件')
  })
  s = s.replace(/[;；]\s*stopReason=[^\s;；]+/gi, '')
  s = s.replace(/宿主/g, '系统').replace(/0\s*-?\s*Token/gi, '纯本地')
  s = s.replace(/\s+/g, ' ').trim()
  if (maxLen > 0 && s.length > maxLen) {
    s = s.slice(0, Math.max(1, maxLen - 1)).trimEnd() + '…'
  }
  return s
}

function rawReasonOfNode(n: RunnableNodeLike): string {
  if (typeof n.reject === 'string' && n.reject.trim() !== '') return n.reject
  if (Array.isArray(n.lastReject?.reasons) && n.lastReject.reasons.length > 0) {
    return n.lastReject.reasons.join('；')
  }
  if (typeof n.liveAlert?.summary === 'string' && n.liveAlert.summary.trim() !== '') {
    return n.liveAlert.summary
  }
  return ''
}

export type ProjectRunButtonVariant = 'normal' | 'blocked' | 'stale' | 'idle'
export type ProjectRunBannerKind = 'blocked' | 'stale' | 'mixed' | 'form'

export interface ProjectRunBanner {
  kind: ProjectRunBannerKind
  summary: string
  detailReason?: string
  targetNodeId?: string
  count: number
  blockedCount: number
  staleCount: number
  formNodes: Array<{ id: string; title: string }>
}

export interface ProjectRunHealthBlockedItem {
  id: string
  title: string
  reason: string
}

export interface ProjectRunHealthInput<N extends RunnableNodeLike = RunnableNodeLike> {
  allNodes: ReadonlyArray<N>
  running: boolean
  dispatchable: number
  pendingRun?: boolean
  headingNums?: Record<string, string>
}

export interface ProjectRunHealthResult {
  blockedNodes: ProjectRunHealthBlockedItem[]
  staleDoingNodes: Array<{ id: string; title: string }>
  blockingForms: Array<{ id: string; title: string }>
  remainingPlannedCount: number
  canOpenRunModal: boolean
  buttonVariant: ProjectRunButtonVariant
  buttonLabel: '开工' | '继续开工'
  alertBadgeCount: number
  buttonTitle: string
  banner: ProjectRunBanner | null
}

/** 统一计算顶栏「开工 / 继续开工」唯一主按钮状态与目录树顶部异常提醒条 */
export function analyzeProjectRunHealth<N extends RunnableNodeLike>(
  input: ProjectRunHealthInput<N>,
): ProjectRunHealthResult {
  const { allNodes, running, dispatchable, headingNums } = input
  const byId = new Map<string, N>()
  for (const n of allNodes) byId.set(n.id, n)

  const blockedRaw = allNodes.filter((n) => isRecoverableBlockedNode(n))
  const blockedNodes: ProjectRunHealthBlockedItem[] = blockedRaw.map((n) => ({
    id: n.id,
    title: n.title,
    reason: sanitizeRunReasonText(rawReasonOfNode(n), 72),
  }))

  const staleDoingRaw = running ? [] : allNodes.filter((n) => isStaleDoingNode(n, false))
  const staleDoingNodes = staleDoingRaw.map((n) => ({ id: n.id, title: n.title }))
  const staleIdSet = new Set(staleDoingNodes.map((n) => n.id))

  const plannedRaw = allNodes.filter((n) => isRunnablePlannedNode(n))
  const remainingPlannedCount = plannedRaw.length

  // 收集挡住待生成节点的未提交表单 / 未完成人工前置节点（按目录顺序去重）
  const blockingFormIdSet = new Set<string>()
  const visitedForForms = new Set<string>()
  const collectBlockingForms = (nodeId: string): void => {
    const cur = byId.get(nodeId)
    const deps = cur?.deps
    if (!Array.isArray(deps) || deps.length === 0) return
    for (const depId of deps) {
      if (typeof depId !== 'string' || depId === '') continue
      if (visitedForForms.has(depId)) continue
      visitedForForms.add(depId)
      const dep = byId.get(depId)
      if (dep == null || dep.status === 'done' || dep.status === 'canceled') continue
      if (isHumanOrFormNode(dep)) {
        blockingFormIdSet.add(dep.id)
        continue
      }
      collectBlockingForms(dep.id)
    }
  }
  for (const n of plannedRaw) collectBlockingForms(n.id)
  const blockingForms = blockingFormIdSet.size > 0
    ? allNodes.filter((n) => blockingFormIdSet.has(n.id)).map((n) => ({ id: n.id, title: n.title }))
    : []

  // 判断是否存在至少一个阻塞节点可在本轮直接解封或处于未被未填表单/缺失前置卡死的链头上
  const isBlockedByExternalPrereq = (nodeId: string, stack: Set<string>): boolean => {
    const cur = byId.get(nodeId)
    const deps = cur?.deps
    if (!Array.isArray(deps) || deps.length === 0) return false
    for (const depId of deps) {
      if (typeof depId !== 'string' || depId === '') continue
      const dep = byId.get(depId)
      if (dep == null) return true
      if (dep.status === 'done' || dep.status === 'canceled') continue
      if (isHumanOrFormNode(dep) || dep.deliverable === true) return true
      if (dep.status === 'doing' && !staleIdSet.has(dep.id)) return true
      if (stack.has(dep.id)) return true
      stack.add(dep.id)
      const blocked = isBlockedByExternalPrereq(dep.id, stack)
      stack.delete(dep.id)
      if (blocked) return true
    }
    return false
  }
  const hasActionableBlocked = blockedRaw.some((n) => !isBlockedByExternalPrereq(n.id, new Set([n.id])))

  const canOpenRunModal = !running && (
    dispatchable > 0
    || staleDoingNodes.length > 0
    || hasActionableBlocked
  )

  let buttonVariant: ProjectRunButtonVariant = 'idle'
  if (canOpenRunModal) {
    if (blockedNodes.length > 0) buttonVariant = 'blocked'
    else if (staleDoingNodes.length > 0) buttonVariant = 'stale'
    else buttonVariant = 'normal'
  }
  const buttonLabel: '开工' | '继续开工' = (buttonVariant === 'blocked' || buttonVariant === 'stale')
    ? '继续开工'
    : '开工'
  const alertBadgeCount = blockedNodes.length + staleDoingNodes.length

  const formatFormPreview = (forms: Array<{ id: string; title: string }>): string =>
    forms.slice(0, 2).map((f) => '「' + f.title + '」').join('、')
    + (forms.length > 2 ? ' 等 ' + String(forms.length) + ' 项' : '')

  let buttonTitle = ''
  if (buttonVariant === 'blocked') {
    buttonTitle = staleDoingNodes.length > 0
      ? '有 ' + String(blockedNodes.length) + ' 个节点生成阻塞、' + String(staleDoingNodes.length)
        + ' 个节点中断卡死：点击「继续开工」可统一勾选恢复、干净重试并自动续跑下游章节'
      : '有 ' + String(blockedNodes.length) + ' 个节点生成阻塞：点击「继续开工」可统一勾选干净重试并自动续跑下游章节'
  } else if (buttonVariant === 'stale') {
    buttonTitle = '有 ' + String(staleDoingNodes.length)
      + ' 个节点因上次中断卡在「生成中」：点击「继续开工」可免等租约立即恢复并继续生成'
  } else if (buttonVariant === 'normal') {
    buttonTitle = '点击选择生成范围并开工（当前 ' + String(Math.max(1, dispatchable))
      + ' 节就绪，按写池并发自动推进直至全部完成）'
  } else {
    if (blockingForms.length > 0 && remainingPlannedCount > 0) {
      buttonTitle = '剩余 ' + String(remainingPlannedCount) + ' 个待生成章节正在等待前置表单'
        + formatFormPreview(blockingForms) + '提交后方可开工'
    } else if (blockedNodes.length > 0) {
      buttonTitle = '当前 ' + String(blockedNodes.length) + ' 个阻塞节点的前置依赖尚未完成，请先补齐前置节点后再继续开工'
    } else if (remainingPlannedCount > 0) {
      buttonTitle = '剩余 ' + String(remainingPlannedCount) + ' 个待生成节点暂不可派工（前置依赖未完成或缺少产物路径）'
    } else {
      buttonTitle = '全部节点已完成，当前没有待生成节点'
    }
  }

  const labelOf = (n: { id: string; title: string }): string => {
    const num = headingNums?.[n.id] ?? ''
    return (num !== '' ? num + ' ' : '') + n.title
  }

  let banner: ProjectRunBanner | null = null
  if (blockedNodes.length > 0 && staleDoingNodes.length > 0) {
    const first = blockedNodes[0]
    banner = {
      kind: 'mixed',
      summary: String(blockedNodes.length) + ' 个阻塞、' + String(staleDoingNodes.length)
        + ' 个中断卡死（含 ' + labelOf(first) + '）',
      ...(first.reason !== '' ? { detailReason: first.reason } : {}),
      targetNodeId: first.id,
      count: blockedNodes.length + staleDoingNodes.length,
      blockedCount: blockedNodes.length,
      staleCount: staleDoingNodes.length,
      formNodes: blockingForms,
    }
  } else if (blockedNodes.length > 0) {
    const first = blockedNodes[0]
    const reasonPart = first.reason !== '' ? '：' + first.reason : ''
    const morePart = blockedNodes.length > 1 ? ' 等' : ''
    banner = {
      kind: 'blocked',
      summary: String(blockedNodes.length) + ' 个节点生成阻塞（' + labelOf(first) + reasonPart + morePart + '）',
      ...(first.reason !== '' ? { detailReason: first.reason } : {}),
      targetNodeId: first.id,
      count: blockedNodes.length,
      blockedCount: blockedNodes.length,
      staleCount: 0,
      formNodes: blockingForms,
    }
  } else if (staleDoingNodes.length > 0) {
    const names = staleDoingNodes.slice(0, 2).map((n) => labelOf(n)).join('、')
      + (staleDoingNodes.length > 2 ? ' 等' : '')
    banner = {
      kind: 'stale',
      summary: String(staleDoingNodes.length) + ' 个节点因上次中断卡在「生成中」（' + names + '）',
      targetNodeId: staleDoingNodes[0].id,
      count: staleDoingNodes.length,
      blockedCount: 0,
      staleCount: staleDoingNodes.length,
      formNodes: blockingForms,
    }
  } else if (!running && dispatchable === 0 && remainingPlannedCount > 0 && blockingForms.length > 0) {
    banner = {
      kind: 'form',
      summary: '剩余 ' + String(remainingPlannedCount) + ' 个待生成章节等待前置表单'
        + formatFormPreview(blockingForms) + '提交后方可开工',
      targetNodeId: blockingForms[0].id,
      count: blockingForms.length,
      blockedCount: 0,
      staleCount: 0,
      formNodes: blockingForms,
    }
  }

  return {
    blockedNodes,
    staleDoingNodes,
    blockingForms,
    remainingPlannedCount,
    canOpenRunModal,
    buttonVariant,
    buttonLabel,
    alertBadgeCount,
    buttonTitle,
    banner,
  }
}
