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
  baseSha1?: string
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
  opts?: { nextCoverMd?: string; coverUpdated?: boolean; nextNodeSha1s?: Record<string, string> },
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
    const hasFreshSha1 = opts?.nextNodeSha1s != null
      && Object.prototype.hasOwnProperty.call(opts.nextNodeSha1s, d.nodeId)
      && typeof opts.nextNodeSha1s[d.nodeId] === 'string'
    const freshSha1 = hasFreshSha1 ? opts!.nextNodeSha1s![d.nodeId] : undefined
    if (hasFresh) {
      const freshMd = nextNodeSources[d.nodeId]
      const mdChanged = freshMd !== d.md || freshMd !== d.origMd
      const sha1Changed = freshSha1 !== undefined && freshSha1 !== d.baseSha1
      if (mdChanged || sha1Changed) {
        next[key] = {
          ...d,
          md: freshMd,
          origMd: freshMd,
          ...(freshSha1 !== undefined ? { baseSha1: freshSha1 } : {}),
        }
        changed = true
        if (mdChanged) {
          activeBlockSynced = true
          activeSyncedMd = freshMd
        }
        continue
      }
    } else if (freshSha1 !== undefined && freshSha1 !== d.baseSha1) {
      next[key] = { ...d, baseSha1: freshSha1 }
      changed = true
      continue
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

export interface ReconcilableHistoryChange {
  key: string
  beforeMd: string
  afterMd: string
}

export interface ReconcilableHistoryTitleChange {
  nodeId: string
  beforeTitle: string
  afterTitle: string
}

export interface ReconcilableHistoryFigureLayoutChange {
  nodeId: string
  before: { width?: number; align?: 'left' | 'center' | 'right'; rotate?: 0 | 90 | 180 | 270 }
  after: { width?: number; align?: 'left' | 'center' | 'right'; rotate?: 0 | 90 | 180 | 270 }
}

export interface ReconcilableHistoryEntry {
  changes: ReconcilableHistoryChange[]
  titleChanges?: ReconcilableHistoryTitleChange[]
  figureLayoutChanges?: ReconcilableHistoryFigureLayoutChange[]
  beforeDeletedIds?: string[]
  afterDeletedIds?: string[]
  ts: number
  label?: string
}

export interface SubmittedDraftSnapshot {
  key: string
  submittedMd: string
}

export interface PartialSaveReconcileInput<
  TDraft extends ReconcilableDraft = ReconcilableDraft,
  THistory extends ReconcilableHistoryEntry = ReconcilableHistoryEntry,
> {
  drafts: Record<string, TDraft>
  submittedSnapshots: ReadonlyArray<SubmittedDraftSnapshot>
  savedKeys: ReadonlySet<string>
  savedTitleIds?: ReadonlySet<string>
  savedFigureLayoutIds?: ReadonlySet<string>
  savedSha1ByKey?: ReadonlyMap<string, string>
  removedIds?: ReadonlySet<string>
  undoStack: ReadonlyArray<THistory>
  redoStack: ReadonlyArray<THistory>
}

export interface PartialSaveReconcileResult<
  TDraft extends ReconcilableDraft = ReconcilableDraft,
  THistory extends ReconcilableHistoryEntry = ReconcilableHistoryEntry,
> {
  nextDrafts: Record<string, TDraft>
  nextUndoStack: THistory[]
  nextRedoStack: THistory[]
  draftsChanged: boolean
  historyChanged: boolean
}

function sameIdSet(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false
  const s = new Set(a)
  if (s.size !== b.length) return false
  for (const id of b) {
    if (!s.has(id)) return false
  }
  return true
}

function isSameHistoryEntry(a: ReconcilableHistoryEntry, b: ReconcilableHistoryEntry): boolean {
  if ((a.label ?? '') !== (b.label ?? '')) return false
  if (a.changes.length !== b.changes.length) return false
  for (let i = 0; i < a.changes.length; i += 1) {
    const ca = a.changes[i]
    const cb = b.changes[i]
    if (ca.key !== cb.key || ca.beforeMd !== cb.beforeMd || ca.afterMd !== cb.afterMd) return false
  }
  const aTitles = a.titleChanges ?? []
  const bTitles = b.titleChanges ?? []
  if (aTitles.length !== bTitles.length) return false
  for (let i = 0; i < aTitles.length; i += 1) {
    const ta = aTitles[i]
    const tb = bTitles[i]
    if (ta.nodeId !== tb.nodeId || ta.beforeTitle !== tb.beforeTitle || ta.afterTitle !== tb.afterTitle) return false
  }
  const aFigs = a.figureLayoutChanges ?? []
  const bFigs = b.figureLayoutChanges ?? []
  if (aFigs.length !== bFigs.length) return false
  for (let i = 0; i < aFigs.length; i += 1) {
    const fa = aFigs[i]
    const fb = bFigs[i]
    if (
      fa.nodeId !== fb.nodeId
      || fa.before.width !== fb.before.width || fa.before.align !== fb.before.align || (fa.before.rotate ?? 0) !== (fb.before.rotate ?? 0)
      || fa.after.width !== fb.after.width || fa.after.align !== fb.after.align || (fa.after.rotate ?? 0) !== (fb.after.rotate ?? 0)
    ) return false
  }
  const aHasDel = a.beforeDeletedIds != null || a.afterDeletedIds != null
  const bHasDel = b.beforeDeletedIds != null || b.afterDeletedIds != null
  if (aHasDel !== bHasDel) return false
  if (aHasDel) {
    if (!sameIdSet(a.beforeDeletedIds ?? [], b.beforeDeletedIds ?? [])) return false
    if (!sameIdSet(a.afterDeletedIds ?? [], b.afterDeletedIds ?? [])) return false
  }
  return true
}

function pruneHistoryStackForSaved<THistory extends ReconcilableHistoryEntry>(
  stack: ReadonlyArray<THistory>,
  savedKeys: ReadonlySet<string>,
  removedIds: ReadonlySet<string>,
  savedTitleIds: ReadonlySet<string> = new Set(),
  savedFigureLayoutIds: ReadonlySet<string> = new Set(),
): { nextStack: THistory[]; changed: boolean } {
  if (stack.length === 0 || (savedKeys.size === 0 && removedIds.size === 0 && savedTitleIds.size === 0 && savedFigureLayoutIds.size === 0)) {
    return { nextStack: [...stack], changed: false }
  }
  let changed = false
  const out: THistory[] = []

  for (const entry of stack) {
    const origChanges = entry.changes
    const nextChanges = origChanges.filter(
      (ch) => !savedKeys.has(ch.key) && !removedIds.has(ch.key) && ch.beforeMd !== ch.afterMd,
    )
    const changesModified = nextChanges.length !== origChanges.length

    const origTitles = entry.titleChanges ?? []
    const nextTitles = origTitles.filter(
      (tc) => !savedTitleIds.has(tc.nodeId) && !removedIds.has(tc.nodeId) && tc.beforeTitle !== tc.afterTitle,
    )
    const titlesModified = nextTitles.length !== origTitles.length

    const origFigs = entry.figureLayoutChanges ?? []
    const nextFigs = origFigs.filter(
      (fc) => !savedFigureLayoutIds.has(fc.nodeId) && !removedIds.has(fc.nodeId),
    )
    const figsModified = nextFigs.length !== origFigs.length

    const hadDeletedDelta = entry.beforeDeletedIds != null || entry.afterDeletedIds != null
    let nextBeforeDel: string[] | undefined
    let nextAfterDel: string[] | undefined
    let hasRemainingDeletedDelta = false
    let deletedModified = false
    if (hadDeletedDelta) {
      const origBefore = entry.beforeDeletedIds ?? []
      const origAfter = entry.afterDeletedIds ?? []
      const filteredBefore = removedIds.size > 0
        ? origBefore.filter((id) => !removedIds.has(id))
        : [...origBefore]
      const filteredAfter = removedIds.size > 0
        ? origAfter.filter((id) => !removedIds.has(id))
        : [...origAfter]
      if (!sameIdSet(filteredBefore, filteredAfter)) {
        hasRemainingDeletedDelta = true
        nextBeforeDel = filteredBefore
        nextAfterDel = filteredAfter
        deletedModified = filteredBefore.length !== origBefore.length || filteredAfter.length !== origAfter.length
      } else {
        deletedModified = true
      }
    }

    if (nextChanges.length === 0 && nextTitles.length === 0 && nextFigs.length === 0 && !hasRemainingDeletedDelta) {
      changed = true
      continue
    }

    let candidate: THistory
    if (changesModified || titlesModified || figsModified || deletedModified) {
      changed = true
      const cloned: ReconcilableHistoryEntry = {
        ...entry,
        changes: nextChanges,
      }
      if (nextTitles.length > 0) {
        cloned.titleChanges = nextTitles
      } else {
        delete cloned.titleChanges
      }
      if (nextFigs.length > 0) {
        cloned.figureLayoutChanges = nextFigs
      } else {
        delete cloned.figureLayoutChanges
      }
      if (hasRemainingDeletedDelta) {
        cloned.beforeDeletedIds = nextBeforeDel
        cloned.afterDeletedIds = nextAfterDel
      } else {
        delete cloned.beforeDeletedIds
        delete cloned.afterDeletedIds
      }
      candidate = cloned as THistory
    } else {
      candidate = entry
    }

    if (out.length > 0 && isSameHistoryEntry(out[out.length - 1], candidate)) {
      changed = true
      continue
    }
    out.push(candidate)
  }

  return { nextStack: out, changed }
}

/**
 * 批量保存部分成功/部分失败后的草稿与撤销/重做栈精确协调纯函数：
 *  - 对已落盘且保存期间无新编辑的块：从待存草稿摘除；
 *  - 对已落盘但保存飞行期间用户又继续输入的块：保留最新 `md`，并将 `origMd` 推进到已落盘的 `submittedMd`；
 *  - 对保存失败或保存飞行期间新增的其他块草稿：完整保留不丢失；
 *  - 对撤销栈与重做栈：剔除已落盘 `savedKeys` 与已删除 `removedIds` 的历史变更并清理空帧/重复相邻帧，
 *    确保 `Ctrl+Z` 绝不将已落盘节点回滚回保存前旧稿，同时不破坏未落盘失败节点的正常撤销编辑。
 */
export function reconcilePartialSaveDraftsAndHistory<
  TDraft extends ReconcilableDraft,
  THistory extends ReconcilableHistoryEntry = ReconcilableHistoryEntry,
>(
  input: PartialSaveReconcileInput<TDraft, THistory>,
): PartialSaveReconcileResult<TDraft, THistory> {
  const { drafts, submittedSnapshots, savedKeys, undoStack, redoStack } = input
  const removedIds = input.removedIds ?? new Set<string>()
  const savedTitleIds = input.savedTitleIds ?? new Set<string>()
  const savedFigureLayoutIds = input.savedFigureLayoutIds ?? new Set<string>()
  const submittedByKey = new Map<string, string>()
  for (const snap of submittedSnapshots) {
    submittedByKey.set(snap.key, snap.submittedMd)
  }

  let draftsChanged = false
  const nextDrafts: Record<string, TDraft> = {}
  for (const [key, d] of Object.entries(drafts)) {
    if (d == null) continue
    if (d.kind === 'node' && removedIds.has(d.nodeId)) {
      draftsChanged = true
      continue
    }
    if (savedKeys.has(key)) {
      const submittedMd = submittedByKey.get(key) ?? d.origMd
      if (d.md === submittedMd) {
        draftsChanged = true
        continue
      }
      const savedSha1 = input.savedSha1ByKey?.get(key)
      if (d.kind === 'node' && savedSha1 !== undefined) {
        nextDrafts[key] = { ...d, origMd: submittedMd, baseSha1: savedSha1 }
        if (d.origMd !== submittedMd || d.baseSha1 !== savedSha1) draftsChanged = true
      } else {
        nextDrafts[key] = { ...d, origMd: submittedMd }
        if (d.origMd !== submittedMd) draftsChanged = true
      }
      continue
    }
    nextDrafts[key] = d
  }

  const prunedUndo = pruneHistoryStackForSaved(undoStack, savedKeys, removedIds, savedTitleIds, savedFigureLayoutIds)
  const prunedRedo = pruneHistoryStackForSaved(redoStack, savedKeys, removedIds, savedTitleIds, savedFigureLayoutIds)

  return {
    nextDrafts: draftsChanged ? nextDrafts : drafts,
    nextUndoStack: prunedUndo.nextStack,
    nextRedoStack: prunedRedo.nextStack,
    draftsChanged,
    historyChanged: prunedUndo.changed || prunedRedo.changed,
  }
}

export interface ExternalArtifactSyncInput {
  draft: string
  orig: string
  baseSha1?: string
  saveBusy: boolean
  nextInitialText?: string
  nextInitialOrig?: string
  nextInitialSha1?: string
}

export interface ExternalArtifactSyncResult {
  shouldSync: boolean
  nextDraft: string
  nextOrig: string
  nextBaseSha1?: string
}

/**
 * 节点编辑弹窗（!autoLoad）外部 props 刷新时的基线同步纯函数：
 *  - 若用户尚未手改（draft === orig 且 !saveBusy），外部正文或 sha1 变化时静默刷新 draft / orig / baseSha1；
 *  - 若用户已有未保存手改（draft !== orig），严格保留当前草稿与旧 baseSha1，待用户点击保存时触发 409 ARTIFACT_CONFLICT。
 */
export function resolveExternalArtifactSync(input: ExternalArtifactSyncInput): ExternalArtifactSyncResult {
  if (input.saveBusy || input.nextInitialText === undefined || input.draft !== input.orig) {
    return {
      shouldSync: false,
      nextDraft: input.draft,
      nextOrig: input.orig,
      ...(input.baseSha1 !== undefined ? { nextBaseSha1: input.baseSha1 } : {}),
    }
  }
  const nextDraft = input.nextInitialText
  const nextOrig = input.nextInitialOrig ?? nextDraft
  const nextBaseSha1 = input.nextInitialSha1 !== undefined ? input.nextInitialSha1 : input.baseSha1
  const changed = nextDraft !== input.draft || nextOrig !== input.orig || nextBaseSha1 !== input.baseSha1
  return {
    shouldSync: changed,
    nextDraft,
    nextOrig,
    ...(nextBaseSha1 !== undefined ? { nextBaseSha1 } : {}),
  }
}

export interface ReloadedConflictDraftEntry {
  md: string
  baseSha1: string
}

export interface ReloadConflictDraftsInput<
  TDraft extends ReconcilableDraft = ReconcilableDraft,
  THistory extends ReconcilableHistoryEntry = ReconcilableHistoryEntry,
> {
  drafts: Record<string, TDraft>
  reloadedByKey: ReadonlyMap<string, ReloadedConflictDraftEntry>
  undoStack: ReadonlyArray<THistory>
  redoStack: ReadonlyArray<THistory>
}

export interface ReloadConflictDraftsResult<
  TDraft extends ReconcilableDraft = ReconcilableDraft,
  THistory extends ReconcilableHistoryEntry = ReconcilableHistoryEntry,
> {
  nextDrafts: Record<string, TDraft>
  nextUndoStack: THistory[]
  nextRedoStack: THistory[]
  draftsChanged: boolean
  historyChanged: boolean
}

/**
 * 合稿全文预览冲突精准重载纯函数：
 *  - 仅将 reloadedByKey 命中的冲突节点同步为最新 md / origMd / baseSha1（清空该节脏状态与错误文案），
 *    并从撤销/重做栈中剔除对应已重载冲突节的历史帧；
 *  - 绝对保留其他未冲突章节（及封面）的未保存草稿、原 baseSha1 与对应撤销/重做历史。
 */
export function reconcileReloadedConflictDrafts<
  TDraft extends ReconcilableDraft,
  THistory extends ReconcilableHistoryEntry = ReconcilableHistoryEntry,
>(
  input: ReloadConflictDraftsInput<TDraft, THistory>,
): ReloadConflictDraftsResult<TDraft, THistory> {
  const { drafts, reloadedByKey, undoStack, redoStack } = input
  if (reloadedByKey.size === 0) {
    return {
      nextDrafts: drafts,
      nextUndoStack: [...undoStack],
      nextRedoStack: [...redoStack],
      draftsChanged: false,
      historyChanged: false,
    }
  }
  const reloadedKeys = new Set<string>()
  const nextDrafts: Record<string, TDraft> = {}
  let draftsChanged = false
  for (const [key, d] of Object.entries(drafts)) {
    if (d == null) continue
    if (d.kind === 'node') {
      const fresh = reloadedByKey.get(key)
      if (fresh != null) {
        reloadedKeys.add(key)
        const prevErr = (d as { err?: unknown }).err
        const updated = {
          ...d,
          md: fresh.md,
          origMd: fresh.md,
          baseSha1: fresh.baseSha1,
          ...(typeof prevErr === 'string' ? { err: '' } : {}),
        } as TDraft
        nextDrafts[key] = updated
        if (d.md !== fresh.md || d.origMd !== fresh.md || d.baseSha1 !== fresh.baseSha1 || prevErr !== '') {
          draftsChanged = true
        }
        continue
      }
    }
    nextDrafts[key] = d
  }
  const emptyRemoved = new Set<string>()
  const prunedUndo = pruneHistoryStackForSaved(undoStack, reloadedKeys, emptyRemoved)
  const prunedRedo = pruneHistoryStackForSaved(redoStack, reloadedKeys, emptyRemoved)
  return {
    nextDrafts: draftsChanged ? nextDrafts : drafts,
    nextUndoStack: prunedUndo.nextStack,
    nextRedoStack: prunedRedo.nextStack,
    draftsChanged,
    historyChanged: prunedUndo.changed || prunedRedo.changed,
  }
}
