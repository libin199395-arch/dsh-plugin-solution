/**
 * 项目工作台（Work）主分栏内容区与次级业务弹层渲染视图（零 Hook，从 index.ts 拆出）。
 */
import { createElement as h } from 'react'
import { createPortal } from 'react-dom'
import { VersionsPage, type VersionsInitialCompareReq } from './versions.js'
import { RevisionCenterModal } from './revision.js'
import { DeliverableModal } from './deliverable-modal.js'
import { TransferModal } from './transfer-modal.js'
import { CloudSyncModal } from './cloudsync-modal.js'
import { DepView, OutlineDrawer, Tree, clampCtxMenuPos, countSubtree, findModById, hasDoingInMod, stepCollapseModTree, stepExpandModTree, type CtxMenuState } from './work-tree.js'
import { buildBatchRegenTree, flattenBatchRegenTree, toggleBatchModSelection } from './batch-regen-tree.js'
import { findParentModuleId, type ProjectNodeManagerTab } from './project-node-sync-pane.js'
import { ProjectSearchModal, type ActiveSearch } from './search-modal.js'
import { LogSheet, SEL_KEY, writeSel } from './log-sheet.js'
import { Drawer, nodeKindOf } from './unit-panel.js'
import { ProjectCoverPanel, WORK_COVER_SEL_ID, type ProjectCoverSummary } from './project-cover-panel.js'
import type { DocFormatRecord } from '../formatlib.js'
import { AbortModal, AddUnitModal, MoveUnitModal, PickFilesModal, ReclaimModal, RemoveModal, RetryBlockedModal } from './work-modals.js'
import { InfoHelpButton, STAGE_TEXT, Sheet, UiIcon, type AuditData, type MaterialCard, type Mod, type Node, type RState } from './ui-shared.js'
import type { SearchResult, SearchResultItem } from '../search.js'
import type { UnitPatch } from '../api.js'
import type { SwThemeMode, SwThemePref, WorkImBridge } from './index-theme-host.js'

