/**
 * 项目工作台（Work）主分栏内容区与次级业务弹层渲染视图（零 Hook，从 index.ts 拆出）。
 */
import { createElement as h } from 'react'
import { API, apiPost } from './http.js'
import { VersionsPage } from './versions.js'
import { ImportPage } from './import.js'
import { RevisionCenterModal } from './revision.js'
import { DeliverableModal } from './deliverable-modal.js'
import { TransferModal } from './transfer-modal.js'
import { CloudSyncModal } from './cloudsync-modal.js'
import { DepView, OutlineDrawer, Tree, clampCtxMenuPos, countSubtree, findModById, hasDoingInMod, stepCollapseModTree, stepExpandModTree, type CtxMenuState } from './work-tree.js'
import { ContentLinkSheet, ProjectSearchModal, type ActiveSearch } from './search-modal.js'
import { LogSheet, SEL_KEY, writeSel } from './log-sheet.js'
import { Drawer, nodeKindOf } from './unit-panel.js'
import { ProjectCoverPanel, WORK_COVER_SEL_ID, type ProjectCoverSummary } from './project-cover-panel.js'
import type { DocFormatRecord } from '../formatlib.js'
import { AbortModal, AddUnitModal, MoveUnitModal, PickFilesModal, ReclaimModal, RemoveModal, RetryBlockedModal } from './work-modals.js'
import { InfoHelpButton, STAGE_TEXT, Sheet, UiIcon, type AuditData, type MaterialCard, type Mod, type Node, type RState } from './ui-shared.js'
import type { SearchResult, SearchResultItem } from '../search.js'
import type { UnitPatch } from '../api.js'
import type { FreezeSummary } from '../gatelogic.js'
import type { SwThemeMode, SwThemePref, WorkImBridge } from './index-theme-host.js'

