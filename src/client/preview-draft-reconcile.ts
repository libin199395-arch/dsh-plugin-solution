/**
 * 合稿全文预览外部重载后的草稿状态协调纯函数（零 React/DOM 依赖，可直接单测）。
 *
 * 解决外部变更（如助手修订正文/封面落盘）后，已保存且无未保存改动的干净草稿缓存
 * 遮盖最新 `data.nodeSources` 与封面内容的问题，同时严格保护未保存的脏草稿。
 */

export interface ReconcilableNodeDraft {
  kind: 'node'
  nodeId: string
  md: string
  origMd: string
  loading: boolean
}

export interface ReconcilableCoverDraft {
  kind: 'cover'
  md: string
  origMd: string
  loading: boolean
}

export type ReconcilableDraft = ReconcilableNodeDraft | ReconcilableCoverDraft

export interface ReconcileDraftsResult<TDraft extends ReconcilableDraft = ReconcilableDraft> {
  nextDrafts: Record<string, TDraft>
  changed: boolean
  activeBlockSynced: boolean
  activeSyncedMd?: string
}

export function reconcileDraftsAfterExternalReload<TDraft extends ReconcilableDraft>(
  drafts: Record<string, TDraft>,
  nextNodeSources: Record<string, string>,
  activeEditBlock: { nodeId: string; blockIdx: number } | null,
  opts?: { nextCoverMd?: string; coverUpdated?: boolean },
): ReconcileDraftsResult<TDraft> {
  const keys = Object.keys(drafts)
  if (keys.length === 0) {
    return { nextDrafts: drafts, changed: false, activeBlockSynced: false }
  }
  let changed = false
  let activeBlockSynced = false
  let activeSyncedMd: string | undefined
  const next: Record<string, TDraft> = {}

  for (const key of keys) {
    const d = drafts[key]
    if (d == null) continue
    // 加载中或存在未保存手动编辑的脏草稿：绝对保留
    if (d.loading || d.md !== d.origMd) {
      next[key] = d
      continue
    }
    if (d.kind === 'cover') {
      if (opts?.coverUpdated === false) {
        next[key] = d
      } else {
        changed = true
      }
      continue
    }
    // 干净节点草稿
    const isActive = activeEditBlock != null && activeEditBlock.nodeId === d.nodeId
    if (!isActive) {
      changed = true
      continue
    }
    const hasFresh = Object.prototype.hasOwnProperty.call(nextNodeSources, d.nodeId)
      && typeof nextNodeSources[d.nodeId] === 'string'
    if (hasFresh) {
      const freshMd = nextNodeSources[d.nodeId]
      if (freshMd !== d.md || freshMd !== d.origMd) {
        next[key] = { ...d, md: freshMd, origMd: freshMd }
        changed = true
        activeBlockSynced = true
        activeSyncedMd = freshMd
        continue
      }
    }
    next[key] = d
  }

  if (!changed) {
    return { nextDrafts: drafts, changed: false, activeBlockSynced: false }
  }
  return {
    nextDrafts: next,
    changed: true,
    activeBlockSynced,
    ...(activeSyncedMd !== undefined ? { activeSyncedMd } : {}),
  }
}
