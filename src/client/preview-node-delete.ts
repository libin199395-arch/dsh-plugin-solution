/**
 * 合稿全文预览「跨章节连同大标题/整章进入待删草稿态」纯函数规划与视图过滤模块。
 *
 * 零 React / DOM 依赖，可由 `node --test` 直接运行真实行为单测：
 *  1. `planPreviewSelectionDelete`：综合正文删除结果 + 大标题命中 + 节点树元信息，
 *     判定整节点/整章删除、局部正文改动、保留章外壳与未选标题删空提醒；
 *  2. `buildFilteredPreviewView`：过滤待删节点并按 1–9 级标题计数器实时顺延编号；
 *  3. `summarizePendingDeleteTree`：按原文档大纲顺序整理防呆确认清单。
 */
import type {
  DocPreviewBlock,
  DocPreviewNodeState,
  DocPreviewSpec,
  DocPreviewTocItem,
} from '../docgen.js'
import { hasVisiblePreviewBody } from './blockparse.ts'

const MAX_HEADING_LEVEL = 9

export interface PreviewSelectionHeadingHit {
  nodeId: string
  wholeHeading: boolean
}

export interface PreviewTextDeleteOutcome {
  nodeId: string
  beforeMd: string
  afterMd: string
  deletedBlocks?: number
}

export interface PreservedModuleInfo {
  nodeId: string
  title: string
  reason: 'has_hidden_children' | 'has_unselected_children'
}

export interface PlanPreviewSelectionDeleteInput {
  /** 正文块级删除结果（由 applyMultiNodeSelectionDeletes 产出） */
  textDeletes: readonly PreviewTextDeleteOutcome[]
  /** 选区命中的章节结构大标题 */
  headingHits: readonly PreviewSelectionHeadingHit[]
  /** 选区命中的非文本/独立图节点（如 figure） */
  nonTextNodeIds?: readonly string[]
  /** 当前文档预览节点状态表 */
  nodeStates: Record<string, DocPreviewNodeState>
  /** 当前已进入待删除草稿态的节点 ID 集合 */
  pendingDeleteIds?: ReadonlySet<string> | readonly string[]
  /** 可选：读取文本节点当前是否有正文内容（用于覆盖 nodeStates.hasOutput） */
  hasBodyContent?: (nodeId: string) => boolean
  /** 可选：显式指明是否为跨节点选区；缺省按命中节点去重总数 > 1 判定 */
  crossNode?: boolean
}

export interface PlanPreviewSelectionDeleteResult {
  /** 仅作局部正文修改、不删除节点本体的文本改动列表 */
  textChanges: PreviewTextDeleteOutcome[]
  /** 本次新增进入待删除草稿态的节点 ID（含同名独子合并补偿的父模块 ID） */
  deleteNodeIds: string[]
  /** 命中了章大标题但因存在隐藏子节点或未选中子节点而被保留的章外壳 */
  preservedModules: PreservedModuleInfo[]
  /** 未选中大标题但正文被删成空的文本节点（无法空内容直接保存，需提示用户） */
  emptiedWithoutHeadingNodeIds: string[]
}

export interface FilteredPreviewView {
  spec: DocPreviewSpec
  tocItems: DocPreviewTocItem[]
}

export interface PendingDeleteSummaryItem {
  id: string
  title: string
  headingNum: string
  kind: 'module' | 'task' | 'figure'
  kindLabel: '整章' | '章节节点' | '图节点'
  level: number
  status: string
  confirmed: boolean
  hasOutput: boolean
  isDoing: boolean
}

export interface PendingDeleteSummary {
  items: PendingDeleteSummaryItem[]
  moduleCount: number
  nodeCount: number
  figureCount: number
  totalCount: number
  doingIds: string[]
  hasDoing: boolean
}

export interface DraftTargetLite {
  key: string
  kind: 'cover' | 'node'
  nodeId?: string
  title?: string
  headingNum?: string
  md: string
  origMd: string
  loading?: boolean
}

export interface EmptyDraftTarget {
  key: string
  kind: 'cover' | 'node'
  nodeId?: string
  label: string
}