export function renderWorkCanvasAndMobileDrawer(ctx: { activeSearch: ActiveSearch | null; all: any; audit: AuditData | null; auditErr: string; busyAny: any; changedUpstreamMap: Record<string, Record<string, string>>; closeSel: () => void; collapsed: Record<string, boolean>; complete: (id: string) => void; costSummaryText: string; costTitle: string; docFormat: DocFormatRecord | null; editUnit: (id: string, fields: UnitPatch) => Promise<boolean>; freezeUnit: (id: string) => Promise<void>; gen: (id: string) => void; hasDeps: any; inlineDirtyRef: { current: boolean }; layoutMode: 'desktop' | 'tablet' | 'mobile'; mediaRevSeq: number; mobilePane: 'tree' | 'detail'; mode: 'module' | 'dep'; mods: Mod[]; narrow: boolean; nodes: any; onBackToTree: any; openIm: any; openOne: (id: string) => void; openOutlineDrawer: () => void; openPick: (id: string, pasteHint?: boolean) => void; openVersionsModal: any; outlineOpen: boolean; path: any; pickSel: (id: string | null) => void; post: (sub: string, body?: Record<string, unknown>) => Promise<boolean>; props: {
  dir: string
  name: string
  toast: (s: string) => void
  onBack: () => void
  startLib?: boolean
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
}; refreshAfterLocalMutation: () => Promise<void>; refreshRevisionCount: () => void; regenBy: (id: string, by: 'config' | 'deps' | 'manual') => void; reject: (id: string, reason: string) => void; reloadAudit: () => Promise<void>; removeInput: (libKey: string) => Promise<boolean>; renameReq: { kind: 'module' | 'unit'; id: string; tick: number } | null; sel: string | null; selNode: any; setActiveSearch: (value: (ActiveSearch | null) | ((prev: ActiveSearch | null) => ActiveSearch | null)) => void; setCollapsed: (value: (Record<string, boolean>) | ((prev: Record<string, boolean>) => Record<string, boolean>)) => void; setCtxMenu: (value: (CtxMenuState | null) | ((prev: CtxMenuState | null) => CtxMenuState | null)) => void; setDelivInitId: any; setDelivOpen: any; setSearchOpen: (value: (boolean) | ((prev: boolean) => boolean)) => void; showOutlineDrawerBtn: any; shownMods: any; shownNodes: any; sign: (id: string) => void; state: RState | null; titleById: any; units: any; filter?: string; projectCoverSummary?: ProjectCoverSummary | null; onCoverChanged?: (summary: ProjectCoverSummary, opts?: { refreshWork?: boolean }) => void; onOpenAssemblePreview?: () => void; onManageChapterKnowledge?: (chapterId: string, chapterTitle: string) => void; onOpenDepsConfig?: (unitId: string) => void }): any {
  const { activeSearch, all, audit, auditErr, busyAny, changedUpstreamMap, closeSel, collapsed, complete, costSummaryText, costTitle, docFormat, editUnit, filter, freezeUnit, gen, hasDeps, inlineDirtyRef, layoutMode, mediaRevSeq, mobilePane, mode, mods, narrow, nodes, onBackToTree, onCoverChanged, onOpenAssemblePreview, openIm, openOne, openOutlineDrawer, openPick, openVersionsModal, outlineOpen, path, pickSel, post, projectCoverSummary, props, refreshAfterLocalMutation, refreshRevisionCount, regenBy, reject, reloadAudit, removeInput, renameReq, sel, selNode, setActiveSearch, setCollapsed, setCtxMenu, setDelivInitId, setDelivOpen, setSearchOpen, showOutlineDrawerBtn, shownMods, shownNodes, sign, state, titleById, units, onManageChapterKnowledge, onOpenDepsConfig } = ctx
  return [
h('div', { className: 'sw-scroll' },
              h('div', { className: 'sw-canvas' },
                // T-05：加载中 / 真空项目给明确空态 —— 不再拿 MOCK 画一套假进度；空项目顶部仍保留专属「文档封面」入口
                state == null
                  ? h('div', { className: 'sw-empty' }, '正在读取…')
                  : units.length === 0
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
                        h('div', { className: 'sw-empty-t' }, '这个项目还没有节点'),
                        h('div', { className: 'sw-empty-b' }, '点上面的「添加」建第一个节点；也可以先按场景模板导入节点。')),
                    ]
                    : mode === 'module'
                      ? h(Tree, {
                        mods: shownMods,
                        sel,
                        onPick: pickSel,
                        collapsed,
                        headingNums: state?.headingNums?.tree,
                        titleOf: (id: string) => titleById.get(id) ?? id,
                        showDeps: hasDeps,
                        changedUpstreamMap,
                        onRename: (id: string, title: string) => editUnit(id, { title }),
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
                        onNodeContextMenu: (n: Node, parentId: string | null, x: number, y: number) => {
                          pickSel(n.id)
                          const parent = parentId ?? (state?.nodes ?? []).find((u) => u.id === n.id)?.parent ?? null
                          setCtxMenu({
                            kind: 'unit',
                            id: n.id,
                            title: n.title,
                            parent,
                            x,
                            y,
                            human: n.human === true,
                            doing: n.status === 'doing',
                            replaceable: n.form == null && n.deliverable !== true,
                          })
                        },
                        toggle: (id: string) => setCollapsed((c) => ({ ...c, [id]: !(c[id] === true) })),
                        onMove: (id: string, parent: string) => { void post('/unit/move', { id, parent }) },
                        onReorder: (id: string, before: string) => { void post('/unit/move', { id, before }) },
                        totalCostText: costSummaryText,
                        totalCostTitle: costTitle,
                        coverEntry: { summary: projectCoverSummary ?? null, filtering: (filter ?? '') !== '' },
                      })
                      : h(DepView, { nodes: shownNodes, all, onPick: pickSel, headingNums: state?.headingNums?.detail, totalCostText: costSummaryText, totalCostTitle: costTitle }),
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
                  onCoverChanged,
                  onOpenAssemblePreview,
                  onBackToTree,
                  onOpenOutline: showOutlineDrawerBtn ? openOutlineDrawer : undefined,
                  outlineOpen,
                  overlay: true,
                  onClose: closeSel,
                })
                : h(Drawer, { key: path + ':' + selNode.id, n: selNode, headingNum: state?.headingNums?.detail?.[selNode.id], headingNums: state?.headingNums?.detail, nodes, depsPool: all, busy: busyAny, toast: props.toast, onWatch: openOne, onOpenIm: (uid: string) => openIm('unit:' + uid), onOpenImReview: (uid: string) => openIm('review:' + uid), onSign: sign, onFreeze: (id: string) => { void freezeUnit(id) }, onGen: gen, onReject: reject, onRegen: regenBy, onComplete: complete, onEdit: editUnit, onRemoveInput: removeInput, dir: path, docFormat, externalMediaRev: mediaRevSeq, activeSearch, onReopenSearch: () => setSearchOpen(true), onClearSearch: () => setActiveSearch(null), onInlineDirtyChange: (d: boolean) => { inlineDirtyRef.current = d }, onPickFiles: (o?: { pasteHint?: boolean }) => { openPick(selNode.id, o?.pasteHint === true) }, onManageChapterKnowledge, onOpenDepsConfig, onOpenVersions: (id: string) => openVersionsModal(id), onOpenDeliverable: (id: string) => { setDelivInitId(id); setDelivOpen(true) }, onDone: refreshAfterLocalMutation, onRevisionChanged: refreshRevisionCount, audit: audit?.units[selNode.id] ?? null, auditErr, onAuditRetry: () => { void reloadAudit() }, onBackToTree, onOpenOutline: showOutlineDrawerBtn ? openOutlineDrawer : undefined, outlineOpen, onClose: closeSel }))
              : null
  ]
}

export function renderWorkOutlineDrawerNode(ctx: { collapsed: Record<string, boolean>; coverSummary?: ProjectCoverSummary | null; mods: Mod[]; outlineOpen: boolean; pickSel: (id: string | null) => void; sel: string | null; setCollapsed: (value: (Record<string, boolean>) | ((prev: Record<string, boolean>) => Record<string, boolean>)) => void; setOutlineOpen: (value: (boolean) | ((prev: boolean) => boolean)) => void; showOutlineDrawerBtn: any; state: RState | null }): any {
  const { collapsed, coverSummary, mods, outlineOpen, pickSel, sel, setCollapsed, setOutlineOpen, showOutlineDrawerBtn, state } = ctx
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
        })
        : null
  ]
}

