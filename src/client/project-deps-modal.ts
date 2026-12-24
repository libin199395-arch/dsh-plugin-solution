/**
 * 项目级「节点管理」双页签弹窗（Prompt 388 / Prompt 574）。
 *
 * 左上角分段切换器支持在「配置依赖」与「与节点库同步」间无损切换：
 * - 配置依赖（左树右编）：单节点依赖编排、整章批量依赖编排、实时开工波次分层预览、原子保存（POST /units/batch-deps）与未保存关闭守卫；
 * - 与节点库同步（拆入 project-node-sync-pane.ts）：首次切入懒加载扫描（POST /project/match-library），支持无损补齐前置环节与覆盖定制重扫；
 * - 切页期间完整保留「配置依赖」未保存草稿，在任意页签关闭或按 Esc 时均安全触发未保存保护提示。
 */
import { createElement as h, useMemo, useState } from 'react'
import { API, apiPost } from './http.js'
import { InfoHelpButton, Sheet, UiIcon, type Mod, type Node } from './ui-shared.js'
import { displayHeadingNum } from './work-tree.js'
import {
  applyChapterBatchDep,
  buildMergedDepsMap,
  computeDepWavesPreview,
  computeReverseDependents,
  diffProjectDepsDraft,
  wouldCreateDepCycle,
} from './project-deps-logic.js'
import {
  renderProjectNodeSyncBody,
  renderProjectNodeSyncFooter,
  useProjectNodeSyncState,
  type ProjectNodeManagerTab,
} from './project-node-sync-pane.js'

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
  headingNums?: { tree?: Record<string, string>; detail?: Record<string, string> }
  initialUnitId?: string | null
  initialTab?: ProjectNodeManagerTab
  toast: (s: string) => void
  onSaved: () => void | Promise<void>
  onClose: () => void
}

type TreeFilter = 'all' | 'hasDeps' | 'noDeps' | 'dirty'
type ViewMode = 'edit' | 'waves'
type Selection = { kind: 'unit'; id: string } | { kind: 'module'; id: string } | null

interface ModIndexData {
  modById: Map<string, Mod>
  modLevelById: Map<string, number>
  chapterTaskIdsByModId: Map<string, string[]>
  parentModTitleByUnitId: Map<string, string>
  orderedUnits: Node[]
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