/**
 * 规划合稿全文预览选区删除：
 * 精确区分哪些节点升级为整节点/整章删除、哪些节点保留为局部正文修改、哪些章外壳必须保留。
 */
export function planPreviewSelectionDelete(
  input: PlanPreviewSelectionDeleteInput,
): PlanPreviewSelectionDeleteResult {
  const { nodeStates } = input
  const existingPending = new Set<string>(input.pendingDeleteIds ?? [])
  const headingHitMap = new Map<string, PreviewSelectionHeadingHit>()
  for (const h of input.headingHits) {
    if (h.nodeId === '') continue
    const prev = headingHitMap.get(h.nodeId)
    if (prev == null) {
      headingHitMap.set(h.nodeId, { nodeId: h.nodeId, wholeHeading: h.wholeHeading })
    } else if (h.wholeHeading) {
      prev.wholeHeading = true
    }
  }
  const textDeleteMap = new Map<string, PreviewTextDeleteOutcome>()
  for (const t of input.textDeletes) {
    if (t.nodeId !== '') textDeleteMap.set(t.nodeId, t)
  }
  const nonTextSet = new Set<string>((input.nonTextNodeIds ?? []).filter((id) => id !== ''))

  const touchedNodes = new Set<string>()
  for (const id of textDeleteMap.keys()) touchedNodes.add(id)
  for (const id of headingHitMap.keys()) touchedNodes.add(id)
  for (const id of nonTextSet) touchedNodes.add(id)

  const isCrossNode = input.crossNode ?? (touchedNodes.size > 1)
  const newDeleteSet = new Set<string>()
  const effectiveDeleted = new Set<string>(existingPending)
  const emptiedWithoutHeadingNodeIds: string[] = []

  const markDelete = (id: string): void => {
    if (id === '' || effectiveDeleted.has(id)) return
    effectiveDeleted.add(id)
    newDeleteSet.add(id)
  }

  const nodeHasBody = (id: string, st: DocPreviewNodeState): boolean => {
    if (input.hasBodyContent != null) return input.hasBodyContent(id)
    return st.isText && st.hasOutput
  }

  // 1. 叶子节点：图节点（figure）与任务节点（task）
  for (const id of nonTextSet) {
    const st = nodeStates[id]
    if (st == null) continue
    if (st.kind === 'figure') {
      markDelete(id)
    } else if (st.kind === 'task' && !st.isText) {
      markDelete(id)
    }
  }

  for (const id of touchedNodes) {
    const st = nodeStates[id]
    if (st == null) continue
    if (st.kind === 'figure') {
      markDelete(id)
      continue
    }
    if (st.kind !== 'task') continue
    if (effectiveDeleted.has(id)) continue

    const hHit = headingHitMap.get(id)
    const tDel = textDeleteMap.get(id)

    // 导语节点：无独立标题，跨多节点选区命中其父章标题且导语正文被删空时加入待删
    if (st.isLead === true) {
      if (
        isCrossNode
        && tDel != null
        && tDel.afterMd.trim() === ''
        && st.parentId != null
        && headingHitMap.has(st.parentId)
      ) {
        markDelete(id)
      } else if (tDel != null && tDel.afterMd.trim() === '' && tDel.beforeMd.trim() !== '') {
        emptiedWithoutHeadingNodeIds.push(id)
      }
      continue
    }

    // 非文本 task 或空正文 task：命中大标题（跨节点或单节完整选中标题）即可加入待删
    if (!st.isText || !nodeHasBody(id, st)) {
      if (hHit != null && (isCrossNode || hHit.wholeHeading)) {
        markDelete(id)
      }
      continue
    }

    // 有正文的普通文本 task：仅当同时命中大标题且全部正文被删空才升级为整节点删除
    if (tDel != null && tDel.afterMd.trim() === '') {
      if (hHit != null) {
        markDelete(id)
      } else if (tDel.beforeMd.trim() !== '') {
        emptiedWithoutHeadingNodeIds.push(id)
      }
    }
  }

  // 2. 同名独子合并补偿：后端已确认 mergedParentId 无隐藏子节点，连带加入待删防止残留幽灵空章
  for (const id of [...newDeleteSet]) {
    const mergedParentId = nodeStates[id]?.mergedParentId
    if (mergedParentId != null && mergedParentId !== '') {
      markDelete(mergedParentId)
    }
  }

  // 3. 章/模块父节点（module）：自底向上反复收敛，支持多层嵌套章-节-子节
  const visibleChildrenByMod = new Map<string, string[]>()
  for (const [nid, st] of Object.entries(nodeStates)) {
    if (st.parentId != null && st.parentId !== '') {
      const arr = visibleChildrenByMod.get(st.parentId) ?? []
      arr.push(nid)
      visibleChildrenByMod.set(st.parentId, arr)
    }
  }

  const triggeredModules: string[] = []
  for (const [modId, hHit] of headingHitMap.entries()) {
    const st = nodeStates[modId]
    if (st == null || st.kind !== 'module') continue
    if (effectiveDeleted.has(modId)) continue
    if (!isCrossNode && !hHit.wholeHeading) continue
    triggeredModules.push(modId)
  }

  let progressed = true
  while (progressed) {
    progressed = false
    for (const modId of triggeredModules) {
      if (effectiveDeleted.has(modId)) continue
      const st = nodeStates[modId]
      if (st == null || st.kind !== 'module') continue
      if (st.hasHiddenChildren === true) continue
      const children = visibleChildrenByMod.get(modId) ?? []
      if (children.every((cid) => effectiveDeleted.has(cid))) {
        markDelete(modId)
        progressed = true
      }
    }
  }

  const preservedModules: PreservedModuleInfo[] = []
  for (const modId of triggeredModules) {
    if (effectiveDeleted.has(modId)) continue
    const st = nodeStates[modId]
    if (st == null || st.kind !== 'module') continue
    preservedModules.push({
      nodeId: modId,
      title: st.title,
      reason: st.hasHiddenChildren === true ? 'has_hidden_children' : 'has_unselected_children',
    })
  }

  // 4. 仅保留未升级为删除节点的局部正文改动
  const textChanges = input.textDeletes.filter(
    (t) => !effectiveDeleted.has(t.nodeId) && t.beforeMd !== t.afterMd,
  )

  // 按 nodeStates 原序整理 deleteNodeIds（附带 mergedParentId）
  const deleteNodeIds: string[] = []
  const emitted = new Set<string>()
  for (const nid of Object.keys(nodeStates)) {
    if (newDeleteSet.has(nid) && !emitted.has(nid)) {
      emitted.add(nid)
      deleteNodeIds.push(nid)
    }
  }
  for (const nid of newDeleteSet) {
    if (!emitted.has(nid)) {
      emitted.add(nid)
      deleteNodeIds.push(nid)
    }
  }

  return {
    textChanges,
    deleteNodeIds,
    preservedModules,
    emptiedWithoutHeadingNodeIds,
  }
}

