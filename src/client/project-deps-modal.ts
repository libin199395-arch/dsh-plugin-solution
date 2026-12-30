/**
 * 项目级「节点管理」三页签一体化工作台（Prompt 388 / Prompt 574 / Prompt 606）。
 *
 * 左上角分段切换器支持在「节点配置」「配置依赖」与「与节点库同步」间无损切换：
 * - 节点配置（默认打开，左树右编，拆入 project-node-config-pane.ts）：自动定位当前节点，支持标题、产物、技能、模型与推理、
 *   提示词/模板/脚本、验收标准、前置依赖跳转、参考素材/知识库/原件库引用、本地上传成品及表单节点设计器；
 * - 配置依赖（左树右编，与节点配置共享章节树与选中节点记忆）：单节点依赖编排、整章批量依赖编排、实时开工波次分层预览与原子保存；
 * - 与节点库同步（拆入 project-node-sync-pane.ts）：首次切入懒加载扫描（POST /project/match-library），支持无损补齐前置环节与覆盖定制重扫；
 * - 切节点、切页签、关闭弹窗或按 Esc 时均具备统一未保存草稿保护守卫，绝不静默丢稿。
 */
import { createElement as h, useMemo, useRef, useState } from 'react'
import { API, apiPost } from './http.js'
import { InfoHelpButton, Sheet, UiIcon, type Mod, type Node } from './ui-shared.js'
import { SplitModalWinControls } from './split-modal-shell.js'
import { displayHeadingNum } from './work-tree.js'
import {
  MAX_EXTERNAL_DEPS_PER_UNIT_UI,
  applyChapterBatchDep,
  applyChapterBatchExternalDep,
  buildMergedDepsMap,
  buildMergedExternalDepsMap,
  computeDepWavesPreview,
  computeReverseDependents,
  diffProjectDepsDraft,
  diffProjectExternalDepsDraft,
  isSameExternalDepRef,
  mergeBatchDepsUpdates,
  normalizeExternalDepList,
  resolveExternalDepDisplayItems,
  summarizeExternalDepHealth,
  wouldCreateDepCycle,
  type ExternalDepRefLike,
} from './project-deps-logic.js'
import {
  renderProjectNodeSyncBody,
  renderProjectNodeSyncFooter,
  useProjectNodeSyncState,
  type ProjectNodeManagerTab,
} from './project-node-sync-pane.js'
import {
  ProjectNodeConfigPane,
  resolveConfigTargetNodeId,
  resolveProjectNodeManagerInitialTab,
  type ProjectNodeConfigHandle,
} from './project-node-config-pane.js'
import type { UnitPatch } from '../api.js'

export const PDEPS_FULLSCREEN_KEY = 'sw-pdeps-fullscreen'

export function readPdepsFullscreenPref(
  storage?: { getItem(key: string): string | null } | null,
): boolean {
  try {
    const st = storage !== undefined ? storage : (typeof localStorage !== 'undefined' ? localStorage : null)
    return st?.getItem(PDEPS_FULLSCREEN_KEY) === '1'
  } catch {
    return false
  }
}

export function writePdepsFullscreenPref(
  on: boolean,
  storage?: { setItem(key: string, value: string): void } | null,
): void {
  try {
    const st = storage !== undefined ? storage : (typeof localStorage !== 'undefined' ? localStorage : null)
    st?.setItem(PDEPS_FULLSCREEN_KEY, on ? '1' : '0')
  } catch {
    /* 隐私模式忽略 */
  }
}

export interface ProjectDepsModalProps {
  dir: string
  projectName: string
  mods: Mod[]
  nodes: Node[]
  /** 全部节点（含模块，供节点配置内来源标签与重名校验使用；缺省自动回退 nodes） */
  allNodes?: Array<{ id: string; title: string; parent?: string | null; type?: string }>
  headingNums?: { tree?: Record<string, string>; detail?: Record<string, string> }
  initialUnitId?: string | null
  initialTab?: ProjectNodeManagerTab
  busy?: boolean
  toast: (s: string) => void
  onEditUnit?: (id: string, fields: UnitPatch, opts?: { syncMergedParent?: boolean }) => Promise<boolean>
  onRemoveInput?: (libKey: string) => Promise<boolean>
  onPickFiles?: (unitId: string, opts?: { pasteHint?: boolean }) => void
  onManageChapterKnowledge?: (chapterId: string, chapterTitle: string) => void
  onSaved: () => void | Promise<void>
  onClose: () => void
}

type TreeFilter = 'all' | 'hasDeps' | 'noDeps' | 'dirty'
type ConfigKindFilter = 'all' | 'text' | 'form' | 'fixed' | 'script'
type ExtUnitKindFilter = 'all' | 'text' | 'form' | 'script' | 'figure'
type ViewMode = 'edit' | 'waves'
type Selection = { kind: 'unit'; id: string } | { kind: 'module'; id: string } | null
type PendingConfigGuard =
  | { kind: 'close' }
  | { kind: 'tab'; tab: ProjectNodeManagerTab; focusUnitId?: string; focusExternal?: boolean }
  | { kind: 'select'; sel: Selection }

interface ExternalCandidateProject {
  dir: string
  id: string
  name: string
  scenario: string
  tasks: number
  done: number
  updatedAt?: string
}

interface ExternalCandidateModule {
  id: string
  title: string
  parent: string | null
  headingNum: string
}

interface ExternalCandidateUnit {
  id: string
  title: string
  parent: string | null
  headingNum: string
  kind: 'form' | 'figure' | 'script' | 'text' | 'unknown'
  status: string
  confirmed: boolean
  hasOutput: boolean
  productCount: number
  outputVersion?: { n?: number } | null
}

interface ExternalSourceDetail {
  project: { dir: string; id: string; name: string }
  modules: ExternalCandidateModule[]
  units: ExternalCandidateUnit[]
}

const EXT_CAND_KIND_LABEL: Record<ExternalCandidateUnit['kind'], string> = {
  form: '表单',
  script: '脚本',
  figure: '图件',
  text: '正文',
  unknown: '',
}

const EXT_CAND_KIND_FILTERS: Array<{ key: ExtUnitKindFilter; label: string }> = [
  { key: 'all', label: '全部' },
  { key: 'text', label: '正文' },
  { key: 'form', label: '表单' },
  { key: 'script', label: '脚本' },
  { key: 'figure', label: '图件' },
]

/** 轻量 GET JSON 封装（直接使用全局 fetch，不新增 ./http.js 运行时命名导入） */
async function fetchCandidateJson<T>(url: string): Promise<T> {
  if (typeof fetch !== 'function') {
    throw new Error('当前环境不支持读取候选项目')
  }
  const resp = await fetch(url, { credentials: 'same-origin' })
  const raw = await resp.text()
  let parsed: unknown = null
  if (raw.trim() !== '') {
    try {
      parsed = JSON.parse(raw)
    } catch {
      parsed = null
    }
  }
  if (!resp.ok) {
    const errMsg = parsed != null && typeof parsed === 'object' && typeof (parsed as { error?: unknown }).error === 'string'
      ? (parsed as { error: string }).error
      : ('请求失败（HTTP ' + String(resp.status) + '）')
    throw new Error(errMsg)
  }
  if (parsed == null || typeof parsed !== 'object') {
    throw new Error('接口返回格式异常')
  }
  return parsed as T
}

function extCandidateStatusInfo(u: ExternalCandidateUnit): { label: string; cls: string } {
  if (u.status === 'done' && u.hasOutput) return { label: '就绪', cls: 'is-green' }
  if (u.status === 'done' && !u.hasOutput) return { label: '产物缺失', cls: 'is-red' }
  return { label: '未完成', cls: 'is-amber' }
}

interface ModIndexData {
  modById: Map<string, Mod>
  modLevelById: Map<string, number>
  chapterTaskIdsByModId: Map<string, string[]>
  parentModTitleByUnitId: Map<string, string>
  orderedUnits: Node[]
}

function configKindOf(n: Node): Exclude<ConfigKindFilter, 'all'> {
  if (n.form != null) return 'form'
  if (n.mode === 'fixed' && typeof n.cmd === 'string' && n.cmd.trim().startsWith('script:')) return 'script'
  if (n.mode === 'fixed' || n.scripted === true) return 'fixed'
  return 'text'
}

function configKindBadgeOf(n: Node): { label: string; cls: string } | null {
  const k = configKindOf(n)
  if (k === 'form') return { label: '表单', cls: 'is-form' }
  if (k === 'script') return { label: '脚本', cls: 'is-script' }
  if (k === 'fixed') return { label: '模板', cls: 'is-fixed' }
  return null
}

function buildModIndex(mods: Mod[], nodes: Node[]): ModIndexData {
  const activeById = new Map<string, Node>()
  for (const n of nodes) {
    if (n.status !== 'canceled') activeById.set(n.id, n)
  }

  const modById = new Map<string, Mod>()
  const modLevelById = new Map<string, number>()
  const chapterTaskIdsByModId = new Map<string, string[]>()
  const parentModTitleByUnitId = new Map<string, string>()
  const orderedUnits: Node[] = []
  const seenUnits = new Set<string>()

  const walk = (m: Mod, level: number): string[] => {
    modById.set(m.id, m)
    modLevelById.set(m.id, level)
    const ids: string[] = []
    for (const u of m.nodes) {
      const live = activeById.get(u.id)
      if (live == null) continue
      ids.push(live.id)
      parentModTitleByUnitId.set(live.id, m.title)
      if (!seenUnits.has(live.id)) {
        seenUnits.add(live.id)
        orderedUnits.push(live)
      }
    }
    for (const child of m.children) {
      const subIds = walk(child, level + 1)
      for (const sid of subIds) ids.push(sid)
    }
    chapterTaskIdsByModId.set(m.id, ids)
    return ids
  }

  for (const m of mods) walk(m, 0)
  for (const n of nodes) {
    if (n.status === 'canceled' || seenUnits.has(n.id)) continue
    seenUnits.add(n.id)
    orderedUnits.push(n)
  }

  return { modById, modLevelById, chapterTaskIdsByModId, parentModTitleByUnitId, orderedUnits }
}