export function renderWorkCanvasAndMobileDrawer(ctx: { activeSearch: ActiveSearch | null; all: any; audit: AuditData | null; auditErr: string; busyAny: any; changedUpstreamMap: Record<string, Record<string, string>>; closeSel: () => void; collapsed: Record<string, boolean>; complete: (id: string) => void; costSummaryText: string; costTitle: string; coverRevSeq?: number; depsBar?: unknown; docFormat: DocFormatRecord | null; editUnit: (id: string, fields: UnitPatch, opts?: { syncMergedParent?: boolean }) => Promise<boolean>; gen: (id: string) => void; hasDeps: any; inlineDirtyRef: { current: boolean }; layoutMode: 'desktop' | 'tablet' | 'mobile'; mediaRevSeq: number; mobilePane: 'tree' | 'detail'; mode: 'module' | 'dep'; mods: Mod[]; narrow: boolean; nodes: any; onBackToTree: any; openIm: any; openOne: (id: string) => void; openOutlineDrawer: () => void; openPick: (id: string, pasteHint?: boolean) => void; openVersionsModal: any; outlineOpen: boolean; path: any; pickSel: (id: string | null) => void; post: (sub: string, body?: Record<string, unknown>) => Promise<boolean>; props: {
  dir: string
  name: string
  toast: (s: string) => void
  onBack: () => void
  startDeliverableId?: string
  startUnitId?: string
  startView?: 'project' | 'deliverables' | 'versions' | 'assemble' | 'assemble_history' | ''
  startViewSeq?: number
  onOpenIm?: (threadId?: string) => void
  onImBridge?: (bridge: WorkImBridge | null) => void
  tabsbar?: unknown
  themeMode?: SwThemeMode
  themePref?: SwThemePref
  hostDark?: boolean
  onChangeThemePref?: (next: SwThemePref) => void
}; refreshAfterLocalMutation: () => Promise<void>; refreshRevisionCount: () => void; regenBy: (id: string, by: 'config' | 'deps' | 'manual') => void; reject: (id: string, reason: string) => void; reloadAudit: () => Promise<void>; removeInput: (libKey: string) => Promise<boolean>; renameReq: { kind: 'module' | 'unit'; id: string; tick: number } | null; sel: string | null; selNode: any; setActiveSearch: (value: (ActiveSearch | null) | ((prev: ActiveSearch | null) => ActiveSearch | null)) => void; setAdding: (value: (boolean) | ((prev: boolean) => boolean)) => void; setCollapsed: (value: (Record<string, boolean>) | ((prev: Record<string, boolean>) => Record<string, boolean>)) => void; setCtxMenu: (value: (CtxMenuState | null) | ((prev: CtxMenuState | null) => CtxMenuState | null)) => void; setDelivInitId: any; setDelivOpen: any; setSearchOpen: (value: (boolean) | ((prev: boolean) => boolean)) => void; showOutlineDrawerBtn: any; shownMods: any; shownNodes: any; sign: (id: string) => void; state: RState | null; titleById: any; units: any; filter?: string; projectCoverSummary?: ProjectCoverSummary | null; onCoverChanged?: (summary: ProjectCoverSummary, opts?: { refreshWork?: boolean }) => void; onOpenAssemblePreview?: () => void; onManageChapterKnowledge?: (chapterId: string, chapterTitle: string) => void; onOpenDepsConfig?: (unitId: string, tab?: ProjectNodeManagerTab) => void; projectRunActions?: unknown }): any {
  const { activeSearch, all, audit, auditErr, busyAny, changedUpstreamMap, closeSel, collapsed, complete, costSummaryText, costTitle, coverRevSeq, depsBar, docFormat, editUnit, filter, gen, hasDeps, inlineDirtyRef, layoutMode, mediaRevSeq, mobilePane, mode, mods, narrow, nodes, onBackToTree, onCoverChanged, onOpenAssemblePreview, openIm, openOne, openOutlineDrawer, openPick, openVersionsModal, outlineOpen, path, pickSel, post, projectCoverSummary, props, refreshAfterLocalMutation, refreshRevisionCount, regenBy, reject, reloadAudit, removeInput, renameReq, sel, selNode, setActiveSearch, setAdding, setCollapsed, setCtxMenu, setDelivInitId, setDelivOpen, setSearchOpen, showOutlineDrawerBtn, shownMods, shownNodes, sign, state, titleById, onManageChapterKnowledge, onOpenDepsConfig, projectRunActions } = ctx
  return [
    h('div', { className: 'sw-left-tree-island' },
      depsBar ?? null,
      h('div', { className: 'sw-scroll' },
              h('div', { className: 'sw-canvas' },
                // T-05：加载中 / 真空项目给明确空态 —— 不再拿 MOCK 画一套假进度；空项目顶部仍保留专属「文档封面」入口
                state == null
                  ? h('div', { className: 'sw-empty' }, '正在读取…')
                  : mods.length === 0 && all.length === 0
                    ? [
                      h(Tree, {
                        key: 'cover-only-tree',
                        mods: [],
                        sel,
                        onPick: pickSel,
                        collapsed,
                        toggle: () => {},
                        coverEntry: { summary: projectCoverSummary ?? null, filtering: false },
                      }),
                      h('div', { key: 'empty', className: 'sw-empty' },
                        h('div', { className: 'sw-empty-t' }, '这个项目还没有章或节点'),
                        h('div', { className: 'sw-empty-b' }, '点下方按钮新建第一个章或节点；已有章节后可通过右键或悬停「⋯」随时增删。'),
                        (filter ?? '') === ''
                          ? h('div', { className: 'sw-empty-act' },
                            h('button', {
                              type: 'button',
                              className: 'sw-mini',
                              onClick: () => setAdding(true),
                            }, h(UiIcon, { name: 'plus' }), '添加章 / 节点'),
                          )
                          : null,
                      ),
                    ]
                    : mode === 'module'
                      ? h(Tree, {
                        mods: shownMods,
                        fullMods: mods,
                        sel,
                        onPick: pickSel,
                        collapsed,
                        headingNums: state?.headingNums?.tree,
                        titleOf: (id: string) => titleById.get(id) ?? id,
                        showDeps: hasDeps,
                        changedUpstreamMap,
                        onRename: (id: string, title: string, opts?: { syncMergedParent?: boolean }) => editUnit(id, { title }, opts),
                        renameReq,
                        onModContextMenu: (m: Mod, x: number, y: number) => {
                          const full = findModById(mods, m.id) ?? m
                          const parent = (state?.nodes ?? []).find((u) => u.id === m.id)?.parent ?? null
                          setCtxMenu({
                            kind: 'module',
                            id: m.id,
                            title: m.title,
                            parent,
                            x,
                            y,
                            childCount: countSubtree(full),
                            doing: hasDoingInMod(full),
                          })
                        },
                        onNodeContextMenu: (n: Node, parentId: string | null, x: number, y: number, mergedModId?: string | null) => {
                          pickSel(n.id)
                          const mergedId = typeof mergedModId === 'string' && mergedModId !== '' ? mergedModId : undefined
                          const parent = mergedId != null
                            ? (parentId ?? (state?.nodes ?? []).find((u) => u.id === mergedId)?.parent ?? null)
                            : (parentId ?? (state?.nodes ?? []).find((u) => u.id === n.id)?.parent ?? null)
                          const fullMod = mergedId != null ? findModById(mods, mergedId) : null
                          setCtxMenu({
                            kind: 'unit',
                            id: n.id,
                            title: n.title,
                            parent,
                            ...(mergedId != null ? { mergedModId: mergedId } : {}),
                            x,
                            y,
                            human: n.human === true,
                            doing: n.status === 'doing' || (fullMod != null && hasDoingInMod(fullMod)),
                            replaceable: n.form == null && n.deliverable !== true,
                          })
                        },
                        toggle: (id: string) => setCollapsed((c) => ({ ...c, [id]: !(c[id] === true) })),
                        onMove: (id: string, parent: string | null) => { void post('/unit/move', { id, parent }) },
                        onReorder: (id: string, before: string) => { void post('/unit/move', { id, before }) },
                        totalCostText: costSummaryText,
                        totalCostTitle: costTitle,
                        coverEntry: { summary: projectCoverSummary ?? null, filtering: (filter ?? '') !== '' },
                      })
                      : h(DepView, { nodes: shownNodes, all, onPick: pickSel, headingNums: state?.headingNums?.detail, totalCostText: costSummaryText, totalCostTitle: costTitle }),
              ),
      ),
    ),
            narrow && (sel === WORK_COVER_SEL_ID || selNode != null) && (layoutMode !== 'mobile' || mobilePane === 'detail')
              ? (sel === WORK_COVER_SEL_ID
                ? h(ProjectCoverPanel, {
                  key: path + ':' + WORK_COVER_SEL_ID,
                  dir: path,
                  docFormat,
                  toast: props.toast,
                  externalRev: mediaRevSeq,
                  refreshSeq: coverRevSeq,
                  onCoverChanged,
                  onOpenVersions: () => openVersionsModal(WORK_COVER_SEL_ID),
                  onOpenAssemblePreview,
                  onBackToTree,
                  onOpenOutline: showOutlineDrawerBtn ? openOutlineDrawer : undefined,
                  outlineOpen,
                  overlay: true,
                  onClose: closeSel,
                  projectRunActions,
                })
                : h(Drawer, { key: path + ':' + selNode.id, n: selNode, headingNum: state?.headingNums?.detail?.[selNode.id], headingNums: state?.headingNums?.detail, nodes, depsPool: all, busy: busyAny, toast: props.toast, onWatch: openOne, onOpenIm: (uid: string) => openIm('unit:' + uid), onOpenImReview: (uid: string) => openIm('review:' + uid), onSign: sign, onGen: gen, onReject: reject, onRegen: regenBy, onComplete: complete, onEdit: editUnit, onRemoveInput: removeInput, dir: path, docFormat, externalMediaRev: mediaRevSeq, activeSearch, onReopenSearch: () => setSearchOpen(true), onClearSearch: () => setActiveSearch(null), onInlineDirtyChange: (d: boolean) => { inlineDirtyRef.current = d }, onPickFiles: (o?: { pasteHint?: boolean }) => { openPick(selNode.id, o?.pasteHint === true) }, onManageChapterKnowledge, onOpenDepsConfig, onOpenVersions: (id: string) => openVersionsModal(id), onOpenDeliverable: (id: string) => { setDelivInitId(id); setDelivOpen(true) }, onDone: refreshAfterLocalMutation, onRevisionChanged: refreshRevisionCount, audit: audit?.units[selNode.id] ?? null, auditErr, onAuditRetry: () => { void reloadAudit() }, onBackToTree, onOpenOutline: showOutlineDrawerBtn ? openOutlineDrawer : undefined, outlineOpen, onClose: closeSel, projectRunActions }))
              : null
  ]
}

export function renderWorkOutlineDrawerNode(ctx: { collapsed: Record<string, boolean>; coverSummary?: ProjectCoverSummary | null; mods: Mod[]; onBackToTree?: () => void; outlineOpen: boolean; pickSel: (id: string | null) => void; sel: string | null; setCollapsed: (value: (Record<string, boolean>) | ((prev: Record<string, boolean>) => Record<string, boolean>)) => void; setOutlineOpen: (value: (boolean) | ((prev: boolean) => boolean)) => void; showOutlineDrawerBtn: any; state: RState | null }): any {
  const { collapsed, coverSummary, mods, onBackToTree, outlineOpen, pickSel, sel, setCollapsed, setOutlineOpen, showOutlineDrawerBtn, state } = ctx
  return [
outlineOpen && showOutlineDrawerBtn
        ? h(OutlineDrawer, {
          mods,
          sel,
          collapsed,
          headingNums: state?.headingNums?.tree,
          coverSummary,
          onToggle: (id: string) => setCollapsed((c) => ({ ...c, [id]: !(c[id] === true) })),
          onStepExpand: () => setCollapsed((cur) => stepExpandModTree(mods, cur)),
          onStepCollapse: () => setCollapsed((cur) => stepCollapseModTree(mods, cur)),
          onPick: pickSel,
          onClose: () => setOutlineOpen(false),
          onBackToOverview: onBackToTree,
        })
        : null
  ]
}