/**
 * 过滤待删除节点并按与 `src/docgen.ts` 一致的 1–9 级计数器实时顺延所有标题与目录编号。
 * 当 `pendingDeleteIds` 为空时直接原样返回，零额外开销。
 */
export function buildFilteredPreviewView(
  spec: DocPreviewSpec,
  tocItems: DocPreviewTocItem[],
  _nodeStates: Record<string, DocPreviewNodeState>,
  pendingDeleteIds: ReadonlySet<string>,
): FilteredPreviewView {
  if (pendingDeleteIds.size === 0) {
    return { spec, tocItems }
  }

  const counters: number[] = []
  const nextHeadingNum = (level: number): string => {
    const lv = Math.max(1, Math.min(MAX_HEADING_LEVEL, level))
    if (counters.length > lv) counters.length = lv
    while (counters.length < lv) counters.push(0)
    counters[lv - 1] += 1
    return counters.join('.')
  }

  const recomputedByKey = new Map<string, string>()
  const nextBlocks: DocPreviewBlock[] = []

  for (const b of spec.blocks) {
    if (b.sourceNodeId != null && pendingDeleteIds.has(b.sourceNodeId)) {
      continue
    }
    if (b.kind === 'heading') {
      const num = nextHeadingNum(b.level)
      if (b.anchorId != null && b.anchorId !== '') {
        recomputedByKey.set(b.anchorId, num)
      } else if (b.sourceNodeId != null && b.sourceNodeId !== '' && !recomputedByKey.has(b.sourceNodeId)) {
        recomputedByKey.set(b.sourceNodeId, num)
      }
      nextBlocks.push({ ...b, headingNum: num })
      continue
    }
    nextBlocks.push(b)
  }

  // 若存在测试或极端场景下仅在 tocItems 出现而不在 blocks 中的标题，启用独立回退计数器
  const fallbackCounters: number[] = []
  const nextFallbackNum = (level: number): string => {
    const lv = Math.max(1, Math.min(MAX_HEADING_LEVEL, level))
    if (fallbackCounters.length > lv) fallbackCounters.length = lv
    while (fallbackCounters.length < lv) fallbackCounters.push(0)
    fallbackCounters[lv - 1] += 1
    return fallbackCounters.join('.')
  }

  const nextTocItems: DocPreviewTocItem[] = []
  for (const it of tocItems) {
    if (pendingDeleteIds.has(it.id)) continue
    if (it.parentNodeId != null && pendingDeleteIds.has(it.parentNodeId)) continue
    if (it.isFigure) {
      nextTocItems.push(it)
      continue
    }
    const fallbackNum = nextFallbackNum(it.level)
    const num = recomputedByKey.get(it.id) ?? fallbackNum
    nextTocItems.push(num === it.headingNum ? it : { ...it, headingNum: num })
  }

  return {
    spec: { ...spec, blocks: nextBlocks },
    tocItems: nextTocItems,
  }
}