  const [activeTab, setActiveTab] = useState<ProjectNodeManagerTab>(props.initialTab ?? 'deps')
  const [viewMode, setViewMode] = useState<ViewMode>('edit')
  const [treeQuery, setTreeQuery] = useState('')
  const [treeFilter, setTreeFilter] = useState<TreeFilter>('all')
  const [collapsedMods, setCollapsedMods] = useState<Record<string, boolean>>({})
  const [selection, setSelection] = useState<Selection>(() => {
    const init = (props.initialUnitId ?? '').trim()
    if (init !== '' && activeNodes.some((n) => n.id === init)) {
      return { kind: 'unit', id: init }
    }
    if (modIndex.orderedUnits.length > 0) {
      return { kind: 'unit', id: modIndex.orderedUnits[0].id }
    }
    if (props.mods.length > 0) {
      return { kind: 'module', id: props.mods[0].id }
    }
    return null
  })
  const [draftDepsById, setDraftDepsById] = useState<Record<string, string[]>>({})
  const [candQuery, setCandQuery] = useState('')
  const [onlySelectedCands, setOnlySelectedCands] = useState(false)
  const [batchQuery, setBatchQuery] = useState('')
  const [saving, setSaving] = useState(false)
  const [saveErr, setSaveErr] = useState('')
  const [askClose, setAskClose] = useState(false)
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
  const dirtyUpdates = useMemo(
    () => diffProjectDepsDraft(activeNodes, draftDepsById),
    [activeNodes, draftDepsById],
  )
  const dirtyIdSet = useMemo(
    () => new Set(dirtyUpdates.map((u) => u.id)),
    [dirtyUpdates],
  )
  const wavesPreview = useMemo(
    () => (viewMode === 'waves' ? computeDepWavesPreview(modIndex.orderedUnits, mergedDepsMap) : []),
    [viewMode, modIndex.orderedUnits, mergedDepsMap],
  )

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
      const len = (mergedDepsMap.get(n.id) ?? []).length
      if (len > 0) hasDeps += 1
      else noDeps += 1
    }
    return { all: activeNodes.length, hasDeps, noDeps, dirty: dirtyUpdates.length }
  }, [activeNodes, mergedDepsMap, dirtyUpdates.length])

  const effectiveSel: Selection = useMemo(() => {
    if (selection != null) {
      if (selection.kind === 'unit' && nodeById.has(selection.id)) return selection
      if (selection.kind === 'module' && modIndex.modById.has(selection.id)) return selection
    }
    if (modIndex.orderedUnits.length > 0) return { kind: 'unit', id: modIndex.orderedUnits[0].id }
    if (props.mods.length > 0) return { kind: 'module', id: props.mods[0].id }
    return null
  }, [selection, nodeById, modIndex.modById, modIndex.orderedUnits, props.mods])

  const setUnitDraft = (unitId: string, nextDeps: string[]): void => {
    setSaveErr('')
    setDraftDepsById((prev) => ({ ...prev, [unitId]: nextDeps }))
  }

  const restoreUnitDraft = (unitId: string): void => {
    setSaveErr('')
    setDraftDepsById((prev) => {
      if (!Object.prototype.hasOwnProperty.call(prev, unitId)) return prev
      const next = { ...prev }
      delete next[unitId]
      return next
    })
  }

  const abandonAllDrafts = (): void => {
    setDraftDepsById({})
    setSaveErr('')
    setAskClose(false)
  }

  const requestClose = (): void => {
    if (saving || syncState.applying) return
    if (dirtyUpdates.length > 0) {
      if (activeTab !== 'deps') setActiveTab('deps')
      setAskClose(true)
      return
    }
    props.onClose()
  }

  const handleEscape = (): void => {
    if (saving || syncState.applying) return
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

  const normQ = treeQuery.trim().toLowerCase()
  const matchesUnitTree = (n: Node, modTitleHint: string): boolean => {
    const depsLen = (mergedDepsMap.get(n.id) ?? []).length
    if (treeFilter === 'hasDeps' && depsLen === 0) return false
    if (treeFilter === 'noDeps' && depsLen > 0) return false
    if (treeFilter === 'dirty' && !dirtyIdSet.has(n.id)) return false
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
        // 章标题命中搜索词时，仍需满足状态筛选
        const depsLen = (mergedDepsMap.get(live.id) ?? []).length
        if (treeFilter === 'hasDeps' && depsLen === 0) continue
        if (treeFilter === 'noDeps' && depsLen > 0) continue
        if (treeFilter === 'dirty' && !dirtyIdSet.has(live.id)) continue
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
    if (visibleNodes.length === 0 && visibleChildren.length === 0) {
      if (treeFilter === 'all' && (normQ === '' || mTitleHit)) {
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
  }, [props.mods, nodeById, mergedDepsMap, dirtyIdSet, normQ, treeFilter, treeNums, detailNums])

  const renderModBranch = (
    item: NonNullable<ReturnType<typeof filterModTree>>,
    level: number,
  ): unknown => {
    const m = item.mod
    const isSel = effectiveSel?.kind === 'module' && effectiveSel.id === m.id
    const isCollapsed = normQ === '' && treeFilter === 'all' && collapsedMods[m.id] === true
    const num = modNumOf(m, level)
    const totalTasks = (modIndex.chapterTaskIdsByModId.get(m.id) ?? []).length
    const dirtyInMod = (modIndex.chapterTaskIdsByModId.get(m.id) ?? []).filter((id) => dirtyIdSet.has(id)).length

    return h('div', { key: 'mod-' + m.id, className: 'sw-pdeps-mod' },
      h('div', {
        className: 'sw-pdeps-row is-mod' + (level === 0 ? ' lv-0' : ' lv-sub') + (isSel ? ' on' : ''),
        onClick: () => {
          setSelection({ kind: 'module', id: m.id })
          setBatchQuery('')
        },
        title: modLabelOf(m, level) + '：点击进入整章批量依赖编排（共 ' + String(totalTasks) + ' 节）',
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
        dirtyInMod > 0 ? h('span', { className: 'sw-pdeps-dot', title: '本章有 ' + String(dirtyInMod) + ' 节未保存改动' }) : null,
        h('span', { className: 'sw-pdeps-cnt' }, String(totalTasks) + ' 节'),
      ),
      isCollapsed
        ? null
        : h('div', { className: 'sw-pdeps-kids' + (level === 0 ? ' lv-0' : '') },
          ...item.visibleNodes.map((n) => {
            const uSel = effectiveSel?.kind === 'unit' && effectiveSel.id === n.id
            const curDeps = mergedDepsMap.get(n.id) ?? []
            const hasDangling = curDeps.some((d) => !nodeById.has(d))
            const isDirty = dirtyIdSet.has(n.id)
            const uNum = unitNumOf(n)
            return h('div', {
              key: 'unit-' + n.id,
              className: 'sw-pdeps-row is-task' + (uSel ? ' on' : ''),
              onClick: () => {
                setSelection({ kind: 'unit', id: n.id })
              },
            },
              h('span', { className: 'sw-pdeps-bullet', 'aria-hidden': 'true' }),
              uNum !== '' ? h('span', { className: 'sw-pdeps-num' }, uNum) : null,
              h('span', { className: 'sw-pdeps-rt' }, n.title),
              isDirty ? h('span', { className: 'sw-pdeps-dot', title: '本节有未保存改动' }) : null,
              h('span', {
                className: 'sw-pdeps-depbadge'
                  + (hasDangling ? ' is-miss' : (curDeps.length > 0 ? ' has' : ' none')),
                title: hasDangling
                  ? '包含悬空前置依赖，建议清理'
                  : (curDeps.length > 0 ? '当前有 ' + String(curDeps.length) + ' 个前置依赖' : '无前置依赖'),
              }, curDeps.length > 0 ? String(curDeps.length) : '无'),
            )
          }),
          ...item.visibleChildren.map((sub) =>
            renderModBranch(sub as NonNullable<ReturnType<typeof filterModTree>>, level + 1),
          ),
        ),
    )
  }

  // 右栏视图 1：单节点依赖编排
  const renderUnitEditor = (unit: Node): unknown => {
    const curDeps = mergedDepsMap.get(unit.id) ?? []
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

    const uNum = unitNumOf(unit)

    return h('div', { className: 'sw-pdeps-main-in' },
      // 吸顶节点头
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
      // 滚动内容区
      h('div', { className: 'sw-pdeps-canvas' },
        // 卡片 1：前置依赖区
        h('div', { className: 'sw-pdeps-card' },
          h('div', { className: 'sw-pdeps-card-h' },
            h('span', null, '前置依赖（先完成这些节点，再生成本节）'),
            h('span', { className: 'sw-pdeps-card-cnt' }, String(curDeps.length) + ' 项'),
          ),
          h('div', { className: 'sw-pdeps-card-b' },
            // 已选依赖胶囊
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
            // 候选搜索与筛选条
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
            // 候选多选列表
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
        // 卡片 2：下游依赖区（只读跳转）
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
        // 本章子节清单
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
                  return h('button', {
                    key: 'ch-task-' + t.id,
                    type: 'button',
                    className: 'sw-pdeps-pill is-down',
                    onClick: () => setSelection({ kind: 'unit', id: t.id }),
                    title: '点击进入单节点依赖编排',
                  },
                    h('span', { className: 'sw-pdeps-pill-t' }, unitLabelOf(t)),
                    h('span', { className: 'sw-pdeps-pill-meta' }, cnt > 0 ? String(cnt) + ' 依赖' : '无'),
                  )
                }),
              ),
          ),
        ),
        // 批量增删候选上游区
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
            // 判断是否为异常残环兜底波次：组内存在至少一个节点的图内前置依赖未在前序波次完成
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
                  const isDirty = dirtyIdSet.has(id)
                  const num = unitNumOf(n)
                  const chap = modIndex.parentModTitleByUnitId.get(id) ?? ''
                  return h('button', {
                    key: 'wn-' + id,
                    type: 'button',
                    className: 'sw-pdeps-wavenode' + (isDirty ? ' is-dirty' : ''),
                    title: (chap !== '' ? '所属章：' + chap + ' · ' : '') + '点击切换回编辑依赖并聚焦该节点',
                    onClick: () => {
                      setSelection({ kind: 'unit', id })
                      setViewMode('edit')
                    },
                  },
                    num !== '' ? h('span', { className: 'sw-pdeps-candnum' }, num) : null,
                    h('span', { className: 'sw-pdeps-wavenode-t' }, n.title),
                    isDirty ? h('span', { className: 'sw-pdeps-dot', title: '未保存改动' }) : null,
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

  const selectedUnit = effectiveSel?.kind === 'unit' ? nodeById.get(effectiveSel.id) ?? null : null
  const selectedMod = effectiveSel?.kind === 'module' ? modIndex.modById.get(effectiveSel.id) ?? null : null

  const fullscreenBtn = h('button', {
    type: 'button',
    className: 'sw-imp-fsbtn' + (isFullscreen ? ' on' : ''),
    title: isFullscreen ? '退出全屏 (Esc)' : '全屏展开',
    'aria-label': isFullscreen ? '退出全屏 (Esc)' : '全屏展开',
    'aria-pressed': isFullscreen,
    onClick: toggleFullscreen,
  },
    isFullscreen
      ? h('svg', { width: 15, height: 15, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true' },
        h('path', { d: 'M6 2.5v3.5H2.5M10 2.5v3.5h3.5M6 13.5V10H2.5M10 13.5V10h3.5' }))
      : h('svg', { width: 15, height: 15, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true' },
        h('path', { d: 'M2.5 6V2.5H6M13.5 6V2.5H10M2.5 10v3.5H6M13.5 10v3.5H10' })),
  )

  return h(Sheet, {
    title: '节点管理',
    titleTip: props.projectName !== '' ? '当前项目：' + props.projectName : undefined,
    wide: true,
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
          'aria-selected': activeTab === 'deps',
          className: activeTab === 'deps' ? 'on' : undefined,
          disabled: saving || syncState.applying,
          onClick: () => setActiveTab('deps'),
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
          disabled: saving || syncState.applying,
          onClick: () => {
            setAskClose(false)
            setActiveTab('sync')
          },
        }, '与节点库同步'),
      ),
    ),
    headAction: activeTab === 'deps'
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
        h(InfoHelpButton, {
          compact: true,
          title: '配置依赖说明',
          items: [
            '所有依赖修改仅作用于当前项目，不会改动全局场景模板。',
            '点击左侧具体节点进入单节点依赖编排；点击章节标题可对本章子节批量增删上游依赖。',
            '系统会在勾选时实时检测依赖环并自动禁选会成环的节点，点击「保存」后一次原子生效。',
          ],
        }),
        fullscreenBtn,
      )
      : h('div', { className: 'sw-pdeps-headact' },
        h('button', {
          type: 'button',
          className: 'sw-mini',
          disabled: syncState.loading || syncState.applying,
          title: '重新扫描项目章节与全局节点库的同名匹配情况',
          onClick: () => { void syncState.scan() },
        }, h(UiIcon, { name: 'refresh' }), syncState.loading ? '扫描中…' : '重新扫描'),
        h(InfoHelpButton, {
          compact: true,
          title: '与节点库同步说明',
          items: [
            '按章节标题同名匹配全局节点库，一键补齐写作指令、技能与验收标准。',
            '全流程在本地执行，不会改动已有生成正文与节点确认状态。',
            '已有手工定制写作指令的节点默认跳过，可按需勾选覆盖；缺失前置环节时支持无损补齐。',
          ],
        }),
        fullscreenBtn,
      ),
    onClose: requestClose,
    onEscape: handleEscape,
    footer: activeTab === 'deps'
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
          askClose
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
          viewMode === 'waves'
            ? renderWavesPreview()
            : h('div', { key: 'body', className: 'sw-pdeps-body' },
              // 左栏：章节目录树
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
                  h('div', { className: 'sw-pdeps-filters', role: 'group', 'aria-label': '节点依赖筛选' },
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
              // 右栏：单节点 / 整章编排
              h('div', { className: 'sw-pdeps-main' },
                selectedUnit != null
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