export function renderWorkOverlaysPart1(ctx: { aborting: boolean; addInit: { kind?: 'task' | 'unit' | 'module'; parent?: string } | null; adding: boolean; affectedIds: any; all: any; allModules: any; audit: AuditData | null; batchCollapsed?: Record<string, boolean>; batchQ: string; batchSel: Record<string, boolean>; batching: boolean; blockingIds: any; cloudOpen: boolean; ctxMenu: CtxMenuState | null; ctxMenuRef: { current: HTMLDivElement | null }; delivInitId: any; delivOpen: any; doBatchRegen: (ids: string[]) => Promise<void>; doBatchRegenPicked: (ids: string[]) => Promise<void>; doBatchSign: (ids: string[]) => Promise<void>; mods: Mod[]; moduleOptions: any; moving: string | null; path: any; pausedUnits: any; pending: Record<string, boolean>; pickSel: (id: string | null) => void; pickUnit: any; picking: { id: string; title: string; materials?: MaterialCard[]; inputs?: string[]; pasteHint?: boolean } | null; pollCloudAutoState: () => Promise<void>; props: {
  dir: string
  name: string
  toast: (s: string) => void
  onBack: () => void
  startDeliverableId?: string
  startUnitId?: string
  startView?: 'project' | 'deliverables' | 'versions' | 'assemble' | 'assemble_history' | ''
  startViewSeq?: number
  onOpenIm?: (threadId?: string) => void
  onImBridge?: (bridge: WorkImBridge | null) => void
  tabsbar?: unknown
  themeMode?: SwThemeMode
  themePref?: SwThemePref
  hostDark?: boolean
  onChangeThemePref?: (next: SwThemePref) => void
}; reclaiming: boolean; refresh: () => Promise<void>; refreshAfterLocalMutation: () => Promise<void>; removeEmptyMod: (id: string, title: string) => Promise<void>; removeInit: { kind?: 'unit' | 'module'; unitId?: string; modId?: string } | null; removing: boolean; retrying: boolean; running: boolean; selNode: any; setAborting: (value: (boolean) | ((prev: boolean) => boolean)) => void; setAddInit: (value: ({ kind?: 'task' | 'unit' | 'module'; parent?: string } | null) | ((prev: { kind?: 'task' | 'unit' | 'module'; parent?: string } | null) => { kind?: 'task' | 'unit' | 'module'; parent?: string } | null)) => void; setAdding: (value: (boolean) | ((prev: boolean) => boolean)) => void; setBatchCollapsed?: (value: (Record<string, boolean>) | ((prev: Record<string, boolean>) => Record<string, boolean>)) => void; setBatchQ: (value: (string) | ((prev: string) => string)) => void; setBatchSel: (value: (Record<string, boolean>) | ((prev: Record<string, boolean>) => Record<string, boolean>)) => void; setBatching: (value: (boolean) | ((prev: boolean) => boolean)) => void; setCloudOpen: (value: (boolean) | ((prev: boolean) => boolean)) => void; setCtxMenu: (value: (CtxMenuState | null) | ((prev: CtxMenuState | null) => CtxMenuState | null)) => void; setDelivInitId: any; setDelivOpen: any; setMoving: (value: (string | null) | ((prev: string | null) => string | null)) => void; setPicking: (value: ({ id: string; title: string; materials?: MaterialCard[]; inputs?: string[]; pasteHint?: boolean } | null) | ((prev: { id: string; title: string; materials?: MaterialCard[]; inputs?: string[]; pasteHint?: boolean } | null) => { id: string; title: string; materials?: MaterialCard[]; inputs?: string[]; pasteHint?: boolean } | null)) => void; setReclaiming: (value: (boolean) | ((prev: boolean) => boolean)) => void; setRemoveInit: (value: ({ kind?: 'unit' | 'module'; unitId?: string; modId?: string } | null) | ((prev: { kind?: 'unit' | 'module'; unitId?: string; modId?: string } | null) => { kind?: 'unit' | 'module'; unitId?: string; modId?: string } | null)) => void; setRemoving: (value: (boolean) | ((prev: boolean) => boolean)) => void; setRenameReq: (value: ({ kind: 'module' | 'unit'; id: string; tick: number } | null) | ((prev: { kind: 'module' | 'unit'; id: string; tick: number } | null) => { kind: 'module' | 'unit'; id: string; tick: number } | null)) => void; setRetrying: (value: (boolean) | ((prev: boolean) => boolean)) => void; setSel: (value: (string | null) | ((prev: string | null) => string | null)) => void; setSheet: (value: ('none' | 'log') | ((prev: 'none' | 'log') => 'none' | 'log')) => void; setSheetFocusWarn: (value: (boolean) | ((prev: boolean) => boolean)) => void; setTransferOpen: (value: (boolean) | ((prev: boolean) => boolean)) => void; sheet: 'none' | 'log'; sheetFocusWarn: boolean; state: RState | null; transferOpen: boolean; units: any; onManageChapterKnowledge?: (chapterId: string, chapterTitle: string) => void; onOpenDepsConfig?: (unitId: string, tab?: ProjectNodeManagerTab) => void; onReplaceChapterFromKnowledge?: (chapterId: string, chapterTitle: string) => void; onReplaceUnitFromKnowledge?: (unitId: string) => void }): any {
  const { aborting, addInit, adding, affectedIds, all, allModules, audit, batchCollapsed = {}, batchQ, batchSel, batching, blockingIds, cloudOpen, ctxMenu, ctxMenuRef, delivInitId, delivOpen, doBatchRegen, doBatchRegenPicked, doBatchSign, mods, moduleOptions, moving, path, pausedUnits, pending, pickSel, pickUnit, picking, pollCloudAutoState, props, reclaiming, refresh, refreshAfterLocalMutation, removeEmptyMod, removeInit, removing, retrying, running, selNode, setAborting, setAddInit, setAdding, setBatchCollapsed, setBatchQ, setBatchSel, setBatching, setCloudOpen, setCtxMenu, setDelivInitId, setDelivOpen, setMoving, setPicking, setReclaiming, setRemoveInit, setRemoving, setRenameReq, setRetrying, setSel, setSheet, setSheetFocusWarn, setTransferOpen, sheet, sheetFocusWarn, state, transferOpen, units, onManageChapterKnowledge, onOpenDepsConfig, onReplaceChapterFromKnowledge, onReplaceUnitFromKnowledge } = ctx
  return [
    // v0.24.8 批处理：批量确认「待确认」 / 批量重生成「依赖发生变化」
    batching
      ? (() => {
        const signIds = units.filter((u: Node) => u.status !== 'doing' && u.status !== 'canceled' && (u.confirmed !== true || (u.reconfirm != null && u.reconfirm !== 'none'))).map((u: Node) => u.id)
        // ② 依赖发生变化：用外层 `affectedIds`（v0.33.3 起 = depsActionOf.changed，排除"上游至今仍没版本"）
        const blockingList = [...blockingIds]
        const blockingN = blockingList.length
        const recordedN = affectedIds.length - blockingN
        /**
         * ③ v0.48.0 / Prompt 616：可重新生成的节 = 已生成的正文 / 脚本段（含已确认的）。
         * 人工 / 表单节点不进这个名单（打回接口对它们只会置 blocked，救不回来）；图类节点已下线。
         */
        const regenCand: Node[] = all.filter((n: Node) => n.status === 'done'
          && (nodeKindOf(n) === 'text' || nodeKindOf(n) === 'script'))
        const candIds = new Set(regenCand.map((n) => n.id))
        const hasSearch = batchQ.trim() !== ''
        const treeRes = buildBatchRegenTree(mods, candIds, batchQ, state?.headingNums?.tree)
        const flatTree = flattenBatchRegenTree(treeRes.items, batchCollapsed, hasSearch)
        const visibleIds = treeRes.visibleIds
        const pickedIds = regenCand.filter((n) => batchSel[n.id] === true).map((n) => n.id)
        const allPicked = visibleIds.length > 0 && visibleIds.every((id) => batchSel[id] === true)
        const canFold = !hasSearch && treeRes.collapsibleModIds.length > 0
        const anyCollapsed = treeRes.collapsibleModIds.some((id) => batchCollapsed[id] === true)
        const allCollapsed = treeRes.collapsibleModIds.length > 0 && treeRes.collapsibleModIds.every((id) => batchCollapsed[id] === true)

        const tree = flatTree.map((item) => {
          if (item.kind === 'mod') {
            const isCollapsed = !hasSearch && batchCollapsed[item.id] === true
            const modPickedN = item.leafIds.filter((id) => batchSel[id] === true).length
            const modAllPicked = item.leafIds.length > 0 && modPickedN === item.leafIds.length
            const modPartial = modPickedN > 0 && !modAllPicked
            return h('div', {
              key: 'bm-' + item.id,
              className: 'sw-batch-mod' + (isCollapsed ? ' is-collapsed' : '') + (modPartial ? ' is-partial' : ''),
              style: { paddingLeft: String(4 + item.depth * 14) + 'px' },
              title: (item.displayNum !== '' ? item.displayNum + ' ' : '') + item.title + '（点击' + (isCollapsed ? '展开' : '折叠') + '）',
              onClick: () => {
                if (hasSearch || setBatchCollapsed == null) return
                setBatchCollapsed((c) => ({ ...c, [item.id]: !isCollapsed }))
              },
            },
              h('span', { className: 'sw-batch-caret', 'aria-hidden': 'true' }, isCollapsed ? '▸' : '▾'),
              h('input', {
                type: 'checkbox',
                className: 'sw-batch-mod-chk',
                checked: modAllPicked,
                disabled: pending['regenAny'] || item.leafIds.length === 0,
                'aria-label': (modAllPicked ? '取消勾选本章：' : '全选本章：') + item.title,
                title: modAllPicked ? '取消勾选本章全部节' : '勾选本章全部 ' + String(item.leafIds.length) + ' 节',
                onClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
                onChange: () => setBatchSel((s) => toggleBatchModSelection(s, item.leafIds)),
              }),
              item.displayNum !== '' ? h('span', { className: 'sw-batch-num is-mod' }, item.displayNum) : null,
              h('span', { className: 'sw-batch-mod-t' }, item.title),
              h('span', { className: 'sw-batch-mod-cnt' + (modPickedN > 0 ? ' has-sel' : '') },
                String(modPickedN) + '/' + String(item.leafIds.length),
              ),
            )
          }
          const n = item.node
          const fullTitle = (item.displayNum !== '' ? item.displayNum + ' ' : '') + n.title
          return h('label', {
            key: 'br-' + n.id,
            className: 'sw-batch-row' + (item.merged ? ' is-merged' : ''),
            style: { paddingLeft: String(8 + item.depth * 14) + 'px' },
            title: fullTitle + ' · ' + (n.stageText ?? STAGE_TEXT[n.stage]) + (n.confirmed === true ? ' · 会撤回确认' : ''),
          },
            h('input', {
              type: 'checkbox', checked: batchSel[n.id] === true, disabled: pending['regenAny'],
              onChange: () => setBatchSel((s) => ({ ...s, [n.id]: !(s[n.id] === true) })),
            }),
            item.displayNum !== '' ? h('span', { className: 'sw-batch-num' }, item.displayNum) : null,
            h('span', { className: 'sw-batch-t' }, n.title),
            h('span', { className: 'sw-batch-s' }, n.stageText ?? STAGE_TEXT[n.stage]),
          )
        })

        return h(Sheet, {
          key: 'batch',
          title: '批处理',
          subMeta: [
            h('span', { key: 'sign', className: 'sw-badge' + (signIds.length > 0 ? ' sw-badge-warn' : '') }, '待确认 ' + String(signIds.length)),
            h('span', { key: 'aff', className: 'sw-badge' + (affectedIds.length > 0 ? ' sw-badge-warn' : '') }, '依赖变化 ' + String(affectedIds.length)),
            h('span', { key: 'regen', className: 'sw-badge' }, '可重做 ' + String(regenCand.length)),
          ],
          headAction: h(InfoHelpButton, {
            title: '批处理说明',
            items: [
              { label: '批量确认', value: '一次性标记所有未确认节点（含未生成章节）为已确认' },
              { label: '依赖发生变化', value: '上游版本变化不挡合稿，可按需重跑（会消耗额度），退回后自动开跑无需再点「开工」' },
              { label: '重新生成已生成的节', value: '撤回确认并退回待重生成后自动开跑，旧版均完整保留在「版本记录」中' },
            ],
          }),
          onClose: () => setBatching(false),
          footer: h('div', { className: 'sw-sheet-f' },
            h('span', { className: 'sw-footl' },
              pickedIds.length > 0
                ? '已选 ' + String(pickedIds.length) + ' 个节点，旧版将保留在版本记录中'
                : '勾选需要重做的节后即可执行',
            ),
            h('button', {
              type: 'button',
              className: 'sw-btn danger',
              disabled: pending['regenAny'] || pickedIds.length === 0,
              title: pickedIds.length === 0 ? '先勾选要重做的节' : '撤回确认并退回重生成这些节（会自动开跑；旧版留在版本记录里）',
              onClick: () => { void doBatchRegenPicked(pickedIds) },
            },
              h(UiIcon, { name: 'refresh' }),
              pending['regenAny'] ? '提交中…' : '撤回确认并重新生成 (' + String(pickedIds.length) + ')',
            ),
          ),
        },
          h('div', { className: 'sw-batch' },
            h('div', { className: 'sw-batch-quick' },
              h('div', { className: 'sw-batch-quick-l' },
                h('span', { className: 'sw-batch-quick-t' }, '批量确认「待确认」'),
                h('span', { className: 'sw-badge' + (signIds.length > 0 ? ' sw-badge-warn' : '') }, String(signIds.length) + ' 个'),
              ),
              h('div', { className: 'sw-batch-quick-r' },
                h('button', {
                  type: 'button',
                  className: 'sw-btn pri',
                  disabled: pending['sign'] || signIds.length === 0,
                  onClick: () => { void doBatchSign(signIds) },
                }, h(UiIcon, { name: 'check' }), '全部确认 (' + String(signIds.length) + ')'),
              ),
            ),
            h('div', { className: 'sw-batch-quick' },
              h('div', { className: 'sw-batch-quick-l' },
                h('span', { className: 'sw-batch-quick-t' }, '重新生成「依赖发生变化」'),
                h('span', { className: 'sw-badge' + (blockingN > 0 ? ' sw-badge-warn' : '') }, '上游更新 ' + String(blockingN)),
                h('span', { className: 'sw-badge' }, '仅记录 ' + String(recordedN)),
              ),
              h('div', { className: 'sw-batch-quick-r' },
                blockingN > 0 && recordedN > 0
                  ? [
                    h('button', {
                      key: 'blk',
                      type: 'button',
                      className: 'sw-btn',
                      disabled: pending['reject'] || blockingN === 0,
                      title: '只重跑真正受上游内容更新影响的节点',
                      onClick: () => { void doBatchRegen(blockingList) },
                    }, h(UiIcon, { name: 'refresh' }), '仅重跑上游更新 (' + String(blockingN) + ')'),
                    h('button', {
                      key: 'all',
                      type: 'button',
                      className: 'sw-btn danger',
                      disabled: pending['reject'] || affectedIds.length === 0,
                      onClick: () => { void doBatchRegen(affectedIds) },
                    }, h(UiIcon, { name: 'refresh' }), '全部重跑 (' + String(affectedIds.length) + ')'),
                  ]
                  : h('button', {
                    type: 'button',
                    className: 'sw-btn danger',
                    disabled: pending['reject'] || affectedIds.length === 0,
                    onClick: () => { void doBatchRegen(affectedIds) },
                  }, h(UiIcon, { name: 'refresh' }), '退回并重跑 (' + String(affectedIds.length) + ')'),
              ),
            ),
            h('div', { className: 'sw-block sw-batch-main' },
              h('div', { className: 'sw-block-h' }, '重新生成已生成的节'),
              h('div', { className: 'sw-block-b sw-batch-sec' },
                h('div', { className: 'sw-batch-tools' },
                  h('input', {
                    className: 'sw-input sw-batch-q', value: batchQ, placeholder: '按章节编号或标题筛选',
                    onInput: (e: { target: { value: string } }) => setBatchQ(e.target.value),
                  }),
                  treeRes.collapsibleModIds.length > 0
                    ? h('div', { className: 'sw-batch-foldgrp', role: 'group', 'aria-label': '展开或收起章节' },
                      h('button', {
                        type: 'button',
                        className: 'sw-btn',
                        disabled: !canFold || !anyCollapsed,
                        title: '展开全部章节',
                        onClick: () => setBatchCollapsed?.({}),
                      }, '展开'),
                      h('button', {
                        type: 'button',
                        className: 'sw-btn',
                        disabled: !canFold || allCollapsed,
                        title: '收起全部章节',
                        onClick: () => {
                          const next: Record<string, boolean> = {}
                          for (const id of treeRes.collapsibleModIds) next[id] = true
                          setBatchCollapsed?.(next)
                        },
                      }, '收起'),
                    )
                    : null,
                  h('button', {
                    type: 'button',
                    className: 'sw-btn',
                    disabled: pending['regenAny'] || visibleIds.length === 0,
                    title: '勾选当前筛选出来的 ' + String(visibleIds.length) + ' 个',
                    onClick: () => setBatchSel((s) => { const next = { ...s }; for (const id of visibleIds) next[id] = true; return next }),
                  }, h(UiIcon, { name: 'check' }), allPicked ? '当前已全选' : '全选当前 (' + String(visibleIds.length) + ')'),
                  h('button', {
                    type: 'button',
                    className: 'sw-btn',
                    disabled: pending['regenAny'] || pickedIds.length === 0,
                    onClick: () => setBatchSel({}),
                  }, h(UiIcon, { name: 'close' }), '清空'),
                  h('span', { className: 'sw-batch-cnt' }, '已选 ' + String(pickedIds.length) + ' / ' + String(visibleIds.length)),
                ),
                h('div', { className: 'sw-batch-list' },
                  tree.length === 0
                    ? h('div', { className: 'sw-hint', key: 'none' }, regenCand.length === 0 ? '没有已生成的节可重生成。' : '没有匹配的节。')
                    : tree),
              ),
            ),
          ),
        )
      })()
      : null,
    sheet === 'none'
      ? null
      : h(Sheet, { title: '运行日志', wide: true, onClose: () => { setSheet('none'); setSheetFocusWarn(false) } },
        // 节页签要按项目的模块树分组：/log 的 UnitLog 没有 parent，父子链只能从 /state 的 nodes 拿
        // v0.17.5：focusWarn 进 key —— 从「警告」数点进来会重新挂载，高亮动画每次都从零开始
        h(LogSheet, {
          key: path + (sheetFocusWarn ? ':warn' : ''),
          dir: path,
          warnings: state?.warnings ?? [],
          nodes: state?.nodes ?? [],
          headingNums: state?.headingNums?.detail,
          focusWarn: sheetFocusWarn,
          audit: audit?.units ?? {},
          onSelectNode: (id: string) => {
            pickSel(id)
            setSheet('none')
            setSheetFocusWarn(false)
          },
        }),
      ),
    ctxMenu == null
      ? null
      : (() => {
        const pos = clampCtxMenuPos(ctxMenu.x, ctxMenu.y)
        const closeCtx = (): void => setCtxMenu(null)
        return h('div', {
          key: 'ctxmenu',
          ref: ctxMenuRef,
          className: 'sw-ctxmenu',
          role: 'menu',
          style: { left: String(pos.left) + 'px', top: String(pos.top) + 'px' },
          onContextMenu: (e: { preventDefault(): void; stopPropagation(): void }) => { e.preventDefault(); e.stopPropagation() },
        },
          ctxMenu.kind === 'module'
            ? [
              h('button', {
                key: 'add-sibling-mod',
                type: 'button',
                role: 'menuitem',
                className: 'sw-ctxitem',
                onClick: () => {
                  const modId = ctxMenu.id
                  const parentId = findParentModuleId(mods, modId)
                  closeCtx()
                  setAddInit({ kind: 'module', parent: parentId })
                  setAdding(true)
                },
              }, '添加同级章'),
              h('button', {
                key: 'add-unit',
                type: 'button',
                role: 'menuitem',
                className: 'sw-ctxitem',
                onClick: () => {
                  const modId = ctxMenu.id
                  closeCtx()
                  setAddInit({ kind: 'unit', parent: modId })
                  setAdding(true)
                },
              }, '添加下一级节'),
              h('button', {
                key: 'add-mod',
                type: 'button',
                role: 'menuitem',
                className: 'sw-ctxitem',
                onClick: () => {
                  const modId = ctxMenu.id
                  closeCtx()
                  setAddInit({ kind: 'module', parent: modId })
                  setAdding(true)
                },
              }, '添加下一级子章'),
              h('div', { key: 'sep-content', className: 'sw-ctxsep', role: 'separator' }),
              h('button', {
                key: 'chapter-kb',
                type: 'button',
                role: 'menuitem',
                className: 'sw-ctxitem',
                onClick: () => {
                  const modId = ctxMenu.id
                  const modTitle = ctxMenu.title
                  closeCtx()
                  onManageChapterKnowledge?.(modId, modTitle)
                },
              }, '配置本章知识库…'),
              h('button', {
                key: 'chapter-kb-replace',
                type: 'button',
                role: 'menuitem',
                className: 'sw-ctxitem',
                onClick: () => {
                  const modId = ctxMenu.id
                  const modTitle = ctxMenu.title
                  closeCtx()
                  onReplaceChapterFromKnowledge?.(modId, modTitle)
                },
              }, '从知识库替换本章内容…'),
              h('button', {
                key: 'rename',
                type: 'button',
                role: 'menuitem',
                className: 'sw-ctxitem',
                onClick: () => {
                  const modId = ctxMenu.id
                  closeCtx()
                  setRenameReq((r) => ({ kind: 'module', id: modId, tick: (r?.tick ?? 0) + 1 }))
                },
              }, '重命名'),
              h('div', { key: 'sep', className: 'sw-ctxsep', role: 'separator' }),
              h('button', {
                key: 'rm',
                type: 'button',
                role: 'menuitem',
                className: 'sw-ctxitem danger',
                disabled: ctxMenu.doing === true,
                onClick: () => {
                  const target = ctxMenu
                  closeCtx()
                  if (target.doing === true) {
                    props.toast('该章下有正在生成中的节点，请先中止或等待完成后再删除')
                    return
                  }
                  if ((target.childCount ?? 0) === 0) {
                    void removeEmptyMod(target.id, target.title)
                    return
                  }
                  setRemoveInit({ kind: 'module', modId: target.id })
                  setRemoving(true)
                },
              }, ctxMenu.doing === true ? '删除此章（有节点生成中）' : '删除此章'),
            ]
            : ctxMenu.mergedModId != null
              ? [
                h('button', {
                  key: 'node-config',
                  type: 'button',
                  role: 'menuitem',
                  className: 'sw-ctxitem',
                  onClick: () => {
                    const unitId = ctxMenu.id
                    closeCtx()
                    onOpenDepsConfig?.(unitId, 'config')
                  },
                }, '节点配置…'),
                h('button', {
                  key: 'rename',
                  type: 'button',
                  role: 'menuitem',
                  className: 'sw-ctxitem',
                  onClick: () => {
                    const unitId = ctxMenu.id
                    closeCtx()
                    setRenameReq((r) => ({ kind: 'unit', id: unitId, tick: (r?.tick ?? 0) + 1 }))
                  },
                }, '重命名'),
                ctxMenu.replaceable !== false
                  ? h('button', {
                    key: 'unit-kb-replace',
                    type: 'button',
                    role: 'menuitem',
                    className: 'sw-ctxitem',
                    disabled: ctxMenu.doing === true,
                    onClick: () => {
                      const target = ctxMenu
                      closeCtx()
                      if (target.doing === true) return
                      onReplaceUnitFromKnowledge?.(target.id)
                    },
                  }, ctxMenu.doing === true ? '从知识库替换（生成中不可替）' : '从知识库替换本节内容…')
                  : null,
                h('div', { key: 'sep-struct', className: 'sw-ctxsep', role: 'separator' }),
                ctxMenu.parent != null && ctxMenu.parent !== ''
                  ? h('button', {
                    key: 'add-sibling',
                    type: 'button',
                    role: 'menuitem',
                    className: 'sw-ctxitem',
                    onClick: () => {
                      const p = ctxMenu.parent!
                      closeCtx()
                      setAddInit({ kind: 'unit', parent: p })
                      setAdding(true)
                    },
                  }, '添加同级节')
                  : null,
                h('button', {
                  key: 'add-sibling-mod',
                  type: 'button',
                  role: 'menuitem',
                  className: 'sw-ctxitem',
                  onClick: () => {
                    const modId = ctxMenu.mergedModId!
                    const parentId = findParentModuleId(mods, modId)
                    closeCtx()
                    setAddInit({ kind: 'module', parent: parentId })
                    setAdding(true)
                  },
                }, '添加同级章'),
                h('button', {
                  key: 'add-child-unit',
                  type: 'button',
                  role: 'menuitem',
                  className: 'sw-ctxitem',
                  onClick: () => {
                    const modId = ctxMenu.mergedModId!
                    closeCtx()
                    setAddInit({ kind: 'unit', parent: modId })
                    setAdding(true)
                  },
                }, '添加下一级节'),
                h('button', {
                  key: 'add-child-mod',
                  type: 'button',
                  role: 'menuitem',
                  className: 'sw-ctxitem',
                  onClick: () => {
                    const modId = ctxMenu.mergedModId!
                    closeCtx()
                    setAddInit({ kind: 'module', parent: modId })
                    setAdding(true)
                  },
                }, '添加下一级子章'),
                h('button', {
                  key: 'merged-kb',
                  type: 'button',
                  role: 'menuitem',
                  className: 'sw-ctxitem',
                  onClick: () => {
                    const modId = ctxMenu.mergedModId!
                    const title = ctxMenu.title
                    closeCtx()
                    onManageChapterKnowledge?.(modId, title)
                  },
                }, '配置本节知识库…'),
                h('div', { key: 'sep', className: 'sw-ctxsep', role: 'separator' }),
                h('button', {
                  key: 'rm',
                  type: 'button',
                  role: 'menuitem',
                  className: 'sw-ctxitem danger',
                  disabled: ctxMenu.doing === true,
                  onClick: () => {
                    const target = ctxMenu
                    closeCtx()
                    if (target.doing === true) return
                    setRemoveInit({ kind: 'module', modId: target.mergedModId })
                    setRemoving(true)
                  },
                }, ctxMenu.doing === true ? '删除此节（生成中不可删）' : '删除此节'),
              ]
              : [
                h('button', {
                  key: 'node-config',
                  type: 'button',
                  role: 'menuitem',
                  className: 'sw-ctxitem',
                  onClick: () => {
                    const unitId = ctxMenu.id
                    closeCtx()
                    onOpenDepsConfig?.(unitId, 'config')
                  },
                }, '节点配置…'),
                h('button', {
                  key: 'rename',
                  type: 'button',
                  role: 'menuitem',
                  className: 'sw-ctxitem',
                  onClick: () => {
                    const unitId = ctxMenu.id
                    closeCtx()
                    setRenameReq((r) => ({ kind: 'unit', id: unitId, tick: (r?.tick ?? 0) + 1 }))
                  },
                }, '重命名'),
                ctxMenu.replaceable !== false
                  ? h('button', {
                    key: 'unit-kb-replace',
                    type: 'button',
                    role: 'menuitem',
                    className: 'sw-ctxitem',
                    disabled: ctxMenu.doing === true,
                    onClick: () => {
                      const target = ctxMenu
                      closeCtx()
                      if (target.doing === true) return
                      onReplaceUnitFromKnowledge?.(target.id)
                    },
                  }, ctxMenu.doing === true ? '从知识库替换（生成中不可替）' : '从知识库替换本节内容…')
                  : null,
                ...(ctxMenu.parent != null && ctxMenu.parent !== ''
                  ? [
                    h('div', { key: 'sep-struct', className: 'sw-ctxsep', role: 'separator' }),
                    h('button', {
                      key: 'add-sibling',
                      type: 'button',
                      role: 'menuitem',
                      className: 'sw-ctxitem',
                      onClick: () => {
                        const p = ctxMenu.parent!
                        closeCtx()
                        setAddInit({ kind: 'unit', parent: p })
                        setAdding(true)
                      },
                    }, '添加同级节'),
                  ]
                  : []),
                h('div', { key: 'sep', className: 'sw-ctxsep', role: 'separator' }),
                h('button', {
                  key: 'rm',
                  type: 'button',
                  role: 'menuitem',
                  className: 'sw-ctxitem danger',
                  disabled: ctxMenu.doing === true,
                  onClick: () => {
                    const target = ctxMenu
                    closeCtx()
                    if (target.doing === true) return
                    setRemoveInit({ kind: 'unit', unitId: target.id })
                    setRemoving(true)
                  },
                }, ctxMenu.doing === true ? '删除此节点（生成中不可删）' : '删除此节点'),
              ],
        )
      })(),
    adding
      ? (() => {
        const unitMetaById = new Map((state?.units ?? []).map((u) => [u.id, u]))
        return h(AddUnitModal, {
          key: 'add',
          dir: path,
          modules: allModules,
          units: (state?.nodes ?? []).map((n) => {
            const meta = unitMetaById.get(n.id)
            return {
              id: n.id,
              parent: n.parent,
              type: n.type,
              title: n.title,
              card: meta?.card ?? '',
              output: meta?.output ?? '',
            }
          }),
          initialKind: addInit?.kind,
          initialParent: addInit?.parent,
          onDone: refresh,
          onClose: () => { setAdding(false); setAddInit(null) },
          toast: props.toast,
        })
      })()
      : null,
    picking == null
      ? null
      : h(PickFilesModal, {
        key: 'pick',
        dir: path,
        unit: pickUnit ?? picking,
        pasteHint: picking.pasteHint === true,
        onDone: refresh,
        onClose: () => setPicking(null),
        toast: props.toast,
      }),
    removing
      ? h(RemoveModal, {
        key: 'rm',
        dir: path,
        selectedUnit: selNode != null ? { id: selNode.id, title: selNode.title } : null,
        deletableUnits: all.map((n) => ({ id: n.id, title: n.title })),
        modules: allModules,
        nodes: state?.nodes ?? [],
        units: state?.units ?? [],
        headingNums: state?.headingNums?.detail,
        initialKind: removeInit?.kind,
        initialUnitId: removeInit?.unitId,
        initialModId: removeInit?.modId,
        onDone: refresh,
        onClose: () => { setRemoving(false); setRemoveInit(null) },
        toast: props.toast,
      })
      : null,
    reclaiming
      ? h(ReclaimModal, {
        key: 'rc',
        dir: path,
        running,
        blockedCount: pausedUnits.length,
        onRetryBlocked: () => { setReclaiming(false); setRetrying(true) },
        onDone: refresh,
        onClose: () => setReclaiming(false),
        toast: props.toast,
      })
      : null,
    // R10：重试阻塞（失败暂停）—— 批量清 paused 再派工，回收/开工都不处理这一档
    retrying
      ? h(RetryBlockedModal, {
        key: 'rt',
        dir: path,
        blocked: pausedUnits.map((n) => ({ id: n.id, title: n.title, reason: n.reject ?? '' })),
        onDone: refresh,
        onClose: () => setRetrying(false),
        toast: props.toast,
      })
      : null,
    moving == null
      ? null
      : h(MoveUnitModal, {
        key: 'mv',
        dir: path,
        unit: { id: moving, title: all.find((x) => x.id === moving)?.title ?? '' },
        modules: moduleOptions,
        onDone: refresh,
        onClose: () => setMoving(null),
        toast: props.toast,
      }),
    aborting
      ? h(AbortModal, {
        key: 'ab',
        dir: path,
        inFlight: units.filter((u) => u.status === 'doing').map((u) => u.id),
        onDone: refresh,
        onClose: () => setAborting(false),
        toast: props.toast,
      })
      : null,
    transferOpen
      ? h(TransferModal, {
        key: 'transfer-proj',
        projectDir: path,
        projectName: props.name,
        defaultTab: 'project',
        onClose: () => setTransferOpen(false),
        toast: props.toast,
      })
      : null,
    cloudOpen
      ? h(CloudSyncModal, {
        key: 'cloudsync-proj',
        currentProjectDir: path,
        currentProjectName: props.name,
        onClose: () => {
          setCloudOpen(false)
          void pollCloudAutoState()
        },
        toast: props.toast,
        onStatusChange: () => { void pollCloudAutoState() },
        onAutoSyncChange: () => { void pollCloudAutoState() },
        onSynced: (info) => {
          void pollCloudAutoState()
          if (info.action === 'pull') void refresh()
        },
      })
      : null,
    delivOpen
      ? h(DeliverableModal, {
        key: 'deliverables',
        dir: path,
        initialId: delivInitId,
        toast: props.toast,
        onClose: () => { setDelivOpen(false); setDelivInitId('') },
        onJumpToNode: (id: string) => { setDelivOpen(false); setDelivInitId(''); setSel(id) },
        onBoardChanged: () => { void refreshAfterLocalMutation() },
      })
      : null
  ]
}