export function renderWorkOverlaysPart1(ctx: { aborting: boolean; addInit: { kind?: 'task' | 'unit' | 'module'; parent?: string } | null; adding: boolean; affectedIds: any; all: any; allModules: any; audit: AuditData | null; batchQ: string; batchSel: Record<string, boolean>; batching: boolean; blockingIds: any; cloudOpen: boolean; contentLink: boolean; ctxMenu: CtxMenuState | null; ctxMenuRef: { current: HTMLDivElement | null }; delivInitId: any; delivOpen: any; doBatchRegen: (ids: string[]) => Promise<void>; doBatchRegenPicked: (ids: string[]) => Promise<void>; doBatchSign: (ids: string[]) => Promise<void>; freezeInfo: FreezeSummary | null; libOpen: boolean; matchLibAddPrereqs: boolean; matchLibApplying: boolean; matchLibErr: string; matchLibLoading: boolean; matchLibOpen: boolean; matchLibOverwrite: boolean; matchLibPreview: {
    scanned: number
    matched: number
    willApply: number
    skippedCustom: number
    unmatched: number
    missingPrereqs?: boolean
    prereqPreview?: {
      willAdd: number
      source: 'scenario' | 'default'
      scenarioName?: string
      titles: string[]
    }
    items: Array<{
      unitId: string
      title: string
      libKey: string
      libTitle: string
      hasCustomInstruction: boolean
      willApply: boolean
      skillsCount: number
      acceptanceCount: number
    }>
  } | null; mods: Mod[]; moduleOptions: any; moving: string | null; path: any; pausedUnits: any; pending: Record<string, boolean>; pickSel: (id: string | null) => void; pickUnit: any; picking: { id: string; title: string; materials?: MaterialCard[]; inputs?: string[]; pasteHint?: boolean } | null; planPresetRefresh: () => Promise<void>; pollCloudAutoState: () => Promise<void>; presetSheet: any; props: {
  dir: string
  name: string
  toast: (s: string) => void
  onBack: () => void
  startLib?: boolean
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
}; reclaiming: boolean; refresh: () => Promise<void>; refreshAfterLocalMutation: () => Promise<void>; regen: boolean; regenAffected: () => Promise<void>; regenRow: (id: string) => unknown; removeEmptyMod: (id: string, title: string) => Promise<void>; removeInit: { kind?: 'unit' | 'module'; unitId?: string; modId?: string } | null; removing: boolean; retrying: boolean; running: boolean; selNode: any; setAborting: (value: (boolean) | ((prev: boolean) => boolean)) => void; setAddInit: (value: ({ kind?: 'task' | 'unit' | 'module'; parent?: string } | null) | ((prev: { kind?: 'task' | 'unit' | 'module'; parent?: string } | null) => { kind?: 'task' | 'unit' | 'module'; parent?: string } | null)) => void; setAdding: (value: (boolean) | ((prev: boolean) => boolean)) => void; setBatchQ: (value: (string) | ((prev: string) => string)) => void; setBatchSel: (value: (Record<string, boolean>) | ((prev: Record<string, boolean>) => Record<string, boolean>)) => void; setBatching: (value: (boolean) | ((prev: boolean) => boolean)) => void; setCloudOpen: (value: (boolean) | ((prev: boolean) => boolean)) => void; setContentLink: (value: (boolean) | ((prev: boolean) => boolean)) => void; setCtxMenu: (value: (CtxMenuState | null) | ((prev: CtxMenuState | null) => CtxMenuState | null)) => void; setDelivInitId: any; setDelivOpen: any; setLibOpen: (value: (boolean) | ((prev: boolean) => boolean)) => void; setMatchLibAddPrereqs: (value: (boolean) | ((prev: boolean) => boolean)) => void; setMatchLibApplying: (value: (boolean) | ((prev: boolean) => boolean)) => void; setMatchLibErr: (value: (string) | ((prev: string) => string)) => void; setMatchLibLoading: (value: (boolean) | ((prev: boolean) => boolean)) => void; setMatchLibOpen: (value: (boolean) | ((prev: boolean) => boolean)) => void; setMatchLibOverwrite: (value: (boolean) | ((prev: boolean) => boolean)) => void; setMatchLibPreview: (value: ({
    scanned: number
    matched: number
    willApply: number
    skippedCustom: number
    unmatched: number
    missingPrereqs?: boolean
    prereqPreview?: {
      willAdd: number
      source: 'scenario' | 'default'
      scenarioName?: string
      titles: string[]
    }
    items: Array<{
      unitId: string
      title: string
      libKey: string
      libTitle: string
      hasCustomInstruction: boolean
      willApply: boolean
      skillsCount: number
      acceptanceCount: number
    }>
  } | null) | ((prev: {
    scanned: number
    matched: number
    willApply: number
    skippedCustom: number
    unmatched: number
    missingPrereqs?: boolean
    prereqPreview?: {
      willAdd: number
      source: 'scenario' | 'default'
      scenarioName?: string
      titles: string[]
    }
    items: Array<{
      unitId: string
      title: string
      libKey: string
      libTitle: string
      hasCustomInstruction: boolean
      willApply: boolean
      skillsCount: number
      acceptanceCount: number
    }>
  } | null) => {
    scanned: number
    matched: number
    willApply: number
    skippedCustom: number
    unmatched: number
    missingPrereqs?: boolean
    prereqPreview?: {
      willAdd: number
      source: 'scenario' | 'default'
      scenarioName?: string
      titles: string[]
    }
    items: Array<{
      unitId: string
      title: string
      libKey: string
      libTitle: string
      hasCustomInstruction: boolean
      willApply: boolean
      skillsCount: number
      acceptanceCount: number
    }>
  } | null)) => void; setMoving: (value: (string | null) | ((prev: string | null) => string | null)) => void; setPicking: (value: ({ id: string; title: string; materials?: MaterialCard[]; inputs?: string[]; pasteHint?: boolean } | null) | ((prev: { id: string; title: string; materials?: MaterialCard[]; inputs?: string[]; pasteHint?: boolean } | null) => { id: string; title: string; materials?: MaterialCard[]; inputs?: string[]; pasteHint?: boolean } | null)) => void; setReclaiming: (value: (boolean) | ((prev: boolean) => boolean)) => void; setRegen: (value: (boolean) | ((prev: boolean) => boolean)) => void; setRemoveInit: (value: ({ kind?: 'unit' | 'module'; unitId?: string; modId?: string } | null) | ((prev: { kind?: 'unit' | 'module'; unitId?: string; modId?: string } | null) => { kind?: 'unit' | 'module'; unitId?: string; modId?: string } | null)) => void; setRemoving: (value: (boolean) | ((prev: boolean) => boolean)) => void; setRenameReq: (value: ({ kind: 'module' | 'unit'; id: string; tick: number } | null) | ((prev: { kind: 'module' | 'unit'; id: string; tick: number } | null) => { kind: 'module' | 'unit'; id: string; tick: number } | null)) => void; setRetrying: (value: (boolean) | ((prev: boolean) => boolean)) => void; setSel: (value: (string | null) | ((prev: string | null) => string | null)) => void; setSheet: (value: ('none' | 'log') | ((prev: 'none' | 'log') => 'none' | 'log')) => void; setSheetFocusWarn: (value: (boolean) | ((prev: boolean) => boolean)) => void; setTransferOpen: (value: (boolean) | ((prev: boolean) => boolean)) => void; sheet: 'none' | 'log'; sheetFocusWarn: boolean; state: RState | null; transferOpen: boolean; units: any; onManageChapterKnowledge?: (chapterId: string, chapterTitle: string) => void; onReplaceChapterFromKnowledge?: (chapterId: string, chapterTitle: string) => void; onReplaceUnitFromKnowledge?: (unitId: string) => void }): any {
  const { aborting, addInit, adding, affectedIds, all, allModules, audit, batchQ, batchSel, batching, blockingIds, cloudOpen, contentLink, ctxMenu, ctxMenuRef, delivInitId, delivOpen, doBatchRegen, doBatchRegenPicked, doBatchSign, freezeInfo, libOpen, matchLibAddPrereqs, matchLibApplying, matchLibErr, matchLibLoading, matchLibOpen, matchLibOverwrite, matchLibPreview, mods, moduleOptions, moving, path, pausedUnits, pending, pickSel, pickUnit, picking, planPresetRefresh, pollCloudAutoState, presetSheet, props, reclaiming, refresh, refreshAfterLocalMutation, regen, regenAffected, regenRow, removeEmptyMod, removeInit, removing, retrying, running, selNode, setAborting, setAddInit, setAdding, setBatchQ, setBatchSel, setBatching, setCloudOpen, setContentLink, setCtxMenu, setDelivInitId, setDelivOpen, setLibOpen, setMatchLibAddPrereqs, setMatchLibApplying, setMatchLibErr, setMatchLibLoading, setMatchLibOpen, setMatchLibOverwrite, setMatchLibPreview, setMoving, setPicking, setReclaiming, setRegen, setRemoveInit, setRemoving, setRenameReq, setRetrying, setSel, setSheet, setSheetFocusWarn, setTransferOpen, sheet, sheetFocusWarn, state, transferOpen, units, onManageChapterKnowledge, onReplaceChapterFromKnowledge, onReplaceUnitFromKnowledge } = ctx
  return [
matchLibOpen
      ? (() => {
        const willApplyCount = matchLibPreview?.willApply ?? 0
        const willAddPrereqs = matchLibPreview?.missingPrereqs === true && matchLibAddPrereqs && (matchLibPreview?.prereqPreview?.willAdd ?? 0) > 0
        const canConfirm = !matchLibLoading && !matchLibApplying && (willApplyCount > 0 || willAddPrereqs)
        const confirmLabel = matchLibApplying
          ? '写入中…'
          : (willApplyCount > 0 && willAddPrereqs
            ? '确认补齐（含前置环节）'
            : (willApplyCount === 0 && willAddPrereqs
              ? '确认补齐前置环节'
              : '确认补齐（' + String(willApplyCount) + ' 个节点）'))
        return h(Sheet, {
          key: 'match-lib',
          title: '匹配节点库',
          sub: '按章节同名补齐写作指令、技能与验收标准',
          wide: true,
          onClose: () => { if (!matchLibApplying) setMatchLibOpen(false) },
          footer: h('div', { className: 'sw-sheet-f' },
            h('span', { className: 'sw-footl' }, '本地匹配，不影响已有正文与确认状态'),
            h('button', {
              type: 'button',
              className: 'sw-btn',
              disabled: matchLibApplying,
              onClick: () => setMatchLibOpen(false),
            }, '取消'),
            h('button', {
              type: 'button',
              className: 'sw-btn pri',
              disabled: !canConfirm,
              onClick: () => {
                if (matchLibApplying) return
                setMatchLibApplying(true)
                setMatchLibErr('')
                void apiPost<{ ok?: boolean; error?: string; applied?: number; skippedCustom?: number; prereqsAdded?: number }>(
                  API + '/project/match-library',
                  { dialog: path, dryRun: false, overwriteCustom: matchLibOverwrite, addPrereqs: matchLibAddPrereqs },
                ).then((b) => {
                  setMatchLibApplying(false)
                  if (b?.ok !== true) {
                    setMatchLibErr(String(b?.error ?? '写入节点库指令失败'))
                    return
                  }
                  const applied = Number(b.applied ?? 0)
                  const prereqsAdded = Number(b.prereqsAdded ?? 0)
                  setMatchLibOpen(false)
                  if (applied > 0 && prereqsAdded > 0) {
                    props.toast(`已为 ${applied} 个节点补齐节点库指令，并补齐前置环节 ${prereqsAdded} 项`)
                  } else if (prereqsAdded > 0) {
                    props.toast(`已为当前项目补齐前置环节 ${prereqsAdded} 项（不进正文合稿）`)
                  } else {
                    props.toast('已为 ' + String(applied) + ' 个节点补齐同名节点库写作指令与验收标准')
                  }
                  void refreshAfterLocalMutation()
                }).catch((e: unknown) => {
                  setMatchLibApplying(false)
                  setMatchLibErr('写入节点库指令失败：' + (e instanceof Error ? e.message : String(e)))
                })
              },
            }, confirmLabel),
          ),
        },
        h('div', { className: 'sw-form' },
          matchLibLoading
            ? h('div', { className: 'sw-pi-stats' }, '正在本地扫描项目章节与全局节点库…')
            : matchLibPreview != null
              ? [
                h('div', { key: 'sum', className: 'sw-pi-stats' },
                  '共扫描正文节点 ' + String(matchLibPreview.scanned) + ' 个 · '
                  + '命中同名节点库 ' + String(matchLibPreview.matched) + ' 个 · '
                  + '本次将补齐 ' + String(matchLibPreview.willApply) + ' 个'
                  + (matchLibPreview.skippedCustom > 0 ? ' · 跳过自定义指令 ' + String(matchLibPreview.skippedCustom) + ' 个' : ''),
                ),
                matchLibPreview.missingPrereqs === true && (matchLibPreview.prereqPreview?.willAdd ?? 0) > 0
                  ? h('label', { key: 'prereq', className: 'sw-pi-lib', style: { fontSize: '12.5px' } },
                    h('input', {
                      type: 'checkbox',
                      checked: matchLibAddPrereqs,
                      disabled: matchLibApplying,
                      onChange: (e: { target: { checked: boolean } }) => setMatchLibAddPrereqs(e.target.checked),
                    }),
                    '同时补齐前置环节（将新增 ' + String(matchLibPreview.prereqPreview?.willAdd ?? 0) + ' 项：'
                    + ((matchLibPreview.prereqPreview?.titles ?? []).join('、') || '项目关键信息确认')
                    + '，不进正文合稿）',
                  )
                  : null,
                matchLibPreview.skippedCustom > 0 || matchLibOverwrite
                  ? h('label', { key: 'ov', className: 'sw-pi-lib', style: { fontSize: '12.5px' } },
                    h('input', {
                      type: 'checkbox',
                      checked: matchLibOverwrite,
                      disabled: matchLibApplying,
                      onChange: (e: { target: { checked: boolean } }) => {
                        const nextOv = e.target.checked
                        setMatchLibOverwrite(nextOv)
                        setMatchLibLoading(true)
                        setMatchLibErr('')
                        void apiPost<{
                          ok?: boolean
                          error?: string
                          scanned?: number
                          matched?: number
                          willApply?: number
                          skippedCustom?: number
                          unmatched?: number
                          missingPrereqs?: boolean
                          prereqPreview?: {
                            willAdd: number
                            source: 'scenario' | 'default'
                            scenarioName?: string
                            titles: string[]
                          }
                          items?: Array<{
                            unitId: string
                            title: string
                            libKey: string
                            libTitle: string
                            hasCustomInstruction: boolean
                            willApply: boolean
                            skillsCount: number
                            acceptanceCount: number
                          }>
                        }>(API + '/project/match-library', { dialog: path, dryRun: true, overwriteCustom: nextOv, addPrereqs: matchLibAddPrereqs }).then((b) => {
                          setMatchLibLoading(false)
                          if (b?.ok !== true) {
                            setMatchLibErr(String(b?.error ?? '重新扫描失败'))
                            return
                          }
                          setMatchLibPreview({
                            scanned: Number(b.scanned ?? 0),
                            matched: Number(b.matched ?? 0),
                            willApply: Number(b.willApply ?? 0),
                            skippedCustom: Number(b.skippedCustom ?? 0),
                            unmatched: Number(b.unmatched ?? 0),
                            missingPrereqs: b.missingPrereqs === true,
                            prereqPreview: b.prereqPreview,
                            items: Array.isArray(b.items) ? b.items : [],
                          })
                        }).catch((e: unknown) => {
                          setMatchLibLoading(false)
                          setMatchLibErr('重新扫描失败：' + (e instanceof Error ? e.message : String(e)))
                        })
                      },
                    }),
                    '同时覆盖已有手工定制写作指令的节点',
                  )
                  : null,
                matchLibPreview.items.length === 0
                  ? h('div', { key: 'empty', className: 'sw-hint' },
                    willAddPrereqs
                      ? '当前项目中未找到与节点库同名的正文章节，但可直接点击下方按钮无损补齐缺失的前置环节。'
                      : '当前项目中未找到与节点库同名的正文章节，无需修改。',
                  )
                  : h('div', { key: 'list', className: 'sw-ml-list' },
                    ...matchLibPreview.items.map((it) => h('div', { key: it.unitId, className: 'sw-ml-row' + (it.willApply ? '' : ' skip') },
                      h('span', { className: 'sw-pi-pill' }, it.unitId),
                      h('span', { className: 'sw-ml-title', title: it.title }, it.title),
                      h('span', { className: 'sw-ml-key', title: it.libKey }, '→ ' + it.libKey),
                      it.willApply
                        ? h('span', { className: 'sw-pi-tag ok' },
                          '将补齐'
                          + (it.skillsCount > 0 ? ' · ' + String(it.skillsCount) + '技能' : '')
                          + (it.acceptanceCount > 0 ? ' · ' + String(it.acceptanceCount) + '验收' : ''),
                        )
                        : h('span', { className: 'sw-pi-tag blank', title: '该节点已有手工定制指令，默认保留' }, '已有自定义·跳过'),
                    )),
                  ),
              ]
              : null,
          matchLibErr === '' ? null : h('div', { className: 'sw-create-err', role: 'alert' }, matchLibErr),
        ),
        )
      })()
      : null,
    // v0.24.8 批处理：批量确认「待确认」 / 批量重生成「依赖发生变化」
    batching
      ? (() => {
        const signIds = units.filter((u) => u.status !== 'doing' && u.status !== 'canceled' && (u.confirmed !== true || (u.reconfirm != null && u.reconfirm !== 'none'))).map((u) => u.id)
        // ② 依赖发生变化：用外层 `affectedIds`（v0.33.3 起 = depsActionOf.changed，排除"上游至今仍没版本"）
        const blockingList = [...blockingIds]
        const blockingN = blockingList.length
        const recordedN = affectedIds.length - blockingN
        /**
         * ③ v0.48.0：可重新生成的节 = 已生成的正文 / 脚本段（含已确认的）。
         * 人工 / 表单节点不进这个名单（打回接口对它们只会置 blocked，救不回来）；图类节点已下线。
         */
        const regenCand = all.filter((n) => n.status === 'done'
          && (nodeKindOf(n) === 'text' || nodeKindOf(n) === 'script'))
        const q = batchQ.trim().toLowerCase()
        const hit = (n: Node): boolean => q === '' || (n.id + ' ' + n.title).toLowerCase().includes(q)
        const candIds = new Set(regenCand.map((n) => n.id))
        const visible = regenCand.filter(hit)
        const pickedIds = regenCand.filter((n) => batchSel[n.id] === true).map((n) => n.id)
        const allPicked = visible.length > 0 && visible.every((n) => batchSel[n.id] === true)
        /** 一行一个节：勾选框 + 标题 + 当前状态（已确认的会写"会撤回确认"） */
        const row = (n: Node): unknown => h('label', {
          key: 'br-' + n.id, className: 'sw-batch-row',
          title: n.title + ' · ' + (n.stageText ?? STAGE_TEXT[n.stage]) + (n.confirmed === true ? ' · 会撤回确认' : ''),
        },
          h('input', {
            type: 'checkbox', checked: batchSel[n.id] === true, disabled: pending['regenAny'],
            onChange: () => setBatchSel((s) => ({ ...s, [n.id]: !(s[n.id] === true) })),
          }),
          h('span', { className: 'sw-batch-t' }, n.title),
          h('span', { className: 'sw-batch-s' }, n.stageText ?? STAGE_TEXT[n.stage]),
        )
        /** 按模块树渲染（老板要「按章节树勾选」）：空组不出，节点按筛选命中 */
        const walk = (ms: Mod[], depth: number): unknown[] => {
          const out: unknown[] = []
          for (const m of ms) {
            const kids = m.nodes.filter((x) => candIds.has(x.id) && hit(x))
            const sub = walk(m.children, depth + 1)
            if (kids.length === 0 && sub.length === 0) continue
            out.push(h('div', {
              key: 'bm-' + m.id, className: 'sw-batch-mod',
              style: { paddingLeft: String(depth * 12) + 'px' },
            }, m.title))
            for (const x of kids) out.push(row(x))
            out.push(...sub)
          }
          return out
        }
        const tree = walk(mods, 0)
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
            h('button', { type: 'button', className: 'sw-btn', onClick: () => setBatching(false) }, '关闭'),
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
                    className: 'sw-input sw-batch-q', value: batchQ, placeholder: '按标题 / 编号筛选',
                    onInput: (e: { target: { value: string } }) => setBatchQ(e.target.value),
                  }),
                  h('button', {
                    type: 'button',
                    className: 'sw-btn',
                    disabled: pending['regenAny'] || visible.length === 0,
                    title: '勾选当前筛选出来的 ' + String(visible.length) + ' 个',
                    onClick: () => setBatchSel((s) => { const next = { ...s }; for (const x of visible) next[x.id] = true; return next }),
                  }, h(UiIcon, { name: 'check' }), allPicked ? '当前已全选' : '全选当前 (' + String(visible.length) + ')'),
                  h('button', {
                    type: 'button',
                    className: 'sw-btn',
                    disabled: pending['regenAny'] || pickedIds.length === 0,
                    onClick: () => setBatchSel({}),
                  }, h(UiIcon, { name: 'close' }), '清空'),
                  h('span', { className: 'sw-batch-cnt' }, '已选 ' + String(pickedIds.length) + ' / ' + String(visible.length)),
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
              }, '在此章下添加节点'),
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
              }, '在此章下添加子章'),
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
            : [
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
                }, '在同章下添加节点')
                : null,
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
    // 库维护（已冻结）：这个项目的节点表 ↔ 节点库对齐。
    // R13：入口挪到首页项目行的「库维护」，项目顶栏不再常驻；逐节对比/重置在节点内容区。
    libOpen
      ? h(Sheet, {
        key: 'libmgr',
        title: '库维护（已冻结）',
        sub: '这个项目的节点表与节点库对齐（同步与版本入口）',
        onClose: () => setLibOpen(false),
      },
        h('div', { className: 'sw-form' },
          h('div', { className: 'sw-field' },
            h('button', {
              className: 'sw-btn pri',
              disabled: pending['preset'] || state == null,
              title: '按项目绑定的节点库同步节点表：新增缺失、更新结构、把多出来的标为已取消（不动已产出内容与确认状态）',
              onClick: () => { setLibOpen(false); void planPresetRefresh() },
            }, '采纳库变更（已冻结）'),
          ),
          h('div', { className: 'sw-field' },
            h('button', {
              className: 'sw-btn',
              disabled: state == null,
              title: '看全项目：哪些节点有项目覆盖、哪些节点的库内容变了；可批量按节点库重置',
              onClick: () => { setLibOpen(false); setContentLink(true) },
            }, '本项目节点变更总览'),
          ),
          h('div', { className: 'sw-hint' },
            '「采纳库变更」只改节点表结构/开关，不动已产出内容；「本项目节点变更总览」看哪些节被本项目改过、哪些节的库内容更新了。',
            '逐节的「对比节点库 / 按节点库重置」在节点内容区里（点节点即见），这里不再重复放。'),
        ),
      )
      : null,
    // B2「节点库变更总览」：全板总览 + 批量按节点库重置（弹层自己拉 /content/status，不占 /state）
    contentLink
      ? h(ContentLinkSheet, {
        key: 'contentlink',
        dir: path,
        onClose: () => setContentLink(false),
        toast: props.toast,
      })
      : null,
    // §⑥/§⑦「重生成受影响项」：先列清单 + 说清会发生什么，再点确认（不做静默全量重跑）
    regen && freezeInfo != null
      ? h(Sheet, {
        key: 'regen',
        title: '重生成受影响项',
        sub: String(freezeInfo.ids.length) + ' 个受影响',
        onClose: () => setRegen(false),
        footer: h('div', { className: 'sw-sheet-f' },
          h('span', { className: 'sw-footl' },
            freezeInfo.todo.length === 0
              ? '没有可直接批量重新生成的节点：人工/表单节点点下面一行，逐项处理'
              : '批量重新生成用现有「打回」接口（理由写：清单口径变更）；点任一行可跳到该节点'),
          h('span', { className: 'sw-grow' }),
          h('button', { className: 'sw-btn', disabled: pending['regen'], onClick: () => setRegen(false) }, '取消'),
          h('button', {
            className: 'sw-btn pri',
            disabled: pending['regen'] || freezeInfo.todo.length === 0,
            title: freezeInfo.todo.length === 0
              ? '没有可批量重新生成的节点（人工/表单节点需逐项点）'
              : '把 ' + String(freezeInfo.todo.length) + ' 个节点重新生成「待生成/重新生成」，下一轮派工挑中',
            onClick: () => { void regenAffected() },
          }, pending['regen'] ? '重新生成中…' : '重新生成 ' + String(freezeInfo.todo.length) + ' 个待重生成'),
        ),
      },
        h('div', { className: 'sw-form2' },
          h('div', { className: 'sw-form-hint' },
            '变更类型 structure：按新基线重跑的节点先重新生成「待生成」（下一轮派工挑中）；确认口径不受影响的可以不动。'),
          h('div', { className: 'sw-sect-h' }, '将重新生成 ' + String(freezeInfo.todo.length) + ' 个'),
          freezeInfo.todo.length === 0
            ? h('div', { className: 'sw-hint' }, '没有普通节点实例可批量重新生成。')
            : h('div', { className: 'sw-regen' }, ...freezeInfo.todo.map((id) => regenRow(id))),
          freezeInfo.retreated === 0 ? null : h('div', { className: 'sw-sect-h' }, '已重新生成待生成 ' + String(freezeInfo.retreated) + ' 个（跳过）'),
          freezeInfo.skipIds.length === 0
            ? null
            : h('div', { className: 'sw-sect-h' }, '需逐项点 ' + String(freezeInfo.skipIds.length) + ' 个（人工/表单节点，批量重新生成会把它们置阻塞）'),
          freezeInfo.skipIds.length === 0
            ? null
            : h('div', { className: 'sw-regen' }, ...freezeInfo.skipIds.map((id) => regenRow(id))),
        ),
      )
      : null,
    // 「采纳库变更（已冻结）」= 按 lock 逐项升级（D 批）：四组差异 + 点名采纳，不再整包覆盖
    presetSheet,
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

