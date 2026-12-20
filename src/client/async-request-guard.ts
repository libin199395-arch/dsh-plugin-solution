/**
 * 客户端资产弹窗异步请求序号与生命周期门控（零 React/DOM 依赖，可直接单测）。
 *
 * 用于防止快速切换条目、重复拉取或组件卸载后，晚到响应覆盖当前选中项状态或触发跨条目错写落盘。
 */

export interface RequestGuardState {
  mounted: boolean
  latestSeq: number
  currentId?: string
}

/** 判断指定请求序号（及可选条目 ID）在当前生命周期下是否仍为最新有效响应 */
export function isLatestRequest(
  state: RequestGuardState,
  seq: number,
  expectedId?: string,
): boolean {
  if (!state.mounted) return false
  if (seq !== state.latestSeq) return false
  if (expectedId !== undefined && state.currentId !== expectedId) return false
  return true
}

export interface SaveCommitCheck {
  mounted: boolean
  savingId: string
  currentId: string
  savedEditVer?: number
  currentEditVer?: number
  submittedContent?: string
  currentContent?: string
}

export interface SaveCommitDecision {
  /** 当前仍停留在保存的同一条目且组件存活，可安全回写服务端元数据/详情 */
  canApplyMeta: boolean
  /** 在 canApplyMeta 基础上且保存飞行期间未产生新输入，可安全覆盖草稿并清除脏标记 */
  canOverwriteDraft: boolean
}

/** 判定保存请求返回后是否可回写当前界面状态与覆盖草稿 */
export function shouldCommitSaveResult(check: SaveCommitCheck): SaveCommitDecision {
  const canApplyMeta = check.mounted && check.currentId === check.savingId
  if (!canApplyMeta) {
    return { canApplyMeta: false, canOverwriteDraft: false }
  }
  const editVerMatch = check.savedEditVer === undefined
    || check.currentEditVer === undefined
    || check.savedEditVer === check.currentEditVer
  const contentMatch = check.submittedContent === undefined
    || check.currentContent === undefined
    || check.submittedContent === check.currentContent
  return {
    canApplyMeta: true,
    canOverwriteDraft: editVerMatch && contentMatch,
  }
}

export interface AsyncRequestGate {
  /** 更新当前选中条目 ID */
  setCurrentId: (id: string) => void
  /** 读取当前选中条目 ID */
  getCurrentId: () => string
  /** 开启新一轮请求并递增单调序号；若传入 targetId 则同步更新当前选中 ID */
  begin: (targetId?: string) => number
  /** 作废所有在飞请求（如清空选中项、切换视图模式等） */
  invalidate: () => number
  /** 校验指定序号（及可选条目 ID）是否仍有效 */
  isCurrent: (seq: number, expectedId?: string) => boolean
  /** 组件卸载时调用，作废全部在飞请求并阻断后续写回 */
  dispose: () => void
  /** 当前是否仍存活 */
  isAlive: () => boolean
  /** 当前最新请求序号 */
  getSeq: () => number
}

/** 创建可独立单测的异步请求序号门控控制器 */
export function createAsyncRequestGate(initialId = ''): AsyncRequestGate {
  let mounted = true
  let latestSeq = 0
  let currentId = initialId

  return {
    setCurrentId: (id: string) => {
      currentId = id
    },
    getCurrentId: () => currentId,
    begin: (targetId?: string) => {
      if (targetId !== undefined) currentId = targetId
      latestSeq += 1
      return latestSeq
    },
    invalidate: () => {
      latestSeq += 1
      return latestSeq
    },
    isCurrent: (seq: number, expectedId?: string) => isLatestRequest(
      { mounted, latestSeq, currentId },
      seq,
      expectedId,
    ),
    dispose: () => {
      mounted = false
      latestSeq += 1
    },
    isAlive: () => mounted,
    getSeq: () => latestSeq,
  }
}
