/**
 * 多块/跨章节选区摘要与全局预览右键菜单能力纯函数集（零 React/DOM 依赖，可直接单测）。
 */

export interface MultiSelectionSummaryOptions {
  /** 是否跨多个章节/节点 */
  crossNode?: boolean
  /** 涉及节点数 */
  nodeCount?: number
  /** 涉及正文块总数 */
  totalBlocks?: number
  /** 是否存在可删除块目标 */
  hasDeleteTargets?: boolean
  /** 规划删除的整章数 */
  plannedDeleteModules?: number
  /** 规划删除的整节/图节点数 */
  plannedDeleteNodes?: number
  /** 规划删除的节点总数 */
  plannedDeleteTotal?: number
}

export interface MultiSelectionSummary {
  /** 是否属于应整合进工具栏的多块 / 跨章节 / 含整节删除选区 */
  isMultiSelection: boolean
  /** 工具栏是否应展示「🗑 删除选中」动作 */
  canDelete: boolean
  /** 选区统计摘要文案（非多块或不可删除时为空串） */
  label: string
}

/**
 * 计算跨多块 / 跨章节选区工具栏摘要文案与可删除状态。
 * 单块局部选区（未跨节且无整章/节删除规划）返回 `canDelete: false`，由单块格式工具栏正常承接。
 */
export function buildMultiSelectionSummary(
  opts: MultiSelectionSummaryOptions | null | undefined,
): MultiSelectionSummary {
  if (opts == null) {
    return { isMultiSelection: false, canDelete: false, label: '' }
  }
  const nodeCount = Math.max(0, Math.floor(opts.nodeCount ?? 0))
  const totalBlocks = Math.max(0, Math.floor(opts.totalBlocks ?? 0))
  const plannedModules = Math.max(0, Math.floor(opts.plannedDeleteModules ?? 0))
  const plannedNodes = Math.max(0, Math.floor(opts.plannedDeleteNodes ?? 0))
  const plannedTotal = Math.max(plannedModules + plannedNodes, Math.floor(opts.plannedDeleteTotal ?? 0))
  const hasTargets = opts.hasDeleteTargets === true || plannedTotal > 0
  const isMulti = opts.crossNode === true || totalBlocks > 1 || nodeCount > 1 || plannedTotal > 0

  if (!isMulti || !hasTargets) {
    return { isMultiSelection: false, canDelete: false, label: '' }
  }

  const delParts: string[] = []
  if (plannedModules > 0) delParts.push(String(plannedModules) + ' 章')
  if (plannedNodes > 0) delParts.push(String(plannedNodes) + ' 节')

  let label: string
  if (delParts.length > 0) {
    label = nodeCount > 0
      ? '已选 ' + String(nodeCount) + ' 节（含删 ' + delParts.join(' ') + '）'
      : '将删除 ' + delParts.join(' ')
  } else if (nodeCount > 1) {
    label = totalBlocks > 0
      ? '已选 ' + String(nodeCount) + ' 节 · ' + String(totalBlocks) + ' 块'
      : '已选 ' + String(nodeCount) + ' 节'
  } else {
    label = '已选 ' + String(Math.max(1, totalBlocks)) + ' 块'
  }

  return {
    isMultiSelection: true,
    canDelete: true,
    label,
  }
}

export interface PreviewContextMenuCapabilitiesOptions {
  viewMode: 'browse' | 'edit'
  fromToolbarMore?: boolean
  isCover?: boolean
  isTextNode?: boolean
  hasSelection?: boolean
  hasBlockText?: boolean
  isNodeHeading?: boolean
  canConfirm?: boolean
}

export interface PreviewContextMenuCapabilities {
  showCopySelection: boolean
  showEditCover: boolean
  showPolish: boolean
  showAddComment: boolean
  showLayoutDirectives: boolean
  showEditSection: boolean
  showConfirmSection: boolean
  showJumpToNode: boolean
  hasAnyAction: boolean
}

/**
 * 判定全局预览右键菜单各动作的显隐：
 *  - 浏览态（`viewMode !== 'edit'`）：隐藏 AI 润色、分页/横竖版排版指令与编辑封面；
 *    保留复制选中文字、添加批注、编辑本节内容、确认本节、跳转到对应节点。
 *  - 编辑态（`viewMode === 'edit'`）：保留全部编辑右键能力；工具栏「更多」触发时隐藏顶栏已有项。
 */
export function resolvePreviewContextMenuCapabilities(
  opts: PreviewContextMenuCapabilitiesOptions,
): PreviewContextMenuCapabilities {
  const isEdit = opts.viewMode === 'edit'
  const isCover = opts.isCover === true
  const fromMore = opts.fromToolbarMore === true
  const isText = opts.isTextNode === true
  const hasSel = opts.hasSelection === true
  const hasBlk = opts.hasBlockText === true
  const isHeading = opts.isNodeHeading === true
  const canConfirm = opts.canConfirm === true

  const showCopySelection = hasSel
  const showEditCover = isCover && isEdit
  const showPolish = !isCover && isEdit && !fromMore && isText && (hasSel || hasBlk)
  const showAddComment = !isCover && !fromMore
  const showLayoutDirectives = !isCover && isEdit && (isText || isHeading)
  const showEditSection = !isCover && isText
  const showConfirmSection = !isCover && canConfirm
  const showJumpToNode = !isCover

  const hasAnyAction = showCopySelection
    || showEditCover
    || showPolish
    || showAddComment
    || showLayoutDirectives
    || showEditSection
    || showConfirmSection
    || showJumpToNode

  return {
    showCopySelection,
    showEditCover,
    showPolish,
    showAddComment,
    showLayoutDirectives,
    showEditSection,
    showConfirmSection,
    showJumpToNode,
    hasAnyAction,
  }
}