export function renderWorkOverlaysPart2(ctx: { closedRef: { current: boolean }; docFormat: DocFormatRecord | null; importOpen: boolean; inlineDirtyRef: { current: boolean }; mods: Mod[]; nodeById: any; path: any; pendingSwitchSel: { kind: 'sel'; id: string | null } | { kind: 'back' } | null; pickSearchHit: (item: SearchResultItem, occurrence: number) => void; props: {
  dir: string
  name: string
  toast: (s: string) => void
  onBack: () => void
  startLib?: boolean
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
}; refreshAfterLocalMutation: () => Promise<void>; revisionOpen: boolean; searchBusy: boolean; searchCase: boolean; searchContentOnly: boolean; searchErr: string; searchFocusTrigger: { mode: 'search' | 'replace'; seq: number }; searchIncludeSvg: boolean; searchOpen: boolean; searchQuery: string; searchReplaceMode: boolean; searchRes: SearchResult | null; setImportOpen: (value: (boolean) | ((prev: boolean) => boolean)) => void; setPendingSwitchSel: (value: ({ kind: 'sel'; id: string | null } | { kind: 'back' } | null) | ((prev: { kind: 'sel'; id: string | null } | { kind: 'back' } | null) => { kind: 'sel'; id: string | null } | { kind: 'back' } | null)) => void; setRevisionOpen: (value: (boolean) | ((prev: boolean) => boolean)) => void; setRevisionOpenCount: (value: (number) | ((prev: number) => number)) => void; setSearchBusy: (value: (boolean) | ((prev: boolean) => boolean)) => void; setSearchCase: (value: (boolean) | ((prev: boolean) => boolean)) => void; setSearchContentOnly: (value: (boolean) | ((prev: boolean) => boolean)) => void; setSearchErr: (value: (string) | ((prev: string) => string)) => void; setSearchFocusTrigger: (value: ({ mode: 'search' | 'replace'; seq: number }) | ((prev: { mode: 'search' | 'replace'; seq: number }) => { mode: 'search' | 'replace'; seq: number })) => void; setSearchIncludeSvg: (value: (boolean) | ((prev: boolean) => boolean)) => void; setSearchOpen: (value: (boolean) | ((prev: boolean) => boolean)) => void; setSearchQuery: (value: (string) | ((prev: string) => string)) => void; setSearchReplaceMode: (value: (boolean) | ((prev: boolean) => boolean)) => void; setSearchRes: (value: (SearchResult | null) | ((prev: SearchResult | null) => SearchResult | null)) => void; setSel: (value: (string | null) | ((prev: string | null) => string | null)) => void; setVersionsOpen: (value: (boolean) | ((prev: boolean) => boolean)) => void; state: RState | null; toggleVersionsFullscreen: () => void; units: any; versionsFullscreen: boolean; versionsInitialNodeId: string; versionsOpen: boolean }): any {
  const { closedRef, docFormat, importOpen, inlineDirtyRef, mods, nodeById, path, pendingSwitchSel, pickSearchHit, props, refreshAfterLocalMutation, revisionOpen, searchBusy, searchCase, searchContentOnly, searchErr, searchFocusTrigger, searchIncludeSvg, searchOpen, searchQuery, searchReplaceMode, searchRes, setImportOpen, setPendingSwitchSel, setRevisionOpen, setRevisionOpenCount, setSearchBusy, setSearchCase, setSearchContentOnly, setSearchErr, setSearchFocusTrigger, setSearchIncludeSvg, setSearchOpen, setSearchQuery, setSearchReplaceMode, setSearchRes, setSel, setVersionsOpen, state, toggleVersionsFullscreen, units, versionsFullscreen, versionsInitialNodeId, versionsOpen } = ctx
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
    importOpen
      ? h(ImportPage, { key: 'import-modal', dir: path, toast: props.toast, onBack: () => setImportOpen(false) })
      : null,
    versionsOpen
      ? h('div', {
        className: 'sw-imp-overlay sw-vc-overlay' + (versionsFullscreen ? ' is-fullscreen' : ''),
        onMouseDown: (e: { target: unknown; currentTarget: unknown }) => { if (e.target === e.currentTarget) setVersionsOpen(false) },
      },
        h('div', {
          className: 'sw-vc-modal' + (versionsFullscreen ? ' is-fullscreen' : ''),
          onMouseDown: (e: { stopPropagation(): void }) => e.stopPropagation(),
        },
          h(VersionsPage, {
            key: 'versions-modal',
            dir: path,
            docFormat,
            mods,
            headingNums: state?.headingNums,
            initialNodeId: versionsInitialNodeId || undefined,
            fullscreen: versionsFullscreen,
            onToggleFullscreen: toggleVersionsFullscreen,
            toast: props.toast,
            onContentChanged: () => { void refreshAfterLocalMutation() },
            onBack: () => setVersionsOpen(false),
          }),
        ),
      )
      : null
  ]
}