/**
 * 将待删除节点集合整理为按原文档大纲顺序排列的防呆确认清单。
 * 自动隐藏同名独子合并补偿的隐形父模块 ID（不重复展示），保留运行中（doing）拦截标记。
 */
export function summarizePendingDeleteTree(
  pendingDeleteIds: ReadonlySet<string> | readonly string[],
  nodeStates: Record<string, DocPreviewNodeState>,
  tocItems: readonly DocPreviewTocItem[],
): PendingDeleteSummary {
  const pendingSet = new Set<string>(pendingDeleteIds)
  if (pendingSet.size === 0) {
    return {
      items: [],
      moduleCount: 0,
      nodeCount: 0,
      figureCount: 0,
      totalCount: 0,
      doingIds: [],
      hasDoing: false,
    }
  }

  // 同名独子合并补偿的隐形父模块（不在 nodeStates 中）不单列，避免清单重复
  const hiddenMergedParents = new Set<string>()
  for (const id of pendingSet) {
    const mp = nodeStates[id]?.mergedParentId
    if (mp != null && mp !== '' && pendingSet.has(mp) && nodeStates[mp] == null) {
      hiddenMergedParents.add(mp)
    }
  }

  // 收集挂在父模块下的导语待删节点，紧随其父模块输出
  const pendingLeadsByParent = new Map<string, string[]>()
  for (const id of pendingSet) {
    const st = nodeStates[id]
    if (st != null && st.isLead === true && st.parentId != null && st.parentId !== '') {
      const arr = pendingLeadsByParent.get(st.parentId) ?? []
      arr.push(id)
      pendingLeadsByParent.set(st.parentId, arr)
    }
  }

  const orderedIds: string[] = []
  const seen = new Set<string>()
  const pushId = (id: string): void => {
    if (!pendingSet.has(id) || hiddenMergedParents.has(id) || seen.has(id)) return
    seen.add(id)
    orderedIds.push(id)
  }

  for (const it of tocItems) {
    if (it.isSubHeading === true) continue
    pushId(it.id)
    const leads = pendingLeadsByParent.get(it.id)
    if (leads != null) {
      for (const lid of leads) pushId(lid)
    }
  }
  for (const id of Object.keys(nodeStates)) {
    pushId(id)
  }
  for (const id of pendingSet) {
    pushId(id)
  }

  const tocById = new Map<string, DocPreviewTocItem>()
  for (const it of tocItems) {
    if (it.isSubHeading !== true) tocById.set(it.id, it)
  }

  const items: PendingDeleteSummaryItem[] = []
  let moduleCount = 0
  let nodeCount = 0
  let figureCount = 0
  const doingIds: string[] = []

  for (const id of orderedIds) {
    const st = nodeStates[id]
    const toc = tocById.get(id)
    const kind: 'module' | 'task' | 'figure' = st?.kind ?? (toc?.isFigure === true ? 'figure' : 'task')
    const kindLabel: '整章' | '章节节点' | '图节点' = kind === 'module'
      ? '整章'
      : (kind === 'figure' ? '图节点' : '章节节点')
    const status = st?.status ?? toc?.status ?? 'planned'
    const isDoing = status === 'doing'
    if (kind === 'module') moduleCount += 1
    else if (kind === 'figure') figureCount += 1
    else nodeCount += 1
    if (isDoing) doingIds.push(id)

    items.push({
      id,
      title: st?.title ?? toc?.title ?? id,
      headingNum: st?.headingNum ?? toc?.headingNum ?? '',
      kind,
      kindLabel,
      level: st?.level ?? toc?.level ?? 1,
      status,
      confirmed: st?.confirmed ?? toc?.confirmed ?? false,
      hasOutput: st?.hasOutput ?? toc?.hasOutput ?? false,
      isDoing,
    })
  }

  return {
    items,
    moduleCount,
    nodeCount,
    figureCount,
    totalCount: items.length,
    doingIds,
    hasDoing: doingIds.length > 0,
  }
}