export function renderWorkOverlaysPart2(ctx: { closedRef: { current: boolean }; docFormat: DocFormatRecord | null; inlineDirtyRef: { current: boolean }; mods: Mod[]; nodeById: any; path: any; pendingSwitchSel: { kind: 'sel'; id: string | null } | { kind: 'back' } | null; pickSearchHit: (item: SearchResultItem, occurrence: number) => void; props: {
  dir: string
  name: string
  toast: (s: string) => void
  onBack: () => void
  startDeliverableId?: string
  startUnitId?: string
  startView?: 'project' | 'deliverables' | 'versions' | 'assemble' | 'assemble_history' | ''
  startViewSeq?: number
  onOpenIm?: (threadId?: string) => void
  onImBridge?: (bridge: WorkImBridge | null) => void
  tabsbar?: unknown
  themeMode?: SwThemeMode
  themePref?: SwThemePref
  hostDark?: boolean
  onChangeThemePref?: (next: SwThemePref) => void
}; refreshAfterLocalMutation: () => Promise<void>; revisionOpen: boolean; searchBusy: boolean; searchCase: boolean; searchContentOnly: boolean; searchErr: string; searchFocusTrigger: { mode: 'search' | 'replace'; seq: number }; searchIncludeSvg: boolean; searchOpen: boolean; searchQuery: string; searchReplaceMode: boolean; searchRes: SearchResult | null; setPendingSwitchSel: (value: ({ kind: 'sel'; id: string | null } | { kind: 'back' } | null) | ((prev: { kind: 'sel'; id: string | null } | { kind: 'back' } | null) => { kind: 'sel'; id: string | null } | { kind: 'back' } | null)) => void; setRevisionOpen: (value: (boolean) | ((prev: boolean) => boolean)) => void; setRevisionOpenCount: (value: (number) | ((prev: number) => number)) => void; setSearchBusy: (value: (boolean) | ((prev: boolean) => boolean)) => void; setSearchCase: (value: (boolean) | ((prev: boolean) => boolean)) => void; setSearchContentOnly: (value: (boolean) | ((prev: boolean) => boolean)) => void; setSearchErr: (value: (string) | ((prev: string) => string)) => void; setSearchFocusTrigger: (value: ({ mode: 'search' | 'replace'; seq: number }) | ((prev: { mode: 'search' | 'replace'; seq: number }) => { mode: 'search' | 'replace'; seq: number })) => void; setSearchIncludeSvg: (value: (boolean) | ((prev: boolean) => boolean)) => void; setSearchOpen: (value: (boolean) | ((prev: boolean) => boolean)) => void; setSearchQuery: (value: (string) | ((prev: string) => string)) => void; setSearchReplaceMode: (value: (boolean) | ((prev: boolean) => boolean)) => void; setSearchRes: (value: (SearchResult | null) | ((prev: SearchResult | null) => SearchResult | null)) => void; setSel: (value: (string | null) | ((prev: string | null) => string | null)) => void; setVersionsDirectCompare?: (value: boolean | ((prev: boolean) => boolean)) => void; setVersionsOpen: (value: (boolean) | ((prev: boolean) => boolean)) => void; closeVersionsModal?: () => void; state: RState | null; toggleVersionsFullscreen: () => void; units: any; versionsCompareReq: VersionsInitialCompareReq | null; versionsDirectCompare?: boolean; versionsFullscreen: boolean; versionsInitialNodeId: string; versionsOpen: boolean }): any {
  const { closeVersionsModal, closedRef, docFormat, inlineDirtyRef, mods, nodeById, path, pendingSwitchSel, pickSearchHit, props, refreshAfterLocalMutation, revisionOpen, searchBusy, searchCase, searchContentOnly, searchErr, searchFocusTrigger, searchIncludeSvg, searchOpen, searchQuery, searchReplaceMode, searchRes, setPendingSwitchSel, setRevisionOpen, setRevisionOpenCount, setSearchBusy, setSearchCase, setSearchContentOnly, setSearchErr, setSearchFocusTrigger, setSearchIncludeSvg, setSearchOpen, setSearchQuery, setSearchReplaceMode, setSearchRes, setSel, setVersionsDirectCompare, setVersionsOpen, state, toggleVersionsFullscreen, units, versionsCompareReq, versionsDirectCompare, versionsFullscreen, versionsInitialNodeId, versionsOpen } = ctx
  return [
pendingSwitchSel != null
      ? h('div', {
        key: 'inline-switch-guard',
        className: 'sw-vnote-mask',
        onClick: (e: { target: unknown; currentTarget: unknown; stopPropagation?: () => void }) => {
          e.stopPropagation?.()
          if (e.target === e.currentTarget) setPendingSwitchSel(null)
        },
      },
        h('div', {
          className: 'sw-vnote-box',
          role: 'dialog',
          'aria-modal': 'true',
          'aria-label': '未保存的就地编辑改动',
          onClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
        },
          h('div', { className: 'sw-vnote-hd' },
            h('div', { className: 'sw-vnote-hd-main' },
              h('div', { className: 'sw-vnote-title' }, '当前节点有未保存改动'),
              h('div', { className: 'sw-vnote-sub' }, pendingSwitchSel.kind === 'back'
                ? '返回首页将丢弃当前就地编辑的未保存修改，请选择继续编辑或放弃修改。'
                : '切换节点将丢弃当前就地编辑的未保存修改，请选择继续编辑或放弃修改。'),
            ),
            h('button', { type: 'button', className: 'sw-x', title: '继续编辑', onClick: () => setPendingSwitchSel(null) }, '×'),
          ),
          h('div', { className: 'sw-vnote-ft' },
            h('button', {
              type: 'button',
              className: 'sw-btn',
              onClick: () => {
                const pending = pendingSwitchSel
                inlineDirtyRef.current = false
                setPendingSwitchSel(null)
                if (pending.kind === 'back') {
                  props.onBack()
                  return
                }
                closedRef.current = false
                setSel(pending.id)
                if (pending.id != null) writeSel(SEL_KEY + path, pending.id)
              },
            }, '放弃修改'),
            h('span', { className: 'sw-grow' }),
            h('button', {
              type: 'button',
              className: 'sw-btn pri',
              onClick: () => setPendingSwitchSel(null),
            }, '继续编辑'),
          ),
        ),
      )
      : null,
    searchOpen
      ? h(ProjectSearchModal, {
        key: 'search-modal-' + path,
        dir: path,
        query: searchQuery,
        caseSensitive: searchCase,
        contentOnly: searchContentOnly,
        includeSvg: searchIncludeSvg,
        replaceMode: searchReplaceMode,
        focusTrigger: searchFocusTrigger,
        result: searchRes,
        busy: searchBusy,
        err: searchErr,
        nodeById,
        headingNums: state?.headingNums?.detail,
        onQueryChange: setSearchQuery,
        onCaseChange: setSearchCase,
        onContentOnlyChange: setSearchContentOnly,
        onIncludeSvgChange: setSearchIncludeSvg,
        onReplaceModeChange: setSearchReplaceMode,
        onResult: (r, e, b) => { setSearchRes(r); setSearchErr(e); setSearchBusy(b) },
        onAfterReplace: () => { void refreshAfterLocalMutation() },
        toast: props.toast,
        onPick: pickSearchHit,
        onClose: () => setSearchOpen(false),
      })
      : null,
    revisionOpen
      ? h(RevisionCenterModal, {
        key: 'revision-modal-' + path,
        dir: path,
        nodes: units.map((n) => ({
          id: n.id,
          title: n.title,
          type: 'task',
          status: n.status,
          confirmed: n.confirmed,
          output: n.output,
        })),
        headingNums: state?.headingNums?.detail,
        toast: props.toast,
        onClose: () => setRevisionOpen(false),
        onBoardChanged: () => { void refreshAfterLocalMutation() },
        onOpenCountChange: (c: number) => setRevisionOpenCount(c),
        onOpenGlobalReplace: (kw: string) => {
          setRevisionOpen(false)
          if (kw.trim() !== '') setSearchQuery(kw.trim())
          setSearchReplaceMode(true)
          setSearchOpen(true)
          setSearchFocusTrigger((prev) => ({ mode: 'replace', seq: prev.seq + 1 }))
        },
      })
      : null,
    versionsOpen
      ? (() => {
        const handleCloseVersions = (): void => {
          if (closeVersionsModal != null) closeVersionsModal()
          else setVersionsOpen(false)
        }
        const directMode = versionsDirectCompare ?? (versionsCompareReq != null && (versionsCompareReq.nodeId ?? '').trim() !== '')
        const overlayEl = h('div', {
          className: directMode
            ? 'sw-vc-direct-host'
            : ('sw-imp-overlay sw-vc-overlay' + (versionsFullscreen ? ' is-fullscreen' : '')),
          onMouseDown: directMode
            ? undefined
            : (e: { target: unknown; currentTarget: unknown }) => { if (e.target === e.currentTarget) handleCloseVersions() },
        },
          h('div', {
            className: directMode
              ? 'sw-vc-direct-slot'
              : ('sw-vc-modal sw-split-shell' + (versionsFullscreen ? ' is-fullscreen' : '')),
            onMouseDown: directMode ? undefined : (e: { stopPropagation(): void }) => e.stopPropagation(),
          },
            h(VersionsPage, {
              key: 'versions-modal',
              dir: path,
              docFormat,
              mods,
              headingNums: state?.headingNums,
              initialNodeId: versionsInitialNodeId || undefined,
              initialCompareReq: versionsCompareReq,
              fullscreen: versionsFullscreen,
              onToggleFullscreen: toggleVersionsFullscreen,
              toast: props.toast,
              onContentChanged: () => { void refreshAfterLocalMutation() },
              onDirectCompareChange: setVersionsDirectCompare,
              onBack: handleCloseVersions,
            }),
          ),
        )
        return typeof document !== 'undefined' && document.body != null
          ? createPortal(overlayEl, document.body)
          : overlayEl
      })()
      : null
  ]
}