export function ProjectDepsModal(props: ProjectDepsModalProps): unknown {
  const activeNodes = useMemo(
    () => props.nodes.filter((n) => n.status !== 'canceled'),
    [props.nodes],
  )
  const modIndex = useMemo(
    () => buildModIndex(props.mods, activeNodes),
    [props.mods, activeNodes],
  )
  const nodeById = useMemo(
    () => new Map(activeNodes.map((n) => [n.id, n])),
    [activeNodes],
  )

  const [activeTab, setActiveTab] = useState<ProjectNodeManagerTab>(
    () => resolveProjectNodeManagerInitialTab(props.initialTab),
  )
  const [viewMode, setViewMode] = useState<ViewMode>('edit')
  const [treeQuery, setTreeQuery] = useState('')
  const [treeFilter, setTreeFilter] = useState<TreeFilter>('all')
  const [configKindFilter, setConfigKindFilter] = useState<ConfigKindFilter>('all')
  const [collapsedMods, setCollapsedMods] = useState<Record<string, boolean>>({})
  const [selection, setSelection] = useState<Selection>(() => {
    const targetId = resolveConfigTargetNodeId(modIndex.orderedUnits, props.initialUnitId)
    if (targetId !== '') return { kind: 'unit', id: targetId }
    if (props.mods.length > 0) return { kind: 'module', id: props.mods[0].id }
    return null
  })
  const [draftDepsById, setDraftDepsById] = useState<Record<string, string[]>>({})
  const [draftExternalDepsById, setDraftExternalDepsById] = useState<Record<string, ExternalDepRefLike[]>>({})
  const [candQuery, setCandQuery] = useState('')
  const [onlySelectedCands, setOnlySelectedCands] = useState(false)
  const [batchQuery, setBatchQuery] = useState('')
  // 跨项目只读参考懒加载选择器状态（默认折叠，点开才请求候选接口）
  const [extPickerOpen, setExtPickerOpen] = useState(false)
  const [extBatchPickerOpen, setExtBatchPickerOpen] = useState(false)
  const [extProjectsLoaded, setExtProjectsLoaded] = useState(false)
  const [extProjectsLoading, setExtProjectsLoading] = useState(false)
  const [extProjectsErr, setExtProjectsErr] = useState('')
  const [extProjects, setExtProjects] = useState<ExternalCandidateProject[]>([])
  const [extProjQuery, setExtProjQuery] = useState('')
  const [extSelectedSourceDir, setExtSelectedSourceDir] = useState('')
  const [extSourceCache, setExtSourceCache] = useState<Record<string, ExternalSourceDetail>>({})
  const [extSourceLoading, setExtSourceLoading] = useState(false)
  const [extSourceErr, setExtSourceErr] = useState('')
  const [extUnitQuery, setExtUnitQuery] = useState('')
  const [extUnitKindFilter, setExtUnitKindFilter] = useState<ExtUnitKindFilter>('all')
  const extProjectsReqSeqRef = useRef(0)
  const extSourceReqSeqRef = useRef(0)
  const [saving, setSaving] = useState(false)
  const [saveErr, setSaveErr] = useState('')
  const [askClose, setAskClose] = useState(false)

  // 「节点配置」页签脏态与统一未保存守卫
  const [configDirty, setConfigDirty] = useState(false)
  const [configDirtyMsg, setConfigDirtyMsg] = useState<string | null>(null)
  const [configSaving, setConfigSaving] = useState(false)
  const [pendingConfigGuard, setPendingConfigGuard] = useState<PendingConfigGuard | null>(null)
  const configHandleRef = useRef<ProjectNodeConfigHandle | null>(null)

  const [isFullscreen, setIsFullscreen] = useState<boolean>(() => readPdepsFullscreenPref())
  const toggleFullscreen = (): void => {
    setIsFullscreen((prev) => {
      const next = !prev
      writePdepsFullscreenPref(next)
      return next
    })
  }
  const syncState = useProjectNodeSyncState({
    dir: props.dir,
    active: activeTab === 'sync',
    toast: props.toast,
    onSaved: props.onSaved,
  })

  const mergedDepsMap = useMemo(
    () => buildMergedDepsMap(activeNodes, draftDepsById),
    [activeNodes, draftDepsById],
  )
  const mergedExternalDepsMap = useMemo(
    () => buildMergedExternalDepsMap(activeNodes, draftExternalDepsById),
    [activeNodes, draftExternalDepsById],
  )
  const localDirtyUpdates = useMemo(
    () => diffProjectDepsDraft(activeNodes, draftDepsById),
    [activeNodes, draftDepsById],
  )
  const extDirtyUpdates = useMemo(
    () => diffProjectExternalDepsDraft(activeNodes, draftExternalDepsById),
    [activeNodes, draftExternalDepsById],
  )
  const dirtyUpdates = useMemo(
    () => mergeBatchDepsUpdates(localDirtyUpdates, extDirtyUpdates),
    [localDirtyUpdates, extDirtyUpdates],
  )
  const dirtyIdSet = useMemo(
    () => new Set(dirtyUpdates.map((u) => u.id)),
    [dirtyUpdates],
  )
  const wavesPreview = useMemo(
    () => (activeTab === 'deps' && viewMode === 'waves' ? computeDepWavesPreview(modIndex.orderedUnits, mergedDepsMap) : []),
    [activeTab, viewMode, modIndex.orderedUnits, mergedDepsMap],
  )

  const loadExtProjects = async (force = false): Promise<void> => {
    if (!force && extProjectsLoaded) return
    const seq = ++extProjectsReqSeqRef.current
    setExtProjectsLoading(true)
    setExtProjectsErr('')
    try {
      const data = await fetchCandidateJson<{
        ok?: boolean
        projects?: ExternalCandidateProject[]
        error?: string
      }>(API + '/external-dep/candidates?project=' + encodeURIComponent(props.dir))
      if (extProjectsReqSeqRef.current !== seq) return
      if (data?.ok !== true) {
        setExtProjectsErr(String(data?.error ?? '读取候选项目列表失败'))
        return
      }
      setExtProjects(Array.isArray(data.projects) ? data.projects : [])
      setExtProjectsLoaded(true)
    } catch (e: unknown) {
      if (extProjectsReqSeqRef.current !== seq) return
      setExtProjectsErr(e instanceof Error ? e.message : String(e))
    } finally {
      if (extProjectsReqSeqRef.current === seq) setExtProjectsLoading(false)
    }
  }

  const loadExtSource = async (sourceDir: string, force = false): Promise<void> => {
    const cleanDir = sourceDir.trim()
    if (cleanDir === '') return
    setExtSelectedSourceDir(cleanDir)
    setExtSourceErr('')
    if (!force && Object.prototype.hasOwnProperty.call(extSourceCache, cleanDir)) {
      setExtSourceLoading(false)
      return
    }
    const seq = ++extSourceReqSeqRef.current
    setExtSourceLoading(true)
    try {
      const url = API + '/external-dep/candidates?project=' + encodeURIComponent(props.dir)
        + '&source=' + encodeURIComponent(cleanDir)
      const data = await fetchCandidateJson<{
        ok?: boolean
        project?: { dir: string; id: string; name: string }
        modules?: ExternalCandidateModule[]
        units?: ExternalCandidateUnit[]
        error?: string
      }>(url)
      if (extSourceReqSeqRef.current !== seq) return
      if (data?.ok !== true || data.project == null) {
        setExtSourceErr(String(data?.error ?? '读取来源项目节点清单失败'))
        return
      }
      const detail: ExternalSourceDetail = {
        project: data.project,
        modules: Array.isArray(data.modules) ? data.modules : [],
        units: Array.isArray(data.units) ? data.units : [],
      }
      setExtSourceCache((prev) => ({ ...prev, [cleanDir]: detail }))
    } catch (e: unknown) {
      if (extSourceReqSeqRef.current !== seq) return
      setExtSourceErr(e instanceof Error ? e.message : String(e))
    } finally {
      if (extSourceReqSeqRef.current === seq) setExtSourceLoading(false)
    }
  }

  const treeNums = props.headingNums?.tree ?? {}
  const detailNums = props.headingNums?.detail ?? {}

  const unitNumOf = (n: Node): string => (
    displayHeadingNum(detailNums[n.id] ?? treeNums[n.id], n.title, false)
  )
  const modNumOf = (m: Mod, level: number): string => (
    m.doc === false ? '' : displayHeadingNum(treeNums[m.id] ?? detailNums[m.id], m.title, level === 0)
  )
  const unitLabelOf = (n: Node): string => {
    const num = unitNumOf(n)
    return num !== '' ? num + ' ' + n.title : n.title
  }
  const modLabelOf = (m: Mod, level: number): string => {
    const num = modNumOf(m, level)
    return num !== '' ? num + ' ' + m.title : m.title
  }

  const filterCounts = useMemo(() => {
    let hasDeps = 0
    let noDeps = 0
    for (const n of activeNodes) {
      const len = (mergedDepsMap.get(n.id) ?? []).length + (mergedExternalDepsMap.get(n.id) ?? []).length
      if (len > 0) hasDeps += 1
      else noDeps += 1
    }
    return { all: activeNodes.length, hasDeps, noDeps, dirty: dirtyUpdates.length }
  }, [activeNodes, mergedDepsMap, mergedExternalDepsMap, dirtyUpdates.length])

  const kindCounts = useMemo(() => {
    let text = 0
    let form = 0
    let fixed = 0
    let script = 0
    for (const n of activeNodes) {
      const k = configKindOf(n)
      if (k === 'form') form += 1
      else if (k === 'script') script += 1
      else if (k === 'fixed') fixed += 1
      else text += 1
    }
    return { all: activeNodes.length, text, form, fixed, script }
  }, [activeNodes])

  const effectiveSel: Selection = useMemo(() => {
    if (selection != null) {
      if (selection.kind === 'unit' && nodeById.has(selection.id)) return selection
      if (selection.kind === 'module' && modIndex.modById.has(selection.id)) return selection
    }
    const fallbackId = resolveConfigTargetNodeId(modIndex.orderedUnits, null)
    if (fallbackId !== '') return { kind: 'unit', id: fallbackId }
    if (props.mods.length > 0) return { kind: 'module', id: props.mods[0].id }
    return null
  }, [selection, nodeById, modIndex.modById, modIndex.orderedUnits, props.mods])

  /** 「节点配置」页签当前聚焦的任务节点（若在配置依赖页选中了整章，则自动定位本章首节或项目首节） */
  const effectiveConfigUnit: Node | null = useMemo(() => {
    if (effectiveSel?.kind === 'unit') return nodeById.get(effectiveSel.id) ?? null
    if (effectiveSel?.kind === 'module') {
      const modIds = modIndex.chapterTaskIdsByModId.get(effectiveSel.id) ?? []
      for (const id of modIds) {
        const hit = nodeById.get(id)
        if (hit != null) return hit
      }
    }
    const fallbackId = resolveConfigTargetNodeId(modIndex.orderedUnits, null)
    return fallbackId !== '' ? (nodeById.get(fallbackId) ?? null) : null
  }, [effectiveSel, nodeById, modIndex.chapterTaskIdsByModId, modIndex.orderedUnits])

  const isConfigDirtyNow = (): boolean => configDirty || configHandleRef.current?.isDirty() === true
  const busyLock = saving || syncState.applying || configSaving

  const executePendingConfigAction = (act: PendingConfigGuard): void => {
    setPendingConfigGuard(null)
    setConfigDirty(false)
    setConfigDirtyMsg(null)
    if (act.kind === 'select') {
      setSelection(act.sel)
      return
    }
    if (act.kind === 'tab') {
      if (act.focusUnitId != null && act.focusUnitId !== '') {
        setSelection({ kind: 'unit', id: act.focusUnitId })
        if (act.tab === 'deps') setViewMode('edit')
      }
      if (act.tab === 'deps' && act.focusExternal === true) {
        setExtPickerOpen(true)
        void loadExtProjects(false)
      }
      setAskClose(false)
      setActiveTab(act.tab)
      return
    }
    // act.kind === 'close'
    if (dirtyUpdates.length > 0) {
      setActiveTab('deps')
      setAskClose(true)
      return
    }
    props.onClose()
  }

  const saveConfigAndProceed = async (): Promise<void> => {
    if (pendingConfigGuard == null || configSaving) return
    const target = pendingConfigGuard
    const ok = configHandleRef.current != null ? await configHandleRef.current.save() : true
    if (ok) executePendingConfigAction(target)
  }

  const abandonConfigAndProceed = (): void => {
    if (pendingConfigGuard == null) return
    const target = pendingConfigGuard
    configHandleRef.current?.abandon()
    executePendingConfigAction(target)
  }

  const requestSwitchTab = (
    nextTab: ProjectNodeManagerTab,
    focusUnitId?: string,
    focusExternal = false,
  ): void => {
    if (busyLock) return
    if (nextTab === activeTab && (focusUnitId == null || focusUnitId === '') && !focusExternal) return
    if (activeTab === 'config' && nextTab !== 'config' && isConfigDirtyNow()) {
      setPendingConfigGuard({ kind: 'tab', tab: nextTab, focusUnitId, focusExternal })
      return
    }
    setPendingConfigGuard(null)
    setAskClose(false)
    if (focusUnitId != null && focusUnitId !== '') {
      setSelection({ kind: 'unit', id: focusUnitId })
      if (nextTab === 'deps') setViewMode('edit')
    }
    if (nextTab === 'deps' && focusExternal) {
      setExtPickerOpen(true)
      void loadExtProjects(false)
    }
    setActiveTab(nextTab)
  }

  const requestSelectUnit = (unitId: string): void => {
    if (busyLock) return
    if (activeTab === 'config' && effectiveConfigUnit != null && effectiveConfigUnit.id !== unitId && isConfigDirtyNow()) {
      setPendingConfigGuard({ kind: 'select', sel: { kind: 'unit', id: unitId } })
      return
    }
    setPendingConfigGuard(null)
    setSelection({ kind: 'unit', id: unitId })
  }

  const setUnitDraft = (unitId: string, nextDeps: string[]): void => {
    setSaveErr('')
    setDraftDepsById((prev) => ({ ...prev, [unitId]: nextDeps }))
  }

  const setUnitExternalDraft = (unitId: string, nextExtDeps: readonly ExternalDepRefLike[]): void => {
    setSaveErr('')
    setDraftExternalDepsById((prev) => ({ ...prev, [unitId]: normalizeExternalDepList(nextExtDeps) }))
  }

  const restoreUnitDraft = (unitId: string): void => {
    setSaveErr('')
    setDraftDepsById((prev) => {
      if (!Object.prototype.hasOwnProperty.call(prev, unitId)) return prev
      const next = { ...prev }
      delete next[unitId]
      return next
    })
    setDraftExternalDepsById((prev) => {
      if (!Object.prototype.hasOwnProperty.call(prev, unitId)) return prev
      const next = { ...prev }
      delete next[unitId]
      return next
    })
  }

  const abandonAllDrafts = (): void => {
    setDraftDepsById({})
    setDraftExternalDepsById({})
    setSaveErr('')
    setAskClose(false)
  }

  const requestClose = (): void => {
    if (busyLock) return
    if (activeTab === 'config' && isConfigDirtyNow()) {
      setPendingConfigGuard({ kind: 'close' })
      return
    }
    if (dirtyUpdates.length > 0) {
      if (activeTab !== 'deps') setActiveTab('deps')
      setAskClose(true)
      return
    }
    props.onClose()
  }

  const handleEscape = (): void => {
    if (busyLock) return
    if (pendingConfigGuard != null) {
      setPendingConfigGuard(null)
      return
    }
    if (askClose) {
      setAskClose(false)
      return
    }
    const narrowMobile = typeof window !== 'undefined'
      && typeof window.matchMedia === 'function'
      && window.matchMedia('(max-width: 768px)').matches
    if (!narrowMobile && isFullscreen) {
      toggleFullscreen()
      return
    }
    requestClose()
  }

  const saveAll = async (): Promise<void> => {
    if (saving) return
    if (dirtyUpdates.length === 0) {
      props.onClose()
      return
    }
    setSaving(true)
    setSaveErr('')
    try {
      const res = await apiPost<{ ok?: boolean; changed?: string[]; error?: string }>(
        API + '/units/batch-deps',
        { dialog: props.dir, updates: dirtyUpdates },
      )
      if (res?.ok !== true) {
        setSaveErr(String(res?.error ?? '保存依赖配置失败'))
        return
      }
      const changedCount = Array.isArray(res.changed) ? res.changed.length : dirtyUpdates.length
      setAskClose(false)
      await props.onSaved()
      props.toast('已更新 ' + String(changedCount) + ' 个节点的依赖配置')
      props.onClose()
    } catch (e: unknown) {
      setSaveErr('保存依赖配置失败：' + (e instanceof Error ? e.message : String(e)))
    } finally {
      setSaving(false)
    }
  }

  const defaultEditUnit = async (
    id: string,
    fields: UnitPatch,
    opts?: { syncMergedParent?: boolean },
  ): Promise<boolean> => {
    try {
      const res = await apiPost<{ ok?: boolean; error?: string }>(
        API + '/unit/edit',
        opts?.syncMergedParent === true
          ? { dialog: props.dir, id, fields, syncMergedParent: true }
          : { dialog: props.dir, id, fields },
      )
      if (res?.ok !== true) {
        props.toast('保存失败：' + String(res?.error ?? '请求失败'))
        return false
      }
      return true
    } catch (e: unknown) {
      props.toast('保存失败：' + (e instanceof Error ? e.message : String(e)))
      return false
    }
  }

  const normQ = treeQuery.trim().toLowerCase()
  const isConfigTab = activeTab === 'config'
  const matchesActiveFilter = (n: Node): boolean => {
    if (isConfigTab) {
      if (configKindFilter !== 'all' && configKindOf(n) !== configKindFilter) return false
      return true
    }
    const depsLen = (mergedDepsMap.get(n.id) ?? []).length + (mergedExternalDepsMap.get(n.id) ?? []).length
    if (treeFilter === 'hasDeps' && depsLen === 0) return false
    if (treeFilter === 'noDeps' && depsLen > 0) return false
    if (treeFilter === 'dirty' && !dirtyIdSet.has(n.id)) return false
    return true
  }
  const matchesUnitTree = (n: Node, modTitleHint: string): boolean => {
    if (!matchesActiveFilter(n)) return false
    if (normQ === '') return true
    const num = unitNumOf(n).toLowerCase()
    return (
      n.title.toLowerCase().includes(normQ)
      || num.includes(normQ)
      || modTitleHint.toLowerCase().includes(normQ)
    )
  }

  const filterModTree = (m: Mod, level: number): { mod: Mod; matchedSelf: boolean; visibleNodes: Node[]; visibleChildren: Array<{ mod: Mod; matchedSelf: boolean; visibleNodes: Node[]; visibleChildren: unknown[] }> } | null => {
    const mNum = modNumOf(m, level).toLowerCase()
    const mTitleHit = normQ !== '' && (m.title.toLowerCase().includes(normQ) || mNum.includes(normQ))
    const visibleNodes: Node[] = []
    for (const u of m.nodes) {
      const live = nodeById.get(u.id)
      if (live == null) continue
      if (mTitleHit) {
        if (!matchesActiveFilter(live)) continue
        visibleNodes.push(live)
      } else if (matchesUnitTree(live, m.title)) {
        visibleNodes.push(live)
      }
    }
    const visibleChildren: Array<{ mod: Mod; matchedSelf: boolean; visibleNodes: Node[]; visibleChildren: unknown[] }> = []
    for (const child of m.children) {
      const sub = filterModTree(child, level + 1)
      if (sub != null) visibleChildren.push(sub)
    }
    const filterAll = isConfigTab ? configKindFilter === 'all' : treeFilter === 'all'
    if (visibleNodes.length === 0 && visibleChildren.length === 0) {
      if (filterAll && (normQ === '' || mTitleHit)) {
        return { mod: m, matchedSelf: mTitleHit, visibleNodes: [], visibleChildren: [] }
      }
      return null
    }
    return { mod: m, matchedSelf: mTitleHit, visibleNodes, visibleChildren }
  }

  const filteredTree = useMemo(() => {
    const out: Array<ReturnType<typeof filterModTree>> = []
    for (const m of props.mods) {
      const item = filterModTree(m, 0)
      if (item != null) out.push(item)
    }
    return out
  }, [props.mods, nodeById, mergedDepsMap, mergedExternalDepsMap, dirtyIdSet, normQ, treeFilter, configKindFilter, isConfigTab, treeNums, detailNums])

  const renderModBranch = (
    item: NonNullable<ReturnType<typeof filterModTree>>,
    level: number,
  ): unknown => {
    const m = item.mod
    const isSel = !isConfigTab && effectiveSel?.kind === 'module' && effectiveSel.id === m.id
    const filterAll = isConfigTab ? configKindFilter === 'all' : treeFilter === 'all'
    const isCollapsed = normQ === '' && filterAll && collapsedMods[m.id] === true
    const num = modNumOf(m, level)
    const chapterIds = modIndex.chapterTaskIdsByModId.get(m.id) ?? []
    const totalTasks = chapterIds.length
    const dirtyInMod = isConfigTab
      ? (configDirty && effectiveConfigUnit != null && chapterIds.includes(effectiveConfigUnit.id) ? 1 : 0)
      : chapterIds.filter((id) => dirtyIdSet.has(id)).length

    return h('div', { key: 'mod-' + m.id, className: 'sw-pdeps-mod' },
      h('div', {
        className: 'sw-pdeps-row is-mod' + (level === 0 ? ' lv-0' : ' lv-sub') + (isSel ? ' on' : ''),
        onClick: () => {
          if (isConfigTab) {
            setCollapsedMods((cur) => ({ ...cur, [m.id]: !(cur[m.id] === true) }))
            return
          }
          setSelection({ kind: 'module', id: m.id })
          setBatchQuery('')
        },
        title: isConfigTab
          ? modLabelOf(m, level) + '：点击展开或收起本章节点（共 ' + String(totalTasks) + ' 节）'
          : modLabelOf(m, level) + '：点击进入整章批量依赖编排（共 ' + String(totalTasks) + ' 节）',
      },
        h('span', {
          className: 'sw-pdeps-caret',
          onClick: (e: { stopPropagation(): void }) => {
            e.stopPropagation()
            setCollapsedMods((cur) => ({ ...cur, [m.id]: !(cur[m.id] === true) }))
          },
          title: isCollapsed ? '展开章节' : '收起章节',
        }, isCollapsed ? '▸' : '▾'),
        num !== '' ? h('span', { className: 'sw-pdeps-num' + (level === 0 ? ' lv-0' : '') }, num) : null,
        h('span', { className: 'sw-pdeps-rt' }, m.title),
        dirtyInMod > 0 ? h('span', { className: 'sw-pdeps-dot', title: isConfigTab ? '本章有节点配置未保存改动' : '本章有 ' + String(dirtyInMod) + ' 节未保存改动' }) : null,
        h('span', { className: 'sw-pdeps-cnt' }, String(totalTasks) + ' 节'),
      ),
      isCollapsed
        ? null
        : h('div', { className: 'sw-pdeps-kids' + (level === 0 ? ' lv-0' : '') },
          ...item.visibleNodes.map((n) => {
            const uSel = isConfigTab
              ? effectiveConfigUnit?.id === n.id
              : (effectiveSel?.kind === 'unit' && effectiveSel.id === n.id)
            const curDeps = mergedDepsMap.get(n.id) ?? []
            const curExtDeps = mergedExternalDepsMap.get(n.id) ?? []
            const hasDangling = curDeps.some((d) => !nodeById.has(d))
            const isDirty = isConfigTab ? (uSel && configDirty) : dirtyIdSet.has(n.id)
            const uNum = unitNumOf(n)
            const kindBadge = isConfigTab ? configKindBadgeOf(n) : null
            const extItems = !isConfigTab && curExtDeps.length > 0
              ? resolveExternalDepDisplayItems(curExtDeps, n.externalDepsResolved)
              : []
            const extSum = extItems.length > 0 ? summarizeExternalDepHealth(extItems) : null
            const extTip = extItems.length > 0
              ? '跨项目只读参考 ' + String(extItems.length) + ' 项：'
                + extItems.map((it) => it.projectName + ' · ' + it.unitTitle + '（' + it.statusLabel + '）').join('；')
              : ''
            return h('div', {
              key: 'unit-' + n.id,
              className: 'sw-pdeps-row is-task' + (uSel ? ' on' : ''),
              onClick: () => requestSelectUnit(n.id),
            },
              h('span', { className: 'sw-pdeps-bullet', 'aria-hidden': 'true' }),
              uNum !== '' ? h('span', { className: 'sw-pdeps-num' }, uNum) : null,
              h('span', { className: 'sw-pdeps-rt' }, n.title),
              isDirty ? h('span', { className: 'sw-pdeps-dot', title: '本节有未保存改动' }) : null,
              isConfigTab
                ? (kindBadge != null
                  ? h('span', { className: 'sw-pdeps-kindbadge ' + kindBadge.cls }, kindBadge.label)
                  : null)
                : [
                  extSum != null
                    ? h('span', {
                      key: 'extb-' + n.id,
                      className: 'sw-pdeps-extbadge'
                        + (extSum.hasMissing ? ' is-missing' : (extSum.hasUnfinished ? ' is-warn' : (extSum.allReady ? ' is-ready' : ' is-draft'))),
                      title: extTip,
                    }, '跨' + String(curExtDeps.length))
                    : null,
                  h('span', {
                    key: 'depb-' + n.id,
                    className: 'sw-pdeps-depbadge'
                      + (hasDangling ? ' is-miss' : (curDeps.length > 0 ? ' has' : ' none')),
                    title: hasDangling
                      ? '包含悬空前置依赖，建议清理'
                      : (curDeps.length > 0 ? '当前有 ' + String(curDeps.length) + ' 个前置依赖' : '无前置依赖'),
                  }, curDeps.length > 0 ? String(curDeps.length) : '无'),
                ],
            )
          }),
          ...item.visibleChildren.map((sub) =>
            renderModBranch(sub as NonNullable<ReturnType<typeof filterModTree>>, level + 1),
          ),
        ),
    )
  }

  // 跨项目只读参考两步内联选择器（无原生 <select>，供单节点与整章批量编排共用）
  const renderExternalPickerPanel = (
    mode:
      | { kind: 'unit'; unit: Node; curExtDeps: ExternalDepRefLike[] }
      | { kind: 'chapter'; chapterTaskIds: string[] },
  ): unknown => {
    const pq = extProjQuery.trim().toLowerCase()
    const filteredProjects = extProjects.filter((p) => {
      if (pq === '') return true
      return p.name.toLowerCase().includes(pq) || (p.scenario ?? '').toLowerCase().includes(pq)
    })

    if (extSelectedSourceDir === '') {
      return h('div', { className: 'sw-pdeps-ext-picker' },
        h('div', { className: 'sw-pdeps-ext-bar' },
          h('div', { className: 'sw-pdeps-searchbox' },
            h('input', {
              type: 'text',
              className: 'sw-input sw-pdeps-searchin',
              value: extProjQuery,
              placeholder: '搜索其他已登记项目名称或场景…',
              onInput: (e: { target: { value: string } }) => setExtProjQuery(e.target.value),
            }),
            extProjQuery !== ''
              ? h('button', {
                type: 'button',
                className: 'sw-pdeps-searchclr',
                'aria-label': '清空项目搜索',
                onClick: () => setExtProjQuery(''),
              }, '×')
              : null,
          ),
          h('button', {
            type: 'button',
            className: 'sw-mini sw-pdeps-ext-actbtn',
            disabled: extProjectsLoading,
            onClick: () => { void loadExtProjects(true) },
          }, extProjectsLoading ? '刷新中…' : '刷新'),
        ),
        extProjectsLoading && !extProjectsLoaded
          ? h('div', { className: 'sw-pdeps-listempty' }, '正在加载可参考项目列表…')
          : extProjectsErr !== ''
            ? h('div', { className: 'sw-pdeps-ext-errbox', role: 'alert' },
              h('span', null, '读取候选项目失败：' + extProjectsErr),
              h('button', {
                type: 'button',
                className: 'sw-mini',
                onClick: () => { void loadExtProjects(true) },
              }, '重试'),
            )
            : filteredProjects.length === 0
              ? h('div', { className: 'sw-pdeps-listempty' },
                extProjects.length === 0 ? '当前暂无其他可参考的已登记项目' : '没有匹配的候选项目')
              : h('div', { className: 'sw-pdeps-ext-projlist' },
                ...filteredProjects.map((p, idx) => h('button', {
                  key: 'ext-proj-' + String(idx) + '-' + (p.id !== '' ? p.id : p.name),
                  type: 'button',
                  className: 'sw-pdeps-ext-projrow',
                  title: '选择来源项目「' + p.name + '」查看可参考节点',
                  onClick: () => {
                    setExtUnitQuery('')
                    setExtUnitKindFilter('all')
                    void loadExtSource(p.dir, false)
                  },
                },
                  h('span', { className: 'sw-pdeps-ext-projname' }, p.name),
                  p.scenario !== ''
                    ? h('span', { className: 'sw-pdeps-ext-projscn' }, p.scenario)
                    : null,
                  h('span', { className: 'sw-pdeps-ext-projmeta' }, String(p.done) + '/' + String(p.tasks) + ' 完成'),
                )),
              ),
      )
    }

    const activeSource = extSourceCache[extSelectedSourceDir] ?? null
    const selectedProjSummary = extProjects.find((p) => p.dir === extSelectedSourceDir) ?? null
    const displaySourceName = activeSource?.project.name ?? selectedProjSummary?.name ?? '来源项目'
    const modTitleById = new Map<string, string>()
    if (activeSource != null) {
      for (const m of activeSource.modules) modTitleById.set(m.id, m.title)
    }

    const uq = extUnitQuery.trim().toLowerCase()
    const sourceUnits = activeSource?.units ?? []
    const filteredUnits = sourceUnits.filter((u) => {
      if (extUnitKindFilter !== 'all' && u.kind !== extUnitKindFilter) return false
      if (uq === '') return true
      const chap = u.parent != null ? (modTitleById.get(u.parent) ?? '') : ''
      return (
        u.title.toLowerCase().includes(uq)
        || u.headingNum.toLowerCase().includes(uq)
        || chap.toLowerCase().includes(uq)
      )
    })

    const buildRefForUnit = (u: ExternalCandidateUnit): ExternalDepRefLike => ({
      ...(activeSource!.project.id !== '' ? { projectId: activeSource!.project.id } : {}),
      projectName: displaySourceName,
      projectDir: activeSource!.project.dir,
      unitId: u.id,
      unitTitle: u.title,
    })

    const handleChapterBatchExt = (u: ExternalCandidateUnit, action: 'add' | 'remove'): void => {
      if (mode.kind !== 'chapter' || mode.chapterTaskIds.length === 0 || activeSource == null) return
      const ref = buildRefForUnit(u)
      const res = applyChapterBatchExternalDep(
        mode.chapterTaskIds,
        ref,
        action,
        mergedExternalDepsMap,
        draftExternalDepsById,
      )
      setSaveErr('')
      setDraftExternalDepsById(res.nextDraft)
      const label = displaySourceName + ' · ' + u.title
      if (action === 'add') {
        const parts: string[] = []
        if (res.added.length > 0) parts.push('已为 ' + String(res.added.length) + ' 节添加跨项目参考「' + label + '」')
        else parts.push('本章没有新增跨项目参考「' + label + '」的节点')
        if (res.skippedExisting.length > 0) parts.push('已关联 ' + String(res.skippedExisting.length) + ' 节')
        if (res.skippedLimit.length > 0) parts.push('达到上限跳过 ' + String(res.skippedLimit.length) + ' 节')
        props.toast(parts.join('，'))
      } else {
        if (res.removed.length > 0) {
          props.toast('已从本章 ' + String(res.removed.length) + ' 个节点移除跨项目参考「' + label + '」')
        } else {
          props.toast('本章节点均未关联跨项目参考「' + label + '」')
        }
      }
    }

    const atLimit = mode.kind === 'unit' && mode.curExtDeps.length >= MAX_EXTERNAL_DEPS_PER_UNIT_UI

    return h('div', { className: 'sw-pdeps-ext-picker' },
      h('div', { className: 'sw-pdeps-ext-srcbar' },
        h('span', { className: 'sw-pdeps-ext-srcname', title: '当前来源项目：' + displaySourceName },
          '来源项目：' + displaySourceName),
        h('div', { className: 'sw-pdeps-ext-srcacts' },
          h('button', {
            type: 'button',
            className: 'sw-mini sw-pdeps-ext-actbtn',
            onClick: () => {
              setExtSelectedSourceDir('')
              setExtSourceErr('')
            },
          }, '切换项目'),
          h('button', {
            type: 'button',
            className: 'sw-mini sw-pdeps-ext-actbtn',
            disabled: extSourceLoading,
            onClick: () => { void loadExtSource(extSelectedSourceDir, true) },
          }, extSourceLoading ? '刷新中…' : '刷新'),
        ),
      ),
      h('div', { className: 'sw-pdeps-ext-bar' },
        h('div', { className: 'sw-pdeps-searchbox' },
          h('input', {
            type: 'text',
            className: 'sw-input sw-pdeps-searchin',
            value: extUnitQuery,
            placeholder: '搜索来源节点（章节号 / 标题 / 章名）…',
            onInput: (e: { target: { value: string } }) => setExtUnitQuery(e.target.value),
          }),
          extUnitQuery !== ''
            ? h('button', {
              type: 'button',
              className: 'sw-pdeps-searchclr',
              'aria-label': '清空节点搜索',
              onClick: () => setExtUnitQuery(''),
            }, '×')
            : null,
        ),
        h('div', { className: 'sw-pdeps-ext-kinds', role: 'group', 'aria-label': '来源节点类型筛选' },
          ...EXT_CAND_KIND_FILTERS.map((opt) => h('button', {
            key: 'extk-' + opt.key,
            type: 'button',
            className: 'sw-pdeps-fbtn' + (extUnitKindFilter === opt.key ? ' on' : ''),
            onClick: () => setExtUnitKindFilter(opt.key),
          }, opt.label)),
        ),
      ),
      atLimit
        ? h('div', { className: 'sw-pdeps-ext-limithint' },
          '已达到单节点跨项目参考上限（' + String(MAX_EXTERNAL_DEPS_PER_UNIT_UI) + ' 项），如需新增请先移除部分条目。')
        : null,
      extSourceLoading && activeSource == null
        ? h('div', { className: 'sw-pdeps-listempty' }, '正在读取来源项目节点清单…')
        : extSourceErr !== ''
          ? h('div', { className: 'sw-pdeps-ext-errbox', role: 'alert' },
            h('span', null, '读取来源节点失败：' + extSourceErr),
            h('button', {
              type: 'button',
              className: 'sw-mini',
              onClick: () => { void loadExtSource(extSelectedSourceDir, true) },
            }, '重试'),
          )
          : activeSource == null || filteredUnits.length === 0
            ? h('div', { className: 'sw-pdeps-listempty' },
              sourceUnits.length === 0 ? '该来源项目暂无可参考的任务节点' : '没有匹配的来源节点')
            : mode.kind === 'unit'
              ? h('div', { className: 'sw-pdeps-candlist sw-pdeps-ext-unitlist' },
                ...filteredUnits.map((u) => {
                  const ref = buildRefForUnit(u)
                  const checked = mode.curExtDeps.some((x) => isSameExternalDepRef(x, ref))
                  const disabled = !checked && atLimit
                  const chap = u.parent != null ? (modTitleById.get(u.parent) ?? '') : ''
                  const kindLbl = EXT_CAND_KIND_LABEL[u.kind] ?? ''
                  const st = extCandidateStatusInfo(u)
                  const rowTip = disabled
                    ? '已达到单节点最多 ' + String(MAX_EXTERNAL_DEPS_PER_UNIT_UI) + ' 项跨项目参考上限'
                    : (displaySourceName + ' · ' + u.title + (chap !== '' ? '（所属章：' + chap + '）' : '') + ' · ' + st.label)
                  return h('label', {
                    key: 'ext-u-' + u.id,
                    className: 'sw-pdeps-candrow sw-pdeps-ext-unitrow'
                      + (checked ? ' is-checked' : '')
                      + (disabled ? ' is-cycle' : ''),
                    title: rowTip,
                  },
                    h('input', {
                      type: 'checkbox',
                      checked,
                      disabled,
                      onChange: () => {
                        if (checked) {
                          setUnitExternalDraft(
                            mode.unit.id,
                            mode.curExtDeps.filter((x) => !isSameExternalDepRef(x, ref)),
                          )
                        } else if (!disabled) {
                          setUnitExternalDraft(mode.unit.id, [...mode.curExtDeps, ref])
                        }
                      },
                    }),
                    u.headingNum !== '' ? h('span', { className: 'sw-pdeps-candnum' }, u.headingNum) : null,
                    h('span', { className: 'sw-pdeps-candt' }, u.title),
                    chap !== '' ? h('span', { className: 'sw-pdeps-candmod' }, chap) : null,
                    kindLbl !== '' ? h('span', { className: 'sw-pdeps-ext-kind' }, kindLbl) : null,
                    h('span', { className: 'sw-pdeps-ext-st ' + st.cls }, st.label),
                    u.productCount > 0
                      ? h('span', { className: 'sw-pdeps-ext-prod' }, '附产物 ' + String(u.productCount))
                      : null,
                  )
                }),
              )
              : h('div', { className: 'sw-pdeps-batchlist sw-pdeps-ext-unitlist' },
                ...filteredUnits.map((u) => {
                  const ref = buildRefForUnit(u)
                  let alreadyCount = 0
                  let eligibleAddCount = 0
                  for (const tid of mode.chapterTaskIds) {
                    const list = mergedExternalDepsMap.get(tid) ?? []
                    if (list.some((x) => isSameExternalDepRef(x, ref))) {
                      alreadyCount += 1
                    } else if (list.length < MAX_EXTERNAL_DEPS_PER_UNIT_UI) {
                      eligibleAddCount += 1
                    }
                  }
                  const chap = u.parent != null ? (modTitleById.get(u.parent) ?? '') : ''
                  const kindLbl = EXT_CAND_KIND_LABEL[u.kind] ?? ''
                  const st = extCandidateStatusInfo(u)
                  return h('div', { key: 'ext-bu-' + u.id, className: 'sw-pdeps-batchrow sw-pdeps-ext-batchrow' },
                    h('div', { className: 'sw-pdeps-batchinfo' },
                      u.headingNum !== '' ? h('span', { className: 'sw-pdeps-candnum' }, u.headingNum) : null,
                      h('span', { className: 'sw-pdeps-candt' }, u.title),
                      chap !== '' ? h('span', { className: 'sw-pdeps-candmod' }, chap) : null,
                      kindLbl !== '' ? h('span', { className: 'sw-pdeps-ext-kind' }, kindLbl) : null,
                      h('span', { className: 'sw-pdeps-ext-st ' + st.cls }, st.label),
                      alreadyCount > 0
                        ? h('span', { className: 'sw-pdeps-batchstat' },
                          '已有 ' + String(alreadyCount) + '/' + String(mode.chapterTaskIds.length))
                        : null,
                    ),
                    h('div', { className: 'sw-pdeps-batchacts' },
                      h('button', {
                        type: 'button',
                        className: 'sw-mini',
                        disabled: eligibleAddCount === 0,
                        title: eligibleAddCount === 0
                          ? '本章所有子节均已关联此参考或达到数量上限'
                          : '为本章可添加的 ' + String(eligibleAddCount) + ' 个子节批量添加跨项目参考',
                        onClick: () => handleChapterBatchExt(u, 'add'),
                      }, '批量添加'),
                      h('button', {
                        type: 'button',
                        className: 'sw-mini danger',
                        disabled: alreadyCount === 0,
                        title: alreadyCount === 0
                          ? '本章没有子节关联该跨项目参考'
                          : '从本章 ' + String(alreadyCount) + ' 个子节批量移除该跨项目参考',
                        onClick: () => handleChapterBatchExt(u, 'remove'),
                      }, '批量移除'),
                    ),
                  )
                }),
              ),
    )
  }

  // 右栏视图 1：单节点依赖编排
  const renderUnitEditor = (unit: Node): unknown => {
    const curDeps = mergedDepsMap.get(unit.id) ?? []
    const curExtDeps = mergedExternalDepsMap.get(unit.id) ?? []
    const curExtDisplayItems = resolveExternalDepDisplayItems(curExtDeps, unit.externalDepsResolved)
    const curDepSet = new Set(curDeps)
    const isDirty = dirtyIdSet.has(unit.id)
    const parentTitle = modIndex.parentModTitleByUnitId.get(unit.id) ?? ''
    const reverseDeps = computeReverseDependents(unit.id, mergedDepsMap)
    const q = candQuery.trim().toLowerCase()

    const candidates = modIndex.orderedUnits.filter((cand) => {
      if (cand.id === unit.id) return false
      const checked = curDepSet.has(cand.id)
      if (onlySelectedCands && !checked) return false
      if (q === '') return true
      const cNum = unitNumOf(cand).toLowerCase()
      const cMod = (modIndex.parentModTitleByUnitId.get(cand.id) ?? '').toLowerCase()
      return cand.title.toLowerCase().includes(q) || cNum.includes(q) || cMod.includes(q)
    })

    const toggleCandidate = (depId: string): void => {
      if (curDepSet.has(depId)) {
        setUnitDraft(unit.id, curDeps.filter((d) => d !== depId))
        return
      }
      if (wouldCreateDepCycle(unit.id, depId, mergedDepsMap)) return
      setUnitDraft(unit.id, [...curDeps, depId])
    }

    const removeDep = (depId: string): void => {
      setUnitDraft(unit.id, curDeps.filter((d) => d !== depId))
    }

    const removeExtDep = (ref: ExternalDepRefLike): void => {
      setUnitExternalDraft(unit.id, curExtDeps.filter((x) => !isSameExternalDepRef(x, ref)))
    }

    const uNum = unitNumOf(unit)

    return h('div', { className: 'sw-pdeps-main-in' },
      h('div', { className: 'sw-pdeps-sticky' },
        h('div', { className: 'sw-pdeps-sticky-l' },
          h('div', { className: 'sw-pdeps-sticky-top' },
            uNum !== '' ? h('span', { className: 'sw-pdeps-sticky-num' }, uNum) : null,
            h('span', { className: 'sw-pdeps-sticky-t' }, unit.title),
            isDirty ? h('span', { className: 'sw-pdeps-dirtypill' }, '已修改') : null,
          ),
          parentTitle !== ''
            ? h('div', { className: 'sw-pdeps-sticky-sub' }, '所属章：' + parentTitle)
            : null,
        ),
        isDirty
          ? h('button', {
            type: 'button',
            className: 'sw-mini',
            onClick: () => restoreUnitDraft(unit.id),
            title: '撤销本节的未保存改动，恢复到打开前的依赖',
          }, '恢复本节')
          : null,
      ),
      h('div', { className: 'sw-pdeps-canvas' },
        h('div', { className: 'sw-pdeps-card' },
          h('div', { className: 'sw-pdeps-card-h' },
            h('span', null, '前置依赖（先完成这些节点，再生成本节）'),
            h('span', { className: 'sw-pdeps-card-cnt' }, String(curDeps.length) + ' 项'),
          ),
          h('div', { className: 'sw-pdeps-card-b' },
            curDeps.length === 0
              ? h('div', { className: 'sw-pdeps-emptyhint' }, '暂无前置依赖，本节将在第 1 波直接开工。')
              : h('div', { className: 'sw-pdeps-pills' },
                ...curDeps.map((depId) => {
                  const depNode = nodeById.get(depId)
                  if (depNode == null) {
                    return h('span', {
                      key: 'dep-miss-' + depId,
                      className: 'sw-pdeps-pill is-missing',
                      title: '该前置依赖节点在当前项目中已不存在，点击 × 可清理',
                    },
                      h('span', { className: 'sw-pdeps-pill-t' }, '悬空依赖（已不存在）'),
                      h('button', {
                        type: 'button',
                        className: 'sw-pdeps-pill-x',
                        'aria-label': '清理悬空依赖',
                        title: '清理此悬空依赖',
                        onClick: () => removeDep(depId),
                      }, '×'),
                    )
                  }
                  const depChap = modIndex.parentModTitleByUnitId.get(depId) ?? ''
                  return h('span', {
                    key: 'dep-' + depId,
                    className: 'sw-pdeps-pill',
                    title: depChap !== '' ? '所属章：' + depChap : unitLabelOf(depNode),
                  },
                    h('span', { className: 'sw-pdeps-pill-t' }, unitLabelOf(depNode)),
                    h('button', {
                      type: 'button',
                      className: 'sw-pdeps-pill-x',
                      'aria-label': '移除依赖 ' + depNode.title,
                      title: '移除此前置依赖',
                      onClick: () => removeDep(depId),
                    }, '×'),
                  )
                }),
              ),
            h('div', { className: 'sw-pdeps-candbar' },
              h('div', { className: 'sw-pdeps-searchbox' },
                h('input', {
                  type: 'text',
                  className: 'sw-input sw-pdeps-searchin',
                  value: candQuery,
                  placeholder: '搜索候选前置节点（章节号 / 标题 / 章名）…',
                  onInput: (e: { target: { value: string } }) => setCandQuery(e.target.value),
                }),
                candQuery !== ''
                  ? h('button', {
                    type: 'button',
                    className: 'sw-pdeps-searchclr',
                    'aria-label': '清空搜索',
                    onClick: () => setCandQuery(''),
                  }, '×')
                  : null,
              ),
              h('label', { className: 'sw-pdeps-onlychk' },
                h('input', {
                  type: 'checkbox',
                  checked: onlySelectedCands,
                  onChange: (e: { target: { checked: boolean } }) => setOnlySelectedCands(e.target.checked),
                }),
                h('span', null, '仅看已选'),
              ),
            ),
            candidates.length === 0
              ? h('div', { className: 'sw-pdeps-listempty' }, onlySelectedCands ? '当前搜索下暂无已选前置依赖' : '没有匹配的候选节点')
              : h('div', { className: 'sw-pdeps-candlist' },
                ...candidates.map((cand) => {
                  const checked = curDepSet.has(cand.id)
                  const cycleBlocked = !checked && wouldCreateDepCycle(unit.id, cand.id, mergedDepsMap)
                  const cNum = unitNumOf(cand)
                  const cMod = modIndex.parentModTitleByUnitId.get(cand.id) ?? ''
                  return h('label', {
                    key: 'cand-' + cand.id,
                    className: 'sw-pdeps-candrow'
                      + (checked ? ' is-checked' : '')
                      + (cycleBlocked ? ' is-cycle' : ''),
                    title: cycleBlocked
                      ? '添加此依赖会与现有依赖形成循环，已自动禁用'
                      : (cMod !== '' ? '所属章：' + cMod : cand.title),
                  },
                    h('input', {
                      type: 'checkbox',
                      checked,
                      disabled: cycleBlocked,
                      onChange: () => toggleCandidate(cand.id),
                    }),
                    cNum !== '' ? h('span', { className: 'sw-pdeps-candnum' }, cNum) : null,
                    h('span', { className: 'sw-pdeps-candt' }, cand.title),
                    cMod !== '' ? h('span', { className: 'sw-pdeps-candmod' }, cMod) : null,
                    cycleBlocked ? h('span', { className: 'sw-pdeps-cycletag' }, '会成环') : null,
                  )
                }),
              ),
          ),
        ),
        h('div', { className: 'sw-pdeps-card sw-pdeps-ext-card' },
          h('div', { className: 'sw-pdeps-card-h' },
            h('div', { className: 'sw-pdeps-ext-card-hl' },
              h('span', null, '跨项目只读参考（软依赖）'),
              h('span', { className: 'sw-pdeps-card-sub' }, '只读引用其他项目成果，不阻塞本地开工'),
            ),
            h('div', { className: 'sw-pdeps-ext-card-hr' },
              h('span', { className: 'sw-pdeps-card-cnt' }, String(curExtDeps.length) + ' 项'),
              h('button', {
                type: 'button',
                className: 'sw-mini sw-pdeps-ext-toggle',
                'aria-expanded': extPickerOpen,
                onClick: () => {
                  const next = !extPickerOpen
                  setExtPickerOpen(next)
                  if (next) void loadExtProjects(false)
                },
              }, extPickerOpen ? '收起选择' : '+ 添加跨项目参考'),
            ),
          ),
          h('div', { className: 'sw-pdeps-card-b' },
            curExtDisplayItems.length === 0
              ? h('div', { className: 'sw-pdeps-emptyhint' }, '暂无跨项目只读参考；点击右上角「+ 添加跨项目参考」可从其他已登记项目中选择节点。')
              : h('div', { className: 'sw-pdeps-pills sw-pdeps-ext-pills' },
                ...curExtDisplayItems.map((item) => h('span', {
                  key: 'ext-pill-' + item.key,
                  className: 'sw-pdeps-pill sw-pdeps-ext-pill is-' + item.tone,
                  title: item.tooltip,
                },
                  h('span', { className: 'sw-pdeps-pill-t sw-pdeps-ext-pill-t' }, item.projectName + ' · ' + item.unitTitle),
                  h('span', { className: 'sw-pdeps-ext-st is-' + item.tone }, item.statusLabel),
                  item.kindLabel !== ''
                    ? h('span', { className: 'sw-pdeps-ext-kind' }, item.kindLabel)
                    : null,
                  h('button', {
                    type: 'button',
                    className: 'sw-pdeps-pill-x',
                    'aria-label': '移除跨项目参考 ' + item.projectName + ' ' + item.unitTitle,
                    title: '移除此跨项目参考',
                    onClick: () => removeExtDep(item.ref),
                  }, '×'),
                )),
              ),
            extPickerOpen ? renderExternalPickerPanel({ kind: 'unit', unit, curExtDeps }) : null,
          ),
        ),
        h('div', { className: 'sw-pdeps-card' },
          h('div', { className: 'sw-pdeps-card-h' },
            h('span', null, '被以下节点依赖（' + String(reverseDeps.length) + ' 节）'),
            h('span', { className: 'sw-pdeps-card-sub' }, '点击任意节点可快速跳转编排'),
          ),
          h('div', { className: 'sw-pdeps-card-b' },
            reverseDeps.length === 0
              ? h('div', { className: 'sw-pdeps-emptyhint' }, '当前没有下游节点依赖本节。')
              : h('div', { className: 'sw-pdeps-pills' },
                ...reverseDeps.map((downId) => {
                  const dn = nodeById.get(downId)
                  if (dn == null) return null
                  const dnChap = modIndex.parentModTitleByUnitId.get(downId) ?? ''
                  return h('button', {
                    key: 'down-' + downId,
                    type: 'button',
                    className: 'sw-pdeps-pill is-down',
                    title: (dnChap !== '' ? '所属章：' + dnChap + ' · ' : '') + '点击跳转编排该节点',
                    onClick: () => setSelection({ kind: 'unit', id: downId }),
                  },
                    h('span', { className: 'sw-pdeps-pill-t' }, unitLabelOf(dn)),
                    h('span', { className: 'sw-pdeps-pill-go', 'aria-hidden': 'true' }, '→'),
                  )
                }),
              ),
          ),
        ),
      ),
    )
  }

  // 右栏视图 2：整章批量依赖编排
  const renderChapterBatchEditor = (mod: Mod): unknown => {
    const level = modIndex.modLevelById.get(mod.id) ?? 0
    const chapterTaskIds = modIndex.chapterTaskIdsByModId.get(mod.id) ?? []
    const chapterTasks = chapterTaskIds
      .map((id) => nodeById.get(id))
      .filter((x): x is Node => x != null)
    const q = batchQuery.trim().toLowerCase()

    const candidates = modIndex.orderedUnits.filter((cand) => {
      if (q === '') return true
      const cNum = unitNumOf(cand).toLowerCase()
      const cMod = (modIndex.parentModTitleByUnitId.get(cand.id) ?? '').toLowerCase()
      return cand.title.toLowerCase().includes(q) || cNum.includes(q) || cMod.includes(q)
    })

    const handleBatchAction = (depNode: Node, action: 'add' | 'remove'): void => {
      if (chapterTaskIds.length === 0) return
      const res = applyChapterBatchDep(chapterTaskIds, depNode.id, action, mergedDepsMap, draftDepsById)
      setSaveErr('')
      setDraftDepsById(res.nextDraft)
      if (action === 'add') {
        const parts: string[] = []
        if (res.added.length > 0) parts.push('已为 ' + String(res.added.length) + ' 节添加前置依赖「' + depNode.title + '」')
        else parts.push('本章没有新增依赖「' + depNode.title + '」的节点')
        if (res.skippedExisting.length > 0) parts.push('已包含 ' + String(res.skippedExisting.length) + ' 节')
        if (res.skippedCycle.length > 0) parts.push('跳过会成环 ' + String(res.skippedCycle.length) + ' 节')
        props.toast(parts.join('，'))
      } else {
        if (res.removed.length > 0) {
          props.toast('已从本章 ' + String(res.removed.length) + ' 个节点移除前置依赖「' + depNode.title + '」')
        } else {
          props.toast('本章节点均未依赖「' + depNode.title + '」')
        }
      }
    }

    const mNum = modNumOf(mod, level)

    return h('div', { className: 'sw-pdeps-main-in' },
      h('div', { className: 'sw-pdeps-sticky' },
        h('div', { className: 'sw-pdeps-sticky-l' },
          h('div', { className: 'sw-pdeps-sticky-top' },
            mNum !== '' ? h('span', { className: 'sw-pdeps-sticky-num' }, mNum) : null,
            h('span', { className: 'sw-pdeps-sticky-t' }, mod.title),
            h('span', { className: 'sw-pdeps-modtag' }, '整章批量编排'),
          ),
          h('div', { className: 'sw-pdeps-sticky-sub' },
            '本章共 ' + String(chapterTasks.length) + ' 个可配置子节，批量操作会自动跳过自身与会成环的节点'),
        ),
      ),
      h('div', { className: 'sw-pdeps-canvas' },
        h('div', { className: 'sw-pdeps-card' },
          h('div', { className: 'sw-pdeps-card-h' },
            h('span', null, '本章可配置子节（' + String(chapterTasks.length) + ' 节）'),
            h('span', { className: 'sw-pdeps-card-sub' }, '点击子节可切至单节点微调'),
          ),
          h('div', { className: 'sw-pdeps-card-b' },
            chapterTasks.length === 0
              ? h('div', { className: 'sw-pdeps-emptyhint' }, '本章下暂无可配置依赖的任务节点。')
              : h('div', { className: 'sw-pdeps-pills' },
                ...chapterTasks.map((t) => {
                  const cnt = (mergedDepsMap.get(t.id) ?? []).length
                  const extCnt = (mergedExternalDepsMap.get(t.id) ?? []).length
                  const metaText = cnt > 0 && extCnt > 0
                    ? String(cnt) + ' 依赖 · 跨' + String(extCnt)
                    : (cnt > 0 ? String(cnt) + ' 依赖' : (extCnt > 0 ? '跨' + String(extCnt) : '无'))
                  return h('button', {
                    key: 'ch-task-' + t.id,
                    type: 'button',
                    className: 'sw-pdeps-pill is-down',
                    onClick: () => setSelection({ kind: 'unit', id: t.id }),
                    title: '点击进入单节点依赖编排',
                  },
                    h('span', { className: 'sw-pdeps-pill-t' }, unitLabelOf(t)),
                    h('span', { className: 'sw-pdeps-pill-meta' }, metaText),
                  )
                }),
              ),
          ),
        ),
        h('div', { className: 'sw-pdeps-card' },
          h('div', { className: 'sw-pdeps-card-h' },
            h('span', null, '选择上游节点批量操作'),
            h('span', { className: 'sw-pdeps-card-sub' }, '一键添加到本章全部子节，或从本章批量移除'),
          ),
          h('div', { className: 'sw-pdeps-card-b' },
            h('div', { className: 'sw-pdeps-candbar' },
              h('div', { className: 'sw-pdeps-searchbox' },
                h('input', {
                  type: 'text',
                  className: 'sw-input sw-pdeps-searchin',
                  value: batchQuery,
                  placeholder: '搜索上游节点（章节号 / 标题 / 章名）…',
                  onInput: (e: { target: { value: string } }) => setBatchQuery(e.target.value),
                }),
                batchQuery !== ''
                  ? h('button', {
                    type: 'button',
                    className: 'sw-pdeps-searchclr',
                    'aria-label': '清空搜索',
                    onClick: () => setBatchQuery(''),
                  }, '×')
                  : null,
              ),
            ),
            chapterTasks.length === 0
              ? h('div', { className: 'sw-pdeps-listempty' }, '本章无可配置子节，无法执行批量操作')
              : candidates.length === 0
                ? h('div', { className: 'sw-pdeps-listempty' }, '没有匹配的上游候选节点')
                : h('div', { className: 'sw-pdeps-batchlist' },
                  ...candidates.map((cand) => {
                    let alreadyCount = 0
                    let eligibleAddCount = 0
                    for (const tid of chapterTaskIds) {
                      if (tid === cand.id) continue
                      const deps = mergedDepsMap.get(tid) ?? []
                      if (deps.includes(cand.id)) {
                        alreadyCount += 1
                      } else if (!wouldCreateDepCycle(tid, cand.id, mergedDepsMap)) {
                        eligibleAddCount += 1
                      }
                    }
                    const cNum = unitNumOf(cand)
                    const cMod = modIndex.parentModTitleByUnitId.get(cand.id) ?? ''
                    return h('div', { key: 'batch-cand-' + cand.id, className: 'sw-pdeps-batchrow' },
                      h('div', { className: 'sw-pdeps-batchinfo' },
                        cNum !== '' ? h('span', { className: 'sw-pdeps-candnum' }, cNum) : null,
                        h('span', { className: 'sw-pdeps-candt' }, cand.title),
                        cMod !== '' ? h('span', { className: 'sw-pdeps-candmod' }, cMod) : null,
                        alreadyCount > 0
                          ? h('span', { className: 'sw-pdeps-batchstat' }, '已有 ' + String(alreadyCount) + '/' + String(chapterTaskIds.length))
                          : null,
                      ),
                      h('div', { className: 'sw-pdeps-batchacts' },
                        h('button', {
                          type: 'button',
                          className: 'sw-mini',
                          disabled: eligibleAddCount === 0,
                          title: eligibleAddCount === 0
                            ? '本章所有可添加子节均已包含此依赖或添加会成环'
                            : '为本章可添加的 ' + String(eligibleAddCount) + ' 个子节批量添加此前置依赖',
                          onClick: () => handleBatchAction(cand, 'add'),
                        }, '批量添加'),
                        h('button', {
                          type: 'button',
                          className: 'sw-mini danger',
                          disabled: alreadyCount === 0,
                          title: alreadyCount === 0
                            ? '本章没有子节依赖该节点'
                            : '从本章 ' + String(alreadyCount) + ' 个子节批量移除此前置依赖',
                          onClick: () => handleBatchAction(cand, 'remove'),
                        }, '批量移除'),
                      ),
                    )
                  }),
                ),
          ),
        ),
        h('div', { className: 'sw-pdeps-card sw-pdeps-ext-card' },
          h('div', { className: 'sw-pdeps-card-h' },
            h('div', { className: 'sw-pdeps-ext-card-hl' },
              h('span', null, '跨项目只读参考批量操作（软依赖）'),
              h('span', { className: 'sw-pdeps-card-sub' }, '一键为本章子节挂载或移除其他项目的只读节点'),
            ),
            h('button', {
              type: 'button',
              className: 'sw-mini sw-pdeps-ext-toggle',
              'aria-expanded': extBatchPickerOpen,
              disabled: chapterTasks.length === 0,
              onClick: () => {
                const next = !extBatchPickerOpen
                setExtBatchPickerOpen(next)
                if (next) void loadExtProjects(false)
              },
            }, extBatchPickerOpen ? '收起选择' : '+ 选择来源项目'),
          ),
          h('div', { className: 'sw-pdeps-card-b' },
            chapterTasks.length === 0
              ? h('div', { className: 'sw-pdeps-listempty' }, '本章无可配置子节，无法执行批量操作')
              : extBatchPickerOpen
                ? renderExternalPickerPanel({ kind: 'chapter', chapterTaskIds })
                : h('div', { className: 'sw-pdeps-emptyhint' }, '点击右上角「+ 选择来源项目」展开候选清单，批量添加或移除跨项目只读参考。'),
          ),
        ),
      ),
    )
  }

  // 右栏/全宽视图 3：实时开工波次分层预览
  const renderWavesPreview = (): unknown => {
    const activeSet = new Set(activeNodes.map((n) => n.id))
    const placedSoFar = new Set<string>()
    return h('div', { className: 'sw-pdeps-waves' },
      h('div', { className: 'sw-pdeps-waves-hd' },
        h('span', { className: 'sw-pdeps-waves-sum' },
          '实时分层预览：共 ' + String(wavesPreview.length) + ' 个开工波次 · ' + String(activeNodes.length) + ' 个节点（同波次互不依赖，可并行开工）'),
        dirtyUpdates.length > 0
          ? h('span', { className: 'sw-pdeps-dirtypill' }, '含 ' + String(dirtyUpdates.length) + ' 节未保存草稿')
          : null,
      ),
      wavesPreview.length === 0
        ? h('div', { className: 'sw-pdeps-empty' }, '当前项目暂无可排布的任务节点')
        : h('div', { className: 'sw-pdeps-waves-grid' },
          ...wavesPreview.map((group) => {
            const isCycleFallback = group.nodeIds.some((id) => {
              const deps = (mergedDepsMap.get(id) ?? []).filter((d) => activeSet.has(d))
              return deps.some((d) => !placedSoFar.has(d))
            })
            for (const id of group.nodeIds) placedSoFar.add(id)
            return h('div', {
              key: 'wave-' + String(group.wave),
              className: 'sw-pdeps-wavecard' + (isCycleFallback ? ' is-cycle' : ''),
            },
              h('div', { className: 'sw-pdeps-wavecard-h' },
                h('span', { className: 'sw-pdeps-wavenum' }, '第 ' + String(group.wave) + ' 波'),
                h('span', { className: 'sw-pdeps-wavesub' },
                  isCycleFallback
                    ? '存在未解开的循环依赖，请点击节点调整'
                    : (group.wave === 1 ? '无上游依赖，可最先并行开工' : '前置波次完成后可并行开工')),
                h('span', { className: 'sw-grow' }),
                h('span', { className: 'sw-pdeps-card-cnt' }, String(group.nodeIds.length) + ' 节'),
              ),
              h('div', { className: 'sw-pdeps-wavenodes' },
                ...group.nodeIds.map((id) => {
                  const n = nodeById.get(id)
                  if (n == null) return null
                  const depCnt = (mergedDepsMap.get(id) ?? []).length
                  const extRefs = mergedExternalDepsMap.get(id) ?? []
                  const extItems = extRefs.length > 0
                    ? resolveExternalDepDisplayItems(extRefs, n.externalDepsResolved)
                    : []
                  const extSum = extItems.length > 0 ? summarizeExternalDepHealth(extItems) : null
                  const isDirty = dirtyIdSet.has(id)
                  const num = unitNumOf(n)
                  const chap = modIndex.parentModTitleByUnitId.get(id) ?? ''
                  const extTipSuffix = extItems.length > 0
                    ? ' · 跨项目参考（软依赖，不改变波次）：'
                      + extItems.map((it) => it.projectName + ' · ' + it.unitTitle + '（' + it.statusLabel + '）').join('、')
                    : ''
                  return h('button', {
                    key: 'wn-' + id,
                    type: 'button',
                    className: 'sw-pdeps-wavenode' + (isDirty ? ' is-dirty' : ''),
                    title: (chap !== '' ? '所属章：' + chap + ' · ' : '') + '点击切换回编辑依赖并聚焦该节点' + extTipSuffix,
                    onClick: () => {
                      setSelection({ kind: 'unit', id })
                      setViewMode('edit')
                    },
                  },
                    num !== '' ? h('span', { className: 'sw-pdeps-candnum' }, num) : null,
                    h('span', { className: 'sw-pdeps-wavenode-t' }, n.title),
                    isDirty ? h('span', { className: 'sw-pdeps-dot', title: '未保存改动' }) : null,
                    extSum != null
                      ? h('span', {
                        className: 'sw-pdeps-wavenode-ext'
                          + (extSum.hasMissing ? ' is-missing' : (extSum.hasUnfinished ? ' is-warn' : (extSum.allReady ? ' is-ready' : ' is-draft'))),
                      }, '跨' + String(extRefs.length))
                      : null,
                    h('span', { className: 'sw-pdeps-wavenode-dep' }, depCnt > 0 ? '上游 ' + String(depCnt) : '无上游'),
                  )
                }),
              ),
            )
          }),
        ),
    )
  }

  const filterOptions: Array<{ key: TreeFilter; label: string; count: number }> = [
    { key: 'all', label: '全部', count: filterCounts.all },
    { key: 'hasDeps', label: '有依赖', count: filterCounts.hasDeps },
    { key: 'noDeps', label: '无依赖', count: filterCounts.noDeps },
    { key: 'dirty', label: '已修改', count: filterCounts.dirty },
  ]

  const configKindOptions: Array<{ key: ConfigKindFilter; label: string; count: number }> = [
    { key: 'all', label: '全部', count: kindCounts.all },
    ...(kindCounts.form > 0 ? [{ key: 'form' as const, label: '表单', count: kindCounts.form }] : []),
    ...(kindCounts.fixed > 0 ? [{ key: 'fixed' as const, label: '模板', count: kindCounts.fixed }] : []),
    ...(kindCounts.script > 0 ? [{ key: 'script' as const, label: '脚本', count: kindCounts.script }] : []),
    { key: 'text', label: 'AI生成', count: kindCounts.text },
  ]

  const selectedUnit = effectiveSel?.kind === 'unit' ? nodeById.get(effectiveSel.id) ?? null : null
  const selectedMod = effectiveSel?.kind === 'module' ? modIndex.modById.get(effectiveSel.id) ?? null : null

  const activeHelpBtn = activeTab === 'config'
    ? h(InfoHelpButton, {
      compact: true,
      title: '节点配置说明',
      items: [
        '点击左侧目录树任意节点即可连续配置标题、提示词/模板/脚本、模型与推理等级、验收标准与参考素材。',
        '选中表单节点时可直接概览表单字段并一键打开表单设计器，保存后自动保留已填数据。',
        '所有配置改动仅作用于当前项目，不会影响全局节点库与场景模板。',
      ],
    })
    : activeTab === 'deps'
      ? h(InfoHelpButton, {
        compact: true,
        title: '配置依赖说明',
        items: [
          '所有依赖修改仅作用于当前项目，不会改动全局场景模板。',
          '点击左侧具体节点进入单节点依赖编排；点击章节标题可对本章子节批量增删上游依赖。',
          '系统会在勾选时实时检测依赖环并自动禁选会成环的节点，点击「保存」后一次原子生效。',
          '「跨项目只读参考」为软依赖，可只读引用其他已登记项目的成果节点，不阻塞本地开工，也不改写来源项目文件。',
        ],
      })
      : h(InfoHelpButton, {
        compact: true,
        title: '与节点库同步说明',
        items: [
          '按章节标题同名匹配全局节点库，一键补齐写作指令、技能与验收标准。',
          '全流程在本地执行，不会改动已有生成正文与节点确认状态。',
          '已有手工定制写作指令的节点默认跳过，可按需勾选覆盖；缺失前置环节时支持无损补齐。',
        ],
      })

  const winControlsEl = h(SplitModalWinControls, {
    help: activeHelpBtn,
    fullscreen: isFullscreen,
    onToggleFullscreen: toggleFullscreen,
    onClose: requestClose,
  })

  const configGuardPrompt = pendingConfigGuard == null
    ? ''
    : (pendingConfigGuard.kind === 'select'
      ? '当前节点配置尚未保存' + (configDirtyMsg ? '（' + configDirtyMsg + '）' : '') + '，切换节点前是否先保存？'
      : pendingConfigGuard.kind === 'tab'
        ? '当前节点配置尚未保存' + (configDirtyMsg ? '（' + configDirtyMsg + '）' : '') + '，切换页签前是否先保存？'
        : '当前节点配置尚未保存' + (configDirtyMsg ? '（' + configDirtyMsg + '）' : '') + '，关闭前是否先保存？')

  return h(Sheet, {
    title: '节点管理',
    titleTip: props.projectName !== '' ? '当前项目：' + props.projectName : undefined,
    wide: true,
    hideClose: true,
    className: 'sw-pdeps-sheet' + (isFullscreen ? ' is-fullscreen' : ''),
    wrapClassName: 'sw-mgr-fullwrap' + (isFullscreen ? ' is-fullscreen' : ''),
    headLeft: h('div', { className: 'sw-pdeps-headleft' },
      h('span', { className: 'sw-pdeps-hdsep', 'aria-hidden': 'true' }),
      h('div', {
        className: 'sw-seg sw-pdeps-tabseg',
        role: 'tablist',
        'aria-label': '节点管理功能切换',
      },
        h('button', {
          type: 'button',
          role: 'tab',
          'aria-selected': activeTab === 'config',
          className: activeTab === 'config' ? 'on' : undefined,
          disabled: busyLock,
          onClick: () => requestSwitchTab('config'),
        },
          '节点配置',
          configDirty
            ? h('span', {
              className: 'sw-pdeps-tabdot',
              title: configDirtyMsg ?? '当前节点配置有未保存改动',
              'aria-hidden': 'true',
            })
            : null,
        ),
        h('button', {
          type: 'button',
          role: 'tab',
          'aria-selected': activeTab === 'deps',
          className: activeTab === 'deps' ? 'on' : undefined,
          disabled: busyLock,
          onClick: () => requestSwitchTab('deps'),
        },
          '配置依赖',
          dirtyUpdates.length > 0
            ? h('span', {
              className: 'sw-pdeps-tabdot',
              title: '有 ' + String(dirtyUpdates.length) + ' 节依赖修改未保存',
              'aria-hidden': 'true',
            })
            : null,
        ),
        h('button', {
          type: 'button',
          role: 'tab',
          'aria-selected': activeTab === 'sync',
          className: activeTab === 'sync' ? 'on' : undefined,
          disabled: busyLock,
          onClick: () => requestSwitchTab('sync'),
        }, '与节点库同步'),
      ),
    ),
    headAction: activeTab === 'config'
      ? h('div', { className: 'sw-pdeps-headact' }, winControlsEl)
      : activeTab === 'deps'
        ? h('div', { className: 'sw-pdeps-headact' },
          h('div', { className: 'sw-seg', role: 'group', 'aria-label': '依赖配置视图切换' },
            h('button', {
              type: 'button',
              className: viewMode === 'edit' ? 'on' : undefined,
              onClick: () => setViewMode('edit'),
            }, '编辑依赖'),
            h('button', {
              type: 'button',
              className: viewMode === 'waves' ? 'on' : undefined,
              onClick: () => setViewMode('waves'),
            }, '分层预览'),
          ),
          winControlsEl,
        )
        : h('div', { className: 'sw-pdeps-headact' },
          h('button', {
            type: 'button',
            className: 'sw-mini',
            disabled: syncState.loading || syncState.applying,
            title: '重新扫描项目章节与全局节点库的同名匹配情况',
            onClick: () => { void syncState.scan() },
          }, h(UiIcon, { name: 'refresh' }), syncState.loading ? '扫描中…' : '重新扫描'),
          winControlsEl,
        ),
    onClose: requestClose,
    onEscape: handleEscape,
    footer: activeTab === 'config'
      ? h('div', { className: 'sw-pdeps-foot' },
        h('div', { className: 'sw-pdeps-foot-l' },
          configDirty
            ? h('span', { className: 'sw-pdeps-foot-stat is-dirty' }, '当前节点有未保存改动' + (configDirtyMsg ? '（' + configDirtyMsg + '）' : ''))
            : h('span', { className: 'sw-pdeps-foot-stat' }, '修改仅作用于当前项目，不影响全局节点库'),
        ),
        h('div', { className: 'sw-pdeps-foot-r' },
          configDirty
            ? h('button', {
              type: 'button',
              className: 'sw-btn',
              disabled: configSaving,
              onClick: () => {
                configHandleRef.current?.abandon()
                setConfigDirty(false)
                setConfigDirtyMsg(null)
                setPendingConfigGuard(null)
              },
            }, '撤销改动')
            : null,
          h('button', {
            type: 'button',
            className: 'sw-btn',
            disabled: configSaving,
            onClick: requestClose,
          }, '关闭'),
          h('button', {
            type: 'button',
            className: 'sw-btn pri',
            disabled: !configDirty || configSaving || props.busy === true,
            onClick: () => { void configHandleRef.current?.save() },
          }, configSaving ? '保存中…' : '保存修改'),
        ),
      )
      : activeTab === 'deps'
        ? h('div', { className: 'sw-pdeps-foot' },
          h('div', { className: 'sw-pdeps-foot-l' },
            dirtyUpdates.length > 0
              ? h('span', { className: 'sw-pdeps-foot-stat is-dirty' }, '待保存改动：' + String(dirtyUpdates.length) + ' 节')
              : h('span', { className: 'sw-pdeps-foot-stat' }, '暂无未保存改动'),
            saveErr !== '' ? h('span', { className: 'sw-pdeps-foot-err', role: 'alert' }, saveErr) : null,
          ),
          h('div', { className: 'sw-pdeps-foot-r' },
            dirtyUpdates.length > 0
              ? h('button', {
                type: 'button',
                className: 'sw-btn',
                disabled: saving,
                onClick: abandonAllDrafts,
              }, '放弃全部改动')
              : null,
            h('button', {
              type: 'button',
              className: 'sw-btn',
              disabled: saving,
              onClick: requestClose,
            }, '取消'),
            h('button', {
              type: 'button',
              className: 'sw-btn pri',
              disabled: saving || dirtyUpdates.length === 0,
              onClick: () => { void saveAll() },
            }, saving
              ? '保存中…'
              : (dirtyUpdates.length > 0 ? '保存（' + String(dirtyUpdates.length) + ' 节）' : '保存')),
          ),
        )
        : renderProjectNodeSyncFooter(syncState, requestClose),
  },
    h('div', { className: 'sw-pdeps' },
      activeTab === 'sync'
        ? renderProjectNodeSyncBody(syncState)
        : [
          activeTab === 'config' && pendingConfigGuard != null
            ? h('div', { key: 'cfg-guard', className: 'sw-pdeps-banners' },
              h('div', { className: 'sw-closeguard', role: 'alert' },
                h('span', null, configGuardPrompt),
                h('span', { className: 'sw-grow' }),
                h('button', {
                  type: 'button',
                  className: 'sw-btn pri',
                  disabled: configSaving,
                  onClick: () => { void saveConfigAndProceed() },
                }, configSaving ? '保存中…' : '保存并继续'),
                h('button', {
                  type: 'button',
                  className: 'sw-btn',
                  disabled: configSaving,
                  onClick: abandonConfigAndProceed,
                }, '放弃修改'),
                h('button', {
                  type: 'button',
                  className: 'sw-btn',
                  disabled: configSaving,
                  onClick: () => setPendingConfigGuard(null),
                }, '取消'),
              ),
            )
            : null,
          activeTab === 'deps' && askClose
            ? h('div', { key: 'guard', className: 'sw-pdeps-banners' },
              h('div', { className: 'sw-closeguard', role: 'alert' },
                h('span', null, '有 ' + String(dirtyUpdates.length) + ' 个节点的依赖配置尚未保存，是否先保存？'),
                h('span', { className: 'sw-grow' }),
                h('button', {
                  type: 'button',
                  className: 'sw-btn pri',
                  disabled: saving,
                  onClick: () => { void saveAll() },
                }, saving ? '保存中…' : '保存'),
                h('button', {
                  type: 'button',
                  className: 'sw-btn',
                  disabled: saving,
                  onClick: () => { setAskClose(false); props.onClose() },
                }, '放弃'),
                h('button', {
                  type: 'button',
                  className: 'sw-btn',
                  disabled: saving,
                  onClick: () => setAskClose(false),
                }, '取消'),
              ),
            )
            : null,
          activeTab === 'deps' && viewMode === 'waves'
            ? renderWavesPreview()
            : h('div', { key: 'body', className: 'sw-pdeps-body' },
              // 左栏：章节目录树（在「节点配置」与「配置依赖」间共享树与选中节点记忆）
              h('div', { className: 'sw-pdeps-left' },
                h('div', { className: 'sw-pdeps-ltop' },
                  h('div', { className: 'sw-pdeps-searchbox' },
                    h('input', {
                      type: 'text',
                      className: 'sw-input sw-pdeps-searchin',
                      value: treeQuery,
                      placeholder: '搜索章节号 / 节点 / 章标题…',
                      onInput: (e: { target: { value: string } }) => setTreeQuery(e.target.value),
                    }),
                    treeQuery !== ''
                      ? h('button', {
                        type: 'button',
                        className: 'sw-pdeps-searchclr',
                        'aria-label': '清空搜索',
                        onClick: () => setTreeQuery(''),
                      }, '×')
                      : null,
                  ),
                  isConfigTab
                    ? (configKindOptions.length > 2
                      ? h('div', { className: 'sw-pdeps-filters', role: 'group', 'aria-label': '节点类型筛选' },
                        ...configKindOptions.map((opt) => h('button', {
                          key: opt.key,
                          type: 'button',
                          className: 'sw-pdeps-fbtn' + (configKindFilter === opt.key ? ' on' : ''),
                          onClick: () => setConfigKindFilter(opt.key),
                        }, opt.label, h('span', { className: 'sw-pdeps-fcnt' }, String(opt.count)))),
                      )
                      : null)
                    : h('div', { className: 'sw-pdeps-filters', role: 'group', 'aria-label': '节点依赖筛选' },
                      ...filterOptions.map((opt) => h('button', {
                        key: opt.key,
                        type: 'button',
                        className: 'sw-pdeps-fbtn' + (treeFilter === opt.key ? ' on' : ''),
                        onClick: () => setTreeFilter(opt.key),
                      }, opt.label, h('span', { className: 'sw-pdeps-fcnt' }, String(opt.count)))),
                    ),
                ),
                h('div', { className: 'sw-pdeps-tree' },
                  filteredTree.length === 0
                    ? h('div', { className: 'sw-pdeps-listempty' }, '当前筛选条件下没有匹配的章节或节点')
                    : filteredTree.map((item) => renderModBranch(item!, 0)),
                ),
              ),
              // 右栏：节点配置工作区 或 单节点/整章依赖编排
              h('div', { className: 'sw-pdeps-main' },
                isConfigTab
                  ? (effectiveConfigUnit != null
                    ? h(ProjectNodeConfigPane, {
                      key: 'pncfg-' + effectiveConfigUnit.id,
                      dir: props.dir,
                      n: effectiveConfigUnit,
                      headingNum: unitNumOf(effectiveConfigUnit),
                      parentTitle: modIndex.parentModTitleByUnitId.get(effectiveConfigUnit.id) ?? '',
                      nodes: props.allNodes ?? activeNodes,
                      depsPool: activeNodes,
                      headingNums: detailNums,
                      busy: props.busy,
                      toast: props.toast,
                      onEdit: props.onEditUnit ?? defaultEditUnit,
                      onManageChapterKnowledge: props.onManageChapterKnowledge,
                      onOpenDepsTab: (uid: string, focus?: 'local' | 'external') => requestSwitchTab('deps', uid, focus === 'external'),
                      onDone: props.onSaved,
                      onDirtyChange: (dirty: boolean, msg: string | null) => {
                        setConfigDirty(dirty)
                        setConfigDirtyMsg(msg)
                        if (!dirty) setPendingConfigGuard(null)
                      },
                      onSavingChange: setConfigSaving,
                      actionRef: configHandleRef,
                    })
                    : h('div', { className: 'sw-pdeps-empty' },
                      h(UiIcon, { name: 'settings', size: 18 }),
                      h('span', null, '当前项目暂无可配置的任务节点')))
                  : selectedUnit != null
                    ? renderUnitEditor(selectedUnit)
                    : selectedMod != null
                      ? renderChapterBatchEditor(selectedMod)
                      : h('div', { className: 'sw-pdeps-empty' },
                        h(UiIcon, { name: 'settings', size: 18 }),
                        h('span', null, '请从左侧选择一个节点或章开始配置前置依赖')),
              ),
            ),
        ],
    ),
  )
}