/**
 * 筛选所有已修改但正文为空（仅含空白字符）、且尚未标记为待删除的草稿项（区分封面与正文节点），
 * 供「保存修改」前置拦截与错误提示条「转为删除空节」快捷按钮共用。
 */
export function findEmptyDraftTargets(
  drafts: Readonly<Record<string, DraftTargetLite>> | readonly DraftTargetLite[],
  pendingDeleteIds?: ReadonlySet<string> | readonly string[],
): EmptyDraftTarget[] {
  const delSet = pendingDeleteIds instanceof Set
    ? pendingDeleteIds
    : new Set<string>(pendingDeleteIds ?? [])
  const list = Array.isArray(drafts) ? drafts : Object.values(drafts)
  const out: EmptyDraftTarget[] = []
  for (const d of list) {
    if (d.loading === true) continue
    if (d.md === d.origMd) continue
    if (d.md.trim() !== '') continue
    if (delSet.has(d.key) || (d.kind === 'node' && d.nodeId != null && delSet.has(d.nodeId))) {
      continue
    }
    if (d.kind === 'cover') {
      out.push({ key: d.key, kind: 'cover', label: '封面' })
    } else {
      const nid = d.nodeId ?? d.key
      const hnum = (d.headingNum ?? '').trim()
      const title = (d.title ?? '').trim() || nid
      const label = hnum !== '' ? hnum + ' ' + title : title
      out.push({ key: d.key, kind: 'node', nodeId: nid, label })
    }
  }
  return out
}

/**
 * 统一判定合稿预览中指定节点当前是否存在合稿可见正文：
 *  1. 非文本节点或节点不存在 → false；
 *  2. 存在已就绪（loading !== true）的节点草稿 → 严格以 hasVisiblePreviewBody(draft.md) 为准（空草稿绝不回落 hasOutput）；
 *  3. 否则若预载源文本 nodeSources[nodeId] 存在 → 严格以 hasVisiblePreviewBody(nodeSources[nodeId]) 为准；
 *  4. 两者皆无时才回落 st.hasOutput === true。
 */
export function resolvePreviewNodeHasBody(
  nodeId: string,
  nodeStates: Readonly<Record<string, DocPreviewNodeState>>,
  drafts: Readonly<Record<string, Pick<DraftTargetLite, 'kind' | 'md' | 'loading'>>>,
  nodeSources?: Readonly<Record<string, string>>,
): boolean {
  const st = nodeStates[nodeId]
  if (st == null || !st.isText) return false
  const draft = drafts[nodeId]
  if (draft != null && draft.kind === 'node' && draft.loading !== true) {
    return hasVisiblePreviewBody(draft.md)
  }
  if (nodeSources != null && typeof nodeSources[nodeId] === 'string') {
    return hasVisiblePreviewBody(nodeSources[nodeId])
  }
  return st.hasOutput === true
}
